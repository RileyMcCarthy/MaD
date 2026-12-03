/* global window, document, performance, setTimeout, clearTimeout, setInterval, clearInterval, console, navigator, WebSocket, ReadableStream, WritableStream, DOMException, URL */
/**
 * Helpers for HIL-EXTRAS-RUNS (e2e/hil/extras-runs.mjs): seeding profiles,
 * driving the Live and Test runs screens the way a user does, watching the
 * machine from inside the page (__madLive and the store), a raw-frame channel
 * on the bridge socket, and a serial fake that keeps the bridge's port open
 * across a link drop (so a reconnect does not reset the P2).
 *
 * Test-only: lives in e2e/, never in src/.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  newSilPage,
  connectToSil,
  press,
  enableMotion,
  chooseDataFolder,
  awaitResponding,
  waitPageTime,
  APP_URL,
  DEVICE_WAIT_MS,
  OPFS_DIR,
} from '../fixtures.mjs';

export const ARTIFACTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'artifacts');

/** The firmware's own words for the end of a test (app_testManagement.c, enterEnding). */
export const COMPLETE = 'Test Complete!';
export const LIMIT_STOP = 'Test stopped: sample limit exceeded';
export const END_RE = /^(Test Complete!|Test stopped|Test aborted|Test refused|Failed to open test gcode)/;

export const esc = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const fmt = (n, d = 3) => (Number.isFinite(n) ? n.toFixed(d) : String(n));

/** Keep a text artifact under e2e/artifacts. */
export function keepArtifact(name, text) {
  try {
    mkdirSync(ARTIFACTS, { recursive: true });
    writeFileSync(join(ARTIFACTS, name.replace(/[^a-z0-9_.-]/gi, '_')), text);
  } catch {
    /* diagnostics only */
  }
}

// ── Verdicts: exactly one per behaviour, even when the scenario dies early ──

export function verdictBook(H, scenario, ids) {
  const v = H.verdicts(scenario);
  const given = new Set();
  const mark = (id) => {
    if (!ids.includes(id)) throw new Error(`${scenario} does not cover ${id}`);
    if (given.has(id)) throw new Error(`${scenario} gave ${id} a second verdict`);
    given.add(id);
  };
  return {
    has: (id) => given.has(id),
    async check(id, fn) {
      mark(id);
      return v.check(id, fn);
    },
    pass(id, note) {
      mark(id);
      v.pass(id, note);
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
    /** Fail every behaviour not yet given a verdict, then settle (throws on any FAIL). */
    finish(crash) {
      for (const id of ids) {
        if (!given.has(id)) {
          given.add(id);
          v.fail(id, `not reached: ${crash ? crash.message : 'the scenario ended before this check'}`);
        }
      }
      v.settle();
    },
  };
}

// ── Profiles ──

export const linRel = (distance, velocity) => ({
  moveType: 'linear',
  absoluteOrRelative: 'relative',
  moveParameters: { position: 0, velocity, distance, time: 0, circularOffset: 0 },
});
export const linAbs = (position, velocity) => ({
  moveType: 'linear',
  absoluteOrRelative: 'absolute',
  moveParameters: { position, velocity, distance: 0, time: 0, circularOffset: 0 },
});
export const dwell = (ms) => ({
  moveType: 'dwell',
  absoluteOrRelative: 'absolute',
  moveParameters: { position: 0, velocity: 0, distance: 0, time: ms, circularOffset: 0 },
});
/** A sine waveform move: centre is the absolute Centre, or the relative Centre offset. */
export const wave = ({ relative, centre, amplitude, frequency, cycles }) => ({
  moveType: 'math',
  absoluteOrRelative: relative ? 'relative' : 'absolute',
  moveParameters: {
    position: relative ? 0 : centre,
    distance: relative ? centre : 0,
    velocity: 0,
    time: 0,
    circularOffset: 0,
    waveform: 'sine',
    amplitude,
    frequency,
    cycles,
  },
});

export const sampleProfile = (serial, limits = {}) => ({
  serial,
  maxForce: 50,
  maxVelocity: 30,
  maxDisplacement: 50,
  sampleWidth: 4,
  sampleThickness: 1,
  ...limits,
});

/** Write saved sample and motion profiles into the OPFS data folder. motion: { name, moves } or { name, sets }. */
export async function seed(page, { samples = [], motions = [] }) {
  await page.evaluate(
    async ({ dirName, samples, motions }) => {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle(dirName, { create: true });
      const write = async (sub, name, obj) => {
        const d = await dir.getDirectoryHandle(sub, { create: true });
        const fh = await d.getFileHandle(`${name}.json`, { create: true });
        const w = await fh.createWritable();
        await w.write(JSON.stringify(obj));
        await w.close();
      };
      const now = new Date().toISOString();
      for (const s of samples) {
        await write('sampleProfiles', s.serial, { id: `s-${s.serial}`, name: s.serial, createdAt: now, profile: s });
      }
      for (const m of motions) {
        const sets = m.sets ?? [{ name: 'Set', executions: 1, moves: m.moves }];
        await write('motionProfiles', m.name, {
          id: `m-${m.name}`,
          name: m.name,
          description: '',
          createdAt: now,
          profile: { name: m.name, description: '', sets },
        });
      }
    },
    { dirName: OPFS_DIR, samples, motions },
  );
}

// ── The machine, read from the page ──

export const live = (page) => page.evaluate(() => globalThis.__madLive?.latest() ?? null);

/** Median of each live field over `ms` (the axis at rest: noise-free readings). */
export async function liveMedian(page, ms = 400) {
  return page.evaluate(async (ms) => {
    const xs = [];
    const t0 = performance.now();
    while (performance.now() - t0 < ms) {
      const s = globalThis.__madLive?.latest();
      if (s) xs.push(s);
      await new Promise((r) => setTimeout(r, 15));
    }
    const med = (k) => {
      const v = xs.map((s) => s[k]).filter(Number.isFinite).sort((a, b) => a - b);
      return v.length ? v[Math.floor(v.length / 2)] : NaN;
    };
    return {
      n: xs.length,
      machinePosition: med('machinePosition'),
      samplePosition: med('samplePosition'),
      machineSetpoint: med('machineSetpoint'),
      machineForce: med('machineForce'),
      sampleForce: med('sampleForce'),
    };
  }, ms);
}

export const storeState = (page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const s = useStore.getState();
    return { connection: s.connection, machineState: s.machineState, responding: s.responding };
  });

