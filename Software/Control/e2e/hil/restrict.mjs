/* global setTimeout, setInterval, clearInterval, performance */
/**
 * HIL-RESTRICT: the machine's RESTRICTED state on the real machine (see
 * e2e/hil/behaviours.json, HIL-LIMIT-03/04/14/15/17/18/19/20), on main
 * (#344's Control screen and run checks, two ports, protocol 4).
 *
 * The bench has no endstop, door or load, so the one restriction it can hold
 * is MACHINE_TENSION, by a profile trick: a Tensile Force Max below the load
 * cell's reading at rest (about -1.2 N on this bench). app_control compares
 * the untared machine force to it, signed, and reads the limit only at boot,
 * as app_motion reads Restricted Velocity (app_motion.c:665-666): so each
 * trick is written and the machine rebooted onto it with 'Reboot now' (the
 * control port has no reset line; motion-lib.mjs bootInto proves the restart
 * with the boot fingerprint and reads the profile back). The bench profile is
 * written back the same way in a finally on every path.
 *
 * One scenario, two tricks with the tension restriction held: Restricted
 * Velocity 2 (the cap on jogs and tests, its warning before Run, and what it
 * misses), then Restricted Velocity 0, the firmware's default (no cap on a
 * jog or a test, and no warning: HIL-LIMIT-14 and the last clause of
 * HIL-LIMIT-20, so that behaviour gets one verdict from one scenario).
 *
 * Speeds are measured on the live stream (`__madLive.latest()`, the
 * unrounded sample the chart plots, ~100 Hz): a straight-line fit over the
 * middle 60 % of a move's travel, so the ramps and the arrival never enter
 * the figure.
 *
 * What the bench cannot do is BLOCKED with what a person must do: the
 * endstop and door inputs (P19/P20/P21, active high) are not wired, and the
 * Tensile Max trick is on from boot, so nothing can turn a restriction on in
 * the middle of a move.
 */
import {
  newSilPage,
  connectToSil,
  press,
  enableMotion,
  chooseDataFolder,
  waitPageTime,
  pageClock,
  DEVICE_WAIT_MS,
} from '../fixtures.mjs';
import { CONTROL_URL, bootInto, restoreBench, motionOff, selectTest, runTest, banner, linear, sine } from './motion-lib.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Restricted Velocity written for the capped checks (mm/s, whole: the wire field is integer mm/s). */
const RESTRICTED_MM_S = 2;
/** The cap as the behaviours state it: no more than 2.1 mm/s. */
const CAP_LIMIT_MM_S = 2.1;
/** How far below the force at rest the Tensile Force Max trick sits (N). */
const TRICK_MARGIN_N = 3;

const SAMPLE = {
  serial: 'Restrict-Sample', maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5,
};
/**
 * 15 mm at 5 mm/s: 7.5 s capped at 2 mm/s, 3 s uncapped. Moves are absolute
 * in Sample coordinates (main's format), so Sample Position is zeroed where
 * the carriage is before it runs.
 */
const LINEAR_MM = 15;
const LINEAR = { name: 'Restrict-Linear', moves: [linear(LINEAR_MM, 5)] };
/**
 * Two cycles of a sine the profile can run (peak 2*pi*0.5*2 = 6.3 mm/s,
 * 19.7 mm/s^2), from rest where the carriage is (main's G123 rises 2A from
 * its trough there and comes back): 4 s.
 */
const WAVE = { name: 'Restrict-Wave', sets: [{ name: 'Wave', executions: 2, moves: [sine(2, 0.5)] }] };

const hostSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msg = (err) => (err instanceof Error ? err.message : String(err));
const f2 = (x) => (Number.isFinite(x) ? x.toFixed(2) : String(x));
const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : String(x));

// ── The verdict book ──

/**
 * One verdict per behaviour from the parts that check it. Each behaviour
 * lists the parts it needs; a part that never ran (the scenario stopped
 * first) is a failure of that behaviour, so a run that died early cannot
 * pass a behaviour on half its evidence. Any failed part makes the
 * behaviour FAIL; otherwise any blocked part makes it BLOCKED.
 */
