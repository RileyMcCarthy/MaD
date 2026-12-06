/* global console */
/**
 * HIL-MAIN-LOADCELL: main's load cell calibration (#347) on the real machine
 * (e2e/hil/behaviours.json, scenario NEW:HIL-MAIN-LOADCELL).
 *
 *   HIL-MAIN-LOADCELL-ZERO    HIL-CAL-17 Read zero (balance, noise, spread,
 *                             recomputed from the very samples it read),
 *                             HIL-CAL-18 Use this zero, Write, no change until
 *                             the reboot, then about 0 N, then the offset back,
 *                             HIL-CAL-19 a second Read zero after the Write and
 *                             before a restart
 *   HIL-MAIN-LOADCELL-SENS    HIL-CAL-21 a weight that never registered, gravity
 *                             0, mass 0 / −1; HIL-CAL-20 and HIL-CAL-23 BLOCKED
 *                             (weights and a person)
 *   HIL-MAIN-LOADCELL-REFUSE  HIL-CAL-22 reads refused during a test, and with
 *                             Capacity 0 written; Sensitivity 0 held from a Write
 *
 * Read from the source (main 2295820), not assumed:
 *   - loadCellReading.ts:26-31: a read refuses only if a test runs AT THE PRESS,
 *     then takes liveSamplesSince(t0) after ZERO_READ_MS (3 s); forceZero.ts:
 *     Z = round((mean·sens/cap + savedZero)·1e6)/1e6, σ with n−1, drifting when
 *     |last third − first third| > max(2σ, 2 mN). The hook here notes the live
 *     clock in the same click dispatch (capture phase, before React's root
 *     listener), so the panel's N samples are exactly the first N it sees.
 *   - Config.tsx:94-98: both panels' `saved` is the store's config, which
 *     saveConfig replaces on the Write's ACK (useStore.ts:777); the firmware
 *     reads capacity, sensitivity and zero only at boot (dev_forceGauge.c:255-266)
 *     and turns the bridge signal into force with them (:170-181).
 *   - The control port has no reset line: Disconnect+Connect does not restart
 *     the machine; the reboot command (H.reboot, boot-marker fingerprint) does.
 *
 * Bench: an unloaded load cell + ADS122U04 at about −1.18 N, profile capacity
 * 100 N, sensitivity −4.868009 mV/V, zero 0. No weights and no person: what
 * needs them is BLOCKED with the procedure. The bench profile is put back (with
 * its reboot) in a finally on every path that changed it.
 */
import { newSilPage, connectToSil, awaitResponding, press, waitPageTime, APP_URL, DEVICE_WAIT_MS } from '../fixtures.mjs';
import { readProfile, writeProfile } from '../hil-profile.mjs';
import {
  CAP,
  LC_T,
  SENS,
  ZERO,
  armReadHook,
  benchProfile,
  claim,
  configTx,
  configValue,
  f,
  forceOver,
  forceText,
  freshSettings,
  ledger,
  loadCellReasons,
  logEntries,
  massInput,
  gravityInput,
  motionOffQuiet,
  msgOf,
  norm,
  pressRead,
  pressWrite,
  readHook,
  readZeroResult,
  sensDiv,
  setMotion,
  stats,
  storeState,
  typeConfig,
  unloadedButton,
  until,
  useZeroButton,
  wallNow,
  weightButton,
  zeroButton,
  zeroDiv,
} from './new-cal-lib.mjs';

/** The saved load cell this module's arithmetic assumes. */
const WANT = { [CAP]: 100, [SENS]: -4.868009, [ZERO]: 0 };
/** mV/V per N on the bench profile. */
const MV_PER_N = WANT[SENS] / WANT[CAP];
/** The bench's unloaded reading, as the behaviours state it. */
const REST_N = -1.18;

/** max(3σ, 5 mN): how far two unloaded means may sit apart and still be "unchanged". */
const tolOf = (sd) => Math.max(3 * sd, 0.005);

/** The Machine Force over 3 s, as text for a note. */
const fx = (s) => `${f(s.mean, 4)} N (σ ${f(s.sd * 1000, 1)} mN, n ${s.n})`;

