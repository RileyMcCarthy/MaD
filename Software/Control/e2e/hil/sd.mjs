/**
 * HIL-SD: the SD card on the real machine, main's two-port bench
 * (e2e/hil/behaviours.json: HIL-CFG-02, HIL-SD-01, -02, -03, -05, -06).
 *
 *   HIL-SD    A fresh directory on the card is created on first use (SD-03),
 *             a test whose G-code the card cannot open, short and long, and
 *             the run after the reboot command (SD-01), and the three
 *             card-handling behaviours no automation reaches (CFG-02, SD-02,
 *             SD-05: BLOCKED, with what a person must do).
 *   HIL-SD-2  A program upload whose batch ACKs are lost is retried, given up,
 *             and the next run (SD-06).
 *
 * No person is at the bench, so nothing here pulls, formats or edits the card.
 * The tricks that stand in for one, each on the firmware's own code path:
 *
 *   - SD-01: the app's device client is made to upload and run the program
 *     under the id '??????', a name FAT cannot create, so every fopen of the
 *     program file fails, as on a pulled card (IO_SDCard.c entryAction OPEN →
 *     getDesiredState OPEN→INIT, lastOpenFailed). The rest of the run is the
 *     user's: Run test on Control, the runner, History.
 *   - SD-03: the program and the recording get ids `<dir>/g` and `<dir>/t` with
 *     a random <dir>, so /sd/gcode/<dir> and /sd/test/<dir> do not exist yet and
 *     IO_SDCard_private_ensureDirectories must mkdir them on FlexC, exactly the
 *     walk a formatted card needs for /sd/gcode and /sd/test.
 *   - SD-06: a tap on the control bridge's socket (link-sd-lib.mjs installSdTap)
 *     drops the machine's ACKs of TEST_MOVE batches from the third batch on:
 *     the machine stores each batch, the app never hears so.
 *
 * The bench: a free-spinning motor (1 mm = 1 rev), no endstops or specimen.
 * The control port has no reset line, so a connect finds the machine as the
 * last scenario left it: each scenario reboots it first (H.reboot, the reboot
 * command), so the SD channels start as a boot leaves them. Every move here
 * stays within 4 mm of where it starts, at 10 mm/s or less, under an in-page
 * guard that presses STOP outside [start - 1, start + 4] mm; motion is turned
 * off in a finally on every path. Profiles are main's: absolute Sample
 * positions, placed from where the sample is at the start.
 */
import { waitPageTime, BRIDGE_URL } from '../fixtures.mjs';
import { nameNextRun } from './new-motion-lib.mjs';
import {
  COMPLETE,
  OPEN_FAILED_RE,
  END_RE,
  fmt,
  keepArtifact,
  verdictBook,
  lin,
  dwell,
  sampleProfile,
  seed,
  liveMedian,
  storeState,
  maxNotificationId,
  notificationsSince,
  awaitNotification,
  awaitStill,
  recStart,
  recStop,
  span,
  guardStart,
  guardStop,
  disableMotion,
  onMachine,
  logMark,
  tagged,
  txOf,
  readyOnLive,
  liveBadges,
  selectProfiles,
  runnerMessage,
  pressRun,
  rowBadge,
  awaitBadge,
  storedRun,
  parseCsv,
  installSdTap,
  tapState,
  armAckDrop,
  disarmAckDrop,
  rawTestRun,
  gotoLive,
  say,
} from './link-sd-lib.mjs';

const SAMPLE = sampleProfile('SD-Sample');

/** The profiles, 3 mm and less from the Sample position `s0` the scenario starts at. */
const motionsFrom = (s0) => ({
  // SD-01's short run under the unopenable id: +3 mm and back (3.0 s): 6 records, one batch.
  a: { name: 'SD-A', moves: [lin(s0 + 3, 3), dwell(1000), lin(s0, 3)] },
  // SD-01's long run under the unopenable id: 100 moves, 4 batches of 32 (the GCODE queue holds 64).
  big: { name: 'SD-Big', sets: [{ name: 'Big', executions: 50, moves: [lin(s0 + 0.5, 10), lin(s0, 10)] }] },
  // The run after it, and SD-06's next runs: +2 mm and back (3.0 s). Its peak
  // tells it apart from SD-A's moves (+3) if those leak into it.
  b: { name: 'SD-B', moves: [lin(s0 + 2, 2), dwell(1000), lin(s0, 2)] },
  // SD-06's long program: 200 moves + header + G122, 7 TEST_MOVE batches of 32.
  // Never run; if it were, it would dither 0.5 mm about where it started.
  long: { name: 'SD-Long', sets: [{ name: 'Long', executions: 100, moves: [lin(s0 + 0.5, 10), lin(s0, 10)] }] },
});

// SD-03's program, through the app's device client: +3 mm and back, 2.8 s.
const SD03_GCODE = ['G90', 'G91', 'G1 X3 F3', 'G4 P800', 'G1 X-3 F3', 'G122'];

