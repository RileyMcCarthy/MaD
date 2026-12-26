/**
 * Device session worker.
 *
 * Runs in a dedicated Web Worker and owns ALL device I/O + protocol state:
 *   - the WebAssembly protocol client (framing, CRC, queue, ring buffers, timeouts)
 *   - the Web Serial read loop (transferred `ReadableStream` → `feed_bytes`)
 *   - the poll loop (`poll()` → decode → emit events; drain `take_outgoing()` → write)
 *
 * The main thread opens the port (user gesture) and transfers its readable/
 * writable streams here, then drives high-level operations over Comlink.
 *
 * The worker's entry point is deviceWorkerEntry.ts, which exposes one
 * DeviceSession. Importing this module neither exposes anything nor loads the
 * protocol core, so a test can build a session without a worker scope.
 */

import init, { WasmClient } from '@/wasm/protoemb_runtime.js';
import wasmUrl from '@/wasm/protoemb_runtime_bg.wasm?url';
import { logger, setLogSink, flushLog, nowMs, type LogBatchSink } from '@/diagnostics/log';
import { byteRing, failedPayload, type RawByteWindow } from '@/diagnostics/byteRing';
import { commandName, isPeriodicCommand, requestOf, summariseGcode, type CommandDir } from './commandNames';
import { nackReasonName, nackReasonText } from './nackReason';
import {
  decodeSample,
  decodeMachineState,
  decodeMachineConfiguration,
  decodeSampleProfile,
  decodeFirmwareVersion,
  decodeDeviceInfo,
  decodeSdCardEraseStatus,
  decodeProgramCheck,
  decodeNotification,
  encodeMachineConfiguration,
  encodeTestRun,
  GCode,
  Move as ProtoMove,
  MSG_READ_SAMPLE,
  MSG_READ_STATE,
  MSG_READ_MACHINE_CONFIGURATION,
  MSG_READ_FIRMWARE_VERSION,
  MSG_READ_SAMPLE_PROFILE,
  MSG_READ_DEVICE_INFO,
  MSG_READ_SD_CARD_ERASE_STATUS,
  MSG_READ_PROGRAM_CHECK,
  MSG_WRITE_MACHINE_CONFIGURATION_WRITE,
  MSG_WRITE_MOTION_ENABLE,
  MSG_WRITE_TEST_RUN,
  MSG_WRITE_MANUAL_MOVE,
  MSG_WRITE_TEST_MOVE,
  MSG_WRITE_TEST_WAVEFORM,
  MSG_WRITE_SAMPLE_PROFILE_WRITE,
  MSG_WRITE_GAUGE_LENGTH,
  MSG_WRITE_GAUGE_FORCE,
  MSG_WRITE_REBOOT,
  MSG_WRITE_SD_CARD_ERASE,
  MSG_WRITE_FILE_DOWNLOAD,
  NACK_REASON,
  MSG_SAMPLE_PERIOD_MS,
  MSG_STATE_PERIOD_MS,
  STOREDSAMPLE_WIRE_SIZE,
  DEVICEINFO_WIRE_SIZE,
} from '@/protocol/generated/protoemb';
import {
  MachineConfiguration,
  SampleProfile,
  SampleData,
  configToShared,
  configFromShared,
  sampleToShared,
  stateToShared,
  sampleProfileToShared,
  sdCardEraseStatusToShared,
  programCheckToShared,
  type ProgramCheck,
  type SdCardEraseStatus,
  notificationToShared,
  resolveGaugeLengthMm,
  checkProgram,
  gcodeLinesToProgram,
  type ProgramOp,
  programUploads,
  decodeBinarySampleDataToCSV,
  validateAndEncodeMove,
  validateAndEncodeSampleProfile,
} from '@/domain';
import {
  CommandResult,
  ConnectOptions,
  DeviceEvent,
  DeviceEventSink,
  DownloadResult,
  FileDownloadProgress,
  PortStreams,
  RunTestParams,
  RunTestResult,
} from './events';
import {
  ABORT_ERROR_MESSAGE,
  DOWNLOAD_RETRY_DELAY_MS,
  DOWNLOAD_STOPPED_MESSAGE,
  DOWNLOAD_UNANSWERED_RETRY_DELAY_MS,
  NOT_CONNECTED_MESSAGE,
  downloadChunkIsTerminal,
  shouldInvalidatePartialUpload,
  shouldRetryDownloadNack,
  shouldRetryUnansweredPart,
  shouldRetryUpload,
  UPLOAD_DEFAULT_MAX_RETRIES,
} from './sessionPolicy';
import { boundaryCallback } from './boundaryCallback';
import { ACCEPTED, UNANSWERED } from './commandResult';
import { readReplyMismatch, schemaMismatchMessage } from './payloadSchema';
import { RUN_NAME_LENGTH, runNameProblem } from '@/domain/runName';

/** Poll cadence (ms). Faster than the sample period so reads/writes drain promptly. */
const TICK_MS = 4;
/** ~1 minute of samples retained in the WASM ring buffer. */
const SAMPLE_STORAGE_COUNT = Math.max(1, Math.ceil(60_000 / MSG_SAMPLE_PERIOD_MS));
const STATE_STORAGE_COUNT = 10;
/** How long the sample and state polls wait for a reply (ms). The link carries
 *  one request at a time, so a poll the firmware never answers stalls every
 *  update until it is given up: this bounds that gap. Above the slowest reply
 *  seen on the bench (~133 ms) and the firmware's 100 ms partial-frame reset,
 *  so the next poll lands on a clean parser. Writes keep the client timeout. */
const PERIODIC_RESPONSE_TIMEOUT_MS = 250;

let wasmReady: Promise<unknown> | null = null;

/** Start loading the protocol core (once). The worker entry calls this at
 *  startup so the module compiles while the port opens; connect awaits it. */
export function startProtocolCore(): Promise<unknown> {
  wasmReady ??= init({ module_or_path: wasmUrl });
  return wasmReady;
}

interface Waiter {
  match: (e: DeviceEvent) => boolean;
  resolve: (e: DeviceEvent) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  /** Protocol command this waiter expects, so a Rust-side timeout for the same
   *  request can reject it immediately (JS and Rust timeouts then agree). */
  command: number;
  /** Whether that request was a read or a write. Reads and writes share
   *  command ids (READ_STATE and WRITE_MOTION_ENABLE are both 1), so the id
   *  alone would let a lost poll reject an unrelated write's ack waiter. */
  dir: CommandDir;
}

/** An operation on the link, for tagging the frames it produces (see instrumentOp). */
interface ActiveOp {
  id: number;
  name: string;
  /** When it began (nowMs), for its duration in the log. */
  startedAt: number;
  /** The command the operation last sent, and its direction; null until it sends. */
  command: number | null;
  dir: CommandDir | null;
}

/** A request the machine did not answer in time: the protocol core gave up
 *  on it, or its waiter's own timeout ran out. */
class NoAnswerError extends Error {}

/** Why a command asked for before a stop is not sent. */
const STOPPED_WHY = 'Motion was disabled before it was sent.';
const STOPPED: CommandResult = { outcome: 'withheld', why: STOPPED_WHY };

/** Raw event shape from `WasmClient.poll()` (serde-tagged). */
interface RawEvent {
  event: 'ack' | 'nack' | 'data' | 'notification' | 'timeout' | 'error';
  command?: number;
  /** Present on `nack`: the device's reason code (see nackReason.ts). */
  reason?: number;
  payload?: number[] | Uint8Array;
  message?: string;
  /** Present on `timeout`: the framed request that timed out
   *  (frame[1] = read/write type, frame[2] = command). */
  frame?: number[] | Uint8Array;
}

function asciiBytes(value: string, length: number): Uint8Array {
  const buf = new Uint8Array(length);
  for (let i = 0; i < Math.min(value.length, length); i++) {
    buf[i] = value.charCodeAt(i) & 0x7f;
  }
  return buf;
}

/** A `file_download` request: the test name (16 bytes), then the first sample and how many. */
function downloadRequest(testName: string, sampleIndex: number, sampleCount: number): Uint8Array {
  const request = new Uint8Array(24);
  request.set(asciiBytes(testName, 16), 0);
  const view = new DataView(request.buffer);
  view.setUint32(16, sampleIndex, true);
  view.setUint32(20, sampleCount, true);
  return request;
}

const logDev = logger('device');
const logProto = logger('proto');
const logPerf = logger('perf');

/** How often the periodic sample/state traffic is summarised into the log. */
const AGGREGATE_INTERVAL_MS = 1000;
/**
 * How often a *healthy* stream reports in.
 *
 * At one entry per second the 5000-entry ring holds only ~83 minutes of
 * connected time, so a long run silently evicts the connect sequence, the
 * config and the test program — exactly the context a report needs. A heartbeat
 * that only says "still fine" does not deserve that budget, so once the rate is
 * steady it backs off to this. Anything abnormal reports immediately.
 */