function ledger(H, scenario, required) {
  const v = H.verdicts(scenario);
  const rows = new Map(Object.keys(required).map((id) => [id, { ok: [], bad: [], blocked: [], seen: new Set() }]));
  const row = (id, label) => {
    const r = rows.get(id);
    if (!r) throw new Error(`${id} is not one of ${scenario}'s behaviours`);
    r.seen.add(label);
    return r;
  };
  return {
    /** Run one part of behaviour `id`; it passes with the note `fn` returns, or fails with its error. */
    async part(id, label, fn) {
      try {
        const note = await fn();
        row(id, label).ok.push(`${label}: ${note}`);
        return true;
      } catch (err) {
        row(id, label).bad.push(`${label}: ${msg(err)}`);
        return false;
      }
    },
    fail(id, label, note) {
      row(id, label).bad.push(`${label}: ${note}`);
    },
    blocked(id, label, note) {
      row(id, label).blocked.push(`${label}: ${note}`);
    },
    /** Record every behaviour's verdict, then throw if any failed. */
    settle(stoppedBy) {
      for (const [id, r] of rows) {
        for (const label of required[id]) {
          if (!r.seen.has(label)) {
            r.bad.push(`${label}: not reached${stoppedBy ? ` (the scenario stopped first: ${stoppedBy})` : ''}`);
          }
        }
        if (r.bad.length) {
          v.fail(id, [...r.bad, ...r.blocked.map((b) => `not checked: ${b}`), ...r.ok.map((o) => `ok: ${o}`)].join(' | '));
        } else if (r.blocked.length) {
          v.blocked(id, [...r.blocked, ...r.ok.map((o) => `checked: ${o}`)].join(' | '));
        } else {
          v.pass(id, r.ok.join(' | '));
        }
      }
      v.settle();
    },
  };
}

// ── The Live screen ──

/** The Live screen's State badges in one snapshot: { Motion, Test, Fault, Restriction }. */
async function badges(page) {
  const texts = await page.locator('.panel')
    .filter({ has: page.getByRole('heading', { name: 'State', exact: true }) })
    .locator('.badge')
    .allInnerTexts();
  const out = {};
  for (const t of texts) {
    const m = /^\s*(\w+):\s*(.*?)\s*$/.exec(t);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

const fmtBadges = (b) =>
  b ? Object.entries(b).filter(([k]) => k !== 'banner').map(([k, x]) => `${k}: ${x}`).join(', ') : '(none read)';

/** Wait until the badge `key` reads `value`; return the snapshot that did. */
async function awaitBadge(page, key, value, timeoutMs = DEVICE_WAIT_MS) {
  const clock = await pageClock(page);
  let last = null;
  while ((await clock.elapsed()) < timeoutMs) {
    last = await badges(page);
    if (last[key] === value) return last;
    await waitPageTime(page, 150);
  }
  throw new Error(`the Live badge never read "${key}: ${value}" within ${timeoutMs} ms (last ${fmtBadges(last)})`);
}

/** The newest live sample at full precision. */
async function live(page) {
  const s = await page.evaluate(() => globalThis.__madLive?.latest() ?? null);
  if (!s) throw new Error('no live sample (the dev build exposes __madLive)');
  return s;
}

/** Record every new live sample, [t s, position mm, setpoint mm], in the page, until stopRec. */
async function startRec(page) {
  await page.evaluate(() => {
    const rec = { rows: [], last: -1, timer: 0 };
    rec.timer = setInterval(() => {
      const s = globalThis.__madLive?.latest();
      if (s && s.t !== rec.last) {
        rec.last = s.t;
        rec.rows.push([s.t, s.machinePosition, s.machineSetpoint]);
      }
    }, 4);
    globalThis.__restrictRec = rec;
  });
}

async function stopRec(page) {
  return page.evaluate(() => {
    const rec = globalThis.__restrictRec;
    if (!rec) return [];
    clearInterval(rec.timer);
    globalThis.__restrictRec = null;
    return rec.rows;
  });
}

/**
 * Keep each measured move's live samples in e2e/artifacts/<scenario>.samples.json
 * ({ label: [[t s, position mm, setpoint mm], ...] }), so a speed the
 * scenario reports can be read back after the browser is gone.
 */
function sampleKeeper(scenario) {
  const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'artifacts', `${scenario}.samples.json`);
  const kept = {};
  return (label, rows) => {
    kept[label] = rows;
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(kept));
    } catch {
      /* diagnostics only */
    }
  };
}

// ── Speed from the live stream ──

/** Least-squares slope of position on time (mm/s). */
function slope(rows) {
  let st = 0;
  let sp = 0;
  for (const [t, p] of rows) {
    st += t;
    sp += p;
  }
  const mt = st / rows.length;
  const mp = sp / rows.length;
  let num = 0;
  let den = 0;
  for (const [t, p] of rows) {
    num += (t - mt) * (p - mp);
    den += (t - mt) ** 2;
  }
  return num / den;
}

/** Cruise speed of a move from p0 to p1: the fit over the middle 60 % of its travel. */
function cruise(rows, p0, p1) {
  const d = p1 - p0;
  const mid = rows.filter(([, p]) => {
    const f = (p - p0) / d;
    return f >= 0.2 && f <= 0.8;
  });
  if (mid.length < 10) {
    throw new Error(`only ${mid.length} live samples (of ${rows.length}) in the middle of a ${f3(d)} mm move`);
  }
  return { mmS: Math.abs(slope(mid)), n: mid.length, spanS: mid[mid.length - 1][0] - mid[0][0] };
}

