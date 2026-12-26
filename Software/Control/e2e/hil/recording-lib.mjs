/* global document, navigator, performance, indexedDB, MutationObserver */
/**
 * Page helpers for HIL-RECORDING (e2e/hil/recording.mjs): the Runs screen's
 * History, the app's own record of what it showed (store notifications, the
 * download progress line, every History row's badge and Download button),
 * the data folder (OPFS) and the app's test counter (IndexedDB).
 *
 * Times are the page's wall clock (`performance.timeOrigin +
 * performance.now()`), the base the app log uses, so a probe time lines up
 * with a worker log entry.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_URL, DEVICE_WAIT_MS, OPFS_DIR, press, pageClock, waitPageTime } from '../fixtures.mjs';

const ARTIFACTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'artifacts');

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const f1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : String(x));
export const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : String(x));
export const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;

/** Keep something with the artifacts (diagnostics only, never fails a run). */
export function keepArtifact(file, value) {
  try {
    mkdirSync(ARTIFACTS, { recursive: true });
    writeFileSync(join(ARTIFACTS, file), typeof value === 'string' ? value : JSON.stringify(value, null, 1));
  } catch {
    /* diagnostics never fail a run */
  }
}

// ── Verdicts ──

/** One verdict per id whatever happens: `finish` FAILs every id left without one. */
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
    finish(err) {
      for (const id of ids) {
        if (!done.has(id)) {
          done.add(id);
          v.fail(id, `not checked: the scenario stopped first (${err?.message ?? 'no verdict reached'})`);
        }
      }
    },
  };
}

/** The parts of one behaviour: PASS only when every part held. */
export function parts() {
  const list = [];
  return {
    ok(text) {
      list.push({ ok: true, text });
    },
    bad(text) {
      list.push({ ok: false, text });
    },
    expect(cond, good, bad) {
      list.push({ ok: Boolean(cond), text: cond ? good : (bad ?? `NOT ${good}`) });
      return Boolean(cond);
    },
    record(book, id) {
      const bad = list.filter((p) => !p.ok).map((p) => p.text);
      const good = list.filter((p) => p.ok).map((p) => p.text);
      if (list.length === 0) book.fail(id, 'no part of it was checked');
      else if (bad.length) book.fail(id, `${bad.join(' | ')}${good.length ? ` [held: ${good.join('; ')}]` : ''}`);
      else book.pass(id, good.join('; '));
    },
  };
}

// ── Clock ──

export const pageNow = (page) => page.evaluate(() => performance.timeOrigin + performance.now());

// ── The probe: what the app showed, with times ──

/**
 * Record from now on: every notification the store raises (toasts dismiss
 * themselves after 4-8 s), every connection / testRunning change, the
 * download progress line, and every History row's badge and Download button.
 * Installed once per page; it survives route changes and reconnects.
 */
export async function installProbe(page) {
  await page.evaluate(async () => {
    if (globalThis.__rec) return;
    const { useStore } = await import('/src/store/useStore.ts');
    const now = () => performance.timeOrigin + performance.now();
    const rec = { notes: [], states: [], progress: [], rows: [] };
    globalThis.__rec = rec;
    const seen = new Set();
    let lastKey = '';
    const take = (s) => {
      for (const n of s.notifications) {
        if (seen.has(n.id)) continue;
        seen.add(n.id);
        rec.notes.push({ t: now(), type: n.Type, msg: String(n.Message ?? '') });
      }
      const running = s.machineState ? Boolean(s.machineState.testRunning) : null;
      const key = `${s.connection}|${running}`;
      if (key !== lastKey) {
        lastKey = key;
        rec.states.push({ t: now(), connection: s.connection, testRunning: running });
      }
    };
    take(useStore.getState());
    useStore.subscribe(take);
    let lastProgress;
    const lastRow = new Map();
    const watch = () => {
      const label = document.querySelector('[data-testid="download-progress"] .label');
      const text = label ? (label.textContent ?? '').trim() : null;
      if (text !== lastProgress) {
        lastProgress = text;
        rec.progress.push({ t: now(), text });
      }
      const panel = [...document.querySelectorAll('.panel')].find(
        (p) => (p.querySelector('h2')?.textContent ?? '').trim() === 'History',
      );
      if (!panel) return;
      for (const tr of panel.querySelectorAll('tbody tr')) {
        const name = (tr.cells[0]?.textContent ?? '').trim();
        const buttons = [...tr.querySelectorAll('button')];
        const dl = buttons.find((b) => /^(Download data|Downloading…)$/.test((b.textContent ?? '').trim()));
        const st = {
          badge: (tr.querySelector('.badge')?.textContent ?? '').trim(),
          downloaded: tr.querySelector('.badge.downloaded') !== null,
          dl: dl ? (dl.textContent ?? '').trim() : null,
          disabled: dl ? dl.disabled : null,
        };
        const key = JSON.stringify(st);
        if (lastRow.get(name) !== key) {
          lastRow.set(name, key);
          rec.rows.push({ t: now(), name, ...st });
        }
      }
    };
    new MutationObserver(watch).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    watch();
  });
}

