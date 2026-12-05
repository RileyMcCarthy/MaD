/* global window, document, navigator, console, performance, setTimeout, sessionStorage, MutationObserver, Navigator, FileSystemHandle, DOMException, Element, URL, fetch, process, getComputedStyle */
/**
 * HIL-GAPS-CONNECT: connecting, live data, the startup gates and link loss on
 * the real machine (main's two-port bench), each behaviour's whole claim
 * re-run here with real button presses. See e2e/hil/behaviours.json.
 *
 *   HIL-GAPS-CONNECT-GATES  (host Chrome, no machine)  HIL-SET-06, -01, -05
 *   HIL-GAPS-CONNECT        connect, live, nav         HIL-CONN-02, -01, HIL-LIVE-02, -05, HIL-CONN-10
 *   HIL-GAPS-CONNECT-LINK   link loss, wrong baud      HIL-LINK-01, HIL-CONN-07, HIL-COMPAT-06
 *   HIL-GAPS-CONNECT-RUNS   runs on the machine        HIL-LIVE-06, HIL-LINK-02, HIL-SET-02
 *
 * The bench (verify, don't assume): the protocol is on the control port, the
 * bench FTDI (FT232R, 0403:6001) through tools/hw-ws-bridge.mjs, which has no
 * reset line: a connect finds the machine as it was. J1 (the P2-EVAL's own
 * FT231X, 0403:6015) is the programming port, granted beside it. A bare
 * stepper (1 mm = 1 rev) and a load cell reading about -1.18 N at rest.
 *
 * What the bench cannot do by itself, the page does (`installGcHooks`):
 *   - the page's sockets to the control bridge are tapped: their received
 *     bytes are counted, and can be dropped (`__gc.mute`), which stops the
 *     sample stream with the port still open, as a board that stops
 *     answering does;
 *   - `navigator.serial` (the bridges' fake) is wrapped so `getPorts()` can
 *     report nothing granted (`__gc.noGrants`); a USB unplug and replug is the
 *     fake's own `__silUnplug` / `__silPlug` (the `connect` event);
 *   - the uPlot instance behind a chart is found through React's fiber (the
 *     chart keeps it in a ref), to read what is plotted and where.
 * The built bundle half of HIL-CONN-07 serves a bundle with `vite preview`
 * (E2E_GAPS_BUNDLE_DIR, else the package's dist/, else one this scenario
 * builds with `vite build` into e2e/artifacts) for the scenario's length.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  newSilPage,
  connectToSil,
  press,
  enableMotion,
  dropLink,
  awaitResponding,
  markAppLog,
  pageClock,
  waitPageTime,
  chromium,
  installOpfsDataDir,
  boardGrantedPort,
  PORT_USB,
  PROG_USB,
  APP_URL,
  BRIDGE_URL,
  DEVICE_WAIT_MS,
  OPFS_DIR,
  shareAppModules,
} from '../fixtures.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CONTROL_DIR = join(HERE, '..', '..');
const ARTIFACTS = join(HERE, '..', 'artifacts');
/** A port as the Connect screen labels it (Connect.tsx portName): 'USB 403:6001'. */
const usbLabel = (ids) => {
  const [vid, pid] = ids.split(':').map((h) => Number.parseInt(h, 16).toString(16));
  return `USB ${vid}:${pid}`;
};
const PORT_LABEL = usbLabel(PORT_USB);
const PROG_LABEL = usbLabel(PROG_USB);
const LOST_TOAST = 'Device disconnected — check the cable, then Reconnect.';
const SS_PLACEHOLDER = 'Set sample width × thickness (Profiles) for stress–strain.';
const COMBINED = '[data-testid="live-combined-chart"]';
const STRESS = '[data-testid="live-stress-strain"]';
const RATES = ['9600', '19200', '38400', '57600', '115200', '230400', '460800', '921600', '2000000'];
const READOUTS = ['Machine Force', 'Machine Position', 'Machine Setpoint', 'Machine Target', 'Sample Force', 'Sample Position'];
/** One encoder count on the bench (2400 counts/mm), in mm. */
const COUNT_MM = 1 / 2400;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : String(x));
const msg = (err) => (err instanceof Error ? err.message : String(err));

function keepArtifact(name, text) {
  try {
    mkdirSync(ARTIFACTS, { recursive: true });
    writeFileSync(join(ARTIFACTS, name), text);
  } catch {
    /* an artifact that cannot be written must never fail a check */
  }
}

// ── In-page hooks (init script) ─────────────────────────────────────────────

/**
 * Init script, after newSilPage's fake serial (in either order): tap the
 * page's sockets to the bridge, wrap `navigator.serial`, and expose the chart
 * helpers. See the module header.
 */
function installGcHooks({ bridgeUrl, noGrants = false, logRx = false }) {
  let granted = false;
  try {
    granted = sessionStorage.getItem('gc.grants') === '1';
  } catch {
    granted = false;
  }
  const gc = {
    noGrants: Boolean(noGrants) && !granted,
    mute: false,
    opens: 0,
    rxBytes: 0,
    droppedRx: 0,
    logRx,
    rx: [],
    tx: [],
    acks: [],
  };
  window.__gc = gc;

  // The page's sockets to the bridge: count what arrives, drop it while muted.
  const Native = window.WebSocket;
  let bridgeHost = '';
  try {
    bridgeHost = new URL(bridgeUrl).host;
  } catch {
    bridgeHost = '';
  }
  class GcWebSocket extends Native {
    constructor(url, protocols) {
      super(url, protocols);
      let bridge = false;
      try {
        bridge = new URL(String(url)).host === bridgeHost;
      } catch {
        bridge = false;
      }
      if (!bridge) return;
      gc.opens += 1;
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
          if (gc.mute) {
            gc.droppedRx += n;
            return;
          }
          gc.rxBytes += n;
          if (gc.logRx && gc.rx.length < 200000) gc.rx.push([performance.now(), n]);
        } else if (gc.logRx && gc.acks.length < 200000 && e.data.includes('"ack"')) {
          gc.acks.push(performance.now());
        }
        if (handler) handler.call(this, e);
      });
      // What the page sends the bridge (the polls), timed.
      const send = Native.prototype.send;
      this.send = (data) => {
        if (typeof data !== 'string' && gc.logRx && gc.tx.length < 200000) gc.tx.push(performance.now());
        return send.call(this, data);
      };
    }
  }
  window.WebSocket = GcWebSocket;

  // navigator.serial: a getPorts() that can report nothing granted, and the
  // app's `connect` listeners, so a replug can be announced to them.
  const listeners = { connect: new Set(), disconnect: new Set() };
  let base = null;
  const wrap = (serial) => {
    base = serial;
    return {
      requestPort: (...a) => serial.requestPort(...a),
      getPorts: async () => (gc.noGrants ? [] : serial.getPorts()),
      addEventListener(type, fn, opts) {
        (listeners[type] ||= new Set()).add(fn);
        serial.addEventListener(type, fn, opts);
      },
      removeEventListener(type, fn, opts) {
        listeners[type]?.delete(fn);
        serial.removeEventListener(type, fn, opts);
      },
    };
  };
  window.__gcReplug = async () => {
    const [port] = base ? await base.getPorts() : [];
    let n = 0;
    for (const fn of listeners.connect) {
      try {
        fn({ type: 'connect', target: port, port });
        n += 1;
      } catch {
        /* a listener's own error */
      }
    }
    return n;
  };
  const isFake = (s) => Boolean(s) && Object.prototype.hasOwnProperty.call(s, 'requestPort');
  if (isFake(navigator.serial)) {
    Object.defineProperty(navigator, 'serial', { configurable: true, value: wrap(navigator.serial) });
  } else {
    // The fake is installed after this script: wrap it as it is defined.
    const define = Object.defineProperty;
    const restore = () => {
      if (Object.defineProperty !== define) Object.defineProperty = define;
    };
    Object.defineProperty = function defineProperty(obj, prop, desc) {
      if (obj === navigator && prop === 'serial' && desc && isFake(desc.value)) {
        restore();
        return define.call(Object, obj, prop, { ...desc, value: wrap(desc.value) });
      }
      return define.call(Object, obj, prop, desc);
    };
    document.addEventListener('DOMContentLoaded', restore, { once: true });
  }

  // The uPlot instance a chart keeps in a ref, found through React's fiber.
  window.__gcPlot = (sel) => {
    const root = document.querySelector(`${sel} .uplot`);
    if (!root) return null;
    const host = root.parentElement;
    const key = Object.keys(host).find((k) => k.startsWith('__reactFiber$'));
    for (let f = key ? host[key] : null; f; f = f.return) {
      if (typeof f.type !== 'function') continue;
      for (let h = f.memoizedState; h; h = h.next) {
        const r = h.memoizedState;
        if (r && typeof r === 'object' && 'current' in r && r.current && r.current.root === root) return r.current;
      }
    }
    return null;
  };
  // The chart's two limit colours, told apart by hue so a line blended with
  // the grid under it (#2a2f3a) still counts: #ff5d5d red, #ffb454 orange.
  const isKind = (kind, r, g, b, a) => {
    if (a < 60 || r < 160) return false;
    if (kind === 'red') return g < 125 && b < 125 && Math.abs(g - b) < 45;
    return g >= 125 && g < 215 && b < 130 && g - b > 40;
  };
  window.__gcIsKind = isKind;
  /** The share of the plot's width painted `kind` on the best row within 3 px of canvas row `y`. */
  window.__gcRowColor = (sel, y, kind) => {
    const u = window.__gcPlot(sel);
    if (!u || !Number.isFinite(y)) return null;
    const { left, width } = u.bbox;
    const x0 = Math.round(left);
    const w = Math.max(1, Math.round(width));
    const c = u.ctx.canvas;
    let best = { frac: 0, row: null };
    for (let row = Math.round(y) - 3; row <= Math.round(y) + 3; row += 1) {
      if (row < 0 || row >= c.height) continue;
      const d = u.ctx.getImageData(x0, row, w, 1).data;
      let hit = 0;
      for (let i = 0; i < w; i += 1) if (isKind(kind, d[i * 4], d[i * 4 + 1], d[i * 4 + 2], d[i * 4 + 3])) hit += 1;
      if (hit / w > best.frac) best = { frac: Math.round((hit / w) * 1000) / 1000, row };
    }
    return best;
  };
  /** Rows of the plot where at least `minFrac` of the width is `kind`. */
  window.__gcColorRows = (sel, kind, minFrac = 0.4) => {
    const u = window.__gcPlot(sel);
    if (!u) return null;
    const { left, top, width, height } = u.bbox;
    const w = Math.max(1, Math.round(width));
    const rows = [];
    for (let y = Math.max(0, Math.round(top) - 4); y <= Math.round(top + height) + 1; y += 1) {
      const d = u.ctx.getImageData(Math.round(left), y, w, 1).data;
      let hit = 0;
      for (let i = 0; i < w; i += 1) if (isKind(kind, d[i * 4], d[i * 4 + 1], d[i * 4 + 2], d[i * 4 + 3])) hit += 1;
      if (hit / w >= minFrac) rows.push([y, Math.round((hit / w) * 1000) / 1000]);
    }
    return rows;
  };
  /** Red and orange pixels in the labels' box: right-aligned text just above canvas row `y`. */
  window.__gcLabelInk = (sel, y) => {
    const u = window.__gcPlot(sel);
    if (!u) return null;
    const { left, width } = u.bbox;
    const x0 = Math.max(0, Math.round(left + width - 110));
    const y0 = Math.max(0, Math.round(y) - 15);
    const d = u.ctx.getImageData(x0, y0, 110, 13).data;
    const ink = { red: 0, orange: 0 };
    for (let i = 0; i < d.length; i += 4) {
      if (isKind('red', d[i], d[i + 1], d[i + 2], d[i + 3])) ink.red += 1;
      else if (isKind('orange', d[i], d[i + 1], d[i + 2], d[i + 3])) ink.orange += 1;
    }
    return ink;
  };
  /**
   * The limit labels' ink near canvas row `y`, right-aligned at the plot's
   * right edge: for each colour, how many pixels and the mean row they sit
   * on, within four label heights above or below the line. Two labels
   * stacked one label-height apart have mean rows about that far apart.
   */
  window.__gcLabelStack = (sel, y) => {
    const u = window.__gcPlot(sel);
    if (!u) return null;
    const dpr = window.devicePixelRatio || 1;
    const { left, width } = u.bbox;
    const span = Math.round(52 * dpr);
    const boxW = Math.round(110 * dpr);
    const x0 = Math.max(0, Math.round(left + width - boxW));
    const y0 = Math.max(0, Math.round(y) - span);
    const h = Math.min(u.ctx.canvas.height - y0, 2 * span);
    const d = u.ctx.getImageData(x0, y0, boxW, h).data;
    const out = { red: { n: 0, sum: 0 }, orange: { n: 0, sum: 0 } };
    for (let i = 0; i < d.length; i += 4) {
      const row = y0 + Math.floor(i / 4 / boxW);
      // The lines themselves (within 2 px of y) are not label ink.
      if (Math.abs(row - y) <= 2 * dpr) continue;
      for (const kind of ['red', 'orange']) {
        if (isKind(kind, d[i], d[i + 1], d[i + 2], d[i + 3])) {
          out[kind].n += 1;
          out[kind].sum += row;
        }
      }
    }
    const mean = (k) => (out[k].n ? Math.round((out[k].sum / out[k].n) * 10) / 10 : null);
    return { dpr, labelPx: 13 * dpr, red: { n: out.red.n, row: mean('red') }, orange: { n: out.orange.n, row: mean('orange') } };
  };
  /** A cheap fingerprint of a chart's canvas. */
  window.__gcHash = (sel) => {
    const c = document.querySelector(`${sel} canvas`);
    if (!c) return null;
    const s = c.toDataURL();
    let h = 2166136261;
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return `${(h >>> 0).toString(16)}:${s.length}`;
  };
}

// ── Small page helpers ──────────────────────────────────────────────────────

const link = (page, name) => page.getByRole('link', { name, exact: true });
/** Go to a screen the way a user does: its sidebar link. */
async function nav(page, name) {
  await press(link(page, name));
}
const statusLabel = async (page) => ((await page.locator('.statusbar > span.muted').first().textContent()) ?? '').trim();
async function respondingText(page) {
  const l = page.getByTestId('responding');
  return (await l.count()) ? ((await l.textContent()) ?? '').trim() : null;
}
const live = (page) => page.evaluate(() => globalThis.__madLive?.latest() ?? null);
const liveCount = (page) => page.evaluate(() => globalThis.__madLive?.count() ?? null);
const readoutText = async (page, label) =>
  ((await page.locator('.readout', { hasText: label }).locator('.value').first().textContent()) ?? '').trim();
