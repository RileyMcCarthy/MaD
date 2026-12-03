/* global console, window, URL */
/**
 * HIL-FLASH: the Firmware screen on the real machine, and what the app does
 * with firmware it cannot drive. See e2e/hil/behaviours.json.
 *
 *   HIL-FLASH    on the bench image: a PNG offered as firmware (FW-06), the     HIL-FW-06, -01, -02,
 *                flash buttons while a test runs (FW-01); a local flash of a    HIL-COMPAT-03, -07,
 *                bench build with another version over J1 (FW-02); v0.14       -12, -09
 *                written while disconnected; v0.14 on the control port (03a,
 *                07, 12) and through J1 (03b); then the update loop from a
 *                fresh connect to v0.14: Update firmware, Install recommended
 *                (the bench image) and a 0.5 mm jog (09)
 *   HIL-FLASH-2  a flash cut at 50% of its upload, twice (a USB unplug of J1   HIL-FW-10
 *                and the J1 bridge going away); a J1 reset stands in for the
 *                power cycle; the board must boot the bench image
 *
 * The bench (main's two ports; verify, don't assume): the app's session is
 * on the control port (the bench FTDI, 0403:6001), which has no reset line;
 * firmware goes over the programming port J1 (the P2-EVAL's FT231X,
 * 0403:6015), whose every open resets the P2 into its boot ROM. The Firmware
 * screen programs J1, stops a held session first and reconnects it to the
 * control port 1.5 s after (flashWithSession.ts). Images (E2E_HIL_FW_DIR):
 * the bench's `<E2E_HIL_FIRMWARE>.bin`, `hil-fw02.bin` (a bench build of
 * the same firmware stamped hil-fw02: the "new version" for FW-02)
 * and firmware-v0.14's `v0.14-release.bin`, which talks on J1 only, so on the
 * control port it is silent. The recommended release is the bench image,
 * served in the page as the dev server would with MAD_FIRMWARE_RELEASE=off
 * and public/firmware/ (the behaviour's recipe), so 'Install recommended'
 * also puts the bench back.
 *
 * Every scenario ends with the bench image in flash, read back on a fresh
 * connect (ensureBench), and the bench profile on the machine. Motion is off
 * on every path. Every confirm is dismissed unless the step means to flash.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import {
  connectToSil,
  press,
  enableMotion,
  chooseDataFolder,
  awaitResponding,
  readAppLog,
  waitPageTime,
  APP_URL,
  DEVICE_WAIT_MS,
} from '../fixtures.mjs';
import { readProfile, writeProfile, profileDiff } from '../hil-profile.mjs';
import {
  APP_PROTOCOL,
  BENCH_FW,
  BENCH_IMAGE,
  NEW_IMAGE,
  OLD_IMAGE,
  WROTE,
  NOT_ASKED,
  assert,
  awaitReconnect,
  checkProfile,
  disableMotion,
  ensureBench,
  expectedAboutS,
  expectedWriteS,
  flash,
  imageFacts,
  instrument,
  keepArtifact,
  logSince,
  msg,
  oneLine,
  openPage,
  phases,
  pngOfAbout,
  portFacts,
  sleep,
  statusBarFw,
  storeState,
  text,
  waitUntil,
} from './fw-flash-lib.mjs';

const FW01 = 'HIL-FW-01';
const FW02 = 'HIL-FW-02';
const FW06 = 'HIL-FW-06';
const FW10 = 'HIL-FW-10';
const C03 = 'HIL-COMPAT-03';
const C07 = 'HIL-COMPAT-07';
const C09 = 'HIL-COMPAT-09';
const C12 = 'HIL-COMPAT-12';
const LOOP_IDS = [FW06, FW01, FW02, C03, C07, C12, C09];
const J1 = 'USB 0403:6015';
const CONTROL = '0403:6001';

/** What a Settings panel would say about firmware it cannot read. */
/** TestRunner.tsx WAITING_FOR_POSITION. */
const WAITING_FOR_POSITION = 'Waiting for the machine position, which gives the gauge length.';
const EXPLAINS_FIRMWARE = /firmware|protocol|too old|incompatib|update/i;
/** firmwareCompat.ts describeFirmwareCompat('unanswered'). */
const UNANSWERED =
  "The machine's firmware did not say which protocol it speaks, so this app cannot tell whether it can drive it. " +
  'Motion is disabled: check the connection and reconnect, or update the firmware.';
/** Firmware.tsx: the held port has not reported a protocol, so it may be J1. */
const HELD_MAY_BE_J1 =
  'MaD Control is connected through a port that has not shown itself to be the control port, so it may be the programming port: ' +
  'disconnect on the Connect page, then flash it.';
/** Firmware.tsx: several granted ports, none shown to be the control port. */
const CHOOSE_J1 = /choose which one is the programming port \(J1\)/;
const MOTION_TX = ['WRITE_MANUAL_MOVE', 'WRITE_TEST_RUN', 'WRITE_TEST_MOVE', 'WRITE_TEST_WAVEFORM'];

/** One verdict per behaviour, and every behaviour a verdict (`rest`). */
function book(v, ids) {
  const done = new Set();
  const once = (id) => {
    if (done.has(id)) throw new Error(`${id} already has a verdict this run`);
    done.add(id);
  };
  return {
    async check(id, fn) {
      once(id);
      return v.check(id, fn);
    },
    pass(id, note) {
      once(id);
      v.pass(id, note);
    },
    fail(id, note) {
      once(id);
      v.fail(id, note);
    },
    blocked(id, note) {
      once(id);
      v.blocked(id, note);
    },
    has: (id) => done.has(id),
    /** Every id still without a verdict: FAIL (not reached), saying what stopped it. */
    rest(why, { blocked = false } = {}) {
      for (const id of ids) {
        if (done.has(id)) continue;
        done.add(id);
        if (blocked) v.blocked(id, why);
        else v.fail(id, why);
      }
    },
    settle: () => v.settle(),
  };
}

/** Steps of one behaviour checked in several places; one verdict at the end. */
function claim(id) {
  const c = {
    id,
    ok: [],
    bad: [],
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
  };
  return c;
}
function verdictOfClaim(v, c, { prefix = '' } = {}) {
  const held = c.ok.join('; ');
  if (c.bad.length) v.fail(c.id, `${prefix}${c.bad.join(' | ')}${held ? ` — held: ${held}` : ''}`);
  else if (c.ok.length) v.pass(c.id, held);
}

const entriesOf = async (page) => (await readAppLog(page))?.entries ?? [];
const txSince = (es, t, re) => es.filter((e) => e.t >= t && e.cat === 'proto' && e.tag === 'tx' && re.test(e.msg ?? '')).map((e) => e.msg);
const toastsSince = (es, t) => es.filter((e) => e.t >= t && e.cat === 'store' && e.tag === 'toast').map((e) => e.msg);

/** Connect from the Connect screen on the control port (the chooser's default) and wait for the link only. */
async function connectControl(page) {
  await page.goto(`${APP_URL}#/connect`);
  await press(page.getByTestId('connect-device'));
  await page.locator('.dot.connected').waitFor({ timeout: 15_000 });
}

/** The first firmware-compat verdict logged at or after `since`, within `ms`. */
async function waitVerdict(page, since, ms = 45_000) {
  const hit = await waitUntil(async () => {
    const es = await entriesOf(page);
    return es.find((e) => e.t >= since && e.cat === 'store' && e.tag === 'firmware-compat') ?? null;
  }, ms, 250);
  return hit ? { verdict: hit.data?.verdict ?? null, at: hit.t, data: hit.data ?? {}, msg: hit.msg } : { verdict: null, at: null, data: {} };
}

