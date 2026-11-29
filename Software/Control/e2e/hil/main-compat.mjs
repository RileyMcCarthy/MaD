/* global window, document, localStorage, console, process, URL, fetch */
/**
 * HIL-MAIN-COMPAT: what main's compatibility handshake (#357, #359) does with
 * firmware it cannot drive, on the real machine (e2e/hil/behaviours.json,
 * scenario NEW:HIL-MAIN-COMPAT).
 *
 *   HIL-MAIN-COMPAT-AHEAD   firmware a protocol ahead on the dev server: the     HIL-COMPAT-18, -23
 *                           banner, Install firmware for this app, Install
 *                           recommended written over J1, back on the control
 *                           port with the ok verdict
 *   HIL-MAIN-COMPAT-HOSTED  the app built and served as a hosted release:        HIL-COMPAT-19, -20,
 *                           the release list read, unreadable, without a match,  -21, -22, HIL-SET-09
 *                           on its way; app-info.json and the Pages assembly
 *   HIL-MAIN-COMPAT-OLD     firmware-v0.15 (protocol 2) and v0.14 written over   HIL-COMPAT-16, -17
 *                           J1: the too-old verdict with its number, every
 *                           motion control refused, and Read zero on both
 *
 * The bench (main's two ports): the app's session is on the control port (the
 * bench FTDI, 0403:6001, on P53/P55), which has no reset line; J1 (0403:6015)
 * is the programming port, whose every open resets the P2.
 *
 * Firmware one protocol ahead is made in the page (new-compat-lib.mjs
 * installMainTap): the app's READ device_info (5) is kept from the board and
 * answered with protocol 5 at the next frame boundary; every other byte is the
 * board's. The tap clears that answer when J1 opens (clearReadsOnProg), so
 * the firmware a flash writes answers for itself.
 *
 * firmware-v0.15 is protocol 2. Its release images talk on P30/P32 (-MaDEdge)
 * or J1 (-P2Eval), which the bench FTDI does not reach, so HIL-MAIN-COMPAT-OLD
 * writes a BENCH build of the firmware-v0.15 tag: env MaDEdge (MAIN on the
 * RPi pins at 2 Mbaud, ENABLE_DEBUG_SERIAL) with HW_PIN_RPI_RX/TX moved from
 * 30/32 to 53/55, stamped '0.15-bench' (E2E_HIL_FW_DIR/v0.15-bench.bin;
 * built from `git archive firmware-v0.15` with Protocol/ProtoEmb at the tag's
 * pinned 35573ac, nothing else changed). v0.14-release.bin talks on J1 only,
 * so it is silent on the control port. The scenario leaves the bench image in
 * flash, read back on a fresh connect, and the bench profile on the card.
 *
 * Moves: none. Motion is refused throughout; it is turned off in a finally.
 */
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  chromium,
  newSilPage,
  connectToSil,
  installFakeSerial,
  installOpfsDataDir,
  hilSerialArg,
  press,
  enableMotion,
  awaitResponding,
  boardGrantedPort,
  markAppLog,
  waitPageTime,
  APP_URL,
  OPFS_DIR,
  DEVICE_WAIT_MS,
} from '../fixtures.mjs';
import { readProfile, writeProfile, profileDiff } from '../hil-profile.mjs';
import {
  BENCH_FW,
  BENCH_IMAGE,
  FW_DIR,
  OLD_IMAGE,
  SAME_VERSION,
  checkProfile,
  dialogDesk,
  ensureBench,
  flash,
  imageFacts,
  openPage,
  portFacts,
  releaseEntry,
  serveReleases,
} from './fw-flash-lib.mjs';
import { buildVersionedBundle } from './ui-workflows-lib.mjs';
import { lin, sampleProfile, seed, selectProfiles } from './link-sd-lib.mjs';
import {
  CONTROL_DIR,
  PKG_VERSION,
  SAY,
  TAP_ARG,
  banner,
  bannerOf,
  bannerSeen,
  bannerText,
  claim,
  classOf,
  clearToasts,
  deviceInfoPayload,
  installMainTap,
  ledger,
  logNow,
  motionOff,
  msg,
  oneLine,
  pageNow,
  pick,
  protocolNumbers,
  say,
  serveHosted,
  sleep,
  tapGet,
  tapLog,
  tapSet,
  toastsOf,
  txOf,
  until,
  watchBanner,
} from './new-compat-lib.mjs';

const P = protocolNumbers();
const AHEAD = P.app + 1;
const MOTION_TX = ['WRITE_MANUAL_MOVE', 'WRITE_TEST_MOVE', 'WRITE_TEST_RUN', 'WRITE_TEST_WAVEFORM'];
const V015_IMAGE = process.env.E2E_HIL_V015_IMAGE || join(FW_DIR, 'v0.15-bench.bin');
const JOG_REJECTED = 'Jog was rejected by the machine.';

/** The bench's own image as the recommended release for this app's protocol, and one for protocol 5 that must never be fetched. */
function servedReleases() {
  const bench = imageFacts(BENCH_IMAGE);
  if (!bench) throw new Error(`HARNESS: the bench image ${BENCH_IMAGE} is missing`);
  const aheadBody = Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 13 + 5) & 0xff));
  const aheadFacts = { size: aheadBody.length, sha256: createHash('sha256').update(aheadBody).digest('hex') };
  return [
    { entry: releaseEntry('0.99', AHEAD, aheadFacts, { publishedAt: '2026-12-01T00:00:00Z' }), body: aheadBody },
    { entry: releaseEntry(BENCH_FW, P.app, bench, { publishedAt: '2026-11-01T00:00:00Z' }), body: readFileSync(BENCH_IMAGE) },
  ];
}

/** The first connect of a page (Connect's primary button: the chooser gives the control port). */
async function connectFirst(page) {
  if (!new URL(page.url()).hash.startsWith('#/connect')) await page.goto(`${new URL(page.url()).origin}${new URL(page.url()).pathname}#/connect`);
  await press(page.getByTestId('connect-device'));
  await page.locator('.dot.connected').waitFor({ timeout: 15_000 });
}

/** Disconnect from the Connect screen. */
async function disconnect(page, base) {
  await page.goto(`${base}#/connect`);
  await press(page.getByRole('button', { name: 'Disconnect', exact: true }));
  await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
}

/** A later connect: the granted control port's Connect (no reset). */
async function reconnect(page, base) {
  await page.goto(`${base}#/connect`);
  await press(boardGrantedPort(page));
  await page.locator('.dot.connected').waitFor({ timeout: 15_000 });
}

// ═══ HIL-MAIN-COMPAT-AHEAD: COMPAT-18, COMPAT-23 ═══════════════════════════