const badgeText = async (page, what) =>
  ((await page.locator('.badge').filter({ hasText: new RegExp(`^${what}: `) }).first().textContent()) ?? '').trim();

/** Poll `fn` on the page's clock until it returns something truthy. */
async function until(page, what, fn, { timeoutMs = DEVICE_WAIT_MS, pollMs = 100 } = {}) {
  const clock = await pageClock(page);
  for (;;) {
    const out = await fn();
    if (out) return out;
    if ((await clock.elapsed()) >= timeoutMs) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await waitPageTime(page, pollMs);
  }
}

/** Motion off on every way out (a connect does not reboot the machine). */
async function motionOff(page) {
  if (!page || page.isClosed()) return;
  try {
    await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      const s = useStore.getState();
      if (s.connection === 'connected') await s.setMotionEnabled(false);
    });
  } catch {
    /* the page is gone or is not the dev server's (the bundle) */
  }
}

/** The New test panel's message (its last muted span). */
const runnerMessage = (page) =>
  page.evaluate(() => {
    const panel = [...document.querySelectorAll('.panel')].find((p) => /New test/i.test(p.querySelector('h2')?.textContent ?? ''));
    const spans = panel ? [...panel.querySelectorAll('span.muted')] : [];
    return spans.length ? (spans[spans.length - 1].textContent ?? '').trim() : '(no message)';
  });
const rowOf = (page, name) => page.locator('tbody tr', { hasText: new RegExp(`^\\s*${name}(?!\\d)`) });
const badgeOf = async (page, name) => ((await rowOf(page, name).locator('.badge').first().textContent()) ?? '').trim();

/**
 * Control's runner (#344): pick a seeded sample and motion profile by id.
 * The runner lists the data folder's profiles when it mounts, so Control is
 * entered afresh (through About when the page is on it already).
 */
async function selectProfiles(page, sampleId, motionId) {
  // The runner reads the folder's profiles when it mounts: go through About
  // so Control mounts again and lists the profiles seeded since (a click on
  // the sidebar link does not always change the route).
  await page.goto(`${APP_URL}#/about`);
  await page.goto(`${APP_URL}#/control`);
  await until(page, 'the Control route', async () => new URL(page.url()).hash === '#/control');
  const panel = page.locator('.panel', { hasText: 'New test' });
  const sample = panel.locator('select').nth(0);
  const motion = panel.locator('select').nth(1);
  await sample.locator(`option[value="${sampleId}"]`).waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
  await motion.locator(`option[value="${motionId}"]`).waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
  await sample.selectOption(sampleId);
  await motion.selectOption(motionId);
}

/** The run the app follows (useStore run), or null. */
const storeRun = (page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const r = useStore.getState().run;
    return r ? { name: r.testName, phase: r.phase, reason: r.reason ?? null } : null;
  });

/**
 * Press Run test (answering 'Run past the limits?' with Run anyway); the
 * run's name once the runner says it started. The name comes from the store,
 * not the runner's text: Run first reserves a name the card does not hold,
 * and until it follows the new run the runner still shows the previous one.
 */
async function startRun(page) {
  const prev = (await storeRun(page))?.name ?? null;
  await press(page.getByTestId('run-test'));
  const anyway = page.getByTestId('run-anyway');
  if (await anyway.waitFor({ timeout: 1500 }).then(() => true, () => false)) await press(anyway);
  const run = await until(page, 'the store to follow a new run', async () => {
    const r = await storeRun(page);
    if (r && r.name !== prev) return r;
    const m = await runnerMessage(page);
    const idle = await page.getByTestId('run-test').isEnabled();
    if (idle && /failed|not started|could not|couldn't|Choose|Every test number/i.test(m)) throw new Error(`the run did not start: ${m}`);
    return null;
  }, { timeoutMs: 60_000, pollMs: 100 });
  await until(page, `the runner's 'Test ${run.name} started.'`, async () => {
    const r = await storeRun(page);
    if (r?.name !== run.name) throw new Error(`the store moved on from ${run.name} to ${r?.name}`);
    if (r.phase === 'failed') throw new Error(`the run did not start: ${r.reason}`);
    if (r.phase === 'ended') return true;
    return (await runnerMessage(page)) === `Test ${run.name} started.`;
  }, { timeoutMs: 60_000, pollMs: 100 });
  return run.name;
}

/** History (Test runs), freshly mounted. */
async function openHistory(page) {
  if (new URL(page.url()).hash === '#/runs') await nav(page, 'About');
  await nav(page, 'Test runs');
  await page.getByRole('heading', { name: 'History' }).waitFor({ timeout: DEVICE_WAIT_MS });
}

/** A linear move to Sample position `position` (mm) at `velocity` (main's format: absolute, Sample coordinates). */
const MOVE = (position, velocity) => ({ moveType: 'linear', moveParameters: { position: Math.round(position * 1000) / 1000, velocity, time: 0 } });

/** The Sample position now (mm), averaged over 300 ms. */
const samplePosNow = (page) =>
  page.evaluate(async () => {
    const xs = [];
    const t0 = performance.now();
    while (performance.now() - t0 < 300) {
      const s = globalThis.__madLive?.latest();
      if (s && Number.isFinite(s.samplePosition)) xs.push(s.samplePosition);
      await new Promise((r) => setTimeout(r, 15));
    }
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
  });

/** Log entries of `cat`/`tag` after `t` (the app's clock). */
const tagged = (entries, cat, tag, t = -Infinity) => entries.filter((e) => e.cat === cat && e.tag === tag && e.t > t);

/** A verdict book that gives every behaviour exactly one verdict (see stop.mjs). */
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
    pass(id, note) {
      take(id);
      v.pass(id, note);
    },
    benchLimit(id, note) {
      take(id);
      v.benchLimit(id, note);
    },
    finish(err) {
      for (const id of ids) {
        if (!done.has(id)) {
          done.add(id);
          v.fail(id, `not reached: ${err ? msg(err) : 'the scenario ended early'}`);
        }
      }
    },
  };
}

// ── HIL-GAPS-CONNECT-GATES (board-free) ─────────────────────────────────────

/** HIL-SET-06: each missing API named, no app UI. */
async function capabilityGate(browser, assert) {
  const cases = [
    { remove: ['serial', 'fsa'], missing: 'Web Serial, File System Access' },
    { remove: ['serial'], missing: 'Web Serial' },
    { remove: ['fsa'], missing: 'File System Access' },
  ];
  const seen = [];
  for (const c of cases) {
    const ctx = await browser.newContext();
    await shareAppModules(ctx);
    try {
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.addInitScript((remove) => {
        if (remove.includes('serial')) {
          try {
            delete Navigator.prototype.serial;
          } catch {
            /* ignore */
          }
        }
        if (remove.includes('fsa')) {
          try {
            delete window.showDirectoryPicker;
          } catch {
            /* ignore */
          }
        }
      }, c.remove);
      await page.goto(APP_URL);
      await page.getByRole('heading', { name: 'Unsupported browser' }).waitFor({ timeout: DEVICE_WAIT_MS });
      const has = await page.evaluate(() => ({ serial: 'serial' in navigator, fsa: 'showDirectoryPicker' in window }));
      assert(
        has.serial === !c.remove.includes('serial') && has.fsa === !c.remove.includes('fsa'),
        `HARNESS: removing ${c.remove.join('+')} left 'serial' in navigator ${has.serial}, 'showDirectoryPicker' in window ${has.fsa}`,
      );
      const para = page.locator('p', { hasText: 'Missing:' });
      const line = ((await para.textContent()) ?? '').replace(/\s+/g, ' ').trim();
      const strong = ((await para.locator('strong').textContent()) ?? '').trim();
      const ui = {
        nav: await page.locator('nav.nav').count(),
        gate: await page.getByTestId('data-folder-gate').count(),
        estop: await page.getByTestId('estop').count(),
        statusbar: await page.locator('.statusbar').count(),
      };
      assert(strong === c.missing && line === `Missing: ${c.missing}`, `without ${c.remove.join('+')}: '${line}' (wanted 'Missing: ${c.missing}')`);
      assert(Object.values(ui).every((n) => n === 0), `without ${c.remove.join('+')} app UI showed: ${JSON.stringify(ui)}`);
      assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      seen.push(`without ${c.remove.join('+')}: '${line}'`);
    } finally {
      await ctx.close();
    }
  }
  return `${seen.join(' | ')}; no sidebar, status bar, data-folder gate or STOP in any`;
}

/** Wait until a gate button is enabled again (its attempt settled). */
async function settled(button) {
  await button.waitFor({ timeout: DEVICE_WAIT_MS });
  for (let i = 0; i < 100 && (await button.isDisabled()); i += 1) await sleep(50);
  if (await button.isDisabled()) throw new Error('the gate never finished its attempt');
}

/** HIL-SET-01: first launch, in a context with no remembered folder. */
async function firstLaunchGate(ctx, assert) {
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    window.__gateTexts = [];
    window.__gateWithShell = [];
    const rec = () => {
      const g = document.querySelector('[data-testid="data-folder-gate"]');
      if (!g) return;
      const t = (g.textContent ?? '').trim();
      if (window.__gateTexts[window.__gateTexts.length - 1] !== t) window.__gateTexts.push(t);
      if (document.querySelector('nav.nav, [data-testid="estop"], .statusbar')) window.__gateWithShell.push(t.slice(0, 40));
    };
    new MutationObserver(rec).observe(document, { childList: true, subtree: true, characterData: true });
  });
  await page.goto(APP_URL);
  const gate = page.getByTestId('data-folder-gate');
  const choose = gate.getByTestId('choose-data-folder');
  const shell = page.locator('nav.nav');
  const gateError = gate.getByTestId('data-folder-error');
  await choose.waitFor({ timeout: DEVICE_WAIT_MS });
  const texts = await page.evaluate(() => window.__gateTexts);
  const iOpen = texts.findIndex((t) => t.includes('Opening your data folder…'));
  const iChoose = texts.findIndex((t) => t.includes('Choose data folder'));
  assert(iOpen >= 0 && iOpen < iChoose, `the gate never showed 'Opening your data folder…' before the choice (texts: ${JSON.stringify(texts.map((t) => t.slice(0, 60)))})`);
  assert(await gate.getByRole('heading', { name: 'Choose a data folder' }).isVisible(), "no 'Choose a data folder' heading");
  const ui = {
    nav: await shell.count(),
    estop: await page.getByTestId('estop').count(),
    stopText: await page.getByText('STOP').count(),
    statusbar: await page.locator('.statusbar').count(),
    shellWhileGate: (await page.evaluate(() => window.__gateWithShell)).length,
  };
  assert(Object.values(ui).every((n) => n === 0), `the gate showed other UI: ${JSON.stringify(ui)}`);

  const pickerFails = (name, message) =>
    page.evaluate(([n, m]) => {
      window.__opfsPicker ??= window.showDirectoryPicker;
      window.showDirectoryPicker = async () => {
        throw new DOMException(m, n);
      };
    }, [name, message]);
  // Cancelled: a change of mind, no error.
  await pickerFails('AbortError', 'The user aborted a request.');
  await press(choose);
  await settled(choose);
  assert((await gateError.count()) === 0, 'a cancelled folder picker showed an error');
  assert((await shell.count()) === 0, 'the app rendered without a data folder');
  // Any other failure: its message.
  const MESSAGE = 'The folder is on a drive that is not connected.';
  await pickerFails('NotFoundError', MESSAGE);
  await press(choose);
  await settled(choose);
  const shown = ((await gateError.textContent()) ?? '').trim();
  assert(shown === MESSAGE, `a picker failure showed ${JSON.stringify(shown)}, expected its message`);
  assert((await shell.count()) === 0, 'the app rendered after the picker failed');
  // Chosen: the app opens.
  await page.evaluate(() => {
    window.showDirectoryPicker = window.__opfsPicker;
  });
  await press(choose);
  await shell.waitFor({ timeout: DEVICE_WAIT_MS });
  assert((await gate.count()) === 0, 'the gate stayed up after a folder was chosen');
  assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
  await page.close();
  return `gate texts in order: ${texts.map((t) => `'${t.slice(0, 48)}…'`).join(' → ')}; heading 'Choose a data folder', ` +
    `no sidebar/status bar/STOP; cancelled picker: no error, gate stays; NotFoundError: '${shown}'; chosen: the app opened`;
}

/** HIL-SET-05: a remembered folder the browser asks about again. */
async function permissionGate(ctx, assert) {
  const stub = () => {
    window.__permissionAnswer = 'denied';
    window.__permissionRequests = 0;
    FileSystemHandle.prototype.queryPermission = async () => 'prompt';
    FileSystemHandle.prototype.requestPermission = async () => {
      window.__permissionRequests += 1;
      return window.__permissionAnswer;
    };
  };
  const errors = [];
  const again = await ctx.newPage();
  again.on('pageerror', (e) => errors.push(e.message));
  await again.addInitScript(stub);
  await again.goto(APP_URL);
  const gate = again.getByTestId('data-folder-gate');
  const grant = gate.getByTestId('grant-data-folder');
  const other = gate.getByTestId('choose-data-folder');
  await grant.waitFor({ timeout: DEVICE_WAIT_MS });
  const sentence = ((await gate.locator('p', { hasText: 'needs your permission again' }).textContent()) ?? '').replace(/\s+/g, ' ').trim();
  const grantLabel = ((await grant.textContent()) ?? '').trim();
  const otherLabel = ((await other.textContent()) ?? '').trim();
  assert(sentence === `The browser needs your permission again to use ${OPFS_DIR}.`, `the gate read ${JSON.stringify(sentence)}`);
  assert(grantLabel === `Allow access to “${OPFS_DIR}”`, `the grant button read ${JSON.stringify(grantLabel)}`);
  assert(otherLabel === 'Choose a different folder' && (await other.isVisible()) && (await other.isEnabled()),
    `the other choice read ${JSON.stringify(otherLabel)} (visible ${await other.isVisible()}, enabled ${await other.isEnabled()})`);
  assert((await again.locator('nav.nav').count()) === 0, 'the app rendered before access was re-granted');
  // Denied.
  await press(grant);
  await settled(grant);
  const refused = ((await gate.getByTestId('data-folder-error').textContent()) ?? '').trim();
  assert(refused === `Access to “${OPFS_DIR}” was not granted.`, `a refusal showed ${JSON.stringify(refused)}`);
  assert((await again.locator('nav.nav').count()) === 0, 'the app rendered after access was refused');
  // Granted.
  await again.evaluate(() => {
    window.__permissionAnswer = 'granted';
  });
  await press(grant);
  await again.locator('nav.nav').waitFor({ timeout: DEVICE_WAIT_MS });
  assert((await gate.count()) === 0, 'the gate stayed up after access was granted');
  const asked = await again.evaluate(() => window.__permissionRequests);
  assert(asked === 2, `expected one permission prompt per press (2), saw ${asked}`);
  await again.close();
  // 'Choose a different folder' takes the picker instead.
  const third = await ctx.newPage();
  third.on('pageerror', (e) => errors.push(e.message));
  await third.addInitScript(stub);
  await third.goto(APP_URL);
  const other3 = third.getByTestId('data-folder-gate').getByTestId('choose-data-folder');
  await other3.filter({ hasText: 'Choose a different folder' }).waitFor({ timeout: DEVICE_WAIT_MS });
  await press(other3);
  await third.locator('nav.nav').waitFor({ timeout: DEVICE_WAIT_MS });
  const asked3 = await third.evaluate(() => window.__permissionRequests);
  assert(asked3 === 0, `'Choose a different folder' asked for permission ${asked3} time(s) instead of opening the picker`);
  await third.close();
  assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
  return `'${sentence}' with '${grantLabel}' and '${otherLabel}'; denied: '${refused}', gate kept; granted: app rendered, ` +
    `${asked} prompts for 2 presses; 'Choose a different folder' opened the picker (no prompt) and the app`;
}