const AGGREGATE_STEADY_MS = 10_000;
/** Rate change (as a fraction) that counts as worth reporting early. */
const AGGREGATE_RATE_DELTA = 0.2;

/**
 * Rolls the ~100 Hz periodic traffic up into one entry per second.
 *
 * Logging each sample would evict the entire ring in under a minute and tell
 * you nothing you couldn't get from a rate. What actually matters when the
 * stream misbehaves is the shape of it: how many arrived, how fast, and whether
 * any values were nonsense — a tensile tester reporting NaN or a wild force
 * spike is the bug, not the frame that carried it.
 */
class PeriodicAggregator {
  private windowStart = 0;

  private samples = 0;

  private states = 0;

  private anomalies = 0;

  private firstAnomaly = '';

  private lastForce = Number.NaN;

  private lastPosition = Number.NaN;

  /** When a healthy summary last reached the log, and at what rate. */
  private reportedAt = 0;

  private reportedRate = Number.NaN;

  /**
   * Report a healthy window only when it is the first one, when the rate has
   * moved materially, or when the steady-state interval has elapsed. A stream
   * holding a constant rate is the case that must not consume the ring.
   */
  private shouldReport(now: number, rateHz: number): boolean {
    if (this.reportedAt === 0) return true;
    if (now - this.reportedAt >= AGGREGATE_STEADY_MS) return true;
    if (!Number.isFinite(this.reportedRate)) return true;
    const base = Math.max(this.reportedRate, 1);
    return Math.abs(rateHz - this.reportedRate) / base >= AGGREGATE_RATE_DELTA;
  }

  /**
   * Clear per-session state as well as the window.
   *
   * `reset()` runs after every window, so the backoff bookkeeping deliberately
   * survives it — otherwise a healthy stream would report every second forever.
   * A new connection is different: its first window should always be recorded.
   */
  resetSession(): void {
    this.reportedAt = 0;
    this.reportedRate = Number.NaN;
    this.reset();
  }

  reset(): void {
    this.windowStart = nowMs();
    this.samples = 0;
    this.states = 0;
    this.anomalies = 0;
    this.firstAnomaly = '';
    this.lastForce = Number.NaN;
    this.lastPosition = Number.NaN;
  }

  countState(): void {
    this.states += 1;
  }

  /** Tally a sample and sanity-check it. Hot path: arithmetic only, no allocation. */
  countSample(force: number, position: number): void {
    this.samples += 1;
    if (!Number.isFinite(force) || !Number.isFinite(position)) {
      this.flagAnomaly('non-finite');
    } else if (Math.abs(force) > 1e6 || Math.abs(position) > 1e6) {
      this.flagAnomaly('out-of-range');
    } else if (
      Number.isFinite(this.lastPosition) &&
      Math.abs(position - this.lastPosition) > 100
    ) {
      // >100 mm between consecutive samples at ~100 Hz is not physically
      // reachable on this machine — it means dropped or mis-framed data.
      this.flagAnomaly('position-jump');
    }
    this.lastForce = force;
    this.lastPosition = position;
  }

  private flagAnomaly(kind: string): void {
    this.anomalies += 1;
    if (this.firstAnomaly === '') this.firstAnomaly = kind;
  }

  /** Emit a summary if the window has elapsed. Called from the poll tick. */
  maybeFlush(bytesIn: number, bytesOut: number): void {
    const now = nowMs();
    const elapsed = now - this.windowStart;
    if (elapsed < AGGREGATE_INTERVAL_MS) return;
    if (this.samples > 0 || this.states > 0 || this.anomalies > 0) {
      const rateHz = Math.round((this.samples / elapsed) * 1000 * 10) / 10;
      const data = {
        samples: this.samples,
        states: this.states,
        rateHz,
        bytesIn,
        bytesOut,
        force: Number.isFinite(this.lastForce) ? this.lastForce : null,
        positionMm: Number.isFinite(this.lastPosition) ? this.lastPosition : null,
      };
      if (this.anomalies > 0) {
        logPerf.warn('stream', 'sample stream anomalies', {
          ...data,
          anomalies: this.anomalies,
          firstAnomaly: this.firstAnomaly,
        });
        this.reportedAt = now;
        this.reportedRate = rateHz;
      } else if (this.shouldReport(now, rateHz)) {
        logPerf.debug('stream', undefined, data);
        this.reportedAt = now;
        this.reportedRate = rateHz;
      }
    }
    const carryForce = this.lastForce;
    const carryPosition = this.lastPosition;
    this.reset();
    // Continuity across windows: a jump spanning a window boundary is still a jump.
    this.lastForce = carryForce;
    this.lastPosition = carryPosition;
  }
}

export class DeviceSession {
  private client?: WasmClient;

  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;

  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;

  private timer: ReturnType<typeof setInterval> | null = null;

  private running = false;

  private shuttingDown = false;

  /** How many stops (STOP, Disable motion) this session has sent. A command
   *  that can move the machine notes the count when it is asked for, and is
   *  withheld (an upload ends) once the count has moved: nothing asked for
   *  before a stop moves the machine after it. */
  private stops = 0;

  /** How many times STOP has been pressed this session. STOP is a stop, and
   *  it also ends a download in progress, which Disable motion lets finish. */
  private emergencyStops = 0;

  /** Delivers events to the main thread. A plain function wrapping the Comlink
   *  proxy, never the proxy itself — see boundaryCallback. */
  private sink: ((events: DeviceEvent[]) => Promise<void>) | null = null;

  private waiters: Waiter[] = [];

  private writeChain: Promise<void> = Promise.resolve();

  /** Serializes on-demand request/response operations so only ONE is in flight,
   *  matching the single-in-flight Rust client. A stop's disable is the one
   *  request that skips it; replies settle the oldest waiter for their command
   *  (see resolveWaiter). Periodic sample/state reads are Rust-driven and don't
   *  use this. */
  private opChain: Promise<unknown> = Promise.resolve();

  /** Monotonic id for correlating a user action with the frames it produced. */
  private opSeq = 0;

  /** Undecodable-traffic watchdog: bytes/decoded frames seen at the last check.
   *  Needs no per-connect reset — `DeviceClient.connect()` recreates the worker,
   *  so every session starts from a fresh instance with these at zero. */
  private gibberishAt = 0;

  private gibberishBytes = 0;

  private gibberishEvents = 0;

  /** Replies that could not be read, by command: each is logged once, then counted. */
  private undecodable = new Map<number, number>();

  /** The firmware's version once read, to name it when its replies do not fit. */
  private firmwareVersion: string | null = null;

  /** Warnings already emitted, so a persistently wrong link warns twice, not forever. */
  private gibberishWarnings = 0;

  private activeOp: ActiveOp | null = null;

  private lastSample: SampleData | null = null;

  /** Lightweight throughput/error counters for the diagnostics bundle. */
  private stats = {
    connectedAt: 0,
    bytesIn: 0,
    bytesOut: 0,
    events: 0,
    decoded: 0,
    errors: 0,
    timeouts: 0,
    nacks: 0,
    lastError: '',
    lastErrorAt: 0,
    eventDeliveryFailures: 0,
    /** Replies dropped because they could not be read (see unreadableReply). */
    undecodable: 0,
  };

  private readonly periodic = new PeriodicAggregator();

  /** Register the main-thread event callback. It arrives as a Comlink proxy
   *  and is stored wrapped, so no call site can reach the proxy through
   *  `.call`/`.apply` (see boundaryCallback). */
  setEventSink(sink: DeviceEventSink): void {
    this.sink = boundaryCallback(sink);
  }

  /**
   * Register the main-thread log callback (Comlink proxy), mirroring
   * `setEventSink`. Worker entries batch across this every 250 ms so the merged
   * timeline on the main thread reads as one sequence — see diagnostics/log.
   */
  setLogSink(sink: LogBatchSink): void {
    setLogSink(boundaryCallback(sink));
    logDev.info('worker-ready', 'log sink attached');
  }

  async connect(streams: PortStreams, opts: ConnectOptions = {}): Promise<void> {
    const wasmStart = nowMs();
    await startProtocolCore();
    logDev.info('wasm-init', 'protocol core ready', {
      initMs: Math.round(nowMs() - wasmStart),
    });
    this.client = new WasmClient(opts.responseTimeoutMs ?? 2000);
    this.reader = streams.readable.getReader();
    this.writer = streams.writable.getWriter();
    this.running = true;
    this.lastSample = null;
    this.stats = {
      connectedAt: Date.now(),
      bytesIn: 0,
      bytesOut: 0,
      events: 0,
      decoded: 0,
      errors: 0,
      timeouts: 0,
      nacks: 0,
      lastError: '',
      lastErrorAt: 0,
      eventDeliveryFailures: 0,
      undecodable: 0,
    };
    this.undecodable.clear();
    this.firmwareVersion = null;
    this.client.register_periodic_with_timeout(
      MSG_READ_SAMPLE,
      MSG_SAMPLE_PERIOD_MS,
      SAMPLE_STORAGE_COUNT,
      PERIODIC_RESPONSE_TIMEOUT_MS,
    );
    this.client.register_periodic_with_timeout(
      MSG_READ_STATE,
      MSG_STATE_PERIOD_MS,
      STATE_STORAGE_COUNT,
      PERIODIC_RESPONSE_TIMEOUT_MS,
    );

    byteRing.reset();
    this.periodic.resetSession();
    logDev.info('connect', 'session started', {
      responseTimeoutMs: opts.responseTimeoutMs ?? 2000,
      periodicResponseTimeoutMs: PERIODIC_RESPONSE_TIMEOUT_MS,
      samplePeriodMs: MSG_SAMPLE_PERIOD_MS,
      statePeriodMs: MSG_STATE_PERIOD_MS,
      tickMs: TICK_MS,
    });

    void this.pumpRead();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.emit([{ kind: 'connected' }]);
  }

