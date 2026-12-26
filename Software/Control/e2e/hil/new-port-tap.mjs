/* global window, performance, URL, setTimeout, TextDecoder, process, console, navigator */
/**
 * Taps for HIL-MAIN-TWOPORT and HIL-MAIN-NACK (e2e/hil/main-twoport.mjs,
 * e2e/hil/main-nack.mjs) on main's two-port bench, protocol 4.
 *
 * In the page, `installPortTap` (an init script, added AFTER newSilPage's
 * fake serial) wraps every WebSocket the fake serial opens to a bridge and
 * keeps, per role ('control' = BRIDGE_URL, 'programming' = PROG_BRIDGE_URL):
 *
 *   - opens and closes of the socket (one per port open);
 *   - tx: the app's binary writes, parsed as protocol frames (READ
 *     [55 00 id], WRITE [55 01 id len16 payload crc8]); the 100 Hz sample and
 *     state polls are only counted; bytes outside a frame are counted as stray
 *     (a loader's bytes on the control port would be stray); text frames (the
 *     bridge's `{"signals": …}` control channel, a DTR edge) are listed;
 *   - rx on the control port: protocol 4 frames (ACK [55 01 id], NACK
 *     [55 00 id reason], DATA / NOTIFICATION [55 02|03 id len16 payload
 *     crc8]); samples as (t, machine position mm), state frames, every other
 *     reply; bytes between frames are counted as stray, with the first few
 *     kept; rx on the programming port is kept as text (the debug log);
 *   - send(bytes): a raw write to the control port on the app's own socket, as
 *     one bridge write; the bridge's ack of it is swallowed so the fake
 *     serial's backpressure keeps pairing acks with the app's writes.
 *
 * protocol-tap.mjs (HIL-PROTOCOL) still reads a NACK as 3 bytes, so its rows
 * carry no reason; this one reads protocol 4's reason byte.
 *
 * Times are the page's wall clock (`performance.timeOrigin + now()`), the
 * base of the app's log (src/diagnostics/log.ts).
 *
 * Node side: a J1 debug-log reader that stays open (its open resets the P2),
 * the control and programming bridges' open counts from their logs, and
 * raw-frame builders.
 */
import { Buffer } from 'node:buffer';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { newSilPage, readAppLog, markAppLog, BRIDGE_URL, PROG_BRIDGE_URL, DEVICE_WAIT_MS } from '../fixtures.mjs';
import { HIL_DEBUG_IMAGE, J1_BOOT_MS, assertNoDebugLog } from '../hil-reset.mjs';

