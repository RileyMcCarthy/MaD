/* global window, document, performance, setTimeout, navigator, location, URL, getComputedStyle, console, DOMException, FileSystemDirectoryHandle, KeyboardEvent, MouseEvent, Event */
/**
 * HIL-MAIN-CONTROL: main's Control page (#344) on the real machine, the
 * two-port bench (e2e/hil/behaviours.json, scenario NEW:HIL-MAIN-CONTROL,
 * HIL-CTRL-01..35).
 *
 *   -STATUS     the banner, the locks while motion is off, the readouts and
 *               the live chart, the old #/live address (CTRL-01 02 29 32)
 *   -FAULT      a fault shown and locking motion (CTRL-03): SERVO_STALL made
 *               by the drive-enable polarity (fault-inject.mjs), with the
 *               tension restriction held at the same time
 *   -RESTRICT   MACHINE_TENSION held by a Tensile Force Max under the size of
 *               the force at rest (restrict.mjs) with Restricted Velocity 2 (CTRL-04 14)
 *   -RUNS       a run from Control; its ending recorded on any page (05 06)
 *   -RUNS-2     a run shorter than the state poll; a reload mid-run (07 08)
 *   -LIMITS     the pre-run check and 'Run past the limits?' (10 11 13 35)
 *   -ANYWAY     what Run anyway runs (12)
 *   -REBOOT     Write, the Reboot needed prompt, Reboot now (15 16 18)
 *   -EDIT       editors: unsaved guard, saves, failed saves, old-format
 *               profiles, the waveform readout, a malformed import (19-22 28 33)
 *   -ABS        absolute moves and the sigmoid, authored in the editor (23 26)
 *   -WAVES      sine, negative sine and chirp, authored in the editor (24 25 27)
 *   -VIEW       the run viewer's zoom and the delete dialog (30 31)
 *   -BUSY       the reboot prompt during a test and STOP (17)
 *   -BUG2       a run accepted but never started; a download with no data (34 09)
 *
 * A profile trick is written and booted onto with the app's own Write +
 * 'Reboot now' (motion-lib.mjs bootInto) and the bench profile is put back
 * (with its reboot) in a finally on every path. Moves stay within about 35 mm
 * of where a scenario starts, at 30 mm/s or less; motion is turned off in a
 * finally. Test-only: lives in e2e/, never in src/.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { APP_URL, DEVICE_WAIT_MS, OPFS_DIR, newSilPage, connectToSil, press, enableMotion, waitPageTime, awaitResponding } from '../fixtures.mjs';
import { recordToasts, selectProfiles, startRunNow, awaitRunnerMessage, rowOf } from './safety-probe.mjs';
import { BenchFault } from './verdicts.mjs';
import { bootInto, restoreBench } from './motion-lib.mjs';
import { readProfile, tensionPastRest } from '../hil-profile.mjs';
import { WAVE_REFUSED, WAVE_REFUSED_TEXT } from './new-motion-lib.mjs';
import { breakWrites, restoreWrites } from './ui-workflows-lib.mjs';
import {
  ARTIFACTS, END_RE, COMPLETE, lin, dwell, sine, sampleProfile, seed, machineState, liveSample, until, downloadRun,
  idxAt, slope, slopeBetween, ledger, startLive, stopLive, liveSlope, f3, f2, msg,
} from './new-motion-lib.mjs';
import {
  STORE, safeOff, gotoControl, disableFromControl, controlSnap, MOVE_CONTROLS, bannerFor, badgeToneProblems, startUiRec, stopUiRec,
  appLogSince, RUN_TX, txMatching, holdStill, jogTo, goMachine, zeroLengthHere, motionOn, readWarnings, warningsTitle, runnerSays,
  limitDialog, runRecords, runRecord, runFileExists, startRunWatch, stopRunWatch, armNack, armAck, nackHit, disarmNack, clickAndWatchText,
  authorProfile, gcodeLines, rawLines, LOCAL_TIME, toastsSince, pageNow,
} from './new-control-lib.mjs';

const COUNT_MM = 1 / 2400;
const TITLED = ['Home', '− Jog down', '+ Jog up'];
const BUSY = 0x22;

// ── Sessions ──

/** Open a page (connected unless `connect:false`), toasts recorded, profiles seeded; `uplot` keeps every chart instance. */
async function open({ samples = [], motions = [], connect = true, uplot = false } = {}) {
  const { browser, page, errors } = await newSilPage({ uplot });
  if (connect) await connectToSil(page);
  else {
    await page.goto(`${APP_URL}#/about`);
    await page.locator('nav.nav').waitFor({ timeout: DEVICE_WAIT_MS });
  }
  await recordToasts(page);
  if (samples.length || motions.length) await seed(page, { samples, motions });
  return { browser, page, errors };
}

/** One scenario: a ledger of parts, a session, motion off and the page closed on every path. */
async function onBench(H, sid, required, body, opts = {}) {
  const L = ledger(H, sid, required);
  let s = null;
  let stopped = null;
  try {
    s = await open(opts);
    await body(s.page, L, s);
  } catch (err) {
    stopped = err;
  } finally {
    if (s) {
      await safeOff(s.page);
      await s.browser.close().catch(() => {});
    }
  }
  L.settle(stopped);
}

/** Boot onto the bench profile patched with `patch`, run `fn`, and put the bench profile back on every path. */
async function onPatched(H, s, patch, fn) {
  const base = H.machine().config;
  if (!base) throw new Error('HARNESS: the runner has not read the machine profile (hilPreflight)');
  let err = null;
  let out;
  try {
    await safeOff(s.page);
    await bootInto(s.page, { ...base, ...patch });
    out = await fn();
  } catch (e) {
    err = e;
  } finally {
    await safeOff(s.page);
    const back = await restoreBench(s.page, s.browser, base, 'HIL-MAIN-CONTROL');
    if (back && !err) err = back;
  }
  if (err) throw err;
  return out;
}

/** Boot onto `patch` over the bench profile without restoring (the caller's onPatched restores). */
async function bootPatch(H, page, patch) {
  await safeOff(page);
  await bootInto(page, { ...H.machine().config, ...patch });
}

const storeCall = (page, method, ...args) =>
  page.evaluate(async ({ store, method, args }) => (await import(store)).useStore.getState()[method](...args), { store: STORE, method, args });

/** The force at rest on the live stream over `ms` (N). */
async function restingForce(page, ms = 2500) {
  await gotoControl(page);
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
  if (xs.length < 50) throw new Error(`only ${xs.length} force samples at rest`);
  return { mean: xs.reduce((a, b) => a + b, 0) / xs.length, min: Math.min(...xs), max: Math.max(...xs), n: xs.length };
}

/** The run the store follows: { name, phase, status } (status = the runner's run-status text), or null. */
async function storeRun(page) {
  return page.evaluate(async (store) => {
    const run = (await import(store)).useStore.getState().run;
    const status = (document.querySelector('[data-testid="run-status"]')?.textContent ?? '').trim();
    return run ? { name: run.testName, phase: run.phase, status } : null;
  }, STORE);
}

/**
 * Press Run test (Run anyway if asked); the run's name and the runner's words
 * for it. The name comes from the store, never from the runner's text: Run
 * test first reserves a name the SD card does not hold, and until the store
 * follows the new run the runner still shows the previous run's 'Test <old>
 * finished.'. `said` is the new run's run-status once it has left 'starting'
 * (or, when no run was followed, the runner's reason).
 */
async function startRun(page) {
  const prev = (await storeRun(page))?.name ?? null;
  const { asked, at } = await startRunNow(page);
  const got = await until(
    page,
    'a new run followed, or the runner saying why not',
    async () => {
      const r = await storeRun(page);
      if (r && r.name !== prev) return { name: r.name };
      const label = ((await page.getByTestId('run-test').textContent()) ?? '').trim();
      if (label !== 'Run test') return null;
      const why = await page.evaluate(() => {
        const b = document.querySelector('[data-testid="run-test"]');
        return [...(b?.parentElement?.querySelectorAll('span.muted:not([data-testid="run-status"])') ?? [])]
          .map((x) => (x.textContent ?? '').trim()).filter(Boolean).join(' | ');
      });
      return why && (await pageNow(page)) - at > 1000 ? { name: null, why } : null;
    },
    60_000,
    50,
  );
  if (!got.name) return { asked, at, said: got.why, name: null };
  const r = await until(page, `run ${got.name} leaving 'starting'`, async () => {
    const x = await storeRun(page);
    return x && x.name === got.name && x.phase !== 'starting' && x.status ? x : null;
  }, 30_000, 20);
  return { asked, at, said: r.status, name: got.name };
}

/** The firmware's end-of-test toast after page time `t0`, or null after `ms`. */
async function awaitEnd(page, t0, ms = 60_000) {
  try {
    const e = await until(page, 'the end of the test', async () => (await toastsSince(page, t0)).find((x) => END_RE.test(x.msg)) ?? null, ms, 100);
    return e;
  } catch {
    return null;
  }
}

/** Run seeded sample `sample` with motion `motionId` to its end; { name, said, asked, end, at }. */
async function runToEnd(page, sample, motionId, { endMs = 60_000 } = {}) {
  await selectProfiles(page, `s-${sample}`, motionId);
  await waitPageTime(page, 400);
  const r = await startRun(page);
  if (!r.name) return { ...r, end: null };
  const end = await awaitEnd(page, r.at, endMs);
  return { ...r, end: end?.msg ?? null, endAt: end?.t ?? null };
}

/** The machine idle and the store's run tracking settled (an accepted run idle 3 s counts as finished). */
async function settleRun(page) {
  await until(page, 'the machine idle', async () => !(await machineState(page))?.testRunning, 30_000, 200).catch(() => null);
  await waitPageTime(page, 3500);
}

const near = (a, b, tol) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tol;
const must = (bad, cond, what) => {
  if (!cond) bad.push(what);
};
const verdict = (bad, note) => {
  if (bad.length) throw new Error(`${bad.join('; ')} [${note}]`);
  return note;
};

/**
 * Turning points of y over [a, b] with hysteresis `swing` (mm): [{ i, kind:'max'|'min', v }]. The last extreme (where
 * the motion comes to rest) is not a turning point and is not listed.
 */
function extrema(s, y, swing, a = 0, b = s.n - 1) {
  const out = [];
  let dir = 0;
  let iExt = a;
  for (let i = a + 1; i <= b; i += 1) {
    if (dir === 0) {
      if (y[i] - y[a] > swing) {
        dir = 1;
        iExt = i;
      } else if (y[a] - y[i] > swing) {
        dir = -1;
        iExt = i;
      }
    } else if (dir > 0) {
      if (y[i] > y[iExt]) iExt = i;
      else if (y[iExt] - y[i] > swing) {
        out.push({ i: iExt, kind: 'max', v: y[iExt] });
        dir = -1;
        iExt = i;
      }
    } else if (y[i] < y[iExt]) iExt = i;
    else if (y[i] - y[iExt] > swing) {
      out.push({ i: iExt, kind: 'min', v: y[iExt] });
      dir = 1;
      iExt = i;
    }
  }
  return out;
}

/** Speed (mm/s) of y over a sliding `win` s window, at every `stepS`: [{ t, v }]. */
function speeds(s, y, win = 0.05, stepS = 0.01, a = 0, b = s.n - 1) {
  const out = [];
  for (let t = s.t[a] + win; t <= s.t[b] - win; t += stepS) {
    const i = idxAt(s.t, t - win / 2);
    const j = idxAt(s.t, t + win / 2);
    if (j - i >= 5) out.push({ t, v: slope(s.t, y, i, j) });
  }
  return out;
}

/** Where y first leaves its value at index a by more than tol, and the last time it is not within tol of its final value. */
function motionSpan(s, y, tol = 0.003) {
  const i0 = (() => {
    for (let i = 0; i < s.n; i += 1) if (Math.abs(y[i] - y[0]) > tol) return i;
    return -1;
  })();
  let i1 = -1;
  for (let i = s.n - 1; i >= 0; i -= 1) {
    if (Math.abs(y[i] - y[s.n - 1]) > tol) {
      i1 = i + 1;
      break;
    }
  }
  return { i0, i1 };
}

// ── Old-format files ──

const OLD_REL = {
  name: 'CC-OLD', description: '',
  sets: [{ name: 'S', executions: 1, moves: [{ moveType: 'linear', absoluteOrRelative: 'relative', moveParameters: { position: 0, distance: 10, velocity: 5, time: 0 } }] }],
};
const OLD_TRI = {
  name: 'CC-TRI', description: '',
  sets: [{ name: 'S', executions: 1, moves: [{ moveType: 'math', moveParameters: { position: 0, velocity: 0, time: 0, waveform: 'triangle', amplitude: 1, frequency: 0.5 } }] }],
};
const REL_WHY =
  'set 1, move 1 uses "absoluteOrRelative", from the old motion-profile format. Moves are now absolute positions and waveforms run from rest; rebuild this profile.';
const TRI_WHY = 'set 1, move 1 is a "triangle" waveform, which is no longer supported (sine, sigmoid and chirp are); rebuild this profile.';

function fileFor(name, obj) {
  const dir = join(ARTIFACTS, 'main-control');
  mkdirSync(dir, { recursive: true });
  const p = join(dir, name);
  writeFileSync(p, typeof obj === 'string' ? obj : JSON.stringify(obj));
  return p;
}

// ── Profiles ──

const S_OK = sampleProfile('CC-S', { maxForce: 4, maxVelocity: 100, maxDisplacement: 200 });
const S_L5 = sampleProfile('CC-L5', { maxForce: 5, maxVelocity: 100, maxDisplacement: 200 });
const S_V1 = sampleProfile('CC-V1', { maxForce: 5, maxVelocity: 1, maxDisplacement: 200 });
const S_D8 = sampleProfile('CC-D8', { maxForce: 5, maxVelocity: 100, maxDisplacement: 8 });
const S_D10 = sampleProfile('CC-D10', { maxForce: 5, maxVelocity: 100, maxDisplacement: 10 });
const S_F500 = sampleProfile('CC-F500', { maxForce: 500, maxVelocity: 100, maxDisplacement: 200 });
const mid = (m) => `m-${m.name}`;

// ════════════════════════════════════════════════════════════════════════
// STATUS: CTRL-01 02 29 32
// ════════════════════════════════════════════════════════════════════════

const T10 = { name: 'CC-T10', moves: [lin(10, 2), lin(0, 5)] };

