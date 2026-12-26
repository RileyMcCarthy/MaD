/* global document, performance, setTimeout, setInterval, clearInterval, console */
/**
 * HIL-MAIN-MOTION: main's look-ahead (#343) and waveform editor (#344) on the
 * real machine (e2e/hil/behaviours.json, scenario NEW:HIL-MAIN-MOTION).
 *
 *   HIL-MAIN-MOTION-JUNCTION  same-direction moves blend through a junction
 *                             (TEST-35), a junction no faster than the next
 *                             move can stop in (TEST-36), a reversal rests
 *                             only on the trajectory (TEST-37)
 *   HIL-MAIN-MOTION-STAGED    STOP / Disable with a move staged: it never runs
 *                             (SAFE-32)
 *   HIL-MAIN-MOTION-SETTLE    look-ahead stops at a dwell, a wave and the end
 *                             (TEST-38)
 *   HIL-MAIN-MOTION-SPEED     motion keeps its timing on the production image,
 *                             J1 silent throughout (SERVO-05)
 *   HIL-MAIN-MOTION-WAVE      the editor's waveforms: Preview against the
 *                             machine, a negative amplitude, a chirp
 *                             (PROF-19, TEST-39, SERVO-06, SERVO-07)
 *   HIL-MAIN-MOTION-REFUSE    chirps with holds, skew, a triangle or an end
 *                             beyond the machine are refused (SERVO-08)
 *
 * Every run is a user's run (Control's New test, Run test, Download data on
 * Test runs) and is measured on the machine's own 1 kHz recording
 * (new-motion-lib.mjs): time_us, the encoder (position) and the trajectory
 * (setpoint), both in Sample coordinates. Each run starts from Sample 0 at
 * machine 5 mm (new-motion-lib.mjs zeroHere: until the first Home nothing may
 * end below the power-up point, so the zero is parked with room below). The bench: a free motor, 2400
 * counts/mm, the servo's In-Position Window from the profile (2 counts at
 * its default 1 um), Vmax 30, Amax 200. Moves stay within 50 mm of
 * machine 5 at 20 mm/s or less; motion goes off in every finally.
 *
 * Two things about the recording shape the checks:
 *   - its trajectory column can hold a stale value for a debug line (~6 ms)
 *     wherever the CONTROL cog prints, which is at every handover and move
 *     start (the always-on debug log blocks the cog): speeds at a junction are
 *     taken from the encoder, and TEST-35 reports the freeze itself;
 *   - it samples the encoder on another cog's tick than the servo judges it,
 *     so "within the window" at a given instant allows one count more.
 *
 * The bench motor: since about 02:57 UTC on 2026-11-13 it intermittently
 * fails to follow (lost steps, SERVO_STALL) on this same image. A scenario
 * first jogs 2 mm out and back (motorGate), and a run the motor could not
 * follow is run once more; a part the motor could not run twice is BLOCKED
 * with what was seen, not FAILed (the user set the motor aside for now).
 */
import { newSilPage, connectToSil, press, enableMotion, waitPageTime, APP_URL, DEVICE_WAIT_MS } from '../fixtures.mjs';
import { recordToasts, toastsSince, pageNow, setField } from './safety-probe.mjs';
import { openJ1Log } from './new-port-tap.mjs';
import { HIL_DEBUG_IMAGE } from '../hil-reset.mjs';
import { inPosition } from '../hil-profile.mjs';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  COMPLETE,
  lin,
  dwell,
  sine,
  chirp,
  sampleProfile,
  seed,
  runOnce,
  downloadRun,
  historyStatus,
  motionOff,
  dropUnsaved,
  installFrames,
  sendFrame,
  openBytes,
  machineState,
  liveSample,
  idxAt,
  speedAt,
  slope,
  firstIdx,
  longestRun,
  motionStart,
  testEndT,
  gapsIn,
  turningPoints,
  extremeCentreT,
  ledger,
  bugFail,
  stallSeen,
  STALL_MM,
  stallBlock,
  zeroHere,
  readyInPlace,
  freshTracking,
  motorGate,
  verdictOf,
  ending,
  keepArtifact,
  appLog,
  f3,
  f2,
  f1,
  msg,
  sleep,
  END_RE,
  WAVE_REFUSED,
  WAVE_REFUSED_TEXT,
  WAVE_SHAPE_REFUSED,
  WAVE_SHAPE_REFUSED_TEXT,
} from './new-motion-lib.mjs';

const SAMPLE = 'MM-Sample';
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

/** One encoder count (mm) and the servo's In-Position Window, in counts and in mm (2 counts on this bench). */
let COUNT = 1 / 2400;
let WINDOW_COUNTS = 2;
let WINDOW = WINDOW_COUNTS * COUNT;
/** The profile's Settling Time, s (1000 ms on this bench). */
let SETTLING_S = 1;
function countsFromProfile(H) {
  const config = H.machine()?.config;
  const per = Number(config?.['Encoder (step/mm)']);
  if (Number.isFinite(per) && per > 0) {
    COUNT = 1 / per;
    WINDOW_COUNTS = inPosition(config).counts;
    WINDOW = WINDOW_COUNTS * COUNT;
    SETTLING_S = inPosition(config).settlingMs / 1000;
  }
}
/**
 * How far a trajectory's end sits from the round number it was asked for: the
 * host adds the gauge length and sends whole µm (gcode.ts, encodeMove), the
 * firmware truncates to counts (app_motion.c linearMove): under 1 µm.
 */
const TGT_TOL = 0.0012;
const um = (mm) => `${(mm * 1000).toFixed(2)} µm`;
const cnt = (mm) => `${(mm / COUNT).toFixed(1)} counts`;

// ── Pages and runs ──

async function openSession(motions) {
  const { browser, page, errors } = await newSilPage();
  await connectToSil(page);
  await recordToasts(page);
  await seed(page, { samples: [sampleProfile(SAMPLE)], motions });
  return { browser, page, errors };
}

/** Leave the machine safe; optionally rebooted. Never throws. */
async function wrapUp(H, s, { reboot = false } = {}) {
  if (!s) return;
  await motionOff(s.page);
  if (reboot) await H.reboot(s.page).catch((e) => console.log(`    (reboot at the end: ${msg(e)})`));
  await motionOff(s.page);
  await s.browser.close().catch(() => {});
}

/**
 * From machine 5 at Sample 0, run `motion` (or raw `gcode` through it) and
 * download its recording. Returns the run plus `s` (the recording).
 */
async function runRecordedOnce(H, page, { motion, motionId = null, gcode = null, during = null, label, endTimeoutMs = 90_000 }) {
  await zeroHere(H, page);
  const run = await runOnce(page, { sample: SAMPLE, motion, motionId, gcode, during, endTimeoutMs });
  if (!run.started) throw new Error(`${label}: the run did not start (the runner said '${run.message}')`);
  await waitPageTime(page, 1200);
  const fault = await page.evaluate(() => {
    const b = [...document.querySelectorAll('span.badge')].map((x) => (x.textContent ?? '').trim()).find((x) => x.startsWith('Fault:'));
    return b ? b.slice(7) : null;
  });
  // The upload's retries (a NACKed batch the app sent again), from the app log.
  const retries = (await appLog(page))
    .filter((e) => e.cat === 'proto' && e.tag === 'upload-retry' && e.t >= run.at - 1000)
    .map((e) => String(e.data?.reason ?? e.msg ?? '').slice(0, 90));
  const dl = await downloadRun(page, run.name, label);
  const track = freshTracking(dl.series);
  console.log(`      ${label}: run ${run.name} ended '${run.end}', Fault ${fault}, row '${dl.status}', ${dl.series.n} samples, following error ${um(track)}`);
  return { ...run, fault, track, retries, status: dl.status, s: dl.series };
}

/**
 * runRecordedOnce, but a run the bench's motor could not follow (a latched
 * SERVO_STALL, a lost-step following error, a jog that never arrived) is run
 * once more; stalled again, it returns { stalled: what was seen }.
 */
async function runRecorded(H, page, opts) {
  const seen = [];
  for (let k = 1; k <= 2; k += 1) {
    try {
      const r = await runRecordedOnce(H, page, { ...opts, label: k === 1 ? opts.label : `${opts.label}-again` });
      if (r.fault === 'SERVO_STALL' || r.track > STALL_MM) {
        seen.push(`${opts.label}: '${r.end}', Fault ${r.fault}, following error ${um(r.track)}`);
        continue;
      }
      return r;
    } catch (err) {
      if (!(await stallSeen(page, err))) throw err;
      seen.push(`${opts.label}: ${msg(err).slice(0, 160)}`);
      await motionOff(page);
    }
  }
  return { stalled: seen.join('; ') };
}

/** Judge part `label` of `id` on run `r`, or BLOCK it when the bench motor could not run it. */
function judge(L, scenario, id, label, r, fn) {
  if (r.stalled) {
    L.blocked(id, label, stallBlock(scenario, r.stalled));
    return Promise.resolve(false);
  }
  return L.part(id, label, fn);
}

// ═══ HIL-MAIN-MOTION-JUNCTION: TEST-35, TEST-36, TEST-37 ═══

const J35 = { name: 'MM-J35', moves: [lin(10, 5), lin(20, 5)] };
/** The runner's profile for the relative program (it runs `REL_GCODE` instead). */
const J35R = { name: 'MM-J35R', moves: [lin(10, 5)] };
const REL_GCODE = ['G90', 'G91', ...Array.from({ length: 10 }, () => 'G1 X1 F5'), 'G90', 'G122'];
/** A 1.5 s dwell first: a program shorter than the 1 s state poll never completes in History (BUG-48). */
const J36 = { name: 'MM-J36', moves: [dwell(1500), lin(10, 20), lin(10.1, 20)] };
const J37 = { name: 'MM-J37', moves: [lin(10, 5), lin(0, 5)] };

/**
 * The longest stretch the recorded setpoint held one value while the encoder
 * moved more than 5 µm: { ms, at (mm), ran (mm the encoder moved), vEnc }.
 */
function setpointFreeze(s) {
  let best = { ms: 0, at: NaN, ran: 0, vEnc: NaN };
  let a = 0;
  for (let i = 1; i <= s.n; i += 1) {
    if (i < s.n && s.sp[i] === s.sp[a]) continue;
    const ran = s.p[i - 1] - s.p[a];
    const ms = (s.t[i - 1] - s.t[a]) * 1000;
    if (Math.abs(ran) > 0.005 && ms > best.ms) best = { ms, at: s.sp[a], ran, vEnc: ran / Math.max(1e-6, s.t[i - 1] - s.t[a]) };
    a = i;
  }
  return best;
}

