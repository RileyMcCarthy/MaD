/* global document, performance, setTimeout, console */
/**
 * HIL-MAIN-RESTRICT: the RESTRICTED cap on a move already staged (#369) on the
 * real machine (e2e/hil/behaviours.json, scenario NEW:HIL-MAIN-RESTRICT).
 *
 *   HIL-MAIN-RESTRICT      a test's second move (LIMIT-25, LIMIT-26), a slower
 *                          second move (LIMIT-27), and one-way caps (LIMIT-28)
 *   HIL-MAIN-RESTRICT-JOG  a second jog pressed during a jog (JOG-11)
 *
 * What turns RESTRICTED on in the middle of a move. The bench has no spring,
 * endstop, door or relay (P19/P20/P21 unwired), so the behaviours' own
 * sources are not here. What it has is the load cell's noise: at rest it
 * reads about -1.174 N with a white, Gaussian 5 mN spread, sampled at 1 kHz
 * (the ADS122U04 at 1000 SPS; app_control on the 1 kHz CONTROL cog compares
 * the size of every reading, untared, with Tensile Force Max). A Tensile
 * Force Max at about the 99th percentile of that size (measured
 * on the live stream just before, then written and rebooted onto, as main
 * reads it only at boot) makes the machine RESTRICTED (MACHINE_TENSION) for
 * a millisecond at a time, about ten times a second, at random, whether the
 * carriage moves or not (the reading does not change with motion: checked
 * over 30 000 samples of earlier runs). That is a restriction turning on in
 * the middle of every move, and the cap is one-way (app_motion.c:532-546
 * lowers the staged copy and never raises it), so:
 *
 *   - the RUNNING move was converted before any of them (a 1 % chance it
 *     was converted during one: the run is then repeated) and must not be
 *     slowed;
 *   - the STAGED move must run capped at Restricted Velocity 2;
 *   - the same programs on Tensile Force Max 5 (never restricted) are the
 *     negative control: the staged move runs at its own 5 mm/s.
 *
 * The recording's force column is the same 1 kHz reading, so the blips are
 * seen in it (`force_mN` above the limit). What the noise cannot give: a
 * restriction held long enough for the 1 Hz state poll to show its badge, one
 * placed inside a move's last 0.05 mm, or one that clears and stays clear.
 * Those parts are BLOCKED with what a person (or a relay) must do.
 *
 * Speeds come from the encoder (the recording's trajectory column can hold a
 * stale value for a debug line at a handover, which is where these
 * behaviours look). The bench motor intermittently fails to follow since
 * about 02:57 UTC 2026-11-13 (lost steps, SERVO_STALL): a scenario first jogs
 * 2 mm out and back, a run it could not follow is run once more, and parts
 * it could not run twice are BLOCKED with what was seen.
 *
 * The bench profile is written back (with its reboot) in a finally on every
 * path. Moves stay within 30 mm of machine 0, at 5 mm/s (returning too).
 */
import { newSilPage, connectToSil, waitPageTime, APP_URL } from '../fixtures.mjs';
import { bootInto, restoreBench } from './motion-lib.mjs';
import { recordToasts, setField } from './safety-probe.mjs';
import {
  BenchStall,
  followed,
  COMPLETE,
  stallSeen,
  STALL_MM,
  stallBlock,
  zeroHere,
  freshTracking,
  motorGate,
  machineState,
  lin,
  sampleProfile,
  seed,
  runOnce,
  downloadRun,
  motionOff,
  liveSample,
  idxAt,
  slope,
  firstIdx,
  ledger,
  startLive,
  stopLive,
  liveSlope,
  appLog,
  keepArtifact,
  f3,
  f2,
  sleep,
} from './new-motion-lib.mjs';

const SAMPLE = 'MR-Sample';
/** Restricted Velocity written for the capped checks (whole mm/s: the wire field is integer). */
const RV = 2;
/** The cap as the behaviours state it. */
const CAP = 2.1;
/** The blip rate the threshold aims at: the reading's 99th percentile (about 1 % of ticks restricted). */
const Z99 = 2.33;

const TWO = { name: 'MR-Two', moves: [lin(15, 5), lin(30, 5)] };
const SLOW = { name: 'MR-Slow', moves: [lin(15, 5), lin(25, 1)] };

const mm = (x) => f3(x);

// ── The machine's profile tricks ──

/** The machine force at rest on the live stream over `ms`: { mean, sd, min, max, n } in N. */
async function restingForce(page, ms = 4000) {
  await page.goto(`${APP_URL}#/control`);
  await page.getByText(/^Motion: (enabled|disabled)$/).waitFor({ timeout: 20_000 });
  const xs = await page.evaluate(async (ms) => {
    const out = [];
    let last = null;
    const t0 = performance.now();
    while (performance.now() - t0 < ms) {
      const s = globalThis.__madLive?.latest();
      if (s && s !== last && Number.isFinite(s.machineForce)) {
        last = s;
        out.push(s.machineForce);
      }
      await new Promise((r) => setTimeout(r, 5));
    }
    return out;
  }, ms);
  if (xs.length < 100) throw new Error(`only ${xs.length} force samples at rest in ${ms} ms`);
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length);
  return { mean, sd, min: Math.min(...xs), max: Math.max(...xs), n: xs.length };
}