// ── HIL-GAPS-CONNECT (connect, live, navigation) ────────────────────────────

/** Start counting samples delivered to the page and watching the Responding badge. */
const startStreamMonitor = (page) =>
  page.evaluate(async () => {
    const { deviceClient } = await import('/src/device/session.ts');
    const m = {
      n: 0, batches: 0, first: null, last: null, maxGap: 0, gapEndAtMs: null, notResponding: [],
      startedAt: performance.now(), liveT0: globalThis.__madLive?.latest()?.t ?? null,
    };
    window.__gcStream = m;
    // Time the link too: every frame out to the bridge, every reply back.
    Object.assign(window.__gc, { logRx: true, rx: [], tx: [], acks: [] });
    window.__gcStreamUnsub = deviceClient.subscribe((events) => {
      let k = 0;
      for (const e of events) if (e.kind === 'sample') k += 1;
      if (k === 0) return;
      const now = performance.now();
      if (m.last !== null && now - m.last > m.maxGap) {
        m.maxGap = now - m.last;
        m.gapEndAtMs = Math.round(now - m.startedAt);
      }
      if (m.first === null) m.first = now;
      m.last = now;
      m.n += k;
      m.batches += 1;
    });
    const watch = () => {
      const el = document.querySelector('[data-testid="responding"]');
      const t = el ? (el.textContent ?? '').trim() : '(no badge)';
      if (t !== 'Responding') m.notResponding.push([Math.round(performance.now() - m.startedAt), t]);
    };
    window.__gcStreamObs = new MutationObserver(watch);
    window.__gcStreamObs.observe(document.body, { childList: true, subtree: true, characterData: true });
  });

const stopStreamMonitor = (page) =>
  page.evaluate(() => {
    const m = window.__gcStream;
    window.__gcStreamUnsub?.();
    window.__gcStreamObs?.disconnect();
    const now = performance.now();
    const gc = window.__gc;
    gc.logRx = false;
    // Each frame out, to the first bytes back after it: the stop-and-wait round trip.
    const rtts = [];
    const acks = [];
    let j = 0;
    let k = 0;
    for (const t of gc.tx) {
      while (j < gc.rx.length && gc.rx[j][0] < t) j += 1;
      if (j < gc.rx.length) rtts.push(gc.rx[j][0] - t);
      while (k < gc.acks.length && gc.acks[k] < t) k += 1;
      if (k < gc.acks.length) acks.push(gc.acks[k] - t);
    }
    const q = (xs, p) => {
      if (!xs.length) return null;
      const ys = [...xs].sort((a, b) => a - b);
      return Math.round(ys[Math.min(ys.length - 1, Math.floor(p * ys.length))] * 10) / 10;
    };
    const link = {
      txPerS: Math.round((gc.tx.length / ((now - m.startedAt) / 1000)) * 10) / 10,
      rttMs: { p10: q(rtts, 0.1), p50: q(rtts, 0.5), p90: q(rtts, 0.9) },
      ackMs: { p50: q(acks, 0.5), p90: q(acks, 0.9) },
    };
    return {
      link,
      n: m.n, batches: m.batches, maxGapMs: Math.round(m.maxGap), gapEndAtMs: m.gapEndAtMs,
      spanMs: Math.round(now - m.startedAt), streamMs: m.last !== null ? Math.round(m.last - m.startedAt) : 0,
      notResponding: m.notResponding.slice(0, 10),
      liveT0: m.liveT0, liveT1: globalThis.__madLive?.latest()?.t ?? null, liveCount: globalThis.__madLive?.count() ?? null,
    };
  });

/** What the combined chart plots now. */
const plotNow = (page, sel = COMBINED) =>
  page.evaluate((s) => {
    const u = window.__gcPlot(s);
    if (!u) return null;
    const d = u.data;
    const n = d[0]?.length ?? 0;
    return {
      n,
      t: n ? d[0][n - 1] : null,
      pos: n && d[1] ? d[1][n - 1] : null,
      xMin: u.scales.x?.min ?? null,
      xMax: u.scales.x?.max ?? null,
      series: u.series.map((x) => x.label),
      hash: window.__gcHash(s),
    };
  }, sel);

/** Where a chart's limit lines are and what is painted there. */
const limitLines = (page, force, pos) =>
  page.evaluate(([f, p]) => {
    const sel = '[data-testid="live-combined-chart"]';
    const u = window.__gcPlot(sel);
    if (!u) return null;
    const yF = u.valToPos(f, 'force', true);
    const yP = u.valToPos(p, 'pos', true);
    return {
      force: { min: u.scales.force.min, max: u.scales.force.max },
      pos: { min: u.scales.pos.min, max: u.scales.pos.max },
      top: u.bbox.top,
      yF: Math.round(yF * 10) / 10,
      yP: Math.round(yP * 10) / 10,
      redAtF: window.__gcRowColor(sel, yF, 'red'),
      orangeAtP: window.__gcRowColor(sel, yP, 'orange'),
      redRows: window.__gcColorRows(sel, 'red', 0.4),
      orangeRows: window.__gcColorRows(sel, 'orange', 0.4),
      labelInk: window.__gcLabelInk(sel, Math.min(yF, yP)),
      redAtP: window.__gcRowColor(sel, yP, 'red'),
      orangeAtF: window.__gcRowColor(sel, yF, 'orange'),
      labels: window.__gcLabelStack(sel, Math.min(yF, yP)),
      series: u.series.map((x) => x.label),
    };
  }, [force, pos]);

/** Wait until the axis is still on its setpoint (full-precision live samples). */
async function settleOnSetpoint(page) {
  let last = null;
  let still = 0;
  return until(page, 'the axis settling on its setpoint', async () => {
    const s = await live(page);
    if (!s) return null;
    const ok = Math.abs(s.machinePosition - s.machineSetpoint) < 0.01 && last !== null && Math.abs(s.machinePosition - last) < 0.002;
    last = s.machinePosition;
    still = ok ? still + 1 : 0;
    return still >= 3 ? s : null;
  }, { timeoutMs: 15_000, pollMs: 150 });
}