function check35abs(r) {
  const s = r.s;
  const bad = [];
  if (r.end !== COMPLETE) bad.push(`the run ended '${r.end}', not '${COMPLETE}'`);
  const j = firstIdx(s.n, (i) => s.sp[i] >= 10);
  if (j < 0) throw new Error(`the trajectory never reached 10 mm (max ${f3(Math.max(...s.sp))})`);
  const a = idxAt(s.t, s.t[j] - 0.05);
  const b = idxAt(s.t, s.t[j] + 0.05);
  const vSp = slope(s.t, s.sp, a, b);
  const vP = slope(s.t, s.p, a, b);
  if (!(vSp > 4.75 && vSp <= 5.25)) bad.push(`setpoint crossed 10 mm at ${f3(vSp)} mm/s (want 4.75-5.25)`);
  if (!(vP > 4.75 && vP <= 5.25)) bad.push(`position crossed 10 mm at ${f3(vP)} mm/s (want 4.75-5.25)`);
  const near = longestRun(s, (i) => Math.abs(s.p[i] - 10) <= WINDOW);
  const still = longestRun(s, (i) => Math.abs(s.p[i] - 10) <= WINDOW && Math.abs(speedAt(s, s.p, i, 0.005)) < 0.1);
  if (still.s > 0.02) bad.push(`the carriage stood within ${WINDOW_COUNTS} counts of 10 mm at under 0.1 mm/s for ${(still.s * 1000).toFixed(0)} ms (want <= 20)`);
  const k20 = firstIdx(s.n, (i) => s.sp[i] >= 20 - TGT_TOL);
  let drop = 0;
  let jump = 0;
  for (let i = 1; i <= (k20 < 0 ? s.n - 1 : k20); i += 1) {
    drop = Math.max(drop, s.sp[i - 1] - s.sp[i]);
    jump = Math.max(jump, Math.abs(s.sp[i] - s.sp[i - 1]) / Math.max(1e-4, s.t[i] - s.t[i - 1]));
  }
  if (drop > 1e-6) bad.push(`the setpoint went back by ${um(drop)} before reaching 20 mm`);
  const frz = setpointFreeze(s);
  if (jump > 5 * 1.3) {
    bad.push(
      `NEW-BUG (recorded trajectory freezes at a handover): the recorded setpoint held ${f1(frz.ms)} ms at ${f3(frz.at)} mm while the ` +
        `encoder ran on ${um(frz.ran)} (${f2(frz.vEnc)} mm/s), then stepped at ${f2(jump)} mm/s; want a continuous setpoint (<= 5 mm/s per sample)`,
    );
  }
  const e = ending(s);
  if (Math.abs(e.sp - 20) > TGT_TOL) bad.push(`the trajectory ended at ${f3(e.sp)} mm, not 20.000`);
  if (Math.abs(e.p - e.sp) > WINDOW + 1e-9) bad.push(`the encoder ended ${cnt(e.p - e.sp)} from the target (want within ${WINDOW_COUNTS})`);
  return verdictOf(
    bad,
    `crossed 10 mm at ${f3(vSp)} mm/s (setpoint) / ${f3(vP)} mm/s (encoder) over ±50 ms; longest stand within ${WINDOW_COUNTS} counts of 10 mm ` +
      `${(near.s * 1000).toFixed(0)} ms, still there ${(still.s * 1000).toFixed(0)} ms; setpoint never went back (max ${um(drop)}), ` +
      `largest step ${f2(jump)} mm/s; ended ${f3(e.p)} mm, ${cnt(e.p - e.sp)} from the target ${f3(e.sp)}; '${r.end}'`,
  );
}

function check35rel(r) {
  const s = r.s;
  const bad = [];
  if (r.end !== COMPLETE) bad.push(`the run ended '${r.end}' with Fault ${r.fault}, not '${COMPLETE}'`);
  const i0 = motionStart(s);
  if (i0 < 0) throw new Error('nothing moved');
  // The encoder at rest before the first move (5 ms before the recorded trajectory moves: it can lag a tick).
  const pStart = s.p[Math.max(0, i0 - 5)];
  let lag = 0;
  for (let i = i0; i < s.n; i += 1) lag = Math.max(lag, s.sp[i] - s.p[i]);
  const e = ending(s);
  const chain = e.sp - pStart - 10;
  const off = e.p - e.sp;
  // The recording is in whole nm, so a count reads as 416 or 417 nm: compare with 1 nm to spare.
  const endOff = e.p - pStart - 10;
  if (Math.abs(endOff) > WINDOW + 1e-6) bad.push(`the ten +1 mm moves ended ${cnt(endOff)} from start + 10.000 mm (start ${f3(pStart)}; want within ${WINDOW_COUNTS} counts)`);
  if (Math.abs(chain) > COUNT + 1e-6) bad.push(`their trajectory ended ${cnt(chain)} from start + 10.000 mm (a target measured from the encoder, not the move before, drifts)`);
  // Each 1 mm junction: the encoder's speed there (information: the moves blend).
  const vj = [];
  for (let k = 1; k <= 9; k += 1) {
    const j = firstIdx(s.n, (i) => s.sp[i] - pStart >= k, i0);
    if (j > 0) vj.push(slope(s.t, s.p, idxAt(s.t, s.t[j] - 0.02), idxAt(s.t, s.t[j] + 0.02)));
  }
  const iEnd = firstIdx(s.n, (i) => Math.abs(s.sp[i] - e.sp) < 1e-6, i0);
  return verdictOf(
    bad,
    `start ${f3(pStart)} mm, encoder ended ${cnt(endOff)} from start + 10.000 (trajectory ${cnt(chain)}, the start read to a count; encoder ${cnt(off)} from the target); ` +
      `largest following error ${um(lag)}; ` +
      `junction speeds ${vj.map(f2).join('/')} mm/s; trajectory took ${f3(s.t[iEnd] - s.t[i0])} s (plan 2.025); '${r.end}'`,
  );
}

function check36(r) {
  const s = r.s;
  const bad = [];
  if (r.end !== COMPLETE) bad.push(`the run ended '${r.end}', not '${COMPLETE}'`);
  const j = firstIdx(s.n, (i) => s.sp[i] >= 10);
  if (j < 0) throw new Error(`the trajectory never reached 10 mm (max ${f3(Math.max(...s.sp))})`);
  // The carriage's speed through 10 mm (encoder, ±2 ms): the recorded trajectory can hold a stale
  // value just there, at the handover (NEW-BUG: the CONTROL cog blocks on the debug log).
  const jp = firstIdx(s.n, (i) => s.p[i] >= 10);
  const vSp = speedAt(s, s.sp, j, 0.001);
  const vP = slope(s.t, s.p, idxAt(s.t, s.t[jp] - 0.002), idxAt(s.t, s.t[jp] + 0.002));
  // Where it slowed through 19.6 mm/s braking from 20 toward 6.3: due at 10 - (19.6^2 - 6.32^2)/(2*200) = 9.14 mm.
  const iBrake = firstIdx(s.n, (i) => s.p[i] > 8.5 && slope(s.t, s.p, idxAt(s.t, s.t[i] - 0.002), idxAt(s.t, s.t[i] + 0.002)) < 19.6);
  const brakeAt = iBrake >= 0 ? s.p[iBrake] : NaN;
  if (!(vP >= 5.5 && vP <= 7)) {
    bad.push(
      `the carriage crossed 10 mm at ${f2(vP)} mm/s (want 5.5-7: sqrt(2*200*0.1) = 6.3)` +
        (brakeAt - 9.14 > 0.01 ? `: it was braking through 19.6 mm/s at ${f3(brakeAt)} mm, ${um(brakeAt - 9.14)} late (BUG-49: stage 1 brakes a tick or two late)` : ''),
    );
  }
  const over = Math.max(...s.sp) - 10.1;
  if (over > 0.05) bad.push(`the setpoint went ${um(over)} past 10.1 mm (want <= 50 µm)`);
  const e = ending(s);
  if (Math.abs(e.sp - 10.1) > TGT_TOL) bad.push(`the trajectory ended at ${f3(e.sp)} mm, not 10.100`);
  if (Math.abs(e.p - e.sp) > WINDOW + 1e-9) bad.push(`the encoder ended ${cnt(e.p - e.sp)} from the target (want within ${WINDOW_COUNTS})`);
  return verdictOf(
    bad,
    `the carriage crossed 10 mm at ${f2(vP)} mm/s (encoder, ±2 ms; recorded trajectory ${f2(vSp)}), through 19.6 mm/s braking at ${f3(brakeAt)} mm (due 9.14); ` +
      `setpoint max ${um(over)} past 10.1; ` +
      `ended ${f3(e.p)} mm, ${cnt(e.p - e.sp)} from the target ${f3(e.sp)}; '${r.end}'`,
  );
}

function check37(r) {
  const s = r.s;
  const bad = [];
  if (r.end !== COMPLETE) bad.push(`the run ended '${r.end}', not '${COMPLETE}'`);
  // How long the trajectory rests at 10: within the window and under 0.1 mm/s. The recorded
  // trajectory can hold a stale value through the handover's debug line (NEW-BUG: the CONTROL
  // cog blocks on the debug log), so the rest is judged on the encoder too and the shorter taken.
  const rest = longestRun(s, (i) => Math.abs(s.sp[i] - 10) <= WINDOW && Math.abs(speedAt(s, s.sp, i, 0.001)) < 0.1);
  if (rest.i < 0) throw new Error(`the trajectory never came to rest at 10 mm (max ${f3(Math.max(...s.sp))})`);
  const pTop = Math.max(...s.p);
  const restEnc = longestRun(s, (i) => Math.abs(s.p[i] - pTop) <= WINDOW && Math.abs(speedAt(s, s.p, i, 0.003)) < 0.1);
  if (Math.min(rest.s, restEnc.s) > 0.03) {
    bad.push(`the carriage rested at 10 mm for ${(restEnc.s * 1000).toFixed(0)} ms (encoder; trajectory ${(rest.s * 1000).toFixed(0)} ms; want about 30 ms at most)`);
  }
  // The turn's own target (10 mm as the machine holds it, under 1 µm off).
  const tgt = s.sp[rest.i];
  const top = s.p.reduce((m, x, i) => (x > s.p[m] ? i : m), 0);
  const topSp = Math.max(...s.sp);
  const turnOff = s.p[top] - tgt;
  // A reversal: the carriage may overshoot the turn, but within the Settling Time after the
  // command reached 10 mm it is back inside the In-Position Window of it.
  let iBack = Math.max(rest.i, top);
  while (iBack < s.n && s.p[iBack] > tgt + WINDOW + 1e-9) iBack += 1;
  const backS = iBack < s.n ? s.t[iBack] - s.t[rest.i] : null;
  if (backS === null || backS > SETTLING_S) {
    bad.push(
      `the carriage turned at ${f3(s.p[top])} mm, ${cnt(turnOff)} (${um(turnOff)}) past its 10 mm target, and ` +
        `${backS === null ? 'never came back inside the window' : `came back inside the ${WINDOW_COUNTS}-count window only ${(backS * 1000).toFixed(0)} ms`} ` +
        `after the command reached it (want within the Settling Time, ${(SETTLING_S * 1000).toFixed(0)} ms)`,
    );
  }
  // One count, as the recording gives it in whole nanometres.
  if (topSp - tgt > COUNT + 1e-6) bad.push(`the trajectory went ${um(topSp - tgt)} past 10 mm and came back before turning`);
  // The encoder when the trajectory left: the switch did not wait for it.
  const pAtTurn = s.p[rest.j];
  const e = ending(s);
  if (Math.abs(e.sp) > TGT_TOL) bad.push(`the trajectory ended at ${f3(e.sp)} mm, not 0.000`);
  if (Math.abs(e.p - e.sp) > WINDOW + 1e-9) bad.push(`the encoder ended ${cnt(e.p - e.sp)} from 0 (want within ${WINDOW_COUNTS})`);
  const i0 = motionStart(s);
  const iArr = firstIdx(s.n, (i) => Math.abs(s.sp[i] - e.sp) < 1e-6 && s.t[i] > s.t[top], i0);
  const tTraj = iArr > 0 ? s.t[iArr] - s.t[i0] : NaN;
  const plan = 2 * (10 / 5 + 5 / 200);
  return verdictOf(
    bad,
    `turned at ${f3(s.p[top])} mm (${cnt(turnOff)} from 10, back inside the ${WINDOW_COUNTS}-count window ` +
      `${backS === null ? 'never' : `${(backS * 1000).toFixed(0)} ms after the command reached it`}; trajectory max ${um(topSp - tgt)} past), rested ${(restEnc.s * 1000).toFixed(0)} ms ` +
      `(encoder; recorded setpoint ${(rest.s * 1000).toFixed(0)} ms) with the encoder ${cnt(pAtTurn - tgt)} from it when the setpoint left; trajectory out and back ` +
      `${f3(tTraj)} s against ${f3(plan)} s planned (the HIL base image rested ~240 ms here); ended ${cnt(e.p - e.sp)} from 0; '${r.end}'`,
  );
}

