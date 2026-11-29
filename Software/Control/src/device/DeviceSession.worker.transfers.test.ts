/**
 * What a long transfer on the link does to the operator's other commands: a
 * test-program upload, which a stop ends before the test starts, and a
 * test-data download, which other commands take turns with part by part.
 *
 * The protocol core here is a stand-in that records what the session hands it
 * to send, and answers one request per `answerNext()`, oldest first, as the
 * real link does.
 */
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import {
  MSG_WRITE_FILE_DOWNLOAD,
  MSG_WRITE_MANUAL_MOVE,
  MSG_WRITE_MOTION_ENABLE,
  MSG_WRITE_TEST_MOVE,
  MSG_WRITE_TEST_RUN,
  STOREDSAMPLE_WIRE_SIZE,
} from '@/protocol/generated/protoemb';
import { ABORT_ERROR_MESSAGE, DOWNLOAD_STOPPED_MESSAGE, DOWNLOAD_UNANSWERED_RETRY_DELAY_MS } from './sessionPolicy';
import { clearLog, logSnapshot } from '@/diagnostics/log';
import { DeviceSession } from './DeviceSession.worker';

interface Request {
  kind: 'write' | 'query';
  command: number;
}

const core = vi.hoisted(() => ({
  /** Poll results still to come, one batch per tick. */
  polls: [] as unknown[][],
  /** Requests the session handed the core, in order, as `write:<command>` or `query:<command>`. */
  sent: [] as string[],
  /** Requests not answered yet, oldest first. */
  unanswered: [] as Array<{ kind: 'write' | 'query'; command: number }>,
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
      core.sent.push(`write:${command}`);
      core.unanswered.push({ kind: 'write', command });
    }
    query(command: number): void {
      core.sent.push(`query:${command}`);
      core.unanswered.push({ kind: 'query', command });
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
  core.sent.length = 0;
  core.unanswered.length = 0;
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

/** Answer the oldest request: acknowledge a write, or send `samples` stored samples for a query. */
function answerNext(samples = 0): Request {
  const request = core.unanswered.shift();
  if (request === undefined) throw new Error('nothing to answer');
  core.polls.push([
    request.kind === 'write'
      ? { event: 'ack', command: request.command }
      : { event: 'data', command: request.command, payload: new Uint8Array(samples * STOREDSAMPLE_WIRE_SIZE) },
  ]);
  return request;
}

/**
 * Give up on the oldest request, as the protocol core does when no answer
 * comes in time: it reports the framed request it gave up on
 * (Protocol/ProtoEmb/framing: sync, read/write type, command).
 */
function timeOutNext(): void {
  const request = core.unanswered.shift();
  if (request === undefined) throw new Error('nothing to time out');
  core.polls.push([{ event: 'timeout', frame: [0x55, 0x01, request.command, 0] }]);
}

/** Wait until the session has handed the core `count` requests. */
async function sentCount(count: number): Promise<void> {
  await vi.waitFor(() => expect(core.sent.length).toBe(count));
}

const write = (command: number) => `write:${command}`;
const query = (command: number) => `query:${command}`;

/** A program long enough to need several batches of moves. */
const LONG_PROGRAM = ['G90', ...Array.from({ length: 100 }, (_, i) => `G1 X${(i % 10) + 1} F5`), 'G122'];

/** A full part of a download, then the short last one. */
const FULL_PART = 100;
const LAST_PART = 3;

behaviour(
  {
    id: 'session.disable-during-upload-stops-start',
    covers: 'src/device/DeviceSession.worker.ts#DeviceSession.setMotionEnabled',
    given: 'Disable motion pressed while a test program of several batches is uploading',
    expect: {
      'disable-sent-at-once':
        'the disable goes to the machine while the upload is still waiting for its current batch to be acknowledged',
      'test-never-started': 'no further batch is sent and the test is never started',
      'run-reports-stop': 'the run fails, saying motion was disabled before the program finished uploading',
    },
    why: {
      'test-never-started':
        'disabling motion is a stop, and a test started after it would move the gantry the operator just stopped',
    },
  },
  async () => {
    const session = await connectedSession();

    const run = session.runTest({ gcode: LONG_PROGRAM, gcodeId: '000017', testDataId: '000017', gaugeLengthMm: 10 });
    await sentCount(1);
    answerNext(); // the program file is opened
    await sentCount(2); // the first batch is out

    const disabled = session.setMotionEnabled(false);
    await sentCount(3);
    expect(core.sent[2]).toBe(write(MSG_WRITE_MOTION_ENABLE));

    answerNext(); // the first batch
    answerNext(); // the disable
    const result = await run;

    expect(await disabled).toEqual({ outcome: 'accepted' });
    // After the disable, only the program file is opened again to clear it.
    expect(core.sent.slice(3)).toEqual([write(MSG_WRITE_TEST_MOVE)]);
    expect(core.sent).not.toContain(write(MSG_WRITE_TEST_RUN));
    expect(result).toMatchObject({ success: false, error: ABORT_ERROR_MESSAGE });
  },
);

behaviour(
  {
    id: 'session.stop-logged-as-operation',
    covers: 'src/device/DeviceSession.worker.ts#DeviceSession.setMotionEnabled',
    given: 'Disable motion pressed while a test program is uploading',
    expect: {
      'own-operation': 'the session log records the disable as a motion-enable operation of its own, separate from the upload',
      'frame-tagged': "the disable's outgoing frame carries that operation's number",
      'ends-after-answer': 'the operation is logged as ended once the machine has answered the disable',
    },
    why: {
      'own-operation':
        'a bug report reads which request went out for which button, and the disable now overtakes the upload it interrupts',
    },
  },
  async () => {
    const session = await connectedSession();
    const run = session.runTest({ gcode: LONG_PROGRAM, gcodeId: '000025', testDataId: '000025', gaugeLengthMm: 10 });
    await sentCount(1);
    answerNext(); // the program file is opened
    await sentCount(2);
    clearLog();

    const disabled = session.setMotionEnabled(false);
    await sentCount(3);
    answerNext(); // the batch
    answerNext(); // the disable
    await disabled;
    await run;

    const proto = logSnapshot().entries.filter((e) => e.cat === 'proto');
    const start = proto.find((e) => e.tag === 'op-start' && e.msg === 'setMotionEnabled');
    const op = (start?.data as { op?: number } | undefined)?.op;
    expect(op).toBeDefined();
    const runOp = proto.find((e) => e.tag === 'test-failed')?.data as { op?: number } | undefined;
    expect(runOp?.op).not.toBe(op);
    const tx = proto.find((e) => e.tag === 'tx' && String(e.msg).startsWith('WRITE_MOTION_ENABLE'));
    expect((tx?.data as { op?: number } | undefined)?.op).toBe(op);
    const ack = proto.findIndex((e) => e.tag === 'ack' && String(e.msg).startsWith('WRITE_MOTION_ENABLE'));
    const end = proto.findIndex((e) => e.tag === 'op-end' && (e.data as { op?: number } | undefined)?.op === op);
    expect(ack).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(ack);
  },
);

behaviour(
  {
    id: 'session.jog-before-stop-withheld',
    covers: 'src/device/DeviceSession.worker.ts#DeviceSession.manualMove',
    given: 'a jog pressed while a test program is uploading, then STOP pressed before the jog gets its turn',
    expect: {
      'jog-never-sent': 'none of the jog\'s moves is sent to the machine',
      'jog-reports-withheld': 'the jog reports that it was not sent because motion was disabled first',
    },
    why: {
      'jog-never-sent': 'nothing the operator asked for before a stop may move the gantry after it',
    },
  },
  async () => {
    const session = await connectedSession();

    const run = session.runTest({ gcode: LONG_PROGRAM, gcodeId: '000018', testDataId: '000018', gaugeLengthMm: 10 });
    await sentCount(1);
    answerNext();
    await sentCount(2);
    const jog = session.manualMove(1, 5);
    const stopped = session.emergencyStop();
    await sentCount(3);
    answerNext(); // the first batch
    answerNext(); // the disable
    await run;
    await stopped;

    expect(await jog).toEqual({ outcome: 'withheld', why: 'Motion was disabled before it was sent.' });
    expect(core.sent).not.toContain(write(MSG_WRITE_MANUAL_MOVE));
  },
);

behaviour(
  {
    id: 'session.enable-before-stop-withheld',
    covers: 'src/device/DeviceSession.worker.ts#DeviceSession.setMotionEnabled',
    given: 'Enable motion pressed while a test program is uploading, then STOP pressed before the enable gets its turn',
    expect: {
      'only-the-stop-sent': "the only motion-enable command the machine receives is the STOP's disable",
      'enable-reports-withheld': 'the enable reports that it was not sent because motion was disabled first',
    },
    why: {
      'only-the-stop-sent': 'an enable sent after the stop would turn motion back on behind the operator',
    },
  },
  async () => {
    const session = await connectedSession();

    const run = session.runTest({ gcode: LONG_PROGRAM, gcodeId: '000026', testDataId: '000026', gaugeLengthMm: 10 });
    await sentCount(1);
    answerNext();
    await sentCount(2);
    const enabled = session.setMotionEnabled(true);
    const stopped = session.emergencyStop();
    await sentCount(3);
    answerNext(); // the first batch
    answerNext(); // the disable
    await run;
    await stopped;

    expect(await enabled).toEqual({ outcome: 'withheld', why: 'Motion was disabled before it was sent.' });
    expect(core.sent.filter((r) => r === write(MSG_WRITE_MOTION_ENABLE))).toHaveLength(1);
  },
);

behaviour(
  {
    id: 'session.jog-between-download-parts',
    covers: 'src/device/DeviceSession.worker.ts#DeviceSession.downloadTestFile',
    given: 'a jog pressed while a recorded test is downloading part by part',
    expect: {
      'jog-between-parts':
        "the jog's moves go to the machine as soon as the part being downloaded arrives, ahead of the next part",
      'download-completes': 'the download still returns every part',
    },
    why: {
      'jog-between-parts': 'a long recording takes tens of seconds to download, and a jog that waited for it would move the gantry long after it was pressed',
    },
  },
  async () => {
    const session = await connectedSession();

    const download = session.downloadTestFile('000019');
    await sentCount(1);
    const jog = session.manualMove(1, 5);
    answerNext(FULL_PART);
    await sentCount(2);
    answerNext(); // G91
    await sentCount(3);
    answerNext(); // G0
    expect(await jog).toEqual({ outcome: 'accepted' });
    await sentCount(4);
    answerNext(LAST_PART);
    const result = await download;

    expect(core.sent).toEqual([
      query(MSG_WRITE_FILE_DOWNLOAD),
      write(MSG_WRITE_MANUAL_MOVE),
      write(MSG_WRITE_MANUAL_MOVE),
      query(MSG_WRITE_FILE_DOWNLOAD),
    ]);
    expect(result).toMatchObject({ success: true, sampleBytes: (FULL_PART + LAST_PART) * STOREDSAMPLE_WIRE_SIZE });
  },
);

behaviour(
  {
    id: 'session.disable-during-download',
    covers: 'src/device/DeviceSession.worker.ts#DeviceSession.setMotionEnabled',
    given: 'Disable motion pressed while a recorded test is downloading',
    expect: {
      'disable-sent-at-once': 'the disable goes to the machine while the download is still waiting for its current part',
      'download-continues': 'the download carries on and returns every part',
    },
    why: {
      'download-continues': 'a download moves nothing, so disabling motion leaves it to finish',
    },
  },
  async () => {
    const session = await connectedSession();

    const download = session.downloadTestFile('000020');
    await sentCount(1);
    const disabled = session.setMotionEnabled(false);
    await sentCount(2);
    expect(core.sent[1]).toBe(write(MSG_WRITE_MOTION_ENABLE));

    answerNext(FULL_PART);
    answerNext(); // the disable
    expect(await disabled).toEqual({ outcome: 'accepted' });
    await sentCount(3);
    answerNext(LAST_PART);

    expect(await download).toMatchObject({
      success: true,
      sampleBytes: (FULL_PART + LAST_PART) * STOREDSAMPLE_WIRE_SIZE,
    });
  },
);

behaviour(
  {
    id: 'session.stop-ends-download',
    covers: 'src/device/DeviceSession.worker.ts#DeviceSession.emergencyStop',
    given: 'STOP pressed while a recorded test is downloading',
    expect: {
      'disable-sent-at-once': 'the disable goes to the machine while the download is still waiting for its current part',
      'download-ends': 'the download ends before asking for its next part, saying it was aborted by the emergency stop',
      'retry-downloads': 'downloading the same test again afterwards returns every part',
    },
    why: {
      'download-ends': 'STOP halts everything the app is doing with the machine, and the run stays downloadable',
    },
  },
  async () => {
    const session = await connectedSession();

    const download = session.downloadTestFile('000024');
    await sentCount(1);
    const stopped = session.emergencyStop();
    await sentCount(2);
    expect(core.sent[1]).toBe(write(MSG_WRITE_MOTION_ENABLE));

    answerNext(FULL_PART);
    answerNext(); // the disable
    expect(await stopped).toEqual({ outcome: 'accepted' });
    expect(await download).toMatchObject({ success: false, error: DOWNLOAD_STOPPED_MESSAGE });
    expect(core.sent).toHaveLength(2);

    const again = session.downloadTestFile('000024');
    await sentCount(3);
    answerNext(FULL_PART);
    await sentCount(4);
    answerNext(LAST_PART);
    expect(await again).toMatchObject({
      success: true,
      sampleBytes: (FULL_PART + LAST_PART) * STOREDSAMPLE_WIRE_SIZE,
    });
  },
);

behaviour(
  {
    id: 'session.unanswered-download-part-retried',
    covers: 'src/device/DeviceSession.worker.ts#DeviceSession.downloadTestFile',
    given: 'a recorded test downloading part by part, whose second part the machine leaves unanswered once',
    expect: {
      'asked-again-after-pause':
        'the unanswered part is asked for again once a pause has passed in which a late answer to the first request would have arrived',
      'download-completes': 'the download finishes with every part, each of them once',
    },
    why: {
      'asked-again-after-pause':
        'a late answer arriving after the second request went out would be taken for its answer, and every later part would then carry the data of the part before it',
      'download-completes': 'one lost reply on a long download must not throw away the parts already downloaded',
    },
  },
  async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const session = await connectedSession();

    const download = session.downloadTestFile('000021');
    await sentCount(1);
    answerNext(FULL_PART);
    await sentCount(2);
    timeOutNext();
    await vi.advanceTimersByTimeAsync(DOWNLOAD_UNANSWERED_RETRY_DELAY_MS - 100);
    expect(core.sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(200);
    await sentCount(3);
    answerNext(LAST_PART);

    expect(core.sent).toEqual([
      query(MSG_WRITE_FILE_DOWNLOAD),
      query(MSG_WRITE_FILE_DOWNLOAD),
      query(MSG_WRITE_FILE_DOWNLOAD),
    ]);
    expect(await download).toMatchObject({
      success: true,
      sampleBytes: (FULL_PART + LAST_PART) * STOREDSAMPLE_WIRE_SIZE,
    });
  },
);

behaviour(
  {
    id: 'session.download-ends-when-link-lost',
    covers: 'src/device/DeviceSession.worker.ts#DeviceSession.downloadTestFile',
    given:
      'a recorded test downloading part by part, whose second part goes unanswered, and the link closed during the pause before that part is asked for again',
    expect: {
      'fails-at-once': 'the download fails as soon as the pause ends, saying the machine is disconnected',
      'nothing-more-asked': 'no further part is asked for',
    },
    why: {
      'fails-at-once': 'a part asked for over a closed link is never answered, and the operator would wait out every retry for nothing',
    },
  },
  async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const session = await connectedSession();

    const download = session.downloadTestFile('000023');
    let settled = false;
    void download.then(() => {
      settled = true;
    });
    await sentCount(1);
    answerNext(FULL_PART);
    await sentCount(2);
    timeOutNext();
    await vi.advanceTimersByTimeAsync(100);
    await session.disconnect();
    await vi.advanceTimersByTimeAsync(DOWNLOAD_UNANSWERED_RETRY_DELAY_MS);

    expect(settled).toBe(true);
    expect(await download).toMatchObject({ success: false, error: 'disconnected' });
    expect(core.sent).toHaveLength(2);
  },
);

behaviour(
  {
    id: 'session.long-run-name-refused',
    covers: 'src/device/DeviceSession.worker.ts#DeviceSession.runTest',
    given: 'a test started under the seven-character name 1000000',
    expect: {
      'nothing-sent': 'nothing is sent to the machine',
      'run-fails-naming-limit':
        'the run fails, saying the name is longer than the six characters the machine stores a run under',
    },
    why: {
      'nothing-sent':
        'the machine would record the run as 100000, over the run of that name, and the download asking for 1000000 would never find it',
    },
  },
  async () => {
    const session = await connectedSession();

    const result = await session.runTest({
      gcode: ['G90', 'G1 X1 F5', 'G122'],
      gcodeId: '1000000',
      testDataId: '1000000',
      gaugeLengthMm: 10,
    });

    expect(core.sent).toEqual([]);
    expect(result).toMatchObject({
      success: false,
      error: 'Test run name "1000000" is longer than the 6 characters the machine stores a run under.',
    });
  },
);
