/**
 * Central app store (Zustand).
 *
 * Subscribes once to the device worker's event stream and reflects device
 * status into React. High-frequency sample data goes to the out-of-React
 * `liveBuffer`; only a throttled "latest sample" is mirrored here for readouts.
 */

import { create } from 'zustand';
import { deviceClient, DEFAULT_BAUD_RATE } from '@/device/session';
import { matchControlPort, rememberControlPort } from '@/device/controlPort';
import { dataStore } from '@/storage/DataStore';
import { recordRunEnding } from '@/storage/recordRunEnding';
import {
  FollowedRun,
  RunEnding,
  RunTrack,
  noticeRunTrack,
  runInProgress,
  runWatchdogMs,
  runningRunToFollow,
  staleRunningRuns,
  stepRunTrack,
} from '@/domain/runTracking';
import { isRebootNotice } from '@/domain/rebootNotice';
import { CommandResult, DeviceEvent } from '@/device/events';
import { accepted, UNANSWERED } from '@/device/commandResult';
import {
  MachineState,
  SampleData,
  MachineConfiguration,
  SampleProfile,
  Notification,
  NotificationType,
  FaultedReason,
  RestrictedReason,
  TestRunEntry,
  generateTestGcode,
  isProgramRefusal,
  programRefusalReason,
  MIN_FIRMWARE,
  CHECKING,
  describeFirmwareCompat,
  type FirmwareCompat,
} from '@/domain';
import { checkConnectedFirmware } from './firmwareCheck';
import { eraseSdCard, type SdCardEraseOutcome } from './sdCardErase';
import { nackReasonDescription } from '@/device/nackReason';
import { pushSample, resetLiveBuffer, seedSamples } from './liveBuffer';
import { clearExpectedPath, expectedPositionAt, planJog, planTest } from './expectedPath';
import { reduceDeviceEvent } from './deviceEventReduce';
import { logger } from '@/diagnostics/log';
import { loadToken } from '@/diagnostics/github';
import { MSG_SAMPLE_PERIOD_MS, MSG_WRITE_TEST_RUN, PROTOCOL_VERSION } from '@/protocol/generated/protoemb';

// Numeric readout refresh. 4 Hz is the classic instrument-display rate: fast
// enough to feel live, slow enough that the digits are actually readable.
// (Charts are unaffected — they stream from liveBuffer at full rate.)
const SAMPLE_MIRROR_INTERVAL_MS = 250;

export interface UiNotification extends Notification {
  id: number;
  t: number;
}

export interface ConnectArgs {
  /** A specific already-granted port; if omitted, prompts via requestPort(). */
  port?: SerialPort;
  /** Baud rate (default DEFAULT_BAUD_RATE = 2,000,000, matching the firmware UART). */
  baud?: number;
}

/**
 * How a reboot from the app ended: `restarted` and connected again; `refused`
 * by the machine, or by the app, because a test is starting or running;
 * `unanswered` by the machine, which has not restarted; `reconnect-failed`
 * after the machine restarted; `no-connection` to send it over.
 */
export type RebootOutcome = 'restarted' | 'refused' | 'unanswered' | 'reconnect-failed' | 'no-connection';

interface AppState {
  connection: 'disconnected' | 'connecting' | 'connected';
  /** True while the firmware is actually replying (recent samples), not just port-open. */
  responding: boolean;
  error: string | null;
  portLabel: string | null;
  /** True after an unexpected link loss while we still hold the last port. */
  canReconnect: boolean;

  machineState: MachineState | null;
  /** The run the app follows, from Run test until it ends (see domain/runTracking). */
  run: FollowedRun | null;
  /** Bumped whenever run records change outside a screen (completion, stale cleanup). */
  runsChangedAt: number;
  /**
   * Follow a run from the moment Run test is pressed, before its program is
   * sent, so the machine accepting it and ending it are never missed.
   * `gcode` is drawn as its expected path once the machine accepts it;
   * `expectedSec` is how long it should take.
   */
  followRun: (testName: string, gcode: string[], expectedSec: number) => void;
  /** The run's start failed, for `reason`: it is no longer followed. */
  failRunStart: (testName: string, reason: string) => void;
  latestSample: SampleData | null;
  config: MachineConfiguration | null;
  /**
   * The configuration the machine runs: the one it reported before anything
   * was written to it since it started. The machine loads its configuration
   * only at startup, so a written one is not running until a restart. Null
   * until read, and after a reconnect that followed a write with no restart.
   */
  bootConfig: MachineConfiguration | null;
  /** Why the last configuration read brought nothing back, or null. */
  configError: string | null;
  /**
   * The sample profile the machine holds and restricts motion by: read when
   * the app connects, and the one last applied since. Null until read.
   */
  sampleProfile: SampleProfile | null;
  firmwareVersion: string | null;
  /** The protocol version the firmware reported; null when it reported none
   *  (firmware from before the handshake) or has not been asked yet. */
  deviceProtocol: number | null;
  /** Whether this app can drive the connected firmware: `checking` from the
   *  moment a connection opens until the firmware answers, null with no
   *  connection. */
  firmwareCompat: FirmwareCompat | null;
  notifications: UiNotification[];

  /** Reactive mirror of the data folder, restored at startup and kept in sync
   *  so every screen re-renders when it changes (not just Settings). */
  dataFolder: string | null;
  dataFolderReady: boolean;
  dataFolderNeedsPermission: boolean;
  /** The remembered folder has been looked up once; until then the app waits
   *  rather than asking for a folder it may already have. */
  dataFolderChecked: boolean;