export const maxNotificationId = (page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    return useStore.getState().notifications.reduce((m, n) => Math.max(m, n.id), 0);
  });

export const notificationsSince = (page, baseId) =>
  page.evaluate(async (base) => {
    const { useStore } = await import('/src/store/useStore.ts');
    return useStore
      .getState()
      .notifications.filter((n) => n.id > base)
      .map((n) => ({ id: n.id, type: n.Type, msg: String(n.Message).trim(), t: n.t }));
  }, baseId);

/**
 * What the firmware notified since `sinceMs` (page epoch ms), from the app's
 * log (proto/notification): toasts are dismissed after a while, the log keeps them.
 */
export async function firmwareNotes(H, page, sinceMs) {
  return (await H.appLogEntries(page))
    .filter((e) => e.cat === 'proto' && e.tag === 'notification' && e.t >= sinceMs)
    .map((e) => ({ t: e.t, msg: String(e.msg ?? '').trim(), type: e.data?.type }));
}

/** Time (page epoch ms) the worker logged run `name` as started, or null. */
export async function startedAt(H, page, name) {
  const e = (await H.appLogEntries(page)).find((x) => x.cat === 'proto' && x.tag === 'test-started' && x.msg === name);
  return e ? e.t : null;
}

/** Wait for a notification since `baseId` matching `re`; null on timeout. */
export async function awaitNotification(page, baseId, re, timeoutMs) {
  const t0 = Date.now();
  for (;;) {
    const hit = (await notificationsSince(page, baseId)).find((n) => re.test(n.msg));
    if (hit) return { ...hit, afterMs: Date.now() - t0 };
    if (Date.now() - t0 > timeoutMs) return null;
    await waitPageTime(page, 100);
  }
}

