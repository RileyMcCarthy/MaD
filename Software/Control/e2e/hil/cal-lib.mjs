/* global window, document, performance, setTimeout, setInterval, clearInterval, MutationObserver */
/**
 * Helpers for HIL-CAL (e2e/hil/cal.mjs): the Motor calibration panel under
 * Settings, an in-page recorder of what it showed and how the axis moved, a
 * measured jog for the servo-gain checks, and the reboot that a profile
 * change needs on this bench.
 *
 * Read from the source (Software/Control/src/ui/components/MotorCalibrationPanel.tsx,
 * src/domain/motorCalibration.ts):
 *   - the panel is the parent of the h3 "Motor calibration", inside the
 *     Machine configuration panel; its Run button is the `.row`'s primary
 *     button and its text is the progress while it runs;
 *   - the hint is the `p.muted` straight after that row, shown only while not
 *     running: "Enable motion to run it." with motion off, else the plan's
 *     reason;
 *   - a finished run renders [data-testid=calibration-result]; a run that did
 *     not finish shows `<span class="badge error">{not run|stopped|error}</span>`
 *     and one OUTCOME_TEXT line.
 */
import { APP_URL, DEVICE_WAIT_MS, press, waitPageTime, newSilPage, connectToSil } from '../fixtures.mjs';
import { profileDiff, readProfile, writeProfile } from '../hil-profile.mjs';

export const RUN_TEXT = 'Run calibration';
export const FORWARD_TEXT = 'Drive and encoder: driving forward…';

const esc = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const fmt = (n, d = 3) => (Number.isFinite(n) ? n.toFixed(d) : String(n));
export const msgOf = (err) => (err instanceof Error ? err.message : String(err));

/** Settings → the Machine configuration panel. */
export const configPanel = (page) =>
  page.locator('.panel').filter({ has: page.getByRole('heading', { name: 'Machine configuration', exact: true }) });

/** The input of a `label.field` in `scope` whose text starts with `label`. */
export const fieldIn = (scope, label) =>
  scope.locator('label.field', { hasText: new RegExp(`^\\s*${esc(label)}`) }).locator('input, select').first();

/** Settings → Motor calibration: the section under its h3. */
export const calSection = (page) => page.locator('xpath=//h3[normalize-space()="Motor calibration"]/..');
export const calButton = (page) => calSection(page).locator(':scope > .row button.primary');
const calHint = (page) => calSection(page).locator(':scope > .row + p.muted');
export const calResult = (page) => calSection(page).getByTestId('calibration-result');

/** The hint under the Run button, or null when none is shown. */
export async function hintText(page) {
  const h = calHint(page);
  return (await h.count()) ? ((await h.textContent()) ?? '').trim() : null;
}

/** The app's wall clock (the log's `t`). */
export const wallMs = (page) => page.evaluate(() => Date.now());

/** The store's view of the machine: { motion, running, fault } (null fields while unknown). */
export function machineState(page) {
  return page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const st = useStore.getState().machineState;
    return { motion: st?.motionEnabled ?? null, running: st?.testRunning ?? null, fault: st?.faultedReason ?? null };
  });
}

/** Poll the store until `pred(state)` holds, in page time. Returns the state, or throws naming `what`. */
export async function untilState(page, pred, what, timeoutMs = DEVICE_WAIT_MS) {
  const t0 = Date.now();
  let st = null;
  while (Date.now() - t0 < timeoutMs) {
    st = await machineState(page);
    if (pred(st)) return st;
    await waitPageTime(page, 100);
  }
  throw new Error(`${what} never held within ${timeoutMs} ms (last ${JSON.stringify(st)})`);
}

/** Motion off through the store, whatever the screen shows. Best effort: every exit path runs it. */
export async function motionOff(page) {
  if (!page) return;
  await page
    .evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      if (useStore.getState().connection === 'connected') await useStore.getState().setMotionEnabled(false);
    })
    .catch(() => {});
}

