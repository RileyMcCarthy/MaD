/**
 * Shared E2E harness helpers.
 *
 * The app knows ONLY Web Serial + the File System Access picker, so its
 * normal code paths run unchanged against:
 *
 *   - `navigator.serial`: on the board route, the shim of the `chrome-cdp`
 *     node of `embsim run mad-cosim.toml` (the host on the control port, the
 *     carrier's J4 through the isolator IC2 to P53/P55, in a Chrome the
 *     board's clock meters; see "Board mode" below). Elsewhere a fake SerialPort over a WebSocket bridge (the
 *     hardware harness).
 *   - `showDirectoryPicker()` → an OPFS directory (real FileSystemDirectoryHandle,
 *     no dialog, no permission prompt), installed by `page.addInitScript`.
 *
 * Playwright comes from this package; a host Chrome is launched via channel
 * (no browser download).
 *
 * Usage (plain node script):
 *   import { newSilPage, APP_URL } from './fixtures.mjs';
 *   const { browser, page } = await newSilPage();
 *   await page.goto(APP_URL + '#/connect');
 */

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';

// Playwright is a devDependency of this package — resolve it from here.
const require = createRequire(import.meta.url);
const playwright = require('playwright');

/**
 * When MAD_COVERAGE=1 the app is built with istanbul instrumentation (see
 * vite.config.ts) and every page exposes `window.__coverage__`. Wrapping
 * `chromium` here means each scenario's coverage is harvested on browser
 * close, with no change to the scenarios themselves — they all launch through
 * this export.
 *
 * Without the wrapper, e2e runs in a separate browser process and is entirely
 * invisible to the coverage number, which is why the flashing screen read 0%
 * while nine scenarios were exercising it.
 */
const COVERAGE_DIR = process.env.MAD_COVERAGE_DIR || 'coverage/e2e';
let coverageSeq = 0;

async function harvest(page) {
  try {
    if (page.isClosed()) return;
    const data = await page.evaluate(() => window.__coverage__ ?? null);
    if (!data) return;
    await mkdir(COVERAGE_DIR, { recursive: true });
    await writeFile(join(COVERAGE_DIR, `e2e-${process.pid}-${coverageSeq++}.json`), JSON.stringify(data));
  } catch {
    /* page torn down mid-harvest; a lost sample must never fail a scenario */
  }
}

function withCoverage(browserType) {
  return {
    ...browserType,
    async launch(opts) {
      const browser = await browserType.launch(opts);
      const pages = new Set();
      const newPage = browser.newPage.bind(browser);
      browser.newPage = async (...args) => {
        const page = await newPage(...args);
        pages.add(page);
        return page;
      };
      const close = browser.close.bind(browser);
      browser.close = async (...args) => {
        for (const page of pages) await harvest(page);
        return close(...args);
      };
      return browser;
    },
  };
}

export const chromium =
  process.env.MAD_COVERAGE === '1' ? withCoverage(playwright.chromium) : playwright.chromium;

/**
 * Board mode: `CDP_URL` names the DevTools endpoint of the host's Chrome that
 * the board's run launched: the `chrome-cdp` node of `embsim run
 * mad-cosim.toml` (`make e2e-emulator`; the run prints "DevTools at
 * http://127.0.0.1:PORT" once Chrome is reached). That Chrome lives the
 * board's time: every page and dedicated worker is held to the board's clock
 * over DevTools, a 1 ms quantum at a time, and every page's
 * `navigator.serial` is the node's shim, whose one port is the host's line:
 * the control port on the carrier's J4 (USB `E2E_PORT_USB`, 0403:6001, an
 * FTDI FT232R), or, on the ROM board, the programming port on the debug
 * header J1, where the machine's Prop Plug sits (0403:6015). Either is
 * granted to every origin: the project's `granted = true`. So in this mode:
 *
 *   - pages are made in a fresh browser context per scenario, at about:blank,
 *     then navigated (Chrome holds a page made that way from birth; one made
 *     with a URL runs before the shim, and the node stops the run);
 *   - no fake serial is installed: the shim is the port, by Chrome's rules;
 *   - the cable is the node's: `dropLink()` pulls it, `restoreLink()` puts it
 *     back (`__embsim.link`, acted on at the node's next slice);
 *   - every budget is board time. A locator's `waitFor({ timeout })` counts
 *     the page's clock (see `meterLocatorWaits`), `waitPageTime()` replaces
 *     `waitForTimeout`, and `pageClock()` replaces `Date.now()` deadlines.
 *     Playwright's own timeouts run on host time, so they only back stop a
 *     hang here (`HOST_BACKSTOP_MS`);
 *   - animation frames barely run on virtual time, so Playwright's
 *     actionability checks ("stable") stall: `press()` checks the element
 *     itself and forces the click.
 *
 * Without `CDP_URL` only the board-free scenarios mean anything: they launch
 * a host Chrome against in-page fakes. The fake serial below
 * (`installFakeSerial`, over a WebSocket bridge) remains for the hardware
 * harness, `hw-read-save-config.mjs` over `tools/hw-ws-bridge.mjs`, which
 * runs in real time against a real board.
 */
export const CDP_URL = process.env.CDP_URL || '';
/** The board-touching route is up: the app runs in the Chrome the board's clock meters. */
export const BOARD = CDP_URL !== '';
/**
 * HIL mode (`E2E_ROUTE=hil`): the REAL machine. A host Chrome whose fake
 * `navigator.serial` has the machine's two ports, each a
 * `tools/hw-ws-bridge.mjs` in real time (`hilSerialArg`):
 *
 *   - the control port (`BRIDGE_URL`, USB `E2E_PORT_USB`, 0403:6001, an FTDI
 *     FT232R): the protocol, which the app connects through. Its DTR reaches
 *     no reset line, so opening it never reboots the machine: a Connect, a
 *     reload or a Reconnect finds the machine as the last scenario left it;
 *   - the programming port (`PROG_BRIDGE_URL`, USB `E2E_PROG_USB`, 0403:6015,
 *     the P2-EVAL's own FT231X on J1): the ROM loader and the firmware's debug
 *     log. Opening it pulses DTR, which resets the P2. The app opens it only
 *     to flash (the Firmware page); the harness opens it for `j1Reset`.
 *
 * A reboot is explicit: the protocol's reboot command (`hil-reset.mjs`
 * `reboot`, the app's own Reboot now) or a J1 DTR pulse (`j1Reset`). Every
 * scenario that touches a device runs on the machine as on the board, with
 * the machine's own constants (`HIL_MACHINE` in run-all.mjs) in place of the
 * SIL plant's.
 */
export const HIL = !BOARD && process.env.E2E_ROUTE === 'hil';
/** A device answers the protocol: the board's emulator, or the real machine. */
export const DEVICE = BOARD || HIL;
export const APP_URL = process.env.APP_URL || 'http://localhost:5174/';
/** Where the runner checks the dev server from: the same host, on either route. */
export const APP_URL_HOST = process.env.APP_URL_HOST || APP_URL;
export const BRIDGE_URL = process.env.BRIDGE_URL || 'ws://localhost:9999';
/** HIL: the programming port's bridge (J1; opening it resets the P2). */
export const PROG_BRIDGE_URL = process.env.E2E_PROG_BRIDGE_URL || 'ws://localhost:9998';
export const OPFS_DIR = process.env.OPFS_DIR || 'mad-e2e';

