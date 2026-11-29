/**
 * HIL-LINK: the link between the app and the real machine on main's two-port
 * bench. Connecting twice at once, a connect that does NOT reboot (and the
 * reboot that does), a clean disconnect, reload and auto-connect, a port
 * another program holds, a device that is gone, a crashed worker, the P2 held
 * in reset, a host that goes silent, and the link dropping mid-upload and
 * mid-test. See e2e/hil/behaviours.json for the behaviours it covers.
 *
 * The control port (the bench FTDI on P53/P55) has no reset line: a connect,
 * a reload or a Reconnect finds the machine as it was, and only the reboot
 * command (H.reboot) or a J1 DTR edge restarts it. The bench has no relay on
 * RESn, the bridge has no pause mode, and nobody is there to pull a cable, so
 * the module makes each condition itself:
 *
 *   - the P2 held in reset with USB up: a train of DTR pulses on the
 *     programming port J1 (./link-hold.mjs), about one reset every 20 ms, so
 *     the firmware never boots while the control port stays open;
 *   - the host goes silent with no reset (what a bridge pause would do): the
 *     page's socket to the control bridge drops every serial byte both ways
 *     and acks its own writes, so the port stays open and nothing reaches
 *     either end (`tap.paused`);
 *   - the device is gone (the bridge stopped): the next socket to the control
 *     bridge is refused, so the port's open() rejects (`tap.refuse`);
 *   - another program holds the port: this process opens the control adapter
 *     itself with node-serialport's lock, as the bridge does (`holdPort`);
 *   - a test stuck in RUNNING (BUG-24): the app's TEST_RUN goes out naming a
 *     program that was never uploaded (`tap.ghostRun`).
 *
 * Optional: E2E_HIL_CONTROL_SERIAL names the control adapter (default the
 * bench FTDI), E2E_HIL_BRIDGE_LOG the control bridge's log (default
 * .hil/logs/bridge-control.log), to count its port opens.
 */
/* global window, navigator, localStorage, getComputedStyle, setTimeout, MessageEvent, URL, process, performance, crypto */
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  newSilPage,
  connectToSil,
  press,
  enableMotion,
  dropLink,
  awaitResponding,
  readAppLog,
  markAppLog,
  boardGrantedPort,
  chooseDataFolder,
  APP_URL,
  BRIDGE_URL,
  DEVICE_WAIT_MS,
  OPFS_DIR,
} from '../fixtures.mjs';
import { startJ1Hold } from './link-hold.mjs';

const require = createRequire(import.meta.url);
const HERE = dirname(fileURLToPath(import.meta.url));
const ARTIFACTS = join(HERE, '..', 'artifacts');
const REPO = join(HERE, '..', '..', '..', '..');
const SERIAL_PATH = process.env.E2E_HIL_CONTROL_SERIAL || '/dev/cu.usbserial-A5069RR4';
const BRIDGE_LOG = (() => {
  const named = process.env.E2E_HIL_BRIDGE_LOG;
  if (named) return named;
  const bench = join(REPO, '.hil', 'logs', 'bridge-control.log');
  return existsSync(bench) ? bench : '';
})();
/** One encoder count on the bench (2400 counts/mm), in mm. */
const COUNT_MM = 1 / 2400;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mm = (x, digits = 3) => (Number.isFinite(x) ? x.toFixed(digits) : String(x));

/** Poll `fn` until it returns something truthy; throw naming `what` after `timeoutMs`. */
async function waitUntil(fn, { timeoutMs, pollMs = 100, what }) {
  const t0 = Date.now();
  for (;;) {
    const out = await fn();
    if (out) return out;
    if (Date.now() - t0 >= timeoutMs) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await sleep(pollMs);
  }
}

// ── The page's socket to the bridge ──────────────────────────────────────────

/**
 * Init script: wrap the page's WebSocket so the sockets the fake serial opens
 * to the control bridge are counted, and can be refused, paused, or cut after
 * so many bytes, and so the app's next TEST_RUN can name another program
 * (`ghostRun`). Every other socket (Vite's, the programming port's bridge) is
 * left alone.
 */
function installLinkTap(bridgeUrl) {
  const Native = window.WebSocket;
  const bridgeHost = new URL(bridgeUrl).host;
  const tap = {
    opens: 0,
    refused: 0,
    refuse: false,
    paused: false,
    droppedTx: 0,
    droppedRx: 0,
    txBytes: 0,
    rxBytes: 0,
    dropAfterTx: null,
    droppedAtTx: null,
    ghostRun: null,
    ghosted: [],
  };
  window.__linkTap = tap;
  const crc8 = (data) => {
    let crc = 0;
    for (let i = 0; i < data.length; i += 1) {
      let inbyte = data[i];
      for (let j = 0; j < 8; j += 1) {
        const mix = (crc ^ inbyte) & 1;
        crc >>= 1;
        if (mix) crc ^= 0x8c;
        inbyte >>= 1;
      }
    }
    return crc;
  };
  const bytesOf = (d) => {
    if (d instanceof ArrayBuffer) return new Uint8Array(d);
    if (ArrayBuffer.isView(d)) return new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
    return null;
  };
  /** The app's TEST_RUN [55 01 02 0e 00 gcodeId(7) dataId(7) crc], its gcodeId replaced by `ghostRun` (wherever it sits in the write). */
  const ghost = (data) => {
    const b = bytesOf(data);
    if (!tap.ghostRun || !b) return data;
    for (let i = 0; i + 20 <= b.length; i += 1) {
      if (b[i] !== 0x55 || b[i + 1] !== 1 || b[i + 2] !== 2 || b[i + 3] !== 14 || b[i + 4] !== 0) continue;
      if (crc8(b.subarray(i + 5, i + 19)) !== b[i + 19]) continue;
      const out = new Uint8Array(b);
      const was = String.fromCharCode(...out.subarray(i + 5, i + 11)).replace(/\0.*$/, '');
      for (let k = 0; k < 7; k += 1) out[i + 5 + k] = k < tap.ghostRun.length ? tap.ghostRun.charCodeAt(k) & 0x7f : 0;
      out[i + 19] = crc8(out.subarray(i + 5, i + 19));
      tap.ghosted.push({ was, now: tap.ghostRun });
      tap.ghostRun = null;
      return out;
    }
    return data;
  };
  const toBridge = (url) => {
    try {
      return new URL(String(url)).host === bridgeHost;
    } catch {
      return false;
    }
  };
  class TappedWebSocket extends Native {
    constructor(url, protocols) {
      const bridge = toBridge(url);
      const refuse = bridge && tap.refuse;
      // A refused socket dials a port nothing listens on: open() rejects as
      // it does when the bridge is down.
      super(refuse ? 'ws://127.0.0.1:9/' : url, protocols);
      if (!bridge) return;
      if (refuse) {
        tap.refused += 1;
        return;
      }
      tap.opens += 1;
      let handler = null;
      Object.defineProperty(this, 'onmessage', {
        configurable: true,
        get: () => handler,
        set: (fn) => {
          handler = fn;
        },
      });
      Native.prototype.addEventListener.call(this, 'message', (e) => {
        if (typeof e.data !== 'string') {
          const n = e.data.byteLength ?? e.data.size ?? 0;
          if (tap.paused) {
            tap.droppedRx += n;
            return;
          }
          tap.rxBytes += n;
        }
        if (handler) handler.call(this, e);
      });
      const send = Native.prototype.send;
      this.send = (data) => {
        if (typeof data !== 'string') {
          const n = data.byteLength ?? data.length ?? 0;
          if (tap.paused) {
            tap.droppedTx += n;
            // The bridge acks each binary frame once its port drained it. This
            // one never reaches the bridge, so ack it here, as a port that
            // swallowed it would.
            setTimeout(() => {
              if (handler) handler.call(this, new MessageEvent('message', { data: '{"ack":true}' }));
            }, 0);
            return undefined;
          }
          tap.txBytes += n;
          if (tap.dropAfterTx !== null && tap.txBytes >= tap.dropAfterTx) {
            tap.dropAfterTx = null;
            tap.droppedAtTx = tap.txBytes;
            setTimeout(() => window.__silDropLink?.('control'), 0);
          }
          return send.call(this, ghost(data));
        }
        return send.call(this, data);
      };
    }
  }
  window.WebSocket = TappedWebSocket;
}

const tapState = (page) => page.evaluate(() => ({ ...window.__linkTap }));
const setTap = (page, patch) => page.evaluate((p) => Object.assign(window.__linkTap, p), patch);

// ── Reading the app ──────────────────────────────────────────────────────────

/** The newest live sample at full precision (dev hook). */
const live = (page) => page.evaluate(() => globalThis.__madLive?.latest() ?? null);

/** What the store holds: connection, error, state, notifications. */
const app = (page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const s = useStore.getState();
    return {
      connection: s.connection,
      responding: s.responding,
      error: s.error,
      canReconnect: s.canReconnect,
      machineState: s.machineState,
      sampleProfile: s.sampleProfile,
      config: s.config,
      notifications: s.notifications.map((n) => ({ Type: n.Type, Message: n.Message, t: n.t })),
      run: s.run ? { testName: s.run.testName, phase: s.run.phase } : null,
    };
  });

const logSince = async (page, t) => ((await readAppLog(page))?.entries ?? []).filter((e) => e.t >= t);

const statusLabel = async (page) => ((await page.locator('.statusbar > .muted').first().textContent()) ?? '').trim();

/** A Live badge's text, e.g. 'Motion: disabled'. */
const badge = async (page, what) =>
  ((await page.locator('.badge').filter({ hasText: new RegExp(`^${what}: `) }).first().textContent()) ?? '').trim();

/** Port opens in the bridge's own log, when the run names it (E2E_HIL_BRIDGE_LOG). */
function bridgeCount(pattern) {
  if (!BRIDGE_LOG || !existsSync(BRIDGE_LOG)) return null;
  return readFileSync(BRIDGE_LOG, 'utf8')
    .split('\n')
    .filter((l) => l.includes(pattern)).length;
}
const bridgeOpens = () => bridgeCount('client connected; opening serial');
const bridgeOpenFailures = () => bridgeCount('failed to open');

// ── The adapter, held by another program ─────────────────────────────────────

/** Open the adapter from this process, locked as the bridge locks it. Retries while the bridge lets go. */
async function holdPort({ timeoutMs = 8000 } = {}) {
  const { SerialPort } = require('serialport');
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    const port = new SerialPort({ path: SERIAL_PATH, baudRate: 2000000, autoOpen: false, lock: true });
    try {
      await new Promise((resolve, reject) => port.open((err) => (err ? reject(err) : resolve())));
      port.on('error', () => {});
      port.on('data', () => {});
      return { port, afterMs: Date.now() - t0 };
    } catch (err) {
      last = err;
      await sleep(200);
    }
  }
  throw new Error(`another program could not open ${SERIAL_PATH} within ${timeoutMs} ms: ${last?.message ?? last}`);
}

