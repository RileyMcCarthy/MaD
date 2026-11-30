/* global window, document, WebSocket, DOMException, MutationObserver, performance, setTimeout, process, URL */
/**
 * Helpers for HIL-FLASH (e2e/hil/flash.mjs): flashing the real machine
 * through the Firmware screen, watching every status line it shows, cutting
 * the link part-way through an upload, and putting the bench image back.
 *
 * The bench: a P2-EVAL whose own USB (FT231X) carries the protocol and the
 * boot ROM's serial loader, bridged by tools/hw-ws-bridge.mjs to the fake
 * `navigator.serial` of e2e/fixtures.mjs. Opening the port pulses DTR, which
 * resets the P2, so every connect boots whatever is in flash.
 */
import { Buffer } from 'node:buffer';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { newSilPage, press, APP_URL } from '../fixtures.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CODEC = join(HERE, '..', '..', 'src', 'protocol', 'generated', 'protoemb.ts');
const ARTIFACTS = join(HERE, '..', 'artifacts');

/** Where the bench's images are (E2E_HIL_FW_DIR); hil-run.sh's scratchpad by default. */
export const FW_DIR =
  process.env.E2E_HIL_FW_DIR ||
  '/private/tmp/claude-501/-Users-rileymccarthy-Documents-MaD/9988a556-331c-4a2f-9b81-95aced3f68fb/scratchpad/fw';
/** The firmware the bench runs (and reports as its version), as the runner's preflight checks it. */
export const BENCH_FW = process.env.E2E_HIL_FIRMWARE || 'hil-7de1132';
/** The bench's own image: what every HIL-FLASH scenario leaves in flash. */
export const BENCH_IMAGE = process.env.E2E_HIL_BENCH_IMAGE || join(FW_DIR, `${BENCH_FW}.bin`);
/** firmware-v0.14's P2Eval build (`-release.bin`): from before the device_info handshake. */
export const OLD_IMAGE = process.env.E2E_HIL_OLD_IMAGE || join(FW_DIR, 'v0.14-release.bin');

/** The protocol this app speaks, from the generated codec the dev server serves. */
export const APP_PROTOCOL = (() => {
  try {
    const m = readFileSync(CODEC, 'utf8').match(/^export const PROTOCOL_VERSION = (\d+);$/m);
    return m ? Number(m[1]) : NaN;
  } catch {
    return NaN;
  }
})();

/** The loader's baud (src/firmware/webSerialTransport.ts LOADER_BAUD_RATE). */
const LOADER_BAUD = 2_000_000;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const msg = (err) => (err instanceof Error ? err.message : String(err));
export const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

export function assert(cond, text) {
  if (!cond) throw new Error(text);
}

/** A locator's text, whitespace folded; '' when it is not there. */
export async function text(locator) {
  if ((await locator.count()) === 0) return '';
  return oneLine(await locator.first().textContent({ timeout: 2000 }).catch(() => ''));
}

/** Poll `fn` until it returns something truthy, or null after `ms`. */
export async function waitUntil(fn, ms, every = 100) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await fn();
    if (got) return got;
    if (Date.now() > end) return null;
    await sleep(every);
  }
}

/** Size and digest of an image on disk, or null when it is missing. */
export function imageFacts(path) {
  if (!existsSync(path)) return null;
  const body = readFileSync(path);
  return { path, name: basename(path), size: body.length, sha256: createHash('sha256').update(body).digest('hex') };
}

/**
 * A real PNG of about `bytes` (random RGB noise does not compress), the kind
 * of file an operator picks by mistake.
 */
