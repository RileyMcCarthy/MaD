/**
 * HIL-CAL: the motor calibration panel (Settings → Motor calibration) and the
 * servo's integral gain, on the real machine. e2e/hil/behaviours.json holds
 * each behaviour's claim.
 *
 *   HIL-CAL     no profile change   HIL-CAL-05 refusals and busy, HIL-CAL-06 a
 *                                   steps/mm mismatch typed but not written,
 *                                   HIL-CAL-02 STOP and Disable mid-check
 *   HIL-CAL-2   profile tricks      HIL-CAL-03 the runaway guard (Encoder 600
 *                                   saved), HIL-CAL-07 wiring/scale faults
 *   HIL-CAL-3   servo gains         HIL-SERVO-01 Ki 12.5 vs Ki 0 overshoot and
 *                                   settle, HIL-CAL-09 Ki under a load
 *
 * The bench: a bare NEMA17 on a 6400-pulse/rev drive with a 2400 count/rev
 * encoder on its shaft, free spinning; the profile says 6400 servo and 2400
 * encoder steps/mm, so 1 mm is one revolution. The app talks to the machine
 * on its control port, which has no reset line: a connect is not a boot. The
 * firmware reads its profile once, at boot (dev_cogManager_config.c), so a
 * profile trick is Write, then the Reboot needed prompt's 'Reboot now' (the
 * protocol's reboot command), proved by the boot marker, then a read-back
 * (hil-profile.mjs writeProfile).
 *
 * Read from the source (main, #344/#347), not assumed:
 *   - Motor calibration is two routines (MotorCalibrationPanel.tsx): '1 ·
 *     Drive and encoder check' ('Run check'), a fixed 5 mm each way at 1 mm/s
 *     (motorCalibration.ts:34-35; no distance or speed fields), judged
 *     against the steps/mm TYPED (the draft) and moved with the machine's
 *     SAVED profile; and '2 · Motion calibration' ('Run motion calibration'),
 *     locked until a check passed on exactly the saved steps/mm
 *     (MotorCalibrationPanel.tsx:144,234-243,277-285).
 *   - STOP is the global status-bar button (App.tsx:117-126); "Disable
 *     motion" lives on Control, and leaving Settings mid-run is HIL-CAL-10's
 *     open defect (BUG-36). So Disable is exercised through the store action
 *     Control's button calls (setMotionEnabled(false)) with the panel on screen.
 *   - G124 runs with the stall guard off and its trajectory counting pulses
 *     (dev_servo.c), so a drive that ignores the pulses is, to the firmware
 *     and the app, an encoder that does not count.
 *   - Ki is stored in thousandths (MaDProtocol.yaml servoKi scale 1000), so
 *     the behaviour's "Ki 12500" is 12.5 /s² in the form.
 */
import { APP_URL, DEVICE_WAIT_MS, press, chooseDataFolder, waitPageTime, newSilPage, connectToSil } from '../fixtures.mjs';
import {
  FORWARD_TEXT,
  RUN_TEXT,
  book,
  checkButton,
  checkDescription,
  checkHint,
  configPanel,
  distanceSpeedFields,
  fieldIn,
  fmt,
  freshSettings,
  haltAfter,
  logSince,
  machineState,
  measuredJog,
  motionLock,
  motionOff,
  msgOf,
  rebootInto,
  runCheck,
  untilState,
} from './fw-cal-lib.mjs';
import { parkAt } from './cal-lib.mjs';
import { inPosition } from '../hil-profile.mjs';

const ENC = 'Encoder (step/mm)';
const SERVO = 'Servo (step/mm)';
const KI = 'Servo Ki (1/s^2)';
const DRIVE = 'Drive Enable Active Low';

/** OUTCOME_TEXT and the plan's reasons (motorCalibration.ts), and the panel's hints (MotorCalibrationPanel.tsx:234-243). */
const T = {
  enableHint: 'Enable motion to run it.',
  tooMany: (pulses) => `That is ${pulses} pulses each way; the calibration allows at most 200000. Check servo steps/mm.`,
  busy: 'Not run: the machine is busy with a move or a test.',
  disabled: 'Stopped: motion was disabled.',
  overtravel: 'Stopped: the encoder moved over three times further than the profile expects.',
  silent: 'The encoder did not count in either direction.',
  mismatch: /The steps\/mm entered don't match the hardware \(([\d.]+)% off\)/,
  checkFirst: 'Run the drive and encoder check first: this moves closed loop on the steps/mm saved on the machine.',
  fixed: '5 mm each way at 1 mm/s',
};

/** The bench profile the runner restored, with the values this module's arithmetic assumes. */
function benchProfile(H) {
  const bench = H.machine().config;
  if (!bench || typeof bench !== 'object') throw new Error('the runner has no bench profile (HIL preflight did not run)');
  const want = { [ENC]: 2400, [SERVO]: 6400, 'Servo Kp (1/s)': 10, [KI]: 0, [DRIVE]: true };
  const off = Object.entries(want).filter(([k, v]) => bench[k] !== v);
  if (off.length) throw new Error(`the bench profile is not the one this module assumes: ${off.map(([k]) => `${k}=${bench[k]}`).join(', ')}`);
  return bench;
}