async function junction(H) {
  countsFromProfile(H);
  const SC = 'HIL-MAIN-MOTION-JUNCTION';
  const PARTS = {
    'HIL-TEST-35': ['absolute X10 then X20', 'ten relative +1 mm'],
    'HIL-TEST-36': ['X10 then X10.1 at 20 mm/s'],
    'HIL-TEST-37': ['X10 then X0'],
  };
  const L = ledger(H, SC, PARTS);
  let s = null;
  let j1 = null;
  let stopped = null;
  try {
    // J1's open resets the P2: a fresh machine; on the debug image its log is kept for the record.
    j1 = await openJ1Log();
    await j1.awaitReset();
    s = await openSession([J35, J35R, J36, J37]);
    const { page } = s;
    if (await motorGate(H, page, L, SC, PARTS)) {
      const a = await runRecorded(H, page, { motion: J35.name, label: 'HIL-MAIN-MOTION-J35' });
      await judge(L, SC, 'HIL-TEST-35', 'absolute X10 then X20', a, () => check35abs(a));
      const b = await runRecorded(H, page, { motion: J35R.name, gcode: REL_GCODE, label: 'HIL-MAIN-MOTION-J35R' });
      await judge(L, SC, 'HIL-TEST-35', 'ten relative +1 mm', b, () => check35rel(b));
      const c = await runRecorded(H, page, { motion: J36.name, label: 'HIL-MAIN-MOTION-J36' });
      await judge(L, SC, 'HIL-TEST-36', 'X10 then X10.1 at 20 mm/s', c, () => check36(c));
      const d = await runRecorded(H, page, { motion: J37.name, label: 'HIL-MAIN-MOTION-J37' });
      await judge(L, SC, 'HIL-TEST-37', 'X10 then X0', d, () => check37(d));
    }
  } catch (err) {
    stopped = err;
  } finally {
    await wrapUp(H, s);
    if (j1) {
      keepArtifact('HIL-MAIN-MOTION-JUNCTION.j1.txt', j1.text().replace(/[^\x20-\x7e\n]/g, '.'));
      await j1.close().catch(() => {});
    }
  }
  L.settle(stopped);
}

// ═══ HIL-MAIN-MOTION-STAGED: SAFE-32 ═══

const S32 = { name: 'MM-S32', moves: [lin(20, 2), lin(40, 2)] };

/**
 * In the page: wait for the carriage to start moving, let it run `afterMs`,
 * press `stop` ('estop' = the status bar's STOP, else 'Disable motion'), then
 * watch the position for `watchMs`, sending STOP if it ever moves more than
 * `guardMm` past where it was at the press. Returns the trace and times.
 */
function stopWhileStaged(page, { stop, afterMs = 2000, watchMs = 12_000, guardMm = 2 }) {
  return page.evaluate(
    async ({ stop, afterMs, watchMs, guardMm }) => {
      const now = () => performance.timeOrigin + performance.now();
      const live = () => globalThis.__madLive?.latest() ?? null;
      const pause = (ms) => new Promise((r) => setTimeout(r, ms));
      const txt = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
      const { useStore } = await import('/src/store/useStore.ts');
      const p0 = live()?.machinePosition;
      const out = { p0, rows: [], tMove: null, tStop: null, pStop: null, tripped: null, error: null };
      const t0 = now();
      while (Math.abs((live()?.machinePosition ?? p0) - p0) < 0.02) {
        if (now() - t0 > 20_000) {
          out.error = 'the carriage never started moving';
          return out;
        }
        await pause(5);
      }
      out.tMove = now();
      while (now() - out.tMove < afterMs) {
        const s = live();
        out.rows.push([now() - out.tMove, s?.machinePosition ?? null, s?.machineCommanded ?? null]);
        await pause(10);
      }
      const btn =
        stop === 'estop'
          ? document.querySelector('[data-testid="estop"]')
          : [...document.querySelectorAll('button')].find((b) => txt(b) === 'Disable motion');
      if (!btn || btn.disabled) {
        out.error = `no enabled ${stop} button to press`;
        void useStore.getState().emergencyStop();
        return out;
      }
      out.pStop = live()?.machinePosition ?? null;
      out.tStop = now() - out.tMove;
      btn.click();
      const tEnd = now() + watchMs;
      while (now() < tEnd) {
        const p = live()?.machinePosition ?? null;
        out.rows.push([now() - out.tMove, p]);
        if (out.tripped === null && p !== null && p > out.pStop + guardMm) {
          out.tripped = p;
          void useStore.getState().emergencyStop();
        }
        await pause(10);
      }
      return out;
    },
    { stop, afterMs, watchMs, guardMm },
  );
}

/** In the page: the position every 10 ms for `ms`: { first, min, max, n }. */
function holdTrace(page, ms) {
  return page.evaluate(async (ms) => {
    const pause = (x) => new Promise((r) => setTimeout(r, x));
    const t0 = performance.now();
    const ps = [];
    while (performance.now() - t0 < ms) {
      const s = globalThis.__madLive?.latest();
      if (s) ps.push(s.machinePosition);
      await pause(10);
    }
    return { first: ps[0], min: Math.min(...ps), max: Math.max(...ps), n: ps.length };
  }, ms);
}

/** What a stop-with-a-move-staged trace says: where it halted and whether it moved again. */
function judgeStaged(tr, hold, label, { p0, firstTarget }) {
  const bad = [];
  if (tr.error) throw new Error(`${label}: ${tr.error}`);
  const after = tr.rows.filter((r) => r[0] >= tr.tStop + 500 && r[1] !== null).map((r) => r[1]);
  const settled = after[0];
  const maxAfter = Math.max(...after);
  const minAfter = Math.min(...after);
  const along = settled - p0;
  if (!(along > 2 && along < 6)) bad.push(`halted ${f3(along)} mm along (want about 4, well short of ${firstTarget})`);
  if (maxAfter - settled > WINDOW + 1e-9 || settled - minAfter > WINDOW + 1e-9) {
    bad.push(`moved again in the 12 s after the stop: ${f3(minAfter)}..${f3(maxAfter)} mm from ${f3(settled)} (want within ${WINDOW_COUNTS} counts)`);
  }
  if (tr.tripped !== null) bad.push(`ran on to ${f3(tr.tripped)} mm (the guard sent STOP)`);
  const drift = Math.max(hold.max - hold.first, hold.first - hold.min);
  if (drift > WINDOW + 1e-9) bad.push(`after 'Enable motion' the position moved ${cnt(drift)} in 3 s (${f3(hold.min)}..${f3(hold.max)}; want within ${WINDOW_COUNTS})`);
  // A staged move would travel millimetres; the drive taking hold again can snap the rotor by a step or two (5 µm each).
  if (Math.abs(hold.first - settled) > 0.05) bad.push(`between the stop and the enable it moved from ${f3(settled)} to ${f3(hold.first)}`);
  return {
    bad,
    note:
      `pressed at ${f2(tr.tStop / 1000)} s, ${f3(tr.pStop - p0)} mm along; at rest ${f3(along)} mm along; ` +
      `12 s after: ${f3(minAfter - settled)}..${f3(maxAfter - settled)} mm; 3 s after Enable: ${cnt(drift)} (${hold.n} samples)`,
  };
}

/** Largest |trajectory - encoder| (mm) in a stop trace before the stop was pressed. */
const preStopError = (tr) =>
  tr.rows.filter((r) => r[0] < tr.tStop && r[1] !== null && r[2] !== null && r[2] !== undefined).reduce((m, r) => Math.max(m, Math.abs(r[2] - r[1])), 0);

async function staged(H) {
  countsFromProfile(H);
  const SC = 'HIL-MAIN-MOTION-STAGED';
  const PARTS = { 'HIL-SAFE-32': ['test, STOP', 'jog, Disable motion'] };
  const L = ledger(H, SC, PARTS);
  let s = null;
  let stopped = null;
  /** Run one variant; a bench-motor stall in it BLOCKs that part instead. */
  const variant = async (label, fn) => {
    try {
      await fn();
    } catch (err) {
      if (!(await stallSeen(s.page, err))) throw err;
      L.blocked('HIL-SAFE-32', label, stallBlock(SC, msg(err).slice(0, 160)));
      await motionOff(s.page);
    }
  };
  try {
    s = await openSession([S32]);
    const { page } = s;
    if (await motorGate(H, page, L, SC, PARTS)) {
      // ── A running test: X20 then X40 at 2 mm/s, STOP at 2 s ──
      await variant('test, STOP', async () => {
        await zeroHere(H, page);
        const p0 = (await liveSample(page)).machinePosition;
        const run = await runOnce(page, {
          sample: SAMPLE,
          motion: S32.name,
          during: (pg) => stopWhileStaged(pg, { stop: 'estop' }),
          endTimeoutMs: 20_000,
        });
        if (!run.started) throw new Error(`the test did not start: ${run.message}`);
        await H.awaitRest(page);
        await page.goto(`${APP_URL}#/control`);
        await enableMotion(page);
        const hold = await holdTrace(page, 3000);
        await motionOff(page);
        const lag = run.during?.rows ? preStopError(run.during) : 0;
        if (lag > STALL_MM) {
          L.blocked('HIL-SAFE-32', 'test, STOP', stallBlock(SC, `the encoder fell ${um(lag)} behind the trajectory before STOP`));
          return;
        }
        await L.part('HIL-SAFE-32', 'test, STOP', async () => {
          const { bad, note } = judgeStaged(run.during, hold, 'test', { p0, firstTarget: 20 });
          if (!/^Test aborted/.test(run.end ?? '')) bad.push(`the firmware said '${run.end}' (want 'Test aborted: motion disabled')`);
          const status = await historyStatus(page, run.name);
          const n = `${note}; following error before STOP ${um(lag)}; firmware '${run.end}'; History row '${status}'`;
          if (status === 'completed') bad.push(bugFail('BUG-20', "the aborted test not filed 'completed'", `row '${status}'`).message);
          return verdictOf(bad, n);
        });
      });

      // ── Two 20 mm jogs at 2 mm/s, the second staged; Disable motion at 2 s ──
      await variant('jog, Disable motion', async () => {
        await zeroHere(H, page);
        const q0 = (await liveSample(page)).machinePosition;
        await setField(page, 'Jog (mm)', 20);
        await setField(page, 'Speed (mm/s)', 2);
        await waitPageTime(page, 300);
        const tLog = Date.now();
        const pressed = await page.evaluate(async () => {
          const txt = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
          const up = () => [...document.querySelectorAll('button')].find((b) => txt(b) === '+ Jog up');
          const at = [];
          for (let i = 0; i < 2; i += 1) {
            const b = up();
            if (!b || b.disabled) return { error: `'+ Jog up' ${b ? 'disabled' : 'missing'} at press ${i + 1}`, at };
            b.click();
            at.push(performance.timeOrigin + performance.now());
            await new Promise((r) => setTimeout(r, 300));
          }
          return { error: null, at };
        });
        if (pressed.error) throw new Error(pressed.error);
        // The presses took 0.6 s: about 2 s from the first in all.
        const tr = await stopWhileStaged(page, { stop: 'disable', afterMs: 1400 });
        await enableMotion(page);
        const hold2 = await holdTrace(page, 3000);
        await motionOff(page);
        const entries = await appLog(page);
        const lag = tr.rows ? preStopError(tr) : 0;
        if (lag > STALL_MM) {
          L.blocked('HIL-SAFE-32', 'jog, Disable motion', stallBlock(SC, `the encoder fell ${um(lag)} behind the jog's trajectory before Disable`));
          return;
        }
        await L.part('HIL-SAFE-32', 'jog, Disable motion', async () => {
          const { bad, note } = judgeStaged(tr, hold2, 'jog', { p0: q0, firstTarget: 20 });
          const acks = entries.filter(
            (e) => e.cat === 'proto' && (e.tag === 'ack' || e.tag === 'nack') && String(e.msg ?? '').startsWith('WRITE_MANUAL_MOVE(') && e.t >= tLog - 2000,
          );
          const nAck = acks.filter((e) => e.tag === 'ack').length;
          if (nAck < 4) bad.push(`premise: ${nAck} of the two jogs' 4 manual-move frames ACKed (${acks.map((e) => e.tag).join(',')})`);
          return verdictOf(bad, `${note}; following error before Disable ${um(lag)}; manual-move replies ${acks.map((e) => e.tag).join(',')}`);
        });
      });
    }
  } catch (err) {
    stopped = err;
  } finally {
    await wrapUp(H, s, { reboot: true });
  }
  L.settle(stopped);
}