const BAD_ID = '??????';
const OPEN_FAILED = 'device NACKed command 4: SD_OPEN_FAILED: The program file could not be opened for writing on the SD card.';

const ids1 = ['HIL-CFG-02', 'HIL-SD-01', 'HIL-SD-02', 'HIL-SD-03', 'HIL-SD-05'];
const ids2 = ['HIL-SD-06'];

/** Seed the sample and the profiles `pick` names, placed from the Sample position now. */
async function seedFromHere(page, pick) {
  await gotoLive(page);
  const s0 = (await liveMedian(page, 300)).samplePosition;
  if (!Number.isFinite(s0)) throw new Error('HARNESS: no live Sample Position to place the profiles from');
  const M = motionsFrom(s0);
  await seed(page, { samples: [SAMPLE], motions: pick.map((k) => M[k]) });
  return M;
}

/** Run on the device client directly, as the app's runner calls it (DeviceSession.worker.ts runTest). */
const runDirect = (page, args) =>
  page.evaluate(async (a) => {
    const { deviceClient } = await import('/src/device/session.ts');
    return deviceClient.runTest(a);
  }, args);

/** Make every runTest the app makes upload and run under gcode id `id` (the run's data id is kept). */
const forceGcodeId = (page, id) =>
  page.evaluate(async (gid) => {
    const { deviceClient } = await import('/src/device/session.ts');
    if (!deviceClient.__sdRunTest) {
      deviceClient.__sdRunTest = deviceClient.runTest;
      deviceClient.runTest = function patched(p) {
        return deviceClient.__sdRunTest.call(deviceClient, { ...p, gcodeId: gid });
      };
    }
  }, id);

const restoreRunTest = (page) =>
  page
    .evaluate(async () => {
      const { deviceClient } = await import('/src/device/session.ts');
      if (deviceClient.__sdRunTest) {
        deviceClient.runTest = deviceClient.__sdRunTest;
        delete deviceClient.__sdRunTest;
      }
    })
    .catch(() => {});

/** The machine's state as polled (Control's 'Test:' badge renders testRunning). */
async function testRunningNow(page) {
  const st = (await storeState(page)).machineState;
  return st ? Boolean(st.testRunning) : null;
}

/** Run SD-B from Control's runner and watch it to its end (or `endMs` without one). */
async function runB(H, page, label, { endMs = 15_000 } = {}) {
  const p0 = await readyOnLive(H, page);
  await selectProfiles(page, SAMPLE.serial, 'SD-B');
  const read = await logMark(page, label);
  await recStart(page, label);
  await guardStart(page, { key: label, lo: p0 - 1, hi: p0 + 4 });
  const r = await pressRun(page);
  const end = r.started ? await awaitNotification(page, r.baseId, END_RE, endMs) : null;
  await awaitStill(page, { timeoutMs: 8000 });
  const message = await runnerMessage(page);
  const badge = r.name ? await awaitBadge(page, r.name, 'completed', end ? 6000 : 1500) : '';
  const rows = await recStop(page, label);
  const trip = await guardStop(page, label);
  const s = span(rows);
  const last = (await liveMedian(page, 300)).machinePosition;
  const es = await read();
  return {
    ...r,
    p0,
    end,
    message: r.started ? message || r.message : r.message,
    badge,
    stored: r.name ? (await storedRun(page, r.name)).status : '',
    peak: s.max - p0,
    low: s.min - p0,
    net: last - p0,
    sawRunning: rows.some((x) => x.run === 1),
    trip,
    notes: (await notificationsSince(page, r.baseId)).map((n) => `${n.type}: ${n.msg}`),
    runAcked: tagged(es, 'proto', 'ack').some((e) => String(e.msg).startsWith('WRITE_TEST_RUN(')),
    testRunning: await testRunningNow(page),
  };
}

/** One line on a run of SD-B. */
const describeB = (b) =>
  `run ${b.name}: runner '${b.message}', TEST_RUN ${b.runAcked ? 'ACKed' : 'not ACKed'}, firmware said ` +
  `${JSON.stringify(b.notes)}, peak ${fmt(b.peak)} mm (low ${fmt(b.low)}), net ${fmt(b.net)} mm, testRunning ` +
  `${b.sawRunning ? 'seen' : 'never seen'} by the 1 Hz poll, row '${b.badge}' (data folder '${b.stored}')` +
  `${b.trip ? `, the guard pressed STOP at ${fmt(b.trip.value)} mm` : ''}`;

/** Whether a run of SD-B did exactly its own +2 mm and back and completed. */
const bOk = (b) =>
  b.started && b.end?.msg === COMPLETE && Math.abs(b.peak - 2) < 0.15 && Math.abs(b.net) < 0.05 && b.badge === 'completed' && !b.trip;

