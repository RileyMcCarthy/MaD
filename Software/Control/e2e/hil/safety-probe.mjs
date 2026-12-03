/* global console, setTimeout, setInterval, clearInterval, performance, document, URL */
/**
 * In-page probes and small helpers shared by the HIL safety modules
 * (stop.mjs, test-abort.mjs, fault-inject.mjs, extras-safety.mjs), for main's
 * Control page (#344), protocol 4 and the two-port bench.
 *
 * The timing-sensitive parts (pressing STOP 2 s into a jog, watching the live
 * stream at 10 ms, catching Control before the machine's first state) run
 * inside the page, so Playwright's own round trips do not blur what is
 * measured. Times are wall-clock ms on the page (`performance.timeOrigin +
 * performance.now()`), the base the app's log uses (src/diagnostics/log.ts,
 * EPOCH_MS), so a trace lines up with the acks in `__madLog`.
 */
import { APP_URL, DEVICE_WAIT_MS, press, enableMotion, pageClock, waitPageTime } from '../fixtures.mjs';
import { BenchFault } from './verdicts.mjs';

/** The page's wall clock, in the app log's time base. */
export const pageNow = (page) => page.evaluate(() => performance.timeOrigin + performance.now());

/** The newest live sample at full precision (src/store/liveBuffer.ts). */
export const liveSample = (page) => page.evaluate(() => globalThis.__madLive?.latest() ?? null);

/** Round to 3 decimals for a note. */
export const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : String(x));
/** Round to whole ms for a note. */
export const ms = (x) => (Number.isFinite(x) ? `${Math.round(x)} ms` : String(x));

// ── Profiles in main's format (src/domain/legacyProfile.ts refuses the old one) ──

/** A linear move to an absolute Sample position (mm) at `velocity` (mm/s). */
export const lin = (position, velocity) => ({ moveType: 'linear', moveParameters: { position, velocity, time: 0 } });
/** A dwell of `ms` milliseconds. */
export const dwell = (ms) => ({ moveType: 'dwell', moveParameters: { position: 0, velocity: 0, time: ms } });
/**
 * A sample profile. Max force stays under the bench's 5 N Tensile Force Max,
 * so the runner's 'Run past the limits?' dialog asks only when a scenario
 * means it to (the load cell reads about -1.18 N with nothing on it).
 */
export const sampleProfile = (serial, extra = {}) => ({
  serial, maxForce: 4, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5, ...extra,
});

// ── The app log ──

export const tagged = (entries, cat, tag) => entries.filter((e) => e.cat === cat && e.tag === tag);
/** Logged outgoing frames of one write command (worker `tx`, msg `NAME(id)`). */
export const txOf = (entries, name) => tagged(entries, 'proto', 'tx').filter((e) => String(e.msg ?? '').startsWith(`${name}(`));
/** Proto acks/nacks of a write (`WRITE_MOTION_ENABLE`, `WRITE_MANUAL_MOVE`) logged at or after `t`. */
export function writeReplies(entries, cmd, t) {
  return entries.filter(
    (e) => e.cat === 'proto' && (e.tag === 'ack' || e.tag === 'nack') && String(e.msg ?? '').startsWith(cmd) && e.t >= t,
  );
}

// ── Toasts ──

/**
 * Record every toast the store raises from now on (the emergency-stop toast
 * never passes through `notify`, so the log alone does not see it, and a
 * toast on screen dismisses itself after 8 s). Survives reconnects and
 * reboots on the same page (the store is the page's).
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

// ── Control: badges, banner, controls ──

/** Control's state badges, as { Motion, Test, Fault, Restriction } (text after the colon). */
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

/** Control's motion toggle, whatever it currently offers. */
export const motionButton = (page) =>
  page.getByRole('button', { name: /^(Enable motion|Disable motion|Clear stall \(disable motion\)|Motion …)$/ });

/**
 * What Control shows about the machine: the status banner
 * ([data-testid=machine-status]: tone, title, detail), the badges with their
 * classes and titles, the fault hint, the motion button, and every manual
 * control with its disabled state and title.
 */
