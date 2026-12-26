/* global window, document, performance, MutationObserver, console, URL */
/**
 * Page helpers and recording analysis for HIL-PROGRAMS (e2e/hil/programs.mjs).
 *
 * Times on the page side are the page's wall clock (`performance.timeOrigin +
 * performance.now()`), the base the app's session log uses
 * (src/diagnostics/log.ts), so a probe's time lines up with a `tx` or an `ack`
 * in `__madLog`.
 */
import { Buffer } from 'node:buffer';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_URL, DEVICE_WAIT_MS, press, pageClock, waitPageTime, readAppLog, markAppLog } from '../fixtures.mjs';

const ARTIFACTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'artifacts');

// ── Profiles ──

/** A relative linear move. */
export const rel = (distance, velocity) => ({
  moveType: 'linear',
  absoluteOrRelative: 'relative',
  moveParameters: { position: 0, velocity, distance, time: 0, circularOffset: 0 },
});
/** An absolute linear move (sample frame: the app adds the gauge length). */
export const abs = (position, velocity) => ({
  moveType: 'linear',
  absoluteOrRelative: 'absolute',
  moveParameters: { position, velocity, distance: 0, time: 0, circularOffset: 0 },
});
/** A dwell, in absolute mode so it adds no G91 line of its own. */
export const hold = (ms) => ({
  moveType: 'dwell',
  absoluteOrRelative: 'absolute',
  moveParameters: { position: 0, velocity: 0, distance: 0, time: ms, circularOffset: 0 },
});
/** A sine waveform about where the carriage is (relative, centre offset 0). */
export const wave = (amplitude, frequency, cycles) => ({
  moveType: 'math',
  absoluteOrRelative: 'relative',
  moveParameters: { position: 0, velocity: 0, distance: 0, time: 0, amplitude, frequency, cycles, waveform: 'sine' },
});

// ── Small things ──

export const ms = (x) => `${Math.round(x)} ms`;
export const mm = (x, d = 3) => (Number.isFinite(x) ? `${x.toFixed(d)} mm` : String(x));
export const tagged = (entries, cat, tag) => entries.filter((e) => e.cat === cat && e.tag === tag);
/** Logged outgoing frames of one write command (worker `tx`, msg `NAME(id)`). */
export const tx = (entries, name) => tagged(entries, 'proto', 'tx').filter((e) => String(e.msg ?? '').startsWith(`${name}(`));
/** Logged ACKs of one write command. */
export const acks = (entries, name) => tagged(entries, 'proto', 'ack').filter((e) => String(e.msg ?? '').startsWith(`${name}(`));
export const firmwareSaid = (entries) => tagged(entries, 'proto', 'notification').map((e) => e.msg);

/** Collects a check's sub-claims: facts for the note, problems for the failure. */
export function claims() {
  const facts = [];
  const problems = [];
  return {
    fact: (s) => facts.push(s),
    expect(cond, problem, fact) {
      if (cond) {
        if (fact) facts.push(fact);
      } else {
        problems.push(problem);
      }
      return Boolean(cond);
    },
    get failed() {
      return problems.length > 0;
    },
    problems: () => problems.slice(),
    facts: () => facts.slice(),
    /** Throw with every problem (and the facts) if any; else the facts, as the PASS note. */
    verdict() {
      if (problems.length) throw new Error(`${problems.join('; ')} [${facts.join('; ')}]`);
      return facts.join('; ');
    },
  };
}

/** Poll `probe` on the page's clock until it returns something truthy. */
export async function until(page, what, probe, { timeoutMs = DEVICE_WAIT_MS, pollMs = 100 } = {}) {
  const clock = await pageClock(page);
  for (;;) {
    const got = await probe();
    if (got) return got;
    if ((await clock.elapsed()) >= timeoutMs) throw new Error(`${what}: not within ${timeoutMs} ms`);
    await waitPageTime(page, pollMs);
  }
}

export const pageNow = (page) => page.evaluate(() => performance.timeOrigin + performance.now());

// ── The app's records ──

