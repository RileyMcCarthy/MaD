/* global window, document, performance, setTimeout, setInterval, clearInterval, MutationObserver */
/**
 * Helpers for HIL-MAIN-CAL (main-cal.mjs) and HIL-MAIN-LOADCELL
 * (main-loadcell.mjs): Settings' Motor calibration and Load cell calibration
 * panels on main (#347), read from the source:
 *
 *   - Config.tsx:72-116: 'Motor calibration' and 'Load cell calibration' are
 *     each a `.panel` with that h2, shown only while connected. Both take the
 *     SAVED profile from the store's `config`, which saveConfig replaces on the
 *     Write's ACK (useStore.ts:764-777), not at the machine's restart.
 *   - MotorCalibrationPanel.tsx: the panel's first `.row` holds 'Run check',
 *     its second 'Run motion calibration'; each hint is the `p.muted` after its
 *     row. The motion report is [data-testid=motion-result]: a 'stopped' badge
 *     line, tracking-summary, the 'Each move' table (first table), the
 *     acceleration-verdict and its table (second table), suggested-gains.
 *   - ForceZeroPanel.tsx / LoadCellSensitivityPanel.tsx: each is the div
 *     holding its h3 ('Zero and noise', 'Sensitivity from known weights');
 *     each read is ZERO_READ_MS (3 s) of liveSamplesSince (loadCellReading.ts).
 *
 * The verdict book (`ledger`) gives each behaviour exactly one verdict, fails a
 * check that raised page errors, and fails ids never reached.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_URL, DEVICE_WAIT_MS, press, waitPageTime } from '../fixtures.mjs';
import { calPanel, checkButton, configPanel, fieldIn, motionButton, motionHint } from './fw-cal-lib.mjs';

export const msgOf = (err) => (err instanceof Error ? err.message : String(err));
export const f = (n, d = 3) => (Number.isFinite(n) ? n.toFixed(d) : String(n));
export const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// ── Texts from the source ──

/** MotorCalibrationPanel.tsx:234-243, OUTCOME/STOPPED texts, AccelSection. */
export const CAL_T = {
  checkFirst: 'Run the drive and encoder check first: this moves closed loop on the steps/mm saved on the machine.',
  notSaved:
    'The check passed on steps/mm the machine has not saved. Write them to the device, restart the machine, and run the check again.',
  enableHint: 'Enable motion to run it.',
  stoppedDisabled: 'Stopped: motion was disabled.',
  notJudged: 'Not judged: the run stopped before the end of the test program.',
  stoppedGains: 'None: the run stopped before the end of the test program.',
  run: 'Run check',
  motion: 'Run motion calibration',
};

/** ForceZeroPanel.tsx, LoadCellSensitivityPanel.tsx, loadCellReading.ts, forceZero.ts, forceSensitivity.ts. */
export const LC_T = {
  testRunning: 'Not read: a test is running.',
  used: 'Entered in Machine configuration. Write to device and restart the machine for it to take effect.',
  needsLoadCell:
    "The machine's saved profile needs Load Cell Capacity and Load Cell Sensitivity to turn force back into the bridge signal. Enter them from the load cell's datasheet and Write to device first.",
  gravity: 'Gravity must be greater than zero.',
  faint: (kg) =>
    `The ${kg} kg weight moved the reading by under 50 mN. Check it is hanging from the load cell, and that capacity and sensitivity are entered.`,
};

export const ENC = 'Encoder (step/mm)';
export const SERVO = 'Servo (step/mm)';
export const CAP = 'Load Cell Capacity (N)';
export const SENS = 'Load Cell Sensitivity (mV/V)';
export const ZERO = 'Load Cell Zero Balance (mV/V)';
export const PMAX = 'Position Max (mm)';
export const VMAX = 'Velocity Max (mm/s)';
export const AMAX = 'Acceleration Max (mm/s^2)';

