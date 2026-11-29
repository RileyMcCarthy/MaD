/**
 * STOP as the device worker sends it: the disable goes to the machine at
 * once, and each STOP is answered by the acknowledgement of its own disable.
 *
 * The protocol core here is a stand-in that records what the session hands it
 * to send and replays scripted poll results, one batch per tick. Like the real
 * link, it answers requests one at a time, in the order they were sent.
 */
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { MSG_WRITE_MOTION_ENABLE } from '@/protocol/generated/protoemb';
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
  vi.useRealTimers();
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

const ack = (command: number) => [{ event: 'ack', command }];

behaviour(
  {
    id: 'session.repeated-stop-each-acknowledged',
    covers: 'src/device/DeviceSession.worker.ts#DeviceSession.emergencyStop',
    given: 'STOP pressed three times in quick succession, and the machine acknowledging each disable in turn',
    expect: {
      'each-sent': 'each press sends its own disable to the machine',
      'each-acknowledged': 'every press reports that the machine acknowledged it',
    },
    why: {
      'each-acknowledged':
        'a press reported as unacknowledged tells the operator to check the machine has stopped, when it has',
    },
  },
  async () => {
    const session = await connectedSession();

    const stops = [session.emergencyStop(), session.emergencyStop(), session.emergencyStop()];
    await vi.waitFor(() =>
      expect(core.writes).toEqual([MSG_WRITE_MOTION_ENABLE, MSG_WRITE_MOTION_ENABLE, MSG_WRITE_MOTION_ENABLE]),
    );
    core.polls.push(ack(MSG_WRITE_MOTION_ENABLE), ack(MSG_WRITE_MOTION_ENABLE), ack(MSG_WRITE_MOTION_ENABLE));

    expect(await Promise.all(stops)).toEqual([
      { outcome: 'accepted' },
      { outcome: 'accepted' },
      { outcome: 'accepted' },
    ]);
  },
);

behaviour(
  {
    id: 'session.stop-waits-for-its-own-ack',
    covers: 'src/device/DeviceSession.worker.ts#DeviceSession.resolveWaiter',
    given: 'STOP pressed while a motion-enable is waiting for its acknowledgement, which shares the disable\'s command number',
    expect: {
      'enable-answered-first': 'the first acknowledgement answers the motion-enable, sent first',
      'stop-answered-second': 'the STOP reports acknowledged only once the second acknowledgement arrives',
    },
    why: {
      'stop-answered-second': 'the machine answers requests in the order they were sent',
    },
  },
  async () => {
    const session = await connectedSession();

    const enabled = session.setMotionEnabled(true);
    await vi.waitFor(() => expect(core.writes).toEqual([MSG_WRITE_MOTION_ENABLE]));
    let stopAnswered = false;
    const stopped = session.emergencyStop().then((result) => {
      stopAnswered = true;
      return result;
    });
    await vi.waitFor(() => expect(core.writes).toEqual([MSG_WRITE_MOTION_ENABLE, MSG_WRITE_MOTION_ENABLE]));

    core.polls.push(ack(MSG_WRITE_MOTION_ENABLE));
    expect(await enabled).toEqual({ outcome: 'accepted' });
    expect(stopAnswered).toBe(false);

    core.polls.push(ack(MSG_WRITE_MOTION_ENABLE));
    expect(await stopped).toEqual({ outcome: 'accepted' });
  },
);

behaviour(
  {
    id: 'session.stop-outlasts-unanswered-enable',
    covers: 'src/device/DeviceSession.worker.ts#DeviceSession.setMotionEnabled',
    given:
      'STOP pressed while a motion-enable the machine never answers is waiting, and the machine then acknowledging the disable',
    expect: {
      'enable-unanswered': 'the motion-enable reports that the machine did not answer',
      'stop-acknowledged': 'the STOP reports that the machine acknowledged its disable',
    },
    why: {
      'stop-acknowledged':
        'the protocol core gives up on the motion-enable two seconds after sending it, which must settle the motion-enable and leave the STOP, sharing its command number, waiting for its own answer',
    },
  },
  async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const session = await connectedSession();

    const enabled = session.setMotionEnabled(true);
    await vi.waitFor(() => expect(core.writes).toEqual([MSG_WRITE_MOTION_ENABLE]));
    const stopped = session.emergencyStop();
    await vi.waitFor(() => expect(core.writes).toEqual([MSG_WRITE_MOTION_ENABLE, MSG_WRITE_MOTION_ENABLE]));

    // The core sends the enable a moment after it is asked for, and gives up two seconds later.
    await vi.advanceTimersByTimeAsync(2010);
    core.polls.push([{ event: 'timeout', frame: [0x55, 0x01, MSG_WRITE_MOTION_ENABLE, 1, 0, 1, 0] }]);
    expect(await enabled).toEqual({ outcome: 'unanswered' });

    core.polls.push(ack(MSG_WRITE_MOTION_ENABLE));
    expect(await stopped).toEqual({ outcome: 'accepted' });
  },
);
