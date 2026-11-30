/**
 * A protocol tap on the control port's bridge socket, for HIL-PROTOCOL
 * (e2e/hil/protocol.mjs). Protocol 4: a NACK is [55 00 id reason].
 *
 * tools/hw-ws-bridge.mjs has no raw-frame, tap or ack-dropping channel of its
 * own: binary WebSocket frames are serial bytes, and it acks each one once the
 * port has drained it. So the tap lives in the page, on the fake serial's
 * control-port socket (e2e/fixtures.mjs installFakeSerial; the programming
 * port's bridge is another host and is left alone), installed as an init
 * script BEFORE the page connects:
 *
 *   - rx: every frame the machine sends, parsed (Protocol/ProtoEmb framing,
 *     Protocol/ProtoEmb/core/templates/protocol_runtime.c.j2): ACK [55 01 id],
 *     NACK [55 00 id reason], DATA and NOTIFICATION [55 02|03 id len16
 *     payload crc8], each stamped with performance.now(). Samples (DATA 0,
 *     19 bytes) are kept apart as (t, machine position mm); a DATA whose CRC
 *     fails is a 'bad' row.
 *   - tx: every frame the app writes (its 100 Hz sample/state polls only
 *     counted) and every raw write of the harness.
 *   - send(bytes): a raw write to the machine on the same socket, as ONE bridge
 *     write (so the bytes reach the UART back to back). The bridge acks it like
 *     any write; the fake serial resolves its own writes' backpressure from
 *     those acks in order, so the acks of raw writes are swallowed here, in
 *     order, and the app's writes keep theirs.
 *   - hold: the app's writes are queued (not sent) until released, for a quiet
 *     line while the harness checks the firmware's parser timeout.
 *   - mangle: the app's next write of one command goes out with its CRC
 *     inverted (the firmware NACKs it) or as zeros of the same length (the
 *     firmware never sees a frame, so nothing answers).
 *
 * The app's own client sees the machine's replies to raw frames too. It
 * matches replies by command and kind (Protocol/ProtoEmb/runtime/src/client.rs
 * handle_frame), so a raw reply never completes one of its requests of another
 * command; it logs it as an error ("Mismatched ...") and may raise a throttled
 * "Device error" toast. Raw reads here use ids the app does not poll (2-5), so
 * their replies are the harness's alone.
 */
/* global window, performance, TextDecoder, URL, setTimeout */

