/* global setTimeout, window, console */
/**
 * HIL-GAPS-MOTION: the motion behaviours an existing scenario only partly
 * asserts (e2e/hil/behaviours.json, each row's `audit`), checked whole on
 * the real machine with the real buttons, on main (#344's Control screen
 * and status banner, two ports, protocol 4).
 *
 *   HIL-GAPS-MOTION        bench profile: a plain Connect (not a boot) and a
 *                          watched reboot: boot state and stillness, the
 *                          boot-time fault window, Enable and its hold, jog
 *                          direction / scale / parking, setpoint vs the
 *                          commanded trajectory, position resolution (live
 *                          and CSV), Zero length / Zero force
 *   HIL-GAPS-MOTION-STALL  the state badges and banner through DISABLED,
 *                          MANUAL, TEST, RESTRICTED and a fault; the motion
 *                          button in every state; SERVO_STALL by each of its
 *                          three trips, and clearing it
 *   HIL-GAPS-MOTION-JOG    Velocity Max 10 / Acceleration Max 50: the jog
 *                          trapezoid, the Vmax clamp, jog distances
 *
 * The control port has no reset line: a Connect finds the machine as it was
 * left. A boot is the reboot command (H.reboot: the app's own reboot or the
 * Reboot needed prompt's 'Reboot now', proved by the boot fingerprint),
 * watched on Control from the command to the reconnect. The profile is read
 * only at boot (dev_cogManager_config.c MOTOR init, app_control_init), so a
 * profile trick is written and the machine rebooted onto it the same way
 * (motion-lib.mjs bootInto). Every trick is put back in a finally.
 *
 * Stalls without a person: SERVO_STALL has three trips (dev_servo.h,
 * dev_servo.c): following error over 2 mm at once, over 1 mm for 0.5 s, or
 * under a quarter of 1 mm of pulsed travel on the encoder. The bench drive
 * is 6400 pulses/rev and the encoder 2400 counts/rev, so Servo (step/mm)
 * decides how far a pulse really moves the shaft:
 *   - 800 (1/8): the encoder covers 1/8 of the pulsed travel, so the travel
 *     check trips first, after under 0.5 mm of real travel;
 *   - 3200 (1/2): the encoder covers half (above a quarter, so the travel
 *     check never trips), and the loop needs a command of twice the
 *     trajectory speed. With Kp 10/s the following error settles at F/10 mm:
 *     at 12 mm/s, 1.2 mm, held, so the band trips 0.5 s after it crosses
 *     1 mm; at 25 mm/s the command clamps at Velocity Max (30), the shaft
 *     moves at 15 mm/s and the error grows 10 mm/s past the 2 mm ceiling in
 *     about 0.1 s. The real shaft never moves faster than 15 mm/s.
 * Which trip fired is read off the live stream: the firmware stops driving
 * the instant it trips (the commanded position snaps onto the encoder), so
 * the error before the snap and how long it sat above 1 mm tell them apart.
 *
 * The live stream arrives about every 16 ms, stamped with the page's arrival
 * time (no firmware timestamp), so a short event can fall between samples
 * and single-sample speeds jitter. Ramps are therefore fitted over the ramp
 * and the cruise beside it, and LIVE-03's "commanded rises monotonically"
 * is also read off a recorded twin of the same move (a G1 of 10 mm at
 * 2 mm/s, the same dev_servo profiler, recorded at 1 kHz on the machine's
 * clock). Every move's commanded trajectory passes its target by about one
 * 1 ms tick of travel and comes back (BUG-49).
 */
import {
  newSilPage,
  connectToSil,
  press,
  enableMotion,
  chooseDataFolder,
  dropLink,
  awaitResponding,
  waitPageTime,
  APP_URL,
  DEVICE_WAIT_MS,
} from '../fixtures.mjs';
import {
  latest,
  logSince,
  writeReply,
  settle,
  setJog,
  jogButton,
  jog,
  tracedJog,
  sampleKeeper,
  fitRamp,
  linfit,
  spread,
  mean,
  std,
  fmt,
} from './gaps-motion-probe.mjs';
import { ensureProbe, snap, hints, recStart, recStop, pageNow, watchConnect, watchReboot } from './motion-probe.mjs';
import { CONTROL_URL, bootInto, motionOff, selectTest, runTest, linear, withMachineState } from './motion-lib.mjs';
import { inPosition, tensionPastRest } from '../hil-profile.mjs';

const S1 = 'HIL-GAPS-MOTION';
const S2 = 'HIL-GAPS-MOTION-STALL';
const S3 = 'HIL-GAPS-MOTION-JOG';

const S1_IDS = [
  'HIL-SAFE-01', 'HIL-SAFE-25', 'HIL-SAFE-03', 'HIL-JOG-02', 'HIL-JOG-03', 'HIL-LIVE-03', 'HIL-LIVE-04',
  'HIL-ZERO-01', 'HIL-ZERO-02', 'HIL-LIVE-08', 'HIL-HOME-03',
];
const S2_IDS = ['HIL-SAFE-04', 'HIL-LIVE-01', 'HIL-FAULT-09', 'HIL-FAULT-10'];
const S3_IDS = ['HIL-JOG-01', 'HIL-JOG-04'];

/** FaultedReason / RestrictedReason as the wire numbers them (src/domain/types.ts). */
const FAULT = { NONE: 0, ESD_SWITCH: 4, FORCE_GAUGE_COMMUNICATION: 8, SERVO_STALL: 9 };
const RESTRICTION = { NONE: 0, MACHINE_TENSION: 3 };
const STALL_BUTTON = 'Clear stall (disable motion)';
/** How long the bench's bare stepper takes to snap to its drive's phase when the drive energises (ms). */
const SNAP_MS = 300;
const UNKNOWN_BUTTON = 'Motion …';

const SAMPLE = {
  serial: 'GM-Sample', maxForce: 500, maxVelocity: 25, maxDisplacement: 20, sampleWidth: 4, sampleThickness: 1.5,
};
/**
 * S1's recorded test: LIVE-03's jog as a G1 (10 mm at 2 mm/s: the same
 * dev_servo profiler, recorded at 1 kHz on the machine's own clock). Its
 * position column is also LIVE-04's CSV half. One move, to keep the
 * download short. Main's moves are absolute in Sample coordinates: it runs
 * from Sample 0 (Zero length where the carriage is).
 */
const recordedTwin = (name) => ({ name, moves: [linear(10, 2)] });
/** 0.3 mm at 0.1 mm/s from Sample 0: a 3 s test, past the 1 Hz state poll. */
const slowTest = (name) => ({ name, moves: [linear(0.3, 0.1)] });

const msgOf = (err) => (err instanceof Error ? err.message : String(err));
function must(cond, msg) {
  if (!cond) throw new Error(msg);
}

/** The verdict book, refusing a second verdict for one behaviour or one not in `ids`. */
function book(v, ids) {
  const done = new Set();
  const mark = (id) => {
    if (!ids.includes(id)) throw new Error(`${id} is not this scenario's`);
    if (done.has(id)) throw new Error(`${id} was given two verdicts`);
    done.add(id);
  };
  return {
    done,
    check: (id, fn) => {
      mark(id);
      return v.check(id, fn);
    },
    pass: (id, n) => (mark(id), v.pass(id, n)),
    fail: (id, n) => (mark(id), v.fail(id, n)),
    blocked: (id, n) => (mark(id), v.blocked(id, n)),
    benchLimit: (id, n) => (mark(id), v.benchLimit(id, n)),
    /** Every id without a verdict yet FAILs as not reached. */
    finish: (why) => {
      for (const id of ids) if (!done.has(id)) {
        done.add(id);
        v.fail(id, `not reached: ${why ?? 'the scenario stopped before it'}`);
      }
    },
  };
}

// ── Small page helpers ──

const frameAfter = (rec, t, pred) => rec.frames.find(([ft, f]) => ft >= t && pred(f)) ?? null;
const stateAfter = (rec, t, pred) => rec.states.find(([st, s]) => st >= t && s && pred(s)) ?? null;
const badgeLine = (f) => (f ? ['Motion', 'Test', 'Fault', 'Restriction'].map((k) => `${k}: ${f.badges[k] ?? '?'}`).join(', ') : '(none)');
const buttonLine = (f) => (f?.button ? `"${f.button.text}"${f.button.disabled ? ' (disabled)' : ''}${f.button.title ? ` title "${f.button.title}"` : ''}` : '(no button)');

/** Poll Control until `pred(snapshot)` holds; returns the snapshot or throws with the last one. */
async function waitSnap(page, pred, what, timeoutMs = DEVICE_WAIT_MS) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await snap(page);
    if (pred(last)) return last;
    await waitPageTime(page, 100);
  }
  throw new Error(`${what} never showed within ${timeoutMs} ms (last: ${badgeLine(last)}, button ${buttonLine(last)})`);
}

/** Control, with a known state. */
async function liveKnown(page) {
  await page.goto(CONTROL_URL);
  await ensureProbe(page);
  return waitSnap(page, (f) => f.state !== null && f.badges.Motion && f.badges.Motion !== '—', 'a known machine state');
}

/** The notifications (toasts) the app has raised. */
function notifications(page) {
  return page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    return useStore.getState().notifications.map((n) => ({ id: n.id, Type: n.Type, Message: n.Message }));
  });
}

/** Press `locator` with the recorder running and keep recording `ms`; returns the recording and the app log since. */
async function pressWatched(H, page, locator, ms) {
  await recStart(page);
  const t = await pageNow(page);
  await press(locator);
  await waitPageTime(page, ms);
  const rec = await recStop(page);
  return { t, rec, entries: await logSince(H, page, t) };
}

/**
 * The open-loop move the motor calibration uses (G91 + G124: the trajectory
 * straight to the drive, Servo (step/mm) pulses a millimetre, the encoder
 * only watched), then wait for it to settle.
 */
async function openLoop(page, mm, speed, cnt) {
  const before = await latest(page);
  const ok = await page.evaluate(
    async ({ mm, speed }) => {
      const { deviceClient } = await import('/src/device/session.ts');
      return (await deviceClient.openLoopMove(mm, speed)).outcome === 'accepted';
    },
    { mm, speed },
  );
  must(ok, `the open-loop move of ${mm} mm was refused`);
  const after = await settle(page, { setWas: before.machineSetpoint, cnt });
  return { before, after, moved: after.machinePosition - before.machinePosition };
}

/** The Control readout's text ("-2.000 mm"). */
const readoutText = async (page, label) =>
  ((await page.locator('.readout', { hasText: label }).locator('.value').first().textContent()) ?? '').replace(/\s+/g, ' ').trim();

/** Home and both jog buttons disabled, each titled 'Enable motion first.' (machineStatus.ts:67-76). */
const movesLocked = (f) =>
  [f.home, f.jogUp, f.jogDown].every((c) => c && c.disabled === true && c.title === 'Enable motion first.');
const lockLine = (f) =>
  f ? `Home ${JSON.stringify(f.home)}, jog up ${JSON.stringify(f.jogUp)}, jog down ${JSON.stringify(f.jogDown)}` : '(none)';
const bannerLine = (f) => (f?.banner ? `banner "${f.banner.title}" (${f.banner.tone})` : 'no banner');

/**
 * What a recording of Control (a plain Connect, or a watched reboot) shows
 * from `tFrom` (the Connect press, or the reconnect after the reboot), with
 * times relative to `tRef` (when the machine answered): when the first state
 * landed, every state and its fault, the frames Control drew while the state
 * was unknown, and the first frame that is the whole booted picture.
 */
function analyseWatch(rec, tFrom, tRef) {
  const { frames, states } = rec;
  const control = frames.filter(([t, f]) => t >= tFrom && f.route === '#/control' && f.button);
  const known = states.filter(([t, s]) => t >= tFrom && s);
  const tState = known.length ? known[0][0] : null;
  const unknown = control.filter(([, f]) => f.badges.Motion === '—');
  const ellipsis = unknown.filter(([, f]) => f.button.text === UNKNOWN_BUTTON && f.button.disabled === true);
  const ready = control.find(
    ([, f]) =>
      f.badges.Motion === 'disabled' && f.badges.Test === 'idle' && f.badges.Fault === 'NONE' &&
      f.badges.Restriction === 'NONE' && f.button.text === 'Enable motion' &&
      f.banner?.tone === 'off' && f.banner?.title === 'Motion is off' && movesLocked(f),
  );
  const badgesReady = control.find(
    ([, f]) =>
      f.badges.Motion === 'disabled' && f.badges.Test === 'idle' && f.badges.Fault === 'NONE' &&
      f.badges.Restriction === 'NONE' && f.button.text === 'Enable motion',
  );
  const firstKnown = control.find(([, f]) => f.badges.Motion && f.badges.Motion !== '—');
  const trace = known.map(([t, st]) => ({ ms: t - tRef, fault: st.faultedReason, motion: st.motionEnabled, test: st.testRunning, restriction: st.restrictedReason }));
  const faulted = trace.filter((x) => x.fault !== FAULT.NONE);
  return {
    stateMs: tState === null ? null : tState - tRef,
    unknownFrames: unknown.length,
    ellipsisFrames: ellipsis.length,
    unknownButtons: [...new Set(unknown.map(([, f]) => `${f.button.text}${f.button.disabled ? '/disabled' : '/ENABLED'}`))],
    ready: ready ? { ms: ready[0] - tRef, f: ready[1] } : null,
    badgesReady: badgesReady ? { ms: badgesReady[0] - tRef, f: badgesReady[1] } : null,
    firstKnown: firstKnown ? { ms: firstKnown[0] - tRef, f: firstKnown[1] } : null,
    everEnabled: control.some(([, f]) => f.badges.Motion === 'enabled'),
    trace,
    lastFault: faulted.length ? faulted[faulted.length - 1] : null,
    faultsAfterNone: trace.filter((x, i) => x.fault !== FAULT.NONE && trace.slice(0, i).some((q) => q.fault === FAULT.NONE)),
  };
}

