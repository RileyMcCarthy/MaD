import { describe, expect } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import {
  ACCEL_DELIVERED_MIN,
  KP_MIN,
  SWEEP_SHARES,
  assessAcceleration,
  assessRun,
  estimateLagSeconds,
  measureMove,
  planTrackingRun,
  runTracking,
  measureToleranceMm,
  inPositionWindowMm,
  inPositionWindowCounts,
  suggestGains,
  summarizeTracking,
  trackingMayRun,
  trackingRoomProblem,
  type MachineLimits,
  type MotionSample,
  type MoveMeasurement,
  type TrackingMove,
  type TrackingRunner,
} from './motionBenchmark';

const LIMITS: MachineLimits = {
  maxPositionMm: 100,
  maxVelocityMmPerS: 50,
  maxAccelMmPerS2: 600,
  encoderStepsPerMM: 8192,
  inPositionWindowUm: 1,
};

const MOVE: TrackingMove = { label: '+1 mm', deltaMm: 1, speedMmPerS: 1 };

/** Samples every 10 ms from `trace(tSeconds)` over `seconds`. */
function trace(seconds: number, f: (t: number) => { position: number; commanded: number; setpoint: number }) {
  const out: MotionSample[] = [];
  for (let i = 0; i <= seconds * 100; i++) {
    const t = i / 100;
    out.push({ t, ...f(t) });
  }
  return out;
}

describe('tracking program', () => {
  behaviour(
    {
      id: 'benchmark.program-from-profile',
      covers: 'src/domain/motionBenchmark.ts#planTrackingRun',
      given: 'a saved profile of 100 mm travel, 50 mm/s and 600 mm/s²',
      expect: {
        'largest-move': 'the largest move is a tenth of the travel, 10 mm, swung half each side of the start',
        'full-speed': 'the fastest moves run at the full 50 mm/s',
        'sweep-speeds': 'there are moves at a quarter, half and three quarters of 50 mm/s, each in both directions',
        'small-moves': 'there are 1 mm, 0.1 mm and 0.01 mm moves in both directions, and two 0.1 mm moves the same way',
        'returns-to-start': 'the moves add up to nothing, so the carriage ends where it started',
      },
    },
    () => {
      const plan = planTrackingRun(LIMITS);
      expect(plan.ok).toBe(true);
      if (!plan.ok) return;
      expect(plan.extent).toEqual({ belowMm: 5, aboveMm: 5 });
      expect(Math.max(...plan.moves.map((m) => Math.abs(m.deltaMm)))).toBe(10);
      expect(plan.moves.some((m) => m.speedMmPerS === 50)).toBe(true);
      for (const v of [12.5, 25, 37.5]) {
        expect(plan.moves.some((m) => m.speedMmPerS === v && m.deltaMm > 0)).toBe(true);
        expect(plan.moves.some((m) => m.speedMmPerS === v && m.deltaMm < 0)).toBe(true);
      }
      for (const d of [1, 0.1, 0.01]) {
        expect(plan.moves.some((m) => m.deltaMm === d)).toBe(true);
        expect(plan.moves.some((m) => m.deltaMm === -d || m.deltaMm === -2 * d)).toBe(true);
      }
      expect(plan.moves.filter((m) => m.deltaMm === 0.1)).toHaveLength(2);
      expect(plan.moves.reduce((a, m) => a + m.deltaMm, 0)).toBeCloseTo(0, 9);
    },
  );

  behaviour(
    {
      id: 'benchmark.program-limits',
      covers: 'src/domain/motionBenchmark.ts#planTrackingRun',
      given: 'saved profiles missing their motion envelope',
      expect: {
        'needs-envelope': 'without Position Max, Velocity Max or Acceleration Max no program is planned, and the reason names them',
      },
    },
    () => {
      const none = planTrackingRun({ ...LIMITS, maxAccelMmPerS2: 0 });
      expect(none.ok).toBe(false);
      if (!none.ok) expect(none.reason).toMatch(/Acceleration Max/);
    },
  );
});