async function aheadScenario(H) {
  const ID = 'HIL-MAIN-COMPAT-AHEAD';
  const v = H.verdicts(ID);
  const L = ledger(v, ['HIL-COMPAT-18', 'HIL-COMPAT-23']);
  const c18 = claim('HIL-COMPAT-18');
  const c23 = claim('HIL-COMPAT-23');
  let session = null;
  let benchNote = '';
  let benchError = null;
  let fatal = '';
  try {
    session = await newSilPage();
    const { page } = session;
    await page.addInitScript(installMainTap, TAP_ARG);
    const desk = dialogDesk(page);
    const served = await serveReleases(page, servedReleases());
    await page.goto(`${APP_URL}#/connect`);
    await markAppLog(page, `scenario ${ID}`);
    await tapSet(page, { reads: { 5: deviceInfoPayload(AHEAD) } });
    await connectFirst(page);
    await page.evaluate(() => {
      window.__sameDocument = true;
    });

    // ── HIL-COMPAT-18 ──
    await c18.step('the appTooOld banner on the dev server', async () => {
      await bannerOf(page, 'appTooOld').waitFor({ timeout: DEVICE_WAIT_MS });
      await banner(page).filter({ hasText: SAY.none(AHEAD) }).waitFor({ timeout: DEVICE_WAIT_MS });
      const text = await bannerText(page);
      const want = `${SAY.appTooOld(AHEAD, P.app)} ${SAY.none(AHEAD)}`;
      if (text !== want) throw new Error(`the banner reads '${text}', want '${want}'`);
      const opens = { release: await page.getByTestId('open-app-release').count(), latest: await page.getByTestId('open-latest-app').count() };
      if (opens.release || opens.latest) throw new Error(`open buttons rendered on the dev server: ${JSON.stringify(opens)}`);
      const install = page.getByTestId('install-app-firmware');
      const label = oneLine(await install.textContent());
      const cls = await classOf(install);
      if (label !== 'Install firmware for this app' || !cls.includes('primary')) throw new Error(`install-app-firmware reads '${label}', class '${cls.join(' ')}'`);
      return `'${text}'; no open-app-release, no open-latest-app; '${label}' primary`;
    });
    await c18.step('Install firmware for this app → #/firmware', async () => {
      await page.goto(`${APP_URL}#/control`);
      await press(page.getByTestId('install-app-firmware'));
      await until('#/firmware', async () => new URL(page.url()).hash === '#/firmware', 5000);
      await page.getByRole('heading', { name: 'Firmware', exact: true }).waitFor({ timeout: 5000 });
      const gone = (await page.getByTestId('install-app-firmware').count()) === 0;
      const stays = (await bannerOf(page, 'appTooOld').count()) === 1;
      const row = page.getByTestId('fw-protocol');
      await row.filter({ hasText: `${AHEAD} · this app speaks ${P.app}` }).waitFor({ timeout: DEVICE_WAIT_MS });
      const rowText = oneLine(await row.textContent());
      const rowCls = await classOf(row);
      const install = page.getByTestId('install-recommended');
      await install.filter({ hasText: `Install recommended firmware (${BENCH_FW})` }).waitFor({ timeout: DEVICE_WAIT_MS });
      const installCls = await classOf(install);
      const source = oneLine(await page.getByTestId('firmware-source').textContent());
      const latest = oneLine(await page.getByTestId('fw-latest').textContent());
      const problems = [];
      if (!gone) problems.push('install-app-firmware is still on the Firmware screen');
      if (!stays) problems.push('the appTooOld banner left with the navigation');
      if (rowText !== `${AHEAD} · this app speaks ${P.app}` || !rowCls.includes('error')) problems.push(`fw-protocol '${rowText}' class '${rowCls.join(' ')}'`);
      if (!installCls.includes('primary')) problems.push(`Install recommended is not primary ('${installCls.join(' ')}')`);
      if (!source.startsWith(`${BENCH_FW} (recommended release)`) || source.includes('0.99')) problems.push(`Will flash reads '${source}'`);
      if (latest.includes('0.99')) problems.push(`Recommended names the protocol-${AHEAD} release: '${latest}'`);
      if (!(await page.evaluate(() => window.__sameDocument === true))) problems.push('the page reloaded');
      if ((await page.locator('.dot.connected').count()) !== 1) problems.push('the session dropped');
      if (problems.length) throw new Error(problems.join('; '));
      return `hash #/firmware, the button gone there, the banner stays; fw-protocol '${rowText}' (error); 'Install recommended firmware (${BENCH_FW})' primary; Will flash '${source}'; Recommended '${latest}'; no reload, still connected`;
    });
    await c18.step('no page errors', async () => {
      if (session.errors.length) throw new Error(`page errors: ${session.errors.join('; ')}`);
    });
    L.claim(c18);

    // ── HIL-COMPAT-23: Install recommended over J1, back on the control port ──
    const start = await portFacts(page);
    const fetchedBefore = served.fetched.length;
    await tapSet(page, { clearReadsOnProg: true });
    const r = await flash(page, desk, { recommended: true });
    say(`COMPAT-23 flash: ${JSON.stringify({ confirm: r.confirm, end: r.end?.text, back: r.back && { verdict: r.back.verdict, fw: r.back.readFw ?? r.back.fw, timedOut: r.back.timedOut } })}`);
    await c23.step('Install recommended leads and its confirm names the release and J1', async () => {
      const problems = [];
      if (r.button !== `Install recommended firmware (${BENCH_FW})` || !r.buttonPrimary) problems.push(`the button read '${r.button}' (primary ${r.buttonPrimary})`);
      if (!r.confirm || !r.confirm.includes(`MaD-Firmware-${BENCH_FW}.bin`) || !r.confirm.includes('USB 0403:6015')) problems.push(`the confirm said ${JSON.stringify(r.confirm)}`);
      if (problems.length) throw new Error(problems.join('; '));
      return `'${r.button}' primary; confirm "${oneLine(r.confirm)}"`;
    });
    await c23.step('the flash writes and the app comes back on the control port, ok', async () => {
      const problems = [];
      // The bench already runs BENCH_FW (only device_info is faked), so the board reports the version it ran before.
      if (!r.end || r.end.error || SAME_VERSION.exec(r.end.text)?.[2] !== BENCH_FW) problems.push(`the flash ended "${r.end?.text ?? '(did not end)'}"`);
      const b = r.back;
      if (!b || b.timedOut) problems.push(`no reconnect by itself (${JSON.stringify(b?.conn ?? [])})`);
      else {
        if (b.verdict !== 'ok') problems.push(`the reconnect's verdict is ${b.verdict}`);
        if ((b.readFw ?? b.fw) !== BENCH_FW) problems.push(`the board reports ${b.readFw ?? b.fw}`);
      }
      const end = await portFacts(page);
      const progOpened = end.opens.programming - start.opens.programming;
      if (progOpened !== 1) problems.push(`J1 was opened ${progOpened} times`);
      if (end.held !== '0403:6001') problems.push(`the session holds ${end.held}, not the control port`);
      if (await banner(page).count()) problems.push(`the banner stayed: '${await bannerText(page)}'`);
      const row = page.getByTestId('fw-protocol');
      const rowText = oneLine(await row.textContent());
      const rowCls = await classOf(row);
      if (rowText !== `${P.app} · this app speaks ${P.app}` || rowCls.includes('error')) problems.push(`fw-protocol '${rowText}' class '${rowCls.join(' ')}'`);
      const fetched = served.fetched.slice(fetchedBefore);
      if (served.fetched.some((f) => f.includes('0.99'))) problems.push(`the protocol-${AHEAD} image was fetched (${JSON.stringify(served.fetched)})`);
      if (!(await page.evaluate(() => window.__sameDocument === true))) problems.push('the page reloaded');
      if (problems.length) throw new Error(problems.join('; '));
      return (
        `'${r.end.text.slice(0, 50)}…'; J1 opened once; reconnected by itself ${((b.connectedAt - r.writtenAt) / 1000).toFixed(1)} s after the write on ${end.held}, ` +
        `verdict ok, fw ${b.readFw ?? b.fw}; no banner; fw-protocol '${rowText}'; fetched ${JSON.stringify(fetched)}`
      );
    });
    await c23.step('Enable motion reaches Motion: enabled', async () => {
      await page.goto(`${APP_URL}#/control`);
      await enableMotion(page);
      await motionOff(page);
      await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
      return "'Motion: enabled', then off";
    });
    L.claim(c23);
  } catch (err) {
    fatal = msg(err);
    console.log(`    ! stopped: ${fatal}`);
    if (!L.has('HIL-COMPAT-18')) {
      c18.bad.push(`scenario stopped: ${fatal}`);
      L.claim(c18);
    }
    if (!L.has('HIL-COMPAT-23')) {
      c23.bad.push(`scenario stopped: ${fatal}`);
      L.claim(c23);
    }
  } finally {
    if (session) {
      await motionOff(session.page);
      await session.browser.close().catch(() => {});
    }
    try {
      const back = await ensureBench([]);
      benchNote = back.notes.join('; ');
      say(`bench: ${benchNote}`);
    } catch (err) {
      benchError = err;
      say(`bench NOT restored: ${msg(err)}`);
    }
    L.finish(fatal);
  }
  if (benchError) throw benchError;
  v.settle();
}

