/**
 * E2E parity suite runner.
 *
 * Drives the real app against the board and an OPFS data folder — see
 * fixtures.mjs and docs/TEST_PLAN.md.
 *
 * ONE configuration touches the board: the shipped P2 image interpreted by
 * the ISS, with the app in the host's Chrome held to the board's clock by
 * embsim's `chrome-cdp` node. Every page and dedicated worker lives the
 * board's time, a 1 ms quantum at a time over DevTools, and the page's Web
 * Serial port is the node's, on the board's protocol pins. The browser
 * cannot outrun the board, because it lives only the time the board grants
 * it. The board is the machine's project, SIL/mad-cosim.toml, under `embsim
 * run` (embsim MIGRATING-MAD.md step 10): the Edge carrier as built and the
 * P2-EC module in its socket, the firmware booted off the module's flash, and the node
 * on the carrier's control port J4, where the machine's FTDI adapter sits
 * (USB 0403:6001). Locally:
 *   cd SIL && make e2e-emulator          # prints "DevTools at http://127.0.0.1:9222"
 *   npm run dev                          # the app, on the host
 *   CDP_URL=http://127.0.0.1:9222 npm run e2e
 * (`make e2e` in SIL/ does all three and stops what it started.)
 *
 * Every budget on that route is board time: a locator's `waitFor` timeout,
 * `waitPageTime()` and `pageClock()` all count the page's clock, which is the
 * board's. Nothing in the suite asserts on host time. The board runs at a few
 * percent of real time, so a healthy scenario costs minutes of host time; a
 * budget bounds a hang, it never paces a passing run.
 *
 * The three link-drop scenarios (B5-reconnect, M11-idle-drop,
 * M11-mid-test-drop) pull the node's cable (`__embsim.link`): the port's
 * streams error with NetworkError, `disconnect` fires, and on the plug the
 * port returns as a new SerialPort with `connect`, which the app answers by
 * reconnecting to the port whose USB ids (0403:6001) it remembers.
 *
 * What the project cannot do, the suite skips there, saying why
 * (`PROJECT_CANNOT`, below). The scenarios that move the carriage
 * (`MOVES`) run on the machine's project like every other: `cd SIL && make
 * e2e-motion` takes them from `--list --moves` and runs them on
 * mad-cosim.toml, the set the nightly splits across its motion jobs.
 * SERVO-stall runs on SIL/mad-hard-stop-cosim.toml, mad-cosim.toml with a
 * hard stop 3 mm above the carriage's start (MaD #298): `cd SIL && make
 * e2e-stall` jogs the carriage into the stop there. mad-cosim.toml skips
 * SERVO-stall, since nothing stops its carriage, and the hard-stop board
 * skips the other scenarios that move the carriage, since its stop would
 * meet them.
 *
 * Without CDP_URL only the board-free scenarios run: A1, FW1/2/3/5/6/7/8/9/10/11
 * and COMPAT-reconnect/-silent/-update-loop/-app-release/-app-firmware launch
 * a host Chrome against in-page fakes and need no emulator at all (FW1
 * flashes a board when one is attached, below; COMPAT-app-release starts a
 * second dev server of its own, at a release's base), which is what ci.yml's
 * per-PR `control-e2e-boardless` job runs:
 *   npm run dev
 *   SCENARIOS=A1,FW1,FW2,FW3,FW5,FW6,FW7,FW8,FW9,FW10,FW11,COMPAT-reconnect,COMPAT-silent,COMPAT-update-loop,COMPAT-app-release,COMPAT-app-firmware npm run e2e
 * Naming a board scenario without CDP_URL is refused.
 *
 * COMPAT-app-too-old needs firmware the app cannot drive in the module's
 * flash (E2E_FIRMWARE names it): `cd SIL && make e2e-compat` puts this
 * tree's firmware built one protocol_version ahead there and runs it.
 * On a board with this tree's firmware they are skipped, saying so, and on
 * one with other firmware every other board scenario is.
 *
 * FW-ISS (the app flashing the ISS's mask ROM) needs the ROM board, not the
 * firmware's: the project's serial boot, SIL/mad-serial-boot-cosim.toml
 * (`cd SIL && make e2e-rom`, which sets E2E_BOARD=rom and names that file
 * in E2E_PROJECT). On that board it is the only scenario that runs; on the
 * firmware's it is skipped.
 *
 * FW1 with a board flashes the board's firmware for real (MaD #134), on the
 * reflash board: SIL/mad-reflash-cosim.toml, the firmware off the module's
 * flash, the host on the programming port J1 with the Prop Plug's reset on
 * J1.3 and the ROM's serial window open after a reset (`cd SIL && make
 * e2e-reflash`, which sets E2E_BOARD=reflash and the image to flash,
 * E2E_REFLASH_IMAGE, this tree's debug build stamped E2E_REFLASH_VERSION;
 * the board boots the debug build too, the build that logs on J1).
 * COMPAT-reflash runs there too, on the release from before the protocol
 * handshake (E2E_FIRMWARE=old), whose protocol is on J1, and installs the
 * same image from the too-old banner. The new firmware's protocol is on the
 * control port J4, out of that board's one port's reach, so each reads the
 * firmware's boot line in the board's log (E2E_BOARD_LOG) instead of
 * reconnecting. On that board they are the only scenarios that run; on the
 * others they are skipped; without a board FW1 flashes the in-page fake.
 *
 * Covers the parity-critical scenarios of docs/TEST_PLAN.md §4: A1, B1–B5, C1/C3/C4, D1/D2/D3,
 * E1, F1/F2/F4/F6/F7, G1/G2/G3 + G-limit, H1–H5, I1–I4, J1 (in G-limit), K1 (in B2+B3+B4) — plus
 * regressions ported from the desktop SIL suite (NAV, settled-jog, slack→tension, fractional
 * precision, back-to-back runs, TC1/TC4/TC6/TC11/TC14, TM-busy-restart / TM-manual-gate for
 * testManagement isBusy lifecycle, WAVE-sine for the waveform/math move that replaced arcs,
 * and VT-linear for virtual-time position/encoder at t0+100_000 µs).
 * §4 IDs without a dedicated scenario (C2 tooltips, F3 .sp import, F5 set save/load) are
 * unit/presence-covered.
 */

import {
  newSilPage,
  connectToSil,
  recoverMachine,
  chooseDataFolder,
  dumpFailureArtifacts,
  setCurrentScenario,
  installFakeBootRom,
  installOpfsDataDir,
  OPFS_DIR,
  APP_URL,
  APP_URL_HOST,
  dropLink,
  BOARD,
  HIL,
  DEVICE,
  CDP_URL,
  boardGrantedPort,
  chromium,
  press,
  enableMotion,
  pageClock,
  waitPageTime,
  restoreLink,
  takePageTime,
  DEVICE_WAIT_MS,
  awaitResponding,
  readAppLog,
  hilSerialArg,
  assertOnControlPort,
  PORT_USB,
  PROG_USB,
  BRIDGE_URL,
  PROG_BRIDGE_URL,
} from './fixtures.mjs';
import { regressionScenarios } from './regressions.mjs';
import { inPosition, profileDiff, readProfile, withMachine, writeProfile } from './hil-profile.mjs';
import {
  reboot as hilReboot,
  rebootCmd,
  awaitBooted,
  armBootMarker,
  bootMarkerGone,
  j1Reset,
  reopenSession,
  sessionState,
  hilRecover,
  hilSettle,
  BOOT_LINE,
  HIL_DEBUG_IMAGE,
  NEEDS_DEBUG_IMAGE,
} from './hil-reset.mjs';
import { hilScenarios, hilImportFailures } from './hil/index.mjs';
import { recordScenario, verdicts, BenchFault, setBenchHealth, getBenchHealth } from './hil/verdicts.mjs';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  CONTRACT_UM,
  assertFollowsLinearUm,
  assertFollowsSineWindowUm,
} from './motion-accuracy.mjs';

import {
  interpolateAtUs,
  motionStartTimeUs,
  resampledPathMm,
  assertSineMatch,
  assertWaveformExcursion,
  waveformFeasible,
  sineFollowWindow,
} from './waveformMetrics.mjs';

/** Sprint C parameterized matrices (M8–M12). */
const MATRIX = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'matrix-catalog.json'), 'utf8'),
);

// The scenarios that need no board: they launch a host Chrome against
// in-page fakes (the capability gate, and the flasher against a fake boot
// ROM), so they run without an emulator. FW1 is one only where there is no
// board (`boardFree`, below).
const BOARD_FREE = new Set([
  'A1', 'FW1', 'FW2', 'FW3', 'FW5', 'FW6', 'FW7', 'FW8', 'FW9', 'FW10', 'FW11',
  'COMPAT-reconnect', 'COMPAT-silent', 'COMPAT-update-loop', 'COMPAT-app-release', 'COMPAT-app-firmware',
]);

// The firmware in the board's flash (make e2e-compat sets it): 'future', this tree's firmware generated one protocol_version ahead; unset,
// this tree's. Each compatibility scenario below needs one of them, and every
// other board scenario needs this tree's.
const FIRMWARE = process.env.E2E_FIRMWARE || 'current';
const NEEDS_FIRMWARE = new Map([
  ['COMPAT-app-too-old', 'future'],
  ['COMPAT-reflash', 'old'],
]);
/** Why board scenario `id` cannot run on this board's firmware, or ''. */
const wrongFirmware = (id) => {
  if (boardFree(id)) return '';
  const wants = NEEDS_FIRMWARE.get(id) ?? 'current';
  if (wants === FIRMWARE) return '';
  return wants === 'current'
    ? `needs this tree's firmware; the board runs the ${FIRMWARE} one`
    : `needs the ${wants} firmware on the board: make e2e-compat`;
};

// The board is the mask ROM, not the firmware: the project's serial boot,
// mad-serial-boot-cosim.toml (make e2e-rom). Only FW-ISS, the app flashing
// that ROM, runs.
const ROM_BOARD = process.env.E2E_BOARD === 'rom';

// The board is the app's flasher's: SIL/mad-reflash-cosim.toml (make
// e2e-reflash), the firmware off the module's flash with the Prop Plug's
// reset on J1.3 and the ROM's serial window open after a reset (MaD #134).
// FW1 runs there on this tree's firmware, and COMPAT-reflash on the old
// one, each flashing E2E_REFLASH_IMAGE, this tree's build stamped
// E2E_REFLASH_VERSION, through the ROM's loader for real.
const REFLASH_BOARD = process.env.E2E_BOARD === 'reflash';

// The special boards' scenarios; every other board scenario is the
// firmware board's (mad-cosim.toml and its twins).
const ONLY_ON = new Map([['FW-ISS', 'rom'], ['FW1', 'reflash'], ['COMPAT-reflash', 'reflash']]);
const THIS_BOARD = ROM_BOARD ? 'rom' : REFLASH_BOARD ? 'reflash' : 'firmware';
const MAKE_FOR = { rom: 'make e2e-rom', reflash: 'make e2e-reflash', firmware: 'make e2e' };
/** Whether `id` is this board's to run. */
const onThisBoard = (id) => (ONLY_ON.get(id) ?? 'firmware') === THIS_BOARD;
/**
 * Whether `id` runs without a board here. FW1 flashes the board's firmware
 * wherever a board is attached, so it needs one then (the reflash board's);
 * without one it flashes the in-page fake boot ROM.
 */
const boardFree = (id) => BOARD_FREE.has(id) && !(id === 'FW1' && (BOARD || REFLASH_BOARD));

// The scenarios that command the carriage to move: a jog, a home, or a test
// profile with a linear or waveform move. Each asserts on that motion, or on
// a test that runs while the carriage follows its setpoint.
const MOVES = new Set([
  'G2+G3+H2+I', 'G-limit', 'TC1-multiset', 'M13-jog-endpoint', 'M13-home-endpoint',
  ...MATRIX.M12_linear_um.map((cell) => cell.id), 'M12-dwell', 'M12-sigmoid',
  ...MATRIX.M10_waveform.map((wf) => wf.id), 'TC4-dwell', 'TC6-disable-stops', 'TC11-velocity',
  'VT-linear', 'TC14-jog', ...MATRIX.M8_jog.map((cell) => cell.id), 'M11-mid-test-drop',
  'D2-settled-jog', 'D3+SR-slack', ...MATRIX.M9_force_slack.map((cell) => cell.id),
  'P1-precision', 'BB-back-to-back', 'TM-busy-restart', 'TM-manual-gate', 'TM-run-during-jog', 'SERVO-stall', 'CAL1',
  'COMPAT-ok-motion',
  'REG-travel', 'REG-zero-speed', 'REG-sample-velocity', 'REG-sample-displacement', 'REG-second-start',
  'REG-stop-upload', 'REG-disable-upload', 'REG-run-endings',
]);

// What the machine's project cannot do (SIL/mad-cosim.toml), each with
// why. The suite skips these there, named in SCENARIOS or not, saying so;
// a run in which every scenario was skipped fails, since it checked
// nothing. E2E_PROJECT_CANNOT=run runs them anyway,
// for a change to the board, its file or the kinds that may lift the
// reason. `--list --cannot` lists them.
//
// SERVO-stall drives the carriage into a hard stop, which only one board's
// machine has (the machine's hard_stop_mm; mad-catalog/src/machine.rs, "The
// hard stop"; MaD #298).
const STOP_WHY =
  'drives the carriage into a hard stop, which this board\'s machine has none of (MaD #298): make e2e-stall runs it on mad-hard-stop-cosim.toml';
const PROJECT_CANNOT = new Map([['SERVO-stall', STOP_WHY]]);
// mad-cosim.toml with a hard stop on its carriage, 3 mm above the
// carriage's start (SIL/mad-hard-stop-cosim.toml, the machine's
// hard_stop_mm; mad-catalog/tests/projects.rs holds it to that one option).
// SERVO-stall runs there; the other scenarios that move the carriage would
// meet the stop, so it skips them.
const HARD_STOP = 'mad-hard-stop-cosim.toml';
const STOPPED_WHY =
  'moves the carriage, which meets a hard stop on this board (MaD #298): make e2e-motion runs it on mad-cosim.toml';
// The project file the board runs (board-route.sh exports it; relative to
// SIL/, mad-cosim.toml by default).
const PROJECT = (process.env.E2E_PROJECT || 'mad-cosim.toml').split('/').pop();
const RUN_CANNOT = process.env.E2E_PROJECT_CANNOT === 'run';
// The suite is on a project: attached to its Chrome, or listing for
// board-route.sh, which names the file (E2E_PROJECT) before any board is up.
const ON_PROJECT = BOARD || Boolean(process.env.E2E_PROJECT);
// What the real machine on the bench cannot do (E2E_ROUTE=hil), each with
// why. Skipped there, saying so; E2E_HIL_CANNOT=run runs them anyway. The
// special boards' scenarios (ONLY_ON: FW-ISS, FW1's board leg,
// COMPAT-reflash) are not the bench's either: the bench is the firmware
// board, and `onThisBoard` skips them as the board route does.
const HIL_CANNOT = new Map([
  ['SERVO-stall', 'drives the carriage into a hard stop; the bench motor has none'],
  ['BUNDLE-live', 'needs the built bundle served as the app (APP_DIST)'],
  ['D3+SR-slack', 'needs a specimen in the grips: with none, force never rises with extension'],
  ['M9-past-slack', 'needs a specimen in the grips: with none, force never rises with extension'],
]);
/** Why `id` cannot run on this board, or '' when it can. */
const cannot = (id) => {
  if (HIL) return process.env.E2E_HIL_CANNOT === 'run' ? '' : HIL_CANNOT.get(id) || '';
  if (!ON_PROJECT || RUN_CANNOT) return '';
  if (PROJECT === HARD_STOP) return id !== 'SERVO-stall' && MOVES.has(id) ? STOPPED_WHY : '';
  return PROJECT_CANNOT.get(id) || '';
};

/**
 * The hard stop of the machine on the board the suite runs, in millimetres:
 * the `hard_stop_mm` option of the project file board-route.sh names
 * (E2E_PROJECT, relative to SIL/), or null when no file is named or its
 * machine has none. The line is TOML's `key = value`, with or without
 * a trailing comment; a value that is not a finite number fails here.
 */
