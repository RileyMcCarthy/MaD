/* global performance, document, navigator, MutationObserver */
/**
 * Page helpers for HIL-GAPS-RUNS (e2e/hil/gaps-runs.mjs): the Runs screen,
 * the app's own records of what happened (its session log, the store's
 * notifications and machine state, the live sample ring) and the data folder.
 *
 * Times are the page's wall clock (`performance.timeOrigin +
 * performance.now()`), the base the app log uses (src/diagnostics/log.ts), so
 * a probe's time lines up with an ack in `__madLog`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_URL, DEVICE_WAIT_MS, OPFS_DIR, press, pageClock, waitPageTime, readAppLog } from '../fixtures.mjs';

const ARTIFACTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'artifacts');

// ── Verdict bookkeeping ──

/**
 * One verdict per behaviour id, whatever happens: `finish` gives every id that
 * has none a FAIL that says why it was not reached.
 */
export function makeBook(v, ids) {
  const done = new Set();
  const once = (id, fn) => {
    if (done.has(id)) return;
    done.add(id);
    fn();
  };
  return {
    pass: (id, note = '') => once(id, () => v.pass(id, note)),
    fail: (id, note) => once(id, () => v.fail(id, note)),
    blocked: (id, note) => once(id, () => v.blocked(id, note)),
    benchLimit: (id, note) => once(id, () => v.benchLimit(id, note)),
    has: (id) => done.has(id),
    finish(why) {
      for (const id of ids) {
        if (!done.has(id)) {
          done.add(id);
          v.fail(id, `not checked: ${why || 'the scenario ended before this check'}`);
        }
      }
    },
  };
}

/** The parts of one behaviour, judged together: PASS only when every part held. */
export function parts() {
  const list = [];
  const api = {
    ok(text) {
      list.push({ ok: true, text });
    },
    bad(text) {
      list.push({ ok: false, text });
    },
    /** Record `cond` as a part; returns it. */
    expect(cond, text, badText) {
      list.push({ ok: Boolean(cond), text: cond ? text : (badText ?? text) });
      return Boolean(cond);
    },
    /** Run a step; a throw becomes a failed part. Returns the step's value or undefined. */
    async step(label, fn) {
      try {
        return await fn();
      } catch (err) {
        list.push({ ok: false, text: `${label}: ${err instanceof Error ? err.message : String(err)}` });
        return undefined;
      }
    },
    get failed() {
      return list.some((p) => !p.ok);
    },
    get size() {
      return list.length;
    },
    /** Record the verdict of `id` in `book` from the parts. */
    record(book, id) {
      const bad = list.filter((p) => !p.ok).map((p) => p.text);
      const good = list.filter((p) => p.ok).map((p) => p.text);
      if (list.length === 0) book.fail(id, 'no part of it was checked');
      else if (bad.length) book.fail(id, `${bad.join(' | ')}${good.length ? ` [held: ${good.join('; ')}]` : ''}`);
      else book.pass(id, good.join('; '));
    },
  };
  return api;
}

// ── Clock and polling ──

export const pageNow = (page) => page.evaluate(() => performance.timeOrigin + performance.now());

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

// ── In-page probes ──

/**
 * Record, from now on: every notification the store raises (the toasts; a
 * toast dismisses itself after 4-8 s), every machine state it receives (the
 * Live badges render it; polled at 1 Hz), and every change of the Run test
 * button's label and disabled flag.
 */
export async function installProbes(page) {
  await page.evaluate(async () => {
    if (globalThis.__gr) return;
    const { useStore } = await import('/src/store/useStore.ts');
    const now = () => performance.timeOrigin + performance.now();
    const gr = { toasts: [], states: [], button: [] };
    globalThis.__gr = gr;
    const seen = new Set();
    let lastState;
    const take = (s) => {
      for (const n of s.notifications) {
        if (seen.has(n.id)) continue;
        seen.add(n.id);
        gr.toasts.push({ type: n.Type, msg: n.Message, t: now() });
      }
      if (s.machineState !== lastState) {
        lastState = s.machineState;
        const m = s.machineState;
        gr.states.push(
          m
            ? { t: now(), testRunning: Boolean(m.testRunning), motionEnabled: Boolean(m.motionEnabled), faulted: m.faultedReason }
            : { t: now(), unknown: true },
        );
      }
    };
    take(useStore.getState());
    useStore.subscribe(take);
    let last = '';
    const watch = () => {
      const b = document.querySelector('[data-testid="run-test"]');
      const text = b ? (b.textContent ?? '').trim() : null;
      const disabled = b ? b.disabled : null;
      const key = JSON.stringify([text, disabled]);
      if (key !== last) {
        last = key;
        gr.button.push({ t: now(), text, disabled });
      }
    };
    new MutationObserver(watch).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    watch();
  });
}

