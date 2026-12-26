/* global window, document, sessionStorage, localStorage, MessageEvent, URL, setTimeout, setInterval, clearInterval, console */
/**
 * Shared by HIL-MAIN-COMPAT (main-compat.mjs) and HIL-MAIN-DIAG
 * (main-diag.mjs): one tap on the page's socket to the CONTROL bridge, the
 * hosted-release server, and small readers of the app.
 *
 * The tap (`installMainTap`, an init script after newSilPage's fake serial)
 * sees every byte between the app and the machine on the control port
 * (BRIDGE_URL; the programming port's bridge is only counted) and can:
 *   - answer a READ itself (`reads`): 'drop' (never answered), 'nack' (a
 *     protocol 4 NACK [55 00 cmd reason]) or [bytes] (a DATA reply with that
 *     payload, e.g. device_info = 5: firmware one protocol ahead). The reply
 *     lands between two of the board's own frames;
 *   - mangle the app's next write(s) of one command (`mangle`): 'zero' sends
 *     zeros of the same length (no 0x55 reaches the firmware, so nothing
 *     answers), 'crc' inverts the CRC (the firmware NACKs BAD_CRC). The
 *     original frame is kept (`mangled[].frame`);
 *   - drop the machine's ACK of TEST_MOVE batches from the n-th one sent
 *     after arming (`drop`): the machine stored the batch, the app never
 *     hears so;
 *   - keep every write the app sends, payload as hex (`writes`), and every
 *     ACK/NACK the machine sends (`replies`), with Date.now() stamps (the
 *     app log's clock).
 * Opens, closes and page hides are kept in sessionStorage ('__mtLog'), which
 * outlives a navigation in the same tab.
 */
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readAppLog, waitPageTime, BRIDGE_URL, PROG_BRIDGE_URL } from '../fixtures.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const CONTROL_DIR = resolve(HERE, '..', '..');

export const msg = (err) => (err instanceof Error ? err.message : String(err));
export const say = (text) => console.log(`    · ${text}`);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** The protocol this app speaks (generated codec) and the schema's number. */
export function protocolNumbers() {
  const codec = readFileSync(join(CONTROL_DIR, 'src', 'protocol', 'generated', 'protoemb.ts'), 'utf8').match(/^export const PROTOCOL_VERSION = (\d+);$/m);
  const yaml = readFileSync(join(CONTROL_DIR, '..', '..', 'Protocol', 'MaDProtocol.yaml'), 'utf8').match(/^protocol_version:\s*(\d+)\s*$/m);
  return { app: codec ? Number(codec[1]) : NaN, schema: yaml ? Number(yaml[1]) : NaN };
}

/** The app's package version (Software/Control/package.json). */
export const PKG_VERSION = JSON.parse(readFileSync(join(CONTROL_DIR, 'package.json'), 'utf8')).version;

/** A DeviceInfo payload (uint32 LE protocolVersion). */
export const deviceInfoPayload = (p) => [p & 0xff, (p >> 8) & 0xff, (p >> 16) & 0xff, (p >>> 24) & 0xff];

/** Space-separated lowercase hex, first byte first (byteRing.ts hexOf). */
export const hexOf = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');

// ── The tap (init script: self-contained, it is serialised) ─────────────────