/** The bench profile the runner restored; throws when it is not the one the arithmetic assumes. */
export function benchProfile(H, want) {
  const bench = H.machine().config;
  if (!bench || typeof bench !== 'object') throw new Error('HARNESS: the runner has no bench profile (HIL preflight did not run)');
  const off = Object.entries(want).filter(([k, v]) => bench[k] !== v);
  if (off.length) throw new Error(`HARNESS: the bench profile is not the one this module assumes: ${off.map(([k]) => `${k}=${bench[k]}`).join(', ')}`);
  return { ...bench };
}

// ── Verdicts ──

/**
 * A verdict book over H.verdicts: exactly one verdict per id of `ids`; page
 * errors raised during a check fail it; `finish` fails every id not reached,
 * settles, and rethrows a crash.
 */
export function ledger(H, scenario, ids, errors) {
  const v = H.verdicts(scenario);
  const given = new Set();
  const mark = (id) => {
    if (!ids.includes(id)) throw new Error(`${scenario} does not cover ${id}`);
    if (given.has(id)) throw new Error(`${scenario} gave ${id} a second verdict`);
    given.add(id);
  };
  return {
    async check(id, fn) {
      mark(id);
      const before = errors.length;
      return v.check(id, async () => {
        const out = await fn();
        if (errors.length > before) throw new Error(`page errors: ${errors.slice(before).join('; ')}`);
        return out;
      });
    },
    fail(id, note) {
      mark(id);
      v.fail(id, note);
    },
    blocked(id, note) {
      mark(id);
      v.blocked(id, note);
    },
    benchLimit(id, note) {
      mark(id);
      v.benchLimit(id, note);
    },
    given: (id) => given.has(id),
    finish(crash) {
      for (const id of ids) {
        if (!given.has(id)) {
          given.add(id);
          v.fail(id, `not reached: ${crash ? msgOf(crash) : 'the scenario ended before this check'}`);
        }
      }
      try {
        v.settle();
      } catch (failed) {
        if (crash) throw new Error(`${msgOf(crash)} | ${failed.message}`);
        throw failed;
      }
      if (crash) throw crash;
    },
  };
}

/** Collects facts and failures for one behaviour, then turns them into its verdict. */
export function claim() {
  const misses = [];
  const facts = [];
  return {
    fact: (s) => facts.push(s),
    expect(ok, what) {
      if (!ok) misses.push(what);
      return ok;
    },
    misses,
    facts,
    /** Throws with the misses (then the facts) when any; else returns the facts as the PASS note. */
    settle(prefix = '') {
      const tail = facts.length ? ` [${facts.join('; ')}]` : '';
      if (misses.length) throw new Error(`${prefix}${misses.join(' | ')}${tail}`);
      return `${prefix}${facts.join('; ')}`;
    },
  };
}

// ── The store and the app log ──

export const storeState = (page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const s = useStore.getState();
    const st = s.machineState;
    return {
      connection: s.connection,
      motion: st?.motionEnabled ?? null,
      running: st?.testRunning ?? null,
      fault: st?.faultedReason ?? null,
      rebootNeeded: s.rebootNeeded,
      config: s.config,
    };
  });

/** Motion on or off through the store (what Control's button calls); waits until the polled state agrees. */
export async function setMotion(page, on, { timeoutMs = 5000 } = {}) {
  const ok = await page.evaluate(async (on) => {
    const { useStore } = await import('/src/store/useStore.ts');
    return (await useStore.getState().setMotionEnabled(on)).outcome === 'accepted';
  }, on);
  const t0 = Date.now();
  for (;;) {
    const st = await storeState(page);
    if (st.motion === on) return ok;
    if (Date.now() - t0 > timeoutMs) throw new Error(`motion never read ${on ? 'enabled' : 'disabled'} (ack ${ok}, state ${JSON.stringify({ motion: st.motion, fault: st.fault })})`);
    await waitPageTime(page, 100);
  }
}

/** Motion off, best effort, for finally blocks. */
export async function motionOffQuiet(page) {
  if (!page) return;
  await page
    .evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      if (useStore.getState().connection === 'connected') await useStore.getState().setMotionEnabled(false);
    })
    .catch(() => {});
}