/**
 * A stalled jog's trace: how far the trajectory and the encoder went, the
 * following error (commanded - position, along the move) before the
 * firmware stopped driving, how long it had been above 1 mm, and which
 * trip that makes.
 */
function stallAnalysis({ rec, tClick, before }, dir) {
  const after = rec.rows.filter((r) => r[0] >= tClick);
  const p0 = before.machinePosition;
  const c0 = before.machineCommanded;
  let errMax = 0;
  let cmdPeak = 0;
  let posDev = 0;
  let trip = null;
  // The stretches the error spent above 1 mm: the one running at the trip,
  // or the last one before it (the stop's deceleration can pull the error
  // back under 1 mm in the few ms before the commanded position snaps).
  let cur = null;
  let lastStretch = null;
  let moving = false;
  for (const r of after) {
    posDev = Math.max(posDev, Math.abs(r[2] - p0));
    if (trip) continue;
    const err = dir * (r[4] - r[2]);
    cmdPeak = Math.max(cmdPeak, dir * (r[4] - c0));
    if (cmdPeak > 0.01) moving = true;
    // The firmware stopped driving: the commanded position snapped onto the encoder.
    if (moving && errMax > 0.05 && Math.abs(r[4] - r[2]) < 0.005) {
      trip = r;
      continue;
    }
    errMax = Math.max(errMax, err);
    if (err > 1) {
      if (cur) cur.last = r;
      else cur = { first: r, last: r };
    } else if (cur) {
      lastStretch = cur;
      cur = null;
    }
  }
  let stretch = cur ?? lastStretch;
  // A stretch that ended well before the trip did not trip it.
  if (stretch && trip && trip[1] - stretch.last[1] > 0.2) stretch = null;
  const stallState = stateAfter(rec, tClick, (s) => s.faultedReason === FAULT.SERVO_STALL);
  const stallFrame = frameAfter(rec, tClick, (f) => f.badges.Fault === 'SERVO_STALL');
  const out = {
    tripMs: trip ? trip[0] - tClick : null,
    errMax,
    // First to last sample above 1 mm: each end is up to one sample (16 ms
    // median) inside the true crossing and trip, so a 0.5 s band reads a
    // little under 0.5 s.
    aboveS: trip && stretch ? stretch.last[1] - stretch.first[1] : 0,
    cmdPeak,
    posDev,
    stateMs: stallState ? stallState[0] - tClick : null,
    badgeMs: stallFrame ? stallFrame[0] - tClick : null,
    samples: after.length,
  };
  // The band needs 0.5 s above 1 mm, so a trip sooner than that with the error
  // well past 1 mm is the ceiling. The last sample before the trip lags the
  // trip by up to one sample (16 ms median, 30+ ms at times), which at the
  // ceiling's 10 mm/s of error growth reads up to ~0.3 mm under 2 mm.
  out.mode = !trip
    ? 'none'
    : out.errMax >= 1.5 && out.aboveS < 0.4
      ? 'ceiling'
      : out.errMax < 1.9 && out.aboveS >= 0.4 && out.aboveS <= 0.7
        ? 'band'
        : out.errMax < 0.95
          ? 'travel'
          : 'unclear';
  out.text =
    `trip ${out.tripMs === null ? 'never seen' : `${out.tripMs} ms after the click`} (${out.mode}): following error ` +
    `${fmt(out.errMax)} mm before it, ${fmt(out.aboveS, 3)} s above 1 mm; trajectory ${fmt(out.cmdPeak)} mm, ` +
    `encoder ${fmt(out.posDev)} mm (${fmt(out.posDev / Math.max(out.cmdPeak, 1e-9), 2)} of it); SERVO_STALL in the store ${out.stateMs === null ? 'not within the trace' : `${out.stateMs} ms`}` +
    ` after the click (${out.samples} samples)`;
  return out;
}

/** Stage a fault in the store right after a state poll lands (the next poll, ~1 s later, puts the real one back) and read Control. */
async function stageFault(page, reason, motionEnabled) {
  await ensureProbe(page);
  return page.evaluate(
    async ({ reason, motionEnabled }) => {
      const { useStore } = await import('/src/store/useStore.ts');
      const first = useStore.getState().machineState;
      await new Promise((resolve) => {
        const stop = useStore.subscribe((s) => {
          if (s.machineState !== first) {
            stop();
            resolve();
          }
        });
        setTimeout(() => {
          stop();
          resolve();
        }, 2500);
      });
      const st = useStore.getState().machineState;
      useStore.setState({ machineState: { ...st, faultedReason: reason, motionEnabled } });
      const t0 = Date.now();
      let f = window.__gm.snap();
      while (Date.now() - t0 < 400 && f.state?.faultedReason === reason && f.button?.title !== window.__gm.hints.fault[reason]) {
        await new Promise((r) => setTimeout(r, 10));
        f = window.__gm.snap();
      }
      return { f, staged: f.state?.faultedReason === reason, ms: Date.now() - t0 };
    },
    { reason, motionEnabled },
  );
}

/**
 * Run the selected profiles from Control's runner (the 'Run past the limits?'
 * prompt answered Run anyway), wait for the run to finish, and download its
 * data from Test runs. A download that stalls (the board stops answering
 * mid-transfer) is retried once after the link is reopened (not a reboot: the
 * run stays on the SD card). Returns '' or a note saying it was needed.
 */