export function installMainTap({ bridgeUrl, progUrl }) {
  const Native = window.WebSocket;
  const hostOf = (url) => {
    try {
      return new URL(String(url)).host;
    } catch {
      return '';
    }
  };
  const bridgeHost = hostOf(bridgeUrl);
  const progHost = hostOf(progUrl);
  const CAP = 4000;
  const tap = {
    reads: {},
    nackReason: 0x01,
    clearReadsOnProg: false,
    opens: 0,
    progOpens: 0,
    closeCalls: 0,
    wireReads: {},
    withheld: {},
    injected: 0,
    mangle: null,
    mangled: [],
    drop: null,
    batches: 0,
    pendingDrop: false,
    dropped: [],
    writes: [],
    replies: [],
    states: 0,
    stateAt: 0,
    infoReplies: [],
    splitTx: 0,
  };
  window.__mt = tap;
  const LOG = '__mtLog';
  const persist = (what) => {
    try {
      const rows = JSON.parse(sessionStorage.getItem(LOG) ?? '[]');
      rows.push({ what, t: Date.now(), url: String(window.location.href) });
      sessionStorage.setItem(LOG, JSON.stringify(rows.slice(-200)));
    } catch {
      /* storage unavailable: the counters still hold */
    }
  };
  window.addEventListener('pagehide', () => persist('pagehide'));
  const crc8 = (bytes) => {
    let crc = 0;
    for (const byte of bytes) {
      let b = byte;
      for (let i = 0; i < 8; i++) {
        const mix = (crc ^ b) & 1;
        crc >>= 1;
        if (mix) crc ^= 0x8c;
        b >>= 1;
      }
    }
    return crc;
  };
  const hex = (arr) => Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join(' ');
  const asBytes = (data) => {
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    return null;
  };
  const keep = (list, row) => {
    if (list.length < CAP) list.push(row);
  };
  /** Bytes a frame starting at b[0] = 0x55 needs: 0 = not known yet, -1 = not a frame. */
  const frameLen = (b) => {
    if (b.length < 2) return 0;
    const type = b[1];
    if (type === 0) return 4;
    if (type === 1) return 3;
    if (type === 2 || type === 3) {
      if (b.length < 5) return 0;
      const len = b[3] | (b[4] << 8);
      return len > 4096 ? -1 : 6 + len;
    }
    return -1;
  };

  class MainTapSocket extends Native {
    constructor(url, protocols) {
      super(url, protocols);
      const host = hostOf(url);
      if (host === progHost) {
        tap.progOpens += 1;
        persist('programming-open');
        if (tap.clearReadsOnProg) {
          tap.reads = {};
          tap.clearReadsOnProg = false;
        }
        return;
      }
      if (host !== bridgeHost) return;
      tap.opens += 1;
      persist('open');
      let handler = null;
      Object.defineProperty(this, 'onmessage', {
        configurable: true,
        get: () => handler,
        set: (fn) => {
          handler = fn;
        },
      });
      const deliver = (event) => {
        if (handler) handler.call(this, event);
      };
      const deliverBytes = (arr) => {
        if (arr.length) deliver(new MessageEvent('message', { data: Uint8Array.from(arr).buffer }));
      };

      // Board → page, whole frames: a frame held back until it is complete,
      // so a reply made here lands between two of the board's frames.
      let rxBuf = [];
      const pending = [];
      const flushPending = () => {
        while (pending.length && rxBuf.length === 0) {
          tap.injected += 1;
          deliverBytes(pending.shift());
        }
      };
      const onFrame = (f) => {
        const type = f[1];
        const cmd = f[2];
        const t = Date.now();
        if (type === 1) {
          if (cmd === 4 && tap.pendingDrop) {
            tap.pendingDrop = false;
            const last = tap.dropped[tap.dropped.length - 1];
            if (last && last.ackDroppedAt === null) last.ackDroppedAt = t;
            keep(tap.replies, { t, k: 'ack', cmd, dropped: true });
            return false;
          }
          if (cmd === 4) tap.pendingDrop = false;
          keep(tap.replies, { t, k: 'ack', cmd });
        } else if (type === 0) {
          if (cmd === 4) tap.pendingDrop = false;
          keep(tap.replies, { t, k: 'nack', cmd, reason: f[3] });
        } else if (type === 2 && cmd === 1 && f.length === 8) {
          tap.states += 1;
          tap.stateAt = t;
        } else if (type === 2 && cmd === 5) {
          keep(tap.infoReplies, { t, payload: hex(f.slice(5, f.length - 1)) });
        }
        return true;
      };
      Native.prototype.addEventListener.call(this, 'message', (e) => {
        if (typeof e.data === 'string') {
          deliver(e);
          return;
        }
        const bytes = new Uint8Array(e.data);
        for (const b of bytes) rxBuf.push(b);
        let out = [];
        for (;;) {
          if (rxBuf.length === 0) break;
          if (rxBuf[0] !== 0x55) {
            let i = rxBuf.indexOf(0x55);
            if (i < 0) i = rxBuf.length;
            out.push(...rxBuf.splice(0, i));
            continue;
          }
          const n = frameLen(rxBuf);
          if (n === -1) {
            out.push(rxBuf.shift());
            continue;
          }
          if (n === 0 || rxBuf.length < n) break;
          const frame = rxBuf.splice(0, n);
          if (onFrame(frame)) out.push(...frame);
          if (pending.length && rxBuf.length === 0) {
            deliverBytes(out);
            out = [];
            flushPending();
          }
        }
        deliverBytes(out);
      });

      // Page → board: READ [55 00 cmd]; WRITE [55 01 cmd len16 payload crc].
      const send = Native.prototype.send;
      this.send = (data) => {
        if (typeof data === 'string') return send.call(this, data);
        const b = asBytes(data);
        if (!b) return send.call(this, data);
        const out = [];
        let changed = false;
        let i = 0;
        while (i < b.length) {
          if (b[i] !== 0x55 || i + 3 > b.length) {
            out.push(b[i]);
            i += 1;
            continue;
          }
          const type = b[i + 1];
          const cmd = b[i + 2];
          if (type === 0) {
            tap.wireReads[cmd] = (tap.wireReads[cmd] ?? 0) + 1;
            const mode = tap.reads[cmd];
            if (mode === undefined || mode === null) {
              out.push(0x55, 0, cmd);
            } else {
              changed = true;
              tap.withheld[cmd] = (tap.withheld[cmd] ?? 0) + 1;
              if (mode === 'nack') pending.push([0x55, 0x00, cmd, tap.nackReason]);
              else if (Array.isArray(mode)) pending.push([0x55, 0x02, cmd, mode.length & 0xff, mode.length >> 8, ...mode, crc8(mode)]);
              setTimeout(flushPending, 2);
            }
            i += 3;
            continue;
          }
          if (type !== 1 || i + 5 > b.length) {
            out.push(b[i]);
            i += 1;
            continue;
          }
          const len = b[i + 3] | (b[i + 4] << 8);
          const end = i + 6 + len;
          if (end > b.length) {
            tap.splitTx += 1;
            out.push(...b.subarray(i));
            break;
          }
          const frame = Array.from(b.subarray(i, end));
          const payload = frame.slice(5, 5 + len);
          const t = Date.now();
          const row = { t, cmd, n: len, hex: hex(payload) };
          const m = tap.mangle;
          let sent = frame;
          if (m && m.left > 0 && cmd === m.cmd && (m.len === undefined || m.len === len) && (!m.batch || (len > 4 && (len - 4) % 8 === 0))) {
            m.left -= 1;
            sent = m.mode === 'crc' ? [...frame.slice(0, -1), frame[frame.length - 1] ^ 0xff] : frame.map(() => 0);
            tap.mangled.push({ t, cmd, mode: m.mode, n: len, frame: hex(frame), payload: hex(payload) });
            row.mangled = m.mode;
            changed = true;
          }
          // Protocol 5: a batch is its program position (u32) then n 8-byte moves.
          if (cmd === 4 && len > 4 && (len - 4) % 8 === 0) {
            tap.batches += 1;
            row.batch = tap.batches;
            const d = tap.drop;
            if (d && tap.batches - d.base >= d.fromBatch) {
              tap.pendingDrop = true;
              row.ackDrop = true;
              tap.dropped.push({ t, batch: tap.batches, n: len, payload: hex(payload), ackDroppedAt: null });
            }
          }
          keep(tap.writes, row);
          out.push(...sent);
          i = end;
        }
        if (!changed) return send.call(this, data);
        if (out.length === 0) {
          // Nothing for the board: ack it here, as the bridge acks a frame its port drained.
          setTimeout(() => deliver(new MessageEvent('message', { data: '{"ack":true}' })), 0);
          return undefined;
        }
        return send.call(this, Uint8Array.from(out));
      };
      this.close = (...args) => {
        tap.closeCalls += 1;
        persist('close');
        return Native.prototype.close.apply(this, args);
      };
    }
  }
  window.WebSocket = MainTapSocket;
}

