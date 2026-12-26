/* global window, document, navigator, performance, setTimeout, clearTimeout, setInterval, clearInterval, console, PerformanceObserver, MutationObserver, URL */
/**
 * HIL-EXTRAS-RUNS: behaviours a completeness critic found missing around test
 * runs and recordings (e2e/hil/behaviours.json, from: 'critic'):
 *
 *   HIL-EXTRAS-RUNS    REC-15 (the CSV is in the sample frame), REC-17 (a
 *                      recording downloads after a reboot), TEST-29 (leaving
 *                      Control mid-test)
 *   HIL-EXTRAS-RUNS-2  SD-07 (moves of a program whose file failed to open),
 *                      REC-16 (a recording that cannot be opened), REC-18 (a
 *                      test started inside another's 100 ms logging tail)
 *   HIL-EXTRAS-RUNS-3  TEST-31 (a sample already past its limit at Run),
 *                      LIMIT-24 (huge sample limits), TEST-32 (a waveform from
 *                      where the carriage is)
 *   HIL-EXTRAS-RUNS-4  TEST-34 (no approach move to a waveform), PROTO-10 (a
 *                      manual G123), TEST-33 (1,000,000 executions)
 *   HIL-EXTRAS-RUNS-5  TEST-30 (reconnect to a machine still testing), HOME-04
 *   HIL-EXTRAS-RUNS-6  CFG-14 (reset during the profile save), REC-19 (values
 *                      outside the StoredSample wire range)
 *
 * Main (#344, #350): the runner is on Control and the store finishes a run on
 * any page; profiles are absolute moves and waves from rest; the control port
 * has no reset line, so a reconnect keeps the machine running and a reboot is
 * the reboot command (H.reboot) or a J1 reset. Every scenario reboots first
 * (position 0, zeros cleared, no program file left open, BUG-2).
 *
 * The bench: a free-spinning NEMA17 (1 mm = 1 rev, encoder 2400/mm), a load
 * cell reading about -1.18 N at rest, no endstops, no carriage.
 *
 * Tricks that need no person, each put back in a finally:
 *   - An id the SD card cannot create ('??????': '?' is not a legal FAT name
 *     character) makes the firmware's fopen fail on demand: as the G-code id
 *     (SD-07) or, by wrapping the app's own deviceClient.runTest in the page,
 *     as the recording's id (REC-16).
 *   - Raw frames (a test_run, a manual_move with G123) are encoded with the
 *     protocol's own WASM client and sent on the control port's socket.
 *   - The reboot command (WRITE 10) and a J1 reset (the programming port's
 *     open pulses DTR) right after the profile ACK (CFG-14).
 *   - Load Cell Capacity x200 makes the at-rest -1.18 N read as about -236 N,
 *     past the -100 N the recording once carried (REC-19); it is recorded at
 *     that true value.
 */
import { newSilPage, connectToSil, chooseDataFolder, awaitResponding, dropLink, press, enableMotion, waitPageTime, APP_URL, DEVICE_WAIT_MS, OPFS_DIR } from '../fixtures.mjs';
import { profileDiff, writeProfile } from '../hil-profile.mjs';
import {
  COMPLETE,
  END_RE,
  LIMIT_STOP,
  awaitMachineIdle,
  awaitNotification,
  awaitStill,
  csvSummary,
  downloadDirect,
  firmwareNotes,
  fmt,
  guardStart,
  guardStop,
  installRaw,
  keepArtifact,
  live,
  liveMedian,
  maxNotificationId,
  median,
  notificationsSince,
  parseCsv,
  readOnMachine,
  recStart,
  recStop,
  sendRaw,
  sleep,
  startedAt,
  storeState,
  verdictBook,
} from './extras-runs-lib.mjs';
import {
  lin,
  dwell,
  sine,
  set,
  sampleProfile,
  seed,
  gotoControl,
  gotoRuns,
  runnerPanel,
  runnerMessage,
  limitIssues,
  selectProfiles,
  startRun,
  awaitStatus,
  runStatus,
  runRecord,
  downloadRow,
  jog,
  zeroLength,
  zeroForce,
  motionOff,
  until,
} from './runs-ui.mjs';

const XR_S = sampleProfile('XR-S');

const span = (rows, k) => {
  const xs = rows.map((r) => r[k]).filter(Number.isFinite);
  return xs.length ? { min: Math.min(...xs), max: Math.max(...xs) } : { min: NaN, max: NaN };
};

/** A profile in the format main refuses (legacyProfile.ts). */
const oldWave = (centre) => ({
  moveType: 'math',
  absoluteOrRelative: 'relative',
  moveParameters: { position: 0, velocity: 0, distance: centre, time: 0, circularOffset: 0, waveform: 'sine', amplitude: 1, frequency: 0.2, cycles: 1 },
});

/** Download run `name` from History; { ok, csv (parsed rows), text, error }. */
async function downloadParsed(page, name, artifact) {
  const r = await downloadRow(page, name, { artifact, timeoutMs: 90_000 });
  if (!r.ok) return { ok: false, error: r.msg ?? `${r.outcome}${r.runError ? `: ${r.runError}` : ''}`, outcome: r.outcome, runError: r.runError };
  return { ok: true, text: r.csv, csv: parseCsv(r.csv) };
}

/**
 * Run `body(page, session)` on a fresh connected page: the machine rebooted
 * (zeros cleared, nothing left open), a fresh data folder; motion off and
 * verdicts settled on every path.
 */
async function onMachine(H, v, body, { reboot = true, maxMs = 8 * 60_000 } = {}) {
  let session = null;
  let crash = null;
  try {
    session = await newSilPage();
    const { page } = session;
    await connectToSil(page);
    if (reboot) await H.reboot(page);
    await chooseDataFolder(page);
    await awaitResponding(page);
    // A scenario never holds the shared bench longer than this, whatever hangs.
    await within(body(page, session), maxMs, 'the scenario (it holds the bench lock)');
    if (session.errors.length) console.log(`    page errors: ${session.errors.join(' | ')}`);
  } catch (err) {
    crash = err;
    console.log(`    scenario stopped: ${err.message}`);
  } finally {
    if (session) {
      await motionOff(session.page);
      await session.browser.close().catch(() => {});
    }
  }
  v.finish(crash);
  if (crash) throw crash;
}