describe('room for the tracking program', () => {
  behaviour(
    {
      id: 'benchmark.program-extent',
      covers: 'src/domain/motionBenchmark.ts#planTrackingRun',
      given: 'a saved profile of 10 mm travel, whose sweep swings 0.5 mm each side and whose 1 mm moves go 1 mm up from the start',
      expect: {
        'extent-from-program': 'the program needs the furthest it goes each way over all its moves: 0.5 mm below and 1 mm above',
      },
    },
    () => {
      const plan = planTrackingRun({ ...LIMITS, maxPositionMm: 10 });
      expect(plan.ok).toBe(true);
      if (!plan.ok) return;
      expect(plan.extent.belowMm).toBeCloseTo(0.5, 9);
      expect(plan.extent.aboveMm).toBeCloseTo(1, 9);
    },
  );

  behaviour(
    {
      id: 'benchmark.room-checked-before-start',
      covers: 'src/domain/motionBenchmark.ts#trackingRoomProblem',
      given: 'a program that needs 5 mm below and 5 mm above the carriage, on a travel of 0 to 100 mm',
      expect: {
        'too-low-refused': 'with the carriage at 2 mm the run is refused, naming the room it needs and where to move the carriage',
        'too-high-refused': 'with the carriage at 97 mm the run is refused',
        'inside-allowed': 'with the carriage at 50 mm the run may start',
      },
      why: {
        'too-low-refused': 'the machine refuses a move that ends outside the travel, and a sweep with refused legs measures nothing',
      },
    },
    () => {
      const extent = { belowMm: 5, aboveMm: 5 };
      const low = trackingRoomProblem(extent, 2, LIMITS);
      expect(low).toMatch(/5 mm below/);
      expect(low).toMatch(/5 mm above/);
      expect(low).toMatch(/at 2 mm/);
      expect(trackingRoomProblem(extent, 97, LIMITS)).not.toBeNull();
      expect(trackingRoomProblem(extent, 50, LIMITS)).toBeNull();
    },
  );
});

describe('in-position window', () => {
  behaviour(
    {
      id: 'benchmark.in-position-window-from-profile',
      covers: 'src/domain/motionBenchmark.ts#inPositionWindowCounts',
      given: "machine profiles with an In-Position Window of 1 um on 8192 and 2400 counts/mm encoders, and of 5 um on 2400",
      expect: {
        'whole-counts': 'the window is the most whole encoder counts that fit in it: 8, 2 and 12 counts',
        'two-count-floor': 'a window too narrow for two counts is held at two, as the firmware holds it',
        'room-margin': 'the room a calibration program needs at each end of the travel grows by the window',
      },
      why: {
        'whole-counts': 'the calibration moves on, and judges where moves rest, by the same window the machine parks in',
      },
    },
    () => {
      expect(inPositionWindowCounts({ encoderStepsPerMM: 8192, inPositionWindowUm: 1 })).toBe(8);
      expect(inPositionWindowCounts({ encoderStepsPerMM: 2400, inPositionWindowUm: 1 })).toBe(2);
      expect(inPositionWindowCounts({ encoderStepsPerMM: 2400, inPositionWindowUm: 5 })).toBe(12);
      expect(inPositionWindowCounts({ encoderStepsPerMM: 1000, inPositionWindowUm: 1 })).toBe(2);
      const extent = { belowMm: 5, aboveMm: 5 };
      const wide = { ...LIMITS, encoderStepsPerMM: 1000, inPositionWindowUm: 100 };
      expect(trackingRoomProblem(extent, 5.05, wide)).not.toBeNull();
      expect(trackingRoomProblem(extent, 5.1, wide)).toBeNull();
      expect(trackingRoomProblem(extent, 94.95, wide)).not.toBeNull();
      expect(trackingRoomProblem(extent, 94.9, wide)).toBeNull();
    },
  );
});

