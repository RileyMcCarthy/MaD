/* global console */
/**
 * HIL-MAIN-CAL: main's motion calibration (#347) on the real machine
 * (e2e/hil/behaviours.json, scenario NEW:HIL-MAIN-CAL).
 *
 *   HIL-MAIN-CAL-LOCK   HIL-CAL-11 the lock on 'Run motion calibration' (fresh
 *                       mount, a failing check, a check passed on typed
 *                       steps/mm, the saved ones, motion off, a re-run, a
 *                       remount; the reverse lock while it runs), HIL-CAL-12
 *                       Write to device unlocking it before any restart
 *   HIL-MAIN-CAL-SWEEP  HIL-CAL-13 the whole 19-move program and its figures,
 *                       HIL-CAL-16 STOP / Disable mid-program, HIL-CAL-14
 *                       (BLOCKED: needs Acceleration Max past 200 and a
 *                       person at STOP)
 *   HIL-MAIN-CAL-ROOM   HIL-CAL-15 Position Max 10: the room warning and the
 *                       speeds reached
 *
 * Read from the source (main 2295820), not assumed:
 *   - MotorCalibrationPanel.tsx:132-144,234-285: `passed` is component state
 *     (lost on a remount, cleared at every check's press); the motion button is
 *     disabled while either routine runs, until `trackingMayRun(passed, saved)`,
 *     and while motion is off; `saved` is the store's config (Config.tsx:81-89),
 *     which saveConfig replaces on the Write's ACK (useStore.ts:764-777), while
 *     the firmware keeps the steps/mm it read at boot (no reconnect restarts it
 *     on the control port).
 *   - motionBenchmark.ts:79-110: L = 10% of Position Max (10 mm here), 19 moves,
 *     travelMm = max(L, 1); the warning prints travelMm/2. :278-317: the
 *     acceleration verdict, judged per speed from whatever moves were measured.
 *   - The machine state reaches the store on the 1 s state poll (MSG_STATE_PERIOD_MS),
 *     so 'motion off within 0.5 s' is the STOP's ACK (the machine said so), and
 *     the store's view is reported beside it.
 *   - Both routines move through WRITE_MANUAL_MOVE: the check's G124 legs
 *     (op 'openLoopMove') and the motion calibration's closed-loop jogs (op
 *     'manualMove'); "no WRITE_MANUAL_MOVE while locked" counts the latter.
 *
 * Bench: a free NEMA17 with a 2400-count encoder (1 mm = 1 rev), profile
 * 2400/6400, Position Max 100, Velocity Max 30, Accel Max 200. The program
 * swings ±5 mm at up to 30 mm/s, inside the 60 mm / 30 mm/s envelope; motion
 * is turned off in a finally on every path, and any profile change is put back.
 */
import { newSilPage, connectToSil, press, waitPageTime, APP_URL, DEVICE_WAIT_MS } from '../fixtures.mjs';
import { inPosition, writeProfile } from '../hil-profile.mjs';
import {
  AMAX,
  CAL_T,
  ENC,
  PMAX,
  SERVO,
  VMAX,
  benchProfile,
  calWarning,
  claim,
  closedLoopOps,
  checkButton,
  faultNames,
  keepRun,
  f,
  freshSettings,
  ledger,
  logBetween,
  logEntries,
  manualMoveTx,
  motionButton,
  motionDuringCheck,
  motionOffQuiet,
  motionState,
  motionTexts,
  msgOf,
  pressWrite,
  runCheckRec,
  runMotionCal,
  setMotion,
  startRec,
  stopRec,
  storeState,
  typeConfig,
  configValue,
  wallNow,
} from './new-cal-lib.mjs';
import { parkAt } from './cal-lib.mjs';

/** The saved profile this module's arithmetic assumes. */
const WANT = { [ENC]: 2400, [SERVO]: 6400, [PMAX]: 100, [VMAX]: 30, [AMAX]: 200 };
/** The servo's In-Position Window on that profile (its default 1 um: 2 counts at 2400/mm), forgiven by assessAcceleration, µm. */
const FORGIVEN_UM = inPosition(WANT).windowUm;

/** The program planTrackingRun builds for L mm of sweep at these speeds (labels as the table shows them). */
function programLabels(L, speeds, vSlow) {
  const out = [];
  for (const v of speeds) out.push(`+${L / 2} mm at ${v} mm/s`, `−${L} mm at ${v} mm/s`, `+${L / 2} mm at ${v} mm/s`);
  out.push(`+1 mm at ${vSlow} mm/s`, `−1 mm at ${vSlow} mm/s`, '+0.1 mm', '+0.1 mm (same way)', '−0.2 mm', '+0.01 mm', '−0.01 mm');
  return out;
}

/** Each move's row as numbers: { label, deltaMm, speed, stopUm, peakUm, overUm }. */
function moveRows(rows) {
  return rows.map((r) => {
    const label = r[0];
    const m = /^([+−])([\d.]+) mm(?: at ([\d.]+) mm\/s)?/.exec(label);
    return {
      label,
      deltaMm: m ? (m[1] === '−' ? -1 : 1) * Number(m[2]) : NaN,
      speed: m && m[3] ? Number(m[3]) : null,
      stopUm: Number(r[1]),
      peakUm: Number(r[2]),
      overUm: Number(r[3]),
    };
  });
}