async function releasePort(held) {
  if (!held?.port?.isOpen) return;
  await new Promise((resolve) => held.port.close(() => resolve()));
}

// ── Connection and motion ────────────────────────────────────────────────────

/** Connected and Responding on the control port; connects from the Connect screen when it is not. */
async function ensureConnected(page) {
  if ((await page.locator('.dot.connected').count()) === 0) {
    await page.goto(`${APP_URL}#/connect`);
    await press(boardGrantedPort(page), { timeout: DEVICE_WAIT_MS });
    await page.locator('.dot.connected').waitFor({ timeout: 15_000 });
  }
  await awaitResponding(page);
}

async function disconnectFromConnect(page) {
  if ((await page.locator('.dot.connected').count()) === 0) return;
  await page.goto(`${APP_URL}#/connect`);
  await press(page.getByRole('button', { name: 'Disconnect' }));
  await page.locator('.dot.disconnected').waitFor({ timeout: 10_000 });
}

/** Control, with a known machine state. */
async function onControl(page) {
  await page.goto(`${APP_URL}#/control`);
  await page.getByText(/^Motion: (enabled|disabled)$/).waitFor({ timeout: DEVICE_WAIT_MS });
}

/** Best effort, for a finally: motion off if a session is up. */
async function motionOff(page) {
  try {
    if (page.isClosed() || (await page.locator('.dot.connected').count()) === 0) return;
    await Promise.race([
      page.evaluate(async () => {
        const { deviceClient } = await import('/src/device/session.ts');
        await deviceClient.setMotionEnabled(false);
      }),
      sleep(5000),
    ]);
  } catch {
    /* recovery must never mask the scenario's own failure */
  }
}

/** The live sample, averaged over `ms` (a resting axis reads to the count). */
async function liveAvg(page, ms = 300) {
  return page.evaluate(async (span) => {
    const xs = [];
    const t0 = performance.now();
    while (performance.now() - t0 < span) {
      const s = globalThis.__madLive?.latest();
      if (s) xs.push(s);
      await new Promise((r) => setTimeout(r, 15));
    }
    const avg = (k) => {
      const v = xs.map((x) => x[k]).filter(Number.isFinite);
      return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
    };
    return {
      n: xs.length,
      machinePosition: avg('machinePosition'),
      samplePosition: avg('samplePosition'),
      machineForce: avg('machineForce'),
      sampleForce: avg('sampleForce'),
    };
  }, ms);
}

/** The machine's sample profile now (READ 4), through the app's device client. */
const readSampleProfile = (page) =>
  page.evaluate(async () => {
    const { deviceClient } = await import('/src/device/session.ts');
    try {
      return await deviceClient.readSampleProfile();
    } catch (err) {
      return { error: String(err?.message ?? err) };
    }
  });

// ── Verdicts ────────────────────────────────────────────────────────────────

/** H.verdicts, held to one verdict per behaviour, and closing every behaviour a scenario owns. */
function book(H, scenario, ids) {
  const v = H.verdicts(scenario);
  const judged = new Set();
  const once = (id) => {
    if (!ids.includes(id)) throw new Error(`${scenario} does not own ${id}`);
    if (judged.has(id)) throw new Error(`${id} judged twice in ${scenario}`);
    judged.add(id);
  };
  return {
    async check(id, fn) {
      once(id);
      return v.check(id, fn);
    },
    pass(id, note) {
      once(id);
      v.pass(id, note);
    },
    fail(id, note) {
      once(id);
      v.fail(id, note);
    },
    blocked(id, note) {
      once(id);
      v.blocked(id, note);
    },
    benchLimit(id, note) {
      once(id);
      v.benchLimit(id, note);
    },
    judged: (id) => judged.has(id),
    /** FAIL whatever was never judged (the scenario stopped first), then settle. */
    close(stopped) {
      for (const id of ids) {
        if (!judged.has(id)) {
          v.fail(id, `not checked: ${scenario} stopped before it (${stopped?.message ?? stopped ?? 'unknown'})`);
        }
      }
      v.settle();
    },
  };
}

/** Run `body(b, page, errors, ctx)` on a fresh page with the tap installed; always cleans up and closes. */
async function scenario(H, id, ids, body) {
  const b = book(H, id, ids);
  const { browser, page, errors } = await newSilPage();
  const ctx = { held: null, hold: null, running: [] };
  let stopped = null;
  try {
    await page.addInitScript(installLinkTap, BRIDGE_URL);
    await body(b, page, errors, ctx);
  } catch (err) {
    stopped = err;
  } finally {
    await releasePort(ctx.held).catch(() => {});
    if (ctx.hold) await ctx.hold.stop().catch(() => {});
    await page
      .evaluate(() => {
        if (window.__linkTap) Object.assign(window.__linkTap, { paused: false, refuse: false, dropAfterTx: null, ghostRun: null });
      })
      .catch(() => {});
    await motionOff(page);
    await browser.close();
  }
  b.close(stopped);
  if (stopped) throw stopped;
}

// ── Test runs ───────────────────────────────────────────────────────────────

/** A linear move to Sample position `position` (mm) at `velocity` (main's format: absolute, Sample coordinates). */
const lin = (position, velocity) => ({
  moveType: 'linear',
  moveParameters: { position: Math.round(position * 1000) / 1000, velocity, time: 0 },
});
const dwell = (ms) => ({ moveType: 'dwell', moveParameters: { position: 0, velocity: 0, time: ms } });
// 500 N against the bench's 5 N Tensile Force Max: every run asks 'Run past the limits?' (H.startRun answers it).
const SAMPLE = { serial: 'Link-Sample', maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 };

/** The runner panel (Control, #344). */
const runner = (page) => page.locator('.panel', { hasText: 'New test' });

/** Control, freshly mounted (the runner reads the data folder on mount), with `motion` chosen. */
async function chooseRun(page, motion) {
  if (new URL(page.url()).hash === '#/control') await page.goto(`${APP_URL}#/about`);
  await page.goto(`${APP_URL}#/control`);
  const sel = runner(page).locator('select');
  await sel.nth(0).locator(`option[value="s-${SAMPLE.serial}"]`).waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
  await sel.nth(1).locator(`option[value="m-${motion}"]`).waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
  await sel.nth(0).selectOption(`s-${SAMPLE.serial}`);
  await sel.nth(1).selectOption(`m-${motion}`);
}

/** One run's file from the data folder (`<name>.json` parsed, or `<name>.csv` text), null when absent. */
const runFile = (page, name, ext) =>
  page.evaluate(
    async ({ dirName, file, json }) => {
      try {
        const root = await navigator.storage.getDirectory();
        const dir = await (await root.getDirectoryHandle(dirName)).getDirectoryHandle('testRuns');
        const text = await (await (await dir.getFileHandle(file)).getFile()).text();
        return json ? JSON.parse(text) : text;
      } catch {
        return null;
      }
    },
    { dirName: OPFS_DIR, file: `${name}.${ext}`, json: ext === 'json' },
  );

const removeRunRecord = (page, name) =>
  page.evaluate(
    async ({ dirName, file }) => {
      const root = await navigator.storage.getDirectory();
      const dir = await (await root.getDirectoryHandle(dirName)).getDirectoryHandle('testRuns');
      await dir.removeEntry(file);
    },
    { dirName: OPFS_DIR, file: `${name}.json` },
  );

const rowOf = (page, name) =>
  page.locator('tbody tr').filter({ has: page.locator('td:first-child', { hasText: new RegExp(`^\\s*${name}\\s*$`) }) });

/** History (Test runs), its rows loaded. */
async function openHistory(page) {
  if (new URL(page.url()).hash === '#/runs') await page.goto(`${APP_URL}#/about`);
  await page.goto(`${APP_URL}#/runs`);
  await page.getByRole('heading', { name: 'History' }).waitFor({ timeout: DEVICE_WAIT_MS });
}

/** Choose `motion` on Control, press Run (answering the limit dialog), and return the new run's name. */
/**
 * Pick `motion` and press Run; the run's name from the store. Run first
 * reserves a name the SD card does not hold (one probe per number, so a
 * fresh folder on a card full of earlier runs takes many seconds) before it
 * creates the run record.
 */
async function startRun(H, page, motion) {
  await chooseRun(page, motion);
  const { prevRunName } = await H.startRun(page);
  const got = await H.awaitRunName(page, prevRunName, { timeoutMs: 60_000 });
  if (!got.name) throw new Error(`the run of ${motion} did not start: ${got.message}`);
  return got.name;
}

/** The runner saw the test running (Run test reads 'Test running…'). */
const awaitSeenRunning = (page, timeout = 5000) => page.getByRole('button', { name: 'Test running…' }).waitFor({ timeout });

const runnerMessage = async (page) => {
  if ((await runner(page).count()) === 0) return '(no runner on screen)';
  const all = await runner(page).locator('.row span.muted').allTextContents();
  return (all[all.length - 1] ?? '').trim();
};

/** time (s from the first row) and position (mm) of a downloaded CSV. */
function parseCsv(text) {
  const lines = (text ?? '').trim().split('\n');
  const hdr = lines[0]?.split(',') ?? [];
  const ti = hdr.indexOf('time_us');
  const pi = hdr.indexOf('position_nm');
  const t = [];
  const pos = [];
  for (const l of lines.slice(1)) {
    const c = l.split(',');
    const tu = Number(c[ti]);
    const p = Number(c[pi]);
    if (Number.isFinite(tu) && Number.isFinite(p)) {
      t.push(tu / 1e6);
      pos.push(p / 1e6);
    }
  }
  const t0 = t[0] ?? 0;
  return { t: t.map((x) => x - t0), pos, header: lines[0] ?? '' };
}

function csvStats({ t, pos }) {
  if (pos.length === 0) return null;
  let path = 0;
  for (let i = 1; i < pos.length; i++) path += Math.abs(pos[i] - pos[i - 1]);
  return {
    rows: pos.length,
    durS: t[t.length - 1],
    first: pos[0],
    last: pos[pos.length - 1],
    min: Math.min(...pos),
    max: Math.max(...pos),
    path,
  };
}

function keepCsv(scenarioId, name, text) {
  if (!text) return;
  mkdirSync(ARTIFACTS, { recursive: true });
  writeFileSync(join(ARTIFACTS, `${scenarioId}-${name}.csv`), text);
}