/**
 * Settings with the panel on screen, freshly mounted (no report from an
 * earlier run: the report is component state), and the form settled on the
 * machine's profile. Live first, so the remount is real.
 */
export async function freshSettings(page) {
  await page.goto(`${APP_URL}#/live`);
  await page.getByText(/Motion: (enabled|disabled)/).waitFor({ timeout: DEVICE_WAIT_MS });
  await page.goto(`${APP_URL}#/settings`);
  await calButton(page).waitFor({ timeout: DEVICE_WAIT_MS });
  await fieldIn(configPanel(page), 'Encoder (step/mm)').waitFor({ timeout: DEVICE_WAIT_MS });
  if (await calResult(page).count()) throw new Error('a calibration report survived the remount');
}

/**
 * Start the in-page recorder: every 10 ms the live sample (__madLive) and the
 * store's machine state; the Run button's text on every DOM change (a
 * MutationObserver sees each committed render); every button click; and
 * marks the scenario adds. Times are ms since the start, `wall` is Date.now().
 */
export async function startRecorder(page) {
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    window.__calRec?.stop?.();
    const rec = { t0: performance.now(), rows: [], texts: [], marks: [] };
    const now = () => performance.now() - rec.t0;
    const button = () =>
      [...document.querySelectorAll('button')].find((b) =>
        /^(Run calibration|Starting…|Drive and encoder: |Tracking: )/.test(b.textContent ?? ''),
      );
    let lastText;
    const scan = () => {
      const text = button()?.textContent ?? null;
      if (text !== lastText) {
        lastText = text;
        const s = globalThis.__madLive?.latest?.();
        rec.texts.push({ t: now(), text, pos: s ? s.machinePosition : null });
      }
    };
    const obs = new MutationObserver(scan);
    obs.observe(document.body, { subtree: true, childList: true, characterData: true });
    scan();
    const onClick = (e) => {
      const b = e.target?.closest?.('button');
      if (b) rec.marks.push({ t: now(), wall: Date.now(), what: `click ${b.dataset.testid ?? (b.textContent ?? '').trim()}` });
    };
    document.addEventListener('click', onClick, true);
    const timer = setInterval(() => {
      const s = globalThis.__madLive?.latest?.();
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
      if (rec.rows.length > 30000) rec.rows.shift();
    }, 10);
    rec.mark = (what) => rec.marks.push({ t: now(), wall: Date.now(), what });
    rec.stop = () => {
      clearInterval(timer);
      obs.disconnect();
      document.removeEventListener('click', onClick, true);
    };
    window.__calRec = rec;
  });
}

/** Stop the recorder and return { rows, texts, marks }. */
export function stopRecorder(page) {
  return page.evaluate(() => {
    const r = window.__calRec;
    if (!r) return { rows: [], texts: [], marks: [] };
    r.stop();
    window.__calRec = null;
    return { rows: r.rows, texts: r.texts, marks: r.marks };
  });
}

/** Read what the panel's report shows. */
export async function readReport(page) {
  const result = calResult(page);
  const section = calSection(page);
  const one = async (id) => {
    const l = section.getByTestId(id);
    return (await l.count()) ? ((await l.innerText()) ?? '').trim() : null;
  };
  return {
    text: ((await result.innerText()) ?? '').replace(/\s+/g, ' ').trim(),
    badge: ((await result.locator('.badge').first().textContent()) ?? '').trim(),
    measured: await one('measured-counts'),
    perDirection: await one('per-direction-counts'),
    expected: await one('expected-counts'),
    fix: await one('suggested-fix'),
    gains: await one('suggested-gains'),
    tracking: await one('tracking-summary'),
  };
}

/**
 * Press Run calibration on a freshly mounted panel and wait for the report.
 *
 *   during: { text, afterMs, act(page) } — once the Run button has read
 *           `text`, wait `afterMs` and run `act` (a STOP, a disable).
 *
 * Returns { report, rec, actWall, actT, pressWall }: the report as read, what
 * the recorder saw (it stops `tailMs` after the report), and when the act
 * happened (wall ms and recorder ms).
 */