/** Tensile Force Max (N, whole mN) at the 99th percentile of the reading's size. */
const blipLimit = (rest) => Math.round((Math.abs(rest.mean) + Z99 * rest.sd) * 1000) / 1000;

/**
 * On a fresh page: the bench profile with `patchFor(rest)` written and
 * booted onto, then `body(page, ctx)`, then the bench profile back (with its
 * reboot) on every path. `ctx` carries the force at rest, the patch, and
 * `reboot(patch)` to boot onto another patch on the same page.
 */
async function onProfile(H, label, body) {
  const base = H.machine().config;
  if (!base) throw new Error('HARNESS: the runner has not read the machine profile (hilPreflight)');
  const { browser, page } = await newSilPage();
  let changed = false;
  let restoreErr = null;
  let out;
  try {
    await connectToSil(page);
    await recordToasts(page);
    await seed(page, { samples: [sampleProfile(SAMPLE)], motions: [TWO, SLOW] });
    await motionOff(page);
    const ctx = {
      base,
      async boot(patch) {
        changed = true;
        await motionOff(page);
        const back = await bootInto(page, { ...base, ...patch });
        console.log(`      ${label}: booted onto ${JSON.stringify(patch)} (${back.__reboot?.used ?? '?'})`);
        return back;
      },
    };
    out = await body(page, ctx);
  } finally {
    await motionOff(page);
    if (changed) restoreErr = await restoreBench(page, browser, base, label);
    await browser.close().catch(() => {});
  }
  if (restoreErr) throw restoreErr;
  return out;
}

// ── Measuring a run ──

/**
 * Speed (mm/s) of column y fitted over the samples whose ENCODER position
 * lies in [lo, hi]. Speeds here come from the encoder: the recorded
 * trajectory can hold a stale value for a debug line's ~7 ms at each
 * handover (the CONTROL cog blocks on the debug log), which is exactly
 * where these behaviours look.
 */
function fitOver(s, y, lo, hi) {
  let a = -1;
  let b = -1;
  for (let i = 0; i < s.n; i += 1) {
    if (s.p[i] >= lo && s.p[i] <= hi) {
      if (a < 0) a = i;
      b = i;
    } else if (a >= 0 && i > b + 50) {
      break;
    }
  }
  return a < 0 || b - a < 5 ? NaN : slope(s.t, y, a, b);
}

/** Encoder speed (mm/s) at sample i: a straight-line fit over ±halfS. */
const encSpeed = (s, i, halfS = 0.005) => slope(s.t, s.p, idxAt(s.t, s.t[i] - halfS), idxAt(s.t, s.t[i] + halfS));

/**
 * The two-move run in numbers: the first move's cruise (middle 60 %), the
 * blips (force past `limitMn` in size) while it ran, the junction, the second move's
 * cruise and the end. Positions are in the run's frame (p0 = Sample 0).
 */
function twoMoveNumbers(s, { split, end, limitMn }) {
  const p0 = s.sp[0];
  const m1 = { lo: p0 + 0.2 * split, hi: p0 + 0.8 * split };
  const len2 = end - split;
  const m2 = { lo: p0 + split + 0.2 * len2, hi: p0 + split + 0.8 * len2 };
  const v1 = fitOver(s, s.p, m1.lo, m1.hi);
  const v2 = fitOver(s, s.p, m2.lo, m2.hi);
  const v2sp = fitOver(s, s.sp, m2.lo, m2.hi);
  // Blips: 1 kHz force readings past the limit while the first move ran.
  const i1 = firstIdx(s.n, (i) => s.sp[i] - p0 > 0.001);
  const iJ = firstIdx(s.n, (i) => s.p[i] - p0 >= split);
  const blips = [];
  if (limitMn !== null) {
    for (let i = Math.max(0, i1); i < (iJ < 0 ? s.n : iJ); i += 1) if (Math.abs(s.f[i]) > limitMn) blips.push({ t: s.t[i], p: s.p[i] - p0, f: s.f[i] });
  }
  const above = limitMn === null ? 0 : s.f.filter((x) => Math.abs(x) > limitMn).length / s.n;
  // The junction: the encoder's slowest point within ±1 mm of it (±5 ms fits).
  let vJmin = Infinity;
  for (let i = 0; i < s.n; i += 1) {
    const q = s.p[i] - p0;
    if (q < split - 1 || q > split + 1) continue;
    vJmin = Math.min(vJmin, encSpeed(s, i));
  }
  // The crossing speed: the encoder over ±2 ms about where it passes the junction.
  const vCross = iJ < 0 ? NaN : encSpeed(s, iJ, 0.002);
  return { p0, v1, v2, v2sp, blips, above, iJ, vJmin, vCross, endP: s.p[s.n - 1] - p0 };
}

/** The first encoder position (from p0) in [fromMm, toMm] where its speed (±3 ms) is under `vMax`. */
function brakeStart(s, p0, fromMm, toMm, vMax) {
  for (let i = 0; i < s.n; i += 1) {
    const q = s.p[i] - p0;
    if (q < fromMm || q > toMm) continue;
    if (encSpeed(s, i, 0.003) < vMax) return q;
  }
  return NaN;
}

