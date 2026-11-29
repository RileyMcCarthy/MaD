/* global window, navigator, document, performance, setTimeout, setInterval, clearInterval, TextDecoder, WritableStream, DOMException, URL, process */
/**
 * Helpers for HIL-GAPS-FW (e2e/hil/gaps-fw.mjs): the flash tap, the
 * reference loader stream, and the page probes the scenarios share.
 *
 * THE FLASH TAP (`installFlashTap`, an init script after newSilPage's fake
 * serial). Only HIL-FLASH writes the bench's flash, so nothing this module
 * does may: the tap wraps the page's port so that the boot-ROM download
 * (everything from '> Prop_Hex' to its closing '~') is recorded and never
 * leaves the page. What still reaches the real P2 is what the app does around
 * it: the DTR reset pulses (setSignals, applied by the bridge on the real
 * FT231X), the '> Prop_Chk' autobaud probe and the real ROM's 'Prop_Ver G'
 * answer, the port's closes and re-opens, and the session's protocol frames.
 * The dropped download is paced at the wire's rate (10 bits a byte at
 * 2,000,000 baud), so the app's upload takes as long as it would on the wire
 * and its mid-upload states can be seen. The ROM, having heard no download,
 * boots the flash it has, which is the bench's own firmware, untouched.
 *
 * 'deaf' mode drops the probe as well: the DTR reset reaches the chip, but
 * the ROM never hears '> Prop_Chk', as with a P2 held in reset.
 *
 * The tap also makes the port's readable/writable read null once the port is
 * closed (and before it is opened), as a real SerialPort's do; the bridge's
 * fake keeps its last streams, which would make closeFlashPort think every
 * flash port stayed open.
 *
 * `ports` stands in for the adapters the bench lacks: 'one' (the bench's
 * own), 'two' (the bench's plus a second adapter with the same USB ids, which
 * refuses to open), 'none' (nothing granted), 'reject' (getPorts rejects, as
 * a permissions policy would). requestPort always returns the bench's port.
 */
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newSilPage, markAppLog, readAppLog, waitPageTime, APP_URL, DEVICE_WAIT_MS } from '../fixtures.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const GOLDEN = join(HERE, '..', '..', 'src', 'firmware', 'golden');
const CODEC = join(HERE, '..', '..', 'src', 'protocol', 'generated', 'protoemb.ts');

export const msg = (err) => (err instanceof Error ? err.message : String(err));

export function assert(cond, text) {
  if (!cond) throw new Error(text);
}

// ── The app's own sentences (src/ui/screens/Firmware.tsx, src/firmware/*) ──

/** USB ids of the bench's adapter, as the Firmware screen labels a port (portPref.ts describePort). */
export const PORT_LABEL = 'USB 0403:6015';
export const FTDI = { vendorId: 0x0403, productId: 0x6015 };
export const NO_PORT = 'No serial device yet — choose one.';
export const SEVERAL_PORTS = 'Several serial devices — choose which one to program.';
export const EMPTY_FILE = 'That file is empty.';
export const tooBig = (n) =>
  `That file is ${n.toLocaleString('en-US')} bytes, larger than the Propeller 2's 524,288-byte hub RAM. It is probably not a firmware image.`;
export const NO_RESPONSE =
  'No response from the Propeller 2 boot ROM. Check that the adapter wires DTR to the reset pin (header J1 pin 3) and that nothing else has the port open.';
/** flash-status when the ROM never answers: the phase, the ROM's sentence, and that the board keeps its firmware. */
export const NO_RESPONSE_STATUS =
  `Resetting the board into its boot loader failed: ${NO_RESPONSE} Nothing was written to the flash, so the board keeps the firmware it had.`;
export const confirmText = (name) =>
  `Write "${name}" to the SPI flash of ${PORT_LABEL}?\n\nThis replaces the firmware permanently. Do not disconnect until it finishes.`;
export const wrote = (n, edge = false) =>
  `Wrote ${n.toLocaleString('en-US')} bytes to flash. The board has rebooted into the new firmware.` +
  (edge ? " It now answers only over the Edge carrier's Pi link: connect over that link." : '');
export const HINT_P2EVAL = 'Production build: control and programming share header J1.';
export const HINT_MADEDGE =
  "Debug build: control moves to the Edge carrier's Pi link and J1 carries a debug log. Reconnect over that link after flashing.";