async function statusScenario(H) {
  await onBench(
    H,
    'HIL-MAIN-CONTROL-STATUS',
    {
      'HIL-CTRL-01': ['banner per state', 'banner matches the badges', 'badge tones'],
      'HIL-CTRL-02': ['locked while off', 'Zero length while off', 'forced clicks send nothing', 'unlock on Enable'],
      'HIL-CTRL-29': ['six readouts and titles', 'Target and Setpoint during a jog', 'chart series', 'Expected path', 'Expected blank on STOP', 'hover tooltip'],
      'HIL-CTRL-32': ['#/live'],
    },
    async (page, L) => {
      // ── CTRL-01: from a reconnect (state unknown) through off, ready, a test, and off again ──
      await disableFromControl(page);
      const snap0 = await controlSnap(page);
      await startUiRec(page, 's1');
      await H.reopenSession(page);
      await gotoControl(page);
      await waitPageTime(page, 1500);
      await enableMotion(page);
      await waitPageTime(page, 1500);
      await zeroLengthHere(page);
      const run = await runToEnd(page, 'CC-S', mid(T10), { endMs: 30_000 });
      await gotoControl(page);
      await waitPageTime(page, 1500);
      await disableFromControl(page);
      await waitPageTime(page, 1500);
      const rows = await stopUiRec(page, 's1');
      const ctrl = rows.filter((r) => r.route === '#/control' && r.banner);
      await L.part('HIL-CTRL-01', 'banner per state', () => {
        const bad = [];
        const tones = [];
        for (const r of ctrl) if (tones[tones.length - 1] !== r.banner.tone) tones.push(r.banner.tone);
        const want = {
          unknown: ['Waiting for the machine', 'Controls unlock once the machine reports its state.'],
          off: ['Motion is off', 'Press Enable motion to jog or home the gantry.'],
          ready: ['Ready', 'Motion is on. Jog, home, or start a test.'],
          test: ['Test running', 'Manual controls are locked during a test. Use STOP (top bar) to halt.'],
        };
        for (const [tone, [title, detail]] of Object.entries(want)) {
          const r = ctrl.find((x) => x.banner.tone === tone);
          if (!r) {
            bad.push(`never showed data-tone '${tone}'`);
            continue;
          }
          must(bad, r.banner.title === title && r.banner.detail === detail, `${tone}: '${r.banner.title}' / '${r.banner.detail}'`);
        }
        must(bad, snap0.banner?.role === 'status', `role '${snap0.banner?.role}'`);
        must(bad, run.name !== null && run.end === COMPLETE, `the test ${run.name} ended '${run.end}' (${run.said})`);
        return verdict(bad, `tones on Control in order: ${tones.join(' > ')}; role=status; test ${run.name} '${run.end}'`);
      });
      await L.part('HIL-CTRL-01', 'banner matches the badges', () => {
        // A mismatch between the banner and the badges (or the store) may last only while React re-renders: at most 1.5 s.
        const bad = [];
        let since = null;
        let worst = 0;
        let what = '';
        for (const r of ctrl) {
          const want = bannerFor(r.badges);
          const st = r.state;
          const storeOk =
            st === null
              ? r.badges.Motion === undefined || r.badges.Motion?.v === '—'
              : r.badges.Motion?.v === (st.m ? 'enabled' : 'disabled') && r.badges.Test?.v === (st.t ? 'running' : 'idle');
          const ok = want.tone === r.banner.tone && want.title === r.banner.title && (want.tone === 'fault' || want.detail === r.banner.detail) && storeOk;
          if (!ok && since === null) {
            since = r.t;
            what = `banner ${JSON.stringify(r.banner)} vs badges ${JSON.stringify(Object.fromEntries(Object.entries(r.badges).map(([k, v]) => [k, v.v])))} store ${JSON.stringify(st)}`;
          }
          if (ok && since !== null) {
            worst = Math.max(worst, r.t - since);
            since = null;
          }
        }
        if (since !== null) worst = Math.max(worst, ctrl[ctrl.length - 1].t - since);
        must(bad, worst <= 1500, `the banner disagreed with the badges/store for ${Math.round(worst)} ms (${what})`);
        return verdict(bad, `${ctrl.length} changes on Control; longest disagreement ${Math.round(worst)} ms`);
      });
      await L.part('HIL-CTRL-01', 'badge tones', () => {
        const bad = new Set();
        for (const r of ctrl) for (const p of badgeToneProblems(r.badges)) bad.add(p);
        const seenTest = ctrl.some((r) => r.badges.Test?.v === 'running');
        if (!seenTest) bad.add("'Test: running' never shown");
        return verdict([...bad], `Motion tone-ok/tone-warn, Test tone-info while running, Fault tone-ok, Restriction tone-ok over ${ctrl.length} changes`);
      });

      // ── CTRL-02: locked while off ──
      await gotoControl(page);
      const off = await controlSnap(page);
      await L.part('HIL-CTRL-02', 'locked while off', () => {
        const bad = [];
        must(bad, off.badges.Motion?.v === 'disabled' && off.badges.Fault?.v === 'NONE' && off.badges.Test?.v === 'idle', `badges ${JSON.stringify(off.badges)}`);
        for (const c of MOVE_CONTROLS) must(bad, off.controls[c]?.disabled === true, `${c} ${off.controls[c] ? 'enabled' : 'missing'}`);
        for (const c of TITLED) must(bad, off.controls[c]?.title === 'Enable motion first.', `${c} title '${off.controls[c]?.title}'`);
        for (const c of ['Zero force', 'Zero length']) must(bad, off.controls[c]?.disabled === false, `${c} disabled`);
        return verdict(bad, `Home, jogs, presets and fields disabled, titles 'Enable motion first.', Zero force/length enabled`);
      });
      await L.part('HIL-CTRL-02', 'Zero length while off', async () => {
        await press(page.getByRole('button', { name: 'Zero length' }));
        const sp = await until(page, 'Sample Position 0', async () => {
          const s = await liveSample(page);
          return s && Math.abs(s.samplePosition) <= COUNT_MM ? s : null;
        }, 5000, 50).catch(() => null);
        const b = (await controlSnap(page)).badges.Motion?.v;
        const bad = [];
        must(bad, sp !== null, `Sample Position never reached 0 within 1 count (${f3((await liveSample(page))?.samplePosition)})`);
        must(bad, b === 'disabled', `Motion badge '${b}'`);
        return verdict(bad, `Sample Position ${f3(sp?.samplePosition)} mm with 'Motion: disabled'`);
      });
      await L.part('HIL-CTRL-02', 'forced clicks send nothing', async () => {
        const t0 = await pageNow(page);
        const still = holdStill(page, 3000);
        await page.getByRole('button', { name: '+ Jog up' }).click({ force: true });
        await page.getByRole('button', { name: 'Home', exact: true }).click({ force: true });
        const range = await still;
        const tx = txMatching(await appLogSince(page, t0), /^WRITE_MANUAL_MOVE/);
        const toasts = (await toastsSince(page, t0)).filter((x) => /rejected/i.test(x.msg));
        const bad = [];
        must(bad, tx.length === 0, `${tx.length} WRITE_MANUAL_MOVE sent`);
        must(bad, toasts.length === 0, `toasts ${JSON.stringify(toasts.map((x) => x.msg))}`);
        must(bad, range.max - range.min <= 2 * COUNT_MM + 1e-9, `the encoder moved ${f3(range.max - range.min)} mm`);
        return verdict(bad, `no WRITE_MANUAL_MOVE, no toast, encoder within ${Math.round((range.max - range.min) / COUNT_MM)} counts over 3 s (${range.n} samples)`);
      });
      await L.part('HIL-CTRL-02', 'unlock on Enable', async () => {
        const t0 = await pageNow(page);
        await press(page.getByRole('button', { name: 'Enable motion', exact: true }));
        const unlocked = await until(page, 'every control unlocked', async () => {
          const s = await controlSnap(page);
          return MOVE_CONTROLS.every((c) => s.controls[c]?.disabled === false) ? s : null;
        }, 5000, 25).catch(() => null);
        const dt = (await pageNow(page)) - t0;
        const bad = [];
        must(bad, unlocked !== null, 'the controls never all unlocked within 5 s');
        must(bad, unlocked === null || dt <= 1500, `unlocked ${Math.round(dt)} ms after Enable`);
        must(bad, unlocked?.controls.Home?.title === 'Homes the axis (G28)', `Home title '${unlocked?.controls.Home?.title}'`);
        return verdict(bad, `unlocked ${Math.round(dt)} ms after Enable motion; Home '${unlocked?.controls.Home?.title}'`);
      });

      // ── CTRL-29: readouts, Setpoint vs Target, the live chart ──
      await gotoControl(page);
      const ro = await page.evaluate(() =>
        [...document.querySelectorAll('.readout')].map((r) => ({ label: r.querySelector('.label')?.textContent ?? '', title: r.getAttribute('title') })),
      );
      await L.part('HIL-CTRL-29', 'six readouts and titles', () => {
        const bad = [];
        const want = ['Machine Force', 'Machine Position', 'Machine Setpoint', 'Machine Target', 'Sample Force', 'Sample Position'];
        must(bad, JSON.stringify(ro.map((r) => r.label)) === JSON.stringify(want), `readouts ${JSON.stringify(ro.map((r) => r.label))}`);
        const t = (l) => ro.find((r) => r.label === l)?.title;
        must(bad, t('Machine Setpoint') === 'Where the motion trajectory says the gantry should be right now, acceleration included. Machine Position follows it.', `Setpoint title '${t('Machine Setpoint')}'`);
        must(bad, t('Machine Target') === 'Where the current move ends.', `Target title '${t('Machine Target')}'`);
        return verdict(bad, 'six readouts in order; Setpoint and Target titles as specified');
      });
      const traceJog = (ms) =>
        page.evaluate(async (ms) => {
          const lb = await import('/src/store/liveBuffer.ts');
          const val = (l) => {
            const el = [...document.querySelectorAll('.readout')].find((r) => r.querySelector('.label')?.textContent === l);
            return el ? parseFloat(el.querySelector('.value')?.textContent ?? '') : NaN;
          };
          const out = [];
          const t0 = performance.now();
          while (performance.now() - t0 < ms) {
            const ser = lb.getLiveSeries();
            const n = ser.machineExpected.length;
            out.push({ t: performance.now() - t0, pos: val('Machine Position'), setp: val('Machine Setpoint'), tgt: val('Machine Target'), exp: n ? ser.machineExpected[n - 1] : NaN });
            await new Promise((r) => setTimeout(r, 50));
          }
          return out;
        }, ms);
      const p0 = (await liveSample(page))?.machinePosition;
      const tr = traceJog(7500);
      await waitPageTime(page, 300);
      await storeCall(page, 'manualMove', 10, 2);
      const trace = (await tr).map((r) => ({ ...r, exp: r.exp ?? NaN }));
      await L.part('HIL-CTRL-29', 'Target and Setpoint during a jog', () => {
        const bad = [];
        const iJump = trace.findIndex((r) => near(r.tgt, p0 + 10, 0.01));
        must(bad, iJump >= 0, `Machine Target never read start+10 (${f3(p0 + 10)}); last ${f3(trace[trace.length - 1].tgt)}`);
        if (iJump >= 0) {
          const after = trace.slice(iJump);
          must(bad, after.every((r) => near(r.tgt, p0 + 10, 0.01)), 'Machine Target left start+10 during the jog');
          const sweep = new Set(after.filter((r) => r.setp > p0 + 0.5 && r.setp < p0 + 9.5).map((r) => r.setp.toFixed(3)));
          // The readouts render at the store's throttled rate (a few Hz), so a 5 s jog shows a dozen or more values.
          must(bad, sweep.size >= 10, `Machine Setpoint showed ${sweep.size} values between start and target (want a sweep)`);
          const back = after.some((r, i) => i > 0 && r.setp < after[i - 1].setp - 0.002);
          must(bad, !back, 'Machine Setpoint went backwards');
          const firstSet = after.find((r) => r.setp > p0 + 0.5);
          must(bad, firstSet && firstSet.t - trace[iJump].t > 200, 'Machine Setpoint jumped with the Target');
        }
        return verdict(bad, `Target ${f3(p0 + 10)} from ${iJump >= 0 ? Math.round(trace[iJump].t) : '-'} ms; Setpoint swept`);
      });
      await L.part('HIL-CTRL-29', 'Expected path', () => {
        // A straight line from the start to the target over 5 s (10 mm at 2 mm/s): fit its slope and straightness over
        // the middle of the jog (the Target readout that times the start is throttled, so the start is not exact).
        const bad = [];
        const iJump = trace.findIndex((r) => near(r.tgt, p0 + 10, 0.01));
        if (iJump < 0) throw new Error('no jog seen');
        const tj = trace[iJump].t;
        const midRows = trace.filter((r) => r.t > tj + 1000 && r.t < tj + 4000 && Number.isFinite(r.exp));
        const t = midRows.map((r) => r.t / 1000);
        const y = midRows.map((r) => r.exp);
        const k = slope(t, y, 0, t.length - 1);
        const b0 = y.reduce((a2, v2) => a2 + v2, 0) / y.length - (k * t.reduce((a2, v2) => a2 + v2, 0)) / t.length;
        const resid = Math.max(...y.map((v2, i) => Math.abs(v2 - (k * t[i] + b0))));
        const endRow = trace.reduce((bst, r) => (Math.abs(r.t - tj - 6000) < Math.abs(bst.t - tj - 6000) ? r : bst), trace[0]);
        must(bad, midRows.length >= 20, `${midRows.length} Expected values mid-jog`);
        must(bad, near(k, 2, 0.1), `Expected rises at ${f2(k)} mm/s (want 10 mm over 5 s = 2)`);
        must(bad, resid < 0.05, `Expected strays ${f3(resid)} mm from a straight line`);
        must(bad, near(endRow.exp, p0 + 10, 0.02), `Expected ${f3(endRow.exp)} at the end (want ${f3(p0 + 10)})`);
        return verdict(bad, `Expected a straight line at ${f2(k)} mm/s (worst ${f3(resid)} mm off it), ${f3(endRow.exp)} at the end`);
      });
      await L.part('HIL-CTRL-29', 'chart series', async () => {
        // Control also holds the stress-strain chart: read the combined chart's own legend.
        const labels = await page.evaluate(() => {
          const roots = [...document.querySelectorAll('.uplot')];
          const lab = (r) => [...r.querySelectorAll('.u-legend .u-label')].map((e) => (e.textContent ?? '').trim());
          return lab(roots.find((r) => lab(r).includes('Setpoint')) ?? roots[0]);
        });
        const series = labels.filter((l) => !/^(t|Time.*)$/.test(l));
        const bad = [];
        must(bad, JSON.stringify(series) === JSON.stringify(['Position', 'Setpoint', 'Expected', 'Force']), `legend ${JSON.stringify(labels)}`);
        return verdict(bad, `machine-mode legend ${JSON.stringify(series)} (the dash of Expected is not readable from the DOM)`);
      });
      await L.part('HIL-CTRL-29', 'hover tooltip', async () => {
        const chart = page.locator('.uplot', { has: page.locator('.u-legend .u-label', { hasText: 'Setpoint' }) }).first();
        await chart.locator('.u-over').scrollIntoViewIfNeeded();
        await page.getByTestId('chart-pause').scrollIntoViewIfNeeded();
        await chart.locator('.u-over').evaluate((el) => el.scrollIntoView({ block: 'center' }));
        const box = await chart.locator('.u-over').boundingBox();
        if (!box) throw new Error('no live chart');
        let x = box.x + box.width * 0.7;
        let y = box.y + box.height / 2;
        // How often the tooltip and the cursor line are up over 1 s, sampled every 10 ms in the page.
        const sample = () =>
          page.evaluate(async ([px, py]) => {
            const root = [...document.querySelectorAll('.uplot')].find((r) => [...r.querySelectorAll('.u-legend .u-label')].some((e) => e.textContent === 'Setpoint'));
            const under = document.elementFromPoint(px, py);
            let tipOn = 0;
            let lineOn = 0;
            let n = 0;
            let rows = [];
            const t0 = performance.now();
            while (performance.now() - t0 < 1000) {
              const t = root?.querySelector('.u-tooltip');
              const line = root?.querySelector('.u-cursor-x');
              n += 1;
              if (t && t.style.display !== 'none') {
                tipOn += 1;
                rows = [...t.querySelectorAll('.u-tooltip-label')].map((e) => e.textContent);
              }
              if (line && !line.classList.contains('u-off') && getComputedStyle(line).display !== 'none') lineOn += 1;
              await new Promise((r) => setTimeout(r, 10));
            }
            return { tip: tipOn / n, line: lineOn / n, rows, under: under?.className ?? under?.tagName };
          }, [x, y]);
        await page.mouse.move(x - 40, y);
        await page.mouse.move(x, y, { steps: 6 });
        const still = await sample();
        const moving = sample();
        for (let k = 0; k < 20; k += 1) await page.mouse.move(x + (k % 2 ? 6 : -6), y);
        const mv = await moving;
        await press(page.getByTestId('chart-pause'));
        await chart.locator('.u-over').evaluate((el) => el.scrollIntoView({ block: 'center' }));
        const box2 = await chart.locator('.u-over').boundingBox();
        x = box2.x + box2.width * 0.7;
        y = box2.y + box2.height / 2;
        await page.mouse.move(x - 30, y);
        await page.mouse.move(x, y, { steps: 6 });
        const paused = await sample();
        await press(page.getByTestId('chart-pause'));
        await page.mouse.move(2, 2);
        const want = ['Position', 'Setpoint', 'Expected', 'Force'];
        const pct = (v) => `${Math.round(v * 100)}%`;
        const note = `mouse still over the live chart: tooltip up ${pct(still.tip)} / line ${pct(still.line)} of 1 s; mouse moving: ${pct(mv.tip)} / ${pct(mv.line)}; Paused: ${pct(paused.tip)} / ${pct(paused.line)} (rows ${JSON.stringify(paused.rows)}; under the pointer '${still.under}')`;
        const bad = [];
        must(bad, paused.tip > 0.9 && want.every((l) => paused.rows.includes(l)), 'no tooltip even with the chart paused');
        must(bad, still.tip > 0.9 && still.line > 0.9, 'the tooltip and line do not stay up while the mouse rests on the live chart');
        return verdict(bad, note);
      });
      await L.part('HIL-CTRL-29', 'Expected blank on STOP', async () => {
        await enableMotion(page);
        await storeCall(page, 'manualMove', -10, 2);
        await waitPageTime(page, 1500);
        const before = await page.evaluate(async () => {
          const s = (await import('/src/store/liveBuffer.ts')).getLiveSeries();
          return s.machineExpected[s.machineExpected.length - 1];
        });
        await press(page.getByTestId('estop'));
        await waitPageTime(page, 800);
        const after = await page.evaluate(async () => {
          const s = (await import('/src/store/liveBuffer.ts')).getLiveSeries();
          const n = s.machineExpected.length;
          return [s.machineExpected[n - 1], s.machineExpected[n - 2]];
        });
        const bad = [];
        must(bad, Number.isFinite(before), `Expected was ${before} during the jog`);
        must(bad, after.every((x) => x === null || Number.isNaN(x)), `Expected after STOP ${JSON.stringify(after)}`);
        return verdict(bad, `Expected ${f3(before)} during the jog, blank (NaN) 0.8 s after STOP (Home not tried: it runs 100 mm on this bench)`);
      });

      // ── CTRL-32 ──
      await gotoControl(page);
      await enableMotion(page);
      await storeCall(page, 'manualMove', 6, 2);
      await waitPageTime(page, 500);
      await page.goto(`${APP_URL}#/live`);
      await waitPageTime(page, 1500);
      const live = await page.evaluate(async (store) => {
        const s = (await import(store)).useStore.getState();
        const vis = (sel) => {
          const e = document.querySelector(sel);
          if (!e) return false;
          const r = e.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };
        return { hash: location.hash, estop: vis('[data-testid="estop"]'), nav: vis('nav.nav'), text: (document.body.innerText ?? '').slice(0, 80), conn: s.connection, moving: s.machineState?.motionEnabled };
      }, STORE);
      await storeCall(page, 'emergencyStop').catch(() => {});
      await page.goto(`${APP_URL}#/control`);
      await L.part('HIL-CTRL-32', '#/live', () => {
        const ok = live.estop && live.nav && /^#\/(control|live)$/.test(live.hash);
        if (!ok) {
          throw new Error(
            `BUG-30: expected #/live to redirect to #/control with the sidebar and STOP shown; observed hash '${live.hash}', STOP ${live.estop ? 'shown' : 'not shown'}, ` +
              `sidebar ${live.nav ? 'shown' : 'not shown'}, page text '${live.text}', while the app stayed '${live.conn}' with a 6 mm jog running`,
          );
        }
        return `hash ${live.hash}, STOP and sidebar shown`;
      });
    },
    { samples: [S_OK], motions: [T10] },
  );
}

// ════════════════════════════════════════════════════════════════════════
// FAULT: CTRL-03
// ════════════════════════════════════════════════════════════════════════

async function faultScenario(H) {
  await onBench(
    H,
    'HIL-MAIN-CONTROL-FAULT',
    { 'HIL-CTRL-03': ['banner and hint', 'badge and motion button', 'locks', 'outranks a restriction', 'clears'] },
    async (page, L, s) => {
      const rest = await restingForce(page);
      const trick = tensionPastRest(rest);
      await onPatched(H, s, { 'Drive Enable Active Low': false, 'Tensile Force Max (N)': trick }, async () => {
        await gotoControl(page);
        await enableMotion(page);
        // The de-energised drive ignores the jog: the travel check latches SERVO_STALL.
        await storeCall(page, 'manualMove', 1, 2);
        const st = await until(page, 'SERVO_STALL', async () => {
          const m = await machineState(page);
          return m?.faultedReason === 9 ? m : null;
        }, 8000, 100);
        await waitPageTime(page, 1200);
        const v = await controlSnap(page);
        const hint = await page.evaluate(async () => (await import('/src/domain/stateLabels.ts')).FAULT_HINTS[9]);
        const note = `SERVO_STALL forced by Drive enable High (no ESD switch or gauge cable to pull on this bench); Tensile Force Max ${trick} N vs ${f3(rest.mean)} N at rest`;
        await L.part('HIL-CTRL-03', 'banner and hint', () => {
          const bad = [];
          must(bad, v.banner?.tone === 'fault' && v.banner?.title === 'Faulted: SERVO_STALL', `banner '${v.banner?.title}' tone ${v.banner?.tone}`);
          must(bad, v.banner?.detail === `${hint} Motion stays off until the fault clears.`, `detail '${v.banner?.detail}'`);
          must(bad, v.banner?.hintTestId === 'live-fault-hint', `detail testid '${v.banner?.hintTestId}'`);
          return verdict(bad, `${note}: '${v.banner?.title}' / '${v.banner?.detail}'`);
        });
        await L.part('HIL-CTRL-03', 'badge and motion button', () => {
          const bad = [];
          must(bad, /\btone-danger\b/.test(v.badges.Fault?.cls ?? '') && v.badges.Fault?.title === hint, `Fault badge '${v.badges.Fault?.cls}' title '${v.badges.Fault?.title}'`);
          must(bad, v.motionButton?.label === 'Clear stall (disable motion)' && /\bdanger\b/.test(v.motionButton?.cls ?? ''), `motion button '${v.motionButton?.label}' class '${v.motionButton?.cls}'`);
          return verdict(bad, `Fault badge tone-danger with the hint; button '${v.motionButton?.label}' (danger)`);
        });
        await L.part('HIL-CTRL-03', 'locks', () => {
          const bad = [];
          for (const c of MOVE_CONTROLS) must(bad, v.controls[c]?.disabled === true, `${c} enabled`);
          for (const c of TITLED) must(bad, v.controls[c]?.title === 'The machine is faulted, so motion is off.', `${c} title '${v.controls[c]?.title}'`);
          for (const c of ['Zero force', 'Zero length']) must(bad, v.controls[c]?.disabled === false, `${c} disabled`);
          return verdict(bad, "Home/jogs locked with 'The machine is faulted, so motion is off.'; Zero force/length enabled");
        });
        await L.part('HIL-CTRL-03', 'outranks a restriction', () => {
          const bad = [];
          must(bad, st.restrictedReason !== 0 && v.badges.Restriction?.v !== 'NONE', `no restriction held alongside (Restriction '${v.badges.Restriction?.v}')`);
          must(bad, v.banner?.tone === 'fault', `banner tone '${v.banner?.tone}' with Restriction '${v.badges.Restriction?.v}'`);
          return verdict(bad, `'Restriction: ${v.badges.Restriction?.v}', 'Motion: ${v.badges.Motion?.v}' and the banner still 'Faulted' (a fault with motion off cannot be held: disabling clears the stall)`);
        });
        await L.part('HIL-CTRL-03', 'clears', async () => {
          await press(page.getByRole('button', { name: 'Clear stall (disable motion)' }));
          const after = await until(page, "the banner back to 'Motion is off'", async () => {
            const x = await controlSnap(page);
            return x.banner?.tone === 'off' ? x : null;
          }, 6000, 100).catch(async () => controlSnap(page));
          const bad = [];
          must(bad, after.banner?.tone === 'off' && after.banner?.title === 'Motion is off', `after clearing: '${after.banner?.title}' (${after.badges.Fault?.v})`);
          return verdict(bad, `after 'Clear stall (disable motion)': '${after.banner?.title}', Fault ${after.badges.Fault?.v}`);
        });
      });
    },
  );
}

// ════════════════════════════════════════════════════════════════════════
// RESTRICT: CTRL-04 14
// ════════════════════════════════════════════════════════════════════════

const V5 = { name: 'CC-V5', moves: [lin(5, 5)] };