export const notesSince = (page, t) =>
  page.evaluate((t0) => (globalThis.__rec?.notes ?? []).filter((n) => n.t >= t0), t);
export const statesSince = (page, t) =>
  page.evaluate((t0) => (globalThis.__rec?.states ?? []).filter((n) => n.t >= t0), t);
export const allStates = (page) => page.evaluate(() => globalThis.__rec?.states ?? []);
export const progressSince = (page, t) =>
  page.evaluate((t0) => (globalThis.__rec?.progress ?? []).filter((n) => n.t >= t0), t);
export const rowHistory = (page, name) =>
  page.evaluate((n) => (globalThis.__rec?.rows ?? []).filter((r) => r.name === n), name);

/** Was the machine reporting a test running at page time `t`? (null: unknown) */
export async function runningAt(page, t) {
  const states = await allStates(page);
  let at = null;
  for (const s of states) {
    if (s.t <= t) at = s;
    else break;
  }
  return at ? at.testRunning : null;
}

/** Clear the toasts (a user clicks them away): they can sit over a row's buttons. */
export async function dismissToasts(page) {
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const st = useStore.getState();
    for (const n of [...st.notifications]) st.dismissNotification(n.id);
  });
}

// ── The Runs screen ──

export const rowOf = (page, name) =>
  page
    .locator('tbody tr')
    .filter({ has: page.locator('td:first-child', { hasText: new RegExp(`^\\s*${esc(name)}\\s*$`) }) })
    .first();

/** Every History row now: name → { badge (how the run ended), downloaded, dl (Download button label or null), disabled }. */
export const rowStates = (page) =>
  page.evaluate(() => {
    const out = {};
    const panel = [...document.querySelectorAll('.panel')].find(
      (p) => (p.querySelector('h2')?.textContent ?? '').trim() === 'History',
    );
    if (!panel) return out;
    for (const tr of panel.querySelectorAll('tbody tr')) {
      const name = (tr.cells[0]?.textContent ?? '').trim();
      const buttons = [...tr.querySelectorAll('button')];
      const dl = buttons.find((b) => /^(Download data|Downloading…)$/.test((b.textContent ?? '').trim()));
      out[name] = {
        badge: (tr.querySelector('.badge')?.textContent ?? '').trim(),
        downloaded: tr.querySelector('.badge.downloaded') !== null,
        dl: dl ? (dl.textContent ?? '').trim() : null,
        disabled: dl ? dl.disabled : null,
      };
    }
    return out;
  });

export async function rowBadge(page, name) {
  return (await rowStates(page))[name]?.badge ?? '';
}

/** Mount Test runs afresh (Live first), so the runner and History re-read the data folder. */
export async function gotoRuns(page) {
  await page.goto(`${APP_URL}#/live`);
  await page.goto(`${APP_URL}#/runs`);
  await page.getByTestId('run-test').waitFor({ timeout: DEVICE_WAIT_MS });
}