/** Drop a marker in the app's log; returns a reader of the entries after it. */
export async function logMark(page, label) {
  const tag = `${label} @${Date.now()}`;
  await markAppLog(page, tag);
  return async () => {
    const entries = (await readAppLog(page))?.entries ?? [];
    const i = entries.findIndex((e) => e.cat === 'app' && e.tag === 'mark' && e.msg === tag);
    if (i < 0) throw new Error(`HARNESS: the app log no longer holds the marker "${tag}"`);
    return entries.slice(i + 1);
  };
}

/** The machine state the Live badges render, straight from the store. */
export async function machineState(page) {
  return page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const s = useStore.getState().machineState;
    return s ? { motionEnabled: Boolean(s.motionEnabled), testRunning: Boolean(s.testRunning), faulted: s.faultedReason } : null;
  });
}

/** The store's notifications (the toasts) raised at or after page time `since`. */
export async function notificationsSince(page, since) {
  return page.evaluate(async (t0) => {
    const { useStore } = await import('/src/store/useStore.ts');
    return useStore.getState().notifications.filter((n) => n.t >= t0).map((n) => ({ type: n.Type, msg: n.Message, t: n.t }));
  }, since);
}

/** The live buffer's clock (s), from the module the app pushes samples into. */
export async function liveClock(page) {
  return page.evaluate(async () => {
    const lb = await import('/src/store/liveBuffer.ts');
    const mine = lb.latestLiveSample()?.t;
    const apps = globalThis.__madLive?.latest()?.t;
    if (mine !== apps) throw new Error(`HARNESS: /src/store/liveBuffer.ts is not the app's instance (${mine} vs ${apps})`);
    return lb.liveClockSeconds();
  });
}

/** Every live sample since `sinceS` (live clock): { t (s), p (mm) }. */
export async function livePositions(page, sinceS) {
  return page.evaluate(async (since) => {
    const lb = await import('/src/store/liveBuffer.ts');
    return lb.liveSamplesSince(since).map((s) => ({ t: s.t, p: s.machinePosition }));
  }, sinceS);
}

/** The newest live position (mm). */
export async function livePosition(page) {
  return page.evaluate(() => globalThis.__madLive?.latest()?.machinePosition ?? null);
}

/** Span (max - min, mm) of the live position since `sinceS`, and how many samples it saw. */
export async function liveSpan(page, sinceS) {
  const s = await livePositions(page, sinceS);
  if (!s.length) return { span: NaN, n: 0 };
  const ps = s.map((x) => x.p);
  return { span: Math.max(...ps) - Math.min(...ps), n: s.length, first: ps[0], last: ps[ps.length - 1] };
}

// ── The Runs screen ──

export const runner = (page) => page.locator('.panel', { hasText: 'New Test' });
export const runButton = (page) => page.getByTestId('run-test');
export const rowOf = (page, name) => page.locator('tbody tr', { hasText: new RegExp(`^\\s*${name}(?!\\d)`) });
export const badgeOf = async (page, name) => ((await rowOf(page, name).locator('.badge').first().textContent().catch(() => '')) ?? '').trim();

/** What the runner says now (its message line), read without waiting. */
export const runnerMessage = (page) =>
  page.evaluate(() => {
    const panel = [...document.querySelectorAll('.panel')].find((p) => /New test/i.test(p.querySelector('h2')?.textContent ?? ''));
    const spans = panel ? [...panel.querySelectorAll('span.muted')] : [];
    return spans.length ? (spans[spans.length - 1].textContent ?? '').trim() : '(no message)';
  });

/** The Run button's label and whether it can be pressed, read without waiting. */
export const buttonState = (page) =>
  page.evaluate(() => {
    const b = document.querySelector('[data-testid="run-test"]');
    return b ? { label: (b.textContent ?? '').trim(), disabled: b.disabled } : null;
  });

/** On #/runs, pick the sample and the named motion profile in the runner. */
export async function selectProfiles(page, sampleSerial, motionName) {
  if (!page.url().endsWith('#/runs')) await page.goto(`${APP_URL}#/runs`);
  const panel = runner(page);
  const sample = panel.locator('select').nth(0);
  const motion = panel.locator('select').nth(1);
  await sample.locator(`option[value="s-${sampleSerial}"]`).waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
  await motion.locator(`option[value="m-${motionName}"]`).waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
  await sample.selectOption(`s-${sampleSerial}`);
  await motion.selectOption(`m-${motionName}`);
}

