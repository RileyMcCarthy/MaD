/**
 * A test-program upload whose serial link closes part-way, as the device
 * worker reports it: the start has to fail as soon as the link is gone, so the
 * test runner can record the run and be used again.
 *
 * The protocol core is a stand-in that acknowledges every write except a batch
 * of moves, which it never answers, and records what it was sent.
 */
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { MSG_WRITE_TEST_MOVE } from '@/protocol/generated/protoemb';
import { DeviceSession } from './DeviceSession.worker';

/** The open request for a program is its six-character id; a batch is whole moves. */
const OPEN_BYTES = 6;

const core = vi.hoisted(() => ({
  /** Replies still to come, one batch per tick. */
  polls: [] as unknown[][],
  /** Batches of moves the session asked the core to write. */
  batches: 0,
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
      if (command === MSG_WRITE_TEST_MOVE && data.length !== OPEN_BYTES) {
        core.batches += 1;
        return;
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
  core.batches = 0;
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn();
  vi.useRealTimers();
});

behaviour(
  {
    id: 'session.upload-ends-with-link',
    covers: 'src/device/DeviceSession.worker.ts#DeviceSession.runTest',
    given: 'a test program being uploaded when the serial link to the board closes',
    expect: {
      'start-fails-at-once': 'the test start fails within a tenth of a second of the link closing, naming the closed link',
      'not-offered-again': 'the unanswered batch of moves is not sent again',
    },
    why: {
      'start-fails-at-once':
        'nothing can reach the board once the link is gone, and the test runner stays on "Starting" until the start settles',
    },
  },
  async () => {
    let link!: ReadableStreamDefaultController<Uint8Array>;
    const session = new DeviceSession();
    cleanups.push(() => session.disconnect());
    await session.connect({
      readable: new ReadableStream<Uint8Array>({
        start(controller) {
          link = controller;
        },
      }),
      writable: new WritableStream<Uint8Array>(),
    });

    let settled = false;
    const run = session.runTest({ gcode: ['G90', 'G1 X10 F5', 'G122'], gcodeId: '000035', testDataId: '000035', gaugeLengthMm: 10 });
    void run.finally(() => {
      settled = true;
    });
    await vi.waitFor(() => expect(core.batches).toBe(1));

    link.close();
    await vi.advanceTimersByTimeAsync(100);

    expect(settled).toBe(true);
    const result = await run;
    expect(result.success).toBe(false);
    expect(result.error).toBe('serial stream closed');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(core.batches).toBe(1);
  },
);