/** The machine reports no test running (polled at 1 Hz) twice in a row. */
export async function awaitMachineIdle(page, timeoutMs = 25_000) {
  const t0 = Date.now();
  let seen = 0;
  while (seen < 2) {
    const st = (await storeState(page)).machineState;
    seen = st !== null && st.testRunning === false ? seen + 1 : 0;
    if (Date.now() - t0 > timeoutMs) throw new Error('the machine still reports a test running');
    if (seen < 2) await waitPageTime(page, 600);
  }
}

/** Wait until the axis has been still (5 um) for `stillMs`. */
export async function awaitStill(page, { stillMs = 600, timeoutMs = 20_000 } = {}) {
  return page.evaluate(
    async ({ stillMs, timeoutMs }) => {
      const t0 = performance.now();
      const w = [];
      while (performance.now() - t0 < timeoutMs) {
        const s = globalThis.__madLive?.latest();
        const now = performance.now();
        if (s) w.push([now, s.machinePosition]);
        while (w.length && now - w[0][0] > stillMs) w.shift();
        if (w.length > 10 && now - w[0][0] > stillMs * 0.9) {
          const xs = w.map((x) => x[1]);
          if (Math.max(...xs) - Math.min(...xs) < 0.005) return true;
        }
        await new Promise((r) => setTimeout(r, 15));
      }
      return false;
    },
    { stillMs, timeoutMs },
  );
}

// ── In-page recorder and guard ──

/** Record every live sample (50 Hz) and the polled testRunning, under `key`. */
export async function recStart(page, key) {
  await page.evaluate(async (key) => {
    const { useStore } = await import('/src/store/useStore.ts');
    const recs = (window.__xrRecs ??= {});
    if (recs[key]) clearInterval(recs[key].timer);
    const rec = { t0: performance.now(), rows: [] };
    rec.timer = setInterval(() => {
      const s = globalThis.__madLive?.latest();
      const st = useStore.getState().machineState;
      if (s) {
        rec.rows.push([
          Math.round(performance.now() - rec.t0),
          s.machinePosition,
          s.samplePosition,
          s.machineSetpoint,
          s.machineForce,
          s.sampleForce,
          st ? (st.testRunning ? 1 : 0) : -1,
        ]);
        if (rec.rows.length > 40000) rec.rows.shift();
      }
    }, 20);
    recs[key] = rec;
  }, key);
}

/** Stop recorder `key`; rows as { t (ms), mp, sp, set, mf, sf, run }. */
export async function recStop(page, key) {
  const rows = await page.evaluate((key) => {
    const rec = window.__xrRecs?.[key];
    if (!rec) return [];
    clearInterval(rec.timer);
    delete window.__xrRecs[key];
    return rec.rows;
  }, key);
  return rows.map(([t, mp, sp, set, mf, sf, run]) => ({ t, mp, sp, set, mf, sf, run }));
}

/**
 * A guard in the page: STOP (the store's emergencyStop, as the STOP button)
 * the moment the live `field` leaves [lo, hi]. Returns nothing; guardStop
 * says whether it fired.
 */
export async function guardStart(page, { key, field, lo, hi }) {
  await page.evaluate(
    async ({ key, field, lo, hi }) => {
      const { useStore } = await import('/src/store/useStore.ts');
      const guards = (window.__xrGuards ??= {});
      if (guards[key]) clearInterval(guards[key].timer);
      const g = { tripped: null };
      g.timer = setInterval(() => {
        const s = globalThis.__madLive?.latest();
        if (!s || g.tripped) return;
        const x = s[field];
        if (Number.isFinite(x) && (x < lo || x > hi)) {
          g.tripped = { field, value: x, at: Math.round(performance.now()) };
          void useStore.getState().emergencyStop();
        }
      }, 10);
      guards[key] = g;
    },
    { key, field, lo, hi },
  );
}

export async function guardStop(page, key) {
  return page
    .evaluate((key) => {
      const g = window.__xrGuards?.[key];
      if (!g) return null;
      clearInterval(g.timer);
      delete window.__xrGuards[key];
      return g.tripped;
    }, key)
    .catch(() => null);
}

// ── The screens, as a user drives them ──

export async function gotoLive(page) {
  await page.goto(`${APP_URL}#/live`);
  await page.getByText(/Motion: (enabled|disabled)/).waitFor({ timeout: DEVICE_WAIT_MS });
}