/** Wait until the History shows every row in `names`. */
export async function awaitRows(page, names, timeoutMs = DEVICE_WAIT_MS) {
  const clock = await pageClock(page);
  for (;;) {
    const rows = await rowStates(page);
    if (names.every((n) => rows[n])) return rows;
    if ((await clock.elapsed()) > timeoutMs) {
      throw new Error(`History never showed ${names.join(', ')} (it shows ${Object.keys(rows).join(', ') || 'nothing'})`);
    }
    await waitPageTime(page, 200);
  }
}

/** The runner's message line, '' when none. */
export const runnerMessage = (page) =>
  page
    .evaluate(() => {
      const panel = [...document.querySelectorAll('.panel')].find((p) => /New test/i.test(p.querySelector('h2')?.textContent ?? ''));
      const spans = panel ? [...panel.querySelectorAll('span.muted')] : [];
      return spans.map((s) => (s.textContent ?? '').trim()).filter((t) => t && t !== 'Connect a device to run.').pop() ?? '';
    })
    .catch(() => '');

/** Test runs → New test: pick the seeded sample (by serial) and motion profile (by name). */
export async function selectProfiles(page, serial, motion) {
  await gotoRuns(page);
  const panel = page.locator('.panel', { hasText: 'New test' });
  const pick = async (index, value) => {
    const select = panel.locator('select').nth(index);
    await select.locator(`option[value="${value}"]`).waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
    await select.selectOption(value);
  };
  await pick(0, `s-${serial}`);
  await pick(1, `m-${motion}`);
  await waitPageTime(page, 200);
}

