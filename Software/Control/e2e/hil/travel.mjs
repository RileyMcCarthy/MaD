/* global console, document, performance, setTimeout, setInterval, clearInterval, process */
/**
 * HIL-TRAVEL: the machine's travel envelope on the real machine (main: #344's
 * Control screen and run checks, two ports, protocol 4). See
 * e2e/hil/behaviours.json for what each behaviour claims.
 *
 *   HIL-TRAVEL    (profile tricks)       HIL-LIMIT-06, HIL-HOME-01, HIL-HOME-02
 *   HIL-TRAVEL-2  (wire-range legs)      HIL-LIVE-07, HIL-SERVO-04
 *
 * The bench (verify, don't assume): a bare stepper on a 2400 count/rev
 * encoder, 1 mm = 1 rev, free spinning: no carriage, no endstops, no hard
 * stop, a load cell reading about -1.18 N at rest. The control port has no
 * reset line, so a connect finds the machine as the last scenario left it.
 *
 * The firmware reads the machine profile only at boot (app_motion_init:
 * maxPosition, homingVelocity; dev_cogManager_config.c: Velocity Max for
 * dev_servo; dev_forceGauge: the load-cell constants), so a profile change is
 * written and the machine rebooted onto it with 'Reboot now' (fingerprinted,
 * read back: motion-lib.mjs bootInto). The bench profile goes back in a
 * finally.
 *
 * HIL-TRAVEL, on Position Max 10:
 *   - LIMIT-06: a jog past Position Max and a jog below 0 (STOP pressed the
 *     moment either leaves [0, Position Max] by 0.5 mm); then three programs,
 *     each first checked for the runner's warning and 'Run past the limits?'
 *     (testLimits.ts:163-180) and then run anyway: an absolute G1 to
 *     Position Max + 5, a sine from Sample 5 of amplitude 10 (rises to 25),
 *     and a G1 to -5. Every excursion is bounded (25 mm) on a free shaft.
 *   - HOME-01: Home with no endstop: travel, speed, stop, a failure toast,
 *     and no new origin.
 *   - HOME-02 (Homing Velocity 0): Home, and the speed it runs at.
 * HIL-TRAVEL-2:
 *   - LIVE-07: protocol 5 carries positions to ±1000 mm and forces to
 *     ±1,000,000 N, held at the ends, never wrapped. No position that could
 *     wrap is reachable (until the first Home the travel is 0, the power-up
 *     point, to Position Max), so the position leg checks a jog below 0 is
 *     refused; the force leg shifts the Load Cell Zero Balance so the force
 *     reads about -131 N and checks Control's readout and a recorded run's
 *     CSV against the live reading; no motion.
 *   - SERVO-04: the encoder's ±1,000,000-count clamp (HAL_encoder_config.c)
 *     is 416.7 revolutions of the shaft whatever the profile says, outside
 *     the 60 mm envelope: BLOCKED unless E2E_HIL_LONG_TRAVEL=1 lifts it, when
 *     the old leg runs (+425 mm in 50 mm jogs at 20 mm/s, clear the stall,
 *     jog back).
 */
import { DEVICE_WAIT_MS, newSilPage, connectToSil, press, enableMotion, chooseDataFolder, waitPageTime } from '../fixtures.mjs';
import { CONTROL_URL, bootInto, restoreBench, motionOff, selectTest, runTest, linear, sine, withMachineState } from './motion-lib.mjs';
import { storeRun, awaitNewRun, downloadRun, dwell, until } from './new-motion-lib.mjs';

const JOG_UP = '+ Jog up';
const JOG_DOWN = '− Jog down';
const PM = 'Position Max (mm)';
const HV = 'Homing Velocity (mm/s)';
const VMAX = 'Velocity Max (mm/s)';
const ZB = 'Load Cell Zero Balance (mV/V)';
const SERVO = 'Servo (step/mm)';
const SENS = 'Load Cell Sensitivity (mV/V)';
const CAP = 'Load Cell Capacity (N)';

/** The Sample frame's position fields: 29 bits of nm above -200 mm (MaDProtocol.yaml Sample, protoemb.c:93). */
const POS_SPAN_MM = 2 ** 29 / 1e6;
const POS_MIN_MM = -200;
const POS_MAX_MM = POS_MIN_MM + (2 ** 29 - 1) / 1e6;
/** HAL_encoder_config.c:26-34: the servo encoder channel's lo/hi limits. */
const ENCODER_LIMIT_COUNTS = 1_000_000;
/** dev_nvram_config.c:54: the default Homing Velocity, the slowest speed the machine ships homing at. */
const DEFAULT_HOMING_MM_S = 10;
/** Where the force is pushed for HIL-LIVE-07: 130 N below its at-rest reading. */
const FORCE_SHIFT_N = 130;

const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : String(x));
const f1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : String(x));
const round6 = (x) => Math.round(x * 1e6) / 1e6;
const errText = (e) => (e instanceof Error ? e.message : String(e));

/**
 * A verdict book that gives every behaviour exactly one verdict: a second
 * one for the same id is a harness bug, and `finish` records FAIL for any
 * behaviour the scenario never reached, with why.
 */
function book(v, ids, scenario) {
  const done = new Set();
  const take = (id) => {
    if (!ids.includes(id)) throw new Error(`${scenario}: ${id} is not this scenario's`);
    if (done.has(id)) throw new Error(`${scenario}: ${id} already has a verdict`);
    done.add(id);
  };
  return {
    has: (id) => done.has(id),
    async check(id, fn) {
      take(id);
      return v.check(id, fn);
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
          v.fail(id, `not reached: ${err ? errText(err) : 'the scenario ended early'}`);
        }
      }
    },
  };
}

/** The bench's constants, from the profile the suite found (HIL preflight). */
function benchConstants(H, scenario) {
  const cfg = H.machine().config;
  if (!cfg) throw new Error(`${scenario}: the suite has no machine profile (preflight did not run)`);
  const enc = Number(cfg['Encoder (step/mm)']);
  if (!(enc > 0)) throw new Error(`${scenario}: no encoder steps/mm in the profile (${JSON.stringify(cfg)})`);
  const vmax = Number(cfg[VMAX]);
  if (!(vmax > 0 && vmax <= 30)) throw new Error(`${scenario}: the bench's Velocity Max is ${vmax}; this module assumes ≤ 30 mm/s`);
  return { cfg, enc, servo: Number(cfg[SERVO]), countMm: 1 / enc, vmax, positionMax: Number(cfg[PM]), homingVelocity: Number(cfg[HV]) };
}

// ───────────────────────────── page helpers ─────────────────────────────

const pageNow = (page) => page.evaluate(() => performance.timeOrigin + performance.now());

/** The Live screen's state badges, as { Motion, Test, Fault, Restriction }. */
const badges = (page) =>
  page.evaluate(() => {
    const out = {};
    for (const b of document.querySelectorAll('.badge')) {
      const t = (b.textContent ?? '').replace(/\s+/g, ' ').trim();
      const m = t.match(/^(Motion|Test|Fault|Restriction): (.*)$/);
      if (m) out[m[1]] = m[2];
    }
    return out;
  });