// ═══ HIL-MAIN-MOTION-SETTLE: TEST-38 ═══

const S38A = { name: 'MM-S38A', moves: [lin(10, 5), dwell(1000), lin(20, 5)] };
const S38B = { name: 'MM-S38B', moves: [lin(10, 5), sine(1, 0.5)] };
const S38C = { name: 'MM-S38C', moves: [lin(10, 5)] };

/**
 * When the move arrived as the firmware judges it (dev_servo.c atTarget: the
 * trajectory at rest on its target and the encoder within the In-Position
 * Window): the first sample from `from` (where the trajectory is held) with
 * the encoder within the window. The recording is whole nm, so 1 nm to spare.
 */
function arrival(s, target, from = 0) {
  return firstIdx(s.n, (i) => Math.abs(s.p[i] - target) <= WINDOW + 1e-6, from);
}

/**
 * The first move's end in the recording: where the trajectory first reached
 * 10 mm (`i`), the value it holds there (`tgt`, 10 mm as the machine holds
 * it, under 1 µm off), and when the encoder settled on it (`ia`).
 */
function at10(s) {
  const i = firstIdx(s.n, (k) => s.sp[k] >= 10 - TGT_TOL);
  if (i < 0) throw new Error(`the trajectory never reached 10 mm (max ${f3(Math.max(...s.sp))})`);
  // Where it is HELD: the first value the trajectory keeps for 5 ms (not the top of a one-tick
  // overshoot, BUG-49). A wave that follows sets off from rest at once, rising under a count
  // (A(1 - cos 2*pi*f*t)) for its first ~9 ms at 1 mm and 0.5 Hz, so a longer hold is not there to see.
  const iRest = firstIdx(s.n, (k) => k + 5 < s.n && s.sp.slice(k, k + 5).every((x) => x === s.sp[k]) && Math.abs(s.sp[k] - 10) < 0.01, i);
  const tgt = s.sp[iRest >= 0 ? iRest : i];
  const over = Math.max(...s.sp.slice(i, iRest >= 0 ? iRest + 1 : i + 1)) - tgt;
  return { i, tgt, over, ia: iRest < 0 ? -1 : arrival(s, tgt, iRest) };
}

/**
 * "Within the window" read off the recording: the firmware judges its window
 * on its own tick, the recording samples the encoder on another cog's tick,
 * and an encoder resting at the band's edge reads a count either way between
 * them. One count of that is allowed when the recording is asked whether the
 * machine was settled at a given instant.
 */
const SETTLED = () => WINDOW + COUNT + 1e-6;

/** A note on the one-tick overshoot of BUG-49, when the arrival shows it (not this behaviour's claim). */
const bug49 = (over) => (over > COUNT ? `; the trajectory overshot 10 by ${um(over)} on its way in and came back (BUG-49, known)` : '');

function check38dwell(r, j1 = null) {
  const s = r.s;
  const bad = [];
  if (r.end !== COMPLETE) bad.push(`the run ended '${r.end}'`);
  const { i: iTo10, tgt, ia, over } = at10(s);
  const id = firstIdx(s.n, (i) => s.sp[i] > tgt + WINDOW && s.t[i] > s.t[ia], Math.max(iTo10, ia));
  if (ia < 0 || id < 0) throw new Error(`no arrival at 10 (${ia}) or departure (${id})`);
  const plateau = s.t[id] - s.t[ia];
  const iDwell = idxAt(s.t, s.t[id] - 1.0);
  const pAt = s.p[iDwell];
  const vAt = speedAt(s, s.p, iDwell, 0.005);
  if (Math.abs(pAt - tgt) > SETTLED() || Math.abs(vAt) >= 0.1) {
    bad.push(`when the 1 s dwell began (${f3(s.t[iDwell])} s, 1 s before the next move) the encoder was ${cnt(pAt - tgt)} from 10 at ${f2(vAt)} mm/s`);
  }
  let j1Note = '';
  if (j1 && Number.isFinite(j1.g4)) {
    const lateProc = (j1.proc - (j1.t0 + s.t[ia])) * 1000;
    const lateG4 = (j1.g4 - (j1.t0 + s.t[ia])) * 1000;
    const endPrint = (j1.nextSent - j1.g4 - 1.0) * 1000;
    j1Note =
      `; J1: the CONTROL cog printed 'Processing move: 4' ${f1(lateProc)} ms and 'G4 command pausing' (the timer starts after it) ` +
      `${f1(lateG4)} ms after the arrival (±1 debug line: t0 is the recording's open line), and the next move's three lines ` +
      `('Processing move: 1' ... 'moving from position', sent after them) ended ${f1(endPrint)} ms after the 1 s timer`;
  }
  if (Math.abs(plateau - 1.0) > 0.05) {
    bad.push(
      `the plateau from arrival to the next move lasted ${f3(plateau)} s (want 1.000 ± 0.050)` +
        (j1Note ? `${j1Note}: NEW-BUG (the debug log blocks the CONTROL cog) delays the dwell's timer` : ''),
    );
  }
  return verdictOf(
    bad,
    `arrived ${f3(s.t[ia])} s, left ${f3(s.t[id])} s: plateau ${f3(plateau)} s; at the dwell's start the encoder was ${cnt(pAt - tgt)} ` +
      `from 10 at ${f2(vAt)} mm/s${bug49(over)}${j1Note}`,
  );
}

function check38wave(r) {
  const s = r.s;
  const bad = [];
  if (r.end !== COMPLETE) bad.push(`the run ended '${r.end}'`);
  const { i: iTo10, tgt, ia, over } = at10(s);
  // When the wave set off: from the encoder's rise (A = 1 mm at 0.5 Hz rises as A(1 - cos 2*pi*f*t)),
  // back from where it is 20 µm up. The recorded trajectory can hold a stale value just there
  // (the G123 start prints debug lines on the CONTROL cog), so it cannot say.
  const i20 = firstIdx(s.n, (i) => s.p[i] - tgt >= 0.02, Math.max(iTo10, ia));
  if (ia < 0 || i20 < 0) throw new Error(`no arrival at 10 (${ia}) or wave (${i20})`);
  const iw0 = idxAt(s.t, s.t[i20] - Math.acos(1 - 0.02 / 1) / (2 * Math.PI * 0.5));
  const pAt = s.p[iw0];
  const vAt = speedAt(s, s.p, iw0, 0.005);
  if (Math.abs(pAt - tgt) > SETTLED() || Math.abs(vAt) >= 0.1) bad.push(`when the wave began (${f3(s.t[iw0])} s) the encoder was ${cnt(pAt - tgt)} from 10 at ${f2(vAt)} mm/s`);
  if (s.t[ia] > s.t[iw0] + 0.0005) bad.push(`the wave began ${f3(s.t[iw0])} s, before the encoder settled (${f3(s.t[ia])} s)`);
  const lo = Math.min(...s.p.slice(iw0));
  return verdictOf(
    bad,
    `arrived ${f3(s.t[ia])} s, wave began ${f3(s.t[iw0])} s with the encoder ${cnt(pAt - tgt)} from 10 at ${f2(vAt)} mm/s; ` +
      `wave trough ${cnt(lo - pAt)} from its start${bug49(over)}`,
  );
}

function check38end(r) {
  const s = r.s;
  const bad = [];
  if (r.end !== COMPLETE) bad.push(`the run ended '${r.end}'`);
  const tEnd = testEndT(s);
  const { tgt, ia, over } = at10(s);
  if (ia < 0) throw new Error('the encoder never settled on 10 mm');
  const iEnd = idxAt(s.t, tEnd);
  const vEnd = speedAt(s, s.p, iEnd, 0.005);
  if (Math.abs(s.p[iEnd] - tgt) > SETTLED() || Math.abs(vEnd) >= 0.1) {
    bad.push(`when the test ended ('Test Complete!', ${f3(tEnd)} s) the encoder was ${cnt(s.p[iEnd] - tgt)} from 10 at ${f2(vEnd)} mm/s`);
  }
  return verdictOf(
    bad,
    `first within ${WINDOW_COUNTS} counts ${f3(s.t[ia])} s; the test ended ${f3(tEnd)} s (the recording's end-of-test step, 100 ms before it stops) with ` +
      `the encoder ${cnt(s.p[iEnd] - tgt)} from 10 at ${f2(vEnd)} mm/s${bug49(over)}`,
  );
}

/**
 * From the J1 log, for run `name`: the firmware time its recording opened
 * (the recording's t = 0, to a debug line), and when the CONTROL cog printed
 * the dwell's 'Processing move: 4' and 'G4 command pausing' (its timer
 * starts right after that line, app_motion.c moveManager_start).
 */
function j1DwellTimes(text, name) {
  const rows = text
    .split('\n')
    .map((l) => l.replace(ANSI, '').trim())
    .map((l) => ({ l, t: Number((/^(\d+\.\d+) - /.exec(l) ?? [])[1]) }))
    .filter((r) => Number.isFinite(r.t));
  const open = rows.find((r) => r.l.includes(`/sd/test/${name}.bin`));
  if (!open) return null;
  const after = rows.filter((r) => r.t >= open.t);
  const proc = after.find((r) => /Processing move: 4\b/.test(r.l));
  const g4 = after.find((r) => /G4 command pausing/.test(r.l));
  // The move after the dwell: what the CONTROL cog printed before it sent it (app_motion.c:318, :341, :342).
  const next = g4 ? after.filter((r) => r.t > g4.t + 0.9) : [];
  const nextProc = next.find((r) => /Processing move: 1\b/.test(r.l));
  const nextSent = next.find((r) => /moving from position/.test(r.l));
  return { t0: open.t, proc: proc?.t ?? NaN, g4: g4?.t ?? NaN, nextProc: nextProc?.t ?? NaN, nextSent: nextSent?.t ?? NaN };
}