/** A relative jog from Live, waited on until the axis has settled on its setpoint. */
export async function jogUI(H, page, mm, speed) {
  await gotoLive(page);
  await page.getByText('Test: idle').waitFor({ timeout: DEVICE_WAIT_MS });
  await enableMotion(page);
  await page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input').fill(String(speed));
  await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').fill(Math.abs(mm).toFixed(3));
  const setWas = await H.readoutNum(page, 'Machine Setpoint');
  await press(page.getByRole('button', { name: mm > 0 ? '+ Jog up' : '− Jog down' }));
  await H.settleMotion(page, { setpointWas: Number.isFinite(setWas) ? setWas : null, tolMm: 0.01 });
}

/** Live → Zero length; wait until the live sample position reads 0 (10 um). */
export async function zeroLengthUI(page) {
  await gotoLive(page);
  await press(page.getByRole('button', { name: 'Zero length' }));
  for (let i = 0; i < 50; i += 1) {
    const s = await live(page);
    if (s && Math.abs(s.samplePosition) < 0.01) return s;
    await waitPageTime(page, 100);
  }
  throw new Error('Zero length never zeroed the sample position');
}

/** Live → Zero force; wait until the live sample force reads 0 (50 mN). */
export async function zeroForceUI(page) {
  await gotoLive(page);
  await press(page.getByRole('button', { name: 'Zero force' }));
  for (let i = 0; i < 50; i += 1) {
    const s = await live(page);
    if (s && Math.abs(s.sampleForce) < 0.05) return s;
    await waitPageTime(page, 100);
  }
  throw new Error('Zero force never zeroed the sample force');
}

/** Test runs → New test: pick the sample and motion profile by name (the runner remounts first). */
export async function selectProfiles(page, sampleName, motionName) {
  await page.goto(`${APP_URL}#/live`);
  await page.goto(`${APP_URL}#/runs`);
  const runner = page.locator('.panel', { hasText: 'New Test' });
  const pick = async (index, name) => {
    const select = runner.locator('select').nth(index);
    const option = select.locator('option').filter({ hasText: new RegExp(`^${esc(name)}( — |$)`) }).first();
    await option.waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
    await select.selectOption(await option.getAttribute('value'));
  };
  await pick(0, sampleName);
  await pick(1, motionName);
}

export const runner = (page) => page.locator('.panel', { hasText: 'New Test' });

/** The runner's message line (its last muted span), '' when none. */
export async function runnerMessage(page) {
  return page
    .evaluate(() => {
      const panel = [...document.querySelectorAll('.panel')].find((p) => /New test/i.test(p.querySelector('h2')?.textContent ?? ''));
      const spans = panel ? [...panel.querySelectorAll('span.muted')] : [];
      return spans.map((s) => s.textContent.trim()).filter(Boolean).pop() ?? '';
    })
    .catch(() => '');
}

/**
 * Press Run test and wait for the app to start it. The name is the one the
 * worker logs as started (proto/test-started).
 */