// ═══ HIL-MAIN-COMPAT-HOSTED: COMPAT-19..22, SET-09 ═════════════════════════

/** Versions on the site for COMPAT-19 and the second half of -20, newest first. */
const LIST_WITH_MATCH = () => ({
  latest: '9.9.9',
  versions: [
    { version: '9.9.9', publishedAt: '2026-12-03T00:00:00Z', protocolVersion: AHEAD + 1 },
    { version: '9.9.8', publishedAt: '2026-12-02T00:00:00Z', protocolVersion: AHEAD },
    { version: '9.9.7', publishedAt: '2026-12-01T00:00:00Z', protocolVersion: AHEAD },
    { version: PKG_VERSION, publishedAt: '2026-11-06T00:00:00Z', protocolVersion: P.app },
    { version: '0.4.2', publishedAt: '2026-10-28T00:00:00Z' },
  ],
});
/** COMPAT-21: readable, no release records protocol 5; the newest records none at all. */
const LIST_NO_MATCH = () => ({
  latest: '9.9.9',
  versions: [
    { version: '9.9.9', publishedAt: '2026-12-03T00:00:00Z' },
    { version: '9.9.7', publishedAt: '2026-12-01T00:00:00Z', protocolVersion: AHEAD + 1 },
    { version: PKG_VERSION, publishedAt: '2026-11-06T00:00:00Z', protocolVersion: P.app },
    { version: '0.4.2', publishedAt: '2026-10-28T00:00:00Z' },
  ],
});

/** Init script: count the page's own fetches (a failed request the browser retries is still one fetch of the app's). */
function installFetchCount() {
  const orig = window.fetch.bind(window);
  window.__fetches = [];
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : (input?.url ?? String(input));
    window.__fetches.push({ url: String(url), t: Date.now() });
    return orig(input, init);
  };
}

/** How many times this document fetched /app/versions.json. */
const versionFetches = (page) => page.evaluate(() => (window.__fetches ?? []).filter((f) => /\/app\/versions\.json(\?|$)/.test(new URL(f.url, window.location.href).pathname)).length);