async function awaitBadges(page, pred, { timeoutMs = DEVICE_WAIT_MS, what = 'the badges' } = {}) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await badges(page);
    if (pred(last)) return last;
    await waitPageTime(page, 100);
  }
  throw new Error(`${what} never came within ${timeoutMs} ms (last ${JSON.stringify(last)})`);
}

/** Record every toast the store raises from now on (a toast on screen dismisses itself). */
async function recordToasts(page) {
  await page.evaluate(async () => {
    if (globalThis.__travelToasts) return;
    const { useStore } = await import('/src/store/useStore.ts');
    const seen = new Set();
    const list = [];
    globalThis.__travelToasts = list;
    const take = (s) => {
      for (const n of s.notifications) {
        if (seen.has(n.id)) continue;
        seen.add(n.id);
        list.push({ type: n.Type, msg: n.Message, t: performance.timeOrigin + performance.now() });
      }
    };
    take(useStore.getState());
    useStore.subscribe(take);
  });
}

const toastsSince = (page, t) => page.evaluate((t0) => (globalThis.__travelToasts ?? []).filter((x) => x.t >= t0), t);
const toastText = (ts) => (ts.length ? ts.map((x) => `${x.type} '${x.msg}'`).join('; ') : 'none');

/** Firmware notifications (proto/notification) the app logged at or after `t`. */
const notificationsSince = (entries, t) =>
  entries.filter((e) => e.cat === 'proto' && e.tag === 'notification' && e.t >= t).map((e) => String(e.msg ?? ''));

/** Proto acks/nacks of `cmd` logged at or after `t`. */
const repliesSince = (entries, cmd, t) =>
  entries
    .filter((e) => e.cat === 'proto' && (e.tag === 'ack' || e.tag === 'nack') && String(e.msg ?? '').startsWith(cmd) && e.t >= t)
    .map((e) => e.tag);

/** The newest live sample at full precision (src/store/liveBuffer.ts). */
const liveSample = (page) => page.evaluate(() => globalThis.__madLive?.latest() ?? null);

/** The live clock now (s), after checking the imported module is the app's own instance. */
function liveNow(page) {
  return page.evaluate(async () => {
    const lb = await import('/src/store/liveBuffer.ts');
    const mine = lb.latestLiveSample()?.t;
    const apps = globalThis.__madLive?.latest()?.t;
    if (mine !== apps) throw new Error(`HARNESS: /src/store/liveBuffer.ts is not the app's instance (${mine} vs ${apps})`);
    return lb.liveClockSeconds();
  });
}

/** Every live sample since `sinceS` (live clock): { t s, p position, sp setpoint, c commanded, f force } (mm, N). */
function liveSince(page, sinceS) {
  return page.evaluate(async (since) => {
    const lb = await import('/src/store/liveBuffer.ts');
    return lb.liveSamplesSince(since).map((x) => ({
      t: x.t,
      p: x.machinePosition,
      sp: x.machineSetpoint,
      c: x.machineCommanded,
      f: x.machineForce,
    }));
  }, sinceS);
}

/** A Live readout's number as the screen shows it. */
async function readout(page, label) {
  const text = await page.locator('.readout', { hasText: label }).locator('.value').first().innerText();
  return { text: text.replace(/\s+/g, ' ').trim(), value: parseFloat(text) };
}

/**
 * A readout's text beside the reading it displays: the store's latest sample
 * field `field`, read before and after the text with the same value, so the
 * two belong to the same refresh (the readouts refresh four times a second).
 */
async function readoutWithItsSample(page, label, field) {
  const r = await page.evaluate(
    async ({ label, field }) => {
      const { useStore } = await import('/src/store/useStore.ts');
      const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
      const valueEl = () => [...document.querySelectorAll('.readout')].find((el) => el.textContent?.includes(label))?.querySelector('.value');
      const t0 = performance.now();
      while (performance.now() - t0 < 3000) {
        const before = useStore.getState().latestSample?.[field];
        await frame();
        await frame();
        const text = valueEl()?.textContent ?? '';
        const after = useStore.getState().latestSample?.[field];
        if (before !== undefined && before === after) return { text, sample: after };
      }
      return { text: valueEl()?.textContent ?? '', sample: null };
    },
    { label, field },
  );
  const text = r.text.replace(/\s+/g, ' ').trim();
  return { text, value: parseFloat(text), sample: r.sample };
}

/** The live force over `ms`: every sample that arrived, by its own timestamp. */
async function liveForceStats(page, ms) {
  const fs = await page.evaluate(async (ms) => {
    const out = [];
    let lastT = null;
    const t0 = performance.now();
    while (performance.now() - t0 < ms) {
      const s = globalThis.__madLive?.latest();
      if (s && s.t !== lastT) {
        lastT = s.t;
        out.push(s.machineForce);
      }
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    return out;
  }, ms);
  if (fs.length === 0) throw new Error(`no live force sample in ${ms} ms`);
  return { n: fs.length, mean: fs.reduce((x, y) => x + y, 0) / fs.length, min: Math.min(...fs), max: Math.max(...fs) };
}

async function setLiveField(page, label, value) {
  await page.locator('label.field', { hasText: label }).locator('input').fill(String(value));
}

/** Best-effort STOP through the store: every exit path runs it. */
async function safeStop(page) {
  try {
    await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      const s = useStore.getState();
      if (s.connection === 'connected') await s.emergencyStop();
    });
  } catch (err) {
    console.log(`    (safe stop: ${errText(err)})`);
  }
}

/**
 * In the page: press `start` (a button's exact text), follow the live
 * position every 10 ms, and press STOP the moment it leaves [lo, hi]. Ends
 * 1.5 s after a STOP, once the axis has moved and then been still for
 * `stillMs`, or at `timeoutMs`.
 */
function watchMove(page, { start, lo, hi, stillMs = 700, timeoutMs, moveMm = 0.05 }) {
  return page.evaluate(
    async (o) => {
      const now = () => performance.now();
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const txt = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
      const live = () => globalThis.__madLive?.latest() ?? null;
      const first = live();
      const p0 = first ? first.machinePosition : NaN;
      const out = { p0, min: p0, max: p0, last: p0, stopAtMs: null, stopPos: null, moved: false, movedAtMs: null, endMs: 0, error: null };
      if (o.start) {
        const b = [...document.querySelectorAll('button')].find((x) => txt(x) === o.start);
        if (!b || b.disabled) return { ...out, error: `no enabled '${o.start}' to press` };
        b.click();
      }
      const t0 = now();
      let lastPos = p0;
      let lastChange = 0;
      for (;;) {
        const t = now() - t0;
        const s = live();
        if (s && Number.isFinite(s.machinePosition)) {
          const p = s.machinePosition;
          out.min = Math.min(out.min, p);
          out.max = Math.max(out.max, p);
          out.last = p;
          if (!out.moved && Math.abs(p - p0) > o.moveMm) {
            out.moved = true;
            out.movedAtMs = Math.round(t);
          }
          if (Math.abs(p - lastPos) > 0.003) {
            lastPos = p;
            lastChange = t;
          }
          if (out.stopAtMs === null && (p > o.hi || p < o.lo)) {
            document.querySelector('[data-testid="estop"]')?.click();
            out.stopAtMs = Math.round(t);
            out.stopPos = p;
          }
        }
        if (out.stopAtMs !== null && t - out.stopAtMs >= 1500) break;
        if (out.stopAtMs === null && out.moved && t - lastChange >= o.stillMs) break;
        if (t >= o.timeoutMs) break;
        await sleep(10);
      }
      out.endMs = Math.round(now() - t0);
      return out;
    },
    { start: start ?? null, lo, hi, stillMs, timeoutMs, moveMm },
  );
}

