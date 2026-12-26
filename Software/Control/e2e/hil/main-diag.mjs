/* global window, document, performance, setInterval, clearInterval, console, URL */
/**
 * HIL-MAIN-DIAG: the bytes of failed commands in the session log and the bug
 * report, and the five-minute raw serial window (#345), on the real machine
 * (e2e/hil/behaviours.json, scenario NEW:HIL-MAIN-DIAG).
 *
 *   HIL-MAIN-DIAG-REFUSED  a jog the machine refuses, a jog it never hears,    HIL-DIAG-13, -14, -19, -18
 *                          an unanswered program open and TEST_RUN, an
 *                          unanswered configuration write carrying a typed
 *                          name, and the report with the serial window off
 *   HIL-MAIN-DIAG-UPLOAD   a program upload whose batch-3 ACKs are lost: the    HIL-DIAG-15, -16
 *                          bytes in the log, in the issue, and after a reload
 *   HIL-MAIN-DIAG-WINDOW   six minutes of streaming: the window the report      HIL-DIAG-17, -20
 *                          carries, and building it while streaming
 *
 * new-compat-lib.mjs installMainTap taps the page's socket to the control
 * bridge: 'zero' mangling sends the app's frame as zeros of the same length
 * (the firmware never sees a 0x55, so nothing answers) and keeps the original;
 * 'crc' inverts its CRC (BAD_CRC NACK); the ACKs of TEST_MOVE batches can be
 * dropped from a given batch on (the machine stored it, the app never hears).
 * Every write the app sends is kept with its payload as hex.
 *
 * Main (#344) locks the jog buttons while motion is off, so the machine's own
 * refusal of a pressed '+ Jog up' is made the way HIL-MAIN-NACK does: motion
 * is turned off through the store just after a state frame, and the button,
 * still enabled until the next 1 Hz state, is pressed in that window.
 *
 * The bench: a free motor (1 mm = 1 rev), no specimen. Jogs are 1 mm at 1-5
 * mm/s; programs dither 0.5 mm. Motion goes off in every finally; scenarios
 * that leave a program channel open (a failed upload or start, BUG-2) end with
 * the reboot command.
 */
import { Buffer } from 'node:buffer';
import { connectToSil, newSilPage, press, enableMotion, awaitResponding, markAppLog, waitPageTime, APP_URL, DEVICE_WAIT_MS } from '../fixtures.mjs';
import { lin, sampleProfile, seed, selectProfiles, pressRun, liveMedian, readyOnLive } from './link-sd-lib.mjs';
import {
  TAP_ARG,
  armAckDrop,
  armMangle,
  claim,
  clearToasts,
  disarmAckDrop,
  disarmMangle,
  downloadKeeper,
  hexOf,
  installMainTap,
  ledger,
  logNow,
  motionOff,
  msg,
  oneLine,
  pageNow,
  pick,
  say,
  sleep,
  tapGet,
  toastsOf,
  until,
  within,
} from './new-compat-lib.mjs';

const STORE = '/src/store/useStore.ts';
const SESSION = '/src/device/session.ts';
const JOG_REJECTED = 'Jog was rejected by the machine.';
/** A jog the machine never answered (commandResult.ts commandFailureMessage, 'unanswered'). */
const JOG_UNANSWERED = 'Jog got no answer from the machine.';
const MOTION_DISABLED = 0x20;
const SECRET = 'HILSECRET789';
const SECRET_HEX = hexOf(Buffer.from(SECRET, 'ascii'));

/** The Move the app sends ahead of every jog (G91, relative), encoded by the app's own codec. */
const encodeMove = (page, move) =>
  page.evaluate(async (m) => {
    const codec = await import('/src/protocol/generated/protoemb.ts');
    return Array.from(codec.encodeMove(m));
  }, move);

/** Control with a known state. */
async function gotoControl(page) {
  await page.goto(`${APP_URL}#/control`);
  await page.getByText(/^Motion: (enabled|disabled)$/).waitFor({ timeout: DEVICE_WAIT_MS });
}

const motionBadge = (page) =>
  page.evaluate(() => /Motion: (enabled|disabled)/.exec(document.body.innerText)?.[1] ?? null);

/** '1 mm' preset and a speed, motion on (#344 locks them otherwise). */
async function jogSettings(page, speed) {
  await press(page.getByRole('button', { name: '1 mm', exact: true }));
  await page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input').fill(String(speed));
}

/** STOP through the store, best effort. */
async function safeStop(page) {
  try {
    if (!page || page.isClosed()) return;
    await Promise.race([
      page.evaluate(async (store) => {
        const s = (await import(store)).useStore.getState();
        if (s.connection === 'connected') await s.emergencyStop();
      }, STORE),
      sleep(5000),
    ]);
  } catch {
    /* best effort */
  }
}

/** The live machine positions (mm) the page sees from now until `stop()`. */
async function trackPositions(page) {
  await page.evaluate(() => {
    clearInterval(window.__mdPos?.timer);
    const xs = [];
    const timer = setInterval(() => {
      const s = globalThis.__madLive?.latest();
      if (s) xs.push(s.machinePosition);
    }, 20);
    window.__mdPos = { xs, timer };
  });
  return () =>
    page.evaluate(() => {
      const w = window.__mdPos;
      clearInterval(w.timer);
      const xs = w.xs.filter(Number.isFinite);
      return { n: xs.length, min: Math.min(...xs), max: Math.max(...xs) };
    });
}

/** About › Report a bug: fill the summary, set the serial window, Review; what the review says. */
async function reviewReport(page, summary, { serial = true } = {}) {
  await page.evaluate(async (store) => (await import(store)).useStore.getState().setUnsavedWork(null), STORE);
  await page.goto(`${APP_URL}#/about`);
  const box = page.getByTestId('report-summary');
  await box.waitFor({ timeout: DEVICE_WAIT_MS });
  await box.fill(summary);
  const tick = page.getByTestId('report-include-serial');
  if ((await tick.isChecked()) !== serial) await tick.setChecked(serial);
  await press(page.getByTestId('report-review'));
  const preview = page.getByTestId('report-preview');
  await preview.waitFor({ timeout: 60_000 });
  const included = (await preview.locator('ul').first().locator('li').allTextContents()).map(oneLine);
  const disclosures = (await page.getByTestId('report-disclosures').locator('li').allTextContents()).map(oneLine);
  const size = /File size: (\d+) KB/.exec(oneLine(await preview.textContent()))?.[1];
  return { included, disclosures, sizeKb: size === undefined ? NaN : Number(size) };
}