export const TAP_ARG = { bridgeUrl: BRIDGE_URL, progUrl: PROG_BRIDGE_URL };

/** Change the tap's settings (Object.assign on window.__mt). */
export const tapSet = (page, patch) =>
  page.evaluate((p) => {
    Object.assign(window.__mt, p);
  }, patch);

/** The tap's counters and lists, copied out of the page. */
export const tapGet = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__mt ?? null)));

/** Mangle the app's next `count` writes of `cmd` ('zero' or 'crc'); `len` / `batch` narrow which. */
export const armMangle = (page, cmd, mode, { count = 1, len, batch = false } = {}) =>
  page.evaluate((m) => {
    window.__mt.mangle = m;
  }, { cmd, mode, left: count, ...(len === undefined ? {} : { len }), batch });

export const disarmMangle = (page) =>
  page.evaluate(() => {
    if (window.__mt) window.__mt.mangle = null;
  }).catch(() => {});

/** Drop the machine's ACK of every TEST_MOVE batch from the `fromBatch`-th sent after now. */
export const armAckDrop = (page, fromBatch) =>
  page.evaluate((k) => {
    const t = window.__mt;
    t.drop = { fromBatch: k, base: t.batches };
    t.pendingDrop = false;
  }, fromBatch);

export const disarmAckDrop = (page) =>
  page.evaluate(() => {
    if (window.__mt) {
      window.__mt.drop = null;
      window.__mt.pendingDrop = false;
    }
  }).catch(() => {});