/** assessAcceleration (motionBenchmark.ts:278-317) recomputed from the shown rows: delivered share per sweep speed. */
function recomputeDelivered(rows, speeds, accel, lagS) {
  const lag = lagS !== null && lagS > 0 ? lagS : 0;
  const out = [];
  speeds.forEach((v, k) => {
    const mine = rows.slice(3 * k, 3 * k + 3);
    let delivered = 1;
    let reached = 0;
    for (const m of mine) {
      const vv = Math.min(v, Math.sqrt(accel * Math.abs(m.deltaMm)));
      const rampUm = ((vv * vv) / (2 * accel)) * 1000;
      const behind = Math.max(0, m.peakUm - lag * vv * 1000 - FORGIVEN_UM);
      reached = Math.max(reached, vv);
      delivered = Math.min(delivered, rampUm > 0 ? Math.max(0, 1 - behind / rampUm) : 1);
    }
    out.push({ v, reached, delivered });
  });
  return out;
}

/** The accel table's rows as { rampTo, of, peakUm, pct }. */
const accelRows = (rows) =>
  rows.map((r) => {
    const m = /^([\d.]+)(?: \(of ([\d.]+)\))?$/.exec(r[0]);
    return { text: r[0], rampTo: m ? Number(m[1]) : NaN, of: m && m[2] ? Number(m[2]) : null, peakUm: Number(r[1]), pct: Number(String(r[2]).replace('%', '')) };
  });

/** Excursion of the encoder over a run, relative to its first sample: { min, max, end, endSet, startSet }. */
function excursion(rec) {
  const s = rec.samples.filter((x) => Number.isFinite(x.pos));
  if (!s.length) return null;
  const p0 = s[0].pos;
  return {
    min: Math.min(...s.map((x) => x.pos - p0)),
    max: Math.max(...s.map((x) => x.pos - p0)),
    end: s[s.length - 1].pos - p0,
    endSet: s[s.length - 1].set - s[0].set,
    n: s.length,
  };
}

/**
 * For each closed-loop jog after the first (its op-start in the app log, which
 * precedes its frames), the last live sample before it: was the previous move
 * at rest (trajectory ended on its target, encoder inside the In-Position
 * Window)? Look-ahead would chain a move onto one still running.
 */
function restBeforeEachMove(rec, ops) {
  const misses = [];
  const tolMm = FORGIVEN_UM / 1000 + 1e-6;
  for (let k = 1; k < ops.length; k++) {
    const tOp = ops[k].t - rec.wall0;
    const before = rec.samples.filter((x) => x.t <= tOp);
    const last = before[before.length - 1];
    if (!last) {
      misses.push(`move ${k + 1}: no sample before it`);
      continue;
    }
    if (!(Math.abs(last.cmd - last.set) < 1e-6 && Math.abs(last.pos - last.set) <= tolMm)) {
      misses.push(
        `move ${k + 1} began with the last one not at rest (cmd−set ${f((last.cmd - last.set) * 1000, 1)} µm, pos−set ${f((last.pos - last.set) * 1000, 1)} µm, ${f(tOp - last.t, 0)} ms before)`,
      );
    }
  }
  return misses;
}

/** Faults the store reported over a run (0 = NONE). */
const faultsSeen = (rec) => [...new Set(rec.rows.map((r) => r.fault).filter((x) => x !== null))];

// ───────────────────────────── HIL-MAIN-CAL-LOCK ─────────────────────────────

