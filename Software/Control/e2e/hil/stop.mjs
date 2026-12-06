/* global console, window, document */
/**
 * HIL-STOP: stopping the real machine, and the controls that may move it.
 * See e2e/hil/behaviours.json for what each behaviour claims.
 *
 *   HIL-STOP    (no profile change)  HIL-SAFE-06, -09, -10, -12, -13, -14, -15, -16, -26
 *   HIL-STOP-2  (profile tricks)     HIL-SAFE-05, -11
 *
 * The bench (verify, don't assume): a bare stepper on a 2400 count/rev
 * encoder, 1 mm = 1 rev, no carriage, no endstops, a load cell reading about
 * -1.18 N at rest. The protocol is on the control port, which has no reset
 * line: a connect finds the machine as the last scenario left it, so HIL-STOP
 * reboots it (the reboot command, H.reboot) for a fresh machine: motion off,
 * position 0, the drive holding the rotor.
 *
 * HIL-STOP-2 needs states the bench does not reach by itself, and gets them
 * through the machine profile, which the firmware reads only at boot
 * (app_control_init: maxForceTensile; dev_cogManager_config.c: the drive's
 * enable polarity). hil-profile.mjs writeProfile writes it, lets the card
 * take it, reboots ('Reboot now', with the boot fingerprint) and reads it
 * back:
 *   - Tensile Force Max below the at-rest reading puts the machine over its
 *     frame tension limit: RESTRICTION MACHINE_TENSION, so enabled motion is
 *     the RESTRICTED state (app_control.c, processRestrictions).
 *   - 'Drive enable' flipped to High makes the drive ignore every move, so a
 *     jog latches SERVO_STALL (dev_servo.h, the travel check).
 * The bench profile goes back in a finally, and is read back after a reboot.
 */
import {
  APP_URL,
  DEVICE_WAIT_MS,
  newSilPage,
  connectToSil,
  press,
  enableMotion,
  dropLink,
  chooseDataFolder,
  awaitResponding,
  waitPageTime,
} from '../fixtures.mjs';
import {
  pageNow,
  liveSample,
  recordToasts,
  toastsSince,
  writeReplies,
  txOf,
  tagged,
  badges,
  motionButton,
  controlView,
  MOVE_CONTROLS,
  startRecorder,
  stopRecorder,
  traceMove,
  analyseStop,
  f3,
  ms,
  watchStateUnlock,
  knownStateProblems,
  safeStop,
  setField,
  awaitBadges,
  gotoControl,
  lin,
  sampleProfile,
  selectProfiles,
  startRunNow,
  awaitRunnerMessage,
  runnerMessage,
  verdictBook,
  BenchFault,
  BENCH_MOTOR,
  BENCH_MOTOR_FIX,
  stallsSince,
  clearBenchStall,
  zeroAtOrigin,
} from './safety-probe.mjs';
import { tensionPastRest, writeProfile } from '../hil-profile.mjs';

const JOG_UP = '+ Jog up';
const JOG_DOWN = '− Jog down';
const ESTOP_WARN = 'Emergency stop — motion disabled.';
const ESTOP_ERROR = 'Emergency stop sent — confirm the machine has stopped.';
const ROUTES = ['connect', 'control', 'profiles', 'create', 'runs', 'firmware', 'about', 'settings'];
const ESTOP_LABEL = 'Emergency stop: disable all motion';

/** The bench's constants, from the profile the suite found (HIL preflight). */
function benchConstants(H) {
  const cfg = H.machine().config;
  if (!cfg) throw new Error('HIL-STOP: the suite has no machine profile (preflight did not run)');
  const enc = Number(cfg['Encoder (step/mm)']);
  if (!(enc > 0)) throw new Error(`HIL-STOP: no encoder steps/mm in the profile (${JSON.stringify(cfg)})`);
  const countMm = 1 / enc;
  return {
    cfg,
    countMm,
    // ±2 encoder counts, plus the nanometre rounding of the wire.
    tol2: 2 * countMm + 2e-6,
    positionMax: Number(cfg['Position Max (mm)']),
    jawOffset: Number(cfg['Jaw Offset (mm)']),
    homingVelocity: Number(cfg['Homing Velocity (mm/s)']),
  };
}

const counts = (mm, countMm) => (Number.isFinite(mm) ? `${(mm / countMm).toFixed(1)} counts` : String(mm));

/**
 * The most a stepper re-energizing can pull its rotor: the drive holds the
 * electrical angle it had when it was disabled, and a rotor that coasted on
 * de-energized is drawn to the nearest equilibrium, within half an electrical
 * cycle (4 full steps; a 1.8 deg motor at 1 rev/mm on this bench: 4/200 mm =
 * 48 counts). Measured on the bench after STOP from 10 mm/s (0.4 mm coast):
 * +26 counts 26 ms after the enable ack, the servo back on its setpoint
 * (the pre-enable encoder position, dev_servo_private_resync) by ~360 ms.
 * Anything past one cycle would be commanded motion: a resumed 2 mm/s jog
 * covers it in 10 ms, homing in 2 ms.
 */
const ENERGIZE_MM = 4 / 200;

/**
 * Enable motion from Control, then hold for `holdMs` + 1 s from the moment
 * the badge reads enabled, recording the position all along: before the
 * press, at the machine's ack, and after. `strict` is "unchanged to ±2
 * counts from before the press, the whole time"; `settled` is "back within
 * ±2 counts of where it was before within 1 s of the ack, then held there
 * `holdMs`, and never further than an energize snap". A move of more than
 * 0.5 mm sends STOP at once (nothing here should move).
 */
async function enableAndHold(page, holdMs, k, H) {
  await startRecorder(page, { guardMm: 0.5 });
  const t0 = await pageNow(page);
  await enableMotion(page);
  const tBadge = await pageNow(page);
  await waitPageTime(page, holdMs + 1000);
  const rec = await stopRecorder(page);
  const ack = writeReplies(await H.appLogEntries(page), 'WRITE_MOTION_ENABLE', t0).find((e) => e.tag === 'ack');
  const pts = rec?.pts ?? [];
  const before = pts.length ? pts[0][1] : NaN;
  const final = pts.length ? pts[pts.length - 1][1] : NaN;
  const ackT = ack ? ack.t : NaN;
  let settleT = ackT;
  for (let i = pts.length - 1; i >= 0; i -= 1) {
    if (Math.abs(pts[i][1] - final) > k.tol2) {
      settleT = i + 1 < pts.length ? pts[i + 1][0] : rec.t1;
      break;
    }
  }
  settleT = Math.max(settleT, ackT);
  const excursion = Math.max(0, ...pts.map(([, x]) => Math.abs(x - before)));
  const flatMs = rec ? rec.t1 - settleT : 0;
  const series = pts.slice(0, 14).map(([t, x]) => `${Math.round(t - ackT)}:${((x - before) / k.countMm).toFixed(1)}`).join(' ');
  const strict = Boolean(ack) && pts.length > 0 && !rec.tripped && excursion <= k.tol2 && rec.t1 - tBadge >= holdMs;
  const settled =
    Boolean(ack) &&
    pts.length > 0 &&
    !rec.tripped &&
    excursion <= ENERGIZE_MM &&
    Math.abs(final - before) <= k.tol2 &&
    settleT - ackT <= 1000 &&
    flatMs >= holdMs;
  return {
    before,
    strict,
    settled,
    text:
      `enabled at ${f3(before)} mm (badge ${ms(tBadge - ackT)} after the ack); most ${counts(excursion, k.countMm)} off` +
      `${rec?.tripped ? ' (moved over 0.5 mm: STOP sent)' : ''}, ` +
      `within ±2 counts of ${f3(final)} mm (${counts(final - before, k.countMm)} from before) from ${ms(settleT - ackT)} after the ack for ${ms(flatMs)}; ` +
      `[ms from ack: counts from before] ${series}`,
  };
}

