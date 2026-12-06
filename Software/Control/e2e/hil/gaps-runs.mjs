/* global console */
/**
 * HIL-GAPS-RUNS: test runs on the real machine, re-run here in full where an
 * existing scenario asserts only part of a behaviour (e2e/hil/behaviours.json).
 *
 *   HIL-GAPS-RUNS    Run test gating (TEST-04), one run end to end (TEST-03),
 *                    two runs back to back and their data (TEST-05), and run
 *                    names: a folder holding 000041, then a delete (TEST-16).
 *   HIL-GAPS-RUNS-2  Manual controls locked during a test (SAFE-07), Disable
 *                    mid-test (SAFE-08), the sample displacement limit
 *                    (LIMIT-01), and a fresh run after each of those endings
 *                    and after a refused start (TEST-06).
 *   HIL-GAPS-RUNS-3  Recorded linear motion: absolute targets and the gauge
 *                    offset through look-ahead (TEST-10), the trapezoid and the
 *                    firmware clock (REC-03/04/05), a dwell (TEST-13), sets,
 *                    executions and a program past one upload batch (TEST-12).
 *   HIL-GAPS-RUNS-4  Waveforms (main's format: one sine move is one cycle, a
 *                    set's executions join them into one G123): the old-format
 *                    refusals and the firmware's refusal (TEST-15), then a
 *                    sine from rest (TEST-14), and the firmware's own triangle
 *                    and hold + skew, reachable only by raw G-code now
 *                    (SERVO-03, SERVO-02).
 *
 * Main (#344): the runner is on Control and the store finishes a run on
 * whatever page is open (src/domain/runTracking.ts). Every scenario reboots
 * the machine first (H.reboot: the control port has no reset line, so a
 * connect no longer does): position 0, motion off, zeros cleared, and no
 * program file left open by an earlier scenario (BUG-2).
 *
 * The bench: a free-spinning motor (1 mm = 1 rev, 2400 encoder counts/mm, the
 * profile's In-Position Window, 2 counts at its default 1 um, and Settling
 * Time, 1000 ms), no endstops. Moves stay within 25 mm
 * of where each scenario starts, at 20 mm/s or less; each scenario ends with
 * motion off. Nothing here changes the machine profile.
 */
import { Buffer } from 'node:buffer';
import { END_RE, WAVE_REFUSED, WAVE_REFUSED_TEXT } from './new-motion-lib.mjs';
import { inPosition } from '../hil-profile.mjs';
import { newSilPage, connectToSil, chooseDataFolder, awaitResponding, press, waitPageTime, APP_URL, DEVICE_WAIT_MS } from '../fixtures.mjs';
import { fitDelayMaxError, trapezoidTravelUm, trapezoidTimes } from '../motion-accuracy.mjs';
import { assertSineMatch, assertWaveformExcursion, resampledPathMm, triangleFundamentalRatio } from '../waveformMetrics.mjs';
import {
  makeBook, parts, installProbes, toastsSince, statesSince, buttonSince, txOf, repliesOf, dataOf,
  liveNow, liveSince, liveLatest, awaitStill, writeDataFile,
} from './gaps-runs-lib.mjs';
import {
  parseCsv, sliceRows, indexAt, valueAt, monotonicTime, medianDt, movesOf, plateausOf, crossings, settleOnTarget,
  traversesOf, extremes, sineFit, fundamentalRatio, rampFit, maxTracking, distinctCount, median,
} from './gaps-runs-csv.mjs';
import {
  lin, dwell, sine, set, sampleProfile, seed, logSince, tagged, storeState, runRecord, gotoControl, gotoRuns,
  runButton, previewButton, runnerMessage, limitIssues, selectProfiles, startRun, awaitStatus,
  rowOf, awaitBadge, downloadRow, downloadDirect, motionOff, maxNotificationId, notificationsSince,
  pageNow, until, keep, f3, ms,
} from './runs-ui.mjs';

const um = (x) => `${Number(x).toFixed(2)} um`;
const s3 = (x) => `${x.toFixed(3)} s`;

/** The bench's scales and in-position settings, from the profile the run found (H.machine()). */
function bench(H) {
  const config = H.machine()?.config ?? { 'Encoder (step/mm)': 2400 };
  const lim = H.machineLimits() ?? { maxVelMmS: 30, maxAccelMmS2: 200 };
  const ip = inPosition(config);
  return {
    enc: ip.enc,
    countUm: ip.countUm,
    window: ip.counts,
    windowUm: ip.windowUm,
    settlingMs: ip.settlingMs,
    vMax: lim.maxVelMmS,
    aMax: lim.maxAccelMmS2,
  };
}

/** One scenario's page, verdict book and teardown. `connect` reboots the machine for a fresh start. */
async function withScenario(H, id, ids, body, { connect = true } = {}) {
  const v = H.verdicts(id);
  const book = makeBook(v, ids);
  const { browser, page, errors } = await newSilPage();
  let why = '';
  try {
    if (connect) {
      await connectToSil(page);
      await H.reboot(page);
      await chooseDataFolder(page);
      await awaitResponding(page);
      await installProbes(page);
    }
    await body({ page, book, B: bench(H) });
  } catch (err) {
    why = `an earlier step failed: ${err instanceof Error ? err.message : String(err)}`;
    console.log(`    ! ${id}: ${why}`);
  } finally {
    book.finish(why);
    await motionOff(page);
    await browser.close();
  }
  v.settle();
  if (why) throw new Error(why);
  if (errors.length) throw new Error(`page errors: ${errors.join('; ')}`);
}

/** The first notification after `t0` that ends a test: { type, msg, t }. */
async function awaitEnding(page, t0, { timeoutMs = 60_000 } = {}) {
  return until(page, 'the firmware ending the test (Test Complete! / Test aborted / Test refused / Test stopped)', async () =>
    (await toastsSince(page, t0)).find((x) => END_RE.test(x.msg)) ?? null, { timeoutMs, pollMs: 100 });
}

/** Run the selected profiles to their end; the run's status as the store filed it. */
async function runToEnd(page, sample, motion, { timeoutMs = 60_000, statusMs = 8000 } = {}) {
  await selectProfiles(page, sample, motion);
  const r = await startRun(page);
  if (!r.started) return { ...r, end: null, status: await awaitStatus(page, r.name, 'error', 3000) };
  const end = await awaitEnding(page, r.t0, { timeoutMs });
  const status = await awaitStatus(page, r.name, 'completed', statusMs);
  return { ...r, end, status };
}

/** TEST-06's "reaches Test: running and completes", for a short run. */
async function freshRun(page, label) {
  let r0 = null;
  try {
    await selectProfiles(page, 'GR-Sample', 'GR-Short');
    r0 = await startRun(page);
    let r = { ...r0, end: null, status: await awaitStatus(page, r0.name, 'error', 1500) };
    if (r0.started) {
      const end = await awaitEnding(page, r0.t0, { timeoutMs: 30_000 });
      r = { ...r0, end, status: await awaitStatus(page, r0.name, 'completed', 8000) };
    }
    const sawRunning = (await statesSince(page, r.t0)).some((x) => x.testRunning);
    const odd = (await toastsSince(page, r.t0)).filter((x) => /^Test (aborted|stopped)/.test(x.msg)).map((x) => x.msg);
    const ok = r.started && sawRunning && r.end?.msg === 'Test Complete!' && r.status === 'completed' && odd.length === 0;
    return {
      ok,
      text: `${label}: run ${r.name} ${r.started ? 'started' : `did not start ('${r.message}')`}, ` +
        `testRunning ${sawRunning ? 'seen' : 'NEVER seen'}, firmware '${r.end?.msg ?? '-'}', row '${r.status}'` +
        `${odd.length ? `, also ${JSON.stringify(odd)}` : ''}`,
    };
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    if (!r0) return { ok: false, text: `${label}: ${why}` };
    const st = await statesSince(page, r0.t0);
    const es = await logSince(page, r0.t0);
    return {
      ok: false,
      text: `${label}: run ${r0.name} — TEST_RUN ${repliesOf(es, 'WRITE_TEST_RUN').length ? 'ACKed' : 'not ACKed'}, ` +
        `'${r0.message}', then testRunning ${st.some((x) => x.testRunning) ? 'seen' : 'NEVER true'} and no ending in 30 s ` +
        `(${st.length} state polls; firmware said ${JSON.stringify((await toastsSince(page, r0.t0)).map((x) => x.msg))}); ` +
        `row '${await runRecord(page, r0.name).then((x) => x?.status)}' — BUG-2 when it follows a refused start`,
    };
  }
}

/** A profile in the format main refuses (src/domain/legacyProfile.ts). */
const oldRel = (distance, velocity) => ({
  moveType: 'linear',
  absoluteOrRelative: 'relative',
  moveParameters: { position: 0, velocity, distance, time: 0, circularOffset: 0 },
});

// ── HIL-GAPS-RUNS: the runner, one run end to end, back to back, names ──

const S1 = 'HIL-GAPS-RUNS';
const S1_IDS = ['HIL-TEST-04', 'HIL-TEST-03', 'HIL-TEST-05', 'HIL-TEST-16'];

/**
 * The first run number above `n` whose recording the machine's SD card does
 * not hold, asked through the app's own deviceClient.recordingExists (the
 * probe Run test makes before it names a run).
 */
/**
 * The numbers above `n` the card does not hold, up to the first 64 free in a
 * row (beyond which the card holds nothing a run could land next to).
 */
async function freeOnCardAbove(page, n) {
  return page.evaluate(async (from) => {
    const { deviceClient } = await import('/src/device/session.ts');
    const free = [];
    let streak = 0;
    for (let k = from + 1; k <= 999999 && streak < 64; k++) {
      if (await deviceClient.recordingExists(String(k).padStart(6, '0'))) streak = 0;
      else { free.push(k); streak += 1; }
    }
    return free;
  }, n);
}

async function firstFreeAbove(page, n) {
  return page.evaluate(async (from) => {
    const { deviceClient } = await import('/src/device/session.ts');
    for (let k = from + 1; k <= 999999; k++) {
      const name = String(k).padStart(6, '0');
      if (!(await deviceClient.recordingExists(name))) return name;
    }
    return null;
  }, n);
}

