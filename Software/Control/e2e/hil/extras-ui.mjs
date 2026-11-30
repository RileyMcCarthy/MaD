/* global window, document, navigator, localStorage, setTimeout, MutationObserver, DOMException, getComputedStyle, crypto, process, console, fetch, URL */
/**
 * HIL-EXTRAS-UI: UI behaviours a completeness critic found missing
 * (e2e/hil/behaviours.json, `from: critic`), on the real machine.
 *
 *   HIL-EXTRAS-UI    STOP from the keyboard on every screen, over the G-code
 *                    preview and on Control mid-jog (SAFE-30); Machine Setpoint
 *                    and Machine Target after that STOP (LIVE-12); the Control
 *                    readouts while the board does not answer (LIVE-11); both
 *                    motor calibration routines when their panel unmounts, and
 *                    the check when the link drops (CAL-10).
 *   HIL-EXTRAS-UI-2  a second tab while the first is connected (CONN-11);
 *                    Download data on firmware the app cannot drive (COMPAT-15).
 *   HIL-EXTRAS-UI-3  the built app (service worker) offline: load, connect,
 *                    jog, run a test, the cached recommended firmware (SET-08).
 *
 * What main (#344, protocol 4, two ports) changed here, read from the source:
 *   - Live is Control (#/control; App.tsx NAV), with six readouts: Machine
 *     Setpoint is the trajectory (machineCommanded), Machine Target the
 *     move's end (Control.tsx:117-124);
 *   - New test is on Control, before the charts (Control.tsx:236); the
 *     G-code preview there is a Modal (Tab stays inside it, BUG-29);
 *   - Motor calibration is two routines: 'Run check' (5 mm each way at 1
 *     mm/s, open loop) and 'Run motion calibration' (19 closed-loop jogs,
 *     unlocked by a passed check), held in component state
 *     (MotorCalibrationPanel.tsx:130-232), shown only while connected
 *     (Config.tsx:127);
 *   - a connect is not a reboot (the control port has no reset line), so
 *     HIL-EXTRAS-UI reboots once (H.reboot, the protocol's reboot command) to
 *     start from rest at 0 with no abandoned target;
 *   - the bench bridge queues a second client until the first lets go
 *     (tools/hw-ws-bridge.mjs:23), where Chrome refuses a port another tab
 *     holds: tab B's ports refuse open() as Chrome does (see below).
 *
 * The bench (verify, don't assume): a P2-EVAL on the bench build of main
 * (protocol on P53/P55 through the FTDI at 0403:6001, bridged by
 * tools/hw-ws-bridge.mjs; J1 at 0403:6015 resets the P2 when opened). A bare
 * stepper on a 2400 count/rev encoder (1 mm = 1 rev, no carriage, no
 * endstops) and a load cell reading about -1.18 N at rest.
 *
 * What the bench cannot do by itself is made without a person:
 *   - "the board stops answering" (LIVE-11): the page's socket to the control
 *     bridge keeps its control frames but drops the board's bytes for a few
 *     seconds, which is what the app sees while the P2 is held in reset;
 *   - "firmware on another protocol" (COMPAT-15): the app's device-info read
 *     answers null, which is what v0.14 (a NACK) gives it, so the verdict is
 *     'firmware too old'; the guard under test is the app's own;
 *   - "a second tab's open fails" (CONN-11): Chrome refuses to open a port
 *     another tab holds ("Failed to open serial port.", NetworkError). The
 *     bench bridge cannot: it queues the second client until the first closes,
 *     which would hand tab A's port to tab B. So tab B's fake ports refuse
 *     open() as Chrome does and never dial a bridge; every attempt is counted;
 *   - "no network" (SET-08): the built bundle is served from a server this
 *     scenario starts and then closes, so the app's origin is gone while the
 *     bridges (the stand-in for the USB cables) stay up. No firmware release
 *     speaks protocol 4 yet (the dev server's manifest lists none), so the
 *     bench's own image (E2E_HIL_FW_DIR/<E2E_HIL_FIRMWARE>.bin) is published
 *     beside the bundle as the recommended release, the way the Pages deploy
 *     publishes one (firmware/manifest.json + firmware/<name>-release.bin).
 *
 * Every move stays within 25 mm of where its scenario started, at <= 30 mm/s
 * (the motion calibration's own run, which the scenario stops); every
 * scenario turns motion off in a finally.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  newSilPage,
  connectToSil,
  press,
  enableMotion,
  dropLink,
  awaitResponding,
  waitPageTime,
  installFakeSerial,
  installOpfsDataDir,
  hilSerialArg,
  chromium,
  APP_URL,
  OPFS_DIR,
  DEVICE_WAIT_MS,
  shareAppModules,
} from '../fixtures.mjs';
import { calPanel, checkButton, motionButton, freshSettings, calResult, motionLock, RUN_TEXT } from './fw-cal-lib.mjs';
import { BenchStallError, clearStall, expectedOf, faultOf, logNow, setupJog, stallBlocked, stallSince } from './ui-jog.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CONTROL = resolve(HERE, '..', '..');
const REPO = resolve(CONTROL, '..', '..');
const ARTIFACTS = join(HERE, '..', 'artifacts');

const ROUTES = ['connect', 'control', 'profiles', 'create', 'runs', 'firmware', 'about', 'settings'];
const JOG_UP = '+ Jog up';
const ESTOP_WARN = 'Emergency stop — motion disabled.';
const MOVE_OPS = ['openLoopMove', 'manualMove'];
const READOUTS = ['Machine Force', 'Machine Position', 'Machine Setpoint', 'Machine Target', 'Sample Force', 'Sample Position'];
const RUN_WAIT_MS = 120_000;
const FORWARD = 'driving forward…';

// ── Small helpers ───────────────────────────────────────────────────────────

const hostSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const f3 = (n) => (Number.isFinite(n) ? n.toFixed(3) : String(n));
const errText = (err) => (err instanceof Error ? err.message : String(err));
const pageNow = (page) => page.evaluate(() => Date.now());
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Moves in main's format: absolute positions in Sample coordinates (legacyProfile.ts refuses the old one). */
const linear = (position, velocity) => ({ moveType: 'linear', moveParameters: { position, velocity, time: 0 } });
const sampleProfile = (serial) => ({
  serial, maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5,
});

/** Poll `probe` (host time) until it returns something truthy; throw naming `what` after `timeoutMs`. */
async function until(probe, timeoutMs, what, pollMs = 100) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeoutMs) {
    last = await probe();
    if (last) return last;
    await hostSleep(pollMs);
  }
  throw new Error(`${what} did not happen within ${timeoutMs} ms`);
}

/** Log entries since page time `t`. */
async function logSince(H, page, t) {
  return (await H.appLogEntries(page)).filter((e) => e.t >= t);
}
const opStarts = (entries, names) =>
  entries.filter((e) => e.cat === 'proto' && e.tag === 'op-start' && names.includes(String(e.msg)));
const tagged = (entries, cat, tag) => entries.filter((e) => e.cat === cat && e.tag === tag);

/** The store, as the screens render it (dev-server pages only). */
function storeView(page) {
  return page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const s = useStore.getState();
    return {
      connection: s.connection,
      responding: s.responding,
      error: s.error,
      canReconnect: s.canReconnect,
      machineState: s.machineState,
      firmwareCompat: s.firmwareCompat,
      notifications: s.notifications.map((n) => ({ id: n.id, Type: n.Type, Message: n.Message, t: n.t })),
    };
  });
}

/** Dismiss every toast, so none covers what the scenario presses or focuses next. */
async function clearToasts(page) {
  await page
    .evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      const st = useStore.getState();
      for (const n of st.notifications) st.dismissNotification(n.id);
    })
    .catch(() => {});
}

/** Motion off through the device client (dev-server pages), else STOP on screen. Best effort. */
async function motionOff(page) {
  try {
    if (!page || page.isClosed()) return;
    const viaClient = await Promise.race([
      page
        .evaluate(async () => {
          const { deviceClient } = await import('/src/device/session.ts');
          await deviceClient.setMotionEnabled(false);
          return true;
        })
        .catch(() => false),
      hostSleep(5000).then(() => false),
    ]);
    if (!viaClient && (await page.getByTestId('estop').count())) {
      await page.getByTestId('estop').click({ timeout: 3000 });
    }
  } catch {
    /* recovery must never mask the scenario's own failure */
  }
}

/** The newest live sample at full precision (`__madLive`). */
const liveSample = (page) => page.evaluate(() => globalThis.__madLive?.latest() ?? null);

/** Wait until the axis holds still for `stableMs` (from `__madLive`, so on any screen); its position. */
async function restAnywhere(page, { stillMm = 0.002, stableMs = 1000, timeoutMs = DEVICE_WAIT_MS } = {}) {
  const t0 = Date.now();
  let last = null;
  let since = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const p = (await liveSample(page))?.machinePosition;
    if (Number.isFinite(p) && last !== null && Math.abs(p - last) <= stillMm) {
      if (Date.now() - since >= stableMs) return p;
    } else {
      since = Date.now();
    }
    last = Number.isFinite(p) ? p : null;
    await hostSleep(200);
  }
  throw new Error(`the axis never held still for ${stableMs} ms within ${timeoutMs} ms (last ${last})`);
}

const fieldOf = (page, label) => page.locator('label.field', { hasText: label }).locator('input').first();
const setField = (page, label, value) => fieldOf(page, label).fill(String(value));

const navLink = (page, name) => page.locator('nav.nav a', { hasText: new RegExp(`^${esc(name)}$`) });

/** Press a sidebar link; answer 'Leave without saving' if the unsaved-changes guard asks. Returns whether it asked. */
async function sidebar(page, label) {
  await press(navLink(page, label));
  const leave = page.getByTestId('unsaved-leave');
  const asked = await leave.waitFor({ timeout: 800 }).then(() => true, () => false);
  if (asked) await press(leave);
  return asked;
}