  // actions
  init: () => void;
  connect: (args?: ConnectArgs) => Promise<void>;
  disconnect: () => Promise<void>;
  /** Retry the last successful port/baud after an unexpected disconnect. */
  reconnect: () => Promise<void>;
  /** Restore the remembered data folder (called once at startup). */
  restoreDataFolder: () => Promise<void>;
  /** Prompt for a data folder (user gesture). */
  chooseDataFolder: () => Promise<void>;
  /** Re-grant access to a remembered folder (user gesture). */
  grantDataFolder: () => Promise<void>;
  refreshConfig: () => Promise<void>;
  saveConfig: (config: MachineConfiguration) => Promise<CommandResult>;
  /**
   * What the open screen holds that is not saved yet (e.g. `motion profile
   * "Pull"`), or null. While set, leaving the screen asks first.
   */
  unsavedWork: string | null;
  setUnsavedWork: (what: string | null) => void;
  /** The machine has settings saved that it only loads at startup. */
  rebootNeeded: boolean;
  dismissReboot: () => void;
  /**
   * Ask the machine to restart, then reconnect to read its new boot. Resolves
   * how it ended (see RebootOutcome).
   */
  rebootMachine: () => Promise<RebootOutcome>;
  /**
   * Erase every test run on the machine's SD card, calling `onProgress` with
   * the files removed so far while the machine works through it, and resolve
   * how it ended. The machine's notification tells a finished erase; a
   * refused or unanswered one is told here. Once it is done, every run in the
   * data folder that was not downloaded is marked as no longer on the machine.
   */
  eraseSdCard: (onProgress: (filesRemoved: number) => void) => Promise<SdCardEraseOutcome>;
  /**
   * Send `profile` to the machine as its sample profile: from then on it
   * restricts motion past the profile's limits, in manual moves and in tests.
   * Accepted, it is `sampleProfile`, the profile the machine holds.
   */
  applySampleProfile: (profile: SampleProfile) => Promise<CommandResult>;
  setMotionEnabled: (enabled: boolean) => Promise<CommandResult>;
  /** Disable all motion immediately (software stop), preempting any in-flight upload. */
  emergencyStop: () => Promise<void>;
  /**
   * The machine's newest reading, which `latestSample` may trail by up to the
   * 250 ms the screens are refreshed at; the screens are given it too. For
   * anything that acts on the reading, such as the gauge length a run plans
   * its moves from.
   */
  takeLatestSample: () => SampleData | null;
  manualMove: (mm: number, speed: number) => Promise<CommandResult>;
  homeAxis: () => Promise<CommandResult>;
  zeroForce: () => Promise<void>;
  zeroLength: () => Promise<void>;
  /**
   * While the connected firmware is not vouched for (the firmware banner),
   * tell the operator why `what` (e.g. `run-test`) is refused and return the
   * reason; null when it may go ahead.
   */
  refusalForFirmware: (what: string) => string | null;
  dismissNotification: (id: number) => void;
  /**
   * Append a notification (used by global error handlers and ad-hoc messages).
   * Its text is logged as shown and so reaches bug reports, which become public
   * issues: it never carries text the user typed, such as a profile's name.
   */
  notify: (type: NotificationType, message: string) => void;

  /** A new app version is downloaded and waiting to be applied. */
  updateReady: boolean;
  /** Called by the PWA layer when a new SW is waiting; stores the apply fn. */
  notifyUpdateAvailable: (apply: () => void) => void;
  /** Apply a pending app update — refused while connected/testing (it reloads). */
  applyUpdate: () => void;
}

const logStore = logger('store');

/**
 * Log machine-state changes only.
 *
 * A state frame arrives every second, so logging each one would bury
 * everything else; the transitions are what matter. Faults and restriction
 * changes are called out at warn so they stand out in a report — a run that
 * ended early almost always has one of these immediately before it.
 */
function logStateTransition(prev: MachineState | null, next: MachineState): void {
  if (
    prev !== null &&
    prev.faultedReason === next.faultedReason &&
    prev.restrictedReason === next.restrictedReason &&
    prev.testRunning === next.testRunning &&
    prev.motionEnabled === next.motionEnabled
  ) {
    return;
  }
  const changed = prev !== null && (prev.faultedReason !== next.faultedReason ||
    prev.restrictedReason !== next.restrictedReason);
  const data = {
    faulted: FaultedReason[next.faultedReason] ?? next.faultedReason,
    restricted: RestrictedReason[next.restrictedReason] ?? next.restrictedReason,
    testRunning: next.testRunning,
    motionEnabled: next.motionEnabled,
  };
  if (next.faultedReason !== FaultedReason.NONE || changed) {
    logStore.warn('machine-state', 'transition', data);
  } else {
    logStore.info('machine-state', 'transition', data);
  }
}

/**
 * Field-level diff of two machine configurations, as `field: "old→new"`.
 * Text the operator typed (the machine name) is given by its length only: the
 * log goes into bug reports, which become public issues.
 *
 * Only changed scalar fields survive, so a 30-field config that had one value
 * edited logs one key. Nested values are compared by JSON so a changed
 * sub-object still shows up rather than silently passing an identity check.
 */
function diffConfig(
  prev: MachineConfiguration | null,
  next: MachineConfiguration,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (prev === null) return { _initial: 'no previous config' };
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  for (const key of keys) {
    const a = (prev as unknown as Record<string, unknown>)[key];
    const b = (next as unknown as Record<string, unknown>)[key];
    const sameByValue =
      typeof a === 'object' || typeof b === 'object'
        ? JSON.stringify(a) === JSON.stringify(b)
        : a === b;
    if (sameByValue) continue;
    const show = (v: unknown): string =>
      typeof v === 'string'
        ? `${v.length} characters`
        : typeof v === 'object' && v !== null
          ? JSON.stringify(v).slice(0, 60)
          : String(v);
    out[key] = `${show(a)}→${show(b)}`;
  }
  return out;
}

/**
 * Log whether a device command actually succeeded.
 *
 * Intent alone is misleading: "user pressed jog" next to silence reads like the
 * app ignored them, when usually the device NACKed. Pairing every action with
 * its outcome is what makes the breadcrumb trail trustworthy.
 */
function logOutcome(tag: string, p: Promise<CommandResult>): Promise<CommandResult> {
  return p.then(
    (result) => {
      if (!accepted(result)) logStore.warn(`${tag}-rejected`, 'device did not accept', { ...result });
      return result;
    },
    (err: unknown) => {
      logStore.error(`${tag}-failed`, err instanceof Error ? err.message : String(err));
      throw err;
    },
  );
}

/**
 * A stop the machine acknowledged: motion reads off from now, ahead of the
 * next once-a-second state report, so nothing checking it sends another move.
 */
