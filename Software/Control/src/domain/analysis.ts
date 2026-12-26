/**
 * Test-run analysis: expected-motion reconstruction and stress–strain.
 *
 * Ported from the desktop `TestRunViewer`. Pure functions, browser-safe.
 */

import { SampleProfile } from './types';
import { TestDataPoint } from './sample';
import { expandGcode } from './gcode';

/**
 * Most points an expected curve holds. A program with repeated blocks can run
 * for days; its curve is drawn from the start up to this many points, and
 * holds its last position after that.
 */
export const EXPECTED_MAX_POINTS = 200_000;

export interface ExpectedMotion {
  time: number[];
  position: number[];
}

/** A numeric G-code word's value (e.g. `num('G123 A5 F1', 'F')` → 1), or null. */
function num(line: string, letter: string): number | null {
  const m = new RegExp(`(?:^|\\s)${letter}(-?[\\d.]+)`, 'i').exec(line.split(';')[0]);
  return m ? Number(m[1]) : null;
}

export interface ExpectedMotionOptions {
  /** Stop after about this many points (see EXPECTED_MAX_POINTS). */
  maxPoints?: number;
  /**
   * Acceleration Max (mm/s²), to draw the motion as the machine runs it: each
   * move ramps at it, and a straight move followed by another the same way
   * carries its speed into it. Without it each move runs at its speed
   * throughout: the ideal path the commands ask for.
   */
  accelMmPerS2?: number;
  /**
   * When the carriage, at rest since `restS`, set off for the step due at
   * `dueS`, from the run's own record (see setOffFromRecord). The machine
   * starts a move or a wave from rest on its own schedule: once the move
   * before has settled on its target, and a pause has run from then. Without
   * it each starts when it is due.
   */
  setOffAt?: (restS: number, dueS: number) => number;
}

/** One step of a program, positions absolute. */
type ExpectedOp =
  | { kind: 'move'; to: number; feed: number }
  | { kind: 'dwell'; seconds: number }
  | { kind: 'wave'; amp: number; freq: number; endFreq: number; cycles: number };

/** A program's timed steps, in order, with G90/G91 resolved to absolute targets. */
function* expectedOps(gcode: string[], initialPositionMm: number): Generator<ExpectedOp> {
  let position = initialPositionMm;
  let mode: 'absolute' | 'relative' = 'absolute';
  for (const rawLine of expandGcode(gcode)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith(';')) continue;

    let g: number | null = null;
    let x: number | null = null;
    let f: number | null = null;
    let p: number | null = null;
    for (const token of line.split(/\s+/)) {
      if (!token) continue;
      const code = token[0].toUpperCase();
      const value = parseFloat(token.slice(1));
      if (Number.isNaN(value)) continue;
      if (code === 'G') g = Math.round(value);
      else if (code === 'X') x = value;
      else if (code === 'F') f = value;
      else if (code === 'P') p = value;
    }

    if (g === 90) mode = 'absolute';
    else if (g === 91) mode = 'relative';
    else if ((g === 0 || g === 1) && x !== null) {
      position = mode === 'absolute' ? x : position + x;
      yield { kind: 'move', to: position, feed: f ?? 0 };
    } else if (g === 123) {
      // A cosine from rest where the carriage is (a peak of the wave),
      // setting off in the direction of A's sign: A amplitude (mm), F
      // frequency (Hz), C whole cycles; E a chirp, sweeping linearly to this
      // frequency across the cycles.
      const freq = num(line, 'F') ?? 0;
      const end = num(line, 'E') ?? 0;
      yield {
        kind: 'wave',
        amp: num(line, 'A') ?? 0,
        freq,
        endFreq: end > 0 ? end : freq,
        cycles: Math.round(num(line, 'C') ?? 0),
      };
    } else if (g === 4 && p !== null) {
      yield { kind: 'dwell', seconds: p / 1000 };
    }
  }
}

/** Points drawn along each speed ramp. */
const RAMP_POINTS = 8;

/**
 * Reconstruct the expected position-vs-time curve from a run's G-code (sample
 * frame), anchored at `initialPositionMm`, repeated blocks expanded. Mirrors
 * the generator's kinematics; with `accelMmPerS2` and `setOffAt` it draws the
 * motion as the machine runs it. Stops at about `maxPoints` points.
 */