/**
 * A 20 KB PNG offered as firmware (HIL-FW-06): refused by its signature, with
 * what it is, and Write to flash stays off. The bench image picked as an
 * extensionless `program` file is still taken. Nothing is written.
 */
async function pngAsFirmware(v, page) {
  await v.check(FW06, async () => {
    await page.goto(`${APP_URL}#/firmware`);
    const png = pngOfAbout(20_000);
    const name = 'specimen-photo.png';
    const write = page.getByTestId('flash-firmware');
    await page.getByTestId('firmware-file').setInputFiles({ name, mimeType: 'image/png', buffer: png });
    // The picker reads the file's first bytes before it takes it.
    await page.getByTestId('file-error').waitFor({ timeout: 5000 }).catch(() => {});
    const fileError = await text(page.getByTestId('file-error'));
    const source = await text(page.getByTestId('firmware-source'));
    const pngOff = await write.isDisabled();
    await page.getByTestId('firmware-file').setInputFiles({ name: 'program', mimeType: 'application/octet-stream', buffer: readFileSync(BENCH_IMAGE) });
    await page.getByTestId('firmware-source').getByText('program').waitFor({ timeout: 5000 });
    const programError = await text(page.getByTestId('file-error'));
    const programSource = await text(page.getByTestId('firmware-source'));
    // Leaving the screen drops the file choice.
    await page.goto(`${APP_URL}#/about`);
    const seen =
      `a ${png.length.toLocaleString('en-US')}-byte PNG ("${name}"): ${fileError ? `"${fileError}"` : 'no file error'}, 'Write to flash' ` +
      `${pngOff ? 'disabled' : 'ENABLED'} ('Will flash' "${source}"); the bench image as "program": ${programError ? `"${programError}"` : 'no file error'} ("${programSource}")`;
    const problems = [];
    if (!/^That file is a PNG image, not a firmware image\./.test(fileError ?? '')) problems.push('the PNG was not refused as a PNG image');
    if (!pngOff) problems.push("'Write to flash' was offered for the PNG");
    if (programError) problems.push('the extensionless program file was refused');
    assert(problems.length === 0, `${problems.join('; ')} — ${seen}`);
    return `${seen}; nothing written`;
  });
}

/** The flash buttons while a test runs (HIL-FW-01). The carriage goes 20 mm at 2 mm/s from machine 0. */
async function flashWhileTesting(H, v, page, desk) {
  await H.zeroLength(page);
  await H.seedProfiles(page, {
    sample: { serial: 'FL-Sample', maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 },
    motion: { name: 'FL-Long', moves: [{ moveType: 'linear', moveParameters: { position: 20, velocity: 2, time: 0 } }] },
  });
  await H.selectSeeded(page);
  await H.startRun(page);
  await page.locator('.panel', { hasText: 'New Test' }).getByText(/started/i).waitFor({ timeout: DEVICE_WAIT_MS });
  await page.getByText('Test: running').waitFor({ timeout: DEVICE_WAIT_MS });
  try {
    await v.check(FW01, async () => {
      await page.goto(`${APP_URL}#/firmware`);
      // A harmless source: the image already on the board.
      await page.getByTestId('firmware-file').setInputFiles(BENCH_IMAGE);
      await page.getByTestId('firmware-source').getByText(basename(BENCH_IMAGE)).waitFor({ timeout: 5000 });
      const install = page.getByTestId('install-recommended');
      await install.waitFor({ timeout: 15_000 }).catch(() => {});
      const write = page.getByTestId('flash-firmware');
      const before = await storeState(page);
      assert(before.testRunning === true, `no test was running when the Firmware screen opened (${JSON.stringify(before)})`);
      const ports = await portFacts(page);
      const buttons = [['Write to flash', write]];
      if (await install.count()) buttons.push([await text(install), install]);
      const pageSays = await text(page.locator('.panel').first());
      const warnsOnPage = /test (is )?running|running test|during a test|while a test/i.test(pageSays);
      const seen = [];
      for (const [label, button] of buttons) {
        if (!(await button.isEnabled())) {
          seen.push({ label, enabled: false });
          continue;
        }
        const n = desk.seen.length;
        // The desk dismisses it: nothing is written.
        await press(button);
        const prompt = await desk.next(n, 5000);
        seen.push({ label, enabled: true, prompt: prompt ? oneLine(prompt.message) : null });
      }
      await sleep(1000);
      const after = await storeState(page);
      const portsAfter = await portFacts(page);
      const status = await text(page.getByTestId('flash-status'));
      const side = `afterwards ${after.connection}, test ${after.testRunning ? 'still running' : 'not running'}, J1 opened ${portsAfter.opens.programming - ports.opens.programming} times, flash status ${status ? `"${status}"` : 'idle'}`;
      const enabled = seen.filter((s) => s.enabled);
      if (!enabled.length) return `with 'Test: running', ${seen.map((s) => `'${s.label}'`).join(' and ')} disabled; ${side}`;
      const warned = enabled.filter((s) => s.prompt && /\btest\b/i.test(s.prompt));
      if (warnsOnPage || warned.length === enabled.length) {
        return `enabled, but the screen or prompt warns of the running test (${enabled.map((s) => `'${s.label}': "${s.prompt}"`).join('; ')}); dismissed; ${side}`;
      }
      throw new Error(
        `BUG-32: with a test running ('Test: running', 20 mm at 2 mm/s), ` +
          `${enabled.map((s) => `'${s.label}' was enabled and its prompt says only "${s.prompt}"`).join('; ')}` +
          `${seen.some((s) => !s.enabled) ? `; ${seen.filter((s) => !s.enabled).map((s) => `'${s.label}' disabled`).join(', ')}` : ''}` +
          ` — no word of the test anywhere on the screen. Dismissed, nothing flashed (${side}). The only gates are the ` +
          `flash's own busy state and a programming port (Firmware.tsx:314,374)`,
      );
    });
  } finally {
    // Disabling motion is the machine's own abort for a running test.
    await disableMotion(page);
    await page.goto(`${APP_URL}#/control`);
    await page.getByText('Test: idle').waitFor({ timeout: DEVICE_WAIT_MS }).catch(() => {});
  }
}

