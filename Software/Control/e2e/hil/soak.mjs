/**
 * HIL-SOAK: the machine left running for ten minutes and pushed at its
 * limits, with monitors on the whole time. e2e/hil/behaviours.json holds each
 * behaviour's claim.
 *
 * Two scenarios, each under six minutes of bench time, one page each. The
 * control port has no reset line (a connect is not a reboot), so each
 * scenario boots the machine on purpose:
 *
 *   HIL-SOAK    opens the programming port J1 first (its DTR resets the P2)
 *               and keeps it open at 230400 for the whole scenario (the
 *               debug build's log; the production image's silence); then a
 *               full-speed program
 *               (twelve 40 mm legs at Velocity Max and Acceleration Max, a
 *               20 s cruise, a waveform near both limits) run and downloaded;
 *               the link made to lose a sample poll and a state poll under a
 *               pending write, and to swallow a write; a config Read and a jog
 *               issued together; then 1 mm jogs, config Reads and idle time
 *               until the scenario has soaked ~5.6 min.
 *   HIL-SOAK-2  two machine-profile writes through Settings, each rebooted
 *               into from the Reboot needed prompt (what replaced the
 *               firmware's 'Machine profile saved…' toast), before its monitor
 *               starts; a 60 s recorded test; Run pressed the moment the app
 *               allows after it completes; the largest run downloaded the
 *               moment the second test completes; Enable and a 1 mm jog; a
 *               test aborted by a disable, one stopped by its sample limit;
 *               toast probes; a synthetic wrapped recording; then more soak
 *               until the two scenarios have soaked ten minutes.
 *
 * The monitors (soak-page.mjs) run in each page the whole time: every state
 * frame's fault, Control's Fault badge every 100 ms, the gap between live
 * samples, every notification and toast, and the app log entries a verdict
 * reads. The ten-minute behaviours and the suite-wide ones are judged on what
 * both scenarios saw, by whichever of them runs last in this run (select both:
 * SCENARIOS=HIL-SOAK,HIL-SOAK-2). Selected alone, a scenario judges them on
 * its own half, and a soak shorter than ten minutes fails saying so.
 *
 * The programs are in main's format: absolute positions in the sample frame
 * (the gauge zeroed at machine 0 first), a sine as one cycle from rest per
 * move with cycles as the set's executions. Their samples' Max force (4.5 N)
 * is under the bench's 5 N Tensile Force Max, so the runner's pre-run check
 * asks 'Run past the limits?' only for the run meant to hit its sample limit.
 *
 * E2E_SOAK_MIN (default 10) sets the soak target in minutes, for a quicker
 * look while changing this file; the ten-minute verdicts still need ten.
 */
/* global window, document, navigator, performance, process, setTimeout, console, location, Buffer, URL */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { newSilPage, connectToSil, press, enableMotion, APP_URL, BRIDGE_URL, DEVICE_WAIT_MS, OPFS_DIR, PROG_BRIDGE_URL } from '../fixtures.mjs';
import { profileDiff, readProfile } from '../hil-profile.mjs';
import { BOOT_LINE, J1_LOG_BAUD, J1_BOOT_MS, HIL_DEBUG_IMAGE, assertNoDebugLog } from '../hil-reset.mjs';
import { linTo, sine, writeConfigUI, awaitRebootNotice, writeAndReboot } from './limits-lib.mjs';
import {
  installSoakTap,
  startMonitor,
  readMonitor,
  stopMonitor,
  markMonitor,
  pageWall,
  loseNext,
  resetMotionPeaks,
  awaitNote,
  loggedSince,
  DEBUG_TEXT,
} from './soak-page.mjs';

const ID1 = 'HIL-SOAK';
const ID2 = 'HIL-SOAK-2';
const MINE = [ID1, ID2];

/** Who answers for which behaviour. AGGREGATE: judged on both scenarios, by the last one to run. */
const OWN = {
  [ID1]: ['HIL-FAULT-14'],
  [ID2]: ['HIL-WDOG-01', 'HIL-WDOG-02', 'HIL-REC-13'],
};
const AGGREGATE = ['HIL-FAULT-01', 'HIL-FAULT-15', 'HIL-PROTO-04', 'HIL-REC-10', 'HIL-NOTIF-02', 'HIL-NOTIF-03', 'HIL-DIAG-11'];

const SOAK_MIN = Number(process.env.E2E_SOAK_MIN || 10);
/** Scenario 1 soaks to this much monitored time; scenario 2 tops the total up past SOAK_MIN. */
const SOAK1_MS = Math.min(5.6, SOAK_MIN * 0.56) * 60_000;
const SCENARIO_CAP_MS = 5.8 * 60_000;

/** FaultedReason as the wire numbers it (Protocol/MaDProtocol.yaml; app_control.h). */
const FAULT_NAMES = [
  'NONE', 'COG', 'WATCHDOG', 'ESD_POWER', 'ESD_SWITCH', 'ESD_UPPER', 'ESD_LOWER',
  'SERVO_COMMUNICATION', 'FORCE_GAUGE_COMMUNICATION', 'SERVO_STALL', 'FORCE_OVERLOAD', 'SERVO_SETTLING_TIMEOUT',
];
const faultName = (n) => FAULT_NAMES[n] ?? String(n);
const SERVO_STALL = 9;
/**
 * The stall guard (dev_servo.c, DEV_SERVO_STALL_*_UM and stallBandTicks): it
 * latches SERVO_STALL when the encoder is more than 1 mm from the commanded
 * position for 500 ms, more than 2 mm at once, or covers under a quarter of a
 * millimetre of travel.
 */
const STALL_BAND_MM = 1;
const STALL_BAND_MS = 500;
const STALL_CEILING_MM = 2;
const STALL_TRAVEL_MM = 1;
const TERMINAL = /^(Test Complete!|Test aborted: |Test refused: |Test stopped: )/;
const PROBE = 'SOAK-PROBE';
const ARTIFACTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'artifacts');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msg = (err) => (err instanceof Error ? err.message : String(err));
const f1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : String(x));
const f2 = (x) => (Number.isFinite(x) ? x.toFixed(2) : String(x));
const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : String(x));
const ms0 = (x) => (Number.isFinite(x) ? `${Math.round(x)} ms` : String(x));

// ── Motion programs (main's format) ─────────────────────────────────────────

/** Max force 4.5 N: under the bench's 5 N Tensile Force Max, far above the |1.18 N| its load cell reads at rest. */
const SAMPLE = { serial: 'Soak-Sample', maxForce: 4.5, maxVelocity: 30, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 };
/** HIL-SOAK-2's sample-limit run: stopped once the sample has moved 3 mm. */
const SHORT_SAMPLE = { ...SAMPLE, serial: 'Soak-Short', maxDisplacement: 3 };

/**
 * HIL-FAULT-14's program, from the gauge zeroed at machine 0. The bench's
 * Velocity Max is 30 mm/s and its Acceleration Max 200 mm/s^2. Twelve 40 mm
 * legs (eleven reversals), each cruising ~1.2 s at Velocity Max, which is
 * more than twice the stall band's 500 ms (dev_servo.c). A 20 s cruise has to
 * be slow here: every move stays within 60 mm of the start, so it is 40 mm at
 * 2 mm/s. Six cycles of a 4 mm, 1 Hz sine (from rest at 0 up to 8 mm and
 * back, main's G123) peak at 25.1 mm/s and 158 mm/s^2, inside both limits (a
 * waveform past either is refused). ~46 s.
 */
const FULL_SPEED = {
  name: 'Soak-FullSpeed',
  sets: [
    { name: 'Reversals', executions: 6, moves: [linTo(40, 30), linTo(0, 30)] },
    { name: 'Cruise', executions: 1, moves: [linTo(40, 2), linTo(0, 30)] },
    { name: 'Wave', executions: 6, moves: [sine(4, 1)] },
  ],
};
/** HIL-WDOG-01's 60 s recorded test: three 10 mm out-and-backs at 1 mm/s from 0. */
const SIXTY = { name: 'Soak-Sixty', sets: [{ name: 'Set', executions: 3, moves: [linTo(10, 1), linTo(0, 1)] }] };
/** The test started straight after SIXTY completes (at 0): 4 s (past the 1 Hz state poll). */
const AFTER = { name: 'Soak-After', moves: [linTo(4, 1)] };
/** Aborted by a disable ~1.5 s in: to 20 mm at 2 mm/s would take ~8 s from where it starts. */
const ABORT = { name: 'Soak-Abort', moves: [linTo(20, 2)] };
/** From a gauge zeroed where ABORT stopped: stopped by SHORT_SAMPLE's 3 mm limit about 3 s in. */
const LIMIT = { name: 'Soak-Limit', moves: [linTo(10, 1)] };

// ── Shared between the two scenarios of one run ─────────────────────────────

/** What each scenario's page saw, for the behaviours judged on both. */
const AGG = {
  parts: [], runs: [], induced: null, probes: null, writes: null, j1: null, jogs: 0, reads: 0, readMaxMs: 0, soakFailures: [], problems: [],
  /** A SERVO_STALL the recording shows was real (the motor fell behind): { scenario, from, until, evidence }. */
  trueStall: null,
};
/** Each scenario's timeout counters when its monitor started (timeoutBase). */
const BASES = {};
/** Behaviours that have their verdict this run. */
const GIVEN = new Set();

/** The last of this module's scenarios this run selects: it judges the AGGREGATE behaviours. */
function lastSelected() {
  const only = process.env.SCENARIOS ? new Set(process.env.SCENARIOS.split(',').map((s) => s.trim())) : null;
  const sel = MINE.filter((id) => !only || only.has(id));
  return sel[sel.length - 1];
}

/** H.verdicts held to one verdict per behaviour per run. */
function ledger(v) {
  const mark = (id) => {
    if (GIVEN.has(id)) throw new Error(`${id} was given two verdicts`);
    GIVEN.add(id);
  };
  return {
    check: (id, fn) => (mark(id), v.check(id, fn)),
    pass: (id, n) => (mark(id), v.pass(id, n)),
    fail: (id, n) => (mark(id), v.fail(id, n)),
    blocked: (id, n) => (mark(id), v.blocked(id, n)),
    benchLimit: (id, n) => (mark(id), v.benchLimit(id, n)),
    given: (id) => GIVEN.has(id),
  };
}

// ── The app ─────────────────────────────────────────────────────────────────

const runner = (page) => page.locator('.panel', { has: page.getByRole('heading', { name: 'New test' }) });

/**
 * Open `route` through About: a goto to the route the page is already on does
 * not remount it, and the runner and Test runs read the data folder on mount.
 */
async function remount(page, route) {
  await page.goto(`${APP_URL}#/about`);
  await page.goto(`${APP_URL}#/${route}`);
}

/** Control, its New test runner listing what the data folder holds now. */
async function openRunner(page) {
  await remount(page, 'control');
  await runner(page).locator('select').first().waitFor({ timeout: DEVICE_WAIT_MS });
}

const runIndex = (page) =>
  page.evaluate(async (dirName) => {
    try {
      const root = await navigator.storage.getDirectory();
      const dir = await (await root.getDirectoryHandle(dirName)).getDirectoryHandle('testRuns');
      return JSON.parse(await (await (await dir.getFileHandle('index.json')).getFile()).text());
    } catch {
      return [];
    }
  }, OPFS_DIR);

const runFile = (page, name, ext) =>
  page.evaluate(
    async ({ dirName, file, json }) => {
      try {
        const root = await navigator.storage.getDirectory();
        const dir = await (await root.getDirectoryHandle(dirName)).getDirectoryHandle('testRuns');
        const text = await (await (await dir.getFileHandle(file)).getFile()).text();
        return json ? JSON.parse(text) : text;
      } catch {
        return null;
      }
    },
    { dirName: OPFS_DIR, file: `${name}.${ext}`, json: ext === 'json' },
  );

const rowOf = (page, name) =>
  page.locator('tbody tr').filter({ has: page.locator('td:first-child', { hasText: new RegExp(`^\\s*${name}\\s*$`) }) });

async function waitUntil(fn, { timeoutMs, pollMs = 100, what }) {
  const t0 = Date.now();
  for (;;) {
    const out = await fn();
    if (out) return out;
    if (Date.now() - t0 >= timeoutMs) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await sleep(pollMs);
  }
}

/** Choose the saved sample and motion profiles by name. */
async function choose(page, sampleSerial, motionName) {
  const sel = runner(page).locator('select');
  await sel.nth(0).locator(`option[value="s-${sampleSerial}"]`).waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
  await sel.nth(0).selectOption({ value: `s-${sampleSerial}` });
  await sel.nth(1).locator(`option[value="m-${motionName}"]`).waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
  await sel.nth(1).selectOption({ value: `m-${motionName}` });
}

/** The newest run's name once it is not `before`. */
async function newestRunAfter(page, before) {
  return waitUntil(
    async () => {
      const top = (await runIndex(page))[0]?.testName ?? null;
      return top && top !== before ? top : null;
    },
    { timeoutMs: 15_000, what: 'a new run record' },
  );
}

