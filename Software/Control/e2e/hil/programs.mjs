/* global document, performance, setInterval, clearInterval, HTMLSelectElement, Event, console */
/**
 * HIL-PROGRAMS: test programs on the real machine, edge cases of what a
 * program holds and of how Run is pressed (e2e/hil/behaviours.json:
 * HIL-LIMIT-08, HIL-TEST-01/08/09/18/21/22/25/26, HIL-VIEW-05).
 *
 *   HIL-PROGRAMS        linear + sine + linear in program order (TEST-25); Run
 *                       pressed while a jog moves (TEST-18); Run double-clicked
 *                       with and without the limit dialog, the page reloaded
 *                       mid-test, Run pressed again the moment it is pressable
 *                       (TEST-01, TEST-22).
 *   HIL-PROGRAMS-2      an F0 move, refused in the runner and, sent raw, by
 *                       the firmware (TEST-09); waveforms with zero frequency
 *                       or amplitude, refused in the runner (TEST-26); very
 *                       short and zero-length programs, and an empty set the
 *                       runner refuses (TEST-08); programs the codec cannot
 *                       carry, refused before upload, and a negative speed the
 *                       runner refuses (LIMIT-08). The scenario reboots at its
 *                       end.
 *   HIL-PROGRAMS-LONG   the 300-move program with one batch's ACK dropped on
 *                       its way back to the app, so the app retries a batch the
 *                       board already has; then 300- and 4000-move programs:
 *                       uploaded in order, run once each (TEST-21).
 *   HIL-PROGRAMS-VIEW   a fresh connect: Run test stays disabled, waiting for
 *                       the machine position, until the first sample; pressed
 *                       the moment it enables, the run records its gauge
 *                       length (VIEW-05).
 *
 * Main (#344): the runner is on Control, profiles are absolute moves and
 * waves from rest (one sine move is one cycle; a set's executions join them),
 * and the store finishes a run on any page. The control port has no reset
 * line, so a reload or a reconnect finds the machine as it was; each scenario
 * reboots it first (H.reboot), and HIL-PROGRAMS reboots again at its end
 * because its second Run press can hang the protocol cog (BUG-1; the reboot
 * then falls back to a J1 reset).
 *
 * The bench: a free-spinning motor (1 mm = 1 rev), no endstops or specimen.
 * Every move here stays within 20 mm of where its scenario started, at
 * 10 mm/s or less, and each scenario ends with STOP in a finally. Programs the
 * app must refuse run with a 5 mm sample displacement limit, so one that
 * slipped through would be stopped by the firmware.
 */
import {
  newSilPage,
  connectToSil,
  chooseDataFolder,
  awaitResponding,
  press,
  waitPageTime,
  APP_URL,
  BRIDGE_URL,
  DEVICE_WAIT_MS,
} from '../fixtures.mjs';
import {
  ms,
  mm,
  tagged,
  tx,
  acks,
  firmwareSaid,
  claims,
  until,
  pageNow,
  logMark,
  machineState,
  notificationsSince,
  liveClock,
  livePosition,
  liveSpan,
  runner,
  runButton,
  runnerMessage,
  buttonState,
  editorView,
  keepJson,
  safeStop,
  ensureIdle,
  installRunProbe,
  readRunProbe,
  parseRunCsv,
  slope,
  say,
  installAckDropTap,
  armAckDrop,
  tapState,
  liveTargets,
  staircaseMonotone,
} from './programs-lib.mjs';
import { parseCsv, plateausOf, traversesOf } from './gaps-runs-csv.mjs';
import {
  lin,
  dwell,
  sine,
  set,
  sampleProfile,
  seed,
  gotoControl,
  gotoRuns,
  selectProfiles as selectOnControl,
  startRun as startOnControl,
  limitIssues,
  awaitFinished,
  runStatus,
  runRecord,
  runNames,
  rowOf,
  badgeOf,
  downloadRow,
  pressJog,
} from './runs-ui.mjs';

// ── Profiles (main's format: absolute Sample positions) ──

const SAMPLE = sampleProfile('Prog-Sample', { maxForce: 5, maxVelocity: 25 });
/** A sample over the bench's 5 N Tensile Force Max: Run asks first. */
const SAMPLE_BIG = sampleProfile('Prog-Big', { maxForce: 50, maxVelocity: 25 });
/** For programs the app must refuse: a 5 mm displacement limit stops one that got through. */
const GUARD = sampleProfile('Prog-Guard', { maxForce: 5, maxVelocity: 25, maxDisplacement: 5 });

const round = (x, d) => Number(x.toFixed(d));

/** An absolute staircase from 0: `n` steps of `step` mm up, then back down by `down` steps. */
function staircase(nUp, nDown, step, digits) {
  const t = [];
  for (let i = 1; i <= nUp; i += 1) t.push(round(i * step, digits));
  for (let i = 1; i <= nDown; i += 1) t.push(round((nUp - i) * step, digits));
  return t;
}

// 300 G1 moves: 0.1 mm steps up to 15 mm and back to 0 (G90 + 300 + G122 = 302 records, 10 batches).
const STAIR_300 = staircase(150, 150, 0.1, 1);
// 1999 G1 moves of 0.01 mm (up to 10 mm, back to 0.01 mm), each followed by a
// 1 ms dwell: 3998 moves, + G90 + G122 = 4000 records, 125 batches of 32.
const STAIR_4000 = staircase(1000, 999, 0.01, 2);

const P = {
  // TEST-25: to 5 mm, a 0.2 Hz sine of 2 mm twice (one G123 C2: 10 s, 2.5 mm/s peak), back to 0.
  mixed: { name: 'Prog-Mixed', sets: [set('Up', 1, [lin(5, 5)]), set('Wave', 2, [sine(2, 0.2)]), set('Back', 1, [lin(0, 5)])] },
  // TEST-18: queued behind a 20 mm jog up, then back to where the jog began.
  afterJog: { name: 'Prog-AfterJog', moves: [lin(0, 10), dwell(1000)] },
  // TEST-01/22: 5 s up, 2 s back.
  long: { name: 'Prog-Long', moves: [lin(10, 2), lin(0, 5)] },
  // TEST-09: an F0 move, then 3 s so the run lasts long enough to be seen running.
  f0: { name: 'Prog-F0', moves: [lin(5, 0), dwell(3000)] },
  f0b: { name: 'Prog-F0b', moves: [lin(0.5, 5), lin(5, 0), dwell(2500)] },
  // TEST-26: a sine with frequency 0, and one with amplitude 0, then 2.5 s.
  waveF0: { name: 'Prog-WaveF0', moves: [sine(2, 0), dwell(2500)] },
  waveA0: { name: 'Prog-WaveA0', moves: [sine(0, 0.2), dwell(2500)] },
  // TEST-08: the three short programs, and a set with no moves (refused in the runner).
  here: { name: 'Prog-Here', moves: [lin(0, 5)] },
  dwell0: { name: 'Prog-Dwell0', moves: [dwell(0)] },
  empty: { name: 'Prog-Empty', sets: [{ name: 'Set', executions: 1, moves: [] }] },
  short: { name: 'Prog-Short', moves: [lin(0.5, 5)] },
  // TEST-21.
  stair300: { name: 'Prog-Stair300', moves: STAIR_300.map((x) => lin(x, 10)) },
  stair4000: { name: 'Prog-Stair4000', moves: STAIR_4000.flatMap((x) => [lin(x, 5), dwell(1)]) },
  // VIEW-05: 3 s up, 0.5 s, back to 0.5 mm (not to the power-up point, the
  // travel's floor until Home, which a return can land a count below).
  view: { name: 'Prog-View', moves: [lin(3, 1), dwell(500), lin(0.5, 3)] },
};

// LIMIT-08: what the codec cannot carry (src/domain/gcode.ts MOVE_FIELD_RANGE).
const REFUSED = [
  {
    what: 'F 5000 mm/s',
    profile: { name: 'Prog-R-F5000', moves: [lin(1, 5000)] },
    message: /^Test failed: Move F=5000 mm\/s is outside the encodable range \[0, 4194\.303\] mm\/s; refusing to send\.$/,
    issues: ['machine-velocity', 'machine-acceleration'],
  },
  {
    what: 'X 5000 mm',
    profile: { name: 'Prog-R-X5000', moves: [lin(5000, 1)] },
    message: /^Test failed: Move X=(500\d(?:\.\d+)?) mm is outside the encodable range \[-200, 3994\.303\] mm; refusing to send\.$/,
    issues: ['machine-position-max'],
    gauge: 5000,
  },
  {
    what: 'F -5 mm/s',
    profile: { name: 'Prog-R-Fneg', moves: [lin(1, -5)] },
    // Refused in the runner itself (motionProfileProblems): Run stays disabled.
    runner: 'Set 1, move 1: a linear move needs a velocity above 0 mm/s',
  },
  {
    what: 'a 70000 ms dwell',
    profile: { name: 'Prog-R-P70000', moves: [dwell(70000)] },
    message: /^Test failed: Move P=70000 ms is outside the encodable range \[0, 65535\] ms; refusing to send\.$/,
    issues: [],
  },
  {
    what: 'absolute X 3994 mm (in range) + the gauge length',
    profile: { name: 'Prog-R-Gauge', moves: [lin(3994, 1)] },
    message: /^Test failed: Move X=(399\d(?:\.\d+)?) mm is outside the encodable range \[-200, 3994\.303\] mm; refusing to send\.$/,
    issues: ['machine-position-max'],
    gauge: 3994,
  },
];