/** Highest encoder speed (±5 ms fits) over (lo, hi] mm from p0. */
function maxSpeedOver(s, p0, lo, hi) {
  let m = 0;
  for (let i = 0; i < s.n; i += 1) {
    const q = s.p[i] - p0;
    if (q > lo && q <= hi) m = Math.max(m, encSpeed(s, i));
  }
  return m;
}

/** A run of `motion` from machine 5 / Sample 0 (zeroHere), downloaded; the Control badges sampled while it runs. */
async function recordedRun(H, page, motion, label) {
  await zeroHere(H, page);
  const run = await runOnce(page, {
    sample: SAMPLE,
    motion,
    endTimeoutMs: 60_000,
    during: async (pg) => {
      // The badges every 100 ms while the test runs (a restriction long enough for the 1 Hz state shows here).
      const seen = new Set();
      const t0 = Date.now();
      let motionOffSeen = false;
      while (Date.now() - t0 < 25_000) {
        const b = await pg.evaluate(() => {
          const out = {};
          for (const el of document.querySelectorAll('span.badge')) {
            const m = (el.textContent ?? '').trim().match(/^(Motion|Test|Restriction): (.*)$/);
            if (m) out[m[1]] = m[2];
          }
          return out;
        });
        if (b.Restriction) seen.add(b.Restriction);
        if (b.Motion === 'disabled') motionOffSeen = true;
        if (b.Test === 'idle' && Date.now() - t0 > 2000) break;
        await sleep(100);
      }
      return { restrictions: [...seen], motionOffSeen };
    },
  });
  if (!run.started) throw new Error(`${label}: the run did not start (${run.message})`);
  const fault = (await machineState(page))?.faultedReason ?? null;
  const dl = await downloadRun(page, run.name, label);
  const track = freshTracking(dl.series);
  console.log(`      ${label}: run ${run.name} '${run.end}', fault ${fault}, ${dl.series.n} samples, following error ${f3(track * 1000)} µm`);
  return { ...run, fault, track, s: dl.series };
}

/**
 * recordedRun, but a run the bench's motor could not follow (SERVO_STALL,
 * a lost-step following error, a jog that never arrived) is run once more;
 * stalled again, it returns { stalled: what was seen }.
 */
async function runFollowed(H, page, motion, label) {
  const seen = [];
  for (let k = 1; k <= 2; k += 1) {
    try {
      const r = await recordedRun(H, page, motion, k === 1 ? label : `${label}-again`);
      if (r.fault || r.track > STALL_MM || r.end === 'Test aborted: motion disabled') {
        seen.push(`${label}: '${r.end}', fault ${r.fault}, following error ${f3(r.track * 1000)} µm`);
        await motionOff(page);
        continue;
      }
      return r;
    } catch (err) {
      if (!(await stallSeen(page, err))) throw err;
      seen.push(`${label}: ${String(err?.message ?? err).slice(0, 160)}`);
      await motionOff(page);
    }
  }
  return { stalled: seen.join('; ') };
}

// ═══ HIL-MAIN-RESTRICT: LIMIT-25, LIMIT-26, LIMIT-27, LIMIT-28 ═══

const RUN_PARTS = {
  'HIL-LIMIT-25': ['no-trigger control', 'staged move capped mid-move', 'badge MACHINE_TENSION'],
  'HIL-LIMIT-26': ['no-trigger control', 'brakes to the cap at the junction', 'trigger inside the braking distance'],
  'HIL-LIMIT-27': ['slower move not sped up'],
  'HIL-LIMIT-28': ['cap stays after the restriction clears', 'relay pulse and release'],
};