/** The opens, closes and page hides kept in sessionStorage. */
export const tapLog = (page) => page.evaluate(() => JSON.parse(sessionStorage.getItem('__mtLog') ?? '[]'));

/** The page's wall clock (the app log's `t` is on it). */
export const pageNow = (page) => page.evaluate(() => Date.now());

// ── The app's log ───────────────────────────────────────────────────────────

/** The app's session log entries; worker entries arrive in 250 ms batches, so let one land first. */
export async function logNow(page, { settleMs = 400 } = {}) {
  if (settleMs) await waitPageTime(page, settleMs);
  return ((await readAppLog(page)) ?? { entries: [] }).entries;
}
export const pick = (entries, cat, tag, t = -Infinity) => entries.filter((e) => e.cat === cat && e.tag === tag && e.t >= t);
export const txOf = (entries, name, t = -Infinity) =>
  pick(entries, 'proto', 'tx', t).filter((e) => String(e.msg ?? '').startsWith(`${name}(`));
export const toastsOf = (entries, text, t = -Infinity) =>
  pick(entries, 'store', 'toast', t).filter((e) => (typeof text === 'string' ? e.msg === text : text.test(e.msg ?? '')));

/** Poll `fn` (host time) until truthy; throws with `what` after `timeoutMs`. */
export async function until(what, fn, timeoutMs = 20_000, every = 100) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const got = await fn();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await sleep(every);
  }
}

/** Poll `fn` until truthy; null after `timeoutMs`. */
export async function within(fn, timeoutMs, every = 100) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const got = await fn();
    if (got) return got;
    if (Date.now() > end) return null;
    await sleep(every);
  }
}

/** Dismiss every toast, the way a click on each would (the store's dismissNotification). */
export const clearToasts = (page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const s = useStore.getState();
    for (const n of s.notifications.slice()) s.dismissNotification(n.id);
  }).catch(() => {});

/** Best effort: motion off through the store (a disable always goes through), if the page is connected. */
export async function motionOff(page) {
  try {
    if (!page || page.isClosed()) return;
    await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      if (useStore.getState().connection === 'connected') await useStore.getState().setMotionEnabled(false);
    });
  } catch {
    /* best effort: a recovery must never mask the failure it follows */
  }
}