const near = (got, want, rel) => Number.isFinite(got) && Math.abs(got / want - 1) <= rel;
const num = (re, text) => Number(re.exec(text ?? '')?.[1] ?? NaN);
const pulsesOf = (text) => num(/Sent (\d+) pulses each way/, text);
const fixOf = (fix) => ({ servo: num(/set servo steps\/mm to (\d+)/, fix), encoder: num(/set encoder steps\/mm to (\d+)/, fix) });
/** The texts the Run check button showed, collapsed to their changes. */
const shown = (rec) => rec.texts.map((e) => e.text).filter((t, i, all) => t !== null && (i === 0 || t !== all[i - 1]));
const storeMotionOff = async (page) => {
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    await useStore.getState().setMotionEnabled(false);
  });
};
/** 'Run motion calibration' unlocked at any moment the recorder saw. */
const motionUnlocked = (rec) => rec.motionButton.filter((m) => m.state.endsWith('|ENABLED')).map((m) => m.state);
/** How far the trajectory (Machine Setpoint) and the encoder (Machine Position) went during a run, in mm. */
function swing(rec) {
  const pts = rec.rows.filter((x) => Number.isFinite(x.pos) && Number.isFinite(x.cmd));
  if (!pts.length) return 'no samples recorded';
  const peak = (k) => pts.reduce((m, x) => Math.max(m, Math.abs(x[k] - pts[0][k])), 0);
  return `the trajectory swung ${fmt(peak('cmd'))} mm and the encoder ${fmt(peak('pos'), 4)} mm`;
}
/** Run `fn`; a failure carries what the axis did. */
function withSwing(rec, fn) {
  try {
    return fn();
  } catch (err) {
    throw new Error(`${msgOf(err)}; ${swing(rec)}`);
  }
}
/** Closed-loop moves (the motion calibration's jogs) and G124s since `wall`. */
const opsSince = (entries, wall, name) => logSince(entries, wall, 'proto', 'op-start', name).length;

/** A ratio-check report against what the run should have measured. Returns its evidence; throws on a miss. */
function assertRatioReport(r, { label, pulses, expected, measured, pct, fixServo, fixEncoder }) {
  const rep = r.report;
  const said = rep.text.slice(0, 600);
  const m = T.mismatch.exec(rep.text);
  const got = {
    pulses: pulsesOf(rep.text),
    expected: Number(rep.expected),
    measured: Number(rep.measured),
    pct: m ? Number(m[1]) : NaN,
    fix: fixOf(rep.fix),
  };
  const evidence =
    `${label}: badge '${rep.badge}', ${got.pulses} pulses each way → ${rep.measured ?? rep.perDirection} counts ` +
    `(expected ${rep.expected}), '${m ? m[0] : 'no mismatch line'}', fix "${rep.fix ?? '(none)'}"`;
  if (rep.badge !== 'error') throw new Error(`${label}: the headline is '${rep.badge}', not 'error': ${said}`);
  if (!m) throw new Error(`${label}: no ratio mismatch reported: ${said}`);
  if (got.pulses !== pulses) throw new Error(`${label}: sent ${got.pulses} pulses, ${pulses} planned: ${evidence}`);
  if (got.expected !== expected) throw new Error(`${label}: expected-counts ${got.expected}, wanted ${expected}: ${evidence}`);
  if (!near(got.measured, measured, 0.03)) throw new Error(`${label}: the encoder moved ${got.measured} counts, the hardware gives ~${measured}: ${evidence}`);
  if (Math.abs(got.pct - pct) > 3) throw new Error(`${label}: ${got.pct}% off, ~${pct}% wanted: ${evidence}`);
  if (!near(got.fix.servo, fixServo, 0.02) || !near(got.fix.encoder, fixEncoder, 0.02)) {
    throw new Error(`${label}: the fix suggests servo ${got.fix.servo} / encoder ${got.fix.encoder}, wanted ~${fixServo} / ~${fixEncoder}: ${evidence}`);
  }
  return evidence;
}

/** A new browser on the bench, connected on the control port (not a boot). */
async function openMachine() {
  const s = await newSilPage();
  await connectToSil(s.page);
  return s;
}

// ═══════════════════════ HIL-CAL: refusals, mismatch, STOP ═══════════════════════