/** Press Run test; resolves { name, t0 } once the worker logged the test started. */
export async function startRun(page, H) {
  const t0 = await pageNow(page);
  await press(page.getByTestId('run-test'));
  const clock = await pageClock(page);
  for (;;) {
    const es = (await H.appLogEntries(page)).filter((e) => e.cat === 'proto' && e.t >= t0);
    const started = es.find((e) => e.tag === 'test-started');
    if (started) return { name: String(started.msg), t0 };
    const failed = es.find((e) => e.tag === 'test-failed');
    if (failed) throw new Error(`the run did not start: ${failed.msg}`);
    const msg = await runnerMessage(page);
    if (/couldn't be written|^Test failed/.test(msg)) throw new Error(`the run did not start: ${msg}`);
    if ((await clock.elapsed()) > 30_000) throw new Error(`the run never started; the runner reads "${msg}"`);
    await waitPageTime(page, 100);
  }
}

/**
 * Wait (on Test runs) until run `name` reads 'completed'. Throws at once on a
 * firmware abort, and when "Test Complete!" came but the badge did not follow
 * (BUG-1). Returns { completeAt } (page time of "Test Complete!", or null).
 */
export async function awaitCompleted(page, name, t0, budgetMs) {
  const clock = await pageClock(page);
  let sawComplete = null;
  for (;;) {
    const notes = await notesSince(page, t0);
    const complete = notes.find((n) => /Test Complete!/.test(n.msg));
    const badge = await rowBadge(page, name);
    if (badge === 'completed') return { completeAt: complete?.t ?? null };
    const early = notes.find((n) => /^(Test aborted|Test stopped|Failed to open)/.test(n.msg));
    if (early) throw new Error(`run ${name} ended early: "${early.msg.trim()}" (badge '${badge}')`);
    const el = await clock.elapsed();
    if (complete && sawComplete === null) sawComplete = el;
    if (sawComplete !== null && el - sawComplete > 6000) {
      throw new Error(`the firmware said "Test Complete!" but run ${name} still reads '${badge}' 6 s later (BUG-1)`);
    }
    if (el > budgetMs) throw new Error(`run ${name} never completed within ${budgetMs} ms (badge '${badge}')`);
    await waitPageTime(page, 200);
  }
}

// ── Downloads ──

const progressKb = (text) => {
  const m = /^Downloading .*… (\d+) KB$/.exec(text ?? '');
  return m ? Number(m[1]) : null;
};

/**
 * Press Download data on run `name`'s History row and follow it to its end:
 * the badge turning 'downloaded', or the toast "Download of <name> failed".
 *
 *   during(elapsedMs)  called once, 800 ms in, while the download runs
 *   interruptAtKb + interrupt()  called once when the progress line reaches that many KB
 *
 * Returns { ok, msg, ms, kbAtInterrupt, during, after (row state), progress
 * (texts shown), csv (text saved in the folder, or null), record ({status,
 * dataFilePath} in the folder), log (the worker's download-done/-failed) }.
 */
export async function attemptDownload(page, H, name, opts = {}) {
  const { timeoutMs = 90_000, interruptAtKb = null, interrupt = null, during = null } = opts;
  await dismissToasts(page);
  const row = rowOf(page, name);
  await row.waitFor({ timeout: DEVICE_WAIT_MS });
  const t0 = await pageNow(page);
  await press(row.getByRole('button', { name: 'Download data' }), { timeout: DEVICE_WAIT_MS });
  const clock = await pageClock(page);
  let duringSeen = null;
  let kbAtInterrupt = null;
  let interruptAt = null;
  let outcome = null;
  while (!outcome) {
    const el = await clock.elapsed();
    if (during && duringSeen === null && el >= 800) duringSeen = await during(el);
    if (interrupt && kbAtInterrupt === null) {
      const label = await page
        .locator('[data-testid="download-progress"] .label')
        .textContent({ timeout: 500 })
        .catch(() => null);
      const kb = progressKb((label ?? '').trim());
      if (kb !== null && kb >= interruptAtKb) {
        kbAtInterrupt = kb;
        interruptAt = await pageNow(page);
        await interrupt();
      }
    }
    const notes = await notesSince(page, t0);
    const bad = notes.find((n) => n.msg.startsWith(`Download of ${name} failed`));
    if (bad) {
      outcome = { ok: false, msg: bad.msg, ms: bad.t - t0 };
    } else if ((await rowStates(page))[name]?.downloaded) {
      outcome = { ok: true, msg: '', ms: (await pageNow(page)) - t0 };
    } else if (el > timeoutMs) {
      outcome = { ok: false, msg: `(no outcome within ${timeoutMs} ms)`, ms: el, timedOut: true };
    } else {
      await waitPageTime(page, 100);
    }
  }
  // The worker's log crosses in 250 ms batches; the runs screen clears the
  // progress line 2.5 s after the end.
  let log = null;
  const lclock = await pageClock(page);
  while (!log && (await lclock.elapsed()) < 3000) {
    await waitPageTime(page, 250);
    const es = (await H.appLogEntries(page)).filter((e) => e.cat === 'proto' && e.t >= t0);
    const hit = es.find(
      (e) => (e.tag === 'download-failed' && e.data?.testName === name) || (e.tag === 'download-done' && e.msg === name),
    );
    if (hit) log = { tag: hit.tag, msg: hit.msg, data: hit.data ?? {} };
  }
  const after = (await rowStates(page))[name] ?? null;
  const progress = (await progressSince(page, t0)).map((p) => p.text);
  const csv = await readFolderFile(page, `testRuns/${name}.csv`);
  const recordText = await readFolderFile(page, `testRuns/${name}.json`);
  let record = null;
  try {
    const r = recordText ? JSON.parse(recordText) : null;
    record = r ? { status: r.status, dataFilePath: r.dataFilePath ?? null } : null;
  } catch {
    record = { status: '(unreadable)' };
  }
  return { ...outcome, t0, kbAtInterrupt, interruptAt, during: duringSeen, after, progress, csv, record, log };
}

/** Download a recording through the app's own device client, bypassing History and the folder. */
export async function downloadDirect(page, name) {
  return page.evaluate(async (n) => {
    const { deviceClient } = await import('/src/device/session.ts');
    const r = await deviceClient.downloadTestFile(n);
    return { ok: Boolean(r.success), csv: r.csv ?? null, error: r.error ?? null, bytes: r.sampleBytes ?? 0 };
  }, name);
}

// ── CSV ──

/** What a recording CSV holds: rows, span, gaps, setpoint excursion, repeated forces. */
export function csvFacts(text) {
  const lines = (text ?? '').trim().split('\n');
  const hdr = (lines[0] ?? '').split(',');
  const ti = hdr.indexOf('time_us');
  const fi = hdr.indexOf('force_mN');
  const pi = hdr.indexOf('position_nm');
  const si = hdr.indexOf('setpoint_nm');
  const t = [];
  const f = [];
  const p = [];
  const s = [];
  for (const l of lines.slice(1)) {
    const c = l.split(',');
    const tt = Number(c[ti]);
    if (!Number.isFinite(tt)) continue;
    t.push(tt);
    f.push(Number(c[fi]));
    p.push(Number(c[pi]));
    s.push(Number(c[si]));
  }
  const n = t.length;
  if (n === 0) return { n: 0, header: lines[0] ?? '' };
  let monotonic = true;
  let maxGapUs = 0;
  let dupAdj = 0;
  let longestDup = 1;
  let cur = 1;
  const gaps = [];
  for (let i = 1; i < n; i += 1) {
    const dt = t[i] - t[i - 1];
    if (dt <= 0) monotonic = false;
    if (dt > maxGapUs) maxGapUs = dt;
    if (f[i] === f[i - 1]) {
      dupAdj += 1;
      cur += 1;
      if (cur > longestDup) longestDup = cur;
    } else {
      cur = 1;
    }
    if (dt >= 5000) gaps.push({ i, tS: t[i] / 1e6, dtMs: dt / 1000, repeatsForce: f[i] === f[i - 1] });
  }
  const sMax = Math.max(...s.filter(Number.isFinite));
  const pMax = Math.max(...p.filter(Number.isFinite));
  return {
    n,
    header: lines[0],
    firstS: t[0] / 1e6,
    spanS: (t[n - 1] - t[0]) / 1e6,
    monotonic,
    maxGapMs: maxGapUs / 1000,
    spExcursionMm: (sMax - s[0]) / 1e6,
    posExcursionMm: (pMax - p[0]) / 1e6,
    dupAdj,
    dupPct: (100 * dupAdj) / Math.max(1, n - 1),
    longestDup,
    distinctForces: new Set(f).size,
    gaps,
  };
}

export const describeCsv = (c) =>
  c.n === 0
    ? 'no rows'
    : `${c.n} rows over ${f1(c.spanS)} s (first at ${f3(c.firstS)} s, largest gap ${f1(c.maxGapMs)} ms), ` +
      `setpoint rose ${f3(c.spExcursionMm)} mm`;

// ── The data folder (OPFS) and the test counter (IndexedDB) ──

export async function readFolderFile(page, rel) {
  return page
    .evaluate(
      async ([dirName, path]) => {
        try {
          let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(dirName);
          const segs = path.split('/');
          for (const seg of segs.slice(0, -1)) dir = await dir.getDirectoryHandle(seg);
          return await (await (await dir.getFileHandle(segs[segs.length - 1])).getFile()).text();
        } catch {
          return null;
        }
      },
      [OPFS_DIR, rel],
    )
    .catch(() => null);
}

/** Every file of one data-folder subdirectory: { name: text }. */
export async function snapshotDir(page, sub) {
  return page.evaluate(
    async ([dirName, s]) => {
      const out = {};
      const dir = await (await (await navigator.storage.getDirectory()).getDirectoryHandle(dirName)).getDirectoryHandle(s);
      for await (const [n, h] of dir.entries()) {
        if (h.kind === 'file') out[n] = await (await h.getFile()).text();
      }
      return out;
    },
    [OPFS_DIR, sub],
  );
}

/** Write files into one data-folder subdirectory. */
export async function restoreDir(page, sub, files) {
  await page.evaluate(
    async ([dirName, s, fs]) => {
      const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(dirName, { create: true });
      const dir = await root.getDirectoryHandle(s, { create: true });
      for (const [n, text] of Object.entries(fs)) {
        const w = await (await dir.getFileHandle(n, { create: true })).createWritable();
        await w.write(text);
        await w.close();
      }
    },
    [OPFS_DIR, sub, files],
  );
}

/** Seed saved sample and motion profiles into the data folder. */
export async function seedProfiles(page, { samples = [], motions = [] }) {
  await page.evaluate(
    async ({ dirName, samples: ss, motions: ms }) => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(dirName, { create: true });
      const write = async (sub, name, obj) => {
        const d = await dir.getDirectoryHandle(sub, { create: true });
        const w = await (await d.getFileHandle(`${name}.json`, { create: true })).createWritable();
        await w.write(JSON.stringify(obj));
        await w.close();
      };
      const now = new Date().toISOString();
      for (const s of ss) await write('sampleProfiles', s.serial, { id: `s-${s.serial}`, name: s.serial, createdAt: now, profile: s });
      for (const m of ms) {
        await write('motionProfiles', m.name, {
          id: `m-${m.name}`,
          name: m.name,
          description: '',
          createdAt: now,
          profile: { name: m.name, description: '', sets: [{ name: 'Set', executions: 1, moves: m.moves }] },
        });
      }
    },
    { dirName: OPFS_DIR, samples, motions },
  );
}