export async function runCalibration(page, { during = null, timeoutMs = 120_000, tailMs = 1200 } = {}) {
  const button = calButton(page);
  await button.waitFor({ timeout: DEVICE_WAIT_MS });
  const t0 = Date.now();
  while ((await button.textContent()) !== RUN_TEXT || (await button.isDisabled())) {
    if (Date.now() - t0 > DEVICE_WAIT_MS) {
      throw new Error(`Run calibration never became available (button "${await button.textContent()}", hint "${await hintText(page)}")`);
    }
    await waitPageTime(page, 100);
  }
  if (await calResult(page).count()) throw new Error('an earlier report is still on the panel (remount it first)');
  await startRecorder(page);
  const pressWall = await wallMs(page);
  await press(button);
  let actWall = null;
  let actT = null;
  if (during) {
    await page.waitForFunction((t) => window.__calRec?.texts.some((e) => e.text === t), during.text, {
      timeout: 60_000,
      polling: 20,
    });
    await waitPageTime(page, during.afterMs);
    const at = await page.evaluate(() => ({ wall: Date.now(), t: performance.now() - window.__calRec.t0 }));
    actWall = at.wall;
    actT = at.t;
    await during.act(page);
  }
  await calResult(page).waitFor({ timeout: timeoutMs });
  await page.waitForFunction(
    (run) => [...document.querySelectorAll('button')].some((b) => b.textContent === run),
    RUN_TEXT,
    { timeout: timeoutMs, polling: 50 },
  );
  await waitPageTime(page, tailMs);
  const report = await readReport(page);
  const rec = await stopRecorder(page);
  return { report, rec, actWall, actT, pressWall };
}

/**
 * How the axis came to rest after `tAct` (recorder ms): the position then,
 * where it ended, how far it went after, how soon it held within `holdMm`
 * of its final position for good, and how fast it was going just before.
 */
export function haltAfter(rows, tAct, holdMm = 0.001) {
  const pts = rows.filter((r) => Number.isFinite(r.pos));
  const before = pts.filter((r) => r.t <= tAct);
  const after = pts.filter((r) => r.t > tAct);
  if (!before.length || !after.length) return null;
  const at = before[before.length - 1];
  const earlier = before.filter((r) => r.t <= tAct - 300);
  const ref = earlier.length ? earlier[earlier.length - 1] : before[0];
  const speed = ref.t < at.t ? Math.abs(at.pos - ref.pos) / ((at.t - ref.t) / 1000) : 0;
  const final = after[after.length - 1].pos;
  let lastOff = null;
  for (const r of after) if (Math.abs(r.pos - final) > holdMm) lastOff = r;
  const heldFrom = lastOff ? after[after.indexOf(lastOff) + 1] : after[0];
  return {
    speedBefore: speed,
    posAt: at.pos,
    final,
    coastMm: Math.abs(final - at.pos),
    haltS: heldFrom ? Math.max(0, (heldFrom.t - tAct) / 1000) : null,
    watchedS: (after[after.length - 1].t - tAct) / 1000,
  };
}

/** Log entries (the app's merged session log) at or after wall `since`, by category/tag/message. */
export const logSince = (entries, since, cat, tag, msg) =>
  entries.filter((e) => e.t >= since && e.cat === cat && (tag === undefined || e.tag === tag) && (msg === undefined || e.msg === msg));

/** A new browser on the bench, connected (the connect resets the P2). */
export async function openMachine() {
  const s = await newSilPage();
  await connectToSil(s.page);
  return s;
}

/** The latest live position (mm), at full precision, or null. */
export const livePos = (page) => page.evaluate(() => globalThis.__madLive?.latest()?.machinePosition ?? null);