/**
 * Playwright's own timeouts (navigation, `fill`, `textContent`, a forced
 * click) are host time. In board mode they bound a hang only: what the suite
 * waits FOR is counted on the page's clock. A grant that sticks stops the
 * emulator first (its `chrome-cdp` fails the run after 30 s of host time).
 */
export const HOST_BACKSTOP_MS = Number(process.env.E2E_HOST_BACKSTOP_MS || 15 * 60_000);

/**
 * Budget for any wait that depends on the DEVICE making progress: a protocol
 * round trip, a state change, a handshake, an SD write.
 *
 * Board time on the board route (the page's clock is the board's), so it is
 * what the machine itself would take, with room: the app's own response
 * timeout is 2 s per frame, and the firmware's slowest single operations
 * (SD writes, a download's first chunk) take a few seconds. No host-speed
 * factor applies: the board running at a few percent of real time, or at a
 * fraction of that while the firmware works its SD card, slows the host's
 * clock, not this one. A healthy run never spends it: it bounds a hang, it
 * does not pace a passing test. No wait on this budget is used to prove
 * something is ABSENT, so the ceiling cannot weaken an assertion. A scenario
 * that must show an absence watches a fixed window of board time instead
 * (`waitPageTime`), sized where it is used by how soon the thing would show
 * if it happened: SERVO-stall's 2 s with no stall after re-enabling motion.
 */
export const DEVICE_WAIT_MS = 20_000;

/** Pages whose clock is the board's (board mode's). */
const metered = new WeakSet();

const hostSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The page's clock: its document (by time origin) and `performance.now()`.
 * Null while the page is between documents. Every read also books the time
 * the page has lived (`lifetimes`), which the runner reports per scenario.
 */
const lifetimes = new WeakMap();
async function pageNow(page) {
  let read;
  try {
    read = await page.evaluate(() => ({ doc: performance.timeOrigin, now: performance.now() }));
  } catch (err) {
    // A page between two documents answers nothing for a moment; a page
    // that is gone (closed, crashed, its browser stopped) never will, and a
    // wait on its clock would never end.
    if (page.isClosed() || /closed|crash|disconnected/i.test(String(err?.message ?? err))) throw err;
    return null;
  }
  const book = lifetimes.get(page);
  if (book) book.ms += advance(book, read);
  return read;
}

/**
 * How far the clock moved from `mark`'s reading to `read`, moving `mark`
 * on. A new document starts its own `performance.now()` at 0, so its whole
 * age counts (what the old one lived after its last reading is not seen).
 */
function advance(mark, read) {
  let moved = 0;
  if (mark.doc === undefined) moved = 0;
  else if (read.doc === mark.doc && read.now >= mark.now) moved = read.now - mark.now;
  else moved = read.now;
  mark.doc = read.doc;
  mark.now = read.now;
  return moved;
}

/**
 * A stopwatch on the page's own clock: the board's in board mode (the node
 * keeps the page within a quantum of it), the host's for a host Chrome.
 * Only forward time counts, so a navigation to a new document neither ends
 * nor stretches a wait.
 */
export async function pageClock(page) {
  const mark = {};
  let elapsed = 0;
  const first = await pageNow(page);
  if (first) advance(mark, first);
  return {
    async elapsed() {
      const read = await pageNow(page);
      if (read) elapsed += advance(mark, read);
      return elapsed;
    },
  };
}

/** Board time (page time) the closed pages lived since the last call: the runner's per-scenario figure. */
let livedSinceTake = 0;
export function takePageTime() {
  const ms = livedSinceTake;
  livedSinceTake = 0;
  return ms;
}

/** Wait `ms` of the page's time (`waitForTimeout`, counted on the page's clock). */
export async function waitPageTime(page, ms) {
  const clock = await pageClock(page);
  while ((await clock.elapsed()) < ms) await hostSleep(BOARD ? 25 : 10);
}

/**
 * In board mode, make a locator's `waitFor({ timeout })` count its timeout on
 * the page's clock. Playwright polls on host time; the board runs at a few
 * percent of real time, and at a fraction of that while the firmware works
 * its SD card, so a host-time budget measures the host. Every `waitFor` in
 * the suite keeps its budget, read as board time. Patched once, on the
 * Locator class; a page outside board mode (A1's and the FW scenarios' host
 * Chrome) keeps Playwright's own.
 */
let locatorWaitsMetered = false;
function meterLocatorWaits(page) {
  if (locatorWaitsMetered) return;
  locatorWaitsMetered = true;
  const proto = Object.getPrototypeOf(page.locator('html'));
  const hostWaitFor = proto.waitFor;
  proto.waitFor = async function waitFor(options = {}) {
    const owner = this.page();
    if (!metered.has(owner)) return hostWaitFor.call(this, options);
    const budget = options.timeout === 0 ? Infinity : (options.timeout ?? 30_000);
    const clock = await pageClock(owner);
    for (;;) {
      try {
        return await hostWaitFor.call(this, { ...options, timeout: 1000 });
      } catch (err) {
        if (!(err instanceof playwright.errors.TimeoutError)) throw err;
      }
      if ((await clock.elapsed()) >= budget) {
        throw new playwright.errors.TimeoutError(
          `${this} was not ${options.state ?? 'visible'} within ${budget} ms of board time`,
        );
      }
    }
  };
}

/**
 * Click the way the board route allows. Animation frames barely run on
 * virtual time, so a plain `click()` waits forever for the element to be
 * "stable"; this checks what that check protects instead: the element is
 * visible, it is enabled, and it is what the page would hit at its centre
 * (`elementFromPoint`, so a click cannot land through an overlay). Then it
 * forces the click. The budget is the page's time, as every wait here.
 */
export async function press(locator, { timeout = 15_000 } = {}) {
  const page = locator.page();
  await locator.waitFor({ state: 'visible', timeout });
  const clock = await pageClock(page);
  let why = '';
  for (;;) {
    // The element can go between reads (a modal closing): bounded reads, so
    // a gone element is 'gone' rather than a 30 s Playwright wait (longer on
    // the board, whose metered Chrome answers slowly).
    const quick = BOARD ? 10_000 : 1000;
    // eslint-disable-next-line no-await-in-loop
    const enabled = (await locator.count()) === 0 ? null : await locator.isEnabled({ timeout: quick }).catch(() => null);
    // eslint-disable-next-line no-await-in-loop
    const hit = enabled === null ? 'gone' : await locator.evaluate((el) => {
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return at && (at === el || el.contains(at)) ? '' : (at ? at.outerHTML.slice(0, 120) : 'nothing');
    }, undefined, { timeout: quick }).catch(() => 'gone');
    if (enabled && hit === '') break;
    why = hit === 'gone' ? 'gone' : enabled ? `covered by ${hit}` : 'disabled';
    // eslint-disable-next-line no-await-in-loop
    if ((await clock.elapsed()) >= timeout) {
      throw new Error(`press ${locator}: still ${why} after ${timeout} ms of page time`);
    }
    // eslint-disable-next-line no-await-in-loop
    await hostSleep(BOARD ? 25 : 10);
  }
  await locator.click({ force: true, timeout: HOST_BACKSTOP_MS });
}