/**
 * Press Run for `motionName` and return the run (`started`: the runner said
 * so). When the pre-run check asks 'Run past the limits?', Run anyway is
 * pressed and the run's time starts there (`dialog` lists what it asked).
 */
async function startRun(page, scenario, sampleSerial, motionName) {
  await choose(page, sampleSerial, motionName);
  const before = (await runIndex(page))[0]?.testName ?? null;
  let clickAt = await markMonitor(page, 'run-click', { motion: motionName });
  await press(page.getByTestId('run-test'));
  const anyway = page.getByTestId('run-anyway');
  let dialog = null;
  if (await anyway.waitFor({ timeout: 1500 }).then(() => true, () => false)) {
    dialog = await page.locator('.limit-confirm-list li').allTextContents();
    clickAt = await markMonitor(page, 'run-anyway-click', { motion: motionName });
    await press(anyway);
  }
  const name = await newestRunAfter(page, before);
  const started = await runner(page)
    .getByText(`Test ${name} started.`)
    .waitFor({ timeout: DEVICE_WAIT_MS })
    .then(() => true, () => false);
  const run = { scenario, name, motion: motionName, clickAt, started, dialog };
  AGG.runs.push(run);
  return run;
}

/** Live samples flowing again (the last one under 150 ms old, twice 0.5 s apart), up to `ms`. Returns how long it took. */
async function awaitLinkQuiet(page, ms = 15_000) {
  const t0 = Date.now();
  let good = 0;
  while (Date.now() - t0 < ms && good < 2) {
    const age = await page.evaluate(() => performance.timeOrigin + performance.now() - (window.__soak?.samples.lastAt ?? 0));
    good = age < 150 ? good + 1 : 0;
    await sleep(500);
  }
  return Date.now() - t0;
}

/** Press a run's Download data and wait for it to land, or for the app to say it failed. */
async function downloadRun(page, name, timeoutMs) {
  await remount(page, 'runs');
  const row = rowOf(page, name);
  await row.waitFor({ timeout: DEVICE_WAIT_MS });
  const since = await pageWall(page);
  await press(row.getByRole('button', { name: /Download data/i }), { timeout: DEVICE_WAIT_MS });
  await awaitDownload(page, name, since, timeoutMs);
  return runFile(page, name, 'csv');
}

/** Wait for run `name`'s download (started after `since`) to land; throw with the app's reason if it failed. */
async function awaitDownload(page, name, since, timeoutMs) {
  const row = rowOf(page, name);
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await row.locator('.badge.downloaded').count()) return;
    const failed = (await loggedSince(page, since, 'download-failed')).find((e) => e.data?.testName === name);
    if (failed) throw new Error(`download of ${name} failed: ${failed.msg} after ${failed.data?.requests} requests, ${ms0(failed.data?.durMs)}`);
    await sleep(500);
  }
  throw new Error(`download of ${name} did not finish within ${timeoutMs} ms`);
}

function keepCsv(scenario, name, text) {
  if (!text) return;
  mkdirSync(ARTIFACTS, { recursive: true });
  writeFileSync(join(ARTIFACTS, `${scenario}-${name}.csv`), text);
}

const livePos = (page) => page.evaluate(() => globalThis.__madLive?.latest()?.machinePosition ?? null);

/**
 * Control, a latched stall cleared, motion enabled, and the jog fields set to
 * `mm` at `speed` (they are disabled while motion is off).
 */
async function toControl(page, mm = 1, speed = 5) {
  await page.goto(`${APP_URL}#/control`);
  await page.getByText(/Motion: (enabled|disabled)/).waitFor({ timeout: DEVICE_WAIT_MS });
  await clearStallIfShown(page);
  await enableMotion(page);
  await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').fill(String(mm));
  await page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input').fill(String(speed));
}

/** A latched stall cleared the operator's way, if one is shown. */
async function clearStallIfShown(page) {
  const clear = page.getByRole('button', { name: 'Clear stall (disable motion)' });
  if (await clear.count()) {
    await press(clear);
    await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
  }
}

/** Jog by Control's Jog field distance, up or down, and wait to arrive. Never throws. */
async function jog(page, up) {
  const p0 = await livePos(page);
  try {
    await press(page.getByRole('button', { name: up ? '+ Jog up' : '− Jog down' }));
  } catch (err) {
    return { ok: false, why: msg(err) };
  }
  const want = Number(await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').inputValue());
  const target = p0 + (up ? want : -want);
  const t0 = Date.now();
  let p = p0;
  while (Date.now() - t0 < 6000) {
    await sleep(100);
    p = await livePos(page);
    if (Math.abs(p - target) < 0.02) break;
  }
  const ok = Math.abs(p - target) < 0.05;
  return ok ? { ok } : { ok, why: `from ${f3(p0)} mm the jog ended at ${f3(p)} mm, not ${f3(target)}` };
}

/** Ask the machine for its profile, timed (the Settings screen's "Read from device" call). */
const readConfig = (page) =>
  page.evaluate(async () => {
    const { deviceClient } = await import('/src/device/session.ts');
    const t0 = performance.now();
    try {
      const c = await deviceClient.readMachineConfiguration();
      return { ok: Boolean(c && c.Name !== undefined), ms: performance.now() - t0 };
    } catch (err) {
      return { ok: false, ms: performance.now() - t0, why: String(err) };
    }
  });

/** Motion off through the store, whatever the screen shows. Best effort. */
async function motionOff(page) {
  try {
    if (page.isClosed()) return;
    await Promise.race([
      page.evaluate(async () => {
        const { useStore } = await import('/src/store/useStore.ts');
        await useStore.getState().setMotionEnabled(false);
      }),
      sleep(5000),
    ]);
  } catch {
    /* recovery must never mask the scenario's own failure */
  }
}

/**
 * The soak: 1 mm jogs up and down at 5 mm/s with a config Read after each,
 * and idle time with motion enabled (the stall guard watching a held axis),
 * until `untilWall` (host ms). Counts what it did; a jog or read that fails is
 * recorded, not thrown.
 */
async function soak(page, untilWall) {
  const out = { jogs: 0, reads: 0, jogFailures: [], readFailures: [], readMaxMs: 0 };
  const read = async () => {
    const r = await readConfig(page);
    out.reads += 1;
    out.readMaxMs = Math.max(out.readMaxMs, r.ms);
    if (!r.ok || r.ms > 2000) out.readFailures.push(`${r.why ?? 'slow'} (${ms0(r.ms)})`);
  };
  let up = true;
  while (Date.now() < untilWall - 8000) {
    const j = await jog(page, up);
    out.jogs += 1;
    if (!j.ok) out.jogFailures.push(j.why);
    up = !up;
    await sleep(1500);
    await read();
    await sleep(Math.max(0, Math.min(8000, untilWall - Date.now() - 8000)));
  }
  await sleep(Math.max(0, untilWall - Date.now()));
  AGG.jogs += out.jogs;
  AGG.reads += out.reads;
  AGG.soakFailures.push(...out.jogFailures.map((w) => `jog: ${w}`), ...out.readFailures.map((w) => `config Read: ${w}`));
  AGG.readMaxMs = Math.max(AGG.readMaxMs, out.readMaxMs);
  return out;
}

// ── Reading a downloaded run ────────────────────────────────────────────────

function parseCsv(text) {
  const lines = (text ?? '').trim().split('\n');
  const hdr = lines[0]?.split(',') ?? [];
  const ti = hdr.indexOf('time_us');
  const pi = hdr.indexOf('position_nm');
  const si = hdr.indexOf('setpoint_nm');
  const t = [];
  const pos = [];
  const set = [];
  for (const l of lines.slice(1)) {
    const c = l.split(',');
    const tu = Number(c[ti]);
    const p = Number(c[pi]);
    const s = Number(c[si]);
    if (Number.isFinite(tu) && Number.isFinite(p)) {
      t.push(tu / 1e6);
      pos.push(p / 1e6);
      set.push(Number.isFinite(s) ? s / 1e6 : NaN);
    }
  }
  return { t, pos, set };
}

/** Speed, acceleration, reversals, cruise and following error of a downloaded run. */
function motionStats(text) {
  const { t, pos, set } = parseCsv(text);
  const n = t.length;
  if (n < 50) return null;
  let monotonic = true;
  for (let i = 1; i < n; i++) if (t[i] < t[i - 1]) monotonic = false;
  // Speeds over ~50 ms and accelerations over ~50 ms of them: shorter windows
  // turn the log's 1 ms timestamp jitter into tens of mm/s^2 of noise.
  const v = [];
  const W = 50;
  for (let i = 0; i + W < n; i += 5) {
    const dt = t[i + W] - t[i];
    if (dt <= 0) continue;
    v.push({ t: t[i], v: (pos[i + W] - pos[i]) / dt, vs: (set[i + W] - set[i]) / dt });
  }
  let vmax = 0;
  for (const x of v) vmax = Math.max(vmax, Math.abs(x.v));
  let amax = 0;
  for (let k = 0; k + 10 < v.length; k++) {
    const dt = v[k + 10].t - v[k].t;
    if (dt > 0 && Number.isFinite(v[k + 10].vs - v[k].vs)) amax = Math.max(amax, Math.abs((v[k + 10].vs - v[k].vs) / dt));
  }
  let fe = 0;
  for (let i = 0; i < n; i++) if (Number.isFinite(set[i])) fe = Math.max(fe, Math.abs(set[i] - pos[i]));
  let sign = 0;
  let reversals = 0;
  for (const x of v) {
    if (Math.abs(x.vs) > 10) {
      const s = Math.sign(x.vs);
      if (sign && s !== sign) reversals += 1;
      sign = s;
    }
  }
  let cruiseS = 0;
  let from = null;
  for (const x of v) {
    if (Math.abs(x.v - 2) < 0.3) {
      from ??= x.t;
      cruiseS = Math.max(cruiseS, x.t - from);
    } else {
      from = null;
    }
  }
  return {
    rows: n,
    durS: t[n - 1] - t[0],
    monotonic,
    min: Math.min(...pos) - pos[0],
    max: Math.max(...pos) - pos[0],
    vmax,
    amax,
    fe,
    reversals,
    cruiseS,
  };
}

/**
 * Whether the shaft really fell behind before a stall, from the 1 kHz
 * recording: the longest stretch with |setpoint - position| over the stall
 * guard's band, the worst error, and, while the error climbed from 0.2 mm to
 * the band, the commanded and the encoder's speed (its slowest 50 ms of it
 * too). A SERVO_STALL whose recording holds the band ~500 ms, or passes the
 * ceiling, is the guard seeing a motor that did not follow; one without is a
 * false stall.
 */
function followingLoss(text) {
  const { t, pos, set } = parseCsv(text);
  const n = t.length;
  if (n < 50) return null;
  let bandMs = 0;
  let bandFrom = null;
  let maxErr = 0;
  let climbFrom = null;
  let climbTo = null;
  for (let i = 0; i < n; i++) {
    const e = Math.abs(set[i] - pos[i]);
    if (!Number.isFinite(e)) continue;
    maxErr = Math.max(maxErr, e);
    if (climbFrom === null && e > 0.2) climbFrom = i;
    if (climbTo === null && e > STALL_BAND_MM) climbTo = i;
    if (e > STALL_BAND_MM) {
      bandFrom ??= t[i];
      bandMs = Math.max(bandMs, (t[i] - bandFrom) * 1000);
    } else {
      bandFrom = null;
    }
  }
  // The guard's third rule: over each 1 mm of commanded travel the encoder must
  // cover a quarter of it (stallTravel, stallProgressDen).
  let travelShort = false;
  for (let i = 0, j = 0; i < n && !travelShort; i++) {
    j = Math.max(j, i);
    while (j < n && Math.abs(set[j] - set[i]) < STALL_TRAVEL_MM) j++;
    if (j >= n) break;
    if (Math.abs(pos[j] - pos[i]) * 4 < Math.abs(set[j] - set[i])) travelShort = true;
  }
  let climb = null;
  if (climbFrom !== null && climbTo !== null && t[climbTo] > t[climbFrom]) {
    // 50 ms windows over the climb, or over the 100 ms before the band was
    // crossed when the climb was quicker than that.
    const W = 50;
    let cmdMax = 0;
    let encMin = Infinity;
    for (let i = Math.max(0, Math.min(climbFrom, climbTo - 2 * W)); i + W <= climbTo; i += 5) {
      const dt = t[i + W] - t[i];
      if (dt <= 0) continue;
      cmdMax = Math.max(cmdMax, Math.abs((set[i + W] - set[i]) / dt));
      encMin = Math.min(encMin, Math.abs((pos[i + W] - pos[i]) / dt));
    }
    const dt = t[climbTo] - t[climbFrom];
    climb = {
      fromS: t[climbFrom] - t[0],
      toS: t[climbTo] - t[0],
      cmd: Math.abs(set[climbTo] - set[climbFrom]) / dt,
      enc: Math.abs(pos[climbTo] - pos[climbFrom]) / dt,
      cmdMax,
      encMin,
    };
  }
  return { bandMs, maxErr, travelShort, climb };
}

const describeLoss = (l) =>
  l
    ? `worst |setpoint-position| ${f3(l.maxErr)} mm, over the ${STALL_BAND_MM} mm band for ${ms0(l.bandMs)}` +
      `${l.travelShort ? `, the encoder short of a quarter of ${STALL_TRAVEL_MM} mm of travel` : ''}` +
      (l.climb
        ? `; from ${f2(l.climb.fromS)} s to ${f2(l.climb.toS)} s the error climbed 0.2 -> ${STALL_BAND_MM} mm with the command ` +
          `at ${f1(l.climb.cmd)} mm/s (peak ${f1(l.climb.cmdMax)}) and the encoder at ${f1(l.climb.enc)} mm/s (slowest 50 ms ` +
          `${f1(l.climb.encMin)} mm/s)`
        : '')
    : 'no recording';

const describeMotion = (s) =>
  s
    ? `${s.rows} rows over ${f1(s.durS)} s; excursion ${f2(s.min)}..${f2(s.max)} mm; peak speed ${f1(s.vmax)} mm/s; ` +
      `peak commanded accel ${f1(s.amax)} mm/s^2; ${s.reversals} reversals above 10 mm/s; longest 2 mm/s cruise ` +
      `${f1(s.cruiseS)} s; worst |setpoint-position| ${f3(s.fe)} mm`
    : 'no CSV';

// ── Monitor data ────────────────────────────────────────────────────────────

/** Read the page's monitor into AGG (as one part), and keep AGG with the artifacts. Never throws. */
async function collect(page, scenario) {
  try {
    const snap = await readMonitor(page);
    await stopMonitor(page);
    const extras = await readExtras(page).catch(() => null);
    if (snap) AGG.parts.push({ scenario, ...snap, extras, base: BASES[scenario] ?? null });
    else if (extras) AGG.problems.push(`${scenario}: no monitor data (the extras saw ${extras.notes.length} notifications)`);
    try {
      mkdirSync(ARTIFACTS, { recursive: true });
      writeFileSync(join(ARTIFACTS, 'HIL-SOAK.agg.json'), JSON.stringify(AGG));
    } catch {
      /* the artifact is a convenience */
    }
    return snap;
  } catch (err) {
    AGG.problems.push(`${scenario}: the monitor could not be read (${msg(err)})`);
    return null;
  }
}

const overlaps = (g, a, b) => g.end > a && g.start < b;
/** Exclusion windows (marks excl-start/excl-end) of one part. */
function exclusions(part) {
  const out = [];
  let open = null;
  for (const m of part.marks ?? []) {
    if (m.what === 'excl-start') open = m;
    else if (m.what === 'excl-end' && open) {
      out.push({ start: open.at, end: m.at, why: open.why });
      open = null;
    }
  }
  if (open) out.push({ start: open.at, end: part.readAt, why: open.why });
  return out;
}
/** The largest live-sample gap any part saw inside [a, b], outside the windows made on purpose. */
function maxGapIn(a, b) {
  let max = 0;
  for (const p of AGG.parts) {
    const excl = exclusions(p);
    for (const g of p.samples.gaps) {
      if (overlaps(g, a, b) && !excl.some((x) => overlaps(g, x.start, x.end))) max = Math.max(max, g.ms);
    }
  }
  return max;
}
const framesIn = (a, b) => AGG.parts.flatMap((p) => p.frames.log.filter((f) => f.at >= a && f.at <= b));
const logsIn = (a, b) => AGG.parts.flatMap((p) => p.logs.filter((e) => e.t >= a && e.t <= b));
const notesAll = () => AGG.parts.flatMap((p) => p.notes.map((n) => ({ ...n, scenario: p.scenario, dom: p.dom[n.id] ?? null })));
const soakedMs = () => AGG.parts.reduce((s, p) => s + (p.readAt - p.startedAt), 0);

// ── HIL-SOAK pieces ─────────────────────────────────────────────────────────

/** HIL-FAULT-14's run: start, watch, download. Evidence for the verdict. */
async function fullSpeedRun(H, page) {
  await H.seedProfiles(page, { sample: SAMPLE, motion: FULL_SPEED });
  // The sample frame the program's positions are in: the gauge zeroed at machine 0.
  await H.zeroLength(page);
  await openRunner(page);
  await resetMotionPeaks(page);
  const run = await startRun(page, ID1, SAMPLE.serial, FULL_SPEED.name);
  H.assert(run.started, `the full-speed run ${run.name} did not start (${await runnerMessage(page)})`);
  H.assert(!run.dialog, `the pre-run check asked about the full-speed program: ${JSON.stringify(run.dialog)}`);
  const end = await awaitNote(page, run.clickAt, TERMINAL.source, 150_000);
  run.endAt = end?.at ?? null;
  run.end = end?.Message ?? null;
  const live = await resetMotionPeaks(page);
  // The store marks the run's record completed wherever the app is; History shows it.
  await remount(page, 'runs');
  const completed = await rowOf(page, run.name)
    .locator('.badge.completed')
    .waitFor({ timeout: 10_000 })
    .then(() => true, () => false);
  let stats = null;
  let loss = null;
  let downloadError = null;
  for (let attempt = 1; attempt <= 2 && !stats; attempt++) {
    try {
      const text = await downloadRun(page, run.name, H.RUN_WAIT_MS);
      keepCsv(ID1, run.name, text);
      stats = motionStats(text);
      loss = followingLoss(text);
    } catch (err) {
      downloadError = `${downloadError ? `${downloadError}; ` : ''}attempt ${attempt}: ${msg(err).split('\n')[0]}`;
      await awaitLinkQuiet(page);
    }
  }
  return { run, end, live, completed, stats, loss, downloadError };
}

async function runnerMessage(page) {
  const all = await runner(page).locator('.row span.muted').allTextContents().catch(() => []);
  return (all[all.length - 1] ?? '').trim();
}

/**
 * HIL-PROTO-04's link checks, on Control with motion enabled and the jog fields
 * at 1 mm, 5 mm/s. Each returns what it saw; the verdict reads the log after.
 */
async function linkChecks(page) {
  const out = {};
  // (a) A sample poll lost, and a jog clicked at that instant: its writes queue
  // behind the lost poll, which must time out in 250 ms and not fail them.
  {
    const p0 = await livePos(page);
    const r = await loseNext(page, { type: 0, cmd: 0, then: 'jog-up' });
    await sleep(2500);
    out.a = { ...r, p0, p1: await livePos(page) };
  }
  // (b) A state poll lost (READ_STATE is command 1, as WRITE_MOTION_ENABLE is),
  // and Enable motion clicked at that instant.
  {
    await press(page.getByRole('button', { name: 'Disable motion' }));
    await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
    await sleep(500);
    const r = await loseNext(page, { type: 0, cmd: 1, then: 'enable', timeoutMs: 3000 });
    const enabled = await page
      .getByText('Motion: enabled')
      .waitFor({ timeout: 6000 })
      .then(() => pageWall(page), () => null);
    out.b = { ...r, enabledAt: enabled };
    if (!enabled) await enableMotion(page);
    await sleep(2000);
  }
  // (c) A jog whose first write never reaches the machine: no answer can come.
  {
    await markMonitor(page, 'excl-start', { why: 'a write the tap swallowed (HIL-PROTO-04 c)' });
    const p0 = await livePos(page);
    const lost = loseNext(page, { type: 1, cmd: 3, timeoutMs: 5000 });
    const pressedAt = await pageWall(page);
    await press(page.getByRole('button', { name: '+ Jog up' }));
    const r = await lost;
    let outcome = null;
    const t0 = Date.now();
    while (!outcome && Date.now() - t0 < 7000) {
      await sleep(100);
      const hits = [
        ...(await loggedSince(page, pressedAt, 'jog-rejected')),
        ...(await loggedSince(page, pressedAt, 'jog-failed')),
      ];
      outcome = hits[0] ?? null;
    }
    await sleep(1500);
    const p1 = await livePos(page);
    await markMonitor(page, 'excl-end');
    out.c = { ...r, pressedAt, outcome, p0, p1 };
  }
  // (d) A config Read and a jog issued together.
  out.d = await page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const { deviceClient } = await import('/src/device/session.ts');
    const t0 = performance.now();
    const read = deviceClient.readMachineConfiguration().then(
      (c) => ({ ok: Boolean(c), ms: performance.now() - t0 }),
      (e) => ({ ok: false, ms: performance.now() - t0, why: String(e) }),
    );
    const jogged = useStore.getState().manualMove(-1, 5).then(
      (res) => ({ ok: res.outcome === 'accepted', ms: performance.now() - t0 }),
      (e) => ({ ok: false, ms: performance.now() - t0, why: String(e) }),
    );
    return { read: await read, jog: await jogged };
  });
  await sleep(1000);
  return out;
}