/** The protocol this app speaks (the generated codec). */
export function appProtocol() {
  const m = readFileSync(CODEC, 'utf8').match(/^export const PROTOCOL_VERSION = (\d+);$/m);
  if (!m) throw new Error(`no PROTOCOL_VERSION in ${CODEC}`);
  return Number(m[1]);
}

/**
 * The bench's own firmware image: E2E_HIL_IMAGE, else <dir of
 * E2E_HIL_RESULTS>/fw/<E2E_HIL_FIRMWARE>.bin (the bench runner's layout).
 */
export function benchImage(firmware) {
  const fromEnv = process.env.E2E_HIL_IMAGE;
  const derived =
    process.env.E2E_HIL_RESULTS && (process.env.E2E_HIL_FIRMWARE || firmware)
      ? join(dirname(process.env.E2E_HIL_RESULTS), 'fw', `${process.env.E2E_HIL_FIRMWARE || firmware}.bin`)
      : '';
  const path = fromEnv || derived;
  if (!path || !existsSync(path)) {
    throw new Error(`the bench's firmware image was not found (E2E_HIL_IMAGE, or ${derived || '<E2E_HIL_RESULTS dir>/fw/<E2E_HIL_FIRMWARE>.bin'})`);
  }
  const bytes = readFileSync(path);
  return { path, name: path.split('/').pop(), bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
}

// ── The reference loader stream (loadp2 0.078, src/firmware/golden) ────────

const CHK = '> Prop_Chk 0 0 0 0  ';
const HEX = '> Prop_Hex 0 0 0 0';
const STUB_BYTES = 496;

const goldenText = (name) => readFileSync(join(GOLDEN, `${name}.flash.bin`)).toString('latin1');

/** Bytes of a download body: its ' xx' tokens, the ' > ' line marks skipped. */
function hexBytes(body) {
  const out = [];
  for (const tok of body.split(' ')) if (/^[0-9a-f]{2}$/.test(tok)) out.push(Number.parseInt(tok, 16));
  return Buffer.from(out);
}

/** loadp2's own flash stub, read out of the stream real loadp2 sent (golden tiny4). */
function loadp2Stub() {
  const g = goldenText('tiny4');
  const at = g.indexOf(HEX);
  return hexBytes(g.slice(at + HEX.length, g.lastIndexOf('~'))).subarray(0, STUB_BYTES);
}

/**
 * What loadp2 -SINGLE -FLASH puts on the wire after its autobaud probe for
 * `payload`: its stub with the payload behind it, padded to a long, the DEBUG
 * flag (long 2) cleared and long 1 set so the longs sum to zero; then 128
 * bytes a line as ' xx' with ' > ' after each, and '~'.
 */
export function referenceFlashStream(payload) {
  const stub = loadp2Stub();
  const len = (STUB_BYTES + payload.length + 3) & ~3;
  const image = Buffer.alloc(len);
  stub.copy(image, 0);
  Buffer.from(payload).copy(image, STUB_BYTES);
  image.writeUInt32LE(0, 8);
  image.writeUInt32LE(0, 4);
  let sum = 0;
  for (let o = 0; o < len; o += 4) sum = (sum + image.readUInt32LE(o)) >>> 0;
  image.writeUInt32LE((0x100000000 - sum) % 0x100000000, 4);
  const parts = [HEX];
  for (let o = 0; o < len; o += 128) {
    let line = '';
    for (const b of image.subarray(o, o + 128)) line += ` ${b.toString(16).padStart(2, '0')}`;
    parts.push(`${line} > `);
  }
  parts.push('~');
  return { image, stream: parts.join('') };
}

/**
 * The reference is held to real loadp2 first: for each golden case it must
 * reproduce loadp2's captured stream byte for byte, or it says nothing.
 */
export function checkReferenceAgainstGolden() {
  for (const [name, size] of [['tiny4', 4], ['chunk128', 128], ['partial300', 300], ['exact1024', 1024]]) {
    const payload = Buffer.from(Array.from({ length: size }, (_, i) => (i * 7) & 0xff));
    const ours = CHK + referenceFlashStream(payload).stream;
    const theirs = goldenText(name);
    if (ours !== theirs) {
      throw new Error(`the reference flash stream does not reproduce loadp2's golden ${name}.flash.bin (${diffAt(ours, theirs)})`);
    }
  }
}

function diffAt(a, b) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (i === a.length && i === b.length) return 'identical';
  return `first differs at byte ${i} of ${a.length} vs ${b.length}: ${JSON.stringify(a.slice(Math.max(0, i - 20), i + 20))} vs ${JSON.stringify(b.slice(Math.max(0, i - 20), i + 20))}`;
}