async function restrictRuns(H) {
  const SC = 'HIL-MAIN-RESTRICT';
  const L = ledger(H, SC, RUN_PARTS);
  let stopped = null;
  try {
    await onProfile(H, SC, async (page, ctx) => {
      // ── Negative control: Restricted Velocity 2, never restricted (Tensile Force Max as the bench) ──
      const gate = {};
      if (!(await motorGate(H, page, L, SC, {}, gate))) throw new BenchStall(`before any run: ${gate.seen}`);
      await ctx.boot({ 'Restricted Velocity (mm/s)': RV });
      const rest = await restingForce(page);
      const limitN = blipLimit(rest);
      const control = followed(await runFollowed(H, page, TWO.name, 'HIL-MAIN-RESTRICT-control'));
      const c = twoMoveNumbers(control.s, { split: 15, end: 30, limitMn: null });
      const controlNote =
        `Tensile Force Max ${ctx.base['Tensile Force Max (N)']} N, RV ${RV}: move 1 ${f2(c.v1)}, move 2 ${f2(c.v2)} mm/s, ` +
        `junction ${f2(c.vCross)} mm/s (slowest ${f2(c.vJmin)} within ±1 mm), ended ${mm(c.endP)}; '${control.end}'`;
      const controlBad = [];
      if (control.end !== COMPLETE) controlBad.push(`the run ended '${control.end}'`);
      if (!(c.v2 >= 4.8 && c.v2 <= 5.2)) controlBad.push(`move 2 cruised at ${f2(c.v2)} mm/s with nothing restricting it (want about 5)`);
      if (Math.abs(c.endP - 30) > 0.1) controlBad.push(`ended at p0+${mm(c.endP)}`);
      for (const id of ['HIL-LIMIT-25', 'HIL-LIMIT-26']) {
        await L.part(id, 'no-trigger control', () => {
          const bad = [...controlBad];
          if (id === 'HIL-LIMIT-26' && !(c.vCross >= 4.75 && c.vCross <= 5.25)) bad.push(`crossed the junction at ${f2(c.vCross)} mm/s (want about 5)`);
          if (id === 'HIL-LIMIT-25' && c.vJmin < 0.5) bad.push(`stopped at the junction (${f2(c.vJmin)} mm/s)`);
          if (bad.length) throw new Error(`${bad.join('; ')} [${controlNote}]`);
          return controlNote;
        });
      }

      // ── The blips: Tensile Force Max at the reading's 99th percentile ──
      await ctx.boot({ 'Restricted Velocity (mm/s)': RV, 'Tensile Force Max (N)': limitN });
      const limitMn = limitN * 1000;
      const restNote = `force at rest ${f3(rest.mean)} ± ${f3(rest.sd)} N (${rest.n} live samples); Tensile Force Max ${limitN} N`;
      // A run whose first move was converted during a blip runs capped from its start, and a blip
      // in move 1's last mm holds the move under way to Restricted Velocity there, so the brake at
      // the junction is no longer the staged move's: repeat either, up to twice.
      const tailBlip = (n) => n.blips.find((b) => b.p >= 13.9) ?? null;
      let trig = null;
      let t = null;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        trig = followed(await runFollowed(H, page, TWO.name, `HIL-MAIN-RESTRICT-trig${attempt}`));
        t = twoMoveNumbers(trig.s, { split: 15, end: 30, limitMn });
        if (t.v1 >= 4.8 && !tailBlip(t)) break;
        console.log(`      move 1 ran at ${f2(t.v1)} mm/s${tailBlip(t) ? `, restricted at p0+${mm(tailBlip(t).p)}` : ''}: once more`);
      }
      const inWindow = t.blips.filter((b) => b.p >= 2 && b.p <= 13);
      const pTrig = inWindow.length ? inWindow[0].p : NaN;
      const after = fitOver(trig.s, trig.s.p, t.p0 + pTrig + 0.3, t.p0 + 14);
      const trigNote =
        `${restNote}; ${(t.above * 100).toFixed(2)} % of the 1 kHz readings above it, ${t.blips.length} during move 1 ` +
        `(first in [2,13] mm at p0+${mm(pTrig)}); move 1 ${f2(t.v1)} mm/s (${f2(after)} after that blip), junction ${f2(t.vCross)} ` +
        `(slowest ${f2(t.vJmin)} within ±1 mm), move 2 ${f2(t.v2)} mm/s (trajectory ${f2(t.v2sp)}), ended p0+${mm(t.endP)}; '${trig.end}'`;
      keepArtifact('HIL-MAIN-RESTRICT-blips.json', { limitN, rest, blips: t.blips.slice(0, 200), above: t.above });

      await L.part('HIL-LIMIT-25', 'staged move capped mid-move', () => {
        const bad = [];
        if (trig.end !== COMPLETE) bad.push(`the run ended '${trig.end}'`);
        if (!inWindow.length) throw new Error(`premise: no restriction (force past ${limitN} N in size) between p0+2 and p0+13 mm [${trigNote}]`);
        if (!(t.v1 >= 4.8 && t.v1 <= 5.2)) bad.push(`move 1 cruised at ${f2(t.v1)} mm/s (want 4.8-5.2: the running move is not slowed)`);
        if (!(after >= 4.8 && after <= 5.2)) bad.push(`after the trigger move 1 ran at ${f2(after)} mm/s (want 4.8-5.2)`);
        if (t.vJmin < 0.5) bad.push(`the carriage stopped at the junction (${f2(t.vJmin)} mm/s)`);
        if (!(t.v2 <= CAP)) bad.push(`move 2 cruised at ${f2(t.v2)} mm/s (want <= ${CAP}: capped at Restricted Velocity ${RV})`);
        if (Math.abs(t.endP - 30) > 0.1) bad.push(`ended at p0+${mm(t.endP)} (want 30 within 0.1)`);
        if (bad.length) throw new Error(`${bad.join('; ')} [${trigNote}]`);
        return trigNote;
      });
      const motionOffSeen = trig.during?.motionOffSeen;
      L.blocked(
        'HIL-LIMIT-25',
        'badge MACHINE_TENSION',
        `the bench's only mid-move source restricts for ~1 ms at a time, which the 1 Hz state poll almost never catches ` +
          `(badges seen during the run: ${JSON.stringify(trig.during?.restrictions ?? [])}; Motion stayed ${motionOffSeen ? 'NOT ' : ''}enabled). ` +
          'Needs a held source: a spring in series with the load cell passing Tensile Force Max during move 1, or a relay pulling P21 (door) high; ' +
          "then the badge should go 'Restriction: NONE' -> 'MACHINE_TENSION' (or 'DOOR') with 'Motion: enabled' kept",
      );

      if (tailBlip(t)) {
        L.blocked(
          'HIL-LIMIT-26',
          'brakes to the cap at the junction',
          `premise not established in 3 runs: the noise restricted the machine at p0+${mm(tailBlip(t).p)}, in move 1's last mm, which ` +
            'holds the move under way to Restricted Velocity there (app_motion.c), so the brake for the capped staged move cannot be ' +
            `told apart [${trigNote}]. Needs a restriction source that is quiet near the junction (a relay on P21)`,
        );
      } else await L.part('HIL-LIMIT-26', 'brakes to the cap at the junction', () => {
        const bad = [];
        const before = fitOver(trig.s, trig.s.p, t.p0 + 14.0, t.p0 + 14.9);
        const brake = brakeStart(trig.s, t.p0, 14.5, 15.1, 4.8);
        const afterMax = maxSpeedOver(trig.s, t.p0, 15.05, 16);
        if (!(before >= 4.8 && before <= 5.2)) bad.push(`before p0+14.9 the trajectory ran ${f2(before)} mm/s (want about 5)`);
        // Through 4.8 mm/s braking from 5 to 2: due at 15 - (4.8^2 - 2^2)/(2*200) = 14.952.
        const due = 15 - (4.8 * 4.8 - RV * RV) / (2 * 200);
        if (!(Math.abs(brake - due) <= 0.03)) bad.push(`it was braking through 4.8 mm/s at p0+${mm(brake)} (want about ${mm(due)})`);
        if (!(t.vCross > 0.5 && t.vCross <= CAP)) {
          const late = brake - (15 - (4.8 * 4.8 - RV * RV) / (2 * 200));
          bad.push(
            `the carriage crossed the junction at ${f2(t.vCross)} mm/s (want 0.5-${CAP})` +
              (late > 0.005 ? `: it began braking ${f3(late * 1000)} µm late (BUG-49: stage 1 brakes a tick late, dev_servo.c stage-1 vStop)` : ''),
          );
        }
        if (t.vJmin < 0.5) bad.push(`it slowed to ${f2(t.vJmin)} mm/s around the junction (want no stop)`);
        if (afterMax > CAP) bad.push(`after p0+15.05 it reached ${f2(afterMax)} mm/s (want <= ${CAP})`);
        const n = `${f2(before)} mm/s to p0+14.9, through 4.8 mm/s at p0+${mm(brake)} (due 14.952), crossed at ${f2(t.vCross)} (slowest ${f2(t.vJmin)}), ` +
          `max ${f2(afterMax)} after p0+15.05; control crossed at ${f2(c.vCross)}`;
        if (bad.length) throw new Error(`${bad.join('; ')} [${n}]`);
        return n;
      });
      L.blocked(
        'HIL-LIMIT-26',
        'trigger inside the braking distance',
        'the noise restricts the machine ~10 times a second from the start of move 1, so the first restriction can never be placed in ' +
          "move 1's last 0.05 mm. Needs a relay on P21 (door) closed ~10 ms before p0+15: expected the junction crossed faster than 2 mm/s, " +
          'then the second move slowed to the cap within about 15 ms',
      );

      // ── LIMIT-27: 15 mm at 5 then 10 mm at 1, restricted mid-move: the slower move is not sped up ──
      let slow = null;
      let u = null;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        slow = followed(await runFollowed(H, page, SLOW.name, `HIL-MAIN-RESTRICT-slow${attempt}`));
        u = twoMoveNumbers(slow.s, { split: 15, end: 25, limitMn });
        if (u.v1 >= 4.8) break;
      }
      await L.part('HIL-LIMIT-27', 'slower move not sped up', () => {
        const bad = [];
        if (slow.end !== COMPLETE) bad.push(`the run ended '${slow.end}'`);
        if (!u.blips.length) throw new Error(`premise: no restriction (force past ${limitN} N in size) seen while move 1 ran`);
        if (!(u.v1 >= 4.8 && u.v1 <= 5.2)) bad.push(`move 1 ran at ${f2(u.v1)} mm/s`);
        if (!(Math.abs(u.v2 - 1) <= 0.1)) bad.push(`move 2 cruised at ${f2(u.v2)} mm/s (want 1.0 within 0.1, not the cap ${RV})`);
        if (Math.abs(u.endP - 25) > 0.1) bad.push(`ended at p0+${mm(u.endP)} (want 25 within 0.1)`);
        const n = `${u.blips.length} restriction readings during move 1 (first at p0+${mm(u.blips[0]?.p)}); move 1 ${f2(u.v1)}, move 2 ` +
          `${f2(u.v2)} mm/s (trajectory ${f2(u.v2sp)}), ended p0+${mm(u.endP)}; '${slow.end}'`;
        if (bad.length) throw new Error(`${bad.join('; ')} [${n}]`);
        return n;
      });

      // ── LIMIT-28: the one-way cap. The blips clear within a millisecond, so move 2 started with the machine NOT restricted ──
      await L.part('HIL-LIMIT-28', 'cap stays after the restriction clears', () => {
        const iStart2 = t.iJ;
        const at = trig.s.f[iStart2];
        const n = `in the run above the machine was restricted on ${(t.above * 100).toFixed(2)} % of ticks, one ms at a time; at move 2's ` +
          `start the reading was ${at} mN against ${limitMn} (${Math.abs(at) > limitMn ? 'restricted' : 'not restricted'}), yet move 2 ` +
          `cruised at ${f2(t.v2)} mm/s over its whole middle (max ${f2(maxSpeedOver(trig.s, t.p0, 15.05, 29))} after p0+15.05)`;
        if (!(t.v2 <= CAP)) throw new Error(`move 2 was not held at the cap after the restriction cleared [${n}]`);
        return n;
      });
      L.blocked(
        'HIL-LIMIT-28',
        'relay pulse and release',
        "needs a relay that pulls P21 (door) high for ~1.5 s from p0+3 mm and releases it before p0+15: then 'Restriction: DOOR' and " +
          "'NONE' again show before move 2, move 2 still cruises <= 2.1 mm/s, and a third 10 mm move (converted unrestricted) runs at about " +
          "5 mm/s. The bench's noise source keeps restricting during move 2, so a third move is capped too and the badges never show",
      );
    });
  } catch (err) {
    if (err instanceof BenchStall) L.blockUnseen(stallBlock(SC, err.message));
    else stopped = err;
  }
  L.settle(stopped);
}