/** Press Run test; the run's name, once the worker logs its program. */
export async function startRun(page, read) {
  await press(runButton(page));
  return until(page, 'the run program being logged (test-program)', async () =>
    tagged(await read(), 'proto', 'test-program')[0]?.msg ?? null);
}

/** Wait for a run's row to read completed; true, or false when `timeoutMs` passes first. */
export async function awaitCompleted(page, name, timeoutMs) {
  return rowOf(page, name).locator('.badge.completed').waitFor({ timeout: timeoutMs }).then(() => true, () => false);
}

/** The Preview G-code text the runner shows for its selected profiles. */
export async function runnerPreview(page) {
  await press(runner(page).getByRole('button', { name: 'Preview G-code' }));
  const pre = page.locator('pre.code-block');
  await pre.waitFor({ timeout: DEVICE_WAIT_MS });
  const text = (await pre.textContent()) ?? '';
  await page.keyboard.press('Escape');
  await pre.waitFor({ state: 'detached', timeout: DEVICE_WAIT_MS });
  return text;
}

/**
 * Load a saved motion profile into the Motion profiles editor (#/create) and
 * read what it shows for its moves: each move row's text, and any element it
 * marks as a fault.
 */
export async function editorView(page, motionName) {
  await page.goto(`${APP_URL}#/create`);
  const load = page.locator('select', { has: page.locator('option', { hasText: 'Load saved profile…' }) });
  await load.locator(`option[value="m-${motionName}"]`).waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
  await load.selectOption(`m-${motionName}`);
  await page.locator('.move-row').first().waitFor({ timeout: DEVICE_WAIT_MS });
  // Let the rows render the loaded profile.
  await waitPageTime(page, 300);
  return page.evaluate(() => ({
    rows: [...document.querySelectorAll('.move-row')].map((r) => (r.innerText ?? '').replace(/\s+/g, ' ').trim()),
    faults: [...document.querySelectorAll('.set-card .fault')].map((e) => (e.textContent ?? '').trim()),
    message: [...document.querySelectorAll('.panel p.muted')].map((e) => (e.textContent ?? '').trim()).join(' | '),
  }));
}

/** Download a run's recording; its CSV text (also kept in e2e/artifacts). */
export async function downloadCsv(page, scenario, name, timeoutMs) {
  const row = rowOf(page, name);
  await press(row.getByRole('button', { name: /Download data/i }));
  await row.locator('.badge.downloaded').waitFor({ timeout: timeoutMs });
  const csv = await page.evaluate(async (n) => {
    const { dataStore } = await import('/src/storage/DataStore.ts');
    return dataStore.readTestCsv(n);
  }, name);
  if (csv) {
    mkdirSync(ARTIFACTS, { recursive: true });
    writeFileSync(join(ARTIFACTS, `${scenario}_${name}.csv`), csv);
  }
  return csv;
}

/** The run's record in the data folder (testRuns/<name>.json). */
export async function runRecord(page, name) {
  return page.evaluate(async (n) => {
    const { dataStore } = await import('/src/storage/DataStore.ts');
    const r = await dataStore.getTestRun(n);
    return r ? { ...r, gcode: undefined, gcodeLines: r.gcode?.length ?? 0 } : null;
  }, name);
}

/** Keep a JSON note with the scenario's artifacts. */
export function keepJson(scenario, label, obj) {
  mkdirSync(ARTIFACTS, { recursive: true });
  const file = join(ARTIFACTS, `${scenario}_${label}.json`);
  writeFileSync(file, JSON.stringify(obj, null, 1));
  return file;
}

/** Press a downloaded row's Export CSV; the file's text. */
export async function exportText(page, name) {
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15_000 }),
    press(rowOf(page, name).getByRole('button', { name: 'Export CSV' })),
  ]);
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

// ── Live screen ──

