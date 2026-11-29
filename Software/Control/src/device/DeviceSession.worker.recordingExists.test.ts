/**
 * How a connected session tells whether the machine's SD card already holds a
 * recording under a name. It asks for the recording's first sample, the same
 * request a download makes: the card answers with data when the file is there
 * and refuses with SD_READ_FAILED when it is not.
 */
import { afterEach, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { MSG_WRITE_FILE_DOWNLOAD, NACK_REASON } from '@/protocol/generated/protoemb';
import { DeviceSession } from './DeviceSession.worker';

// What the session asked the protocol core, and how the stand-in card answers
// each request in turn. vi.mock is hoisted above the imports, so the record it
// writes into has to be hoisted with it.
const core = vi.hoisted(() => ({
  queries: [] as Array<{ command: number; data: Uint8Array }>,
  replies: [] as unknown[],
  // One answer per request, taken in order: 'data', or a NACK reason.
  answers: [] as Array<'data' | number>,
}));

vi.mock('@/wasm/protoemb_runtime.js', () => ({
  default: () => Promise.resolve(),
  WasmClient: class {
    register_periodic(): void {}
    register_periodic_with_timeout(): void {}
    poll(): unknown[] {
      return core.replies.splice(0);
    }
    take_outgoing(): Uint8Array {
      return new Uint8Array(0);
    }
    feed_bytes(): void {}
    query(command: number, data: Uint8Array): void {
      core.queries.push({ command, data: Uint8Array.from(data) });
      const answer = core.answers.shift() ?? 'data';
      core.replies.push(
        answer === 'data'
          ? { event: 'data', command, payload: new Uint8Array(0) }
          : { event: 'nack', command, reason: answer },
      );
    }
    write(): void {}
    read(): void {}
    clear_queue(): void {}
    get_stored(): unknown[] {
      return [];
    }
  },
}));
vi.mock('@/wasm/protoemb_runtime_bg.wasm?url', () => ({ default: 'protoemb_runtime_bg.wasm' }));

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn();
  core.queries.length = 0;
  core.replies.length = 0;
  core.answers.length = 0;
});

async function connectedSession(): Promise<DeviceSession> {
  const session = new DeviceSession();
  cleanups.push(() => session.disconnect());
  await session.connect({ readable: new ReadableStream<Uint8Array>(), writable: new WritableStream<Uint8Array>() });
  return session;
}

function askedName(query: { data: Uint8Array }): string {
  return new TextDecoder().decode(query.data.slice(0, 16)).replace(/\0+$/, '');
}

behaviour(
  {
    id: 'session.recording-on-card-found',
    covers: 'src/device/DeviceSession.worker.ts#DeviceSession.recordingExists',
    given: 'a run name whose recording the machine holds on its SD card, even an empty one',
    expect: {
      'reported-present': 'the session reports a recording under that name',
      'asked-by-name': 'it asks the machine for that name, as a download request',
    },
  },
  async () => {
    const session = await connectedSession();
    core.answers.push('data');
    await expect(session.recordingExists('000001')).resolves.toBe(true);
    expect(core.queries).toHaveLength(1);
    expect(core.queries[0].command).toBe(MSG_WRITE_FILE_DOWNLOAD);
    expect(askedName(core.queries[0])).toBe('000001');
  },
);

behaviour(
  {
    id: 'session.recording-not-on-card',
    covers: 'src/device/DeviceSession.worker.ts#DeviceSession.recordingExists',
    given: 'a run name the machine has no recording for, so it refuses the request as a file it cannot read',
    expect: {
      'reported-absent': 'the session reports no recording under that name',
    },
  },
  async () => {
    const session = await connectedSession();
    core.answers.push(NACK_REASON.SD_READ_FAILED);
    await expect(session.recordingExists('000002')).resolves.toBe(false);
  },
);

behaviour(
  {
    id: 'session.recording-check-waits-for-busy-card',
    covers: 'src/device/DeviceSession.worker.ts#DeviceSession.recordingExists',
    given: 'a machine still writing the last recording when asked about a name, and answering once it has finished',
    expect: {
      'asked-again': 'the session asks again and reports what the machine then answers',
    },
    why: {
      'asked-again': 'the card answers nothing about its files while a recording is open, and that passes on its own',
    },
  },
  async () => {
    const session = await connectedSession();
    core.answers.push(NACK_REASON.SD_BUSY, NACK_REASON.SD_READ_FAILED);
    await expect(session.recordingExists('000003')).resolves.toBe(false);
    expect(core.queries).toHaveLength(2);
  },
);

behaviour(
  {
    id: 'session.recording-check-refused-otherwise',
    covers: 'src/device/DeviceSession.worker.ts#DeviceSession.recordingExists',
    given: 'a machine that refuses the question for a reason that says nothing about the file',
    expect: {
      'fails-with-reason': 'the check fails with an error naming the reason',
    },
    why: {
      'fails-with-reason': 'a run is never started under a name that could still be in use',
    },
  },
  async () => {
    const session = await connectedSession();
    core.answers.push(NACK_REASON.BAD_SIZE);
    await expect(session.recordingExists('000004')).rejects.toThrow(/BAD_SIZE/);
  },
);
