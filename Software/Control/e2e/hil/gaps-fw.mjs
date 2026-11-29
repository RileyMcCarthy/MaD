/* global window, document, performance, localStorage, setInterval, clearInterval, fetch, console, URL */
/**
 * HIL-GAPS-FW: the Firmware screen's flasher on the real bench, each
 * behaviour's whole claim re-run here with real button presses (the board-free
 * FW1-FW11 scenarios in run-all.mjs assert only part of each, against an
 * in-page fake ROM). See e2e/hil/behaviours.json.
 *
 *   HIL-GAPS-FW         with a live session: rejected files, a declined     HIL-FW-05, -03, -09
 *                       confirm, a boot ROM that never hears the probe
 *   HIL-GAPS-FW-UI      the programming port (one, several, none, only     HIL-FW-08, -12
 *                       the held one, getPorts refused) and no board choice
 *   HIL-GAPS-FW-WRITE   Install recommended (tampered, truncated, then     HIL-FW-07, -04, -11
 *                       written) and a local-file write
 *
 * The bench (main's two ports, verify, don't assume): the app's session is on
 * the control port (the bench FTDI, 0403:6001), which has no reset line;
 * firmware goes over the programming port J1 (the P2-EVAL's FT231X,
 * 0403:6015), whose every open resets the P2 into its boot ROM. The Firmware
 * screen programs J1, never the port the session holds, stops the session
 * first and reconnects it to the control port 1.5 s after
 * (flashWithSession.ts).
 *
 * Every page carries the J1 tap (fw-tap.mjs): the DTR resets, the opens and
 * closes and the loader stream on J1 are recorded. HIL-GAPS-FW-WRITE writes
 * for real, and only ever the bench's own image (E2E_HIL_FIRMWARE), so the
 * flash ends as it began; the recorded stream is held to loadp2's own for the
 * same image, byte for byte, and the bench is read back on a fresh connect
 * at the end. HIL-GAPS-FW's deaf ROM drops the probe ('deaf'), so nothing is
 * written. HIL-GAPS-FW-UI never opens J1. Nothing here enables motion or
 * changes the machine's profile.
 */
import { Buffer } from 'node:buffer';
import { connectToSil, press, awaitResponding, waitPageTime, APP_URL, DEVICE_WAIT_MS } from '../fixtures.mjs';
import {
  assert,
  msg,
  claim,
  abandon,
  verdictOf,
  openFirmware,
  setTapMode,
  clearLoader,
  loaderSent,
  fwVersion,
  setFile,
  text,
  waitUntil,
  assertLive,
  liveFor,
  startLiveWatch,
  readLiveWatch,
  logEntries,
  appProtocol,
  benchImage,
  checkReferenceAgainstGolden,
  assertLoaderStream,
  EMPTY_FILE,
  NO_RESPONSE_STATUS,
  tooBig,
  confirmText,
} from './gaps-fw-lib.mjs';
import {
  J1_LABEL,
  J1_IDS,
  NO_PORT,
  SEVERAL_PORTS,
  CONTROL_ONLY,
  rewroteSame,
  j1Page,
  portTap,
  heldPort,
  routeRelease,
  startLockWatch,
  readLockWatch,
} from './fw-tap.mjs';
import { ensureBench } from './fw-flash-lib.mjs';

/** src/firmware/flashWithSession.ts: the wait before the session reconnects. */
const RECONNECT_SETTLE_MS = 1500;
const FLASH_PREF = 'mad.flashPort';
const CONTROL = '0403:6001';

/** src/firmware/image.ts flashWriteMs, for the report only. */
const flashWriteMs = (bytes) => Math.ceil(2000 + (bytes / 1024) * 10);

const readPref = (page) => page.evaluate((key) => localStorage.getItem(key), FLASH_PREF);

/**
 * Record every change of the flash status (text and class) from now on;
 * `awaitFinalStatus` waits for the first error or verdict ('Wrote …' / 'Sent …') after a change.
 */
const startStatusLog = (page) =>
  page.evaluate(() => {
    const read = () => {
      const el = document.querySelector('[data-testid="flash-status"]');
      return el ? { cls: el.className, text: (el.textContent ?? '').trim() } : { cls: null, text: null };
    };
    clearInterval(window.__fwStatusTimer);
    const first = read();
    const log = [{ ...first, t: performance.now() }];
    let last = JSON.stringify(first);
    window.__fwStatus = log;
    window.__fwStatusTimer = setInterval(() => {
      const now = read();
      const key = JSON.stringify(now);
      if (key !== last) {
        last = key;
        log.push({ ...now, t: performance.now() });
      }
    }, 10);
  });

const isFinal = (e) => e.text !== null && ((e.cls ?? '').split(/\s+/).includes('error') || /^(Wrote|Sent) /.test(e.text));

async function awaitFinalStatus(page, timeoutMs) {
  const started = Date.now();
  let log = [];
  for (;;) {
    log = await page.evaluate(() => window.__fwStatus.slice());
    const final = log.slice(1).find(isFinal);
    if (final) {
      await page.evaluate(() => clearInterval(window.__fwStatusTimer));
      return { final, log };
    }
    if (Date.now() - started > timeoutMs) {
      const seen = [...new Set(log.map((e) => (e.text ?? '(none)').replace(/\d+%/, 'N%')))];
      throw new Error(`no flash outcome within ${timeoutMs} ms; the status went ${JSON.stringify(seen)}`);
    }
    await waitPageTime(page, 100);
  }
}