export function generateExpectedMotion(
  gcode: string[],
  initialPositionMm: number,
  { maxPoints = EXPECTED_MAX_POINTS, accelMmPerS2, setOffAt }: ExpectedMotionOptions = {},
): ExpectedMotion {
  const time: number[] = [0];
  const position: number[] = [initialPositionMm];
  let currentTime = 0;
  let currentPosition = initialPositionMm;
  const accel = accelMmPerS2 !== undefined && accelMmPerS2 > 0 ? accelMmPerS2 : null;
  /** The carriage's speed as the last move handed over (mm/s, along its direction). */
  let speed = 0;
  /** When the carriage came to rest, or null while it is moving. */
  let restS: number | null = 0;

  /** The carriage sets off from rest for a step due now: hold the rest until it does. */
  const setOff = (): void => {
    if (restS === null) return;
    const departS = setOffAt ? setOffAt(restS, currentTime) : currentTime;
    currentTime = Math.max(restS, departS);
    position.push(currentPosition);
    time.push(currentTime);
    restS = null;
  };
  const cameToRest = (): void => {
    speed = 0;
    restS = currentTime;
  };

  const ops = expectedOps(gcode, initialPositionMm);
  let next = ops.next();
  while (!next.done && time.length < maxPoints) {
    const op = next.value;
    next = ops.next();

    if (op.kind === 'move') {
      const from = currentPosition;
      const dist = Math.abs(op.to - from);
      const dir = Math.sign(op.to - from);
      if (!(op.feed > 0) || dist === 0) {
        currentPosition = op.to;
        continue;
      }
      setOff();
      currentPosition = op.to;
      if (accel === null) {
        currentTime += dist / op.feed;
        position.push(op.to);
        time.push(currentTime);
        cameToRest();
        continue;
      }
      const following = next.done ? null : next.value;
      const carriesOn =
        following?.kind === 'move' && following.feed > 0 && Math.sign(following.to - op.to) === dir && dir !== 0;
      const exitWanted = carriesOn ? Math.min(op.feed, following.feed) : 0;
      const ramp = trapezoid(dist, speed, exitWanted, op.feed, accel);
      for (const [dt, dd] of ramp.points) {
        position.push(from + dir * dd);
        time.push(currentTime + dt);
      }
      currentTime += ramp.seconds;
      speed = ramp.exit;
      if (speed === 0) cameToRest();
      continue;
    }

    if (op.kind === 'wave') {
      if (op.amp !== 0 && op.freq > 0 && op.cycles > 0) {
        setOff();
        const steps = op.cycles * 64;
        const span = (2 * op.cycles) / (op.freq + op.endFreq);
        for (let k = 1; k <= steps && time.length < maxPoints; k++) {
          const t = (k / steps) * span;
          const turns = op.freq * t + ((op.endFreq - op.freq) * t * t) / (2 * span);
          position.push(currentPosition + op.amp * (1 - Math.cos(2 * Math.PI * turns)));
          time.push(currentTime + t);
        }
        currentTime += span;
        cameToRest();
      }
      continue;
    }

    // A pause holds the carriage where it came to rest.
    currentTime += op.seconds;
  }

  if (restS !== null && time[time.length - 1] < currentTime) {
    position.push(currentPosition);
    time.push(currentTime);
  }
  return { time, position };
}

/**
 * A move of `dist` mm entered at `entry` mm/s, cruising at up to `cruise`,
 * ramping at `accel`, leaving at `exitWanted` (or as near it as the distance
 * allows). Returns its duration, the speed it leaves at, and (time, distance)
 * points along it from its start.
 */
function trapezoid(
  dist: number,
  entry: number,
  exitWanted: number,
  cruise: number,
  accel: number,
): { seconds: number; exit: number; points: Array<[number, number]> } {
  const v0 = Math.min(entry, cruise);
  // The speed it can leave at: no faster than speeding up all the way, no
  // slower than slowing down all the way.
  const exit = Math.min(
    Math.sqrt(v0 * v0 + 2 * accel * dist),
    Math.max(exitWanted, Math.sqrt(Math.max(0, v0 * v0 - 2 * accel * dist))),
  );
  const peak = Math.max(v0, exit, Math.min(cruise, Math.sqrt(accel * dist + (v0 * v0 + exit * exit) / 2)));
  const upS = (peak - v0) / accel;
  const upMm = (peak * peak - v0 * v0) / (2 * accel);
  const downS = (peak - exit) / accel;
  const downMm = (peak * peak - exit * exit) / (2 * accel);
  const cruiseMm = Math.max(0, dist - upMm - downMm);
  const cruiseS = peak > 0 ? cruiseMm / peak : 0;

  const points: Array<[number, number]> = [];
  for (let k = 1; k <= RAMP_POINTS && upS > 0; k++) {
    const t = (k / RAMP_POINTS) * upS;
    points.push([t, v0 * t + 0.5 * accel * t * t]);
  }
  if (cruiseS > 0) points.push([upS + cruiseS, upMm + cruiseMm]);
  for (let k = 1; k <= RAMP_POINTS && downS > 0; k++) {
    const t = (k / RAMP_POINTS) * downS;
    points.push([upS + cruiseS + t, upMm + cruiseMm + peak * t - 0.5 * accel * t * t]);
  }
  const seconds = upS + cruiseS + downS;
  if (points.length === 0) points.push([seconds, dist]);
  return { seconds, exit, points };
}

