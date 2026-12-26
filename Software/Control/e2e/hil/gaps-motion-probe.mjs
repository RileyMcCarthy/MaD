/* global setInterval, clearInterval, setTimeout, performance, document, window, location */
/**
 * In-page instruments for HIL-GAPS-MOTION (e2e/hil/gaps-motion.mjs).
 *
 * One recorder per page (`window.__gm`), installed once per document. While
 * it runs it polls every 4 ms and keeps:
 *   rows    every new live sample (`__madLive.latest()`, full precision) as
 *           [Date.now() ms, t s (the sample's own page time), position,
 *            setpoint, commanded, machine force, sample force, sample position]
 *   states  every machineState the store received (one per 1 Hz poll), with
 *           Date.now()
 *   frames  every change of what Live shows: the four badges with their
 *           titles, the motion button (text, disabled, title), the readouts
 *   clicks  every button or link clicked, with Date.now()
 * Date.now() is the clock the app's log (__madLog, main thread and worker)
 * stamps its entries with, so a write's ack and the badge it changed compare
 * directly.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { press, awaitResponding, waitPageTime, APP_URL, DEVICE_WAIT_MS } from '../fixtures.mjs';

/** Install the recorder on this document (idempotent). */
export async function ensureProbe(page) {
  await page.evaluate(async () => {
    if (window.__gm) return;
    const { useStore } = await import('/src/store/useStore.ts');
    const { FAULT_HINTS, RESTRICTION_HINTS } = await import('/src/domain/stateLabels.ts');
    const txt = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const snap = () => {
      const out = { route: location.hash, badges: {}, titles: {}, faultError: null, button: null, readouts: {} };
      for (const b of document.querySelectorAll('span.badge')) {
        const m = txt(b).match(/^(Motion|Test|Fault|Restriction): (.*)$/);
        if (!m) continue;
        out.badges[m[1]] = m[2];
        out.titles[m[1]] = b.getAttribute('title');
        if (m[1] === 'Fault') out.faultError = b.classList.contains('error');
      }
      const panel = [...document.querySelectorAll('.panel')].find((p) => txt(p.querySelector('h2')) === 'Controls');
      // The first button of Live's Controls panel is the motion toggle (Live.tsx).
      const btn = panel?.querySelector('button');
      if (btn) out.button = { text: txt(btn), disabled: btn.disabled, title: btn.getAttribute('title') };
      for (const r of document.querySelectorAll('.readout')) {
        out.readouts[txt(r.querySelector('.label'))] = txt(r.querySelector('.value'));
      }
      const st = useStore.getState().machineState;
      out.state = st ? { ...st } : null;
      return out;
    };
    const rec = { rows: [], frames: [], states: [], clicks: [], lastT: -1, lastFrame: '', lastState: undefined, timer: 0, n: 0 };
    const tick = () => {
      const now = Date.now();
      const s = globalThis.__madLive?.latest();
      if (s && s.t !== rec.lastT) {
        rec.lastT = s.t;
        rec.rows.push([now, s.t, s.machinePosition, s.machineSetpoint, s.machineCommanded, s.machineForce, s.sampleForce, s.samplePosition]);
      }
      const st = useStore.getState().machineState;
      if (st !== rec.lastState) {
        rec.lastState = st;
        rec.states.push([now, st ? { ...st } : null]);
      }
      if (rec.n++ % 3 === 0) {
        const f = snap();
        const key = JSON.stringify([f.route, f.badges, f.titles, f.faultError, f.button, f.readouts['Machine Setpoint']]);
        if (key !== rec.lastFrame) {
          rec.lastFrame = key;
          delete f.state;
          rec.frames.push([now, f]);
        }
      }
    };
    const onClick = (e) => {
      const el = e.target?.closest?.('button, a');
      if (el) rec.clicks.push([Date.now(), txt(el), el.getAttribute('data-testid')]);
    };
    window.__gm = {
      snap,
      hints: { fault: FAULT_HINTS, restriction: RESTRICTION_HINTS },
      start() {
        clearInterval(rec.timer);
        Object.assign(rec, { rows: [], frames: [], states: [], clicks: [], lastT: -1, lastFrame: '', lastState: undefined, n: 0 });
        document.removeEventListener('click', onClick, true);
        document.addEventListener('click', onClick, true);
        tick();
        rec.timer = setInterval(tick, 4);
      },
      stop() {
        tick();
        clearInterval(rec.timer);
        rec.timer = 0;
        document.removeEventListener('click', onClick, true);
        return { rows: rec.rows, frames: rec.frames, states: rec.states, clicks: rec.clicks };
      },
      /** The clicks so far, without stopping. */
      clicks: () => rec.clicks.slice(),
    };
  });
}

/** What Live shows right now, and the store's machine state. */
export async function snap(page) {
  await ensureProbe(page);
  return page.evaluate(() => window.__gm.snap());
}

/** The app's own hint texts (src/domain/stateLabels.ts), by enum number. */
export async function hints(page) {
  await ensureProbe(page);
  return page.evaluate(() => window.__gm.hints);
}

export async function recStart(page) {
  await ensureProbe(page);
  await page.evaluate(() => window.__gm.start());
}

