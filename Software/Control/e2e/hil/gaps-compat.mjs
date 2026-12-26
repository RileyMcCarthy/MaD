/* global window, document, sessionStorage, MessageEvent, URL, setTimeout, setInterval, clearInterval, process, fetch, console */
/**
 * HIL-GAPS-COMPAT: the firmware compatibility handshake (device_info) on the
 * real machine, each behaviour's whole claim re-run here with real button
 * presses. See e2e/hil/behaviours.json.
 *
 *   HIL-GAPS-COMPAT         matching firmware: verdict, timing,     HIL-COMPAT-01, -11, -05
 *                           Firmware screen, disconnect/reconnect
 *   HIL-GAPS-COMPAT-MOTION  matching firmware: jog, test, Home       HIL-COMPAT-08
 *   HIL-GAPS-COMPAT-BLOCK   the fail-closed verdicts: checking,      HIL-COMPAT-02, -04, -10,
 *                           unanswered, app too old, too old with    -13, -14
 *                           motion on (zero, calibration), the
 *                           banner's buttons and the update loop
 *
 * (HIL-COMPAT-03, firmware-v0.14 itself, is graded by HIL-FLASH, which puts
 * v0.14 in the bench's flash.)
 *
 * The bench (main's two ports): the app's session is on the control port (the
 * bench FTDI, 0403:6001, BRIDGE_URL), which has no reset line, so a connect,
 * a disconnect and a reconnect are not boots: the machine keeps its state,
 * motion included. J1 (0403:6015, PROG_BRIDGE_URL) is the programming port;
 * its every open resets the P2. A bare stepper (1 mm = 1 rev, no endstops)
 * and a load cell at about -1.18 N.
 *
 * What other firmware would SAY is made in the page (`installCompatTap`): the
 * page's socket to the CONTROL bridge is tapped, and a READ request the
 * scenario names is kept from the board and, if asked, answered in the page
 * at the next frame boundary of the board's own stream:
 *   - 'drop'      never answered: the firmware runs but withholds device_info
 *                 (what a bridge delayReply on READ 5 would do);
 *   - 'nack'      refused with a reason (UNKNOWN_COMMAND, protocol 3 on's
 *                 4-byte NACK): firmware that does not report a protocol;
 *   - [bytes]     a DATA reply with that payload: device_info = protocol + 1
 *                 (what this tree's build one protocol ahead answers, byte for
 *                 byte), or firmware_version = '0.15'.
 * Everything else on the wire is the real board's. Sockets to the
 * programming bridge are counted, can be refused (`progInterlock`, so nothing
 * can reach the P2's loader while a flash must not happen), and can clear the
 * READ overrides as they open (`clearReadsOnProg`: the firmware a flash puts
 * on the board answers for itself).
 *
 * HIL-GAPS-COMPAT-BLOCK's update loop writes the bench image to flash for real
 * (the same image the bench runs, served as this app's recommended release),
 * and leaves the bench on it, read back on a fresh connect.
 */
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  newSilPage,
  connectToSil,
  press,
  enableMotion,
  chooseDataFolder,
  awaitResponding,
  markAppLog,
  readAppLog,
  pageClock,
  waitPageTime,
  boardGrantedPort,
  APP_URL,
  BRIDGE_URL,
  PROG_BRIDGE_URL,
  DEVICE_WAIT_MS,
} from '../fixtures.mjs';
import { BENCH_FW, BENCH_IMAGE, NOT_ASKED, awaitReconnect, dialogDesk, ensureBench, flash, imageFacts, portFacts, releaseEntry, resolveTarget, serveReleases } from './fw-flash-lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CODEC = join(HERE, '..', '..', 'src', 'protocol', 'generated', 'protoemb.ts');
const SCHEMA = join(HERE, '..', '..', '..', '..', 'Protocol', 'MaDProtocol.yaml');

// READ command ids (Protocol/MaDProtocol.yaml).
const READ_FIRMWARE_VERSION = 3;
const READ_DEVICE_INFO = 5;
const FIRMWAREVERSION_WIRE_SIZE = 16;
/** NACK reason UNKNOWN_COMMAND (MaDProtocol.yaml nack_reasons). */
const NACK_UNKNOWN_COMMAND = 0x01;

const MOTION_TX = ['WRITE_MOTION_ENABLE', 'WRITE_MANUAL_MOVE', 'WRITE_TEST_RUN', 'WRITE_TEST_MOVE', 'WRITE_TEST_WAVEFORM'];
const JOG_REJECTED = 'Jog was rejected by the machine.';
const ESTOP_TOAST = 'Emergency stop — motion disabled.';
const MANIFEST_URL = /\/firmware\/manifest\.json(\?|$)/;
const COMPAT_JSON_URL = /\/src\/domain\/compat\.json(\?|$)/;

const msg = (err) => (err instanceof Error ? err.message : String(err));
const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : String(x));

function assert(cond, text) {
  if (!cond) throw new Error(text);
}

/** The protocol this app speaks (generated codec) and the schema's number. */
function protocolNumbers() {
  const codec = readFileSync(CODEC, 'utf8').match(/^export const PROTOCOL_VERSION = (\d+);$/m);
  const yaml = readFileSync(SCHEMA, 'utf8').match(/^protocol_version:\s*(\d+)\s*$/m);
  return { app: codec ? Number(codec[1]) : NaN, schema: yaml ? Number(yaml[1]) : NaN };
}

/** The operator's sentences, as src/domain/firmwareCompat.ts words them. */
const SAY = {
  checking: "Checking which protocol the machine's firmware speaks. Motion stays disabled until it answers.",
  unanswered:
    "The machine's firmware did not say which protocol it speaks, so this app cannot tell whether it can drive it. " +
    'Motion is disabled: check the connection and reconnect, or update the firmware.',
  tooOld: (p) =>
    `The machine's firmware is too old for this version of MaD Control (it does not report a protocol; this app ` +
    `needs protocol ${p}). Motion is disabled until the firmware is updated.`,
  appTooOld: (p) =>
    `The machine's firmware is newer than this version of MaD Control (protocol ${p + 1}; this app speaks ${p}). ` +
    `Motion is disabled: open a MaD Control that speaks protocol ${p + 1}, or install firmware for this app.`,
  noAppRelease: (p) =>
    `No released MaD Control speaks protocol ${p + 1}, so the machine is probably running a development firmware build.`,
  belowMin: (have, min) =>
    `A firmware update is recommended: ${have} is older than ${min}, the oldest this version of MaD Control recommends.`,
  noRelease: (p) => `No firmware release speaks this app's protocol (${p}) yet.`,
  busy: 'Not run: the machine is busy with a move or a test.',
};

/** A DeviceInfo payload (uint32 LE protocolVersion). */
const deviceInfoPayload = (p) => [p & 0xff, (p >> 8) & 0xff, (p >> 16) & 0xff, (p >>> 24) & 0xff];

/** A FirmwareVersion payload (char[16], NUL padded). */
function versionPayload(text) {
  const out = new Array(FIRMWAREVERSION_WIRE_SIZE).fill(0);
  for (let i = 0; i < text.length && i < FIRMWAREVERSION_WIRE_SIZE - 1; i++) out[i] = text.charCodeAt(i);
  return out;
}

// ── The page's socket to the control bridge (init script) ──────────────────

/**
 * Init script, after newSilPage's fake serial: tap the page's sockets to the
 * bridges. See the header for what it does; `window.__compatTap` holds its
 * settings and counters, and sessionStorage '__compatTapLog' the opens,
 * closes and page hides, which outlive a reload.
 */