/**
 * TEST_RUN of a program already on the card, with no upload before it (a raw
 * frame: the app always uploads first), watched until its end: what the card
 * holds under `gcodeId`.
 */
async function runOnCard(H, page, gcodeId, dataId, timeoutMs) {
  const p0 = await readyOnLive(H, page);
  const baseId = await maxNotificationId(page);
  await recStart(page, dataId);
  await guardStart(page, { key: dataId, lo: p0 - 1.5, hi: p0 + 4 });
  const reply = await rawTestRun(page, gcodeId, dataId);
  const end = reply === 'ack' ? await awaitNotification(page, baseId, END_RE, timeoutMs) : null;
  await awaitStill(page, { timeoutMs: 8000 });
  const rows = await recStop(page, dataId);
  const trip = await guardStop(page, dataId);
  const s = span(rows);
  const last = (await liveMedian(page, 300)).machinePosition;
  // Each 0.5 mm dither of SD-Long crosses p0 + 0.25 on its way up.
  let ups = 0;
  for (let i = 1; i < rows.length; i += 1) if (rows[i - 1].mp - p0 < 0.25 && rows[i].mp - p0 >= 0.25) ups += 1;
  return {
    gcodeId,
    reply,
    end,
    peak: s.max - p0,
    low: s.min - p0,
    net: last - p0,
    ups,
    trip,
    notes: (await notificationsSince(page, baseId)).map((n) => `${n.type}: ${n.msg}`),
  };
}

const describeCard = (c) =>
  `TEST_RUN '${c.gcodeId}' (no upload): ${c.reply}, firmware said ${JSON.stringify(c.notes)}` +
  `${c.end ? ` ${fmt(c.end.afterMs / 1000, 1)} s after it` : ''}, the axis ${fmt(c.low)}..${fmt(c.peak)} mm about its start ` +
  `(${c.ups} rise(s) through +0.25 mm), net ${fmt(c.net)} mm${c.trip ? `, the guard pressed STOP at ${fmt(c.trip.value)} mm` : ''}`;

// ── The behaviours no automation on this bench reaches ──

function recordBlocked(v) {
  v.blocked(
    'HIL-CFG-02',
    'a person must take the SD card out, rename /profile.bin on a host (e.g. to profile.bak), put the card back, then ' +
      "reboot the machine (power-cycle, or Settings → Write to device → 'Reboot now'; a reconnect on the control port " +
      'does not reboot it) and Connect, then Settings → Read from device; feel the motor shaft with Control showing ' +
      "'Motion: disabled' (the torque check); then rename the file back and reboot — expected: Read shows name " +
      "'Default', Encoder and Servo 8192 step/mm, Position Max 100, Velocity Max 50, Acceleration Max 600, Tensile Max " +
      '5 N, Homing Velocity 10, Homing Offset 5, Jaw Offset 25, Restricted Velocity 0, Kp 8000 (8/s), Ki 0, Drive ' +
      "enable High (dev_nvram_config.c; a missing file loads them silently, dev_nvram.c; this bench's own profile is " +
      "also named 'Default', so judge by the values, not the name), and the UI should flag the profile as " +
      "unprovisioned; the hazard to confirm by hand is that Drive enable High energises this active-low drive (holding " +
      "torque) while the app reads 'Motion: disabled'. Not automatable here: nothing on the protocol removes or renames " +
      'a file, and the firmware only ever writes profile.bin whole (84 bytes)',
  );
  v.blocked(
    'HIL-SD-02',
    "a person must pull the SD card while the app is connected (after boot), then in Settings set Name 'NOSD' and " +
      "Write to device and note the message, toast and Reboot needed prompt ('Do it later'); put the card back, Write " +
      "Name 'AFTER' and answer 'Reboot now'; then Read from device — expected (safe): the 'NOSD' save reports a " +
      "failure, and 'AFTER' is what the Read shows after the reboot. The code predicts a FAIL: the write is ACKed, " +
      "Settings says 'Written to the machine at …' with the SUCCESS toast 'Machine configuration written to the " +
      "machine.', and the firmware's 'please reboot' opens the Reboot needed prompt, though nothing reached the card " +
      '(app_messageSlave.c ACKs on queueing); a failed open sets hasError and the NVRAM channel stays in ERROR for the ' +
      "rest of the boot (dev_nvram.c), so 'AFTER' is dropped too and the Read shows the original name. Not automatable " +
      'here: the profile file name is fixed (/sd/profile.bin) and nothing on the protocol makes its open fail with the card in',
  );
  v.blocked(
    'HIL-SD-05',
    'a person must copy /profile.bin off the card, write a copy truncated to 72 bytes (name + 13 ints, e.g. ' +
      "`head -c 72`) back as /profile.bin, reboot the machine (power-cycle or 'Reboot now') and Read from device; then " +
      'the same with a 64-byte copy; then put the original 84-byte file back and reboot — expected: the 72-byte file ' +
      'keeps its name and step/mm and reads Kp 8000, Ki 0, Drive enable High (dev_nvram.c, the polarity hazard of ' +
      "HIL-CFG-02); the 64-byte file is ignored and the Read shows name 'Default' with every default (dev_nvram.c). " +
      'Not automatable here: the firmware only ever writes profile.bin as a whole 84-byte MachineProfile',
  );
}

