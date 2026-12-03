/**
 * HIL-TEST-ABORT: stopping a test on the real machine (e2e/hil/behaviours.json:
 * HIL-SAFE-18..22 and HIL-TEST-07).
 *
 *   HIL-TEST-ABORT    Run test with motion off turns motion on by itself
 *                     (SAFE-21); STOP during the running 25 mm test (SAFE-18);
 *                     that aborted run's History badge and export against a run
 *                     that completed normally (TEST-07).
 *   HIL-TEST-ABORT-2  Control's Disable while the program uploads (SAFE-20); a
 *                     start the app refuses leaves motion as it was (SAFE-22).
 *   HIL-TEST-ABORT-3  STOP while the program uploads, then a normal run
 *                     (SAFE-19).
 *
 * Main (#344): the runner is on Control, beside the motion button and the
 * badges, and the store decides when a run has finished on whatever page is
 * open (src/domain/runTracking.ts: a running → idle edge, or an accepted run
 * never seen running for 3 s), so a run's History row is read on #/runs
 * once it has settled. Every run here starts from the runner on Control.
 *
 * The control port has no reset line, so a connect no longer reboots the P2.
 * Each scenario reboots it first (H.reboot, the reboot command with the boot
 * fingerprint) for a fresh machine: motion off, position 0, and no program
 * file left open by an earlier scenario (BUG-2). ABORT-2 and ABORT-3 leave
 * that file open on purpose and reboot again in a finally; if the protocol
 * cog has hung (BUG-1) the reboot falls back to J1, so they may open it.
 *
 * The bench: a free-spinning motor (1 mm = 1 rev), no endstops or specimen.
 * Every move here stays within 25 mm of where the scenario started, at 10 mm/s
 * or less, and each scenario ends with STOP in a finally.
 */
/* global window, document, console, URL */
import { Buffer } from 'node:buffer';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  newSilPage,
  connectToSil,
  chooseDataFolder,
  press,
  readAppLog,
  markAppLog,
  pageClock,
  waitPageTime,
  APP_URL,
  DEVICE_WAIT_MS,
} from '../fixtures.mjs';
import {
  lin,
  dwell,
  sampleProfile,
  tagged,
  txOf,
  runnerPanel,
  runnerMessage,
  selectProfiles,
  startRunNow,
  rowOf,
  rowStatus,
  rowDownloaded,
  gotoControl,
  safeStop,
  verdictBook,
  BenchFault,
  BENCH_MOTOR,
  BENCH_MOTOR_FIX,
  clearBenchStall,
} from './safety-probe.mjs';

const ARTIFACTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'artifacts');

// ── Profiles (main's format: absolute Sample positions; Zero length first) ──

const SAMPLE = sampleProfile('Abort-Sample');
const SAMPLE_ID = `s-${SAMPLE.serial}`;

const PROFILES = {
  // The behaviours' running test: 25 mm at 3 mm/s, 8.3 s.
  long: { name: 'Abort-Long', moves: [lin(25, 3)] },
  // A normal run, back where it started: 2.5 s + 0.5 s + 1 s (>= 2.5 s, BUG-1).
  short: { name: 'Abort-Short', moves: [lin(5, 2), dwell(500), lin(0, 5)] },
  // 300 executions of 16 moves (4800 G1, ~150 TEST_MOVE batches): seconds of
  // 'Starting…'. Run, it would dither 0.5 mm about where it started.
  big: {
    name: 'Abort-Big',
    sets: [{ name: 'Big', executions: 300, moves: Array.from({ length: 8 }, () => [lin(0.5, 10), lin(0, 10)]).flat() }],
  },
  // Past the codec's F range (4194.303 mm/s, src/domain/gcode.ts MOVE_FIELD_RANGE):
  // the worker refuses it before any of it reaches the wire. The runner's
  // limit check asks first (machine-velocity): Run anyway.
  refused: { name: 'Abort-Refused', moves: [lin(1, 5000)] },
};
const motionId = (p) => `m-${p.name}`;

// ── Page helpers ──

/** The machine state the Control badges render, straight from the store. */
async function machineState(page) {
  return page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const s = useStore.getState().machineState;
    return s ? { motionEnabled: Boolean(s.motionEnabled), testRunning: Boolean(s.testRunning), faulted: s.faultedReason } : null;
  });
}

/** Poll `probe` on the page's clock until it returns something truthy. */
async function until(page, what, probe, { timeoutMs = DEVICE_WAIT_MS, pollMs = 100 } = {}) {
  const clock = await pageClock(page);
  for (;;) {
    const got = await probe();
    if (got) return got;
    if ((await clock.elapsed()) >= timeoutMs) throw new Error(`${what}: not within ${timeoutMs} ms`);
    await waitPageTime(page, pollMs);
  }
}

/** The live buffer's clock (s), from the module the app pushes samples into. */
async function liveClock(page) {
  return page.evaluate(async () => {
    const lb = await import('/src/store/liveBuffer.ts');
    // Read in one turn: the same instance as the app's has the hook's newest sample.
    const mine = lb.latestLiveSample()?.t;
    const apps = globalThis.__madLive?.latest()?.t;
    if (mine !== apps) throw new Error(`HARNESS: /src/store/liveBuffer.ts is not the app's instance (${mine} vs ${apps})`);
    return lb.liveClockSeconds();
  });
}

/** Every live sample since `sinceS` (live clock), full precision: { t (s), p (mm) }. */
async function livePositions(page, sinceS) {
  return page.evaluate(async (since) => {
    const lb = await import('/src/store/liveBuffer.ts');
    return lb.liveSamplesSince(since).map((s) => ({ t: s.t, p: s.machinePosition }));
  }, sinceS);
}