function motionShownOff(s: AppState): Partial<AppState> {
  return s.machineState ? { machineState: { ...s.machineState, motionEnabled: false } } : {};
}

/** A configuration the machine reported: on screen, and the running one unless a newer one was written since it started. */
function configRead(config: MachineConfiguration): Partial<AppState> {
  return configWrittenSinceBoot ? { config, configError: null } : { config, bootConfig: config, configError: null };
}

let initialized = false;
/** A configuration was written since the machine last started (cleared by a restart). */
let configWrittenSinceBoot = false;
let unsubscribe: (() => void) | null = null;
let notificationSeq = 0;
let pendingSample: SampleData | null = null;
let mirrorTimer: ReturnType<typeof setInterval> | null = null;
let respondingTimer: ReturnType<typeof setInterval> | null = null;
let lastSampleAt = 0;
/** Throttle for device-error toasts so a burst of protocol errors can't spam. */
let lastErrorToastAt = 0;
/** Time the firmware takes to restart and boot after acknowledging a reboot. */
const REBOOT_BOOT_MS = 2000;
/** No sample within this window ⇒ "not responding". */
const RESPONDING_TIMEOUT_MS = 2000;
/** The connect-time configuration read got no answer. */
/**
 * The machine refuses all motion while its profile has no steps/mm; it says
 * so once, early in its startup, before a connect can hear it.
 */
export const PROFILE_INVALID_MESSAGE = 'Machine profile is missing or invalid; motion is refused until it is set';

/** Both steps/mm above 0: what the machine needs to move at all. */
function scalesUsable(config: MachineConfiguration): boolean {
  return config['Encoder (step/mm)'] > 0 && config['Servo (step/mm)'] > 0;
}

const CONFIG_UNANSWERED = 'The machine did not answer the configuration read. Read from device tries again.';

/** Last successful connection, kept for reconnect (SerialPort isn't serializable). */
let lastPort: SerialPort | null = null;
let lastBaud = DEFAULT_BAUD_RATE;
/** Set just before a user-initiated disconnect so loss handling can tell them apart. */
let userDisconnect = false;
/** Pending service-worker update applier (set by the PWA layer). */
let pendingUpdate: (() => void) | null = null;
/** Counts connections, so a firmware check that outlives its connection is dropped. */
let connectGeneration = 0;

/** Persisted serial preference so we can auto-reconnect next session. The port
 *  object itself isn't serializable — we re-find it via getPorts() by USB id. */
const SERIAL_PREF_KEY = 'mad.serialPref';
interface SerialPref {
  baud: number;
  vendorId?: number;
  productId?: number;
}

function saveSerialPref(port: SerialPort, baud: number): void {
  try {
    const info = port.getInfo();
    const pref: SerialPref = { baud, vendorId: info.usbVendorId, productId: info.usbProductId };
    localStorage.setItem(SERIAL_PREF_KEY, JSON.stringify(pref));
  } catch {
    /* storage unavailable; auto-reconnect just won't persist */
  }
}

function clearSerialPref(): void {
  try {
    localStorage.removeItem(SERIAL_PREF_KEY);
  } catch {
    /* ignore */
  }
}

function readSerialPref(): SerialPref | null {
  try {
    return JSON.parse(localStorage.getItem(SERIAL_PREF_KEY) ?? 'null') as SerialPref | null;
  } catch {
    return null;
  }
}

/** Find a still-granted port matching the saved preference (matchControlPort):
 *  the programming adapter on J1 may share the control adapter's USB id, and
 *  opening J1 restarts the machine, so an ambiguous match is left to the user. */
async function findGrantedPortForPref(pref: SerialPref | null): Promise<SerialPort | null> {
  let ports: SerialPort[] = [];
  try {
    ports = await deviceClient.getPorts();
  } catch {
    return null;
  }
  return matchControlPort(ports, pref);
}

/** Auto-reconnect to a previously-used, still-granted port at startup. */
async function maybeAutoConnect(connect: AppState['connect']): Promise<void> {
  const pref = readSerialPref();
  if (!pref) return;
  const match = await findGrantedPortForPref(pref);
  if (!match) return;
  await connect({ port: match, baud: pref.baud });
}

/** Ends the startup wait for the data folder; see autoConnectOnceFolderOpen. */
let stopFolderWait: (() => void) | null = null;

/**
 * Auto-connect at startup once the data folder is open. Until then the data
 * folder gate replaces the whole app, STOP and the machine's state included,
 * so the machine is never connected while the operator can see neither.
 */
function autoConnectOnceFolderOpen(): void {
  const start = (state: AppState): boolean => {
    if (!state.dataFolderReady) return false;
    void maybeAutoConnect(state.connect);
    return true;
  };
  if (start(useStore.getState())) return;
  stopFolderWait = useStore.subscribe((state) => {
    if (!start(state)) return;
    stopFolderWait?.();
    stopFolderWait = null;
  });
}

type SetState = (partial: Partial<AppState>) => void;
type GetState = () => AppState;

function stopTimers(): void {
  if (mirrorTimer) {
    clearInterval(mirrorTimer);
    mirrorTimer = null;
  }
  if (respondingTimer) {
    clearInterval(respondingTimer);
    respondingTimer = null;
  }
}

/** Retry a one-shot device read a few times. The protocol client is
 *  single-in-flight with no per-request retry, so a connect-time read can lose
 *  its window to the periodic sample/state polls (or a just-restarted, still
 *  warming emulator). Since the link is up, retrying recovers it instead of
 *  failing permanently. Returns undefined if every attempt misses. */
async function retryRead<T>(fn: () => Promise<T>, attempts = 4): Promise<T | undefined> {
  for (let i = 0; i < attempts; i++) {
    try {
       
      return await fn();
    } catch {
      /* missed its window — try again */
    }
  }
  return undefined;
}

/**
 * How the followed run's finish is decided (see domain/runTracking). Module
 * state, not a screen's, so the run is followed on whichever page the
 * operator is on; `run` in the store is what the screens see of it.
 */
