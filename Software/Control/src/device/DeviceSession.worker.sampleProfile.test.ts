/**
 * The sample profile as the device worker sends it at the start of a test:
 * the limits the firmware enforces must reach it as the operator set them.
 *
 * The protocol core is a stand-in that acknowledges every write and records
 * what it was sent.
 */
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { decodeSampleProfile, MSG_WRITE_SAMPLE_PROFILE_WRITE } from '@/protocol/generated/protoemb';
import { DeviceSession } from './DeviceSession.worker';

const core = vi.hoisted(() => ({
  polls: [] as unknown[][],
  writes: [] as Array<{ command: number; data: Uint8Array }>,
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
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn();
  vi.useRealTimers();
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
    id: 'session.sample-profile-sent-as-set',
    covers: 'src/device/DeviceSession.worker.ts#DeviceSession.writeSampleProfile',
    given: 'a sample profile with a 2.6 mm displacement limit and a 0.4 mm/s speed limit, written to the machine',
    expect: {
      'limits-unrounded': 'the machine receives 2.6 mm and 0.4 mm/s, with their fractions',
    },
  },
  async () => {
    const session = await connectedSession();
    const result = await session.writeSampleProfile({
      maxForce: 20,
      maxVelocity: 0.4,
      maxDisplacement: 2.6,
      sampleWidth: 10,
      sampleThickness: 2,
      serial: 'S1',
    });

    expect(result).toEqual({ outcome: 'accepted' });
    const sent = core.writes.find((w) => w.command === MSG_WRITE_SAMPLE_PROFILE_WRITE);
    expect(sent).toBeDefined();
    const profile = decodeSampleProfile(sent!.data);
    expect(profile.maxDisplacement).toBeCloseTo(2.6, 6);
    expect(profile.maxVelocity).toBeCloseTo(0.4, 6);
  },
);

behaviour(
  {
    id: 'session.sample-profile-beyond-range-not-sent',
    covers: 'src/device/DeviceSession.worker.ts#DeviceSession.writeSampleProfile',
    given: 'a sample profile whose displacement limit, 4295 mm, is more than the machine can hold',
    expect: {
      'refused-with-reason': 'the write is refused with a sentence naming the displacement limit',
      'nothing-sent': 'nothing is sent to the machine',
    },
  },
  async () => {
    const session = await connectedSession();
    await expect(
      session.writeSampleProfile({
        maxForce: 20,
        maxVelocity: 1,
        maxDisplacement: 4295,
        sampleWidth: 10,
        sampleThickness: 2,
        serial: 'S1',
      }),
    ).rejects.toThrow('Max displacement of 4295 mm is more than the machine can hold');
    expect(core.writes.filter((w) => w.command === MSG_WRITE_SAMPLE_PROFILE_WRITE)).toHaveLength(0);
  },
);