export function pngOfAbout(bytes = 20_000) {
  const side = Math.round(Math.sqrt(bytes / 3));
  const stride = 1 + side * 3;
  const raw = Buffer.alloc(side * stride);
  for (let y = 0; y < side; y++) randomBytes(side * 3).copy(raw, y * stride + 1);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(side, 0);
  ihdr.writeUInt32BE(side, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The 'about Ns' beside Write to flash for a file of `size` bytes (Firmware.tsx:421, image.ts). */
export function expectedAboutS(size) {
  const upload = ((size * 3 + Math.ceil(size / 128) * 3) * 10) / LOADER_BAUD;
  const write = Math.ceil(2000 + (size / 1024) * 10) / 1000;
  return Number((upload + write).toFixed(0));
}

/** The 'Writing flash… about Ns' for a flash image of `imageBytes` (image.ts flashWriteMs, Firmware.tsx:437). */
export function expectedWriteS(imageBytes) {
  return Math.ceil(Math.ceil(2000 + (imageBytes / 1024) * 10) / 1000);
}

/** Keep a JSON record next to the runner's artifacts. */
export function keepArtifact(name, data) {
  try {
    mkdirSync(ARTIFACTS, { recursive: true });
    const file = join(ARTIFACTS, `${name.replace(/[^a-z0-9_.-]/gi, '_')}.json`);
    writeFileSync(file, JSON.stringify(data, null, 1));
    return file;
  } catch {
    return null;
  }
}

// ── The page ────────────────────────────────────────────────────────────────

/**
 * Every confirm the page raises goes through here. The default answer is
 * DISMISS: only `once('accept')` lets exactly the next prompt through, so a
 * prompt nobody expected can never start a flash.
 */
function dialogDesk(page) {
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
 * Serve `image` as the recommended release for this app's protocol, the way
 * the dev server with MAD_FIRMWARE_RELEASE=off and public/firmware/ would
 * (the behaviour's own recipe), without touching the dev server.
 */
async function serveRecommended(page, image, version) {
  const body = readFileSync(image.path);
  const assetName = `MaD-Firmware-${version}-P2Eval.bin`;
  const path = `firmware/${assetName}`;
  const board = { assetName, size: body.length, sha256: image.sha256, path };
  const entry = {
    boards: { P2Eval: board },
    tag: `firmware-v${version}`,
    version,
    ...board,
    publishedAt: new Date().toISOString(),
    htmlUrl: 'https://github.com/RileyMcCarthy/MaD/releases',
    protocolVersion: APP_PROTOCOL,
  };
  const served = { manifest: 0, image: 0 };
  await page.route(/\/firmware\/manifest\.json(\?|$)/, (route) => {
    served.manifest += 1;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ releases: [entry] }) });
  });
  await page.route(
    (url) => url.pathname.endsWith(`/${path}`),
    (route) => {
      served.image += 1;
      return route.fulfill({ status: 200, contentType: 'application/octet-stream', body });
    },
  );
  return { entry, served };
}

/** A fresh page on the bridge, every prompt answered by its desk, the bench image served as the recommended release. */
export async function openPage() {
  const session = await newSilPage();
  const desk = dialogDesk(session.page);
  const bench = imageFacts(BENCH_IMAGE);
  const release = bench ? await serveRecommended(session.page, bench, BENCH_FW) : null;
  return { ...session, desk, release };
}

/**
 * Watch the page: every flash-status line (with its time and error class),
 * every change of the store's connection, and the link cut (`__fl.cutAt`)
 * that fires the moment the upload reaches a percentage. Idempotent.
 *
 *   'unplug'  as Chrome does when the USB device goes: the port's streams
 *             error with NetworkError ("The device has been lost.") and
 *             `disconnect` fires. The fake's socket to the bridge closes,
 *             which closes the real port.
 *   'silent'  what stopping the bridge does (the behaviour's recipe): the
 *             socket closes and the port's writes go nowhere without error,
 *             as a USB adapter whose header has come off J1 takes them.
 */