/** The longest past its due time the record is searched for the carriage setting off. */
export const SET_OFF_MAX_LATE_S = 1;

/**
 * `setOffAt` for generateExpectedMotion, read from a run's record on an
 * encoder of `encoderStepsPerMM`: the last sample before the commanded
 * position moves more than an encoder count from where it rested at `restS`.
 * The record is searched from `restS` up to SET_OFF_MAX_LATE_S past `dueS`; a
 * step it does not show setting off in that time starts when it is due.
 */
export function setOffFromRecord(
  points: readonly TestDataPoint[],
  encoderStepsPerMM: number,
): (restS: number, dueS: number) => number {
  /** One encoder count, and the record's nanometre rounding. */
  const moveMm = 1 / encoderStepsPerMM + 1e-6;
  return (restS, dueS) => {
    let lo = 0;
    let hi = points.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (points[mid].timeS < restS) lo = mid + 1;
      else hi = mid;
    }
    if (lo >= points.length) return dueS;
    const rest = points[lo].setpointMm;
    for (let i = lo + 1; i < points.length && points[i].timeS <= dueS + SET_OFF_MAX_LATE_S; i++) {
      if (Math.abs(points[i].setpointMm - rest) > moveMm) return points[i - 1].timeS;
    }
    return dueS;
  };
}

/**
 * Interpolate an expected curve onto arbitrary sample timestamps.
 * O(n + m): clamps before the first / after the last expected point.
 */
export function interpolateExpected(
  expected: ExpectedMotion,
  sampleTimes: number[],
): number[] | null {
  const { time: expTime, position: expPos } = expected;
  if (expTime.length < 2) return null;
  const lastIdx = expTime.length - 1;
  const firstTime = expTime[0];
  const firstPos = expPos[0];
  const lastTime = expTime[lastIdx];
  const lastPos = expPos[lastIdx];

  const out: number[] = [];
  let seg = 0;
  for (const t of sampleTimes) {
    if (t <= firstTime) {
      out.push(firstPos);
      continue;
    }
    if (t >= lastTime) {
      out.push(lastPos);
      continue;
    }
    while (seg < lastIdx - 1 && t > expTime[seg + 1]) seg += 1;
    const t0 = expTime[seg];
    const t1 = expTime[seg + 1];
    const p0 = expPos[seg];
    const p1 = expPos[seg + 1];
    out.push(p0 + ((t - t0) / (t1 - t0 || 1)) * (p1 - p0));
  }
  return out;
}

export interface StressStrainPoint {
  /** strain (%) */
  x: number;
  /** stress (MPa) */
  y: number;
}

export interface StressStrain {
  data: StressStrainPoint[];
  maxStress?: number;
  maxStrain?: number;
}

/** Whether a run's recorded gauge length can scale strain: finite and positive. */
export function usableGaugeLength(gaugeLengthMm: number | undefined): gaugeLengthMm is number {
  return gaugeLengthMm !== undefined && Number.isFinite(gaugeLengthMm) && gaugeLengthMm > 0;
}

/**
 * Compute stress–strain from logged points.
 * stress = |force| / (width·thickness) [MPa]; strain = ΔL / gaugeLength · 100 [%],
 * with ΔL measured from the first logged point. The strain limit is the sample
 * profile's displacement limit over the same gauge length.
 *
 * Without a usable gauge length there is no strain, so the curve is empty.
 */
export function computeStressStrain(
  points: TestDataPoint[],
  sampleProfile: SampleProfile,
  gaugeLengthMm: number | undefined,
): StressStrain {
  const area = sampleProfile.sampleWidth * sampleProfile.sampleThickness; // mm²
  if (area <= 0 || points.length === 0 || !usableGaugeLength(gaugeLengthMm)) return { data: [] };

  const initialPosition = points[0].positionMm;

  const data = points
    .map((pt) => {
      const stress = Math.abs(pt.forceN) / area;
      const strain = (Math.abs(pt.positionMm - initialPosition) / gaugeLengthMm) * 100;
      return { x: strain, y: stress };
    })
    .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= 0 && p.y >= 0);

  const maxStress = sampleProfile.maxForce / area;
  const maxStrain = (sampleProfile.maxDisplacement / gaugeLengthMm) * 100;

  return { data, maxStress, maxStrain };
}