export const toastsSince = (page, t = 0) =>
  page.evaluate((t0) => (globalThis.__gr?.toasts ?? []).filter((x) => x.t >= t0), t);
export const statesSince = (page, t = 0) =>
  page.evaluate((t0) => (globalThis.__gr?.states ?? []).filter((x) => x.t >= t0), t);
export const buttonSince = (page, t = 0) =>
  page.evaluate((t0) => (globalThis.__gr?.button ?? []).filter((x) => x.t >= t0), t);

/** The machine state the Live badges render, from the store. */
export const storeState = (page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const s = useStore.getState().machineState;
    return s ? { testRunning: Boolean(s.testRunning), motionEnabled: Boolean(s.motionEnabled), faulted: s.faultedReason } : null;
  });

// ── The app log ──

export async function logSince(page, t = 0) {
  const entries = (await readAppLog(page))?.entries ?? [];
  return entries.filter((e) => e.t >= t);
}
export const tagged = (es, cat, tag) => es.filter((e) => e.cat === cat && e.tag === tag);
/** Logged outgoing writes of one command (worker `tx`, msg `NAME(id)`). */
export const txOf = (es, name) => tagged(es, 'proto', 'tx').filter((e) => String(e.msg ?? '').startsWith(`${name}(`));
/** Logged acks (or nacks) of one write command. */
export const repliesOf = (es, name, kind = 'ack') =>
  tagged(es, 'proto', kind).filter((e) => String(e.msg ?? '').startsWith(`${name}(`));