async function runAndDownloadRecovering(H, page) {
  const r = await runTest(page);
  must(r.started, `the test did not start: ${r.message || '(the runner said nothing)'}`);
  await H.awaitRunFinished(page);
  await H.openHistory(page);
  const row = page.locator('tbody tr').first();
  await row.locator('.badge.completed').waitFor({ timeout: H.RUN_WAIT_MS });
  const failures = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const before = new Set((await notifications(page)).map((n) => n.id));
    await press(row.getByRole('button', { name: /Download data/i }));
    const t0 = Date.now();
    let outcome = null;
    while (!outcome && Date.now() - t0 < H.RUN_WAIT_MS) {
      if (await row.locator('.badge.downloaded').count()) outcome = 'ok';
      else {
        const failed = (await notifications(page)).find((n) => !before.has(n.id) && /Download of .* failed/.test(n.Message));
        if (failed) outcome = failed.Message;
        else await waitPageTime(page, 250);
      }
    }
    if (outcome === 'ok') {
      return failures.length ? `the download stalled first ("${failures.join('; ')}"); reopened the link and downloaded again` : '';
    }
    failures.push(outcome ?? 'no outcome within the budget');
    if (attempt === 2) break;
    await dropLink(page);
    await H.clickReconnect(page);
    await awaitResponding(page);
    await page.goto(`${APP_URL}#/runs`);
    await row.waitFor({ timeout: DEVICE_WAIT_MS });
  }
  throw new Error(`the run completed but its data never downloaded: ${failures.join('; ')}`);
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  /** The bench's constants, from the profile the runner put on the machine. */
  const benchConstants = () => {
    const bench = H.machine().config;
    must(bench && typeof bench === 'object', 'the runner has no bench profile (HIL preflight did not run)');
    const enc = Number(bench['Encoder (step/mm)']);
    const servo = Number(bench['Servo (step/mm)']);
    must(enc > 0 && servo > 0, `the bench profile has no scales (${enc}, ${servo})`);
    // The servo's In-Position Window, in counts (2 at the bench's 1 um).
    return { bench, enc, servo, cnt: 1 / enc, window: inPosition(bench).counts };
  };

  /**
   * A session on one page that can reboot the machine into a profile: write
   * it through Settings and boot onto it with 'Reboot now' (the boot
   * fingerprint proves the restart), then read it back (motion-lib bootInto).
   */
  const machineSession = () => {
    let session = null;
    const s = {
      get page() {
        return session?.page ?? null;
      },
      get errors() {
        return session?.errors ?? [];
      },
      async open() {
        session = await newSilPage();
        await connectToSil(session.page);
        return session.page;
      },
      /** A fresh page whose plain Connect (not a boot) is recorded from the press. */
      async openWatching(windowMs) {
        session = await newSilPage();
        const watch = await watchConnect(session.page, { windowMs });
        return { page: session.page, watch };
      },
      async close() {
        const old = session;
        session = null;
        if (old) await old.browser.close().catch(() => {});
      },
      async rebootInto(profile) {
        await bootInto(session.page, profile);
        return session.page;
      },
      /** Put the bench profile back (motion off first); returns an error message or null. */
      async restore(bench) {
        try {
          if (!session) await s.open();
          await bootInto(session.page, bench);
          await motionOff(session.page);
          return null;
        } catch (err) {
          return msgOf(err);
        }
      },
    };
    return s;
  };

  return [
    // ════════════════════════════════════════════════════════════════════
    {
      id: S1,
      name: 'Boot state and stillness, Enable and its hold, jog direction/scale/parking, setpoint vs trajectory, resolution, zeroing',
      async run() {
        const v = H.verdicts(S1);
        const b = book(v, S1_IDS);
        const { enc, servo, cnt, window } = benchConstants();
        const q = 1e6 / enc; // nm per count
        const keep = sampleKeeper(S1);
        const m = machineSession();
        let firstError = null;
        const ev = {};
        try {
          // ── A plain Connect is not a boot: a marker sample profile put in RAM before it survives it ──
          let marker = null;
          let posBefore = NaN;
          {
            const pre = await newSilPage();
            try {
              await connectToSil(pre.page);
              await motionOff(pre.page);
              const arm = await H.armBootMarker(pre.page);
              must(arm.marker !== null, `the boot marker could not be armed (${arm.why})`);
              marker = arm.marker;
              await waitPageTime(pre.page, 500);
              posBefore = (await latest(pre.page)).machinePosition;
            } finally {
              await pre.browser.close().catch(() => {});
            }
          }
          const { page, watch } = await m.openWatching(3500);
          const errors = m.errors;
          const conn = analyseWatch(watch, watch.t0, watch.t0);
          const kept = await H.bootMarkerGone(page, marker);
          const posAfterConnect = (await latest(page)).machinePosition;
          console.log(`    [connect] marker ${marker} ${kept.gone === false ? 'kept' : `NOT kept (${JSON.stringify(kept.read)})`}; ` +
            `position ${fmt(posBefore, 4)} → ${fmt(posAfterConnect, 4)}; first state ${conn.stateMs} ms after the press; trace ${JSON.stringify(conn.trace)}`);

          // ── A boot: the app's own reboot (what 'Reboot now' runs: the reboot command, reconnect), watched on Control ──
          const rb = await watchReboot(H, page, { via: 'app', windowMs: 3500 });
          const bootA = analyseWatch(rb, rb.tUp ?? rb.tCmd, rb.tAnswer ?? rb.tUp ?? rb.tCmd);
          console.log(`    [boot] ${rb.reboot.used}, fingerprint ${JSON.stringify(rb.reboot.fingerprint)}; down ${rb.tDown - rb.tCmd} ms, ` +
            `reconnected ${rb.tUp - rb.tCmd} ms, first sample ${rb.tAnswer - rb.tCmd} ms after the command; relative to that sample: ` +
            `state at ${bootA.stateMs} ms, ready frame ${bootA.ready?.ms ?? 'never'} ms; unknown frames ${bootA.unknownFrames} ` +
            `(${bootA.unknownButtons.join(', ')}); trace ${JSON.stringify(bootA.trace)}`);

          // Stillness at rest, motion disabled, 10 s (SAFE-01); forces at boot (ZERO-02's first half).
          await recStart(page);
          await waitPageTime(page, 10_000);
          const rest = await recStop(page);

          await b.check('HIL-SAFE-01', async () => {
            must(kept.gone === false, `a plain Connect rebooted the machine (the marker sample profile is gone: ${JSON.stringify(kept.read)})`);
            must(rb.reboot.fingerprint?.gone === true, `the reboot is unproven (${JSON.stringify(rb.reboot.fingerprint)})`);
            must(rb.tAnswer !== null, `the machine never answered after the reboot (down ${rb.tDown}, up ${rb.tUp})`);
            const r = bootA.ready;
            must(r, `after the reboot Control never showed Motion: disabled, Test: idle, Fault: NONE, Restriction: NONE with "Enable motion", ` +
              `the banner "Motion is off" (off) and Home and the jogs disabled with "Enable motion first." (first known frame at ` +
              `${bootA.firstKnown?.ms} ms: ${badgeLine(bootA.firstKnown?.f)}, button ${buttonLine(bootA.firstKnown?.f)}, ` +
              `${bannerLine(bootA.firstKnown?.f)}, ${lockLine(bootA.firstKnown?.f)})`);
            must(r.ms <= 3000, `the booted picture took ${r.ms} ms from the machine answering (over 3 s)`);
            must(!bootA.everEnabled, 'Control showed "Motion: enabled" during the boot');
            must(r.f.button.title === null && r.f.button.disabled === false, `the button was ${buttonLine(r.f)}`);
            const pos = rest.rows.map((x) => x[2]);
            const set = rest.rows.map((x) => x[3]);
            const motionOn = rest.states.filter(([, st]) => st?.motionEnabled).length;
            must(rest.rows.length > 100, `only ${rest.rows.length} live samples in 10 s`);
            const what = `a plain Connect kept the boot marker (position ${fmt(posBefore, 4)} → ${fmt(posAfterConnect, 4)}); ` +
              `the app's reboot (rebootMachine, what 'Reboot now' runs; fingerprint gone) answered ${rb.tAnswer - rb.tCmd} ms after the command, and ${r.ms} ms after the ` +
              `first sample Control showed ${badgeLine(r.f)}, button ${buttonLine(r.f)}, ${bannerLine(r.f)}, Home and jogs disabled ` +
              `"${r.f.home.title}"; over 10 s at rest (${rest.rows.length} samples) position spread ${fmt(spread(pos) * enc, 1)} counts, ` +
              `setpoint spread ${fmt(spread(set) * enc, 1)} counts, motion on in ${motionOn} of ${rest.states.length} polls`;
            must(spread(pos) <= 2 * cnt + 2e-6, `the position moved more than 2 counts: ${what}`);
            must(spread(set) <= 1e-9, `the setpoint changed: ${what}`);
            must(motionOn === 0, `motion came on by itself: ${what}`);
            return `${what}. ENA level and PUL silence not measured (no logic analyser on P6/P8; "optionally" in the how)`;
          });

          // Forces at boot: no tare yet, so Sample Force is Machine Force (app_gauge_init sets gaugeForce 0).
          ev.bootForce = {
            m: mean(rest.rows.map((x) => x[5])),
            s: mean(rest.rows.map((x) => x[6])),
            maxDiff: Math.max(...rest.rows.map((x) => Math.abs(x[6] - x[5]))),
            sigma: std(rest.rows.map((x) => x[5])),
          };

          // ── Enable: SAFE-03, SAFE-25's second half ──
          const enableBtn = page.getByRole('button', { name: 'Enable motion', exact: true });
          await enableBtn.waitFor({ timeout: DEVICE_WAIT_MS });
          const pre = await snap(page);
          const disableShownBefore = await page.getByRole('button', { name: 'Disable motion', exact: true }).count();
          const en = await pressWatched(H, page, enableBtn, 7500);
          const { tx: enTx, reply: enReply } = writeReply(en.entries, 'WRITE_MOTION_ENABLE', en.t);
          const flip = enReply
            ? frameAfter(en.rec, enReply.t, (f) => f.badges.Motion === 'enabled' && f.badges.Test === 'idle' &&
                f.badges.Restriction === 'NONE' && f.badges.Fault === 'NONE' && f.button?.text === 'Disable motion')
            : null;
          const enStore = enReply ? stateAfter(en.rec, enReply.t, (s) => s.motionEnabled) : null;

          // Enabling energises the bench's bare stepper, whose free rotor snaps to the drive's held phase
          // (within a full step, 12 counts) in the first few hundred ms; the firmware's part is the setpoint.
          let safe03Snap = null;
          const safe03 = async () => {
            must(pre.button?.text === 'Enable motion' && disableShownBefore === 0, `before the press the button was ${buttonLine(pre)}`);
            must(enTx, 'the press sent no WRITE_MOTION_ENABLE');
            must(enReply?.tag === 'ack', `WRITE_MOTION_ENABLE was answered ${enReply?.tag ?? 'never'}`);
            must(flip, `Control never showed Motion: enabled, Test: idle, Restriction: NONE with "Disable motion" (last frame ` +
              `${badgeLine(en.rec.frames.at(-1)?.[1])}, button ${buttonLine(en.rec.frames.at(-1)?.[1])})`);
            const flipMs = flip[0] - enReply.t;
            must(flipMs <= 1500, `the badges flipped ${flipMs} ms after the ack (over 1.5 s)`);
            must(flip[1].button.title === null, `"Disable motion" carries a title: ${buttonLine(flip[1])}`);
            must(enStore?.[1]?.motionEnabled && !enStore[1].testRunning, `the store state disagrees: ${JSON.stringify(enStore?.[1])}`);
            const hold = en.rec.rows.filter((x) => x[0] >= enReply.t && x[0] <= enReply.t + 5000);
            must(hold.length > 50 && hold.at(-1)[0] - hold[0][0] >= 4500, `only ${hold.length} samples over the 5 s hold`);
            const pS = spread(hold.map((x) => x[2])) * enc;
            const sS = spread(hold.map((x) => x[3])) * enc;
            const what = `ack ${enReply.t - enTx.t} ms after the tx; badges and "Disable motion" ${flipMs} ms after the ack ` +
              `(${badgeLine(flip[1])}); over 5 s held: position spread ${fmt(pS, 1)} counts, setpoint spread ${fmt(sS, 1)} counts ` +
              `(${hold.length} samples)`;
            if (pS > 2 + 0.01 && sS <= 0.01) {
              // Where did it move? A snap at energise, then still, is the drive's; drift later is not.
              const late = hold.filter((x) => x[0] >= enReply.t + SNAP_MS);
              const lateS = spread(late.map((x) => x[2])) * enc;
              const off = hold.map((x) => Math.abs(x[2] - hold[0][2]) * enc);
              const peakAt = hold[off.indexOf(Math.max(...off))][0] - enReply.t;
              if (lateS <= 2 + 0.01 && Math.max(...off) <= enc / 200 + 0.01) {
                safe03Snap = `${what}: the position moved ${fmt(Math.max(...off), 1)} counts ${peakAt} ms after the ack and then held ` +
                  `(spread ${fmt(lateS, 1)} counts from ${SNAP_MS} ms on) while the setpoint did not move: the bench's bare stepper, ` +
                  'its free rotor snapping to the drive\'s held phase as the drive energised (under one full step, 12 counts); ' +
                  'the firmware held still. A loaded axis or a servo drive does not snap';
                return safe03Snap;
              }
            }
            must(pS <= 2 + 0.01 && sS <= 2 + 0.01, `it did not hold within 2 counts: ${what}`);
            return `${what}; "the drive energises" shown by the jogs that follow moving the shaft (no probe on ENA)`;
          };
          {
            let out = '';
            let bad = null;
            try {
              out = await safe03();
            } catch (err) {
              bad = msgOf(err);
            }
            if (bad) b.fail('HIL-SAFE-03', bad);
            else if (safe03Snap) b.benchLimit('HIL-SAFE-03', out);
            else b.pass('HIL-SAFE-03', out);
          }

          await b.check('HIL-SAFE-25', async () => {
            // A plain Connect: its first state is the machine's current fault (NONE, idle bench), no transient.
            const ct = conn.trace;
            must(ct.length > 0, 'no machine state after the plain Connect');
            const connFaults = ct.filter((x) => x.fault !== FAULT.NONE).map((x) => `${x.fault}@${x.ms}ms`);
            const connWhat = `plain Connect (marker ${kept.gone === false ? 'kept: not a boot' : 'GONE'}): first state ${conn.stateMs} ms after ` +
              `the press, states ${JSON.stringify(ct.map((x) => [x.ms, x.fault]))}${connFaults.length ? `; faulted ${connFaults.join(', ')}` : '; no fault'}`;
            must(kept.gone === false, `a plain Connect rebooted the machine: ${connWhat}`);
            must(connFaults.length === 0, `a plain Connect showed a fault on an idle bench: ${connWhat}`);
            // A boot: a transient fault may show, NONE within about 1.5 s of the machine answering, then Enable works.
            const t = bootA.trace;
            must(t.length > 0, `no machine state after the reboot; ${connWhat}`);
            const faults = t.filter((x) => x.fault !== FAULT.NONE).map((x) => `${x.fault}@${x.ms}ms`);
            const what = `${connWhat} | reboot (the app's rebootMachine, fingerprint gone ${rb.reboot.fingerprint?.gone}): first state ${bootA.stateMs} ms ` +
              `after the machine answered; states ${JSON.stringify(t.map((x) => [x.ms, x.fault]))}` +
              `${faults.length ? `; faulted ${faults.join(', ')}` : '; no transient fault seen'}`;
            if (bootA.lastFault) {
              must(bootA.lastFault.ms <= 1500, `the boot fault lasted past 1.5 s of the machine answering: ${what}`);
            }
            must(bootA.faultsAfterNone.length === 0, `a fault came back after NONE: ${what}`);
            must(enReply?.tag === 'ack', `the Enable after the boot was answered ${enReply?.tag ?? 'never'}: ${what}`);
            const enabledFrame = frameAfter(en.rec, enReply.t, (f) => f.badges.Motion === 'enabled');
            must(enabledFrame && enabledFrame[0] - enReply.t <= 1500, `'Motion: enabled' not within 1.5 s of the ack: ${what}`);
            return `${what}; Enable acked and 'Motion: enabled' ${enabledFrame[0] - enReply.t} ms after the ack, with no operator action`;
          });

          // ── JOG-03: direction, the 2 mm reading, the travel floor, the scale by drive pulses ──
          // Until the first Home the travel is 0 (where the machine powered up:
          // the reboot above) to Position Max, so the up/down pair runs from
          // Machine 5 mm, and a jog that would end below 0 must be refused.
          const pBoot = (await latest(page)).machinePosition;
          if (pBoot < 5) await jog(page, Number((5 - pBoot).toFixed(4)), 20, cnt);
          const p0 = (await latest(page)).machinePosition;
          const domStart = await readoutText(page, 'Machine Position');
          const j1 = await jog(page, +2, 20, cnt);
          const dom1 = await readoutText(page, 'Machine Position');
          const j2 = await jog(page, -2, 20, cnt);
          const j3 = await jog(page, -2, 20, cnt);
          const dom3 = await readoutText(page, 'Machine Position');
          // A jog that would end 2 mm below the power-up point.
          const floorTry = Number((j3.after.machinePosition + 2).toFixed(3));
          const floorIds = new Set((await notifications(page)).map((n) => n.id));
          const jFloor = await tracedJog(page, -floorTry, 20, 2500);
          const floorAfter = await latest(page);
          const floorToasts = (await notifications(page)).filter((n) => !floorIds.has(n.id));
          // One revolution of drive pulses each way, each after a move the same
          // way: a free stepper sits a direction-dependent fraction of a step
          // behind its field, so the first move after a reversal reads short.
          // Every move also ends with a reversal of a few counts: the trajectory
          // passes its target by about one tick of travel and comes back
          // (dev_servo.c, the braking law), so each move reads a constant few
          // counts short (0-5 seen, varying move to move). 10 mm less 1 mm cancels the
          // part that is constant and divides what varies by 9.
          const olPrimeUp = await openLoop(page, +1, 2, cnt);
          const ol1 = await openLoop(page, +1, 2, cnt);
          const ol5 = await openLoop(page, +10, 2, cnt);
          const olPrimeDown = await openLoop(page, -1, 2, cnt);
          const ol2 = await openLoop(page, -1, 2, cnt);
          const ol5d = await openLoop(page, -10, 2, cnt);
          await jog(page, +2, 20, cnt);
          await b.check('HIL-JOG-03', async () => {
            const d1 = j1.after.machinePosition - j1.before.machinePosition;
            const d2 = j2.after.machinePosition - j2.before.machinePosition;
            const d3 = j3.after.machinePosition - j3.before.machinePosition;
            // Counts per revolution (6400 drive pulses at 6400 pulses/rev), the per-move constant cancelled.
            const upRev = ((ol5.moved - ol1.moved) / 9) * enc;
            const downRev = ((ol2.moved - ol5d.moved) / 9) * enc;
            const what = `from ${fmt(p0, 6)} mm ("${domStart}"): +2 jog moved ${fmt(d1, 6)} mm ("${dom1}"), -2 jogs ` +
              `${fmt(d2, 6)} and ${fmt(d3, 6)} mm, ending at ${fmt(j3.after.machinePosition, 6)} mm ("${dom3}"); open loop ` +
              `at ${servo} pulses/mm: up 1 mm after a reversal ${fmt(olPrimeUp.moved * enc, 1)} counts, then 1 mm ` +
              `${fmt(ol1.moved * enc, 1)} and 10 mm ${fmt(ol5.moved * enc, 1)} -> ${fmt(upRev, 2)} counts per revolution; down ` +
              `${fmt(olPrimeDown.moved * enc, 1)}, ${fmt(ol2.moved * enc, 1)} and ${fmt(ol5d.moved * enc, 1)} -> ` +
              `${fmt(downRev, 2)} counts per revolution (a constant ${fmt(enc - ol1.moved * enc, 1)} / ` +
              `${fmt(enc + ol2.moved * enc, 1)} counts short per move); a ${fmt(floorTry, 3)} mm jog down from ` +
              `${fmt(jFloor.before.machinePosition, 6)} mm: ${JSON.stringify(floorToasts.map((n) => [n.Type, n.Message]))}, ` +
              `moved ${fmt((floorAfter.machinePosition - jFloor.before.machinePosition) * enc, 1)} counts`;
            must(d1 > 0 && Math.abs(d1 - 2) <= 0.001, `+ Jog up did not read +2.000 ± 0.001: ${what}`);
            must(d2 < 0 && d3 < 0, `− Jog down did not decrease the position: ${what}`);
            must(Math.abs(j3.after.machinePosition - (p0 - 2)) <= 0.001, `the two down jogs did not end at start-2.000 ± 0.001: ${what}`);
            must(/^\d/.test(dom3), `the reading after the down jogs is not a plain positive number ("${dom3}"): ${what}`);
            const floorMsg = new RegExp(`^Move refused: -[\\d.]+ mm is outside the travel, 0 to ${fmt(Number(H.machine().config?.['Position Max (mm)']), 0)} mm`);
            must(floorToasts.some((n) => /^WARN/.test(String(n.Type)) && floorMsg.test(n.Message)),
              `a jog below the power-up point was not refused with the WARNING 'Move refused: <x> mm is outside the travel, 0 to <Position Max> mm': ${what}`);
            must(Math.abs(floorAfter.machinePosition - jFloor.before.machinePosition) * enc <= 2 + 0.01,
              `the refused jog below the travel moved the axis: ${what}`);
            must(Math.abs(upRev - enc) <= 1 && Math.abs(downRev - enc) <= 1,
              `one revolution of the shaft (6400 drive pulses) did not read 2400/${enc} mm ± 1 count: ${what}`);
            return `${what}. The scale is checked by drive pulses (the drive at 6400/rev turns the shaft one revolution per ` +
              '6400) instead of a hand turn, from the 10 mm and 1 mm moves so the few counts each move ends short cancel';
          });

          // ── JOG-02: a parked axis does not hunt ──
          const j5 = await jog(page, +4, 20, cnt, { holdMs: 5000 });
          keep('JOG-02 jog 4 mm at 20 mm/s, then 5 s parked', j5.rec.rows);
          await b.check('HIL-JOG-02', async () => {
            const rows = j5.rec.rows.filter((x) => x[0] >= j5.tClick);
            const target = j5.after.machineSetpoint;
            const iArr = rows.findIndex((x) => Math.abs(x[3] - target) < 1e-7 && Math.abs(x[4] - target) < 0.5 * cnt);
            must(iArr >= 0, 'the trajectory never reached the target in the recording');
            const settling = rows.slice(iArr);
            const worst = Math.max(...settling.map((x) => Math.abs(x[2] - x[3])));
            const tEnd = rows.at(-1)[0];
            const parked = rows.filter((x) => x[0] >= tEnd - 5000);
            const pS = spread(parked.map((x) => x[2])) * enc;
            const offs = parked.map((x) => Math.abs(x[2] - x[3]) * enc).sort((a2, b2) => a2 - b2);
            const off = offs.at(-1);
            const offMedian = offs[Math.floor(offs.length / 2)];
            const outside = offs.filter((o) => o > 2.01).length;
            const setS = spread(parked.map((x) => x[3])) * enc;
            const past = Math.max(...rows.map((x) => x[4] - target)) * enc;
            const what = `4 mm at 20 mm/s (commanded passed the target by up to ${fmt(past, 1)} counts before settling on it): ` +
              `after the trajectory arrived, worst |pos-setpoint| ${fmt(worst * 1000, 2)} um over ` +
              `${settling.length} samples; parked 5 s (${parked.length} samples): position spread ${fmt(pS, 1)} counts, ` +
              `|pos-setpoint| ${fmt(offMedian, 1)} counts (median), up to ${fmt(off, 1)} in ${outside} sample(s), setpoint ` +
              `spread ${fmt(setS, 1)} counts`;
            must(parked.length > 100 && parked.at(-1)[0] - parked[0][0] >= 4500, `the parked window is short: ${what}`);
            must(worst < 0.12, `the axis strayed 0.12 mm or more from its setpoint while settling: ${what}`);
            // The servo stops the moment the encoder reads inside the In-Position Window (dev_servo.c,
            // the park), and the overshoot brings it in from beyond the target, so it parks on the
            // window's far edge; an encoder edge there can flicker one count out, which the
            // spread clause allows. The parked position is the median reading.
            must(offMedian <= window + 0.01, `parked outside the ${window}-count In-Position Window: ${what}`);
            must(off <= window + 1 + 0.01, `a parked reading strayed more than 1 count past the In-Position Window: ${what}`);
            must(pS <= 1 + 0.01, `the parked position wandered more than 1 count (hunting): ${what}`);
            must(setS <= 1e-6, `the setpoint moved while parked: ${what}`);
            return `${what}${outside ? '; the reading past the window is one count of encoder flicker on the edge it parks on' : ''}`;
          });

          // ── LIVE-03: Machine Target is the move's end; Machine Setpoint shows the commanded trajectory sweeping ──
          const j6 = await jog(page, +10, 2, cnt);
          keep('LIVE-03 jog 10 mm at 2 mm/s', j6.rec.rows);
          let twin = null;
          let csvError = null;
          let csvNote = '';
          const live03 = async () => {
            const start = j6.before.machinePosition;
            const goal = start + 10;
            const rows = j6.rec.rows.filter((x) => x[0] >= j6.tClick);
            const setWas = j6.before.machineSetpoint;
            const iSet = rows.findIndex((x) => Math.abs(x[3] - setWas) > 0.5 * cnt);
            must(iSet >= 0, 'the live setpoint never changed');
            const sets = rows.slice(iSet).map((x) => x[3]);
            const tAt1mm = rows.find((x) => x[4] - start >= 1)?.[0] ?? Infinity;
            const moveFrames = j6.rec.frames.filter(([t]) => t >= j6.tClick);
            const domFrames = moveFrames.map(([t, f]) => [t, parseFloat(f.readouts['Machine Target'])]);
            const domHit = domFrames.find(([, x]) => Math.abs(x - goal) <= 0.0015);
            const domAfter = domHit ? domFrames.filter(([t]) => t >= domHit[0]) : [];
            // The Machine Setpoint readout: the commanded value of a live sample of the last 250 ms
            // (useStore.ts SAMPLE_MIRROR_INTERVAL_MS), within the readout's 3 decimals.
            const spFrames = moveFrames.map(([t, f]) => [t, parseFloat(f.readouts['Machine Setpoint'])]).filter(([, x]) => Number.isFinite(x));
            const spBetween = new Set(spFrames.filter(([, x]) => x > start + 0.01 && x < goal - 0.01).map(([, x]) => x));
            const spOff = spFrames.filter(([t, x]) => {
              const near = j6.rec.rows.filter((r) => r[0] <= t + 20 && r[0] >= t - 400).map((r) => r[4]);
              return near.length > 0 && (x < Math.min(...near) - 0.0015 || x > Math.max(...near) + 0.0015);
            });
            const spEnd = spFrames.at(-1)?.[1];
            const cmd = rows.map((x) => x[4]);
            const pos = rows.map((x) => x[2]);
            const between = new Set(cmd.filter((x) => x > start + 0.5 * cnt && x < goal - 0.5 * cnt).map((x) => Math.round(x * 1e6)));
            let cmdDrop = 0;
            let posDrop = 0;
            for (let i = 1; i < rows.length; i++) {
              cmdDrop = Math.max(cmdDrop, cmd[i - 1] - cmd[i]);
              posDrop = Math.max(posDrop, pos[i - 1] - pos[i]);
            }
            const what = `10 mm at 2 mm/s from ${fmt(start, 4)}: live target changed ${rows[iSet][0] - j6.tClick} ms after the ` +
              `click to ${fmt(sets[0], 6)} (goal ${fmt(goal, 6)}), spread after ${fmt(spread(sets) * enc, 1)} counts; Machine Target readout ` +
              `"${domHit ? domHit[1] : '?'}" ${domHit ? domHit[0] - j6.tClick : '—'} ms after the click (trajectory reached +1 mm ` +
              `at ${tAt1mm - j6.tClick} ms), ${new Set(domAfter.map(([, x]) => x)).size} value(s) after; Machine Setpoint readout took ` +
              `${spBetween.size} values between start and goal, ${spOff.length} of ${spFrames.length} off the commanded value of the ` +
              `last 400 ms, ended "${spEnd}"; live commanded took ` +
              `${between.size} distinct values in between, largest drop ${fmt(cmdDrop * enc, 1)} counts, ended ` +
              `${fmt((cmd.at(-1) - goal) * enc, 1)} counts off; position largest drop ${fmt(posDrop * enc, 1)} counts, ended ` +
              `${fmt((pos.at(-1) - goal) * enc, 1)} counts off (${rows.length} samples)`;
            must(Math.abs(sets[0] - goal) <= cnt + 2e-6 && spread(sets) <= 1e-9, `the live target was not the move's end, constant: ${what}`);
            must(domHit && domHit[0] <= tAt1mm, `the Machine Target readout did not show the end at the start of the move: ${what}`);
            must(new Set(domAfter.map(([, x]) => x)).size === 1, `the Machine Target readout changed during the move: ${what}`);
            must(spBetween.size >= 10, `the Machine Setpoint readout did not sweep with the trajectory: ${what}`);
            must(spOff.length === 0, `the Machine Setpoint readout showed something other than the commanded trajectory: ${what}`);
            must(Math.abs(spEnd - goal) <= 0.0015, `the Machine Setpoint readout did not end at the target: ${what}`);
            must(between.size >= 20, `the commanded value did not sweep: ${what}`);
            must(Math.abs(cmd.at(-1) - goal) <= cnt + 2e-6, `commanded did not end on the target: ${what}`);
            must(Math.abs(pos.at(-1) - goal) <= 3 * cnt + 2e-6, `position did not end within 1.25 um of the target: ${what}`);
            // Monotonic: the live stream (16 ms apart, so a short excursion at the end can fall
            // between samples) and the same move recorded at 1 kHz.
            must(twin, `the 1 kHz recording of the same move is missing (${csvError ?? 'no CSV'}): ${what}`);
            const both = `${what}; recorded twin (G1 10 mm at 2 mm/s in a test, 1 kHz${csvNote ? `; ${csvNote}` : ''}): ${twin.text}`;
            must(cmdDrop <= cnt + 2e-6 && posDrop <= cnt + 2e-6,
              `BUG-49: commanded or position went backwards by more than 1 count on the live stream (the trajectory passes its ` +
              `target and comes back, dev_servo.c braking law): ${both}`);
            must(twin.overshoot <= 1.01 && twin.cmdDrop <= 1.01,
              `BUG-49: the commanded trajectory does not rise monotonically to the target: it passes it and comes back (dev_servo.c ` +
              `braking law): ${both}`);
            return both;
          };

          // ── ZERO-01: Zero length zeroes Sample Position only ──
          const z0 = await latest(page);
          const zl = await pressWatched(H, page, page.getByRole('button', { name: 'Zero length', exact: true }), 1500);
          const toastsBefore = new Set((await notifications(page)).map((n) => n.id));
          const errorsBefore = errors.length;
          const tDbl = await pageNow(page);
          await page.getByRole('button', { name: 'Zero length', exact: true }).dblclick();
          await waitPageTime(page, 1000);
          const zDbl = await latest(page);
          const dblEntries = await logSince(H, page, tDbl);
          const dblToasts = (await notifications(page)).filter((n) => !toastsBefore.has(n.id));
          const j7 = await jog(page, +2, 20, cnt);
          const dom7 = await readoutText(page, 'Sample Position');
          const j8 = await jog(page, -4, 20, cnt);
          const dom8 = await readoutText(page, 'Sample Position');
          await b.check('HIL-ZERO-01', async () => {
            const tc = zl.rec.clicks.find((c) => c[1] === 'Zero length')?.[0] ?? zl.t;
            const rows = zl.rec.rows.filter((x) => x[0] >= tc);
            const hit = rows.find((x) => Math.abs(x[7]) <= cnt + 2e-6);
            const afterHit = hit ? rows.filter((x) => x[0] >= hit[0]) : [];
            const mDev = Math.max(...rows.map((x) => Math.abs(x[2] - z0.machinePosition))) * enc;
            const writes = dblEntries.filter((e) => e.cat === 'proto' && e.tag === 'tx' && /^WRITE_GAUGE_LENGTH/.test(e.msg ?? '')).length;
            const replies = dblEntries.filter((e) => e.cat === 'proto' && /^(ack|nack)$/.test(e.tag) && /^WRITE_GAUGE_LENGTH/.test(e.msg ?? '')).map((e) => e.tag);
            const s7 = j7.after.samplePosition;
            const s8 = j8.after.samplePosition;
            const what = `before: machine ${fmt(z0.machinePosition, 4)}, sample ${fmt(z0.samplePosition, 4)} mm; Zero length: sample ` +
              `${hit ? `${fmt(hit[7] * enc, 1)} counts ${hit[0] - tc} ms after the click` : 'never zero'}, machine moved ` +
              `${fmt(mDev, 1)} counts; double-click: ${writes} write(s) ${JSON.stringify(replies)}, sample ` +
              `${fmt(zDbl.samplePosition * enc, 1)} counts, new toasts ${JSON.stringify(dblToasts.map((n) => [n.Type, n.Message]))}, ` +
              `page errors ${errors.length - errorsBefore}; +2 jog: sample ${fmt(s7, 6)} ("${dom7}"), machine ` +
              `${fmt(j7.after.machinePosition - z0.machinePosition, 6)} from before; -4 jog: sample ${fmt(s8, 6)} ("${dom8}")`;
            must(Math.abs(z0.samplePosition - z0.machinePosition) <= cnt + 2e-6 && Math.abs(z0.samplePosition) > 1,
              `the sample offset was not unzeroed before the press, so the press could not be told from no press: ${what}`);
            must(hit && hit[0] - tc <= 1000, `Sample Position did not read 0 within 1 count within 1 s: ${what}`);
            must(afterHit.every((x) => Math.abs(x[7]) <= cnt + 2e-6), `Sample Position left 0 after the zero: ${what}`);
            must(mDev <= 2 + 0.01, `Machine Position changed with Zero length: ${what}`);
            must(Math.abs(zDbl.samplePosition) <= cnt + 2e-6, `the double-click left Sample Position off zero: ${what}`);
            must(!dblToasts.some((n) => n.Type === 'ERROR') && errors.length === errorsBefore, `the double-click raised an error: ${what}`);
            must(Math.abs(s7 - 2) <= (window + 1) * cnt + 2e-6, `the +2 mm jog did not read Sample 2.000 (± the In-Position Window and 1 count): ${what}`);
            must(Math.abs(j7.after.machinePosition - z0.machinePosition - 2) <= 3 * cnt + 2e-6, `Machine Position did not move 2 mm: ${what}`);
            must(s8 < 0 && /^-\d/.test(dom8) && Math.abs(s8 + 2) <= 4 * cnt + 2e-6, `below the zero did not read negative: ${what}`);
            return what;
          });

          // ── ZERO-02: Zero force tares Sample Force only (no load can be added here) ──
          await recStart(page);
          await waitPageTime(page, 1200);
          const fb = await recStop(page);
          const zf = await pressWatched(H, page, page.getByRole('button', { name: 'Zero force', exact: true }), 2200);
          const zl2 = await pressWatched(H, page, page.getByRole('button', { name: 'Zero length', exact: true }), 2200);
          let zero02 = null;
          try {
            const bf = ev.bootForce;
            const F0 = mean(fb.rows.map((x) => x[5]));
            const sigma = std(fb.rows.map((x) => x[5]));
            const tolN = Math.max(4 * sigma, 0.02);
            const tcF = zf.rec.clicks.find((c) => c[1] === 'Zero force')?.[0] ?? zf.t;
            const wF = zf.rec.rows.filter((x) => x[0] >= tcF + 1000);
            const tcL = zl2.rec.clicks.find((c) => c[1] === 'Zero length')?.[0] ?? zl2.t;
            const wL = zl2.rec.rows.filter((x) => x[0] >= tcL + 1000);
            const sF = mean(wF.map((x) => x[6]));
            const mF = mean(wF.map((x) => x[5]));
            const tares = wF.map((x) => x[5] - x[6]).sort((a, b2) => a - b2);
            const tare = tares[Math.floor(tares.length / 2)];
            const tareTight = wF.filter((x) => Math.abs(x[5] - x[6] - tare) <= 0.0015).length / wF.length;
            const sPosBefore = mean(fb.rows.map((x) => x[7]));
            const sPosAfterF = mean(wF.map((x) => x[7]));
            const sL = mean(wL.map((x) => x[6]));
            const tareL = mean(wL.map((x) => x[5] - x[6]));
            const sPosAfterL = Math.max(...wL.map((x) => Math.abs(x[7])));
            const what = `at boot Sample = Machine force (${fmt(bf.s, 4)} vs ${fmt(bf.m, 4)} N, worst per-sample gap ${fmt(bf.maxDiff, 4)} N); ` +
              `rest ${fmt(F0, 4)} N, sigma ${fmt(sigma * 1000, 1)} mN; 1 s after Zero force: sample ${fmt(sF, 4)} N, machine ` +
              `${fmt(mF, 4)} N, tare ${fmt(tare, 4)} N with ${Math.round(tareTight * 100)}% of samples within 1.5 mN of ` +
              `machine-sample=tare, sample position ${fmt(sPosBefore, 6)} -> ${fmt(sPosAfterF, 6)} mm; then Zero length: sample ` +
              `position within ${fmt(sPosAfterL * enc, 1)} counts of 0, sample force ${fmt(sL, 4)} N, tare ${fmt(tareL, 4)} N`;
            must(Math.abs(bf.s - bf.m) <= 0.002, `the boot force offset is not 0: ${what}`);
            must(wF.length > 30 && wL.length > 30, `too few samples after the presses: ${what}`);
            must(Math.abs(sF) <= tolN, `Sample Force is not about 0 after Zero force (tolerance ${fmt(tolN, 3)} N): ${what}`);
            must(Math.abs(mF - F0) <= tolN, `Machine Force changed with Zero force: ${what}`);
            must(tareTight >= 0.9, `Sample Force does not track Machine Force minus the tare: ${what}`);
            must(Math.abs(sPosAfterF - sPosBefore) <= cnt + 2e-6, `Zero force moved Sample Position: ${what}`);
            must(sPosAfterL <= cnt + 2e-6, `Zero length did not zero Sample Position: ${what}`);
            must(Math.abs(sL - sF) <= tolN && Math.abs(tareL - tare) <= 0.003, `Zero length moved Sample Force: ${what}`);
            zero02 = { ok: true, what };
          } catch (err) {
            zero02 = { ok: false, what: msgOf(err) };
          }
          if (zero02.ok) {
            b.blocked('HIL-ZERO-02',
              'a person hangs a known mass m on the load cell after Zero force (no weight can be applied on this bench) — ' +
              'expected: Machine Force and Sample Force both change by m*9.81 N (sign per the sensitivity) and Sample Force ' +
              `reads only that increase. Everything else held: ${zero02.what}`);
          } else {
            b.fail('HIL-ZERO-02', zero02.what);
          }

          // ── LIVE-08: no specimen; the slack half recast as "force stays within noise after the zeros" ──
          const j9 = await jog(page, +10, 20, cnt);
          await recStart(page);
          await waitPageTime(page, 2000);
          const slack = await recStop(page);
          {
            const f = slack.rows.map((x) => x[6]);
            const worst = Math.max(...f.map(Math.abs));
            const what = `after Zero length and Zero force, +10 mm (sample ${fmt(j9.after.samplePosition, 3)} mm): Sample Force ` +
              `over 2 s within ${fmt(worst, 4)} N of 0 (${f.length} samples, mean ${fmt(mean(f), 4)} N)`;
            if (f.length > 40 && worst < 0.15) {
              b.blocked('HIL-LIVE-08',
                'fit a spring or specimen between the grips that engages after about 15 mm, then Zero length, Zero force, ' +
                'jog +10 and +10 mm — expected: Sample Force within 0.15 N at +10 mm (slack) and over 0.1 N (and over the ' +
                `slack mean + 0.1 N) past 15 mm, back within 0.15 N after jogging down. The bare-bench half held: ${what}`);
            } else {
              b.fail('HIL-LIVE-08', `on the bare bench the force did not stay within 0.15 N in "slack": ${what}`);
            }
          }

          // ── LIVE-04: resolution, live (a 0.01 mm jog at 0.1 mm/s) ──
          await setJog(page, 0.01, 0.1);
          const r0 = await latest(page);
          await recStart(page);
          await waitPageTime(page, 300);
          await press(jogButton(page, true));
          await settle(page, { setWas: r0.machineSetpoint, cnt, timeoutMs: 10_000 });
          await waitPageTime(page, 300);
          const res = await recStop(page);
          keep('LIVE-04 jog 0.01 mm at 0.1 mm/s', res.rows);
          // Back down near the origin, then the CSV half: a test move (a jog is never recorded).
          const back = await latest(page);
          await jog(page, -Math.max(0.1, Math.round(back.machinePosition * 1000) / 1000), 20, cnt);
          let csv = null;
          try {
            await press(page.getByRole('button', { name: 'Zero length', exact: true }));
            await chooseDataFolder(page);
            await H.seedProfiles(page, { sample: { ...SAMPLE, maxDisplacement: 40 }, motion: recordedTwin('GM-Twin') });
            await selectTest(page, SAMPLE.serial, 'GM-Twin');
            csvNote = await runAndDownloadRecovering(H, page);
            csv = await H.readDownloadedCsvSeries(page);
          } catch (err) {
            csvError = msgOf(err);
          }
          if (csv) {
            // The first move: up to where the setpoint first falls 50 counts below its running max (the move back).
            const sp = csv.setpoint.map((um) => um / 1000);
            const ps = csv.pos.map((um) => um / 1000);
            let runMax = -Infinity;
            let iEnd = sp.length;
            for (let i = 0; i < sp.length; i++) {
              runMax = Math.max(runMax, sp[i]);
              if (runMax - sp[i] > 50 * cnt) {
                iEnd = i;
                break;
              }
            }
            const w = sp.slice(0, iEnd);
            const peak = Math.max(...w);
            const near = w.filter((x) => peak - x <= 20 * cnt).map((x) => Math.round(x * 1e6));
            const counts = new Map();
            for (const x of near) counts.set(x, (counts.get(x) ?? 0) + 1);
            const held = [...counts.entries()].sort((a2, b2) => b2[1] - a2[1])[0][0] / 1e6;
            let cmdDrop = 0;
            let posPeak = -Infinity;
            for (let i = 1; i < w.length; i++) cmdDrop = Math.max(cmdDrop, w[i - 1] - w[i]);
            for (let i = 0; i < iEnd; i++) posPeak = Math.max(posPeak, ps[i]);
            const iPeak = w.indexOf(peak);
            const start = ps[0];
            twin = {
              overshoot: (peak - held) / cnt,
              cmdDrop: cmdDrop / cnt,
              text: `from ${fmt(start, 6)} the commanded rose to ${fmt(peak, 6)} at ${fmt(csv.time[iPeak] / 1e6, 3)} s and ` +
                `held at ${fmt(held, 6)} (${fmt(held - start, 6)} mm of travel): it passed the target by ` +
                `${fmt((peak - held) / cnt, 1)} counts, largest step back ${fmt(cmdDrop / cnt, 1)} counts; position peaked ` +
                `${fmt((posPeak - held) / cnt, 1)} counts past it`,
            };
          }
          await b.check('HIL-LIVE-03', live03);
          await b.check('HIL-LIVE-04', async () => {
            const spacing = (nms) => {
              const d = [...new Set(nms)].sort((a, b2) => a - b2);
              const base = d[0];
              const bad = d.filter((x) => {
                const k = Math.round((x - base) / q);
                // Positions are truncated to whole nm (IO_positionFeedback.c:83-98) on both
                // sides of a difference, toward zero: up to 2 nm off across the origin.
                return Math.abs(x - base - k * q) > 2;
              });
              return { distinct: d.length, bad: bad.length, span: d.at(-1) - base };
            };
            const nm = res.rows.map((x) => Math.round(x[2] * 1e6));
            let first = -1;
            let last = -1;
            for (let i = 1; i < nm.length; i++) {
              if (nm[i] !== nm[i - 1]) {
                if (first < 0) first = i;
                last = i;
              }
            }
            const moving = first >= 0 ? nm.slice(first, last + 1) : [];
            const offUm = (xs) => xs.filter((x) => x % 1000 !== 0).length;
            const liveS = spacing(nm);
            const liveWhat = `live: ${nm.length} samples over the 0.01 mm jog at 0.1 mm/s, ${liveS.distinct} distinct positions ` +
              `spanning ${liveS.span} nm, ${liveS.bad} off a multiple of ${fmt(q, 2)} nm by more than 2 nm; ${offUm(moving)} of ` +
              `${moving.length} samples while moving (${offUm(nm)} of ${nm.length} overall) off a whole micrometre`;
            must(liveS.distinct >= 3, `too few distinct live positions: ${liveWhat}`);
            must(liveS.bad === 0, `live positions are not whole encoder counts: ${liveWhat}`);
            must(moving.length > 0 && offUm(moving) > moving.length / 20, `live positions do not carry sub-micron detail: ${liveWhat}`);
            must(csv, `CSV half: the recorded test produced no data (${csvError ?? 'empty CSV'}); ${liveWhat}`);
            const cnm = csv.pos.map((um) => Math.round(um * 1000));
            const csvS = spacing(cnm);
            const csvWhat = `CSV (a test: G1 10 mm at 2 mm/s)${csvNote ? ` [${csvNote}]` : ''}: ${cnm.length} rows, ${csvS.distinct} distinct positions, ` +
              `${csvS.bad} off a multiple of ${fmt(q, 2)} nm, ${offUm(cnm)} rows off a whole micrometre`;
            must(csvS.distinct >= 3 && csvS.bad === 0, `CSV positions are not whole encoder counts: ${liveWhat}; ${csvWhat}`);
            must(offUm(cnm) > cnm.length / 20, `CSV positions do not carry sub-micron detail: ${liveWhat}; ${csvWhat}`);
            return `${liveWhat}; ${csvWhat}. A jog is never recorded (app_monitor.c:298-313), so the CSV half ran as a test move`;
          });

          b.blocked('HIL-HOME-03',
            'wire an upper endstop switch, or a GPIO/relay driving P19 active (high), to trip during Home; this P2-EVAL has ' +
              'nothing on P19, so Home seeks Position Max (100 mm) down at Homing Velocity, reaches that target and ends ' +
              'with "Homing failed: the upper limit switch was not found within Position Max" and no reference — expected with the switch: a seek down at ' +
              '10 mm/s, "Restriction: UPPER_ENDSTOP" at the trip, a stop of about 1 s, the position set to ' +
              'Jaw Offset (25.000 mm) and a backoff to Jaw Offset + Homing Offset (30.000 mm) within 1.25 um, then ' +
              '"Restriction: NONE"');
        } catch (err) {
          firstError ??= msgOf(await withMachineState(m.page, err));
        } finally {
          if (m.page) await motionOff(m.page);
          await m.close();
        }
        b.finish(firstError);
        v.settle();
        if (firstError) throw new Error(firstError);
      },
    },

    // ════════════════════════════════════════════════════════════════════
    {
      id: S2,
      name: 'State badges through DISABLED/MANUAL/TEST/RESTRICTED/fault; the motion button in every state; SERVO_STALL by each trip, and clearing it',
      async run() {
        const v = H.verdicts(S2);
        const b = book(v, S2_IDS);
        const { bench, enc, servo, cnt, window } = benchConstants();
        const m = machineSession();
        let firstError = null;
        let restoreError = null;
        // Evidence, step by step; the verdicts are given at the end from whatever was reached.
        const ev = { live01: [], safe04: [], f09: {}, f10: {} };
        const keep = sampleKeeper(S2);
        const step = (list, ok, text) => list.push({ ok, text });
        try {
          // ── 1. A boot on the bench profile (the app's own reboot), watched on Control ──
          let page = await m.open();
          await motionOff(page);
          const hint = await hints(page);
          const rb = await watchReboot(H, page, { via: 'app', windowMs: 3000 });
          const bA = analyseWatch(rb, rb.tUp ?? rb.tCmd, rb.tAnswer ?? rb.tUp ?? rb.tCmd);
          {
            const r = bA.ready;
            step(ev.live01, Boolean(r) && r.f.titles.Fault === hint.fault[FAULT.NONE] &&
              r.f.titles.Restriction === hint.restriction[RESTRICTION.NONE] && r.f.tones.Motion === 'warn',
              `DISABLED after a reboot (fingerprint gone ${rb.reboot.fingerprint?.gone}): ${r ? `${badgeLine(r.f)} at ${r.ms} ms, Motion ` +
                `tone-${r.f.tones.Motion}, ${bannerLine(r.f)}, titles "${r.f.titles.Fault}" / "${r.f.titles.Restriction}"` : 'never'}`);
            step(ev.safe04, bA.ellipsisFrames > 0 && bA.unknownButtons.every((x) => x === `${UNKNOWN_BUTTON}/disabled`) &&
              r && r.f.button.text === 'Enable motion' && r.f.button.title === null && !r.f.button.disabled,
              `unknown state (the reconnect after the reboot): ${bA.ellipsisFrames} frames of ${JSON.stringify(bA.unknownButtons)} ` +
              `before the first state (${bA.stateMs} ms); then ${r ? buttonLine(r.f) : 'no "Enable motion"'}`);
          }

          // ── 2. Enable → MANUAL ──
          const en = await pressWatched(H, page, page.getByRole('button', { name: 'Enable motion', exact: true }), 2500);
          {
            const { reply } = writeReply(en.entries, 'WRITE_MOTION_ENABLE', en.t);
            const fr = reply ? frameAfter(en.rec, reply.t, (f) => f.badges.Motion === 'enabled') : null;
            const st = reply ? stateAfter(en.rec, reply.t, (x) => x.motionEnabled) : null;
            const ok = reply?.tag === 'ack' && fr && fr[0] - reply.t <= 1500 && fr[1].badges.Test === 'idle' &&
              fr[1].badges.Restriction === 'NONE' && fr[1].tones.Motion === 'ok' && fr[1].banner?.title === 'Ready' &&
              fr[1].banner?.tone === 'ready' && st?.[1].testRunning === false && st?.[1].restrictedReason === 0;
            step(ev.live01, ok, `MANUAL: enable ${reply?.tag ?? 'unanswered'}, ${fr ? `${badgeLine(fr[1])} (Motion tone-${fr[1].tones.Motion}), ` +
              `${bannerLine(fr[1])} ${fr[0] - reply.t} ms after it` : 'never enabled'}; store ${JSON.stringify(st?.[1])}`);
            step(ev.safe04, Boolean(fr && fr[1].button?.text === 'Disable motion' && fr[1].button.title === null),
              `motion on: ${fr ? buttonLine(fr[1]) : '—'}`);
          }

          // ── 3. A non-stall fault, staged: the bench cannot raise one without a person ──
          for (const [reason, on] of [[FAULT.FORCE_GAUGE_COMMUNICATION, true], [FAULT.ESD_SWITCH, false]]) {
            const st = await stageFault(page, reason, on);
            const name = reason === FAULT.ESD_SWITCH ? 'ESD_SWITCH' : 'FORCE_GAUGE_COMMUNICATION';
            const ok = st.staged && st.f.button?.text === 'Disable motion' && st.f.button.title === hint.fault[reason] &&
              st.f.badges.Fault === name && st.f.faultError;
            step(ev.safe04, ok, `staged fault ${reason} with motion ${on ? 'on' : 'off'}: ${badgeLine(st.f)}, button ${buttonLine(st.f)}`);
            // LIVE-01's fault rendering: tone-danger and the banner 'Faulted: <ENUM>'.
            step(ev.live01, st.staged && st.f.faultError && st.f.banner?.tone === 'fault' && st.f.banner?.title === `Faulted: ${name}`,
              `fault (staged ${name}): Fault tone-${st.f.tones.Fault}, ${bannerLine(st.f)}`);
          }
          await waitPageTime(page, 1500);
          {
            const st = await snap(page);
            step(ev.safe04, st.state?.faultedReason === FAULT.NONE && st.button?.text === 'Disable motion',
              `the next poll put the real state back: ${badgeLine(st)}, button ${buttonLine(st)}`);
          }

          // ── 4. TEST (a 0.3 mm test from Sample 0) ──
          await chooseDataFolder(page);
          await H.seedProfiles(page, { sample: SAMPLE, motion: slowTest('GM-State') });
          await page.goto(CONTROL_URL);
          await press(page.getByRole('button', { name: 'Zero length', exact: true }));
          await waitPageTime(page, 500);
          await selectTest(page, SAMPLE.serial, 'GM-State');
          await recStart(page);
          const tRun = await pageNow(page);
          const started = await runTest(page);
          {
            const t0 = Date.now();
            let saw = false;
            while (started.started && Date.now() - t0 < H.RUN_WAIT_MS) {
              const st = await snap(page);
              if (st.badges.Test === 'running') saw = true;
              if (saw && st.badges.Test === 'idle') break;
              await waitPageTime(page, 100);
            }
            const rec = await recStop(page);
            const entries = await logSince(H, page, tRun);
            const { reply } = writeReply(entries, 'WRITE_TEST_RUN', tRun);
            const run = reply ? frameAfter(rec, reply.t, (f) => f.badges.Test === 'running') : null;
            const st = reply ? stateAfter(rec, reply.t, (x) => x.testRunning) : null;
            const idle = run ? frameAfter(rec, run[0], (f) => f.badges.Test === 'idle') : null;
            const ok = started.started && reply?.tag === 'ack' && run && run[0] - reply.t <= 1500 && run[1].badges.Motion === 'enabled' &&
              run[1].tones.Test === 'info' && run[1].banner?.title === 'Test running' && run[1].banner?.tone === 'test' &&
              st && st[1].motionEnabled && idle;
            step(ev.live01, ok, `TEST: runner '${started.message}', test_run ${reply?.tag ?? 'unanswered'}; ${run ? `${badgeLine(run[1])} ` +
              `(Test tone-${run[1].tones.Test}), ${bannerLine(run[1])} ${run[0] - reply.t} ms after the ack` +
              ` (store testRunning ${st ? `${st[0] - reply.t} ms` : 'never'})` : '"Test: running" never shown'}; ` +
              `${idle ? `${badgeLine(idle[1])} ${idle[0] - run[0]} ms later` : 'never idle again'}`);
          }

          // ── 5. Disable → DISABLED ──
          const dis = await pressWatched(H, page, page.getByRole('button', { name: 'Disable motion', exact: true }), 2500);
          {
            const { reply } = writeReply(dis.entries, 'WRITE_MOTION_ENABLE', dis.t);
            const fr = reply ? frameAfter(dis.rec, reply.t, (f) => f.badges.Motion === 'disabled') : null;
            step(ev.live01, reply?.tag === 'ack' && fr && fr[0] - reply.t <= 1500 && fr[1].badges.Test === 'idle' &&
              fr[1].banner?.title === 'Motion is off' && fr[1].tones.Motion === 'warn',
              `DISABLED: disable ${reply?.tag ?? 'unanswered'}, ${fr ? `${badgeLine(fr[1])}, ${bannerLine(fr[1])} ${fr[0] - reply.t} ms after it` : 'never disabled'}`);
          }

          // ── 6. Reboot: Servo 1/8 (the travel check) and Tensile Force Max under the size of the force at rest (RESTRICTED) ──
          const restForce = (await latest(page)).machineForce;
          const tension = tensionPastRest(restForce);
          page = await m.rebootInto({ ...bench, 'Servo (step/mm)': servo / 8, 'Tensile Force Max (N)': tension });
          await liveKnown(page);
          const rBoot = await waitSnap(page, (f) => f.badges.Fault === 'NONE' && f.badges.Restriction === 'MACHINE_TENSION',
            'Restriction: MACHINE_TENSION at boot');
          const rEn = await pressWatched(H, page, page.getByRole('button', { name: 'Enable motion', exact: true }), 2500);
          {
            const { reply } = writeReply(rEn.entries, 'WRITE_MOTION_ENABLE', rEn.t);
            const fr = reply ? frameAfter(rEn.rec, reply.t, (f) => f.badges.Motion === 'enabled') : null;
            const st = reply ? stateAfter(rEn.rec, reply.t, (x) => x.motionEnabled) : null;
            const ok = reply?.tag === 'ack' && fr && fr[0] - reply.t <= 1500 && fr[1].badges.Restriction === 'MACHINE_TENSION' &&
              fr[1].titles.Restriction === hint.restriction[RESTRICTION.MACHINE_TENSION] && fr[1].badges.Fault === 'NONE' &&
              fr[1].tones.Restriction === 'warn' && fr[1].banner?.title === 'Restricted: MACHINE_TENSION' &&
              st?.[1].restrictedReason === RESTRICTION.MACHINE_TENSION;
            step(ev.live01, ok, `RESTRICTED (Tensile Force Max ${tension} N under ${fmt(restForce, 3)} N at rest): at boot ` +
              `${badgeLine(rBoot)}; enable ${reply?.tag ?? 'unanswered'}, ${fr ? `${badgeLine(fr[1])} (Restriction tone-${fr[1].tones.Restriction}), ` +
              `${bannerLine(fr[1])} ${fr[0] - reply.t} ms after it, restriction title "${fr[1].titles.Restriction}"` : 'never enabled'}; ` +
              `store ${JSON.stringify(st?.[1])}`);
          }

          // ── 7. FAULT-09: the travel check (Servo 1/8), the labels, the latch ──
          const tc = await tracedJog(page, +5, 5, 3000);
          keep('travel check: 1/8 scale, 5 mm at 5 mm/s', tc.rec.rows);
          const tcA = stallAnalysis(tc, +1);
          ev.f09.travel = tcA;
          const stalled = await waitSnap(page, (f) => f.badges.Fault === 'SERVO_STALL', 'Fault: SERVO_STALL', 5000);
          ev.f09.labels = stalled;
          step(ev.live01, stalled.titles.Fault === hint.fault[FAULT.SERVO_STALL] && stalled.faultError &&
            stalled.state?.faultedReason === FAULT.SERVO_STALL && stalled.banner?.tone === 'fault' &&
            stalled.banner?.title === 'Faulted: SERVO_STALL',
            `fault: ${badgeLine(stalled)}, Fault tone-${stalled.tones.Fault}, title "${stalled.titles.Fault}", ${bannerLine(stalled)}`);
          step(ev.safe04, stalled.button?.text === STALL_BUTTON && stalled.button.title === hint.fault[FAULT.SERVO_STALL],
            `SERVO_STALL: ${buttonLine(stalled)}`);
          const pStall = (await latest(page)).machinePosition;
          await waitPageTime(page, 5000);
          ev.f09.after5s = await snap(page);
          // Jog clicks while latched: main locks the jog controls on a fault (machineStatus.ts:47-56), so
          // the locks are read and the same jogs are sent through the store (what a click would send).
          const latchedLocks = await snap(page);
          ev.f09.locks = latchedLocks;
          const clicks = [];
          for (const up of [true, false, true, false]) {
            const accepted = await page.evaluate(async (mm) => {
              const { useStore } = await import('/src/store/useStore.ts');
              return (await useStore.getState().manualMove(mm, 2)).outcome === 'accepted';
            }, up ? 1 : -1);
            await waitPageTime(page, 1200);
            const s = await snap(page);
            clicks.push({ up, accepted, fault: s.badges.Fault, motion: s.badges.Motion, pos: (await latest(page)).machinePosition });
          }
          ev.f09.clicks = clicks;
          ev.f09.pStall = pStall;
          await press(page.getByRole('button', { name: STALL_BUTTON, exact: true }));
          const cleared = await waitSnap(page, (f) => f.badges.Fault === 'NONE' && f.badges.Motion === 'disabled', 'the cleared stall');
          step(ev.safe04, cleared.button?.text === 'Enable motion' && cleared.button.title === null,
            `after "${STALL_BUTTON}": ${badgeLine(cleared)}, button ${buttonLine(cleared)}`);

          // ── 8. Reboot: Servo 1/2 (the band and the ceiling) ──
          page = await m.rebootInto({ ...bench, 'Servo (step/mm)': servo / 2 });
          await liveKnown(page);
          await waitSnap(page, (f) => f.badges.Fault === 'NONE', 'Fault: NONE after the reboot');
          await enableMotion(page);
          const band = await tracedJog(page, +20, 12, 3500);
          keep('band: 1/2 scale, 20 mm at 12 mm/s', band.rec.rows);
          ev.f09.band = stallAnalysis(band, +1);
          ev.f09.bandSnap = await waitSnap(page, (f) => f.badges.Fault === 'SERVO_STALL', 'the band stall', 5000);
          await press(page.getByRole('button', { name: STALL_BUTTON, exact: true }));
          await waitSnap(page, (f) => f.badges.Fault === 'NONE' && f.badges.Motion === 'disabled', 'the cleared band stall');
          await enableMotion(page);
          const ceil = await tracedJog(page, +20, 25, 2500);
          keep('ceiling: 1/2 scale, 20 mm at 25 mm/s', ceil.rec.rows);
          ev.f09.ceiling = stallAnalysis(ceil, +1);
          ev.f09.ceilingSnap = await waitSnap(page, (f) => f.badges.Fault === 'SERVO_STALL', 'the ceiling stall', 5000);

          // ── 9. FAULT-10: Enable refused while latched; one Clear; hold; a jog away ──
          {
            const tE = await pageNow(page);
            const accepted = await page.evaluate(async () => {
              const { useStore } = await import('/src/store/useStore.ts');
              return (await useStore.getState().setMotionEnabled(true)).outcome === 'accepted';
            });
            await waitPageTime(page, 1500);
            // The worker's log entries reach the snapshot late at times: look again for up to 4 s more.
            let reply = null;
            for (let i = 0; i < 9 && !reply; i++) {
              if (i) await waitPageTime(page, 500);
              // 200 ms of slack: the worker stamps its entries on its own clock.
              ({ reply } = writeReply(await logSince(H, page, tE - 200), 'WRITE_MOTION_ENABLE', tE - 200));
            }
            ev.f10.enable = { accepted, reply: reply?.tag ?? null, after: await snap(page) };
          }
          {
            const cl = await pressWatched(H, page, page.getByRole('button', { name: STALL_BUTTON, exact: true }), 100);
            const s = await waitSnap(page, (f) => f.badges.Fault === 'NONE' && f.badges.Motion === 'disabled', 'the cleared stall', DEVICE_WAIT_MS);
            const entries = await logSince(H, page, cl.t);
            ev.f10.clear = {
              snap: s,
              ms: (await pageNow(page)) - cl.t,
              writes: entries.filter((e) => e.cat === 'proto' && e.tag === 'tx' && /^WRITE_MOTION_ENABLE/.test(e.msg ?? '')).length,
              presses: cl.rec.clicks.filter((c) => c[1] === STALL_BUTTON).length,
            };
          }
          {
            await recStart(page);
            const tEn = await pageNow(page);
            await press(page.getByRole('button', { name: 'Enable motion', exact: true }));
            await waitSnap(page, (f) => f.badges.Motion === 'enabled', 'Motion: enabled after the clear');
            const tOn = await pageNow(page);
            await waitPageTime(page, 5000);
            const rec = await recStop(page);
            const hold = rec.rows.filter((x) => x[0] >= tEn);
            const p = hold[0]?.[2];
            const devs = hold.map((x) => Math.abs(x[2] - p));
            const iPeak = devs.indexOf(Math.max(...devs));
            // From the moment the deviation peaked: still or not.
            const afterPeak = hold.slice(iPeak + Math.max(1, Math.round(hold.length / 10)));
            ev.f10.hold = {
              peakMs: hold[iPeak][0] - tEn,
              lateSpread: spread(afterPeak.slice(Math.floor(afterPeak.length / 2)).map((x) => x[2])) / cnt,
              stalls: rec.states.filter(([t, s]) => t >= tEn && s?.faultedReason === FAULT.SERVO_STALL).length,
              motionOn: rec.states.filter(([t, s]) => t >= tOn && s).every(([, s]) => s.motionEnabled),
              maxDev: Math.max(...hold.map((x) => Math.abs(x[2] - p))) / cnt,
              endDev: Math.abs(hold.at(-1)[2] - p) / cnt,
              n: hold.length,
              spanMs: hold.at(-1)[0] - tOn,
            };
          }
          {
            const away = await jog(page, -2, 2, cnt);
            const s = await snap(page);
            ev.f10.away = {
              moved: away.after.machinePosition - away.before.machinePosition,
              // A jog is relative to where the machine holds the carriage (its
              // target), not to where the encoder reads it.
              commanded: away.after.machineSetpoint - away.before.machineSetpoint,
              startOff: (away.before.machinePosition - away.before.machineSetpoint) / cnt,
              landedOff: (away.after.machinePosition - away.after.machineSetpoint) / cnt,
              fault: s.badges.Fault,
              motion: s.badges.Motion,
            };
          }
        } catch (err) {
          firstError ??= msgOf(await withMachineState(m.page, err));
        } finally {
          if (m.page) await motionOff(m.page);
          restoreError = await m.restore(bench);
          await m.close();
        }

        // ── Verdicts ──
        const fails = (list) => list.filter((s) => !s.ok).map((s) => s.text);
        const all = (list) => list.map((s) => s.text).join(' | ');
        const reached = (list, n) => list.length >= n;
        if (reached(ev.safe04, 7)) {
          const f = fails(ev.safe04);
          if (f.length) b.fail('HIL-SAFE-04', `${f.join(' | ')} [all: ${all(ev.safe04)}]`);
          else b.pass('HIL-SAFE-04', `${all(ev.safe04)}. The non-stall faults were staged in the store right after a poll ` +
            '(the bench raises none without a person pulling the gauge cable); the label and title come from the state alone (motionControl.ts, Control.tsx)');
        }
        if (reached(ev.live01, 8)) {
          const f = fails(ev.live01);
          if (f.length) b.fail('HIL-LIVE-01', `${f.join(' | ')} [all: ${all(ev.live01)}]`);
          else b.pass('HIL-LIVE-01', all(ev.live01));
        }
        if (ev.f09.ceiling) {
          await b.check('HIL-FAULT-09', async () => {
            const { travel, band, ceiling, labels, after5s, clicks, pStall } = ev.f09;
            const clickMoves = clicks.map((c) => Math.abs(c.pos - pStall) / cnt);
            const what = `1/8 scale, 5 mm at 5 mm/s: ${travel.text}; Control then showed ${badgeLine(labels)}, ` +
              `button ${buttonLine(labels)}, ${bannerLine(labels)}; 5 s later ${badgeLine(after5s)}; while latched the jog controls ` +
              `read ${lockLine(ev.f09.locks)}; four jogs sent while latched: ` +
              `${JSON.stringify(clicks.map((c) => `${c.up ? '+' : '-'}:${c.accepted ? 'acked' : 'refused'}:${c.fault}/${c.motion}`))}, shaft moved up to ` +
              `${fmt(Math.max(...clickMoves), 1)} counts | 1/2 scale, 20 mm at 12 mm/s: ${band.text}; Control ${badgeLine(ev.f09.bandSnap)} | ` +
              `1/2 scale, 20 mm at 25 mm/s: ${ceiling.text}; Control ${badgeLine(ev.f09.ceilingSnap)}`;
            must(travel.mode === 'travel', `the 1/8-scale stall was not the travel check: ${what}`);
            must(travel.posDev <= 0.5, `real travel exceeded 0.5 mm with the 1/8-scale method: ${what}`);
            must(labels.badges.Fault === 'SERVO_STALL' && labels.badges.Motion === 'disabled' && labels.button?.text === STALL_BUTTON,
              `Control did not show the stall: ${what}`);
            must(travel.badgeMs !== null && travel.badgeMs <= 3000, `Control did not show SERVO_STALL within 3 s of the click: ${what}`);
            must(after5s.badges.Fault === 'SERVO_STALL', `the stall did not stay latched 5 s: ${what}`);
            must(clicks.every((c) => c.fault === 'SERVO_STALL') && Math.max(...clickMoves) <= 2,
              `the stall did not stay latched through jog clicks: ${what}`);
            must([ev.f09.locks.jogUp, ev.f09.locks.jogDown, ev.f09.locks.home].every((c) => c?.disabled === true),
              `the jog controls were not locked while latched: ${what}`);
            must(band.mode === 'band', `the 12 mm/s stall was not the 0.5 s band: ${what}`);
            must(ceiling.mode === 'ceiling', `the 25 mm/s stall was not the 2 mm ceiling: ${what}`);
            must(ev.f09.bandSnap.badges.Motion === 'disabled' && ev.f09.ceilingSnap.badges.Motion === 'disabled',
              `motion stayed on with a stall: ${what}`);
            return `${what}. Trips told apart on the live stream (no debug-serial log): the firmware stops driving at the trip`;
          });
        }
        if (ev.f10.away) {
          const { enable, clear, hold, away } = ev.f10;
          // A free stepper's rotor, de-energised mid-move by the stall, coasts to a detent;
          // energising snaps it to the drive's held microstep phase, up to two full steps.
          const fullStep = enc / 200;
          const what = `with the ceiling stall latched, Enable (store) returned ${enable.accepted} and was ${enable.reply ?? 'unanswered'}, ` +
            `Control then ${badgeLine(enable.after)}; one press of "${STALL_BUTTON}" (${clear.presses} press, ${clear.writes} write) ` +
            `gave ${badgeLine(clear.snap)} ${clear.ms} ms later; Enable then held 5 s (${hold.n} samples over ${hold.spanMs} ms): ` +
            `${hold.stalls} stall state(s), moved up to ${fmt(hold.maxDev, 1)} counts (${hold.peakMs} ms after the press), ended ` +
            `${fmt(hold.endDev, 1)} counts off, last 2 s spread ${fmt(hold.lateSpread, 1)} counts; 2 mm jog away (down, 2 mm/s): ` +
            `target moved ${fmt(away.commanded, 6)} mm, started ${fmt(away.startOff, 1)} counts and landed ${fmt(away.landedOff, 1)} ` +
            `counts off its target (encoder moved ${fmt(away.moved, 6)} mm), then ${away.fault}/${away.motion}. Run on the 1/2-scale profile the stall was made ` +
            'on: the profile is read only at boot and a reboot would clear the latch; the jog closes on the encoder, so it ' +
            'lands where it would on 6400/mm';
          const firmware = [
            [enable.accepted === false && enable.reply === 'nack', 'Enable was not refused while latched'],
            [enable.after.badges.Fault === 'SERVO_STALL', 'the stall did not stay shown after the refused Enable'],
            [clear.presses === 1 && clear.writes === 1, 'the clear took more than one press'],
            [clear.snap.badges.Fault === 'NONE' && clear.snap.badges.Motion === 'disabled', 'one press did not clear it'],
            [hold.stalls === 0 && hold.motionOn, 'the machine stalled or dropped motion while holding'],
            [hold.endDev <= 3 + 0.01 && hold.lateSpread <= 1 + 0.01, 'it did not come to rest where it was enabled'],
            // The jog is 2 mm from the target the machine was holding, and the servo
            // calls a move done once the encoder is within the In-Position Window of
            // its target. So the target must move exactly 2 mm, and the carriage land
            // within the window, plus 1 count for a sample taken between encoder
            // edges, of the new target. The encoder's own displacement adds where the
            // carriage rested inside the window before the jog (the hold above ends
            // up to 3 counts off), so it may differ from 2 mm by two windows: it says
            // nothing about this jog beyond that.
            [Math.abs(away.commanded + 2) <= 0.5 * cnt, 'the 2 mm jog away did not move its target by 2 mm'],
            [Math.abs(away.landedOff) <= window + 1 + 0.01, 'the 2 mm jog away did not land within the In-Position Window plus 1 count of its target'],
            [away.fault === 'NONE', 'the jog away stalled'],
            // The free rotor's snap (and its ring) comes at once; a move that peaks later is the loop's.
            [hold.maxDev <= 4 * fullStep + 0.01 && hold.peakMs <= SNAP_MS,
              `it moved ${fmt(hold.maxDev, 1)} counts, peaking ${hold.peakMs} ms after Enable (a drive's snap is under ` +
              `${4 * fullStep} counts, one electrical cycle, and over within ${SNAP_MS} ms)`],
          ].filter(([ok]) => !ok).map(([, why]) => why);
          if (firmware.length) {
            b.fail('HIL-FAULT-10', `${firmware.join('; ')}: ${what}`);
          } else if (hold.maxDev > 3 + 0.01) {
            b.benchLimit('HIL-FAULT-10',
              `everything the firmware decides held, and the axis came back to rest where Enable found it, but it ` +
              `moved ${fmt(hold.maxDev, 1)} counts first, ${hold.peakMs} ms after the press: the bench's bare stepper (12 counts ` +
              `a full step), de-energised mid-move by the stall, coasted free, and energising snapped it to its drive's held ` +
              `phase, ringing on the free shaft (the loop then pulled it back); a servo drive, or a stall that stops the rotor, ` +
              `holds still. ${what}`);
          } else {
            b.pass('HIL-FAULT-10', what);
          }
        }
        b.finish(firstError);
        if (restoreError) throw new Error(`could not put the bench profile back: ${restoreError}`);
        v.settle();
        if (firstError) throw new Error(firstError);
      },
    },

    // ════════════════════════════════════════════════════════════════════
    {
      id: S3,
      name: 'Velocity Max 10 / Acceleration Max 50: the jog trapezoid, the Vmax clamp, jog distances and returns',
      async run() {
        const v = H.verdicts(S3);
        const b = book(v, S3_IDS);
        const { bench, enc, servo, cnt, window } = benchConstants();
        const VMAX = 10;
        const AMAX = 50;
        const keep = sampleKeeper(S3);
        const m = machineSession();
        let firstError = null;
        let restoreError = null;
        try {
          await m.open();
          const page = await m.rebootInto({ ...bench, 'Velocity Max (mm/s)': VMAX, 'Acceleration Max (mm/s^2)': AMAX });
          await liveKnown(page);
          await waitSnap(page, (f) => f.badges.Fault === 'NONE', 'Fault: NONE');
          await enableMotion(page);
          await waitPageTime(page, 500);

          // ── JOG-04: 20 mm at 4 mm/s on a 50 mm/s^2 profile ──
          const F = 4;
          const D = 20;
          const t4 = await jog(page, +D, F, cnt, { timeoutMs: 40_000 });
          keep('JOG-04 jog 20 mm at 4 mm/s', t4.rec.rows);
          await b.check('HIL-JOG-04', async () => {
            const x0 = t4.before.machineCommanded;
            const target = t4.after.machineSetpoint;
            const d = target - x0;
            // [t s, commanded travel mm]: the trajectory itself, not the encoder lagging it.
            const pts = t4.rec.rows.map((x) => [x[1], x[4] - x0]);
            const cruise = pts.filter(([, x]) => x >= 0.1 * d && x <= 0.9 * d);
            must(cruise.length > 50, `only ${cruise.length} samples in the cruise`);
            const fc = linfit(cruise);
            const Fm = fc.slope;
            // Each end: the ramp (F^2/2a = 0.16 mm) and about 0.1 s of cruise beside it, plus the still samples.
            const upPts = pts.filter(([, x]) => x < 0.6);
            const downPts = pts.filter(([, x]) => d - x < 0.6).map(([t, x]) => [t, d - x]);
            const fu = fitRamp(upPts, Fm);
            const fd = fitRamp(downPts, Fm, { end: true });
            const rampUp = Fm / fu.a;
            const rampDown = Fm / fd.a;
            const total = fd.t0 - fu.t0;
            const want = D / F + F / AMAX;
            // How long the commanded travel took from its first sample off the start to the 0.16 mm
            // a ramp covers in F/a: about F/a for a ramp, F/(2a) for a step to cruise speed.
            const first = pts.find(([, x]) => x > 0.5 * cnt);
            const rampEnd = pts.find(([, x]) => x >= (F * F) / (2 * AMAX));
            const toRampEnd = first && rampEnd ? rampEnd[0] - first[0] : NaN;
            const past = Math.max(...pts.map(([, x]) => x - d));
            const what = `${fmt(d, 4)} mm at ${F} mm/s on Acceleration Max ${AMAX}: cruise ${fmt(Fm, 3)} mm/s (fit of ${fc.n} ` +
              `samples); start ramp a ${fmt(fu.a, 1)} mm/s^2 = ${fmt(rampUp, 3)} s (fit of ${fu.n} samples, rms ${fmt(fu.rms * 1000, 1)} um ` +
              `vs ${fmt(fu.rmsStep * 1000, 1)} um for a velocity step); stop ramp a ${fmt(fd.a, 1)} mm/s^2 = ${fmt(rampDown, 3)} s ` +
              `(${fd.n} samples, rms ${fmt(fd.rms * 1000, 1)} vs ${fmt(fd.rmsStep * 1000, 1)} um); start to end ${fmt(total, 3)} s ` +
              `(d/F + F/a ${fmt(want, 3)}); first sample off the start to ${fmt((F * F) / (2 * AMAX), 2)} mm in ` +
              `${fmt(toRampEnd, 3)} s (ramp ${fmt(F / AMAX, 3)} s, step ${fmt(F / (2 * AMAX), 3)} s); commanded passed the target by ` +
              `${fmt(past * enc, 1)} counts before settling on it`;
            must(Math.abs(Fm - F) <= 0.05 * F, `the cruise was not 4 mm/s ± 5%: ${what}`);
            must(Math.abs(rampUp - F / AMAX) <= 0.03 && Math.abs(rampDown - F / AMAX) <= 0.03, `a ramp did not last about F/a: ${what}`);
            must(Math.abs(total - want) <= 0.05, `the total time was not d/F + F/a within 50 ms: ${what}`);
            // A velocity step would fit with the acceleration running off to the top of the search
            // (the ramp bounds above already exclude it); and a ramp must fit better than a step.
            must(fu.rms < fu.rmsStep && fd.rms < fd.rmsStep, `a velocity step fits the ends as well as a ramp: ${what}`);
            return `${what}. Each end fitted by least squares over the ramp and the cruise beside it; times are the live ` +
              "samples' page arrival times (a jog is never recorded, so there is no firmware timestamp)";
          });

          // ── JOG-01: distances, returns, the clamp (Speed 20 > Velocity Max 10), and 6400 pulses/mm ──
          const cells = [];
          for (const dmm of [0.1, 1, 2, 4, 5, 10]) {
            const upJ = await jog(page, +dmm, 20, cnt);
            const downJ = await jog(page, -dmm, 20, cnt);
            const cell = {
              d: dmm,
              setOff: (upJ.after.machineSetpoint - (upJ.before.machinePosition + dmm)) / cnt,
              posOff: (upJ.after.machinePosition - (upJ.before.machinePosition + dmm)) / cnt,
              backOff: (downJ.after.machinePosition - upJ.before.machinePosition) / cnt,
            };
            if (dmm >= 5) {
              const x0 = upJ.before.machineCommanded;
              const pts = upJ.rec.rows.filter((x) => x[0] >= upJ.tClick).map((x) => [x[1], x[4] - x0]);
              const mid = pts.filter(([, x]) => x >= 0.3 * dmm && x <= 0.7 * dmm);
              cell.cruise = mid.length >= 10 ? linfit(mid).slope : NaN;
              cell.cruiseN = mid.length;
            }
            cells.push(cell);
          }
          // Each way after a move the same way, 1 mm and 10 mm: each move ends a few
          // counts short (JOG-03), which the difference cancels (what varies, / 9).
          const olPrime = await openLoop(page, +1, 2, cnt);
          const ol = await openLoop(page, +1, 2, cnt);
          const ol5 = await openLoop(page, +10, 2, cnt);
          const olBackPrime = await openLoop(page, -1, 2, cnt);
          const olBack = await openLoop(page, -1, 2, cnt);
          const olBack5 = await openLoop(page, -10, 2, cnt);
          const perMm = ((ol5.moved - ol.moved) / 9) * enc;
          const perMmBack = ((olBack.moved - olBack5.moved) / 9) * enc;
          await b.check('HIL-JOG-01', async () => {
            const what = cells.map((c) => `${c.d} mm: setpoint ${fmt(c.setOff, 2)}, position ${fmt(c.posOff, 2)}, back ` +
              `${fmt(c.backOff, 2)} counts${c.cruise !== undefined ? `, cruise ${fmt(c.cruise, 3)} mm/s (${c.cruiseN} samples)` : ''}`)
              .join('; ') + `; open loop at ${servo} pulses/mm: 1 mm moved ${fmt(ol.moved * enc, 1)} and 10 mm ` +
              `${fmt(ol5.moved * enc, 1)} counts -> ${fmt(perMm, 2)} counts per ${servo} pulses; back ${fmt(olBack.moved * enc, 1)} ` +
              `and ${fmt(olBack5.moved * enc, 1)} -> ${fmt(perMmBack, 2)} (after a reversal ${fmt(olPrime.moved * enc, 1)} and ` +
              `${fmt(olBackPrime.moved * enc, 1)})`;
            for (const c of cells) {
              must(Math.abs(c.setOff) <= 1 + 0.01, `${c.d} mm: Machine Setpoint is not the target: ${what}`);
              must(Math.abs(c.posOff) <= window + 1 + 0.01, `${c.d} mm: did not land within the In-Position Window plus 1 count: ${what}`);
              must(Math.abs(c.backOff) <= 2 + 0.01, `${c.d} mm: − Jog down did not return within 2 counts: ${what}`);
              if (c.cruise !== undefined) {
                must(Math.abs(c.cruise - VMAX) <= 0.05 * VMAX, `${c.d} mm at Speed 20: not clamped to Velocity Max ${VMAX}: ${what}`);
              }
            }
            must(Math.abs(perMm - enc) <= 1 && Math.abs(perMmBack - enc) <= 1,
              `${servo} drive pulses did not turn the shaft the encoder's 1 mm (${enc} counts): ${what}`);
            return `Velocity Max ${VMAX}, Acceleration Max ${AMAX}, every jog at Speed 20: ${what}. In-Position Window ${window} counts ` +
              `(${fmt((window * 1e3) / enc, 2)} um). Pulses not counted on STEP (no counter): the open-loop millimetre shows ${servo} ` +
              'pulses turn the shaft the 2400 counts a closed-loop 1 mm jog lands on (10 mm less 1 mm, open loop)';
          });
        } catch (err) {
          firstError ??= msgOf(await withMachineState(m.page, err));
        } finally {
          if (m.page) await motionOff(m.page);
          restoreError = await m.restore(bench);
          await m.close();
        }
        b.finish(firstError);
        if (restoreError) throw new Error(`could not put the bench profile back: ${restoreError}`);
        v.settle();
        if (firstError) throw new Error(firstError);
      },
    },
  ];
}
