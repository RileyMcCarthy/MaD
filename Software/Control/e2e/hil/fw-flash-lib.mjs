/* global window, document, WebSocket, DOMException, MutationObserver, URL, process */
/**
 * Flashing the real machine through the Firmware screen on main's two-port
 * bench (#350, #362), for HIL-FLASH (flash.mjs) and the update loop of
 * HIL-GAPS-COMPAT-BLOCK (gaps-compat.mjs).
 *
 * The bench: the app's session is on the CONTROL port (the bench FTDI,
 * 0403:6001, BRIDGE_URL), which has no reset line; firmware is written over
 * the PROGRAMMING port, J1 (the P2-EVAL's FT231X, 0403:6015,
 * PROG_BRIDGE_URL), whose every open resets the P2 into its boot ROM. The
 * Firmware screen programs J1, never the port the session holds
 * (portPref.ts resolveFlashPort), stops the session first and reconnects it to
 * the control port 1.5 s after the flash (flashWithSession.ts). Firmware from
 * before the two ports (v0.14) talks on J1 only, so on the control port it is
 * silent.
 *
 * What did not change is taken from flash-lib.mjs (the single-port helpers).
 */
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { newSilPage, press, APP_URL, PROG_BRIDGE_URL, BRIDGE_URL } from '../fixtures.mjs';
import {
  APP_PROTOCOL,
  BENCH_FW,
  BENCH_IMAGE,
  FW_DIR,
  connectQuiet,
  disableMotion,
  imageFacts,
  msg,
  storeState,
  statusBarFw,
  text,
  verdictSince,
  waitUntil,
} from './flash-lib.mjs';

export {
  APP_PROTOCOL,
  BENCH_FW,
  BENCH_IMAGE,
  FW_DIR,
  OLD_IMAGE,
  assert,
  checkProfile,
  connectQuiet,
  disableMotion,
  expectedAboutS,
  expectedWriteS,
  imageFacts,
  keepArtifact,
  logSince,
  msg,
  oneLine,
  phases,
  pngOfAbout,
  sleep,
  statusBarFw,
  storeState,
  text,
  verdictSince,
  waitUntil,
} from './flash-lib.mjs';

/**
 * A second bench build of this tree's firmware stamped with another version
 * (`.hil/build-bench-fw.sh hil-fw02`: MAIN on P53/P55, protocol 4), for a
 * flash that must come back answering with a new version. (hil-e7aa37e.bin
 * beside it is NOT a bench build: its MAIN is on P30/P32, which the bench
 * FTDI does not reach, so it is silent on the control port.)
 */
export const NEW_IMAGE = process.env.E2E_HIL_NEW_IMAGE || join(FW_DIR, 'hil-fw02.bin');

/**
 * What the Firmware screen says once a flash is written and judged by the
 * version the board reports afterwards (src/firmware/flashCheck.ts judgeFlash).
 * WROTE: the held session came back and the board runs the image's version, a
 * new one. SAME_VERSION: it came back on the version it ran before. NOT_ASKED:
 * no session was held, so none was reopened to ask. NO_VERSION (error style):
 * the session came back and the board reported no version.
 */
export const WROTE = /^Wrote ([\d,]+) bytes to flash\. The board now runs firmware (.+)\.$/;
export const SAME_VERSION =
  /^Sent ([\d,]+) bytes to the board's flash loader\. The board runs firmware (.+), the version it ran before the flash, so whether the flash was rewritten cannot be told\.$/;
export const NOT_ASKED =
  /^Sent ([\d,]+) bytes to the board's flash loader\. Connect on the Connect page to check which firmware the board now runs\.$/;
export const NO_VERSION =
  /^Sent ([\d,]+) bytes to the board's flash loader, but afterwards the board did not report its firmware version, so the new firmware is not confirmed\.$/;
/** The status line between the write and the verdict: the session reconnects while it shows. */
export const CHECKING = 'Checking which firmware the board now runs…';

/** A manifest entry as main's release.ts reads it: one image, MaD-Firmware-<v>.bin. */
export function releaseEntry(version, protocolVersion, { sha256, size }, { publishedAt = new Date().toISOString(), htmlUrl = 'https://example.invalid/mad/release' } = {}) {
  const assetName = `MaD-Firmware-${version}.bin`;
  return { tag: `firmware-v${version}`, version, assetName, size, sha256, path: `firmware/${assetName}`, publishedAt, htmlUrl, protocolVersion };
}

/**
 * Serve `releases` ([{ entry, body }]) as the dev server's firmware/manifest.json
 * and their images, without touching the dev server (the behaviour's recipe
 * is public/firmware/ with MAD_FIRMWARE_RELEASE=off; this is the same answer).
 * `state.fetched` lists every image asked for; `state.serve(name, body)` may
 * alter what is served.
 */