function hardStopMm() {
  if (!process.env.E2E_PROJECT) return null;
  const file = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'SIL', process.env.E2E_PROJECT);
  const line = readFileSync(file, 'utf8').match(/^[ \t]*hard_stop_mm[ \t]*=[ \t]*([^\s#]+)[ \t]*(?:#.*)?$/m);
  if (!line) return null;
  const mm = Number(line[1]);
  if (!Number.isFinite(mm)) {
    throw new Error(`${process.env.E2E_PROJECT}: hard_stop_mm = ${line[1]} is not millimetres`);
  }
  return mm;
}

// The app is the built bundle (board-route.sh with APP_DIST sets this), not
// the dev server. BUNDLE-live runs only then; every other scenario runs on
// either.
const APP_IS_BUNDLE = process.env.E2E_APP === 'bundle';

// Budget for a whole TEST PROGRAM: upload, execute every move, complete, and
// come to rest, or pull the recorded data back off the device. The longest
// profile here is 40 mm at 2 mm/s, 20 s of motion. Board time, as above.
const RUN_WAIT_MS = 120_000;

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const fieldInput = (scope, label) =>
  scope.locator('label.field', { hasText: label }).locator('input');

// Seed a saved sample profile + a single-set motion profile into the OPFS data
// folder so the Test Runner's dropdowns are populated. `motion.moves` is the
// list of move objects for the one set.
async function seedProfiles(page, { sample, motion }) {
  await page.evaluate(async ({ sample, motion }) => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('mad-e2e', { create: true });
    const write = async (sub, name, obj) => {
      const d = await dir.getDirectoryHandle(sub, { create: true });
      const fh = await d.getFileHandle(name, { create: true });
      const w = await fh.createWritable();
      await w.write(JSON.stringify(obj));
      await w.close();
    };
    await write('sampleProfiles', `${sample.serial}.json`, {
      id: `s-${sample.serial}`, name: sample.serial, createdAt: new Date().toISOString(), profile: sample,
    });
    const sets = motion.sets || [{ name: 'Set', executions: motion.executions ?? 1, moves: motion.moves }];
    await write('motionProfiles', `${motion.name}.json`, {
      id: `m-${motion.name}`, name: motion.name, description: '', createdAt: new Date().toISOString(),
      profile: { name: motion.name, description: '', sets },
    });
  }, { sample, motion });
}

/** The scenario now running: names the CSV a scenario's run is kept as. */
let runningId = '';

/**
 * Keep the run's CSV with the scenario's artifacts (e2e/artifacts/<id>.csv),
 * so a failed motion check can be read back after the browser is gone.
 */
function keepCsv(text) {
  if (!text || !runningId) return;
  const dir = join(dirname(fileURLToPath(import.meta.url)), 'artifacts');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${runningId.replace(/[^a-z0-9_-]/gi, '_')}.csv`), text);
}

// Read the single downloaded run CSV from OPFS as parallel time(us)/position(um) arrays.
async function readDownloadedCsvSeries(page) {
  keepCsv(await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const tr = await (await root.getDirectoryHandle('mad-e2e')).getDirectoryHandle('testRuns');
    let text = null;
    for await (const [n, h] of tr.entries()) {
      if (h.kind === 'file' && n.endsWith('.csv')) text = await (await h.getFile()).text();
    }
    return text;
  }).catch(() => null));
  return page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('mad-e2e');
    const tr = await dir.getDirectoryHandle('testRuns');
    let text = null;
    for await (const [n, h] of tr.entries()) {
      if (h.kind === 'file' && n.endsWith('.csv')) text = await (await h.getFile()).text();
    }
    if (!text) return null;
    const lines = text.trim().split('\n');
    const hdr = lines[0].split(',');
    const ti = hdr.indexOf('time_us');
    const pi = hdr.indexOf('position_nm');
    const si = hdr.indexOf('setpoint_nm');
    const time = [], pos = [], setpoint = [];
    for (const l of lines.slice(1)) {
      const c = l.split(',');
      const t = Number(c[ti]), p = Number(c[pi]);
      const sp = si >= 0 ? Number(c[si]) : NaN;
      // The CSV is in NANOMETRES; `pos` stays in micrometres so every existing
      // µm-based threshold and `/1000` to mm keeps working — but FRACTIONAL,
      // so the sub-micron detail the column now carries is not thrown away
      // here. Rounding to integer µm at this boundary would undo the whole
      // point of widening the record.
      if (Number.isFinite(t) && Number.isFinite(p)) {
        time.push(t);
        pos.push(p / 1000);
        setpoint.push(Number.isFinite(sp) ? sp / 1000 : NaN);
      }
    }
    // A header-only CSV is a failed recording, and it must LOOK like one.
    // Returning {time: [], pos: []} here let every truthiness guard pass and
    // pushed the failure into whichever assertion happened to trip first on
    // empty arrays — or, worse, into none: Math.max(...[]) is -Infinity, and
    // G-limit's "stayed under the limit" check is satisfied by -Infinity, so
    // it reported PASS on CI while the device was returning zero bytes.
    if (pos.length === 0) return null;
    return { time, pos, setpoint };
  });
}

/** SIL plant: 2048-line encoder × 4× quadrature. Position_um in the CSV is this encoder.
 *  On HIL the machine's own profile says (`hilPreflight` reads it). */
let SIL_ENCODER_STEPS_PER_MM = 4 * 2048;

/** The servo's In-Position Window in micrometres, as the machine works it out
 *  from its profile (whole encoder counts, at least two): the firmware's
 *  default 1 um is 8 counts (0.977 um) on the SIL and 2 counts (0.83 um) on a
 *  2400/mm bench. On HIL the machine's own profile says (`hilPreflight`). */
let IN_POSITION_WINDOW_UM = inPosition({ 'Encoder (step/mm)': SIL_ENCODER_STEPS_PER_MM }).windowUm;

function assertFollowsSineUm(series, { amplitudeMm, frequencyHz, cycles, centreMm }, label) {
  // From once the commanded wave has left the peak it set off from, for all
  // but its last half cycle (sineFollowWindow).
  const { tMinS, tMaxS } = sineFollowWindow(series.time, series.setpoint, { cycles, frequencyHz, amplitudeMm });
  const peakVelMmS = 2 * Math.PI * frequencyHz * amplitudeMm;
  assertFollowsSineWindowUm(series, {
    amplitudeMm,
    frequencyHz,
    centreMm,
    tMinS,
    tMaxS,
    label,
    followBoundUm: Math.max(CONTRACT_UM, 15 * peakVelMmS),
  });
}

/* What the recorded data must show for EVERY move type.
 *
 * Three claims, and they are deliberately different in kind:
 *
 * 1. RESOLUTION. The chain carries nanometres. A position column that only
 *    ever lands on multiples of 1000 nm is a micrometre column wearing a
 *    nanometre label -- which is exactly what it was until the record was
 *    widened, and the failure is silent.
 *
 * 2. THE SETPOINT IS THE TRAJECTORY. It must MOVE during the move. Until
 *    recently a linear move recorded its destination, so the column was a flat
 *    line through the middle of its own ramp and `position - setpoint` was
 *    remaining distance rather than tracking error.
 *
 * 3. SETTLED ACCURACY. Once the machine is at rest on a commanded position,
 *    the two agree to 1 um (the servo parks inside its In-Position Window,
 *    8 counts on the SIL).
 *
 * Shape-follow while moving lives in assertFollowsLinearUm / assertFollowsSineUm:
 * after a fitted delay the commanded profile matches the request to 1 um.
 * Encoder-while-moving is not the same claim — the SIL plant is a first-order
 * lag, so a sine's amplitude droops and accel corners leave a residual a delay
 * cannot absorb. Linear cruise after that lag has settled is checked there.
 */
function assertRecordedMotion(series, { label, expectMotion = true, settledTolUm = CONTRACT_UM }) {
  assert(series && series.pos.length > 40, `${label}: enough samples (${series?.pos.length})`);
  const n = Math.min(series.pos.length, series.setpoint.length);
  assert(n > 40, `${label}: the setpoint column is populated (${n} rows)`);

  // 1. Resolution: the column must carry detail finer than a micrometre.
  let subMicron = 0;
  for (let i = 0; i < n; i++) {
    const nm = Math.round(series.pos[i] * 1000);
    if (nm % 1000 !== 0) subMicron += 1;
  }
  assert(
    subMicron > n / 20,
    `${label}: the position column carries sub-micron detail (only ${subMicron} of ${n} rows ` +
      `were not whole micrometres — a micrometre-quantised column would give 0)`,
  );

  // 2. The setpoint is the trajectory, not the destination.
  //
  // Counted as DISTINCT VALUES, not as a span. A destination-only setpoint
  // still jumps from one move to the next, so it spans the whole programme and
  // a range check passes it happily — while taking only a handful of values in
  // the entire run. A trajectory sweeps, so it takes hundreds.
  if (expectMotion) {
    const distinct = new Set();
    for (let i = 0; i < n; i++) {
      if (Number.isFinite(series.setpoint[i])) distinct.add(Math.round(series.setpoint[i]));
    }
    assert(
      distinct.size > 50,
      `${label}: the recorded setpoint traces the move — it took ${distinct.size} distinct ` +
        `values over ${n} rows; a destination-only setpoint takes about one per move`,
    );
  }

  // 3. Settled: the last samples, where the machine is at rest.
  let rest = n - 1;
  let restCount = 0;
  while (rest > 1 && restCount < 20) {
    if (Math.abs(series.pos[rest] - series.pos[rest - 1]) > 0.5) break;
    rest -= 1;
    restCount += 1;
  }
  if (restCount >= 5 && Number.isFinite(series.setpoint[rest])) {
    const settled = Math.abs(series.pos[rest] - series.setpoint[rest]);
    assert(
      settled <= settledTolUm,
      `${label}: at rest the machine sits on its commanded position ` +
        `(off by ${settled.toFixed(2)} um, tol ${settledTolUm})`,
    );
  }
}

// What the History panel and the data folder say about the newest run, for
// a completion wait that ran out: a row stuck on "running" over a stored
// "completed" is the page's view going stale, a stored "running" is the
// completion never being written, and no row at all is the list itself
// lost. Read straight from the DOM and the folder, so a missing row cannot
// stall the description. Diagnostics must never fail a run.
async function describeNewestRun(page) {
  try {
    const seen = await page.evaluate(async (dirName) => {
      const panel = [...document.querySelectorAll('.panel')].find((p) => /History/.test(p.textContent ?? ''));
      const history = (panel?.innerText ?? '(no History panel)').replace(/\s+/g, ' ').trim().slice(0, 300);
      let folder;
      try {
        const root = await navigator.storage.getDirectory();
        const runs = await (await root.getDirectoryHandle(dirName)).getDirectoryHandle('testRuns');
        const read = async (name) => {
          try {
            return await (await (await runs.getFileHandle(name)).getFile()).text();
          } catch (e) {
            return `(${e.name})`;
          }
        };
        const status = (text) => {
          try {
            const v = JSON.parse(text);
            return JSON.stringify(Array.isArray(v) ? v.map((r) => [r.testName, r.status]) : [v.testName, v.status]);
          } catch {
            return text.slice(0, 80);
          }
        };
        const names = [];
        for await (const [n] of runs.entries()) names.push(n);
        const newest = names.filter((n) => /^\d+\.json$/.test(n)).sort().pop();
        folder = `holds [${names.join(', ')}], index ${status(await read('index.json'))}, ` +
          `newest run ${newest ? status(await read(newest)) : '(none)'}`;
      } catch (e) {
        folder = `could not be read (${e?.name ?? e})`;
      }
      return { route: location.hash, rows: document.querySelectorAll('tbody tr').length, history, folder };
    }, OPFS_DIR);
    return `at ${seen.route} the History panel has ${seen.rows} row(s) and reads "${seen.history}"; ` +
      `the data folder ${seen.folder}`;
  } catch (err) {
    return `(could not describe the newest run: ${err?.message ?? err})`;
  }
}

// Run the currently-selected profiles and wait for the run to auto-complete + download.
// Returns the run row locator. Assumes profiles are seeded + selected by the caller.
async function runAndDownload(page, { completeTimeout = RUN_WAIT_MS } = {}) {
  const runner = page.locator('.panel', { hasText: 'New Test' });
  await startRun(page);
  await runner.getByText(/started/i).waitFor({ timeout: DEVICE_WAIT_MS });
  // A run the firmware abandons never finishes, so waiting for that burns the
  // whole budget and then reports "timeout" instead of the reason. The
  // firmware does say why, as a warning notification the app surfaces as a
  // toast — race the runner's "finished" against it and fail immediately with
  // the board's own words.
  const abortToast = page.locator('.toast').getByText(/Test aborted/i).first();
  const completed = runner.getByText(/finished/i).waitFor({ timeout: completeTimeout });
  const abortReason = abortToast.waitFor({ timeout: completeTimeout }).then(
    async () => `the firmware ended the run early: ${((await abortToast.textContent()) ?? '').trim()}`,
    // No abort inside the budget: let the completion wait decide the outcome.
    () => null,
  );
  let early;
  try {
    early = await Promise.race([completed.then(() => null), abortReason]);
  } catch (err) {
    throw new Error(`${err.message}; ${await describeNewestRun(page)}`);
  }
  if (early) throw new Error(early);
  await completed;
  await openHistory(page);
  const row = page.locator('tbody tr').first();
  await row.locator('.badge.completed').waitFor({ timeout: DEVICE_WAIT_MS });
  await press(row.getByRole('button', { name: /Download data/i }));
  await row.locator('.badge.downloaded').waitFor({ timeout: RUN_WAIT_MS });
  return row;
}

// Wait until the gantry has actually stopped on its commanded setpoint.
//
// The suite's fixed `waitForTimeout` settles assumed the emulator simulates at
// real time. It does not, and cannot: in free-running mode `apply_pace` sleeps
// one wall microsecond per virtual microsecond, so the real-time factor is
// bounded ABOVE by 1.0 and every bit of simulation overhead drags it under.
// Measured 0.70 on an idle 8-core Mac and 0.25 on a 4-vCPU CI runner sharing a
// box with Chrome, Vite, the bridge and the emulator. A 2500 ms sleep therefore
// buys ~625 ms of motion there, and a one-second move gets sampled mid-flight —
// which is exactly the M8 10 mm @ 10 mm/s cell landing at ~5.5 of 10 mm while
// the 50 ms and 200 ms cells pass.
//
// Waiting on the machine's own report instead is independent of how fast the
// host simulates, so the same assertion holds on any hardware. `setpointWas`
// makes the wait honest: without it, a poll that lands before the jog command
// registers sees position == setpoint (both at rest) and returns "settled"
// immediately, which is the very bug this replaces.
async function settleMotion(page, opts = {}) {
  // Required, not defaulted. Omitting it is the one way to misuse this helper —
  // phase 1 is skipped, and phase 2 can then return on the very first poll
  // because the machine is momentarily at rest ON its setpoint from the
  // PREVIOUS move, before the new command has registered. The wait silently
  // becomes a no-op and the scenario reads a stale position. Pass `null`
  // explicitly when the move is already known to be in flight.
  if (!Object.prototype.hasOwnProperty.call(opts, 'setpointWas')) {
    throw new Error('settleMotion: pass setpointWas (the setpoint read BEFORE the command), or null');
  }
  const {
    setpointWas,          // setpoint before the command, so we can see it register
    tolMm = 0.12,         // |position - setpoint| that counts as arrived
    stillMm = 0.01,       // per-poll movement that counts as stopped
    stableTicks = 3,      // consecutive arrived+still polls required
    pollMs = 120,
    timeoutMs = 45_000, // bounds a hang, never paces a healthy move
  } = opts;
  const num = async (label) =>
    parseFloat(await page.locator('.readout', { hasText: label }).locator('.value').first().innerText());

  // Every budget here is the page's time: the board's, on the board route.
  const clock = await pageClock(page);
  // Phase 1 — let the command land. Advisory: some moves legitimately leave the
  // setpoint unchanged, so a timeout here just falls through to phase 2.
  if (setpointWas !== null) {
    const cmdBudget = Math.min(timeoutMs, 10_000);
    while ((await clock.elapsed()) < cmdBudget) {
      const set = await num('Machine Target');
      if (Number.isFinite(set) && Math.abs(set - setpointWas) > tolMm) break;
      await waitPageTime(page, pollMs);
    }
  }

  // Phase 2 — converge onto the setpoint and hold there.
  let stable = 0;
  let last = NaN;
  let pos = NaN;
  let set = NaN;
  while ((await clock.elapsed()) < timeoutMs) {
    pos = await num('Machine Position');
    set = await num('Machine Target');
    const arrived = Number.isFinite(pos) && Number.isFinite(set) && Math.abs(pos - set) <= tolMm;
    const still = Number.isFinite(last) && Math.abs(pos - last) <= stillMm;
    if (arrived && still) {
      if (++stable >= stableTicks) return pos;
    } else {
      stable = 0;
    }
    last = pos;
    await waitPageTime(page, pollMs);
  }
  throw new Error(
    `motion never settled within ${timeoutMs}ms (position ${pos}, setpoint ${set}) — ` +
    'the gantry is still moving or never reached its target',
  );
}

// Make sure no test is still running before driving the manual controls.
//
// The suite is serial and shares ONE long-lived emulator, so a scenario can
// inherit a test that an earlier one left running — and the app deliberately
// gates the manual jog controls while a test runs (the contract TM-manual-gate
// asserts). The jog inputs are then disabled, and `locator.fill` sits there
// until its 30 s timeout with a message about the input, which says nothing
// about the real cause.
//
// Whether that bites is pure timing: at real time the predecessor's run has
// finished by the time the next scenario connects; at the ~0.25x the emulator
// actually manages on a CI runner it has not. Waiting on the machine's state
// makes the scenario independent of both the host speed and what ran before.
//
// Call after navigating to /control and before enabling motion — stopping a run
// disables motion, which the callers' own "Enable motion" step then restores.
async function ensureTestIdle(page, { graceMs = 25_000, timeoutMs = 50_000 } = {}) {
  const idle = page.getByText('Test: idle');
  const clock = await pageClock(page);
  // A run that is genuinely finishing should be allowed to finish on its own.
  // The longest move any scenario commands is 40 mm at 2 mm/s, 20 s of the
  // board's time, and the grace is counted on the page's clock (the board's),
  // so it covers that however slowly the host runs the board.
  try {
    await idle.waitFor({ timeout: Math.min(graceMs, timeoutMs) });
    return;
  } catch {
    /* still running — stop it below */
  }
  // Disabling motion ends the run; TC6-disable-stops covers that contract.
  const disable = page.getByRole('button', { name: 'Disable motion' });
  if (await disable.count()) {
    await press(disable);
  }
  // Outside the `if` on purpose. An earlier revision only waited when the
  // button happened to be present, so when it was not this returned having done
  // nothing at all — the caller then drove gated controls and failed 30 s later
  // with a locator timeout naming an input, which says nothing about the cause.
  // Either the machine reaches idle or this throws saying so.
  await idle.waitFor({ timeout: Math.max(20_000, timeoutMs - (await clock.elapsed())) });
}

// Bring the Live screen to a KNOWN, idle, motion-enabled machine before any
// manual control is touched.
//
// Every step waits on device truth, and the order is the point:
//
//   1. State is KNOWN. The Motion badge renders '—' until the first state
//      frame arrives — unknown is no longer rendered as "disabled"/"idle" —
//      so this step cannot be satisfied by the app's ignorance. It used to
//      be: ensureTestIdle synchronised on the placeholder "Test: idle" of a
//      null state, D2 then jogged a machine that was still executing a 40 mm
//      move a predecessor left behind, and a 4 mm jog "landed" 37.231 mm away.
//   2. No test is running (ensureTestIdle stops one if a predecessor leaked
//      it, and throws if the machine will not go idle).
//   3. Motion is enabled.
//   4. The gantry is AT REST — a test going idle does not by itself mean the
//      axis has finished moving. Rest means still, not "on setpoint": a parked
//      machine can legitimately hold position away from a stale setpoint.
// Wait until the axis is simply NOT MOVING. Deliberately not |pos - setpoint|:
// at rest after boot or homing the machine can legitimately sit away from the
// last commanded setpoint (observed parked at 8.1 mm against a stale setpoint),
// and demanding arrival where no move was commanded turned a precondition into
// a 90 s timeout, nine scenarios over. Arrival-on-setpoint is settleMotion's
// job, and only meaningful directly after a commanded move.
async function awaitRest(page, { stillMm = 0.02, stableTicks = 4, pollMs = 250, timeoutMs = DEVICE_WAIT_MS } = {}) {
  const pos = async () =>
    parseFloat(await page.locator('.readout', { hasText: 'Machine Position' }).locator('.value').first().innerText());
  const clock = await pageClock(page);
  let last = NaN;
  let stable = 0;
  while ((await clock.elapsed()) < timeoutMs) {
    const p = await pos();
    if (Number.isFinite(p) && Number.isFinite(last) && Math.abs(p - last) <= stillMm) {
      if (++stable >= stableTicks) return p;
    } else {
      stable = 0;
    }
    last = p;
    await waitPageTime(page, pollMs);
  }
  throw new Error(`the axis never came to rest within ${timeoutMs}ms (last position ${last})`);
}

async function readoutNum(page, label) {
  return parseFloat(
    await page.locator('.readout', { hasText: label }).locator('.value').first().innerText(),
  );
}

async function awaitReadoutNear(page, label, target, { eps = 1, timeoutMs = DEVICE_WAIT_MS } = {}) {
  const clock = await pageClock(page);
  let last = NaN;
  while ((await clock.elapsed()) < timeoutMs) {
    last = await readoutNum(page, label);
    if (Number.isFinite(last) && Math.abs(last - target) <= eps) return last;
    await waitPageTime(page, 120);
  }
  throw new Error(`${label} never reached ${target}±${eps} (last ${last})`);
}

/**
 * Reconnect after `dropLink()`.
 *
 * Board route: the cable is still out, so put it back first. The port returns
 * as a new SerialPort and `connect` fires, and the app reconnects by itself
 * to the port with the USB ids it remembers; the Reconnect press below is the
 * user's fallback when it has not within a moment.
 *
 * Bridge: the port never left, so the press reconnects; retry it until
 * `.dot.connected` lands rather than sleeping a guessed 1.2 s.
 */
async function clickReconnect(page, { timeoutMs = DEVICE_WAIT_MS } = {}) {
  const btn = page.getByTestId('reconnect');
  await btn.waitFor({ timeout: timeoutMs });
  const clock = await pageClock(page);
  if (BOARD) {
    await restoreLink(page);
    try {
      await page.locator('.dot.connected').waitFor({ timeout: 2000 });
      return;
    } catch {
      /* not by itself: press Reconnect below */
    }
  }
  while ((await clock.elapsed()) < timeoutMs) {
    if (await page.locator('.dot.connected').count()) return;
    try {
      await press(btn, { timeout: 2000 });
    } catch {
      /* button not ready, or a previous press already started the session */
    }
    try {
      await page.locator('.dot.connected').waitFor({ timeout: 2000 });
      return;
    } catch {
      /* the port is still held — retry */
    }
  }
  throw new Error('reconnect never restored .dot.connected');
}

async function prepareManualControl(page) {
  await page.goto(`${APP_URL}#/control`);
  await page.getByRole('button', { name: /Home/ }).waitFor({ timeout: DEVICE_WAIT_MS });
  await page.getByText(/Motion: (enabled|disabled)/).waitFor({ timeout: DEVICE_WAIT_MS });
  await ensureTestIdle(page);
  await enableMotion(page);
  await awaitRest(page);
}

// Return the gantry to absolute machine zero and re-zero the gauge length.
// The emulator is long-lived and shared by every scenario (and every suite
// run): without this, machine position — and therefore real sample tension —
// accumulates until moves get restricted. The sample is anchored at the
// gantry's boot position with 15 mm of physical slack above it
// (embsim gantry.rs baseline), so machine 0 is the only safe starting point.
async function zeroLength(page, opts = {}) {
  if (HIL) return hilZeroLength(page, opts);
  await prepareManualControl(page);
  const pos = async () =>
    parseFloat(await page.locator('.readout', { hasText: 'Machine Position' }).locator('.value').first().innerText());
  let p = NaN;
  for (let i = 0; i < 40 && !Number.isFinite(p); i++) {
    p = await pos();
    if (!Number.isFinite(p)) await waitPageTime(page, 250);
  }
  await page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input').fill('20');
  const jog = page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input');
  for (let i = 0; i < 4 && Number.isFinite(p) && Math.abs(p) > 0.5; i++) {
    // Rounded toward zero, so the jog stops short of machine 0 rather than
    // past it: the machine refuses a jog that would end below 0 mm.
    await jog.fill((Math.floor(Math.abs(p) * 100) / 100).toFixed(2));
    const setWas = parseFloat(
      await page.locator('.readout', { hasText: 'Machine Target' }).locator('.value').first().innerText(),
    );
    await press(page.getByRole('button', { name: p > 0 ? '− Jog down' : '+ Jog up' }));
    await settleMotion(page, { setpointWas: Number.isFinite(setWas) ? setWas : null });
    p = await pos();
  }
  if (!Number.isFinite(p) || Math.abs(p) > 0.5) {
    throw new Error(`zeroLength: gantry never reached machine 0 (got ${p})`);
  }
  await press(page.getByRole('button', { name: 'Zero length' }));
  await awaitReadoutNear(page, 'Sample Position', 0, { eps: 1 });
  return p;
}

/** SERVO_STALL transitions the store logged at or after app-log time `t` (Date.now()). */
async function stallsSince(page, t) {
  return (await appLogEntries(page)).filter(
    (e) => e.t >= t && e.cat === 'store' && e.tag === 'machine-state' && e.data?.faulted === 'SERVO_STALL',
  );
}

/** Clear a latched SERVO_STALL the way the app offers it (a disable), then enable motion again. */
async function clearStallAndEnable(page) {
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    await useStore.getState().setMotionEnabled(false);
  });
  await page.getByText('Fault: NONE').waitFor({ timeout: DEVICE_WAIT_MS });
  await enableMotion(page);
}

/**
 * zeroLength on the real bench, whose bare motor intermittently loses steps
 * (SERVO_STALL on ordinary jogs, 2026-11-13): the jog to the parking point
 * runs at 10 mm/s, and a stall on the way is cleared and the jog tried again
 * (up to 4 jogs). The parking point not reached because of stalls is the
 * bench's, not the machine's: it throws a BenchFault (graded BLOCKED by a
 * verdict book). Not reached for any other reason throws a plain Error.
 *
 * `at` is the Machine Position (mm) to park and Zero length at (default 0).
 * Until the first Home the travel is 0 (where the machine powered up) to
 * Position Max, and a move that would end even a count below 0 is refused;
 * a jog aimed exactly at 0 lands within the servo's In-Position Window of it, below it
 * about half the time. So "machine 0" is aimed at +0.1 mm (inside the 0.5 mm
 * the callers have always accepted), and a scenario that moves down from
 * its zero parks higher (`{ at: 5 }`, ...) so it has room below.
 * Returns the Machine Position it zeroed at.
 */
async function hilZeroLength(page, { speed = 10, at = 0 } = {}) {
  const aim = at === 0 ? 0.1 : at;
  const t0 = await page.evaluate(() => Date.now());
  await prepareManualControl(page);
  const stalls = [];
  let p = NaN;
  for (let i = 0; i < 40 && !Number.isFinite(p); i++) {
    p = await readoutNum(page, 'Machine Position');
    if (!Number.isFinite(p)) await waitPageTime(page, 250);
  }
  for (let i = 0; i < 4 && Number.isFinite(p) && Math.abs(p - at) > 0.5; i++) {
    if (Math.abs(p - aim) > 60) throw new Error(`HARNESS: machine position ${p} mm is over 60 mm from ${aim}; not jogging that far`);
    await fieldInput(page, 'Speed (mm/s)').fill(String(speed));
    await fieldInput(page, 'Jog (mm)').fill(Math.abs(p - aim).toFixed(2));
    const setWas = await readoutNum(page, 'Machine Target');
    const t = await page.evaluate(() => Date.now());
    await press(page.getByRole('button', { name: p > aim ? '− Jog down' : '+ Jog up' }));
    try {
      await settleMotion(page, { setpointWas: Number.isFinite(setWas) && stalls.length === 0 ? setWas : null });
    } catch (err) {
      if (!(await stallsSince(page, t)).length) throw err;
    }
    p = await readoutNum(page, 'Machine Position');
    if ((await stallsSince(page, t)).length) {
      stalls.push(`SERVO_STALL at ${p.toFixed(3)} mm`);
      console.log(`    (zeroLength: a bench stall on the jog to ${aim} mm at ${p.toFixed(3)} mm; cleared, jogging again)`);
      await clearStallAndEnable(page);
    }
  }
  if (!Number.isFinite(p) || Math.abs(p - at) > 0.5) {
    const refused = (await appLogEntries(page)).filter((e) => e.t >= t0 && /Move refused/.test(`${e.msg ?? ''} ${JSON.stringify(e.data ?? '')}`)).at(-1);
    const why =
      `zeroLength: gantry never reached machine ${at} (got ${p})` +
      (refused ? `; the machine said ${JSON.stringify(refused.msg ?? refused.data)}` : '');
    if (stalls.length) {
      throw new BenchFault(
        `${why}: the bench motor latched SERVO_STALL on ${stalls.length} jog(s) at ${speed} mm/s (${stalls.join('; ')}); ` +
          'a person must check the drive and motor (current, supply, coupling), then rerun',
      );
    }
    throw new Error(why);
  }
  await press(page.getByRole('button', { name: 'Zero length' }));
  await awaitReadoutNear(page, 'Sample Position', 0, { eps: 1 });
  return p;
}

/**
 * The bench's motor health, once per run (the preflight): two out-and-back
 * jogs from where the axis is, 2 mm at 5 mm/s and 10 mm at Velocity Max
 * (capped at 30 mm/s), each watched sample by sample in the page for the
 * following error (|Machine Commanded - Machine Position|) and a SERVO_STALL.
 * Returns `{ degraded, note, legs, stalled, maxFollowingErrorMm }`;
 * degraded = a stall, a leg that ended over 0.05 mm off its target, or a
 * following error over 0.3 mm. Motion is off again afterwards.
 */
async function benchMotion(page) {
  const vmax = Math.min(30, Number(HIL_MACHINE.config?.['Velocity Max (mm/s)']) || 30);
  const legs = [];
  await prepareManualControl(page);
  try {
    for (const [mm, speed] of [
      [2, 5],
      [10, vmax],
    ]) {
      for (const dir of [1, -1]) {
        const target = (await readoutNum(page, 'Machine Position')) + dir * mm;
        await fieldInput(page, 'Speed (mm/s)').fill(String(speed));
        await fieldInput(page, 'Jog (mm)').fill(String(mm));
        const setWas = await readoutNum(page, 'Machine Target');
        const t = await page.evaluate(() => Date.now());
        await page.evaluate(async () => {
          const { useStore } = await import('/src/store/useStore.ts');
          globalThis.__benchFollow = { max: 0, n: 0 };
          globalThis.__benchFollowOff?.();
          globalThis.__benchFollowOff = useStore.subscribe((st) => {
            const smp = st.latestSample;
            if (!smp) return;
            const e = Math.abs(smp['Machine Commanded (mm)'] - smp['Machine Position (mm)']);
            if (Number.isFinite(e)) {
              globalThis.__benchFollow.max = Math.max(globalThis.__benchFollow.max, e);
              globalThis.__benchFollow.n += 1;
            }
          });
        });
        await press(page.getByRole('button', { name: dir > 0 ? '+ Jog up' : '− Jog down' }));
        let settleErr = null;
        await settleMotion(page, { setpointWas: Number.isFinite(setWas) ? setWas : null, timeoutMs: 15000 }).catch((e) => {
          settleErr = e.message;
        });
        const follow = await page.evaluate(() => {
          globalThis.__benchFollowOff?.();
          return globalThis.__benchFollow;
        });
        const at = await readoutNum(page, 'Machine Position');
        const stalled = (await stallsSince(page, t)).length > 0;
        legs.push({ mm: dir * mm, speed, endErrMm: Math.abs(at - target), followMm: follow.max, samples: follow.n, stalled, settleErr });
        if (stalled) {
          await clearStallAndEnable(page);
          break;
        }
      }
      if (legs.some((l) => l.stalled)) break;
    }
  } finally {
    await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      await useStore.getState().setMotionEnabled(false);
    }).catch(() => {});
  }
  const stalled = legs.some((l) => l.stalled);
  const maxFollowingErrorMm = Math.max(0, ...legs.map((l) => l.followMm));
  const offTarget = legs.filter((l) => !(l.endErrMm <= 0.05));
  const degraded = stalled || offTarget.length > 0 || maxFollowingErrorMm > 0.3;
  const leg = (l) =>
    `${l.mm > 0 ? '+' : ''}${l.mm} mm @ ${l.speed} mm/s: follow ${l.followMm.toFixed(3)} mm, end ${l.endErrMm.toFixed(3)} mm off` +
    `${l.stalled ? ', SERVO_STALL' : ''}${l.settleErr ? ` (${l.settleErr})` : ''}`;
  const note = `${degraded ? 'DEGRADED' : 'ok'}: ${legs.map(leg).join('; ')}`;
  const bad = legs.find((l) => l.stalled) ?? offTarget[0] ?? legs.find((l) => l.followMm > 0.3);
  const summary = bad
    ? `${bad.stalled ? 'SERVO_STALL' : `following error ${bad.followMm.toFixed(3)} mm`} on a ${bad.mm > 0 ? '+' : ''}${bad.mm} mm jog ` +
      `at ${bad.speed} mm/s, ended ${bad.endErrMm.toFixed(3)} mm off`
    : 'ok';
  return { degraded, note, summary, legs, stalled, maxFollowingErrorMm };
}

/**
 * Answer the Reboot needed prompt with 'Do it later', and keep answering it
 * until it has stayed away for a second: it opens on the Write's ACK and
 * again on the firmware's 'saved to SD card, please reboot' notification,
 * which can land after the first answer. Returns how many times it asked.
 */
async function dismissRebootPrompt(page, { quietMs = 1000, timeoutMs = DEVICE_WAIT_MS } = {}) {
  const later = page.getByTestId('reboot-later');
  const clock = await pageClock(page);
  let asked = 0;
  let quietSince = await clock.elapsed();
  while ((await clock.elapsed()) < timeoutMs) {
    if (await later.count()) {
      asked += 1;
      await press(later);
      await later.waitFor({ state: 'detached', timeout: DEVICE_WAIT_MS });
      quietSince = await clock.elapsed();
    } else if ((await clock.elapsed()) - quietSince >= quietMs) {
      return asked;
    }
    await waitPageTime(page, 100);
  }
  throw new Error('the Reboot needed prompt kept reopening');
}

// Go to Control and pick the (only) seeded sample + motion profile in the runner.
async function selectSeeded(page) {
  // The runner reads the saved profiles when Control mounts. seedProfiles
  // writes them behind the app's back, and a scenario that was already on
  // Control (zeroLength jogs there) would find the lists it read before the
  // seed: empty, so the select below waits out its whole timeout. Leave
  // Control and come back, as an operator does from Profiles.
  const runner = page.locator('.panel', { hasText: 'New Test' });
  await page.goto(`${APP_URL}#/profiles`);
  await runner.waitFor({ state: 'detached', timeout: DEVICE_WAIT_MS });
  await page.goto(`${APP_URL}#/control`);
  for (const nth of [0, 1]) {
    await runner.locator('select').nth(nth).locator('option').nth(1)
      .waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS })
      .catch(() => { throw new Error(`the runner lists no seeded ${nth === 0 ? 'sample' : 'motion'} profile`); });
  }
  await runner.locator('select').nth(0).selectOption({ index: 1 });
  await runner.locator('select').nth(1).selectOption({ index: 1 });
}

// Press Run test, accepting the limit warning when the profiles go beyond the
// machine's or sample's limits (several scenarios do, on purpose). Returns
// `{ dialog, clickedAt }`: the issues 'Run past the limits?' listed (null when
// it did not ask) and the page's wall time (ms, timeOrigin + now) of the click
// that started the run ('Run anyway' when asked, else 'Run test').
async function startRun(page) {
  const wall = () => page.evaluate(() => performance.timeOrigin + performance.now());
  const prevRunName = await storeRunName(page);
  let clickedAt = await wall();
  await press(page.getByTestId('run-test'));
  const anyway = page.getByTestId('run-anyway');
  const asked = await anyway.waitFor({ timeout: 1500 }).then(() => true, () => false);
  let dialog = null;
  if (asked) {
    dialog = await page.locator('.limit-confirm-list li').allInnerTexts();
    clickedAt = await wall();
    await press(anyway);
  }
  return { dialog, clickedAt, prevRunName };
}

/**
 * The name of the run the app follows (useStore run.testName), or null. Null
 * too on a page served from anywhere but the dev server (the built bundle):
 * only the dev server serves the store's module.
 */
async function storeRunName(page) {
  if (new URL(page.url()).origin !== new URL(APP_URL).origin) return null;
  return page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    return useStore.getState().run?.testName ?? null;
  });
}

/**
 * The name of the run a Run press started, from the app's store, never from
 * the runner's text: Run test first reserves a name the SD card does not hold
 * (one probe per number), and until it follows the new run the runner still
 * shows the previous run's 'Test <old> finished.'. `prevRunName` is the
 * store's run before the press (startRun returns it). Resolves
 * `{ name, phase, reason }` once the store follows a different run, or
 * `{ name: null, message }` when the runner says why no run was started
 * (a message shown with Run test enabled again and no new run followed).
 */
async function awaitRunName(page, prevRunName, { timeoutMs = 60_000 } = {}) {
  const clock = await pageClock(page);
  while ((await clock.elapsed()) < timeoutMs) {
    const st = await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      const run = useStore.getState().run;
      const runBtn = document.querySelector('[data-testid="run-test"]');
      const row = runBtn?.parentElement;
      const texts = row ? [...row.querySelectorAll('span.muted:not([data-testid="run-status"])')].map((e) => e.textContent ?? '') : [];
      return {
        name: run?.testName ?? null,
        phase: run?.phase ?? null,
        reason: run?.reason ?? null,
        idle: runBtn ? !runBtn.disabled && /^Run test$/.test(runBtn.textContent ?? '') : false,
        texts,
      };
    });
    if (st.name !== null && st.name !== prevRunName) return { name: st.name, phase: st.phase, reason: st.reason };
    if ((await clock.elapsed()) > 1000 && st.idle) {
      const message = st.texts.join(' ').trim();
      if (message) return { name: null, message };
    }
    await waitPageTime(page, 100);
  }
  throw new Error(`no new run was followed within ${timeoutMs} ms of Run (the previous run was ${prevRunName})`);
}

// Wait on Control until the runner reports the run finished. The store marks
// the run record completed wherever the app is; this only waits for the end.
async function awaitRunFinished(page, { timeout = RUN_WAIT_MS } = {}) {
  await page.locator('.panel', { hasText: 'New Test' }).getByText(/finished/i).waitFor({ timeout });
}

// Open the run history on Test runs.
async function openHistory(page) {
  await page.goto(`${APP_URL}#/runs`);
  await page.locator('tbody tr').first().waitFor({ timeout: DEVICE_WAIT_MS });
}

// Read the single downloaded run CSV from OPFS and summarise its position column.
async function readDownloadedCsvStats(page) {
  return page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('mad-e2e');
    const tr = await dir.getDirectoryHandle('testRuns');
    let text = null;
    for await (const [n, h] of tr.entries()) {
      if (h.kind === 'file' && n.endsWith('.csv')) text = await (await h.getFile()).text();
    }
    if (!text) return null;
    const lines = text.trim().split('\n');
    // The column is NANOMETRES; report micrometres (fractional) so every
    // downstream /1000-to-mm and µm threshold keeps working unchanged.
    const pi = lines[0].split(',').indexOf('position_nm');
    const pos = lines
      .slice(1)
      .map((l) => Number(l.split(',')[pi]) / 1000)
      .filter(Number.isFinite);
    if (pos.length === 0) return null; // header-only CSV = failed recording — see readDownloadedCsvSeries
    return {
      header: lines[0], rows: pos.length,
      maxUm: Math.max(...pos), minUm: Math.min(...pos), firstUm: pos[0], lastUm: pos[pos.length - 1],
    };
  });
}