/** Download and open issue (GitHub stubbed): the bundle and the issue URL's fields. */
async function submitReport(page, downloads, popups) {
  const n0 = downloads.count;
  const p0 = popups.length;
  await press(page.getByTestId('report-submit'));
  const file = await until('the bundle download', async () => downloads.since(n0).find((d) => d.text !== null || d.error), 60_000, 200);
  const tab = await until('the issue tab', async () => popups[p0] ?? null, 15_000, 100);
  await tab.waitForLoadState('domcontentloaded').catch(() => {});
  const url = new URL(tab.url());
  await tab.close().catch(() => {});
  if (file.error) throw new Error(`the bundle download failed: ${file.error}`);
  return { name: file.name, text: file.text, bundle: JSON.parse(file.text), url, errors: url.searchParams.get('errors') ?? '' };
}

/** A page with the tap, GitHub stubbed (nothing is submitted), downloads and popups kept. */
async function diagPage() {
  const session = await newSilPage();
  const { page } = session;
  await page.addInitScript(installMainTap, TAP_ARG);
  const ctx = page.context();
  const popups = [];
  ctx.on('page', (p) => popups.push(p));
  await ctx.route('https://github.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>HIL stub of the GitHub issue form</body></html>' }));
  await ctx.route('https://api.github.com/**', (route) =>
    route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ message: 'Bad credentials' }) }));
  return { ...session, popups, downloads: downloadKeeper(page) };
}

/** Entries for one command's write ('WRITE_TEST_MOVE(4)' style) that carry payloadHex. */
const withBytes = (entries, name) => entries.filter((e) => e.cat === 'proto' && String(e.msg ?? '') === name && typeof e.data?.payloadHex === 'string');

// ═══ HIL-MAIN-DIAG-REFUSED: DIAG-13, -14, -19, -18 ═════════════════════════