// ═══ HIL-MAIN-RESTRICT-JOG: JOG-11 ═══

/**
 * Two jogs from Control (Jog 15, Speed 5), the second pressed `gapMs` after
 * the first, the live stream recorded until the carriage rests. `second` is
 * '+ Jog up' or '− Jog down'. Returns the rows, the manual-move replies and
 * where it started.
 */
async function twoJogs(H, page, second, label) {
  await zeroHere(H, page);
  await setField(page, 'Jog (mm)', 15);
  await setField(page, 'Speed (mm/s)', 5);
  await waitPageTime(page, 300);
  const p0 = (await liveSample(page)).machinePosition;
  const tLog = Date.now();
  // Guard: never past 31 mm or below -1 mm of the start.
  await startLive(page, label, { field: 'machinePosition', lo: p0 - 1, hi: p0 + 31 });
  const pressed = await page.evaluate(async (second) => {
    const txt = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const btn = (name) => [...document.querySelectorAll('button')].find((b) => txt(b) === name);
    const at = [];
    for (const name of ['+ Jog up', second]) {
      const b = btn(name);
      if (!b || b.disabled) return { error: `'${name}' ${b ? 'disabled' : 'missing'}`, at };
      b.click();
      at.push(performance.timeOrigin + performance.now());
      await new Promise((r) => setTimeout(r, 400));
    }
    return { error: null, at };
  }, second);
  // Rest: the position unchanged for 1 s, at most 25 s.
  const t0 = Date.now();
  let last = NaN;
  let still = 0;
  while (Date.now() - t0 < 25_000) {
    await sleep(250);
    const p = (await liveSample(page)).machinePosition;
    still = Math.abs(p - last) < 0.0005 ? still + 1 : 0;
    last = p;
    if (still >= 4 && Date.now() - t0 > 2000) break;
  }
  const rec = await stopLive(page, label);
  const fault = (await machineState(page))?.faultedReason ?? null;
  await motionOff(page);
  const entries = await appLog(page);
  // Lost steps: the encoder far behind the trajectory (machineCommanded) while it moves.
  let track = 0;
  for (let i = 1; i < rec.rows.length; i += 1) if (rec.rows[i][5] !== rec.rows[i - 1][5]) track = Math.max(track, Math.abs(rec.rows[i][5] - rec.rows[i][1]));
  const replies = entries
    .filter((e) => e.cat === 'proto' && (e.tag === 'ack' || e.tag === 'nack') && String(e.msg ?? '').startsWith('WRITE_MANUAL_MOVE(') && e.t >= tLog - 500)
    .map((e) => e.tag);
  keepArtifact(`${label}.live.json`, rec.rows);
  if (pressed.error) throw new Error(`${label}: ${pressed.error}`);
  return { p0, rows: rec.rows, tripped: rec.tripped, replies, end: last, fault, track, pressedAt: pressed.at };
}