/**
 * Turn motion on from Live, once the machine can take the request.
 *
 * A known machine state is not that moment. A booting board answers the
 * protocol about 27 ms of board time after its boot line, and for about the
 * next 100 ms every state it reports carries a fault: COG until the cog
 * manager's next 100 ms tick marks the cogs it has just started as running
 * (Firmware/MaDCore/src/DEV/dev_cogManager.c, BOOT to RUNNING, and the main
 * loop in Main/MaD.c), then FORCE_GAUGE_COMMUNICATION until the gauge's
 * first read; on the ISS the last faulted answer is about 130 ms after the
 * boot line (measured). Live offers a faulted machine "Disable motion"
 * (src/domain/motionControl.ts), and the app reads the machine's state once
 * a second, so a connect whose first state lands in that window shows
 * "Disable motion" for a second before it offers "Enable motion". A step
 * that looked for "Enable motion" once found none then, pressed nothing,
 * and waited for a "Motion: enabled" nobody had asked for. So this waits
 * for one of the two states it can act on, motion already on or "Enable
 * motion" offered, and presses only the second. Each wait has its own
 * ceiling on the page's clock in board mode: the device budget for the two
 * state waits, and press()'s own for the click between them.
 * e2e/enableMotion.test.ts holds it to a booting machine.
 */
export async function enableMotion(page) {
  const enable = page.getByRole('button', { name: 'Enable motion' });
  const enabled = page.getByText('Motion: enabled');
  await enable.or(enabled).first().waitFor({ timeout: DEVICE_WAIT_MS });
  if (await enable.count()) await press(enable);
  await enabled.waitFor({ timeout: DEVICE_WAIT_MS });
}

/**
 * Drop the link the app is using. The cable stays out until
 * `restoreLink()` (`clickReconnect` in run-all puts it back first).
 *
 * Board mode: the node's own cable. `__embsim.link('unplug')` is acted on at
 * the node's next slice: the port's streams error with NetworkError ("The
 * device has been lost."), `disconnect` fires, and `getPorts()` stops
 * listing it, as an unplugged FTDI does.
 *
 * The bridge's fake serial (the hardware harness) closes its socket and
 * fires `disconnect` while `getPorts()` keeps the port, so the app can
 * reconnect to the same port with nothing put back.
 */
export async function dropLink(page) {
  if (!BOARD) {
    await page.evaluate(() => window.__silDropLink());
    return;
  }
  await page.evaluate(() => globalThis.__embsim.link('unplug'));
}

/**
 * Put the cable back. Board mode: at the node's next slice the port comes
 * back as a new `SerialPort` and `connect` fires, which the app answers by
 * reconnecting to the port whose USB ids it remembers.
 */
export async function restoreLink(page) {
  if (!BOARD) return;
  await page.evaluate(() => globalThis.__embsim.link('plug'));
}

/**
 * Init script: fake `navigator.serial` over WebSockets to serial bridges
 * (`tools/hw-ws-bridge.mjs`, or the SIL bridge).
 *
 * The argument is one of:
 *
 *   - a bridge URL: one port, reporting no USB ids (the SIL bridge, and the
 *     old single-port bench);
 *   - `{ url, usb: [vendorId, productId] }`: one port reporting those ids;
 *   - `{ ports: [{ role, url, usb }], granted?, request? }`: several ports,
 *     each its own bridge, as a machine with two serial ports has (the HIL
 *     bench: `hilSerialArg()`). `getPorts()` returns the `granted` roles in
 *     that order (default: every port, in `ports` order); `requestPort()`
 *     returns the `request` role (default: the first port), as the browser's
 *     chooser would after the user picked it, or rejects with NotFoundError
 *     when `request` is null (the chooser cancelled).
 *
 * Page-side handles, for scenarios that drive the ports directly:
 *
 *   - `window.__silPorts[role]`: the SerialPort fake of each role;
 *   - `window.__silOpens[role]`: how many times each port has been opened;
 *   - `window.__silSerial.request` / `.granted`: what `requestPort()` and
 *     `getPorts()` answer from now on (change them at runtime);
 *   - `window.__silDropLink(role = first)`: severs that port's socket and
 *     fires `disconnect` for it, as an unplug does; `getPorts()` keeps it, so
 *     the app's Reconnect works against the same port;
 *   - `window.__silUnplug(role)` / `window.__silPlug(role)`: the port leaves
 *     `getPorts()` (and its socket closes) with `disconnect`, or comes back
 *     with `connect`;
 *   - `window.__silCurrentWs`, `window.__silSignals`: the first port's
 *     current socket and the modem lines last set on it (kept for the
 *     single-port callers).
 */