/** `p`, or a rejection after `ms`: a device call that never answers must not hang the bench. */
function within(p, ms, what) {
  let timer;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what}: no answer within ${ms} ms`)), ms);
    }),
  ]);
}

/** The live Sample Position now, rounded to the micrometre (a target relative to it). */
const sampleNow = async (page) => Math.round((await liveMedian(page, 300)).samplePosition * 1000) / 1000;

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  return [
    // ────────────────────────────────────────────────────────────────────
    {
      id: 'HIL-EXTRAS-RUNS',
      name: 'Recorded CSV is in the sample frame; a recording downloads after a reboot; leaving Control mid-test',
      async run() {
        const v = verdictBook(H, 'HIL-EXTRAS-RUNS', ['HIL-REC-15', 'HIL-REC-17', 'HIL-TEST-29']);
        await onMachine(H, v, async (page) => {
          await seed(page, {
            samples: [XR_S],
            motions: [
              { name: 'XR-ABS2', moves: [lin(2, 0.5)] },
              { name: 'XR-ABS7', moves: [lin(7, 0.5)] },
            ],
          });

          // Run 1 (REC-15, zeroed): Machine +5, Zero length + Zero force, absolute +2 (sample frame).
          await jog(page, H, 5, 5);
          await zeroLength(page, H);
          await zeroForce(page, H);
          const L0 = await liveMedian(page);
          await selectProfiles(page, 'XR-S', 'XR-ABS2');
          const base1 = await maxNotificationId(page);
          const run1 = await startRun(page);
          if (!run1.started) throw new Error(`run 1 was refused: ${run1.error}`);
          const end1 = await awaitNotification(page, base1, END_RE, 20_000);
          const status1 = await awaitStatus(page, run1.name, 'completed', 8000);
          await awaitMachineIdle(page);
          await awaitStill(page);
          const L1 = await liveMedian(page);
          const dl1 = await downloadParsed(page, run1.name, 'HIL-EXTRAS-RUNS-rec15-zeroed.csv');
          console.log(
            `    [run 1 ${run1.name}] start machine ${fmt(L0.machinePosition)} sample ${fmt(L0.samplePosition)} ` +
              `force machine ${fmt(L0.machineForce)} sample ${fmt(L0.sampleForce)}; end "${end1?.msg}", row ${status1}; ` +
              `rest machine ${fmt(L1.machinePosition)} sample ${fmt(L1.samplePosition)}; download ${dl1.ok ? 'ok' : dl1.error}`,
          );

          // Run 2 (TEST-29): 10 s, started on Control, watched from Settings, back to Test runs.
          await seed(page, { motions: [{ name: 'XR-10S', moves: [lin(7, 0.5)] }] });
          await selectProfiles(page, 'XR-S', 'XR-10S');
          const base2 = await maxNotificationId(page);
          const run2 = await startRun(page);
          if (!run2.started) throw new Error(`run 2 was refused: ${run2.error}`);
          await page.goto(`${APP_URL}#/settings`);
          let sawRunning = false;
          for (let i = 0; i < 40 && !sawRunning; i += 1) {
            sawRunning = (await storeState(page)).machineState?.testRunning === true;
            if (!sawRunning) await waitPageTime(page, 150);
          }
          const end2 = await awaitNotification(page, base2, END_RE, 25_000);
          await awaitMachineIdle(page);
          const onSettings = new URL(page.url()).hash;
          const stored2 = await awaitStatus(page, run2.name, 'completed', 5000);
          await gotoRuns(page);
          const badge2 = ((await page.locator('tbody tr', { has: page.locator('td:first-child', { hasText: new RegExp(`^${run2.name}$`) }) }).locator('.badge').first().textContent()) ?? '').trim();
          await v.check('HIL-TEST-29', () => {
            H.assert(sawRunning, `premise: the store never saw ${run2.name} running`);
            H.assert(
              stored2 === 'completed' && badge2 === 'completed',
              `run ${run2.name} (+5 mm at 0.5 mm/s, 10 s) was started on Control and watched from ${onSettings} until the machine ` +
                `went idle (firmware said "${end2?.msg ?? 'nothing'}"); its record reads '${stored2}' and the Test runs row '${badge2}' ` +
                "(want 'completed': the store tracks the run whatever the page, useStore.ts:352-362)",
            );
            return `watched from ${onSettings} until idle ("${end2?.msg}"): the record and the Test runs row read 'completed' with Control unmounted ` +
              '(the stuck-run watchdog lives in TestRunner and is cleared on unmount, TestRunner.tsx:110, as the behaviour states)';
          });

          // Run 3 (REC-17, and the unzeroed half of REC-15): after a reboot, Machine +5, absolute 7 (= +2, no zero).
          await H.reboot(page);
          await jog(page, H, 5, 5);
          const L2 = await liveMedian(page);
          await selectProfiles(page, 'XR-S', 'XR-ABS7');
          const base3 = await maxNotificationId(page);
          const run3 = await startRun(page);
          if (!run3.started) throw new Error(`run 3 was refused: ${run3.error}`);
          const end3 = await awaitNotification(page, base3, END_RE, 20_000);
          const status3 = await awaitStatus(page, run3.name, 'completed', 8000);
          await awaitMachineIdle(page);
          await awaitStill(page);
          const L3 = await liveMedian(page);
          const rb = await H.reboot(page);
          const afterReset = await liveMedian(page);
          const dl3 = await downloadParsed(page, run3.name, 'HIL-EXTRAS-RUNS-rec17-after-reboot.csv');
          console.log(
            `    [run 3 ${run3.name}] start machine ${fmt(L2.machinePosition)} sample ${fmt(L2.samplePosition)}; ` +
              `end "${end3?.msg}", row ${status3}; rest machine ${fmt(L3.machinePosition)}; rebooted (${rb.used}, fingerprint ${JSON.stringify(rb.fingerprint)}): ` +
              `machine ${fmt(afterReset.machinePosition)}; download ${dl3.ok ? 'ok' : dl3.error}`,
          );

          await v.check('HIL-REC-17', () => {
            H.assert(status3 === 'completed', `premise: run ${run3.name} never read 'completed' before the reboot ('${status3}')`);
            H.assert(Math.abs(afterReset.machinePosition) < 0.05, `premise: the reboot did not restart the P2 (machine ${fmt(afterReset.machinePosition)} mm after it)`);
            H.assert(dl3.ok, `Download data after the reboot failed: ${dl3.error}`);
            const s = csvSummary(dl3.csv.rows);
            const problems = [];
            if (s.n < 100) problems.push(`only ${s.n} rows`);
            if (!(s.span > 3.9 && s.span < 6)) problems.push(`time span ${fmt(s.span)} s (the move is 4.0 s)`);
            const expectRows = s.span / s.medDt + 1;
            if (Math.abs(s.n - expectRows) > 0.02 * expectRows) {
              problems.push(`${s.n} rows over ${fmt(s.span)} s at ${fmt(s.medDt * 1000, 2)} ms spacing (expected ~${Math.round(expectRows)}): rows are missing`);
            }
            if (s.maxDt > 0.05) problems.push(`a ${fmt(s.maxDt * 1000, 0)} ms gap`);
            if (Math.abs(s.first.p - L2.samplePosition) > 0.02) problems.push(`first position ${fmt(s.first.p, 4)} mm, the run started at ${fmt(L2.samplePosition, 4)}`);
            if (Math.abs(s.last.p - L3.samplePosition) > 0.02) problems.push(`last position ${fmt(s.last.p, 4)} mm, the run ended at ${fmt(L3.samplePosition, 4)}`);
            if (Math.abs(s.last.p - s.first.p - 2) > 0.03) problems.push(`travel ${fmt(s.last.p - s.first.p, 4)} mm, not +2`);
            H.assert(problems.length === 0, `the CSV downloaded after the reboot: ${problems.join('; ')}`);
            return (
              `completed run ${run3.name} left undownloaded, rebooted (${rb.used}, boot fingerprint: the marker gone; machine read ${fmt(afterReset.machinePosition)} mm after), ` +
              `Download data: ${s.n} rows over ${fmt(s.span)} s (${fmt(s.medDt * 1000, 2)} ms spacing, max gap ${fmt(s.maxDt * 1000, 1)} ms), ` +
              `${fmt(s.first.p, 4)} → ${fmt(s.last.p, 4)} mm, matching the live start ${fmt(L2.samplePosition, 4)} and end ${fmt(L3.samplePosition, 4)}`
            );
          });

          await v.check('HIL-REC-15', () => {
            H.assert(dl1.ok, `the zeroed run's download failed: ${dl1.error}`);
            const a = csvSummary(dl1.csv.rows);
            const problems = [];
            const near = (got, want, tol, what) => {
              if (!(Math.abs(got - want) <= tol)) problems.push(`${what} ${fmt(got, 4)} (expected ${fmt(want, 4)} ±${tol})`);
            };
            near(a.first.p, L0.samplePosition, 0.02, 'zeroed run: first position_nm/1e6');
            near(a.last.p, L1.samplePosition, 0.02, 'zeroed run: last position_nm/1e6');
            near(a.last.p, 2, 0.05, 'zeroed run: last position (the absolute +2 mm target)');
            near(a.first.s, 0, 0.03, 'zeroed run: first setpoint_nm/1e6 (commanded 5 minus gauge 5)');
            near(a.last.s, 2, 0.03, 'zeroed run: last setpoint (commanded 7 minus gauge 5)');
            near(a.fMed, L1.sampleForce, 0.15, 'zeroed run: median force_mN/1e3 vs live Sample Force');
            if (Math.abs(a.first.p - L0.machinePosition) < 4) problems.push(`zeroed run: the first row ${fmt(a.first.p)} looks machine-frame (${fmt(L0.machinePosition)})`);
            if (Math.abs(a.fMed - L1.machineForce) < 0.5) problems.push(`zeroed run: force ${fmt(a.fMed)} N looks machine-frame (${fmt(L1.machineForce)} N)`);
            let unzeroed = 'the unzeroed half was not checked (its download failed, see HIL-REC-17)';
            if (dl3.ok) {
              const b = csvSummary(dl3.csv.rows);
              near(b.first.p, L2.machinePosition, 0.02, 'unzeroed run: first position vs Machine Position');
              near(b.last.p, L3.machinePosition, 0.02, 'unzeroed run: last position vs Machine Position');
              near(b.fMed, L3.machineForce, 0.15, 'unzeroed run: median force vs Machine Force');
              unzeroed = `unzeroed after a reboot: CSV ${fmt(b.first.p, 4)} → ${fmt(b.last.p, 4)} mm and ${fmt(b.fMed)} N = the machine frame (${fmt(L2.machinePosition, 4)} → ${fmt(L3.machinePosition, 4)} mm, ${fmt(L3.machineForce)} N)`;
            }
            H.assert(problems.length === 0, problems.join('; '));
            return (
              `zeroed at Machine ${fmt(L0.machinePosition, 4)} (force zero ${fmt(L0.machineForce)} N), absolute +2: CSV position ` +
              `${fmt(a.first.p, 4)} → ${fmt(a.last.p, 4)} mm, setpoint ${fmt(a.first.s, 4)} → ${fmt(a.last.s, 4)} mm, force ${fmt(a.fMed)} N ` +
              `(live sample ${fmt(L1.samplePosition, 4)} mm / ${fmt(L1.sampleForce)} N, machine ${fmt(L1.machinePosition, 4)} mm / ` +
              `${fmt(L1.machineForce)} N); ${unzeroed}. BUG-71: the user guide still does not say the columns are relative to Zero length / Zero force`
            );
          });
        });
      },
    },

    // ────────────────────────────────────────────────────────────────────
    {
      id: 'HIL-EXTRAS-RUNS-2',
      name: 'SD faults: moves of a program whose file failed to open, a recording that cannot open, a test started in the logging tail',
      async run() {
        const v = verdictBook(H, 'HIL-EXTRAS-RUNS-2', ['HIL-SD-07', 'HIL-REC-16', 'HIL-REC-18']);
        await onMachine(H, v, async (page) => {
          await seed(page, { samples: [XR_S] });

          // ── SD-07 ──
          await gotoControl(page);
          await enableMotion(page);
          await H.awaitRest(page);
          const p0 = (await liveMedian(page, 300)).machinePosition;
          const s0 = await sampleNow(page);
          const base0 = await maxNotificationId(page);
          await recStart(page, 'sd07a');
          // The app's own device client, with a G-code id the card cannot create.
          const bad = await page.evaluate(async () => {
            const { deviceClient } = await import('/src/device/session.ts');
            return deviceClient.runTest({ gcode: ['G90', 'G1 X8 F2', 'G122'], gcodeId: '??????', testDataId: 'XRS7RC', gaugeLengthMm: 0 });
          });
          const openFail = await awaitNotification(page, base0, /Failed to open test gcode/, 6000);
          await waitPageTime(page, 1500);
          const movedA = span(await recStop(page, 'sd07a'), 'mp');
          await seed(page, { motions: [{ name: 'XR-PLUS2', moves: [lin(s0 + 2, 0.5)] }] });
          await selectProfiles(page, 'XR-S', 'XR-PLUS2');
          await guardStart(page, { key: 'sd07', field: 'machinePosition', lo: p0 - 3, hi: p0 + 10 });
          await recStart(page, 'sd07b');
          const baseSd = await maxNotificationId(page);
          const sd = await startRun(page);
          const sdEnd = sd.started ? await awaitNotification(page, baseSd, END_RE, 25_000) : null;
          await awaitStill(page);
          const rowsB = await recStop(page, 'sd07b');
          const sdTrip = await guardStop(page, 'sd07');
          await awaitMachineIdle(page);
          const pEnd = (await liveMedian(page, 300)).machinePosition;
          const sdSpan = span(rowsB, 'mp');
          const sdStatus = sd.name ? await runStatus(page, sd.name) : '';
          await v.check('HIL-SD-07', () => {
            // The open fails either after the upload (the run starts, then "Failed to open test gcode") or
            // before its batch arrives (the batch is refused SD_OPEN_FAILED and no run starts): either way
            // the moves were pushed for a program whose file failed to open.
            const refused = !bad.success && /SD_OPEN_FAILED/.test(bad.error ?? '');
            H.assert(bad.success || refused, `premise: the bad-id program was neither started nor refused SD_OPEN_FAILED (${bad.error})`);
            H.assert(refused || openFail, `premise: no "Failed to open test gcode" within 6 s of test_run '??????'`);
            const failedOpen = refused ? `the bad-id upload refused '${bad.error}'` : `'${openFail.msg}'`;
            H.assert(movedA.max - movedA.min < 0.05, `premise: the bad-id program moved the axis (${fmt(movedA.min)}..${fmt(movedA.max)} mm)`);
            H.assert(sd.started, `the next program was refused: ${sd.error}`);
            const moved = pEnd - p0;
            H.assert(
              Math.abs(moved - 2) < 0.1 && sdSpan.max - p0 < 2.3,
              `BUG-3: after ${failedOpen} (bad-id program G90, G1 X8 F2, G122 pushed), the next upload ` +
                `(run ${sd.name}: G90, G1 X${s0 + 2} F0.5, G122) moved the axis from ${fmt(p0)} to ${fmt(pEnd)} mm (peak ` +
                `${fmt(sdSpan.max)}), not +2 mm${sdTrip ? ` (guard stopped it at ${fmt(sdTrip.value)})` : ''}; the firmware ` +
                `said "${sdEnd?.msg ?? 'nothing'}" and the row reads '${sdStatus}'. The stale moves stayed in the GCODE ` +
                'channel queue (IO_SDCard_push queues whatever the channel state; a failed open goes OPEN→INIT without ' +
                'emptying it; only CLOSE empties it) and the next WRITE session wrote them first',
            );
            return `${failedOpen}; the next program moved ${fmt(pEnd - p0, 4)} mm (its own +2), firmware "${sdEnd?.msg}"`;
          });

          // ── REC-16 ──  the recording's id is one the card cannot create.
          await page.evaluate(async () => {
            const { deviceClient } = await import('/src/device/session.ts');
            if (!deviceClient.__xrRunTest) {
              deviceClient.__xrRunTest = deviceClient.runTest;
              deviceClient.runTest = function patched(p) {
                return deviceClient.__xrRunTest.call(deviceClient, { ...p, testDataId: '??????' });
              };
            }
          });
          let r16;
          let r16End = null;
          let r16Status = '';
          let r16Notes = [];
          let r16Rows = [];
          let r16Base = 0;
          try {
            const s16 = await sampleNow(page);
            await seed(page, { motions: [{ name: 'XR-PLUS5', moves: [lin(s16 + 5, 1)] }] });
            await selectProfiles(page, 'XR-S', 'XR-PLUS5');
            await recStart(page, 'rec16');
            r16Base = await maxNotificationId(page);
            r16 = await startRun(page);
            if (r16.started) {
              r16End = await awaitNotification(page, r16Base, END_RE, 25_000);
              await awaitMachineIdle(page);
              // The run's ending is recorded from the machine's own notification (runTracking.ts): an abort is 'error'.
              r16Status = await awaitStatus(page, r16.name, 'error', 5000);
              await waitPageTime(page, 500);
              r16Notes = await notificationsSince(page, r16Base);
            }
            await awaitStill(page);
            r16Rows = await recStop(page, 'rec16');
          } finally {
            await page.evaluate(async () => {
              const { deviceClient } = await import('/src/device/session.ts');
              if (deviceClient.__xrRunTest) {
                deviceClient.runTest = deviceClient.__xrRunTest;
                delete deviceClient.__xrRunTest;
              }
            });
          }
          const r16From = r16Rows[0]?.mp;
          const r16To = r16Rows.at(-1)?.mp;
          const r16Dl = r16?.name ? await downloadParsed(page, r16.name, 'HIL-EXTRAS-RUNS-2-rec16-download.csv') : { ok: false, error: 'no run' };
          const r16After = r16?.name ? await runRecord(page, r16.name) : null;

          // The next recording, made normally: REC-18's B on its own (it also puts B's G-code on the card).
          // B's program goes 4 mm down, and until the first Home a move below
          // the power-up point is refused: park at Machine 15 first, so B
          // (-4), then A (+12) and B again (-4) all stay inside the travel.
          await H.zeroLength(page, { at: 15 });
          await gotoControl(page);
          await enableMotion(page);
          await H.awaitRest(page);
          await installRaw(page);
          const runDirect = (gcode, gcodeId, testDataId) =>
            page.evaluate(
              async ({ gcode, gcodeId, testDataId }) => {
                const { deviceClient } = await import('/src/device/session.ts');
                await deviceClient.setMotionEnabled(true);
                return deviceClient.runTest({ gcode, gcodeId, testDataId });
              },
              { gcode, gcodeId, testDataId },
            );
          const b0From = (await liveMedian(page, 300)).machinePosition;
          const b0Base = await maxNotificationId(page);
          const b0 = await runDirect(['G91', 'G1 X-4 F5', 'G122'], 'XR18BG', 'XR18B0');
          const b0End = await awaitNotification(page, b0Base, END_RE, 12_000);
          await awaitMachineIdle(page);
          await awaitStill(page);
          await waitPageTime(page, 300);
          const b0Notes = await notificationsSince(page, b0Base);
          const dB0 = await downloadDirect(page, 'XR18B0', 'HIL-EXTRAS-RUNS-2-rec16-next-run.csv');

          await v.check('HIL-REC-16', () => {
            H.assert(r16 && r16.started, `premise: the run was refused (${r16?.error})`);
            const told = r16Notes.filter((n) => /dropped|incomplete|record|logging|not saved|could not open|failed to open/i.test(n.msg) && !/^Download of/.test(n.msg));
            const lost = told.map((n) => /Recording incomplete: (\d+) samples/.exec(n.msg)).find(Boolean);
            const problems = [];
            // The firmware names the failed recording once (ERROR) and ends the test, with no dropped-samples report.
            const RECORDING_FAILED = 'Recording failed: the SD card could not open the data file for test ??????';
            const failedNote = r16Notes.find((n) => n.msg === RECORDING_FAILED);
            if (!failedNote || failedNote.type !== 'ERROR') {
              problems.push(`BUG-11: the operator was not told the recording failed: no ERROR "${RECORDING_FAILED}" (the firmware said ${JSON.stringify(r16Notes.map((n) => `${n.type} ${n.msg}`))})`);
            }
            if (r16End?.msg !== 'Test aborted: recording failed') problems.push(`the test ended "${r16End?.msg ?? 'never'}", not "Test aborted: recording failed"`);
            if (lost) problems.push(`a dropped-samples notice followed the failed open: '${lost[0]}…'`);
            if (r16Status !== 'error') {
              problems.push(`BUG-11: the run is filed '${r16Status}', not 'error'${r16Status === 'completed' ? ', the same as a clean run' : ''}`);
            }
            if (r16Dl.ok) {
              const c = csvSummary(r16Dl.csv.rows);
              const travel = c.last.p - c.first.p;
              const real = r16To - r16From;
              if (Math.abs(travel - real) > 0.1 || Math.abs(c.last.p - r16To) > 0.1) {
                problems.push(
                  `Download data then saved a CSV that is not this run's and marked the run 'downloaded': ${c.n} rows ` +
                    `${fmt(c.first.p)} → ${fmt(c.last.p)} mm over ${fmt(c.span, 1)} s, while this run went ${fmt(r16From)} → ${fmt(r16To)} mm`,
                );
              }
            } else {
              // The row keeps the machine's own ending as its errorMessage (0f6dad937),
              // so a run whose recording failed reads 'Test aborted: recording failed'.
              const okNoData = r16Dl.outcome === 'empty' && r16After?.status === 'error' &&
                /recorded no data|^Test aborted: recording failed$/.test(r16After?.errorMessage ?? '');
              const okNotReady = r16Dl.outcome === 'failed' && /Test data not ready/.test(r16Dl.error ?? '');
              if (!okNoData && !okNotReady) problems.push(`Download data said "${r16Dl.error}" (record ${JSON.stringify(r16After?.status)})`);
            }
            if (dB0.ok) {
              const R = dB0.csv.rows;
              const k = R.findIndex((r, i) => i > 0 && r.t < R[i - 1].t);
              if (k > 0) {
                problems.push(
                  `BUG-3: the NEXT recording (XR18B0, made normally; the firmware said ${JSON.stringify(b0Notes.map((n) => n.msg))}) ` +
                    `opens with ${k} rows of the failed run: time_us runs 0..${fmt(R[k - 1].t * 1e6, 0)} at ${fmt(R[0].p)} mm ` +
                    `(where the failed run started, ${fmt(r16From)}) and then restarts at ${fmt(R[k].t * 1e6, 0)} us at ` +
                    `${fmt(R[k].p)} mm (where this run started, ${fmt(b0From)}): the failed open left its queued samples in the SAMPLE_DATA queue`,
                );
              }
            } else {
              problems.push(`the next recording (XR18B0) could not be downloaded: ${dB0.error}`);
            }
            H.assert(
              problems.length === 0,
              `the recording's open failed (its id made unopenable on the card: the code path of an unusable /sd/test); the ` +
                `test moved ${fmt(r16From)} → ${fmt(r16To)} mm and the firmware said ${JSON.stringify(r16Notes.map((n) => n.msg))}. ` +
                `${problems.join('; ')}. Download afterwards: ${r16Dl.ok ? 'a CSV' : `'${r16Dl.outcome}' ${r16Dl.error ?? ''}`} (record '${r16After?.status}')`,
            );
            return `told: ${told.map((n) => n.msg).join(' | ')}; row '${r16Status}'`;
          });

          // ── REC-18 ──  test_run B the moment A ends, inside A's 100 ms logging tail.
          // A test_run while a test runs is refused BUSY (the BUG-1 fix), so B
          // cannot end A any more; it is sent over and over while A runs, and
          // the first one the machine takes lands the instant A's test ends,
          // while the monitor still writes A's closing file.
          const a0 = (await liveMedian(page, 300)).machinePosition;
          const aBase = await maxNotificationId(page);
          const a = await runDirect(['G91', 'G1 X12 F2', 'G122'], 'XR18AG', 'XR18A0');
          let aAt = null;
          for (let i = 0; i < 100 && a.success; i += 1) {
            const s = await live(page);
            if (s && s.machinePosition > a0 + 3) {
              aAt = s.machinePosition;
              break;
            }
            await waitPageTime(page, 50);
          }
          // Close to A's end before asking, so the BUSY refusals stay few.
          for (let i = 0; i < 200 && aAt !== null; i += 1) {
            const s = await live(page);
            if (s && s.machinePosition > a0 + 11.5) break;
            await waitPageTime(page, 50);
          }
          const raw = aAt === null ? null : await page.evaluate(async () => {
            const frame = { cmd: 'MSG_WRITE_TEST_RUN', enc: 'TestRun', value: { gcodeId: 'XR18BG', testDataId: 'XR18B1' } };
            const t0 = performance.now();
            let busy = 0;
            let lastBusyAt = null;
            let other = null;
            while (performance.now() - t0 < 20_000) {
              const sentAt = performance.now();
              const r = await window.__xrRaw([frame], 1000);
              const reply = r.results[0].reply;
              if (reply === 'ack') {
                return { results: r.results, busy, sinceLastBusyMs: lastBusyAt === null ? null : Math.round(sentAt - lastBusyAt), other };
              }
              if (reply === 'nack') {
                busy += 1;
                lastBusyAt = sentAt;
              } else other = reply;
              await new Promise((res) => setTimeout(res, 5));
            }
            return { results: [{ reply: other ?? 'nack' }], busy, sinceLastBusyMs: null, other };
          });
          // A's 'Test Complete!', then B's.
          const bEnd = await until(page, "A's and B's 'Test Complete!'", async () => {
            const done = (await notificationsSince(page, aBase)).filter((n) => /^Test Complete!/.test(n.msg));
            return done.length >= 2 ? done[1] : null;
          }, { timeoutMs: 30_000, pollMs: 100 }).catch(() => null);
          await awaitMachineIdle(page);
          await awaitStill(page);
          await waitPageTime(page, 500);
          const bRest = (await liveMedian(page, 300)).machinePosition;
          const abNotes = await notificationsSince(page, aBase);
          const dA1 = await downloadDirect(page, 'XR18A0');
          let dA = dA1;
          let rebootedForA = false;
          if (!dA1.ok) {
            await H.reboot(page);
            rebootedForA = true;
            dA = await downloadDirect(page, 'XR18A0', 'HIL-EXTRAS-RUNS-2-rec18-A.csv');
          } else keepArtifact('HIL-EXTRAS-RUNS-2-rec18-A.csv', dA1.text);
          const dB = await downloadDirect(page, 'XR18B1', 'HIL-EXTRAS-RUNS-2-rec18-B.csv');
          await v.check('HIL-REC-18', () => {
            H.assert(b0.success && b0End?.msg === COMPLETE, `premise: B's program did not run on its own (${b0.error ?? b0End?.msg})`);
            H.assert(a.success && aAt !== null, `premise: A never got 3 mm into its move (${a.error ?? 'no motion'})`);
            H.assert(raw?.results?.[0]?.reply === 'ack', `premise: the raw test_run for B was ${raw?.results?.[0]?.reply} (${raw?.busy} refused BUSY while A ran)`);
            H.assert(raw.busy > 0 && raw.sinceLastBusyMs !== null && raw.sinceLastBusyMs <= 50,
              `premise: B was not started in A's tail: ${raw.busy} BUSY refusals, the taken test_run sent ${raw.sinceLastBusyMs} ms after the last one (want ≤ 50)`);
            const problems = [];
            if (!dA1.ok) {
              problems.push(`straight after B, the download of A was refused ("${dA1.error}") until the P2 was rebooted${rebootedForA ? '' : ' (not tried)'}`);
            }
            H.assert(dA.ok, `${problems.join('; ')}; A's recording could not be downloaded even after a reboot: ${dA.error}`);
            const A = dA.csv.rows;
            let iPeak = 0;
            for (let i = 1; i < A.length; i += 1) if (A[i].s > A[iPeak].s) iPeak = i;
            const peakA = A[iPeak].s;
            const tail = A.slice(iPeak);
            const leak = tail.filter((r) => r.s < peakA - 0.01);
            const leakMm = peakA - Math.min(...tail.map((r) => r.s));
            if (leakMm > 0.05) {
              problems.push(
                `BUG-25: A's file (XR18A0, ${A.length} rows) ends with ${leak.length} rows (${fmt((leak.at(-1).t - leak[0].t) * 1000, 0)} ms) ` +
                  `of B's move: its setpoint falls ${fmt(leakMm, 3)} mm below where A stopped (${fmt(peakA, 4)} mm; B came to rest at ${fmt(bRest, 4)})`,
              );
            }
            if (!dB.ok) {
              problems.push(`B's recording (XR18B1) could not be downloaded: ${dB.error}`);
            } else if (dB.csv.rows.length === 0) {
              problems.push("B's own recording (XR18B1) is empty");
            } else {
              const B = dB.csv.rows;
              const missing = peakA - B[0].s;
              if (missing > 0.05) {
                problems.push(`B's file starts ${fmt(missing, 3)} mm into B's move (first setpoint ${fmt(B[0].s, 4)} mm, B started at ${fmt(peakA, 4)} mm): its first samples went to A's file`);
              }
            }
            H.assert(
              problems.length === 0,
              `test_run B taken the moment A ended (${raw.busy} refused BUSY while A ran, then taken ${raw.sinceLastBusyMs} ms after the last refusal; B ended "${bEnd?.msg ?? 'never'}"; firmware said ${JSON.stringify(abNotes.map((n) => n.msg))}): ` +
                `${problems.join('; ')}. app_monitor keeps writing into the closing file for 100 ms after testRunning falls ` +
                'and opens the next one the tick after, while test_run starts B at once',
            );
            return `A's file ends at its own stop (${fmt(peakA, 4)} mm), B's starts there (${fmt(dB.csv.rows[0].s, 4)} mm)`;
          });
        });
      },
    },

    // ────────────────────────────────────────────────────────────────────
    {
      id: 'HIL-EXTRAS-RUNS-3',
      name: 'A sample already past its limit at Run; huge sample limits; a waveform from where the carriage is',
      async run() {
        const v = verdictBook(H, 'HIL-EXTRAS-RUNS-3', ['HIL-TEST-31', 'HIL-LIMIT-24', 'HIL-TEST-32']);
        await onMachine(H, v, async (page) => {
          await seed(page, {
            samples: [XR_S, sampleProfile('XR-D10', { maxDisplacement: 10 })],
            motions: [
              { name: 'XR-HOLD3', moves: [dwell(3000)] },
              { name: 'XR-W', moves: [sine(1, 0.2)] },
              { name: 'XR-WOld', moves: [oldWave(1)] },
            ],
          });

          // ── TEST-31 ──  Machine 12 after a reboot (no Zero length), sample Max displacement 10, a 3 s hold.
          await jog(page, H, 12, 10);
          const L = await liveMedian(page);
          await selectProfiles(page, 'XR-D10', 'XR-HOLD3');
          const issues = await limitIssues(page);
          await recStart(page, 't31');
          const base31 = await maxNotificationId(page);
          const r31 = await startRun(page);
          const t31 = r31.started ? await startedAt(H, page, r31.name) : null;
          await waitPageTime(page, 3000);
          const flat = span(await recStop(page, 't31'), 'mp');
          const toasts31 = await notificationsSince(page, base31);
          // The store finishes an accepted run never seen running at the first state poll (1 Hz) 3 s after its start.
          let status4 = '';
          let status4At = null;
          if (r31.name) {
            const tS = Date.now();
            for (let i = 0; i < 30; i += 1) {
              status4 = await runStatus(page, r31.name);
              if (status4 !== 'running') break;
              await waitPageTime(page, 200);
            }
            status4At = Date.now() - tS + 3000;
          }
          const dl31 = r31.name && r31.started ? await downloadRow(page, r31.name, { artifact: 'HIL-EXTRAS-RUNS-3-test31.csv' }) : null;
          const rec31 = r31.name ? await runRecord(page, r31.name) : null;
          const notes31 = t31 === null ? [] : await firmwareNotes(H, page, t31);
          await v.check('HIL-TEST-31', () => {
            const moved = Math.max(Math.abs(flat.max - L.machinePosition), Math.abs(flat.min - L.machinePosition));
            const problems = [];
            const want = 'Motion profile displacement of 12 mm exceeds sample limit of 10 mm.';
            const warn = issues.find((i) => i.id === 'sample-displacement');
            if (!warn || !warn.text.endsWith(want)) problems.push(`limit-warnings ${JSON.stringify(issues.map((i) => i.text))} (want '${want}')`);
            if (!(Array.isArray(r31.asked) && r31.asked.includes('sample-displacement'))) problems.push(`Run did not ask 'Run past the limits?' (asked ${JSON.stringify(r31.asked)})`);
            if (!r31.started) {
              H.assert(moved < 0.05, `the start was refused ("${r31.error}") but the axis moved ${fmt(moved, 4)} mm`);
              H.assert(problems.length === 0, problems.join('; '));
              return `refused before starting: "${r31.error}"`;
            }
            const stopped = notes31.find((n) => n.msg.startsWith(LIMIT_STOP));
            if (!stopped) problems.push(`no "${LIMIT_STOP}" (firmware said: ${JSON.stringify(notes31.map((n) => n.msg))})`);
            const toast = toasts31.find((n) => n.msg.startsWith(LIMIT_STOP));
            if (stopped && !toast) problems.push(`the firmware said "${stopped.msg}" but no toast showed it`);
            if (moved > 0.05) problems.push(`the axis moved ${fmt(moved, 4)} mm in the first 3 s`);
            if (status4 !== 'completed' || status4At > 4500) problems.push(`the row reads '${status4}' ${status4At} ms after the start (want 'completed' within about 3 s: an accepted run never seen running counts as finished after 3 s, runTracking.ts:48-51)`);
            const dlNote = dl31 ? (dl31.ok ? `downloaded (${(dl31.csv ?? '').split('\n').length - 2} rows)` : `${dl31.outcome}: ${rec31?.errorMessage ?? dl31.msg ?? ''}`) : 'not tried';
            if (dl31 && !dl31.ok && !(dl31.outcome === 'empty' && rec31?.status === 'error' && /recorded no data/.test(rec31?.errorMessage ?? ''))) {
              problems.push(`Download ended '${dl31.outcome}' (${dl31.msg ?? ''}; record '${rec31?.status}') — want a CSV, or 'error' with the no-data reason`);
            }
            H.assert(
              problems.length === 0,
              `at Machine/Sample ${fmt(L.samplePosition)} mm with Max displacement 10, run ${r31.name}: ` +
                `firmware "${stopped?.msg ?? '-'}" ${stopped ? `${Math.round(stopped.t - t31)} ms after the start` : ''}, toast ` +
                `${toast ? 'shown' : 'not seen'}, axis within ${fmt(moved * 1000, 1)} um for 3 s, Download ${dlNote}; ${problems.join('; ')}`,
            );
            return `'${warn.text.replace(/^(Machine|Sample)/, '')}' and 'Run past the limits?'; then "${stopped.msg}" ${Math.round(stopped.t - t31)} ms after the start (toast), ` +
              `axis flat (${fmt(moved * 1000, 1)} um), row 'completed' about ${status4At} ms after the start, Download ${dlNote}`;
          });

          // ── LIMIT-24 ──  the editor, then a 5 mm test with each limit.
          const ed = {
            disp: await typeSampleProfile(page, 'XR-D4295', { maxForce: 5, maxVelocity: 30, maxDisplacement: 4295, sampleWidth: 4, sampleThickness: 1 }),
            force: await typeSampleProfile(page, 'XR-F4294968', { maxForce: 4294968, maxVelocity: 30, maxDisplacement: 50, sampleWidth: 4, sampleThickness: 1 }),
          };
          const l24 = {};
          for (const key of ['disp', 'force']) {
            const e = ed[key];
            if (!e.listed) {
              l24[key] = { refusedInEditor: e.message };
              continue;
            }
            await H.zeroLength(page);
            const Ls = await liveMedian(page, 300);
            await seed(page, { motions: [{ name: 'XR-L24', moves: [lin(5, 1)] }] });
            await selectProfiles(page, e.name, 'XR-L24');
            await recStart(page, `l24${key}`);
            const base = await maxNotificationId(page);
            const run = await startRun(page);
            if (!run.started) {
              await recStop(page, `l24${key}`);
              l24[key] = { refusedAtRun: run.error };
              continue;
            }
            const end = await awaitNotification(page, base, END_RE, 12_000);
            await awaitStill(page);
            const sp = span(await recStop(page, `l24${key}`), 'mp');
            const held = await readOnMachine(page);
            await awaitMachineIdle(page);
            l24[key] = { name: run.name, asked: run.asked, end, moved: sp.max - Ls.machinePosition, held };
            console.log(`    [LIMIT-24 ${key}] ${JSON.stringify(l24[key])}`);
          }
          await v.check('HIL-LIMIT-24', () => {
            const problems = [];
            const tell = (key, what, bug) => {
              const r = l24[key];
              const e = ed[key];
              if (r.refusedInEditor || r.refusedAtRun) return;
              problems.push(
                `${bug}: ${what}: the editor saved it ("${e.message}"), and the 5 mm test ${r.name} ` +
                  `${r.end ? `ended with "${r.end.msg}" ${r.end.afterMs} ms after the start` : 'never ended'} after ` +
                  `${fmt(r.moved, 4)} mm; the machine holds ${key === 'disp' ? `maxDisplacement ${r.held?.maxDisplacement} mm` : `maxForce ${r.held?.maxForce} N`}`,
              );
            };
            tell('disp', 'Max displacement 4295 mm (LIB_UTILITY_MM_TO_NM(4295) wraps 32 bits)', 'BUG-51');
            tell('force', "Max force 4,294,968 N (the app's codec sends Math.round(N*1000)>>>0, which wraps)", 'BUG-51');
            H.assert(problems.length === 0, problems.join('; '));
            return `refused: ${JSON.stringify(l24)}`;
          });

          // ── TEST-32 ──  Zero length at Machine 0, then Sample +5; a sine (A=1, f=0.2) as the only move.
          await H.zeroLength(page);
          await jog(page, H, 5, 5);
          const Ls = await liveMedian(page, 300);
          await selectProfiles(page, 'XR-S', 'XR-WOld');
          const oldBox = ((await page.getByTestId('legacy-profile').textContent().catch(() => '')) ?? '').trim();
          const oldRunDisabled = await page.getByTestId('run-test').isDisabled();
          await selectProfiles(page, 'XR-S', 'XR-W');
          const text = await previewText(page);
          const lines = text.split('\n').map((l) => l.replace(/\s*;.*$/, '').trim()).filter((l) => /^G/.test(l));
          // The Preview chart is drawn from where the sample starts (the
          // runner plans with generateTestGcode(profile, startExtensionMm)).
          const chart = await page.evaluate(async ({ profile, start }) => {
            const { generateTestGcode } = await import('/src/domain/testProfile.ts');
            const g = generateTestGcode(profile, start);
            return { min: Math.min(...g.distance), max: Math.max(...g.distance) };
          }, { start: Ls.samplePosition, profile: { name: 'XR-W', description: '', sets: [set('Set', 1, [sine(1, 0.2)])], sampleProfile: XR_S } });
          await guardStart(page, { key: 't32', field: 'samplePosition', lo: Ls.samplePosition - 3, hi: Ls.samplePosition + 4 });
          await recStart(page, 't32');
          const base32 = await maxNotificationId(page);
          const run = await startRun(page);
          const end = run.started ? await awaitNotification(page, base32, END_RE, 30_000) : null;
          await awaitStill(page);
          const rows = await recStop(page, 't32');
          const trip = await guardStop(page, 't32');
          await awaitMachineIdle(page);
          const rest = (await liveMedian(page, 300)).samplePosition;
          const sp = span(rows, 'sp');
          const sPos = span(rows, 'sp');
          await v.check('HIL-TEST-32', () => {
            const problems = [];
            if (!/uses "absoluteOrRelative"/.test(oldBox) || !oldRunDisabled) {
              problems.push(`a relative waveform (absoluteOrRelative + distance) was not refused: box '${oldBox}', Run disabled ${oldRunDisabled}`);
            }
            if (JSON.stringify(lines) !== JSON.stringify(['G90', 'G123 A1 F0.2 C1 W0', 'G122'])) problems.push(`G-code ${JSON.stringify(lines)} (want G90 | G123 A1 F0.2 C1 W0 | G122)`);
            const s0 = Ls.samplePosition;
            if (!(Math.abs(chart.min - s0) < 0.001 && Math.abs(chart.max - (s0 + 2)) < 0.01)) {
              problems.push(`the Preview chart spans ${fmt(chart.min)}..${fmt(chart.max)} (want ${fmt(s0)}..${fmt(s0 + 2)}: from where the sample is)`);
            }
            const okSwing = Math.abs(sPos.min - s0) <= 0.01 && Math.abs(sPos.max - (s0 + 2)) <= 0.05 && Math.abs(rest - s0) <= 0.01;
            if (!okSwing) problems.push(`started at Sample ${fmt(s0)}; the target swept ${fmt(sp.min)}..${fmt(sp.max)} and came to rest at ${fmt(rest)} (want ${fmt(s0)}..${fmt(s0 + 2)}, rest at ${fmt(s0)})`);
            if (end?.msg !== COMPLETE) problems.push(`the run ended "${end?.msg ?? run.error}"`);
            if (trip) problems.push(`the guard STOPped it at ${fmt(trip.value)}`);
            H.assert(problems.length === 0, problems.join('; '));
            return `old relative wave refused ('${oldBox.slice(0, 60)}…'); G-code ${lines.join(' | ')}; from Sample ${fmt(s0)} it swung ${fmt(sPos.min)}..${fmt(sPos.max)} ` +
              `and rested at ${fmt(rest)} (no move to 0); the Preview chart draws ${fmt(chart.min)}..${fmt(chart.max)}, from where the sample is`;
          });
        });
      },
    },

    // ────────────────────────────────────────────────────────────────────
    {
      id: 'HIL-EXTRAS-RUNS-4',
      name: 'No approach move to a waveform; a manual_move carrying G123; 1,000,000 executions',
      async run() {
        const v = verdictBook(H, 'HIL-EXTRAS-RUNS-4', ['HIL-TEST-34', 'HIL-PROTO-10', 'HIL-TEST-33']);
        const APP = { name: 'XR-APP', moves: [lin(10, 5), sine(0.5, 0.2)] };
        await onMachine(H, v, async (page) => {
          await seed(page, { samples: [XR_S], motions: [APP] });

          // ── TEST-34 ──
          await zeroLength(page, H);
          const start34 = (await liveMedian(page, 300)).samplePosition;
          await selectProfiles(page, 'XR-S', 'XR-APP');
          const text = await previewText(page);
          const lines = text.split('\n').map((l) => l.replace(/\s*;.*$/, '').trim()).filter((l) => /^G/.test(l));
          // Planned from where the sample starts, as the runner plans it.
          const previewS = await page.evaluate(
            async ({ profile, start }) => {
              const { generateTestGcode } = await import('/src/domain/testProfile.ts');
              const g = generateTestGcode(profile, start);
              return g.time[g.time.length - 1];
            },
            { start: start34, profile: { name: APP.name, description: '', sets: [{ name: 'Set', executions: 1, moves: APP.moves }], sampleProfile: XR_S } },
          );
          await guardStart(page, { key: 't34', field: 'samplePosition', lo: -3, hi: 13 });
          const base34 = await maxNotificationId(page);
          const run = await startRun(page);
          const t0 = Date.now();
          let wd = null;
          let reach = null;
          let end = null;
          while (Date.now() - t0 < 45_000 && run.started) {
            const s = await live(page);
            const atS = (Date.now() - t0) / 1000;
            const msg = await runnerMessage(page);
            if (!wd && /has run ~\d+s/.test(msg)) wd = { atS, msg, pos: s?.samplePosition };
            if (!reach && s && s.samplePosition > 9.99) reach = atS;
            end = end ?? (await notificationsSince(page, base34)).find((n) => END_RE.test(n.msg)) ?? null;
            if (end && atS > 2) break;
            await waitPageTime(page, 200);
          }
          const doneAt = (Date.now() - t0) / 1000;
          await awaitStill(page);
          const trip34 = await guardStop(page, 't34');
          await awaitMachineIdle(page).catch(() => {});
          await v.check('HIL-TEST-34', () => {
            H.assert(run.started, `the run was refused: ${run.error}`);
            const problems = [];
            if (JSON.stringify(lines) !== JSON.stringify(['G90', 'G1 X10 F5', 'G123 A0.5 F0.2 C1 W0', 'G122'])) {
              problems.push(`the program is ${JSON.stringify(lines)} (want G90 | G1 X10 F5 | G123 A0.5 F0.2 C1 W0 | G122: the author's move at its own 5 mm/s, no ramp)`);
            }
            if (Math.abs(previewS - 7) > 0.05) problems.push(`the preview's time axis ends at ${fmt(previewS, 2)} s (want 10 mm / 5 mm/s + one 5 s cycle = 7 s)`);
            if (wd) problems.push(`the stuck-run text "${wd.msg}" appeared ${fmt(wd.atS, 1)} s after Run`);
            if (end?.msg !== COMPLETE) problems.push(`the run ended "${end?.msg ?? 'never'}"`);
            if (trip34) problems.push(`the guard STOPped it at ${fmt(trip34.value)}`);
            H.assert(problems.length === 0, problems.join('; '));
            return `program ${lines.join(' | ')} (no ramp at the wave's peak speed); preview ${fmt(previewS, 2)} s counts the positioning move; ` +
              `reached 10 mm ${fmt(reach, 1)} s after Run, '${end.msg}' after ${fmt(doneAt, 1)} s, no stuck-run message`;
          });

          // ── PROTO-10 ──  raw manual_move frames carrying G123.
          await gotoControl(page);
          await enableMotion(page);
          await H.awaitRest(page);
          await installRaw(page);
          const motionOn = async () => (await storeState(page)).machineState?.motionEnabled;
          const trial = async (key, frames, watchMs) => {
            const P = await liveMedian(page, 300);
            await guardStart(page, { key, field: 'machinePosition', lo: P.machinePosition - 3, hi: P.machinePosition + 3 });
            const base = await maxNotificationId(page);
            await recStart(page, key);
            const raw = await sendRaw(page, frames, 3000);
            await waitPageTime(page, watchMs);
            const rows = await recStop(page, key);
            const trip = await guardStop(page, key);
            const mp = span(rows, 'mp');
            const st = span(rows, 'set');
            return {
              replies: raw.results.map((r) => `${r.reply}@${r.ms}ms`),
              from: P.machinePosition,
              dev: Math.max(mp.max - P.machinePosition, P.machinePosition - mp.min),
              setDev: Math.max(st.max - P.machineSetpoint, P.machineSetpoint - st.min),
              mp,
              trip,
              notes: (await notificationsSince(page, base)).map((n) => n.msg),
            };
          };
          const G123 = { cmd: 'MSG_WRITE_MANUAL_MOVE', enc: 'Move', value: { g: 123, x: 0, f: 0, p: 0 } };
          const t1 = await trial('p10a', [G123], 5000);
          console.log(`    [PROTO-10 bare] ${JSON.stringify(t1)}`);
          if (!(await motionOn())) await enableMotion(page);
          const J0 = await liveMedian(page, 200);
          const jogOk = await page.evaluate(async () => {
            const { deviceClient } = await import('/src/device/session.ts');
            return (await deviceClient.manualMove(0.5, 2)).outcome === 'accepted';
          });
          await waitPageTime(page, 800);
          await awaitStill(page, { timeoutMs: 6000 });
          const J1 = await liveMedian(page, 200);
          if (!(await motionOn())) await enableMotion(page);
          // Primed: a test_waveform frame (its handler fills a move's wave fields on
          // the same cog's stack), then the bare G123 manual_move straight after it.
          // Protocol 5: the waveform names program position 0 ahead of its record.
          const PRIME = { shape: 0, amplitude: 1, frequency: 0.25, cycles: 1, dwellHigh: 0, dwellLow: 0, skewPerMille: 500, endFrequency: 0 };
          const t2 = await trial('p10b', [{ cmd: 'MSG_WRITE_TEST_WAVEFORM', enc: 'WaveformMove', position: 0, value: PRIME }, G123], 7000);
          console.log(`    [PROTO-10 primed] ${JSON.stringify(t2)}`);
          await v.check('HIL-PROTO-10', () => {
            const problems = [];
            const judge = (label, t, i) => {
              const reply = t.replies[i];
              if (t.dev > 0.05 || t.setDev > 0.05) {
                problems.push(
                  `${label}: the Move frame with g=G123 was ${reply} and the axis moved ${fmt(t.mp.min - t.from, 3)}..${fmt(t.mp.max - t.from, 3)} mm ` +
                    `about ${fmt(t.from)}${t.trip ? ` (guard STOPped it at ${fmt(t.trip.value)})` : ''}`,
                );
              }
            };
            judge('bare G123', t1, 0);
            judge(`G123 right after a test_waveform (A ${PRIME.amplitude} mm, f ${PRIME.frequency} Hz, ${t2.replies[0]})`, t2, 1);
            const jogged = J1.machinePosition - J0.machinePosition;
            if (!jogOk || Math.abs(jogged - 0.5) > 0.05) problems.push(`a 0.5 mm jog after the bare G123 moved ${fmt(jogged, 4)} mm (ack ${jogOk})`);
            H.assert(problems.length === 0, `${problems.join('; ')}. The manual_move handler fills only g/x/f/p of a stack app_motion_move_t and app_motion starts a G123 from its wave fields`);
            return (
              `bare G123 manual_move ${t1.replies[0]}, axis within ${fmt(t1.dev * 1000, 1)} um for 5 s; primed (test_waveform ` +
              `${t2.replies[0]}, G123 ${t2.replies[1]}) within ${fmt(t2.dev * 1000, 1)} um for 7 s; a jog after moved ${fmt(jogged, 4)} mm` +
              (t1.replies[0].startsWith('ack') ? '. ACKed rather than NACKed: accepted and refused or zero-amplitude downstream' : '')
            );
          });

          // ── TEST-33 ──  author a set of 1,000,000 executions in the editor.
          await page.goto(`${APP_URL}#/about`);
          await page.goto(`${APP_URL}#/create`);
          const panel = page.locator('.panel').filter({ has: page.getByRole('heading', { name: 'Motion profile', exact: true }) });
          await panel.waitFor({ timeout: DEVICE_WAIT_MS });
          await panel.locator('label.field', { hasText: /^\s*Name/ }).locator('input').first().fill('XR-1M');
          const typeInto = async (loc, t) => {
            await loc.click();
            await page.keyboard.press('ControlOrMeta+A');
            await page.keyboard.type(t);
          };
          await typeInto(panel.locator('label.field', { hasText: 'Executions' }).locator('input'), '1000000');
          await panel.locator('.move-row select').first().selectOption('dwell');
          await typeInto(panel.locator('.move-row label.field', { hasText: 'Time (ms)' }).locator('input'), '1');
          await press(page.getByTestId('save-motion-profile'));
          const said = page.getByTestId('create-message');
          await said.waitFor({ timeout: DEVICE_WAIT_MS });
          const savedMsg = ((await said.textContent()) ?? '').trim();
          const editorText = (await panel.innerText()).replace(/\s+/g, ' ');
          const warnedInEditor = /too many|too large|maximum|exceed|warning|limit/i.test(editorText);
          const savedExec = await page.evaluate(async (dirName) => {
            try {
              const root = await navigator.storage.getDirectory();
              const d = await (await root.getDirectoryHandle(dirName)).getDirectoryHandle('motionProfiles');
              for await (const [, h] of d.entries()) {
                const j = JSON.parse(await (await h.getFile()).text());
                if (j.name === 'XR-1M') return j.profile.sets[0].executions;
              }
              return '(not found)';
            } catch (e) {
              return `(${e?.name ?? e})`;
            }
          }, OPFS_DIR);
          const savedId = await page.evaluate(async () => {
            const { dataStore } = await import('/src/storage/DataStore.ts');
            return (await dataStore.getMotionProfiles()).find((m) => m.name === 'XR-1M')?.id ?? null;
          });
          await gotoControl(page, { remount: true });
          const runner = runnerPanel(page);
          await runner.locator('select').nth(0).selectOption('s-XR-S');
          await runner.locator('select').nth(1).locator(`option[value="${savedId}"]`).waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
          await runner.locator('select').nth(1).selectOption(savedId);
          let crashed = null;
          page.on('crash', () => {
            crashed = Date.now();
          });
          await page.evaluate(() => {
            const x = { maxGap: 0, last: performance.now(), gaps: [], clicks: [], longtasks: [] };
            window.__xr33 = x;
            x.hb = setInterval(() => {
              const now = performance.now();
              const g = now - x.last;
              if (g > x.maxGap) x.maxGap = g;
              if (g > 100) x.gaps.push([Math.round(x.last), Math.round(g)]);
              x.last = now;
            }, 10);
            try {
              new PerformanceObserver((list) => {
                for (const e of list.getEntries()) x.longtasks.push([Math.round(e.startTime), Math.round(e.duration)]);
              }).observe({ type: 'longtask' });
            } catch {
              /* no longtask support */
            }
            const rec = (kind) => (e) => {
              const t = e.target;
              x.clicks.push({ kind, at: Math.round(performance.now()), ts: Math.round(e.timeStamp), target: t?.dataset?.testid || String(t?.className || t?.tagName) });
            };
            document.addEventListener('mousedown', rec('mousedown'), true);
            document.addEventListener('click', rec('click'), true);
          });
          const box = await page.getByTestId('estop').boundingBox();
          await page.evaluate(() => {
            setTimeout(() => {
              const btn = [...document.querySelectorAll('.panel button')].find((b) => b.textContent.trim() === 'Preview G-code');
              window.__xr33.previewAt = performance.now();
              btn.click();
              window.__xr33.previewReturnedAt = performance.now();
              // The program as Preview first shows it, before STOP or Escape can close it.
              const grab = (tries) => {
                const pre = document.querySelector('.modal pre');
                if (pre) window.__xr33.pre = pre.textContent ?? '';
                else if (tries > 0) setTimeout(() => grab(tries - 1), 10);
              };
              grab(200);
            }, 0);
          });
          await sleep(150);
          const tSend = Date.now();
          const clickRes = await Promise.race([
            page.mouse.click(box.x + box.width / 2, box.y + box.height / 2).then(
              () => 'delivered',
              (e) => `error: ${e.message}`,
            ),
            sleep(120_000).then(() => 'no answer in 120 s'),
          ]);
          const hostClickMs = Date.now() - tSend;
          const x = await Promise.race([
            page
              .evaluate(() => {
                const r = window.__xr33;
                clearInterval(r.hb);
                return {
                  maxGap: Math.round(r.maxGap),
                  gaps: r.gaps.slice(0, 5),
                  longtasks: r.longtasks.slice(0, 5),
                  clicks: r.clicks,
                  previewAt: Math.round(r.previewAt ?? NaN),
                  previewReturnedAt: Math.round(r.previewReturnedAt ?? NaN),
                  modalOpen: Boolean(document.querySelector('.modal')),
                  preLines: (r.pre ?? '').split('\n').length,
                  preHead: (r.pre ?? '').split('\n').slice(0, 14),
                  compact: (() => {
                    const lines = (r.pre ?? '').split('\n');
                    return lines.includes('O1 REPEAT [1000000]') && lines.filter((l) => l.startsWith('G4 ')).length === 1 && lines.length < 50;
                  })(),
                };
              })
              .catch((e) => ({ error: e.message })),
            sleep(60_000).then(() => ({ error: 'the page did not answer within 60 s' })),
          ]);
          const estopLogged = crashed
            ? []
            : (await H.appLogEntries(page).catch(() => [])).filter((e) => e.tag === 'estop' || e.tag === 'estop-result').map((e) => e.tag);
          console.log(`    [TEST-33] saved "${savedMsg}" executions ${savedExec}; click ${clickRes} after ${hostClickMs} ms; ${JSON.stringify(x)}; estop log ${JSON.stringify(estopLogged)}`);
          keepArtifact('HIL-EXTRAS-RUNS-4-test33.json', JSON.stringify({ savedMsg, savedExec, clickRes, hostClickMs, x, estopLogged, crashed }, null, 1));
          await page.keyboard.press('Escape').catch(() => {});
          await v.check('HIL-TEST-33', () => {
            const problems = [];
            if (savedExec !== 1000000) problems.push(`the editor did not save Executions 1,000,000 (saved ${JSON.stringify(savedExec)}, "${savedMsg}")`);
            if (warnedInEditor) problems.push(`the editor warned about a million executions: "${editorText.slice(0, 300)}"`);
            if (!x.compact) problems.push(`Preview did not show the dwell once in an 'O1 REPEAT [1000000]' block (${x.preLines} lines; ${JSON.stringify(x.preHead)})`);
            if (crashed) problems.push('the tab crashed while generating/rendering the preview');
            if (x.error) problems.push(`after Preview the page ${x.error}`);
            const stopPress = (x.clicks ?? []).find((c) => c.kind === 'mousedown' && c.ts >= (x.previewAt ?? 0));
            const stopClick = (x.clicks ?? []).find((c) => c.kind === 'click' && c.ts >= (stopPress?.ts ?? Infinity));
            if (Number.isFinite(x.maxGap) && x.maxGap > 200) {
              problems.push(
                `BUG-40: Preview G-code froze the main thread for ${x.maxGap} ms (longest heartbeat gap; long tasks ${JSON.stringify(x.longtasks)}), ` +
                  `so no click handler, STOP's included, could run within 200 ms: a press on STOP sent 150 ms after Preview was ` +
                  `handled ${stopPress ? `${stopPress.at - stopPress.ts} ms after its timestamp, on '${stopPress.target}'` : 'never'}` +
                  `${stopClick ? ` (its click on '${stopClick.target}')` : ' (no click followed)'}; STOP's handler ${estopLogged.length ? 'ran' : 'never ran'}` +
                  `${stopPress?.target === 'modal-overlay' ? ' — BUG-29: by then the preview modal had opened over the status bar, so the press closed the modal instead' : ''}`,
              );
            }
            H.assert(problems.length === 0, problems.join('; '));
            return `saved, previewed in ${x.preLines} lines with 'O1 REPEAT [1000000]', page responsive (max gap ${x.maxGap} ms)`;
          });
        });
      },
    },

    // ────────────────────────────────────────────────────────────────────
    {
      id: 'HIL-EXTRAS-RUNS-5',
      name: 'Reconnecting to a machine still testing; Home and the zero offsets',
      async run() {
        const v = verdictBook(H, 'HIL-EXTRAS-RUNS-5', ['HIL-TEST-30', 'HIL-HOME-04']);
        v.blocked(
          'HIL-HOME-04',
          "the bench has no upper endstop: wire a switch (or a second board's GPIO) to the upper endstop input P19 so Home " +
            'finds it, then on Control jog to Machine 7 mm, press Zero length, press Home, and read __madLive samplePosition / ' +
            'machinePosition after homing — expected: Sample Position re-zeroed (or a notice that the zero is stale). The code ' +
            '(homing rewrites the encoder to Jaw Offset and backs off by Homing Offset; the gauge length is kept) predicts ' +
            'Sample Position = 25 + 5 - 7 = 23 mm on the bench profile, and every later absolute target shifted by it. Here Home ' +
            'runs Position Max down to an absent switch and fails (BUG-8), never reaching that code',
        );
        await onMachine(H, v, async (page) => {
          await seed(page, { samples: [XR_S], motions: [{ name: 'XR-25S', moves: [lin(25, 1)] }] });
          await zeroLength(page, H);
          await selectProfiles(page, 'XR-S', 'XR-25S');
          const base = await maxNotificationId(page);
          const run = await startRun(page);
          if (!run.started) throw new Error(`the run was refused: ${run.error}`);
          const t0 = Date.now();
          let sawRunning = false;
          for (let i = 0; i < 40 && !sawRunning; i += 1) {
            sawRunning = (await storeState(page)).machineState?.testRunning === true;
            if (!sawRunning) await waitPageTime(page, 150);
          }
          await gotoRuns(page);
          const wait = async (ms) => {
            const left = t0 + ms - Date.now();
            if (left > 0) await waitPageTime(page, left);
          };
          await wait(5000);
          const before = await live(page);
          await dropLink(page);
          await page.locator('.dot.disconnected').waitFor({ timeout: 5000 });
          const statusDropped = await runStatus(page, run.name);
          await wait(10_000);
          const atReconnect = Date.now();
          await H.clickReconnect(page);
          const watch = await page.evaluate(
            async ({ name }) => {
              const { useStore } = await import('/src/store/useStore.ts');
              const { dataStore } = await import('/src/storage/DataStore.ts');
              const t = performance.now();
              const out = { completedAtMs: null, firstStateAtMs: null, firstState: null, stateAtCompleted: null, posAtCompleted: null, rows: [] };
              while (performance.now() - t < 3000) {
                const ms = Math.round(performance.now() - t);
                const row = [...document.querySelectorAll('tbody tr')].find((tr) => tr.querySelector('td')?.textContent.trim() === name);
                const badge = row?.querySelector('.badge')?.textContent.trim() ?? '';
                const rec = (await dataStore.getTestRun(name))?.status ?? '';
                const st = useStore.getState().machineState;
                const s = globalThis.__madLive?.latest();
                if (st && out.firstStateAtMs === null) {
                  out.firstStateAtMs = ms;
                  out.firstState = { testRunning: st.testRunning, motionEnabled: st.motionEnabled };
                }
                if ((badge === 'completed' || rec === 'completed') && out.completedAtMs === null) {
                  out.completedAtMs = ms;
                  out.stateAtCompleted = st ? { testRunning: st.testRunning } : null;
                  out.posAtCompleted = s?.machinePosition ?? null;
                }
                if (ms % 500 < 60) out.rows.push([ms, badge, rec]);
                await new Promise((r) => setTimeout(r, 50));
              }
              return out;
            },
            { name: run.name },
          );
          const afterRe = await live(page);
          const statusAfter = await runStatus(page, run.name);
          const end = await awaitNotification(page, base, END_RE, 25_000);
          await awaitMachineIdle(page).catch(() => {});
          const statusEnd = await awaitStatus(page, run.name, 'completed', 5000);
          const badgeEnd = ((await page.locator('tbody tr', { has: page.locator('td:first-child', { hasText: new RegExp(`^${run.name}$`) }) }).locator('.badge').first().textContent().catch(() => '')) ?? '').trim();
          console.log(
            `    [TEST-30] run ${run.name}: sawRunning ${sawRunning}; at the drop ${fmt(before?.machinePosition)} mm, row '${statusDropped}'; ` +
              `reconnect ${((Date.now() - atReconnect) / 1000).toFixed(1)} s ago; ${JSON.stringify(watch)}; ` +
              `end "${end?.msg}", row '${statusEnd}' / '${badgeEnd}'`,
          );
          await v.check('HIL-TEST-30', () => {
            H.assert(sawRunning, 'premise: the app never saw the test running before the drop');
            H.assert(
              afterRe && before && afterRe.machinePosition > before.machinePosition + 3,
              `premise: the machine did not keep running through the drop (${fmt(before?.machinePosition)} → ${fmt(afterRe?.machinePosition)} mm; the firmware said "${end?.msg}")`,
            );
            const problems = [];
            const stillRunning = watch.stateAtCompleted?.testRunning === true || (watch.stateAtCompleted === null && watch.firstState?.testRunning === true);
            if (watch.completedAtMs !== null && (stillRunning || watch.firstStateAtMs === null || watch.completedAtMs < watch.firstStateAtMs)) {
              problems.push(`BUG-21: the row read 'completed' ${watch.completedAtMs} ms after Reconnect, before the machine said the test was idle (first state frame at ${watch.firstStateAtMs} ms, testRunning ${watch.firstState?.testRunning})`);
            }
            if (statusAfter !== 'running') problems.push(`3 s after Reconnect, with the test still running, the row reads '${statusAfter}' (want 'running')`);
            if (statusEnd !== 'completed' || badgeEnd !== 'completed') problems.push(`after the machine went idle ("${end?.msg}") the row reads '${statusEnd}' / '${badgeEnd}' (want 'completed')`);
            H.assert(problems.length === 0, `Reconnect without a reset ${fmt((atReconnect - t0) / 1000, 1)} s into a 25 s test: ${problems.join('; ')}`);
            return `row stayed 'running' through the drop and for 3 s after Reconnect (first state frame ${watch.firstStateAtMs} ms after, testRunning ${watch.firstState?.testRunning}; ` +
              `the carriage went on ${fmt(before.machinePosition)} → ${fmt(afterRe.machinePosition)} mm), then 'completed' at the real end ("${end?.msg}")`;
          });
        });
      },
    },

    // ────────────────────────────────────────────────────────────────────
    {
      id: 'HIL-EXTRAS-RUNS-6',
      name: 'A reset right after the profile save; recorded force outside the wire range',
      opensProgrammingPort: true,
      async run() {
        const v = verdictBook(H, 'HIL-EXTRAS-RUNS-6', ['HIL-CFG-14', 'HIL-REC-19']);
        const bench = H.machine().config;
        await onMachine(H, v, async (page) => {
          const readCfg = async () => {
            for (let i = 0; i < 12; i += 1) {
              try {
                const c = await within(page.evaluate(async () => {
                  const { deviceClient } = await import('/src/device/session.ts');
                  return deviceClient.readMachineConfiguration();
                }), 6000, 'readMachineConfiguration');
                if (c) return c;
              } catch {
                /* rebooting */
              }
              await waitPageTime(page, 500);
            }
            return null;
          };
          const isBench = (c) => c && profileDiff({ ...bench, Name: c.Name }, c).length === 0;
          // The raw writes above open the Reboot needed prompt (on the ACK and on the firmware's
          // 'saved' notice), which covers Settings: answer it before any UI write.
          const clearPrompt = () => H.dismissRebootPrompt(page, { quietMs: 800 }).catch(() => 0);
          // A profile write, then the app's own reboot (useStore.rebootMachine),
          // not the Reboot needed prompt: a prompt that had already closed made
          // the restore throw, and that hid every CFG-14 result (retest try 10).
          const writeAndReboot = async (profile, what) => {
            await clearPrompt();
            await within(writeProfile(page, profile, { reboot: false }), 120_000, `writeProfile (${what})`);
            // The save ACK comes when the write is queued, not when it is on the card.
            await waitPageTime(page, 2000);
            await clearPrompt();
            await within(H.reboot(page), 90_000, `the app's reboot after ${what}`);
          };
          const restore = async () => {
            await clearPrompt();
            const now = await readCfg();
            if (!now || profileDiff(bench, now).length) await writeAndReboot(bench, 'the bench profile');
            const back = await readCfg();
            if (!back || profileDiff(bench, back).length) throw new Error(`the bench profile did not come back: ${JSON.stringify(back)}`);
          };
          try {
            // ── CFG-14 ──  Every try's result is printed and judged even when a later try throws.
            const results = [];
            let cfg14Error = null;
            try {
              let prev = await readCfg();
              H.assert(isBench(prev), `premise: the machine does not run the bench profile (${JSON.stringify(prev)})`);
              const classify = (got, next, old) => {
                if (!got) return 'unreadable';
                if (profileDiff(next, got).length === 0) return 'new';
                if (profileDiff(old, got).length === 0) return 'old';
                return 'other';
              };
              // Five delays, each through the reboot command (which restarts 100 ms after its ACK) and a J1 reset.
              const plan = [];
              for (const d of [0, 20, 50, 100, 200]) plan.push({ via: 'command', d }, { via: 'j1', d });
              for (let i = 0; i < plan.length && isBench(prev); i += 1) {
                const { via, d } = plan[i];
                const next = { ...prev, Name: `HIL-RST${i}` };
                console.log(`    [CFG-14] try ${i + 1}: ${via} ${d} ms after the ACK`);
                const marker = await within(H.armBootMarker(page), 10_000, 'armBootMarker');
                const r = await within(page.evaluate(
                  async ({ cfg, d, via }) => {
                    const { deviceClient } = await import('/src/device/session.ts');
                    const t0 = performance.now();
                    const ok = (await deviceClient.writeMachineConfiguration(cfg)).outcome === 'accepted';
                    const ack = performance.now();
                    if (via === 'command') {
                      if (d) await new Promise((res) => setTimeout(res, d));
                      const rebootAt = performance.now();
                      const acked = await deviceClient.reboot().then((res) => res.outcome === 'accepted', () => false);
                      return { ok, ackMs: Math.round(ack - t0), commandAfterAckMs: Math.round(rebootAt - ack), acked };
                    }
                    return { ok, ackMs: Math.round(ack - t0), ackAt: performance.timeOrigin + ack };
                  },
                  { cfg: next, d, via },
                ), 15_000, 'the write and the reboot command');
                let j1 = null;
                if (via === 'j1') {
                  const pageNowMs = await page.evaluate(() => performance.timeOrigin + performance.now());
                  const lag = pageNowMs - r.ackAt;
                  if (d > lag) await sleep(d - lag);
                  const tReset = await page.evaluate(() => performance.timeOrigin + performance.now());
                  j1 = await within(H.j1Reset({ captureMs: 6000 }), 20_000, 'j1Reset');
                  r.resetAfterAckMs = Math.round(tReset - r.ackAt);
                  r.bootLine = j1.bootLine;
                } else {
                  r.resetAfterAckMs = r.commandAfterAckMs + 100;
                }
                let booted = null;
                try {
                  booted = await within(H.awaitBooted(page, { reconnect: true, marker: marker.marker }), 45_000, 'awaitBooted');
                } catch (err) {
                  booted = { error: err.message };
                }
                await waitPageTime(page, 500);
                let got = await readCfg();
                let kind = classify(got, next, prev);
                let firstRead;
                if (kind !== 'new' && kind !== 'old') {
                  firstRead = got?.Name ?? null;
                  await waitPageTime(page, 2500);
                  got = await readCfg();
                  kind = classify(got, next, prev);
                }
                const diff = got ? profileDiff(next, got).map((k) => `${k}=${JSON.stringify(got[k])}`) : [];
                results.push({ how: `${via === 'j1' ? 'J1 reset' : 'reboot command'} ${d} ms after the ACK`, ...r, booted: booted?.error ?? 'ok', kind, name: got?.Name, firstRead, diff: kind === 'other' ? diff : undefined });
                if (kind === 'new' || kind === 'old') prev = got;
                else break;
              }
              // The user's way: Write to device, and 'Reboot now' the moment the prompt renders.
              for (let j = 0; j < 2 && isBench(prev) && !results.some((r) => r.kind === 'other'); j += 1) {
                await page.goto(`${APP_URL}#/about`);
                await page.goto(`${APP_URL}#/settings`);
                const nameInput = page.locator('label.field', { hasText: /^\s*Name/ }).locator('input').first();
                await nameInput.waitFor({ timeout: DEVICE_WAIT_MS });
                // The raw tries above leave the Reboot needed prompt open over Settings
                // (on each ACK and on the firmware's 'saved' notice): answer it first.
                await clearPrompt();
                const overlay = page.locator('.modal-overlay');
                if (await overlay.count()) {
                  throw new Error(`a dialog still covers Settings: ${JSON.stringify(((await overlay.first().innerText()) ?? '').slice(0, 160))}`);
                }
                await waitPageTime(page, 600);
                const next = { ...prev, Name: `HIL-RSTu${j}` };
                await nameInput.fill(next.Name);
                const marker = await within(H.armBootMarker(page), 10_000, 'armBootMarker');
                await page.evaluate(() => {
                  // Press 'Reboot now' in the same tick the prompt renders.
                  const obs = new MutationObserver(() => {
                    const b = document.querySelector('[data-testid="reboot-now"]');
                    if (b && !b.disabled) {
                      window.__rebootPressedAt = performance.now();
                      obs.disconnect();
                      b.click();
                    }
                  });
                  obs.observe(document.body, { subtree: true, childList: true, attributes: true });
                });
                const tWrite = await page.evaluate(() => performance.now());
                await press(page.getByTestId('save-machine-config'));
                let booted = null;
                try {
                  // 'Reboot now' sends the reboot, then disconnects and reconnects 2 s later.
                  await page.waitForFunction(() => window.__rebootPressedAt !== undefined, null, { timeout: 10_000, polling: 20 });
                  await page.locator('.dot.connected').waitFor({ state: 'detached', timeout: 10_000 });
                  booted = await within(H.awaitBooted(page, { marker: marker.marker, timeoutMs: 30_000 }), 45_000, 'awaitBooted');
                  await H.dismissRebootPrompt(page, { quietMs: 800 });
                } catch (err) {
                  booted = { error: err.message };
                }
                const pressedAfter = await page.evaluate((t) => (window.__rebootPressedAt ? Math.round(window.__rebootPressedAt - t) : null), tWrite);
                await waitPageTime(page, 500);
                const got = await readCfg();
                const kind = classify(got, next, prev);
                const diff = got ? profileDiff(next, got).map((k) => `${k}=${JSON.stringify(got[k])}`) : [];
                results.push({ how: "Write to device → 'Reboot now' at once", pressedAfterWriteMs: pressedAfter, booted: booted?.error ?? 'ok', kind, name: got?.Name, diff: kind === 'other' ? diff : undefined });
                if (kind === 'new' || kind === 'old') prev = got;
                else break;
              }
            } catch (err) {
              cfg14Error = err;
              console.log(`    [CFG-14] stopped after ${results.length} tr${results.length === 1 ? 'y' : 'ies'}: ${err.message}`);
            }
            console.log(`    [CFG-14] ${JSON.stringify(results)}`);
            await v.check('HIL-CFG-14', () => {
              const bad = results.filter((r) => r.kind !== 'new' && r.kind !== 'old');
              const noBoot = results.filter((r) => r.booted !== 'ok');
              const sofar = results.map((r) => `${r.how}: ${r.kind} '${r.name}'`).join('; ');
              H.assert(
                bad.length === 0,
                `BUG-12: a reset right after the save's ACK booted a profile that is neither the old nor the new one: ${JSON.stringify(bad)} ` +
                  `(all: ${sofar}). The ACK goes out before the save and the LOGGER cog truncates ` +
                  "profile.bin ('wb') before writing it; #344's prompt makes the risky path one click (RebootPrompt.tsx)",
              );
              H.assert(!cfg14Error, `not every reset was tried: stopped after ${results.length} with "${cfg14Error?.message}"; results so far: ${sofar || 'none'}`);
              H.assert(noBoot.length === 0, `premise: ${noBoot.length} reset(s) not proved by the boot fingerprint: ${JSON.stringify(noBoot)}`);
              H.assert(
                bad.length === 0,
                `BUG-12: a reset right after the save's ACK booted a profile that is neither the old nor the new one: ${JSON.stringify(bad)} ` +
                  `(all: ${results.map((r) => `${r.how}: ${r.kind}`).join('; ')}). The ACK goes out before the save and the LOGGER cog truncates ` +
                  "profile.bin ('wb') before writing it; #344's prompt makes the risky path one click (RebootPrompt.tsx)",
              );
              return results.map((r) => `${r.how}${r.resetAfterAckMs !== undefined ? ` (reset ${r.resetAfterAckMs} ms after the ACK)` : ` (Reboot now pressed ${r.pressedAfterWriteMs} ms after Write)`}: ${r.kind} '${r.name}'`).join('; ');
            });

            // ── REC-19 ──  Load Cell Capacity x K: the at-rest force reads well past 100 N, and is recorded as it reads.
            // Judged whatever CFG-14 did: a failure on the way is REC-19's own 'not reached'.
            try {
              await restore();
              const base = await liveMedian(page, 800);
              const K = Math.max(200, Math.ceil(200 / Math.max(0.01, Math.abs(base.machineForce))));
              const trueF = base.machineForce * K;
              if (Math.abs(trueF) < 120 || Math.abs(base.machineForce) < 0.05) {
                v.benchLimit('HIL-REC-19', `the load cell reads ${fmt(base.machineForce)} N at rest, too close to 0 to scale past 100 N`);
              } else {
                await clearPrompt();
                await writeAndReboot({ ...bench, 'Load Cell Capacity (N)': bench['Load Cell Capacity (N)'] * K }, 'Load Cell Capacity x K');
                const scaled = await liveMedian(page, 800);
                const s0 = await sampleNow(page);
                await seed(page, { samples: [sampleProfile('XR-BIG', { maxForce: 10000 })], motions: [{ name: 'XR-PLUS3', moves: [lin(s0 + 3, 1)] }] });
                await selectProfiles(page, 'XR-BIG', 'XR-PLUS3');
                const bRun = await maxNotificationId(page);
                const run = await startRun(page);
                const end = run.started ? await awaitNotification(page, bRun, END_RE, 20_000) : null;
                const status = run.started ? await awaitStatus(page, run.name, 'completed', 8000) : '';
                await awaitMachineIdle(page).catch(() => {});
                const dl = run.started ? await downloadParsed(page, run.name, 'HIL-EXTRAS-RUNS-6-rec19.csv') : { ok: false, error: run.error };
                await v.check('HIL-REC-19', () => {
                  H.assert(run.started, `the run was refused: ${run.error}`);
                  H.assert(end?.msg === COMPLETE, `premise: the test did not complete ("${end?.msg}", row '${status}')`);
                  H.assert(dl.ok, `the download failed: ${dl.error}`);
                  const fCsv = median(dl.csv.rows.map((r) => r.f));
                  const problems = [];
                  if (Math.abs(fCsv - trueF) >= 5) {
                    problems.push(`BUG-27: Load Cell Capacity x${K} makes the at-rest ${fmt(base.machineForce)} N a true ${fmt(trueF, 1)} N; the CSV records ${fmt(fCsv, 3)} N`);
                  }
                  if (Math.abs(scaled.machineForce - trueF) >= 5) {
                    problems.push(`Control showed ${fmt(scaled.machineForce, 3)} N live, not the true ${fmt(trueF, 1)} N`);
                  }
                  H.assert(problems.length === 0, problems.join('; '));
                  return `recorded ${fmt(fCsv)} N (true ${fmt(trueF, 1)} N), live ${fmt(scaled.machineForce)} N`;
                });
              }
            } catch (err) {
              if (!v.has('HIL-REC-19')) v.fail('HIL-REC-19', `not reached: ${err.message}`);
              else throw err;
            }
          } finally {
            await motionOff(page);
            await restore();
          }
        });
      },
    },
  ];
}