export const wallNow = (page) => page.evaluate(() => Date.now());

/** The app's merged log entries. */
export const logEntries = (page) => page.evaluate(() => globalThis.__madLog?.snapshot()?.entries ?? []);

/** Entries at or after wall `since` (and before `until`), by category/tag, message prefix optional. */
export const logBetween = (entries, since, until, cat, tag, msg) =>
  entries.filter(
    (e) =>
      e.t >= since &&
      (until === null || until === undefined || e.t <= until) &&
      e.cat === cat &&
      (tag === undefined || e.tag === tag) &&
      (msg === undefined || String(e.msg ?? '').startsWith(msg)),
  );

/** WRITE_MANUAL_MOVE frames sent in a window. */
export const manualMoveTx = (entries, since, until = null) => logBetween(entries, since, until, 'proto', 'tx', 'WRITE_MANUAL_MOVE');
/** Closed-loop jogs (the motion calibration's moves, deviceClient.manualMove) started in a window. */
export const closedLoopOps = (entries, since, until = null) =>
  logBetween(entries, since, until, 'proto', 'op-start').filter((e) => e.msg === 'manualMove');
/** WRITE_MACHINE_CONFIGURATION frames sent in a window. */
export const configTx = (entries, since, until = null) =>
  logBetween(entries, since, until, 'proto', 'tx', 'WRITE_MACHINE_CONFIGURATION');

// ── Settings ──

/** Settings freshly mounted (through Control), the unsaved guard dropped first. */
export async function freshSettings(page) {
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    useStore.getState().setUnsavedWork(null);
  });
  await page.goto(`${APP_URL}#/control`);
  await page.getByText(/Motion: (enabled|disabled)/).waitFor({ timeout: DEVICE_WAIT_MS });
  await page.goto(`${APP_URL}#/settings`);
  await checkButton(page).waitFor({ timeout: DEVICE_WAIT_MS });
  await fieldIn(configPanel(page), ENC).waitFor({ timeout: DEVICE_WAIT_MS });
  await zeroButton(page).waitFor({ timeout: DEVICE_WAIT_MS });
}

/** Type a Machine configuration field (a `label.field` in the config panel) and leave it. */
export async function typeConfig(page, label, value) {
  const input = fieldIn(configPanel(page), label);
  await input.fill(String(value));
  await input.blur();
  await waitPageTime(page, 150);
}

/** The Machine configuration field's text. */
export const configValue = (page, label) => fieldIn(configPanel(page), label).inputValue();

/**
 * Press Write to device and wait for the store's verdict on THIS press
 * (saveConfig logs the write's outcome: 'accepted', 'refused', 'unanswered' or 'withheld'). Returns { ok, pressWall, ackWall, text }.
 * The Reboot needed prompt is left for the caller.
 */
export async function pressWrite(page, { timeoutMs = DEVICE_WAIT_MS } = {}) {
  const pressWall = await wallNow(page);
  await press(page.getByTestId('save-machine-config'));
  const t0 = Date.now();
  for (;;) {
    const hits = logBetween(await logEntries(page), pressWall, null, 'store', 'saveConfig').filter((e) => ['accepted', 'refused', 'unanswered', 'withheld'].includes(e.msg));
    if (hits.length) {
      const ok = hits[0].msg === 'accepted';
      const msg = page.locator(ok ? 'p.save-ok' : 'p.run-error');
      await msg.first().waitFor({ timeout: 5000 }).catch(() => {});
      const text = (await msg.count()) ? norm(await msg.first().textContent()) : null;
      return { ok, pressWall, ackWall: hits[0].t, text };
    }
    if (Date.now() - t0 > timeoutMs) throw new Error('Write to device: the store never logged a saveConfig outcome');
    await waitPageTime(page, 50);
  }
}

// ── Motor calibration ──

/** The motion calibration button as it reads now. */
export async function motionState(page) {
  const b = motionButton(page);
  const n = await b.count();
  return {
    text: n ? norm(await b.textContent()) : '(absent)',
    disabled: n ? await b.isDisabled() : null,
    hint: await motionHint(page),
  };
}