// ── HIL-SOAK-2 pieces ───────────────────────────────────────────────────────

/**
 * In the page: wait for SIXTY's terminal toast, press Run (AFTER selected)
 * the moment the button is enabled, go to Test runs once AFTER has started
 * (the store tracks its end on any page), wait for AFTER's terminal toast,
 * and press SIXTY's Download data at once. Clicks are the page's own (no
 * Playwright round trip), so "at once" is milliseconds.
 */
function chain(page, { sixtyName, sixtyClickAt }) {
  return page.evaluate(
    async ({ sixtyName, sixtyClickAt, terminal }) => {
      const re = new RegExp(terminal);
      const now = () => performance.timeOrigin + performance.now();
      const pause = (ms) => new Promise((r) => setTimeout(r, ms));
      const M = window.__soak;
      const next = async (since, ms) => {
        const end = now() + ms;
        while (now() < end) {
          const n = M.notes.find((x) => x.at > since && re.test(x.Message));
          if (n) return n;
          await pause(1);
        }
        return null;
      };
      const until = async (fn, ms) => {
        const end = now() + ms;
        for (;;) {
          const v = fn();
          if (v || now() >= end) return v;
          await pause(1);
        }
      };
      const out = {};
      out.sixtyEnd = await next(sixtyClickAt, 150_000);
      if (!out.sixtyEnd) return out;
      const run = document.querySelector('[data-testid="run-test"]');
      if (!(await until(() => !run.disabled, 5000))) {
        out.runNeverEnabled = true;
        return out;
      }
      out.runClickAt = now();
      run.click();
      // AFTER is inside every limit, so the pre-run check should not ask; if it does, say so and run anyway.
      const anyway = await until(() => document.querySelector('[data-testid="run-anyway"]'), 300);
      if (anyway) {
        out.dialog = [...document.querySelectorAll('.limit-confirm-list li')].map((li) => (li.textContent ?? '').trim());
        out.anywayAt = now();
        anyway.click();
      }
      out.afterStartedLog = await until(() => M.logs.find((e) => e.tag === 'test-started' && e.t > out.runClickAt - 5), 20_000);
      if (!out.afterStartedLog) return out;
      location.hash = '#/runs';
      const findBtn = () => {
        const row = [...document.querySelectorAll('tbody tr')].find((tr) => (tr.cells[0]?.textContent ?? '').trim() === sixtyName);
        return row ? [...row.querySelectorAll('button')].find((b) => /Download data/.test(b.textContent ?? '')) ?? null : null;
      };
      out.rowShownAt = (await until(findBtn, 10_000)) ? now() : null;
      out.afterEnd = await next(out.runClickAt, 60_000);
      if (!out.afterEnd) return out;
      const btn = findBtn();
      if (!btn || btn.disabled) {
        out.downloadButton = btn ? 'disabled' : 'missing';
        return out;
      }
      out.downloadClickAt = now();
      btn.click();
      return out;
    },
    { sixtyName, sixtyClickAt, terminal: TERMINAL.source },
  );
}

/**
 * Toast probes (app-side notify(), the path every toast takes): at most five
 * shown; click, Enter and Space each dismiss one; each type's time on screen,
 * raised alone; and the time on screen of a toast that a second one joins 3 s
 * later (its own timer should still end it at 4 s).
 */