async function settle(H) {
  countsFromProfile(H);
  const SC = 'HIL-MAIN-MOTION-SETTLE';
  const PARTS = { 'HIL-TEST-38': ['before a dwell', 'before a waveform', 'at the end of the program'] };
  const L = ledger(H, SC, PARTS);
  let s = null;
  let j1 = null;
  let stopped = null;
  try {
    // J1's open resets the P2; on the debug image its log says when the CONTROL cog started the dwell.
    j1 = await openJ1Log();
    await j1.awaitReset();
    s = await openSession([S38A, S38B, S38C]);
    const { page } = s;
    if (await motorGate(H, page, L, SC, PARTS)) {
      const a = await runRecorded(H, page, { motion: S38A.name, label: 'HIL-MAIN-MOTION-S38A' });
      await sleep(300);
      const dwellJ1 = a.name && HIL_DEBUG_IMAGE ? j1DwellTimes(j1.text(), a.name) : null;
      await judge(L, SC, 'HIL-TEST-38', 'before a dwell', a, () => check38dwell(a, dwellJ1));
      const b = await runRecorded(H, page, { motion: S38B.name, label: 'HIL-MAIN-MOTION-S38B' });
      await judge(L, SC, 'HIL-TEST-38', 'before a waveform', b, () => check38wave(b));
      const c = await runRecorded(H, page, { motion: S38C.name, label: 'HIL-MAIN-MOTION-S38C' });
      await judge(L, SC, 'HIL-TEST-38', 'at the end of the program', c, () => check38end(c));
    }
  } catch (err) {
    stopped = err;
  } finally {
    await wrapUp(H, s);
    if (j1) {
      keepArtifact('HIL-MAIN-MOTION-SETTLE.j1.txt', j1.text().replace(/[^\x20-\x7e\n]/g, '.'));
      await j1.close().catch(() => {});
    }
  }
  L.settle(stopped);
}

// ═══ HIL-MAIN-MOTION-SPEED: SERVO-05 ═══

/** 100 × 0.5 mm at 10 mm/s, one direction (absolute targets 0.5 .. 50). */
const SP100 = { name: 'MM-SP100', moves: Array.from({ length: 100 }, (_, k) => lin(Number(((k + 1) * 0.5).toFixed(1)), 10)) };
/** A 1 Hz, 2 mm sine, five cycles (one G123 C5). */
const SPSINE = { name: 'MM-SPSINE', sets: [{ name: 'Wave', executions: 5, moves: [sine(2, 1)] }] };

/** In the page: the largest faultedReason the store reports, sampled every 100 ms until stopped. */
const startFaultWatch = (page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const w = { seen: [], timer: 0 };
    w.timer = setInterval(() => {
      const st = useStore.getState().machineState;
      if (st && st.faultedReason !== 0 && !w.seen.includes(st.faultedReason)) w.seen.push(st.faultedReason);
    }, 100);
    globalThis.__mmFaults = w;
  });
const stopFaultWatch = (page) =>
  page.evaluate(() => {
    const w = globalThis.__mmFaults;
    if (!w) return [];
    clearInterval(w.timer);
    return w.seen;
  });

/** Fit phase = c0 + c1 t + c2 t^2 to points [t, phase] (c2 = 0 when `linear`). */
function fitPhase(pts, linear = false) {
  if (linear) {
    const t = pts.map((p) => p[0]);
    const y = pts.map((p) => p[1]);
    const c1 = slope(t, y, 0, pts.length - 1);
    const c0 = y.reduce((a, b) => a + b, 0) / y.length - (c1 * t.reduce((a, b) => a + b, 0)) / t.length;
    return { c0, c1, c2: 0, res: Math.max(...pts.map(([tt, yy]) => Math.abs(yy - (c0 + c1 * tt)))) };
  }
  // Normal equations for a quadratic.
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let s4 = 0;
  let y0 = 0;
  let y1 = 0;
  let y2 = 0;
  for (const [t, y] of pts) {
    s0 += 1;
    s1 += t;
    s2 += t * t;
    s3 += t ** 3;
    s4 += t ** 4;
    y0 += y;
    y1 += y * t;
    y2 += y * t * t;
  }
  const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const A = [[s0, s1, s2], [s1, s2, s3], [s2, s3, s4]];
  const D = det(A);
  const col = (k, v) => A.map((row, i) => row.map((x, j) => (j === k ? v[i] : x)));
  const Y = [y0, y1, y2];
  const c0 = det(col(0, Y)) / D;
  const c1 = det(col(1, Y)) / D;
  const c2 = det(col(2, Y)) / D;
  return { c0, c1, c2, res: Math.max(...pts.map(([t, y]) => Math.abs(y - (c0 + c1 * t + c2 * t * t)))) };
}

/** Time where c0 + c1 t + c2 t^2 = phase (the root nearest `near`). */
function phaseTime(fit, phase, near) {
  const { c0, c1, c2 } = fit;
  if (Math.abs(c2) < 1e-12) return (phase - c0) / c1;
  const disc = c1 * c1 - 4 * c2 * (c0 - phase);
  const r1 = (-c1 + Math.sqrt(disc)) / (2 * c2);
  const r2 = (-c1 - Math.sqrt(disc)) / (2 * c2);
  return Math.abs(r1 - near) < Math.abs(r2 - near) ? r1 : r2;
}

/**
 * A wave in the recording from sample `from`: its turning points (encoder),
 * each with the phase it sits at (crests and troughs every half cycle, the
 * first at 0.5), the fitted phase, and where the phase says it starts and
 * ends. `firstKind` 'max' for a wave that rises first.
 */
function waveFit(s, { from, amplitude, cycles, linear, sign = 1 }) {
  const swing = Math.abs(amplitude);
  // The wave starts at rest on one peak (a trough when it rises first): that is not one of its turns.
  const startKind = sign > 0 ? 'min' : 'max';
  const all = turningPoints(s, s.p, swing, from).filter((x) => x.t > s.t[from]);
  const tps = all[0]?.kind === startKind && all[0].t - s.t[from] < 0.3 ? all.slice(1) : all;
  const inner = tps.slice(0, 2 * cycles - 1);
  const pts = inner.map((x, k) => [extremeCentreT(s, s.p, x.i, 0.001), 0.5 * (k + 1)]);
  if (pts.length < (linear ? 2 : 3)) throw new Error(`only ${pts.length} turning points in the wave (${tps.length} found)`);
  const fit = fitPhase(pts, linear);
  const tStart = phaseTime(fit, 0, pts[0][0]);
  const tEnd = phaseTime(fit, cycles, pts[pts.length - 1][0]);
  const freqAt = (t) => fit.c1 + 2 * fit.c2 * t;
  return { tps, inner, pts, fit, tStart, tEnd, freqAt };
}

function checkSp100(r, faults) {
  const s = r.s;
  const bad = [];
  if (r.end !== COMPLETE) bad.push(`the run ended '${r.end}'`);
  const i0 = motionStart(s);
  const iArr = firstIdx(s.n, (i) => Math.abs(s.sp[i] - s.sp[s.n - 1]) < 1e-6, i0);
  if (i0 < 0 || iArr < 0) throw new Error(`no motion (${i0}) or no arrival at 50 mm (${iArr}; max ${f3(Math.max(...s.sp))})`);
  const took = s.t[iArr] - s.t[i0];
  const plan = 50 / 10 + 10 / 200;
  // A one-direction program whose trajectory turns back has run some moves twice.
  let hi = -Infinity;
  let back = { mm: 0, from: NaN, to: NaN };
  for (let i = i0; i <= iArr; i += 1) {
    hi = Math.max(hi, s.sp[i]);
    if (hi - s.sp[i] > back.mm) back = { mm: hi - s.sp[i], from: hi, to: s.sp[i] };
  }
  if (back.mm > 0.1) {
    bad.push(
      `NEW-BUG (a TEST_MOVE batch NACKed SD_QUEUE_FULL after part of it was queued is sent again whole): the trajectory turned back ` +
        `from ${f3(back.from)} to ${f3(back.to)} mm in a one-direction program, so moves ran twice (upload retries: ${JSON.stringify(r.retries ?? [])})`,
    );
  }
  if (Math.abs(took - plan) / plan > 0.05) bad.push(`the 100 moves took ${f3(took)} s against ${f3(plan)} s planned (want within 5%)`);
  // Between the first ramp (0.25 mm) and the last brake: the speed never dips.
  let vMin = Infinity;
  let vMinAt = NaN;
  let pMin = Infinity;
  for (let i = i0; i < iArr; i += 1) {
    if (s.sp[i] < 0.5 || s.sp[i] > 49.5) continue;
    const v = speedAt(s, s.sp, i, 0.001);
    if (v < vMin) {
      vMin = v;
      vMinAt = s.sp[i];
    }
    pMin = Math.min(pMin, speedAt(s, s.p, i, 0.005));
  }
  if (vMin < 9.5) bad.push(`the trajectory dipped to ${f2(vMin)} mm/s at ${f3(vMinAt)} mm between the blended moves (want >= 9.5)`);
  if (pMin < 5) bad.push(`the encoder dipped to ${f2(pMin)} mm/s between the moves`);
  const gaps = gapsIn(s, s.t[0], testEndT(s) - 0.0005);
  if (gaps.length) bad.push(`the record skips samples during the run: ${gaps.slice(0, 5).map((g) => `${f1(g.ms)} ms at ${f3(g.at)} s`).join(', ')}`);
  if (faults.length) bad.push(`the machine reported fault(s) ${faults.join(',')} during the run`);
  const dts = [];
  for (let i = 1; i < s.n; i += 1) dts.push(s.t[i] - s.t[i - 1]);
  const median = dts.sort((a, b) => a - b)[dts.length >> 1];
  return verdictOf(
    bad,
    `100 × 0.5 mm took ${f3(took)} s (plan ${f3(plan)}, ${f1(((took - plan) / plan) * 100)}%); trajectory min ${f2(vMin)} mm/s ` +
      `and encoder min ${f2(pMin)} mm/s between moves; record period ${f3(median * 1000)} ms (1 kHz: app_monitor on the 1 kHz MONITOR cog), ` +
      `${gaps.length} gap(s) before the test's end; faults ${faults.length ? faults.join(',') : 'none'}; '${r.end}'`,
  );
}

function checkSpSine(r, faults) {
  const s = r.s;
  const bad = [];
  if (r.end !== COMPLETE) bad.push(`the run ended '${r.end}'`);
  const i0 = motionStart(s);
  if (i0 < 0) throw new Error('nothing moved');
  const w = waveFit(s, { from: Math.max(0, i0 - 50), amplitude: 2, cycles: 5, linear: true, sign: 1 });
  const took = w.tEnd - w.tStart;
  if (Math.abs(took - 5) / 5 > 0.05) bad.push(`five 1 Hz cycles took ${f3(took)} s (want 5.000 within 5%)`);
  const gaps = gapsIn(s, s.t[0], testEndT(s) - 0.0005);
  if (gaps.length) bad.push(`the record skips samples during the run: ${gaps.slice(0, 5).map((g) => `${f1(g.ms)} ms at ${f3(g.at)} s`).join(', ')}`);
  if (faults.length) bad.push(`the machine reported fault(s) ${faults.join(',')} during the run`);
  const hi = Math.max(...s.p);
  const lo = Math.min(...s.p.slice(i0));
  return verdictOf(
    bad,
    `five cycles took ${f3(took)} s (f ${f3(w.fit.c1)} Hz, phase residual ${f3(w.fit.res)} cycle), swing ${f3(lo)}..${f3(hi)} mm; ` +
      `${gaps.length} gap(s) before the test's end; faults ${faults.length ? faults.join(',') : 'none'}; '${r.end}'`,
  );
}