export async function startRun(page, H) {
  const startedBefore = new Set(
    (await H.appLogEntries(page)).filter((e) => e.cat === 'proto' && e.tag === 'test-started').map((e) => e.msg),
  );
  const textBefore = await runner(page).innerText();
  const baseId = await maxNotificationId(page);
  await press(page.getByTestId('run-test'));
  const t0 = Date.now();
  for (;;) {
    const started = (await H.appLogEntries(page)).find(
      (e) => e.cat === 'proto' && e.tag === 'test-started' && !startedBefore.has(e.msg),
    );
    if (started) return { name: started.msg, baseId, pressedAt: t0 };
    const text = await runner(page).innerText();
    const err = /(Test failed:[^\n]*|The sample profile couldn't[^\n]*|Choose a data folder[^\n]*)/.exec(text);
    if (err && text !== textBefore) return { error: err[1], baseId, pressedAt: t0 };
    if (Date.now() - t0 > DEVICE_WAIT_MS) {
      throw new Error(`the run never started; the runner reads "${text.replace(/\s+/g, ' ')}"`);
    }
    await waitPageTime(page, 100);
  }
}

/** The History row of run `name`. */
export const rowOf = (page, name) =>
  page
    .locator('tbody tr')
    .filter({ has: page.locator('td', { hasText: new RegExp(`^${esc(name)}$`) }) })
    .first();

/** The History badge of run `name` ('' when the row is not shown). */
export async function rowBadge(page, name) {
  const row = rowOf(page, name);
  if ((await row.count()) === 0) return '';
  return ((await row.locator('.badge').first().textContent()) ?? '').trim();
}

/** Wait (on #/runs) until run `name`'s badge reads `status`; returns the badge seen last. */
export async function awaitBadge(page, name, status, timeoutMs) {
  const t0 = Date.now();
  let b = '';
  for (;;) {
    b = await rowBadge(page, name);
    if (b === status) return b;
    if (Date.now() - t0 > timeoutMs) return b;
    await waitPageTime(page, 200);
  }
}

/** The run's record as the data folder holds it. */
export async function storedRun(page, name) {
  return page
    .evaluate(
      async ({ dirName, name }) => {
        try {
          const root = await navigator.storage.getDirectory();
          const runs = await (await root.getDirectoryHandle(dirName)).getDirectoryHandle('testRuns');
          const text = await (await (await runs.getFileHandle(`${name}.json`)).getFile()).text();
          const r = JSON.parse(text);
          return { status: r.status, completedAt: r.completedAt ?? null };
        } catch (e) {
          return { status: `(unreadable: ${e?.name ?? e})` };
        }
      },
      { dirName: OPFS_DIR, name },
    )
    .catch(() => null);
}

/** Parse the app's CSV (time_us,force_mN,position_nm,setpoint_nm) into { t s, f N, p mm, s mm }. */
export function parseCsv(text) {
  const lines = (text ?? '').trim().split('\n');
  const hdr = lines[0]?.split(',') ?? [];
  const ti = hdr.indexOf('time_us');
  const fi = hdr.indexOf('force_mN');
  const pi = hdr.indexOf('position_nm');
  const si = hdr.indexOf('setpoint_nm');
  const rows = [];
  for (const l of lines.slice(1)) {
    const c = l.split(',');
    const r = { t: Number(c[ti]) / 1e6, f: Number(c[fi]) / 1e3, p: Number(c[pi]) / 1e6, s: Number(c[si]) / 1e6 };
    if (Number.isFinite(r.t) && Number.isFinite(r.p)) rows.push(r);
  }
  return { header: lines[0] ?? '', rows };
}

export const median = (xs) => {
  const v = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : NaN;
};

/** Summary of parsed CSV rows. */
export function csvSummary(rows) {
  if (!rows.length) return { n: 0 };
  const dts = [];
  for (let i = 1; i < rows.length; i += 1) dts.push(rows[i].t - rows[i - 1].t);
  return {
    n: rows.length,
    span: rows[rows.length - 1].t - rows[0].t,
    first: rows[0],
    last: rows[rows.length - 1],
    medDt: median(dts),
    maxDt: dts.length ? Math.max(...dts) : NaN,
    fMed: median(rows.map((r) => r.f)),
  };
}

/**
 * Download run `name` from History (Download data) and read the CSV the app
 * saved. { ok, text, csv } or { ok: false, error }.
 */
export async function downloadRow(page, name, artifact) {
  await page.goto(`${APP_URL}#/live`);
  await page.goto(`${APP_URL}#/runs`);
  const row = rowOf(page, name);
  await row.waitFor({ timeout: DEVICE_WAIT_MS });
  // Clear the toasts first, as a user would by clicking them: a backlog (one per
  // profile save, say) is shown five at a time and can sit over the row's buttons.
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const st = useStore.getState();
    for (const n of [...st.notifications]) st.dismissNotification(n.id);
  });
  const baseId = await maxNotificationId(page);
  await press(row.getByRole('button', { name: /Download data/i }));
  const t0 = Date.now();
  for (;;) {
    if (await row.locator('.badge.downloaded').count()) break;
    const failed = (await notificationsSince(page, baseId)).find((n) => /^Download of .* failed/.test(n.msg));
    if (failed) return { ok: false, error: failed.msg, ms: Date.now() - t0 };
    if (Date.now() - t0 > 60_000) return { ok: false, error: `run ${name} was never downloaded (60 s)` };
    await waitPageTime(page, 200);
  }
  const text = await page.evaluate(
    async ({ dirName, file }) => {
      const root = await navigator.storage.getDirectory();
      const runs = await (await root.getDirectoryHandle(dirName)).getDirectoryHandle('testRuns');
      return (await (await runs.getFileHandle(file)).getFile()).text();
    },
    { dirName: OPFS_DIR, file: `${name}.csv` },
  );
  if (artifact) keepArtifact(artifact, text);
  return { ok: true, text, csv: parseCsv(text), ms: Date.now() - t0 };
}