export async function instrument(page) {
  // The store is imported from the app's own origin: a page still at about:blank has none.
  if (!page.url().startsWith(new URL(APP_URL).origin)) await page.goto(`${APP_URL}#/connect`);
  await page.evaluate(async () => {
    if (window.__fl) return;
    const { useStore } = await import('/src/store/useStore.ts');
    const fl = { seen: [], conn: [], cutAt: null, cut: null };
    window.__fl = fl;
    const cutLink = (how) => {
      const ws = window.__silCurrentWs;
      if (!ws) return 'no socket';
      if (how === 'unplug') {
        // Writes reach send() and fail there, as a lost device's writable does.
        Object.defineProperty(ws, 'readyState', { configurable: true, get: () => WebSocket.OPEN });
        ws.send = () => {
          throw new DOMException('The device has been lost.', 'NetworkError');
        };
        window.__silDropLink();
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

/** What the store says now. */
export function storeState(page) {
  return page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const s = useStore.getState();
    return {
      connection: s.connection,
      responding: s.responding,
      fw: s.firmwareVersion,
      compat: s.firmwareCompat?.kind ?? null,
      protocol: s.deviceProtocol,
      motion: s.machineState ? s.machineState.motionEnabled : null,
      testRunning: s.machineState ? s.machineState.testRunning : null,
      hasConfig: s.config !== null,
    };
  });
}

/** The app log since epoch-ms `t` (main thread and worker merged). */
export async function logSince(page, t) {
  const entries = await page.evaluate(() => globalThis.__madLog?.snapshot()?.entries ?? []).catch(() => []);
  return entries.filter((e) => e.t >= t);
}

/** `fw X` in the status bar, or null. */
export async function statusBarFw(page) {
  // The label span alone ("Connected · USB 0403:6015 · fw X"): the badges after it run into its text.
  const label = await text(page.locator('.statusbar > span.muted').first());
  const m = /· fw (\S+)$/.exec(label);
  return m ? m[1] : null;
}

/**
 * The verdict of the newest connection since `since` (epoch ms): the store's
 * own 'firmware-compat' entry, which carries the version that very check
 * read (null when it read none), plus the store now.
 */
export async function verdictSince(page, since) {
  const entries = await logSince(page, since);
  const hit = entries.filter((e) => e.cat === 'store' && e.tag === 'firmware-compat').pop() ?? null;
  const st = await storeState(page);
  return {
    verdict: hit ? (hit.data?.verdict ?? null) : null,
    readFw: hit ? (hit.data?.firmware ?? null) : null,
    deviceProtocol: hit ? (hit.data?.deviceProtocol ?? null) : null,
    at: hit ? hit.t : null,
    ...st,
  };
}

/**
 * Connect from the Connect screen and wait for the firmware check's verdict
 * only: firmware this app cannot read never lights Responding, so
 * fixtures' connectToSil would wait for it in vain.
 */
export async function connectQuiet(page, { verdictMs = 45_000 } = {}) {
  const since = Date.now();
  await page.goto(`${APP_URL}#/connect`);
  await press(page.getByTestId('connect-device'));
  await page.locator('.dot.connected').waitFor({ timeout: 15_000 });
  const got = await waitUntil(async () => {
    const v = await verdictSince(page, since);
    return v.verdict ? v : null;
  }, verdictMs, 300);
  const v = got ?? (await verdictSince(page, since));
  if (v.verdict === 'ok') {
    await waitUntil(async () => (await storeState(page)).responding, 8000, 250);
    return { ...v, ...(await storeState(page)) };
  }
  return v;
}

/** Motion off through the store (never refused, whatever the firmware). Best effort. */
export async function disableMotion(page) {
  try {
    if (!page || page.isClosed()) return;
    await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      if (useStore.getState().connection === 'connected') await useStore.getState().setMotionEnabled(false);
    });
  } catch {
    /* the page is going or gone */
  }
}

/**
 * One frame straight onto the bridge socket, encoded by the protocol's own
 * WASM client, and its ACK/NACK. For a state the app refuses to command,
 * which other hardware reaches by itself.
 */
export async function rawWrite(page, cmd, payload, timeoutMs = 3000) {
  return page.evaluate(
    async ({ cmd: name, payload: data, timeoutMs: wait }) => {
      const wasm = await import('/src/wasm/protoemb_runtime.js');
      if (!window.__flWasmReady) {
        const { default: wasmUrl } = await import('/src/wasm/protoemb_runtime_bg.wasm?url');
        await wasm.default({ module_or_path: wasmUrl });
        window.__flWasmReady = true;
      }
      const codec = await import('/src/protocol/generated/protoemb.ts');
      const ws = window.__silCurrentWs;
      if (!ws || ws.readyState !== WebSocket.OPEN) throw new Error('the bridge socket is not open');
      const client = new wasm.WasmClient(wait);
      client.write(codec[name], Uint8Array.from(data));
      client.poll();
      const bytes = client.take_outgoing();
      let reply = null;
      const t0 = performance.now();
      const onMsg = (e) => {
        if (typeof e.data === 'string' || reply) return;
        client.feed_bytes(new Uint8Array(e.data));
        for (const ev of client.poll()) {
          if ((ev.event === 'ack' || ev.event === 'nack') && ev.command === codec[name]) reply = ev.event;
        }
      };
      ws.addEventListener('message', onMsg);
      ws.send(bytes);
      while (!reply && performance.now() - t0 < wait) await new Promise((r) => setTimeout(r, 5));
      ws.removeEventListener('message', onMsg);
      try {
        client.free();
      } catch {
        /* freed */
      }
      return { reply: reply ?? 'none', bytes: bytes.length, ms: Math.round(performance.now() - t0) };
    },
    { cmd, payload, timeoutMs },
  );
}

// ── A flash, end to end ────────────────────────────────────────────────────

/** The status line once the flash has ended (an error, or 'Wrote …'), or null after `ms`. */
async function awaitFlashEnd(page, ms) {
  return waitUntil(async () => {
    const fl = await page.evaluate(() => ({ seen: window.__fl.seen, cut: window.__fl.cut }));
    const last = fl.seen[fl.seen.length - 1];
    return last && (last.error || /^Wrote /.test(last.text)) ? fl : null;
  }, ms, 200);
}

/**
 * After a flash: the store's own reconnect (a 'connected' after `since`) and
 * its firmware check's verdict, with the version that check read.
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
  if (got.verdict === 'ok') {
    await waitUntil(async () => (await storeState(page)).responding, 8000, 250);
  }
  // `fw` is the version the reconnect's own check read (null when the new
  // firmware never answered device_info): the store keeps the previous
  // firmware's version across a silent one, kept apart as `storeFw`.
  const st = await storeState(page);
  return { ...got, ...st, fw: got.readFw, storeFw: st.fw, statusFw: await statusBarFw(page) };
}

/**
 * Flash with the Firmware screen: a local file (`file`: a path, or
 * {name, mimeType, buffer}) with Write to flash, or the recommended release
 * (`recommended: true`) with Install recommended. Accepts exactly the one
 * prompt it raises. `cut: {pct, how}` cuts the link once the upload shows
 * that percentage (see `instrument`). Returns everything the screen showed:
 * the source row, the time estimate, the port, the prompt, each status line,
 * the cut, the end, and the store's reconnect with the version it read.
 */
export async function flash(page, desk, { file = null, recommended = false, cut = null, endMs = 180_000, reconnectMs = 60_000 }) {
  await page.goto(`${APP_URL}#/firmware`);
  await instrument(page);
  const out = { file: file ? (typeof file === 'string' ? basename(file) : file.name) : null, recommended };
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
    const seen = await page.evaluate(() => window.__fl.seen).catch(() => []);
    out.seen = seen;
    out.end = null;
    out.timedOut = true;
    return out;
  }
  out.seen = fl.seen;
  out.cut = fl.cut;
  out.end = fl.seen[fl.seen.length - 1];
  out.back = await awaitReconnect(page, out.end.at, reconnectMs);
  return out;
}