// ── SD-03: a directory the card does not have yet ──

async function freshDirectory(H, page, v) {
  const dir = `q${Math.random().toString(36).slice(2, 5).padEnd(3, '0')}`;
  const gcodeId = `${dir}/g`;
  const testDataId = `${dir}/t`;
  say(`SD-03: running under /sd/gcode/${dir}/ and /sd/test/${dir}/`);
  const p0 = await readyOnLive(H, page);
  const read = await logMark(page, 'HIL-SD-03');
  const baseId = await maxNotificationId(page);
  await recStart(page, 'sd03');
  await guardStart(page, { key: 'sd03', lo: p0 - 1, hi: p0 + 4 });
  const res = await runDirect(page, { gcode: SD03_GCODE, gcodeId, testDataId, gaugeLengthMm: 0 });
  const end = res.success ? await awaitNotification(page, baseId, END_RE, 20_000) : null;
  await awaitStill(page, { timeoutMs: 8000 });
  const rows = await recStop(page, 'sd03');
  const trip = await guardStop(page, 'sd03');
  const last = (await liveMedian(page, 300)).machinePosition;
  // The recording closes after its logging tail.
  await waitPageTime(page, 1500);
  const notes = await notificationsSince(page, baseId);
  const dl = await page.evaluate(async (name) => {
    const { deviceClient } = await import('/src/device/session.ts');
    const r = await deviceClient.downloadTestFile(name);
    return { success: r.success, csv: r.csv ?? null, error: r.error ?? null };
  }, testDataId);
  const es = await read();
  const csvFile = dl.success ? keepArtifact(`HIL-SD-03-${dir}.csv`, dl.csv) : '';
  const s = span(rows);

  await v.check('HIL-SD-03', () => {
    const said = notes.map((n) => `${n.type}: ${n.msg}`);
    const problems = [];
    if (!res.success) problems.push(`the app's start failed: ${res.error}`);
    const openFail = notes.find((n) => OPEN_FAILED_RE.test(n.msg));
    if (openFail) {
      problems.push(
        `the firmware said '${openFail.msg}': the program file under the new directory /sd/gcode/${dir} could not be ` +
          'created (IO_SDCard_private_ensureDirectories discards mkdir\'s result), and the run ' +
          'was reported rather than run with zero moves',
      );
    } else if (end?.msg !== COMPLETE) problems.push(`the run did not end 'Test Complete!' (firmware said ${JSON.stringify(said)})`);
    const peak = s.max - p0;
    if (!(Math.abs(peak - 3) < 0.15) || !(Math.abs(last - p0) < 0.05)) {
      problems.push(`the axis went ${fmt(p0)} → peak ${fmt(s.max)} → ${fmt(last)} mm, not +3 mm and back (every move of the program)`);
    }
    if (trip) problems.push(`the guard pressed STOP at ${fmt(trip.value)} mm`);
    // Outside the claim (the directories, every move, rows downloaded), but said: a recording that dropped samples.
    const lost = notes.filter((n) => /Recording incomplete|falling behind/.test(n.msg)).map((n) => n.msg);
    let dlNote = '';
    if (!dl.success) {
      problems.push(`the download of '${testDataId}' failed: ${dl.error}`);
    } else {
      const c = parseCsv(dl.csv);
      const r = c.rows;
      if (r.length < 1000) problems.push(`the download returned ${r.length} rows`);
      else {
        const ps = r.map((x) => x.p);
        const dur = r[r.length - 1].t - r[0].t;
        const range = Math.max(...ps) - Math.min(...ps);
        if (!(Math.abs(range - 3) < 0.15) || dur < 2.5) {
          problems.push(`the downloaded rows span ${fmt(range)} mm over ${fmt(dur, 2)} s, not the run's 3 mm over ~2.8 s`);
        }
        dlNote = `download: ${r.length} rows over ${fmt(dur, 2)} s, position ${fmt(ps[0])} → ${fmt(Math.max(...ps))} → ${fmt(ps[ps.length - 1])} mm (${csvFile})`;
      }
    }
    const opens = txOf(es, 'WRITE_TEST_MOVE').length;
    H.assert(problems.length === 0, `${problems.join('; ')} [ids '${gcodeId}'/'${testDataId}', ${opens} TEST_MOVE frames, firmware said ${JSON.stringify(said)}]`);
    return (
      `a directory new to the card: the program went to /sd/gcode/${dir}/g.bin and the recording to /sd/test/${dir}/t.bin, ` +
      `both directories made by the firmware's mkdir walk on first use; the run said '${end.msg}' and moved ` +
      `${fmt(p0)} → ${fmt(s.max)} → ${fmt(last)} mm (every move); ${dlNote}` +
      `${lost.length ? `; the logger also said ${JSON.stringify(lost)} (samples dropped while the new directory was made, outside this claim)` : ''}. Proxy for a formatted card: the same ` +
      'ensureDirectories walk one level deeper (a literally formatted card needs a person)'
    );
  });
}