/** The zero result recomputed from the first `n` samples the hook saw, as forceZero.ts:118-139 does. */
function recomputeZero(forces, n, savedZero = 0) {
  const xs = forces.slice(0, n);
  const s = stats(xs);
  const third = Math.floor(xs.length / 3);
  const avg = (a) => a.reduce((p, x) => p + x, 0) / a.length;
  const drift = third > 0 ? avg(xs.slice(xs.length - third)) - avg(xs.slice(0, third)) : NaN;
  return {
    ...s,
    zero: Math.round((s.mean * MV_PER_N + savedZero) * 1e6) / 1e6,
    noiseNvV: Math.abs(s.sd * MV_PER_N) * 1e6,
    drift,
    drifting: Math.abs(drift) > Math.max(2 * s.sd, 0.002),
  };
}

// ───────────────────────────── HIL-MAIN-LOADCELL-ZERO ─────────────────────────────

async function zeroScenario(H) {
  const SC = 'HIL-MAIN-LOADCELL-ZERO';
  const ids = ['HIL-CAL-17', 'HIL-CAL-18', 'HIL-CAL-19'];
  const bench = benchProfile(H, WANT);
  const { browser, page, errors } = await newSilPage();
  const L = ledger(H, SC, ids, errors);
  const c18 = claim();
  let crash = null;
  let dirty = false;
  try {
    await connectToSil(page);
    await freshSettings(page);
    const tStart = await wallNow(page);

    // ── HIL-CAL-17: Read zero ──
    let z1 = null;
    await L.check('HIL-CAL-17', async () => {
      const c = claim();
      const b = zeroButton(page);
      await setMotion(page, false);
      const offOk = norm(await b.textContent()) === 'Read zero' && !(await b.isDisabled());
      await setMotion(page, true);
      const onOk = norm(await b.textContent()) === 'Read zero' && !(await b.isDisabled());
      await setMotion(page, false);
      c.expect(offOk && onOk, `'Read zero' enabled with motion off (${offOk}) and on (${onOk})`);
      await armReadHook(page);
      await pressRead(page, b);
      const r = await readZeroResult(page);
      const hook = await readHook(page);
      if (!r) throw new Error('no zero-result after Read zero');
      if (!hook) throw new Error('HARNESS: the click hook never saw the press');
      z1 = r;
      const re = recomputeZero(hook.all, r.samples, 0);
      const mineN = hook.mine?.length ?? NaN;
      c.expect(r.badge === 'steady', `badge '${r.badge}' (want 'steady'; recomputed drift ${f(re.drift * 1000, 2)} mN vs σ ${f(re.sd * 1000, 2)} mN)`);
      c.expect(r.savedZero === 0, `'(saved …)' reads ${r.savedZero} (want 0)`);
      c.expect(Math.abs(r.offsetN - REST_N) <= 0.1, `unloaded it read ${r.offsetText} (want about ${REST_N} N)`);
      c.expect(r.offsetText === forceText(re.mean), `unloaded shown '${r.offsetText}', recomputed mean ${forceText(re.mean)}`);
      c.expect(Math.abs(r.zero - re.zero) <= 2e-6, `zero balance shown ${r.zero} mV/V, recomputed ${re.zero} (= ${f(re.mean, 5)} N × ${MV_PER_N}) (want within 2e-6)`);
      c.expect(r.samples >= 20 && Math.abs(r.samples / mineN - 1) <= 0.05, `${r.samples} readings shown, ${mineN} in the hook's own 3 s window (want within 5%, at least 20)`);
      c.expect(Math.abs(r.noiseN / re.sd - 1) <= 0.1, `σ shown ${f(r.noiseN * 1000, 1)} mN, recomputed ${f(re.sd * 1000, 2)} mN (want within 10%)`);
      c.expect(Math.abs(r.noiseNvV - re.noiseNvV) <= 1, `σ shown ${r.noiseNvV} nV/V, recomputed ${f(re.noiseNvV, 1)} (σ × 48680)`);
      c.expect(Math.abs(r.noisePct - Number(((re.sd / WANT[CAP]) * 100).toFixed(4))) <= 1e-4, `σ shown ${r.noisePct}% of capacity, recomputed ${f((re.sd / WANT[CAP]) * 100, 4)}%`);
      c.expect(Math.abs(r.spreadN - re.p2p) <= 0.0006, `spread shown ${f(r.spreadN * 1000, 1)} mN, recomputed ${f(re.p2p * 1000, 1)} mN`);
      c.expect(hook.readingMs !== null && hook.readingMs >= 2800 && hook.readingMs <= 3800, `'Reading…' showed for ${f(hook.readingMs, 0)} ms (want about 3 s)`);
      const writes = configTx(await logEntries(page), tStart).length;
      c.expect(writes === 0, `${writes} WRITE_MACHINE_CONFIGURATION sent by Read zero`);
      c.fact(
        `'${r.balanceText}' (saved ${r.savedZero}; unloaded ${r.offsetText}); recomputed from the same ${r.samples} samples: Z ${re.zero}, mean ${f(re.mean, 5)} N; ` +
          `'${r.noiseText}'; recomputed σ ${f(re.sd * 1000, 2)} mN, ${f(re.noiseNvV, 0)} nV/V, spread ${f(re.p2p * 1000, 1)} mN; hook window ${mineN} samples; 'Reading…' ${f(hook.readingMs, 0)} ms; no config writes; enabled with motion off and on`,
      );
      return c.settle();
    });
    if (!z1 || !Number.isFinite(z1.zero)) throw new Error('Read zero gave no zero balance: HIL-CAL-18/19 cannot run');
    const Z = z1.zero;

    // ── HIL-CAL-18 (first half): Use this zero, then Write without a restart ──
    await press(useZeroButton(page));
    await waitPageTime(page, 300);
    const fieldZ = Number(await configValue(page, ZERO));
    const useDisabled = await useZeroButton(page).isDisabled();
    const usedText = (await zeroDiv(page).getByText(LC_T.used, { exact: true }).count()) > 0;
    c18.expect(Math.abs(fieldZ - Z) < 1e-9, `the Zero Balance field reads ${fieldZ} after Use this zero (want ${Z})`);
    c18.expect(useDisabled && usedText, `Use this zero: disabled ${useDisabled}, '${LC_T.used}' shown ${usedText}`);
    const writesBefore = configTx(await logEntries(page), tStart).length;
    c18.expect(writesBefore === 0, `${writesBefore} WRITE_MACHINE_CONFIGURATION before Write to device was pressed`);
    const F0 = await forceOver(page, 3000);
    const tol = tolOf(F0.sd);
    dirty = true;
    const w = await pressWrite(page);
    c18.expect(w.ok, `Write to device with the new zero was not accepted (${w.text})`);
    await H.dismissRebootPrompt(page);
    const F1 = await forceOver(page, 3000);
    c18.expect(Math.abs(F1.mean - F0.mean) <= tol, `after the Write (no restart) Machine Force moved ${f((F1.mean - F0.mean) * 1000, 1)} mN (want unchanged within ${f(tol * 1000, 1)} mN)`);
    c18.fact(`Use this zero put ${fieldZ} in the field; before ${fx(F0)}; after Write ${fx(F1)}`);

    // ── HIL-CAL-19: Read zero again after the Write, before any restart ──
    await L.check('HIL-CAL-19', async () => {
      const c = claim();
      // The safe outcome the fixed app chose: after a Write and before a
      // restart, Settings replaces the load-cell panels with 'Restart the
      // machine first: ...' (Config.tsx NEEDS_RESTART), so no read is offered.
      const needsRestart = page.getByTestId('calibration-needs-restart');
      if (await needsRestart.count()) {
        const note = ((await needsRestart.first().textContent()) ?? '').trim();
        const zeroOffered = await zeroButton(page).count();
        c.fact(`after the Write, before a restart: '${note}'; Read zero buttons shown: ${zeroOffered}`);
        c.expect(/^Restart the machine first/.test(note), `the note reads '${note}' (want 'Restart the machine first: ...')`);
        c.expect(zeroOffered === 0, `Read zero is still offered (${zeroOffered}) beside the restart note`);
        return c.settle();
      }
      await armReadHook(page);
      await pressRead(page, zeroButton(page));
      const r = await readZeroResult(page);
      const hook = await readHook(page);
      if (!r) throw new Error('no zero-result after the second Read zero');
      const tolZ = tol * Math.abs(MV_PER_N);
      const re = hook ? recomputeZero(hook.all, r.samples, Z) : null;
      c.fact(`second read: '${r.balanceText}' (saved ${r.savedZero}; unloaded ${r.offsetText}), badge '${r.badge}'; first Z ${Z}, ratio ${f(r.zero / Z, 3)}${re ? `; recomputed with the app's saved ${Z}: ${re.zero}` : ''}`);
      const refused = r.badge === 'not read';
      c.expect(
        refused || Math.abs(r.zero - Z) <= tolZ,
        `NEW BUG (not in bugs.json): want the read refused, or computed from the values the firmware runs (≈ ${Z} within ${f(tolZ, 6)} mV/V); observed ${r.zero} mV/V offered as '${r.badge}' (≈ 2Z: computed from the app's config, which the Write replaced, while the firmware still uses zero 0 until it restarts; ForceZeroPanel.tsx:26-38, Config.tsx:94-98, useStore.ts:777)`,
      );
      return c.settle();
    });

    // ── HIL-CAL-18 (second half): reconnect (no restart), then the reboot ──
    await H.reopenSession(page);
    await awaitResponding(page);
    const F2 = await forceOver(page, 3000);
    c18.expect(Math.abs(F2.mean - F0.mean) <= tol, `after Disconnect+Connect Machine Force moved ${f((F2.mean - F0.mean) * 1000, 1)} mN (want unchanged)`);
    const rb = await H.reboot(page, { via: 'app' });
    c18.expect(rb.fingerprint?.gone === true, `the reboot was not proved (${rb.used}, marker ${JSON.stringify(rb.fingerprint)})`);
    const back = await readProfile(page);
    const backZ = back?.[ZERO];
    c18.expect(Number.isFinite(backZ) && Math.abs(backZ - Z) < 0.5e-6, `after the reboot the profile reads zero ${backZ} (want ${Z} to 1 nV/V)`);
    c18.expect(back?.[SENS] === WANT[SENS] && back?.[CAP] === WANT[CAP], `sensitivity/capacity changed: ${back?.[SENS]}, ${back?.[CAP]}`);
    const F3 = await forceOver(page, 3000);
    const tol0 = tolOf(F3.sd);
    c18.expect(Math.abs(F3.mean) <= tol0, `after the reboot the unloaded Machine Force averages ${f(F3.mean * 1000, 1)} mN (want within ${f(tol0 * 1000, 1)} mN of 0)`);
    c18.fact(`after Disconnect+Connect ${fx(F2)}; rebooted (${rb.used}, marker gone ${rb.fingerprint?.gone}); read back zero ${backZ}, sensitivity ${back?.[SENS]} (sign kept, so tension stays positive: no load can be applied on this bench to show it); unloaded now ${fx(F3)}`);
    // Restore zero 0 and reboot: the offset comes back.
    await writeProfile(page, bench);
    dirty = false;
    const F4 = await forceOver(page, 3000);
    c18.expect(Math.abs(F4.mean - F0.mean) <= Math.max(tolOf(F4.sd), 0.01), `with zero 0 back, Machine Force ${f(F4.mean, 4)} N (want the ${f(F0.mean, 4)} N offset back)`);
    c18.fact(`zero 0 written back and rebooted: ${fx(F4)}`);
    await L.check('HIL-CAL-18', async () => c18.settle());
  } catch (err) {
    crash = err;
    if (!L.given('HIL-CAL-18') && (c18.facts.length || c18.misses.length)) {
      L.fail('HIL-CAL-18', `the scenario stopped: ${msgOf(err)} | misses so far: ${c18.misses.join(' | ') || 'none'} [${c18.facts.join('; ')}]`);
    }
  } finally {
    await motionOffQuiet(page);
    if (dirty) {
      try {
        await H.dismissRebootPrompt(page).catch(() => {});
        await writeProfile(page, bench);
        console.log(`    ${SC}: the bench load cell values are back (written and rebooted)`);
      } catch (e) {
        console.log(`    ${SC}: restoring the bench profile failed: ${msgOf(e)}`);
        crash ??= e;
      }
    }
    await browser.close().catch(() => {});
  }
  L.finish(crash);
}

// ───────────────────────────── HIL-MAIN-LOADCELL-SENS ─────────────────────────────

async function sensScenario(H) {
  const SC = 'HIL-MAIN-LOADCELL-SENS';
  const ids = ['HIL-CAL-21', 'HIL-CAL-20', 'HIL-CAL-23'];
  benchProfile(H, WANT);
  const { browser, page, errors } = await newSilPage();
  const L = ledger(H, SC, ids, errors);
  let crash = null;
  let gating = 'not checked';
  try {
    await connectToSil(page);
    await freshSettings(page);
    await L.check('HIL-CAL-21', async () => {
      const c = claim();
      const weight = weightButton(page);
      const mass = massInput(page);
      // Before any unloaded read: disabled at mass 0 and at mass 1.
      const d0 = await weight.isDisabled();
      await mass.fill('1');
      await mass.blur();
      const d1 = await weight.isDisabled();
      gating = `'2. Read with weight' before '1. Read unloaded': disabled at mass 0 (${d0}) and at mass 1 (${d1})`;
      c.expect(d0 && d1, gating);
      await mass.fill('0');
      await mass.blur();

      await armReadHook(page);
      await pressRead(page, unloadedButton(page));
      const hookU = await readHook(page);
      const unloadedEl = sensDiv(page).getByTestId('sensitivity-unloaded');
      const uText = (await unloadedEl.count()) ? norm(await unloadedEl.textContent()) : null;
      const um = /^Unloaded (-?[\d.]+ m?N) ±([\d.]+ m?N)/.exec(uText ?? '');
      const reU = hookU ? stats(hookU.all.slice(0, hookU.mine?.length ?? 0)) : null;
      c.expect(Boolean(um), `sensitivity-unloaded reads '${uText}' (want 'Unloaded F ±σ')`);
      c.expect(norm(await unloadedButton(page).textContent()) === 'Read unloaded again', `the unloaded button reads '${norm(await unloadedButton(page).textContent())}' after a read`);

      await mass.fill('1');
      await mass.blur();
      const enabled1 = !(await weight.isDisabled());
      c.expect(enabled1, `'2. Read with weight' still disabled after an unloaded read with mass 1`);
      await armReadHook(page);
      await pressRead(page, weight);
      const hookW = await readHook(page);
      const reW = hookW ? stats(hookW.all.slice(0, hookW.mine?.length ?? 0)) : null;
      const driftN = reU && reW ? reW.mean - reU.mean : NaN;
      const result = sensDiv(page).getByTestId('sensitivity-result');
      await result.waitFor({ timeout: 5000 });
      const row = (await result.locator('tbody tr').first().locator('td').allTextContents()).map(norm);
      const readN = Number(row[2]);
      const noFit = result.locator('p', { has: page.locator('.badge', { hasText: /^no fit$/ }) });
      const noFitText = (await noFit.count()) ? norm(await noFit.first().textContent()) : null;
      c.expect(row[0] === '1' && row[1] === '9.807', `the row reads mass '${row[0]}', known '${row[1]}' (want 1, 9.807)`);
      c.expect(Math.abs(readN) < 0.05 && Math.abs(driftN) < 0.05, `the reading moved ${row[2]} N (shown) / ${f(driftN * 1000, 2)} mN (from the samples) between the two 3 s reads (want under 50 mN on an unloaded cell)`);
      c.expect(noFitText === `no fit ${LC_T.faint(1)}`, `want 'no fit ${LC_T.faint(1)}', got '${noFitText}'`);
      const offered = (await result.getByRole('button', { name: 'Use this sensitivity' }).count()) + (await result.getByTestId('fitted-sensitivity').count());
      c.expect(offered === 0, `a sensitivity was offered (${offered} elements)`);
      c.fact(`${gating}; unloaded '${uText}'${reU ? ` (hook: ${f(reU.mean, 4)} N ±${f(reU.sd * 1000, 1)} mN)` : ''}; mass 1 → row [${row.slice(0, 5).join(' | ')}], drift between the reads ${f(driftN * 1000, 2)} mN (from the samples); '${noFitText}'; nothing offered`);

      // Gravity 0.
      const g = gravityInput(page);
      await g.fill('0');
      await g.blur();
      await waitPageTime(page, 200);
      const gText = (await noFit.count()) ? norm(await noFit.first().textContent()) : null;
      c.expect(gText === `no fit ${LC_T.gravity}`, `gravity 0: want 'no fit ${LC_T.gravity}', got '${gText}'`);
      await g.fill('9.80665');
      await g.blur();
      c.fact(`gravity 0 → '${gText}'`);

      // Mass 0, and −1 settling to 0 on blur.
      await mass.fill('0');
      await mass.blur();
      const dz = await weight.isDisabled();
      await mass.fill('1');
      await mass.blur();
      await mass.fill('-1');
      await mass.blur();
      await waitPageTime(page, 200);
      const settled = await mass.inputValue();
      const dneg = await weight.isDisabled();
      c.expect(dz, `mass 0: '2. Read with weight' enabled`);
      c.expect(settled === '0' && dneg, `mass −1 then blur: field '${settled}' (want '0'), button disabled ${dneg}`);
      c.fact(`mass 0 → disabled ${dz}; −1 → '${settled}' on blur, disabled ${dneg}`);
      return c.settle();
    });
    L.blocked(
      'HIL-CAL-20',
      `needs calibration weights (e.g. 0.5, 1 and 2 kg incl. a hanger), the load cell hanging vertically, and a person to hang each weight. Procedure: Settings → Load cell calibration → '1. Read unloaded'; for each mass enter 'Mass (kg)', hang it, wait still, '2. Read with weight'; read the rows (Known = m×9.80665, Read = loaded − unloaded, Error %), fitted-sensitivity = round(−4.868009 × Σ(known·read)/Σ(known²), 6 dp), Linearity, 'light' badge under 20 N, 'Read unloaded again' shift; Use this sensitivity, Write, Reboot now, re-hang the heaviest: ΔMachine Force within linearity + 3σ of m·g, tension positive, no polarity badge; hung to push or sign flipped: 'polarity' badge and a fitted value of the opposite sign; restore −4.868009 and reboot. Checked here without weights: ${gating} (HIL-CAL-21).`,
    );
    L.blocked(
      'HIL-CAL-23',
      "needs a person to load the cell during a read and a light weight with a hanger. Procedure: press Read zero and hang a light weight about 1.5 s in: expect the 'still settling' badge and 'The reading moved X while it was read, more than its noise explains…'; press '2. Read with weight' straight after hanging a weight while it still swings: expect the row's 'swinging' badge and 'A weight was still moving while it was read. Remove it, let it settle, and read it again.'. The steady case (a still read keeps 'steady') is checked by HIL-CAL-17.",
    );
  } catch (err) {
    crash = err;
  } finally {
    await motionOffQuiet(page);
    await browser.close().catch(() => {});
  }
  if (!L.given('HIL-CAL-20')) L.blocked('HIL-CAL-20', 'needs calibration weights and a person to hang them (see the procedure in the module)');
  if (!L.given('HIL-CAL-23')) L.blocked('HIL-CAL-23', 'needs a person to load the cell during a read (see the procedure in the module)');
  L.finish(crash);
}

// ───────────────────────────── HIL-MAIN-LOADCELL-REFUSE ─────────────────────────────

const DWELL_MS = 15_000;

async function refuseScenario(H) {
  const SC = 'HIL-MAIN-LOADCELL-REFUSE';
  const ids = ['HIL-CAL-22'];
  const bench = benchProfile(H, WANT);
  const { browser, page, errors } = await newSilPage();
  const L = ledger(H, SC, ids, errors);
  let crash = null;
  let dirty = false;
  const c = claim();
  try {
    await connectToSil(page);
    // A test that only dwells, its sample limits well clear of the −1.18 N at rest.
    await H.seedProfiles(page, {
      sample: { serial: 'LCREF', maxForce: 4, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 },
      motion: { name: 'LC-Dwell', moves: [{ moveType: 'dwell', moveParameters: { position: 0, velocity: 0, time: DWELL_MS } }] },
    });
    await H.prepareManualControl(page);
    await H.selectSeeded(page);
    await H.startRun(page);
    await until(page, 'the test running', async () => (await storeState(page)).running === true, 20_000, 100);
    await page.goto(`${APP_URL}#/settings`);
    await zeroButton(page).waitFor({ timeout: DEVICE_WAIT_MS });

    // With the test running: both reads refused at the press.
    const stRun = await storeState(page);
    await pressRead(page, zeroButton(page));
    const zr = page.getByTestId('zero-result');
    const zText = (await zr.count()) ? norm(await zr.textContent()) : null;
    await pressRead(page, unloadedButton(page));
    const sErr = sensDiv(page).locator(':scope > p', { has: page.locator('.badge', { hasText: /^not read$/ }) });
    const sText = (await sErr.count()) ? norm(await sErr.first().textContent()) : null;
    const stAfter = await storeState(page);
    if (!(stRun.running && stAfter.running)) c.expect(false, `HARNESS: the test was not running across both presses (${stRun.running} → ${stAfter.running})`);
    c.expect(zText === `not read ${LC_T.testRunning}`, `Read zero during a test: want 'not read ${LC_T.testRunning}', got '${zText}'`);
    c.expect(sText === `not read ${LC_T.testRunning}`, `'1. Read unloaded' during a test: want 'not read ${LC_T.testRunning}', got '${sText}'`);
    c.fact(`during the dwell test: zero-result '${zText}', unloaded '${sText}'`);
    c.fact('a test started during a 3 s read was not exercised (it needs the runner on Control while the panel reads on Settings, which unmounts the panel)');
    await until(page, 'the test to end', async () => (await storeState(page)).running === false, DWELL_MS + 20_000, 250);
    await motionOffQuiet(page);
    await freshSettings(page);

    // Sensitivity 0 is held from a Write: force divides by it.
    await typeConfig(page, SENS, 0);
    const heldText = (await page.getByTestId('config-range-problem').count())
      ? norm(await page.getByTestId('config-range-problem').textContent())
      : null;
    const writeHeld = await page.getByTestId('save-machine-config').isDisabled();
    const wantHeld = 'Not written: Load Cell Sensitivity (mV/V) must not be 0.';
    c.expect(heldText === wantHeld && writeHeld, `${SENS} 0: Write ${writeHeld ? 'held' : 'offered'} with '${heldText}' (want held with '${wantHeld}')`);
    c.fact(`${SENS} 0: Write held with '${heldText}'`);
    await typeConfig(page, SENS, bench[SENS]);

    // Capacity 0 written. Until the machine restarts it
    // runs the load cell values it started with, and the panels compute from
    // those (Config.tsx, bootConfig): the reads stay offered. Once it has
    // restarted onto the written 0, all three are refused with the reason.
    const buttonsOf = async () => {
      const wb = page.getByRole('button', { name: '2. Read with weight', exact: true });
      return {
        dis: { zero: await zeroButton(page).isDisabled(), unloaded: await unloadedButton(page).isDisabled(), weight: await wb.isDisabled() },
        reasons: await loadCellReasons(page),
      };
    };
    const offeredFromRunning = async (label) => {
      const { dis, reasons } = await buttonsOf();
      const shown = reasons.zero.includes(LC_T.needsLoadCell) || reasons.sens.includes(LC_T.needsLoadCell);
      c.expect(!dis.zero && !dis.unloaded, `${label}: 'Read zero' and '1. Read unloaded' disabled ${JSON.stringify(dis)} while the machine still runs the bench values`);
      c.expect(!shown, `${label}: the needs-capacity-and-sensitivity reason is shown while the machine still runs the bench values`);
      c.fact(`${label}: disabled ${JSON.stringify(dis)} (computed from the values the machine runs)`);
    };
    const refusedNow = async (label) => {
      const { dis, reasons } = await buttonsOf();
      const zr2 = reasons.zero.includes(LC_T.needsLoadCell);
      const sr2 = reasons.sens.includes(LC_T.needsLoadCell);
      c.expect(dis.zero && dis.unloaded && dis.weight, `${label}: buttons disabled ${JSON.stringify(dis)} (want all three)`);
      c.expect(zr2 && sr2, `${label}: the reason under Zero (${zr2}) and Sensitivity (${sr2}) (want '${LC_T.needsLoadCell.slice(0, 60)}…' in both)`);
      c.fact(`${label}: disabled ${JSON.stringify(dis)}, reason shown in both steps ${zr2 && sr2}`);
    };
    for (const [field, value] of [[CAP, 0]]) {
      await typeConfig(page, field, value);
      dirty = true;
      const w = await pressWrite(page);
      if (!w.ok) throw new Error(`writing ${field} ${value} was refused (${w.text})`);
      await offeredFromRunning(`${field} ${value} written (no restart)`);
      await H.dismissRebootPrompt(page);
      await H.reboot(page, { via: 'app' });
      await freshSettings(page);
      await refusedNow(`${field} ${value} written and restarted`);
      await typeConfig(page, field, bench[field]);
      const back = await pressWrite(page);
      if (!back.ok) throw new Error(`writing ${field} back was refused (${back.text})`);
      await H.dismissRebootPrompt(page);
      await H.reboot(page, { via: 'app' });
      await freshSettings(page);
      const enabledAgain = !(await zeroButton(page).isDisabled());
      c.expect(enabledAgain, `${field} written back and restarted: 'Read zero' still disabled`);
    }
    // Restore and reboot: the machine boots on the bench values.
    await waitPageTime(page, 2000);
    const rb = await H.reboot(page, { via: 'app' });
    const back = await readProfile(page);
    const off = Object.entries(WANT).filter(([k, v]) => back?.[k] !== v);
    c.expect(off.length === 0, `after the reboot the load cell reads ${off.map(([k]) => `${k} ${back?.[k]}`).join(', ')}`);
    if (off.length === 0) dirty = false;
    c.fact(`restored and rebooted (${rb.used}, marker gone ${rb.fingerprint?.gone}); profile back`);
    await L.check('HIL-CAL-22', async () => c.settle());
  } catch (err) {
    crash = err;
    if (!L.given('HIL-CAL-22') && (c.facts.length || c.misses.length)) {
      L.fail('HIL-CAL-22', `the scenario stopped: ${msgOf(err)} | misses so far: ${c.misses.join(' | ') || 'none'} [${c.facts.join('; ')}]`);
    }
  } finally {
    await motionOffQuiet(page);
    if (dirty) {
      try {
        await H.dismissRebootPrompt(page).catch(() => {});
        await writeProfile(page, bench);
        console.log(`    ${SC}: the bench load cell values are back (written and rebooted)`);
      } catch (e) {
        console.log(`    ${SC}: restoring the bench profile failed: ${msgOf(e)}`);
        crash ??= e;
      }
    }
    await browser.close().catch(() => {});
  }
  L.finish(crash);
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs, HIL_HELPERS) */
export default function scenarios(H) {
  return [
    { id: 'HIL-MAIN-LOADCELL-ZERO', name: 'load cell zero: read, use, write, reboot; a second read before the restart', run: () => zeroScenario(H) },
    { id: 'HIL-MAIN-LOADCELL-SENS', name: 'load cell sensitivity: a weight that never registered, gravity 0, mass 0/−1', run: () => sensScenario(H) },
    { id: 'HIL-MAIN-LOADCELL-REFUSE', name: 'load cell reads refused during a test and with capacity or sensitivity 0', run: () => refuseScenario(H) },
  ];
}