/**
 * Hold the loader traffic the app sent (`tap.loader`, joined) to the
 * reference for `payload`. Returns a summary; throws on any difference.
 */
export function assertLoaderStream(sent, payload) {
  let probes = 0;
  while (sent.startsWith(CHK, probes * CHK.length)) probes += 1;
  const rest = sent.slice(probes * CHK.length);
  assert(probes >= 1, `the download was not preceded by the autobaud probe: ${JSON.stringify(sent.slice(0, 40))}`);
  const ref = referenceFlashStream(payload);
  if (rest !== ref.stream) throw new Error(`the download differs from loadp2's for this image: ${diffAt(rest, ref.stream)}`);
  const lines = Math.ceil(ref.image.length / 128);
  return {
    probes,
    imageBytes: ref.image.length,
    lines,
    tail: ref.image.length - (lines - 1) * 128,
    wireChars: rest.length,
    stubSha: createHash('sha256').update(ref.image.subarray(0, STUB_BYTES)).digest('hex').slice(0, 12),
  };
}

// ── The flash tap (init script) ─────────────────────────────────────────────

/** Init script: see the header. `window.__fwTap` holds its mode and record. */
export function installFlashTap(opts) {
  const { ports = 'one' } = opts || {};
  const serial = navigator.serial;
  if (!serial || window.__fwTap) return;
  const now = () => performance.now();
  const dec = new TextDecoder('latin1');
  const tap = {
    mode: 'sink',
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
        // Loader traffic is ASCII starting '>', ' ' or '~'; the protocol's
        // frames start with their 0x55 sync byte, so they are never decoded.
        const first = u8.length ? u8[0] : -1;
        const ascii = first === 0x3e || first === 0x20 || first === 0x7e ? dec.decode(u8) : '';
        // The download is kept whatever the chunking: a chunk that carries
        // the hex command, everything after it until '~', and anything shaped
        // like one of its ' xx … > ' lines.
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
        if (inHex || tap.mode === 'deaf') {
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

  const patched = new WeakSet();
  const patchPort = (port) => {
    if (!port || patched.has(port)) return port;
    patched.add(port);
    const rd = Object.getOwnPropertyDescriptor(port, 'readable');
    const wd = Object.getOwnPropertyDescriptor(port, 'writable');
    let closed = true;
    let lastInner = null;
    let lastOuter = null;
    const open = port.open.bind(port);
    const close = port.close.bind(port);
    const setSignals = port.setSignals.bind(port);
    Object.defineProperty(port, 'readable', {
      configurable: true,
      get: () => (closed ? null : rd.get.call(port)),
    });
    Object.defineProperty(port, 'writable', {
      configurable: true,
      get: () => {
        if (closed) return null;
        const inner = wd.get.call(port);
        if (!inner) return inner;
        if (inner !== lastInner) {
          lastInner = inner;
          lastOuter = wrapWritable(inner);
        }
        return lastOuter;
      },
    });
    port.open = async (o) => {
      tap.opens.push(now());
      await open(o);
      closed = false;
    };
    port.close = async () => {
      tap.closes.push(now());
      closed = true;
      await close();
    };
    port.setSignals = async (s) => {
      if (s && 'dataTerminalReady' in s) tap.dtr.push({ v: !!s.dataTerminalReady, t: now() });
      return setSignals(s);
    };
    return port;
  };

  let ghostPort = null;
  const ghost = (twin) => {
    ghostPort ??= {
      getInfo: () => twin.getInfo(),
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
    return patchPort(await realRequest(...a));
  };
  serial.getPorts = async () => {
    tap.getPorts += 1;
    if (tap.portsMode === 'reject') throw new DOMException('getPorts refused (e2e)', 'SecurityError');
    if (tap.portsMode === 'none') return [];
    const got = (await realGetPorts()).map(patchPort);
    return tap.portsMode === 'two' && got.length ? [...got, ghost(got[0])] : got;
  };
  void realGetPorts().then((ps) => ps.forEach(patchPort));
}

/** What the tap has seen, without the recorded download itself. */
export async function tapState(page) {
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
    };
  });
}