// ── SD-01: a test whose program file the card cannot open ──

/** One run of `motion` under the unopenable id, from Control's runner, watched for `watchMs` after the runner answers. */
async function unopenableRun(H, page, motion, label, { watchMs }) {
  const p0 = await readyOnLive(H, page);
  await selectProfiles(page, SAMPLE.serial, motion);
  await forceGcodeId(page, BAD_ID);
  let r;
  let openFail = null;
  let rows = [];
  let trip = null;
  let es = [];
  let msg = '';
  try {
    const read = await logMark(page, label);
    await recStart(page, label);
    await guardStart(page, { key: label, lo: p0 - 1, hi: p0 + 4 });
    // The run itself is named '${BAD_ID}', so the program id is the run's name, as with a real pulled
    // card: the app matches the firmware's "Failed to open test gcode '<id>'" to the run only then.
    await nameNextRun(page, BAD_ID);
    r = await pressRun(page, { timeoutMs: 60_000 });
    say(`SD-01: run ${r.name} (${motion}) under '${BAD_ID}': runner '${r.message}'`);
    if (r.started) openFail = await awaitNotification(page, r.baseId, OPEN_FAILED_RE, 10_000);
    // Past three of the app's 1 Hz state polls, and its 3 s grace for a run never seen running.
    await waitPageTime(page, watchMs);
    msg = await runnerMessage(page);
    rows = await recStop(page, label);
    trip = await guardStop(page, label);
    es = await read();
  } finally {
    await restoreRunTest(page);
  }
  const running = await testRunningNow(page);
  const badges = await liveBadges(page);
  const badge = r.name ? await rowBadge(page, r.name) : '';
  const stored = r.name ? (await storedRun(page, r.name)).status : '';
  const notes = (await notificationsSince(page, r.baseId)).map((n) => `${n.type}: ${n.msg}`);
  const s = span(rows);
  const moveNacks = tagged(es, 'proto', 'nack').filter((e) => String(e.msg).startsWith('WRITE_TEST_MOVE('));
  // The reply to the 6-byte open itself, told apart from the batches' replies.
  const openTx = txOf(es, 'WRITE_TEST_MOVE').find((e) => e.data?.bytes === 6);
  const openReply = openTx
    ? es.find((e) => e.t >= openTx.t && e.cat === 'proto' && (e.tag === 'ack' || e.tag === 'nack') && String(e.msg).startsWith('WRITE_TEST_MOVE('))
    : null;
  return {
    ...r,
    p0,
    openFail,
    msg,
    running,
    badges,
    badge,
    stored,
    notes,
    moved: s.max - s.min,
    trip,
    opens: txOf(es, 'WRITE_TEST_MOVE').filter((e) => e.data?.bytes === 6).length,
    batches: txOf(es, 'WRITE_TEST_MOVE').filter((e) => (e.data?.bytes ?? 0) > 6).length,
    moveNacks: moveNacks.map((e) => e.data?.reason ?? '?'),
    openReply: openReply ? `${openReply.tag}${openReply.data?.reason ? ` ${openReply.data.reason}` : ''}` : 'none',
    retries: tagged(es, 'proto', 'upload-retry').map((e) => e.data?.reason ?? ''),
    failed: tagged(es, 'proto', 'upload-failed').map((e) => e.data?.reason ?? ''),
    runTx: txOf(es, 'WRITE_TEST_RUN').length,
  };
}

const describeBad = (x) =>
  `run ${x.name}: ${x.opens} open(s) (the open ${x.openReply}), ${x.batches} batch frame(s), TEST_MOVE NACKs ${JSON.stringify(x.moveNacks)}, ` +
  `${x.retries.length} upload-retry, ${x.failed.length} upload-failed${x.failed.length ? ` (${JSON.stringify(x.failed[0])})` : ''}, ` +
  `TEST_RUN sent ${x.runTx}×; runner '${x.msg}'; firmware said ${JSON.stringify(x.notes)}; machine testRunning ${x.running}, ` +
  `Control '${x.badges.test}'; row '${x.badge}' (data folder '${x.stored}'); the axis moved ${fmt(x.moved)} mm`;