function saveArtifact(name, data) {
  try {
    mkdirSync(ARTIFACTS, { recursive: true });
    writeFileSync(join(ARTIFACTS, `${name}.json`), JSON.stringify(data, null, 1));
  } catch {
    /* diagnostics must never fail a run */
  }
}

/**
 * A verdict book that gives every behaviour exactly one verdict: a second one
 * for the same id is a harness bug, and `finish` records FAIL for any
 * behaviour the scenario never reached, with why.
 */
function book(v, scenario, ids) {
  const done = new Set();
  const take = (id) => {
    if (!ids.includes(id)) throw new Error(`${scenario}: ${id} is not this scenario's`);
    if (done.has(id)) throw new Error(`${scenario}: ${id} already has a verdict`);
    done.add(id);
  };
  return {
    async check(id, fn) {
      take(id);
      return v.check(id, fn);
    },
    fail(id, note) {
      take(id);
      v.fail(id, note);
    },
    blocked(id, note) {
      take(id);
      v.blocked(id, note);
    },
    has: (id) => done.has(id),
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

// ── Keyboard ────────────────────────────────────────────────────────────────

/** Put the sequential-focus starting point at the top of the page, as a fresh load has it. */
async function focusTop(page) {
  await page.evaluate(() => {
    const el = document.querySelector('.sidebar .brand') ?? document.body;
    el.setAttribute('tabindex', '-1');
    el.focus();
    el.removeAttribute('tabindex');
    el.blur?.();
  });
}

/** Press `key` until the element with test id `testId` has focus; how many presses, or null. */
async function tabTo(page, testId, { key = 'Tab', max = 60 } = {}) {
  const seen = [];
  for (let i = 1; i <= max; i += 1) {
    await page.keyboard.press(key);
    const at = await page.evaluate(() => {
      const a = document.activeElement;
      if (!a || a === document.body) return 'body';
      return a.getAttribute('data-testid') || `${a.tagName.toLowerCase()}:${(a.textContent || a.getAttribute('aria-label') || '').trim().slice(0, 24)}`;
    });
    seen.push(at);
    if (at === testId) return { presses: i, seen };
  }
  return { presses: null, seen };
}

/** The STOP toasts and the store's STOP log entries since page time `t`. */
async function stopsSince(H, page, t) {
  const s = await storeView(page);
  const toasts = s.notifications.filter((n) => n.t >= t && /Emergency stop/.test(n.Message));
  const logged = tagged(await logSince(H, page, t), 'store', 'estop');
  return { toasts, logged: logged.length, motionEnabled: s.machineState?.motionEnabled ?? null };
}

// ── Control readouts ────────────────────────────────────────────────────────

/** Each Control readout as drawn: its text, classes and the styles a stale marker would change. */
function readoutsView(page) {
  return page.evaluate((labels) => {
    const out = {};
    for (const r of document.querySelectorAll('.readout')) {
      const label = r.querySelector('.label')?.textContent?.trim() ?? '';
      if (!labels.includes(label)) continue;
      const value = r.querySelector('.value');
      const cs = value ? getComputedStyle(value) : null;
      out[label] = {
        text: (value?.textContent ?? '').replace(/\s+/g, ' ').trim(),
        cls: `${r.className}|${value?.className ?? ''}`,
        style: cs ? `${cs.opacity}|${cs.color}|${getComputedStyle(r).opacity}|${cs.textDecorationLine}` : '',
        title: r.getAttribute('title') ?? '',
        stale: r.classList.contains('stale'),
        opacity: Number(getComputedStyle(r).opacity),
        describedBy: r.getAttribute('aria-describedby'),
      };
    }
    const panel = [...document.querySelectorAll('.panel')].find((p) => /Readouts/.test(p.querySelector('h2')?.textContent ?? ''));
    const note = document.querySelector('[data-testid="readouts-stale"]');
    return {
      readouts: out,
      panelText: (panel?.innerText ?? '').replace(/\s+/g, ' ').trim(),
      note: note ? { id: note.id, role: note.getAttribute('role'), text: (note.textContent ?? '').trim() } : null,
    };
  }, READOUTS);
}
const readoutMm = (view, label) => Number.parseFloat(view.readouts[label]?.text ?? '');

/**
 * Hold (or release) the board's bytes on the page's socket to the control
 * bridge. Control frames (the bridge's acks) still pass, so the app's writes
 * are not stalled: only the board's answers stop, as while the P2 is held in
 * reset.
 */
function holdRx(page, on) {
  return page.evaluate((hold) => {
    const ws = window.__silCurrentWs;
    if (!ws) return -1;
    if (!ws.__xuiHeld) {
      const deliver = ws.onmessage;
      ws.__xuiHeld = true;
      ws.onmessage = (e) => {
        if (window.__xuiHoldRx && typeof e.data !== 'string') {
          window.__xuiDropped = (window.__xuiDropped ?? 0) + (e.data.byteLength ?? 0);
          return;
        }
        deliver.call(ws, e);
      };
    }
    window.__xuiHoldRx = hold;
    return window.__xuiDropped ?? 0;
  }, on);
}

// ── Tab B's ports (CONN-11) ─────────────────────────────────────────────────

/**
 * Init script for tab B, after installFakeSerial: every port's open() rejects
 * the way Chrome's does for a port another tab holds ("Failed to open serial
 * port.", NetworkError), without dialing a bridge. Each attempt is counted
 * per role in `window.__xuiOpenAttempts`.
 */
function refuseOpenLikeChrome() {
  window.__xuiOpenAttempts = {};
  for (const [role, port] of Object.entries(window.__silPorts ?? {})) {
    window.__xuiOpenAttempts[role] = 0;
    port.open = async () => {
      window.__xuiOpenAttempts[role] += 1;
      throw new DOMException('Failed to open serial port.', 'NetworkError');
    };
  }
}

/** Init script: count every moment STOP or a connected dot is on screen. */
function watchStopAndDot() {
  window.__xuiEstopSeen = 0;
  window.__xuiConnectedSeen = 0;
  const check = () => {
    if (document.querySelector('[data-testid="estop"]')) window.__xuiEstopSeen += 1;
    if (document.querySelector('.dot.connected')) window.__xuiConnectedSeen += 1;
  };
  new MutationObserver(check).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
}

/** The control bridge's own log (E2E_HIL_BRIDGE_LOG, else the bench's .hil/logs/bridge-control.log), or null. */
function bridgeLogFile() {
  const named = process.env.E2E_HIL_BRIDGE_LOG;
  if (named) return existsSync(named) ? named : null;
  const bench = join(REPO, '.hil', 'logs', 'bridge-control.log');
  return existsSync(bench) ? bench : null;
}
function bridgeCounts(file) {
  if (!file) return null;
  const text = readFileSync(file, 'utf8');
  const n = (re) => (text.match(re) ?? []).length;
  return {
    connects: n(/client connected; opening serial/g),
    failed: n(/failed to open/g),
    closed: n(/client disconnected; serial closed/g),
  };
}

// ── A test run from Control ─────────────────────────────────────────────────

/** Run the selected profiles from Control (H.startRun answers the limit dialog) and wait for the runner's 'finished'. */
async function runToCompletion(H, page) {
  const runner = page.locator('.panel', { hasText: 'New test' });
  await H.startRun(page);
  const started = await until(async () => ((await runner.innerText()) ?? '').match(/Test (\d{6}) started\./), DEVICE_WAIT_MS, "the runner's 'started'");
  const name = started[1];
  const abortToast = page.locator('.toast').getByText(/Test aborted/i).first();
  const finished = runner.getByText(new RegExp(`Test ${name} finished\\.`)).waitFor({ timeout: RUN_WAIT_MS }).then(() => null);
  const aborted = abortToast.waitFor({ timeout: RUN_WAIT_MS }).then(
    async () => `the firmware ended the run early: ${((await abortToast.textContent()) ?? '').trim()}`,
    () => null,
  );
  const early = await Promise.race([finished, aborted]);
  if (early) throw new Error(early);
  await finished;
  return name;
}

/**
 * runToCompletion, once more when the run ended because SERVO_STALL latched
 * (seen on this bench without cause; see ui-jog.mjs): the stall is noted in
 * `notes`, cleared, and the same selection run again.
 */
async function runSetup(H, page, notes) {
  for (let attempt = 1; ; attempt += 1) {
    const t0 = await logNow(page);
    try {
      const name = await runToCompletion(H, page);
      await waitPageTime(page, 1200);
      if (await stallSince(H, page, t0)) throw new Error(`run ${name} ended with SERVO_STALL latched`);
      return name;
    } catch (err) {
      await waitPageTime(page, 1500);
      if (!(await stallSince(H, page, t0))) throw err;
      if (attempt > 1) throw new BenchStallError(`a set-up run ended with SERVO_STALL latched again (${errText(err)})`, notes);
      notes.push(`bench: a set-up run ended early with SERVO_STALL latched (${errText(err)}); cleared and run again`);
      console.log(`    · ${notes[notes.length - 1]}`);
      await clearStall(page);
    }
  }
}

/** The seeded profiles, picked in the New test panel on the screen already shown. */
async function pickSeeded(page) {
  const runner = page.locator('.panel', { hasText: 'New test' });
  const selects = runner.locator('select');
  await until(async () => (await selects.nth(0).locator('option').count()) > 1 && (await selects.nth(1).locator('option').count()) > 1, DEVICE_WAIT_MS, 'the seeded profiles to load');
  await selects.nth(0).selectOption({ index: 1 });
  await selects.nth(1).selectOption({ index: 1 });
}

// ── The built bundle (SET-08) ───────────────────────────────────────────────

/** Build the app (vite build, no network: MAD_FIRMWARE_RELEASE=off) into a temp folder, unless APP_DIST names a built one. */
function buildBundle() {
  if (process.env.APP_DIST) return { dir: resolve(process.env.APP_DIST), note: `APP_DIST ${process.env.APP_DIST}` };
  const dir = join(tmpdir(), 'mad-hil-extras-ui-bundle');
  const t0 = Date.now();
  execFileSync('npx', ['vite', 'build', '--outDir', dir, '--emptyOutDir', '--logLevel', 'warn'], {
    cwd: CONTROL,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 240_000,
    env: { ...process.env, MAD_COVERAGE: '', MAD_FIRMWARE_RELEASE: 'off' },
  });
  return { dir, note: `built in ${((Date.now() - t0) / 1000).toFixed(1)} s` };
}

/**
 * Publish the bench image beside the bundle as its recommended release, as
 * the Pages deploy publishes a release (src/firmware/release.ts): an entry in
 * firmware/manifest.json for this app's protocol, the image at
 * firmware/<version>-release.bin. Returns the entry, or { missing } when the
 * image is not on this host.
 */
function publishBenchRelease(dir) {
  const version = process.env.E2E_HIL_FIRMWARE || 'hil-2295820';
  const fwDir = process.env.E2E_HIL_FW_DIR || join(REPO, '.hil', 'fw');
  const image = join(fwDir, `${version}.bin`);
  if (!existsSync(image)) return { missing: image };
  const protocol = Number((readFileSync(join(CONTROL, 'src', 'protocol', 'generated', 'protoemb.ts'), 'utf8').match(/PROTOCOL_VERSION = (\d+)/) ?? [])[1]);
  const bytes = readFileSync(image);
  const path = `firmware/${version}-release.bin`;
  mkdirSync(join(dir, 'firmware'), { recursive: true });
  copyFileSync(image, join(dir, path));
  const entry = {
    tag: `firmware-v${version}`,
    version,
    assetName: `MaD-Firmware-${version}.bin`,
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    publishedAt: new Date().toISOString(),
    htmlUrl: 'https://example.invalid/mad/firmware',
    protocolVersion: protocol,
    path,
  };
  writeFileSync(join(dir, 'firmware', 'manifest.json'), JSON.stringify({ releases: [entry] }));
  return entry;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.map': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.bin': 'application/octet-stream',
};

/** Serve `dir` on 127.0.0.1 (a secure context) until `close()`, which also drops every open socket. */
async function serveDir(dir) {
  const root = resolve(dir);
  const sockets = new Set();
  const paths = [];
  const server = createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
      paths.push(path);
      const file = normalize(join(root, path === '/' ? 'index.html' : path));
      if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) {
        res.writeHead(404).end();
        return;
      }
      const body = await readFile(file);
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(body);
    } catch (e) {
      res.writeHead(500).end(String(e));
    }
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  let closed = false;
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    requests: () => paths.length,
    served: (p) => paths.filter((x) => x === p).length,
    close: () =>
      closed
        ? Promise.resolve()
        : new Promise((r) => {
            closed = true;
            for (const s of sockets) s.destroy();
            server.close(() => r());
          }),
  };
}

