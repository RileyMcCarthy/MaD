/* global window, navigator, document, performance, setTimeout, setInterval, clearInterval, TextDecoder, WritableStream, DOMException, URL */
/**
 * The J1 flash tap for HIL-GAPS-FW (gaps-fw.mjs) on main's two-port bench.
 *
 * `installJ1Tap` (an init script after newSilPage's two-port fake serial)
 * wraps the PROGRAMMING port (`window.__silPorts.programming`, J1, the
 * P2-EVAL's FT231X through PROG_BRIDGE_URL): every DTR change, every open and
 * close, and the boot-ROM loader traffic it carries are recorded in
 * `window.__fwTap` (the same shape gaps-fw-lib.mjs `tapState`, `loaderSent`,
 * `clearLoader` and `setTapMode` read). The control port's opens and closes
 * are counted beside it (`__fwTap.control`). Modes:
 *
 *   'forward'  the loader stream is recorded AND reaches the P2: a real flash.
 *              The scenarios only ever write the bench's own image, so the
 *              flash ends as it began.
 *   'deaf'     the autobaud probe and everything after it are dropped: the
 *              open's and the app's DTR resets reach the chip, but its ROM
 *              never hears '> Prop_Chk', as with a P2 held in reset; it boots
 *              the flash it has.
 *   'sink'     the download ('> Prop_Hex' … '~') is recorded and dropped,
 *              paced at the wire's rate; the probe still reaches the ROM.
 *
 * As a real SerialPort's do, J1's readable/writable read null while it is
 * closed (the bridge's fake keeps its last streams, which would make
 * closeFlashPort think the port stayed open).
 *
 * `ports` stands in for adapters the bench lacks: 'as-granted' (the fake's
 * granted list), 'twin' (a second J1 with the same USB ids, which refuses to
 * open), 'none' (nothing granted), 'reject' (getPorts rejects, as a
 * permissions policy would).
 */
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { newSilPage } from '../fixtures.mjs';

/** Main's sentences (Firmware.tsx:217,345-354; portPref.ts). */
export const J1_LABEL = 'USB 0403:6015';
export const J1_IDS = { vendorId: 0x0403, productId: 0x6015 };
export const NO_PORT = 'No serial device yet — choose the programming port: the Prop Plug on J1 or the P2-EVAL USB.';
export const SEVERAL_PORTS = 'Several serial devices — choose which one is the programming port (J1).';
export const CONTROL_ONLY =
  'The only serial device granted is the control port, which has no reset line to the board and cannot program it. Choose the programming port: the Prop Plug on J1 or the P2-EVAL USB.';
/**
 * The verdict after writing the image the board already runs, with the session
 * held (src/firmware/flashCheck.ts judgeFlash: it reconnects to the same version).
 */
export const rewroteSame = (n, version) =>
  `Sent ${n.toLocaleString('en-US')} bytes to the board's flash loader. The board runs firmware ${version}, the version it ran before the flash, so whether the flash was rewritten cannot be told.`;