/** twoJogs, once more if the bench's motor did not follow; { stalled } if it did not twice. */
async function jogsFollowed(H, page, second, label) {
  const seen = [];
  for (let k = 1; k <= 2; k += 1) {
    try {
      const j = await twoJogs(H, page, second, k === 1 ? label : `${label}-again`);
      if (j.fault || j.track > STALL_MM) {
        seen.push(`${label}: fault ${j.fault}, following error ${f3(j.track * 1000)} µm`);
        continue;
      }
      return j;
    } catch (err) {
      if (!(await stallSeen(page, err))) throw err;
      seen.push(`${label}: ${String(err?.message ?? err).slice(0, 160)}`);
      await motionOff(page);
    }
  }
  return { stalled: seen.join('; ') };
}

/**
 * Two jogs in numbers: the first jog's cruise, the second's (middle 60 % of
 * each 15 mm, on machine position over page time), the slowest point around
 * the junction (80 ms fits), the blips seen (live force past `limitN` in size) and the end.
 */
function jogNumbers(j, { back, limitN }) {
  const rows = j.rows.map((r) => [r[0], r[1] - j.p0, r[2], r[3]]);
  // Jog 1 is the way up: the rows before the carriage's highest point (a retreat comes back through [3, 12]).
  const iTop = rows.reduce((m, r, i) => (r[1] > rows[m][1] ? i : m), 0);
  const v1 = liveSlope(rows.slice(0, iTop + 1), 1, 3, 12);
  const v2 = back ? liveSlope(rows.filter((r, i) => i > rows.findIndex((x) => x[1] > 14.9)), 1, 3, 12) : liveSlope(rows, 1, 18, 27);
  let vJmin = Infinity;
  for (let i = 0; i < rows.length; i += 1) {
    if (rows[i][1] < 14 || rows[i][1] > 15.9) continue;
    const win = rows.filter((r) => Math.abs(r[0] - rows[i][0]) <= 40);
    if (win.length < 4) continue;
    vJmin = Math.min(vJmin, Math.abs(slope(win.map((r) => r[0] / 1000), win.map((r) => r[1]), 0, win.length - 1)));
  }
  const top = Math.max(...rows.map((r) => r[1]));
  const blips = limitN === null ? [] : rows.filter((r) => Math.abs(r[3]) > limitN && r[1] < 15);
  return { v1: Math.abs(v1.v), v2: Math.abs(v2.v), n2: v2.n, vJmin, top, end: j.end - j.p0, blips };
}