export async function serveReleases(page, releases) {
  const state = { fetched: [], manifest: 0, serve: null };
  const byName = new Map(releases.map((r) => [r.entry.assetName, r.body]));
  await page.route(/\/firmware\/manifest\.json(\?|$)/, (route) => {
    state.manifest += 1;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ releases: releases.map((r) => r.entry) }) });
  });
  await page.route(/\/firmware\/MaD-Firmware-[^/?]+\.bin(\?|$)/, (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop();
    state.fetched.push(name);
    const body = byName.get(name);
    if (!body) return route.fulfill({ status: 404, body: '' });
    const out = state.serve ? state.serve(name, Buffer.from(body)) : body;
    return route.fulfill({ status: 200, contentType: 'application/octet-stream', body: out });
  });
  return state;
}

/** The bench image served as the recommended release for this app's protocol. */
export function benchRelease() {
  const bench = imageFacts(BENCH_IMAGE);
  if (!bench) return null;
  return { entry: releaseEntry(BENCH_FW, APP_PROTOCOL, bench), body: readFileSync(BENCH_IMAGE) };
}

/**
 * Init script: keep each of the page's sockets to a bridge by role
 * (`window.__fwSockets.control` / `.programming`, the newest) with a log of
 * opens and closes, so a test can cut the programming port mid-flash.
 */
export function installSocketWatch({ control, programming }) {
  const Native = window.WebSocket;
  const roleOf = (url) => {
    try {
      const host = new URL(String(url)).host;
      if (host === new URL(control).host) return 'control';
      if (host === new URL(programming).host) return 'programming';
    } catch {
      /* not a URL */
    }
    return null;
  };
  window.__fwSockets = { control: null, programming: null, log: [] };
  class WatchedWebSocket extends Native {
    constructor(url, protocols) {
      super(url, protocols);
      const role = roleOf(url);
      if (!role) return;
      window.__fwSockets[role] = this;
      window.__fwSockets.log.push({ role, what: 'open', at: Date.now(), url: String(url) });
      Native.prototype.addEventListener.call(this, 'close', () => {
        window.__fwSockets.log.push({ role, what: 'close', at: Date.now() });
      });
    }
  }
  window.WebSocket = WatchedWebSocket;
}

/**
 * Every confirm the page raises goes through here. The default answer is
 * DISMISS: only `once('accept')` lets exactly the next prompt through, so a
 * prompt nobody expected can never start a flash.
 */
export function dialogDesk(page) {
  const desk = {
    seen: [],
    armed: null,
    once(mode) {
      desk.armed = mode;
    },
    disarm() {
      desk.armed = null;
    },
    /** The next prompt after `n` were seen, within `ms`. */
    async next(n, ms = 5000) {
      return waitUntil(() => desk.seen[n] ?? null, ms, 50);
    },
  };
  page.on('dialog', async (d) => {
    const mode = desk.armed ?? 'dismiss';
    desk.armed = null;
    desk.seen.push({ type: d.type(), message: d.message(), answer: mode, at: Date.now() });
    try {
      if (mode === 'accept') await d.accept();
      else await d.dismiss();
    } catch {
      /* the page went first */
    }
  });
  return desk;
}

/**
 * A fresh page with both ports (hilSerialArg options in `serial`), every prompt
 * answered by its desk, the sockets watched, and (unless `release: false`) the
 * bench image served as the recommended release.
 */
export async function openPage({ serial = {}, release = true } = {}) {
  const session = await newSilPage({ serial });
  await session.page.addInitScript(installSocketWatch, { control: BRIDGE_URL, programming: PROG_BRIDGE_URL });
  const desk = dialogDesk(session.page);
  const rel = release ? benchRelease() : null;
  const served = rel ? await serveReleases(session.page, [rel]) : null;
  return { ...session, desk, release: rel, served };
}

/**
 * Watch the page: every flash-status line (with its time and error class),
 * every change of the store's connection, and the cut of the PROGRAMMING
 * port's link (`__fl.cutAt`) the moment the upload reaches a percentage.
 * Idempotent.
 *
 *   'unplug'  as Chrome does when the USB device goes: the port's writes fail
 *             with NetworkError ("The device has been lost.") and
 *             `disconnect` fires. The fake's socket to the bridge closes,
 *             which closes the real J1 port.
 *   'silent'  what stopping the bridge does (the behaviour's recipe): the
 *             socket closes and the port's writes go nowhere without error,
 *             as a USB adapter whose header has come off J1 takes them.
 */