/**
 * Create run records through the app's own DataStore (its record file and
 * its index row), as TestRunner does. Refuses a second module instance: that
 * one would have no folder.
 */
export async function seedRunRecords(page, entries) {
  await page.evaluate(async (es) => {
    const { dataStore } = await import('/src/storage/DataStore.ts');
    if (!dataStore.connected) throw new Error('HARNESS: /src/storage/DataStore.ts is not the app instance (no folder)');
    for (const e of es) await dataStore.createTestRun(e);
  }, entries);
}

/**
 * The app's test counter (idb-keyval 'mad.testCounter' in 'keyval-store'):
 * op 'get', 'set' (value) or 'delete'. Returns the value after.
 */
export async function testCounter(page, op, value) {
  return page.evaluate(
    async ([o, val]) => {
      const db = await new Promise((resolve, reject) => {
        const r = indexedDB.open('keyval-store');
        r.onupgradeneeded = () => r.result.createObjectStore('keyval');
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      const run = (mode, fn) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction('keyval', mode);
          const req = fn(tx.objectStore('keyval'));
          tx.oncomplete = () => resolve(req?.result);
          tx.onerror = () => reject(tx.error);
        });
      if (o === 'set') await run('readwrite', (st) => st.put(val, 'mad.testCounter'));
      if (o === 'delete') await run('readwrite', (st) => st.delete('mad.testCounter'));
      const got = await run('readonly', (st) => st.get('mad.testCounter'));
      db.close();
      return got ?? null;
    },
    [op, value ?? null],
  );
}