export async function recStop(page) {
  return page.evaluate(() => window.__gm.stop());
}

/** Date.now() on the page: the app log's clock. */
export const pageNow = (page) => page.evaluate(() => Date.now());

/** The newest live sample at full precision. */
export async function latest(page) {
  const s = await page.evaluate(() => globalThis.__madLive?.latest() ?? null);
  if (!s) throw new Error('no live sample (the dev build exposes __madLive)');
  return s;
}

/** The app log's entries stamped at or after `t` (Date.now() ms). */
export async function logSince(H, page, t) {
  return (await H.appLogEntries(page)).filter((e) => e.t >= t);
}

/** The first `proto/tx` of command `name` at or after `t`, and the ack or nack that answered it. */
export function writeReply(entries, name, t = 0) {
  const tx = entries.find((e) => e.cat === 'proto' && e.tag === 'tx' && e.t >= t && String(e.msg ?? '').startsWith(name));
  if (!tx) return { tx: null, reply: null };
  const reply = entries.find(
    (e) => e.cat === 'proto' && (e.tag === 'ack' || e.tag === 'nack') && e.t >= tx.t && String(e.msg ?? '').startsWith(name),
  );
  return { tx, reply };
}

/**
 * Wait, in the page, for a commanded move to finish: its setpoint changes
 * from `setWas` (the command registered), the commanded trajectory reaches
 * the setpoint, and the encoder then holds within one count for `stableMs`.
 * Where the encoder stopped is NOT part of the wait: that is what the caller
 * asserts. `cnt` is one encoder count in mm.
 */
export async function settle(page, { setWas, cnt, timeoutMs = 30_000, stableMs = 400 }) {
  const out = await page.evaluate(
    async ({ setWas, cnt, timeoutMs, stableMs }) => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const L = () => globalThis.__madLive?.latest();
      const t0 = performance.now();
      let registered = setWas === null || setWas === undefined;
      while (!registered && performance.now() - t0 < 5000) {
        const s = L();
        if (s && Math.abs(s.machineSetpoint - setWas) > 0.5 * cnt) registered = true;
        else await sleep(5);
      }
      let anchor = null;
      let anchorAt = 0;
      let lastT = -1;
      while (performance.now() - t0 < timeoutMs) {
        const s = L();
        if (s && s.t !== lastT) {
          lastT = s.t;
          const onTarget = Math.abs(s.machineCommanded - s.machineSetpoint) < 0.5 * cnt;
          if (!onTarget) anchor = null;
          else if (anchor === null || Math.abs(s.machinePosition - anchor) > 1.01 * cnt) {
            anchor = s.machinePosition;
            anchorAt = performance.now();
          } else if (performance.now() - anchorAt >= stableMs) {
            return { ok: true, registered, ms: performance.now() - t0, s };
          }
        }
        await sleep(5);
      }
      return { ok: false, registered, ms: performance.now() - t0, s: L() };
    },
    { setWas, cnt, timeoutMs, stableMs },
  );
  if (!out.ok) {
    const s = out.s;
    throw new Error(
      `the move never settled in ${Math.round(out.ms)} ms (setpoint ${out.registered ? 'changed' : 'never changed'}; ` +
        `last position ${s?.machinePosition}, commanded ${s?.machineCommanded}, setpoint ${s?.machineSetpoint})`,
    );
  }
  return out.s;
}

/** Fill Live's Jog (mm) and Speed (mm/s) fields. */
export async function setJog(page, mm, speed) {
  await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').fill(String(mm));
  await page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input').fill(String(speed));
}

export const jogButton = (page, up) => page.getByRole('button', { name: up ? '+ Jog up' : '− Jog down', exact: true });

/**
 * Jog `mm` (signed) at `speed` from Live with the real buttons, recording
 * the whole move, and wait for it to settle. Returns the sample before, the
 * sample after, the recording and the click time.
 */
export async function jog(page, mm, speed, cnt, { holdMs = 0, timeoutMs } = {}) {
  await setJog(page, Math.abs(mm), speed);
  const before = await latest(page);
  await recStart(page);
  await press(jogButton(page, mm > 0));
  const after = await settle(page, { setWas: before.machineSetpoint, cnt, timeoutMs });
  if (holdMs > 0) await waitPageTime(page, holdMs);
  const rec = await recStop(page);
  const click = rec.clicks.find((c) => /Jog (up|down)/.test(c[1]));
  return { before, after, rec, tClick: click ? click[0] : rec.rows[0]?.[0] ?? 0 };
}

/**
 * Jog `mm` at `speed` and record `ms` from the click without waiting for it
 * to finish (a move the machine is expected to stop by itself).
 */
export async function tracedJog(page, mm, speed, ms) {
  await setJog(page, Math.abs(mm), speed);
  const before = await latest(page);
  await recStart(page);
  await press(jogButton(page, mm > 0));
  await waitPageTime(page, ms);
  const rec = await recStop(page);
  const click = rec.clicks.find((c) => /Jog (up|down)/.test(c[1]));
  return { before, rec, tClick: click ? click[0] : rec.rows[0]?.[0] ?? 0 };
}