// ═════════════════════════════════════════════════════════════════════════════

export default function scenarios(H) {
  const { assert } = H;

  // ─────────────────────────── HIL-EXTRAS-UI ───────────────────────────
  const UI_IDS = ['HIL-SAFE-30', 'HIL-LIVE-12', 'HIL-LIVE-11', 'HIL-CAL-10'];

  const ui1 = {
    id: 'HIL-EXTRAS-UI',
    name: 'STOP from the keyboard on every screen and mid-jog; Machine Setpoint/Target after STOP; readouts while the board is silent; calibration left behind or cut off',
    async run() {
      const v = H.verdicts('HIL-EXTRAS-UI');
      const b = book(v, 'HIL-EXTRAS-UI', UI_IDS);
      const { browser, page, errors } = await newSilPage();
      let err = null;
      const trace = {};
      try {
        await connectToSil(page);
        // A connect is not a reboot: start from a booted machine (rest at 0, no abandoned target).
        const rb = await H.reboot(page);
        trace.reboot = { used: rb.used, ms: rb.ms, position: rb.position };

        // ── HIL-SAFE-30 (1/3): Tab to STOP from the top of every screen, fire it with Enter or Space ──
        const routes = [];
        for (const [i, r] of ROUTES.entries()) {
          await page.goto(`${APP_URL}#/${r}`);
          await page.getByTestId('estop').waitFor({ timeout: DEVICE_WAIT_MS });
          await waitPageTime(page, 400);
          await clearToasts(page);
          await focusTop(page);
          const key = i % 2 === 0 ? 'Enter' : 'Space';
          const t0 = await pageNow(page);
          const reach = await tabTo(page, 'estop');
          if (reach.presses === null) {
            routes.push({ r, key, presses: null, fired: false, path: reach.seen.slice(-10) });
            continue;
          }
          await page.keyboard.press(key);
          const fired = await until(async () => {
            const s = await stopsSince(H, page, t0);
            return s.toasts.some((n) => n.Message === ESTOP_WARN && n.Type === 'WARN') ? s : null;
          }, 5000, 'the STOP toast').catch(() => null);
          routes.push({ r, key, presses: reach.presses, fired: Boolean(fired) });
        }
        trace.routes = routes;
        console.log(`    [SAFE-30] routes ${JSON.stringify(routes)}`);

        // ── HIL-SAFE-30 (2/3): with the runner's G-code preview (a modal) open on Control ──
        await H.seedProfiles(page, {
          sample: sampleProfile('XUI-Sample'),
          motion: { name: 'XUI-Motion', moves: [linear(3, 1)] },
        });
        await H.selectSeeded(page);
        const modal = {};
        await press(page.locator('.panel', { hasText: 'New test' }).getByRole('button', { name: 'Preview G-code' }));
        const dialog = page.getByRole('dialog');
        await dialog.waitFor({ timeout: 5000 });
        const trapped = await tabTo(page, 'estop', { max: 25 });
        modal.tabReachesStop = trapped.presses;
        modal.tabPath = [...new Set(trapped.seen)].slice(0, 8);
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'detached', timeout: 3000 });
        const tEsc = await pageNow(page);
        const afterEsc = await tabTo(page, 'estop');
        modal.escThenTab = afterEsc.presses;
        if (afterEsc.presses !== null) {
          await page.keyboard.press('Space');
          modal.escFired = Boolean(
            await until(async () => ((await stopsSince(H, page, tEsc)).toasts.length ? true : null), 5000, 'the STOP toast').catch(() => null),
          );
        }
        // The mouse, for the record: a click on STOP while the preview is open.
        await clearToasts(page);
        await press(page.locator('.panel', { hasText: 'New test' }).getByRole('button', { name: 'Preview G-code' }));
        await dialog.waitFor({ timeout: 5000 });
        await page.getByTestId('estop').evaluate((el) => el.scrollIntoView({ block: 'center' }));
        const box2 = await page.getByTestId('estop').boundingBox();
        const at2 = { x: box2.x + box2.width / 2, y: box2.y + box2.height / 2 };
        modal.coveredBy = await page.evaluate(({ x, y }) => {
          const el = document.elementFromPoint(x, y);
          if (!el) return '(nothing at that point)';
          return el.closest('[data-testid="estop"]') ? '' : `${el.tagName.toLowerCase()}.${String(el.className).split(' ').join('.')}`;
        }, at2);
        const tMouse = await pageNow(page);
        await page.mouse.click(at2.x, at2.y);
        await waitPageTime(page, 1500);
        const mouse = await stopsSince(H, page, tMouse);
        modal.mouseClickFired = mouse.logged > 0;
        modal.modalOpenAfterClick = (await dialog.count()) > 0;
        if (modal.modalOpenAfterClick) await page.keyboard.press('Escape');
        trace.modal = modal;
        console.log(`    [SAFE-30] modal ${JSON.stringify(modal)}`);

        // ── HIL-SAFE-30 (3/3) + HIL-LIVE-12: a 20 mm jog at 2 mm/s on Control, STOPped from the keyboard after 2 s ──
        await H.prepareManualControl(page);
        await clearToasts(page);
        await setField(page, 'Jog (mm)', 20);
        await setField(page, 'Speed (mm/s)', 2);
        const before = await liveSample(page);
        // A relative jog moves the machine's target (Machine Target, __madLive machineSetpoint) by 20 mm.
        const target = before.machineSetpoint + 20;
        await press(page.getByRole('button', { name: JOG_UP, exact: true }));
        await until(async () => {
          const s = await liveSample(page);
          return s && Math.abs(s.machineSetpoint - target) < 0.05 ? s : null;
        }, 5000, 'the 20 mm jog to register');
        await waitPageTime(page, 2000);
        // A jog the bench's axis did not make (SERVO_STALL, see ui-jog.mjs) has nothing to STOP: those parts are blocked, not judged.
        const pKeys = (await liveSample(page)).machinePosition;
        const jogFault = await faultOf(page);
        const jogStalled = jogFault === 'SERVO_STALL' ? `the 20 mm jog at 2 mm/s latched SERVO_STALL ${f3(pKeys - before.machinePosition)} mm in, before STOP` : null;
        let jog = { stalled: jogStalled, from: before.machinePosition, target };
        let rest = NaN;
        let pStopAck = NaN;
        if (jogStalled) {
          console.log(`    · bench: ${jogStalled}`);
          await clearStall(page);
          await motionOff(page);
        } else {
          const tKeys = await pageNow(page);
          const jogReach = await tabTo(page, 'estop');
          let stopVia = 'keyboard';
          let tSpace = null;
          if (jogReach.presses !== null) {
            tSpace = await pageNow(page);
            await page.keyboard.press('Space');
          }
          const stopped = await until(async () => {
            const s = await storeView(page);
            return s.machineState && s.machineState.motionEnabled === false ? s : null;
          }, 3000, 'motion off after the keyboard STOP').catch(() => null);
          if (!stopped) {
            stopVia = 'mouse (the keyboard STOP did not stop it)';
            await press(page.getByTestId('estop'));
            await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
          }
          const tStopped = await pageNow(page);
          pStopAck = (await liveSample(page)).machinePosition;
          rest = await H.awaitRest(page);
          const liveStops = await stopsSince(H, page, tKeys);
          jog = {
            stalled: null,
            from: before.machinePosition,
            target,
            atKeys: pKeys,
            presses: jogReach.presses,
            path: jogReach.seen,
            stopVia,
            stopMs: tSpace === null ? null : tStopped - tSpace,
            atMotionOff: pStopAck,
            rest,
            toasts: liveStops.toasts.map((n) => `${n.Type}:${n.Message}`),
          };
        }
        trace.jog = jog;
        console.log(`    [SAFE-30/LIVE-12] jog ${JSON.stringify(jog)}`);

        const safeProblems = () => {
          const problems = [];
          const bad = routes.filter((r) => r.presses === null || !r.fired);
          if (bad.length) problems.push(`not reached or not fired from: ${bad.map((r) => `#/${r.r} (${r.presses === null ? `never focused; Tab went ${r.path.join(' → ')}` : `${r.presses} Tab + ${r.key} gave no STOP toast`})`).join(', ')}`);
          if (!jog.stalled) {
            if (!(jog.presses !== null && jog.stopVia === 'keyboard')) problems.push(`mid-jog on #/control: ${jog.stopVia}, ${jog.presses === null ? 'Tab never focused STOP' : `${jog.presses} Tab + Space`}`);
            if (!jog.toasts.some((t) => t === `WARN:${ESTOP_WARN}`)) problems.push(`mid-jog STOP toasts ${JSON.stringify(jog.toasts)}`);
            if (!(rest < target - 5)) problems.push(`the axis came to rest at ${f3(rest)} mm (target ${f3(target)}): the jog was not stopped`);
            if (!(rest - pStopAck < 0.5)) problems.push(`it went on ${f3(rest - pStopAck)} mm after motion went off`);
          }
          if (modal.tabReachesStop === null) {
            problems.push(
              `BUG-29: with the runner's G-code preview open, Tab stays inside the dialog (25 presses cycled ${modal.tabPath.join(' → ')}, never STOP); ` +
                `only Escape (closing it) then ${modal.escThenTab ?? 'no'} Tab + Space ${modal.escFired ? 'fired STOP' : 'fired nothing'}; ` +
                `a mouse click on STOP lands on ${modal.coveredBy || 'STOP itself'} and ${modal.mouseClickFired ? 'fired STOP' : `fired no STOP${modal.modalOpenAfterClick ? ' (the dialog stayed open)' : ', it only closed the dialog'}`} (styles.css .modal-overlay over the status bar)`,
            );
          }
          return problems;
        };
        if (jog.stalled && safeProblems().length === 0) {
          b.blocked('HIL-SAFE-30', stallBlocked(new Error(jog.stalled), `${expectedOf('HIL-SAFE-30')} [held without the mid-jog part: every screen ${routes.map((r) => `#/${r.r} ${r.presses} Tab+${r.key}`).join(', ')}]`));
        } else {
          await b.check('HIL-SAFE-30', async () => {
            const problems = safeProblems();
            if (jog.stalled) problems.push(`(the mid-jog part was not checked: bench, ${jog.stalled})`);
            assert(problems.length === 0, problems.join('; '));
            return (
              `every screen: ${routes.map((r) => `#/${r.r} ${r.presses} Tab+${r.key}`).join(', ')} → WARN '${ESTOP_WARN}'; ` +
              `mid-jog on Control (20 mm @ 2 mm/s, ${f3(pKeys - jog.from)} mm in): ${jog.presses} Tab + Space, motion off ${jog.stopMs} ms later, ` +
              `rest at ${f3(rest - jog.from)} mm; with the G-code preview open Tab reached STOP after ${modal.tabReachesStop} (no shortcut exists)`
            );
          });
        }

        // ── HIL-LIVE-12: Machine Setpoint (the trajectory) and Machine Target after that STOP ──
        if (jog.stalled) {
          b.blocked('HIL-LIVE-12', stallBlocked(new Error(jog.stalled), expectedOf('HIL-LIVE-12')));
        } else {
          await waitPageTime(page, 1000);
          const shown = [];
          for (let i = 0; i < 4; i += 1) {
            const s = await liveSample(page);
            const view = await readoutsView(page);
            shown.push({
              setpointShown: view.readouts['Machine Setpoint']?.text,
              targetShown: view.readouts['Machine Target']?.text,
              setpointMm: readoutMm(view, 'Machine Setpoint'),
              targetMm: readoutMm(view, 'Machine Target'),
              commanded: s.machineCommanded,
              target: s.machineSetpoint,
              position: s.machinePosition,
            });
            await waitPageTime(page, 750);
          }
          // And on the next Enable: does the axis go for the abandoned target?
          await enableMotion(page);
          const tEn = await pageNow(page);
          let maxMove = 0;
          while ((await pageNow(page)) - tEn < 1500) {
            const s = await liveSample(page);
            maxMove = Math.max(maxMove, Math.abs(s.machinePosition - rest));
            await waitPageTime(page, 100);
          }
          const reEnabled = await liveSample(page);
          await press(page.getByRole('button', { name: 'Disable motion' }));
          await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
          trace.setpoints = { afterStop: shown, reEnabled, maxMove };
          console.log(`    [LIVE-12] ${JSON.stringify(trace.setpoints)}`);
          await b.check('HIL-LIVE-12', async () => {
            const last = shown[shown.length - 1];
            const setpointFollows = Number.isFinite(last.setpointMm) && Math.abs(last.setpointMm - last.position) <= 0.05;
            const targetAbandoned = !Number.isFinite(last.targetMm) || /abandon|stopped|—/i.test(last.targetShown ?? '') || Math.abs(last.targetMm - last.position) <= 0.05;
            const problems = [];
            if (!setpointFollows) {
              problems.push(`Machine Setpoint (the trajectory) reads '${last.setpointShown}' while the axis rests at ${f3(last.position)} mm (__madLive machineCommanded ${f3(last.commanded)})`);
            }
            if (!targetAbandoned) {
              problems.push(
                `BUG-50: 3 s after STOP, Machine Target reads '${last.targetShown}' (__madLive machineSetpoint ${f3(last.target)}): it still shows the abandoned ` +
                  `+20 mm target (jog from ${f3(jog.from)} to ${f3(target)}) while the axis rests at ${f3(last.position)} mm, unmarked; after Enable motion again ` +
                  `it reads ${f3(reEnabled.machineSetpoint)} (axis moved ${f3(maxMove)} mm in 1.5 s) (dev_servo req.target is never reset on disable or stop)`,
              );
            }
            assert(problems.length === 0, `${problems.join('; ')}${setpointFollows ? ` [held: Machine Setpoint reads '${last.setpointShown}', the axis at ${f3(last.position)} mm]` : ''}`);
            return `Machine Setpoint '${last.setpointShown}' and Machine Target '${last.targetShown}' with the axis at ${f3(last.position)} mm`;
          });
        }

        // ── HIL-LIVE-11: the Control readouts while the board's bytes stop ──
        await page.goto(`${APP_URL}#/control`);
        await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
        const liveBefore = await readoutsView(page);
        const held = await holdRx(page, true);
        assert(held >= 0, 'HARNESS: the page has no socket to the bridge to hold');
        const tHold = await pageNow(page);
        let notResponding = null;
        const frames = [];
        try {
          notResponding = await until(async () => {
            const t = (await page.getByTestId('responding').textContent()) ?? '';
            return /Not responding/.test(t) ? (await pageNow(page)) - tHold : null;
          }, 8000, "'Not responding'");
          for (let i = 0; i < 10; i += 1) {
            frames.push(await readoutsView(page));
            await waitPageTime(page, 500);
          }
        } finally {
          const dropped = await holdRx(page, false);
          trace.rxDropped = dropped;
        }
        let recovered = 'answers again';
        try {
          await awaitResponding(page);
        } catch {
          recovered = 'did not answer again; reconnected';
          await dropLink(page);
          await H.clickReconnect(page);
          await awaitResponding(page);
        }
        // The readouts refresh four times a second: give the first fresh reading one refresh to show.
        await waitPageTime(page, 500);
        const liveAfter = await readoutsView(page);
        /** Readouts drawn as stale: greyed (class and opacity), pointing at the note. */
        const greyed = (f) =>
          READOUTS.filter((l) => {
            const r = f.readouts[l];
            return r && r.stale && r.opacity < 1 && f.note && r.describedBy === f.note.id;
          });
        const STALE_NOTE = /^Not responding: these are the last readings the machine sent, not live values\.$/;
        const marked = frames.map((f) => ({
          greyed: greyed(f).length,
          kept: READOUTS.filter((l) => f.readouts[l]?.text === frames[0].readouts[l]?.text).length,
          note: f.note?.role === 'status' && STALE_NOTE.test(f.note.text),
          texts: READOUTS.map((l) => f.readouts[l]?.text),
        }));
        const resumed = {
          normal: READOUTS.filter((l) => {
            const r = liveAfter.readouts[l];
            return r && !r.stale && r.opacity === 1 && !r.describedBy && r.cls === liveBefore.readouts[l]?.cls;
          }).length,
          noteEmpty: liveAfter.note?.text === '',
        };
        trace.live11 = { notRespondingAfterMs: notResponding, before: liveBefore, marked, after: liveAfter, resumed, recovered };
        console.log(`    [LIVE-11] Not responding after ${notResponding} ms; ${JSON.stringify(marked[marked.length - 1])}; resumed ${JSON.stringify(resumed)}; ${recovered}`);
        await b.check('HIL-LIVE-11', async () => {
          const n = READOUTS.length;
          const problems = [];
          const notGreyed = marked.filter((m) => m.greyed !== n);
          if (notGreyed.length) problems.push(`${notGreyed.length}/${marked.length} frames had only ${Math.min(...notGreyed.map((m) => m.greyed))}/${n} readouts greyed and pointing at the note`);
          if (marked.some((m) => m.kept !== n)) problems.push('a readout changed its value while no reading arrived');
          if (marked.some((m) => !m.note)) problems.push(`the status note read ${JSON.stringify(frames.find((f) => !STALE_NOTE.test(f.note?.text ?? ''))?.note ?? null)}`);
          if (resumed.normal !== n) problems.push(`after readings resumed only ${resumed.normal}/${n} readouts looked as before`);
          if (!resumed.noteEmpty) problems.push(`after readings resumed the note still read '${liveAfter.note?.text}'`);
          const last = marked[marked.length - 1];
          const what =
            `'Not responding' showed ${notResponding} ms after the board's bytes stopped; for the next 5 s (${marked.length} frames) ` +
            `${last?.greyed}/${n} readouts greyed with their last values (${READOUTS.map((l, i) => `${l} ${last?.texts[i]}`).join(', ')}) under the status note; ` +
            `after the bytes resumed (${recovered}) ${resumed.normal}/${n} readouts normal, note ${resumed.noteEmpty ? 'empty' : 'still shown'}`;
          assert(problems.length === 0, `${problems.join('; ')} — ${what}`);
          return what;
        });

        // ── HIL-CAL-10: both calibration routines left behind, and the check cut off ──
        /** After leaving Settings at `t`: the move commands sent, what Control said, and the axis, for `watchMs`. */
        const watchAway = async (t, pAt, watchMs) => {
          let shows = false;
          const track = [];
          const watchStart = Date.now();
          while (Date.now() - watchStart < watchMs) {
            const s = await liveSample(page);
            track.push(s.machinePosition);
            if (/calibrat|Drive and encoder|driving|taking up|Move \d+ of/i.test(await page.locator('main').innerText())) shows = true;
            await hostSleep(250);
          }
          const log = await logSince(H, page, t);
          return {
            moves: opStarts(log, MOVE_OPS).map((e) => `${e.msg} +${Math.round(e.t - t)} ms`),
            motionOffByApp: log.filter((e) => (e.cat === 'store' && e.tag === 'estop') || (e.cat === 'proto' && e.tag === 'op-start' && e.msg === 'setMotionEnabled')).length,
            span: [Math.min(...track) - pAt, Math.max(...track) - pAt],
            shows,
          };
        };
        /** Back on Settings: what the panel offers while the orphaned run may still go. */
        const backOnSettings = async () => {
          await sidebar(page, 'Settings');
          await checkButton(page).waitFor({ timeout: DEVICE_WAIT_MS });
          await waitPageTime(page, 300);
          return {
            check: ((await checkButton(page).textContent()) ?? '').trim(),
            checkEnabled: await checkButton(page).isEnabled(),
            motion: await motionLock(page),
            progress: /taking up|driving|Starting…|Move \d+ of/i.test(await calPanel(page).innerText()),
          };
        };
        const stopAndRest = async () => {
          const t = await pageNow(page);
          await press(page.getByTestId('estop'));
          await until(async () => ((await storeView(page)).machineState?.motionEnabled === false ? true : null), 5000, 'motion off after STOP');
          await restAnywhere(page);
          await waitPageTime(page, 1000);
          return { at: t, movesAfter: opStarts(await logSince(H, page, t), MOVE_OPS).length };
        };

        /** Control with motion on; a SERVO_STALL the bench latched earlier (ui-jog.mjs) is cleared first. */
        const readyForMotion = async () => {
          await page.goto(`${APP_URL}#/control`);
          await page.getByText(/Motion: (enabled|disabled)/).waitFor({ timeout: DEVICE_WAIT_MS });
          if ((await faultOf(page)) === 'SERVO_STALL') await clearStall(page);
          await H.prepareManualControl(page);
        };

        // (A) Leave Settings while the check drives forward.
        await readyForMotion();
        await freshSettings(page);
        await until(async () => (await checkButton(page).isEnabled()) && ((await checkButton(page).textContent()) ?? '').trim() === RUN_TEXT, DEVICE_WAIT_MS, "'Run check' to be offered");
        await press(checkButton(page));
        await until(async () => ((await checkButton(page).textContent().catch(() => '')) ?? '').trim() === FORWARD, 20_000, "the check's 'driving forward…'");
        const tNavA = await pageNow(page);
        const pNavA = (await liveSample(page)).machinePosition;
        await sidebar(page, 'Control');
        await page.getByText(/Motion: (enabled|disabled)/).waitFor({ timeout: DEVICE_WAIT_MS });
        const awayA = await watchAway(tNavA, pNavA, 12_000);
        const backA = await backOnSettings();
        const stopA = await stopAndRest();
        const calA = { ...awayA, back: backA, movesAfterStop: stopA.movesAfter };
        trace.calA = calA;
        console.log(`    [CAL-10] left Settings during the check: ${JSON.stringify(calA)}`);

        // (B) Leave Settings while the motion calibration runs (it unlocks only after a passed check, with
        // 5 mm of travel either side of the carriage): from 10 mm.
        await readyForMotion();
        const calStart = 10;
        const calBench = [];
        await setupJog(H, page, { mm: calStart - (await H.readoutNum(page, 'Machine Position')), speed: 5, fieldOf: (label) => fieldOf(page, label), notes: calBench });
        await freshSettings(page);
        await press(checkButton(page));
        await calResult(page).waitFor({ timeout: 90_000 });
        await until(async () => ((await checkButton(page).textContent()) ?? '').trim() === RUN_TEXT, 30_000, "'Run check' back after the check");
        const checkReport = ((await calResult(page).innerText()) ?? '').replace(/\s+/g, ' ').trim();
        const lock = await motionLock(page);
        let calB = { checkReport: checkReport.slice(0, 160), unlocked: lock.disabled === false, lock, bench: calBench };
        if (lock.disabled === false) {
          await press(motionButton(page));
          const going = await until(async () => /Move [2-9] of \d+…|Move 1\d of/.test(((await motionButton(page).textContent().catch(() => '')) ?? '')), 30_000, "the motion calibration's 'Move 2 of …'")
            .then(() => null, async (e) => `${errText(e)} (button '${((await motionButton(page).textContent().catch(() => '')) ?? '').trim()}', report '${((await calPanel(page).getByTestId('motion-result').textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)}')`);
          if (going) {
            // Seen on this bench when the axis latched SERVO_STALL (ui-jog.mjs): the routine stopped itself.
            calB = { ...calB, notRun: going };
            await sidebar(page, 'Control');
            await page.getByText(/Motion: (enabled|disabled)/).waitFor({ timeout: DEVICE_WAIT_MS });
            calB.fault = await faultOf(page);
            if (calB.fault === 'SERVO_STALL') await clearStall(page);
            await motionOff(page);
          }
        }
        if (lock.disabled === false && !calB.notRun) {
          const tNavB = await pageNow(page);
          const pNavB = (await liveSample(page)).machinePosition;
          await sidebar(page, 'Control');
          await page.getByText(/Motion: (enabled|disabled)/).waitFor({ timeout: DEVICE_WAIT_MS });
          const awayB = await watchAway(tNavB, pNavB, 8000);
          const backB = await backOnSettings();
          const stopB = await stopAndRest();
          calB = { ...calB, ...awayB, back: backB, movesAfterStop: stopB.movesAfter };
        } else if (!calB.notRun) {
          await motionOff(page);
        }
        trace.calB = calB;
        console.log(`    [CAL-10] left Settings during the motion calibration: ${JSON.stringify(calB)}`);

        // (C) The link drops while the check drives forward.
        let calC;
        try {
          await readyForMotion();
          await freshSettings(page);
          await press(checkButton(page));
          await until(async () => ((await checkButton(page).textContent().catch(() => '')) ?? '').trim() === FORWARD, 20_000, "the check's 'driving forward…'");
          const tDrop = await pageNow(page);
          await dropLink(page);
          await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
          await waitPageTime(page, 2000);
          await H.clickReconnect(page);
          await awaitResponding(page);
          const tBack = await pageNow(page);
          await waitPageTime(page, 6000);
          const dropLog = await logSince(H, page, tDrop);
          const st = await storeView(page);
          calC = {
            movesAfterDrop: opStarts(dropLog, MOVE_OPS).map((e) => `${e.msg} +${Math.round(e.t - tDrop)} ms`),
            movesAfterReconnect: opStarts(dropLog, MOVE_OPS).filter((e) => e.t >= tBack).length,
            motionAfterReconnect: st.machineState?.motionEnabled ?? null,
            settings: ((await checkButton(page).textContent({ timeout: 5000 }).catch(() => '(panel not shown)')) ?? '').trim(),
          };
        } catch (e) {
          calC = { notRun: `${errText(e)} (fault ${await faultOf(page).catch(() => null)})` };
        }
        await motionOff(page);
        trace.calC = calC;
        console.log(`    [CAL-10] link dropped during the check: ${JSON.stringify(calC)}`);

        const calProblems = [];
        const calNotes = [];
        const left = (x, what) => {
          const stopped = x.moves.length === 0 && x.motionOffByApp > 0;
          const visible = x.shows || x.back.progress;
          if (!(stopped || visible)) {
            calProblems.push(
              `BUG-36: after leaving Settings during ${what} it went on unseen: ${x.moves.length} more move command(s) (${x.moves.slice(0, 6).join(', ') || 'none'}${x.moves.length > 6 ? ', …' : ''}) ` +
                `and ${x.motionOffByApp} motion-off from the app; while watched the axis ranged ${f3(x.span[0])}..${f3(x.span[1])} mm from where it was when Settings was left; ` +
                `nothing on Control said so; back on Settings the panel offered '${x.back.check}' (${x.back.checkEnabled ? 'enabled' : 'disabled'}) and ` +
                `'${x.back.motion.text}' (${x.back.motion.disabled ? `locked: "${x.back.motion.hint}"` : 'enabled'}) with no progress; STOP ended it (${x.movesAfterStop} moves after STOP)`,
            );
          }
        };
        left(calA, "the check's 'driving forward…'");
        if (calB.unlocked && !calB.notRun) left(calB, 'the motion calibration');
        else if (calB.notRun) calNotes.push(`the motion calibration half was not checked: it stopped by itself on the bench (${calB.notRun}; fault ${calB.fault})`);
        else calNotes.push(`the motion calibration half was not checked: the check on this bench reported "${calB.checkReport}" and left it ${JSON.stringify(calB.lock)}`);
        if (calC.notRun) calNotes.push(`the link-drop half was not checked: ${calC.notRun}`);
        const dropOk = !calC.notRun && calC.movesAfterDrop.length === 0;
        if (!calC.notRun && !dropOk) calProblems.push(`with the link dropped during the check: move commands after the drop ${JSON.stringify(calC.movesAfterDrop)} (${calC.movesAfterReconnect} after Reconnect), motion ${calC.motionAfterReconnect} after Reconnect`);
        const dropHeld = dropOk ? `with the link dropped the check stops (no move command after the drop or Reconnect; motion ${calC.motionAfterReconnect} after Reconnect; Settings offers '${calC.settings}')` : '';
        if (calProblems.length) {
          b.fail('HIL-CAL-10', `${calProblems.join('; ')}${calNotes.length ? ` (${calNotes.join('; ')})` : ''}${dropHeld ? ` [held: ${dropHeld}]` : ''}`);
        } else if (calNotes.length) {
          const held = `[held: leaving during the check stopped it or showed its progress${dropHeld ? `; ${dropHeld}` : ''}]`;
          const stalled = calB.fault === 'SERVO_STALL' || /SERVO_STALL/.test(calC.notRun ?? '');
          b.blocked(
            'HIL-CAL-10',
            stalled
              ? stallBlocked(new Error(calNotes.join('; ')), `${expectedOf('HIL-CAL-10')} ${held}`)
              : `${calNotes.join('; ')}, so this was not checked; expected: ${expectedOf('HIL-CAL-10')} ${held}`,
          );
        } else {
          await b.check('HIL-CAL-10', async () =>
            `left Settings: check ${calA.moves.length === 0 ? 'stopped' : 'progress shown'}, motion calibration ${calB.moves?.length === 0 ? 'stopped' : 'progress shown'}; ${dropHeld}`);
        }
      } catch (e) {
        err = e;
        throw e;
      } finally {
        await motionOff(page);
        b.finish(err);
        saveArtifact('HIL-EXTRAS-UI.trace', { trace, errors, err: err ? errText(err) : null });
        await browser.close();
      }
      v.settle();
    },
  };

  // ─────────────────────────── HIL-EXTRAS-UI-2 ───────────────────────────
  const UI2_IDS = ['HIL-CONN-11', 'HIL-COMPAT-15'];

  const ui2 = {
    id: 'HIL-EXTRAS-UI-2',
    name: 'A second tab cannot take the machine and sees the first tab’s runs; Download data on firmware the app cannot drive',
    async run() {
      const v = H.verdicts('HIL-EXTRAS-UI-2');
      const b = book(v, 'HIL-EXTRAS-UI-2', UI2_IDS);
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      const ctx = await browser.newContext();
      await shareAppModules(ctx);
      const errorsA = [];
      const errorsB = [];
      const pageA = await ctx.newPage();
      pageA.on('pageerror', (e) => errorsA.push(e.message));
      await pageA.addInitScript(installFakeSerial, hilSerialArg());
      await pageA.addInitScript(installOpfsDataDir, OPFS_DIR);
      let pageB = null;
      let err = null;
      const trace = {};
      try {
        // ── Tab A: connected, motion on, the axis 2 mm from where it was ──
        await connectToSil(pageA);
        await H.prepareManualControl(pageA);
        const bench = [];
        trace.bench = bench;
        const posA = await setupJog(H, pageA, { mm: 2, speed: 2, fieldOf: (label) => fieldOf(pageA, label), notes: bench });
        const pref = await pageA.evaluate(() => localStorage.getItem('mad.serialPref'));
        assert(pref, 'HARNESS: tab A did not save mad.serialPref, so tab B has nothing to auto-connect to');
        const bridgeFile = bridgeLogFile();
        const bridge0 = bridgeCounts(bridgeFile);
        const prog0 = H.progBridgeOpens();

        // ── Tab B: same profile (localStorage, IndexedDB, OPFS), ports Chrome would refuse ──
        const tB = await pageNow(pageA);
        pageB = await ctx.newPage();
        pageB.on('pageerror', (e) => errorsB.push(e.message));
        await pageB.addInitScript({
          content:
            `(${installFakeSerial.toString()})(${JSON.stringify(hilSerialArg())});\n` +
            `(${refuseOpenLikeChrome.toString()})();\n(${watchStopAndDot.toString()})();`,
        });
        await pageB.addInitScript(installOpfsDataDir, { dirName: OPFS_DIR, answerGate: false });
        await pageB.goto(APP_URL);
        // The gate shows while the remembered folder is restored; the app follows once it is.
        const gateOrApp = await pageB
          .locator('nav.nav')
          .waitFor({ timeout: 10_000 })
          .then(
            () => 'app',
            async () => `gate: ${((await pageB.getByTestId('data-folder-gate').innerText().catch(() => '')) || '(none)').replace(/\s+/g, ' ').slice(0, 120)}`,
          );
        const autoTried = await until(async () => {
          const s = await storeView(pageB);
          return s.error || s.connection === 'connected' ? s : null;
        }, 15_000, "tab B's auto-connect to settle").catch(() => null);
        await waitPageTime(pageB, 2000);
        const bAuto = await storeView(pageB);
        const bFault = (await pageB.locator('p.fault').allTextContents()).map((x) => x.trim()).filter(Boolean);
        const bLogAuto = await H.appLogEntries(pageB);
        // The user presses Connect in B too.
        let bManual = null;
        if (gateOrApp === 'app' && bAuto.connection !== 'connected') {
          await pageB.goto(`${APP_URL}#/connect`);
          const tPress = await pageNow(pageB);
          const granted = pageB.locator('.row', { hasText: /USB 0*403:0*6001(?![0-9a-f])/ }).getByTestId('connect-granted').first();
          await press((await granted.count()) ? granted : pageB.getByTestId('connect-device'));
          await until(async () => tagged(await logSince(H, pageB, tPress), 'store', 'connect-failed').length || (await storeView(pageB)).connection === 'connected', 10_000, "tab B's Connect to settle").catch(() => null);
          await waitPageTime(pageB, 1500);
          const s = await storeView(pageB);
          bManual = { connection: s.connection, error: s.error, fault: (await pageB.locator('p.fault').allTextContents()).map((x) => x.trim()).filter(Boolean) };
        }
        const bSeen = await pageB.evaluate(() => ({ estop: window.__xuiEstopSeen, connected: window.__xuiConnectedSeen, attempts: window.__xuiOpenAttempts ?? {} }));
        const bEstopNow = await pageB.getByTestId('estop').count();
        const bridge1 = bridgeCounts(bridgeFile);
        const prog1 = H.progBridgeOpens();

        // Tab A after B's attempts: still connected, answering, motion on, the axis where it was.
        const a1 = await storeView(pageA);
        const posA1 = (await liveSample(pageA)).machinePosition;
        const aLog = await logSince(H, pageA, tB);
        const aDrops = tagged(aLog, 'store', 'disconnected').length;
        await waitPageTime(pageA, 1000);
        const aResp = ((await pageA.getByTestId('responding').textContent()) ?? '').trim();
        await clearToasts(pageA);
        const tStopA = await pageNow(pageA);
        await press(pageA.getByTestId('estop'));
        await pageA.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
        const aStops = await stopsSince(H, pageA, tStopA);
        const conn = {
          b: {
            gateOrApp,
            auto: { connection: bAuto.connection, error: bAuto.error, fault: bFault, settled: Boolean(autoTried) },
            autoFailedLog: tagged(bLogAuto, 'store', 'connect-failed').map((e) => e.msg),
            manual: bManual,
            seen: bSeen,
            estopNow: bEstopNow,
          },
          a: { connection: a1.connection, responding: aResp, motion: a1.machineState?.motionEnabled, posBefore: posA, posAfter: posA1, drops: aDrops, stopToasts: aStops.toasts.map((n) => `${n.Type}:${n.Message}`) },
          bridge: bridgeFile ? { file: bridgeFile, before: bridge0, after: bridge1 } : null,
          j1Opens: prog0 === null || prog1 === null ? null : prog1 - prog0,
        };

        // ── A run made in tab A, seen in tab B's History after Refresh ──
        await pageB.goto(`${APP_URL}#/runs`);
        await pageB.getByRole('heading', { name: 'History' }).waitFor({ timeout: DEVICE_WAIT_MS });
        await waitPageTime(pageB, 500);
        const bRowsBefore = await pageB.locator('tbody tr').count();
        // A known Sample frame for the run: zero the length where tab A's axis stands.
        await H.prepareManualControl(pageA);
        await press(pageA.getByRole('button', { name: 'Zero length' }));
        await H.awaitReadoutNear(pageA, 'Sample Position', 0, { eps: 0.02 });
        await H.seedProfiles(pageA, {
          sample: sampleProfile('XUI2-Sample'),
          motion: { name: 'XUI2-Motion', moves: [linear(4, 2), linear(0, 2)] },
        });
        await H.selectSeeded(pageA);
        const testName = await runSetup(H, pageA, bench);
        await motionOff(pageA);
        await press(pageB.getByRole('button', { name: 'Refresh' }));
        const bRow = pageB.locator('tbody tr', { hasText: testName });
        const bSees = await bRow.waitFor({ timeout: 5000 }).then(() => true, () => false);
        const bRowText = bSees ? (await bRow.innerText()).replace(/\s+/g, ' ').trim() : null;
        const bRows = await pageB.locator('tbody tr').count();
        // Tab B cannot start a run, so it can never reserve a run name: Run test needs a connection.
        await pageB.goto(`${APP_URL}#/control`);
        await pageB.locator('h1', { hasText: /^Control$/ }).waitFor({ timeout: DEVICE_WAIT_MS });
        // Control keeps the runner without a link (Control.tsx), with Run test disabled.
        const bRun = pageB.getByTestId('run-test');
        const bControl = {
          runButtons: await bRun.count(),
          runEnabled: (await bRun.count()) ? await bRun.isEnabled() : false,
          text: ((await pageB.locator('main').innerText()) ?? '').replace(/\s+/g, ' ').slice(0, 160),
        };
        conn.runs = { testName, bRowsBefore, bSees, bRowText, bRows, bControl };
        trace.conn = conn;
        console.log(`    [CONN-11] ${JSON.stringify(conn)}`);

        await b.check('HIL-CONN-11', async () => {
          const p = [];
          const attempts = conn.b.seen.attempts ?? {};
          if (conn.b.gateOrApp !== 'app') p.push(`HARNESS: tab B showed the data-folder gate, not the app`);
          if (!conn.b.auto.settled) p.push("tab B's auto-connect never settled");
          if (conn.b.auto.connection === 'connected') p.push('tab B connected');
          if (!conn.b.autoFailedLog.length || !(attempts.control > 0)) p.push(`tab B made no auto-connect attempt on the control port (connect-failed log ${JSON.stringify(conn.b.autoFailedLog)}, opens ${JSON.stringify(attempts)}): the shared mad.serialPref did not trigger one`);
          if (attempts.programming > 0) p.push(`tab B tried to open J1 ${attempts.programming} time(s): that open resets the board`);
          if (!conn.b.auto.error || !conn.b.auto.fault.some((f) => f.includes(conn.b.auto.error))) p.push(`tab B's Connect screen does not show the failure (error '${conn.b.auto.error}', .fault ${JSON.stringify(conn.b.auto.fault)})`);
          if (conn.b.manual && (conn.b.manual.connection === 'connected' || !conn.b.manual.error)) p.push(`tab B's own Connect press: ${JSON.stringify(conn.b.manual)}`);
          if (conn.b.seen.estop > 0 || conn.b.estopNow > 0) p.push(`tab B showed STOP (${conn.b.seen.estop} DOM changes with it on screen)`);
          if (conn.b.seen.connected > 0) p.push(`tab B showed a connected dot (${conn.b.seen.connected} DOM changes)`);
          if (conn.a.connection !== 'connected' || conn.a.responding !== 'Responding' || conn.a.drops) p.push(`tab A: ${conn.a.connection}, '${conn.a.responding}', ${conn.a.drops} disconnects`);
          if (conn.a.motion !== true || Math.abs(conn.a.posAfter - conn.a.posBefore) > 0.05) p.push(`tab A's machine was disturbed (motion ${conn.a.motion}, axis ${f3(conn.a.posBefore)} → ${f3(conn.a.posAfter)} mm)`);
          if (!conn.a.stopToasts.includes(`WARN:${ESTOP_WARN}`)) p.push(`tab A's STOP: ${JSON.stringify(conn.a.stopToasts)}`);
          if (conn.bridge && conn.bridge.after.connects !== conn.bridge.before.connects) p.push(`the control bridge logged ${conn.bridge.after.connects - conn.bridge.before.connects} new client(s) during tab B`);
          if (conn.j1Opens) p.push(`J1 was opened ${conn.j1Opens} time(s) during tab B (a board reset)`);
          if (!conn.runs.bSees) p.push(`tab B's History after Refresh does not list ${testName} (${conn.runs.bRows} rows)`);
          if (conn.runs.bControl.runEnabled) p.push("tab B's Control has Run test enabled, so it could reserve a run name");
          assert(p.length === 0, p.join('; '));
          return (
            `tab B auto-connected from mad.serialPref and was refused ('${conn.b.auto.error}' in red on Connect, again on its own Connect press; ` +
            `${attempts.control} control-port open(s), as Chrome refuses a port another tab holds; no J1 open), never showed STOP or a connected dot; ` +
            `tab A stayed Connected/Responding, motion on, axis ${f3(conn.a.posBefore)} → ${f3(conn.a.posAfter)} mm, its STOP gave '${ESTOP_WARN}'; ` +
            `${conn.bridge ? 'no new control-bridge client, ' : ''}J1 opened ${conn.j1Opens ?? '?'} times; run ${testName} made in A appeared in B after Refresh ` +
            `('${conn.runs.bRowText}'); B's Control has no Run test (it needs a connection), so B can reserve no run name` +
            `${bench.length ? ` [${bench.join('; ')}]` : ''}`
          );
        });
        await pageB.close();
        pageB = null;

        // ── HIL-COMPAT-15: Download data with the firmware verdict 'too old' ──
        await motionOff(pageA);
        await pageA.goto(`${APP_URL}#/connect`);
        await press(pageA.getByRole('button', { name: 'Disconnect' }));
        await pageA.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
        await pageA.evaluate(async () => {
          const { deviceClient } = await import('/src/device/session.ts');
          // What firmware from before the handshake (v0.14) answers: a NACK, read as null.
          deviceClient.readDeviceInfo = async () => null;
        });
        await press(pageA.getByTestId('connect-device'));
        await pageA.locator('.dot.connected').waitFor({ timeout: DEVICE_WAIT_MS });
        const banner = pageA.locator('[data-testid="firmware-compat"][data-kind="firmwareTooOld"]');
        await banner.waitFor({ timeout: DEVICE_WAIT_MS });
        const reason = ((await banner.innerText()) ?? '').replace(/\s+/g, ' ').trim();
        await pageA.goto(`${APP_URL}#/runs`);
        const runRow = pageA.locator('tbody tr', { hasText: testName });
        await runRow.waitFor({ timeout: DEVICE_WAIT_MS });
        const statusBefore = ((await runRow.locator('.badge').first().textContent()) ?? '').trim();
        const dl = runRow.getByRole('button', { name: /Download data/ });
        const dlEnabled = await dl.isEnabled();
        await clearToasts(pageA);
        const tDl = await pageNow(pageA);
        if (dlEnabled) await press(dl);
        const outcome = await until(async () => {
          const downloaded = (await runRow.locator('.badge.downloaded').count()) > 0;
          const toasts = (await storeView(pageA)).notifications.filter((n) => n.t >= tDl);
          return downloaded || toasts.length ? { downloaded, toasts: toasts.map((n) => `${n.Type}:${n.Message}`) } : null;
        }, 45_000, 'the download to finish or be refused').catch(() => null);
        await waitPageTime(pageA, 1000);
        const csv = await pageA.evaluate(async ({ dir, name }) => {
          try {
            const root = await navigator.storage.getDirectory();
            const runs = await (await root.getDirectoryHandle(dir)).getDirectoryHandle('testRuns');
            const text = await (await (await runs.getFileHandle(`${name}.csv`)).getFile()).text();
            const lines = text.trim().split('\n');
            return { rows: lines.length - 1, header: lines[0] };
          } catch (e) {
            return { rows: 0, error: e.name };
          }
        }, { dir: OPFS_DIR, name: testName });
        const dlLog = await logSince(H, pageA, tDl);
        const compat = {
          reason,
          statusBefore,
          dlEnabled,
          outcome,
          statusAfter: ((await runRow.locator('.badge').first().textContent()) ?? '').trim(),
          downloadedAfter: (await runRow.locator('.badge.downloaded').count()) > 0,
          csv,
          downloadOps: opStarts(dlLog, ['downloadTestFile']).length,
          refusedLog: dlLog.filter((e) => /refused/.test(e.tag)).map((e) => `${e.cat}/${e.tag} ${e.msg ?? ''}`),
        };
        trace.compat = compat;
        console.log(`    [COMPAT-15] ${JSON.stringify(compat)}`);
        await b.check('HIL-COMPAT-15', async () => {
          // The refusal is the banner's own sentence, as a warning (DQ-6).
          const refusedWithReason = (outcome?.toasts ?? []).some((t) => t.startsWith('WARN:') && /too old/.test(t) && reason.includes(t.slice('WARN:'.length)));
          const saved = compat.downloadedAfter || compat.csv.rows > 0;
          assert(
            refusedWithReason && !saved && compat.downloadOps === 0 && compat.statusAfter === statusBefore,
            `with the 'firmware too old' verdict up ('${reason.slice(0, 90)}…'), ` +
              `Download data on ${testName} was ${dlEnabled ? 'offered and pressed' : 'disabled'}: ${compat.downloadOps} download op(s) ran, the row went ${statusBefore} → ${compat.statusAfter}` +
              `${compat.downloadedAfter ? ' and downloaded' : ''}, ${compat.csv.rows} CSV rows were saved (${compat.csv.header ?? compat.csv.error}), ` +
              `toasts ${JSON.stringify(outcome?.toasts ?? [])}; want the banner's reason as a warning and nothing asked of the machine ` +
              "(verdict simulated as v0.14's NACK of device_info: the guard under test is the app's own)",
          );
          return `refused with the banner's reason: ${JSON.stringify(outcome?.toasts)}; no download op; row stays ${compat.statusAfter}, not downloaded`;
        });
      } catch (e) {
        if (!(e instanceof BenchStallError)) {
          err = e;
          throw e;
        }
        console.log(`    ! stopped: ${errText(e)}`);
        for (const id of UI2_IDS) if (!b.has(id)) b.blocked(id, stallBlocked(e, expectedOf(id)));
      } finally {
        await motionOff(pageA);
        b.finish(err);
        saveArtifact('HIL-EXTRAS-UI-2.trace', {
          trace,
          errorsA,
          errorsB,
          err: err ? errText(err) : null,
          logA: err ? await H.appLogEntries(pageA).catch(() => null) : null,
          logB: pageB && err ? await H.appLogEntries(pageB).catch(() => null) : null,
        });
        await browser.close();
      }
      v.settle();
    },
  };

  // ─────────────────────────── HIL-EXTRAS-UI-3 ───────────────────────────
  const ui3 = {
    id: 'HIL-EXTRAS-UI-3',
    name: 'The built app offline: loads from its service worker, connects, jogs 1 mm, runs a test, offers the cached recommended firmware',
    async run() {
      const v = H.verdicts('HIL-EXTRAS-UI-3');
      const b = book(v, 'HIL-EXTRAS-UI-3', ['HIL-SET-08']);
      const bundle = buildBundle();
      const release = publishBenchRelease(bundle.dir);
      const srv = await serveDir(bundle.dir);
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      const errors = [];
      const consoleErrors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => {
        if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 160));
      });
      // Both ports: the Firmware page's Install needs J1 as its target (it is never opened here).
      await page.addInitScript(installFakeSerial, hilSerialArg());
      await page.addInitScript(installOpfsDataDir, OPFS_DIR);
      let err = null;
      let connected = false;
      const s = { bundle: bundle.note, release: release.missing ? `missing ${release.missing}` : `${release.version} (${release.size} B) as ${release.path}` };
      try {
        // Online: the first visit installs the service worker; the next is controlled by it and caches the recommended firmware.
        await page.goto(`${srv.origin}/#/connect`);
        await page.locator('nav.nav').waitFor({ timeout: DEVICE_WAIT_MS });
        s.first = await page.evaluate(async () => {
          const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(null), 20_000))]);
          return { active: Boolean(reg?.active), controlled: Boolean(navigator.serviceWorker.controller) };
        });
        await page.reload();
        await page.locator('nav.nav').waitFor({ timeout: DEVICE_WAIT_MS });
        s.secondControlled = await page.evaluate(() => Boolean(navigator.serviceWorker.controller));
        if (!release.missing) {
          // src/pwa.ts fetches the recommended image once a service worker controls the page.
          s.imageFetchedOnline = await until(async () => srv.served(`/${release.path}`) > 0, 15_000, 'the recommended image to be fetched').then(() => true, () => false);
        }
        s.onlineRequests = srv.requests();

        // Offline: the app's origin is gone.
        await srv.close();
        s.originDown = await fetch(srv.origin).then(() => false, () => true);
        const consoleBefore = consoleErrors.length;
        await page.reload();
        await page.locator('nav.nav').waitFor({ timeout: DEVICE_WAIT_MS });
        s.offlineControlled = await page.evaluate(() => Boolean(navigator.serviceWorker.controller));

        // Connect, Control, jog 1 mm.
        await press(page.getByTestId('connect-device'));
        await page.locator('.dot.connected').waitFor({ timeout: 10_000 });
        connected = true;
        await awaitResponding(page);
        await press(navLink(page, 'Control'));
        await page.getByText(/Motion: (enabled|disabled)/).waitFor({ timeout: DEVICE_WAIT_MS });
        await enableMotion(page);
        const p0 = await H.awaitRest(page);
        const bench = [];
        s.bench = bench;
        const p1 = await setupJog(H, page, { mm: 1, speed: 2, fieldOf: (label) => fieldOf(page, label), notes: bench });
        s.jog = { from: p0, to: p1 };

        // Run a test (to 2 mm and back at 1 mm/s, 4 s) from a zeroed length.
        await press(page.getByRole('button', { name: 'Zero length' }));
        await H.awaitReadoutNear(page, 'Sample Position', 0, { eps: 0.02 });
        await H.seedProfiles(page, {
          sample: sampleProfile('XUI3-Sample'),
          motion: { name: 'XUI3-Motion', moves: [linear(2, 1), linear(0, 1)] },
        });
        // The runner lists the folder when it mounts: leave Control and come back.
        await press(navLink(page, 'About'));
        await page.locator('h1', { hasText: /^About$/ }).waitFor({ timeout: DEVICE_WAIT_MS });
        await press(navLink(page, 'Control'));
        await page.getByText(/Motion: (enabled|disabled)/).waitFor({ timeout: DEVICE_WAIT_MS });
        await pickSeeded(page);
        s.testName = await runSetup(H, page, bench);
        await motionOff(page);

        // Firmware: the recommended release, from the cache.
        await press(navLink(page, 'Firmware'));
        const install = page.getByTestId('install-recommended');
        await install.waitFor({ timeout: DEVICE_WAIT_MS }).catch(() => null);
        s.install = (await install.count())
          ? { label: (await install.innerText()).trim(), enabled: await install.isEnabled() }
          : { label: null, screen: ((await page.locator('main').innerText()) ?? '').replace(/\s+/g, ' ').slice(0, 200) };
        s.image = release.missing
          ? null
          : await page.evaluate(async (entry) => {
              try {
                const manifest = await (await fetch('firmware/manifest.json')).json();
                const listed = manifest.releases?.find((r) => r.path === entry.path) ?? null;
                const res = await fetch(entry.path);
                const bytes = await res.arrayBuffer();
                const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((x) => x.toString(16).padStart(2, '0')).join('');
                return { listed: Boolean(listed), ok: res.ok, size: bytes.byteLength, matches: digest === entry.sha256 };
              } catch (e) {
                return { error: String(e) };
              }
            }, release);
        s.j1Opened = await page.evaluate(() => window.__silOpens?.programming ?? null);
        s.consoleErrorsOffline = consoleErrors.slice(consoleBefore);
        console.log(`    [SET-08] ${JSON.stringify(s)}`);

        await b.check('HIL-SET-08', async () => {
          const p = [];
          if (!s.first.active) p.push('no service worker became active on the first visit');
          if (!s.secondControlled) p.push('the second online load was not controlled by the service worker');
          if (!s.originDown) p.push("HARNESS: the app's origin still answered after it was closed");
          if (!s.offlineControlled) p.push('the offline load was not served by the service worker');
          if (!(Math.abs(s.jog.to - s.jog.from - 1) <= 0.05)) p.push(`the 1 mm jog went ${f3(s.jog.to - s.jog.from)} mm`);
          if (release.missing) p.push(`HARNESS: the bench image ${release.missing} is not on this host, so no recommended release could be published`);
          else {
            if (!s.imageFetchedOnline) p.push(`the controlled online load never fetched the recommended image ${release.path} to cache it (src/pwa.ts)`);
            const want = `Install recommended firmware (${release.version})`;
            if (s.install.label !== want || !s.install.enabled) p.push(`Install recommended offline: ${JSON.stringify(s.install)} (want '${want}', enabled)`);
            if (!s.image?.listed || !s.image?.ok || !s.image?.matches) p.push(`the recommended image offline: ${JSON.stringify(s.image)}`);
          }
          if (s.j1Opened) p.push(`J1 was opened ${s.j1Opened} time(s)`);
          if (errors.length) p.push(`page errors: ${errors.join('; ')}`);
          assert(p.length === 0, p.join('; '));
          return (
            `bundle ${bundle.note}, ${s.release} published beside it; first visit installed the service worker, the second was controlled and cached the image; ` +
            `with the app's origin closed the reload came from the service worker, connected, jogged ${f3(s.jog.to - s.jog.from)} mm, ran ${s.testName} to finished, and #/firmware offered ` +
            `'${s.install.label}' (enabled, target J1) with ${release.path} (${s.image.size} B) served from the cache matching its sha256 ` +
            '(not pressed: the flash itself is HIL-FLASH\'s)' +
            `${s.bench.length ? ` [${s.bench.join('; ')}]` : ''}`
          );
        });
      } catch (e) {
        if (!(e instanceof BenchStallError)) {
          err = e;
          throw e;
        }
        console.log(`    ! stopped: ${errText(e)}`);
        if (!b.has('HIL-SET-08')) b.blocked('HIL-SET-08', stallBlocked(e, `${expectedOf('HIL-SET-08')} [held so far: ${JSON.stringify(s).slice(0, 400)}]`));
      } finally {
        if (connected) await motionOff(page);
        b.finish(err);
        const log = err ? await H.appLogEntries(page).catch(() => null) : null;
        const live = err ? await liveSample(page).catch(() => null) : null;
        saveArtifact('HIL-EXTRAS-UI-3.trace', { s, errors, consoleErrors, err: err ? errText(err) : null, live, log: log?.slice(-300) ?? null });
        await browser.close();
        await srv.close();
      }
      v.settle();
    },
  };

  return [ui1, ui2, ui3];
}
