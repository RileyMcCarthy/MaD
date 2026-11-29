/* global window, console */
/**
 * HIL-SAMPLE-LIMITS: the sample profile's limits on the real machine
 * (e2e/hil/behaviours.json: HIL-LIMIT-10, -11, -12, -13, -16, HIL-TEST-11).
 *
 * The path a limit takes, read from the source (main 2295820):
 *
 *   - The Sample profiles editor keeps whatever is typed, negatives included
 *     (ui/screens/Profiles.tsx, NumberField without `min`).
 *   - On Control, the New test runner checks the selected profiles against
 *     the machine and the sample before it runs (domain/testLimits.ts): a test
 *     faster than the sample's Max velocity, or past its Max displacement, is
 *     listed in the limit-warnings box, and Run test asks 'Run past the
 *     limits?' before anything is sent (TestRunner.tsx).
 *   - Run sends the selected profile to the machine just before the G-code
 *     (ui/components/startTestOnDevice.ts). The worker clamps negatives to 0
 *     and ROUNDS maxVelocity / maxDisplacement to whole millimetres
 *     (device/DeviceSession.worker.ts:688-698, writeSampleProfile): the wire
 *     carries whole mm (Protocol/MaDProtocol.yaml, SampleProfile), Max force
 *     goes in mN.
 *   - app_monitor compares |sample force| (mN) and |sample position| (nm,
 *     machine minus the gauge length taken at Zero length) against it on
 *     every tick once a profile is loaded; velocityExceeded is hard-coded
 *     false (Firmware/MaDCore/src/APP/app_monitor.c, setOutput).
 *   - app_testManagement ends a RUNNING test on either flag with "Test
 *     stopped: sample limit exceeded"; app_control mirrors the flags into a
 *     restriction only while a test runs (app_control.c, processRestrictions),
 *     so a manual jog is never limited.
 *
 * The bench: a free-spinning motor (1 mm = 1 rev, encoder 2400/mm), a load
 * cell reading about -1.18 N at rest, so every Max force here (4 N, under the
 * bench's 5 N Tensile Force Max so the runner does not ask about that) is well
 * above it unless it is the point of the check. The control port has no reset
 * line: a connect finds the machine as the last scenario left it, so every
 * run starts from H.zeroLength at Machine 5 mm (gauge zeroed there; until
 * the first Home the travel starts at the power-up point, and a return to
 * exactly 0 can land a count below it and be refused) and the moves are
 * absolute positions in that sample frame (main's profile format).
 *
 * How a run is watched. The end of a run is the firmware's own notification
 * ("Test stopped: ..." / "Test Complete!") in the store, and where the
 * machine came to rest is read from the live stream at full precision
 * (__madLive). The moves are monotonic, so where it rests is how far it went;
 * the downloaded CSV is the second witness, used only when its last row
 * agrees with that rest position (a run too short to open its data file
 * leaves the card's previous file of the same name in place).
 */
import {
  COMPLETE,
  LIMIT_STOP,
  esc,
  fmt,
  keepArtifact,
  verdictBook,
  linTo,
  dwell,
  sampleProfile,
  seed,
  latest,
  readOnMachine,
  fmtProfile,
  maxNotificationId,
  notificationsSince,
  awaitZeroed,
  remount,
  gotoControl,
  selectProfiles,
  startRun,
  watchRun,
  stopTimeline,
  awaitMachineIdle,
  downloadRun,
  liveBadges,
  onMachine,
} from './limits-lib.mjs';
import { press, enableMotion, waitPageTime, awaitResponding, DEVICE_WAIT_MS } from '../fixtures.mjs';

/** Below a limit by less than this counts as having reached it (encoder count 0.42 um, settle). */
const REACH_TOL_MM = 0.02;

/**
 * How far past a limit the machine may travel while it stops from `v` mm/s:
 * the decel ramp at the profile's Accel Max (dev_servo_stop ramps the
 * velocity to zero), 50 ms of detection at speed (the MONITOR cog checks at
 * 1 kHz, testManagement acts on the CONTROL cog's next pass) and 0.05 mm for
 * the servo's park. At 2 mm/s that is 0.16 mm.
 */