describe('acceleration sweep', () => {
  /** The sweep's moves from the plan, each measured with the following error `fe(speed)` in µm. */
  function sweep(limits: MachineLimits, fe: (speedMmPerS: number) => number, shares: readonly number[] = SWEEP_SHARES) {
    const plan = planTrackingRun(limits);
    if (!plan.ok) throw new Error(plan.reason);
    return plan.moves
      .filter((m) => m.sweepShare !== undefined && shares.includes(m.sweepShare))
      .map(
        (m): MoveMeasurement => ({
          label: m.label,
          deltaMm: m.deltaMm,
          speedMmPerS: m.speedMmPerS,
          sweepShare: m.sweepShare,
          finalErrorUm: 0,
          peakFollowingErrorUm: fe(m.speedMmPerS),
          overshootUm: 0,
          settleMs: 0,
        }),
      );
  }
  const LAG_S = 0.004;

  behaviour(
    {
      id: 'benchmark.accel-kept-up',
      covers: 'src/domain/motionBenchmark.ts#assessAcceleration',
      given: 'a sweep on a drive with a 4 ms lag, whose following error on every move is that lag times the speed',
      expect: {
        'passes': 'Acceleration Max passes',
        'top-speed': 'the top speed tested is the full Velocity Max',
        'all-delivered': 'every speed of the sweep is reported as delivering all of Acceleration Max',
      },
      why: { 'passes': "following error from the drive's lag is the same at cruise as in the ramp, so it says nothing about acceleration" },
    },
    () => {
      const v = assessAcceleration(sweep(LIMITS, (s) => LAG_S * s * 1000), LIMITS, LAG_S);
      expect(v.kind).toBe('pass');
      if (v.kind !== 'pass') return;
      expect(v.topSpeedMmPerS).toBe(50);
      expect(v.steps).toHaveLength(SWEEP_SHARES.length);
      for (const st of v.steps) expect(st.delivered).toBe(1);
    },
  );

  behaviour(
    {
      id: 'benchmark.accel-too-high',
      covers: 'src/domain/motionBenchmark.ts#assessAcceleration',
      given: 'a sweep in which the ramp to full speed leaves the carriage half a ramp length behind its trajectory, and every slower ramp keeps up',
      expect: {
        'too-high': 'Acceleration Max is judged too high',
        'worst-named': 'the ramp to full speed is named as the worst, delivering about half of Acceleration Max',
        'slower-pass': `the slower ramps are each reported as delivering at least ${ACCEL_DELIVERED_MIN * 100}% of it`,
      },
      why: {
        'worst-named':
          'delivering a share r of the acceleration leaves the carriage about (1 − r) of the ramp length, speed²/2·acceleration, behind when the trajectory reaches speed',
      },
    },
    () => {
      const halfRampUm = ((50 * 50) / (2 * 600)) * 1000 * 0.5;
      const forgivenUm = inPositionWindowMm(LIMITS) * 1000;
      const v = assessAcceleration(sweep(LIMITS, (s) => (s === 50 ? halfRampUm + forgivenUm : 0)), LIMITS, null);
      expect(v.kind).toBe('too-high');
      if (v.kind !== 'too-high') return;
      expect(v.worst.speedMmPerS).toBe(50);
      expect(v.worst.delivered).toBeCloseTo(0.5, 6);
      for (const st of v.steps.filter((x) => x.speedMmPerS < 50)) {
        expect(st.delivered).toBeGreaterThanOrEqual(ACCEL_DELIVERED_MIN);
      }
    },
  );

  behaviour(
    {
      id: 'benchmark.accel-room-limited',
      covers: 'src/domain/motionBenchmark.ts#assessAcceleration',
      given: 'a machine with 100 mm of travel and a gentle 60 mm/s² acceleration, where a tenth of the travel is too short to reach full speed, and the carriage keeps up',
      expect: {
        'reached-speed': 'the top speed tested is the fastest that room allows at Acceleration Max, the square root of acceleration times distance',
      },
    },
    () => {
      const gentle = { ...LIMITS, maxAccelMmPerS2: 60 };
      const v = assessAcceleration(sweep(gentle, () => 0), gentle, null);
      expect(v.kind).toBe('pass');
      if (v.kind !== 'pass') return;
      expect(v.topSpeedMmPerS).toBeCloseTo(Math.sqrt(60 * 10), 2);
    },
  );

  behaviour(
    {
      id: 'benchmark.accel-not-judged',
      covers: 'src/domain/motionBenchmark.ts#assessAcceleration',
      given: 'a run that stopped after only the two slowest speeds of the sweep were measured',
      expect: {
        'not-judged': 'Acceleration Max is left unjudged',
        'measured-shown': 'the two speeds that were measured are still reported',
      },
    },
    () => {
      const v = assessAcceleration(sweep(LIMITS, () => 0, [0.25, 0.5]), LIMITS, null);
      expect(v.kind).toBe('not-judged');
      expect(v.steps).toHaveLength(2);
    },
  );

  behaviour(
    {
      id: 'benchmark.stopped-run-not-judged',
      covers: 'src/domain/motionBenchmark.ts#assessRun',
      given: 'a run stopped part-way through, after every speed of the sweep had been measured at least once',
      expect: {
        'not-judged': 'Acceleration Max is left unjudged',
        'no-gains': 'no servo gains are suggested',
        'tracking-from-measured': 'tracking is summarised from the moves that completed',
      },
      why: { 'not-judged': 'a verdict from part of the program would pass a machine the rest of the program was there to test' },
    },
    () => {
      const measured = sweep(LIMITS, () => 0);
      const r = assessRun({ outcome: 'aborted-motion-disabled', measurements: measured }, LIMITS, LAG_S);
      expect(r.accel.kind).toBe('not-judged');
      expect(r.gains).toBeNull();
      expect(r.summary.maxFollowingErrorUm).toBe(0);
      const done = assessRun({ outcome: 'done', measurements: measured }, LIMITS, LAG_S);
      expect(done.accel.kind).toBe('pass');
      expect(done.gains).not.toBeNull();
    },
  );
});

