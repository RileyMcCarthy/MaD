/* global window, document, localStorage, performance, setInterval, clearInterval, fetch */
/**
 * HIL-MAIN-TWOPORT: the two serial ports main gained (#350, #362), the reboot
 * command, and the J1 debug log, on the real machine (e2e/hil/behaviours.json,
 * scenario NEW:HIL-MAIN-TWOPORT).
 *
 *   HIL-MAIN-TWOPORT-PORTS   which port each page asks for and marks (CONN-13),
 *                            the firmware manifest (FW-17), a flash refused on
 *                            the held control port (FW-14), auto-reconnect
 *                            between two look-alike ports (CONN-12)
 *   HIL-MAIN-TWOPORT-J1      Connect on the programming port (CONN-14)
 *   HIL-MAIN-TWOPORT-REBOOT  the reboot command and the prompt's Reboot now
 *                            (PROTO-11), the J1 debug log across the resets
 *                            (DIAG-12)
 *   HIL-MAIN-TWOPORT-BUSY    the reboot command while a test runs and while a
 *                            program uploads (PROTO-12)
 *   HIL-MAIN-TWOPORT-RELOAD  a page reload mid-test, then STOP (LINK-08)
 *   HIL-MAIN-TWOPORT-FLASH   a flash over J1 and the session's own way back to
 *                            the control port (FW-13)
 *   HIL-MAIN-TWOPORT-OLDFW   a single-port image flashed from the app (FW-16)
 *                            and what the Firmware page offers as the
 *                            programming port when J1 is not a candidate (FW-15)
 *
 * The bench: the protocol on the bench FTDI (control port, 0403:6001,
 * BRIDGE_URL, no reset line) and J1 on the P2-EVAL's FT231X (0403:6015,
 * PROG_BRIDGE_URL; every open resets the P2). The page's fake serial lists
 * both (fixtures.mjs hilSerialArg); new-port-tap.mjs taps the sockets to both
 * bridges for the wire-level facts (NACK bytes, DTR frames, opens, samples).
 *
 * Motion stays within 21 mm of where a scenario starts, at 10 mm/s or less;
 * every scenario that moves turns motion off in a finally. Every scenario
 * that flashes leaves BENCH_FW in flash and running (ensureBench).
 */
import { Buffer } from 'node:buffer';
import { basename } from 'node:path';
import { HIL_DEBUG_IMAGE, NEEDS_DEBUG_IMAGE } from '../hil-reset.mjs';
import {
  connectToSil,
  press,
  enableMotion,
  awaitResponding,
  readAppLog,
  APP_URL,
  DEVICE_WAIT_MS,
} from '../fixtures.mjs';
import {
  tapSince,
  tapExchange,
  pageNow,
  sampleStats,
  hex,
  reasonName,
  writeFrame,
  openJ1Log,
  controlBridgeOpens,
  say,
  tapPage,
  tapped,
  until,
  within,
  logMark,
  sleep,
  stallSeen,
  stallNote,
} from './new-port-tap.mjs';
import {
  lin,
  sampleProfile,
  tagged,
  txOf,
  selectProfiles,
  startRunNow,
  rowStatus,
  gotoControl,
  safeStop,
  motionOff,
  verdictBook,
  recordToasts,
  toastsSince,
  badges,
  setField,
  runnerMessage,
} from './safety-probe.mjs';
import {
  openPage as openFlashPage,
  dialogDesk,
  flash,
  ensureBench,
  NEW_IMAGE,
  BENCH_IMAGE,
  BENCH_FW,
  OLD_IMAGE,
  WROTE,
  NO_VERSION,
  imageFacts,
  statusBarFw,
  connectQuiet,
  keepArtifact,
  text as textOf,
} from './fw-flash-lib.mjs';

const COUNT_MM = 1 / 2400;
const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : String(x));
const f4 = (x) => (Number.isFinite(x) ? x.toFixed(4) : String(x));
const ms = (x) => (Number.isFinite(x) ? `${Math.round(x)} ms` : String(x));
const STORE = '/src/store/useStore.ts';
const SESSION = '/src/device/session.ts';

// ── Pages and small probes ──

/** A locator's text once it has stopped changing (async resolutions settle). */
async function settledText(locator, { stableMs = 400, timeoutMs = 8000 } = {}) {
  const end = Date.now() + timeoutMs;
  let last = await textOf(locator);
  let since = Date.now();
  while (Date.now() < end) {
    await sleep(100);
    const now = await textOf(locator);
    if (now !== last) {
      last = now;
      since = Date.now();
    } else if (now && Date.now() - since >= stableMs) return now;
  }
  return last;
}

/** The app's constants these behaviours quote. */
const appConsts = (page) =>
  page.evaluate(async () => {
    const cp = await import('/src/device/controlPort.ts');
    const fw = await import('/src/firmware/flashWithSession.ts');
    const codec = await import('/src/protocol/generated/protoemb.ts');
    const compat = await import('/src/domain/firmwareCompat.ts');
    return {
      controlHint: cp.CONTROL_PORT_HINT,
      programmingHint: cp.PROGRAMMING_PORT_HINT,
      onControl: fw.FLASH_ON_CONTROL_PORT,
      protocol: codec.PROTOCOL_VERSION,
      unanswered: compat.describeFirmwareCompat({ kind: 'unanswered' }),
    };
  });

/** Whether the app's session holds the fake's control port object (not merely a port with its USB ids). */
const holdsControl = (page) =>
  page.evaluate(async (session) => {
    const { deviceClient } = await import(session);
    const held = deviceClient.heldPort();
    return held === null ? 'none' : held === window.__silPorts.control ? 'control' : held === window.__silPorts.programming ? 'programming' : 'other';
  }, SESSION);

const silOpens = (page) => page.evaluate(() => ({ ...window.__silOpens }));
const chooserCalls = (page) => page.evaluate(() => (window.__chooser ?? []).slice());

/** The status bar's label, e.g. 'Connected · USB 403:6001 · fw hil-2295820'. */
const statusLabel = async (page) => textOf(page.locator('.statusbar > span.muted').first());

/** A page-side recorder of the connection dot, Responding text and the compat banner (each change, page time). */
function startStatusRecorder(page, key) {
  return page.evaluate((k) => {
    const txt = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const rec = [];
    window[`__rec_${k}`] = rec;
    const tick = () => {
      const b = document.querySelector('[data-testid="firmware-compat"]');
      const row = {
        t: performance.timeOrigin + performance.now(),
        dot: document.querySelector('.statusbar .dot')?.className ?? '',
        resp: txt(document.querySelector('[data-testid="responding"]')),
        kind: b?.getAttribute('data-kind') ?? null,
        update: !!document.querySelector('[data-testid="update-firmware"]'),
      };
      const last = rec[rec.length - 1];
      if (!last || last.dot !== row.dot || last.resp !== row.resp || last.kind !== row.kind || last.update !== row.update) rec.push(row);
    };
    window[`__recTick_${k}`] = tick;
    window[`__recTimer_${k}`] = setInterval(tick, 50);
    tick();
  }, key);
}
/** Stop the recorder, with one last look (a change since its last tick is not lost), and return its rows. */
const stopStatusRecorder = (page, key) =>
  page.evaluate((k) => {
    clearInterval(window[`__recTimer_${k}`]);
    window[`__recTick_${k}`]?.();
    return window[`__rec_${k}`] ?? [];
  }, key);

/** Wait for 'Test: running' (or idle) on Control's badges. */
const awaitTest = (page, want, timeoutMs = DEVICE_WAIT_MS) =>
  until(`'Test: ${want}'`, async () => (await badges(page)).Test === want, timeoutMs, 50);

/** Read the sample profile in the machine's RAM (READ 4). */
const readSampleProfile = (page) =>
  page.evaluate(async (session) => {
    const { deviceClient } = await import(session);
    try {
      return await deviceClient.readSampleProfile();
    } catch (err) {
      return { error: String(err?.message ?? err) };
    }
  }, SESSION);

/** The run's name, once the worker has logged its program. */
const runName = async (read) =>
  until('the run program being logged (test-program)', async () => tagged(await read(), 'proto', 'test-program')[0]?.msg ?? null, 30_000, 100);

/** Setup notes a scenario adds to its evidence (a setup jog that stalled and was retried). */
const setupNotes = [];

/**
 * Jog `mm` at `speed` from Control's own fields and buttons; returns once at
 * rest. A setup jog the machine faults on (a SERVO_STALL, seen once in eight
 * setups on this bench) is not what these scenarios measure: motion off clears
 * the latch, and the jog is tried once more, noted.
 */
async function uiJog(H, page, mm, speed) {
  for (let attempt = 1; ; attempt += 1) {
    await setField(page, 'Jog (mm)', Math.abs(mm));
    await setField(page, 'Speed (mm/s)', speed);
    const target = await H.readoutNum(page, 'Machine Target');
    const p0 = await H.readoutNum(page, 'Machine Position');
    await press(page.getByRole('button', { name: mm > 0 ? '+ Jog up' : '− Jog down' }));
    const end = Date.now() + (Math.abs(mm) / speed) * 1000 + 15_000;
    let fault = null;
    while (Date.now() < end) {
      const b = await badges(page);
      if (b.Fault && b.Fault !== 'NONE') {
        fault = b.Fault;
        break;
      }
      if (Math.abs((await H.readoutNum(page, 'Machine Position')) - (p0 + mm)) < 0.05) break;
      await sleep(100);
    }
    if (!fault) {
      await H.settleMotion(page, { setpointWas: target });
      return;
    }
    const at = await H.readoutNum(page, 'Machine Position');
    setupNotes.push(`setup jog ${mm} mm faulted ${fault} at ${f3(at)} mm (attempt ${attempt})`);
    if (attempt >= 2) throw new Error(`setup: the ${mm} mm jog faulted ${fault} twice (${setupNotes.join('; ')})`);
    await page.evaluate(async (store) => (await import(store)).useStore.getState().setMotionEnabled(false), STORE);
    await until('the fault to clear', async () => (await badges(page)).Fault === 'NONE', 5000, 100);
    await enableMotion(page);
    await H.awaitRest(page);
  }
}

/** Zero length from Control, then wait for Sample Position to read 0. */
async function uiZeroLength(H, page) {
  await press(page.getByRole('button', { name: 'Zero length' }));
  await until('Sample Position to read 0 after Zero length', async () => Math.abs(await H.readoutNum(page, 'Sample Position')) < 0.002, 5000, 100);
}

/** Close pages, motion off first; never throws. */
async function closeAll(sessions) {
  for (const s of sessions) {
    if (!s) continue;
    await motionOff(s.page).catch(() => {});
    await s.browser.close().catch(() => {});
  }
}

// ═══ HIL-MAIN-TWOPORT-PORTS: CONN-13, FW-17, FW-14, CONN-12 ═══