/** The check card's text and its drive lag (s; null when not shown). */
export async function checkCard(page) {
  const c = calPanel(page).getByTestId('calibration-result');
  if (!(await c.count())) return { text: null, badge: null, lagS: null };
  const text = norm(await c.textContent());
  const badge = norm(await c.locator('.badge').first().textContent());
  const m = /drive lag (-?[\d.]+) ms/.exec(text);
  return { text, badge, lagS: m ? Number(m[1]) / 1000 : null };
}

/** The calibration-warning paragraph, parsed. */
export async function calWarning(page) {
  const w = calPanel(page).getByTestId('calibration-warning');
  if (!(await w.count())) return { text: null };
  const text = norm(await w.textContent());
  const m = /moves up to ([\d.]+) mm below and ([\d.]+) mm above where the carriage is now, at up to ([\d.]+) mm\/s and ([\d.]+) mm\/s²/.exec(text);
  return { text, belowMm: m ? Number(m[1]) : NaN, aboveMm: m ? Number(m[2]) : NaN, vmax: m ? Number(m[3]) : NaN, amax: m ? Number(m[4]) : NaN };
}

/**
 * Start the in-page recorder: every 10 ms the latest live sample and the
 * store's machine state; on every DOM change the two calibration buttons'
 * texts and disabled states; and the live clock at the start (to read the
 * live buffer's exact samples back). Times are ms since the start.
 */
export async function startRec(page) {
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const lb = await import('/src/store/liveBuffer.ts');
    window.__ncRec?.stop?.();
    const rec = { t0: performance.now(), wall0: Date.now(), live0: lb.liveClockSeconds(), rows: [], ui: [], marks: [] };
    const now = () => performance.now() - rec.t0;
    const buttons = () => {
      const h = [...document.querySelectorAll('h2')].find((e) => (e.textContent ?? '').trim() === 'Motor calibration');
      const rows = h ? [...h.closest('.panel').querySelectorAll('.row')] : [];
      return [rows[0]?.querySelector('button.primary') ?? null, rows[1]?.querySelector('button.primary') ?? null];
    };
    let last = '';
    const scan = () => {
      const [c, m] = buttons();
      const st = {
        check: c ? (c.textContent ?? '').trim() : null,
        checkDisabled: c ? c.disabled : null,
        motion: m ? (m.textContent ?? '').trim() : null,
        motionDisabled: m ? m.disabled : null,
      };
      const key = JSON.stringify(st);
      if (key !== last) {
        last = key;
        rec.ui.push({ t: now(), wall: Date.now(), ...st });
      }
    };
    const obs = new MutationObserver(scan);
    obs.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['disabled'] });
    scan();
    const timer = setInterval(() => {
      const s = lb.latestLiveSample();
      const st = useStore.getState().machineState;
      rec.rows.push({
        t: now(),
        pos: s ? s.machinePosition : null,
        cmd: s ? s.machineCommanded : null,
        set: s ? s.machineSetpoint : null,
        motion: st?.motionEnabled ?? null,
        fault: st?.faultedReason ?? null,
        running: st?.testRunning ?? null,
      });
      if (rec.rows.length > 40000) rec.rows.shift();
    }, 10);
    rec.mark = (what) => rec.marks.push({ t: now(), wall: Date.now(), what });
    rec.stop = () => {
      clearInterval(timer);
      obs.disconnect();
      scan();
    };
    window.__ncRec = rec;
  });
}

/** Mark a moment in the recorder: returns { t, wall }. */
export const markRec = (page, what) =>
  page.evaluate((what) => {
    const r = window.__ncRec;
    if (!r) return { t: null, wall: Date.now() };
    r.mark(what);
    return r.marks[r.marks.length - 1];
  }, what);