/** On #/live: the machine's state known, motion enabled, the axis at rest. */
export async function liveReady(page, H) {
  if (!page.url().endsWith('#/live')) await page.goto(`${APP_URL}#/live`);
  await page.getByText(/Motion: (enabled|disabled)/).waitFor({ timeout: DEVICE_WAIT_MS });
  const enable = page.getByRole('button', { name: 'Enable motion' });
  const enabled = page.getByText('Motion: enabled');
  await enable.or(enabled).first().waitFor({ timeout: DEVICE_WAIT_MS });
  if (await enable.count()) await press(enable);
  await enabled.waitFor({ timeout: DEVICE_WAIT_MS });
  await H.awaitRest(page);
}

/** Press Zero length on Live and wait for the sample position to read 0. */
export async function zeroGauge(page, H) {
  if (!page.url().endsWith('#/live')) await page.goto(`${APP_URL}#/live`);
  await press(page.getByRole('button', { name: 'Zero length' }));
  await H.awaitReadoutNear(page, 'Sample Position', 0, { eps: 0.005 });
}

/** Fill the jog distance and speed on Live and press a jog button (no wait). */
export async function pressJog(page, distanceMm, speed) {
  await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').fill(String(Math.abs(distanceMm)));
  await page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input').fill(String(speed));
  await press(page.getByRole('button', { name: distanceMm > 0 ? '+ Jog up' : '− Jog down' }));
}

/** Motion off, on every path out of a scenario. The next connect's reboot is the backstop. */
export async function safeStop(page) {
  try {
    await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      await useStore.getState().emergencyStop();
    });
  } catch {
    /* the page is gone: the next connect pulses DTR, which reboots the P2 with motion off */
  }
}

/** STOP if a test is running, and wait for the machine to say it is idle. */
export async function ensureIdle(page) {
  const st = await machineState(page);
  if (st?.testRunning) await safeStop(page);
  await until(page, 'the machine reporting no test running', async () => {
    const s = await machineState(page);
    return s && !s.testRunning ? s : null;
  }, { timeoutMs: 5000 });
}

// ── In-page probes ──

/**
 * Record, from now on, every change of the Run test button (label, disabled),
 * every press that reached it, and every change of the machine's testRunning
 * the store receives, each with the page's wall-clock time. With
 * `secondClickWithinMs`, also press the button again the moment it is enabled
 * after the first press reached it, if that is within the window.
 */
export async function installRunProbe(page, { secondClickWithinMs = 0 } = {}) {
  await page.evaluate(async (window2) => {
    const { useStore } = await import('/src/store/useStore.ts');
    const now = () => performance.timeOrigin + performance.now();
    const P = { button: [], clicks: [], running: [], second: null, window2 };
    globalThis.__progProbe?.stop?.();
    globalThis.__progProbe = P;
    let last = '';
    const snap = () => {
      const b = document.querySelector('[data-testid="run-test"]');
      const s = b ? `${(b.textContent ?? '').trim()}|${b.disabled ? 'disabled' : 'enabled'}` : '(none)';
      if (s === last) return;
      last = s;
      const t = now();
      P.button.push({ t, s });
      // The second press: the first one has reached the button and it is pressable again.
      if (P.window2 > 0 && P.second === null && P.clicks.length === 1 && b && !b.disabled) {
        const dt = t - P.clicks[0].t;
        if (dt <= P.window2) {
          P.second = { t, afterMs: dt, label: s };
          b.click();
        } else {
          P.second = { skipped: true, afterMs: dt, label: s };
        }
      }
    };
    const mo = new MutationObserver(snap);
    mo.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['disabled'] });
    snap();
    const onClick = (e) => {
      const b = e.target?.closest?.('[data-testid="run-test"]');
      if (b) P.clicks.push({ t: now(), label: (b.textContent ?? '').trim() });
    };
    document.addEventListener('click', onClick, true);
    let prev;
    const unsub = useStore.subscribe((st) => {
      const r = st.machineState ? Boolean(st.machineState.testRunning) : null;
      if (r !== prev) {
        prev = r;
        P.running.push({ t: now(), r });
      }
    });
    P.stop = () => {
      mo.disconnect();
      document.removeEventListener('click', onClick, true);
      unsub();
    };
  }, secondClickWithinMs);
}

/** What the run probe recorded (null when the page lost it, e.g. on a reload). */
export async function readRunProbe(page) {
  return page.evaluate(() => {
    const P = globalThis.__progProbe;
    if (!P) return null;
    return { button: P.button, clicks: P.clicks, running: P.running, second: P.second };
  });
}