  async disconnect(): Promise<void> {
    await this.shutdown();
  }

  /** STOP: disable all machine motion as fast as the link allows (see stop),
   *  and end a download in progress before its next part. */
  async emergencyStop(): Promise<CommandResult> {
    this.emergencyStops += 1;
    return this.stop('STOP');
  }

  /**
   * A stop, from STOP or Disable motion: the firmware treats MOTION_ENABLE=false
   * as an immediate stop (clears the motion queue, stops the stepper, ends any
   * running test).
   *
   * The disable skips the operation queue and goes straight to the protocol
   * core, where at most the one request of the operation in progress is ahead
   * of it (operations send one request at a time). Every command that can move
   * the machine and was asked for before it is withheld, and an upload ends
   * before its next batch, so a test being uploaded is never started. Requests
   * already on their way are left to finish: each answer settles the request it
   * belongs to, so every stop waits for the acknowledgement of its own disable,
   * however many are pressed. Disable motion lets a download carry on, since it
   * moves nothing; STOP ends it (see emergencyStop). This is a *software*
   * control stop, not a safety-rated E-stop — the only defence against a
   * frozen host is a firmware host-link watchdog (not present).
   */
  private async stop(source: 'STOP' | 'Disable motion'): Promise<CommandResult> {
    this.stops += 1;
    const op = this.beginOp(source === 'STOP' ? 'emergencyStop' : 'setMotionEnabled');
    logDev.warn('stop', source, { op: op.id, connected: this.running });
    const result = this.client
      ? await this.writeAndAck(MSG_WRITE_MOTION_ENABLE, new Uint8Array([0]), 3000, op)
      : UNANSWERED;
    this.endOp(op);
    return result;
  }