/** On History: Download data for run `name`, wait for 'downloaded', return its CSV. */
async function downloadRun(page, name, timeoutMs) {
  const row = rowOf(page, name);
  await press(row.getByRole('button', { name: /Download data/i }));
  await row.locator('.badge.downloaded').waitFor({ timeout: timeoutMs });
  return runFile(page, name, 'csv');
}

/** Keep a slice of the app log with the scenario's artifacts (a reload later loses it). */
function keepLog(scenarioId, label, entries) {
  mkdirSync(ARTIFACTS, { recursive: true });
  const file = join(ARTIFACTS, `${scenarioId}-${label}.log.json`);
  writeFileSync(file, JSON.stringify(entries, null, 1));
  return file;
}

// ════════════════════════════════════════════════════════════════════════════
// HIL-LINK: connect, disconnect, reload, a held port, an absent device, a crash
// ════════════════════════════════════════════════════════════════════════════

/** HIL-CONN-03: a double-clicked Connect opens one session, and the P2 does not reset. */
async function doubleClickConnect(H, page) {
  // A session first, to leave a fingerprint the double-click must not erase.
  await connectToSil(page);
  await onControl(page);
  const arm = await H.armBootMarker(page);
  H.assert(arm.marker !== null, `HARNESS: no boot marker (${arm.why})`);
  const pre = await liveAvg(page);
  await disconnectFromConnect(page);
  await sleep(500);
  const before = await tapState(page);
  const bridgeBefore = bridgeOpens();
  const progBefore = H.progBridgeOpens();
  const mark = Date.now();
  const granted = boardGrantedPort(page);
  await granted.waitFor({ timeout: DEVICE_WAIT_MS });
  await granted.dblclick({ force: true });
  await page.locator('.dot.connected').waitFor({ timeout: 15_000 });
  await awaitResponding(page);
  await H.assertOnControlPort(page);
  // A second session would have opened its port by now.
  await sleep(2000);
  const after = await tapState(page);
  const entries = await logSince(page, mark);
  const established = entries.filter((e) => e.tag === 'connect' && e.msg === 'link established').length;
  const failed = entries.filter((e) => /connect-failed|port-open-failed/.test(e.tag)).map((e) => e.msg);
  const s = await app(page);
  const opens = after.opens - before.opens;
  const bridge = bridgeBefore === null ? null : bridgeOpens() - bridgeBefore;
  const prog = progBefore === null ? null : H.progBridgeOpens() - progBefore;
  const post = await liveAvg(page);
  const fp = await H.bootMarkerGone(page, arm.marker);
  const moved = post.machinePosition - pre.machinePosition;
  const problems = [];
  if (opens !== 1) problems.push(`the page opened ${opens} sockets to the control bridge (want 1)`);
  if (bridge !== null && bridge !== 1) problems.push(`the control bridge logged ${bridge} port opens (want 1)`);
  if (prog) problems.push(`the programming port (J1) was opened ${prog} time(s)`);
  if (established !== 1) problems.push(`'link established' logged ${established} times (want 1)`);
  if (failed.length) problems.push(`connect errors: ${failed.join('; ')}`);
  if (s.connection !== 'connected' || !s.responding || s.error) {
    problems.push(`after the double-click: ${JSON.stringify({ connection: s.connection, responding: s.responding, error: s.error })}`);
  }
  if (fp.gone !== false) problems.push(`the P2 reset: the boot marker sample profile is ${fp.gone ? 'gone' : 'unreadable'} (${JSON.stringify(fp.read)})`);
  if (Math.abs(moved) > 2 * COUNT_MM + 1e-6) problems.push(`Machine Position moved ${mm(moved, 4)} mm across it (${mm(pre.machinePosition, 4)} → ${mm(post.machinePosition, 4)})`);
  H.assert(problems.length === 0, problems.join('; '));
  return (
    `double-click on the control port's Connect: ${opens} bridge socket${bridge === null ? '' : ` (bridge log: ${bridge} port open)`}, ` +
    `${established} 'link established', no connect error, Responding, J1 not opened; no reset: the boot marker ${arm.marker} ` +
    `survived and Machine Position ${mm(pre.machinePosition, 4)} → ${mm(post.machinePosition, 4)} mm`
  );
}

/** HIL-LINK-05: Disconnect + Connect keeps the machine as it was; only a reboot resets it. */
async function connectKeepsState(H, page) {
  await ensureConnected(page);
  await onControl(page);
  await enableMotion(page);
  await H.awaitRest(page);
  const start = await live(page);
  // The jog fields unlock once motion is on (#344).
  await page.getByLabel('Jog (mm)').fill('5');
  await page.getByLabel('Speed (mm/s)').fill('5');
  await press(page.getByRole('button', { name: '+ Jog up' }));
  await waitUntil(async () => (await live(page)).machinePosition - start.machinePosition > 4.9, {
    timeoutMs: 10_000,
    what: 'the 5 mm jog to arrive',
  });
  await H.awaitRest(page);
  await press(page.getByRole('button', { name: 'Zero length' }));
  await waitUntil(async () => Math.abs((await live(page)).samplePosition) < 0.005, {
    timeoutMs: 5000,
    what: 'Sample Position to read 0 after Zero length',
  });
  await press(page.getByRole('button', { name: 'Zero force' }));
  await waitUntil(async () => Math.abs((await live(page)).sampleForce) < 0.1, {
    timeoutMs: 5000,
    what: 'Sample Force to read 0 after Zero force',
  });
  const profile = { maxForce: 50, maxVelocity: 20, maxDisplacement: 40, sampleWidth: 4, sampleThickness: 2, serial: 'LINK05' };
  const wrote = await page.evaluate(async (p) => {
    const { deviceClient } = await import('/src/device/session.ts');
    const ok = (await deviceClient.writeSampleProfile(p)).outcome === 'accepted';
    await new Promise((r) => setTimeout(r, 300));
    return { ok, back: await deviceClient.readSampleProfile() };
  }, profile);
  H.assert(wrote.ok, 'setup: the machine refused the sample profile write');
  H.assert(
    wrote.back.maxDisplacement === 40 && wrote.back.maxVelocity === 20,
    `setup: the sample profile did not read back in-session (${JSON.stringify(wrote.back)})`,
  );
  const pre = await liveAvg(page);
  const preMotion = await badge(page, 'Motion');
  H.assert(
    preMotion === 'Motion: enabled' && Math.abs(pre.samplePosition) < 0.01 && Math.abs(pre.machineForce - pre.sampleForce) > 0.3,
    `setup did not take: ${preMotion}, machine ${mm(pre.machinePosition)} mm / sample ${mm(pre.samplePosition)} mm, ` +
      `machine ${mm(pre.machineForce)} N / sample ${mm(pre.sampleForce)} N (the force zero must move Sample Force off Machine Force)`,
  );

  // Disconnect, then Connect: no reboot.
  await disconnectFromConnect(page);
  await press(boardGrantedPort(page));
  await page.locator('.dot.connected').waitFor({ timeout: 15_000 });
  await awaitResponding(page);
  await H.assertOnControlPort(page);
  await onControl(page);
  await page.getByText('Fault: NONE').waitFor({ timeout: 5000 }).catch(() => {});
  const badges = [await badge(page, 'Motion'), await badge(page, 'Test'), await badge(page, 'Fault')];
  const post = await liveAvg(page);
  const kept = await readSampleProfile(page);
  const problems = [];
  if (badges.join(',') !== 'Motion: enabled,Test: idle,Fault: NONE') problems.push(`after Disconnect + Connect the badges read ${badges.join(', ')} (want motion still enabled, idle, no fault)`);
  const moved = post.machinePosition - pre.machinePosition;
  if (Math.abs(moved) > 2 * COUNT_MM + 1e-6) problems.push(`Machine Position moved ${mm(moved, 4)} mm across the reconnect (${mm(pre.machinePosition, 4)} → ${mm(post.machinePosition, 4)})`);
  if (Math.abs(post.samplePosition - pre.samplePosition) > 2 * COUNT_MM + 1e-6) problems.push(`the length zero did not survive: Sample Position ${mm(pre.samplePosition, 4)} → ${mm(post.samplePosition, 4)} mm`);
  if (Math.abs(post.sampleForce - post.machineForce - (pre.sampleForce - pre.machineForce)) > 0.02) {
    problems.push(`the force zero did not survive: Sample − Machine Force ${mm(pre.sampleForce - pre.machineForce)} → ${mm(post.sampleForce - post.machineForce)} N`);
  }
  if (kept.error || kept.maxDisplacement !== 40 || kept.maxVelocity !== 20) problems.push(`the sample profile reads ${JSON.stringify(kept)} after the reconnect, not the one written`);

  // A reboot resets them all (the reboot command, as Reboot now sends it).
  const rb = await H.reboot(page, { via: 'app', j1Fallback: false });
  await onControl(page);
  await page.getByText('Fault: NONE').waitFor({ timeout: 5000 }).catch(() => {});
  const rBadges = [await badge(page, 'Motion'), await badge(page, 'Test'), await badge(page, 'Fault')];
  const rb1 = await liveAvg(page);
  const zeroed = await readSampleProfile(page);
  const zeros = (p) => p && ['maxForce', 'maxVelocity', 'maxDisplacement', 'sampleWidth', 'sampleThickness'].every((k) => Number(p[k]) === 0);
  if (rBadges.join(',') !== 'Motion: disabled,Test: idle,Fault: NONE') problems.push(`after the reboot the badges read ${rBadges.join(', ')}`);
  if (Math.abs(rb1.machinePosition) > 0.05) problems.push(`after the reboot Machine Position reads ${mm(rb1.machinePosition)} mm, not ~0`);
  if (Math.abs(rb1.samplePosition - rb1.machinePosition) > 0.001) problems.push(`after the reboot Sample Position ${mm(rb1.samplePosition, 4)} != Machine Position ${mm(rb1.machinePosition, 4)} (the length zero survived)`);
  if (Math.abs(rb1.sampleForce - rb1.machineForce) > 0.01) problems.push(`after the reboot Sample Force ${mm(rb1.sampleForce)} != Machine Force ${mm(rb1.machineForce)} N (the force zero survived)`);
  if (!zeros(zeroed)) problems.push(`after the reboot the sample profile reads ${JSON.stringify(zeroed)}, not zeros`);
  H.assert(problems.length === 0, problems.join('; '));
  return (
    `before: ${preMotion}, machine ${mm(pre.machinePosition, 4)} mm (sample ${mm(pre.samplePosition, 4)}), force machine ` +
    `${mm(pre.machineForce)} N / sample ${mm(pre.sampleForce)} N, sample profile maxDisplacement 40; after Disconnect + Connect: ` +
    `${badges.join(', ')}, machine ${mm(post.machinePosition, 4)} mm (moved ${mm(moved, 5)}), sample ${mm(post.samplePosition, 4)} mm, ` +
    `force sample−machine ${mm(post.sampleForce - post.machineForce)} N, sample profile kept; after the reboot command ` +
    `(${rb.used}, marker gone): ${rBadges.join(', ')}, machine ${mm(rb1.machinePosition, 4)} = sample ${mm(rb1.samplePosition, 4)} mm, ` +
    `force machine ${mm(rb1.machineForce)} = sample ${mm(rb1.sampleForce)} N, sample profile zeros`
  );
}