// ── Recordings ──

/** A run's CSV as arrays: t (s from the first row), pos and sp (mm), in the sample frame. */
export function parseRunCsv(text) {
  const lines = (text ?? '').trim().split('\n');
  const head = (lines[0] ?? '').split(',');
  const ti = head.indexOf('time_us');
  const pi = head.indexOf('position_nm');
  const si = head.indexOf('setpoint_nm');
  const t = [];
  const pos = [];
  const sp = [];
  for (const l of lines.slice(1)) {
    const c = l.split(',');
    const tt = Number(c[ti]);
    const p = Number(c[pi]);
    const s = Number(c[si]);
    if (Number.isFinite(tt) && Number.isFinite(p) && Number.isFinite(s)) {
      t.push(tt / 1e6);
      pos.push(p / 1e6);
      sp.push(s / 1e6);
    }
  }
  const t0 = t[0] ?? 0;
  return { header: lines[0] ?? '', t: t.map((x) => x - t0), pos, sp, n: t.length };
}

/** Least-squares slope (mm/s) of `ys` against `xs` over the samples with xs in [a, b]. */
export function slope(xs, ys, a, b) {
  let n = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < xs.length; i += 1) {
    if (xs[i] < a || xs[i] > b) continue;
    n += 1;
    sx += xs[i];
    sy += ys[i];
    sxx += xs[i] * xs[i];
    sxy += xs[i] * ys[i];
  }
  if (n < 3) return NaN;
  return (n * sxy - sx * sy) / (n * sxx - sx * sx);
}

/**
 * Whether the recorded setpoint visits `targets` (mm, sample frame) once each,
 * in order: it must reach each one (within `tolMm`), and between one target
 * and the next it must stay between the two. A move run twice, or out of order,
 * takes the setpoint back outside that bracket. After the last target the
 * setpoint must stay on it. `start` is where the setpoint begins.
 */
export function visitsInOrder(series, targets, { tolMm = 0.003, startTolMm = 0.01 } = {}) {
  const { t, sp } = series;
  let i = 0;
  let prev = sp[0];
  const reachedAt = [];
  for (let k = 0; k < targets.length; k += 1) {
    const T = targets[k];
    const tol = k === 0 ? startTolMm : tolMm;
    const lo = Math.min(prev, T) - tol;
    const hi = Math.max(prev, T) + tol;
    while (i < sp.length && Math.abs(sp[i] - T) > tolMm) {
      if (sp[i] < lo || sp[i] > hi) {
        return {
          ok: false,
          reached: k,
          why: `after ${k} of ${targets.length} targets the setpoint left the bracket [${lo.toFixed(4)}, ${hi.toFixed(4)}] mm ` +
            `on its way to target #${k + 1} (${T} mm): ${sp[i].toFixed(4)} mm at ${t[i].toFixed(3)} s`,
        };
      }
      i += 1;
    }
    if (i >= sp.length) {
      return { ok: false, reached: k, why: `target #${k + 1} (${T} mm) never reached (${k} of ${targets.length} reached; last ${sp[sp.length - 1]?.toFixed(4)} mm)` };
    }
    reachedAt.push(t[i]);
    prev = T;
  }
  const last = targets[targets.length - 1];
  for (let j = i; j < sp.length; j += 1) {
    if (Math.abs(sp[j] - last) > tolMm) {
      return { ok: false, reached: targets.length, why: `after the last target the setpoint moved on to ${sp[j].toFixed(4)} mm at ${t[j].toFixed(3)} s` };
    }
  }
  return { ok: true, reached: targets.length, reachedAt, endS: t[t.length - 1] };
}

/**
 * Segment a linear-up / sine / linear-down recording: where the up ramp ends,
 * the peak (P) and trough (T) zones of the wave in time order, and the final
 * descent. Values are relative to the setpoint's first sample.
 */