/** Flash the bench build stamped hil-fw02 from a local file and come back on it (HIL-FW-02). */
async function localFlashToNew(v, page, desk, next) {
  const newFw = next.name.replace(/\.bin$/, '');
  let r = null;
  let err = null;
  try {
    r = await flash(page, desk, { file: NEW_IMAGE });
  } catch (e) {
    err = e;
  }
  keepArtifact('HIL-FLASH.fw02', r ?? { error: msg(err) });
  await v.check(FW02, async () => {
    if (err) throw err;
    const problems = [];
    const sizeText = `${next.size.toLocaleString('en-US')} bytes`;
    if (!r.source.includes(next.name) || !r.source.includes('(local file)') || !r.source.includes(sizeText)) {
      problems.push(`'Will flash' reads "${r.source}" (wanted ${next.name} (local file) · ${sizeText})`);
    }
    const aboutWant = `about ${expectedAboutS(next.size)}s`;
    if (r.estimate !== aboutWant) problems.push(`the estimate reads "${r.estimate}", not "${aboutWant}"`);
    if (r.target !== J1) problems.push(`the Programming port reads "${r.target}", not J1 (${J1})`);
    if (!r.confirm) problems.push('no confirm prompt');
    else {
      if (!r.confirm.includes(`"${next.name}"`)) problems.push(`the prompt does not name the file: "${oneLine(r.confirm)}"`);
      if (!r.confirm.includes(J1)) problems.push(`the prompt does not name J1 (${J1}): "${oneLine(r.confirm)}"`);
    }
    if (!r.end) problems.push(`the flash did not end: ${phases(r.seen).join(' → ')}`);
    else {
      const seen = r.seen;
      const iReset = seen.findIndex((s) => s.text === 'Resetting the board…');
      const ups = seen.map((s, i) => [i, /^Uploading… (\d+)%$/.exec(s.text)]).filter(([, m]) => m);
      const writeRe = /^Writing flash… about (\d+)s\. Do not disconnect or reset the board\.$/;
      const iWrite = seen.findIndex((s) => writeRe.test(s.text));
      const done = WROTE.exec(r.end.text);
      if (r.end.error || !done || done[2] !== newFw) problems.push(`it ended "${r.end.text}" (want 'Wrote … bytes to flash. The board now runs firmware ${newFw}.')`);
      if (iReset < 0) problems.push("no 'Resetting the board…'");
      if (!ups.length) problems.push("no 'Uploading… N%'");
      if (iWrite < 0) problems.push("no 'Writing flash… about Ns. Do not disconnect or reset the board.'");
      if (iReset >= 0 && ups.length && iWrite >= 0 && !(iReset < ups[0][0] && ups[ups.length - 1][0] < iWrite)) {
        problems.push(`the phases came out of order: ${phases(seen).join(' → ')}`);
      }
      const pcts = ups.map(([, m]) => Number(m[1]));
      if (pcts.some((p, i) => i > 0 && p < pcts[i - 1])) problems.push('the upload percentage went backwards');
      if (pcts.length && Math.max(...pcts) < 90) problems.push(`the upload was shown only to ${Math.max(...pcts)}%`);
      if (done && iWrite >= 0) {
        const imageBytes = Number(done[1].replace(/,/g, ''));
        const said = Number(writeRe.exec(seen[iWrite].text)[1]);
        if (said !== expectedWriteS(imageBytes)) problems.push(`'Writing flash… about ${said}s' for ${imageBytes} bytes (2 s + 10 ms/KiB is ${expectedWriteS(imageBytes)} s)`);
        if (imageBytes < next.size) problems.push(`wrote ${imageBytes} bytes, fewer than the file's ${next.size}`);
      }
    }
    const progOpened = r.after.opens.programming - r.before.opens.programming;
    if (progOpened !== 1) problems.push(`J1 was opened ${progOpened} times`);
    const stopped = (await page.evaluate((t) => window.__fl.conn.filter((c) => c.at >= t), r.started)).find((c) => c.c === 'disconnected');
    if (!stopped) problems.push('the control session was not stopped for the flash');
    const b = r.back;
    if (!b || b.timedOut) problems.push(`it did not reconnect by itself within 60 s (${b?.connection}; ${JSON.stringify(b?.conn ?? [])})`);
    else {
      // From the write ('Checking which firmware…'): the session reconnects before the verdict line.
      const backS = (b.connectedAt - r.writtenAt) / 1000;
      if (b.ports?.held !== CONTROL) problems.push(`the session came back on ${b.ports?.held}, not the control port ${CONTROL}`);
      if (backS > 5) problems.push(`it reconnected ${backS.toFixed(1)} s after the flash ended (about 1.5 s expected)`);
      if (b.verdict !== 'ok') problems.push(`the reconnect's verdict is ${b.verdict}`);
      if ((b.readFw ?? b.fw) !== newFw) problems.push(`the board reports ${b.readFw ?? b.fw}, not ${newFw}`);
      if (b.statusFw !== newFw) problems.push(`the status bar shows "fw ${b.statusFw}", not "fw ${newFw}"`);
    }
    if (problems.length) throw new Error(problems.join('; '));
    return (
      `'Will flash' "${r.source}", "${r.estimate}"; Programming port "${r.target}" (J1, never the control port); the prompt names ` +
      `"${next.name}" and ${J1}; the control session stopped first; ${phases(r.seen).join(' → ')}; J1 opened once; reconnected by itself ` +
      `to ${CONTROL} ${((b.connectedAt - r.writtenAt) / 1000).toFixed(1)} s after the write; status bar "fw ${b.statusFw}" (verdict ${b.verdict}, was ${BENCH_FW})`
    );
  });
  return Boolean(r?.back && !r.back.timedOut && (r.back.readFw ?? r.back.fw) === newFw);
}

/** v0.14, written while the app is disconnected: the app must stay disconnected (the last clause of HIL-COMPAT-09). */
async function flashOldWhileDisconnected(page, desk) {
  await page.goto(`${APP_URL}#/connect`);
  await press(page.getByRole('button', { name: 'Disconnect', exact: true }));
  await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
  const r = await flash(page, desk, { file: OLD_IMAGE, reconnect: false });
  keepArtifact('HIL-FLASH.v014', r);
  await sleep(4000);
  const st = await storeState(page);
  // No session was held, so none is reopened to ask which firmware runs (flashCheck.ts 'not-asked').
  const wrote = Boolean(r.end && !r.end.error && NOT_ASKED.test(r.end.text));
  const conns = await page.evaluate((t) => window.__fl.conn.filter((c) => c.at >= t).map((c) => c.c), r.started);
  return {
    wrote,
    stayed: st.connection === 'disconnected' && !conns.includes('connected'),
    note: `v0.14 written while disconnected: ${phases(r.seen).join(' → ')}; Programming port first "${r.targetFirst}" (chosen: "${r.target}"); ` +
      `4 s later ${st.connection} (connection changes ${JSON.stringify(conns)})`,
    end: r.end?.text ?? null,
  };
}

/** Config.tsx NOT_READ_FROM_FIRMWARE: why Settings shows no configuration from firmware that has not confirmed the protocol. */
const NOT_READ =
  "Not read: MaD Control reads the configuration only from firmware that has confirmed it speaks this app's protocol, " +
  'and this firmware has not (the banner above says what to do).';

/**
 * The configuration panel of Settings, as it reads after `waitMs`, and after
 * 'Read from device' when that is offered. On firmware the compat verdict
 * blocks, Read is disabled (Config.tsx) and the panel says why
 * (config-not-read); it is never pressed then, only read.
 */
async function settingsView(page, waitMs) {
  await page.goto(`${APP_URL}#/settings`);
  const read = page.getByTestId('read-machine-config');
  const panel = page.locator('.panel', { has: read });
  await panel.waitFor({ timeout: 10_000 });
  await sleep(waitMs);
  const first = await text(panel);
  const nameInput = page.locator('label.field', { hasText: /^\s*Name/ }).locator('input');
  const name = (await nameInput.count()) ? await nameInput.first().inputValue() : null;
  const readDisabled = await read.isDisabled();
  if (!readDisabled) {
    await press(read);
    await sleep(3000);
  }
  const after = await text(panel);
  const notReadEl = page.getByTestId('config-not-read');
  const notRead = (await notReadEl.count()) ? oneLine(await notReadEl.innerText()) : null;
  return {
    first: first.slice(0, 160),
    after: after.slice(0, 160),
    name,
    readDisabled,
    notRead,
    reading: /Reading configuration…/.test(after),
    explains: EXPLAINS_FIRMWARE.test(after.replace(/Read from device|Write to device/g, '')),
    banner: (await text(page.getByTestId('firmware-compat'))).slice(0, 160),
  };
}