/** Init script: `page.addInitScript(installPortTap, { control: BRIDGE_URL, programming: PROG_BRIDGE_URL })`. Self-contained. */
export function installPortTap({ control, programming }) {
  const Native = window.WebSocket;
  const hostOf = (u) => {
    try {
      return new URL(String(u)).host;
    } catch {
      return '';
    }
  };
  const roleByHost = { [hostOf(control)]: 'control', [hostOf(programming)]: 'programming' };
  const now = () => performance.timeOrigin + performance.now();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const crc8 = (data) => {
    let crc = 0;
    for (let i = 0; i < data.length; i += 1) {
      let b = data[i];
      for (let j = 0; j < 8; j += 1) {
        const mix = (crc ^ b) & 1;
        crc >>= 1;
        if (mix) crc ^= 0x8c;
        b >>= 1;
      }
    }
    return crc;
  };
  const unpack = (buf, off, bits) => {
    let v = 0;
    for (let i = 0; i < bits; i += 1) {
      const bit = off + i;
      if ((buf[bit >> 3] >> (bit & 7)) & 1) v += 2 ** i;
    }
    return v;
  };
  const dec = new TextDecoder();
  const CAP = 400_000;
  const mk = () => ({
    opens: [],
    closes: [],
    closeCalls: [],
    current: null,
    rx: [],
    rxStray: 0,
    strays: [],
    bad: 0,
    st: [],
    sp: [],
    rxText: '',
    tx: [],
    polls: 0,
    txBytes: 0,
    txStray: 0,
    txText: [],
    swallowed: 0,
  });
  const tap = { control: mk(), programming: mk() };
  window.__ptap = tap;

  /** A frame parser over a byte stream: protocol 4 rx (device → app) or tx (app → device). */
  const parser = (role, dir) => {
    const t = tap[role];
    let st = 0;
    let type = 0;
    let cmd = 0;
    let len = 0;
    let buf = null;
    let n = 0;
    const stray = (b) => {
      if (dir === 'rx') {
        t.rxStray += 1;
        if (t.strays.length < 64) t.strays.push({ t: now(), b });
      } else t.txStray += 1;
    };
    const pushRx = (row) => {
      if (t.rx.length < CAP) t.rx.push(row);
    };
    const doneRx = (ok) => {
      const at = now();
      if (type === 1) return pushRx({ t: at, k: 'ack', cmd });
      if (type === 0) return pushRx({ t: at, k: 'nack', cmd, reason: buf });
      if (!ok) {
        t.bad += 1;
        return pushRx({ t: at, k: 'bad', type, cmd, n: len });
      }
      if (type === 3) {
        const end = buf.indexOf(0, 1);
        return pushRx({ t: at, k: 'note', level: buf[0], msg: dec.decode(buf.subarray(1, end > 0 ? end : buf.length)) });
      }
      if (cmd === 0 && len === 24) {
        if (t.st.length < CAP) {
          t.st.push(at);
          t.sp.push(unpack(buf, 31, 31) / 1e6 - 1000);
        }
        return undefined;
      }
      if (cmd === 1 && len === 2) {
        return pushRx({ t: at, k: 'state', fault: unpack(buf, 0, 4), restr: unpack(buf, 4, 3), running: unpack(buf, 7, 1), motion: unpack(buf, 8, 1) });
      }
      return pushRx({ t: at, k: 'data', cmd, n: len, d: Array.from(buf.subarray(0, 64)) });
    };
    const doneTx = () => {
      const at = now();
      if (type === 0 && cmd <= 1) {
        t.polls += 1;
        return;
      }
      if (t.tx.length < CAP) t.tx.push({ t: at, k: type === 0 ? 'read' : 'write', cmd, n: type === 0 ? 0 : len, d: type === 0 ? [] : Array.from(buf.subarray(0, 32)) });
    };
    return (bytes) => {
      for (const b of bytes) {
        switch (st) {
          case 0:
            if (b === 0x55) st = 1;
            else stray(b);
            break;
          case 1:
            type = b;
            if ((dir === 'rx' && type <= 3) || (dir === 'tx' && type <= 1)) st = 2;
            else {
              stray(0x55);
              if (b !== 0x55) {
                stray(b);
                st = 0;
              }
            }
            break;
          case 2:
            cmd = b;
            if (dir === 'rx' && type === 1) {
              doneRx(true);
              st = 0;
            } else if (dir === 'rx' && type === 0) st = 7;
            else if (dir === 'tx' && type === 0) {
              doneTx();
              st = 0;
            } else st = 3;
            break;
          case 3:
            len = b;
            st = 4;
            break;
          case 4:
            len |= b << 8;
            if (len > 4096) {
              if (dir === 'rx') {
                t.bad += 1;
                pushRx({ t: now(), k: 'bad', type, cmd, n: len });
              }
              st = 0;
            } else {
              buf = new Uint8Array(len);
              n = 0;
              st = len > 0 ? 5 : 6;
            }
            break;
          case 5:
            buf[n] = b;
            n += 1;
            if (n >= len) st = 6;
            break;
          case 6:
            if (dir === 'rx') doneRx(crc8(buf) === b);
            else doneTx();
            st = 0;
            break;
          default:
            // case 7: a protocol 4 NACK's reason byte.
            buf = b;
            doneRx(true);
            st = 0;
        }
      }
    };
  };
  const bytesOf = (d) => {
    if (d instanceof ArrayBuffer) return new Uint8Array(d);
    if (ArrayBuffer.isView(d)) return new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
    return null;
  };

  class TapSocket extends Native {
    constructor(url, protocols) {
      super(url, protocols);
      const role = roleByHost[hostOf(url)];
      if (!role) return;
      const t = tap[role];
      t.opens.push(now());
      t.current = this;
      const rx = parser(role, 'rx');
      const tx = parser(role, 'tx');
      const origins = [];
      let handler = null;
      Object.defineProperty(this, 'onmessage', {
        configurable: true,
        get: () => handler,
        set: (fn) => {
          handler = fn;
        },
      });
      Native.prototype.addEventListener.call(this, 'message', (e) => {
        if (typeof e.data === 'string') {
          let msg = null;
          try {
            msg = JSON.parse(e.data);
          } catch {
            msg = null;
          }
          if (msg && msg.ack && origins.shift() === 'raw') {
            t.swallowed += 1;
            return;
          }
        } else {
          const b = bytesOf(e.data);
          if (b) {
            if (role === 'control') rx(b);
            else if (t.rxText.length < 200_000) t.rxText += String.fromCharCode(...b);
          }
        }
        if (handler) handler.call(this, e);
      });
      Native.prototype.addEventListener.call(this, 'close', () => t.closes.push(now()));
      // When the page asked for the close (the close event follows the bridge's handshake, later).
      const nativeClose = Native.prototype.close;
      this.close = (...args) => {
        t.closeCalls.push(now());
        return nativeClose.apply(this, args);
      };
      const send = Native.prototype.send;
      this.send = (data) => {
        if (typeof data === 'string') {
          t.txText.push({ t: now(), text: data.slice(0, 200) });
        } else {
          const b = bytesOf(data);
          if (b) {
            t.txBytes += b.length;
            if (role === 'control') tx(b);
          }
        }
        origins.push('app');
        return send.call(this, data);
      };
      this.rawSend = (bytes) => {
        origins.push('raw');
        if (t.tx.length < CAP) t.tx.push({ t: now(), k: 'raw', n: bytes.length, d: Array.from(bytes.subarray(0, 32)) });
        return send.call(this, bytes);
      };
    }
  }
  window.WebSocket = TapSocket;

  const matches = (e, spec) =>
    e.k === spec.k && (spec.cmd === undefined || e.cmd === spec.cmd) && (spec.reason === undefined || e.reason === spec.reason);

  /** Raw bytes to the machine on the control socket, as one bridge write; false when it is not open. */
  tap.send = (arr) => {
    const ws = tap.control.current;
    if (!ws || ws.readyState !== 1 || !ws.rawSend) return false;
    ws.rawSend(new Uint8Array(arr));
    return true;
  };
  /**
   * Send `arr` and wait for the first rx row matching each of `expect` (in
   * order), up to `timeoutMs`, then `settleMs` more. Returns the matches
   * (null when not all came) and every non-state row since the send.
   */
  tap.exchange = async (arr, { expect = [], timeoutMs = 600, settleMs = 0 } = {}) => {
    const c = tap.control;
    const i0 = c.rx.length;
    const t0 = now();
    if (!tap.send(arr)) throw new Error('HARNESS: the control socket is not open');
    const find = () => {
      const got = [];
      let j = i0;
      for (const spec of expect) {
        while (j < c.rx.length && !matches(c.rx[j], spec)) j += 1;
        if (j >= c.rx.length) return null;
        got.push({ ...c.rx[j], i: j, ms: c.rx[j].t - t0 });
        j += 1;
      }
      return got;
    };
    let got = find();
    while (!got && now() - t0 < timeoutMs) {
      await sleep(2);
      got = find();
    }
    if (settleMs > 0) await sleep(settleMs);
    const rows = c.rx.slice(i0).map((e) => ({ ...e, ms: e.t - t0 }));
    return { t0, got, replies: rows.filter((e) => e.k !== 'state'), states: rows.filter((e) => e.k === 'state') };
  };
}