/** The distinct phases a status log went through, for the report. */
const phases = (log) => [...new Set(log.map((e) => (e.text ?? '(none)').replace(/\d+%/, 'N%').replace(/about \d+s\..*/, 'about Ns')))];

const classes = async (locator) => ((await locator.getAttribute('class')) ?? '').split(/\s+/);

/** After a flash: the session back on the control port, Responding, and its version. */
async function awaitSessionBack(page) {
  const errorAt = Date.now();
  try {
    await page.locator('.dot.connected').waitFor({ timeout: RECONNECT_SETTLE_MS + DEVICE_WAIT_MS });
    await awaitResponding(page);
    return { fw: await fwVersion(page), held: await heldPort(page), backMs: Date.now() - errorAt };
  } catch (err) {
    return { error: msg(err), held: await heldPort(page).catch(() => null), backMs: Date.now() - errorAt };
  }
}

// ── HIL-GAPS-FW: with a live session ────────────────────────────────────────

async function sessionFlows(H) {
  const ID = 'HIL-GAPS-FW';
  const v = H.verdicts(ID);
  const c05 = claim('HIL-FW-05');
  const c03 = claim('HIL-FW-03');
  const c09 = claim('HIL-FW-09');
  let session = null;
  try {
    const want = H.machine().firmware;
    const image = benchImage(want);
    session = await j1Page(ID);
    const { page, dialogs, errors } = session;
    await connectToSil(page);
    await openFirmware(page, `${ID}: firmware screen`);
    await page.getByTestId('flash-target').filter({ hasText: J1_LABEL }).waitFor({ timeout: DEVICE_WAIT_MS });
    const installed = await fwVersion(page);
    assert(installed === want, `the bench runs ${installed}, the run expects ${want}`);
    const button = page.getByTestId('flash-firmware');
    const fileError = page.getByTestId('file-error');
    const source = page.getByTestId('firmware-source');
    const estimate = page.locator('span.muted', { hasText: /^about \d+s$/ });

    // ── HIL-FW-05: implausible files are refused before the chip is touched ──
    const t0 = await portTap(page);
    await c05.step('a 614,400-byte file', async () => {
      await setFile(page, 'big.bin', Buffer.alloc(614_400));
      await fileError.waitFor({ timeout: 5000 });
      const said = await text(fileError);
      assert(said === tooBig(614_400), `file-error reads ${JSON.stringify(said)}`);
      assert(await button.isDisabled(), 'Write to flash is enabled for it');
      assert((await estimate.count()) === 0, 'the "about Ns" estimate is shown for it');
      return `"${said}", Write to flash disabled, no time estimate`;
    });
    await c05.step('an empty file', async () => {
      await setFile(page, 'empty.bin', Buffer.alloc(0));
      await fileError.filter({ hasText: /empty/ }).waitFor({ timeout: 5000 });
      const said = await text(fileError);
      assert(said === EMPTY_FILE, `file-error reads ${JSON.stringify(said)}`);
      assert(await button.isDisabled(), 'Write to flash is enabled for it');
      assert((await estimate.count()) === 0, 'the "about Ns" estimate is shown for it');
      return `"${said}", Write to flash disabled`;
    });
    await c05.step('the board untouched', async () => {
      const t1 = await portTap(page);
      assert(t1.opens === t0.opens && t1.dtrChanges === t0.dtrChanges, `J1 was opened ${t1.opens - t0.opens} times, DTR changed ${t1.dtrChanges - t0.dtrChanges} times (a reset)`);
      assert(t1.loaderChunks === t0.loaderChunks, 'the boot ROM was spoken to');
      assert(t1.controlCloses === t0.controlCloses && t1.controlOpens === t0.controlOpens, 'the session was closed or reopened');
      assert((await page.locator('.dot.connected').count()) === 1, 'the session dropped');
      const live = await assertLive(page, 'after the two refusals');
      const now = await fwVersion(page);
      assert(now === installed, `the Installed row reads ${now}, was ${installed}`);
      return `J1 never opened (no reset), no DTR change, nothing to the ROM, the session never closed; ${live.ticks} new samples in 2 s (longest gap ${live.maxGap} ms), fw ${now}`;
    });
    await c05.step('an extensionless 64-byte file', async () => {
      await setFile(page, 'program', Buffer.alloc(64));
      await source.filter({ hasText: '64 bytes' }).waitFor({ timeout: 5000 });
      assert((await fileError.count()) === 0, `refused: ${await text(fileError)}`);
      assert(await button.isEnabled(), 'Write to flash is disabled for it');
      const src = await text(source);
      assert(src.includes('program') && src.includes('64 bytes'), `firmware-source reads ${JSON.stringify(src)}`);
      return `accepted ("${src}"), Write to flash enabled (not pressed)`;
    });
    c05.done = true;

    // ── HIL-FW-03: declining the confirm programs nothing ──
    await c03.step('declining the confirmation', async () => {
      await setFile(page, image.name, image.bytes);
      await source.filter({ hasText: image.name }).waitFor({ timeout: 5000 });
      assert(await button.isEnabled(), 'Write to flash is disabled for the bench image');
      const before = await portTap(page);
      dialogs.policy = 'dismiss';
      dialogs.messages.length = 0;
      await startLiveWatch(page);
      await press(button);
      await waitUntil(page, async () => dialogs.messages.length > 0, 5000, 'pressing Write to flash asked nothing');
      await waitPageTime(page, 2000);
      const live = await readLiveWatch(page);
      const after = await portTap(page);
      const asked = dialogs.messages[0];
      assert(asked === confirmText(image.name), `the confirmation read ${JSON.stringify(asked)}`);
      assert(dialogs.messages.length === 1, `${dialogs.messages.length} confirmations`);
      const status = page.getByTestId('flash-status');
      assert((await status.count()) === 0, `a flash status shows: ${JSON.stringify(await text(status))}`);
      const label = await text(button);
      assert(label === 'Write to flash' && (await button.isEnabled()), `the button reads ${JSON.stringify(label)}, enabled ${await button.isEnabled()}`);
      assert((await page.locator('.dot.connected').count()) === 1, 'the session dropped');
      assert(after.opens === before.opens && after.dtrChanges === before.dtrChanges, `J1 was opened ${after.opens - before.opens} times (a reset)`);
      assert(after.controlCloses === before.controlCloses, 'the session was closed');
      assert(after.loaderChunks === before.loaderChunks, 'bytes were sent to the boot ROM');
      assert(live.ticks >= 5 && live.maxGap < 500, `the live stream had ${live.ticks} new samples over ${live.spanMs} ms, longest gap ${live.maxGap} ms`);
      const now = await fwVersion(page);
      assert(now === installed, `the Installed row reads ${now}, was ${installed}`);
      return (
        `asked ${JSON.stringify(asked.split('\n')[0])}, dismissed; 2 s on: no status (idle), button "Write to flash" enabled, ` +
        `connected, J1 never opened (no reset), nothing to the ROM, ${live.ticks} new samples over ${live.spanMs} ms ` +
        `(longest gap ${live.maxGap} ms), fw ${now}`
      );
    });
    c03.done = true;

    // ── HIL-FW-09: a boot ROM that never hears the probe ──
    await c09.step('the ROM never hears the probe', async () => {
      await setFile(page, image.name, image.bytes);
      await source.filter({ hasText: image.name }).waitFor({ timeout: 5000 });
      await clearLoader(page);
      const before = await portTap(page);
      await setTapMode(page, 'deaf');
      await startStatusLog(page);
      dialogs.policy = 'accept';
      dialogs.messages.length = 0;
      let outcome;
      try {
        await press(button);
        outcome = await awaitFinalStatus(page, 45_000);
      } finally {
        dialogs.policy = 'dismiss';
      }
      const status = page.getByTestId('flash-status');
      const cls = await classes(status);
      const mid = await portTap(page);
      const back = await awaitSessionBack(page);
      await setTapMode(page, 'forward');
      const after = await portTap(page);
      const replies = (await logEntries(page, 'flash', 'detect-reply')).map((e) => e.data?.bytes ?? 0);
      assert(outcome.final.text === NO_RESPONSE_STATUS, `flash-status reads ${JSON.stringify(outcome.final.text)}`);
      assert(cls.includes('error'), `flash-status class is ${JSON.stringify(cls.join(' '))}, not error`);
      assert(dialogs.messages.length === 1 && dialogs.messages[0] === confirmText(image.name), `confirmations: ${JSON.stringify(dialogs.messages)}`);
      assert(mid.opens - before.opens === 1 && mid.dtrEdges - before.dtrEdges >= 1, `J1 opened ${mid.opens - before.opens} times, ${mid.dtrEdges - before.dtrEdges} DTR reset pulse(s)`);
      assert(mid.probes === 5 && !mid.hexSent && mid.forwarded === before.forwarded, `probes ${mid.probes}, download ${mid.hexSent}, forwarded ${mid.forwarded - before.forwarded}`);
      assert(!back.error, `the session did not come back: ${back.error}`);
      assert(back.held === CONTROL, `the session came back on ${back.held}, not the control port ${CONTROL}`);
      assert(after.requestPort === before.requestPort, `the reconnect asked for a port ${after.requestPort - before.requestPort} times (a chooser)`);
      assert(after.controlOpens === before.controlOpens + 1 && after.opens === mid.opens, `after the error the control port was opened ${after.controlOpens - before.controlOpens} times, J1 ${after.opens - mid.opens} more`);
      const live = await assertLive(page, 'after the reconnect');
      assert(back.fw === installed, `the Installed row reads ${back.fw}, was ${installed}`);
      assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      return (
        `"${outcome.final.text.slice(0, 45)}…" (exact, class error) after J1's open and ${mid.dtrEdges - before.dtrEdges} DTR reset pulse(s) ` +
        `and 5 unheard probes (the P2 sent ${JSON.stringify(replies)} bytes back); the session came back on the control port ` +
        `${CONTROL} ${back.backMs} ms after the error, no chooser, J1 not reopened, ${live.ticks} new samples in 2 s, fw ${back.fw}, no page errors`
      );
    });
    c09.done = true;
  } catch (err) {
    abandon([c05, c03, c09], err);
  } finally {
    if (session) await setTapMode(session.page, 'forward').catch(() => {});
    await session?.browser.close().catch(() => {});
  }
  verdictOf(v, c05);
  verdictOf(v, c03);
  verdictOf(v, c09);
  v.settle();
}