/** Enable pressed and the store's jog / home / config write asked (what Control's and Settings' buttons call): one toast each. */
async function refusedOnOld(page, reason) {
  const t = Date.now();
  await page.goto(`${APP_URL}#/control`);
  await page.getByText(/Motion: /).waitFor({ timeout: DEVICE_WAIT_MS });
  const enable = page.getByRole('button', { name: 'Enable motion', exact: true });
  const offered = await enable.count();
  const locked = {};
  for (const name of ['+ Jog up', 'Home', 'Zero length']) {
    const b = page.getByRole('button', { name, exact: true });
    locked[name] = (await b.count()) ? await b.isDisabled() : 'absent';
  }
  const motionButton = (await text(page.locator('.panel', { has: page.getByRole('heading', { name: 'Controls' }) }).locator('button').first())) || '?';
  const results = [];
  const ask = async (label, fn) => {
    const before = toastsSince(await entriesOf(page), t).filter((m) => m === reason).length;
    await fn();
    await sleep(800);
    const after = toastsSince(await entriesOf(page), t).filter((m) => m === reason).length;
    results.push({ label, toasts: after - before });
  };
  if (offered && (await enable.isEnabled())) await ask('Enable motion (pressed)', () => press(enable));
  else results.push({ label: `Enable motion (the button reads "${motionButton}", ${offered ? 'disabled' : 'not offered'}; the store action asked)`, toasts: null });
  const store = (which) => () =>
    page.evaluate(async (w) => {
      const { useStore } = await import('/src/store/useStore.ts');
      const s = useStore.getState();
      if (w === 'enable') await s.setMotionEnabled(true);
      else if (w === 'jog') await s.manualMove(1, 1);
      else if (w === 'home') await s.homeAxis().catch(() => undefined);
      else if (w === 'save') {
        const cfg = s.config ?? { Name: 'e2e' };
        await s.saveConfig(cfg);
      }
    }, which);
  if (results[0].toasts === null) {
    results.pop();
    await ask(`Enable (the store action; the button reads "${motionButton}")`, store('enable'));
  }
  await ask('a jog (the store action + Jog up calls; the button is locked)', store('jog'));
  await ask('Home (the store action; the button is locked)', store('home'));
  await ask('Write to device (the store action saveConfig)', store('save'));
  const es = await entriesOf(page);
  const moved = txSince(es, t, /^WRITE_(MANUAL_MOVE|TEST_RUN|TEST_MOVE|TEST_WAVEFORM|MOTION_ENABLE|MACHINE_CONFIGURATION)\b/);
  return { results, locked, moved };
}

/** STOP, and Disable through the store (what the motion button calls): one WRITE_MOTION_ENABLE each, nothing that moves. */
async function stopAndDisable(page, since) {
  await page.goto(`${APP_URL}#/control`);
  const t1 = Date.now();
  await press(page.getByTestId('estop'));
  const shown = page.locator('.toast').getByText(/Emergency stop/).first();
  await shown.waitFor({ timeout: DEVICE_WAIT_MS });
  const toast = await text(shown);
  await sleep(2500);
  const stopTx = txSince(await entriesOf(page), t1, /^WRITE_MOTION_ENABLE\b/).length;
  // The worker stamps its own entries; a second of margin, well after STOP's frame.
  const t2 = Date.now() - 1000;
  await disableMotion(page);
  await sleep(2500);
  const es = await entriesOf(page);
  const disableTx = txSince(es, t2, /^WRITE_MOTION_ENABLE\b/).length;
  const moved = txSince(es, since, new RegExp(`^(${MOTION_TX.join('|')})\\b`));
  return { stopTx, disableTx, moved, toast };
}

/** HIL-COMPAT-03 (a): v0.14 on the control port, on a page that never had a sample. */
async function compat03a(c03, page, connectAt, verdict) {
  await c03.step('(a) control port: unanswered, never too old', async () => {
    assert(verdict.verdict === 'unanswered', `the verdict is ${verdict.verdict} (${verdict.msg}), not unanswered`);
    const secs = (verdict.at - connectAt) / 1000;
    await page.locator('[data-testid="firmware-compat"][data-kind="unanswered"]').waitFor({ timeout: 5000 });
    const said = await text(page.getByTestId('firmware-compat').locator('span').first());
    assert(said === UNANSWERED, `the banner reads "${said}"`);
    const es = await entriesOf(page);
    const asked = txSince(es, connectAt, /^READ_DEVICE_INFO\b/).length;
    const versionAsked = txSince(es, connectAt, /^READ_FIRMWARE_VERSION\b/).length;
    const timeouts = es.filter((e) => e.t >= connectAt && e.cat === 'proto' && e.tag === 'timeout' && /READ_DEVICE_INFO/.test(String(e.data?.command ?? e.msg ?? ''))).length;
    assert(asked === 4, `device_info asked ${asked} times, 4 tries expected`);
    return `data-kind 'unanswered' ${secs.toFixed(1)} s after Connect ("${said.slice(0, 50)}…"); READ_DEVICE_INFO ×${asked} (${timeouts} timeouts), ` +
      `READ_FIRMWARE_VERSION ×${versionAsked} before it (each read retried 4× at ~2 s: firmwareCheck.ts:59-65, so ~16 s, not the ~8 s the behaviour estimates)`;
  });
  await c03.step('(a) Update firmware goes to #/firmware and hides there', async () => {
    await page.goto(`${APP_URL}#/control`);
    await press(page.getByTestId('update-firmware'));
    await waitUntil(async () => new URL(page.url()).hash === '#/firmware', 5000, 100);
    assert(new URL(page.url()).hash === '#/firmware', `Update firmware went to ${page.url()}`);
    await page.getByRole('heading', { name: 'Firmware', exact: true }).waitFor({ timeout: 5000 });
    const gone = await page.getByTestId('update-firmware').waitFor({ state: 'detached', timeout: 3000 }).then(() => true, () => false);
    assert(gone, 'Update firmware is still offered on the Firmware screen');
    const proto = await text(page.getByTestId('fw-protocol'));
    assert(proto === `no answer · this app speaks ${APP_PROTOCOL}`, `the Protocol row reads "${proto}"`);
    return `→ #/firmware, hidden there; Protocol row "${proto}"`;
  });
  await c03.step("(a) Control shows 'Not responding' with no readouts", async () => {
    await page.goto(`${APP_URL}#/control`);
    await page.getByRole('heading', { name: 'Control', exact: true }).waitFor({ timeout: 5000 });
    const badge = await text(page.getByTestId('responding'));
    const values = await page.locator('.readout .value').allTextContents();
    const shown = values.map(oneLine).filter((x) => !x.startsWith('—'));
    assert(badge === 'Not responding', `the status bar badge reads "${badge}"`);
    assert(shown.length === 0, `readouts show values: ${JSON.stringify(shown)}`);
    return `"${badge}", all ${values.length} readouts '—'`;
  });
  await c03.step('(a) Enable, jog, Home and Write to device refused, one toast each', async () => {
    const r = await refusedOnOld(page, UNANSWERED);
    const bad = r.results.filter((x) => x.toasts !== 1);
    assert(bad.length === 0, `toasts carrying the unanswered sentence: ${r.results.map((x) => `${x.label} ${x.toasts}`).join(', ')}`);
    assert(r.moved.length === 0, `sent: ${JSON.stringify(r.moved)}`);
    return `${r.results.map((x) => `${x.label}: 1 toast`).join('; ')}; locked on Control: ${JSON.stringify(r.locked)}; nothing sent`;
  });
}