/**
 * Whether the recorded setpoint passes `targets` (mm) once each, in order.
 * Short same-direction moves are joined (look-ahead), so the setpoint runs
 * through a target at speed rather than stopping on it: a target counts as
 * passed when the setpoint reaches it in the direction of travel. A move run
 * twice, or out of order, takes the setpoint back by more than `backMm`
 * against its direction. Also how far the encoder ran from the setpoint.
 */
function crossesInOrder(series, targets, { backMm }) {
  const { t, sp, pos } = series;
  const tol = 0.0005;
  let i = 0;
  let prevT = sp[0];
  const reachedAt = [];
  let staleUm = 0;
  for (let j = 0; j < sp.length; j += 1) staleUm = Math.max(staleUm, Math.abs(pos[j] - sp[j]) * 1000);
  for (let k = 0; k < targets.length; k += 1) {
    const T = targets[k];
    const dir = T >= prevT ? 1 : -1;
    let ext = sp[i];
    for (;;) {
      if (i >= sp.length) {
        return { ok: false, staleUm, why: `target #${k + 1} (${T} mm) never reached (${k} of ${targets.length}; last ${sp[sp.length - 1]?.toFixed(4)} mm)` };
      }
      const x = sp[i];
      if (dir > 0 ? x >= T - tol : x <= T + tol) break;
      ext = dir > 0 ? Math.max(ext, x) : Math.min(ext, x);
      if (dir * (ext - x) > backMm) {
        return {
          ok: false,
          staleUm,
          why: `on the way to target #${k + 1} (${T} mm, after ${prevT}) the setpoint stepped back ${(dir * (ext - x)).toFixed(4)} mm ` +
            `(from ${ext.toFixed(4)} to ${x.toFixed(4)} mm at ${t[i].toFixed(3)} s)`,
        };
      }
      i += 1;
    }
    reachedAt.push(t[i]);
    prevT = T;
  }
  const last = targets[targets.length - 1];
  for (let j = i; j < sp.length; j += 1) {
    if (Math.abs(sp[j] - last) > backMm) return { ok: false, staleUm, why: `after the last target the setpoint moved on to ${sp[j].toFixed(4)} mm at ${t[j].toFixed(3)} s` };
  }
  return { ok: true, reachedAt, staleUm };
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  /**
   * Run `body(page, book)`; every id in `ids` ends with exactly one verdict.
   * `book.judge(id, fn)`: fn returns a string (PASS note) or
   * `{ status, note }`, or throws (FAIL).
   */
  async function scenario(id, ids, body, { connect = true, init = null, rebootAfter = false } = {}) {
    const v = H.verdicts(id);
    const judged = new Set();
    const book = {
      async judge(bid, fn) {
        judged.add(bid);
        try {
          const out = await fn();
          if (typeof out === 'string') v.pass(bid, out);
          else if (out.status === 'BENCH-LIMIT') v.benchLimit(bid, out.note);
          else if (out.status === 'BLOCKED') v.blocked(bid, out.note);
          else if (out.status === 'FAIL') v.fail(bid, out.note);
          else v.pass(bid, out.note);
        } catch (err) {
          v.fail(bid, err instanceof Error ? err.message : String(err));
        }
      },
    };
    const { browser, page, errors } = await newSilPage();
    try {
      if (init) await page.addInitScript(init[0], init[1]);
      if (connect) {
        await connectToSil(page);
        await H.reboot(page);
      }
      await body(page, book);
    } catch (err) {
      for (const bid of ids) if (!judged.has(bid)) v.fail(bid, `not reached: ${err.message}`);
      throw err;
    } finally {
      await safeStop(page);
      if (rebootAfter) await H.reboot(page).catch((e) => console.log(`    (reboot after: ${e.message})`));
      await browser.close();
    }
    for (const bid of ids) if (!judged.has(bid)) v.fail(bid, 'HARNESS: the scenario never judged it');
    v.settle();
    H.assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
  }

  /** A fresh data folder, the profiles seeded, the gauge zeroed at Machine 0. */
  async function setUp(page, profiles, { samples = [SAMPLE] } = {}) {
    await chooseDataFolder(page);
    await awaitResponding(page);
    await seed(page, { samples, motions: profiles });
    await H.zeroLength(page);
  }

  /** The run's History row and what the app said, for a run that did not complete. */
  async function stuck(page, read, name) {
    const es = await read();
    const st = await machineState(page);
    const acked = tagged(es, 'proto', 'test-started').length > 0;
    const ran = tagged(es, 'store', 'machine-state').some((e) => e.data?.testRunning === true);
    return `TEST_RUN ${acked ? 'ACKed' : 'not ACKed'}; the 1 Hz state poll ${ran ? 'saw' : 'never saw'} testRunning; ` +
      `firmware said ${JSON.stringify(firmwareSaid(es))}; machine now ${JSON.stringify(st)}; row '${await runStatus(page, name)}'; ` +
      `runner '${await runnerMessage(page)}'`;
  }

  /** On Control, the sample and motion profile picked (the runner remounted first). */
  const selectProfiles = (page, sample, motion) => selectOnControl(page, sample, motion);

  /**
   * Press Run (answering the limit dialog); the run's name from the store
   * (never the runner's text, which shows the previous run's until the new
   * name is reserved), else once the worker logs its program.
   */
  async function startRun(page, read) {
    const prev = await H.storeRunName(page);
    const r = await startOnControl(page);
    const got = await H.awaitRunName(page, prev);
    return got.name ?? r.name ?? until(page, 'the run program being logged (test-program)', async () =>
      tagged(await read(), 'proto', 'test-program')[0]?.msg ?? null);
  }

  /** The followed run `name`'s phase once its start has settled (not 'starting'). */
  const settledPhase = (page, name) =>
    until(page, `run ${name}'s start settling`, async () =>
      page.evaluate(async (n) => {
        const { useStore } = await import('/src/store/useStore.ts');
        const run = useStore.getState().run;
        return run?.testName === n && run.phase !== 'starting' ? run.phase : null;
      }, name));

  /** Wait for run `name` to be filed completed; true, or false when `timeoutMs` passes first. */
  async function awaitCompleted(page, name, timeoutMs) {
    return (await awaitFinished(page, name, timeoutMs)) === 'completed';
  }

  /** Download a run's recording from History; its CSV text (kept in e2e/artifacts). */
  async function downloadCsv(page, scenarioId, name, timeoutMs) {
    const r = await downloadRow(page, name, { timeoutMs, artifact: `${scenarioId}_${name}.csv` });
    if (!r.ok) throw new Error(`download of ${name}: ${r.outcome} ${r.msg ?? r.runError ?? ''}`);
    return r.csv;
  }

  // ── HIL-PROGRAMS ──

  /** TEST-25: linear to 5 mm, a sine A 2 mm f 0.2 Hz x2 from rest there, linear back; the CSV in that order. */
  async function linearSineLinear(page) {
    const c = claims();
    await ensureIdle(page);
    await selectProfiles(page, SAMPLE.serial, P.mixed.name);
    const read = await logMark(page, 'HIL-PROGRAMS TEST-25');
    const name = await startRun(page, read);
    await runner(page).getByText(`Test ${name} started.`).waitFor({ timeout: DEVICE_WAIT_MS }).catch(() => {});
    say(`TEST-25: ${name} started (about 13 s)`);
    const done = await awaitCompleted(page, name, 45_000);
    const es = await read();
    const frames = tagged(es, 'proto', 'tx').filter((e) => /^WRITE_TEST_(MOVE|WAVEFORM|RUN)\(/.test(String(e.msg)));
    const seq = frames.map((e) => `${String(e.msg).split('(')[0].replace('WRITE_TEST_', '')}:${e.data?.bytes}`).join(' ');
    // Open (6-byte id); every later frame starts with the 4-byte program
    // position: [G90 G1 X5] as 2 Moves, the G123 WaveformMove, [G1 X0 G122]
    // as 2 Moves; then TEST_RUN. Sizes from the generated codec.
    const sz = await page.evaluate(async () => {
      const p = await import('/src/protocol/generated/protoemb.ts');
      const g = await import('/src/domain/gcode.ts');
      return { move: p.MOVE_WIRE_SIZE, wave: p.WAVEFORMMOVE_WIRE_SIZE, pos: g.PROGRAM_POSITION_BYTES };
    });
    const wantSeq = `MOVE:6 MOVE:${sz.pos + 2 * sz.move} WAVEFORM:${sz.pos + sz.wave} MOVE:${sz.pos + 2 * sz.move} RUN:n`;
    const want = new RegExp(`^${wantSeq.replace('RUN:n', 'RUN:\\d+')}$`);
    c.expect(want.test(seq), `the program frames were '${seq}', not '${wantSeq}'`, `frames ${seq}`);
    const wfTx = tx(es, 'WRITE_TEST_WAVEFORM')[0];
    const wfAck = acks(es, 'WRITE_TEST_WAVEFORM')[0];
    const next = wfTx ? frames.find((e) => e.t > wfTx.t) : undefined;
    c.expect(
      wfTx && wfAck && wfAck.t >= wfTx.t && (!next || wfAck.t <= next.t),
      `test_waveform was not ACKed before the next frame (tx ${wfTx ? 'sent' : 'missing'}, ack ${wfAck ? `+${ms(wfAck.t - wfTx?.t)}` : 'missing'})`,
      wfTx && wfAck ? `test_waveform (${wfTx.data?.bytes} B) ACKed ${ms(wfAck.t - wfTx.t)} after it went out, before the next frame` : '',
    );
    const rec = await runRecord(page, name);
    const motion = (rec?.gcode ?? []).filter((l) => /^G\d/.test(l)).map((l) => l.split(';')[0].trim());
    const g123 = motion.filter((l) => l.startsWith('G123'));
    const noCycles = !JSON.stringify(rec?.motionProfile ?? {}).includes('"cycles"');
    c.expect(
      JSON.stringify(motion) === JSON.stringify(['G90', 'G1 X5 F5', 'G123 A2 F0.2 C2 W0', 'G1 X0 F5', 'G122']) && noCycles,
      `the program is ${JSON.stringify(motion)}${noCycles ? '' : " and the profile still has a 'cycles' field"} (want one 'G123 A2 F0.2 C2 W0' between the moves, no 'cycles')`,
      `program ${motion.join(' | ')}: one '${g123[0]}', no 'cycles' field`,
    );
    c.expect(done, `the run never completed within 45 s: ${await stuck(page, read, name)}`, `${name} completed`);
    if (!done) return c.verdict();
    const csv = await downloadCsv(page, 'HIL-PROGRAMS', name, H.RUN_WAIT_MS);
    const s = parseCsv(csv);
    c.expect(s.rows > 5000, `the recording has only ${s.rows} rows`, `${s.rows} rows over ${((s.t[s.rows - 1] - s.t[0]) / 1e6).toFixed(2)} s`);
    // Rests at 5 mm (setpoint within 2 um of 5.000): before the wave and after it.
    const base = s.sp[0];
    const at5 = plateausOf(s, { minMs: 10 }).filter((p) => Math.abs(p.v - base - 5000) <= 2);
    keepJson('HIL-PROGRAMS', `${name}_plateaus`, plateausOf(s, { minMs: 10 }));
    if (at5.length < 2) {
      c.expect(false, `the setpoint never rested at 5 mm before and after the wave (${at5.length} rest(s) at 5.000)`);
      return c.verdict();
    }
    const before = at5[0];
    const after = at5[at5.length - 1];
    const tS = (i) => (s.t[i] - s.t[0]) / 1e6;
    // The rise: 0 → 5 at 5 mm/s, never stepping back.
    let back = 0;
    let runMax = s.sp[0];
    for (let i = 1; i <= before.i0; i += 1) {
      back = Math.max(back, runMax - s.sp[i]);
      runMax = Math.max(runMax, s.sp[i]);
    }
    c.expect(back < 50 && tS(before.i0) > 0.9 && tS(before.i0) < 1.6,
      `the first segment is not a 5 mm rise at 5 mm/s (stepped back ${(back / 1000).toFixed(3)} mm, reached 5 mm at ${tS(before.i0).toFixed(3)} s)`,
      `linear 0→5 mm by ${tS(before.i0).toFixed(3)} s, then at rest at 5 for ${before.ms.toFixed(0)} ms (look-ahead stops at the G123)`);
    // The wave between the two rests: from 5 up to 9 and back, twice, never below 5.
    const c0 = base + 5000 + 2000;
    const tr = traversesOf(s, c0, 2000, { shape: 'sine', i0: before.i1, i1: after.i0 });
    const seg = s.pos.slice(before.i1, after.i0 + 1);
    const top = Math.max(...seg) - base;
    const low = Math.min(...seg) - base;
    c.expect(tr.up.length === 2 && tr.down.length === 2 && tr.up[0].start < tr.down[0].start,
      `the wave is not two cycles rising first from 5 (${tr.up.length} up / ${tr.down.length} down traverses)`,
      `then the wave from rest at 5: ${tr.up.length} up and ${tr.down.length} down traverses, rising first`);
    c.expect(Math.abs(top - 9000) <= 25 && low >= 5000 - 2,
      `the wave swung ${(low / 1000).toFixed(3)}..${(top / 1000).toFixed(3)} mm (want 5..9, never below 5)`,
      `swinging ${(low / 1000).toFixed(3)}..${(top / 1000).toFixed(3)} mm, with no approach or return move`);
    if (tr.up.length === 2) {
      const period = tr.up[1].start - tr.up[0].start;
      c.expect(Math.abs(period - 5) < 0.05, `the wave's period is ${period.toFixed(3)} s, not 5`, `period ${period.toFixed(3)} s`);
    }
    // The move back: from the rest at 5 to 0 at 5 mm/s.
    const iZero = s.sp.findIndex((x, i) => i > after.i1 && Math.abs(x - base) <= 5);
    const downS = iZero > 0 ? tS(iZero) - tS(after.i1) : NaN;
    const endMm = (s.sp[s.rows - 1] - base) / 1000;
    let rise = 0;
    let runMin = s.sp[after.i1];
    for (let i = after.i1 + 1; i < s.rows; i += 1) {
      rise = Math.max(rise, s.sp[i] - runMin);
      runMin = Math.min(runMin, s.sp[i]);
    }
    c.expect(rise < 50 && Math.abs(endMm) < 0.005 && downS > 0.9 && downS < 1.3,
      `the last segment is not a 5 mm fall at 5 mm/s from the rest at 5 (rose back ${(rise / 1000).toFixed(3)} mm, ends at ${mm(endMm)}, 5→0 mm in ${downS.toFixed(3)} s)`,
      `then at rest at 5 for ${after.ms.toFixed(0)} ms and linear 5→0 mm in ${downS.toFixed(3)} s, ending at ${mm(endMm)}`);
    return c.verdict();
  }

  /** TEST-18: Run pressed while a 20 mm jog at 2 mm/s is still moving. */
  async function runDuringJog(page) {
    const c = claims();
    await ensureIdle(page);
    await selectProfiles(page, SAMPLE.serial, P.afterJog.name);
    await H.prepareManualControl(page);
    const p0 = await livePosition(page);
    // Where the 20 mm jog ends, in the recording's coordinates (from Zero length):
    // 20 mm from the target the machine holds.
    const jogEnd = await page.evaluate(() => {
      const s = globalThis.__madLive?.latest();
      return s ? s.machineSetpoint + 20 - (s.machinePosition - s.samplePosition) : null;
    });
    const read = await logMark(page, 'HIL-PROGRAMS TEST-18');
    const tJog = await pageNow(page);
    await pressJog(page, H, 20, 2);
    await until(page, 'the jog moving 0.2 mm', async () => ((await livePosition(page)) - p0 > 0.2 ? true : null), { timeoutMs: 5000 });
    // The runner kept its selection: Control was not left.
    const pAtRun = await livePosition(page);
    const tRun = await pageNow(page);
    const name = await startRun(page, read);
    await settledPhase(page, name);
    const message = await runnerMessage(page);
    c.fact(`Run pressed ${ms(tRun - tJog)} into the jog, ${mm(pAtRun - p0)} along it; runner '${message}'`);
    const accepted = /started\.|finished\./.test(message);
    if (!accepted) {
      await H.awaitRest(page);
      return { status: 'FAIL', note: `Run was refused while the jog moved (expected: accepted, the test queued behind the jog): ${c.facts().join('; ')}` };
    }
    const done = await awaitCompleted(page, name, 45_000);
    c.expect(done, `the run never completed within 45 s: ${await stuck(page, read, name)}`);
    if (!done) return c.verdict();
    const csv = await downloadCsv(page, 'HIL-PROGRAMS', name, H.RUN_WAIT_MS);
    const s = parseRunCsv(csv);
    let hi = s.sp[0];
    let iProg = -1;
    for (let i = 0; i < s.n; i += 1) {
      if (s.sp[i] > hi) hi = s.sp[i];
      else if (s.sp[i] < hi - 0.01) {
        iProg = i;
        break;
      }
    }
    const firstSlope = slope(s.t, s.pos, 0.05, 0.55);
    const tProg = iProg >= 0 ? s.t[iProg] : NaN;
    const risen = iProg >= 0 ? hi - s.sp[0] : NaN;
    const facts = `${c.facts().join('; ')}; the recording (${s.n} rows) opens moving at ${firstSlope.toFixed(2)} mm/s ` +
      `(rows 0.05-0.55 s), its setpoint rises ${mm(risen)} more, and the program's first move starts ${tProg.toFixed(2)} s in`;
    // As designed (DQ-8): the firmware queues the test behind the accepted jog, so the jog
    // finishes its 20 mm (the setpoint peaks at the jog's end) before the program's
    // first move; the recording starts with the jog's tail.
    if (!(Number.isFinite(hi) && jogEnd !== null && Math.abs(hi - jogEnd) <= 0.01)) {
      return {
        status: 'FAIL',
        note: `the jog did not finish before the program's first move (the setpoint peaked at ${mm(hi)}, the jog ends at ${mm(jogEnd)}): ${facts}`,
      };
    }
    return `Run accepted mid-jog, the test queued behind it: ${facts}`;
  }

  /**
   * TEST-01 and TEST-22: Run double-clicked with the limit dialog and without,
   * the page reloaded mid-test, then Run pressed again the moment it is pressable.
   */
  async function oneTestAtATime(page, book) {
    const a = { problems: [], facts: [] };
    const fact = (s) => a.facts.push(s);
    const problem = (s) => a.problems.push(s);

    // ── A double-click with the limit dialog: the second click lands on the overlay ──
    await ensureIdle(page);
    await selectProfiles(page, SAMPLE_BIG.serial, P.long.name);
    const issues = await limitIssues(page);
    const namesBefore0 = await runNames(page);
    const read0 = await logMark(page, 'HIL-PROGRAMS TEST-01 dblclick dialog');
    await runButton(page).dblclick();
    await waitPageTime(page, 1500);
    const es0 = await read0();
    const dialogOpen = await page.getByTestId('run-anyway').count();
    const new0 = (await runNames(page)).filter((n) => !namesBefore0.includes(n));
    fact(`with a warning (${issues.map((i) => i.id).join(', ')}): the double-click left the dialog ${dialogOpen ? 'OPEN' : 'closed'}, ` +
      `${new0.length} new row(s), ${tagged(es0, 'proto', 'test-program').length} program(s) logged`);
    if (!issues.length || dialogOpen || new0.length || tagged(es0, 'proto', 'test-program').length) {
      problem(`with a limit warning the double-click did not just open and close 'Run past the limits?' (issues ${JSON.stringify(issues.map((i) => i.id))}, ` +
        `dialog ${dialogOpen ? 'still open' : 'closed'}, ${new0.length} new row(s))`);
    }
    if (dialogOpen) await page.keyboard.press('Escape');

    // ── The double-click without one ──
    await selectProfiles(page, SAMPLE.serial, P.long.name);
    const namesBefore = await runNames(page);
    await installRunProbe(page);
    const read = await logMark(page, 'HIL-PROGRAMS TEST-01 dblclick');
    await runButton(page).filter({ hasText: 'Run test' }).waitFor({ timeout: DEVICE_WAIT_MS });
    if (await runButton(page).isDisabled()) throw new Error('HARNESS: Run test is disabled before the double-click');
    await runButton(page).dblclick({ force: true });
    const name = await until(page, 'the run program being logged', async () => tagged(await read(), 'proto', 'test-program')[0]?.msg ?? null);
    await runner(page).getByText(`Test ${name} started.`).waitFor({ timeout: DEVICE_WAIT_MS });
    const tStart = tagged(await read(), 'proto', 'test-started')[0]?.t;
    const runningLabel = await runButton(page).filter({ hasText: 'Test running…' }).waitFor({ timeout: 4000 }).then(() => true, () => false);
    const runningDisabled = runningLabel ? await runButton(page).isDisabled() : null;
    await waitPageTime(page, 1200);
    const es = await read();
    const probe = await readRunProbe(page);
    const newNames = (await runNames(page)).filter((n) => !namesBefore.includes(n));
    const runs = tx(es, 'WRITE_TEST_RUN').length;
    const started = tagged(es, 'proto', 'test-started').length;
    const reached = probe?.clicks.length ?? NaN;
    fact(`no warning: ${reached} press(es) reached the button, ${newNames.length} History row(s) [${newNames.join(', ')}], ${runs} WRITE_TEST_RUN, ${started} test-started`);
    if (newNames.length !== 1 || runs !== 1 || started !== 1) {
      problem(`the double-click started more than one test: ${newNames.length} rows, ${runs} WRITE_TEST_RUN, ${started} test-started`);
    }
    if (!runningLabel || runningDisabled !== true) {
      problem(`while the test ran the button did not read 'Test running…' and disabled (label seen: ${runningLabel}, disabled ${runningDisabled})`);
    } else {
      fact("once the state poll saw the test, the button read 'Test running…', disabled");
    }
    const click0 = probe?.clicks[0]?.t;
    const firstRunning = probe?.button.find((b) => b.s.startsWith('Test running…'))?.t;
    const openWindow = (probe?.button ?? []).find((b) => b.s === 'Run test|enabled' && click0 !== undefined && b.t > click0 && (firstRunning === undefined || b.t < firstRunning));
    const labels = (probe?.button ?? []).filter((b) => click0 !== undefined && b.t >= click0 - 1).map((b) => `${b.s}@+${ms(b.t - click0)}`);
    fact(`button after the press: ${labels.join(' → ')}${tStart && click0 ? `; TEST_RUN ACKed at +${ms(tStart - click0)}` : ''}`);
    if (openWindow) {
      problem(
        `BUG-18: the button read 'Run test' and was pressable from +${ms(openWindow.t - click0)} (after TEST_RUN was ACKed and the firmware ` +
          `was running the test) until +${ms((firstRunning ?? NaN) - click0)}, when the 1 Hz state poll first saw it ` +
          '(TestRunner.tsx:264: disabled follows the polled testRunning and the local busy flag, which clears when the start resolves)',
      );
    }

    // ── The reload, mid-test (TEST-22, and the end of TEST-01) ──
    const r = {};
    try {
      r.before = { pos: await livePosition(page), st: await machineState(page), status: await runStatus(page, name) };
      r.reloadAt = await pageNow(page);
      say(`TEST-22: reloading ${ms(r.reloadAt - tStart)} into ${name} (7 s)`);
      await page.evaluate(async () => {
        const { useStore } = await import('/src/store/useStore.ts');
        useStore.getState().setUnsavedWork(null);
      });
      await page.reload();
      await page.locator('.dot.connected').waitFor({ timeout: 15_000 });
      await awaitResponding(page);
      r.backAt = await pageNow(page);
      await gotoControl(page);
      await runButton(page).waitFor({ timeout: DEVICE_WAIT_MS });
      await until(page, 'a machine state after the reload', async () => machineState(page), { timeoutMs: 5000 });
      r.button = await buttonState(page);
      r.st = await machineState(page);
      const live0 = await liveClock(page);
      await waitPageTime(page, 1500);
      r.motion = await liveSpan(page, live0);
      await gotoRuns(page);
      const row = rowOf(page, name);
      await row.waitFor({ timeout: DEVICE_WAIT_MS });
      r.badge = await badgeOf(page, name);
      r.markDone = await row.getByTestId('mark-completed').count();
      r.markFailed = await row.getByTestId('mark-error').count();
      r.stRunning = (await machineState(page))?.testRunning;
      // Past the program's end (7 s from its start) and the poll after it.
      const tEnd = await until(page, 'the machine reporting the test idle', async () => {
        const st = await machineState(page);
        return st && !st.testRunning ? pageNow(page) : null;
      }, { timeoutMs: 15_000 }).catch(() => null);
      r.badgeLater = await until(page, `${name} completed by itself`, async () => {
        const b = await badgeOf(page, name);
        return b === 'completed' ? b : null;
      }, { timeoutMs: 4000 }).catch(() => badgeOf(page, name));
      r.completedAfterIdle = tEnd ? (await pageNow(page)) - tEnd : null;
      r.record = await runStatus(page, name);
      const reloadFacts =
        `reloaded ${ms(r.reloadAt - tStart)} into ${name} with the machine at ${mm(r.before.pos)} (${JSON.stringify(r.before.st)}, row '${r.before.status}'); ` +
        `back Responding ${ms(r.backAt - r.reloadAt)} later; then: button '${r.button?.label}' ${r.button?.disabled ? 'disabled' : 'enabled'}, ` +
        `machine ${JSON.stringify(r.st)}, position ${mm(r.motion.first)} → ${mm(r.motion.last)} over 1.5 s (span ${mm(r.motion.span)}); ` +
        `row '${r.badge}' with Mark done ${r.markDone ? 'shown' : 'missing'}, Mark failed ${r.markFailed ? 'shown' : 'missing'} while the machine reported testRunning ${r.stRunning}; ` +
        `after the machine went idle the row reads '${r.badgeLater}' (record '${r.record}')`;
      await book.judge('HIL-TEST-22', async () => {
        const bad = [];
        if (!(r.motion.span > 0.05)) bad.push('the machine did not keep moving across the reload');
        if (!(r.button?.label === 'Test running…' && r.button.disabled)) bad.push(`Run test read '${r.button?.label}' ${r.button?.disabled ? 'disabled' : 'enabled'}`);
        if (!(r.badge === 'running' && r.markDone === 1 && r.markFailed === 1)) bad.push(`the row was '${r.badge}' (Mark done ${r.markDone}, Mark failed ${r.markFailed}) while the machine ran`);
        if (r.badgeLater !== 'completed') bad.push(`after the machine went idle the row reads '${r.badgeLater}' (want 'completed' by itself, the stale-run cleanup)`);
        if (bad.length) return { status: 'FAIL', note: `${bad.join('; ')}: ${reloadFacts}` };
        return `the machine kept moving and the reloaded app shows the test; the row stayed 'running' with Mark done/failed, then completed by itself: ${reloadFacts}`;
      });
      if (!(r.button?.label === 'Test running…' && r.button?.disabled)) {
        problem(`after a reload mid-test Run test read '${r.button?.label}' ${r.button?.disabled ? 'disabled' : 'enabled'} (want 'Test running…' disabled)`);
      } else {
        fact("after a reload mid-test Run test read 'Test running…', disabled");
      }
    } catch (err) {
      throw new Error(`the reload mid-test failed: ${err.message} [double-click: ${a.problems.join('; ') || 'held'}; ${a.facts.join('; ')}]`);
    }

    // ── A second press the moment Run is pressable again (the end of TEST-01) ──
    try {
      await ensureIdle(page);
      await selectProfiles(page, SAMPLE.serial, P.long.name);
      const namesBefore2 = await runNames(page);
      await installRunProbe(page, { secondClickWithinMs: 500 });
      const read2 = await logMark(page, 'HIL-PROGRAMS TEST-01 second press');
      await press(runButton(page));
      await until(page, 'the run program being logged', async () => tagged(await read2(), 'proto', 'test-program')[0]?.msg ?? null);
      await waitPageTime(page, 3000);
      const probe2 = await readRunProbe(page);
      const second = probe2?.second;
      if (second && !second.skipped) {
        const tStop = await pageNow(page);
        await press(page.getByTestId('estop'));
        await waitPageTime(page, 4000);
        const es2 = await read2();
        const names2 = (await runNames(page)).filter((n) => !namesBefore2.includes(n));
        const runTx = tx(es2, 'WRITE_TEST_RUN');
        const runAcks = acks(es2, 'WRITE_TEST_RUN');
        const started2 = tagged(es2, 'proto', 'test-started').length;
        const statuses = [];
        for (const n of names2) statuses.push(`${n} '${await runStatus(page, n)}'`);
        const lastTx = runTx[runTx.length - 1];
        const silentAfter = lastTx ? tagged(es2, 'proto', 'timeout').filter((e) => e.t > lastTx.t).length : 0;
        const stopRes = tagged(es2, 'store', 'estop-result').filter((e) => e.t >= tStop).map((e) => e.data?.acknowledged);
        fact(
          `a second press ${ms(second.afterMs)} after the first, the moment the button read '${second.label}': ` +
            `${names2.length} History rows [${statuses.join(', ')}], ${runTx.length} WRITE_TEST_RUN (${runAcks.length} ACKed), ${started2} test-started, ` +
            `then ${silentAfter} protocol timeouts after the last TEST_RUN; STOP acknowledged ${JSON.stringify(stopRes)}`,
        );
        if (runTx.length > 1 || names2.length > 1) {
          const wedged = runAcks.length < runTx.length && stopRes.length > 0 && stopRes.every((x) => x === false);
          problem(
            `BUG-18: a second press ${ms(second.afterMs)} after the first started a second test (${runTx.length} WRITE_TEST_RUN, rows ${statuses.join(', ')})` +
              (wedged ? '; BUG-1: the firmware never answered the second TEST_RUN and went silent, STOP not acknowledged' : ''),
          );
        }
      } else {
        fact(`the button was not pressable again within 500 ms of the first press (${second ? `${ms(second.afterMs)}, '${second.label}'` : 'never'}): no second press`);
      }
      await safeStop(page);
    } catch (err) {
      await safeStop(page);
      fact(`HARNESS: the second-press probe could not finish (${err.message}); TEST-01 is judged on the double-clicks and the reload`);
    }

    await book.judge('HIL-TEST-01', async () => {
      if (a.problems.length) return { status: 'FAIL', note: `${a.problems.join('; ')} [${a.facts.join('; ')}]` };
      return a.facts.join('; ');
    });
  }

  // ── HIL-PROGRAMS-2 ──

  /** Start the selected run; wait `budgetMs` for completion; what happened. */
  async function runShort(page, motionName, budgetMs, { sample = SAMPLE.serial } = {}) {
    await ensureIdle(page);
    await selectProfiles(page, sample, motionName);
    const read = await logMark(page, `HIL-PROGRAMS-2 ${motionName}`);
    const t0 = await pageNow(page);
    const live0 = await liveClock(page);
    const r = await startOnControl(page);
    const name = r.name;
    const message = r.message;
    const started = r.started;
    const done = started ? await awaitCompleted(page, name, budgetMs) : false;
    const tDone = await pageNow(page);
    await until(page, 'the machine idle', async () => {
      const st = await machineState(page);
      return st && !st.testRunning ? st : null;
    }, { timeoutMs: 10_000 }).catch(() => null);
    const es = await read();
    const motion = await liveSpan(page, live0);
    const notes = await notificationsSince(page, t0);
    const startedE = tagged(es, 'proto', 'test-started')[0];
    return {
      name,
      message,
      started,
      asked: r.asked,
      done,
      afterMs: tDone - t0,
      fromAckMs: startedE ? tDone - startedE.t : NaN,
      status: await runStatus(page, name),
      complete: tagged(es, 'proto', 'notification').find((e) => String(e.msg).trim() === 'Test Complete!'),
      sawRunning: tagged(es, 'store', 'machine-state').some((e) => e.data?.testRunning === true),
      started_: startedE,
      fw: firmwareSaid(es),
      motion,
      warnings: notes.filter((n) => n.type === 'WARN' || n.type === 'ERROR'),
      stuckMsg: /has run ~/.test(await runnerMessage(page)),
      t0,
      read,
    };
  }

  /**
   * The runner's refusal of a motion profile that cannot run as written
   * (motionProfileProblems): with `motionName` selected, what
   * [data-testid=legacy-profile] lists, whether Run test and Preview G-code
   * are disabled, and the test frames sent while it is shown (a click on the
   * disabled Run included).
   */
  async function runnerRefusal(page, motionName, { sample = SAMPLE.serial } = {}) {
    await ensureIdle(page);
    await selectProfiles(page, sample, motionName);
    const read = await logMark(page, `HIL-PROGRAMS-2 refused ${motionName}`);
    const box = page.getByTestId('legacy-profile');
    const shown = await box.waitFor({ timeout: 3000 }).then(() => true, () => false);
    const title = shown ? ((await box.locator('.limit-warnings-title').textContent()) ?? '').trim() : '';
    const items = shown ? (await box.locator('li').allInnerTexts()).map((t) => t.trim()) : [];
    const run = await buttonState(page);
    const previewDisabled = await runner(page).getByRole('button', { name: 'Preview G-code' }).isDisabled();
    await page.evaluate(() => document.querySelector('[data-testid="run-test"]')?.click());
    await waitPageTime(page, 1500);
    const sent = tagged(await read(), 'proto', 'tx')
      .map((e) => String(e.msg).split('(')[0])
      .filter((m) => /^WRITE_(TEST_|SAMPLE_PROFILE|MOTION_ENABLE)/.test(m));
    return { shown, title, items, runDisabled: run?.disabled === true, previewDisabled, sent };
  }

  /** Expect `r` (runnerRefusal) to list `item` with Run and Preview disabled and nothing sent. */
  function expectRefused(c, what, r, item) {
    const ok = r.shown && r.title === "This motion profile can't be run" && r.items.includes(item) && r.runDisabled && r.previewDisabled && r.sent.length === 0;
    c.expect(
      ok,
      `${what}: the runner showed ${r.shown ? `'${r.title}' ${JSON.stringify(r.items)}` : 'no refusal'} (want '${item}'), Run test ` +
        `${r.runDisabled ? 'disabled' : 'ENABLED'}, Preview G-code ${r.previewDisabled ? 'disabled' : 'ENABLED'}, frames sent ${JSON.stringify(r.sent)}`,
      `${what}: '${item}' under "This motion profile can't be run", Run test and Preview disabled, nothing sent`,
    );
  }

  /** Discard what the editor holds, so leaving #/create asks nothing. */
  const dropEditorWork = (page) =>
    page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      useStore.getState().setUnsavedWork(null);
    });

  /**
   * TEST-09: a linear move at velocity 0, first as the profile's first move,
   * then after a 0.5 mm move: marked in the editor, refused in the runner
   * (Run test and Preview disabled, nothing sent); a new move defaults to
   * velocity 5; and a raw F0 move that reaches the firmware is refused there.
   */
  async function zeroVelocity(page) {
    const c = claims();
    const WANT = 'a linear move needs a velocity above 0 mm/s';
    const ed = await editorView(page, P.f0.name);
    c.expect(
      ed.faults.includes(WANT),
      `editor: no '${WANT}' mark (rows ${JSON.stringify(ed.rows)}, marks ${JSON.stringify(ed.faults)})`,
      `editor marks '${WANT}'`,
    );
    // A new move's velocity.
    await press(page.getByRole('button', { name: '+ Add move' }).first());
    await waitPageTime(page, 200);
    const newVel = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('.set-card')][0]?.querySelectorAll('.move-row') ?? [];
      const last = rows[rows.length - 1];
      const lab = last ? [...last.querySelectorAll('label.field')].find((l) => /Velocity/.test(l.textContent ?? '')) : null;
      return lab?.querySelector('input')?.value ?? null;
    });
    c.expect(Number(newVel) === 5, `a new move's Velocity reads ${JSON.stringify(newVel)} (want 5)`, 'a new move defaults to Velocity 5');
    await dropEditorWork(page);
    for (const [what, profile, item] of [
      ['F0 first', P.f0, `Set 1, move 1: ${WANT}`],
      ['F0 after a 0.5 mm move', P.f0b, `Set 1, move 2: ${WANT}`],
    ]) {
      expectRefused(c, what, await runnerRefusal(page, profile.name), item);
    }
    // A raw F0 move, past the app, reaching the firmware.
    await ensureIdle(page);
    const read = await logMark(page, 'HIL-PROGRAMS-2 TEST-09 raw F0');
    const t0 = await pageNow(page);
    const live0 = await liveClock(page);
    const id = `F0${String(Date.now()).slice(-4)}`;
    const gauge = (await H.readoutNum(page, 'Machine Position')) - (await H.readoutNum(page, 'Sample Position'));
    const res = await page.evaluate(async ({ id, gauge }) => {
      const { deviceClient } = await import('/src/device/session.ts');
      await deviceClient.setMotionEnabled(true);
      try {
        return JSON.parse(JSON.stringify(await deviceClient.runTest({ gcode: ['G90', 'G1 X5 F0', 'G4 P500', 'G122'], gcodeId: id, testDataId: id, gaugeLengthMm: gauge })));
      } catch (e) {
        return { error: e.message };
      }
    }, { id, gauge });
    const said = await until(page, 'the firmware ending the raw F0 test', async () => {
      const n = firmwareSaid(await read());
      return n.some((m) => /Test aborted|Test Complete/.test(m)) ? n : null;
    }, { timeoutMs: 15_000 }).catch(async () => firmwareSaid(await read()));
    await until(page, 'the machine idle', async () => {
      const st = await machineState(page);
      return st && !st.testRunning ? st : null;
    }, { timeoutMs: 10_000 }).catch(() => null);
    const motion = await liveSpan(page, live0);
    const warns = (await notificationsSince(page, t0)).filter((n) => n.type === 'WARN' || n.type === 'WARNING');
    const refusedWarn = warns.some((n) => /^Move refused: its speed is 0/.test(n.msg)) || said.some((m) => /^Move refused: its speed is 0/.test(m));
    const aborted = said.some((m) => /^Test aborted: move refused/.test(m));
    c.expect(
      refusedWarn && aborted && motion.span < 0.01,
      `raw 'G1 X5 F0' (${id}, start ${JSON.stringify(res)}): firmware said ${JSON.stringify(said)}, warnings ${JSON.stringify(warns.map((w) => w.msg))}, ` +
        `encoder span ${mm(motion.span)} (want 'Move refused: its speed is 0', 'Test aborted: move refused', nothing moving)`,
      `raw 'G1 X5 F0' reaching the firmware: ${JSON.stringify(said)}, span ${mm(motion.span)}`,
    );
    return c.verdict();
  }

  /** TEST-26: sines with zero frequency or amplitude are marked and refused; Executions cannot be 0. */
  async function zeroWaveforms(page) {
    const c = claims();
    for (const [what, profile, wantReadout, want] of [
      ['frequency 0', P.waveF0, '~0.0 mm/s · 0 mm/s² peak · 0.00 s per cycle', 'a sine needs a frequency above 0 Hz'],
      ['amplitude 0', P.waveA0, '~0.0 mm/s · 0 mm/s² peak · 5.00 s per cycle', 'a sine needs an amplitude other than 0 mm'],
    ]) {
      const ed = await editorView(page, profile.name);
      const waveRow = ed.rows.find((r) => /Amplitude/i.test(r)) ?? ed.rows[0];
      const readout = /~[\d.]+ mm\/s · [\d.]+ mm\/s² peak · [\d.]+ s per cycle[^⠿✕]*/.exec(waveRow ?? '')?.[0]?.trim() ?? '';
      c.expect(readout.startsWith(wantReadout), `${what}: the editor reads '${readout}' (want '${wantReadout}')`, `${what}: editor '${readout}'`);
      c.expect(ed.faults.includes(want), `${what}: the editor has no '${want}' mark (marks ${JSON.stringify(ed.faults)})`, `${what}: editor marks '${want}'`);
      await dropEditorWork(page);
      expectRefused(c, what, await runnerRefusal(page, profile.name), `Set 1, move 1: ${want}`);
    }
    // Executions: the editor's minimum is 1.
    await page.goto(`${APP_URL}#/about`);
    await page.goto(`${APP_URL}#/create`);
    const exec = page.locator('label.field', { hasText: 'Executions' }).locator('input').first();
    await exec.click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('0');
    await page.locator('label.field', { hasText: /^\s*Name/ }).locator('input').first().click();
    const settled = await exec.inputValue();
    c.expect(settled === '1', `Executions 0 settled to '${settled}' (want 1, the minimum)`, `Executions 0 settles to ${settled} (zero cycles cannot be authored)`);
    await dropEditorWork(page);
    return c.verdict();
  }

  /**
   * TEST-08: 0.5 mm at 5 mm/s, a move to where the machine is, and a single
   * 0 ms dwell each complete within about 4 s of their start ACK; a profile
   * whose set has no moves is refused in the runner and sends nothing.
   */
  async function shortPrograms(page) {
    const c = claims();
    await H.zeroLength(page);
    expectRefused(c, 'a set with no moves', await runnerRefusal(page, P.empty.name), 'Set 1 has no moves');
    const cases = [
      ['an absolute move to the current position', P.here, false],
      ['a single 0 ms dwell (G4 P0)', P.dwell0, false],
      ['0.5 mm at 5 mm/s', P.short, true],
    ];
    for (const [what, profile, moves] of cases) {
      const r = await runShort(page, profile.name, 10_000);
      const facts = `${what} (${r.name}): runner '${r.message}', row '${r.status}' ${r.done ? `completed ${ms(r.fromAckMs)} after its start ACK` : 'after 10 s'}; ` +
        `firmware said ${JSON.stringify(r.fw)}${r.complete && r.started_ ? ` ${ms(r.complete.t - r.started_.t)} after TEST_RUN was ACKed` : ''}; ` +
        `the state poll ${r.sawRunning ? 'saw' : 'never saw'} testRunning; position span ${mm(r.motion.span)}; stuck-run message ${r.stuckMsg ? 'SHOWN' : 'none'}`;
      c.expect(r.done && r.fromAckMs <= 4500 && !r.stuckMsg, `${facts}: not 'completed' within about 4 s of its start ACK`, facts);
      if (moves) c.expect(Math.abs(r.motion.span - 0.5) < 0.05, `${what}: moved ${mm(r.motion.span)}, not 0.5 mm`);
      else c.expect(r.motion.span < 0.01, `${what}: moved ${mm(r.motion.span)}`);
      if (r.done) {
        const d = await downloadRow(page, r.name, { timeoutMs: 30_000, artifact: `HIL-PROGRAMS-2_${r.name}.csv` });
        const rec = await runRecord(page, r.name);
        const rows = d.csv ? d.csv.trim().split('\n').length - 1 : 0;
        if (d.outcome === 'empty') {
          c.expect(rec?.status === 'error' && rec?.errorMessage === 'The machine recorded no data for this run. The test most likely failed to start or stopped straight away.',
            `${what}: Download found no data but the row reads '${rec?.status}' with ${JSON.stringify(rec?.errorMessage)}`,
            `${what}: Download found no data → row 'error', '${rec?.errorMessage?.slice(0, 50)}…'`);
        } else {
          c.expect(d.ok && rows > 0, `${what}: Download ended '${d.outcome}' (${d.msg ?? ''})`, `${what}: downloaded ${rows} rows`);
        }
      }
    }
    return c.verdict();
  }

  /** LIMIT-08: programs the codec cannot carry are refused before upload. */
  async function refusedPrograms(page) {
    const c = claims();
    const codec = await page.evaluate(async () => {
      const { validateMove, MOVE_FIELD_RANGE } = await import('/src/domain/gcode.ts');
      const { encodeMove, decodeMove } = await import('/src/protocol/generated/protoemb.ts');
      const tryMove = (x) => {
        try {
          validateMove({ g: 1, x, f: 1, p: 0 });
          return 'ok';
        } catch (e) {
          return e.message;
        }
      };
      const max = MOVE_FIELD_RANGE.x.max;
      return { max, atMax: tryMove(max), roundTrip: decodeMove(encodeMove({ g: 1, x: max, f: 1, p: 0 })).x, above: tryMove(max + 0.001), at3994: tryMove(3994) };
    });
    c.expect(
      codec.atMax === 'ok' && Math.abs(codec.roundTrip - codec.max) < 1e-6 && codec.above !== 'ok' && codec.at3994 === 'ok',
      `the codec edge is off: ${JSON.stringify(codec)}`,
      `X ${codec.max} (the maximum) validates and decodes back as ${codec.roundTrip}; X ${(codec.max + 0.001).toFixed(3)} is refused; X 3994 alone is in range`,
    );
    // A gauge length: jog 1 mm up and zero the length there.
    await H.prepareManualControl(page);
    await pressJog(page, H, 1, 2);
    await H.settleMotion(page, { setpointWas: null });
    await page.getByRole('button', { name: 'Zero length', exact: true }).click();
    await H.awaitReadoutNear(page, 'Sample Position', 0, { eps: 0.0005 });
    const gauge = (await H.readoutNum(page, 'Machine Position')) - (await H.readoutNum(page, 'Sample Position'));
    c.fact(`gauge length ${mm(gauge)}`);
    for (const rcase of REFUSED) {
      if (rcase.runner) {
        expectRefused(c, rcase.what, await runnerRefusal(page, rcase.profile.name, { sample: GUARD.serial }), rcase.runner);
        continue;
      }
      await selectProfiles(page, GUARD.serial, rcase.profile.name);
      const issues = (await limitIssues(page)).map((i) => i.id);
      const read = await logMark(page, `HIL-PROGRAMS-2 LIMIT-08 ${rcase.what}`);
      const live0 = await liveClock(page);
      const r = await startOnControl(page);
      if (r.started) await safeStop(page);
      await waitPageTime(page, 3000);
      const es = await read();
      const motion = await liveSpan(page, live0);
      const status = await runStatus(page, r.name);
      const failed = tagged(es, 'proto', 'test-failed');
      const started = tagged(es, 'proto', 'test-started');
      const runs = tx(es, 'WRITE_TEST_RUN');
      const m = rcase.message.exec(r.message ?? '');
      let gaugeOk = true;
      if (rcase.gauge && m) gaugeOk = Math.abs(Number(m[1]) - rcase.gauge - gauge) < 0.002;
      const wantIssues = rcase.issues.every((id) => issues.includes(id));
      const askedOk = rcase.issues.length ? Array.isArray(r.asked) && r.asked.length > 0 : true;
      const ok = m && gaugeOk && wantIssues && askedOk && status === 'error' && failed.length === 1 && started.length === 0 && runs.length === 0 && motion.span < 0.01;
      const facts = `${rcase.what} (${r.name}): limit-warnings ${JSON.stringify(issues)}${r.asked ? ', asked' : ''}; '${r.message}'; row '${status}'; ` +
        `log test-failed ${failed.length}, test-started ${started.length}, WRITE_TEST_RUN ${runs.length}; position span ${mm(motion.span)} over ${motion.n} samples in 3 s`;
      c.expect(ok, `${facts}${rcase.gauge && m && !gaugeOk ? ` (X ${m[1]} is not ${rcase.gauge} + the ${mm(gauge)} gauge length)` : ''}${wantIssues ? '' : ` (want limit-warnings ${JSON.stringify(rcase.issues)})`}`, facts);
    }
    return c.verdict();
  }

  // ── HIL-PROGRAMS-LONG ──

  /**
   * TEST-21: the 300-move program with the ACK of its third batch lost on the
   * way back (the board got the batch; the app retries it), then the 300- and
   * 4000-move programs with nothing lost.
   */
  async function longPrograms(page) {
    const c = claims();
    const runs = [
      { what: "300 moves, the 3rd batch's ACK lost", profile: P.stair300, targets: STAIR_300, peak: 15, step: 0.1, lostAck: 3, download: false },
      { what: '300 moves', profile: P.stair300, targets: STAIR_300, peak: 15, step: 0.1, lostAck: 0, download: true },
      { what: '4000 moves', profile: P.stair4000, targets: STAIR_4000, peak: 10, step: 0.01, lostAck: 0, download: true },
    ];
    for (const run of runs) {
      const { what, profile, targets, peak, step, lostAck, download } = run;
      const records = profile.moves.length + 2;
      await ensureIdle(page);
      await H.zeroLength(page);
      await selectProfiles(page, SAMPLE.serial, profile.name);
      await installRunProbe(page);
      const read = await logMark(page, `HIL-PROGRAMS-LONG ${what}`);
      const t0 = await pageNow(page);
      const live0 = await liveClock(page);
      if (lostAck) {
        const armed = await armAckDrop(page, lostAck);
        if (!armed) throw new Error('HARNESS: the ACK-drop tap is not installed');
      }
      const r = await startOnControl(page, { timeoutMs: 90_000 });
      const name = r.name;
      const message = r.message;
      const es1 = await until(page, 'the start logged', async () => {
        const es = await read();
        return tagged(es, 'proto', 'test-started').length || tagged(es, 'proto', 'test-failed').length ? es : null;
      }, { timeoutMs: 5000 }).catch(() => read());
      const program = tagged(es1, 'proto', 'test-program')[0];
      const uploaded = tagged(es1, 'proto', 'test-uploaded')[0];
      const done1 = tagged(es1, 'proto', 'upload-done')[0];
      const started = tagged(es1, 'proto', 'test-started')[0];
      const probe = await readRunProbe(page);
      const click0 = probe?.clicks[0]?.t ?? t0;
      const during = (probe?.button ?? []).filter((b) => b.t > click0 && started && b.t <= started.t);
      const labels = [...new Set(during.map((b) => b.s))];
      const wantBatches = Math.ceil(records / 32);
      const retries = tagged(es1, 'proto', 'upload-retry');
      const nacks = tagged(es1, 'proto', 'nack').filter((e) => String(e.msg).startsWith('WRITE_TEST_MOVE('));
      const timeouts = tagged(es1, 'proto', 'timeout');
      const runnerOk = r.started;
      c.expect(runnerOk, `${what}: the runner said '${message}'`);
      c.expect(program?.data?.lines === records, `${what}: the program has ${program?.data?.lines} lines, not ${records} (HARNESS)`);
      c.expect(
        done1?.data?.batches === wantBatches && done1?.data?.waveforms === 0,
        `${what}: upload-done ${JSON.stringify(done1?.data ?? null)}, not batches=${wantBatches}`,
        `${what}: upload-done batches=${done1?.data?.batches} (${records} records) in ${uploaded ? ms(uploaded.data?.durMs) : '?'}`,
      );
      c.expect(
        labels.length > 0 && labels.every((l) => l === 'Starting…|disabled'),
        `${what}: during the upload the button read ${JSON.stringify(labels)}, not only 'Starting…' disabled`,
        `${what}: the button read only 'Starting…' (disabled) from the press to TEST_RUN`,
      );
      let retried = false;
      if (lostAck) {
        const tap = await tapState(page);
        retried = retries.length > 0;
        c.fact(
          `${what}: the tap dropped ${tap?.droppedMsgs} message(s) (${tap?.droppedRx} B) from the board right after batch ${lostAck} ` +
            `went out; the app logged ${retries.length} retr${retries.length === 1 ? 'y' : 'ies'} ` +
            `${JSON.stringify(retries.map((e) => `${e.msg} ${e.data?.reason}`))}`,
        );
        if (!retried) c.fact(`HARNESS: ${what}: no retry followed the tap, so this run checks no more than a clean one`);
      } else {
        c.fact(`${what}: ${retries.length} batch retr${retries.length === 1 ? 'y' : 'ies'}, ${nacks.length} TEST_MOVE NACK(s), ${timeouts.length} timeout(s) during the start`);
      }
      if (!runnerOk) continue;
      say(`TEST-21: ${what} (${name}) started; waiting for it to finish`);
      const done = await awaitCompleted(page, name, records > 1000 ? 240_000 : 120_000);
      const tDone = await pageNow(page);
      const notes = await notificationsSince(page, t0);
      const errs = notes.filter((n) => n.type === 'WARN' || n.type === 'ERROR');
      c.expect(done, `${what}: not completed (${await stuck(page, read, name)})`, `${what}: completed ${ms(tDone - (started?.t ?? t0))} after TEST_RUN`);
      c.expect(
        errs.length === 0,
        `${what}: the operator was shown ${JSON.stringify(errs.map((n) => `${n.type}: ${n.msg}`))}`,
        `${what}: nothing shown to the operator`,
      );
      const lt = await liveTargets(page, live0);
      const mono = staircaseMonotone(lt, { peak, last: targets[targets.length - 1], step });
      // Why a target stepped back, from what the upload logged.
      const nackFull = retries.filter((e) => /SD_QUEUE_FULL/.test(String(e.data?.reason ?? '')));
      const dupWhy = !mono.ok && retries.length
        ? (lostAck && retried && !nackFull.length
          ? ' — BUG-15: the retried batch ran a second time: the firmware appends every TEST_MOVE batch it ACKs and the worker resends the whole batch when an ACK does not arrive'
          : '') +
          (nackFull.length
            ? ' — NEW BUG: a batch NACKed SD_QUEUE_FULL was partly kept: the firmware pushes a batch move by move and NACKs at the first ' +
              'that does not fit, keeping those before it (app_messageSlave.c:295-309), and the worker resends the whole batch ' +
              '(DeviceSession.worker.ts uploadWithRetry), so those moves are in the program twice'
            : '')
        : '';
      if (lt.n >= 5990) {
        // The live ring holds the last 6000 samples (60 s): a longer run is judged on its recording.
        c.fact(`${what}: ran longer than the live ring holds (${lt.n} samples, 60 s); judged on the recording`);
      } else {
        c.expect(
          mono.ok,
          `${what}: the machine's targets did not climb to ${peak} mm and back once (${lt.n} live samples): ${mono.why}${dupWhy}`,
          `${what}: the machine's targets climbed to ${peak} mm and back without a step the wrong way (${lt.n} live samples)`,
        );
      }
      if (!download || !done) continue;
      let csv = null;
      try {
        csv = await downloadCsv(page, 'HIL-PROGRAMS-LONG', name, 150_000);
      } catch (err) {
        c.fact(`${what}: the recording could not be downloaded (${err.message}); judged on the live targets alone`);
        break;
      }
      const series = parseRunCsv(csv);
      const visit = crossesInOrder(series, targets, { backMm: step / 2 });
      c.expect(
        visit.ok,
        `${what}: the recording (${series.n} rows) does not pass the ${targets.length} targets once each in order: ${visit.why}${dupWhy}`,
        `${what}: the recorded setpoint passes all ${targets.length} targets once each, in order, never stepping back (${series.n} rows, last target at ` +
          `${visit.reachedAt?.[visit.reachedAt.length - 1]?.toFixed(2)} s)`,
      );
      if (visit.staleUm > 50) c.fact(`${what}: the recorded setpoint lags or leads the encoder by up to ${visit.staleUm.toFixed(0)} um while the moves are joined (see the bugs)`);
    }
    return c.verdict();
  }

  // ── HIL-PROGRAMS-VIEW ──

  /**
   * VIEW-05: on a fresh connect, Run test stays disabled with the
   * waiting-for-position text until the first live sample arrives; pressed
   * the moment it enables, the run records its gauge length, and the viewer
   * shows stress–strain for it (or, for a gauge length of 0, says why not).
   */
  async function gaugeBeforeFirstSample(page) {
    const c = claims();
    // A machine that boots fresh, then a page that has never connected.
    await connectToSil(page);
    await H.reboot(page);
    await chooseDataFolder(page);
    await seed(page, { samples: [SAMPLE], motions: [P.view] });
    await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      await useStore.getState().disconnect();
    });
    await page.goto(`${APP_URL}#/about`);
    await page.goto(`${APP_URL}#/control`);
    await page.getByText('Connect a device to see live data.').waitFor({ timeout: DEVICE_WAIT_MS });
    // From the connect on, in the page: pick the profiles the moment the
    // runner mounts; watch Run test while connected with no sample yet; press
    // it the moment it enables with the firmware handshake done.
    await page.evaluate(async ({ sampleId, motionId, waiting }) => {
      const { useStore } = await import('/src/store/useStore.ts');
      const { blocksMotion } = await import('/src/domain/firmwareCompat.ts');
      const now = () => performance.timeOrigin + performance.now();
      const W = { events: [], clicked: null, selected: null, noSample: { polls: 0, enabled: 0, waiting: 0, settled: 0, settledWaiting: 0, firstAt: null, lastAt: null } };
      globalThis.__view05 = W;
      const setSel = (sel, v) => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, v);
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      };
      let last = {};
      const timer = setInterval(() => {
        const s = useStore.getState();
        const t = now();
        const sig = { connection: s.connection, sample: Boolean(s.latestSample), responding: s.responding, compat: s.firmwareCompat?.kind ?? 'none' };
        for (const k of Object.keys(sig)) if (sig[k] !== last[k]) W.events.push({ t, e: `${k} ${sig[k]}` });
        last = sig;
        const btn = document.querySelector('[data-testid="run-test"]');
        const panel = btn?.closest('.panel');
        const sels = panel ? panel.querySelectorAll('select') : [];
        // The runner is on screen before the connect too (Control.tsx), and may
        // reset its selection as the link comes up: keep the profiles picked.
        if (sels.length >= 2 && sels[0].querySelector(`option[value="${sampleId}"]`) && sels[1].querySelector(`option[value="${motionId}"]`) &&
            (sels[0].value !== sampleId || sels[1].value !== motionId)) {
          setSel(sels[0], sampleId);
          setSel(sels[1], motionId);
          W.selected ??= { t, latestSampleNull: s.latestSample === null };
          W.reselected = (W.reselected ?? -1) + 1;
        }
        if (s.connection === 'connected' && s.latestSample === null && btn && W.selected) {
          const n = W.noSample;
          n.polls += 1;
          n.firstAt ??= t;
          n.lastAt = t;
          if (!btn.disabled) n.enabled += 1;
          const shows = (panel?.textContent ?? '').includes(waiting);
          if (shows) n.waiting += 1;
          // A render lags the store by a frame or so: judged 50 ms on.
          if (t - n.firstAt > 50) {
            n.settled += 1;
            if (shows) n.settledWaiting += 1;
          }
        }
        if (W.selected && !W.clicked && s.firmwareCompat && s.firmwareCompat.kind !== 'checking' && !blocksMotion(s.firmwareCompat) && btn && !btn.disabled) {
          W.clicked = { t, latestSampleNull: s.latestSample === null, responding: s.responding, prev: s.run?.testName ?? null };
          btn.click();
        }
        if (W.clicked) clearInterval(timer);
      }, 2);
    }, { sampleId: `s-${SAMPLE.serial}`, motionId: `m-${P.view.name}`, waiting: 'Waiting for the machine position, which gives the gauge length.' });
    const tConnect = await pageNow(page);
    await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      void useStore.getState().connect();
    });
    const W = await until(page, 'Run pressed once it enabled', async () => page.evaluate(() => (globalThis.__view05?.clicked ? globalThis.__view05 : null)), { timeoutMs: 30_000 })
      .catch(async (e) => {
        const seen = await page.evaluate(() => {
          const btn = document.querySelector('[data-testid="run-test"]');
          const sels = [...(btn?.closest('.panel')?.querySelectorAll('select') ?? [])].map((x) => x.value);
          return { w: globalThis.__view05, btn: btn ? { disabled: btn.disabled, text: btn.textContent } : null, sels, panel: (btn?.closest('.panel')?.textContent ?? '').slice(0, 300) };
        });
        throw new Error(`${e.message}: ${JSON.stringify(seen).slice(0, 1500)}`);
      });
    const timeline = W.events.map((e) => `${e.e} +${ms(e.t - tConnect)}`).join(', ');
    const n = W.noSample;
    c.fact(
      `connect: ${timeline}; profiles picked +${ms(W.selected.t - tConnect)}; connected with no sample for ` +
        `${n.polls ? ms(n.lastAt - n.firstAt) : '0 ms'} (${n.polls} polls: Run enabled in ${n.enabled}, waiting text in ${n.waiting}); ` +
        `Run pressed +${ms(W.clicked.t - tConnect)} (sample published ${W.clicked.latestSampleNull ? 'NOT YET' : 'already'})`,
    );
    c.expect(n.settled > 0, 'HARNESS: the profiles were not picked 50 ms before the first sample, so the no-sample window was not watched');
    c.expect(n.enabled === 0 && n.settledWaiting === n.settled,
      `before the first sample Run test was enabled in ${n.enabled} of ${n.polls} polls, and the waiting text shown in ${n.settledWaiting} of the ${n.settled} from 50 ms on`,
      'Run test disabled with the waiting text until the first sample');
    c.expect(!W.clicked.latestSampleNull, 'Run could be pressed before the first sample was published');
    const got = await H.awaitRunName(page, W.clicked.prev);
    if (!got.name) return { status: 'FAIL', note: `the run pressed once Run enabled did not start: runner '${got.message}'; ${c.facts().join('; ')}` };
    const name = got.name;
    const rec = await runRecord(page, name);
    const gauge = rec?.gaugeLengthMm;
    c.expect(Number.isFinite(gauge), `run ${name}: the record's gaugeLengthMm is ${JSON.stringify(gauge)}`, `run ${name}: record gaugeLengthMm ${gauge}`);
    const done = await awaitCompleted(page, name, 30_000);
    if (!done) return { status: 'FAIL', note: `${name} did not complete: ${await runnerMessage(page)}; ${c.facts().join('; ')}` };
    await downloadCsv(page, 'HIL-PROGRAMS-VIEW', name, H.RUN_WAIT_MS);
    await press(rowOf(page, name).getByRole('button', { name: 'View' }));
    await page.locator('h1', { hasText: name }).waitFor({ timeout: DEVICE_WAIT_MS });
    const usable = Number.isFinite(gauge) && gauge > 0;
    if (usable) {
      const drawn = await page.getByTestId('chart-stress-strain').waitFor({ timeout: DEVICE_WAIT_MS }).then(() => true, () => false);
      c.expect(drawn, `the viewer drew no stress–strain chart for a ${mm(gauge)} gauge length`, `the viewer draws stress–strain for the ${mm(gauge)} gauge length`);
    } else if (Number.isFinite(gauge)) {
      const said = ((await page.getByTestId('stress-strain-missing').textContent({ timeout: DEVICE_WAIT_MS }).catch(() => '')) ?? '').trim();
      const want = "No strain: this run's gauge length is not above zero.";
      c.expect(said === want, `the viewer says '${said}' for gauge length ${gauge} (want '${want}')`, `gauge length ${gauge}: the viewer says '${said}'`);
    }
    const gaugeRow = await page.evaluate(() => {
      const runPanel = [...document.querySelectorAll('.panel')].find((p) => p.querySelector('h2')?.textContent === 'Run');
      const rows = runPanel ? [...runPanel.querySelectorAll('tr')].map((tr) => (tr.innerText ?? '').replace(/\s+/g, ' ').trim()) : [];
      return rows.find((r) => /Gauge length/i.test(r)) ?? null;
    });
    c.expect(gaugeRow && !/Not recorded/.test(gaugeRow), `the viewer's Run table reads '${gaugeRow}'`, `viewer '${gaugeRow}'`);
    return c.verdict();
  }

  return [
    {
      id: 'HIL-PROGRAMS',
      name: 'Linear + sine + linear in order; Run during a jog; Run double-clicked, the page reloaded mid-test, a second press',
      opensProgrammingPort: true,
      async run() {
        await scenario(this.id, ['HIL-TEST-25', 'HIL-TEST-18', 'HIL-TEST-01', 'HIL-TEST-22'], async (page, book) => {
          await setUp(page, [P.mixed, P.afterJog, P.long], { samples: [SAMPLE, SAMPLE_BIG] });
          await book.judge('HIL-TEST-25', () => linearSineLinear(page));
          await book.judge('HIL-TEST-18', () => runDuringJog(page));
          await H.zeroLength(page);
          await oneTestAtATime(page, book);
        }, { rebootAfter: true });
      },
    },
    {
      id: 'HIL-PROGRAMS-2',
      name: 'F0 moves, zero waveforms, very short and empty programs, and programs the codec cannot carry',
      opensProgrammingPort: true,
      async run() {
        await scenario(this.id, ['HIL-TEST-09', 'HIL-TEST-26', 'HIL-TEST-08', 'HIL-LIMIT-08'], async (page, book) => {
          await setUp(
            page,
            [P.f0, P.f0b, P.waveF0, P.waveA0, P.here, P.dwell0, P.empty, P.short, ...REFUSED.map((r) => r.profile)],
            { samples: [SAMPLE, GUARD] },
          );
          await book.judge('HIL-TEST-09', () => zeroVelocity(page));
          await book.judge('HIL-TEST-26', () => zeroWaveforms(page));
          await book.judge('HIL-TEST-08', () => shortPrograms(page));
          await book.judge('HIL-LIMIT-08', () => refusedPrograms(page));
        }, { rebootAfter: true });
      },
    },
    {
      id: 'HIL-PROGRAMS-LONG',
      name: '300- and 4000-move programs upload in order and run each move once',
      async run() {
        await scenario(this.id, ['HIL-TEST-21'], async (page, book) => {
          await setUp(page, [P.stair300, P.stair4000]);
          await book.judge('HIL-TEST-21', () => longPrograms(page));
        }, { init: [installAckDropTap, BRIDGE_URL] });
      },
    },
    {
      id: 'HIL-PROGRAMS-VIEW',
      name: 'A run started at the firmware handshake, before a sample is published, viewed',
      async run() {
        await scenario(this.id, ['HIL-VIEW-05'], async (page, book) => {
          await book.judge('HIL-VIEW-05', () => gaugeBeforeFirstSample(page));
        }, { connect: false });
      },
    },
  ];
}