/** Download a recording straight through the device client (no History row). */
export async function downloadDirect(page, name, artifact) {
  const r = await page.evaluate(async (name) => {
    const { deviceClient } = await import('/src/device/session.ts');
    const res = await deviceClient.downloadTestFile(name);
    return { success: res.success, csv: res.csv ?? null, error: res.error ?? null, bytes: res.sampleBytes ?? 0 };
  }, name);
  if (r.success && artifact) keepArtifact(artifact, r.csv);
  return r.success ? { ok: true, text: r.csv, csv: parseCsv(r.csv) } : { ok: false, error: r.error };
}

/** The user's Disconnect (Connect screen), waited on until the status dot says so. */
export async function disconnectUI(page) {
  await page.goto(`${APP_URL}#/connect`);
  await press(page.getByRole('button', { name: 'Disconnect' }));
  await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
}

/** Disconnect, then Connect again (opening the port resets the P2). */
export async function reconnectWithReset(page) {
  await disconnectUI(page);
  await waitPageTime(page, 500);
  await connectToSil(page);
  await awaitResponding(page);
}

/** Motion off, whatever happened: the machine's own stop for a running test. */
export async function disableMotion(page) {
  try {
    await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      await useStore.getState().setMotionEnabled(false);
    });
  } catch {
    /* the page is gone; the runner's recoverMachine disables it on a failure */
  }
}

/**
 * Run `body(page, session)` on a fresh connected page (data folder chosen);
 * motion off and verdicts settled on every path. `init` runs on the page
 * before it connects (init scripts).
 */
export async function onMachine(v, body, { init } = {}) {
  let session = null;
  let crash = null;
  try {
    session = await newSilPage();
    if (init) await init(session.page);
    const { page } = session;
    await connectToSil(page);
    await chooseDataFolder(page);
    await awaitResponding(page);
    await body(page, session);
    if (session.errors.length) console.log(`    page errors: ${session.errors.join(' | ')}`);
  } catch (err) {
    crash = err;
    console.log(`    scenario stopped: ${err.message}`);
  } finally {
    if (session) {
      await disableMotion(session.page);
      await session.browser.close().catch(() => {});
    }
  }
  v.finish(crash);
  if (crash) throw crash;
}

// ── Raw frames on the bridge socket ──

/**
 * Install window.__xrRaw(frames, timeoutMs): encode each frame with the
 * protocol's own WASM client and generated codec, send them in ONE socket
 * message (so they reach the firmware back to back), and wait for each one's
 * ACK/NACK, read by feeding the socket's incoming bytes to the same clients.
 * A frame is { cmd: 'MSG_WRITE_…', enc: 'TestRun'|'Move'|'WaveformMove', value }.
 * A program record (a test_move batch or a test_waveform) also carries
 * `position`, its program position (protocol 5): the payload is that
 * position as a little-endian uint32, then the encoded record.
 */