/**
 * The data-folder gate (src/ui/DataFolderGate.tsx), every branch other than
 * the happy path every other scenario takes. Board-free: a host Chrome with
 * the OPFS picker installed but NOT auto-answering, and in-page stubs for the
 * picker's failures and the browser's permission prompt.
 *
 *  1. picker cancelled (AbortError): no error shown, the gate stays up;
 *  2. picker throws anything else: its message is shown, the gate stays up;
 *  3. picker answers: the app renders;
 *  4. a new page in the same profile finds the remembered folder un-granted:
 *     the gate offers "Allow access to <folder>"; refused shows "Access to
 *     <folder> was not granted." and keeps the gate; granted renders the app.
 */
async function walkDataFolderGate() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    // One context for both pages: the remembered folder lives in its IndexedDB.
    const context = await browser.newContext();
    const errors = [];
    await context.addInitScript(installOpfsDataDir, { dirName: OPFS_DIR, answerGate: false });

    const gate = (page) => page.getByTestId('data-folder-gate');
    const appShell = (page) => page.locator('nav.nav');
    const choose = (page) => gate(page).getByTestId('choose-data-folder');
    const gateError = (page) => gate(page).getByTestId('data-folder-error');
    // The gate disables its buttons while an attempt is in flight; enabled
    // again means the attempt has settled and its outcome is on screen.
    const settled = async (button) => {
      await button.waitFor({ timeout: DEVICE_WAIT_MS });
      for (let i = 0; i < 100 && (await button.isDisabled()); i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await new Promise((r) => setTimeout(r, 50));
      }
      assert(await button.isEnabled(), 'the gate never finished its attempt');
    };

    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(APP_URL_HOST);
    await choose(page).waitFor({ timeout: DEVICE_WAIT_MS });

    // Swap the picker for one that fails the given way, keeping the real one.
    const pickerFails = (name, message) =>
      page.evaluate(([n, m]) => {
        window.__opfsPicker ??= window.showDirectoryPicker;
        window.showDirectoryPicker = async () => {
          throw new DOMException(m, n);
        };
      }, [name, message]);

    // 1. Cancelled picker: a change of mind, not a failure.
    await pickerFails('AbortError', 'The user aborted a request.');
    await press(choose(page));
    await settled(choose(page));
    assert((await gateError(page).count()) === 0, 'a cancelled folder picker showed an error');
    assert((await appShell(page).count()) === 0, 'the app rendered without a data folder');

    // 2. Any other picker failure is shown as is.
    const MESSAGE = 'The folder is on a drive that is not connected.';
    await pickerFails('NotFoundError', MESSAGE);
    await press(choose(page));
    await settled(choose(page));
    const shown = (await gateError(page).textContent())?.trim();
    assert(shown === MESSAGE, `picker failure showed ${JSON.stringify(shown)}, expected its message`);
    assert((await appShell(page).count()) === 0, 'the app rendered after the picker failed');

    // 3. The picker answers: the gate lifts and the app renders.
    await page.evaluate(() => {
      window.showDirectoryPicker = window.__opfsPicker;
    });
    await press(choose(page));
    await appShell(page).waitFor({ timeout: DEVICE_WAIT_MS });
    assert((await gate(page).count()) === 0, 'the gate stayed up after a folder was chosen');
    await page.close();

    // 4. Re-permission. A second page in the same profile restores the
    // remembered folder, but the browser reports access as needing a prompt
    // again (as it does after a restart). The prompt's answer is
    // window.__permissionAnswer, refused until the scenario says otherwise.
    const again = await context.newPage();
    again.on('pageerror', (e) => errors.push(e.message));
    await again.addInitScript(() => {
      window.__permissionAnswer = 'denied';
      window.__permissionRequests = 0;
      FileSystemHandle.prototype.queryPermission = async () => 'prompt';
      FileSystemHandle.prototype.requestPermission = async () => {
        window.__permissionRequests += 1;
        return window.__permissionAnswer;
      };
    });
    await again.goto(APP_URL_HOST);
    const grant = gate(again).getByTestId('grant-data-folder');
    await grant.waitFor({ timeout: DEVICE_WAIT_MS });
    const label = (await grant.textContent())?.trim();
    assert(label === `Allow access to “${OPFS_DIR}”`, `re-permission button read ${JSON.stringify(label)}`);
    assert((await appShell(again).count()) === 0, 'the app rendered before access was re-granted');

    await press(grant);
    await settled(grant);
    const refused = (await gateError(again).textContent())?.trim();
    assert(
      refused === `Access to “${OPFS_DIR}” was not granted.`,
      `refused permission showed ${JSON.stringify(refused)}`,
    );
    assert((await appShell(again).count()) === 0, 'the app rendered after access was refused');

    await again.evaluate(() => {
      window.__permissionAnswer = 'granted';
    });
    await press(grant);
    await appShell(again).waitFor({ timeout: DEVICE_WAIT_MS });
    assert((await gate(again).count()) === 0, 'the gate stayed up after access was granted');
    const asked = await again.evaluate(() => window.__permissionRequests);
    assert(asked === 2, `expected one permission prompt per press (2), saw ${asked}`);

    assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
  } finally {
    await browser.close();
  }
}

/** Board time the flash of a firmware image is given: the upload, the
 *  write the app waits out, a hang's bound only (it never paces a pass). */
const FLASH_WAIT_MS = 300_000;

/**
 * The running board's log (SIL/scripts/board-route.sh exports its path as
 * E2E_BOARD_LOG): the board's console, the firmware's lines on P62 among it,
 * as `P62 "<line>"`. Empty before the board has written any.
 */
function boardLog() {
  const path = process.env.E2E_BOARD_LOG;
  assert(path, 'the board log is SIL/scripts/board-route.sh\'s, which exports E2E_BOARD_LOG');
  try {
    return readFileSync(path, 'latin1');
  } catch {
    return '';
  }
}

/** The debug build's boot line on P62 (src/Main/main.c), naming `version`. */
const bootLine = (version) => `P62 "Starting MaD Board ${version}"`;

/**
 * Wait, in the page's time, until the board's log past `from` (a length of
 * boardLog()) holds the firmware's boot line naming `version`.
 */
async function awaitBootLine(page, version, from, { timeoutMs = DEVICE_WAIT_MS } = {}) {
  const clock = await pageClock(page);
  while ((await clock.elapsed()) < timeoutMs) {
    if (boardLog().slice(from).includes(bootLine(version))) return;
    await waitPageTime(page, 200);
  }
  throw new Error(
    `the board's log (${process.env.E2E_BOARD_LOG}) shows no ${bootLine(version)} within ${timeoutMs} ms ` +
      'of board time after the flash',
  );
}

/**
 * After a flash on the reflash board, with no session held: the app opens
 * nothing. The programming port stays closed, so no DTR pulse resets the
 * chip again, and the session stays down: the firmware's protocol is on the
 * control port J4, which this board's one Chrome port does not reach.
 */
async function assertNoReopen(page, scenario) {
  const before = logged(await appLogEntries(page), 'device', 'port-open').length;
  // Past the reconnect the app would make: RECONNECT_SETTLE_MS (1.5 s) after
  // the write, and a margin.
  await waitPageTime(page, 5_000);
  const after = logged(await appLogEntries(page), 'device', 'port-open').length;
  assert(after === before, `${scenario}: the app opened a port ${after - before} time(s) after the flash`);
  assert(
    (await page.locator('.dot.connected').count()) === 0,
    `${scenario}: the session reconnected after the flash`,
  );
}

/**
 * FW1 on the reflash board (SIL/mad-reflash-cosim.toml, `make e2e-reflash`;
 * MaD #134): the machine's own firmware update, end to end, with nothing
 * faked. The board runs this tree's firmware off the module's flash, its
 * protocol on the control port J4; the board's one Chrome port is the
 * programming port J1, where the Prop Plug sits. The Firmware page, with no
 * session held, resets the chip with its DTR pulse (the node's DTR pin, the
 * Prop Plug's reset stage, J1.3, the chip's RESN), finds the ROM in its
 * serial window, loads the flash stub and E2E_REFLASH_IMAGE through it, and
 * waits out the write; it then opens nothing, having held no control port.
 * E2E_REFLASH_VERSION is that image's stamp, which the firmware the board
 * booted does not print, so its boot line on J1 after the flash is the image
 * the flash wrote, running.
 */
async function flashTheBoard() {
  const path = process.env.E2E_REFLASH_IMAGE;
  const version = process.env.E2E_REFLASH_VERSION;
  assert(
    path && version,
    'FW1 on the board flashes E2E_REFLASH_IMAGE, stamped E2E_REFLASH_VERSION; make e2e-reflash sets both',
  );
  const image = readFileSync(path);
  const { browser, page, errors } = await newSilPage();
  try {
    page.on('dialog', (d) => d.accept());
    // The scenario starts as the board does, so first the firmware it boots
    // off flash (the debug build) comes up and says so.
    const boot = await pageClock(page);
    while (!boardLog().includes('P62 "Starting MaD Board ') && (await boot.elapsed()) < DEVICE_WAIT_MS) {
      await waitPageTime(page, 200);
    }
    assert(
      boardLog().includes('P62 "Starting MaD Board '),
      `the board has not printed its boot line within ${DEVICE_WAIT_MS} ms of board time: the firmware it booted is not up`,
    );
    assert(
      !boardLog().includes(bootLine(version)),
      `the board already printed ${bootLine(version)} before the flash: the check would prove nothing`,
    );

    await page.goto(`${APP_URL}#/firmware`);
    await page.getByTestId('flash-target').filter({ hasText: /USB 0403:6015/ })
      .waitFor({ timeout: DEVICE_WAIT_MS });
    await page.getByTestId('firmware-file').setInputFiles({
      name: 'program',
      mimeType: 'application/octet-stream',
      buffer: image,
    });
    const clock = await pageClock(page);
    const hostStart = Date.now();
    const logFrom = boardLog().length;
    await press(page.getByTestId('flash-firmware'));
    await page.getByTestId('flash-status').filter({ hasText: /Sent .* bytes to the board's flash loader/ })
      .waitFor({ timeout: FLASH_WAIT_MS });
    const flashedMs = await clock.elapsed();
    console.log(
      `  FW1: wrote ${image.length} bytes to the board's flash in ${(flashedMs / 1000).toFixed(3)} s ` +
        `of board time, ${((Date.now() - hostStart) / 1000).toFixed(1)} s of host time`,
    );

    await assertNoReopen(page, 'FW1');
    await awaitBootLine(page, version, logFrom);
    console.log(
      `  FW1: the board printed ${bootLine(version)} ${((await clock.elapsed()) / 1000).toFixed(3)} s of ` +
        'board time after the flash began',
    );
    assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
  } finally {
    await browser.close();
  }
}

// ── Firmware compatibility (the device-info handshake) ──

/**
 * The protocol this app speaks and the fixed size of each reply it reads,
 * from the generated codec the dev server serves: the fake board answers in
 * exactly these sizes, and the scenarios expect this number.
 */
function protocolFacts() {
  const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'protocol', 'generated', 'protoemb.ts');
  const text = readFileSync(file, 'utf8');
  const num = (name) => {
    const m = text.match(new RegExp(`^export const ${name} = (\\d+);$`, 'm'));
    if (!m) throw new Error(`${name} not found in ${file}: run npm run generate:proto`);
    return Number(m[1]);
  };
  return {
    protocol: num('PROTOCOL_VERSION'),
    sizes: {
      sample: num('SAMPLE_WIRE_SIZE'),
      config: num('MACHINECONFIGURATION_WIRE_SIZE'),
      profile: num('SAMPLEPROFILE_WIRE_SIZE'),
      version: num('FIRMWAREVERSION_WIRE_SIZE'),
    },
  };
}

/** The app's session log so far: main thread and worker, merged. */
async function appLogEntries(page) {
  return (await readAppLog(page))?.entries ?? [];
}

/** Log entries with category `cat` and tag `tag` (and a message starting `msg`). */
const logged = (entries, cat, tag, msg) =>
  entries.filter((e) => e.cat === cat && e.tag === tag && (msg === undefined || String(e.msg ?? '').startsWith(msg)));

/** Wait until the app has logged `cat`/`tag`, in the page's time. */
async function awaitLogged(page, cat, tag, { timeoutMs = DEVICE_WAIT_MS, msg } = {}) {
  const clock = await pageClock(page);
  while ((await clock.elapsed()) < timeoutMs) {
    const hits = logged(await appLogEntries(page), cat, tag, msg);
    if (hits.length) return hits;
    await waitPageTime(page, 200);
  }
  throw new Error(`the app never logged ${cat}/${tag}${msg ? ` ${msg}` : ''} within ${timeoutMs} ms`);
}

/** The banner that says the firmware cannot be driven (or an update is recommended). */
const compatBanner = (page) => page.getByTestId('firmware-compat');

/**
 * A host Chrome on the in-page fake board (installFakeBootRom with firmware):
 * no emulator. Confirm dialogs (the flash prompt) are accepted.
 */
async function fakeBoardPage(board) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  await page.addInitScript(installFakeBootRom, { ...board, sizes: protocolFacts().sizes });
  await page.addInitScript(installOpfsDataDir, OPFS_DIR);
  return { browser, page, errors };
}

/** Connect the app to the fake board through the Connect screen. */
async function connectFakeBoard(page) {
  await page.goto(`${APP_URL_HOST}#/connect`);
  await press(page.getByTestId('connect-device'));
  await page.locator('.dot.connected').waitFor({ timeout: DEVICE_WAIT_MS });
}

/** What the fake board received: WRITE frames as [command, first data byte]. */
async function fakeBoardWrites(page) {
  return page.evaluate(() => window.__bootRom.writes.map((w) => [w.cmd, w.data[0] ?? null]));
}

/**
 * One release in the firmware manifest the Firmware screen reads
 * (firmware/manifest.json): firmware `version` for protocol `proto`, whose
 * image is `image`.
 */
function manifestEntry(version, proto, image) {
  return {
    tag: `firmware-v${version}`,
    version,
    assetName: `MaD-Firmware-${version}.bin`,
    size: image.length,
    sha256: createHash('sha256').update(image).digest('hex'),
    path: `firmware/MaD-Firmware-${version}.bin`,
    publishedAt: '2026-11-01T00:00:00Z',
    htmlUrl: 'https://example.invalid/release',
    protocolVersion: proto,
  };
}

/**
 * The app served the way a hosted release is: a second dev server whose base
 * is the release's folder, /MaD/app/v<version>/, so the app finds the release
 * list (/MaD/app/versions.json) beside it. It keeps its own dependency cache,
 * so the main dev server's is never rewritten under it. Close it when done.
 */
async function releaseAppServer(version) {
  const { createServer } = await import('vite');
  const server = await createServer({
    root: join(dirname(fileURLToPath(import.meta.url)), '..'),
    base: `/MaD/app/v${version}/`,
    cacheDir: 'node_modules/.vite-e2e-release',
    server: { host: '127.0.0.1', port: 0 },
    logLevel: 'warn',
    clearScreen: false,
  });
  await server.listen();
  const url = server.resolvedUrls?.local[0];
  if (!url) {
    await server.close();
    throw new Error('the release dev server reported no address');
  }
  return { url, close: () => server.close() };
}

// Write command id the fake board records (Protocol/MaDProtocol.yaml).
const WRITE_MOTION_ENABLE = 1;

/**
 * Press every control that moves the gantry on the Live screen (Enable
 * motion, a jog, Home) on firmware the app cannot drive: each is refused,
 * with a toast saying why.
 */
async function pressRefusedLiveControls(page, base = APP_URL) {
  await page.goto(`${base}#/control`);
  await page.getByText(/Motion: (enabled|disabled)/).waitFor({ timeout: DEVICE_WAIT_MS });
  const enable = page.getByRole('button', { name: 'Enable motion' });
  await enable.waitFor({ timeout: DEVICE_WAIT_MS });
  await press(enable);
  await page.locator('.toast').getByText(/too old|newer than this version|did not say which protocol/).first()
    .waitFor({ timeout: DEVICE_WAIT_MS });
  // Motion stays off, so Control locks Jog and Home before the store is asked.
  for (const name of ['+ Jog up', 'Home']) {
    assert(await page.getByRole('button', { name }).isDisabled(), `${name} is not locked while motion is off`);
  }
  const entries = await appLogEntries(page);
  assert(logged(entries, 'store', 'motion-enable-refused').length > 0, 'the app did not refuse (motion-enable-refused not logged)');
  assert(
    (await page.getByText('Motion: enabled').count()) === 0,
    'motion was enabled on firmware the app cannot drive',
  );
}