// ── HIL-GAPS-FW-UI: the programming port and the board choice ─────────────

async function portNeverGuessed(c) {
  const target = (page) => page.getByTestId('flash-target');
  const choose = (page) => page.getByTestId('choose-flash-port');
  const write = (page) => page.getByTestId('flash-firmware');
  const withFile = async (page) => {
    await setFile(page, 'program', Buffer.alloc(64));
    await page.getByTestId('firmware-source').filter({ hasText: '64 bytes' }).waitFor({ timeout: 5000 });
    assert((await page.getByTestId('file-error').count()) === 0, 'the 64-byte file was refused');
  };
  const run = async (label, opts, fn) => {
    const s = await j1Page(label, opts);
    try {
      return await fn(s);
    } finally {
      await s.browser.close().catch(() => {});
    }
  };

  // Connected on the control port: J1 is the one port that is not held.
  await run('HIL-FW-08 one', {}, async ({ page }) => {
    await connectToSil(page);
    await openFirmware(page, 'HIL-GAPS-FW-UI: one port not held');
    await c.step('one port that is not the held one', async () => {
      await target(page).filter({ hasText: J1_LABEL }).waitFor({ timeout: DEVICE_WAIT_MS });
      const label = await text(target(page));
      assert(label === J1_LABEL, `flash-target reads ${JSON.stringify(label)}`);
      assert((await text(choose(page))) === 'Change', `the port button reads ${JSON.stringify(await text(choose(page)))}`);
      assert((await readPref(page)) === null, 'a flash port was remembered before any choice');
      assert((await heldPort(page)) === CONTROL, `the session holds ${await heldPort(page)}`);
      const t = await portTap(page);
      assert(t.opens === 0 && t.dtrChanges === 0, 'J1 was opened just to show the screen');
      return `connected on ${CONTROL}: "${label}" (J1), "Change" offered, J1 never opened`;
    });
  });

  // Never connected, both ports granted: two candidates and nothing remembered.
  await run('HIL-FW-08 several', {}, async ({ page }) => {
    await openFirmware(page, 'HIL-GAPS-FW-UI: two ports, none held');
    await c.step('two ports not held, nothing remembered', async () => {
      await target(page).filter({ hasText: SEVERAL_PORTS }).waitFor({ timeout: DEVICE_WAIT_MS });
      assert((await classes(target(page))).includes('error'), 'the ambiguous target is not marked as an error');
      assert((await text(choose(page))) === 'Choose port', `the port button reads ${JSON.stringify(await text(choose(page)))}`);
      await withFile(page);
      assert(await write(page).isDisabled(), 'Write to flash is enabled with two candidate ports');
      return `"${SEVERAL_PORTS}" (error style), Write to flash disabled with a valid file chosen`;
    });
    await c.step('an explicit choice, remembered across reloads', async () => {
      const before = await portTap(page);
      await page.evaluate(() => {
        window.__silSerial.request = 'programming';
      });
      await press(choose(page));
      await target(page).filter({ hasText: J1_LABEL }).waitFor({ timeout: 5000 });
      const pref = JSON.parse((await readPref(page)) ?? 'null');
      const after = await portTap(page);
      assert(after.requestPort === before.requestPort + 1, 'the chooser was not asked');
      assert(after.opens === 0, 'choosing the port opened it');
      assert(pref && pref.vendorId === J1_IDS.vendorId && pref.productId === J1_IDS.productId, `${FLASH_PREF} is ${JSON.stringify(pref)}`);
      assert(await write(page).isEnabled(), 'Write to flash stayed disabled once a port was chosen');
      await page.reload();
      await target(page).filter({ hasText: J1_LABEL }).waitFor({ timeout: DEVICE_WAIT_MS });
      const connected = await page.locator('.dot.connected').count();
      // It is the remembered choice that resolves it: without it, the screen asks again.
      await page.evaluate((key) => localStorage.removeItem(key), FLASH_PREF);
      await page.reload();
      await target(page).filter({ hasText: SEVERAL_PORTS }).waitFor({ timeout: DEVICE_WAIT_MS });
      const t = await portTap(page);
      assert(t.opens === 0, 'J1 was opened');
      return `chosen: "${J1_LABEL}", Write enabled, ${FLASH_PREF} = ${JSON.stringify(pref)} kept it through a reload (${connected ? 'connected' : 'not connected'}); forgotten, it asks again`;
    });
  });

  // Nothing granted.
  await run('HIL-FW-08 none', { serial: { granted: [] } }, async ({ page }) => {
    await openFirmware(page, 'HIL-GAPS-FW-UI: no port');
    await c.step('no port granted', async () => {
      await target(page).filter({ hasText: NO_PORT }).waitFor({ timeout: DEVICE_WAIT_MS });
      assert((await text(choose(page))) === 'Choose port', 'no "Choose port" button');
      await withFile(page);
      assert(await write(page).isDisabled(), 'Write to flash is enabled with no port');
      return `"${NO_PORT}", Write to flash disabled with a valid file chosen`;
    });
  });

  // Only the control port granted, and the session holds it (a page never granted J1).
  await run('HIL-FW-08 held only', { serial: { granted: ['control'] } }, async ({ page }) => {
    await connectToSil(page);
    await openFirmware(page, 'HIL-GAPS-FW-UI: only the held port');
    await c.step('only the held control port', async () => {
      await target(page).filter({ hasText: CONTROL_ONLY }).waitFor({ timeout: DEVICE_WAIT_MS });
      await withFile(page);
      assert(await write(page).isDisabled(), 'Write to flash is enabled on the held control port');
      return `"${CONTROL_ONLY.slice(0, 60)}…", Write to flash disabled`;
    });
  });

  // Connected, and two adapters with J1's ids (the bench's, and a stand-in for a second).
  await run('HIL-FW-08 twins', { ports: 'twin' }, async ({ page }) => {
    await connectToSil(page);
    await openFirmware(page, 'HIL-GAPS-FW-UI: two J1 twins');
    await c.step('two identical programming adapters', async () => {
      await target(page).filter({ hasText: SEVERAL_PORTS }).waitFor({ timeout: DEVICE_WAIT_MS });
      await withFile(page);
      assert(await write(page).isDisabled(), 'Write to flash is enabled with two identical adapters');
      await page.evaluate(() => {
        window.__silSerial.request = 'programming';
      });
      await press(choose(page));
      await target(page).filter({ hasText: J1_LABEL }).waitFor({ timeout: 5000 });
      const pref = JSON.parse((await readPref(page)) ?? 'null');
      assert(await write(page).isEnabled(), 'Write to flash stayed disabled once a port was chosen');
      const t = await portTap(page);
      assert(t.ghostOpens === 0 && t.opens === 0, 'a port was opened');
      return `"${SEVERAL_PORTS}" until chosen, then "${J1_LABEL}" (${FLASH_PREF} ${JSON.stringify(pref)}), nothing opened`;
    });
  });

  // getPorts refused.
  await run('HIL-FW-08 reject', { ports: 'reject' }, async ({ page, errors }) => {
    await openFirmware(page, 'HIL-GAPS-FW-UI: getPorts rejects');
    await c.step('getPorts rejects', async () => {
      await waitUntil(page, async () => (await portTap(page)).getPorts >= 1, 5000, 'the screen never asked for the granted ports');
      await waitPageTime(page, 1000);
      const label = await text(target(page));
      assert(label === NO_PORT, `flash-target reads ${JSON.stringify(label)}`);
      assert(await write(page).isDisabled(), 'Write to flash is enabled with no port');
      assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      return `"${label}", ${(await portTap(page)).getPorts} refused getPorts calls, no page errors`;
    });
  });
  c.done = true;
}