// ── Profiles ──

export const rel = (distance, velocity) => ({
  moveType: 'linear',
  absoluteOrRelative: 'relative',
  moveParameters: { position: 0, velocity, distance, time: 0, circularOffset: 0 },
});
export const dwell = (ms) => ({
  moveType: 'dwell',
  absoluteOrRelative: 'absolute',
  moveParameters: { position: 0, velocity: 0, distance: 0, time: ms, circularOffset: 0 },
});
export const sampleProfile = (serial) => ({
  serial,
  maxForce: 50,
  maxVelocity: 30,
  maxDisplacement: 50,
  sampleWidth: 4,
  sampleThickness: 1,
});

/** Motion off, whatever happened (the machine's own stop for a running test). */
export async function motionOff(page) {
  try {
    await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      await useStore.getState().setMotionEnabled(false);
    });
  } catch {
    /* the page is gone or the link is down: the next connect resets the board */
  }
}

/** Is the app connected (store)? */
export const connection = (page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    return useStore.getState().connection;
  });

/** Wait until the store's connection reads `want`. */
export async function awaitConnection(page, want, timeoutMs = DEVICE_WAIT_MS) {
  const clock = await pageClock(page);
  for (;;) {
    const c = await connection(page);
    if (c === want) return;
    if ((await clock.elapsed()) > timeoutMs) throw new Error(`the app never read '${want}' (it reads '${c}')`);
    await waitPageTime(page, 100);
  }
}
