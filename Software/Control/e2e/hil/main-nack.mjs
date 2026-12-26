/* global window */
/**
 * HIL-MAIN-NACK: main's refusals on the wire (#359, protocol 4), on the real
 * machine (e2e/hil/behaviours.json, scenario NEW:HIL-MAIN-NACK).
 *
 *   HIL-MAIN-NACK     the 4-byte NACK of a refused jog and the link after it
 *                     (PROTO-13); the reason a refused Home, test start and
 *                     manual move carry (SAFE-31)
 *   HIL-MAIN-NACK-SD  a program file the card cannot create: refused at the
 *                     open with SD_OPEN_FAILED? (SD-08)
 *
 * A protocol 4 NACK is [55 00 cmd reason]; the reasons this firmware adds
 * start at 0x20 (Protocol/MaDProtocol.yaml nack_reasons). new-port-tap.mjs
 * taps the page's socket to the control bridge: every reply with its reason,
 * the bytes between frames, the samples, and raw frames sent on the app's
 * own socket.
 *
 * Main (#344) locks Jog and Home while motion is off (Control.tsx:204-236,
 * title 'Enable motion first.'), so with motion disabled nobody can press
 * them: the refused jogs go through the store action the button calls
 * (useStore.manualMove), and the button itself is pressed in the one window
 * where it is still enabled with motion off on the machine: between a
 * disable's ACK and the next 1 Hz state frame.
 *
 * The bench: a free motor (1 mm = 1 rev), no specimen. Moves stay within
 * 25 mm of the start at 3 mm/s or less; motion goes off in every finally,
 * and each scenario starts and ends with the reboot command (no test file
 * left latched, BUG-2).
 */
import { APP_URL, connectToSil, press, enableMotion, DEVICE_WAIT_MS } from '../fixtures.mjs';
import {
  tapSince,
  tapExchange,
  pageNow,
  sampleStats,
  hex,
  reasonName,
  writeFrame,
  encode,
  say,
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
  gotoControl,
  safeStop,
  motionOff,
  verdictBook,
  recordToasts,
  toastsSince,
  badges,
  setField,
  controlView,
} from './safety-probe.mjs';
import { storeRun, awaitNewRun, nameNextRun } from './new-motion-lib.mjs';

const COUNT_MM = 1 / 2400;
const STORE = '/src/store/useStore.ts';
const SESSION = '/src/device/session.ts';
const JOG_REJECTED = 'Jog was rejected by the machine.';
const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : String(x));
const ms = (x) => (Number.isFinite(x) ? `${Math.round(x)} ms` : String(x));
const counts = (mm) => (Number.isFinite(mm) ? (mm / COUNT_MM).toFixed(1) : String(mm));

/** The replies of command `cmd` in tap rows, as wire bytes. */
const repliesOf = (rows, cmd) =>
  rows.filter((e) => e.cmd === cmd && (e.k === 'ack' || e.k === 'nack')).map((e) => (e.k === 'ack' ? [0x55, 0x01, cmd] : [0x55, 0x00, cmd, e.reason]));

/** The machine state frames in tap rows, compact. */
const statesOf = (rows) => rows.map((x) => `m${x.motion}r${x.running}f${x.fault}`);

const awaitTest = (page, want, timeoutMs = DEVICE_WAIT_MS) =>
  until(`'Test: ${want}'`, async () => (await badges(page)).Test === want, timeoutMs, 50);

/** How many state frames the tap has seen. */
const stateCount = (page) => page.evaluate(() => window.__ptap.control.rx.reduce((n, e) => n + (e.k === 'state' ? 1 : 0), 0));

/** Make every runTest the app makes upload and run under G-code id `id` (sd.mjs's recipe). */
const forceGcodeId = (page, id) =>
  page.evaluate(
    async ({ session, gid }) => {
      const { deviceClient } = await import(session);
      if (!deviceClient.__nkRunTest) {
        deviceClient.__nkRunTest = deviceClient.runTest;
        deviceClient.runTest = function patched(p) {
          return deviceClient.__nkRunTest.call(deviceClient, { ...p, gcodeId: gid });
        };
      }
    },
    { session: SESSION, gid: id },
  );