async function boardChoice(H, c) {
  const want = H.machine().firmware;
  const image = benchImage(want);
  const s = await j1Page('HIL-FW-12');
  try {
    const { page, dialogs } = s;
    const rel = await routeRelease(page, { version: want, image, protocol: appProtocol() });
    await openFirmware(page, 'HIL-GAPS-FW-UI: no board choice');
    const source = page.getByTestId('firmware-source');
    const install = page.getByTestId('install-recommended');
    await c.step('a release with one image: no board selector, no debug-build hint', async () => {
      await source.filter({ hasText: `${want} (recommended release)` }).waitFor({ timeout: DEVICE_WAIT_MS });
      const boards = await page.locator('[data-testid="firmware-board"], [data-testid^="board-"]').count();
      assert(boards === 0, `${boards} board selector element(s)`);
      const body = (await page.locator('body').textContent()) ?? '';
      const hints = ['Debug build', 'debug build', 'Pi link', 'MaDEdge', 'Production build'].filter((h) => body.includes(h));
      assert(hints.length === 0, `the page mentions ${hints.join(', ')}`);
      const label = await text(install);
      assert(label === `Install recommended firmware (${want})`, `install-recommended reads ${JSON.stringify(label)}`);
      return `"${await text(source)}", no firmware-board/board-P2Eval/board-MaDEdge, no debug-build or Pi-link hint, button "${label}"`;
    });
    await c.step('a release with only the old -P2Eval/-MaDEdge images is never listed', async () => {
      const verdict = await page.evaluate(async () => {
        const r = await import('/src/firmware/release.ts');
        const asset = (id, name) => ({ id, name, size: 300000 });
        const old = {
          tag_name: 'firmware-v0.15',
          name: '0.15',
          draft: false,
          prerelease: false,
          published_at: '2026-11-06T00:00:00Z',
          html_url: 'https://example.invalid/firmware-v0.15',
          assets: [asset(1, 'MaD-Firmware-0.15-P2Eval.bin'), asset(2, 'MaD-Firmware-0.15-MaDEdge.bin'), asset(3, 'firmware-info.json')],
        };
        return {
          described: r.describedReleases([old]).length,
          picked: r.pickFirmwareAsset(old)?.name ?? null,
          image: ['MaD-Firmware-0.15-P2Eval.bin', 'MaD-Firmware-0.15-MaDEdge.bin', 'MaD-Firmware-0.16.bin'].map((n) => r.isFirmwareImage(n)),
        };
      });
      const res = await fetch(new URL('firmware/manifest.json', APP_URL));
      const served = res.ok ? await res.json() : null;
      const legacy = (served?.releases ?? []).filter((x) => /-(P2Eval|MaDEdge|release|madEdge|debug)\.bin$/.test(x.assetName ?? ''));
      assert(verdict.described === 0 && verdict.picked === null, `release.ts lists a 0.15-style release: ${JSON.stringify(verdict)}`);
      assert(JSON.stringify(verdict.image) === '[false,false,true]', `isFirmwareImage: ${JSON.stringify(verdict.image)}`);
      assert(legacy.length === 0, `the dev server's manifest.json lists ${JSON.stringify(legacy.map((x) => x.assetName))}`);
      return `release.ts (what the dev server's manifest plugin uses): a 0.15 release with -P2Eval, -MaDEdge and firmware-info.json is not listed ` +
        `(describedReleases → ${verdict.described}, pickFirmwareAsset → ${verdict.picked}); the dev server's manifest.json lists ${served?.releases?.length ?? '?'} release(s), no legacy image`;
    });
    await c.step('nothing flashed', async () => {
      const t = await portTap(page);
      assert(dialogs.messages.length === 0 && rel.state.fetched.length === 0 && t.opens === 0, 'something was downloaded, confirmed or opened');
      return 'no image fetched, no confirm, J1 never opened';
    });
    c.done = true;
  } finally {
    await s.browser.close().catch(() => {});
  }
}

