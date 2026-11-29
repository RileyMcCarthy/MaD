/* global console */
/**
 * HIL-FORCE: the force path on the real machine (e2e/hil/behaviours.json).
 *
 *   HIL-FORCE      HIL-LIMIT-02  the sample Max force stops a running test
 *   HIL-FORCE-CAL  HIL-CAL-04    the force reading follows the load-cell constants
 *
 * The bench: a free-spinning NEMA17 (1 mm = 1 rev, encoder 2400/mm), and a
 * load cell on an ADS122U04 that reads about -1.18 N at rest, with nothing
 * that can load it (no specimen, no spring, no weights). The control port has
 * no reset line: a connect finds the machine as the last scenario left it,
 * so HIL-FORCE zeroes length and force itself, and HIL-FORCE-CAL reboots
 * (H.reboot, the reboot command with the boot-marker fingerprint) whenever it
 * needs the firmware to load its profile from the card.
 *
 * HIL-LIMIT-02, read from the source. app_monitor compares |sample force|
 * (machine force minus the Zero force tare, whole mN) STRICTLY against the
 * sample profile's maxForce on every 1 kHz MONITOR tick, on the same value it
 * logs (app_monitor.c processSample, setOutput); app_testManagement ends a
 * RUNNING test on the flag at its next CONTROL tick with "Test stopped: sample
 * limit exceeded" and aborts the queued moves; dev_servo_stop ramps the
 * commanded velocity to 0. The recording runs on for a 100 ms tail and closes
 * (app_monitor.c, LOGGING_STOPPING). SAMPLE_TENSION mirrors the flag only
 * while a test runs (app_control.c:198-213), so it lives about one tick
 * against the app's 1 Hz state poll: it is recorded here, not asserted.
 *
 * The force that crosses the limit, with no spring: the load cell's own noise.
 * After Zero force the sample force is the reading's noise about the tare
 * (Gaussian, sigma about 5 mN at about 1000 readings a second, no drift:
 * measured in this suite's CSVs). A whole-mN Max force about 3.5 sigma out is
 * crossed, at a random moment, a few seconds into a slow +20 mm @ 1 mm/s
 * tension test: the limit is picked from the noise measured just before the
 * run for an expected first crossing about 3 s in. The firmware cannot tell
 * that excursion from a spring's force: it is |Sample Force| strictly above
 * Max force, while the test runs and the carriage moves. Every reading the
 * monitor compares is in the CSV, so the CSV shows the first reading over the
 * limit, that the motion stopped at it, and that the recording ended 100 ms
 * after it.
 *
 * HIL-CAL-04, read from the source. dev_forceGauge computes
 * mN = (signal - zeroBalance)[nV/V] * capacity[mN] / sensitivity[nV/V]
 * with lib_utility_muldiv64_signed, which returns 0 for sensitivity 0
 * (lib_utility.c:87-128), from constants it reads once, at init. The bridge
 * signal at rest (about +57 uV/V here) is the known input: the reading under
 * the bench constants gives it, and each change of constants must move the
 * reading as the formula says, after a reboot and not before. Each change is
 * written through Settings, the Reboot needed prompt answered 'Do it later'
 * while the reading is checked unchanged, then 'Reboot now' (fingerprinted).
 * The weights and a bridge driven past the ADC's range need a person:
 * BLOCKED with what held.
 */
import { waitPageTime } from '../fixtures.mjs';
import { profileDiff } from '../hil-profile.mjs';
import {
  COMPLETE,
  LIMIT_STOP,
  analyseTrip,
  awaitMachineIdle,
  awaitRebootNotice,
  chooseLimit,
  disableMotion,
  downloadRun,
  fmt,
  gotoControl,
  linTo,
  liveBadges,
  liveWindow,
  onMachine,
  readFromDevice,
  readOnMachine,
  sampleProfile,
  seed,
  selectProfiles,
  startRun,
  stats,
  verdictBook,
  watchRun,
  writeAndReboot,
  writeConfigUI,
  zeroForceUI,
} from './limits-lib.mjs';