/** Stop the recorder: { rows, ui, marks, samples (live, t in recorder ms) }. */
export function stopRec(page) {
  return page.evaluate(async () => {
    const lb = await import('/src/store/liveBuffer.ts');
    const r = window.__ncRec;
    if (!r) return { rows: [], ui: [], marks: [], samples: [] };
    r.stop();
    window.__ncRec = null;
    const samples = lb.liveSamplesSince(r.live0).map((s) => ({
      t: (s.t - r.live0) * 1000,
      pos: s.machinePosition,
      cmd: s.machineCommanded,
      set: s.machineSetpoint,
      force: s.machineForce,
    }));
    return { rows: r.rows, ui: r.ui, marks: r.marks, samples, wall0: r.wall0 };
  });
}

/** The motion calibration report as shown. */
export function readMotionResult(page) {
  return page.evaluate(() => {
    const el = document.querySelector('[data-testid="motion-result"]');
    if (!el) return null;
    const n = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
    const tables = [...el.querySelectorAll('table')];
    const rowsOf = (t) => (t ? [...t.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => n(td.textContent))) : []);
    const byId = (id) => {
      const x = el.querySelector(`[data-testid="${id}"]`);
      return x ? n(x.textContent) : null;
    };
    const stoppedP = [...el.querySelectorAll('p')].find((p) => n(p.querySelector('.badge')?.textContent) === 'stopped');
    const firstBadge = el.querySelector('.badge');
    return {
      text: n(el.textContent),
      failed: firstBadge && firstBadge.parentElement === el ? n(el.textContent) : null,
      stopped: stoppedP ? n(stoppedP.textContent) : null,
      summary: byId('tracking-summary'),
      gains: byId('suggested-gains'),
      verdict: byId('acceleration-verdict'),
      verdictBadge: n(el.querySelector('[data-testid="acceleration-verdict"] .badge')?.textContent) || null,
      moves: rowsOf(tables[0]),
      accel: rowsOf(tables[1]),
    };
  });
}

/**
 * Press 'Run motion calibration' (it must be enabled) and wait for its report.
 *   during: { text, afterMs, act(page) } — once the button has read `text`,
 *           wait `afterMs` (page time) and run `act`.
 * Returns { result, rec, act: { t, wall } | null, pressWall }.
 */
export async function runMotionCal(page, { during = null, timeoutMs = 150_000, tailMs = 1500 } = {}) {
  const b = motionButton(page);
  const st = await motionState(page);
  if (st.text !== CAL_T.motion || st.disabled) throw new Error(`'Run motion calibration' is not available (${JSON.stringify(st)})`);
  await startRec(page);
  const pressWall = await wallNow(page);
  await press(b);
  // The press clears the last report and the button shows the progress.
  await page.waitForFunction((run) => window.__ncRec?.ui.some((u) => u.motion !== run), CAL_T.motion, { timeout: 10_000, polling: 20 });
  let act = null;
  let endedBefore = null;
  if (during) {
    // The label to act at, or the run ending first (a fault, a refused move).
    const seen = await page.waitForFunction(
      ({ t, run }) => {
        const r = window.__ncRec;
        if (r?.ui.some((u) => u.motion === t)) return 'reached';
        const last = r?.ui[r.ui.length - 1];
        return last && last.motion === run && document.querySelector('[data-testid="motion-result"]') ? 'ended' : false;
      },
      { t: during.text, run: CAL_T.motion },
      { timeout: 90_000, polling: 10 },
    );
    if ((await seen.jsonValue()) === 'reached') {
      await waitPageTime(page, during.afterMs);
      act = await markRec(page, `act at ${during.text}`);
      await during.act(page);
    } else {
      endedBefore = during.text;
    }
  }
  await page.waitForFunction(
    (run) => {
      const r = window.__ncRec;
      const last = r?.ui[r.ui.length - 1];
      return Boolean(document.querySelector('[data-testid="motion-result"]')) && last && last.motion === run;
    },
    CAL_T.motion,
    { timeout: timeoutMs, polling: 50 },
  );
  await waitPageTime(page, tailMs);
  const result = await readMotionResult(page);
  const rec = await stopRec(page);
  return { result, rec, act, endedBefore, pressWall };
}