/** The newest live position (mm). */
async function livePosition(page) {
  return page.evaluate(() => globalThis.__madLive?.latest()?.machinePosition ?? null);
}

/** Drop a marker in the app's log; returns a reader of the entries after it. */
async function logMark(page, label) {
  const tag = `${label} @${Date.now()}`;
  await markAppLog(page, tag);
  return async () => {
    const entries = (await readAppLog(page))?.entries ?? [];
    const i = entries.findIndex((e) => e.cat === 'app' && e.tag === 'mark' && e.msg === tag);
    if (i < 0) throw new Error(`HARNESS: the app log no longer holds the marker "${tag}"`);
    return entries.slice(i + 1);
  };
}

const firmwareSaid = (entries) => tagged(entries, 'proto', 'notification').map((e) => e.msg);
const ms = (x) => `${Math.round(x)} ms`;
const mm = (x) => (Number.isFinite(x) ? `${x.toFixed(3)} mm` : String(x));

/** The first SERVO_STALL the store logged among `entries` (a run's own log since its marker). */
const stallIn = (entries) => tagged(entries, 'store', 'machine-state').find((e) => e.data?.faulted === 'SERVO_STALL') ?? null;

/**
 * A run the bench motor cut short: say where, clear the stall the way the
 * operator does, and let the store file the run (an accepted run idle 3 s
 * counts as finished) before the next try. Returns the line for the note.
 */
async function recoverFromStall(page, read, name, p0) {
  const es = await read();
  const stall = stallIn(es);
  const run = txOf(es, 'WRITE_TEST_RUN')[0];
  const at = await livePosition(page);
  const cleared = await clearBenchStall(page);
  await runnerPanel(page).getByText(`Test ${name} finished.`).waitFor({ timeout: 8000 }).catch(() => {});
  await gotoControl(page);
  return `run ${name}: SERVO_STALL ${run && stall ? `${ms(stall.t - run.t)} after TEST_RUN` : ''} at ${mm((at ?? NaN) - (p0 ?? NaN))} from its start ` +
    `(firmware ${JSON.stringify(firmwareSaid(es))}; ${cleared})`;
}

const runButton = (page) => page.getByTestId('run-test');

/** Press Run test (Run anyway if the limit check asks); the run's name, once the worker logs its program. */
async function startRun(page, read) {
  const { asked } = await startRunNow(page);
  const name = await until(page, 'the run program being logged (test-program)', async () =>
    tagged(await read(), 'proto', 'test-program')[0]?.msg ?? null);
  return { name, asked };
}

/**
 * Wait until the upload of `read`'s run is under way: `batches` TEST_MOVE
 * frames out after the open, and not finished. A finished upload throws: the
 * step this guards needs to land inside it.
 */
async function awaitUploading(page, read, batches = 6) {
  return until(page, `${batches} program batches going out`, async () => {
    const es = await read();
    if (tagged(es, 'proto', 'test-uploaded').length) {
      throw new Error('HARNESS: the upload finished before the step could land in it (make the program larger)');
    }
    // The first TEST_MOVE is the file open; the batches follow it.
    return txOf(es, 'WRITE_TEST_MOVE').length > batches ? es : null;
  }, { timeoutMs: 15_000, pollMs: 50 });
}

/** Whether a started run really ran: what the worker, the firmware and the machine said. */
async function didItRun(page, read, name, p0) {
  const es = await read();
  const st = await machineState(page);
  const acked = tagged(es, 'proto', 'test-started').length > 0;
  const ran = tagged(es, 'store', 'machine-state').some((e) => e.data?.testRunning === true);
  const p = await livePosition(page);
  const notes = firmwareSaid(es);
  const row = await rowStatus(page, name);
  await gotoControl(page);
  return {
    acked,
    ran,
    notes,
    row,
    moved: p !== null && p0 !== null ? p - p0 : NaN,
    text:
      `TEST_RUN ${acked ? 'ACKed' : 'not ACKed'}, 'Test: running' ${ran ? 'seen' : 'never seen'}, firmware notifications ` +
      `${JSON.stringify(notes)}, machine now ${JSON.stringify(st)}, row '${row}'`,
  };
}

/** Press STOP; the live-buffer time (s) of the click. */
async function pressStop(page) {
  await page.evaluate(async () => {
    const lb = await import('/src/store/liveBuffer.ts');
    window.__abortStopAt = null;
    document.querySelector('[data-testid="estop"]')?.addEventListener(
      'click',
      () => {
        window.__abortStopAt = lb.liveClockSeconds();
      },
      { capture: true, once: true },
    );
  });
  await press(page.getByTestId('estop'));
  return page.evaluate(() => window.__abortStopAt);
}

/** STOP if a test is running, and wait for the machine to say it is idle. */
async function ensureIdle(page) {
  const st = await machineState(page);
  if (st?.testRunning) await pressStop(page);
  await until(page, 'the machine reporting no test running', async () => {
    const s = await machineState(page);
    return s && !s.testRunning ? s : null;
  }, { timeoutMs: 5000 });
}

/** Download a run's recording from the SD card (on #/runs); its CSV text (also kept in e2e/artifacts). */
async function downloadRun(page, scenario, name, timeoutMs) {
  await page.goto(`${APP_URL}#/runs`);
  const row = rowOf(page, name);
  await press(row.getByRole('button', { name: /Download data/i }));
  await row.locator('.badge.downloaded').waitFor({ timeout: timeoutMs });
  const csv = await page.evaluate(async (n) => {
    const { dataStore } = await import('/src/storage/DataStore.ts');
    return dataStore.readTestCsv(n);
  }, name);
  if (csv) {
    mkdirSync(ARTIFACTS, { recursive: true });
    writeFileSync(join(ARTIFACTS, `${scenario}_${name}.csv`), csv);
  }
  return csv;
}