/** Run test on v0.14 on the control port (HIL-COMPAT-07, and HIL-COMPAT-03 (a)'s Run). */
async function runTestOnOld(H, v, c03, page) {
  await chooseDataFolder(page);
  await H.seedProfiles(page, {
    sample: { serial: 'FL-Old', maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 },
    motion: { name: 'FL-Old-Motion', moves: [{ moveType: 'linear', moveParameters: { position: 2, velocity: 2, time: 0 } }] },
  });
  await H.selectSeeded(page);
  const runner = page.locator('.panel', { hasText: 'New Test' });
  const mark = Date.now();
  // Run records the gauge length from a live sample, so it waits for one
  // (TestRunner.tsx): v0.14 is silent on the control port and sends none, so
  // Run test stays disabled with the waiting text. Pressing is then not
  // possible; what is checked is that it stays so and nothing goes out.
  await sleep(3000);
  const runBtn = page.getByTestId('run-test');
  if (await runBtn.isDisabled()) {
    const waiting = (await runner.locator('.row span.muted').allTextContents()).map(oneLine).find((x) => x === WAITING_FOR_POSITION) ?? null;
    const samples = await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      return useStore.getState().latestSample !== null;
    });
    const es = await logSince(page, mark);
    const sent = es.filter((e) => e.cat === 'proto' && e.tag === 'tx' && /^WRITE_(SAMPLE_PROFILE|TEST_RUN|TEST_MOVE|TEST_WAVEFORM)\b/.test(e.msg ?? '')).map((e) => e.msg);
    const seen = `Run test disabled with ${waiting ? `"${waiting}"` : 'no waiting text'} (a live sample known: ${samples}); sent ${JSON.stringify(sent)}`;
    await c03.step('(a) Run test cannot start (no sample, so it waits for the position)', async () => {
      assert(waiting !== null && !samples && sent.length === 0, seen);
      return seen;
    });
    await v.check(C07, async () => {
      assert(waiting !== null, `${seen}: the runner does not say why Run is disabled`);
      assert(sent.length === 0, `${seen}: frames went out`);
      return `${seen}; nothing moved`;
    });
    return;
  }
  // Run is refused up front with the banner's reason (DQ-6): no run record, nothing on the wire.
  await H.openHistory(page).catch(() => {});
  const rowsBefore = await page.locator('tbody tr').count();
  await page.goto(`${APP_URL}#/control`);
  await press(runBtn);
  const said = await waitUntil(async () => {
    const spans = (await runner.locator('.row span.muted, p, .run-error').allTextContents()).map(oneLine);
    return spans.find((s) => /^Test failed|did not say which protocol|too old|newer than|couldn.t be written|started\.|Choose a data folder|may be stuck/.test(s)) ?? null;
  }, 30_000, 250);
  await sleep(1500);
  const es = await logSince(page, mark);
  const wire = (re) => es.filter((e) => e.cat === 'proto' && ['tx', 'ack', 'nack', 'timeout'].includes(e.tag) && re.test(e.tag === 'timeout' ? String(e.data?.command ?? '') : e.msg ?? '')).map((e) => `${e.tag} ${e.tag === 'timeout' ? e.data?.command : e.msg}`);
  const profile = wire(/^WRITE_SAMPLE_PROFILE\b/);
  const run = wire(/^WRITE_TEST_RUN\b/);
  const moves = wire(/^WRITE_TEST_(MOVE|WAVEFORM)\b/);
  const anyTx = es.filter((e) => e.cat === 'proto' && e.tag === 'tx' && !/^READ_(SAMPLE|STATE|MACHINE_STATE|FIRMWARE_VERSION|DEVICE_INFO)\b/.test(e.msg ?? '')).map((e) => e.msg);
  const warned = toastsSince(es, mark).filter((m) => m === UNANSWERED).length;
  await H.openHistory(page).catch(() => {});
  const rowsAfter = await page.locator('tbody tr').count();
  const seen = `runner "${said}", ${warned} warning(s) with the reason, History rows ${rowsBefore} → ${rowsAfter}, other frames sent ${JSON.stringify(anyTx)}`;
  await c03.step('(a) Run test gives the unanswered reason', async () => {
    assert(said === UNANSWERED, `${seen}; wanted "${UNANSWERED.slice(0, 80)}…"`);
    return seen;
  });
  await v.check(C07, async () => {
    const problems = [];
    if (said !== UNANSWERED) problems.push(`the runner said "${said}", not the banner's reason`);
    if (warned !== 1) problems.push(`${warned} warnings carried the reason`);
    if (rowsAfter !== rowsBefore) problems.push('a run record was created');
    if (profile.length) problems.push(`WRITE_SAMPLE_PROFILE went to the firmware anyway (${profile.join(', ')})`);
    if (run.length) problems.push(`TEST_RUN went out (${run.join(', ')})`);
    if (moves.length) problems.push(`the program went out (${moves.join(', ')})`);
    if (problems.length) throw new Error(`with v0.14 in flash, silent on the control port (verdict unanswered), Run test: ${problems.join('; ')} — ${seen}`);
    return `${seen}; no WRITE_SAMPLE_PROFILE, TEST_MOVE or TEST_RUN on the wire`;
  });
}

/** HIL-COMPAT-03 (b): the app connected through J1 (each connect resets the P2), v0.14 answering there with protocol 2. */
async function compat03b(c03) {
  const s = await openPage({ serial: { request: 'programming' } });
  const page = s.page;
  try {
    await page.goto(`${APP_URL}#/connect`);
    const t0 = Date.now();
    await press(page.getByTestId('connect-device'));
    // A granted port the Firmware page programs through asks first (it
    // restarts the machine); this fresh page has no such port remembered, so
    // it may connect at once. When it asks, the warning must name J1 and the
    // restart, and 'Connect anyway' goes ahead.
    const anyway = page.getByTestId('connect-programming-port');
    const connected = page.locator('.dot.connected');
    await anyway.or(connected).first().waitFor({ timeout: 15_000 });
    if (await anyway.isVisible()) {
      const warned = oneLine(await page.getByTestId('programming-port-warning').innerText());
      assert(/programming port \(header J1\)/.test(warned) && /restarts the machine/.test(warned), `the J1 warning reads "${warned}"`);
      await press(anyway);
    }
    await connected.waitFor({ timeout: 15_000 });
    const held = (await portFacts(page)).held;
    const verdict = await waitVerdict(page, t0, 60_000);
    await sleep(1500);
    await c03.step('(b) through J1: unanswered (or, in the race, firmwareTooOld)', async () => {
      assert(held === '0403:6015', `the app holds ${held}, not J1`);
      assert(verdict.verdict === 'unanswered' || verdict.verdict === 'firmwareTooOld', `the verdict is ${verdict.verdict} (${verdict.msg})`);
      const es = await entriesOf(page);
      const mismatched = es.filter((e) => e.t >= t0 && e.cat === 'proto' && e.tag === 'error' && /Mismatched NACK/.test(e.msg ?? '')).map((e) => e.msg);
      const deviceErrorAt = es.filter((e) => e.t >= t0 && e.cat === 'store' && e.tag === 'toast' && /^Device error/.test(e.msg ?? '')).map((e) => e.t);
      const deviceErrors = deviceErrorAt.map((t) => Math.round(t - t0));
      const unreadable = es.filter((e) => e.t >= t0 && e.cat === 'proto' && e.tag === 'unreadable-reply').map((e) => e.msg);
      const sampleUnreadable = unreadable.filter((m) => /READ_SAMPLE/.test(m ?? '')).length;
      const reason = verdict.verdict === 'firmwareTooOld' ? ` (nack reason ${JSON.stringify(verdict.data?.nackReason ?? verdict.data)})` : '';
      assert(mismatched.length <= 4, `${mismatched.length} 'Mismatched NACK' errors`);
      // Rate-limited: one 'Device error' toast per 5 s at most (useStore.ts:597-601).
      const tooClose = deviceErrorAt.slice(1).filter((t, i) => t - deviceErrorAt[i] < 5000).length;
      assert(tooClose === 0, `'Device error' toasts closer than the 5 s rate limit: at ${JSON.stringify(deviceErrors)} ms`);
      assert(sampleUnreadable <= 1, `READ_SAMPLE logged unreadable ${sampleUnreadable} times`);
      await page.goto(`${APP_URL}#/firmware`);
      await page.getByTestId('fw-protocol').filter({ hasText: /this app speaks/ }).waitFor({ timeout: 10_000 });
      const proto = await text(page.getByTestId('fw-protocol'));
      if (verdict.verdict === 'unanswered') assert(proto === `no answer · this app speaks ${APP_PROTOCOL}`, `the Protocol row reads "${proto}"`);
      return `held J1 (${held}); verdict ${verdict.verdict}${reason} ${((verdict.at - t0) / 1000).toFixed(1)} s after Connect; ` +
        `${mismatched.length} 'Mismatched NACK' error(s) (${JSON.stringify(mismatched.slice(0, 2))}), ${deviceErrors.length} 'Device error' toast(s) at ${JSON.stringify(deviceErrors)} ms (one per 5 s), ` +
        `READ_SAMPLE unreadable ${sampleUnreadable}× (${unreadable.length} unreadable replies in all); Protocol row "${proto}"`;
    });
    if (verdict.verdict === 'unanswered') {
      await c03.step('(b) Enable, jog, Home and Write to device refused, one toast each', async () => {
        const r = await refusedOnOld(page, UNANSWERED);
        const bad = r.results.filter((x) => x.toasts !== 1);
        assert(bad.length === 0, `toasts carrying the unanswered sentence: ${r.results.map((x) => `${x.label} ${x.toasts}`).join(', ')}`);
        assert(r.moved.length === 0, `sent: ${JSON.stringify(r.moved)}`);
        return r.results.map((x) => `${x.label}: 1 toast`).join('; ');
      });
    }
    await c03.step('(b) STOP and Disable: one WRITE_MOTION_ENABLE each', async () => {
      const r = await stopAndDisable(page, t0);
      assert(r.stopTx === 1 && r.disableTx === 1, `STOP sent ${r.stopTx}, Disable ${r.disableTx} WRITE_MOTION_ENABLE`);
      assert(r.moved.length === 0, `sent: ${JSON.stringify(r.moved)}`);
      return `STOP 1, Disable 1, "${r.toast}", no MANUAL_MOVE/TEST_MOVE/TEST_RUN`;
    });
    keepArtifact('HIL-FLASH.compat03b', { log: await readAppLog(page) });
  } finally {
    await disableMotion(page);
    await s.browser.close().catch(() => {});
  }
}

