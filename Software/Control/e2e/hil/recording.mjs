/* global console */
/**
 * HIL-RECORDING: downloading recorded test data off the machine's SD card
 * (e2e/hil/behaviours.json):
 *
 *   HIL-RECORDING    REC-07 (a download with no data behind it fails cleanly,
 *                    with the firmware's reason), HIST-02 (Download is gated on
 *                    the link, and only the downloading row says so), REC-11 (a
 *                    reused test id), REC-12 (the counter at 999999: Run
 *                    refuses to name a seventh digit and sends nothing)
 *   HIL-RECORDING-2  REC-08 (downloads during a run are refused as SD_BUSY),
 *                    REC-09 (STOP or a link drop aborts a download; a retry
 *                    succeeds), REC-14 (failed gauge reads and repeated rows)
 *
 * Main (#344, #350, #345): runs start from the runner on Control and the
 * store files how they finished on any page; a NACK carries its reason
 * (protocol 4: [55 00 cmd reason]); the control port has no reset line, so a
 * link drop and Reconnect find the machine as it was. Each scenario reboots
 * the machine first (H.reboot): position 0, nothing left open on the card.
 *
 * The bench: a free-spinning NEMA17 (1 mm = 1 rev), a load cell reading about
 * -1.18 N at rest, an SD card, no operator. Every page is a fresh browser
 * profile, so its run names start at 000001 and overwrite whatever another
 * scenario left under that name on the card: names that must not exist on
 * the card are made unique (9xxxxx from the clock).
 *
 * Tricks, none of which needs a person:
 *   - run records seeded through the app's own DataStore (an 'error' run that
 *     never started, a bogus NOPE01);
 *   - the app's test counter (IndexedDB 'mad.testCounter') deleted, as in a
 *     browser profile that never ran a test (another computer, or cleared site
 *     data), or set to 999999 so no 6-digit name is left;
 *   - a data folder switched and switched back, its run record kept through
 *     the app's DataStore;
 *   - dropLink() severs the link mid-download; STOP is the status bar's.
 */
import { newSilPage, connectToSil, press, dropLink, chooseDataFolder, awaitResponding, waitPageTime, pageClock } from '../fixtures.mjs';
import {
  allStates,
  attemptDownload,
  awaitCompleted,
  awaitConnection,
  awaitRows,
  csvFacts,
  describeCsv,
  downloadDirect,
  f1,
  f3,
  installProbe,
  keepArtifact,
  makeBook,
  notesSince,
  pageNow,
  parts,
  rowHistory,
  rowStates,
  runningAt,
  secs,
  seedProfiles,
  seedRunRecords,
  testCounter,
} from './recording-lib.mjs';
import { lin, dwell, sampleProfile, selectProfiles, startRun as startOnControl, gotoRuns, logSince, tagged, motionOff } from './runs-ui.mjs';

const SAMPLE = sampleProfile('REC-S', { maxDisplacement: 50 });