async function scenarioRunner(H) {
  await withScenario(H, S1, S1_IDS, async ({ page, book }) => {
    const p04 = parts();
    const p03 = parts();
    const p05 = parts();
    const p16 = parts();

    // Not connected: a fresh data folder, the profiles, and a run file 000041.
    await page.goto(`${APP_URL}#/settings`);
    await chooseDataFolder(page);
    await seed(page, {
      samples: [sampleProfile('GR-Sample'), sampleProfile('GR-Big', { maxForce: 50 })],
      motions: [
        { name: 'GR-A', moves: [lin(10, 5), dwell(500), lin(0, 5)] },
        { name: 'GR-B', moves: [lin(6, 4), lin(0, 4)] },
        { name: 'GR-Legacy', moves: [oldRel(6, 4), oldRel(-6, 4)] },
      ],
    });
    await writeDataFile(page, 'testRuns/000041.json', JSON.stringify({
      id: 'seed-000041', testName: '000041', sampleProfileId: '', motionProfileId: '',
      sampleProfile: sampleProfile('Seed'), motionProfile: { name: 'Seed', description: '', sets: [] },
      gcode: [], startedAt: '2026-01-01T00:00:00.000Z', completedAt: '2026-01-01T00:00:05.000Z', status: 'completed',
    }));

    // TEST-04 (1): disconnected. Control keeps the runner while there is no
    // link (Control.tsx), with Run test disabled and 'Connect a device to run.'.
    await page.goto(`${APP_URL}#/control`);
    await page.getByText('Connect a device to see live data.').waitFor({ timeout: DEVICE_WAIT_MS });
    const runCount = await runButton(page).count();
    const runOff = runCount === 1 && (await runButton(page).isDisabled());
    const connectLine = await page.getByText('Connect a device to run.', { exact: true }).count();
    p04.expect(runOff && connectLine === 1, "disconnected: Run test disabled, with 'Connect a device to run.'",
      `disconnected: ${runCount} Run test button(s) on Control (disabled ${runCount ? await runButton(page).isDisabled() : '-'}), ` +
        `'Connect a device to run.' shown ${connectLine}×`);

    // TEST-04 (2): connected.
    await connectToSil(page);
    await H.reboot(page);
    await installProbes(page);
    const btn = runButton(page);
    const label = async () => ((await btn.textContent()) ?? '').trim();
    await selectProfiles(page, undefined, undefined);
    p04.expect(await btn.isDisabled() && await previewButton(page).isDisabled(), 'connected, nothing selected: Run + Preview disabled',
      `connected, nothing selected: Run disabled ${await btn.isDisabled()}, Preview disabled ${await previewButton(page).isDisabled()}`);
    await selectProfiles(page, 'GR-Sample', undefined, { remount: false });
    p04.expect(await btn.isDisabled() && await previewButton(page).isDisabled(), 'sample only: Run + Preview disabled',
      `sample only: Run disabled ${await btn.isDisabled()}, Preview disabled ${await previewButton(page).isDisabled()}`);
    await selectProfiles(page, '', 'GR-A', { remount: false });
    p04.expect(await btn.isDisabled() && await previewButton(page).isDisabled(), 'motion only: Run + Preview disabled',
      `motion only: Run disabled ${await btn.isDisabled()}, Preview disabled ${await previewButton(page).isDisabled()}`);
    // An old-format motion profile: refused, with why.
    await selectProfiles(page, 'GR-Sample', 'GR-Legacy', { remount: false });
    const legacy = page.getByTestId('legacy-profile');
    const legacyText = (await legacy.count()) ? ((await legacy.textContent()) ?? '').trim() : '';
    p04.expect(/set 1, move 1 uses "absoluteOrRelative"/.test(legacyText) && await btn.isDisabled() && await previewButton(page).isDisabled(),
      `old-format profile: '${legacyText.slice(0, 90)}…', Run + Preview disabled`,
      `old-format profile: legacy box ${JSON.stringify(legacyText)}, Run disabled ${await btn.isDisabled()}, Preview disabled ${await previewButton(page).isDisabled()}`);
    // A selection beyond a limit: listed, and Run asks first.
    await selectProfiles(page, 'GR-Big', 'GR-A', { remount: false });
    const issues = await limitIssues(page);
    const tAsk = await pageNow(page);
    await press(btn);
    const asked = await page.getByRole('dialog', { name: 'Run past the limits?' }).waitFor({ timeout: 2000 }).then(() => true, () => false);
    if (asked) await press(page.getByRole('dialog', { name: 'Run past the limits?' }).getByRole('button', { name: 'Cancel', exact: true }));
    await waitPageTime(page, 500);
    const startedAnyway = tagged(await logSince(page, tAsk), 'proto', 'test-program').length;
    p04.expect(issues.some((i) => i.id === 'sample-force-above-machine') && asked && startedAnyway === 0,
      `over a limit: limit-warnings ${JSON.stringify(issues.map((i) => i.id))}, Run asked 'Run past the limits?', Cancel started nothing`,
      `over a limit: limit-warnings ${JSON.stringify(issues)}, dialog ${asked}, ${startedAnyway} program(s) logged after Cancel`);
    await selectProfiles(page, 'GR-Sample', 'GR-A', { remount: false });
    const ready = await until(page, 'Run test enabled', async () => btn.isEnabled(), { timeoutMs: 3000 }).catch(() => false);
    p04.expect(ready && (await label()) === 'Run test' && await previewButton(page).isEnabled(),
      "both selected: Run enabled 'Run test', Preview enabled",
      `both selected: Run enabled ${ready}, label '${await label()}', Preview enabled ${await previewButton(page).isEnabled()}`);

    // Run A (TEST-03, TEST-04 (3), TEST-05's A, TEST-16's name above 41), all of it on Control.
    // The card is shared by every run on this machine: a number whose
    // recording it already holds is skipped (reserveTestName.ts), so the
    // name is a number above 41 the card does not hold, just past one it does
    // (or 42 itself). Any gap the card has is as good as another.
    const freeA = await freeOnCardAbove(page, 41);
    const p0 = (await liveLatest(page))?.machinePosition;
    const liveA = await liveNow(page);
    const a = await startRun(page);
    const nameA = a.name;
    p03.expect(a.started && a.asked === null && a.message === `Test ${nameA} started.`,
      `runner '${a.message}'`, `runner '${a.message}' (want 'Test NNNNNN started.', no limit dialog: asked ${JSON.stringify(a.asked)})`);
    const nA = Number(nameA);
    const okA = freeA.includes(nA) && (nA === 42 || !freeA.includes(nA - 1));
    p16.expect(okA, `a folder holding 000041 continues at ${nameA}, free on the card and just past a recording it holds`,
      `a folder holding 000041 gave ${nameA} (want a number above 41 the card did not hold, just past one it did; free from 42: ${JSON.stringify(freeA.slice(0, 12))}…)`);
    await p03.step('the run on Test runs while running', async () => {
      const row = await page.evaluate(async (n) => {
        const { dataStore } = await import('/src/storage/DataStore.ts');
        return (await dataStore.getTestRunIndex()).find((r) => r.testName === n) ?? null;
      }, nameA);
      p03.expect(row?.status === 'running' && row.sampleProfileName === 'GR-Sample' && row.motionProfileName === 'GR-A',
        `History index row ${nameA} 'running', GR-Sample, GR-A`, `History index row ${JSON.stringify(row)}`);
    });
    await p03.step('start frames', async () => {
      const es = await logSince(page, a.t0);
      const spAck = repliesOf(es, 'WRITE_SAMPLE_PROFILE')[0];
      const open = txOf(es, 'WRITE_TEST_MOVE')[0];
      const prog = tagged(es, 'proto', 'test-program')[0];
      const done = tagged(es, 'proto', 'upload-done')[0];
      const up = tagged(es, 'proto', 'test-uploaded')[0];
      const runAck = repliesOf(es, 'WRITE_TEST_RUN')[0];
      const started = tagged(es, 'proto', 'test-started')[0];
      // Run test first reserves a name the card does not hold: one
      // WRITE_FILE_DOWNLOAD probe per number, and the free name's probe is
      // refused SD_READ_FAILED by design (reserveTestName.ts). Those probes,
      // logged before the run's record is created, are not start NACKs.
      const created = tagged(es, 'fs', 'createTestRun')[0];
      const probe = (e) =>
        /^WRITE_FILE_DOWNLOAD/.test(String(e.msg)) && dataOf(e).reason === 'SD_READ_FAILED' && created && e.t <= created.t;
      const nacks = tagged(es, 'proto', 'nack').filter((e) => !probe(e)).map((e) => e.msg);
      const ord = spAck && open && up && runAck && started &&
        spAck.t <= open.t && open.t <= up.t && up.t <= runAck.t && runAck.t <= started.t;
      p03.expect(ord && prog?.msg === nameA && dataOf(prog).endsWithG122 === true && started.msg === nameA && nacks.length === 0,
        `sample profile ACKed, program ${nameA} opened + uploaded (${dataOf(done).batches} batch, ends G122), TEST_RUN ACKed, started`,
        `start frames: sample-profile ack ${Boolean(spAck)}, open ${Boolean(open)}, test-program ${prog?.msg} endsWithG122 ${dataOf(prog).endsWithG122}, ` +
          `uploaded ${Boolean(up)}, TEST_RUN ack ${Boolean(runAck)}, test-started ${started?.msg}, in order ${Boolean(ord)}, nacks ${JSON.stringify(nacks)}`);
    });
    await p03.step('the banner and badges on Control', async () => {
      await page.getByText('Test: running', { exact: true }).waitFor({ timeout: 5000 });
      const banner = page.getByTestId('machine-status');
      const tone = await banner.getAttribute('data-tone');
      const title = ((await banner.locator('.machine-status-title').textContent()) ?? '').trim();
      const motionOn = await page.getByText('Motion: enabled', { exact: true }).isVisible();
      p03.expect(tone === 'test' && title === 'Test running' && motionOn,
        "banner 'Test running' (tone test), badges 'Test: running' + 'Motion: enabled'",
        `banner tone ${tone} '${title}', Motion enabled badge ${motionOn}`);
    });
    const endA = await awaitEnding(page, a.t0, { timeoutMs: 30_000 });
    p03.expect(endA.msg === 'Test Complete!' && endA.type === 'INFO', `firmware '${endA.msg}' (${endA.type})`,
      `firmware ended run A with '${endA.msg}' (${endA.type})`);
    await p03.step('Test Complete! toast', async () => {
      await page.locator('.toast.INFO').filter({ hasText: /^\s*Test Complete!/ }).first().waitFor({ timeout: 3000 });
      p03.ok("toast 'Test Complete!' shown");
    });
    const finishedMsg = `Test ${nameA} finished. Download its data from Test runs.`;
    await p03.step('the runner says it finished', async () => {
      const m = await until(page, 'the runner finished message', async () => {
        const x = await runnerMessage(page);
        return x === finishedMsg ? x : null;
      }, { timeoutMs: 8000 }).catch(() => runnerMessage(page));
      p03.expect(m === finishedMsg, `runner '${m}'`, `runner '${m}' (want '${finishedMsg}')`);
    });
    const statusA = await awaitStatus(page, nameA, 'completed', 8000);
    const tCompletedA = await pageNow(page);
    p03.expect(statusA === 'completed', "row 'completed'", `row '${statusA}' (want 'completed')`);
    await p03.step('completedAt', async () => {
      const rec = await runRecord(page, nameA);
      const okAt = rec && typeof rec.completedAt === 'string' && !Number.isNaN(Date.parse(rec.completedAt)) &&
        Date.parse(rec.completedAt) >= Date.parse(rec.startedAt);
      p03.expect(okAt, `completedAt ${rec?.completedAt}`, `run record completedAt ${JSON.stringify(rec?.completedAt)}`);
    });
    await p03.step('idle, motion enabled, Run test back', async () => {
      await page.getByText('Test: idle', { exact: true }).waitFor({ timeout: 5000 });
      const motionOn = await page.getByText('Motion: enabled', { exact: true }).isVisible();
      p03.expect(motionOn, "then 'Test: idle', 'Motion: enabled'", `after the run: Motion enabled badge ${motionOn}`);
      const back = await until(page, 'Run test enabled again', async () => btn.isEnabled(), { timeoutMs: 3000 }).catch(() => false);
      p03.expect(back && (await label()) === 'Run test', 'Run test enabled again', `Run test enabled ${back}, label '${await label()}'`);
    });
    await p03.step('the gantry follows the profile', async () => {
      await awaitStill(page);
      const lv = await liveSince(page, liveA);
      const base = Number.isFinite(p0) ? p0 : lv[0].p;
      const peak = Math.max(...lv.map((x) => x.p)) - base;
      const endOff = lv[lv.length - 1].p - base;
      p03.expect(Math.abs(peak - 10) <= 0.2 && Math.abs(endOff) <= 0.05,
        `live: out ${f3(peak)} mm and back to ${f3(endOff)} mm`,
        `live: peak ${f3(peak)} mm (want 10±0.2), back to ${f3(endOff)} mm (want ±0.05)`);
    });
    // TEST-04 (3): the button through run A.
    await p04.step('Run test through a run', async () => {
      const tr = await buttonSince(page, a.t0 - 50);
      const trace = tr.map((x) => `${x.text}${x.disabled ? '/off' : '/on'}@${Math.round(x.t - a.t0)}`).join(' ');
      const iStart = tr.findIndex((x) => x.text === 'Starting…' && x.disabled);
      const iRun = tr.findIndex((x) => x.text === 'Test running…' && x.disabled);
      const last = tr[tr.length - 1];
      p04.expect(iStart >= 0 && iRun > iStart && last?.text === 'Run test' && last.disabled === false,
        "'Starting…' (off) → 'Test running…' (off) → 'Run test' (on)", `button trace ${trace}`);
      const gap = iStart >= 0 && iRun > iStart ? tr.slice(iStart, iRun).filter((x) => !x.disabled) : [];
      if (gap.length) {
        const g0 = gap[0].t;
        const g1 = tr[iRun].t;
        p04.bad(`BUG-18: Run test was ENABLED ('${gap[0].text}') for ${ms(g1 - g0)} while the machine was already running ${nameA} ` +
          `(between the start resolving and the next 1 Hz state poll: TestRunner.tsx:264 gates on the polled testRunning and the local busy flag, ` +
          `which clears in run()'s finally); expected disabled throughout; trace ${trace}`);
      } else {
        p04.ok(`never enabled between 'Starting…' and 'Test running…' (${trace})`);
      }
    });

    // Run B at once (TEST-05, TEST-16's 43), watched from Test runs.
    await selectProfiles(page, undefined, 'GR-B', { remount: false });
    const wantB = await firstFreeAbove(page, Number(nameA));
    const b = await startRun(page);
    const nameB = b.name;
    const gapAB = b.t0 - tCompletedA;
    await gotoRuns(page);
    await p03.step("B's running row on Test runs", async () => {
      await rowOf(page, nameB).waitFor({ timeout: DEVICE_WAIT_MS });
      const cells = (await rowOf(page, nameB).locator('td').allTextContents()).map((x) => x.trim());
      p03.expect(cells[0] === nameB && cells[1] === 'GR-Sample' && cells[2] === 'GR-B' && /\d{4}/.test(cells[3] ?? '') && cells[4] === 'running',
        `Test runs row [${cells.slice(0, 5).join(' | ')}]`, `Test runs row [${cells.slice(0, 5).join(' | ')}] (want [${nameB} | GR-Sample | GR-B | <date> | running])`);
    });
    const endB = b.started ? await awaitEnding(page, b.t0, { timeoutMs: 30_000 }) : null;
    const badgeB = await awaitBadge(page, nameB, 'completed', 8000);
    p03.expect(badgeB === 'completed', `B completed on Test runs (the runner unmounted): row '${badgeB}'`,
      `B finished while Test runs was open, row '${badgeB}' (want 'completed')`);
    p05.expect(statusA === 'completed' && b.started && endB?.msg === 'Test Complete!' && badgeB === 'completed',
      `A ${nameA} completed; B ${nameB} started ${ms(gapAB)} later and completed`,
      `A '${statusA}', B started ${b.started} ('${b.message}'), firmware '${endB?.msg}', B row '${badgeB}'`);
    p05.expect(/^\d{6}$/.test(nameA) && /^\d{6}$/.test(nameB) && Number(nameB) === Number(nameA) + 1,
      `names ${nameA}, ${nameB}`, `names ${nameA}, ${nameB} (want six digits, one apart)`);
    p16.expect(nameB === wantB, `consecutive runs ${nameA}, ${nameB}`, `runs ${nameA}, ${nameB} (want ${wantB}, the next number not on the card)`);

    // Both CSVs (TEST-05).
    const checkCsv = (label, text, peakMm, maxEndUs) => {
      const s = parseCsv(text);
      if (s.rows <= 50) return p05.bad(`${label}: ${s.rows} rows`);
      const base = s.pos[0];
      const rel0 = s.pos.map((x) => (x - base) / 1000);
      const peak = Math.max(...rel0);
      let ups = 0;
      let downs = 0;
      let above = false;
      for (const x of rel0) {
        if (!above && x > peakMm / 2) { above = true; ups += 1; }
        else if (above && x < peakMm / 2) { above = false; downs += 1; }
      }
      const okCsv = monotonicTime(s) && s.t[0] < 50_000 && Math.abs(peak - peakMm) <= 0.3 && ups === 1 && downs === 1 &&
        s.t[s.rows - 1] < maxEndUs;
      p05.expect(okCsv,
        `${label}: ${s.rows} rows from ${s.t[0]} us to ${s.t[s.rows - 1]} us, out ${f3(peak)} mm once and back`,
        `${label}: rows ${s.rows}, time monotonic ${monotonicTime(s)}, first ${s.t[0]} us (want <50000), ` +
          `peak ${f3(peak)} mm (want ${peakMm}±0.3), ${ups} rise(s)/${downs} return(s) past ${peakMm / 2} mm (want 1/1), ` +
          `last ${s.t[s.rows - 1]} us (want <${maxEndUs})`);
      return s;
    };
    const dl = async (name) => {
      const r = await downloadRow(page, name, { artifact: `${S1}_${name}.csv` });
      if (!r.ok) throw new Error(`download of ${name}: ${r.outcome} ${r.msg ?? ''}`);
      return r.csv;
    };
    await p05.step('download A', async () => checkCsv(`A ${nameA}`, await dl(nameA), 10, 7e6));
    await p05.step('download B', async () => checkCsv(`B ${nameB}`, await dl(nameB), 6, 5e6));

    // TEST-16: delete the newest run (B), then run again.
    await p16.step('delete the newest run', async () => {
      await gotoRuns(page);
      await press(rowOf(page, nameB).getByRole('button', { name: 'Delete', exact: true }));
      await press(page.getByTestId('confirm-delete'));
      await until(page, `${nameB} gone from History`, async () => (await rowOf(page, nameB).count()) === 0, { timeoutMs: 5000 });
      p16.ok(`${nameB} deleted from History`);
    });
    const wantC = await firstFreeAbove(page, Number(nameB));
    const c = await runToEnd(page, 'GR-Sample', 'GR-B', { timeoutMs: 30_000 });
    p16.expect(c.name === wantC && Number(c.name) > Number(nameB), `after deleting ${nameB} the next run is ${c.name}, not a reuse`,
      `after deleting ${nameB} the next run is ${c.name} (want ${wantC}, never ${nameB} again)`);

    p04.record(book, 'HIL-TEST-04');
    p03.record(book, 'HIL-TEST-03');
    p05.record(book, 'HIL-TEST-05');
    p16.record(book, 'HIL-TEST-16');
  }, { connect: false });
}

