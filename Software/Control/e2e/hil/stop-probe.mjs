/* global console, setTimeout, setInterval, clearInterval, performance, document */
/**
 * In-page probes for HIL-STOP (e2e/hil/stop.mjs): the timing-sensitive parts
 * (pressing STOP 2 s into a jog, watching the live stream at 10 ms, catching
 * the Live screen before the machine's first state) run inside the page, so
 * Playwright's own round trips do not blur what is measured.
 *
 * Times are wall-clock ms on the page (`performance.timeOrigin +
 * performance.now()`), the base the app's log uses (src/diagnostics/log.ts,
 * EPOCH_MS), so a trace lines up with the acks in `__madLog`.
 */
import { APP_URL, DEVICE_WAIT_MS, connectToSil, press } from '../fixtures.mjs';
import { readProfile } from '../hil-profile.mjs';

/** The page's wall clock, in the app log's time base. */
export const pageNow = (page) => page.evaluate(() => performance.timeOrigin + performance.now());

/** The newest live sample at full precision (src/store/liveBuffer.ts). */
export const liveSample = (page) => page.evaluate(() => globalThis.__madLive?.latest() ?? null);

/**
 * Record every toast the store raises from now on (the emergency-stop toast
 * never passes through `notify`, so the log alone does not see it, and a
 * toast on screen dismisses itself after 8 s).
 */