async function restrictScenario(H) {
  await onBench(
    H,
    'HIL-MAIN-CONTROL-RESTRICT',
    {
      'HIL-CTRL-04': ['banner and badge', 'jogs enabled', 'capped jog'],
      'HIL-CTRL-14': ['warned while restricted', 'gone when the restriction clears', 'held-still line at Restricted Velocity 0'],
    },
    async (page, L, s) => {
      const rest = await restingForce(page);
      const trick = tensionPastRest(rest);
      const RVLINE = 'Motion profile speed of 5 mm/s exceeds restricted machine limit of 2 mm/s.';
      const HOLDLINE =
        'The machine is restricted and its Restricted Velocity is 0, so the test will not move until the restriction clears.';
      const rvLine = async () => {
        await selectProfiles(page, 's-CC-L5', mid(V5));
        await waitPageTime(page, 1500);
        return (await readWarnings(page)).find((w) => w.id === 'restricted-velocity') ?? null;
      };
      await onPatched(H, s, { 'Tensile Force Max (N)': trick, 'Restricted Velocity (mm/s)': 2 }, async () => {
        await gotoControl(page);
        await enableMotion(page);
        await waitPageTime(page, 1500);
        const v = await controlSnap(page);
        await L.part('HIL-CTRL-04', 'banner and badge', () => {
          const bad = [];
          must(bad, v.banner?.tone === 'restricted' && v.banner?.title === 'Restricted: MACHINE_TENSION', `banner '${v.banner?.title}' (${v.banner?.tone})`);
          must(bad, v.banner?.detail === 'Machine tension restriction. The gantry moves at reduced speed until it clears.', `detail '${v.banner?.detail}'`);
          must(bad, /\btone-warn\b/.test(v.badges.Restriction?.cls ?? ''), `Restriction badge '${v.badges.Restriction?.cls}'`);
          return verdict(bad, `Tensile Force Max ${trick} N vs ${f3(rest.mean)} N at rest: '${v.banner?.title}' / '${v.banner?.detail}', Restriction tone-warn`);
        });
        await L.part('HIL-CTRL-04', 'jogs enabled', () => {
          const bad = [];
          for (const c of MOVE_CONTROLS) must(bad, v.controls[c]?.disabled === false, `${c} disabled`);
          return verdict(bad, 'Home, jogs, presets and fields enabled while restricted');
        });
        await L.part('HIL-CTRL-04', 'capped jog', async () => {
          const p0 = (await liveSample(page)).machinePosition;
          await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').fill('5');
          await page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input').fill('20');
          await startLive(page, 'cj', { field: 'machinePosition', lo: p0 - 1, hi: p0 + 7 });
          await press(page.getByRole('button', { name: '+ Jog up' }));
          await until(page, 'the 5 mm jog to end', async () => near((await liveSample(page))?.machinePosition, p0 + 5, 0.01), 8000, 100).catch(() => null);
          await waitPageTime(page, 300);
          const { rows } = await stopLive(page, 'cj');
          const sl = liveSlope(rows, 1, p0 + 1, p0 + 4);
          const end = rows[rows.length - 1]?.[1];
          const bad = [];
          must(bad, sl.v <= 2.1, `cruise ${f2(sl.v)} mm/s (cap 2.1)`);
          must(bad, near(end, p0 + 5, 0.02), `ended at +${f3(end - p0)} mm`);
          return verdict(bad, `5 mm at Speed 20: cruise ${f2(sl.v)} mm/s over ${sl.n} samples, moved ${f3(end - p0)} mm`);
        });
        await motionOn(page);
        await zeroLengthHere(page);
        await L.part('HIL-CTRL-14', 'warned while restricted', async () => {
          const w = await rvLine();
          const b = (await controlSnap(page)).badges.Restriction?.v;
          const bad = [];
          must(bad, b === 'MACHINE_TENSION', `Restriction '${b}'`);
          must(bad, w?.text === RVLINE, `restricted-velocity line '${w?.text ?? '(none)'}'; all ${JSON.stringify(await readWarnings(page))}`);
          return verdict(bad, `'${w?.text}' with 'Restriction: ${b}'`);
        });
        await bootPatch(H, page, { 'Restricted Velocity (mm/s)': 2 });
        await L.part('HIL-CTRL-14', 'gone when the restriction clears', async () => {
          const w = await rvLine();
          const b = (await controlSnap(page)).badges.Restriction?.v;
          const bad = [];
          must(bad, b === 'NONE', `Restriction '${b}'`);
          must(bad, w === null, `line still shown: '${w?.text}'`);
          return verdict(bad, `Tensile Force Max back to 5 N with Restricted Velocity 2: 'Restriction: ${b}', no restricted-velocity line`);
        });
        await bootPatch(H, page, { 'Tensile Force Max (N)': trick, 'Restricted Velocity (mm/s)': 0 });
        await L.part('HIL-CTRL-14', 'held-still line at Restricted Velocity 0', async () => {
          const w = await rvLine();
          const all = await readWarnings(page);
          const hold = all.find((x) => x.id === 'restricted-hold') ?? null;
          const b = (await controlSnap(page)).badges.Restriction?.v;
          const bad = [];
          must(bad, b === 'MACHINE_TENSION', `Restriction '${b}'`);
          must(bad, w === null, `restricted-velocity line shown: '${w?.text}'`);
          must(bad, hold?.text === HOLDLINE, `restricted-hold line '${hold?.text ?? '(none)'}'; all ${JSON.stringify(all)}`);
          return verdict(bad, `Restricted Velocity 0 with 'Restriction: ${b}': '${hold?.text ?? '(none)'}'`);
        });
      });
    },
    { samples: [S_L5], motions: [V5] },
  );
}

// ════════════════════════════════════════════════════════════════════════
// RUNS: CTRL-05 06
// ════════════════════════════════════════════════════════════════════════

const R10 = { name: 'CC-R10', moves: [lin(10, 2), lin(0, 2)] };

/** Watch a run's record and the store from page time; returns the flip timing. */
function flipTiming(rows) {
  const iRun = rows.findIndex((r) => r.running === true);
  const iIdle = iRun < 0 ? -1 : rows.findIndex((r, i) => i > iRun && r.running === false);
  const iDone = rows.findIndex((r) => r.status === 'completed');
  return { idleT: iIdle >= 0 ? rows[iIdle].t : null, doneT: iDone >= 0 ? rows[iDone].t : null, done: iDone >= 0 ? rows[iDone] : null, sawRunning: iRun >= 0 };
}

async function runsScenario(H) {
  await onBench(
    H,
    'HIL-MAIN-CONTROL-RUNS',
    {
      'HIL-CTRL-05': ['layout', 'starts with no dialog', 'live while running', 'finished and completed'],
      'HIL-CTRL-06': ['completed off-page', 'listed on Test runs', 'STOP-ended run'],
    },
    async (page, L) => {
      await motionOn(page);
      await zeroLengthHere(page);
      await L.part('HIL-CTRL-05', 'layout', async () => {
        await gotoControl(page);
        const h2 = await page.evaluate(() => [...document.querySelectorAll('h2')].map((h) => (h.textContent ?? '').trim()));
        await page.goto(`${APP_URL}#/runs`);
        await page.getByRole('heading', { name: 'Test runs' }).waitFor({ timeout: DEVICE_WAIT_MS });
        const hint = await page.getByText('Start a new test from the Control page.').waitFor({ timeout: 5000 }).then(() => true, () => false);
        const runBtn = await page.getByTestId('run-test').count();
        await gotoControl(page);
        const bad = [];
        must(bad, h2.includes('New test') && h2.indexOf('Controls') >= 0 && h2.indexOf('New test') > h2.indexOf('Controls'), `Control's panels ${JSON.stringify(h2)}`);
        must(bad, hint, "#/runs lacks 'Start a new test from the Control page.'");
        must(bad, runBtn === 0, `#/runs has ${runBtn} run-test buttons`);
        return verdict(bad, `Control panels ${JSON.stringify(h2)}; Test runs says 'Start a new test from the Control page.' and has no Run test`);
      });
      await selectProfiles(page, 's-CC-S', mid(T10));
      await waitPageTime(page, 400);
      await startUiRec(page, 'r5');
      const c0 = await page.evaluate(() => globalThis.__madLive?.count() ?? 0);
      await startLive(page, 'r5');
      const r = await startRun(page);
      await L.part('HIL-CTRL-05', 'starts with no dialog', () => {
        const bad = [];
        must(bad, r.asked === null, `'Run past the limits?' asked (${JSON.stringify(r.asked)})`);
        must(bad, /^Test \d+ started\.$/.test(r.said), `runner '${r.said}'`);
        return verdict(bad, `runner '${r.said}'`);
      });
      const fin = await awaitRunnerMessage(page, r.said, /finished|stuck|fail/i, 30_000).catch((e) => `(${msg(e)})`);
      const c1 = await page.evaluate(() => globalThis.__madLive?.count() ?? 0);
      const ui = await stopUiRec(page, 'r5');
      const { rows } = await stopLive(page, 'r5');
      await L.part('HIL-CTRL-05', 'live while running', () => {
        const bad = [];
        must(bad, ui.some((x) => x.banner?.title === 'Test running'), "the banner never read 'Test running'");
        must(bad, ui.some((x) => x.badges.Test?.v === 'running'), "'Test: running' never shown");
        const ps = rows.map((x) => x[2]);
        must(bad, Math.max(...ps) > 9.9 && near(ps[ps.length - 1], 0, 0.05), `Sample Position peaked ${f3(Math.max(...ps))}, ended ${f3(ps[ps.length - 1])}`);
        must(bad, c1 > c0 + 100, `the live buffer grew by ${c1 - c0} samples`);
        return verdict(bad, `'Test running' and 'Test: running' shown; Sample Position to ${f3(Math.max(...ps))} and back; chart buffer +${c1 - c0} samples`);
      });
      await L.part('HIL-CTRL-05', 'finished and completed', async () => {
        const rec = await runRecord(page, r.name);
        const st = await (async () => {
          await page.goto(`${APP_URL}#/runs`);
          const b = rowOf(page, r.name).locator('.badge').first();
          await b.waitFor({ timeout: 5000 });
          return ((await b.textContent()) ?? '').trim();
        })();
        const bad = [];
        must(bad, fin === `Test ${r.name} finished. Download its data from Test runs.`, `runner '${fin}'`);
        must(bad, rec?.status === 'completed' && rec?.completedAt, `record ${JSON.stringify({ status: rec?.status, completedAt: rec?.completedAt })}`);
        must(bad, st === 'completed', `row '${st}'`);
        return verdict(bad, `'${fin}'; record completed at ${rec?.completedAt}; row '${st}' with no Refresh`);
      });

      // ── CTRL-06 ──
      await motionOn(page);
      const offPage = async (stopAfterMs) => {
        await selectProfiles(page, 's-CC-S', mid(R10));
        await waitPageTime(page, 400);
        const r6 = await startRun(page);
        if (!r6.name) throw new Error(`the run did not start: '${r6.said}'`);
        await startRunWatch(page, 'w6', r6.name, 200);
        await page.goto(`${APP_URL}#/settings`);
        await waitPageTime(page, 2000);
        await page.goto(`${APP_URL}#/about`);
        if (stopAfterMs) {
          await waitPageTime(page, stopAfterMs - 2000);
          await press(page.getByTestId('estop'));
        }
        const end = await awaitEnd(page, r6.at, 25_000);
        await waitPageTime(page, 4000);
        const w = await stopRunWatch(page, 'w6');
        const logs = (await appLogSince(page, r6.at)).filter((e) => e.cat === 'store' && e.tag === 'run-ended');
        return { r6, end, w, logs };
      };
      const a = await offPage(0);
      await L.part('HIL-CTRL-06', 'completed off-page', () => {
        const t = flipTiming(a.w);
        const bad = [];
        must(bad, t.sawRunning, 'the store never saw the run running');
        must(bad, t.doneT !== null, `the record never became completed (${JSON.stringify(a.w.slice(-3))})`);
        if (t.idleT !== null && t.doneT !== null) must(bad, t.doneT - t.idleT <= 1500, `completed ${Math.round(t.doneT - t.idleT)} ms after the store saw idle`);
        must(bad, Boolean(t.done?.completedAt), 'no completedAt');
        must(bad, a.logs.some((e) => String(e.msg) === a.r6.name && e.data?.status === 'completed'), `no store run-ended ${a.r6.name} with status completed (${JSON.stringify(a.logs)})`);
        must(bad, a.end?.msg === COMPLETE, `the firmware said '${a.end?.msg}'`);
        return verdict(bad, `run ${a.r6.name} on #/about: completed ${t.idleT !== null && t.doneT !== null ? Math.round(t.doneT - t.idleT) : '?'} ms after the store saw idle; store run-ended (completed) logged`);
      });
      await L.part('HIL-CTRL-06', 'listed on Test runs', async () => {
        await page.goto(`${APP_URL}#/runs`);
        const b = rowOf(page, a.r6.name).locator('.badge').first();
        await b.waitFor({ timeout: 5000 });
        const st = ((await b.textContent()) ?? '').trim();
        if (st !== 'completed') throw new Error(`row '${st}' when Test runs opened afterwards`);
        return `row '${st}' with no Refresh`;
      });
      await motionOn(page);
      const b = await offPage(4000);
      await L.part('HIL-CTRL-06', 'STOP-ended run', () => {
        const t = flipTiming(b.w);
        const final = b.w[b.w.length - 1]?.status;
        if (final === 'completed') {
          throw new Error(
            `BUG-20: expected a run ended by STOP not to be filed 'completed' (the firmware said '${b.end?.msg ?? '(nothing)'}'); observed 'completed' ` +
              `${t.idleT !== null && t.doneT !== null ? `${Math.round(t.doneT - t.idleT)} ms after the store saw idle` : ''} (tracking itself worked on #/about)`,
          );
        }
        return `STOP mid-run: record '${final}'`;
      });
    },
    { samples: [S_OK], motions: [T10, R10] },
  );
}

// ════════════════════════════════════════════════════════════════════════
// RUNS-2: CTRL-07 08
// ════════════════════════════════════════════════════════════════════════

const UP2 = { name: 'CC-UP2', moves: [lin(2, 5)] };
const DN0 = { name: 'CC-DN0', moves: [lin(0, 5)] };
const R20 = { name: 'CC-R20', moves: [lin(20, 2), lin(0, 2)] };

async function runs2Scenario(H) {
  await onBench(
    H,
    'HIL-MAIN-CONTROL-RUNS-2',
    {
      'HIL-CTRL-07': ['completes within 3 s', 'downloads the 2 mm move'],
      'HIL-CTRL-08': ['running while the machine runs', 'completed at idle', 'STOP after the reload'],
    },
    async (page, L) => {
      await motionOn(page);
      await zeroLengthHere(page);
      const done = [];
      for (let k = 0; k < 5; k += 1) {
        const m = k % 2 === 0 ? UP2 : DN0;
        await motionOn(page);
        await selectProfiles(page, 's-CC-S', mid(m));
        await waitPageTime(page, 400);
        const r = await startRun(page);
        const fin = r.said.includes('finished') ? r.said : await awaitRunnerMessage(page, r.said, /finished|stuck|fail/i, 15_000).catch((e) => `(${msg(e)})`);
        const tFin = await pageNow(page);
        const started = (await appLogSince(page, r.at)).find((e) => e.cat === 'proto' && /test-started|^WRITE_TEST_RUN/.test(`${e.tag === 'tx' ? e.msg : e.tag}`));
        const rec = r.name ? await runRecord(page, r.name) : null;
        done.push({ k, m: m.name, name: r.name, said: r.said, fin, dt: started ? tFin - started.t : tFin - r.at, rec: rec?.status, stuck: /stuck/i.test(fin) });
      }
      await L.part('HIL-CTRL-07', 'completes within 3 s', () => {
        const bad = [];
        for (const d of done) {
          must(bad, d.fin === `Test ${d.name} finished. Download its data from Test runs.` && d.rec === 'completed' && !d.stuck, `run ${d.k + 1} (${d.m}) '${d.fin}' record '${d.rec}'`);
          must(bad, d.dt <= 4500, `run ${d.k + 1} finished ${Math.round(d.dt)} ms after its start`);
        }
        return verdict(bad, `5 runs of 2 mm at 5 mm/s: finished ${done.map((d) => `${Math.round(d.dt)}`).join('/')} ms after the start, all completed`);
      });
      await L.part('HIL-CTRL-07', 'downloads the 2 mm move', async () => {
        const bad = [];
        const notes = [];
        for (const d of done) {
          if (!d.name) continue;
          try {
            const dl = await downloadRun(page, d.name, `HIL-MAIN-CONTROL-RUNS-2-${d.name}`);
            const ps = dl.series.p;
            const span = Math.max(...ps) - Math.min(...ps);
            notes.push(`${d.name} ${dl.series.n} rows ${f3(span)} mm`);
            must(bad, near(span, 2, 0.05), `run ${d.name} recorded a ${f3(span)} mm move`);
          } catch (e) {
            bad.push(`run ${d.name}: ${msg(e)}`);
          }
        }
        return verdict(bad, notes.join('; '));
      });

      // ── CTRL-08: a reload during a 20 s run ──
      const reloadRun = async (stop) => {
        await motionOn(page);
        await selectProfiles(page, 's-CC-S', mid(R20));
        await waitPageTime(page, 400);
        const r = await startRun(page);
        if (!r.name) throw new Error(`the run did not start: '${r.said}'`);
        await waitPageTime(page, stop ? 3000 : 5000);
        await page.reload();
        await page.locator('.dot.connected').waitFor({ timeout: DEVICE_WAIT_MS });
        await awaitResponding(page);
        await recordToasts(page);
        const t0 = await pageNow(page);
        if (stop) {
          await page.getByText(/^Test: running$/).first().waitFor({ timeout: 5000 }).catch(() => null);
          await press(page.getByTestId('estop'));
        }
        const rows = [];
        await page.goto(`${APP_URL}#/runs`);
        let idleAt = null;
        for (;;) {
          const st = await machineState(page);
          const row = rowOf(page, r.name);
          const badge = ((await row.locator('.badge').first().textContent().catch(() => '')) ?? '').trim();
          const marks = (await row.getByTestId('mark-completed').count()) + (await row.getByTestId('mark-error').count());
          // The state again after the row: a read is 'running' only when the
          // machine was running both before and after the row was read, so a
          // run ending between the two reads is not taken for a wrong badge.
          const st2 = await machineState(page);
          const now = await pageNow(page);
          const a1 = st?.testRunning ?? null;
          const a2 = st2?.testRunning ?? null;
          rows.push({ t: now - t0, running: a1 === a2 ? a1 : null, badge, marks });
          if (st && !st.testRunning && idleAt === null) idleAt = now;
          if (idleAt !== null && now - idleAt > 2500) break;
          if (now - t0 > 30_000) break;
          await waitPageTime(page, 500);
        }
        // The app follows the running run again after the reload (store
        // run-followed-again), so it ends through store run-ended <name>.
        const logs = (await appLogSince(page, t0)).filter((e) => e.cat === 'store' && (e.tag === 'run-ended' || e.tag === 'run-followed-again'));
        // The firmware's 'Test Complete!' ends the run in the app at once,
        // while the 1 Hz state frame may still say running for up to a second.
        const ended = logs.find((e) => e.tag === 'run-ended' && e.msg === r.name);
        return { r, rows, logs, endedAt: ended ? ended.t - t0 : null };
      };
      const a = await reloadRun(false);
      await L.part('HIL-CTRL-08', 'running while the machine runs', () => {
        // Reads before the app heard the run end: after it, the state frame
        // still saying running is the second it takes to arrive.
        const during = a.rows.filter((x) => x.running === true && (a.endedAt === null || x.t < a.endedAt));
        const bad = [];
        must(bad, during.length > 0, 'the machine was never seen running after the reload');
        const wrong = during.filter((x) => x.badge !== 'running' || x.marks !== 2);
        must(bad, wrong.length === 0, `while running: ${JSON.stringify(wrong.slice(0, 3))} (of ${during.length} reads; run-ended at ${a.endedAt === null ? 'never' : `${Math.round(a.endedAt)} ms`})`);
        return verdict(bad, `${during.length} reads while 'Test: running', before the run ended in the app at ${a.endedAt === null ? '?' : `${Math.round(a.endedAt)} ms`}: row 'running' with Mark done and Mark failed`);
      });
      await L.part('HIL-CTRL-08', 'completed at idle', () => {
        const iIdle = a.rows.findIndex((x) => x.running === false);
        const last = a.rows[a.rows.length - 1];
        const bad = [];
        must(bad, iIdle >= 0, 'the machine never went idle');
        must(bad, last.badge === 'completed', `row '${last.badge}' 2.5 s after idle`);
        const ended = a.logs.find((e) => e.tag === 'run-ended' && e.msg === a.r.name);
        must(bad, ended !== undefined, `no store run-ended ${a.r.name} (store logs: ${JSON.stringify(a.logs.map((e) => [e.tag, e.msg]))})`);
        must(bad, !ended || ended.data?.status === 'completed', `run-ended ${a.r.name} ${JSON.stringify(ended?.data)}`);
        return verdict(bad, `row '${last.badge}' at idle with no click; store run-ended ${a.r.name} ${JSON.stringify(ended?.data)}`);
      });
      const b = await reloadRun(true);
      await L.part('HIL-CTRL-08', 'STOP after the reload', () => {
        const last = b.rows[b.rows.length - 1];
        if (last.badge === 'completed') {
          throw new Error(`BUG-20: expected a run STOPped after the reload not to be filed 'completed'; observed it filed 'completed' (store logs: ${JSON.stringify(b.logs.map((e) => [e.tag, e.msg, e.data]))})`);
        }
        if (last.badge !== 'error') throw new Error(`a run STOPped after the reload: row '${last.badge}', want 'error'`);
        return `row '${last.badge}'`;
      });
    },
    { samples: [S_OK], motions: [UP2, DN0, R20] },
  );
}

// ════════════════════════════════════════════════════════════════════════
// LIMITS: CTRL-10 11 13 35
// ════════════════════════════════════════════════════════════════════════

const LA = { name: 'CC-LA', moves: [lin(10, 40)] };
const LB = { name: 'CC-LB', moves: [lin(0.5, 20)] };
const LC = { name: 'CC-LC', moves: [sine(3, 2)] };
const LD = { name: 'CC-LD', moves: [lin(5, 5)] };
const LE = { name: 'CC-LE', moves: [lin(20, 5)] };
const LF = { name: 'CC-LF', moves: [lin(75, 5)] };
const LG = { name: 'CC-LG', moves: [lin(-35, 5)] };
const P5 = { name: 'CC-P5', moves: [lin(5, 2)] };
const M8 = { name: 'CC-M8', moves: [lin(8, 2)] };

const W = (source, text) => ({ source, text });
const sameWarnings = (got, want) =>
  got.length === want.length && want.every((w) => got.some((g) => g.source === w.source && g.text === w.text));