/** One behaviour's claim, judged from parts: PASS only when every part held. */
export function claim(id) {
  const c = {
    id,
    ok: [],
    bad: [],
    expect(cond, good, bad) {
      if (cond) c.ok.push(good);
      else c.bad.push(bad ?? good);
      return cond;
    },
    note(text) {
      c.ok.push(text);
    },
    async step(what, fn) {
      try {
        const out = await fn();
        if (typeof out === 'string' && out) c.ok.push(`${what}: ${out}`);
        else c.ok.push(what);
        return true;
      } catch (err) {
        c.bad.push(`${what}: ${msg(err)}`);
        return false;
      }
    },
  };
  return c;
}

/**
 * One verdict per behaviour id, whatever happens: `finish` FAILs every id left
 * without one. Verdicts are recorded once, in the order given.
 */
export function ledger(v, ids) {
  const done = new Set();
  const once = (id, fn) => {
    if (!ids.includes(id)) throw new Error(`HARNESS: ${id} is not one of this scenario's behaviours`);
    if (done.has(id)) return;
    done.add(id);
    fn();
  };
  return {
    pass: (id, note = '') => once(id, () => v.pass(id, note)),
    fail: (id, note) => once(id, () => v.fail(id, note)),
    blocked: (id, note) => once(id, () => v.blocked(id, note)),
    benchLimit: (id, note) => once(id, () => v.benchLimit(id, note)),
    /** FAIL with the broken parts (and what held), else PASS with what held. `prefix` names a known bug. */
    claim(c, { prefix = '', blocked = '' } = {}) {
      const held = c.ok.join('; ');
      if (c.bad.length) once(c.id, () => v.fail(c.id, `${prefix}${c.bad.join(' | ')}${held ? ` — held: ${held}` : ''}`));
      else if (!c.ok.length) once(c.id, () => v.fail(c.id, 'HARNESS: no part of this behaviour ran'));
      else if (blocked) once(c.id, () => v.blocked(c.id, `${blocked} — checked meanwhile: ${held}`));
      else once(c.id, () => v.pass(c.id, held));
    },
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

// ── The compat banner ───────────────────────────────────────────────────────

/** The operator's sentences, as src/domain/firmwareCompat.ts words them. */
export const SAY = {
  firmwareTooOld: (dev, app) =>
    `The machine's firmware is too old for this version of MaD Control (protocol ${dev}; this app needs ${app}). Motion is disabled until the firmware is updated.`,
  appTooOld: (dev, app) =>
    `The machine's firmware is newer than this version of MaD Control (protocol ${dev}; this app speaks ${app}). Motion is disabled: open a MaD Control that speaks protocol ${dev}, or install firmware for this app.`,
  release: (version, dev) => `MaD Control ${version} speaks protocol ${dev}.`,
  none: (dev) => `No released MaD Control speaks protocol ${dev}, so the machine is probably running a development firmware build.`,
  unknown: (dev) => `The list of MaD Control releases could not be loaded, so this app cannot tell which release speaks protocol ${dev}.`,
  unanswered:
    "The machine's firmware did not say which protocol it speaks, so this app cannot tell whether it can drive it. Motion is disabled: check the connection and reconnect, or update the firmware.",
};

export const banner = (page) => page.getByTestId('firmware-compat');
export const bannerOf = (page, kind) => page.locator(`[data-testid="firmware-compat"][data-kind="${kind}"]`);
export const bannerText = async (page) => oneLine(await banner(page).locator('span').first().textContent().catch(() => ''));
export const classOf = async (locator) => ((await locator.getAttribute('class').catch(() => '')) ?? '').split(/\s+/).filter(Boolean);

/** Record every change of the compat banner's data-kind (null = no banner) with Date.now(), polled every 20 ms. */
export async function watchBanner(page) {
  await page.evaluate(() => {
    clearInterval(window.__bannerTimer);
    const seen = [];
    window.__bannerSeen = seen;
    let was;
    const look = () => {
      const el = document.querySelector('[data-testid="firmware-compat"]');
      const kind = el ? el.getAttribute('data-kind') : null;
      const text = el ? (el.querySelector('span')?.textContent ?? '') : '';
      const key = `${kind}|${text}`;
      if (key !== was) {
        seen.push({ kind, text, t: Date.now() });
        was = key;
      }
    };
    look();
    window.__bannerTimer = setInterval(look, 20);
  });
}
export const bannerSeen = (page) => page.evaluate(() => window.__bannerSeen ?? []);

/** The store's connection facts. */
export const storeFacts = (page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const s = useStore.getState();
    return {
      connection: s.connection,
      responding: s.responding,
      firmware: s.firmwareVersion ?? null,
      compat: s.firmwareCompat?.kind ?? null,
      deviceProtocol: s.deviceProtocol ?? null,
      motion: s.machineState?.motionEnabled ?? null,
      serialPref: localStorage.getItem('mad.serialPref'),
    };
  });

// ── The hosted release (src/hosting.ts), served from here ───────────────────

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
  '.ico': 'image/x-icon',
};