/**
 * The update loop from a fresh connect to v0.14 on the control port
 * (HIL-COMPAT-09): unanswered, Enable refused with that sentence, Update
 * firmware, which says the held port may be J1, Disconnect, Install
 * recommended over J1, Connect on the control port: the ok verdict with the
 * banner gone, then Enable and a 0.5 mm jog at 1 mm/s. The profile is read
 * fresh (and put back) before anything moves: v0.14 may have rewritten it.
 */
async function updateLoop(H, v, s, want, offline) {
  const { page, desk } = s;
  await v.check(C09, async () => {
    const notes = [offline.note];
    const problems = [];
    if (!offline.wrote) problems.push(`the flash made while disconnected ended "${offline.end}"`);
    if (!offline.stayed) problems.push('the flash made while disconnected did not leave the app disconnected');
    await instrument(page);
    const t0 = Date.now();
    await connectControl(page);
    const verdict = await waitVerdict(page, t0, 60_000);
    if (verdict.verdict !== 'unanswered') problems.push(`v0.14 on the control port gave ${verdict.verdict}, not unanswered`);
    await page.locator('[data-testid="firmware-compat"][data-kind="unanswered"]').waitFor({ timeout: 10_000 }).catch(() => {});
    notes.push(`unanswered ${((verdict.at - t0) / 1000).toFixed(1)} s after Connect`);
    await page.goto(`${APP_URL}#/control`);
    await page.getByText(/Motion: /).waitFor({ timeout: DEVICE_WAIT_MS });
    const before = toastsSince(await entriesOf(page), t0).filter((m) => m === UNANSWERED).length;
    const enable = page.getByRole('button', { name: 'Enable motion', exact: true });
    if ((await enable.count()) && (await enable.isEnabled())) await press(enable);
    else {
      notes.push("the motion button is 'Motion …' (no state from v0.14): Enable asked through the store action it calls");
      await page.evaluate(async () => {
        const { useStore } = await import('/src/store/useStore.ts');
        await useStore.getState().setMotionEnabled(true);
      });
    }
    await sleep(1000);
    const es = await entriesOf(page);
    const unansweredToasts = toastsSince(es, t0).filter((m) => m === UNANSWERED).length - before;
    const tooOld = toastsSince(es, t0).filter((m) => /too old/.test(m ?? '')).length;
    if (unansweredToasts !== 1) problems.push(`Enable showed ${unansweredToasts} toasts with the unanswered sentence`);
    if (tooOld) problems.push(`${tooOld} 'too old' toast(s)`);
    notes.push(`Enable refused with the unanswered sentence (${unansweredToasts} toast, ${tooOld} 'too old')`);
    await press(page.getByTestId('update-firmware'));
    await waitUntil(async () => new URL(page.url()).hash === '#/firmware', 5000, 100);
    if (new URL(page.url()).hash !== '#/firmware') problems.push(`Update firmware went to ${page.url()}`);
    // v0.14 never reports a protocol on the held port, so the page cannot tell it from J1.
    await page.getByTestId('flash-target').filter({ hasText: /\S/ }).waitFor({ timeout: 15_000 }).catch(() => {});
    await page.getByTestId('flash-target').filter({ hasText: HELD_MAY_BE_J1 }).waitFor({ timeout: 5000 }).catch(() => {});
    const heldTarget = await text(page.getByTestId('flash-target'));
    if (heldTarget !== HELD_MAY_BE_J1) problems.push(`while connected the Programming port read "${heldTarget}", not "${HELD_MAY_BE_J1}"`);
    await page.goto(`${APP_URL}#/connect`);
    await press(page.getByRole('button', { name: 'Disconnect', exact: true }));
    await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });

    // With no session neither granted port has shown itself to be the control
    // port (v0.14 never answered on it), so the page may ask which one is J1;
    // the operator picks J1 (resolveTarget), and the target must then be it.
    // With no session there is no verdict either, so Install recommended is
    // offered without leading.
    const r = await flash(page, desk, { recommended: true, reconnect: false });
    keepArtifact('HIL-FLASH.compat09', r);
    if (r.targetFirst !== J1 && !CHOOSE_J1.test(r.targetFirst)) {
      problems.push(`after Disconnect the Programming port read "${r.targetFirst}", neither ${J1} nor the question which port is J1`);
    }
    if (r.target !== J1) problems.push(`after choosing, the Programming port read "${r.target}", not ${J1}`);
    if (r.button !== `Install recommended firmware (${BENCH_FW})`) problems.push(`the button reads "${r.button}"`);
    if (!r.end || r.end.error || !NOT_ASKED.test(r.end.text)) problems.push(`'${r.button}' ended "${r.end?.text ?? '(did not end)'}" (${phases(r.seen).join(' → ')})`);
    if (s.served && JSON.stringify(s.served.fetched) !== JSON.stringify([`MaD-Firmware-${BENCH_FW}.bin`])) problems.push(`fetched ${JSON.stringify(s.served.fetched)}`);
    const progOpened = r.after.opens.programming - r.before.opens.programming;
    if (progOpened !== 1) problems.push(`J1 was opened ${progOpened} times`);
    const tConnect = Date.now();
    await connectControl(page);
    const b = await awaitReconnect(page, tConnect, 60_000);
    await page.goto(`${APP_URL}#/firmware`);
    const protocolRow = await text(page.getByTestId('fw-protocol'));
    if (b.timedOut) problems.push(`Connect gave no verdict (${b.connection})`);
    else {
      if (b.ports?.held !== CONTROL) problems.push(`Connect held ${b.ports?.held}, not the control port`);
      if (b.verdict !== 'ok') problems.push(`Connect's verdict is ${b.verdict}`);
      if ((b.readFw ?? b.fw) !== BENCH_FW) problems.push(`the board reports ${b.readFw ?? b.fw}, not the recommended ${BENCH_FW}`);
    }
    if (protocolRow !== `${APP_PROTOCOL} · this app speaks ${APP_PROTOCOL}`) problems.push(`the Protocol row reads "${protocolRow}"`);
    if (await page.getByTestId('firmware-compat').count()) problems.push(`the banner stayed: "${await text(page.getByTestId('firmware-compat'))}"`);
    if (problems.length) throw new Error(`${problems.join('; ')} — ${notes.join('; ')}`);
    notes.push(
      `connected, the Programming port read "${heldTarget}"; after Disconnect it read "${r.targetFirst}", then J1 "${r.target}"; '${r.button}': ${phases(r.seen).join(' → ')}; ` +
        `Connect on ${CONTROL}: "${protocolRow}", banner gone, fw ${b.readFw ?? b.fw}`,
    );

    const prof = await checkProfile(page, want, { readProfile, writeProfile, profileDiff });
    assert(prof.read, 'the machine never sent its profile after the update');
    notes.push(prof.off.length ? `the profile came back changed (${prof.off.join(', ')}); written back before moving` : 'profile as the bench left it');

    await page.goto(`${APP_URL}#/control`);
    await enableMotion(page);
    try {
      await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').fill('0.5');
      await page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input').fill('1');
      const start = await H.readoutNum(page, 'Machine Position');
      const setWas = await H.readoutNum(page, 'Machine Target');
      await press(page.getByRole('button', { name: '+ Jog up' }));
      const after = await H.settleMotion(page, { setpointWas: Number.isFinite(setWas) ? setWas : null, timeoutMs: 20_000 });
      const moved = after - start;
      if (!(Math.abs(moved - 0.5) < 0.1)) throw new Error(`${notes.join('; ')}; the 0.5 mm jog at 1 mm/s moved ${moved.toFixed(4)} mm`);
      notes.push(`Enable accepted; 0.5 mm jog at 1 mm/s moved ${moved.toFixed(4)} mm (${start.toFixed(4)} → ${after.toFixed(4)})`);
    } finally {
      await disableMotion(page);
    }
    return notes.join('; ');
  });
}