async function limitsScenario(H) {
  await onBench(
    H,
    'HIL-MAIN-CONTROL-LIMITS',
    {
      'HIL-CTRL-11': ['(a) speed', '(b) acceleration', '(c) sine', '(d) sample speed', '(e) displacement', '(f) above Position Max', '(g) below 0', '(h) sample force', 'inside every limit', 'follows Zero length'],
      'HIL-CTRL-13': ['no warning at 0', 'warned past the limit', 'gone below it'],
      'HIL-CTRL-10': ['warning listed', 'Cancel', 'Escape', 'overlay', 'Run anyway starts one'],
      'HIL-CTRL-35': ['double-click starts nothing'],
    },
    async (page, L) => {
      await motionOn(page);
      await goMachine(page, 30, 10);
      await zeroLengthHere(page);
      const cases = [
        ['(a) speed', 'CC-L5', LA, [W('Machine', 'Motion profile speed of 40 mm/s exceeds machine limit of 30 mm/s.')]],
        // v²/d = 20²/0.5 = 800 (testLimits.ts:146-150); the behaviour's '400' is an arithmetic slip (20² = 400, not 20²/0.5).
        ['(b) acceleration', 'CC-L5', LB, [W('Machine', 'Motion profile acceleration of 800 mm/s² exceeds machine limit of 200 mm/s².')]],
        ['(c) sine', 'CC-L5', LC, [W('Machine', 'Motion profile speed of 37.7 mm/s exceeds machine limit of 30 mm/s.'), W('Machine', 'Motion profile acceleration of 473.74 mm/s² exceeds machine limit of 200 mm/s².')]],
        ['(d) sample speed', 'CC-V1', LD, [W('Sample', 'Motion profile speed of 5 mm/s exceeds sample limit of 1 mm/s.')]],
        ['(e) displacement', 'CC-D8', LE, [W('Sample', 'Motion profile displacement of 20 mm exceeds sample limit of 8 mm.')]],
        ['(f) above Position Max', 'CC-L5', LF, [W('Machine', 'Motion profile position of 105 mm exceeds machine limit of 100 mm.')]],
        ['(g) below 0', 'CC-L5', LG, [W('Machine', 'Motion profile position of -5 mm is below machine limit of 0 mm.')]],
        ['(h) sample force', 'CC-F500', LD, [W('Machine', 'Sample profile force of 500 N exceeds machine limit of 5 N.')]],
      ];
      const m0 = (await liveSample(page)).machinePosition;
      for (const [label, sample, motion, want] of cases) {
        await L.part('HIL-CTRL-11', label, async () => {
          await selectProfiles(page, `s-${sample}`, mid(motion));
          await waitPageTime(page, 600);
          const got = await readWarnings(page);
          if (!sameWarnings(got, want)) throw new Error(`at Machine ${f3(m0)} listed ${JSON.stringify(got)}; want ${JSON.stringify(want)}`);
          return got.map((g) => `${g.source} '${g.text}'`).join(' + ');
        });
      }
      let okName = null;
      await L.part('HIL-CTRL-11', 'inside every limit', async () => {
        await selectProfiles(page, 's-CC-L5', mid(LD));
        await waitPageTime(page, 600);
        const title = await warningsTitle(page);
        const r = await startRun(page);
        okName = r.name;
        const end = r.name ? await awaitEnd(page, r.at, 15_000) : null;
        const bad = [];
        must(bad, title === null, `box '${title}' shown`);
        must(bad, r.asked === null && /started|finished/.test(r.said), `Run: asked ${JSON.stringify(r.asked)}, '${r.said}'`);
        return verdict(bad, `no box; Run started with no dialog ('${r.said}', ${end?.msg ?? 'no end seen'})`);
      });
      await settleRun(page);
      await motionOn(page);
      await goMachine(page, 20, 10);
      await zeroLengthHere(page);
      await L.part('HIL-CTRL-11', 'follows Zero length', async () => {
        await selectProfiles(page, 's-CC-L5', mid(LF));
        await waitPageTime(page, 600);
        const f = await readWarnings(page);
        await selectProfiles(page, 's-CC-L5', mid(LG));
        await waitPageTime(page, 600);
        const g = await readWarnings(page);
        const bad = [];
        must(bad, f.length === 0, `(f) at Machine 20 still lists ${JSON.stringify(f)}`);
        must(bad, sameWarnings(g, [W('Machine', 'Motion profile position of -15 mm is below machine limit of 0 mm.')]), `(g) at Machine 20 lists ${JSON.stringify(g)}`);
        return verdict(bad, `Zero length at Machine 20: (f) no line, (g) '${g[0]?.text}'`);
      });

      // ── CTRL-13 ──
      await selectProfiles(page, 's-CC-D10', mid(M8));
      await waitPageTime(page, 600);
      await L.part('HIL-CTRL-13', 'no warning at 0', async () => {
        const w = await readWarnings(page);
        if (w.length) throw new Error(`at extension 0: ${JSON.stringify(w)}`);
        return 'no warning at extension 0';
      });
      const jogUi = async (mm, dir) => {
        await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').fill(String(mm));
        await page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input').fill('10');
        const p = (await liveSample(page)).machinePosition;
        await press(page.getByRole('button', { name: dir > 0 ? '+ Jog up' : '− Jog down' }));
        await until(page, 'the jog to end', async () => near((await liveSample(page))?.machinePosition, p + dir * mm, 0.01), 10_000, 100);
        await waitPageTime(page, 1500);
      };
      await L.part('HIL-CTRL-13', 'warned past the limit', async () => {
        await jogUi(12, 1);
        const w = await readWarnings(page);
        const want = [W('Sample', 'Motion profile displacement of 12 mm exceeds sample limit of 10 mm.')];
        if (!sameWarnings(w, want)) throw new Error(`at extension ${f3((await liveSample(page)).samplePosition)}: ${JSON.stringify(w)}`);
        return `after a 12 mm jog, same selection: '${w[0].text}'`;
      });
      await L.part('HIL-CTRL-13', 'gone below it', async () => {
        await jogUi(4, -1);
        const w = await readWarnings(page);
        if (w.length) throw new Error(`at extension ${f3((await liveSample(page)).samplePosition)}: ${JSON.stringify(w)}`);
        return 'after jogging back to 8 mm: no warning';
      });

      // ── CTRL-10 / 35 ──
      await disableFromControl(page);
      await selectProfiles(page, 's-CC-F500', mid(P5));
      await waitPageTime(page, 800);
      const LINE = 'Sample profile force of 500 N exceeds machine limit of 5 N.';
      await L.part('HIL-CTRL-10', 'warning listed', async () => {
        const w = await readWarnings(page);
        const title = await warningsTitle(page);
        const bad = [];
        must(bad, title === 'This test goes beyond the machine or sample limits', `title '${title}'`);
        must(bad, w.length === 1 && w[0].id === 'sample-force-above-machine' && w[0].source === 'Machine' && w[0].text === LINE, `lines ${JSON.stringify(w)}`);
        return verdict(bad, `'${title}': Machine '${w[0]?.text}' (${w[0]?.id})`);
      });
      const nothingSent = async (t0, runsBefore, p0) => {
        await waitPageTime(page, 1200);
        const tx = txMatching(await appLogSince(page, t0), RUN_TX);
        const runs = Object.keys(await runRecords(page));
        const b = (await controlSnap(page)).badges.Motion?.v;
        const p = (await liveSample(page)).machinePosition;
        const bad = [];
        must(bad, tx.length === 0, `sent ${tx.map((e) => e.msg).join(', ')}`);
        must(bad, runs.length === runsBefore.length, `new runs ${runs.filter((x) => !runsBefore.includes(x)).join(', ')}`);
        must(bad, b === 'disabled', `Motion '${b}'`);
        must(bad, Math.abs(p - p0) <= 2 * COUNT_MM + 1e-9, `encoder moved ${f3(p - p0)} mm`);
        return bad;
      };
      for (const how of ['Cancel', 'Escape', 'overlay']) {
        await L.part('HIL-CTRL-10', how, async () => {
          const t0 = await pageNow(page);
          const runsBefore = Object.keys(await runRecords(page));
          const p0 = (await liveSample(page)).machinePosition;
          await press(page.getByTestId('run-test'));
          const d = await until(page, "'Run past the limits?'", () => limitDialog(page), 3000, 50);
          const bad = [];
          must(bad, d.items.length === 1 && d.items[0] === LINE, `dialog lists ${JSON.stringify(d.items)}`);
          must(bad, d.buttons.some((b) => b.text === 'Cancel') && d.buttons.some((b) => b.testid === 'run-anyway' && b.text === 'Run anyway'), `buttons ${JSON.stringify(d.buttons)}`);
          if (how === 'Cancel') await page.locator('[role="dialog"]').getByRole('button', { name: 'Cancel' }).click();
          else if (how === 'Escape') await page.keyboard.press('Escape');
          else await page.mouse.click(4, 4);
          await waitPageTime(page, 300);
          must(bad, (await limitDialog(page)) === null, `${how} left the dialog open`);
          bad.push(...(await nothingSent(t0, runsBefore, p0)));
          return verdict(bad, `${how} closed it; nothing sent, no run, Motion disabled, encoder still`);
        });
      }
      await L.part('HIL-CTRL-35', 'double-click starts nothing', async () => {
        const t0 = await pageNow(page);
        const runsBefore = Object.keys(await runRecords(page));
        const p0 = (await liveSample(page)).machinePosition;
        await page.getByTestId('run-test').dblclick();
        await waitPageTime(page, 400);
        const open = await limitDialog(page);
        const bad = [];
        must(bad, open === null, 'the dialog stayed open after the double-click (the second click did not land on the overlay)');
        if (open) await page.keyboard.press('Escape');
        bad.push(...(await nothingSent(t0, runsBefore, p0)));
        return verdict(bad, 'double-click: the dialog opened and the second click closed it; nothing sent, no run');
      });
      await L.part('HIL-CTRL-10', 'Run anyway starts one', async () => {
        const runsBefore = Object.keys(await runRecords(page));
        const r = await startRun(page);
        await waitPageTime(page, 3000);
        const added = Object.keys(await runRecords(page)).filter((x) => !runsBefore.includes(x));
        const end = await awaitEnd(page, r.at, 15_000);
        const bad = [];
        must(bad, Array.isArray(r.asked) && r.asked.includes('sample-force-above-machine'), `asked ${JSON.stringify(r.asked)}`);
        must(bad, /^Test \d+ started\.$/.test(r.said), `runner '${r.said}'`);
        must(bad, added.length === 1, `${added.length} new runs (${added.join(', ')})`);
        if (okName && r.name) must(bad, Number(r.name) === Number(okName) + 1, `run ${r.name} after ${okName}: a name was used up`);
        return verdict(bad, `Run anyway: '${r.said}' (${end?.msg ?? 'no end'}), one new run; ${okName ? `${okName} then ${r.name}` : ''}`);
      });
    },
    { samples: [S_L5, S_V1, S_D8, S_D10, S_F500], motions: [LA, LB, LC, LD, LE, LF, LG, P5, M8] },
  );
}

// ════════════════════════════════════════════════════════════════════════
// ANYWAY: CTRL-12
// ════════════════════════════════════════════════════════════════════════

const AE = { name: 'CC-AE', moves: [lin(20, 5)] };
const AD = { name: 'CC-AD', moves: [lin(15, 5)] };
const AF = { name: 'CC-AF', moves: [lin(15, 5)] };

async function anywayScenario(H) {
  await onBench(
    H,
    'HIL-MAIN-CONTROL-ANYWAY',
    { 'HIL-CTRL-12': ['(e) stopped at the sample limit', '(a) capped at Velocity Max', '(c) waveform refused', '(d) sample speed', '(f) past Position Max'] },
    async (page, L, s) => {
      await motionOn(page);
      await zeroLengthHere(page);
      const m0 = (await liveSample(page)).machinePosition;
      await L.part('HIL-CTRL-12', '(e) stopped at the sample limit', async () => {
        await startLive(page, 'e', { field: 'samplePosition', lo: -2, hi: 12 });
        const r = await runToEnd(page, 'CC-D8', mid(AE), { endMs: 15_000 });
        await waitPageTime(page, 500);
        const { rows, tripped } = await stopLive(page, 'e');
        const peak = Math.max(...rows.map((x) => x[2]));
        const bad = [];
        must(bad, Array.isArray(r.asked), "'Run past the limits?' never asked");
        must(bad, r.end === 'Test stopped: sample limit exceeded', `the firmware said '${r.end}'`);
        must(bad, peak <= 8.2 && tripped === null, `Sample Position peaked ${f3(peak)} (guard ${tripped === null ? 'not tripped' : `tripped at ${f3(tripped)}`})`);
        return verdict(bad, `'${r.end}', peak Sample ${f3(peak)} mm`);
      });
      await settleRun(page);
      await motionOn(page);
      await goMachine(page, m0, 5);
      // The bench motor (a bare NEMA17 at 6400 steps/mm) cannot always follow 30 mm/s: a latched SERVO_STALL there is
      // the bench's, not the profile's. Every part starts from motion off (which clears a stall) and on again.
      const fresh = async () => {
        await safeOff(page);
        await waitPageTime(page, 1200);
        await motionOn(page);
      };
      const stalled = async () => (await machineState(page))?.faultedReason === 9;
      await fresh();
      await goMachine(page, m0, 5);
      {
        const r = await runToEnd(page, 'CC-L5', mid(LA), { endMs: 15_000 });
        // The state frame that shows the stall comes up to a second after the firmware's 'Test aborted'.
        const stall = await until(page, 'a latched stall', stalled, 2500, 100).catch(() => false);
        await settleRun(page);
        const dl = r.name ? await downloadRun(page, r.name, 'HIL-MAIN-CONTROL-ANYWAY-a').catch(() => null) : null;
        const sv = dl?.series;
        const vmax = sv ? Math.max(...speeds(sv, sv.p, 0.05).map((x) => x.v)) : NaN;
        const cruise = sv ? slopeBetween(sv, sv.p, 4, 8) : { v: NaN };
        const end = sv ? sv.p[sv.n - 1] : NaN;
        const facts = `cruise ${f2(cruise.v)} mm/s (50 ms peak ${f2(vmax)}), ended ${f3(end)} mm, '${r.end}'`;
        if (stall) {
          L.benchLimit('HIL-CTRL-12', '(a) capped at Velocity Max',
            `the bench motor stalled at Velocity Max (SERVO_STALL latched, '${r.end}'): ${facts}. The trajectory was capped (50 ms peak at or under 30.3 mm/s is what the cap needs; ` +
              'a drive and motor that can turn 30 rev/s are needed to see the move end on 10 mm)');
        } else {
          await L.part('HIL-CTRL-12', '(a) capped at Velocity Max', () => {
            const bad = [];
            must(bad, r.end === COMPLETE, `the firmware said '${r.end}'`);
            must(bad, cruise.v <= 30.3 && vmax <= 31, `cruise ${f2(cruise.v)} mm/s, peak ${f2(vmax)} mm/s`);
            must(bad, near(end, 10, 0.01), `ended at ${f3(end)}`);
            return verdict(bad, facts);
          });
        }
      }
      await fresh();
      await goMachine(page, m0 + 10, 5);
      await L.part('HIL-CTRL-12', '(c) waveform refused', async () => {
        await startLive(page, 'c');
        const r = await runToEnd(page, 'CC-L5', mid(LC), { endMs: 10_000 });
        await waitPageTime(page, 500);
        const { rows } = await stopLive(page, 'c');
        const ps = rows.map((x) => x[1]);
        const toast = (await toastsSince(page, r.at)).find((x) => WAVE_REFUSED.test(x.msg));
        const bad = [];
        must(bad, WAVE_REFUSED.test(r.end ?? '') && toast?.type === 'WARN', `the firmware said '${r.end}' (want '${WAVE_REFUSED_TEXT}'; toast ${JSON.stringify(toast)})`);
        must(bad, Math.max(...ps) - Math.min(...ps) < 0.05, `the carriage moved ${f3(Math.max(...ps) - Math.min(...ps))} mm`);
        return verdict(bad, `'${r.end}' (${toast?.type}), carriage within ${f3(Math.max(...ps) - Math.min(...ps))} mm`);
      });
      await settleRun(page);
      await fresh();
      await goMachine(page, m0 + 10, 5);
      await L.part('HIL-CTRL-12', '(d) sample speed', async () => {
        const r = await runToEnd(page, 'CC-V1', mid(AD), { endMs: 20_000 });
        await settleRun(page);
        const dl = await downloadRun(page, r.name, 'HIL-MAIN-CONTROL-ANYWAY-d');
        const cruise = slopeBetween(dl.series, dl.series.p, 11, 14);
        if (cruise.v > 1.05) {
          throw new Error(`BUG-10: expected the move capped, refused or stopped at the sample's Max velocity 1 mm/s; observed it ran at ${f2(cruise.v)} mm/s to '${r.end}' (the warning was the only notice)`);
        }
        return `ran at ${f2(cruise.v)} mm/s, '${r.end}'`;
      });
      await settleRun(page);
      await L.part('HIL-CTRL-12', '(f) past Position Max', async () => {
        // Position Max 20 stands in for 100: the same check, within the bench's travel budget.
        return onPatched(H, s, { 'Position Max (mm)': 20 }, async () => {
          for (let k = 1; ; k += 1) {
            await fresh();
            try {
              await goMachine(page, 10, 5);
              break;
            } catch (e) {
              if (k >= 2 || !(await stalled())) throw e;
              console.log(`      (the bench motor stalled on the approach jog: ${msg(e)}; once more)`);
            }
          }
          await zeroLengthHere(page);
          await selectProfiles(page, 's-CC-L5', mid(AF));
          await waitPageTime(page, 600);
          const w = await readWarnings(page);
          await startLive(page, 'f', { field: 'machinePosition', lo: 5, hi: 27 });
          const r = await startRun(page);
          const end = r.name ? await awaitEnd(page, r.at, 15_000) : null;
          await waitPageTime(page, 500);
          const { rows, tripped } = await stopLive(page, 'f');
          const peak = Math.max(...rows.map((x) => x[1]));
          const warned = w.some((x) => x.text === 'Motion profile position of 25 mm exceeds machine limit of 20 mm.');
          if (peak > 20.05) {
            throw new Error(
              `BUG-4: expected the run refused or stopped at Position Max (20 mm here); observed it travelled to Machine ${f3(peak)} ` +
                `('${end?.msg ?? r.said}'${tripped !== null ? ', the harness guard sent STOP' : ''}); the warning ${warned ? 'said so' : `read ${JSON.stringify(w)}`}`,
            );
          }
          return `peak Machine ${f3(peak)}; '${end?.msg ?? r.said}'`;
        });
      });
    },
    { samples: [S_L5, S_V1, S_D8], motions: [AE, LA, LC, AD, AF] },
  );
}

// ════════════════════════════════════════════════════════════════════════
// REBOOT: CTRL-15 16 18
// ════════════════════════════════════════════════════════════════════════

const sField = (page, key) => page.locator('label.field', { hasText: new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }).locator('input, select').first();

async function openSettings(page) {
  await page.evaluate(async (store) => (await import(store)).useStore.getState().setUnsavedWork?.(null), STORE).catch(() => {});
  await page.goto(`${APP_URL}#/settings`);
  await page.getByTestId('save-machine-config').waitFor({ timeout: DEVICE_WAIT_MS });
  await sField(page, 'Name').waitFor({ timeout: DEVICE_WAIT_MS });
  await waitPageTime(page, 500);
}

const promptText = (page) =>
  page.evaluate(() => {
    const d = [...document.querySelectorAll('[role="dialog"]')].find((x) => /Reboot needed/.test(x.querySelector('h2')?.textContent ?? ''));
    return d ? (d.textContent ?? '').replace(/\s+/g, ' ').trim() : null;
  });

/** A jog of `mm` at `speed` from Control: its cruise speed on the live stream. */
async function jogSpeed(page, mm, speed) {
  await motionOn(page);
  const p0 = (await liveSample(page)).machinePosition;
  await startLive(page, 'js', { field: 'machinePosition', lo: p0 - 2, hi: p0 + mm + 2 });
  await jogTo(page, mm, speed, { tolMm: 0.02 }).catch(() => null);
  const { rows } = await stopLive(page, 'js');
  return liveSlope(rows, 1, p0 + mm * 0.3, p0 + mm * 0.7);
}