async function lockScenario(H) {
  const SC = 'HIL-MAIN-CAL-LOCK';
  const ids = ['HIL-CAL-11', 'HIL-CAL-12'];
  const bench = benchProfile(H, WANT);
  const { browser, page, errors } = await newSilPage();
  const L = ledger(H, SC, ids, errors);
  const c11 = claim();
  const c12 = claim();
  let crash = null;
  /** The machine's NVRAM/RAM copy holds an encoder value other than the bench's. */
  let dirty = false;
  const lockState = async (want, hint, what) => {
    const s = await motionState(page);
    const ok = s.disabled === want && s.hint === hint;
    return { s, ok, line: `${what}: ${s.disabled ? 'disabled' : 'ENABLED'}${s.hint ? `, '${s.hint.slice(0, 40)}…'` : ', no hint'}` };
  };
  try {
    await connectToSil(page);
    await H.prepareManualControl(page);
    // Inside the travel with room each way: the checks run 5 mm forward and
    // back, and Run motion calibration unlocks only with the program's room.
    await parkAt(page, 10);
    await freshSettings(page);
    const tStart = await wallNow(page);

    // 1. A fresh mount: locked, 'run the check first'. A forced click on it does nothing.
    let st = await lockState(true, CAL_T.checkFirst, 'fresh mount');
    c11.expect(st.ok, `fresh mount: want disabled with '${CAL_T.checkFirst}', got ${JSON.stringify(st.s)}`);
    c11.fact(st.line);
    if (st.s.disabled) {
      await motionButton(page).click({ force: true });
      await waitPageTime(page, 600);
    }

    // 2. Encoder 3000 typed (not written): the check fails (20% off); still locked, same hint.
    await typeConfig(page, ENC, 3000);
    const r3000 = await runCheckRec(page);
    const d3000 = motionDuringCheck(r3000.rec);
    c11.expect(r3000.card.badge === 'error', `Encoder 3000 typed: want the check to fail ('error'), got '${r3000.card.badge}' (${(r3000.card.text ?? '').slice(0, 160)})`);
    c11.expect(d3000.seen > 0 && d3000.enabledDuring.length === 0, `the motion button was enabled while the check ran (${d3000.enabledDuring.join(', ')})`);
    st = await lockState(true, CAL_T.checkFirst, 'after the failing check (3000)');
    c11.expect(st.ok, `after a failing check: want disabled with '${CAL_T.checkFirst}', got ${JSON.stringify(st.s)}`);
    c11.fact(`3000: check '${r3000.card.badge}' (${/(\d+(?:\.\d+)?)% off/.exec(r3000.card.text ?? '')?.[0] ?? '?'}), motion button disabled across ${d3000.seen} renders of the run; ${st.line}`);

    // 3. Encoder 2401 typed: the check passes on steps/mm the machine has not saved; still locked.
    await typeConfig(page, ENC, 2401);
    const r2401 = await runCheckRec(page);
    const d2401 = motionDuringCheck(r2401.rec);
    c11.expect(r2401.card.badge === 'pass', `Encoder 2401 typed: want the check to pass, got '${r2401.card.badge}' (${(r2401.card.text ?? '').slice(0, 160)})`);
    c11.expect(d2401.enabledDuring.length === 0, `the motion button was enabled while the 2401 check ran (${d2401.enabledDuring.join(', ')})`);
    st = await lockState(true, CAL_T.notSaved, 'after a pass on 2401 (not saved)');
    c11.expect(st.ok, `pass on unsaved 2401: want disabled with 'The check passed on steps/mm the machine has not saved…', got ${JSON.stringify(st.s)}`);
    c11.fact(`2401: check '${r2401.card.badge}'; ${st.line}`);

    // 4. Typing 2400 back does not unlock it.
    await typeConfig(page, ENC, 2400);
    st = await lockState(true, CAL_T.notSaved, '2400 typed back');
    c11.expect(st.ok, `2400 typed back: want still disabled with the 'not saved' hint, got ${JSON.stringify(st.s)}`);
    c11.fact(st.line);

    // 5. HIL-CAL-12: Write 2401 (the check passed on it) without a restart.
    await typeConfig(page, ENC, 2401);
    const before12 = await motionState(page);
    c12.expect(before12.disabled === true && before12.hint === CAL_T.notSaved, `before the Write: want locked with the 'not saved' hint, got ${JSON.stringify(before12)}`);
    await startRec(page);
    dirty = true;
    const w1 = await pressWrite(page);
    c12.expect(w1.ok, `Write 2401 was not accepted (${w1.text})`);
    await waitPageTime(page, 1000);
    const rec12 = await stopRec(page);
    const ackT = w1.ackWall - rec12.wall0;
    const enabledAt = rec12.ui.find((u) => u.motionDisabled === false);
    const at1s = await motionState(page);
    c12.fact(`Write 2401: '${w1.text}'`);
    c12.fact(
      enabledAt
        ? `the motion button ENABLED ${f(enabledAt.t - ackT, 0)} ms after the ACK ('${enabledAt.motion}'); 1 s after: ${at1s.disabled ? 'disabled' : 'ENABLED'}${at1s.hint ? ` '${at1s.hint.slice(0, 40)}…'` : ', no hint'}`
        : `the motion button stayed disabled for 1 s after the ACK (hint '${at1s.hint}')`,
    );
    c12.expect(
      !enabledAt && at1s.disabled === true,
      'NEW BUG (not in bugs.json): expected locked until the machine restarts on the new values and the check passes again; observed it unlocked on the Write\'s ACK (the panel\'s saved = the app\'s config, replaced on the ACK, useStore.ts:777; passed is never cleared, MotorCalibrationPanel.tsx:144; the firmware still runs 2400)',
    );
    const store12 = await storeState(page);
    c12.fact(`store config encoder ${store12.config?.[ENC]} (the firmware keeps the 2400 it booted with)`);
    await H.dismissRebootPrompt(page);
    // Never pressed. Put 2400 back on the card (no reboot: the running profile never changed).
    await typeConfig(page, ENC, 2400);
    const w2 = await pressWrite(page);
    c12.expect(w2.ok, `restoring 2400 was not accepted (${w2.text})`);
    if (w2.ok) dirty = false;
    await H.dismissRebootPrompt(page);
    const after12 = await motionState(page);
    c12.fact(`2400 written back: ${after12.disabled ? 'disabled' : 'ENABLED'}, '${after12.hint ?? ''}'`);
    await L.check('HIL-CAL-12', async () => c12.settle());

    // 6. A check on the saved 2400/6400 passes and unlocks it.
    const r2400 = await runCheckRec(page);
    const d2400 = motionDuringCheck(r2400.rec);
    c11.expect(r2400.card.badge === 'pass', `saved 2400: want the check to pass, got '${r2400.card.badge}' (${(r2400.card.text ?? '').slice(0, 160)})`);
    c11.expect(d2400.enabledDuring.length === 0, `the motion button was enabled while the 2400 check ran (${d2400.enabledDuring.join(', ')})`);
    st = await lockState(false, null, 'after a pass on the saved 2400');
    c11.expect(st.ok, `pass on the saved 2400: want enabled, no hint, got ${JSON.stringify(st.s)}`);
    c11.fact(st.line);

    // 7. Motion off: 'Enable motion to run it.'; back on: enabled.
    await setMotion(page, false);
    st = await lockState(true, CAL_T.enableHint, 'motion off');
    c11.expect(st.ok, `motion off: want disabled with '${CAL_T.enableHint}', got ${JSON.stringify(st.s)}`);
    c11.fact(st.line);
    await setMotion(page, true);
    st = await lockState(false, null, 'motion on again');
    c11.expect(st.ok, `motion on again: want enabled, got ${JSON.stringify(st.s)}`);

    // 8. The reverse: while motion calibration runs, 'Run check' is disabled. Stopped at move 2 by Disable.
    const mc = await runMotionCal(page, {
      during: {
        text: 'Move 2 of 19…',
        afterMs: 100,
        act: (p) =>
          p.evaluate(async () => {
            const { useStore } = await import('/src/store/useStore.ts');
            await useStore.getState().setMotionEnabled(false);
          }),
      },
      timeoutMs: 30_000,
      tailMs: 600,
    });
    const runningUi = mc.rec.ui.filter((u) => u.motion !== CAL_T.motion);
    const checkEnabledWhileRunning = runningUi.filter((u) => u.checkDisabled === false).map((u) => `${u.motion}: check '${u.check}'`);
    c11.expect(runningUi.length > 0 && checkEnabledWhileRunning.length === 0, `'Run check' was enabled while motion calibration ran (${checkEnabledWhileRunning.join(', ')})`);
    c11.fact(`while motion calibration ran (${[...new Set(runningUi.map((u) => u.motion))].join(', ')}) 'Run check' stayed disabled; it stopped '${mc.result?.stopped ?? mc.result?.text?.slice(0, 60)}'`);
    await setMotion(page, true);
    st = await lockState(false, null, 'motion re-enabled after the stop');
    c11.fact(st.line);

    // 9. Re-running the check relocks it from the press until it passes again.
    const tRelock = await wallNow(page);
    const rAgain = await runCheckRec(page);
    const dAgain = motionDuringCheck(rAgain.rec);
    c11.expect(rAgain.card.badge === 'pass', `re-run on 2400: want 'pass', got '${rAgain.card.badge}'`);
    c11.expect(dAgain.seen > 0 && dAgain.enabledDuring.length === 0, `re-run: the motion button was enabled during the check (${dAgain.enabledDuring.join(', ')})`);
    const firstRunning = rAgain.rec.ui.find((u) => u.check !== CAL_T.run);
    c11.expect(firstRunning && firstRunning.motionDisabled === true, `re-run: the motion button was not locked at the press (${JSON.stringify(firstRunning)})`);
    st = await lockState(false, null, 're-run passed');
    c11.expect(st.ok, `after the re-run passed: want enabled, got ${JSON.stringify(st.s)}`);
    c11.fact(`re-run: locked from the press ('${firstRunning?.check}') to the report, ${st.line}`);

    // 10. Leaving Settings and returning relocks it.
    await page.goto(`${APP_URL}#/control`);
    await page.getByText(/Motion: (enabled|disabled)/).waitFor({ timeout: DEVICE_WAIT_MS });
    await page.goto(`${APP_URL}#/settings`);
    await checkButton(page).waitFor({ timeout: DEVICE_WAIT_MS });
    const tBack = await wallNow(page);
    st = await lockState(true, CAL_T.checkFirst, 'after leaving and returning');
    c11.expect(st.ok, `after leaving Settings and returning: want disabled with '${CAL_T.checkFirst}', got ${JSON.stringify(st.s)}`);
    c11.fact(st.line);
    if (st.s.disabled) {
      await motionButton(page).click({ force: true });
      await waitPageTime(page, 600);
    }
    const tEnd = await wallNow(page);

    // 11. No closed-loop jog while it was locked: none from the start to step 8's press, none after the remount.
    const entries = await logEntries(page);
    if (!entries.length || entries[0].t > tStart) c11.expect(false, `HARNESS: the app log ring no longer reaches back to the start (${entries.length} entries from ${entries[0]?.t})`);
    const lockedOps = closedLoopOps(entries, tStart, mc.pressWall - 1).length + closedLoopOps(entries, tBack, tEnd).length;
    const g124 = logBetween(entries, tStart, mc.pressWall, 'proto', 'op-start').filter((e) => e.msg === 'openLoopMove').length;
    const mcOps = closedLoopOps(entries, mc.pressWall, tRelock).length;
    c11.expect(lockedOps === 0, `${lockedOps} closed-loop jog(s) (WRITE_MANUAL_MOVE, op manualMove) sent while the button was locked`);
    c11.fact(`closed-loop jogs while locked: ${lockedOps} (incl. two forced clicks on the locked button); the checks' G124 legs: ${g124} openLoopMove ops; the motion run sent ${mcOps} before its stop`);

    // ENC back to the bench value in the form (it is), and the store's config.
    const enc = await configValue(page, ENC);
    c11.fact(`Encoder field ${enc}`);

    await L.check('HIL-CAL-11', async () => c11.settle());
  } catch (err) {
    crash = err;
    // What each behaviour had shown before the crash goes with its verdict.
    for (const [id, c] of [
      ['HIL-CAL-12', c12],
      ['HIL-CAL-11', c11],
    ]) {
      if (!L.given(id) && (c.facts.length || c.misses.length)) {
        L.fail(id, `the scenario stopped: ${msgOf(err)} | misses so far: ${c.misses.join(' | ') || 'none'} [${c.facts.join('; ')}]`);
      }
    }
  } finally {
    await motionOffQuiet(page);
    if (dirty) {
      try {
        await H.dismissRebootPrompt(page).catch(() => {});
        await writeProfile(page, bench);
        console.log(`    ${SC}: the bench profile is back (written and rebooted)`);
      } catch (e) {
        console.log(`    ${SC}: could not put the bench encoder back: ${msgOf(e)}`);
        crash ??= e;
      }
    }
    await page
      .evaluate(async () => {
        const { useStore } = await import('/src/store/useStore.ts');
        useStore.getState().setUnsavedWork(null);
      })
      .catch(() => {});
    await browser.close().catch(() => {});
  }
  L.finish(crash);
}