function calScenario(H) {
  const ID = 'HIL-CAL';
  const IDS = ['HIL-CAL-05', 'HIL-CAL-06', 'HIL-CAL-02'];
  return {
    id: ID,
    name: 'Motor calibration: refusals and a busy machine, a servo steps/mm typed wrong, STOP and Disable mid-check',
    async run() {
      const { assert } = H;
      const bench = benchProfile(H);
      const enc = bench[ENC];
      const servo = bench[SERVO];
      const s = await openMachine();
      const { page, errors } = s;
      const b = book(H, ID, IDS, errors);
      let crash = null;
      try {
        // ── HIL-CAL-05: refusals ──
        await b.check('HIL-CAL-05', async () => {
          const locks = {};
          const lockOk = (k, l) => {
            locks[k] = l;
          };
          await motionOff(page);
          await untilState(page, (st) => st.motion === false, 'motion off', 5000);
          await freshSettings(page);
          const button = checkButton(page);
          const offLook = { disabled: await button.isDisabled(), hint: await checkHint(page), text: (await button.textContent())?.trim() };
          lockOk('motion off', await motionLock(page));
          const description = (await checkDescription(page)) ?? '';
          const fields = await distanceSpeedFields(page);

          await H.prepareManualControl(page);
          await freshSettings(page);
          const cfg = configPanel(page);
          const encF = fieldIn(cfg, ENC);
          const servoF = fieldIn(cfg, SERVO);
          const rows = {};
          const look = async (key) => {
            await waitPageTime(page, 250);
            rows[key] = { disabled: await button.isDisabled(), hint: await checkHint(page) };
            lockOk(key, await motionLock(page));
            return rows[key];
          };
          const put = async (field, value, blur = true) => {
            await field.fill(String(value));
            if (blur) await field.blur();
          };
          await look('ready');
          // Steps/mm of 0 is outside the machine's range (1 to 100000): it settles to 1.
          await put(encF, 0);
          const encSettled = await encF.inputValue();
          await put(encF, enc);
          await put(servoF, 0);
          const servoSettled = await servoF.inputValue();
          await put(servoF, servo);
          await put(servoF, 40001, false);
          await look('servo 40001');
          await put(servoF, servo);
          await look('restored');

          // Busy: a 10 s dwell test (nothing moves), then Run check.
          await chooseDataFolder(page);
          await H.seedProfiles(page, {
            sample: { serial: 'CAL-Busy', maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 },
            motion: { name: 'CAL-Busy', moves: [{ moveType: 'dwell', moveParameters: { position: 0, velocity: 0, time: 10_000 } }] },
          });
          await H.selectSeeded(page);
          await H.startRun(page);
          await page.locator('.panel', { hasText: 'New Test' }).getByText(/started/i).waitFor({ timeout: DEVICE_WAIT_MS });
          await untilState(page, (st) => st.running === true, 'the dwell test reported running', 8000);
          await freshSettings(page);
          const busy = await runCheck(page, { tailMs: 300 });
          lockOk('during the test', await motionLock(page));
          const busyMoves = opsSince(await H.appLogEntries(page), busy.pressWall, 'openLoopMove');
          const runningAtPress = busy.rec.rows.filter((r) => r.running !== null).slice(0, 5).map((r) => r.running);
          await untilState(page, (st) => st.running === false, 'the dwell test ending', 30_000);

          const want = [
            ['motion off', offLook, { disabled: true, hint: T.enableHint, text: RUN_TEXT }],
            ['ready', rows.ready, { disabled: false, hint: null }],
            ['servo 40001', rows['servo 40001'], { disabled: true, hint: T.tooMany(5 * 40001) }],
            ['restored', rows.restored, { disabled: false, hint: null }],
          ];
          const bad = want.filter(([, got, w]) => Object.entries(w).some(([k, v]) => got?.[k] !== v));
          const said = want.map(([k, got]) => `${k}: ${got?.disabled ? 'disabled' : 'enabled'}, hint ${JSON.stringify(got?.hint)}`).join('; ');
          const unlocked = [...Object.entries(locks).filter(([, l]) => l.disabled !== true).map(([k, l]) => `${k}: ${JSON.stringify(l)}`), ...motionUnlocked(busy.rec)];
          const problems = [];
          if (encSettled !== '1' || servoSettled !== '1') problems.push(`steps/mm 0 settled to encoder "${encSettled}", servo "${servoSettled}" (want "1")`);
          if (bad.length) problems.push(`refusals off: ${bad.map(([k, got, w]) => `${k} showed ${JSON.stringify(got)}, wanted ${JSON.stringify(w)}`).join(' | ')}`);
          if (!description.includes(T.fixed)) problems.push(`the check does not state '${T.fixed}': "${description}"`);
          if (fields !== 0) problems.push(`${fields} distance/speed field(s) are offered`);
          if (unlocked.length) problems.push(`'Run motion calibration' was unlocked: ${unlocked.join(' | ')}`);
          if (!runningAtPress.includes(true)) problems.push(`the dwell test was not running at the press (${JSON.stringify(runningAtPress)})`);
          if (!(busy.report.badge === 'not run' && busy.report.text.includes(T.busy))) problems.push(`during a test the report read: ${busy.report.text}`);
          if (busyMoves !== 0) problems.push(`${busyMoves} open-loop move(s) were sent during the test`);
          assert(problems.length === 0, `${problems.join('; ')} — ${said}`);
          return `${said}; steps/mm 0 settles to 1; the check states '${T.fixed}', no distance/speed fields; during a 10 s dwell test: '${busy.report.text}', ` +
            `0 G124 sent; 'Run motion calibration' disabled at every look (${Object.keys(locks).length} looks, hint "${locks.ready?.hint}")`;
        });

        // ── HIL-CAL-06: Servo 3200 typed, not written ──
        await b.check('HIL-CAL-06', async () => {
          await H.prepareManualControl(page);
          // From Machine 10 mm: the check's back leg ends where it started, and
          // from near 0 it can land a count below the travel and be refused.
          await parkAt(page, 10);
          await freshSettings(page);
          const servoF = fieldIn(configPanel(page), SERVO);
          await servoF.fill('3200');
          await servoF.blur();
          assert((await servoF.inputValue()) === '3200', 'the Servo (step/mm) edit did not stick');
          const r = await runCheck(page);
          const lock = await motionLock(page);
          await servoF.fill(String(servo));
          await servoF.blur();
          const back = await servoF.inputValue();
          const entries = await H.appLogEntries(page);
          const writes = logSince(entries, r.pressWall, 'proto', 'tx').filter((e) => String(e.msg ?? '').startsWith('WRITE_MACHINE_CONFIGURATION')).length;
          const closedLoop = opsSince(entries, r.pressWall, 'manualMove');
          // 5 mm at the typed 3200/mm = 16000 pulses; the profile predicts
          // 16000 × 2400/3200 = 12000 counts; the hardware gives 16000 pulses ×
          // 2400/6400 = 6000 (50% off); the fix: servo 2400/0.375 = 6400 or
          // encoder 3200 × 0.375 = 1200.
          const ratio = withSwing(r.rec, () => assertRatioReport(r, {
            label: 'Servo 3200 typed',
            pulses: 5 * 3200,
            expected: Math.round(5 * 3200 * (enc / 3200)),
            measured: 5 * 3200 * (enc / servo),
            pct: 50,
            fixServo: servo,
            fixEncoder: Math.round(3200 * (enc / servo)),
          }));
          const t = r.report.text;
          assert(!/Tracking/.test(t) && !t.includes('Not run.'), `the card still has a Tracking section or a 'Not run.' line: ${t}`);
          assert(lock.disabled === true && lock.hint === T.checkFirst && lock.result === 0, `'Run motion calibration' after the check: ${JSON.stringify(lock)}`);
          assert(motionUnlocked(r.rec).length === 0, `'Run motion calibration' unlocked during the check: ${motionUnlocked(r.rec).join(', ')}`);
          assert(closedLoop === 0, `${closedLoop} closed-loop move(s) sent`);
          assert(back === String(servo), `the Servo field was left at ${back}`);
          assert(writes === 0, `${writes} profile write(s) during the run`);
          return `${ratio}; no Tracking section; 'Run motion calibration' disabled with "${lock.hint}"; ` +
            `no closed-loop move, no profile write, field restored to ${back}`;
        });

        // ── HIL-CAL-02: STOP, then Disable, during 'driving forward…' ──
        await b.check('HIL-CAL-02', async () => {
          const variants = [
            ['STOP', (p) => press(p.getByTestId('estop'))],
            ['Disable motion (the store action Control\'s button calls)', storeMotionOff],
          ];
          const out = [];
          for (const [label, act] of variants) {
            await H.prepareManualControl(page);
            await freshSettings(page);
            const r = await runCheck(page, { during: { text: FORWARD_TEXT, afterMs: 1000, act } });
            const off = await untilState(page, (st) => st.motion === false, `motion off after ${label}`, 3000).catch((e) => ({ err: msgOf(e) }));
            const entries = await H.appLogEntries(page);
            const movesAfter = logSince(entries, r.actWall + 1, 'proto', 'op-start', 'openLoopMove').length;
            const textsAfter = r.rec.texts.filter((e) => e.t > r.actT).map((e) => e.text);
            const h = haltAfter(r.rec.rows, r.actT);
            const estopClicks = r.rec.marks.filter((m) => m.what === 'click estop').length;
            out.push({
              label,
              badge: r.report.badge,
              text: r.report.text,
              off,
              movesAfter,
              textsAfter,
              h,
              estopClicks,
              lock: await motionLock(page),
              unlocked: motionUnlocked(r.rec),
              swing: swing(r.rec),
            });
          }
          const desc = (x) =>
            `${x.label}: '${x.badge}' "${x.text.slice(0, 120)}"; moving ${fmt(x.h?.speedBefore, 2)} mm/s at the act, ` +
            `then ${fmt(x.h?.coastMm, 4)} mm more and still from ${fmt(x.h?.haltS, 2)} s (watched ${fmt(x.h?.watchedS, 1)} s); ` +
            `motion ${x.off?.err ? `not off (${x.off.err})` : 'off'}; ${x.movesAfter} G124 after; button after: ${x.textsAfter.join(' / ')}; ` +
            `'Run motion calibration' ${x.lock.disabled ? 'locked' : 'UNLOCKED'} ("${x.lock.hint}")`;
          const evidence = out.map((x) => `${desc(x)}; ${x.swing}`).join(' || ');
          for (const x of out) {
            assert(x.badge === 'stopped' && x.text.includes(T.disabled), `${x.label}: the card read '${x.badge}' "${x.text}" — ${evidence}`);
            assert(x.h && x.h.speedBefore > 0.5, `${x.label}: the carriage was not moving when it was stopped — ${evidence}`);
            assert(x.h.coastMm <= 0.25 && x.h.haltS !== null && x.h.haltS <= 0.5, `${x.label}: the carriage did not halt — ${evidence}`);
            assert(!x.off?.err, `${x.label}: motion was not off — ${evidence}`);
            assert(x.movesAfter === 0, `${x.label}: the check sent ${x.movesAfter} more leg(s) — ${evidence}`);
            assert(x.textsAfter.every((t) => t === null || t === FORWARD_TEXT || t === RUN_TEXT), `${x.label}: it went on to ${x.textsAfter.join(' / ')} — ${evidence}`);
            assert(x.lock.disabled === true && x.unlocked.length === 0, `${x.label}: 'Run motion calibration' unlocked (${JSON.stringify(x.lock)}, ${x.unlocked.join(', ')}) — ${evidence}`);
          }
          assert(out[0].estopClicks === 1, `the STOP click was not seen — ${evidence}`);
          return evidence;
        });
      } catch (err) {
        crash = err;
      } finally {
        await motionOff(page);
        await s.browser.close().catch(() => {});
      }
      b.finish(crash);
    },
  };
}