async function toastProbes(page) {
  const out = { lives: {} };
  const notify = (type, text) =>
    page.evaluate(
      async ({ type, text }) => {
        const { useStore } = await import('/src/store/useStore.ts');
        useStore.getState().notify(type, text);
        return performance.timeOrigin + performance.now();
      },
      { type, text },
    );
  const shown = () => page.locator('.toast').evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim()));
  const clearAll = async () => {
    for (let i = 0; i < 12 && (await page.locator('.toast').count()); i++) {
      await page.locator('.toast').first().click({ force: true }).catch(() => {});
      await sleep(60);
    }
  };
  /** Wall ms (page clock) when the toast reading `text` left the screen, or null within `ms`. */
  const goneAt = (text, ms) =>
    page.evaluate(
      async ({ text, ms }) => {
        const now = () => performance.timeOrigin + performance.now();
        const end = now() + ms;
        while (now() < end) {
          const here = [...document.querySelectorAll('.toast')].some((e) => (e.textContent ?? '').trim() === text);
          if (!here) return now();
          await new Promise((r) => setTimeout(r, 10));
        }
        return null;
      },
      { text, ms },
    );
  await clearAll();
  for (let i = 1; i <= 7; i++) await notify('INFO', `${PROBE} max-${i}`);
  await sleep(300);
  out.max = await shown();
  const gone = async (text) => (await goneAt(text, 500)) !== null;
  await page.locator('.toast', { hasText: `${PROBE} max-7` }).click();
  out.click = await gone(`${PROBE} max-7`);
  await page.locator('.toast', { hasText: `${PROBE} max-6` }).focus();
  await page.keyboard.press('Enter');
  out.enter = await gone(`${PROBE} max-6`);
  await page.locator('.toast', { hasText: `${PROBE} max-5` }).focus();
  await page.keyboard.press(' ');
  out.space = await gone(`${PROBE} max-5`);
  await clearAll();
  // Each type alone: nothing else changes the list while it is up.
  for (const type of ['INFO', 'SUCCESS', 'WARN', 'ERROR']) {
    await sleep(200);
    const text = `${PROBE} life-${type}`;
    const at = await notify(type, text);
    const left = await goneAt(text, 10_000);
    out.lives[type] = left === null ? null : left - at;
    await clearAll();
  }
  // A second toast joins the first 3 s in.
  await sleep(200);
  const first = `${PROBE} joined-first`;
  const at = await notify('INFO', first);
  await sleep(3000);
  await notify('INFO', `${PROBE} joined-second`);
  const left = await goneAt(first, 10_000);
  out.joined = left === null ? null : left - at;
  await clearAll();
  return out;
}

/** HIL-REC-13: a recording whose firmware time wrapped, through the download's own decode (DeviceSession.worker.ts:1004). */
const wrappedRecording = (page) =>
  page.evaluate(async () => {
    const { decodeBinarySampleDataToCSV } = await import('/src/domain/sample.ts');
    const { encodeStoredSample, STOREDSAMPLE_WIRE_SIZE } = await import('/src/protocol/generated/protoemb.ts');
    // 1 ms apart across the uint32 us wrap: 4294.966 s, .967 s, then 0.000704 s ...
    const times = [4294965296, 4294966296, 4294967000, 704, 1704, 2704];
    const buf = new Uint8Array(times.length * STOREDSAMPLE_WIRE_SIZE);
    times.forEach((t, i) => buf.set(encodeStoredSample({ force: 0, position: 1, time: t, setpoint: 1 }), i * STOREDSAMPLE_WIRE_SIZE));
    return { times, csv: decodeBinarySampleDataToCSV(buf) };
  });

// ── Beside the monitor ──────────────────────────────────────────────────────

/**
 * In the page, from the connect on (the monitor in SOAK-2 starts only after
 * the profile writes): every notification raised, the Reboot needed prompt
 * opening and closing, the store's reboot log entries, and any debug-log text
 * (soak-page.mjs DEBUG_TEXT, as the monitor) in a notification or a log entry.
 */
function startExtras(page) {
  return page.evaluate(async (debugSource) => {
    const { useStore } = await import('/src/store/useStore.ts');
    const { subscribeLog } = await import('/src/diagnostics/log.ts');
    const now = () => performance.timeOrigin + performance.now();
    const DEBUG = new RegExp(debugSource);
    window.__soakX?.stop?.();
    const X = { notes: [], prompt: [], logs: [], debug: [] };
    window.__soakX = X;
    const known = new Set(useStore.getState().notifications.map((n) => n.id));
    const unsubStore = useStore.subscribe((s, p) => {
      if (s.rebootNeeded !== p.rebootNeeded) X.prompt.push({ at: now(), open: s.rebootNeeded });
      if (s.notifications === p.notifications) return;
      for (const n of s.notifications) {
        if (known.has(n.id)) continue;
        known.add(n.id);
        X.notes.push({ at: now(), Type: n.Type, Message: n.Message });
        if (DEBUG.test(n.Message) && X.debug.length < 100) X.debug.push({ at: now(), where: 'notification', text: n.Message });
      }
    });
    const unsubLog = subscribeLog((e) => {
      if (['reboot-needed', 'reboot', 'saveConfig'].includes(e.tag) && X.logs.length < 500) {
        X.logs.push({ t: e.t, cat: e.cat, tag: e.tag, msg: e.msg ?? null });
      }
      const text = `${e.msg ?? ''} ${e.data ? JSON.stringify(e.data) : ''}`;
      if (DEBUG.test(text) && X.debug.length < 100) X.debug.push({ at: e.t, where: `log ${e.cat}/${e.tag}`, text: text.slice(0, 200) });
    });
    X.stop = () => {
      unsubStore();
      unsubLog();
    };
  }, DEBUG_TEXT.source);
}

/** The session's timeout counter and the log's, when the monitor starts (PROTO-04 compares what they add after). */
const timeoutBase = (page) =>
  page.evaluate(async () => {
    const { deviceClient } = await import('/src/device/session.ts');
    const d = await deviceClient.getDiagnostics().catch(() => null);
    return { counted: Number(d?.timeouts ?? 0), logged: Number(globalThis.__madLog?.snapshot()?.counters?.['proto:timeout'] ?? 0) };
  });

const readExtras = (page) =>
  page.evaluate(() => {
    const X = window.__soakX;
    if (!X) return null;
    X.stop?.();
    return JSON.parse(JSON.stringify({ notes: X.notes, prompt: X.prompt, logs: X.logs, debug: X.debug }));
  });

/**
 * HIL-SOAK-2's two machine-profile writes (the Name, then the bench profile
 * back), each through Settings: Write, the firmware's 'saved to SD card'
 * (which must open the Reboot needed prompt, not a toast), then 'Reboot now'
 * (fingerprinted) and the profile read back from the booted machine.
 */
async function profileWrites(H, page, bench, out = []) {
  for (const [label, profile] of [
    ['Name "SoakName"', { ...bench, Name: 'SoakName' }],
    ['the bench profile back', bench],
  ]) {
    const w = { label, from: await pageWall(page) };
    out.push(w);
    const r = await writeConfigUI(page, profile);
    w.changed = r.changed;
    w.ackAt = r.ackAt;
    w.notice = r.ackAt ? await awaitRebootNotice(page, r.sentAt, 8000) : null;
    w.promptShown = (await page.getByTestId('reboot-now').count()) > 0;
    // The notice comes with the ACK, when the save is queued: give the card its moment (BUG-12).
    await sleep(2000);
    const rb = await H.reboot(page, { via: 'prompt', j1Fallback: false });
    w.reboot = { used: rb.used, marker: rb.marker };
    w.back = await readProfile(page);
    w.off = profileDiff(profile, w.back);
    w.to = await pageWall(page);
  }
  return out;
}

// ── The programming port's debug log (HIL-DIAG-11) ──────────────────────────

const j1Text = (log) => Buffer.concat(log.chunks.map((c) => c.buf)).toString('latin1');

/**
 * Open J1 (the programming bridge) at the debug log's rate and keep reading
 * it until `closeJ1Log`. The open pulses DTR, which resets the P2 into its
 * ROM, which boots the flash: this waits for the debug build's boot line (on
 * the production image, which prints nothing, `J1_BOOT_MS`), and a moment
 * more for its cogs to start. Only in a scenario that says
 * opensProgrammingPort, under the bench lock.
 */
async function openJ1Log({ bootWaitMs = HIL_DEBUG_IMAGE ? 8000 : J1_BOOT_MS } = {}) {
  const url = new URL(PROG_BRIDGE_URL);
  url.searchParams.set('baud', String(J1_LOG_BAUD));
  const ws = new WebSocket(url.href);
  const log = { ws, chunks: [], openedAt: Date.now(), bootAt: null, closedAt: null, error: null };
  ws.on('message', (data, isBinary) => {
    if (isBinary) log.chunks.push({ at: Date.now(), buf: Buffer.from(data) });
  });
  ws.on('error', (e) => {
    log.error = msg(e);
  });
  ws.on('close', () => {
    log.closedAt ??= Date.now();
  });
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  const t0 = Date.now();
  while (Date.now() - t0 < bootWaitMs) {
    if (BOOT_LINE.test(j1Text(log))) {
      log.bootAt = Date.now();
      break;
    }
    await sleep(50);
  }
  await sleep(1500);
  assertNoDebugLog(j1Text(log), 'HIL-SOAK J1');
  return log;
}

async function closeJ1Log(log) {
  const ws = log?.ws;
  if (!ws) return;
  if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
    ws.close();
    await new Promise((resolve) => {
      if (ws.readyState === WebSocket.CLOSED) resolve();
      else ws.once('close', resolve);
      setTimeout(resolve, 3000);
    });
  }
  log.closedAt ??= Date.now();
}

/** What J1 carried: the boot line, the stack reports and their cadence, overruns, fault edges, motion lines. */
function readJ1(log) {
  // eslint-disable-next-line no-control-regex
  const text = j1Text(log).replace(/\x1b\[[0-9;]*m/g, '');
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/[^\x20-\x7e]/g, '').trim())
    .filter(Boolean);
  const stack = [];
  for (const l of lines) {
    const m = /^(?:(\d+\.\d+) - )?.*\[stack\] (\S+): (\d+)\/(\d+) bytes \((\d+)%\) peak/.exec(l);
    if (m) stack.push({ t: m[1] === undefined ? NaN : Number(m[1]), cog: m[2], used: Number(m[3]), size: Number(m[4]), pct: Number(m[5]) });
  }
  // One report is one line per cog at one firmware time.
  const bursts = [];
  for (const r of stack) {
    const last = bursts[bursts.length - 1];
    if (last && (!Number.isFinite(r.t) || r.t - last.t < 1) && !last.cogs.includes(r.cog)) last.cogs.push(r.cog);
    else bursts.push({ t: r.t, cogs: [r.cog] });
  }
  const gaps = bursts
    .slice(1)
    .map((b, i) => b.t - bursts[i].t)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const peak = {};
  for (const r of stack) peak[r.cog] = Math.max(peak[r.cog] ?? 0, r.pct);
  return {
    error: log.error,
    bytes: log.chunks.reduce((n, c) => n + c.buf.length, 0),
    lines: lines.length,
    durS: ((log.closedAt ?? Date.now()) - log.openedAt) / 1000,
    boot: lines.find((l) => BOOT_LINE.test(l)) ?? null,
    bootAfterMs: log.bootAt === null ? null : log.bootAt - log.openedAt,
    bursts: bursts.length,
    cogs: Object.keys(peak).length,
    peak,
    gapMin: gaps[0] ?? null,
    gapMedian: gaps.length ? gaps[Math.floor(gaps.length / 2)] : null,
    gapMax: gaps[gaps.length - 1] ?? null,
    overruns: lines.filter((l) => /Scheduling overrun/.test(l)),
    overrunByCog: lines.reduce((acc, l) => {
      const m = /Scheduling overrun \((\d+)\/(\d+) us\) (\S+)/.exec(l);
      if (m) {
        const c = (acc[m[3]] ??= { reports: 0, maxUs: 0, budgetUs: Number(m[2]) });
        c.reports += 1;
        c.maxUs = Math.max(c.maxUs, Number(m[1]));
      }
      return acc;
    }, {}),
    faultEdges: lines.filter((l) => /CONTROL: fault -?\d+ -> -?\d+|Watchdog channel \d+ is (?:now|not) responding/.test(l)),
    motionLines: lines.filter((l) => /CONTROL: motion/.test(l)).length,
    sample: lines.slice(0, 8),
  };
}

// ── The verdicts judged on both scenarios ───────────────────────────────────