// ── Page side, from Node ──

/** A summary of the tap for `role` since page time `t0`: rx rows (non-state), states, samples, strays, tx rows, opens, closes. */
export function tapSince(page, role, t0 = 0) {
  return page.evaluate(
    ({ r, since }) => {
      const t = window.__ptap?.[r];
      if (!t) return null;
      const samples = [];
      for (let j = 0; j < t.st.length; j += 1) if (t.st[j] >= since) samples.push([t.st[j], t.sp[j]]);
      return {
        rx: t.rx.filter((e) => e.t >= since && e.k !== 'state'),
        states: t.rx.filter((e) => e.t >= since && e.k === 'state'),
        samples,
        strays: t.strays.filter((s) => s.t >= since),
        rxStray: t.rxStray,
        bad: t.bad,
        tx: t.tx.filter((e) => e.t >= since),
        txText: t.txText.filter((e) => e.t >= since),
        txStray: t.txStray,
        txBytes: t.txBytes,
        polls: t.polls,
        opens: t.opens.filter((x) => x >= since).length,
        closes: t.closes.filter((x) => x >= since).length,
        rxText: t.rxText.slice(-20_000),
      };
    },
    { r: role, since: t0 },
  );
}

/** Raw-frame exchange on the control port (see `tap.exchange` in the page). */
export const tapExchange = (page, bytes, opts = {}) =>
  page.evaluate(({ b, o }) => window.__ptap.exchange(b, o), { b: bytes, o: opts });