/** HIL-CONN-04: Disconnect is clean, frees the port, and a reload does not undo it. Leaves the port held in ctx. */
async function cleanDisconnect(H, page, ctx) {
  await ensureConnected(page);
  await page.goto(`${APP_URL}#/connect`);
  const mark = Date.now();
  await press(page.getByRole('button', { name: 'Disconnect' }));
  await page.locator('.dot.disconnected').waitFor({ timeout: 10_000 });
  await sleep(1000);
  const s = await app(page);
  const problems = [];
  const label = await statusLabel(page);
  if (label !== 'Disconnected') problems.push(`the status reads '${label}'`);
  if (s.error) problems.push(`error '${s.error}'`);
  const toasts = s.notifications.filter((n) => n.t >= mark).map((n) => `${n.Type} ${n.Message}`);
  if (toasts.length) problems.push(`toasts: ${toasts.join(' | ')}`);
  const reconnects = await page.getByRole('button', { name: 'Reconnect' }).count();
  if (reconnects) problems.push(`${reconnects} Reconnect button(s)`);
  if (await page.getByTestId('estop').count()) problems.push('STOP still shown');
  const faults = (await page.locator('p.fault').allTextContents()).filter((x) => x.trim());
  if (faults.length) problems.push(`the Connect page shows ${faults.join(' | ')}`);
  const ws = await page.evaluate(() => window.__silCurrentWs?.readyState ?? null);
  if (ws !== 3) problems.push(`the socket to the control bridge is in state ${ws}, not closed`);
  const pref = await page.evaluate(() => localStorage.getItem('mad.serialPref'));
  if (pref !== null) problems.push(`mad.serialPref is still ${pref}`);
  // The bridge let go of the port: another program can take it (locked, as the bridge takes it).
  ctx.held = await holdPort();
  await page.goto(`${APP_URL}#/control`);
  const liveText = await page
    .getByText('Connect a device to see live data.')
    .waitFor({ timeout: 5000 })
    .then(() => true, () => false);
  if (!liveText) problems.push("Control does not show 'Connect a device to see live data.'");
  // A reload does not connect by itself.
  await page.reload();
  await page.locator('.statusbar').waitFor({ timeout: DEVICE_WAIT_MS });
  await sleep(3000);
  const t = await tapState(page);
  const label2 = await statusLabel(page);
  if (t.opens !== 0) problems.push(`after the reload the page opened ${t.opens} socket(s) to the bridge by itself`);
  if (label2 !== 'Disconnected') problems.push(`3 s after the reload the status reads '${label2}'`);
  H.assert(problems.length === 0, problems.join('; '));
  return (
    `Disconnect: status 'Disconnected', no error, no toast, no Reconnect, no STOP, Control 'Connect a device to see live data.', ` +
    `socket closed, mad.serialPref cleared; another program opened the control adapter ${SERIAL_PATH} ${ctx.held.afterMs} ms later; ` +
    'a reload stayed Disconnected for 3 s with no socket to the bridge'
  );
}

/** HIL-CONN-09: connecting to a port another program holds fails cleanly; Connect works once it lets go. */
async function heldPort(H, page, ctx) {
  await disconnectFromConnect(page);
  if (!ctx.held) ctx.held = await holdPort();
  await page.goto(`${APP_URL}#/connect`);
  const failsBefore = bridgeOpenFailures();
  const mark = Date.now();
  const seen = [];
  let settledMs = null;
  let s;
  let fault;
  let color;
  try {
    await press(boardGrantedPort(page));
    // It must land on Disconnected with an error, never hang at 'Connecting…'.
    while (Date.now() - mark < 10_000) {
      const now = await app(page);
      if (seen[seen.length - 1] !== now.connection) seen.push(now.connection);
      if (now.connection === 'disconnected' && now.error) {
        settledMs = Date.now() - mark;
        break;
      }
      await sleep(50);
    }
    // ...and stay there.
    await sleep(2000);
    s = await app(page);
    fault = (await page.locator('p.fault').allTextContents()).map((x) => x.trim()).filter(Boolean);
    color = await page
      .locator('p.fault')
      .last()
      .evaluate((el) => getComputedStyle(el).color, undefined, { timeout: 2000 })
      .catch(() => null);
  } finally {
    // The other program lets go.
    await releasePort(ctx.held);
    ctx.held = null;
  }
  const failsAfter = bridgeOpenFailures();
  const problems = [];
  if (settledMs === null) problems.push(`still '${seen[seen.length - 1]}' 10 s after Connect (states: ${seen.join(' → ')})`);
  if (s.connection !== 'disconnected') problems.push(`2 s later the app reads '${s.connection}'`);
  if (!s.error || !fault.some((f) => f.includes(s.error))) {
    problems.push(`the Connect page does not show the error in red (error '${s.error}', .fault: ${fault.join(' | ') || 'none'})`);
  }
  if (await page.getByText('Connecting…').count()) problems.push("'Connecting…' still shown");
  // Released: Connect works (the Reconnect row may stand where the granted list was).
  await page.goto(`${APP_URL}#/connect`);
  await press(boardGrantedPort(page));
  await page.locator('.dot.connected').waitFor({ timeout: 15_000 });
  await awaitResponding(page);
  H.assert(problems.length === 0, problems.join('; '));
  return (
    `with the control adapter ${SERIAL_PATH} held by another process: '${s.error}' in red (${color}) and Disconnected ${settledMs} ms after ` +
    `Connect (states ${seen.join(' → ')})` +
    `${failsBefore === null ? '' : `, bridge logged ${failsAfter - failsBefore} failed open`}; through the bridge the ` +
    "socket opens and the link then closes, so the app reports a lost link where Chrome would reject open(); once released, Connect worked"
  );
}

/**
 * HIL-CONN-05 (a reload reconnects to the remembered port, and does not
 * reboot) and the snapshot HIL-LIVE-10 reads (what the Control chart holds at
 * the moment of connecting).
 */
async function reloadReconnects(H, page) {
  await ensureConnected(page);
  await onControl(page);
  await enableMotion(page);
  await H.awaitRest(page);
  await page.locator('[data-testid="live-combined-chart"] canvas').first().waitFor({ timeout: DEVICE_WAIT_MS });
  const arm = await H.armBootMarker(page);
  H.assert(arm.marker !== null, `HARNESS: no boot marker (${arm.why})`);
  const pre = await liveAvg(page);
  const bridgeBefore = bridgeOpens();
  const progBefore = H.progBridgeOpens();
  await page.reload();
  // No click from here on.
  await page.locator('.dot.connected').waitFor({ timeout: 15_000 });
  const tConn = Date.now();
  const prefill = await page.evaluate(async () => {
    const lb = await import('/src/store/liveBuffer.ts');
    const all = lb.liveSamplesSince(-1e9);
    return {
      count: all.length,
      oldest: all.length ? all[0].t : null,
      newest: all.length ? all[all.length - 1].t : null,
      clock: lb.liveClockSeconds(),
    };
  });
  prefill.readMs = Date.now() - tConn;
  mkdirSync(ARTIFACTS, { recursive: true });
  prefill.shot = join(ARTIFACTS, 'HIL-LINK-live10.png');
  await page
    .locator('[data-testid="live-combined-chart"]')
    .screenshot({ path: prefill.shot, timeout: 2000 })
    .catch(() => {
      prefill.shot = null;
    });
  prefill.shotMs = Date.now() - tConn;
  // Filling from that moment: the first sample of this connection within 1 s.
  for (;;) {
    const n = await page.evaluate(async () => (await import('/src/store/liveBuffer.ts')).liveSamplesSince(-1e9).length);
    const at = Date.now() - tConn;
    if (n > 0 || at > 1000) {
      prefill.filled = { count: n, atMs: at };
      break;
    }
    await sleep(25);
  }
  await awaitResponding(page);
  await H.assertOnControlPort(page);
  const t = await tapState(page);
  await onControl(page);
  const motion = await badge(page, 'Motion');
  const post = await liveAvg(page);
  const fp = await H.bootMarkerGone(page, arm.marker);
  const bridge = bridgeBefore === null ? null : bridgeOpens() - bridgeBefore;
  const prog = progBefore === null ? null : H.progBridgeOpens() - progBefore;
  const moved = post.machinePosition - pre.machinePosition;
  const problems = [];
  if (t.opens !== 1) problems.push(`the reload opened ${t.opens} sockets to the control bridge (want 1)`);
  if (bridge !== null && bridge !== 1) problems.push(`the control bridge logged ${bridge} opens (want 1)`);
  if (prog) problems.push(`the programming port (J1) was opened ${prog} time(s)`);
  if (motion !== 'Motion: enabled') problems.push(`motion was enabled before the reload and reads '${motion}' after`);
  if (fp.gone !== false) problems.push(`the boot marker is ${fp.gone ? 'gone (the P2 rebooted)' : 'unreadable'} (${JSON.stringify(fp.read)})`);
  if (Math.abs(moved) > 2 * COUNT_MM + 1e-6) problems.push(`Machine Position moved ${mm(moved, 4)} mm across the reload`);
  H.assert(problems.length === 0, problems.join('; '));
  return {
    prefill,
    note:
      `reload with no click: '.dot.connected' and Responding on the control port, ${t.opens} bridge socket` +
      `${bridge === null ? '' : ` (bridge log: ${bridge} port open)`}, J1 not opened; no reboot: '${motion}' kept, ` +
      `boot marker ${arm.marker} kept, Machine Position ${mm(pre.machinePosition, 4)} → ${mm(post.machinePosition, 4)} mm`,
  };
}

/**
 * HIL-LIVE-10, judged from the snapshot taken at the moment of connecting:
 * the chart starts empty (nothing from before this connection) and fills
 * from that moment, holding samples within about 1 s (the owner's decision,
 * docs/user-guide/live-monitoring.md).
 */