describe('tracking gate', () => {
  behaviour(
    {
      id: 'benchmark.only-on-checked-scales',
      covers: 'src/domain/motionBenchmark.ts#trackingMayRun',
      given: 'steps/mm that passed the ratio check, and a machine that has saved the same ones or different ones',
      expect: {
        'same-runs': 'the tracking run may go ahead when the saved steps/mm are the ones checked',
        'different-blocked': 'it may not when the machine has saved different steps/mm',
      },
      why: { 'different-blocked': 'the tracking run moves at the saved scale, which nothing has checked' },
    },
    () => {
      const checked = { encoderStepsPerMM: 2400, servoStepsPerMM: 6400 };
      expect(trackingMayRun(checked, { encoderStepsPerMM: 2400, servoStepsPerMM: 6400 })).toBe(true);
      expect(trackingMayRun(checked, { encoderStepsPerMM: 8192, servoStepsPerMM: 8192 })).toBe(false);
    },
  );
});

describe('measuring a move', () => {
  behaviour(
    {
      id: 'benchmark.measures-a-move',
      covers: 'src/domain/motionBenchmark.ts#measureMove',
      given:
        'a 1 mm move whose encoder trails the trajectory by up to 20 µm, runs 5 µm past the target, and comes to rest 0.5 µm short',
      expect: {
        'final-error': 'the stop error is the settled position minus the target: −0.5 µm',
        'following': 'the peak following error is the largest gap between trajectory and encoder',
        'overshoot': 'the overshoot is how far it went past the target: 5 µm',
        'settle': 'the settle time runs from the trajectory reaching the target to the encoder staying within tolerance',
      },
    },
    () => {
      const samples = trace(1.6, (t) => {
        const commanded = Math.min(1, t);
        let position = commanded - 0.02 * Math.min(1, t * 5);
        if (t >= 1) position = t < 1.2 ? 1.005 : t < 1.4 ? 1.0005 : 0.9995;
        return { position, commanded, setpoint: 1 };
      });
      const m = measureMove(samples, MOVE, measureToleranceMm(8192));
      expect(m).not.toBeNull();
      if (!m) return;
      expect(m.finalErrorUm).toBeCloseTo(-0.5, 6);
      expect(m.peakFollowingErrorUm).toBeCloseTo(20, 3);
      expect(m.overshootUm).toBeCloseTo(5, 6);
      expect(m.settleMs).toBeCloseTo(200, 3);
    },
  );

  behaviour(
    {
      id: 'benchmark.drive-lag',
      covers: 'src/domain/motionBenchmark.ts#estimateLagSeconds',
      given: 'an open-loop move at 2 mm/s whose encoder follows the trajectory 4 ms late and covers 1.2 times the distance',
      expect: { 'lag-found': 'the drive lag reads as 4 ms, unaffected by the encoder covering more distance' },
      why: { 'lag-found': 'a profile whose steps/mm are slightly off must not read as lag' },
    },
    () => {
      // Sampled until the encoder has caught up, as a measured leg is.
      const samples = trace(2.5, (t) => {
        const commanded = Math.min(4, 2 * t);
        return { commanded, position: 1.2 * Math.min(4, Math.max(0, 2 * (t - 0.004))), setpoint: 4 };
      });
      expect(estimateLagSeconds(samples, 2)).toBeCloseTo(0.004, 4);
    },
  );

  behaviour(
    {
      id: 'benchmark.drive-lag-never-negative',
      covers: 'src/domain/motionBenchmark.ts#estimateLagSeconds',
      given:
        'an open-loop move at 1 mm/s on a 2400 counts/mm encoder that follows the trajectory with no lag, its reading rounded up to the next count',
      expect: { 'reads-zero': 'the drive lag reads as 0 ms' },
      why: {
        'reads-zero':
          'a drive cannot move before it is sent its pulses, so an encoder ahead of the trajectory by less than a count is its resolution',
      },
    },
    () => {
      // A sample every 13 ms, as the machine streams them: 31.2 counts apart.
      const samples: MotionSample[] = Array.from({ length: 400 }, (_, i) => {
        const commanded = Math.min(4, i * 0.013);
        return { t: i * 0.013, commanded, position: Math.ceil(commanded * 2400) / 2400, setpoint: 4 };
      });
      expect(estimateLagSeconds(samples, 1)).toBe(0);
    },
  );
});