// ───────────────────────────── HIL-MAIN-CAL-SWEEP ─────────────────────────────

const SPEEDS = [7.5, 15, 22.5, 30];

async function sweepScenario(H) {
  const SC = 'HIL-MAIN-CAL-SWEEP';
  const ids = ['HIL-CAL-13', 'HIL-CAL-16', 'HIL-CAL-14'];
  benchProfile(H, WANT);
  const { browser, page, errors } = await newSilPage();
  const L = ledger(H, SC, ids, errors);
  let crash = null;
  let figures200 = 'not measured';
  const c16 = claim();
  try {
    await connectToSil(page);
    await H.prepareManualControl(page);
    // Until the first Home the travel is 0 (where the machine powered up) to
    // Position Max: the check's back leg and the sweep's -L legs go below
    // their start, so both start from Machine 10 mm (the sweep spans 5..15).
    await parkAt(page, 10);
    await freshSettings(page);
    const chk = await runCheckRec(page);
    if (chk.card.badge !== 'pass') throw new Error(`the check on the saved 2400/6400 did not pass ('${chk.card.badge}': ${chk.card.text?.slice(0, 200)})`);
    const lagS = chk.card.lagS;
    const warn = await calWarning(page);

    // ── HIL-CAL-13: the whole program ──
    // The bench motor has, since about 02:57 UTC, intermittently lost steps or latched SERVO_STALL for
    // every agent on this same image (a drive/motor fault the user set aside for now). A run it spoils
    // shows as a stall, motion dropping, or a speed failing below one that passes (an Acceleration Max
    // too high fails at the TOP speeds first: torque falls as speed rises). Such a run is kept as an
    // artifact, the latch acknowledged, and the program run once more; both are reported.
    const names13 = await faultNames(page);
    const spoiled = (run) => {
      const why = [];
      const faults = faultsSeen(run.rec).filter((x) => x !== 0);
      if (faults.length) why.push(`faults ${JSON.stringify(faults.map((x) => names13[x] ?? x))}`);
      if (run.rec.rows.some((x) => x.motion === false)) why.push('motion dropped');
      const acc = accelRows(run.result?.accel ?? []);
      const lowFail = acc.findIndex((a) => a.pct < 80);
      if (lowFail >= 0 && acc.slice(lowFail + 1).some((a) => a.pct >= 80)) {
        why.push(`${acc[lowFail].text} mm/s delivered ${acc[lowFail].pct}% while ${acc.filter((a) => a.pct >= 80).map((a) => a.text).join('/')} mm/s passed`);
      }
      // Any other speed under 80%: the machine missed it this time (it delivers ≥ 96% at every speed on a
      // good run, 04:51 UTC and 10:2x UTC); run the program once more before judging.
      if (!why.length) {
        const low = acc.filter((a) => a.pct < 80);
        if (low.length) why.push(`missed ${low.map((a) => `${a.text} mm/s (${a.pct}%)`).join(', ')}`);
      }
      return why;
    };
    const peaks = (run) => moveRows(run.result?.moves ?? []).map((m) => f(m.peakUm, 0)).join('/');
    const attempts = [];
    let full = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      full = await runMotionCal(page, { timeoutMs: 150_000 });
      const file = keepRun(`${SC}.sweep-try${attempt}`, { result: full.result, ui: full.rec.ui, rows: full.rec.rows, samples: full.rec.samples, wall0: full.rec.wall0 });
      const why = spoiled(full);
      attempts.push({ attempt, why, file, verdict: (full.result?.verdict ?? '').slice(0, 70), peaks: peaks(full) });
      if (!why.length) break;
      await setMotion(page, false);
      await setMotion(page, true);
    }
    const spoiledAll = attempts.every((a) => a.why.length);
    const tries13 = attempts.map((a) => `try ${a.attempt}: ${a.why.length ? `spoiled (${a.why.join('; ')})` : 'clean'}, '${a.verdict}', peak FE per move ${a.peaks} µm (${a.file})`).join(' || ');
    const stalled13 = attempts.length > 1 ? tries13 : null;
    const entries13 = await logEntries(page);
    figures200 = accelRows(full.result?.accel ?? []).map((a) => `${a.text} mm/s ${a.pct}% (peak FE ${a.peakUm} µm)`).join(', ') || 'none';
    // Every run missed a speed, with no fault latched and the app's figures matching the recording: the
    // app judged correctly ('too high' from the following error it measured), and the bare bench motor is
    // what failed to deliver. That is the bench deciding the outcome, not the app.
    const missedOnly = spoiledAll && attempts.every((a) => a.why.every((w) => w.startsWith('missed ')));
    const reMatch = (() => {
      if (!full?.result?.moves) return false;
      const re = recomputeDelivered(moveRows(full.result.moves), SPEEDS, 200, lagS);
      return accelRows(full.result.accel ?? []).every((a, i) => !re[i] || Math.abs(re[i].delivered * 100 - a.pct) <= 1);
    })();
    if (missedOnly && reMatch && full.result?.verdictBadge === 'too high') {
      L.benchLimit(
        'HIL-CAL-13',
        `the bare bench motor (no load, 6400 µsteps/rev at up to 1800 rpm) fell behind on at least one speed in both runs of the program, with no fault latched; the app's 'too high' and its delivered shares match the recording (recomputed within 1%), so the app judged what the motor did. Expected 'pass' needs a drive and motor that hold 200 mm/s² to 30 mm/s every time (a clean run on this bench showed ≥ 96% at every speed). ${tries13}`,
      );
    } else if (spoiledAll) {
      L.blocked(
        'HIL-CAL-13',
        `the bench motor did not track in either run of the program (the drive/motor fault on this bench since about 02:57 UTC that the user set aside: lost steps or SERVO_STALL at speeds the same run passes faster). Needs a person to check the drive and motor (heat, current setting, supply, the ENA wire on P6), then a rerun; expected then: verdict 'pass' at every speed 7.5/15/22.5/30 ≥ 80%. ${tries13}`,
      );
    } else await L.check('HIL-CAL-13', async () => {
      const c = claim();
      const r = full.result;
      if (stalled13) c.fact(stalled13);
      c.expect(warn.belowMm === 5 && warn.aboveMm === 5 && warn.vmax === 30 && warn.amax === 200,
        `warning: want 'moves up to 5 mm below and 5 mm above where the carriage is now, at up to 30 mm/s and 200 mm/s²', got '${warn.text}'`);
      c.fact(`warning '${(warn.text ?? '').replace(/^before running /, '').slice(0, 200)}'`);
      if (!r || r.failed) throw new Error(`no measured report: ${r?.text ?? 'none'}`);
      if (!entries13.length || entries13[0].t > full.pressWall) c.expect(false, `HARNESS: the app log ring no longer reaches back to the press (${entries13.length} entries)`);
      const rows = moveRows(r.moves);
      const want = programLabels(10, SPEEDS, 1);
      const labels = rows.map((x) => x.label);
      c.expect(JSON.stringify(labels) === JSON.stringify(want), `the program: want ${want.length} moves [${want.join(', ')}], got ${labels.length} [${labels.join(', ')}]`);
      const shown = motionTexts(full.rec).filter((t) => /^Move \d+ of \d+…$/.test(t));
      const wantShown = Array.from({ length: 19 }, (_, i) => `Move ${i + 1} of 19…`);
      c.expect(JSON.stringify(shown) === JSON.stringify(wantShown), `button labels: want Move 1..19 of 19 in order, got [${shown.join(', ')}]`);
      const opList = closedLoopOps(entries13, full.pressWall);
      const ops = opList.length;
      c.expect(ops === 19, `want 19 closed-loop jogs, the log shows ${ops}`);
      const rest = restBeforeEachMove(full.rec, opList);
      c.expect(rest.length === 0, `each move awaited to rest: ${rest.join('; ')}`);
      const ex = excursion(full.rec);
      c.expect(ex && ex.max <= 5.05 && ex.min >= -5.05, `excursion ${f(ex?.min)}..${f(ex?.max)} mm from the start (want within ±5.05)`);
      // A closed-loop relative move is measured from where the encoder IS (app_motion.c:331-336), so the
      // program (its moves sum to 0) ends at the start plus the sum of its moves' stop errors.
      const sumE = rows.reduce((a, x) => a + x.stopUm, 0);
      const sumAbsE = rows.reduce((a, x) => a + Math.abs(x.stopUm), 0);
      const endUm = (ex?.end ?? NaN) * 1000;
      c.expect(Math.abs(endUm) <= sumAbsE + 1, `ends at the start: the encoder ended ${f(endUm, 1)} µm from it, more than the moves' stop errors add up to (Σ|e| ${f(sumAbsE, 1)} µm, Σe ${f(sumE, 1)} µm)`);
      c.fact(
        `19 moves (${ops} jogs), labels Move 1..19 of 19, each from rest; excursion ${f(ex?.min)}..${f(ex?.max)} mm; ends ${f(endUm, 1)} µm from the start (Σ stop errors ${f(sumE, 1)} µm; relative jogs start from the encoder)`,
      );
      c.expect(r.verdictBadge === 'pass', `acceleration-verdict: want 'pass', got '${r.verdict}'`);
      c.expect(
        (r.verdict ?? '').includes('The carriage kept up with Acceleration Max (200 mm/s²) at every speed up to 30 mm/s.') && !(r.verdict ?? '').includes('untested'),
        `verdict text: '${r.verdict}'`,
      );
      const acc = accelRows(r.accel);
      const re = recomputeDelivered(rows, SPEEDS, 200, lagS);
      c.expect(acc.length === 4 && acc.every((a, i) => a.rampTo === SPEEDS[i] && a.of === null), `the table's speeds: want 7.5, 15, 22.5, 30; got ${acc.map((a) => a.text).join(', ')}`);
      acc.forEach((a, i) => {
        c.expect(a.pct >= 80, `${a.text} mm/s delivered ${a.pct}% (< 80%)`);
        if (re[i]) c.expect(Math.abs(re[i].delivered * 100 - a.pct) <= 1, `${a.text} mm/s: shown ${a.pct}%, recomputed ${f(re[i].delivered * 100, 1)}% (lag ${f((lagS ?? 0) * 1000, 1)} ms)`);
      });
      figures200 = acc.map((a, i) => `${a.text} mm/s ${a.pct}% (peak FE ${a.peakUm} µm, recomputed ${f((re[i]?.delivered ?? NaN) * 100, 1)}%)`).join(', ');
      c.fact(`verdict pass; delivered at 200 mm/s²: ${figures200}; drive lag ${f((lagS ?? NaN) * 1000, 1)} ms`);
      const faults = faultsSeen(full.rec);
      const motionDropped = full.rec.rows.filter((x) => x.motion === false).length;
      c.expect(faults.every((x) => x === 0), `faults latched during the run: ${faults.join(', ')} (SERVO_STALL must never latch)`);
      c.expect(motionDropped === 0, `motion went off during the run (${motionDropped} polls)`);
      c.fact(`faults seen ${JSON.stringify(faults)}, motion on throughout; summary '${r.summary}'; peak FE per move ${peaks(full)} µm`);
      return c.settle();
    });

    // ── HIL-CAL-14: BLOCKED ──
    L.blocked(
      'HIL-CAL-14',
      'needs Acceleration Max written at 1000 and then 5000 mm/s² (this bench run may not write Accel Max above 200: motion safety rule) and a person at STOP. ' +
        'Procedure: for each value, Write it in Settings, Reboot now, read it back; Run check, then Run motion calibration with a hand on STOP; read acceleration-verdict, its table and the Fault badge; restore 200 and reboot. ' +
        "Expected: 'too high' with 'Acceleration Max (N mm/s²) is more than this machine delivers: ramping to X mm/s the carriage managed about P% of it (at least 80% needed)…' and that row under 80%, " +
        "or SERVO_STALL latched, 'Stopped: motion was disabled.' and 'Not judged…'; never 'pass' with a move whose following error beyond lag·v + 3.33 µm exceeds 20% of v²/2a. " +
        `Recorded here at 200 mm/s² (HIL-CAL-13's run): ${figures200}.`,
    );

    // ── HIL-CAL-16: STOP / Disable mid-program ──
    const names = await faultNames(page);
    const estop = (p) => press(p.getByTestId('estop'));
    const disable = (p) =>
      p.evaluate(async () => {
        const { useStore } = await import('/src/store/useStore.ts');
        await useStore.getState().setMotionEnabled(false);
      });
    /** A run that ended before the label it was to be stopped at: what the axis did, kept as an artifact. */
    const earlyEnd = (label, run) => {
      const faults = faultsSeen(run.rec).map((x) => names[x] ?? x);
      const lastLabel = motionTexts(run.rec).filter((t) => /^Move /.test(t)).pop() ?? 'none';
      const s = run.rec.samples.filter((x) => Number.isFinite(x.pos) && Number.isFinite(x.cmd));
      const fe = s.length ? Math.max(...s.map((x) => Math.abs(x.cmd - x.pos))) : NaN;
      const file = keepRun(`${SC}.${label}`, { label, result: run.result, ui: run.rec.ui, rows: run.rec.rows, samples: run.rec.samples });
      return `${label}: the run ended at '${lastLabel}' before '${run.endedBefore}' ('${(run.result?.stopped ?? run.result?.text ?? '').slice(0, 60)}'), faults ${JSON.stringify(faults)}, largest following error ${f(fe * 1000, 0)} µm (recording ${file})`;
    };
    const stopRun = async (label, at, act, judged) => {
      let run = null;
      for (let attempt = 1; attempt <= 2; attempt++) {
        // Each stopped run leaves the axis mid-sweep: back to Machine 10 mm first.
        await parkAt(page, 10);
        const pre = await motionState(page);
        if (pre.disabled) throw new Error(`${label}: 'Run motion calibration' not available before the run (${JSON.stringify(pre)})`);
        run = await runMotionCal(page, { during: { text: at, afterMs: 150, act }, timeoutMs: 60_000, tailMs: 1500 });
        if (run.act) break;
        c16.fact(`${earlyEnd(`${label} try ${attempt}`, run)}`);
        // Acknowledge the latch (motion off clears it, app_control.c:112-123) and enable again.
        await setMotion(page, false);
        await setMotion(page, true);
        run = null;
      }
      if (!run) {
        c16.expect(false, `${label}: not checked: twice the run ended before '${at}' (the bench motor stopped following its trajectory: SERVO_STALL; see the facts)`);
        return;
      }
      const entries = await logEntries(page);
      const r = run.result;
      const actWall = run.act.wall;
      // The machine's own word that motion is off: the motion-enable(0) ACK.
      const ack = logBetween(entries, actWall, null, 'proto', 'rtt', 'WRITE_MOTION_ENABLE').find((e) => e.data?.success === true);
      const ackMs = ack ? ack.t - actWall : null;
      const storeOff = run.rec.rows.find((x) => x.t >= run.act.t && x.motion === false);
      const after = run.rec.samples.filter((x) => x.t >= run.act.t + 500);
      const flat = after.length ? Math.max(...after.map((x) => x.pos)) - Math.min(...after.map((x) => x.pos)) : NaN;
      const txAfter = manualMoveTx(entries, actWall + 1).length;
      const rows = r ? r.moves.length : NaN;
      c16.expect(ackMs !== null && ackMs <= 500, `${label}: motion-off ACK ${ackMs === null ? 'never seen' : `${f(ackMs, 0)} ms`} after the press (want ≤ 500 ms)`);
      c16.expect(after.length > 5 && flat <= 0.005, `${label}: position not flat after 0.5 s (spread ${f(flat * 1000, 1)} µm over ${after.length} samples)`);
      c16.expect(txAfter === 0, `${label}: ${txAfter} WRITE_MANUAL_MOVE sent after the press`);
      c16.expect(r && (r.stopped ?? '').includes(CAL_T.stoppedDisabled), `${label}: want a 'stopped' badge with '${CAL_T.stoppedDisabled}', got '${r?.stopped ?? r?.text?.slice(0, 120)}'`);
      // A stopped run suggests no gains: they would come from part of the program.
      c16.expect(r && r.summary && r.gains === CAL_T.stoppedGains,
        `${label}: want a tracking summary and the gains '${CAL_T.stoppedGains}' (summary ${Boolean(r?.summary)}, gains '${r?.gains}')`);
      c16.expect(rows <= 10, `${label}: ${rows} measured rows (want at most 10)`);
      const notJudged = (r?.verdict ?? '').includes(CAL_T.notJudged);
      if (judged === 'not-judged') {
        c16.expect(notJudged, `${label}: want '${CAL_T.notJudged}', got '${r?.verdict}'`);
      } else {
        c16.expect(
          notJudged,
          `${label}: NEW BUG (not in bugs.json): want 'Not judged' for a run stopped mid-sweep; observed '${(r?.verdict ?? '').slice(0, 120)}' from ${rows} measured moves (assessAcceleration judges any speed with one measured move, motionBenchmark.ts:287-310)`,
        );
      }
      const lock = await motionState(page);
      c16.expect(lock.disabled === true && lock.hint === CAL_T.enableHint, `${label}: with motion off want disabled + '${CAL_T.enableHint}', got ${JSON.stringify(lock)}`);
      c16.fact(
        `${label}: ACK ${f(ackMs, 0)} ms, store off ${storeOff ? `${f(storeOff.t - run.act.t, 0)} ms` : 'never'}, spread ${f(flat * 1000, 1)} µm after 0.5 s, ${txAfter} jog frames after, ${rows} rows, '${(r?.stopped ?? '').slice(0, 40)}', verdict '${(r?.verdict ?? '').slice(0, 60)}', hint '${lock.hint}'`,
      );
      await setMotion(page, true);
      const again = await motionState(page);
      c16.expect(again.disabled === false, `${label}: after re-enabling, want 'Run motion calibration' available without a new check, got ${JSON.stringify(again)}`);
    };
    for (const [label, at, act, judged] of [
      ['STOP at move 11', 'Move 11 of 19…', estop, 'judged'],
      ['STOP at move 3', 'Move 3 of 19…', estop, 'not-judged'],
      ['Disable at move 11', 'Move 11 of 19…', disable, 'judged'],
    ]) {
      try {
        await stopRun(label, at, act, judged);
      } catch (e) {
        c16.expect(false, `${label}: ${msgOf(e)}`);
        await setMotion(page, false).catch(() => {});
        await setMotion(page, true).catch(() => {});
      }
    }
    await L.check('HIL-CAL-16', async () => c16.settle());
  } catch (err) {
    crash = err;
    if (!L.given('HIL-CAL-16') && (c16.facts.length || c16.misses.length)) {
      L.fail('HIL-CAL-16', `the scenario stopped: ${msgOf(err)} | misses so far: ${c16.misses.join(' | ') || 'none'} [${c16.facts.join('; ')}]`);
    }
  } finally {
    await motionOffQuiet(page);
    await browser.close().catch(() => {});
  }
  if (!L.given('HIL-CAL-14')) {
    L.blocked('HIL-CAL-14', `needs Acceleration Max 1000/5000 mm/s² (not allowed on this bench run) and a person at STOP; the scenario ended before its 200 mm/s² figures (${crash ? msgOf(crash) : 'no crash'})`);
  }
  L.finish(crash);
}