async function unopenable(H, page, v) {
  // (a) A short program (one batch): every frame ACKed, the failure comes later.
  const a = await unopenableRun(H, page, 'SD-A', 'sd01a', { watchMs: 4500 });
  if (a.running) {
    // A run stuck in RUNNING (BUG-24) blocks the next start: motion off ends it.
    await disableMotion(page);
    await waitPageTime(page, 1500);
  }
  // (b) A long program (four batches): the 64-slot GCODE queue fills.
  const c = await unopenableRun(H, page, 'SD-Big', 'sd01c', { watchMs: 3000 });
  if (c.running) {
    await disableMotion(page);
    await waitPageTime(page, 1500);
  }
  // (c) The card "back": mounted once per boot, so the next run follows the reboot command.
  const rb = await H.reboot(page, { via: 'app', j1Fallback: false });
  const b = await runB(H, page, 'sd01b');
  say(`SD-01: after the reboot, the next run: ${describeB(b)}`);

  await v.check('HIL-SD-01', () => {
    const premise = a.openFail || a.moveNacks.length > 0 || c.moveNacks.length > 0;
    H.assert(
      premise,
      `HARNESS: the id '${BAD_ID}' did not make the program unopenable: no "Failed to open test gcode" and no TEST_MOVE NACK ` +
        `(short: ${describeBad(a)}; long: ${describeBad(c)})`,
    );
    const problems = [];
    for (const [label, x] of [['short', a], ['long', c]]) {
      if (x.openReply !== 'ack') problems.push(`${label}: the 6-byte open was answered '${x.openReply}' (the behaviour says it is ACKed: the card opens the file a moment after the ACK)`);
      if (x.badges.test !== 'Test: idle' || x.running) {
        problems.push(`${label}: Control reads '${x.badges.test}' (machine testRunning ${x.running})${label === 'short' ? ' (BUG-24: a run whose program cannot open can stay RUNNING)' : ''}`);
      }
      if (x.badge === 'completed' || x.stored === 'completed') {
        problems.push(`BUG-20: ${label}: the run's row reads '${x.badge}' (data folder '${x.stored}') for a run that never ran (expected not 'completed')`);
      }
      if (x.moved >= 0.05 || x.trip) problems.push(`${label}: the axis moved ${fmt(x.moved)} mm`);
    }
    // A program refused at upload: once the card has failed the open its records are refused
    // SD_OPEN_FAILED (the queue is emptied at the open, so it no longer fills with them), two
    // retries, a give-up, and no TEST_RUN.
    const refused = (label, x) => {
      if (!x.moveNacks.includes('SD_OPEN_FAILED')) problems.push(`${label}: no TEST_MOVE batch was refused SD_OPEN_FAILED (NACKs ${JSON.stringify(x.moveNacks)})`);
      if (x.retries.length !== 2 || x.failed.length !== 1) problems.push(`${label}: ${x.retries.length} upload-retry and ${x.failed.length} upload-failed, not 2 and 1`);
      if (![...x.retries, ...x.failed].every((r) => r === OPEN_FAILED)) problems.push(`${label}: the retry reasons were ${JSON.stringify([...x.retries, ...x.failed])}, not '${OPEN_FAILED}'`);
      if (x.msg !== `Test failed: ${OPEN_FAILED}`) problems.push(`${label}: the runner says '${x.msg}', not 'Test failed: ${OPEN_FAILED}'`);
      if (x.runTx) problems.push(`${label}: TEST_RUN was sent ${x.runTx}× after a failed upload`);
    };
    // The short program: every batch ACKed, then an ERROR toast or a stuck run; or, when the card
    // has already failed the open as its one batch arrives, refused at upload like the long one.
    if (a.moveNacks.length) refused('short', a);
    else if (!a.openFail && !a.running) problems.push(`short: neither the ERROR "Failed to open test gcode '${BAD_ID}'" nor a stuck run`);
    refused('long', c);
    if (!bOk(b)) {
      const leaked = Math.abs(b.peak - 3) < 0.15 || Math.abs(b.peak - 0.5) < 0.15;
      problems.push(
        `after the reboot command the next run did not run its own +2 mm: ${describeB(b)}` +
          (leaked ? ' — it ran the unopenable runs\' moves instead (BUG-3: items queued for a failed open leak into the next file)' : ''),
      );
    }
    const facts =
      `short (SD-A, 6 records): ${describeBad(a)}; long (SD-Big, 100 moves): ${describeBad(c)}; then the reboot command ` +
      `(${rb.used}, boot marker gone) and ${describeB(b)}. Proxy for a pulled card: the program file cannot be opened ` +
      '(a name FAT cannot create), the same fopen failure path; the pull and reinsert themselves need a person';
    H.assert(problems.length === 0, `${problems.join('; ')} [${facts}]`);
    return facts;
  });
}

// ── SD-06: lost ACKs during the program upload ──

