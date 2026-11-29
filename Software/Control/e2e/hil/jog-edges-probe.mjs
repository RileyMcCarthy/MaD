/* global document, performance, setTimeout, console */
/**
 * Helpers for HIL-JOG-EDGES (e2e/hil/jog-edges.mjs): the Live jog controls
 * pressed in the page, the live stream read at full precision, the app's
 * toasts and its log, and the profile tricks (write, reboot, read back).
 *
 * Marks are the page's `Date.now()`: the base of the app log's `t` on both
 * threads (src/diagnostics/log.ts, EPOCH_MS), and of the toast recorder here.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_URL, DEVICE_WAIT_MS, connectToSil, press, waitPageTime } from '../fixtures.mjs';
import { inPosition, readProfile, writeProfile, profileDiff } from '../hil-profile.mjs';

export const JOG_UP = '+ Jog up';
export const JOG_DOWN = '− Jog down';
export const WARN_INVALID = 'Enter a valid jog distance and a speed greater than 0.';
export const JOG_REFUSED = 'Jog was rejected by the machine.';
export const PRESETS = ['0.1 mm', '1 mm', '5 mm', '10 mm'];

export const msg = (e) => (e instanceof Error ? e.message : String(e));
export const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : String(x));
export const f4 = (x) => (Number.isFinite(x) ? x.toFixed(4) : String(x));

/**
 * The machine's scale from a display-keyed profile: an encoder count in mm,
 * and the servo's In-Position Window in counts (inPosition, hil-profile.mjs).
 */
export function scale(cfg) {
  const enc = Number(cfg?.['Encoder (step/mm)']);
  if (!(enc > 0)) throw new Error(`no encoder steps/mm in the profile (${JSON.stringify(cfg)})`);
  const countMm = 1 / enc;
  return {
    enc,
    countMm,
    window: inPosition(cfg).counts,
    vmax: Number(cfg['Velocity Max (mm/s)']),
    counts: (mm) => mm / countMm,
    c1: (mm) => `${(mm / countMm).toFixed(1)} counts`,
  };
}

/**
 * A verdict book that gives every behaviour exactly one verdict: a second one
 * for the same id is a harness bug, and `finish` records FAIL for any
 * behaviour the scenario never reached, with why.
 */
export function book(v, scenario, ids) {
  const done = new Set();
  const take = (id) => {
    if (!ids.includes(id)) throw new Error(`${scenario}: ${id} is not this scenario's`);
    if (done.has(id)) throw new Error(`${scenario}: ${id} already has a verdict`);
    done.add(id);
  };
  return {
    async check(id, fn) {
      take(id);
      return v.check(id, fn);
    },
    fail(id, note) {
      take(id);
      v.fail(id, note);
    },
    blocked(id, note) {
      take(id);
      v.blocked(id, note);
    },
    benchLimit(id, note) {
      take(id);
      v.benchLimit(id, note);
    },
    finish(err) {
      for (const id of ids) {
        if (!done.has(id)) {
          done.add(id);
          v.fail(id, `not reached: ${err ? msg(err) : 'the scenario ended early'}`);
        }
      }
    },
  };
}

/** Keep labelled live-sample rows in e2e/artifacts/<scenario>.samples.json, for reading a verdict back. */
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

// ── The page ──

/** The page's Date.now(): the app log's time base. */
export const pageNow = (page) => page.evaluate(() => Date.now());

/** The newest live sample at full precision (src/store/liveBuffer.ts). */
export async function latest(page) {
  const s = await page.evaluate(() => globalThis.__madLive?.latest() ?? null);
  if (!s) throw new Error('no live sample (the dev build exposes __madLive)');
  return s;
}

/** Seconds on the live buffer's clock (the `t` its samples carry). */
export const liveClock = (page) =>
  page.evaluate(async () => (await import('/src/store/liveBuffer.ts')).liveClockSeconds());

/** Every live sample since `t` (live clock s): [t, machine position, machine setpoint, commanded, sample position]. */
export const samplesSince = (page, t) =>
  page.evaluate(async (since) => {
    const lb = await import('/src/store/liveBuffer.ts');
    return lb
      .liveSamplesSince(since)
      .map((s) => [s.t, s.machinePosition, s.machineSetpoint, s.machineCommanded, s.samplePosition]);
  }, t);