function installCompatTap({ bridgeUrl, progUrl, nackReason }) {
  const Native = window.WebSocket;
  const bridgeHost = new URL(bridgeUrl).host;
  const progHost = new URL(progUrl).host;
  const tap = {
    reads: {},
    progInterlock: false,
    clearReadsOnProg: false,
    opens: 0,
    progOpens: 0,
    refusedProg: 0,
    signals: 0,
    closeCalls: 0,
    wireReads: {},
    dropped: {},
    injected: 0,
  };
  window.__compatTap = tap;
  const LOG = '__compatTapLog';
  const persist = (what) => {
    try {
      const rows = JSON.parse(sessionStorage.getItem(LOG) ?? '[]');
      rows.push({ what, t: Date.now() });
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
  const hostOf = (url) => {
    try {
      return new URL(String(url)).host;
    } catch {
      return '';
    }
  };
  const bump = (map, key) => {
    map[key] = (map[key] ?? 0) + 1;
  };
  const asBytes = (data) => {
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    return null;
  };

  class CompatWebSocket extends Native {
    constructor(url, protocols) {
      const host = hostOf(url);
      const prog = host === progHost;
      const refuse = prog && tap.progInterlock;
      // A refused J1 dials a port nothing listens on, so the port's open() rejects.
      super(refuse ? 'ws://127.0.0.1:9/' : url, protocols);
      if (prog) {
        if (refuse) {
          tap.refusedProg += 1;
          persist('refused-programming-open');
        } else {
          tap.progOpens += 1;
          persist('programming-open');
          if (tap.clearReadsOnProg) {
            tap.reads = {};
            tap.clearReadsOnProg = false;
          }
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
      const deliverBytes = (u8) => deliver(new MessageEvent('message', { data: u8.slice().buffer }));

      // Board → page: where the board's current frame ends, so a reply made
      // here lands between two of its frames, never inside one. Inbound
      // frames: NACK [55 00 cmd reason], ACK [55 01 cmd], DATA and
      // NOTIFICATION [55 0x len_lo len_hi data crc].
      let rx = [];
      const rxStep = (b) => {
        if (rx.length === 0) {
          if (b === 0x55) rx.push(b);
          return;
        }
        rx.push(b);
        const type = rx[1];
        if (type > 3) {
          rx = b === 0x55 ? [0x55] : [];
          return;
        }
        if (type === 0) {
          if (rx.length === 4) rx = [];
          return;
        }
        if (type === 1) {
          if (rx.length === 3) rx = [];
          return;
        }
        if (rx.length >= 5) {
          const len = rx[3] | (rx[4] << 8);
          if (len > 4096) rx = [];
          else if (rx.length === 6 + len) rx = [];
        }
      };
      const pending = [];
      const flush = () => {
        while (pending.length && rx.length === 0) {
          tap.injected += 1;
          deliverBytes(Uint8Array.from(pending.shift()));
        }
      };
      Native.prototype.addEventListener.call(this, 'message', (e) => {
        if (typeof e.data === 'string') {
          deliver(e);
          return;
        }
        const bytes = new Uint8Array(e.data);
        if (!pending.length) {
          for (const b of bytes) rxStep(b);
          deliver(e);
          return;
        }
        flush();
        let from = 0;
        for (let i = 0; i < bytes.length; i++) {
          rxStep(bytes[i]);
          if (pending.length && rx.length === 0) {
            deliverBytes(bytes.subarray(from, i + 1));
            from = i + 1;
            flush();
          }
        }
        if (from < bytes.length) deliverBytes(bytes.subarray(from));
      });

      // Page → board: READ [55 00 cmd]; WRITE [55 01 cmd len_lo len_hi data crc].
      let tx = [];
      const send = Native.prototype.send;
      this.send = (data) => {
        if (typeof data === 'string') {
          if (data.includes('"signals"')) tap.signals += 1;
          return send.call(this, data);
        }
        const bytes = asBytes(data);
        if (!bytes) return send.call(this, data);
        const out = [];
        let changed = false;
        for (const b of bytes) {
          if (tx.length === 0) {
            if (b === 0x55) tx.push(b);
            else out.push(b);
            continue;
          }
          tx.push(b);
          const type = tx[1];
          if (type > 1) {
            out.push(...tx);
            tx = [];
            continue;
          }
          if (type === 0) {
            if (tx.length < 3) continue;
            const cmd = tx[2];
            bump(tap.wireReads, cmd);
            const mode = tap.reads[cmd];
            if (mode === undefined || mode === null) {
              out.push(...tx);
            } else {
              changed = true;
              bump(tap.dropped, cmd);
              if (mode === 'nack') pending.push([0x55, 0x00, cmd, nackReason]);
              else if (Array.isArray(mode)) {
                pending.push([0x55, 0x02, cmd, mode.length & 0xff, mode.length >> 8, ...mode, crc8(mode)]);
              }
              setTimeout(flush, 2);
            }
            tx = [];
            continue;
          }
          if (tx.length >= 5) {
            const len = tx[3] | (tx[4] << 8);
            if (tx.length === 6 + len) {
              out.push(...tx);
              tx = [];
            }
          }
        }
        if (tx.length) changed = true;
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
  window.WebSocket = CompatWebSocket;
}

const TAP_ARG = { bridgeUrl: BRIDGE_URL, progUrl: PROG_BRIDGE_URL, nackReason: NACK_UNKNOWN_COMMAND };

const tapSet = (page, patch) =>
  page.evaluate((p) => {
    Object.assign(window.__compatTap, p);
  }, patch);
const tapGet = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__compatTap ?? null)));

// ── Reading the app ─────────────────────────────────────────────────────────

/** The page's wall clock (the app log's `t` is on it). */
const pageNow = (page) => page.evaluate(() => Date.now());

/** Record every change of the compat banner's data-kind (null = no banner), polled every 20 ms. */
async function watchBanner(page) {
  await page.evaluate(() => {
    clearInterval(window.__bannerTimer);
    const seen = [];
    window.__bannerSeen = seen;
    let was;
    const look = () => {
      const el = document.querySelector('[data-testid="firmware-compat"]');
      const kind = el ? el.getAttribute('data-kind') : null;
      if (kind !== was) {
        seen.push({ kind, t: Date.now() });
        was = kind;
      }
    };
    look();
    window.__bannerTimer = setInterval(look, 20);
  });
}
const bannerSeen = (page) => page.evaluate(() => window.__bannerSeen ?? []);

const banner = (page) => page.getByTestId('firmware-compat');
const bannerOf = (page, kind) => page.locator(`[data-testid="firmware-compat"][data-kind="${kind}"]`);
/** Firmware.tsx: the held port has not reported this app's protocol, so it may be J1. */
const HELD_MAY_BE_J1 =
  'MaD Control is connected through a port that has not shown itself to be the control port, so it may be the programming port: ' +
  'disconnect on the Connect page, then flash it.';
const bannerText = async (page) => ((await banner(page).locator('span').first().textContent()) ?? '').trim();

/** The app's session log; worker entries arrive in 250 ms batches, so let one land first. */
async function logNow(page, { settleMs = 400 } = {}) {
  if (settleMs) await waitPageTime(page, settleMs);
  return (await readAppLog(page)) ?? { entries: [], dropped: 0 };
}
const pick = (entries, cat, tag, t = -Infinity) => entries.filter((e) => e.cat === cat && e.tag === tag && e.t >= t);
const txOf = (entries, name, t = -Infinity) =>
  pick(entries, 'proto', 'tx', t).filter((e) => String(e.msg ?? '').startsWith(name)).length;
const toastsOf = (entries, text, t = -Infinity) => pick(entries, 'store', 'toast', t).filter((e) => e.msg === text).length;
const refusedTags = (entries, t = -Infinity) =>
  entries.filter((e) => e.cat === 'store' && /-refused$/.test(e.tag) && e.t >= t).map((e) => e.tag);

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

// ── Connecting ──────────────────────────────────────────────────────────────

/** The first connect of a page: the Connect screen's primary button (the chooser gives the control port). */
async function connectFirst(page) {
  await page.goto(`${APP_URL}#/connect`);
  await press(page.getByTestId('connect-device'));
  await page.locator('.dot.connected').waitFor({ timeout: 10_000 });
}

/** A later connect: the granted control port's Connect (no reset: the control port has no reset line). */
async function reconnect(page) {
  await page.goto(`${APP_URL}#/connect`);
  await press(boardGrantedPort(page));
  await page.locator('.dot.connected').waitFor({ timeout: 10_000 });
}

async function disconnect(page) {
  await page.goto(`${APP_URL}#/connect`);
  await press(page.getByRole('button', { name: 'Disconnect', exact: true }));
  await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
}

/** Best effort: motion off through the store (a disable always goes through), if the page is connected. */
async function motionOff(page) {
  try {
    if (page.isClosed()) return;
    await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      if (useStore.getState().connection === 'connected') await useStore.getState().setMotionEnabled(false);
    });
  } catch {
    /* best effort: a recovery must never mask the failure it follows */
  }
}

/** Control, with 'Enable motion' offered (motion off, state known). */
async function controlReady(page) {
  await page.goto(`${APP_URL}#/control`);
  await page.getByRole('button', { name: 'Enable motion', exact: true }).waitFor({ timeout: DEVICE_WAIT_MS });
}

/**
 * Dismiss every toast on screen (a click dismisses one). Earlier refusals'
 * toasts stack over the controls, and each new toast re-arms the 8 s timers
 * of the ones still shown (BUG-52), so they do not leave by themselves.
 */
async function clearToasts(page) {
  for (let i = 0; i < 10; i++) {
    const toast = page.getByTestId('toast-dismiss').first();
    if (!(await toast.count())) return;
    await toast.click({ force: true, timeout: 2000 }).catch(() => {});
    await waitPageTime(page, 50);
  }
}

/** Wait for exactly one more `reason` toast after `act()`. */
async function oneToast(page, act, reason, what) {
  await clearToasts(page);
  const before = toastsOf((await logNow(page, { settleMs: 0 })).entries, reason);
  await act();
  await until(page, `${what}'s refusal toast`, async () => toastsOf((await logNow(page, { settleMs: 0 })).entries, reason) > before, {
    timeoutMs: 5000,
  });
  const after = toastsOf((await logNow(page, { settleMs: 500 })).entries, reason);
  assert(after === before + 1, `${what} showed ${after - before} toasts saying why, expected exactly 1`);
}

/**
 * Enable motion, a jog and Home on firmware the app must not drive. Enable is
 * pressed: one toast with `reason`. Jog and Home are locked on Control while
 * motion is off (#344: Control.tsx moveBlocked, 'Enable motion first.'), and
 * motion stays off here, so their buttons cannot be pressed; the store
 * actions those buttons call are asked instead (what any other path to them
 * would reach) and must refuse with one toast each. Nothing that moves
 * reaches the board.
 */
async function refusedLiveControls(page, reason) {
  const t = await pageNow(page);
  await controlReady(page);
  await oneToast(page, () => press(page.getByRole('button', { name: 'Enable motion', exact: true })), reason, 'Enable motion');
  const locked = {};
  for (const name of ['+ Jog up', '− Jog down', 'Home']) {
    const b = page.getByRole('button', { name, exact: true });
    locked[name] = { disabled: await b.isDisabled(), title: await b.getAttribute('title') };
  }
  const open = Object.entries(locked).filter(([, l]) => !l.disabled).map(([k]) => k);
  assert(open.length === 0, `${open.join(', ')} can be pressed with motion off on firmware the app cannot drive`);
  const store = (fn) => () =>
    page.evaluate(async (which) => {
      const { useStore } = await import('/src/store/useStore.ts');
      const s = useStore.getState();
      if (which === 'jog') await s.manualMove(1, 1);
      else await s.homeAxis().catch(() => undefined);
    }, fn);
  await oneToast(page, store('jog'), reason, 'a jog (the store action + Jog up calls)');
  await oneToast(page, store('home'), reason, 'Home (the store action the Home button calls)');
  const { entries } = await logNow(page);
  const tags = refusedTags(entries, t);
  for (const tag of ['motion-enable-refused', 'jog-refused', 'home-refused']) {
    assert(tags.includes(tag), `the app did not log ${tag} (logged: ${JSON.stringify(tags)})`);
  }
  assert(toastsOf(entries, JOG_REJECTED, t) === 0, `'${JOG_REJECTED}' was shown on top of the refusal`);
  for (const name of MOTION_TX) assert(txOf(entries, name, t) === 0, `${name} reached the board after a refused press`);
  assert((await page.getByText('Motion: enabled').count()) === 0, 'motion is enabled');
  return `Enable: one '${reason.slice(0, 40)}…' toast; + Jog up, − Jog down and Home locked (title "${locked.Home.title}"), and their ` +
    `store actions refused with one toast each; no '${JOG_REJECTED}', no motion frame`;
}

/** STOP: one WRITE_MOTION_ENABLE since `t`, nothing that moves, 'Motion: disabled'. */
async function stopSendsOnlyDisable(page, t) {
  await page.goto(`${APP_URL}#/control`);
  const before = (await logNow(page)).entries;
  for (const name of MOTION_TX) assert(txOf(before, name, t) === 0, `${name} was sent before STOP`);
  await press(page.getByTestId('estop'));
  await page.locator('.toast').getByText(ESTOP_TOAST).first().waitFor({ timeout: DEVICE_WAIT_MS });
  await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
  const { entries } = await logNow(page);
  const enables = txOf(entries, 'WRITE_MOTION_ENABLE', t);
  assert(enables === 1, `STOP sent ${enables} WRITE_MOTION_ENABLE`);
  for (const name of MOTION_TX.slice(1)) assert(txOf(entries, name, t) === 0, `${name} was sent`);
  const writes = pick(entries, 'proto', 'tx', t).filter((e) => String(e.msg ?? '').startsWith('WRITE_')).map((e) => e.msg);
  return `one WRITE_MOTION_ENABLE, 'Motion: disabled' (writes since the connect: ${JSON.stringify(writes)})`;
}

// ── Verdicts: one per behaviour, built from steps ───────────────────────────

/** A behaviour's claim, checked step by step: any failed step fails it. */
function claim(id) {
  const c = {
    id,
    ok: [],
    bad: [],
    done: false,
    async step(what, fn) {
      try {
        const note = await fn();
        c.ok.push(typeof note === 'string' && note ? `${what}: ${note}` : what);
        return true;
      } catch (err) {
        c.bad.push(`${what}: ${msg(err)}`);
        return false;
      }
    },
    fail(what, why) {
      c.bad.push(`${what}: ${why}`);
    },
  };
  return c;
}

/** FAIL if a step failed; else BLOCKED for what the bench cannot reach (`blocked`); else PASS. */
function verdictOf(v, c, { blocked = '', prefix = '' } = {}) {
  const held = c.ok.join('; ');
  if (c.bad.length) v.fail(c.id, `${prefix}${c.bad.join(' | ')}${held ? ` — held: ${held}` : ''}`);
  else if (!c.ok.length) v.fail(c.id, 'no step of this behaviour ran');
  else if (blocked) v.blocked(c.id, `${blocked} — checked on the bench meanwhile: ${held}`);
  else v.pass(c.id, held);
}

/** A failure that stopped the scenario: every claim it had not finished fails with it. */
function abandon(claims, err) {
  for (const c of claims) if (!c.done) c.fail('scenario stopped', msg(err));
}

/** A page for one session: newSilPage (both ports granted) plus the tap, opened on Connect. */
async function tappedPage(label) {
  const session = await newSilPage();
  await session.page.addInitScript(installCompatTap, TAP_ARG);
  await session.page.goto(`${APP_URL}#/connect`);
  await markAppLog(session.page, label);
  return session;
}

// ── HIL-GAPS-COMPAT: matching firmware ──────────────────────────────────────

async function matchingFirmware(H) {
  const ID = 'HIL-GAPS-COMPAT';
  const v = H.verdicts(ID);
  const P = protocolNumbers();
  const c01 = claim('HIL-COMPAT-01');
  const c11 = claim('HIL-COMPAT-11');
  const c05 = claim('HIL-COMPAT-05');
  const { browser, page, errors } = await tappedPage(`scenario ${ID}`);
  try {
    // ── HIL-COMPAT-01: the ok verdict, and how soon after the Connect press ──
    await watchBanner(page);
    const progBefore = H.progBridgeOpens();
    const clickAt = await pageNow(page);
    await connectFirst(page);
    await awaitResponding(page);
    const first = (await logNow(page)).entries;

    await c01.step('protocol numbers', async () => {
      assert(P.app === P.schema, `the app's codec speaks ${P.app}, MaDProtocol.yaml says ${P.schema}`);
      const [verdict] = pick(first, 'store', 'firmware-compat');
      assert(verdict, 'no firmware-compat verdict logged');
      const d = verdict.data ?? {};
      assert(d.verdict === 'ok', `verdict ${JSON.stringify(d)}, expected ok`);
      assert(d.deviceProtocol === P.schema, `device_info said protocol ${d.deviceProtocol}, MaDProtocol.yaml has ${P.schema}`);
      assert(d.appProtocol === P.app, `the verdict's appProtocol is ${d.appProtocol}`);
      return `device_info protocolVersion ${d.deviceProtocol} = protocol_version ${P.schema} (yaml) = app ${P.app}`;
    });
    await c01.step('a Connect is not a boot: Checking clears within about 2 s of the press', async () => {
      const [link] = pick(first, 'store', 'connect').filter((e) => e.msg === 'link established');
      assert(link, "no 'link established' entry");
      const rx = pick(first, 'proto', 'rx', link.t)[0];
      const [verdict] = pick(first, 'store', 'firmware-compat', link.t);
      const seen = (await bannerSeen(page)).filter((s) => s.t >= clickAt);
      const on = seen.findIndex((s) => s.kind === 'checking');
      assert(on >= 0, `the 'checking' banner was never shown (seen ${JSON.stringify(seen)})`);
      const off = seen.slice(on + 1).find((s) => s.kind !== 'checking');
      assert(off && off.kind === null, `'checking' did not clear to no banner (seen ${JSON.stringify(seen)})`);
      const progAfter = H.progBridgeOpens();
      assert(progBefore === null || progAfter === progBefore, `J1 was opened ${progAfter - progBefore} time(s) by the connect (a reset)`);
      const pressToVerdict = verdict.t - clickAt;
      const pressToClear = off.t - clickAt;
      assert(pressToClear <= 2500, `'Checking…' cleared ${Math.round(pressToClear)} ms after the Connect press, over about 2 s`);
      return (
        `Connect press → link ${Math.round(link.t - clickAt)} ms → first reply ${rx ? `${rx.msg} ${Math.round(rx.t - clickAt)} ms` : '—'} → ` +
        `verdict ${Math.round(pressToVerdict)} ms; 'Checking…' shown ${Math.round(off.t - seen[on].t)} ms, cleared ${Math.round(pressToClear)} ms ` +
        `after the press; J1 not opened (no reset)`
      );
    });
    await c01.step('Firmware screen, no banner', async () => {
      await page.goto(`${APP_URL}#/firmware`);
      const row = page.getByTestId('fw-protocol');
      const want = `${P.app} · this app speaks ${P.app}`;
      await row.filter({ hasText: want }).waitFor({ timeout: DEVICE_WAIT_MS });
      const text = ((await row.textContent()) ?? '').trim();
      assert(text === want, `fw-protocol reads '${text}', expected '${want}'`);
      assert(!((await row.getAttribute('class')) ?? '').includes('error'), 'fw-protocol has the error style');
      assert((await banner(page).count()) === 0, 'a firmware banner is shown for matching firmware');
      return `'${text}', no error style, no banner`;
    });
    await c01.step('Enable then Disable', async () => {
      await page.goto(`${APP_URL}#/control`);
      await enableMotion(page);
      await press(page.getByRole('button', { name: 'Disable motion', exact: true }));
      await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
      const { entries } = await logNow(page);
      const refused = pick(entries, 'device', 'motion-refused').length + refusedTags(entries).length;
      assert(refused === 0, `${refused} motion refusals logged`);
      return "'Motion: enabled' then 'Motion: disabled', no motion-refused entry";
    });

    // ── HIL-COMPAT-11: the Firmware screen and status bar, connected ──
    const wantFw = process.env.E2E_HIL_FIRMWARE || H.machine()?.firmware || null;
    let fwVersion = '';
    await c11.step('installed version', async () => {
      await page.goto(`${APP_URL}#/firmware`);
      fwVersion = ((await page.getByTestId('fw-version').textContent()) ?? '').trim();
      assert(fwVersion.length > 0 && fwVersion.length <= 15, `fw-version '${fwVersion}' is not 1-15 characters`);
      assert(/^[\x20-\x7e]+$/.test(fwVersion), `fw-version '${fwVersion}' is not printable ASCII`);
      if (wantFw) assert(fwVersion === wantFw, `fw-version '${fwVersion}', the bench runs ${wantFw}`);
      const bar = ((await page.locator('.statusbar').textContent()) ?? '').trim();
      assert(bar.includes(`fw ${fwVersion}`), `the status bar reads '${bar}', without 'fw ${fwVersion}'`);
      assert((await page.getByTestId('update-firmware').count()) === 0, 'an Update firmware nag is shown');
      assert((await banner(page).count()) === 0, 'a firmware banner is shown');
      const proto = ((await page.getByTestId('fw-protocol').textContent()) ?? '').trim();
      assert(proto === `${P.app} · this app speaks ${P.app}`, `fw-protocol '${proto}'`);
      return `fw-version '${fwVersion}' (${fwVersion.length} chars, the flashed ${wantFw ?? 'build'}), status bar 'fw ${fwVersion}', no nag, '${proto}'`;
    });
    // Firmware fetches the manifest when it mounts: leave it (and see Control
    // render) before coming back, so each variant is a fresh fetch.
    const firmwareRows = async () => {
      await page.goto(`${APP_URL}#/control`);
      await page.getByRole('heading', { name: 'Control', exact: true }).waitFor({ timeout: 5000 });
      await page.goto(`${APP_URL}#/firmware`);
      const cell = page.getByTestId('fw-latest');
      await until(page, 'the Recommended row to load', async () => !/Checking…/.test((await cell.textContent()) ?? ''), {
        timeoutMs: 10_000,
      });
      return {
        latest: ((await cell.textContent()) ?? '').trim(),
        source: ((await page.getByTestId('firmware-source').textContent()) ?? '').trim(),
        install: await page.getByTestId('install-recommended').count(),
        cell,
      };
    };
    await c11.step("Recommended (the dev server's own manifest)", async () => {
      const res = await fetch(new URL('firmware/manifest.json', APP_URL));
      assert(res.ok, `the dev server answers ${res.status} for firmware/manifest.json`);
      const manifest = await res.json();
      const mine = (manifest.releases ?? []).filter((r) => r.protocolVersion === P.app);
      const rows = await firmwareRows();
      assert(mine.length === 0, `the served manifest lists a protocol-${P.app} release (${JSON.stringify(mine.map((r) => r.assetName))}); the behaviour says none is published`);
      assert(rows.latest === SAY.noRelease(P.app), `fw-latest reads '${rows.latest}', expected '${SAY.noRelease(P.app)}'`);
      assert(rows.source === 'No recommended release — choose a local file.', `firmware-source reads '${rows.source}'`);
      assert(rows.install === 0, 'Install recommended is offered with no release for this protocol');
      return `served manifest ${JSON.stringify(manifest).slice(0, 80)}: '${rows.latest}', '${rows.source}', no Install button`;
    });
    const variant = async (what, handler, expected) =>
      c11.step(what, async () => {
        await page.route(MANIFEST_URL, handler);
        try {
          const rows = await firmwareRows();
          if (typeof expected === 'string') {
            assert(rows.latest === expected, `Recommended reads '${rows.latest}', expected '${expected}'`);
            return `'${rows.latest}'`;
          }
          const link = rows.cell.locator('a');
          assert((await link.count()) === 1, `no release link in Recommended ('${rows.latest}')`);
          const href = await link.getAttribute('href');
          const date = await page.evaluate((iso) => new Date(iso).toLocaleDateString(), expected.publishedAt);
          const want = `${expected.version} · ${date} · the newest release for protocol ${P.app}`;
          assert(rows.latest === want, `Recommended reads '${rows.latest}', expected '${want}'`);
          assert(href === expected.htmlUrl, `the link goes to ${href}, expected ${expected.htmlUrl}`);
          assert(rows.source.startsWith(`${expected.version} (recommended release)`), `firmware-source reads '${rows.source}'`);
          assert(rows.install === 1, 'no Install recommended button');
          return `'${rows.latest}' → ${href}; firmware-source '${rows.source}'`;
        } finally {
          await page.unroute(MANIFEST_URL, handler);
        }
      });
    const fake = { sha256: '0'.repeat(64), size: 1000 };
    const synthetic = releaseEntry('0.16', P.app, fake, { publishedAt: '2026-11-01T00:00:00Z', htmlUrl: 'https://example.invalid/mad/firmware-v0.16' });
    const ahead = releaseEntry('0.99', P.app + 1, fake, { publishedAt: '2026-12-01T00:00:00Z', htmlUrl: 'https://example.invalid/mad/firmware-v0.99' });
    await variant(
      `Recommended (a served protocol-${P.app} entry, a newer release for the next protocol beside it)`,
      (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ releases: [ahead, synthetic] }) }),
      synthetic,
    );
    await variant(
      'Recommended, server unreachable',
      (route) => route.abort('connectionrefused'),
      'Could not reach the app server for the firmware releases.',
    );
    await variant(
      'Recommended, no manifest (404)',
      (route) => route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' }),
      'No firmware release is bundled with this copy of the app.',
    );
    await variant(
      'Recommended, only the next protocol released',
      (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ releases: [ahead] }) }),
      SAY.noRelease(P.app),
    );

    // ── HIL-COMPAT-05: the verdict clears on disconnect and is asked again ──
    let askedBefore = 0;
    await c05.step('asked once on connect', async () => {
      const { entries } = await logNow(page);
      askedBefore = txOf(entries, 'READ_DEVICE_INFO');
      const wire = (await tapGet(page)).wireReads[READ_DEVICE_INFO] ?? 0;
      assert(askedBefore === 1 && wire === 1, `device_info asked ${askedBefore} times (${wire} on the wire), expected once`);
      assert((await banner(page).count()) === 0, 'a banner is shown on matching firmware');
      return 'READ_DEVICE_INFO once, no banner';
    });
    const marker = await H.armBootMarker(page);
    await disconnect(page);
    await c05.step('disconnect clears the verdict', async () => {
      assert((await banner(page).count()) === 0, 'a banner outlived the disconnect');
      const compat = await page.evaluate(async () => {
        const { useStore } = await import('/src/store/useStore.ts');
        return useStore.getState().firmwareCompat;
      });
      assert(compat === null, `the store still holds the verdict ${JSON.stringify(compat)}`);
      return 'no banner, store verdict null';
    });
    await c11.step('disconnected', async () => {
      await page.goto(`${APP_URL}#/firmware`);
      const version = ((await page.getByTestId('fw-version').textContent()) ?? '').trim();
      const proto = ((await page.getByTestId('fw-protocol').textContent()) ?? '').trim();
      assert(version === '— connect to read', `fw-version reads '${version}' disconnected`);
      assert(proto.startsWith('— connect to read'), `fw-protocol reads '${proto}' disconnected`);
      const bar = ((await page.locator('.statusbar').textContent()) ?? '').trim();
      assert(bar.startsWith('Disconnected') && !bar.includes('fw '), `the status bar reads '${bar}' disconnected`);
      return `fw-version '${version}', fw-protocol '${proto}', status bar '${bar}'`;
    });
    c11.done = true;

    // Reconnect to the same firmware: checking, then ok, asked exactly once more, no reset.
    await watchBanner(page);
    const tR = await pageNow(page);
    await reconnect(page);
    await awaitResponding(page);
    await c05.step('reconnect: no reset, checking, then the same verdict', async () => {
      const { entries } = await logNow(page);
      const asked = txOf(entries, 'READ_DEVICE_INFO');
      assert(asked === askedBefore + 1, `device_info asked ${asked - askedBefore} more times on reconnect, expected once`);
      const seen = (await bannerSeen(page)).filter((s) => s.t >= tR);
      const on = seen.findIndex((s) => s.kind === 'checking');
      assert(on >= 0, `'checking' never shown on reconnect (${JSON.stringify(seen)})`);
      assert(seen.slice(on + 1).some((s) => s.kind === null), `'checking' never cleared (${JSON.stringify(seen)})`);
      const verdicts = pick(entries, 'store', 'firmware-compat', tR);
      assert(verdicts.length === 1 && verdicts[0].data?.verdict === 'ok', `verdicts after the reconnect: ${JSON.stringify(verdicts.map((e) => e.data))}`);
      let reset = 'not checked (no boot marker)';
      if (marker.marker !== null) {
        const fp = await H.bootMarkerGone(page, marker.marker);
        assert(fp.gone === false, `the reconnect lost the boot marker (${JSON.stringify(fp)}): the machine rebooted`);
        reset = 'boot marker kept (no reboot)';
      }
      return `asked ${asked - askedBefore} more time, 'checking' ${Math.round(seen[on + 1]?.t - seen[on].t)} ms, then ok again; ${reset}`;
    });
    await c05.step('reconnect: motion blocked until the answer', async () => {
      const { entries } = await logNow(page, { settleMs: 0 });
      const after = entries.filter((e) => e.t >= tR);
      const verdictAt = pick(after, 'store', 'firmware-compat')[0].t;
      const blocks = pick(after, 'device', 'motion-block');
      const set = blocks.find((e) => e.msg === SAY.checking);
      const cleared = blocks.find((e) => e.msg === 'cleared');
      assert(set && set.t <= verdictAt, `motion was not blocked with the checking sentence before the verdict (${JSON.stringify(blocks)})`);
      assert(cleared && cleared.t >= verdictAt, `the block was not lifted after the verdict (${JSON.stringify(blocks)})`);
      for (const name of MOTION_TX) {
        assert(txOf(after.filter((e) => e.t < verdictAt), name) === 0, `${name} went out before the verdict`);
      }
      await page.goto(`${APP_URL}#/control`);
      await enableMotion(page);
      await press(page.getByRole('button', { name: 'Disable motion', exact: true }));
      await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
      return `block set ${Math.round(verdictAt - set.t)} ms before the verdict and cleared after it, nothing that moves sent before; Enable then Disable work`;
    });

    // The same chain on firmware that refuses the question (a NACK with a reason, made in the page).
    await disconnect(page);
    await tapSet(page, { reads: { [READ_DEVICE_INFO]: 'nack' } });
    await reconnect(page);
    await c05.step('refusing firmware: too-old verdict', async () => {
      await bannerOf(page, 'firmwareTooOld').waitFor({ timeout: DEVICE_WAIT_MS });
      return `'${(await bannerText(page)).slice(0, 60)}…'`;
    });
    await disconnect(page);
    await c05.step('refusing firmware: disconnect removes the banner', async () => {
      await banner(page).waitFor({ state: 'detached', timeout: 5000 });
      return 'banner gone';
    });
    {
      const { entries } = await logNow(page);
      const askedOld = txOf(entries, 'READ_DEVICE_INFO');
      const wireOld = (await tapGet(page)).wireReads[READ_DEVICE_INFO] ?? 0;
      await watchBanner(page);
      const t2 = await pageNow(page);
      await reconnect(page);
      await c05.step('refusing firmware: reconnect asks once more, checking, then too old again', async () => {
        await bannerOf(page, 'firmwareTooOld').waitFor({ timeout: DEVICE_WAIT_MS });
        const later = (await logNow(page)).entries;
        const asked = txOf(later, 'READ_DEVICE_INFO') - askedOld;
        const wire = ((await tapGet(page)).wireReads[READ_DEVICE_INFO] ?? 0) - wireOld;
        assert(asked === 1 && wire === 1, `asked ${asked} more times (${wire} on the wire), expected once`);
        const seen = (await bannerSeen(page)).filter((s) => s.t >= t2);
        const on = seen.findIndex((s) => s.kind === 'checking');
        assert(on >= 0 && seen.slice(on + 1).some((s) => s.kind === 'firmwareTooOld'), `banner kinds after reconnect: ${JSON.stringify(seen)}`);
        const verdicts = pick(later, 'store', 'firmware-compat', t2);
        assert(verdicts.length === 1 && verdicts[0].data?.verdict === 'firmwareTooOld', `verdicts: ${JSON.stringify(verdicts.map((e) => e.data))}`);
        return 'once more, checking → firmwareTooOld';
      });
      await c05.step('refusing firmware: motion still refused', async () => refusedLiveControls(page, SAY.tooOld(P.app)));
    }

    // And on firmware that never answers it (v0.14 on the control port, or its 3-byte NACK through J1): 4 tries each connection.
    await disconnect(page);
    await tapSet(page, { reads: { [READ_DEVICE_INFO]: 'drop' } });
    {
      const unansweredAfter = async (since) => {
        await until(page, "the 'no reply' verdict", async () =>
          pick((await logNow(page, { settleMs: 0 })).entries, 'store', 'firmware-compat', since).find((e) => e.data?.verdict === 'unanswered'),
        { timeoutMs: 45_000, pollMs: 250 });
        await bannerOf(page, 'unanswered').waitFor({ timeout: 5000 });
        const { entries } = await logNow(page);
        return { asked: txOf(entries, 'READ_DEVICE_INFO', since), at: pick(entries, 'store', 'firmware-compat', since).find((e) => e.data?.verdict === 'unanswered').t };
      };
      const t3 = await pageNow(page);
      await reconnect(page);
      const firstTime = await unansweredAfter(t3);
      await disconnect(page);
      const t4 = await pageNow(page);
      await reconnect(page);
      await c05.step('unanswered firmware: asked as many times again, unanswered again', async () => {
        const again = await unansweredAfter(t4);
        assert(firstTime.asked === 4, `the first connection asked ${firstTime.asked} times, 4 tries expected`);
        assert(again.asked === firstTime.asked, `the reconnect asked ${again.asked} times, the first connection ${firstTime.asked}`);
        return `asked ${firstTime.asked} then ${again.asked} times, 'unanswered' ${Math.round(firstTime.at - t3)} and ${Math.round(again.at - t4)} ms after each Connect`;
      });
    }
    await disconnect(page);
    await tapSet(page, { reads: {} });
    await c05.step('no page errors', async () => {
      assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
    });
    c05.done = true;

    // HIL-COMPAT-01's boot-to-verdict figure: reset through J1, then Connect once it has booted (the debug
    // build's boot line, or on the production image J1_BOOT_MS), the boot marker proving the reset.
    await c01.step('boot to verdict, through a J1 reset', async () => {
      // The marker goes in over a session of its own, closed again before the reset.
      await reconnect(page);
      await awaitResponding(page);
      const arm = await H.armBootMarker(page);
      assert(arm.marker !== null, `HARNESS: no boot marker (${arm.why})`);
      await disconnect(page);
      const resetAt = Date.now();
      const boot = await H.j1Reset();
      if (H.HIL_DEBUG_IMAGE) assert(boot.bootLine, `no boot line on J1 within ${boot.ms} ms`);
      const bootAt = boot.bootLine ? Date.now() - 300 : resetAt;
      const t = await pageNow(page);
      await reconnect(page);
      await awaitResponding(page);
      const [verdict] = pick((await logNow(page)).entries, 'store', 'firmware-compat', t);
      assert(verdict?.data?.verdict === 'ok', `after the J1 reset the verdict is ${JSON.stringify(verdict?.data)}`);
      const fp = await H.bootMarkerGone(page, arm.marker);
      assert(fp.gone === true, `the J1 reset did not restart the machine (boot marker ${JSON.stringify(fp)})`);
      const from = boot.bootLine ? `'${boot.bootLine}', then Connect: boot line` : 'J1 reset, then Connect: reset';
      return `${from} → verdict ${Math.round(verdict.t - bootAt)} ms (Connect press → verdict ${Math.round(verdict.t - t)} ms); boot marker gone`;
    });
    c01.done = true;
  } catch (err) {
    abandon([c01, c11, c05], err);
  } finally {
    await motionOff(page);
    await browser.close();
  }
  verdictOf(v, c01);
  verdictOf(v, c11);
  verdictOf(v, c05);
  v.settle();
}