/** The loader traffic recorded since the last `clearLoader`, joined. */
export const loaderSent = (page) => page.evaluate(() => window.__fwTap.loader.join(''));
export const clearLoader = (page) =>
  page.evaluate(() => {
    window.__fwTap.loader = [];
    window.__fwTap.hexAt = null;
    window.__fwTap.endAt = null;
  });
export const setTapMode = (page, mode) =>
  page.evaluate((m) => {
    window.__fwTap.mode = m;
  }, mode);

/**
 * A page with the tap, its confirm dialogs recorded and answered by
 * `dialogs.policy` ('dismiss' unless a step says otherwise).
 */
export async function tappedPage(label, { ports = 'one' } = {}) {
  const session = await newSilPage();
  await session.page.addInitScript(installFlashTap, { ports });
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

export async function openFirmware(page, label) {
  await page.goto(`${APP_URL}#/firmware`);
  if (label) await markAppLog(page, label);
  await page.getByTestId('flash-target').waitFor({ timeout: DEVICE_WAIT_MS });
}

/** Wait until `fn()` (host side) is truthy, polling on the page's clock. */
export async function waitUntil(page, fn, timeoutMs, what) {
  const started = Date.now();
  for (;;) {
    if (await fn()) return;
    if (Date.now() - started > timeoutMs) throw new Error(`${what} (after ${timeoutMs} ms)`);
    await waitPageTime(page, 50);
  }
}

/** An element's trimmed text, or '(absent)' at once when there is none (never waits for it). */
export const text = async (locator) =>
  (await locator.count()) ? ((await locator.first().textContent()) ?? '').trim() : '(absent)';

/** The Firmware screen's Installed row, once it reads a version. */
export async function fwVersion(page) {
  const cell = page.getByTestId('fw-version');
  let seen = '';
  await waitUntil(
    page,
    async () => {
      seen = await text(cell);
      return seen !== '' && seen !== '(absent)' && !seen.startsWith('—');
    },
    DEVICE_WAIT_MS,
    `the Installed row never read a version (it reads ${JSON.stringify(seen)})`,
  );
  return seen;
}

export const setFile = (page, name, buffer) =>
  page.getByTestId('firmware-file').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });

/**
 * Watch the live stream for `ms`: how many new samples arrived (a new
 * `__madLive.latest().t`) and the longest stretch without one.
 */
export async function liveFor(page, ms) {
  return page.evaluate(async (span) => {
    const L = globalThis.__madLive;
    if (!L) return { ticks: -1, maxGap: -1 };
    let last = L.latest()?.t ?? null;
    let lastAt = performance.now();
    let ticks = 0;
    let maxGap = 0;
    const t0 = performance.now();
    while (performance.now() - t0 < span) {
      await new Promise((r) => setTimeout(r, 10));
      const t = L.latest()?.t ?? null;
      const at = performance.now();
      if (t !== last) {
        ticks += 1;
        maxGap = Math.max(maxGap, at - lastAt);
        lastAt = at;
        last = t;
      }
    }
    maxGap = Math.max(maxGap, performance.now() - lastAt);
    return { ticks, maxGap: Math.round(maxGap) };
  }, ms);
}

/** Start a background watch of the live stream (read with `readLiveWatch`). */
export const startLiveWatch = (page) =>
  page.evaluate(() => {
    const L = globalThis.__madLive;
    clearInterval(window.__fwLiveTimer);
    const m = { ticks: 0, maxGap: 0, last: L?.latest()?.t ?? null, lastAt: performance.now(), t0: performance.now() };
    window.__fwLive = m;
    window.__fwLiveTimer = setInterval(() => {
      const t = L?.latest()?.t ?? null;
      const at = performance.now();
      if (t !== m.last) {
        m.ticks += 1;
        m.maxGap = Math.max(m.maxGap, at - m.lastAt);
        m.lastAt = at;
        m.last = t;
      }
    }, 10);
  });
export const readLiveWatch = (page) =>
  page.evaluate(() => {
    clearInterval(window.__fwLiveTimer);
    const m = window.__fwLive;
    const at = performance.now();
    return { ticks: m.ticks, maxGap: Math.round(Math.max(m.maxGap, at - m.lastAt)), spanMs: Math.round(at - m.t0) };
  });

