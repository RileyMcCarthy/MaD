/* global window, document, performance, setTimeout, setInterval, clearInterval, navigator, URL, console */
/**
 * Helpers for HIL-SD (e2e/hil/sd.mjs), on main: a fault-injecting tap on the
 * control port's bridge socket (protocol 4: a NACK carries a reason byte),
 * seeding profiles in main's format, driving Control's runner and the Test
 * runs history the way a user does, and watching the machine from inside the
 * page (__madLive, the store, the app's log).
 *
 * Test-only: lives in e2e/, never in src/.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  newSilPage,
  connectToSil,
  chooseDataFolder,
  awaitResponding,
  assertOnControlPort,
  press,
  enableMotion,
  markAppLog,
  readAppLog,
  waitPageTime,
  APP_URL,
  DEVICE_WAIT_MS,
  OPFS_DIR,
} from '../fixtures.mjs';
import { storeRun, awaitNewRun } from './new-motion-lib.mjs';

export const ARTIFACTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'artifacts');

/** The firmware's own words (app_testManagement.c enterEnding / runState). */
export const COMPLETE = 'Test Complete!';
export const OPEN_FAILED_RE = /^Failed to open test gcode/;
export const END_RE = /^(Test Complete!|Test stopped|Test aborted|Test refused|Failed to open test gcode)/;

export const esc = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const fmt = (n, d = 3) => (Number.isFinite(n) ? n.toFixed(d) : String(n));

/** Keep a text artifact under e2e/artifacts. */
export function keepArtifact(name, text) {
  try {
    mkdirSync(ARTIFACTS, { recursive: true });
    const file = join(ARTIFACTS, name.replace(/[^a-z0-9_.-]/gi, '_'));
    writeFileSync(file, text);
    return file;
  } catch {
    return '(not kept)';
  }
}

// ── Verdicts: exactly one per behaviour, even when the scenario dies early ──