const RESTRICTIONS = ['NONE', 'SAMPLE_LENGTH', 'SAMPLE_TENSION', 'MACHINE_TENSION', 'UPPER_ENDSTOP', 'LOWER_ENDSTOP', 'DOOR'];

// ── HIL-LIMIT-02 ──

/** The slow tension program: to sample +20 mm at 1 mm/s (20 s) from the zeroed gauge, far longer than the expected crossing. */
const PROGRAM_MM = 20;
const SPEED = 1;
const MOTION = 'FC-T20-1';
/** Expected first crossing (s) the limit is picked for, and fresh readings per second (CSV: ~998 rows/s, ~10% repeats). */
const TARGET_S = 3;
const RATE_HZ = 950;
/** A crossing this early (s into the recording, or mm moved) did not happen in a moving test: try again, higher. */
const EARLY_S = 0.15;
const EARLY_MM = 0.1;
const ATTEMPTS = 3;

/**
 * One run of the program against Max force `L` mN, watched live and read
 * back from its CSV. kind: 'moving-trip' (the limit stopped the moving test),
 * 'early-trip', 'no-trip' (the program completed), or 'fail' (with why).
 */
async function attempt(H, page, { L, sample, k }) {
  const r = { L, k, sample };
  await selectProfiles(page, sample, MOTION);
  const run = await startRun(page, H);
  if (run.error) return { ...r, kind: 'fail', why: `the run was refused: ${run.error}` };
  r.name = run.name;
  try {
    r.held = await readOnMachine(page);
    r.watch = await watchRun(page, run.baseId, (PROGRAM_MM / SPEED) * 1000 + 20_000);
  } finally {
    if (!r.watch?.end) await disableMotion(page);
  }
  if (!r.watch.end) {
    return { ...r, kind: 'fail', why: `no end-of-test notification within ${r.watch.elapsedMs} ms (saw ${JSON.stringify(r.watch.notes)})` };
  }
  await awaitMachineIdle(page);
  await waitPageTime(page, 500);
  r.dl = await downloadRun(page, run.name, `HIL-FORCE-${k}-L${L}-${run.name}.csv`);
  r.csv = r.dl.ok ? analyseTrip(r.dl.csv.rows, L) : null;
  const end = r.watch.end.msg;
  if (end === COMPLETE) {
    if (!r.csv) return { ...r, kind: 'fail', why: `the program completed and its CSV could not be read (${r.dl.error})` };
    // Rows over the limit before the 100 ms tail began were compared by the
    // monitor while the test ran (app_monitor.c:222-237): any of them should have stopped it.
    const missed = r.dl.csv.rows.filter((x) => Math.abs(x.f) > L && x.t <= r.csv.tEnd - 0.12);
    if (missed.length) {
      return {
        ...r,
        kind: 'fail',
        why:
          `the program ran to "${COMPLETE}" although ${missed.length} CSV reading(s) were over Max force ${L} mN while it ` +
          `ran (first ${missed[0].f} mN at ${fmt(missed[0].t, 3)} s, ${fmt(missed[0].p, 3)} mm)`,
      };
    }
    return { ...r, kind: 'no-trip' };
  }
  if (end !== LIMIT_STOP) return { ...r, kind: 'fail', why: `the test ended with "${end}", not "${LIMIT_STOP}"` };
  if (!r.csv) return { ...r, kind: 'fail', why: `the limit stopped the test but its CSV could not be read (${r.dl.error})` };
  if (!r.csv.first) {
    return {
      ...r,
      kind: 'fail',
      why: `"${LIMIT_STOP}" but no CSV reading is over Max force ${L} mN (peak |F| ${r.csv.peak} mN over ${r.csv.n} rows)`,
    };
  }
  if (r.csv.first.t - r.csv.t0 < EARLY_S || r.csv.movedAtFirst < EARLY_MM) return { ...r, kind: 'early-trip' };
  return { ...r, kind: 'moving-trip' };
}