async function rebootScenario(H) {
  await onBench(
    H,
    'HIL-MAIN-CONTROL-REBOOT',
    {
      'HIL-CTRL-15': ['write feedback', 'prompt on every page', 'Do it later keeps the old', 'Reboot now', 'new configuration applied'],
      'HIL-CTRL-16': ['ten immediate reboots'],
      'HIL-CTRL-18': ['refused reboot'],
    },
    async (page, L, s) => {
      const base = H.machine().config;
      try {
        // ── CTRL-15 ──
        await openSettings(page);
        await sField(page, 'Velocity Max (mm/s)').fill('2');
        const t0 = await pageNow(page);
        const watch = await clickAndWatchText(page, '[data-testid="save-machine-config"]', 3600);
        const ok = ((await page.locator('p.save-ok').textContent().catch(() => '')) ?? '').trim();
        const toasts = await toastsSince(page, t0);
        await L.part('HIL-CTRL-15', 'write feedback', () => {
          const bad = [];
          const m = /^Written to the machine at (.+)\.$/.exec(ok);
          must(bad, m && LOCAL_TIME.test(m[1]), `message '${ok}'`);
          const rows = watch.rows ?? [];
          const on = rows.find((r) => r[1] === 'Saved ✓');
          const offRow = on ? rows.find((r) => r[0] > on[0] && r[1] === 'Write to device') : null;
          must(bad, on && offRow && near(offRow[0] - on[0], 2500, 400), `button ${JSON.stringify(rows)}`);
          must(bad, toasts.some((x) => x.type === 'SUCCESS' && x.msg === 'Machine configuration written to the machine.'), `toasts ${JSON.stringify(toasts.map((x) => x.msg))}`);
          must(bad, !toasts.some((x) => /saved to SD/i.test(x.msg)), "the firmware's 'saved to SD Card, please reboot' shown as a toast");
          return verdict(bad, `'${ok}'; 'Saved ✓' for ${on && offRow ? offRow[0] - on[0] : '?'} ms; SUCCESS toast`);
        });
        await L.part('HIL-CTRL-15', 'prompt on every page', async () => {
          const here = await until(page, 'the Reboot needed prompt', () => promptText(page), 5000, 100).catch(() => null);
          await page.goto(`${APP_URL}#/about`);
          await waitPageTime(page, 500);
          const there = await promptText(page);
          const bad = [];
          const body = 'The machine configuration is saved to the SD card. The machine loads it when it starts, so the new settings apply after a reboot.';
          must(bad, here?.includes(body), `prompt '${here}'`);
          must(bad, (await page.getByTestId('reboot-later').count()) === 1 && (await page.getByTestId('reboot-now').count()) === 1, 'no Do it later / Reboot now');
          must(bad, there !== null, 'the prompt was gone on #/about');
          return verdict(bad, `'Reboot needed' with Do it later and Reboot now, also on #/about`);
        });
        await L.part('HIL-CTRL-15', 'Do it later keeps the old', async () => {
          const asked = await H.dismissRebootPrompt(page);
          const v = await jogSpeed(page, 10, 10);
          await safeOff(page);
          const bad = [];
          must(bad, (await promptText(page)) === null, 'the prompt is still open');
          must(bad, v.v > 9.5, `a 10 mm jog at 10 mm/s cruised at ${f2(v.v)} mm/s (Velocity Max 30 should still apply)`);
          return verdict(bad, `Do it later (${asked}x) closed it; a 10 mm jog at 10 cruised at ${f2(v.v)} mm/s`);
        });
        await L.part('HIL-CTRL-15', 'Reboot now', async () => {
          await page.evaluate(async (store) => (await import(store)).useStore.setState({ rebootNeeded: true }), STORE);
          await page.getByTestId('reboot-now').waitFor({ timeout: 5000 });
          const t1 = await pageNow(page);
          const w = await clickAndWatchText(page, '[data-testid="reboot-now"]', 1500);
          await until(page, 'the prompt to close and the app to reconnect', async () => {
            const st = await H.sessionState(page);
            return st.connection === 'connected' && st.responding && !st.rebootNeeded && st.state ? st : null;
          }, 25_000, 200);
          const log = await appLogSince(page, t1);
          const tx = txMatching(log, /^WRITE_REBOOT/);
          const refused = log.filter((e) => e.cat === 'store' && e.tag === 'reboot' && /not acknowledge|refused/.test(String(e.msg)));
          const discon = log.some((e) => e.cat === 'store' && /disconnect/.test(e.tag));
          const st = await machineState(page);
          const pos = (await liveSample(page))?.machinePosition;
          const bad = [];
          must(bad, (w.rows ?? []).some((r) => r[1] === 'Rebooting…' && r[2] > 0), `button ${JSON.stringify(w.rows)}`);
          must(bad, tx.length === 1, `${tx.length} WRITE_REBOOT sent`);
          must(bad, refused.length === 0, `store logged ${JSON.stringify(refused)}`);
          must(bad, near(pos, 0, 0.05) && st && !st.motionEnabled, `after: position ${f3(pos)}, motion ${st?.motionEnabled}`);
          return verdict(bad, `'Rebooting…' with a spinner; WRITE_REBOOT ACKed; ${discon ? 'disconnected and ' : ''}reconnected; position ${f3(pos)}, motion off`);
        });
        await L.part('HIL-CTRL-15', 'new configuration applied', async () => {
          const v = await jogSpeed(page, 10, 10);
          await safeOff(page);
          if (!(v.v <= 2.1)) throw new Error(`a 10 mm jog at 10 mm/s cruised at ${f2(v.v)} mm/s after the reboot (Velocity Max 2)`);
          return `a 10 mm jog at 10 mm/s cruised at ${f2(v.v)} mm/s`;
        });
        await bootInto(page, base);

        // ── CTRL-18: a refused reboot ──
        await L.part('HIL-CTRL-18', 'refused reboot', async () => {
          await page.goto(`${APP_URL}#/about`);
          await page.evaluate(async (store) => (await import(store)).useStore.setState({ rebootNeeded: true }), STORE);
          await page.getByTestId('reboot-now').waitFor({ timeout: 5000 });
          await armNack(page, 10, BUSY);
          await press(page.getByTestId('reboot-now'));
          await waitPageTime(page, 3000);
          const hit = await nackHit(page);
          await disarmNack(page);
          const text = await promptText(page);
          const failed = ((await page.getByTestId('reboot-failed').textContent().catch(() => '')) ?? '').trim();
          const again = await page.getByTestId('reboot-now').isEnabled().catch(() => false);
          const st = await H.sessionState(page);
          await page.evaluate(async (store) => (await import(store)).useStore.getState().dismissReboot(), STORE);
          if (!hit) throw new Error('HARNESS: the WRITE_REBOOT frame was never seen on the control socket');
          const saysRefused = /refus|declin|busy|not now/i.test(failed || (text ?? ''));
          const wrong = /could not reconnect/.test(text ?? '');
          if (!saysRefused || wrong || st.connection !== 'connected' || !again) {
            throw new Error(
              `expected the prompt to say the machine refused the reboot, keep Reboot now available and the app to stay connected; observed ` +
                `reboot-failed '${failed}' (prompt '${text}'), Reboot now ${again ? 'enabled' : 'not available'}, the app '${st.connection}' (Responding ${st.responding})`,
            );
          }
          return `'${failed}', Reboot now still available, still connected`;
        });

        // ── CTRL-16: Reboot now straight after Write, ten times ──
        await L.part('HIL-CTRL-16', 'ten immediate reboots', async () => {
          const out = [];
          const KEYS = Object.keys(base);
          const same = (x, y) => KEYS.every((k) => String(x?.[k]) === String(y?.[k]));
          for (let n = 1; n <= 10; n += 1) {
            // Every try starts from the bench profile: after a Default boot, put it back first.
            let before = await readProfile(page);
            if (!same({ ...before, Name: base.Name }, base)) {
              await bootInto(page, base);
              before = await readProfile(page);
            }
            const written = { ...before, Name: `HIL-RBT${n}` };
            await openSettings(page);
            await sField(page, 'Name').fill(written.Name);
            await press(page.getByTestId('save-machine-config'));
            const now = page.getByTestId('reboot-now');
            await now.waitFor({ timeout: 10_000 });
            await press(now, { timeout: 10_000 });
            await until(page, 'the app back after the reboot', async () => {
              const st = await H.sessionState(page);
              return st.connection === 'connected' && st.responding && st.state && !st.rebootNeeded ? st : null;
            }, 25_000, 200).catch(() => null);
            if (await page.getByTestId('reboot-later').count()) await H.dismissRebootPrompt(page);
            const back = await readProfile(page);
            const isDefault = back && (back['Encoder (step/mm)'] === 8192 || back['Velocity Max (mm/s)'] === 50) && back['Drive Enable Active Low'] === false;
            out.push(same(back, written) ? 'new' : same(back, before) ? 'old'
              : isDefault ? `DEFAULT(${back.Name}, ${back['Encoder (step/mm)']} counts/mm, Vmax ${back['Velocity Max (mm/s)']}, enable ${back['Drive Enable Active Low'] ? 'Low' : 'High'})`
                : `other(${JSON.stringify(back)?.slice(0, 160)})`);
          }
          const bad = out.filter((x) => !['new', 'old'].includes(x));
          if (bad.length) {
            throw new Error(`BUG-12: expected the new or the old profile in full after each reboot; observed ${out.map((x, i) => `${i + 1}:${x}`).join(', ')}`);
          }
          return `10 Write + immediate Reboot now: ${out.map((x, i) => `${i + 1}:${x}`).join(', ')}`;
        });
      } finally {
        await safeOff(page);
        const back = await restoreBench(page, s.browser, base, 'HIL-MAIN-CONTROL-REBOOT');
        if (back) console.log(`    ${back.message}`);
      }
    },
  );
}

// ════════════════════════════════════════════════════════════════════════
// EDIT: CTRL-19 20 21 22 28 33
// ════════════════════════════════════════════════════════════════════════

/** The readout span of the first move row on Motion profiles. */
const waveReadout = (page) =>
  page.evaluate(() => {
    const r = document.querySelector('.move-row');
    const span = r ? [...r.querySelectorAll('span.muted')].pop() : null;
    return span ? { text: (span.textContent ?? '').replace(/\s+/g, ' ').trim(), cls: span.className, title: span.getAttribute('title') } : null;
  });
const rowField = (page, label) => page.locator('.move-row').first().locator('label.field').filter({ hasText: label }).locator('input, select').first();

/** A motion profile saved in the old format, as a data folder from before #344 holds it. */
const seedLegacy = (page) =>
  page.evaluate(
    async ({ dirName, prof }) => {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle(dirName, { create: true });
      const d = await dir.getDirectoryHandle('motionProfiles', { create: true });
      const fh = await d.getFileHandle('CC-OLDS.json', { create: true });
      const w = await fh.createWritable();
      await w.write(JSON.stringify({ id: 'm-CC-OLDS', name: 'CC-OLDS', description: '', createdAt: new Date().toISOString(), profile: { ...prof, name: 'CC-OLDS' } }));
      await w.close();
    },
    { dirName: OPFS_DIR, prof: OLD_REL },
  );