/** The bench profile, read fresh and written back if v0.14 changed it (on a page on the bench image). */
async function profileBack(page, want) {
  const prof = await checkProfile(page, want, { readProfile, writeProfile, profileDiff });
  if (!prof.read) return 'profile: the machine never sent it';
  return `profile: ${prof.off.length ? `written back (${prof.off.join(', ')})` : 'as the bench left it'}`;
}

/**
 * The flash loop (HIL-FLASH): on the bench image FW-06 and FW-01; a local
 * flash to hil-fw02 (FW-02); v0.14 written while disconnected; v0.14 on the
 * control port of the page that knew the bench (COMPAT-12, stale) and of a
 * fresh one (COMPAT-03 (a), COMPAT-12, COMPAT-07); v0.14 through J1
 * (COMPAT-03 (b)); then the update loop from a fresh connect (COMPAT-09).
 */
async function flashLoop(H) {
  const v = book(H.verdicts('HIL-FLASH'), LOOP_IDS);
  const facts = { bench: imageFacts(BENCH_IMAGE), next: imageFacts(NEW_IMAGE), old: imageFacts(OLD_IMAGE) };
  const missing = Object.entries(facts).filter(([, f]) => !f).map(([k]) => ({ bench: BENCH_IMAGE, next: NEW_IMAGE, old: OLD_IMAGE })[k]);
  if (missing.length) {
    v.rest(`needs ${missing.join(' and ')} on the host (E2E_HIL_FW_DIR) — expected: the scenario flashes it`, { blocked: true });
    v.settle();
    return;
  }
  const want = H.machine().config;
  const c03 = claim(C03);
  const c12 = claim(C12);
  const live = [];
  let crash = null;
  let stop = '';
  try {
    // ── Page 1: the bench image ──
    const s1 = await openPage();
    live.push(s1);
    const p1 = s1.page;
    await connectToSil(p1);
    await chooseDataFolder(p1);
    await awaitResponding(p1);
    await instrument(p1);
    const fw = await statusBarFw(p1);
    assert(fw === BENCH_FW, `the bench answers fw ${fw}, not ${BENCH_FW}`);

    await pngAsFirmware(v, p1);
    await flashWhileTesting(H, v, p1, s1.desk);
    await localFlashToNew(v, p1, s1.desk, facts.next);
    const offline = await flashOldWhileDisconnected(p1, s1.desk);
    if (!offline.wrote) {
      stop = `v0.14 was not written: ${offline.note}`;
    } else {
      // Page 1 again, on v0.14 now: the configuration it read from the bench is still in its store.
      const t1 = Date.now();
      await connectControl(p1);
      await waitVerdict(p1, t1, 60_000);
      const stale = await settingsView(p1, 3000).catch((e) => ({ error: msg(e) }));
      keepArtifact('HIL-FLASH.page1', { stale, log: await readAppLog(p1) });
      await disableMotion(p1);
      await s1.browser.close();
      live.splice(live.indexOf(s1), 1);

      // ── Page 2: a fresh connect to v0.14 on the control port ──
      const s2 = await openPage();
      live.push(s2);
      const p2 = s2.page;
      await instrument(p2);
      const t2 = Date.now();
      await connectControl(p2);
      const v2 = await waitVerdict(p2, t2, 60_000);
      await compat03a(c03, p2, t2, v2);
      const fresh = await settingsView(p2, 10_000);
      await c12.step('Settings on v0.14', async () => {
        const problems = [];
        if (!fresh.readDisabled) problems.push(`'Read from device' is offered on v0.14 (verdict ${v2.verdict})`);
        if (fresh.notRead !== NOT_READ || fresh.reading) {
          problems.push(
            `on a fresh connect to v0.14 (verdict ${v2.verdict}) the configuration panel reads "${fresh.after}" after 10 s ` +
              `(config-not-read: ${JSON.stringify(fresh.notRead)}), not "${NOT_READ}"`,
          );
        }
        if (stale?.name != null) {
          problems.push(
            `and after flashing v0.14 in the same session it still showed the previous firmware's configuration ` +
              `(Name "${stale.name}") as this machine's${stale.readDisabled ? '' : ", and 'Read from device' changed nothing"}`,
          );
        }
        if (problems.length) {
          throw new Error(`BUG-43: ${problems.join('; ')}. The store keeps the last configuration across connections`);
        }
        return `Read from device disabled; "${fresh.notRead}"${stale && !stale.error ? `; the same page after flashing v0.14: Name ${JSON.stringify(stale.name)}, "${stale.notRead ?? stale.after}"` : ''}`;
      });
      await runTestOnOld(H, v, c03, p2);
      await c03.step('(a) calibration disabled; STOP and Disable: one WRITE_MOTION_ENABLE each', async () => {
        await p2.goto(`${APP_URL}#/settings`);
        await p2.getByRole('heading', { name: 'Settings' }).first().waitFor({ timeout: DEVICE_WAIT_MS });
        const run = p2.getByRole('button', { name: 'Run check' });
        const calib = (await run.count()) === 0 ? 'absent (no configuration read)' : (await run.isDisabled()) ? 'disabled' : 'ENABLED';
        assert(calib !== 'ENABLED', "'Run check' is enabled");
        const r = await stopAndDisable(p2, t2);
        assert(r.stopTx === 1 && r.disableTx === 1, `STOP sent ${r.stopTx}, Disable ${r.disableTx} WRITE_MOTION_ENABLE`);
        assert(r.moved.length === 0, `sent: ${JSON.stringify(r.moved)}`);
        return `calibration ${calib}; STOP 1, Disable 1 WRITE_MOTION_ENABLE ("${r.toast}"), no MANUAL_MOVE/TEST_MOVE/TEST_RUN all session`;
      });
      keepArtifact('HIL-FLASH.page2', { fresh, log: await readAppLog(p2) });
      await disableMotion(p2);
      await s2.browser.close();
      live.splice(live.indexOf(s2), 1);

      // ── Page 3: through J1 ──
      await compat03b(c03);

      // ── Page 4: the update loop ──
      const s4 = await openPage();
      live.push(s4);
      await updateLoop(H, v, s4, want, offline);
      keepArtifact('HIL-FLASH.page4', { log: await readAppLog(s4.page) });
    }
  } catch (err) {
    crash = err;
    console.log(`    scenario stopped: ${msg(err)}`);
  } finally {
    try {
      const back = await ensureBench(live, { onBench: (page) => profileBack(page, want) });
      console.log(`    bench: ${back.notes.join('; ')}`);
    } catch (err) {
      console.log(`    bench NOT restored: ${msg(err)}`);
      crash = crash ?? err;
    }
  }
  if (c03.ok.length || c03.bad.length) {
    if (crash && !v.has(C09)) c03.bad.push(`not finished: ${msg(crash)}`);
    verdictOfClaim(v, c03);
  }
  if (c12.ok.length || c12.bad.length) verdictOfClaim(v, c12);
  v.rest(`not reached: ${crash ? `the scenario stopped (${msg(crash)})` : stop || 'an earlier step did not get there'}`);
  if (crash) throw crash;
  v.settle();
}