function describeAttempt(a) {
  const c = a.csv;
  const w = a.watch;
  return (
    `#${a.k} Max force ${a.L} mN (machine holds ${a.held ? `${fmt(a.held.maxForce, 3)} N` : '?'}): run ${a.name ?? '-'} ` +
    `ended "${w?.end?.msg ?? '-'}" ${w?.end ? `${w.end.afterMs} ms into the watch` : ''}; ` +
    (c?.first
      ? `CSV: first |F| over the limit ${c.first.f} mN at ${fmt(c.first.t, 3)} s after ${fmt(c.movedAtFirst, 3)} mm ` +
        `(commanded ${fmt(c.speedBefore, 2)} mm/s), commanded stopped ${fmt(c.stopAfterMs, 0)} ms after it, recording ` +
        `closed ${fmt(c.tailMs, 0)} ms after it, ${c.overRows} row(s) over, peak ${c.peak} mN; `
      : c
        ? `CSV: no reading over the limit (${c.n} rows, ${fmt(c.fStats.mean, 1)}±${fmt(c.fStats.sd, 1)} mN, peak ${c.peak} mN); `
        : `CSV: ${a.dl?.error ?? '-'}; `) +
    `rest ${w?.rest ? `${fmt(w.rest.sample, 4)} mm` : '-'}; toasts ${JSON.stringify(w?.toasts ?? [])}; kind ${a.kind}` +
    `${a.why ? ` (${a.why})` : ''}`
  );
}

/** Judge a run the limit stopped while moving. Returns the evidence; throws with every miss. */
function judgeTrip(a, noise) {
  const c = a.csv;
  const w = a.watch;
  const just = Math.max(10, Math.round(2 * noise.sd));
  // Commanded travel past the crossing: one CONTROL tick at speed, the ramp
  // down at the profile's Accel Max (200 mm/s^2: v^2/2a = 2.5 um), slack.
  const allowCmd = SPEED * 0.01 + (SPEED * SPEED) / (2 * 200) + 0.02;
  const cmdOverrun = c.stop ? c.stop.s - c.first.s : NaN;
  const lastRow = a.dl.csv.rows[a.dl.csv.rows.length - 1];
  const misses = [];
  const need = (ok, what) => {
    if (!ok) misses.push(what);
  };
  need(w.end.msg === LIMIT_STOP, `ended "${w.end.msg}"`);
  need(w.toasts.includes(LIMIT_STOP), `no "${LIMIT_STOP}" toast was shown (toasts ${JSON.stringify(w.toasts)})`);
  need(a.held && Math.round(a.held.maxForce * 1000) === a.L, `the machine holds Max force ${a.held?.maxForce} N, not ${a.L} mN`);
  need(Math.abs(c.first.f) > a.L, `the first reading over is ${c.first.f} mN (not over ${a.L})`);
  need(Math.abs(c.first.f) <= a.L + just, `the reading that stopped it, ${c.first.f} mN, is not just above ${a.L} mN (+${just})`);
  need(c.peak <= a.L + just, `the CSV peak |F| ${c.peak} mN is not just above the limit ${a.L} mN (+${just})`);
  need(
    Number.isFinite(c.speedBefore) && c.speedBefore >= 0.8 * SPEED,
    `the commanded position moved ${fmt(c.speedBefore, 2)} mm/s in the 100 ms before the crossing, not the program's ${SPEED}`,
  );
  need(
    Number.isFinite(c.stopAfterMs) && c.stopAfterMs >= -3 && c.stopAfterMs <= 20,
    `the commanded position stopped ${fmt(c.stopAfterMs, 1)} ms after the first reading over the limit (want 0-20 ms): ` +
      'a reading over it did not stop the test',
  );
  need(Number.isFinite(cmdOverrun) && cmdOverrun <= allowCmd, `the commanded position ran ${fmt(cmdOverrun, 4)} mm past the crossing (allowed ${fmt(allowCmd, 3)})`);
  need(c.tailMs >= 80 && c.tailMs <= 300, `the recording closed ${fmt(c.tailMs, 0)} ms after the crossing (the 100 ms tail; want 80-300)`);
  need(w.rest !== null, 'the axis never came to rest after the stop');
  need(w.held && Math.abs(w.held.driftMm) < 0.005, `the axis did not stay stopped (moved ${fmt(w.held?.driftMm, 4)} mm in 1 s)`);
  need(
    w.rest && c.stop && w.rest.sample <= c.stop.s + 0.05,
    `the axis came to rest at ${fmt(w.rest?.sample, 4)} mm, past where the motion stopped (${fmt(c.stop?.s, 4)} mm)`,
  );
  need(w.rest && w.rest.sample < PROGRAM_MM - 1, `the axis rested at ${fmt(w.rest?.sample, 3)} mm: the program ran to its end`);
  need(
    w.rest && Math.abs(lastRow.p - w.rest.sample) <= 0.1,
    `the CSV ends at ${fmt(lastRow.p, 4)} mm, not where the axis rested (${fmt(w.rest?.sample, 4)} mm): not this run's file`,
  );
  const seen = w.reasons.map((x) => RESTRICTIONS[x] ?? x);
  const evidence =
    `Zero force, noise after it ${fmt(noise.mean, 1)}±${fmt(noise.sd, 1)} mN (${noise.from}); Max force ${fmt(a.L / 1000, 3)} N ` +
    `(${a.L} mN, the machine holds ${fmt(a.held?.maxForce, 3)} N), picked for a first crossing ~${fmt(a.meanS, 1)} s in; ` +
    `+${PROGRAM_MM} mm @ ${SPEED} mm/s test ${a.name}: |Sample Force| first over the limit at ${fmt(c.first.t, 3)} s ` +
    `(${c.first.f} mN, limit +${Math.abs(c.first.f) - a.L}) after ${fmt(c.movedAtFirst, 3)} mm with the commanded position ` +
    `moving ${fmt(c.speedBefore, 2)} mm/s (${c.rowsBefore} readings at or under it before` +
    `${c.equalBefore ? `, ${c.equalBefore} of them at exactly ${a.L} mN, which did not stop it: the test is strict` : ''}); ` +
    `the commanded position stopped ${fmt(c.stopAfterMs, 0)} ms later (${fmt(cmdOverrun * 1000, 1)} um ` +
    `on), "${w.end.msg}" (toast shown), the recording closed ${fmt(c.tailMs, 0)} ms after the crossing with ${c.overRows} ` +
    `reading(s) over the limit and a peak |F| of ${c.peak} mN; the axis rested at ${fmt(w.rest?.sample, 3)} mm of ${PROGRAM_MM} ` +
    `and held within ${fmt(Math.abs(w.held?.driftMm ?? NaN) * 1000, 1)} um for 1 s; CSV via ${a.dl.how}. Restrictions seen by ` +
    `the 1 Hz state poll: ${seen.join(', ') || 'none'} (SAMPLE_TENSION lives about one 1 ms tick, app_control.c:198-213). ` +
    `No spring on the bench: the load cell's own noise is the force that crossed the limit`;
  if (misses.length) throw new Error(`${misses.join('; ')} — ${evidence}`);
  return evidence;
}