/**
 * Connect through the Connect screen with the recorder running, and open
 * Live the moment Connect is pressed, so everything Live shows from the
 * press on is recorded (the press itself is in `clicks`). Records `windowMs`
 * from the press. Opening the port pulses DTR, which reboots the P2.
 */
export async function connectWatching(page, { windowMs = 4000 } = {}) {
  // Live first, so its code-split chunk is loaded before the window opens.
  await page.goto(`${APP_URL}#/live`);
  await page.getByText('Connect a device to see live data.').waitFor({ timeout: DEVICE_WAIT_MS });
  await page.goto(`${APP_URL}#/connect`);
  await recStart(page);
  await press(page.getByTestId('connect-device'));
  await page.evaluate(() => {
    const a = [...document.querySelectorAll('nav.nav a')].find((x) => (x.textContent ?? '').trim() === 'Live');
    if (a) a.click();
    else location.hash = '#/live';
  });
  await page.locator('.dot.connected').waitFor({ timeout: 10_000 });
  await awaitResponding(page);
  const clicks = await page.evaluate(() => window.__gm.clicks());
  const press0 = clicks.find((c) => c[2] === 'connect-device');
  if (!press0) throw new Error('the Connect press was not seen by the recorder');
  const t0 = press0[0];
  // Keep recording until the window has run from the press.
  const left = windowMs - ((await pageNow(page)) - t0);
  if (left > 0) await waitPageTime(page, left);
  return { t0, ...(await recStop(page)) };
}

/**
 * Keep recordings with the scenario's artifacts
 * (e2e/artifacts/<scenario>.samples.json, { label: rows }), so a figure a
 * check reports can be read back after the browser is gone.
 */
export function sampleKeeper(scenario) {
  const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'artifacts', `${scenario}.samples.json`);
  const kept = {};
  return (label, rows) => {
    kept[label] = rows;
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(kept));
    } catch {
      /* diagnostics only */
    }
  };
}

/**
 * Fit one end of a trapezoidal move to live samples: the time the ramp
 * starts (or ends) and its acceleration, by least squares over the ramp AND
 * the cruise next to it, so a few jittered arrival times cannot set the
 * answer alone. `pts` are [t s, distance from the ramp's still end mm]
 * (for the end of a move, the distance still to go, with t running
 * forward); `F` is the cruise speed. Returns { t0, a, rms, rmsStep }, where
 * rmsStep is how well a velocity STEP (no ramp) at the best time fits.
 */
export function fitRamp(pts, F, { end = false } = {}) {
  // Model for the start: 0 before t0, a(t-t0)^2/2 for F/a, then the cruise line.
  const model = (t, t0, a) => {
    const tau = end ? t0 - t : t - t0;
    if (tau <= 0) return 0;
    const tr = F / a;
    return tau < tr ? 0.5 * a * tau * tau : F * tau - (F * F) / (2 * a);
  };
  const sse = (t0, a) => pts.reduce((s, [t, x]) => s + (x - model(t, t0, a)) ** 2, 0);
  const ts = pts.map(([t]) => t);
  const lo = Math.min(...ts);
  const hi = Math.max(...ts);
  const bestT0 = (a) => {
    let best = { t0: lo, e: Infinity };
    for (let t0 = lo; t0 <= hi; t0 += 0.0005) {
      const e = sse(t0, a);
      if (e < best.e) best = { t0, e };
    }
    // refine
    for (let t0 = best.t0 - 0.0005; t0 <= best.t0 + 0.0005; t0 += 0.00005) {
      const e = sse(t0, a);
      if (e < best.e) best = { t0, e };
    }
    return best;
  };
  let best = { a: NaN, t0: NaN, e: Infinity };
  for (let a = 5; a <= 400; a *= 1.02) {
    const b = bestT0(a);
    if (b.e < best.e) best = { a, t0: b.t0, e: b.e };
  }
  for (let a = best.a / 1.02; a <= best.a * 1.02; a *= 1.001) {
    const b = bestT0(a);
    if (b.e < best.e) best = { a, t0: b.t0, e: b.e };
  }
  const step = bestT0(1e7);
  return { t0: best.t0, a: best.a, rms: Math.sqrt(best.e / pts.length), rmsStep: Math.sqrt(step.e / pts.length), n: pts.length };
}

// ── Maths ──

/** Least-squares slope and intercept of y on x. */
export function linfit(points) {
  const n = points.length;
  let sx = 0;
  let sy = 0;
  for (const [x, y] of points) {
    sx += x;
    sy += y;
  }
  const mx = sx / n;
  const my = sy / n;
  let num = 0;
  let den = 0;
  for (const [x, y] of points) {
    num += (x - mx) * (y - my);
    den += (x - mx) ** 2;
  }
  const slope = num / den;
  return { slope, intercept: my - slope * mx, n };
}

export const spread = (xs) => (xs.length ? Math.max(...xs) - Math.min(...xs) : NaN);
export const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
export const std = (xs) => {
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
};
export const fmt = (n, d = 3) => (Number.isFinite(n) ? n.toFixed(d) : String(n));