function judgePrefill(b, prefill) {
  if (!prefill) {
    b.fail('HIL-LIVE-10', 'not checked: the reload connect (HIL-CONN-05) never reached connected');
    return;
  }
  const { count, oldest, clock, readMs, shotMs, shot, filled } = prefill;
  const said =
    `${readMs} ms after '.dot.connected' the Control chart held ${count} samples, the oldest at t=${mm(oldest)} s ` +
    `of this connection (live clock ${mm(clock)} s; screenshot ${shot ? `at ${shotMs} ms: ${shot}` : 'failed'}); ` +
    `${filled.atMs} ms after it, ${filled.count} samples`;
  const preFilled = (oldest !== null && oldest < -0.05) || count > clock / 0.01 + 20;
  const problems = [];
  if (preFilled) problems.push('readings from before the connect are shown (the chart should start empty at each connection)');
  if (!(filled.count > 0 && filled.atMs <= 1000)) problems.push('the chart held no sample within 1 s of connecting');
  if (problems.length) b.fail('HIL-LIVE-10', `${problems.join('; ')}: ${said}`);
  else b.pass('HIL-LIVE-10', `${said}: empty at the connect, filling from it`);
}

/** HIL-CONN-08: Reconnect while the device is absent fails cleanly; once it is back, Reconnect works. */
async function absentDevice(H, page, errors) {
  await ensureConnected(page);
  await onControl(page);
  const errs0 = errors.length;
  await dropLink(page);
  await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
  await page.getByTestId('reconnect').waitFor({ timeout: DEVICE_WAIT_MS });
  const lost = (await app(page)).error;
  // The device is gone: the bridge cannot be reached.
  await setTap(page, { refuse: true });
  const before = await tapState(page);
  const mark = Date.now();
  await press(page.getByTestId('reconnect'));
  await waitUntil(
    async () => {
      const t = await tapState(page);
      const s = await app(page);
      return t.refused > before.refused && s.connection === 'disconnected' ? s : null;
    },
    { timeoutMs: 10_000, what: 'the Reconnect attempt to fail' },
  );
  await sleep(1000);
  const s = await app(page);
  const stays = await page.getByTestId('reconnect').isVisible();
  const crashed = await page.getByText(/MaD Control crashed|This screen hit an error/).count();
  await page.goto(`${APP_URL}#/connect`);
  const fault = (await page.locator('p.fault').allTextContents()).map((x) => x.trim()).filter(Boolean);
  const failed = (await logSince(page, mark)).filter((e) => e.tag === 'connect-failed').map((e) => e.msg);
  const problems = [];
  if (s.connection !== 'disconnected') problems.push(`the app reads '${s.connection}'`);
  if (!s.error) problems.push('no error shown');
  else if (!fault.some((f) => f.includes(s.error))) problems.push(`the Connect page does not show '${s.error}'`);
  if (!stays) problems.push('the Reconnect button went away');
  if (crashed) problems.push('a crash panel is showing');
  if (errors.length > errs0) problems.push(`page errors: ${errors.slice(errs0).join('; ')}`);
  // The device is back: Reconnect works.
  await setTap(page, { refuse: false });
  await H.clickReconnect(page);
  await awaitResponding(page);
  await H.assertOnControlPort(page);
  H.assert(problems.length === 0, problems.join('; '));
  return (
    `link dropped ('${lost}'), control bridge unreachable: Reconnect failed with '${s.error}' (log connect-failed: ` +
    `${failed.join('; ') || 'none'}), Disconnected, Reconnect button kept, no page error or crash panel; with the bridge ` +
    'reachable again Reconnect restored Responding on the control port'
  );
}

/** HIL-DIAG-01: a worker crash shows a disconnect, and Reconnect recovers on a fresh worker. */
async function workerCrash(H, page) {
  await ensureConnected(page);
  // The device-error toast is throttled to one per 5 s (useStore.ts): let any earlier one age out.
  const s0 = await app(page);
  const lastErr = Math.max(0, ...s0.notifications.filter((n) => n.Message.startsWith('Device error:')).map((n) => n.t));
  if (Date.now() - lastErr < 5500) await sleep(5500 - (Date.now() - lastErr));
  const workers = () =>
    page.evaluate(async () => (await import('/src/device/session.ts')).deviceClient.workerCreateCount);
  const before = await workers();
  const mark = Date.now();
  await page.evaluate(async () => {
    (await import('/src/device/session.ts')).deviceClient.simulateWorkerCrash('HIL-LINK injected crash');
  });
  await page.locator('.dot.disconnected').waitFor({ timeout: 5000 });
  await sleep(500);
  const s = await app(page);
  const notes = s.notifications.filter((n) => n.t >= mark);
  const toast = notes.find((n) => n.Message === 'Device error: worker: HIL-LINK injected crash');
  const entries = await logSince(page, mark);
  const why = entries.find((e) => e.tag === 'disconnected' && String(e.msg ?? '').startsWith('worker crashed: HIL-LINK injected crash'));
  const stays = await page.getByTestId('reconnect').isVisible();
  const problems = [];
  if (!toast) problems.push(`no 'Device error: worker: …' toast (toasts: ${notes.map((n) => `${n.Type} ${n.Message}`).join(' | ') || 'none'})`);
  if (!why) {
    const got = entries.filter((e) => e.tag === 'disconnected').map((e) => e.msg);
    problems.push(`the disconnect reason is not 'worker crashed…' (logged: ${got.join(' | ') || 'none'})`);
  }
  if (!stays) problems.push('no Reconnect button');
  await H.clickReconnect(page);
  await awaitResponding(page);
  const after = await workers();
  if (!(after > before)) problems.push(`Reconnect did not start a fresh worker (workers created ${before} → ${after})`);
  H.assert(problems.length === 0, problems.join('; '));
  return (
    `deviceClient.simulateWorkerCrash: toast '${toast.Type} ${toast.Message}', disconnected with reason '${why.msg}', ` +
    `Reconnect kept; Reconnect built worker #${after} (was #${before}) and Responding returned`
  );
}

async function linkLifecycle(H) {
  const ids = ['HIL-CONN-03', 'HIL-LINK-05', 'HIL-CONN-04', 'HIL-CONN-09', 'HIL-CONN-05', 'HIL-LIVE-10', 'HIL-CONN-08', 'HIL-DIAG-01'];
  await scenario(H, 'HIL-LINK', ids, async (b, page, errors, ctx) => {
    await page.goto(`${APP_URL}#/connect`);
    await markAppLog(page, 'scenario HIL-LINK');
    await b.check('HIL-CONN-03', () => doubleClickConnect(H, page));
    await b.check('HIL-LINK-05', () => connectKeepsState(H, page));
    await b.check('HIL-CONN-04', () => cleanDisconnect(H, page, ctx));
    await b.check('HIL-CONN-09', () => heldPort(H, page, ctx));
    let prefill = null;
    await b.check('HIL-CONN-05', async () => {
      const r = await reloadReconnects(H, page);
      ({ prefill } = r);
      return r.note;
    });
    judgePrefill(b, prefill);
    await b.check('HIL-CONN-08', () => absentDevice(H, page, errors));
    await b.check('HIL-DIAG-01', () => workerCrash(H, page));
  });
}

// ════════════════════════════════════════════════════════════════════════════
// HIL-LINK-2: the P2 held in reset with USB up
// ════════════════════════════════════════════════════════════════════════════

async function resetHold(H) {
  await scenario(H, 'HIL-LINK-2', ['HIL-CONN-06', 'HIL-SAFE-17'], async (b, page, errors, ctx) => {
    await connectToSil(page);
    await onControl(page);
    await page.getByText('Fault: NONE').waitFor({ timeout: DEVICE_WAIT_MS });
    const t0 = Date.now();
    ctx.hold = await startJ1Hold();
    let notRespMs = null;
    while (Date.now() - t0 < 6000) {
      const text = (await page.getByTestId('responding').textContent().catch(() => '')) ?? '';
      if (/Not responding/.test(text)) {
        notRespMs = Date.now() - t0;
        break;
      }
      await sleep(50);
    }
    // The hold took: no sample arrives while it lasts.
    const s1 = await live(page);
    await sleep(1500);
    const s2 = await live(page);
    const connectedDuring = (await page.locator('.dot.connected').count()) === 1 && /^Connected/.test(await statusLabel(page));
    if (s2?.t !== s1?.t) {
      const released = await ctx.hold.stop();
      ctx.hold = null;
      const why = released.err ?? `samples kept arriving (live t ${mm(s1?.t)} → ${mm(s2?.t)} s) through ${released.pulses} J1 DTR pulses`;
      const need = 'a person must hold the P2-EVAL RESET button (or a relay must hold RESn low) while USB stays enumerated';
      b.blocked('HIL-CONN-06', `the J1 DTR pulse train did not hold the P2 in reset (${why}): ${need} — expected: 'Not responding' within about 2.5 s while the port stays Connected, 'Responding' after release`);
      b.blocked('HIL-SAFE-17', `the J1 DTR pulse train did not hold the P2 in reset (${why}): ${need}, then press STOP — expected: the ERROR toast 'Emergency stop sent — confirm the machine has stopped.' within about 3 s, not the WARN`);
      return;
    }

    await b.check('HIL-SAFE-17', async () => {
      const mark = Date.now();
      await press(page.getByTestId('estop'));
      const sent = 'Emergency stop sent — confirm the machine has stopped.';
      let toast = null;
      try {
        toast = await waitUntil(
          async () => (await app(page)).notifications.find((n) => n.t >= mark && n.Message === sent) ?? null,
          { timeoutMs: 6000, pollMs: 50, what: 'the STOP outcome toast' },
        );
      } catch {
        /* judged below */
      }
      const ms = toast ? toast.t - mark : null;
      const notes = (await app(page)).notifications.filter((n) => n.t >= mark);
      const warned = notes.find((n) => n.Message === 'Emergency stop — motion disabled.');
      const result = (await logSince(page, mark)).find((e) => e.tag === 'estop-result');
      // The page did not hang: it answers and navigates at once.
      const tEval = Date.now();
      await page.evaluate(() => 1);
      const evalMs = Date.now() - tEval;
      const tNav = Date.now();
      await page.goto(`${APP_URL}#/connect`);
      await page.getByRole('heading', { name: 'Connect', exact: true }).waitFor({ timeout: 3000 });
      await page.goto(`${APP_URL}#/control`);
      await page.getByRole('heading', { name: 'Control', exact: true }).waitFor({ timeout: 3000 });
      const navMs = Date.now() - tNav;
      const problems = [];
      if (!toast) problems.push(`no '${sent}' toast within 6 s (toasts: ${notes.map((n) => `${n.Type} ${n.Message}`).join(' | ') || 'none'})`);
      else if (toast.Type !== 'ERROR') problems.push(`the toast is ${toast.Type}, not ERROR`);
      else if (ms > 4000) problems.push(`the ERROR toast came ${ms} ms after STOP (want about 3 s)`);
      if (warned) problems.push("the WARN 'Emergency stop — motion disabled.' appeared: the board acknowledged");
      if (evalMs > 1000 || navMs > 4000) problems.push(`the page was slow to answer (${evalMs} ms) or navigate (${navMs} ms)`);
      H.assert(problems.length === 0, problems.join('; '));
      return (
        `P2 held in reset (${ctx.hold.pulses()}+ J1 DTR pulses, no sample for 1.5 s, control port Connected): STOP gave ` +
        `the ERROR '${toast.Message}' after ${ms} ms, no WARN; estop-result ${JSON.stringify(result?.data ?? null)}; ` +
        `page answered in ${evalMs} ms and navigated in ${navMs} ms`
      );
    });

    const released = await ctx.hold.stop();
    ctx.hold = null;
    const tRel = Date.now();
    let backMs = null;
    try {
      await awaitResponding(page);
      backMs = Date.now() - tRel;
    } catch {
      /* judged below */
    }
    let reopened = null;
    if (backMs === null) {
      // Is it the board or the app? Reopen the session on the same port.
      reopened = await H.reopenSession(page)
        .then(() => awaitResponding(page))
        .then(() => 'Responding after Disconnect + Connect', (err) => `still not after Disconnect + Connect (${err.message})`);
    }
    await onControl(page).catch(() => {});
    const motionAfter = await badge(page, 'Motion').catch(() => '');
    await b.check('HIL-CONN-06', async () => {
      const problems = [];
      if (notRespMs === null) problems.push("no 'Not responding' within 6 s of holding the P2 in reset");
      else if (notRespMs > 3000) problems.push(`'Not responding' came ${notRespMs} ms after the hold (want about 2.5 s)`);
      if (!connectedDuring) problems.push('the port did not stay Connected during the hold');
      if (backMs === null) problems.push(`no 'Responding' within ${DEVICE_WAIT_MS} ms of releasing the reset, the session left open (${reopened})`);
      H.assert(problems.length === 0, `${problems.join('; ')} [J1 log tail: ${JSON.stringify(released.text.slice(-200))}]`);
      return (
        `held in reset by ${released.pulses} J1 DTR pulses over ${released.ms} ms: 'Not responding' ${notRespMs} ms in, ` +
        `control port still 'Connected'; released: 'Responding' again after ${backMs} ms on the same session (rebooted: ${motionAfter || 'motion badge unread'}; ` +
        `${released.bootLines} boot line(s) on J1)`
      );
    });
  });
}