export function controlView(page) {
  return page.evaluate(() => {
    const txt = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const banner = document.querySelector('[data-testid="machine-status"]');
    const badgeList = [...document.querySelectorAll('span.badge')].map((b) => ({
      text: txt(b), cls: b.className, title: b.getAttribute('title'),
    }));
    const badge = (p) => badgeList.find((b) => b.text.startsWith(p)) ?? null;
    const panel = [...document.querySelectorAll('.panel')].find((p) => txt(p.querySelector('h2')) === 'Controls');
    const controls = panel
      ? [
          ...[...panel.querySelectorAll('button')].map((b) => ({ name: txt(b), disabled: b.disabled, title: b.getAttribute('title'), cls: b.className })),
          ...[...panel.querySelectorAll('label.field')].map((l) => ({ name: txt(l), disabled: l.querySelector('input')?.disabled ?? null, title: null, cls: '' })),
        ]
      : null;
    const motionBtn = controls?.find((c) => /^(Enable motion|Disable motion|Clear stall \(disable motion\)|Motion …)$/.test(c.name)) ?? null;
    return {
      banner: banner
        ? { tone: banner.getAttribute('data-tone'), title: txt(banner.querySelector('.machine-status-title')), detail: txt(banner.querySelector('.machine-status-detail')) }
        : null,
      motion: badge('Motion:'),
      test: badge('Test:'),
      fault: badge('Fault:'),
      restriction: badge('Restriction:'),
      hint: txt(document.querySelector('[data-testid="live-fault-hint"]')) || null,
      motionButton: motionBtn,
      controls,
    };
  });
}

/** The manual controls #344 locks while motion cannot move the gantry. */
export const MOVE_CONTROLS = ['Home', '0.1 mm', '1 mm', '5 mm', '10 mm', '− Jog down', '+ Jog up', 'Jog (mm)', 'Speed (mm/s)'];
/** The ones that carry the reason as their title (Control.tsx: Home and the two jogs). */
export const TITLED_CONTROLS = ['Home', '− Jog down', '+ Jog up'];

/** Typing into a Control number field (Jog / Speed). Motion must be on: #344 locks them otherwise. */
export async function setField(page, label, value) {
  await page.locator('label.field', { hasText: label }).locator('input').fill(String(value));
}

/** Wait until the predicate holds on Control's badges, polling every 100 ms (host time). */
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

/** Control, with a known state (any Motion badge but '—'). */
export async function gotoControl(page) {
  await page.goto(`${APP_URL}#/control`);
  await page.getByText(/^Motion: (enabled|disabled)$/).waitFor({ timeout: DEVICE_WAIT_MS });
}

// ── Recording the live stream ──

/**
 * Sample the live position every 10 ms in the page until `stopRecorder`:
 * [page wall-clock ms, position mm] pairs, one per change. With `guardMm`,
 * a move of more than that from the first reading sends STOP at once (a
 * check that should see nothing move must not let anything run away).
 */
export function startRecorder(page, { guardMm = null } = {}) {
  return page.evaluate(async (guard) => {
    const { useStore } = await import('/src/store/useStore.ts');
    const rec = { t0: performance.timeOrigin + performance.now(), pts: [], last: null, tripped: false };
    globalThis.__stopRec = rec;
    rec.timer = setInterval(() => {
      const s = globalThis.__madLive?.latest();
      if (!s || !Number.isFinite(s.machinePosition)) return;
      if (rec.last !== s.machinePosition) {
        rec.pts.push([performance.timeOrigin + performance.now(), s.machinePosition]);
        rec.last = s.machinePosition;
      }
      if (guard !== null && !rec.tripped && Math.abs(s.machinePosition - rec.pts[0][1]) > guard) {
        rec.tripped = true;
        void useStore.getState().emergencyStop();
      }
    }, 10);
    return rec.t0;
  }, guardMm);
}