let runTrack: RunTrack | null = null;
/** The followed run's program, drawn as its expected path once the machine accepts it. */
let runGcode: string[] = [];
/** The longest delay a timer takes: 2^31 - 1 ms. Longer ones fire at once. */
const MAX_TIMER_MS = 2_147_483_647;
/** Tells the operator when the followed run has gone on far longer than expected. */
let runWatchdog: ReturnType<typeof setTimeout> | null = null;
/** Stale "running" runs are cleaned up once per connection, at the first idle report. */
let staleRunsChecked = false;
/** A test found running that the app is not following is looked up once per connection. */
let runningRunChecked = false;

function clearRunWatchdog(): void {
  if (runWatchdog !== null) {
    clearTimeout(runWatchdog);
    runWatchdog = null;
  }
}

/** Mark the followed run overdue once it has gone `ms` more without ending. */
function startRunWatchdog(testName: string, expectedSec: number, ms: number): void {
  clearRunWatchdog();
  const due = Date.now() + ms;
  // A timer waits at most about 24.8 days; a longer test re-arms it until due.
  const arm = (): void => {
    runWatchdog = setTimeout(() => {
      runWatchdog = null;
      if (Date.now() < due) {
        arm();
        return;
      }
      const run = useStore.getState().run;
      if (run?.testName !== testName || run.phase !== 'running') return;
      logStore.warn('run-overdue', testName, { expectedSec });
      useStore.setState({ run: { ...run, overdue: true } });
    }, Math.min(due - Date.now(), MAX_TIMER_MS));
  };
  arm();
}

/** The machine acknowledged the start of the followed run. */
function acceptFollowedRun(): void {
  const run = useStore.getState().run;
  if (runTrack === null || run?.phase !== 'starting' || run.testName !== runTrack.testName) return;
  runTrack = { ...runTrack, acceptedAtMs: Date.now() };
  planTest(runGcode);
  logStore.info('run-accepted', run.testName);
  const { testName, expectedSec } = run;
  startRunWatchdog(testName, expectedSec, runWatchdogMs(expectedSec));
  useStore.setState({ run: { testName, expectedSec, phase: 'running', overdue: false } });
}

/** How long a recorded run's program takes (s); 0 when it cannot be worked out. */
function programSeconds(entry: TestRunEntry): number {
  // The program set off from the sample's extension when the run started.
  const { initialMachinePositionMm: machineMm, gaugeLengthMm } = entry;
  const startExtensionMm = machineMm !== undefined && gaugeLengthMm !== undefined ? machineMm - gaugeLengthMm : 0;
  try {
    return generateTestGcode(entry.motionProfile, startExtensionMm).durationS;
  } catch {
    return 0;
  }
}

/**
 * The machine is running a test the app is not following (the page was
 * reloaded, or the app reopened, mid-test): follow its run again, so how it
 * ends is recorded and the stuck-run watchdog covers it, as for a run started
 * in this session.
 */
async function followRunningRun(): Promise<void> {
  const following = () => runTrack !== null || runInProgress(useStore.getState().run);
  const testName = runningRunToFollow(await dataStore.getTestRunIndex(), useStore.getState().machineState);
  if (testName === null || following()) return;
  const entry = await dataStore.getTestRun(testName);
  if (entry === null || following() || !useStore.getState().machineState?.testRunning) return;
  const now = Date.now();
  const startedAtMs = Date.parse(entry.startedAt);
  const acceptedAtMs = Number.isFinite(startedAtMs) ? Math.min(startedAtMs, now) : now;
  const expectedSec = programSeconds(entry);
  runTrack = { testName, acceptedAtMs, seenRunningAtMs: now, lastHeardAtMs: now, outOfTouch: false };
  logStore.info('run-followed-again', testName, { expectedSec });
  startRunWatchdog(testName, expectedSec, Math.max(0, runWatchdogMs(expectedSec) - (now - acceptedAtMs)));
  useStore.setState({ run: { testName, expectedSec, phase: 'running', overdue: false } });
}

/** The machine ended the followed run `testName` as `ending` says: record it, then show it. */
function endFollowedRun(testName: string, ending: RunEnding): void {
  clearRunWatchdog();
  if (ending.status === 'completed') logStore.info('run-ended', testName, { status: ending.status });
  else logStore.warn('run-ended', testName, { status: ending.status, reason: ending.reason });
  const { notify } = useStore.getState();
  void recordRunEnding(dataStore, testName, ending, notify)
    .catch((err: unknown) => {
      logStore.error('run-record-failed', err instanceof Error ? err.message : String(err), { testName });
    })
    .then(() => {
      const run = useStore.getState().run;
      useStore.setState({
        ...(run?.testName === testName
          ? { run: { testName, expectedSec: run.expectedSec, phase: 'ended', ending } }
          : {}),
        runsChangedAt: Date.now(),
      });
    });
}

function advanceRunTracking(machine: MachineState | null): void {
  const testName = runTrack?.testName;
  const step = stepRunTrack(runTrack, machine, Date.now());
  runTrack = step.track;
  if (step.ended && testName !== undefined) endFollowedRun(testName, step.ended);
  if (!staleRunsChecked && machine !== null && !machine.testRunning && dataStore.connected) {
    staleRunsChecked = true;
    void completeStaleRuns(machine);
  }
  if (!runningRunChecked && machine !== null && machine.testRunning && dataStore.connected) {
    runningRunChecked = true;
    void followRunningRun();
  }
}

/** A notification from the machine: the followed run ends when it says how. */
function noticeRunTracking(message: string): void {
  const testName = runTrack?.testName;
  const step = noticeRunTrack(runTrack, message);
  runTrack = step.track;
  if (step.ended === undefined || testName === undefined) return;
  if (step.ended.status === 'error' && isProgramRefusal(step.ended.reason)) {
    void endRefusedRun(testName, runGcode, step.ended.reason);
  } else {
    endFollowedRun(testName, step.ended);
  }
}

/**
 * The machine refused the followed run's program before it moved: end the run
 * naming the line of `gcode` its check found, read from the machine, or with
 * the machine's `notice` when the check cannot be read.
 */
async function endRefusedRun(testName: string, gcode: readonly string[], notice: string): Promise<void> {
  const check = await deviceClient.readProgramCheck().catch(() => null);
  const reason = (check && programRefusalReason(check, gcode)) ?? notice;
  endFollowedRun(testName, { status: 'error', reason });
}