// ════════════════════════════════════════════════════════════════════════════
// HIL-LINK-3: the host goes silent, with no reset
// ════════════════════════════════════════════════════════════════════════════

/** HIL-LINK-04: a jog in flight when the host goes silent ends at its target, and nothing else starts. */
async function silentJog(H, page) {
  await H.prepareManualControl(page);
  const start = await live(page);
  await page.getByLabel('Jog (mm)').fill('20');
  await page.getByLabel('Speed (mm/s)').fill('2');
  const tPress = Date.now();
  await press(page.getByRole('button', { name: '+ Jog up' }));
  await waitUntil(
    async () => Date.now() - tPress >= 1000 && (await live(page)).machinePosition - start.machinePosition > 0.3,
    { timeoutMs: 6000, what: 'the 20 mm jog to be under way' },
  );
  const atPause = await live(page);
  const tPause = Date.now();
  await setTap(page, { paused: true });
  await sleep(3500);
  const respDuring = ((await page.getByTestId('responding').textContent()) ?? '').trim();
  await sleep(Math.max(0, tPause + 15_000 - Date.now()));
  const mid = await tapState(page);
  await setTap(page, { paused: false });
  const tResume = Date.now();
  await awaitResponding(page);
  await H.awaitRest(page);
  const end = await live(page);
  await sleep(3000);
  const later = await live(page);
  const target = start.machinePosition + 20;
  const moves = (await logSince(page, tPause)).filter((e) => e.tag === 'tx' && /MANUAL_MOVE|TEST_RUN/.test(String(e.msg)));
  const problems = [];
  if (!/Not responding/.test(respDuring)) problems.push(`the pause did not silence the link (badge '${respDuring}')`);
  if (Math.abs(end.machinePosition - target) > 0.05) {
    problems.push(`ended at ${mm(end.machinePosition)} mm, not the target ${mm(target)} mm`);
  }
  if (Math.abs(later.machinePosition - end.machinePosition) > 0.01 || Math.abs(later.machineSetpoint - target) > 0.05) {
    problems.push(
      `it moved on after the resume: ${mm(end.machinePosition)} → ${mm(later.machinePosition)} mm (target ${mm(later.machineSetpoint)})`,
    );
  }
  if (moves.length) problems.push(`the app sent ${moves.map((e) => e.msg).join(', ')} after the pause`);
  H.assert(problems.length === 0, problems.join('; '));
  return (
    `jog +20 mm at 2 mm/s from ${mm(start.machinePosition)}: host silent from ${mm(atPause.machinePosition)} mm (${tPause - tPress} ms ` +
    `after the press) for ${tResume - tPause} ms (badge '${respDuring}', ${mid.droppedTx} B of polls dropped), port open, no reset; ` +
    `after the resume it sat at ${mm(end.machinePosition)} mm (target ${mm(target)}), Machine Target ${mm(later.machineSetpoint)}, ` +
    'still 3 s later, and no move frame was sent'
  );
}

/** HIL-LINK-03: a test running when the host goes silent for 30 s. */
async function silentTest(H, page) {
  await chooseDataFolder(page);
  await awaitResponding(page);
  await onControl(page);
  const s0 = (await liveAvg(page)).samplePosition;
  H.assert(Number.isFinite(s0), 'HARNESS: no live Sample Position to place the profile from');
  await H.seedProfiles(page, {
    sample: SAMPLE,
    motion: { name: 'Silent20', moves: [lin(s0 + 10, 2), dwell(10_000), lin(s0, 2)] },
  });
  const start = await live(page);
  const name = await startRun(H, page, 'Silent20');
  await runner(page).getByText(`Test ${name} started.`).waitFor({ timeout: DEVICE_WAIT_MS });
  const tStarted = Date.now();
  await awaitSeenRunning(page);
  await sleep(Math.max(0, tStarted + 2000 - Date.now()));
  const atPause = await live(page);
  const tPause = Date.now();
  await setTap(page, { paused: true });
  await sleep(3500);
  const respDuring = ((await page.getByTestId('responding').textContent()) ?? '').trim();
  await sleep(Math.max(0, tPause + 30_000 - Date.now()));
  await setTap(page, { paused: false });
  const tResume = Date.now();
  await awaitResponding(page);
  const state = await waitUntil(
    async () => {
      const ms = (await app(page)).machineState;
      return ms && !ms.testRunning ? ms : null;
    },
    { timeoutMs: 5000, what: 'a state frame after the resume' },
  ).catch(() => null);
  const problems = [];
  if (!/Not responding/.test(respDuring)) problems.push(`the pause did not silence the link (badge '${respDuring}')`);
  await openHistory(page);
  const row = rowOf(page, name);
  const completed = await row
    .locator('.badge.completed')
    .waitFor({ timeout: 10_000 })
    .then(() => true, () => false);
  if (!completed) problems.push(`the run did not complete after the resume (row '${(await runFile(page, name, 'json'))?.status}')`);
  const rest = await live(page);
  const text = await downloadRun(page, name, H.RUN_WAIT_MS);
  keepCsv('HIL-LINK-3', name, text);
  const st = csvStats(parseCsv(text));
  await onControl(page);
  const badges = [await badge(page, 'Test'), await badge(page, 'Fault')];
  if (!state) problems.push('no state frame reported the test idle within 5 s of the resume');
  if (badges.join(',') !== 'Test: idle,Fault: NONE') problems.push(`badges read ${badges.join(', ')}`);
  if (!st) problems.push('the downloaded CSV has no samples');
  else {
    if (st.durS < 19.5) problems.push(`the recording is ${mm(st.durS, 2)} s long (the program is 20 s)`);
    if (Math.abs(st.max - st.min - 10) > 0.3) problems.push(`the recorded excursion is ${mm(st.max - st.min)} mm (want 10)`);
    if (Math.abs(st.last - st.first) > 0.1) problems.push(`the recording ends ${mm(st.last - st.first)} mm from where it started (want 0)`);
  }
  if (Math.abs(rest.machinePosition - start.machinePosition) > 0.05) {
    problems.push(`after the resume the machine sat at ${mm(rest.machinePosition)} mm, not its start ${mm(start.machinePosition)}`);
  }
  H.assert(problems.length === 0, problems.join('; '));
  return (
    `the machine did NOT stop when the host went silent (no host-link watchdog, by design: DeviceSession.worker.ts ` +
    `emergencyStop note); it ran the SD program to its end, bounded: ${name} (+10/-10 mm at 2 mm/s, 10 s dwell = 20 s), ` +
    `host silent from ${mm(atPause.machinePosition)} mm, 2 s in, for ${tResume - tPause} ms (badge '${respDuring}'); after the ` +
    `resume: ${badges.join(', ')}, row completed, machine at ${mm(rest.machinePosition)} mm (start ${mm(start.machinePosition)}); ` +
    `CSV ${st.rows} rows over ${mm(st.durS, 2)} s, excursion ${mm(st.max - st.min)} mm, ends ${mm(st.last - st.first, 4)} mm from its start`
  );
}

async function hostSilent(H) {
  await scenario(H, 'HIL-LINK-3', ['HIL-LINK-04', 'HIL-LINK-03'], async (b, page) => {
    await connectToSil(page);
    await b.check('HIL-LINK-04', () => silentJog(H, page));
    await b.check('HIL-LINK-03', () => silentTest(H, page));
  });
}

// ════════════════════════════════════════════════════════════════════════════
// HIL-LINK-4: link drops mid-upload; the stuck-run watchdog; Mark done/failed
// ════════════════════════════════════════════════════════════════════════════

/**
 * Press Run on the 6000-move Big profile and cut the link a dozen batches
 * into its upload (once 3 KB more has gone out of the ~48 KB program, long
 * before its TEST_RUN). Returns the run's name and what the log shows.
 */