/**
 * A flash cut at 50% of its upload (HIL-FW-10), on the bench image, of the
 * v0.14 image: the screen must say the flash failed and in which phase, and
 * after a power cycle the board must boot the bench image. Twice: as a USB
 * unplug of J1 (its streams error, as Chrome does when the device goes) and
 * as the J1 bridge going away (the behaviour's recipe: the socket closes and
 * the port's writes go nowhere). A J1 reset stands in for the power cycle:
 * both start the ROM's boot from SPI flash, and the debug log names what booted.
 */
async function interruptedFlash(H) {
  const v = book(H.verdicts('HIL-FLASH-2'), [FW10]);
  const bench = imageFacts(BENCH_IMAGE);
  const old = imageFacts(OLD_IMAGE);
  if (!bench || !old) {
    v.rest(`needs ${!bench ? BENCH_IMAGE : OLD_IMAGE} on the host (E2E_HIL_FW_DIR) — expected: the scenario flashes it`, { blocked: true });
    v.settle();
    return;
  }
  let s = null;
  let crash = null;
  const runs = [];
  try {
    s = await openPage();
    await connectToSil(s.page);
    await instrument(s.page);
    const fw = await statusBarFw(s.page);
    assert(fw === BENCH_FW, `the bench answers fw ${fw}, not ${BENCH_FW}`);
    for (const how of ['unplug', 'silent']) {
      const r = await flash(s.page, s.desk, { file: OLD_IMAGE, cut: { pct: 50, how } });
      const failed = (await logSince(s.page, r.started)).filter((e) => e.cat === 'flash' && e.tag === 'failed').pop() ?? null;
      // The power cycle's stand-in: reset through J1 and read what boots.
      await waitPageTime(s.page, 1000);
      const boot = await H.j1Reset({ captureMs: 6000 });
      const back = await H.awaitBooted(s.page, { reconnect: true }).then(
        (st) => ({ connection: st.connection, responding: st.responding, firmware: st.firmware, compat: st.compat }),
        (e) => ({ error: msg(e) }),
      );
      const statusFw = await statusBarFw(s.page);
      const run = {
        how,
        cut: r.cut,
        phases: phases(r.seen),
        end: r.end,
        loggedPhase: failed ? (failed.data?.phase ?? null) : null,
        loggedError: failed ? failed.msg : null,
        boot: boot.said,
        // The debug build names its version on J1; the production image says it only over the protocol.
        bootVersion: H.HIL_DEBUG_IMAGE ? boot.version : back.firmware ?? null,
        back: { ...back, statusFw },
      };
      runs.push(run);
      keepArtifact(`HIL-FLASH-2.${how}`, { ...r, failedLog: failed, boot });
      console.log(`    ${how}: cut at ${r.cut?.pct ?? '—'}%; ${run.phases.join(' → ')}; after ${boot.said}; back: ${JSON.stringify(run.back)}`);
      // Never cut a flash on a board that is not on the bench image.
      if (run.bootVersion !== BENCH_FW || back.compat !== 'ok' || statusFw !== BENCH_FW) break;
    }
    await v.check(FW10, async () => {
      const problems = [];
      const told = [];
      for (const run of runs) {
        const label = run.how === 'unplug' ? 'J1 unplugged at' : 'J1 bridge gone at';
        const at = run.cut ? `${run.cut.pct}%` : 'no cut';
        if (!run.cut) problems.push(`${run.how}: the upload never reached 50% (${run.phases.join(' → ')})`);
        if (!run.end) problems.push(`${run.how}: the flash never ended (${run.phases.join(' → ')})`);
        else if (!run.end.error) {
          problems.push(
            `BUG-42: ${label} ${at}: the screen reported "${run.end.text}" — success — although the upload stopped there ` +
              '(nothing in flash mode reads the board back: program.ts)',
          );
        } else if (!/upload/i.test(run.end.text)) {
          problems.push(
            `${label} ${at}: the failure reads "${run.end.text}", which does not name the phase ` +
              `(the log has it: phase '${run.loggedPhase}'; Firmware.tsx:219 shows err.message only)`,
          );
        }
        const b = run.back;
        if (run.bootVersion !== BENCH_FW || b.error || b.compat !== 'ok' || !b.responding || b.statusFw !== BENCH_FW) {
          problems.push(`${run.how}: after the cut and a J1 reset the board booted "${run.boot}" and answers ${JSON.stringify(b)}, not ${BENCH_FW} (ok, Responding)`);
        } else {
          told.push(`${label} ${at}: "${run.end?.text}" → after a J1 reset '${run.boot}', the session back on ${BENCH_FW}, Responding`);
        }
      }
      if (runs.length < 2) problems.push('the second cut was not run (the board was not on the bench image after the first)');
      const reset = "a J1 reset (RESn) stands in for the power cycle: both boot the ROM from SPI flash";
      if (problems.length) throw new Error(`${problems.join('; ')}. Previous firmware: ${told.join('; ') || 'not shown'}; ${reset}`);
      return `${told.join('; ')}; ${reset}`;
    });
  } catch (err) {
    crash = err;
    console.log(`    scenario stopped: ${msg(err)}`);
  } finally {
    try {
      const want = H.machine().config;
      const back = await ensureBench([s], { onBench: (page) => profileBack(page, want) });
      console.log(`    bench: ${back.notes.join('; ')}`);
    } catch (err) {
      console.log(`    bench NOT restored: ${msg(err)}`);
      crash = crash ?? err;
    }
  }
  v.rest(`not reached: ${crash ? `the scenario stopped (${msg(crash)})` : 'an earlier step did not get there'}`);
  if (crash) throw crash;
  v.settle();
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  return [
    {
      id: 'HIL-FLASH',
      name: 'Firmware screen: a PNG, flashing mid-test, a local flash over J1, v0.14 on both ports, Install recommended back',
      opensProgrammingPort: true,
      run: () => flashLoop(H),
    },
    {
      id: 'HIL-FLASH-2',
      name: 'A flash cut at 50% of its upload (J1 unplugged, J1 bridge gone) leaves the bench image bootable',
      opensProgrammingPort: true,
      run: () => interruptedFlash(H),
    },
  ];
}