// ── Scenarios (extend toward TEST_PLAN.md §4) ──
const scenarios = [
  {
    id: 'A1',
    name: 'Startup gates: capability gate blocks non-Chromium contexts; data-folder gate branches',
    async run() {
      // Remove the required APIs so the gate triggers, then load the app.
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      try {
        const page = await browser.newPage();
        await page.addInitScript(() => {
          try {
            delete Navigator.prototype.serial;
          } catch {
            /* ignore */
          }
          try {
            delete Window.prototype.showDirectoryPicker;
          } catch {
            /* ignore */
          }
        });
        await page.goto(APP_URL_HOST);
        await page.getByRole('heading', { name: /Unsupported browser/i }).waitFor({ timeout: DEVICE_WAIT_MS });
      } finally {
        await browser.close();
      }
      // The data-folder gate sits directly inside the capability gate
      // (App.tsx): the two are the app's startup gates, so A1 walks both.
      await walkDataFolderGate();
    },
  },
  {
    id: 'B1+C1',
    name: 'Connect to SIL and live readouts update',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await page.goto(`${APP_URL}#/control`);
        await awaitResponding(page);
        const forceText = (await page.locator('.readout', { hasText: 'Machine Force' }).locator('.value').textContent())?.trim() || '';
        assert(/^-?\d/.test(forceText), `live readout never populated (got ${forceText})`);
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },
  {
    id: 'F7',
    name: 'Create: G-code preview generates G122',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await page.goto(`${APP_URL}#/create`);
        await press(page.getByRole('button', { name: '+ Add set' }));
        await press(page.getByRole('button', { name: 'Preview G-code' }));
        const code = await page.locator('.code-block').first().textContent();
        assert((code || '').includes('G122'), 'preview missing G122');
        assert((code || '').includes('; Test Profile:'), 'preview missing header');
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },
  {
    id: 'F1+F2',
    name: 'Choose OPFS folder and persist a sample profile',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await chooseDataFolder(page);
        // Sample profiles are created on the Samples page (Create is motion-only).
        await page.goto(`${APP_URL}#/profiles`);
        await fieldInput(page, 'Max force (N)').fill('500');
        await fieldInput(page, 'Sample name').fill('E2E-Sample');
        await press(page.getByRole('button', { name: 'Save sample profile' }));
        await page.getByText(/Saved "E2E-Sample" at/).waitFor({ timeout: DEVICE_WAIT_MS });
        await page
          .locator('.panel', { hasText: 'Saved sample profiles' })
          .getByText('E2E-Sample')
          .first()
          .waitFor({ timeout: DEVICE_WAIT_MS });
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },
  {
    id: 'B2+B3+B4',
    name: 'Connect: baud selector, granted-ports list, responding indicator',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await page.goto(`${APP_URL}#/connect`);
        // B2: baud selector present and selectable, and a rate other than the
        // board's says what the hardware contract is.
        const baud = page.locator('label.field', { hasText: 'Baud rate' }).locator('select');
        await baud.selectOption('115200');
        await page.getByText(/Hardware contract is 2,000,000 baud/).waitFor({ timeout: DEVICE_WAIT_MS });
        // Back to the board's rate: its line runs at 2,000,000 baud, and a port
        // opened at another rate hears nothing it can decode (the board
        // route's port sheds it, as a real adapter garbles it).
        await baud.selectOption('2000000');
        // B3: the granted device is listed with a Connect button.
        await page.getByTestId('connect-granted').first().waitFor({ timeout: DEVICE_WAIT_MS });
        // Connect via the granted port at the chosen baud.
        await press(boardGrantedPort(page));
        await page.locator('.dot.connected').waitFor({ timeout: DEVICE_WAIT_MS });
        // B4: responding indicator turns to "Responding" once samples flow.
        await awaitResponding(page);
        // K1: the firmware version appears in the status bar once read.
        await page.locator('.statusbar').getByText(/fw /).waitFor({ timeout: DEVICE_WAIT_MS });
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },
  {
    id: 'C3+C4',
    name: 'Live combined chart (toggle + canvas) and live stress–strain render',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await page.goto(`${APP_URL}#/control`);
        const combined = page.locator('[data-testid="live-combined-chart"]');
        await combined.locator('canvas').first().waitFor({ timeout: DEVICE_WAIT_MS });
        // Coordinate toggle: switch to Sample and back; chart must survive.
        await press(combined.getByRole('button', { name: 'Sample' }));
        await waitPageTime(page, 300);
        await combined.locator('canvas').first().waitFor({ timeout: DEVICE_WAIT_MS });
        await press(combined.getByRole('button', { name: 'Machine' }));
        await page
          .locator('[data-testid="live-stress-strain"] canvas')
          .first()
          .waitFor({ timeout: DEVICE_WAIT_MS });
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },
  {
    id: 'I1-I4',
    name: 'Run viewer renders info + force/position/expected + stress–strain',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        // Choose the OPFS folder (sets DataStore.root), then seed a downloaded run.
        await chooseDataFolder(page);
        const csvRows = ['time_us,force_mN,position_nm,setpoint_nm'];
        for (let i = 0; i <= 50; i++) {
          const t = i * 100000; // 0.1 s steps (µs)
          const force = i * 8000; // 0..400 N (mN)
          const pos = 10000000 + i * 40000; // 10..12 mm (nm)
          csvRows.push(`${t},${force},${pos},${pos}`);
        }
        const run = {
          id: 'view-1',
          testName: 'E2EVIEW',
          sampleProfileId: '',
          motionProfileId: '',
          sampleProfile: {
            maxForce: 500,
            maxVelocity: 0,
            maxDisplacement: 20,
            sampleWidth: 2,
            sampleThickness: 1,
            serial: 's',
          },
          motionProfile: { name: 'M', description: '', sets: [] },
          gcode: ['G90', 'G1 X12 F5', 'G122'],
          gaugeLengthMm: 10,
          startedAt: new Date().toISOString(),
          completedAt: new Date().toISOString(),
          status: 'completed',
          dataFilePath: 'testRuns/E2EVIEW.csv',
        };
        await page.evaluate(
          async ({ run: r, csv }) => {
            const root = await navigator.storage.getDirectory();
            const dir = await root.getDirectoryHandle('mad-e2e', { create: true });
            const runs = await dir.getDirectoryHandle('testRuns', { create: true });
            const write = async (name, content) => {
              const fh = await runs.getFileHandle(name, { create: true });
              const w = await fh.createWritable();
              await w.write(content);
              await w.close();
            };
            await write('E2EVIEW.json', JSON.stringify(r));
            await write('E2EVIEW.csv', csv);
          },
          { run, csv: csvRows.join('\n') },
        );

        await page.goto(`${APP_URL}#/view/E2EVIEW`);
        await page.getByRole('heading', { name: 'E2EVIEW' }).waitFor({ timeout: DEVICE_WAIT_MS });
        for (const id of ['chart-force', 'chart-position', 'chart-stress-strain']) {
          // eslint-disable-next-line no-await-in-loop
          await page.locator(`[data-testid="${id}"] canvas`).first().waitFor({ timeout: DEVICE_WAIT_MS });
        }
        const canvases = await page.locator('canvas').count();
        assert(canvases >= 3, `expected >=3 chart canvases, got ${canvases}`);
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },
  {
    id: 'H1+H3+H4+H5',
    name: 'Run history: profile columns, pagination, delete-confirm, export',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await chooseDataFolder(page);
        await page.evaluate(async () => {
          const root = await navigator.storage.getDirectory();
          const dir = await root.getDirectoryHandle('mad-e2e', { create: true });
          const runs = await dir.getDirectoryHandle('testRuns', { create: true });
          const write = async (name, content) => {
            const fh = await runs.getFileHandle(name, { create: true });
            const w = await fh.createWritable();
            await w.write(content);
            await w.close();
          };
          const mkRun = (testName, status) => ({
            id: testName,
            testName,
            sampleProfileId: '',
            motionProfileId: '',
            sampleProfile: { maxForce: 100, maxVelocity: 0, maxDisplacement: 10, sampleWidth: 2, sampleThickness: 1, serial: `Smp-${testName}` },
            motionProfile: { name: `Mot-${testName}`, description: '', sets: [] },
            gcode: ['G90', 'G1 X1 F1', 'G122'],
            startedAt: new Date().toISOString(),
            status,
          });
          const index = [];
          // one downloaded run (export/view), then 11 completed (pagination).
          const exp = { ...mkRun('E2EEXP', 'completed'), dataFilePath: 'testRuns/E2EEXP.csv' };
          await write('E2EEXP.json', JSON.stringify(exp));
          await write('E2EEXP.csv', 'time_us,force_mN,position_nm,setpoint_nm\n0,0,0,0\n');
          index.push({ id: exp.id, testName: exp.testName, startedAt: exp.startedAt, status: 'completed', downloaded: true, sampleProfileName: exp.sampleProfile.serial, motionProfileName: exp.motionProfile.name });
          for (let i = 1; i <= 11; i++) {
            const name = `RUN${String(i).padStart(2, '0')}`;
            const r = mkRun(name, 'completed');
            await write(`${name}.json`, JSON.stringify(r));
            index.push({ id: r.id, testName: name, startedAt: r.startedAt, status: 'completed', downloaded: false, sampleProfileName: r.sampleProfile.serial, motionProfileName: r.motionProfile.name });
          }
          await write('index.json', JSON.stringify(index));
        });

        await page.goto(`${APP_URL}#/runs`);
        // H1: profile-name columns
        await page.getByText('Smp-RUN01').first().waitFor({ timeout: DEVICE_WAIT_MS });
        await page.getByText('Mot-E2EEXP').first().waitFor({ timeout: DEVICE_WAIT_MS });
        // H3: pagination (12 rows > page size 10)
        await page.getByRole('button', { name: /Load older runs/ }).waitFor({ timeout: DEVICE_WAIT_MS });
        // H5: export triggers a CSV download
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: DEVICE_WAIT_MS }),
          press(page.getByRole('button', { name: 'Export CSV' }).first()),
        ]);
        assert(download.suggestedFilename().includes('_export.csv'), `bad export filename: ${download.suggestedFilename()}`);
        // H4: delete with confirm
        const row = page.locator('tr', { hasText: 'RUN01' });
        await press(row.getByRole('button', { name: 'Delete' }));
        await press(page.getByTestId('confirm-delete'));
        await page.getByText('RUN01').first().waitFor({ state: 'detached', timeout: DEVICE_WAIT_MS });
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },
  {
    id: 'E1',
    name: 'Machine config round-trips (edit → save → reload)',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await page.goto(`${APP_URL}#/settings`); // machine config now lives under Settings
        // Trigger a fresh read (deterministic), then wait for the field.
        // Optional: a short budget, so a screen without the button costs little.
        await press(page.getByRole('button', { name: 'Read from device' }), { timeout: 2000 }).catch(() => {});
        const field = page.locator('label.field', { hasText: 'Jaw Offset (mm)' }).locator('input');
        await field.waitFor({ timeout: DEVICE_WAIT_MS });
        const target = '13'; // jaw offset is integer-scaled on the wire — use a whole number
        // Wait for the form to stop repainting before typing. The Reload click
        // above starts an async device read, and if its response lands AFTER the
        // fill it repaints the form and silently discards the edit — the save
        // then goes out with changedCount 0 and this scenario asserts a
        // round-trip against a value nobody ever wrote. Whether the response
        // wins that race is pure timing, which is why it only shows on a slow
        // host (the emulator manages ~0.25x real time on a CI runner).
        const settledValue = async (loc, { ticks = 3, pollMs = 200, timeoutMs = 20_000 } = {}) => {
          const clock = await pageClock(page);
          let last = null;
          let n = 0;
          while ((await clock.elapsed()) < timeoutMs) {
            const v = await loc.inputValue();
            if (v === last) {
              if (++n >= ticks) return v;
            } else {
              n = 0;
            }
            last = v;
            await waitPageTime(page, pollMs);
          }
          return last;
        };
        const original = await settledValue(field);
        await field.fill(target);
        // And confirm the edit actually stuck — a late repaint would have wiped
        // it, and saving an unchanged form proves nothing.
        for (let i = 0; i < 5 && (await field.inputValue()) !== target; i++) {
          await waitPageTime(page, 200);
          await field.fill(target);
        }
        assert(
          (await field.inputValue()) === target,
          'the jaw offset edit did not stick before saving — the form was repainted mid-edit',
        );
        // Write: 'Written to the machine at <time>.' below the buttons, and
        // the Reboot needed prompt (the machine loads its profile at boot);
        // 'Do it later' keeps the session, whose read-back is the machine's
        // copy in RAM.
        const writeForm = async () => {
          await press(page.getByTestId('save-machine-config'));
          const ok = page.locator('p.save-ok', { hasText: /^Written to the machine at / });
          const refused = page.locator('p.run-error', { hasText: /^Not saved:/ });
          await ok.or(refused).first().waitFor({ timeout: DEVICE_WAIT_MS });
          assert((await refused.count()) === 0, `the machine refused the configuration: ${await refused.first().textContent().catch(() => '')}`);
          await dismissRebootPrompt(page);
        };
        await writeForm();
        await press(page.getByRole('button', { name: 'Read from device' }));
        const val = await settledValue(field);
        assert(Number(val) === Number(target), `jaw offset did not round-trip: got ${val}`);
        // Put the machine's profile back: on the real machine (HIL) it is the
        // bench's own, and it outlives the run.
        if (original !== null && original !== target) {
          await field.fill(original);
          await writeForm();
        }
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },
  {
    id: 'D1',
    name: 'Manual control: enable motion reflects in machine state',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await page.goto(`${APP_URL}#/control`);
        // Confirm the Live controls are present (i.e. connected).
        await page.getByRole('button', { name: /Home/ }).waitFor({ timeout: DEVICE_WAIT_MS });
        // Wait for the state to be KNOWN before touching the toggle. It is not
        // yet the moment to read it: while the state is unknown the button
        // says 'Motion …', and while the machine is faulted (a booting one
        // is, for ~100 ms of board time from its first answer (~130 ms after
        // the debug build's boot line)) it says 'Disable motion'.
        // enableMotion waits past both for 'Enable motion' or motion on.
        await page.getByText(/Motion: (enabled|disabled)/).waitFor({ timeout: DEVICE_WAIT_MS });
        // State poll should report motion enabled (badge text flips).
        await enableMotion(page).catch((err) => {
          throw new Error(`motion did not report enabled: ${err.message}`);
        });
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },
  {
    // The open-loop drive/encoder check under Settings. The emulated machine's
    // drive and encoder are both 8192 steps/mm and wired the same way round,
    // so the report must say the profile matches and show one count per pulse
    // each way -- which needs the firmware sequencer, the protocol pair and
    // the panel all to agree on signs and units.
    id: 'CAL1',
    name: 'Motor calibration: the drive and encoder check passes, then motion calibration tracks and suggests gains',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await prepareManualControl(page);
        // The motion calibration swings half its longest move, a tenth of
        // Position Max (the SIL's is 100 mm), either side of where it starts,
        // and the machine refuses a move that would end below 0 mm: start it
        // 10 mm up, inside the 15 mm of grip slack.
        await page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input').fill('20');
        await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').fill('10');
        const targetWas = parseFloat(
          await page.locator('.readout', { hasText: 'Machine Target' }).locator('.value').first().innerText(),
        );
        await press(page.getByRole('button', { name: '+ Jog up' }));
        await settleMotion(page, { setpointWas: Number.isFinite(targetWas) ? targetWas : null });
        await page.goto(`${APP_URL}#/settings`);
        await page.getByRole('heading', { name: 'Motor calibration' }).waitFor({ timeout: DEVICE_WAIT_MS });
        const check = page.getByRole('button', { name: 'Run check' });
        await check.waitFor({ timeout: DEVICE_WAIT_MS });
        // Enabled once the machine profile has been read and motion is on.
        const clock = await pageClock(page);
        while (await check.isDisabled()) {
          assert((await clock.elapsed()) < DEVICE_WAIT_MS, 'Run check never became available');
          await waitPageTime(page, 200);
        }
        await press(check);
        // Routine 1: the open-loop drive and encoder check.
        const report = page.getByTestId('calibration-result');
        await report.waitFor({ timeout: DEVICE_WAIT_MS * 10 });
        const reportText = await report.innerText();
        assert(/Calibration passed/.test(reportText), `the drive and encoder check did not pass: ${reportText}`);
        // The SIL's drive and encoder are both 8192/mm: counts back match the
        // pulses sent, with the right sign.
        const measured = Number(await page.getByTestId('measured-counts').innerText());
        const expected = Number(await page.getByTestId('expected-counts').innerText());
        assert(expected > 0 && Math.abs(measured / expected - 1) < 0.02, `encoder moved ${measured} counts, expected ~${expected}`);
        // Routine 2 unlocks once the check passed on the saved steps/mm: the
        // closed-loop tracking program from the SIL's saved profile.
        const motion = page.getByRole('button', { name: 'Run motion calibration' });
        const unlock = await pageClock(page);
        while (await motion.isDisabled()) {
          assert((await unlock.elapsed()) < DEVICE_WAIT_MS, `Run motion calibration never unlocked after: ${reportText}`);
          await waitPageTime(page, 200);
        }
        await press(motion);
        const motionReport = page.getByTestId('motion-result');
        await motionReport.waitFor({ timeout: DEVICE_WAIT_MS * 10 });
        // Settle on the finished report, then say what it showed if any part is missing.
        await waitPageTime(page, 500);
        const motionText = await motionReport.innerText();
        assert(
          (await page.getByTestId('suggested-gains').count()) === 1,
          `the tracking run did not complete: ${motionText}`,
        );
        // Tracking on the ideal SIL drive: every move stops within a few µm.
        const tracking = await page.getByTestId('tracking-summary').innerText();
        const stopUm = Number(/Stops within ±([\d.]+) µm/.exec(tracking)?.[1] ?? NaN);
        assert(stopUm < 5, `tracking stopped up to ${stopUm} µm from target: ${tracking}`);
        assert((await page.locator('.badge.error').count()) === 0, 'the calibration reported an error');
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },
  {
    // The Load cell calibration steps under Settings, which only read: the
    // zero read on the emulated load cell reaches the profile being edited,
    // and a weight that never went on is refused by name. Nothing moves.
    id: 'CAL2',
    name: 'Load cell calibration: the zero read reaches the profile, and a weight that never registered is refused',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await page.goto(`${APP_URL}#/settings`);
        await page.getByRole('heading', { name: 'Load cell calibration' }).waitFor({ timeout: DEVICE_WAIT_MS });
        const readZero = page.getByRole('button', { name: 'Read zero' });
        await readZero.waitFor({ timeout: DEVICE_WAIT_MS });
        // Enabled once the machine profile, with its load cell, has been read.
        const clock = await pageClock(page);
        while (await readZero.isDisabled()) {
          assert((await clock.elapsed()) < DEVICE_WAIT_MS, 'Read zero never became available');
          await waitPageTime(page, 200);
        }
        await press(readZero);
        const zero = page.getByTestId('zero-balance');
        await zero.waitFor({ timeout: DEVICE_WAIT_MS * 3 });
        const zeroMvV = Number((await zero.innerText()).replace(' mV/V', ''));
        assert(Number.isFinite(zeroMvV), `the zero read did not give a number: ${await page.getByTestId('zero-result').innerText()}`);
        await press(page.getByRole('button', { name: 'Use this zero' }));
        const zeroField = Number(await page.getByLabel('Load Cell Zero Balance (mV/V)').inputValue());
        assert(Math.abs(zeroField - zeroMvV) < 1e-9, `Load Cell Zero Balance shows ${zeroField}, the zero read was ${zeroMvV}`);

        // Sensitivity: nothing hangs from the emulated load cell, so a 1 kg
        // "weight" moves the reading by nothing and is refused by name.
        await press(page.getByRole('button', { name: '1. Read unloaded' }));
        await page.getByTestId('sensitivity-unloaded').waitFor({ timeout: DEVICE_WAIT_MS * 3 });
        await page.getByLabel('Mass (kg)').fill('1');
        await press(page.getByRole('button', { name: '2. Read with weight' }));
        const result = page.getByTestId('sensitivity-result');
        await result.waitFor({ timeout: DEVICE_WAIT_MS * 3 });
        const resultText = await result.innerText();
        assert(
          /The 1 kg weight moved the reading by under 50 mN/.test(resultText),
          `the weight that never went on was not refused by name: ${resultText}`,
        );
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },
  {
    id: 'F4+F6',
    name: 'Create: build motion profile (dwell), save, import .mp',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await chooseDataFolder(page);
        await page.goto(`${APP_URL}#/create`);
        const motionPanel = page.locator('.panel', { hasText: 'Motion Profile' });
        await fieldInput(motionPanel, 'Name').first().fill('E2E-Motion-Build');
        // change the default move to a dwell of 1500 ms
        await page.locator('.move-row select').first().selectOption('dwell');
        await page.locator('.move-row label.field', { hasText: 'Time (ms)' }).locator('input').fill('1500');
        await press(page.getByRole('button', { name: 'Save motion profile' }));
        await page.getByText(/Saved "E2E-Motion-Build" at/).waitFor({ timeout: DEVICE_WAIT_MS });
        // The list refreshes from the data folder after the save is reported:
        // a storage read, which completes in a later slice of the page's time.
        // Wait for it rather than reading the list the instant the notice shows.
        await motionPanel.locator('select').last().locator('option', { hasText: 'E2E-Motion-Build' })
          .waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS })
          .catch(() => {});
        const opts = await motionPanel.locator('select').last().locator('option').allTextContents();
        assert(opts.some((o) => o.includes('E2E-Motion-Build')), 'saved motion profile not listed');
        // preview reflects the dwell + trailing G122
        await press(page.getByRole('button', { name: 'Preview G-code' }));
        const code = await page.locator('.code-block').first().textContent();
        assert((code || '').includes('G4 P1500'), 'preview missing dwell');
        assert((code || '').includes('G122'), 'preview missing G122');
        // Close the preview if it has a close button (optional; a short budget).
        await press(page.getByRole('button', { name: '✕' }).first(), { timeout: 2000 }).catch(() => {});
        // F6: import a .mp file populates the editor
        const mp = JSON.stringify({ name: 'Imported-MP', description: 'imp', sets: [] });
        await page.locator('input[accept*=".mp"]').setInputFiles({
          name: 'x.mp',
          mimeType: 'application/json',
          buffer: Buffer.from(mp),
        });
        const nameField = fieldInput(motionPanel, 'Name').first();
        const importClock = await pageClock(page);
        let nameVal = '';
        while ((await importClock.elapsed()) < DEVICE_WAIT_MS) {
          nameVal = await nameField.inputValue();
          if (nameVal === 'Imported-MP') break;
          await waitPageTime(page, 100);
        }
        assert(nameVal === 'Imported-MP', `import did not populate name: ${nameVal}`);
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },
  {
    // NOTE: SIL does not faithfully simulate the full run lifecycle — it never
    // observably toggles `testRunning` (the simulated dwell completes between
    // 1 s state polls) and FILE_DOWNLOAD returns "not ready" (no SD test-data
    // logging in the emulator). So this asserts run-START (the part SIL supports:
    // sample-profile write + move upload + TEST_RUN ACK). Auto-completion and
    // data download match the desktop and require real hardware.
    id: 'G1',
    name: 'Run start on SIL (profile→firmware, G-code upload, TEST_RUN)',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await chooseDataFolder(page);
        // Seed a sample + motion profile (a 2 s dwell so the run is observable).
        await page.evaluate(async () => {
          const root = await navigator.storage.getDirectory();
          const dir = await root.getDirectoryHandle('mad-e2e', { create: true });
          const write = async (sub, name, obj) => {
            const d = await dir.getDirectoryHandle(sub, { create: true });
            const fh = await d.getFileHandle(name, { create: true });
            const w = await fh.createWritable();
            await w.write(JSON.stringify(obj));
            await w.close();
          };
          await write('sampleProfiles', 'G-Sample.json', {
            id: 'gs', name: 'G-Sample', createdAt: new Date().toISOString(),
            profile: { maxForce: 500, maxVelocity: 5, maxDisplacement: 20, sampleWidth: 2, sampleThickness: 1, serial: 'G-Sample' },
          });
          await write('motionProfiles', 'G-Motion.json', {
            id: 'gm', name: 'G-Motion', description: 'dwell', createdAt: new Date().toISOString(),
            profile: { name: 'G-Motion', description: 'dwell', sets: [
              { name: 'S', executions: 1, moves: [
                { moveType: 'dwell', moveParameters: { position: 0, velocity: 0, time: 2000 } },
              ] },
            ] },
          });
        });

        await page.goto(`${APP_URL}#/control`);
        const runnerPanel = page.locator('.panel', { hasText: 'New Test' });
        await runnerPanel.locator('select').nth(0).selectOption({ index: 1 });
        await runnerPanel.locator('select').nth(1).selectOption({ index: 1 });
        await startRun(page);

        // The run record is created and the device accepts the test (status running).
        await page.locator('.panel', { hasText: 'New Test' }).getByText(/started/i).waitFor({ timeout: DEVICE_WAIT_MS });
        await page.getByText('Test: running').waitFor({ timeout: DEVICE_WAIT_MS });
        // Leave the machine idle: let the 2 s dwell finish. On the board route
        // the next scenario starts a few milliseconds of the board's time after
        // this one ends, and a run still going makes the firmware refuse the
        // next scenario's TEST_RUN as busy.
        await awaitRunFinished(page);
        await openHistory(page);
        await page.locator('tbody .badge.completed').first().waitFor({ timeout: DEVICE_WAIT_MS });
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },
  {
    id: 'G2+G3+H2+I',
    name: 'Full lifecycle: run → auto-complete → download → CSV matches motion → view',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await chooseDataFolder(page);
        await awaitResponding(page);
        const PEAK_MM = 15;
        await seedProfiles(page, {
          sample: { serial: 'Life-Sample', maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 },
          motion: { name: 'Life-Motion', moves: [
            { moveType: 'linear', moveParameters: { position: PEAK_MM, velocity: 5, time: 0 } },
            { moveType: 'dwell', moveParameters: { position: 0, velocity: 0, time: 300 } },
            { moveType: 'linear', moveParameters: { position: 0, velocity: 10, time: 0 } },
          ] },
        });
        await page.goto(`${APP_URL}#/control`);
        const runner = page.locator('.panel', { hasText: 'New Test' });
        await runner.locator('select').nth(0).selectOption({ index: 1 });
        await runner.locator('select').nth(1).selectOption({ index: 1 });
        await startRun(page);
        await runner.getByText(/started/i).waitFor({ timeout: DEVICE_WAIT_MS });
        await awaitRunFinished(page);
        await openHistory(page);
        const row = page.locator('tbody tr').first();
        // G3: firmware runs the test and testRunning toggles → run auto-marks completed.
        await row.locator('.badge.completed').waitFor({ timeout: RUN_WAIT_MS });
        // H2: pull the data file from the device → CSV.
        await press(row.getByRole('button', { name: /Download data/i }));
        await row.locator('.badge.downloaded').waitFor({ timeout: RUN_WAIT_MS });
        const stats = await readDownloadedCsvStats(page);
        assert(stats, 'the downloaded CSV contains data — empty means the device recorded nothing, or the download returned zero bytes');
        assert(stats.header === 'time_us,force_mN,position_nm,setpoint_nm', `CSV header: ${stats.header}`);
        assert(stats.rows > 50, `enough data rows: ${stats.rows}`);
        // Data matches the motion profile: the position excursion equals the commanded peak.
        const excursionMm = (stats.maxUm - stats.minUm) / 1000;
        assert(Math.abs(excursionMm - PEAK_MM) < 3, `position excursion ~${PEAK_MM}mm (got ${excursionMm.toFixed(1)}mm)`);
        // Relative up-then-down returns near the start.
        assert(Math.abs(stats.lastUm - stats.firstUm) / 1000 < 3, `returns near start (Δ ${((stats.lastUm - stats.firstUm) / 1000).toFixed(1)}mm)`);
        // I: view the downloaded run → charts render.
        await press(row.getByRole('button', { name: 'View' }));
        await page.locator('canvas').first().waitFor({ timeout: DEVICE_WAIT_MS });
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },
  {
    id: 'G-limit',
    name: 'Sample maxDisplacement limit stops the test (firmware enforcement)',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await chooseDataFolder(page);
        await awaitResponding(page);
        // Zero the gauge length so sample displacement starts at 0 — prior scenarios
        // may leave the gantry past the 8 mm limit, which would trip the limit instantly
        // (sub-1 s test → the 1 s testRunning poll misses it → no completion detected).
        await page.goto(`${APP_URL}#/control`);
        await press(page.getByRole('button', { name: 'Zero length' }));
        await awaitReadoutNear(page, 'Sample Position', 0, { eps: 1 });
        const LIMIT_MM = 8;
        // Command a 20mm move but cap the sample at 8mm — the firmware should stop
        // the test when sample displacement exceeds maxDisplacement. Use a slow
        // ramp (4 mm/s → trips at ~2 s) so the 1 s testRunning poll reliably sees it.
        await seedProfiles(page, {
          sample: { serial: 'Limit-Sample', maxForce: 500, maxVelocity: 25, maxDisplacement: LIMIT_MM, sampleWidth: 4, sampleThickness: 1.5 },
          motion: { name: 'Over-Motion', moves: [
            { moveType: 'linear', moveParameters: { position: 20, velocity: 4, time: 0 } },
          ] },
        });
        // Seeded while on Control: selectSeeded remounts the runner to list them.
        await selectSeeded(page);
        const runner = page.locator('.panel', { hasText: 'New Test' });
        await startRun(page);
        await runner.getByText(/started/i).waitFor({ timeout: DEVICE_WAIT_MS });
        await awaitRunFinished(page);
        await openHistory(page);
        const row = page.locator('tbody tr').first();
        await row.locator('.badge.completed').waitFor({ timeout: RUN_WAIT_MS });
        await press(row.getByRole('button', { name: /Download data/i }));
        await row.locator('.badge.downloaded').waitFor({ timeout: RUN_WAIT_MS });
        const stats = await readDownloadedCsvStats(page);
        assert(stats, 'the downloaded CSV contains data — empty means the device recorded nothing, or the download returned zero bytes');
        const maxMm = stats.maxUm / 1000;
        assert(maxMm < LIMIT_MM + 3, `position capped near maxDisplacement=${LIMIT_MM}mm, not the commanded 20mm (got ${maxMm.toFixed(1)}mm)`);
        // J1: the firmware's limit-exceeded warning surfaced as a toast.
        const toasts = await page.locator('.toast').count();
        assert(toasts > 0, 'limit-exceeded firmware notification surfaced as a toast');
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },
  {
    id: 'TC1-multiset',
    name: 'Multi-set / multi-execution profile runs every move (path length)',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await chooseDataFolder(page);
        await awaitResponding(page);
        await zeroLength(page);
        // Set A: (+8,-8)×2 = 32mm; Set B: (+5,-5)×1 = 10mm → 42mm total commanded path.
        await seedProfiles(page, {
          sample: { serial: 'MS-Sample', maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 },
          motion: { name: 'MultiSet', sets: [
            { name: 'A', executions: 2, moves: [
              { moveType: 'linear', moveParameters: { position: 8, velocity: 10, time: 0 } },
              { moveType: 'linear', moveParameters: { position: 0, velocity: 10, time: 0 } },
            ] },
            { name: 'B', executions: 1, moves: [
              { moveType: 'linear', moveParameters: { position: 5, velocity: 10, time: 0 } },
              { moveType: 'linear', moveParameters: { position: 0, velocity: 10, time: 0 } },
            ] },
          ] },
        });
        await selectSeeded(page);
        await runAndDownload(page);
        const s = await readDownloadedCsvSeries(page);
        assert(s && s.pos.length > 50, `enough data (${s?.pos.length} rows)`);
        const pathMm = resampledPathMm(s.time, s.pos);
        assert(pathMm > 35 && pathMm < 50, `total path ~42mm (2 sets + executions); got ${pathMm.toFixed(1)}mm`);
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  },
  // M13 — MANUAL moves, checked in the LIVE stream.
  //
  // A jog and a home go through MSG_WRITE_MANUAL_MOVE, so they never enter a
  // recorded test and no downloaded CSV can carry them. The live sample stream
  // is the only source, and it is ungated in firmware (ProtoEmb_onRead_sample
  // has no test-running check), so it runs whenever the device is connected.
  //
  // Read through `globalThis.__madLive`, not the DOM: the on-screen readout is
  // `value.toFixed(3)` in millimetres — one micrometre — which would throw away
  // the three digits this whole exercise was about.
  {
    id: 'M13-jog-endpoint',
    name: 'M13 manual jog lands on its commanded position (live stream)',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await page.goto(`${APP_URL}#/control`);
        await page.getByRole('button', { name: /Home/ }).waitFor({ timeout: DEVICE_WAIT_MS });
        await page.getByText(/Motion: (enabled|disabled)/).waitFor({ timeout: DEVICE_WAIT_MS });
        await enableMotion(page);

        const live = () => page.evaluate(() => globalThis.__madLive?.latest() ?? null);
        assert(await live(), 'the live sample ring is exposed (dev build)');

        await page.getByLabel('Jog (mm)').fill('2');
        await page.getByLabel('Speed (mm/s)').fill('5');
        const before = await live();
        await press(page.getByRole('button', { name: '+ Jog up' }));
        // Sample the ring WHILE the carriage moves. One reading at rest proves
        // nothing: a stream quantised to micrometres still lands off a whole
        // micrometre 0 times in 1000, but a single nanometre reading lands on
        // one 1 time in 1000 by luck, so a lone sample cannot tell the two
        // apart. A run of them can.
        const nmDuringMove = await page.evaluate(async (durMs) => {
          const out = [];
          const t0 = performance.now();
          while (performance.now() - t0 < durMs) {
            const s = globalThis.__madLive?.latest();
            if (s && Number.isFinite(s.machinePosition)) {
              out.push(Math.round(s.machinePosition * 1e6));
            }
            await new Promise((r) => setTimeout(r, 10));
          }
          return out;
        }, 700);
        await awaitRest(page);
        const after = await live();

        const movedMm = after.machinePosition - before.machinePosition;
        assert(Math.abs(movedMm - 2) < 0.3, `jogged 2 mm (moved ${movedMm.toFixed(4)} mm)`);

        // The live stream carries SUB-MICRON detail. A DOM scrape would land on
        // a whole micrometre every time; the wire carries nanometres. This is
        // the live twin of the CSV column check in assertRecordedMotion -- the
        // recorded path would fail 17 scenarios if the wire went back to
        // micrometres, and until now the live path would have failed none,
        // though M8, M9, M13, D2 and TC14 all measure accuracy with it.
        const nm = Math.round(after.machinePosition * 1e6);
        // Just "it moved". The real claim is the sub-micron one below; this
        // only guards against asserting resolution on a stream that never
        // advanced. Five was an arbitrary choice made against the cosim, and
        // the bridge delivers fewer distinct positions for the same jog (3 in
        // 70 samples) because its plant and sampling differ -- a number tuned
        // on one configuration should not fail the other.
        const distinct = new Set(nmDuringMove).size;
        assert(
          distinct >= 2,
          `the live ring advanced during the jog (${distinct} distinct positions in ${nmDuringMove.length} samples)`,
        );
        const subMicron = nmDuringMove.filter((v) => v % 1000 !== 0).length;
        assert(
          subMicron > nmDuringMove.length / 20,
          `the live position carries sub-micron detail (only ${subMicron} of ` +
            `${nmDuringMove.length} samples were off a whole micrometre)`,
        );

        // Endpoint accuracy. The servo parks as soon as it is inside its
        // In-Position Window (8 counts = 0.977 um on the SIL) and stops
        // correcting there, so a commanded move lands up to one window out BY
        // CONSTRUCTION.
        // Sub-micron is the RESOLUTION of the reading; 1 um is the accuracy
        // of the stop. The two are separate claims.
        const offUm = Math.abs(after.machinePosition - after.machineSetpoint) * 1000;
        assert(
          offUm <= IN_POSITION_WINDOW_UM * 1.5,
          `parked within the servo's In-Position Window (off by ${offUm.toFixed(2)} um, window ${IN_POSITION_WINDOW_UM.toFixed(2)} um)`,
        );
        console.log(`    [manual] jog: moved ${movedMm.toFixed(4)} mm, parked ${offUm.toFixed(2)} um from setpoint, position ${nm} nm`);

        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  },

  // M12 — every move type a motion PROFILE can author, checked in the data that
  // comes back. Note what is NOT here: G0 rapid and G28 homing go through
  // MSG_WRITE_MANUAL_MOVE (DeviceSession.worker.ts) and can never appear inside
  // a recorded test, so no downloaded CSV can carry them. "Every move type"
  // genuinely splits into profile moves, which are recorded, and manual moves,
  // which are not.
  //
  // Linear cells come from the catalog: each one is delay-aligned to the
  // trapezoid of the request and held to 1 um (arrival + profile follow).
  ...MATRIX.M12_linear_um.map((cell) => ({
    id: cell.id,
    name: `M12 recorded motion — ${cell.label}`,
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await chooseDataFolder(page);
        await awaitResponding(page);
        await zeroLength(page);
        if (cell.setupJogMm) {
          await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input')
            .fill(String(Math.abs(cell.setupJogMm)));
          await page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input').fill('20');
          const setWas = parseFloat(
            await page.locator('.readout', { hasText: 'Machine Target' }).locator('.value').first().innerText(),
          );
          await press(page.getByRole('button', {
            name: cell.setupJogMm > 0 ? '+ Jog up' : '− Jog down',
          }));
          await settleMotion(page, { setpointWas: Number.isFinite(setWas) ? setWas : null });
        }
        const maxDisp = cell.maxDisplacement
          ?? Math.max(40, Math.abs(cell.distanceMm ?? cell.targetMm ?? 0) + Math.abs(cell.setupJogMm ?? 0) + 10);
        // Positions are absolute from zero length; a cell given as a distance
        // moves that far from where its setup jog left the gantry.
        const target = cell.absolute ? cell.targetMm : (cell.setupJogMm ?? 0) + cell.distanceMm;
        const moves = [{ moveType: 'linear',
                         moveParameters: { position: target, velocity: cell.velocityMmS, time: 0 } }];
        await seedProfiles(page, {
          sample: { serial: `Rec-${cell.id}`, maxForce: 500, maxVelocity: 60, maxDisplacement: maxDisp,
                    sampleWidth: 4, sampleThickness: 1.5 },
          motion: { name: cell.id, moves },
        });
        await selectSeeded(page);
        await runAndDownload(page);
        const s = await readDownloadedCsvSeries(page);
        assertRecordedMotion(s, { label: cell.id });
        assertFollowsLinearUm(s, {
          velocityMmS: cell.velocityMmS,
          distanceMm: cell.distanceMm,
          targetMm: cell.absolute ? cell.targetMm : undefined,
          windowUm: IN_POSITION_WINDOW_UM,
          label: cell.id,
        });
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  })),
  ...[
    {
      id: 'M12-dwell',
      label: 'linear then dwell then linear',
      expectMotion: true,
      moves: [
        { moveType: 'linear',
          moveParameters: { position: 5, velocity: 5, time: 0 } },
        { moveType: 'dwell',
          moveParameters: { position: 0, velocity: 0, time: 400 } },
        { moveType: 'linear',
          moveParameters: { position: 9, velocity: 5, time: 0 } },
      ],
    },
    {
      id: 'M12-sigmoid',
      label: 'sigmoid step',
      moves: [{ moveType: 'math',
                moveParameters: { position: 6, velocity: 4, time: 0,
                                  waveform: 'sigmoid', acceleration: 20 } }],
    },
  ].map((mv) => ({
    id: mv.id,
    name: `M12 recorded motion — ${mv.label}`,
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await chooseDataFolder(page);
        await awaitResponding(page);
        await zeroLength(page);
        await seedProfiles(page, {
          sample: { serial: `Rec-${mv.id}`, maxForce: 500, maxVelocity: 60, maxDisplacement: 40,
                    sampleWidth: 4, sampleThickness: 1.5 },
          motion: { name: mv.id, moves: mv.moves },
        });
        await selectSeeded(page);
        await runAndDownload(page);
        const s = await readDownloadedCsvSeries(page);
        assertRecordedMotion(s, { label: mv.id });
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  })),

  // M10 — firmware-native G123 sine waveform matrix (from catalog).
  ...MATRIX.M10_waveform.map((wf) => ({
    id: wf.id,
    name: `M10 waveform G123 — ${wf.shape} (${wf.label})`,
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await chooseDataFolder(page);
        await awaitResponding(page);
        await zeroLength(page);
        await seedProfiles(page, {
          sample: { serial: `Wave-${wf.id}`, maxForce: 500, maxVelocity: 60, maxDisplacement: wf.maxDisp, sampleWidth: 4, sampleThickness: 1.5 },
          // A wave starts at rest where the gantry is, its lower peak for a
          // positive amplitude, one cycle per execution: move to the bottom of
          // the stroke first, so it swings about wf.distance.
          motion: { name: wf.id, sets: [
            { name: 'Start', executions: 1, moves: [
              { moveType: 'linear', moveParameters: { position: wf.distance - wf.amplitude, velocity: 10, time: 0 } },
            ] },
            { name: 'Wave', executions: wf.cycles, moves: [
              { moveType: 'math', moveParameters: { position: 0, velocity: 0, time: 0, waveform: wf.shape, amplitude: wf.amplitude, frequency: wf.frequency } },
            ] },
          ] },
        });
        await selectSeeded(page);
        // A wave the machine's profile cannot deliver is refused, not run
        // smaller (dev_servo_private_solveTraverse): on the bench, whose
        // profile allows 30 mm/s and 200 mm/s^2, that is three of these cells.
        const limits = machineLimits();
        const feasible = limits ? waveformFeasible({ shape: wf.shape, amplitudeMm: wf.amplitude, frequencyHz: wf.frequency }, limits) : { ok: true };
        if (!feasible.ok) {
          // Runner and readouts share Control. Run anyway past the limit
          // check (the sample's 500 N is above the bench's Tensile Force Max).
          const before = await awaitRest(page);
          await startRun(page);
          await page.locator('.toast').getByText(/Test aborted: waveform refused/).first().waitFor({ timeout: DEVICE_WAIT_MS });
          await page.getByText('Test: idle').waitFor({ timeout: DEVICE_WAIT_MS });
          // The program moves to the wave's start first (a plain linear move to
          // its trough, wf.distance - wf.amplitude), and the firmware refuses
          // only the wave itself: the carriage parks there and never swings.
          const after = await awaitRest(page);
          const start = before + (wf.distance - wf.amplitude);
          assert(
            Math.abs(after - start) < 0.05,
            `${wf.id}: a refused wave should leave the carriage on its start ${start} mm (got ${after} mm)`,
          );
          console.log(`    [wave] ${wf.id}: refused as it should be (${feasible.why})`);
          assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
          return;
        }
        await runAndDownload(page);
        const s = await readDownloadedCsvSeries(page);
        // Linear arrival is 1 um; a waveform's closing settle is a profiled
        // return from the peak, and the record's tail is teardown timing.
        assertRecordedMotion(s, { label: wf.id, settledTolUm: 5 });
        if (wf.shape === 'sine') {
          assertSineMatch(s, { amplitudeMm: wf.amplitude, frequencyHz: wf.frequency, cycles: wf.cycles, centreMm: wf.distance }, wf.id);
          assertFollowsSineUm(s, { amplitudeMm: wf.amplitude, frequencyHz: wf.frequency, cycles: wf.cycles, centreMm: wf.distance }, wf.id);
        } else {
          assertWaveformExcursion(s, { amplitudeMm: wf.amplitude, cycles: wf.cycles, frequencyHz: wf.frequency, maxAccelMmS2: limits?.maxAccelMmS2 }, wf.id);
        }
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  })),
  {
    id: 'TC4-dwell',
    name: 'Dwell (G4) holds position — adds to test duration',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await chooseDataFolder(page);
        await awaitResponding(page);
        await zeroLength(page);
        // +10@10 (1s) + dwell 2000ms + -10@10 (1s) ≈ 4s total (vs ~2s with no dwell).
        await seedProfiles(page, {
          sample: { serial: 'Dwell-Sample', maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 },
          motion: { name: 'Dwell', moves: [
            { moveType: 'linear', moveParameters: { position: 10, velocity: 10, time: 0 } },
            { moveType: 'dwell', moveParameters: { position: 0, velocity: 0, time: 2000 } },
            { moveType: 'linear', moveParameters: { position: 0, velocity: 10, time: 0 } },
          ] },
        });
        await selectSeeded(page);
        await runAndDownload(page);
        const s = await readDownloadedCsvSeries(page);
        assert(s && s.pos.length > 30, 'enough data');
        const durS = (s.time[s.time.length - 1] - s.time[0]) / 1e6;
        // ~4s total; without the 2s dwell it would be ~2s.
        assert(durS > 3.2, `2s dwell is present (total duration ${durS.toFixed(1)}s)`);
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  },
  {
    id: 'TC6-disable-stops',
    name: 'Disabling motion mid-test stops the test',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await chooseDataFolder(page);
        await awaitResponding(page);
        await zeroLength(page);
        // A long, slow move so the test is comfortably running when we disable.
        await seedProfiles(page, {
          sample: { serial: 'Stop-Sample', maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 },
          motion: { name: 'Long', moves: [
            { moveType: 'linear', moveParameters: { position: 30, velocity: 3, time: 0 } },
          ] },
        });
        await selectSeeded(page);
        const runner = page.locator('.panel', { hasText: 'New Test' });
        await startRun(page);
        await runner.getByText(/started/i).waitFor({ timeout: DEVICE_WAIT_MS });
        // Observe the firmware actually running, then disable motion.
        await page.goto(`${APP_URL}#/control`);
        await page.getByText('Test: running').waitFor({ timeout: DEVICE_WAIT_MS });
        await press(page.getByRole('button', { name: 'Disable motion' }));
        // The firmware aborts the test (END_MOTION_DISABLED) → Test goes idle.
        await page.getByText('Test: idle').waitFor({ timeout: DEVICE_WAIT_MS });
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  },
  {
    id: 'TC11-velocity',
    name: 'Position follows the commanded velocity (ramp shape matches)',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await chooseDataFolder(page);
        await awaitResponding(page);
        await zeroLength(page);
        const V = 5; // mm/s
        await seedProfiles(page, {
          sample: { serial: 'Vel-Sample', maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 },
          motion: { name: 'Ramp', moves: [
            { moveType: 'linear', moveParameters: { position: 15, velocity: V, time: 0 } },
          ] },
        });
        await selectSeeded(page);
        await runAndDownload(page);
        const s = await readDownloadedCsvSeries(page);
        assert(s && s.pos.length > 30, 'enough data');
        const t0 = motionStartTimeUs(s.time, s.pos);
        assert(t0 != null, 'motion start is visible on the virtual clock');
        const p0 = interpolateAtUs(s.time, s.pos, t0);
        assert(p0 != null, 'position at motion start');
        // At t0+1s and t0+2s the displacement should be ~V*t (within tolerance).
        // Clock from motion start, not the first logged sample: logging begins
        // when testRunning goes true, which is before the axis moves.
        const at = (targetS) => {
          const um = interpolateAtUs(s.time, s.pos, t0 + targetS * 1e6);
          assert(um != null, `series covers t0+${targetS}s`);
          return (um - p0) / 1000;
        };
        assert(Math.abs(at(1) - V * 1) < 2, `pos@1s ~${V}mm (got ${at(1).toFixed(1)})`);
        assert(Math.abs(at(2) - V * 2) < 2, `pos@2s ~${V * 2}mm (got ${at(2).toFixed(1)})`);
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  },
  {
    id: 'VT-linear',
    name: 'CSV time_us is virtual time: at t0+100_000 µs encoder matches V·Δt',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await chooseDataFolder(page);
        await awaitResponding(page);
        await zeroLength(page);
        const V = 10; // mm/s
        // ≥2 s so the 1 Hz testRunning poll cannot miss completion (see G-limit).
        const DIST_MM = 20;
        await seedProfiles(page, {
          sample: { serial: 'VT-Sample', maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 },
          motion: { name: 'VT-Ramp', moves: [
            { moveType: 'linear', moveParameters: { position: DIST_MM, velocity: V, time: 0 } },
          ] },
        });
        await selectSeeded(page);
        await runAndDownload(page);
        const s = await readDownloadedCsvSeries(page);
        assert(s && s.time.length > 30, `enough samples (${s?.time.length})`);
        const t0 = motionStartTimeUs(s.time, s.pos);
        assert(t0 != null, 'motion start is visible on the virtual clock');
        const p0 = interpolateAtUs(s.time, s.pos, t0);
        assert(p0 != null, 'position at motion start');

        const atRelUs = (dtUs) => {
          const um = interpolateAtUs(s.time, s.pos, t0 + dtUs);
          assert(um != null, `series covers t0+${dtUs} µs (span ${s.time[0]}..${s.time[s.time.length - 1]})`);
          return (um - p0) / 1000;
        };

        // Firmware sample.time is HAL_time_getUs() = SIL virtual_us.
        const pos100 = atRelUs(100_000);
        const expect100 = V * 0.1;
        assert(
          Math.abs(pos100 - expect100) < 0.7,
          `at t0+100_000 µs position ≈ ${expect100}mm (got ${pos100.toFixed(3)}mm)`,
        );
        const enc100 = pos100 * SIL_ENCODER_STEPS_PER_MM;
        const expectEnc = expect100 * SIL_ENCODER_STEPS_PER_MM;
        assert(
          Math.abs(enc100 - expectEnc) < 0.7 * SIL_ENCODER_STEPS_PER_MM,
          `at t0+100_000 µs encoder ≈ ${expectEnc.toFixed(0)} steps (got ${enc100.toFixed(0)})`,
        );

        const pos400 = atRelUs(400_000);
        assert(
          Math.abs(pos400 - V * 0.4) < 1.0,
          `at t0+400_000 µs position ≈ ${V * 0.4}mm (got ${pos400.toFixed(3)}mm)`,
        );
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  },
  {
    id: 'TC14-jog',
    name: 'Manual jog moves the gantry the commanded distance',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await prepareManualControl(page);
        const posValue = () => page.locator('.readout', { hasText: 'Machine Position' }).locator('.value').first().innerText();
        const before = parseFloat(await posValue());
        await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').fill('5');
        const setWas = parseFloat(
          await page.locator('.readout', { hasText: 'Machine Target' }).locator('.value').first().innerText(),
        );
        await press(page.getByRole('button', { name: '+ Jog up' }));
        await settleMotion(page, { setpointWas: Number.isFinite(setWas) ? setWas : null });
        const after = parseFloat(await posValue());
        const delta = after - before;
        assert(Math.abs(delta - 5) < 1.5, `jog +5mm moved the gantry ~5mm (Δ ${delta.toFixed(2)}mm)`);
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  },
  // M8 — motion precision jog matrix (parameterized from matrix-catalog.json).
  ...MATRIX.M8_jog.map((cell) => ({
    id: cell.id,
    name: `M8 jog Δ=${cell.mm}mm @ ${cell.speed}mm/s${cell.roundTrip ? ' (round-trip)' : ''}`,
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await prepareManualControl(page);
        const num = async (label) =>
          parseFloat(await page.locator('.readout', { hasText: label }).locator('.value').first().innerText());
        const start = await num('Machine Position');
        await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').fill(String(cell.mm));
        await page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input').fill(String(cell.speed));
        const setBefore = await num('Machine Target');
        await press(page.getByRole('button', { name: '+ Jog up' }));
        await settleMotion(page, { setpointWas: setBefore });
        const up = await num('Machine Position');
        const upSet = await num('Machine Target');
        assert(Math.abs(up - start - cell.mm) < cell.epsMm, `jog +${cell.mm}mm (Δ ${(up - start).toFixed(3)})`);
        assert(Math.abs(up - upSet) < 0.15, `settled onto setpoint (|Δ| ${Math.abs(up - upSet).toFixed(3)})`);
        if (cell.roundTrip) {
          const setBeforeDown = await num('Machine Target');
          await press(page.getByRole('button', { name: '− Jog down' }));
          await settleMotion(page, { setpointWas: setBeforeDown });
          const end = await num('Machine Position');
          assert(Math.abs(end - start) < cell.epsMm, `round-trip return (Δ ${(end - start).toFixed(3)})`);
        }
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  })),
  {
    id: 'NAV',
    name: 'Connection survives navigating every page',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        for (const route of ['control', 'config', 'profiles', 'create', 'runs', 'about', 'settings', 'connect']) {
          // eslint-disable-next-line no-await-in-loop
          await page.goto(`${APP_URL}#/${route}`);
          // eslint-disable-next-line no-await-in-loop
          await page.locator('.dot.connected').waitFor({ timeout: DEVICE_WAIT_MS });
        }
        await awaitResponding(page);
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  },
  {
    id: 'B5-reconnect',
    name: 'Link loss → Disconnected + toast + Reconnect → session resumes',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await page.goto(`${APP_URL}#/control`);
        await awaitResponding(page);
        // Sever the link (simulates USB unplug / emulator death).
        await dropLink(page);
        await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
        await page.locator('.toast').getByText(/disconnected/i).first().waitFor({ timeout: DEVICE_WAIT_MS });
        await clickReconnect(page);
        await awaitResponding(page);
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  },
  // The app as it ships: the bundle `vite build` makes, served by
  // `vite preview` (board-route.sh with APP_DIST), on the board. The dev
  // server compiles for the newest Chrome and the bundle for the app's
  // browser floor, so a fault the bundler brings in shows only here: one
  // stopped every sample, state and disconnect reaching the screen (#156).
  // Every check below needs the worker's events to reach the page.
  {
    id: 'BUNDLE-live',
    name: 'The built bundle: connect, live samples and state, unplug, replug and reconnect by itself',
    async run() {
      // The replug below is the board's own cable; only the board route has one.
      assert(BOARD, 'BUNDLE-live runs on the board route (SIL/scripts/board-route.sh with APP_DIST)');
      const html = await (await fetch(APP_URL_HOST)).text();
      assert(!html.includes('/@vite/client'), `the app at ${APP_URL_HOST} is the dev server, not a built bundle`);
      const { browser, page, errors } = await newSilPage();
      try {
        // A built bundle keeps its session log to itself unless the user opts
        // in (`mad:log`); opt in, so a failure here carries that log.
        await page.context().addInitScript(() => {
          try {
            localStorage.setItem('mad:log', '*');
          } catch {
            /* no storage: the failure report goes without the app's log */
          }
        });
        await connectToSil(page);
        await page.goto(`${APP_URL}#/control`);
        // Samples, and the opening handshake's firmware version.
        await awaitResponding(page);
        const forceText = (await page.locator('.readout', { hasText: 'Machine Force' }).locator('.value').textContent())?.trim() || '';
        assert(/^-?\d/.test(forceText), `live readout never populated (got ${forceText})`);
        // Machine state: the Test badge reads '—' until a state frame arrives.
        await page.getByText(/^Test: (idle|running)$/).waitFor({ timeout: DEVICE_WAIT_MS });
        // Unplug: the disconnect reaches the screen.
        await dropLink(page);
        await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
        await page.locator('.toast').getByText(/disconnected/i).first().waitFor({ timeout: DEVICE_WAIT_MS });
        // Replug: the app reconnects by itself to the port it remembers, with
        // nobody pressing Reconnect, and samples resume.
        await restoreLink(page);
        try {
          await page.locator('.dot.connected').waitFor({ timeout: DEVICE_WAIT_MS });
        } catch {
          throw new Error(`the app did not reconnect by itself within ${DEVICE_WAIT_MS} ms of board time after the cable came back`);
        }
        await awaitResponding(page);
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  },
  // M11 — link-loss moments (catalog-driven; idle + mid-test).
  {
    id: 'M11-idle-drop',
    name: 'M11 idle link drop → reconnect resumes samples',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await page.goto(`${APP_URL}#/control`);
        await awaitResponding(page);
        await dropLink(page);
        await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
        await clickReconnect(page);
        await awaitResponding(page);
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  },
  {
    id: 'M11-mid-test-drop',
    name: 'M11 mid-test link drop: UI disconnects without crashing; reconnect restores monitor',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await chooseDataFolder(page);
        await awaitResponding(page);
        await zeroLength(page);
        await seedProfiles(page, {
          sample: { serial: 'M11-Drop', maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 },
          motion: { name: 'LongDrop', moves: [
            { moveType: 'linear', moveParameters: { position: 40, velocity: 2, time: 0 } },
          ] },
        });
        await selectSeeded(page);
        await startRun(page);
        await page.locator('.panel', { hasText: 'New Test' }).getByText(/started/i).waitFor({ timeout: DEVICE_WAIT_MS });
        await page.goto(`${APP_URL}#/control`);
        await page.getByText('Test: running').waitFor({ timeout: DEVICE_WAIT_MS });
        // Drop link while test is running — UI must not throw; machine keeps going.
        await dropLink(page);
        await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
        await clickReconnect(page);
        // Eventually idle again (test completes or was aborted by prior state).
        await page.getByText(/Test: (running|idle)/).waitFor({ timeout: RUN_WAIT_MS });
        // Do not hand the next scenario a machine that is still mid-test. This
        // move is 40 mm at 2 mm/s — 20 s of SIMULATED time, which is ~a minute
        // of wall time on a CI runner — and the manual controls stay gated for
        // all of it.
        await ensureTestIdle(page);
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  },
  {
    id: 'D2-settled-jog',
    name: 'Settled jog: position tracks setpoint; round trip returns to start',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await prepareManualControl(page);
        const num = async (label) =>
          parseFloat(await page.locator('.readout', { hasText: label }).locator('.value').first().innerText());
        const startPos = await num('Machine Position');
        await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').fill('4');
        await page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input').fill('20');
        const upSetWas = await num('Machine Target');
        await press(page.getByRole('button', { name: '+ Jog up' }));
        await settleMotion(page, { setpointWas: upSetWas });
        const upPos = await num('Machine Position');
        const upSet = await num('Machine Target');
        assert(Math.abs(upPos - startPos - 4) < 0.2, `jog +4mm landed (Δ ${(upPos - startPos).toFixed(3)}mm)`);
        assert(Math.abs(upPos - upSet) < 0.12, `position settles onto setpoint (|Δ| ${Math.abs(upPos - upSet).toFixed(3)}mm)`);
        const downSetWas = await num('Machine Target');
        await press(page.getByRole('button', { name: '− Jog down' }));
        await settleMotion(page, { setpointWas: downSetWas });
        const endPos = await num('Machine Position');
        const endSet = await num('Machine Target');
        assert(Math.abs(endPos - endSet) < 0.12, `position settles after down-jog (|Δ| ${Math.abs(endPos - endSet).toFixed(3)}mm)`);
        assert(Math.abs(endPos - startPos) < 0.2, `round trip returns to start (Δ ${(endPos - startPos).toFixed(3)}mm)`);
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  },
  {
    id: 'D3+SR-slack',
    name: 'Zero length/force calibrate; slack→tension force model',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        // zeroLength returns the gantry to machine zero (the slack-zone anchor)
        // and zeroes the gauge — both prerequisites for the model assertions.
        const restPos = await zeroLength(page);
        assert(Math.abs(restPos) < 1, `gantry returned to machine zero (got ${restPos})`);
        const num = async (label) =>
          parseFloat(await page.locator('.readout', { hasText: label }).locator('.value').first().innerText());
        const jog = page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input');
        const zeroedPos = await num('Sample Position');
        assert(Math.abs(zeroedPos) < 1, `zero length → sample position ≈ 0 (got ${zeroedPos})`);
        await press(page.getByRole('button', { name: 'Zero force' }));
        await awaitReadoutNear(page, 'Sample Force', 0, { eps: 1 });
        const zeroedForce = await num('Sample Force');
        assert(Math.abs(zeroedForce) < 1, `zero force → sample force ≈ 0 (got ${zeroedForce})`);
        // M9 cells: mid-slack force≈0, past-slack force>min.
        for (const cell of MATRIX.M9_force_slack) {
          await jog.fill(String(cell.jogMm));
          // Return near zero between cells when needed.
          const cellSetWas = await num('Machine Target');
          if (cell.jogMm >= 18) {
            // cumulative: we may already be at ~10 from prior cell — go absolute via extra jog
            await press(page.getByRole('button', { name: '+ Jog up' }));
          } else {
            await press(page.getByRole('button', { name: '+ Jog up' }));
          }
          await settleMotion(page, { setpointWas: cellSetWas });
          const pos = await num('Sample Position');
          const force = await num('Sample Force');
          assert(pos > cell.minPosMm, `${cell.id}: pos > ${cell.minPosMm} (got ${pos})`);
          if (cell.expectForceNearZero) {
            assert(Math.abs(force) < (cell.forceEpsN ?? 0.15), `${cell.id}: force≈0 (got ${force})`);
          } else {
            assert(force > (cell.minForceN ?? 0.1), `${cell.id}: tension force (got ${force})`);
          }
        }
        // Return so later scenarios start near zero.
        await jog.fill('25');
        const returnSetWas = await num('Machine Target');
        await press(page.getByRole('button', { name: '− Jog down' }));
        await settleMotion(page, { setpointWas: returnSetWas });
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  },
  // M9 dedicated cells (also exercised inside D3+SR-slack for the full path).
  ...MATRIX.M9_force_slack.map((cell) => ({
    id: cell.id,
    name: `M9 force model @ +${cell.jogMm}mm sample extension`,
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await zeroLength(page);
        const num = async (label) =>
          parseFloat(await page.locator('.readout', { hasText: label }).locator('.value').first().innerText());
        await press(page.getByRole('button', { name: 'Zero force' }));
        await awaitReadoutNear(page, 'Sample Force', 0, { eps: 1 });
        const jog = page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input');
        // Two jogs of half if past slack so we don't overshoot from boot.
        const half = cell.jogMm / 2;
        await jog.fill(String(half));
        const firstSetWas = await num('Machine Target');
        await press(page.getByRole('button', { name: '+ Jog up' }));
        await settleMotion(page, { setpointWas: firstSetWas });
        const secondSetWas = await num('Machine Target');
        await press(page.getByRole('button', { name: '+ Jog up' }));
        await settleMotion(page, { setpointWas: secondSetWas });
        const pos = await num('Sample Position');
        const force = await num('Sample Force');
        assert(pos > cell.minPosMm * 0.85, `${cell.id}: pos (got ${pos})`);
        if (cell.expectForceNearZero) {
          assert(Math.abs(force) < (cell.forceEpsN ?? 0.15), `${cell.id}: force≈0 (got ${force})`);
        } else {
          assert(force > (cell.minForceN ?? 0.1), `${cell.id}: tension (got ${force})`);
        }
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  })),
  {
    id: 'P1-precision',
    name: 'Fractional setpoint survives wire/decode at sub-mm precision',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await chooseDataFolder(page);
        await awaitResponding(page);
        await zeroLength(page);
        const TARGET_MM = 7.503;
        await seedProfiles(page, {
          sample: { serial: 'Frac-Sample', maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 },
          motion: { name: 'Frac', moves: [
            { moveType: 'linear', moveParameters: { position: TARGET_MM, velocity: 8, time: 0 } },
            { moveType: 'dwell', moveParameters: { position: 0, velocity: 0, time: 300 } },
            { moveType: 'linear', moveParameters: { position: 0, velocity: 8, time: 0 } },
          ] },
        });
        await selectSeeded(page);
        await runAndDownload(page);
        // Inspect the setpoint column: the commanded peak must keep its fraction.
        const sp = await page.evaluate(async () => {
          const root = await navigator.storage.getDirectory();
          const dir = await root.getDirectoryHandle('mad-e2e');
          const tr = await dir.getDirectoryHandle('testRuns');
          let text = null;
          for await (const [n, h] of tr.entries()) {
            if (h.kind === 'file' && n.endsWith('.csv')) text = await (await h.getFile()).text();
          }
          if (!text) return null;
          const lines = text.trim().split('\n');
          const si = lines[0].split(',').indexOf('setpoint_nm');
          const set = lines
            .slice(1)
            .map((l) => Number(l.split(',')[si]) / 1000)
            .filter(Number.isFinite);
          return { maxUm: Math.max(...set), firstUm: set[0] };
        });
        assert(sp, 'downloaded CSV with setpoint column');
        const peakMm = (sp.maxUm - sp.firstUm) / 1000;
        assert(Math.abs(peakMm - TARGET_MM) < 0.05, `setpoint peak ${TARGET_MM}mm at sub-mm precision (got ${peakMm.toFixed(3)}mm)`);
        const fracUm = (((sp.maxUm - sp.firstUm) % 1000) + 1000) % 1000;
        assert(Math.abs(fracUm - 503) < 60, `the 0.503mm fraction survived encode/decode (got ${fracUm}µm)`);
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  },
  {
    id: 'BB-back-to-back',
    name: 'Two consecutive runs both execute and complete',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await chooseDataFolder(page);
        await awaitResponding(page);
        await zeroLength(page);
        await seedProfiles(page, {
          sample: { serial: 'BB-Sample', maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 },
          motion: { name: 'BB', moves: [
            { moveType: 'linear', moveParameters: { position: 6, velocity: 10, time: 0 } },
            { moveType: 'linear', moveParameters: { position: 0, velocity: 10, time: 0 } },
          ] },
        });
        await selectSeeded(page);
        const runner = page.locator('.panel', { hasText: 'New Test' });
        // Run #1.
        await startRun(page);
        await runner.getByText(/started/i).waitFor({ timeout: DEVICE_WAIT_MS });
        await awaitRunFinished(page);
        // Run #2 — same profiles, immediately after (newest run is prepended).
        await startRun(page);
        await runner.getByText(/started/i).waitFor({ timeout: DEVICE_WAIT_MS });
        await awaitRunFinished(page);
        await openHistory(page);
        await page.locator('tbody tr').nth(1).waitFor({ timeout: DEVICE_WAIT_MS });
        const names = await page.locator('tbody tr td:first-child').allTextContents();
        assert(new Set(names.slice(0, 2)).size === 2, `two distinct runs recorded (${names.slice(0, 2).join(', ')})`);
        const completed = await page.locator('tbody .badge.completed').count();
        assert(completed >= 2, `both runs completed (got ${completed})`);
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  },
  {
    // The machine holds the test until the jog is done. The app follows the
    // run all that time, over several state polls, and files it as completed.
    id: 'TM-run-during-jog',
    name: 'Run pressed while a jog moves: the test waits for the jog, runs and completes',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await chooseDataFolder(page);
        await awaitResponding(page);
        await zeroLength(page);
        await seedProfiles(page, {
          sample: { serial: 'RJ-Sample', maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 },
          motion: { name: 'RJ', moves: [
            { moveType: 'linear', moveParameters: { position: 2, velocity: 10, time: 0 } },
          ] },
        });
        await selectSeeded(page);
        await page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input').fill('2');
        await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').fill('10');
        await press(page.getByRole('button', { name: '+ Jog up' }));
        await waitPageTime(page, 500);
        await startRun(page);
        await awaitRunFinished(page);
        await openHistory(page);
        const row = await page.locator('tbody tr').first().innerText();
        assert(/completed/i.test(row), `the run is filed as completed: ${row}`);
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  },
  {
    // Port of SIL testmanagement-lifecycle: mid-flight disable must clear busy
    // so a fresh test can start and complete (isBusy race class, c081e6c8).
    id: 'TM-busy-restart',
    name: 'Mid-flight cancel recycles: fresh test starts and completes after disable-stop',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await chooseDataFolder(page);
        await awaitResponding(page);
        await zeroLength(page);
        await seedProfiles(page, {
          sample: { serial: 'TM-Restart', maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 },
          motion: { name: 'Long-TM', moves: [
            { moveType: 'linear', moveParameters: { position: 30, velocity: 3, time: 0 } },
          ] },
        });
        await selectSeeded(page);
        await startRun(page);
        await page.locator('.panel', { hasText: 'New Test' }).getByText(/started/i).waitFor({ timeout: DEVICE_WAIT_MS });
        await page.goto(`${APP_URL}#/control`);
        await page.getByText('Test: running').waitFor({ timeout: DEVICE_WAIT_MS });
        await press(page.getByRole('button', { name: 'Disable motion' }));
        await page.getByText('Test: idle').waitFor({ timeout: DEVICE_WAIT_MS });
        // Re-enable and start a short second test immediately — stuck busy would block it.
        await press(page.getByRole('button', { name: 'Enable motion' }));
        await page.getByText('Motion: enabled').waitFor({ timeout: DEVICE_WAIT_MS });
        await seedProfiles(page, {
          sample: { serial: 'TM-Restart2', maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 },
          motion: { name: 'Short-TM', moves: [
            { moveType: 'linear', moveParameters: { position: 5, velocity: 10, time: 0 } },
            { moveType: 'linear', moveParameters: { position: 0, velocity: 10, time: 0 } },
          ] },
        });
        await selectSeeded(page);
        await startRun(page);
        await page.locator('.panel', { hasText: 'New Test' }).getByText(/started/i).waitFor({ timeout: DEVICE_WAIT_MS });
        await page.goto(`${APP_URL}#/control`);
        await page.getByText('Test: running').waitFor({ timeout: 20_000 });
        await page.getByText('Test: idle').waitFor({ timeout: RUN_WAIT_MS });
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  },
  {
    // UI + firmware busy gate: jog controls disabled while testRunning; re-enabled when idle.
    id: 'TM-manual-gate',
    name: 'Manual jog controls gated while a test is running and released once idle',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await chooseDataFolder(page);
        await awaitResponding(page);
        await zeroLength(page);
        // Idle baseline: jog enabled.
        await prepareManualControl(page);
        const jogUp = page.getByRole('button', { name: '+ Jog up' });
        assert(await jogUp.isEnabled(), 'jog enabled while idle');
        await seedProfiles(page, {
          sample: { serial: 'TM-Gate', maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 },
          motion: { name: 'Gate-Long', moves: [
            { moveType: 'linear', moveParameters: { position: 25, velocity: 3, time: 0 } },
          ] },
        });
        await selectSeeded(page);
        await startRun(page);
        await page.locator('.panel', { hasText: 'New Test' }).getByText(/started/i).waitFor({ timeout: DEVICE_WAIT_MS });
        await page.goto(`${APP_URL}#/control`);
        await page.getByText('Test: running').waitFor({ timeout: DEVICE_WAIT_MS });
        assert(await jogUp.isDisabled(), 'jog disabled while test running');
        await page.getByText('Test: idle').waitFor({ timeout: RUN_WAIT_MS });
        assert(await jogUp.isEnabled(), 'jog re-enabled once idle');
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  },
  {
    // A latched servo stall is cleared from the Live screen, and the machine
    // moves again afterwards. The board's machine has a hard stop above the
    // carriage's start (SIL/mad-hard-stop-cosim.toml, 3 mm): the drive takes
    // the steps it is sent while the carriage, and the encoder on its side of
    // the drive, stay on the stop, so a jog past the stop trips dev_servo's
    // stall guard and app_control latches FAULT_SERVO_STALL. Only a disable
    // request clears that latch, and while faulted the machine reports motion
    // off: the Live button has to offer the disable, then the enable once the
    // fault is gone.
    //
    // Enabled again with no move commanded, the machine holds where it is.
    // While motion is off, app_motion stops the drive (dev_servo_stop: a
    // velocity command of zero, which drops the jog's target) and dev_servo
    // holds its setpoint on the encoder every tick (read: app_motion.c,
    // app_motion_private_getDesiredState; dev_servo.c, dev_servo_run and
    // dev_servo_private_resync), so nothing drives the carriage back into the
    // stop. That is a claim that something does NOT happen, so the scenario
    // watches a fixed 2 s of board time (fixtures.mjs, at DEVICE_WAIT_MS: an
    // absence is watched for a fixed window, never on that budget). The
    // window is sized by the guard: pulses the encoder does not follow stall the drive once 1 mm of
    // them has gone, 2 mm at most (dev_servo.h, the travel check), as in the
    // first stall here, where the drive lost 1.03-1.04 mm past the stop
    // (measured: the machine's summary, 4 runs). So a push at the stop of
    // 1 mm/s or more stalls inside the window (inferred); the carriage, held
    // on the stop, would not show one. Then a jog away from the stop moves
    // the carriage the distance commanded.
    id: 'SERVO-stall',
    name: 'A carriage at a hard stop latches SERVO_STALL; Live clears it, re-enables motion, and a jog leaves the stop',
    async run() {
      const stopMm = hardStopMm();
      if (stopMm === null) {
        throw new Error(
          'SERVO-stall needs the board whose machine has a hard stop: cd SIL && make e2e-stall ' +
            `(E2E_PROJECT=${HARD_STOP})`,
        );
      }
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await chooseDataFolder(page);
        await awaitResponding(page);
        await zeroLength(page);
        await page.getByText('Fault: NONE').waitFor({ timeout: DEVICE_WAIT_MS });
        const speed = page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input');
        const jog = page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input');

        // A jog that would end 2 mm past the stop.
        await speed.fill('5');
        await jog.fill(String(stopMm + 2));
        await press(page.getByRole('button', { name: '+ Jog up' }));
        await page.getByText('Fault: SERVO_STALL').waitFor({ timeout: DEVICE_WAIT_MS });
        await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
        assert(
          !(await page.getByRole('button', { name: 'Enable motion' }).count()),
          'a stalled machine is offered "Enable motion", which it would refuse',
        );
        // The carriage sits on the stop, so the encoder reads the stop to the
        // readout's last digit, 1 um. The frame is the carriage's: the board
        // starts with the carriage and the encoder at 0 mm, and nothing here
        // homes or redefines the position.
        const stalledAt = await awaitRest(page);
        assert(
          Math.abs(stalledAt - stopMm) <= 0.001,
          `the carriage stalled at ${stalledAt} mm, against the stop at ${stopMm} mm`,
        );

        await press(page.getByRole('button', { name: 'Clear stall (disable motion)' }));
        await page.getByText('Fault: NONE').waitFor({ timeout: DEVICE_WAIT_MS });
        await press(page.getByRole('button', { name: 'Enable motion' }));
        await page.getByText('Motion: enabled').waitFor({ timeout: DEVICE_WAIT_MS });

        // Enabled with no move: the carriage stays on the stop and nothing
        // stalls.
        await waitPageTime(page, 2000);
        const heldAt = await readoutNum(page, 'Machine Position');
        const setpointHeld = await readoutNum(page, 'Machine Setpoint');
        console.log(
          `  SERVO-stall: stalled at ${stalledAt} mm; re-enabled with no move, 2 s on: position ` +
            `${heldAt} mm, setpoint readout ${setpointHeld} mm`,
        );
        assert(
          (await page.getByText('Fault: NONE').count()) && (await page.getByText('Motion: enabled').count()),
          'the machine stalled again after it was re-enabled with no move commanded',
        );
        assert(
          Math.abs(heldAt - stalledAt) <= 0.001,
          `the carriage moved from ${stalledAt} mm to ${heldAt} mm with no move commanded`,
        );

        // A jog away from the stop moves the carriage that far. The firmware
        // parks within 1 um of its target (its In-Position Window), and
        // the readout's last digit is 1 um.
        await jog.fill('2');
        await press(page.getByRole('button', { name: '− Jog down' }));
        await settleMotion(page, { setpointWas: setpointHeld });
        const leftAt = await readoutNum(page, 'Machine Position');
        console.log(`  SERVO-stall: jogged 2 mm off the stop to ${leftAt} mm`);
        assert(
          Math.abs(leftAt - (stalledAt - 2)) <= 0.002,
          `a 2 mm jog off the stop at ${stalledAt} mm came to rest at ${leftAt} mm`,
        );
        await page.getByText('Fault: NONE').waitFor({ timeout: DEVICE_WAIT_MS });
        await page.getByText('Motion: enabled').waitFor({ timeout: DEVICE_WAIT_MS });
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },
  {
    id: 'FW1',
    name: 'Firmware: flash a .bin through the boot ROM loader',
    async run() {
      // With a board (the reflash board, make e2e-reflash) the app flashes
      // its firmware for real: flashTheBoard. Without one, the in-page boot
      // ROM fake (installFakeBootRom) checks the bytes the flasher sends.
      if (BOARD) {
        await flashTheBoard();
        return;
      }
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.addInitScript(installFakeBootRom);
        await page.addInitScript(installOpfsDataDir, OPFS_DIR);
        // The flash confirm() must be accepted for the run to proceed.
        page.on('dialog', (d) => d.accept());

        await page.goto(`${APP_URL_HOST}#/firmware`);
        // Flash is the only mode the app offers: the P2 Edge boots from SPI
        // flash, so a RAM load would look like a successful update and then
        // vanish on the next power cycle. RAM loading lives in the CLI.
        assert(
          (await page.getByRole('radio', { name: /\bRAM\b/ }).count()) === 0,
          'a programming-mode selector reappeared in the UI',
        );
        assert(
          (await page.getByTestId('flash-firmware').textContent())?.includes('Write to flash'),
          'flash button no longer says what it does',
        );
        // The target must be named before anything is written.
        await page.getByTestId('flash-target').filter({ hasText: /USB 0403:6015/ })
          .waitFor({ timeout: DEVICE_WAIT_MS });

        // A 2000-byte image: spans multiple 128-byte chunks with a partial tail.
        const SIZE = 2000;
        await page.getByTestId('firmware-file').setInputFiles({
          name: 'program.bin',
          mimeType: 'application/octet-stream',
          buffer: Buffer.from(Array.from({ length: SIZE }, (_, i) => (i * 7) & 0xff)),
        });

        await press(page.getByTestId('flash-firmware'));
        await page.getByTestId('flash-status').filter({ hasText: /Sent .* bytes to the board's flash loader/ })
          .waitFor({ timeout: 30_000 });

        const rom = await page.evaluate(() => ({
          reset: window.__bootRom.reset,
          len: window.__bootRom.image.length,
          finished: window.__bootRom.finished,
          head: window.__bootRom.image.slice(0, 4),
          payload: window.__bootRom.image.slice(496, 496 + 8),
        }));

        assert(rom.reset >= 1, `expected a DTR reset pulse, saw ${rom.reset}`);
        assert(rom.finished, 'boot ROM never saw the end-of-download marker');
        // 496-byte flash stub + the payload.
        assert(rom.len === 496 + SIZE, `image length ${rom.len}, expected ${496 + SIZE}`);
        // Payload must follow the stub byte-for-byte.
        assert(
          JSON.stringify(rom.payload) === JSON.stringify([0, 7, 14, 21, 28, 35, 42, 49]),
          `payload after stub was ${JSON.stringify(rom.payload)}`,
        );
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  },
  {
    id: 'FW10',
    name: "Firmware: Install recommended flashes the release's one image, with no board to choose",
    async run() {
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.addInitScript(installFakeBootRom);
        await page.addInitScript(installOpfsDataDir, OPFS_DIR);
        page.on('dialog', (d) => d.accept());

        // Stand in for the served release folder, whatever the dev server's
        // firmware plugin would answer.
        const image = Buffer.from(Array.from({ length: 900 }, (_, i) => (255 - i) & 0xff));
        const fetched = [];
        await page.route('**/firmware/manifest.json', (r) => r.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({
            releases: [{
              tag: 'firmware-v9.9', version: '9.9',
              assetName: 'MaD-Firmware-9.9.bin', size: image.length,
              sha256: createHash('sha256').update(image).digest('hex'),
              path: 'firmware/MaD-Firmware-9.9.bin',
              publishedAt: null, htmlUrl: 'https://example.invalid/r',
              protocolVersion: protocolFacts().protocol,
            }],
          }),
        }));
        await page.route('**/firmware/MaD-Firmware-9.9*.bin', (r) => {
          fetched.push(r.request().url().split('/').pop());
          return r.fulfill({ contentType: 'application/octet-stream', body: image });
        });

        await page.goto(`${APP_URL_HOST}#/firmware`);
        await page.getByTestId('firmware-source').filter({ hasText: /9\.9/ }).waitFor();
        assert(
          (await page.locator('[data-testid="firmware-board"], [data-testid^="board-"]').count()) === 0,
          'the Firmware screen offers a board choice',
        );
        await page.getByTestId('flash-target').filter({ hasText: /USB/ }).waitFor({ timeout: DEVICE_WAIT_MS });
        const install = page.getByTestId('install-recommended');
        await install.filter({ hasText: 'Install recommended firmware (9.9)' }).waitFor({ timeout: DEVICE_WAIT_MS });
        await install.click();
        await page.getByTestId('flash-status').filter({ hasText: /Sent .* bytes to the board's flash loader/ })
          .waitFor({ timeout: 30_000 });

        assert(JSON.stringify(fetched) === JSON.stringify(['MaD-Firmware-9.9.bin']), `downloaded ${JSON.stringify(fetched)}`);
        const rom = await page.evaluate(() => ({
          len: window.__bootRom.image.length,
          payload: window.__bootRom.image.slice(496, 496 + 4),
        }));
        assert(rom.len === 496 + 900, `image length ${rom.len}, expected ${496 + 900}`);
        assert(
          JSON.stringify(rom.payload) === JSON.stringify([255, 254, 253, 252]),
          `flashed payload starts ${JSON.stringify(rom.payload)}, not the release image`,
        );
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  },
  {
    id: 'FW11',
    name: 'Connect and Firmware name the port each one wants',
    async run() {
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      try {
        const page = await browser.newPage();
        await page.addInitScript(installFakeBootRom);
        await page.addInitScript(installOpfsDataDir, OPFS_DIR);
        // The Firmware page remembered the fake's adapter (0403:6015) as its
        // programming port: the Connect page marks it.
        await page.addInitScript(() => {
          localStorage.setItem('mad.flashPort', JSON.stringify({ vendorId: 0x0403, productId: 0x6015, index: 0 }));
        });
        await page.goto(`${APP_URL_HOST}#/connect`);
        await page.getByTestId('granted-programming-port').waitFor();
        await page.getByTestId('control-port-hint').filter({ hasText: /P53\/P55/ }).waitFor();
        await page.getByTestId('control-port-hint').filter({ hasText: /J1/ }).waitFor();
        await page.goto(`${APP_URL_HOST}#/firmware`);
        await page.getByTestId('programming-port-hint').filter({ hasText: /J1/ }).waitFor();
        await page.getByTestId('programming-port-hint').filter({ hasText: /P2-EVAL/ }).waitFor();
      } finally { await browser.close(); }
    },
  },
  {
    id: 'FW-ISS',
    name: 'Firmware: UI flash talks to the ISS mask ROM over Web Serial',
    async run() {
      // The ROM board only (E2E_BOARD=rom, `make e2e-rom`): the node's port
      // is the programming UART on J1, as a Parallax FT231X (0403:6015). The
      // ROM's serial strap is pulled up (S301 position 3), so Prop_Chk is
      // answered without the reset pulse the app sends (J1.3 and the node's
      // DTR are unwired on that board): the ROM listens for 90 s of board
      // time from the chip's start.
      const { browser, page, errors } = await newSilPage();
      try {
        page.on('dialog', (d) => d.accept());
        await page.goto(`${APP_URL}#/firmware`);
        await page.getByTestId('flash-target').filter({ hasText: /USB 0403:6015/ })
          .waitFor({ timeout: DEVICE_WAIT_MS });

        const payload = Buffer.from([
          0x42, 0xEC, 0x07, 0xF6,
          0x3E, 0xEC, 0x27, 0xFC,
          0xFC, 0xFF, 0x9F, 0xFD,
        ]);
        await page.getByTestId('firmware-file').setInputFiles({
          name: 'program.bin',
          mimeType: 'application/octet-stream',
          buffer: payload,
        });

        await press(page.getByTestId('flash-firmware'));
        await page.getByTestId('flash-status').filter({ hasText: /Sent .* bytes to the board's flash loader/ })
          .waitFor({ timeout: 120_000 });
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },
  {
    id: 'FW3',
    name: 'Firmware: refuses to guess a target when adapters are ambiguous',
    async run() {
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      try {
        const page = await browser.newPage();
        // Two indistinguishable adapters and no remembered choice.
        await page.addInitScript(installFakeBootRom, { ports: 2 });
        await page.addInitScript(installOpfsDataDir, OPFS_DIR);

        await page.goto(`${APP_URL_HOST}#/firmware`);
        await page.getByTestId('flash-target').filter({ hasText: /choose which one/i })
          .waitFor({ timeout: DEVICE_WAIT_MS });

        await page.getByTestId('firmware-file').setInputFiles({
          name: 'program.bin',
          mimeType: 'application/octet-stream',
          buffer: Buffer.from([1, 2, 3, 4]),
        });
        // A file alone must not be enough to arm the button.
        assert(
          await page.getByTestId('flash-firmware').isDisabled(),
          'flash button was enabled without an unambiguous target',
        );
      } finally { await browser.close(); }
    },
  },
  {
    id: 'FW5',
    name: 'Firmware: declining the confirmation programs nothing',
    async run() {
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      try {
        const page = await browser.newPage();
        await page.addInitScript(installFakeBootRom);
        await page.addInitScript(installOpfsDataDir, OPFS_DIR);
        page.on('dialog', (d) => d.dismiss());

        await page.goto(`${APP_URL_HOST}#/firmware`);
        await page.getByTestId('flash-target').filter({ hasText: /USB 0403:6015/ }).waitFor();
        await page.getByTestId('firmware-file').setInputFiles({
          name: 'program', mimeType: 'application/octet-stream', buffer: Buffer.from([1, 2, 3, 4]),
        });
        await press(page.getByTestId('flash-firmware'));

        // Give the click somewhere to go before asserting nothing happened.
        await waitPageTime(page, 500);
        const rom = await page.evaluate(() => ({
          reset: window.__bootRom.reset,
          bytesIn: window.__bootRom.bytesIn,
        }));
        assert(rom.reset === 0, `board was reset despite declining (${rom.reset})`);
        assert(rom.bytesIn === 0, `bytes were sent despite declining (${rom.bytesIn})`);
      } finally { await browser.close(); }
    },
  },
  {
    id: 'FW6',
    name: 'Firmware: implausible files are rejected before the chip is touched',
    async run() {
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      try {
        const page = await browser.newPage();
        await page.addInitScript(installFakeBootRom);
        await page.addInitScript(installOpfsDataDir, OPFS_DIR);
        await page.goto(`${APP_URL_HOST}#/firmware`);
        await page.getByTestId('flash-target').filter({ hasText: /USB/ }).waitFor();

        // Larger than the P2's 512 KiB hub RAM.
        await page.getByTestId('firmware-file').setInputFiles({
          name: 'not-firmware.iso', mimeType: 'application/octet-stream',
          buffer: Buffer.alloc(512 * 1024 + 1),
        });
        await page.getByTestId('file-error').filter({ hasText: /hub RAM/i }).waitFor();
        assert(await page.getByTestId('flash-firmware').isDisabled(), 'oversized file armed the button');

        await page.getByTestId('firmware-file').setInputFiles({
          name: 'empty.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(0),
        });
        await page.getByTestId('file-error').filter({ hasText: /empty/i }).waitFor();

        // A picture of plausible size announces itself in its first bytes.
        await page.getByTestId('firmware-file').setInputFiles({
          name: 'board.png', mimeType: 'image/png',
          buffer: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20 * 1024)]),
        });
        await page.getByTestId('file-error').filter({ hasText: /PNG image, not a firmware image/ }).waitFor();
        assert(await page.getByTestId('flash-firmware').isDisabled(), 'a PNG armed the button');

        // An extensionless PlatformIO build must be accepted.
        await page.getByTestId('firmware-file').setInputFiles({
          name: 'program', mimeType: 'application/octet-stream', buffer: Buffer.alloc(64),
        });
        await waitPageTime(page, 200);
        assert((await page.getByTestId('file-error').count()) === 0, 'valid build was rejected');
        assert(await page.getByTestId('flash-firmware').isEnabled(), 'valid build did not arm the button');
      } finally { await browser.close(); }
    },
  },
  {
    id: 'FW7',
    name: 'Firmware: every control is locked while programming and writing flash, and progress shows',
    async run() {
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      try {
        const page = await browser.newPage();
        // Slow the sink so the mid-upload state is observable.
        await page.addInitScript(installFakeBootRom, { writeDelayMs: 12 });
        await page.addInitScript(installOpfsDataDir, OPFS_DIR);
        page.on('dialog', (d) => d.accept());

        await page.goto(`${APP_URL_HOST}#/firmware`);
        await page.getByTestId('flash-target').filter({ hasText: /USB/ }).waitFor();
        await page.getByTestId('firmware-file').setInputFiles({
          name: 'program', mimeType: 'application/octet-stream', buffer: Buffer.alloc(4096),
        });
        await press(page.getByTestId('flash-firmware'));

        await page.getByTestId('flash-status').filter({ hasText: /Uploading… \d+%/ }).waitFor({ timeout: 20_000 });
        for (const id of ['flash-firmware', 'firmware-file', 'choose-flash-port']) {
          assert(await page.getByTestId(id).isDisabled(), `${id} was still enabled mid-flash`);
        }
        // After the upload the chip is still erasing and programming flash;
        // the app must hold the port, and the user's hands, until it is done.
        await page.getByTestId('flash-status').filter({ hasText: /Writing flash… about \d+s/ }).waitFor({ timeout: RUN_WAIT_MS });
        for (const id of ['flash-firmware', 'firmware-file', 'choose-flash-port']) {
          assert(await page.getByTestId(id).isDisabled(), `${id} was enabled while flash was being written`);
        }
        assert(
          await page.evaluate(() => window.__bootRom.closedAt === null),
          'the port was closed while flash was being written',
        );
        await page.getByTestId('flash-status').filter({ hasText: /Sent .* bytes to the board's flash loader/ })
          .waitFor({ timeout: RUN_WAIT_MS });
        // 4096 + 496 bytes: the write estimate is at least its fixed second.
        const held = await page.evaluate(() => window.__bootRom.closedAt - window.__bootRom.finishedAt);
        assert(held >= 1000, `port closed ${Math.round(held)} ms after the download ended; flash needs longer`);
      } finally { await browser.close(); }
    },
  },
  {
    id: 'FW8',
    name: 'Firmware: no granted port, and a getPorts failure, both degrade gracefully',
    async run() {
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));

        await page.addInitScript(installFakeBootRom, { ports: 0 });
        await page.addInitScript(installOpfsDataDir, OPFS_DIR);
        await page.goto(`${APP_URL_HOST}#/firmware`);
        await page.getByTestId('flash-target').filter({ hasText: /No serial device yet/i }).waitFor();
        assert(await page.getByTestId('flash-firmware').isDisabled(), 'armed with no port');
        await browser.close();

        // A getPorts() that rejects must not break the screen either.
        const b2 = await chromium.launch({ channel: 'chrome', headless: true });
        const p2 = await b2.newPage();
        p2.on('pageerror', (e) => errors.push(e.message));
        await p2.addInitScript(installFakeBootRom, { getPortsFails: true });
        await p2.addInitScript(installOpfsDataDir, OPFS_DIR);
        await p2.goto(`${APP_URL_HOST}#/firmware`);
        await p2.getByTestId('flash-target').filter({ hasText: /No serial device yet/i }).waitFor();
        await b2.close();

        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { /* browsers closed above */ }
    },
  },
  {
    id: 'FW9',
    name: 'Firmware: an explicit port choice is remembered across reloads',
    async run() {
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      try {
        const page = await browser.newPage();
        await page.addInitScript(installFakeBootRom, { ports: 2 });
        await page.addInitScript(installOpfsDataDir, OPFS_DIR);

        await page.goto(`${APP_URL_HOST}#/firmware`);
        await page.getByTestId('flash-target').filter({ hasText: /choose which one/i }).waitFor();
        await press(page.getByTestId('choose-flash-port'));
        await page.getByTestId('flash-target').filter({ hasText: /USB 0403:6015/ }).waitFor();

        const pref = await page.evaluate(() => localStorage.getItem('mad.flashPort'));
        assert(pref && JSON.parse(pref).vendorId === 0x0403, `preference not stored: ${pref}`);

        // The choice must survive a reload rather than asking again.
        await page.reload();
        await page.getByTestId('flash-target').filter({ hasText: /USB 0403:6015/ }).waitFor();
      } finally { await browser.close(); }
    },
  },
  {
    id: 'FW2',
    name: 'Firmware: a silent boot ROM surfaces a readable error',
    async run() {
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      try {
        const page = await browser.newPage();
        await page.addInitScript(installFakeBootRom);
        await page.addInitScript(installOpfsDataDir, OPFS_DIR);
        // Make the ROM deaf: swallow the reset so it never starts answering.
        await page.addInitScript(() => {
          window.addEventListener('load', () => {
            window.__bootRom.reset = -999;
          });
        });
        page.on('dialog', (d) => d.accept());

        await page.goto(`${APP_URL_HOST}#/firmware`);
        await page.getByTestId('firmware-file').setInputFiles({
          name: 'program.bin',
          mimeType: 'application/octet-stream',
          buffer: Buffer.from([1, 2, 3, 4]),
        });
        await press(page.getByTestId('flash-firmware'));
        await page.getByTestId('flash-status').filter({ hasText: /No response from the Propeller 2/ })
          .waitFor({ timeout: 30_000 });
      } finally { await browser.close(); }
    },
  },
  // ── Firmware compatibility: the device-info handshake (#335) ──
  //
  // On the board, the firmware is real: this tree's (COMPAT-ok, and
  // COMPAT-ok-motion in the motion set), or this tree's built one
  // protocol_version ahead (COMPAT-app-too-old), which `make e2e-compat`
  // puts in the module's flash. Releases from before the handshake (0.14 and
  // older) answer on J1 only, never on the control port the board's host is
  // on, so the too-old verdict is checked board-free (COMPAT-update-loop). Board-free, the in-page fake board stands
  // in where only the app matters: a verdict's life across connections, a
  // board that never answers, and the update loop, whose reconnect and ok
  // verdict the ISS cannot reach yet: the reflash board flashes for real
  // (COMPAT-reflash, MaD #134), but its one Chrome port is J1 and the new
  // firmware answers on J4.
  {
    id: 'COMPAT-ok',
    name: 'Firmware compat: this tree\'s firmware gets the ok verdict, no banner, and motion enables',
    async run() {
      const { protocol } = protocolFacts();
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        const [verdict] = await awaitLogged(page, 'store', 'firmware-compat');
        assert(verdict.data?.verdict === 'ok', `verdict ${JSON.stringify(verdict.data)}, expected ok`);
        await page.goto(`${APP_URL}#/firmware`);
        const row = page.getByTestId('fw-protocol');
        await row.filter({ hasText: `${protocol} · this app speaks ${protocol}` }).waitFor({ timeout: DEVICE_WAIT_MS });
        assert(!(await row.getAttribute('class'))?.includes('error'), 'the Protocol row is marked as a mismatch');
        assert((await compatBanner(page).count()) === 0, 'a firmware banner is shown for matching firmware');
        // The gate lets a good board's motion through: enable, then disable.
        await page.goto(`${APP_URL}#/control`);
        await page.getByText(/Motion: (enabled|disabled)/).waitFor({ timeout: DEVICE_WAIT_MS });
        await press(page.getByRole('button', { name: 'Enable motion' }));
        await page.getByText('Motion: enabled').waitFor({ timeout: DEVICE_WAIT_MS });
        await press(page.getByRole('button', { name: 'Disable motion' }));
        await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
        assert(logged(await appLogEntries(page), 'device', 'motion-refused').length === 0, 'a motion command was refused');
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },
  {
    id: 'COMPAT-ok-motion',
    name: 'Firmware compat: on matching firmware a jog, a test run and Home all move the gantry',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        const [verdict] = await awaitLogged(page, 'store', 'firmware-compat');
        assert(verdict.data?.verdict === 'ok', `verdict ${JSON.stringify(verdict.data)}, expected ok`);
        await chooseDataFolder(page);
        // Enable motion and jog to machine zero (zeroLength jogs and settles).
        await zeroLength(page);
        await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').fill('2');
        const setWas = await readoutNum(page, 'Machine Target');
        await press(page.getByRole('button', { name: '+ Jog up' }));
        const at = await settleMotion(page, { setpointWas: setWas });
        assert(Math.abs(at - 2) < 0.25, `the 2 mm jog landed at ${at} mm`);
        // A short test run: upload, run, complete.
        await seedProfiles(page, {
          sample: { serial: 'Compat-OK', maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 },
          motion: { name: 'Compat-OK-Motion', moves: [
            // Out 3 mm from the jog's 2 mm and back: moves are absolute extensions.
            { moveType: 'linear', moveParameters: { position: 5, velocity: 5, time: 0 } },
            { moveType: 'linear', moveParameters: { position: 2, velocity: 5, time: 0 } },
          ] },
        });
        await selectSeeded(page);
        const runner = page.locator('.panel', { hasText: 'New Test' });
        // Run anyway past the limit check: a machine whose Tensile Force Max is
        // below the sample's 500 N (the bench's is 5 N) asks first.
        await startRun(page);
        await runner.getByText(/started/i).waitFor({ timeout: DEVICE_WAIT_MS });
        await awaitRunFinished(page);
        // Home: the seek starts moving the gantry. Disabling motion stops it,
        // since a full seek to the endstop is M13-home-endpoint's to measure.
        await prepareManualControl(page);
        const before = await readoutNum(page, 'Machine Position');
        await press(page.getByRole('button', { name: 'Home' }));
        const clock = await pageClock(page);
        let moved = false;
        while ((await clock.elapsed()) < DEVICE_WAIT_MS) {
          if (Math.abs((await readoutNum(page, 'Machine Position')) - before) > 1) {
            moved = true;
            break;
          }
          await waitPageTime(page, 100);
        }
        assert(moved, 'Home never moved the gantry');
        await press(page.getByRole('button', { name: 'Disable motion' }));
        await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
        assert(logged(await appLogEntries(page), 'device', 'motion-refused').length === 0, 'a motion command was refused');
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },
  {
    id: 'COMPAT-app-too-old',
    name: 'Firmware compat: firmware a protocol ahead gets the app-too-old banner; motion refused; with no release to offer, it leads to firmware for this app',
    async run() {
      const { protocol } = protocolFacts();
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await compatBanner(page).filter({ hasText: /newer than this version/ }).waitFor({ timeout: DEVICE_WAIT_MS });
        const [verdict] = logged(await appLogEntries(page), 'store', 'firmware-compat');
        assert(
          verdict?.data?.verdict === 'appTooOld' && verdict.data.deviceProtocol === protocol + 1,
          `verdict ${JSON.stringify(verdict?.data)}, expected appTooOld at protocol ${protocol + 1}`,
        );
        await pressRefusedLiveControls(page);
        // This copy is not a release (the dev server), so it has no release
        // to offer: the way out is this app's firmware, on the Firmware screen.
        await compatBanner(page).filter({ hasText: `No released MaD Control speaks protocol ${protocol + 1}` })
          .waitFor({ timeout: DEVICE_WAIT_MS });
        assert((await page.getByTestId('open-app-release').count()) === 0, 'a MaD Control release was offered');
        await press(page.getByTestId('install-app-firmware'));
        await page.getByRole('heading', { name: 'Firmware', exact: true }).waitFor({ timeout: DEVICE_WAIT_MS });
        const row = page.getByTestId('fw-protocol');
        await row.filter({ hasText: `${protocol + 1} · this app speaks ${protocol}` }).waitFor({ timeout: DEVICE_WAIT_MS });
        assert((await row.getAttribute('class'))?.includes('error'), 'the Protocol row is not marked as a mismatch');
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },
  {
    id: 'COMPAT-app-release',
    name: 'Firmware compat (fake board): a hosted release facing firmware a protocol ahead offers the latest while its release list cannot be read, then the newest release that speaks the protocol, opened on the same screen after letting the port go',
    async run() {
      const { protocol } = protocolFacts();
      const ahead = protocol + 1;
      const server = await releaseAppServer('0.0.1');
      const { browser, page, errors } = await fakeBoardPage({ firmware: { version: '0.99', protocol: ahead } });
      try {
        // The release list beside this release: the newest speaks a protocol
        // further ahead, two speak the firmware's, and the oldest is from
        // before the list recorded protocols.
        const list = {
          latest: '0.7.0',
          versions: [
            { version: '0.7.0', publishedAt: null, protocolVersion: ahead + 1 },
            { version: '0.6.1', publishedAt: null, protocolVersion: ahead },
            { version: '0.6.0', publishedAt: null, protocolVersion: ahead },
            { version: '0.0.1', publishedAt: null, protocolVersion: protocol },
            { version: '0.0.0', publishedAt: null },
          ],
        };
        // The list cannot be read at first (the site unreachable, say).
        let listServed = false;
        await page.route('**/MaD/app/versions.json', (route) =>
          listServed
            ? route.fulfill({ contentType: 'application/json', body: JSON.stringify(list) })
            : route.fulfill({ status: 503, body: '' }));
        await page.route('**/MaD/app/v0.6.1/**', (route) =>
          route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>MaD Control 0.6.1</title>' }));
        await page.goto(`${server.url}#/connect`);
        await press(page.getByTestId('connect-device'));
        await page.locator('.dot.connected').waitFor({ timeout: DEVICE_WAIT_MS });
        // Which release speaks the protocol is unknown: the latest is offered,
        // and reflashing the board is not urged.
        await compatBanner(page).filter({ hasText: 'The list of MaD Control releases could not be loaded' })
          .waitFor({ timeout: DEVICE_WAIT_MS });
        assert(
          !(await compatBanner(page).textContent())?.includes('development firmware'),
          'an unread release list was reported as development firmware',
        );
        const latest = page.getByTestId('open-latest-app');
        assert((await latest.getAttribute('class'))?.includes('primary'), 'Open the latest MaD Control does not lead');
        const install = page.getByTestId('install-app-firmware');
        assert(!(await install.getAttribute('class'))?.includes('primary'), 'installing firmware leads with the release list unread');
        // The list is asked for again on the next connection, and now it is there.
        listServed = true;
        await page.goto(`${server.url}#/connect`);
        await press(page.getByRole('button', { name: 'Disconnect' }));
        await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
        await press(page.getByTestId('connect-device'));
        await page.locator('.dot.connected').waitFor({ timeout: DEVICE_WAIT_MS });
        await compatBanner(page).filter({ hasText: `MaD Control 0.6.1 speaks protocol ${ahead}.` })
          .waitFor({ timeout: DEVICE_WAIT_MS });
        assert((await page.getByTestId('open-latest-app').count()) === 0, 'the latest is still offered beside the release');
        await pressRefusedLiveControls(page, server.url);
        // Firmware for this app stays on offer, behind the release.
        await install.waitFor({ timeout: DEVICE_WAIT_MS });
        assert(!(await install.getAttribute('class'))?.includes('primary'), 'installing firmware leads while a release speaks the protocol');
        // The port's state as the page goes, kept where the next page can read it.
        await page.evaluate(() => {
          addEventListener('pagehide', () => {
            sessionStorage.setItem('mad-e2e-port-closed', String(window.__bootRom.closedAt !== null));
          });
        });
        await press(page.getByTestId('open-app-release'));
        await page.waitForURL(/\/MaD\/app\/v0\.6\.1\/#\/control$/, { timeout: DEVICE_WAIT_MS });
        const closed = await page.evaluate(() => sessionStorage.getItem('mad-e2e-port-closed'));
        assert(closed === 'true', `the port was ${closed === 'false' ? 'still open' : 'never seen'} as the release opened`);
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
        await server.close();
      }
    },
  },
  {
    id: 'COMPAT-app-firmware',
    name: 'Firmware compat (fake board): firmware a protocol ahead with no release to offer → Install firmware for this app → Install recommended firmware → flashed → reconnected → ok',
    async run() {
      const { protocol } = protocolFacts();
      const IMAGE = Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 7 + 3) & 0xff));
      // Every image carries its version string, which the app looks for in the
      // image once the board reports it after the flash.
      IMAGE.write('0.15\0', 2990, 'latin1');
      // The release for this app's protocol, and one for the board's that
      // this app must not offer.
      const manifest = { releases: [manifestEntry('0.99', protocol + 1, IMAGE), manifestEntry('0.15', protocol, IMAGE)] };
      const { browser, page, errors } = await fakeBoardPage({
        firmware: { version: '0.99', protocol: protocol + 1 },
        afterFlash: { version: '0.15', protocol },
      });
      try {
        await page.route('**/firmware/manifest.json', (route) =>
          route.fulfill({ contentType: 'application/json', body: JSON.stringify(manifest) }));
        await page.route('**/firmware/MaD-Firmware-0.15.bin', (route) =>
          route.fulfill({ contentType: 'application/octet-stream', body: IMAGE }));
        await connectFakeBoard(page);
        // An unversioned copy (this dev server) has no release to offer.
        await compatBanner(page).filter({ hasText: `No released MaD Control speaks protocol ${protocol + 1}` })
          .waitFor({ timeout: DEVICE_WAIT_MS });
        assert((await page.getByTestId('open-app-release').count()) === 0, 'a MaD Control release was offered');
        await press(page.getByTestId('install-app-firmware'));
        const install = page.getByTestId('install-recommended');
        await install.filter({ hasText: 'Install recommended firmware (0.15)' }).waitFor({ timeout: DEVICE_WAIT_MS });
        assert((await install.getAttribute('class'))?.includes('primary'), 'Install recommended firmware does not lead');
        await press(install);
        await page.getByTestId('flash-status').filter({ hasText: /Wrote .* bytes to flash/ }).waitFor({ timeout: 60_000 });
        const payload = await page.evaluate(() => window.__bootRom.image.slice(496));
        assert(Buffer.from(payload).equals(IMAGE), 'the flashed payload is not the recommended release image');
        await page.locator('.dot.connected').waitFor({ timeout: DEVICE_WAIT_MS });
        await compatBanner(page).waitFor({ state: 'detached', timeout: DEVICE_WAIT_MS });
        await page.getByTestId('fw-protocol').filter({ hasText: `${protocol} · this app speaks ${protocol}` })
          .waitFor({ timeout: DEVICE_WAIT_MS });
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },
  {
    id: 'COMPAT-reconnect',
    name: 'Firmware compat (fake board): the verdict clears on disconnect and is asked again on reconnect',
    async run() {
      const { browser, page, errors } = await fakeBoardPage({ firmware: { version: '0.14', protocol: null } });
      try {
        await connectFakeBoard(page);
        await compatBanner(page).and(page.locator('[data-kind="unanswered"]')).waitFor({ timeout: DEVICE_WAIT_MS });
        await pressRefusedLiveControls(page, APP_URL_HOST);
        // STOP goes through to the board as a motion disable.
        await press(page.getByTestId('estop'));
        await page.locator('.toast').getByText('Emergency stop — motion disabled.').first().waitFor({ timeout: DEVICE_WAIT_MS });
        const writes = await fakeBoardWrites(page);
        assert(
          JSON.stringify(writes) === JSON.stringify([[WRITE_MOTION_ENABLE, 0]]),
          `the board received ${JSON.stringify(writes)}; expected only STOP's motion disable`,
        );
        // Disconnect: the verdict goes with the connection.
        await page.goto(`${APP_URL_HOST}#/connect`);
        await press(page.getByRole('button', { name: 'Disconnect' }));
        await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
        await compatBanner(page).waitFor({ state: 'detached', timeout: DEVICE_WAIT_MS });
        // Reconnect: asked again, same answer. The pre-handshake firmware's
        // 3-byte refusal cannot be read from protocol 3 on, so each connection
        // asks as many times as its retries allow.
        const asked = await page.evaluate(() => window.__bootRom.reads.filter((c) => c === 5).length);
        await connectFakeBoard(page);
        await compatBanner(page).and(page.locator('[data-kind="unanswered"]')).waitFor({ timeout: DEVICE_WAIT_MS });
        const askedAgain = await page.evaluate(() => window.__bootRom.reads.filter((c) => c === 5).length);
        assert(
          askedAgain === 2 * asked,
          `the protocol was asked ${askedAgain - asked} time(s) on reconnect, ${asked} on the first connection`,
        );
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },
  {
    id: 'COMPAT-silent',
    name: 'Firmware compat (fake board): motion stays blocked while checking and when the board never answers the protocol question',
    async run() {
      const { browser, page, errors } = await fakeBoardPage({ firmware: { version: '0.15', protocol: 'silent' } });
      try {
        await connectFakeBoard(page);
        // Fail closed: blocked from the moment the connection opens, saying so.
        await compatBanner(page).and(page.locator('[data-kind="checking"]')).waitFor({ timeout: DEVICE_WAIT_MS });
        await page.goto(`${APP_URL_HOST}#/control`);
        await page.getByText(/Motion: (enabled|disabled)/).waitFor({ timeout: DEVICE_WAIT_MS });
        await press(page.getByRole('button', { name: 'Enable motion' }));
        await page.locator('.toast').getByText(/^Checking which protocol/).first().waitFor({ timeout: DEVICE_WAIT_MS });
        // Four tries, each given up on after the link's response timeout.
        await awaitLogged(page, 'store', 'firmware-compat', { timeoutMs: 40_000, msg: 'no reply' });
        await compatBanner(page).and(page.locator('[data-kind="unanswered"]')).waitFor({ timeout: DEVICE_WAIT_MS });
        assert(
          (await compatBanner(page).textContent())?.includes('did not say which protocol it speaks'),
          'the banner does not say the firmware never answered',
        );
        await pressRefusedLiveControls(page, APP_URL_HOST);
        // STOP still goes through.
        await press(page.getByTestId('estop'));
        await page.locator('.toast').getByText('Emergency stop — motion disabled.').first().waitFor({ timeout: DEVICE_WAIT_MS });
        const writes = await fakeBoardWrites(page);
        assert(
          JSON.stringify(writes) === JSON.stringify([[WRITE_MOTION_ENABLE, 0]]),
          `the board received ${JSON.stringify(writes)}; expected only STOP's motion disable`,
        );
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },
  {
    id: 'COMPAT-update-loop',
    name: 'Firmware compat (fake board): no-answer banner → disconnect → J1 chosen → local file chosen → Install recommended firmware → checksum checked → flashed → connected again → ok',
    async run() {
      const { protocol } = protocolFacts();
      const IMAGE = Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 13 + 5) & 0xff));
      // Every image carries its version string, which the app looks for in the
      // image once the board reports it after the flash.
      IMAGE.write('0.15\0', 2990, 'latin1');
      const entry = (version, proto) => manifestEntry(version, proto, IMAGE);
      // The release for this app's protocol, and a newer one for the next
      // protocol that this app must not offer.
      const manifest = { releases: [entry('0.99', protocol + 1), entry('0.15', protocol)] };
      const { browser, page, errors } = await fakeBoardPage({
        firmware: { version: '0.14', protocol: null },
        afterFlash: { version: '0.15', protocol },
      });
      try {
        let served = Buffer.from(IMAGE);
        served[100] ^= 0xff; // first, an image whose bytes do not match the checksum
        const fetched = [];
        await page.route('**/firmware/manifest.json', (route) => {
          fetched.push('manifest.json');
          return route.fulfill({ contentType: 'application/json', body: JSON.stringify(manifest) });
        });
        await page.route('**/firmware/MaD-Firmware-*.bin', (route) => {
          fetched.push(new URL(route.request().url()).pathname.split('/').pop());
          return route.fulfill({ contentType: 'application/octet-stream', body: served });
        });
        await connectFakeBoard(page);
        await page.evaluate(() => {
          window.__sameApp = true;
        });
        await compatBanner(page).and(page.locator('[data-kind="unanswered"]')).waitFor({ timeout: DEVICE_WAIT_MS });
        await press(page.getByTestId('update-firmware'));
        const install = page.getByTestId('install-recommended');
        await install.filter({ hasText: 'Install recommended firmware (0.15)' }).waitFor({ timeout: DEVICE_WAIT_MS });

        // A port that never answered may be J1 (a production image prints
        // nothing there), so nothing is flashed while the session holds it:
        // the page says to disconnect first.
        await page.getByTestId('flash-target').filter({ hasText: /may be the programming port: disconnect/ })
          .waitFor({ timeout: DEVICE_WAIT_MS });
        assert(await install.isDisabled(), 'Install recommended firmware is offered while the session holds a port that never answered');
        await page.goto(`${APP_URL_HOST}#/connect`);
        await press(page.getByRole('button', { name: 'Disconnect' }));
        await page.locator('.dot.connected').waitFor({ state: 'detached', timeout: DEVICE_WAIT_MS });
        await page.goto(`${APP_URL_HOST}#/firmware`);
        // Neither port has shown itself to be the control port, so the page
        // asks which one is J1, and the operator picks it.
        await page.getByTestId('flash-target').filter({ hasText: /choose which one is the programming port/ })
          .waitFor({ timeout: DEVICE_WAIT_MS });
        await page.evaluate(() => {
          window.__bootRom.request = 'programming';
        });
        await press(page.getByTestId('choose-flash-port'));
        await install.filter({ hasText: 'Install recommended firmware (0.15)' }).waitFor({ timeout: DEVICE_WAIT_MS });

        // A local file is chosen first: Install recommended must still flash the
        // release, name it in the prompt, and drop the file choice.
        const prompts = [];
        page.on('dialog', (d) => prompts.push(d.message()));
        const LOCAL = Buffer.from(IMAGE.map((b) => b ^ 0x5a));
        await page.getByTestId('firmware-file').setInputFiles({
          name: 'local-program.bin',
          mimeType: 'application/octet-stream',
          buffer: LOCAL,
        });
        await page.getByTestId('choose-local-file').filter({ hasText: 'Choose another file' })
          .waitFor({ timeout: DEVICE_WAIT_MS });

        // A corrupted image is refused before the board is touched.
        await press(install);
        await page.getByTestId('flash-status').filter({ hasText: /does not match its release checksum/ })
          .waitFor({ timeout: 30_000 });
        assert((await page.evaluate(() => window.__bootRom.reset)) === 0, 'the board was reset for an image that failed its checksum');
        assert(
          (await page.evaluate(() => window.__bootRom.opens.programming)) === 0,
          'the programming port was opened for an image that failed its checksum',
        );
        assert(
          prompts.length === 1
            && prompts[0].includes('MaD-Firmware-0.15.bin (firmware-v0.15)')
            && !prompts[0].includes('local-program.bin'),
          `the flash prompt does not name the recommended release: ${JSON.stringify(prompts)}`,
        );
        await page.getByTestId('choose-local-file').filter({ hasText: 'Use a local file' })
          .waitFor({ timeout: DEVICE_WAIT_MS });

        // The right image: flashed, the board boots it, the app reconnects and asks again.
        served = Buffer.from(IMAGE);
        await press(install);
        // With no session the app cannot ask the board what it now runs, so it
        // says the bytes were sent and to connect to check.
        await page.getByTestId('flash-status')
          .filter({ hasText: /Sent .* bytes to the board's flash loader\. Connect on the Connect page to check/ })
          .waitFor({ timeout: 60_000 });
        const rom = await page.evaluate(() => ({
          reset: window.__bootRom.reset,
          finished: window.__bootRom.finished,
          payload: window.__bootRom.image.slice(496),
        }));
        assert(rom.reset >= 1 && rom.finished, `the board was not flashed (${JSON.stringify({ reset: rom.reset, finished: rom.finished })})`);
        assert(Buffer.from(rom.payload).equals(IMAGE), 'the flashed payload is not the recommended release image');
        assert(
          prompts.length === 2 && prompts[1].includes('MaD-Firmware-0.15.bin (firmware-v0.15)'),
          `the second flash prompt does not name the recommended release: ${JSON.stringify(prompts)}`,
        );
        assert(
          fetched.every((f) => f === 'manifest.json' || f === 'MaD-Firmware-0.15.bin'),
          `the app fetched ${JSON.stringify(fetched)}; the release for another protocol must not be downloaded`,
        );
        // The flash ran with no session, so the operator connects again,
        // picking the control port this time.
        await page.evaluate(() => {
          window.__bootRom.request = 'control';
        });
        await connectFakeBoard(page);
        await page.goto(`${APP_URL_HOST}#/firmware`);
        await compatBanner(page).waitFor({ state: 'detached', timeout: DEVICE_WAIT_MS });
        await page.getByTestId('fw-version').filter({ hasText: '0.15' }).waitFor({ timeout: DEVICE_WAIT_MS });
        await page.getByTestId('fw-protocol').filter({ hasText: `${protocol} · this app speaks ${protocol}` })
          .waitFor({ timeout: DEVICE_WAIT_MS });
        // Flashed through the programming port, connected again through the
        // control port: the programming port was opened for the flash only.
        const opens = await page.evaluate(() => window.__bootRom.opens);
        assert(opens.programming === 1, `the programming port was opened ${opens.programming} times; once, for the flash`);
        assert(opens.control === 2, `the control port was opened ${opens.control} times; expected the connect before the flash and the one after`);
        // Motion works on the new firmware, in the same page: no reload.
        await page.goto(`${APP_URL_HOST}#/control`);
        await press(page.getByRole('button', { name: 'Enable motion' }));
        await page.getByText('Motion: enabled').waitFor({ timeout: DEVICE_WAIT_MS });
        assert(await page.evaluate(() => window.__sameApp === true), 'the app was reloaded');
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },
  {
    id: 'COMPAT-reflash',
    name: 'Firmware compat (board): a release from before the handshake → Install recommended firmware → the board reflashed for real → the new firmware boots',
    async run() {
      // The reflash board (make e2e-reflash) booting the release from before
      // the app could ask which protocol the firmware speaks
      // (E2E_FIRMWARE=old), whose protocol is on P62/P63, the programming
      // port J1 this board's host is on. The release the app recommends is
      // this tree's image, stamped E2E_REFLASH_VERSION, which no release
      // carries yet: the manifest and image the dev server would fetch from
      // GitHub are served here, as COMPAT-update-loop serves them. The update
      // is the machine's own: the DTR reset through the Prop Plug's reset
      // stage, the ROM's loader, the stub writing the module's flash, and the
      // board running what it wrote, which says so in its boot line on J1.
      //
      // That is where this scenario ends. The new firmware's protocol is on
      // the control port J4, and the board's one Chrome port is J1, so the
      // app's reconnect, the ok verdict and motion on the new firmware are
      // out of reach here (COMPAT-update-loop holds them on the fake board).
      // Follow-up: embsim's chrome-cdp with two ports, so a board can carry
      // J1 and J4.
      const { protocol } = protocolFacts();
      const path = process.env.E2E_REFLASH_IMAGE;
      const version = process.env.E2E_REFLASH_VERSION;
      assert(path && version, 'COMPAT-reflash needs E2E_REFLASH_IMAGE and E2E_REFLASH_VERSION; make e2e-reflash sets both');
      const image = readFileSync(path);
      const manifest = {
        releases: [{
          tag: `firmware-v${version}`,
          version,
          assetName: `MaD-Firmware-${version}.bin`,
          size: image.length,
          sha256: createHash('sha256').update(image).digest('hex'),
          path: `firmware/MaD-Firmware-${version}.bin`,
          publishedAt: '2026-11-01T00:00:00Z',
          htmlUrl: 'https://example.invalid/release',
          protocolVersion: protocol,
        }],
      };
      const { browser, page, errors } = await newSilPage();
      try {
        page.on('dialog', (d) => d.accept());
        await page.route('**/firmware/manifest.json', (route) =>
          route.fulfill({ contentType: 'application/json', body: JSON.stringify(manifest) }));
        await page.route('**/firmware/MaD-Firmware-*.bin', (route) =>
          route.fulfill({ contentType: 'application/octet-stream', body: image }));
        // Not connectToSil: the old firmware's samples are unreadable to this
        // app, so the session never shows Responding. Its 3-byte refusal of the
        // device-info read predates protocol 3's reason byte, so to this app the
        // read goes unanswered.
        await page.goto(`${APP_URL}#/connect`);
        await press(boardGrantedPort(page), { timeout: 10_000 });
        await page.locator('.dot.connected').waitFor({ timeout: 10_000 });
        await compatBanner(page).and(page.locator('[data-kind="unanswered"]')).waitFor({ timeout: DEVICE_WAIT_MS });
        await press(page.getByTestId('update-firmware'));
        const install = page.getByTestId('install-recommended');
        await install.filter({ hasText: `Install recommended firmware (${version})` }).waitFor({ timeout: DEVICE_WAIT_MS });
        const verdicts = logged(await appLogEntries(page), 'store', 'firmware-compat').map((e) => e.data?.verdict);
        assert(verdicts[0] === 'unanswered', `verdicts ${JSON.stringify(verdicts)}, expected unanswered first`);

        // The session holds the board's one port, and the app never flashes
        // the port its session holds: the operator disconnects, and the
        // Firmware page offers that port, the Prop Plug's, as the target.
        await page.goto(`${APP_URL}#/connect`);
        await press(page.getByRole('button', { name: 'Disconnect' }));
        await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
        // The dot turns on the worker's session-closed event, a few tens of
        // milliseconds before the main thread lets go of the port, and the
        // Firmware page resolves its target once, as it opens: an operator's
        // pace, not the instant the dot turns.
        await waitPageTime(page, 2_000);
        await page.goto(`${APP_URL}#/firmware`);
        await page.getByTestId('flash-target').filter({ hasText: /USB 0403:6015/ })
          .waitFor({ timeout: DEVICE_WAIT_MS });
        assert(
          !boardLog().includes(bootLine(version)),
          `the board already printed ${bootLine(version)} before the flash: the check would prove nothing`,
        );

        const clock = await pageClock(page);
        const hostStart = Date.now();
        const logFrom = boardLog().length;
        await press(install.filter({ hasText: `Install recommended firmware (${version})` }));
        await page.getByTestId('flash-status').filter({ hasText: /Sent .* bytes to the board's flash loader/ })
          .waitFor({ timeout: FLASH_WAIT_MS });
        console.log(
          `  COMPAT-reflash: the recommended ${image.length}-byte image written in ` +
            `${((await clock.elapsed()) / 1000).toFixed(3)} s of board time, ` +
            `${((Date.now() - hostStart) / 1000).toFixed(1)} s of host time`,
        );
        await assertNoReopen(page, 'COMPAT-reflash');
        await awaitBootLine(page, version, logFrom);
        console.log(
          `  COMPAT-reflash: the board printed ${bootLine(version)} ` +
            `${((await clock.elapsed()) / 1000).toFixed(3)} s of board time after Install`,
        );
        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally {
        await browser.close();
      }
    },
  },

  // M13-home-endpoint runs LAST. Homing redefines the machine's position at
  // the upper travel limit switch (25 mm there, 30 mm where it comes to
  // rest), so afterwards machine 0 lies beyond that limit, where the firmware
  // lets no move go. On a board the scenarios share (make e2e without
  // BOARD_PER_SCENARIO=1), every scenario after it would fail in zeroLength,
  // which jogs back to machine 0. CI and the nightly give each scenario a
  // board of its own, where the order makes no difference.
  {
    id: 'M13-home-endpoint',
    name: 'M13 homing lands on its commanded position (live stream)',
    async run() {
      const { browser, page, errors } = await newSilPage();
      try {
        await connectToSil(page);
        await page.goto(`${APP_URL}#/control`);
        await page.getByRole('button', { name: /Home/ }).waitFor({ timeout: DEVICE_WAIT_MS });
        await page.getByText(/Motion: (enabled|disabled)/).waitFor({ timeout: DEVICE_WAIT_MS });
        await enableMotion(page);

        const live = () => page.evaluate(() => globalThis.__madLive?.latest() ?? null);
        const before = await live();
        assert(before, 'the live sample ring is exposed (dev build)');
        await press(page.getByRole('button', { name: 'Home' }));

        // Wait for the seek to actually START before waiting for it to finish.
        // awaitRest on its own returns immediately: the axis is still at rest
        // from before the click, which reads as "settled" and hands back the
        // pre-home position — 30 mm from where homing ends.
        const moveClock = await pageClock(page);
        let moving = false;
        while ((await moveClock.elapsed()) < DEVICE_WAIT_MS) {
          const now = await live();
          if (now && Math.abs(now.machinePosition - before.machinePosition) > 10) { moving = true; break; }
          await waitPageTime(page, 100);
        }
        assert(moving, 'homing started moving the axis');
        // Home's setpoint jumps to machine 0 immediately, so "position equals
        // setpoint" is reached long before the gantry stops -- and an exit
        // condition of "within X" makes any later assertion of "within X"
        // vacuous, because the loop can only leave by satisfying it. Waiting
        // for STILLNESS instead keeps the wait and the claim independent: the
        // carriage has to stop moving, and only then is asked where it
        // stopped. It also makes the reported number mean something. The old
        // loop exited on the first sample inside 150 um and reported whatever
        // that happened to be (64 um on CI) -- a fact about the poll interval,
        // not about homing.
        // Two stages, because neither alone is enough. Stillness on its own
        // fires DURING homing: HOME_ENDSTOP calls actuator_stop() and dwells
        // on a timer before backing off, so the carriage genuinely stops on
        // the endstop with the setpoint still 90 mm away. And convergence on
        // its own is what made the old check vacuous -- it exited on "within
        // X" and then asserted "within X".
        //
        // So: wait for a LOOSE convergence to get past the endstop dwell,
        // then wait for stillness, then assert a TIGHT bound. The wait
        // threshold (0.5 mm) and the claim (~1.5 um) are 340x apart, so the
        // assertion can fail without the wait having timed out.
        const settleClock = await pageClock(page);
        let after = null;
        let converged = false;
        let prevMm = NaN;
        let stillTicks = 0;
        while ((await settleClock.elapsed()) < RUN_WAIT_MS) {
          after = await live();
          if (after && Number.isFinite(after.machinePosition) && Number.isFinite(after.machineSetpoint)) {
            if (!converged && Math.abs(after.machinePosition - after.machineSetpoint) < 0.5) {
              converged = true;
            }
            if (converged) {
              if (Number.isFinite(prevMm) && Math.abs(after.machinePosition - prevMm) <= 0.001) {
                if (++stillTicks >= 4) break;
              } else {
                stillTicks = 0;
              }
              prevMm = after.machinePosition;
            }
          }
          await waitPageTime(page, 100);
        }
        assert(after, 'the live stream reported a sample after homing');
        assert(converged, 'homing brought the gantry onto its setpoint');
        assert(stillTicks >= 4, 'the axis came to rest after homing');
        // Homing ends with an ordinary profiled backoff move and app_motion
        // only leaves HOME_BACKOFF on atTarget -- the servo's own "in
        // position", inside its In-Position Window -- so on the ISS it
        // lands exactly as a jog does: measured 0.98 um, against the same
        // bound M13-jog-endpoint uses.
        //
        // The wait is for STILLNESS, not for the bound. That is what stops
        // this being the tautology it was, where the loop exited on "within
        // X" and then checked "within X" and could only fail by timing out.
        const offUm = Math.abs(after.machinePosition - after.machineSetpoint) * 1000;
        const homeTolUm = IN_POSITION_WINDOW_UM * 1.5;
        assert(
          offUm <= homeTolUm,
          `homing parked on its setpoint (off by ${offUm.toFixed(2)} um, tolerance ${homeTolUm.toFixed(2)} um` +
            `, window ${IN_POSITION_WINDOW_UM.toFixed(2)} um)`,
        );
        console.log(`    [manual] home: parked ${offUm.toFixed(2)} um from setpoint at ${(after.machinePosition * 1e6).toFixed(0)} nm`);

        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } finally { await browser.close(); }
    },
  },
];

// The scenarios that need the real machine (E2E_ROUTE=hil): e2e/hil/, each
// recording a verdict per behaviour it covers (e2e/hil/behaviours.json).
// .hil/harness-api.md documents every helper here for the module authors.
const HIL_HELPERS = {
  assert,
  fieldInput,
  seedProfiles,
  readDownloadedCsvSeries,
  readDownloadedCsvStats,
  describeNewestRun,
  runAndDownload,
  startRun,
  storeRunName,
  awaitRunName,
  awaitRunFinished,
  openHistory,
  settleMotion,
  ensureTestIdle,
  awaitRest,
  readoutNum,
  awaitReadoutNear,
  clickReconnect,
  prepareManualControl,
  zeroLength,
  benchMotion,
  benchHealth: getBenchHealth,
  BenchFault,
  stallsSince,
  clearStallAndEnable,
  selectSeeded,
  dismissRebootPrompt,
  appLogEntries,
  awaitLogged,
  assertRecordedMotion,
  machineLimits,
  machine: () => HIL_MACHINE,
  verdicts,
  RUN_WAIT_MS,
  // Rebooting on purpose (e2e/hil-reset.mjs): a connect no longer does.
  reboot: hilReboot,
  rebootCmd,
  awaitBooted,
  armBootMarker,
  bootMarkerGone,
  j1Reset,
  reopenSession,
  sessionState,
  BOOT_LINE,
  // Which image the bench runs: the production build (default) or the debug build.
  HIL_DEBUG_IMAGE,
  NEEDS_DEBUG_IMAGE,
  // The two ports (e2e/fixtures.mjs).
  hilSerialArg,
  assertOnControlPort,
  progBridgeOpens,
  PORT_USB,
  PROG_USB,
  BRIDGE_URL,
  PROG_BRIDGE_URL,
};
scenarios.push(...regressionScenarios(HIL_HELPERS));
scenarios.push(...hilScenarios(HIL_HELPERS).map((s) => ({ ...s, hilOnly: true })));

/**
 * The board's Chrome still answers DevTools. Asked a few seconds after the
 * failure: a run the node stops takes Chrome down with it, just after the
 * scenario sees its page go.
 */
async function boardAlive() {
  await new Promise((r) => setTimeout(r, 3000));
  try {
    const res = await fetch(new URL('/json/version', CDP_URL), { signal: AbortSignal.timeout(10_000) });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * The real machine, as the suite found it (E2E_ROUTE=hil): its firmware, its
 * saved profile, and the constants the motion scenarios take from it.
 */
const HIL_MACHINE = { firmware: null, protocol: null, config: null };

/** The behaviours each existing scenario covers on the real machine (e2e/hil/behaviours.json). */
const BEHAVIOURS_BY_SCENARIO = (() => {
  const rows = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'hil', 'behaviours.json'), 'utf8'));
  const map = new Map();
  for (const b of rows) {
    if (!b.scenario || b.scenario.startsWith('NEW:')) continue;
    for (const id of b.scenario.split(/[,;]\s*/)) {
      if (!map.has(id)) map.set(id, []);
      map.get(id).push(b.id);
    }
  }
  return map;
})();

/**
 * The programming bridge's log (tools/hw-ws-bridge.mjs on J1), where each
 * open it made is a line: E2E_PROG_BRIDGE_LOG, else the bench's
 * .hil/logs/bridge-prog.log beside this worktree, when there is one.
 */
const PROG_BRIDGE_LOG = (() => {
  if (process.env.E2E_PROG_BRIDGE_LOG) return process.env.E2E_PROG_BRIDGE_LOG;
  const bench = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '.hil', 'logs', 'bridge-prog.log');
  return existsSync(bench) ? bench : '';
})();

/**
 * How many times the programming bridge has opened J1 (and so reset the P2)
 * since it started, from its log; null without the log. Compare a count
 * before and after a step to see whether anything opened J1.
 */
function progBridgeOpens() {
  if (!PROG_BRIDGE_LOG) return null;
  try {
    return (readFileSync(PROG_BRIDGE_LOG, 'utf8').match(/client connected; opening serial/g) ?? []).length;
  } catch {
    return null;
  }
}

/** The machine's motion limits (HIL), or null where the suite does not know them. */
function machineLimits() {
  const c = HIL_MACHINE.config;
  if (!c) return null;
  return { maxVelMmS: Number(c['Velocity Max (mm/s)']), maxAccelMmS2: Number(c['Acceleration Max (mm/s^2)']) };
}

/**
 * Connect once through the Connect screen (the control port), read what the
 * machine is, and refuse a run on a machine that would measure something
 * else: another firmware than E2E_HIL_FIRMWARE, one that does not speak this
 * app's protocol, or one that faults at rest (every scenario after would
 * fail on that fault, not on what it checks). Then put the bench's own
 * profile (E2E_HIL_PROFILE) on it, with the reboot that loads it and a
 * read-back after the reboot.
 */
async function hilPreflight() {
  const { browser, page } = await newSilPage();
  try {
    await connectToSil(page);
    await page.goto(`${APP_URL}#/control`);
    const faultBadge = page.locator('span.badge', { hasText: /^Fault: / });
    await page.getByText(/^Motion: (enabled|disabled)$/).waitFor({ timeout: DEVICE_WAIT_MS });
    const seen = await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      for (let i = 0; i < 50 && !useStore.getState().config; i++) await new Promise((r) => setTimeout(r, 100));
      const st = useStore.getState();
      return {
        config: st.config,
        firmware: st.firmwareVersion ?? null,
        compat: st.firmwareCompat?.kind ?? null,
        deviceProtocol: st.deviceProtocol ?? null,
      };
    });
    // The firmware the run expects (E2E_HIL_FIRMWARE): a scenario that
    // flashes another image puts this one back, and a run that finds the
    // bench on something else would measure that instead.
    const wantFw = process.env.E2E_HIL_FIRMWARE;
    if (wantFw && seen.firmware !== wantFw) {
      throw new Error(
        `the bench runs firmware ${seen.firmware}, not ${wantFw}: flash it back first over the programming ` +
          `port (.hil/flash-bench.sh ${wantFw}, or BRIDGE_URL=${PROG_BRIDGE_URL} MAD_FIRMWARE=<image> node e2e/hw-flash.mjs)`,
      );
    }
    // It speaks this app's protocol: the Firmware page says so, and no
    // compatibility banner stands over the screens.
    await page.goto(`${APP_URL}#/firmware`);
    const proto = ((await page.getByTestId('fw-protocol').textContent()) ?? '').replace(/\s+/g, ' ').trim();
    const appProto = await page.evaluate(async () => (await import('/src/protocol/generated/protoemb.ts')).PROTOCOL_VERSION);
    if (proto !== `${appProto} · this app speaks ${appProto}` || seen.compat !== 'ok') {
      throw new Error(`the bench's firmware does not speak this app's protocol: Firmware reads '${proto}', verdict ${seen.compat}`);
    }
    if (await page.getByTestId('firmware-compat').count()) {
      throw new Error(`a compatibility banner is up: ${await page.getByTestId('firmware-compat').textContent()}`);
    }
    await page.goto(`${APP_URL}#/control`);
    await faultBadge.waitFor({ timeout: DEVICE_WAIT_MS });
    HIL_MACHINE.firmware = seen.firmware;
    HIL_MACHINE.protocol = seen.deviceProtocol;
    HIL_MACHINE.config = seen.config;
    // The bench's own profile (E2E_HIL_PROFILE, a file hil-profile.mjs --save
    // wrote): every run starts from it and is put back to it, whatever an
    // earlier run left on the card. Written, it needs the reboot that loads
    // it, and the read-back after it.
    if (process.env.E2E_HIL_PROFILE) {
      const want = JSON.parse(readFileSync(process.env.E2E_HIL_PROFILE, 'utf8'));
      const off = profileDiff(want, seen.config);
      if (off.length) {
        console.log(`HIL: the machine's profile differs from ${process.env.E2E_HIL_PROFILE} (${off.join(', ')}); writing it`);
        HIL_MACHINE.config = await writeProfile(page, want);
        console.log(`HIL: profile written and loaded by a reboot (${HIL_MACHINE.config.__reboot?.used})`);
      } else {
        HIL_MACHINE.config = want;
      }
    }
    await page.goto(`${APP_URL}#/control`);
    await faultBadge.waitFor({ timeout: DEVICE_WAIT_MS });
    // A machine just reset reports COG for its first poll (its cogs still starting): give it the next one.
    await page.getByText('Fault: NONE', { exact: true }).waitFor({ timeout: 2500 }).catch(() => {});
    let fault = ((await faultBadge.textContent()) ?? '').trim();
    if (fault !== 'Fault: NONE') {
      // A connect no longer reboots: a fault an earlier run latched (a stall,
      // the encoder clamp) is still there. Judge the machine after a boot.
      const booted = await hilReboot(page);
      console.log(`HIL: the machine faulted at rest (${fault}); rebooted it (${booted.used})`);
      await page.goto(`${APP_URL}#/control`);
      await faultBadge.waitFor({ timeout: DEVICE_WAIT_MS });
      await waitPageTime(page, 1500);
      fault = ((await faultBadge.textContent()) ?? '').trim();
    }
    const enc = Number(HIL_MACHINE.config?.['Encoder (step/mm)']);
    if (!(enc > 0)) throw new Error(`the machine's profile has no encoder steps/mm (${JSON.stringify(seen.config)})`);
    SIL_ENCODER_STEPS_PER_MM = enc;
    IN_POSITION_WINDOW_UM = inPosition(HIL_MACHINE.config).windowUm;
    console.log(
      `HIL: firmware ${seen.firmware} (protocol ${seen.deviceProtocol}), profile "${HIL_MACHINE.config?.Name}", encoder ${enc}/mm ` +
        `(In-Position Window ${IN_POSITION_WINDOW_UM.toFixed(2)} um, Settling Time ${inPosition(HIL_MACHINE.config).settlingMs} ms), servo ${HIL_MACHINE.config?.['Servo (step/mm)']}/mm, ${fault}`,
    );
    if (fault !== 'Fault: NONE') throw new Error(`the machine faults at rest (${fault}); fix the bench first`);
    // The bench motor's health, graded once for the run (E2E_HIL_BENCH_PROBE=0 skips it).
    if (process.env.E2E_HIL_BENCH_PROBE !== '0') {
      const health = await benchMotion(page);
      setBenchHealth(health);
      console.log(`HIL: bench motion ${health.note}`);
      if (health.degraded) {
        console.log('HIL: the bench motor does not track: a person must check the drive and motor before motion verdicts mean anything');
      }
    }
  } finally {
    await browser.close();
  }
}

async function main() {
  // BUNDLE-live named without the bundle would be a skip, and a run that
  // asked for it would pass having checked nothing: refuse.
  if (!APP_IS_BUNDLE && (process.env.SCENARIOS || '').split(',').some((x) => x.trim() === 'BUNDLE-live')) {
    console.error('✗ BUNDLE-live needs the built bundle: SIL/scripts/board-route.sh with APP_DIST (see its header).');
    process.exit(2);
  }
  // `--list`: the ids SCENARIOS selects (all of them without it), in the
  // suite's order, one a line: FW-ISS only on the ROM board, FW1 only on the
  // reflash board, BUNDLE-live only
  // on the built bundle, the real machine's own (`hilOnly`) only with
  // E2E_ROUTE=hil, and each left out otherwise. What this board cannot
  // run is left out too, and said on stderr with why. `--board-free` lists
  // only the scenarios that need no board. `--cannot` lists only those the
  // project cannot run (`PROJECT_CANNOT`), whatever the route. `--moves`
  // lists only the scenarios that move the carriage (`MOVES`) that the
  // project can run: the set `make e2e-motion` runs on mad-cosim.toml.
  // `--no-moves` leaves those out: the rest, which the nightly's suite job
  // runs beside its motion jobs.
  // SIL/scripts/board-route.sh runs them one board each from this.
  if (process.argv.includes('--list')) {
    const only = process.env.SCENARIOS ? new Set(process.env.SCENARIOS.split(',').map((x) => x.trim())) : null;
    const boardFreeOnly = process.argv.includes('--board-free');
    const cannotOnly = process.argv.includes('--cannot');
    const movesOnly = process.argv.includes('--moves');
    const noMoves = process.argv.includes('--no-moves');
    for (const s of scenarios) {
      if (
        onThisBoard(s.id) &&
        (!s.hilOnly || HIL) &&
        (s.id !== 'BUNDLE-live' || APP_IS_BUNDLE) &&
        (!only || only.has(s.id)) &&
        (!boardFreeOnly || boardFree(s.id)) &&
        (!noMoves || !MOVES.has(s.id))
      ) {
        if (cannotOnly) {
          if (PROJECT_CANNOT.has(s.id)) console.log(s.id);
        } else if (movesOnly) {
          if (MOVES.has(s.id) && !PROJECT_CANNOT.has(s.id)) console.log(s.id);
        } else if (wrongFirmware(s.id)) {
          if (!boardFreeOnly) console.error(`  ~ ${s.id}: skipped (${wrongFirmware(s.id)})`);
        } else if (cannot(s.id)) {
          if (!boardFreeOnly) console.error(`  ~ ${s.id}: skipped (${cannot(s.id)})`);
        } else console.log(s.id);
      }
    }
    return;
  }
  // Fail fast with guidance if the dev server isn't up.
  try {
    const res = await fetch(APP_URL_HOST);
    if (!res.ok) throw new Error(String(res.status));
  } catch {
    console.error(
      `✗ App not reachable at ${APP_URL_HOST}. Start: npm run dev${
        BOARD ? ' (and the board: cd SIL && make e2e-emulator, CDP_URL its DevTools URL)' : ''
      }.`,
    );
    process.exit(2);
  }

  // Ids address scenarios — in SCENARIOS, in smoke-ids.txt, and in every failure
  // report — so a duplicate silently runs two different scenarios under one
  // name. That happened: the firmware-flash scenario shared `G1` with the
  // run-start one, so a smoke list naming `G1` ran both and the report showed
  // two lines with the same id.
  const duplicates = scenarios
    .map((s) => s.id)
    .filter((id, i, all) => all.indexOf(id) !== i);
  if (duplicates.length) {
    console.error(`✗ duplicate scenario ids: ${[...new Set(duplicates)].join(', ')}`);
    process.exit(2);
  }

  // SCENARIOS="F1+F2,F7" npm run e2e — run a subset (exact ids, comma-separated).
  const only = process.env.SCENARIOS
    ? new Set(process.env.SCENARIOS.split(',').map((s) => s.trim()))
    : null;
  const selected = only ? scenarios.filter((s) => only.has(s.id)) : scenarios;

  // A misspelled or renamed id would otherwise just shrink the run — the suite
  // still reports "N/N passed" and nothing says the scenario never ran.
  if (only) {
    const known = new Set(scenarios.map((s) => s.id));
    const unknown = [...only].filter((id) => !known.has(id));
    if (unknown.length) {
      console.error(`✗ SCENARIOS names ids that do not exist: ${unknown.join(', ')}`);
      for (const f of hilImportFailures) {
        console.error(`  (they may be ${f.file}'s, which did not load: ${f.message})`);
      }
      process.exit(2);
    }
  }

  // Without the board, a board scenario has nothing valid to run against
  // (the WS bridge's fake serial is the hardware harness's, in real time).
  // Named explicitly, that is an error; in a whole-suite run, a skip that
  // says so.
  if (!DEVICE && only) {
    const needBoard = [...only].filter((id) => !BOARD_FREE.has(id));
    if (needBoard.length) {
      console.error(
        `✗ ${needBoard.join(', ')} touch the board: set CDP_URL to the DevTools URL of ` +
          'the board\'s run (cd SIL && make e2e-emulator), or run `make e2e` in SIL/.',
      );
      process.exit(2);
    }
  }

  if (HIL && selected.some((s) => !BOARD_FREE.has(s.id))) await hilPreflight();

  let pass = 0;
  const failures = [];
  const timings = [];
  let skipped = 0;
  for (const s of selected) {
    // The ROM board (E2E_BOARD=rom: mad-serial-boot-cosim.toml, the mask
    // ROM's serial boot on J1) runs FW-ISS and nothing else, the reflash
    // board (E2E_BOARD=reflash: mad-reflash-cosim.toml) FW1 and
    // COMPAT-reflash and nothing else; the firmware's board runs everything
    // else.
    if ((BOARD || HIL) && !onThisBoard(s.id) && !boardFree(s.id)) {
      const needs = ONLY_ON.get(s.id) ?? 'firmware';
      console.log(`  ~ ${s.id}: skipped (needs the ${needs} board: ${MAKE_FOR[needs]})`);
      skipped += 1;
      continue;
    }
    if (s.id === 'BUNDLE-live' && !APP_IS_BUNDLE) {
      console.log(`  ~ ${s.id}: skipped (needs the built bundle: board-route.sh with APP_DIST)`);
      skipped += 1;
      continue;
    }
    if (s.hilOnly && !HIL) {
      console.log(`  ~ ${s.id}: skipped (runs on the real machine: E2E_ROUTE=hil)`);
      skipped += 1;
      continue;
    }
    if (cannot(s.id)) {
      console.log(`  ~ ${s.id}: skipped (${cannot(s.id)})`);
      skipped += 1;
      continue;
    }
    if (DEVICE && wrongFirmware(s.id)) {
      console.log(`  ~ ${s.id}: skipped (${wrongFirmware(s.id)})`);
      skipped += 1;
      continue;
    }
    if (!BOARD && s.id === 'FW-ISS') {
      console.log(`  ~ ${s.id}: skipped (needs the ROM board: make e2e-rom)`);
      skipped += 1;
      continue;
    }
    if (!DEVICE && !BOARD_FREE.has(s.id)) {
      console.log(`  ~ ${s.id}: skipped (touches the board; set CDP_URL, or E2E_ROUTE=hil for the real machine)`);
      skipped += 1;
      continue;
    }
    process.stdout.write(`• ${s.id} ${s.name} … `);
    setCurrentScenario(s.id);
    runningId = s.id;
    takePageTime();
    const started = Date.now();
    let verdict = 'pass';
    // HIL: J1 is opened (the P2 reset) only by a scenario that says it may
    // (`opensProgrammingPort`: it flashes, or resets through J1 on purpose).
    const progBefore = HIL ? progBridgeOpens() : null;
    try {
      // eslint-disable-next-line no-await-in-loop
      await s.run();
      const progOpened = progBefore === null ? 0 : (progBridgeOpens() ?? progBefore) - progBefore;
      if (progOpened > 0 && !s.opensProgrammingPort && !boardFree(s.id)) {
        throw new Error(
          `HARNESS: the programming port (J1) was opened ${progOpened} time(s), resetting the machine, ` +
            'by a scenario that does not flash or reset through J1 (set opensProgrammingPort: true if it should)',
        );
      }
      pass += 1;
    } catch (err) {
      verdict = 'FAIL';
      failures.push(`${s.id} ${s.name}: ${err.message}`);
      // Every failure carries the app's merged main+worker log, so a red CI run
      // is diagnosable without reproducing it locally.
      // eslint-disable-next-line no-await-in-loop
      await dumpFailureArtifacts(s.id, err).catch(() => {});
      // Leave the machine idle for the next scenario. Without this one hung run
      // cascades: the firmware keeps reporting testRunning, the app keeps the
      // jog and speed controls gated, and every later scenario fails on a
      // disabled field rather than on whatever it was testing.
      // On the board route a failure can be the board itself stopping: the
      // emulator ends the run when its chrome-cdp fails (a grant that stuck,
      // a crashed page), and Chrome goes with it. Every later scenario would
      // then fail on the connection, saying nothing; stop and say so.
      // eslint-disable-next-line no-await-in-loop
      if (BOARD && !(await boardAlive())) {
        const left = selected.length - selected.indexOf(s) - 1;
        console.log(
          `\n✗ the board is gone (nothing answers at ${CDP_URL}): the board's run stopped, and its ` +
            `log says why. ${left} scenario${left === 1 ? '' : 's'} not run.`,
        );
        failures.push(`the board stopped during ${s.id}; ${left} scenarios not run`);
        timings.push({ id: s.id, verdict, hostS: (Date.now() - started) / 1000, boardS: null });
        break;
      }
      // HIL: the control port never reboots the machine, so a failure's state
      // (motion on, a stuck test, a hung protocol cog, a latched stall) would
      // carry into the next scenario: reboot it, through J1 if the protocol
      // no longer answers.
      if (HIL) {
        // eslint-disable-next-line no-await-in-loop
        const did = await hilRecover();
        console.log(`    HIL recovery: ${did}`);
      } else {
        // eslint-disable-next-line no-await-in-loop
        await recoverMachine().catch(() => {});
      }
    }
    // Host time is reported, never asserted. Page time is the time the
    // scenario's pages lived: the board's on the board route.
    // A board-free scenario's host Chrome keeps host time: no board time.
    if (HIL && !s.hilOnly && BEHAVIOURS_BY_SCENARIO.has(s.id)) {
      const why = verdict === 'pass' ? '' : failures[failures.length - 1] ?? '';
      recordScenario(s.id, BEHAVIOURS_BY_SCENARIO.get(s.id), verdict === 'pass' ? 'PASS' : 'FAIL', why);
    }
    // HIL: whatever a passing scenario left (motion on, a test still
    // running) is put safe before the next, which a connect no longer does.
    if (HIL && verdict === 'pass' && !boardFree(s.id)) {
      // eslint-disable-next-line no-await-in-loop
      const left = await hilSettle();
      if (left) console.log(`\n    HIL settle: ${left}`);
    }
    const hostS = (Date.now() - started) / 1000;
    const boardS = BOARD && !boardFree(s.id) ? takePageTime() / 1000 : null;
    timings.push({ id: s.id, verdict, hostS, boardS });
    console.log(
      `${verdict === 'pass' ? '✅' : '❌'}  (host ${hostS.toFixed(1)} s` +
        `${boardS === null ? '' : `, board ${boardS.toFixed(3)} s`})`,
    );
    if (!BOARD) {
      // Settle: let the previous client fully release the bridge before the
      // next connects. (On the board route each page waits a few slices of
      // the board's time before it starts; see newSilPage.)
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 800));
    }
  }

  // The real machine's profile outlives the run: put back whatever a
  // scenario left changed, with the reboot that loads it (writeProfile). A
  // scenario can leave its edit in RAM only (written, not rebooted) or on
  // the card only (rebooted into it): both read differently from the bench's
  // profile after a reboot, so reboot first and compare what the machine
  // loads.
  if (HIL && HIL_MACHINE.config) {
    try {
      const now = await withMachine(async (page) => {
        await hilReboot(page);
        return readProfile(page);
      });
      const changed = profileDiff(HIL_MACHINE.config, now);
      if (changed.length) {
        console.log(`HIL: restoring the machine's profile (${changed.join(', ')} changed)`);
        await withMachine((page) => writeProfile(page, HIL_MACHINE.config));
      }
    } catch (err) {
      failures.push(`HIL: could not restore the machine's profile: ${err.message}`);
    }
  }

  // One line per scenario, for a CI log or a table.
  if (process.env.E2E_TIMINGS) {
    writeFileSync(
      process.env.E2E_TIMINGS,
      JSON.stringify({ board: BOARD, hil: HIL ? HIL_MACHINE : null, timings, failures }, null, 2),
    );
  }

  console.log(`\n${pass}/${selected.length - skipped} scenarios passed${skipped ? `, ${skipped} skipped` : ''}${only ? ' (filtered)' : ''}`);
  if (selected.length > 0 && skipped === selected.length) {
    console.log('✗ every scenario selected was skipped: this run checked nothing');
    process.exit(1);
  }
  if (failures.length) {
    console.log('\nFailures:');
    for (const f of failures) console.log(`  - ${f}`);
    process.exit(1);
  }
  console.log('✅ E2E seed suite green');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