/** The Live screen's state badges, as { Motion, Test, Fault, Restriction }. */
export const badges = (page) =>
  page.evaluate(() => {
    const out = {};
    for (const b of document.querySelectorAll('.badge')) {
      const t = (b.textContent ?? '').replace(/\s+/g, ' ').trim();
      const m = t.match(/^(Motion|Test|Fault|Restriction): (.*)$/);
      if (m) out[m[1]] = m[2];
    }
    return out;
  });

/** Record every toast the store raises from now on (idempotent; survives hash navigation). */
export async function recordToasts(page) {
  await page.evaluate(async () => {
    if (globalThis.__jogEdgeToasts) return;
    const { useStore } = await import('/src/store/useStore.ts');
    const seen = new Set();
    const list = [];
    globalThis.__jogEdgeToasts = list;
    const take = (s) => {
      for (const n of s.notifications) {
        if (seen.has(n.id)) continue;
        seen.add(n.id);
        list.push({ type: n.Type, msg: n.Message, t: Date.now() });
      }
    };
    take(useStore.getState());
    useStore.subscribe(take);
  });
}

/** How many toasts were recorded so far (a mark for `toastsFrom`). */
export const toastMark = (page) => page.evaluate(() => (globalThis.__jogEdgeToasts ?? []).length);
/** The toasts recorded after `mark`. */
export const toastsFrom = (page, mark) => page.evaluate((m) => (globalThis.__jogEdgeToasts ?? []).slice(m), mark);

/** Dismiss every toast on screen, as a user clicking each would. */
export const dismissToasts = (page) =>
  page.evaluate(() => {
    for (const t of document.querySelectorAll('[data-testid="toast-dismiss"]')) t.click();
  });

/**
 * Click a button in the page `times` times, `gapMs` apart: one by its exact
 * text, or a CSS selector in brackets ('[data-testid="estop"]'). In-page, so
 * a burst is as fast as a person's, and a toast over the button cannot eat
 * the click. Refuses a missing or disabled button. Returns each click's
 * page Date.now().
 */
export function clickButton(page, text, { times = 1, gapMs = 0 } = {}) {
  return page.evaluate(
    async ({ text, times, gapMs }) => {
      const txt = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
      const find = () =>
        text.startsWith('[')
          ? document.querySelector(text)
          : ([...document.querySelectorAll('button')].find((b) => txt(b) === text) ?? null);
      const at = [];
      for (let i = 0; i < times; i += 1) {
        if (i && gapMs) await new Promise((r) => setTimeout(r, gapMs));
        const b = find();
        if (!b) throw new Error(`no button ${JSON.stringify(text)}`);
        if (b.disabled) throw new Error(`button ${JSON.stringify(text)} is disabled`);
        b.click();
        at.push(Date.now());
      }
      return at;
    },
    { text, times, gapMs },
  );
}

/** Fill a Live number field and let it settle (blur), as tabbing out would. Returns the text it then shows. */
export async function setField(H, page, label, value) {
  const input = H.fieldInput(page, label).first();
  await input.fill(String(value));
  await input.blur();
  await waitPageTime(page, 60);
  return input.inputValue();
}

/** The jog presets: the Jog (mm) text and each preset's aria-pressed. */
export async function presetState(H, page) {
  const value = await H.fieldInput(page, 'Jog (mm)').first().inputValue();
  const pressed = await page.evaluate((names) => {
    const txt = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const group = document.querySelector('[role="group"][aria-label="Jog increment"]');
    const out = {};
    for (const n of names) {
      const b = [...(group?.querySelectorAll('button') ?? [])].find((x) => txt(x) === n);
      out[n] = b ? b.getAttribute('aria-pressed') : null;
    }
    return out;
  }, PRESETS);
  return { value, pressed };
}