/** Press a downloaded row's Export CSV (on #/runs); the file's '# Status:' and '# Downloaded:' lines. */
async function exportStatusLines(page, name) {
  if (new URL(page.url()).hash !== '#/runs') await page.goto(`${APP_URL}#/runs`);
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15_000 }),
    press(rowOf(page, name).getByRole('button', { name: 'Export CSV' })),
  ]);
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8');
  const line = (prefix) => text.split('\n').find((l) => l.startsWith(prefix))?.trim() ?? `(no ${prefix} line)`;
  return { status: line('# Status:'), downloaded: line('# Downloaded:') };
}

/**
 * What a recording says about its end: rows, the span it moved, and how long
 * it ran on after the setpoint last changed (the firmware freezes the setpoint
 * when motion goes off, then keeps logging for its tail before it closes the
 * file: app_monitor.c, APP_MONITOR_STOP_LOGGING_TAIL_MS).
 */
function recordingFacts(csv) {
  const lines = (csv ?? '').trim().split('\n');
  const head = (lines[0] ?? '').split(',');
  const ti = head.indexOf('time_us');
  const pi = head.indexOf('position_nm');
  const si = head.indexOf('setpoint_nm');
  const rows = lines.slice(1).map((l) => l.split(',').map(Number)).filter((r) => Number.isFinite(r[ti]));
  if (ti < 0 || pi < 0 || si < 0 || rows.length < 2) return { rows: rows.length, header: lines[0] ?? '' };
  let lastSet = rows[0][ti];
  let lastMove = rows[0][ti];
  for (let k = 1; k < rows.length; k += 1) {
    if (Math.abs(rows[k][si] - rows[k - 1][si]) > 1000) lastSet = rows[k][ti];
    if (Math.abs(rows[k][pi] - rows[rows.length - 1][pi]) > 5000) lastMove = rows[k][ti];
  }
  const end = rows[rows.length - 1][ti];
  const pos = rows.map((r) => r[pi] / 1e6);
  return {
    rows: rows.length,
    durS: (end - rows[0][ti]) / 1e6,
    spanMm: Math.max(...pos) - Math.min(...pos),
    tailAfterSetpointMs: (end - lastSet) / 1000,
    tailAfterMotionMs: (end - lastMove) / 1000,
  };
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : NaN;
};