async function uiFlows(H) {
  const ID = 'HIL-GAPS-FW-UI';
  const v = H.verdicts(ID);
  const c08 = claim('HIL-FW-08');
  const c12 = claim('HIL-FW-12');
  try {
    await portNeverGuessed(c08);
  } catch (err) {
    abandon([c08], err);
  }
  try {
    await boardChoice(H, c12);
  } catch (err) {
    abandon([c12], err);
  }
  verdictOf(v, c08);
  verdictOf(v, c12);
  v.settle();
}

// ── HIL-GAPS-FW-WRITE: Install recommended, and a local file ────────────────

async function installFlows(H, c07, c04, image) {
  const want = H.machine().firmware;
  const imageBytes = (496 + image.bytes.length + 3) & ~3;
  const s = await j1Page('HIL-FW-07/04');
  try {
    const { page, dialogs, errors } = s;
    const rel = await routeRelease(page, { version: want, image, protocol: appProtocol() });
    await connectToSil(page);
    await openFirmware(page, 'HIL-GAPS-FW-WRITE: install recommended');
    const source = page.getByTestId('firmware-source');
    const status = page.getByTestId('flash-status');
    const install = page.getByTestId('install-recommended');
    await source.filter({ hasText: `${want} (recommended release)` }).waitFor({ timeout: DEVICE_WAIT_MS });
    await page.getByTestId('flash-target').filter({ hasText: J1_LABEL }).waitFor({ timeout: DEVICE_WAIT_MS });
    const installed = await fwVersion(page);
    assert(installed === want, `the bench runs ${installed}, the run expects ${want}`);

    /** Install recommended with the image served wrong: refused before the board is touched. */
    const refused = async (serve, expected) => {
      rel.state.serve = serve;
      rel.state.fetched.length = 0;
      await clearLoader(page);
      const before = await portTap(page);
      await startStatusLog(page);
      dialogs.policy = 'accept';
      dialogs.messages.length = 0;
      let outcome;
      try {
        await press(install);
        outcome = await awaitFinalStatus(page, 30_000);
      } finally {
        dialogs.policy = 'dismiss';
        rel.state.serve = 'true';
      }
      const cls = await classes(status);
      const after = await portTap(page);
      assert(outcome.final.text === expected, `flash-status reads ${JSON.stringify(outcome.final.text)}`);
      assert(cls.includes('error'), `flash-status class is ${JSON.stringify(cls.join(' '))}`);
      assert(dialogs.messages.length === 1 && dialogs.messages[0] === confirmText(`${rel.asset} (${rel.tag})`), `confirmations: ${JSON.stringify(dialogs.messages)}`);
      assert(JSON.stringify(rel.state.fetched) === JSON.stringify([rel.asset]), `fetched ${JSON.stringify(rel.state.fetched)}`);
      assert(after.opens === before.opens && after.dtrChanges === before.dtrChanges, `J1 was opened ${after.opens - before.opens} times (a reset)`);
      assert(after.loaderChunks === 0, 'the boot ROM was spoken to');
      assert(after.controlCloses === before.controlCloses, 'the session was closed');
      assert((await page.locator('.dot.connected').count()) === 1, 'the session dropped');
      const live = await assertLive(page, 'after the refusal');
      const now = await fwVersion(page);
      assert(now === installed, `the Installed row reads ${now}, was ${installed}`);
      return `"${outcome.final.text}" (class error; went ${JSON.stringify(phases(outcome.log))}); J1 never opened, nothing to the ROM, the session never closed (${live.ticks} new samples in 2 s, longest gap ${live.maxGap} ms), fw ${now}`;
    };
    await c07.step('a tampered image', () => refused('flip', `Downloaded ${rel.asset} does not match its release checksum.`));
    await c07.step('a truncated image', () =>
      refused(
        'short',
        `Downloaded ${rel.asset} is ${(image.bytes.length - 1).toLocaleString('en-US')} bytes, expected ${image.bytes.length.toLocaleString('en-US')}.`,
      ),
    );

    // The release's one image, written for real (it is the bench's own).
    rel.state.fetched.length = 0;
    await clearLoader(page);
    const before = await portTap(page);
    await startStatusLog(page);
    await startLockWatch(page);
    dialogs.policy = 'accept';
    dialogs.messages.length = 0;
    let outcome;
    try {
      await press(install);
      outcome = await awaitFinalStatus(page, 120_000);
    } finally {
      dialogs.policy = 'dismiss';
    }
    const lock = await readLockWatch(page);
    const done = await portTap(page);
    const back = await awaitSessionBack(page);
    const after = await portTap(page);
    const sent = await loaderSent(page);

    // ── HIL-FW-04 ──
    await c04.step('every control locked', async () => {
      assert(lock.seen.uploading > 0 && lock.seen.writing > 0, `the phases seen: ${JSON.stringify(lock.seen)}`);
      assert(lock.violations.length === 0, lock.violations.join('; '));
      assert(lock.boards === 0, `${lock.boards} board selector element(s) while programming`);
      const up = lock.first.uploading;
      const wr = lock.first.writing;
      return (
        `${lock.ticks} looks over ${Object.keys(lock.seen).join('/')}: choose-local-file, firmware-file, choose-flash-port, ` +
        `install-recommended and flash-firmware all disabled, no board selector, the button "Programming…" ` +
        `(first looks: "${up.status}", "${wr.status}")`
      );
    });
    await c04.step('the programming port held after the download', async () => {
      assert(outcome.final.text === rewroteSame(imageBytes, installed), `flash-status reads ${JSON.stringify(outcome.final.text)}`);
      assert(done.endAt !== null, 'the download never ended');
      const closes = [...done.writerCloses, ...done.closeTimes].filter((t) => t >= done.hexAt);
      assert(closes.length > 0, 'the programming port was never closed');
      const held = Math.min(...closes) - done.endAt;
      assert(held >= 1000, `J1 closed ${Math.round(held)} ms after the download ended`);
      return `J1 closed ${Math.round(held)} ms after the last byte (the app waits flashWriteMs = ${flashWriteMs(imageBytes)} ms)`;
    });
    await c04.step('the session comes back', async () => {
      assert(!back.error, `no reconnect: ${back.error}`);
      assert(back.fw === installed, `the Installed row reads ${back.fw}`);
      return `reconnected on ${back.held}, fw ${back.fw}`;
    });
    c04.done = true;

    // ── HIL-FW-07: one image, fetched alone; the held session stopped and reconnected to the control port ──
    await c07.step('Install recommended writes the release image', async () => {
      assert(outcome.final.text === rewroteSame(imageBytes, installed), `flash-status reads ${JSON.stringify(outcome.final.text)}`);
      assert(dialogs.messages.length === 1 && dialogs.messages[0] === confirmText(`${rel.asset} (${rel.tag})`), `confirmations: ${JSON.stringify(dialogs.messages)}`);
      assert(JSON.stringify(rel.state.fetched) === JSON.stringify([rel.asset]), `fetched ${JSON.stringify(rel.state.fetched)}`);
      assert((await page.locator('[data-testid="firmware-board"], [data-testid^="board-"]').count()) === 0, 'a board choice is offered');
      const ref = assertLoaderStream(sent, image.bytes);
      assert(done.controlCloses === before.controlCloses + 1, `the control session was closed ${done.controlCloses - before.controlCloses} times for the flash`);
      assert(done.opens === before.opens + 1, `J1 was opened ${done.opens - before.opens} times`);
      assert(!back.error, `no reconnect: ${back.error}`);
      assert(back.held === CONTROL, `the session came back on ${back.held}, not the control port`);
      assert(back.fw === installed, `the Installed row reads ${back.fw}`);
      assert(after.requestPort === before.requestPort, `the reconnect asked for a port ${after.requestPort - before.requestPort} times (a chooser)`);
      assert(after.controlOpens === before.controlOpens + 1 && after.opens === done.opens, `after the write the control port was opened ${after.controlOpens - before.controlOpens} times, J1 ${after.opens - done.opens} more`);
      const live = await liveFor(page, 2000);
      assert(live.ticks >= 5, `${live.ticks} new samples in 2 s after the reconnect`);
      assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      return `fetched only ${rel.asset}; the ${ref.imageBytes}-byte stream matched loadp2's and was written over J1 (opened once); ` +
        `the session was stopped and came back on the control port ${CONTROL} ${back.backMs} ms after the write, no chooser, fw ${back.fw}`;
    });
    c07.done = true;
  } finally {
    await s.browser.close().catch(() => {});
  }
}