async function portsScenario(H) {
  const v = verdictBook(H, 'HIL-MAIN-TWOPORT-PORTS', ['HIL-CONN-13', 'HIL-FW-17', 'HIL-FW-14', 'HIL-CONN-12']);
  const live = [];
  let stopped = null;
  try {
    // ── One page, both ports granted, nothing remembered, not connected ──
    const s1 = await tapped();
    live.push(s1);
    const { page } = s1;
    const desk = dialogDesk(page);
    await page.goto(`${APP_URL}#/connect`);
    const K = await appConsts(page);
    const grantedRows = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('[data-testid="connect-granted"]')].map((b) => {
          const row = b.closest('.row');
          return {
            text: (row?.querySelector('span')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
            marked: !!row?.querySelector('[data-testid="granted-programming-port"]'),
          };
        }),
      );
    await page.getByTestId('connect-granted').first().waitFor({ timeout: 10_000 });
    const c13 = {
      hint: await textOf(page.getByTestId('control-port-hint')),
      pref0: await page.evaluate(() => localStorage.getItem('mad.flashPort')),
      rows0: await grantedRows(),
    };

    // ── FW-17 on the plain dev server, and CONN-13's Firmware side ──
    await page.goto(`${APP_URL}#/firmware`);
    const latest = page.getByTestId('fw-latest');
    const latestSettled = async () => {
      const t = await textOf(latest);
      return t !== '' && !/Checking/.test(t);
    };
    await until('fw-latest to render and stop checking', latestSettled, 20_000);
    await page.getByTestId('programming-port-hint').waitFor({ timeout: 5000 });
    const f17 = {
      manifest: await page.evaluate(async () => {
        const r = await fetch('/firmware/manifest.json', { cache: 'no-store' });
        return { status: r.status, body: await r.text() };
      }),
      latest: await textOf(latest),
      source: await textOf(page.getByTestId('firmware-source')),
      install: await page.getByTestId('install-recommended').count(),
      selects: await page.locator('.panel select').count(),
    };
    c13.fwLabel = await page.evaluate(() => {
      const td = document.querySelector('[data-testid="flash-target"]');
      return (td?.parentElement?.querySelector('td')?.textContent ?? '').trim();
    });
    c13.fwHint = await textOf(page.getByTestId('programming-port-hint'));
    c13.target0 = await settledText(page.getByTestId('flash-target'));
    await page.evaluate(() => {
      window.__silSerial.request = 'programming';
    });
    await press(page.getByTestId('choose-flash-port'));
    await page.getByTestId('flash-target').filter({ hasText: /^USB / }).waitFor({ timeout: 5000 });
    c13.target1 = await textOf(page.getByTestId('flash-target'));
    await page.evaluate(() => {
      window.__silSerial.request = 'control';
    });
    c13.pref1 = await page.evaluate(() => localStorage.getItem('mad.flashPort'));
    c13.opens = await silOpens(page);
    await page.goto(`${APP_URL}#/connect`);
    await page.getByTestId('connect-granted').first().waitFor({ timeout: 10_000 });
    c13.rows1 = await grantedRows();
    say(`[CONN-13] ${JSON.stringify(c13)}`);

    await v.check('HIL-CONN-13', () => {
      const problems = [];
      if (!c13.hint.startsWith('Connect through the control port:') || !c13.hint.includes('P53/P55') || c13.hint !== K.controlHint) {
        problems.push(`control-port-hint reads '${c13.hint}'`);
      }
      if (c13.pref0 !== null) problems.push(`HARNESS: mad.flashPort was already ${c13.pref0}`);
      if (c13.rows0.some((r) => r.marked)) problems.push(`with no remembered flash port a row is marked: ${JSON.stringify(c13.rows0)}`);
      if (c13.fwLabel !== 'Programming port') problems.push(`the Firmware row is labelled '${c13.fwLabel}'`);
      if (c13.fwHint !== K.programmingHint) problems.push(`programming-port-hint reads '${c13.fwHint}'`);
      if (c13.target1 !== 'USB 0403:6015') problems.push(`'Change' with the chooser on J1 gave '${c13.target1}'`);
      const pref = JSON.parse(c13.pref1 ?? 'null');
      if (pref?.vendorId !== 0x0403 || pref?.productId !== 0x6015) problems.push(`mad.flashPort is ${c13.pref1}`);
      if (c13.opens.control !== 0 || c13.opens.programming !== 0) problems.push(`picking the flash port opened a port: ${JSON.stringify(c13.opens)}`);
      const j1 = c13.rows1.find((r) => r.text.startsWith('USB 403:6015'));
      const ctl = c13.rows1.find((r) => r.text.startsWith('USB 403:6001'));
      if (!j1 || !j1.marked || !j1.text.includes("· the Firmware page's programming port")) problems.push(`the J1 row reads ${JSON.stringify(j1)}`);
      if (!ctl || ctl.marked) problems.push(`the control row reads ${JSON.stringify(ctl)}`);
      H.assert(problems.length === 0, problems.join('; '));
      return (
        `Connect: control-port-hint '${c13.hint.slice(0, 70)}…' (names P53/P55); with no mad.flashPort neither row marked ` +
        `${JSON.stringify(c13.rows0.map((r) => r.text))}; Firmware: row 'Programming port', programming-port-hint = PROGRAMMING_PORT_HINT, ` +
        `'${c13.target0}' until 'Change' picked J1 ('${c13.target1}', mad.flashPort ${c13.pref1}, no port opened); then Connect marks ` +
        `'${j1.text}' and not '${ctl.text}'`
      );
    });

    // FW-17's served release (the behaviour's recipe: the manifest answered by the page).
    const entry = {
      tag: 'firmware-v9.9.1',
      version: '9.9.1',
      assetName: 'MaD-Firmware-9.9.1.bin',
      size: 336036,
      sha256: '0'.repeat(64),
      htmlUrl: 'https://example.invalid/mad/firmware-v9.9.1',
      publishedAt: '2026-11-10T12:00:00Z',
      protocolVersion: K.protocol,
      path: 'firmware/MaD-Firmware-9.9.1.bin',
    };
    const route = /\/firmware\/manifest\.json(\?|$)/;
    await page.route(route, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ releases: [entry] }) }));
    await page.goto(`${APP_URL}#/about`);
    await page.goto(`${APP_URL}#/firmware`);
    await until('fw-latest to render and stop checking (served)', latestSettled, 20_000);
    f17.served = {
      latest: await textOf(latest),
      source: await textOf(page.getByTestId('firmware-source')),
      button: await textOf(page.getByTestId('install-recommended')),
      date: await page.evaluate((d) => new Date(d).toLocaleDateString(), entry.publishedAt),
    };
    await page.unroute(route);
    say(`[FW-17] ${JSON.stringify(f17)}`);
    await v.check('HIL-FW-17', () => {
      const problems = [];
      let releases = null;
      try {
        releases = JSON.parse(f17.manifest.body).releases;
      } catch {
        problems.push(`GET firmware/manifest.json: ${f17.manifest.status} '${f17.manifest.body.slice(0, 120)}'`);
      }
      const legacy = (releases ?? []).filter(
        (r) => !/^MaD-Firmware-[^/]+\.bin$/.test(r.assetName) || /-(P2Eval|release|MaDEdge|madEdge|debug)\.bin$/.test(r.assetName),
      );
      if (legacy.length) problems.push(`the manifest lists ${JSON.stringify(legacy.map((r) => r.assetName))}`);
      const p4 = (releases ?? []).filter((r) => r.protocolVersion === K.protocol);
      if (p4.length === 0) {
        if (f17.latest !== `No firmware release speaks this app's protocol (${K.protocol}) yet.`) problems.push(`fw-latest reads '${f17.latest}'`);
        if (f17.source !== 'No recommended release — choose a local file.') problems.push(`firmware-source reads '${f17.source}'`);
        if (f17.install !== 0) problems.push('an install-recommended button is shown');
      }
      if (f17.selects !== 0) problems.push(`${f17.selects} select(s) (a board selector) on the Firmware page`);
      const sv = f17.served;
      if (sv.latest !== `${entry.version} · ${sv.date} · the newest release for protocol ${K.protocol}`) problems.push(`served: fw-latest reads '${sv.latest}'`);
      if (!sv.source.startsWith(`${entry.version} (recommended release)`)) problems.push(`served: firmware-source reads '${sv.source}'`);
      if (sv.button !== `Install recommended firmware (${entry.version})`) problems.push(`served: the button reads '${sv.button}'`);
      H.assert(problems.length === 0, problems.join('; '));
      return (
        `plain dev server: manifest ${f17.manifest.body.slice(0, 80)} (no legacy asset), fw-latest '${f17.latest}', firmware-source ` +
        `'${f17.source}', no install button, no board selector; served ${entry.assetName} (protocol ${K.protocol}): '${sv.latest}', ` +
        `'${sv.source}', '${sv.button}'`
      );
    });

    // ── FW-14: connected on the control port; 'Change' hands back the control port ──
    await connectToSil(page);
    await page.goto(`${APP_URL}#/firmware`);
    const target = page.getByTestId('flash-target');
    const f14 = { targetBefore: await settledText(target) };
    await page.evaluate(() => {
      window.__silSerial.request = 'control';
    });
    await press(page.getByTestId('choose-flash-port'));
    await target.filter({ hasText: 'USB 0403:6001' }).waitFor({ timeout: 5000 });
    f14.target = await textOf(target);
    await page.getByTestId('firmware-file').setInputFiles(BENCH_IMAGE);
    await page.getByTestId('firmware-source').getByText(basename(BENCH_IMAGE)).waitFor({ timeout: 5000 });
    const before = await tapSince(page, 'control', 0);
    const t14 = await pageNow(page);
    f14.sig0 = await page.evaluate(() => JSON.stringify(window.__silSignals ?? {}));
    f14.opens0 = await silOpens(page);
    const ctl0 = controlBridgeOpens();
    const prog0 = H.progBridgeOpens();
    const n = desk.seen.length;
    desk.once('accept');
    try {
      await press(page.getByTestId('flash-firmware'));
      f14.confirm = (await desk.next(n, 5000))?.message ?? null;
    } finally {
      desk.disarm();
    }
    const status = page.getByTestId('flash-status');
    await status.waitFor({ timeout: 5000 }).catch(() => {});
    await sleep(2500);
    f14.status = await textOf(status);
    f14.statusError = await status.evaluate((el) => el.classList.contains('error')).catch(() => null);
    const after = await tapSince(page, 'control', t14);
    f14.txText = after.txText;
    f14.txStray = after.txStray - before.txStray;
    f14.writes = after.tx.filter((e) => e.k !== 'read');
    f14.opens = after.opens;
    f14.closes = after.closes;
    f14.samples = sampleStats(after.samples);
    f14.sig1 = await page.evaluate(() => JSON.stringify(window.__silSignals ?? {}));
    f14.opens1 = await silOpens(page);
    f14.ctl = ctl0 === null ? null : controlBridgeOpens() - ctl0;
    f14.prog = prog0 === null ? null : H.progBridgeOpens() - prog0;
    f14.state = await H.sessionState(page);
    await page.evaluate(() => localStorage.removeItem('mad.flashPort'));
    say(`[FW-14] ${JSON.stringify({ ...f14, samples: f14.samples })}`);
    await v.check('HIL-FW-14', () => {
      const problems = [];
      if (f14.target !== 'USB 0403:6001') problems.push(`HARNESS: 'Change' gave '${f14.target}', not the control port`);
      if (f14.status !== K.onControl || f14.statusError !== true) problems.push(`flash-status reads '${f14.status}' (error class ${f14.statusError})`);
      if (f14.txText.length) problems.push(`modem-line frames went to the control bridge: ${JSON.stringify(f14.txText)}`);
      if (f14.txStray !== 0) problems.push(`${f14.txStray} non-protocol bytes went to the control port`);
      if (f14.writes.length) problems.push(`writes went out: ${JSON.stringify(f14.writes.slice(0, 4))}`);
      if (f14.sig1 !== f14.sig0) problems.push(`the control port's signals went ${f14.sig0} → ${f14.sig1}`);
      if (f14.opens || f14.closes) problems.push(`the control socket closed ${f14.closes}× and opened ${f14.opens}×`);
      if (JSON.stringify(f14.opens1) !== JSON.stringify(f14.opens0)) problems.push(`ports opened: ${JSON.stringify(f14.opens0)} → ${JSON.stringify(f14.opens1)}`);
      if (f14.ctl) problems.push(`the control bridge logged ${f14.ctl} open(s)`);
      if (f14.prog) problems.push(`the programming bridge logged ${f14.prog} open(s)`);
      if (f14.state.connection !== 'connected' || !f14.state.responding) problems.push(`the session is ${JSON.stringify(f14.state)}`);
      if (f14.samples.n < 150 || f14.samples.gapMs > 300) problems.push(`samples in the 2.5 s after: ${f14.samples.n}, longest gap ${ms(f14.samples.gapMs)}`);
      H.assert(problems.length === 0, problems.join('; '));
      return (
        `target '${f14.targetBefore}' → 'Change' (chooser on the control port) → '${f14.target}'; confirm "${(f14.confirm ?? '').split('\n')[0]}"; ` +
        `accepted: flash-status (error) '${f14.status.slice(0, 60)}…' = FLASH_ON_CONTROL_PORT; no signals frame, no stray byte, ` +
        `no write, no port open/close (bridge logs +${f14.ctl}/+${f14.prog}); still connected and Responding, ${f14.samples.n} samples ` +
        `in 2.5 s (longest gap ${ms(f14.samples.gapMs)})`
      );
    });
    await s1.browser.close().catch(() => {});
    live.splice(live.indexOf(s1), 1);

    // ── CONN-12 (a): both granted ports report 0403:6001 ──
    const c12 = {};
    const s2 = await tapped({ sameUsb: true });
    live.push(s2);
    const p2 = s2.page;
    await connectToSil(p2);
    const arm = await H.armBootMarker(p2);
    H.assert(arm.marker !== null, `HARNESS: no boot marker (${arm.why})`);
    c12.first = { held: await holdsControl(p2), pref: await p2.evaluate(() => localStorage.getItem('mad.serialPref')) };
    let ctlA = controlBridgeOpens();
    let progA = H.progBridgeOpens();
    await p2.reload();
    await p2.locator('.statusbar').waitFor({ timeout: DEVICE_WAIT_MS });
    await sleep(3000);
    c12.reload = {
      connection: (await H.sessionState(p2)).connection,
      label: await statusLabel(p2),
      opens: await silOpens(p2),
      ctl: ctlA === null ? null : controlBridgeOpens() - ctlA,
      prog: progA === null ? null : H.progBridgeOpens() - progA,
      pref: await p2.evaluate(() => localStorage.getItem('mad.serialPref')),
    };
    // A user Connect, then a dropped link and Reconnect: the cached port.
    progA = H.progBridgeOpens();
    await p2.goto(`${APP_URL}#/connect`);
    await press(p2.getByTestId('connect-device'));
    await p2.locator('.dot.connected').waitFor({ timeout: 10_000 });
    await awaitResponding(p2);
    c12.markerAfterConnect = await H.bootMarkerGone(p2, arm.marker);
    const readDrop = await logMark(p2, 'conn12-drop');
    await p2.evaluate(() => window.__silDropLink('control'));
    await until('the app to see the dropped link', async () => (await H.sessionState(p2)).connection === 'disconnected', 10_000);
    await p2.goto(`${APP_URL}#/connect`);
    await press(p2.getByRole('button', { name: 'Reconnect' }).first());
    await p2.locator('.dot.connected').waitFor({ timeout: 15_000 });
    await awaitResponding(p2);
    const es = await readDrop();
    c12.reconnect = {
      held: await holdsControl(p2),
      opens: await silOpens(p2),
      prog: progA === null ? null : H.progBridgeOpens() - progA,
      log: tagged(es, 'store', 'reconnect').map((e) => `${e.msg} ${JSON.stringify(e.data ?? {})}`),
      marker: await H.bootMarkerGone(p2, arm.marker),
    };
    await s2.browser.close().catch(() => {});
    live.splice(live.indexOf(s2), 1);

    // ── CONN-12 (b): the bench's real, distinct ids ──
    const s3 = await tapped();
    live.push(s3);
    const p3 = s3.page;
    await connectToSil(p3);
    ctlA = controlBridgeOpens();
    progA = H.progBridgeOpens();
    await p3.reload();
    const autoAt = Date.now();
    const auto = await p3.locator('.dot.connected').waitFor({ timeout: 15_000 }).then(() => Date.now() - autoAt, () => null);
    if (auto !== null) await awaitResponding(p3).catch(() => {});
    await sleep(500);
    c12.real = {
      autoMs: auto,
      held: await holdsControl(p3),
      opens: await silOpens(p3),
      chooser: (await chooserCalls(p3)).length,
      ctl: ctlA === null ? null : controlBridgeOpens() - ctlA,
      prog: progA === null ? null : H.progBridgeOpens() - progA,
      marker: await H.bootMarkerGone(p3, arm.marker),
    };
    say(`[CONN-12] ${JSON.stringify(c12)}`);
    await v.check('HIL-CONN-12', () => {
      const problems = [];
      const pref = JSON.parse(c12.first.pref ?? 'null');
      if (c12.first.held !== 'control' || pref?.vendorId !== 0x0403 || pref?.productId !== 0x6001) {
        problems.push(`HARNESS: the first connect held ${c12.first.held} with mad.serialPref ${c12.first.pref}`);
      }
      const r = c12.reload;
      if (r.connection !== 'disconnected' || r.label !== 'Disconnected') problems.push(`3 s after the reload: '${r.connection}' / '${r.label}'`);
      if (r.opens.control !== 0 || r.opens.programming !== 0) problems.push(`the reload opened ports by itself: ${JSON.stringify(r.opens)}`);
      if (r.ctl) problems.push(`the control bridge logged ${r.ctl} open(s) after the reload`);
      if (r.prog) problems.push(`the programming bridge logged ${r.prog} open(s) after the reload`);
      if (c12.markerAfterConnect.gone !== false) problems.push(`the boot marker is ${JSON.stringify(c12.markerAfterConnect)} after the reload (a reset?)`);
      const rc = c12.reconnect;
      if (rc.held !== 'control') problems.push(`Reconnect after a drop holds ${rc.held}`);
      if (rc.opens.programming !== 0 || rc.prog) problems.push(`Reconnect opened J1 (${JSON.stringify(rc.opens)}, bridge +${rc.prog})`);
      if (!rc.log.some((l) => l.includes('cached handle'))) problems.push(`the reconnect did not fall back to the cached port: ${JSON.stringify(rc.log)}`);
      if (rc.marker.gone !== false) problems.push(`boot marker after the Reconnect: ${JSON.stringify(rc.marker)}`);
      const re = c12.real;
      if (re.autoMs === null) problems.push('with the real ids the reload did not auto-connect within 15 s');
      if (re.held !== 'control' || re.opens.control !== 1 || re.opens.programming !== 0) problems.push(`with the real ids: held ${re.held}, opens ${JSON.stringify(re.opens)}`);
      if (re.chooser) problems.push(`the chooser was used ${re.chooser}× after the reload`);
      if (re.prog) problems.push(`with the real ids the programming bridge logged ${re.prog} open(s)`);
      if (re.ctl !== null && re.ctl !== 1) problems.push(`with the real ids the control bridge logged ${re.ctl} opens (want 1)`);
      if (re.marker.gone !== false) problems.push(`boot marker after the real-id reload: ${JSON.stringify(re.marker)}`);
      H.assert(problems.length === 0, problems.join('; '));
      return (
        `two ports both 0403:6001, mad.serialPref 0403:6001: 3 s after a reload '${r.label}', no port opened (bridge logs +${r.ctl}/+${r.prog}); ` +
        `a dropped link's Reconnect took the cached control port (${rc.log[0] ?? ''}), J1 never opened, boot marker kept; ` +
        `real ids: the reload auto-connected in ${re.autoMs} ms to the control port only (opens ${JSON.stringify(re.opens)}, ` +
        `control bridge +${re.ctl}, J1 +${re.prog}), boot marker kept`
      );
    });
  } catch (err) {
    stopped = err;
  } finally {
    await closeAll(live);
  }
  v.close(stopped);
}