function measured(finalErrorUm: number, deltaMm = 1): MoveMeasurement {
  return {
    label: '',
    deltaMm,
    speedMmPerS: 1,
    finalErrorUm,
    peakFollowingErrorUm: 0,
    overshootUm: 0,
    settleMs: 0,
  };
}

describe('gain suggestion', () => {
  behaviour(
    {
      id: 'benchmark.kp-limits',
      covers: 'src/domain/motionBenchmark.ts#suggestGains',
      given: 'a 600 mm/s², 50 mm/s profile, with a drive lag of 100 ms, then of 1 ms',
      expect: {
        'lag-cap': 'with 100 ms of lag Kp is 0.5 ÷ lag: 5 /s',
        'envelope-cap': 'with 1 ms of lag Kp is Acceleration Max ÷ Velocity Max: 12 /s',
        'floor': `Kp never goes below ${KP_MIN} /s`,
      },
      why: {
        'lag-cap': 'past about 0.5 ÷ lag the correction arrives too late and the carriage rings',
        'envelope-cap': 'a larger Kp asks for more than the acceleration limit on an ordinary error',
      },
    },
    () => {
      const summary = summarizeTracking([measured(0)]);
      expect(suggestGains({ lagSeconds: 0.1, limits: LIMITS, summary }).kp).toBe(5);
      expect(suggestGains({ lagSeconds: 0.001, limits: LIMITS, summary }).kp).toBe(12);
      expect(suggestGains({ lagSeconds: 10, limits: LIMITS, summary }).kp).toBe(KP_MIN);
    },
  );

  behaviour(
    {
      id: 'benchmark.ki-only-for-bias',
      covers: 'src/domain/motionBenchmark.ts#suggestGains',
      given: 'tracking runs whose moves end on target, and ones whose moves all end 3 µm short',
      expect: {
        'no-bias-no-ki': 'when moves end on target Ki is 0',
        'bias-ki': 'when moves end short in the direction of travel Ki is Kp² ÷ 8',
      },
      why: { 'bias-ki': 'Kp² ÷ 8 damps the integral at a ratio of about 0.7' },
    },
    () => {
      const onTarget = summarizeTracking([measured(0.2), measured(-0.3, -1)]);
      expect(suggestGains({ lagSeconds: 0.1, limits: LIMITS, summary: onTarget }).ki).toBe(0);
      const short = summarizeTracking([measured(-3), measured(3, -1)]);
      expect(short.directionalBiasUm).toBeCloseTo(-3, 6);
      const g = suggestGains({ lagSeconds: 0.1, limits: LIMITS, summary: short });
      expect(g.ki).toBeCloseTo((5 * 5) / 8, 2);
    },
  );
});