/**
 * Runs left marked running by a session that missed their finish (a reload or
 * a closed tab mid-test). The machine is idle, so their test is over: mark them
 * completed so their data can be downloaded, which also shows whether any was
 * recorded.
 */
async function completeStaleRuns(machine: MachineState): Promise<void> {
  const rows = await dataStore.getTestRunIndex();
  // The followed run's record is written when it finishes, which may still
  // be under way: it is never stale.
  const stale = staleRunningRuns(rows, machine, useStore.getState().run?.testName ?? null);
  if (stale.length === 0) return;
  const { notify } = useStore.getState();
  for (const name of stale) {
    logStore.warn('stale-run-completed', name);
    await recordRunEnding(dataStore, name, { status: 'completed' }, notify);
  }
  useStore.setState({ runsChangedAt: Date.now() });
}

/** Shared post-connect setup for both the serial and dev-WebSocket paths. */
function afterConnect(set: SetState, getState: GetState, label: string): void {
  // The last reading of an earlier connection describes a machine that may
  // since have reset or moved; a run takes its gauge length from latestSample,
  // so nothing reads one until this connection has reported its own.
  set({ connection: 'connected', portLabel: label, latestSample: null });
  staleRunsChecked = false;
  runningRunChecked = false;

  if (mirrorTimer) clearInterval(mirrorTimer);
  mirrorTimer = setInterval(() => {
    if (pendingSample) {
      set({ latestSample: pendingSample });
      pendingSample = null;
    }
  }, SAMPLE_MIRROR_INTERVAL_MS);

  // Health watchdog: "responding" iff a sample arrived recently.
  if (respondingTimer) clearInterval(respondingTimer);
  lastSampleAt = 0;
  respondingTimer = setInterval(() => {
    const responding = Date.now() - lastSampleAt < RESPONDING_TIMEOUT_MS;
    if (responding !== getState().responding) set({ responding });
  }, 500);

  // Seed charts with any samples the worker decoded before the UI caught up.
  void deviceClient
    .getStoredSamples()
    .then((samples) => seedSamples(samples, MSG_SAMPLE_PERIOD_MS))
    .catch(() => undefined);

  // The protocol question first, then the initial device info. Firmware on
  // another protocol answers the configuration reads in a layout this app
  // would misread, so they wait for the verdict and are skipped on a mismatch.
  // Background reads retry a transient miss (the link is up). A configuration
  // that never comes is reported on Settings (`configError`), never as the
  // connection's `error`. A reply that outlives its connection is dropped:
  // the next connection reads its own board.
  const generation = connectGeneration;
  void checkConnectedFirmware({
    client: deviceClient,
    read: retryRead,
    isCurrent: () => generation === connectGeneration,
    apply: set,
    appProtocol: PROTOCOL_VERSION,
    minFirmware: MIN_FIRMWARE,
    afterCompatible: () => {
      // The machine answered this app's protocol here: this is its control port.
      if (lastPort) rememberControlPort(lastPort);
      void retryRead(() => deviceClient.readMachineConfiguration()).then((config) => {
        if (generation !== connectGeneration) return;
        set(config ? configRead(config) : { configError: CONFIG_UNANSWERED });
        const running = getState().bootConfig;
        if (running !== null && !scalesUsable(running)) getState().notify(NotificationType.ERROR, PROFILE_INVALID_MESSAGE);
      });
      void retryRead(() => deviceClient.readSampleProfile()).then((sampleProfile) => {
        if (sampleProfile && generation === connectGeneration) set({ sampleProfile });
      });
    },
  });
}

/**
 * Forget the connected firmware's verdict when its connection ends: the next
 * connection asks again, and may be another board. Lifts the motion block
 * with it, since there is nothing left to drive.
 */
function clearFirmwareVerdict(set: SetState): void {
  connectGeneration += 1;
  deviceClient.setMotionBlock(null);
  set({ firmwareCompat: null, deviceProtocol: null });
}

/**
 * When the connected firmware cannot be driven, say why and withhold the
 * command; null when it may be sent. The device client refuses the command
 * anyway; this is the operator hearing the reason at the moment they asked.
 */
/** `1 run`, `3 runs`. */
function runCount(n: number): string {
  return `${n} run${n === 1 ? '' : 's'}`;
}

function refusedForFirmware(getState: GetState, what: string): CommandResult | null {
  const reason = deviceClient.motionBlockReason();
  if (reason === null) return null;
  logStore.warn(`${what}-refused`, reason);
  getState().notify(NotificationType.WARN, reason);
  return { outcome: 'withheld', why: reason };
}


/** Set while a connect runs; see `connect`. */
let connectInFlight: Promise<void> | null = null;