async function localWrite(H, c11, image) {
  const want = H.machine().firmware;
  const s = await j1Page('HIL-FW-11');
  try {
    const { page, dialogs, errors } = s;
    await connectToSil(page);
    await openFirmware(page, 'HIL-GAPS-FW-WRITE: local file');
    const target = page.getByTestId('flash-target');
    const button = page.getByTestId('flash-firmware');
    await target.filter({ hasText: J1_LABEL }).waitFor({ timeout: DEVICE_WAIT_MS });
    const installed = await fwVersion(page);
    assert(installed === want, `the bench runs ${installed}, the run expects ${want}`);
    await c11.step('the screen', async () => {
      assert((await page.getByRole('radio', { name: /\bRAM\b/ }).count()) === 0, 'a RAM mode is offered');
      const label = await text(button);
      assert(label === 'Write to flash', `the button reads ${JSON.stringify(label)}`);
      const named = await text(target);
      assert(named === J1_LABEL, `flash-target reads ${JSON.stringify(named)}`);
      return `no RAM mode, "${label}", target "${named}"`;
    });
    await setFile(page, image.name, image.bytes);
    await page.getByTestId('firmware-source').filter({ hasText: image.name }).waitFor({ timeout: 5000 });
    await clearLoader(page);
    const before = await portTap(page);
    const since = Date.now();
    await startStatusLog(page);
    dialogs.policy = 'accept';
    dialogs.messages.length = 0;
    let outcome;
    try {
      await press(button);
      outcome = await awaitFinalStatus(page, 120_000);
    } finally {
      dialogs.policy = 'dismiss';
    }
    const done = await portTap(page);
    const sent = await loaderSent(page);
    const back = await awaitSessionBack(page);
    await c11.step('the confirmation names the target', async () => {
      assert(dialogs.messages.length === 1, `${dialogs.messages.length} confirmations`);
      assert(dialogs.messages[0] === confirmText(image.name), `it read ${JSON.stringify(dialogs.messages[0])}`);
      return `"${dialogs.messages[0].split('\n')[0]}"`;
    });
    await c11.step('a reset, then the ROM', async () => {
      const pulses = done.dtrEdges - before.dtrEdges;
      assert(done.opens - before.opens === 1, `J1 was opened ${done.opens - before.opens} times`);
      assert(pulses >= 1, 'no DTR reset pulse was sent');
      const detected = (await logEntries(page, 'flash', 'detected', since)).map((e) => e.msg);
      assert(detected.length >= 1, 'the app never logged the ROM answering');
      return `J1 opened once, ${pulses} DTR reset pulse(s); the P2's ROM answered (${JSON.stringify(detected)})`;
    });
    await c11.step('the image, byte for byte', async () => {
      const ref = assertLoaderStream(sent, image.bytes);
      assert(ref.imageBytes === ((496 + image.bytes.length + 3) & ~3), `image ${ref.imageBytes} bytes`);
      assert(outcome.final.text === rewroteSame(ref.imageBytes, installed), `flash-status reads ${JSON.stringify(outcome.final.text)}`);
      return (
        `${ref.probes} probe(s), then '> Prop_Hex 0 0 0 0' and ${ref.lines} lines (last ${ref.tail} bytes) and '~': loadp2's 496-byte ` +
        `stub (sha256 ${ref.stubSha}…, checksum long set) plus the ${image.bytes.length}-byte payload, equal to loadp2's stream ` +
        `for this image character for character (${ref.wireChars} chars), written over J1; "${outcome.final.text.slice(0, 32)}…"`
      );
    });
    await c11.step('the board answers again', async () => {
      assert(!back.error, `no reconnect: ${back.error}`);
      assert(back.held === CONTROL, `the session came back on ${back.held}`);
      assert(back.fw === installed, `the Installed row reads ${back.fw}`);
      assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
      return `reconnected on the control port, fw ${back.fw} (the bench's own image, rewritten)`;
    });
    c11.done = true;
  } finally {
    await s.browser.close().catch(() => {});
  }
}