export function stopRecorder(page) {
  return page.evaluate(() => {
    const rec = globalThis.__stopRec;
    if (!rec) return null;
    clearInterval(rec.timer);
    globalThis.__stopRec = null;
    return { t0: rec.t0, t1: performance.timeOrigin + performance.now(), pts: rec.pts, tripped: rec.tripped };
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
 * target mm (the move's end), Motion badge]], error }.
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

// ── The window before the machine's first state ──

/**
 * In the page: watch Control at ~5 ms until the machine's first state has
 * been on screen for 300 ms. Records every frame the controls are on screen
 * while the state is unknown (Motion badge '—') and what they showed.
 *
 *   clickControl  click the sidebar's 'Control' link first (a fresh Connect
 *                 from the Connect page);
 *   armed         false: ignore a known state until the page has been seen
 *                 disconnected or unknown (the watch is started before a
 *                 reboot, on a page that still shows the old session).
 */
export function watchStateUnlock(page, { maxMs = DEVICE_WAIT_MS, clickControl = false, armed = true } = {}) {
  return page.evaluate(
    async ({ budget, clickControl, armedAtStart }) => {
      const now = () => performance.now();
      const t0 = now();
      const txt = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
      const link = [...document.querySelectorAll('nav.nav a')].find((a) => txt(a) === 'Control');
      if (clickControl && link) link.click();
      const snap = () => {
        const h1 = [...document.querySelectorAll('h1')].find((h) => txt(h) === 'Control');
        const panel = [...document.querySelectorAll('.panel')].find((p) => txt(p.querySelector('h2')) === 'Controls');
        const estop = document.querySelector('[data-testid="estop"]');
        const bannerEl = document.querySelector('[data-testid="machine-status"]');
        const s = {
          connected: Boolean(document.querySelector('.statusbar .dot.connected')),
          estop: estop ? { visible: estop.offsetParent !== null, disabled: estop.disabled } : null,
          compat: document.querySelector('[data-testid="firmware-compat"]')?.getAttribute('data-kind') ?? null,
          banner: bannerEl
            ? {
                tone: bannerEl.getAttribute('data-tone'),
                title: txt(bannerEl.querySelector('.machine-status-title')),
                detail: txt(bannerEl.querySelector('.machine-status-detail')),
              }
            : null,
        };
        if (!h1 || !panel) return { ...s, controls: null };
        const controls = [
          ...[...panel.querySelectorAll('button')].map((b) => ({ name: txt(b), disabled: b.disabled, title: b.getAttribute('title') })),
          ...[...panel.querySelectorAll('label.field')].map((l) => ({ name: txt(l), disabled: l.querySelector('input')?.disabled ?? null, title: null })),
        ];
        const badgeOf = {};
        for (const b of document.querySelectorAll('.badge')) {
          const m = txt(b).match(/^(Motion|Test|Fault|Restriction): (.*)$/);
          if (m) badgeOf[m[1]] = m[2];
        }
        return { ...s, controls, badges: badgeOf };
      };
      const out = {
        clickedControl: Boolean(link) || !clickControl,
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
        unknownBanner: null,
        unknownTitles: null,
        afterKnown: null,
        armedAtMs: armedAtStart ? 0 : null,
      };
      let armed = armedAtStart;
      const note = (msg) => {
        if (out.violations.length < 20 && !out.violations.includes(msg)) out.violations.push(msg);
      };
      while (now() - t0 < budget) {
        const s = snap();
        const t = Math.round(now() - t0);
        if (!armed && (!s.connected || (s.badges && s.badges.Motion === '—'))) {
          armed = true;
          out.armedAtMs = t;
        }
        if (s.compat === 'checking' && !s.connected) out.bannerFrames.connecting += 1;
        if (s.compat === 'checking' && s.connected) {
          out.bannerFrames.checking += 1;
          if (s.estop && s.estop.visible && !s.estop.disabled) out.bannerFrames.withEstop += 1;
        }
        if (armed && s.controls) {
          if (s.badges.Motion === '—') {
            out.unknownFrames += 1;
            out.unknownFirstMs ??= t;
            out.unknownLastMs = t;
            out.namesUnknown ??= s.controls.map((c) => c.name);
            out.unknownBanner ??= s.banner;
            out.unknownTitles ??= Object.fromEntries(s.controls.filter((c) => c.title !== null).map((c) => [c.name, c.title]));
            for (const c of s.controls) if (c.disabled !== true) note(`${c.name} enabled while the state was unknown`);
            for (const k of ['Test', 'Fault', 'Restriction']) if (s.badges[k] !== '—') note(`badge ${k}: ${s.badges[k]} while Motion was —`);
            const b = s.banner;
            if (!b || b.tone !== 'unknown' || b.title !== 'Waiting for the machine' || b.detail !== 'Controls unlock once the machine reports its state.') {
              note(`banner while unknown: ${JSON.stringify(b)}`);
            }
            for (const name of ['Home', '− Jog down', '+ Jog up']) {
              const c = s.controls.find((x) => x.name === name);
              if (c && c.title !== 'Waiting for the machine to report its state.') note(`${name} title while unknown: ${JSON.stringify(c.title)}`);
            }
            out.estopUnknown.frames += 1;
            if (!s.estop || !s.estop.visible) out.estopUnknown.missing += 1;
            else if (s.estop.disabled) out.estopUnknown.disabled += 1;
          } else if (out.knownAtMs === null) {
            out.knownAtMs = t;
          } else if (t - out.knownAtMs >= 300) {
            out.afterKnown = { controls: s.controls, badges: s.badges, banner: s.banner };
            break;
          }
        }
        await new Promise((r) => setTimeout(r, 5));
      }
      return out;
    },
    { budget: maxMs, clickControl, armedAtStart: armed },
  );
}

/**
 * What the controls must read once the state is known (machineStatus.ts and
 * Control.tsx): with motion off, the zero buttons and Enable unlock while
 * Home, the jogs, the presets and the fields stay locked with the title
 * 'Enable motion first.'; with motion on and nothing faulted or running,
 * everything unlocks. Returns the problems.
 */
export function knownStateProblems(afterKnown) {
  const bad = [];
  if (!afterKnown) return ['the state never arrived'];
  const { controls, badges: b, banner } = afterKnown;
  const c = (name) => controls.find((x) => x.name === name);
  const quiet = b.Fault === 'NONE' && b.Test === 'idle';
  if (!quiet) return [`not a quiet machine to judge the unlock on: ${JSON.stringify(b)}`];
  for (const name of ['Zero force', 'Zero length']) if (c(name)?.disabled !== false) bad.push(`${name} still disabled`);
  const toggle = controls.find((x) => /^(Enable motion|Disable motion)$/.test(x.name));
  if (!toggle || toggle.disabled) bad.push(`motion toggle ${toggle ? 'disabled' : 'missing'} (${controls.map((x) => x.name).join(', ')})`);
  if (b.Motion === 'disabled') {
    for (const name of MOVE_CONTROLS) if (c(name)?.disabled !== true) bad.push(`${name} unlocked with motion off`);
    for (const name of TITLED_CONTROLS) if (c(name)?.title !== 'Enable motion first.') bad.push(`${name} title ${JSON.stringify(c(name)?.title)} with motion off`);
    if (banner?.tone !== 'off') bad.push(`banner ${JSON.stringify(banner)} with motion off`);
  } else {
    for (const name of MOVE_CONTROLS) if (c(name)?.disabled !== false) bad.push(`${name} still locked with motion on`);
  }
  return bad;
}

// ── Runs on Control ──

/** The runner panel on Control (h2 'New test'). */
export const runnerPanel = (page) => page.locator('.panel', { has: page.locator('h2', { hasText: /^New test$/ }) });

/** The runner's message line(s) beside Run test, read without waiting. */
export function runnerMessage(page) {
  return page.evaluate(() => {
    const b = document.querySelector('[data-testid="run-test"]');
    return [...(b?.parentElement?.querySelectorAll('span.muted') ?? [])].map((s) => (s.textContent ?? '').trim()).join(' | ');
  });
}

/**
 * On Control, pick a sample and a motion profile by id. The runner lists the
 * data folder's profiles when it mounts, and a goto to the route the page is
 * on does not remount it: pass through About first.
 */
export async function selectProfiles(page, sampleId, motionId, { remount = true } = {}) {
  if (remount || new URL(page.url()).hash !== '#/control') {
    if (new URL(page.url()).hash === '#/control') await page.goto(`${APP_URL}#/about`);
    await page.goto(`${APP_URL}#/control`);
  }
  const panel = runnerPanel(page);
  const sample = panel.locator('select').nth(0);
  const motion = panel.locator('select').nth(1);
  await sample.locator(`option[value="${sampleId}"]`).waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
  await motion.locator(`option[value="${motionId}"]`).waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
  await sample.selectOption(sampleId);
  await motion.selectOption(motionId);
}

/**
 * Press Run test and answer 'Run past the limits?' with Run anyway if it
 * asks. Unlike H.startRun this does not wait a fixed 1.5 s when nothing asks:
 * it returns as soon as the run is under way (the button reads 'Starting…' or
 * 'Test running…', or the runner has spoken), so a step meant to land inside
 * the upload still can. Returns { asked: [limit issue ids] | null, at } with
 * `at` the page time the run began (the run-test or run-anyway click).
 */
export async function startRunNow(page, { timeoutMs = 3000 } = {}) {
  const before = await runnerMessage(page);
  let at = await pageNow(page);
  await press(page.getByTestId('run-test'));
  const anyway = page.getByTestId('run-anyway');
  const clock = await pageClock(page);
  while ((await clock.elapsed()) < timeoutMs) {
    if (await anyway.count()) {
      const asked = await page.evaluate(() =>
        [...document.querySelectorAll('[data-testid="limit-warnings"] li[data-issue]')].map((li) => li.getAttribute('data-issue')),
      );
      at = await pageNow(page);
      await press(anyway);
      return { asked, at };
    }
    const label = ((await page.getByTestId('run-test').textContent()) ?? '').trim();
    if (label !== 'Run test' || (await runnerMessage(page)) !== before) return { asked: null, at };
    await waitPageTime(page, 20);
  }
  return { asked: null, at };
}

/** Wait for a runner message other than `before` that matches `re`; returns its text. */
export async function awaitRunnerMessage(page, before, re, timeoutMs = 30_000) {
  const clock = await pageClock(page);
  for (;;) {
    const m = await runnerMessage(page);
    if (m !== before && re.test(m)) return m;
    if ((await clock.elapsed()) >= timeoutMs) throw new Error(`the runner never said ${re} within ${timeoutMs} ms (it says '${m}')`);
    await waitPageTime(page, 20);
  }
}

/** The History row of run `name` on #/runs. */
export const rowOf = (page, name) =>
  page.locator('tbody tr').filter({ has: page.locator('td:first-child', { hasText: new RegExp(`^\\s*${name}\\s*$`) }) });

/** Run `name`'s History status (goes to #/runs). */
/** Whether run `name`'s row on Test runs says its data is downloaded (beside its status). */
export async function rowDownloaded(page, name, { timeoutMs = 5000 } = {}) {
  if (new URL(page.url()).hash !== '#/runs') await page.goto(`${APP_URL}#/runs`);
  const row = rowOf(page, name);
  try {
    await row.locator('.badge').first().waitFor({ timeout: timeoutMs });
  } catch {
    return false;
  }
  return (await row.locator('.badge.downloaded').count()) > 0;
}

export async function rowStatus(page, name, { timeoutMs = 5000 } = {}) {
  if (new URL(page.url()).hash !== '#/runs') await page.goto(`${APP_URL}#/runs`);
  const badge = rowOf(page, name).locator('.badge').first();
  try {
    await badge.waitFor({ timeout: timeoutMs });
  } catch {
    return '(no row)';
  }
  return ((await badge.textContent()) ?? '').trim();
}

/** STOP through the store, best effort (no UI needed): every exit path runs it. */
export async function safeStop(page) {
  try {
    if (!page || page.isClosed()) return;
    await Promise.race([
      page.evaluate(async () => {
        const { useStore } = await import('/src/store/useStore.ts');
        const s = useStore.getState();
        if (s.connection === 'connected') await s.emergencyStop();
      }),
      new Promise((r) => setTimeout(r, 5000)),
    ]);
  } catch (err) {
    console.log(`    (safe stop: ${err instanceof Error ? err.message : String(err)})`);
  }
}

/**
 * Turn motion off at the end of a scenario, whatever the screen shows:
 * through the device client (no toast), falling back to STOP. Best effort.
 */
export async function motionOff(page) {
  try {
    if (!page || page.isClosed()) return;
    await Promise.race([
      page.evaluate(async () => {
        const { useStore } = await import('/src/store/useStore.ts');
        if (useStore.getState().connection !== 'connected') return;
        const { deviceClient } = await import('/src/device/session.ts');
        await deviceClient.setMotionEnabled(false);
      }),
      new Promise((r) => setTimeout(r, 5000)),
    ]);
  } catch {
    /* recovery must never mask the scenario's own failure */
  }
}

// ── The machine profile ──

// ── The bench motor ──

/** verdicts.mjs BenchFault: a check the bench's own hardware stopped (BLOCKED). */
export { BenchFault };

/**
 * The bench motor loses steps now and then (every agent's runs since about
 * 02:57 UTC on 2026-11-13: SERVO_STALL or a move that never reaches its
 * setpoint, on moves that tracked to 2 µm before). With the bench profile's
 * own drive polarity nothing in these modules provokes a stall, so one there
 * is the bench's, and a check whose motion it cut short is retried, then
 * BLOCKED with this.
 */
export const BENCH_MOTOR =
  'the bench motor stopped following its trajectory: an unexpected SERVO_STALL with the bench profile\'s own drive ' +
  'polarity, on a move well inside Velocity Max and Acceleration Max (the stall detection did its job; the motor ' +
  'lost steps, as on every agent\'s runs since about 02:57 UTC)';
export const BENCH_MOTOR_FIX =
  'a person must check the drive and motor (heat, current setting, supply, the ENA wire on P6), then rerun';

/** The SERVO_STALL transitions the store logged at or after page time `t` (src/store/useStore.ts logStateTransition). */
export async function stallsSince(H, page, t) {
  const es = (await H.appLogEntries(page)).filter((e) => e.t >= t);
  return tagged(es, 'store', 'machine-state').filter((e) => e.data?.faulted === 'SERVO_STALL');
}

/**
 * Clear a latched stall the way the operator does (a disable), and wait for
 * 'Fault: NONE' and 'Motion: disabled' on the store. Best effort: returns
 * what it saw.
 */
export async function clearBenchStall(page) {
  return page
    .evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      const st = useStore.getState();
      await st.setMotionEnabled(false);
      const t0 = performance.now();
      while (performance.now() - t0 < 5000) {
        const s = useStore.getState().machineState;
        if (s && s.faultedReason === 0 && !s.motionEnabled && !s.testRunning) return 'cleared';
        await new Promise((r) => setTimeout(r, 100));
      }
      return `not cleared: ${JSON.stringify(useStore.getState().machineState)}`;
    })
    .catch((e) => `not cleared: ${e.message}`);
}

/**
 * H.zeroLength, gentler and stall-tolerant: Control with motion on and at
 * rest, a jog back to machine 0 (aimed at +0.1 mm) at `speed` mm/s (H.zeroLength uses 20), then
 * Zero length. A bench stall on the way is cleared and the jog tried again
 * (up to 4 jogs); if machine 0 is still not reached, the gauge is zeroed
 * where the carriage is (the bench has no specimen: machine 0 matters only to
 * keep later moves near where the bench started). Leaves motion enabled, as
 * H.zeroLength does. Returns notes for the log.
 */
export async function zeroAtOrigin(H, page, { speed = 5 } = {}) {
  const notes = [];
  await H.prepareManualControl(page);
  const pos = async () => (await liveSample(page))?.machinePosition ?? NaN;
  for (let i = 0; i < 4; i += 1) {
    const p = await pos();
    if (!Number.isFinite(p) || Math.abs(p) <= 0.5) break;
    if (Math.abs(p) > 60) throw new Error(`HARNESS: machine position ${f3(p)} mm is over 60 mm from 0; not jogging that far`);
    if ((await badges(page)).Motion !== 'enabled') await enableMotion(page);
    // Aimed at +0.1 mm, not 0: until the first Home a move that would end a
    // count below 0 (where the machine powered up) is refused, and a jog aimed
    // at 0 lands within the servo's In-Position Window of it.
    const aim = p > 0 ? 0.1 : 0;
    await setField(page, 'Jog (mm)', Math.abs(p - aim).toFixed(3));
    await setField(page, 'Speed (mm/s)', speed);
    const t = await pageNow(page);
    await press(page.getByRole('button', { name: p > 0 ? '− Jog down' : '+ Jog up', exact: true }));
    const clock = await pageClock(page);
    const budget = (Math.abs(p) / speed) * 1000 + 5000;
    let last = p;
    let still = 0;
    while ((await clock.elapsed()) < budget) {
      await waitPageTime(page, 150);
      const q = await pos();
      if ((await stallsSince(H, page, t)).length) {
        notes.push(`a bench stall on the jog back to 0 at ${f3(q)} mm: ${await clearBenchStall(page)}`);
        break;
      }
      still = Math.abs(q - last) < 0.002 ? still + 1 : 0;
      last = q;
      if (still >= 3 && Math.abs(q - aim) <= 0.05) break;
    }
  }
  const p = await pos();
  if (!(Math.abs(p) <= 0.5)) notes.push(`machine 0 not reached (at ${f3(p)} mm): zeroed there`);
  if ((await badges(page)).Motion !== 'enabled') await enableMotion(page);
  await press(page.getByRole('button', { name: 'Zero length' }));
  await H.awaitReadoutNear(page, 'Sample Position', 0, { eps: 0.05 });
  if (notes.length) console.log(`    (zero: ${notes.join('; ')})`);
  return notes;
}

/**
 * A verdict book over H.verdicts that gives every behaviour exactly one
 * verdict per run: a second one is a harness bug, and `close` records FAIL
 * for any behaviour the scenario never reached, with why. A check that
 * throws a BenchFault is recorded BLOCKED.
 */
export function verdictBook(H, scenario, ids) {
  const v = H.verdicts(scenario);
  const done = new Set();
  const take = (id) => {
    if (!ids.includes(id)) throw new Error(`HARNESS: ${scenario} does not own ${id}`);
    if (done.has(id)) throw new Error(`HARNESS: ${id} judged twice in ${scenario}`);
    done.add(id);
  };
  return {
    done,
    async check(id, fn) {
      take(id);
      try {
        const out = await fn();
        v.pass(id, typeof out === 'string' ? out : '');
        return out;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (err instanceof BenchFault) v.blocked(id, msg);
        else v.fail(id, msg);
        return undefined;
      }
    },
    pass: (id, n) => (take(id), v.pass(id, n)),
    fail: (id, n) => (take(id), v.fail(id, n)),
    blocked: (id, n) => (take(id), v.blocked(id, n)),
    benchLimit: (id, n) => (take(id), v.benchLimit(id, n)),
    /**
     * Close the book: every id not judged gets FAIL with `stopped` (BLOCKED
     * when `stopped` is a BenchFault), then settle and rethrow `stopped`.
     */
    close(stopped) {
      for (const id of ids) {
        if (!done.has(id)) {
          done.add(id);
          const why = `not reached: ${scenario} stopped before it (${stopped instanceof Error ? stopped.message : String(stopped ?? 'unknown')})`;
          if (stopped instanceof BenchFault) v.blocked(id, why);
          else v.fail(id, why);
        }
      }
      if (stopped) throw stopped;
      v.settle();
    },
  };
}