/**
 * Wait in the page until `pred` holds on the newest live sample. `pred` is
 * one of a few named tests, so it can cross into the page:
 *   'arrived'  setpoint within tolSet of `setpoint` (when given), position
 *              within tolPos of the setpoint, and still (within tolStill)
 *              for stillMs
 *   'still'    position within tolStill of where it was for stillMs
 *   'moved'    position more than `by` from `from`
 *   'near'     `key` within `tol` of `value`
 * Resolves { ok, s, ms } (ok false at the timeout, with the last sample).
 */
export function awaitLive(page, pred, opts) {
  return page.evaluate(
    async ({ pred, o }) => {
      const t0 = performance.now();
      let ref = null;
      let since = 0;
      let last = null;
      while (performance.now() - t0 < o.timeoutMs) {
        const s = globalThis.__madLive?.latest();
        if (s) {
          last = s;
          const now = performance.now();
          if (pred === 'moved') {
            if (Math.abs(s.machinePosition - o.from) > o.by) return { ok: true, s, ms: now - t0 };
          } else if (pred === 'near') {
            if (Math.abs(s[o.key] - o.value) <= o.tol) return { ok: true, s, ms: now - t0 };
          } else {
            const gate =
              pred === 'still' ||
              ((o.setpoint === null || o.setpoint === undefined || Math.abs(s.machineSetpoint - o.setpoint) <= o.tolSet) &&
                Math.abs(s.machinePosition - s.machineSetpoint) <= o.tolPos);
            if (gate && ref !== null && Math.abs(s.machinePosition - ref) <= o.tolStill) {
              if (now - since >= o.stillMs) return { ok: true, s, ms: now - t0 };
            } else if (gate) {
              ref = s.machinePosition;
              since = now;
            } else {
              ref = null;
            }
          }
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      return { ok: false, s: last, ms: performance.now() - t0 };
    },
    { pred, o: opts },
  );
}

/** Wait until the axis has not moved more than `tolMm` for `stillMs`. */
export async function awaitStill(page, k, { stillMs = 400, timeoutMs = DEVICE_WAIT_MS, tolCounts = 1 } = {}) {
  const r = await awaitLive(page, 'still', { stillMs, timeoutMs, tolStill: tolCounts * k.countMm + 1e-6 });
  if (!r.ok) throw new Error(`the axis never came to rest within ${timeoutMs} ms (last ${f4(r.s?.machinePosition)} mm)`);
  return r.s;
}

/** Wait until the app shows Motion: <state> (the 1 Hz state poll). */
export async function awaitMotionBadge(page, state, timeoutMs = DEVICE_WAIT_MS) {
  await page.getByText(`Motion: ${state}`).waitFor({ timeout: timeoutMs });
}

/** STOP from the top bar, then wait for the machine to say Motion: disabled. */
export async function pressStop(page) {
  await clickButton(page, '[data-testid="estop"]');
  await awaitMotionBadge(page, 'disabled');
}

/** Best-effort STOP through the store (no UI needed): every exit path runs it. */
export async function safeStop(page) {
  try {
    await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      const s = useStore.getState();
      if (s.connection === 'connected') await s.emergencyStop();
    });
  } catch (err) {
    console.log(`    (safe stop: ${msg(err)})`);
  }
}

/**
 * Jog from Live: fill Jog (mm) with `jogText` and Speed with `speed`, press
 * `button`, and wait until the axis is parked on a setpoint `expectMm` from
 * where it started (the firmware jogs relative to the encoder, app_motion.c:
 * 333-341). Returns where it started and stopped, the samples, and the
 * move's commanded target.
 */