export async function installRaw(page) {
  await page.evaluate(async () => {
    if (window.__xrRaw) return;
    const wasm = await import('/src/wasm/protoemb_runtime.js');
    const { default: wasmUrl } = await import('/src/wasm/protoemb_runtime_bg.wasm?url');
    await wasm.default({ module_or_path: wasmUrl });
    const codec = await import('/src/protocol/generated/protoemb.ts');
    const pause = (ms) => new Promise((r) => setTimeout(r, ms));
    window.__xrRaw = async (frames, timeoutMs = 3000) => {
      const ws = window.__silCurrentWs;
      if (!ws || ws.readyState !== WebSocket.OPEN) throw new Error('the bridge socket is not open');
      const clients = frames.map((f) => {
        const c = new wasm.WasmClient(timeoutMs);
        const record = codec[`encode${f.enc}`](f.value);
        let payload = record;
        if (f.position !== undefined) {
          payload = new Uint8Array(4 + record.length);
          new DataView(payload.buffer).setUint32(0, f.position, true);
          payload.set(record, 4);
        }
        c.write(codec[f.cmd], payload);
        c.poll();
        return c;
      });
      const parts = clients.map((c) => c.take_outgoing());
      const total = parts.reduce((n, p) => n + p.length, 0);
      const bytes = new Uint8Array(total);
      let o = 0;
      for (const p of parts) {
        bytes.set(p, o);
        o += p.length;
      }
      const results = frames.map(() => null);
      const t0 = performance.now();
      const onMsg = (e) => {
        if (typeof e.data === 'string') return;
        const b = new Uint8Array(e.data);
        clients.forEach((c, i) => {
          if (results[i]) return;
          c.feed_bytes(b);
          for (const ev of c.poll()) {
            if ((ev.event === 'ack' || ev.event === 'nack') && ev.command === codec[frames[i].cmd]) {
              results[i] = { reply: ev.event, ms: Math.round(performance.now() - t0) };
            }
          }
        });
      };
      ws.addEventListener('message', onMsg);
      ws.send(bytes);
      while (results.some((r) => r === null) && performance.now() - t0 < timeoutMs) await pause(5);
      ws.removeEventListener('message', onMsg);
      for (const c of clients) {
        try {
          c.free();
        } catch {
          /* freed */
        }
      }
      return {
        sentBytes: total,
        results: results.map((r) => r ?? { reply: 'none', ms: Math.round(performance.now() - t0) }),
      };
    };
  });
}

export const sendRaw = (page, frames, timeoutMs = 3000) =>
  page.evaluate(({ frames, timeoutMs }) => window.__xrRaw(frames, timeoutMs), { frames, timeoutMs });

// ── A serial fake that keeps the bridge's port open across a drop ──

/**
 * Init script (after fixtures' installFakeSerial, which it replaces): a
 * `navigator.serial` whose port keeps ONE socket to the bridge for the page's
 * life. Each `open()` hands out fresh streams on that socket, `close()` ends
 * the streams but keeps the socket, and `window.__silDropLink()` errors the
 * streams as an unplug does (NetworkError) and fires `disconnect`. The bridge
 * therefore never closes and reopens the real port, so DTR never moves and
 * the P2 is NOT reset by a reconnect: the machine keeps running what it ran.
 * `window.__keepSerial` counts sockets and opens.
 */