/** A log entry's data, with nested values the sanitizer turned into JSON strings parsed back. */
export function dataOf(e) {
  const out = { ...(e?.data ?? {}) };
  for (const [k, val] of Object.entries(out)) {
    if (typeof val === 'string' && /^[[{]/.test(val)) {
      try {
        out[k] = JSON.parse(val);
      } catch {
        /* a truncated value stays a string */
      }
    }
  }
  return out;
}

// ── The live sample ring (src/store/liveBuffer.ts) ──

/** The live clock now (s), after checking the module is the app's own instance. */
export async function liveNow(page) {
  return page.evaluate(async () => {
    const lb = await import('/src/store/liveBuffer.ts');
    const mine = lb.latestLiveSample()?.t;
    const apps = globalThis.__madLive?.latest()?.t;
    if (mine !== apps) throw new Error(`HARNESS: /src/store/liveBuffer.ts is not the app's instance (${mine} vs ${apps})`);
    return lb.liveClockSeconds();
  });
}

/**
 * Every live sample since `sinceS` (live clock), at full precision, each with
 * its page wall time: { t (s), wall (ms), p, c (commanded), sp (target), s
 * (sample position), all mm }.
 */
export async function liveSince(page, sinceS) {
  return page.evaluate(async (since) => {
    const lb = await import('/src/store/liveBuffer.ts');
    const off = performance.timeOrigin + performance.now() - lb.liveClockSeconds() * 1000;
    return lb.liveSamplesSince(since).map((x) => ({
      t: x.t,
      wall: off + x.t * 1000,
      p: x.machinePosition,
      c: x.machineCommanded,
      sp: x.machineSetpoint,
      s: x.samplePosition,
    }));
  }, sinceS);
}

export const liveLatest = (page) => page.evaluate(() => globalThis.__madLive?.latest() ?? null);

/** Wait until the live position has not moved more than `stillMm` for `forMs`; returns the sample. */
export async function awaitStill(page, { stillMm = 0.0005, forMs = 400, timeoutMs = 30_000 } = {}) {
  const clock = await pageClock(page);
  let ref = null;
  let since = 0;
  for (;;) {
    const s = await liveLatest(page);
    const el = await clock.elapsed();
    if (s && Number.isFinite(s.machinePosition)) {
      if (ref === null || Math.abs(s.machinePosition - ref.machinePosition) > stillMm) {
        ref = s;
        since = el;
      } else if (el - since >= forMs) {
        return s;
      }
    }
    if (el >= timeoutMs) throw new Error(`the axis never came to rest within ${timeoutMs} ms (last ${ref?.machinePosition})`);
    await waitPageTime(page, 40);
  }
}

// ── The data folder (OPFS) ──

export async function readDataFile(page, rel) {
  return page.evaluate(async ([dirName, path]) => {
    try {
      let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(dirName);
      const segs = path.split('/');
      for (const s of segs.slice(0, -1)) dir = await dir.getDirectoryHandle(s);
      return await (await (await dir.getFileHandle(segs[segs.length - 1])).getFile()).text();
    } catch {
      return null;
    }
  }, [OPFS_DIR, rel]);
}

export async function writeDataFile(page, rel, text) {
  await page.evaluate(async ([dirName, path, body]) => {
    let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(dirName, { create: true });
    const segs = path.split('/');
    for (const s of segs.slice(0, -1)) dir = await dir.getDirectoryHandle(s, { create: true });
    const w = await (await dir.getFileHandle(segs[segs.length - 1], { create: true })).createWritable();
    await w.write(body);
    await w.close();
  }, [OPFS_DIR, rel, text]);
}

export async function readRunRecord(page, name) {
  const text = await readDataFile(page, `testRuns/${name}.json`);
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

// ── The Runs screen ──

export const runner = (page) => page.locator('.panel', { hasText: 'New test' });
export const runButton = (page) => page.getByTestId('run-test');
export const previewButton = (page) => runner(page).getByRole('button', { name: 'Preview G-code' });
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const rowOf = (page, name) =>
  page.locator('tbody tr').filter({ has: page.locator('td:first-child', { hasText: new RegExp(`^\\s*${esc(name)}\\s*$`) }) });

export async function badgeOf(page, name) {
  const row = rowOf(page, name);
  if ((await row.count()) === 0) return null;
  return ((await row.first().locator('.badge').first().textContent()) ?? '').trim();
}

/** What the runner says now (its message line), or null. */
export const runnerMessage = (page) =>
  page.evaluate(() => {
    const panel = [...document.querySelectorAll('.panel')].find((p) => /New test/i.test(p.querySelector('h2')?.textContent ?? ''));
    if (!panel) return null;
    const btn = panel.querySelector('[data-testid="run-test"]');
    const spans = btn ? [...btn.parentElement.querySelectorAll('span.muted')] : [];
    const texts = spans.map((s) => (s.textContent ?? '').trim()).filter((t) => t && t !== 'Connect a device to run.');
    return texts.length ? texts[texts.length - 1] : null;
  });

export async function gotoRuns(page) {
  if (!page.url().endsWith('#/runs')) await page.goto(`${APP_URL}#/runs`);
  await runButton(page).waitFor({ timeout: DEVICE_WAIT_MS });
}

/** On #/runs, pick the sample (by serial) and the motion profile (by name); '' clears one. */
export async function selectProfiles(page, sample, motion) {
  await gotoRuns(page);
  const panel = runner(page);
  const pick = async (index, value) => {
    const sel = panel.locator('select').nth(index);
    if (value) await sel.locator(`option[value="${value}"]`).waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
    await sel.selectOption(value);
  };
  if (sample !== undefined) await pick(0, sample ? `s-${sample}` : '');
  if (motion !== undefined) await pick(1, motion ? `m-${motion}` : '');
  // Let React render the selection before anything reads the runner.
  await waitPageTime(page, 200);
}

/**
 * Press Run test and wait until the start has settled: the worker logged the
 * test started or failed, and the runner shows its message. Returns
 * { t0, name, started, message }.
 */
export async function startRun(page) {
  const t0 = await pageNow(page);
  await press(runButton(page));
  // The outcome comes from the worker's log of this start only: the runner's
  // message line can still show the previous run's text for a render.
  const outcome = await until(page, 'the run start settling (test-started / test-failed)', async () => {
    const es = await logSince(page, t0);
    if (tagged(es, 'proto', 'test-started').length) return 'started';
    if (tagged(es, 'proto', 'test-failed').length) return 'failed';
    // A refused sample-profile write fails the start before runTest logs anything.
    if ((await pageNow(page)) - t0 > 3000 && /couldn't be written/.test((await runnerMessage(page)) ?? '')) return 'failed';
    return null;
  }, { timeoutMs: 60_000, pollMs: 100 });
  const es = await logSince(page, t0);
  const name = tagged(es, 'proto', 'test-program')[0]?.msg ?? null;
  const fits = (m) => (outcome === 'started' ? m === `Test ${name} started.` : /^Test failed|couldn't be written/.test(m));
  const message = await until(page, 'the runner message', async () => {
    const m = await runnerMessage(page);
    return m && fits(m) ? m : null;
  }, { timeoutMs: 5000 }).catch(() => runnerMessage(page));
  return { t0, name: name ?? (message?.match(/(\d{6})/)?.[1] ?? null), started: outcome === 'started', message };
}

const ENDING = /^(Test Complete!|Test aborted|Test refused|Test stopped)/;

/** The first notification after `t0` that ends a test: { type, msg, t }. */
export async function awaitEnding(page, t0, { timeoutMs = 60_000 } = {}) {
  return until(page, 'the firmware ending the test (Test Complete! / Test aborted / Test refused / Test stopped)', async () =>
    (await toastsSince(page, t0)).find((x) => ENDING.test(x.msg)) ?? null, { timeoutMs, pollMs: 100 });
}

/** Wait until run `name`'s History badge reads `want`; returns the badge it last read. */
export async function awaitBadge(page, name, want, { timeoutMs = 10_000 } = {}) {
  let last = null;
  try {
    await until(page, `run ${name}'s badge '${want}'`, async () => {
      last = await badgeOf(page, name);
      return last === want;
    }, { timeoutMs, pollMs: 100 });
  } catch {
    /* the caller judges `last` */
  }
  return last;
}

/**
 * Download run `name` from its History row; returns the CSV text (kept as an
 * artifact). A download the app reports failed ('Download of <name> failed')
 * is pressed again, as a user would, up to `tries` times; each failure is
 * pushed to `failures` so the caller can say so.
 */
export async function downloadRun(page, name, scenario, { tries = 3, failures = [] } = {}) {
  await gotoRuns(page);
  const row = rowOf(page, name);
  for (let k = 1; ; k++) {
    const t0 = await pageNow(page);
    await press(row.getByRole('button', { name: /Download data/i }), { timeout: DEVICE_WAIT_MS });
    const outcome = await until(page, `run ${name} downloaded`, async () => {
      if (await row.locator('.badge.downloaded').count()) return 'ok';
      const bad = (await toastsSince(page, t0)).find((x) => x.msg.startsWith(`Download of ${name} failed`));
      return bad ? bad.msg : null;
    }, { timeoutMs: 120_000, pollMs: 200 });
    if (outcome === 'ok') break;
    failures.push(`try ${k}: ${outcome}`);
    if (k >= tries) throw new Error(`download of ${name} failed ${k} times: ${failures.join('; ')}`);
    await waitPageTime(page, 3000);
  }
  const text = await readDataFile(page, `testRuns/${name}.csv`);
  if (text) {
    try {
      mkdirSync(ARTIFACTS, { recursive: true });
      writeFileSync(join(ARTIFACTS, `${scenario.replace(/[^a-z0-9_-]/gi, '_')}_${name}.csv`), text);
    } catch {
      /* diagnostics never fail a run */
    }
  }
  return text;
}

/** Keep something about a run with the artifacts (diagnostics only). */
export function keepArtifact(file, value) {
  try {
    mkdirSync(ARTIFACTS, { recursive: true });
    writeFileSync(join(ARTIFACTS, file), typeof value === 'string' ? value : JSON.stringify(value, null, 1));
  } catch {
    /* diagnostics never fail a run */
  }
}

/** Leave the machine with motion off (every scenario's finally). */
export async function motionOff(page) {
  try {
    await page.goto(`${APP_URL}#/live`);
    const disable = page.getByRole('button', { name: 'Disable motion' });
    await disable.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
    if (await disable.count()) await press(disable, { timeout: 5000 });
    await page.getByText('Motion: disabled').waitFor({ timeout: 5000 });
  } catch {
    try {
      await page.evaluate(async () => {
        const { useStore } = await import('/src/store/useStore.ts');
        await useStore.getState().setMotionEnabled(false);
      });
    } catch {
      /* the page is gone: the next connect resets the board anyway */
    }
  }
}

// ── Profiles ──

export const rel = (distance, velocity) => ({
  moveType: 'linear',
  absoluteOrRelative: 'relative',
  moveParameters: { position: 0, velocity, distance, time: 0, circularOffset: 0 },
});
export const abs = (position, velocity) => ({
  moveType: 'linear',
  absoluteOrRelative: 'absolute',
  moveParameters: { position, velocity, distance: 0, time: 0, circularOffset: 0 },
});
export const hold = (ms) => ({
  moveType: 'dwell',
  absoluteOrRelative: 'absolute',
  moveParameters: { position: 0, velocity: 0, distance: 0, time: ms, circularOffset: 0 },
});
/** A waveform move about a relative centre offset. */
export const wave = (offset, p) => ({
  moveType: 'math',
  absoluteOrRelative: 'relative',
  moveParameters: { position: 0, velocity: 0, distance: offset, time: 0, ...p },
});

export const sampleProfile = (serial, maxDisplacement = 100) => ({
  serial, maxForce: 500, maxVelocity: 60, maxDisplacement, sampleWidth: 4, sampleThickness: 1.5,
});

// ── Small numerics ──

export const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : String(x));
export const ms = (x) => `${Math.round(x)} ms`;