function stopAllowanceMm(H, v) {
  const a = H.machineLimits()?.maxAccelMmS2 || 200;
  return (v * v) / (2 * a) + v * 0.05 + 0.05;
}

/**
 * Make a sample profile the way a user does: Sample profiles, each field
 * typed with key presses, Save. Returns what the editor said and whether
 * the profile is in the saved list.
 */
async function typeSampleProfile(page, name, fields) {
  await remount(page, 'profiles');
  const editor = page.locator('.panel').filter({ has: page.getByRole('heading', { name: 'Editor' }) });
  await editor.waitFor({ timeout: DEVICE_WAIT_MS });
  const type = async (label, text) => {
    const input = editor.locator('label.field', { hasText: label }).locator('input');
    await input.click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type(text);
  };
  for (const [label, value] of fields) await type(label, String(value));
  await type('Sample name', name);
  await press(page.getByTestId('save-sample-profile'));
  // Profiles.tsx: 'Saved "<name>" at <time>.' (p.save-ok), or why not (p.run-error / p.muted).
  const said = editor.locator('p.save-ok, p.run-error, p.muted');
  await said.first().waitFor({ timeout: DEVICE_WAIT_MS });
  const message = ((await said.first().textContent()) ?? '').trim();
  const row = page
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: 'Saved sample profiles' }) })
    .locator('tbody tr')
    .filter({ has: page.locator('td', { hasText: new RegExp(`^${esc(name)}$`) }) });
  await row.first().waitFor({ timeout: 5000 }).catch(() => {});
  const listed = (await row.count()) > 0;
  return { message, listed, row: listed ? ((await row.first().innerText()) ?? '').replace(/\s+/g, ' ').trim() : '' };
}

/**
 * The CSV, when it is this run's: its last row (100 ms after the stop, at
 * rest) matches where the live stream saw the axis come to rest.
 */
async function csvOfRun(page, scenario, name, label, watch) {
  const dl = await downloadRun(page, name, `${scenario}-${label}.csv`);
  if (!dl.ok) return { ok: false, why: `no CSV: ${dl.error}` };
  const rows = dl.csv.rows;
  if (!rows.length) return { ok: false, why: 'the CSV has no rows' };
  const csv = {
    rows,
    max: Math.max(...rows.map((r) => r.p)),
    first: rows[0].p,
    last: rows[rows.length - 1].p,
    spanS: rows[rows.length - 1].t - rows[0].t,
  };
  const restS = watch?.rest?.sample;
  if (!Number.isFinite(restS) || Math.abs(csv.last - restS) > 0.02) {
    return {
      ok: false,
      csv,
      why: `the CSV ends at ${fmt(csv.last, 4)} mm, not where the axis rested (${fmt(restS, 4)} mm): not this run's file`,
    };
  }
  return { ok: true, csv };
}

/** How far a run went (sample frame): the furthest any witness saw. */
function reachedMm(watch, csv) {
  const xs = [watch?.rest?.sample, watch?.peakS];
  if (csv?.ok) xs.push(csv.csv.max);
  return Math.max(...xs.filter(Number.isFinite));
}

/** Least-squares slope (mm/s) of position over time for rows with lo <= pos <= hi. */
function fitSlope(rows, lo, hi) {
  const pts = rows.filter((r) => r.p >= lo && r.p <= hi);
  if (pts.length < 10) return null;
  const n = pts.length;
  const mt = pts.reduce((a, r) => a + r.t, 0) / n;
  const mp = pts.reduce((a, r) => a + r.p, 0) / n;
  let num = 0;
  let den = 0;
  for (const r of pts) {
    num += (r.t - mt) * (r.p - mp);
    den += (r.t - mt) ** 2;
  }
  return den > 0 ? { slope: num / den, n, spanS: pts[n - 1].t - pts[0].t } : null;
}

/** A relative jog from Control, waited on until the axis has settled on the move's end (Machine Target). */
async function jog(H, page, mm, speed) {
  await gotoControl(page);
  await page.getByText('Test: idle').waitFor({ timeout: DEVICE_WAIT_MS });
  await enableMotion(page);
  await page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input').fill(String(speed));
  await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').fill(Math.abs(mm).toFixed(3));
  const setWas = await H.readoutNum(page, 'Machine Target');
  await press(page.getByRole('button', { name: mm > 0 ? '+ Jog up' : '− Jog down' }));
  await H.settleMotion(page, { setpointWas: Number.isFinite(setWas) ? setWas : null, tolMm: 0.01 });
}