/**
 * Write `profile`, give the nvram cog time to put it on the card
 * (dev_nvram_updateChannelData only marks it dirty), then close the browser
 * and connect a new one: opening the port pulses DTR and resets the P2, which
 * reads the profile once, at boot. Returns the new session, the profile read
 * back after the reboot, and the live position before and after (a position
 * back at 0 is the reset's fingerprint).
 */
export async function rebootInto(session, profile, { commitMs = 3000 } = {}) {
  await motionOff(session.page);
  await writeProfile(session.page, profile);
  await waitPageTime(session.page, commitMs);
  const posBefore = await livePos(session.page);
  await session.browser.close().catch(() => {});
  const next = await openMachine();
  const back = await readProfile(next.page);
  const off = profileDiff(profile, back);
  if (off.length) {
    throw new Error(`the reboot did not take the profile (${off.map((k) => `${k}=${back?.[k]}`).join(', ')})`);
  }
  // A few samples on a fresh boot.
  await waitPageTime(next.page, 300);
  const posAfter = await livePos(next.page);
  return { session: next, back, posBefore, posAfter };
}

/**
 * Park the axis at Machine `mm` (motion must be on), and wait until it is at
 * rest there. Until the first Home the travel is 0 (where the machine powered
 * up) to Position Max, and a move that would end even a count below 0 is
 * refused, so the check's back leg (and the calibration's -L legs) need room
 * below their start. Moves of at most 60 mm, at 10 mm/s.
 */
export async function parkAt(page, mm, { tolMm = 0.05, timeoutMs = 20_000 } = {}) {
  const from = await livePos(page);
  if (!Number.isFinite(from)) throw new Error('parkAt: no live position');
  const d = Math.round((mm - from) * 1000) / 1000;
  if (Math.abs(d) <= tolMm) return from;
  if (Math.abs(d) > 60) throw new Error(`HARNESS: machine position ${fmt(from)} mm; not jogging ${fmt(d)} mm to park at ${mm}`);
  const outcome = await page.evaluate(async (x) => {
    const { useStore } = await import('/src/store/useStore.ts');
    return (await useStore.getState().manualMove(x, 10)).outcome;
  }, d);
  const t0 = Date.now();
  let still = null;
  for (;;) {
    const p = await livePos(page);
    if (Number.isFinite(p) && Math.abs(p - mm) <= tolMm) {
      still ??= { p, t: Date.now() };
      if (Math.abs(p - still.p) > 0.005) still = { p, t: Date.now() };
      else if (Date.now() - still.t >= 500) return p;
    } else still = null;
    if (Date.now() - t0 > timeoutMs) {
      throw new Error(`parkAt: the ${fmt(d)} mm jog to Machine ${mm} mm (${outcome}) ended at ${fmt(p)} mm`);
    }
    await waitPageTime(page, 50);
  }
}

/** Live with a known state, motion on, the axis at rest. */
export async function liveEnabled(H, page) {
  await H.prepareManualControl(page);
}

/** The Live jog fields. */
export async function setJog(page, mm, speed) {
  await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').fill(String(mm));
  await page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input').fill(String(speed));
}

/**
 * Jog `deltaMm` at `speed` from Live and measure it the way the panel's
 * tracking run does (motionBenchmark.measureMove, against the live samples
 * at full precision): overshoot, settle time to within one encoder count
 * (measureToleranceMm), peak following error, final error. The move counts
 * as arrived once the trajectory has ended on the new target and the encoder
 * is inside the servo's In-Position Window (inPositionWindowMm); then it is
 * watched `holdMs` more, and that hold is in the measurement too. `machine`
 * is the profile's { encoderStepsPerMM, inPositionWindowUm }.
 */