async function writeFlows(H) {
  const ID = 'HIL-GAPS-FW-WRITE';
  const v = H.verdicts(ID);
  const c07 = claim('HIL-FW-07');
  const c04 = claim('HIL-FW-04');
  const c11 = claim('HIL-FW-11');
  let image = null;
  let benchError = null;
  try {
    checkReferenceAgainstGolden();
    image = benchImage(H.machine().firmware);
  } catch (err) {
    abandon([c07, c04, c11], err);
  }
  if (image) {
    try {
      await installFlows(H, c07, c04, image);
    } catch (err) {
      abandon([c07, c04], err);
    }
    try {
      await localWrite(H, c11, image);
    } catch (err) {
      abandon([c11], err);
    }
    try {
      const back = await ensureBench([]);
      console.log(`    bench: ${back.notes.join('; ')}`);
    } catch (err) {
      benchError = err;
      console.log(`    bench NOT restored: ${msg(err)}`);
    }
  }
  verdictOf(v, c07);
  verdictOf(v, c04);
  verdictOf(v, c11);
  if (benchError) throw benchError;
  v.settle();
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  return [
    {
      id: 'HIL-GAPS-FW',
      name: 'Firmware gaps: with a live session, refused files and a declined confirm leave the board untouched; a deaf boot ROM reports it and the session comes back on the control port',
      // The deaf-ROM flash opens J1 (a reset); nothing is written.
      opensProgrammingPort: true,
      run: () => sessionFlows(H),
    },
    {
      id: 'HIL-GAPS-FW-UI',
      name: 'Firmware gaps: the programming port is never guessed nor the held control port, and a release has no board choice',
      run: () => uiFlows(H),
    },
    {
      id: 'HIL-GAPS-FW-WRITE',
      name: 'Firmware gaps: Install recommended checks the download, locks the screen, holds J1 and writes loadp2\'s stream byte for byte; a local write too',
      opensProgrammingPort: true,
      run: () => writeFlows(H),
    },
  ];
}