/**
 * Zero the gauge at Machine 5 mm, run the selected profiles (answering the
 * pre-run limit dialog with Run anyway when it asks), and gather every
 * witness of where the run stopped. Errors are caught so one bad run does not
 * hide the others; the result says what failed.
 */
async function runOnce(H, page, { scenario, label, sample, motion, timeoutMs, zero = true, csv = true }) {
  const r = { label };
  try {
    if (zero) {
      await H.zeroLength(page, { at: 5 });
      r.zero = await awaitZeroed(page);
    }
    await selectProfiles(page, sample, motion);
    r.beforeRun = await readOnMachine(page);
    const run = await startRun(page, H);
    r.warnings = run.warnings;
    r.dialog = run.dialog;
    if (run.error) {
      r.refused = run.error;
      return r;
    }
    r.name = run.name;
    r.onMachine = await readOnMachine(page);
    r.watch = await watchRun(page, run.baseId, timeoutMs);
    r.timeline = await stopTimeline(H, page, run.name);
    if (!r.watch.end) throw new Error(`no end-of-test notification within ${timeoutMs} ms (saw ${JSON.stringify(r.watch.notes)})`);
    await awaitMachineIdle(page);
    await waitPageTime(page, 500);
    if (csv) r.csv = await csvOfRun(page, scenario, run.name, label, r.watch);
  } catch (err) {
    r.error = err.message;
  }
  console.log(
    `    [${label}] run ${r.name ?? '-'}: pre-run check ${JSON.stringify((r.warnings ?? []).map((w) => w.issue))}, ` +
      `dialog ${r.dialog ? 'asked' : 'no'}; machine took ${fmtProfile(r.onMachine)}; ` +
      `end "${r.watch?.end?.msg ?? '-'}" ${r.timeline?.ms ?? '-'} ms after start; ` +
      `rest sample ${fmt(r.watch?.rest?.sample, 4)} mm, machine ${fmt(r.watch?.rest?.machine, 4)} mm, ` +
      `live peak ${fmt(r.watch?.peakS, 4)} mm (app saw testRunning: ${r.watch?.sawRunning ?? '-'}); ` +
      `CSV ${r.csv ? (r.csv.ok ? `max ${fmt(r.csv.csv.max, 4)} mm over ${r.csv.csv.rows.length} rows` : r.csv.why) : '-'}` +
      `${r.refused ? `; refused: ${r.refused}` : ''}${r.error ? `; ERROR ${r.error}` : ''}`,
  );
  return r;
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  return [
    {
      // HIL-LIMIT-10. Three runs to sample +10 mm at 2 mm/s from a zeroed
      // gauge, each with one fractional Max displacement. The worker rounds
      // the limit to whole mm before it reaches the machine (BUG-16), so the
      // code predicts 2.6 and 2.5 stop at about 3 mm and 0.4 stops at once.
      id: 'HIL-SAMPLE-LIMITS',
      name: 'Fractional Max displacement (2.6, 2.5, 0.4 mm) stops a +10 mm @ 2 mm/s test at that limit',
      async run() {
        const scenario = 'HIL-SAMPLE-LIMITS';
        const v = verdictBook(H, scenario, ['HIL-LIMIT-10']);
        const SPEED = 2;
        const LIMITS = [2.6, 2.5, 0.4];
        const tag = (L) => `L${String(L).replace('.', 'p')}`;
        await onMachine(v, async (page) => {
          await seed(page, {
            samples: LIMITS.map((L) => sampleProfile(`SL-${tag(L)}`, { maxDisplacement: L })),
            motions: [{ name: 'SL-10mm-2', moves: [linTo(10, SPEED)] }],
          });
          const results = [];
          for (const L of LIMITS) {
            results.push({
              L,
              ...(await runOnce(H, page, {
                scenario,
                label: tag(L),
                sample: `SL-${tag(L)}`,
                motion: 'SL-10mm-2',
                timeoutMs: 30_000,
              })),
            });
          }
          const allow = stopAllowanceMm(H, SPEED);
          await v.check('HIL-LIMIT-10', async () => {
            const said = [];
            const bad = [];
            for (const r of results) {
              if (r.error || r.refused) {
                bad.push(`${r.L} mm: ${r.error ?? `the app refused the run: ${r.refused}`}`);
                continue;
              }
              const reached = reachedMm(r.watch, r.csv);
              const byLimit = r.watch.end.msg === LIMIT_STOP;
              const line =
                `${r.L} mm (pre-run check: ${r.warnings.map((w) => `${w.source}: ${w.text}`).join(' ') || 'nothing'}) → machine took ` +
                `${r.onMachine.maxDisplacement} mm, stopped at ${fmt(reached)} mm ("${r.watch.end.msg}", ` +
                `${r.timeline?.ms ?? '?'} ms after start; CSV ${r.csv?.ok ? 'agrees' : r.csv?.why})`;
              said.push(line);
              if (!byLimit || reached > r.L + allow || reached < r.L - REACH_TOL_MM) {
                bad.push(
                  `${r.L} mm: expected a limit stop between ${fmt(r.L - REACH_TOL_MM, 2)} and ` +
                    `${fmt(r.L + allow, 2)} mm (limit + ${fmt(allow, 2)} mm stopping distance at ${SPEED} mm/s); ` +
                    `observed ${line}`,
                );
              }
            }
            if (bad.length) {
              throw new Error(
                `${bad.join(' | ')}. BUG-16: the worker rounds Max displacement to whole mm before the wire ` +
                  '(DeviceSession.worker.ts:692 Math.round; SampleProfile.maxDisplacement is uint32 mm, MaDProtocol.yaml)',
              );
            }
            return said.join('; ');
          });
        });
      },
    },
    {
      // HIL-LIMIT-11 (a Max force of -5 N and a Max displacement of 0 typed
      // into the editor, each run on a 5 mm test) and HIL-LIMIT-12 (sample
      // Max velocity 1 mm/s against a 10 mm move at 5 mm/s: the pre-run
      // warning, then what the machine does after Run anyway).
      id: 'HIL-SAMPLE-LIMITS-2',
      name: 'Zero / negative sample limits never run unbounded; the sample Max velocity is warned about, then caps or stops a faster test',
      async run() {
        const scenario = 'HIL-SAMPLE-LIMITS-2';
        const v = verdictBook(H, scenario, ['HIL-LIMIT-11', 'HIL-LIMIT-12']);
        await onMachine(v, async (page) => {
          await seed(page, {
            samples: [sampleProfile('SL-v1', { maxVelocity: 1, maxDisplacement: 50 })],
            motions: [
              // To sample 5 mm at 2 mm/s: 2.5 s if nothing stops it.
              { name: 'SL-5mm-2', moves: [linTo(5, 2)] },
              // To sample 10 mm at 5 mm/s, then a 1 s dwell so the program lasts 3 s.
              { name: 'SL-10mm-5', moves: [linTo(10, 5), dwell(1000)] },
            ],
          });

          // ── HIL-LIMIT-11 ──
          const cases = [
            {
              what: 'Max force -5 N',
              name: 'SL-fneg',
              fields: [
                ['Max force (N)', '-5'],
                ['Max velocity (mm/s)', '30'],
                ['Max displacement (mm)', '50'],
                ['Sample width (mm)', '4'],
                ['Sample thickness (mm)', '1'],
              ],
            },
            {
              what: 'Max displacement 0 mm',
              name: 'SL-dzero',
              fields: [
                ['Max force (N)', '4'],
                ['Max velocity (mm/s)', '30'],
                ['Max displacement (mm)', '0'],
                ['Sample width (mm)', '4'],
                ['Sample thickness (mm)', '1'],
              ],
            },
          ];
          const outcomes = [];
          for (const c of cases) {
            const o = { ...c };
            try {
              o.editor = await typeSampleProfile(page, c.name, c.fields);
              if (o.editor.listed) {
                Object.assign(
                  o,
                  await runOnce(H, page, {
                    scenario,
                    label: c.name,
                    sample: c.name,
                    motion: 'SL-5mm-2',
                    timeoutMs: 20_000,
                    csv: false,
                  }),
                );
              }
            } catch (err) {
              o.error = err.message;
            }
            console.log(`    [${c.name}] editor said "${o.editor?.message}", listed: ${o.editor?.listed} (${o.editor?.row})`);
            outcomes.push(o);
          }
          await v.check('HIL-LIMIT-11', async () => {
            const said = [];
            const bad = [];
            for (const o of outcomes) {
              if (o.error) {
                bad.push(`${o.what}: ${o.error}`);
                continue;
              }
              if (!o.editor.listed) {
                said.push(`${o.what}: refused by the editor ("${o.editor.message}")`);
                continue;
              }
              if (o.refused) {
                said.push(`${o.what}: saved ("${o.editor.message}") but the app refused the run: ${o.refused}`);
                continue;
              }
              const travel = reachedMm(o.watch, null);
              const line =
                `${o.what}: editor accepted it ("${o.editor.message}", listed as "${o.editor.row}"); ` +
                `pre-run check ${o.warnings.length ? o.warnings.map((w) => w.text).join(' ') : 'said nothing'}; ` +
                `machine took ${fmtProfile(o.onMachine)}; "${o.watch.end.msg}" ${o.timeline?.ms ?? '?'} ms after start, ` +
                `moved ${fmt(travel)} of 5 mm`;
              said.push(line);
              if (o.watch.end.msg !== LIMIT_STOP || !(o.timeline?.ms <= 1000) || travel > 0.5) {
                bad.push(
                  `${o.what}: expected the run refused, or stopped within 1 s with "${LIMIT_STOP}" ` +
                    `before it moved (< 0.5 of 5 mm); observed ${line}`,
                );
              }
            }
            if (bad.length) throw new Error(bad.join(' | '));
            return said.join('; ');
          });

          // ── HIL-LIMIT-12 ──
          // runOnce reads the pre-run check off the runner before it presses Run.
          const vel = await runOnce(H, page, {
            scenario,
            label: 'v1',
            sample: 'SL-v1',
            motion: 'SL-10mm-5',
            timeoutMs: 40_000,
          });
          const warnings = vel.warnings ?? null;
          await v.check('HIL-LIMIT-12', async () => {
            if (vel.error && !vel.watch?.end) throw new Error(vel.error);
            const WARN = 'Motion profile speed of 5 mm/s exceeds sample limit of 1 mm/s.';
            const warned = (warnings ?? []).find((w) => w.issue === 'sample-velocity');
            const warnText = `pre-run check ${JSON.stringify(warnings)}; Run asked ${vel.dialog ? JSON.stringify(vel.dialog) : 'nothing'}`;
            const bad = [];
            if (!warned || warned.source !== 'Sample' || warned.text !== WARN) {
              bad.push(`the runner did not warn "${WARN}" (Sample) before Run: ${warnText}`);
            }
            if (!vel.dialog || !vel.dialog.includes(WARN)) bad.push(`Run test did not ask 'Run past the limits?' with "${WARN}": ${warnText}`);
            if (vel.refused) {
              if (bad.length) throw new Error(bad.join('; '));
              return `refused after Run anyway: ${vel.refused}; ${warnText}`;
            }
            const travel = reachedMm(vel.watch, vel.csv);
            const stoppedEarly = vel.watch.end.msg !== COMPLETE && travel < 9.5;
            let fit = null;
            if (vel.csv?.ok) fit = fitSlope(vel.csv.csv.rows, 0.2 * Math.min(travel, 10), 0.8 * Math.min(travel, 10));
            // Without a CSV of this run, the average over the run is a lower
            // bound on its cruise speed: start to end, less the 1 s dwell.
            const avg = vel.timeline?.ms && vel.watch.end.msg === COMPLETE ? travel / (vel.timeline.ms / 1000 - 1) : null;
            const speed = fit ? fit.slope : avg;
            const line =
              `${warnText}; then Run anyway: sample Max velocity 1 mm/s (machine took ${fmtProfile(vel.onMachine)}); ` +
              `the move to 10 mm at 5 mm/s ran ${fmt(travel)} mm at ` +
              `${fit ? `${fmt(fit.slope)} mm/s (CSV fit, ${fit.n} rows over ${fmt(fit.spanS, 2)} s)` : `~${fmt(avg, 2)} mm/s (average)`}` +
              `, ended "${vel.watch.end.msg}" ${vel.timeline?.ms ?? '?'} ms after start; notifications ${JSON.stringify(vel.watch.notes)}`;
            if (!stoppedEarly && (speed === null || !Number.isFinite(speed))) bad.push(`no speed could be measured: ${line}`);
            else if (!stoppedEarly && speed > 1.1) {
              bad.push(
                `expected the move capped at 1 mm/s, refused or stopped after Run anyway; observed ${line}. BUG-10: ` +
                  'app_monitor.c setOutput hard-codes velocityExceeded = false and the app never caps F (testProfile.ts)',
              );
            }
            if (bad.length) throw new Error(bad.join('; '));
            return `${stoppedEarly ? 'stopped' : 'capped'}: ${line}`;
          });
        });
      },
    },
    {
      // HIL-TEST-11 (the selected limits are on the machine once Run has
      // started, in this session; a reconnect keeps them; a reboot clears
      // them), HIL-LIMIT-13 (a MANUAL jog past the last run's 2 mm limit is
      // not restricted) and HIL-LIMIT-16 (a 5 mm limit counts from the gauge
      // zeroed at machine 10 mm).
      id: 'HIL-SAMPLE-LIMITS-3',
      name: 'Run sends the selected limits (kept over a reconnect, cleared by a reboot); they act only during a test, measured from the zeroed gauge',
      async run() {
        const scenario = 'HIL-SAMPLE-LIMITS-3';
        const v = verdictBook(H, scenario, ['HIL-TEST-11', 'HIL-LIMIT-13', 'HIL-LIMIT-16']);
        // A Max force with three decimals, so a force that lost its mN on the
        // way would show; 3.456 N is above the bench's |-1.18 N| at rest and
        // under its 5 N Tensile Force Max.
        const FORCE = 3.456;
        await onMachine(v, async (page) => {
          await seed(page, {
            samples: [
              sampleProfile('SL-lim2', { maxForce: FORCE, maxVelocity: 30, maxDisplacement: 2 }),
              sampleProfile('SL-lim5', { maxForce: FORCE, maxVelocity: 30, maxDisplacement: 5 }),
            ],
            motions: [
              // To sample 5 mm at 1 mm/s (5 s); the 2 mm limit stops it at 2 s.
              { name: 'SL-5mm-1', moves: [linTo(5, 1)] },
              // To sample 20 mm at 2 mm/s (10 s); the 5 mm limit stops it at 2.5 s.
              { name: 'SL-20mm-2', moves: [linTo(20, 2)] },
            ],
          });

          // Run 1: Max displacement 2 mm from a gauge zeroed at machine 0.
          const r1 = await runOnce(H, page, {
            scenario,
            label: 'lim2',
            sample: 'SL-lim2',
            motion: 'SL-5mm-1',
            timeoutMs: 30_000,
          });
          const after1 = r1.error ? null : await readOnMachine(page).catch(() => null);

          // ── HIL-LIMIT-13 ──
          await v.check('HIL-LIMIT-13', async () => {
            if (r1.error || r1.refused) throw new Error(`the 2 mm run did not run: ${r1.error ?? r1.refused}`);
            if (r1.watch.end.msg !== LIMIT_STOP) {
              throw new Error(`the 2 mm run was to stop at its limit, but ended "${r1.watch.end.msg}"`);
            }
            if (!after1 || after1.maxDisplacement !== 2) {
              throw new Error(`after the run the machine holds ${fmtProfile(after1)}, not the run's 2 mm limit`);
            }
            await gotoControl(page);
            await page.getByText('Test: idle').waitFor({ timeout: DEVICE_WAIT_MS });
            await enableMotion(page);
            await H.awaitRest(page);
            const p0 = await latest(page);
            const baseId = await maxNotificationId(page);
            // Every machine state the app receives from here on.
            await page.evaluate(async () => {
              const { useStore } = await import('/src/store/useStore.ts');
              window.__slStates = [];
              window.__slUnsub = useStore.subscribe((s, prev) => {
                if (s.machineState && s.machineState !== prev.machineState) window.__slStates.push({ ...s.machineState });
              });
            });
            await jog(H, page, 5, 2.5);
            // At least one more 1 Hz state poll after the jog has landed.
            await waitPageTime(page, 1500);
            const states = await page.evaluate(() => {
              window.__slUnsub?.();
              return window.__slStates ?? [];
            });
            const p1 = await latest(page);
            const badges = await liveBadges(page);
            const notes = await notificationsSince(page, baseId);
            const moved = p1.machinePosition - p0.machinePosition;
            const restricted = states.filter((s) => s.restrictedReason !== 0);
            const said =
              `with the 2 mm profile still loaded, a +5 mm jog moved ${fmt(moved, 4)} mm to sample ` +
              `${fmt(p1.samplePosition)} mm; ${states.length} states seen, restrictions ` +
              `${JSON.stringify([...new Set(states.map((s) => s.restrictedReason))])}; "${badges.restriction}", "${badges.fault}", ` +
              `status ${badges.tone}; notifications ${JSON.stringify(notes.map((n) => n.msg))}`;
            const bad = [];
            if (Math.abs(moved - 5) > 0.02) bad.push(`the jog moved ${fmt(moved, 4)} mm, not 5`);
            if (p1.samplePosition <= 2) bad.push(`the sample only reached ${fmt(p1.samplePosition)} mm, inside the limit: proves nothing`);
            if (states.length === 0) bad.push('no machine state arrived during the jog');
            if (restricted.length) bad.push(`restricted during the jog: ${JSON.stringify(restricted[0])}`);
            if (badges.restriction !== 'Restriction: NONE') bad.push(`the badge reads "${badges.restriction}"`);
            if (badges.fault !== 'Fault: NONE') bad.push(`the badge reads "${badges.fault}"`);
            const limitNotes = notes.filter((n) => /limit|exceed|restrict|reject/i.test(n.msg));
            if (limitNotes.length) bad.push(`a limit toast: ${JSON.stringify(limitNotes)}`);
            if (bad.length) throw new Error(`${bad.join('; ')} — ${said}`);
            return said;
          });

          // ── HIL-LIMIT-16 ── Jog to machine 10, zero the gauge there, run to sample 20 mm with a 5 mm limit.
          let r2 = null;
          let zeroAt = null;
          try {
            const p = await latest(page);
            await jog(H, page, 10 - p.machinePosition, 5);
            await press(page.getByRole('button', { name: 'Zero length' }));
            zeroAt = await awaitZeroed(page);
          } catch (err) {
            r2 = { error: `could not zero the gauge at machine 10: ${err.message}` };
          }
          r2 ??= await runOnce(H, page, {
            scenario,
            label: 'lim5',
            sample: 'SL-lim5',
            motion: 'SL-20mm-2',
            timeoutMs: 40_000,
            zero: false,
          });
          const allow = stopAllowanceMm(H, 2);
          await v.check('HIL-LIMIT-16', async () => {
            if (r2.error || r2.refused) throw new Error(r2.error ?? `the app refused the run: ${r2.refused}`);
            const z = zeroAt.machinePosition;
            const want = z + 5;
            const rest = r2.watch.rest;
            const csvMax = r2.csv?.ok ? r2.csv.csv.max : null;
            const said =
              `zeroed at machine ${fmt(z, 4)} mm; "${r2.watch.end.msg}" ${r2.timeline?.ms ?? '?'} ms after start; ` +
              `rested at machine ${fmt(rest?.machine, 4)} mm, sample ${fmt(rest?.sample, 4)} mm` +
              `${csvMax !== null ? `; CSV from ${fmt(r2.csv.csv.first, 4)} to max ${fmt(csvMax, 4)} mm` : `; CSV: ${r2.csv?.why}`}` +
              ` (expected machine ${fmt(want)}..${fmt(want + allow)} mm)`;
            const bad = [];
            if (Math.abs(z - 10) > 0.05) bad.push(`the gauge was zeroed at machine ${fmt(z, 4)} mm, not 10`);
            if (r2.watch.end.msg !== LIMIT_STOP) bad.push(`the run ended "${r2.watch.end.msg}"`);
            if (!rest) bad.push('the axis never came to rest');
            else {
              if (rest.machine < want - REACH_TOL_MM || rest.machine > want + allow) bad.push(`it stopped at machine ${fmt(rest.machine, 4)} mm`);
              if (rest.sample < 5 - REACH_TOL_MM || rest.sample > 5 + allow) bad.push(`it stopped at sample ${fmt(rest.sample, 4)} mm`);
            }
            if (csvMax !== null && (csvMax < 5 - REACH_TOL_MM || csvMax > 5 + allow)) bad.push(`the CSV peaks at ${fmt(csvMax, 4)} mm`);
            if (bad.length) throw new Error(`${bad.join('; ')} — ${said}`);
            return said;
          });

          // ── HIL-TEST-11 ── Both runs read back in-session once Run had started; the last kept
          // over a Disconnect + Connect on the control port, and cleared by a reboot.
          let reopened = null;
          let rebooted = null;
          try {
            await H.reopenSession(page);
            await awaitResponding(page);
            reopened = { profile: await readOnMachine(page), state: await H.sessionState(page) };
            const rb = await H.reboot(page);
            rebooted = { profile: await readOnMachine(page), used: rb.used, marker: rb.marker, notes: rb.notes };
          } catch (err) {
            reopened ??= { error: err.message };
            rebooted ??= { error: err.message };
          }
          await v.check('HIL-TEST-11', async () => {
            const said = [];
            const bad = [];
            for (const [r, disp] of [
              [r1, 2],
              [r2, 5],
            ]) {
              if (!r || r.error || r.refused || !r.onMachine) {
                bad.push(`the ${disp} mm run gave no read-back: ${r?.error ?? r?.refused ?? 'not run'}`);
                continue;
              }
              const m = r.onMachine;
              said.push(
                `${disp} mm run: before Run the machine held ${fmtProfile(r.beforeRun)}; after Run ${fmtProfile(m)} ` +
                  `(selected ${FORCE} N, 30 mm/s, ${disp} mm)`,
              );
              if (Math.round(m.maxForce * 1000) !== Math.round(FORCE * 1000)) {
                bad.push(`${disp} mm run: Max force read back ${m.maxForce} N, selected ${FORCE} N`);
              }
              if (m.maxDisplacement !== disp) {
                bad.push(`${disp} mm run: Max displacement read back ${m.maxDisplacement} mm, selected ${disp} mm`);
              }
              if (m.maxVelocity !== 30) bad.push(`${disp} mm run: Max velocity read back ${m.maxVelocity}, selected 30`);
            }
            // A reconnect on the control port keeps the last run's profile.
            const last = r2?.onMachine;
            if (reopened?.error) bad.push(`Disconnect + Connect: ${reopened.error}`);
            else if (reopened) {
              const p = reopened.profile;
              said.push(`after Disconnect + Connect (${reopened.state?.connection}, ${reopened.state?.responding ? 'Responding' : 'not responding'}): ${fmtProfile(p)}`);
              if (!last || Math.round(p.maxForce * 1000) !== Math.round(last.maxForce * 1000) || p.maxDisplacement !== last.maxDisplacement || p.maxVelocity !== last.maxVelocity) {
                bad.push(`after Disconnect + Connect the machine holds ${fmtProfile(p)}, not the last run's ${fmtProfile(last)}`);
              }
            }
            // Only a reboot clears it.
            if (rebooted?.error) bad.push(`reboot: ${rebooted.error}`);
            else if (rebooted) {
              const p = rebooted.profile;
              said.push(`after a reboot (${rebooted.used}, boot marker ${rebooted.marker ?? 'none'} gone): ${fmtProfile(p)}, width ${p.sampleWidth}, thickness ${p.sampleThickness}`);
              const nonZero = ['maxForce', 'maxVelocity', 'maxDisplacement', 'sampleWidth', 'sampleThickness'].filter((k) => Number(p[k]) !== 0);
              if (nonZero.length) bad.push(`after a reboot the sample profile is not zeros (${nonZero.map((k) => `${k} ${p[k]}`).join(', ')})`);
            }
            if (bad.length) throw new Error(`${bad.join('; ')} — ${said.join('; ')}`);
            return said.join('; ');
          });
          keepArtifact(`${scenario}-summary.json`, JSON.stringify({ r1: { ...r1, csv: undefined }, r2: { ...r2, csv: undefined }, reopened, rebooted }));
        });
      },
    },
  ];
}