// ── HIL-GAPS-COMPAT-MOTION: matching firmware moves the gantry ─────────────

async function matchingMotion(H) {
  const ID = 'HIL-GAPS-COMPAT-MOTION';
  const v = H.verdicts(ID);
  const c08 = claim('HIL-COMPAT-08');
  const { browser, page, errors } = await newSilPage();
  const pos = () => H.readoutNum(page, 'Machine Position');
  try {
    await connectToSil(page);
    await markAppLog(page, `scenario ${ID}`);
    await c08.step('ok verdict', async () => {
      const [verdict] = pick((await logNow(page)).entries, 'store', 'firmware-compat');
      assert(verdict?.data?.verdict === 'ok', `verdict ${JSON.stringify(verdict?.data)}, expected ok`);
    });
    await chooseDataFolder(page);

    await c08.step('2 mm jog', async () => {
      // Machine 0, then Zero length: the test's absolute positions are from there.
      await H.zeroLength(page);
      const start = await pos();
      await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').fill('2');
      const setWas = await H.readoutNum(page, 'Machine Target');
      await press(page.getByRole('button', { name: '+ Jog up', exact: true }));
      const at = await H.settleMotion(page, { setpointWas: setWas });
      assert(Math.abs(at - (start + 2)) < 0.25, `the 2 mm jog from ${f3(start)} landed at ${f3(at)} mm (target ${f3(start + 2)})`);
      return `${f3(start)} → ${f3(at)} mm (error ${f3(at - start - 2)} mm)`;
    });

    await c08.step('±3 mm test completes', async () => {
      // Out 3 mm from the jog's 2 mm and back, at 2 mm/s: about 3 s.
      const move = (position) => ({ moveType: 'linear', moveParameters: { position, velocity: 2, time: 0 } });
      await H.seedProfiles(page, {
        sample: { serial: 'Compat-OK', maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 },
        motion: { name: 'Compat-OK-Motion', moves: [move(5), move(2)] },
      });
      await H.selectSeeded(page);
      const runner = page.locator('.panel', { hasText: 'New Test' });
      const t0 = await pageNow(page);
      await H.startRun(page);
      await runner.getByText(/started/i).waitFor({ timeout: DEVICE_WAIT_MS });
      await H.awaitRunFinished(page);
      const said = ((await runner.getByText(/finished/i).first().textContent()) ?? '').trim();
      await H.openHistory(page);
      await page.locator('tbody tr').first().locator('.badge.completed').waitFor({ timeout: DEVICE_WAIT_MS });
      // 'completed' in History is the app's word (BUG-20: an aborted run is filed 'completed' too); the firmware's is the notification.
      const { entries } = await logNow(page);
      const firmwareSaid = pick(entries, 'proto', 'notification', t0).map((e) => String(e.msg ?? '').trim());
      const faults = pick(entries, 'store', 'machine-state', t0).map((e) => e.data?.faulted).filter((f) => f && f !== 'NONE');
      assert(firmwareSaid.some((m) => /Test Complete/.test(m)) && !firmwareSaid.some((m) => /aborted/i.test(m)),
        `the firmware did not complete the test: it said ${JSON.stringify(firmwareSaid)}${faults.length ? `, fault ${[...new Set(faults)].join(', ')}` : ''} (History reads 'completed' anyway: BUG-20)`);
      return `+3/−3 mm at 2 mm/s: firmware ${JSON.stringify(firmwareSaid)}, '${said}', History 'completed' after ${((await pageNow(page) - t0) / 1000).toFixed(1)} s`;
    });

    await c08.step('Home moves, Disable stops it', async () => {
      await H.prepareManualControl(page);
      // The newest sample at full rate (the readouts are mirrored only every 250 ms).
      const live = async () => (await page.evaluate(() => globalThis.__madLive?.latest() ?? null))?.machinePosition ?? NaN;
      const before = await live();
      await press(page.getByRole('button', { name: 'Home', exact: true }));
      const moved = await until(page, 'Home to move the gantry 1 mm', async () => {
        const p = await live();
        return Number.isFinite(p) && Math.abs(p - before) > 1 ? p : null;
      }, { timeoutMs: 10_000, pollMs: 30 });
      await waitPageTime(page, 150);
      const still = await live();
      assert(Math.abs(still - moved) > 0.05, `Home had stopped by itself at ${f3(still)} mm before the Disable (${f3(moved)} 150 ms earlier)`);
      // Disable brakes the gantry to rest at Acceleration Max with the drive
      // still on, then cuts it (dev_servo_disableAfterStop): the stop takes
      // the braking distance of Home's speed, v^2 / 2a, from where the
      // firmware took the Disable, and nothing moves after it.
      const machine = await page.evaluate(async () => {
        const { useStore } = await import('/src/store/useStore.ts');
        return useStore.getState().config;
      });
      const accel = Number(machine?.['Acceleration Max (mm/s^2)']);
      const speed = Math.min(Number(machine?.['Homing Velocity (mm/s)']), Number(machine?.['Velocity Max (mm/s)']));
      assert(accel > 0 && speed > 0, `no Acceleration Max / Homing Velocity in the machine's profile (${JSON.stringify(machine)})`);
      const braking = (speed * speed) / (2 * accel);
      // Every live sample from here on: the badge comes from the state poll,
      // so where the gantry is when it shows says nothing about where the
      // firmware began to brake. The samples do.
      await page.evaluate(() => {
        const rec = { rows: [], lastT: null };
        rec.timer = setInterval(() => {
          const x = globalThis.__madLive?.latest();
          if (x && x.t !== rec.lastT) {
            rec.lastT = x.t;
            rec.rows.push([x.t, x.machinePosition]);
          }
        }, 2);
        globalThis.__c08 = rec;
      });
      await press(page.getByRole('button', { name: 'Disable motion', exact: true }));
      const atPress = await live();
      await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
      const p1 = await live();
      await waitPageTime(page, 1000);
      const p2 = await live();
      await waitPageTime(page, 500);
      const p3 = await live();
      const rows = await page.evaluate(() => {
        clearInterval(globalThis.__c08.timer);
        return globalThis.__c08.rows;
      });
      const shown = await pos();
      // The last stretch between two samples still at 90 % of Home's speed or
      // more: braking began no earlier than its start, so from its end the
      // gantry has at most the braking distance left to go.
      let iFast = -1;
      for (let i = 1; i < rows.length; i += 1) {
        const v = Math.abs(rows[i][1] - rows[i - 1][1]) / Math.max(1e-6, rows[i][0] - rows[i - 1][0]);
        if (v >= 0.9 * speed) iFast = i;
      }
      assert(iFast > 0, `no live sample after the Disable press caught the gantry at Home's ${speed} mm/s (${rows.length} samples)`);
      const fromFast = p2 - rows[iFast][1];
      // The firmware's own bound (servo.disable-brakes-then-turns-off): the braking distance, plus
      // one 1 ms control tick of travel and one micrometre.
      const bound = braking + speed * 0.001 + 0.001;
      assert(Math.abs(fromFast) <= bound,
        `the gantry moved ${f3(fromFast)} mm after it was last seen at ${speed} mm/s, more than the ${f3(bound)} mm it takes to brake ` +
          `from ${speed} mm/s at ${accel} mm/s^2 (and a tick)`);
      assert(Math.abs(p3 - p2) <= 0.002, `the gantry was still moving 1 s after the Disable: ${f3(p3 - p2)} mm in the next 0.5 s`);
      return (
        `${f3(before)} → ${f3(moved)} → ${f3(still)} mm about 150 ms later, ` +
        `${f3(atPress)} at the Disable press, last at ${speed} mm/s at ${f3(rows[iFast][1])}, ${f3(p1)} at 'Motion: disabled', ` +
        `${f3(p2)} 1 s later, ${f3(p3)} 1.5 s later ` +
        `(Δ ${f3(fromFast)} mm from the last fast sample against ${f3(braking)} mm of braking; readout ${f3(shown)})`
      );
    });
    await c08.step('no refusal', async () => {
      const { entries } = await logNow(page);
      const refused = pick(entries, 'device', 'motion-refused').length + refusedTags(entries).length;
      assert(refused === 0, `${refused} motion refusals logged`);
      assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      return 'no motion-refused entry';
    });
    c08.done = true;
  } catch (err) {
    abandon([c08], err);
  } finally {
    await motionOff(page);
    await browser.close();
  }
  verdictOf(v, c08);
  v.settle();
}