/** Init script: see the header. */
export function installJ1Tap(opts) {
  const { ports = 'as-granted', mode = 'forward' } = opts || {};
  const serial = navigator.serial;
  if (!serial || window.__fwTap) return;
  const now = () => performance.now();
  const dec = new TextDecoder('latin1');
  const tap = {
    mode,
    portsMode: ports,
    requestPort: 0,
    getPorts: 0,
    ghostOpens: 0,
    opens: [],
    closes: [],
    writerCloses: [],
    dtr: [],
    loader: [],
    forwarded: 0,
    dropped: 0,
    hexAt: null,
    endAt: null,
    wireFree: 0,
    control: { opens: [], closes: [] },
  };
  window.__fwTap = tap;

  const pace = async (n) => {
    const t = now();
    tap.wireFree = Math.max(t, tap.wireFree) + n * 0.005;
    const lag = tap.wireFree - t;
    if (lag >= 4) await new Promise((r) => setTimeout(r, lag));
  };

  const wrapWritable = (inner) => {
    const w = inner.getWriter();
    let hexing = false;
    return new WritableStream({
      async write(chunk) {
        const u8 = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
        const first = u8.length ? u8[0] : -1;
        const ascii = first === 0x3e || first === 0x20 || first === 0x7e ? dec.decode(u8) : '';
        if (ascii.includes('Prop_Hex')) {
          hexing = true;
          tap.hexAt = now();
        }
        const inHex = hexing || /^( [0-9a-f]{2})+( > )?$/.test(ascii);
        if (!inHex && !ascii.startsWith('> Prop_')) {
          await w.write(chunk);
          return;
        }
        tap.loader.push(ascii);
        const end = hexing && ascii === '~';
        if (end) hexing = false;
        const drop = tap.mode === 'deaf' || (tap.mode === 'sink' && inHex);
        if (drop) {
          tap.dropped += 1;
          await pace(u8.length);
        } else {
          tap.forwarded += 1;
          await w.write(chunk);
        }
        if (end) tap.endAt = now();
      },
      async close() {
        tap.writerCloses.push(now());
        try {
          await w.close();
        } catch {
          /* the inner stream is gone already */
        }
      },
      async abort(reason) {
        tap.writerCloses.push(now());
        try {
          await w.abort(reason);
        } catch {
          /* the inner stream is gone already */
        }
      },
    });
  };

  const j1 = window.__silPorts?.programming;
  const ctl = window.__silPorts?.control;
  if (j1) {
    const proto = Object.getPrototypeOf(j1);
    const rd = Object.getOwnPropertyDescriptor(j1, 'readable') ?? Object.getOwnPropertyDescriptor(proto, 'readable');
    const wd = Object.getOwnPropertyDescriptor(j1, 'writable') ?? Object.getOwnPropertyDescriptor(proto, 'writable');
    let closed = true;
    let lastInner = null;
    let lastOuter = null;
    const open = j1.open.bind(j1);
    const close = j1.close.bind(j1);
    const setSignals = j1.setSignals.bind(j1);
    Object.defineProperty(j1, 'readable', { configurable: true, get: () => (closed ? null : rd.get.call(j1)) });
    Object.defineProperty(j1, 'writable', {
      configurable: true,
      get: () => {
        if (closed) return null;
        const inner = wd.get.call(j1);
        if (!inner) return inner;
        if (inner !== lastInner) {
          lastInner = inner;
          lastOuter = wrapWritable(inner);
        }
        return lastOuter;
      },
    });
    j1.open = async (o) => {
      tap.opens.push(now());
      await open(o);
      closed = false;
    };
    j1.close = async () => {
      tap.closes.push(now());
      closed = true;
      await close();
    };
    j1.setSignals = async (s) => {
      if (s && 'dataTerminalReady' in s) tap.dtr.push({ v: !!s.dataTerminalReady, t: now() });
      return setSignals(s);
    };
  }
  if (ctl) {
    const open = ctl.open.bind(ctl);
    const close = ctl.close.bind(ctl);
    ctl.open = async (o) => {
      tap.control.opens.push(now());
      return open(o);
    };
    ctl.close = async () => {
      tap.control.closes.push(now());
      return close();
    };
  }

  let ghostPort = null;
  const ghost = () => {
    ghostPort ??= {
      getInfo: () => j1.getInfo(),
      open: async () => {
        tap.ghostOpens += 1;
        throw new DOMException('the second adapter is a stand-in (e2e)', 'NetworkError');
      },
      close: async () => {},
      setSignals: async () => {},
      getSignals: async () => ({}),
      readable: null,
      writable: null,
      addEventListener() {},
      removeEventListener() {},
    };
    return ghostPort;
  };

  const realRequest = serial.requestPort.bind(serial);
  const realGetPorts = serial.getPorts.bind(serial);
  serial.requestPort = async (...a) => {
    tap.requestPort += 1;
    return realRequest(...a);
  };
  serial.getPorts = async () => {
    tap.getPorts += 1;
    if (tap.portsMode === 'reject') throw new DOMException('getPorts refused (e2e)', 'SecurityError');
    if (tap.portsMode === 'none') return [];
    const got = await realGetPorts();
    return tap.portsMode === 'twin' && got.includes(j1) ? [...got, ghost()] : got;
  };
}

/** What the tap has seen of each port, without the recorded download. */
export async function portTap(page) {
  return page.evaluate(() => {
    const t = window.__fwTap;
    let edges = 0;
    let level = true;
    for (const s of t.dtr) {
      if (level && !s.v) edges += 1;
      level = s.v;
    }
    return {
      requestPort: t.requestPort,
      getPorts: t.getPorts,
      ghostOpens: t.ghostOpens,
      opens: t.opens.length,
      closes: t.closes.length,
      writerCloses: t.writerCloses.slice(),
      closeTimes: t.closes.slice(),
      dtrChanges: t.dtr.length,
      dtrEdges: edges,
      loaderChunks: t.loader.length,
      probes: t.loader.filter((c) => c.startsWith('> Prop_Chk')).length,
      hexSent: t.loader.some((c) => c.startsWith('> Prop_Hex')),
      forwarded: t.forwarded,
      dropped: t.dropped,
      hexAt: t.hexAt,
      endAt: t.endAt,
      controlOpens: t.control.opens.length,
      controlCloses: t.control.closes.length,
      silOpens: { ...window.__silOpens },
    };
  });
}

/**
 * A page with the tap (hilSerialArg options in `serial`), its confirm dialogs
 * recorded and answered by `dialogs.policy` ('dismiss' unless a step says
 * otherwise).
 */