/** Samples still arriving: some in 2 s, none more than 500 ms apart. */
export async function assertLive(page, what) {
  const live = await liveFor(page, 2000);
  assert(live.ticks >= 5 && live.maxGap < 500, `${what}: the live stream ${live.ticks < 0 ? 'hook is absent' : `had ${live.ticks} new samples in 2 s, longest gap ${live.maxGap} ms`}`);
  return live;
}

/**
 * Watch the Firmware screen while it programs: every 15 ms, while the status
 * says the app is busy, every control must be disabled and the Write button
 * must read 'Programming…'. Read with `readLockWatch`.
 */
export const startLockWatch = (page) =>
  page.evaluate(() => {
    const ids = [
      'choose-local-file',
      'firmware-file',
      'choose-flash-port',
      'board-P2Eval',
      'board-MaDEdge',
      'install-recommended',
      'flash-firmware',
    ];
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
    const m = { seen: {}, first: {}, violations: [], ticks: 0 };
    window.__fwLock = m;
    window.__fwLockTimer = setInterval(() => {
      const status = (q('flash-status')?.textContent ?? '').trim();
      const phase = phaseOf(status);
      if (!phase) return;
      m.ticks += 1;
      m.seen[phase] = (m.seen[phase] ?? 0) + 1;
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

/** The app's log entries for category `cat` (and tag `tag`) logged after `since` (ms, the log's clock). */
export async function logEntries(page, cat, tag, since = 0) {
  const entries = (await readAppLog(page))?.entries ?? [];
  return entries.filter((e) => e.cat === cat && (tag === undefined || e.tag === tag) && (e.t ?? 0) >= since);
}

// ── Release manifest stand-in (src/firmware/release.ts) ─────────────────────

/**
 * Route the firmware manifest and its images. `state.boards` names the
 * boards the release lists ('both' or 'p2only'); `state.serve` how the image
 * is served ('true', 'flip' = one byte altered, 'short' = its last byte cut).
 * Every image request is pushed to `state.fetched` (its file name).
 */
export async function routeRelease(page, { version, image, protocol }) {
  const state = { boards: 'both', serve: 'true', fetched: [] };
  const assetOf = (board) => `MaD-Firmware-${version}-${board}.bin`;
  const entry = (board) => ({
    assetName: assetOf(board),
    size: image.bytes.length,
    sha256: image.sha256,
    path: `firmware/${assetOf(board)}`,
  });
  await page.route(/\/firmware\/manifest\.json(\?|$)/, (route) => {
    const boards = state.boards === 'both' ? { P2Eval: entry('P2Eval'), MaDEdge: entry('MaDEdge') } : { P2Eval: entry('P2Eval') };
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        releases: [
          {
            tag: `firmware-v${version}`,
            version,
            ...entry('P2Eval'),
            publishedAt: null,
            htmlUrl: 'https://example.invalid/release',
            boards,
            protocolVersion: protocol,
          },
        ],
      }),
    });
  });
  await page.route(/\/firmware\/MaD-Firmware-[^/?]+\.bin(\?|$)/, (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop();
    state.fetched.push(name);
    let body = Buffer.from(image.bytes);
    if (state.serve === 'flip') body[body.length >> 1] ^= 0x01;
    if (state.serve === 'short') body = body.subarray(0, body.length - 1);
    return route.fulfill({ contentType: 'application/octet-stream', body });
  });
  return { state, assetOf, tag: `firmware-v${version}` };
}

// ── Per-behaviour claims ────────────────────────────────────────────────────

/** One behaviour's verdict, built from named steps; a failed step does not stop the rest. */
export function claim(id) {
  const c = { id, notes: [], problems: [], done: false };
  c.step = async (name, fn) => {
    try {
      const out = await fn();
      if (typeof out === 'string' && out) c.notes.push(`${name}: ${out}`);
      return out;
    } catch (err) {
      c.problems.push(`${name}: ${msg(err)}`);
      return undefined;
    }
  };
  return c;
}

/** A scenario stopped early: every claim not finished fails with why. */
export function abandon(claims, err) {
  for (const c of claims) if (!c.done) c.problems.push(`not finished: ${msg(err)}`);
}

/** Record `c`'s verdict. */
export function verdictOf(v, c) {
  if (!c.problems.length && !c.notes.length) c.problems.push('no step of this behaviour ran');
  if (c.problems.length) {
    v.fail(c.id, c.problems.join(' | ') + (c.notes.length ? ` [passed: ${c.notes.join('; ')}]` : ''));
  } else {
    v.pass(c.id, c.notes.join('; '));
  }
}