/**
 * Serve a release build (`dir`, built with base /app/v<version>/) the way the
 * site does: every /app/v<x>/ folder serves it (so an opened release runs the
 * same app), /app/versions.json answers per `state.mode` ('ok' with
 * `state.versions`, '503', 'abort' (the request fails), 'hold' (unanswered
 * until `release()`)), /app/ is a stub of the redirect to the latest, and
 * /app/firmware/manifest.json lists no release. Counts every request.
 */
export async function serveHosted(dir) {
  const root = resolve(dir);
  const state = { mode: 'ok', versions: null, versionGets: [], rootGets: [], pages: [], held: [] };
  const sockets = new Set();
  const answerVersions = (res) => {
    res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(state.versions));
  };
  const server = createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
      if (path === '/app/versions.json') {
        state.versionGets.push({ t: Date.now(), mode: state.mode });
        if (state.mode === '503') {
          res.writeHead(503, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
          res.end('Service Unavailable');
        } else if (state.mode === 'abort') {
          req.socket.destroy();
        } else if (state.mode === 'hold') {
          state.held.push(res);
        } else {
          answerVersions(res);
        }
        return;
      }
      if (path === '/app/' || path === '/app/index.html') {
        state.rootGets.push({ t: Date.now(), url: req.url });
        res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
        res.end('<!doctype html><html><head><title>HIL stub: /app/</title></head><body>HIL stub of the /app/ redirect to the latest release</body></html>');
        return;
      }
      if (path === '/app/firmware/manifest.json') {
        res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ releases: [] }));
        return;
      }
      const m = /^\/app\/v([^/]+)\/(.*)$/.exec(path);
      if (!m) {
        res.writeHead(404).end();
        return;
      }
      const rel = m[2] || 'index.html';
      if (rel === 'index.html') state.pages.push({ t: Date.now(), version: m[1] });
      const file = normalize(join(root, rel));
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
    state,
    /** Answer every held versions.json request with the current list. */
    release() {
      for (const res of state.held.splice(0)) answerVersions(res);
    },
    close: () =>
      closed
        ? Promise.resolve()
        : new Promise((r) => {
            closed = true;
            for (const res of state.held.splice(0)) res.destroy();
            for (const s of sockets) s.destroy();
            server.close(() => r());
          }),
  };
}

// ── Bug reports (About › Report a bug) ──────────────────────────────────────

/**
 * Every download the page makes, read whole (a bug-report bundle is a few MB).
 * `since(n)` lists those after the n-th.
 */
export function downloadKeeper(page) {
  const list = [];
  page.on('download', async (d) => {
    const row = { name: d.suggestedFilename(), text: null, error: null };
    list.push(row);
    try {
      const path = await d.path();
      row.text = path ? readFileSync(path, 'utf8') : null;
    } catch (err) {
      row.error = msg(err);
    }
  });
  return {
    get count() {
      return list.length;
    },
    since: (n) => list.slice(n),
  };
}