/** The hosted copy's connection, read from the page itself (a release build has no /src modules to import). */
const hostedFacts = (page) =>
  page.evaluate(() => ({
    dot: document.querySelector('.dot.connected') ? 'connected' : document.querySelector('.dot.disconnected') ? 'disconnected' : 'other',
    serialPref: localStorage.getItem('mad.serialPref'),
    banner: document.querySelector('[data-testid="firmware-compat"]')?.getAttribute('data-kind') ?? null,
    status: (document.querySelector('.statusbar')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
  }));

/** A fresh context (its own storage) on the hosted release, both ports granted, tapped. */
async function hostedPage(browser, release) {
  const context = await browser.newContext();
  await context.addInitScript(installFakeSerial, hilSerialArg());
  await context.addInitScript(installOpfsDataDir, OPFS_DIR);
  await context.addInitScript(installMainTap, TAP_ARG);
  await context.addInitScript(installFetchCount);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${release}#/connect`);
  await page.locator('nav.nav').waitFor({ timeout: DEVICE_WAIT_MS });
  return { context, page, errors };
}

/** Close every hosted context still open. */
async function closeHosted(live) {
  for (const s of live.splice(0)) await s.context.close().catch(() => {});
}

/** Connect with device_info answered as protocol 5 (made in the page). */
async function connectAhead(page) {
  await tapSet(page, { reads: { 5: deviceInfoPayload(AHEAD) } });
  await connectFirst(page);
  await bannerOf(page, 'appTooOld').waitFor({ timeout: DEVICE_WAIT_MS });
}

/** close (of the control socket) after `t`, and before the page hide that follows it. */
async function closeBeforeHide(page, t) {
  const rows = (await tapLog(page)).filter((x) => x.t >= t);
  const close = rows.findIndex((x) => x.what === 'close');
  const hide = rows.findIndex((x) => x.what === 'pagehide');
  return { ok: close >= 0 && hide >= 0 && close < hide, rows: rows.map((x) => x.what) };
}

/** SET-09's Pages assembly: the build's own app-info.json carried into versions.json, a release without it listed with no protocol. */
async function assemblyCheck(builtDir) {
  const work = join(tmpdir(), `mad-hil-set09-${process.pid}-${Date.now()}`);
  mkdirSync(work, { recursive: true });
  try {
    const zips = join(work, 'zips');
    mkdirSync(zips);
    execFileSync('zip', ['-qr', join(zips, `mad-control-v${PKG_VERSION}.zip`), '.'], { cwd: builtDir });
    const bare = join(work, 'bare');
    cpSync(builtDir, bare, { recursive: true });
    rmSync(join(bare, 'app-info.json'), { force: true });
    execFileSync('zip', ['-qr', join(zips, 'mad-control-v0.4.2.zip'), '.'], { cwd: bare });
    const bundled = join(work, 'assemble.mjs');
    execFileSync(join(CONTROL_DIR, 'node_modules', '.bin', 'esbuild'), [
      join(CONTROL_DIR, 'tools', 'assemble-pages-app.mts'),
      '--bundle', '--platform=node', '--format=esm', '--packages=external', `--outfile=${bundled}`, '--log-level=warning',
    ], { cwd: CONTROL_DIR });
    // The module runs its CLI on import unless VITEST is set (assemble-pages-app.mts:233).
    const was = process.env.VITEST;
    process.env.VITEST = '1';
    let mod;
    try {
      mod = await import(pathToFileURL(bundled).href);
    } finally {
      if (was === undefined) delete process.env.VITEST;
      else process.env.VITEST = was;
    }
    const out = join(work, 'site-app');
    const lines = [];
    await mod.assemble({
      out,
      listReleases: () => mod.releasesFromDir(zips),
      fetchFirmware: async () => ({
        latest: { tag: 'firmware-vhil', assetName: 'MaD-Firmware-hil.bin' },
        manifest: { releases: [] },
        files: new Map(),
        warnings: [],
      }),
      log: (line) => lines.push(line),
    });
    return { versions: JSON.parse(readFileSync(join(out, 'versions.json'), 'utf8')), log: lines };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function hostedScenario(H) {
  const ID = 'HIL-MAIN-COMPAT-HOSTED';
  const v = H.verdicts(ID);
  const IDS = ['HIL-SET-09', 'HIL-COMPAT-19', 'HIL-COMPAT-20', 'HIL-COMPAT-21', 'HIL-COMPAT-22'];
  const L = ledger(v, IDS);
  let browser = null;
  let srv = null;
  let fatal = '';
  const live = [];
  try {
    // ── HIL-SET-09: the release build's app-info.json, and the Pages assembly ──
    const built = buildVersionedBundle(PKG_VERSION);
    say(`release bundle /app/v${PKG_VERSION}/: ${built.note}`);
    const s09 = claim('HIL-SET-09');
    await s09.step('dist/app-info.json', async () => {
      const file = join(built.dir, 'app-info.json');
      if (!existsSync(file)) throw new Error('the build wrote no app-info.json');
      const info = JSON.parse(readFileSync(file, 'utf8'));
      const want = { version: PKG_VERSION, protocolVersion: P.schema };
      if (JSON.stringify(info) !== JSON.stringify(want)) throw new Error(`app-info.json is ${JSON.stringify(info)}, want ${JSON.stringify(want)}`);
      return `${JSON.stringify(info)} = package.json ${PKG_VERSION}, MaDProtocol.yaml protocol_version ${P.schema}`;
    });
    srv = await serveHosted(built.dir);
    const release = `${srv.origin}/app/v${PKG_VERSION}/`;
    await s09.step('served beside the release', async () => {
      const res = await fetch(`${release}app-info.json`);
      const body = await res.json();
      if (res.status !== 200 || body.protocolVersion !== P.schema) throw new Error(`GET app-info.json: ${res.status} ${JSON.stringify(body)}`);
      return `GET /app/v${PKG_VERSION}/app-info.json → ${JSON.stringify(body)}`;
    });
    await s09.step('the Pages assembly copies it into versions.json', async () => {
      const a = await assemblyCheck(built.dir);
      const want = [
        { version: PKG_VERSION, protocolVersion: P.schema },
        { version: '0.4.2' },
      ];
      const got = a.versions.versions.map(({ version, protocolVersion }) => ({ version, ...(protocolVersion === undefined ? {} : { protocolVersion }) }));
      const noKey = a.versions.versions.find((x) => x.version === '0.4.2');
      if (JSON.stringify(got) !== JSON.stringify(want) || (noKey && 'protocolVersion' in noKey) || a.versions.latest !== PKG_VERSION) {
        throw new Error(`versions.json ${JSON.stringify(a.versions)}, want versions ${JSON.stringify(want)} (latest ${PKG_VERSION})`);
      }
      return `tools/assemble-pages-app.mts assemble() over mad-control-v${PKG_VERSION}.zip (this build) and mad-control-v0.4.2.zip (the same build without app-info.json): versions.json ${JSON.stringify(a.versions.versions.map((x) => ({ version: x.version, protocolVersion: x.protocolVersion })))}`;
    });
    L.claim(s09);

    browser = await chromium.launch({ channel: 'chrome', headless: true });

    // ── HIL-COMPAT-19: a matching release ──
    const c19 = claim('HIL-COMPAT-19');
    try {
      srv.state.mode = 'ok';
      srv.state.versions = LIST_WITH_MATCH();
      const s = await hostedPage(browser, release);
      live.push(s);
      const { page } = s;
      await markAppLog(page, `scenario ${ID} COMPAT-19`);
      await connectAhead(page);
      await c19.step('the banner names the release that speaks protocol 5', async () => {
        await banner(page).filter({ hasText: SAY.release('9.9.8', AHEAD) }).waitFor({ timeout: DEVICE_WAIT_MS });
        const text = await bannerText(page);
        const want = `${SAY.appTooOld(AHEAD, P.app)} ${SAY.release('9.9.8', AHEAD)}`;
        const open = page.getByTestId('open-app-release');
        const label = oneLine(await open.textContent());
        const openCls = await classOf(open);
        const latest = await page.getByTestId('open-latest-app').count();
        const install = page.getByTestId('install-app-firmware');
        const installCls = (await install.count()) ? await classOf(install) : null;
        const gets = await versionFetches(page);
        const problems = [];
        if (text !== want) problems.push(`the banner reads '${text}', want '${want}'`);
        if (label !== 'Open MaD Control 9.9.8' || !openCls.includes('primary')) problems.push(`open-app-release '${label}' class '${openCls.join(' ')}'`);
        if (latest) problems.push('open-latest-app is rendered');
        if (!installCls || installCls.includes('primary')) problems.push(`install-app-firmware ${installCls ? `class '${installCls.join(' ')}'` : 'missing'}`);
        if (gets !== 1) problems.push(`versions.json was asked ${gets} times for the connection`);
        if (problems.length) throw new Error(problems.join('; '));
        return `'${text}'; '${label}' primary; no open-latest-app; install-app-firmware not primary; versions.json asked once`;
      });
      await c19.step('on #/firmware install-app-firmware is hidden', async () => {
        await page.evaluate(() => {
          window.location.hash = '#/firmware';
        });
        await page.getByRole('heading', { name: 'Firmware', exact: true }).waitFor({ timeout: 5000 });
        const install = await page.getByTestId('install-app-firmware').count();
        const open = await page.getByTestId('open-app-release').count();
        if (install !== 0) throw new Error('install-app-firmware is shown on #/firmware');
        return `hidden (open-app-release still ${open ? 'shown' : 'gone'})`;
      });
      // #/live is #/control on main (#344, no redirect): the route the behaviour names is this one.
      await page.evaluate(() => {
        window.location.hash = '#/control';
      });
      await page.getByRole('heading', { name: 'Control', exact: true }).waitFor({ timeout: 5000 });
      const tOpen = await pageNow(page);
      await c19.step('Open lets the port go, then lands on /app/v9.9.8/#/control', async () => {
        await press(page.getByTestId('open-app-release'));
        await page.waitForURL(/\/app\/v9\.9\.8\/#\/control$/, { timeout: 15_000 });
        await page.locator('nav.nav').waitFor({ timeout: DEVICE_WAIT_MS });
        const order = await closeBeforeHide(page, tOpen);
        if (!order.ok) throw new Error(`the control socket's close and the page hide came as ${JSON.stringify(order.rows)}`);
        return `${new URL(page.url()).pathname}${new URL(page.url()).hash}; ${order.rows.join(' → ')}`;
      });
      await c19.step('the opened copy starts disconnected and can Connect to the same port', async () => {
        await waitPageTime(page, 1500);
        const facts = await hostedFacts(page);
        if (facts.serialPref !== null || facts.dot !== 'disconnected') throw new Error(`after opening: ${JSON.stringify(facts)}`);
        await connectFirst(page);
        await awaitResponding(page);
        await waitPageTime(page, 500);
        const after = await hostedFacts(page);
        const tap = await tapGet(page);
        if (after.dot !== 'connected' || after.banner !== null) throw new Error(`connected copy: ${JSON.stringify(after)}`);
        await disconnect(page, `${srv.origin}/app/v9.9.8/`);
        return `mad.serialPref cleared, disconnected; Connect → connected, '${after.status}', no compat banner (its own device_info answered: ${tap.wireReads?.[5] ?? 0} read, none made here)`;
      });
      await c19.step('no page errors', async () => {
        if (s.errors.length) throw new Error(`page errors: ${s.errors.join('; ')}`);
      });
    } catch (err) {
      c19.bad.push(`stopped: ${msg(err)}`);
    } finally {
      // Its sockets go with it: the bridge serves one client at a time.
      await closeHosted(live);
    }
    L.claim(c19);

    // ── HIL-COMPAT-20: the list cannot be read ──
    const c20 = claim('HIL-COMPAT-20');
    try {
      srv.state.mode = '503';
      srv.state.versions = LIST_WITH_MATCH();
      const s = await hostedPage(browser, release);
      live.push(s);
      const { page } = s;
      await markAppLog(page, `scenario ${ID} COMPAT-20`);
      const unknownBanner = async (what, gets) => {
        await banner(page).filter({ hasText: SAY.unknown(AHEAD) }).waitFor({ timeout: DEVICE_WAIT_MS });
        const text = await bannerText(page);
        const want = `${SAY.appTooOld(AHEAD, P.app)} ${SAY.unknown(AHEAD)}`;
        const open = page.getByTestId('open-latest-app');
        const label = oneLine(await open.textContent());
        const openCls = await classOf(open);
        const install = page.getByTestId('install-app-firmware');
        const installCls = (await install.count()) ? await classOf(install) : null;
        const problems = [];
        if (text !== want) problems.push(`the banner reads '${text}'`);
        if (/development firmware/.test(text)) problems.push("it says 'development firmware'");
        if (label !== 'Open the latest MaD Control' || !openCls.includes('primary')) problems.push(`open-latest-app '${label}' class '${openCls.join(' ')}'`);
        if (await page.getByTestId('open-app-release').count()) problems.push('open-app-release is rendered');
        if (!installCls || installCls.includes('primary')) problems.push(`install-app-firmware ${installCls ? `class '${installCls.join(' ')}'` : 'missing'}`);
        const n = await gets();
        if (n !== 1) problems.push(`versions.json fetched ${n} times for the connection`);
        if (problems.length) throw new Error(`${what}: ${problems.join('; ')}`);
        return `${what}: '${text}'; '${label}' primary; install-app-firmware not primary; asked once`;
      };
      await connectAhead(page);
      await c20.step('503: the latest release offered, reflashing not urged', () => unknownBanner('versions.json 503', () => versionFetches(page)));
      await c20.step('served again: Disconnect then Connect asks once more and names the release', async () => {
        srv.state.mode = 'ok';
        const f1 = await versionFetches(page);
        await disconnect(page, release);
        await reconnect(page, release);
        await banner(page).filter({ hasText: SAY.release('9.9.8', AHEAD) }).waitFor({ timeout: DEVICE_WAIT_MS });
        const gets = (await versionFetches(page)) - f1;
        const open = page.getByTestId('open-app-release');
        const cls = await classOf(open);
        if (gets !== 1 || !cls.includes('primary') || (await page.getByTestId('open-latest-app').count())) {
          throw new Error(`asked ${gets} times; open-app-release class '${cls.join(' ')}'; open-latest-app ${await page.getByTestId('open-latest-app').count()}`);
        }
        return `asked once more; '${await bannerText(page)}'; 'Open MaD Control 9.9.8' leads`;
      });
      await c20.step('a request that fails: the same as 503', async () => {
        srv.state.mode = 'abort';
        const f2 = await versionFetches(page);
        const g2 = srv.state.versionGets.length;
        await disconnect(page, release);
        await reconnect(page, release);
        const note = await unknownBanner('versions.json request failed', async () => (await versionFetches(page)) - f2);
        return `${note} (the server saw ${srv.state.versionGets.length - g2} attempt(s): the browser retries a GET whose connection drops)`;
      });
      await page.evaluate(() => {
        window.location.hash = '#/control';
      });
      await page.getByRole('heading', { name: 'Control', exact: true }).waitFor({ timeout: 5000 });
      const tOpen = await pageNow(page);
      const roots0 = srv.state.rootGets.length;
      await c20.step('Open the latest lets the port go and goes to /app/#/control', async () => {
        await press(page.getByTestId('open-latest-app'));
        await page.waitForURL(/\/app\/#\/control$/, { timeout: 15_000 });
        const order = await closeBeforeHide(page, tOpen);
        const roots = srv.state.rootGets.length - roots0;
        if (!order.ok || roots !== 1) throw new Error(`close/pagehide ${JSON.stringify(order.rows)}; /app/ fetched ${roots}×`);
        return `${new URL(page.url()).pathname}${new URL(page.url()).hash}; ${order.rows.join(' → ')}`;
      });
      await c20.step('no page errors', async () => {
        if (s.errors.length) throw new Error(`page errors: ${s.errors.join('; ')}`);
      });
    } catch (err) {
      c20.bad.push(`stopped: ${msg(err)}`);
    } finally {
      // Its sockets go with it: the bridge serves one client at a time.
      await closeHosted(live);
    }
    L.claim(c20);

    // ── HIL-COMPAT-21: readable, no match ──
    const c21 = claim('HIL-COMPAT-21');
    try {
      srv.state.mode = 'ok';
      srv.state.versions = LIST_NO_MATCH();
      const s = await hostedPage(browser, release);
      live.push(s);
      const { page } = s;
      await markAppLog(page, `scenario ${ID} COMPAT-21`);
      await connectAhead(page);
      await c21.step('no release offered; Install firmware for this app leads', async () => {
        await banner(page).filter({ hasText: SAY.none(AHEAD) }).waitFor({ timeout: DEVICE_WAIT_MS });
        const text = await bannerText(page);
        const want = `${SAY.appTooOld(AHEAD, P.app)} ${SAY.none(AHEAD)}`;
        const opens = { release: await page.getByTestId('open-app-release').count(), latest: await page.getByTestId('open-latest-app').count() };
        const install = page.getByTestId('install-app-firmware');
        const cls = await classOf(install);
        const problems = [];
        if (text !== want) problems.push(`the banner reads '${text}'`);
        if (opens.release || opens.latest) problems.push(`open buttons ${JSON.stringify(opens)}`);
        if (/9\.9\.9|0\.4\.2/.test(text)) problems.push('a release with no protocol is named');
        if (!cls.includes('primary')) problems.push(`install-app-firmware class '${cls.join(' ')}'`);
        if (problems.length) throw new Error(problems.join('; '));
        await press(install);
        await until('#/firmware', async () => new URL(page.url()).hash === '#/firmware', 5000);
        return `'${text}' (list: 9.9.9 with no protocol, 9.9.7 protocol ${AHEAD + 1}, ${PKG_VERSION} protocol ${P.app}, 0.4.2 none); no open button; install-app-firmware primary → #/firmware`;
      });
    } catch (err) {
      c21.bad.push(`stopped: ${msg(err)}`);
    } finally {
      // Its sockets go with it: the bridge serves one client at a time.
      await closeHosted(live);
    }
    L.claim(c21);

    // ── HIL-COMPAT-22: the list on its way ──
    const c22 = claim('HIL-COMPAT-22');
    try {
      srv.state.mode = 'hold';
      srv.state.versions = LIST_WITH_MATCH();
      const g0 = srv.state.versionGets.length;
      const s = await hostedPage(browser, release);
      live.push(s);
      const { page } = s;
      await markAppLog(page, `scenario ${ID} COMPAT-22`);
      await connectAhead(page);
      await until('the versions.json request', async () => srv.state.versionGets.length > g0, 10_000);
      await c22.step('held: the verdict alone, nothing leads', async () => {
        await waitPageTime(page, 1500);
        const text = await bannerText(page);
        const opens = { release: await page.getByTestId('open-app-release').count(), latest: await page.getByTestId('open-latest-app').count() };
        const install = page.getByTestId('install-app-firmware');
        const cls = (await install.count()) ? await classOf(install) : null;
        const problems = [];
        if (text !== SAY.appTooOld(AHEAD, P.app)) problems.push(`the banner reads '${text}'`);
        if (opens.release || opens.latest) problems.push(`open buttons ${JSON.stringify(opens)}`);
        if (!cls || cls.includes('primary')) problems.push(`install-app-firmware ${cls ? `class '${cls.join(' ')}'` : 'missing'}`);
        if (problems.length) throw new Error(problems.join('; '));
        return `1.5 s after the request: '${text}' alone; no open button; install-app-firmware not primary`;
      });
      await c22.step('released: the way out appears without a reconnect', async () => {
        const opens0 = (await tapGet(page)).opens;
        srv.release();
        await banner(page).filter({ hasText: SAY.release('9.9.8', AHEAD) }).waitFor({ timeout: 10_000 });
        const cls = await classOf(page.getByTestId('open-app-release'));
        const opens1 = (await tapGet(page)).opens;
        if (!cls.includes('primary') || opens1 !== opens0) throw new Error(`open-app-release class '${cls.join(' ')}', control socket opens ${opens0} → ${opens1}`);
        return `'${SAY.release('9.9.8', AHEAD)}' and 'Open MaD Control 9.9.8' (primary) appeared; no reconnect`;
      });
    } catch (err) {
      c22.bad.push(`stopped: ${msg(err)}`);
    } finally {
      // Its sockets go with it: the bridge serves one client at a time.
      await closeHosted(live);
    }
    L.claim(c22);
  } catch (err) {
    fatal = msg(err);
    console.log(`    ! stopped: ${fatal}`);
  } finally {
    await closeHosted(live);
    await browser?.close().catch(() => {});
    await srv?.close();
    L.finish(fatal);
  }
  v.settle();
}

// ═══ HIL-MAIN-COMPAT-OLD: COMPAT-16, COMPAT-17 ═════════════════════════════

/** Config.tsx NOT_READ_FROM_FIRMWARE. */
const NOT_READ =
  "Not read: MaD Control reads the configuration only from firmware that has confirmed it speaks this app's protocol, " +
  'and this firmware has not (the banner above says what to do).';

/** TestRunner.tsx WAITING_FOR_POSITION. */
const WAITING_FOR_POSITION = 'Waiting for the machine position, which gives the gauge length.';

/**
 * Settings on firmware the compat verdict blocks: why no configuration is
 * shown (config-not-read), whether any load-cell panel (Zero and noise,
 * Sensitivity from known weights) is offered, and whether Write to device can
 * be pressed. Nothing is pressed.
 */
async function settingsOnBlocked(page) {
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    useStore.getState().setUnsavedWork(null);
  });
  await page.goto(`${APP_URL}#/about`);
  await page.goto(`${APP_URL}#/settings`);
  const notReadEl = page.getByTestId('config-not-read');
  const notRead = await notReadEl.waitFor({ timeout: 10_000 }).then(async () => oneLine(await notReadEl.innerText()), () => null);
  // A panel that renders late gets the time to appear.
  await sleep(1500);
  const loadCell = await page.locator('.panel').filter({ has: page.getByRole('heading', { name: 'Load cell calibration', exact: true }) }).count();
  const zeroParts = await page.locator('h3').filter({ hasText: /^(Zero and noise|Sensitivity from known weights)$/ }).count();
  const readZero = await page.getByRole('button', { name: 'Read zero' }).count();
  const save = page.getByTestId('save-machine-config');
  const saveState = (await save.count()) ? ((await save.isDisabled()) ? 'disabled' : 'ENABLED') : 'absent';
  const problems = [];
  if (notRead !== NOT_READ) problems.push(`config-not-read reads ${JSON.stringify(notRead)}`);
  if (loadCell || zeroParts || readZero) problems.push(`load-cell calibration offered (${loadCell} panel(s), ${zeroParts} part(s), ${readZero} 'Read zero' button(s))`);
  if (saveState === 'ENABLED') problems.push('Write to device can be pressed');
  return { problems, note: `"${(notRead ?? '').slice(0, 80)}…"; no Load cell calibration panel; Write to device ${saveState}` };
}

async function oldScenario(H) {
  const ID = 'HIL-MAIN-COMPAT-OLD';
  const v = H.verdicts(ID);
  const L = ledger(v, ['HIL-COMPAT-16', 'HIL-COMPAT-17']);
  const c16 = claim('HIL-COMPAT-16');
  const c17 = claim('HIL-COMPAT-17');
  const want = H.machine().config;
  let s1 = null;
  let s2 = null;
  let fatal = '';
  let benchError = null;
  const tooOld = SAY.firmwareTooOld(2, P.app);
  try {
    const old15 = imageFacts(V015_IMAGE);
    const old14 = imageFacts(OLD_IMAGE);
    if (!old15) throw new Error(`HARNESS: ${V015_IMAGE} is missing (a bench build of firmware-v0.15: see this file's header)`);
    if (!old14) throw new Error(`HARNESS: ${OLD_IMAGE} is missing`);

    // ── Page 1: on the bench image, with its configuration read ──
    s1 = await openPage();
    await s1.page.addInitScript(installMainTap, TAP_ARG);
    const p1 = s1.page;
    await connectToSil(p1);
    await until('the machine configuration', async () => (await p1.evaluate(async () => Boolean((await import('/src/store/useStore.ts')).useStore.getState().config))), 10_000);

    // v0.15 (bench build, protocol 2) over J1: the app comes back on the control port.
    const r15 = await flash(p1, s1.desk, { file: V015_IMAGE });
    const b15 = r15.back ?? {};
    say(`v0.15 flash: '${r15.end?.text ?? '(did not end)'}' → ${JSON.stringify({ verdict: b15.verdict, fw: b15.readFw ?? b15.fw, protocol: b15.deviceProtocol, timedOut: b15.timedOut })}`);
    if (!r15.end || r15.end.error) throw new Error(`v0.15 was not written: ${r15.end?.text ?? '(the flash did not end)'}`);

    // ── HIL-COMPAT-17 (v0.15): the session still holds the bench's configuration (BUG-43) ──
    await c17.step('v0.15 (protocol 2, too old): Settings offers no load-cell zero and no Write', async () => {
      if (b15.verdict !== 'firmwareTooOld') throw new Error(`HARNESS: after the v0.15 flash the verdict is ${b15.verdict} (fw ${b15.readFw ?? b15.fw})`);
      const t = await pageNow(p1);
      const r = await settingsOnBlocked(p1);
      say(`COMPAT-17 v0.15 Settings: ${JSON.stringify(r)}`);
      const sent = txOf(await logNow(p1), 'WRITE_MACHINE_CONFIGURATION', t).length;
      if (sent) r.problems.push(`WRITE_MACHINE_CONFIGURATION sent ${sent}×`);
      if (r.problems.length) throw new Error(r.problems.join('; '));
      return r.note;
    });

    // ── HIL-COMPAT-16: a fresh connect to v0.15 on the control port ──
    // The control bridge serves one client at a time: page 1 lets the port go
    // (its store keeps the configuration it read: disconnect does not clear it).
    await p1.evaluate(async () => (await import('/src/store/useStore.ts')).useStore.getState().disconnect());
    await p1.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
    s2 = await newSilPage();
    const p2 = s2.page;
    await p2.addInitScript(installMainTap, TAP_ARG);
    await p2.goto(`${APP_URL}#/connect`);
    await markAppLog(p2, `scenario ${ID} COMPAT-16`);
    await watchBanner(p2);
    const t16 = await pageNow(p2);
    await connectFirst(p2);
    await c16.step('one device_info read, answered; the numbered too-old banner within about 2 s', async () => {
      await bannerOf(p2, 'firmwareTooOld').waitFor({ timeout: DEVICE_WAIT_MS });
      await sleep(1000);
      const tap = await tapGet(p2);
      const es = await logNow(p2);
      const asked = txOf(es, 'READ_DEVICE_INFO', t16).length;
      const replies = tap.infoReplies.filter((x) => x.t >= t16);
      const seen = (await bannerSeen(p2)).filter((x) => x.kind === 'firmwareTooOld');
      const text = await bannerText(p2);
      const update = p2.getByTestId('update-firmware');
      const problems = [];
      if (asked !== 1 || tap.wireReads[5] !== 1 || replies.length !== 1) problems.push(`device_info asked ${asked}× (wire ${tap.wireReads[5]}), answered ${replies.length}×`);
      if (replies[0] && replies[0].payload !== '02 00 00 00') problems.push(`device_info answered ${replies[0].payload}`);
      const lag = replies[0] && seen[0] ? seen[0].t - replies[0].t : NaN;
      if (!(lag <= 2000)) problems.push(`the banner came ${lag} ms after the reply`);
      if (text !== tooOld) problems.push(`the banner reads '${text}'`);
      if (!(await update.count()) || oneLine(await update.textContent()) !== 'Update firmware') problems.push("no 'Update firmware'");
      if (problems.length) throw new Error(problems.join('; '));
      return `READ_DEVICE_INFO once, answered '${replies[0].payload}' (protocol 2); banner ${lag} ms later: '${text}', 'Update firmware'`;
    });
    await c16.step("the Firmware screen's Protocol row", async () => {
      await p2.goto(`${APP_URL}#/firmware`);
      const row = p2.getByTestId('fw-protocol');
      await row.filter({ hasText: `2 · this app speaks ${P.app}` }).waitFor({ timeout: DEVICE_WAIT_MS });
      const text = oneLine(await row.textContent());
      const cls = await classOf(row);
      const fw = oneLine(await p2.getByTestId('fw-version').textContent());
      if (text !== `2 · this app speaks ${P.app}` || !cls.includes('error')) throw new Error(`fw-protocol '${text}' class '${cls.join(' ')}'`);
      return `'${text}' (error style), installed '${fw}'`;
    });
    const tMotion = await pageNow(p2);
    await c16.step('Enable, jog and Home refused with one toast each', async () => {
      await p2.goto(`${APP_URL}#/control`);
      const enable = p2.getByRole('button', { name: 'Enable motion', exact: true });
      await enable.waitFor({ timeout: DEVICE_WAIT_MS });
      const counts = {};
      const one = async (what, act) => {
        await clearToasts(p2);
        const t = await pageNow(p2);
        await act();
        await sleep(1200);
        const es = await logNow(p2);
        counts[what] = toastsOf(es, tooOld, t).length;
        seen[what] = es.filter((e) => e.t >= t && e.cat !== 'perf').map((e) => `${e.cat}/${e.tag}${e.msg ? ` ${String(e.msg).slice(0, 40)}` : ''}`);
      };
      const seen = {};
      await one('Enable', () => press(enable));
      const locked = {};
      for (const name of ['+ Jog up', '− Jog down', 'Home']) locked[name] = await p2.getByRole('button', { name, exact: true }).isDisabled();
      await one('jog', () => p2.evaluate(async () => (await import('/src/store/useStore.ts')).useStore.getState().manualMove(1, 1)));
      await one('Home', () => p2.evaluate(async () => (await import('/src/store/useStore.ts')).useStore.getState().homeAxis().catch(() => undefined)));
      const es = await logNow(p2);
      const jogRejected = toastsOf(es, JOG_REJECTED, tMotion).length;
      const problems = [];
      for (const [k, n] of Object.entries(counts)) if (n !== 1) problems.push(`${k}: ${n} toast(s) with the verdict (logged after it: ${JSON.stringify(seen[k])})`);
      const open = Object.entries(locked).filter(([, d]) => !d).map(([k]) => k);
      if (open.length) problems.push(`${open.join(', ')} can be pressed with motion refused`);
      if (jogRejected) problems.push(`'${JOG_REJECTED}' shown ${jogRejected}×`);
      if (problems.length) throw new Error(problems.join('; '));
      return `Enable pressed: one toast; '+ Jog up', '− Jog down', Home locked with motion off (#344), so their store actions were asked: one toast each`;
    });
    await c16.step("Run test stays disabled ('Waiting for the machine position...'); nothing sent", async () => {
      await p2.goto(`${APP_URL}#/control`);
      await seed(p2, { samples: [sampleProfile('C16-Sample')], motions: [{ name: 'C16-Motion', moves: [lin(0.5, 1), lin(0, 1)] }] });
      await selectProfiles(p2, 'C16-Sample', 'C16-Motion');
      const t = await pageNow(p2);
      await sleep(3000);
      const runner = p2.locator('.panel', { hasText: 'New Test' });
      const disabled = await p2.getByTestId('run-test').isDisabled();
      const waiting = (await runner.locator('.row span.muted').allTextContents()).map(oneLine).includes(WAITING_FOR_POSITION);
      const es = await logNow(p2);
      const sent = ['WRITE_SAMPLE_PROFILE', 'WRITE_TEST_MOVE', 'WRITE_TEST_RUN'].map((n) => [n, txOf(es, n, t).length]).filter(([, n]) => n);
      if (!disabled || !waiting || sent.length) {
        throw new Error(`Run test ${disabled ? 'disabled' : 'ENABLED'}, waiting text ${waiting ? 'shown' : 'absent'}, sent ${JSON.stringify(sent)}`);
      }
      return `Run test disabled with '${WAITING_FOR_POSITION}'; nothing sent`;
    });
    await c16.step('STOP and Disable send one WRITE_MOTION_ENABLE each; nothing that moves was sent', async () => {
      await p2.goto(`${APP_URL}#/control`);
      const t1 = await pageNow(p2);
      await press(p2.getByTestId('estop'));
      await sleep(1200);
      const n1 = txOf(await logNow(p2), 'WRITE_MOTION_ENABLE', t1).length;
      const t2 = await pageNow(p2);
      await p2.evaluate(async () => (await import('/src/store/useStore.ts')).useStore.getState().setMotionEnabled(false));
      await sleep(800);
      const es = await logNow(p2);
      const n2 = txOf(es, 'WRITE_MOTION_ENABLE', t2).length;
      const tap = await tapGet(p2);
      const moved = MOTION_TX.map((name) => [name, txOf(es, name, t16).length]).filter(([, n]) => n);
      const wireMoves = tap.writes.filter((w) => w.t >= t16 && [2, 3, 4, 8].includes(w.cmd)).map((w) => w.cmd);
      const problems = [];
      if (n1 !== 1) problems.push(`STOP sent ${n1} WRITE_MOTION_ENABLE`);
      if (n2 !== 1) problems.push(`Disable sent ${n2} WRITE_MOTION_ENABLE`);
      if (moved.length || wireMoves.length) problems.push(`motion frames sent: log ${JSON.stringify(moved)}, wire cmds ${JSON.stringify(wireMoves)}`);
      if (problems.length) throw new Error(problems.join('; '));
      return 'STOP: one WRITE_MOTION_ENABLE; Disable (the store action; the button reads Enable with motion off): one; no MANUAL_MOVE, TEST_MOVE, TEST_RUN or WAVEFORM frame since the connect';
    });
    await c16.step("live readouts show '—' (v0.15's 19-byte Sample does not decode at protocol 5)", async () => {
      await p2.goto(`${APP_URL}#/control`);
      const c0 = await p2.evaluate(() => globalThis.__madLive?.count() ?? 0);
      await sleep(1500);
      const c1 = await p2.evaluate(() => globalThis.__madLive?.count() ?? 0);
      const values = (await p2.locator('.readout .value').allTextContents()).map(oneLine);
      const shown = values.filter((x) => !x.startsWith('—'));
      if (c1 !== c0 || shown.length || values.length === 0) {
        throw new Error(`samples ${c0} → ${c1} in 1.5 s; readouts ${JSON.stringify(values)} (want all '—')`);
      }
      return `no sample decoded in 1.5 s; all ${values.length} readouts '—'`;
    });
    await c16.step('no page errors; no parser trouble from v0.15', async () => {
      const es = await logNow(p2);
      const errs = pick(es, 'proto', 'error', t16).map((e) => e.msg);
      const mismatched = errs.filter((m) => /Mismatched/.test(m ?? ''));
      if (s2.errors.length || mismatched.length) throw new Error(`page errors ${JSON.stringify(s2.errors)}; proto errors ${JSON.stringify(errs.slice(0, 4))}`);
      return errs.length ? `proto errors ${JSON.stringify(errs.slice(0, 3))}` : 'none';
    });
    await motionOff(p2);
    await s2.browser.close().catch(() => {});
    s2 = null;
    L.claim(c16);

    // ── HIL-COMPAT-17 (v0.14): page 1 again, still holding the bench's configuration ──
    await reconnect(p1, APP_URL);
    const r14 = await flash(p1, s1.desk, { file: OLD_IMAGE });
    const b14 = r14.back ?? {};
    say(`v0.14 flash: '${r14.end?.text ?? '(did not end)'}' → ${JSON.stringify({ verdict: b14.verdict, fw: b14.readFw ?? b14.fw, timedOut: b14.timedOut })}`);
    await c17.step('v0.14 (silent on the control port): Settings offers no load-cell zero and no Write', async () => {
      // v0.14 never answers on the control port, so the flash cannot be
      // confirmed: 'not confirmed' is its expected ending (HIL-FW-16).
      const unconfirmed = Boolean(r14.end?.error) && /did not report its firmware version, so the new firmware is not confirmed/.test(r14.end.text);
      if (!r14.end || (r14.end.error && !unconfirmed)) throw new Error(`HARNESS: v0.14 was not written: ${r14.end?.text ?? '(did not end)'}`);
      const t = await pageNow(p1);
      const r = await settingsOnBlocked(p1);
      say(`COMPAT-17 v0.14 Settings: ${JSON.stringify(r)}`);
      const sent = txOf(await logNow(p1), 'WRITE_MACHINE_CONFIGURATION', t).length;
      if (sent) r.problems.push(`WRITE_MACHINE_CONFIGURATION sent ${sent}×`);
      if (r.problems.length) throw new Error(`on v0.14 (verdict ${b14.verdict}): ${r.problems.join('; ')}`);
      return `flash ended '${r14.end.text.slice(0, 80)}…'; ${r.note}`;
    });
    L.claim(c17);
  } catch (err) {
    fatal = msg(err);
    console.log(`    ! stopped: ${fatal}`);
    for (const c of [c16, c17]) {
      if (!L.has(c.id)) {
        c.bad.push(`scenario stopped: ${fatal}`);
        L.claim(c);
      }
    }
  } finally {
    if (s2) {
      await motionOff(s2.page);
      await s2.browser.close().catch(() => {});
    }
    if (s1) await motionOff(s1.page);
    try {
      const back = await ensureBench(s1 ? [s1] : [], {
        onBench: async (page) => {
          const prof = await checkProfile(page, want, { readProfile, writeProfile, profileDiff });
          if (!prof.read) return 'profile: the machine never sent it';
          return `profile: ${prof.off.length ? `written back (${prof.off.join(', ')})` : 'as the bench left it'}`;
        },
      });
      say(`bench: ${back.notes.join('; ')}`);
    } catch (err) {
      benchError = err;
      say(`bench NOT restored: ${msg(err)}`);
    }
    L.finish(fatal);
  }
  if (benchError) throw benchError;
  v.settle();
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  return [
    {
      id: 'HIL-MAIN-COMPAT-AHEAD',
      name: 'Firmware a protocol ahead on the dev server: banner, Install firmware for this app, Install recommended over J1, back ok',
      // Install recommended writes the bench image over J1.
      opensProgrammingPort: true,
      run: () => aheadScenario(H),
    },
    {
      id: 'HIL-MAIN-COMPAT-HOSTED',
      name: 'The app as a hosted release facing firmware a protocol ahead: release list matched, unreadable, unmatched, on its way; app-info.json',
      run: () => hostedScenario(H),
    },
    {
      id: 'HIL-MAIN-COMPAT-OLD',
      name: 'firmware-v0.15 (protocol 2) and v0.14 written over J1: the numbered too-old verdict, motion refused, Read zero on both',
      // Writes v0.15, v0.14 and the bench image over J1.
      opensProgrammingPort: true,
      run: () => oldScenario(H),
    },
  ];
}