export function segmentLinearSineLinear(series, { up, amp }) {
  const { t, sp } = series;
  const base = sp[0];
  const s = sp.map((x) => x - base);
  const out = { base };
  const tol = 0.005;
  const iUp = s.findIndex((x) => x >= up - tol);
  out.iUp = iUp;
  if (iUp < 0) return { ...out, why: `the setpoint never reached the first move's ${up} mm` };
  out.upEndS = t[iUp];
  // How far the setpoint ever stepped back on the way up (a move run twice
  // or out of order steps back by a move's length; the trajectory's own
  // settle is a few micrometres).
  let back = 0;
  let runMax = s[0];
  for (let i = 1; i <= iUp; i += 1) {
    back = Math.max(back, runMax - s[i]);
    runMax = Math.max(runMax, s[i]);
  }
  out.upMaxBack = back;
  out.upMinBefore = Math.min(...s.slice(0, iUp + 1));
  // The last time at the centre: the linear-down move starts there.
  let iCentre = -1;
  for (let i = iUp; i < s.length; i += 1) if (s[i] >= up - tol) iCentre = i;
  // Zones of the wave between the up ramp and the down ramp.
  const zones = [];
  for (let i = iUp; i <= iCentre; i += 1) {
    const z = s[i] > up + amp - 0.05 ? 'P' : s[i] < up - amp + 0.05 ? 'T' : null;
    const lastZ = zones[zones.length - 1];
    if (z && lastZ && lastZ.z === z && lastZ.end === i - 1) {
      lastZ.end = i;
      if (z === 'P' ? s[i] > lastZ.ext : s[i] < lastZ.ext) {
        lastZ.ext = s[i];
        lastZ.extI = i;
      }
    } else if (z) {
      zones.push({ z, start: i, end: i, ext: s[i], extI: i });
    }
  }
  out.zones = zones.map((z) => ({ z: z.z, fromS: t[z.start], toS: t[z.end], ext: z.ext, extS: t[z.extI] }));
  const lastP = [...zones].reverse().find((z) => z.z === 'P');
  if (!lastP) return { ...out, why: 'no wave peak in the recording' };
  // The descent: from the last peak to the end, never rising back by more than settling.
  let rise = 0;
  let runMin = s[lastP.end];
  for (let i = lastP.end + 1; i < s.length; i += 1) {
    rise = Math.max(rise, s[i] - runMin);
    runMin = Math.min(runMin, s[i]);
  }
  out.descentMaxRise = rise;
  // Where the wave's own approach and return land against their targets.
  out.approachOvershoot = zones[0].ext - (up + amp);
  let dip = Infinity;
  for (let i = lastP.end; i <= iCentre; i += 1) dip = Math.min(dip, s[i]);
  out.returnDip = dip - up;
  out.endMm = s[s.length - 1];
  // The linear-down move: from the last time at the centre to the first time at 0.
  const iZero = s.findIndex((x, i) => i > iCentre && x <= tol);
  out.downFromS = iCentre >= 0 ? t[iCentre] : NaN;
  out.downToS = iZero >= 0 ? t[iZero] : NaN;
  out.endS = t[t.length - 1];
  return out;
}

/** Print a progress line (bench runs are long; the log says where they are). */
export const say = (msg) => console.log(`    · ${msg}`);

/**
 * Init script: wrap the page's WebSocket so the bytes the fake serial
 * receives from the bridge can be dropped for a moment right after a chosen
 * large outgoing frame (a TEST_MOVE batch of 32 moves is the only frame over
 * 200 bytes the app sends while it uploads): the board gets the batch and
 * acknowledges it, and the app never hears the ACK, as when a reply is lost
 * on the wire. Text frames (the bridge's own acks) pass untouched.
 * `window.__progTap.dropOnBigTx = window.__progTap.bigTx + n` arms it for the
 * n-th large frame from now.
 */