/** The status lines of a flash, folded: 'Uploading… N%' runs become one 'Uploading… a%..b%'. */
export function phases(seen) {
  const out = [];
  for (const s of seen ?? []) {
    const m = /^Uploading… (\d+)%$/.exec(s.text);
    const last = out[out.length - 1];
    if (m && last?.upload) {
      last.to = Number(m[1]);
      last.n += 1;
    } else if (m) {
      out.push({ upload: true, from: Number(m[1]), to: Number(m[1]), n: 1 });
    } else {
      out.push({ text: s.text, error: s.error });
    }
  }
  return out.map((p) => (p.upload ? `Uploading… ${p.from}%..${p.to}% (${p.n} steps)` : `${p.error ? '[error] ' : ''}${p.text}`));
}

// ── The bench back on its image ────────────────────────────────────────────

/**
 * Leave the bench on BENCH_IMAGE, verified by reading the version back on a
 * fresh connect. `live` pages are closed first (one connection at a time).
 * Flashes the bench image (twice at most) only when the board reports
 * anything else. `onBench(page)`, once the bench answers its own version,
 * runs on that page (the profile check); its note joins the rest. Returns
 * what it did; throws when the bench is not back.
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
    notes.push(`read back: ${v.verdict}, fw ${v.readFw}`);
    if (v.verdict === 'ok' && v.readFw === BENCH_FW) return await settled(false);
    if (!bench) throw new Error(`the bench runs ${v.readFw} (${v.verdict}) and ${BENCH_IMAGE} is missing`);
    for (let attempt = 1; attempt <= 2; attempt++) {
      const r = await flash(page, desk, { file: BENCH_IMAGE });
      notes.push(`flash ${attempt}: ${r.end ? r.end.text : 'did not end'}`);
      let back = r.back;
      if (!back || back.timedOut || back.verdict !== 'ok') {
        if ((await storeState(page)).connection !== 'connected') back = await connectQuiet(page);
      }
      if (back && back.verdict === 'ok' && back.readFw === BENCH_FW) {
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

/**
 * The machine's saved profile, read fresh: the store keeps the last
 * configuration across reconnects and reflashes, so it is cleared before
 * 'Read from device'. Writes `want` back when any field differs.
 */
export async function checkProfile(page, want, { readProfile, writeProfile, profileDiff }) {
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    useStore.setState({ config: null });
  });
  const now = await readProfile(page);
  if (!now) return { read: false, off: [], restored: false };
  const off = profileDiff(want, now);
  if (!off.length) return { read: true, off, restored: false, now };
  await writeProfile(page, want);
  return { read: true, off: off.map((k) => `${k} ${now[k]} (bench ${want[k]})`), restored: true, now };
}