export async function instrument(page) {
  if (!page.url().startsWith(new URL(APP_URL).origin)) await page.goto(`${APP_URL}#/connect`);
  await page.evaluate(async () => {
    if (window.__fl) return;
    const { useStore } = await import('/src/store/useStore.ts');
    const fl = { seen: [], conn: [], cutAt: null, cut: null };
    window.__fl = fl;
    const cutLink = (how) => {
      const ws = window.__fwSockets?.programming;
      if (!ws) return 'no programming socket';
      if (how === 'unplug') {
        Object.defineProperty(ws, 'readyState', { configurable: true, get: () => WebSocket.OPEN });
        ws.send = () => {
          throw new DOMException('The device has been lost.', 'NetworkError');
        };
        window.__silDropLink('programming');
      } else {
        ws.close();
      }
      return `cut (${how})`;
    };
    const record = () => {
      const el = document.querySelector('[data-testid="flash-status"]');
      if (!el) return;
      const line = (el.textContent ?? '').trim();
      const error = el.classList.contains('error');
      const last = fl.seen[fl.seen.length - 1];
      if (!last || last.text !== line || last.error !== error) fl.seen.push({ text: line, error, at: Date.now() });
      if (fl.cutAt && !fl.cut) {
        const m = /^Uploading… (\d+)%/.exec(line);
        if (m && Number(m[1]) >= fl.cutAt.pct) {
          fl.cut = { pct: Number(m[1]), at: Date.now(), how: fl.cutAt.how };
          fl.cut.result = cutLink(fl.cutAt.how);
        }
      }
    };
    new MutationObserver(record).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class'],
    });
    useStore.subscribe((s, prev) => {
      if (s.connection !== prev.connection) fl.conn.push({ c: s.connection, at: Date.now() });
    });
  });
}

/** Port opens so far, per role (the fake serial's counts), and the session's port. */
export function portFacts(page) {
  return page.evaluate(async () => {
    const { deviceClient } = await import('/src/device/session.ts');
    const info = deviceClient.heldPort()?.getInfo() ?? null;
    const held = info ? `${info.usbVendorId.toString(16).padStart(4, '0')}:${info.usbProductId.toString(16).padStart(4, '0')}` : null;
    return { opens: { ...window.__silOpens }, held, sockets: (window.__fwSockets?.log ?? []).slice() };
  });
}

/** The status line once the flash has ended (an error, or the verdict 'Wrote …' / 'Sent …'), or null after `ms`. */
async function awaitFlashEnd(page, ms) {
  return waitUntil(async () => {
    const fl = await page.evaluate(() => ({ seen: window.__fl.seen, cut: window.__fl.cut }));
    const last = fl.seen[fl.seen.length - 1];
    return last && (last.error || /^(Wrote|Sent) /.test(last.text)) ? fl : null;
  }, ms, 200);
}

/**
 * After a flash: the store's own reconnect (a 'connected' after `since`) and
 * its firmware check's verdict, with the version that check read. Null-ish
 * (`timedOut`) when the app never reconnected by itself.
 */
export async function awaitReconnect(page, since, ms = 60_000) {
  const got = await waitUntil(async () => {
    const conn = await page.evaluate((t) => window.__fl.conn.filter((c) => c.at >= t), since);
    const connectedAt = conn.find((c) => c.c === 'connected')?.at ?? null;
    if (!connectedAt) return null;
    const v = await verdictSince(page, connectedAt);
    return v.verdict ? { ...v, connectedAt, conn } : null;
  }, ms, 300);
  if (!got) {
    const conn = await page.evaluate((t) => window.__fl.conn.filter((c) => c.at >= t), since).catch(() => []);
    return { timedOut: true, conn, ...(await storeState(page).catch(() => ({}))) };
  }
  if (got.verdict === 'ok') await waitUntil(async () => (await storeState(page)).responding, 8000, 250);
  return { ...got, ...(await storeState(page)), statusFw: await statusBarFw(page), ports: await portFacts(page) };
}

/**
 * Make sure the Firmware screen has a programming port: when it asks (several
 * ports and nothing remembered, as on a page that is not connected), choose J1
 * in the chooser, as the operator would. Returns what flash-target said first.
 */
export async function resolveTarget(page) {
  const target = page.getByTestId('flash-target');
  await target.waitFor({ timeout: 15_000 });
  const first = await text(target);
  if (/^USB /.test(first)) return first;
  await page.evaluate(() => {
    window.__silSerial.request = 'programming';
  });
  await press(page.getByTestId('choose-flash-port'));
  await target.filter({ hasText: /^USB / }).waitFor({ timeout: 5000 });
  await page.evaluate(() => {
    window.__silSerial.request = 'control';
  });
  return first;
}

/**
 * Flash with the Firmware screen: a local file (`file`: a path, or
 * {name, mimeType, buffer}) with Write to flash, or the recommended release
 * (`recommended: true`) with Install recommended. Accepts exactly the one
 * prompt it raises. `cut: {pct, how}` cuts J1 once the upload shows that
 * percentage. Returns everything the screen showed and the store's reconnect
 * (`back`, unless `reconnect: false`).
 */