async function connectOnce(args: ConnectArgs, set: SetState, getState: GetState): Promise<void> {
  connectGeneration += 1;
  // Fail closed: nothing moves the gantry until the firmware has said it speaks
  // this app's protocol (checkConnectedFirmware lifts it).
  deviceClient.setMotionBlock(describeFirmwareCompat(CHECKING));
  // What the last board reported is forgotten: this connection may be another
  // board, or the same one on new firmware, and reads its own.
  set({
    connection: 'connecting',
    error: null,
    firmwareCompat: CHECKING,
    deviceProtocol: null,
    firmwareVersion: null,
    config: null,
    bootConfig: null,
    configError: null,
    sampleProfile: null,
  });
  try {
    const port = args.port ?? (await deviceClient.requestPort());
    const baud = args.baud ?? DEFAULT_BAUD_RATE;
    resetLiveBuffer();
    clearExpectedPath();
    userDisconnect = false;
    await deviceClient.connect(port, baud);
    lastPort = port;
    lastBaud = baud;
    saveSerialPref(port, baud); // remember for next-session auto-reconnect
    const info = port.getInfo();
    const label =
      info.usbVendorId !== undefined
        ? `USB ${info.usbVendorId.toString(16)}:${(info.usbProductId ?? 0).toString(16)}`
        : 'Serial device';
    logStore.info('connect', 'link established', { baud, label });
    set({ canReconnect: false });
    afterConnect(set, getState, label);
  } catch (err) {
    // A failed (re)connect keeps canReconnect as-is so the user can retry.
    clearFirmwareVerdict(set);
    logStore.error('connect-failed', err instanceof Error ? err.message : String(err));
    set({
      connection: 'disconnected',
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Mirror the data folder into the store. The folder's settings (the GitHub
 * token) load before it is reported ready, so no screen sees an open folder
 * whose settings are still missing. A settings file that cannot be read is
 * logged and leaves the folder usable.
 */
async function publishDataFolder(set: (partial: Partial<AppState>) => void): Promise<void> {
  if (dataStore.connected) {
    try {
      await loadToken(dataStore);
    } catch (err) {
      logStore.warn('settings-load', err instanceof Error ? err.message : String(err));
    }
  }
  set({
    dataFolder: dataStore.directoryName,
    dataFolderReady: dataStore.connected,
    dataFolderNeedsPermission: dataStore.needsPermission,
  });
}

export const useStore = create<AppState>((set, getState) => ({
  connection: 'disconnected',
  responding: false,
  error: null,
  portLabel: null,
  canReconnect: false,
  machineState: null,
  run: null,
  runsChangedAt: 0,
  followRun: (testName, gcode, expectedSec) => {
    clearRunWatchdog();
    runTrack = { testName, acceptedAtMs: null, seenRunningAtMs: null, lastHeardAtMs: null, outOfTouch: false };
    runGcode = gcode;
    logStore.info('run-track', testName, { expectedSec });
    set({ run: { testName, expectedSec, phase: 'starting' } });
  },
  failRunStart: (testName, reason) => {
    const run = getState().run;
    if (!runInProgress(run) || run?.testName !== testName) return;
    if (runTrack?.testName === testName) runTrack = null;
    clearRunWatchdog();
    logStore.warn('run-start-failed', testName, { reason });
    set({ run: { testName, expectedSec: run.expectedSec, phase: 'failed', reason } });
  },
  latestSample: null,
  config: null,
  bootConfig: null,
  configError: null,
  sampleProfile: null,
  firmwareVersion: null,
  deviceProtocol: null,
  firmwareCompat: null,
  notifications: [],
  dataFolder: null,
  dataFolderReady: false,
  dataFolderNeedsPermission: false,
  dataFolderChecked: false,
  updateReady: false,

  init: () => {
    if (initialized) return;
    initialized = true;
    unsubscribe = deviceClient.subscribe((events: DeviceEvent[]) => {
      for (const e of events) {
        // Pure event→patch reduction (B4); side effects (timers, toasts, record) stay here.
        const patch = reduceDeviceEvent(e, userDisconnect);

        if (patch.sample) {
          const target = patch.sample['Machine Setpoint (mm)'];
          pushSample(patch.sample, (t) => expectedPositionAt(t, target));
          pendingSample = patch.sample;
          lastSampleAt = Date.now();
        }
        if (e.kind === 'state' && patch.machineState !== undefined) {
          // State arrives every second; only transitions are worth an entry.
          if (patch.machineState !== null) {
            logStateTransition(getState().machineState ?? null, patch.machineState);
          }
          set({ machineState: patch.machineState });
          advanceRunTracking(patch.machineState);
          // With motion off the machine drops its queued moves, so the planned
          // path no longer describes anything.
          if (patch.machineState && (!patch.machineState.motionEnabled || patch.machineState.faultedReason !== FaultedReason.NONE)) {
            clearExpectedPath();
          }
        }
        if (patch.config !== undefined) set(patch.config ? configRead(patch.config) : { config: null });
        if (patch.sampleProfile !== undefined) set({ sampleProfile: patch.sampleProfile });
        if (patch.firmwareVersion !== undefined) set({ firmwareVersion: patch.firmwareVersion });

        // The ack arrives in order with the machine's notifications, so
        // everything after it belongs to the started run.
        if (e.kind === 'ack' && e.success && e.command === MSG_WRITE_TEST_RUN) acceptFollowedRun();

        if (patch.counters) {
          for (const c of patch.counters) {
            if (c === 'connected') logStore.info('connected');
            else if (c === 'device-error' && e.kind === 'error') logStore.error('device-error', e.message);
            else if (c === 'timeout') logStore.warn('timeout');
            else if (c === 'nack' && e.kind === 'ack') logStore.warn('nack', undefined, { command: e.command });
          }
        }

        if (patch.errorToast) {
          const now = Date.now();
          if (now - lastErrorToastAt > 5000) {
            lastErrorToastAt = now;
            getState().notify(NotificationType.WARN, patch.errorToast);
          }
        }

        if (patch.notification) noticeRunTracking(patch.notification.Message);
        if (patch.notification && isRebootNotice(patch.notification.Message)) {
          // Shown as the reboot prompt instead of a toast.
          logStore.info('reboot-needed', patch.notification.Message.trim());
          set({ rebootNeeded: true });
        } else if (patch.notification) {
          set((s) => ({
            notifications: [
              ...s.notifications.slice(-49),
              {
                Type: patch.notification!.Type as NotificationType,
                Message: patch.notification!.Message,
                id: (notificationSeq += 1),
                t: Date.now(),
              },
            ],
          }));
        }

        if (patch.disconnect) {
          const lost = patch.disconnect.unexpected;
          userDisconnect = false;
          stopTimers();
          clearFirmwareVerdict(set);
          if (lost) logStore.warn('disconnected', patch.disconnect.reason ?? 'link lost');
          else logStore.info('disconnected', 'user disconnect');
          // Flush the freshest sample so the frozen readouts show the true last
          // reading at the moment of loss (the 250ms mirror could be stale).
          const flushed = pendingSample;
          pendingSample = null;
          set({
            connection: 'disconnected',
            machineState: patch.machineState ?? null,
            responding: false,
            ...(flushed ? { latestSample: flushed } : {}),
            ...(lost
              ? {
                  error: patch.disconnect.reason
                    ? `Device disconnected (${patch.disconnect.reason})`
                    : 'Device disconnected',
                  canReconnect: lastPort !== null,
                }
              : {}),
          });
          if (lost) {
            set((s) => ({
              notifications: [
                ...s.notifications.slice(-49),
                {
                  Type: NotificationType.ERROR,
                  Message: 'Device disconnected — check the cable, then Reconnect.',
                  id: (notificationSeq += 1),
                  t: Date.now(),
                },
              ],
            }));
          }
        }

        if (e.kind === 'portAvailable') {
          // The device came back (replug) — try to resume automatically.
          const s = getState();
          if (s.connection === 'disconnected' && s.canReconnect) void s.reconnect();
        }
      }
    });

    // Restore persisted session: data folder, then the last serial device.
    void getState().restoreDataFolder();
    autoConnectOnceFolderOpen();
  },

  connect: async (args = {}) => {
    // One connect at a time: the startup auto-connect and a click on Connect
    // would otherwise both open the port, and the second open fails.
    if (connectInFlight) return connectInFlight;
    connectInFlight = connectOnce(args, set, getState).finally(() => {
      connectInFlight = null;
    });
    return connectInFlight;
  },

  disconnect: async () => {
    logStore.info('disconnect', 'user requested');
    stopTimers();
    userDisconnect = true;
    clearSerialPref(); // intentional disconnect ⇒ don't auto-reconnect next session
    let error: string | null = null;
    try {
      await deviceClient.disconnect();
    } catch (err) {
      // The session is over either way; what is left is a port the browser
      // would not let go of, which the operator must hear about.
      error = err instanceof Error ? err.message : String(err);
    }
    clearFirmwareVerdict(set);
    set({
      connection: 'disconnected',
      responding: false,
      latestSample: null,
      machineState: null,
      canReconnect: false,
      ...(error ? { error } : {}),
    });
  },

  reconnect: async () => {
    const s = getState();
    if (s.connection !== 'disconnected') {
      logStore.debug('reconnect', 'skipped — not disconnected', { connection: s.connection });
      return;
    }
    // Re-resolve via getPorts() (a replug yields a fresh SerialPort object; the
    // cached lastPort handle may be stale); fall back to the cached handle.
    const resolved = await findGrantedPortForPref(readSerialPref());
    const port = resolved ?? lastPort;
    if (!port) {
      // The usual cause of "Reconnect does nothing": the browser dropped the
      // port grant, so there is nothing to reconnect to without a user gesture.
      logStore.warn('reconnect', 'no granted port available');
      return;
    }
    logStore.info('reconnect', 'retrying last port', {
      source: resolved ? 'getPorts' : 'cached handle',
      baud: lastBaud,
    });
    await s.connect({ port, baud: lastBaud });
  },

  restoreDataFolder: async () => {
    try {
      await dataStore.restoreDirectory();
      await publishDataFolder(set);
    } finally {
      set({ dataFolderChecked: true });
    }
  },

  chooseDataFolder: async () => {
    await dataStore.chooseDirectory();
    await publishDataFolder(set);
  },

  grantDataFolder: async () => {
    await dataStore.requestPermission();
    await publishDataFolder(set);
  },

  refreshConfig: async () => {
    // Firmware on another protocol lays its configuration out differently:
    // anything read from it would be misread, so it is not asked. Settings
    // says so from the firmware verdict.
    if (deviceClient.motionBlockReason() !== null) return;
    // An answer, or a failure, that outlives its connection is dropped: the
    // next connection reads its own board.
    const generation = connectGeneration;
    try {
      const config = await deviceClient.readMachineConfiguration();
      if (generation === connectGeneration) set(configRead(config));
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      logStore.warn('read-config-failed', reason);
      if (generation === connectGeneration) set({ configError: `The configuration could not be read: ${reason}` });
    }
  },

  saveConfig: async (config) => {
    const refused = refusedForFirmware(getState, 'save-config');
    if (refused) return refused;
    // Field-level diff, not the whole object: a wrong machine configuration is
    // a common silent root cause, and "what did they actually change" is the
    // question a report needs to answer. Values are plain numbers/strings.
    const changed = diffConfig(getState().config, config);
    logStore.info('saveConfig', undefined, {
      changedCount: Object.keys(changed).length,
      ...changed,
    });
    const result = await deviceClient.writeMachineConfiguration(config);
    logStore.info('saveConfig', result.outcome, { ...result });
    // The machine reads its profile from the SD card at startup only.
    if (accepted(result)) {
      configWrittenSinceBoot = true;
      set({ config, rebootNeeded: true });
    }
    return result;
  },

  unsavedWork: null,
  setUnsavedWork: (what) => {
    if (getState().unsavedWork !== what) set({ unsavedWork: what });
  },
  rebootNeeded: false,
  dismissReboot: () => set({ rebootNeeded: false }),
  rebootMachine: async () => {
    const s = getState();
    const port = lastPort;
    if (!port) {
      logStore.warn('reboot', 'no connection');
      return 'no-connection';
    }
    if (s.machineState?.testRunning) {
      logStore.warn('reboot', 'refused: a test is running');
      return 'refused';
    }
    const baud = lastBaud;
    // The control port has no reset line: the machine restarts on command,
    // after its ACK. Reconnecting then reads the new boot afresh.
    logStore.info('reboot', 'asking the machine to restart');
    const answer = await deviceClient.reboot().catch(() => UNANSWERED);
    if (!accepted(answer)) {
      logStore.warn('reboot', 'the machine did not acknowledge the reboot', { ...answer });
      return answer.outcome === 'refused' ? 'refused' : 'unanswered';
    }
    // The restart loads what was written: the reconnect reads the running configuration.
    configWrittenSinceBoot = false;
    await s.disconnect();
    await new Promise((resolve) => setTimeout(resolve, REBOOT_BOOT_MS));
    await getState().connect({ port, baud });
    if (getState().connection !== 'connected') return 'reconnect-failed';
    set({ rebootNeeded: false });
    return 'restarted';
  },

  eraseSdCard: async (onProgress) => {
    logStore.info('erase-sd-card');
    const refused = refusedForFirmware(getState, 'erase-sd-card');
    if (refused?.outcome === 'withheld') return { kind: 'withheld', why: refused.why };
    const outcome = await eraseSdCard({
      client: deviceClient,
      onProgress,
      isConnected: () => getState().connection === 'connected',
    });
    logStore.info('erase-sd-card', outcome.kind, { ...outcome });
    const { notify } = getState();
    switch (outcome.kind) {
      case 'done': {
        const lost = dataStore.connected
          ? await dataStore.markRunsErasedFromMachine(new Date().toISOString()).catch((err: unknown) => {
              const message = err instanceof Error ? err.message : String(err);
              notify(NotificationType.ERROR, `The data folder could not record which runs the erase removed: ${message}`);
              return [];
            })
          : [];
        if (lost.length > 0) {
          set({ runsChangedAt: Date.now() });
          notify(
            NotificationType.WARN,
            `${runCount(lost.length)} in this data folder had not been downloaded; their data is no longer on the machine.`,
          );
        }
        break;
      }
      case 'refused':
        notify(NotificationType.ERROR, `The machine did not erase its SD card. ${nackReasonDescription(outcome.reason)}`);
        break;
      case 'unanswered':
        notify(
          NotificationType.ERROR,
          'The machine stopped answering before it said how the SD card erase ended. Reconnect and erase again to finish it.',
        );
        break;
      case 'failed':
      case 'withheld':
        // The machine's notification names what stopped it; the firmware banner says why it was withheld.
        break;
    }
    return outcome;
  },

  applySampleProfile: async (profile) => {
    const refused = refusedForFirmware(getState, 'apply-sample-profile');
    if (refused) return refused;
    const result = await deviceClient.writeSampleProfile(profile);
    logStore.info('applySampleProfile', result.outcome, { ...result });
    if (accepted(result)) set({ sampleProfile: profile });
    return result;
  },

  setMotionEnabled: async (enabled) => {
    logStore.info('motion-enable', undefined, { enabled });
    const refused = enabled ? refusedForFirmware(getState, 'motion-enable') : null;
    if (refused) return refused;
    const result = await logOutcome('motion-enable', deviceClient.setMotionEnabled(enabled));
    if (!enabled && accepted(result)) set(motionShownOff);
    return result;
  },
  takeLatestSample: () => {
    if (pendingSample) {
      set({ latestSample: pendingSample });
      pendingSample = null;
    }
    return getState().latestSample;
  },
  emergencyStop: async () => {
    logStore.warn('estop', 'user pressed STOP');
    clearExpectedPath();
    const ok = accepted(await deviceClient.emergencyStop().catch(() => UNANSWERED));
    logStore.warn('estop-result', undefined, { acknowledged: ok });
    if (ok) set(motionShownOff);
    set((s) => ({
      notifications: [
        ...s.notifications.slice(-49),
        {
          Type: ok ? NotificationType.WARN : NotificationType.ERROR,
          Message: ok
            ? 'Emergency stop — motion disabled.'
            : 'Emergency stop sent — confirm the machine has stopped.',
          id: (notificationSeq += 1),
          t: Date.now(),
        },
      ],
    }));
  },
  manualMove: (mm, speed) => {
    logStore.info('jog', undefined, { mm, speed });
    const refused = refusedForFirmware(getState, 'jog');
    if (refused) return Promise.resolve(refused);
    planJog(mm, speed);
    return logOutcome('jog', deviceClient.manualMove(mm, speed)).then(
      (result) => {
        if (!accepted(result)) clearExpectedPath();
        return result;
      },
      (err: unknown) => {
        clearExpectedPath();
        throw err;
      },
    );
  },
  homeAxis: () => {
    logStore.info('home');
    const refused = refusedForFirmware(getState, 'home');
    if (refused) return Promise.resolve(refused);
    // Homing runs to the endstop, a path the app cannot draw.
    clearExpectedPath();
    return logOutcome('home', deviceClient.homeAxis());
  },
  zeroForce: () => {
    logStore.info('zero-force');
    if (refusedForFirmware(getState, 'zero-force')) return Promise.resolve();
    return deviceClient.zeroForce();
  },
  zeroLength: () => {
    logStore.info('zero-length');
    if (refusedForFirmware(getState, 'zero-length')) return Promise.resolve();
    return deviceClient.zeroLength();
  },
  refusalForFirmware: (what) => {
    const refused = refusedForFirmware(getState, what);
    return refused?.outcome === 'withheld' ? refused.why : null;
  },

  dismissNotification: (id) =>
    set((s) => ({ notifications: s.notifications.filter((n) => n.id !== id) })),

  notify: (type, message) => {
    // Everything the user was actually shown, so a report reflects their view
    // of events and not just the machine's.
    if (type === NotificationType.ERROR) logStore.error('toast', message);
    else if (type === NotificationType.WARN) logStore.warn('toast', message);
    else logStore.info('toast', message);
    set((s) => ({
      notifications: [
        ...s.notifications.slice(-49),
        { Type: type, Message: message, id: (notificationSeq += 1), t: Date.now() },
      ],
    }));
  },

  notifyUpdateAvailable: (apply) => {
    pendingUpdate = apply;
    set({ updateReady: true });
    getState().notify(
      NotificationType.INFO,
      'A new version is available. It will be applied when you disconnect.',
    );
  },

  applyUpdate: () => {
    const s = getState();
    if (s.connection !== 'disconnected' || s.machineState?.testRunning) {
      getState().notify(NotificationType.WARN, 'Disconnect the device before updating.');
      return;
    }
    pendingUpdate?.();
  },
}));

/** Test-only: tear down the singleton subscription + module state so each test
 *  starts from a clean slate (the store is otherwise an app-lifetime singleton). */
export function __resetStoreForTests(): void {
  unsubscribe?.();
  unsubscribe = null;
  stopFolderWait?.();
  stopFolderWait = null;
  stopTimers();
  initialized = false;
  configWrittenSinceBoot = false;
  pendingSample = null;
  lastSampleAt = 0;
  lastErrorToastAt = 0;
  lastPort = null;
  lastBaud = DEFAULT_BAUD_RATE;
  userDisconnect = false;
  pendingUpdate = null;
  connectGeneration = 0;
  runTrack = null;
  runGcode = [];
  clearRunWatchdog();
  staleRunsChecked = false;
  runningRunChecked = false;
}