  /**
   * Tear the session down and emit `disconnected`. With a `reason` this is an
   * unexpected loss (unplug / stream death) — the streams are likely already
   * dead, so every close step is best-effort.
   */
  private async shutdown(reason?: string): Promise<void> {
    if (this.shuttingDown || (!this.running && !this.client)) return;
    this.shuttingDown = true;
    this.running = false;
    // An unexpected loss carries a reason; a user-driven disconnect does not.
    if (reason === undefined) {
      logDev.info('disconnect', 'session closed', { ...this.stats });
    } else {
      logDev.error('link-lost', reason, {
        ...this.stats,
        waitersRejected: this.waiters.length,
        ...byteRing.stats(),
      });
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    // Snapshot then immediately null the live handles so a late tick / queued
    // write observes a torn-down session and can't touch a half-closed stream.
    const reader = this.reader;
    const writer = this.writer;
    const writeChain = this.writeChain;
    this.reader = null;
    this.writer = null;
    this.client = undefined;
    this.writeChain = Promise.resolve();
    // Reject any in-flight waiters.
    for (const w of this.waiters.splice(0)) {
      clearTimeout(w.timer);
      w.reject(new Error(reason ?? 'disconnected'));
    }
    // Best-effort close. A half-dead stream (USB unplug) can make cancel/close
    // hang, so cap the whole teardown so disconnect always completes. A step
    // still running when the cap fires keeps its stream locked, and the main
    // thread then cannot close the port: name that step so the log says why.
    let step = 'reader-cancel';
    let finished = false;
    await withTimeout(
      (async () => {
        try {
          await reader?.cancel();
        } catch {
          /* ignore */
        }
        step = 'reader-release';
        try {
          reader?.releaseLock();
        } catch {
          /* ignore */
        }
        step = 'pending-writes';
        try {
          await writeChain;
        } catch {
          /* ignore */
        }
        step = 'writer-close';
        try {
          await writer?.close();
        } catch {
          /* ignore */
        }
        step = 'writer-release';
        try {
          writer?.releaseLock();
        } catch {
          /* ignore */
        }
        finished = true;
      })(),
      TEARDOWN_BUDGET_MS,
    );
    if (!finished) {
      logDev.error('teardown-timeout', `serial teardown did not finish within ${TEARDOWN_BUDGET_MS} ms`, {
        step,
      });
    }
    this.shuttingDown = false;
    this.emit([{ kind: 'disconnected', reason }]);
    // Push the teardown entries across now: if this shutdown is the prelude to a
    // worker termination, the 250 ms batch timer will never fire again and the
    // most diagnostic entries of the whole session would be lost with it.
    flushLog();
  }

  /**
   * Decoded samples currently held in the WASM ring buffer (oldest → newest).
   * Used to seed charts that mount after samples started flowing.
   */
  /** Throughput/error counters for the diagnostics bundle. */
  getDiagnostics(): Record<string, number | string | boolean> {
    return {
      ...this.stats,
      ...byteRing.stats(),
      uptimeMs: this.stats.connectedAt ? Date.now() - this.stats.connectedAt : 0,
      running: this.running,
    };
  }

  /**
   * The raw serial tail, for the bug-report bundle.
   *
   * Deliberately pull-based: the bytes stay in the worker (where they cost one
   * memcpy per chunk) and only cross Comlink when someone actually files a
   * report. Streaming them continuously would double the traffic for data that
   * is discarded 99.9% of the time. Handed over raw (a few typed arrays): the
   * main thread turns it into text, so this read loop is never held up by it.
   */
  getByteTail(): RawByteWindow {
    return byteRing.window();
  }

  getStoredSamples(): SampleData[] {
    if (!this.client) return [];
    try {
      const batch = this.client.get_stored(MSG_READ_SAMPLE) as {
        entries: Array<number[] | Uint8Array>;
      };
      // Samples the ring kept from firmware on another layout are not this
      // app's to read (see unreadableReply); they are left out, not misread.
      return batch.entries
        .map((e) => (e instanceof Uint8Array ? e : Uint8Array.from(e)))
        .filter((e) => readReplyMismatch(MSG_READ_SAMPLE, e) === null)
        .map((e) => sampleToShared(decodeSample(e)));
    } catch {
      return [];
    }
  }

  // ── High-level reads (request → decoded response) ──

  async readMachineConfiguration(): Promise<MachineConfiguration> {
    return this.runOp(async () => {
      const p = this.waitFor((e) => e.kind === 'configuration', 3000, 'configuration', MSG_READ_MACHINE_CONFIGURATION, 'read');
      this.requestRead(MSG_READ_MACHINE_CONFIGURATION);
      const e = await p;
      return (e as Extract<DeviceEvent, { kind: 'configuration' }>).data;
    }, 'readMachineConfiguration');
  }

  async readSampleProfile(): Promise<SampleProfile> {
    return this.runOp(async () => {
      const p = this.waitFor((e) => e.kind === 'sampleProfile', 3000, 'sampleProfile', MSG_READ_SAMPLE_PROFILE, 'read');
      this.requestRead(MSG_READ_SAMPLE_PROFILE);
      const e = await p;
      return (e as Extract<DeviceEvent, { kind: 'sampleProfile' }>).data;
    }, 'readSampleProfile');
  }

  async readFirmwareVersion(): Promise<string> {
    return this.runOp(async () => {
      const p = this.waitFor((e) => e.kind === 'firmwareVersion', 3000, 'firmwareVersion', MSG_READ_FIRMWARE_VERSION, 'read');
      this.requestRead(MSG_READ_FIRMWARE_VERSION);
      const e = await p;
      return (e as Extract<DeviceEvent, { kind: 'firmwareVersion' }>).data.version;
    }, 'readFirmwareVersion');
  }

  /**
   * The compatibility handshake: which protocol version the firmware speaks.
   * Resolves null when the firmware refuses the read (NACK), which is what
   * firmware from before the handshake does with a command it does not know.
   * Rejects only when the board does not answer at all.
   */
  async readDeviceInfo(): Promise<{ protocolVersion: number } | null> {
    return this.runOp(async () => {
      const p = this.waitFor(
        (e) =>
          e.kind === 'deviceInfo' ||
          (e.kind === 'ack' && e.command === MSG_READ_DEVICE_INFO && !e.success),
        3000,
        'deviceInfo',
        MSG_READ_DEVICE_INFO,
        'read',
      );
      this.requestRead(MSG_READ_DEVICE_INFO);
      const e = await p;
      return e.kind === 'deviceInfo' ? { protocolVersion: e.data.protocolVersion } : null;
    }, 'readDeviceInfo');
  }

  // ── High-level writes (command → ACK) ──

  async writeMachineConfiguration(config: MachineConfiguration): Promise<CommandResult> {
    const bytes = encodeMachineConfiguration(configFromShared(config));
    return this.runOp(() => this.writeAndAck(MSG_WRITE_MACHINE_CONFIGURATION_WRITE, bytes, 3000), 'writeMachineConfiguration');
  }

  /** Rejects with the reason when the profile holds a value the machine cannot be sent. */
  async writeSampleProfile(profile: SampleProfile): Promise<CommandResult> {
    const bytes = validateAndEncodeSampleProfile(profile);
    return this.runOp(() => this.writeAndAck(MSG_WRITE_SAMPLE_PROFILE_WRITE, bytes, 2000), 'writeSampleProfile');
  }

  /** Turn motion on, or off: disabling motion is a stop (see stop). */
  async setMotionEnabled(enabled: boolean): Promise<CommandResult> {
    if (!enabled) return this.stop('Disable motion');
    // A stop's disable shares this command number and may be waiting behind
    // the enable. The wait outlasts the protocol core's own (2 s from sending),
    // so an unanswered enable is settled by the core's timeout, which names
    // the request it gave up on, and never takes the stop's waiter with it.
    return this.runMotionOp(
      () => this.writeAndAck(MSG_WRITE_MOTION_ENABLE, new Uint8Array([1]), 3000),
      'setMotionEnabled',
    );
  }

  async manualMove(mm: number, speed: number): Promise<CommandResult> {
    // G91 (relative) then a relative G0 — wait for each ACK so the pair cannot reorder.
    return this.runMotionOp(
      (stopped) =>
        this.sendMoves(
          [
            { g: 91 as GCode, x: 0, f: 0, p: 0 },
            { g: 0 as GCode, x: mm, f: speed, p: 0 },
          ],
          stopped,
        ),
      'manualMove',
    );
  }

  /**
   * A relative open-loop move: `G91` then `G124 X F`, the servo feedback off.
   * Same queueing and acks as manualMove; used by the motor calibration.
   */
  async openLoopMove(mm: number, speed: number): Promise<CommandResult> {
    return this.runMotionOp(
      (stopped) =>
        this.sendMoves(
          [
            { g: 91 as GCode, x: 0, f: 0, p: 0 },
            { g: 124 as GCode, x: mm, f: speed, p: 0 },
          ],
          stopped,
        ),
      'openLoopMove',
    );
  }

  /** Home the axis (G28): the machine runs to its endstop and sets its origin there. */
  async homeAxis(): Promise<CommandResult> {
    return this.runMotionOp((stopped) => this.sendMoves([{ g: 28 as GCode, x: 0, f: 0, p: 0 }], stopped), 'homeAxis');
  }

  /**
   * Send manual moves in order, each waiting for its answer, and stop at the
   * first the machine does not accept. A move that cannot be encoded is
   * withheld rather than wrapped into real motion, and so is every move left
   * once a stop has been sent.
   */
  private async sendMoves(moves: ProtoMove[], stopped: () => boolean): Promise<CommandResult> {
    for (const move of moves) {
      if (stopped()) return STOPPED;
      let buf: Uint8Array;
      try {
        buf = validateAndEncodeMove(move);
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        this.emit([{ kind: 'error', message: why }]);
        return { outcome: 'withheld', why };
      }
      const result = await this.writeAndAck(MSG_WRITE_MANUAL_MOVE, buf, 5000);
      if (result.outcome !== 'accepted') return result;
    }
    return ACCEPTED;
  }

  zeroForce(): void {
    this.client?.write(MSG_WRITE_GAUGE_FORCE, new Uint8Array(0));
  }

  zeroLength(): void {
    this.client?.write(MSG_WRITE_GAUGE_LENGTH, new Uint8Array(0));
  }

  /**
   * Ask the machine to reboot; resolves with its answer. It restarts
   * shortly after its ACK, so the caller reconnects to read the new boot. The
   * control port has no reset line: this is the only way the app restarts it.
   */
  async reboot(): Promise<CommandResult> {
    return this.runOp(() => this.writeAndAck(MSG_WRITE_REBOOT, new Uint8Array(0), 2000), 'reboot');
  }

  /**
   * Ask the machine to erase every test run on its SD card; resolves with its
   * answer. Accepted means the erase has started: the machine works through
   * it on its own, and readSdCardEraseStatus follows it.
   */
  async eraseSdCard(): Promise<CommandResult> {
    return this.runOp(() => this.writeAndAck(MSG_WRITE_SD_CARD_ERASE, new Uint8Array(0), 2000), 'eraseSdCard');
  }

  /** Where the erase of the machine's SD card stands. Rejects when the machine does not answer. */
  async readSdCardEraseStatus(): Promise<SdCardEraseStatus> {
    return this.runOp(async () => {
      const p = this.waitFor(
        (e) => e.kind === 'sdCardEraseStatus',
        3000,
        'sdCardEraseStatus',
        MSG_READ_SD_CARD_ERASE_STATUS,
        'read',
      );
      this.requestRead(MSG_READ_SD_CARD_ERASE_STATUS);
      const e = await p;
      return (e as Extract<DeviceEvent, { kind: 'sdCardEraseStatus' }>).data;
    }, 'readSdCardEraseStatus');
  }

  /** The machine's check of the last test program it was asked to run. Rejects when the machine does not answer. */
  async readProgramCheck(): Promise<ProgramCheck> {
    return this.runOp(async () => {
      const p = this.waitFor((e) => e.kind === 'programCheck', 3000, 'programCheck', MSG_READ_PROGRAM_CHECK, 'read');
      this.requestRead(MSG_READ_PROGRAM_CHECK);
      const e = await p;
      return (e as Extract<DeviceEvent, { kind: 'programCheck' }>).data;
    }, 'readProgramCheck');
  }

  // ── Test run: upload binary moves, then start ──

  /**
   * Upload an ordered program: consecutive moves are batched into `test_move`
   * frames; each waveform is sent as a `test_waveform` frame. Each frame names
   * its program position, so the firmware appends the records in sequence and
   * a frame sent again after a lost ACK or a refusal adds nothing twice.
   */
  private async uploadProgram(ops: Iterable<ProgramOp>, stopped: () => boolean): Promise<void> {
    // Counted rather than logged per batch: a long program is hundreds of
    // writes, and the useful facts are the totals plus where it stopped.
    let batches = 0;
    let waveforms = 0;
    let bytes = 0;
    try {
      for (const upload of programUploads(ops)) {
        if (upload.kind === 'moves') batches += 1;
        else waveforms += 1;
        bytes += upload.payload.length;
        const command = upload.kind === 'moves' ? MSG_WRITE_TEST_MOVE : MSG_WRITE_TEST_WAVEFORM;
        await this.uploadWithRetry(command, upload.payload, UPLOAD_DEFAULT_MAX_RETRIES, stopped);
      }
      logProto.debug('upload-done', undefined, { ...this.opTag(), batches, waveforms, bytes });
    } catch (err) {
      // How far the upload got before failing decides whether the SD file holds
      // a partial program — the difference between a safe retry and a bad run.
      logProto.error('upload-aborted', err instanceof Error ? err.message : String(err), {
        ...this.opTag(),
        batchesSent: batches,
        waveformsSent: waveforms,
        bytesSent: bytes,
      });
      throw err;
    }
  }

  async runTest(params: RunTestParams): Promise<RunTestResult> {
    const { gcode, gcodeId, testDataId, gaugeLengthMm } = params;
    // The machine names the program and the recording on its SD card after
    // these ids; one it cannot store whole is refused before anything is sent.
    const nameProblem = runNameProblem(gcodeId) ?? runNameProblem(testDataId);
    if (nameProblem !== null) {
      logProto.error('test-refused', nameProblem, { gcodeId, testDataId });
      return { success: false, gcodeId: '', testDataId: '', error: nameProblem };
    }
    const openId = asciiBytes(gcodeId, RUN_NAME_LENGTH);
    const stopped = this.stopWatch();
    return this.runOp(async () => {
      if (stopped()) {
        // Nothing has been sent yet, so there is no partial program to clear.
        logProto.warn('test-withheld', gcodeId, { ...this.opTag(), reason: ABORT_ERROR_MESSAGE });
        return { success: false, gcodeId: '', testDataId: '', error: ABORT_ERROR_MESSAGE };
      }
      try {
        // 1. Open the gcode file on the SD card: the 6-byte ASCII id via
        //    TEST_MOVE (any payload that is not a batch of moves is an OPEN,
        //    which creates the file afresh and starts the program positions at 0).
        await this.writeAndAckOrThrow(MSG_WRITE_TEST_MOVE, openId, 5000);

        // 2. Convert + upload moves in batches with retry.
        const lines = gcode.filter((l) => {
          const t = l.trim();
          return t !== '' && !t.startsWith(';');
        });
        const gaugeMm = resolveGaugeLengthMm(gaugeLengthMm, this.lastSample);
        // What was actually uploaded, in a form that survives in a bug report:
        // "the machine did the wrong moves" is answerable from this alone.
        logProto.info('test-program', gcodeId, {
          ...this.opTag(),
          ...summariseGcode(lines),
          gaugeMm,
          gaugeSource: gaugeLengthMm === undefined ? 'sample' : 'caller',
        });
        // Every record is checked before the first is sent; the upload then
        // streams them, repeated blocks and all, without holding the program.
        checkProgram(lines, gaugeMm);
        const uploadStart = nowMs();
        await this.uploadProgram(gcodeLinesToProgram(lines, gaugeMm), stopped);
        logProto.info('test-uploaded', gcodeId, {
          ...this.opTag(),
          durMs: Math.round(nowMs() - uploadStart),
        });
        if (stopped()) throw new Error(ABORT_ERROR_MESSAGE);

        // 3. Start the test only after the COMPLETE program (incl. trailing G122)
        //    is uploaded. Build the payload via the generated codec, not by hand.
        const runBuf = encodeTestRun({ gcodeId, testDataId });
        await this.writeAndAckOrThrow(MSG_WRITE_TEST_RUN, runBuf, 5000);

        logProto.info('test-started', gcodeId, { ...this.opTag(), testDataId });
        return { success: true, gcodeId, testDataId };
      } catch (err) {
        // Invalidate any partially-written SD file: re-opening for WRITE truncates
        // it (firmware "wb"), so a half-uploaded program can never later run to EOF
        // and report a false "complete". Best-effort.
        const aborted = stopped();
        const invalidated = shouldInvalidatePartialUpload(false);
        logProto.error('test-failed', err instanceof Error ? err.message : String(err), {
          ...this.opTag(),
          gcodeId,
          aborted,
          // Whether the partial SD file was truncated decides if a retry is
          // safe or will run a half-written program.
          invalidatedPartialUpload: invalidated,
        });
        if (invalidated) {
          try {
            this.client?.write(MSG_WRITE_TEST_MOVE, openId);
          } catch {
            /* ignore */
          }
        }
        return {
          success: false,
          gcodeId: '',
          testDataId: '',
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }, 'runTest');
  }

  // ── Download test data from the SD card → CSV ──

  async downloadTestFile(
    testName: string,
    onProgress?: (p: FileDownloadProgress) => void,
  ): Promise<DownloadResult> {
    const SAMPLES_PER_REQUEST = 100;
    // Arrives as a Comlink proxy; wrapped so it is only ever called bare (see
    // boundaryCallback). Progress is advisory, so a failed update is logged once
    // and the download carries on.
    const progress = onProgress ? boundaryCallback(onProgress) : null;
    let progressFailed = false;
    const report = (p: FileDownloadProgress): void => {
      if (progress === null) return;
      progress(p).catch((err: unknown) => {
        if (progressFailed) return;
        progressFailed = true;
        logProto.warn('download-progress-failed', String(err), { testName });
      });
    };

    const op = this.beginOp('downloadTestFile');
    const stopPressed = this.emergencyStopWatch();
    const downloadStart = nowMs();
    let requests = 0;
    let nackRetries = 0;
    let unansweredRetries = 0;
    try {
      const chunks: Uint8Array[] = [];
      let sampleIndex = 0;
      let downloadedBytes = 0;
      let done = false;
      logProto.info('download-start', testName, { op: op.id });

      while (!done) {
        const request = downloadRequest(testName, sampleIndex, SAMPLES_PER_REQUEST);

        let chunk: Uint8Array | null = null;
        let notReadyRetries = 0;
        let partUnanswered = 0;

        while (chunk === null) {
          if (stopPressed()) throw new Error(DOWNLOAD_STOPPED_MESSAGE);
          requests += 1;
          // Each part is its own turn on the link, so a command asked for
          // during a long download goes out between two parts.
          const next = await this.runStep(op, () => this.requestDownloadChunk(request, 10000));
          if (next.kind === 'unanswered') {
            // A lost or late reply: ask for the same part again, after the
            // pause that lets a late answer land unclaimed (sessionPolicy).
            if (shouldRetryUnansweredPart(partUnanswered)) {
              partUnanswered += 1;
              unansweredRetries += 1;
              logProto.warn('download-unanswered', testName, { op: op.id, sampleIndex, retry: partUnanswered });
              await delay(DOWNLOAD_UNANSWERED_RETRY_DELAY_MS);
              continue;
            }
            throw new Error(`the machine stopped answering (asked ${partUnanswered + 1} times for the same part)`);
          }
          if (next.kind === 'nack') {
            // Retry a transient "not ready" / SD-BUSY NACK at ANY point, not only
            // on the first chunk, so a mid-stream BUSY (e.g. the SD card still
            // flushing right after a test) doesn't discard everything already
            // downloaded. The first chunk waits longer (file may not exist yet).
            if (shouldRetryDownloadNack(notReadyRetries, sampleIndex)) {
              notReadyRetries += 1;
              nackRetries += 1;
              await delay(DOWNLOAD_RETRY_DELAY_MS);
              continue;
            }
            throw new Error('Test data not ready');
          }
          chunk = next.chunk;
        }

        if (chunk.length > 0) {
          chunks.push(chunk);
          downloadedBytes += chunk.length;
          sampleIndex += Math.floor(chunk.length / STOREDSAMPLE_WIRE_SIZE);
          report({
            fileName: testName,
            bytesDownloaded: downloadedBytes,
            totalBytes: 0,
            status: 'downloading',
          });
        }
        done = downloadChunkIsTerminal(chunk.length, SAMPLES_PER_REQUEST, STOREDSAMPLE_WIRE_SIZE);
      }

      const binary = concatBytes(chunks);
      const csv = decodeBinarySampleDataToCSV(binary);
      report({
        fileName: testName,
        bytesDownloaded: binary.length,
        totalBytes: binary.length,
        status: 'complete',
      });
      logProto.info('download-done', testName, {
        op: op.id,
        bytes: binary.length,
        csvChars: csv.length,
        requests,
        // Retries are the early warning for a flaky SD path: a download that
        // succeeded after 40 BUSY NACKs is a bug report waiting to happen.
        nackRetries,
        unansweredRetries,
        durMs: Math.round(nowMs() - downloadStart),
      });
      return { success: true, csv, sampleBytes: binary.length };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logProto.error('download-failed', message, {
        op: op.id,
        testName,
        requests,
        nackRetries,
        unansweredRetries,
        aborted: stopPressed(),
        durMs: Math.round(nowMs() - downloadStart),
      });
      report({ fileName: testName, bytesDownloaded: 0, totalBytes: 0, status: 'error', error: message });
      return { success: false, error: message };
    } finally {
      this.endOp(op);
    }
  }

  /**
   * Whether the machine's SD card holds a recording named `testName`. Asks for
   * its first sample, as a download would: the card answers with data when the
   * file is there (empty or not) and refuses with SD_READ_FAILED when it is
   * not. While a recording is still being written the card answers nothing
   * about its files (SD_BUSY), and a reply can be lost, so either is asked
   * again; any other refusal fails the check, since it says nothing about the
   * file.
   */
  async recordingExists(testName: string): Promise<boolean> {
    return this.runOp(async () => {
      const request = downloadRequest(testName, 0, 1);
      let busyRetries = 0;
      let unanswered = 0;
      for (;;) {
        const answer = await this.requestDownloadChunk(request, 10000);
        if (answer.kind === 'data') return true;
        if (answer.kind === 'unanswered') {
          if (!shouldRetryUnansweredPart(unanswered)) {
            throw new Error(`The machine did not answer whether recording ${testName} is on its SD card.`);
          }
          unanswered += 1;
          await delay(DOWNLOAD_UNANSWERED_RETRY_DELAY_MS);
          continue;
        }
        if (answer.reason === NACK_REASON.SD_READ_FAILED) return false;
        if (answer.reason !== NACK_REASON.SD_BUSY || !shouldRetryDownloadNack(busyRetries, 0)) {
          throw new Error(
            `The machine could not say whether recording ${testName} is on its SD card (${nackReasonText(answer.reason)}).`,
          );
        }
        busyRetries += 1;
        await delay(DOWNLOAD_RETRY_DELAY_MS);
      }
    }, 'recordingExists');
  }

  // ── Internals ──

  /**
   * Warn when bytes keep arriving but nothing decodes.
   *
   * The protocol core silently discards data that is not a valid frame, so a
   * wrong baud rate, a noisy cable or a half-flashed board produces a stream of
   * received bytes and *no* log entry whatsoever — the app just looks dead.
   * That is the single most common "it doesn't work" report, and without this
   * it is invisible in a bundle.
   *
   * Rate-limited to two warnings: enough to prove the condition and carry the
   * bytes, without flooding a ring that a maintainer still needs to read.
   */
  private checkUndecodableTraffic(): void {
    const GIBBERISH_WINDOW_MS = 2000;
    const GIBBERISH_MIN_BYTES = 64;
    const GIBBERISH_MAX_WARNINGS = 2;

    const now = nowMs();
    if (this.gibberishAt === 0) {
      this.gibberishAt = now;
      this.gibberishBytes = this.stats.bytesIn;
      this.gibberishEvents = this.stats.decoded;
      return;
    }
    if (now - this.gibberishAt < GIBBERISH_WINDOW_MS) return;

    const bytes = this.stats.bytesIn - this.gibberishBytes;
    const decoded = this.stats.decoded - this.gibberishEvents;
    this.gibberishAt = now;
    this.gibberishBytes = this.stats.bytesIn;
    this.gibberishEvents = this.stats.decoded;

    if (bytes < GIBBERISH_MIN_BYTES || decoded > 0) return;
    if (this.gibberishWarnings >= GIBBERISH_MAX_WARNINGS) return;
    this.gibberishWarnings += 1;
    logProto.error('undecodable', 'receiving bytes that do not decode as frames', {
      bytes,
      windowMs: GIBBERISH_WINDOW_MS,
      // Usually a baud mismatch or a board that is not running MaD firmware.
      tail: byteRing.tailHex(64),
    });
  }

  private tick(): void {
    if (!this.client) return;
    let raw: RawEvent[];
    try {
      raw = this.client.poll() as RawEvent[];
    } catch (err) {
      // A throw out of poll() means the WASM instance trapped (Rust panic) and is
      // now poisoned — every later call would throw too. Treat it as fatal: tear
      // down so the UI shows a disconnect + Reconnect (which spins up a fresh
      // worker/instance) instead of spinning a 4 ms error storm forever.
      logger('wasm').error('poll-trap', String(err), {
        ...this.stats,
        ...byteRing.stats(),
        ...this.opTag(),
        // A trap in the protocol core is almost always the bytes that fed it.
        tail: byteRing.tailHex(96),
      });
      this.emit([{ kind: 'error', message: `poll: ${String(err)}` }]);
      void this.shutdown(`protocol error: ${String(err)}`);
      return;
    }

    const events: DeviceEvent[] = [];
    for (const ev of raw) {
      // A Rust-side timeout carries the framed request that timed out. Reject
      // the matching JS waiter now so both timeouts agree and a late response
      // can't resolve a fresh same-request waiter.
      if (ev.event === 'timeout' && ev.frame) {
        const request = requestOf(ev.frame);
        if (request !== undefined) this.rejectWaiterForRequest(request, new NoAnswerError('response timeout'));
      }
      this.logRawEvent(ev);
      let mappedEvents: DeviceEvent[];
      try {
        mappedEvents = this.mapEvent(ev);
      } catch (err) {
        mappedEvents = this.unreadableReply(ev, err);
      }
      for (const mapped of mappedEvents) {
        if (mapped.kind === 'sample') {
          this.lastSample = mapped.data;
          // Tallied here rather than in `logRawEvent` because the sanity check
          // needs the decoded values, which only exist after `mapEvent`.
          this.periodic.countSample(
            mapped.data['Machine Force (N)'],
            mapped.data['Machine Position (mm)'],
          );
        }
        events.push(mapped);
      }
    }

    for (const e of events) this.resolveWaiter(e);

    // Diagnostics counters (significant events only; samples aren't tallied here).
    this.stats.events += events.length;
    for (const e of events) {
      if (e.kind === 'error') {
        this.stats.errors += 1;
        this.stats.lastError = e.message;
        this.stats.lastErrorAt = Date.now();
      } else if (e.kind === 'timeout') {
        this.stats.timeouts += 1;
      } else {
        // Anything that is not an error or a timeout came off the wire as a
        // valid frame. Counted separately from `events` because the
        // undecodable-traffic watchdog must not be placated by the very
        // timeouts that a garbled link produces.
        this.stats.decoded += 1;
        if (e.kind === 'ack' && !e.success) this.stats.nacks += 1;
      }
    }

    const out = this.client.take_outgoing();
    if (out.length > 0) {
      this.stats.bytesOut += out.length;
      byteRing.push('tx', out);
      this.enqueueWrite(out);
    }

    this.periodic.maybeFlush(this.stats.bytesIn, this.stats.bytesOut);

    if (events.length > 0) this.emit(events);
    this.checkUndecodableTraffic();
  }

  /**
   * Log one raw protocol event.
   *
   * Split by rate, not by importance: the ~100 Hz sample/state periodics feed
   * the aggregator (one summary per second), while everything else — acks,
   * nacks, timeouts, errors, notifications, and on-demand reads — gets a full
   * entry, because those are the frames someone will actually be reading when
   * they debug a protocol fault.
   */
  private logRawEvent(ev: RawEvent): void {
    const command = ev.command ?? -1;

    if (ev.event === 'data' && isPeriodicCommand(command)) {
      // Samples are tallied by the caller (it has the decoded values); state
      // frames carry nothing worth sanity-checking, so a count is enough.
      if (command !== MSG_READ_SAMPLE) this.periodic.countState();
      return;
    }

    switch (ev.event) {
      case 'ack':
        // Only a write is acknowledged; a read is answered with its data.
        logProto.info('ack', commandName(command, 'write'), this.opTag(command));
        break;
      case 'nack':
        // A read and a write are refused alike, so the request says which.
        logProto.warn('nack', commandName(command, this.requestDir(command)), {
          command,
          reason: nackReasonName(ev.reason),
          ...this.opTag(command),
        });
        break;
      case 'timeout': {
        // The frame says which request was lost; the in-flight op does not
        // (a lost READ_STATE poll lands while a WRITE_MOTION_ENABLE is active).
        const request = ev.frame ? requestOf(ev.frame) : undefined;
        logProto.warn('timeout', 'no response', {
          command: request ? commandName(request.command, request.dir) : 'unknown',
          frameBytes: ev.frame?.length ?? 0,
          ...this.opTag(),
        });
        break;
      }
      case 'error':
        logProto.error('error', ev.message ?? 'unknown error', {
          command: command >= 0 ? commandName(command, this.dirFor(command)) : undefined,
          ...this.opTag(),
          // The bytes that caused the rejection are the whole story for a
          // framing/CRC fault, and they are gone from the ring by export time.
          tail: byteRing.tailHex(64),
        });
        break;
      case 'notification': {
        // Log what the notification SAYS, not just how long it was. "Test
        // aborted: motion disabled" is the one line that explains a run that
        // ended early, and recording only a byte count made that invisible in
        // every exported session — the abort had to be reconstructed from
        // firmware serial instead.
        const payload = u8(ev.payload);
        let message: string | undefined;
        let type: string | undefined;
        try {
          const shared = notificationToShared(decodeNotification(payload));
          message = shared.Message;
          type = shared.Type;
        } catch {
          // A malformed notification still deserves its byte count.
        }
        logProto.info('notification', message, { bytes: payload.length, type });
        break;
      }
      case 'data':
        logProto.info('rx', commandName(command, this.requestDir(command)), {
          bytes: u8(ev.payload).length,
          ...this.opTag(command),
        });
        break;
      default:
        break;
    }
  }

  private mapEvent(ev: RawEvent): DeviceEvent[] {
    switch (ev.event) {
      case 'ack':
        return [{ kind: 'ack', command: ev.command ?? -1, success: true }];
      case 'nack':
        return [{ kind: 'ack', command: ev.command ?? -1, success: false, reason: ev.reason }];
      case 'notification':
        return [{ kind: 'notification', data: notificationToShared(decodeNotification(u8(ev.payload))) }];
      case 'timeout':
        return [{ kind: 'timeout' }];
      case 'error':
        return [{ kind: 'error', message: ev.message ?? 'unknown error' }];
      case 'data':
        return this.mapData(ev.command ?? -1, u8(ev.payload));
      default:
        return [];
    }
  }

  /**
   * A reply this app cannot read: its length is not the one its message has
   * (the firmware and app were generated from different layouts), or it
   * failed to decode. Dropped, so no misread value reaches the screen, and
   * the session carries on: the device-info handshake still runs, and its
   * verdict says what to do. A read waiting on it fails at once instead of
   * timing out. Logged the first time per command, then only counted.
   */
  private unreadableReply(ev: RawEvent, err: unknown): DeviceEvent[] {
    const command = ev.command ?? -1;
    const seen = this.undecodable.get(command) ?? 0;
    this.undecodable.set(command, seen + 1);
    this.stats.undecodable += 1;
    const reason = err instanceof Error ? err.message : String(err);
    const name = commandName(command, 'read');
    if (ev.event === 'data') this.rejectWaiterForRequest({ command, dir: 'read' }, new Error(`${name}: ${reason}`));
    if (seen > 0) return [];
    logProto.error('unreadable-reply', name, { command, bytes: u8(ev.payload).length, reason });
    return [{ kind: 'error', message: `${name}: ${reason}` }];
  }

  private mapData(command: number, payload: Uint8Array): DeviceEvent[] {
    const mismatch = readReplyMismatch(command, payload);
    if (mismatch !== null) throw new Error(schemaMismatchMessage(mismatch, this.firmwareVersion));
    switch (command) {
      case MSG_READ_SAMPLE:
        return [{ kind: 'sample', data: sampleToShared(decodeSample(payload)) }];
      case MSG_READ_STATE:
        return [{ kind: 'state', data: stateToShared(decodeMachineState(payload)) }];
      case MSG_READ_MACHINE_CONFIGURATION:
        return [{ kind: 'configuration', data: configToShared(decodeMachineConfiguration(payload)) }];
      case MSG_READ_FIRMWARE_VERSION: {
        const data = decodeFirmwareVersion(payload);
        this.firmwareVersion = data.version || null;
        return [{ kind: 'firmwareVersion', data }];
      }
      case MSG_READ_DEVICE_INFO:
        // Frozen and append-only (MaDProtocol.yaml): a firmware from before a
        // field was appended sends a shorter reply, read as zero-filled.
        return [{ kind: 'deviceInfo', data: decodeDeviceInfo(zeroFilled(payload, DEVICEINFO_WIRE_SIZE)) }];
      case MSG_READ_SAMPLE_PROFILE:
        return [{ kind: 'sampleProfile', data: sampleProfileToShared(decodeSampleProfile(payload)) }];
      case MSG_READ_SD_CARD_ERASE_STATUS:
        return [{ kind: 'sdCardEraseStatus', data: sdCardEraseStatusToShared(decodeSdCardEraseStatus(payload)) }];
      case MSG_READ_PROGRAM_CHECK:
        return [{ kind: 'programCheck', data: programCheckToShared(decodeProgramCheck(payload)) }];
      default:
        return [{ kind: 'data', command, payload }];
    }
  }

  private emit(events: DeviceEvent[]): void {
    const deliver = this.sink;
    if (deliver === null) return;
    deliver(events).catch((err: unknown) => this.onEventDeliveryFailed(err));
  }

  /** The main thread did not receive a batch of events. Counted every time and
   *  logged once per session: a broken sink fails on every poll tick, and the
   *  log reaches the main thread over its own channel. */
  private onEventDeliveryFailed(err: unknown): void {
    this.stats.eventDeliveryFailures += 1;
    if (this.stats.eventDeliveryFailures === 1) {
      logDev.error(
        'event-delivery-failed',
        err instanceof Error ? `${err.name}: ${err.message}` : String(err),
      );
    }
  }

  /** A fresh operation, numbered for the log, which records that it began. */
  private beginOp(name: string): ActiveOp {
    const op = { id: (this.opSeq += 1), name, startedAt: nowMs(), command: null, dir: null };
    logProto.info('op-start', name, { op: op.id });
    return op;
  }

  /** Record that `op` ended: on its own terms, or by throwing for `reason`.
   *  An operation that resolves with a failure logs that itself. */
  private endOp(op: ActiveOp, reason?: string): void {
    const durMs = Math.round(nowMs() - op.startedAt);
    if (reason === undefined) logProto.info('op-end', op.name, { op: op.id, ok: true, durMs });
    else logProto.error('op-end', op.name, { op: op.id, ok: false, durMs, reason });
  }

  /** A check that turns true once a stop is sent after this call. */
  private stopWatch(): () => boolean {
    const asked = this.stops;
    return () => this.stops !== asked;
  }

  /** A check that turns true once STOP is pressed after this call. */
  private emergencyStopWatch(): () => boolean {
    const asked = this.emergencyStops;
    return () => this.emergencyStops !== asked;
  }

  /**
   * Run an operation that can move the machine. It is withheld if a stop is
   * sent before its turn on the link comes, and is handed a check for a stop
   * sent while it runs.
   */
  private runMotionOp(
    fn: (stopped: () => boolean) => Promise<CommandResult>,
    name: string,
  ): Promise<CommandResult> {
    const stopped = this.stopWatch();
    return this.runOp(async () => {
      if (!stopped()) return fn(stopped);
      logProto.info('withheld', name, { ...this.opTag(), reason: STOPPED_WHY });
      return STOPPED;
    }, name);
  }

  /**
   * Run one request of a long operation as its own turn on the link. Other
   * operations take their turns between its requests, so a jog or a
   * configuration read asked for during a download goes out within one
   * request. The frames the request produces are tagged with `op`.
   */
  private runStep<T>(op: ActiveOp, fn: () => Promise<T>): Promise<T> {
    return this.runOp(async () => {
      const previous = this.activeOp;
      this.activeOp = op;
      try {
        return await fn();
      } finally {
        this.activeOp = previous;
      }
    });
  }

  /** Serialize an on-demand operation so only one request/response is in flight. */
  private runOp<T>(fn: () => Promise<T>, name?: string): Promise<T> {
    const wrapped = name === undefined ? fn : this.instrumentOp(fn, name);
    const next = this.opChain.then(wrapped, wrapped);
    this.opChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /**
   * Wrap a serialized operation so every frame it produces can be traced back
   * to the user action that caused it.
   *
   * `runOp` guarantees a single in-flight operation, so a plain field is a
   * correct "current op" marker — no async-context plumbing needed. Frames that
   * arrive while an op is active get its id, which turns a flat frame log into
   * "jog #7 → tx WRITE_MANUAL_MOVE → nack" instead of leaving the reader to
   * guess which write a NACK belongs to.
   *
   * Poll-driven traffic unrelated to the op can interleave, so `logRawEvent`
   * only tags frames whose command matches the op's own writes.
   */
  private instrumentOp<T>(fn: () => Promise<T>, name: string): () => Promise<T> {
    return async () => {
      const op = this.beginOp(name);
      const previous = this.activeOp;
      this.activeOp = op;
      try {
        const result = await fn();
        this.endOp(op);
        return result;
      } catch (err) {
        this.endOp(op, err instanceof Error ? err.message : String(err));
        throw err;
      } finally {
        this.activeOp = previous;
      }
    };
  }

  /**
   * Record which command the in-flight op is writing, so an inbound ack/nack
   * for an unrelated command (a late reply, a firmware-initiated frame) does
   * not get mis-attributed to it.
   */
  private claimOpCommand(command: number, dir: CommandDir): void {
    if (this.activeOp === null) return;
    this.activeOp.command = command;
    this.activeOp.dir = dir;
  }

  /**
   * Issue a request-style read, logged.
   *
   * Reads go out via `client.read()` rather than `writeAndAck`, so before this
   * they produced no `tx` entry at all — a report showed the response (or the
   * timeout) with nothing explaining what had been asked for.
   */
  private requestRead(command: number): void {
    this.claimOpCommand(command, 'read');
    logProto.info('tx', commandName(command, 'read'), { kind: 'read', ...this.opTag() });
    this.client?.read(command, true, undefined);
  }

  /**
   * Best-known direction for an inbound frame's command id.
   *
   * Nothing on the wire says which side an id belongs to, so fall back to the
   * in-flight operation when it matches; otherwise leave it undefined and let
   * `commandName` render the ambiguity rather than guess.
   */
  private dirFor(command: number): CommandDir | undefined {
    const active = this.activeOp;
    if (active !== null && active.command === command && active.dir !== null) return active.dir;
    return undefined;
  }

  /**
   * Direction of the request an inbound reply on `command` answers.
   *
   * The link carries requests one at a time and in order, so a reply answers
   * the oldest request still waiting on its id: that request's waiter knows
   * whether it was a read or a write. A reply nothing waits for falls back to
   * the in-flight operation (see dirFor).
   */
  private requestDir(command: number): CommandDir | undefined {
    return this.waiters.find((w) => w.command === command)?.dir ?? this.dirFor(command);
  }

  /** `{ op: id }` when an operation is in flight, else empty — spread into log data. */
  private opTag(command?: number): { op?: number } {
    const active = this.activeOp;
    if (active === null) return {};
    if (command !== undefined && active.command !== null && active.command !== command) return {};
    return { op: active.id };
  }

  private waitFor(
    match: (e: DeviceEvent) => boolean,
    timeoutMs: number,
    label: string,
    command: number,
    dir: CommandDir,
  ): Promise<DeviceEvent> {
    return new Promise<DeviceEvent>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.timer !== timer);
        reject(new NoAnswerError(`timeout waiting for ${label}`));
      }, timeoutMs);
      this.waiters.push({ match, resolve, reject, timer, command, dir });
    });
  }

  /**
   * Settle the oldest waiter an inbound event answers. The link carries one
   * request at a time and answers them in order, so a reply belongs to the
   * oldest request still waiting for it: two STOPs waiting on the same
   * acknowledgement id each get their own.
   */
  private resolveWaiter(e: DeviceEvent): void {
    const i = this.waiters.findIndex((w) => w.match(e));
    if (i < 0) return;
    const [w] = this.waiters.splice(i, 1);
    clearTimeout(w.timer);
    w.resolve(e);
  }

  /** Reject the waiter whose request just timed out on the Rust side, so the JS
   *  and Rust timeouts agree and a late response can't resolve a fresh
   *  same-request waiter. That is the oldest waiter for the request (see
   *  resolveWaiter). Matches direction as well as command: a lost periodic
   *  READ_STATE (or READ_SAMPLE) poll shares its id with WRITE_MOTION_ENABLE
   *  (or WRITE_MACHINE_CONFIGURATION) and must leave that write's waiter alone. */
  private rejectWaiterForRequest(request: { command: number; dir: CommandDir }, reason: Error): void {
    const i = this.waiters.findIndex((w) => w.command === request.command && w.dir === request.dir);
    if (i < 0) return;
    const [w] = this.waiters.splice(i, 1);
    clearTimeout(w.timer);
    w.reject(reason);
  }

  /** Send a write and wait for the machine's answer: accepted, refused (with
   *  its reason) or, when nothing comes in `timeoutMs` or the link drops,
   *  unanswered. */
  private async writeAndAck(
    command: number,
    data: Uint8Array,
    timeoutMs: number,
    op: ActiveOp | null = this.activeOp,
  ): Promise<CommandResult> {
    if (!this.client) return UNANSWERED;
    const p = this.waitFor((e) => e.kind === 'ack' && e.command === command, timeoutMs, `ack(${command})`, command, 'write');
    const started = nowMs();
    if (op !== null) {
      op.command = command;
      op.dir = 'write';
    }
    const tag = op === null ? {} : { op: op.id };
    logProto.info('tx', commandName(command, 'write'), { bytes: data.length, timeoutMs, ...tag });
    this.client?.write(command, data);
    try {
      const e = (await p) as Extract<DeviceEvent, { kind: 'ack' }>;
      // Round-trip time is the cheapest early warning there is: a link that is
      // about to fail usually gets slow before it stops answering.
      logProto.debug('rtt', commandName(command, 'write'), {
        ...tag,
        durMs: Math.round(nowMs() - started),
        success: e.success,
        ...(e.success ? {} : failedPayload(data)),
      });
      return e.success ? ACCEPTED : { outcome: 'refused', reason: e.reason };
    } catch (err) {
      logProto.warn('tx-failed', commandName(command, 'write'), {
        ...tag,
        durMs: Math.round(nowMs() - started),
        reason: err instanceof Error ? err.message : String(err),
        ...failedPayload(data),
      });
      return UNANSWERED;
    }
  }

  private async writeAndAckOrThrow(command: number, data: Uint8Array, timeoutMs: number): Promise<void> {
    if (!this.client) throw new Error(NOT_CONNECTED_MESSAGE);
    const p = this.waitFor((e) => e.kind === 'ack' && e.command === command, timeoutMs, `ack(${command})`, command, 'write');
    const started = nowMs();
    this.claimOpCommand(command, 'write');
    logProto.info('tx', commandName(command, 'write'), { bytes: data.length, timeoutMs, ...this.opTag() });
    this.client?.write(command, data);
    let e: Extract<DeviceEvent, { kind: 'ack' }>;
    try {
      e = (await p) as Extract<DeviceEvent, { kind: 'ack' }>;
    } catch (err) {
      // Unanswered: keep the bytes, as for a refusal, so a report shows what went unanswered.
      logProto.warn('tx-failed', commandName(command, 'write'), {
        ...this.opTag(),
        durMs: Math.round(nowMs() - started),
        reason: err instanceof Error ? err.message : String(err),
        ...failedPayload(data),
      });
      throw err;
    }
    logProto.debug('rtt', commandName(command, 'write'), {
      ...this.opTag(),
      durMs: Math.round(nowMs() - started),
      success: e.success,
      ...(e.success ? {} : failedPayload(data)),
    });
    if (!e.success) throw new Error(`device NACKed command ${command}: ${nackReasonText(e.reason)}`);
  }

  private async uploadWithRetry(
    command: number,
    data: Uint8Array,
    maxRetries: number,
    stopped: () => boolean,
  ): Promise<void> {
    let attempt = 0;
    for (;;) {
      if (stopped()) throw new Error(ABORT_ERROR_MESSAGE);
      try {
         
        await this.writeAndAckOrThrow(command, data, 5000);
        return;
      } catch (err) {
        attempt += 1;
        const reason = err instanceof Error ? err.message : String(err);
        // A session the link has left can deliver nothing more: the upload
        // fails at once, with the loss as its reason.
        if (!this.running || !shouldRetryUpload(attempt, maxRetries)) {
          logProto.error('upload-failed', commandName(command, 'write'), {
            attempt,
            reason,
            ...this.opTag(),
            ...failedPayload(data),
          });
          throw err;
        }
        logProto.warn('upload-retry', commandName(command, 'write'), { attempt, maxRetries, reason, ...this.opTag() });

        await delay(1000);
      }
    }
  }

  /** Ask for one part of a stored test: its data, a refusal, or no answer in time. */
  private requestDownloadChunk(
    request: Uint8Array,
    timeoutMs: number,
  ): Promise<{ kind: 'data'; chunk: Uint8Array } | { kind: 'nack'; reason?: number } | { kind: 'unanswered' }> {
    // With the link gone a request would never be sent, so the download ends.
    const client = this.client;
    if (client === undefined) return Promise.reject(new Error('disconnected'));
    const p = this.waitFor(
      (e) =>
        (e.kind === 'data' && e.command === MSG_WRITE_FILE_DOWNLOAD) ||
        (e.kind === 'ack' && e.command === MSG_WRITE_FILE_DOWNLOAD && !e.success),
      timeoutMs,
      'file-download',
      MSG_WRITE_FILE_DOWNLOAD,
      'write',
    );
    this.claimOpCommand(MSG_WRITE_FILE_DOWNLOAD, 'write');
    // A query, not a plain write: the board answers a download request with
    // DATA (or NACK), never ACK, and the core only ends a write on ACK/NACK.
    client.query(MSG_WRITE_FILE_DOWNLOAD, request);
    return p.then(
      (e) =>
        e.kind === 'data'
          ? { kind: 'data' as const, chunk: e.payload }
          : { kind: 'nack' as const, reason: e.kind === 'ack' ? e.reason : undefined },
      (err: unknown) => {
        if (err instanceof NoAnswerError) return { kind: 'unanswered' as const };
        throw err;
      },
    );
  }

  private async pumpRead(): Promise<void> {
    const reader = this.reader;
    if (!reader) return;
    try {
      while (this.running) {
         
        const { value, done } = await reader.read();
        if (done) {
          // Stream closed under us (USB unplug, bridge gone) — treat as loss.
          if (this.running) void this.shutdown('serial stream closed');
          return;
        }
        if (value && this.client) {
          this.stats.bytesIn += value.length;
          byteRing.push('rx', value);
          this.client.feed_bytes(value);
        }
      }
    } catch (err) {
      if (this.running) {
        logDev.error('read-failed', String(err), { bytesIn: this.stats.bytesIn });
        this.emit([{ kind: 'error', message: `read: ${String(err)}` }]);
        void this.shutdown(`read failed: ${String(err)}`);
      }
    }
  }

  private enqueueWrite(data: Uint8Array): void {
    const writer = this.writer;
    if (!writer || !this.running) return;
    this.writeChain = this.writeChain
      .then(() => writer.write(data))
      .catch((err) => {
        // A failed write means the link is gone — mirror the read path and tear
        // down (the old code kept ticking against a dead writer, expecting a
        // response that could never arrive).
        if (this.running) {
          logDev.error('write-failed', String(err), { bytesOut: this.stats.bytesOut });
          this.emit([{ kind: 'error', message: `write: ${String(err)}` }]);
          void this.shutdown(`write failed: ${String(err)}`);
        }
      });
  }
}

/** Cap on closing the serial streams in {@link shutdown}. */
const TEARDOWN_BUDGET_MS = 1500;

/** Resolve when `p` settles or after `ms`, whichever comes first (never rejects). */
function withTimeout(p: Promise<unknown>, ms: number): Promise<void> {
  return Promise.race([
    p.then(
      () => undefined,
      () => undefined,
    ),
    new Promise<void>((resolve) => {
      setTimeout(resolve, ms);
    }),
  ]);
}

function u8(payload?: number[] | Uint8Array): Uint8Array {
  if (!payload) return new Uint8Array(0);
  // serde_bytes makes the wasm hand back a Uint8Array directly (no per-element
  // copy); tolerate a plain number[] too (older build / non-serde_bytes path).
  return payload instanceof Uint8Array ? payload : Uint8Array.from(payload);
}

/** `payload` padded with zeros to at least `size` bytes; longer payloads unchanged. */
export function zeroFilled(payload: Uint8Array, size: number): Uint8Array {
  if (payload.length >= size) return payload;
  const out = new Uint8Array(size);
  out.set(payload);
  return out;
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export type DeviceSessionApi = DeviceSession;