async function startCutUpload(H, page) {
  await chooseRun(page, 'Big');
  // Armed the moment the store follows the new run: Run first reserves a
  // name the SD card does not hold, one WRITE_FILE_DOWNLOAD probe per number
  // (hundreds on a card full of earlier runs), so bytes counted from the
  // press would cut the link before the upload began.
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const prev = useStore.getState().run?.testName ?? null;
    const off = useStore.subscribe((st) => {
      if (st.run && st.run.testName !== prev) {
        off();
        window.__linkTap.dropAfterTx = window.__linkTap.txBytes + 3000;
      }
    });
  });
  const mark = Date.now();
  const { prevRunName } = await H.startRun(page);
  const got = await H.awaitRunName(page, prevRunName, { timeoutMs: 60_000 });
  if (!got.name) throw new Error(`the run of Big did not start: ${got.message}`);
  const name = got.name;
  await page.locator('.dot.disconnected').waitFor({ timeout: 20_000 });
  // The worker's log crosses to the page in 250 ms batches.
  await sleep(600);
  const tap1 = await tapState(page);
  const entries = await logSince(page, mark);
  const program = entries.find((e) => e.tag === 'test-program');
  const uploaded = entries.some((e) => e.tag === 'test-uploaded');
  const runSent = entries.some((e) => e.tag === 'tx' && /TEST_RUN/.test(String(e.msg)));
  if (!program || uploaded || runSent) {
    throw new Error(
      `HARNESS: the drop did not land mid-upload (program logged ${Boolean(program)}, uploaded ${uploaded}, ` +
        `TEST_RUN sent ${runSent}, cut at ${tap1.droppedAtTx} B)`,
    );
  }
  return {
    name,
    mark,
    cutAt: tap1.droppedAtTx,
    batches: entries.filter((e) => e.tag === 'tx' && /TEST_MOVE/.test(String(e.msg))).length,
    disconnectedMessage: await runnerMessage(page),
  };
}

/** Wait up to `timeoutMs` for run `name` to be recorded 'error'; its status and how long it took. */
async function awaitRunError(page, name, timeoutMs, since) {
  const status = await waitUntil(async () => ((await runFile(page, name, 'json'))?.status === 'error' ? 'error' : null), {
    timeoutMs,
    pollMs: 250,
    what: `${name} to be marked error`,
  }).catch(async () => (await runFile(page, name, 'json'))?.status ?? 'missing');
  return { status, ms: Date.now() - since };
}

/** HIL-LINK-06: a link drop mid-upload never leaves a stale program that runs later. */
async function uploadDrop(H, page, ctx) {
  const problems = [];
  const facts = [];
  // As the behaviour has it: cut mid-upload, and the operator reconnects at once.
  const a = await startCutUpload(H, page);
  await H.clickReconnect(page);
  await awaitResponding(page);
  const ra = await awaitRunError(page, a.name, 25_000, a.mark);
  await onControl(page);
  const button = ((await page.getByTestId('run-test').textContent()) ?? '').trim();
  const message = await runnerMessage(page);
  const logA = await logSince(page, a.mark);
  const keptA = keepLog('HIL-LINK-4', `upload-drop-${a.name}`, logA);
  const failedA = logA.find((e) => e.tag === 'test-failed' || e.tag === 'upload-aborted');
  const retriesA = logA.filter((e) => e.tag === 'upload-retry').length;
  if (ra.status === 'error') {
    facts.push(`${a.name} (cut at ${a.cutAt} B, ${a.batches} TEST_MOVE frames, no TEST_RUN; immediate Reconnect): 'error' after ${ra.ms} ms`);
  } else {
    problems.push(
      `BUG-35: ${a.name} cut mid-upload (at ${a.cutAt} B, ${a.batches} TEST_MOVE frames, no TEST_RUN) then an immediate Reconnect: ` +
        `still '${ra.status}' ${ra.ms} ms after the cut (expected 'error'); Run test reads '${button}', the runner '${message}' ` +
        `(at the drop: '${a.disconnectedMessage}'); the old worker logged ${retriesA} upload-retry and ` +
        `${failedA ? `${failedA.tag} '${failedA.msg}'` : 'no test-failed'} before it was replaced (log: ${keptA})`,
    );
    ctx.running.push(a.name);
  }
  // A short known profile runs only its own moves.
  await onControl(page);
  const s0 = (await liveAvg(page)).samplePosition;
  const p0 = (await liveAvg(page)).machinePosition;
  await H.seedProfiles(page, { sample: SAMPLE, motion: { name: 'Short5', moves: [lin(s0 + 5, 2), dwell(1000)] } });
  const short = await startRun(H, page, 'Short5');
  const said = await runner(page)
    .getByText(new RegExp(`Test ${short} (started|finished)`))
    .waitFor({ timeout: DEVICE_WAIT_MS })
    .then(() => 'started', async () => runnerMessage(page));
  // What the machine does: the live position and the polled state for 12 s.
  const seen = await page.evaluate(async (start) => {
    const { useStore } = await import('/src/store/useStore.ts');
    const t0 = performance.now();
    let max = 0;
    let running = false;
    while (performance.now() - t0 < 12_000) {
      const s = globalThis.__madLive?.latest();
      if (s && Number.isFinite(s.machinePosition)) max = Math.max(max, Math.abs(s.machinePosition - start));
      if (useStore.getState().machineState?.testRunning) running = true;
      await new Promise((r) => setTimeout(r, 20));
    }
    return { max, running, end: globalThis.__madLive?.latest()?.machinePosition ?? null };
  }, p0);
  const shortLog = (await logSince(page, a.mark)).filter((e) => e.tag === 'test-started' || e.tag === 'run-ended' || e.tag === 'notification');
  await openHistory(page);
  const done = await rowOf(page, short)
    .locator('.badge.completed')
    .waitFor({ timeout: 20_000 })
    .then(() => true, () => false);
  if (said !== 'started') problems.push(`${short} (+5 mm) did not start: the runner says '${said}'`);
  if (!seen.running || seen.max < 4.5) {
    problems.push(
      `BUG-2: ${short} (+5 mm at 2 mm/s) was ACKed and 'started' but the machine never ran it: testRunning ${seen.running ? 'seen' : 'never seen'}, ` +
        `the carriage moved ${mm(seen.max)} mm in 12 s (the cut upload left the GCODE channel open, so the next open is only latched)` +
        `${done ? `, yet its row was filed 'completed' (the 3 s grace for a run never seen running)` : ''}`,
    );
  }
  const text = done ? await downloadRun(page, short, H.RUN_WAIT_MS) : null;
  keepCsv('HIL-LINK-4', short, text);
  const st = text ? csvStats(parseCsv(text)) : null;
  if (!done) problems.push(`${short} (+5 mm) never completed (row '${(await runFile(page, short, 'json'))?.status}')`);
  else if (!st) problems.push(`${short}'s CSV has no samples`);
  else {
    const own = Math.abs(st.last - st.first - 5) <= 0.1 && Math.abs(st.max - st.min - 5) <= 0.2 && st.path <= 5.5 && st.durS <= 10;
    if (!own) {
      problems.push(
        `${short}'s downloaded recording is not its own: net ${mm(st.last - st.first)} mm, span ${mm(st.max - st.min)} mm, path ` +
          `${mm(st.path)} mm over ${mm(st.durS, 1)} s for a +5 mm, 3.5 s program` +
          (seen.max < 0.5 ? " — the machine never moved, so this is an older run's file under the same id (BUG-23)" : ' (other moves ran: BUG-3)'),
      );
    }
    facts.push(
      `then ${short} (+5 mm at 2 mm/s, 1 s dwell): machine moved ${mm(seen.max)} mm, testRunning ${seen.running ? 'seen' : 'never seen'}, ` +
        `log ${JSON.stringify(shortLog.map((e) => `${e.tag} ${e.msg ?? ''}`.trim()))}; CSV net ${mm(st.last - st.first)} mm, span ` +
        `${mm(st.max - st.min)} mm, path ${mm(st.path)} mm, ${mm(st.durS, 2)} s recorded`,
    );
  }
  H.assert(problems.length === 0, `${problems.join('; ')} || ${facts.join('; ')}`);
  return facts.join('; ');
}

const watchdogText = (name) =>
  new RegExp(
    `^${name} has run ~\\d+s \\(expected ~\\d+s\\)\\. The firmware may be stuck — you can mark the run done or failed in History\\.$`,
  );

/**
 * HIL-TEST-23: a run whose completion never comes, the operator staying on
 * Control. The dependable stuck run is BUG-24: the app's TEST_RUN goes out
 * naming a program that was never uploaded (`ghostRun`), and the machine
 * sits in RUNNING with nothing moving. Leaves that run stuck for HIL-HIST-01
 * (returns its name); motion off ends it.
 */