async function refusedScenario(H) {
  const ID = 'HIL-MAIN-DIAG-REFUSED';
  const v = H.verdicts(ID);
  const L = ledger(v, ['HIL-DIAG-13', 'HIL-DIAG-14', 'HIL-DIAG-19', 'HIL-DIAG-18']);
  let s = null;
  let fatal = '';
  try {
    s = await diagPage();
    const { page } = s;
    await connectToSil(page);
    // A fresh machine: motion off, nothing latched.
    await H.reboot(page);
    await gotoControl(page);
    await H.awaitRest(page);
    const g91 = hexOf(await encodeMove(page, { g: 91, x: 0, f: 0, p: 0 }));
    const moveSize = g91.split(' ').length;

    // ── HIL-DIAG-13 ──
    const c13 = claim('HIL-DIAG-13');
    try {
      // (A) The machine refuses: motion off, the jog through the store action the button calls.
      await c13.step('a jog refused by the machine (MOTION_DISABLED) logs its bytes', async () => {
        if ((await motionBadge(page)) !== 'disabled') throw new Error('HARNESS: motion is not disabled');
        const t = await pageNow(page);
        const ok = await page.evaluate(async (store) => (await (await import(store)).useStore.getState().manualMove(1, 1)).outcome === 'accepted', STORE);
        await sleep(600);
        const es = await logNow(page);
        const tap = await tapGet(page);
        const nacks = tap.replies.filter((x) => x.t >= t && x.cmd === 3);
        const rtt = pick(es, 'proto', 'rtt', t).filter((e) => e.msg === 'WRITE_MANUAL_MOVE(3)');
        const wire = tap.writes.filter((w) => w.t >= t && w.cmd === 3);
        const problems = [];
        if (ok !== false) problems.push(`manualMove resolved ${ok}`);
        if (nacks.length !== 1 || nacks[0].k !== 'nack' || nacks[0].reason !== MOTION_DISABLED) problems.push(`the machine answered ${JSON.stringify(nacks)}`);
        if (rtt.length !== 1) problems.push(`${rtt.length} rtt WRITE_MANUAL_MOVE(3) entries`);
        const d = rtt[0]?.data ?? {};
        if (d.success !== false || d.bytes !== moveSize || d.payloadHex !== g91) problems.push(`rtt data ${JSON.stringify(d)}, want success false, bytes ${moveSize}, payloadHex '${g91}'`);
        if (wire.length !== 1 || wire[0].hex !== d.payloadHex) problems.push(`the wire carried ${JSON.stringify(wire.map((w) => w.hex))}`);
        if (problems.length) throw new Error(problems.join('; '));
        return `useStore.manualMove(1, 1) with motion off ('+ Jog up' is locked then, #344): NACK [55 00 03 20]; rtt WRITE_MANUAL_MOVE(3) {success false, bytes ${d.bytes}, payloadHex '${d.payloadHex}'} = the G91 header on the wire`;
      });
      // (B) The button itself, pressed while the machine has motion off and the app has not heard yet.
      await c13.step("a pressed '+ Jog up' the machine refuses: the toast and the bytes", async () => {
        const jogBtn = page.getByRole('button', { name: '+ Jog up', exact: true });
        const notes = [];
        for (let attempt = 0; attempt < 8; attempt += 1) {
          await until("'Motion: disabled'", async () => (await motionBadge(page)) === 'disabled', 4000, 50);
          await enableMotion(page);
          await until('+ Jog up enabled', async () => jogBtn.isEnabled(), 5000, 50);
          if (attempt === 0) await jogSettings(page, 1);
          const n0 = (await tapGet(page)).states;
          await until('a state frame', async () => (await tapGet(page)).states > n0, 3000, 10);
          // Motion off behind the app's back, through the device client: the store
      // locks '+ Jog up' as soon as its own Disable is ACKed, so only a disable
      // it did not send leaves the machine refusing while the button is live.
      const off = await page.evaluate(async (session) => (await (await import(session)).deviceClient.setMotionEnabled(false)).outcome === 'accepted', SESSION);
          await sleep(40);
          if (!off || !(await jogBtn.isEnabled())) {
            notes.push(`attempt ${attempt}: disable ${off}, button already locked`);
            continue;
          }
          await clearToasts(page);
          const t = await pageNow(page);
          await press(jogBtn, { timeout: 500 });
          await sleep(1000);
          const es = await logNow(page);
          const tap = await tapGet(page);
          const replies = tap.replies.filter((x) => x.t >= t && x.cmd === 3);
          if (replies.some((x) => x.k === 'ack')) {
            await safeStop(page);
            notes.push(`attempt ${attempt}: the jog was ACKed (the disable had not landed); stopped`);
            continue;
          }
          const rtt = pick(es, 'proto', 'rtt', t).filter((e) => e.msg === 'WRITE_MANUAL_MOVE(3)');
          const toasts = toastsOf(es, JOG_REJECTED, t).length;
          const d = rtt[0]?.data ?? {};
          const problems = [];
          if (replies.length !== 1 || replies[0].reason !== MOTION_DISABLED) problems.push(`the machine answered ${JSON.stringify(replies)}`);
          if (toasts !== 1) problems.push(`${toasts} '${JOG_REJECTED}' toast(s)`);
          if (rtt.length !== 1 || d.success !== false || d.bytes !== moveSize || d.payloadHex !== g91) problems.push(`rtt ${JSON.stringify(rtt.map((e) => e.data))}`);
          if (problems.length) throw new Error(`${problems.join('; ')}${notes.length ? ` (${notes.join('; ')})` : ''}`);
          return `pressed with motion disabled behind the app (attempt ${attempt + 1}): NACK MOTION_DISABLED, one '${JOG_REJECTED}', rtt {success false, bytes ${d.bytes}, payloadHex '${d.payloadHex}'}`;
        }
        throw new Error(`HARNESS: no press landed in the window (${notes.join('; ')})`);
      });
      // (C) An ACKed jog carries no bytes.
      await c13.step('an ACKed jog: success true, no bytes', async () => {
        await until("'Motion: disabled'", async () => (await motionBadge(page)) === 'disabled', 4000, 50);
        await enableMotion(page);
        await jogSettings(page, 5);
        const setWas = await H.readoutNum(page, 'Machine Target');
        const t = await pageNow(page);
        await press(page.getByRole('button', { name: '+ Jog up', exact: true }));
        await H.settleMotion(page, { setpointWas: Number.isFinite(setWas) ? setWas : null, timeoutMs: 15_000 }).catch(() => null);
        const es = await logNow(page);
        const rtt = pick(es, 'proto', 'rtt', t).filter((e) => e.msg === 'WRITE_MANUAL_MOVE(3)');
        const bad = rtt.filter((e) => e.data?.success !== true || 'bytes' in (e.data ?? {}) || 'payloadHex' in (e.data ?? {}));
        // Back where it was.
        const back = await H.readoutNum(page, 'Machine Target');
        await press(page.getByRole('button', { name: '− Jog down', exact: true }));
        await H.settleMotion(page, { setpointWas: Number.isFinite(back) ? back : null, timeoutMs: 15_000 }).catch(() => null);
        await motionOff(page);
        if (rtt.length !== 2 || bad.length) throw new Error(`rtt entries ${JSON.stringify(rtt.map((e) => e.data))}`);
        return `G91 and G0 each rtt {success true, durMs ${rtt.map((e) => e.data.durMs).join('/')}} with no bytes and no payloadHex`;
      });
      c13.note('not run here: a refused enable on a faulted machine and a refused TEST_RUN (the bench cannot fault on demand; a TEST_RUN over a running test hangs the firmware, BUG-1) — the same rtt path (DeviceSession.worker.ts:708-728)');
    } catch (err) {
      c13.bad.push(`stopped: ${msg(err)}`);
    }
    L.claim(c13);

    // ── HIL-DIAG-14: a jog the machine never hears ──
    const c14 = claim('HIL-DIAG-14');
    try {
      await motionOff(page);
      await until("'Motion: disabled'", async () => (await motionBadge(page)) === 'disabled', 4000, 50);
      await enableMotion(page);
      await jogSettings(page, 5);
      await clearToasts(page);
      const track = await trackPositions(page);
      const t = await pageNow(page);
      await armMangle(page, 3, 'zero');
      await press(page.getByRole('button', { name: '+ Jog up', exact: true }));
      await within(async () => toastsOf(await logNow(page, { settleMs: 0 }), JOG_UNANSWERED, t).length > 0, 12_000, 200);
      await sleep(1500);
      await disarmMangle(page);
      const pos = await track();
      const es = await logNow(page);
      const tap = await tapGet(page);
      const mangled = tap.mangled.filter((m) => m.t >= t && m.cmd === 3);
      const failed = pick(es, 'proto', 'tx-failed', t).filter((e) => e.msg === 'WRITE_MANUAL_MOVE(3)');
      const toasts = toastsOf(es, JOG_UNANSWERED, t).length;
      const d = failed[0]?.data ?? {};
      const zeros = Array(moveSize).fill('00').join(' ');
      c14.expect(mangled.length === 1 && mangled[0].payload === g91, `the tap zero-filled the G91 header (${mangled[0]?.n} payload bytes) on the wire`, `HARNESS: the tap mangled ${JSON.stringify(mangled)}`);
      c14.expect(toasts === 1, `one '${JOG_UNANSWERED}'`, `${toasts} '${JOG_UNANSWERED}' toast(s)`);
      c14.expect(failed.length === 1 && failed[0].level === 'warn', 'exactly one warn tx-failed WRITE_MANUAL_MOVE(3)', `tx-failed WRITE_MANUAL_MOVE(3): ${JSON.stringify(failed.map((e) => [e.level, e.data]))}`);
      c14.expect(typeof d.reason === 'string' && /timeout/i.test(d.reason) && Number.isFinite(d.durMs) && d.bytes === moveSize,
        `reason '${d.reason}', durMs ${d.durMs}, bytes ${d.bytes}`, `tx-failed data ${JSON.stringify(d)}`);
      c14.expect(d.payloadHex === g91 && d.payloadHex !== zeros, `payloadHex '${d.payloadHex}' = the bytes the app encoded, not the zeros on the wire`, `payloadHex '${d.payloadHex}' (encoded '${g91}')`);
      c14.expect(pos.n > 20 && pos.max - pos.min < 0.005, `Machine Position flat (${(pos.max - pos.min).toFixed(4)} mm over ${pos.n} readings)`, `the position moved ${pos.min}..${pos.max} mm`);
    } catch (err) {
      c14.bad.push(`stopped: ${msg(err)}`);
    } finally {
      await disarmMangle(page);
      await motionOff(page);
    }
    L.claim(c14);

    // ── HIL-DIAG-19: an unanswered program open, then an unanswered TEST_RUN ──
    const c19 = claim('HIL-DIAG-19');
    try {
      await gotoControl(page);
      const s0 = (await liveMedian(page, 300)).samplePosition;
      if (!Number.isFinite(s0)) throw new Error('HARNESS: no live Sample Position to place the program from');
      await seed(page, { samples: [sampleProfile('D19-Sample')], motions: [{ name: 'D19-Motion', moves: [lin(s0 + 0.5, 2), lin(s0, 2)] }] });
      for (const [what, cmd, name, len] of [['the open', 4, 'WRITE_TEST_MOVE(4)', 6], ['TEST_RUN', 2, 'WRITE_TEST_RUN(2)', undefined]]) {
        await selectProfiles(page, 'D19-Sample', 'D19-Motion');
        await enableMotion(page);
        const t = await pageNow(page);
        await armMangle(page, cmd, 'zero', len === undefined ? {} : { len });
        let r;
        try {
          r = await pressRun(page, { timeoutMs: 30_000 });
        } finally {
          await disarmMangle(page);
        }
        await sleep(800);
        await motionOff(page);
        const es = await logNow(page);
        const tap = await tapGet(page);
        const mangled = tap.mangled.filter((m) => m.t >= t && m.cmd === cmd);
        const testFailed = pick(es, 'proto', 'test-failed', t);
        const carrying = withBytes(es.filter((e) => e.t >= t), name);
        const failedTags = es.filter((e) => e.t >= t && e.cat === 'proto' && ['tx-failed', 'upload-failed', 'rtt'].includes(e.tag) && e.msg === name);
        say(`DIAG-19 ${what}: runner '${r.message}'; test-failed ${JSON.stringify(testFailed.map((e) => [e.msg, e.data]))}; entries for ${name}: ${JSON.stringify(failedTags.map((e) => [e.tag, e.data]))}`);
        if (c19.expect(mangled.length === 1, `${what}: the tap zero-filled it (${mangled[0]?.n} bytes)`, `HARNESS: ${what}: the tap mangled ${JSON.stringify(mangled)}`)) {
          c19.expect(/^Test failed:/.test(r.message) && testFailed.length === 1, `${what}: runner '${r.message.slice(0, 80)}', one test-failed`, `${what}: runner '${r.message}', ${testFailed.length} test-failed`);
          c19.expect(
          carrying.length > 0 && carrying.some((e) => e.data.payloadHex === mangled[0].payload),
          `${what}: its bytes are logged (${carrying.map((e) => `${e.tag} payloadHex '${e.data.payloadHex}'`).join(', ')})`,
          `${what} (${name}, ${mangled[0].n} payload bytes '${mangled[0].payload}') went unanswered and no entry carries its bytes: test-failed ${JSON.stringify(testFailed.map((e) => e.data))} has ` +
            `${testFailed.some((e) => 'payloadHex' in (e.data ?? {})) ? 'a' : 'no'} payloadHex, and there is no tx-failed or upload-failed for it (entries for ${name}: ${JSON.stringify(failedTags.map((e) => e.tag))}) — ` +
            'writeAndAckOrThrow attaches failedPayload only to a NACK\'s rtt entry and a timeout rejects unlogged (DeviceSession.worker.ts:1517-1531, runTest 836/863), against LOGGING.md:175-181',
          );
        }
        // The open re-sent by the failed start (or the uploaded program) is left open on the card (BUG-2): boot clean.
        await H.reboot(page);
        await gotoControl(page);
      }
    } catch (err) {
      c19.bad.push(`stopped: ${msg(err)}`);
    } finally {
      await disarmMangle(page);
      await motionOff(page);
    }
    L.claim(c19);

    // ── HIL-DIAG-18: a typed machine name in an unanswered configuration write, and the report with the serial window off ──
    const c18 = claim('HIL-DIAG-18');
    try {
      await page.evaluate(async (store) => (await import(store)).useStore.getState().setUnsavedWork(null), STORE);
      await page.goto(`${APP_URL}#/about`);
      await page.goto(`${APP_URL}#/settings`);
      const name = page.locator('label.field', { hasText: /^Name/ }).locator('input').first();
      await name.waitFor({ timeout: DEVICE_WAIT_MS });
      await name.fill(SECRET);
      await name.blur();
      const t = await pageNow(page);
      await armMangle(page, 0, 'zero');
      try {
        await press(page.getByTestId('save-machine-config'));
        await page.locator('p.run-error, p.save-ok').first().waitFor({ timeout: 15_000 });
      } finally {
        await disarmMangle(page);
      }
      const said = oneLine(await page.locator('p.run-error, p.save-ok').first().textContent());
      const es = await logNow(page);
      const tap = await tapGet(page);
      const mangled = tap.mangled.filter((m) => m.t >= t && m.cmd === 0);
      const failed = pick(es, 'proto', 'tx-failed', t).filter((e) => e.msg === 'WRITE_MACHINE_CONFIGURATION(0)');
      const fd = failed[0]?.data ?? {};
      if (mangled.length !== 1) throw new Error(`HARNESS: the tap mangled ${JSON.stringify(mangled)}`);
      c18.note(`Name '${SECRET}' typed, Write: the frame zero-filled on the wire (the machine got nothing); the form says '${said}'; tx-failed ${JSON.stringify({ bytes: fd.bytes, reason: fd.reason, hex: String(fd.payloadHex ?? '').slice(0, 47) })}`);
      // Leave Settings without the draft (nothing reached the machine).
      await page.evaluate(async (store) => {
        const { useStore } = await import(store);
        useStore.getState().setUnsavedWork(null);
        const c = useStore.getState().config;
        if (c) useStore.setState({ config: { ...c } });
      }, STORE);
      const review = await reviewReport(page, 'HIL DIAG-18: a config write that never answered', { serial: false });
      const report = await submitReport(page, s.downloads, s.popups);
      const text = report.text;
      const entries = report.bundle.log?.entries ?? [];
      const hexed = entries.filter((e) => typeof e.data?.payloadHex === 'string');
      const nameHexIn = text.includes(SECRET_HEX);
      const nameAscii = text.includes(SECRET);
      const disclosed = review.disclosures.some((x) => /Raw bytes exchanged with the machine/.test(x));
      say(`DIAG-18 review: ${JSON.stringify(review)}; bundle: serialTail ${report.bundle.serialTail ? 'present' : 'absent'}, payloadHex on ${hexed.map((e) => `${e.tag} ${e.msg}`).join(', ')}`);
      c18.expect(!report.bundle.serialTail, 'the window unticked: no serialTail in the bundle', 'HARNESS: serialTail is in the bundle with the box unticked');
      const asText = entries.filter((e) => JSON.stringify(e).includes(SECRET)).map((e) => `${e.cat}/${e.tag} ${JSON.stringify(e.data ?? e.msg ?? '').slice(0, 80)}`);
      c18.expect(!nameAscii, `'${SECRET}' as text is not in the bundle`,
        `the typed Name '${SECRET}' is in the bundle as text: ${asText.join('; ') || '(outside log.entries)'} — saveConfig logs every changed field's old→new value, the Name included (useStore.ts:769-774 diffConfig), against the typed-text-by-length policy (diagnostics/actions.ts:1-11)`);
      c18.expect(
        (hexed.length === 0 || disclosed) && !nameHexIn,
        'no raw command bytes in the bundle (or the review discloses them), the typed name not in it',
        `with 'Include the raw serial window' unticked the bundle still carries raw command bytes: ${hexed.map((e) => `${e.tag} ${e.msg} (${e.data.bytes} B)`).join(', ')}, ` +
          `${nameHexIn ? `and the typed Name '${SECRET}' as its ASCII hex '${SECRET_HEX}' (in tx-failed WRITE_MACHINE_CONFIGURATION(0) payloadHex)` : 'though not the name'}; ` +
          `the review's disclosures ${JSON.stringify(review.disclosures)} have no 'Raw bytes exchanged with the machine' line (report.ts:105-109 adds it only with serialTail; ` +
          'failedPayload rides every tx-failed/rtt entry, DeviceSession.worker.ts:1505-1513, against the typed-text-by-length policy of diagnostics/actions.ts:1-11)',
      );
    } catch (err) {
      c18.bad.push(`stopped: ${msg(err)}`);
    } finally {
      await disarmMangle(page);
    }
    L.claim(c18);
  } catch (err) {
    fatal = msg(err);
    console.log(`    ! stopped: ${fatal}`);
  } finally {
    if (s) {
      await motionOff(s.page);
      await s.page.evaluate(async (store) => (await import(store)).useStore.getState().setUnsavedWork(null), STORE).catch(() => {});
      await s.browser.close().catch(() => {});
    }
    L.finish(fatal);
  }
  v.settle();
}