// ── HIL-GAPS-COMPAT-BLOCK: the fail-closed verdicts ─────────────────────────

const BLOCKED_13 =
  'the open buttons need the app served as a hosted release (a build under a versioned base such as /MaD/app/v0.0.1/ with ' +
  'versions.json beside it): on the dev server (an unversioned copy) neither open-app-release nor open-latest-app is ever ' +
  'rendered (FirmwareCompatBanner.tsx:19-36,70-81) — expected there: with versions.json listing a release for the firmware\'s ' +
  "protocol, 'Open MaD Control X.Y.Z' leads; with it unreadable, 'Open the latest MaD Control' leads; either disconnects (the " +
  'port closes before pagehide) and opens that copy on the same route, nothing reloads';

async function failClosed(H) {
  const ID = 'HIL-GAPS-COMPAT-BLOCK';
  const v = H.verdicts(ID);
  const P = protocolNumbers().app;
  const c02 = claim('HIL-COMPAT-02');
  const c04 = claim('HIL-COMPAT-04');
  const c10 = claim('HIL-COMPAT-10');
  const c14 = claim('HIL-COMPAT-14');
  const c13 = claim('HIL-COMPAT-13');
  const claims = [c02, c04, c10, c14, c13];
  let session = await tappedPage(`scenario ${ID}`);
  let { page } = session;
  let benchNote = '';
  let benchError = null;
  try {
    // ── HIL-COMPAT-02: device_info withheld — checking, then unanswered ──
    await tapSet(page, { reads: { [READ_DEVICE_INFO]: 'drop' } });
    const t02 = await pageNow(page);
    await connectFirst(page);
    await c02.step('checking banner', async () => {
      await bannerOf(page, 'checking').waitFor({ timeout: 5000 });
      const text = await bannerText(page);
      assert(text === SAY.checking, `the checking banner reads '${text}'`);
      return `'${text}'`;
    });
    await c02.step('Enable, jog, Home refused while checking', async () => {
      const note = await refusedLiveControls(page, SAY.checking);
      assert((await bannerOf(page, 'checking').count()) === 1, 'the verdict arrived before the presses were done');
      return note;
    });
    await c02.step('unanswered after 4 tries', async () => {
      await until(page, "the 'no reply' verdict", async () =>
        pick((await logNow(page, { settleMs: 0 })).entries, 'store', 'firmware-compat').find((e) => e.data?.verdict === 'unanswered'),
      { timeoutMs: 45_000, pollMs: 250 });
      await bannerOf(page, 'unanswered').waitFor({ timeout: 5000 });
      const text = await bannerText(page);
      assert(text === SAY.unanswered && text.includes('did not say which protocol it speaks'), `the unanswered banner reads '${text}'`);
      await page.getByTestId('update-firmware').waitFor({ timeout: 5000 });
      const { entries } = await logNow(page);
      const asked = txOf(entries, 'READ_DEVICE_INFO', t02);
      const tap = await tapGet(page);
      const dropped = tap.dropped[READ_DEVICE_INFO] ?? 0;
      assert(asked === 4 && dropped === 4, `device_info asked ${asked} times (${dropped} kept from the board), expected 4`);
      const verdictAt = pick(entries, 'store', 'firmware-compat', t02).find((e) => e.data?.verdict === 'unanswered').t;
      return `4 READ_DEVICE_INFO (all withheld), unanswered ${Math.round(verdictAt - t02)} ms after Connect, Update firmware offered`;
    });
    await c02.step('still refused once unanswered', async () => {
      await controlReady(page);
      await oneToast(page, () => press(page.getByRole('button', { name: 'Enable motion', exact: true })), SAY.unanswered, 'Enable motion (unanswered)');
      return 'Enable refused with the unanswered sentence';
    });
    await c02.step('STOP sends only a motion disable', () => stopSendsOnlyDisable(page, t02));
    c02.done = true;
    await disconnect(page);

    // ── HIL-COMPAT-04 (+13): firmware one protocol ahead (its device_info answer made here) ──
    await tapSet(page, { reads: { [READ_DEVICE_INFO]: deviceInfoPayload(P + 1) } });
    const t04 = await pageNow(page);
    await reconnect(page);
    await page.evaluate(() => {
      window.__sameDocument = true;
    });
    await c04.step('app-too-old banner names both versions and the way out', async () => {
      await bannerOf(page, 'appTooOld').waitFor({ timeout: DEVICE_WAIT_MS });
      await banner(page).filter({ hasText: SAY.noAppRelease(P) }).waitFor({ timeout: DEVICE_WAIT_MS });
      const text = await bannerText(page);
      const cls = ((await banner(page).getAttribute('class')) ?? '').split(/\s+/);
      assert(cls.includes('banner') && cls.includes('error'), `the banner's class is '${cls.join(' ')}'`);
      assert(text === `${SAY.appTooOld(P)} ${SAY.noAppRelease(P)}`, `the banner reads '${text}'`);
      const [verdict] = pick((await logNow(page)).entries, 'store', 'firmware-compat', t04);
      assert(verdict?.data?.verdict === 'appTooOld' && verdict.data.deviceProtocol === P + 1, `verdict ${JSON.stringify(verdict?.data)}`);
      for (const id of ['open-app-release', 'open-latest-app']) assert((await page.getByTestId(id).count()) === 0, `${id} is rendered`);
      return `class 'banner error', '${text}'; no open-app-release, no open-latest-app`;
    });
    await c04.step('Enable, jog, Home refused (the first sentence only)', async () => refusedLiveControls(page, SAY.appTooOld(P)));
    let installNote = '';
    const installOk = await c04.step('Install firmware for this app', async () => {
      await page.goto(`${APP_URL}#/control`);
      const button = page.getByTestId('install-app-firmware');
      await button.waitFor({ timeout: 5000 });
      const label = ((await button.textContent()) ?? '').trim();
      assert(label === 'Install firmware for this app', `the button reads '${label}'`);
      assert(((await button.getAttribute('class')) ?? '').includes('primary'), 'Install firmware for this app does not lead (not primary)');
      await press(button);
      await until(page, '#/firmware', async () => new URL(page.url()).hash === '#/firmware', { timeoutMs: 5000 });
      await page.getByRole('heading', { name: 'Firmware', exact: true }).waitFor({ timeout: 5000 });
      assert((await page.getByTestId('install-app-firmware').count()) === 0, 'install-app-firmware is still offered on the Firmware screen');
      const row = page.getByTestId('fw-protocol');
      await row.filter({ hasText: `${P + 1} · this app speaks ${P}` }).waitFor({ timeout: DEVICE_WAIT_MS });
      assert(((await row.getAttribute('class')) ?? '').includes('error'), 'fw-protocol is not in the error style');
      const latest = page.getByTestId('fw-latest');
      await until(page, 'the Recommended row', async () => !/Checking…/.test((await latest.textContent()) ?? ''), { timeoutMs: 10_000 });
      const latestText = ((await latest.textContent()) ?? '').trim();
      assert(latestText === SAY.noRelease(P), `fw-latest reads '${latestText}'`);
      assert((await page.getByTestId('install-recommended').count()) === 0, `Install recommended is offered with no protocol-${P} release served`);
      const same = await page.evaluate(() => window.__sameDocument === true);
      assert(same, 'the page reloaded');
      assert((await page.locator('.dot.connected').count()) === 1, 'the session dropped');
      installNote = `'${label}' (primary) → #/firmware, hidden there; fw-protocol '${P + 1} · this app speaks ${P}' (error style); '${latestText}', no Install button; no reload, still connected`;
      return installNote;
    });
    if (installOk) c13.ok.push(`install-app-firmware (appTooOld): ${installNote}`);
    else c13.fail('install-app-firmware', c04.bad[c04.bad.length - 1]);
    await c04.step('no page errors', async () => {
      assert(session.errors.length === 0, `page errors: ${session.errors.join('; ')}`);
    });
    c04.done = true;
    await disconnect(page);

    // ── HIL-COMPAT-14 and -10: too old with motion ON (a two-port machine keeps motion across a reconnect) ──
    await tapSet(page, { reads: {} });
    await reconnect(page);
    await awaitResponding(page);
    await controlReady(page);
    await enableMotion(page);
    await disconnect(page);
    await tapSet(page, { reads: { [READ_DEVICE_INFO]: 'nack' } });
    const t14 = await pageNow(page);
    await reconnect(page);
    await bannerOf(page, 'firmwareTooOld').waitFor({ timeout: DEVICE_WAIT_MS });
    // The state poll's first answer after the reconnect (the firmware is real: its state reads).
    const motionOnNow = await until(page, 'the machine state after the reconnect', () =>
      page.evaluate(async () => {
        const { useStore } = await import('/src/store/useStore.ts');
        const st = useStore.getState().machineState;
        return st ? { on: st.motionEnabled } : null;
      }), { timeoutMs: 10_000 }).then((x) => x.on, () => null);
    await c14.step('Settings offers no motor calibration with motion on and the verdict blocking', async () => {
      assert(motionOnNow === true, `motion is ${motionOnNow} after the reconnect, the setup needs it on`);
      const tLook = await pageNow(page);
      await page.goto(`${APP_URL}#/settings`);
      const notRead = page.getByTestId('config-not-read');
      await notRead.waitFor({ timeout: DEVICE_WAIT_MS });
      const said = ((await notRead.innerText()) ?? '').replace(/\s+/g, ' ').trim();
      // Give a panel that would render late the time to appear.
      await waitPageTime(page, 2000);
      const panels = await page.locator('.panel').filter({ has: page.getByRole('heading', { name: 'Motor calibration', exact: true }) }).count();
      const buttons = await page.getByRole('button', { name: /^(Run check|Run motion calibration)$/ }).count();
      const { entries } = await logNow(page);
      const sent = txOf(entries, 'WRITE_', tLook) - txOf(entries, 'WRITE_MOTION_ENABLE', tLook);
      assert(
        said.startsWith("Not read: MaD Control reads the configuration only from firmware that has confirmed it speaks this app's protocol"),
        `config-not-read reads "${said}"`,
      );
      assert(panels === 0 && buttons === 0, `the Motor calibration panel is shown (${panels} panel(s), ${buttons} Run check / Run motion calibration button(s))`);
      assert(sent === 0, `${sent} write(s) other than motion enable reached the board`);
      return `"${said.slice(0, 90)}…"; no Motor calibration panel, so neither check can start; nothing sent`;
    });
    await c10.step('Zero length and Zero force on the too-old verdict', async () => {
      await page.goto(`${APP_URL}#/control`);
      await page.getByText(/Motion: (enabled|disabled)/).waitFor({ timeout: DEVICE_WAIT_MS });
      const out = [];
      for (const [label, cmd] of [['Zero length', 'WRITE_GAUGE_LENGTH'], ['Zero force', 'WRITE_GAUGE_FORCE']]) {
        const button = page.getByRole('button', { name: label, exact: true });
        if (await button.isDisabled()) {
          out.push({ label, refused: true, how: 'disabled' });
          continue;
        }
        await clearToasts(page);
        const t = await pageNow(page);
        await press(button);
        await waitPageTime(page, 2500);
        const { entries } = await logNow(page);
        const wire = entries
          .filter((e) => e.t >= t && e.cat === 'proto' && ['tx', 'ack', 'nack', 'timeout'].includes(e.tag))
          .map((e) => `${e.tag} ${e.tag === 'timeout' ? e.data?.command ?? '' : e.msg ?? ''}`)
          .filter((x) => x.includes(cmd));
        const refusedLog = entries.filter((e) => e.t >= t && e.cat === 'store' && /refused/.test(e.tag)).map((e) => e.tag);
        // Refused like jog and Enable (DQ-6): one warning carrying the banner's own sentence, nothing on the wire.
        const banner = await bannerText(page);
        const toasts = pick(entries, 'store', 'toast', t).map((e) => e.msg).filter((m) => m && banner.includes(m) && /too old/.test(m));
        out.push({ label, refused: wire.length === 0 && toasts.length === 1, wire, refusedLog, toasts });
      }
      const bad = out.filter((o) => !o.refused);
      assert(bad.length === 0,
        `with the too-old verdict (a device_info refusal made here, the state still read) ${bad.map((o) => `'${o.label}' was not refused: ` +
          `${o.wire.join(', ') || 'nothing sent'}, ${o.toasts?.length ?? 0} warning(s) with the banner's reason`).join('; ')}`);
      return out.map((o) => `'${o.label}' ${o.how ?? `refused with the banner's reason (${o.refusedLog.join(', ')}), nothing sent`}`).join('; ');
    });
    await motionOff(page);
    await c14.step('Disable goes through', async () => {
      await page.goto(`${APP_URL}#/control`);
      await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
      const { entries } = await logNow(page);
      for (const name of MOTION_TX.slice(1)) assert(txOf(entries, name, t14) === 0, `${name} reached the board`);
      return "'Motion: disabled'; no move reached the board";
    });
    c14.done = true;
    c10.done = true;
    // Zero length and Zero force changed the machine's RAM (gauge length, force zero): boot it clean.
    await disconnect(page);
    await tapSet(page, { reads: {} });
    await reconnect(page);
    await awaitResponding(page);
    const rb = await H.reboot(page);
    console.log(`    after the zero presses: rebooted (${rb.used})`);
    await disconnect(page);
    await session.browser.close();

    // ── HIL-COMPAT-13: the update loop, on a fresh page (too old → Update firmware → a local file → Install recommended) ──
    session = await newSilPage();
    page = session.page;
    await page.addInitScript(installCompatTap, TAP_ARG);
    const desk = dialogDesk(page);
    const bench = imageFacts(BENCH_IMAGE);
    if (!bench) throw new Error(`the bench image ${BENCH_IMAGE} is missing`);
    const benchBody = readFileSync(BENCH_IMAGE);
    const aheadBody = Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 13 + 5) & 0xff));
    const aheadFacts = { size: aheadBody.length, sha256: createHash('sha256').update(aheadBody).digest('hex') };
    const served = await serveReleases(page, [
      { entry: releaseEntry('0.99', P + 1, aheadFacts, { publishedAt: '2026-12-01T00:00:00Z' }), body: aheadBody },
      { entry: releaseEntry(BENCH_FW, P, bench, { publishedAt: '2026-11-01T00:00:00Z' }), body: benchBody },
    ]);
    const asset = `MaD-Firmware-${BENCH_FW}.bin`;
    await page.goto(`${APP_URL}#/connect`);
    await markAppLog(page, `scenario ${ID} (update loop)`);
    await tapSet(page, { reads: { [READ_DEVICE_INFO]: 'nack' } });
    await connectFirst(page);
    await bannerOf(page, 'firmwareTooOld').waitFor({ timeout: DEVICE_WAIT_MS });
    await page.evaluate(() => {
      window.__sameDocument = true;
    });
    await c13.step('update-firmware goes to #/firmware and hides there', async () => {
      await page.goto(`${APP_URL}#/control`);
      const button = page.getByTestId('update-firmware');
      await button.waitFor({ timeout: 5000 });
      await press(button);
      await until(page, '#/firmware', async () => new URL(page.url()).hash === '#/firmware', { timeoutMs: 5000 });
      await page.getByRole('heading', { name: 'Firmware', exact: true }).waitFor({ timeout: 5000 });
      assert((await page.getByTestId('update-firmware').count()) === 0, 'Update firmware is still offered on the Firmware screen');
      assert((await bannerOf(page, 'firmwareTooOld').count()) === 1, 'the banner left with the navigation');
      return 'from Control → #/firmware, where the button is gone and the banner stays';
    });
    const install = page.getByTestId('install-recommended');
    await c13.step('the held port that never confirmed the protocol is not flashed: disconnect first, then J1', async () => {
      await install.filter({ hasText: `Install recommended firmware (${BENCH_FW})` }).waitFor({ timeout: DEVICE_WAIT_MS });
      assert(((await install.getAttribute('class')) ?? '').includes('primary'), 'Install recommended does not lead on firmware the app cannot drive');
      // A port that never answered this app's protocol may be J1 (a production
      // image prints nothing there), so nothing is flashed while the session holds it.
      const held = page.getByTestId('flash-target').filter({ hasText: HELD_MAY_BE_J1 });
      await held.waitFor({ timeout: DEVICE_WAIT_MS });
      assert(await install.isDisabled(), 'Install recommended is offered while the session holds a port that never answered');
      await disconnect(page);
      await page.goto(`${APP_URL}#/firmware`);
      const first = await resolveTarget(page);
      const target = ((await page.getByTestId('flash-target').textContent()) ?? '').trim();
      assert(target === 'USB 0403:6015', `after Disconnect the programming port reads '${target}' (first '${first}')`);
      return `connected: '${HELD_MAY_BE_J1.slice(0, 60)}…', Install disabled; after Disconnect '${first}', then '${target}'`;
    });
    await c13.step('a corrupted image fails its checksum before any reset', async () => {
      await install.filter({ hasText: `Install recommended firmware (${BENCH_FW})` }).waitFor({ timeout: DEVICE_WAIT_MS });
      assert((await page.locator('[data-testid^="board-"], [data-testid="firmware-board"]').count()) === 0, 'a board choice is offered');
      await page.getByTestId('firmware-file').setInputFiles({ name: 'local-program.bin', mimeType: 'application/octet-stream', buffer: Buffer.from(aheadBody.map((b) => b ^ 0x5a)) });
      await page.getByTestId('choose-local-file').filter({ hasText: 'Choose another file' }).waitFor({ timeout: 5000 });
      served.serve = (name, body) => {
        if (name === asset) body[100] ^= 0xff;
        return body;
      };
      const before = await tapGet(page);
      const opens = await portFacts(page);
      await tapSet(page, { progInterlock: true });
      const n = desk.seen.length;
      desk.once('accept');
      try {
        await press(install);
        await page.getByTestId('flash-status').filter({ hasText: /does not match its release checksum/ }).waitFor({ timeout: 30_000 });
      } finally {
        desk.disarm();
        await tapSet(page, { progInterlock: false });
        served.serve = null;
      }
      const after = await tapGet(page);
      const opensAfter = await portFacts(page);
      const prompt = desk.seen[n]?.message ?? '';
      assert(after.refusedProg === 0 && after.progOpens === before.progOpens && opensAfter.opens.programming === opens.opens.programming,
        'the app opened the programming port (a reset) for an image that failed its checksum');
      assert(opensAfter.opens.control === opens.opens.control, 'the control port was opened for an image that failed its checksum');
      assert(prompt.includes(`${asset} (firmware-v${BENCH_FW})`) && !prompt.includes('local-program.bin'), `the flash prompt does not name the recommended release: ${JSON.stringify(prompt)}`);
      await page.getByTestId('choose-local-file').filter({ hasText: 'Use a local file' }).waitFor({ timeout: 5000 });
      const status = ((await page.getByTestId('flash-status').textContent()) ?? '').trim();
      return `the prompt named ${asset}, not the file; '${status}'; neither port opened; the file choice dropped`;
    });
    await c13.step('the correct image is written over J1, then Connect on the control port gives ok', async () => {
      const start = await portFacts(page);
      await tapSet(page, { clearReadsOnProg: true });
      const r = await flash(page, desk, { recommended: true, reconnect: false });
      const problems = [];
      // With no session the app cannot ask the board what it now runs: it says the bytes were sent and to connect to check.
      if (!r.end || r.end.error || !NOT_ASKED.test(r.end.text)) problems.push(`the flash ended "${r.end?.text ?? '(did not end)'}"`);
      if ((await page.locator('.dot.connected').count()) !== 0) problems.push('the app connected by itself after a flash made with no session');
      const tConnect = Date.now();
      await reconnect(page);
      const b = await awaitReconnect(page, tConnect, 60_000);
      if (!b || b.timedOut) problems.push(`Connect gave no verdict (${JSON.stringify(b?.conn ?? [])})`);
      else {
        if (b.verdict !== 'ok') problems.push(`Connect's verdict is ${b.verdict}`);
        if ((b.readFw ?? b.fw) !== BENCH_FW) problems.push(`the board reports ${b.readFw ?? b.fw}, not the release ${BENCH_FW}`);
      }
      const end = await portFacts(page);
      const progOpened = end.opens.programming - start.opens.programming;
      if (progOpened !== 1) problems.push(`the programming port was opened ${progOpened} times`);
      if (end.opens.control !== 2) problems.push(`the control port was opened ${end.opens.control} times in all (the connect before the flash and the one after: 2)`);
      if (end.held !== '0403:6001') problems.push(`the session holds ${end.held}, not the control port`);
      await page.goto(`${APP_URL}#/firmware`);
      if (await banner(page).count()) problems.push(`the banner stayed: '${await bannerText(page)}'`);
      const proto = ((await page.getByTestId('fw-protocol').textContent()) ?? '').trim();
      if (proto !== `${P} · this app speaks ${P}`) problems.push(`fw-protocol reads '${proto}'`);
      if (served.fetched.some((f) => f.includes('0.99'))) problems.push(`the 0.99 image was fetched (${JSON.stringify(served.fetched)})`);
      if (!(await page.evaluate(() => window.__sameDocument === true))) problems.push('the page reloaded');
      assert(problems.length === 0, problems.join('; '));
      await page.goto(`${APP_URL}#/control`);
      await enableMotion(page);
      await press(page.getByRole('button', { name: 'Disable motion', exact: true }));
      await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
      return (
        `'${r.end.text.slice(0, 60)}…'; J1 opened once, the control port twice in all, the session on 0403:6001; ` +
        `Connect gave verdict ok, fw ${b.readFw ?? b.fw}, '${proto}', no banner; ` +
        `Enable then Disable work, no reload; fetched ${JSON.stringify(served.fetched)}`
      );
    });
    await session.browser.close();

    // ── HIL-COMPAT-13: below the recommended minimum only warns ──
    session = await newSilPage();
    page = session.page;
    await page.addInitScript(installCompatTap, TAP_ARG);
    await page.route(COMPAT_JSON_URL, (route) =>
      route.fulfill({
        contentType: 'text/javascript',
        body: 'export const note = "e2e"; export const minFirmware = "0.16"; export default { note, minFirmware };',
      }),
    );
    await page.goto(`${APP_URL}#/connect`);
    await markAppLog(page, `scenario ${ID} (belowMinFirmware)`);
    await tapSet(page, { reads: { [READ_FIRMWARE_VERSION]: versionPayload('0.15') } });
    await connectFirst(page);
    await c13.step('belowMinFirmware warns only', async () => {
      await bannerOf(page, 'belowMinFirmware').waitFor({ timeout: DEVICE_WAIT_MS });
      const text = await bannerText(page);
      assert(text === SAY.belowMin('0.15', '0.16'), `the banner reads '${text}'`);
      const cls = (await banner(page).getAttribute('class')) ?? '';
      assert(cls.includes('warn') && !cls.includes('error'), `the banner's class is '${cls}'`);
      const update = page.getByTestId('update-firmware');
      await update.waitFor({ timeout: 5000 });
      const updateCls = (await update.getAttribute('class')) ?? '';
      assert(!updateCls.includes('primary'), `Update firmware is styled '${updateCls}'`);
      const shipped = JSON.parse(readFileSync(join(HERE, '..', '..', 'src', 'domain', 'compat.json'), 'utf8'));
      await page.goto(`${APP_URL}#/control`);
      await enableMotion(page);
      await press(page.getByRole('button', { name: 'Disable motion', exact: true }));
      await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
      const { entries } = await logNow(page);
      assert(pick(entries, 'device', 'motion-refused').length === 0, 'a motion command was refused');
      assert(session.errors.length === 0, `page errors: ${session.errors.join('; ')}`);
      return `compat.json minFirmware 0.16 (routed; the shipped one says ${JSON.stringify(shipped.minFirmware ?? null)}), firmware_version '0.15' (made here): warn banner, Update firmware not primary, Enable then Disable work`;
    });
    c13.done = true;
  } catch (err) {
    abandon(claims, err);
  } finally {
    await motionOff(page);
    await session.browser.close().catch(() => {});
    // The update loop flashed: the bench must answer with its own image.
    try {
      const back = await ensureBench([]);
      benchNote = back.notes.join('; ');
      console.log(`    bench: ${benchNote}`);
    } catch (err) {
      benchError = err;
      console.log(`    bench NOT restored: ${msg(err)}`);
    }
  }
  verdictOf(v, c02);
  verdictOf(v, c04);
  verdictOf(v, c10);
  verdictOf(v, c14);
  verdictOf(v, c13, { blocked: BLOCKED_13 });
  if (benchError) throw benchError;
  v.settle();
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  return [
    {
      id: 'HIL-GAPS-COMPAT',
      name: 'Compat gaps: matching firmware — the ok verdict and its timing, the Firmware screen, disconnect and reconnect',
      // The boot-to-verdict figure resets the machine through J1.
      opensProgrammingPort: true,
      run: () => matchingFirmware(H),
    },
    {
      id: 'HIL-GAPS-COMPAT-MOTION',
      name: 'Compat gaps: on matching firmware a jog, a test and Home move the gantry, and Disable stops Home',
      run: () => matchingMotion(H),
    },
    {
      id: 'HIL-GAPS-COMPAT-BLOCK',
      name: 'Compat gaps: checking, unanswered, app too old, too old with motion on, below minimum, and the update loop over J1',
      // The update loop flashes the bench image over J1.
      opensProgrammingPort: true,
      run: () => failClosed(H),
    },
  ];
}