async function lostAcks(H, page, v) {
  const p0 = await readyOnLive(H, page);
  await selectProfiles(page, SAMPLE.serial, 'SD-Long');
  const read = await logMark(page, 'HIL-SD-06');
  const before = await tapState(page);
  H.assert(before && before.sockets > 0, 'HARNESS: the SD tap is not on the bridge socket');
  await recStart(page, 'sd06');
  await guardStart(page, { key: 'sd06', lo: p0 - 1, hi: p0 + 4 });
  let r;
  try {
    await armAckDrop(page, 3);
    r = await pressRun(page, { timeoutMs: 60_000 });
  } finally {
    await disarmAckDrop(page);
  }
  say(`SD-06: run ${r.name} with batch ACKs dropped from the 3rd batch: runner '${r.message}'`);
  await waitPageTime(page, 2500);
  const rows = await recStop(page, 'sd06');
  const trip = await guardStop(page, 'sd06');
  const after = await tapState(page);
  const es = await read();
  const msg = await runnerMessage(page);
  const running = await testRunningNow(page);
  const notes = await notificationsSince(page, r.baseId);
  const badges = await liveBadges(page);
  const badge = r.name ? await rowBadge(page, r.name) : '';
  const stored = r.name ? (await storedRun(page, r.name)).status : '';
  const s = span(rows);

  const tx = after.tx4.slice(before.tx4.length);
  const dropped = tx.filter((x) => x.willDrop);
  const lastDrop = tx.lastIndexOf(dropped[dropped.length - 1]);
  const reopen = lastDrop >= 0 ? tx.slice(lastDrop + 1).find((x) => !x.batch && x.n === 6) : null;
  const retries = tagged(es, 'proto', 'upload-retry');
  const failed = tagged(es, 'proto', 'upload-failed');
  const aborted = tagged(es, 'proto', 'upload-aborted')[0];
  const testFailed = tagged(es, 'proto', 'test-failed')[0];
  const runTx = txOf(es, 'WRITE_TEST_RUN').length;
  keepArtifact(`HIL-SD-06-tap.json`, JSON.stringify({ tx, rx4: after.rx4, retries, failed, aborted, testFailed }, null, 1));

  // The next run, made normally, without a reconnect or a reboot.
  const b1 = await runB(H, page, 'sd06b1', { endMs: 12_000 });
  say(`SD-06: the next run: ${describeB(b1)}`);
  let stop = null;
  let b2 = null;
  if (!bOk(b1)) {
    // What a user does with a run that never starts: STOP (motion off), then run again.
    const base = await maxNotificationId(page);
    await disableMotion(page);
    stop = await awaitNotification(page, base, /^Test (aborted|stopped)/, 5000);
    b2 = await runB(H, page, 'sd06b2', { endMs: 15_000 });
    say(`SD-06: after STOP, the run after: ${describeB(b2)}`);
  }
  // What the card holds now: the half-written program (it should be gone) and the next run's own file.
  let card1 = null;
  let card2 = null;
  if (r.name && b1.name && (bOk(b1) || (b2 && bOk(b2)))) {
    card1 = await runOnCard(H, page, r.name, 'sd06r1', 45_000);
    say(`SD-06: the half-written program: ${describeCard(card1)}`);
    card2 = await runOnCard(H, page, b1.name, 'sd06r2', 15_000);
    say(`SD-06: the next run's own file: ${describeCard(card2)}`);
  }

  await v.check('HIL-SD-06', () => {
    H.assert(dropped.length > 0, `HARNESS: the tap dropped no batch ACK (${tx.length} TEST_MOVE frames, runner '${msg}')`);
    const problems = [];
    const sums = new Set(dropped.map((x) => x.sum));
    // Every attempt re-sends the same batch (an attempt the firmware NACKs SD_QUEUE_FULL, flow control while the
    // card catches up, is answered, so it is not among the dropped ones).
    if (sums.size !== 1) problems.push(`the app's ${dropped.length} unanswered batch frames were ${sums.size} different frames, not one batch re-sent`);
    if (retries.length !== 2 || failed.length !== 1 || failed[0].data?.attempt !== 3) {
      problems.push(
        `the worker logged ${retries.length} upload-retry and ${failed.length} upload-failed ` +
          `(attempts ${JSON.stringify([...retries, ...failed].map((e) => e.data?.attempt))}), not 2 retries then a give-up at attempt 3`,
      );
    }
    if (!/^Test failed:/.test(msg)) problems.push(`the runner says '${msg}', not 'Test failed: …'`);
    if (badge !== 'error' || stored !== 'error') problems.push(`the run's row reads '${badge}' (data folder '${stored}'), not 'error'`);
    if (runTx > 0) problems.push(`TEST_RUN was sent ${runTx}× after a failed upload`);
    if (badges.test !== 'Test: idle' || running !== false) problems.push(`Control reads '${badges.test}' (store testRunning ${running})`);
    if (!(s.max - s.min < 0.05) || trip) problems.push(`the axis moved ${fmt(s.min)}..${fmt(s.max)} mm during the failed start`);
    if (!testFailed?.data?.invalidatedPartialUpload || !reopen) {
      problems.push(
        `the app did not invalidate the partial program (test-failed invalidatedPartialUpload ${testFailed?.data?.invalidatedPartialUpload}, ` +
          `${reopen ? 'an' : 'no'} OPEN re-sent after the give-up)`,
      );
    }
    // What the run's file would hold if nothing was discarded: every program position the machine got (a
    // re-sent batch names the same positions and is stored once; half of them +0.5 mm dithers), then the
    // next run's +2 mm program appended.
    const sentRecords = Math.max(0, ...tx.filter((x) => x.batch && x.position !== null).map((x) => x.position + x.records));
    const keptUps = (sentRecords - 2) / 2 + 1;
    if (card1 && (card1.peak - card1.low > 0.05 || card1.ups > 0)) {
      problems.push(
        `BUG-2: the half-written program was not discarded: ${describeCard(card1)}` +
          (card1.ups === keptUps
            ? ` — exactly the ${keptUps - 1} up-dithers of the ${sentRecords} records sent (each position stored once) plus the next run's +2 mm`
            : ` (${keptUps} rises would be every batch frame sent plus the next run's +2 mm)`) +
          `. The app's invalidating OPEN reached a ` +
          'channel still open for writing, where an open is only latched (IO_SDCard.c), so nothing truncated it' +
          (card2 ? `; and the next run's own file: ${describeCard(card2)}` : ''),
      );
    }
    if (!bOk(b1)) {
      problems.push(
        `BUG-2: the next run (no reconnect, no reboot) did not work: ${describeB(b1)}. The failed upload never reached TEST_RUN, ` +
          'so nothing closed the GCODE channel: an open while ACTIVE is only latched (IO_SDCard.c), the app\'s invalidating ' +
          're-open truncates nothing, and the next TEST_RUN waits in STARTING for a close that never comes (app_testManagement.c)' +
          (stop || b2
            ? `; STOP then said ${stop ? `'${stop.msg}'` : 'nothing'} and the run after it: ${b2 ? describeB(b2) : '(not run)'}` +
              (b2 && bOk(b2) ? ' (STOP clears it without a reboot)' : '')
            : ''),
      );
    }
    const facts =
      `run ${r.name} (200 moves, 7 batches): batches 1-2 ACKed, batch 3's ACKs dropped (${dropped.length} frame(s); NACKs ${JSON.stringify(after.rx4.filter((x) => x.k === 'nack').map((x) => x.reason))}) ` +
      `(${sums.size} distinct frame), worker: ${retries.length} upload-retry (${JSON.stringify(retries.map((e) => e.data?.reason))}), ` +
      `upload-failed at attempt ${failed[0]?.data?.attempt}, upload-aborted after ${aborted?.data?.batchesSent} batches, ` +
      `test-failed invalidatedPartialUpload=${testFailed?.data?.invalidatedPartialUpload}, OPEN re-sent ${reopen ? 'yes' : 'no'}, ` +
      `TEST_RUN ${runTx}×; runner '${msg}', row '${badge}' (data folder '${stored}'), Control '${badges.test}', firmware said ` +
      `${JSON.stringify(notes.map((n) => n.msg))}, axis ${fmt(s.min)}..${fmt(s.max)} mm; next run: ${describeB(b1)}` +
      `${card1 ? `; then ${describeCard(card1)}` : ''}${card2 ? `; ${describeCard(card2)}` : ''}. A full ` +
      'card was not tried (needs a person): by the code its writes fail silently (IO_SDCard.c ignores fwrite) and ' +
      'every TEST_MOVE is still ACKed, so these retries would never engage';
    H.assert(problems.length === 0, `${problems.join('; ')} [${facts}]`);
    return facts;
  });
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  const reboot = (page) => H.reboot(page, { via: 'app', j1Fallback: false });
  return [
    {
      id: 'HIL-SD',
      name: 'SD card: a fresh directory on first use, a program the card cannot open (short and long), and the card-handling behaviours a person must do',
      async run() {
        const v = verdictBook(H, 'HIL-SD', ids1);
        recordBlocked(v);
        await onMachine(
          v,
          async (page) => {
            await seedFromHere(page, ['a', 'big', 'b']);
            await freshDirectory(H, page, v);
            await unopenable(H, page, v);
          },
          { reboot },
        );
      },
    },
    {
      id: 'HIL-SD-2',
      name: 'SD card: a program upload whose ACKs are lost is retried 3 times, given up, and the next run',
      async run() {
        const v = verdictBook(H, 'HIL-SD-2', ids2);
        await onMachine(
          v,
          async (page) => {
            await seedFromHere(page, ['long', 'b']);
            await lostAcks(H, page, v);
          },
          { init: (page) => page.addInitScript(installSdTap, BRIDGE_URL), reboot },
        );
      },
    },
  ];
}