async function stuckWatchdog(H, b, page) {
  await onControl(page);
  const s0 = (await liveAvg(page)).samplePosition;
  await H.seedProfiles(page, { sample: SAMPLE, motion: { name: 'Stuck5', moves: [lin(s0 + 5, 2)] } });
  const ghost = `G${Date.now().toString(36).slice(-5).toUpperCase()}`;
  await chooseRun(page, 'Stuck5');
  await setTap(page, { ghostRun: ghost });
  const { prevRunName } = await H.startRun(page);
  const tStarted = Date.now();
  const got = await H.awaitRunName(page, prevRunName, { timeoutMs: 60_000 });
  if (!got.name) throw new Error(`the run of Stuck5 did not start: ${got.message}`);
  const name = got.name;
  const startedSaid = await runner(page).getByText(`Test ${name} started.`).waitFor({ timeout: DEVICE_WAIT_MS }).then(() => true, () => false);
  const tap = await tapState(page);
  // Is the machine stuck in RUNNING (BUG-24)?
  const running = await waitUntil(async () => ((await app(page)).machineState?.testRunning ? true : null), {
    timeoutMs: 4000,
    what: 'the machine to report the test running',
  }).catch(() => false);
  if (!running || !startedSaid || tap.ghosted.length !== 1) {
    await motionOff(page);
    b.blocked(
      'HIL-TEST-23',
      `the stuck run could not be made: TEST_RUN rewritten ${tap.ghosted.length}x (${JSON.stringify(tap.ghosted)}), runner ` +
        `'${await runnerMessage(page)}', machine ${running ? 'running' : 'not running'} (BUG-24 did not reproduce) — a person ` +
        'or a firmware hang must keep a run from completing while the runner stays on Control; expected: after ' +
        "max(30 s, 2× expected + 15 s) the runner says '<name> has run ~Ns (expected ~Ms). The firmware may be stuck — you can mark the run done or failed in History.'",
    );
    return null;
  }
  const pos0 = (await liveAvg(page)).machinePosition;
  // The watchdog: max(30 s, 2 × ~2.5 s + 15 s) = 30 s after the start.
  const loc = runner(page).getByText(watchdogText(name));
  const seen = await loc
    .waitFor({ timeout: Math.max(1000, tStarted + 36_000 - Date.now()) })
    .then(async () => ({ text: ((await loc.textContent()) ?? '').trim(), atMs: Date.now() - tStarted }), () => null);
  const moved = (await liveAvg(page)).machinePosition - pos0;
  // A reconnect must not clear it (completion needs a real idle frame).
  await dropLink(page);
  await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
  const whileDown = await runnerMessage(page);
  await H.clickReconnect(page);
  await awaitResponding(page);
  await onControl(page);
  await sleep(2500);
  const afterReconnect = await runnerMessage(page);
  const stillRunning = Boolean((await app(page)).machineState?.testRunning);
  const kept = watchdogText(name).test(afterReconnect);
  const problems = [];
  if (!seen) problems.push(`no stuck-run message 36 s after ${name} started on a machine stuck in RUNNING (runner '${await runnerMessage(page)}')`);
  else if (seen.atMs < 29_000 || seen.atMs > 33_000) problems.push(`the stuck-run message came ${seen.atMs} ms after the start (want ~30 s)`);
  if (!kept) {
    problems.push(
      `after a link drop and Reconnect (the machine still ${stillRunning ? 'RUNNING' : 'idle'}) the runner reads '${afterReconnect}' ` +
        `(while disconnected: '${whileDown}'): the message is gone. NEW BUG (runner unmounted while disconnected): Control ` +
        'renders only "Connect a device to see live data." while disconnected (Control.tsx), so TestRunner unmounts and drops ' +
        'its activeTestName and watchdog timer (TestRunner.tsx clearWatchdog on unmount); the remounted runner tracks nothing',
    );
  }
  const facts = `${name} (Stuck5, +5 mm, ~2.5 s expected) started under program '${ghost}' that was never uploaded (BUG-24: ` +
    `the machine reported RUNNING, ${mm(moved)} mm moved): ${seen ? `'${seen.text}' at ${seen.atMs} ms` : 'no message'}; after a drop + ` +
    `Reconnect: '${afterReconnect}'`;
  if (problems.length) b.fail('HIL-TEST-23', `${problems.join('; ')} [${facts}]`);
  else b.pass('HIL-TEST-23', facts);
  return name;
}

/**
 * HIL-HIST-01: Mark done and Mark failed resolve a stuck run; a missing record
 * says so. The stuck run is HIL-TEST-23's when it could make one (BUG-24);
 * otherwise (BUG-24 no longer reproduces) the 'running' rows are seeded the
 * way the runner creates a run (dataStore.createTestRun) on an idle machine
 * no session follows: the store completes stale runs once per connection, at
 * its first idle state frame, which has long passed, so they stay 'running'.
 */
async function markStuck(H, page, ctx, stuck) {
  const seeded = !stuck;
  if (seeded) {
    const st = await app(page);
    H.assert(
      st.machineState && !st.machineState.testRunning && !['starting', 'running'].includes(st.run?.phase),
      `HARNESS: no idle, unfollowed machine to seed stuck rows on (machine ${JSON.stringify(st.machineState)}, run ${JSON.stringify(st.run)})`,
    );
  }
  // While the machine reports RUNNING no stale run is completed, so every
  // 'running' row stays running. The rows are created the way the runner
  // creates a run (dataStore.createTestRun), copies of the stuck one (or of
  // the newest run, when there is no stuck one).
  const extra = await page.evaluate(async ({ base, n }) => {
    const { dataStore } = await import('/src/storage/DataStore.ts');
    const newest = (await dataStore.getTestRunIndex())[0]?.testName ?? null;
    const src = await dataStore.getTestRun(base ?? newest);
    if (!src) return null;
    const names = [];
    for (let i = 0; i < n; i += 1) {
      const testName = await dataStore.nextTestName();
      await dataStore.createTestRun({ ...src, id: crypto.randomUUID(), testName, status: 'running', startedAt: new Date().toISOString() });
      names.push(testName);
    }
    return names;
  }, { base: stuck ?? null, n: seeded ? 3 : 2 });
  H.assert(extra, 'HARNESS: no run record to copy for the stuck rows');
  const [done, missing] = extra;
  const failed = stuck || extra[2];
  await openHistory(page);
  await press(page.getByRole('button', { name: 'Refresh' }));
  await rowOf(page, done).waitFor({ timeout: DEVICE_WAIT_MS });
  const rows = await page.locator('tbody tr').evaluateAll((trs) =>
    trs.map((tr) => ({
      name: tr.cells[0]?.textContent?.trim(),
      status: tr.querySelector('.badge')?.textContent?.trim(),
      done: Boolean(tr.querySelector('[data-testid="mark-completed"]')),
      failed: Boolean(tr.querySelector('[data-testid="mark-error"]')),
    })),
  );
  const problems = [];
  const wrong = rows.filter((r) => (r.status === 'running' ? !(r.done && r.failed) : r.done || r.failed));
  if (wrong.length) problems.push(`buttons on the wrong rows: ${JSON.stringify(wrong)}`);
  const notRunning = [done, failed, missing].filter((n) => rows.find((r) => r.name === n)?.status !== 'running');
  H.assert(notRunning.length === 0, `HARNESS: ${notRunning.join(', ')} not 'running' (rows ${JSON.stringify(rows)})`);
  const t0 = Date.now();
  await press(rowOf(page, done).getByTestId('mark-completed'));
  await rowOf(page, done).locator('.badge.completed').waitFor({ timeout: 5000 }).catch(() => {});
  const recDone = await runFile(page, done, 'json');
  if (recDone?.status !== 'completed' || !(Date.parse(recDone.completedAt) >= t0 - 1000)) {
    problems.push(`Mark done left ${done} as ${JSON.stringify({ status: recDone?.status, completedAt: recDone?.completedAt })}`);
  }
  await press(rowOf(page, failed).getByTestId('mark-error'));
  await rowOf(page, failed).locator('.badge.error').waitFor({ timeout: 5000 }).catch(() => {});
  const recFailed = await runFile(page, failed, 'json');
  if (recFailed?.status !== 'error') problems.push(`Mark failed left ${failed} '${recFailed?.status}'`);
  await removeRunRecord(page, missing);
  const mark = Date.now();
  await press(rowOf(page, missing).getByTestId('mark-completed'));
  const want = `Could not mark ${missing}: its run record is missing.`;
  const toast = await waitUntil(async () => (await app(page)).notifications.find((n) => n.t >= mark && n.Message === want) ?? null, {
    timeoutMs: 5000,
    what: `the '${want}' toast`,
  }).catch(() => null);
  if (!toast) problems.push(`no '${want}' toast`);
  // The stuck test ends with motion off; the run the operator marked failed stays failed.
  if (!seeded) {
    await motionOff(page);
    await waitUntil(async () => ((await app(page)).machineState?.testRunning === false ? true : null), {
      timeoutMs: 8000,
      what: 'the stuck test to end on motion off',
    }).catch(() => {});
  }
  await sleep(2500);
  const failedLater = (await runFile(page, failed, 'json'))?.status;
  if (failedLater !== 'error') {
    problems.push(
      `NEW BUG (a run marked failed is re-filed 'completed'): ${failed}, marked failed${seeded ? '' : ' while the machine still ran it'}, became ` +
        `'${failedLater}'${seeded ? ' 2.5 s later' : ' once motion off ended the test with "Test aborted: motion disabled"'}: ` +
        'markRunCompleted (useStore.ts advanceRunTracking → storage/markRunCompleted.ts) writes status completed whatever the record ' +
        'already says',
    );
  }
  H.assert(problems.length === 0, problems.join('; '));
  return (
    `rows ${rows.map((r) => `${r.name}:${r.status}${r.done ? '+marks' : ''}`).join(', ')} (Mark done/failed only on running rows; ` +
    (seeded
      ? `${done}, ${failed} and ${missing} were created 'running' with dataStore.createTestRun on an idle machine no session follows); `
      : `${failed} is a run the machine held in RUNNING, BUG-24, ${done} and ${missing} were created beside it with dataStore.createTestRun); `) +
    `Mark done → ${done} 'completed' at ${recDone.completedAt}; Mark failed → ${failed} 'error', still 'error' after the ` +
    `test ended; ${missing} with its json deleted → '${toast.Message}'`
  );
}

async function stuckRuns(H) {
  await scenario(H, 'HIL-LINK-4', ['HIL-LINK-06', 'HIL-TEST-23', 'HIL-HIST-01'], async (b, page, errors, ctx) => {
    await connectToSil(page);
    await chooseDataFolder(page);
    await awaitResponding(page);
    await onControl(page);
    const s0 = (await liveAvg(page)).samplePosition;
    H.assert(Number.isFinite(s0), 'HARNESS: no live Sample Position to place the profiles from');
    // Big: 6000 moves alternating 0.5 mm up and back (~48 KB to upload; it would wiggle in place if it ever ran).
    await H.seedProfiles(page, {
      sample: SAMPLE,
      motion: { name: 'Big', sets: [{ name: 'Wiggle', executions: 3000, moves: [lin(s0 + 0.5, 5), lin(s0, 5)] }] },
    });
    await b.check('HIL-LINK-06', () => uploadDrop(H, page, ctx));
    // A clean machine for the stuck run: what LINK-06 left in the SD channels
    // (BUG-2) would otherwise decide it, and a start into a busy machine can
    // hang the protocol cog (BUG-1).
    await motionOff(page);
    await H.reboot(page);
    const stuck = await stuckWatchdog(H, b, page);
    await b.check('HIL-HIST-01', () => markStuck(H, page, ctx, stuck));
  });
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  return [
    {
      id: 'HIL-LINK',
      name: 'Connect twice, connect keeps the machine (the reboot resets it), clean disconnect, reload, a held port, an absent device, a worker crash',
      run: () => linkLifecycle(H),
    },
    {
      id: 'HIL-LINK-2',
      name: 'The P2 held in reset (J1 DTR pulses) with USB up: Not responding, and STOP warns the operator',
      opensProgrammingPort: true,
      run: () => resetHold(H),
    },
    {
      id: 'HIL-LINK-3',
      name: 'The host goes silent mid-jog and mid-test, with no reset',
      run: () => hostSilent(H),
    },
    {
      id: 'HIL-LINK-4',
      name: 'The link drops mid-upload: error runs, the stuck-run watchdog, Mark done and Mark failed',
      run: () => stuckRuns(H),
    },
  ];
}