// ═══ HIL-MAIN-TWOPORT-J1: CONN-14 ═══

/**
 * Connect on the port the Connect page marks as the Firmware page's
 * programming port asks first ('Connect to the programming port?',
 * data-testid programming-port-warning). Wait up to `timeoutMs` for that
 * warning; when it shows, note its text and the programming bridge's opens
 * so far (none may have happened yet: the warning comes before the reset),
 * then press 'Connect anyway'. Returns `{ warning, opensBeforeConfirm }`,
 * warning null when the app connected without asking.
 */
async function confirmProgrammingPort(page, H, prog0, timeoutMs = 3000) {
  const warning = page.getByTestId('programming-port-warning');
  const asked = await warning.waitFor({ timeout: timeoutMs }).then(() => true, () => false);
  if (!asked) return { warning: null, opensBeforeConfirm: null };
  const text = ((await warning.textContent()) ?? '').trim();
  const opensBeforeConfirm = prog0 === null ? null : H.progBridgeOpens() - prog0;
  await press(page.getByTestId('connect-programming-port'));
  return { warning: text, opensBeforeConfirm };
}

async function j1ConnectScenario(H) {
  const v = verdictBook(H, 'HIL-MAIN-TWOPORT-J1', ['HIL-CONN-14']);
  let stopped = null;
  let s = null;
  try {
    s = await tapped();
    const { page } = s;
    const desk = dialogDesk(page);
    await connectToSil(page);
    await recordToasts(page);
    const K = await appConsts(page);
    // J1 is the Firmware page's programming port, as after an operator's 'Change'.
    await page.goto(`${APP_URL}#/firmware`);
    await page.evaluate(() => {
      window.__silSerial.request = 'programming';
    });
    await press(page.getByTestId('choose-flash-port'));
    await page.getByTestId('flash-target').filter({ hasText: 'USB 0403:6015' }).waitFor({ timeout: 5000 });
    await page.evaluate(() => {
      window.__silSerial.request = 'control';
    });
    const arm = await H.armBootMarker(page);
    H.assert(arm.marker !== null, `HARNESS: no boot marker (${arm.why})`);
    await page.goto(`${APP_URL}#/connect`);
    await press(page.getByRole('button', { name: 'Disconnect' }));
    await page.locator('.statusbar .dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
    const row = page.locator('.row', { hasText: /USB 403:6015/ }).filter({ has: page.getByTestId('connect-granted') });
    await row.first().waitFor({ timeout: 10_000 });
    const c = { marked: await row.getByTestId('granted-programming-port').count() };
    const prog0 = H.progBridgeOpens();
    const read = await logMark(page, 'conn14');
    const nDlg = desk.seen.length;
    const t0 = await pageNow(page);
    await startStatusRecorder(page, 'c14');
    await press(row.getByTestId('connect-granted'));
    c.asked = await confirmProgrammingPort(page, H, prog0);
    c.connectedAt = await within(async () => ((await H.sessionState(page)).connection === 'connected' ? Date.now() : null), 10_000, 50);
    // The firmware check gives up after its 4 tries (about 8 s); watch past it.
    await within(async () => (await page.locator('[data-testid="firmware-compat"][data-kind="unanswered"]').count()) > 0, 40_000, 200);
    await sleep(500);
    c.held = await holdsControl(page);
    c.dialogs = desk.seen.slice(nDlg).map((d) => d.message);
    c.prog = prog0 === null ? null : H.progBridgeOpens() - prog0;
    // Motion commands, as the store's actions send them.
    const tCmd = await pageNow(page);
    c.enable = await page.evaluate(async (store) => (await (await import(store)).useStore.getState().setMotionEnabled(true)).outcome === 'accepted', STORE);
    c.jog = await page.evaluate(async (store) => (await (await import(store)).useStore.getState().manualMove(1, 1)).outcome === 'accepted', STORE);
    await sleep(500);
    c.toasts = (await toastsSince(page, tCmd)).map((x) => x.msg);
    c.rec = await stopStatusRecorder(page, 'c14');
    const es = await read();
    c.deviceInfoTx = tagged(es, 'proto', 'tx').filter((e) => String(e.msg).startsWith('READ_DEVICE_INFO(')).length;
    c.versionTx = tagged(es, 'proto', 'tx').filter((e) => String(e.msg).startsWith('READ_FIRMWARE_VERSION(')).length;
    c.motionTx = [...txOf(es, 'WRITE_MOTION_ENABLE'), ...txOf(es, 'WRITE_MANUAL_MOVE')].length;
    c.j1Tap = await tapSince(page, 'programming', t0);
    // Back on the control port: a fresh boot?
    await page.goto(`${APP_URL}#/connect`);
    await press(page.getByRole('button', { name: 'Disconnect' }));
    await page.locator('.statusbar .dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
    await press(page.getByTestId('connect-device'));
    await page.locator('.dot.connected').waitFor({ timeout: 10_000 });
    await awaitResponding(page);
    c.back = await H.sessionState(page);
    c.backHeld = await holdsControl(page);
    c.marker = await H.bootMarkerGone(page, arm.marker);
    const first = (pred) => c.rec.find(pred);
    const notResp = first((r) => r.resp.includes('Not responding'));
    const unanswered = first((r) => r.kind === 'unanswered');
    const checking = first((r) => r.kind === 'checking');
    c.notRespondingMs = notResp && c.connectedAt ? notResp.t - t0 : null;
    c.uncheckMs = unanswered ? unanswered.t - t0 : null;
    say(`[CONN-14] ${JSON.stringify({ ...c, rec: c.rec.map((r) => `${Math.round(r.t - t0)}:${r.dot}/${r.resp}/${r.kind}/${r.update}`), j1Tap: { opens: c.j1Tap.opens, txBytes: c.j1Tap.txBytes } })}`);
    await v.check('HIL-CONN-14', () => {
      const problems = [];
      if (!c.marked) problems.push('HARNESS: the J1 row was not marked as the programming port');
      if (c.held !== 'programming') problems.push(`the app holds ${c.held}, not J1`);
      if (c.prog !== null && c.prog < 1) problems.push('the programming bridge logged no open (no reset)');
      if (!notResp) problems.push(`never 'Not responding' (${JSON.stringify(c.rec.slice(0, 6))})`);
      else if (notResp.t - t0 > 3500) problems.push(`'Not responding' only after ${ms(notResp.t - t0)}`);
      if (!checking) problems.push("the banner never read 'checking'");
      if (!unanswered) problems.push("the banner never reached data-kind='unanswered'");
      else if (!unanswered.update) problems.push("the unanswered banner has no 'Update firmware'");
      if (c.deviceInfoTx !== 4) problems.push(`READ_DEVICE_INFO went out ${c.deviceInfoTx}× (want 4 tries)`);
      if (c.enable !== false || c.jog !== false) problems.push(`motion commands were not refused (enable ${c.enable}, jog ${c.jog})`);
      if (c.motionTx) problems.push(`${c.motionTx} motion frame(s) reached the wire`);
      if (!c.toasts.includes(K.unanswered)) problems.push(`no refusal toast with the unanswered sentence (${JSON.stringify(c.toasts)})`);
      if (c.backHeld !== 'control' || c.marker.gone !== true) problems.push(`back on the control port: held ${c.backHeld}, boot marker ${JSON.stringify(c.marker)} (want gone: a fresh boot)`);
      if (!(Math.abs(c.back.position ?? NaN) < 0.01)) problems.push(`back on the control port Machine Position reads ${c.back.position}`);
      const facts =
        `Connect on the marked 'USB 403:6015' row: J1 held, programming bridge +${c.prog} open (the reset); 'Not responding' at ` +
        `${ms(notResp ? notResp.t - t0 : NaN)}, banner checking → unanswered at ${ms(c.uncheckMs)} with Update firmware after ` +
        `${c.versionTx} READ_FIRMWARE_VERSION then ${c.deviceInfoTx} READ_DEVICE_INFO tries (the 'about 8 s' is the device_info tries ` +
        'alone: the version tries run first, firmwareCheck.ts:58-63); Enable/jog refused in the app with the unanswered sentence, no motion frame; ' +
        `back on the control port: boot marker gone (fresh boot), position ${f4(c.back.position)} mm, motion ${c.back.state?.motionEnabled ? 'on' : 'off'}`;
      if (c.asked.warning === null && c.dialogs.length === 0) {
        problems.push(
          'NEW BUG (safe expectation): no warning before connecting to the port the Connect page itself marks as the Firmware page\'s ' +
            'programming port; one click restarted the machine',
        );
      } else if (c.asked.warning !== null && !/restarts the machine/.test(c.asked.warning)) {
        problems.push(`the warning does not say that opening the port restarts the machine: '${c.asked.warning}'`);
      }
      if (c.asked.opensBeforeConfirm) problems.push(`the programming bridge was opened ${c.asked.opensBeforeConfirm}× before 'Connect anyway' (the reset came before the warning was answered)`);
      H.assert(problems.length === 0, `${problems.join('; ')} [${facts}]`);
      return `${facts}; asked first: ${JSON.stringify(c.asked.warning ?? c.dialogs)}, programming-bridge opens before 'Connect anyway': ${c.asked.opensBeforeConfirm}`;
    });
  } catch (err) {
    stopped = err;
  } finally {
    await closeAll([s]);
  }
  v.close(stopped);
}

// ═══ HIL-MAIN-TWOPORT-REBOOT: PROTO-11, DIAG-12 ═══

async function rebootScenario(H) {
  const v = verdictBook(H, 'HIL-MAIN-TWOPORT-REBOOT', ['HIL-PROTO-11', 'HIL-DIAG-12']);
  setupNotes.length = 0;
  let stopped = null;
  let s = null;
  let j1 = null;
  try {
    // J1 first: its open resets the P2 (the first reset DIAG-12 reads, on the debug image).
    j1 = await openJ1Log();
    const openBoot = HIL_DEBUG_IMAGE ? await j1.awaitBoot(j1.openedAt, 10_000) : null;
    if (!HIL_DEBUG_IMAGE) await j1.awaitReset();
    s = await tapped();
    const { page } = s;
    await connectToSil(page);
    await recordToasts(page);
    await gotoControl(page);
    await enableMotion(page);
    await H.awaitRest(page);
    // Setup: +5 mm, Zero length, a sample profile in RAM (the boot marker). A drive that will not turn the
    // motor (stallNote) leaves the jog out; the rest still runs, and DIAG-12 needs no motion at all.
    let setupStall = null;
    try {
      await uiJog(H, page, 5, 5);
      await uiZeroLength(H, page);
    } catch (err) {
      setupStall = await stallSeen(page);
      if (!setupStall) throw err;
      await page.evaluate(async (store) => (await import(store)).useStore.getState().setMotionEnabled(false), STORE);
      await until('the stall to clear', async () => (await badges(page)).Fault === 'NONE', 5000, 100);
    }
    const arm = await H.armBootMarker(page);
    H.assert(arm.marker !== null, `HARNESS: no boot marker (${arm.why})`);
    const pre = {
      machine: await H.readoutNum(page, 'Machine Position'),
      sample: await H.readoutNum(page, 'Sample Position'),
      badges: await badges(page),
    };
    const fwLabel = await statusBarFw(page);

    // ── The reboot command, as deviceClient.reboot() ──
    const read = await logMark(page, 'proto11');
    const tCmd = await pageNow(page);
    const hostCmd = Date.now();
    const acked = await H.rebootCmd(page);
    const hostAck = Date.now();
    const tAck = await pageNow(page);
    const seen = { motionOff: null, banner: null, responding: null, notResponding: null };
    const end = Date.now() + 15_000;
    while (Date.now() < end) {
      const view = await page.evaluate(() => {
        const txt = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
        return {
          motion: [...document.querySelectorAll('span.badge')].map(txt).find((t) => t.startsWith('Motion:')) ?? '',
          banner: txt(document.querySelector('[data-testid="machine-status"] .machine-status-title')),
          resp: txt(document.querySelector('[data-testid="responding"]')),
          t: performance.timeOrigin + performance.now(),
        };
      });
      if (seen.motionOff === null && view.motion === 'Motion: disabled') seen.motionOff = view.t - tAck;
      if (seen.banner === null && view.banner === 'Motion is off') seen.banner = view.t - tAck;
      if (seen.notResponding === null && view.resp.includes('Not responding')) seen.notResponding = view.t - tAck;
      if (seen.notResponding !== null && seen.responding === null && view.resp.includes('Responding') && !view.resp.includes('Not')) seen.responding = view.t - tAck;
      // Samples again after the restart's silence: the machine is back on the wire.
      const resumed = await page.evaluate((t) => {
        const st = window.__ptap.control.st;
        for (let i = st.length - 1; i > 0 && st[i] > t; i -= 1) if (st[i] - st[i - 1] > 500) return st[i];
        return null;
      }, tAck);
      if (seen.resumed === undefined && resumed !== null) seen.resumed = resumed - tAck;
      if (seen.motionOff !== null && seen.banner !== null && seen.resumed !== undefined && Date.now() - hostAck > (seen.resumed ?? 0) + 2500) break;
      await sleep(50);
    }
    const cmdBoot = HIL_DEBUG_IMAGE ? await j1.awaitBoot(hostCmd, 10_000) : null;
    const wire = await tapSince(page, 'control', tCmd);
    // Did the app come back by itself? Else reconnect (BUG-14 can leave the host parser inside a partial frame).
    const appBack = (await H.sessionState(page)).responding === true && seen.resumed !== undefined;
    let reopened = false;
    if (!appBack) {
      reopened = true;
      await H.awaitBooted(page, { reconnect: true });
    }
    await gotoControl(page);
    await H.awaitRest(page).catch(() => {});
    const post = {
      machine: await H.readoutNum(page, 'Machine Position'),
      sample: await H.readoutNum(page, 'Sample Position'),
      badges: await badges(page),
      banner: await textOf(page.locator('[data-testid="machine-status"] .machine-status-title')),
      marker: await H.bootMarkerGone(page, arm.marker),
    };
    const es = await read();
    const rebootTx = txOf(es, 'WRITE_REBOOT');
    const rebootAck = tagged(es, 'proto', 'ack').filter((e) => String(e.msg).startsWith('WRITE_REBOOT('));
    // The wire: the ACK, then the gap of the boot, then samples again; any state frame after the ACK says motion off.
    const ackRow = wire.rx.find((e) => e.k === 'ack' && e.cmd === 10);
    const statesAfter = wire.states.filter((x) => ackRow && x.t > ackRow.t);
    const samplesAfter = wire.samples.filter(([t]) => ackRow && t > ackRow.t);
    let gap = { from: null, to: null };
    for (let i = 1; i < samplesAfter.length; i += 1) {
      if (samplesAfter[i][0] - samplesAfter[i - 1][0] > 500) {
        gap = { from: samplesAfter[i - 1][0], to: samplesAfter[i][0], firstAfter: samplesAfter[i][1] };
        break;
      }
    }
    // A Disconnect + Connect asks device_info again.
    const read2 = await logMark(page, 'proto11-reconnect');
    await H.reopenSession(page);
    await awaitResponding(page);
    const infoTx = tagged(await read2(), 'proto', 'tx').filter((e) => String(e.msg).startsWith('READ_DEVICE_INFO(')).length;

    // ── The same restart from the UI: the Reboot needed prompt's 'Reboot now' ──
    await gotoControl(page);
    if (!setupStall) {
      await enableMotion(page);
      await H.awaitRest(page);
      await uiJog(H, page, 3, 5);
      await uiZeroLength(H, page);
    }
    const prePrompt = { machine: await H.readoutNum(page, 'Machine Position'), sample: await H.readoutNum(page, 'Sample Position') };
    const hostPrompt = Date.now();
    const viaPrompt = await H.reboot(page, { via: 'prompt', j1Fallback: false });
    const promptBoot = HIL_DEBUG_IMAGE ? await j1.awaitBoot(hostPrompt, 10_000) : null;
    await gotoControl(page);
    await H.awaitRest(page).catch(() => {});
    const postPrompt = {
      machine: await H.readoutNum(page, 'Machine Position'),
      sample: await H.readoutNum(page, 'Sample Position'),
      badges: await badges(page),
    };
    const fwAfter = await statusBarFw(page);
    const allLog = (await readAppLog(page))?.entries ?? [];
    const toasts = (await toastsSince(page, 0)).map((x) => x.msg);
    const strayText = Buffer.from((await tapSince(page, 'control', 0)).strays.map((x) => x.b)).toString('latin1');
    await j1.close();
    const j1Text = j1.text();
    const j1OpenedAt = j1.openedAt;
    j1 = null;

    const facts11 = {
      acked,
      ackMs: hostAck - hostCmd,
      seen,
      appBack,
      reopened,
      statesAfter: statesAfter.slice(0, 3).map((x) => ({ ms: Math.round(x.t - tAck), motion: x.motion, running: x.running, fault: x.fault })),
      gap: gap.from ? { quietMs: Math.round(gap.to - gap.from), firstAfterMm: gap.firstAfter, restartAfterAckMs: Math.round(gap.from - ackRow.t) } : null,
      pre,
      post,
      infoTx,
      prePrompt,
      viaPrompt: { used: viaPrompt.used, ms: viaPrompt.ms, motion: viaPrompt.state?.motionEnabled, position: viaPrompt.position, gone: viaPrompt.fingerprint?.gone },
      postPrompt,
    };
    say(`[PROTO-11] ${JSON.stringify({ ...facts11, setupStall })}`);
    const judge11 = () => {
      const problems = [];
      if (!setupStall && (!(Math.abs(pre.machine - 5) < 0.2) || !(Math.abs(pre.sample) < 0.01))) problems.push(`HARNESS: setup at machine ${f3(pre.machine)}, sample ${f3(pre.sample)}`);
      if (acked !== true) problems.push(`deviceClient.reboot() resolved ${acked}`);
      if (rebootTx.length !== 1 || rebootAck.length !== 1) problems.push(`__madLog: ${rebootTx.length} tx WRITE_REBOOT(10), ${rebootAck.length} ack`);
      if (!ackRow) problems.push('no ACK [55 01 0a] on the wire');
      if (statesAfter.some((x) => x.motion === 1)) problems.push(`a state frame after the ACK said motion on: ${JSON.stringify(facts11.statesAfter)}`);
      if (seen.motionOff === null || seen.banner === null) problems.push(`Control never showed 'Motion: disabled' / 'Motion is off' (${JSON.stringify(seen)})`);
      if (!gap.from) problems.push('the sample stream never paused (no restart seen on the wire)');
      else if (gap.from - ackRow.t < 90) problems.push(`the machine went quiet ${ms(gap.from - ackRow.t)} after the ACK (< 100 ms)`);
      if (HIL_DEBUG_IMAGE && !cmdBoot) problems.push('J1 printed no boot line after the command');
      if (post.marker.gone !== true) problems.push(`the boot marker is ${JSON.stringify(post.marker)} (no restart)`);
      if (!(Math.abs(post.machine) < 0.005)) problems.push(`Machine Position after the restart reads ${f4(post.machine)} mm`);
      if (!(Math.abs(post.sample - post.machine) < 0.005)) problems.push(`the zero survived: Sample ${f4(post.sample)} vs Machine ${f4(post.machine)}`);
      if (post.badges.Motion !== 'disabled' || post.banner !== 'Motion is off') problems.push(`after: ${JSON.stringify(post.badges)} / '${post.banner}'`);
      if (infoTx < 1) problems.push('the Disconnect + Connect after it did not ask device_info');
      if (viaPrompt.used !== 'prompt' || viaPrompt.fingerprint?.gone !== true) problems.push(`'Reboot now': ${JSON.stringify(facts11.viaPrompt)}`);
      if (postPrompt.badges.Motion !== 'disabled') problems.push(`after 'Reboot now' Motion reads '${postPrompt.badges.Motion}'`);
      if (!(Math.abs(postPrompt.machine) < 0.005) || !(Math.abs(postPrompt.sample - postPrompt.machine) < 0.005)) {
        problems.push(`after 'Reboot now': machine ${f4(postPrompt.machine)}, sample ${f4(postPrompt.sample)}`);
      }
      const facts =
        `reboot() → ${acked} in ${hostAck - hostCmd} ms (tx WRITE_REBOOT(10) + ack); every state frame after the ACK said motion off; ` +
        `Control 'Motion: disabled' ${ms(seen.motionOff)} and 'Motion is off' ${ms(seen.banner)} after the ACK (the next state the machine sent); ` +
        `samples stopped ${facts11.gap ? ms(facts11.gap.restartAfterAckMs) : '?'} after the ACK for ${facts11.gap ? ms(facts11.gap.quietMs) : '?'}; ` +
        `${HIL_DEBUG_IMAGE ? `J1 '${cmdBoot ? `Starting MaD Board ${cmdBoot.version}` : 'nothing'}'; ` : ''}` +
        `${appBack ? `samples again ${ms(seen.resumed)} after the ACK, Responding by itself${seen.notResponding !== null ? ` ('Not responding' at ${ms(seen.notResponding)})` : ''}` : 'the app needed a reopen (BUG-14?)'}; ` +
        `machine ${f3(pre.machine)} → ${f4(post.machine)} mm, sample ${f4(pre.sample)} → ${f4(post.sample)} (zero cleared), READ 4 marker gone; ` +
        `a Disconnect+Connect asked READ_DEVICE_INFO ${infoTx}×; 'Reboot now' (+3 mm, zeroed): ${viaPrompt.ms} ms to booted, ` +
        `machine ${f3(prePrompt.machine)} → ${f4(postPrompt.machine)}, sample ${f4(postPrompt.sample)}, Motion ${postPrompt.badges.Motion}` +
        `${setupNotes.length ? ` (${setupNotes.join('; ')})` : ''}`;
      return { problems, facts };
    };
    const j11 = judge11();
    if (setupStall && j11.problems.length === 0) {
      v.blocked(
        'HIL-PROTO-11',
        stallNote(
          setupStall,
          "the setup's +5 mm jog",
          'jog +5 mm, Zero length, then the reboot command: Machine Position back near 0 and Sample Position equal to it (the zero cleared). ' +
            `Everything that needs no motion held: ${j11.facts}`,
        ),
      );
    } else {
      await v.check('HIL-PROTO-11', () => {
        H.assert(j11.problems.length === 0, `${j11.problems.join('; ')} [${j11.facts}]`);
        return j11.facts;
      });
    }

    // ── DIAG-12 ──
    const boots = [
      { why: 'J1 open', at: j1OpenedAt, boot: openBoot },
      { why: 'reboot command', at: hostAck, boot: cmdBoot },
      { why: "'Reboot now'", at: hostPrompt, boot: promptBoot },
    ];
    const afterBoot = (b) => (b ? j1Text.slice(b.at) : '');
    // '<s> - <file>:<line>: …', each line wrapped in an ANSI colour code (IO_Debug.h).
    // eslint-disable-next-line no-control-regex
    const debugRe = /\n(?:\x1b\[[0-9;]*m)?\s*\d+(?:\.\d+)? - [^\s:]+:\d+: \S/;
    const d12 = {
      boots: boots.map((x) => ({ why: x.why, version: x.boot?.version ?? null, ms: x.boot ? x.boot.t - x.at : null })),
      debugLines: boots.map((x) => debugRe.test(afterBoot(x.boot).slice(0, 4000))),
      // eslint-disable-next-line no-control-regex
      sampleLine: (afterBoot(cmdBoot).split('\n').find((l) => / - [^\s:]+:\d+: /.test(l)) ?? '').replace(/\x1b\[[0-9;]*m/g, '').slice(0, 120),
      // eslint-disable-next-line no-control-regex
      frames: (j1Text.match(/\x55[\x00-\x03]/g) ?? []).length,
      inApp: allLog.filter((e) => /Starting MaD Board| - [\w./]+\.c:\d+:/.test(`${e.msg ?? ''}`)).length,
      inToasts: toasts.filter((t) => /Starting MaD Board/.test(t)).length,
      inStray: /Starting|MaD Board/.test(strayText),
      strayBytes: strayText.length,
      fwLabel,
      fwAfter,
    };
    say(`[DIAG-12] ${JSON.stringify(d12)}`);
    if (!HIL_DEBUG_IMAGE) v.blocked('HIL-DIAG-12', NEEDS_DEBUG_IMAGE);
    else await v.check('HIL-DIAG-12', () => {
      const problems = [];
      for (const b of d12.boots) {
        if (!b.version) problems.push(`no boot line after the ${b.why}`);
        else if (b.version !== BENCH_FW) problems.push(`the ${b.why} boot line names ${b.version}, not ${BENCH_FW}`);
      }
      if (d12.debugLines.some((x) => !x)) problems.push(`no timestamped DEBUG line after a boot line (${JSON.stringify(d12.debugLines)})`);
      if (d12.frames) problems.push(`${d12.frames} protocol frame header(s) on J1`);
      if (d12.inApp || d12.inToasts || d12.inStray) problems.push(`debug text reached MaD Control (log ${d12.inApp}, toasts ${d12.inToasts}, control-port strays ${d12.inStray})`);
      if (fwLabel !== BENCH_FW || fwAfter !== BENCH_FW) problems.push(`the status bar reads fw ${fwLabel} / ${fwAfter}`);
      // 'Within about 1 s of the reset': the reboot command's restart is 100 ms after the ACK.
      const late = d12.boots.filter((b) => b.ms !== null && b.ms > 1500);
      if (late.length) problems.push(`the boot line came late: ${late.map((b) => `${b.why} ${ms(b.ms)}`).join(', ')} (want about 1 s)`);
      const facts =
        `boot lines: ${d12.boots.map((b) => `${b.why} → 'Starting MaD Board ${b.version}' after ${ms(b.ms)}`).join('; ')}; ` +
        `then DEBUG lines like '${d12.sampleLine}'; no protocol frame on J1; none of it in the app's log, toasts or the control port ` +
        `(${d12.strayBytes} unframed bytes there across the restarts, none of them debug text); status bar 'fw ${fwAfter}'`;
      H.assert(problems.length === 0, `${problems.join('; ')} [${facts}]`);
      return facts;
    });
  } catch (err) {
    stopped = err;
  } finally {
    if (j1) await j1.close().catch(() => {});
    await closeAll([s]);
  }
  v.close(stopped);
}

// ═══ HIL-MAIN-TWOPORT-BUSY: PROTO-12 ═══

const BUSY_SAMPLE = sampleProfile('TP-Busy');

async function busyScenario(H) {
  const v = verdictBook(H, 'HIL-MAIN-TWOPORT-BUSY', ['HIL-PROTO-12']);
  let stopped = null;
  let s = null;
  try {
    s = await tapped();
    const { page } = s;
    await connectToSil(page);
    await recordToasts(page);
    await H.reboot(page);
    await gotoControl(page);
    await enableMotion(page);
    await H.awaitRest(page);
    const s0 = await H.readoutNum(page, 'Sample Position');
    await H.seedProfiles(page, { sample: BUSY_SAMPLE, motion: { name: 'TP-Busy20', moves: [lin(s0 + 20, 1)] } });
    await H.seedProfiles(page, {
      sample: BUSY_SAMPLE,
      motion: {
        name: 'TP-BusyBig',
        sets: [{ name: 'Big', executions: 300, moves: Array.from({ length: 8 }, () => [lin(s0 + 0.5, 10), lin(s0, 10)]).flat() }],
      },
    });

    // ── (a) a 20 s test RUNNING (needs the drive to turn the motor: stallNote) ──
    let a = null;
    let aStall = null;
    try {
      a = await (async () => {
        await selectProfiles(page, `s-${BUSY_SAMPLE.serial}`, 'm-TP-Busy20');
        const readA = await logMark(page, 'proto12a');
        await startRunNow(page);
        const nameA = await runName(readA);
        await awaitTest(page, 'running', 30_000);
        await sleep(5000);
        if (await stallSeen(page)) throw new Error('the 20 mm test stalled before the reboot command');
        const sp0 = await readSampleProfile(page);
        const tA = await pageNow(page);
        const refused = await page.evaluate(async (session) => {
          const { deviceClient } = await import(session);
          return deviceClient.reboot().then((res) => res.outcome === 'accepted', (e) => `threw ${e?.message ?? e}`);
        }, SESSION);
        const complete = await within(async () => (await toastsSince(page, tA)).find((x) => x.msg === 'Test Complete!') ?? null, 30_000, 250);
        if (!complete && (await stallSeen(page))) throw new Error('the 20 mm test stalled after the reboot command');
        await awaitTest(page, 'idle', 10_000).catch(() => {});
        const wireA = await tapSince(page, 'control', tA - 2000);
        const sp1 = await readSampleProfile(page);
        const esA = await readA();
        const a = {
          refused,
          reply: wireA.rx.filter((e) => e.cmd === 10 && (e.k === 'ack' || e.k === 'nack')).map((e) => (e.k === 'ack' ? [0x55, 0x01, 10] : [0x55, 0x00, 10, e.reason])),
          log: tagged(esA, 'proto', 'nack').filter((e) => String(e.msg).startsWith('WRITE_REBOOT(')).map((e) => e.data?.reason),
          complete: complete?.msg ?? null,
          sp: [sp0.sampleWidth, sp1.sampleWidth],
        };
        // Continuity: no restart (a fall to 0), no step past the travel its interval allows at 1 mm/s (samples arrive in
        // bursts on the host), never back, and no long silence.
        let maxStep = 0;
        let excess = 0;
        let back = 0;
        let gapAt = null;
        let gapMax = 0;
        // Around the refused reboot (2 s before to 3 s after), mid-move: the move's own end overshoots and
        // comes back about a count (BUG-49), which says nothing about a restart.
        const around = wireA.samples.filter(([t]) => t >= tA - 2000 && t <= tA + 3000);
        for (let i = 1; i < around.length; i += 1) {
          const dp = around[i][1] - around[i - 1][1];
          const dt = around[i][0] - around[i - 1][0];
          maxStep = Math.max(maxStep, Math.abs(dp));
          excess = Math.max(excess, Math.abs(dp) - Math.max(dt, 10) / 1000);
          back = Math.max(back, -dp);
          if (dt > gapMax) {
            gapMax = dt;
            gapAt = Math.round(around[i - 1][0] - tA);
          }
        }
        a.samples = sampleStats(around);
        // Across the whole test: a restart goes quiet for about 0.5 s (PROTO-11 measured 513-526 ms).
        a.gapAllMs = sampleStats(wireA.samples).gapMs;
        a.maxStepMm = maxStep;
        a.excessMm = excess;
        a.backMm = back;
        a.gapAt = gapAt;
        a.completeAt = complete ? Math.round(complete.t - tA) : null;
        a.row = await rowStatus(page, nameA, { timeoutMs: 8000 });
        await gotoControl(page);
        return a;
      })();
    } catch (err) {
      aStall = await stallSeen(page);
      if (!aStall) throw err;
      await safeStop(page);
      await until('the stall to clear', async () => (await badges(page)).Fault === 'NONE', 8000, 100);
      await gotoControl(page);
    }

    // ── (b) the reboot command during the next run's upload ('Starting…') ──
    await selectProfiles(page, `s-${BUSY_SAMPLE.serial}`, 'm-TP-BusyBig');
    const readB = await logMark(page, 'proto12b');
    const spB0 = await readSampleProfile(page);
    const sayB0 = await runnerMessage(page);
    await startRunNow(page);
    const nameB = await runName(readB);
    await until('the program upload under way', async () => {
      const es = await readB();
      if (tagged(es, 'proto', 'test-uploaded').length) throw new Error('HARNESS: the upload finished before the reboot could land in it');
      return txOf(es, 'WRITE_TEST_MOVE').length > 6;
    }, 15_000, 30);
    const button = await textOf(page.getByTestId('run-test'));
    const ex = await tapExchange(page, writeFrame(10, []), { expect: [{ k: 'ack', cmd: 10 }], timeoutMs: 800 });
    const nack = ex.replies.find((e) => e.k === 'nack' && e.cmd === 10);
    const b = { button, reply: ex.got ? '55 01 0a (ACK)' : nack ? `55 00 0a ${nack.reason.toString(16)} (NACK ${reasonName(nack.reason)})` : 'none' };
    const tB = ex.t0;
    // What the app makes of it: the runner's word, then the machine's state.
    b.runner = await within(async () => {
      const m = await runnerMessage(page);
      return m !== sayB0 && /Test failed|finished|started/.test(m) ? m : null;
    }, 45_000, 250);
    await sleep(1500);
    const wireB = await tapSince(page, 'control', tB);
    let quiet = 0;
    for (let i = 1; i < wireB.samples.length; i += 1) quiet = Math.max(quiet, wireB.samples[i][0] - wireB.samples[i - 1][0]);
    b.quietMs = Math.round(quiet);
    b.notes = (await toastsSince(page, tB)).map((x) => x.msg);
    const esB = await readB();
    b.retries = tagged(esB, 'proto', 'upload-retry').length;
    b.failed = tagged(esB, 'proto', 'test-failed').map((e) => e.msg);
    b.runTx = txOf(esB, 'WRITE_TEST_RUN').length;
    // Reconnect (the host parser may sit in a partial frame after a restart, BUG-14) and look.
    await H.reopenSession(page).catch(() => {});
    await awaitResponding(page).catch(() => {});
    const spB1 = await readSampleProfile(page);
    b.restarted = spB0.sampleWidth === BUSY_SAMPLE.sampleWidth && spB1.sampleWidth !== spB0.sampleWidth ? 'yes (READ 4 cleared)' : `READ 4 ${spB0.sampleWidth} → ${spB1.sampleWidth}`;
    b.state = await H.sessionState(page);
    if (b.state.state?.testRunning) await safeStop(page);
    b.row = await rowStatus(page, nameB, { timeoutMs: 8000 });
    say(`[PROTO-12] ${JSON.stringify({ a, aStall, b })}`);
    const judge12 = () => {
      const problems = [];
      if (a === null) return judgeB(problems);
      if (a.refused !== false) problems.push(`(a) reboot() during RUNNING resolved ${a.refused}`);
      if (a.reply.length !== 1 || hex(a.reply[0]) !== '55 00 0a 22') problems.push(`(a) the wire reply was ${JSON.stringify(a.reply.map(hex))}, not [55 00 0a 22]`);
      if (a.log.length !== 1 || a.log[0] !== 'BUSY') problems.push(`(a) __madLog nack WRITE_REBOOT(10) reasons ${JSON.stringify(a.log)}`);
      if (a.complete !== 'Test Complete!') problems.push("(a) the test did not run on to 'Test Complete!'");
      if (a.samples.gapMs > 500 || a.excessMm > 0.05 || a.backMm > 2 * COUNT_MM) {
        problems.push(`(a) the position was not continuous: gap ${ms(a.samples.gapMs)} at +${a.gapAt} ms, step ${f3(a.maxStepMm)} mm (${f3(a.excessMm)} past 1 mm/s), back ${f3(a.backMm)} mm`);
      }
      if (a.sp[0] !== a.sp[1] || a.sp[0] !== BUSY_SAMPLE.sampleWidth) problems.push(`(a) READ 4 sampleWidth ${a.sp[0]} → ${a.sp[1]} (a restart clears it)`);
      if (a.gapAllMs > 400) problems.push(`(a) the samples went quiet for ${ms(a.gapAllMs)} during the test (a restart?)`);
      return judgeB(problems);
    };
    const judgeB = (problems) => {
      if (!b.reply.includes('NACK BUSY')) {
        problems.push(
          `(b) NEW BUG (safe expectation): the reboot command was not refused while the program uploaded ('${b.button}'): reply ${b.reply}; ` +
            `the machine ${b.restarted === 'yes (READ 4 cleared)' ? 'restarted mid-upload' : `(${b.restarted})`}, samples stopped for ${ms(b.quietMs)}, ` +
            `the runner said '${b.runner}', ${b.retries} upload-retry, TEST_RUN sent ${b.runTx}×, the row reads '${b.row}' ` +
            '(app_messageSlave.c:338-343 refuses only isRunning, not isBusy/STARTING or an open GCODE upload)',
        );
      }
      if (b.row === 'completed') problems.push(`(b) the interrupted run's row reads 'completed'`);
      const factsA = a
        ? `(a) 5 s into a 20 mm @ 1 mm/s test: reboot() → ${a.refused}, wire ${hex(a.reply[0] ?? [])}, __madLog nack WRITE_REBOOT(10) ` +
          `reason ${a.log[0]}; the test ran on to '${a.complete}' ${a.completeAt} ms later (samples from 2 s before to 3 s after: longest gap ${ms(a.samples.gapMs)} at +${a.gapAt} ms, ` +
          `largest step ${f4(a.maxStepMm)} mm = ${f4(a.excessMm)} mm past 1 mm/s × its interval, never back), READ 4 kept (${a.sp[1]}), row '${a.row}'`
        : `(a) not run: ${aStall} on the 20 mm test (the bench's drive)`;
      const facts =
        `${factsA}; (b) during '${b.button}' (${'>'}6 TEST_MOVE batches out of 150): raw WRITE_REBOOT → ${b.reply}; ` +
        `restart: ${b.restarted}; runner '${b.runner}'; row '${b.row}'`;
      return { problems, facts };
    };
    const j12 = judge12();
    if (aStall && j12.problems.length === 0) {
      v.blocked(
        'HIL-PROTO-12',
        stallNote(aStall, 'the 20 mm @ 1 mm/s test of part (a)', `reboot() 5 s into it NACKed [55 00 0a 22] BUSY and the test running on to 'Test Complete!'. ${j12.facts}`),
      );
    } else {
      await v.check('HIL-PROTO-12', () => {
        H.assert(j12.problems.length === 0, `${j12.problems.join('; ')} [${j12.facts}]`);
        return j12.facts;
      });
    }
  } catch (err) {
    stopped = err;
  } finally {
    if (s) {
      await safeStop(s.page);
      // A run cut mid-upload or STOPped can leave the G-code channel latched (BUG-2): start the next scenario clean.
      await H.reboot(s.page).catch(() => {});
    }
    await closeAll([s]);
  }
  v.close(stopped);
}

// ═══ HIL-MAIN-TWOPORT-RELOAD: LINK-08 ═══

const RELOAD_SAMPLE = sampleProfile('TP-Reload');

async function reloadScenario(H) {
  const v = verdictBook(H, 'HIL-MAIN-TWOPORT-RELOAD', ['HIL-LINK-08']);
  let stopped = null;
  let s = null;
  try {
    s = await tapped();
    const { page } = s;
    await connectToSil(page);
    await H.reboot(page);
    await gotoControl(page);
    await enableMotion(page);
    await H.awaitRest(page);
    const s0 = await H.readoutNum(page, 'Sample Position');
    await H.seedProfiles(page, { sample: RELOAD_SAMPLE, motion: { name: 'TP-Reload20', moves: [lin(s0 + 20, 1)] } });
    await selectProfiles(page, `s-${RELOAD_SAMPLE.serial}`, 'm-TP-Reload20');
    const read = await logMark(page, 'link08');
    await startRunNow(page);
    const name = await runName(read);
    await awaitTest(page, 'running', 30_000);
    await sleep(5000);
    if (await stallSeen(page)) throw new Error('the 20 mm test stalled before the reload');
    const sp0 = await readSampleProfile(page);
    const progBefore = H.progBridgeOpens();
    const ctlBefore = controlBridgeOpens();
    const trace = [];
    const sampleLive = async () => {
      const p = await page.evaluate(() => globalThis.__madLive?.latest()?.machinePosition ?? null).catch(() => null);
      trace.push({ t: Date.now(), p });
    };
    for (let i = 0; i < 20; i += 1) {
      await sampleLive();
      await sleep(50);
    }
    const tReload = Date.now();
    await page.reload();
    // No click from here on: auto-connect, then 'Test: running'.
    let running = null;
    const end = Date.now() + 15_000;
    while (Date.now() < end) {
      await sampleLive();
      const t = await badges(page).catch(() => ({}));
      if (t.Test === 'running') {
        running = Date.now() - tReload;
        break;
      }
      await sleep(50);
    }
    const connectedMs = await page.locator('.dot.connected').waitFor({ timeout: 1000 }).then(() => 'yes', () => 'no');
    await awaitResponding(page).catch(() => {});
    for (let i = 0; i < 20; i += 1) {
      await sampleLive();
      await sleep(50);
    }
    const held = await holdsControl(page);
    const estop = await page.getByTestId('estop').count();
    const sp1 = await readSampleProfile(page);
    // STOP.
    const tStop = await pageNow(page);
    const hostStop = Date.now();
    await press(page.getByTestId('estop'));
    const idle = await within(async () => {
      const bd = await badges(page);
      return bd.Motion === 'disabled' && bd.Test === 'idle' ? Date.now() - hostStop : null;
    }, 10_000, 25);
    const tIdle = await pageNow(page);
    await sleep(3000);
    const hold = sampleStats((await tapSince(page, 'control', tIdle)).samples);
    await sleep(1500);
    const row = await rowStatus(page, name, { timeoutMs: 8000 });
    const pre = trace.filter((x) => x.t < tReload && x.p !== null);
    const postT = trace.filter((x) => x.t > tReload && x.p !== null);
    const lastPre = pre[pre.length - 1];
    const firstPost = postT[0];
    const r = {
      running,
      connectedMs,
      held,
      estop,
      sp: [sp0.sampleWidth, sp1.sampleWidth],
      prog: progBefore === null ? null : H.progBridgeOpens() - progBefore,
      ctl: ctlBefore === null ? null : controlBridgeOpens() - ctlBefore,
      continuity: lastPre && firstPost ? { lastPre: lastPre.p, firstPost: firstPost.p, dtMs: firstPost.t - lastPre.t, expect: lastPre.p + (firstPost.t - lastPre.t) / 1000 } : null,
      advancing: postT.length > 2 ? postT[postT.length - 1].p - postT[0].p : null,
      idleMs: idle,
      hold: { spanCounts: hold.spanMm / COUNT_MM, n: hold.n },
      row,
      stopAt: tStop,
    };
    say(`[LINK-08] ${JSON.stringify(r)}`);
    await v.check('HIL-LINK-08', () => {
      const problems = [];
      if (r.held !== 'control') problems.push(`after the reload the app holds ${r.held}`);
      if (r.prog) problems.push(`J1 opened ${r.prog}× (a reset)`);
      if (r.sp[0] !== r.sp[1]) problems.push(`READ 4 changed across the reload (${r.sp[0]} → ${r.sp[1]}: a restart)`);
      if (r.running === null || r.running > 3000) problems.push(`'Test: running' ${r.running === null ? 'never came back' : `came back ${ms(r.running)} after the reload`}`);
      if (!r.continuity || Math.abs(r.continuity.firstPost - r.continuity.expect) > 0.3) problems.push(`position not continuous across the reload: ${JSON.stringify(r.continuity)}`);
      if (!(r.advancing > 0.3)) problems.push(`Machine Position not advancing after the reload (${f3(r.advancing)} mm in ~1 s)`);
      if (!r.estop) problems.push('STOP is not shown');
      if (r.idleMs === null || r.idleMs > 1500) problems.push(`'Motion: disabled' + 'Test: idle' ${r.idleMs === null ? 'never came' : `after ${ms(r.idleMs)}`}`);
      if (!(r.hold.spanCounts <= 2)) problems.push(`the position moved ${r.hold.spanCounts.toFixed(1)} counts in the 3 s after (${r.hold.n} samples)`);
      const facts =
        `reload 5 s into a 20 mm @ 1 mm/s test: auto-connected on the control port with no click (J1 +${r.prog}, control bridge +${r.ctl}, ` +
        `READ 4 kept), 'Test: running' ${ms(r.running)} after the reload, position ${f3(r.continuity?.lastPre)} → ${f3(r.continuity?.firstPost)} mm ` +
        `over ${ms(r.continuity?.dtMs)} (still advancing ${f3(r.advancing)} mm/~1 s); STOP shown; one press → 'Motion: disabled' + 'Test: idle' ` +
        `in ${ms(r.idleMs)}; then ${r.hold.spanCounts.toFixed(1)} counts of drift in 3 s; History row '${r.row}'`;
      if (r.row !== 'error') problems.push(`BUG-20: the STOPped run, untracked after the reload, reads '${r.row}' (expected 'error')`);
      H.assert(problems.length === 0, `${problems.join('; ')} [${facts}]`);
      return facts;
    });
  } catch (err) {
    const stall = s ? await stallSeen(s.page) : null;
    if (stall && !v.done.has('HIL-LINK-08')) {
      v.blocked(
        'HIL-LINK-08',
        stallNote(
          stall,
          'the 20 mm @ 1 mm/s test',
          "a reload 5 s in auto-connects on the control port with no reset, 'Test: running' within about 3 s with the position still " +
            "advancing; one STOP gives 'Motion: disabled' + 'Test: idle' within about 1 s, the position holds ±2 counts for 3 s, and " +
            "the row reads 'error' (BUG-20 makes it 'completed')",
        ),
      );
    } else stopped = err;
  } finally {
    if (s) await safeStop(s.page);
    await closeAll([s]);
  }
  v.close(stopped);
}

// ═══ HIL-MAIN-TWOPORT-FLASH: FW-13 ═══

async function flashScenario(H) {
  const v = verdictBook(H, 'HIL-MAIN-TWOPORT-FLASH', ['HIL-FW-13']);
  let stopped = null;
  let session = null;
  try {
    H.assert(imageFacts(NEW_IMAGE) && imageFacts(BENCH_IMAGE), `HARNESS: missing ${NEW_IMAGE} or ${BENCH_IMAGE}`);
    session = await openFlashPage({ release: false });
    const { page, desk } = session;
    await tapPage(page);
    await connectToSil(page);
    const K = await appConsts(page);
    const progBefore = H.progBridgeOpens();
    const ctlBefore = controlBridgeOpens();
    const t0 = await pageNow(page);
    const r = await flash(page, desk, { file: NEW_IMAGE });
    await sleep(3000);
    const ctlTap = await tapSince(page, 'control', t0);
    const progTap = await tapSince(page, 'programming', t0);
    const chooser = (await chooserCalls(page)).filter((t) => t >= (r.writtenAt ?? Infinity));
    const fwProto = await textOf(page.getByTestId('fw-protocol'));
    const f = {
      targetFirst: r.targetFirst,
      target: r.target,
      confirm: r.confirm,
      seen: (r.seen ?? []).map((x) => x.text),
      end: r.end?.text ?? null,
      // From the write (the screen's 'Checking which firmware…'), as the session reconnects before the verdict line.
      reconnectMs: r.back?.connectedAt && r.end ? r.back.connectedAt - r.writtenAt : null,
      verdict: r.back?.verdict ?? null,
      held: await holdsControl(page),
      statusFw: await statusBarFw(page),
      fwProto,
      chooser: chooser.length,
      progOpens: progTap.opens,
      progLog: progBefore === null ? null : H.progBridgeOpens() - progBefore,
      ctlOpens: ctlTap.opens,
      ctlCloses: ctlTap.closes,
      ctlLog: ctlBefore === null ? null : controlBridgeOpens() - ctlBefore,
      ctlClosedBeforeJ1: ctlTap.closes && progTap.opens ? 'see times' : null,
    };
    // The session stopped before the reset: the control socket closed before J1 opened.
    // (the page's close() call, and the store's 'disconnected', against the J1 socket's creation: the close event
    // itself waits for the bridge's handshake.)
    const times = await page.evaluate(() => ({
      cCall: window.__ptap.control.closeCalls.slice(),
      cClose: window.__ptap.control.closes.slice(),
      pOpen: window.__ptap.programming.opens.slice(),
      conn: (window.__fl?.conn ?? []).slice(),
    }));
    const firstJ1 = times.pOpen.find((x) => x >= t0);
    const callBefore = times.cCall.find((x) => x >= t0);
    const storeOff = times.conn.find((c) => c.c === 'disconnected' && c.at >= t0 - 50)?.at ?? null;
    f.stopBeforeReset = firstJ1 ? { closeCallMs: callBefore ? Math.round(firstJ1 - callBefore) : null, storeOffMs: storeOff ? Math.round(firstJ1 - storeOff) : null } : null;
    f.ctlClosedBeforeJ1 = firstJ1 ? callBefore !== undefined && callBefore <= firstJ1 && storeOff !== null && storeOff <= firstJ1 + 5 : null;
    say(`[FW-13] ${JSON.stringify(f)}`);
    // Back to the bench image the same way.
    const back = await flash(page, desk, { file: BENCH_IMAGE });
    const backFw = back.back?.readFw ?? back.back?.fw ?? null;
    await v.check('HIL-FW-13', () => {
      const problems = [];
      if (f.target !== 'USB 0403:6015' || f.targetFirst !== 'USB 0403:6015') problems.push(`flash-target read '${f.targetFirst}' / '${f.target}'`);
      if (!f.confirm || !f.confirm.includes(`"${basename(NEW_IMAGE)}"`) || !f.confirm.includes('USB 0403:6015')) problems.push(`the confirm reads ${JSON.stringify(f.confirm)}`);
      if (f.ctlClosedBeforeJ1 !== true) problems.push(`the control session was not stopped before J1 opened (${JSON.stringify(f.stopBeforeReset)})`);
      const want = [/^Resetting the board…$/, /^Uploading… \d+%$/, /^Writing flash… about \d+s\. Do not disconnect or reset the board\.$/];
      for (const re of want) if (!f.seen.some((x) => re.test(x))) problems.push(`flash-status never read ${re}`);
      if (!f.end || !WROTE.test(f.end) || WROTE.exec(f.end)[2] !== 'hil-fw02') problems.push(`it ended '${f.end}' (want 'Wrote … bytes to flash. The board now runs firmware hil-fw02.')`);
      if (f.reconnectMs === null || f.reconnectMs < 1000 || f.reconnectMs > 5000) problems.push(`the session came back ${ms(f.reconnectMs)} after the write (want about 1.5 s)`);
      if (f.held !== 'control') problems.push(`after the flash the app holds ${f.held}`);
      if (f.chooser) problems.push(`the chooser was asked ${f.chooser}× after the flash`);
      if (f.statusFw !== 'hil-fw02') problems.push(`the status bar reads fw ${f.statusFw}, not hil-fw02`);
      if (f.fwProto !== `${K.protocol} · this app speaks ${K.protocol}`) problems.push(`fw-protocol reads '${f.fwProto}'`);
      if (f.progOpens !== 1 || (f.progLog !== null && f.progLog !== 1)) problems.push(`J1 opened ${f.progOpens}× (bridge log +${f.progLog}), want exactly 1`);
      if (f.ctlCloses < 1 || f.ctlOpens !== 1 || (f.ctlLog !== null && f.ctlLog !== 1)) problems.push(`control port: ${f.ctlCloses} close(s), ${f.ctlOpens} open(s) (bridge log +${f.ctlLog})`);
      if (backFw !== BENCH_FW) problems.push(`HARNESS: flashing ${BENCH_FW} back gave ${backFw}`);
      const facts =
        `flash-target 'USB 0403:6015' (not the held 0403:6001); confirm "${(f.confirm ?? '').split('\n')[0]}"; the session stopped before J1 opened (control close() ${f.stopBeforeReset?.closeCallMs} ms and ` +
        `the store's 'disconnected' ${f.stopBeforeReset?.storeOffMs} ms before the J1 socket); ` +
        `${f.seen.filter((x) => !/^Uploading… [1-9]/.test(x) || /100%/.test(x)).join(' → ')}; back on the control port ${ms(f.reconnectMs)} after ` +
        `the write, no chooser; 'fw ${f.statusFw}', fw-protocol '${f.fwProto}'; J1 opened ${f.progOpens}× (bridge +${f.progLog}), control port ` +
        `${f.ctlCloses} close + ${f.ctlOpens} open (bridge +${f.ctlLog}); ${BENCH_FW} flashed back the same way (${backFw})`;
      H.assert(problems.length === 0, `${problems.join('; ')} [${facts}]`);
      return facts;
    });
  } catch (err) {
    stopped = err;
  } finally {
    try {
      const r = await ensureBench(session ? [session] : []);
      say(`bench: ${r.notes.join('; ')}`);
    } catch (err) {
      stopped = stopped ?? err;
    }
  }
  v.close(stopped);
}

// ═══ HIL-MAIN-TWOPORT-OLDFW: FW-15, FW-16 ═══

async function oldFwScenario(H) {
  const v = verdictBook(H, 'HIL-MAIN-TWOPORT-OLDFW', ['HIL-FW-15', 'HIL-FW-16']);
  let stopped = null;
  const live = [];
  let session = null;
  try {
    H.assert(imageFacts(OLD_IMAGE) && imageFacts(BENCH_IMAGE), `HARNESS: missing ${OLD_IMAGE} or ${BENCH_IMAGE}`);
    // ── FW-15 (a): the two-port image, connected on the control port, J1 never granted ──
    const sa = await tapped({ granted: ['control'] });
    live.push(sa);
    await connectToSil(sa.page);
    await sa.page.goto(`${APP_URL}#/firmware`);
    const fa = { connected: await settledText(sa.page.getByTestId('flash-target')) };
    await sa.page.goto(`${APP_URL}#/connect`);
    await press(sa.page.getByRole('button', { name: 'Disconnect' }));
    await sa.page.locator('.statusbar .dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
    await sa.page.goto(`${APP_URL}#/firmware`);
    fa.disconnected = await settledText(sa.page.getByTestId('flash-target'));
    await sa.browser.close().catch(() => {});
    live.splice(live.indexOf(sa), 1);

    // ── FW-16: v0.14 (a single-port image) flashed from the app ──
    session = await openFlashPage({ release: false });
    const { page, desk } = session;
    await tapPage(page);
    await connectToSil(page);
    await recordToasts(page);
    const K = await appConsts(page);
    await startStatusRecorder(page, 'f16');
    const r1 = await flash(page, desk, { file: OLD_IMAGE, reconnectMs: 30_000 });
    // From the write: the session reconnects (and is found unanswered) before the verdict line.
    const t1 = r1.writtenAt ?? Date.now();
    const bannerSeen = await within(async () => (await page.locator('[data-testid="firmware-compat"][data-kind="unanswered"]').count()) > 0, 40_000, 200);
    const recAll16 = await stopStatusRecorder(page, 'f16');
    const rec16 = recAll16.filter((x) => x.t >= t1);
    const tEn = await pageNow(page);
    const enable = await page.evaluate(async (store) => (await (await import(store)).useStore.getState().setMotionEnabled(true)).outcome === 'accepted', STORE);
    await sleep(400);
    const f16 = {
      end: r1.end?.text ?? null,
      error: r1.end?.error ?? null,
      back: r1.back ? { verdict: r1.back.verdict, timedOut: r1.back.timedOut ?? false, held: await holdsControl(page) } : null,
      notResponding: rec16.find((x) => x.resp.includes('Not responding')) ? Math.round(rec16.find((x) => x.resp.includes('Not responding')).t - t1) : null,
      checking: rec16.find((x) => x.kind === 'checking') ? Math.round(rec16.find((x) => x.kind === 'checking').t - t1) : null,
      unanswered: rec16.find((x) => x.kind === 'unanswered') ? Math.round(rec16.find((x) => x.kind === 'unanswered').t - t1) : null,
      bannerSeen: Boolean(bannerSeen),
      enable,
      toasts: (await toastsSince(page, tEn)).map((x) => x.msg),
    };
    // ── FW-15 (b): the app on J1 (v0.14's port), the control FTDI also granted ──
    await page.goto(`${APP_URL}#/connect`);
    await press(page.getByRole('button', { name: 'Disconnect' }));
    await page.locator('.statusbar .dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
    const j1Row = page.locator('.row', { hasText: /USB 403:6015/ }).filter({ has: page.getByTestId('connect-granted') });
    await press(j1Row.getByTestId('connect-granted'));
    // On the marked programming port Connect asks first (CONN-14 grades that).
    await confirmProgrammingPort(page, H, null);
    await page.locator('.dot.connected').waitFor({ timeout: 15_000 });
    const fb = { held: await holdsControl(page) };
    await sleep(2000);
    await page.goto(`${APP_URL}#/firmware`);
    fb.target = await settledText(page.getByTestId('flash-target'));
    await page.getByTestId('firmware-file').setInputFiles(BENCH_IMAGE);
    await page.getByTestId('firmware-source').getByText(basename(BENCH_IMAGE)).waitFor({ timeout: 5000 });
    const nb = desk.seen.length;
    desk.disarm();
    if (await page.getByTestId('flash-firmware').isEnabled()) {
      await press(page.getByTestId('flash-firmware'));
      fb.confirm = (await desk.next(nb, 5000))?.message ?? null;
    } else fb.confirm = '(Write to flash disabled)';
    fb.statusAfter = await textOf(page.getByTestId('flash-status'));
    await page.goto(`${APP_URL}#/connect`);
    await press(page.getByRole('button', { name: 'Disconnect' }));
    await page.locator('.statusbar .dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });

    // ── FW-16, the way back: on the (silent) control port, the MaD image over J1 ──
    const q = await connectQuiet(page);
    const r2 = await flash(page, desk, { file: BENCH_IMAGE });
    const fwProto = await textOf(page.getByTestId('fw-protocol'));
    f16.wayBack = {
      quietVerdict: q.verdict,
      target: r2.target,
      end: r2.end?.text ?? null,
      verdict: r2.back?.verdict ?? null,
      fw: r2.back?.readFw ?? r2.back?.fw ?? null,
      fwProto,
    };
    keepArtifact('HIL-MAIN-TWOPORT-OLDFW.fw16', { writtenAt: t1, rec: recAll16, f16 });
    say(`[FW-15] ${JSON.stringify({ fa, fb })}`);
    say(`[FW-16] ${JSON.stringify(f16)}`);

    await v.check('HIL-FW-16', () => {
      const problems = [];
      if (!f16.end) problems.push('HARNESS: the v0.14 flash did not end');
      // v0.14 never answers on the control port, so the reconnect reads no version and the write is not claimed.
      else if (!NO_VERSION.test(f16.end) || f16.error !== true) {
        problems.push(
          `NEW BUG (safe expectation): after writing v0.14, which answers only on J1, the flash ended '${f16.end}' ` +
            `(${f16.error ? 'error style' : 'not the error style'}), not the error "Sent N bytes to the board's flash loader, but afterwards ` +
            'the board did not report its firmware version, so the new firmware is not confirmed." (flashCheck.ts judgeFlash)',
        );
      }
      if (!f16.back || f16.back.held !== 'control') problems.push(`after the flash the app holds ${f16.back?.held}`);
      if (f16.notResponding === null) problems.push("'Not responding' never showed");
      if (f16.checking === null || f16.unanswered === null) {
        problems.push(
          `the banner went checking ${f16.checking} → unanswered ${f16.unanswered} (a direct look ${f16.bannerSeen ? 'saw' : 'never saw'} ` +
            "data-kind='unanswered'; the recorder's rows: artifacts/HIL-MAIN-TWOPORT-OLDFW.fw16.json)",
        );
      }
      if (f16.enable !== false || !f16.toasts.includes(K.unanswered)) problems.push(`Enable: ${f16.enable}, toasts ${JSON.stringify(f16.toasts)}`);
      const w = f16.wayBack;
      if (w.target !== 'USB 0403:6015' || w.verdict !== 'ok' || w.fw !== BENCH_FW || w.fwProto !== `${K.protocol} · this app speaks ${K.protocol}`) {
        problems.push(`the way back: ${JSON.stringify(w)}`);
      }
      const facts =
        `v0.14-release.bin (${imageFacts(OLD_IMAGE).size} bytes) taken as a file; the flash ended "${f16.end ?? ''}"` +
        `${f16.error ? ' (error style)' : ''}; back on the control port ${f16.back?.held}: 'Not responding' at ` +
        `${ms(f16.notResponding)}, banner checking (${ms(f16.checking)}) → unanswered (${ms(f16.unanswered)} after the write: 4 version tries, ` +
        `then the 4 device_info tries, firmwareCheck.ts:58-63); Enable refused with the ` +
        `unanswered sentence; the way back: '${w.target}' (the non-held port), ${BENCH_FW} → '${w.fwProto}'`;
      H.assert(problems.length === 0, `${problems.join('; ')} [${facts}]`);
      return facts;
    });

    await v.check('HIL-FW-15', () => {
      const problems = [];
      const proposesControl = (t) => /0403:6001/.test(t) || /then flash it/.test(t);
      if (proposesControl(fa.connected)) problems.push(`(a) connected on the only (control) port, flash-target: '${fa.connected}' (it offers to flash that port once disconnected)`);
      if (proposesControl(fa.disconnected)) problems.push(`(a) after Disconnect flash-target: '${fa.disconnected}' (the control adapter, which has no RESn wiring)`);
      if (fb.held !== 'programming') problems.push(`HARNESS: (b) the app holds ${fb.held}, not J1`);
      // (b) holds J1 itself: disconnecting and flashing the held port is the programming port.
      if (/0403:6001/.test(fb.target) || /0403:6001/.test(fb.confirm ?? '')) problems.push(`(b) on J1 with v0.14, flash-target: '${fb.target}', confirm ${JSON.stringify(fb.confirm)}`);
      const facts = `(a) '${fa.connected}' → after Disconnect '${fa.disconnected}'; (b) app on J1 (v0.14): '${fb.target}', Write to flash asks ${JSON.stringify((fb.confirm ?? '').split('\n')[0])} (dismissed)`;
      if (problems.length) problems.push('NEW BUG: the Firmware page proposes the control adapter, which cannot reach the boot ROM, whenever J1 is not a candidate (portPref.ts:86-91 takes any one non-held port)');
      H.assert(problems.length === 0, `${problems.join('; ')} [${facts}]`);
      return facts;
    });
  } catch (err) {
    stopped = err;
  } finally {
    await closeAll(live);
    try {
      const r = await ensureBench(session ? [session] : []);
      say(`bench: ${r.notes.join('; ')}`);
    } catch (err) {
      stopped = stopped ?? err;
    }
  }
  v.close(stopped);
}

/** Takes the runner's helpers `H` (e2e/run-all.mjs, `HIL_HELPERS`). */
export default function scenarios(H) {
  return [
    {
      id: 'HIL-MAIN-TWOPORT-PORTS',
      name: 'Two ports: the hints and marks, the manifest, a flash refused on the held port, auto-reconnect between look-alike ports',
      run: () => portsScenario(H),
    },
    {
      id: 'HIL-MAIN-TWOPORT-J1',
      name: 'Two ports: Connect on the programming port restarts the machine and finds no protocol',
      opensProgrammingPort: true,
      run: () => j1ConnectScenario(H),
    },
    {
      id: 'HIL-MAIN-TWOPORT-REBOOT',
      name: 'Two ports: the reboot command and Reboot now; the J1 debug log names the version',
      opensProgrammingPort: true,
      run: () => rebootScenario(H),
    },
    {
      id: 'HIL-MAIN-TWOPORT-BUSY',
      name: 'Two ports: the reboot command while a test runs and while a program uploads',
      run: () => busyScenario(H),
    },
    {
      id: 'HIL-MAIN-TWOPORT-RELOAD',
      name: 'Two ports: a reload mid-test reconnects with no reset, and STOP stops it',
      run: () => reloadScenario(H),
    },
    {
      id: 'HIL-MAIN-TWOPORT-FLASH',
      name: 'Two ports: a flash over J1, and the session back on the control port by itself',
      opensProgrammingPort: true,
      run: () => flashScenario(H),
    },
    {
      id: 'HIL-MAIN-TWOPORT-OLDFW',
      name: 'Two ports: a single-port image flashed from the app, and the programming port offered when J1 is not a candidate',
      opensProgrammingPort: true,
      run: () => oldFwScenario(H),
    },
  ];
}