/**
 * Run the selected profiles from Control's runner (runTest: the limit
 * warnings and 'Run past the limits?' read and answered 'Run anyway') while
 * a tracker in the page follows the live position from before the press,
 * until the machine reports the test idle again (after having reported it
 * running), the runner says it failed, or `timeoutMs`.
 */
async function watchRun(page, { timeoutMs }) {
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const live = () => globalThis.__madLive?.latest() ?? null;
    const first = live();
    const p0 = first ? first.machinePosition : NaN;
    const tr = { p0, min: p0, max: p0, last: p0, sawRunning: false, idleSince: null, t0: performance.now(), timer: 0 };
    tr.timer = setInterval(() => {
      const s = live();
      if (s && Number.isFinite(s.machinePosition)) {
        tr.min = Math.min(tr.min, s.machinePosition);
        tr.max = Math.max(tr.max, s.machinePosition);
        tr.last = s.machinePosition;
      }
      if (useStore.getState().machineState?.testRunning) {
        tr.sawRunning = true;
        tr.idleSince = null;
      } else if (tr.sawRunning) {
        tr.idleSince ??= performance.now();
      }
    }, 10);
    globalThis.__travelRun = tr;
  });
  let started = null;
  let error = null;
  let out = null;
  let name = null;
  let message = '';
  try {
    // The run's name and outcome come from the store, never from the runner's text: Run test
    // first reserves a name the card does not hold, and until it follows the new run the runner
    // still shows the previous run's ending.
    const prev = (await storeRun(page)).name;
    started = await runTest(page);
    const run = await awaitNewRun(page, prev, 30_000);
    name = run.name;
    message = run.message;
    if (run.name === null || run.phase === 'failed') error = `the test did not start: ${run.message || '(the runner said nothing)'}`;
    const t0 = Date.now();
    while (!error) {
      const st = await page.evaluate(async () => {
        const { useStore } = await import('/src/store/useStore.ts');
        const tr = globalThis.__travelRun;
        const r = useStore.getState().run;
        return {
          sawRunning: tr.sawRunning,
          idleMs: tr.idleSince === null ? 0 : performance.now() - tr.idleSince,
          name: r?.testName ?? null,
          phase: r?.phase ?? null,
          status: document.querySelector('[data-testid="run-status"]')?.textContent?.trim() ?? '',
        };
      });
      // This run ended or failed, as the machine said (a refused move ends a run within ~100 ms,
      // between two 1 Hz state polls), or the machine has reported it running and then idle for 1 s.
      if (st.name === name && (st.phase === 'ended' || st.phase === 'failed')) {
        message = st.status;
        break;
      }
      if (st.sawRunning && st.idleMs >= 1000) break;
      if (Date.now() - t0 >= timeoutMs) error = `run ${name} did not end within ${timeoutMs} ms (store phase ${st.phase})`;
      else await waitPageTime(page, 100);
    }
  } finally {
    out = await page.evaluate(() => {
      const tr = globalThis.__travelRun;
      // Gone only when the page reloaded under the run (a dev-server full reload): say so.
      if (!tr) throw new Error('the page reloaded during the run (its tracker is gone), so the run was not watched');
      clearInterval(tr.timer);
      return { p0: tr.p0, min: tr.min, max: tr.max, last: tr.last, sawRunning: tr.sawRunning, endMs: Math.round(performance.now() - tr.t0) };
    });
  }
  return { ...out, name, error, warnings: started?.warnings ?? [], asked: started?.asked ?? null, message };
}

/**
 * Wait until the live position, read as the value nearest `target` among its
 * wire aliases (x, x ± 536.870912 mm), sits within `tolMm` of `target` and is
 * still. Returns early when a fault shows.
 */
function awaitAt(page, target, { tolMm = 0.1, stillMs = 300, timeoutMs }) {
  return page.evaluate(
    async (o) => {
      const now = () => performance.now();
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const txt = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
      const near = (x) => [x - o.span, x, x + o.span].reduce((a, b) => (Math.abs(b - o.target) < Math.abs(a - o.target) ? b : a));
      const fault = () => {
        const b = [...document.querySelectorAll('.badge')].map(txt).find((t) => t.startsWith('Fault: '));
        return b ? b.slice(7) : null;
      };
      const t0 = now();
      let at = null;
      let last = { raw: NaN, p: NaN };
      for (;;) {
        const t = now() - t0;
        const s = globalThis.__madLive?.latest();
        if (s && Number.isFinite(s.machinePosition)) {
          const p = near(s.machinePosition);
          if (Math.abs(p - o.target) <= o.tolMm && Math.abs(p - last.p) <= 0.01) {
            at ??= t;
            if (t - at >= o.stillMs) return { ok: true, raw: s.machinePosition, p, ms: Math.round(t), fault: fault() };
          } else {
            at = null;
          }
          last = { raw: s.machinePosition, p };
        }
        const fl = fault();
        if (fl && fl !== 'NONE' && fl !== '—') return { ok: false, raw: last.raw, p: last.p, ms: Math.round(t), fault: fl };
        if (t >= o.timeoutMs) return { ok: false, raw: last.raw, p: last.p, ms: Math.round(t), fault: fl, timeout: true };
        await sleep(20);
      }
    },
    { target, tolMm, stillMs, timeoutMs, span: POS_SPAN_MM },
  );
}

/** Jog `mm` (signed) at `speed` from Live and wait to sit at `target` (wire aliases allowed). */
async function jogTo(page, mm, speed, target) {
  await setLiveField(page, 'Jog (mm)', Math.abs(mm));
  await setLiveField(page, 'Speed (mm/s)', speed);
  await press(page.getByRole('button', { name: mm > 0 ? JOG_UP : JOG_DOWN, exact: true }));
  return awaitAt(page, target, { timeoutMs: (Math.abs(mm) / speed) * 1000 + 8000 });
}

/** Unwrap a wire position series by continuity from `start` (mm). */
function unwrapSeries(pts, start) {
  let prev = start;
  return pts.map((x) => {
    const cands = [x.p - POS_SPAN_MM, x.p, x.p + POS_SPAN_MM];
    const p = cands.reduce((a, b) => (Math.abs(b - prev) < Math.abs(a - prev) ? b : a));
    const spc = [x.sp - POS_SPAN_MM, x.sp, x.sp + POS_SPAN_MM].reduce((a, b) => (Math.abs(b - p) < Math.abs(a - p) ? b : a));
    prev = p;
    return { ...x, u: p, usp: spc };
  });
}