export async function jogMove(H, page, k, { jogText, speed, button, expectMm, timeoutMs = 30_000 }) {
  if (jogText !== undefined) await setField(H, page, 'Jog (mm)', jogText);
  if (speed !== undefined) await setField(H, page, 'Speed (mm/s)', speed);
  const s0 = await awaitStill(page, k);
  const t0 = await liveClock(page);
  const mark = await pageNow(page);
  await clickButton(page, button);
  const want = s0.machinePosition + expectMm;
  const r = await awaitLive(page, 'arrived', {
    setpoint: want,
    tolSet: 2 * k.countMm + 1e-6,
    tolPos: (k.window + 1) * k.countMm + 1e-6,
    tolStill: k.countMm + 1e-6,
    stillMs: 300,
    timeoutMs,
  });
  const rows = await samplesSince(page, t0 - 0.05);
  if (!r.ok) {
    throw new Error(
      `${button} ${jogText ?? ''} mm at ${speed ?? ''} mm/s from ${f4(s0.machinePosition)} mm never parked at ${f4(want)} mm ` +
        `within ${timeoutMs} ms (last position ${f4(r.s?.machinePosition)}, setpoint ${f4(r.s?.machineSetpoint)})`,
    );
  }
  return {
    p0: s0.machinePosition,
    p1: r.s.machinePosition,
    setpoint: r.s.machineSetpoint,
    moved: r.s.machinePosition - s0.machinePosition,
    rows,
    mark,
    t0,
  };
}

// ── The app's log ──

/**
 * The manualMove operations the worker started at or after page time `mark`
 * (src/device/DeviceSession.worker.ts:704-725, instrumentOp): per op its
 * WRITE_MANUAL_MOVE frames sent (G91, then G0) and the replies, in order.
 */
export async function manualOps(H, page, mark) {
  const entries = await H.appLogEntries(page);
  const ops = new Map();
  for (const e of entries) {
    if (e.cat === 'proto' && e.tag === 'op-start' && e.msg === 'manualMove' && e.t >= mark - 5) {
      ops.set(e.data?.op, { op: e.data?.op, t: e.t, tx: 0, replies: [], end: null });
    }
  }
  for (const e of entries) {
    if (e.cat !== 'proto') continue;
    const o = ops.get(e.data?.op);
    if (!o || e.t < o.t - 1) continue;
    const m = String(e.msg ?? '');
    if (e.tag === 'tx' && m.startsWith('WRITE_MANUAL_MOVE')) o.tx += 1;
    else if ((e.tag === 'ack' || e.tag === 'nack') && m.startsWith('WRITE_MANUAL_MOVE')) o.replies.push(e.tag);
    else if (e.tag === 'tx-failed') o.replies.push('tx-failed');
    else if (e.tag === 'op-end') o.end = e.data ?? {};
  }
  return [...ops.values()].sort((a, b) => a.op - b.op);
}

/** A manualMove op whose G0 (its second frame) the machine ACKed. */
export const g0Acked = (o) => o.tx === 2 && o.replies.length >= 2 && o.replies[0] === 'ack' && o.replies[1] === 'ack';
/** A manualMove op the machine (or the link) turned down. */
export const refused = (o) => o.replies.some((r) => r !== 'ack');

/** Wait until `n` manualMove ops since `mark` have ended. */
export async function awaitOpsEnded(H, page, mark, n, timeoutMs) {
  const t0 = Date.now();
  let ops = [];
  while (Date.now() - t0 < timeoutMs) {
    ops = await manualOps(H, page, mark);
    if (ops.filter((o) => o.end).length >= n) return ops;
    await waitPageTime(page, 200);
  }
  throw new Error(`only ${ops.filter((o) => o.end).length} of ${n} jogs finished on the worker within ${timeoutMs} ms`);
}

/** App log entries cat/tag at or after `mark`. */
export async function logSince(H, page, cat, tag, mark) {
  return (await H.appLogEntries(page)).filter((e) => e.cat === cat && e.tag === tag && e.t >= mark - 5);
}

/**
 * Wait until `quietMs` have passed since the last device error the app saw,
 * so the next one is not held back by the 5 s toast throttle
 * (src/store/useStore.ts:511-517).
 */
export async function awaitErrorQuiet(H, page, quietMs = 5300) {
  for (let i = 0; i < 40; i += 1) {
    const errs = (await H.appLogEntries(page)).filter((e) => e.cat === 'store' && e.tag === 'device-error');
    const last = errs.length ? Math.max(...errs.map((e) => e.t)) : -Infinity;
    const left = last + quietMs - (await pageNow(page));
    if (left <= 0) return;
    await waitPageTime(page, Math.min(left + 20, 6000));
  }
  throw new Error('device errors kept coming: the toast throttle never reopened');
}