/** Init script (page.addInitScript(installProtoTap, BRIDGE_URL)). Self-contained: it is serialised. */
export function installProtoTap(bridgeUrl) {
  const Native = window.WebSocket;
  let host = '';
  try {
    host = new URL(bridgeUrl).host;
  } catch {
    host = '';
  }
  const now = () => performance.now();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
  const unpack = (buf, off, bits) => {
    let v = 0;
    for (let i = 0; i < bits; i += 1) {
      const bit = off + i;
      if ((buf[bit >> 3] >> (bit & 7)) & 1) v += 2 ** i;
    }
    return v;
  };
  const dec = new TextDecoder();
  const CAP = 300_000;
  const tap = {
    sockets: 0,
    current: null,
    rx: [],
    tx: [],
    st: [],
    sp: [],
    polls: 0,
    swallowed: 0,
    bad: 0,
    hold: false,
    held: [],
    mangle: null,
    mangled: [],
    closes: [],
  };
  window.__pt = tap;

  const push = (row) => {
    if (tap.rx.length < CAP) tap.rx.push(row);
  };
  const rxParser = () => {
    let st = 0;
    let type = 0;
    let cmd = 0;
    let len = 0;
    let buf = null;
    let n = 0;
    let reason = 0;
    const done = (ok) => {
      const t = now();
      if (type === 1) {
        push({ t, k: 'ack', cmd });
        return;
      }
      if (type === 0) {
        push({ t, k: 'nack', cmd, reason });
        return;
      }
      if (!ok) {
        tap.bad += 1;
        push({ t, k: 'bad', type, cmd, n: len });
        return;
      }
      if (type === 3) {
        const end = buf.indexOf(0, 1);
        push({ t, k: 'note', level: buf[0], msg: dec.decode(buf.subarray(1, end > 0 ? end : buf.length)) });
      } else if (cmd === 0 && len === 24) {
        if (tap.st.length < CAP) {
          tap.st.push(t);
          tap.sp.push(unpack(buf, 31, 31) / 1e6 - 1000);
        }
      } else if (cmd === 1 && len === 2) {
        push({
          t,
          k: 'state',
          fault: unpack(buf, 0, 4),
          restr: unpack(buf, 4, 3),
          running: unpack(buf, 7, 1),
          motion: unpack(buf, 8, 1),
        });
      } else {
        push({ t, k: 'data', cmd, n: len, d: Array.from(buf.subarray(0, 128)) });
      }
    };
    return (bytes) => {
      for (const b of bytes) {
        switch (st) {
          case 0:
            if (b === 0x55) st = 1;
            break;
          case 1:
            type = b;
            if (type <= 3) st = 2;
            else st = b === 0x55 ? 1 : 0;
            break;
          case 2:
            cmd = b;
            if (type === 1) {
              done(true);
              st = 0;
            } else st = type === 0 ? 7 : 3;
            break;
          case 7:
            // The NACK's reason byte (protocol 3 on).
            reason = b;
            done(true);
            st = 0;
            break;
          case 3:
            len = b;
            st = 4;
            break;
          case 4:
            len |= b << 8;
            if (len > 4096) {
              tap.bad += 1;
              push({ t: now(), k: 'bad', type, cmd, n: len });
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
          default:
            done(crc8(buf) === b);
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
  const noteTx = (b, origin) => {
    const t = now();
    if (tap.tx.length >= CAP) return;
    if (origin === 'raw') {
      tap.tx.push({ t, k: 'raw', n: b.length, head: Array.from(b.subarray(0, 24)) });
      return;
    }
    if (b.length >= 3 && b[0] === 0x55) {
      if (b[1] === 0 && b[2] <= 1) {
        tap.polls += 1;
        return;
      }
      tap.tx.push({ t, k: b[1] === 0 ? 'read' : 'write', cmd: b[2], n: b.length >= 5 ? b[3] | (b[4] << 8) : 0 });
    } else tap.tx.push({ t, k: 'app-other', n: b.length });
  };

  class TapSocket extends Native {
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
      tap.current = this;
      const origins = [];
      const rx = rxParser();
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
            tap.swallowed += 1;
            return;
          }
        } else {
          const b = bytesOf(e.data);
          if (b) rx(b);
        }
        if (handler) handler.call(this, e);
      });
      Native.prototype.addEventListener.call(this, 'close', () => tap.closes.push(now()));
      const send = Native.prototype.send;
      const sendApp = (data) => {
        origins.push('app');
        return send.call(this, data);
      };
      this.send = (data) => {
        let out = data;
        if (typeof data !== 'string') {
          const b = bytesOf(data);
          if (b) {
            const m = tap.mangle;
            if (m && m.left > 0 && b.length >= 6 && b[0] === 0x55 && b[1] === 1 && b[2] === m.cmd) {
              m.left -= 1;
              const copy = new Uint8Array(b);
              if (m.mode === 'crc') copy[copy.length - 1] ^= 0xff;
              else copy.fill(0);
              tap.mangled.push({ t: now(), cmd: m.cmd, mode: m.mode, n: b.length });
              out = copy;
            }
            noteTx(b, 'app');
          }
        }
        if (tap.hold) {
          tap.held.push(out);
          return undefined;
        }
        return sendApp(out);
      };
      this.rawSend = (bytes) => {
        origins.push('raw');
        noteTx(bytes, 'raw');
        return send.call(this, bytes);
      };
      this.flushHeld = () => {
        for (const d of tap.held.splice(0)) sendApp(d);
      };
    }
  }
  window.WebSocket = TapSocket;

  const matches = (e, spec) =>
    (Array.isArray(spec.k) ? spec.k.includes(e.k) : e.k === spec.k) &&
    (spec.cmd === undefined || e.cmd === spec.cmd) &&
    (spec.msg === undefined || new RegExp(spec.msg).test(e.msg ?? ''));

  /** Raw bytes to the machine as one bridge write; false when the socket is not open. */
  tap.send = (arr) => {
    const ws = tap.current;
    if (!ws || ws.readyState !== 1 || !ws.rawSend) return false;
    ws.rawSend(new Uint8Array(arr));
    return true;
  };
  tap.setHold = (on) => {
    tap.hold = on;
    if (!on && tap.current?.flushHeld) tap.current.flushHeld();
  };
  /**
   * Send `arr` and collect the replies listed in `expect` (in order, each
   * { k, cmd?, msg? }), waiting up to timeoutMs, then settleMs more. Returns
   * the matches (null when not all came), and every non-state rx row since
   * the send, all with `ms` after the send and their `i` in tap.rx.
   */
  tap.exchange = async (arr, { expect = [], timeoutMs = 400, settleMs = 0 } = {}) => {
    const i0 = tap.rx.length;
    const t0 = now();
    if (!tap.send(arr)) throw new Error('HARNESS: the bridge socket is not open');
    const find = () => {
      const got = [];
      let j = i0;
      for (const spec of expect) {
        while (j < tap.rx.length && !matches(tap.rx[j], spec)) j += 1;
        if (j >= tap.rx.length) return null;
        got.push({ ...tap.rx[j], i: j, ms: tap.rx[j].t - t0 });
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
    const rows = tap.rx.slice(i0).map((e, n) => ({ ...e, i: i0 + n, ms: e.t - t0 }));
    return { t0, i0, got, replies: rows.filter((e) => e.k !== 'state'), states: rows.filter((e) => e.k === 'state') };
  };
  /** The first rx row at index >= from matching spec, waiting up to timeoutMs; null if none. */
  tap.waitRx = async (from, spec, timeoutMs) => {
    const t0 = now();
    for (;;) {
      for (let j = from; j < tap.rx.length; j += 1) if (matches(tap.rx[j], spec)) return { ...tap.rx[j], i: j };
      if (now() - t0 >= timeoutMs) return null;
      await sleep(5);
    }
  };
  /** Samples (t, position mm) at or after t0 (and before t1). */
  tap.samples = (t0, t1 = Infinity) => {
    const out = [];
    for (let j = 0; j < tap.st.length; j += 1) if (tap.st[j] >= t0 && tap.st[j] < t1) out.push([tap.st[j], tap.sp[j]]);
    return out;
  };
}

// ── Node side ──

/** NACK reason codes (Protocol/MaDProtocol.yaml nack_reasons; ProtoEmb owns 0x00-0x1F). */
export const NACK = {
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
const NACK_NAME = Object.fromEntries(Object.entries(NACK).map(([k, v]) => [v, k]));
/** A reason code's name, e.g. 'BAD_CRC (0x02)'. */
export const nackName = (code) =>
  `${NACK_NAME[code] ?? 'unknown'} (0x${Number(code ?? 0).toString(16).padStart(2, '0')})`;

/** CRC-8/MAXIM (poly 0x8C reflected, init 0): the frame CRC (protoemb_runtime.c ProtoEmb_Runtime_crc8). */
export function crc8(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    let inbyte = byte;
    for (let j = 0; j < 8; j += 1) {
      const mix = (crc ^ inbyte) & 1;
      crc >>= 1;
      if (mix) crc ^= 0x8c;
      inbyte >>= 1;
    }
  }
  return crc;
}

/** READ frame [55 00 id]. */
export const readFrame = (cmd) => [0x55, 0x00, cmd & 0xff];

/** WRITE frame [55 01 id len16 payload crc8]; crcXor corrupts the CRC. */
export function writeFrame(cmd, payload = [], { crcXor = 0 } = {}) {
  const n = payload.length;
  return [0x55, 0x01, cmd & 0xff, n & 0xff, (n >> 8) & 0xff, ...payload, crc8(payload) ^ crcXor];
}

/** `name` as the app's 6-byte gcode id (DeviceSession.worker.ts asciiBytes). */
export function asciiId(name, length = 6) {
  const out = new Array(length).fill(0);
  for (let i = 0; i < Math.min(name.length, length); i += 1) out[i] = name.charCodeAt(i) & 0x7f;
  return out;
}

/** Encode with the app's own generated codec (src/protocol/generated/protoemb.ts): `encode<kind>`. */
export const encode = (page, kind, value) =>
  page.evaluate(
    async ({ kind: k, value: v }) => {
      const codec = await import('/src/protocol/generated/protoemb.ts');
      return Array.from(codec[`encode${k}`](v));
    },
    { kind, value },
  );

/** Decode bytes with the app's codec: `decode<kind>`. */
export const decode = (page, kind, bytes) =>
  page.evaluate(
    async ({ kind: k, bytes: b }) => {
      const codec = await import('/src/protocol/generated/protoemb.ts');
      return codec[`decode${k}`](new Uint8Array(b));
    },
    { kind, bytes },
  );

/** A constant of the app's codec (e.g. PROTOCOL_VERSION). */
export const codecConst = (page, name) =>
  page.evaluate(async (n) => (await import('/src/protocol/generated/protoemb.ts'))[n], name);

export const exchange = (page, bytes, opts = {}) =>
  page.evaluate(({ bytes: b, opts: o }) => window.__pt.exchange(b, o), { bytes, opts });

export const sendRaw = (page, bytes) => page.evaluate((b) => window.__pt.send(b), bytes);

export const waitRx = (page, from, spec, timeoutMs) =>
  page.evaluate(({ from: f, spec: s, timeoutMs: t }) => window.__pt.waitRx(f, s, t), { from, spec, timeoutMs });

export const setHold = (page, on) => page.evaluate((h) => window.__pt.setHold(h), on);

export const armMangle = (page, cmd, mode) =>
  page.evaluate(({ cmd: c, mode: m }) => {
    window.__pt.mangle = { cmd: c, mode: m, left: 1 };
  }, { cmd, mode });

export const pageNow = (page) => page.evaluate(() => performance.now());

export const rxLength = (page) => page.evaluate(() => window.__pt.rx.length);

/** rx rows from index `from` (states included), with their index. */
export const rxSince = (page, from) =>
  page.evaluate((f) => window.__pt.rx.slice(f).map((e, n) => ({ ...e, i: f + n })), from);

/** tx rows logged at or after page time t0. */
export const txSince = (page, t0) => page.evaluate((t) => window.__pt.tx.filter((e) => e.t >= t), t0);

/** Samples [t, mm] at or after page time t0 (before t1). */
export const samplesSince = (page, t0, t1) =>
  page.evaluate(({ t0: a, t1: b }) => window.__pt.samples(a, b ?? Infinity), { t0, t1: t1 ?? null });

export const tapStats = (page) =>
  page.evaluate(() => {
    const p = window.__pt;
    return {
      sockets: p.sockets,
      rx: p.rx.length,
      tx: p.tx.length,
      samples: p.st.length,
      polls: p.polls,
      swallowed: p.swallowed,
      bad: p.bad,
      held: p.held.length,
      mangled: p.mangled.slice(),
      closes: p.closes.length,
    };
  });

/** The machine position now (mm): the median of the last `windowMs` of samples. */
export async function positionNow(page, windowMs = 250) {
  const t = await pageNow(page);
  const s = await samplesSince(page, t - windowMs);
  if (!s.length) throw new Error(`HARNESS: no samples on the wire in the last ${windowMs} ms`);
  const ps = s.map(([, p]) => p).sort((a, b) => a - b);
  return ps[Math.floor(ps.length / 2)];
}

/** The machine state now: the first state frame after a raw READ 1 (the app's own 1 Hz poll's reply counts too). */
export async function stateNow(page) {
  const r = await exchange(page, readFrame(1), { expect: [{ k: 'state' }], timeoutMs: 600 });
  if (!r.got) throw new Error('HARNESS: no state frame within 600 ms of a READ 1');
  const s = r.got[0];
  return { fault: s.fault, restr: s.restr, running: s.running, motion: s.motion };
}

/** Largest gap (ms) between consecutive samples in [t0, t1), and the count. */
export async function sampleGap(page, t0, t1) {
  const s = await samplesSince(page, t0, t1);
  let gap = 0;
  for (let i = 1; i < s.length; i += 1) gap = Math.max(gap, s[i][0] - s[i - 1][0]);
  return { gap, count: s.length };
}

/**
 * Watch the app's link as the store holds it: every change of `connection`
 * and `responding`. Returns a stop() that resolves the transitions seen.
 */
export async function watchLink(page) {
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const w = { changes: [], unsub: null };
    let last = { connection: useStore.getState().connection, responding: useStore.getState().responding };
    w.start = { ...last };
    w.unsub = useStore.subscribe((s) => {
      if (s.connection !== last.connection || s.responding !== last.responding) {
        last = { connection: s.connection, responding: s.responding };
        w.changes.push({ t: performance.now(), ...last });
      }
    });
    window.__ptWatch = w;
  });
  return () =>
    page.evaluate(() => {
      const w = window.__ptWatch;
      w.unsub?.();
      return { start: w.start, changes: w.changes };
    });
}

/** Firmware notifications (tap rows of kind 'note') from rx index `from`. */
export const notesSince = async (page, from) => (await rxSince(page, from)).filter((e) => e.k === 'note');

/** The app's notifications (the store behind the toasts) and their ids. */
export const appNotifications = (page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    return useStore.getState().notifications.map((n) => ({ id: n.id, type: n.Type, msg: n.Message }));
  });

/** Dismiss every toast, the way a click on each would (the store's dismissNotification). */
export const clearToasts = (page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const s = useStore.getState();
    for (const n of s.notifications.slice()) s.dismissNotification(n.id);
  });