export async function recordToasts(page) {
  await page.evaluate(async () => {
    if (globalThis.__stopToasts) return;
    const { useStore } = await import('/src/store/useStore.ts');
    const seen = new Set();
    const list = [];
    globalThis.__stopToasts = list;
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

/** Toasts raised at or after page time `t`. */
export const toastsSince = (page, t) =>
  page.evaluate((t0) => (globalThis.__stopToasts ?? []).filter((x) => x.t >= t0), t);

/** Proto acks/nacks of a write (`WRITE_MOTION_ENABLE`, `WRITE_MANUAL_MOVE`) logged at or after `t`. */
export function writeReplies(entries, cmd, t) {
  return entries.filter(
    (e) => e.cat === 'proto' && (e.tag === 'ack' || e.tag === 'nack') && String(e.msg ?? '').startsWith(cmd) && e.t >= t,
  );
}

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

/** The Live motion toggle, whatever it currently offers. */
export const motionButton = (page) =>
  page.getByRole('button', { name: /^(Enable motion|Disable motion|Clear stall \(disable motion\)|Motion …)$/ });

/**
 * Hold still for `ms` and report how far the live position strayed from its
 * first reading (mm). Sampled every 20 ms in the page.
 */
export function holdFor(page, ms) {
  return page.evaluate(async (dur) => {
    const now = () => performance.now();
    const t0 = now();
    const xs = [];
    while (now() - t0 < dur) {
      const s = globalThis.__madLive?.latest();
      if (s && Number.isFinite(s.machinePosition)) xs.push(s.machinePosition);
      await new Promise((r) => setTimeout(r, 20));
    }
    if (!xs.length) return { n: 0, first: NaN, last: NaN, maxDev: NaN, ms: dur };
    const first = xs[0];
    return { n: xs.length, first, last: xs[xs.length - 1], maxDev: Math.max(...xs.map((x) => Math.abs(x - first))), ms: dur };
  }, ms);
}

/**
 * Sample the live position every 10 ms in the page until `stopRecorder`:
 * [page wall-clock ms, position mm] pairs, one per change.
 */
export function startRecorder(page) {
  return page.evaluate(() => {
    const rec = { t0: performance.timeOrigin + performance.now(), pts: [], last: null };
    globalThis.__stopRec = rec;
    rec.timer = setInterval(() => {
      const s = globalThis.__madLive?.latest();
      if (!s || !Number.isFinite(s.machinePosition)) return;
      if (rec.last !== s.machinePosition) {
        rec.pts.push([performance.timeOrigin + performance.now(), s.machinePosition]);
        rec.last = s.machinePosition;
      }
    }, 10);
    return rec.t0;
  });
}

export function stopRecorder(page) {
  return page.evaluate(() => {
    const rec = globalThis.__stopRec;
    if (!rec) return null;
    clearInterval(rec.timer);
    globalThis.__stopRec = null;
    return { t0: rec.t0, t1: performance.timeOrigin + performance.now(), pts: rec.pts };
  });
}

/**
 * In the page: press `start` (a button by exact text or test id; null for
 * none), sample the live stream every 10 ms, and press `stop` (`clicks`
 * times, `clickGapMs` apart) once `stopAfterMs` has passed or the position
 * has moved `stopAfterTravelMm` from where it was. Keep watching for
 * `watchMs` after the first stop click.
 *
 * Returns { p0, t0, tStop, stopClicks, trace: [[ms from t0, position mm,
 * setpoint mm, Motion badge]], error }.
 */
export function traceMove(page, opts) {
  return page.evaluate(
    async ({ start, stop, stopAfterMs, stopAfterTravelMm, timeoutMs, watchMs, clicks, clickGapMs }) => {
      const now = () => performance.timeOrigin + performance.now();
      const txt = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
      const find = (spec) =>
        spec.testId
          ? document.querySelector(`[data-testid="${spec.testId}"]`)
          : ([...document.querySelectorAll('button')].find((b) => txt(b) === spec.text) ?? null);
      const motionBadge = () =>
        [...document.querySelectorAll('.badge')].map(txt).find((t) => t.startsWith('Motion:')) ?? null;
      const live = () => globalThis.__madLive?.latest() ?? null;
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const first = live();
      const out = { p0: first ? first.machinePosition : NaN, t0: now(), tStop: null, stopClicks: [], trace: [], error: null };
      if (start) {
        const b = find(start);
        if (!b || b.disabled) return { ...out, error: `no enabled ${JSON.stringify(start)} to press` };
        b.click();
      }
      out.t0 = now();
      for (;;) {
        const t = now();
        const s = live();
        out.trace.push([Math.round((t - out.t0) * 10) / 10, s?.machinePosition ?? null, s?.machineSetpoint ?? null, motionBadge()]);
        if (out.tStop === null) {
          const due =
            (stopAfterMs !== null && t - out.t0 >= stopAfterMs) ||
            (stopAfterTravelMm !== null && s !== null && Math.abs(s.machinePosition - out.p0) >= stopAfterTravelMm);
          if (due || t - out.t0 >= timeoutMs) {
            if (!due) out.error = `the stop condition never came within ${timeoutMs} ms`;
            out.tStop = now();
            for (let i = 0; i < clicks; i += 1) {
              if (i) await sleep(clickGapMs);
              const b = find(stop);
              if (!b) {
                out.error = `no ${JSON.stringify(stop)} to press`;
                break;
              }
              b.click();
              out.stopClicks.push(Math.round((now() - out.t0) * 10) / 10);
            }
          }
        } else if (t - out.tStop >= watchMs) {
          break;
        }
        await sleep(10);
      }
      return out;
    },
    {
      start: opts.start ?? null,
      stop: opts.stop,
      stopAfterMs: opts.stopAfterMs ?? null,
      stopAfterTravelMm: opts.stopAfterTravelMm ?? null,
      timeoutMs: opts.timeoutMs ?? 10_000,
      watchMs: opts.watchMs ?? 2000,
      clicks: opts.clicks ?? 1,
      clickGapMs: opts.clickGapMs ?? 0,
    },
  );
}

/**
 * What a trace says about a stop: the motion-enable ack after the press, how
 * soon the position settled (to `tolMm` of where it ended), how soon the
 * badge read disabled, and how far the carriage went.
 */
export function analyseStop(r, entries, { tolMm }) {
  const stopRel = r.tStop - r.t0;
  const replies = writeReplies(entries, 'WRITE_MOTION_ENABLE', r.tStop - 1);
  const ack = replies.find((e) => e.tag === 'ack') ?? null;
  const nack = replies.find((e) => e.tag === 'nack') ?? null;
  const ackRel = ack ? ack.t - r.t0 : null;
  const pts = r.trace.filter((x) => Number.isFinite(x[1]));
  const final = pts.length ? pts[pts.length - 1][1] : NaN;
  let stableFrom = pts.length ? pts[0][0] : NaN;
  for (let i = pts.length - 1; i >= 0; i -= 1) {
    if (Math.abs(pts[i][1] - final) > tolMm) {
      stableFrom = i + 1 < pts.length ? pts[i + 1][0] : NaN;
      break;
    }
  }
  const endRel = pts.length ? pts[pts.length - 1][0] : NaN;
  const badgeAt = r.trace.find((x) => x[0] >= stopRel && x[3] === 'Motion: disabled');
  const atStop = pts.filter((x) => x[0] <= stopRel).pop();
  return {
    ack,
    nack,
    ackRel,
    ackMs: ackRel === null ? null : ackRel - stopRel,
    stopRel,
    final,
    travel: final - r.p0,
    posAtStop: atStop ? atStop[1] : NaN,
    setpointAtStop: atStop ? atStop[2] : NaN,
    coastMm: atStop ? final - atStop[1] : NaN,
    stableAfterAckMs: ackRel === null ? null : stableFrom - ackRel,
    flatForMs: endRel - stableFrom,
    badgeMs: badgeAt ? badgeAt[0] - stopRel : null,
  };
}

/** Round to 3 decimals for a note. */
export const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : String(x));
/** Round to whole ms for a note. */
export const ms = (x) => (Number.isFinite(x) ? `${Math.round(x)} ms` : String(x));

/**
 * In the page, from a click on Connect's primary button: open Live and watch
 * it at ~5 ms until the machine's first state has been on screen for 300 ms.
 * Records every frame the controls are on screen while the state is
 * unknown (Motion badge '—') and what they were.
 */
export function watchStateUnlock(page, maxMs) {
  return page.evaluate(async (budget) => {
    const now = () => performance.now();
    const t0 = now();
    const txt = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const WAIT = 'Waiting for the machine to report its state — controls unlock when it does.';
    const live = [...document.querySelectorAll('nav.nav a')].find((a) => txt(a) === 'Live');
    if (live) live.click();
    const snap = () => {
      const h1 = [...document.querySelectorAll('h1')].find((h) => txt(h) === 'Live');
      const panel = [...document.querySelectorAll('.panel')].find((p) => txt(p.querySelector('h2')) === 'Controls');
      const estop = document.querySelector('[data-testid="estop"]');
      const s = {
        connected: Boolean(document.querySelector('.statusbar .dot.connected')),
        estop: estop ? { visible: estop.offsetParent !== null, disabled: estop.disabled } : null,
        banner: document.querySelector('[data-testid="firmware-compat"]')?.getAttribute('data-kind') ?? null,
      };
      if (!h1 || !panel) return { ...s, controls: null };
      const controls = [
        ...[...panel.querySelectorAll('button')].map((b) => ({ name: txt(b), disabled: b.disabled })),
        ...[...panel.querySelectorAll('label.field')].map((l) => ({ name: txt(l), disabled: l.querySelector('input')?.disabled ?? null })),
      ];
      const badgeOf = {};
      for (const b of document.querySelectorAll('.badge')) {
        const m = txt(b).match(/^(Motion|Test|Fault|Restriction): (.*)$/);
        if (m) badgeOf[m[1]] = m[2];
      }
      return { ...s, controls, badges: badgeOf, waiting: txt(panel).includes(WAIT) };
    };
    const out = {
      clickedLive: Boolean(live),
      unknownFrames: 0,
      unknownFirstMs: null,
      unknownLastMs: null,
      knownAtMs: null,
      violations: [],
      estopUnknown: { frames: 0, missing: 0, disabled: 0 },
      // The compat banner says 'checking' from the moment Connect is pressed
      // (useStore.ts, connectOnce: connection 'connecting' and CHECKING are set
      // together), and STOP is drawn only once connected (App.tsx): so only
      // the banner's frames while connected are STOP's to show.
      bannerFrames: { checking: 0, withEstop: 0, connecting: 0 },
      namesUnknown: null,
      afterKnown: null,
    };
    const note = (msg) => {
      if (out.violations.length < 20 && !out.violations.includes(msg)) out.violations.push(msg);
    };
    while (now() - t0 < budget) {
      const s = snap();
      const t = Math.round(now() - t0);
      if (s.banner === 'checking' && !s.connected) out.bannerFrames.connecting += 1;
      if (s.banner === 'checking' && s.connected) {
        out.bannerFrames.checking += 1;
        if (s.estop && s.estop.visible && !s.estop.disabled) out.bannerFrames.withEstop += 1;
      }
      if (s.controls) {
        if (s.badges.Motion === '—') {
          out.unknownFrames += 1;
          out.unknownFirstMs ??= t;
          out.unknownLastMs = t;
          out.namesUnknown ??= s.controls.map((c) => c.name);
          for (const c of s.controls) if (c.disabled !== true) note(`${c.name} enabled while the state was unknown`);
          for (const k of ['Test', 'Fault', 'Restriction']) if (s.badges[k] !== '—') note(`badge ${k}: ${s.badges[k]} while Motion was —`);
          if (!s.waiting) note('no waiting text while the state was unknown');
          out.estopUnknown.frames += 1;
          if (!s.estop || !s.estop.visible) out.estopUnknown.missing += 1;
          else if (s.estop.disabled) out.estopUnknown.disabled += 1;
        } else if (out.knownAtMs === null) {
          out.knownAtMs = t;
        } else if (t - out.knownAtMs >= 300) {
          out.afterKnown = { controls: s.controls, badges: s.badges, waiting: s.waiting };
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 5));
    }
    return out;
  }, maxMs);
}

/** Disconnect through Connect and connect again: the port open resets (reboots) the P2. */
export async function reboot(page) {
  await page.goto(`${APP_URL}#/connect`);
  await press(page.getByRole('button', { name: 'Disconnect', exact: true }));
  await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
  await connectToSil(page);
}

/**
 * The profile as the machine answers it now. hil-profile's readProfile
 * returns the store's cached copy when there is one (it polls for a non-null
 * config right after pressing Read), which after a reboot is the old
 * session's: clear it first so only the device's answer can fill it.
 */
export async function freshProfile(page) {
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    useStore.setState({ config: null });
  });
  return readProfile(page);
}

/** Best-effort STOP through the store (no UI needed): every exit path of a scenario runs it. */
export async function safeStop(page) {
  try {
    await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      const s = useStore.getState();
      if (s.connection === 'connected') await s.emergencyStop();
    });
  } catch (err) {
    console.log(`    (safe stop: ${err instanceof Error ? err.message : String(err)})`);
  }
}

/** Typing into a Live number field (Jog / Speed). */
export async function setLiveField(page, label, value) {
  await page.locator('label.field', { hasText: label }).locator('input').fill(String(value));
}

/** Wait until the predicate holds on the page's Live badges, polling every 100 ms (host time). */
export async function awaitBadges(page, pred, { timeoutMs = DEVICE_WAIT_MS, what = 'the badges' } = {}) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await badges(page);
    if (pred(last)) return last;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${what} never came within ${timeoutMs} ms (last ${JSON.stringify(last)})`);
}