// ── Speed from the live stream ──

/** Least-squares slope of position on time (mm/s), rows [t, p, ...]. */
export function slope(rows) {
  const n = rows.length;
  let st = 0;
  let sp = 0;
  for (const [t, p] of rows) {
    st += t;
    sp += p;
  }
  const mt = st / n;
  const mp = sp / n;
  let num = 0;
  let den = 0;
  for (const [t, p] of rows) {
    num += (t - mt) * (p - mp);
    den += (t - mt) ** 2;
  }
  return num / den;
}

/** Cruise speed of a move from p0 to p1: the straight-line fit over the middle 60 % of its travel. */
export function cruise(rows, p0, p1) {
  const d = p1 - p0;
  const mid = rows.filter(([, p]) => {
    const f = (p - p0) / d;
    return f >= 0.2 && f <= 0.8;
  });
  if (mid.length < 10) throw new Error(`only ${mid.length} live samples (of ${rows.length}) in the middle of a ${f3(d)} mm move`);
  return { mmS: Math.abs(slope(mid)), n: mid.length, spanS: mid[mid.length - 1][0] - mid[0][0] };
}

/**
 * How long a move from p0 to p1 took: from the last sample still within
 * `tol` of p0 to the first within `tol` of p1. Bracketing by samples
 * over-states it by up to a sample period at each end.
 */
export function moveSpan(rows, p0, p1, tol) {
  let iStart = -1;
  for (let i = 0; i < rows.length; i += 1) {
    if (Math.abs(rows[i][1] - p0) <= tol) iStart = i;
    else break;
  }
  const iEnd = rows.findIndex(([, p], i) => i > iStart && Math.abs(p - p1) <= tol);
  if (iStart < 0 || iEnd < 0) return null;
  return rows[iEnd][0] - rows[iStart][0];
}

/** The highest speed over any `windowS` stretch (a straight-line fit per window), mm/s. */
export function peakSpeed(rows, windowS) {
  let best = 0;
  let j = 0;
  for (let i = 0; i < rows.length; i += 1) {
    while (j < rows.length && rows[j][0] - rows[i][0] <= windowS) j += 1;
    const win = rows.slice(i, j);
    if (win.length >= 5 && win[win.length - 1][0] - win[0][0] >= windowS * 0.8) best = Math.max(best, Math.abs(slope(win)));
  }
  return best;
}

/** The biggest distance of any sample from `p0`, mm. */
export const excursion = (rows, p0) => Math.max(0, ...rows.map(([, p]) => Math.abs(p - p0)));

// ── Profile tricks ──

/** Forget the cached profile, so the next read is the device's answer. */
export async function clearConfig(page) {
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    useStore.setState({ config: null });
  });
}

/** The profile as the machine answers it now (not the store's cached copy). */
export async function freshProfile(page) {
  await clearConfig(page);
  return readProfile(page);
}

/** Disconnect through Connect and connect again: the port open resets (reboots) the P2. */
export async function reboot(page) {
  await page.goto(`${APP_URL}#/connect`);
  await press(page.getByRole('button', { name: 'Disconnect', exact: true }));
  await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
  await connectToSil(page);
}

/**
 * Write profile fields, let them reach the SD card (dev_nvram only marks
 * them dirty), reboot, and check the machine booted with them: the firmware
 * reads Velocity Max and the scales only at boot (dev_cogManager_config.c
 * MOTOR init, app_motion_init).
 */
export async function applyProfile(page, profile) {
  for (let attempt = 1; ; attempt += 1) {
    await clearConfig(page);
    await writeProfile(page, profile);
    await waitPageTime(page, 3000 * attempt);
    await reboot(page);
    const back = await freshProfile(page);
    const off = profileDiff(profile, back);
    if (off.length === 0) return back;
    if (attempt >= 2) {
      throw new Error(`the profile did not survive a reboot: ${off.map((f) => `${f} ${back?.[f]} (wanted ${profile[f]})`).join(', ')}`);
    }
  }
}
