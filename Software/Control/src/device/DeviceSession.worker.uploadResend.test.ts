/**
 * A test-program upload whose acknowledgement is lost on the way back, as the
 * device worker handles it: the batch is sent again, and the copy must name the
 * same program position so the machine stores its moves once.
 *
 * The protocol core is a stand-in that acknowledges every write except the
 * first copy of the second move batch, whose ACK never arrives, and records
 * the bytes of every write.
 */
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { MSG_WRITE_TEST_MOVE, MSG_WRITE_TEST_RUN } from '@/protocol/generated/protoemb';
import { DeviceSession } from './DeviceSession.worker';

const core = vi.hoisted(() => ({
  polls: [] as unknown[][],
  writes: [] as Array<{ command: number; data: Uint8Array }>,
  /** test_move writes seen so far, so the second batch's first copy can go unanswered. */
  testMoves: 0,
}));

vi.mock('@/wasm/protoemb_runtime.js', () => ({
  default: () => Promise.resolve(),
  WasmClient: class {
    register_periodic(): void {}
    register_periodic_with_timeout(): void {}
    poll(): unknown[] {
      return core.polls.shift() ?? [];
    }
    take_outgoing(): Uint8Array {
      return new Uint8Array(0);
    }
    feed_bytes(): void {}
    write(command: number, data: Uint8Array): void {
      core.writes.push({ command, data: data.slice() });
      if (command === MSG_WRITE_TEST_MOVE) {
        core.testMoves += 1;
        // Write 1 opens the program, write 2 is the first batch, write 3 the
        // second batch: the machine stores it, but its ACK is lost.
        if (core.testMoves === 3) return;
      }
      core.polls.push([{ event: 'ack', command }]);
    }
    read(): void {}
    clear_queue(): void {}
    get_stored(): unknown[] {
      return [];
    }
  },
}));
vi.mock('@/wasm/protoemb_runtime_bg.wasm?url', () => ({ default: 'protoemb_runtime_bg.wasm' }));

const cleanups: Array<() => Promise<void> | void> = [];

beforeEach(() => {
  core.polls.length = 0;
  core.writes.length = 0;
  core.testMoves = 0;
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn();
  vi.useRealTimers();
});

const programPosition = (data: Uint8Array): number =>
  new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0, true);

behaviour(
  {
    id: 'session.upload-resend-names-same-position',
    covers: 'src/device/DeviceSession.worker.ts#DeviceSession.runTest',
    given: 'a 40-move test program whose second batch of moves reaches the machine but whose acknowledgement is lost',
    expect: {
      'batch-sent-again': 'the second batch is sent again, byte for byte the same, naming the same program position',
      'test-starts': 'the test then starts',
    },
    why: {
      'batch-sent-again': 'the machine appends only the moves it does not hold yet, so the repeat stores nothing twice',
    },
  },
  async () => {
    const session = new DeviceSession();
    cleanups.push(() => session.disconnect());
    await session.connect({
      readable: new ReadableStream<Uint8Array>(),
      writable: new WritableStream<Uint8Array>(),
    });

    const run = session.runTest({
      gcode: ['G90', ...Array.from({ length: 38 }, (_, i) => `G1 X${i + 1} F5`), 'G122'],
      gcodeId: '000021',
      testDataId: 'td0021',
      gaugeLengthMm: 0,
    });
    // The unanswered batch waits 5 s for its ACK, then the retry waits 1 s.
    for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(1000);
    const result = await run;

    expect(result.success).toBe(true);
    const batches = core.writes.filter((w) => w.command === MSG_WRITE_TEST_MOVE).slice(1);
    expect(batches.map((b) => programPosition(b.data))).toEqual([0, 32, 32]);
    expect(Array.from(batches[2].data)).toEqual(Array.from(batches[1].data));
    expect(core.writes.at(-1)?.command).toBe(MSG_WRITE_TEST_RUN);
  },
);