// ═══ HIL-MAIN-DIAG-UPLOAD: DIAG-15, DIAG-16 ════════════════════════════════

async function uploadScenario(H) {
  const ID = 'HIL-MAIN-DIAG-UPLOAD';
  const v = H.verdicts(ID);
  const L = ledger(v, ['HIL-DIAG-15', 'HIL-DIAG-16']);
  const c15 = claim('HIL-DIAG-15');
  const c16 = claim('HIL-DIAG-16');
  let s = null;
  let fatal = '';
  let failedEntry = null;
  try {
    s = await diagPage();
    const { page } = s;
    await connectToSil(page);
    await H.reboot(page);
    await readyOnLive(H, page);
    const s0 = (await liveMedian(page, 300)).samplePosition;
    if (!Number.isFinite(s0)) throw new Error('HARNESS: no live Sample Position');
    // 200 moves + header + G122: 7 TEST_MOVE batches of 32. Never run (the upload fails); it would dither 0.5 mm.
    await seed(page, {
      samples: [sampleProfile('D15-Sample')],
      motions: [{ name: 'D15-Long', sets: [{ name: 'Long', executions: 100, moves: [lin(s0 + 0.5, 10), lin(s0, 10)] }] }],
    });
    await selectProfiles(page, 'D15-Sample', 'D15-Long');
    const t = await pageNow(page);
    let r;
    await armAckDrop(page, 3);
    try {
      r = await pressRun(page, { timeoutMs: 60_000 });
    } finally {
      await disarmAckDrop(page);
    }
    await motionOff(page);
    const es = await logNow(page, { settleMs: 800 });
    const tap = await tapGet(page);
    const dropped = tap.dropped.filter((x) => x.t >= t);
    const sentB3 = tap.writes.filter((w) => w.t >= t && w.cmd === 4 && w.ackDrop);
    const failed = pick(es, 'proto', 'upload-failed', t).filter((e) => e.msg === 'WRITE_TEST_MOVE(4)');
    const retries = pick(es, 'proto', 'upload-retry', t).filter((e) => e.msg === 'WRITE_TEST_MOVE(4)');
    failedEntry = failed[0] ?? null;
    const fd = failedEntry?.data ?? {};
    say(`DIAG-15: runner '${r.message}'; batch-3 frames ${sentB3.length} (ACK dropped ${dropped.filter((x) => x.ackDroppedAt).length}); upload-failed ${JSON.stringify(failed.map((e) => ({ ...e.data, payloadHex: String(e.data?.payloadHex ?? '').slice(0, 23) })))}; retries ${JSON.stringify(retries.map((e) => e.data))}`);
    c15.expect(/^Test failed:/.test(r.message), `runner '${r.message.slice(0, 90)}'`, `HARNESS: the run did not fail: '${r.message}'`);
    c15.expect(sentB3.length >= 2 && new Set(sentB3.map((w) => w.hex)).size === 1, `batch 3 sent ${sentB3.length}× (the same ${sentB3[0]?.n} bytes each time)`, `batch 3 frames on the wire: ${JSON.stringify(sentB3.map((w) => [w.n, w.hex.slice(0, 23)]))}`);
    c15.expect(failed.length === 1 && failedEntry.level === 'error' && fd.attempt === 3, `one error upload-failed WRITE_TEST_MOVE(4), attempt ${fd.attempt}`, `upload-failed entries: ${JSON.stringify(failed.map((e) => [e.level, e.data?.attempt]))}`);
    c15.expect(fd.bytes === 260 && fd.payloadHex === sentB3[0]?.hex, `bytes ${fd.bytes} (4 + 32 × 8: the program position, then 32 moves), payloadHex = batch 3's bytes as the tap saw them on every attempt`, `upload-failed bytes ${fd.bytes}, payloadHex ${fd.payloadHex === sentB3[0]?.hex ? 'matches' : `differs from the wire's '${sentB3[0]?.hex?.slice(0, 47)}…'`}`);
    c15.expect(retries.length === 2 && retries.every((e) => !('bytes' in (e.data ?? {})) && !('payloadHex' in (e.data ?? {}))), 'two upload-retry warnings without bytes', `upload-retry: ${JSON.stringify(retries.map((e) => e.data))}`);

    // The report, right after the failure (the issue lists only the last 5 errors).
    const review = await reviewReport(page, 'HIL DIAG-15: program upload failed');
    const report = await submitReport(page, s.downloads, s.popups);
    const head64 = fd.payloadHex ? fd.payloadHex.split(' ').slice(0, 64).join(' ') : '';
    const lines = report.errors.split('\n');
    const at = lines.findIndex((l) => /proto\/upload-failed WRITE_TEST_MOVE\(4\)/.test(l));
    const payloadLine = at >= 0 ? lines[at + 1] : null;
    const omitted = report.errors === '(omitted — see attached diagnostics file)';
    say(`DIAG-15 issue errors: ${JSON.stringify(report.errors.slice(0, 600))}`);
    if (omitted) c15.note("the URL budget replaced errors with '(omitted — see attached diagnostics file)'");
    else {
      c15.expect(at >= 0 && payloadLine === `    payload (260 B): ${head64} … +196 B`,
        `issue errors: '${lines[at]}' then '${payloadLine?.slice(0, 40)}… … +196 B'`,
        `issue errors field: ${JSON.stringify(report.errors.slice(0, 500))}`);
    }
    const inBundle = (report.bundle.log?.entries ?? []).filter((e) => e.tag === 'upload-failed' && e.msg === 'WRITE_TEST_MOVE(4)');
    c15.expect(inBundle.length === 1 && inBundle[0].data?.payloadHex === fd.payloadHex, 'the downloaded bundle holds the full hex', `bundle upload-failed entries: ${JSON.stringify(inBundle.map((e) => e.data))}`);
    c15.note(`review: ${JSON.stringify(review.included)}`);
    L.claim(c15);

    // ── HIL-DIAG-16: a reload (auto-connects on the control port, no reset) ──
    const tReload = Date.now();
    await page.reload();
    await page.locator('.dot.connected').waitFor({ timeout: DEVICE_WAIT_MS });
    await awaitResponding(page);
    await markAppLog(page, `scenario ${ID} after reload`);
    const review2 = await reviewReport(page, 'HIL DIAG-16: after a reload');
    const report2 = await submitReport(page, s.downloads, s.popups);
    const prev = report2.bundle.previousSession;
    const prevEntry = (prev?.entries ?? []).find((e) => e.tag === 'upload-failed' && e.msg === 'WRITE_TEST_MOVE(4)');
    const prevLine = review2.included.find((x) => /^The previous session's log \(\d+ entries/.test(x));
    c16.expect(Boolean(prevLine), `review: '${prevLine}'`, `the review's Included list: ${JSON.stringify(review2.included)}`);
    c16.expect(prevEntry && prevEntry.data?.payloadHex === fd.payloadHex && prevEntry.data?.bytes === 260, // the 4-byte program position + 32 moves x 8 B
      'bundle.previousSession.entries holds the upload-failed entry with its payloadHex',
      `previousSession ${prev ? `${prev.entries.length} entries, upload-failed ${prevEntry ? JSON.stringify({ ...prevEntry.data, payloadHex: String(prevEntry.data?.payloadHex ?? '').slice(0, 23) }) : 'absent'}` : 'absent'}`);
    c16.expect(!/upload-failed WRITE_TEST_MOVE\(4\)/.test(report2.errors), "the new session's issue errors no longer show it", `the new issue's errors: ${JSON.stringify(report2.errors.slice(0, 300))}`);
    c16.note(`reloaded ${((Date.now() - tReload) / 1000).toFixed(1)} s before the report; the 6-minute idle variant was not run (HIL-MAIN-DIAG-WINDOW covers the window)`);
    L.claim(c16);
  } catch (err) {
    fatal = msg(err);
    console.log(`    ! stopped: ${fatal}`);
    for (const c of [c15, c16]) {
      if (!L.has(c.id)) {
        c.bad.push(`scenario stopped: ${fatal}`);
        L.claim(c);
      }
    }
  } finally {
    if (s) {
      await disarmAckDrop(s.page);
      await motionOff(s.page);
      // The failed upload left the program channel open (BUG-2): boot clean.
      await H.reboot(s.page).catch((err) => say(`reboot after: ${msg(err)}`));
      await s.browser.close().catch(() => {});
    }
    L.finish(fatal);
  }
  v.settle();
}

// ═══ HIL-MAIN-DIAG-WINDOW: DIAG-17, DIAG-20 ════════════════════════════════

const STREAM_MS = 6 * 60_000;
const JOG_AT_MS = 2 * 60_000;

/** Worker byte-ring counters (DeviceSession.worker.ts getDiagnostics). */
const ringStats = (page) =>
  page.evaluate(async () => {
    const { deviceClient } = await import('/src/device/session.ts');
    const d = await deviceClient.getDiagnostics();
    return { chunksPushed: d.chunksPushed, chunksResident: d.chunksResident, bytesResident: d.bytesResident, rxBytes: d.rxBytes, txBytes: d.txBytes };
  });

/** Watch the live sample count every 20 ms; stop() gives the longest gap between new samples (ms). */
async function watchSamples(page) {
  await page.evaluate(() => {
    clearInterval(window.__mdLive?.timer);
    // The newest sample's own time: the live buffer's count stops at its capacity
    // (6000, a minute at 100 Hz), so on a long session it never changes.
    const stamp = () => globalThis.__madLive?.latest()?.t ?? null;
    const w = { last: stamp(), lastAt: performance.now(), gap: 0, n: 0 };
    w.timer = setInterval(() => {
      const c = stamp();
      const now = performance.now();
      if (c !== w.last) {
        w.gap = Math.max(w.gap, now - w.lastAt);
        w.last = c;
        w.lastAt = now;
        w.n += 1;
      }
    }, 20);
    window.__mdLive = w;
  });
  return () =>
    page.evaluate(() => {
      const w = window.__mdLive;
      clearInterval(w.timer);
      return { gapMs: Math.round(Math.max(w.gap, performance.now() - w.lastAt)), changes: w.n };
    });
}

/** Review three times (cancelling between), then STOP: the link's health meanwhile. */
async function reviewThriceThenStop(page) {
  await page.goto(`${APP_URL}#/about`);
  await page.getByTestId('report-summary').fill('HIL DIAG-20: review while streaming');
  const t = await pageNow(page);
  const stop = await watchSamples(page);
  const reviews = [];
  for (let i = 0; i < 3; i += 1) {
    const t0 = Date.now();
    await press(page.getByTestId('report-review'));
    await page.getByTestId('report-preview').waitFor({ timeout: 60_000 });
    reviews.push(Date.now() - t0);
    await press(page.getByTestId('report-cancel'));
    await page.getByTestId('report-preview').waitFor({ state: 'detached', timeout: 5000 });
  }
  const tStop = await pageNow(page);
  await press(page.getByTestId('estop'));
  await sleep(1500);
  const live = await stop();
  const es = await logNow(page);
  const bad = es.filter((e) => e.t >= t && e.cat === 'proto' && ['timeout', 'tx-failed'].includes(e.tag)).map((e) => `${e.tag} ${e.msg ?? e.data?.command ?? ''}`);
  const stopRtt = pick(es, 'proto', 'rtt', tStop).find((e) => e.msg === 'WRITE_MOTION_ENABLE(1)');
  // The worker's own 1 s sample count (perf/stream) over the presses: a stall there is the worker's, not the page's.
  const workerHz = pick(es, 'perf', 'stream', t).map((e) => e.data?.rateHz);
  return { reviewsMs: reviews, gapMs: live.gapMs, bad, stopMs: stopRtt?.data?.durMs ?? null, stopOk: stopRtt?.data?.success ?? null, workerHz };
}

async function windowScenario(H) {
  const ID = 'HIL-MAIN-DIAG-WINDOW';
  const v = H.verdicts(ID);
  const L = ledger(v, ['HIL-DIAG-17', 'HIL-DIAG-20']);
  const c17 = claim('HIL-DIAG-17');
  const c20 = claim('HIL-DIAG-20');
  let session = null;
  let fatal = '';
  try {
    session = await newSilPage();
    const { page } = session;
    const downloads = downloadKeeper(page);
    const popups = [];
    page.context().on('page', (p) => popups.push(p));
    await page.context().route('https://github.com/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>HIL stub of the GitHub issue form</body></html>' }));
    await connectToSil(page);
    const T0 = Date.now();
    await gotoControl(page);
    // The jog, about four minutes before the report.
    while (Date.now() - T0 < JOG_AT_MS) {
      await sleep(15_000);
      say(`streaming ${((Date.now() - T0) / 1000).toFixed(0)} s: ${JSON.stringify(await ringStats(page))}`);
    }
    await enableMotion(page);
    await jogSettings(page, 5);
    const setWas = await H.readoutNum(page, 'Machine Target');
    const tJog = Date.now();
    await press(page.getByRole('button', { name: '+ Jog up', exact: true }));
    await H.settleMotion(page, { setpointWas: Number.isFinite(setWas) ? setWas : null, timeoutMs: 15_000 }).catch(() => null);
    const back = await H.readoutNum(page, 'Machine Target');
    await press(page.getByRole('button', { name: '− Jog down', exact: true }));
    await H.settleMotion(page, { setpointWas: Number.isFinite(back) ? back : null, timeoutMs: 15_000 }).catch(() => null);
    await motionOff(page);
    const jogEntries = pick(await logNow(page), 'proto', 'tx', tJog - 1000).filter((e) => e.msg === 'WRITE_MANUAL_MOVE(3)');
    while (Date.now() - T0 < STREAM_MS) {
      await sleep(Math.min(30_000, STREAM_MS - (Date.now() - T0)));
      say(`streaming ${((Date.now() - T0) / 1000).toFixed(0)} s: ${JSON.stringify(await ringStats(page))}`);
    }

    // ── HIL-DIAG-17 ──
    const statsAt = await ringStats(page);
    const review = await reviewReport(page, 'HIL DIAG-17: the serial window');
    const report = await submitReport(page, downloads, popups);
    const tail = report.bundle.serialTail;
    const exportAt = Date.parse(report.bundle.generatedAt);
    const chunksLine = review.included.find((x) => /^\d+ raw serial chunks \(\d+ bytes received\)$/.test(x));
    const n = chunksLine ? Number(/^(\d+)/.exec(chunksLine)[1]) : NaN;
    c17.expect(n > 4096 && n <= 49152, `review: '${chunksLine}'`, `review Included: ${JSON.stringify(review.included)}`);
    c17.expect(review.sizeKb >= 1000 && review.sizeKb < 10_000, `File size ${review.sizeKb} KB`, `File size ${review.sizeKb} KB (want the low thousands)`);
    c17.expect(tail?.capacityBytes === 1048576, 'serialTail.capacityBytes 1048576', `serialTail.capacityBytes ${tail?.capacityBytes}`);
    const oldestMin = tail?.chunks?.length ? (exportAt - tail.chunks[0].at) / 60_000 : NaN;
    c17.expect(oldestMin >= 3, `oldest chunk ${oldestMin.toFixed(2)} min before the export (${tail?.chunks.length} chunks, ${tail?.droppedChunks} dropped; ring ${JSON.stringify(statsAt)})`, `oldest chunk ${oldestMin} min before the export`);
    // The jog's frames [55 01 03 08 00 …] in the tx chunks around the jog.
    const txNear = (tail?.chunks ?? []).filter((c) => c.dir === 'tx' && c.at >= tJog - 2000 && c.at <= tJog + 20_000);
    const txBytes = Buffer.concat(txNear.map((c) => Buffer.from(c.b64, 'base64')));
    const jogFrame = Buffer.from([0x55, 0x01, 0x03]);
    const minutesBefore = (exportAt - tJog) / 60_000;
    c17.expect(txBytes.indexOf(jogFrame) >= 0, `the jog's [55 01 03 …] frames still in the tx chunks, ${minutesBefore.toFixed(2)} min before the export (${jogEntries.length} WRITE_MANUAL_MOVE sent)`,
      `no [55 01 03] in the tx chunks near the jog (${txNear.length} chunks, ${txBytes.length} bytes; jog ${minutesBefore.toFixed(2)} min before the export)`);
    L.claim(c17);

    // ── HIL-DIAG-20: the window full (or nearly), Review three times, then STOP ──
    const full = await within(async () => {
      const st = await ringStats(page);
      return st.chunksResident >= 49152 || st.bytesResident >= 1048576 ? st : null;
    }, 45_000, 3000);
    const st20 = full ?? (await ringStats(page));
    c20.note(`window ${full ? 'full' : 'not yet full'}: ${JSON.stringify(st20)} after ${((Date.now() - T0) / 60_000).toFixed(2)} min`);
    await gotoControl(page);
    // DIAG-17's 3 MB download is done with first: the gap measured here is the three Reviews' alone.
    await waitPageTime(page, 5000);
    const busy = await reviewThriceThenStop(page);
    say(`DIAG-20 full window: ${JSON.stringify(busy)}`);
    c20.expect(busy.gapMs <= 500, `longest gap between samples ${busy.gapMs} ms (worker perf/stream ${JSON.stringify(busy.workerHz)} Hz)`, `a sample gap of ${busy.gapMs} ms in the page while the reports were built with a full window (worker perf/stream ${JSON.stringify(busy.workerHz)} Hz; a fresh connect's gap is below)`);
    c20.expect(busy.bad.length === 0, 'no proto timeout or tx-failed', `proto trouble: ${JSON.stringify(busy.bad)}`);
    c20.expect(busy.stopOk === true && busy.stopMs !== null, `STOP ACKed in ${busy.stopMs} ms (reviews took ${busy.reviewsMs.join('/')} ms)`, `STOP rtt ${busy.stopMs} ms, success ${busy.stopOk}`);
    // The same presses on a fresh connect (the window restarts with the session).
    await page.goto(`${APP_URL}#/connect`);
    await press(page.getByRole('button', { name: 'Disconnect', exact: true }));
    await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
    await connectToSil(page);
    await waitPageTime(page, 5000);
    const fresh = await reviewThriceThenStop(page);
    say(`DIAG-20 fresh connect: ${JSON.stringify(fresh)}`);
    c20.expect(fresh.stopMs === null || busy.stopMs === null || busy.stopMs <= Math.max(3 * fresh.stopMs, fresh.stopMs + 100),
      `fresh connect: STOP ${fresh.stopMs} ms, gap ${fresh.gapMs} ms, reviews ${fresh.reviewsMs.join('/')} ms`,
      `STOP took ${busy.stopMs} ms with the full window against ${fresh.stopMs} ms on a fresh connect`);
    L.claim(c20);
  } catch (err) {
    fatal = msg(err);
    console.log(`    ! stopped: ${fatal}`);
    for (const c of [c17, c20]) {
      if (!L.has(c.id)) {
        c.bad.push(`scenario stopped: ${fatal}`);
        L.claim(c);
      }
    }
  } finally {
    if (session) {
      await motionOff(session.page);
      await session.browser.close().catch(() => {});
    }
    L.finish(fatal);
  }
  v.settle();
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  return [
    {
      id: 'HIL-MAIN-DIAG-REFUSED',
      name: 'Failed commands keep their bytes: a refused jog, an unheard jog, an unanswered open and TEST_RUN, a config write with a typed name',
      run: () => refusedScenario(H),
    },
    {
      id: 'HIL-MAIN-DIAG-UPLOAD',
      name: "A failed program upload's batch bytes in the log, the issue, and the previous session after a reload",
      run: () => uploadScenario(H),
    },
    {
      id: 'HIL-MAIN-DIAG-WINDOW',
      // Six minutes of streaming is the behaviour's own precondition (both claims), so this one runs about 7.5 minutes.
      name: 'Six minutes of streaming: the raw serial window in the report, and building it without stalling the link',
      run: () => windowScenario(H),
    },
  ];
}