export function verdictBook(H, scenario, ids) {
  const v = H.verdicts(scenario);
  const given = new Set();
  const mark = (id) => {
    if (!ids.includes(id)) throw new Error(`HARNESS: ${scenario} does not cover ${id}`);
    if (given.has(id)) throw new Error(`HARNESS: ${scenario} gave ${id} a second verdict`);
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

/** A linear move to Sample position `position` (mm) at `velocity` (main's format: absolute, Sample coordinates). */
export const lin = (position, velocity) => ({
  moveType: 'linear',
  moveParameters: { position: Math.round(position * 1000) / 1000, velocity, time: 0 },
});
export const dwell = (ms) => ({ moveType: 'dwell', moveParameters: { position: 0, velocity: 0, time: ms } });
export const sampleProfile = (serial) => ({
  serial,
  maxForce: 50,
  maxVelocity: 30,
  maxDisplacement: 50,
  sampleWidth: 4,
  sampleThickness: 1,
});

/** Write saved sample and motion profiles into the OPFS data folder. motion: { name, moves } or { name, sets }. */
export async function seed(page, { samples = [], motions = [] }) {
  await page.evaluate(
    async ({ dirName, samples: ss, motions: ms }) => {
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
      for (const s of ss) {
        await write('sampleProfiles', s.serial, { id: `s-${s.serial}`, name: s.serial, createdAt: now, profile: s });
      }
      for (const m of ms) {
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

/** Median of each live field over `ms` (the axis at rest: noise-free readings). */
export async function liveMedian(page, ms = 400) {
  return page.evaluate(async (span) => {
    const xs = [];
    const t0 = performance.now();
    while (performance.now() - t0 < span) {
      const s = globalThis.__madLive?.latest();
      if (s) xs.push(s);
      await new Promise((r) => setTimeout(r, 15));
    }
    const med = (k) => {
      const v = xs.map((s) => s[k]).filter(Number.isFinite).sort((a, b) => a - b);
      return v.length ? v[Math.floor(v.length / 2)] : NaN;
    };
    return { n: xs.length, machinePosition: med('machinePosition'), samplePosition: med('samplePosition') };
  }, ms);
}

/** The store's machine state and link (what the Live badges render). */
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

const TYPE_NAMES = ['MESSAGE', 'INFO', 'WARNING', 'ERROR', 'SUCCESS'];

/** The app's notifications (the store behind the toasts) after id `baseId`. */
export const notificationsSince = (page, baseId) =>
  page.evaluate(
    async ({ base, names }) => {
      const { useStore } = await import('/src/store/useStore.ts');
      return useStore
        .getState()
        .notifications.filter((n) => n.id > base)
        .map((n) => ({ id: n.id, type: names[n.Type] ?? String(n.Type), msg: String(n.Message).trim(), t: n.t }));
    },
    { base: baseId, names: TYPE_NAMES },
  );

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

/** Wait until the axis has been still (5 um) for `stillMs`. */
export async function awaitStill(page, { stillMs = 600, timeoutMs = 20_000 } = {}) {
  return page.evaluate(
    async ({ still, limit }) => {
      const t0 = performance.now();
      const w = [];
      while (performance.now() - t0 < limit) {
        const s = globalThis.__madLive?.latest();
        const now = performance.now();
        if (s) w.push([now, s.machinePosition]);
        while (w.length && now - w[0][0] > still) w.shift();
        if (w.length > 10 && now - w[0][0] > still * 0.9) {
          const xs = w.map((x) => x[1]);
          if (Math.max(...xs) - Math.min(...xs) < 0.005) return true;
        }
        await new Promise((r) => setTimeout(r, 15));
      }
      return false;
    },
    { still: stillMs, limit: timeoutMs },
  );
}

/** Record every live sample (50 Hz) and the polled testRunning, under `key`. */
export async function recStart(page, key) {
  await page.evaluate(async (k) => {
    const { useStore } = await import('/src/store/useStore.ts');
    const recs = (window.__sdRecs ??= {});
    if (recs[k]) clearInterval(recs[k].timer);
    const rec = { t0: performance.now(), rows: [] };
    rec.timer = setInterval(() => {
      const s = globalThis.__madLive?.latest();
      const st = useStore.getState().machineState;
      if (s) {
        rec.rows.push([Math.round(performance.now() - rec.t0), s.machinePosition, st ? (st.testRunning ? 1 : 0) : -1]);
        if (rec.rows.length > 40000) rec.rows.shift();
      }
    }, 20);
    recs[k] = rec;
  }, key);
}

/** Stop recorder `key`; rows as { t (ms), mp (mm), run (polled testRunning) }. */
export async function recStop(page, key) {
  const rows = await page
    .evaluate((k) => {
      const rec = window.__sdRecs?.[k];
      if (!rec) return [];
      clearInterval(rec.timer);
      delete window.__sdRecs[k];
      return rec.rows;
    }, key)
    .catch(() => []);
  return rows.map(([t, mp, run]) => ({ t, mp, run }));
}

/** Min/max of a recorded field. */
export function span(rows, field = 'mp') {
  const xs = rows.map((r) => r[field]).filter(Number.isFinite);
  if (!xs.length) return { min: NaN, max: NaN, n: 0 };
  return { min: Math.min(...xs), max: Math.max(...xs), n: xs.length };
}

/**
 * A guard in the page: STOP (the store's emergencyStop, as the STOP button)
 * the moment the live machine position leaves [lo, hi]. guardStop says
 * whether it fired.
 */
export async function guardStart(page, { key, lo, hi }) {
  await page.evaluate(
    async ({ k, low, high }) => {
      const { useStore } = await import('/src/store/useStore.ts');
      const guards = (window.__sdGuards ??= {});
      if (guards[k]) clearInterval(guards[k].timer);
      const g = { tripped: null };
      g.timer = setInterval(() => {
        const s = globalThis.__madLive?.latest();
        if (!s || g.tripped) return;
        const x = s.machinePosition;
        if (Number.isFinite(x) && (x < low || x > high)) {
          g.tripped = { value: x, at: Math.round(performance.now()) };
          void useStore.getState().emergencyStop();
        }
      }, 10);
      guards[k] = g;
    },
    { k: key, low: lo, high: hi },
  );
}

export async function guardStop(page, key) {
  return page
    .evaluate((k) => {
      const g = window.__sdGuards?.[k];
      if (!g) return null;
      clearInterval(g.timer);
      delete window.__sdGuards[k];
      return g.tripped;
    }, key)
    .catch(() => null);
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
 * Run `body(page)` on a fresh page connected on the control port, with a
 * fresh data folder. A connect is not a reboot on this bench: `reboot(page)`
 * (H.reboot) runs first when given, so the SD channels start as a boot leaves
 * them. Motion off and verdicts settled on every path. `init(page)` runs
 * before the page connects (init scripts).
 */
export async function onMachine(v, body, { init, reboot } = {}) {
  let session = null;
  let crash = null;
  try {
    session = await newSilPage();
    if (init) await init(session.page);
    const { page } = session;
    await connectToSil(page);
    await assertOnControlPort(page);
    if (reboot) await reboot(page);
    await chooseDataFolder(page);
    await awaitResponding(page);
    await body(page);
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

// ── The app's log ──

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

export const tagged = (entries, cat, tag) => entries.filter((e) => e.cat === cat && e.tag === tag);
/** Logged outgoing frames of one write command (worker `tx`, msg `NAME(id)`). */
export const txOf = (entries, name) => tagged(entries, 'proto', 'tx').filter((e) => String(e.msg ?? '').startsWith(`${name}(`));
export const firmwareSaid = (entries) => tagged(entries, 'proto', 'notification').map((e) => String(e.msg ?? '').trim());

// ── The screens, as a user drives them ──

export async function gotoLive(page) {
  await page.goto(`${APP_URL}#/control`);
  await page.getByText(/^Motion: (enabled|disabled)$/).waitFor({ timeout: DEVICE_WAIT_MS });
}

/** Control: no test running, motion on, the axis at rest. Returns the resting position (mm). */
export async function readyOnLive(H, page) {
  await gotoLive(page);
  await page.getByText('Test: idle').waitFor({ timeout: DEVICE_WAIT_MS });
  await enableMotion(page);
  await H.awaitRest(page);
  return (await liveMedian(page, 300)).machinePosition;
}

/** Control's badges as the user reads them (navigates to #/control). */
export async function liveBadges(page) {
  await gotoLive(page);
  await waitPageTime(page, 300);
  return page.evaluate(() => {
    const text = document.body.innerText;
    const pick = (re) => (re.exec(text)?.[0] ?? '(none)').trim();
    return { test: pick(/Test: [a-z]+/), motion: pick(/Motion: [a-z]+/), fault: pick(/Fault: [A-Z_]+/) };
  });
}

/** Control's runner: pick the sample and motion profile by name (the runner remounts first). */
export async function selectProfiles(page, sampleName, motionName) {
  if (new URL(page.url()).hash === '#/control') await page.goto(`${APP_URL}#/about`);
  await page.goto(`${APP_URL}#/control`);
  const panel = runner(page);
  const pick = async (index, name) => {
    const select = panel.locator('select').nth(index);
    const option = select.locator('option').filter({ hasText: new RegExp(`^${esc(name)}( — |$)`) }).first();
    await option.waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
    await select.selectOption(await option.getAttribute('value'));
  };
  await pick(0, sampleName);
  await pick(1, motionName);
}

/** The runner panel (Control, #344). */
export const runner = (page) => page.locator('.panel', { hasText: 'New test' });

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
 * Press Run test on Control (answering 'Run past the limits?' with Run anyway:
 * the bench's Tensile Force Max is 5 N) and wait until the runner answers:
 * 'Test <name> started.' or a failure. Returns { name, message, baseId,
 * started }; baseId is the newest notification id before the press.
 */
export async function pressRun(page, { timeoutMs = 45_000 } = {}) {
  const baseId = await maxNotificationId(page);
  // The run's name and outcome come from the app's store, never from the runner's text: Run test
  // first reserves a name the card does not hold, and until it follows the new run the runner
  // still shows the previous run's ending ('Test failed: ...' included).
  const { name: before } = await storeRun(page);
  await press(page.getByTestId('run-test'));
  const anyway = page.getByTestId('run-anyway');
  if (await anyway.waitFor({ timeout: 1500 }).then(() => true, () => false)) await press(anyway);
  try {
    const run = await awaitNewRun(page, before, timeoutMs);
    const started = run.name !== null && run.phase !== 'failed';
    return { name: run.name, message: run.message || '(no message)', baseId, started };
  } catch (err) {
    return { name: null, message: `(no new run: ${err instanceof Error ? err.message : String(err)})`, baseId, started: false, timedOut: true };
  }
}

/** History (Test runs), freshly mounted so it lists the newest records. */
export async function gotoHistory(page) {
  if (new URL(page.url()).hash === '#/runs') await page.goto(`${APP_URL}#/about`);
  await page.goto(`${APP_URL}#/runs`);
  await page.getByRole('heading', { name: 'History' }).waitFor({ timeout: DEVICE_WAIT_MS });
}

/** The newest run record's name in the data folder (runs are numbered), or null. */
export async function newestRunName(page) {
  return page
    .evaluate(async (dirName) => {
      try {
        const root = await navigator.storage.getDirectory();
        const runs = await (await root.getDirectoryHandle(dirName)).getDirectoryHandle('testRuns');
        const names = [];
        for await (const [n] of runs.entries()) {
          const m = /^(\d+)\.json$/.exec(n);
          if (m) names.push(m[1]);
        }
        return names.sort().pop() ?? null;
      } catch {
        return null;
      }
    }, OPFS_DIR)
    .catch(() => null);
}

/** The History row of run `name`. */
export const rowOf = (page, name) =>
  page
    .locator('tbody tr')
    .filter({ has: page.locator('td', { hasText: new RegExp(`^${esc(name)}$`) }) })
    .first();

/** The History badge of run `name` ('' when the row is not shown); opens History. */
export async function rowBadge(page, name) {
  if (new URL(page.url()).hash !== '#/runs') await gotoHistory(page);
  await waitPageTime(page, 300);
  const row = rowOf(page, name);
  if ((await row.count()) === 0) return '';
  return ((await row.locator('.badge').first().textContent()) ?? '').trim();
}

/** Wait (on #/runs, which it opens) until run `name`'s badge reads `status`; returns the badge seen last. */
export async function awaitBadge(page, name, status, timeoutMs) {
  if (new URL(page.url()).hash !== '#/runs') await gotoHistory(page);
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
      async ({ dirName, run }) => {
        try {
          const root = await navigator.storage.getDirectory();
          const runs = await (await root.getDirectoryHandle(dirName)).getDirectoryHandle('testRuns');
          const text = await (await (await runs.getFileHandle(`${run}.json`)).getFile()).text();
          return { status: JSON.parse(text).status };
        } catch (e) {
          return { status: `(unreadable: ${e?.name ?? e})` };
        }
      },
      { dirName: OPFS_DIR, run: name },
    )
    .catch(() => ({ status: '(page gone)' }));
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

// ── A fault-injecting tap on the bridge socket ──

/**
 * Init script (page.addInitScript(installSdTap, BRIDGE_URL)), before the page
 * connects. tools/hw-ws-bridge.mjs has no fault-injection channel of its own
 * (binary frames are serial bytes, text frames its DTR/ack control channel),
 * so this wraps the page's WebSocket the way the fake serial
 * (e2e/fixtures.mjs installFakeSerial) dials it:
 *
 *   - tx: every TEST_MOVE frame the app writes [55 01 04 len16 payload crc]
 *     is logged (payload length, a checksum of the bytes, page time). A
 *     6-byte payload is the gcode file OPEN; 4 + a multiple of 8 bytes is a
 *     batch of moves (protocol 5: the program position as a little-endian
 *     uint32, then MOVE_WIRE_SIZE 8 each, Firmware app_messageSlave.c
 *     ProtoEmb_onWrite_test_move).
 *   - rx: the machine's bytes are parsed into frames (Protocol/ProtoEmb
 *     framing, protocol 4: ACK [55 01 id], NACK [55 00 id reason],
 *     DATA/NOTIFICATION [55 02|03 id len16 payload crc]). When armed, the ACK of a TEST_MOVE
 *     BATCH (the next [55 01 04] after a batch went out; the app's protocol
 *     client keeps one request in flight, so it can be nothing else) is
 *     removed from the stream before the fake serial sees it: the machine got
 *     and stored the batch, the app never hears so. Everything else passes
 *     through unchanged, and at most the first two bytes of a frame that
 *     could be an ACK are held back until the frame's third byte arrives.
 *
 * window.__sdTap.arm(fromBatch) drops the ACK of every batch from the
 * fromBatch-th one sent after arming; disarm() stops it.
 */
export function installSdTap(bridgeUrl) {
  const Native = window.WebSocket;
  let host = '';
  try {
    host = new URL(bridgeUrl).host;
  } catch {
    host = '';
  }
  const now = () => performance.now();
  const tap = {
    sockets: 0,
    batches: 0,
    armed: false,
    armBase: 0,
    fromBatch: 0,
    pendingDrop: false,
    dropped: 0,
    tx4: [],
    rx4: [],
    current: null,
    rawCmd: null,
    rawReplies: [],
  };
  window.__sdTap = tap;
  tap.arm = (fromBatch) => {
    tap.armed = true;
    tap.armBase = tap.batches;
    tap.fromBatch = fromBatch;
    tap.dropped = 0;
  };
  tap.disarm = () => {
    tap.armed = false;
    tap.pendingDrop = false;
  };
  const sum = (b) => {
    let h = 2166136261;
    for (let i = 0; i < b.length; i += 1) {
      h ^= b[i];
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h.toString(16);
  };
  const bytesOf = (d) => {
    if (d instanceof ArrayBuffer) return new Uint8Array(d);
    if (ArrayBuffer.isView(d)) return new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
    return null;
  };

  class SdTapSocket extends Native {
    constructor(url, protocols) {
      super(url, protocols);
      let mine = false;
      try {
        mine = new URL(String(url)).host === host;
      } catch {
        mine = false;
      }
      if (!mine) return;
      tap.sockets += 1;
      // A fresh connection: a fresh parser on both sides.
      tap.pendingDrop = false;
      let handler = null;
      Object.defineProperty(this, 'onmessage', {
        configurable: true,
        get: () => handler,
        set: (fn) => {
          handler = fn;
        },
      });
      // rx parser state
      let st = 0;
      let len = 0;
      let n = 0;
      let hold = [];
      let nack = null;
      const filter = (bytes) => {
        const out = [];
        for (const b of bytes) {
          switch (st) {
            case 0:
              if (b === 0x55) {
                hold = [b];
                st = 1;
              } else out.push(b);
              break;
            case 1:
              if (b === 1 || b === 0) {
                hold.push(b);
                st = b === 1 ? 2 : 7;
              } else if (b === 2 || b === 3) {
                out.push(...hold, b);
                hold = [];
                st = 8;
              } else if (b === 0x55) {
                out.push(...hold);
                hold = [b];
                st = 1;
              } else {
                out.push(...hold, b);
                hold = [];
                st = 0;
              }
              break;
            case 2: // ACK command id
            case 7: {
              // NACK command id
              const k = st === 2 ? 'ack' : 'nack';
              let drop = false;
              let raw = false;
              if (tap.rawCmd !== null && b === tap.rawCmd) {
                // The reply to the harness's own raw write: the app never sent it.
                tap.rawReplies.push({ t: now(), k, cmd: b });
                tap.rawCmd = null;
                drop = true;
                raw = true;
              } else if (b === 4) {
                drop = k === 'ack' && tap.pendingDrop;
                tap.pendingDrop = false;
                tap.rx4.push({ t: now(), k, dropped: drop });
                if (drop) tap.dropped += 1;
              }
              if (k === 'ack') {
                if (!drop) out.push(...hold, b);
                hold = [];
                st = 0;
              } else {
                // Protocol 4: the NACK's reason byte follows; it goes (or is kept back) with the frame.
                nack = { frame: [...hold, b], drop, raw, cmd: b };
                hold = [];
                st = 9;
              }
              break;
            }
            case 9: {
              // A NACK's reason byte.
              if (!nack.drop) out.push(...nack.frame, b);
              if (nack.raw) tap.rawReplies[tap.rawReplies.length - 1].reason = b;
              else if (nack.cmd === 4) tap.rx4[tap.rx4.length - 1].reason = b;
              nack = null;
              st = 0;
              break;
            }
            case 8: // DATA / NOTIFICATION command id
              out.push(b);
              st = 3;
              break;
            case 3:
              out.push(b);
              len = b;
              st = 4;
              break;
            case 4:
              out.push(b);
              len |= b << 8;
              n = 0;
              if (len > 4096) st = 0;
              else st = len > 0 ? 5 : 6;
              break;
            case 5:
              out.push(b);
              n += 1;
              if (n >= len) st = 6;
              break;
            default: // CRC
              out.push(b);
              st = 0;
          }
        }
        return out;
      };
      // The bridge acks every write (binary, or a text signals request) in
      // order; the ack of a raw write is the harness's, not the fake serial's.
      const origins = [];
      Native.prototype.addEventListener.call(this, 'message', (e) => {
        if (typeof e.data === 'string') {
          let ack = false;
          try {
            ack = Boolean(JSON.parse(e.data).ack);
          } catch {
            ack = false;
          }
          if (ack && origins.shift() === 'raw') return;
          if (handler) handler.call(this, e);
          return;
        }
        const b = bytesOf(e.data);
        if (!b) {
          if (handler) handler.call(this, e);
          return;
        }
        const out = filter(b);
        if (out.length === 0 || !handler) return;
        handler.call(this, { data: new Uint8Array(out).buffer, type: 'message', target: this });
      });
      // tx: the app's writes hold whole frames (one request in flight); walk
      // each write's frames: READ [55 00 id], WRITE [55 01 id len16 payload crc].
      const send = Native.prototype.send;
      this.send = (data) => {
        const b = typeof data === 'string' ? null : bytesOf(data);
        let i = 0;
        while (b && i + 3 <= b.length && b[i] === 0x55) {
          if (b[i + 1] === 0) {
            i += 3;
            continue;
          }
          if (b[i + 1] !== 1 || i + 5 > b.length) break;
          const plen = b[i + 3] | (b[i + 4] << 8);
          const end = i + 6 + plen;
          if (b[i + 2] === 4) {
            // Protocol 5: a batch is its program position (u32) then n 8-byte moves.
            const batch = plen > 4 && (plen - 4) % 8 === 0;
            let drop = false;
            if (batch) {
              tap.batches += 1;
              drop = tap.armed && tap.batches - tap.armBase >= tap.fromBatch;
            }
            tap.pendingDrop = drop;
            const position = batch && i + 9 <= b.length ? (b[i + 5] | (b[i + 6] << 8) | (b[i + 7] << 16) | (b[i + 8] << 24)) >>> 0 : null;
            tap.tx4.push({ t: now(), n: plen, batch, position, records: batch ? (plen - 4) / 8 : 0, sum: sum(b.subarray(i, Math.min(end, b.length))), willDrop: drop });
          }
          i = end;
        }
        origins.push('app');
        return send.call(this, data);
      };
      this.rawSend = (bytes) => {
        origins.push('raw');
        return send.call(this, bytes);
      };
      tap.current = this;
    }
  }
  window.WebSocket = SdTapSocket;
  /** Raw bytes to the machine as one bridge write; the reply to command `cmd` is kept from the app. */
  tap.sendRaw = (arr, cmd) => {
    const ws = tap.current;
    if (!ws || ws.readyState !== 1) return false;
    tap.rawCmd = cmd;
    ws.rawSend(new Uint8Array(arr));
    return true;
  };
}

export const tapState = (page) =>
  page.evaluate(() => {
    const t = window.__sdTap;
    if (!t) return null;
    return {
      sockets: t.sockets,
      batches: t.batches,
      armed: t.armed,
      dropped: t.dropped,
      tx4: t.tx4.slice(),
      rx4: t.rx4.slice(),
    };
  });

export const armAckDrop = (page, fromBatch) => page.evaluate((k) => window.__sdTap.arm(k), fromBatch);
export const disarmAckDrop = (page) => page.evaluate(() => window.__sdTap?.disarm()).catch(() => {});

export const pageNow = (page) => page.evaluate(() => performance.now());

/**
 * TEST_RUN on the machine for a program already on the card, with no upload
 * before it (the app always uploads first): what the card holds under
 * `gcodeId` runs. Built with the app's own codec; the reply is kept from the
 * app (installSdTap). Returns 'ack' | 'nack' | 'none'.
 */
export async function rawTestRun(page, gcodeId, testDataId) {
  return page.evaluate(
    async ({ g, d }) => {
      const codec = await import('/src/protocol/generated/protoemb.ts');
      const payload = Array.from(codec.encodeTestRun({ gcodeId: g, testDataId: d }));
      let crc = 0;
      for (const byte of payload) {
        let x = byte;
        for (let j = 0; j < 8; j += 1) {
          const mix = (crc ^ x) & 1;
          crc >>= 1;
          if (mix) crc ^= 0x8c;
          x >>= 1;
        }
      }
      const n = payload.length;
      const frame = [0x55, 0x01, codec.MSG_WRITE_TEST_RUN, n & 0xff, (n >> 8) & 0xff, ...payload, crc];
      const tap = window.__sdTap;
      const before = tap.rawReplies.length;
      if (!tap.sendRaw(frame, codec.MSG_WRITE_TEST_RUN)) return 'no socket';
      const t0 = performance.now();
      while (tap.rawReplies.length === before && performance.now() - t0 < 1500) {
        await new Promise((r) => setTimeout(r, 5));
      }
      if (tap.rawReplies.length === before) {
        tap.rawCmd = null;
        return 'none';
      }
      return tap.rawReplies[tap.rawReplies.length - 1].k;
    },
    { g: gcodeId, d: testDataId },
  );
}

export const say = (msg) => console.log(`    · ${msg}`);