export function installAckDropTap(bridgeUrl) {
  const Native = window.WebSocket;
  const host = new URL(bridgeUrl).host;
  const tap = { bigTx: 0, dropOnBigTx: 0, dropMs: 150, dropUntil: 0, droppedRx: 0, droppedMsgs: 0, armedAt: null };
  window.__progTap = tap;
  class TappedWebSocket extends Native {
    constructor(url, protocols) {
      super(url, protocols);
      let bridge = false;
      try {
        bridge = new URL(String(url)).host === host;
      } catch {
        bridge = false;
      }
      if (!bridge) return;
      let handler = null;
      Object.defineProperty(this, 'onmessage', {
        configurable: true,
        get: () => handler,
        set: (fn) => {
          handler = fn;
        },
      });
      Native.prototype.addEventListener.call(this, 'message', (e) => {
        if (typeof e.data !== 'string' && performance.now() < tap.dropUntil) {
          tap.droppedRx += e.data.byteLength ?? 0;
          tap.droppedMsgs += 1;
          return;
        }
        if (handler) handler.call(this, e);
      });
      const send = Native.prototype.send;
      this.send = (data) => {
        if (typeof data !== 'string') {
          const n = data.byteLength ?? data.length ?? 0;
          if (n >= 200) {
            tap.bigTx += 1;
            if (tap.dropOnBigTx > 0 && tap.bigTx === tap.dropOnBigTx) {
              tap.dropUntil = performance.now() + tap.dropMs;
              tap.armedAt = { t: performance.timeOrigin + performance.now(), bytes: n };
            }
          }
        }
        return send.call(this, data);
      };
    }
  }
  window.WebSocket = TappedWebSocket;
}

/** Arm the tap for the n-th large outgoing frame from now; the tap's state. */
export const armAckDrop = (page, n) =>
  page.evaluate((k) => {
    const tap = window.__progTap;
    if (!tap) return null;
    tap.dropOnBigTx = tap.bigTx + k;
    tap.armedAt = null;
    tap.droppedMsgs = 0;
    tap.droppedRx = 0;
    return { ...tap };
  }, n);

export const tapState = (page) => page.evaluate(() => (window.__progTap ? { ...window.__progTap } : null));

/**
 * The live targets since `sinceS` (live clock), in the sample frame: where
 * each move the machine was executing ENDS (the store's Machine Setpoint, one
 * value per move), at the live sample rate. Coarser than a recording, but it
 * needs nothing from the SD card.
 */
export async function liveTargets(page, sinceS) {
  return page.evaluate(async (since) => {
    const lb = await import('/src/store/liveBuffer.ts');
    const s = lb.liveSamplesSince(since);
    if (!s.length) return { t: [], sp: [], n: 0 };
    const gauge = s[0].machinePosition - s[0].samplePosition;
    return { t: s.map((x) => x.t - s[0].t), sp: s.map((x) => x.machineSetpoint - gauge), n: s.length, gauge };
  }, sinceS);
}

/**
 * Whether a staircase that climbs to `peak` and comes back down to `last`
 * (steps of `step` mm) ever steps the wrong way by half a step or more: a move
 * run twice, or out of order, does. Works on a coarse series (the live one),
 * where single targets can fall between samples.
 */
export function staircaseMonotone(series, { peak, last, step }) {
  const { t, sp } = series;
  const iPeak = sp.findIndex((x) => x >= peak - step / 3);
  if (iPeak < 0) return { ok: false, why: `the setpoint never reached the top (${peak} mm; max ${Math.max(...sp).toFixed(3)} mm)` };
  let back = 0;
  let backAt = 0;
  let runMax = -Infinity;
  for (let i = 0; i <= iPeak; i += 1) {
    if (runMax - sp[i] > back) {
      back = runMax - sp[i];
      backAt = i;
    }
    runMax = Math.max(runMax, sp[i]);
  }
  let fwd = 0;
  let fwdAt = 0;
  let runMin = Infinity;
  for (let i = iPeak; i < sp.length; i += 1) {
    if (sp[i] - runMin > fwd) {
      fwd = sp[i] - runMin;
      fwdAt = i;
    }
    runMin = Math.min(runMin, sp[i]);
  }
  const end = sp[sp.length - 1];
  const ok = back < step / 2 && fwd < step / 2 && Math.abs(end - last) < step / 3;
  return {
    ok,
    back,
    fwd,
    end,
    topS: t[iPeak],
    why: ok
      ? ''
      : `on the way up the target stepped back ${back.toFixed(3)} mm (to ${sp[backAt]?.toFixed(3)} mm at ${t[backAt]?.toFixed(2)} s), ` +
        `on the way down it stepped up ${fwd.toFixed(3)} mm (at ${t[fwdAt]?.toFixed(2)} s), and it ended at ${end?.toFixed(3)} mm (want ${last})`,
  };
}