// ═══════════════════ HIL-CAL-2: the runaway guard, wiring and scale faults ═══════════════════

function faultScenario(H) {
  const ID = 'HIL-CAL-2';
  const IDS = ['HIL-CAL-03', 'HIL-CAL-07'];
  return {
    id: ID,
    name: 'Motor calibration on mis-set profiles: Encoder 600 trips the runaway guard, a drive that ignores pulses reads encoder-silent, 2400/2400 reads a ratio mismatch',
    async run() {
      const { assert } = H;
      const bench = benchProfile(H);
      const enc = bench[ENC];
      const servo = bench[SERVO];
      const s = await openMachine();
      const { page, errors } = s;
      const b = book(H, ID, IDS, errors);
      let crash = null;
      let restoreError = null;
      const sub = { silent: null, ratio: null };
      try {
        // ── HIL-CAL-03: Encoder 600 saved (a quarter of the true 2400) ──
        await b.check('HIL-CAL-03', async () => {
          const ENC_LOW = 600;
          const rb = await rebootInto(page, { ...bench, [ENC]: ENC_LOW });
          assert(rb.rebooted, `the profile change was not booted: ${rb.reboot}`);
          await H.prepareManualControl(page);
          await freshSettings(page);
          const typed = await fieldIn(configPanel(page), ENC).inputValue();
          assert(typed === String(ENC_LOW), `the form reads Encoder ${typed} after the reboot`);
          assert((await distanceSpeedFields(page)) === 0, 'the check offers a distance field');
          const r = await runCheck(page, { timeoutMs: 40_000 });
          const off = await untilState(page, (st) => st.motion === false, 'motion off after the guard', 3000).catch((e) => ({ err: msgOf(e) }));
          const moves = logSince(await H.appLogEntries(page), r.pressWall, 'proto', 'op-start', 'openLoopMove').length;
          const pts = r.rec.rows.filter((x) => Number.isFinite(x.pos));
          const p0 = pts.length ? pts[0].pos : NaN;
          const peak = pts.reduce((m, x) => Math.max(m, Math.abs(x.pos - p0)), 0);
          // The forward leg starts where the take-up left the carriage.
          const fwdAt = r.rec.texts.find((e) => e.text === FORWARD_TEXT);
          const fwdStart = fwdAt && Number.isFinite(fwdAt.pos) ? fwdAt.pos : NaN;
          const fwdPeak = pts.filter((x) => fwdAt && x.t >= fwdAt.t).reduce((m, x) => Math.max(m, Math.abs(x.pos - fwdStart)), 0);
          const texts = shown(r.rec);
          // Planned (motorCalibration.ts): 5 mm × 6400 = 32000 pulses a leg and
          // 0.5 mm × 6400 = 3200 for each take-up; expected 32000 × 600/6400 =
          // 3000 counts, so the guard is 3 × 3000 / 600 = 15 mm of reported
          // travel per leg. The hardware turns 3200 pulses into half a turn,
          // 1200 counts, which a 600/mm profile reports as 2 mm (under the
          // guard); the forward leg trips it at 15 mm reported = 3.75 turns.
          const bound = (3 * 32000 * (ENC_LOW / servo)) / ENC_LOW;
          const realMm = (mm) => (mm * ENC_LOW) / enc;
          const evidence =
            `Encoder ${ENC_LOW} saved (${rb.reboot}; position ${fmt(rb.posBefore)} → ${fmt(rb.posAfter)} mm), fixed 5 mm check at 1 mm/s: ` +
            `'${r.report.badge}' "${r.report.text.slice(0, 220)}"; button ${texts.join(' / ')}; ${moves} G124 sent; forward leg moved ` +
            `${fmt(fwdPeak)} mm as reported (guard ${fmt(bound)} mm, ${fmt(realMm(fwdPeak))} mm of shaft), ${fmt(peak)} mm reported in all ` +
            `(${fmt(realMm(peak))} mm of shaft incl. the take-up); motion ${off.err ? `not off (${off.err})` : 'off'}; ${swing(r.rec)}`;
          assert(r.report.badge === 'stopped' && r.report.text.includes(T.overtravel), `the guard did not stop it: ${evidence}`);
          assert(!off.err, `motion was not disabled: ${evidence}`);
          assert(texts.includes(FORWARD_TEXT), `the take-up did not complete into 'driving forward…': ${evidence}`);
          assert(fwdPeak > bound && realMm(fwdPeak) <= 4.2 && realMm(peak) <= 4.8, `the travel does not fit a guard trip: ${evidence}`);
          assert(moves === 2, `${moves} G124 sent, 2 expected (the take-up and the forward leg): ${evidence}`);
          await page.goto(`${APP_URL}#/control`);
          await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
          return `${evidence}; Control reads 'Motion: disabled'`;
        });

        // ── HIL-CAL-07 (1): the drive ignores every pulse (Drive enable flipped to High) ──
        try {
          const rb = await rebootInto(page, { ...bench, [DRIVE]: false });
          await H.prepareManualControl(page);
          await freshSettings(page);
          const r = await runCheck(page);
          const moves = logSince(await H.appLogEntries(page), r.pressWall, 'proto', 'op-start', 'openLoopMove').length;
          const during = r.rec.rows.filter((x) => x.motion !== null);
          const faults = [...new Set(during.map((x) => x.fault))];
          const motionDropped = during.some((x) => x.motion === false);
          const pts = r.rec.rows.filter((x) => Number.isFinite(x.pos) && Number.isFinite(x.cmd));
          const cmdPeak = pts.length ? pts.reduce((m, x) => Math.max(m, Math.abs(x.cmd - pts[0].cmd)), 0) : NaN;
          const posPeak = pts.length ? pts.reduce((m, x) => Math.max(m, Math.abs(x.pos - pts[0].pos)), 0) : NaN;
          await motionOff(page);
          const evidence =
            `Drive enable High (${rb.reboot}), 5 mm at 1 mm/s: '${r.report.badge}' ` +
            `"${r.report.text.slice(0, 160)}"; counts ${r.report.measured ?? r.report.perDirection} of ${r.report.expected}; ${moves} G124 sent; ` +
            `trajectory swung ${fmt(cmdPeak)} mm, encoder ${fmt(posPeak, 4)} mm; faults seen ${JSON.stringify(faults)}, motion ` +
            `${motionDropped ? 'dropped' : 'stayed on'}`;
          assert(r.report.badge === 'error' && r.report.text.includes(T.silent), `not encoder-silent: ${evidence}`);
          assert(moves === 4, `the run did not send all four legs: ${evidence}`);
          assert(faults.every((f) => f === 0) && !motionDropped, `a fault (SERVO_STALL is 9) or a disable during G124: ${evidence}`);
          assert(posPeak < 0.01, `the encoder moved, so the drive did not ignore the pulses: ${evidence}`);
          sub.silent = { ok: true, evidence };
        } catch (err) {
          sub.silent = { ok: false, evidence: msgOf(err) };
        }

        // ── HIL-CAL-07 (2): a 2400/2400 profile on the 6400-pulse drive ──
        try {
          const rb = await rebootInto(page, { ...bench, [SERVO]: enc });
          await H.prepareManualControl(page);
          await freshSettings(page);
          const r = await runCheck(page);
          await motionOff(page);
          // 5 mm × 2400 = 12000 pulses; expected 12000 × 2400/2400 = 12000
          // counts; the hardware: 12000 × 2400/6400 = 4500 (62.5% short);
          // fix: servo 2400/0.375 = 6400, or encoder 2400 × 0.375 = 900.
          const evidence = withSwing(r.rec, () => assertRatioReport(r, {
            label: `${enc}/${enc} saved (${rb.reboot})`,
            pulses: 5 * enc,
            expected: 5 * enc,
            measured: 5 * enc * (enc / servo),
            pct: 62.5,
            fixServo: servo,
            fixEncoder: Math.round(enc * (enc / servo)),
          }));
          sub.ratio = { ok: true, evidence };
        } catch (err) {
          sub.ratio = { ok: false, evidence: msgOf(err) };
        }

        const failed = Object.entries(sub).filter(([, x]) => !x?.ok);
        if (failed.length) {
          b.fail('HIL-CAL-07', failed.map(([k, x]) => `${k}: ${x?.evidence ?? 'not reached'}`).join(' | '));
        } else {
          b.blocked(
            'HIL-CAL-07',
            'needs a person at the encoder: swap the encoder A and B wires at the board (P9/P10), enable motion, press Run check ' +
              '(Settings → Motor calibration), then put them back; and unplug the encoder connector for a true unplugged run — expected: ' +
              '"The encoder counts the opposite way to the motion…" (direction-reversed) or "…counted the same way whichever ' +
              'way…" (direction-inconsistent) for the swap, and unplugged "The encoder did not count in either direction." with no ' +
              'SERVO_STALL during the G124 legs. A swap cannot be made from the profile (a negative steps/mm is refused by planCalibration and ' +
              `app_motion). Checked here without a person: ${sub.silent.evidence} || ${sub.ratio.evidence}`,
          );
        }
      } catch (err) {
        crash = err;
      } finally {
        try {
          await motionOff(page);
          await rebootInto(page, bench);
          await motionOff(page);
        } catch (err) {
          restoreError = msgOf(err);
        }
        await s.browser.close().catch(() => {});
      }
      if (restoreError) crash ??= new Error(`could not put the bench profile back: ${restoreError}`);
      b.finish(crash);
    },
  };
}