async function editScenario(H) {
  await onBench(
    H,
    'HIL-MAIN-CONTROL-EDIT',
    {
      'HIL-CTRL-28': ['offline', 'connected flags', 'chirp at its faster end'],
      'HIL-CTRL-19': ['motion editor', 'sample editor', 'configuration', 'saved or blank never asks'],
      'HIL-CTRL-20': ['motion profile', 'sample profile', 'configuration'],
      'HIL-CTRL-21': ['sample profile', 'motion profile', 'configuration refused'],
      'HIL-CTRL-22': ['import on Motion profiles', 'import on New test', 'saved one on Motion profiles', 'saved one on New test', 'triangle', 'nothing sent'],
      'HIL-CTRL-33': ['malformed import'],
    },
    async (page, L) => {
      const dialogs = [];
      let answer = 'dismiss';
      page.on('dialog', (d) => {
        dialogs.push({ type: d.type(), message: d.message() });
        void (answer === 'accept' ? d.accept() : d.dismiss()).catch(() => {});
      });
      await seedLegacy(page);

      // ── CTRL-28 offline, then connected ──
      await page.goto(`${APP_URL}#/create`);
      await page.getByRole('heading', { name: 'Motion profiles' }).waitFor({ timeout: DEVICE_WAIT_MS });
      await page.locator('.move-row').first().locator('select').first().selectOption('math');
      await rowField(page, 'Waveform').selectOption('sine');
      const setWave = async (a, f) => {
        await rowField(page, 'Amplitude (mm)').fill(String(a));
        await rowField(page, 'Frequency (Hz)').fill(String(f));
        await page.locator('h1').first().click();
        await waitPageTime(page, 200);
        return waveReadout(page);
      };
      const w1 = await setWave(1, 1);
      const w10 = await setWave(10, 1);
      await L.part('HIL-CTRL-28', 'offline', () => {
        const bad = [];
        must(bad, w1?.text === '~6.3 mm/s · 39 mm/s² peak · 1.00 s per cycle', `1 mm 1 Hz '${w1?.text}'`);
        must(bad, w10?.text === '~62.8 mm/s · 395 mm/s² peak · 1.00 s per cycle' && !/\bfault\b/.test(w10?.cls ?? ''), `10 mm 1 Hz offline '${w10?.text}' (${w10?.cls})`);
        must(bad, !w10?.title && !/3000/.test(w10?.text ?? ''), `title '${w10?.title}'`);
        return verdict(bad, `'${w1?.text}'; '${w10?.text}' unflagged offline`);
      });
      await H.reopenSession(page);
      await until(page, 'the configuration', () => page.evaluate(async (store) => Boolean((await import(store)).useStore.getState().config), STORE), DEVICE_WAIT_MS, 200);
      await waitPageTime(page, 500);
      const w10c = await waveReadout(page);
      await L.part('HIL-CTRL-28', 'connected flags', () => {
        const want = '~62.8 mm/s · 395 mm/s² peak · 1.00 s per cycle · over machine max 30 mm/s · over machine max 200 mm/s²';
        const bad = [];
        must(bad, w10c?.text === want && /\bfault\b/.test(w10c?.cls ?? ''), `connected '${w10c?.text}' (${w10c?.cls})`);
        return verdict(bad, `'${w10c?.text}' class '${w10c?.cls}'`);
      });
      await L.part('HIL-CTRL-28', 'chirp at its faster end', async () => {
        await rowField(page, 'Waveform').selectOption('chirp');
        await rowField(page, 'Amplitude (mm)').fill('1');
        await rowField(page, 'Start (Hz)').fill('0.5');
        await rowField(page, 'End (Hz)').fill('3');
        await rowField(page, 'Duration (s)').fill('10');
        await page.locator('h1').first().click();
        await waitPageTime(page, 200);
        const w = await waveReadout(page);
        const bad = [];
        // 2*pi*3*1 = 18.8 mm/s, (2*pi*3)^2 = 355 mm/s²: over the acceleration only, judged at 3 Hz.
        must(bad, /^~18\.8 mm\/s · 355 mm\/s² peak · /.test(w?.text ?? '') && /over machine max 200 mm\/s²$/.test(w?.text ?? '') && !/30 mm\/s ·|30 mm\/s$/.test(w?.text ?? ''), `chirp 1 mm 0.5->3 Hz '${w?.text}'`);
        return verdict(bad, `'${w?.text}'`);
      });

      // ── CTRL-19 motion editor (this editor has unsaved work now) ──
      await L.part('HIL-CTRL-19', 'motion editor', async () => {
        const bad = [];
        await page.locator('label.field').filter({ hasText: /^\s*Name\s*$/ }).locator('input').fill('CC-U1');
        await page.locator('h1').first().click();
        must(bad, await page.getByTestId('unsaved-badge').isVisible(), 'no Unsaved changes badge');
        const about = page.locator('nav.nav a', { hasText: 'About' });
        await about.click();
        const q = page.locator('[role="dialog"]', { hasText: 'Unsaved changes' });
        await q.waitFor({ timeout: 3000 });
        const qt = ((await q.textContent()) ?? '').replace(/\s+/g, ' ');
        must(bad, qt.includes('Your motion profile "CC-U1" has changes that are not saved. Leave this page and lose them?'), `prompt '${qt}'`);
        await page.getByTestId('unsaved-stay').click();
        await waitPageTime(page, 300);
        must(bad, new URL(page.url()).hash === '#/create', `Stay left ${page.url()}`);
        const nameNow = await page.locator('label.field').filter({ hasText: /^\s*Name\s*$/ }).locator('input').inputValue();
        must(bad, nameNow === 'CC-U1', `name after Stay '${nameNow}'`);
        // The browser's leave prompt: the guard cancels beforeunload.
        const bu = await page.evaluate(() => {
          const e = new Event('beforeunload', { cancelable: true });
          window.dispatchEvent(e);
          return e.defaultPrevented || e.returnValue === false;
        });
        must(bad, bu, 'beforeunload not cancelled');
        // Load asks first: Cancel keeps the edits.
        answer = 'dismiss';
        const nD = dialogs.length;
        await page.locator('select').filter({ has: page.locator('option', { hasText: 'Load saved profile…' }) }).selectOption({ label: 'CC-LOAD' });
        await waitPageTime(page, 400);
        const conf = dialogs.slice(nD);
        must(bad, conf.some((d) => d.type === 'confirm' && d.message === 'Your changes to this motion profile "CC-U1" are not saved. Discard them?'), `Load asked ${JSON.stringify(conf)}`);
        const kept = await page.locator('label.field').filter({ hasText: /^\s*Name\s*$/ }).locator('input').inputValue();
        must(bad, kept === 'CC-U1', `Cancel on Load left '${kept}'`);
        // Leave without saving drops the edits.
        await about.click();
        await q.waitFor({ timeout: 3000 });
        await page.getByTestId('unsaved-leave').click();
        await waitPageTime(page, 300);
        must(bad, new URL(page.url()).hash === '#/about', `Leave stayed on ${page.url()}`);
        await page.goto(`${APP_URL}#/create`);
        const fresh = await page.locator('label.field').filter({ hasText: /^\s*Name\s*$/ }).locator('input').inputValue();
        must(bad, fresh !== 'CC-U1', 'the edits survived Leave without saving');
        return verdict(bad, "badge; sidebar asks with the profile's name; Stay keeps; beforeunload cancelled; Load asks and Cancel keeps; Leave drops");
      });
      await L.part('HIL-CTRL-19', 'sample editor', async () => {
        const bad = [];
        await page.goto(`${APP_URL}#/profiles`);
        await page.locator('label.field', { hasText: 'Sample name' }).locator('input').fill('CC-SU');
        await page.locator('h1').first().click();
        must(bad, await page.getByTestId('unsaved-badge').isVisible(), 'no badge');
        await page.locator('nav.nav a', { hasText: 'About' }).click();
        const q = page.locator('[role="dialog"]', { hasText: 'Unsaved changes' });
        await q.waitFor({ timeout: 3000 });
        const qt = ((await q.textContent()) ?? '').replace(/\s+/g, ' ');
        must(bad, qt.includes('Your sample profile "CC-SU" has changes that are not saved. Leave this page and lose them?'), `prompt '${qt}'`);
        await page.getByTestId('unsaved-stay').click();
        must(bad, new URL(page.url()).hash === '#/profiles', 'Stay navigated');
        await page.locator('nav.nav a', { hasText: 'About' }).click();
        await q.waitFor({ timeout: 3000 });
        await page.getByTestId('unsaved-leave').click();
        await waitPageTime(page, 300);
        must(bad, new URL(page.url()).hash === '#/about', 'Leave stayed');
        return verdict(bad, 'badge; asks with the sample name; Stay keeps; Leave navigates');
      });
      await L.part('HIL-CTRL-19', 'configuration', async () => {
        const bad = [];
        await openSettings(page);
        const nm = sField(page, 'Name');
        const orig = await nm.inputValue();
        await nm.fill('CC-EDIT');
        await page.locator('h1').first().click();
        must(bad, await page.getByTestId('unsaved-badge').isVisible(), 'no badge');
        answer = 'dismiss';
        const nD = dialogs.length;
        await page.getByRole('button', { name: 'Read from device' }).click();
        await waitPageTime(page, 800);
        const conf = dialogs.slice(nD);
        must(bad, conf.some((d) => d.message === 'Your changes to this machine configuration are not saved. Discard them?'), `Read asked ${JSON.stringify(conf)}`);
        must(bad, (await nm.inputValue()) === 'CC-EDIT', 'Cancel on Read replaced the edits');
        await page.locator('nav.nav a', { hasText: 'About' }).click();
        const q = page.locator('[role="dialog"]', { hasText: 'Unsaved changes' });
        await q.waitFor({ timeout: 3000 });
        const qt = ((await q.textContent()) ?? '').replace(/\s+/g, ' ');
        must(bad, qt.includes('Your machine configuration has changes that are not saved. Leave this page and lose them?'), `prompt '${qt}'`);
        await page.getByTestId('unsaved-leave').click();
        await waitPageTime(page, 300);
        await openSettings(page);
        must(bad, (await sField(page, 'Name').inputValue()) === orig, 'the edit survived Leave');
        return verdict(bad, "badge; Read from device asks and Cancel keeps; sidebar asks 'Your machine configuration …'; Leave drops");
      });

      // ── CTRL-20 saves, and CTRL-19 after a save ──
      await L.part('HIL-CTRL-20', 'motion profile', async () => {
        await page.goto(`${APP_URL}#/create`);
        await page.locator('label.field').filter({ hasText: /^\s*Name\s*$/ }).locator('input').fill('CC-SAVE');
        await rowField(page, 'Position (mm)').fill('1');
        await rowField(page, 'Velocity (mm/s)').fill('1');
        await page.locator('h1').first().click();
        const t0 = await pageNow(page);
        const w = await clickAndWatchText(page, '[data-testid="save-motion-profile"]', 3400);
        const m = page.getByTestId('create-message');
        const text = ((await m.textContent()) ?? '').trim();
        const cls = await m.getAttribute('class');
        const toasts = await toastsSince(page, t0);
        const bad = [];
        const mm = /^Saved "CC-SAVE" at (.+)\.$/.exec(text);
        must(bad, mm && LOCAL_TIME.test(mm[1]) && /\bsave-ok\b/.test(cls ?? ''), `message '${text}' (${cls})`);
        const on = (w.rows ?? []).find((r) => r[1] === 'Saved ✓');
        const off = on ? (w.rows ?? []).find((r) => r[0] > on[0] && r[1] === 'Save motion profile') : null;
        must(bad, on && off && near(off[0] - on[0], 2500, 400), `button ${JSON.stringify(w.rows)}`);
        must(bad, toasts.some((x) => x.type === 'SUCCESS' && x.msg === 'Motion profile saved.'), `toasts ${JSON.stringify(toasts.map((x) => x.msg))}`);
        return verdict(bad, `'${text}'; 'Saved ✓' ${on && off ? off[0] - on[0] : '?'} ms; toast`);
      });
      await L.part('HIL-CTRL-19', 'saved or blank never asks', async () => {
        const bad = [];
        must(bad, (await page.getByTestId('unsaved-badge').count()) === 0, 'badge still shown after Save');
        await page.locator('nav.nav a', { hasText: 'About' }).click();
        await waitPageTime(page, 500);
        must(bad, new URL(page.url()).hash === '#/about', 'asked after Save');
        await page.goto(`${APP_URL}#/create`);
        await page.getByRole('heading', { name: 'Motion profiles' }).waitFor();
        await page.locator('nav.nav a', { hasText: 'About' }).click();
        await waitPageTime(page, 500);
        must(bad, new URL(page.url()).hash === '#/about', 'a blank editor asked');
        return verdict(bad, 'after Save the badge goes and leaving does not ask; a blank editor never asks');
      });
      await L.part('HIL-CTRL-20', 'sample profile', async () => {
        await page.goto(`${APP_URL}#/profiles`);
        await page.locator('label.field', { hasText: 'Sample name' }).locator('input').fill('CC-SSAVE');
        await page.locator('h1').first().click();
        const t0 = await pageNow(page);
        const w = await clickAndWatchText(page, '[data-testid="save-sample-profile"]', 3400);
        const text = ((await page.locator('p.save-ok').textContent().catch(() => '')) ?? '').trim();
        const toasts = await toastsSince(page, t0);
        const bad = [];
        const mm = /^Saved "CC-SSAVE" at (.+)\.$/.exec(text);
        must(bad, mm && LOCAL_TIME.test(mm[1]), `message '${text}'`);
        const on = (w.rows ?? []).find((r) => r[1] === 'Saved ✓');
        const off = on ? (w.rows ?? []).find((r) => r[0] > on[0] && r[1] === 'Save sample profile') : null;
        must(bad, on && off && near(off[0] - on[0], 2500, 400), `button ${JSON.stringify(w.rows)}`);
        must(bad, toasts.some((x) => x.type === 'SUCCESS' && x.msg === 'Sample profile saved.'), `toasts ${JSON.stringify(toasts.map((x) => x.msg))}`);
        return verdict(bad, `'${text}'; 'Saved ✓' ${on && off ? off[0] - on[0] : '?'} ms; toast`);
      });
      await L.part('HIL-CTRL-20', 'configuration', async () => {
        await openSettings(page);
        const t0 = await pageNow(page);
        const w = await clickAndWatchText(page, '[data-testid="save-machine-config"]', 3400);
        const text = ((await page.locator('p.save-ok').textContent().catch(() => '')) ?? '').trim();
        const toasts = await toastsSince(page, t0);
        await H.dismissRebootPrompt(page);
        const bad = [];
        const mm = /^Written to the machine at (.+)\.$/.exec(text);
        must(bad, mm && LOCAL_TIME.test(mm[1]), `message '${text}'`);
        const on = (w.rows ?? []).find((r) => r[1] === 'Saved ✓');
        const off = on ? (w.rows ?? []).find((r) => r[0] > on[0] && r[1] === 'Write to device') : null;
        must(bad, on && off && near(off[0] - on[0], 2500, 400), `button ${JSON.stringify(w.rows)}`);
        must(bad, toasts.some((x) => x.type === 'SUCCESS' && x.msg === 'Machine configuration written to the machine.'), `toasts ${JSON.stringify(toasts.map((x) => x.msg))}`);
        return verdict(bad, `'${text}'; 'Saved ✓' ${on && off ? off[0] - on[0] : '?'} ms; toast (same values written back)`);
      });

      // ── CTRL-21 ──
      await L.part('HIL-CTRL-21', 'sample profile', async () => {
        await page.goto(`${APP_URL}#/profiles`);
        await page.locator('label.field', { hasText: 'Sample name' }).locator('input').fill('CC-BAD');
        await page.locator('h1').first().click();
        await breakWrites(page);
        const t0 = await pageNow(page);
        const w = await clickAndWatchText(page, '[data-testid="save-sample-profile"]', 1500);
        await restoreWrites(page);
        const text = ((await page.locator('p.run-error').textContent().catch(() => '')) ?? '').trim();
        const toasts = await toastsSince(page, t0);
        const bad = [];
        const m = /^Not saved: (.+)\.$/.exec(text);
        must(bad, m, `message '${text}'`);
        must(bad, m && toasts.some((x) => x.type === 'ERROR' && x.msg === `The sample profile was not saved: ${m[1]}.`), `toasts ${JSON.stringify(toasts)}`);
        must(bad, !(w.rows ?? []).some((r) => r[1] === 'Saved ✓'), "'Saved ✓' shown");
        return verdict(bad, `'${text}' and the ERROR toast; no Saved ✓`);
      });
      await L.part('HIL-CTRL-21', 'motion profile', async () => {
        await page.evaluate(async (store) => (await import(store)).useStore.getState().setUnsavedWork?.(null), STORE);
        await page.goto(`${APP_URL}#/about`);
        await page.goto(`${APP_URL}#/create`);
        await page.locator('label.field').filter({ hasText: /^\s*Name\s*$/ }).locator('input').fill('CC-BADM');
        await rowField(page, 'Position (mm)').fill('1');
        await rowField(page, 'Velocity (mm/s)').fill('1');
        await page.locator('h1').first().click();
        await breakWrites(page);
        const t0 = await pageNow(page);
        const w = await clickAndWatchText(page, '[data-testid="save-motion-profile"]', 1500);
        await restoreWrites(page);
        const m = page.getByTestId('create-message');
        const text = ((await m.textContent().catch(() => '')) ?? '').trim();
        const toasts = await toastsSince(page, t0);
        const bad = [];
        const r = /^Not saved: (.+)$/.exec(text);
        must(bad, r && /\brun-error\b/.test((await m.getAttribute('class')) ?? ''), `message '${text}'`);
        must(bad, r && toasts.some((x) => x.type === 'ERROR' && x.msg === `The motion profile was not saved: ${r[1]}`), `toasts ${JSON.stringify(toasts)}`);
        must(bad, !(w.rows ?? []).some((x) => x[1] === 'Saved ✓'), "'Saved ✓' shown");
        return verdict(bad, `'${text}' and the ERROR toast; no Saved ✓`);
      });
      await L.part('HIL-CTRL-21', 'configuration refused', async () => {
        await page.evaluate(async (store) => (await import(store)).useStore.getState().setUnsavedWork?.(null), STORE);
        await openSettings(page);
        const t0 = await pageNow(page);
        await armNack(page, 0, BUSY);
        const w = await clickAndWatchText(page, '[data-testid="save-machine-config"]', 3000);
        const hit = await nackHit(page);
        await disarmNack(page);
        const text = ((await page.locator('p.run-error').textContent().catch(() => '')) ?? '').trim();
        const toasts = await toastsSince(page, t0);
        const prompt = await promptText(page);
        if (prompt) await H.dismissRebootPrompt(page);
        if (!hit) throw new Error('HARNESS: the configuration write was never seen on the control socket');
        const bad = [];
        must(
          bad,
          text === 'Not saved: the machine rejected the configuration. A test is running, or earlier moves have not been taken up yet.',
          `message '${text}'`,
        );
        must(bad, toasts.some((x) => x.type === 'ERROR' && x.msg === 'Machine configuration was not saved: the machine rejected it.'), `toasts ${JSON.stringify(toasts)}`);
        must(bad, !(w.rows ?? []).some((x) => x[1] === 'Saved ✓'), "'Saved ✓' shown");
        must(bad, prompt === null, 'the Reboot needed prompt opened');
        return verdict(bad, `NACK BUSY injected for WRITE 0: '${text}', ERROR toast, no Saved ✓, no prompt`);
      });

      // ── CTRL-22 old-format profiles ──
      const t22 = await pageNow(page);
      const pos22 = (await liveSample(page))?.machinePosition;
      const relFile = fileFor('cc-old.mp', OLD_REL);
      const triFile = fileFor('cc-tri.mp', OLD_TRI);
      answer = 'accept';
      await L.part('HIL-CTRL-22', 'import on Motion profiles', async () => {
        await page.evaluate(async (store) => (await import(store)).useStore.getState().setUnsavedWork?.(null), STORE);
        await page.goto(`${APP_URL}#/about`);
        await page.goto(`${APP_URL}#/create`);
        await page.locator('input[type="file"][accept^=".mp"]').setInputFiles(relFile);
        const text = ((await page.getByTestId('create-message').textContent({ timeout: 5000 }).catch(() => '')) ?? '').trim();
        if (text !== `Motion profile not imported: ${REL_WHY}`) throw new Error(`message '${text}'`);
        return `'${text}'`;
      });
      await L.part('HIL-CTRL-22', 'triangle', async () => {
        await page.locator('input[type="file"][accept^=".mp"]').setInputFiles(triFile);
        await waitPageTime(page, 400);
        const text = ((await page.getByTestId('create-message').textContent().catch(() => '')) ?? '').trim();
        if (text !== `Motion profile not imported: ${TRI_WHY}`) throw new Error(`message '${text}'`);
        return `'${text}'`;
      });
      await L.part('HIL-CTRL-22', 'import on New test', async () => {
        await gotoControl(page);
        await page.locator('.panel', { has: page.locator('h2', { hasText: /^New test$/ }) }).locator('input[type="file"][accept^=".mp"]').setInputFiles(relFile);
        await waitPageTime(page, 600);
        const said = await runnerSays(page);
        const saved = await page.evaluate(async () => (await (await import('/src/storage/DataStore.ts')).dataStore.getMotionProfiles()).map((p) => p.name));
        const bad = [];
        must(bad, said === `Motion profile not imported: ${REL_WHY}`, `runner '${said}'`);
        must(bad, !saved.includes('CC-OLD'), 'CC-OLD was saved');
        return verdict(bad, `'${said}'; nothing saved`);
      });
      await L.part('HIL-CTRL-22', 'saved one on Motion profiles', async () => {
        await page.goto(`${APP_URL}#/about`);
        await page.goto(`${APP_URL}#/create`);
        await page.locator('select').filter({ has: page.locator('option', { hasText: 'Load saved profile…' }) }).selectOption({ label: 'CC-OLDS' });
        await waitPageTime(page, 400);
        const text = ((await page.getByTestId('create-message').textContent().catch(() => '')) ?? '').trim();
        if (text !== `Motion profile not opened: ${REL_WHY}`) throw new Error(`message '${text}'`);
        return `'${text}'`;
      });
      await L.part('HIL-CTRL-22', 'saved one on New test', async () => {
        await selectProfiles(page, 's-CC-S', 'm-CC-OLDS');
        await waitPageTime(page, 500);
        const box = ((await page.getByTestId('legacy-profile').textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ').trim();
        const runDis = await page.getByTestId('run-test').isDisabled();
        const prevDis = await page.getByRole('button', { name: 'Preview G-code' }).isDisabled();
        const bad = [];
        must(bad, box.startsWith("This motion profile can't be run") && box.includes(REL_WHY), `box '${box}'`);
        must(bad, runDis && prevDis, `Run test ${runDis ? 'disabled' : 'enabled'}, Preview ${prevDis ? 'disabled' : 'enabled'}`);
        return verdict(bad, 'legacy-profile shown with the reason; Run test and Preview disabled');
      });
      await L.part('HIL-CTRL-22', 'nothing sent', async () => {
        const tx = txMatching(await appLogSince(page, t22), RUN_TX);
        const p = (await liveSample(page))?.machinePosition;
        const bad = [];
        must(bad, tx.length === 0, `sent ${tx.map((e) => e.msg).join(', ')}`);
        must(bad, pos22 === undefined || near(p, pos22, 2 * COUNT_MM), `moved ${f3(p - pos22)} mm`);
        return verdict(bad, 'no motion/test frames sent; the encoder still');
      });

      // ── CTRL-33 last: it may take Control down ──
      await L.part('HIL-CTRL-33', 'malformed import', async () => {
        await selectProfiles(page, 's-CC-S', 'm-CC-LOAD');
        const f = fileFor('cc-empty.mp', '{}');
        await page.locator('.panel', { has: page.locator('h2', { hasText: /^New test$/ }) }).locator('input[type="file"][accept^=".mp"]').setInputFiles(f);
        await waitPageTime(page, 1500);
        const v = await page.evaluate(() => ({
          crashed: /This screen hit an error/.test(document.body.innerText ?? ''),
          estop: Boolean(document.querySelector('[data-testid="estop"]')),
          jog: Boolean([...document.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes('Jog up'))),
          said: [...(document.querySelector('[data-testid="run-test"]')?.parentElement?.querySelectorAll('span.muted') ?? [])].map((s) => s.textContent).join(' | '),
        }));
        if (v.crashed || !v.jog) {
          throw new Error(`BUG-59: expected '{}' refused at import; observed Control ${v.crashed ? "showing 'This screen hit an error'" : 'without its controls'} (STOP ${v.estop ? 'still shown' : 'gone'}, jog controls ${v.jog ? 'shown' : 'gone'})`);
        }
        return `refused: '${v.said}', Control intact`;
      });
    },
    {
      connect: false,
      samples: [S_OK],
      motions: [{ name: 'CC-LOAD', moves: [lin(1, 1)] }],
    },
  );
}

// ════════════════════════════════════════════════════════════════════════
// ABS: CTRL-23 26 ; WAVES: CTRL-24 25 27
// ════════════════════════════════════════════════════════════════════════

/** The bench motor lost its trajectory twice (SERVO_STALL): what the run needs is a motor that follows. */
class BenchStallError extends BenchFault {}

/**
 * Run an authored profile from Sample `from` and download it: { r, s }. A run the bench motor stalls (SERVO_STALL,
 * 'Test aborted: motion disabled') is run once more; a second stall throws BenchStallError.
 */
async function runAuthored(page, id, label, { from = 0, endMs = 40_000 } = {}) {
  const seen = [];
  const stalled = async () => (await machineState(page))?.faultedReason === 9;
  for (let k = 1; ; k += 1) {
    let r = null;
    let stall = false;
    try {
      await safeOff(page);
      await waitPageTime(page, 1200);
      await motionOn(page);
      if (from !== null) {
        const now = await liveSample(page);
        await goMachine(page, now.machinePosition - now.samplePosition + from, 5);
      }
      r = await runToEnd(page, 'CC-S', id, { endMs });
      if (!r.name) throw new Error(`the run did not start: '${r.said}'`);
      stall = r.end === 'Test aborted: motion disabled' && (await until(page, 'a latched stall', stalled, 2500, 100).catch(() => false));
      await settleRun(page);
    } catch (e) {
      // A jog to the start the motor did not follow latches SERVO_STALL too.
      if (!(await stalled())) throw e;
      stall = true;
    }
    if (!stall) {
      const dl = await downloadRun(page, r.name, label);
      return { r, s: dl.series };
    }
    const at = (await liveSample(page))?.samplePosition;
    seen.push(`${r?.name ? `run ${r.name}` : 'the jog to the start'} stalled at Sample ${f3(at)}`);
    if (k >= 2) throw new BenchStallError(`the bench motor lost its trajectory twice (SERVO_STALL: ${seen.join('; ')})`);
    console.log(`      (${seen[seen.length - 1]}: the bench motor; once more)`);
  }
}

/** A part that runs the machine: a bench stall is BLOCKED (with what should happen), anything else passes or fails. */
async function runPart(L, id, label, expected, fn) {
  try {
    L.ok(id, label, await fn());
  } catch (e) {
    if (e instanceof BenchStallError) {
      L.blocked(id, label, `${e.message}. The bench's bare NEMA17 intermittently loses steps; needs a motor and drive that follow the trajectory, then: ${expected}`);
    } else {
      L.fail(id, label, msg(e));
    }
  }
}

async function absScenario(H) {
  await onBench(
    H,
    'HIL-MAIN-CONTROL-ABS',
    {
      'HIL-CTRL-23': ['editor offers no relative', 'preview absolute', 'run from Sample 0', 'run from Sample 3'],
      'HIL-CTRL-26': ['editor fields', 'preview', 'plan time', 'run'],
    },
    async (page, L) => {
      await motionOn(page);
      // Zero length at Machine 3 (M = 3): until the first Home the travel
      // starts where the machine powered up, so M-2.5 has to be above 0.
      await goMachine(page, 3, 5);
      await zeroLengthHere(page);
      const a = await authorProfile(page, 'CC-ABS', [{ moves: [{ type: 'linear', position: 5, velocity: 2 }, { type: 'linear', position: 2, velocity: 2 }, { type: 'linear', position: -2.5, velocity: 2 }] }], {
        before: (p) =>
          p.evaluate(() =>
            [...document.querySelectorAll('.move-row')].map((r) => ({
              selects: r.querySelectorAll('select').length,
              labels: [...r.querySelectorAll('label.field')].map((l) => [...l.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim()),
            })),
          ),
      });
      await L.part('HIL-CTRL-23', 'editor offers no relative', () => {
        const bad = [];
        for (const r of a.extra) must(bad, r.selects === 1 && JSON.stringify(r.labels) === JSON.stringify(['Position (mm)', 'Velocity (mm/s)']), `move row ${JSON.stringify(r)}`);
        return verdict(bad, `each linear move: one select and ${JSON.stringify(a.extra[0]?.labels)}`);
      });
      await L.part('HIL-CTRL-23', 'preview absolute', () => {
        const raw = rawLines(a.preview);
        const bad = [];
        must(bad, raw.filter((l) => /^G90\b/.test(l)).length === 1 && raw.some((l) => /^G90\s*;\s*Set absolute positioning/.test(l)), `G90 lines ${JSON.stringify(raw.filter((l) => /G90/.test(l)))}`);
        must(bad, !gcodeLines(a.preview).some((l) => /^G91\b/.test(l)), 'a G91 line');
        return verdict(bad, "one 'G90 ; Set absolute positioning', no G91");
      });
      const checkRun = async (from, label) => {
        const { r, s } = await runAuthored(page, a.id, `HIL-MAIN-CONTROL-ABS-${label}`, { from });
        const peak = Math.max(...s.p);
        const end = s.p[s.n - 1];
        const through2 = s.p.some((x, i) => i > s.p.indexOf(peak) && near(x, 2, 0.02));
        const bad = [];
        must(bad, r.end === COMPLETE, `the firmware said '${r.end}'`);
        must(bad, near(peak, 5, 0.01), `peak Sample ${f3(peak)} (want 5.000)`);
        must(bad, through2, 'never passed Sample 2.000 after the peak');
        must(bad, near(end, -2.5, 0.01), `ended at Sample ${f3(end)} (want -2.500)`);
        return verdict(bad, `from Sample ${from}: peak ${f3(peak)}, through 2.000, end ${f3(end)} (move 2 and 3 run the same way, joined by look-ahead, so 2.000 is passed, not stopped at)`);
      };
      const ABS_WANT = 'the moves end at Sample 5.000, 2.000 and -2.500 within the In-Position Window (Machine M+5, M+2, M-2.5)';
      await runPart(L, 'HIL-CTRL-23', 'run from Sample 0', ABS_WANT, () => checkRun(0, 'from0'));
      await runPart(L, 'HIL-CTRL-23', 'run from Sample 3', `${ABS_WANT}, not offsets from Sample 3`, () => checkRun(3, 'from3'));

      // ── CTRL-26 sigmoid ──
      const defaults = await (async () => {
        await page.evaluate(async (store) => (await import(store)).useStore.getState().setUnsavedWork?.(null), STORE);
        await page.goto(`${APP_URL}#/about`);
        await page.goto(`${APP_URL}#/create`);
        await page.locator('.move-row').first().locator('select').first().selectOption('math');
        await rowField(page, 'Waveform').selectOption('sigmoid');
        await waitPageTime(page, 200);
        return page.evaluate(() => {
          const r = document.querySelector('.move-row');
          return [...r.querySelectorAll('label.field')].map((l) => ({
            label: [...l.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim(),
            value: l.querySelector('input')?.value ?? l.querySelector('select')?.value,
          }));
        });
      })();
      await L.part('HIL-CTRL-26', 'editor fields', () => {
        const bad = [];
        const labels = defaults.map((d) => d.label);
        must(bad, JSON.stringify(labels) === JSON.stringify(['Waveform', 'Position (mm)', 'Velocity (mm/s)', 'Acceleration (mm/s²)']), `fields ${JSON.stringify(labels)}`);
        const v = (l) => defaults.find((d) => d.label === l)?.value;
        must(bad, Number(v('Velocity (mm/s)')) === 5 && Number(v('Acceleration (mm/s²)')) === 50, `new sigmoid Velocity ${v('Velocity (mm/s)')}, Acceleration ${v('Acceleration (mm/s²)')}`);
        return verdict(bad, `${JSON.stringify(labels)}; a new sigmoid starts at 5 mm/s and 50 mm/s²`);
      });
      // Planned from Sample 0, where its run starts (runAuthored from: 0).
      const sg = await authorProfile(page, 'CC-SIG', [{ moves: [{ type: 'sigmoid', position: 10, velocity: 4, acceleration: 20 }] }], { startMm: 0 });
      await L.part('HIL-CTRL-26', 'preview', () => {
        const raw = rawLines(sg.preview);
        const i = raw.findIndex((l) => l.includes('; sigmoid to 10 mm at 4 mm/s, 20 mm/s2'));
        const bad = [];
        must(bad, i >= 0, `no sigmoid comment in ${JSON.stringify(raw.slice(0, 6))}`);
        const g1 = raw.slice(i + 1).filter((l) => /^G1 X/.test(l));
        const F = g1.map((l) => Number(/F([\d.]+)/.exec(l)?.[1]));
        const iMax = F.indexOf(Math.max(...F));
        must(bad, g1.length >= 5, `${g1.length} G1 segments`);
        must(bad, F.slice(0, iMax + 1).every((f, k) => k === 0 || f >= F[k - 1]) && F.slice(iMax).every((f, k) => k === 0 || f <= F[iMax + k - 1]), `F ${JSON.stringify(F)}`);
        must(bad, /^G1 X10 F/.test(g1[g1.length - 1] ?? ''), `last '${g1[g1.length - 1]}'`);
        return verdict(bad, `${g1.length} G1 segments, F rising to ${Math.max(...F)} then falling, ending '${g1[g1.length - 1]}'`);
      });
      await L.part('HIL-CTRL-26', 'plan time', () => {
        const total = Array.isArray(sg.time) ? sg.time[sg.time.length - 1] : sg.time;
        if (!near(total, 2.81, 0.02)) throw new Error(`plan ${total} s`);
        return `plan ${f2(total)} s`;
      });
      await runPart(L, 'HIL-CTRL-26', 'run', 'the carriage ends at Sample 10.000 with no stop between segments, at most 4.1 mm/s and about 20 mm/s²', async () => {
        const { r, s } = await runAuthored(page, sg.id, 'HIL-MAIN-CONTROL-ABS-sigmoid', { from: 0 });
        const { i0, i1 } = motionSpan(s, s.p, 0.005);
        const v = speeds(s, s.p, 0.08, 0.01, i0, i1);
        const vmax = Math.max(...v.map((x) => x.v));
        const inner = v.filter((x) => x.t > s.t[i0] + 0.35 && x.t < s.t[i1] - 0.35);
        const vmin = Math.min(...inner.map((x) => x.v));
        const acc = [];
        for (let k = 10; k < v.length - 10; k += 1) acc.push({ t: v[k].t, a: (v[k + 10].v - v[k - 10].v) / (v[k + 10].t - v[k - 10].t) });
        const amax = Math.max(...acc.map((x) => Math.abs(x.a)));
        const end = s.p[s.n - 1];
        const bad = [];
        must(bad, r.end === COMPLETE, `the firmware said '${r.end}'`);
        must(bad, near(end, 10, 0.01), `ended at Sample ${f3(end)}`);
        must(bad, vmax <= 4.1, `peak ${f2(vmax)} mm/s`);
        must(bad, vmin > 0.3, `slowed to ${f2(vmin)} mm/s between segments`);
        must(bad, amax <= 26, `acceleration up to ${f2(amax)} mm/s² (about 20 allowed)`);
        return verdict(bad, `ended ${f3(end)}, peak ${f2(vmax)} mm/s, never below ${f2(vmin)} mm/s mid-move, |a| <= ${f2(amax)} mm/s² (0.2 s window), took ${f2(s.t[i1] - s.t[i0])} s`);
      });
    },
    { samples: [S_OK] },
  );
}

/**
 * A recorded wave that starts at rest at `from`, timed by its setpoint (the carriage settling after the approach
 * is not wave): it starts at the last row of the setpoint's rest at `from` (unchanged for 50 ms or more, or since
 * the recording began, or else the last row on `from`) and ends
 * where the setpoint takes its final value; and its turning points.
 */
function waveShape(s, from) {
  const REST_S = 0.05;
  const iAt = s.sp.findIndex((x) => Math.abs(x - from) < 0.005);
  const iGoing = iAt < 0 ? -1 : s.sp.findIndex((x, i) => i > iAt && Math.abs(x - from) > 0.5);
  let iStart = -1;
  for (let i = iAt, runFrom = iAt; iGoing > 0 && i < iGoing; i += 1) {
    if (s.sp[i + 1] !== s.sp[i]) {
      if (runFrom === 0 || s.t[i] - s.t[runFrom] >= REST_S) iStart = i;
      runFrom = i + 1;
    }
  }
  // After a rest shorter than that, the wave starts where the setpoint last
  // sat on `from` (to under one count) before leaving it.
  if (iStart < 0 && iGoing > 0) iStart = s.sp.slice(0, iGoing).findLastIndex((x) => Math.abs(x - from) < 1e-4);
  let iEnd = s.n - 1;
  while (iEnd > Math.max(1, iStart) && s.sp[iEnd - 1] === s.sp[s.n - 1]) iEnd -= 1;
  const ex = extrema(s, s.p, 0.5, Math.max(0, iStart), iEnd);
  return { iStart, iEnd, ex, dur: iStart >= 0 ? s.t[iEnd] - s.t[iStart] : NaN };
}

async function wavesScenario(H) {
  await onBench(
    H,
    'HIL-MAIN-CONTROL-WAVES',
    {
      'HIL-CTRL-24': ['readout', 'preview', 'separate G123', 'run'],
      'HIL-CTRL-25': ['editor accepts -2', 'preview', 'run'],
      'HIL-CTRL-27': ['editor fields', 'readout', 'preview', 'run'],
    },
    async (page, L) => {
      await motionOn(page);
      await zeroLengthHere(page);
      // ── CTRL-24 ──
      const sn = await authorProfile(page, 'CC-SIN', [{ moves: [{ type: 'linear', position: 5, velocity: 5 }] }, { executions: 2, moves: [{ type: 'sine', amplitude: 2, frequency: 0.2 }] }]);
      await L.part('HIL-CTRL-24', 'readout', () => {
        const ro = sn.readouts[1]?.text;
        if (ro !== '~2.5 mm/s · 3 mm/s² peak · 5.00 s per cycle') throw new Error(`readout '${ro}'`);
        return `'${ro}'`;
      });
      await L.part('HIL-CTRL-24', 'preview', () => {
        const raw = rawLines(sn.preview);
        const g = gcodeLines(sn.preview);
        const g123 = raw.filter((l) => /^G123\b/.test(l));
        const bad = [];
        must(bad, g.some((l) => /^G1 X5 F/.test(l)), "no 'G1 X5 F…'");
        must(bad, g123.length === 1 && /^G123 A2 F0\.2 C2 W0\s*; sine A=2mm f=0\.2Hz x2 cycle\(s\)$/.test(g123[0]), `G123 lines ${JSON.stringify(g123)}`);
        must(bad, g.filter((l) => /^G1 /.test(l)).length === 1, `G1 lines ${JSON.stringify(g.filter((l) => /^G1 /.test(l)))}`);
        must(bad, !g.some((l) => /^G123\b.*\s[HLS][-\d.]/.test(l)), 'a G123 with H, L or S');
        return verdict(bad, `'${g123[0]}', one G1 (X5); the preview chart is a canvas and not read`);
      });
      await L.part('HIL-CTRL-24', 'separate G123', async () => {
        const two = await authorProfile(page, 'CC-SIN2', [{ moves: [{ type: 'linear', position: 5, velocity: 5 }] }, { executions: 2, moves: [{ type: 'sine', amplitude: 2, frequency: 0.2 }] }, { moves: [{ type: 'sine', amplitude: 2, frequency: 0.4 }] }], { save: false });
        const g123 = gcodeLines(two.preview).filter((l) => /^G123\b/.test(l));
        if (!(g123.length === 2 && /F0\.2 C2/.test(g123[0]) && /F0\.4 C1/.test(g123[1]))) throw new Error(`G123 lines ${JSON.stringify(g123)}`);
        return `${JSON.stringify(g123)}`;
      });
      await runPart(L, 'HIL-CTRL-24', 'run', 'from rest at Sample 5 the carriage rises to 9.0 and back to 5.0 twice in 10 s ±1% and ends at rest at 5 with Test Complete!', async () => {
        await page.evaluate(async (store) => (await import(store)).useStore.getState().setUnsavedWork?.(null), STORE);
        const { r, s } = await runAuthored(page, sn.id, 'HIL-MAIN-CONTROL-WAVES-sine', { from: 0 });
        const { iStart, ex, dur } = waveShape(s, 5);
        const crests = ex.filter((e) => e.kind === 'max');
        const troughs = ex.filter((e) => e.kind === 'min');
        const end = s.p[s.n - 1];
        const after = s.p.slice(Math.max(0, iStart));
        const bad = [];
        must(bad, r.end === COMPLETE, `the firmware said '${r.end}'`);
        must(bad, crests.length === 2 && crests.every((c) => near(c.v, 9, 0.02)), `crests ${JSON.stringify(crests.map((c) => f3(c.v)))}`);
        must(bad, troughs.length === 1 && near(troughs[0].v, 5, 0.02), `inner troughs ${JSON.stringify(troughs.map((c) => f3(c.v)))}`);
        must(bad, Math.min(...after) >= 5 - 0.01, `went to ${f3(Math.min(...after))} below 5`);
        must(bad, near(dur, 10, 0.1), `the wave took ${f2(dur)} s`);
        must(bad, near(end, 5, 0.01), `ended at ${f3(end)}`);
        return verdict(bad, `crests ${crests.map((c) => f3(c.v)).join('/')}, trough ${troughs.map((c) => f3(c.v)).join('/')}, min ${f3(Math.min(...after))}, ${f2(dur)} s, end ${f3(end)}, '${r.end}'`);
      });

      // ── CTRL-25 ──
      const ng = await authorProfile(page, 'CC-NEG', [{ moves: [{ type: 'linear', position: 10, velocity: 5 }] }, { executions: 2, moves: [{ type: 'sine', amplitude: -2, frequency: 0.2 }] }], {
        before: (p) => p.locator('.move-row').nth(1).locator('label.field').filter({ hasText: 'Amplitude (mm)' }).locator('input').inputValue(),
      });
      await L.part('HIL-CTRL-25', 'editor accepts -2', () => {
        const amp = ng.profile.sets[1].moves[0].moveParameters.amplitude;
        if (amp !== -2 || Number(ng.extra) !== -2) throw new Error(`field '${ng.extra}', saved amplitude ${amp}`);
        return `field '${ng.extra}', saved amplitude ${amp}`;
      });
      await L.part('HIL-CTRL-25', 'preview', () => {
        const g123 = gcodeLines(ng.preview).filter((l) => /^G123\b/.test(l));
        if (!(g123.length === 1 && /^G123 A-2 F0\.2 C2 W0\b/.test(g123[0]))) throw new Error(`G123 ${JSON.stringify(g123)}`);
        return `'${g123[0]}' (the preview chart is a canvas and not read)`;
      });
      await runPart(L, 'HIL-CTRL-25', 'run', 'the carriage falls first, swings between 10 and 6 for two 5 s cycles and ends at rest at 10 with Test Complete!', async () => {
        const { r, s } = await runAuthored(page, ng.id, 'HIL-MAIN-CONTROL-WAVES-neg', { from: 0 });
        const { iStart, ex } = waveShape(s, 10);
        const after = s.p.slice(Math.max(0, iStart));
        const troughs = ex.filter((e) => e.kind === 'min');
        const end = s.p[s.n - 1];
        const bad = [];
        must(bad, r.end === COMPLETE, `the firmware said '${r.end}'`);
        must(bad, ex[0]?.kind === 'min', `the first turn was a ${ex[0]?.kind}`);
        must(bad, troughs.length === 2 && troughs.every((t) => near(t.v, 6, 0.02)), `troughs ${JSON.stringify(troughs.map((t) => f3(t.v)))}`);
        must(bad, Math.max(...after) <= 10.01, `went to ${f3(Math.max(...after))} above 10`);
        must(bad, near(end, 10, 0.01), `ended at ${f3(end)}`);
        return verdict(bad, `falls first; troughs ${troughs.map((t) => f3(t.v)).join('/')}, max ${f3(Math.max(...after))}, end ${f3(end)}, '${r.end}'`);
      });

      // ── CTRL-27 ──
      const chirpDefaults = await (async () => {
        await page.evaluate(async (store) => (await import(store)).useStore.getState().setUnsavedWork?.(null), STORE);
        await page.goto(`${APP_URL}#/about`);
        await page.goto(`${APP_URL}#/create`);
        await page.locator('.move-row').first().locator('select').first().selectOption('math');
        await rowField(page, 'Waveform').selectOption('chirp');
        await waitPageTime(page, 200);
        return page.evaluate(() =>
          [...document.querySelector('.move-row').querySelectorAll('label.field')].map((l) => ({
            label: [...l.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim(),
            value: l.querySelector('input')?.value ?? l.querySelector('select')?.value,
          })),
        );
      })();
      await L.part('HIL-CTRL-27', 'editor fields', () => {
        const labels = chirpDefaults.map((d) => d.label);
        const v = (l) => Number(chirpDefaults.find((d) => d.label === l)?.value);
        const bad = [];
        must(bad, JSON.stringify(labels) === JSON.stringify(['Waveform', 'Amplitude (mm)', 'Start (Hz)', 'End (Hz)', 'Duration (s)']), `fields ${JSON.stringify(labels)}`);
        must(bad, v('Start (Hz)') === 0.1 && v('End (Hz)') === 1 && v('Duration (s)') === 30, `new chirp ${v('Start (Hz)')}, ${v('End (Hz)')}, ${v('Duration (s)')}`);
        return verdict(bad, `${JSON.stringify(labels)}; a new chirp starts at 0.1, 1 and 30`);
      });
      const ch = await authorProfile(page, 'CC-CHP', [{ moves: [{ type: 'chirp', amplitude: 1, start: 0.2, end: 0.5, duration: 8.57 }] }]);
      await L.part('HIL-CTRL-27', 'readout', () => {
        const ro = ch.readouts[0]?.text;
        if (ro !== '~3.1 mm/s · 10 mm/s² peak · 8.57 s · 3 cycles') throw new Error(`readout '${ro}'`);
        return `'${ro}'`;
      });
      await L.part('HIL-CTRL-27', 'preview', () => {
        const g = rawLines(ch.preview).filter((l) => /^G123\b/.test(l));
        if (!(g.length === 1 && g[0] === 'G123 A1 F0.2 C3 W0 E0.5 ; chirp A=1mm 0.2->0.5Hz, 3 cycle(s) in 8.571s')) throw new Error(`G123 ${JSON.stringify(g)}`);
        return `'${g[0]}'`;
      });
      await runPart(L, 'HIL-CTRL-27', 'run', 'the carriage rises from rest and runs 3 cycles in 8.57 s ±1%, each period shorter, ending at rest where it started', async () => {
        const { r, s } = await runAuthored(page, ch.id, 'HIL-MAIN-CONTROL-WAVES-chirp', { from: 0 });
        const p0 = s.p[0];
        const { ex, dur } = waveShape(s, p0);
        const crests = ex.filter((e) => e.kind === 'max');
        const troughs = ex.filter((e) => e.kind === 'min');
        const end = s.p[s.n - 1];
        const tc = crests.map((c) => s.t[c.i]);
        const periods = tc.slice(1).map((t, k) => t - tc[k]);
        const bad = [];
        must(bad, r.end === COMPLETE, `the firmware said '${r.end}'`);
        must(bad, ex[0]?.kind === 'max', 'did not rise first');
        must(bad, crests.length === 3 && troughs.length === 2, `${crests.length} crests, ${troughs.length} inner troughs`);
        must(bad, near(dur, 8.571, 0.086), `took ${f2(dur)} s`);
        must(bad, periods.length === 2 && periods[1] < periods[0], `crest-to-crest ${periods.map((x) => f2(x)).join(', ')} s`);
        must(bad, near(end, p0, 0.01), `ended at ${f3(end)} (started ${f3(p0)})`);
        return verdict(bad, `3 crests (${crests.map((c) => f3(c.v)).join('/')}), crest-to-crest ${periods.map((x) => f2(x)).join(' > ')} s, ${f2(dur)} s, end ${f3(end)}, '${r.end}'`);
      });
    },
    { samples: [S_OK] },
  );
}

// ════════════════════════════════════════════════════════════════════════
// VIEW: CTRL-30 31
// ════════════════════════════════════════════════════════════════════════

const VW = { name: 'CC-VW', moves: [lin(3, 5), lin(0, 5)] };

async function viewScenario(H) {
  await onBench(
    H,
    'HIL-MAIN-CONTROL-VIEW',
    {
      'HIL-CTRL-30': ['strip and Reset', 'drag zooms, Reset restores', 'double-click restores', 'Y fits the data', 'limit lines'],
      'HIL-CTRL-31': ['failed delete', 'progress until done'],
    },
    async (page, L) => {
      await motionOn(page);
      await zeroLengthHere(page);
      const r = await runToEnd(page, 'CC-F500', mid(VW), { endMs: 20_000 });
      if (!r.name) throw new Error(`the run did not start: '${r.said}'`);
      await settleRun(page);
      await downloadRun(page, r.name, 'HIL-MAIN-CONTROL-VIEW');
      await page.goto(`${APP_URL}#/runs`);
      await press(rowOf(page, r.name).first().getByRole('button', { name: 'View' }));
      await page.getByTestId('chart-position').waitFor({ timeout: DEVICE_WAIT_MS });
      await waitPageTime(page, 800);
      const plots = () =>
        page.evaluate(() =>
          (globalThis.__uplots ?? [])
            .filter((u) => u.root?.isConnected)
            .map((u) => ({
              id: u.root.closest('[data-testid]')?.getAttribute('data-testid') ?? null,
              x: [u.scales.x.min, u.scales.x.max],
              scales: Object.fromEntries(Object.entries(u.scales).filter(([k]) => k !== 'x').map(([k, v]) => [k, [v.min, v.max]])),
              data: u.series.map((s, i) => {
                const v = [...u.data[i]].filter(Number.isFinite);
                return { scale: s.scale ?? (i ? 'y' : 'x'), label: s.label, min: Math.min(...v), max: Math.max(...v), first: u.data[i][0], last: u.data[i][u.data[i].length - 1] };
              }),
            })),
        );
      const pos = page.getByTestId('chart-position');
      const reset = pos.getByTestId('chart-reset-zoom');
      const zoomBar = await page.evaluate(() =>
        [...document.querySelectorAll('.chart-zoom-bar')].map((b) => ({
          chart: b.closest('[data-testid]')?.getAttribute('data-testid') ?? null,
          text: (b.querySelector('span')?.textContent ?? '').trim(),
          dis: b.querySelector('button')?.disabled,
        })),
      );
      const before = await plots();
      await L.part('HIL-CTRL-30', 'strip and Reset', () => {
        const bad = [];
        must(bad, zoomBar.length >= 2 && zoomBar.every((b) => b.text === 'Drag across the chart to zoom. Double-click also resets.'), `strips ${JSON.stringify(zoomBar)}`);
        for (const b of zoomBar.filter((z) => z.dis !== true)) {
          const pl = before.find((x) => x.id === b.chart);
          const xd = pl?.data[0];
          bad.push(
            `${b.chart}: Reset zoom enabled before any zoom (x axis ${pl ? pl.x.map(f3).join('..') : '?'} vs the run's x ${xd ? `${f3(xd.min)}..${f3(xd.max)}, first ${f3(xd.first)}, last ${f3(xd.last)}` : '?'})`,
          );
        }
        must(bad, before.length >= 2, `HARNESS: ${before.length} chart instances captured`);
        return verdict(bad, `${zoomBar.length} charts with the strip; Reset disabled until zoomed`);
      });
      const posPlot = (ps) => ps.find((p) => p.id === 'chart-position') ?? ps[0];
      const drag = async () => {
        await pos.locator('.u-over').evaluate((el) => el.scrollIntoView({ block: 'center' }));
        await waitPageTime(page, 200);
        const box = await pos.locator('.u-over').boundingBox();
        await page.mouse.move(box.x + box.width * 0.25, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width * 0.55, box.y + box.height / 2, { steps: 8 });
        await page.mouse.up();
        await waitPageTime(page, 300);
        return box;
      };
      await L.part('HIL-CTRL-30', 'drag zooms, Reset restores', async () => {
        const x0 = posPlot(before).x;
        await drag();
        const z = posPlot(await plots()).x;
        const enabled = await reset.isEnabled();
        if (!enabled) throw new Error(`after a drag across 25%..55% of the position chart: x ${JSON.stringify(z)} of ${JSON.stringify(x0)}, Reset still disabled`);
        await reset.click();
        await waitPageTime(page, 300);
        const back = posPlot(await plots()).x;
        const dis = await reset.isDisabled();
        const bad = [];
        must(bad, z[1] - z[0] < (x0[1] - x0[0]) * 0.5, `x after the drag ${JSON.stringify(z)} of ${JSON.stringify(x0)}`);
        must(bad, enabled, 'Reset stayed disabled while zoomed');
        must(bad, near(back[0], x0[0], 1e-6) && near(back[1], x0[1], 1e-6) && dis, `after Reset x ${JSON.stringify(back)}, Reset ${dis ? 'disabled' : 'enabled'}`);
        return verdict(bad, `x ${x0.map(f2).join('..')} -> ${z.map(f2).join('..')} -> ${back.map(f2).join('..')}`);
      });
      await L.part('HIL-CTRL-30', 'double-click restores', async () => {
        const x0 = posPlot(before).x;
        const box = await drag();
        const z = posPlot(await plots()).x;
        if (!(z[1] - z[0] < (x0[1] - x0[0]) * 0.5)) throw new Error(`the drag did not zoom (x ${JSON.stringify(z)})`);
        await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
        await waitPageTime(page, 300);
        const back = posPlot(await plots()).x;
        if (!(near(back[0], x0[0], 1e-6) && near(back[1], x0[1], 1e-6))) throw new Error(`after the double-click x ${JSON.stringify(back)} of ${JSON.stringify(x0)}`);
        return 'double-click restored the whole run';
      });
      await L.part('HIL-CTRL-30', 'Y fits the data', () => {
        const bad = [];
        const notes = [];
        for (const p of before) {
          for (const [k, [lo, hi]] of Object.entries(p.scales)) {
            const ds = p.data.filter((d, i) => i > 0 && d.scale === k && Number.isFinite(d.min));
            if (!ds.length) continue;
            const mn = Math.min(...ds.map((d) => d.min));
            const mx = Math.max(...ds.map((d) => d.max));
            const span = mx - mn || 1;
            notes.push(`${p.id}.${k} data ${f3(mn)}..${f3(mx)} axis ${f3(lo)}..${f3(hi)}`);
            must(bad, near(lo, mn - 0.05 * span, 0.01 * span) && near(hi, mx + 0.05 * span, 0.01 * span), `${p.id}.${k}: data ${f3(mn)}..${f3(mx)}, axis ${f3(lo)}..${f3(hi)} (want 5% padding)`);
          }
        }
        return verdict(bad, notes.join('; '));
      });
      await L.part('HIL-CTRL-30', 'limit lines', async () => {
        const force = before.find((p) => p.id === 'chart-force');
        const hi = force ? Math.max(...Object.values(force.scales).map((s) => s[1])) : NaN;
        // A note means words about the line being off the chart, not the sample's Max force listed among its details.
        // A limit beyond the data is listed under its chart (data-testid limits-off-chart): 'Max Force 500 N: above the data'.
        const offChart = await page.evaluate(() => [...document.querySelectorAll('[data-testid="limits-off-chart"]')].map((e) => (e.textContent ?? '').trim()));
        const noted = offChart.some((t) => /Max Force 500( N)?: above the data/i.test(t));
        if (!(hi >= 500) && !noted) {
          throw new Error(
            `expected the sample's Max Force 500 N line drawn or noted; observed the force axis tops out at ${f3(hi)} N and ` +
              `limits-off-chart reads ${JSON.stringify(offChart)}`,
          );
        }
        return `force axis to ${f3(hi)} N${noted ? `, limits-off-chart ${JSON.stringify(offChart)}` : ''}`;
      });

      // ── CTRL-31 ──
      await page.goto(`${APP_URL}#/runs`);
      const row = rowOf(page, r.name).first();
      await L.part('HIL-CTRL-31', 'failed delete', async () => {
        await page.evaluate(() => {
          globalThis.__ccRemove ??= FileSystemDirectoryHandle.prototype.removeEntry;
          FileSystemDirectoryHandle.prototype.removeEntry = async function removeEntry() {
            throw new DOMException('HIL injected delete failure', 'NotAllowedError');
          };
        });
        const t0 = await pageNow(page);
        await press(row.getByRole('button', { name: 'Delete' }));
        await press(page.getByTestId('confirm-delete'));
        await waitPageTime(page, 1000);
        const open = await page.getByTestId('confirm-delete').count();
        const toasts = await toastsSince(page, t0);
        await page.evaluate(() => {
          FileSystemDirectoryHandle.prototype.removeEntry = globalThis.__ccRemove;
        });
        const listed = await rowOf(page, r.name).count();
        const files = `${(await runFileExists(page, `${r.name}.json`)) ? 'json' : ''} ${(await runFileExists(page, `${r.name}.csv`)) ? 'csv' : ''}`.trim();
        const bad = [];
        must(bad, open === 1, `the dialog closed as if deleted (row ${listed ? 'still listed' : 'gone'}, files left: '${files}')`);
        must(bad, toasts.some((x) => x.type === 'ERROR' && x.msg.startsWith(`Could not delete ${r.name}: `)), `toasts ${JSON.stringify(toasts)}`);
        return verdict(bad, `dialog stayed open; '${toasts.find((x) => x.type === 'ERROR')?.msg}'`);
      });
      await L.part('HIL-CTRL-31', 'progress until done', async () => {
        if (!(await page.getByTestId('confirm-delete').count())) {
          await press(row.getByRole('button', { name: 'Delete' }));
        }
        await page.evaluate(() => {
          const orig = globalThis.__ccRemove;
          FileSystemDirectoryHandle.prototype.removeEntry = async function removeEntry(...a) {
            await new Promise((res) => setTimeout(res, 1200));
            return orig.apply(this, a);
          };
        });
        const w = await page.evaluate(async () => {
          const btn = document.querySelector('[data-testid="confirm-delete"]');
          btn.click();
          const out = [];
          const t0 = performance.now();
          let poked = false;
          while (performance.now() - t0 < 4500) {
            const b = document.querySelector('[data-testid="confirm-delete"]');
            const cancel = b ? [...b.parentElement.querySelectorAll('button')].find((x) => (x.textContent ?? '').trim() === 'Cancel') : null;
            out.push({ t: Math.round(performance.now() - t0), open: Boolean(b), text: (b?.textContent ?? '').trim(), spin: b ? b.querySelectorAll('.spinner').length : 0, busy: b?.getAttribute('aria-busy'), cancelDis: cancel?.disabled ?? null });
            if (!poked && performance.now() - t0 > 300) {
              poked = true;
              document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
              window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
              const ov = document.querySelector('.modal-overlay');
              ov?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            }
            await new Promise((r2) => setTimeout(r2, 50));
          }
          return out;
        });
        await page.evaluate(() => {
          FileSystemDirectoryHandle.prototype.removeEntry = globalThis.__ccRemove;
        });
        const during = w.filter((x) => x.t > 50 && x.t < 1100);
        const closedAt = w.find((x) => !x.open)?.t ?? null;
        const json = await runFileExists(page, `${r.name}.json`);
        const csv = await runFileExists(page, `${r.name}.csv`);
        const rowGone = (await rowOf(page, r.name).count()) === 0;
        const bad = [];
        must(bad, during.length > 0 && during.every((x) => x.open && x.text === 'Deleting…' && x.spin > 0 && x.busy === 'true' && x.cancelDis === true), `during the delete ${JSON.stringify(during.slice(0, 3))}`);
        must(bad, closedAt !== null && closedAt >= 1100, `dialog closed at ${closedAt} ms (removal takes 2 x 1.2 s; Escape and the overlay at 300 ms)`);
        must(bad, !json && !csv && rowGone, `after: json ${json}, csv ${csv}, row ${rowGone ? 'gone' : 'still listed'}`);
        return verdict(bad, `'Deleting…' with a spinner and aria-busy, Cancel disabled, Escape and the overlay ignored; closed at ${closedAt} ms; files and row gone`);
      });
    },
    { samples: [S_F500], motions: [VW], uplot: true },
  );
}

// ════════════════════════════════════════════════════════════════════════
// BUSY: CTRL-17
// ════════════════════════════════════════════════════════════════════════

const LONG = { name: 'CC-LONG', moves: [lin(25, 3)] };

async function busyScenario(H) {
  await onBench(
    H,
    'HIL-MAIN-CONTROL-BUSY',
    { 'HIL-CTRL-17': ['prompt waits for the test', 'STOP reachable', 'Reboot now after the test'] },
    async (page, L) => {
      await motionOn(page);
      await zeroLengthHere(page);
      await selectProfiles(page, 's-CC-S', mid(LONG));
      await waitPageTime(page, 400);
      const r = await startRun(page);
      if (!r.name) throw new Error(`the run did not start: '${r.said}'`);
      await until(page, 'Test: running', async () => (await machineState(page))?.testRunning, 5000, 100);
      // The machine refuses a configuration write during a test (CFG-08), so the prompt is
      // opened as a write accepted before Run leaves it: a reboot still needed.
      await openSettings(page);
      await page.evaluate(async (store) => (await import(store)).useStore.setState({ rebootNeeded: true }), STORE);
      const text = await until(page, 'the Reboot needed prompt', () => promptText(page), 5000, 100).catch(() => null);
      const nowDis = await page.getByTestId('reboot-now').isDisabled().catch(() => null);
      await L.part('HIL-CTRL-17', 'prompt waits for the test', () => {
        const bad = [];
        must(bad, text?.includes('A test is running. Reboot once it has finished.'), `prompt '${text}'`);
        must(bad, nowDis === true, `Reboot now ${nowDis ? 'disabled' : 'enabled'}`);
        return verdict(bad, "'A test is running. Reboot once it has finished.', Reboot now disabled");
      });
      await L.part('HIL-CTRL-17', 'STOP reachable', async () => {
        const box = await page.getByTestId('estop').boundingBox();
        const cx = box.x + box.width / 2;
        const cy = box.y + box.height / 2;
        const hit = await page.evaluate(([x, y]) => {
          const e = document.elementFromPoint(x, y);
          return e?.closest('[data-testid="estop"]') ? 'estop' : (e?.outerHTML ?? 'nothing').slice(0, 80);
        }, [cx, cy]);
        const t0 = await pageNow(page);
        const p0 = (await liveSample(page)).machinePosition;
        await page.mouse.click(cx, cy);
        await waitPageTime(page, 1200);
        const toasts = await toastsSince(page, t0);
        const st = await machineState(page);
        const p1 = (await liveSample(page)).machinePosition;
        await waitPageTime(page, 500);
        const p2 = (await liveSample(page)).machinePosition;
        const stopped = toasts.some((x) => x.msg === 'Emergency stop — motion disabled.') && Math.abs(p2 - p1) < 0.01;
        if (!stopped) await storeCall(page, 'emergencyStop').catch(() => {});
        if (!stopped) {
          throw new Error(
            `BUG-29: expected the first real click on STOP to stop the test; observed the point under STOP is ${hit}, toasts ${JSON.stringify(toasts.map((x) => x.msg))}, ` +
              `the carriage still moving (${f3(p0)} -> ${f3(p1)} -> ${f3(p2)} mm), test ${st?.testRunning ? 'running' : 'idle'}; the prompt ${(await promptText(page)) ? 'still open' : 'closed'}`,
          );
        }
        return `the click stopped it (under STOP: ${hit})`;
      });
      await L.part('HIL-CTRL-17', 'Reboot now after the test', async () => {
        await until(page, 'the test to end', async () => !(await machineState(page))?.testRunning, 15_000, 200);
        await waitPageTime(page, 1200);
        await page.evaluate(async (store) => (await import(store)).useStore.setState({ rebootNeeded: true }), STORE);
        await page.getByTestId('reboot-now').waitFor({ timeout: 5000 });
        const en = await page.getByTestId('reboot-now').isEnabled();
        const t = await promptText(page);
        await H.dismissRebootPrompt(page);
        if (!en || /A test is running/.test(t ?? '')) throw new Error(`after the test Reboot now ${en ? 'enabled' : 'disabled'}, '${t}'`);
        return 'Reboot now enabled once the test ended';
      });
    },
    { samples: [S_OK], motions: [LONG] },
  );
}

// BUG2: CTRL-34 09
// ════════════════════════════════════════════════════════════════════════

const SHORT = { name: 'CC-SHORT', moves: [lin(5, 2), dwell(500), lin(0, 5)] };
/** A program that ends as it starts: a single 0 ms dwell (the shortest recording a run can make). */
const ZERO = { name: 'CC-ZERO', moves: [dwell(0)] };
const TEST_RUN_CMD = 2;

async function bug2Scenario(H) {
  await onBench(
    H,
    'HIL-MAIN-CONTROL-BUG2',
    {
      'HIL-CTRL-34': ['not reported finished'],
      'HIL-CTRL-09': ['no data: error with the reason', 'with data: downloaded'],
    },
    async (page, L) => {
      try {
        await motionOn(page);
        await zeroLengthHere(page);
        // A normal run with data first (CTRL-09's second half).
        const ok = await runToEnd(page, 'CC-S', mid(SHORT), { endMs: 20_000 });
        await settleRun(page);
        await L.part('HIL-CTRL-09', 'with data: downloaded', async () => {
          if (!ok.name) throw new Error(`the run did not start: '${ok.said}'`);
          const dl = await downloadRun(page, ok.name, 'HIL-MAIN-CONTROL-BUG2-ok');
          const rec = await runRecord(page, ok.name);
          const err = await rowOf(page, ok.name).first().getByTestId('run-error').count();
          const downloaded = await rowOf(page, ok.name).first().locator('.badge.downloaded').count();
          if (rec?.status !== 'completed' || !rec?.dataFilePath || !downloaded || rec?.errorMessage || err) {
            throw new Error(`record ${JSON.stringify({ status: rec?.status, dataFilePath: rec?.dataFilePath, errorMessage: rec?.errorMessage })}, downloaded badge ${downloaded}, run-error ${err}`);
          }
          return `run ${ok.name}: ${dl.series.n} rows, still 'completed' and now downloaded, no error message`;
        });

        // ── CTRL-34: a run the machine accepts but never starts ──
        // BUG-2 (the program file left open by a STOP mid-upload) no longer
        // reproduces, so the premise is made on the control port's socket: the
        // run's WRITE_TEST_RUN is held back from the machine and an ACK fed to
        // the app in its place. The app sees exactly what BUG-2 showed it: the
        // start accepted, the machine never RUNNING, and no message naming the run.
        await motionOn(page);
        await selectProfiles(page, 's-CC-S', mid(SHORT));
        await waitPageTime(page, 400);
        const p0 = (await liveSample(page)).machinePosition;
        await armAck(page, TEST_RUN_CMD);
        let r;
        try {
          r = await startRun(page);
          await startLive(page, 'b2');
          await waitPageTime(page, 5000);
        } finally {
          await disarmNack(page);
        }
        const held = await nackHit(page);
        const said = ((await page.getByTestId('run-status').textContent().catch(() => '')) ?? '').trim();
        const rec = r.name ? await runRecord(page, r.name) : null;
        const { rows } = await stopLive(page, 'b2');
        const peak = Math.max(...rows.map((x) => Math.abs(x[1] - p0)));
        await L.part('HIL-CTRL-34', 'not reported finished', () => {
          if (!held) throw new Error(`HARNESS: the run's WRITE_TEST_RUN was never seen on the control socket (run ${r.name}, runner '${r.said}')`);
          if (!r.name) throw new Error(`HARNESS: the run did not start: '${r.said}'`);
          if (peak > 0.05) throw new Error(`HARNESS: the carriage moved ${f3(peak)} mm though the machine never got TEST_RUN`);
          const finished = /finished/.test(said) || rec?.status === 'completed';
          if (finished) {
            throw new Error(
              `expected a run accepted but never started to be 'error' or 'running' with the stuck-run message; observed run ${r.name} ` +
                `(TEST_RUN ACKed, held back from the machine so it never ran; carriage within ${f3(peak)} mm) ` +
                `filed '${rec?.status}' with the runner '${said}' 5 s after the start`,
            );
          }
          return `run ${r.name}, TEST_RUN ACKed but never sent to the machine: record '${rec?.status}', runner '${said}' 5 s after the start`;
        });
        await safeOff(page);
        await waitPageTime(page, 1500);

        // ── CTRL-09: a run that recorded nothing ──
        // The shortest run: a single 0 ms dwell. If the machine still records
        // rows for it (the run's tail), no empty recording can be made here.
        await motionOn(page);
        const z = await runToEnd(page, 'CC-S', mid(ZERO), { endMs: 20_000 });
        await settleRun(page);
        const noData = async () => {
          if (!z.name) throw new Error(`the 0 ms dwell run did not start: '${z.said}'`);
          await page.goto(`${APP_URL}#/runs`);
          const row = rowOf(page, z.name).first();
          const t1 = await pageNow(page);
          await press(row.getByRole('button', { name: 'Download data' }));
          await row.locator('.badge.error, .badge.downloaded').first().waitFor({ timeout: 60_000 }).catch(() => null);
          await waitPageTime(page, 800);
          const badge = ((await row.locator('.badge').first().textContent()) ?? '').trim();
          const err = ((await row.getByTestId('run-error').textContent().catch(() => '')) ?? '').trim();
          const title = await row.locator('.badge').first().getAttribute('title');
          const toasts = await toastsSince(page, t1);
          const prog = ((await page.getByTestId('download-progress').textContent().catch(() => '')) ?? '').trim();
          const csv = await runFileExists(page, `${z.name}.csv`);
          const view = await row.getByRole('button', { name: 'View' }).count();
          const exp = await row.getByRole('button', { name: /Export CSV/ }).count();
          const again = await row.getByRole('button', { name: 'Download data' }).count();
          const REASON = 'The machine recorded no data for this run. The test most likely failed to start or stopped straight away.';
          const WANT =
            `Download data should end with the row 'error', '${REASON}' as run-error and badge title, the ERROR toast, '<name>: no data recorded', ` +
            'no CSV, no View/Export, and Download data still offered';
          if ((await row.locator('.badge.downloaded').count()) > 0 && csv) {
            const text = await page.evaluate(async ({ dir, name }) => {
              const root = await navigator.storage.getDirectory();
              const runs = await (await root.getDirectoryHandle(dir)).getDirectoryHandle('testRuns');
              return (await (await runs.getFileHandle(`${name}.csv`)).getFile()).text();
            }, { dir: OPFS_DIR, name: z.name });
            const lines = text.trim().split('\n').filter((l) => /^-?\d/.test(l));
            fileFor(`BUG2-${z.name}.csv`, text);
            if (lines.length > 0) {
              L.blocked('HIL-CTRL-09', 'no data: error with the reason',
                `no run with an empty recording can be made on this bench: the shortest run (a single 0 ms dwell, ${z.name}, '${z.end}') still recorded ` +
                  `${lines.length} rows and was filed 'downloaded'. Needs an empty recording on the card (a file truncated by hand, or a firmware test hook ` +
                  `that writes a 0-byte /sd/test/<id>); then ${WANT}`);
              return { blocked: true };
            }
          }
          const bad = [];
          must(bad, badge === 'error', `row '${badge}'`);
          must(bad, err === REASON && title === REASON, `run-error '${err}', badge title '${title}'`);
          must(bad, toasts.some((x) => x.type === 'ERROR' && x.msg.startsWith(`Test ${z.name}: The machine recorded no data for this run.`)), `toasts ${JSON.stringify(toasts.map((x) => `${x.type} ${x.msg}`))}`);
          must(bad, prog.includes(`${z.name}: no data recorded`), `download-progress '${prog}'`);
          must(bad, !csv && view === 0 && exp === 0 && again === 1, `csv ${csv}, View ${view}, Export ${exp}, Download data ${again}`);
          return { bad, note: `run ${z.name} (0 ms dwell, '${z.end}'): '${badge}', '${err}'` };
        };
        const ND = 'no data: error with the reason';
        try {
          const o = await noData();
          if (!o.blocked) {
            if (o.bad.length) L.fail('HIL-CTRL-09', ND, `${o.bad.join('; ')} [${o.note}]`);
            else L.ok('HIL-CTRL-09', ND, o.note);
          }
        } catch (e) {
          L.fail('HIL-CTRL-09', ND, msg(e));
        }
      } finally {
        await disarmNack(page);
        await safeOff(page);
        await H.reboot(page).catch((e) => console.log(`    reboot after BUG2: ${msg(e)}`));
      }
    },
    { samples: [S_OK], motions: [SHORT, ZERO] },
  );
}

export default function scenarios(H) {
  return [
    { id: 'HIL-MAIN-CONTROL-STATUS', name: 'Control: banner, locks while off, readouts and chart, the old #/live', run: () => statusScenario(H) },
    { id: 'HIL-MAIN-CONTROL-FAULT', name: 'Control: a fault in the banner, locking motion', run: () => faultScenario(H) },
    { id: 'HIL-MAIN-CONTROL-RESTRICT', name: 'Control: a restricted machine; the restricted-speed warning', run: () => restrictScenario(H) },
    { id: 'HIL-MAIN-CONTROL-RUNS', name: 'Control: a run from Control; its ending recorded on any page', run: () => runsScenario(H) },
    { id: 'HIL-MAIN-CONTROL-RUNS-2', name: 'Control: a run shorter than the poll; a reload mid-run', run: () => runs2Scenario(H) },
    { id: 'HIL-MAIN-CONTROL-LIMITS', name: "Control: the pre-run check and 'Run past the limits?'", run: () => limitsScenario(H) },
    { id: 'HIL-MAIN-CONTROL-ANYWAY', name: 'Control: what Run anyway runs', run: () => anywayScenario(H) },
    { id: 'HIL-MAIN-CONTROL-REBOOT', name: 'Control: Write, Reboot needed, Reboot now', run: () => rebootScenario(H) },
    { id: 'HIL-MAIN-CONTROL-EDIT', name: 'Control: editors, saves, old-format and malformed profiles, waveform readout', run: () => editScenario(H) },
    { id: 'HIL-MAIN-CONTROL-ABS', name: 'Control: absolute moves and the sigmoid from the editor', run: () => absScenario(H) },
    { id: 'HIL-MAIN-CONTROL-WAVES', name: 'Control: sine, negative sine and chirp from the editor', run: () => wavesScenario(H) },
    { id: 'HIL-MAIN-CONTROL-VIEW', name: 'Control: the run viewer zoom and the delete dialog', run: () => viewScenario(H) },
    { id: 'HIL-MAIN-CONTROL-BUSY', name: 'Control: the reboot prompt during a test and STOP', run: () => busyScenario(H) },
    { id: 'HIL-MAIN-CONTROL-BUG2', name: 'Control: a run accepted but never started; a download with no data', run: () => bug2Scenario(H) },
  ];
}