export async function j1Page(label, { serial = {}, ports = 'as-granted', mode = 'forward' } = {}) {
  const session = await newSilPage({ serial });
  await session.page.addInitScript(installJ1Tap, { ports, mode });
  const dialogs = { policy: 'dismiss', messages: [] };
  session.page.on('dialog', async (d) => {
    dialogs.messages.push(d.message());
    try {
      await (dialogs.policy === 'accept' ? d.accept() : d.dismiss());
    } catch {
      /* already handled */
    }
  });
  session.dialogs = dialogs;
  session.label = label;
  return session;
}

/** The session's port, as `vvvv:pppp`, or null. */
export function heldPort(page) {
  return page.evaluate(async () => {
    const { deviceClient } = await import('/src/device/session.ts');
    const i = deviceClient.heldPort()?.getInfo() ?? null;
    return i ? `${i.usbVendorId.toString(16).padStart(4, '0')}:${i.usbProductId.toString(16).padStart(4, '0')}` : null;
  });
}

/**
 * Route the firmware manifest (one release, its image MaD-Firmware-<v>.bin,
 * main's release.ts) and its image. `state.serve` is how the image is served:
 * 'true', 'flip' (one byte altered) or 'short' (its last byte cut). Every
 * image request is pushed to `state.fetched` (its file name).
 */
export async function routeRelease(page, { version, image, protocol }) {
  const state = { serve: 'true', fetched: [] };
  const assetName = `MaD-Firmware-${version}.bin`;
  const entry = {
    tag: `firmware-v${version}`,
    version,
    assetName,
    size: image.bytes.length,
    sha256: image.sha256,
    path: `firmware/${assetName}`,
    publishedAt: null,
    htmlUrl: 'https://example.invalid/release',
    protocolVersion: protocol,
  };
  await page.route(/\/firmware\/manifest\.json(\?|$)/, (route) =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ releases: [entry] }) }),
  );
  await page.route(/\/firmware\/MaD-Firmware-[^/?]+\.bin(\?|$)/, (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop();
    state.fetched.push(name);
    let body = Buffer.from(image.bytes);
    if (state.serve === 'flip') body[body.length >> 1] ^= 0x01;
    if (state.serve === 'short') body = body.subarray(0, body.length - 1);
    return route.fulfill({ contentType: 'application/octet-stream', body });
  });
  return { state, asset: assetName, tag: entry.tag };
}

/**
 * Watch the Firmware screen while it programs: every 15 ms, while the status
 * says the app is busy, every control must be disabled and the Write button
 * must read 'Programming…'. Main has no board selector, so none is watched.
 */
export const startLockWatch = (page) =>
  page.evaluate(() => {
    const ids = ['choose-local-file', 'firmware-file', 'choose-flash-port', 'install-recommended', 'flash-firmware'];
    const q = (id) => document.querySelector(`[data-testid="${id}"]`);
    const phaseOf = (s) =>
      /^Downloading .+…$/.test(s)
        ? 'downloading'
        : s === 'Resetting the board…'
          ? 'resetting'
          : /^Uploading… \d+%$/.test(s)
            ? 'uploading'
            : /^Writing flash… about \d+s\. /.test(s)
              ? 'writing'
              : s === 'Finishing…'
                ? 'finishing'
                : null;
    clearInterval(window.__fwLockTimer);
    const m = { seen: {}, first: {}, violations: [], ticks: 0, boards: 0 };
    window.__fwLock = m;
    window.__fwLockTimer = setInterval(() => {
      const status = (q('flash-status')?.textContent ?? '').trim();
      const phase = phaseOf(status);
      if (!phase) return;
      m.ticks += 1;
      m.seen[phase] = (m.seen[phase] ?? 0) + 1;
      m.boards = Math.max(m.boards, document.querySelectorAll('[data-testid^="board-"], [data-testid="firmware-board"]').length);
      const controls = {};
      for (const id of ids) {
        const el = q(id);
        controls[id] = el ? (el.disabled ? 'disabled' : 'ENABLED') : 'absent';
        if (controls[id] !== 'disabled' && !m.violations.some((v) => v.startsWith(`${phase}: ${id}`))) {
          m.violations.push(`${phase}: ${id} ${controls[id]}`);
        }
      }
      const button = (q('flash-firmware')?.textContent ?? '').trim();
      if (button !== 'Programming…' && !m.violations.some((v) => v.startsWith(`${phase}: button`))) {
        m.violations.push(`${phase}: button reads ${JSON.stringify(button)}`);
      }
      if (!m.first[phase]) m.first[phase] = { status, button, controls, t: performance.now() };
    }, 15);
  });
export const readLockWatch = (page) =>
  page.evaluate(() => {
    clearInterval(window.__fwLockTimer);
    return window.__fwLock;
  });

/** A file on disk as gaps-fw's image shape. */
export function imageOf(path) {
  const bytes = readFileSync(path);
  return { path, name: path.split('/').pop(), bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
}