/** Run `fn`, prefixing a throw with the step it happened in. */
async function step(name, fn) {
  try {
    return await fn();
  } catch (err) {
    throw new Error(`${name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}
const NOT_READY = 'Test data not ready';
const NO_DATA = 'The machine recorded no data for this run. The test most likely failed to start or stopped straight away.';

/** A run record as TestRunner writes it. */
const runRecord = (testName, status, motionName, moves) => ({
  id: `rec-${testName}-${Date.now()}`,
  testName,
  sampleProfileId: `s-${SAMPLE.serial}`,
  motionProfileId: `m-${motionName}`,
  sampleProfile: SAMPLE,
  motionProfile: { name: motionName, description: '', sets: [{ name: 'Set', executions: 1, moves }] },
  gcode: ['G90', 'G1 X2 F1', 'G1 X0 F1', 'G122'],
  startedAt: new Date().toISOString(),
  status,
});

/** Run `body`; a throw becomes a FAIL of each of `ids` still without a verdict, and the scenario goes on. */
async function guarded(book, ids, body) {
  try {
    await body();
  } catch (err) {
    for (const id of ids) book.fail(id, `stopped: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Start the selected run on Control; { name, t0 } once the worker logged it started (throws otherwise). */
async function startRun(page) {
  const r = await startOnControl(page);
  if (!r.started) throw new Error(`the run did not start: ${r.error ?? r.message}`);
  return { name: r.name, t0: r.t0 };
}

/** Pick the profiles on Control, start, and follow the run on Test runs. */
async function runOnControl(page, motion) {
  await selectProfiles(page, SAMPLE.serial, motion);
  const r = await startRun(page);
  await gotoRuns(page);
  return r;
}

/** Download `name` from History and expect it to work; returns the CSV facts (throws otherwise). */
async function downloadOk(page, H, name, artifact, timeoutMs = 120_000) {
  await gotoRuns(page);
  const r = await attemptDownload(page, H, name, { timeoutMs });
  if (!r.ok || !r.csv) throw new Error(`downloading ${name} failed: ${r.msg || 'no CSV saved'}`);
  keepArtifact(artifact, r.csv);
  return { r, facts: csvFacts(r.csv) };
}

/**
 * Download `name` from History, up to three tries; `errs` holds what the
 * failed tries said. A try that fails on one unanswered chunk ("response
 * timeout") is BUG-34: the worker gives up the whole download on the first
 * timed-out chunk.
 */
async function downloadRetried(page, H, name, artifact, timeoutMs) {
  const errs = [];
  for (let i = 0; i < 3; i += 1) {
    try {
      return { ...(await downloadOk(page, H, name, artifact, timeoutMs)), errs };
    } catch (err) {
      errs.push(err instanceof Error ? err.message : String(err));
    }
  }
  throw new Error(`three downloads of ${name} failed: ${errs.join(' | ')}`);
}

/** What a retry's earlier failed tries mean, for a FAIL note. */
const retryNote = (what, errs) =>
  `${what} failed ${errs.length} time(s) before one succeeded: ${errs.join(' | ')}` +
  (errs.some((e) => /response timeout/.test(e))
    ? ' — BUG-34: one unanswered WRITE_FILE_DOWNLOAD chunk ends the whole download (the worker does not retry a timed-out chunk)'
    : '');

/** The NACK reasons the worker logged for WRITE_FILE_DOWNLOAD since page time `t0`. */
async function downloadNacks(page, t0) {
  const es = tagged(await logSince(page, t0), 'proto', 'nack').filter((e) => String(e.msg ?? '').startsWith('WRITE_FILE_DOWNLOAD'));
  const reasons = {};
  for (const e of es) {
    const r = String(e.data?.reason ?? '(none)');
    reasons[r] = (reasons[r] ?? 0) + 1;
  }
  return { n: es.length, reasons };
}

// ── HIL-RECORDING ─────────────────────────────────────────────────────────

/** REC-07 and HIST-02: downloads that find nothing, the per-row Downloading state, and the link gate. */
async function noDataDownloads(H, page, book) {
  const errorName = `9${String(Math.floor(Date.now() / 1000) % 100000).padStart(5, '0')}`;
  const bogus = 'NOPE01';
  const moves = [lin(2, 1), lin(0, 1)];
  await seedRunRecords(page, [runRecord(errorName, 'error', 'REC-E', moves), runRecord(bogus, 'completed', 'REC-E', moves)]);
  await gotoRuns(page, { remount: true });
  await awaitRows(page, [errorName, bogus]);

  const p07 = parts();
  const h02 = parts();
  const cases = [
    [errorName, `the 'error' row ${errorName} (never started, no file on the card)`, bogus],
    [bogus, `the bogus name ${bogus} (a completed row whose file the card does not hold)`, errorName],
  ];
  for (const [name, kind, other] of cases) {
    const before = (await rowStates(page))[name];
    const r = await attemptDownload(page, H, name, { timeoutMs: 40_000, during: () => rowStates(page) });
    const reason = r.msg.replace(`Download of ${name} failed: `, '');
    const nacks = await downloadNacks(page, r.t0);
    p07.expect(
      !r.ok && reason === NOT_READY,
      `${name}: "${r.msg}"`,
      `${kind}: ${r.ok ? 'it DOWNLOADED' : `"${r.msg}"`} (expected "Download of ${name} failed: ${NOT_READY}")`,
    );
    const retries = r.log?.data?.nackRetries;
    p07.expect(
      r.ms >= 7500 && r.ms <= 15_000 && r.log?.tag === 'download-failed' && retries === 80,
      `${name}: after ${secs(r.ms)} and ${retries} NACK retries (${r.log?.data?.requests} requests)`,
      `${kind}: it ended after ${secs(r.ms)}, the worker logged ${r.log ? `${r.log.tag} with ${retries} NACK retries` : 'nothing'} ` +
        '(expected about 8-10 s: 80 first-chunk retries 100 ms apart)',
    );
    const reasons = Object.keys(nacks.reasons);
    p07.expect(
      nacks.n >= 80 && reasons.length === 1 && /SD_READ_FAILED|^36$|0x24/.test(reasons[0]),
      `${name}: every refusal was nack WRITE_FILE_DOWNLOAD(9) reason ${reasons[0]} (${nacks.n})`,
      `${kind}: the refusals' reasons ${JSON.stringify(nacks.reasons)} (want ${nacks.n >= 80 ? '' : '≥80, '}all SD_READ_FAILED 0x24)`,
    );
    p07.expect(
      r.progress.includes(`${name}: ${reason}`),
      `${name}: the progress line showed "${name}: ${reason}"`,
      `${kind}: the progress line never showed "${name}: ${reason}" (it showed ${JSON.stringify(r.progress)})`,
    );
    p07.expect(
      r.after?.dl === 'Download data' && r.after?.disabled === false && r.after?.badge === before?.badge,
      `${name}: the row still reads '${r.after?.badge}' with Download data enabled`,
      `${kind}: afterwards the row reads ${JSON.stringify(r.after)} (before ${JSON.stringify(before)})`,
    );
    p07.expect(
      r.csv === null && r.record?.status === before?.badge && !r.record?.dataFilePath,
      `${name}: no CSV saved, the record still '${r.record?.status}'`,
      `${kind}: the folder holds ${r.csv === null ? 'no CSV' : `a ${r.csv.length}-character CSV`} and the record reads ${JSON.stringify(r.record)}`,
    );
    const d = r.during;
    if (!d) {
      h02.bad(`the download of ${name} ended before anything was seen during it`);
    } else {
      h02.expect(
        d[name]?.dl === 'Downloading…' && d[name]?.disabled === true,
        `during ${name}'s download its row read 'Downloading…' (disabled)`,
        `during ${name}'s download its row read ${JSON.stringify(d[name])}`,
      );
      h02.expect(
        d[other]?.dl === 'Download data' && d[other]?.disabled === false,
        `${other} still read 'Download data' (enabled)`,
        `during ${name}'s download the other row ${other} read ${JSON.stringify(d[other])}`,
      );
    }
  }

  // New in #344: a download that succeeds with no samples. A single 0 ms
  // dwell (G90, G4 P0, G122) ends on the tick it starts; a profile with no
  // moves at all is refused in the runner (motionProfileProblems), so it can
  // no longer make the run.
  await seedProfiles(page, { samples: [SAMPLE], motions: [{ name: 'REC-DWELL0', moves: [dwell(0)] }] });
  const e = await runOnControl(page, 'REC-DWELL0');
  await awaitCompleted(page, e.name, e.t0, 15_000);
  const notesBase = await pageNow(page);
  const r = await attemptDownload(page, H, e.name, { timeoutMs: 40_000 });
  const rows = r.csv ? r.csv.trim().split('\n').length - 1 : 0;
  const after = (await rowStates(page))[e.name];
  const errText = await page.locator('tbody tr', { has: page.locator('td:first-child', { hasText: new RegExp(`^${e.name}$`) }) })
    .getByTestId('run-error').textContent().catch(() => '');
  const toasts = (await notesSince(page, notesBase)).map((n) => n.msg.trim());
  if (r.ok && rows > 0) {
    p07.ok(`the 0 ms dwell program ${e.name} still recorded ${rows} rows (the 100 ms logging tail), so its download is ordinary data; ` +
      'the no-data path was not reached here (HIL-TEST-08 tries it on the short programs)');
  } else {
    p07.expect(
      after?.badge === 'error' && (errText ?? '').trim() === NO_DATA && toasts.includes(`Test ${e.name}: ${NO_DATA}`) &&
        r.progress.includes(`${e.name}: no data recorded`) && r.csv === null,
      `no data: ${e.name} → row 'error', run-error '${NO_DATA.slice(0, 40)}…', toast 'Test ${e.name}: …', '${e.name}: no data recorded', no CSV`,
      `a download with no samples (${e.name}): row ${JSON.stringify(after)}, run-error ${JSON.stringify(errText)}, toasts ${JSON.stringify(toasts)}, ` +
        `progress ${JSON.stringify(r.progress)}, CSV ${r.csv === null ? 'none' : 'SAVED'}`,
    );
  }
  p07.record(book, 'HIL-REC-07');

  // HIST-02: the link gate.
  await dropLink(page);
  await awaitConnection(page, 'disconnected');
  await waitPageTime(page, 300);
  const off = await rowStates(page);
  h02.expect(
    [errorName, bogus].every((n) => off[n]?.dl === 'Download data' && off[n]?.disabled === true),
    'disconnected: Download data disabled on both rows',
    `disconnected: the rows read ${JSON.stringify(off)}`,
  );
  await H.clickReconnect(page);
  await awaitResponding(page);
  await waitPageTime(page, 300);
  const on = await rowStates(page);
  h02.expect(
    [errorName, bogus].every((n) => on[n]?.dl === 'Download data' && on[n]?.disabled === false),
    'reconnected: enabled again',
    `reconnected: the rows read ${JSON.stringify(on)}`,
  );
  h02.record(book, 'HIL-HIST-02');
}

/**
 * REC-11: two browser profiles without the app's test counter (another
 * computer, or cleared site data) each name their first run 000001 in their
 * own folder. Does downloading the first one afterwards return its own data?
 */
async function reusedId(H, page, book) {
  // Folder A, in a profile that never ran a test.
  await step('folder A', () => chooseDataFolder(page));
  await testCounter(page, 'delete');
  await step('seeding A', () => seedProfiles(page, { samples: [SAMPLE], motions: [{ name: 'REC-A', moves: [lin(3, 1), lin(0, 1)] }] }));
  const a = await runOnControl(page, 'REC-A');
  await awaitCompleted(page, a.name, a.t0, 40_000);
  // A's recording as the card holds it now, through the device client (the
  // folder's record stays 'completed', not downloaded).
  const refA = await downloadDirect(page, a.name);
  if (!refA.ok) throw new Error(`run ${a.name} could not be read back right after it ran: ${refA.error}`);
  keepArtifact('HIL-RECORDING_rec11-A-before.csv', refA.csv);
  const factsA = csvFacts(refA.csv);
  const recordA = await step("reading A's record", () => page.evaluate(async (n) => {
    const { dataStore } = await import('/src/storage/DataStore.ts');
    return dataStore.getTestRun(n);
  }, a.name));
  if (!recordA) throw new Error(`HARNESS: run ${a.name} has no record in folder A`);

  // The same profile, a fresh folder: the counter carries on (the critic's correction).
  await step('a fresh folder', () => chooseDataFolder(page));
  const sameProfileNext = await step('nextTestName', () => page.evaluate(async () => {
    const { dataStore } = await import('/src/storage/DataStore.ts');
    if (!dataStore.connected) throw new Error('HARNESS: /src/storage/DataStore.ts is not the app instance');
    return dataStore.nextTestName();
  }));

  // Folder B in a profile with no counter: run B, a different program.
  await testCounter(page, 'delete');
  await step('folder B', () => chooseDataFolder(page));
  await step('seeding B', () => seedProfiles(page, { samples: [SAMPLE], motions: [{ name: 'REC-B', moves: [lin(5, 2), lin(0, 2)] }] }));
  const b = await runOnControl(page, 'REC-B');
  await awaitCompleted(page, b.name, b.t0, 40_000);
  const { facts: factsB, r: dlB } = await downloadOk(page, H, b.name, 'HIL-RECORDING_rec11-B.csv');

  // Back to folder A, as it was: its run record, through the app's DataStore.
  await step('back to folder A', () => chooseDataFolder(page));
  await step("re-seeding A's record", () => seedRunRecords(page, [recordA]));
  await gotoRuns(page, { remount: true });
  await awaitRows(page, [a.name]);
  const dlA = await attemptDownload(page, H, a.name, { timeoutMs: 60_000 });
  if (!dlA.ok || !dlA.csv) throw new Error(`downloading folder A's ${a.name} after run B failed: ${dlA.msg}`);
  keepArtifact('HIL-RECORDING_rec11-A-after.csv', dlA.csv);
  const factsA2 = csvFacts(dlA.csv);

  const context =
    `within one profile a fresh folder continues the sequence (next name ${sameProfileNext} after ${a.name}); ` +
    `a profile with no counter named its runs ${a.name} (folder A: +3 mm at 1 mm/s and back, ${describeCsv(factsA)}) ` +
    `and ${b.name} (folder B: +5 mm at 2 mm/s and back, ${describeCsv(factsB)})`;
  if (dlA.csv === refA.csv) {
    book.pass('HIL-REC-11', `folder A's ${a.name} still downloads its own recording (${describeCsv(factsA2)}); ${context}`);
  } else if (b.name !== a.name) {
    book.fail('HIL-REC-11', `the names differ but folder A's ${a.name} no longer downloads its own recording (${describeCsv(factsA2)}); ${context}`);
  } else {
    const sameAsB = dlA.csv === dlB.csv;
    book.fail(
      'HIL-REC-11',
      `BUG-23: the reused id overwrote the earlier recording, and nothing prevents or warns: downloading folder A's ${a.name} ` +
        `after run B returned ${sameAsB ? "run B's recording, byte for byte" : 'a different recording'} ` +
        `(${describeCsv(factsA2)}; A's own rose ${f3(factsA.spExcursionMm)} mm over ${f1(factsA.spanS)} s) and saved it ` +
        `as A's data, marked downloaded. /sd/test/<id>.bin is reopened 'wb' and nextTestName only knows its own profile and folder. ${context}`,
    );
  }
}

const NAMES_USED_UP =
  'Every test number up to 999999 has been used, and the machine stores a run under at most 6 characters, so a new test cannot be named.';

/**
 * REC-12: run names have at most 6 digits. With the folder's counter at
 * 999999, Run test refuses in the runner with the used-up sentence, creates
 * no run record and sends nothing to the machine.
 */
async function longName(H, page, book) {
  await testCounter(page, 'set', 999999);
  await seedProfiles(page, { samples: [SAMPLE], motions: [{ name: 'REC-L', moves: [lin(2, 1), lin(0.5, 1)] }] });
  await selectProfiles(page, SAMPLE.serial, 'REC-L');
  const before = await page.evaluate(async () => {
    const { dataStore } = await import('/src/storage/DataStore.ts');
    return (await dataStore.getTestRunIndex()).map((r) => r.testName);
  });
  const t0 = await pageNow(page);
  const started = await H.startRun(page);
  const got = await H.awaitRunName(page, started.prevRunName, { timeoutMs: 30_000 });
  await waitPageTime(page, 1500);
  const sent = tagged(await logSince(page, t0), 'proto', 'tx')
    .map((e) => String(e.msg))
    .filter((m) => /^WRITE_(TEST_|SAMPLE_PROFILE|MOTION_ENABLE|FILE_DOWNLOAD)/.test(m));
  const after = await page.evaluate(async () => {
    const { dataStore } = await import('/src/storage/DataStore.ts');
    return (await dataStore.getTestRunIndex()).map((r) => r.testName);
  });
  const added = after.filter((n) => !before.includes(n));
  const facts =
    `counter 999999: Run ${got.name ? `started run ${got.name} (${got.name.length} characters)` : `said '${got.message}'`}; ` +
    `frames sent ${JSON.stringify(sent)}; new run records ${JSON.stringify(added)}`;
  if (got.name === null && (got.message ?? '').includes(NAMES_USED_UP) && sent.length === 0 && added.length === 0) {
    book.pass('HIL-REC-12', facts);
  } else {
    book.fail('HIL-REC-12', `want the runner to say '${NAMES_USED_UP}', no run record and nothing sent: ${facts}`);
  }
  await testCounter(page, 'delete');
}

// ── HIL-RECORDING-2 ───────────────────────────────────────────────────────

/** Wait until the store reports the test running (polled at 1 Hz). */
async function awaitRunning(page, t0, timeoutMs = 8000) {
  const clock = await pageClock(page);
  for (;;) {
    const states = await allStates(page);
    if (states.some((s) => s.t >= t0 && s.testRunning === true)) return;
    if ((await clock.elapsed()) > timeoutMs) throw new Error('the machine never reported the test running');
    await waitPageTime(page, 100);
  }
}

/** Badges a row showed, in order, consecutive repeats dropped. */
async function badgeTrail(page, name) {
  const trail = [];
  for (const h of await rowHistory(page, name)) if (trail[trail.length - 1] !== h.badge) trail.push(h.badge);
  return trail;
}

async function busyDownloads(H, page, book, ctx) {
  const p08 = parts();
  const p09 = parts();
  ctx.p08 = p08;
  ctx.p09 = p09;
  await seedProfiles(page, {
    samples: [SAMPLE],
    motions: [
      { name: 'REC-OLD', moves: [lin(4, 1), dwell(6000), lin(0, 1)] },
      { name: 'REC-LONG', moves: [lin(12, 1), dwell(10_000), lin(0, 1)] },
    ],
  });
  // An older run, 14 s.
  const a = await runOnControl(page, 'REC-OLD');
  await awaitCompleted(page, a.name, a.t0, 50_000);
  // The long run, 34 s; both rows are pressed while it records.
  const b = await runOnControl(page, 'REC-LONG');
  await awaitRunning(page, b.t0);
  const runStart = await pageNow(page);
  for (const [name, which, status] of [
    [a.name, `the older run ${a.name}`, 'completed'],
    [b.name, `the running test's own row ${b.name}`, 'running'],
  ]) {
    const r = await attemptDownload(page, H, name, { timeoutMs: 30_000 });
    const endAt = r.t0 + r.ms;
    const running = await runningAt(page, endAt);
    const reason = r.msg.replace(`Download of ${name} failed: `, '');
    const nacks = await downloadNacks(page, r.t0);
    const reasons = Object.keys(nacks.reasons);
    p08.expect(
      !r.ok && reason === NOT_READY && running === true && r.log?.data?.nackRetries === 80,
      `${which}, pressed ${secs(r.t0 - runStart)} into the run: refused, ${r.log?.data?.nackRetries} NACK retries, then "${r.msg}" after ${secs(r.ms)} with the test still running`,
      `${which}: ${r.ok ? 'it DOWNLOADED during the run' : `"${r.msg}" after ${secs(r.ms)}`} (test running then: ${running}; ` +
        `worker: ${r.log ? `${r.log.tag}, ${r.log.data?.nackRetries} NACK retries` : 'nothing logged'})`,
    );
    p08.expect(
      nacks.n >= 80 && reasons.length === 1 && /SD_BUSY|^37$|0x25/.test(reasons[0]),
      `${which}: every refusal was nack WRITE_FILE_DOWNLOAD(9) reason ${reasons[0]} (${nacks.n}), not BUSY`,
      `${which}: the refusals' reasons ${JSON.stringify(nacks.reasons)} (want all SD_BUSY 0x25)`,
    );
    p08.expect(
      r.csv === null && r.record?.status === status && r.after?.badge === status && r.after?.dl === 'Download data',
      `no CSV saved, the row still '${status}'`,
      `${which}: the folder holds ${r.csv === null ? 'no CSV' : `a ${r.csv.length}-character CSV`}, the record ` +
        `${JSON.stringify(r.record)}, the row ${JSON.stringify(r.after)} (expected '${status}', not downloaded)`,
    );
  }
  await awaitCompleted(page, b.name, b.t0, 70_000);
  const trail = await badgeTrail(page, b.name);
  const downloadedEarly = (await rowHistory(page, b.name)).some((h) => h.downloaded && h.badge !== 'completed');
  p08.expect(
    !downloadedEarly && trail[trail.length - 1] === 'completed',
    `the running row went ${trail.join(' → ')}`,
    `the running row went ${trail.join(' → ')}${downloadedEarly ? ', downloaded before it completed' : ''} (it must never read downloaded before the run completed)`,
  );
  ctx.a = a;
  ctx.b = b;

  // REC-09: STOP during the older run's download (the first after the run).
  const a2 = await attemptDownload(page, H, a.name, {
    timeoutMs: 40_000,
    interruptAtKb: 30,
    interrupt: () => press(page.getByTestId('estop'), { timeout: 5000 }),
  });
  p08.expect(
    a2.kbAtInterrupt !== null,
    `after the run ${a.name}'s download streamed at once (${a2.kbAtInterrupt} KB in ${secs(a2.interruptAt - a2.t0)})`,
    `after the run ${a.name}'s download never streamed 30 KB (${a2.ok ? 'it finished first' : `"${a2.msg}"`})`,
  );
  const stopReason = a2.msg.replace(`Download of ${a.name} failed: `, '');
  p09.expect(
    a2.kbAtInterrupt !== null && !a2.ok && /^aborted(:| by) emergency stop$/.test(stopReason) && a2.ms - (a2.interruptAt - a2.t0) < 2000,
    `STOP at ${a2.kbAtInterrupt} KB into ${a.name}: "${a2.msg}" ${Math.round(a2.ms - (a2.interruptAt - a2.t0))} ms later`,
    `STOP${a2.kbAtInterrupt === null ? ' (never pressed: no 30 KB)' : ` at ${a2.kbAtInterrupt} KB`}: ` +
      `${a2.ok ? 'the download FINISHED' : `"${a2.msg}" ${Math.round(a2.ms - ((a2.interruptAt ?? a2.t0) - a2.t0))} ms later`} ` +
      "(expected 'Download of X failed: aborted by emergency stop')",
  );
  p09.expect(
    a2.csv === null && a2.record?.status === 'completed' && a2.after?.badge === 'completed' && a2.after?.dl === 'Download data' && a2.after?.disabled === false,
    'the row stayed completed and downloadable, no CSV',
    `after STOP the row reads ${JSON.stringify(a2.after)}, record ${JSON.stringify(a2.record)}, CSV ${a2.csv === null ? 'none' : 'SAVED'}`,
  );
  p09.expect(
    a2.progress.some((x) => x === `${a.name}: ${stopReason}`),
    'the progress line showed it',
    `the progress line never showed the abort (${JSON.stringify(a2.progress)})`,
  );
  const ra = await downloadRetried(page, H, a.name, 'HIL-RECORDING-2_old.csv', 60_000);
  const fa = ra.facts;
  ctx.csvA = fa;
  p09.expect(ra.errs.length === 0, 'the first retry after STOP succeeded', retryNote('the retry after STOP', ra.errs));
  const aWhole = fa.n > 13_000 && fa.monotonic && fa.firstS < 0.1 && Math.abs(fa.spExcursionMm - 4) < 0.2;
  p09.expect(aWhole, `the retry after STOP succeeded: ${describeCsv(fa)}`, `the retry after STOP saved ${describeCsv(fa)} (expected ~14 s, +4 mm, time increasing)`);
  p08.expect(aWhole, `${a.name} downloaded after the run (${fa.n} rows)`, `${a.name} after the run: ${describeCsv(fa)}`);

  // REC-09: the link drops during the long run's download.
  const b2 = await attemptDownload(page, H, b.name, { timeoutMs: 40_000, interruptAtKb: 30, interrupt: () => dropLink(page) });
  const dropLag = b2.interruptAt === null ? NaN : b2.ms - (b2.interruptAt - b2.t0);
  p09.expect(
    b2.kbAtInterrupt !== null && !b2.ok && !b2.timedOut && dropLag < 12_000,
    `link dropped at ${b2.kbAtInterrupt} KB into ${b.name}: "${b2.msg}" ${Math.round(dropLag)} ms later`,
    `link drop${b2.kbAtInterrupt === null ? ' (never made: no 30 KB)' : ` at ${b2.kbAtInterrupt} KB`}: ` +
      `${b2.ok ? 'the download FINISHED' : `"${b2.msg}"`} (expected an error toast)`,
  );
  await awaitConnection(page, 'disconnected');
  const offRows = (await rowStates(page))[b.name];
  p09.expect(
    b2.csv === null && b2.record?.status === 'completed' && offRows?.badge === 'completed' && offRows?.dl === 'Download data',
    'the row stayed completed, not downloaded, no CSV',
    `after the drop the row reads ${JSON.stringify(offRows)}, record ${JSON.stringify(b2.record)}, CSV ${b2.csv === null ? 'none' : 'SAVED'}`,
  );
  await H.clickReconnect(page);
  await awaitResponding(page);
  const rb = await downloadRetried(page, H, b.name, 'HIL-RECORDING-2_long.csv', 120_000);
  const fb = rb.facts;
  ctx.csvB = fb;
  p09.expect(rb.errs.length === 0, 'the first retry after reconnecting succeeded', retryNote('the retry after reconnecting', rb.errs));
  const bWhole = fb.n > 33_000 && fb.monotonic && fb.firstS < 0.1 && Math.abs(fb.spExcursionMm - 12) < 0.3;
  p09.expect(bWhole, `the retry after reconnecting succeeded: ${describeCsv(fb)}`, `the retry after reconnecting saved ${describeCsv(fb)} (expected ~34 s, +12 mm)`);
  p08.expect(bWhole, `${b.name} downloaded after the run (${fb.n} rows)`, `${b.name} after the run: ${describeCsv(fb)}`);
  const recordedAll = fb.maxGapMs <= 50 && fb.n >= 0.97 * fb.spanS * 1000;
  const dropped = (await notesSince(page, b.t0)).filter((n) => /samples (are being|were) dropped/.test(n.msg));
  p08.expect(
    recordedAll && dropped.length === 0,
    `the refused downloads did not disturb the recording (largest gap ${f1(fb.maxGapMs)} ms)`,
    `the long run's recording has gaps: largest ${f1(fb.maxGapMs)} ms, ${fb.n} rows over ${f1(fb.spanS)} s; ${dropped.map((n) => n.msg).join('; ')}`,
  );
  p08.record(book, 'HIL-REC-08');
  p09.record(book, 'HIL-REC-09');
}

/** REC-14: rows recorded on a failed gauge read repeat the previous force at a read-timeout gap. */
function gaugeRows(book, ctx) {
  const runs = [
    ['older', ctx.csvA],
    ['long', ctx.csvB],
  ].filter(([, c]) => c && c.n > 0);
  if (runs.length === 0) {
    book.fail('HIL-REC-14', 'no recording was downloaded to scan');
    return;
  }
  const repeats = runs.flatMap(([label, c]) => c.gaps.filter((g) => g.repeatsForce).map((g) => `${label} row ${g.i} at ${f3(g.tS)} s after a ${f1(g.dtMs)} ms gap`));
  const scanned = runs
    .map(([label, c]) => `${label}: ${c.n} rows, largest gap ${f1(c.maxGapMs)} ms, ${c.gaps.length} gaps of 5 ms or more, ` +
      `${f1(c.dupPct)}% of rows repeat the previous force (longest run ${c.longestDup}, ${c.distinctForces} distinct values: ADC noise at 1 mN)`)
    .join('; ');
  if (repeats.length) {
    book.fail('HIL-REC-14', `rows repeat the previous force after a read-timeout gap: ${repeats.slice(0, 5).join(', ')}; ${scanned}`);
    return;
  }
  book.blocked(
    'HIL-REC-14',
    'glitch the force-gauge UART (the ADS122U04 reply line to the P2) for 20-40 ms with a relay or a tap during a test ' +
      'of 2.5 s or more, then Download data and scan force_mN — expected: no row repeats the previous force at a ' +
      `20 ms read-timeout gap. No gauge read failed on this bench (${scanned}), so the claim was not exercised. ` +
      'Code reading predicts FAIL: dev_forceGauge increments its sample index whether or not the read succeeded, ' +
      'app_monitor records a row on every index change, and IO_ADS122U04 converts the value even when the 3-byte read timed out',
  );
}

/** One scenario's page: connected, the machine rebooted, a fresh folder, the probe in. */
async function session(H) {
  const s = await newSilPage();
  await connectToSil(s.page);
  await H.reboot(s.page);
  await chooseDataFolder(s.page);
  await awaitResponding(s.page);
  await installProbe(s.page);
  return s;
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  return [
    {
      id: 'HIL-RECORDING',
      name: 'Downloads with no data fail cleanly; Download needs the link; a reused or over-long test id',
      async run() {
        const v = H.verdicts('HIL-RECORDING');
        const book = makeBook(v, ['HIL-REC-07', 'HIL-HIST-02', 'HIL-REC-11', 'HIL-REC-12']);
        let s = null;
        let crash = null;
        try {
          s = await session(H);
          const { page } = s;
          await guarded(book, ['HIL-REC-07', 'HIL-HIST-02'], () => noDataDownloads(H, page, book));
          await guarded(book, ['HIL-REC-11'], () => reusedId(H, page, book));
          await motionOff(page);
          await guarded(book, ['HIL-REC-12'], () => longName(H, page, book));
          if (s.errors.length) console.log(`    page errors: ${s.errors.join(' | ')}`);
        } catch (err) {
          crash = err;
          console.log(`    scenario stopped: ${err.message}`);
        } finally {
          if (s) {
            await motionOff(s.page);
            await s.browser.close().catch(() => {});
          }
        }
        book.finish(crash);
        if (crash) throw crash;
        v.settle();
      },
    },
    {
      id: 'HIL-RECORDING-2',
      name: 'Downloads during a run are refused as SD_BUSY; STOP and a link drop abort a download and a retry succeeds; gauge rows',
      async run() {
        const v = H.verdicts('HIL-RECORDING-2');
        const book = makeBook(v, ['HIL-REC-08', 'HIL-REC-09', 'HIL-REC-14']);
        const ctx = {};
        let s = null;
        let crash = null;
        try {
          s = await session(H);
          const { page } = s;
          try {
            await busyDownloads(H, page, book, ctx);
          } catch (err) {
            const why = `stopped: ${err instanceof Error ? err.message : String(err)}`;
            for (const [id, p] of [['HIL-REC-08', ctx.p08], ['HIL-REC-09', ctx.p09]]) {
              if (p) {
                p.bad(why);
                p.record(book, id);
              } else book.fail(id, why);
            }
          }
          gaugeRows(book, ctx);
          if (s.errors.length) console.log(`    page errors: ${s.errors.join(' | ')}`);
        } catch (err) {
          crash = err;
          console.log(`    scenario stopped: ${err.message}`);
        } finally {
          if (s) {
            await motionOff(s.page);
            await s.browser.close().catch(() => {});
          }
        }
        book.finish(crash);
        if (crash) throw crash;
        v.settle();
      },
    },
  ];
}