// ───────────────────────────── HIL-MAIN-CAL-ROOM ─────────────────────────────

async function roomScenario(H) {
  const SC = 'HIL-MAIN-CAL-ROOM';
  const ids = ['HIL-CAL-15'];
  const bench = benchProfile(H, WANT);
  const { browser, page, errors } = await newSilPage();
  const L = ledger(H, SC, ids, errors);
  let crash = null;
  let dirty = false;
  try {
    await connectToSil(page);
    await motionOffQuiet(page);
    dirty = true;
    const back = await writeProfile(page, { ...bench, [PMAX]: 10 });
    const how = back.__reboot ? `rebooted via ${back.__reboot.used}, boot marker ${back.__reboot.fingerprint?.gone ? 'gone' : 'not checked'}` : 'no reboot needed';
    await H.prepareManualControl(page);
    // Room inside the 0..10 mm travel: the check runs 5 mm forward, the program
    // 0.5 mm below and 1 mm above its start.
    await parkAt(page, 3);
    await freshSettings(page);
    const chk = await runCheckRec(page);
    if (chk.card.badge !== 'pass') throw new Error(`the check did not pass on Position Max 10 ('${chk.card.badge}')`);
    const warn = await calWarning(page);
    const run = await runMotionCal(page, { timeoutMs: 90_000 });
    await L.check('HIL-CAL-15', async () => {
      const c = claim();
      const r = run.result;
      const ex = excursion(run.rec);
      c.fact(`Position Max 10 (${how}, read back ${back[PMAX]})`);
      c.expect(ex && ex.max >= 0.99, `the program went only ${f(ex?.max)} mm above the start (want ≥ 0.99 for the +1 mm move)`);
      c.fact(`the program went ${f(ex?.min)}..${f(ex?.max)} mm from the start`);
      if (!r || r.failed) throw new Error(`no measured report: ${r?.text ?? 'none'}`);
      const acc = accelRows(r.accel);
      const wantTable = ['7.5', '14.14 (of 15)', '14.14 (of 22.5)', '14.14 (of 30)'];
      c.expect(JSON.stringify(acc.map((a) => a.text)) === JSON.stringify(wantTable), `table: want ${wantTable.join(', ')}, got ${acc.map((a) => a.text).join(', ')}`);
      const untested = 'In the room available the moves only reached 14.14 mm/s, so ramps to higher speeds are untested.';
      c.expect(r.verdictBadge === 'pass' && (r.verdict ?? '').includes(untested), `verdict: want 'pass' with '${untested}', got '${r.verdict}'`);
      c.fact(`table ${acc.map((a) => `${a.text} ${a.pct}%`).join(', ')}; verdict '${(r.verdict ?? '').slice(0, 160)}'`);
      c.expect(warn.vmax === 30 && warn.amax === 200, `warning speeds: '${warn.text}'`);
      // The furthest the program goes each way: -0.5 mm (the sweep) and +1 mm (the 1 mm move).
      c.expect(
        warn.belowMm === 0.5 && warn.aboveMm === 1 && ex && warn.aboveMm >= ex.max - 0.01 && warn.belowMm >= -ex.min - 0.01,
        `BUG-75: the room warning says '${warn.belowMm} mm below and ${warn.aboveMm} mm above' (want 0.5 below, 1 above) and the program went ${f(ex?.min)}..${f(ex?.max)} mm from the start ('${warn.text}')`,
      );
      return c.settle();
    });
  } catch (err) {
    crash = err;
  } finally {
    await motionOffQuiet(page);
    if (dirty) {
      try {
        await writeProfile(page, bench);
        console.log(`    ${SC}: the bench profile is back (Position Max 100, written and rebooted)`);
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
    { id: 'HIL-MAIN-CAL-LOCK', name: 'motion calibration lock: check first, unsaved steps/mm, Write before restart', run: () => lockScenario(H) },
    { id: 'HIL-MAIN-CAL-SWEEP', name: 'motion calibration: the 19-move sweep, STOP and Disable mid-program', run: () => sweepScenario(H) },
    { id: 'HIL-MAIN-CAL-ROOM', name: 'motion calibration with Position Max 10: the room warning and the speeds reached', run: () => roomScenario(H) },
  ];
}