/**
 * What the J1 debug log says after the first `afterS` seconds of firmware
 * time (the boot's own transients excluded): the scheduling overruns per cog,
 * other trouble lines, and how long a line is.
 */
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
function j1Account(text, { afterS = 1.0 } = {}) {
  const rows = text
    .split('\n')
    .map((l) => l.replace(ANSI, '').trim())
    .map((l) => ({ l, t: Number((/^(\d+\.\d+) - /.exec(l) ?? [])[1]) }))
    .filter((r) => Number.isFinite(r.t) && r.t >= afterS);
  const overruns = rows.filter((r) => /Scheduling overrun/.test(r.l)).map((r) => {
    const m = /Scheduling overrun \((\d+)\/(\d+) us\) (\S+) \(\+(\d+)/.exec(r.l) ?? [];
    return { us: Number(m[1]), cog: m[3], more: Number(m[4]) };
  });
  const cogs = {};
  for (const o of overruns) {
    const c = (cogs[o.cog] ??= { n: 0, max: 0, more: 0 });
    c.n += 1;
    c.max = Math.max(c.max, o.us);
    c.more += o.more || 0;
  }
  const byCog = Object.entries(cogs)
    .map(([k, c]) => `${k} ${c.n}x (+${c.more} suppressed), up to ${(c.max / 1000).toFixed(1)} ms of a 1 ms tick`)
    .join(', ');
  const other = {
    'RX ring full': rows.filter((r) => /RX ring full/.test(r.l)).map((r) => r.l),
    'stack overflow/underflow': rows.filter((r) => /Stack (overflow|underflow)/.test(r.l)).map((r) => r.l),
    'watchdog not responding': rows.filter((r) => /Watchdog channel \d+ is not responding/.test(r.l)).map((r) => r.l),
    // The behaviour's faults: COG (1) and WATCHDOG (2) (app_control.h).
    'COG or WATCHDOG fault': rows.filter((r) => /CONTROL: fault \d+ -> [12]\b/.test(r.l)).map((r) => r.l),
  };
  const meanLen = rows.length ? Math.round(rows.reduce((a, r) => a + r.l.length + 10, 0) / rows.length) : 0;
  return { lines: rows.length, overruns, byCog, other, meanLen };
}

async function speed(H) {
  countsFromProfile(H);
  const SC = 'HIL-MAIN-MOTION-SPEED';
  const L = ledger(H, SC, { 'HIL-SERVO-05': ['100 blended moves', '1 Hz sine', 'J1'] });
  let s = null;
  let j1 = null;
  let stopped = null;
  let marks = null;
  try {
    // J1 first: its open resets the P2, and J1 is then captured for the whole scenario.
    j1 = await openJ1Log();
    const booted = await j1.awaitReset();
    s = await openSession([SP100, SPSINE]);
    const { page } = s;
    marks = { boot: booted };
    const gateSeen = {};
    const gate = await motorGate(H, page, L, SC, {}, gateSeen);
    marks.a0 = Date.now();
    if (gate) {
      await startFaultWatch(page);
      const a = await runRecorded(H, page, { motion: SP100.name, label: 'HIL-MAIN-MOTION-SP100' });
      marks.a1 = Date.now();
      const fa = await stopFaultWatch(page);
      await judge(L, SC, 'HIL-SERVO-05', '100 blended moves', a, () => checkSp100(a, fa));
      await startFaultWatch(page);
      marks.b0 = Date.now();
      const b = await runRecorded(H, page, { motion: SPSINE.name, label: 'HIL-MAIN-MOTION-SPSINE' });
      marks.b1 = Date.now();
      const fb = await stopFaultWatch(page);
      await judge(L, SC, 'HIL-SERVO-05', '1 Hz sine', b, () => checkSpSine(b, fb));
    } else {
      marks.a1 = Date.now();
      for (const label of ['100 blended moves', '1 Hz sine']) L.blocked('HIL-SERVO-05', label, stallBlock(SC, `before any run: ${gateSeen.seen}`));
    }
    await motionOff(page);
    await sleep(500);
    await L.part('HIL-SERVO-05', 'J1', () => {
      if (!HIL_DEBUG_IMAGE) {
        // The production image has no debug output: J1 stays silent from the boot on.
        const heard = j1.text(marks.boot);
        keepArtifact('HIL-MAIN-MOTION-SPEED.j1.txt', heard.replace(/[^\x20-\x7e\n]/g, '.'));
        return verdictOf(
          heard.length ? [`J1 carried ${heard.length} byte(s) after the boot: ${JSON.stringify(heard.slice(0, 120))}`] : [],
          'J1 at 230400 from the boot to the end of both runs: 0 bytes (the production image prints nothing)',
        );
      }
      const all = j1.text(marks.boot);
      keepArtifact('HIL-MAIN-MOTION-SPEED.j1.txt', all.replace(/[^\x20-\x7e\n]/g, '.'));
      const j = j1Account(all, { afterS: 1.0 });
      const bad = [];
      if (j.overruns.length) bad.push(`${j.overruns.length} 'Scheduling overrun' line(s) after boot: ${j.byCog}`);
      for (const [k, v] of Object.entries(j.other)) if (v.length) bad.push(`${v.length} '${k}' line(s), e.g. ${JSON.stringify(v[0].slice(0, 100))}`);
      const ran = Number.isFinite(marks.a1) && marks.a1 > marks.a0 && gate;
      const bytesA = ran ? j1.text(marks.a0).length - j1.text(marks.a1).length : NaN;
      return verdictOf(
        bad,
        `J1 at 230400 from the boot: ${all.length} bytes, ${j.lines} lines after the first second; every DEBUG line carries the ` +
          `build's absolute source path (IO_Debug.h:19-25 prints __FILE__), ~${j.meanLen} chars, ~${f1((j.meanLen * 10) / 230.4)} ms of blocking TX` +
          `${ran ? `; the 100-move run printed ${bytesA} bytes (${f1(bytesA / 100)} per move)` : ''}`,
      );
    });
  } catch (err) {
    stopped = err;
  } finally {
    await wrapUp(H, s);
    if (j1) await j1.close().catch(() => {});
  }
  L.settle(stopped);
}

// ═══ HIL-MAIN-MOTION-WAVE: PROF-19, TEST-39, SERVO-06, SERVO-07 ═══

const fieldIn = (scope, label) => scope.locator('label.field').filter({ hasText: label }).locator('input').first();

/**
 * Build a motion profile in Motion profiles with button presses and save it.
 * moves: { type: 'linear', position, velocity } | { type: 'sine', amplitude,
 * frequency } | { type: 'chirp', amplitude, start, end, duration }.
 * Returns { id, preview } (the Preview G-code text).
 */
async function authorProfile(page, name, moves) {
  await dropUnsaved(page);
  await page.goto(`${APP_URL}#/about`);
  await page.goto(`${APP_URL}#/create`);
  await page.getByRole('heading', { name: 'Motion profiles' }).waitFor({ timeout: DEVICE_WAIT_MS });
  await page.locator('label.field').filter({ hasText: /^\s*Name\s*$/ }).locator('input').fill(name);
  for (let i = 0; i < moves.length; i += 1) {
    if (i > 0) await press(page.getByRole('button', { name: '+ Add move' }));
    const row = page.locator('.move-row').nth(i);
    const m = moves[i];
    if (m.type === 'linear') {
      await row.locator('select').first().selectOption('linear');
      await fieldIn(row, 'Position (mm)').fill(String(m.position));
      await fieldIn(row, 'Velocity (mm/s)').fill(String(m.velocity));
    } else {
      await row.locator('select').first().selectOption('math');
      await row.locator('label.field').filter({ hasText: 'Waveform' }).locator('select').selectOption(m.type);
      await fieldIn(row, 'Amplitude (mm)').fill(String(m.amplitude));
      if (m.type === 'sine') {
        await fieldIn(row, 'Frequency (Hz)').fill(String(m.frequency));
      } else {
        await fieldIn(row, 'Start (Hz)').fill(String(m.start));
        await fieldIn(row, 'End (Hz)').fill(String(m.end));
        await fieldIn(row, 'Duration (s)').fill(String(m.duration));
      }
    }
  }
  // Settle every field (NumberField passes the number on blur too).
  await page.locator('h1').first().click();
  await press(page.getByRole('button', { name: 'Preview G-code' }));
  const pre = page.locator('pre.code-block');
  await pre.waitFor({ timeout: DEVICE_WAIT_MS });
  const preview = (await pre.textContent()) ?? '';
  await page.keyboard.press('Escape');
  await pre.waitFor({ state: 'detached', timeout: 5000 });
  await press(page.getByTestId('save-motion-profile'));
  await page.getByTestId('create-message').filter({ hasText: /^Saved/ }).waitFor({ timeout: DEVICE_WAIT_MS });
  const saved = await page.evaluate(async (name) => {
    const { dataStore } = await import('/src/storage/DataStore.ts');
    const e = (await dataStore.getMotionProfiles()).find((p) => p.name === name);
    if (!e) return null;
    const { generateTestGcode } = await import('/src/domain/testProfile.ts');
    // Planned from Sample 0, where every run here starts (zeroHere).
    const g = generateTestGcode({ ...e.profile, sampleProfile: {} }, 0);
    return { id: e.id, profile: e.profile, time: g.time, distance: g.distance };
  }, name);
  if (!saved) throw new Error(`the saved profile '${name}' is not in the data folder`);
  return { ...saved, preview };
}

/** The preview's G-code lines without comments. */
const gcodeLines = (text) => text.split('\n').map((l) => l.replace(/;.*$/, '').trim()).filter(Boolean);

/** The Waveform select's options and a waveform row's field labels, for the waveform type `fn`. */
async function waveformFields(page, fn) {
  await dropUnsaved(page);
  await page.goto(`${APP_URL}#/about`);
  await page.goto(`${APP_URL}#/create`);
  await page.getByRole('heading', { name: 'Motion profiles' }).waitFor({ timeout: DEVICE_WAIT_MS });
  const row = page.locator('.move-row').first();
  await row.locator('select').first().selectOption('math');
  const sel = row.locator('label.field').filter({ hasText: 'Waveform' }).locator('select');
  await sel.selectOption(fn);
  const options = await sel.locator('option').allInnerTexts();
  const labels = (await row.locator('label.field').allInnerTexts()).map((t) => t.split('\n')[0].trim());
  const shapeCtl = await row.locator('select').count();
  await dropUnsaved(page);
  return { options: options.map((o) => o.trim()), labels, selects: shapeCtl };
}

/**
 * Where a wave set off, after a move to `at`: the encoder's first departure
 * of 20 µm toward the wave's sign, taken back along A(1 - cos 2*pi*f*t) to
 * its start. Neither the move's own arrival (it can overshoot by a few µm,
 * BUG-49) nor the recorded trajectory (stale for a debug line at the G123's
 * start) can say.
 */
function waveFrom(s, at, amplitude, frequency) {
  const i = firstIdx(s.n, (k) => Math.abs(s.sp[k] - at) < TGT_TOL);
  if (i < 0) throw new Error(`the trajectory never reached ${at} mm`);
  // Settled there: the trajectory held for 20 ms.
  const iHeld = firstIdx(s.n, (k) => k + 20 < s.n && s.sp.slice(k, k + 20).every((x) => x === s.sp[k]), i);
  const base = s.sp[iHeld >= 0 ? iHeld : i];
  const sign = Math.sign(amplitude);
  const i20 = firstIdx(s.n, (k) => sign * (s.p[k] - base) >= 0.02, iHeld >= 0 ? iHeld : i);
  if (i20 < 0) throw new Error(`the wave never left ${f3(base)} mm by 20 µm`);
  const back = Math.acos(1 - 0.02 / Math.abs(amplitude)) / (2 * Math.PI * frequency);
  return idxAt(s.t, s.t[i20] - back);
}

function check39(r, authored) {
  const s = r.s;
  const bad = [];
  const lines = gcodeLines(authored.preview);
  const g1 = lines.find((l) => /^G1 X10 F/.test(l));
  const g123 = lines.find((l) => /^G123\b/.test(l));
  if (!g1) bad.push(`Preview has no 'G1 X10 F…' (${lines.join(' / ')})`);
  if (g123 !== 'G123 A2 F0.2 C1 W0') bad.push(`Preview's wave line is '${g123}' (want 'G123 A2 F0.2 C1 W0')`);
  const iTo = authored.time.findIndex((t, k) => k > 0 && authored.distance[k] >= 10 - 1e-9);
  const wave = authored.distance.slice(iTo);
  const pvMin = Math.min(...wave);
  const pvMax = Math.max(...wave);
  if (Math.abs(pvMin - 10) > 1e-6 || Math.abs(pvMax - 14) > 1e-6) bad.push(`the preview chart's wave spans ${f3(pvMin)}..${f3(pvMax)} (want 10..14)`);
  if (r.end !== COMPLETE) bad.push(`the run ended '${r.end}'`);
  const iw = waveFrom(s, 10, 2, 0.2);
  const p0 = s.p[iw];
  const w = s.p.slice(iw);
  const lo = Math.min(...w);
  const hi = Math.max(...w);
  const e = ending(s);
  if (Math.abs(p0 - 10) > WINDOW + TGT_TOL) bad.push(`the wave set off from ${f3(p0)} mm, not 10`);
  if (lo < p0 - WINDOW - 1e-9) bad.push(`the machine went down to ${f3(lo)} mm (${cnt(lo - p0)} below where the wave set off; it starts at its trough)`);
  if (Math.abs(hi - 14) > 0.02) bad.push(`the machine's crest was ${f3(hi)} mm (want 14 within 0.02)`);
  // The wave ends on its own start (the encoder where G123 began, app_motion.c centre = position + A): the trajectory's last value.
  if (Math.abs(e.sp - p0) > SETTLED() + WINDOW || Math.abs(e.p - e.sp) > WINDOW + 1e-6) {
    bad.push(`it ended at ${f3(e.p)} mm (trajectory ${f3(e.sp)}), ${cnt(e.p - p0)} from where the wave set off`);
  }
  return verdictOf(
    bad,
    `Preview '${g1}' + '${g123}', chart wave ${f3(pvMin)}..${f3(pvMax)}; machine set off at ${f3(p0)}, swung ${f3(lo)}..${f3(hi)} mm ` +
      `and ended ${f3(e.p)} (${cnt(e.p - p0)} from its start); '${r.end}'`,
  );
}

function check06(r, authored) {
  const s = r.s;
  const bad = [];
  const g123 = gcodeLines(authored.preview).find((l) => /^G123\b/.test(l));
  if (!/^G123 A-2 F0\.2 C2 W0$/.test(g123 ?? '')) bad.push(`Preview's wave line is '${g123}' (want 'G123 A-2 F0.2 C2 W0')`);
  if (r.end !== COMPLETE) bad.push(`the run ended '${r.end}'`);
  const iw = waveFrom(s, 10, -2, 0.2);
  const p0 = s.p[iw];
  const w = waveFit(s, { from: iw, amplitude: 2, cycles: 2, linear: true, sign: -1 });
  if (w.tps[0]?.kind !== 'min') bad.push(`the wave's first turn was a ${w.tps[0]?.kind ?? 'none'} (want a trough: it falls first)`);
  const seg = s.p.slice(iw);
  const lo = Math.min(...seg);
  const hi = Math.max(...seg);
  if (Math.abs(lo - 6) > 0.02) bad.push(`its troughs reached ${f3(lo)} mm (want 6 within 0.02)`);
  if (hi > p0 + WINDOW + 1e-9) bad.push(`it went ${cnt(hi - p0)} above its start ${f3(p0)} mm (want within the ${WINDOW_COUNTS}-count In-Position Window)`);
  const took = w.tEnd - w.tStart;
  if (Math.abs(took - 10) / 10 > 0.01) bad.push(`two cycles took ${f3(took)} s (want 10.000 within 1%)`);
  const e = ending(s);
  if (Math.abs(e.sp - p0) > SETTLED() + WINDOW || Math.abs(e.p - e.sp) > WINDOW + 1e-6) {
    bad.push(`it ended at ${f3(e.p)} (trajectory ${f3(e.sp)}), ${cnt(e.p - p0)} from where it started (${f3(p0)})`);
  }
  return verdictOf(
    bad,
    `Preview '${g123}'; first turn ${w.tps[0]?.kind} at ${f3(w.tps[0]?.y)}; swung ${f3(lo)}..${f3(hi)} mm; two cycles ${f3(took)} s ` +
      `(${f3(w.fit.c1)} Hz); ended ${cnt(e.p - p0)} from its start ${f3(p0)}; '${r.end}'`,
  );
}

function check07(r, authored) {
  const s = r.s;
  const bad = [];
  const g123 = gcodeLines(authored.preview).find((l) => /^G123\b/.test(l));
  if (g123 !== 'G123 A1 F0.2 C3 W0 E0.5') bad.push(`Preview's wave line is '${g123}' (want 'G123 A1 F0.2 C3 W0 E0.5')`);
  if (r.end !== COMPLETE) bad.push(`the run ended '${r.end}'`);
  const iw = waveFrom(s, 10, 1, 0.2);
  const p0 = s.p[iw];
  const w = waveFit(s, { from: iw, amplitude: 1, cycles: 3, linear: false, sign: 1 });
  if (w.tps[0]?.kind !== 'max') bad.push(`the first turn was a ${w.tps[0]?.kind ?? 'none'} (want a crest: it rises first)`);
  const took = w.tEnd - w.tStart;
  const plan = (2 * 3) / (0.2 + 0.5);
  if (Math.abs(took - plan) / plan > 0.01) bad.push(`three cycles took ${f3(took)} s (want ${f3(plan)} within 1%)`);
  const fs = w.freqAt(w.tStart);
  const fe = w.freqAt(w.tEnd);
  if (Math.abs(fs - 0.2) > 0.01 || Math.abs(fe - 0.5) > 0.01) bad.push(`the frequency swept ${f3(fs)} -> ${f3(fe)} Hz (want 0.2 -> 0.5 within 0.01)`);
  if (w.fit.res > 0.02) bad.push(`a turning point sits ${f3(w.fit.res)} cycle off a linear sweep (a phase jump; want < 0.02)`);
  const halves = [];
  for (let k = 1; k < w.pts.length; k += 1) halves.push(w.pts[k][0] - w.pts[k - 1][0]);
  if (!halves.every((h, k) => k === 0 || h < halves[k - 1])) bad.push(`the half periods do not shorten: ${halves.map(f3).join(', ')} s`);
  const e = ending(s);
  if (Math.abs(e.sp - p0) > SETTLED() + WINDOW || Math.abs(e.p - e.sp) > WINDOW + 1e-6) {
    bad.push(`it ended at ${f3(e.p)} (trajectory ${f3(e.sp)}), ${cnt(e.p - p0)} from where it started (${f3(p0)})`);
  }
  const hi = Math.max(...s.p.slice(iw));
  return verdictOf(
    bad,
    `Preview '${g123}'; rose first to ${f3(hi)}; ${w.pts.length} turns, half periods ${halves.map(f3).join('/')} s; swept ` +
      `${f3(fs)} -> ${f3(fe)} Hz (phase residual ${f3(w.fit.res)} cycle); three cycles ${f3(took)} s (plan ${f3(plan)}); ` +
      `ended ${cnt(e.p - p0)} from its start; '${r.end}'`,
  );
}

async function waves(H) {
  countsFromProfile(H);
  const SC = 'HIL-MAIN-MOTION-WAVE';
  const MACHINE_PARTS = {
    'HIL-TEST-39': ['preview and machine'],
    'HIL-SERVO-06': ['A -2 from the editor'],
    'HIL-SERVO-07': ['chirp from the editor'],
  };
  const L = ledger(H, SC, { 'HIL-PROF-19': ['editor', 'docs'], ...MACHINE_PARTS });
  let s = null;
  let stopped = null;
  try {
    s = await openSession([]);
    const { page } = s;
    const w39 = await authorProfile(page, 'MM-W39', [{ type: 'linear', position: 10, velocity: 5 }, { type: 'sine', amplitude: 2, frequency: 0.2 }]);
    const w06 = await authorProfile(page, 'MM-W06', [
      { type: 'linear', position: 10, velocity: 5 },
      { type: 'sine', amplitude: -2, frequency: 0.2 },
      { type: 'sine', amplitude: -2, frequency: 0.2 },
    ]);
    const w07 = await authorProfile(page, 'MM-W07', [
      { type: 'linear', position: 10, velocity: 5 },
      { type: 'chirp', amplitude: 1, start: 0.2, end: 0.5, duration: 8.57 },
    ]);
    const chirpUi = await waveformFields(page, 'chirp');
    await L.part('HIL-PROF-19', 'editor', () => {
      const bad = [];
      if (!chirpUi.options.includes('Chirp')) bad.push(`the Waveform select offers ${chirpUi.options.join('/')}, no Chirp`);
      for (const want of ['Start (Hz)', 'End (Hz)', 'Duration (s)']) if (!chirpUi.labels.includes(want)) bad.push(`Chirp has no '${want}' field (${chirpUi.labels.join(', ')})`);
      const e = gcodeLines(w07.preview).find((l) => /^G123\b/.test(l)) ?? '';
      if (!/ E0\.5\b/.test(e)) bad.push(`the chirp's Preview line '${e}' carries no E0.5`);
      const a = gcodeLines(w06.preview).find((l) => /^G123\b/.test(l)) ?? '';
      if (!/ A-2\b/.test(a)) bad.push(`Amplitude -2's Preview line '${a}' is not signed A-2`);
      return verdictOf(bad, `Waveform offers ${chirpUi.options.join('/')}; Chirp fields ${chirpUi.labels.join(', ')}; chirp '${e}'; negative '${a}'`);
    });
    await L.part('HIL-PROF-19', 'docs', () => {
      const how = readFileSync(join(REPO, 'docs', 'how-it-works', 'waveform-motion-control.md'), 'utf8');
      const guide = readFileSync(join(REPO, 'docs', 'user-guide', 'motion-profiles.md'), 'utf8');
      const bad = [];
      if (!/\|\s*`E`\s*\|[^\n]*chirp/i.test(how)) bad.push("waveform-motion-control.md's G-code table has no E (chirp) row");
      if (!/sign is the direction/i.test(how)) bad.push('waveform-motion-control.md does not say A is signed');
      if (!/\*\*Chirp:\*\*[^|]*start and end frequency, duration/i.test(guide)) bad.push("motion-profiles.md's Waveform row does not describe Chirp's fields");
      if (!/negative one/i.test(guide)) bad.push('motion-profiles.md does not describe a negative amplitude');
      const synopsis = (how.match(/^G123 A<mm>[^\n]*$/m) ?? [''])[0];
      return verdictOf(
        bad,
        'docs/how-it-works/waveform-motion-control.md: E (chirp) and signed A in the G-code table; docs/user-guide/motion-profiles.md: ' +
          `Chirp (amplitude, start and end frequency, duration) and a negative amplitude falling first, as the editor does` +
          `${/\[E</.test(synopsis) ? '' : ` (note: its synopsis line '${synopsis}' omits [E<Hz>], the table lists it)`}`,
      );
    });

    if (await motorGate(H, page, L, SC, MACHINE_PARTS)) {
      const r39 = await runRecorded(H, page, { motion: 'MM-W39', motionId: w39.id, label: 'HIL-MAIN-MOTION-W39' });
      await judge(L, SC, 'HIL-TEST-39', 'preview and machine', r39, () => check39(r39, w39));
      const r06 = await runRecorded(H, page, { motion: 'MM-W06', motionId: w06.id, label: 'HIL-MAIN-MOTION-W06' });
      await judge(L, SC, 'HIL-SERVO-06', 'A -2 from the editor', r06, () => check06(r06, w06));
      const r07 = await runRecorded(H, page, { motion: 'MM-W07', motionId: w07.id, label: 'HIL-MAIN-MOTION-W07' });
      await judge(L, SC, 'HIL-SERVO-07', 'chirp from the editor', r07, () => check07(r07, w07));
    }
  } catch (err) {
    stopped = err;
  } finally {
    await wrapUp(H, s);
  }
  L.settle(stopped);
}

// ═══ HIL-MAIN-MOTION-REFUSE: SERVO-08 ═══

/** A chirp past the machine's acceleration at its end only: 1 mm, 0.5 -> 3 Hz needs 355 mm/s² there (18.8 mm/s, under Vmax). */
const CHIRP_OVER = { name: 'MM-CHIRPX', moves: [chirp(1, 0.5, 3, 2)] };
/**
 * "No oscillation": a refused 1 mm wave would swing 2 mm. The carriage can
 * still twitch by a full step (1/200 rev = 5 µm) when the drive takes hold,
 * so stillness is judged at 20 µm.
 */
const STILL_MM = 0.02;

/** In the page: watch the position for `ms` once the test runs; STOP if it leaves ±0.5 mm. */
function watchStill(page, ms) {
  return page.evaluate(
    async ({ ms }) => {
      const { useStore } = await import('/src/store/useStore.ts');
      const live = () => globalThis.__madLive?.latest() ?? null;
      const p0 = live()?.machinePosition ?? 0;
      let lo = 0;
      let hi = 0;
      let n = 0;
      let tripped = false;
      const t0 = performance.now();
      while (performance.now() - t0 < ms) {
        const d = (live()?.machinePosition ?? p0) - p0;
        lo = Math.min(lo, d);
        hi = Math.max(hi, d);
        n += 1;
        if (!tripped && Math.abs(d) > 0.5) {
          tripped = true;
          void useStore.getState().emergencyStop();
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      return { lo, hi, span: hi - lo, n, tripped };
    },
    { ms },
  );
}
const CHIRP_PLAIN = { name: 'MM-CHIRPP', moves: [lin(10, 5)] };
const RAW_BAD = [
  { label: 'triangle', line: 'G123 A1 F0.2 C3 W1 E0.5', wf: { shape: 1, dwellHigh: 0, skewPerMille: 500 } },
  { label: 'hold', line: 'G123 A1 F0.2 C3 W0 H0.5 E0.5', wf: { shape: 0, dwellHigh: 0.5, skewPerMille: 500 } },
  { label: 'skew', line: 'G123 A1 F0.2 C3 W0 S0.8 E0.5', wf: { shape: 0, dwellHigh: 0, skewPerMille: 800 } },
];
const CHIRP_PLAIN_MSG = 'A chirp (E) must be a plain sine: no W1, H, L or S.';

/** Run a raw program written frame by frame (open, G90, G123, G122, test_run) and watch it. */
async function rawRefusal(page, id, wf) {
  const frames = [
    { cmd: 'MSG_WRITE_TEST_MOVE', bytes: openBytes(id) },
    { cmd: 'MSG_WRITE_TEST_MOVE', enc: 'Move', position: 0, value: { g: 90, x: 0, f: 0, p: 0 } },
    {
      cmd: 'MSG_WRITE_TEST_WAVEFORM',
      enc: 'WaveformMove',
      position: 1,
      value: { shape: wf.shape, amplitude: 1, frequency: 0.2, cycles: 3, dwellHigh: wf.dwellHigh, dwellLow: 0, skewPerMille: wf.skewPerMille, endFrequency: 0.5 },
    },
    { cmd: 'MSG_WRITE_TEST_MOVE', enc: 'Move', position: 2, value: { g: 122, x: 0, f: 0, p: 0 } },
  ];
  const replies = [];
  for (const f of frames) {
    const r = await sendFrame(page, f, 5000);
    replies.push(r.reply);
    if (r.reply !== 'ack') return { replies, error: `frame ${f.enc ?? 'open'} was ${r.reply}` };
    await sleep(f.bytes ? 300 : 30);
  }
  const p0 = (await liveSample(page)).machinePosition;
  const t0 = await pageNow(page);
  const run = await sendFrame(page, { cmd: 'MSG_WRITE_TEST_RUN', enc: 'TestRun', value: { gcodeId: id, testDataId: id } }, 5000);
  replies.push(run.reply);
  let lo = p0;
  let hi = p0;
  let end = null;
  let sawRunning = false;
  const clock0 = Date.now();
  while (Date.now() - clock0 < 12_000) {
    const ls = await liveSample(page);
    lo = Math.min(lo, ls.machinePosition);
    hi = Math.max(hi, ls.machinePosition);
    if ((await machineState(page))?.testRunning) sawRunning = true;
    end = (await toastsSince(page, t0)).find((x) => END_RE.test(x.msg)) ?? null;
    if (end && Date.now() - clock0 > 1500) break;
    await sleep(50);
  }
  return { replies, end: end?.msg ?? null, lo: lo - p0, hi: hi - p0, sawRunning, error: null };
}

async function refuse(H) {
  countsFromProfile(H);
  const SC = 'HIL-MAIN-MOTION-REFUSE';
  const L = ledger(H, SC, {
    'HIL-SERVO-08': ['not in the editor', 'refused by the app', 'refused by the firmware', 'end beyond the machine'],
  });
  let s = null;
  let stopped = null;
  try {
    s = await openSession([CHIRP_OVER, CHIRP_PLAIN]);
    const { page } = s;

    // ── The editor offers no hold, skew or triangle for a chirp ──
    const ui = await waveformFields(page, 'chirp');
    const sineUi = await waveformFields(page, 'sine');
    await L.part('HIL-SERVO-08', 'not in the editor', () => {
      const bad = [];
      const all = [...ui.labels, ...ui.options, ...sineUi.labels];
      const extra = all.filter((l) => /hold|dwell|skew|triangle|shape|\bW\b/i.test(l));
      if (extra.length) bad.push(`the editor offers ${extra.join(', ')}`);
      if (ui.selects !== 2) bad.push(`a chirp row has ${ui.selects} selects (want the move type and Waveform only)`);
      return verdictOf(bad, `Chirp row fields ${ui.labels.join(', ')}; Waveform options ${ui.options.join('/')}; Sine row ${sineUi.labels.join(', ')}`);
    });

    // ── A chirp whose end is beyond the machine: flagged before Run; Run anyway is refused by the firmware ──
    // Nothing here should move, so the carriage stays where it is (no jog to machine 0).
    await readyInPlace(page);
    const over = await runOnce(page, {
      sample: 'MM-Sample',
      motion: CHIRP_OVER.name,
      endTimeoutMs: 20_000,
      during: (pg) => watchStill(pg, 4000),
    });
    await L.part('HIL-SERVO-08', 'end beyond the machine', async () => {
      const bad = [];
      if (!over.started) throw new Error(`the run did not start: ${over.message}`);
      const acc = over.warnings.find((w) => w.id === 'machine-acceleration');
      if (!acc) bad.push(`no machine-acceleration warning before Run (warnings: ${over.warnings.map((w) => w.id).join(',') || 'none'})`);
      else if (!/355/.test(acc.text)) bad.push(`the acceleration warning is not judged at the 3 Hz end (355 mm/s²): '${acc.text}'`);
      if (!(over.asked ?? []).includes('machine-acceleration')) bad.push(`'Run past the limits?' listed ${JSON.stringify(over.asked)}`);
      if (!WAVE_REFUSED.test(over.end ?? '')) bad.push(`the firmware said '${over.end}' (want '${WAVE_REFUSED_TEXT}')`);
      const d = over.during;
      if (!(d.span <= STILL_MM)) bad.push(`the carriage moved ${f3(d.lo)}..${f3(d.hi)} mm from its start (want no oscillation: a 1 mm wave swings 2 mm)`);
      return verdictOf(
        bad,
        `warning '${acc?.text}'; asked ${JSON.stringify(over.asked)}; '${over.end}'; the carriage stayed within ${um(d.span)} ` +
          `(${d.n} live samples over 4 s${d.tripped ? ', GUARD TRIPPED' : ''})`,
      );
    });

    // ── Raw frames: a chirp with a triangle, a hold or skew, refused by the firmware ──
    await readyInPlace(page);
    await installFrames(page);
    const raws = [];
    for (const [k, bad] of RAW_BAD.entries()) raws.push({ label: bad.label, ...(await rawRefusal(page, `MMR8${k}${bad.label[0].toUpperCase()}`, bad.wf)) });
    await L.part('HIL-SERVO-08', 'refused by the firmware', () => {
      const bad = [];
      for (const r of raws) {
        if (r.error) bad.push(`${r.label}: ${r.error} (${r.replies.join(',')})`);
        else if (!WAVE_SHAPE_REFUSED.test(r.end ?? '')) bad.push(`${r.label}: the firmware said '${r.end}' (want '${WAVE_SHAPE_REFUSED_TEXT}'; replies ${r.replies.join(',')})`);
        if (r.hi - r.lo > STILL_MM) bad.push(`${r.label}: the encoder moved ${f3(r.lo)}..${f3(r.hi)} mm (want no oscillation)`);
      }
      return verdictOf(bad, raws.map((r) => `${r.label}: replies ${r.replies.join(',')}, '${r.end}', moved ${cnt(r.hi)}/${cnt(r.lo)}`).join('; '));
    });

    // ── The same lines as G-code: refused app-side before anything runs ──
    const app = [];
    for (const bad of RAW_BAD) {
      const r = await runOnce(page, { sample: 'MM-Sample', motion: CHIRP_PLAIN.name, gcode: ['G90', bad.line, 'G122'], endTimeoutMs: 3000 });
      app.push({ label: bad.label, line: bad.line, started: r.started, message: r.message, end: r.end });
    }
    await L.part('HIL-SERVO-08', 'refused by the app', () => {
      const bad = [];
      for (const r of app) {
        if (r.started) bad.push(`${r.label}: '${r.line}' started (${r.end})`);
        else if (!r.message.includes(CHIRP_PLAIN_MSG)) bad.push(`${r.label}: the runner said '${r.message}'`);
      }
      return verdictOf(bad, app.map((r) => `'${r.line}': '${r.message}'`).join('; '));
    });
  } catch (err) {
    stopped = err;
  } finally {
    // An app-side refusal leaves the program file open (BUG-2): reboot so the next scenario's test can start.
    await wrapUp(H, s, { reboot: true });
  }
  L.settle(stopped);
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs HIL_HELPERS) */
export default function scenarios(H) {
  return [
    {
      id: 'HIL-MAIN-MOTION-JUNCTION',
      name: 'look-ahead through a junction, a short next move, a reversal (TEST-35/36/37), from a J1 reset',
      opensProgrammingPort: true,
      run: () => junction(H),
    },
    { id: 'HIL-MAIN-MOTION-STAGED', name: 'STOP / Disable with a move staged: it never runs (SAFE-32)', run: () => staged(H) },
    {
      id: 'HIL-MAIN-MOTION-SETTLE',
      name: 'look-ahead stops at a dwell, a wave and the end (TEST-38), from a J1 reset',
      opensProgrammingPort: true,
      run: () => settle(H),
    },
    {
      id: 'HIL-MAIN-MOTION-SPEED',
      name: 'motion keeps its timing on the production image, J1 silent (SERVO-05)',
      opensProgrammingPort: true,
      run: () => speed(H),
    },
    { id: 'HIL-MAIN-MOTION-WAVE', name: "the editor's waveforms on the machine (PROF-19, TEST-39, SERVO-06/07)", run: () => waves(H) },
    { id: 'HIL-MAIN-MOTION-REFUSE', name: 'chirps the machine must refuse (SERVO-08)', run: () => refuse(H) },
  ];
}

/** The recording checks, for running them on a kept CSV (e2e/artifacts) without the machine. */
export const checks = { check35abs, check35rel, check36, check37, check38dwell, check38wave, check38end, checkSp100, checkSpSine, check39, check06, check07 };