/** The page's wall clock (the app log's and the tap's time base). */
export const pageNow = (page) => page.evaluate(() => performance.timeOrigin + performance.now());

/** Largest gap between consecutive samples (ms), the count, and the position span (mm) of `samples` [[t, p], …]. */
export function sampleStats(samples) {
  let gap = 0;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < samples.length; i += 1) {
    if (i > 0) gap = Math.max(gap, samples[i][0] - samples[i - 1][0]);
    lo = Math.min(lo, samples[i][1]);
    hi = Math.max(hi, samples[i][1]);
  }
  const ms = samples.length > 1 ? samples[samples.length - 1][0] - samples[0][0] : 0;
  return { n: samples.length, gapMs: gap, spanMm: samples.length ? hi - lo : NaN, lo, hi, hz: ms > 0 ? ((samples.length - 1) * 1000) / ms : 0 };
}

/** Bytes as hex, for a note. */
export const hex = (bytes) => bytes.map((b) => b.toString(16).padStart(2, '0')).join(' ');

/** NACK reason codes (Protocol/MaDProtocol.yaml nack_reasons, from 0x20). */
export const REASON = {
  REFUSED: 0x00,
  UNKNOWN_COMMAND: 0x01,
  BAD_CRC: 0x02,
  BAD_SIZE: 0x03,
  UNAVAILABLE: 0x04,
  BAD_VALUE: 0x05,
  MOTION_DISABLED: 0x20,
  FAULTED: 0x21,
  BUSY: 0x22,
  SD_QUEUE_FULL: 0x23,
  SD_READ_FAILED: 0x24,
  SD_BUSY: 0x25,
  SD_OPEN_FAILED: 0x26,
  PROFILE_INVALID: 0x27,
  PROGRAM_GAP: 0x28,
};
export const reasonName = (code) => Object.entries(REASON).find(([, v]) => v === code)?.[0] ?? `0x${Number(code).toString(16)}`;

// ── Frames ──