// ── HIL-GAPS-RUNS-2: the manual gate, Disable mid-test, the limit, fresh runs ──

const S2 = 'HIL-GAPS-RUNS-2';
const S2_IDS = ['HIL-SAFE-07', 'HIL-SAFE-08', 'HIL-LIMIT-01', 'HIL-TEST-06'];

/** The Control manual controls a running test locks (Control.tsx:181-232). */
function lockedControls(page) {
  const group = page.getByRole('group', { name: 'Jog increment' });
  return [
    ['Home', page.getByRole('button', { name: 'Home', exact: true })],
    ['Zero force', page.getByRole('button', { name: 'Zero force', exact: true })],
    ['Zero length', page.getByRole('button', { name: 'Zero length', exact: true })],
    ['− Jog down', page.getByRole('button', { name: '− Jog down', exact: true })],
    ['+ Jog up', page.getByRole('button', { name: '+ Jog up', exact: true })],
    ['0.1 mm', group.getByRole('button', { name: '0.1 mm', exact: true })],
    ['1 mm', group.getByRole('button', { name: '1 mm', exact: true })],
    ['5 mm', group.getByRole('button', { name: '5 mm', exact: true })],
    ['10 mm', group.getByRole('button', { name: '10 mm', exact: true })],
    ['Jog (mm)', page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input')],
    ['Speed (mm/s)', page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input')],
  ];
}

async function controlsState(page) {
  const out = [];
  for (const [name, loc] of lockedControls(page)) {
    out.push([name, (await loc.count()) ? await loc.first().isDisabled() : null]);
  }
  return out;
}

const GATE_DETAIL = 'Manual controls are locked during a test. Use STOP (top bar) to halt.';
const OLD_GATE_TEXT = 'Manual controls are disabled while a test is running';

async function scenarioEndings(H) {
  await withScenario(H, S2, S2_IDS, async ({ page, book, B }) => {
    const p07 = parts();
    const p08 = parts();
    const pL = parts();
    const p06 = parts();
    // How each ending of TEST-06 went, set where it happens.
    const ending = {};
    const endingPart = (k, label) => {
      const e = ending[k];
      p06.expect(e?.ok, e?.text ?? `ending ${k} (${label}) was not reached`);
    };

    await seed(page, {
      samples: [sampleProfile('GR-Sample'), sampleProfile('GR-Limit', { maxDisplacement: 8 })],
      motions: [
        { name: 'GR-Gate', moves: [lin(25, 3)] },
        { name: 'GR-Disable', moves: [lin(30, 3)] },
        { name: 'GR-Over', moves: [lin(20, 4)] },
        { name: 'GR-Short', moves: [lin(5, 4), dwell(300), lin(0, 4)] },
        // Past the codec's F range (gcode.ts MOVE_FIELD_RANGE.f, 4194.303 mm/s): refused before it is uploaded.
        { name: 'GR-Refused', moves: [lin(1, 5000)] },
      ],
    });

    // ── SAFE-07: a 25 mm at 3 mm/s test; the manual controls on Control ──
    await p07.step('the gate', async () => {
      await H.zeroLength(page);
      const idle = await controlsState(page);
      p07.expect(idle.every(([, d]) => d === false), 'idle: every manual control enabled',
        `idle baseline: ${JSON.stringify(idle.filter(([, d]) => d !== false))} not enabled`);
      const start = (await liveLatest(page)).machinePosition;
      await selectProfiles(page, 'GR-Sample', 'GR-Gate');
      const r = await startRun(page);
      if (!r.started) throw new Error(`the 25 mm test did not start ('${r.message}')`);
      await page.getByText('Test: running', { exact: true }).waitFor({ timeout: 10_000 });
      await waitPageTime(page, 300);
      const locked = await controlsState(page);
      p07.expect(locked.every(([, d]) => d === true), `running: all ${locked.length} manual controls disabled`,
        `running: not disabled: ${JSON.stringify(locked.filter(([, d]) => d !== true))}`);
      const titles = {};
      for (const n of ['Home', '− Jog down', '+ Jog up']) titles[n] = await page.getByRole('button', { name: n, exact: true }).getAttribute('title');
      p07.expect(Object.values(titles).every((t) => t === 'A test is running.'), "Home's and the jogs' title 'A test is running.'",
        `titles ${JSON.stringify(titles)} (want 'A test is running.')`);
      const banner = page.getByTestId('machine-status');
      const tone = await banner.getAttribute('data-tone');
      const title = ((await banner.locator('.machine-status-title').textContent()) ?? '').trim();
      const detail = ((await banner.locator('.machine-status-detail').textContent()) ?? '').trim();
      p07.expect(tone === 'test' && title === 'Test running' && detail === GATE_DETAIL,
        `banner 'Test running' (tone test): '${detail}'`, `banner tone ${tone}, '${title}', '${detail}' (want '${GATE_DETAIL}')`);
      p07.expect((await page.getByText(OLD_GATE_TEXT).count()) === 0, "the old 'Manual controls are disabled…' line is gone",
        `the old '${OLD_GATE_TEXT}…' line is still shown`);
      p07.expect(await page.getByRole('button', { name: 'Disable motion', exact: true }).isEnabled(), "'Disable motion' enabled",
        "'Disable motion' not enabled during the test");
      p07.expect(await page.getByTestId('estop').isEnabled(), 'STOP enabled', 'STOP not enabled during the test');

      // A forced click on the disabled jog.
      const before = await logSince(page, r.t0);
      const jogTx0 = txOf(before, 'WRITE_MANUAL_MOVE').length;
      const jogStore0 = tagged(before, 'store', 'jog').length;
      const lv0 = await liveNow(page);
      await page.getByRole('button', { name: '+ Jog up', exact: true }).click({ force: true, timeout: 5000 });
      await waitPageTime(page, 1000);
      const lv = await liveSince(page, lv0);
      const after = await logSince(page, r.t0);
      const jogTx1 = txOf(after, 'WRITE_MANUAL_MOVE').length;
      const jogStore1 = tagged(after, 'store', 'jog').length;
      p07.expect(jogTx1 === jogTx0 && jogStore1 === jogStore0, 'a forced click on + Jog up sent nothing',
        `a forced click on + Jog up: WRITE_MANUAL_MOVE ${jogTx0}→${jogTx1}, store jog ${jogStore0}→${jogStore1}`);
      const first = lv[0];
      const last = lv[lv.length - 1];
      const dt = last.t - first.t;
      const dC = last.c - first.c;
      const dP = last.p - first.p;
      const target = start + 25;
      const offTarget = Math.max(...lv.map((x) => Math.abs(x.sp - target)));
      p07.expect(Math.abs(dC - 3 * dt) <= 0.3 && Math.abs(dP - 3 * dt) <= 0.3 && offTarget <= 0.005,
        `on the ramp: commanded +${f3(dC)} mm, position +${f3(dP)} mm in ${s3(dt)}, target ${f3(target)} kept`,
        `after the click: commanded +${f3(dC)} mm, position +${f3(dP)} mm in ${s3(dt)} (want 3 mm/s ±0.3 mm), ` +
          `target off ${f3(offTarget)} mm from ${f3(target)}`);

      // A manual move at protocol level.
      const tM = await pageNow(page);
      const accepted = await page.evaluate(async () => {
        const { useStore } = await import('/src/store/useStore.ts');
        return (await useStore.getState().manualMove(1, 3)).outcome === 'accepted';
      });
      await waitPageTime(page, 400);
      const esM = await logSince(page, tM);
      const nacks = repliesOf(esM, 'WRITE_MANUAL_MOVE', 'nack');
      const acks = repliesOf(esM, 'WRITE_MANUAL_MOVE', 'ack').length;
      const spNow = (await liveLatest(page)).machineSetpoint;
      p07.expect(accepted === false && nacks.length >= 1 && acks === 0 && Math.abs(spNow - target) <= 0.005,
        `manual_move during the test NACKed (${nacks.length} nack, reason ${JSON.stringify(nacks[0]?.data?.reason)})`,
        `manual_move during the test: resolved ${accepted}, ${nacks.length} nack, ${acks} ack, target now ${f3(spNow)} (want ${f3(target)})`);

      await page.getByText('Test: idle', { exact: true }).waitFor({ timeout: 20_000 });
      const end = (await toastsSince(page, r.t0)).find((x) => END_RE.test(x.msg));
      ending[1] = {
        ok: end?.msg === 'Test Complete!',
        text: end?.msg === 'Test Complete!' ? `ending 1 (normal): ${r.name} '${end?.msg}'`
          : `ending 1: the 25 mm test ended with '${end?.msg}' (want 'Test Complete!')`,
      };
      const reopened = await until(page, 'controls re-enabled', async () =>
        (await controlsState(page)).every(([, d]) => d === false), { timeoutMs: 3000 }).catch(() => false);
      p07.expect(reopened, "at 'Test: idle' every control enabled again",
        `at 'Test: idle' still disabled: ${JSON.stringify((await controlsState(page)).filter(([, d]) => d !== false))}`);
    });
    p07.record(book, 'HIL-SAFE-07');

    endingPart(1, 'a normal completion');
    let res = await freshRun(page, 'after a normal completion');
    p06.expect(res.ok, res.text);

    // ── SAFE-08: Disable motion during a 30 mm at 3 mm/s test ──
    await p08.step('disable mid-test', async () => {
      await H.zeroLength(page);
      await selectProfiles(page, 'GR-Sample', 'GR-Disable');
      const r = await startRun(page);
      if (!r.started) throw new Error(`the 30 mm test did not start ('${r.message}')`);
      await page.getByText('Test: running', { exact: true }).waitFor({ timeout: 10_000 });
      await waitPageTime(page, 800);
      const lvPress = await liveNow(page);
      const tPress = await pageNow(page);
      await press(page.getByRole('button', { name: 'Disable motion', exact: true }));
      const toast = page.locator('.toast').filter({ hasText: /^\s*Test aborted: motion disabled/ }).first();
      const toastSeen = await toast.waitFor({ timeout: 8000 }).then(() => true, () => false);
      const toastClass = toastSeen ? await toast.getAttribute('class') : null;
      const fw = (await toastsSince(page, tPress)).map((x) => `${x.type} '${x.msg}'`);
      p08.expect(toastSeen && /\bWARN\b/.test(toastClass ?? ''), "WARNING toast 'Test aborted: motion disabled'",
        `no WARN toast 'Test aborted: motion disabled' (class ${toastClass}; notifications ${JSON.stringify(fw)})`);
      ending[2] = { ok: toastSeen, text: `ending 2 (disable-abort): ${r.name} ${toastSeen ? "'Test aborted: motion disabled'" : `said ${JSON.stringify(fw)}`}` };
      await page.getByText('Test: idle', { exact: true }).waitFor({ timeout: 5000 });
      await page.getByText('Motion: disabled', { exact: true }).waitFor({ timeout: 5000 });
      p08.ok("'Test: idle' + 'Motion: disabled'");
      // The worker's log reaches the page in 250 ms batches.
      const ack = await until(page, 'the WRITE_MOTION_ENABLE ack in the app log', async () =>
        repliesOf(await logSince(page, tPress), 'WRITE_MOTION_ENABLE')[0] ?? null, { timeoutMs: 3000 });
      while ((await pageNow(page)) < ack.t + 1300) await waitPageTime(page, 100);
      const lv = await liveSince(page, lvPress - 0.2);
      const win = lv.filter((x) => x.wall >= ack.t && x.wall <= ack.t + 1000);
      const ps = win.map((x) => x.p);
      const rangeCounts = Math.round((Math.max(...ps) - Math.min(...ps)) * B.enc);
      // The ack only stages the disable: the CONTROL cog applies it on its next
      // 1 kHz cycle, app_motion stops the actuator the cycle after and dev_servo
      // starts braking on its next MOTOR tick, so up to 3 ms of travel can follow
      // the ack. The drive then brakes to rest at Acceleration Max before it is
      // switched off (dev_servo_disableAfterStop): v^2 / 2a more. After that the
      // carriage must stand still.
      const latencyCounts = Math.ceil(0.003 * 3 * B.enc);
      const brakeCounts = Math.ceil(((3 * 3) / (2 * B.aMax)) * B.enc);
      const late = win.filter((x) => x.wall >= ack.t + 100).map((x) => x.p);
      const lateCounts = Math.round((Math.max(...late) - Math.min(...late)) * B.enc);
      const final = ps[ps.length - 1];
      let stillFrom = null;
      for (let k = 0; k < win.length; k++) {
        if (win.slice(k).every((x) => Math.abs(x.p - final) * B.enc <= 1)) { stillFrom = win[k].wall - ack.t; break; }
      }
      const pressPos = lv.filter((x) => x.wall <= tPress).pop()?.p;
      const atAck = lv.filter((x) => x.wall <= ack.t).pop()?.p;
      const detail = `${win.length} samples in the 1 s after the ack (${ms(ack.t - tPress)} after the press): moved ` +
        `${rangeCounts} count(s), still (±1 count) from ${stillFrom === null ? 'never' : ms(stillFrom)} after the ack, ` +
        `${f3((final - pressPos) * 1000)} um past the press, ${f3((final - atAck) * 1000)} um past the last sample before the ack ` +
        `(braking from 3 mm/s at ${B.aMax} mm/s^2 takes ${brakeCounts} counts)`;
      p08.expect(win.length >= 20 && rangeCounts < 2 + latencyCounts + brakeCounts && lateCounts < 2,
        `${detail}; from 100 ms after the ack ${lateCounts} count(s)`,
        `after the ack the carriage moved ${rangeCounts} counts (want < 2 + ${latencyCounts} for the 3 ms the disable takes to land + ${brakeCounts} of braking) and ${lateCounts} ` +
          `from 100 ms on (want < 2): ${detail}`);
      // The store finishes the run on any page; how it ended is the question.
      const status = await awaitStatus(page, r.name, 'completed', 5000);
      p08.expect(status !== 'completed', `History row '${status}', not 'completed'`,
        `BUG-20: the run aborted by 'Disable motion' is filed '${status}' (expected not 'completed': the store marks every running→idle run ` +
          "completed, runTracking.ts:46-48 / useStore.ts:352-362, whatever page is open; nothing reads 'Test aborted: motion disabled')");
    });
    p08.record(book, 'HIL-SAFE-08');

    endingPart(2, 'a disable-abort');
    res = await freshRun(page, 'after a disable-abort');
    p06.expect(res.ok, res.text);

    // ── LIMIT-01: sample Max displacement 8 mm, +20 mm at 4 mm/s ──
    await pL.step('the limit', async () => {
      await H.zeroLength(page);
      await selectProfiles(page, 'GR-Limit', 'GR-Over');
      const issues = await limitIssues(page);
      const want = 'Motion profile displacement of 20 mm exceeds sample limit of 8 mm.';
      const warn = issues.find((i) => i.id === 'sample-displacement');
      pL.expect(warn && warn.text === `Sample${want}`, `limit-warnings: Sample '${want}'`,
        `limit-warnings ${JSON.stringify(issues)} (want Sample '${want}')`);
      const lv0 = await liveNow(page);
      const r = await startRun(page);
      pL.expect(Array.isArray(r.asked) && r.asked.includes('sample-displacement'), "Run asked 'Run past the limits?' (Run anyway)",
        `Run did not ask before running (asked ${JSON.stringify(r.asked)})`);
      if (!r.started) throw new Error(`the limit test did not start ('${r.message}')`);
      const end = await awaitEnding(page, r.t0, { timeoutMs: 20_000 });
      ending[3] = {
        ok: end.msg === 'Test stopped: sample limit exceeded',
        text: `ending 3 (sample limit): ${r.name} '${end.msg}'`,
      };
      const shown = await page.locator('.toast.WARN').filter({ hasText: /^\s*Test stopped: sample limit exceeded/ }).first()
        .waitFor({ timeout: 3000 }).then(() => true, () => false);
      const logged = await until(page, 'the notification in the app log', async () => {
        const msgs = tagged(await logSince(page, r.t0), 'proto', 'notification').map((e) => String(e.msg).trim());
        return msgs.length ? msgs : null;
      }, { timeoutMs: 3000 }).catch(() => []);
      pL.expect(end.msg === 'Test stopped: sample limit exceeded' && end.type === 'WARN' && shown &&
        logged.includes('Test stopped: sample limit exceeded'),
      "WARNING 'Test stopped: sample limit exceeded' (toast + log)",
      `firmware '${end.msg}' (${end.type}), toast shown ${shown}, notifications ${JSON.stringify(logged)}`);
      await until(page, 'testRunning false', async () => (await storeState(page))?.testRunning === false, { timeoutMs: 5000 });
      await awaitStill(page);
      await waitPageTime(page, 2500);
      const later = (await toastsSince(page, r.t0)).map((x) => x.msg);
      pL.expect(!later.includes('Test Complete!'), "no 'Test Complete!'", `'Test Complete!' also arrived: ${JSON.stringify(later)}`);
      const lv = await liveSince(page, lv0);
      const sMax = Math.max(...lv.map((x) => x.s));
      const sEnd = lv[lv.length - 1].s;
      pL.expect(sMax > 8.0 && sMax <= 8.2 && sEnd <= 8.2,
        `stopped at ${f3(sEnd)} mm (max ${f3(sMax)} mm) of the commanded 20`,
        `Sample Position peaked ${f3(sMax)} mm, rests ${f3(sEnd)} mm (want >8.0, <=8.2)`);
      await gotoControl(page);
      const idle = await page.getByText('Test: idle', { exact: true }).waitFor({ timeout: 5000 }).then(() => true, () => false);
      const enabled = await page.getByText('Motion: enabled', { exact: true }).isVisible();
      pL.expect(idle && enabled, "'Test: idle' + 'Motion: enabled'", `Control: Test idle ${idle}, Motion enabled ${enabled}`);
      const status = await awaitStatus(page, r.name, 'completed', 5000);
      pL.expect(status === 'completed', "row 'completed'", `row '${status}' (want 'completed')`);
      const d = await downloadRow(page, r.name, { artifact: `${S2}_${r.name}.csv` });
      if (!d.ok) throw new Error(`download of ${r.name}: ${d.outcome} ${d.msg ?? ''}`);
      const s = parseCsv(d.csv);
      const maxMm = Math.max(...s.pos) / 1000;
      pL.expect(s.rows > 50 && maxMm > 8.0 && maxMm < 8.5, `CSV max ${f3(maxMm)} mm over ${s.rows} rows`,
        `CSV max ${f3(maxMm)} mm over ${s.rows} rows (want 8.0 < max < 8.5)`);
    });
    pL.record(book, 'HIL-LIMIT-01');

    endingPart(3, 'a sample-limit stop');
    res = await freshRun(page, 'after a sample-limit stop');
    p06.expect(res.ok, res.text);

    // ── TEST-06 (4): a refused start, then a fresh run ──
    await p06.step('refused start', async () => {
      await selectProfiles(page, 'GR-Sample', 'GR-Refused');
      const r = await startRun(page);
      await waitPageTime(page, 1500);
      const status = await runRecord(page, r.name).then((x) => x?.status);
      const ran = (await statesSince(page, r.t0)).some((x) => x.testRunning);
      const ok = !r.started && /^Test failed/.test(r.message ?? '') && status === 'error' && !ran;
      ending[4] = {
        ok,
        text: ok ? `ending 4 (refused start): ${r.name} '${r.message}', row 'error'`
          : `ending 4 (refused start): started ${r.started}, runner '${r.message}', row '${status}', testRunning seen ${ran}`,
      };
    });
    endingPart(4, 'a refused start');
    res = await freshRun(page, 'after a refused start');
    p06.expect(res.ok, res.text);
    p06.record(book, 'HIL-TEST-06');
  });
}

// ── HIL-GAPS-RUNS-3: recorded linear motion ──

const S3 = 'HIL-GAPS-RUNS-3';
const S3_IDS = ['HIL-TEST-10', 'HIL-REC-03', 'HIL-REC-04', 'HIL-REC-05', 'HIL-TEST-13', 'HIL-TEST-12'];

/** The rest after move k: rows from its end to the next move's start (or the record's end). */
const restAfter = (s, mvs, k) => [mvs[k].i1, k + 1 < mvs.length ? mvs[k + 1].i0 : s.rows - 1];

/** Download run `name`'s CSV from History; throws when it does not download. */
async function csvOf(page, name, scenario) {
  const r = await downloadRow(page, name, { artifact: `${scenario}_${name}.csv` });
  if (!r.ok) throw new Error(`download of ${name}: ${r.outcome} ${r.msg ?? r.runError ?? ''}`);
  return r.csv;
}

async function scenarioRecorded(H) {
  await withScenario(H, S3, S3_IDS, async ({ page, book, B }) => {
    const p10 = parts();
    const pR3 = parts();
    const pR4 = parts();
    const pR5 = parts();
    const p13 = parts();
    const p12 = parts();

    const S = sampleProfile('GR-Sample');
    const ladder = [];
    for (let k = 1; k <= 17; k++) ladder.push(lin(0.25 * k, 10), lin(0, 10));
    await seed(page, {
      samples: [S],
      motions: [
        { name: 'GR-Frame', moves: [lin(5, 4), lin(2, 4), lin(-2.5, 4)] },
        { name: 'GR-FrameOld', moves: [oldRel(5, 4)] },
        { name: 'GR-Rec', moves: [lin(15, 5), dwell(500), lin(0, 10), dwell(500), lin(20, 20), dwell(500), lin(0, 20)] },
        { name: 'GR-Dwell', moves: [lin(10, 5), dwell(2000), lin(0, 5)] },
        { name: 'GR-NoDwell', moves: [lin(10, 5), lin(0, 5)] },
        {
          name: 'GR-Multi',
          sets: [
            set('A', 2, [lin(8, 10), lin(0, 10)]),
            set('B', 1, [lin(5, 10), lin(0, 10)]),
            set('C', 0, [lin(3, 10), lin(0, 10)]),
            { name: 'D', moves: [lin(2, 10), lin(0, 10)] },
            set('E', 1, ladder),
          ],
        },
      ],
    });
    const cnt = B.countUm;
    const arriveUm = (B.window + 1) * cnt;

    // ── TEST-10: Zero length at M = 3 mm; to 5, to 2, to -2.5 (sample frame) ──
    await p10.step('frame', async () => {
      await selectProfiles(page, 'GR-Sample', 'GR-FrameOld');
      const legacy = ((await page.getByTestId('legacy-profile').textContent().catch(() => '')) ?? '').trim();
      p10.expect(/uses "absoluteOrRelative"/.test(legacy) && await runButton(page).isDisabled(),
        `a relative move is refused as the old format ('${legacy.slice(0, 80)}…', Run disabled)`,
        `the old relative profile: legacy box '${legacy}', Run disabled ${await runButton(page).isDisabled()}`);
      await H.prepareManualControl(page);
      await H.fieldInput(page, 'Jog (mm)').fill('3');
      await H.fieldInput(page, 'Speed (mm/s)').fill('20');
      const setWas = await H.readoutNum(page, 'Machine Target');
      await press(page.getByRole('button', { name: '+ Jog up', exact: true }));
      await H.settleMotion(page, { setpointWas: Number.isFinite(setWas) ? setWas : null });
      await awaitStill(page);
      const mText = (await page.locator('.readout', { hasText: 'Machine Position' }).locator('.value').first().innerText()).trim();
      await press(page.getByRole('button', { name: 'Zero length', exact: true }));
      await H.awaitReadoutNear(page, 'Sample Position', 0, { eps: 0.0005 });
      const L = await liveLatest(page);
      const g = L.machinePosition - L.samplePosition;
      p10.expect(Math.abs(g - 3) <= 0.005, `Zero length at Machine ${mText} (gauge ${f3(g)} mm)`, `gauge length ${f3(g)} mm (want 3 mm)`);
      const lv0 = await liveNow(page);
      const r = await runToEnd(page, 'GR-Sample', 'GR-Frame', { timeoutMs: 30_000 });
      p10.expect(r.end?.msg === 'Test Complete!' && r.status === 'completed', `run ${r.name} completed`,
        `run ${r.name}: firmware '${r.end?.msg}', row '${r.status}'`);
      // The machine's targets (Machine Target, live): every one carries the gauge offset.
      const lv = await liveSince(page, lv0);
      const targets = [...new Set(lv.map((x) => Math.round(x.sp * 1000)))].map((x) => x / 1000);
      const wantT = [g + 5, g + 2, g - 2.5];
      const missing = wantT.filter((w) => !targets.some((t) => Math.abs(t - w) <= 0.001));
      p10.expect(missing.length === 0,
        `Machine Target took ${wantT.map(f3).join(', ')} (M+5, M+2, M-2.5)`,
        `Machine Target took ${JSON.stringify(targets.slice(0, 12))}; missing ${missing.map(f3).join(', ')} (want M+5, M+2, M-2.5 with M ${f3(g)})`);
      const s = parseCsv(await csvOf(page, r.name, S3));
      // The first move: the trajectory comes to rest at 5 (a reversal follows) and the carriage turns
      // there. An overshoot past 5.000 is allowed; within the Settling Time after the command reached
      // 5.000 the carriage is back inside the In-Position Window of it.
      const spMax = Math.max(...s.sp);
      const posMax = Math.max(...s.pos);
      const turnCounts = (posMax - 5000) / cnt;
      p10.expect(Math.abs(spMax - 5000) <= 1.0, `setpoint turns at ${um(spMax - 5000)} off 5.000`, `setpoint peaked at ${f3(spMax / 1000)} mm (want 5.000)`);
      const iSpPeak = s.sp.indexOf(spMax);
      let iBack = Math.max(iSpPeak, s.pos.indexOf(posMax));
      while (iBack < s.rows && s.pos[iBack] > spMax + B.windowUm + 1e-6) iBack += 1;
      const backMs = iBack < s.rows ? (s.t[iBack] - s.t[iSpPeak]) / 1000 : null;
      p10.expect(backMs !== null && backMs <= B.settlingMs,
        `the carriage turned ${turnCounts.toFixed(1)} counts (${um(posMax - 5000)}) past 5.000 and was back inside the ` +
          `${B.window}-count window ${ms(backMs ?? NaN)} after the command reached it (Settling Time ${ms(B.settlingMs)})`,
        `the carriage ran ${turnCounts.toFixed(1)} counts (${um(posMax - 5000)}) past 5.000 and ` +
          (backMs === null ? 'never came back inside the window' : `came back inside the ${B.window}-count window only ${ms(backMs)}`) +
          ` after the command reached it (want within the Settling Time, ${ms(B.settlingMs)})`);
      // Through 2.000 at speed: the next move continues down, so no stop there.
      const iPeak = s.sp.indexOf(spMax);
      const down = crossings(s, 2000, { i0: iPeak }).find((c) => c.dir === 'down');
      let vAt2 = NaN;
      if (down) {
        const j = indexAt(s, down.t);
        const a = Math.max(0, j - 20);
        const b = Math.min(s.rows - 1, j + 20);
        vAt2 = ((s.sp[a] - s.sp[b]) / (s.t[b] - s.t[a])) * 1000;
      }
      const flatAt2 = plateausOf(s, { minMs: 20 }).filter((p) => Math.abs(p.v - 2000) <= 2);
      p10.expect(vAt2 > 3 && flatAt2.length === 0, `passes Sample 2.000 at ${vAt2.toFixed(2)} mm/s (no stop there)`,
        `at Sample 2.000 the setpoint moved at ${vAt2.toFixed(2)} mm/s with ${flatAt2.length} plateau(s) there (want ~4 mm/s, no stop)`);
      // The last move: the command comes to rest on -2.500; a transient overshoot is allowed, and
      // within the Settling Time the encoder is inside the In-Position Window (one count of encoder
      // flicker on the window's edge at the end).
      const st = settleOnTarget(s, B.windowUm);
      p10.expect(Math.abs(st.target + 2500) <= 1.0 && st.settleMs !== null && st.settleMs <= B.settlingMs &&
          Math.abs(st.endOffUm) <= arriveUm,
        `ends at Sample -2.500 (setpoint ${um(st.target + 2500)} off): overshoot ${um(st.overshootUm)}, inside the ` +
          `${B.window}-count window ${ms(st.settleMs)} after the command arrived (Settling Time ${ms(B.settlingMs)}), ` +
          `encoder ${um(st.endOffUm)} from it at the end`,
        `ended at setpoint ${f3(st.target / 1000)} mm (want -2.500); overshoot ${um(st.overshootUm)}; ` +
          (st.settleMs === null ? 'the encoder never came inside the window' : `inside the ${B.window}-count window ${ms(st.settleMs)} after the command arrived`) +
          ` (want within ${ms(B.settlingMs)}); encoder ${um(st.endOffUm)} from it at the end (want within ${um(arriveUm)})`);
      await gotoRuns(page);
      await press(rowOf(page, r.name).getByRole('button', { name: 'View', exact: true }));
      const cell = page.locator('tr', { has: page.locator('td', { hasText: /^Gauge length$/ }) }).locator('td').nth(1);
      await cell.waitFor({ timeout: DEVICE_WAIT_MS });
      const shown = ((await cell.textContent()) ?? '').trim();
      p10.expect(shown === `${g.toFixed(3)} mm` && Math.abs(parseFloat(shown) - parseFloat(mText)) <= 0.001,
        `viewer 'Gauge length' ${shown} (zeroed at Machine ${mText})`,
        `viewer 'Gauge length' '${shown}' (want '${g.toFixed(3)} mm', the Machine Position ${mText} zeroed at)`);
    });
    p10.record(book, 'HIL-TEST-10');

    // ── REC-03/04/05: +15 @ 5, -15 @ 10, +20 @ 20, -20 @ 20 from Sample 0 at Machine 0 ──
    await pR3.step('recorded linear motion', async () => {
      await H.zeroLength(page);
      const r = await runToEnd(page, 'GR-Sample', 'GR-Rec', { timeoutMs: 40_000 });
      if (r.end?.msg !== 'Test Complete!') throw new Error(`run ${r.name} ended '${r.end?.msg}'`);
      const s = parseCsv(await csvOf(page, r.name, S3));
      const mvs = movesOf(s);
      const want = [[15, 5], [-15, 10], [20, 20], [-20, 20]];
      if (mvs.length !== 4) throw new Error(`the record holds ${mvs.length} moves (want 4)`);
      const track = maxTracking(s);
      pR3.expect(track < 500, `tracking error ≤ ${um(track)} over all ${s.rows} rows`, `tracking error reached ${um(track)} (want <500 um)`);
      const A = B.aMax;
      mvs.forEach((mv, k) => {
        const [dMm, V] = want[k];
        const tag = `${dMm > 0 ? '+' : ''}${dMm} @ ${V}`;
        const n = distinctCount(s.sp.slice(mv.i0, mv.i1 + 1));
        const dist = mv.to - mv.from;
        const fromEnc = s.pos[mv.i0];
        const ramps = rampFit(s, mv, V);
        const t0 = Number.isFinite(ramps.t0) ? ramps.t0 : s.t[mv.i0 + 1] / 1e6 - Math.sqrt((2 * cnt) / (A * 1000));
        const { tTotal } = trapezoidTimes(dist, V * 1000, A * 1000);
        const idealAt = (tS) => mv.from + trapezoidTravelUm(dist, V * 1000, A * 1000, Math.max(0, tS - t0));
        const fit = fitDelayMaxError(s.t, s.sp, idealAt, {
          tMinS: t0 - 0.005, tMaxS: t0 + tTotal + 0.005, delayMinS: -0.02, delayMaxS: 0.02,
        });
        const rampOk = Math.abs(ramps.acc - A) / A < 0.1 && Math.abs(ramps.dec - A) / A < 0.1;
        const bound = Math.max(15 * V, 0.025 * Math.abs(dist));
        const [, j] = restAfter(s, mvs, k);
        const tail = [];
        for (let i = Math.max(mv.i1, j - 50); i <= j; i++) tail.push(Math.abs(s.pos[i] - s.sp[i]));
        const arrive = Math.max(...tail);
        // The setpoint travels the move to within 2 counts; the encoder starts where the last move
        // left it, which may be anywhere inside the arrival band (window + 1 count), so the
        // encoder-measured travel gets that band plus a count.
        const okMove = n > 50 && fit.n > 50 && Math.abs(dist - dMm * 1000) <= 2 * cnt &&
          Math.abs(mv.to - fromEnc - dMm * 1000) <= arriveUm + cnt &&
          rampOk && fit.worst <= bound && arrive <= arriveUm;
        pR3.expect(okMove,
          `${tag}: ${n} setpoints, ramps ${ramps.acc.toFixed(1)}/${ramps.dec.toFixed(1)} mm/s², trapezoid worst ${um(fit.worst)} ` +
            `@ ${(fit.delayS * 1e3).toFixed(1)} ms (bound ${um(bound)}; setpoint ran ${um(ramps.overshootUm)} past the target), arrives ${um(arrive)}`,
          `${tag}: ${n} distinct setpoints (want >50), moved ${f3(dist / 1000)} mm from setpoint / ${f3((mv.to - fromEnc) / 1000)} from encoder ` +
            `(want ${dMm}), ramps ${ramps.acc.toFixed(1)}/${ramps.dec.toFixed(1)} mm/s² (want ${A}±10%, ${ramps.nAcc}/${ramps.nDec} rows), ` +
            `trapezoid fit over ${fit.n} rows, trapezoid worst ${um(fit.worst)} (bound ${um(bound)}), ` +
            `encoder at rest ${um(arrive)} from the setpoint (want ≤${um(arriveUm)})`);
      });

      // REC-04: from the true start of the 15 mm at 5 mm/s move.
      const fromStart = (mv, dirSign) => {
        const rest = s.pos[mv.i0];
        let i = mv.i0;
        while (i < s.rows && Math.abs(s.pos[i] - rest) < 5 * cnt) i += 1;
        const tS = s.t[i];
        const pS = s.pos[i];
        return (dtS) => (dirSign * (valueAt(s, 'pos', tS + dtS * 1e6) - pS)) / 1000;
      };
      const at4 = fromStart(mvs[0], 1);
      const d1 = at4(1);
      const d2 = at4(2);
      const trap4 = (t) => trapezoidTravelUm(15000, 5000, A * 1000, t) / 1000;
      pR4.expect(Math.abs(d1 - 5) < 2 && Math.abs(d2 - 10) < 2,
        `from the first 5 counts of motion: ${f3(d1)} mm at +1 s, ${f3(d2)} mm at +2 s (trapezoid ${f3(trap4(1))}/${f3(trap4(2))})`,
        `from the start of motion: ${f3(d1)} mm at +1 s (want 5±2), ${f3(d2)} mm at +2 s (want 10±2)`);
      // REC-05: V = min(10, Vmax) with the profile's acceleration.
      const V5 = Math.min(10, B.vMax);
      const trap = (d) => (d < V5 / A ? (A * d * d) / 2 : V5 * d - (V5 * V5) / (2 * A));
      const at5 = fromStart(mvs[1], -1);
      const e1 = at5(0.1);
      const e4 = at5(0.4);
      const dt = medianDt(s);
      pR5.expect(Math.abs(e1 - trap(0.1)) < 0.7 && Math.abs(e4 - trap(0.4)) < 1.0 && Math.abs(dt - 1000) <= 10,
        `-15 @ ${V5}: ${f3(e1)} mm at +100 ms (trapezoid ${f3(trap(0.1))}), ${f3(e4)} mm at +400 ms (${f3(trap(0.4))}); rows every ${dt} us`,
        `-15 @ ${V5}: ${f3(e1)} mm at +100 ms (want ${f3(trap(0.1))}±0.7), ${f3(e4)} mm at +400 ms (want ${f3(trap(0.4))}±1.0); ` +
          `median row spacing ${dt} us (want 1000)`);
    });
    pR3.record(book, 'HIL-REC-03');
    for (const p of [pR4, pR5]) if (p.size === 0) p.bad('not checked: the recorded run failed before it (see HIL-REC-03)');
    pR4.record(book, 'HIL-REC-04');
    pR5.record(book, 'HIL-REC-05');

    // ── TEST-13: a 2000 ms dwell, with and without ──
    await p13.step('dwell', async () => {
      const w = await runToEnd(page, 'GR-Sample', 'GR-Dwell', { timeoutMs: 30_000 });
      const sw = parseCsv(await csvOf(page, w.name, S3));
      const n = await runToEnd(page, 'GR-Sample', 'GR-NoDwell', { timeoutMs: 30_000 });
      const sn = parseCsv(await csvOf(page, n.name, S3));
      p13.expect(w.end?.msg === 'Test Complete!' && n.end?.msg === 'Test Complete!', `runs ${w.name} (dwell), ${n.name} (none) complete`,
        `runs ended '${w.end?.msg}' / '${n.end?.msg}'`);
      const peakHold = (x) => {
        const vmax = Math.max(...x.sp);
        const top = plateausOf(x, { minMs: 1 }).filter((p) => p.v > vmax - 30).reduce((b, p) => (p.ms > b.ms ? p : b));
        let ia = top.i0;
        while (ia < top.i1 && Math.abs(x.pos[ia] - x.sp[ia]) > B.windowUm + 0.01) ia += 1;
        const seg = x.pos.slice(ia, top.i1 + 1);
        return { ms: top.ms, settleMs: (x.t[ia] - x.t[top.i0]) / 1000, spreadUm: Math.max(...seg) - Math.min(...seg), top };
      };
      const hw = peakHold(sw);
      // The dwell timer starts once the move before the G4 has arrived and
      // settled (encoder within the In-Position Window: app_motion settle-before-dwell,
      // the owner's decision), so the dwell is judged from that arrival to
      // the departure (the setpoint leaving the plateau); the plateau seen
      // in the CSV is that plus the arrival settle.
      const dwellMs = hw.ms - hw.settleMs;
      const pMid = median(sw.pos.slice(hw.top.i0, hw.top.i1 + 1));
      let ia = Math.round((hw.top.i0 + hw.top.i1) / 2);
      let ib = ia;
      while (ia > 0 && Math.abs(sw.pos[ia - 1] - pMid) <= 10) ia -= 1;
      while (ib < sw.rows - 1 && Math.abs(sw.pos[ib + 1] - pMid) <= 10) ib += 1;
      const flatMs = (sw.t[ib] - sw.t[ia]) / 1000;
      p13.expect(Math.abs(dwellMs - 2000) <= 50 && hw.settleMs <= B.settlingMs && hw.spreadUm <= 20,
        `the dwell holds ${ms(dwellMs)} from arrival (encoder within the In-Position Window) to departure, after a ${ms(hw.settleMs)} arrival settle ` +
          `(plateau ${ms(hw.ms)}; within ±10 um for ${ms(flatMs)}), spread ${um(hw.spreadUm)}`,
        `the dwell held ${ms(dwellMs)} from arrival to departure (want 2000±50), arrival settle ${ms(hw.settleMs)} (want ≤ the Settling Time, ${ms(B.settlingMs)}), ` +
          `plateau ${ms(hw.ms)}, spread ${um(hw.spreadUm)} (want ≤20 um); flat within ±10 um for ${ms(flatMs)}`);
      const durW = (sw.t[sw.rows - 1] - sw.t[0]) / 1e6;
      const durN = (sn.t[sn.rows - 1] - sn.t[0]) / 1e6;
      const wantGrow = 2 + hw.settleMs / 1000;
      p13.expect(Math.abs(durW - durN - wantGrow) <= 0.1, `duration ${s3(durW)} vs ${s3(durN)} without: +${s3(durW - durN)} (2 s + the ${ms(hw.settleMs)} settle)`,
        `duration ${s3(durW)} vs ${s3(durN)} without the dwell: +${s3(durW - durN)} (want ${s3(wantGrow)}±0.1: 2 s plus the ${ms(hw.settleMs)} arrival settle)`);
    });
    p13.record(book, 'HIL-TEST-13');

    // ── TEST-12: sets, executions (2, 1, 0, missing) and 34 moves past one batch ──
    await p12.step('multi-set', async () => {
      const r = await runToEnd(page, 'GR-Sample', 'GR-Multi', { timeoutMs: 60_000 });
      const es = await logSince(page, r.t0);
      const prog = dataOf(tagged(es, 'proto', 'test-program')[0]);
      const done = dataOf(tagged(es, 'proto', 'upload-done')[0]);
      const moveTx = txOf(es, 'WRITE_TEST_MOVE').length;
      const odd = (await toastsSince(page, r.t0)).filter((x) => /^Test (aborted|stopped)/.test(x.msg)).map((x) => x.msg);
      p12.expect(prog.opcodes?.G1 === 44 && prog.endsWithG122 === true && done.batches >= 2 && moveTx >= 3 &&
        r.end?.msg === 'Test Complete!' && odd.length === 0,
      `program: ${prog.opcodes?.G1} G1 (A 2×2 + B 2 + C 2 + D 2 + E 34: C (executions 0) and D (none) each run once), ` +
        `ends G122, ${done.batches} batches (${moveTx} TEST_MOVE frames), 'Test Complete!'`,
      `program G1 ${prog.opcodes?.G1} (want 44: C (executions 0) and D (missing) run once), endsWithG122 ${prog.endsWithG122}, batches ${done.batches} (want ≥2), ` +
        `TEST_MOVE frames ${moveTx}, firmware '${r.end?.msg}', also ${JSON.stringify(odd)}`);
      const rec = await runRecord(page, r.name);
      const sets = (rec?.gcode ?? []).filter((l) => /^; Set /.test(l));
      p12.ok(`G-code set headers ${JSON.stringify(sets)}`);
      const s = parseCsv(await csvOf(page, r.name, S3));
      const base = s.sp[0];
      const ex = extremes(s.t, s.sp.map((x) => x - base), 100);
      // A ×2, B, C once (executions 0), D once (missing), then E's ladder.
      const want = [8, 8, 5, 3, 2, ...Array.from({ length: 17 }, (_, k) => 0.25 * (k + 1))];
      const maxes = ex.filter((e) => e.kind === 'max');
      const mins = ex.filter((e) => e.kind === 'min');
      const okPeaks = maxes.length === want.length && maxes.every((e, k) => Math.abs(e.v / 1000 - want[k]) <= 0.02) &&
        mins.length === want.length - 1 && mins.every((e) => Math.abs(e.v) <= 20);
      p12.expect(okPeaks, `peaks in order ${maxes.map((e) => (e.v / 1000).toFixed(2)).join(',')}, back to 0 between`,
        `peaks ${maxes.map((e) => (e.v / 1000).toFixed(3)).join(',')} (want ${want.join(',')}), ` +
          `troughs ${mins.map((e) => (e.v / 1000).toFixed(3)).join(',')}`);
      const tEndAB = mins[2]?.t;
      if (tEndAB) {
        const ab = sliceRows(s, 0, indexAt(s, tEndAB));
        const path = resampledPathMm(ab.t, ab.pos);
        p12.expect(path >= 35 && path <= 50, `sets A×2 + B (42 mm commanded) measure ${path.toFixed(1)} mm of path`,
          `sets A×2 + B: path ${path.toFixed(1)} mm (want 35-50)`);
      } else {
        p12.bad('could not find the end of set B in the record');
      }
    });
    p12.record(book, 'HIL-TEST-12');
  });
}

// ── HIL-GAPS-RUNS-4: waveforms ──

const S4 = 'HIL-GAPS-RUNS-4';
const S4_IDS = ['HIL-TEST-15', 'HIL-TEST-14', 'HIL-SERVO-02', 'HIL-SERVO-03'];

/** Old-format waveform moves main refuses (legacyProfile.ts:13-40). */
const oldWave = (p) => ({
  moveType: 'math',
  moveParameters: { position: 0, velocity: 0, time: 0, waveform: 'sine', amplitude: 1, frequency: 0.5, ...p },
});

/** What the editor and the runner do with an old-format profile: { open, legacy, runDisabled, previewDisabled, imported }. */
async function refusedEverywhere(page, sampleSerial, motion) {
  // Load, in the Motion profiles editor.
  await page.goto(`${APP_URL}#/about`);
  await page.goto(`${APP_URL}#/create`);
  const load = page.locator('select', { has: page.locator('option', { hasText: 'Load saved profile…' }) });
  await load.locator(`option[value="m-${motion.name}"]`).waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
  await load.selectOption(`m-${motion.name}`);
  const msg = page.getByTestId('create-message');
  const open = await msg.waitFor({ timeout: 3000 }).then(async () => ((await msg.textContent()) ?? '').trim(), () => '(nothing said)');
  // Import, in the editor.
  const body = Buffer.from(JSON.stringify({ name: motion.name, description: '', sets: motion.sets ?? [{ name: 'Set', executions: 1, moves: motion.moves }] }));
  await page.locator('input[accept*=".mp"]').setInputFiles({ name: `${motion.name}.mp`, mimeType: 'application/json', buffer: body });
  const imported = await until(page, 'the import refused', async () => {
    const t = ((await msg.textContent().catch(() => '')) ?? '').trim();
    return t.startsWith('Motion profile not imported') ? t : null;
  }, { timeoutMs: 3000 }).catch(async () => ((await msg.textContent().catch(() => '')) ?? '').trim());
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    useStore.getState().setUnsavedWork(null);
  });
  // Run, in the runner.
  await selectProfiles(page, sampleSerial, motion.name);
  const box = page.getByTestId('legacy-profile');
  const legacy = (await box.count()) ? ((await box.textContent()) ?? '').trim() : '';
  return { open, imported, legacy, runDisabled: await runButton(page).isDisabled(), previewDisabled: await previewButton(page).isDisabled() };
}

