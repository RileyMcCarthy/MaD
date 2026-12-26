/* global document, performance, setTimeout, setInterval, clearInterval, console */
/**
 * HIL-JOG-EDGES: the Control screen's jog controls at their edges, on the
 * real machine (main: #344's Control screen, two ports, protocol 4). See
 * e2e/hil/behaviours.json for what each behaviour claims.
 *
 *   HIL-JOG-EDGES    (bench profile)    HIL-ZERO-03, HIL-JOG-05, HIL-LIMIT-07, HIL-LIMIT-21,
 *                                       HIL-DIAG-03, HIL-JOG-09, HIL-JOG-10, HIL-JOG-06,
 *                                       HIL-JOG-07, HIL-JOG-08, HIL-LIVE-09
 *   HIL-JOG-EDGES-2  (profile tricks)   HIL-LIMIT-09, HIL-LIMIT-05
 *
 * The bench (verify, don't assume): a bare stepper on a 2400 count/rev
 * encoder, 1 mm = 1 rev, free spinning, no endstops. The control port has no
 * reset line, so a connect finds the machine as the last scenario left it
 * (motion is turned off first here). The jog fields, presets and buttons are
 * disabled while motion is off (Control.tsx, machineStatus.ts), so every jog
 * runs with motion enabled.
 *
 * HIL-JOG-EDGES-2 changes the profile, which the firmware reads only at boot
 * (dev_cogManager_config.c MOTOR init, app_motion_init), so each change is
 * written and the machine rebooted onto it with 'Reboot now' (the boot
 * fingerprint proves the restart) and the profile read back
 * (motion-lib.mjs bootInto):
 *   - Velocity Max 5 mm/s: the clamp is then checked with jogs and a test at
 *     2x Velocity Max (10 mm/s), under the bench's 30 mm/s cap even if the
 *     clamp failed. Speed 1000 is sent only once a 2x jog was clamped.
 *   - Encoder 600 / Servo 1600 counts/mm (the bench's 8/3 pulse ratio kept,
 *     so 1 profile mm = 1/4 rev) with Velocity Max 5: an encoder scale under
 *     1000 counts/mm, the case LIMIT-09's hazard names.
 * The bench profile goes back in a finally, read back after a reboot.
 *
 * Moves stay well inside 60 mm of where each started: JOG-08's 80 clicks are
 * 0.5 mm each (40 mm if every one ran), with a guard that presses STOP past
 * 45 mm. Every path disables motion before it closes the page.
 */
import {
  APP_URL,
  DEVICE_WAIT_MS,
  newSilPage,
  connectToSil,
  enableMotion,
  chooseDataFolder,
  awaitResponding,
  waitPageTime,
} from '../fixtures.mjs';
import {
  JOG_UP,
  JOG_DOWN,
  WARN_INVALID,
  JOG_REFUSED,
  PRESETS,
  msg,
  f3,
  f4,
  scale,
  book,
  sampleKeeper,
  pageNow,
  latest,
  liveClock,
  samplesSince,
  badges,
  recordToasts,
  toastMark,
  toastsFrom,
  dismissToasts,
  clickButton,
  setField,
  presetState,
  awaitLive,
  awaitStill,
  awaitMotionBadge,
  pressStop,
  safeStop,
  jogMove,
  manualOps,
  g0Acked,
  refused,
  awaitOpsEnded,
  logSince,
  awaitErrorQuiet,
  cruise,
  moveSpan,
  peakSpeed,
  excursion,
} from './jog-edges-probe.mjs';
import { gotoControl, bootInto, restoreBench, motionOff, linear, withMachineState } from './motion-lib.mjs';

const ID1 = 'HIL-JOG-EDGES';
const IDS1 = [
  'HIL-ZERO-03',
  'HIL-JOG-05',
  'HIL-LIMIT-07',
  'HIL-LIMIT-21',
  'HIL-DIAG-03',
  'HIL-JOG-09',
  'HIL-JOG-10',
  'HIL-JOG-06',
  'HIL-JOG-07',
  'HIL-JOG-08',
  'HIL-LIVE-09',
];
const ID2 = 'HIL-JOG-EDGES-2';
const IDS2 = ['HIL-LIMIT-09', 'HIL-LIMIT-05'];

/** The Velocity Max HIL-JOG-EDGES-2 writes, mm/s: 2x it is still under the bench's 30. */
const VMAX_TRICK = 5;
/** An encoder scale under 1000 counts/mm, with the bench's pulses per count (6400/2400 = 1600/600). */
const COARSE = { 'Encoder (step/mm)': 600, 'Servo (step/mm)': 1600 };
const SAMPLE = { serial: 'JogEdge-Sample', maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 };

/** Out-of-range jogs: what each must say (src/domain/gcode.ts:54-58, 74-84; DeviceSession.worker.ts:704-725). */
const OUT_OF_RANGE = [
  { id: 'HIL-LIMIT-07', jog: '5000', speed: '5', button: JOG_UP, err: 'Move X=5000 mm is outside the encodable range [-200, 3994.303] mm; refusing to send.' },
  { id: 'HIL-LIMIT-07', jog: '1', speed: '5000', button: JOG_UP, err: 'Move F=5000 mm/s is outside the encodable range [0, 4194.303] mm/s; refusing to send.' },
  { id: 'HIL-LIMIT-07', jog: '250', speed: '5', button: JOG_DOWN, err: 'Move X=-250 mm is outside the encodable range [-200, 3994.303] mm; refusing to send.' },
  { id: 'HIL-LIMIT-21', jog: '201', speed: '5', button: JOG_DOWN, err: 'Move X=-201 mm is outside the encodable range [-200, 3994.303] mm; refusing to send.' },
];