export async function measuredJog(page, deltaMm, speed, machine, { holdMs = 1000 } = {}) {
  await setJog(page, Math.abs(deltaMm), speed);
  const before = await page.evaluate(async () => {
    const lb = await import('/src/store/liveBuffer.ts');
    const s = lb.latestLiveSample();
    return { t0: lb.liveClockSeconds(), pos: s ? s.machinePosition : null };
  });
  if (!Number.isFinite(before.pos)) throw new Error('no live position before the jog');
  await waitPageTime(page, 60);
  await press(page.getByRole('button', { name: deltaMm > 0 ? '+ Jog up' : '− Jog down', exact: true }));
  return page.evaluate(
    async ({ t0, start, delta, speed, machine, holdMs }) => {
      const lb = await import('/src/store/liveBuffer.ts');
      const mb = await import('/src/domain/motionBenchmark.ts');
      const { useStore } = await import('/src/store/useStore.ts');
      const enc = machine.encoderStepsPerMM;
      const park = mb.inPositionWindowMm(machine);
      const nominal = (Math.abs(delta) / speed) * 1000;
      const tStart = performance.now();
      let arrivedAt = null;
      let why = null;
      while (performance.now() - tStart < 2 * nominal + 4000 + holdMs) {
        await new Promise((r) => setTimeout(r, 20));
        if (!(useStore.getState().machineState?.motionEnabled ?? false)) {
          why = 'motion went off during the move';
          break;
        }
        const s = lb.liveSamplesSince(t0);
        const last = s[s.length - 1];
        if (!last) continue;
        if (Math.abs(last.machinePosition - start) > Math.abs(delta) + 2) {
          await useStore.getState().setMotionEnabled(false);
          why = `overtravel: ${last.machinePosition} from ${start}`;
          break;
        }
        const onTarget = Math.abs(last.machineSetpoint - (start + delta)) < 0.05;
        // The trajectory has finished: commanded and setpoint agree to within half an encoder count
        // (each is rounded to nm its own way).
        const arrived =
          onTarget &&
          Math.abs(last.machineCommanded - last.machineSetpoint) < 0.5 / enc &&
          Math.abs(last.machinePosition - last.machineSetpoint) <= park;
        if (arrived) {
          arrivedAt ??= performance.now();
          if (performance.now() - arrivedAt >= holdMs) break;
        } else {
          arrivedAt = null;
        }
      }
      const samples = lb.liveSamplesSince(t0 - 0.05).map((s) => ({
        t: s.t,
        position: s.machinePosition,
        commanded: s.machineCommanded,
        setpoint: s.machineSetpoint,
      }));
      const m = mb.measureMove(samples, { label: `${delta > 0 ? '+' : ''}${delta} mm`, deltaMm: delta, speedMmPerS: speed }, mb.measureToleranceMm(enc));
      const last = samples[samples.length - 1];
      const tail = samples.filter((s) => last && s.t >= last.t - holdMs / 1000).map((s) => s.position);
      const gaps = samples.slice(1).map((s, i) => s.t - samples[i].t);
      return {
        delta,
        why,
        arrived: arrivedAt !== null,
        n: samples.length,
        dtMs: gaps.length ? (gaps.reduce((a, b) => a + b, 0) / gaps.length) * 1000 : null,
        target: last ? last.setpoint : null,
        lastCommanded: last ? last.commanded : null,
        lastPosition: last ? last.position : null,
        overshootUm: m ? m.overshootUm : null,
        settleMs: m ? m.settleMs : null,
        finalErrorUm: m ? m.finalErrorUm : null,
        peakFollowingUm: m ? m.peakFollowingErrorUm : null,
        holdSpreadUm: tail.length ? (Math.max(...tail) - Math.min(...tail)) * 1000 : null,
      };
    },
    { t0: before.t0, start: before.pos, delta: deltaMm, speed, machine, holdMs },
  );
}

/**
 * A verdict book over H.verdicts: exactly one verdict per id of `ids`; page
 * errors raised during a check fail it; `finish` fails every id not reached,
 * settles, and rethrows a crash.
 */
export function book(H, scenario, ids, errors) {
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