export function installKeepOpenSerial({ url, usb }) {
  const listeners = { connect: new Set(), disconnect: new Set() };
  const dispatch = (type, port) => {
    for (const fn of listeners[type]) {
      try {
        fn({ type, target: port, port });
      } catch {
        /* listener error */
      }
    }
  };
  const st = { ws: null, control: false, acks: [], session: null, sockets: 0, opens: 0, drops: 0, droppedBytes: 0 };
  window.__keepSerial = st;
  const lose = (s, how) => {
    if (!s || !s.live) return;
    s.live = false;
    try {
      if (how === 'error') s.controller.error(new DOMException('The device has been lost.', 'NetworkError'));
      else s.controller.close();
    } catch {
      /* already closed */
    }
  };
  const openSocket = (baud) =>
    new Promise((resolve, reject) => {
      const u = new URL(url);
      if (baud) u.searchParams.set('baud', String(baud));
      const ws = new WebSocket(u.href);
      ws.binaryType = 'arraybuffer';
      let timer = null;
      ws.onopen = () => {
        timer = setTimeout(() => resolve(ws), 300);
      };
      ws.onerror = () => reject(new Error('bridge connection failed'));
      ws.onmessage = (e) => {
        if (typeof e.data === 'string') {
          const msg = JSON.parse(e.data);
          if (msg.hello) {
            st.control = true;
            clearTimeout(timer);
            resolve(ws);
          } else if (msg.ack) st.acks.shift()?.();
          return;
        }
        const s = st.session;
        if (s && s.live) {
          try {
            s.controller.enqueue(new Uint8Array(e.data));
          } catch {
            /* closed */
          }
        } else st.droppedBytes += e.data.byteLength;
      };
      ws.onclose = () => {
        for (const r of st.acks.splice(0)) r();
        if (st.ws === ws) st.ws = null;
        lose(st.session, 'close');
      };
      st.ws = ws;
      window.__silCurrentWs = ws;
      st.sockets += 1;
    });
  const port = {
    async open(options = {}) {
      if (!st.ws || st.ws.readyState !== WebSocket.OPEN) await openSocket(options.baudRate);
      st.opens += 1;
      const ws = st.ws;
      lose(st.session, 'close');
      const session = { live: true, controller: null };
      session.readable = new ReadableStream({
        start(c) {
          session.controller = c;
        },
        cancel() {
          session.live = false;
        },
      });
      session.writable = new WritableStream({
        async write(chunk) {
          if (!session.live || ws.readyState !== WebSocket.OPEN) return;
          const drained = st.control ? new Promise((r) => st.acks.push(r)) : null;
          ws.send(chunk);
          await drained;
        },
        close() {},
        abort() {},
      });
      st.session = session;
    },
    get readable() {
      return st.session?.live ? st.session.readable : null;
    },
    get writable() {
      return st.session?.live ? st.session.writable : null;
    },
    getInfo() {
      return usb ? { usbVendorId: usb[0], usbProductId: usb[1] } : {};
    },
    async setSignals() {},
    async getSignals() {
      return { dataCarrierDetect: false, clearToSend: false, ringIndicator: false, dataSetReady: false };
    },
    async close() {
      lose(st.session, 'close');
    },
    addEventListener() {},
    removeEventListener() {},
  };
  window.__silDropLink = () => {
    st.drops += 1;
    lose(st.session, 'error');
    dispatch('disconnect', port);
  };
  Object.defineProperty(navigator, 'serial', {
    configurable: true,
    value: {
      requestPort: async () => port,
      getPorts: async () => [port],
      addEventListener(type, fn) {
        (listeners[type] ||= new Set()).add(fn);
      },
      removeEventListener(type, fn) {
        listeners[type]?.delete(fn);
      },
    },
  });
}

/** Make a sample profile the way a user does (Sample profiles editor, Save). */
export async function typeSampleProfile(page, name, fields) {
  await page.goto(`${APP_URL}#/live`);
  await page.goto(`${APP_URL}#/profiles`);
  const editor = page.locator('.panel').filter({ has: page.getByRole('heading', { name: 'Editor' }) });
  await editor.waitFor({ timeout: DEVICE_WAIT_MS });
  const type = async (label, text) => {
    const input = editor.locator('label.field', { hasText: label }).locator('input');
    await input.click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type(text);
  };
  for (const [label, value] of fields) await type(label, String(value));
  await type('Sample name', name);
  await press(page.getByRole('button', { name: 'Save sample profile' }));
  const said = editor.locator('span.muted');
  await said.waitFor({ timeout: DEVICE_WAIT_MS });
  const message = ((await said.textContent()) ?? '').trim();
  const row = page
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: 'Saved sample profiles' }) })
    .locator('tbody tr')
    .filter({ has: page.locator('td', { hasText: new RegExp(`^${esc(name)}$`) }) });
  await row.first().waitFor({ timeout: 5000 }).catch(() => {});
  const listed = (await row.count()) > 0;
  const fieldText = await editor.innerText();
  return { message, listed, editorText: fieldText.replace(/\s+/g, ' ').slice(0, 300) };
}

/** The sample profile the firmware holds now (decoded). */
export const readOnMachine = (page) =>
  page.evaluate(async () => {
    const { deviceClient } = await import('/src/device/session.ts');
    return deviceClient.readSampleProfile();
  });

/** Open the runner's G-code preview, read its text, close it. */
export async function previewText(page) {
  await press(runner(page).getByRole('button', { name: 'Preview G-code' }));
  const pre = page.locator('.modal pre.code-block');
  await pre.waitFor({ timeout: DEVICE_WAIT_MS });
  const text = (await pre.textContent()) ?? '';
  await page.keyboard.press('Escape');
  await page.locator('.modal-overlay').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  return text;
}