async function judgeAggregate(H, L, firstError) {
  const { assert } = H;
  const parts = AGG.parts;
  const ran = parts.map((p) => p.scenario).join(' + ') || 'nothing';
  const soakMin = soakedMs() / 60_000;
  const notes = notesAll();
  const realNotes = notes.filter((n) => !n.Message.startsWith(PROBE));
  const why = firstError ? `; the scenario stopped early: ${firstError}` : '';

  // HIL-FAULT-01
  await L.check('HIL-FAULT-01', async () => {
    assert(parts.length, `no monitor data${why}`);
    const bad = parts.flatMap((p) => p.frames.nonNone.filter((f) => !f.boot && [1, 2, 7].includes(f.f)).map((f) => `${p.scenario} ${faultName(f.f)}`));
    const boot = parts.flatMap((p) => p.frames.nonNone.filter((f) => f.boot).map((f) => faultName(f.f)));
    const stack = realNotes.filter((n) => /cog stack \d+%/.test(n.Message)).map((n) => n.Message);
    const frames = parts.reduce((s, p) => s + p.frames.n, 0);
    const counts = {};
    for (const p of parts) for (const [k, n] of Object.entries(p.frames.faults)) counts[faultName(Number(k))] = (counts[faultName(Number(k))] ?? 0) + n;
    const evidence = `${frames} state frames over ${f1(soakMin)} min (${ran}), faults seen ${JSON.stringify(counts)}; frames before the monitor's first NONE (HIL-SOAK starts on a J1 reset): ${boot.length ? boot.join(', ') : 'none seen'}`;
    assert(bad.length === 0, `COG/WATCHDOG/SERVO_COMMUNICATION reported: ${bad.join(', ')}; ${evidence}`);
    assert(stack.length === 0, `stack warning toast(s): ${stack.join(' | ')}; ${evidence}`);
    return `${evidence}; no "<cog> cog stack N%" toast. Frames before the first NONE are excluded: a just-booted P2 reports COG until the cog manager's first tick (fixtures.mjs enableMotion)`;
  });

  // HIL-FAULT-15. The force gauge's claim: a SERVO_STALL the full-speed run's
  // recording proved real (HIL-FAULT-14: the motor fell behind) is set aside,
  // from Run until the stall cleared; every other frame and badge counts.
  await L.check('HIL-FAULT-15', async () => {
    assert(parts.length, `no monitor data${why}`);
    const ts = AGG.trueStall;
    const excused = (scenario, at, stall) => Boolean(ts && stall && scenario === ts.scenario && at >= ts.from && at <= ts.until + 300);
    const frames = parts.reduce((s, p) => s + p.frames.n, 0);
    const bad = parts.flatMap((p) =>
      p.frames.nonNone.filter((f) => !f.boot && !excused(p.scenario, f.at, f.f === SERVO_STALL)).map((f) => `${p.scenario} ${faultName(f.f)}`),
    );
    const badges = parts.reduce((s, p) => s + p.badge.n, 0);
    const badBadge = parts.flatMap((p) =>
      p.badge.nonNone.filter((b) => !excused(p.scenario, b.at, b.text === 'Fault: SERVO_STALL')).map((b) => b.text),
    );
    const setAside = parts.reduce(
      (s, p) => ({
        frames: s.frames + p.frames.nonNone.filter((f) => !f.boot && excused(p.scenario, f.at, f.f === SERVO_STALL)).length,
        badges: s.badges + p.badge.nonNone.filter((b) => excused(p.scenario, b.at, b.text === 'Fault: SERVO_STALL')).length,
      }),
      { frames: 0, badges: 0 },
    );
    const runs = AGG.runs.filter((r) => r.started).length;
    const evidence = `${f1(soakMin)} min monitored (${ran}): ${frames} state frames, ${badges} Control Fault-badge reads at 100 ms, ` +
      `${AGG.jogs} 1 mm jogs, ${AGG.reads} config Reads, ${runs} runs` +
      (ts
        ? `; set aside: ${setAside.frames} SERVO_STALL frame(s) and ${setAside.badges} badge read(s) over ` +
          `${f1((ts.until - ts.from) / 1000)} s from the full-speed run's Run until the stall cleared, a true stall of the ` +
          'bench\'s motor (HIL-FAULT-14 BLOCKED), not a force-gauge fault'
        : '');
    assert(bad.length === 0, `a fault was reported: ${[...new Set(bad)].join(', ')}; ${evidence}`);
    assert(badBadge.length === 0, `the Fault badge read ${[...new Set(badBadge)].join(', ')}; ${evidence}`);
    assert(soakMin >= 10, `the soak covered ${f1(soakMin)} min, not 10 (run HIL-SOAK and HIL-SOAK-2 together, E2E_SOAK_MIN unset); ${evidence}`);
    assert(runs >= 1 && AGG.jogs >= 10, `the soak did too little: ${evidence}`);
    return `${evidence}; every ${ts ? 'other ' : ''}state frame and badge read NONE`;
  });

  // HIL-PROTO-04
  await L.check('HIL-PROTO-04', async () => {
    assert(parts.length, `no monitor data${why}`);
    const problems = [];
    // The soak's gaps, outside the window where a write was swallowed on purpose.
    let worst = { ms: 0 };
    let over = 0;
    for (const p of parts) {
      const excl = exclusions(p);
      for (const g of p.samples.gaps) {
        if (excl.some((x) => overlaps(g, x.start, x.end))) continue;
        if (g.ms > worst.ms) worst = { ...g, scenario: p.scenario };
        if (g.ms > 500) over += 1;
      }
    }
    if (over) {
      const near = worst.start ? logsIn(worst.start - 2500, worst.end) : [];
      const why = [
        ...near.filter((e) => e.tag === 'download-failed').map((e) => `it follows "Download of ${e.data?.testName} failed: ${e.msg}" after ${e.data?.requests} chunks`),
        `${near.filter((e) => e.tag === 'timeout').length} response timeouts`,
        ...(near.some((e) => e.tag === 'undecodable') ? ['bytes that did not decode as frames ("undecodable")'] : []),
      ].join(', ');
      problems.push(`${over} live-sample gap(s) over 0.5 s, worst ${ms0(worst.ms)} (${worst.scenario}: ${why})`);
    }
    if (soakMin < 10) problems.push(`the soak covered ${f1(soakMin)} min, not 10 (run HIL-SOAK and HIL-SOAK-2 together)`);
    if (AGG.soakFailures.length) problems.push(`${AGG.soakFailures.length} soak jog/Read failure(s): ${AGG.soakFailures.slice(0, 3).join(' | ')}`);
    // Every timeout counted is logged, over the monitored window: the
    // session's counter restarts at each connect (DeviceSession.worker.ts
    // stats) while the log's is the page's, so both are taken from the
    // monitor's start (SOAK-2 reconnects twice for its reboots before it).
    const since = (p) => ({
      counted: (p.diagnostics?.timeouts ?? 0) - (p.base?.counted ?? 0),
      logged: (p.logCounters?.['proto:timeout'] ?? 0) - (p.base?.logged ?? 0),
    });
    const counted = parts.map((p) => `${p.scenario}: ${since(p).counted} counted, ${since(p).logged} logged`);
    for (const p of parts) {
      if (since(p).counted !== since(p).logged) problems.push(`timeouts not all logged (${counted.join('; ')})`);
    }
    const timeouts = (a, b, re) => logsIn(a, b).filter((e) => e.tag === 'timeout' && re.test(String(e.data?.command ?? '')));
    const I = AGG.induced;
    let induced = 'the link checks did not run (HIL-SOAK)';
    if (I?.error) problems.push(`the link checks stopped: ${I.error}`);
    if (I && !I.error) {
      const parts2 = [];
      // (a)
      const a = I.a;
      if (!a?.rec) problems.push(`(a) no sample poll was lost (${JSON.stringify(a)})`);
      else {
        const to = timeouts(a.rec.at, a.rec.at + 1500, /READ_SAMPLE/)[0];
        const jogBad = logsIn(a.rec.at, a.rec.at + 3000).filter((e) => /^jog-(rejected|failed)$/.test(e.tag));
        const gap = maxGapIn(a.rec.at - 50, a.rec.at + 1500);
        const moved = a.p1 - a.p0;
        const d = to ? to.t - a.rec.at : null;
        parts2.push(`(a) READ_SAMPLE lost: timeout logged ${to ? `${ms0(d)} after the loss` : 'never'}, jog clicked ${a.clicked ? `${ms0(a.clickAt - a.rec.at)} after` : 'not'} and moved ${f3(moved)} mm, gap ${ms0(gap)}`);
        if (!to) problems.push('(a) the lost sample poll was never logged as a timeout');
        else if (d < 230 || d > 450) problems.push(`(a) the lost sample poll timed out after ${ms0(d)}, not ~250 ms`);
        if (!a.clicked) problems.push('(a) the jog was not clicked at the loss');
        if (jogBad.length) problems.push(`(a) the jog failed: ${jogBad.map((e) => e.tag).join(', ')}`);
        // A test running in the jog's window moves the axis too: that travel is not the jog's.
        const w0 = a.rec.at - 500;
        const w1 = a.rec.at + 3000;
        const stateBefore = logsIn(0, w0).filter((e) => e.tag === 'machine-state').pop();
        const runs = [
          ...(stateBefore?.data?.testRunning === true ? [stateBefore] : []),
          ...logsIn(w0, w1).filter((e) => e.tag === 'test-started' || (e.tag === 'machine-state' && e.data?.testRunning === true)),
        ];
        if (runs.length) {
          problems.push(
            `(a) HARNESS: a test was running in the jog's window (${runs.map((e) => `${e.tag}${e.msg ? ` ${e.msg}` : ''} +${ms0(e.t - a.rec.at)}`).join(', ')}), ` +
              `so the ${f3(moved)} mm travel is not the jog's`,
          );
        } else if (Math.abs(moved - 1) > 0.05) problems.push(`(a) the jog moved ${f3(moved)} mm, not 1`);
        if (gap >= 500) problems.push(`(a) the lost poll left a ${ms0(gap)} gap`);
      }
      // (b)
      const b = I.b;
      if (!b?.rec) problems.push(`(b) no state poll was lost (${JSON.stringify(b)})`);
      else {
        const to = timeouts(b.rec.at, b.rec.at + 1500, /READ_STATE/)[0];
        const enBad = logsIn(b.rec.at, b.rec.at + 4000).filter((e) => /^motion-enable-(rejected|failed)$/.test(e.tag));
        const writeTo = timeouts(b.rec.at, b.rec.at + 4000, /WRITE_MOTION_ENABLE/);
        const gap = maxGapIn(b.rec.at - 50, b.rec.at + 1500);
        const d = to ? to.t - b.rec.at : null;
        parts2.push(`(b) READ_STATE lost: timeout logged ${to ? `${ms0(d)} after` : 'never'}, Enable clicked ${b.clicked ? `${ms0(b.clickAt - b.rec.at)} after` : 'not'}, "Motion: enabled" ${b.enabledAt ? `${ms0(b.enabledAt - b.rec.at)} after` : 'never'}, gap ${ms0(gap)}`);
        if (!to) problems.push('(b) the lost state poll was never logged as a timeout');
        else if (d < 230 || d > 450) problems.push(`(b) the lost state poll timed out after ${ms0(d)}, not ~250 ms`);
        if (!b.clicked) problems.push('(b) Enable motion was not clicked at the loss');
        if (enBad.length || writeTo.length) problems.push(`(b) the enable write failed with the lost poll (${[...enBad.map((e) => e.tag), ...writeTo.map(() => 'write timeout')].join(', ')})`);
        if (!b.enabledAt) problems.push('(b) motion never read enabled');
        if (gap >= 500) problems.push(`(b) the lost poll left a ${ms0(gap)} gap`);
      }
      // (c)
      const c = I.c;
      if (!c?.rec) problems.push(`(c) the jog's write was not swallowed (${JSON.stringify(c)})`);
      else {
        const failMs = c.outcome ? c.outcome.t - c.pressedAt : null;
        const to = timeouts(c.rec.at, c.rec.at + 3000, /MANUAL_MOVE/)[0];
        parts2.push(`(c) a jog's write swallowed: the jog ${c.outcome ? `failed (${c.outcome.tag}) ${ms0(failMs)} after the click` : 'never failed'}, write timeout logged ${to ? `${ms0(to.t - c.rec.at)} after the send` : 'never'}, moved ${f3(c.p1 - c.p0)} mm`);
        if (!c.outcome) problems.push('(c) the unanswered jog never failed');
        else if (failMs > 2500) problems.push(`(c) the unanswered jog failed after ${ms0(failMs)}, not within 2 s`);
        if (Math.abs(c.p1 - c.p0) > 0.01) problems.push(`(c) the carriage moved ${f3(c.p1 - c.p0)} mm on a jog the machine never got`);
      }
      // (d)
      const d = I.d;
      parts2.push(`(d) Read and jog together: read ${d?.read?.ok ? 'ok' : `FAILED ${d?.read?.why ?? ''}`} in ${ms0(d?.read?.ms)}, jog ${d?.jog?.ok ? 'ok' : `FAILED ${d?.jog?.why ?? ''}`} in ${ms0(d?.jog?.ms)}`);
      if (!d?.read?.ok || !(d.read.ms < 2000)) problems.push('(d) the config Read did not complete within 2 s');
      if (!d?.jog?.ok || !(d.jog.ms < 2000)) problems.push('(d) the jog issued with it did not complete within 2 s');
      induced = parts2.join('; ');
    } else if (!I) {
      problems.push('the link checks (lost poll, swallowed write, Read+jog) did not run: HIL-SOAK was not in this run');
    }
    const evidence = `${f1(soakMin)} min (${ran}), ${AGG.jogs} jogs and ${AGG.reads} config Reads (slowest ${ms0(AGG.readMaxMs)}): ` +
      `worst live-sample gap ${ms0(worst.ms)} outside the swallowed-write window, ` +
      `${parts.reduce((s, p) => s + p.samples.over250, 0)} gaps over 250 ms; ${counted.join('; ')}; ${induced}`;
    assert(problems.length === 0, `${problems.join('; ')} — ${evidence}`);
    return evidence;
  });

  // HIL-REC-10: the healthy card's half is checked here; the half that says
  // drops are reported needs a card slow enough to drop samples.
  const drops = realNotes.filter((n) => /Sample logging is falling behind|Recording incomplete/.test(n.Message));
  const recorded = AGG.runs.filter((r) => r.started).length;
  if (!parts.length || !recorded || drops.length) {
    await L.check('HIL-REC-10', async () => {
      assert(parts.length, `no monitor data${why}`);
      assert(recorded >= 1, `no recording was made${why}`);
      assert(drops.length === 0, `drop toasts on a healthy card: ${drops.map((n) => n.Message).join(' | ')}`);
    });
  } else {
    L.blocked(
      'HIL-REC-10',
      'the reporting half needs an SD card slow or full enough to drop samples (a person swaps in a slow or nearly full ' +
        'card, or one throttled in a card simulator, and runs a 60 s test at 1 kHz) — expected: at most one "Sample logging ' +
        'is falling behind; samples are being dropped" toast during the run, one "Recording incomplete: N samples were ' +
        'dropped" at its close, and the next recording counting from 0. The healthy-card half held: ' +
        `${recorded} recordings (${ran}) on the bench's card, the longest 60 s at 1 kHz, raised no drop toast`,
    );
  }

  // HIL-NOTIF-02
  await L.check('HIL-NOTIF-02', async () => {
    assert(parts.length, `no monitor data${why}`);
    const problems = [];
    const TABLE = [
      { re: /^Test Complete!$/, type: 'INFO', life: 4000, what: 'Test Complete!' },
      { re: /^Test aborted: motion disabled$/, type: 'WARN', life: 8000, what: 'Test aborted: motion disabled' },
      { re: /^Test stopped: sample limit exceeded$/, type: 'WARN', life: 8000, what: 'Test stopped: sample limit exceeded' },
    ];
    const LIFE = { ERROR: 8000, WARN: 8000, INFO: 4000, SUCCESS: 4000 };
    /** A toast's time on screen, when it left by its own timer (not evicted by a sixth, not clicked). */
    const lifeOf = (n) => {
      const shownList = n.dom?.shown ?? [];
      const s = shownList.find((x) => x.removed !== null && n.removedAt !== null && Math.abs(x.removed - n.removedAt) < 100);
      return s ? s.removed - s.added : null;
    };
    const seen = [];
    for (const row of TABLE) {
      const hits = realNotes.filter((n) => row.re.test(n.Message));
      if (!hits.length) {
        problems.push(`"${row.what}" was never raised`);
        continue;
      }
      const types = [...new Set(hits.map((n) => n.Type))];
      const classes = [...new Set(hits.map((n) => n.dom?.cls ?? '(never shown)'))];
      const lives = hits.map(lifeOf).filter((x) => x !== null);
      seen.push(`"${row.what}" x${hits.length} ${types.join('/')} [${classes.join(', ')}] on screen ${lives.map(ms0).join(', ') || 'n/a'}`);
      if (types.some((t) => t !== row.type)) problems.push(`"${row.what}" came as ${types.join('/')}, not ${row.type}`);
      if (classes.some((c) => c !== `toast ${row.type}`)) problems.push(`"${row.what}" was shown as ${classes.join(', ')}`);
    }
    // Each delivered once: one terminal toast per run.
    for (const r of AGG.runs.filter((x) => x.started)) {
      const part = parts.find((p) => p.scenario === r.scenario);
      const next = AGG.runs.filter((x) => x.scenario === r.scenario && x.clickAt > r.clickAt).sort((a, b) => a.clickAt - b.clickAt)[0];
      const n = realNotes.filter((x) => x.scenario === r.scenario && x.at > r.clickAt && x.at < (next?.clickAt ?? part?.readAt ?? Infinity) && TERMINAL.test(x.Message)).length;
      if (n !== 1) problems.push(`run ${r.name} (${r.motion}) raised ${n} terminal toasts`);
    }
    // 'Machine profile saved…' is the Reboot needed prompt now, not a toast: per
    // write, the firmware's notice reached the store (store/reboot-needed), the
    // prompt was up, no notification carried the notice, and the app's own
    // 'written' toast came once.
    let writes = 'the profile writes did not run (HIL-SOAK-2)';
    const W = AGG.writes;
    if (W?.error) problems.push(`the profile writes stopped: ${W.error}`);
    if (W?.list?.length) {
      const X = parts.find((p) => p.scenario === ID2)?.extras ?? null;
      const lines = [];
      for (const [i, w] of W.list.entries()) {
        // Up to the next write's start (or 3 s past this one's reboot), so a toast is counted for one write only.
        const until = W.list[i + 1]?.from ?? (w.to ?? Infinity) + 3000;
        const inWin = (X?.notes ?? []).filter((n) => n.at >= w.from && n.at < until);
        const asToast = inWin.filter((n) => /saved to SD Card|Machine profile saved/i.test(n.Message));
        const written = inWin.filter((n) => n.Message === 'Machine configuration written to the machine.');
        const opened = (X?.prompt ?? []).filter((e) => e.open && e.at >= w.from && e.at <= (w.to ?? Infinity));
        lines.push(
          `${w.label}: ${w.changed?.length ?? '?'} field(s) written, notice ${w.notice ? `"${w.notice.msg}" as store/reboot-needed` : 'NOT seen'}, ` +
            `prompt ${w.promptShown ? 'shown' : 'NOT shown'} (opened ${opened.length}x), notice toasts ${asToast.length}, ` +
            `'written' toasts ${written.length} (${[...new Set(written.map((n) => n.Type))].join('/') || '-'}), ` +
            `${w.reboot ? `rebooted from the prompt (${w.reboot.used}, boot marker ${w.reboot.marker ?? 'none'} gone)` : 'NOT rebooted'}, read back ${w.off?.length ? `OFF in ${w.off.join(', ')}` : 'as written'}`,
        );
        if (!w.notice) problems.push(`${w.label}: the firmware's 'Machine profile saved to SD Card, please reboot' never reached the store`);
        if (!w.promptShown) problems.push(`${w.label}: the Reboot needed prompt was not up after the Write`);
        if (asToast.length) problems.push(`${w.label}: the save notice was a toast: ${JSON.stringify(asToast.map((n) => `${n.Type} ${n.Message}`))}`);
        if (X && written.length !== 1) problems.push(`${w.label}: 'Machine configuration written to the machine.' raised ${written.length} times`);
        if (w.off?.length) problems.push(`${w.label}: the profile read back after the reboot differs in ${w.off.join(', ')}`);
      }
      if (!X) problems.push('the write-phase recorder (extras) has no data');
      writes = lines.join('; ');
    } else if (!W) {
      problems.push(writes);
    }
    // Other messages: none twice within a second (the table's are counted per trigger above and in HIL-NOTIF-03).
    const sorted = realNotes.filter((n) => !TABLE.some((row) => row.re.test(n.Message))).sort((x, y) => x.at - y.at);
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i].Message === sorted[i - 1].Message && sorted[i].at - sorted[i - 1].at < 1000) {
        problems.push(`"${sorted[i].Message}" delivered twice ${ms0(sorted[i].at - sorted[i - 1].at)} apart`);
      }
    }
    const long = notes.filter((n) => n.Message.length > 100);
    if (long.length) problems.push(`message(s) over 100 characters: ${long.map((n) => n.Message.length).join(', ')}`);
    // The probes: five shown, three ways to dismiss, each type's life.
    const P = AGG.probes;
    let probes = 'the toast probes did not run (HIL-SOAK-2)';
    if (!P) problems.push(probes);
    else if (P.error) problems.push(`the toast probes stopped: ${P.error}`);
    else {
      const want = [3, 4, 5, 6, 7].map((i) => `${PROBE} max-${i}`);
      const maxOk = P.max.length === 5 && want.every((w) => P.max.includes(w));
      if (!maxOk) problems.push(`7 toasts raised, ${P.max.length} shown: ${JSON.stringify(P.max)}`);
      for (const k of ['click', 'enter', 'space']) if (!P[k]) problems.push(`${k} did not dismiss a toast`);
      for (const [type, l] of Object.entries(P.lives)) {
        if (l === null) problems.push(`a ${type} toast raised alone never left the screen`);
        else if (l < LIFE[type] - 150 || l > LIFE[type] + 600) problems.push(`a ${type} toast raised alone stayed ${ms0(l)}, not ${LIFE[type]} ms`);
      }
      if (P.joined === null || P.joined > LIFE.INFO + 600) {
        problems.push(
          `an INFO toast joined by a second one 3 s in stayed ${ms0(P.joined)}, not 4000 ms (BUG-52: every change to the ` +
            'toast list restarts every shown toast\'s timer; App.tsx:137-138 passes a new onDismiss closure each render, ' +
            'and Toast.tsx:15-19 lists it in the timer effect\'s deps)',
        );
      }
      probes = `probes: 7 raised, ${P.max.length} shown; click/Enter/Space dismissed ${[P.click, P.enter, P.space].map((x) => (x ? 'yes' : 'NO')).join('/')}; ` +
        `alone on screen ${Object.entries(P.lives).map(([k, l]) => `${k} ${ms0(l)}`).join(', ')}; an INFO joined 3 s in by another: ${ms0(P.joined)}`;
    }
    const evidence = `${seen.join('; ')}; writes: ${writes}; ${probes}`;
    assert(problems.length === 0, `${problems.join('; ')} — ${evidence}`);
    return `${evidence}. "Failed to open test gcode '<id>'" (ERROR, app_testManagement.c:297) was not raised: the app ` +
      'creates the program file before every run, so it needs an SD read fault; an ERROR toast\'s class and 8 s are shown by the probe';
  });

  // HIL-NOTIF-03
  await L.check('HIL-NOTIF-03', async () => {
    assert(parts.length, `no monitor data${why}`);
    const runs = AGG.runs.filter((r) => r.started).sort((a, b) => a.clickAt - b.clickAt);
    assert(runs.length >= 1, `no test ran${why}`);
    const problems = [];
    const lines = [];
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i];
      const part = parts.find((p) => p.scenario === r.scenario);
      const to = i + 1 < runs.length && runs[i + 1].scenario === r.scenario ? runs[i + 1].clickAt : (part?.readAt ?? Infinity);
      const term = realNotes.filter((n) => n.scenario === r.scenario && n.at > r.clickAt && n.at < to && TERMINAL.test(n.Message));
      lines.push(`${r.name} (${r.motion}): ${term.map((n) => n.Message).join(' + ') || 'none'}`);
      if (term.length !== 1) problems.push(`${r.name} (${r.motion}) ended with ${term.length} terminal toasts`);
    }
    assert(problems.length === 0, `${problems.join('; ')} — ${lines.join('; ')}`);
    return `${runs.length} test ends, one terminal toast each: ${lines.join('; ')}`;
  });

  // HIL-DIAG-11
  await L.check('HIL-DIAG-11', async () => {
    assert(parts.length, `no monitor data${why}`);
    const inApp = parts.flatMap((p) => [
      ...p.debugOnly.map((d) => `${p.scenario} ${d.where}: ${d.text}`),
      ...(p.extras?.debug ?? []).map((d) => `${p.scenario} ${d.where}: ${d.text}`),
    ]);
    const J = AGG.j1;
    const problems = [];
    if (inApp.length) problems.push(`debug-log text reached MaD Control: ${[...new Set(inApp)].slice(0, 5).join(' | ')}`);
    let j1 = 'J1 was not captured (HIL-SOAK was not in this run)';
    if (!J) problems.push(j1);
    else if (J.bytes === undefined) {
      j1 = J.error;
      problems.push(J.error);
    } else if (!HIL_DEBUG_IMAGE) {
      // The production image has no debug output: J1 carries nothing from the reset on.
      j1 = `J1 open ${f1(J.durS)} s at 230400 on the production image: ${J.bytes} B`;
      if (J.error) problems.push(`J1: ${J.error}`);
      if (J.bytes !== 0) problems.push(`J1 carried ${J.bytes} B (${JSON.stringify(J.sample)}): the production image must print nothing`);
    } else {
      const want = Math.floor(J.durS / 5);
      j1 =
        `J1 open ${f1(J.durS)} s at 230400: ${J.bytes} B, ${J.lines} lines; the open reset the P2 (${J.boot ? `"${J.boot}" ${ms0(J.bootAfterMs)} after it` : 'NO boot line'}); ` +
        `${J.bursts} "[stack]" reports of ${J.cogs} cogs (want ~${want} at 5 s), gaps ${f2(J.gapMin)}..${f2(J.gapMax)} s, median ${f2(J.gapMedian)} s, ` +
        `peaks ${JSON.stringify(J.peak)}; ${J.overruns.length} scheduling-overrun line(s), ` +
        `per cog ${JSON.stringify(J.overrunByCog ?? {})}; ` +
        `${J.faultEdges.length} fault/watchdog edge line(s)${J.faultEdges.length ? ` (${J.faultEdges.slice(0, 3).map((l) => l.replace(/ - \S+: /, ' ')).join(' | ')})` : ''}; ` +
        `${J.motionLines} "CONTROL: motion" DEBUG_INFO lines`;
      if (J.error) problems.push(`J1: ${J.error}`);
      if (!J.boot) problems.push('no boot line on J1 after its open reset the P2');
      if (J.bursts < Math.max(1, want - 2)) problems.push(`${J.bursts} stack reports in ${f1(J.durS)} s, not one every 5 s`);
      else if (!(J.gapMedian >= 4.5 && J.gapMedian <= 5.6)) problems.push(`the stack reports came every ${f2(J.gapMedian)} s (median), not 5 s`);
      if (J.cogs < 7) problems.push(`the stack report names ${J.cogs} cogs, not the 7 channels`);
      if (!(J.motionLines > 0)) problems.push('no DEBUG_INFO line ("CONTROL: motion") on J1 over a soak that enabled and disabled motion');
    }
    const evidence = `${j1}; over ${f1(soakMin)} min (${ran}) no debug text, scheduling overrun, canary error or ` +
      'watchdog edge reached a toast or the app log';
    assert(problems.length === 0, `${problems.join('; ')} — ${evidence}`);
    return evidence;
  });
}

