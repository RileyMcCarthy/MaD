/**
 * How the device worker reports the machine's answer to a manual command.
 *
 * The protocol core here is a stand-in that replays scripted poll results, one
 * batch per tick, and records what the session hands it to send.
 */
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { MSG_WRITE_MANUAL_MOVE, NACK_REASON } from '@/protocol/generated/protoemb';
import { DeviceSession } from './DeviceSession.worker';

const core = vi.hoisted(() => ({
  /** Poll results still to come, one batch per tick. */
  polls: [] as unknown[][],
  /** Commands the session handed the core to write, in order. */
  writes: [] as number[],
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
    write(command: number): void {
      core.writes.push(command);
    }
    query(): void {}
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
});

afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn();
});

async function connectedSession(): Promise<DeviceSession> {
  const session = new DeviceSession();
  cleanups.push(() => session.disconnect());
  await session.connect({
    readable: new ReadableStream<Uint8Array>(),
    writable: new WritableStream<Uint8Array>(),
  });
  return session;
}

behaviour(
  {
    id: 'session.home-reports-refusal',
    covers: 'src/device/DeviceSession.worker.ts#DeviceSession.homeAxis',
    given: 'a home sent to a board that refuses it because motion is off',
    expect: {
      'refusal-reported': "the home reports that the machine refused it, with the machine's reason",
    },
    why: {
      'refusal-reported': 'the Control screen tells the operator why the gantry did not move from this answer',
    },
  },
  async () => {
    const session = await connectedSession();

    const homed = session.homeAxis();
    await vi.waitFor(() => expect(core.writes).toEqual([MSG_WRITE_MANUAL_MOVE]));
    core.polls.push([{ event: 'nack', command: MSG_WRITE_MANUAL_MOVE, reason: NACK_REASON.MOTION_DISABLED }]);

    expect(await homed).toEqual({ outcome: 'refused', reason: NACK_REASON.MOTION_DISABLED });
  },
);