describe('tracking run', () => {
  /** A closed-loop machine: the encoder follows the trajectory with a first-order lag. */
  function fakeServo(
    opts: {
      accept?: boolean;
      overtravel?: boolean;
      jogs?: number[];
      cancelAtS?: number;
      onStop?: () => void;
      /** From this move on, the machine accepts a move and then refuses to run it (its target stays put). */
      refuseAfterAckFrom?: number;
      motionEnabled?: () => boolean;
    } = {},
  ) {
    const watcher = new AbortController();
    let t = 0;
    let pos = 0;
    let cmdFrom = 0;
    let target = 0;
    let moveStart = 0;
    let moveSec = 0;
    const samples: MotionSample[] = [];
    const commanded = () => cmdFrom + (target - cmdFrom) * Math.min(1, (t - moveStart) / Math.max(moveSec, 1e-9));
    const runner: TrackingRunner = {
      jog: (mm, speed) => {
        if (opts.accept === false) return Promise.resolve(false);
        opts.jogs?.push(mm);
        if (opts.refuseAfterAckFrom !== undefined && (opts.jogs?.length ?? 0) > opts.refuseAfterAckFrom) {
          return Promise.resolve(true);
        }
        cmdFrom = target;
        target = target + (opts.overtravel ? mm * 10 : mm);
        moveStart = t;
        moveSec = Math.abs(mm) / speed;
        return Promise.resolve(true);
      },
      samplesSince: (since) => samples.filter((s) => s.t >= since),
      clock: () => t,
      motionEnabled: opts.motionEnabled ?? (() => true),
      stop: () => {
        opts.onStop?.();
        return Promise.resolve();
      },
      sleep: (ms) => {
        const steps = Math.round(ms / 10);
        for (let i = 0; i < steps; i++) {
          t += 0.01;
          const c = commanded();
          pos += (c - pos) * 0.5;
          if (Math.abs(c - pos) < 1e-7) pos = c;
          samples.push({ t, position: pos, commanded: c, setpoint: target });
        }
        if (opts.cancelAtS !== undefined && t >= opts.cancelAtS) watcher.abort();
        return Promise.resolve();
      },
      now: () => t * 1000,
      signal: watcher.signal,
    };
    return runner;
  }

  const moves: TrackingMove[] = [
    { label: 'a', deltaMm: 1, speedMmPerS: 10 },
    { label: 'b', deltaMm: -1, speedMmPerS: 10 },
  ];

  behaviour(
    {
      id: 'benchmark.run-measures-every-move',
      covers: 'src/domain/motionBenchmark.ts#runTracking',
      given: 'a servo that follows its trajectory closely and settles on each target',
      expect: {
        'completes': 'the program completes',
        'each-move': 'every move in the program is measured',
        'on-target': 'each move ends on its target',
      },
    },
    async () => {
      const run = await runTracking(fakeServo(), moves, LIMITS);
      expect(run.outcome).toBe('done');
      expect(run.measurements).toHaveLength(2);
      for (const m of run.measurements) expect(Math.abs(m.finalErrorUm)).toBeLessThan(1);
    },
  );

  behaviour(
    {
      id: 'benchmark.run-stops',
      covers: 'src/domain/motionBenchmark.ts#runTracking',
      given: 'a machine that turns a move down, and one that carries the carriage ten times further than a move asks',
      expect: {
        'refused': 'a move turned down ends the run as refused',
        'overtravel': 'a carriage going more than 2 mm past a move ends the run as overtravelled',
      },
    },
    async () => {
      expect((await runTracking(fakeServo({ accept: false }), moves, LIMITS)).outcome).toBe('move-refused');
      expect((await runTracking(fakeServo({ overtravel: true }), moves, LIMITS)).outcome).toBe('aborted-overtravel');
    },
  );

  behaviour(
    {
      id: 'benchmark.run-cancelled',
      covers: 'src/domain/motionBenchmark.ts#runTracking',
      given: 'a tracking run that whoever started it stops watching during its first move',
      expect: {
        abandoned: 'the run ends as cancelled',
        'motion-disabled': 'motion is disabled, which also stops the move under way',
        'no-more-moves': 'no further move is sent',
      },
      why: { 'motion-disabled': 'a run nobody watches must not drive the carriage on its own' },
    },
    async () => {
      const jogs: number[] = [];
      let stops = 0;
      // The first move, 1 mm at 10 mm/s, takes 0.1 s.
      const servo = fakeServo({ jogs, cancelAtS: 0.05, onStop: () => (stops += 1) });
      const run = await runTracking(servo, moves, LIMITS);
      expect(run.outcome).toBe('aborted-cancelled');
      expect(stops).toBe(1);
      expect(jogs).toEqual([1]);
    },
  );

  behaviour(
    {
      id: 'benchmark.run-stops-on-a-move-refused-after-its-ack',
      covers: 'src/domain/motionBenchmark.ts#runTracking',
      given: 'a machine that accepts the second move and then refuses to run it, so its target never changes',
      expect: {
        refused: 'the run ends as refused',
        'names-the-move': 'the run names the second move as the one refused',
        'no-more-moves': 'no further move is sent',
      },
    },
    async () => {
      const jogs: number[] = [];
      const three = [...moves, { label: 'c', deltaMm: 1, speedMmPerS: 10 }];
      const run = await runTracking(fakeServo({ jogs, refuseAfterAckFrom: 1 }), three, LIMITS);
      expect(run.outcome).toBe('move-refused');
      expect(run.stoppedAtMove).toBe(1);
      expect(jogs).toEqual([1, -1]);
    },
  );

  behaviour(
    {
      id: 'benchmark.run-sends-nothing-after-motion-off',
      covers: 'src/domain/motionBenchmark.ts#runTracking',
      given: 'motion turned off between the first move settling and the second being sent',
      expect: {
        'motion-disabled': 'the run ends as stopped by motion being disabled',
        'no-more-moves': 'the second move is never sent',
      },
    },
    async () => {
      const jogs: number[] = [];
      let enabled = true;
      const servo = fakeServo({ jogs, motionEnabled: () => enabled });
      const run = await runTracking(servo, moves, LIMITS, (i) => {
        if (i === 1) enabled = false;
      });
      expect(run.outcome).toBe('aborted-motion-disabled');
      expect(jogs).toEqual([1]);
    },
  );
});