/** Every behaviour `scenario` answers for gets a verdict, even when a step above threw before its check. */
function closeOut(L, scenario, firstError) {
  const ids = [...OWN[scenario], ...(lastSelected() === scenario ? AGGREGATE : [])];
  for (const id of ids) if (!L.given(id)) L.fail(id, `not reached: ${firstError ?? 'the scenario stopped before its check'}`);
}

/** The pieces that need no machine, for a look at them on their own. */
export const internals = { toastProbes, wrappedRecording, motionStats, followingLoss, judgeAggregate, AGG };

// ── Scenarios ───────────────────────────────────────────────────────────────

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  const { assert } = H;

  /** One page, tapped, with the extras recorder; monitored from the start when `scenario` is given. */
  async function open(scenario = null) {
    const session = await newSilPage();
    await session.page.addInitScript(installSoakTap, BRIDGE_URL);
    await connectToSil(session.page);
    await startExtras(session.page);
    if (scenario) await monitor(session.page, scenario);
    return session;
  }

  /** Start `scenario`'s monitor, with its timeout counters' baseline. */
  async function monitor(page, scenario) {
    await startMonitor(page, 'soak');
    BASES[scenario] = await timeoutBase(page).catch(() => null);
  }

  return [
    {
      id: ID1,
      name: 'Soak 1: a full-speed program (40 mm legs at Vmax/Amax, reversals, cruise, waveform), lost polls and a swallowed write, then 1 mm jogs, config Reads and idle',
      // J1 is opened on purpose: its DTR resets the machine (a fresh boot for
      // the soak), and its debug log is HIL-DIAG-11's evidence.
      opensProgrammingPort: true,
      async run() {
        const v = H.verdicts(ID1);
        const L = ledger(v);
        let session = null;
        let j1 = null;
        let firstError = null;
        const note = (err) => {
          firstError ??= msg(err);
        };
        let f14 = null;
        try {
          try {
            j1 = await openJ1Log();
          } catch (err) {
            AGG.j1 = { error: `J1 could not be opened: ${msg(err)}` };
          }
          session = await open(ID1);
          const { page } = session;
          const t0 = Date.now();
          try {
            f14 = await fullSpeedRun(H, page);
          } catch (err) {
            f14 = { error: msg(err) };
          }
          await toControl(page);
          try {
            AGG.induced = await linkChecks(page);
          } catch (err) {
            AGG.induced = { error: msg(err) };
          }
          await toControl(page);
          await soak(page, t0 + SOAK1_MS);
        } catch (err) {
          note(err);
        } finally {
          if (session) {
            await motionOff(session.page);
            await collect(session.page, ID1);
            await session.browser.close().catch(() => {});
          }
          if (j1) {
            await closeJ1Log(j1);
            AGG.j1 = readJ1(j1);
            try {
              mkdirSync(ARTIFACTS, { recursive: true });
              writeFileSync(join(ARTIFACTS, 'HIL-SOAK-j1.log'), j1Text(j1));
            } catch {
              /* the artifact is a convenience */
            }
          }
        }

        // HIL-FAULT-14. A stall the recording shows was real (the encoder past
        // the guard's band for its 500 ms while the command stayed inside
        // Velocity Max) is a motor that did not follow, not a false stall: the
        // behaviour cannot be judged until a person sees to the drive.
        const realStall = (() => {
          if (!f14 || f14.error || f14.run.end === 'Test Complete!') return null;
          const { run, loss } = f14;
          const stalls = framesIn(run.clickAt, (run.endAt ?? run.clickAt) + 1500).filter((f) => f.f === SERVO_STALL);
          const vmax = H.machineLimits()?.maxVelMmS ?? 30;
          const followed = !loss || (loss.bandMs < STALL_BAND_MS - 50 && loss.maxErr <= STALL_CEILING_MM && !loss.travelShort);
          if (!stalls.length || followed || !loss.climb || loss.climb.cmdMax > vmax * 1.02) return null;
          // The stall's window on this page: from Run to the first NONE frame after the last SERVO_STALL one.
          const part = AGG.parts.find((p) => p.scenario === ID1);
          const log = part?.frames.log ?? [];
          let last = -1;
          log.forEach((f, i) => {
            if (f.at >= run.clickAt && f.f === SERVO_STALL) last = i;
          });
          const cleared = last >= 0 ? log.slice(last + 1).find((f) => f.f === 0) : null;
          return { stalls, vmax, until: cleared?.at ?? part?.readAt ?? Infinity };
        })();
        if (realStall) {
          const { run, loss, stats } = f14;
          const evidence =
            `run ${run.name} ended "${run.end}" ${f1((run.endAt - run.clickAt) / 1000)} s after Run with SERVO_STALL; ${describeLoss(loss)}; ` +
            `CSV ${describeMotion(stats)}`;
          AGG.trueStall = { scenario: ID1, from: run.clickAt, until: realStall.until, evidence };
          const rule =
            loss.maxErr > STALL_CEILING_MM
              ? `fell ${f3(loss.maxErr)} mm behind, past the stall guard's ${STALL_CEILING_MM} mm ceiling (DEV_SERVO_STALL_CEILING_UM)`
              : loss.bandMs >= STALL_BAND_MS - 50
                ? `stayed over the stall guard's ${STALL_BAND_MM} mm band for ${ms0(loss.bandMs)} (DEV_SERVO_STALL_BAND_UM, stallBandTicks 500)`
                : `covered under a quarter of ${STALL_TRAVEL_MM} mm of commanded travel (DEV_SERVO_STALL_TRAVEL_UM, stallProgressDen 4)`;
          L.blocked(
            'HIL-FAULT-14',
            `the bench's motor did not follow: at a commanded ${f1(loss.climb.cmd)} mm/s (Velocity Max ${realStall.vmax}) the ` +
              `encoder ran at ${f1(loss.climb.enc)} mm/s and ${rule}, dev_servo.c: the SERVO_STALL was true, the drive losing ` +
              `steps, not a false one (a healthy drive follows this program within 0.1 mm) — ${evidence}. Needs a person to check the ` +
              'drive and motor (current setting and heat, supply voltage, the coupling and the encoder mount); then rerun ' +
              'HIL-SOAK: the 46 s program should complete with Fault: NONE throughout and |setpoint-position| near 0.1 mm',
          );
        }
        if (!realStall) await L.check('HIL-FAULT-14', async () => {
          assert(f14 && !f14.error, `the full-speed run did not happen: ${f14?.error ?? firstError ?? 'not reached'}`);
          const { run, stats, live, loss } = f14;
          const frames = framesIn(run.clickAt, (run.endAt ?? run.clickAt) + 1500);
          const faults = frames.filter((f) => f.f !== 0);
          const durS = run.endAt ? (run.endAt - run.clickAt) / 1000 : null;
          const evidence =
            `run ${run.name} ended "${run.end ?? 'never'}" ${durS === null ? '' : `${f1(durS)} s after Run (the program is ~46 s)`}; ` +
            `${frames.length} state frames in it, faults ${faults.length ? [...new Set(faults.map((f) => faultName(f.f)))].join(', ') : 'none'}; ` +
            `live: |commanded-position| peak ${f3(live?.fe)} mm, speed peak ${f1(live?.vmax)} mm/s over 100 ms, ${live?.reversals ?? '?'} reversals above 10 mm/s; ` +
            `CSV: ${stats ? `${describeMotion(stats)}; ${describeLoss(loss)}` : `not downloaded (${f14.downloadError})`}`;
          if (loss && faults.some((f) => f.f === SERVO_STALL)) {
            const held = loss.bandMs >= STALL_BAND_MS - 50 || loss.maxErr > STALL_CEILING_MM || loss.travelShort;
            assert(
              false,
              held
                ? `SERVO_STALL after a command past Velocity Max (peak ${f1(loss.climb?.cmdMax)} mm/s while the error climbed): ${evidence}`
                : `a false stall: SERVO_STALL with the encoder never over the guard's ${STALL_BAND_MM} mm band for ${STALL_BAND_MS} ms, ` +
                    `past its ${STALL_CEILING_MM} mm ceiling, or short of a quarter of ${STALL_TRAVEL_MM} mm of travel: ${evidence}`,
            );
          }
          assert(run.end === 'Test Complete!', `the run did not complete: ${evidence}`);
          assert(faults.length === 0, `a fault during the run: ${evidence}`);
          assert(frames.length >= 30, `too few state frames to judge the run: ${evidence}`);
          // The moves were what the program says: from the 1 kHz recording when it
          // could be downloaded, else from the live stream (host-timed, so looser).
          if (stats) {
            assert(stats.vmax >= 27, `the legs never reached Velocity Max (30 mm/s): ${evidence}`);
            assert(stats.reversals >= 10, `fewer than 10 reversals: ${evidence}`);
            assert(stats.cruiseS >= 18, `no 20 s cruise: ${evidence}`);
          } else {
            assert(live && live.vmax >= 25 && live.reversals >= 10, `the live stream does not show full-speed reversals: ${evidence}`);
            assert(durS >= 44, `the run was shorter than its program (no 20 s cruise): ${evidence}`);
          }
          return `${evidence}. The 20 s cruise is at 2 mm/s: 60 mm of allowed travel caps a Velocity Max cruise at ` +
            '~1.2 s per leg here, which the twelve legs repeat (each above the 500 ms stall band)';
        });

        if (lastSelected() === ID1) await judgeAggregate(H, L, firstError);
        closeOut(L, ID1, firstError);
        v.settle();
        if (firstError) throw new Error(firstError);
      },
    },
    {
      id: ID2,
      name: 'Soak 2: two profile writes rebooted into from the prompt, a 60 s recorded test, Run straight after it, its download straight after that, Enable + 1 mm jog, an abort, a limit stop, toast probes, a wrapped recording',
      async run() {
        const v = H.verdicts(ID2);
        const L = ledger(v);
        const bench = H.machine().config;
        assert(bench && typeof bench === 'object', 'the runner has no bench profile (HIL preflight did not run)');
        let session = null;
        let firstError = null;
        const note = (err) => {
          firstError ??= msg(err);
        };
        let profileTouched = false;
        const W = {}; // the WDOG evidence
        let wrapped = null;
        try {
          session = await open();
          const { page } = session;
          const t0 = Date.now();

          // Two profile writes, each rebooted into from the Reboot needed
          // prompt; before the monitor starts, so the reboots' disconnects
          // are not in the soak's gaps or state frames (the extras recorder
          // sees them).
          const list = [];
          try {
            profileTouched = true;
            await profileWrites(H, page, bench, list);
            profileTouched = list.some((w) => w.off?.length);
            AGG.writes = { list };
          } catch (err) {
            AGG.writes = { list, error: msg(err) };
          }
          await H.dismissRebootPrompt(page).catch(() => 0);
          await monitor(page, ID2);

          // ── HIL-WDOG-01/02: SIXTY, AFTER straight after, SIXTY's download straight after that ──
          await H.seedProfiles(page, { sample: SAMPLE, motion: SIXTY });
          await H.seedProfiles(page, { sample: SHORT_SAMPLE, motion: AFTER });
          await H.seedProfiles(page, { sample: SAMPLE, motion: ABORT });
          await H.seedProfiles(page, { sample: SHORT_SAMPLE, motion: LIMIT });
          // The programs' sample frame: the gauge zeroed at machine 0.
          await H.zeroLength(page);
          await openRunner(page);
          try {
            const sixty = await startRun(page, ID2, SAMPLE.serial, SIXTY.name);
            W.sixty = sixty;
            assert(sixty.started, `the 60 s test did not start (${await runnerMessage(page)})`);
            await page.getByRole('button', { name: 'Test running…' }).waitFor({ timeout: 8000 });
            // AFTER is chosen while SIXTY runs, so Run starts it.
            await choose(page, SAMPLE.serial, AFTER.name);
            const c = await chain(page, { sixtyName: sixty.name, sixtyClickAt: sixty.clickAt });
            W.chain = c;
            sixty.endAt = c.sixtyEnd?.at ?? null;
            sixty.end = c.sixtyEnd?.Message ?? null;
            if (c.runClickAt) {
              const name = await newestRunAfter(page, sixty.name).catch(() => null);
              const after = { scenario: ID2, name, motion: AFTER.name, clickAt: c.runClickAt, started: false };
              after.endAt = c.afterEnd?.at ?? null;
              after.end = c.afterEnd?.Message ?? null;
              const startedLog = name ? (await loggedSince(page, c.runClickAt, 'test-started')).find((e) => e.msg === name) : null;
              after.started = Boolean(startedLog);
              after.startedAt = startedLog?.t ?? null;
              AGG.runs.push(after);
              W.after = after;
            }
            if (c.downloadClickAt) {
              try {
                await awaitDownload(page, sixty.name, c.downloadClickAt - 1, H.RUN_WAIT_MS);
              } catch (err) {
                W.downloadError = msg(err);
                // The operator's next move: press Download data again, once the link is back.
                W.quietAfterMs = await awaitLinkQuiet(page);
                const again = await pageWall(page);
                await press(rowOf(page, sixty.name).getByRole('button', { name: /Download data/i }), { timeout: DEVICE_WAIT_MS });
                await awaitDownload(page, sixty.name, again, H.RUN_WAIT_MS).catch((e) => {
                  W.downloadError += `; again: ${msg(e)}`;
                });
              }
              W.downloadDoneAt = await pageWall(page);
              const text = await runFile(page, sixty.name, 'csv');
              keepCsv(ID2, sixty.name, text);
              W.sixtyCsv = text ? motionStats(text) : null;
            }
            const dl = await loggedSince(page, sixty.clickAt, 'download-done');
            W.download = dl.find((e) => e.msg === sixty.name) ?? null;
            W.downloadFailed = (await loggedSince(page, sixty.clickAt, 'download-failed')).filter((e) => e.data?.testName === sixty.name);
            if (W.after?.name) {
              W.afterRow = await rowOf(page, W.after.name)
                .locator('.badge')
                .first()
                .getAttribute('class')
                .catch(() => null);
            }
          } catch (err) {
            W.error = msg(err);
          }

          // Enable motion still works, and a 1 mm jog moves 1 mm.
          try {
            await page.goto(`${APP_URL}#/control`);
            await page.getByText('Test: idle').waitFor({ timeout: DEVICE_WAIT_MS });
            await clearStallIfShown(page);
            const disable = page.getByRole('button', { name: 'Disable motion' });
            if (await disable.count()) {
              await press(disable);
              await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
            }
            await press(page.getByRole('button', { name: 'Enable motion' }));
            W.reEnabled = await page
              .getByText('Motion: enabled')
              .waitFor({ timeout: DEVICE_WAIT_MS })
              .then(() => true, () => false);
            if (W.reEnabled) {
              // The jog fields unlock once motion is on.
              await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').fill('1');
              await page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input').fill('5');
            }
            W.jog = W.reEnabled ? await jog(page, true) : { ok: false, why: 'motion did not enable' };
            W.fault = ((await page.locator('span.badge', { hasText: /^Fault:/ }).first().textContent()) ?? '').trim();
            AGG.jogs += 1;
          } catch (err) {
            W.enableError = msg(err);
          }

          // A test aborted by a disable; one stopped by its sample limit.
          try {
            await openRunner(page);
            const abort = await startRun(page, ID2, SAMPLE.serial, ABORT.name);
            if (abort.started) {
              await page.getByRole('button', { name: 'Test running…' }).waitFor({ timeout: 8000 });
              await sleep(1500);
              await page.evaluate(async () => {
                const { useStore } = await import('/src/store/useStore.ts');
                await useStore.getState().setMotionEnabled(false);
              });
              const end = await awaitNote(page, abort.clickAt, TERMINAL.source, 15_000);
              abort.endAt = end?.at ?? null;
              abort.end = end?.Message ?? null;
            }
            await page.evaluate(async () => {
              const { useStore } = await import('/src/store/useStore.ts');
              await useStore.getState().zeroLength();
            });
            await sleep(1500);
            const limit = await startRun(page, ID2, SHORT_SAMPLE.serial, LIMIT.name);
            if (limit.started) {
              const end = await awaitNote(page, limit.clickAt, TERMINAL.source, 25_000);
              limit.endAt = end?.at ?? null;
              limit.end = end?.Message ?? null;
            }
            await page.getByRole('button', { name: 'Run test' }).waitFor({ timeout: DEVICE_WAIT_MS }).catch(() => {});
          } catch (err) {
            AGG.problems.push(`abort/limit runs: ${msg(err)}`);
          }

          // A wrapped recording through the download's decode.
          try {
            wrapped = await wrappedRecording(page);
          } catch (err) {
            wrapped = { error: msg(err) };
          }

          // More soak, until the two scenarios have soaked SOAK_MIN (and this one stays under ~6 min).
          try {
            await toControl(page);
            const live = (await pageWall(page)) - (await page.evaluate(() => window.__soak.startedAt));
            const need = SOAK_MIN * 60_000 + 20_000 - soakedMs() - live - 55_000;
            const room = SCENARIO_CAP_MS - (Date.now() - t0) - 55_000;
            const pad = Math.max(0, Math.min(need, room));
            if (pad > 0) {
              await soak(page, Date.now() + pad);
            }
            await motionOff(page);
          } catch (err) {
            note(err);
          }

          // The toast probes, once every real toast has had time to leave by itself.
          try {
            await sleep(8500);
            AGG.probes = await toastProbes(page);
          } catch (err) {
            AGG.probes = { error: msg(err) };
          }
        } catch (err) {
          note(err);
        } finally {
          if (session) {
            const { page } = session;
            await motionOff(page);
            if (profileTouched) {
              try {
                await H.dismissRebootPrompt(page).catch(() => 0);
                const w = await writeAndReboot(H, page, bench);
                if (w.off.length) AGG.problems.push(`the bench profile's ${w.off.join(', ')} did not go back`);
                else profileTouched = false;
              } catch (err) {
                AGG.problems.push(`could not put the bench profile back: ${msg(err)}`);
              }
            }
            await collect(page, ID2);
            await session.browser.close().catch(() => {});
          }
        }

        // HIL-WDOG-01
        const failedDl = (W.downloadFailed ?? []).map((e) => `${e.msg} after ${e.data?.requests} requests (${ms0(e.data?.durMs)})`);
        const dlText = () => {
          const ok = W.download?.data;
          return `${failedDl.length ? `download failed ${failedDl.join(', then ')}${ok ? ', then ' : ''}` : 'download '}` +
            `${ok ? `${ok.bytes} B in ${ok.requests} requests, ${ms0(ok.durMs)}, ${ok.nackRetries} NACK retries` : (failedDl.length ? '' : 'not done')}`;
        };
        await L.check('HIL-WDOG-01', async () => {
          assert(W.sixty, `the 60 s test did not run: ${W.error ?? firstError ?? 'not reached'}`);
          const s = W.sixty;
          const until = W.downloadDoneAt ?? (s.endAt ?? s.clickAt) + 1000;
          const frames = framesIn(s.clickAt, until);
          const faults = frames.filter((f) => f.f !== 0);
          const evidence =
            `60 s test ${s.name} ended "${s.end ?? 'never'}"${s.endAt ? ` ${f1((s.endAt - s.clickAt) / 1000)} s after Run` : ''}; ` +
            `${dlText()}; CSV ${describeMotion(W.sixtyCsv)}; ${frames.length} state frames from Run to the end of the download, ` +
            `faults ${faults.length ? [...new Set(faults.map((f) => faultName(f.f)))].join(', ') : 'none'}, largest live-sample gap ` +
            `${ms0(maxGapIn(s.clickAt, until))}; then Enable ${W.reEnabled ? 'worked' : `FAILED ${W.enableError ?? ''}`}, 1 mm jog ` +
            `${W.jog?.ok ? 'moved 1 mm' : `FAILED (${W.jog?.why ?? W.enableError ?? 'not reached'})`}, "${W.fault ?? '?'}"`;
          assert(s.end === 'Test Complete!', `the 60 s test did not complete: ${evidence}`);
          assert(faults.length === 0, `a fault during the test or its download: ${evidence}`);
          assert(frames.length >= 60, `too few state frames to cover the test: ${evidence}`);
          assert(W.reEnabled && W.jog?.ok, `Enable motion or the jog failed afterwards: ${evidence}`);
          assert(W.fault === 'Fault: NONE', `the machine is faulted afterwards: ${evidence}`);
          assert(W.download && W.sixtyCsv, `the 60 s run could not be downloaded, so no clean download was watched (the ` +
            `download bug: a chunk unanswered for 2 s ends the whole download, and polls go unanswered for seconds after): ${evidence}`);
          assert(W.sixtyCsv.durS >= 59, `the recording is short of 60 s: ${evidence}`);
          return `${evidence}${failedDl.length ? '. Polls went unanswered for seconds after the failed attempt, so a transient fault there would not show' : ''}`;
        });

        // HIL-WDOG-02
        await L.check('HIL-WDOG-02', async () => {
          const c = W.chain;
          assert(c, `the chain did not run: ${W.error ?? firstError}`);
          const s = W.sixty;
          const a = W.after;
          const runDelay = c.runClickAt && s.endAt ? c.runClickAt - s.endAt : null;
          const dlDelay = c.downloadClickAt && a?.endAt ? c.downloadClickAt - a.endAt : null;
          const w1 = [c.runClickAt ?? 0, (a?.startedAt ?? c.runClickAt ?? 0) + 1500];
          const w2 = [c.downloadClickAt ?? 0, W.downloadDoneAt ?? (c.downloadClickAt ?? 0) + 5000];
          const g1 = c.runClickAt ? maxGapIn(w1[0] - 200, w1[1]) : null;
          const g2 = c.downloadClickAt ? maxGapIn(w2[0], w2[1]) : null;
          const f1s = framesIn(w1[0], (a?.endAt ?? w1[1]) + 1500).filter((f) => f.f !== 0);
          const f2s = framesIn(w2[0], w2[1] + 1500).filter((f) => f.f !== 0);
          const timeouts = logsIn(w2[0], w2[1]).filter((e) => e.tag === 'timeout').length;
          const evidence =
            `Run pressed ${ms0(runDelay)} after "${s.end}" (as soon as the app enabled it${c.runNeverEnabled ? ': it never did' : ''}` +
            `${c.dialog ? `; the pre-run check asked ${JSON.stringify(c.dialog)} and Run anyway was pressed` : ''}); ` +
            `${a?.name ?? 'the next test'} ${a?.started ? `started ${ms0(a.startedAt - c.runClickAt)} after the press` : 'did NOT start'}, ` +
            `ended "${a?.end ?? 'never'}", row ${W.afterRow ?? '?'}; largest gap ${ms0(g1)}, faults ${f1s.length ? [...new Set(f1s.map((f) => faultName(f.f)))].join(', ') : 'none'}. ` +
            `Download of the 60 s run (the largest) pressed on Test runs ${ms0(dlDelay)} after "${a?.end}"${c.downloadButton ? ` (button ${c.downloadButton})` : ''}` +
            `${c.rowShownAt ? '' : ' (its row never showed)'}: ` +
            `${dlText()}; ${timeouts} response timeouts, largest live-sample gap ${ms0(g2)}, ` +
            `faults ${f2s.length ? [...new Set(f2s.map((f) => faultName(f.f)))].join(', ') : 'none'}`;
          assert(c.sixtyEnd && c.runClickAt, `Run was not pressed after the 60 s test: ${evidence}`);
          assert(runDelay <= 1500, `Run was not pressed straight after the completion: ${evidence}`);
          assert(a?.started && a.end === 'Test Complete!', `the test pressed straight after did not run to completion: ${evidence}`);
          assert(c.downloadClickAt && dlDelay <= 200, `the download was not started straight after the test: ${evidence}`);
          const wd = [...f1s, ...f2s].filter((f) => f.f === 1 || f.f === 2);
          assert(wd.length === 0 && f1s.length === 0 && f2s.length === 0, `a fault while COMM was busy: ${evidence}`);
          assert(g1 < 500 && g2 < 500, `a live-sample gap of 500 ms or more: ${evidence}`);
          assert(failedDl.length === 0 && W.download, `the download did not complete in one go: ${evidence}`);
          return evidence;
        });

        // HIL-REC-13
        await L.check('HIL-REC-13', async () => {
          assert(wrapped && !wrapped.error, `the synthetic recording did not decode: ${wrapped?.error ?? firstError}`);
          const t = wrapped.csv.trim().split('\n').slice(1).map((l) => Number(l.split(',')[0]));
          const back = t.findIndex((x, i) => i > 0 && x < t[i - 1]);
          const real = W.sixtyCsv ? `the bench's 60 s recording's time column is ${W.sixtyCsv.monotonic ? 'monotonic' : 'NOT monotonic'} raw firmware us` : '';
          const evidence = `six StoredSamples 1 ms apart across the uint32 us wrap (${wrapped.times.join(', ')}) decoded by ` +
            `decodeBinarySampleDataToCSV, the download's decode (DeviceSession.worker.ts:1004), give time_us ${t.join(', ')}; ${real}`;
          assert(back < 0, `time_us runs backwards at row ${back + 1} (${t[back - 1]} then ${t[back]}): the app writes the firmware's ` +
            `uint32 time as is (sample.ts:36), so a recording past 4294.97 s (71.6 min) restarts its time at 0 — ${evidence}`);
          return evidence;
        });

        if (lastSelected() === ID2) await judgeAggregate(H, L, firstError);
        closeOut(L, ID2, firstError);
        if (AGG.problems.length) console.log(`    (notes: ${AGG.problems.join(' | ')})`);
        v.settle();
        if (firstError) throw new Error(firstError);
      },
    },
  ];
}