const restoreRunTest = (page) =>
  page
    .evaluate(async (session) => {
      const { deviceClient } = await import(session);
      if (deviceClient.__nkRunTest) {
        deviceClient.runTest = deviceClient.__nkRunTest;
        delete deviceClient.__nkRunTest;
      }
    }, SESSION)
    .catch(() => {});

/** Leave the machine safe and fresh; never throws. */
async function wrapUp(H, s) {
  if (!s) return;
  await safeStop(s.page);
  await H.reboot(s.page).catch(() => {});
  await motionOff(s.page);
  await s.browser.close().catch(() => {});
}

// ═══ HIL-MAIN-NACK: PROTO-13, SAFE-31 ═══

const NK_SAMPLE = sampleProfile('NK-Sample');

async function nackScenario(H) {
  const v = verdictBook(H, 'HIL-MAIN-NACK', ['HIL-PROTO-13', 'HIL-SAFE-31']);
  let stopped = null;
  let s = null;
  try {
    s = await tapped();
    const { page } = s;
    await connectToSil(page);
    await recordToasts(page);
    // A fresh machine: motion off, no fault, no test, nothing latched.
    await H.reboot(page);
    await gotoControl(page);
    await H.awaitRest(page);
    const given = await controlView(page);
    const jogBtn = page.getByRole('button', { name: '+ Jog up' });

    // ── PROTO-13 (A): five refused jogs with motion disabled ──
    const btnA = { disabled: await jogBtn.isDisabled(), title: await jogBtn.getAttribute('title') };
    const strays0 = (await tapSince(page, 'control', 0)).rxStray;
    const readA = await logMark(page, 'proto13a');
    const tA = await pageNow(page);
    const results = [];
    for (let i = 0; i < 5; i += 1) {
      results.push(await page.evaluate(async (store) => (await (await import(store)).useStore.getState().manualMove(1, 1)).outcome === 'accepted', STORE));
      await sleep(300);
    }
    await sleep(700);
    const wireA = await tapSince(page, 'control', tA);
    const esA = await readA();
    const A = {
      results,
      replies: repliesOf(wireA.rx, 3).map(hex),
      writes: wireA.tx.filter((e) => e.k === 'write' && e.cmd === 3).length,
      other: wireA.rx.filter((e) => e.k !== 'state' && !(e.cmd === 3 && e.k === 'nack')).map((e) => `${e.k}:${e.cmd}`),
      strays: wireA.rxStray - strays0,
      bad: wireA.bad,
      log: tagged(esA, 'proto', 'nack').filter((e) => String(e.msg).startsWith('WRITE_MANUAL_MOVE(')).map((e) => e.data?.reason),
      errors: tagged(esA, 'proto', 'error').map((e) => e.msg),
      timeouts: tagged(esA, 'proto', 'timeout').length,
      toasts: (await toastsSince(page, tA)).map((x) => x.msg),
      samples: sampleStats(wireA.samples),
    };
    say(`[PROTO-13 A] ${JSON.stringify(A)}`);

    // ── PROTO-13 (B): the button itself, pressed while the machine has motion off but the app has not heard yet ──
    const B = [];
    const notes = [];
    for (let attempt = 0; B.length < 5 && attempt < 10; attempt += 1) {
      // The badges follow the machine (1 Hz state): start each round from 'Motion: disabled' shown.
      await until("'Motion: disabled' shown", async () => (await badges(page)).Motion === 'disabled', 4000, 50);
      await enableMotion(page);
      await until('+ Jog up enabled', async () => jogBtn.isEnabled(), 5000, 50);
      if (attempt === 0) {
        await setField(page, 'Jog (mm)', 1);
        await setField(page, 'Speed (mm/s)', 1);
      }
      // Just after a state frame: the next is about a second away.
      const n0 = await stateCount(page);
      await until('a state frame', async () => (await stateCount(page)) > n0, 3000, 10);
      // Motion off behind the app's back, through the device client: the store
      // locks '+ Jog up' as soon as its own Disable is ACKed, so only a disable
      // it did not send leaves the machine refusing while the button is live.
      const off = await page.evaluate(async (session) => (await (await import(session)).deviceClient.setMotionEnabled(false)).outcome === 'accepted', SESSION);
      await sleep(40);
      if (!off || !(await jogBtn.isEnabled())) {
        notes.push(`attempt ${attempt}: disable ${off}, button ${await jogBtn.isEnabled() ? 'enabled' : 'already locked'}`);
        continue;
      }
      const tP = await pageNow(page);
      await press(jogBtn, { timeout: 500 });
      await sleep(800);
      const w = await tapSince(page, 'control', tP);
      const replies = repliesOf(w.rx, 3);
      B.push({
        replies: replies.map(hex),
        toasts: (await toastsSince(page, tP)).filter((x) => x.msg === JOG_REJECTED).length,
        allToasts: (await toastsSince(page, tP)).map((x) => x.msg),
        spanCounts: Number(counts(sampleStats(w.samples).spanMm)),
        gapMs: Math.round(sampleStats(w.samples).gapMs),
      });
      if (replies.some((r) => r[1] === 0x01)) {
        // The disable had not landed: the jog was taken. Stop it; this press does not count.
        await safeStop(page);
        notes.push(`attempt ${attempt}: the jog was ACKed (the disable had not landed); stopped`);
        B.pop();
      }
    }
    await motionOff(page);
    say(`[PROTO-13 B] ${JSON.stringify({ B, notes })}`);

    await v.check('HIL-PROTO-13', () => {
      const problems = [];
      if (given.motion?.text !== 'Motion: disabled' || given.fault?.text !== 'Fault: NONE') problems.push(`HARNESS: given ${JSON.stringify([given.motion, given.fault])}`);
      if (A.results.some((r) => r !== false)) problems.push(`(A) manualMove resolved ${JSON.stringify(A.results)}`);
      if (A.replies.length !== 5 || A.replies.some((r) => r !== '55 00 03 20')) problems.push(`(A) the wire replies were ${JSON.stringify(A.replies)}, not 5× [55 00 03 20]`);
      if (A.writes !== 5) problems.push(`(A) ${A.writes} WRITE_MANUAL_MOVE frames went out (want 5: the G91 of each jog; the G0 never follows a refusal)`);
      if (A.other.length) problems.push(`(A) other replies: ${JSON.stringify(A.other)}`);
      if (A.strays || A.bad) problems.push(`(A) ${A.strays} stray byte(s) and ${A.bad} bad frame(s) on the wire`);
      if (A.log.length !== 5 || A.log.some((r) => r !== 'MOTION_DISABLED')) problems.push(`(A) __madLog nack WRITE_MANUAL_MOVE(3) reasons ${JSON.stringify(A.log)}`);
      if (A.errors.length || A.timeouts) problems.push(`(A) proto errors ${JSON.stringify(A.errors)}, ${A.timeouts} timeout(s)`);
      if (A.toasts.some((t) => /^Device error/.test(t))) problems.push(`(A) toasts ${JSON.stringify(A.toasts)}`);
      if (A.samples.gapMs > 300 || A.samples.hz < 80) problems.push(`(A) samples: longest gap ${ms(A.samples.gapMs)}, ${A.samples.hz.toFixed(0)} Hz`);
      if (A.samples.spanMm > 2 * COUNT_MM + 1e-9) problems.push(`(A) Machine Position moved ${counts(A.samples.spanMm)} counts`);
      if (B.length < 5) problems.push(`HARNESS: only ${B.length} of 5 button presses landed in the window (${notes.join('; ')})`);
      for (const [i, b] of B.entries()) {
        if (b.replies.length !== 1 || b.replies[0] !== '55 00 03 20') problems.push(`(B) press ${i + 1}: wire ${JSON.stringify(b.replies)}`);
        if (b.toasts !== 1) problems.push(`(B) press ${i + 1}: ${b.toasts} '${JOG_REJECTED}' toast(s) (${JSON.stringify(b.allToasts)})`);
        if (b.spanCounts > 2) problems.push(`(B) press ${i + 1}: the position moved ${b.spanCounts} counts`);
      }
      const facts =
        `motion off, Fault NONE; '+ Jog up' ${btnA.disabled ? `locked ('${btnA.title}', #344)` : 'enabled'}, so 5 jogs (1 mm @ 1 mm/s) through ` +
        `useStore.manualMove 300 ms apart: ${A.writes} WRITE_MANUAL_MOVE out, replies ${JSON.stringify(A.replies)}, no other reply, ` +
        `${A.strays} stray bytes; __madLog 5× nack WRITE_MANUAL_MOVE(3) reason ${A.log[0]}, no proto error/timeout, no 'Device error' toast; ` +
        `samples ${A.samples.hz.toFixed(0)} Hz, longest gap ${ms(A.samples.gapMs)}, position span ${counts(A.samples.spanMm)} counts; ` +
        `then 5 real '+ Jog up' presses in the window between a disable's ACK and the next state frame: each answered ` +
        `${JSON.stringify([...new Set(B.map((b) => b.replies.join('|')))])} with ${JSON.stringify(B.map((b) => b.toasts))} '${JOG_REJECTED}' toast(s)` +
        `${notes.length ? ` (${notes.join('; ')})` : ''}`;
      H.assert(problems.length === 0, `${problems.join('; ')} [${facts}]`);
      return facts;
    });

    // ── SAFE-31 (1): Home with motion disabled ──
    await until('Motion: disabled', async () => (await badges(page)).Motion === 'disabled', 5000, 100);
    const homeBtn = page.getByRole('button', { name: 'Home' });
    const home = { disabled: await homeBtn.isDisabled(), title: await homeBtn.getAttribute('title') };
    const readH = await logMark(page, 'safe31-home');
    const tH = await pageNow(page);
    home.result = await page.evaluate(
      async (store) => (await import(store)).useStore.getState().homeAxis().then((res) => `resolved ${res.outcome}`, (e) => `rejected: ${e?.message ?? e}`),
      STORE,
    );
    await sleep(1200);
    const wH = await tapSince(page, 'control', tH);
    const esH = await readH();
    home.replies = repliesOf(wH.rx, 3).map(hex);
    home.log = tagged(esH, 'proto', 'nack').filter((e) => String(e.msg).startsWith('WRITE_MANUAL_MOVE(')).map((e) => e.data?.reason);
    home.toasts = (await toastsSince(page, tH)).map((x) => x.msg);
    home.states = statesOf(wH.states);
    home.span = sampleStats(wH.samples).spanMm;

    // ── SAFE-31 (2): a raw test_run with motion off ──
    const runPayload = await encode(page, 'TestRun', { gcodeId: 'NKraw', testDataId: 'NKraw' });
    const ex2 = await tapExchange(page, writeFrame(2, runPayload), { expect: [{ k: 'nack', cmd: 2 }], timeoutMs: 800, settleMs: 1300 });
    const w2 = await tapSince(page, 'control', ex2.t0);
    const run = { replies: repliesOf(ex2.replies, 2).map(hex), states: statesOf(w2.states), span: sampleStats(w2.samples).spanMm };

    // ── SAFE-31 (3): a raw manual_move during a running 25 mm test (needs the drive to turn the motor: stallNote) ──
    const movePayload = await encode(page, 'Move', { g: 90, x: 0, f: 0, p: 0 });
    let during = null;
    let duringStall = null;
    try {
      during = await (async () => {
        await enableMotion(page);
        await H.awaitRest(page);
        const s0 = await H.readoutNum(page, 'Sample Position');
        await H.seedProfiles(page, { sample: NK_SAMPLE, motion: { name: 'NK-25', moves: [lin(s0 + 25, 3)] } });
        await selectProfiles(page, `s-${NK_SAMPLE.serial}`, 'm-NK-25');
        const readT = await logMark(page, 'safe31-test');
        await startRunNow(page);
        await awaitTest(page, 'running', 30_000);
        await sleep(2000);
        if (await stallSeen(page)) throw new Error('the 25 mm test stalled');
        const ex3 = await tapExchange(page, writeFrame(3, movePayload), { expect: [{ k: 'nack', cmd: 3 }], timeoutMs: 800, settleMs: 1500 });
        const w3 = await tapSince(page, 'control', ex3.t0 - 500);
        // Continuity at 3 mm/s: a sample carries no device time and samples arrive in bursts (host time), so a
        // step is judged against the longest host gap around it (the one before, its own, the one after: a
        // late sample shortens the gap that follows it), plus two sample periods (0.06 mm, the check below);
        // and the axis never steps back.
        const t = w3.samples.map((x) => x[0]);
        const gapAt = (i) => (i >= 1 && i < t.length ? t[i] - t[i - 1] : 0);
        let step = 0;
        let excess = 0;
        let back = 0;
        for (let i = 1; i < w3.samples.length; i += 1) {
          const dp = w3.samples[i][1] - w3.samples[i - 1][1];
          const interval = Math.max(gapAt(i - 1), gapAt(i), gapAt(i + 1), 10);
          step = Math.max(step, Math.abs(dp));
          excess = Math.max(excess, Math.abs(dp) - (3 * interval) / 1000);
          back = Math.max(back, -dp);
        }
        const during = {
          replies: repliesOf(ex3.replies, 3).map(hex),
          states: statesOf(w3.states.filter((x) => x.t > ex3.t0)),
          maxStepMm: step,
          excessMm: excess,
          backMm: back,
          gapMs: sampleStats(w3.samples).gapMs,
          advanced: w3.samples.length ? w3.samples[w3.samples.length - 1][1] - w3.samples[0][1] : NaN,
        };
        const tEnd = ex3.t0;
        during.complete = (await within(async () => (await toastsSince(page, tEnd)).find((x) => /^Test (Complete!|aborted|refused|stopped)/.test(x.msg)) ?? null, 20_000, 250))?.msg ?? null;
        if (during.complete !== 'Test Complete!' && (await stallSeen(page))) throw new Error(`the 25 mm test stalled ('${during.complete}')`);
        await awaitTest(page, 'idle', 10_000).catch(() => {});
        during.runTx = txOf(await readT(), 'WRITE_TEST_RUN').length;
        return during;
      })();
    } catch (err) {
      duringStall = await stallSeen(page);
      if (!duringStall) throw err;
      await safeStop(page);
      await until('the stall to clear', async () => (await badges(page)).Fault === 'NONE', 8000, 100);
    }

    // ── SAFE-31 (4, optional): a burst of manual_moves with motion enabled and idle ──
    if ((await badges(page)).Motion !== 'enabled') await enableMotion(page);
    await H.awaitRest(page);
    const burst = Array.from({ length: 12 }, () => writeFrame(3, movePayload)).flat();
    const ex4 = await tapExchange(page, burst, { expect: [], timeoutMs: 0, settleMs: 1500 });
    const w4 = await tapSince(page, 'control', ex4.t0);
    const burstReplies = repliesOf(ex4.replies, 3);
    const B4 = {
      ack: burstReplies.filter((r) => r[1] === 0x01).length,
      nack: burstReplies.filter((r) => r[1] === 0x00).map((r) => reasonName(r[3])),
      states: statesOf(w4.states),
      span: sampleStats(w4.samples).spanMm,
    };
    await motionOff(page);
    say(`[SAFE-31] ${JSON.stringify({ home, run, during, duringStall, burst: B4 })}`);

    const judge31 = () => {
      const problems = [];
      const flat = (states, want) => states.length > 0 && states.every((x) => x === want);
      if (home.replies.length !== 1 || home.replies[0] !== '55 00 03 20') problems.push(`(Home) wire ${JSON.stringify(home.replies)}, not [55 00 03 20]`);
      if (home.log.length !== 1 || home.log[0] !== 'MOTION_DISABLED') problems.push(`(Home) __madLog nack reasons ${JSON.stringify(home.log)}`);
      if (!flat(home.states, 'm0r0f0') || home.span > 2 * COUNT_MM + 1e-9) problems.push(`(Home) states ${JSON.stringify(home.states)}, position span ${counts(home.span)} counts`);
      if (run.replies.length !== 1 || run.replies[0] !== '55 00 02 20') problems.push(`(test_run, motion off) wire ${JSON.stringify(run.replies)}, not [55 00 02 20]`);
      if (!flat(run.states, 'm0r0f0') || run.span > 2 * COUNT_MM + 1e-9) problems.push(`(test_run) states ${JSON.stringify(run.states)}, position span ${counts(run.span)} counts`);
      if (during) {
        if (during.replies.length !== 1 || during.replies[0] !== '55 00 03 22') problems.push(`(manual_move during the test) wire ${JSON.stringify(during.replies)}, not [55 00 03 22]`);
        if (!during.states.length || !during.states.every((x) => x === 'm1r1f0')) problems.push(`(during the test) states after ${JSON.stringify(during.states)}`);
        if (during.excessMm > 0.06 || during.backMm > 2 * COUNT_MM || during.gapMs > 300 || !(during.advanced > 1)) {
          problems.push(`(during the test) position step ${f3(during.maxStepMm)} mm (${f3(during.excessMm)} mm past 3 mm/s), back ${f3(during.backMm)} mm, gap ${ms(during.gapMs)}, advanced ${f3(during.advanced)} mm`);
        }
        if (during.complete !== 'Test Complete!') problems.push(`(during the test) the test ended '${during.complete}'`);
      }
      if (B4.nack.includes('MOTION_DISABLED')) problems.push(`(burst) MOTION_DISABLED with motion on: ${JSON.stringify(B4.nack)}`);
      if (B4.nack.some((r) => r !== 'BUSY')) problems.push(`(burst) refusals ${JSON.stringify(B4.nack)}`);
      if (!flat(B4.states, 'm1r0f0') || B4.span > 2 * COUNT_MM + 1e-9) problems.push(`(burst) states ${JSON.stringify(B4.states)}, span ${counts(B4.span)} counts`);
      const facts =
        `Home (locked: '${home.title}'; through useStore.homeAxis, ${home.result}): ${home.replies.join(', ')}, __madLog nack ` +
        `WRITE_MANUAL_MOVE(3) ${home.log[0]}, toasts ${JSON.stringify(home.toasts)} (BUG-38: none expected on main); raw test_run, motion off: ` +
        `${run.replies.join(', ')}; ` +
        (during
          ? `raw manual_move (G90) 2 s into a 25 mm @ 3 mm/s test: ${during.replies.join(', ')}, the test ran on ` +
            `(states ${JSON.stringify([...new Set(during.states)])}, largest sample step ${f3(during.maxStepMm)} mm, ${f3(during.excessMm)} mm past ` +
            `3 mm/s × its interval, never back, advanced ${f3(during.advanced)} mm over the 2 s) to '${during.complete}'; `
          : `the manual_move during a test not sent: ${duringStall} on the 25 mm test (the bench's drive); `) +
        `burst of 12 manual_moves (G90) with motion on and idle: ${B4.ack} ACK, refused ${JSON.stringify(B4.nack)}` +
        `${B4.nack.length ? '' : ' (the 4 request slots never overflowed in one CONTROL tick)'}; none changed state or position ` +
        `(spans ${counts(home.span)}/${counts(run.span)}/${counts(B4.span)} counts)`;
      return { problems, facts };
    };
    const j31 = judge31();
    if (duringStall && j31.problems.length === 0) {
      v.blocked(
        'HIL-SAFE-31',
        stallNote(duringStall, 'the 25 mm @ 3 mm/s test', `a raw manual_move 2 s into it answered [55 00 03 22] (BUSY) with the test running on. The rest held: ${j31.facts}`),
      );
    } else {
      await v.check('HIL-SAFE-31', () => {
        H.assert(j31.problems.length === 0, `${j31.problems.join('; ')} [${j31.facts}]`);
        return j31.facts;
      });
    }
  } catch (err) {
    stopped = err;
  } finally {
    await wrapUp(H, s);
  }
  v.close(stopped);
}

// ═══ HIL-MAIN-NACK-SD: SD-08 ═══

const SD_SAMPLE = sampleProfile('NK-SD');
const BAD_ID = '??????';

/** Run `name`'s History badge, matching the name literally (it may hold regex characters, '??????'). */
async function rowStatusExact(page, name, timeoutMs = 5000) {
  await page.goto(`${APP_URL}#/about`);
  await page.goto(`${APP_URL}#/runs`);
  const lit = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const badge = page
    .locator('tbody tr')
    .filter({ has: page.locator('td', { hasText: new RegExp(`^\\s*${lit}\\s*$`) }) })
    .first()
    .locator('.badge')
    .first();
  try {
    await badge.waitFor({ timeout: timeoutMs });
  } catch {
    return '(no row)';
  }
  return ((await badge.textContent()) ?? '').trim();
}

async function sdScenario(H) {
  const v = verdictBook(H, 'HIL-MAIN-NACK-SD', ['HIL-SD-08']);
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
    await H.seedProfiles(page, { sample: SD_SAMPLE, motion: { name: 'NK-SD1', moves: [lin(s0 + 1, 2), lin(s0, 2)] } });
    await selectProfiles(page, `s-${SD_SAMPLE.serial}`, 'm-NK-SD1');
    await forceGcodeId(page, BAD_ID);
    // The run itself is named '${BAD_ID}', so its program id is the run's name (as with a real
    // pulled card): the app matches the firmware's "Failed to open test gcode '<id>'" to the run only then.
    await nameNextRun(page, BAD_ID);
    const read = await logMark(page, 'sd08');
    const t0 = await pageNow(page);
    const live = () => page.evaluate(() => globalThis.__madLive?.latest()?.machinePosition ?? NaN);
    const p0 = await live();
    let lo = p0;
    let hi = p0;
    let sawRunning = false;
    const prev = (await storeRun(page)).name;
    await startRunNow(page);
    // The run's name and outcome from the store, never from the runner's text (it shows the previous
    // run's until the new one is followed).
    const run = await awaitNewRun(page, prev, 20_000).catch((e) => ({ name: null, phase: null, message: String(e?.message ?? e) }));
    // Past the firmware's open attempt in STARTING, and the app's 3 s grace for a run never seen running;
    // the badges and the live position watched throughout.
    const tEnd = Date.now() + 6000;
    while (Date.now() < tEnd) {
      const q = await live();
      if (Number.isFinite(q)) {
        lo = Math.min(lo, q);
        hi = Math.max(hi, q);
      }
      if ((await badges(page)).Test === 'running') sawRunning = true;
      await sleep(100);
    }
    const es = await read();
    const w = await tapSince(page, 'control', t0);
    const open = w.tx.find((e) => e.k === 'write' && e.cmd === 4 && e.n === 6);
    const reply = open ? w.rx.find((e) => e.t > open.t && e.cmd === 4 && (e.k === 'ack' || e.k === 'nack')) : null;
    const logOpen = txOf(es, 'WRITE_TEST_MOVE').find((e) => e.data?.bytes === 6);
    const logReply = logOpen ? es.find((e) => e.t >= logOpen.t && e.cat === 'proto' && (e.tag === 'ack' || e.tag === 'nack') && String(e.msg).startsWith('WRITE_TEST_MOVE(')) : null;
    const moveReplies = es.filter((e) => e.cat === 'proto' && (e.tag === 'ack' || e.tag === 'nack') && String(e.msg).startsWith('WRITE_TEST_MOVE('));
    const runReply = es.find((e) => e.cat === 'proto' && (e.tag === 'ack' || e.tag === 'nack') && String(e.msg).startsWith('WRITE_TEST_RUN('));
    const final = await storeRun(page);
    const sd = {
      name: run.name,
      openTx: open ? hex(open.d.slice(0, 6)) : null,
      reply: reply ? (reply.k === 'ack' ? '55 01 04' : `55 00 04 ${reply.reason.toString(16)}`) : null,
      logReply: logReply ? `${logReply.tag} ${logReply.msg}${logReply.data?.reason ? ` ${logReply.data.reason}` : ''}` : null,
      batches: txOf(es, 'WRITE_TEST_MOVE').filter((e) => (e.data?.bytes ?? 0) > 6).length,
      batchNacks: moveReplies.filter((e) => e.tag === 'nack').map((e) => e.data?.reason ?? '?'),
      runTx: txOf(es, 'WRITE_TEST_RUN').length,
      runReply: runReply ? `${runReply.tag}${runReply.data?.reason ? ` ${runReply.data.reason}` : ''}` : null,
      runner: final.name === run.name ? (await page.evaluate(() => document.querySelector('[data-testid="run-status"]')?.textContent?.trim() ?? '')) : run.message,
      phase: final.name === run.name ? final.phase : run.phase,
      notes: (await toastsSince(page, t0)).map((x) => `${x.type ?? ''} ${x.msg}`.trim()),
      state: (await badges(page)).Test,
      sawRunning,
      moved: hi - lo,
    };
    sd.row = sd.name ? await rowStatusExact(page, sd.name) : '(no run)';
    say(`[SD-08] ${JSON.stringify(sd)}`);
    await v.check('HIL-SD-08', () => {
      H.assert(sd.openTx === hex([0x3f, 0x3f, 0x3f, 0x3f, 0x3f, 0x3f]), `HARNESS: the open went out as ${sd.openTx}, not '${BAD_ID}'`);
      H.assert(sd.name === BAD_ID, `HARNESS: the run was named '${sd.name}', not '${BAD_ID}' (runner '${sd.runner}')`);
      const problems = [];
      // The open is acknowledged: the card opens the file a moment after the ACK (protocol-messages.md).
      if (sd.reply !== '55 01 04') problems.push(`the 6-byte open was answered ${sd.reply ?? 'never'} (log '${sd.logReply}'), not ACKed [55 01 04]`);
      // A batch refused once the open has failed is refused SD_OPEN_FAILED, nothing else.
      const otherNacks = sd.batchNacks.filter((x) => x !== 'SD_OPEN_FAILED');
      if (otherNacks.length) problems.push(`move batches were refused ${JSON.stringify(otherNacks)}, not SD_OPEN_FAILED`);
      if (!sd.batchNacks.length) {
        // The short program's batch went in before the open failed: its TEST_RUN is ACKed and the firmware says why it did not run.
        if (sd.runReply !== 'ack') problems.push(`TEST_RUN was ${sd.runReply ? `answered '${sd.runReply}'` : `sent ${sd.runTx}× with no reply`}, not ACKed`);
        const said = sd.notes.find((m) => /Failed to open test gcode '\?{6}'/.test(m));
        if (!said) problems.push(`no "Failed to open test gcode '${BAD_ID}'" from the firmware (it said ${JSON.stringify(sd.notes)})`);
        else if (!/^ERROR/.test(said)) problems.push(`the open failure came as '${said}', not an ERROR`);
      }
      if (sd.sawRunning || sd.state !== 'idle') problems.push(`Control read 'Test: ${sd.sawRunning ? 'running' : sd.state}' (want the test never to run)`);
      if (!(sd.moved < 0.01)) problems.push(`the axis moved ${sd.moved.toFixed(3)} mm`);
      if (sd.row !== 'error') {
        problems.push(
          `the run's row reads '${sd.row}', not 'error'` +
            (sd.row === 'completed' ? ' (BUG-20: a run that never ran is filed completed, by the 3 s grace for an accepted run never seen running)' : ''),
        );
      }
      const facts =
        `run '${sd.name}' (${sd.phase}): open [${sd.openTx}] → ${sd.reply} (${sd.logReply}); ${sd.batches} move batch(es), NACKs ${JSON.stringify(sd.batchNacks)}; ` +
        `TEST_RUN ${sd.runTx}× (${sd.runReply ?? 'no reply'}); runner '${sd.runner}'; firmware said ${JSON.stringify(sd.notes)}; ` +
        `Control 'Test: ${sd.state}'${sd.sawRunning ? ' (running seen)' : ''}; moved ${sd.moved.toFixed(4)} mm; row '${sd.row}'`;
      H.assert(problems.length === 0, `${problems.join('; ')} [${facts}]`);
      return facts;
    });
  } catch (err) {
    stopped = err;
  } finally {
    if (s) await restoreRunTest(s.page);
    await wrapUp(H, s);
  }
  v.close(stopped);
}

/** Takes the runner's helpers `H` (e2e/run-all.mjs, `HIL_HELPERS`). */
export default function scenarios(H) {
  return [
    {
      id: 'HIL-MAIN-NACK',
      name: 'NACKs: a refused jog is a 4-byte NACK and the link stays in step; Home, test start and manual move name their reason',
      run: () => nackScenario(H),
    },
    {
      id: 'HIL-MAIN-NACK-SD',
      name: 'NACKs: a program file the card cannot create, at the open',
      run: () => sdScenario(H),
    },
  ];
}