export function installFakeSerial(arg) {
  const spec =
    typeof arg === 'string'
      ? { ports: [{ role: 'port', url: arg, usb: null }] }
      : Array.isArray(arg.ports)
        ? arg
        : { ports: [{ role: 'port', url: arg.url, usb: arg.usb ?? null }] };
  const roles = spec.ports.map((p) => p.role);
  const firstRole = roles[0];
  const serialListeners = { connect: new Set(), disconnect: new Set() };
  function dispatchSerial(type, port) {
    for (const fn of serialListeners[type] || []) {
      try {
        fn({ type, target: port, port });
      } catch {
        /* listener error; ignore */
      }
    }
  }
  window.__silOpens = Object.fromEntries(roles.map((r) => [r, 0]));
  window.__silSerial = {
    granted: spec.granted ? [...spec.granted] : [...roles],
    request: spec.request === undefined ? firstRole : spec.request,
  };
  const sockets = {};
  function makePort({ role, url: bridgeUrl, usb }) {
    let ws;
    let readable;
    let writable;
    let control = null;
    let helloSeen = null;
    const port = {
      async open(options = {}) {
        window.__silOpens[role] += 1;
        // The baud rides on the URL so a bridge with a real port opens at it.
        const url = new URL(bridgeUrl);
        if (options.baudRate) url.searchParams.set('baud', String(options.baudRate));
        ws = new WebSocket(url.href);
        ws.binaryType = 'arraybuffer';
        control = null;
        await new Promise((resolve, reject) => {
          ws.onopen = resolve;
          ws.onerror = () => reject(new Error('bridge connection failed'));
        });
        const socket = ws;
        sockets[role] = socket;
        if (role === firstRole) window.__silCurrentWs = socket;
        let controller;
        readable = new ReadableStream({
          start(c) {
            controller = c;
          },
          cancel() {
            try {
              socket.close();
            } catch {
              /* ignore */
            }
          },
        });
        socket.onmessage = (e) => {
          // Text frames are the bridge's control channel, never serial data:
          // a hello saying it drives modem lines, then one ack per request.
          if (typeof e.data === 'string') {
            const msg = JSON.parse(e.data);
            if (msg.hello) {
              control = { pending: [] };
              helloSeen?.();
            }
            else if (msg.ack && control) control.pending.shift()?.();
            return;
          }
          try {
            controller.enqueue(new Uint8Array(e.data));
          } catch {
            /* closed */
          }
        };
        socket.onclose = () => {
          // Nothing will ack now; release whoever is waiting on a signal change.
          for (const resolve of control?.pending.splice(0) ?? []) resolve();
          try {
            controller.close();
          } catch {
            /* closed */
          }
        };
        writable = new WritableStream({
          async write(chunk) {
            if (socket.readyState !== WebSocket.OPEN) return;
            // A control bridge acks each write once the port has drained it,
            // which is the backpressure a real port's writable gives: without
            // it a flash "finishes" while the image is still in flight.
            const drained = control ? new Promise((resolve) => control.pending.push(resolve)) : null;
            socket.send(chunk);
            await drained;
          },
          close() {
            try {
              socket.close();
            } catch {
              /* ignore */
            }
          },
        });
        // A control-capable bridge says hello at once; a byte pipe says
        // nothing, so give up waiting after a moment. Writes made before the
        // hello are not acked, so none happen until this settles.
        await new Promise((resolve) => {
          helloSeen = resolve;
          setTimeout(resolve, 300);
        });
        helloSeen = null;
      },
      get readable() {
        return readable;
      },
      get writable() {
        return writable;
      },
      getInfo() {
        return usb ? { usbVendorId: usb[0], usbProductId: usb[1] } : {};
      },
      // A bridge that said hello (tools/hw-ws-bridge.mjs) drives the real
      // port's modem lines, so the firmware loader's DTR reset reaches the
      // board (on the bench only the programming port's DTR is wired to a
      // reset); resolves once the bridge has applied the change. A pure byte
      // pipe gets the change recorded only, so code that pulses DTR still runs.
      async setSignals(signals) {
        if (role === firstRole) window.__silSignals = { ...(window.__silSignals ?? {}), ...signals };
        if (!control || ws.readyState !== WebSocket.OPEN) return;
        const applied = new Promise((resolve) => control.pending.push(resolve));
        ws.send(JSON.stringify({ signals }));
        await applied;
      },
      async getSignals() {
        return { dataCarrierDetect: false, clearToSend: false, ringIndicator: false, dataSetReady: false };
      },
      async close() {
        try {
          ws?.close();
        } catch {
          /* ignore */
        }
      },
      addEventListener() {},
      removeEventListener() {},
    };
    return port;
  }
  const byRole = Object.fromEntries(spec.ports.map((p) => [p.role, makePort(p)]));
  window.__silPorts = byRole;
  const closeSocket = (role) => {
    try {
      sockets[role]?.close();
    } catch {
      /* ignore */
    }
  };
  window.__silDropLink = (role = firstRole) => {
    closeSocket(role);
    dispatchSerial('disconnect', byRole[role]);
  };
  window.__silUnplug = (role = firstRole) => {
    window.__silSerial.granted = window.__silSerial.granted.filter((r) => r !== role);
    closeSocket(role);
    dispatchSerial('disconnect', byRole[role]);
  };
  window.__silPlug = (role = firstRole) => {
    if (!window.__silSerial.granted.includes(role)) {
      // Back in its place in `ports` order, as Chrome lists a replugged port.
      window.__silSerial.granted = roles.filter((r) => r === role || window.__silSerial.granted.includes(r));
    }
    dispatchSerial('connect', byRole[role]);
  };
  Object.defineProperty(navigator, 'serial', {
    configurable: true,
    value: {
      async requestPort() {
        const role = window.__silSerial.request;
        if (role === null || !byRole[role]) throw new DOMException('No port selected by the user.', 'NotFoundError');
        // Choosing a port in Chrome's chooser grants it.
        if (!window.__silSerial.granted.includes(role)) window.__silSerial.granted.push(role);
        return byRole[role];
      },
      async getPorts() {
        return window.__silSerial.granted.map((r) => byRole[r]).filter(Boolean);
      },
      addEventListener(type, fn) {
        (serialListeners[type] ||= new Set()).add(fn);
      },
      removeEventListener(type, fn) {
        serialListeners[type]?.delete(fn);
      },
    },
  });
}

/**
 * Init script: `showDirectoryPicker` → a fresh OPFS directory.
 *
 * The app asks for a data folder before showing anything else
 * (src/ui/DataFolderGate.tsx). This answers that question the way a user
 * would, by pressing "Choose data folder" as soon as it appears, so every
 * scenario starts inside the app with a fresh folder. A scenario that wants a
 * clean folder midway still calls `chooseDataFolder`.
 *
 * Pass `{ dirName, answerGate: false }` instead of the name to leave the gate
 * up, for a scenario that walks the gate's own branches (A1).
 */
export function installOpfsDataDir(arg) {
  const { dirName, answerGate: autoAnswer = true } = typeof arg === 'string' ? { dirName: arg } : arg;
  window.showDirectoryPicker = async () => {
    const root = await navigator.storage.getDirectory();
    try {
      await root.removeEntry(dirName, { recursive: true });
    } catch {
      /* not present */
    }
    return root.getDirectoryHandle(dirName, { create: true });
  };
  const answerGate = () => {
    const button = document.querySelector('[data-testid="data-folder-gate"] [data-testid="choose-data-folder"]');
    if (button && !button.disabled) button.click();
  };
  if (autoAnswer) new MutationObserver(answerGate).observe(document, { childList: true, subtree: true });
}

/**
 * Touch the page's OPFS on HOST time, every minute, for as long as the page
 * lives.
 *
 * A board scenario's context is off the record (`browser.newContext()`), so
 * its OPFS, and with it the data folder `installOpfsDataDir` hands the app,
 * is held in memory by Chrome. Chrome drops the FILES of that in-memory OPFS
 * once about ten minutes of host time pass in which nothing touches it, and
 * keeps the directories. Measured on the board: a file written and left for
 * 13 host minutes was gone, its directories still there. A run's record sits
 * untouched from the moment the run starts until it completes, and on the
 * board 10 s of motion costs 10 to 12 minutes of host time, so the app found
 * its own run gone and the History empty (M12-linear-10mm-1, 10 mm at
 * 1 mm/s). Listing the folder within that window keeps every file.
 *
 * The period is host time on purpose: the drop counts host time, and a page
 * timer would count the board's, which can be a hundredth as fast. This
 * touches the folder and asserts nothing; the app's own data folder is a
 * folder on disk, not this one.
 */
const OPFS_KEEPALIVE_MS = 60_000;
function keepOpfsAlive(page) {
  let timer;
  const touch = () => {
    if (page.isClosed()) {
      clearInterval(timer);
      return;
    }
    void page
      .evaluate(async (dirName) => {
        const walk = async (dir) => {
          for await (const [, handle] of dir.entries()) {
            if (handle.kind === 'directory') await walk(handle);
            else await handle.getFile();
          }
        };
        const root = await navigator.storage.getDirectory();
        try {
          await walk(await root.getDirectoryHandle(dirName));
        } catch {
          /* no data folder chosen yet */
        }
      }, OPFS_DIR)
      .catch(() => {
        /* the page is navigating or gone: the next minute tries again */
      });
  };
  timer = setInterval(touch, OPFS_KEEPALIVE_MS);
  timer.unref();
  page.once('close', () => clearInterval(timer));
}

/**
 * A page for one scenario, the OPFS data folder installed.
 *
 * Board mode: a fresh context in the Chrome the board's clock meters, and a
 * page made at about:blank (scenarios navigate it). No serial fake: the
 * node's shim is the page's port. Otherwise a host Chrome with the bridge's
 * fake serial (the hardware harness). Pass { headed: true } to watch a host
 * Chrome. HIL: the page's `navigator.serial` has the machine's two ports;
 * `serial` passes `hilSerialArg` options (which ports are granted, which the
 * chooser returns).
 */
/**
 * Keep every uPlot instance the page creates in `globalThis.__uplots`, so a
 * check can read a chart's scales and series (the canvas cannot be read). It
 * wraps the dev server's pre-bundled uPlot (`/node_modules/.vite/deps/uplot.js`)
 * on its way to the page; a built bundle has no such module and is untouched.
 */