/** Make a sample profile the way a user does (Sample profiles editor, Save): { message, listed, name }. */
async function typeSampleProfile(page, name, p) {
  await page.goto(`${APP_URL}#/about`);
  await page.goto(`${APP_URL}#/profiles`);
  const editor = page.locator('.panel').filter({ has: page.getByRole('heading', { name: 'Editor', exact: true }) });
  await editor.waitFor({ timeout: DEVICE_WAIT_MS });
  const type = async (label, text) => {
    const input = editor.locator('label.field', { hasText: label }).locator('input');
    await input.click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type(text);
  };
  await type('Max force (N)', String(p.maxForce));
  await type('Max velocity (mm/s)', String(p.maxVelocity));
  await type('Max displacement (mm)', String(p.maxDisplacement));
  await type('Sample width (mm)', String(p.sampleWidth));
  await type('Sample thickness (mm)', String(p.sampleThickness));
  await type('Sample name', name);
  await press(page.getByTestId('save-sample-profile'));
  const said = editor.locator('p.save-ok, p.run-error, p.muted').last();
  await said.waitFor({ timeout: DEVICE_WAIT_MS });
  const message = ((await said.textContent()) ?? '').trim();
  const row = page
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: 'Saved sample profiles', exact: true }) })
    .locator('tbody tr')
    .filter({ has: page.locator('td', { hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) });
  await row.first().waitFor({ timeout: 5000 }).catch(() => {});
  const listed = (await row.count()) > 0;
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    useStore.getState().setUnsavedWork(null);
  });
  return { name, message, listed };
}

/** Open the runner's G-code preview, read its text, close it. */
async function previewText(page) {
  await press(runnerPanel(page).getByRole('button', { name: 'Preview G-code' }));
  const pre = page.locator('.modal pre.code-block');
  await pre.waitFor({ timeout: DEVICE_WAIT_MS });
  const text = (await pre.textContent()) ?? '';
  await page.keyboard.press('Escape');
  await page.locator('.modal-overlay').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  return text;
}