/** FaultedReason's names (src/domain), for notes. */
export const faultNames = (page) =>
  page.evaluate(async () => {
    const d = await import('/src/domain/index.ts');
    const e = d.FaultedReason ?? {};
    return Object.fromEntries(Object.entries(e).filter(([, v]) => typeof v === 'number').map(([k, v]) => [v, k]));
  });

/** Keep a run's recording as e2e/artifacts/<name>.json (for a finding read after the browser is gone). */
export function keepRun(name, data) {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'artifacts');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name.replace(/[^a-z0-9_.-]/gi, '_')}.json`);
  writeFileSync(file, JSON.stringify(data));
  return file;
}

/**
 * Press 'Run check' (it must be enabled, with no report on the panel from
 * this mount unless `allowReport`) and wait for its report.
 * Returns { card, rec, pressWall }.
 */
export async function runCheckRec(page, { timeoutMs = 90_000, tailMs = 600 } = {}) {
  const b = checkButton(page);
  await until(page, "'Run check' enabled", async () => norm(await b.textContent()) === CAL_T.run && !(await b.isDisabled()), 20_000);
  await startRec(page);
  const pressWall = await wallNow(page);
  await press(b);
  await page.waitForFunction((run) => window.__ncRec?.ui.some((u) => u.check !== run), CAL_T.run, { timeout: 10_000, polling: 20 });
  await page.waitForFunction(
    (run) => {
      const r = window.__ncRec;
      const last = r?.ui[r.ui.length - 1];
      return Boolean(document.querySelector('[data-testid="calibration-result"]')) && last && last.check === run;
    },
    CAL_T.run,
    { timeout: timeoutMs, polling: 50 },
  );
  await waitPageTime(page, tailMs);
  const card = await checkCard(page);
  const rec = await stopRec(page);
  return { card, rec, pressWall };
}

/**
 * While the check ran (from its press to its button's return), was the motion
 * button ever enabled? Returns { enabledDuring: [...states], after }.
 */
export function motionDuringCheck(rec) {
  const i0 = rec.ui.findIndex((u) => u.check !== CAL_T.run);
  let i1 = rec.ui.length - 1;
  for (let i = rec.ui.length - 1; i > i0; i--) {
    if (rec.ui[i].check !== CAL_T.run) {
      i1 = i;
      break;
    }
  }
  const during = i0 < 0 ? [] : rec.ui.slice(i0, i1 + 1);
  return {
    seen: during.length,
    enabledDuring: during.filter((u) => u.motionDisabled === false).map((u) => `${u.check}/${u.motion}`),
    after: rec.ui[rec.ui.length - 1] ?? null,
  };
}

/** The labels the motion button showed, collapsed to their changes. */
export const motionTexts = (rec) => rec.ui.map((u) => u.motion).filter((t, i, all) => t !== null && (i === 0 || t !== all[i - 1]));

// ── Load cell calibration ──

export const loadPanel = (page) =>
  page.locator('.panel').filter({ has: page.getByRole('heading', { name: 'Load cell calibration', exact: true }) });
/** ForceZeroPanel's root (the div holding its h3). */
export const zeroDiv = (page) => loadPanel(page).locator('xpath=.//h3[normalize-space()="Zero and noise"]/..');
/** LoadCellSensitivityPanel's root. */
export const sensDiv = (page) => loadPanel(page).locator('xpath=.//h3[normalize-space()="Sensitivity from known weights"]/..');
export const zeroButton = (page) => zeroDiv(page).locator(':scope > .row button.primary').first();
export const useZeroButton = (page) => zeroDiv(page).getByRole('button', { name: 'Use this zero', exact: true });
export const zeroResult = (page) => zeroDiv(page).getByTestId('zero-result');
export const unloadedButton = (page) => sensDiv(page).locator(':scope > .row').first().locator('button').first();
export const weightButton = (page) => sensDiv(page).locator(':scope > .row').first().locator('button.primary');
export const massInput = (page) => sensDiv(page).locator('label.field', { hasText: 'Mass (kg)' }).locator('input');
export const gravityInput = (page) => sensDiv(page).locator('label.field', { hasText: 'Gravity' }).locator('input');

/** The muted reasons each load-cell step shows (planZero's refusal). */
export async function loadCellReasons(page) {
  const zero = zeroDiv(page).locator(':scope > p.muted');
  const sens = sensDiv(page).locator(':scope > p.muted');
  const texts = async (l) => {
    const out = [];
    for (let i = 0; i < (await l.count()); i++) out.push(norm(await l.nth(i).textContent()));
    return out;
  };
  return { zero: await texts(zero), sens: await texts(sens) };
}

/** Parse 'X mN' / 'X N' (forceText) to newtons. */
export function forceOf(text) {
  const m = /(-?[\d.]+) (mN|N)\b/.exec(String(text ?? ''));
  if (!m) return NaN;
  return m[2] === 'mN' ? Number(m[1]) / 1000 : Number(m[1]);
}

/** Mean, sample σ (n−1), spread of a list of forces. */
export function stats(xs) {
  const n = xs.length;
  if (!n) return { n: 0, mean: NaN, sd: NaN, p2p: NaN };
  const mean = xs.reduce((a, x) => a + x, 0) / n;
  const sd = n > 1 ? Math.sqrt(xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1)) : 0;
  return { n, mean, sd, p2p: Math.max(...xs) - Math.min(...xs) };
}

/** The Machine Force over the next `ms` from the live buffer: stats in N. */
export async function forceOver(page, ms = 3000) {
  const xs = await page.evaluate(async (ms) => {
    const lb = await import('/src/store/liveBuffer.ts');
    const t0 = lb.liveClockSeconds();
    await new Promise((r) => setTimeout(r, ms));
    return lb.liveSamplesSince(t0).map((s) => s.machineForce);
  }, ms);
  if (xs.length < 20) throw new Error(`only ${xs.length} live force samples in ${ms} ms`);
  return stats(xs);
}

/**
 * Arm a capture-phase click hook on the next press of `which` ('zero' |
 * 'unloaded' | 'weight'): it notes the live clock in the same dispatch as the
 * panel's own (so it sees the same samples), and after ZERO_READ_MS of its own
 * the samples it saw. Read back with `readHook` once the panel has answered.
 */
export async function armReadHook(page) {
  await page.evaluate(async () => {
    const lb = await import('/src/store/liveBuffer.ts');
    window.__lcHook?.off?.();
    const hook = { armed: true, t0: null, wall: null, mine: null, uiTexts: [] };
    const onClick = (e) => {
      const b = e.target?.closest?.('button');
      if (!hook.armed || !b) return;
      const text = (b.textContent ?? '').trim();
      if (!/^(Read zero|1\. Read unloaded|Read unloaded again|2\. Read with weight)$/.test(text)) return;
      hook.armed = false;
      hook.button = text;
      hook.t0 = lb.liveClockSeconds();
      hook.wall = Date.now();
      hook.perf = performance.now();
      setTimeout(() => {
        hook.mine = lb.liveSamplesSince(hook.t0).map((s) => s.machineForce);
        hook.mineAt = performance.now() - hook.perf;
      }, 3000);
    };
    document.addEventListener('click', onClick, true);
    // When 'Reading…' shows and goes (the button text), relative to the click.
    let last = null;
    const obs = new MutationObserver(() => {
      const reading = [...document.querySelectorAll('button')].some((b) => (b.textContent ?? '').trim() === 'Reading…');
      if (reading !== last) {
        last = reading;
        hook.uiTexts.push({ t: hook.perf === undefined ? null : performance.now() - hook.perf, reading });
      }
    });
    obs.observe(document.body, { subtree: true, childList: true, characterData: true });
    hook.off = () => {
      document.removeEventListener('click', onClick, true);
      obs.disconnect();
    };
    window.__lcHook = hook;
  });
}

/** What the hook saw: { t0, wall, mine (forces in its own 3 s), all (forces since t0 now), readingMs }. */
export function readHook(page) {
  return page.evaluate(async () => {
    const lb = await import('/src/store/liveBuffer.ts');
    const h = window.__lcHook;
    if (!h || h.t0 === null) return null;
    h.off();
    const on = h.uiTexts.find((u) => u.reading && u.t !== null);
    const off = h.uiTexts.find((u) => !u.reading && u.t !== null && on && u.t > on.t);
    return {
      button: h.button,
      t0: h.t0,
      wall: h.wall,
      mine: h.mine,
      mineAt: h.mineAt,
      all: lb.liveSamplesSince(h.t0).map((s) => s.machineForce),
      readingMs: on && off ? off.t - on.t : null,
      readingFromClickMs: off ? off.t : null,
    };
  });
}

/** Press a load-cell read button and wait until it is back from 'Reading…'. */
export async function pressRead(page, button, { timeoutMs = 15_000 } = {}) {
  await press(button);
  const t0 = Date.now();
  // The text goes to 'Reading…' and back (or straight back on a refusal).
  for (;;) {
    const reading = await page.evaluate(() =>
      [...document.querySelectorAll('button')].some((b) => (b.textContent ?? '').trim() === 'Reading…'),
    );
    if (!reading && Date.now() - t0 > 150) return;
    if (Date.now() - t0 > timeoutMs) throw new Error('a load-cell read never finished');
    await waitPageTime(page, 50);
  }
}

/** The zero-result card, parsed. */
export async function readZeroResult(page) {
  const r = zeroResult(page);
  if (!(await r.count())) return null;
  const text = norm(await r.textContent());
  const badge = norm(await r.locator('.badge').first().textContent());
  const zb = r.getByTestId('zero-balance');
  const zn = r.getByTestId('zero-noise');
  const balanceText = (await zb.count()) ? norm(await zb.textContent()) : null;
  const noiseText = (await zn.count()) ? norm(await zn.textContent()) : null;
  const zm = /^(-?[\d.]+) mV\/V$/.exec(balanceText ?? '');
  const saved = /\(saved (-?[\d.]+); unloaded it read (-?[\d.]+ m?N)\)/.exec(text);
  const nm = /^Noise ±(-?[\d.]+ m?N) \(one standard deviation; ([\d.]+) nV\/V, ([\d.]+)% of capacity\) · spread (-?[\d.]+ m?N) over (\d+) readings$/.exec(noiseText ?? '');
  return {
    text,
    badge,
    balanceText,
    noiseText,
    zero: zm ? Number(zm[1]) : NaN,
    savedZero: saved ? Number(saved[1]) : NaN,
    offsetN: saved ? forceOf(saved[2]) : NaN,
    offsetText: saved ? saved[2] : null,
    noiseN: nm ? forceOf(nm[1]) : NaN,
    noiseNvV: nm ? Number(nm[2]) : NaN,
    noisePct: nm ? Number(nm[3]) : NaN,
    spreadN: nm ? forceOf(nm[4]) : NaN,
    samples: nm ? Number(nm[5]) : NaN,
  };
}

/** forceText (loadCellReading.ts): N to 1 mN, in mN below 1 N. */
export function forceText(n) {
  const num = (v, d) => Number(v.toFixed(d)).toString();
  return Math.abs(n) < 1 ? `${num(n * 1000, 1)} mN` : `${num(n, 3)} N`;
}

/** Wait, in page time, until `fn()` is truthy. */
export async function until(page, what, fn, timeoutMs = DEVICE_WAIT_MS, every = 100) {
  const t0 = Date.now();
  let last;
  for (;;) {
    last = await fn();
    if (last) return last;
    if (Date.now() - t0 > timeoutMs) throw new Error(`${what} never held within ${timeoutMs} ms`);
    await waitPageTime(page, every);
  }
}

/** Settings → the Motor calibration panel's motion hint/lock; also re-exported for the modules. */
export { calPanel, checkButton, configPanel, fieldIn, motionButton };