// ── HIL-CAL-04 ──

const CAP = 'Load Cell Capacity (N)';
const SENS = 'Load Cell Sensitivity (mV/V)';
const ZERO = 'Load Cell Zero Balance (mV/V)';

/** How close a mean reading (mN) must be to the formula: 3 mN, plus 0.5% of the expected value. */
const tolMn = (expectMn) => 3 + 0.005 * Math.abs(expectMn);

/** Machine force (mN) as the formula computes it from the bridge signal and the constants (dev_forceGauge.c:226-236). */
const formulaMn = (signalNvv, p) => {
  const sens = Math.round(p[SENS] * 1e6);
  if (sens === 0) return 0;
  return Math.trunc(((signalNvv - Math.round(p[ZERO] * 1e6)) * Math.round(p[CAP] * 1000)) / sens);
};

const fmtStats = (s) => `${fmt(s.mean / 1000, 4)} N (sd ${fmt(s.sd, 1)} mN, ${s.n} samples)`;

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  return [
    {
      // HIL-LIMIT-02: a slow tension test, Zero force, a Max force the load
      // cell's noise crosses a few seconds in.
      id: 'HIL-FORCE',
      name: 'Sample Max force stops a running +20 mm @ 1 mm/s tension test: toast, carriage stops, CSV peak just above the limit',
      async run() {
        const scenario = 'HIL-FORCE';
        const v = verdictBook(H, scenario, ['HIL-LIMIT-02']);
        await onMachine(v, async (page) => {
          await seed(page, { motions: [{ name: MOTION, moves: [linTo(PROGRAM_MM, SPEED)] }] });
          // Machine 0 and Zero length (motion enabled), then Zero force.
          await H.zeroLength(page);
          const tare = await zeroForceUI(page);
          await waitPageTime(page, 300);
          const pre = stats((await liveWindow(page, 3000)).map((r) => r.sf * 1000));
          let noise = { mean: pre.mean, sd: pre.sd, from: `live, ${pre.n} samples over 3 s` };
          console.log(
            `    Zero force at machine force ${fmt(tare.machineForce, 4)} N; sample force after it ${fmt(pre.mean, 2)}±${fmt(pre.sd, 2)} mN ` +
              `(${pre.n} live samples, ${fmt(pre.min, 0)}..${fmt(pre.max, 0)})`,
          );
          if (!(pre.n >= 100 && pre.sd > 1 && pre.sd < 30)) {
            throw new Error(`the force noise after Zero force is not what the limit can be picked from: ${JSON.stringify(pre)}`);
          }
          const attempts = [];
          let bump = 0;
          for (let k = 1; k <= ATTEMPTS; k += 1) {
            const pick = chooseLimit(noise.mean, noise.sd, TARGET_S, RATE_HZ);
            const L = pick.L + bump;
            if (k > 1) await H.zeroLength(page); // back to machine 0; the force tare stays
            const sample = `FC-L${L}-${k}`;
            await seed(page, { samples: [sampleProfile(sample, { maxForce: L / 1000, maxDisplacement: 50 })] });
            const a = await attempt(H, page, { L, sample, k });
            a.meanS = bump ? NaN : pick.meanS;
            a.noise = noise;
            attempts.push(a);
            console.log(`    ${describeAttempt(a)}`);
            if (a.kind === 'moving-trip' || a.kind === 'fail') break;
            if (a.kind === 'early-trip') bump += 2;
            if (a.kind === 'no-trip' && a.csv?.fStats?.n > 1000) {
              noise = { mean: a.csv.fStats.mean, sd: a.csv.fStats.sd, from: `run ${a.name}'s CSV, ${a.csv.fStats.n} readings` };
            }
          }
          const last = attempts[attempts.length - 1];
          const tried = attempts.map(describeAttempt).join(' | ');
          if (last.kind === 'moving-trip') {
            try {
              const evidence = judgeTrip(last, last.noise);
              v.pass('HIL-LIMIT-02', `${evidence}${attempts.length > 1 ? `. Earlier attempts: ${tried}` : ''}`);
            } catch (err) {
              v.fail('HIL-LIMIT-02', `${err.message}${attempts.length > 1 ? `. Attempts: ${tried}` : ''}`);
            }
          } else if (last.kind === 'fail') {
            v.fail('HIL-LIMIT-02', `${last.why}. Attempts: ${tried}`);
          } else {
            v.fail(
              'HIL-LIMIT-02',
              `inconclusive after ${attempts.length} runs: the noise never crossed the limit in a moving test (harness: ` +
                `the limit pick). Attempts: ${tried}`,
            );
          }
        });
      },
    },
    {
      // HIL-CAL-04: capacity x2, sensitivity sign, zero balance, sensitivity
      // 0, each written, looked at before the reboot, then rebooted into;
      // the bench profile restored in the end.
      id: 'HIL-FORCE-CAL',
      name: 'Force reading follows capacity, sensitivity and zero balance after a reboot (not before); sensitivity 0 reads 0 N',
      async run() {
        const scenario = 'HIL-FORCE-CAL';
        const v = verdictBook(H, scenario, ['HIL-CAL-04']);
        const bench = H.machine()?.config;
        if (!bench) throw new Error('the runner has no bench profile (HIL preflight)');
        await onMachine(
          v,
          async (page) => {
            const misses = [];
            const held = [];
            const need = (ok, what) => {
              if (!ok) misses.push(what);
            };
            const C0 = Number(bench[CAP]);
            const S0 = Number(bench[SENS]);
            const Z0 = Number(bench[ZERO]);
            if (!(C0 > 0 && S0 !== 0)) throw new Error(`the bench profile has no usable load cell constants (${C0} N, ${S0} mV/V)`);

            // A fresh boot, so the gauge runs on the constants on the card;
            // the bench profile put there first if a scenario left another.
            const boot = await H.reboot(page);
            const loaded = await readFromDevice(page);
            if (profileDiff(bench, loaded).length) {
              console.log(`    the machine booted ${profileDiff(bench, loaded).join(', ')} off the bench profile: writing it back`);
              const w = await writeAndReboot(H, page, bench);
              if (w.off.length) throw new Error(`the bench profile did not load: ${w.off.join(', ')}`);
            }
            // Its reading gives the bridge signal.
            await gotoControl(page);
            await waitPageTime(page, 500);
            const base = stats((await liveWindow(page, 2500)).map((r) => r.mf * 1000));
            if (!(base.n >= 100)) throw new Error(`too few live samples at rest (${base.n})`);
            const signal = (base.mean * (S0 * 1e6)) / (C0 * 1000) + Z0 * 1e6; // nV/V
            held.push(
              `rebooted (${boot.used}) onto the bench constants (capacity ${C0} N, sensitivity ${S0} mV/V, zero balance ` +
                `${Z0} mV/V): ${fmtStats(base)}, a bridge signal of ${fmt(signal / 1000, 2)} uV/V`,
            );

            let liveMn = base.mean;
            const step = async (label, profile) => {
              const w = await writeConfigUI(page, profile);
              need(w.changed.length > 0, `${label}: the machine already held it, nothing was written`);
              // The firmware's 'saved to SD card' (the Reboot needed prompt, BUG-12's wait), then 'Do it later'.
              const notice = w.ackAt ? await awaitRebootNotice(page, w.sentAt, 6000) : null;
              await H.dismissRebootPrompt(page);
              // Written, not rebooted: the gauge still runs on the old constants.
              await gotoControl(page);
              await waitPageTime(page, 300);
              const before = stats((await liveWindow(page, 2000)).map((r) => r.mf * 1000));
              const rb = await H.reboot(page, { via: 'prompt', j1Fallback: false });
              const back = await readFromDevice(page);
              const off = profileDiff(profile, back);
              await gotoControl(page);
              await waitPageTime(page, 300);
              const rows = await liveWindow(page, 2500);
              const after = stats(rows.map((r) => r.mf * 1000));
              const badges = await liveBadges(page);
              const expectMn = formulaMn(signal, profile);
              const wasMn = liveMn;
              need(off.length === 0, `${label}: the reboot did not take the profile (${off.map((k) => `${k}=${back?.[k]}`).join(', ')})`);
              need(
                Math.abs(before.mean - wasMn) <= tolMn(wasMn),
                `${label}: written but not yet rebooted, the reading moved to ${fmtStats(before)} from ${fmt(wasMn / 1000, 4)} N ` +
                  '(the constants are read at boot, dev_forceGauge.c init)',
              );
              need(
                Math.abs(after.mean - expectMn) <= tolMn(expectMn),
                `${label}: after the reboot it reads ${fmtStats(after)}, the formula gives ${fmt(expectMn / 1000, 4)} N ` +
                  `(±${fmt(tolMn(expectMn), 1)} mN)`,
              );
              need(badges.fault === 'Fault: NONE', `${label}: ${badges.fault || 'no fault badge'} after the reboot`);
              liveMn = after.mean;
              return { label, before, after, expectMn, rows, badges, notice: Boolean(notice), reboot: rb.used };
            };

            // A: capacity x2 → the reading doubles; unchanged until the reboot.
            const a = await step(`capacity ${C0 * 2} N`, { ...bench, [CAP]: C0 * 2 });
            held.push(
              `capacity ${C0 * 2} N: ${fmtStats(a.before)} after Write (unchanged), ${fmtStats(a.after)} after the reboot ` +
                `(${a.reboot}; formula ${fmt(a.expectMn / 1000, 4)} N)`,
            );
            // B: sensitivity sign flipped → the reading flips (the sign encodes polarity).
            const b = await step(`sensitivity ${-S0} mV/V`, { ...bench, [SENS]: -S0 });
            held.push(
              `sensitivity ${-S0} mV/V: ${fmtStats(b.before)} before the reboot, ${fmtStats(b.after)} after (formula ` +
                `${fmt(b.expectMn / 1000, 4)} N)`,
            );
            // C: zero balance half-way to the bridge signal → the reading halves.
            const zbNvv = Math.round(Z0 * 1e6 + (signal - Z0 * 1e6) / 2);
            const c = await step(`zero balance ${zbNvv / 1e6} mV/V`, { ...bench, [ZERO]: zbNvv / 1e6 });
            held.push(
              `zero balance ${zbNvv / 1e6} mV/V: ${fmtStats(c.before)} before the reboot, ${fmtStats(c.after)} after ` +
                `(formula ${fmt(c.expectMn / 1000, 4)} N)`,
            );
            // D: sensitivity 0 → a constant 0 N, and the firmware keeps answering.
            const d = await step('sensitivity 0', { ...bench, [SENS]: 0 });
            const nonZero = d.rows.filter((r) => r.mf !== 0 || r.sf !== 0).length;
            need(nonZero === 0, `sensitivity 0: ${nonZero} of ${d.rows.length} live samples are not 0 N (${fmt(d.after.min, 0)}..${fmt(d.after.max, 0)} mN)`);
            // The stream runs at about 45-62 Hz here (perf/stream): a stall is a gap, not a count.
            const gapS = d.rows.slice(1).reduce((m, r, j) => Math.max(m, r.t - d.rows[j].t), 0);
            need(d.rows.length >= 60 && gapS <= 0.5, `sensitivity 0: ${d.rows.length} live samples in 2.5 s, longest gap ${fmt(gapS, 2)} s (the stream stalled)`);
            need(/Responding/.test(d.badges.responding) && !/Not/.test(d.badges.responding), `sensitivity 0: "${d.badges.responding}"`);
            held.push(
              `sensitivity 0: every one of ${d.rows.length} live samples over 2.5 s (longest gap ${fmt(gapS * 1000, 0)} ms) reads 0 N (machine and sample), ` +
                `"${d.badges.fault}", "${d.badges.responding}"`,
            );
            const notices = [a, b, c, d].filter((x) => x.notice).length;
            held.push(`each change written through Settings, the reading checked with the Reboot needed prompt answered 'Do it later' ` +
              `(the firmware's 'saved to SD card' seen ${notices} of 4 times), then 'Reboot now' (boot marker gone each time)`);

            const verified = held.join('; ');
            if (misses.length) {
              v.fail('HIL-CAL-04', `${misses.join('; ')} — ${verified}`);
              return;
            }
            v.blocked(
              'HIL-CAL-04',
              'a person hangs known masses of 0, m and 2m on the load cell (no weight can be applied on this bench), and ' +
                'drives the bridge past the ADC range (a bridge simulator, or a shunt resistor across one arm, for more than ' +
                '±7.8125 mV/V at gain 128) — expected: readings of 0, m*9.81 and 2m*9.81 N within tolerance with tension ' +
                'positive, and a reading pinned at (±7.8125 mV/V - zero balance) x capacity / sensitivity rather than one ' +
                `that wraps. Everything else held: ${verified}`,
            );
          },
          {
            // Put the bench profile back and boot into it ('Reboot now' with
            // the fingerprint; throws when a field did not survive).
            after: async (page) => {
              await H.dismissRebootPrompt(page).catch(() => 0);
              const w = await writeAndReboot(H, page, bench);
              await gotoControl(page);
              const now = stats((await liveWindow(page, 1500)).map((r) => r.mf * 1000));
              console.log(
                `    restored the bench profile${w.off.length ? ` EXCEPT ${w.off.join(', ')}` : ''}` +
                  `${w.reboot ? ` (rebooted: ${w.reboot.used})` : ' (it was already loaded)'}: reads ${fmtStats(now)}`,
              );
              if (w.off.length) throw new Error(`the bench profile did not go back: ${w.off.join(', ')}`);
            },
          },
        );
      },
    },
  ];
}