export async function flash(page, desk, { file = null, recommended = false, cut = null, endMs = 180_000, reconnectMs = 60_000, reconnect = true }) {
  if (!new URL(page.url()).hash.startsWith('#/firmware')) await page.goto(`${APP_URL}#/firmware`);
  await instrument(page);
  const out = { file: file ? (typeof file === 'string' ? basename(file) : file.name) : null, recommended };
  out.targetFirst = await resolveTarget(page);
  if (file) {
    await page.getByTestId('firmware-file').setInputFiles(file);
    await page.getByTestId('firmware-source').getByText(out.file).waitFor({ timeout: 5000 });
  }
  const button = recommended ? page.getByTestId('install-recommended') : page.getByTestId('flash-firmware');
  await button.waitFor({ timeout: 15_000 });
  out.source = await text(page.getByTestId('firmware-source'));
  out.estimate = await text(page.locator('span.muted').filter({ hasText: /^about \d+s$/ }));
  out.target = await text(page.getByTestId('flash-target'));
  out.button = await text(button);
  out.buttonPrimary = ((await button.getAttribute('class')) ?? '').split(/\s+/).includes('primary');
  out.before = await portFacts(page);
  await page.evaluate((c) => {
    const fl = window.__fl;
    fl.seen = [];
    fl.cut = null;
    fl.cutAt = c;
  }, cut);
  out.started = Date.now();
  const prompts = desk.seen.length;
  desk.once('accept');
  try {
    await press(button);
    const prompt = await desk.next(prompts, 5000);
    out.confirm = prompt?.message ?? null;
  } finally {
    desk.disarm();
  }
  const fl = await awaitFlashEnd(page, endMs);
  if (!fl) {
    out.seen = await page.evaluate(() => window.__fl.seen).catch(() => []);
    out.end = null;
    out.timedOut = true;
    return out;
  }
  out.seen = fl.seen;
  out.cut = fl.cut;
  out.end = fl.seen[fl.seen.length - 1];
  // The flash is written when the screen turns to CHECKING; the held session
  // reconnects during it, and the verdict (out.end) follows the reconnect.
  out.written = fl.seen.find((x) => x.text === CHECKING) ?? null;
  out.writtenAt = (out.written ?? out.end).at;
  out.back = reconnect ? await awaitReconnect(page, out.writtenAt, reconnectMs) : null;
  out.after = await portFacts(page);
  return out;
}

/**
 * Leave the bench on BENCH_IMAGE, verified by reading the version back on a
 * fresh connect on the control port. `live` pages are closed first. Flashes
 * the bench image over J1 (twice at most) only when the board reports
 * anything else. `onBench(page)`, once the bench answers its own version,
 * runs on that page; its note joins the rest. Throws when the bench is not back.
 */
export async function ensureBench(live = [], { onBench = null } = {}) {
  for (const s of live) {
    if (!s) continue;
    await disableMotion(s.page);
    await s.browser.close().catch(() => {});
  }
  const bench = imageFacts(BENCH_IMAGE);
  const session = await openPage();
  const { page, desk } = session;
  const notes = [];
  try {
    await instrument(page);
    const settled = async (restored) => {
      if (onBench) {
        try {
          notes.push(await onBench(page));
        } catch (err) {
          notes.push(`after: ${msg(err)}`);
        }
      }
      return { restored, notes };
    };
    let v = await connectQuiet(page);
    notes.push(`read back: ${v.verdict}, fw ${v.readFw ?? v.fw}`);
    if (v.verdict === 'ok' && (v.readFw ?? v.fw) === BENCH_FW) return await settled(false);
    if (!bench) throw new Error(`the bench runs ${v.readFw} (${v.verdict}) and ${BENCH_IMAGE} is missing`);
    for (let attempt = 1; attempt <= 2; attempt++) {
      const r = await flash(page, desk, { file: BENCH_IMAGE });
      notes.push(`flash ${attempt}: ${r.end ? r.end.text : 'did not end'}`);
      let back = r.back;
      if (!back || back.timedOut || back.verdict !== 'ok') {
        if ((await storeState(page)).connection !== 'connected') back = await connectQuiet(page);
      }
      const fw = back?.readFw ?? back?.fw;
      if (back && back.verdict === 'ok' && fw === BENCH_FW) {
        notes.push(`back on ${BENCH_FW}`);
        return await settled(true);
      }
      v = back ?? v;
    }
    throw new Error(`the bench could not be put back on ${BENCH_FW} (${notes.join('; ')})`);
  } finally {
    await disableMotion(page);
    await session.browser.close().catch(() => {});
  }
}