/** The highest speed over any `windowS` stretch (a straight-line fit per window). */
function peakSpeed(rows, windowS = 0.5) {
  let best = 0;
  let j = 0;
  for (let i = 0; i < rows.length; i++) {
    while (j < rows.length && rows[j][0] - rows[i][0] <= windowS) j++;
    const win = rows.slice(i, j);
    if (win.length >= 8 && win[win.length - 1][0] - win[0][0] >= windowS * 0.8) {
      best = Math.max(best, Math.abs(slope(win)));
    }
  }
  return best;
}

// ── Machine steps ──

/** The load cell's machine force at rest, over about a second: { min, max, mean } in N. */
async function restingForce(page) {
  await page.goto(CONTROL_URL);
  await awaitBadge(page, 'Fault', 'NONE');
  const forces = await page.evaluate(async () => {
    const out = [];
    let last = -1;
    const t0 = performance.now();
    while (performance.now() - t0 < 1200) {
      const s = globalThis.__madLive?.latest();
      if (s && s.t !== last && Number.isFinite(s.machineForce)) {
        last = s.t;
        out.push(s.machineForce);
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    return out;
  });
  if (forces.length < 20) throw new Error(`only ${forces.length} force samples in 1.2 s at rest`);
  const mean = forces.reduce((a, b) => a + b, 0) / forces.length;
  return { min: Math.min(...forces), max: Math.max(...forces), mean, n: forces.length };
}

/** Disable motion (a running test is STOPped first), best effort, and wait for Control to say so. */
async function stopMotion(page) {
  try {
    await motionOff(page);
    await page.goto(CONTROL_URL);
    await awaitBadge(page, 'Motion', 'disabled', 5000).catch(() => {});
  } catch {
    /* best effort: the finally that calls this still restores the profile */
  }
}

/**
 * Jog `mm` at `speed` from Control, recording the live stream, and wait for
 * the carriage to settle on the move's end (Machine Target). Returns where it
 * started and stopped and the samples.
 */
async function jog(H, page, mm, speed) {
  await H.fieldInput(page, 'Jog (mm)').fill(String(Math.abs(mm)));
  await H.fieldInput(page, 'Speed (mm/s)').fill(String(speed));
  await H.awaitRest(page);
  const p0 = (await live(page)).machinePosition;
  const setWas = await H.readoutNum(page, 'Machine Target');
  await startRec(page);
  let rows = [];
  try {
    await press(page.getByRole('button', { name: mm > 0 ? '+ Jog up' : '− Jog down' }));
    await H.settleMotion(page, { setpointWas: Number.isFinite(setWas) ? setWas : null, timeoutMs: 60_000 });
  } catch (err) {
    const toast = await page.locator('.toast').allInnerTexts().catch(() => []);
    const now = await badges(page).catch(() => null);
    throw new Error(`${msg(err)} (${fmtBadges(now)}${now?.Fault === 'SERVO_STALL' ? `: the drive stopped following its ` +
      `trajectory ${f3((await live(page).catch(() => ({})))?.machinePosition - p0)} mm into a ${f3(mm)} mm jog at ${speed} mm/s` : ''})` +
      `${toast.length ? `; toasts: ${toast.join(' / ')}` : ''}`);
  } finally {
    rows = await stopRec(page);
  }
  await H.awaitRest(page);
  const p1 = (await live(page)).machinePosition;
  return { p0, p1, moved: p1 - p0, rows };
}

/**
 * Zero Sample Position where the carriage is (the programs' moves are
 * absolute in Sample coordinates), pick the seeded sample and `motionName`
 * in Control's runner and start the test. Returns what the app said before
 * it ran: the limit warnings and the 'Run past the limits?' list.
 */
async function startTest(page, motionName) {
  await page.goto(CONTROL_URL);
  await press(page.getByRole('button', { name: 'Zero length', exact: true }));
  const clock = await pageClock(page);
  while ((await clock.elapsed()) < 3000) {
    const s = await live(page);
    if (Math.abs(s.samplePosition) < 0.002) break;
    await waitPageTime(page, 50);
  }
  await selectTest(page, SAMPLE.serial, motionName);
  const r = await runTest(page);
  if (!r.started) throw new Error(`the test did not start: ${r.message || '(the runner said nothing)'}`);
  return r;
}

/**
 * On Control, watch a started test until it ends: every badge snapshot (with
 * the status banner) taken while it showed running, and any toast that says
 * it ended early.
 */
async function watchTest(page, { timeoutMs = 60_000 } = {}) {
  const first = await awaitBadge(page, 'Test', 'running');
  first.banner = await banner(page);
  const running = [first];
  const clock = await pageClock(page);
  let last = first;
  while ((await clock.elapsed()) < timeoutMs) {
    last = await badges(page);
    if (last.Test !== 'running') break;
    last.banner = await banner(page);
    running.push(last);
    await waitPageTime(page, 200);
  }
  if (last.Test === 'running') throw new Error(`the test was still running after ${timeoutMs} ms`);
  const toasts = await page.locator('.toast').allInnerTexts().catch(() => []);
  return { running, toasts, aborted: toasts.find((t) => /Test aborted|Test refused|Test stopped/i.test(t)) ?? null };
}

/**
 * Write `patchFor(force at rest)` over the bench profile and reboot onto it
 * (bootInto: 'Reboot now', fingerprinted, read back), then run `body` on that
 * machine, on the same page. The bench profile is written back (with its
 * reboot) in a finally on every path.
 */
async function onTrickedMachine(H, patchFor, body) {
  const base = H.machine().config;
  if (!base) throw new Error('the runner has not read the machine profile (hilPreflight)');
  const { browser, page, errors } = await newSilPage();
  let tricked = false;
  let restoreErr = null;
  let out;
  try {
    await connectToSil(page);
    await stopMotion(page);
    const rest = await restingForce(page);
    const patch = patchFor(rest);
    tricked = true;
    try {
      await bootInto(page, { ...base, ...patch });
    } catch (err) {
      throw new Error(`writing the trick ${JSON.stringify(patch)} failed: ${msg(err)}`);
    }
    out = await body(page, { patch, rest, errors });
  } finally {
    await stopMotion(page);
    if (tricked) restoreErr = await restoreBench(page, browser, base, 'HIL-RESTRICT');
    await browser.close().catch(() => {});
  }
  if (restoreErr) throw restoreErr;
  return out;
}

/** The Tensile Force Max trick: whole newtons, TRICK_MARGIN_N below the lowest force read at rest. */
const tensileBelow = (rest) => Math.floor(rest.min) - TRICK_MARGIN_N;

// ── Scenarios ──

const MAIN = 'HIL-RESTRICT';
const MAIN_PARTS = {
  'HIL-LIMIT-03': ['restricted at rest', 'jog accepted', 'clears'],
  'HIL-LIMIT-04': ['capped jog'],
  'HIL-LIMIT-15': ['endstop'],
  'HIL-LIMIT-17': ['door'],
  'HIL-LIMIT-18': ['mid-move', 'waveform', 'home'],
  'HIL-LIMIT-19': ['priority'],
  'HIL-LIMIT-20': ['warning', 'badges', 'capped test', 'zero: no warning, no cap'],
  'HIL-LIMIT-14': ['uncapped jog'],
};

/**
 * MACHINE_TENSION held: Restricted Velocity 2 (the badge, the cap on jogs and
 * tests, and what it misses), then Restricted Velocity 0 (no cap, no warning).
 */
async function restricted(H) {
  const L = ledger(H, MAIN, MAIN_PARTS);
  const keepSamples = sampleKeeper(MAIN);

  // Not checkable on this bench: what a person (or a relay) must do, and what should happen.
  L.blocked('HIL-LIMIT-15', 'endstop',
    'no endstop is wired. A person (or a relay) pulls P19 (upper) or P20 (lower) to 3V3 (active high) while a 30 mm ' +
      'jog at 5 mm/s runs toward it — expected: "Restriction: UPPER_ENDSTOP"/"LOWER_ENDSTOP" and the position stops ' +
      'within 300 ms (app_motion.c, app_motion_private_stopAtLimit), with the WARNING "Upper travel limit reached" or ' +
      '"Lower travel limit reached"');
  L.blocked('HIL-LIMIT-17', 'door',
    'no door switch is wired. A person (or a relay) pulls P21 to 3V3 (active high) with motion enabled — expected: ' +
      '"Restriction: DOOR", "Motion: enabled" stays, a jog at Speed 20 runs at Restricted Velocity; releasing it ' +
      'reads "Restriction: NONE"; with motion never enabled it stays "Motion: disabled". (The same rules held here for ' +
      'MACHINE_TENSION: see HIL-LIMIT-03.)');
  L.blocked('HIL-LIMIT-19', 'priority',
    'needs two restriction sources held at once; the bench has one (the Tensile Max trick). A person (or a relay) ' +
      'holds P21 (door) high while Tensile Force Max is below the force at rest — expected "Restriction: ' +
      'MACHINE_TENSION" (it outranks DOOR, app_control.c:196-233); with Tensile Max restored and rebooted, "DOOR"; ' +
      'door released, "NONE"; P19 + P21 together, "UPPER_ENDSTOP". The sample pair (SAMPLE_LENGTH over ' +
      'SAMPLE_TENSION) cannot be held: tripping either ends the test that cycle (app_testManagement.c:332-336), so ' +
      'the 1 Hz state poll never sees the name');
  L.blocked('HIL-LIMIT-18', 'mid-move',
    'entering RESTRICTED during a move needs a source that turns on mid-move: a person (or a relay) pulls P21 (door) ' +
      'high during a 30 mm jog at 20 mm/s with Restricted Velocity 2 — expected: the speed after the edge falls to ' +
      '<= 2.1 mm/s at once. Then again with two jogs of 15 mm queued back to back (the second staged behind the ' +
      'first): expected the staged one runs at the cap. The Tensile Max trick is on from boot (the limit is read at ' +
      'init), so every move here starts restricted. Code predicts FAIL for the single jog: the move already running ' +
      'keeps its speed and brakes to the cap only at its own end when a same-direction move is staged behind it ' +
      '(dev_servo.c:1196-1202); a staged copy is lowered to the cap before the handover (app_motion.c:532-546)');

  let stoppedBy = '';
  try {
    await onTrickedMachine(
      H,
      (rest) => ({ 'Tensile Force Max (N)': tensileBelow(rest), 'Restricted Velocity (mm/s)': RESTRICTED_MM_S }),
      async (page, { patch, rest }) => {
        const trick = `Tensile Force Max ${patch['Tensile Force Max (N)']} N against ${f3(rest.mean)} N at rest ` +
          `(${f3(rest.min)}..${f3(rest.max)}), Restricted Velocity ${RESTRICTED_MM_S}`;
        await chooseDataFolder(page);
        await H.seedProfiles(page, { sample: SAMPLE, motion: LINEAR });
        await H.seedProfiles(page, { sample: SAMPLE, motion: WAVE });
        await page.goto(CONTROL_URL);

        // HIL-LIMIT-03: restricted at rest; enabling keeps motion on.
        const atRest = await L.part('HIL-LIMIT-03', 'restricted at rest', async () => {
          const boot = await awaitBadge(page, 'Restriction', 'MACHINE_TENSION');
          if (boot.Motion !== 'disabled') {
            throw new Error(`after the reboot, before any enable, the badges read ${fmtBadges(boot)} (expected Motion: disabled)`);
          }
          await enableMotion(page);
          const on = await awaitBadge(page, 'Motion', 'enabled');
          if (on.Restriction !== 'MACHINE_TENSION' || on.Fault !== 'NONE') {
            throw new Error(`with motion enabled the badges read ${fmtBadges(on)}`);
          }
          return `${trick}: at boot ${fmtBadges(boot)}; enabled ${fmtBadges(on)} (motion on with a restriction = RESTRICTED)`;
        });
        if (!atRest) throw new Error('the machine never showed MACHINE_TENSION with motion enabled; nothing below would be restricted');

        await L.part('HIL-LIMIT-03', 'jog accepted', async () => {
          const j = await jog(H, page, 1, 5);
          keepSamples('jog 1 mm at 5', j.rows);
          const b = await badges(page);
          if (Math.abs(j.moved - 1) > 0.05) throw new Error(`a 1 mm jog moved ${f3(j.moved)} mm (${fmtBadges(b)})`);
          if (b.Restriction !== 'MACHINE_TENSION' || b.Motion !== 'enabled') {
            throw new Error(`after the jog the badges read ${fmtBadges(b)}`);
          }
          return `a 1 mm jog moved ${f3(j.moved)} mm while ${fmtBadges(b)}`;
        });

        // HIL-LIMIT-04: a 5 mm jog at Speed 20 cruises at the cap and arrives.
        await L.part('HIL-LIMIT-04', 'capped jog', async () => {
          const j = await jog(H, page, 5, 20);
          keepSamples('jog 5 mm at 20', j.rows);
          const c = cruise(j.rows, j.p0, j.p1);
          const b = await badges(page);
          const said = `5 mm at Speed 20: cruise ${f3(c.mmS)} mm/s (fit of ${c.n} samples over ${f2(c.spanS)} s), ` +
            `moved ${f3(j.moved)} mm, ${fmtBadges(b)}`;
          if (b.Restriction !== 'MACHINE_TENSION') throw new Error(`not restricted any more: ${said}`);
          if (c.mmS > CAP_LIMIT_MM_S) throw new Error(`cruised above ${CAP_LIMIT_MM_S} mm/s: ${said}`);
          if (Math.abs(j.moved - 5) > 0.05) throw new Error(`did not reach +5 mm: ${said}`);
          return said;
        });

        // HIL-LIMIT-20: a test while restricted shows both badges and is capped.
        {
          await H.awaitRest(page);
          const p0 = (await live(page)).machinePosition;
          await startRec(page);
          let watched = null;
          let started = null;
          let rows = [];
          try {
            started = await startTest(page, LINEAR.name);
            watched = await watchTest(page);
          } catch (err) {
            if (!started) L.fail('HIL-LIMIT-20', 'warning', `the test did not start: ${msg(err)}`);
            L.fail('HIL-LIMIT-20', 'badges', msg(err));
            L.fail('HIL-LIMIT-20', 'capped test', `the test did not run to its end: ${msg(err)}`);
          } finally {
            rows = await stopRec(page);
            keepSamples('linear test 15 mm at F5', rows);
          }
          if (started) {
            // Restricted at Run with Restricted Velocity > 0: the runner warns before it runs (testLimits.ts:191-197).
            await L.part('HIL-LIMIT-20', 'warning', async () => {
              const want = `Motion profile speed of 5 mm/s exceeds restricted machine limit of ${RESTRICTED_MM_S} mm/s.`;
              const w = started.warnings.find((x) => x.id === 'restricted-velocity');
              const said = `limit warnings ${JSON.stringify(started.warnings.map((x) => x.text))}; 'Run past the limits?' ` +
                `${started.asked ? `listed ${JSON.stringify(started.asked)}` : 'did not ask'}`;
              if (!w || w.text !== want) throw new Error(`no '${want}' before Run: ${said}`);
              if (!started.asked || !started.asked.includes(want)) throw new Error(`'Run past the limits?' did not list it: ${said}`);
              return said;
            });
          }
          if (watched) {
            await L.part('HIL-LIMIT-20', 'badges', async () => {
              const both = watched.running.filter((b) => b.Restriction === 'MACHINE_TENSION' && b.Motion === 'enabled');
              if (!both.length) {
                throw new Error(`no snapshot showed "Test: running" with "Restriction: MACHINE_TENSION": ` +
                  `${watched.running.map(fmtBadges).join(' / ')}`);
              }
              // A test outranks a restriction in the banner (machineStatus.ts:57-66).
              const titles = [...new Set(watched.running.map((b) => `${b.banner?.title} (${b.banner?.tone})`))];
              const testBanner = both.filter((b) => b.banner?.title === 'Test running' && b.banner?.tone === 'test').length;
              if (testBanner !== both.length) {
                throw new Error(`the banner read ${JSON.stringify(titles)} while ${fmtBadges(both[0])}, not 'Test running' in every snapshot ` +
                  `(${testBanner} of ${both.length})`);
              }
              return `${both.length} of ${watched.running.length} snapshots read ${fmtBadges(both[0])} with the banner ${JSON.stringify(titles)}`;
            });
            await L.part('HIL-LIMIT-20', 'capped test', async () => {
              if (watched.aborted) throw new Error(`the test ended early: ${watched.aborted}`);
              await H.awaitRest(page);
              const p1 = (await live(page)).machinePosition;
              const c = cruise(rows, p0, p1);
              const said = `G1 ${LINEAR_MM} mm at F5 in a test: cruise ${f3(c.mmS)} mm/s (fit of ${c.n} samples over ` +
                `${f2(c.spanS)} s), moved ${f3(p1 - p0)} mm`;
              if (c.mmS > CAP_LIMIT_MM_S) throw new Error(`cruised above ${CAP_LIMIT_MM_S} mm/s: ${said}`);
              if (Math.abs(p1 - p0 - LINEAR_MM) > 0.1) throw new Error(`did not run the whole move: ${said}`);
              return said;
            });
          }
        }

        // HIL-LIMIT-18 (waveform): a G123 started while restricted. Its peak
        // speed (A 2 mm at 0.5 Hz: 6.3 mm/s) is above Restricted Velocity, so
        // the firmware refuses it (WARNING naming Restricted Velocity, then
        // 'Test aborted: waveform refused') and nothing moves.
        await L.part('HIL-LIMIT-18', 'waveform', async () => {
          await H.awaitRest(page);
          const p0 = (await live(page)).machinePosition;
          const idBefore = await page.evaluate(async () => {
            const { useStore } = await import('/src/store/useStore.ts');
            return Math.max(0, ...useStore.getState().notifications.map((n) => n.id));
          });
          await startRec(page);
          let rows = [];
          let notes = [];
          let runSaid = '';
          try {
            // Not startTest: the refused run ends within milliseconds, so the
            // runner may already say it did not finish; the notifications decide.
            await selectTest(page, SAMPLE.serial, WAVE.name);
            runSaid = (await runTest(page)).message;
            const clock = await pageClock(page);
            while ((await clock.elapsed()) < 10_000) {
              notes = await page.evaluate(async (since) => {
                const { useStore } = await import('/src/store/useStore.ts');
                return useStore.getState().notifications.filter((n) => n.id > since).map((n) => ({ type: String(n.Type), msg: n.Message }));
              }, idBefore);
              if (notes.some((n) => /^Test (aborted|stopped)|^Test Complete/.test(n.msg))) break;
              await waitPageTime(page, 100);
            }
            await waitPageTime(page, 1000);
          } finally {
            rows = await stopRec(page);
            keepSamples('waveform test', rows);
          }
          const pos = rows.map((r) => r[1]);
          const exc = pos.length ? Math.max(...pos.map((x) => Math.abs(x - p0))) : NaN;
          const refusal = notes.find((n) => /^Waveform refused: .*Restricted Velocity/.test(n.msg));
          const aborted = notes.find((n) => n.msg === 'Test aborted: waveform refused');
          const peak = peakSpeed(rows);
          const said = `G123 sine A2 f0.5 x2 started while restricted (Restricted Velocity ${RESTRICTED_MM_S} mm/s): notifications ` +
            `${JSON.stringify(notes.map((n) => `${n.type}: ${n.msg}`))}, runner "${runSaid}"; moved at most ${f3(exc)} mm from ${f3(p0)}, fastest 0.5 s stretch ${f2(peak)} mm/s`;
          if (!refusal || !/^WARN/.test(refusal.type)) throw new Error(`no WARNING 'Waveform refused: ... Restricted Velocity ...': ${said}`);
          if (!aborted) throw new Error(`no 'Test aborted: waveform refused': ${said}`);
          if (!(exc <= 0.002)) throw new Error(`the refused waveform moved the axis: ${said}`);
          return said;
        });

        // HIL-LIMIT-18 (home): G28 started while restricted. The bench has no
        // endstop, so homing would run Position Max down; stopped after 3 s.
        await L.part('HIL-LIMIT-18', 'home', async () => {
          await enableMotion(page);
          await H.awaitRest(page);
          const h0 = (await live(page)).machinePosition;
          await startRec(page);
          let rows = [];
          let during = null;
          try {
            await press(page.getByRole('button', { name: 'Home', exact: true }));
            await waitPageTime(page, 1500);
            during = await badges(page);
            await waitPageTime(page, 1500);
          } finally {
            rows = await stopRec(page);
            keepSamples('home', rows);
            await press(page.getByRole('button', { name: 'Disable motion' }));
            await awaitBadge(page, 'Motion', 'disabled');
          }
          const firstMoving = rows.findIndex(([, p]) => Math.abs(p - h0) >= 0.3);
          if (firstMoving < 0) throw new Error(`homing did not move the carriage in 3 s (${rows.length} samples)`);
          const tMove = rows[firstMoving][0];
          const cruiseRows = rows.filter(([t]) => t >= tMove + 0.2);
          if (cruiseRows.length < 20) throw new Error(`only ${cruiseRows.length} samples after homing started`);
          const v = Math.abs(slope(cruiseRows));
          const said = `Home while ${fmtBadges(during)}: ${f2(v)} mm/s over ${f2(cruiseRows[cruiseRows.length - 1][0] - tMove - 0.2)} s ` +
            `(travel ${f3(rows[rows.length - 1][1] - h0)} mm; Homing Velocity ${H.machine().config['Homing Velocity (mm/s)']} mm/s)`;
          if (during?.Restriction !== 'MACHINE_TENSION') throw new Error(`not restricted while homing: ${said}`);
          if (v > CAP_LIMIT_MM_S) {
            throw new Error(`${said} — above the ${RESTRICTED_MM_S} mm/s Restricted Velocity: G28 is not capped ` +
              '(BUG-5: app_motion.c:264,294 move at homingVelocity)');
          }
          return said;
        });

        // Restricted Velocity 0 (the firmware's default), the tension trick kept: no cap and no warning.
        const zeroPatch = { ...patch, 'Restricted Velocity (mm/s)': 0 };
        const zeroTrick = `Tensile Force Max ${patch['Tensile Force Max (N)']} N against ${f3(rest.mean)} N at rest, Restricted Velocity 0`;
        let atZero = false;
        try {
          await bootInto(page, { ...H.machine().config, ...zeroPatch });
          atZero = true;
        } catch (err) {
          const why = `writing ${JSON.stringify(zeroPatch)} failed: ${msg(err)}`;
          L.fail('HIL-LIMIT-14', 'uncapped jog', why);
          L.fail('HIL-LIMIT-20', 'zero: no warning, no cap', why);
        }
        if (atZero) {
          await page.goto(CONTROL_URL);
          // HIL-LIMIT-14: a jog at Speed 20 runs at min(20, Velocity Max).
          await L.part('HIL-LIMIT-14', 'uncapped jog', async () => {
            const boot = await awaitBadge(page, 'Restriction', 'MACHINE_TENSION');
            await enableMotion(page);
            const on = await awaitBadge(page, 'Motion', 'enabled');
            if (on.Restriction !== 'MACHINE_TENSION') throw new Error(`with motion enabled the badges read ${fmtBadges(on)}`);
            const vmax = Number(H.machine().config['Velocity Max (mm/s)']);
            const want = Math.min(20, vmax);
            const j = await jog(H, page, 20, 20);
            keepSamples('jog 20 mm at 20, Restricted Velocity 0', j.rows);
            const c = cruise(j.rows, j.p0, j.p1);
            const b = await badges(page);
            const said = `${zeroTrick}; at boot ${fmtBadges(boot)}: 20 mm at Speed 20 cruised ${f3(c.mmS)} mm/s ` +
              `(fit of ${c.n} samples over ${f2(c.spanS)} s), moved ${f3(j.moved)} mm, ${fmtBadges(b)}`;
            if (b.Restriction !== 'MACHINE_TENSION') throw new Error(`not restricted at the end of the jog: ${said}`);
            if (Math.abs(c.mmS - want) > 1.5) throw new Error(`expected min(20, Vmax ${vmax}) = ${want} mm/s: ${said}`);
            if (Math.abs(j.moved - 20) > 0.05) throw new Error(`did not reach +20 mm: ${said}`);
            return `${said}. As the code says (app_motion.c:477-481, restrictedFeedrate > 0): RESTRICTED at Restricted ` +
              'Velocity 0 differs from MANUAL only in the badge. Safety gap: 0 should stop motion or be refused (design question DQ-1)';
          });

          // HIL-LIMIT-20 (zero): the same test as above, restricted at Run, neither warned about nor capped.
          await L.part('HIL-LIMIT-20', 'zero: no warning, no cap', async () => {
            const before = await badges(page);
            if (before.Motion !== 'enabled') {
              // A fault left by the jog above (it has its own verdict) is cleared by one Disable.
              if (before.Fault !== 'NONE') await stopMotion(page);
              await enableMotion(page).catch(async (err) => {
                throw new Error(`motion could not be enabled for the test (${fmtBadges(await badges(page))}): ${msg(err)}`);
              });
            }
            await H.awaitRest(page);
            const p0 = (await live(page)).machinePosition;
            await startRec(page);
            let started = null;
            let watched = null;
            let rows = [];
            try {
              started = await startTest(page, LINEAR.name);
              watched = await watchTest(page);
            } finally {
              rows = await stopRec(page);
              keepSamples('linear test 15 mm at F5, Restricted Velocity 0', rows);
            }
            await H.awaitRest(page);
            const p1 = (await live(page)).machinePosition;
            const c = cruise(rows, p0, p1);
            const capWarn = started.warnings.find((x) => x.id === 'restricted-velocity');
            const askedCap = (started.asked ?? []).filter((t) => /restricted machine limit/i.test(t));
            const restrictedSnaps = watched.running.filter((b) => b.Restriction === 'MACHINE_TENSION').length;
            const said = `${zeroTrick}: limit warnings ${JSON.stringify(started.warnings.map((x) => x.text))}; ` +
              `'Run past the limits?' ${started.asked ? `listed ${JSON.stringify(started.asked)}` : 'did not ask'}; ` +
              `G1 ${LINEAR_MM} mm at F5 in a test: cruise ${f3(c.mmS)} mm/s (fit of ${c.n} samples over ${f2(c.spanS)} s), ` +
              `moved ${f3(p1 - p0)} mm; ${restrictedSnaps} of ${watched.running.length} running snapshots read Restriction: MACHINE_TENSION`;
            if (watched.aborted) throw new Error(`the test ended early (${watched.aborted}): ${said}`);
            if (capWarn || askedCap.length) throw new Error(`warned about a restricted speed at Restricted Velocity 0: ${said}`);
            if (restrictedSnaps === 0) throw new Error(`not restricted while the test ran: ${said}`);
            if (Math.abs(c.mmS - 5) > 0.25) throw new Error(`expected the uncapped 5 mm/s: ${said}`);
            if (Math.abs(p1 - p0 - LINEAR_MM) > 0.1) throw new Error(`did not run the whole move: ${said}`);
            return said;
          });
        }
      },
    );

    // HIL-LIMIT-03 (clears): the bench's Tensile Force Max is back above the force; after the reboot the badge is NONE.
    await hostSleep(1000);
    const { browser, page } = await newSilPage();
    try {
      await connectToSil(page);
      await page.goto(CONTROL_URL);
      await L.part('HIL-LIMIT-03', 'clears', async () => {
        const b = await awaitBadge(page, 'Restriction', 'NONE');
        return `Tensile Force Max back to ${H.machine().config['Tensile Force Max (N)']} N and rebooted: ${fmtBadges(b)} ` +
          '(the limit is read at boot, so "force drops below the limit" is checked as "the limit rises above the force")';
      });
    } finally {
      await browser.close();
    }
  } catch (err) {
    stoppedBy = msg(err);
  }
  L.settle(stoppedBy);
  if (stoppedBy) throw new Error(stoppedBy);
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  return [
    {
      id: MAIN,
      name: 'RESTRICTED by machine tension: badge, jogs still accepted, Restricted Velocity 2 caps jogs and tests but not ' +
        'homing or waveforms; Restricted Velocity 0 caps nothing and warns of nothing',
      run: () => restricted(H),
    },
  ];
}