/**
 * Whether the live force was over `limitN` (MACHINE_TENSION) on every reading
 * of the `ms` before the second jog's press: { ok, note }.
 */
function heldBefore(j, limitN, ms) {
  const t2 = j.pressedAt?.[1];
  if (!Number.isFinite(t2)) return { ok: false, note: 'the second press time is unknown' };
  const win = j.rows.filter((r) => r[0] >= t2 - ms && r[0] <= t2);
  const over = win.filter((r) => Math.abs(r[3]) > limitN).length;
  const ok = win.length >= 10 && over === win.length;
  return { ok, note: `${over} of ${win.length} live readings in the ${ms} ms before jog 2 over ${limitN} N` };
}

const JOG_PARTS = {
  'HIL-JOG-11': ['both jogs ACKed', 'no-trigger control', 'second jog capped', 'retreat capped', 'badge MACHINE_TENSION'],
};

async function restrictJogs(H) {
  const SC = 'HIL-MAIN-RESTRICT-JOG';
  const L = ledger(H, SC, JOG_PARTS);
  let stopped = null;
  try {
    await onProfile(H, SC, async (page, ctx) => {
      const gate = {};
      if (!(await motorGate(H, page, L, SC, {}, gate))) throw new BenchStall(`before any jog: ${gate.seen}`);
      await ctx.boot({ 'Restricted Velocity (mm/s)': RV });
      const rest = await restingForce(page);
      const limitN = blipLimit(rest);
      const ctl = followed(await jogsFollowed(H, page, '+ Jog up', 'HIL-MAIN-RESTRICT-JOG-control'));
      const c = jogNumbers(ctl, { back: false, limitN: null });
      await L.part('HIL-JOG-11', 'no-trigger control', () => {
        const n = `Tensile Force Max ${ctx.base['Tensile Force Max (N)']} N: jog 1 ${f2(c.v1)}, jog 2 ${f2(c.v2)} mm/s, slowest ${f2(c.vJmin)} ` +
          `at the junction, ended +${mm(c.end)}; replies ${ctl.replies.join(',')}`;
        const bad = [];
        if (!(c.v2 >= 4.8 && c.v2 <= 5.2)) bad.push(`jog 2 ran at ${f2(c.v2)} mm/s with nothing restricting it`);
        if (Math.abs(c.end - 30) > 0.1) bad.push(`ended +${mm(c.end)}`);
        if (bad.length) throw new Error(`${bad.join('; ')} [${n}]`);
        return n;
      });

      await ctx.boot({ 'Restricted Velocity (mm/s)': RV, 'Tensile Force Max (N)': limitN });
      const restNote = `force at rest ${f3(rest.mean)} ± ${f3(rest.sd)} N; Tensile Force Max ${limitN} N`;
      let same = null;
      let a = null;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        same = followed(await jogsFollowed(H, page, '+ Jog up', `HIL-MAIN-RESTRICT-JOG-same${attempt}`));
        a = jogNumbers(same, { back: false, limitN });
        if (a.v1 >= 4.8) break;
      }
      const ackNote = (j) => `${j.replies.filter((x) => x === 'ack').length} of 4 manual-move frames ACKed (${j.replies.join(',')})`;
      await L.part('HIL-JOG-11', 'both jogs ACKed', () => {
        if (same.replies.filter((x) => x === 'ack').length < 4 || same.replies.includes('nack')) throw new Error(ackNote(same));
        return `${ackNote(same)}: two G91 + G0 pairs (DeviceSession.worker.ts manualMove)`;
      });
      // The premise: the machine is RESTRICTED when jog 2 is converted. The live force must be over
      // Tensile Force Max on every reading of the second before jog 2 is pressed (a restriction held
      // >= 1 s); the bench's noise source restricts ~1 ms at a time, so without a held source
      // (a spring, or a relay on P21/P19/P20) the premise cannot be set up and the part is BLOCKED.
      const held = heldBefore(same, limitN, 1000);
      if (!held.ok) {
        L.blocked(
          'HIL-JOG-11',
          'second jog capped',
          `premise not established: the restriction was not held for the 1 s before jog 2 was pressed (${held.note}; ${restNote}; ` +
            `jog 2 then cruised at ${f2(a.v2)} mm/s). Needs a held source during jog 1 (a spring on the load cell, or a relay on ` +
            'P21/P19/P20): then jog 2 should cruise at no more than Restricted Velocity',
        );
      } else await L.part('HIL-JOG-11', 'second jog capped', () => {
        const n = `${restNote}; ${a.blips.length} restricted readings seen live during jog 1; jog 1 ${f2(a.v1)}, jog 2 ${f2(a.v2)} mm/s ` +
          `(${a.n2} samples), slowest ${f2(a.vJmin)} at the junction, ended +${mm(a.end)}${same.tripped !== null ? `; GUARD tripped at ${mm(same.tripped)}` : ''}`;
        const bad = [];
        if (!(a.v1 > CAP && a.v1 <= 5.2)) bad.push(`jog 1 ran at ${f2(a.v1)} mm/s (want faster than ${CAP}: it started unrestricted)`);
        if (!(a.v2 <= CAP)) bad.push(`jog 2 cruised at ${f2(a.v2)} mm/s (want <= ${CAP})`);
        if (a.vJmin < 0.5) bad.push(`the carriage rested between the jogs (${f2(a.vJmin)} mm/s)`);
        if (Math.abs(a.end - 30) > 0.1) bad.push(`ended +${mm(a.end)} (want 30 within 0.1)`);
        if (bad.length && a.v2 > CAP && !a.blips.length) throw new Error(`premise unproven: no restricted reading seen live; ${bad.join('; ')} [${n}]`);
        if (bad.length) throw new Error(`${bad.join('; ')} [${n}]`);
        return n;
      });

      let back = null;
      let b = null;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        back = followed(await jogsFollowed(H, page, '− Jog down', `HIL-MAIN-RESTRICT-JOG-back${attempt}`));
        b = jogNumbers(back, { back: true, limitN });
        if (b.v1 >= 4.8) break;
      }
      await L.part('HIL-JOG-11', 'retreat capped', () => {
        const n = `jog up ${f2(b.v1)} mm/s to +${mm(b.top)}, back down at ${f2(b.v2)} mm/s (${b.n2} samples), ended +${mm(b.end)}; ` +
          `${ackNote(back)}`;
        const bad = [];
        // The jog up is the premise: started unrestricted, so it runs faster than the cap. Each
        // blip holds the move under way to Restricted Velocity while it lasts (app_motion.c), so
        // its average sits a little under 5 mm/s.
        if (!(b.v1 > CAP && b.v1 <= 5.2)) bad.push(`jog up ran at ${f2(b.v1)} mm/s (want faster than ${CAP}: it started unrestricted)`);
        if (Math.abs(b.top - 15) > 0.1) bad.push(`turned at +${mm(b.top)} (want 15)`);
        if (!(b.v2 <= CAP)) bad.push(`backed off at ${f2(b.v2)} mm/s (want <= ${CAP})`);
        if (Math.abs(b.end) > 0.1) bad.push(`ended +${mm(b.end)} (want back at the start within 0.1)`);
        if (bad.length) throw new Error(`${bad.join('; ')} [${n}]`);
        return n;
      });
      L.blocked(
        'HIL-JOG-11',
        'badge MACHINE_TENSION',
        "the bench's only mid-move source restricts for ~1 ms at a time, too short for the 1 Hz state poll. Needs a held source (a spring " +
          "on the load cell, or a relay on P21/P19/P20) during jog 1: then the badge should read 'Restriction: MACHINE_TENSION' or 'DOOR'",
      );
    });
  } catch (err) {
    if (err instanceof BenchStall) L.blockUnseen(stallBlock(SC, err.message));
    else stopped = err;
  }
  L.settle(stopped);
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs HIL_HELPERS) */
export default function scenarios(H) {
  return [
    { id: 'HIL-MAIN-RESTRICT', name: 'a staged move is capped when the machine turns RESTRICTED mid-move (LIMIT-25..28)', run: () => restrictRuns(H) },
    { id: 'HIL-MAIN-RESTRICT-JOG', name: 'a second jog is capped when the machine turns RESTRICTED mid-jog (JOG-11)', run: () => restrictJogs(H) },
  ];
}


/** The recording measures, for running them on a kept CSV (e2e/artifacts) without the machine. */
export const measures = { twoMoveNumbers, brakeStart, maxSpeedOver, fitOver };