/** Mean / spread of the machine and sample force over `ms` of live samples. */
function forceStats(page, ms) {
  return page.evaluate(async (dur) => {
    const out = { m: [], s: [] };
    let last = -1;
    const t0 = performance.now();
    while (performance.now() - t0 < dur) {
      const x = globalThis.__madLive?.latest();
      if (x && x.t !== last) {
        last = x.t;
        out.m.push(x.machineForce);
        out.s.push(x.sampleForce);
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    const mean = (a) => a.reduce((p, q) => p + q, 0) / a.length;
    return { n: out.m.length, machine: mean(out.m), sample: mean(out.s), sMin: Math.min(...out.s), sMax: Math.max(...out.s) };
  }, ms);
}

/**
 * Which of the jog controls are disabled, and the jog buttons' titles: the
 * presets, the Jog (mm) and Speed (mm/s) fields, both jog buttons and Home.
 */
function jogLocks(page) {
  return page.evaluate((names) => {
    const txt = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const panel = [...document.querySelectorAll('.panel')].find((p) => txt(p.querySelector('h2')) === 'Controls');
    const btn = (t) => [...(panel?.querySelectorAll('button') ?? [])].find((b) => txt(b) === t) ?? null;
    const field = (t) => [...(panel?.querySelectorAll('label.field') ?? [])].find((l) => txt(l).startsWith(t))?.querySelector('input') ?? null;
    const group = panel?.querySelector('[role="group"][aria-label="Jog increment"]');
    const presets = {};
    for (const n of names) {
      const b = [...(group?.querySelectorAll('button') ?? [])].find((x) => txt(x) === n);
      presets[n] = b ? b.disabled : null;
    }
    const ctl = (b) => (b ? { disabled: b.disabled, title: b.getAttribute('title') } : null);
    return {
      presets,
      jogField: field('Jog (mm)')?.disabled ?? null,
      speedField: field('Speed (mm/s)')?.disabled ?? null,
      up: ctl(btn('+ Jog up')),
      down: ctl(btn('− Jog down')),
      home: ctl(btn('Home')),
    };
  }, PRESETS);
}

/** Exactly `name` of the presets reads aria-pressed=true (null: none does). */
function onlyPressed(pressed, name) {
  return PRESETS.every((p) => pressed[p] === (p === name ? 'true' : 'false'));
}

export default function scenarios(H) {
  const { assert } = H;

  // ───────────────────────────── HIL-JOG-EDGES ─────────────────────────────
  const edges = {
    id: ID1,
    name: 'Jog edges: zeroing while disabled, refused and out-of-range jogs, toast throttle, direction, presets, double and rapid clicks, jog spam, the Setpoint tooltip',
    async run() {
      const k = scale(H.machine().config);
      const v = H.verdicts(ID1);
      const b = book(v, ID1, IDS1);
      const keep = sampleKeeper(ID1);
      const tol = (k.window + 1) * k.countMm + 1e-6;
      // A chain of relative jogs: each one is aimed from where the previous one
      // parked (app_motion.c:333-341), so their parking errors (each within the
      // In-Position Window) add up.
      const tolChain = (n) => (Math.max(1, n) * k.window + 1) * k.countMm + 1e-6;
      const { browser, page, errors } = await newSilPage();
      let err = null;
      try {
        await connectToSil(page);
        await gotoControl(page);
        await page.getByText('Fault: NONE').waitFor({ timeout: DEVICE_WAIT_MS });
        // A connect is not a boot: the machine is as the last scenario left it.
        if ((await badges(page)).Motion === 'enabled') await clickButton(page, 'Disable motion');
        await awaitMotionBadge(page, 'disabled');
        await recordToasts(page);
        // Control's own jog state as it mounts (JOG-10's default preset), with
        // motion off: the presets and fields are locked (Control.tsx:193-218).
        const atMount = { ...(await presetState(H, page)), locks: await jogLocks(page) };

        // ── HIL-ZERO-03: Zero length and Zero force with motion disabled ──
        await b.check('HIL-ZERO-03', async () => {
          await enableMotion(page);
          const j = await jogMove(H, page, k, { jogText: '3', speed: '10', button: JOG_UP, expectMm: 3 });
          await clickButton(page, 'Disable motion');
          await awaitMotionBadge(page, 'disabled');
          const s0 = await awaitStill(page, k, { stillMs: 500 });
          assert(
            Math.abs(s0.samplePosition) > 1,
            `Sample Position read ${f4(s0.samplePosition)} mm before Zero length (the 3 mm jog moved ${f4(j.moved)} mm): nothing to zero`,
          );
          const markL = await pageNow(page);
          await clickButton(page, 'Zero length');
          const zl = await awaitLive(page, 'near', { key: 'samplePosition', value: 0, tol: 2 * k.countMm + 1e-6, timeoutMs: 3000 });
          const afterL = await badges(page);
          const f0 = await forceStats(page, 800);
          const markF = await pageNow(page);
          await clickButton(page, 'Zero force');
          await waitPageTime(page, 400);
          const f1 = await forceStats(page, 800);
          const afterF = await badges(page);
          const acks = async (name, mark) =>
            (await logSince(H, page, 'proto', 'ack', mark)).filter((e) => String(e.msg ?? '').startsWith(name)).length;
          const ackL = await acks('WRITE_GAUGE_LENGTH', markL);
          const ackF = await acks('WRITE_GAUGE_FORCE', markF);
          const said =
            `Motion: disabled; Zero length: Sample Position ${f4(s0.samplePosition)} → ${f4(zl.s?.samplePosition)} mm in ${Math.round(zl.ms)} ms ` +
            `(Machine Position ${f4(s0.machinePosition)} → ${f4(zl.s?.machinePosition)}), ${ackL} ACK; badge after: Motion: ${afterL.Motion}; ` +
            `Zero force: Sample Force ${f3(f0.sample)} → ${f3(f1.sample)} N (spread ${f3(f1.sMin)}..${f3(f1.sMax)}), Machine Force ${f3(f0.machine)} → ${f3(f1.machine)} N, ${ackF} ACK; ` +
            `badge after: Motion: ${afterF.Motion}`;
          assert(zl.ok, `Zero length with motion disabled: Sample Position never came to 0 within 3 s — ${said}`);
          assert(Math.abs(zl.s.machinePosition - s0.machinePosition) <= 2 * k.countMm + 1e-6, `Zero length moved the machine — ${said}`);
          assert(afterL.Motion === 'disabled' && afterF.Motion === 'disabled', `motion did not stay disabled — ${said}`);
          assert(Math.abs(f1.sample) <= 0.03, `Zero force with motion disabled: Sample Force reads ${f3(f1.sample)} N, not 0 — ${said}`);
          assert(Math.abs(f1.machine - f0.machine) <= 0.03, `Zero force changed the Machine Force — ${said}`);
          return said;
        });

        // ── HIL-JOG-05: zero, empty and non-positive inputs refused in the app ──
        await b.check('HIL-JOG-05', async () => {
          await enableMotion(page);
          await awaitStill(page, k);
          const cases = [
            { name: 'Jog 0', jog: '0', speed: '5', show: ['0', '5'] },
            { name: 'Speed 0', jog: '1', speed: '0', show: ['1', '0'] },
            { name: 'Jog emptied', jog: '', speed: '5', show: ['0', '5'] },
            { name: 'Speed emptied', jog: '1', speed: '', show: ['1', '0'] },
            { name: 'Speed -3', jog: '1', speed: '-3', show: ['1', '-3'] },
          ];
          const lines = [];
          const bad = [];
          for (const c of cases) {
            const jogShown = await setField(H, page, 'Jog (mm)', c.jog);
            const speedShown = await setField(H, page, 'Speed (mm/s)', c.speed);
            const s0 = await latest(page);
            const tm = await toastMark(page);
            const mark = await pageNow(page);
            await clickButton(page, JOG_UP);
            await waitPageTime(page, 800);
            const toasts = await toastsFrom(page, tm);
            const ops = await manualOps(H, page, mark);
            const s1 = await latest(page);
            const warns = toasts.filter((t) => t.type === 'WARN' && t.msg === WARN_INVALID).length;
            const moved = s1.machinePosition - s0.machinePosition;
            lines.push(`${c.name} (fields '${jogShown}'/'${speedShown}'): ${warns} WARN, ${ops.length} manualMove, moved ${k.c1(moved)}`);
            if (jogShown !== c.show[0] || speedShown !== c.show[1]) {
              bad.push(`${c.name}: the fields read '${jogShown}'/'${speedShown}' after blur, not '${c.show[0]}'/'${c.show[1]}'`);
            }
            if (warns !== 1) bad.push(`${c.name}: ${warns} '${WARN_INVALID}' toasts (want 1); toasts ${JSON.stringify(toasts.map((t) => t.msg))}`);
            if (ops.length) bad.push(`${c.name}: ${ops.length} manualMove op(s) reached the worker`);
            if (Math.abs(moved) > 2 * k.countMm) bad.push(`${c.name}: the axis moved ${k.c1(moved)}`);
          }
          assert(bad.length === 0, `${bad.join('; ')} [${lines.join(' | ')}]`);
          return lines.join(' | ');
        });

        // ── HIL-LIMIT-07 / HIL-LIMIT-21: out-of-range jogs refused before anything is sent ──
        // One at a time, 5.3 s apart: device-error toasts are throttled to one per 5 s (DIAG-03).
        const oor = [];
        for (const c of OUT_OF_RANGE) {
          const row = { c, line: '', bad: [] };
          oor.push(row);
          try {
            await awaitErrorQuiet(H, page);
            await setField(H, page, 'Jog (mm)', c.jog);
            await setField(H, page, 'Speed (mm/s)', c.speed);
            const s0 = await awaitStill(page, k);
            const t0 = await liveClock(page);
            const tm = await toastMark(page);
            const mark = await pageNow(page);
            await clickButton(page, c.button);
            await waitPageTime(page, 1500);
            const rows = await samplesSince(page, t0);
            const toasts = await toastsFrom(page, tm);
            const ops = await manualOps(H, page, mark);
            const dev = toasts.filter((t) => t.msg.startsWith('Device error:'));
            const rej = toasts.filter((t) => t.msg === JOG_REFUSED).length;
            const spDev = Math.max(0, ...rows.map((r) => Math.abs(r[2] - s0.machineSetpoint)));
            const posDev = excursion(rows, s0.machinePosition);
            const op = ops[0];
            row.line =
              `${c.button} ${c.jog} mm at ${c.speed} mm/s: toasts ${JSON.stringify(toasts.map((t) => t.msg))}; ` +
              `${ops.length} manualMove, ${op ? `${op.tx} frame(s) sent, replies ${JSON.stringify(op.replies)}` : 'none'}; ` +
              `setpoint moved ${k.c1(spDev)}, position ${k.c1(posDev)}`;
            const want = `Device error: ${c.err}`;
            if (dev.length !== 1 || dev[0].msg !== want) row.bad.push(`want one '${want}'`);
            // The app withheld the move for a reason already on screen, so it
            // does not also say the machine rejected it (commandResult.ts).
            if (rej !== 0) row.bad.push(`${rej} '${JOG_REFUSED}' toasts (want none: the machine never saw the move)`);
            if (ops.length !== 1 || op.tx !== 1 || op.replies.join() !== 'ack') {
              row.bad.push('want one manualMove sending only the G91 (ACKed) and no G0 WRITE_MANUAL_MOVE after it');
            }
            if (spDev > k.countMm + 1e-6) row.bad.push(`Machine Setpoint moved ${f4(spDev)} mm`);
            if (posDev > 2 * k.countMm + 1e-6) row.bad.push(`the axis moved ${f4(posDev)} mm`);
          } catch (e) {
            row.bad.push(msg(e));
          }
          console.log(`    [oor] ${row.line || c.jog}${row.bad.length ? ` ✗ ${row.bad.join('; ')}` : ''}`);
        }
        for (const id of ['HIL-LIMIT-07', 'HIL-LIMIT-21']) {
          await b.check(id, async () => {
            const mine = oor.filter((r) => r.c.id === id);
            const bad = mine.filter((r) => r.bad.length).map((r) => `${r.line || `${r.c.button} ${r.c.jog}`}: ${r.bad.join('; ')}`);
            assert(bad.length === 0, bad.join(' | '));
            const note = mine.map((r) => r.line).join(' | ');
            return id === 'HIL-LIMIT-21'
              ? `${note}. Usability limit: the absolute X range [-200, 3994.303] mm is applied to a G91 delta, so no single jog down can exceed 200 mm`
              : note;
          });
        }

        // ── HIL-DIAG-03: device-error toasts are throttled ──
        await b.check('HIL-DIAG-03', async () => {
          await awaitErrorQuiet(H, page);
          await setField(H, page, 'Jog (mm)', '5000');
          await setField(H, page, 'Speed (mm/s)', '5');
          const tm = await toastMark(page);
          const mark = await pageNow(page);
          const at = await clickButton(page, JOG_UP, { times: 5, gapMs: 400 });
          await waitPageTime(page, 1000);
          const burst = (await toastsFrom(page, tm)).filter((t) => t.msg.startsWith('Device error:'));
          const burstErrs = await logSince(H, page, 'store', 'device-error', mark);
          // One more, 6 s after the first: the window has reopened.
          await waitPageTime(page, Math.max(0, at[0] + 6000 - (await pageNow(page))));
          const at6 = await clickButton(page, JOG_UP);
          await waitPageTime(page, 1000);
          const all = await toastsFrom(page, tm);
          const dev = all.filter((t) => t.msg.startsWith('Device error:'));
          const errs = await logSince(H, page, 'store', 'device-error', mark);
          const rej = all.filter((t) => t.msg === JOG_REFUSED).length;
          const gaps = dev.slice(1).map((t, i) => t.t - dev[i].t);
          const said =
            `5 out-of-range jogs in ${at[4] - at[0]} ms: ${burstErrs.length} device errors logged, ${burst.length} 'Device error' toast; ` +
            `a 6th ${at6[0] - at[0]} ms after the first: ${errs.length} errors, ${dev.length} toasts in all (${gaps.map((g) => `${g} ms apart`).join(', ') || 'one'}); ` +
            `'${JOG_REFUSED}' ${rej}×`;
          assert(burstErrs.length === 5, `harness: expected 5 device errors from the burst — ${said}`);
          assert(burst.length === 1, `${burst.length} 'Device error' toasts for 5 errors within 2 s (want exactly 1) — ${said}`);
          assert(gaps.every((g) => g >= 5000), `two 'Device error' toasts closer than 5 s — ${said}`);
          return said;
        });

        // ── HIL-JOG-09: the direction comes from the button ──
        await b.check('HIL-JOG-09', async () => {
          const shown = await setField(H, page, 'Jog (mm)', '-5');
          await setField(H, page, 'Speed (mm/s)', '10');
          assert(shown === '-5', `Jog (mm) shows '${shown}' after typing -5`);
          const up = await jogMove(H, page, k, { button: JOG_UP, expectMm: 5, timeoutMs: 8000 });
          const down = await jogMove(H, page, k, { button: JOG_DOWN, expectMm: -5, timeoutMs: 8000 });
          const said = `Jog '-5': '${JOG_UP}' moved ${f4(up.moved)} mm, '${JOG_DOWN}' moved ${f4(down.moved)} mm`;
          assert(Math.abs(up.moved - 5) <= tol && Math.abs(down.moved + 5) <= tol, said);
          return said;
        });

        // ── HIL-JOG-10: presets, number-field typing, a 0.1 mm jog ──
        await b.check('HIL-JOG-10', async () => {
          const bad = [];
          const notes = [];
          const lk = atMount.locks;
          notes.push(
            `at mount with motion off: Jog '${atMount.value}', pressed ${JSON.stringify(atMount.pressed)}, presets disabled ` +
              `${JSON.stringify(lk.presets)}, Jog field disabled ${lk.jogField}, Speed field disabled ${lk.speedField}, ` +
              `jog buttons ${JSON.stringify([lk.up, lk.down])}`,
          );
          if (atMount.value !== '1' || !onlyPressed(atMount.pressed, '1 mm')) bad.push(`at mount: Jog '${atMount.value}', pressed ${JSON.stringify(atMount.pressed)} (want '1', only 1 mm)`);
          if (!PRESETS.every((p) => lk.presets[p] === true)) bad.push(`with motion off a preset is not disabled: ${JSON.stringify(lk.presets)}`);
          if (lk.jogField !== true || lk.speedField !== true) bad.push(`with motion off the fields are not both disabled (Jog ${lk.jogField}, Speed ${lk.speedField})`);
          // Enabled again for the rest of the check (JOG-05 left motion on; make sure).
          await enableMotion(page);
          const on = await jogLocks(page);
          if (!PRESETS.every((p) => on.presets[p] === false) || on.jogField !== false || on.speedField !== false) {
            bad.push(`with motion on the presets/fields are still disabled: ${JSON.stringify(on)}`);
          }
          for (const p of PRESETS) {
            await clickButton(page, p);
            await waitPageTime(page, 100);
            const st = await presetState(H, page);
            const want = p.replace(' mm', '');
            if (st.value !== want || !onlyPressed(st.pressed, p)) bad.push(`after '${p}': Jog '${st.value}', pressed ${JSON.stringify(st.pressed)}`);
          }
          await setField(H, page, 'Jog (mm)', '2.5');
          const custom = await presetState(H, page);
          if (custom.value !== '2.5' || Object.values(custom.pressed).some((x) => x !== 'false')) bad.push(`custom 2.5: Jog '${custom.value}', pressed ${JSON.stringify(custom.pressed)}`);
          notes.push(`presets fill 0.1/1/5/10 with only theirs pressed; custom 2.5 presses none`);

          // Typing, keystroke by keystroke.
          const input = H.fieldInput(page, 'Jog (mm)').first();
          const typed = async (text, { clear = true } = {}) => {
            if (clear) await input.fill('');
            await input.focus();
            await page.keyboard.type(text, { delay: 25 });
            return input.inputValue();
          };
          const settle = async () => {
            await input.blur();
            await waitPageTime(page, 60);
            return input.inputValue();
          };
          const typing = {
            abc: await typed('abc'),
            '1a2': await typed('1a2'),
            '-': await typed('-'),
            '-.': await typed('.', { clear: false }),
          };
          typing['-. blur'] = await settle();
          typing['.'] = await typed('.');
          typing['. blur'] = await settle();
          await input.fill('');
          typing['empty blur'] = await settle();
          const wantTyping = { abc: '', '1a2': '12', '-': '-', '-.': '-.', '-. blur': '0', '.': '.', '. blur': '0', 'empty blur': '0' };
          for (const [key, want] of Object.entries(wantTyping)) {
            if (typing[key] !== want) bad.push(`typing ${JSON.stringify(key)} left '${typing[key]}' (want '${want}')`);
          }
          notes.push(`typed ${Object.entries(typing).map(([kk, vv]) => `${JSON.stringify(kk)}→'${vv}'`).join(', ')}`);

          // An integer field: Executions on Create (min 1).
          await page.goto(`${APP_URL}#/create`);
          const ex = H.fieldInput(page, 'Executions').first();
          await ex.waitFor({ timeout: DEVICE_WAIT_MS });
          await ex.fill('');
          await ex.focus();
          await page.keyboard.type('2.5', { delay: 25 });
          const exTyped = await ex.inputValue();
          await ex.blur();
          if (exTyped !== '25') bad.push(`Executions (integer) after typing 2.5 reads '${exTyped}' (want '25': '.' refused)`);
          notes.push(`Executions typed 2.5→'${exTyped}'`);

          // A 0.1 mm jog, from the preset.
          await gotoControl(page);
          await enableMotion(page);
          await clickButton(page, '0.1 mm');
          await setField(H, page, 'Speed (mm/s)', '5');
          const j = await jogMove(H, page, k, { button: JOG_UP, expectMm: 0.1, timeoutMs: 8000 });
          // The jog is aimed exactly 0.1 mm from the encoder (app_motion.c:333-341), and the servo parks
          // anywhere within its In-Position Window of the target (2 counts at 2400/mm for 1 um), so
          // a landing 2 counts off is in contract: the behaviour's '1 count' is tighter than the firmware.
          // The landing is judged against the aimed target, not as end - start: the start reading
          // dithers within the window too, so a start-to-end distance can be off by twice it.
          const aimCounts = (j.setpoint - j.p0 - 0.1) / k.countMm;
          const offCounts = (j.p1 - j.setpoint) / k.countMm;
          notes.push(
            `0.1 mm preset jog aimed ${aimCounts.toFixed(2)} counts off 0.1 mm, moved ${f4(j.moved)} mm, ended ${offCounts.toFixed(4)} counts from its target ` +
              `(window ${k.window})`,
          );
          if (Math.abs(aimCounts) > 0.01) bad.push(`the 0.1 mm jog was aimed ${aimCounts.toFixed(2)} counts off 0.1 mm from the encoder`);
          // Position and setpoint each arrive rounded to the nanometre (MaDProtocol.yaml scale 1e6),
          // so a park exactly on the window's edge can read up to 1 nm past it.
          if (Math.abs(offCounts) > k.window + 1e-6 / k.countMm) bad.push(`the 0.1 mm jog ended ${offCounts.toFixed(4)} counts from its target (want within the ${k.window}-count In-Position Window)`);
          assert(bad.length === 0, `${bad.join('; ')} [${notes.join('; ')}]`);
          return notes.join('; ');
        });

        // ── HIL-JOG-06: a double-click runs twice ──
        await b.check('HIL-JOG-06', async () => {
          await setField(H, page, 'Jog (mm)', '5');
          await setField(H, page, 'Speed (mm/s)', '10');
          const s0 = await awaitStill(page, k);
          await dismissToasts(page);
          await waitPageTime(page, 200);
          const t0 = await liveClock(page);
          const mark = await pageNow(page);
          await page.getByRole('button', { name: JOG_UP, exact: true }).dblclick({ timeout: 10_000 });
          let ops = [];
          for (let i = 0; i < 30; i += 1) {
            ops = await manualOps(H, page, mark);
            if (ops.length >= 2 && ops.every((o) => o.end)) break;
            await waitPageTime(page, 200);
          }
          // Staged behind the first (look-ahead), the second jog is aimed from the first one's
          // target; run separately, from where the first parked (within its window).
          const r = await awaitLive(page, 'arrived', {
            setpoint: s0.machinePosition + 5 * ops.length,
            tolSet: (k.window + 2) * k.countMm + 1e-6,
            tolPos: tol,
            tolStill: k.countMm + 1e-6,
            stillMs: 400,
            timeoutMs: 15_000,
          });
          const rows = await samplesSince(page, t0);
          keep('JOG-06 double-click', rows);
          const s1 = await latest(page);
          const moved = s1.machinePosition - s0.machinePosition;
          // When the second G0 was ACKed, on the live clock, against when the first jog's
          // trajectory reached its target (rows: [t, position, target, commanded, sample]).
          const clk = await page.evaluate(async () => ({
            now: Date.now(),
            live: (await import('/src/store/liveBuffer.ts')).liveClockSeconds(),
          }));
          const toLive = (ms) => (ms - clk.now) / 1000 + clk.live;
          const acks = (await H.appLogEntries(page)).filter(
            (e) => e.cat === 'proto' && e.tag === 'ack' && String(e.msg ?? '').startsWith('WRITE_MANUAL_MOVE') && e.data?.op === ops[1]?.op,
          );
          const tAck2 = acks.length ? toLive(Math.max(...acks.map((e) => e.t))) : NaN;
          const targets = [...new Set(rows.map((x) => Math.round(x[2] * 1e6)))].map((x) => x / 1e6);
          const t1 = targets.find((x) => Math.abs(x - (s0.machinePosition + 5)) <= (k.window + 2) * k.countMm);
          const t2 = targets.at(-1);
          const cross = rows.find((x) => t1 !== undefined && x[3] >= t1 - k.countMm);
          const staged = Number.isFinite(tAck2) && cross !== undefined && tAck2 < cross[0];
          // The trajectory's slowest 0.1 s between 2 and 8 mm of the 10: no stop at the junction.
          const mid = rows.filter((x) => x[3] - s0.machinePosition >= 2 && x[3] - s0.machinePosition <= 8);
          let slowest = Infinity;
          for (let i = 0; i < mid.length; i += 1) {
            const j = mid.findIndex((y) => y[0] >= mid[i][0] + 0.1);
            if (j > i) slowest = Math.min(slowest, (mid[j][3] - mid[i][3]) / (mid[j][0] - mid[i][0]));
          }
          const said =
            `double-click at 5 mm / 10 mm/s: ${ops.length} manualMove (${ops.map((o) => JSON.stringify(o.replies)).join(', ')}); ` +
            `targets ${targets.map((x) => f4(x)).join(' → ')} from ${f4(s0.machinePosition)}; the second G0 ACKed ` +
            `${Number.isFinite(tAck2) && cross ? `${Math.round((cross[0] - tAck2) * 1000)} ms before` : '(?)'} the first jog's trajectory reached its target ` +
            `(${staged ? 'staged behind it' : 'after it'}); second target ${t1 !== undefined ? k.c1(t2 - t1 - 5) : '?'} off first target + 5; ` +
            `slowest trajectory speed over 2..8 mm ${Number.isFinite(slowest) ? f3(slowest) : '?'} mm/s; ` +
            `moved ${f4(moved)} mm (${k.c1(moved - 10)} off), ${r.ok ? `parked ${k.c1(s1.machinePosition - s1.machineSetpoint)} from the second jog's target` : 'still not parked after 15 s'}`;
          assert(ops.length === 2 && ops.every(g0Acked), `want two jogs, each G91+G0 ACKed — ${said}`);
          assert(Math.abs(moved - 10) <= 0.1, `moved ${f4(moved)} mm (want 10 ± 0.1) — ${said}`);
          if (staged) {
            assert(t1 !== undefined && Math.abs(t2 - t1 - 5) <= k.countMm + 1e-6, `the staged second jog was not measured from the first one's target — ${said}`);
            // Through the junction at the jog speed (10 mm/s; the cap sqrt(2 Amax 5 mm) is far above it).
            assert(slowest >= 0.8 * 10, `the trajectory slowed at the junction instead of running straight on — ${said}`);
          }
          return said;
        });

        // ── HIL-JOG-07: five clicks in 160 ms ──
        await b.check('HIL-JOG-07', async () => {
          await setField(H, page, 'Jog (mm)', '1');
          await setField(H, page, 'Speed (mm/s)', '1');
          const s0 = await awaitStill(page, k);
          const t0 = await liveClock(page);
          const tm = await toastMark(page);
          const mark = await pageNow(page);
          const at = await clickButton(page, JOG_UP, { times: 5, gapMs: 40 });
          const ops = await awaitOpsEnded(H, page, mark, 5, 20_000);
          const s1 = await awaitStill(page, k, { stillMs: 1500, timeoutMs: 30_000 });
          keep('JOG-07 five clicks', await samplesSince(page, t0));
          const toasts = await toastsFrom(page, tm);
          const acked = ops.filter(g0Acked).length;
          const nRefused = ops.filter(refused).length;
          const rej = toasts.filter((t) => t.msg === JOG_REFUSED).length;
          const travel = s1.machinePosition - s0.machinePosition;
          const nacks = ops.reduce((n, o) => n + o.replies.filter((x) => x === 'nack').length, 0);
          const said =
            `5 clicks in ${at[4] - at[0]} ms (1 mm at 1 mm/s): ${ops.length} manualMove, ${acked} with G0 ACKed, ${nRefused} refused ` +
            `(${nacks} NACKs), '${JOG_REFUSED}' ${rej}×; travelled ${f4(travel)} mm (${acked} × 1 mm expected)`;
          assert(ops.length === 5, `harness: ${ops.length} jogs reached the worker for 5 clicks — ${said}`);
          assert(acked + nRefused === 5, `a jog neither ACKed nor refused — ${said}`);
          assert(rej === nRefused, `${nRefused} jog(s) refused but ${rej} '${JOG_REFUSED}' toast(s) — ${said}`);
          assert(Math.abs(travel - acked) <= tolChain(acked), `travel is not ${acked} ACKed jogs × 1 mm — ${said}`);
          return said;
        });

        // ── HIL-JOG-08: jog spam (80 clicks of 0.5 mm, up) ──
        // Up from Machine ~5 mm: until the first Home the travel is 0 (where the
        // machine powered up) to Position Max, so a burst down from near 0 meets
        // the travel floor and is refused there, which is not what this checks.
        await b.check('HIL-JOG-08', async () => {
          const start = await awaitStill(page, k);
          if (Math.abs(start.machinePosition - 5) > 1) {
            const d = 5 - start.machinePosition;
            await jogMove(H, page, k, { jogText: Math.abs(d).toFixed(3), speed: '20', button: d > 0 ? JOG_UP : JOG_DOWN, expectMm: d });
          }
          await setField(H, page, 'Jog (mm)', '0.5');
          await setField(H, page, 'Speed (mm/s)', '1');
          const s0 = await awaitStill(page, k);
          // Safety: 80 × 0.5 mm is 40 mm at most; STOP if the axis ever passes 45 mm.
          await page.evaluate(({ p0, limit }) => {
            globalThis.__jogEdgeGuardTripped = false;
            globalThis.__jogEdgeGuard = setInterval(() => {
              const s = globalThis.__madLive?.latest();
              if (s && Math.abs(s.machinePosition - p0) > limit) {
                document.querySelector('[data-testid="estop"]')?.click();
                globalThis.__jogEdgeGuardTripped = true;
                clearInterval(globalThis.__jogEdgeGuard);
              }
            }, 20);
          }, { p0: s0.machinePosition, limit: 45 });
          let tripped = false;
          let said = '';
          try {
            const t0 = await liveClock(page);
            const tm = await toastMark(page);
            const mark = await pageNow(page);
            const at = await clickButton(page, JOG_UP, { times: 80, gapMs: 10 });
            const ops = await awaitOpsEnded(H, page, mark, 80, 90_000);
            const opsDoneMs = Math.round(Math.max(...ops.map((o) => o.t)) - at[0]);
            const s1 = await awaitStill(page, k, { stillMs: 2000, timeoutMs: 75_000 });
            keep('JOG-08 spam', await samplesSince(page, t0));
            const toasts = await toastsFrom(page, tm);
            const acked = ops.filter(g0Acked).length;
            const nRefused = ops.filter(refused).length;
            const rej = toasts.filter((t) => t.msg === JOG_REFUSED).length;
            // The machine's own refusal of a queued move (a WARNING notification,
            // e.g. 'Move refused: <x> mm is outside the travel, ...'): it aborts
            // and clears the queue behind it (app_motion_abortAndClear), visibly.
            const travelRefusals = toasts.filter((t) => /^Move refused/.test(t.msg));
            const travel = s1.machinePosition - s0.machinePosition;
            const ran = travel / 0.5;
            tripped = await page.evaluate(() => globalThis.__jogEdgeGuardTripped === true);
            said =
              `80 clicks in ${at[79] - at[0]} ms (0.5 mm at 1 mm/s, up from ${f3(s0.machinePosition)} mm; the last jog started on the worker ${opsDoneMs} ms after the first click): ` +
              `${ops.length} manualMove, ${acked} with G0 ACKed, ${nRefused} refused, '${JOG_REFUSED}' ${rej}×` +
              `${travelRefusals.length ? `, the machine refused a queued move (${JSON.stringify(travelRefusals.map((t) => t.msg))})` : ''}; ` +
              `travelled ${f3(travel)} mm = ${ran.toFixed(2)} jogs of 0.5 mm${tripped ? '; the 45 mm guard pressed STOP' : ''} ` +
              `(a 100-entry motion queue holds 50 G91+G0 pairs; about ${Math.floor(opsDoneMs / 500) + 1} more ran while the burst was still arriving)`;
            assert(!tripped, `the 45 mm guard tripped — ${said}`);
            assert(ops.length === 80, `harness: ${ops.length} jogs reached the worker for 80 clicks — ${said}`);
            assert(rej === nRefused, `${nRefused} jog(s) refused but ${rej} '${JOG_REFUSED}' toast(s) — ${said}`);
            if (travelRefusals.length) {
              // A refusal on screen explains the jogs that did not run after it,
              // never extra travel.
              assert(travel <= acked * 0.5 + tolChain(acked), `travelled more than the ${acked} ACKed jogs — ${said}`);
              return said;
            }
            assert(
              Math.abs(travel - acked * 0.5) <= tolChain(acked),
              `BUG-26: ${acked} jogs were ACKed and none refused on screen, but only ${ran.toFixed(2)} ran: ${(acked - ran).toFixed(1)} ACKed jogs ` +
                `were dropped silently (app_testManagement.c:142 ignores app_motion_addMove's false once the MOTION_QUEUE_SIZE 100 queue, ` +
                `app_motion.c:38, is full; the jog had already been ACKed when it was staged, app_testManagement.c:464-476) — ${said}`,
            );
            return said;
          } finally {
            await page.evaluate(() => clearInterval(globalThis.__jogEdgeGuard)).catch(() => {});
            if (said) console.log(`    [08] ${said}`);
          }
        });

        // ── HIL-LIVE-09: the Machine Setpoint and Machine Target tooltips during a jog ──
        await b.check('HIL-LIVE-09', async () => {
          await enableMotion(page);
          await setField(H, page, 'Jog (mm)', '10');
          await setField(H, page, 'Speed (mm/s)', '5');
          const s0 = await awaitStill(page, k);
          // Down when there is room below (the travel starts at 0 until the
          // first Home), else up; never past Machine 60 mm.
          const dir = s0.machinePosition >= 12 ? -1 : 1;
          assert(dir < 0 || s0.machinePosition + 10 <= 60, `harness: no room for a 10 mm jog from ${f3(s0.machinePosition)} mm within 0..60 mm`);
          const end = s0.machinePosition + 10 * dir;
          await clickButton(page, dir < 0 ? JOG_DOWN : JOG_UP);
          // Mid-jog (2..8 mm along), every 150 ms: both readouts with their tooltips, the store's
          // mirror they render (refreshed every 250 ms, useStore.ts SAMPLE_MIRROR_INTERVAL_MS)
          // and the newest live sample.
          const snaps = await page.evaluate(
            async ({ p0, dir, from, to }) => {
              const { useStore } = await import('/src/store/useStore.ts');
              const txt = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
              const ro = (label) => {
                const el = [...document.querySelectorAll('.readout')].find((r) => txt(r.querySelector('.label')) === label);
                return { title: el?.getAttribute('title') ?? null, value: Number.parseFloat(txt(el?.querySelector('.value'))) };
              };
              const out = [];
              const t0 = performance.now();
              while (performance.now() - t0 < 6000) {
                const live = globalThis.__madLive?.latest() ?? null;
                const along = live ? dir * (live.machinePosition - p0) : 0;
                if (along > to) break;
                if (along >= from) {
                  const take = () => {
                    const m = useStore.getState().latestSample;
                    const l = globalThis.__madLive?.latest() ?? null;
                    return {
                      setpoint: ro('Machine Setpoint'),
                      target: ro('Machine Target'),
                      mirror: m ? { cmd: m['Machine Commanded (mm)'], end: m['Machine Setpoint (mm)'] } : null,
                      live: l ? { cmd: l.machineCommanded, end: l.machineSetpoint, pos: l.machinePosition } : null,
                    };
                  };
                  let x = take();
                  // The mirror may have just been refreshed with React's render still to come: look again.
                  if (x.mirror && Math.abs(x.setpoint.value - x.mirror.cmd) > 0.0015) {
                    await new Promise((r) => setTimeout(r, 40));
                    x = take();
                  }
                  out.push(x);
                }
                await new Promise((r) => setTimeout(r, 150));
              }
              return out;
            },
            { p0: s0.machinePosition, dir, from: 2, to: 8 },
          );
          const r = await awaitLive(page, 'arrived', {
            setpoint: end,
            tolSet: 2 * k.countMm + 1e-6,
            tolPos: tol,
            tolStill: k.countMm + 1e-6,
            stillMs: 300,
            timeoutMs: 8000,
          });
          assert(snaps.length >= 3, `harness: only ${snaps.length} snapshots between 2 and 8 mm of the 10 mm jog`);
          const WANT_SETPOINT = 'Where the motion trajectory says the gantry should be right now, acceleration included. Machine Position follows it.';
          const WANT_TARGET = 'Where the current move ends.';
          const bad = [];
          const first = snaps[0];
          if (first.setpoint.title !== WANT_SETPOINT) bad.push(`the Machine Setpoint tooltip reads "${first.setpoint.title}"`);
          if (first.target.title !== WANT_TARGET) bad.push(`the Machine Target tooltip reads "${first.target.title}"`);
          // The readouts render the mirror rounded to 3 decimals; the mirror is the live sample of up to 250 ms ago.
          const off = (a, b) => Math.abs(a - b) > 0.0015;
          const spShowsCmd = snaps.filter((x) => x.mirror && !off(x.setpoint.value, x.mirror.cmd)).length;
          const spAtEnd = snaps.filter((x) => !off(x.setpoint.value, end)).length;
          const tgAtEnd = snaps.filter((x) => !off(x.target.value, end)).length;
          const spValues = new Set(snaps.map((x) => x.setpoint.value)).size;
          const mirrorIsLive = snaps.filter((x) => x.mirror && x.live && Math.abs(x.mirror.cmd - x.live.cmd) <= 5 * 0.3).length;
          if (spShowsCmd !== snaps.length) bad.push(`the Machine Setpoint readout matched the commanded trajectory in ${spShowsCmd} of ${snaps.length} snapshots`);
          if (spAtEnd > 0) bad.push(`the Machine Setpoint readout showed the move's end mid-jog in ${spAtEnd} snapshot(s)`);
          if (spValues < 3) bad.push(`the Machine Setpoint readout took only ${spValues} value(s) mid-jog (it does not sweep)`);
          if (tgAtEnd !== snaps.length) bad.push(`the Machine Target readout showed the move's end in ${tgAtEnd} of ${snaps.length} snapshots`);
          if (mirrorIsLive !== snaps.length) bad.push(`the readouts' mirror lagged the live commanded value by more than 0.3 s of travel`);
          const ex = snaps[Math.floor(snaps.length / 2)];
          const said =
            `10 mm ${dir < 0 ? 'down' : 'up'} at 5 mm/s from ${f3(s0.machinePosition)}, ${snaps.length} snapshots between 2 and 8 mm along: ` +
            `Machine Setpoint tooltip "${first.setpoint.title}", Machine Target tooltip "${first.target.title}"; ` +
            `e.g. Setpoint ${f3(ex.setpoint.value)} (mirror commanded ${f3(ex.mirror?.cmd)}, live commanded ${f3(ex.live?.cmd)}, position ${f3(ex.live?.pos)}), ` +
            `Target ${f3(ex.target.value)} (end ${f3(end)}); Setpoint = commanded in ${spShowsCmd}/${snaps.length}, ${spValues} distinct values; ` +
            `Target = end in ${tgAtEnd}/${snaps.length}; parked ${r.ok ? 'at' : 'NOT at'} ${f3(end)}`;
          assert(bad.length === 0, `${bad.join('; ')} — ${said}`);
          return said;
        });

        H.assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } catch (e) {
        err = await withMachineState(page, e);
      } finally {
        await safeStop(page);
        await browser.close().catch(() => {});
        b.finish(err);
      }
      if (err) throw err;
      v.settle();
    },
  };

  // ──────────────────────────── HIL-JOG-EDGES-2 ────────────────────────────
  /**
   * A jog at Speed 0.0004 (F rounds to 0 on the wire, protoemb.ts:399), 3 s
   * watched; then a 1 mm jog to see that the next one works.
   */
  const zeroFeedThenNext = async (page, k, label) => {
    const out = { label, bad: [], line: '' };
    await setField(H, page, 'Jog (mm)', '0.1');
    await setField(H, page, 'Speed (mm/s)', '0.0004');
    const s0 = await awaitStill(page, k);
    const t0 = await liveClock(page);
    const tm = await toastMark(page);
    const mark = await pageNow(page);
    await clickButton(page, JOG_UP);
    await waitPageTime(page, 3000);
    const rows = await samplesSince(page, t0);
    const ops = await manualOps(H, page, mark);
    const toasts = await toastsFrom(page, tm);
    const exc = excursion(rows, s0.machinePosition);
    const spDev = Math.max(0, ...rows.map((r) => Math.abs(r[2] - s0.machineSetpoint)));
    const acked = ops.length === 1 && g0Acked(ops[0]);
    // The next jog: 1 mm at 5 mm/s.
    await setField(H, page, 'Jog (mm)', '1');
    await setField(H, page, 'Speed (mm/s)', '5');
    const n0 = await latest(page);
    const markN = await pageNow(page);
    await clickButton(page, JOG_UP);
    const next = await awaitLive(page, 'arrived', {
      setpoint: n0.machinePosition + 1,
      tolSet: 2 * k.countMm + 1e-6,
      tolPos: (k.window + 1) * k.countMm + 1e-6,
      tolStill: k.countMm + 1e-6,
      stillMs: 300,
      timeoutMs: 4000,
    });
    const n1 = await latest(page);
    const nextOps = await manualOps(H, page, markN);
    out.wedged = !next.ok;
    out.line =
      `${label}: Speed 0.0004 jog ${acked ? 'ACKed (G91+G0)' : `replies ${JSON.stringify(ops.map((o) => o.replies))}`}, ` +
      `3 s: position within ${k.c1(exc)}, setpoint moved ${k.c1(spDev)}, toasts ${JSON.stringify(toasts.map((t) => t.msg))}; ` +
      `the next 1 mm jog ${nextOps.length && nextOps.every(g0Acked) ? 'ACKed' : `replies ${JSON.stringify(nextOps.map((o) => o.replies))}`} and ` +
      `${next.ok ? `moved ${f4(n1.machinePosition - n0.machinePosition)} mm` : `did NOT run: ${f4(n1.machinePosition - n0.machinePosition)} mm in 4 s, setpoint ${f4(n0.machineSetpoint)} → ${f4(n1.machineSetpoint)}`}`;
    if (!acked) out.bad.push(`${label}: the 0.0004 jog was not ACKed`);
    if (exc > 2 * k.countMm + 1e-6) out.bad.push(`${label}: the 0.0004 jog moved the axis ${k.c1(exc)}`);
    if (!next.ok) {
      out.bad.push(
        `BUG-7: ${label}: after the Speed 0.0004 jog the next jog was ACKed but never ran — the motion queue wedged on the zero-feedrate G0 ` +
          '(app_motion.c:323-327 skips actuator_move for F=0, so the move waits on dev_servo_atTarget, app_motion.c:592, which stays false ' +
          'while the servo is still in the velocity mode it was left in while motion was off); nothing on screen says so',
      );
      // Clear it: a disable empties the queue (app_motion.c:201-205); the dropped jog must not replay.
      await pressStop(page);
      await enableMotion(page);
      const r0 = await latest(page);
      const tr = await liveClock(page);
      await waitPageTime(page, 1500);
      const ex2 = excursion(await samplesSince(page, tr), r0.machinePosition);
      out.line += `; STOP + Enable cleared it (moved ${k.c1(ex2)} in 1.5 s after the Enable)`;
      if (ex2 > 2 * k.countMm + 1e-6) out.bad.push(`${label}: the wedged jog replayed after STOP + Enable (${k.c1(ex2)})`);
    }
    return out;
  };

  /** A jog at `speedText` watched for `watchMs`, then STOP: how far and how fast it went. */
  const watchedJog = async (page, k, { jogText, speedText, watchMs, windowS }) => {
    await setField(H, page, 'Jog (mm)', jogText);
    await setField(H, page, 'Speed (mm/s)', speedText);
    const s0 = await awaitStill(page, k);
    const t0 = await liveClock(page);
    const mark = await pageNow(page);
    await clickButton(page, JOG_UP);
    await waitPageTime(page, watchMs);
    const rows = await samplesSince(page, t0);
    await pressStop(page);
    const ops = await manualOps(H, page, mark);
    return {
      rows,
      p0: s0.machinePosition,
      acked: ops.length === 1 && g0Acked(ops[0]),
      peak: peakSpeed(rows, windowS),
      moved: rows.length ? rows[rows.length - 1][1] - s0.machinePosition : NaN,
      exc: excursion(rows, s0.machinePosition),
      target: rows.length ? rows[rows.length - 1][2] - s0.machinePosition : NaN,
    };
  };

  const tricks = {
    id: ID2,
    name: 'Jog speed edges: a near-zero speed never runs at full speed (bench, and a <1000 counts/mm profile); a speed above Velocity Max is clamped (jogs and a test)',
    async run() {
      const base = H.machine().config;
      if (!base) throw new Error(`${ID2}: the suite has no machine profile (preflight did not run)`);
      const k0 = scale(base);
      const v = H.verdicts(ID2);
      const b = book(v, ID2, IDS2);
      const keep = sampleKeeper(ID2);
      const { browser, page, errors } = await newSilPage();
      const z = { lines: [], bad: [] };
      let tricked = false;
      let err = null;
      let restoreErr = null;
      try {
        await connectToSil(page);
        await chooseDataFolder(page);
        await awaitResponding(page);
        await gotoControl(page);
        await page.getByText('Fault: NONE').waitFor({ timeout: DEVICE_WAIT_MS });
        await recordToasts(page);

        // ── HIL-LIMIT-09 on the bench profile (2400 counts/mm) ──
        try {
          // A connect is not a boot: turn motion off first, so the jog below is the first after an Enable.
          if ((await badges(page)).Motion === 'enabled') await clickButton(page, 'Disable motion');
          await awaitMotionBadge(page, 'disabled');
          await enableMotion(page);
          // (a) The first move after Enable: the servo is in velocity mode.
          const a = await zeroFeedThenNext(page, k0, 'first jog after Enable');
          z.lines.push(a.line);
          z.bad.push(...a.bad);
          // (b) After a move: the servo is parked in position mode.
          await setField(H, page, 'Jog (mm)', '1');
          await setField(H, page, 'Speed (mm/s)', '5');
          await jogMove(H, page, k0, { button: JOG_UP, expectMm: 1, timeoutMs: 8000 });
          const bb = await zeroFeedThenNext(page, k0, 'after a 1 mm jog');
          z.lines.push(bb.line);
          z.bad.push(...bb.bad);
          // (c) Speed 0.0006: F = 1 um/s, 1 x 2400 / 1000 = 2 counts/s (app_motion.c:471).
          const c = await watchedJog(page, k0, { jogText: '0.1', speedText: '0.0006', watchMs: 4000, windowS: 1 });
          keep('LIMIT-09 crawl 0.0006 (bench)', c.rows);
          z.lines.push(
            `Speed 0.0006 (bench, ${k0.enc} counts/mm): ${c.acked ? 'ACKed' : 'NOT ACKed'}, crawled ${k0.c1(c.moved)} in 4 s toward a setpoint ${f4(c.target)} mm ahead, ` +
              `peak ${c.peak.toFixed(5)} mm/s over 1 s windows (Velocity Max ${k0.vmax}); STOP`,
          );
          if (!c.acked) z.bad.push('Speed 0.0006 (bench): not ACKed');
          if (!(c.peak < 0.01)) z.bad.push(`Speed 0.0006 (bench) peaked at ${c.peak.toFixed(4)} mm/s (want under 0.01)`);
        } catch (e) {
          z.bad.push(`bench part: ${msg(e)}`);
          await safeStop(page);
        }
        for (const l of z.lines) console.log(`    [09] ${l}`);

        // ── Trick A: Velocity Max 5 → HIL-LIMIT-05 ──
        tricked = true;
        const cfgA = { ...base, 'Velocity Max (mm/s)': VMAX_TRICK };
        await safeStop(page);
        await bootInto(page, cfgA);
        const kA = scale(cfgA);
        await b.check('HIL-LIMIT-05', async () => {
          await gotoControl(page);
          await page.getByText('Fault: NONE').waitFor({ timeout: DEVICE_WAIT_MS });
          await enableMotion(page);
          const lim = 1.05 * kA.vmax;
          const tolA = (kA.window + 1) * kA.countMm + 1e-6;
          const parts = [];
          const bad = [];
          const judge = (label, j, dMm) => {
            const c = cruise(j.rows, j.p0, j.p1);
            const span = moveSpan(j.rows, j.p0, j.p1, tolA);
            const parked = Math.abs(j.p1 - j.setpoint) / kA.countMm;
            const aimed = Math.abs(j.setpoint - (j.p0 + dMm)) / kA.countMm;
            const minS = Math.abs(dMm) / kA.vmax;
            parts.push(
              `${label}: cruise ${f3(c.mmS)} mm/s (fit of ${c.n} samples over ${c.spanS.toFixed(2)} s), took ${span === null ? '?' : span.toFixed(3)} s ` +
                `(≥ ${minS.toFixed(2)}), parked ${parked.toFixed(1)} counts from a target ${aimed.toFixed(1)} counts off ${f3(dMm)} mm`,
            );
            if (c.mmS > lim) bad.push(`${label} cruised at ${f3(c.mmS)} mm/s, above 1.05 × Velocity Max ${kA.vmax}`);
            if (span === null || span < minS) bad.push(`${label} took ${span === null ? '?' : span.toFixed(3)} s, under distance/Vmax ${minS.toFixed(2)} s`);
            if (parked > kA.window + 1 + 1e-6) bad.push(`${label} parked ${parked.toFixed(1)} counts from its target (window ${kA.window} + 1)`);
            if (aimed > 1 + 1e-6) bad.push(`${label} aimed ${aimed.toFixed(1)} counts off ${dMm} mm from where it started`);
            return c.mmS;
          };
          // The reboot made this the power-up point, so the travel starts here
          // (0) until the first Home, and a jog back to exactly 0 can land a
          // count below it and be refused. The +15/-15 pair runs from 5 mm up.
          const here = await latest(page);
          if (here.machinePosition < 5) {
            const d = 5 - here.machinePosition;
            await jogMove(H, page, kA, { jogText: d.toFixed(3), speed: String(kA.vmax), button: JOG_UP, expectMm: d, timeoutMs: 15_000 });
          }
          const up = await jogMove(H, page, kA, { jogText: '15', speed: String(2 * kA.vmax), button: JOG_UP, expectMm: 15, timeoutMs: 15_000 });
          keep('LIMIT-05 jog +15 at 2x Vmax', up.rows);
          const vUp = judge(`jog +15 mm at Speed ${2 * kA.vmax} (2× Vmax)`, up, 15);
          if (vUp <= lim) {
            const down = await jogMove(H, page, kA, { jogText: '15', speed: '1000', button: JOG_DOWN, expectMm: -15, timeoutMs: 15_000 });
            keep('LIMIT-05 jog -15 at 1000', down.rows);
            judge('jog −15 mm at Speed 1000', down, -15);
          } else {
            bad.push('Speed 1000 not tried: the 2× Vmax jog was not clamped');
          }
          // A test move at 2x Velocity Max: 15 mm up from where the carriage is (moves are absolute
          // in Sample coordinates, so Sample Position is zeroed here first).
          await clickButton(page, 'Zero length');
          await awaitLive(page, 'near', { key: 'samplePosition', value: 0, tol: 2 * kA.countMm + 1e-6, timeoutMs: 3000 });
          await H.seedProfiles(page, { sample: SAMPLE, motion: { name: 'JogEdge-2xVmax', moves: [linear(15, 2 * kA.vmax)] } });
          await H.selectSeeded(page);
          await H.runAndDownload(page);
          const s = await H.readDownloadedCsvSeries(page);
          assert(s && s.pos.length > 30, `the test's CSV has ${s?.pos.length ?? 0} rows`);
          const rows = s.time.map((t, i) => [t / 1e6, s.pos[i] / 1000]);
          const p0 = rows[0][1];
          const p1 = rows[rows.length - 1][1];
          const ct = cruise(rows, p0, p1);
          const spanT = moveSpan(rows, p0, p1, tolA);
          parts.push(
            `test G1 15 mm at F${2 * kA.vmax} (2× Vmax): CSV cruise ${f3(ct.mmS)} mm/s (fit of ${ct.n} rows over ${ct.spanS.toFixed(2)} s), ` +
              `moved ${f3(p1 - p0)} mm in ${spanT === null ? '?' : spanT.toFixed(3)} s (record ${rows.length} rows from ${f3(rows[0][0])} s, ` +
              `Sample ${f3(p0)} → ${f3(p1)} mm)`,
          );
          if (ct.mmS > lim || ct.mmS < 0.95 * kA.vmax) bad.push(`the 2× Vmax test cruised at ${f3(ct.mmS)} mm/s, not Velocity Max ${kA.vmax} ± 5 %`);
          if (Math.abs(p0) > 0.01) bad.push(`the record starts at Sample ${f3(p0)} mm, not at the zeroed 0: the start of the move is missing from it`);
          else if (Math.abs(p1 - p0 - 15) > 0.01) bad.push(`the test moved ${f3(p1 - p0)} mm, not 15`);
          const said = `Velocity Max ${kA.vmax} mm/s (profile trick): ${parts.join(' | ')}`;
          assert(bad.length === 0, `${bad.join('; ')} — ${said}`);
          return said;
        });

        // ── Trick B: a coarse encoder (600 counts/mm) → the rest of HIL-LIMIT-09 ──
        try {
          const cfgB = { ...cfgA, ...COARSE };
          await safeStop(page);
          await bootInto(page, cfgB);
          const kB = scale(cfgB);
          await gotoControl(page);
          await page.getByText('Fault: NONE').waitFor({ timeout: DEVICE_WAIT_MS });
          await enableMotion(page);
          const warm = await jogMove(H, page, kB, { jogText: '1', speed: '5', button: JOG_UP, expectMm: 1, timeoutMs: 8000 });
          // Judged over 1 s windows, as on the bench encoder: at 600 counts/mm one count in a
          // 0.25 s window is already 0.0067 mm/s, so the encoder's ±1-count flicker at rest
          // would cross the 0.01 mm/s line, which sits 500 times under Velocity Max.
          const h = await watchedJog(page, kB, { jogText: '5', speedText: '0.0006', watchMs: 3000, windowS: 1 });
          keep('LIMIT-09 0.0006 on 600 counts/mm', h.rows);
          const line =
            `Speed 0.0006 on a ${kB.enc} counts/mm profile (Velocity Max ${kB.vmax}; a 1 mm jog first moved ${f4(warm.moved)} mm): ` +
            `${h.acked ? 'ACKed' : 'NOT ACKed'}, moved ${f3(h.moved)} mm in 3 s, peak ${h.peak.toFixed(4)} mm/s over 1 s windows; STOP`;
          z.lines.push(line);
          console.log(`    [09] ${line}`);
          if (!(h.peak < 0.01)) {
            z.bad.push(
              `BUG-6: with ${kB.enc} encoder counts/mm, Speed 0.0006 mm/s (F = 1 um/s on the wire) ran at ${f3(h.peak)} mm/s (Velocity Max ${kB.vmax}): ` +
                `app_motion.c:471 truncates 1 um/s × ${kB.enc} / 1000 to 0 counts/s, and dev_servo.c:1410 runs 0 at full speed`,
            );
          }
        } catch (e) {
          z.bad.push(`the < 1000 counts/mm part could not run: ${msg(e)}`);
          await safeStop(page);
        }

        await b.check('HIL-LIMIT-09', async () => {
          assert(z.bad.length === 0, `${z.bad.join(' | ')} [${z.lines.join(' | ')}]`);
          return `${z.lines.join(' | ')}. The firmware's 'zero feedrate' warning goes to its debug serial, which this bench does not capture`;
        });

        H.assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } catch (e) {
        err = await withMachineState(page, e);
      } finally {
        await safeStop(page);
        await motionOff(page);
        if (tricked) restoreErr = await restoreBench(page, browser, base, ID2);
        await browser.close().catch(() => {});
        b.finish(err);
      }
      if (restoreErr) throw restoreErr;
      if (err) throw err;
      v.settle();
    },
  };

  return [edges, tricks];
}