async function mainScenario(H) {
  const ID = 'HIL-GAPS-CONNECT';
  const IDS = ['HIL-CONN-02', 'HIL-CONN-01', 'HIL-LIVE-02', 'HIL-LIVE-05', 'HIL-CONN-10'];
  const { assert } = H;
  const v = H.verdicts(ID);
  const b = book(v, ID, IDS);
  const { browser, page, errors } = await newSilPage();
  let failure = null;
  try {
    await page.addInitScript(installGcHooks, { bridgeUrl: BRIDGE_URL, noGrants: true });
    // Control first, so its code-split chunk is loaded before the connect.
    await page.goto(`${APP_URL}#/control`);
    await page.getByText('Connect a device to see live data.').waitFor({ timeout: DEVICE_WAIT_MS });
    await markAppLog(page, `scenario ${ID}`);
    await nav(page, 'Connect');
    await page.getByRole('heading', { name: 'Connect', exact: true }).waitFor({ timeout: DEVICE_WAIT_MS });

    // ── HIL-CONN-02, before connecting: rates, hint, labels, Refresh ──
    const c2 = {};
    const baud = page.locator('label.field', { hasText: 'Baud rate' }).locator('select');
    const hint = page.getByText('Hardware contract is 2,000,000 baud.');
    c2.options = await baud.evaluate((s) => [...s.options].map((o) => [o.value, (o.textContent ?? '').trim()]));
    c2.default = await baud.inputValue();
    c2.hintAtDefault = await hint.count();
    c2.hintFor = {};
    for (const [val] of c2.options) {
      if (val === '2000000') continue;
      await baud.selectOption(val);
      c2.hintFor[val] = await hint.waitFor({ timeout: 2000 }).then(() => true, () => false);
    }
    await baud.selectOption('2000000');
    c2.hintBack = await hint.waitFor({ state: 'detached', timeout: 2000 }).then(() => 0, async () => hint.count());
    const primary = page.getByTestId('connect-device');
    const granted = page.getByTestId('connect-granted');
    c2.primaryNoGrants = ((await primary.textContent()) ?? '').trim();
    c2.grantedNoGrants = await granted.count();
    await page.evaluate(() => {
      window.__gc.noGrants = false;
      sessionStorage.setItem('gc.grants', '1');
    });
    await press(page.getByRole('button', { name: 'Refresh', exact: true }));
    c2.refreshFound = await granted.first().waitFor({ timeout: 5000 }).then(() => true, () => false);
    const grantedRows = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('[data-testid="connect-granted"]')].map((btn) => (btn.parentElement?.querySelector('span')?.textContent ?? '').trim()));
    c2.rows = await grantedRows();
    c2.primaryWithGrant = ((await primary.textContent()) ?? '').trim();
    c2.hintText = ((await page.getByTestId('control-port-hint').textContent().catch(() => '')) ?? '').trim();

    // Watch the connect from here: the Connect controls, the first readout
    // values, the Responding badge and the status line.
    await page.evaluate(() => {
      const w = { snaps: [], first: {}, labels: null, resp: [], status: [], clickAt: null };
      window.__gcWatch = w;
      const snap = () => {
        const p = document.querySelector('[data-testid="connect-device"]');
        if (p) {
          const refresh = [...document.querySelectorAll('button')].find((x) => (x.textContent ?? '').trim() === 'Refresh');
          const g = [...document.querySelectorAll('[data-testid="connect-granted"]')];
          const s = { text: (p.textContent ?? '').trim(), primary: p.disabled, refresh: refresh ? refresh.disabled : null, granted: g.length ? g.every((x) => x.disabled) : null };
          const last = w.snaps[w.snaps.length - 1];
          if (!last || JSON.stringify(last) !== JSON.stringify(s)) w.snaps.push(s);
        }
        const panel = [...document.querySelectorAll('.panel')].find((x) => (x.querySelector('h2')?.textContent ?? '') === 'Readouts');
        if (panel) {
          const rs = [...panel.querySelectorAll('.readout')];
          if (!w.labels) w.labels = rs.map((r) => (r.querySelector('.label')?.textContent ?? '').trim());
          for (const r of rs) {
            const l = (r.querySelector('.label')?.textContent ?? '').trim();
            if (!(l in w.first)) w.first[l] = (r.querySelector('.value')?.textContent ?? '').trim();
          }
        }
        const rb = document.querySelector('[data-testid="responding"]');
        const rt = rb ? (rb.textContent ?? '').trim() : null;
        if (w.resp.length === 0 || w.resp[w.resp.length - 1][1] !== rt) w.resp.push([performance.now(), rt]);
        const st = (document.querySelector('.statusbar > span.muted')?.textContent ?? '').trim();
        if (w.status.length === 0 || w.status[w.status.length - 1][1] !== st) w.status.push([performance.now(), st]);
      };
      new MutationObserver(snap).observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
      document.addEventListener('click', (e) => {
        if (e.target instanceof Element && e.target.closest('[data-testid="connect-granted"]') && w.clickAt === null) w.clickAt = performance.now();
      }, true);
    });

    // ── The connect (HIL-CONN-01): the control port's granted row, then Control at once ──
    await press(boardGrantedPort(page));
    await nav(page, 'Control');
    await page.locator('.dot.connected').waitFor({ timeout: 10_000 });
    await awaitResponding(page);
    await H.assertOnControlPort(page);
    const watch = await page.evaluate(() => {
      const w = window.__gcWatch;
      const at = (pred) => w.resp.find(([, t]) => pred(t))?.[0] ?? null;
      const fwAt = w.status.find(([, s]) => s.includes(' · fw '))?.[0] ?? null;
      return {
        snaps: w.snaps, first: w.first, labels: w.labels, clickAt: w.clickAt,
        respondingAt: at((t) => t === 'Responding'), fwAt, resp: w.resp.map(([t, s]) => [Math.round(t - (w.clickAt ?? 0)), s]),
      };
    });
    const label = await statusLabel(page);
    const fw = (label.match(new RegExp(`^Connected · ${PORT_LABEL} · fw (\\S+)$`)) ?? [])[1] ?? null;
    const c1 = {
      label,
      fw,
      responding: await respondingText(page),
      connectToRespondingMs: watch.respondingAt !== null && watch.clickAt !== null ? Math.round(watch.respondingAt - watch.clickAt) : null,
      connectToFwMs: watch.fwAt !== null && watch.clickAt !== null ? Math.round(watch.fwAt - watch.clickAt) : null,
    };
    c1.values = {};
    for (const r of READOUTS) c1.values[r] = await readoutText(page, r);
    // The readouts update: the live buffer and the Machine Force readout.
    const count0 = await liveCount(page);
    const t0 = (await live(page))?.t ?? null;
    await waitPageTime(page, 1000);
    c1.countRise = (await liveCount(page)) - count0;
    c1.tAdvance = ((await live(page))?.t ?? NaN) - t0;
    const force0 = await readoutText(page, 'Machine Force');
    c1.forceChanged = await until(page, 'the Machine Force readout changing', async () => {
      const f = await readoutText(page, 'Machine Force');
      return f !== force0 ? `${force0} → ${f}` : null;
    }, { timeoutMs: 5000, pollMs: 100 }).catch(() => null);
    // The protocol, as the Firmware page reads it.
    await nav(page, 'Firmware');
    c1.fwProtocol = await page.getByTestId('fw-protocol').waitFor({ timeout: DEVICE_WAIT_MS })
      .then(async () => ((await page.getByTestId('fw-protocol').textContent()) ?? '').replace(/\s+/g, ' ').trim(), () => null);
    // The Connect screen while connected.
    await nav(page, 'Connect');
    await page.getByRole('button', { name: 'Disconnect' }).waitFor({ timeout: 5000 }).catch(() => {});
    c1.disconnectVisible = await page.getByRole('button', { name: 'Disconnect' }).isVisible();
    c1.portLine = ((await page.locator('.panel p.muted').last().textContent()) ?? '').replace(/\s+/g, ' ').trim();
    c1.connectBadge = ((await page.locator('.panel .badge').first().textContent()) ?? '').trim();
    c1.hint = await page.getByTestId('control-port-hint').isVisible();
    c2.selectDisabledConnected = await baud.isDisabled();
    console.log(`    [conn] ${JSON.stringify({ ...c1, values: undefined })} resp ${JSON.stringify(watch.resp.slice(0, 6))}`);

    await b.check('HIL-CONN-01', async () => {
      assert(c1.fw, `the status bar read '${c1.label}', not 'Connected · ${PORT_LABEL} · fw <version>'`);
      assert(c1.responding === 'Responding', `the badge read '${c1.responding}'`);
      assert(c1.hint, 'Connect showed no control-port-hint');
      assert(c1.fwProtocol === '5 · this app speaks 5', `fw-protocol read '${c1.fwProtocol}', not '5 · this app speaks 5'`);
      assert(c1.disconnectVisible, 'Connect showed no Disconnect while connected');
      assert(c1.portLine === `${PORT_LABEL} · firmware ${c1.fw}`, `Connect read '${c1.portLine}', not '${PORT_LABEL} · firmware ${c1.fw}'`);
      assert(c1.connectBadge === 'Responding', `Connect's badge read '${c1.connectBadge}'`);
      // The rate itself is HIL-LIVE-02's claim; here the readouts must keep updating.
      assert(c1.countRise >= 30 && c1.tAdvance > 0.9, `the live buffer took ${c1.countRise} samples in 1 s (t +${f3(c1.tAdvance)} s)`);
      assert(c1.forceChanged, `the Machine Force readout stayed '${force0}' for 5 s`);
      assert(c1.connectToRespondingMs !== null && c1.connectToRespondingMs < 10_000, `connect to Responding took ${c1.connectToRespondingMs} ms`);
      return `pressed the control port's '${PORT_LABEL}' row Connect (control-port-hint shown): '${c1.label}', '${c1.responding}', ` +
        `fw-protocol '${c1.fwProtocol}'; Connect shows Disconnect and '${c1.portLine}'; +${c1.countRise} samples in 1 s, Machine Force ${c1.forceChanged}; ` +
        `connect to Responding ${c1.connectToRespondingMs} ms, to the fw label ${c1.connectToFwMs} ms (no reset: a connect, not a boot)`;
    });

    // ── HIL-LIVE-02 (and HIL-LIVE-05 inside its 60 s window) ──
    await nav(page, 'Control');
    await page.locator('.readout').first().waitFor({ timeout: DEVICE_WAIT_MS });
    const l2 = { labels: watch.labels, first: watch.first, values: c1.values };
    await startStreamMonitor(page);
    const windowStart = await pageClock(page);

    const l5 = {};
    const combined = page.getByTestId('live-combined-chart');
    const machineBtn = combined.getByRole('button', { name: 'Machine', exact: true });
    const sampleBtn = combined.getByRole('button', { name: 'Sample', exact: true });
    const cls = async (l) => (await l.getAttribute('class')) ?? '';
    // (a) the coordinate toggle, and the series each mode plots
    l5.toggle = { start: [await cls(machineBtn), await cls(sampleBtn)] };
    await press(sampleBtn);
    await until(page, 'Sample going active', async () => (await cls(sampleBtn)).includes('active'), { timeoutMs: 3000 }).catch(() => {});
    l5.toggle.sample = [await cls(machineBtn), await cls(sampleBtn)];
    l5.toggle.sampleSeries = (await plotNow(page))?.series ?? null;
    await press(machineBtn);
    await until(page, 'Machine going active', async () => (await cls(machineBtn)).includes('active'), { timeoutMs: 3000 }).catch(() => {});
    l5.toggle.machine = [await cls(machineBtn), await cls(sampleBtn)];
    l5.toggle.machineSeries = (await plotNow(page))?.series ?? null;
    // (b) pause and resume
    const pause = combined.getByTestId('chart-pause');
    await waitPageTime(page, 500);
    l5.pause = { label0: ((await pause.textContent()) ?? '').trim() };
    await press(pause);
    l5.pause.label1 = ((await pause.textContent()) ?? '').trim();
    await waitPageTime(page, 200);
    const p1 = await plotNow(page);
    const lv1 = await live(page);
    await waitPageTime(page, 1000);
    const p2 = await plotNow(page);
    const lv2 = await live(page);
    l5.pause.frozen = { xMax: [p1?.xMax, p2?.xMax], hash: [p1?.hash, p2?.hash], liveAdvanced: (lv2?.t ?? 0) - (lv1?.t ?? 0) };
    l5.pause.responding = await respondingText(page);
    await press(pause);
    l5.pause.label2 = ((await pause.textContent()) ?? '').trim();
    l5.pause.resumed = await until(page, 'the chart moving again', async () => {
      const p3 = await plotNow(page);
      return p3 && p3.xMax !== p2?.xMax && p3.hash !== p2?.hash ? p3 : null;
    }, { timeoutMs: 1000, pollMs: 50 }).then((p3) => ({ xMax: p3.xMax }), () => null);
    // (c) hovering: a vertical cursor line and a value tooltip
    const box = await combined.locator('.u-over').first().boundingBox().catch(() => null);
    if (box) {
      await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5);
      await waitPageTime(page, 300);
    }
    l5.hover = await page.evaluate((sel) => {
      const root = document.querySelector(sel);
      const vis = (el) => Boolean(el) && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden';
      const tip = root?.querySelector('.u-tooltip') ?? document.querySelector('.u-tooltip');
      return {
        cursorX: vis(root?.querySelector('.u-cursor-x')),
        tooltip: vis(tip),
        tooltipText: (tip?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 120),
      };
    }, COMBINED);
    await page.mouse.move(5, 5);
    // (d) a 2 mm jog moves the plotted position, and Setpoint plots the commanded trajectory
    await enableMotion(page);
    await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').fill('2');
    await page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input').fill('5');
    await settleOnSetpoint(page);
    await waitPageTime(page, 200);
    const before = await plotNow(page);
    await press(page.getByRole('button', { name: '+ Jog up' }));
    // Mid-jog: the plot's Setpoint against the store's commanded position and the move's end.
    l5.mid = await until(page, 'the jog under way', async () => {
      const s = await live(page);
      if (!s || Math.abs(s.machinePosition - (before?.pos ?? 0)) < 0.6) return null;
      const p = await page.evaluate((sel) => {
        const u = window.__gcPlot(sel);
        const n = u?.data?.[0]?.length ?? 0;
        return n ? { setpoint: u.data[2][n - 1], expected: u.data[3]?.[n - 1] ?? null } : null;
      }, COMBINED);
      return p ? { ...p, commanded: s.machineCommanded, target: s.machineSetpoint, pos: s.machinePosition } : null;
    }, { timeoutMs: 5000, pollMs: 50 }).catch(() => null);
    const landed = await settleOnSetpoint(page);
    await waitPageTime(page, 300);
    const after = await plotNow(page);
    l5.jog = { before: before?.pos, after: after?.pos, landed: landed?.machinePosition, setpoint: landed?.machineSetpoint };
    await press(page.getByRole('button', { name: 'Disable motion' }));
    await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
    // The rest of the 60 s.
    while ((await windowStart.elapsed()) < 60_000) await waitPageTime(page, 500);
    const stream = await stopStreamMonitor(page);
    l2.stream = stream;
    // (e) the window, once the live buffer holds more than a minute
    await until(page, 'a full live buffer', async () => (await liveCount(page)) >= 6000, { timeoutMs: 30_000, pollMs: 500 }).catch(() => {});
    await waitPageTime(page, 2000);
    const w60 = await plotNow(page);
    l5.window = { xMin: w60?.xMin, xMax: w60?.xMax, span: (w60?.xMax ?? NaN) - (w60?.xMin ?? NaN), count: await liveCount(page) };
    // The stream stops with the port held open: what arrives is dropped.
    const mute = await page.evaluate(async () => {
      const state = () => (document.querySelector('[data-testid="responding"]')?.textContent ?? '(no badge)').trim();
      const wait = async (pred, ms) => {
        const t0 = performance.now();
        while (performance.now() - t0 < ms) {
          if (pred(state())) return Math.round(performance.now() - t0);
          await new Promise((r) => setTimeout(r, 20));
        }
        return null;
      };
      window.__gc.mute = true;
      const offMs = await wait((s) => s === 'Not responding', 5000);
      const dotConnected = document.querySelectorAll('.dot.connected').length;
      window.__gc.mute = false;
      const backMs = await wait((s) => s === 'Responding', 5000);
      return { offMs, dotConnected, backMs, dropped: window.__gc.droppedRx };
    });
    l2.mute = mute;
    console.log(`    [live] ${JSON.stringify({ stream, mute, first: l2.first })}`);

    {
      // Everything but the rate, then the rate against what this link allows.
      const problems = [];
      if (JSON.stringify(l2.labels) !== JSON.stringify(READOUTS)) problems.push(`readouts ${JSON.stringify(l2.labels)}, not ${JSON.stringify(READOUTS)}`);
      const notDash = Object.entries(l2.first ?? {}).filter(([, t]) => !t.startsWith('—'));
      if (Object.keys(l2.first ?? {}).length !== READOUTS.length || notDash.length) problems.push(`first values seen ${JSON.stringify(l2.first)} (wanted '—' until the first sample)`);
      const bad = Object.entries(l2.values).filter(([, t]) => !/^-?\d+\.\d{3}\s/.test(t));
      if (bad.length) problems.push(`not 3 dp: ${JSON.stringify(bad)}`);
      if (stream.spanMs < 59_000) problems.push(`HARNESS: watched ${stream.spanMs} ms, not 60 s`);
      if (stream.maxGapMs > 250) problems.push(`a ${stream.maxGapMs} ms gap between samples (at ${stream.gapEndAtMs} ms)`);
      if (stream.notResponding.length) problems.push(`the badge left Responding: ${JSON.stringify(stream.notResponding)}`);
      if (!(mute.offMs !== null && mute.offMs <= 2600)) problems.push(`with the stream stopped, 'Not responding' after ${mute.offMs} ms (wanted <= 2.5 s)`);
      if (mute.dotConnected !== 1) problems.push('the stream stopping dropped the connection');
      if (mute.backMs === null) problems.push("'Responding' never came back when the stream resumed");
      const rate = (stream.n / stream.streamMs) * 1000;
      const rtt = stream.link.rttMs;
      // One request in flight at a time (Protocol/MaDProtocol.yaml, "Priority Model"): a poll
      // cannot go out before the last one's reply, so the link's round trip caps the rate.
      const cap = rtt.p50 ? 1000 / rtt.p50 : Infinity;
      const facts = `${stream.n} samples in ${(stream.streamMs / 1000).toFixed(1)} s = ${rate.toFixed(1)}/s; link: ${stream.link.txPerS} frames/s out, ` +
        `round trip p10/p50/p90 ${rtt.p10}/${rtt.p50}/${rtt.p90} ms (cap ${cap.toFixed(0)}/s), bridge drain-ack p50 ${stream.link.ackMs.p50} ms; ` +
        `largest gap ${stream.maxGapMs} ms (at ${stream.gapEndAtMs} ms), Responding throughout; six readouts '—' first, then ${Object.values(l2.values).join(' | ')}; ` +
        `stream stopped with the port open: 'Not responding' after ${mute.offMs} ms, connection kept, 'Responding' ${mute.backMs} ms after it resumed`;
      if (problems.length) b.fail('HIL-LIVE-02', `${problems.join('; ')} [${facts}]`);
      else if (rate >= 90) b.pass('HIL-LIVE-02', facts);
      else if (cap < 95) {
        b.benchLimit('HIL-LIVE-02', `${rate.toFixed(1)}/s, not >= 90: the polls are stop-and-wait and this bench's link (the control FTDI via ` +
          `hw-ws-bridge) takes a median ${rtt.p50} ms per round trip, so at most ${cap.toFixed(0)}/s can arrive; ` +
          `every other part holds. ${facts}`);
      } else b.fail('HIL-LIVE-02', `${rate.toFixed(1)}/s although the link's round trip allows ${cap.toFixed(0)}/s [${facts}]`);
    }

    // (f) limit lines: Machine mode from the profile, Sample mode from the sample profile
    const cfg = H.machine().config ?? {};
    const tensile = Number(cfg['Tensile Force Max (N)']);
    const posMax = Number(cfg['Position Max (mm)']);
    l5.machineLines = await limitLines(page, tensile, posMax);
    await combined.screenshot({ path: join(ARTIFACTS, `${ID}_chart-machine.png`) }).catch(() => {});
    const LIMIT_SAMPLE = { serial: 'GC-Limits', maxForce: 2, maxVelocity: 25, maxDisplacement: 10, sampleWidth: 4, sampleThickness: 1.5 };
    const sp0 = await samplePosNow(page);
    await H.seedProfiles(page, { sample: LIMIT_SAMPLE, motion: { name: 'GC-Idle', moves: [MOVE(sp0 + 5, 2)] } });
    // The chart draws the limits of the sample profile the machine holds: apply it.
    // Control lists the folder's profiles when it mounts: through About, as selectProfiles does.
    await page.goto(`${APP_URL}#/about`);
    await page.goto(`${APP_URL}#/control`);
    const limitsChoice = page.getByTestId('sample-limits-choice');
    await limitsChoice.locator('option[value="s-GC-Limits"]').waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
    await limitsChoice.selectOption('s-GC-Limits');
    await press(page.getByTestId('apply-sample-profile'));
    await until(page, 'the machine to hold GC-Limits', async () =>
      /^GC-Limits: /.test((await page.getByTestId('sample-limits-active').textContent()) ?? ''),
    { timeoutMs: DEVICE_WAIT_MS });
    await combined.getByRole('button', { name: 'Sample', exact: true }).waitFor({ timeout: DEVICE_WAIT_MS });
    await press(combined.getByRole('button', { name: 'Sample', exact: true }));
    await until(page, 'the Sample chart', async () => {
      const p = await plotNow(page);
      return p && !p.series.includes('Setpoint') && p.n > 0;
    }, { timeoutMs: 5000 }).catch(() => {});
    await waitPageTime(page, 300);
    l5.sampleLines = await limitLines(page, Math.min(LIMIT_SAMPLE.maxForce, tensile), Math.min(LIMIT_SAMPLE.maxDisplacement, posMax));
    await combined.screenshot({ path: join(ARTIFACTS, `${ID}_chart-sample.png`) }).catch(() => {});
    await press(combined.getByRole('button', { name: 'Machine', exact: true }));
    console.log(`    [chart] ${JSON.stringify(l5)}`);

    await b.check('HIL-LIVE-05', async () => {
      const problems = [];
      const t = l5.toggle;
      if (!(t.start[0].includes('active') && !t.start[1].includes('active'))) problems.push(`toggle at start: Machine '${t.start[0]}', Sample '${t.start[1]}'`);
      if (!(t.sample[1].includes('active') && !t.sample[0].includes('active'))) problems.push(`after Sample: Machine '${t.sample[0]}', Sample '${t.sample[1]}'`);
      if (!(t.machine[0].includes('active') && !t.machine[1].includes('active'))) problems.push(`after Machine: Machine '${t.machine[0]}', Sample '${t.machine[1]}'`);
      const wantMachine = ['t', 'Position', 'Setpoint', 'Expected', 'Force'];
      const wantSample = ['t', 'Position', 'Force'];
      if (JSON.stringify(t.machineSeries) !== JSON.stringify(wantMachine)) problems.push(`Machine mode plots ${JSON.stringify(t.machineSeries)}, not ${JSON.stringify(wantMachine)}`);
      if (JSON.stringify(t.sampleSeries) !== JSON.stringify(wantSample)) problems.push(`Sample mode plots ${JSON.stringify(t.sampleSeries)}, not ${JSON.stringify(wantSample)}`);
      const m = l5.mid;
      if (!m) problems.push('no mid-jog sample to compare the Setpoint series with');
      else if (!(Math.abs(m.setpoint - m.commanded) <= 0.3 && Math.abs(m.setpoint - m.target) > 0.3)) {
        problems.push(`mid-jog the Setpoint series read ${f3(m.setpoint)} mm: the commanded trajectory is ${f3(m.commanded)}, the move's end ${f3(m.target)}`);
      }
      const p = l5.pause;
      if (!(p.label0 === '⏸ Pause' && p.label1 === '▶ Resume' && p.label2 === '⏸ Pause')) problems.push(`pause labels ${p.label0} → ${p.label1} → ${p.label2}`);
      if (!(p.frozen.xMax[0] === p.frozen.xMax[1] && p.frozen.hash[0] === p.frozen.hash[1])) problems.push(`paused, the chart still moved (${JSON.stringify(p.frozen)})`);
      if (!(p.frozen.liveAdvanced > 0.9)) problems.push(`paused, the live buffer stopped too (+${f3(p.frozen.liveAdvanced)} s)`);
      if (p.responding !== 'Responding') problems.push(`paused, the badge read '${p.responding}'`);
      if (!p.resumed) problems.push('after Resume the chart did not move within 1 s');
      if (!(l5.hover.cursorX && l5.hover.tooltip)) problems.push(`hovering the chart: cursor line ${l5.hover.cursorX}, tooltip ${l5.hover.tooltip}`);
      const j = l5.jog;
      const dj = (j.after ?? NaN) - (j.before ?? NaN);
      if (!(Math.abs(dj - 2) <= 0.25)) problems.push(`a +2 mm jog moved the plotted position by ${f3(dj)} mm (${f3(j.before)} → ${f3(j.after)}; machine at ${f3(j.landed)})`);
      const w = l5.window;
      if (!(Math.abs(w.span - 60) <= 1)) problems.push(`the window spans ${f3(w.span)} s (${f3(w.xMin)}..${f3(w.xMax)}, buffer ${w.count})`);
      const lines = [['Machine', l5.machineLines, tensile, posMax], ['Sample', l5.sampleLines, Math.min(LIMIT_SAMPLE.maxForce, tensile), Math.min(LIMIT_SAMPLE.maxDisplacement, posMax)]];
      for (const [mode, L, fMax, pMax] of lines) {
        if (!L) {
          problems.push(`${mode}: no chart`);
          continue;
        }
        if (!(Math.abs(L.force.max - fMax) < 1e-9)) problems.push(`${mode}: the force scale tops out at ${L.force.max}, not the Max Force ${fMax}`);
        if (!(Math.abs(L.pos.max - pMax) < 1e-9)) problems.push(`${mode}: the position scale tops out at ${L.pos.max}, not the Max Position ${pMax}`);
        if (Math.abs(L.yF - L.yP) < 2) {
          // Both limits on one row (each axis ranged up to its own limit): the
          // row interleaves their dashes, so each colour holds a share of it,
          // and their labels stack one label-height apart (refLineLayout.ts).
          const red = Math.max(L.redAtF?.frac ?? 0, L.redAtP?.frac ?? 0);
          const orange = Math.max(L.orangeAtP?.frac ?? 0, L.orangeAtF?.frac ?? 0);
          if (!(red >= 0.2 && orange >= 0.2)) {
            problems.push(`BUG-47: ${mode}: the Max Force (${fMax} N) and Max Position (${pMax} mm) lines share row y ${L.yP} but ${Math.round(red * 100)}% of it is red and ${Math.round(orange * 100)}% orange (want each >= 20%)`);
          }
          const lb = L.labels;
          const apart = lb?.red?.row != null && lb?.orange?.row != null ? Math.abs(lb.red.row - lb.orange.row) : null;
          if (!(lb && lb.red.n > 20 && lb.orange.n > 20 && apart >= 0.7 * lb.labelPx)) {
            problems.push(`BUG-47: ${mode}: the two limit labels are not stacked one label-height apart (${JSON.stringify(lb)})`);
          }
          continue;
        }
        if (!(L.orangeAtP?.frac >= 0.4)) problems.push(`${mode}: no Max Position line (#ffb454) at y ${L.yP} (${JSON.stringify(L.orangeAtP)})`);
        if (!(L.redAtF?.frac >= 0.4)) {
          problems.push(`BUG-47: ${mode}: the Max Force line (#ff5d5d, ${fMax} N) is not visible at y ${L.yF}: ${Math.round((L.redAtF?.frac ?? 0) * 100)}% of that row is red` +
            `${Math.abs(L.yF - L.yP) < 2 ? `, because the Max Position line (${pMax} mm) is drawn over it on the same row (y ${L.yP}, the plot's top edge; ${Math.round((L.orangeAtP?.frac ?? 0) * 100)}% orange) ` +
              `and the two labels overprint (label box: ${L.labelInk?.red} red, ${L.labelInk?.orange} orange px)` : ''}`);
        }
      }
      assert(problems.length === 0, problems.join('; '));
      return `toggle sets 'active'; Machine plots ${t.machineSeries.slice(1).join('/')}, Sample ${t.sampleSeries.slice(1).join('/')}; mid-jog Setpoint ${f3(m.setpoint)} = commanded ${f3(m.commanded)} ` +
        `(move's end ${f3(m.target)}); Pause froze the chart 1 s while the buffer ran on (+${f3(p.frozen.liveAdvanced)} s) and Responding stayed; ` +
        `hover: cursor line and tooltip '${l5.hover.tooltipText}'; jog +2 mm moved the plot ${f3(dj)} mm; window ${f3(w.span)} s; ` +
        `Max Force ${tensile}/${Math.min(LIMIT_SAMPLE.maxForce, tensile)} N and Max Position ${posMax}/${Math.min(LIMIT_SAMPLE.maxDisplacement, posMax)} mm lines drawn (Machine/Sample)`;
    });

    // ── HIL-CONN-10: every page through the sidebar, and the unsaved-changes guard ──
    await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      window.__gcConn = [];
      window.__gcConnUnsub = useStore.subscribe((s, p) => {
        if (s.connection !== p.connection) window.__gcConn.push(s.connection);
      });
    });
    const fwLabel0 = await statusLabel(page);
    const visits = [];
    for (const name of ['Control', 'Settings', 'Sample profiles', 'Motion profiles', 'Test runs', 'Firmware', 'About', 'Connect']) {
      await nav(page, name);
      await waitPageTime(page, 1500);
      visits.push({
        name,
        hash: await page.evaluate(() => window.location.hash),
        connected: await page.locator('.dot.connected').count(),
        responding: await respondingText(page),
      });
    }
    // An editor holding unsaved edits: Settings with Homing Offset changed, then a sidebar link.
    await nav(page, 'Settings');
    const homing = page.locator('label.field', { hasText: /^\s*Homing Offset/ }).locator('input').first();
    await homing.waitFor({ timeout: DEVICE_WAIT_MS });
    const homing0 = await homing.inputValue();
    await homing.fill(String(Number(homing0) + 1));
    await waitPageTime(page, 300);
    await press(page.getByRole('link', { name: 'About', exact: true }));
    const guard = await page.getByRole('dialog', { name: 'Unsaved changes' }).waitFor({ timeout: 3000 }).then(() => true, () => false);
    const guardText = guard ? ((await page.getByRole('dialog', { name: 'Unsaved changes' }).textContent()) ?? '').replace(/\s+/g, ' ').trim() : '';
    if (guard) await press(page.getByTestId('unsaved-stay'));
    const stayed = await page.evaluate(() => window.location.hash);
    // Undo the edit (the device's values back in the form, no guard left).
    await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      useStore.getState().setUnsavedWork(null);
      await useStore.getState().refreshConfig();
    });
    await waitPageTime(page, 500);
    const homingBack = await homing.inputValue();
    const c10 = {
      visits,
      guard,
      guardText,
      stayed,
      homingBack,
      conn: await page.evaluate(() => window.__gcConn),
      toasts: await page.locator('.toast').allTextContents(),
      fwLabel0,
      fwLabel1: await statusLabel(page),
      errors: errors.slice(),
    };
    await page.evaluate(() => window.__gcConnUnsub?.());
    await b.check('HIL-CONN-10', async () => {
      const bad = visits.filter((x) => x.connected !== 1 || x.responding !== 'Responding');
      assert(bad.length === 0, `lost Connected/Responding on ${JSON.stringify(bad)}`);
      assert(c10.conn.length === 0, `the connection changed while navigating: ${JSON.stringify(c10.conn)}`);
      assert(!c10.toasts.some((t) => /disconnected/i.test(t)), `a disconnect toast: ${JSON.stringify(c10.toasts)}`);
      assert(c10.fwLabel1 === c10.fwLabel0, `the status line went from '${c10.fwLabel0}' to '${c10.fwLabel1}'`);
      assert(c10.errors.length === 0, `page errors: ${c10.errors.join('; ')}`);
      assert(c10.guard, "with unsaved Settings edits the sidebar's About link did not ask 'Unsaved changes'");
      assert(/#\/settings$/.test(c10.stayed), `'Stay' left Settings for ${c10.stayed}`);
      assert(c10.homingBack === homing0, `HARNESS: Homing Offset not restored (${c10.homingBack}, was ${homing0})`);
      return `${visits.map((x) => x.hash).join(' ')}: Connected and Responding 1.5 s after each, no connection change, '${c10.fwLabel1}' throughout, ` +
        `no page errors; an unsaved Settings edit then a sidebar link: '${c10.guardText.slice(0, 100)}', Stay kept ${c10.stayed}`;
    });

    // ── HIL-CONN-02, after the connect: Disconnect, reload, the list again ──
    await nav(page, 'Connect');
    await press(page.getByRole('button', { name: 'Disconnect' }));
    await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
    await page.reload();
    await page.getByRole('heading', { name: 'Connect', exact: true }).waitFor({ timeout: DEVICE_WAIT_MS });
    c2.reloadRows = await granted.first().waitFor({ timeout: 5000 }).then(() => grantedRows(), () => []);
    c2.reloadPrimary = ((await primary.textContent()) ?? '').trim();
    await waitPageTime(page, 2000);
    c2.reloadStayedDisconnected = (await page.locator('.dot.disconnected').count()) === 1;
    c2.snaps = watch.snaps;
    console.log(`    [conn-02] ${JSON.stringify(c2)}`);
    await b.check('HIL-CONN-02', async () => {
      const problems = [];
      const want = [PORT_LABEL, PROG_LABEL];
      const values = c2.options.map(([val]) => val);
      if (JSON.stringify(values) !== JSON.stringify(RATES)) problems.push(`rates ${JSON.stringify(values)}`);
      const two = c2.options.find(([val]) => val === '2000000');
      if (!two || two[1] !== '2,000,000') problems.push(`2,000,000 reads ${JSON.stringify(two)}`);
      if (c2.default !== '2000000') problems.push(`default ${c2.default}`);
      if (c2.hintAtDefault !== 0) problems.push('the hint shows at 2,000,000');
      const noHint = Object.entries(c2.hintFor).filter(([, shown]) => !shown).map(([r]) => r);
      if (noHint.length) problems.push(`no hint at ${noHint.join(', ')}`);
      if (c2.hintBack !== 0) problems.push('the hint stayed after reselecting 2,000,000');
      if (c2.primaryNoGrants !== 'Connect device' || c2.grantedNoGrants !== 0) problems.push(`with nothing granted: '${c2.primaryNoGrants}', ${c2.grantedNoGrants} rows`);
      if (!c2.refreshFound || JSON.stringify(c2.rows) !== JSON.stringify(want)) problems.push(`Refresh listed ${JSON.stringify(c2.rows)}, not ${JSON.stringify(want)}`);
      if (c2.primaryWithGrant !== 'Add device…') problems.push(`with a grant: '${c2.primaryWithGrant}'`);
      const connecting = c2.snaps.filter((s) => s.text === 'Connecting…');
      if (!connecting.length) problems.push(`never 'Connecting…' (${JSON.stringify(c2.snaps)})`);
      else if (!connecting.every((s) => s.primary && s.refresh === true && s.granted === true)) problems.push(`'Connecting…' with controls enabled: ${JSON.stringify(connecting)}`);
      if (!c2.selectDisabledConnected) problems.push('the baud select is enabled while connected');
      if (JSON.stringify(c2.reloadRows) !== JSON.stringify(want) || c2.reloadPrimary !== 'Add device…') {
        problems.push(`after Disconnect and a reload: rows ${JSON.stringify(c2.reloadRows)}, '${c2.reloadPrimary}'`);
      }
      if (!c2.reloadStayedDisconnected) problems.push('the reload connected by itself after a user Disconnect');
      assert(problems.length === 0, problems.join('; '));
      return `rates ${c2.options.map(([, t]) => t).join(', ')}, default 2,000,000; hint at each of the other 8 and gone at 2,000,000; ` +
        `'Connect device' with nothing granted, Refresh found ${JSON.stringify(c2.rows)} and 'Add device…'; during the connect ${JSON.stringify(connecting[0])}; ` +
        'select disabled while connected; after Disconnect + reload both rows are listed again, not auto-connected (granted list from the fake: real grant persistence is Chrome\'s)';
    });
  } catch (err) {
    failure = err;
  } finally {
    await motionOff(page);
    await browser.close();
    b.finish(failure);
  }
  v.settle();
  if (failure) throw failure;
}