/** Collects a check's sub-claims: facts for the note, problems for the failure. */
function claims() {
  const facts = [];
  const problems = [];
  return {
    fact: (s) => facts.push(s),
    expect(cond, problem, fact) {
      if (cond) {
        if (fact) facts.push(fact);
      } else {
        problems.push(problem);
      }
    },
    /** Whether every sub-claim so far held. */
    ok: () => problems.length === 0,
    /** The facts so far, joined. */
    text: () => facts.join('; '),
    /** Throw with every problem (and the facts) if any; else the facts, as the PASS note. */
    verdict() {
      if (problems.length) throw new Error(`${problems.join('; ')} [${facts.join('; ')}]`);
      return facts.join('; ');
    },
  };
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  /**
   * Run `body(page, check)`; every id in `ids` ends with exactly one verdict.
   * `rebootAfter`: reboot in the finally, so a program file this scenario left
   * open (BUG-2) or a hung protocol cog (BUG-1) does not reach the next one.
   */
  async function scenario(id, ids, body, { rebootAfter = false } = {}) {
    const b = verdictBook(H, id, ids);
    const { browser, page, errors } = await newSilPage();
    let stopped = null;
    let rebootNote = null;
    try {
      await body(page, b.check);
      if (errors.length) throw new Error(`page errors: ${errors.join('; ')}`);
    } catch (err) {
      stopped = err;
    } finally {
      await safeStop(page);
      if (rebootAfter) {
        try {
          const r = await H.reboot(page);
          rebootNote = `rebooted after (${r.used}${r.notes.length ? `; ${r.notes.join('; ')}` : ''})`;
        } catch (err) {
          rebootNote = `the reboot after failed: ${err.message}`;
        }
        console.log(`    ${id}: ${rebootNote}`);
      }
      await browser.close();
    }
    b.close(stopped);
  }

  /** Connected, rebooted (a fresh machine), a fresh data folder, the profiles seeded, Zero length, on Control. */
  async function setUp(page, profiles) {
    await connectToSil(page);
    const r = await H.reboot(page);
    console.log(
      `    fresh machine: rebooted (${r.used}, ${Math.round(r.ms)} ms; motion ${r.state?.motionEnabled ? 'on' : 'off'}, position ${Number(r.position).toFixed(3)} mm)`,
    );
    await chooseDataFolder(page);
    for (const motion of profiles) {
      await H.seedProfiles(page, { sample: SAMPLE, motion });
    }
    await gotoControl(page);
    await press(page.getByRole('button', { name: 'Zero length' }));
    await H.awaitReadoutNear(page, 'Sample Position', 0, { eps: 0.05 });
  }

  return [
    {
      id: 'HIL-TEST-ABORT',
      name: 'Run test turns motion on; STOP mid-run aborts the test; the aborted run against a completed one',
      async run() {
        await scenario(this.id, ['HIL-SAFE-21', 'HIL-SAFE-18', 'HIL-TEST-07'], async (page, check) => {
          await setUp(page, [PROFILES.long, PROFILES.short]);
          const run = { running: false };

          await check('HIL-SAFE-21', async () => {
            const c = claims();
            // The bench motor loses steps now and then: a run it stalls is retried
            // (up to 3 runs), then the check is BLOCKED on the bench.
            let moved = null;
            for (let attempt = 1; ; attempt += 1) {
              await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
              await selectProfiles(page, SAMPLE_ID, motionId(PROFILES.long));
              const before = await machineState(page);
              if (before?.motionEnabled !== false) throw new Error(`precondition: motion is not off before Run (${JSON.stringify(before)})`);
              run.read = await logMark(page, `HIL-TEST-ABORT SAFE-21 run (try ${attempt})`);
              run.startLive = await liveClock(page);
              run.p0 = await livePosition(page);
              const started = await startRun(page, run.read);
              run.name = started.name;
              if (started.asked && attempt === 1) c.fact(`the limit check asked (${started.asked.join(', ')}): Run anyway`);
              await runnerPanel(page).getByText(`Test ${run.name} started.`).waitFor({ timeout: DEVICE_WAIT_MS });
              // 'Test running…' once the 1 Hz state poll sees the test, then 1.5 mm of travel;
              // a bench stall ends either wait.
              const seen = await until(page, "'Test running…' (or a stall)", async () => {
                if (stallIn(await run.read())) return 'stalled';
                return ((await runButton(page).textContent()) ?? '').includes('Test running…') ? 'running' : null;
              }, { timeoutMs: DEVICE_WAIT_MS });
              if (seen === 'running') {
                run.running = true;
                moved = await until(page, 'the carriage moving 1.5 mm', async () => {
                  if (stallIn(await run.read())) return 'stalled';
                  const p = await livePosition(page);
                  return p !== null && p - run.p0 > 1.5 ? p - run.p0 : null;
                }, { timeoutMs: 10_000 }).catch(() => null);
              }
              if (!stallIn(await run.read())) break;
              run.running = false;
              moved = null;
              const what = await recoverFromStall(page, run.read, run.name, run.p0);
              run.stalls = [...(run.stalls ?? []), what];
              console.log(`    · SAFE-21 try ${attempt}: ${what}`);
              if (attempt >= 3) {
                run.benchBlocked = true;
                const es = await run.read();
                const order = ['WRITE_MOTION_ENABLE', 'WRITE_SAMPLE_PROFILE', 'WRITE_TEST_MOVE', 'WRITE_TEST_RUN'].map((n) => [n, txOf(es, n)[0]]);
                throw new BenchFault(
                  `${BENCH_MOTOR}: ${run.stalls.join('; ')}. With no Enable press the last try sent ` +
                    `${order.map(([n, e]) => (e ? n : `no ${n}`)).join(' → ')}. ` +
                    `${BENCH_MOTOR_FIX} — expected then: 'Motion: enabled', 'Test: running' and the carriage moving with no Enable press`,
                );
              }
            }
            if (run.stalls) c.fact(`after ${run.stalls.length} run(s) the bench motor stalled (${run.stalls.join('; ')})`);
            c.fact("Control showed 'Motion: disabled' before Run");
            // The machine state is polled once a second: wait up to 2.5 s (two
            // polls) for a state frame that reports the run, rather than judging
            // the one read that may predate it.
            const st = await until(page, 'a state frame with motion on and a test running', async () => {
              const s = await machineState(page);
              return s?.motionEnabled === true && s?.testRunning === true ? s : null;
            }, { timeoutMs: 2500 }).catch(() => machineState(page));
            const es = await run.read();
            c.expect(
              st?.motionEnabled === true && st?.testRunning === true,
              `the machine did not report motion on and a test running (${JSON.stringify(st)})`,
              "the machine reports 'Motion: enabled', 'Test: running'",
            );
            c.expect(moved !== null, 'the carriage did not move 1.5 mm within 10 s of the test running', moved !== null ? `moved ${mm(moved)} with no Enable press` : '');
            const presses = tagged(es, 'store', 'motion-enable');
            c.expect(presses.length === 0, `motion was set from the store during the run (${JSON.stringify(presses.map((e) => e.data))})`);
            const order = ['WRITE_MOTION_ENABLE', 'WRITE_SAMPLE_PROFILE', 'WRITE_TEST_MOVE', 'WRITE_TEST_RUN'].map((n) => [n, txOf(es, n)[0]]);
            const missing = order.filter(([, e]) => !e).map(([n]) => n);
            c.expect(missing.length === 0, `frames not sent: ${missing.join(', ')}`);
            if (!missing.length) {
              const t0 = order[0][1].t;
              const sorted = order.every(([, e], i) => i === 0 || e.t >= order[i - 1][1].t);
              const enableOp = tagged(es, 'proto', 'op-start').find((e) => e.data?.op === order[0][1].data?.op)?.msg;
              c.expect(
                sorted && enableOp === 'setMotionEnabled',
                `frame order ${order.map(([n, e]) => `${n}@+${ms(e.t - t0)}`).join(' → ')} (enable op ${enableOp})`,
                `frames: ${order.map(([n, e]) => `${n}@+${ms(e.t - t0)}`).join(' → ')}`,
              );
            }
            c.fact('policy: Run test enables motion itself (startTestOnDevice.ts:44), though its comment (:41-43) says enabling is a separate dashboard step');
            return c.verdict();
          });

          await check('HIL-SAFE-18', async () => {
            if (!run.running && run.name && !run.benchBlocked) {
              await runButton(page).filter({ hasText: 'Test running…' }).waitFor({ timeout: DEVICE_WAIT_MS }).then(
                () => { run.running = true; },
                () => {},
              );
            }
            if (!run.running && run.benchBlocked) {
              throw new BenchFault(
                `precondition: no 25 mm test ran long enough to STOP: ${BENCH_MOTOR} on every try (HIL-SAFE-21: ${run.stalls.join('; ')}). ` +
                  `${BENCH_MOTOR_FIX} — expected then: STOP mid-run shows the WARN 'Emergency stop — motion disabled.' and 'Test aborted: ` +
                  "motion disabled', 'Test: idle' + 'Motion: disabled' within 1.5 s, the position still within 300 ms, the recording closed " +
                  "~100 ms later, Run test available again, and the row not 'completed'",
              );
            }
            if (!run.running) throw new Error('precondition: the 25 mm test never showed as running (see HIL-SAFE-21)');
            // STOP only once the store's machine state (the 1 Hz poll) has seen
            // the test running: 'Test: idle' is timed from the running → idle
            // transition it logs, which a STOP before the first running poll never makes.
            await page.getByText(/^Test: running$/).first().waitFor({ timeout: 2500 }).catch(() => {});
            const sawRunning = (await machineState(page))?.testRunning === true;
            if (!sawRunning) throw new Error("precondition: the state poll never reported 'Test: running' before STOP");
            const c = claims();
            const stopAt = await pressStop(page);
            const stopToast = page.locator('.toast', { hasText: 'Emergency stop — motion disabled.' }).first();
            const abortToast = page.locator('.toast', { hasText: 'Test aborted: motion disabled' }).first();
            const seen = await Promise.all([stopToast, abortToast].map((t) => t.waitFor({ timeout: 5000 }).then(
              async () => (await t.getAttribute('class')) ?? '',
              () => null,
            )));
            c.expect(seen[0] !== null && /\bWARN\b/.test(seen[0]), `STOP's toast 'Emergency stop — motion disabled.' (WARN) not shown (${seen[0]})`, "toast 'Emergency stop — motion disabled.' (WARN)");
            c.expect(seen[1] !== null && /\bWARN\b/.test(seen[1]), `the firmware's 'Test aborted: motion disabled' (WARN) not shown (${seen[1]})`, "toast 'Test aborted: motion disabled' (WARN)");
            // Two state polls, and the window the position has to hold still in.
            await waitPageTime(page, 2500);
            const es = await run.read();
            const tStop = tagged(es, 'store', 'estop').find((e) => e.msg === 'user pressed STOP')?.t;
            let tIdle;
            for (const e of tagged(es, 'store', 'machine-state')) {
              if (tStop !== undefined && e.t >= tStop && e.data?.testRunning === false && e.data?.motionEnabled === false) {
                tIdle = e.t;
                break;
              }
            }
            const idleMs = tStop !== undefined && tIdle !== undefined ? tIdle - tStop : NaN;
            c.expect(idleMs <= 1500, `'Test: idle' + 'Motion: disabled' ${Number.isFinite(idleMs) ? `came ${ms(idleMs)} after STOP` : 'never came'} (budget 1500 ms)`, `'Test: idle' + 'Motion: disabled' ${ms(idleMs)} after STOP`);
            const samples = await livePositions(page, stopAt - 0.05);
            const after = samples.filter((s) => s.t >= stopAt);
            const pAtStop = samples.find((s) => s.t >= stopAt)?.p ?? NaN;
            const pf = median(after.filter((s) => s.t >= stopAt + 1).map((s) => s.p));
            let lastAway = stopAt;
            for (const s of after) if (Math.abs(s.p - pf) > 0.01) lastAway = s.t;
            const settleMs = (lastAway - stopAt) * 1000;
            c.expect(
              after.length > 50 && settleMs <= 300,
              `the position was not stable within 300 ms of STOP (last off its final value by >10 um at +${ms(settleMs)}, ${after.length} samples)`,
              `position stable (±10 um) ${ms(settleMs)} after STOP, ${mm(pf - pAtStop)} past the STOP point, ${mm(pf - run.p0)} into the 25 mm`,
            );
            const label = ((await runButton(page).textContent()) ?? '').trim();
            const enabled = await runButton(page).isEnabled();
            c.expect(label === 'Run test' && enabled, `Run test is not available again (button '${label}', enabled ${enabled})`, 'Run test available again');
            // The badges, on Control itself (the runner's page).
            const testBadge = await page.getByText(/^Test: /).textContent();
            const motionBadge = await page.getByText(/^Motion: /).textContent();
            c.expect(
              testBadge?.trim() === 'Test: idle' && motionBadge?.trim() === 'Motion: disabled',
              `Control shows '${testBadge}' and '${motionBadge}'`,
              `Control shows '${testBadge?.trim()}', '${motionBadge?.trim()}'`,
            );
            // The row, once the store has had its say (it decides on any page).
            run.badge = await until(page, 'the History row leaving running', async () => {
              const s = await rowStatus(page, run.name, { timeoutMs: 1000 });
              return s && s !== 'running' && s !== '(no row)' ? s : null;
            }, { timeoutMs: 6000 }).catch(() => rowStatus(page, run.name));
            c.expect(
              run.badge !== 'completed',
              `BUG-20: expected the STOPped run's History row not 'completed' (an abort is 'error'); observed '${run.badge}' ` +
                '(runTracking.ts stepRunTrack: any running → idle edge finishes the run; markRunCompleted hard-codes completed)',
              `History row '${run.badge}'`,
            );
            // The recording: closed shortly after the stop, and cut short.
            try {
              run.csv = await downloadRun(page, 'HIL-TEST-ABORT', run.name, H.RUN_WAIT_MS);
              const r = recordingFacts(run.csv);
              c.expect(
                r.rows > 0 && r.tailAfterSetpointMs >= 0 && r.tailAfterSetpointMs <= 400 && r.spanMm < 20,
                `the recording does not end ~100 ms after the stop (${JSON.stringify(r)})`,
                `recording ${r.rows} rows, ${mm(r.spanMm)} span, ends ${ms(r.tailAfterSetpointMs)} after the setpoint froze (${ms(r.tailAfterMotionMs)} after the last >5 um move)`,
              );
            } catch (err) {
              c.expect(false, `the recording could not be downloaded: ${err.message}`);
            }
            return c.verdict();
          });

          await check('HIL-TEST-07', async () => {
            if (run.benchBlocked) {
              throw new BenchFault(
                `precondition: no STOPped run to compare: ${BENCH_MOTOR} on every try (HIL-SAFE-21). ${BENCH_MOTOR_FIX} — expected ` +
                  "then: the History badge and the export's '# Status:' tell the STOPped run from one that completed",
              );
            }
            if (!run.name || !run.badge) throw new Error('precondition: no STOPped run to compare (see HIL-SAFE-18)');
            // A run that completes normally, to tell the aborted one apart from
            // (one the bench motor stalls is no completion: tried up to 3 times).
            let name;
            let ran;
            const stalls = [];
            for (let attempt = 1; ; attempt += 1) {
              await gotoControl(page);
              await ensureIdle(page);
              await selectProfiles(page, SAMPLE_ID, motionId(PROFILES.short));
              const read = await logMark(page, `HIL-TEST-ABORT TEST-07 completed run (try ${attempt})`);
              const p0 = await livePosition(page);
              ({ name } = await startRun(page, read));
              await runnerPanel(page).getByText(`Test ${name} finished.`).waitFor({ timeout: 30_000 });
              if (!stallIn(await read())) {
                ran = await didItRun(page, read, name, p0);
                break;
              }
              stalls.push(await recoverFromStall(page, read, name, p0));
              if (attempt >= 3) {
                throw new BenchFault(
                  `no run completed normally to compare the STOPped run ${run.name} ('${run.badge}') with: ${BENCH_MOTOR}: ${stalls.join('; ')}. ` +
                    `${BENCH_MOTOR_FIX} — expected then: the History badge and the export's '# Status:' tell the STOPped run from the completed one`,
                );
              }
            }
            const doneBadge = await rowStatus(page, name);
            await downloadRun(page, 'HIL-TEST-ABORT', name, H.RUN_WAIT_MS);
            const done = await exportStatusLines(page, name);
            if (!(await rowDownloaded(page, run.name))) await downloadRun(page, 'HIL-TEST-ABORT', run.name, H.RUN_WAIT_MS);
            const aborted = await exportStatusLines(page, run.name);
            // Downloading keeps how each run ended (DQ-13): the badges read after both downloads.
            const doneAfter = await rowStatus(page, name);
            const abortedAfter = await rowStatus(page, run.name);
            const facts =
              `STOPped run ${run.name}: badge '${run.badge}', after its download '${abortedAfter}', export '${aborted.status}' / '${aborted.downloaded}'; ` +
              `completed run ${name} (${ran.ran ? 'ran' : 'NOT seen running'}, firmware ${JSON.stringify(ran.notes)}): badge '${doneBadge}', ` +
              `after its download '${doneAfter}', export '${done.status}' / '${done.downloaded}'` +
              `${stalls.length ? ` (after ${stalls.length} run(s) the bench motor stalled: ${stalls.join('; ')})` : ''}`;
            const problems = [];
            if (run.badge === doneBadge) {
              problems.push(`the History badge does not tell the STOPped run from the completed one: both '${doneBadge}'`);
            }
            if (abortedAfter !== run.badge || doneAfter !== doneBadge) {
              problems.push('downloading changed how a run ended on its History badge');
            }
            if (aborted.status !== `# Status: ${run.badge}` || done.status !== `# Status: ${doneBadge}`) {
              problems.push("the export's '# Status:' is not the run's ending on its badge");
            }
            if (![aborted, done].every((e) => /^# Downloaded: \d{4}-\d\d-\d\dT/.test(e.downloaded))) {
              problems.push("an export has no '# Downloaded: <time>' line");
            }
            if (problems.length) throw new Error(`${problems.join('; ')}: ${facts}`);
            return facts;
          });
        });
      },
    },
    {
      id: 'HIL-TEST-ABORT-2',
      name: 'Disable during the program upload; a refused start leaves motion as it was',
      opensProgrammingPort: true,
      async run() {
        await scenario(this.id, ['HIL-SAFE-20', 'HIL-SAFE-22'], async (page, check) => {
          await setUp(page, [PROFILES.big, PROFILES.short, PROFILES.refused]);

          await check('HIL-SAFE-20', async () => {
            await ensureIdle(page);
            await selectProfiles(page, SAMPLE_ID, motionId(PROFILES.big));
            const read = await logMark(page, 'HIL-TEST-ABORT-2 SAFE-20 run');
            const startLive = await liveClock(page);
            const p0 = await livePosition(page);
            const { name } = await startRun(page, read);
            await runButton(page).filter({ hasText: 'Starting…' }).waitFor({ timeout: 5000 });
            await awaitUploading(page, read);
            // The runner and the motion button are both on Control now.
            const disable = page.getByRole('button', { name: 'Disable motion', exact: true });
            await disable.waitFor({ timeout: 3000 });
            if (tagged(await read(), 'proto', 'test-uploaded').length) {
              throw new Error('HARNESS: the upload finished before Disable could be pressed (make the program larger)');
            }
            await press(disable);
            // The Disable goes out when the queued request does: wait for it to end.
            const out = await until(page, "the Disable's request completing", async () => {
              const es = await read();
              const pressed = tagged(es, 'store', 'motion-enable').find((e) => e.data?.enabled === false);
              const op = pressed && tagged(es, 'proto', 'op-start').find((e) => e.msg === 'setMotionEnabled' && e.t > pressed.t);
              const end = op && tagged(es, 'proto', 'op-end').find((e) => e.data?.op === op.data?.op);
              return end ? { pressed, op } : null;
            }, { timeoutMs: 30_000, pollMs: 200 });
            // Two state polls and the firmware's notifications.
            await waitPageTime(page, 2500);
            const es = await read();
            const st = await machineState(page);
            // A test the firmware got going is stopped here, whatever the verdict.
            if (st?.testRunning || st?.motionEnabled) await pressStop(page);
            const tRun = txOf(es, 'WRITE_TEST_RUN')[0]?.t;
            const tDis = txOf(es, 'WRITE_MOTION_ENABLE').find((e) => e.data?.op === out.op.data?.op)?.t;
            const uploadAt = tagged(es, 'proto', 'test-program')[0]?.t;
            const uploaded = tagged(es, 'proto', 'test-uploaded')[0];
            const runningSeen = tagged(es, 'store', 'machine-state').some((e) => e.data?.testRunning === true);
            const samples = await livePositions(page, startLive);
            const dev = Math.max(...samples.map((s) => Math.abs(s.p - p0)));
            const badge = await rowStatus(page, name);
            await gotoControl(page);
            const facts = [
              `Disable pressed ${ms(out.pressed.t - uploadAt)} into a ${uploaded ? ms(uploaded.data?.durMs ?? NaN) : '?'} upload`,
              tRun !== undefined ? `tx WRITE_TEST_RUN at press+${ms(tRun - out.pressed.t)}` : 'no WRITE_TEST_RUN',
              tDis !== undefined ? `the Disable's WRITE_MOTION_ENABLE at press+${ms(tDis - out.pressed.t)}` : "the Disable's frame not logged",
              `firmware said ${JSON.stringify(firmwareSaid(es))}`,
              `'Test: running' ${runningSeen ? 'seen' : 'never seen'}`,
              `carriage max ${mm(dev)} off start`,
              `Motion now ${st?.motionEnabled ? 'enabled' : 'disabled'}`,
              `History row '${badge}'`,
            ].join('; ');
            if (tRun !== undefined && (tDis === undefined || tRun < tDis)) {
              throw new Error(
                'BUG-17: expected Disable to reach the machine at once and the test never to start; observed the test started after ' +
                  'Disable was pressed: the Disable (setMotionEnabled) queued behind runTest on the worker\'s op chain ' +
                  `(DeviceSession.worker.ts runOp; only emergencyStop pre-empts it) and went out after WRITE_TEST_RUN: ${facts}`,
              );
            }
            if (!st || st.motionEnabled || runningSeen || dev > 0.05) throw new Error(`motion was not left off and still: ${facts}`);
            return facts;
          });

          await check('HIL-SAFE-22', async () => {
            await gotoControl(page);
            await ensureIdle(page);
            if ((await machineState(page))?.motionEnabled) await press(page.getByRole('button', { name: 'Disable motion', exact: true }));
            await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
            await page.getByRole('button', { name: 'Enable motion', exact: true }).waitFor({ timeout: DEVICE_WAIT_MS });
            await selectProfiles(page, SAMPLE_ID, motionId(PROFILES.refused));
            const read = await logMark(page, 'HIL-TEST-ABORT-2 SAFE-22 run');
            const p0 = await livePosition(page);
            const { name, asked } = await startRun(page, read);
            const refusal = runnerPanel(page).getByText(/Test failed: .*(F=5000|refusing)/);
            await refusal.waitFor({ timeout: DEVICE_WAIT_MS });
            const message = ((await refusal.textContent()) ?? '').trim();
            // Two state polls after the refusal, on Control.
            await waitPageTime(page, 2500);
            const motionBadge = ((await page.getByText(/^Motion: /).textContent()) ?? '').trim();
            const button = ((await page.getByRole('button', { name: /^(Enable|Disable) motion$/ }).textContent()) ?? '').trim();
            const es = await read();
            const enable = txOf(es, 'WRITE_MOTION_ENABLE')[0];
            const enableOp = enable && tagged(es, 'proto', 'op-start').find((e) => e.data?.op === enable.data?.op)?.msg;
            const failedAt = tagged(es, 'proto', 'test-failed')[0];
            const p1 = await livePosition(page);
            const badge = await rowStatus(page, name);
            await gotoControl(page);
            const facts =
              `limit check ${asked ? `asked (${asked.join(', ')}): Run anyway` : 'did not ask'}; runner '${message}'; History row '${badge}'; ` +
              `Control '${motionBadge}', button '${button}'; ` +
              `tx WRITE_MOTION_ENABLE ${enable ? `(${enableOp}) ${ms((failedAt?.t ?? NaN) - enable.t)} before the worker refused the move` : 'not sent'}; ` +
              `carriage ${mm(Math.abs((p1 ?? NaN) - (p0 ?? NaN)))} off start`;
            if (motionBadge !== 'Motion: disabled' || button !== 'Enable motion') {
              throw new Error(
                "BUG-19: expected 'Motion: disabled' and 'Enable motion' after the refusal; observed motion left on: startTestOnDevice.ts enables " +
                  `motion before the worker validates the program, and its failure path never turns it off again: ${facts}`,
              );
            }
            return facts;
          });

          // Not a verdict, for the report: a refused start (like an aborted
          // upload) leaves its program file open on the card (BUG-2). Does the
          // next run still run? (The store files an accepted run never seen
          // running as finished after 3 s, so the row alone does not say.)
          try {
            await gotoControl(page);
            await ensureIdle(page);
            await selectProfiles(page, SAMPLE_ID, motionId(PROFILES.short));
            const read = await logMark(page, 'HIL-TEST-ABORT-2 probe: a run after the refused start');
            const p0 = await livePosition(page);
            const { name } = await startRun(page, read);
            await waitPageTime(page, 8000);
            const r = await didItRun(page, read, name, p0);
            console.log(`    · probe (no verdict): the run after the refused start ${r.ran ? 'ran' : 'never ran'}: ${r.text}, moved ${mm(r.moved)}`);
          } catch (err) {
            console.log(`    · probe (no verdict) could not run: ${err.message}`);
          }
        }, { rebootAfter: true });
      },
    },
    {
      // STOP during the upload leaves the firmware's program file open, which
      // wedges the next start (BUG-2): the scenario reboots in its finally.
      id: 'HIL-TEST-ABORT-3',
      name: 'STOP during the program upload aborts it; the next run completes',
      opensProgrammingPort: true,
      async run() {
        await scenario(this.id, ['HIL-SAFE-19'], async (page, check) => {
          await setUp(page, [PROFILES.big, PROFILES.short]);

          await check('HIL-SAFE-19', async () => {
            const c = claims();
            await selectProfiles(page, SAMPLE_ID, motionId(PROFILES.big));
            const read = await logMark(page, 'HIL-TEST-ABORT-3 SAFE-19 run');
            const startLive = await liveClock(page);
            const p0 = await livePosition(page);
            const { name } = await startRun(page, read);
            await runButton(page).filter({ hasText: 'Starting…' }).waitFor({ timeout: 5000 });
            const at = await awaitUploading(page, read);
            c.fact(`STOP during the upload, ${txOf(at, 'WRITE_TEST_MOVE').length - 1} batches out`);
            const stopAt = await pressStop(page);
            const WANT = 'Test failed: motion was disabled before the program finished uploading';
            const failed = runnerPanel(page).getByText(/^Test failed: /);
            const message = await failed.first().waitFor({ timeout: DEVICE_WAIT_MS }).then(
              async () => ((await failed.first().textContent()) ?? '').trim(),
              () => null,
            );
            c.expect(message === WANT, `the runner never said '${WANT}' (it says '${message ?? await runnerMessage(page)}')`, `runner: '${message}'`);
            await waitPageTime(page, 2000);
            const es = await read();
            const tf = tagged(es, 'proto', 'test-failed')[0];
            c.expect(tf?.data?.aborted === true, `the worker did not log test-failed with aborted=true (${JSON.stringify(tf ?? null)})`, 'test-failed aborted=true');
            c.expect(txOf(es, 'WRITE_TEST_RUN').length === 0, `tx WRITE_TEST_RUN was sent (${txOf(es, 'WRITE_TEST_RUN').length})`, 'no WRITE_TEST_RUN');
            const samples = (await livePositions(page, startLive)).filter((s) => s.t <= stopAt + 2);
            const dev = Math.max(...samples.map((s) => Math.abs(s.p - p0)));
            c.expect(samples.length > 50 && dev < 0.05, `the carriage moved ${mm(dev)} (${samples.length} samples)`, `carriage still (max ${mm(dev)} off start)`);
            const badge = await rowStatus(page, name);
            c.expect(badge === 'error', `the History row reads '${badge}', not 'error'`, `History row '${badge}'`);
            // The next Run of a small profile completes: really runs (the store
            // files an accepted run never seen running as finished after 3 s).
            // A next run the bench motor stalls did start (BUG-2 would keep it from
            // starting at all) but cannot complete: tried up to 3 times.
            const stalls = [];
            let next;
            let peak;
            let r;
            for (let attempt = 1; ; attempt += 1) {
              await gotoControl(page);
              await ensureIdle(page);
              await selectProfiles(page, SAMPLE_ID, motionId(PROFILES.short));
              const read2 = await logMark(page, `HIL-TEST-ABORT-3 SAFE-19 next run (try ${attempt})`);
              const p1 = await livePosition(page);
              ({ name: next } = await startRun(page, read2));
              // 2.5 s out, 0.5 s held, 1 s back, and two state polls.
              peak = await until(page, 'the next run moving 4 mm', async () => {
                if (stallIn(await read2())) return null;
                const p = await livePosition(page);
                return p !== null && p - p1 > 4 ? p - p1 : null;
              }, { timeoutMs: 8000 }).catch(() => null);
              await waitPageTime(page, 5000);
              if (!stallIn(await read2())) {
                r = await didItRun(page, read2, next, p1);
                break;
              }
              stalls.push(await recoverFromStall(page, read2, next, p1));
              if (attempt >= 3) {
                const head = `the next run started every time (so BUG-2 did not hold it) but ${BENCH_MOTOR}: ${stalls.join('; ')}`;
                if (!c.ok()) c.expect(false, `${head}; whether it completes is not known`);
                else {
                  throw new BenchFault(
                    `${head}. Before it: ${c.text()}. ${BENCH_MOTOR_FIX} — expected then: the next run of the 5 mm program completes`,
                  );
                }
                return c.verdict();
              }
            }
            if (stalls.length) c.fact(`before it, ${stalls.length} next run(s) the bench motor stalled: ${stalls.join('; ')}`);
            c.expect(
              r.ran && peak !== null && r.row === 'completed',
              `BUG-2: expected the next run ${next} to run its 5 mm program to the end; observed it ${r.ran ? 'ran' : 'never ran'} ` +
                `(peak ${peak === null ? 'under 4 mm' : mm(peak)}): ${r.text}`,
              `the next run ${next} ran (peak ${peak === null ? '?' : mm(peak)}) and is '${r.row}' (${JSON.stringify(r.notes)})`,
            );
            return c.verdict();
          });
        }, { rebootAfter: true });
      },
    },
  ];
}