// ═══════════════════════ HIL-CAL-3: the integral gain ═══════════════════════

function gainScenario(H) {
  const ID = 'HIL-CAL-3';
  const IDS = ['HIL-SERVO-01', 'HIL-CAL-09'];
  const MOVES = [10, -10, 10, -10, 10, -10];
  const SPEED = 5;
  return {
    id: ID,
    name: 'Servo integral: 10 mm jogs at 5 mm/s with Ki 0, 12.5 and 50 /s² (Kp 10) — overshoot and settle',
    async run() {
      const bench = benchProfile(H);
      const enc = bench[ENC];
      const jogMachine = { encoderStepsPerMM: enc, inPositionWindowUm: inPosition(bench).setUm };
      const s = await openMachine();
      const { page, errors } = s;
      const b = book(H, ID, IDS, errors);
      let crash = null;
      let restoreError = null;
      const sets = {};
      const reboots = [];
      /** Six 10 mm jogs at 5 mm/s (alternating), then a +1 mm marker jog: after the reboot the position must read 0, not 1. */
      const measureSet = async (label) => {
        await H.prepareManualControl(page);
        const moves = [];
        for (const d of MOVES) {
          const m = await measuredJog(page, d, SPEED, jogMachine);
          if (m.why || !m.arrived) throw new Error(`${label}: the ${d} mm jog ${m.why ?? 'never arrived'} (${JSON.stringify(m)})`);
          moves.push(m);
        }
        const marker = await measuredJog(page, 1, SPEED, jogMachine, { holdMs: 300 });
        if (marker.why || !marker.arrived) throw new Error(`${label}: the +1 mm marker jog ${marker.why ?? 'never arrived'}`);
        await motionOff(page);
        sets[label] = moves;
        return moves;
      };
      /** Boot the gains; the encoder re-zeroes at boot, so the marker jog's +1 mm must read 0 after it. */
      const bootGains = async (profile, label) => {
        const r = await rebootInto(page, profile);
        reboots.push(`${label}: ${r.reboot}, position ${fmt(r.posBefore)} → ${fmt(r.posAfter)} mm`);
        if (!r.rebooted || !(Math.abs(r.posAfter) < 0.05)) {
          throw new Error(`${label}: no boot seen (${r.reboot}; position ${r.posBefore} → ${r.posAfter} mm), so the gains may not have been applied`);
        }
        return r;
      };
      const summary = (moves) => {
        const os = moves.map((m) => m.overshootUm);
        const st = moves.map((m) => m.settleMs);
        return {
          maxOs: Math.max(...os),
          meanOs: os.reduce((a, c) => a + c, 0) / os.length,
          maxSettle: st.some((x) => x === null) ? null : Math.max(...st),
          meanSettle: st.some((x) => x === null) ? null : st.reduce((a, c) => a + c, 0) / st.length,
          maxHold: Math.max(...moves.map((m) => m.holdSpreadUm)),
          dt: moves[0].dtMs,
        };
      };
      const line = (label) => {
        const ms = sets[label];
        if (!ms) return `${label}: not measured`;
        const x = summary(ms);
        return `${label}: overshoot ${ms.map((m) => fmt(m.overshootUm, 1)).join('/')} µm (max ${fmt(x.maxOs, 1)}), settle ` +
          `${ms.map((m) => (m.settleMs === null ? 'never' : Math.round(m.settleMs))).join('/')} ms, final ${ms.map((m) => fmt(m.finalErrorUm, 2)).join('/')} µm, ` +
          `hold spread ≤ ${fmt(x.maxHold, 2)} µm, peak following ${fmt(Math.max(...ms.map((m) => m.peakFollowingUm)), 1)} µm`;
      };
      try {
        const now = await machineState(page);
        if (now.motion === null) throw new Error('the machine never reported its state');
        await measureSet('Ki 0');
        await bootGains({ ...bench, [KI]: 12.5 }, 'Ki 12.5');
        await measureSet('Ki 12.5');
        await bootGains({ ...bench, [KI]: 50 }, 'Ki 50');
        await measureSet('Ki 50');
      } catch (err) {
        crash = err;
      } finally {
        try {
          await motionOff(page);
          const r = await rebootInto(page, bench);
          reboots.push(`restore: ${r.reboot}`);
          await motionOff(page);
        } catch (err) {
          restoreError = msgOf(err);
        }
        await s.browser.close().catch(() => {});
      }
      const evidence = `${line('Ki 0')} || ${line('Ki 12.5')} || ${line('Ki 50')}; Kp 10, Accel Max ${bench['Acceleration Max (mm/s^2)']} mm/s², ` +
        `samples every ~${fmt(sets['Ki 0']?.[0]?.dtMs, 1)} ms, 1 count = ${fmt(1000 / enc, 3)} µm; ${reboots.join('; ')}`;

      if (sets['Ki 0'] && sets['Ki 12.5']) {
        await b.check('HIL-SERVO-01', async () => {
          const k0 = summary(sets['Ki 0']);
          const k12 = summary(sets['Ki 12.5']);
          // The margins are this bench's own noise. Two runs of Ki 0 alone
          // overshot 3.3-8.7 µm (one count is 0.417 µm, samples ~16.7 ms
          // apart) and settled in 24-160 ms, so a maximum of a few moves moves
          // by ~3 µm and ~100 ms from run to run while the means hold within
          // ~0.5 µm and ~30 ms. The regression this guards against is far
          // outside both: the ungated integral handed back 16.2 µm at Ki 12.5
          // (dev_servo.c) and decays over ~Kp/Ki = 0.8 s.
          H.assert(k0.maxSettle !== null, `with Ki 0 a move never settled within one count, so there is no baseline: ${evidence}`);
          H.assert(k12.maxSettle !== null, `with Ki 12.5 a move never settled within one count: ${evidence}`);
          const lim = {
            meanOs: k0.meanOs + 1.5,
            maxOs: Math.max(5, k0.maxOs) + 3,
            meanSt: k0.meanSettle + 60,
            maxSt: k0.maxSettle + 100,
          };
          const verdict =
            `Ki 12.5 vs Ki 0: overshoot mean ${fmt(k12.meanOs, 1)} vs ${fmt(k0.meanOs, 1)} µm (bound ${fmt(lim.meanOs, 1)}), ` +
            `max ${fmt(k12.maxOs, 1)} vs ${fmt(k0.maxOs, 1)} µm (bound ${fmt(lim.maxOs, 1)}); settle mean ${Math.round(k12.meanSettle)} vs ` +
            `${Math.round(k0.meanSettle)} ms (bound ${Math.round(lim.meanSt)}), max ${Math.round(k12.maxSettle)} vs ${Math.round(k0.maxSettle)} ms ` +
            `(bound ${Math.round(lim.maxSt)})`;
          H.assert(k12.meanOs <= lim.meanOs && k12.maxOs <= lim.maxOs, `Ki 12.5 overshoots more than Ki 0: ${verdict}; ${evidence}`);
          H.assert(k12.meanSettle <= lim.meanSt && k12.maxSettle <= lim.maxSt, `Ki 12.5 settles slower than Ki 0: ${verdict}; ${evidence}`);
          return `${verdict}; ${evidence}`;
        });
      } else {
        b.fail('HIL-SERVO-01', `not measured: ${crash ? msgOf(crash) : 'unknown'}; ${evidence}`);
      }
      b.blocked(
        'HIL-CAL-09',
        'needs a constant load on the axis: hang a weight on a cord wound on the shaft (or a spring) giving a steady pull of a ' +
          'few N, write Servo Kp 10 and Servo Ki 50, Reboot now, enable motion and watch the encoder for 10 s; then jog 5 mm at 0.5 mm/s ' +
          'with Ki 0 and again with Ki 50 — expected: with Ki 50 the position comes back to within about 0.25 µm of target after a ' +
          'few seconds (below this encoder\'s 0.417 µm count, so read it as within one count) and the slow move shows no steady lag, ' +
          'where Ki 0 holds off by load/Kp. The bench has no load: free spinning, the error the integral exists to remove is zero. ' +
          'The 0.25 µm figure is the host unit test\'s mean following error against a continuous plant model ' +
          '(test_dev_servo.c, servo.integral-nulls-load-*); on this machine the In-Position Window is 2 counts (0.83 µm, its default 1 µm), ' +
          'so a parked axis may sit up to 0.83 µm off whatever Ki is. ' +
          `Seen here unloaded: ${line('Ki 50')}`,
      );
      if (restoreError) crash ??= new Error(`could not put the bench profile back: ${restoreError}`);
      b.finish(crash);
    },
  };
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  return [calScenario(H), faultScenario(H), gainScenario(H)];
}