/** CRC-8/MAXIM (poly 0x8C reflected, init 0): the frame CRC. */
export function crc8(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    let b = byte;
    for (let j = 0; j < 8; j += 1) {
      const mix = (crc ^ b) & 1;
      crc >>= 1;
      if (mix) crc ^= 0x8c;
      b >>= 1;
    }
  }
  return crc;
}

/** WRITE frame [55 01 id len16 payload crc8]. */
export function writeFrame(cmd, payload = []) {
  const n = payload.length;
  return [0x55, 0x01, cmd & 0xff, n & 0xff, (n >> 8) & 0xff, ...payload, crc8(payload)];
}

/** Encode with the app's generated codec (src/protocol/generated/protoemb.ts): `encode<kind>`. */
export const encode = (page, kind, value) =>
  page.evaluate(
    async ({ k, v }) => {
      const codec = await import('/src/protocol/generated/protoemb.ts');
      return Array.from(codec[`encode${k}`](v));
    },
    { k: kind, v: value },
  );

// ── Node side: the J1 debug log and the bridges' logs ──

/**
 * Open the programming bridge (J1) at the debug log's 230400 and keep it
 * open, recording every chunk with its host time. The open itself resets
 * the P2 (DTR). Only inside a scenario that sets `opensProgrammingPort`, and
 * while nothing else needs J1 (its connections queue). The log is the debug
 * build's (E2E_HIL_DEBUG_IMAGE=1); the production image writes nothing.
 */
export async function openJ1Log() {
  const url = new URL(PROG_BRIDGE_URL);
  url.searchParams.set('baud', '230400');
  const ws = new WebSocket(url.href);
  const chunks = [];
  const t0 = Date.now();
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  ws.on('message', (data, isBinary) => {
    if (isBinary) chunks.push({ t: Date.now(), b: Buffer.from(data) });
  });
  const log = {
    openedAt: t0,
    chunks,
    /** All of it as latin1 text. */
    text: (since = 0) => Buffer.concat(chunks.filter((c) => c.t >= since).map((c) => c.b)).toString('latin1'),
    /** Every boot line with the host time its chunk arrived. */
    bootLines() {
      const out = [];
      let acc = '';
      for (const c of chunks) {
        const before = acc.length;
        acc += c.b.toString('latin1');
        const re = /Starting MaD Board (\S+)/g;
        let m;
        while ((m = re.exec(acc))) if (m.index + m[0].length > before) out.push({ t: c.t, version: m[1], at: m.index });
      }
      // De-duplicate (a line split over chunks is found once).
      return out.filter((x, i) => out.findIndex((y) => y.at === x.at) === i);
    },
    /** Wait until a boot line arrives at or after host time `since`; null after `ms`. */
    async awaitBoot(since, ms = 8000) {
      const end = Date.now() + ms;
      for (;;) {
        const hit = log.bootLines().find((x) => x.t >= since);
        if (hit) return hit;
        if (Date.now() > end) return null;
        await new Promise((r) => setTimeout(r, 25));
      }
    },
    /**
     * Wait out the open's reset: on the debug image, until its boot line
     * (throws after `ms` without one); on the production image, `J1_BOOT_MS`,
     * throwing if J1 printed a boot line (the bench runs the debug build).
     * Returns the host time the machine is taken to have booted.
     */
    async awaitReset(ms = 10_000) {
      if (HIL_DEBUG_IMAGE) {
        const boot = await log.awaitBoot(log.openedAt, ms);
        if (!boot) throw new Error(`HARNESS: J1 opened but no boot line within ${ms} ms (${log.text().slice(-300)})`);
        return boot.t;
      }
      const wait = log.openedAt + J1_BOOT_MS - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      assertNoDebugLog(log.text(), 'J1 log');
      return log.openedAt + J1_BOOT_MS;
    },
    async close() {
      ws.close();
      await new Promise((resolve) => {
        if (ws.readyState === WebSocket.CLOSED) resolve();
        else ws.once('close', resolve);
        setTimeout(resolve, 2000);
      });
    },
  };
  return log;
}