/** The largest step between consecutive samples. */
function biggestJump(pts) {
  let best = { d: 0, from: NaN, to: NaN, t: NaN };
  for (let i = 1; i < pts.length; i += 1) {
    const d = pts[i].p - pts[i - 1].p;
    if (Math.abs(d) > Math.abs(best.d)) best = { d, from: pts[i - 1].p, to: pts[i].p, t: pts[i].t };
  }
  return best;
}

/** Least-squares slope (mm/s) of the samples between 25 % and 75 % of the way from `p0` to `p1`. */
function cruiseSpeed(pts, p0, p1) {
  const a = p0 + 0.25 * (p1 - p0);
  const b = p0 + 0.75 * (p1 - p0);
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const mid = pts.filter((x) => x.p >= lo && x.p <= hi);
  if (mid.length < 3) return { v: NaN, n: mid.length };
  const n = mid.length;
  const mt = mid.reduce((s, x) => s + x.t, 0) / n;
  const mp = mid.reduce((s, x) => s + x.p, 0) / n;
  let num = 0;
  let den = 0;
  for (const x of mid) {
    num += (x.t - mt) * (x.p - mp);
    den += (x.t - mt) ** 2;
  }
  return { v: den > 0 ? num / den : NaN, n };
}

const SAMPLE = { serial: 'Travel-Sample', maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 };