/** Where STOP sits, and whether a click at its centre would land on it: what covers it, if anything. */
const estopHit = (page) =>
  page.evaluate(() => {
    const el = document.querySelector('[data-testid="estop"]');
    if (!el) return { present: false };
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const at = document.elementFromPoint(x, y);
    return { present: true, x, y, hit: Boolean(at && (at === el || el.contains(at))), at: at ? at.outerHTML.slice(0, 80) : null };
  });

export default function scenarios(H) {
  const { assert } = H;

  // ───────────────────────────── HIL-STOP ─────────────────────────────
  const STOP_IDS = [
    'HIL-SAFE-13',
    'HIL-SAFE-06',
    'HIL-SAFE-26',
    'HIL-SAFE-14',
    'HIL-SAFE-15',
    'HIL-SAFE-16',
    'HIL-SAFE-09',
    'HIL-SAFE-10',
    'HIL-SAFE-12',
  ];

  const stop1 = {
    id: 'HIL-STOP',
    name: 'STOP and Disable halt jogs and homing for good; jogs/Home locked with motion off; controls locked until the state is known; STOP on every screen',
    async run() {
      const k = benchConstants(H);
      const b = verdictBook(H, 'HIL-STOP', STOP_IDS);
      const { browser, page, errors } = await newSilPage();
      const safe06 = { unknown: [], routes: [], live: null, modal: null, dropped: null, disconnected: null };
      let err = null;
      try {
        // ── HIL-SAFE-13 (and the start of -06) ──
        // A: the given, literally: Connect, then Control at once. Control first, so
        // its code-split chunk is loaded before the window opens.
        await page.goto(`${APP_URL}#/control`);
        await page.getByText('Connect a device to see live data.').waitFor({ timeout: DEVICE_WAIT_MS });
        await page.goto(`${APP_URL}#/connect`);
        await press(page.getByTestId('connect-device'));
        const wA = await watchStateUnlock(page, { maxMs: DEVICE_WAIT_MS, clickControl: true });
        await awaitResponding(page);
        await H.assertOnControlPort(page);
        // B: the window a booting machine opens (what the old DTR connect gave):
        // the reboot command, the app's own reconnect 2 s later, and Control
        // watched across it. It also leaves a fresh machine for the rest.
        const watching = watchStateUnlock(page, { maxMs: 40_000, armed: false });
        const rb = await H.reboot(page, { via: 'app' });
        const wB = await watching;
        safe06.unknown = [wA, wB];
        for (const [n, w] of [['A connect', wA], ['B reboot', wB]]) {
          console.log(`    [13 ${n}] ${JSON.stringify({ ...w, afterKnown: w.afterKnown ? { badges: w.afterKnown.badges, banner: w.afterKnown.banner } : null })}`);
        }
        console.log(`    [13] reboot: used ${rb.used}, ${rb.ms} ms${rb.notes.length ? `, ${rb.notes.join('; ')}` : ''}`);
        await b.check('HIL-SAFE-13', async () => {
          assert(wA.clickedControl, 'the Control link was not found in the sidebar');
          const frames = wA.unknownFrames + wB.unknownFrames;
          assert(
            frames > 0,
            `Control never showed the controls before the first state (connect: state known ${wA.knownAtMs} ms after the click; reboot: ${wB.knownAtMs} ms): the window was not caught`,
          );
          const violations = [...wA.violations.map((x) => `connect: ${x}`), ...wB.violations.map((x) => `reboot: ${x}`)];
          assert(violations.length === 0, `while the state was unknown: ${violations.join('; ')}`);
          const want = ['Motion …', 'Home', 'Zero force', 'Zero length', '0.1 mm', '1 mm', '5 mm', '10 mm', JOG_DOWN, JOG_UP, 'Jog (mm)', 'Speed (mm/s)'];
          const names = wA.namesUnknown ?? wB.namesUnknown ?? [];
          const missing = want.filter((n) => !names.includes(n));
          assert(missing.length === 0, `controls not on screen while unknown: ${missing.join(', ')} (saw ${names.join(', ')})`);
          const after = [];
          if (wA.unknownFrames > 0) after.push(...knownStateProblems(wA.afterKnown).map((x) => `connect: ${x}`));
          after.push(...knownStateProblems(wB.afterKnown).map((x) => `reboot: ${x}`));
          assert(after.length === 0, `300 ms after the first state: ${after.join('; ')}`);
          const ban = wA.unknownBanner ?? wB.unknownBanner;
          return (
            `${wA.unknownFrames} frames (connect, ${wA.unknownFirstMs}-${wA.unknownLastMs} ms) and ${wB.unknownFrames} frames (reboot, ${wB.unknownFirstMs}-${wB.unknownLastMs} ms) ` +
            `with every control disabled, '—' badges, banner ${JSON.stringify(ban)}, Home/jog titles ${JSON.stringify(wA.unknownTitles ?? wB.unknownTitles)}; ` +
            `after the first state (motion ${wB.afterKnown?.badges?.Motion}): zero buttons and the toggle unlocked, Home/jogs/presets/fields still locked 'Enable motion first.'` +
            `${wA.unknownFrames > 0 ? ` (connect's first state: motion ${wA.afterKnown?.badges?.Motion}, as expected)` : ''}`
          );
        });

        // ── HIL-SAFE-06: STOP on every route ──
        for (const r of ROUTES) {
          await page.goto(`${APP_URL}#/${r}`);
          const estop = page.getByTestId('estop');
          let ok = true;
          try {
            await estop.waitFor({ state: 'visible', timeout: 5000 });
          } catch {
            ok = false;
          }
          const enabled = ok && (await estop.isEnabled());
          const label = ok ? await estop.getAttribute('aria-label') : null;
          const hit = ok ? (await estopHit(page)).hit : false;
          safe06.routes.push({ r, visible: ok, enabled, label, hit });
        }
        // #/live is no longer a page (#344); judged by HIL-SAFE-26, recorded here.
        await page.goto(`${APP_URL}#/live`);
        await waitPageTime(page, 1000);
        safe06.live = await page.getByTestId('estop').count();
        // A modal over the page (here the app's own Reboot needed prompt, which
        // opens after every configuration write, on every page): can STOP still
        // be clicked? (BUG-29)
        await page.goto(`${APP_URL}#/control`);
        await page.evaluate(async () => {
          const { useStore } = await import('/src/store/useStore.ts');
          useStore.setState({ rebootNeeded: true });
        });
        await page.getByTestId('reboot-later').waitFor({ timeout: 5000 });
        {
          const hit = await estopHit(page);
          const t0 = await pageNow(page);
          if (hit.present) await page.mouse.click(hit.x, hit.y);
          await waitPageTime(page, 800);
          const fired = tagged((await H.appLogEntries(page)).filter((e) => e.t >= t0), 'store', 'estop').length;
          const stillOpen = await page.getByTestId('reboot-later').count();
          safe06.modal = { ...hit, fired, closedByClick: stillOpen === 0 };
        }
        await page.evaluate(async () => {
          const { useStore } = await import('/src/store/useStore.ts');
          useStore.getState().dismissReboot();
        });
        await page.getByTestId('reboot-later').waitFor({ state: 'detached', timeout: 5000 });

        // ── HIL-SAFE-26: an unknown route ──
        await b.check('HIL-SAFE-26', async () => {
          await page.goto(`${APP_URL}#/config`);
          await page.waitForFunction(() => window.location.hash === '#/settings', null, { timeout: 5000 }).catch(() => {});
          const configHash = await page.evaluate(() => window.location.hash);
          const configStop = await page.getByTestId('estop').isVisible();
          const seen = {};
          for (const route of ['nope', 'live']) {
            await page.goto(`${APP_URL}#/${route}`);
            await waitPageTime(page, 1500);
            seen[route] = await page.evaluate(() => ({
              hash: window.location.hash,
              estop: Boolean(document.querySelector('[data-testid="estop"]')),
              sidebar: Boolean(document.querySelector('nav.nav')),
              text: (document.body.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 120),
            }));
          }
          console.log(`    [26] #/config → ${configHash} (STOP ${configStop}); ${JSON.stringify(seen)}`);
          await page.goto(`${APP_URL}#/control`);
          assert(configHash === '#/settings' && configStop, `#/config did not land on Settings with STOP (hash ${configHash}, STOP ${configStop})`);
          const blank = Object.entries(seen).filter(([, s]) => !s.estop || !s.sidebar);
          assert(
            blank.length === 0,
            `BUG-30: expected a redirect or a not-found panel with the sidebar and STOP; observed, still connected: ` +
              blank.map(([r, s]) => `#/${r} renders ${s.text ? JSON.stringify(s.text) : 'a blank page'} (sidebar ${s.sidebar}, STOP ${s.estop}, hash ${s.hash})`).join('; ') +
              ' (App.tsx: no catch-all route and no /live redirect)',
          );
          return `#/config → #/settings with STOP; ${Object.entries(seen).map(([r, s]) => `#/${r} → ${s.hash} with sidebar and STOP`).join('; ')}`;
        });

        // ── HIL-SAFE-14 / -15: jogs and Home with motion disabled ──
        await gotoControl(page);
        await page.getByText('Fault: NONE').waitFor({ timeout: DEVICE_WAIT_MS });
        await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
        await recordToasts(page);
        const offView = await controlView(page);
        const ctl = (name) => offView.controls?.find((c) => c.name === name) ?? null;
        const p0 = (await liveSample(page)).machinePosition;
        const tJogs = await pageNow(page);
        const clickErrors = [];
        for (const name of [JOG_UP, JOG_DOWN, JOG_UP]) {
          await page
            .getByRole('button', { name, exact: true })
            .click({ force: true, timeout: 5000 })
            .catch((e) => clickErrors.push(`${name}: ${e.message.split('\n')[0]}`));
          await waitPageTime(page, 300);
        }
        await waitPageTime(page, 1000);
        const jogEntries = (await H.appLogEntries(page)).filter((e) => e.t >= tJogs);
        const jogToasts = await toastsSince(page, tJogs);
        const pJogs = (await liveSample(page)).machinePosition;
        // The machine's own refusal, reachable only at protocol level now.
        const tRaw = await pageNow(page);
        const rawOk = await page.evaluate(async () => {
          const { deviceClient } = await import('/src/device/session.ts');
          return deviceClient.manualMove(5, 5).then((res) => res.outcome === 'accepted', (e) => `threw: ${e.message}`);
        });
        await waitPageTime(page, 500);
        const rawReplies = writeReplies(await H.appLogEntries(page), 'WRITE_MANUAL_MOVE', tRaw);
        const pRaw = (await liveSample(page)).machinePosition;
        const tHome = await pageNow(page);
        await page
          .getByRole('button', { name: 'Home', exact: true })
          .click({ force: true, timeout: 5000 })
          .catch((e) => clickErrors.push(`Home: ${e.message.split('\n')[0]}`));
        await waitPageTime(page, 2000);
        const homeEntries = (await H.appLogEntries(page)).filter((e) => e.t >= tHome);
        const homeToasts = await toastsSince(page, tHome);
        const pHome = (await liveSample(page)).machinePosition;
        // After Enable nothing may run: the carriage ends where it was. The bench's bare stepper
        // may snap to its drive's held phase as it is energised (up to two full steps,
        // ENERGIZE_MM) and is pulled back; that is `settled`, a commanded move is not.
        const held = await enableAndHold(page, 5000, k, H);
        const lockText = (names) =>
          names.map((n) => `${n}: ${ctl(n) ? `${ctl(n).disabled ? 'disabled' : 'ENABLED'}${ctl(n).title ? ` '${ctl(n).title}'` : ''}` : 'missing'}`).join(', ');
        console.log(
          `    [14/15] ${lockText(MOVE_CONTROLS)}; forced clicks ${clickErrors.length ? JSON.stringify(clickErrors) : 'ok'}; ` +
            `jog log ${JSON.stringify(jogEntries.filter((e) => e.cat !== 'periodic').slice(0, 8).map((e) => `${e.cat}/${e.tag} ${e.msg ?? ''}`))}; ` +
            `raw manual_move → ${JSON.stringify(rawOk)} ${JSON.stringify(rawReplies.map((e) => [e.tag, e.data?.reason]))}; ` +
            `pos ${f3(p0)} → ${f3(pJogs)} → ${f3(pRaw)} → ${f3(pHome)}; ${held.text}`,
        );
        await b.check('HIL-SAFE-14', async () => {
          const jogs = [JOG_UP, JOG_DOWN, 'Jog (mm)', 'Speed (mm/s)', '0.1 mm', '1 mm', '5 mm', '10 mm'];
          const unlocked = jogs.filter((n) => ctl(n)?.disabled !== true);
          assert(unlocked.length === 0, `with motion disabled these are not disabled: ${lockText(unlocked)}`);
          const titles = [JOG_UP, JOG_DOWN].filter((n) => ctl(n)?.title !== 'Enable motion first.');
          assert(titles.length === 0, `jog titles with motion disabled: ${lockText(titles)} (want 'Enable motion first.')`);
          const sent = txOf(jogEntries, 'WRITE_MANUAL_MOVE');
          const asked = tagged(jogEntries, 'store', 'jog');
          assert(sent.length === 0 && asked.length === 0, `3 forced clicks on the locked jogs sent ${sent.length} WRITE_MANUAL_MOVE (store jog ${asked.length})`);
          assert(jogToasts.length === 0, `the forced clicks raised toasts ${JSON.stringify(jogToasts.map((t) => [t.type, t.msg]))}`);
          assert(Math.abs(pJogs - p0) <= k.tol2, `the axis moved ${counts(pJogs - p0, k.countMm)} during the forced clicks`);
          const nack = rawReplies.find((e) => e.tag === 'nack');
          assert(
            rawOk === false && nack && nack.data?.reason === 'MOTION_DISABLED' && !rawReplies.some((e) => e.tag === 'ack'),
            `a protocol-level manual_move with motion off: returned ${JSON.stringify(rawOk)}, replies ${JSON.stringify(rawReplies.map((e) => [e.tag, e.data?.reason]))} (want NACK MOTION_DISABLED)`,
          );
          assert(Math.abs(pRaw - p0) <= k.tol2, `the axis moved ${counts(pRaw - p0, k.countMm)} after the refused manual_move`);
          assert(held.settled, `after Enable: ${held.text}`);
          return `with motion off: ${lockText([JOG_UP, JOG_DOWN, 'Jog (mm)', 'Speed (mm/s)'])}, presets disabled; 3 forced clicks sent no WRITE_MANUAL_MOVE, no toast, ` +
            `moved ${counts(pJogs - p0, k.countMm)}; a protocol manual_move NACKed (${nack.data?.reason}); ${held.text}`;
        });
        await b.check('HIL-SAFE-15', async () => {
          assert(ctl('Home')?.disabled === true && ctl('Home')?.title === 'Enable motion first.', `Home with motion disabled: ${lockText(['Home'])} (want disabled, 'Enable motion first.')`);
          const sent = txOf(homeEntries, 'WRITE_MANUAL_MOVE');
          const asked = tagged(homeEntries, 'store', 'home');
          assert(sent.length === 0 && asked.length === 0, `a forced click on the locked Home sent ${sent.length} WRITE_MANUAL_MOVE (store home ${asked.length})`);
          assert(homeToasts.length === 0, `the forced click raised toasts ${JSON.stringify(homeToasts.map((t) => [t.type, t.msg]))}`);
          assert(Math.abs(pHome - pRaw) <= k.tol2, `the axis moved ${counts(pHome - pRaw, k.countMm)} after the click on Home`);
          assert(held.settled, `after Enable Home fired or the axis moved: ${held.text}`);
          return `Home disabled ('Enable motion first.'); a forced click sent nothing, no toast, nothing moved; did not fire after Enable (${held.text.split(';')[0]})`;
        });

        // ── HIL-SAFE-16: double-click the motion toggle ──
        await b.check('HIL-SAFE-16', async () => {
          const out = [];
          for (const from of ['enabled', 'disabled']) {
            const bad = await badges(page);
            assert(bad.Motion === from, `expected motion ${from} before the double-click, badge says ${bad.Motion}`);
            const pBefore = (await liveSample(page)).machinePosition;
            const t0 = await pageNow(page);
            await motionButton(page).dblclick({ force: true });
            await waitPageTime(page, 2000);
            const at2 = { badge: (await badges(page)).Motion, label: (await motionButton(page).textContent()).trim() };
            await waitPageTime(page, 2000);
            const at4 = { badge: (await badges(page)).Motion, label: (await motionButton(page).textContent()).trim() };
            const pAfter = (await liveSample(page)).machinePosition;
            const writes = writeReplies(await H.appLogEntries(page), 'WRITE_MOTION_ENABLE', t0);
            const sent = (await H.appLogEntries(page)).filter((e) => e.cat === 'store' && e.tag === 'motion-enable' && e.t >= t0).map((e) => e.data?.enabled);
            const agree = (s) => (s.badge === 'enabled' && s.label === 'Disable motion') || (s.badge === 'disabled' && s.label === 'Enable motion');
            out.push(
              `from ${from}: sent ${JSON.stringify(sent)}, replies ${JSON.stringify(writes.map((e) => e.tag))}, 2 s: ${at2.badge}/'${at2.label}', 4 s: ${at4.badge}/'${at4.label}', moved ${counts(pAfter - pBefore, k.countMm)}`,
            );
            assert(sent.length === 2, `the double-click sent ${sent.length} motion requests (${JSON.stringify(sent)}), not 2`);
            assert(agree(at2), `2 s after a double-click from ${from}: badge 'Motion: ${at2.badge}' with label '${at2.label}'`);
            assert(at4.badge === at2.badge && at4.label === at2.label, `the state changed after 2 s: ${JSON.stringify(at2)} → ${JSON.stringify(at4)}`);
            // Two requests of the same kind (the label cannot change between two clicks
            // a few ms apart: the state is read once a second) end where they asked.
            if (sent[0] === sent[1]) {
              const want = sent[0] ? 'enabled' : 'disabled';
              assert(at4.badge === want, `two ${sent[0] ? 'enable' : 'disable'} requests left motion ${at4.badge}`);
            }
            assert(Math.abs(pAfter - pBefore) <= k.tol2, `the axis moved ${counts(pAfter - pBefore, k.countMm)} across the double-click from ${from}`);
          }
          return out.join(' | ');
        });

        // ── HIL-SAFE-09: STOP 2 s into a 20 mm jog at 2 mm/s ──
        const stopDuringJog = async (id, { start, stop, toast }) => {
          // The bench motor loses steps now and then: a jog it stalls is tried
          // again (3 jogs in all), then the check is BLOCKED on the bench.
          let tA;
          let r;
          const stalls = [];
          for (let attempt = 1; ; attempt += 1) {
            await enableMotion(page);
            await H.awaitRest(page);
            await setField(page, 'Jog (mm)', 20);
            await setField(page, 'Speed (mm/s)', 2);
            tA = await pageNow(page);
            r = await traceMove(page, { start: { text: start }, stop, stopAfterMs: 2000, watchMs: 2000 });
            const st = await stallsSince(H, page, tA);
            if (!st.length) break;
            const before = r.trace.filter((x) => x[0] <= st[0].t - r.t0 && Number.isFinite(x[1])).pop();
            stalls.push(`jog ${attempt}: SERVO_STALL ${ms(st[0].t - r.t0)} in, ${f3(before ? before[1] - r.p0 : NaN)} mm along (${await clearBenchStall(page)})`);
            if (attempt >= 3) {
              await b.check(id, async () => {
                throw new BenchFault(
                  `${BENCH_MOTOR}: ${stalls.join('; ')}. ${BENCH_MOTOR_FIX} — expected then: ${start} 20 mm at 2 mm/s, ` +
                    `${toast ? 'STOP' : "'Disable motion'"} 2 s in: 'Motion: disabled' within 1.5 s, the position still (±2 counts) within 300 ms ` +
                    'of the ack after about 4 mm, and no resumption after Enable',
                );
              });
              return;
            }
          }
          const a = analyseStop(r, await H.appLogEntries(page), { tolMm: k.tol2 });
          const toasts = await toastsSince(page, tA);
          const pre = await enableAndHold(page, 3000, k, H);
          const summary =
            `${stalls.length ? `(after ${stalls.length} jog(s) the bench motor stalled: ${stalls.join('; ')}) ` : ''}` +
            `travel ${f3(a.travel)} mm in ${ms(a.stopRel)}; ack ${ms(a.ackMs)} after the press; ` +
            `still (±2 counts) ${ms(a.stableAfterAckMs)} after the ack, ${f3(a.coastMm)} mm after the press, flat ${ms(a.flatForMs)}; ` +
            `badge disabled ${ms(a.badgeMs)} after the press; toasts ${JSON.stringify(toasts.map((t) => [t.type, t.msg]))}; ${pre.text}`;
          console.log(`    [${id.slice(-2)}] ${summary}${r.error ? ` (${r.error})` : ''}`);
          await b.check(id, async () => {
            assert(!r.error, r.error);
            assert(a.ack && !a.nack, `motion disable: ack ${Boolean(a.ack)}, nack ${Boolean(a.nack)}`);
            if (toast) {
              assert(
                toasts.some((t) => t.type === 'WARN' && t.msg === ESTOP_WARN) && !toasts.some((t) => t.type === 'ERROR'),
                `toasts after STOP: ${JSON.stringify(toasts.map((t) => [t.type, t.msg]))}`,
              );
            }
            assert(a.badgeMs !== null && a.badgeMs <= 1500, `'Motion: disabled' ${a.badgeMs === null ? 'never showed' : `took ${ms(a.badgeMs)}`}`);
            assert(Math.abs(a.travel) > 1 && Math.abs(a.travel) < 6, `travel ${f3(a.travel)} mm (want about 4, under 6, of 20)`);
            assert(a.stableAfterAckMs !== null && a.stableAfterAckMs <= 300, `the position settled ${ms(a.stableAfterAckMs)} after the ack (want ≤ 300 ms)`);
            assert(a.flatForMs >= 1500, `flat for only ${ms(a.flatForMs)} of the watch after the stop`);
            assert(pre.settled, `after Enable the jog resumed or the axis moved: ${pre.text}`);
            return summary;
          });
        };
        await stopDuringJog('HIL-SAFE-09', { start: JOG_UP, stop: { testId: 'estop' }, toast: true });

        // ── HIL-SAFE-10: the same with Control's 'Disable motion' ──
        // Up again: until the first Home the travel starts where the machine
        // powered up, so a 20 mm jog down from about +4 mm is refused before it
        // moves and leaves nothing to cut. The behaviour does not depend on the direction.
        await stopDuringJog('HIL-SAFE-10', { start: JOG_UP, stop: { text: 'Disable motion' }, toast: false });

        // ── HIL-SAFE-12: STOP during Home; Home again restarts ──
        await b.check('HIL-SAFE-12', async () => {
          // The bench motor loses steps now and then: a Home it stalls is tried
          // again (3 tries of both Homes in all), then the check is BLOCKED.
          let tA;
          let r1;
          let a1;
          let toasts;
          let target1;
          let pre;
          let r2;
          let a2;
          let target2;
          const stalls = [];
          for (let attempt = 1; ; attempt += 1) {
            await enableMotion(page);
            await H.awaitRest(page);
            tA = await pageNow(page);
            r1 = await traceMove(page, { start: { text: 'Home' }, stop: { testId: 'estop' }, stopAfterTravelMm: 0.2, timeoutMs: 3000, watchMs: 1500 });
            a1 = analyseStop(r1, await H.appLogEntries(page), { tolMm: k.tol2 });
            toasts = await toastsSince(page, tA);
            target1 = r1.trace.filter((x) => x[0] <= a1.stopRel && Number.isFinite(x[2])).pop()?.[2];
            pre = await enableAndHold(page, 3000, k, H);
            const tB = await pageNow(page);
            r2 = await traceMove(page, { start: { text: 'Home' }, stop: { testId: 'estop' }, stopAfterTravelMm: 2.0, timeoutMs: 3000, watchMs: 1000 });
            a2 = analyseStop(r2, await H.appLogEntries(page), { tolMm: k.tol2 });
            target2 = r2.trace.filter((x) => x[0] <= a2.stopRel && Number.isFinite(x[2])).pop()?.[2];
            const st = await stallsSince(H, page, tA);
            if (!st.length) break;
            const which = st[0].t >= tB ? 'the 2nd Home' : 'the 1st Home';
            stalls.push(`try ${attempt}: SERVO_STALL on ${which} (${await clearBenchStall(page)})`);
            if (attempt >= 3) {
              throw new BenchFault(
                `${BENCH_MOTOR}: ${stalls.join('; ')}. ${BENCH_MOTOR_FIX} — expected then: STOP 0.2 mm into Home stops the carriage ` +
                  'within ~200 ms of the ack, no reset to Jaw Offset, no resumption after Enable (3 s hold), and Home again runs the ' +
                  `full sequence from the start (target ${k.positionMax} mm below, at -${k.homingVelocity} mm/s)`,
              );
            }
          }
          // Speed once past the acceleration (Accel Max 200 mm/s^2 reaches 10 mm/s in
          // 0.25 mm), by least squares: samples reach the page in bursts, so two
          // points a few tens of ms apart do not make a speed.
          // One point per new sample (the trace polls the newest one every 10 ms).
          const steady = r2.trace.filter(
            (x, i, all) => Number.isFinite(x[1]) && x[0] <= a2.stopRel && r2.p0 - x[1] >= 0.4 && (i === 0 || all[i - 1][1] !== x[1]),
          );
          const fit = (pts) => {
            const n = pts.length;
            const mt = pts.reduce((acc, x) => acc + x[0], 0) / n;
            const mp = pts.reduce((acc, x) => acc + x[1], 0) / n;
            const sxy = pts.reduce((acc, x) => acc + (x[0] - mt) * (x[1] - mp), 0);
            const sxx = pts.reduce((acc, x) => acc + (x[0] - mt) ** 2, 0);
            return sxx > 0 ? (sxy / sxx) * 1000 : NaN;
          };
          const span = steady.length ? steady[steady.length - 1][0] - steady[0][0] : 0;
          const speed = steady.length >= 4 && span >= 80 ? fit(steady) : NaN;
          const summary =
            `${stalls.length ? `(after ${stalls.length} tries the bench motor stalled: ${stalls.join('; ')}) ` : ''}` +
            `1st Home from ${f3(r1.p0)} mm, target ${f3(target1)} mm, STOP at ${f3(a1.posAtStop)} mm (${ms(a1.stopRel)}), ack ${ms(a1.ackMs)}, ` +
            `still ${ms(a1.stableAfterAckMs)} after the ack at ${f3(a1.final)} mm (coast ${f3(a1.coastMm)} mm); toasts ${JSON.stringify(toasts.map((t) => [t.type, t.msg]))}; ${pre.text}; ` +
            `2nd Home from ${f3(r2.p0)} mm, target ${f3(target2)} mm (1st's was ${f3(target1)}), ${f3(speed)} mm/s (${steady.length} samples over ${ms(span)}), stopped at ${f3(a2.final)} mm`;
          console.log(`    [12] ${summary}${r1.error || r2.error ? ` (${r1.error ?? ''} ${r2.error ?? ''})` : ''}`);
          assert(!r1.error && !r2.error, `${r1.error ?? ''} ${r2.error ?? ''}`);
          assert(a1.ack && !a1.nack, 'the first STOP was not acknowledged');
          assert(a1.final < r1.p0 - 0.2, `Home did not move toward negative (from ${f3(r1.p0)} to ${f3(a1.final)} mm)`);
          assert(a1.stableAfterAckMs !== null && a1.stableAfterAckMs <= 250, `the carriage settled ${ms(a1.stableAfterAckMs)} after the ack (want about 200 ms)`);
          assert(Math.abs(a1.final - k.jawOffset) > 1 && r1.p0 - a1.final < 5, `the position after STOP is ${f3(a1.final)} mm (jaw offset ${k.jawOffset}): reset or ran on`);
          assert(toasts.some((t) => t.type === 'WARN' && t.msg === ESTOP_WARN), `toasts: ${JSON.stringify(toasts.map((t) => [t.type, t.msg]))}`);
          assert(pre.settled, `homing resumed or the axis moved after Enable: ${pre.text}`);
          assert(a2.final < r2.p0 - 1.9, `the second Home did not move toward negative (${f3(r2.p0)} → ${f3(a2.final)})`);
          assert(
            Number.isFinite(target2) && Math.abs(target2 - (r2.p0 - k.positionMax)) < 0.05,
            `the second Home's target ${f3(target2)} mm is not ${k.positionMax} mm below where it restarted (${f3(r2.p0)} mm)`,
          );
          assert(Number.isFinite(speed), `too few live samples to measure the second Home's speed (${steady.length} over ${ms(span)} past 0.4 mm)`);
          assert(Math.abs(speed + k.homingVelocity) < 0.2 * k.homingVelocity, `the second Home moved at ${f3(speed)} mm/s, not -${k.homingVelocity} mm/s`);
          assert(a2.ack, 'the second STOP was not acknowledged');
          return summary;
        });

        // ── HIL-SAFE-06 (the end): link loss and Disconnect ──
        await safeStop(page);
        await dropLink(page);
        await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
        await waitPageTime(page, 300);
        safe06.dropped = await page.getByTestId('estop').count();
        await H.clickReconnect(page);
        await awaitResponding(page);
        const back = await page.getByTestId('estop').isVisible();
        await page.goto(`${APP_URL}#/connect`);
        await press(page.getByRole('button', { name: 'Disconnect', exact: true }));
        await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
        await waitPageTime(page, 300);
        safe06.disconnected = await page.getByTestId('estop').count();
        await b.check('HIL-SAFE-06', async () => {
          const problems = [];
          const badRoutes = safe06.routes.filter((x) => !x.visible || !x.enabled || x.label !== ESTOP_LABEL || !x.hit);
          if (badRoutes.length) problems.push(`STOP missing/disabled/mislabelled/covered on ${JSON.stringify(badRoutes)}`);
          const unk = safe06.unknown.reduce(
            (acc, w) => ({ frames: acc.frames + w.estopUnknown.frames, missing: acc.missing + w.estopUnknown.missing, disabled: acc.disabled + w.estopUnknown.disabled }),
            { frames: 0, missing: 0, disabled: 0 },
          );
          if (!(unk.frames > 0 && unk.missing === 0 && unk.disabled === 0)) problems.push(`before the first state: ${JSON.stringify(unk)}`);
          const ban = safe06.unknown.reduce(
            (acc, w) => ({ checking: acc.checking + w.bannerFrames.checking, withEstop: acc.withEstop + w.bannerFrames.withEstop, connecting: acc.connecting + w.bannerFrames.connecting }),
            { checking: 0, withEstop: 0, connecting: 0 },
          );
          if (ban.withEstop !== ban.checking) problems.push(`STOP absent while the compat banner showed: ${JSON.stringify(ban)}`);
          if (safe06.dropped !== 0) problems.push(`STOP count ${safe06.dropped} after link loss`);
          if (!back) problems.push('STOP not back after reconnecting');
          if (safe06.disconnected !== 0) problems.push(`STOP count ${safe06.disconnected} after Disconnect`);
          const m = safe06.modal;
          if (!m?.hit || m.fired === 0) {
            problems.push(
              `BUG-29: expected STOP reachable while a dialog is open; with the Reboot needed modal open the point under STOP is ${m?.at ?? '?'} ` +
                `and a real click there fired ${m?.fired ?? 0} STOP${m?.closedByClick ? ' (it closed the modal instead)' : ''}`,
            );
          }
          const facts =
            `visible+enabled+clickable on ${safe06.routes.map((x) => x.r).join(', ')}; on all ${unk.frames} frames before the first state ` +
            `(${ban.checking ? `${ban.checking} connected with the 'checking' compat banner` : "the 'checking' compat banner never caught on screen while connected"}; ` +
            `absent, as drawn, for the ${ban.connecting} frames the banner showed while still connecting); count 0 after link loss and after Disconnect; ` +
            `#/live (no longer a page, HIL-SAFE-26) shows ${safe06.live} STOP`;
          if (problems.length) throw new Error(`${problems.join('; ')} [${facts}]`);
          return facts;
        });

        H.assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } catch (e) {
        err = e;
      } finally {
        await safeStop(page);
        await browser.close();
      }
      b.close(err);
    },
  };

  // ──────────────────────────── HIL-STOP-2 ────────────────────────────
  const STOP2_IDS = ['HIL-SAFE-05', 'HIL-SAFE-11'];

  /**
   * Press `stop` and watch: the ack in the log, the badge, and the position
   * flat for 3 s once it has settled.
   */
  const observeDisable = async (page, k, stop) => {
    const r = await traceMove(page, { stop, stopAfterMs: 0, watchMs: 3600 });
    const a = analyseStop(r, await H.appLogEntries(page), { tolMm: k.tol2 });
    const bad = [];
    if (r.error) bad.push(r.error);
    if (!a.ack || a.nack) bad.push(`ack ${Boolean(a.ack)} nack ${Boolean(a.nack)}`);
    if (a.badgeMs === null || a.badgeMs > 1500) bad.push(`'Motion: disabled' ${a.badgeMs === null ? 'never showed' : `after ${ms(a.badgeMs)}`}`);
    if (a.stableAfterAckMs === null || a.stableAfterAckMs > 300 || a.flatForMs < 3000) {
      bad.push(`position settled ${ms(a.stableAfterAckMs)} after the ack, flat ${ms(a.flatForMs)} (want ≤ 300 ms, ≥ 3000 ms)`);
    }
    return { a, bad, text: `ack ${ms(a.ackMs)}, badge ${ms(a.badgeMs)}, flat ${ms(a.flatForMs)} (±2 counts) from ${ms(a.stableAfterAckMs)} after the ack` };
  };

  /** Click STOP three times (`gapMs` apart; 0 = one triple-click) and collect what it said. */
  const tripleStop = async (page, gapMs) => {
    const t0 = await pageNow(page);
    if (gapMs === 0) {
      await page.getByTestId('estop').click({ clickCount: 3, force: true });
    } else {
      await traceMove(page, { stop: { testId: 'estop' }, stopAfterMs: 0, watchMs: 50, clicks: 3, clickGapMs: gapMs });
    }
    // The store's STOP waits up to 3 s for each ack (worker emergencyStop).
    await waitPageTime(page, 3500);
    const toasts = await toastsSince(page, t0);
    const entries = (await H.appLogEntries(page)).filter((e) => e.t >= t0);
    const results = entries.filter((e) => e.cat === 'store' && e.tag === 'estop-result').map((e) => e.data?.acknowledged);
    const replies = writeReplies(entries, 'WRITE_MOTION_ENABLE', t0).map((e) => e.tag);
    const failed = entries.filter((e) => e.cat === 'proto' && e.tag === 'tx-failed').map((e) => e.data?.reason);
    const motion = (await badges(page)).Motion;
    return { toasts, results, replies, failed, motion, gapMs };
  };
  const tripleText = (x) =>
    `${x.gapMs ? `3 clicks ${x.gapMs} ms apart` : 'one triple-click'}: toasts ${JSON.stringify(x.toasts.map((t) => t.type))}, acknowledged ${JSON.stringify(x.results)}, ` +
    `replies ${JSON.stringify(x.replies)}${x.failed.length ? `, tx-failed ${JSON.stringify(x.failed)}` : ''}, then Motion: ${x.motion}`;
  const tripleBad = (x, fault) => {
    const bad = [];
    const warns = x.toasts.filter((t) => t.type === 'WARN' && t.msg === ESTOP_WARN).length;
    const errs = x.toasts.filter((t) => t.type === 'ERROR');
    if (warns !== 3 || errs.length) {
      bad.push(
        `${x.gapMs ? `3 STOP clicks ${x.gapMs} ms apart` : 'a triple-click on STOP'}${fault ? ` with ${fault} shown` : ''} showed ${warns} WARN and ${errs.length} ERROR '${ESTOP_ERROR}' (want 3 WARN, 0 ERROR)`,
      );
    }
    if (x.motion !== 'disabled') bad.push(`motion ended ${x.motion}`);
    return bad;
  };

  /** Jog into a drive that ignores moves until SERVO_STALL latches. */
  const stall = async (page) => {
    await enableMotion(page);
    await setField(page, 'Jog (mm)', 3);
    await setField(page, 'Speed (mm/s)', 5);
    await press(page.getByRole('button', { name: JOG_UP, exact: true }));
    await page.getByText('Fault: SERVO_STALL').waitFor({ timeout: DEVICE_WAIT_MS });
  };

  /** Write profile fields; writeProfile reboots into them and reads them back. Then Control. */
  const applyProfile = async (page, profile) => {
    const back = await writeProfile(page, profile);
    await H.dismissRebootPrompt(page, { timeoutMs: 8000 }).catch(() => {});
    console.log(`    HIL-STOP-2: profile written and rebooted into (${back.__reboot?.used ?? '?'})`);
    return back;
  };

  const stop2 = {
    id: 'HIL-STOP-2',
    name: 'Disable is ACKed in every state (disabled, MANUAL, TEST, RESTRICTED, SERVO_STALL) and clears a stall; repeated STOP clicks, also under a fault',
    async run() {
      const k = benchConstants(H);
      const b = verdictBook(H, 'HIL-STOP-2', STOP2_IDS);
      if (k.cfg['Drive Enable Active Low'] !== true) {
        // Flipping the polarity on a profile that already drives High would make the drive MOVE.
        throw new Error(`HIL-STOP-2 expects the bench profile's drive enable active LOW, found ${JSON.stringify(k.cfg['Drive Enable Active Low'])}`);
      }
      let session = await newSilPage();
      const s05 = [];
      const s11 = [];
      let tricked = false;
      let err = null;
      let restoreErr = null;
      try {
        const page = session.page;
        await connectToSil(page);
        await chooseDataFolder(page);
        await awaitResponding(page);
        await gotoControl(page);
        await page.getByText('Fault: NONE').waitFor({ timeout: DEVICE_WAIT_MS });
        if ((await badges(page)).Motion !== 'disabled') {
          await press(page.getByRole('button', { name: 'Disable motion', exact: true }));
        }
        await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
        await recordToasts(page);

        // Already disabled: Control offers only Enable, so the disable is STOP's.
        {
          const o = await observeDisable(page, k, { testId: 'estop' });
          s05.push({ state: 'already disabled (STOP)', ...o });
        }

        // STOP pressed repeatedly with motion on: a real triple-click, then human-paced.
        for (const gap of [0, 120]) {
          await enableMotion(page);
          await H.awaitRest(page);
          const x = await tripleStop(page, gap);
          s11.push({ text: tripleText(x), bad: tripleBad(x, null) });
        }

        // MANUAL.
        await enableMotion(page);
        await H.awaitRest(page);
        {
          const bad = await badges(page);
          const o = await observeDisable(page, k, { text: 'Disable motion' });
          if (bad.Restriction !== 'NONE' || bad.Test !== 'idle' || bad.Fault !== 'NONE') o.bad.push(`not MANUAL before: ${JSON.stringify(bad)}`);
          s05.push({ state: 'MANUAL', ...o });
        }

        // TEST: a 10 mm, 2 mm/s run (5 s), disabled from Control while it runs.
        // A run the bench motor stalls before the state poll shows it running
        // is tried again (3 runs in all); then the TEST state is the bench's.
        await zeroAtOrigin(H, page);
        await H.seedProfiles(page, {
          sample: sampleProfile('Stop2-Sample'),
          motion: { name: 'Stop2-Long', moves: [lin(10, 2)] },
        });
        let testRunning = false;
        const testStalls = [];
        for (let attempt = 1; attempt <= 3 && !testRunning; attempt += 1) {
          await selectProfiles(page, 's-Stop2-Sample', 'm-Stop2-Long');
          const before = await runnerMessage(page);
          const tRun = await pageNow(page);
          await startRunNow(page);
          await awaitRunnerMessage(page, before, /Test \d+ started\./, DEVICE_WAIT_MS);
          const t0 = Date.now();
          while (Date.now() - t0 < DEVICE_WAIT_MS) {
            if ((await stallsSince(H, page, tRun)).length) break;
            if ((await badges(page)).Test === 'running') {
              testRunning = true;
              break;
            }
            await waitPageTime(page, 100);
          }
          if (!testRunning) {
            const st = await stallsSince(H, page, tRun);
            if (!st.length) throw new Error("the 10 mm test never showed 'Test: running'");
            testStalls.push(`run ${attempt}: SERVO_STALL before 'Test: running' (${await clearBenchStall(page)})`);
            await waitPageTime(page, 3500);
          }
        }
        if (!testRunning) {
          s05.push({ state: 'TEST', bench: true, bad: [], text: `${BENCH_MOTOR}: ${testStalls.join('; ')}` });
        } else {
          const bad = await badges(page);
          const o = await observeDisable(page, k, { text: 'Disable motion' });
          if (bad.Motion !== 'enabled' || bad.Restriction !== 'NONE' || bad.Fault !== 'NONE') o.bad.push(`not TEST before: ${JSON.stringify(bad)}`);
          try {
            await page.getByText('Test: idle').waitFor({ timeout: 3000 });
          } catch {
            o.bad.push('the test was still running after the disable');
          }
          s05.push({ state: 'TEST', ...o, text: `${testStalls.length ? `(after ${testStalls.length} run(s) the bench motor stalled) ` : ''}${o.text}` });
        }

        // RESTRICTED and SERVO_STALL need the profile trick (and a reboot).
        const force = (await liveSample(page)).machineForce;
        const maxF = tensionPastRest(force);
        tricked = true;
        await applyProfile(page, { ...k.cfg, 'Drive Enable Active Low': false, 'Tensile Force Max (N)': maxF });
        await gotoControl(page);
        await awaitBadges(page, (x) => x.Restriction === 'MACHINE_TENSION' && x.Fault === 'NONE', { what: `Restriction MACHINE_TENSION (force ${f3(force)} N, max ${maxF} N)` });

        // RESTRICTED.
        await enableMotion(page);
        {
          const bad = await badges(page);
          const o = await observeDisable(page, k, { text: 'Disable motion' });
          if (bad.Motion !== 'enabled' || bad.Restriction !== 'MACHINE_TENSION') o.bad.push(`not RESTRICTED before: ${JSON.stringify(bad)}`);
          s05.push({ state: `RESTRICTED (MACHINE_TENSION: ${f3(force)} N > ${maxF} N)`, ...o });
        }

        // SERVO_STALL: latched until a disable, and an enable does not clear it.
        await stall(page);
        {
          await waitPageTime(page, 2000);
          const latched = await badges(page);
          const offered = await page.getByRole('button', { name: 'Enable motion', exact: true }).count();
          const tE = await pageNow(page);
          const enableOk = await page.evaluate(async () => {
            const { useStore } = await import('/src/store/useStore.ts');
            return (await useStore.getState().setMotionEnabled(true)).outcome === 'accepted';
          });
          await waitPageTime(page, 1500);
          const afterEnable = await badges(page);
          const enableReplies = writeReplies(await H.appLogEntries(page), 'WRITE_MOTION_ENABLE', tE).map((e) => `${e.tag}${e.data?.reason ? ` ${e.data.reason}` : ''}`);
          const o = await observeDisable(page, k, { text: 'Clear stall (disable motion)' });
          if (latched.Fault !== 'SERVO_STALL' || latched.Motion !== 'disabled') o.bad.push(`2 s after the stall: ${JSON.stringify(latched)}`);
          if (offered) o.bad.push('a stalled machine was offered Enable motion');
          if (enableOk !== false || afterEnable.Fault !== 'SERVO_STALL') {
            o.bad.push(`an enable request while stalled: accepted ${enableOk}, replies ${JSON.stringify(enableReplies)}, then ${JSON.stringify(afterEnable)}`);
          }
          let cleared = null;
          try {
            cleared = await awaitBadges(page, (x) => x.Fault === 'NONE', { timeoutMs: 2500, what: 'Fault: NONE after the disable' });
          } catch (e) {
            o.bad.push(e.message);
          }
          s05.push({
            state: 'SERVO_STALL',
            ...o,
            text: `${o.text}; latched 2 s untouched, an enable NACKed (${JSON.stringify(enableReplies)}), cleared by the disable (${JSON.stringify(cleared)})`,
          });
        }

        // Repeated STOP with SERVO_STALL shown: human-paced, then a triple-click.
        for (const gap of [120, 0]) {
          await stall(page);
          const x = await tripleStop(page, gap);
          s11.push({ text: `SERVO_STALL shown, ${tripleText(x)}`, bad: tripleBad(x, 'SERVO_STALL') });
        }

        await b.check('HIL-SAFE-05', async () => {
          for (const s of s05) console.log(`    [05] ${s.state}: ${s.text}${s.bad.length ? ` ✗ ${s.bad.join('; ')}` : ''}`);
          const bad = s05.filter((s) => s.bad.length).map((s) => `${s.state}: ${s.bad.join('; ')}`);
          const covered = s05.filter((s) => !s.bench).map((s) => s.state.split(' ')[0]).join(', ');
          assert(bad.length === 0, bad.join(' | '));
          const benched = s05.filter((s) => s.bench);
          if (benched.length) {
            throw new BenchFault(
              `the TEST state was not reached: ${benched.map((s) => s.text).join('; ')}. ACKed, badge disabled and the axis flat in ` +
                `${covered}. ${BENCH_MOTOR_FIX} — expected then: Disable during a running test is ACKed, 'Motion: disabled' within ` +
                "1.5 s, 'Test: idle', and the position flat for 3 s",
            );
          }
          return `ACKed, badge disabled, axis flat in ${covered}; ${s05.find((s) => s.state === 'SERVO_STALL')?.text ?? ''}. ENA/PUL levels not probed (no Saleae): the encoder stood still`;
        });
        await b.check('HIL-SAFE-11', async () => {
          for (const s of s11) console.log(`    [11] ${s.text}${s.bad.length ? ` ✗ ${s.bad.join('; ')}` : ''}`);
          const bad = s11.filter((s) => s.bad.length).flatMap((s) => s.bad);
          assert(session.errors.length === 0, `page errors: ${session.errors.join('; ')}`);
          assert(
            bad.length === 0,
            `BUG-37: expected every STOP press to show WARN '${ESTOP_WARN}'; observed: ${bad.join(' | ')} (DeviceSession.worker.ts emergencyStop rejects the previous STOP's ack waiter) [${s11.map((s) => s.text).join(' | ')}]`,
          );
          return s11.map((s) => s.text).join(' | ');
        });
        H.assert(session.errors.length === 0, `page errors: ${session.errors.join('; ')}`);
      } catch (e) {
        err = e;
      } finally {
        await safeStop(session.page);
        if (tricked) {
          try {
            await applyProfile(session.page, k.cfg);
            console.log('    HIL-STOP-2: the bench profile is back (read back after a reboot)');
          } catch (e) {
            console.log(`    HIL-STOP-2: restoring the profile on this page failed (${e.message}); retrying on a fresh page`);
            await session.browser.close().catch(() => {});
            try {
              session = await newSilPage();
              await connectToSil(session.page);
              await applyProfile(session.page, k.cfg);
            } catch (e2) {
              restoreErr = new Error(`HIL-STOP-2 could not put the bench profile back: ${e2.message}`);
            }
          }
        }
        await session.browser.close().catch(() => {});
      }
      b.close(restoreErr ?? err);
    },
  };

  return [stop1, stop2];
}