const HERE = dirname(fileURLToPath(import.meta.url));
/** The bench's bridge logs (tools/hw-ws-bridge.mjs stdout), beside this worktree. */
const LOG_DIR = process.env.E2E_BRIDGE_LOG_DIR || join(HERE, '..', '..', '..', '..', '.hil', 'logs');
const opensIn = (file) => {
  try {
    if (!existsSync(file)) return null;
    return (readFileSync(file, 'utf8').match(/client connected; opening serial/g) ?? []).length;
  } catch {
    return null;
  }
};
/** Opens the control bridge (9999) has logged so far; null without its log. */
export const controlBridgeOpens = () => opensIn(join(LOG_DIR, 'bridge-control.log'));
/** Opens the programming bridge (9998, J1) has logged so far; null without its log. */
export const progBridgeLogOpens = () => opensIn(join(LOG_DIR, 'bridge-prog.log'));

/** Log a line under the scenario's output. */
export const say = (s) => console.log(`    ${s}`);

// ── Pages ──

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Init script: count the chooser (navigator.serial.requestPort) with its page times. */
export function countChooser() {
  const serial = navigator.serial;
  if (!serial) return;
  const orig = serial.requestPort.bind(serial);
  window.__chooser = [];
  serial.requestPort = async (...args) => {
    window.__chooser.push(performance.timeOrigin + performance.now());
    return orig(...args);
  };
}

/** Add the port tap and the chooser counter to a page that has not navigated yet. */
export async function tapPage(page) {
  await page.addInitScript(installPortTap, { control: BRIDGE_URL, programming: PROG_BRIDGE_URL });
  await page.addInitScript(countChooser);
}

/** A fresh page with both ports (hilSerialArg options in `serial`), tapped. */
export async function tapped(serial = {}) {
  const s = await newSilPage({ serial });
  await tapPage(s.page);
  return s;
}

/** Poll `fn` (host time) until truthy; throws with `what` after `timeoutMs`. */
export async function until(what, fn, timeoutMs = DEVICE_WAIT_MS, every = 100) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const got = await fn();
    if (got) return got;
    if (Date.now() > end) throw new Error(`${what}: not within ${timeoutMs} ms`);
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


/**
 * Whether this page's machine has reported a SERVO_STALL (the app log's
 * machine-state transitions): the drive did not turn the motor. Returns a
 * short description, or null. On this bench every jog and test from about
 * 02:55 UTC on 2026-11-13 stalled within its first millimetre, for every
 * scenario on the bench (the same image moved normally before): a drive or
 * motor state a person has to look at, not what these scenarios measure.
 */
export async function stallSeen(page) {
  try {
    const es = (await readAppLog(page))?.entries ?? [];
    const hit = es.find((e) => e.tag === 'machine-state' && e.data?.faulted === 'SERVO_STALL');
    if (!hit) return null;
    const pos = await page.evaluate(() => globalThis.__madLive?.latest()?.machinePosition ?? null).catch(() => null);
    return `SERVO_STALL latched${Number.isFinite(pos) ? ` with Machine Position at ${pos.toFixed(3)} mm` : ''}`;
  } catch {
    return null;
  }
}

/** The BLOCKED note for a behaviour whose motion the bench's drive would not make. */
export const stallNote = (stall, what, expected) =>
  `bench: the drive did not turn the motor through ${what} (${stall}); since about 02:55 UTC (right after HIL-EXTRAS-UI's ` +
  'HIL-CAL-10 motor-calibration moves) jogs and tests on this bench stall within their first few millimetres, in other agents\' ' +
  'scenarios too (HIL-EXTRAS-UI-2, HIL-MAIN-MOTION-JUNCTION), with the same hil-2295820 image that moved normally before. ' +
  `A person must check the motor drive (its alarm, power, current) and the motor, then rerun: ${expected}`;