// ── HIL-GAPS-CONNECT-LINK ───────────────────────────────────────────────────

/** A bundle to serve: E2E_GAPS_BUNDLE_DIR, the package's dist/, or one built now with `vite build`. */
function bundleDir() {
  const named = process.env.E2E_GAPS_BUNDLE_DIR;
  if (named) return { dir: named, built: false };
  const dist = join(CONTROL_DIR, 'dist');
  if (existsSync(join(dist, 'index.html'))) return { dir: dist, built: false };
  const out = join(ARTIFACTS, 'gc-bundle');
  const res = spawnSync(join(CONTROL_DIR, 'node_modules', '.bin', 'vite'), ['build', '--outDir', out, '--emptyOutDir'], {
    cwd: CONTROL_DIR,
    env: { ...process.env, MAD_FIRMWARE_RELEASE: 'off' },
    encoding: 'utf8',
    timeout: 240_000,
  });
  if (res.status !== 0 || !existsSync(join(out, 'index.html'))) {
    return { dir: null, why: `vite build failed (${res.status}): ${String(res.stderr || res.stdout || res.error).slice(-300)}` };
  }
  return { dir: out, built: true };
}

/** The bundle half of HIL-CONN-07: a replug resumes the built app by itself. */
async function bundleReplug(assert) {
  const found = bundleDir();
  if (!found.dir) return { ran: false, why: found.why };
  const { dir } = found;
  const port = Number(process.env.E2E_GAPS_BUNDLE_PORT || 5291);
  const url = `http://localhost:${port}/`;
  const child = spawn(join(CONTROL_DIR, 'node_modules', '.bin', 'vite'), ['preview', '--outDir', dir, '--port', String(port), '--strictPort', '--host', 'localhost'], {
    cwd: CONTROL_DIR,
    env: { ...process.env, MAD_FIRMWARE_RELEASE: 'off' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => {
    out += d;
  });
  child.stderr.on('data', (d) => {
    out += d;
  });
  let session = null;
  try {
    let up = false;
    for (let i = 0; i < 100 && !up; i += 1) {
      try {
        const res = await fetch(url);
        const html = await res.text();
        up = res.ok && !html.includes('/@vite/client');
      } catch {
        /* not yet */
      }
      if (!up) await sleep(200);
    }
    assert(up, `HARNESS: vite preview never served the bundle at ${url}: ${out.slice(-300)}`);
    session = await newSilPage();
    const { page, errors } = session;
    await page.addInitScript(installGcHooks, { bridgeUrl: BRIDGE_URL });
    await page.goto(`${url}#/connect`);
    await press(page.getByTestId('connect-device'));
    await page.locator('.dot.connected').waitFor({ timeout: 10_000 });
    await awaitResponding(page);
    await nav(page, 'Control');
    await until(page, 'a numeric Machine Force', async () => /^-?\d/.test(await readoutText(page, 'Machine Force')), { timeoutMs: DEVICE_WAIT_MS });
    await page.evaluate(() => {
      window.__gcReconnectClicks = 0;
      document.addEventListener('click', (e) => {
        const t = e.target instanceof Element ? e.target.closest('button') : null;
        if (t && (t.matches('[data-testid="reconnect"]') || (t.textContent ?? '').trim() === 'Reconnect')) window.__gcReconnectClicks += 1;
      }, true);
    });
    await page.evaluate(() => window.__silUnplug('control'));
    await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
    await page.locator('.toast').getByText(/disconnected/i).first().waitFor({ timeout: DEVICE_WAIT_MS });
    await waitPageTime(page, 2000);
    await page.evaluate(() => window.__silPlug('control'));
    const clock = await pageClock(page);
    await page.locator('.dot.connected').waitFor({ timeout: 10_000 });
    const reconnectMs = Math.round(await clock.elapsed());
    await awaitResponding(page);
    const force = await until(page, 'a numeric Machine Force', async () => {
      const t = await readoutText(page, 'Machine Force');
      return /^-?\d/.test(t) ? t : null;
    }, { timeoutMs: DEVICE_WAIT_MS });
    const clicks = await page.evaluate(() => window.__gcReconnectClicks);
    const held = await page.evaluate(() => window.__silOpens);
    assert(clicks === 0, `${clicks} Reconnect click(s) during the bundle's replug`);
    assert(held.programming === 0, `the bundle opened the programming port ${held.programming} time(s)`);
    assert(errors.length === 0, `bundle page errors: ${errors.join('; ')}`);
    return {
      ran: true,
      note: `bundle (vite preview of ${found.built ? 'a vite build made for this run' : dir}): connected ${reconnectMs} ms after the replug, ` +
        `Responding, Machine Force ${force}, 0 clicks, J1 never opened`,
    };
  } finally {
    await session?.browser.close().catch(() => {});
    child.kill('SIGTERM');
  }
}

async function linkScenario(H) {
  const ID = 'HIL-GAPS-CONNECT-LINK';
  const IDS = ['HIL-LINK-01', 'HIL-CONN-07', 'HIL-COMPAT-06'];
  const { assert } = H;
  const v = H.verdicts(ID);
  const b = book(v, ID, IDS);
  let failure = null;
  let A = null;
  let B = null;
  try {
    // ── HIL-LINK-01: the link drops while idle ──
    A = await newSilPage();
    const { page } = A;
    await page.addInitScript(installGcHooks, { bridgeUrl: BRIDGE_URL });
    await connectToSil(page);
    await nav(page, 'Control');
    await enableMotion(page);
    await settleOnSetpoint(page);
    const arm = await H.armBootMarker(page);
    assert(arm.marker !== null, `HARNESS: no boot marker (${arm.why})`);
    const l1 = { before: await badgeText(page, 'Motion') };
    l1.posBefore = (await posAvg(page)).mp;
    const compatBefore = tagged(await H.appLogEntries(page), 'store', 'firmware-compat');
    const compatT = compatBefore.length ? compatBefore[compatBefore.length - 1].t : 0;
    await dropLink(page);
    await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
    const lostToast = page.locator('.toast.ERROR').filter({ hasText: new RegExp(`^${LOST_TOAST.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) });
    l1.toast = await lostToast.first().waitFor({ timeout: 3000 }).then(() => true, () => false);
    l1.toasts = await page.locator('.toast').allTextContents();
    l1.status = await statusLabel(page);
    l1.reconnect = (await page.getByTestId('reconnect').count()) ? ((await page.getByTestId('reconnect').textContent()) ?? '').trim() : null;
    l1.estop = await page.getByTestId('estop').count();
    l1.compat = await page.getByTestId('firmware-compat').count();
    l1.responding = await page.getByTestId('responding').count();
    l1.liveText = await page.getByText('Connect a device to see live data.').waitFor({ timeout: 3000 }).then(() => true, () => false);
    l1.readouts = await page.locator('.readout').count();
    await nav(page, 'Connect');
    await page.getByRole('heading', { name: 'Connect', exact: true }).waitFor({ timeout: DEVICE_WAIT_MS });
    l1.lost = await page.getByText('Connection to the device was lost.').waitFor({ timeout: 3000 }).then(() => true, () => false);
    l1.fault = (await page.locator('p.fault').count()) ? ((await page.locator('p.fault').first().textContent()) ?? '').trim() : '(none)';
    l1.connectReconnect = await page.locator('.panel').getByRole('button', { name: 'Reconnect' }).count();
    await nav(page, 'Control');
    await H.clickReconnect(page);
    await awaitResponding(page);
    await H.assertOnControlPort(page);
    await page.getByText(/^Motion: (enabled|disabled)$/).waitFor({ timeout: DEVICE_WAIT_MS });
    l1.after = await badgeText(page, 'Motion');
    l1.posAfter = (await posAvg(page)).mp;
    l1.marker = await H.bootMarkerGone(page, arm.marker);
    const compatAfter = tagged(await H.appLogEntries(page), 'store', 'firmware-compat', compatT);
    l1.compatAfter = compatAfter.map((e) => e.data?.verdict);
    l1.statusAfter = await statusLabel(page);
    console.log(`    [link-01] ${JSON.stringify(l1)}`);
    await b.check('HIL-LINK-01', async () => {
      const problems = [];
      if (l1.status !== 'Disconnected') problems.push(`status '${l1.status}'`);
      if (l1.reconnect !== 'Reconnect') problems.push(`status-bar Reconnect '${l1.reconnect}'`);
      if (l1.estop !== 0) problems.push('STOP still shown');
      if (l1.responding !== 0) problems.push('the Responding badge stayed');
      if (!l1.toast) problems.push(`no ERROR toast '${LOST_TOAST}' (toasts ${JSON.stringify(l1.toasts)})`);
      if (!l1.lost) problems.push("Connect did not say 'Connection to the device was lost.'");
      if (!/^Device disconnected/.test(l1.fault)) problems.push(`Connect's error read '${l1.fault}'`);
      if (!l1.liveText || l1.readouts !== 0) problems.push(`Control: placeholder ${l1.liveText}, ${l1.readouts} readouts`);
      if (l1.compat !== 0) problems.push('the compat banner stayed');
      if (!(l1.compatAfter.length > 0 && l1.compatAfter[l1.compatAfter.length - 1] === 'ok')) problems.push(`no new compat check after Reconnect (${JSON.stringify(l1.compatAfter)})`);
      if (!/^Connected · /.test(l1.statusAfter)) problems.push(`after Reconnect: '${l1.statusAfter}'`);
      if (!(l1.before === 'Motion: enabled' && l1.after === 'Motion: enabled')) problems.push(`motion ${l1.before} before the drop, ${l1.after} after Reconnect (the machine was not reset: it should be unchanged)`);
      if (Math.abs(l1.posAfter - l1.posBefore) > 2 * COUNT_MM + 1e-6) problems.push(`Machine Position ${f3(l1.posBefore)} → ${f3(l1.posAfter)} mm across the drop (want within 2 counts)`);
      if (l1.marker.gone !== false) problems.push(`the boot marker is ${l1.marker.gone ? 'gone: the P2 reset' : 'unreadable'}`);
      assert(problems.length === 0, problems.join('; '));
      return `dropped with motion enabled: 'Disconnected' + Reconnect, no STOP/badge/banner, ERROR toast '${LOST_TOAST}', Connect '${l1.fault}' + 'Connection to the device was lost.', ` +
        `Control placeholder with 0 readouts; Reconnect: compat ${l1.compatAfter.join(',')}, '${l1.statusAfter}', ${l1.after} (no reset: boot marker kept, ` +
        `Machine Position ${(l1.posBefore).toFixed(4)} → ${(l1.posAfter).toFixed(4)} mm)`;
    });
    await motionOff(page);

    // ── HIL-CONN-07: a USB unplug and replug (the serial `connect` event) resumes the session ──
    const c7 = {};
    await page.evaluate(() => {
      window.__gcReconnectClicks = 0;
      document.addEventListener('click', (e) => {
        const t = e.target instanceof Element ? e.target.closest('button') : null;
        if (t && (t.matches('[data-testid="reconnect"]') || (t.textContent ?? '').trim() === 'Reconnect')) window.__gcReconnectClicks += 1;
      }, true);
    });
    await page.evaluate(() => window.__silUnplug('control'));
    await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
    c7.toast = await page.locator('.toast').getByText(/disconnected/i).first().waitFor({ timeout: 3000 }).then(() => true, () => false);
    await waitPageTime(page, 2000);
    const logT = Math.max(0, ...(await H.appLogEntries(page)).map((e) => e.t));
    await page.evaluate(() => window.__silPlug('control'));
    const clock = await pageClock(page);
    c7.connected = await page.locator('.dot.connected').waitFor({ timeout: 10_000 }).then(() => true, () => false);
    c7.reconnectMs = Math.round(await clock.elapsed());
    if (c7.connected) await awaitResponding(page);
    c7.force = await readoutText(page, 'Machine Force');
    c7.clicks = await page.evaluate(() => window.__gcReconnectClicks);
    c7.onControl = await H.assertOnControlPort(page).then(() => true, () => false);
    c7.reconnectLog = tagged(await H.appLogEntries(page), 'store', 'reconnect', logT).map((e) => `${e.msg}${e.data?.source ? ` (${e.data.source})` : ''}`);
    console.log(`    [conn-07] ${JSON.stringify(c7)}`);
    // One session holds the bridge at a time: this page lets go first.
    await motionOff(page);
    await A.browser.close();
    A = null;
    let bundle = { ran: false, why: 'not run' };
    let bundleErr = null;
    try {
      bundle = await bundleReplug(assert);
    } catch (err) {
      bundleErr = err;
    }
    console.log(`    [conn-07 bundle] ${bundleErr ? msg(bundleErr) : JSON.stringify(bundle)}`);
    const devNote = `dev server: unplug, then replug (the 'connect' event) → connected ${c7.reconnectMs} ms later on the control port, Responding, ` +
      `Machine Force ${c7.force}, ${c7.clicks} Reconnect clicks, store logged ${JSON.stringify(c7.reconnectLog)}`;
    const devOk = c7.toast && c7.connected && c7.onControl && c7.clicks === 0 && /^-?\d/.test(c7.force) && c7.reconnectLog.length > 0;
    if (!devOk) {
      b.fail('HIL-CONN-07', `${devNote}${c7.toast ? '' : '; no disconnect toast'}${c7.onControl ? '' : '; not on the control port'}`);
    } else if (bundleErr) {
      b.fail('HIL-CONN-07', `${devNote}; but the built bundle: ${msg(bundleErr)}`);
    } else if (!bundle.ran) {
      b.blocked('HIL-CONN-07', `the built-bundle half needs a bundle to serve: ${bundle.why} — expected: the same click-free resume. ${devNote}`);
    } else {
      await b.check('HIL-CONN-07', async () => `${devNote}; ${bundle.note}`);
    }

    // ── HIL-COMPAT-06: the wrong baud fails closed, 2,000,000 recovers ──
    B = await newSilPage();
    const pb = B.page;
    await pb.addInitScript(installGcHooks, { bridgeUrl: BRIDGE_URL, logRx: true });
    await pb.goto(`${APP_URL}#/control`);
    await pb.getByText('Connect a device to see live data.').waitFor({ timeout: DEVICE_WAIT_MS });
    await markAppLog(pb, `scenario ${ID} COMPAT-06`);
    // Profiles to press Run with, seeded before the connect (the runner lists them on mount).
    await H.seedProfiles(pb, {
      sample: { serial: 'GC-Baud', maxForce: 50, maxVelocity: 25, maxDisplacement: 50, sampleWidth: 4, sampleThickness: 1.5 },
      motion: { name: 'GC-Baud', moves: [MOVE(6, 2)] },
    });
    await nav(pb, 'Connect');
    const baud = pb.locator('label.field', { hasText: 'Baud rate' }).locator('select');
    await baud.selectOption('115200');
    await pb.evaluate(() => {
      const w = { resp: [], clickAt: null };
      window.__gcC6 = w;
      const rec = () => {
        const rb = document.querySelector('[data-testid="responding"]');
        const t = rb ? (rb.textContent ?? '').trim() : null;
        if (w.resp.length === 0 || w.resp[w.resp.length - 1][1] !== t) w.resp.push([performance.now(), t]);
      };
      new MutationObserver(rec).observe(document.body, { childList: true, subtree: true, characterData: true });
      document.addEventListener('click', (e) => {
        if (e.target instanceof Element && e.target.closest('[data-testid="connect-granted"]') && w.clickAt === null) w.clickAt = performance.now();
      }, true);
    });
    const c6 = {};
    await press(boardGrantedPort(pb));
    await pb.locator('.dot.connected').waitFor({ timeout: 10_000 });
    c6.status = await statusLabel(pb);
    await nav(pb, 'Control');
    await waitPageTime(pb, 500);
    const motionBtn = pb.getByRole('button', { name: 'Motion …' });
    c6.motionButton = { count: await motionBtn.count(), disabled: (await motionBtn.count()) ? await motionBtn.isDisabled() : null };
    const jogBtn = pb.getByRole('button', { name: '+ Jog up' });
    c6.jogs = {
      down: await pb.getByRole('button', { name: '− Jog down' }).isDisabled(),
      up: await jogBtn.isDisabled(),
      home: await pb.getByRole('button', { name: 'Home' }).isDisabled(),
      title: await jogBtn.getAttribute('title'),
    };
    c6.waiting = ((await pb.getByTestId('machine-status').textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ').trim();
    c6.banner = await pb.locator('[data-testid="firmware-compat"][data-kind="unanswered"]').waitFor({ timeout: 40_000 }).then(
      async () => ((await pb.getByTestId('firmware-compat').textContent()) ?? '').trim(), () => null);
    const sinceClick = async () => pb.evaluate(() => performance.now() - window.__gcC6.clickAt);
    while ((await sinceClick()) < 25_000) await waitPageTime(pb, 250);
    c6.resp = await pb.evaluate(() => window.__gcC6.resp.map(([t, s]) => [Math.round(t - window.__gcC6.clickAt), s]));
    c6.bytes = await pb.evaluate(() => {
      const rx = window.__gc.rx;
      let best = 0;
      let j = 0;
      let sum = 0;
      for (let i = 0; i < rx.length; i += 1) {
        sum += rx[i][1];
        while (rx[i][0] - rx[j][0] > 2000) {
          sum -= rx[j][1];
          j += 1;
        }
        best = Math.max(best, sum);
      }
      return { total: window.__gc.rxBytes, frames: rx.length, max2s: best };
    });
    let es = await H.appLogEntries(pb);
    c6.undecodable = tagged(es, 'proto', 'undecodable').map((e) => e.data?.bytes);
    c6.motionLine = await badgeText(pb, 'Motion');
    // Run test records the gauge length from a live sample, so with nothing
    // decoding at 115200 it stays disabled with the waiting text: it must not
    // be pressable, and nothing may go out. The jog buttons are disabled, so
    // the store's jog (what they call) shows the refusal and its reason.
    await selectProfiles(pb, 's-GC-Baud', 'm-GC-Baud');
    const tRun = Math.max(0, ...(await H.appLogEntries(pb)).map((e) => e.t));
    await waitPageTime(pb, 3000);
    c6.runDisabled = await pb.getByTestId('run-test').isDisabled();
    c6.runWaiting = (await pb.locator('.panel', { hasText: 'New test' }).locator('.row span.muted').allTextContents())
      .map((x) => x.trim())
      .includes('Waiting for the machine position, which gives the gauge length.');
    c6.runSent = tagged(await H.appLogEntries(pb), 'proto', 'tx', tRun)
      .map((e) => String(e.msg ?? ''))
      .filter((m) => /^WRITE_(SAMPLE_PROFILE|TEST_MOVE|TEST_RUN)\b/.test(m));
    c6.jogStore = await pb.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      return useStore.getState().manualMove(1, 2).then((res) => `resolved ${res.outcome === 'accepted'} (${res.outcome})`, (err) => `rejected ${err?.message ?? err}`);
    });
    await waitPageTime(pb, 500);
    es = await H.appLogEntries(pb);
    c6.refused = [...tagged(es, 'store', 'motion-enable-refused', tRun), ...tagged(es, 'store', 'jog-refused', tRun)]
      .map((e) => `${e.tag}: ${String(e.msg ?? '').slice(0, 70)}`);
    c6.started = tagged(es, 'proto', 'test-started', tRun).length;
    c6.ranTest = tagged(es, 'store', 'machine-state').some((e) => e.data?.testRunning === true);
    // Back to 2,000,000.
    await nav(pb, 'Connect');
    await press(pb.getByRole('button', { name: 'Disconnect' }));
    await pb.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
    await baud.selectOption('2000000');
    await press(boardGrantedPort(pb));
    await pb.locator('.dot.connected').waitFor({ timeout: 10_000 });
    c6.recovered = await awaitResponding(pb).then(() => true, (err) => msg(err));
    c6.bannerAfter = await pb.getByTestId('firmware-compat').count();
    c6.statusAfter = await statusLabel(pb);
    await nav(pb, 'Control');
    c6.enabled = await enableMotion(pb).then(() => true, (err) => msg(err));
    if (c6.enabled === true) {
      await press(pb.getByRole('button', { name: 'Disable motion' }));
      await pb.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
    }
    c6.errors = B.errors.slice();
    console.log(`    [compat-06] ${JSON.stringify({ ...c6, resp: c6.resp.slice(0, 6) })}`);
    await b.check('HIL-COMPAT-06', async () => {
      const problems = [];
      if (c6.status !== `Connected · ${PORT_LABEL}`) problems.push(`status '${c6.status}' at 115200`);
      const firstNot = c6.resp.find(([, s]) => s === 'Not responding');
      if (!firstNot || firstNot[0] > 2600) problems.push(`'Not responding' at ${firstNot?.[0]} ms`);
      const resp = c6.resp.filter(([, s]) => s === 'Responding');
      if (resp.length) problems.push(`'Responding' at 115200 (${JSON.stringify(resp)})`);
      if (!(c6.motionButton.count === 1 && c6.motionButton.disabled)) problems.push(`motion button ${JSON.stringify(c6.motionButton)}`);
      if (!(c6.jogs.down && c6.jogs.up && c6.jogs.home)) problems.push(`jog/home enabled with no state: ${JSON.stringify(c6.jogs)}`);
      if (!/^Waiting for the machine/.test(c6.waiting)) problems.push(`the machine status read '${c6.waiting}'`);
      if (!c6.banner) problems.push('no data-kind=unanswered banner within 40 s');
      // The undecodable warning needs >= 64 bytes in a 2 s window (DeviceSession.worker.ts checkUndecodableTraffic).
      if (c6.bytes.max2s >= 64 && c6.undecodable.length === 0) problems.push(`${c6.bytes.max2s} bytes arrived in 2 s with no proto/undecodable entry`);
      if (c6.bytes.max2s < 64 && c6.undecodable.length > 0) problems.push(`an undecodable entry with at most ${c6.bytes.max2s} bytes in 2 s`);
      if (!/^rejected|^resolved false/.test(c6.jogStore) || !c6.refused.some((r) => r.startsWith('jog-refused: ') && r.includes('did not say which protocol'))) problems.push(`a jog through the store: ${c6.jogStore} (${JSON.stringify(c6.refused)})`);
      if (!c6.runDisabled || !c6.runWaiting) problems.push(`Run test at 115200: ${c6.runDisabled ? 'disabled' : 'ENABLED'}, waiting text ${c6.runWaiting ? 'shown' : 'absent'}`);
      if (c6.runSent.length || c6.started || c6.ranTest) problems.push(`a test went out at 115200 (sent ${JSON.stringify(c6.runSent)}, test-started ${c6.started}, running ${c6.ranTest})`);
      if (c6.recovered !== true || c6.bannerAfter !== 0 || c6.enabled !== true) problems.push(`at 2,000,000: ${c6.recovered}, banner ${c6.bannerAfter}, enable ${c6.enabled}`);
      if (c6.errors.length) problems.push(`page errors: ${c6.errors.join('; ')}`);
      assert(problems.length === 0, problems.join('; '));
      return `115200: '${c6.status}', 'Not responding' at ${firstNot[0]} ms and never Responding in 25 s; Control 'Motion …' disabled, jogs/Home disabled ('${c6.jogs.title}'), ` +
        `'${c6.waiting}'; banner unanswered ('${c6.banner.slice(0, 60)}…'); ${c6.bytes.total} bytes received (max ${c6.bytes.max2s} in 2 s) → ${c6.undecodable.length} undecodable entries; ` +
        `Run test disabled with 'Waiting for the machine position…', nothing sent; a jog ${c6.jogStore} with ${JSON.stringify(c6.refused)}; ` +
        `Disconnect + 2,000,000: '${c6.statusAfter}', no banner, motion enabled`;
    });
  } catch (err) {
    failure = err;
  } finally {
    if (A) {
      await motionOff(A.page);
      await A.browser.close().catch(() => {});
    }
    if (B) {
      await motionOff(B.page);
      await B.browser.close().catch(() => {});
    }
    b.finish(failure);
  }
  v.settle();
  if (failure) throw failure;
}

// ── HIL-GAPS-CONNECT-RUNS ───────────────────────────────────────────────────

const stressPoints = (page) =>
  page.evaluate((sel) => {
    const u = window.__gcPlot(sel);
    return u ? (u.data?.[0]?.length ?? 0) : null;
  }, STRESS);

/** On Control during a run: the stress–strain point count every 250 ms until the machine is idle, then 1 s more. */
async function watchStress(page) {
  await page.locator(`${STRESS} canvas`).first().waitFor({ timeout: DEVICE_WAIT_MS });
  const first = await stressPoints(page);
  await page.getByText('Test: running').waitFor({ timeout: DEVICE_WAIT_MS }).catch(() => {});
  // The chart clears when the machine reports the test running: the fewest points just after.
  let atStart = await stressPoints(page);
  for (let i = 0; i < 4; i += 1) {
    await waitPageTime(page, 100);
    atStart = Math.min(atStart, await stressPoints(page));
  }
  const series = [first, atStart];
  await until(page, "'Test: idle'", async () => {
    series.push(await stressPoints(page));
    return (await badgeText(page, 'Test')) === 'Test: idle';
  }, { timeoutMs: 60_000, pollMs: 250 });
  const atIdle = await stressPoints(page);
  await waitPageTime(page, 1000);
  const later = await stressPoints(page);
  let rises = 0;
  for (let i = 1; i < series.length; i += 1) if (series[i] > series[i - 1]) rises += 1;
  return { first, atStart, series, rises, atIdle, later };
}

/** The machine position now (mm), averaged over 300 ms, and the store's machine state. */
const posAvg = (page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const xs = [];
    const t0 = performance.now();
    while (performance.now() - t0 < 300) {
      const s = globalThis.__madLive?.latest();
      if (s && Number.isFinite(s.machinePosition)) xs.push(s.machinePosition);
      await new Promise((r) => setTimeout(r, 15));
    }
    return { mp: xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN, state: useStore.getState().machineState };
  });

async function runsScenario(H) {
  const ID = 'HIL-GAPS-CONNECT-RUNS';
  const IDS = ['HIL-LIVE-06', 'HIL-LINK-02', 'HIL-SET-02'];
  const { assert } = H;
  const v = H.verdicts(ID);
  const b = book(v, ID, IDS);
  const { browser, page, errors } = await newSilPage();
  let failure = null;
  try {
    await page.addInitScript(installGcHooks, { bridgeUrl: BRIDGE_URL });
    await connectToSil(page);
    await nav(page, 'Control');
    await page.getByText(/^Motion: (enabled|disabled)$/).waitFor({ timeout: DEVICE_WAIT_MS });
    const s0 = await samplePosNow(page);
    assert(Number.isFinite(s0), 'HARNESS: no live Sample Position to place the profiles from');
    const ssMove = { name: 'GC-SS-Move', moves: [MOVE(s0 + 6, 2), MOVE(s0, 2)] };
    await H.seedProfiles(page, { sample: { serial: 'GC-SS-Zero', maxForce: 5, maxVelocity: 25, maxDisplacement: 10, sampleWidth: 0, sampleThickness: 1.5 }, motion: ssMove });
    await H.seedProfiles(page, { sample: { serial: 'GC-SS-Real', maxForce: 5, maxVelocity: 25, maxDisplacement: 10, sampleWidth: 4, sampleThickness: 1.5 }, motion: ssMove });
    await H.seedProfiles(page, {
      sample: { serial: 'GC-Drop', maxForce: 50, maxVelocity: 25, maxDisplacement: 50, sampleWidth: 4, sampleThickness: 1.5 },
      motion: { name: 'GC-LongDrop', moves: [MOVE(s0 + 40, 2)] },
    });

    // ── HIL-LIVE-06: the runner and the chart share Control (#344) ──
    const s6 = {};
    await selectProfiles(page, 's-GC-SS-Zero', 'm-GC-SS-Move');
    s6.placeholderZero = await page.getByText(SS_PLACEHOLDER).waitFor({ timeout: 5000 }).then(() => true, () => false);
    await selectProfiles(page, 's-GC-SS-Real', 'm-GC-SS-Move');
    await page.locator(`${STRESS} canvas`).first().waitFor({ timeout: DEVICE_WAIT_MS });
    s6.placeholderReal = await page.getByText(SS_PLACEHOLDER).count();
    s6.idle = [await stressPoints(page)];
    await waitPageTime(page, 1000);
    s6.idle.push(await stressPoints(page));
    s6.run1 = await startRun(page);
    s6.w1 = await watchStress(page);
    // The next test, without leaving Control: the chart clears when it starts.
    await waitPageTime(page, 1000);
    s6.run2 = await startRun(page);
    s6.w2 = await watchStress(page);
    console.log(`    [live-06] ${JSON.stringify({ ...s6, w1: { ...s6.w1, series: s6.w1.series.join(',') }, w2: { ...s6.w2, series: s6.w2.series.join(',') } })}`);
    await b.check('HIL-LIVE-06', async () => {
      const problems = [];
      if (!s6.placeholderZero) problems.push(`no '${SS_PLACEHOLDER}' with width 0`);
      if (s6.placeholderReal !== 0) problems.push('the placeholder stayed with 4 × 1.5 mm');
      if (!(s6.idle[0] === 0 && s6.idle[1] === 0)) problems.push(`idle chart held ${JSON.stringify(s6.idle)} points`);
      const { w1, w2 } = s6;
      if (!(w1.rises >= 3 && w1.atIdle > 0)) problems.push(`run 1 (${s6.run1}): points ${w1.series.join(',')} rose ${w1.rises} times`);
      if (w1.later !== w1.atIdle) problems.push(`after run 1 went idle the points went ${w1.atIdle} → ${w1.later}`);
      // Cleared when run 2 started: it opens far below run 1's count and ends on about its own (not run 1's plus its own).
      const low2 = Math.min(...w2.series);
      if (!(low2 < 0.5 * w1.atIdle && w2.atIdle < 1.5 * w1.atIdle)) {
        problems.push(`run 2 (${s6.run2}) never fell below ${low2} points and ended on ${w2.atIdle} (run 1 ended on ${w1.atIdle}): the chart did not clear when the next test started`);
      }
      if (!(w2.rises >= 3 && w2.atIdle > 0)) problems.push(`run 2: points ${w2.series.join(',')} rose ${w2.rises} times`);
      assert(problems.length === 0, problems.join('; '));
      return `width 0: placeholder; 4 × 1.5: none, 0 points idle (1 s); run ${s6.run1}: ${w1.first} → ${w1.atIdle} points (${w1.rises} rises), held at idle; ` +
        `run ${s6.run2} on the same Control screen: cleared (${w1.atIdle} → ${Math.min(...w2.series)} points once it ran), grew to ${w2.atIdle} (${w2.rises} rises)`;
    });

    // ── HIL-LINK-02: the link drops 5 s into a 40 mm @ 2 mm/s run, the runner on screen ──
    const l2 = {};
    await selectProfiles(page, 's-GC-Drop', 'm-GC-LongDrop');
    l2.name = await startRun(page);
    const runClock = await pageClock(page);
    await waitPageTime(page, 5000);
    l2.posAtDrop = (await live(page))?.machinePosition ?? null;
    l2.dropAfterMs = Math.round(await runClock.elapsed());
    await dropLink(page);
    await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
    const want = `Disconnected during ${l2.name}; the test continues on the machine. Reconnect to monitor.`;
    l2.message = await until(page, 'the runner message', async () => {
      const m = await runnerMessage(page);
      return m === want ? m : null;
    }, { timeoutMs: 3000 }).catch(() => runnerMessage(page));
    l2.runnerShown = await page.locator('.panel', { hasText: 'New test' }).count();
    l2.screen = ((await page.locator('main.main').innerText().catch(() => '')) ?? '').replace(/\s+/g, ' ').slice(0, 160);
    l2.errorsAtDrop = errors.slice();
    await waitPageTime(page, 2000);
    await H.clickReconnect(page);
    await awaitResponding(page);
    await H.assertOnControlPort(page);
    // Control after the Reconnect: the test still running, the carriage moving on along the profile.
    await nav(page, 'Control');
    await page.getByText(/^Test: (idle|running)$/).waitFor({ timeout: DEVICE_WAIT_MS });
    l2.test = await badgeText(page, 'Test');
    const a1 = await posAvg(page);
    await waitPageTime(page, 1000);
    const a2 = await posAvg(page);
    l2.pos = [a1.mp, a2.mp];
    l2.speedAfter = (a2.mp - a1.mp) / 1.3;
    l2.messageAfter = await runnerMessage(page);
    // History while it runs, then once the machine says idle.
    await openHistory(page);
    l2.badgeWhileRunning = await badgeOf(page, l2.name);
    l2.stateWhileRunning = (await posAvg(page)).state?.testRunning ?? null;
    await nav(page, 'Control');
    await until(page, "'Test: idle'", async () => (await badgeText(page, 'Test')) === 'Test: idle', { timeoutMs: 40_000, pollMs: 250 }).catch(() => {});
    l2.posEnd = (await posAvg(page)).mp;
    await openHistory(page);
    l2.badgeDone = await until(page, 'the row leaving running', async () => {
      const bdg = await badgeOf(page, l2.name);
      return bdg !== 'running' ? bdg : null;
    }, { timeoutMs: 6000 }).catch(() => badgeOf(page, l2.name));
    await press(rowOf(page, l2.name).getByRole('button', { name: /Download data/i }));
    l2.downloaded = await rowOf(page, l2.name).locator('.badge.downloaded').waitFor({ timeout: H.RUN_WAIT_MS }).then(() => true, () => false);
    const csv = l2.downloaded
      ? await page.evaluate(async (n) => {
        const { dataStore } = await import('/src/storage/DataStore.ts');
        return dataStore.readTestCsv(n);
      }, l2.name)
      : null;
    if (csv) keepArtifact(`${ID}_${l2.name}.csv`, csv);
    l2.csv = (() => {
      const lines = (csv ?? '').trim().split('\n');
      const head = (lines[0] ?? '').split(',');
      const ti = head.indexOf('time_us');
      const pi = head.indexOf('position_nm');
      const rows = lines.slice(1).map((x) => x.split(',').map(Number)).filter((r) => Number.isFinite(r[ti]) && Number.isFinite(r[pi]));
      if (rows.length < 2) return { rows: rows.length };
      const pos = rows.map((r) => r[pi] / 1e6);
      const spanS = (rows[rows.length - 1][ti] - rows[0][ti]) / 1e6;
      return { rows: rows.length, spanS, travel: Math.max(...pos) - Math.min(...pos) };
    })();
    l2.errors = errors.slice();
    console.log(`    [link-02] ${JSON.stringify(l2)}`);
    await b.check('HIL-LINK-02', async () => {
      const problems = [];
      if (l2.message !== want) {
        problems.push(
          `the runner did not say '${want}': ${l2.runnerShown ? `it read '${l2.message}'` : `Control shows no runner while disconnected ('${l2.screen}')`} ` +
            '(Control.tsx renders only "Connect a device to see live data." while disconnected, so TestRunner and its message unmount)',
        );
      }
      if (l2.errorsAtDrop.length) problems.push(`page errors at the drop: ${l2.errorsAtDrop.join('; ')}`);
      if (l2.test !== 'Test: running') problems.push(`after Reconnect Control reads '${l2.test}', not 'Test: running'`);
      if (!(l2.speedAfter > 1.5 && l2.speedAfter < 2.5)) problems.push(`after Reconnect the carriage moved at ${f3(l2.speedAfter)} mm/s (${f3(l2.pos[0])} → ${f3(l2.pos[1])}), not on along the 2 mm/s profile`);
      if (l2.badgeWhileRunning !== 'running') problems.push(`BUG-21: the row read '${l2.badgeWhileRunning}' after Reconnect while the machine still ran the test (testRunning ${l2.stateWhileRunning})`);
      if (l2.badgeDone !== 'completed') problems.push(`once the machine was idle the row read '${l2.badgeDone}', not 'completed'`);
      const c = l2.csv;
      if (!l2.downloaded || !(c.rows > 1000 && c.spanS >= 19 && Math.abs(c.travel - 40) < 0.5)) problems.push(`the full recording: downloaded ${l2.downloaded}, ${JSON.stringify(c)} (want ~20 s, 40 mm)`);
      if (l2.errors.length) problems.push(`page errors: ${l2.errors.join('; ')}`);
      const facts = `runner at the drop '${l2.message}'; after Reconnect '${l2.test}', the carriage ${f3(l2.pos[0])} → ${f3(l2.pos[1])} mm (${f3(l2.speedAfter)} mm/s), ` +
        `runner '${l2.messageAfter}'; row '${l2.badgeWhileRunning}' while it ran, '${l2.badgeDone}' once idle at ${f3(l2.posEnd)} mm; ` +
        `recording downloaded: ${c.rows} rows over ${Number(c.spanS).toFixed(1)} s, ${f3(c.travel)} mm (${f3(l2.posAtDrop)} mm at the drop, ${l2.dropAfterMs} ms in)`;
      assert(problems.length === 0, `${problems.join('; ')} [${facts}]`);
      return facts;
    });

    // ── HIL-SET-02: a reload keeps the data folder ──
    const s2 = {};
    await openHistory(page);
    // History lists the data folder's runs a moment after its heading.
    await until(page, 'History listing the runs', async () => (await page.locator('tbody tr').count()) >= 3, { timeoutMs: 10_000 }).catch(() => {});
    s2.runs = (await page.locator('tbody tr td:first-child').allTextContents()).map((x) => x.trim());
    await selectProfiles(page, 's-GC-Drop', 'm-GC-LongDrop');
    const panel = page.locator('.panel', { hasText: 'New test' });
    const optionValues = (i) => panel.locator('select').nth(i).evaluate((sel) => [...sel.options].map((o) => o.value).filter(Boolean));
    s2.samples = await optionValues(0);
    s2.motions = await optionValues(1);
    await page.addInitScript(() => {
      window.__chooseSeen = false;
      new MutationObserver(() => {
        if (document.querySelector('[data-testid="choose-data-folder"]')) window.__chooseSeen = true;
      }).observe(document, { childList: true, subtree: true });
    });
    await page.reload();
    s2.shell = await page.locator('nav.nav').waitFor({ timeout: 10_000 }).then(() => true, () => false);
    s2.chooseSeen = await page.evaluate(() => window.__chooseSeen);
    const fsLog = (await H.appLogEntries(page)).filter((e) => e.cat === 'fs' && /^folder-/.test(e.tag));
    s2.fsLog = fsLog.map((e) => `${e.tag}${e.msg ? ` ${e.msg}` : ''}`);
    await openHistory(page);
    await until(page, 'History listing the runs', async () => (await page.locator('tbody tr').count()) >= s2.runs.length, { timeoutMs: 10_000 }).catch(() => {});
    s2.runsAfter = (await page.locator('tbody tr td:first-child').allTextContents()).map((x) => x.trim());
    await nav(page, 'Control');
    await page.locator('.dot.connected').waitFor({ timeout: 15_000 }).catch(() => {});
    await until(page, 'the profiles loading', async () => (await panel.count()) > 0 && (await optionValues(0)).length >= s2.samples.length, { timeoutMs: 15_000 }).catch(() => {});
    s2.samplesAfter = (await panel.count()) ? await optionValues(0) : [];
    s2.motionsAfter = (await panel.count()) ? await optionValues(1) : [];
    console.log(`    [set-02] ${JSON.stringify(s2)}`);
    await b.check('HIL-SET-02', async () => {
      const problems = [];
      if (!s2.shell) problems.push('the app shell never rendered after the reload');
      if (s2.chooseSeen) problems.push('the gate offered "Choose data folder" after the reload');
      if (s2.fsLog.some((x) => x.startsWith('folder-chosen'))) problems.push(`a folder was chosen again: ${JSON.stringify(s2.fsLog)}`);
      if (!s2.fsLog.some((x) => x === 'folder-restore restored')) problems.push(`no folder restore logged: ${JSON.stringify(s2.fsLog)}`);
      if (s2.runs.length < 3) problems.push(`HARNESS: only ${s2.runs.length} runs before the reload`);
      const lostRuns = s2.runs.filter((n) => !s2.runsAfter.includes(n));
      if (lostRuns.length) problems.push(`runs gone after the reload: ${lostRuns.join(', ')}`);
      const lostS = s2.samples.filter((n) => !s2.samplesAfter.includes(n));
      const lostM = s2.motions.filter((n) => !s2.motionsAfter.includes(n));
      if (lostS.length || lostM.length) problems.push(`profiles gone: ${[...lostS, ...lostM].join(', ')}`);
      assert(problems.length === 0, problems.join('; '));
      return `reload: no gate choice (log ${s2.fsLog.join(', ')}); History still lists ${s2.runsAfter.join(', ')}; ` +
        `Control's runner lists samples ${s2.samplesAfter.join(', ')}; motions ${s2.motionsAfter.join(', ')}`;
    });
  } catch (err) {
    failure = err;
  } finally {
    await motionOff(page);
    await browser.close();
    b.finish(failure);
  }
  v.settle();
  if (failure) throw failure;
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  return [
    {
      id: 'HIL-GAPS-CONNECT-GATES',
      name: 'Startup gates on the bench host: unsupported browser per missing API, first-launch data folder, re-permission',
      async run() {
        const ID = 'HIL-GAPS-CONNECT-GATES';
        const IDS = ['HIL-SET-06', 'HIL-SET-01', 'HIL-SET-05'];
        const v = H.verdicts(ID);
        const b = book(v, ID, IDS);
        const browser = await chromium.launch({ channel: 'chrome', headless: true });
        let failure = null;
        try {
          await b.check('HIL-SET-06', () => capabilityGate(browser, H.assert));
          const ctx = await browser.newContext();
          await shareAppModules(ctx);
          await ctx.addInitScript(installOpfsDataDir, { dirName: OPFS_DIR, answerGate: false });
          await b.check('HIL-SET-01', () => firstLaunchGate(ctx, H.assert));
          await b.check('HIL-SET-05', () => permissionGate(ctx, H.assert));
        } catch (err) {
          failure = err;
        } finally {
          await browser.close();
          b.finish(failure);
        }
        v.settle();
        if (failure) throw failure;
      },
    },
    {
      id: 'HIL-GAPS-CONNECT',
      name: 'Connect controls and the control port\'s Connect, six readouts at ~100 Hz, chart controls, every page keeps the session',
      run: () => mainScenario(H),
    },
    {
      id: 'HIL-GAPS-CONNECT-LINK',
      name: 'Link loss while idle and Reconnect (no reset), a replug resuming by itself (dev server and bundle), the wrong baud failing closed',
      run: () => linkScenario(H),
    },
    {
      id: 'HIL-GAPS-CONNECT-RUNS',
      name: 'Live stress–strain across two runs on Control, link loss mid-test, the data folder across a reload',
      run: () => runsScenario(H),
    },
  ];
}