export async function keepUplots(page) {
  await page.route('**/node_modules/.vite/deps/uplot.js*', async (route) => {
    const resp = await route.fetch();
    const body = (await resp.text()).replace(
      /export\s*\{\s*uPlot as default\s*\};?/,
      'function __keptUplot(o, d, t) { const u = new uPlot(o, d, t); (globalThis.__uplots ||= []).push(u); return u; }\n' +
        'Object.setPrototypeOf(__keptUplot, uPlot); Object.assign(__keptUplot, uPlot);\nexport { __keptUplot as default };',
    );
    await route.fulfill({ response: resp, body });
  });
}

/**
 * The app's stateful modules the harness imports by their plain path
 * (`import('/src/store/useStore.ts')` in page.evaluate). After Vite has
 * hot-updated one of them, the app imports it as `<path>?t=<stamp>`, and a
 * plain import then gets a second, empty instance: a disconnected store,
 * firmware null, an empty live buffer. Answer the app's stamped request
 * with a re-export of the plain path, so the app and the harness share one
 * instance however long the dev server has been editing. None of these
 * modules has a default export, so `export *` carries them whole.
 */
const SHARED_APP_MODULES =
  /\/src\/(store\/useStore|store\/liveBuffer|device\/session|storage\/DataStore|diagnostics\/log)\.ts\?(?:[^#]*&)?t=\d+/;

export async function shareAppModules(target) {
  await target.route(SHARED_APP_MODULES, (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({
      status: 200,
      contentType: 'text/javascript',
      headers: { 'cache-control': 'no-store' },
      body: `export * from ${JSON.stringify(path)};\n`,
    });
  });
}

export async function newSilPage({ headed = false, serial = null, uplot = false } = {}) {
  let browser;
  let context;
  let page;
  if (BOARD) {
    // Attach, never launch: the emulator launched this Chrome, and closing
    // the Browser object later only disconnects.
    browser = await chromium.connectOverCDP(CDP_URL, { timeout: HOST_BACKSTOP_MS });
    // A fresh context per scenario: Chrome outlives every scenario, and a
    // shared profile would carry the app's remembered port and data folder
    // from one to the next (the app then reconnects by itself and the
    // harness's clicks land on a screen that is already moving on). Each
    // context gets a window of its own, so no scenario's page is a hidden
    // background tab, which the node meters at a higher host cost.
    context = await browser.newContext();
    await context.addInitScript(installOpfsDataDir, OPFS_DIR);
    await shareAppModules(context);
    page = await context.newPage();
    keepOpfsAlive(page);
    metered.add(page);
    lifetimes.set(page, { ms: 0 });
    meterLocatorWaits(page);
    page.setDefaultTimeout(HOST_BACKSTOP_MS);
    page.setDefaultNavigationTimeout(HOST_BACKSTOP_MS);
    // Let the board run a few slices before the scenario starts: the node
    // releases a port the previous scenario's page held at the slice after
    // that page went, so this page finds the port free.
    await waitPageTime(page, 20);
  } else {
    browser = await chromium.launch({ channel: 'chrome', headless: !headed });
    page = await browser.newPage();
    await shareAppModules(page);
    await page.addInitScript(installFakeSerial, HIL ? hilSerialArg(serial ?? {}) : BRIDGE_URL);
    await page.addInitScript(installOpfsDataDir, OPFS_DIR);
  }
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // Console output is captured too: a failure that happens before the app boots
  // (a bad import, a WASM load error) never reaches the in-page logger, so the
  // console is the only record of it.
  const consoleLines = [];
  page.on('console', (m) => {
    consoleLines.push(`${m.type()}: ${m.text()}`);
    if (consoleLines.length > 500) consoleLines.shift();
  });
  page.__madConsole = consoleLines;
  if (uplot) await keepUplots(page);

  // Scenarios close their browser in a `finally`, which runs BEFORE the runner's
  // catch — by the time a failure is handled the page is gone. So snapshot the
  // log on the way out and stash it, letting the runner dump it afterwards
  // without any change to the ~40 existing scenario bodies.
  const closeBrowser = browser.close.bind(browser);
  browser.close = async (...args) => {
    lastCapture = {
      url: safeUrl(page),
      console: consoleLines.slice(),
      log: await readAppLog(page),
    };
    // Over CDP, closing the Browser object only disconnects; the context (and
    // the page and port it holds) must be closed explicitly.
    if (context) {
      await pageNow(page);
      livedSinceTake += lifetimes.get(page)?.ms ?? 0;
      await context.close().catch(() => {});
    }
    return closeBrowser(...args);
  };

  return { browser, page, errors };
}

/** Log + console captured from the most recently closed SIL page. */
let lastCapture = null;

function safeUrl(page) {
  try {
    return page.url();
  } catch {
    return 'unknown';
  }
}

/**
 * Pull the app's merged main+worker session log out of the page.
 *
 * Returns null when the hook is absent — the app never booted, which is itself
 * the most useful thing the caller can report.
 */
export async function readAppLog(page) {
  try {
    return await page.evaluate(() => globalThis.__madLog?.snapshot() ?? null);
  } catch {
    return null;
  }
}

/**
 * Annotate the app's timeline with a scenario/step boundary.
 *
 * Turns an undifferentiated wall of entries into something readable: the dump
 * shows `[e2e] B3 start` immediately before the frames that scenario produced.
 */
export async function markAppLog(page, label) {
  try {
    await page.evaluate((text) => {
      globalThis.__madLog?.mark?.(text);
    }, label);
  } catch {
    // Marking is best-effort; never fail a test because the hook is missing.
  }
}

/**
 * Write everything known about a failed scenario to e2e/artifacts/<name>.json
 * and print a short tail to stderr.
 */
export async function dumpFailureArtifacts(scenario, err) {
  const dir = join(dirname(fileURLToPath(import.meta.url)), 'artifacts');
  await mkdir(dir, { recursive: true });
  const safe = String(scenario).replace(/[^a-z0-9_-]/gi, '_');
  const captured = lastCapture ?? { url: 'unknown', console: [], log: null };
  const log = captured.log;
  const artifact = {
    scenario,
    failedAt: new Date().toISOString(),
    error: err instanceof Error ? { message: err.message, stack: err.stack } : String(err),
    url: captured.url,
    console: captured.console,
    log,
  };
  const file = join(dir, `${safe}.json`);
  await writeFile(file, JSON.stringify(artifact, null, 2), 'utf8');

  const entries = log?.entries ?? [];
  const tail = entries.slice(-25);
  process.stderr.write(`\n── ${scenario}: last ${tail.length} log entries ──\n`);
  for (const e of tail) {
    const at = new Date(e.t).toISOString().slice(11, 23);
    const data = e.data ? ` ${JSON.stringify(e.data)}` : '';
    process.stderr.write(
      `  ${at} ${e.level.padEnd(5)} ${e.thread === 'worker' ? 'W' : 'M'} ${e.cat}/${e.tag} ${e.msg ?? ''}${data}\n`,
    );
  }
  if (entries.length === 0) {
    process.stderr.write('  (no app log — the page may not have booted)\n');
  }
  process.stderr.write(`  full artifact: ${file}\n`);
  return file;
}

/**
 * Name the scenario now running, so every app-side log entry it produces sits
 * under a visible boundary in the dump.
 */
let currentScenario = null;
export function setCurrentScenario(id) {
  currentScenario = id;
}

/**
 * The USB ids of the board's port, `VVVV:PPPP` in hex. The project's
 * `chrome-cdp` names them: the control port's adapter on J4 is an FTDI
 * FT232R, 0403:6001 (SIL/mad-cosim.toml); the ROM board's (E2E_BOARD=rom)
 * and the reflash board's (E2E_BOARD=reflash) is the Prop Plug's FT231X on
 * J1, 0403:6015 (SIL/mad-serial-boot-cosim.toml, SIL/mad-reflash-cosim.toml).
 */
export const PORT_USB =
  process.env.E2E_PORT_USB
  || (['rom', 'reflash'].includes(process.env.E2E_BOARD ?? '') ? '0403:6015' : '0403:6001');

/** HIL: the programming port's USB ids (the P2-EVAL's FT231X on J1), `VVVV:PPPP` in hex. */
export const PROG_USB = process.env.E2E_PROG_USB || '0403:6015';

const usbIds = (text) => text.split(':').map((hex) => Number.parseInt(hex, 16));

/**
 * The HIL page's fake serial (`installFakeSerial`'s argument): the machine's
 * control port (`BRIDGE_URL`, `PORT_USB`) and programming port
 * (`PROG_BRIDGE_URL`, `PROG_USB`), as Chrome lists two granted adapters.
 *
 *   granted   the roles `getPorts()` lists, in order (default both, control
 *             first; `['control']` for a page that has never been granted J1)
 *   request   the role the chooser (`requestPort()`) returns: 'control' (the
 *             default, what Connect asks for), 'programming', or null for a
 *             cancelled chooser
 *   sameUsb   both ports report the control port's ids (two FT232Rs: the app
 *             must not guess between them)
 */
export function hilSerialArg({ granted = ['control', 'programming'], request = 'control', sameUsb = false } = {}) {
  return {
    ports: [
      { role: 'control', url: BRIDGE_URL, usb: usbIds(PORT_USB) },
      { role: 'programming', url: PROG_BRIDGE_URL, usb: usbIds(sameUsb ? PORT_USB : PROG_USB) },
    ],
    granted,
    request,
  };
}

/**
 * `PORT_USB` as the Connect screen labels the port: "USB 403:6015", the ids
 * in lower-case hex without their leading zeros (Connect.tsx, `portName`).
 * The row's text runs on into its buttons ("…6015ConnectForget"), so the
 * id ends where lower-case hex does.
 */
const PORT_LABEL = (() => {
  const [vid, pid] = PORT_USB.split(':').map((hex) => Number.parseInt(hex, 16).toString(16));
  return new RegExp(`USB 0*${vid}:0*${pid}(?![0-9a-f])`);
})();

/**
 * The granted port that is the board. The bridge's fake grants exactly one;
 * on the board route the node's port is the one with the board's USB ids
 * (`PORT_USB`), whose label is a sibling of the button in its row, and on
 * HIL the control port among the machine's two (never J1, which resets it).
 */
export function boardGrantedPort(page) {
  if (BOARD || HIL) {
    return page.locator('.row', { hasText: PORT_LABEL }).getByTestId('connect-granted').first();
  }
  return page.getByTestId('connect-granted').first();
}

/** Status-bar `Responding` plus a firmware version: the session is up.
 *
 * One sample lights `Responding` for two seconds, so the badge alone is not
 * "the opening reads have finished". Starting a test while config / profile /
 * firmware-version still own the wire is the CI failure mode behind WAVE / TC11
 * / VT-linear: `proto/timeout`, then a CSV whose first second is idle.
 * `fw <version>` in the status bar is that handshake completing. */
export async function awaitResponding(page, { timeoutMs = DEVICE_WAIT_MS } = {}) {
  const resp = page.getByTestId('responding');
  const clock = await pageClock(page);
  while ((await clock.elapsed()) < timeoutMs) {
    const t = (await resp.textContent()) || '';
    if (t.includes('Responding') && !t.includes('Not')) break;
    await waitPageTime(page, 150);
  }
  const left = timeoutMs - (await clock.elapsed());
  if (left <= 0) throw new Error('device never started responding (no sample stream)');
  try {
    await page.locator('.statusbar').getByText(/fw /).waitFor({ timeout: left });
  } catch {
    throw new Error('device responded but the opening handshake never published a firmware version');
  }
  // Motion fails closed until the firmware says which protocol it speaks: a
  // scenario that enabled motion before the answer would be refused.
  try {
    await page.locator('[data-testid="firmware-compat"][data-kind="checking"]').waitFor({
      state: 'detached',
      timeout: Math.max(1000, timeoutMs - (await clock.elapsed())),
    });
  } catch {
    throw new Error('the firmware never answered which protocol it speaks (still checking)');
  }
}

/**
 * Connect the app to the board through the Connect screen.
 *
 * On the board route the connect is done only once the firmware has
 * answered: samples arriving and the opening handshake's firmware version
 * published (`awaitResponding`, in page time). The status dot turns
 * `.connected` as soon as the port opens (src/store/useStore.ts,
 * `afterConnect`), with nothing yet heard from the board, so a scenario that
 * stopped there would pass against a board whose firmware never answered.
 */
export async function connectToSil(page) {
  await page.goto(`${APP_URL}#/connect`);
  // First point at which the app is loaded and can take a marker.
  if (currentScenario !== null) await markAppLog(page, `scenario ${currentScenario}`);
  if (BOARD) {
    // The project's chrome-cdp grants the port to every origin (its
    // `granted = true`, as Chrome's SerialAllowUsbDevicesForUrls policy
    // would), so the Connect screen lists it as granted.
    await press(boardGrantedPort(page), { timeout: 10_000 });
  } else {
    // The primary button (testid connect-device) prompts requestPort() → our fake.
    await press(page.getByTestId('connect-device'));
  }
  // Wait until the store reports connected — the status dot gets `.connected`.
  // (Matching on text would falsely hit "Disconnected".)
  await page.locator('.dot.connected').waitFor({ timeout: 10_000 });
  if (DEVICE) await awaitResponding(page);
  if (HIL) await assertOnControlPort(page);
}

/**
 * HIL: the app holds the control port (`PORT_USB`), not J1. A session on the
 * programming port would have reset the machine and talk to its ROM.
 */
export async function assertOnControlPort(page) {
  const held = await page.evaluate(async () => {
    const { deviceClient } = await import('/src/device/session.ts');
    const info = deviceClient.heldPort()?.getInfo() ?? null;
    return info ? [info.usbVendorId, info.usbProductId] : null;
  });
  const want = usbIds(PORT_USB);
  if (!held || held[0] !== want[0] || held[1] !== want[1]) {
    const hex = (ids) => (ids ? ids.map((n) => Number(n).toString(16).padStart(4, '0')).join(':') : 'none');
    throw new Error(`HARNESS: the app holds port ${hex(held)}, not the control port ${PORT_USB}`);
  }
}

/**
 * Put the machine back to idle after a scenario failed.
 *
 * The emulator is long-lived, and `newSilPage` isolates only the BROWSER — the
 * firmware's machine state survives every scenario boundary. So a scenario that
 * leaves a test running poisons each one after it: the app gates the jog and
 * speed controls while `testRunning` is true, and the next scenario then fails
 * filling a disabled field instead of on its own merits. One hung run turned
 * into five red scenarios, four of them meaningless, which hides how much is
 * actually broken.
 *
 * Disabling motion is the machine's own abort path (app_testManagement ends a
 * running test the instant motion goes false), and it leaves the machine in the
 * state scenarios already expect to find it in: every motion scenario enables
 * motion itself via zeroLength().
 *
 * Best effort by construction — a recovery that fails must never mask the real
 * failure it is recovering from.
 */
export async function recoverMachine() {
  let browser;
  try {
    const session = await newSilPage();
    browser = session.browser;
    const { page } = session;
    await connectToSil(page);
    await page.goto(`${APP_URL}#/control`);
    // The control is a single toggle whose label follows motionEnabled, so this
    // locator matches nothing at all when motion is already off.
    const disable = page.getByRole('button', { name: 'Disable motion' });
    await disable.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
    if ((await disable.count()) > 0) {
      await press(disable).catch(() => {});
    }
  } catch {
    // Swallowed on purpose: see the note above.
  } finally {
    await browser?.close().catch(() => {});
  }
}

/** Swap in a fresh OPFS data folder via Settings. */
export async function chooseDataFolder(page) {
  await page.goto(`${APP_URL}#/settings`);
  // The startup gate already opened one, so the button offers a change.
  const since = await page.evaluate(() => Date.now());
  await press(page.getByRole('button', { name: /Change data folder/i }));
  await page.getByText(/Data folder set\./).waitFor({ timeout: 8000 });
  // The fake picker removed and recreated the OPFS folder: wait until the app
  // logged the new folder and the folder takes a write, so a seed straight
  // after cannot race the recreation (NotFoundError).
  await page.waitForFunction(
    (t) => (globalThis.__madLog?.snapshot()?.entries ?? []).some((e) => e.t >= t && e.cat === 'fs' && e.tag === 'folder-chosen'),
    since,
    { timeout: 8000 },
  );
  await page.waitForFunction(
    async (dirName) => {
      try {
        const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(dirName);
        const probe = await dir.getFileHandle('.e2e-probe', { create: true });
        const w = await probe.createWritable();
        await w.write('ok');
        await w.close();
        await dir.removeEntry('.e2e-probe');
        return true;
      } catch {
        return false;
      }
    },
    OPFS_DIR,
    { timeout: 8000, polling: 100 },
  );
}

/**
 * Install a `navigator.serial` whose port emulates the Propeller 2 boot ROM's
 * serial loader, entirely in-page.
 *
 * The board serves this only in part. On the reflash board
 * (SIL/mad-reflash-cosim.toml, FW1 with a board, make e2e-reflash) the app's
 * DTR reaches the Prop Plug's reset stage on J1.3 and resets the P2 (MaD
 * #134). The ROM's serial boot project (SIL/mad-serial-boot-cosim.toml,
 * FW-ISS) leaves J1.3 unwired, so there the ROM answers without a reset. This
 * fake is the board-free check that the app resets the chip before probing.
 *
 * It deliberately refuses to answer until DTR has been pulsed, so a test fails
 * if the app ever stops resetting the chip before probing.
 *
 * Exposes `window.__bootRom` for assertions: { reset, image, finished, ok }.
 *
 * Options (a bare number is still accepted as `ports`, for brevity):
 *   ports        how many indistinguishable adapters getPorts() reports. 0
 *                exercises "nothing granted"; >1 the refusal to guess.
 *                requestPort() always returns the one real ROM.
 *   getPortsFails make getPorts() reject, as a permissions policy would.
 *   writeDelayMs  slow the sink so mid-upload UI states are observable.
 *   firmware      a board running firmware until its first reset. The board
 *                 then has two ports, as the machine does: the control port
 *                 (an FT232R, 0403:6001, first in getPorts() and what
 *                 requestPort() hands back), which answers the MaD protocol
 *                 as that firmware would and which no DTR edge resets; and
 *                 the programming port, the ROM above (0403:6015). A reset
 *                 through the programming port silences the control port
 *                 until a flash boots firmware again. `{ version, protocol }`, where
 *                 `protocol` is the number it reports when asked which
 *                 protocol it speaks, null to refuse the question (firmware
 *                 from before the question existed), or 'silent' to never
 *                 answer it. Without it the port is the ROM alone, as before.
 *   afterFlash    the firmware the board boots once a flash completes, in the
 *                 same shape: the image the app wrote, as far as the app can
 *                 tell. Without it the board stays in its ROM.
 *   sizes         the protocol's fixed reply sizes, from the generated codec
 *                 (`protocolSizes()` in run-all.mjs): needed with `firmware`.
 *
 * The firmware answers every read the app's session makes with a reply of
 * the right size (zeros, but for its version and protocol), acknowledges
 * every write, and keeps motion enabled or disabled as the app last set it,
 * so the Live screen's controls unlock. `window.__bootRom.firmware` is what
 * it runs now (null in the ROM), `.reads` and `.writes` every command it
 * received, in order, and `.opens` how often each port was opened
 * (`{ control, programming }`).
 */
export function installFakeBootRom(options = 1) {
  const {
    ports: portCount = 1,
    getPortsFails = false,
    writeDelayMs = 0,
    firmware = null,
    afterFlash = null,
    sizes = null,
  } = typeof options === 'number' ? { ports: options } : options;
  const CHECKSUM_MAGIC = 0x706f7250;
  const state = {
    reset: 0, image: [], finished: false, ok: null, dtr: null, bytesIn: 0, replies: 0, checksum: null,
    finishedAt: null, closedAt: null, firmware, reads: [], writes: [], motionEnabled: false,
    opens: { control: 0, programming: 0 },
  };
  window.__bootRom = state;

  // Each port's read side: the ROM answers on the programming port, the
  // firmware on the control port.
  const controllers = { control: null, programming: null };
  let buffered = '';
  let hexMode = false;
  let sum = 0;
  let longBuf = [];

  // Without firmware there is one port, the ROM's, which also carries
  // nothing else; with it the protocol has its own port.
  const protocolRole = firmware ? 'control' : 'programming';
  const emitTo = (role, bytes) => {
    state.replies += 1;
    try {
      controllers[role]?.enqueue(Uint8Array.from(bytes));
    } catch {
      /* closed */
    }
  };
  const emitBytes = (bytes) => emitTo(protocolRole, bytes);
  const emit = (s) => emitTo('programming', Array.from(s, (c) => c.charCodeAt(0)));

  // The firmware's side of the MaD protocol (Protocol/ProtoEmb/docs/wire-format.md).
  const crc8 = (bytes) => {
    let crc = 0;
    for (let b of bytes) {
      for (let i = 0; i < 8; i++) {
        const mix = (crc ^ b) & 1;
        crc >>= 1;
        if (mix) crc ^= 0x8c;
        b >>= 1;
      }
    }
    return crc;
  };
  const reply = (cmd, payload) =>
    emitBytes([0x55, 0x02, cmd, payload.length & 0xff, payload.length >> 8, ...payload, crc8(payload)]);
  const zeros = (n) => new Array(n).fill(0);
  const onRead = (cmd) => {
    const fw = state.firmware;
    state.reads.push(cmd);
    switch (cmd) {
      case 0: return reply(0, zeros(sizes.sample));
      // MachineState, packed LSB first: fault (4 bits), restriction (3), test running, motion enabled.
      case 1: return reply(1, [0, state.motionEnabled ? 1 : 0]);
      case 2: return reply(2, zeros(sizes.config));
      case 3: {
        const text = Array.from(fw.version, (c) => c.charCodeAt(0)).slice(0, sizes.version - 1);
        return reply(3, [...text, ...zeros(sizes.version - text.length)]);
      }
      case 4: return reply(4, zeros(sizes.profile));
      case 5:
        if (fw.protocol === 'silent') return undefined;
        // Firmware from before the handshake (protocol 1-2) refuses with the
        // 3-byte NACK it really sends, which predates protocol 3's reason byte.
        if (fw.protocol === null) return emitBytes([0x55, 0x00, 5]);
        return reply(5, [fw.protocol & 0xff, (fw.protocol >> 8) & 0xff, (fw.protocol >> 16) & 0xff, fw.protocol >>> 24]);
      default:
        // This tree's firmware: [0x55][0x00][CMD][REASON], 0x01 = UNKNOWN_COMMAND.
        return emitBytes([0x55, 0x00, cmd, 0x01]);
    }
  };
  const onWrite = (cmd, data) => {
    state.writes.push({ cmd, data });
    if (cmd === 1) state.motionEnabled = data[0] !== 0;
    emitBytes([0x55, 0x01, cmd]);
  };
  let rx = [];
  function consumeProtocol(chunk) {
    rx.push(...chunk);
    for (;;) {
      const sync = rx.indexOf(0x55);
      if (sync < 0) {
        rx = [];
        return;
      }
      rx = rx.slice(sync);
      if (rx.length < 3) return;
      const [, type, cmd] = rx;
      if (type === 0x00) {
        rx = rx.slice(3);
        onRead(cmd);
      } else if (type === 0x01) {
        if (rx.length < 5) return;
        const len = rx[3] | (rx[4] << 8);
        if (rx.length < 6 + len) return;
        const data = rx.slice(5, 5 + len);
        rx = rx.slice(6 + len);
        onWrite(cmd, data);
      } else {
        rx = rx.slice(1);
      }
    }
  }
  // A completed flash: the chip runs what was written.
  const boot = () => {
    if (afterFlash) {
      state.firmware = afterFlash;
      state.motionEnabled = false;
      rx = [];
    }
  };

  function consume(text) {
    state.bytesIn += text.length;
    buffered += text;
    if (!hexMode) {
      if (buffered.includes('> Prop_Chk 0 0 0 0  ')) {
        buffered = '';
        // Only a chip that has just been reset is listening.
        if (state.reset > 0) emit('\r\nProp_Ver G');
        return;
      }
      const at = buffered.indexOf('> Prop_Hex 0 0 0 0');
      if (at < 0) return;
      hexMode = true;
      buffered = buffered.slice(at + '> Prop_Hex 0 0 0 0'.length);
    }
    // The terminators arrive glued to the preceding hex byte (loadImage writes
    // the checksum longs and then '?' as separate writes, which coalesce into
    // "a0?"). Separate them before tokenising, or the terminator is retained as
    // an incomplete token forever and the download never completes.
    buffered = buffered.replace(/([~?])/g, ' $1 ');
    const tokens = buffered.split(/\s+/);
    // Keep a trailing partial token for the next write.
    buffered = /\s$/.test(buffered) ? '' : (tokens.pop() ?? '');
    for (const tok of tokens) {
      if (tok === '' || tok === '>') continue;
      if (tok === '~') {
        state.finished = true;
        // When the real chip would start erasing and programming flash.
        state.finishedAt = performance.now();
        state.ok = true;
        hexMode = false;
        boot();
        continue;
      }
      if (tok === '?') {
        state.ok = (sum >>> 0) === CHECKSUM_MAGIC;
        state.finished = true;
        // The final long is the checksum, not part of the image — the real ROM
        // folds it into the running sum and discards it. Keep `image` meaning
        // "what would land in hub RAM".
        state.checksum = state.image.splice(-4, 4);
        emit(state.ok ? '.' : '!');
        hexMode = false;
        if (state.ok) boot();
        continue;
      }
      if (!/^[0-9a-f]{2}$/.test(tok)) continue;
      longBuf.push(parseInt(tok, 16));
      if (longBuf.length === 4) {
        const long =
          (longBuf[0] | (longBuf[1] << 8) | (longBuf[2] << 16) | (longBuf[3] << 24)) >>> 0;
        sum = (sum + long) >>> 0;
        state.image.push(...longBuf);
        longBuf = [];
      }
    }
  }

  const makePort = (role = 'programming') => {
    let readable;
    let writable;
    return {
      async open() {
        state.opens[role] += 1;
        readable = new ReadableStream({
          start(c) {
            controllers[role] = c;
          },
        });
        writable = new WritableStream({
          async write(chunk) {
            if (writeDelayMs) await new Promise((r) => setTimeout(r, writeDelayMs));
            if (role === 'control') {
              // The firmware answers here; the ROM never does.
              if (state.firmware) consumeProtocol(chunk);
            } else if (state.firmware && !firmware) {
              consumeProtocol(chunk);
            } else {
              consume(String.fromCharCode(...chunk));
            }
          },
        });
      },
      get readable() {
        return readable;
      },
      get writable() {
        return writable;
      },
      getInfo() {
        return { usbVendorId: 0x0403, usbProductId: role === 'control' ? 0x6001 : 0x6015 };
      },
      async setSignals({ dataTerminalReady }) {
        // The control port's DTR reaches no reset line.
        if (role === 'control') return;
        // A falling edge on DTR is what actually resets the P2.
        if (state.dtr === true && dataTerminalReady === false) {
          state.reset += 1;
          // A reset stops the firmware: the chip is in its ROM again.
          state.firmware = null;
          state.image = [];
          state.finished = false;
          state.ok = null;
          sum = 0;
          longBuf = [];
          hexMode = false;
          buffered = '';
        }
        state.dtr = dataTerminalReady;
      },
      async close() {
        state.closedAt = performance.now();
        try {
          controller?.close();
        } catch {
          /* already closed */
        }
      },
    };
  };

  const port = makePort();
  const control = firmware ? makePort('control') : null;
  // Extra ports are decoys: same ids, no ROM behind them. Only the first can
  // actually be programmed, so a test that flashes a decoy would hang.
  // ports: 0 means nothing has been granted yet — requestPort() still hands
  // back the real ROM, which is what the chooser would do.
  const ports = [
    ...(control ? [control] : []),
    ...(portCount === 0 ? [] : [port, ...Array.from({ length: portCount - 1 }, () => makePort())]),
  ];
  Object.defineProperty(navigator, 'serial', {
    configurable: true,
    value: {
      // The chooser hands back the control port when there is one (what
      // Connect asks for), or the programming port once a test sets
      // `__bootRom.request = 'programming'` (the operator picking J1).
      async requestPort() {
        return state.request === 'programming' ? port : (control ?? port);
      },
      async getPorts() {
        if (getPortsFails) throw new DOMException('denied', 'SecurityError');
        return ports;
      },
      addEventListener() {},
      removeEventListener() {},
    },
  });
}

/**
 * Apply the saved sample profile named `name` to the machine from Control's
 * Sample limits panel, and wait until the panel names it as the profile the
 * machine holds. Leaves the page on Control.
 */
export async function applySampleProfile(page, name) {
  // Control lists the folder's profiles when it mounts: through About first.
  await page.goto(`${APP_URL}#/about`);
  await page.goto(`${APP_URL}#/control`);
  const choice = page.getByTestId('sample-limits-choice');
  await choice.locator('option', { hasText: name }).first().waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
  await choice.selectOption({ label: name });
  await press(page.getByTestId('apply-sample-profile'));
  const active = page.getByTestId('sample-limits-active');
  await active.filter({ hasText: `${name}: ` }).waitFor({ timeout: DEVICE_WAIT_MS });
}