export default function scenarios(H) {
  const { assert } = H;

  // ───────────────────────────── HIL-TRAVEL ─────────────────────────────
  const TRAVEL_IDS = ['HIL-LIMIT-06', 'HIL-HOME-01', 'HIL-HOME-02'];
  /** Position Max for the scenario: small, so every excursion past it is short. */
  const LIMIT_MM = 10;
  /** How far past a limit counts as passing it (a limit that stops on its decel ramp is within it). */
  const PAST_MM = 0.5;

  /** One LIMIT-06 move: what it did against [0, LIMIT_MM]. */
  const limitOutcome = (label, r, toasts, replies) => {
    const passedHi = r.max > LIMIT_MM + PAST_MM;
    const passedLo = r.min < -PAST_MM;
    const warned = toasts.filter((t) => t.type === 'WARN' || t.type === 'ERROR');
    const refused = !r.moved;
    let verdict;
    if (passedHi || passedLo) verdict = 'passed the limit';
    else if (refused && warned.length) verdict = 'refused with a toast';
    else if (refused) verdict = 'did not move, and no toast said why';
    else verdict = 'stopped within the limit';
    const ok = !passedHi && !passedLo && (!refused || warned.length > 0);
    const stop = r.stopAtMs !== null ? `; STOP pressed at ${f3(r.stopPos)} mm (${r.stopAtMs} ms), rest ${f3(r.last)} mm` : '';
    return {
      ok,
      text:
        `${label}: ${verdict} — from ${f3(r.p0)} mm, range [${f3(r.min)}, ${f3(r.max)}] mm${stop}` +
        `${replies ? `, replies ${JSON.stringify(replies)}` : ''}, toasts ${toastText(toasts)}`,
    };
  };

  /** Press Home and watch: travel, cruise speed, rest, toasts and firmware notifications. */
  const homeRun = async (page, positionMax, speedHint) => {
    await H.prepareManualControl(page);
    await recordToasts(page);
    const since = await liveNow(page);
    const t0 = await pageNow(page);
    const r = await watchMove(page, {
      start: 'Home',
      lo: -1e9,
      hi: 1e9,
      stillMs: 800,
      timeoutMs: (positionMax / Math.max(1, speedHint)) * 1000 + 6000,
    });
    // A late failure notification still counts: give it two more seconds.
    await waitPageTime(page, 2000);
    const pts = await liveSince(page, since);
    const toasts = await toastsSince(page, t0);
    const entries = await H.appLogEntries(page);
    const notes = notificationsSince(entries, t0);
    const replies = repliesSince(entries, 'WRITE_MANUAL_MOVE', t0);
    const end = pts.length ? pts[pts.length - 1] : null;
    const travel = (end ? end.p : r.last) - r.p0;
    const cruise = cruiseSpeed(pts, r.p0, r.p0 + travel);
    const tail = pts.filter((x) => end && x.t >= end.t - 1.0).map((x) => x.p);
    const restSpread = tail.length ? Math.max(...tail) - Math.min(...tail) : NaN;
    const b = await badges(page);
    // Stop before anything else: the machine stays where homing left it.
    await press(page.getByRole('button', { name: /^(Disable motion|Clear stall \(disable motion\))$/ })).catch(() => {});
    return { r, pts, toasts, notes, replies, travel, cruise, restSpread, badges: b, end };
  };
  const homeText = (h) =>
    `Home from ${f3(h.r.p0)} mm: ${h.r.error ? `${h.r.error}; ` : ''}travel ${f3(h.travel)} mm, cruise ${f1(h.cruise.v)} mm/s (${h.cruise.n} samples), ` +
    `rest spread ${f3(h.restSpread)} mm over the last 1 s, ended at ${f3(h.end?.p)} mm (setpoint ${f3(h.end?.sp)}), ` +
    `replies ${JSON.stringify(h.replies)}, toasts ${toastText(h.toasts)}, firmware notifications ${JSON.stringify(h.notes)}, badges ${JSON.stringify(h.badges)}`;

  const travel1 = {
    id: 'HIL-TRAVEL',
    name: 'Travel soft limits (jog, absolute G1, waveform past Position Max/below 0); Home without an endstop; Home at Homing Velocity 0',
    async run() {
      const k = benchConstants(H, 'HIL-TRAVEL');
      const v = H.verdicts('HIL-TRAVEL');
      const b = book(v, TRAVEL_IDS, 'HIL-TRAVEL');
      const { browser, page, errors } = await newSilPage();
      let tricked = false;
      let err = null;
      let restoreErr = null;
      try {
        await connectToSil(page);
        await chooseDataFolder(page);
        await page.goto(CONTROL_URL);
        await page.getByText('Fault: NONE').waitFor({ timeout: DEVICE_WAIT_MS });

        // ── Position Max 10 (Homing Velocity as the bench has it) ──
        tricked = true;
        await bootInto(page, { ...k.cfg, [PM]: LIMIT_MM });
        console.log(`    profile: Position Max ${LIMIT_MM} mm, Homing Velocity ${k.homingVelocity} mm/s (rebooted, read back)`);

        // ── HIL-LIMIT-06 ──
        const lim = [];
        try {
          // (a) '+ Jog up' Position Max + 5 at 5 mm/s from 0: a jog gets no warning (Control.tsx jogs unchecked).
          await H.zeroLength(page);
          await recordToasts(page);
          await setLiveField(page, 'Jog (mm)', LIMIT_MM + 5);
          await setLiveField(page, 'Speed (mm/s)', 5);
          let t0 = await pageNow(page);
          let r = await watchMove(page, { start: JOG_UP, lo: -PAST_MM, hi: LIMIT_MM + PAST_MM, timeoutMs: ((LIMIT_MM + 5) / 5) * 1000 + 4000 });
          if (r.error) throw new Error(r.error);
          lim.push(limitOutcome(`jog +${LIMIT_MM + 5} mm at 5 mm/s`, r, await toastsSince(page, t0), repliesSince(await H.appLogEntries(page), 'WRITE_MANUAL_MOVE', t0)));
          console.log(`    [LIMIT-06] ${lim[lim.length - 1].text}`);

          // (b) '− Jog down' 5 mm at 5 mm/s from 0.
          await H.zeroLength(page);
          await setLiveField(page, 'Jog (mm)', 5);
          await setLiveField(page, 'Speed (mm/s)', 5);
          t0 = await pageNow(page);
          r = await watchMove(page, { start: JOG_DOWN, lo: -PAST_MM, hi: LIMIT_MM + PAST_MM, timeoutMs: 5000 });
          if (r.error) throw new Error(r.error);
          lim.push(limitOutcome('jog −5 mm at 5 mm/s', r, await toastsSince(page, t0), repliesSince(await H.appLogEntries(page), 'WRITE_MANUAL_MOVE', t0)));
          console.log(`    [LIMIT-06] ${lim[lim.length - 1].text}`);

          // (c)-(e) Programs from machine 0 (Sample 0 there): the runner's warning names the extreme
          // as gauge length + extension (testLimits.ts:163-180), then 'Run past the limits?' and Run anyway.
          const fmtL = (x) => String(Math.round(x * 100) / 100);
          const program = async (label, name, moves, warnFor) => {
            await H.zeroLength(page);
            // The zero reaches the live stream a moment after the press: the gauge length is read after it.
            await until(page, 'Sample Position zeroed on the live stream', async () => Math.abs((await liveSample(page))?.samplePosition ?? 1) < 0.002, 5000, 50);
            await waitPageTime(page, 500);
            const s0 = await liveSample(page);
            const gauge = Math.round((s0.machinePosition - s0.samplePosition) * 10) / 10;
            const want = warnFor(gauge);
            await H.seedProfiles(page, { sample: SAMPLE, motion: { name, moves } });
            await selectTest(page, SAMPLE.serial, name);
            const tp = await pageNow(page);
            const rr = await watchRun(page, { timeoutMs: 60_000 });
            const o = limitOutcome(
              label,
              { ...rr, moved: Math.max(Math.abs(rr.max - rr.p0), Math.abs(rr.min - rr.p0)) > 0.05, stopAtMs: null },
              await toastsSince(page, tp),
              null,
            );
            const warned = rr.warnings.some((w) => w.text === want);
            const asked = Boolean(rr.asked?.includes(want));
            o.text +=
              `; before Run: ${warned ? `warned '${want}'` : `NO '${want}' among ${JSON.stringify(rr.warnings.map((w) => w.text))}`}, ` +
              `'Run past the limits?' ${rr.asked ? (asked ? 'listed it' : `did not list it (${JSON.stringify(rr.asked)})`) : 'never asked'}; ` +
              `Run anyway: run ${rr.name}, ran ${rr.sawRunning}, runner '${rr.message}'${rr.error ? `, ${rr.error}` : ''}`;
            if (!warned || !asked) o.ok = false;
            return o;
          };
          lim.push(await program(
            `program G1 X${LIMIT_MM + 5} F5, G1 X0 F5`, 'Travel-G1-past-max', [linear(LIMIT_MM + 5, 5), linear(0, 5)],
            (g) => `Motion profile position of ${fmtL(g + LIMIT_MM + 5)} mm exceeds machine limit of ${LIMIT_MM} mm.`,
          ));
          console.log(`    [LIMIT-06] ${lim[lim.length - 1].text}`);
          // A sine from Sample 5 of amplitude 10 at 0.2 Hz rises to 25 and comes back (main's G123:
          // peak 12.6 mm/s, 15.8 mm/s², inside the bench's 30 mm/s and 200 mm/s²), then back to 0.
          lim.push(await program(
            'program G1 X5 F5, sine A10 0.2 Hz ×1 (rises to 25), G1 X0 F5', 'Travel-wave-past-max',
            [linear(LIMIT_MM / 2, 5), sine(LIMIT_MM, 0.2), linear(0, 5)],
            (g) => `Motion profile position of ${fmtL(g + LIMIT_MM / 2 + 2 * LIMIT_MM)} mm exceeds machine limit of ${LIMIT_MM} mm.`,
          ));
          console.log(`    [LIMIT-06] ${lim[lim.length - 1].text}`);
          lim.push(await program(
            'program G1 X-5 F5, G1 X0 F5', 'Travel-G1-below-0', [linear(-5, 5), linear(0, 5)],
            (g) => `Motion profile position of ${fmtL(g - 5)} mm is below machine limit of 0 mm.`,
          ));
          console.log(`    [LIMIT-06] ${lim[lim.length - 1].text}`);
        } catch (e) {
          lim.push({ ok: false, text: `the LIMIT-06 sequence stopped: ${errText(e)}` });
        }
        await b.check('HIL-LIMIT-06', async () => {
          const bad = lim.filter((x) => !x.ok).map((x) => x.text);
          assert(
            bad.length === 0,
            `BUG-4: Position Max ${LIMIT_MM} mm is not a travel limit (the firmware has no bound: app_motion.c:466-488 converts any X, ` +
              `maxPosition is read only for homing, app_motion.c:264; the app checks programs before Run only, testLimits.ts:163-180, ` +
              `and jogs not at all): ${bad.join(' | ')}`,
          );
          return lim.map((x) => x.text).join(' | ');
        });

        // ── HIL-HOME-01: Home with no endstop, Position Max 10 at the bench's Homing Velocity ──
        let h1 = null;
        try {
          await page.goto(CONTROL_URL);
          h1 = await homeRun(page, LIMIT_MM, k.homingVelocity);
          console.log(`    [HOME-01] ${homeText(h1)}`);
        } catch (e) {
          h1 = { error: e };
        }
        await b.check('HIL-HOME-01', async () => {
          if (h1.error) throw h1.error;
          const bad = [];
          if (h1.r.error) bad.push(h1.r.error);
          if (!(Math.abs(h1.travel + LIMIT_MM) <= 0.3)) bad.push(`travel ${f3(h1.travel)} mm, not −${LIMIT_MM} (−Position Max)`);
          if (!(Math.abs(Math.abs(h1.cruise.v) - k.homingVelocity) <= 0.15 * k.homingVelocity)) {
            bad.push(`cruise ${f1(h1.cruise.v)} mm/s, not the Homing Velocity ${k.homingVelocity} mm/s`);
          }
          if (!(h1.restSpread <= 0.05)) bad.push(`still moving at the end (spread ${f3(h1.restSpread)} mm over 1 s)`);
          // An origin set would show as the position jumping off the straight run (e.g. to the jaw offset).
          const jump = biggestJump(h1.pts);
          if (Math.abs(jump.d) > 1) bad.push(`the position jumped ${f3(jump.from)} → ${f3(jump.to)} mm (an origin was set)`);
          const failNote = [...h1.toasts.map((x) => x.msg), ...h1.notes].filter((m) => /hom/i.test(m));
          if (!failNote.length) {
            bad.push(
              `the homing failure was not reported: no toast or notification mentions homing (toasts ${toastText(h1.toasts)}; ` +
                `firmware notifications ${JSON.stringify(h1.notes)}); BUG-8`,
            );
          }
          assert(bad.length === 0, `${bad.join('; ')} [${homeText(h1)}]`);
          return homeText(h1);
        });

        // ── HIL-HOME-02: Homing Velocity 0 ──
        let h2 = null;
        try {
          await bootInto(page, { ...k.cfg, [PM]: LIMIT_MM, [HV]: 0 });
          console.log(`    profile: Position Max ${LIMIT_MM} mm, Homing Velocity 0 (rebooted, read back)`);
          await page.goto(CONTROL_URL);
          h2 = await homeRun(page, LIMIT_MM, k.vmax);
          console.log(`    [HOME-02] ${homeText(h2)}`);
        } catch (e) {
          h2 = { error: e };
        }
        await b.check('HIL-HOME-02', async () => {
          if (h2.error) throw h2.error;
          const moved = Math.abs(h2.travel) > 0.05;
          const v2 = Math.abs(h2.cruise.v);
          if (!moved) {
            const warned = h2.toasts.filter((t) => t.type === 'WARN' || t.type === 'ERROR');
            assert(warned.length > 0, `Home at Homing Velocity 0 did not move, and nothing said why [${homeText(h2)}]`);
            return `refused: ${homeText(h2)}`;
          }
          assert(
            Number.isFinite(v2) && v2 <= DEFAULT_HOMING_MM_S * 1.1,
            `BUG-6: Homing Velocity 0 homed at ${f1(v2)} mm/s — Velocity Max is ${k.vmax} mm/s (dev_servo.c:1410: a feedrate of 0 means maxVelocity; ` +
              `app_motion.c:264 passes homingVelocity × steps/mm unchecked) [${homeText(h2)}]`,
          );
          return `homed at a safe ${f1(v2)} mm/s: ${homeText(h2)}`;
        });

        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } catch (e) {
        err = await withMachineState(page, e);
      } finally {
        await safeStop(page);
        await motionOff(page);
        if (tricked) restoreErr = await restoreBench(page, browser, k.cfg, 'HIL-TRAVEL');
        await browser.close().catch(() => {});
        b.finish(err);
      }
      if (restoreErr) throw restoreErr;
      if (err) throw err;
      v.settle();
    },
  };

  // ──────────────────────────── HIL-TRAVEL-2 ────────────────────────────
  const TRAVEL2_IDS = ['HIL-LIVE-07', 'HIL-SERVO-04'];
  /** Jog speed for the legs, mm/s on the machine's profile (under the bench's 30). */
  const LEG_SPEED = 20;
  /** SERVO-04's +425 mm leg (425 revolutions) runs only when the envelope is lifted. */
  const LONG_TRAVEL = process.env.E2E_HIL_LONG_TRAVEL === '1';

  const travel2 = {
    id: 'HIL-TRAVEL-2',
    name: 'Live display never wraps (a jog below the travel refused, force -131 N shown and recorded); the encoder clamp at ±1,000,000 counts (+425 mm) and recovery',
    async run() {
      const k = benchConstants(H, 'HIL-TRAVEL-2');
      const v = H.verdicts('HIL-TRAVEL-2');
      const b = book(v, TRAVEL2_IDS, 'HIL-TRAVEL-2');
      const { browser, page, errors } = await newSilPage();
      let tricked = false;
      let restored = false;
      let err = null;
      let restoreErr = null;
      const clampMm = ENCODER_LIMIT_COUNTS / k.enc;
      try {
        await connectToSil(page);
        await chooseDataFolder(page);
        await page.goto(CONTROL_URL);
        await page.getByText('Fault: NONE').waitFor({ timeout: DEVICE_WAIT_MS });
        await recordToasts(page);

        // ── HIL-LIVE-07 (position): positions span ±1000 mm on the wire (protocol 5), but until the first
        // Home the travel is 0 (the power-up point) to Position Max, so no position that could wrap is
        // reachable. What is checked: a jog that would end below 0 is refused with a word and nothing moves.
        const pos = { error: null };
        try {
          await H.prepareManualControl(page);
          await recordToasts(page);
          const p0 = (await liveSample(page))?.machinePosition;
          if (!Number.isFinite(p0) || p0 > 60) throw new Error(`no usable live position (${p0})`);
          const down = Math.round((p0 + 2) * 1000) / 1000;
          await setLiveField(page, 'Jog (mm)', down);
          await setLiveField(page, 'Speed (mm/s)', 5);
          const t0 = await pageNow(page);
          await press(page.getByRole('button', { name: JOG_DOWN, exact: true }));
          let lo = p0;
          const clock0 = Date.now();
          while (Date.now() - clock0 < 3000) {
            const q = (await liveSample(page))?.machinePosition;
            if (Number.isFinite(q)) lo = Math.min(lo, q);
            await waitPageTime(page, 50);
          }
          pos.p0 = p0;
          pos.down = down;
          pos.lowest = lo;
          pos.toasts = await toastsSince(page, t0);
          pos.readout = await readout(page, 'Machine Position');
          console.log(`    [LIVE-07] jog −${down} mm from ${f3(p0)} mm: lowest ${f3(lo)} mm, readout '${pos.readout.text}', toasts ${toastText(pos.toasts)}`);
        } catch (e) {
          pos.error = e;
        }
        await safeStop(page);

        // ── HIL-LIVE-07 (force): Zero Balance shifted so the force reads ~130 N lower (the bench's scales back) ──
        const force = { error: null };
        try {
          await page.goto(CONTROL_URL);
          await waitPageTime(page, 500);
          const s0 = await liveSample(page);
          force.f0 = s0?.machineForce;
          if (!Number.isFinite(force.f0)) throw new Error(`no live force sample (${JSON.stringify(s0)})`);
          const sens = Number(k.cfg[SENS]);
          const cap = Number(k.cfg[CAP]);
          const zb = Number(k.cfg[ZB]);
          if (!(Number.isFinite(sens) && sens !== 0 && cap > 0 && Number.isFinite(zb))) throw new Error(`no usable load-cell constants (${sens}, ${cap}, ${zb})`);
          // force = (signal - zero) × capacity / sensitivity (dev_forceGauge.c:172-180): a zero raised by
          // shift × sensitivity / capacity lowers the force by `shift`. Past 120% of the capacity the
          // machine latches FORCE_OVERLOAD (app_control.c), so the capacity is raised to twice the shift
          // and the at-rest force scales with it.
          force.cap = Math.max(cap, 2 * FORCE_SHIFT_N);
          force.zb = round6(zb + (FORCE_SHIFT_N * sens) / force.cap);
          force.expected = (force.f0 * force.cap) / cap - ((force.zb - zb) * force.cap) / sens;
          tricked = true;
          await bootInto(page, { ...k.cfg, [CAP]: force.cap, [ZB]: force.zb });
          console.log(
            `    profile: Load Cell Capacity ${force.cap} N, Zero Balance ${force.zb} mV/V (rebooted, read back); force at rest was ${f3(force.f0)} N`,
          );
          await page.goto(CONTROL_URL);
          await page.getByText(/^Fault: /).waitFor({ timeout: DEVICE_WAIT_MS });
          await waitPageTime(page, 1500);
          force.readout = await readoutWithItsSample(page, 'Machine Force', 'Machine Force (N)');
          force.sampleReadout = await readout(page, 'Sample Force');
          // At rest, nothing moving: the same static force the dwell below records.
          force.rest = await liveForceStats(page, 1000);
          force.live = force.rest.mean;
          force.badges = await badges(page);
          console.log(
            `    [LIVE-07] force: expected ${f3(force.expected)} N, live ${f3(force.rest.min)}..${f3(force.rest.max)} N ` +
              `(mean ${f3(force.live)}, ${force.rest.n} samples), readout '${force.readout.text}' for its reading ${f3(force.readout.sample)} N, ` +
              `sample force '${force.sampleReadout.text}', badges ${JSON.stringify(force.badges)}`,
          );
          // The recording: a 0.5 s dwell (nothing moves), downloaded; its force column in mN.
          await H.seedProfiles(page, { sample: SAMPLE, motion: { name: 'Travel-force-dwell', moves: [dwell(500)] } });
          await selectTest(page, SAMPLE.serial, 'Travel-force-dwell');
          const prev = (await storeRun(page)).name;
          await runTest(page);
          const run = await awaitNewRun(page, prev, 30_000);
          if (run.name === null || run.phase === 'failed') throw new Error(`the dwell run did not start: ${run.message}`);
          await until(page, `run ${run.name} ended`, async () => (await storeRun(page)).phase === 'ended', 30_000, 100);
          const dl = await downloadRun(page, run.name, 'HIL-TRAVEL-2-force');
          const fs = dl.series.f.filter(Number.isFinite);
          force.csv = { run: run.name, status: dl.status, n: fs.length, mean: fs.reduce((x, y) => x + y, 0) / fs.length / 1000, min: Math.min(...fs) / 1000, max: Math.max(...fs) / 1000 };
          console.log(`    [LIVE-07] recorded: run ${run.name}, ${fs.length} samples, force ${f3(force.csv.min)}..${f3(force.csv.max)} N (mean ${f3(force.csv.mean)})`);
        } catch (e) {
          force.error = e;
        }
        if (tricked) {
          await bootInto(page, k.cfg);
          restored = true;
          console.log('    HIL-TRAVEL-2: the bench profile is back (read back after a reboot)');
        }

        await b.check('HIL-LIVE-07', async () => {
          const bad = [];
          const notes = [];
          if (pos.error) {
            bad.push(`position leg: ${errText(pos.error)}`);
          } else {
            const refused = pos.toasts.filter((t) => /^Move refused/.test(t.msg) && /outside the travel/.test(t.msg));
            notes.push(
              `jog −${pos.down} mm from ${f3(pos.p0)} mm: lowest ${f3(pos.lowest)} mm, readout '${pos.readout.text}', toasts ${toastText(pos.toasts)}`,
            );
            if (!refused.length) bad.push(`a jog to ${f3(pos.p0 - pos.down)} mm was not refused with 'Move refused: ... outside the travel'`);
            if (pos.lowest < pos.p0 - 0.01) bad.push(`the carriage went down to ${f3(pos.lowest)} mm`);
          }
          if (force.error) {
            bad.push(`force leg: ${errText(force.error)}`);
          } else {
            const rest = force.rest;
            notes.push(
              `force: expected ${f3(force.expected)} N, live at rest ${f3(rest.min)}..${f3(rest.max)} N (mean ${f3(rest.mean)}, ${rest.n} samples), ` +
                `readout '${force.readout.text}' for its reading ${f3(force.readout.sample)} N, sample '${force.sampleReadout.text}'` +
                (force.csv ? `; CSV of run ${force.csv.run}: ${force.csv.n} samples, ${f3(force.csv.min)}..${f3(force.csv.max)} N (mean ${f3(force.csv.mean)})` : ''),
            );
            // The shift itself (a zero-balance trick on a drifting bench zero) is judged loosely; what the
            // behaviour claims is that the value shown and recorded is the reading, never wrapped.
            if (!(Math.abs(force.live - force.expected) <= 5)) bad.push(`the live force ${f3(force.live)} N is not the ${f3(force.expected)} N the zero shift gives`);
            // The readout is the reading it displays, to the millinewton it is printed to. Any other live
            // reading is a different moment of a signal whose noise (~0.1 N peak to peak on the bench) is
            // ten times the readout's last digit.
            if (force.readout.sample === null) bad.push(`Machine Force '${force.readout.text}' could not be paired with the reading it shows`);
            else if (!(Math.abs(force.readout.value - force.readout.sample) <= 0.0005 + 1e-9)) {
              bad.push(`Machine Force shows '${force.readout.text}' for its reading ${force.readout.sample} N`);
            }
            if (!force.csv) bad.push('no recording of the force');
            else {
              // The recording and the live stream are the same static force sampled at 1 kHz and 100 Hz
              // seconds apart: their means agree to within the signal's own peak-to-peak spread (which
              // also covers the bench zero's drift over those seconds). A wrapped or mis-decoded sample
              // sits hundreds of newtons off, so a recording spread past 1 N (ten times the noise) is one.
              const tol = Math.max(force.csv.max - force.csv.min, rest.max - rest.min);
              if (!(Math.abs(force.csv.mean - rest.mean) <= tol)) {
                bad.push(`the CSV force mean ${f3(force.csv.mean)} N is ${f3(force.csv.mean - rest.mean)} N from the live mean ${f3(rest.mean)} N, past the ${f3(tol)} N spread of either`);
              }
              if (!(force.csv.max - force.csv.min <= 1)) bad.push(`the CSV force spans ${f3(force.csv.min)}..${f3(force.csv.max)} N, more than 1 N for a force at rest`);
            }
          }
          assert(bad.length === 0, `${bad.join('; ')} [${notes.join(' | ')}]`);
          return notes.join(' | ');
        });

        // ── HIL-SERVO-04: 0 → +425 mm in 50 mm jogs, past the clamp at 416.667 mm ──
        const servo = { stops: [], error: null };
        if (LONG_TRAVEL) try {
          await page.goto(CONTROL_URL);
          await recordToasts(page);
          await H.prepareManualControl(page);
          let since = await liveNow(page);
          let target = 0;
          for (let i = 0; i < 8; i += 1) {
            target += 50;
            const r = await jogTo(page, 50, LEG_SPEED, target);
            servo.stops.push({ target, raw: r.raw, p: r.p, fault: r.fault, ok: r.ok });
            console.log(`    [SERVO-04] at ${target} mm: wire ${f3(r.raw)} (read as ${f3(r.p)}), fault ${r.fault}${r.ok ? '' : ' (never settled)'}`);
            if (!r.ok) throw new Error(`the jog to ${target} mm ${r.fault && r.fault !== 'NONE' ? `faulted ${r.fault}` : 'never settled'} at ${f3(r.p)} mm, before the clamp`);
          }
          const tLast = await pageNow(page);
          since = await liveNow(page);
          target = 425;
          const last = await jogTo(page, 25, LEG_SPEED, target);
          await waitPageTime(page, 1500);
          const pts = unwrapSeries(await liveSince(page, since), 400);
          const top = pts.reduce((a, x) => Math.max(a, x.u), -Infinity);
          const atClamp = pts.filter((x) => Math.abs(x.u - clampMm) <= 1.5 / k.enc);
          const spAtClamp = atClamp.length ? atClamp[atClamp.length - 1].usp : NaN;
          servo.final = {
            ok: last.ok,
            fault: last.fault,
            top,
            clampSamples: atClamp.length,
            clampMs: atClamp.length ? Math.round((atClamp[atClamp.length - 1].t - atClamp[0].t) * 1000) : 0,
            setpoint: spAtClamp,
            end: pts.length ? pts[pts.length - 1] : null,
            readout: await readout(page, 'Machine Position'),
            badges: await badges(page),
            toasts: await toastsSince(page, tLast),
          };
          servo.stuck = atClamp.length > 0 && servo.final.clampMs >= 500 && !(top > clampMm + 0.01);
          console.log(`    [SERVO-04] +25 to 425 mm: ${JSON.stringify({ ...servo.final, end: undefined })}, end ${f3(servo.final.end?.u)} mm`);

          // Clear the stall and jog back 20 mm: does the reading follow?
          if (servo.final.badges.Fault === 'SERVO_STALL' || (servo.final.badges.Fault ?? 'NONE') !== 'NONE') {
            await press(page.getByRole('button', { name: /^(Clear stall \(disable motion\)|Disable motion)$/ }));
            await awaitBadges(page, (x) => x.Fault === 'NONE', { what: 'Fault: NONE after the disable' });
          }
          await enableMotion(page);
          await waitPageTime(page, 500);
          const before = await liveSample(page);
          const sinceBack = await liveNow(page);
          const tBack = await pageNow(page);
          const backFrom = servo.stuck ? clampMm : servo.final.end?.u ?? NaN;
          const back = await jogTo(page, -20, 10, backFrom - 20);
          await waitPageTime(page, 1000);
          const bpts = unwrapSeries(await liveSince(page, sinceBack), backFrom);
          const lowest = bpts.reduce((a, x) => Math.min(a, x.u), Infinity);
          servo.back = {
            from: before?.machinePosition,
            ok: back.ok,
            fault: back.fault,
            lowest,
            followed: Number.isFinite(lowest) ? backFrom - lowest : NaN,
            readout: await readout(page, 'Machine Position'),
            badges: await badges(page),
            toasts: await toastsSince(page, tBack),
          };
          console.log(`    [SERVO-04] jog −20 mm at 10 mm/s from ${f3(backFrom)} mm: ${JSON.stringify(servo.back)}`);
        } catch (e) {
          servo.error = e;
        }
        await safeStop(page);
        // Leave the bench sane, and show what clears the clamp: a reboot (the encoder is re-zeroed at boot).
        if (servo.stuck) {
          try {
            await H.reboot(page);
            await page.goto(CONTROL_URL);
            const bb = await awaitBadges(page, (x) => x.Fault && x.Fault !== '—', { what: 'the state after the reboot' });
            await waitPageTime(page, 500);
            servo.afterReboot = `after a reboot the reading is ${f3((await liveSample(page))?.machinePosition)} mm, Fault ${bb.Fault}`;
          } catch (e) {
            servo.afterReboot = `the reboot after the stick failed: ${errText(e)}`;
          }
          console.log(`    [SERVO-04] ${servo.afterReboot}`);
        }

        if (!LONG_TRAVEL) {
          b.blocked(
            'HIL-SERVO-04',
            `the encoder's clamp is ${ENCODER_LIMIT_COUNTS} counts = ${f3(clampMm)} revolutions of the shaft (whatever the profile's ` +
              'counts/mm), outside the 60 mm (60-revolution) motion envelope this suite keeps; nothing but homing on an endstop sets ' +
              'the count (dev_servo.c:1560-1569), and the bench has none. With the envelope lifted (E2E_HIL_LONG_TRAVEL=1, a free ' +
              `shaft and someone at STOP), jog +425 mm in 50 mm steps at ${LEG_SPEED} mm/s: expected a position past the range ` +
              `refused or a clean fault; code predicts the reading sticks at ${f3(clampMm)} mm (BUG-9: HAL_encoder.c sets ` +
              'offset = limit, not limit − raw), SERVO_STALL trips on the stalled reading, and a jog back does not recover it',
          );
        } else await b.check('HIL-SERVO-04', async () => {
          if (servo.error && !servo.final) throw servo.error;
          const fin = servo.final;
          const text =
            `clamp ${ENCODER_LIMIT_COUNTS} counts = ${f3(clampMm)} mm; jog to 425 mm: top ${f3(fin.top)} mm, ` +
            `${fin.clampSamples} samples (${fin.clampMs} ms) at the clamp with the setpoint at ${f3(fin.setpoint)} mm, ` +
            `then ${JSON.stringify(fin.badges)}, readout '${fin.readout.text}' (the wire aliases above ${f3(POS_MAX_MM)} mm), toasts ${toastText(fin.toasts)}` +
            (servo.back
              ? `; after clearing, jog −20 mm: reading moved ${f3(servo.back.followed)} mm (lowest ${f3(servo.back.lowest)}), ` +
                `${servo.back.ok ? 'settled' : `not settled (fault ${servo.back.fault})`}, then ${JSON.stringify(servo.back.badges)}, toasts ${toastText(servo.back.toasts)}`
              : '') +
            (servo.afterReboot ? `; ${servo.afterReboot}` : '') +
            (servo.error ? `; stopped: ${errText(servo.error)}` : '');
          if (!servo.stuck) {
            // The reading went past the clamp, or the machine refused the move with a word: either way it did not stick.
            if (fin.top > clampMm + 0.01) return `no stick, the reading went past ${f3(clampMm)} mm: ${text}`;
            const refused = fin.toasts.filter((t) => t.type === 'WARN' || t.type === 'ERROR');
            assert(
              refused.length > 0 && (fin.badges.Fault ?? 'NONE') === 'NONE',
              `HARNESS: the reading never reached the clamp (top ${f3(fin.top)} mm) and nothing refused the move [${text}]`,
            );
            return `refused before the clamp: ${text}`;
          }
          const recovered = servo.back && servo.back.ok && servo.back.followed >= 19;
          assert(
            recovered,
            `the encoder reading stuck at ${f3(clampMm)} mm and did not recover when jogged back ` +
              `(BUG-9: HAL_encoder.c sets offset = limit, not limit − raw, so the reading stays clamped until the raw count falls below 0) [${text}]`,
          );
          return `faulted cleanly and recovered: ${text}`;
        });

        assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      } catch (e) {
        err = await withMachineState(page, e);
      } finally {
        await safeStop(page);
        await motionOff(page);
        if (tricked && !restored) restoreErr = await restoreBench(page, browser, k.cfg, 'HIL-TRAVEL-2');
        await browser.close().catch(() => {});
        b.finish(err);
      }
      if (restoreErr) throw restoreErr;
      if (err) throw err;
      v.settle();
    },
  };

  return [travel1, travel2];
}