/** Run raw G-code through the app's device client (no runner: what the editor can no longer author). */
async function runRaw(page, gcode, id, gauge) {
  return page.evaluate(async ({ gcode, id, gauge }) => {
    const { deviceClient } = await import('/src/device/session.ts');
    await deviceClient.setMotionEnabled(true);
    return deviceClient.runTest({ gcode, gcodeId: id, testDataId: id, gaugeLengthMm: gauge });
  }, { gcode, id, gauge });
}

async function scenarioWaves(H) {
  await withScenario(H, S4, S4_IDS, async ({ page, book, B }) => {
    const p15 = parts();
    const p14 = parts();
    const pS2 = parts();
    const pS3 = parts();
    const cnt = B.countUm;

    const S = sampleProfile('GR-Sample');
    const LEGACY = {
      hold: { name: 'GR-OldHold', moves: [oldWave({ dwellHigh: 1, dwellLow: 1 })], key: 'dwellHigh' },
      skew: { name: 'GR-OldSkew', moves: [oldWave({ skew: 0.75 })], key: 'skew' },
      cycles: { name: 'GR-OldCycles', moves: [oldWave({ cycles: 2.6 })], key: 'cycles' },
      tri: { name: 'GR-OldTri', moves: [oldWave({ waveform: 'triangle' })], key: 'triangle' },
    };
    await seed(page, {
      samples: [S, sampleProfile('GR-Fast', { maxVelocity: 100 })],
      motions: [
        ...Object.values(LEGACY),
        // 2.5 s of a slow pull, so the run is seen running, then a wave beyond the bench (37.7 mm/s, 474 mm/s²).
        { name: 'GR-FwRefuse', sets: [set('Pull', 1, [lin(5, 2)]), set('Wave', 1, [sine(3, 2)])] },
        // TEST-14: to Sample 5, then a 2 mm, 0.2 Hz sine twice (one G123 C2), then 0.5 s.
        { name: 'GR-Sine', sets: [set('To 5', 1, [lin(5, 5)]), set('Wave', 2, [sine(2, 0.2)]), set('Rest', 1, [dwell(500)])] },
      ],
    });

    await H.zeroLength(page);

    // ── TEST-15, SERVO-02, SERVO-03: the app side ──
    for (const [k, prof] of Object.entries(LEGACY)) {
      const r = await refusedEverywhere(page, 'GR-Sample', prof);
      const keyRe = k === 'tri'
        ? /set 1, move 1 is a "triangle" waveform, which is no longer supported \(sine, sigmoid and chirp are\); rebuild this profile\./
        : new RegExp(`set 1, move 1 uses "${prof.key}", from the old motion-profile format`);
      const ok = keyRe.test(r.open) && r.open.startsWith('Motion profile not opened:') && keyRe.test(r.imported) &&
        r.imported.startsWith('Motion profile not imported:') && keyRe.test(r.legacy) && r.runDisabled && r.previewDisabled;
      const line = `${prof.name}: Load '${r.open.slice(0, 70)}…', Import '${r.imported.slice(0, 40)}…', Run box '${r.legacy.slice(0, 40)}…', ` +
        `Run ${r.runDisabled ? 'disabled' : 'ENABLED'}, Preview ${r.previewDisabled ? 'disabled' : 'ENABLED'}`;
      p15.expect(ok, `refused as the old format at load, import and run: ${line}`, `${line} (want each to name the move and refuse)`);
      if (k === 'hold' || k === 'skew') pS2.expect(ok, `${prof.name} (${prof.key}) refused as the old format`, line);
      if (k === 'tri') pS3.expect(ok, `'triangle' refused: ${r.legacy.replace(/^.*?set 1/, 'set 1').slice(0, 140)}`, line);
    }
    // The editor offers no hold, skew or triangle: Sine, Sigmoid, Chirp; Amplitude + Frequency for a sine.
    await page.goto(`${APP_URL}#/about`);
    await page.goto(`${APP_URL}#/create`);
    const move = page.locator('.move-row').first();
    await move.locator('select').first().selectOption('math');
    const wf = move.locator('label.field', { hasText: 'Waveform' }).locator('select');
    await wf.waitFor({ timeout: DEVICE_WAIT_MS });
    const options = (await wf.locator('option').allTextContents()).map((x) => x.trim());
    const labels = await move.locator('label.field').evaluateAll((ls) => ls.map((l) => (l.firstChild?.textContent ?? '').trim()));
    const noHoldSkew = !labels.some((l) => /hold|skew|cycles|centre|center/i.test(l));
    pS2.expect(noHoldSkew && JSON.stringify(labels) === JSON.stringify(['Waveform', 'Amplitude (mm)', 'Frequency (Hz)']),
      `the editor's sine has only ${JSON.stringify(labels)}: no hold or skew fields`, `the editor's waveform fields ${JSON.stringify(labels)}`);
    pS3.expect(JSON.stringify(options) === JSON.stringify(['Sine', 'Sigmoid', 'Chirp']),
      `the editor offers ${options.join(', ')}`, `the editor's waveforms ${JSON.stringify(options)} (want Sine, Sigmoid, Chirp)`);
    p15.expect(noHoldSkew, 'holds, skew and cycles cannot be authored', `the editor's waveform fields ${JSON.stringify(labels)}`);
    await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      useStore.getState().setUnsavedWork(null);
    });
    // A chirp with W1, H, L or S, in raw G-code.
    const chirp = await page.evaluate(async () => {
      const g = await import('/src/domain/gcode.ts');
      const out = {};
      for (const line of ['G123 A1 F0.5 C2 W1 E1', 'G123 A1 F0.5 C2 W0 H0.2 E1', 'G123 A1 F0.5 C2 W0 L0.2 E1', 'G123 A1 F0.5 C2 W0 S0.7 E1']) {
        try {
          g.validateWaveform(g.parseGcodeWaveform(line));
          out[line] = 'ok';
        } catch (e) {
          out[line] = e.message;
        }
      }
      return out;
    });
    const chirpOk = Object.values(chirp).every((m) => m === 'A chirp (E) must be a plain sine: no W1, H, L or S.');
    p15.expect(chirpOk, "a chirp with W1, H, L or S: 'A chirp (E) must be a plain sine: no W1, H, L or S.'", `chirp validation ${JSON.stringify(chirp)}`);

    // ── TEST-15, firmware side: A=3 mm at 2 Hz after a 5 mm pull ──
    let fwOk = false;
    await p15.step('firmware refusal', async () => {
      const lv0 = await liveNow(page);
      const start = (await liveLatest(page)).machinePosition;
      await selectProfiles(page, 'GR-Fast', 'GR-FwRefuse');
      const issues = await limitIssues(page);
      const wantV = 'Motion profile speed of 37.7 mm/s exceeds machine limit of 30 mm/s.';
      const wantA = 'Motion profile acceleration of 473.74 mm/s² exceeds machine limit of 200 mm/s².';
      p15.expect(issues.some((i) => i.text.endsWith(wantV)) && issues.some((i) => i.text.endsWith(wantA)),
        `Run warns '${wantV}' and '${wantA}'`, `limit-warnings ${JSON.stringify(issues.map((i) => i.text))} (want '${wantV}', '${wantA}')`);
      const r = await startRun(page);
      p15.expect(Array.isArray(r.asked) && r.asked.includes('machine-velocity') && r.asked.includes('machine-acceleration'),
        "and asks 'Run past the limits?'", `Run asked ${JSON.stringify(r.asked)}`);
      if (!r.started) throw new Error(`the run did not start ('${r.message}')`);
      const end = await awaitEnding(page, r.t0, { timeoutMs: 20_000 });
      await until(page, 'testRunning false', async () => (await storeState(page))?.testRunning === false, { timeoutMs: 5000 });
      await awaitStill(page);
      await waitPageTime(page, 3000);
      const said = (await toastsSince(page, r.t0)).map((x) => `${x.type} '${x.msg}'`);
      const complete = said.some((x) => x.includes("'Test Complete!'"));
      p15.expect(WAVE_REFUSED.test(end.msg) && end.type === 'WARN' && !complete,
        `firmware: WARNING '${end.msg}', no 'Test Complete!'`,
        `firmware said ${JSON.stringify(said)} (want WARN '${WAVE_REFUSED_TEXT}' and no 'Test Complete!')`);
      // Refused before anything moves: the 5 mm pull ahead of the wave does not run either.
      const lv = await liveSince(page, lv0);
      const off = lv.map((x) => x.p - start);
      const lo = Math.min(...off);
      const hi = Math.max(...off);
      p15.expect(hi - lo <= 0.02,
        `nothing moved: the carriage stayed within ${um((hi - lo) * 1000)} of where it started`,
        `the carriage moved ${f3(lo)}..${f3(hi)} mm from where it started (want nothing to move, ±0.02)`);
      const st = await storeState(page);
      p15.expect(st && !st.testRunning, "'Test: idle'", `state ${JSON.stringify(st)}`);
      const status = await awaitStatus(page, r.name, 'completed', 5000);
      p15.expect(status !== 'completed', `refused run's row '${status}'`,
        `BUG-20: the firmware-refused run ${r.name} is filed '${status}' (expected not 'completed': the store marks any ` +
          "running→idle edge completed, runTracking.ts:46-48, and nothing reads the refusal)");
      const refusedRec = await runRecord(page, r.name);
      const why = refusedRec?.errorMessage ?? '';
      p15.expect(/^the machine refused its program: line \d+ \(G123 [^;)]*\) is a waveform too fast for the machine or the sample\.$/.test(why),
        `the row's reason names the G123 line: '${why}'`,
        `the refused run's reason reads '${why}' (want the G123 line the program check names)`);
      fwOk = true;
    });

    // ── The next test, at once: TEST-14's sine ──
    let s = null;
    let wv = null;
    await p15.step('the next test', async () => {
      const startSample = (await liveLatest(page)).samplePosition;
      await selectProfiles(page, 'GR-Sample', 'GR-Sine');
      // Planned from where the sample starts, as the runner plans it
      // (generateTestGcode(profile, startExtensionMm)).
      const gcode = await page.evaluate(async ({ profile, start }) => {
        const { generateTestGcode } = await import('/src/domain/testProfile.ts');
        return generateTestGcode(profile, start);
      }, { start: startSample, profile: { name: 'GR-Sine', description: '', sets: [set('To 5', 1, [lin(5, 5)]), set('Wave', 2, [sine(2, 0.2)]), set('Rest', 1, [dwell(500)])], sampleProfile: S } });
      const r = await startRun(page);
      if (!r.started) throw new Error(`the sine run did not start ('${r.message}')`);
      const end = await awaitEnding(page, r.t0, { timeoutMs: 60_000 });
      const status = await awaitStatus(page, r.name, 'completed', 8000);
      p15.expect(fwOk && end.msg === 'Test Complete!' && status === 'completed',
        `the next test ${r.name} ran normally ('Test Complete!', row 'completed')`,
        `the next test ${r.name}: firmware '${end.msg}', row '${status}'`);
      p14.expect(end.msg === 'Test Complete!', "'Test Complete!'", `the sine run ended '${end.msg}'`);
      const rec = await runRecord(page, r.name);
      s = parseCsv(await csvOf(page, r.name, S4));
      wv = { name: r.name, startSample, gcode, rec };
    });

    if (s && s.rows > 1000) {
      // ── TEST-14 ──
      const motionLines = (wv.rec?.gcode ?? []).filter((l) => /^G\d/.test(l)).map((l) => l.split(';')[0].trim());
      const iWave = motionLines.findIndex((l) => l.startsWith('G123'));
      p14.expect(JSON.stringify(motionLines) === JSON.stringify(['G90', 'G1 X5 F5', 'G123 A2 F0.2 C2 W0', 'G4 P500', 'G122']),
        `program ${motionLines.join(' | ')}: no ramp, one 'G123 A2 F0.2 C2 W0'`,
        `program ${JSON.stringify(motionLines)} (want G90 | G1 X5 F5 | G123 A2 F0.2 C2 W0 | G4 P500 | G122)`);
      // The Preview chart's swing (the same generator's distance series, GcodePreview).
      const tWave = wv.gcode.time.findIndex((t, i) => i > 0 && wv.gcode.distance[i] > 5.0001);
      const prevMax = Math.max(...wv.gcode.distance);
      const prevMinAfter = tWave > 0 ? Math.min(...wv.gcode.distance.slice(tWave)) : NaN;
      p14.expect(Math.abs(prevMax - 9) < 0.01 && Math.abs(prevMinAfter - 5) < 0.01,
        `the Preview chart swings 5 → ${f3(prevMax)} → 5`, `the Preview chart: max ${f3(prevMax)}, min after the rise ${f3(prevMinAfter)} (want 9 and 5)`);
      // The wave in the record: from rest at 5 up to 9 and back, twice.
      const startUm = 5000;
      const A = 2000;
      const c = startUm + A;
      // The rest before the wave is the G1 X5's arrival settle, or, when the carriage is at 5
      // already, where the record starts (a test starts moving once its recording is open, so
      // the record may hold only a few ms of it). The rest after is the G4 P500.
      const atStart = plateausOf(s, { minMs: 5 }).filter((p) => Math.abs(p.v - startUm) <= 2);
      const after = atStart.filter((p) => p.ms >= 30).at(-1);
      const before = atStart.find((p) => after && p.i1 < after.i0);
      if (!before || !after) {
        p14.bad(`could not find the rests at 5 before and after the wave (record starts at ${f3(s.sp[0] / 1000)} mm, ${atStart.length} plateaus of 5 ms at 5.000)`);
      } else {
        const i0 = before.i1;
        const i1 = after.i0;
        const tr = traversesOf(s, c, A, { shape: 'sine', i0, i1 });
        const N = 2;
        p14.expect(tr.up.length === N && tr.down.length === N,
          `${N} cycles: ${tr.up.length} up + ${tr.down.length} down traverses`,
          `traverses ${tr.up.length} up / ${tr.down.length} down (want ${N}/${N})`);
        const firstUp = tr.up[0];
        p14.expect(firstUp && (!tr.down[0] || firstUp.start < tr.down[0].start),
          'rises first (toward tension)', `the first traverse is not up (up ${firstUp?.start}, down ${tr.down[0]?.start})`);
        const crests = [];
        for (let k = 0; k < tr.up.length; k++) {
          const a = indexAt(s, tr.up[k].tB * 1e6);
          const b = indexAt(s, (tr.down[k]?.tA ?? tr.up[k].end + 0.5) * 1e6);
          crests.push(Math.max(...s.pos.slice(a, b + 1)));
        }
        const waveRows = s.pos.slice(i0, i1 + 1);
        const lowest = Math.min(...waveRows);
        p14.expect(crests.length === N && crests.every((x) => Math.abs(x - (c + A)) <= 20),
          `crests ${crests.map((x) => f3(x / 1000)).join(', ')} (2A above 5: 9.000)`,
          `crests ${crests.map((x) => f3(x / 1000)).join(', ')} (want 9.000 ±0.02)`);
        p14.expect(startUm - lowest <= B.windowUm + cnt,
          `never below 5 by more than the In-Position Window (lowest ${um(lowest - startUm)})`,
          `went ${um(startUm - lowest)} below 5 (want ≤ ${um(B.windowUm + cnt)})`);
        const T = 5;
        const periods = [];
        for (let k = 1; k < tr.up.length; k++) periods.push(tr.up[k].start - tr.up[k - 1].start);
        for (let k = 1; k < tr.down.length; k++) periods.push(tr.down[k].start - tr.down[k - 1].start);
        p14.expect(periods.length >= 2 && periods.every((p) => Math.abs(p - T) <= 0.01 * T),
          `period ${periods.map((p) => p.toFixed(3)).join(', ')} s (1/f = ${T})`, `periods ${periods.map((p) => p.toFixed(3)).join(', ')} s (want ${T}±1%)`);
        const waveS = (tr.down.at(-1)?.end ?? NaN) - (firstUp?.start ?? NaN);
        const restAt = (after.t0 - before.t1) / 1e6;
        p14.expect(Math.abs(waveS - N * T) <= 0.05 && restAt - N * T <= 0.6,
          `the wave took ${s3(waveS)} (N/f = ${N * T} s), at rest again ${s3(restAt)} after it left 5`,
          `the wave took ${s3(waveS)}, rest again after ${s3(restAt)} (want ${N * T} s + a short settle)`);
        // The wave starts from rest where the carriage settled, inside the In-Position Window
        // of its setpoint at 5 (which is 5 to the nearest whole count), and ends there.
        const waveStartUm = s.pos[before.i1];
        const restSetUm = s.sp[before.i1];
        const tailRows = [];
        for (let i = after.i0; i <= after.i1; i++) tailRows.push(Math.abs(s.pos[i] - waveStartUm) / cnt);
        const arrivedCounts = Math.abs(waveStartUm - restSetUm) / cnt;
        p14.expect(arrivedCounts <= B.window + 1 && median(tailRows) <= B.window && Math.max(...tailRows) <= B.window + 1,
          `starts ${arrivedCounts.toFixed(0)} counts from its setpoint at 5 and ends at rest there: ${median(tailRows).toFixed(1)} counts (max ${Math.max(...tailRows).toFixed(0)}) from where it started`,
          `started ${arrivedCounts.toFixed(1)} counts from its setpoint at 5 (${f3(restSetUm / 1000)} mm); at the end: median ${median(tailRows).toFixed(1)} / max ${Math.max(...tailRows).toFixed(0)} counts from where it started (window ${B.window})`);
        if (firstUp && tr.down.at(-1)) {
          const fit = sineFit(s, 0.2, { key: 'pos', i0: indexAt(s, firstUp.start * 1e6), i1: indexAt(s, tr.down.at(-1).end * 1e6) });
          p14.expect(fit.r2 > 0.8 && fit.h3ratio < 0.06 && Math.abs(fit.mean - c) <= 20,
            `shape: R² ${fit.r2.toFixed(4)}, h3/h1 ${fit.h3ratio.toFixed(4)}, mean ${um(fit.mean - c)} off start + A`,
            `shape: R² ${fit.r2.toFixed(4)} (want >0.8), h3/h1 ${fit.h3ratio.toFixed(4)} (want <0.06), mean ${um(fit.mean - c)} off start + A`);
          await p14.step('assertSineMatch', async () => {
            const slice = sliceRows(s, i0, i1);
            assertSineMatch({ time: slice.t, pos: slice.pos }, { amplitudeMm: 2, frequencyHz: 0.2, cycles: 2, centreMm: c / 1000 }, 'GR-Sine');
          });
        }
      }
      keep(`${S4}_${wv.name}_program.json`, { motionLines, iWave });
    } else {
      p14.bad('the sine run left no record to analyse');
    }

    // ── SERVO-03 / SERVO-02: the firmware's triangle and hold + skew, by raw G-code ──
    await pS3.step('raw waveforms', async () => {
      const L = await liveLatest(page);
      const gauge = L.machinePosition - L.samplePosition;
      const id = 'GRW4RX';
      const base = await maxNotificationId(page);
      const prog = ['G90', 'G123 A2 F0.2 C2 W1', 'G4 P1000', 'G123 A2 F0.2 C2 W0 H1 S0.75', 'G4 P500', 'G122'];
      const res = await runRaw(page, prog, id, gauge);
      if (!res.success) throw new Error(`the raw program was refused: ${res.error}`);
      const end = await until(page, 'the raw program ending', async () =>
        (await notificationsSince(page, base)).find((n) => END_RE.test(n.msg)) ?? null, { timeoutMs: 60_000, pollMs: 200 });
      if (end.msg !== 'Test Complete!') throw new Error(`the raw program ended '${end.msg}'`);
      await until(page, 'testRunning false', async () => (await storeState(page))?.testRunning === false, { timeoutMs: 5000 });
      await waitPageTime(page, 300);
      const d = await downloadDirect(page, id);
      if (!d.ok) throw new Error(`the raw program's recording: ${d.error}`);
      keep(`${S4}_${id}.csv`, d.csv);
      const r = parseCsv(d.csv);
      const A = 2000;
      const startUm = r.sp[0];
      const c = startUm + A;
      // The 1 s dwell between the two waves splits them.
      const rests = plateausOf(r, { minMs: 700 }).filter((p) => Math.abs(p.v - startUm) <= 3);
      if (rests.length < 1) throw new Error(`no 1 s rest at the start between the waves (${plateausOf(r, { minMs: 700 }).map((p) => f3(p.v / 1000)).join(',')})`);
      const split = rests[0];
      // W1: the triangle.
      const T = 5;
      const tau = T / 2;
      const ramp = 0.5 * (1 - Math.sqrt(1 - (8 * 2) / (B.aMax * tau * tau)));
      const tri = traversesOf(r, c, A, { shape: 'triangle', ramp, i0: 0, i1: split.i0 });
      pS3.expect(tri.up.length === 2 && tri.down.length === 2, 'raw W1: 2 cycles', `raw W1: ${tri.up.length} up / ${tri.down.length} down traverses (want 2/2)`);
      if (tri.up.length && tri.down.length) {
        const a0 = indexAt(r, tri.up[0].start * 1e6);
        const a1 = indexAt(r, tri.down.at(-1).end * 1e6);
        const seg = r.pos.slice(a0, a1 + 1);
        const p2p = (Math.max(...seg) - Math.min(...seg)) / 1000;
        let cross = 0;
        let dir = 0;
        for (const x0 of seg) {
          const x = x0 - c;
          if (x > 0.25 * A) { if (dir === -1) cross += 1; dir = 1; } else if (x < -0.25 * A) { if (dir === 1) cross += 1; dir = -1; }
        }
        const ratio = fundamentalRatio(r, 0.2, A, { key: 'pos', i0: a0, i1: a1 });
        const expected = triangleFundamentalRatio({ amplitudeMm: 2, frequencyHz: 0.2 }, B.aMax);
        pS3.expect(Math.abs(p2p - 4) <= 0.04 && cross >= 3 && ratio > 0.7 && ratio < 0.92 && Math.abs(ratio - expected) < 0.03,
          `raw W1 (the firmware's triangle): peak-to-peak ${f3(p2p)} mm, ${cross} midline crossings, fundamental/peak ${ratio.toFixed(3)} ` +
            `(planned trapezoid ${expected.toFixed(3)}, sine 1.000)`,
          `raw W1: peak-to-peak ${f3(p2p)} mm (want 4.000), ${cross} crossings (want ≥3), fundamental/peak ${ratio.toFixed(3)} ` +
            `(want ${expected.toFixed(3)}±0.03 inside 0.7-0.92)`);
        await pS3.step('assertWaveformExcursion', async () => {
          const sl = sliceRows(r, 0, split.i0);
          assertWaveformExcursion({ time: sl.t, pos: sl.pos }, { amplitudeMm: 2, cycles: 2, frequencyHz: 0.2, maxAccelMmS2: B.aMax }, 'raw W1');
        });
      }
      // W0 H1 S0.75: from rest at the trough, up, hold 1 s at the top, down; skew 0.75 is the down share of the 4 s of traverse.
      const hs = traversesOf(r, c, A, { shape: 'sine', i0: split.i1, i1: r.rows - 1 });
      const trav = T - 1;
      const tauD = trav * 0.75;
      const tauU = trav - tauD;
      const tol = 0.02;
      // The complete traverses (a partial one, run from or to the middle of the swing, is not counted).
      const tops = hs.up.map((u) => hs.down.find((d) => d.start >= u.end - 0.01)).map((d, k) => (d ? d.start - hs.up[k].end : NaN));
      pS2.expect(hs.down.length >= 1 && hs.up.length >= 1 && hs.down.every((d) => Math.abs(d.tau - tauD) <= tol) && hs.up.every((u) => Math.abs(u.tau - tauU) <= tol),
        `raw: down ${hs.down.map((d) => s3(d.tau)).join(',')} = 0.75 of the ${trav} s of traverse, up ${hs.up.map((u) => s3(u.tau)).join(',')}`,
        `raw: down ${hs.down.map((d) => s3(d.tau)).join(',')} (want ${tauD}±${tol}), up ${hs.up.map((u) => s3(u.tau)).join(',')} (want ${tauU}±${tol})`);
      pS2.expect(tops.filter(Number.isFinite).length >= 1 && tops.filter(Number.isFinite).every((x) => Math.abs(x - 1) <= tol),
        `raw: hold ${tops.filter(Number.isFinite).map(s3).join(',')} at the top`, `raw: top holds ${tops.map(s3).join(',')} (want 1±${tol})`);
      if (hs.up.length >= 2) {
        const period = hs.up[1].start - hs.up[0].start;
        pS2.expect(Math.abs(period - T) <= tol, `raw: each cycle ${s3(period)} = 1/f`, `raw: cycle ${s3(period)} (want ${T}±${tol})`);
      }
      // From rest at the trough: nothing may move before the first up traverse, and 2 whole cycles end back there.
      const iUp0 = hs.up[0] ? indexAt(r, hs.up[0].start * 1e6) : r.rows - 1;
      const before = r.sp.slice(split.i1, Math.max(split.i1 + 1, iUp0 - 5));
      const preMax = (Math.max(...before) - startUm) / 1000;
      const iPre = split.i1 + before.findIndex((x) => x - startUm > 50);
      // Where the last cycle ended: the setpoint's value when it last left the cycle's own shape (a fall faster than any traverse).
      const fall = (i) => ((r.sp[Math.max(0, i - 10)] - r.sp[i]) / ((r.t[i] - r.t[Math.max(0, i - 10)]) || 1)) * 1000; // mm/s
      let endFrom = NaN;
      for (let i = r.rows - 1; i > split.i1 + 10; i -= 1) {
        if (fall(i) > 8) {
          let j = i;
          while (j > split.i1 + 10 && fall(j) > 3) j -= 1;
          endFrom = r.sp[j];
          break;
        }
      }
      const ok = preMax <= 0.05 && hs.up.length === 2 && hs.down.length === 2;
      pS2.expect(ok,
        'raw: from rest at the trough, 2 whole cycles, back at rest there',
        `NEW BUG: the G123 with H1 S0.75 does not start from rest: ${preMax > 0.05 ? `${s3((r.t[iPre] ?? NaN) / 1e6)} into the record the setpoint left 5.000 for ` +
          `${f3(5 + preMax)} mm (a ${f3(preMax)} mm move at the follower's limits) and ran the wave from the middle of a down traverse` : 'it started in place'}; ` +
          `whole traverses ${hs.up.length} up / ${hs.down.length} down (want 2/2); ${Number.isFinite(endFrom) ? `the wave ended mid-traverse near ${f3(endFrom / 1000)} mm and fell back to the trough at the follower's limits` : 'no fast fall at the end'}. Period, top hold and skew are right; the start ` +
          'phase is not the trough (dev_servo_startWaveform, dev_servo.c:1504: startPhase for a rising start with holds/skew)');
      pS3.ok(`(raw program ${prog.join(' | ')} through deviceClient.runTest, '${end.msg}')`);
    });

    p15.record(book, 'HIL-TEST-15');
    p14.record(book, 'HIL-TEST-14');
    pS2.record(book, 'HIL-SERVO-02');
    pS3.record(book, 'HIL-SERVO-03');
  });
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  return [
    { id: S1, name: 'Run test gating, one run end to end, back-to-back runs and their names', run: () => scenarioRunner(H) },
    { id: S2, name: 'Manual controls during a test, Disable mid-test, the sample limit, a fresh run after each ending', run: () => scenarioEndings(H) },
    { id: S3, name: 'Recorded linear motion: frames, look-ahead, trapezoid, firmware clock, dwell, sets', run: () => scenarioRecorded(H) },
    { id: S4, name: 'Waveforms: old-format and firmware refusals, a sine from rest, the raw triangle and hold + skew', run: () => scenarioWaves(H) },
  ];
}
