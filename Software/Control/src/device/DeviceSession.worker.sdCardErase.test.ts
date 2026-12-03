/**
 * Erasing the machine's SD card as the device worker runs it: the erase
 * request, answered or refused, and the read of where the erase stands. The
 * protocol core here is a stand-in that replays scripted poll results, one
 * batch per tick, and records what it is asked to send.
 */
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { MSG_READ_SD_CARD_ERASE_STATUS, MSG_WRITE_SD_CARD_ERASE, NACK_REASON } from '@/protocol/generated/protoemb';
import { DeviceSession } from './DeviceSession.worker';

const core = vi.hoisted(() => ({
  /** Poll results still to come, one batch per tick. */
  polls: [] as unknown[][],
  /** Commands the session handed the core to write. */
  writes: [] as number[],
  /** Commands the session asked the core to read. */
  reads: [] as number[],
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
    read(command: number): void {
      core.reads.push(command);
    }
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
  core.reads.length = 0;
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
    id: 'session.sd-card-erase-request',
    covers: 'src/device/DeviceSession.worker.ts#DeviceSession.eraseSdCard',
    given: 'the app asks the machine to erase its SD card, once acknowledged and once refused because motion is on',
    expect: {
      'erase-sent': 'one erase request goes to the machine each time',
      'accepted': 'the acknowledged request reports that the erase started',
      'refused-with-reason': "the refused request reports the refusal with the machine's reason",
    },
  },
  async () => {
    const session = await connectedSession();

    const acked = session.eraseSdCard();
    await vi.waitFor(() => expect(core.writes).toEqual([MSG_WRITE_SD_CARD_ERASE]));
    core.polls.push([{ event: 'ack', command: MSG_WRITE_SD_CARD_ERASE }]);
    expect(await acked).toEqual({ outcome: 'accepted' });

    const refused = session.eraseSdCard();
    await vi.waitFor(() => expect(core.writes).toEqual([MSG_WRITE_SD_CARD_ERASE, MSG_WRITE_SD_CARD_ERASE]));
    core.polls.push([{ event: 'nack', command: MSG_WRITE_SD_CARD_ERASE, reason: NACK_REASON.MOTION_ENABLED }]);
    expect(await refused).toEqual({ outcome: 'refused', reason: NACK_REASON.MOTION_ENABLED });
  },
);

behaviour(
  {
    id: 'session.sd-card-erase-status-read',
    covers: 'src/device/DeviceSession.worker.ts#DeviceSession.readSdCardEraseStatus',
    given: 'the app reads where the erase of the SD card stands, and the machine answers that it is under way with 1,234 files removed, then that it is done',
    expect: {
      'read-sent': 'each read asks the machine for the erase status',
      'erasing-read': 'the first answer reads as under way, with 1,234 files removed',
      'done-read': 'the second reads as done',
    },
  },
  async () => {
    const session = await connectedSession();

    const erasing = session.readSdCardEraseStatus();
    await vi.waitFor(() => expect(core.reads).toEqual([MSG_READ_SD_CARD_ERASE_STATUS]));
    core.polls.push([{ event: 'data', command: MSG_READ_SD_CARD_ERASE_STATUS, payload: [1, 0xd2, 0x04, 0, 0] }]);
    expect(await erasing).toEqual({ state: 'erasing', filesRemoved: 1234 });

    const done = session.readSdCardEraseStatus();
    await vi.waitFor(() => expect(core.reads).toEqual([MSG_READ_SD_CARD_ERASE_STATUS, MSG_READ_SD_CARD_ERASE_STATUS]));
    core.polls.push([{ event: 'data', command: MSG_READ_SD_CARD_ERASE_STATUS, payload: [2, 0xd2, 0x04, 0, 0] }]);
    expect(await done).toEqual({ state: 'done', filesRemoved: 1234 });
  },
);
