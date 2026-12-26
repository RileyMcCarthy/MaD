/**
 * Motion-profile → G-code generation.
 *
 * Ported from the desktop `GCodeGenerator` component. Pure function: turns a
 * motion profile, started with the sample at a given extension, into G-code
 * lines plus a distance-vs-time series for the preview chart. Emits the
 * trailing `G122` stop the firmware contract requires.
 */

import { WAVEFORM_FIELD_RANGE } from './gcode';
import type { Move, MotionProfile } from './types';

/** Linear segments emitted per waveform cycle (sampling resolution of f(t)). */
export const WAVEFORM_SEGMENTS_PER_CYCLE = 32;
/** Hard cap on segments a single waveform move may expand to (bounds upload size). */
export const WAVEFORM_MAX_SEGMENTS = 20000;

const round3 = (n: number): number => Math.round(n * 1000) / 1000;
// A waveform's amplitude and frequency are carried on the wire at 0.1 µm and
// 1 µHz. Emitting them at round3 would quantise to 1 µm and 1 mHz and throw
// that away in the text layer, which is the one place nobody would look for it.
const round4 = (n: number): number => Math.round(n * 10000) / 10000;
const round6 = (n: number): number => Math.round(n * 1000000) / 1000000;

/**
 * How far a wave of unit amplitude is from where it started, at a phase in
 * *turns* (cycles): 1 − cos, from 0 at the start up to 2 at the far peak and
 * back. The firmware starts a wave at rest where the carriage is (a peak) and
 * sets off in the direction of the amplitude's sign.
 */
export function waveFromStart(turns: number): number {
  return 1 - Math.cos(2 * Math.PI * turns);
}

/** Peak velocity (mm/s) of a sine wave: 2πAf. */
export function sinePeakVelocity(amplitude: number, frequency: number): number {
  return 2 * Math.PI * Math.abs(amplitude) * Math.abs(frequency);
}

/**
 * Peak acceleration (mm/s²) of a sine wave: (2πf)²A.
 *
 * This matters because the firmware's closed-loop servo ENFORCES the machine
 * profile's acceleration limit: a waveform that demands more than the machine
 * is rated for is not rejected, it is tracked at the limit, and the recorded
 * motion comes out attenuated without anything looking like an error.
 */
export function sinePeakAcceleration(amplitude: number, frequency: number): number {
  const w = 2 * Math.PI * Math.abs(frequency);
  return w * w * Math.abs(amplitude);
}

/**
 * A chirp's cycles: a linear sweep from f0 to f1 averages (f0+f1)/2, so a sweep
 * of `duration` seconds holds that many cycles, rounded to a whole number (at
 * least one) so it ends at rest where it started. Returns the cycles and the
 * duration they actually take.
 */
export function chirpCycles(f0: number, f1: number, duration: number): { cycles: number; duration: number } {
  const mean = (Math.abs(f0) + Math.abs(f1)) / 2;
  if (!(mean > 0) || !(duration > 0)) return { cycles: 0, duration: 0 };
  const cycles = Math.max(1, Math.round(duration * mean));
  return { cycles, duration: cycles / mean };
}

/** Where a chirp has got to, in cycles, `t` seconds into a sweep from f0 to f1 over `span` s. */
export function chirpTurns(f0: number, f1: number, span: number, t: number): number {
  return f0 * t + ((f1 - f0) * t * t) / (2 * span);
}

/** Longest straight segment an S-curve's speed-up or braking is drawn with, s. */
export const SIGMOID_SEGMENT_S = 0.01;
/**
 * Most segments one speed-up or braking is sent as. A ramp longer than this
 * many 10 ms segments (a slow acceleration over a long move) is sent as this
 * many longer ones, so one move never becomes an unbounded program.
 */
export const SIGMOID_MAX_RAMP_SEGMENTS = 250;

/**
 * An S-curve move of `distance` mm at up to `velocity` mm/s and `acceleration`
 * mm/s². The acceleration rises and falls as a half-sine bump peaking at
 * `acceleration`, so it never jumps: speeding up from rest to v takes
 * Ta = pi*v / (2a) and covers a*Ta^2/pi. A move too short to reach `velocity`
 * peaks lower, at sqrt(2*a*d/pi), and spends no time cruising. Braking mirrors
 * the speed-up. Null for a move that cannot run (no distance, speed or
 * acceleration).
 */
export interface SigmoidPlan {
  /** Total time, s. */
  duration: number;
  /** Highest speed reached, mm/s. */
  peakVelocity: number;
  /** Time spent speeding up (and, mirrored, braking), s. */
  rampTime: number;
  /** Distance covered at `t` seconds from the start, mm (0 .. distance). */
  at: (t: number) => number;
}

export function planSigmoid(distance: number, velocity: number, acceleration: number): SigmoidPlan | null {
  const d = Math.abs(distance);
  if (!(d > 0) || !(velocity > 0) || !(acceleration > 0)) return null;
  let v = velocity;
  let ta = (Math.PI * v) / (2 * acceleration);
  let rampDist = (acceleration * ta * ta) / Math.PI;
  if (2 * rampDist > d) {
    v = Math.sqrt((2 * acceleration * d) / Math.PI);
    ta = (Math.PI * v) / (2 * acceleration);
    rampDist = d / 2;
  }
  const cruise = (d - 2 * rampDist) / v;
  const duration = 2 * ta + cruise;
  const ramp = (t: number): number => ((acceleration * ta) / Math.PI) * (t - (ta / Math.PI) * Math.sin((Math.PI * t) / ta));
  const at = (t: number): number => {
    if (t <= 0) return 0;
    if (t >= duration) return d;
    if (t <= ta) return ramp(t);
    if (t <= ta + cruise) return rampDist + v * (t - ta);
    return d - ramp(duration - t);
  };
  return { duration, peakVelocity: v, rampTime: ta, at };
}

/**
 * When, from the start of an S-curve move, each of the straight segments it is
 * sent as ends, s: short ones through the speed-up and braking (at most
 * {@link SIGMOID_MAX_RAMP_SEGMENTS} each), one through the cruise.
 */
function sigmoidSegmentEnds(plan: SigmoidPlan): number[] {
  const rampSteps = sigmoidRampSteps(plan);
  const cruise = plan.duration - 2 * plan.rampTime;
  const times: number[] = [];
  for (let k = 1; k <= rampSteps; k++) times.push((k / rampSteps) * plan.rampTime);
  if (cruise > 1e-9) times.push(plan.rampTime + cruise);
  for (let k = 1; k <= rampSteps; k++) times.push(plan.rampTime + cruise + (k / rampSteps) * plan.rampTime);
  return times;
}

function sigmoidRampSteps(plan: SigmoidPlan): number {
  return Math.min(SIGMOID_MAX_RAMP_SEGMENTS, Math.max(4, Math.ceil(plan.rampTime / SIGMOID_SEGMENT_S)));
}

/**
 * One straight run of program lines, sent `repeat` times in a row. A wave is
 * held as its own item until the program is written out, so the next identical
 * cycle can join it as one more cycle of the same wave.
 */
interface Wave {
  amplitude: number;
  frequency: number;
  cycles: number;
}
type Item = string | Wave;
interface Piece {
  items: Item[];
  repeat: number;
}

const isWave = (item: Item | undefined): item is Wave => typeof item === 'object';
const joinable = (a: Item | undefined, b: Item | undefined): boolean =>
  isWave(a) && isWave(b) && a.amplitude === b.amplitude && a.frequency === b.frequency;

/** Most cycles one G123 line carries: its cycle count's field on the wire. */
export const WAVE_MAX_CYCLES = WAVEFORM_FIELD_RANGE.cycles.max;

/** Most points the preview chart is drawn with; a longer program is drawn from its start. */
export const PREVIEW_MAX_POINTS = 20_000;

/** One execution of a set's moves: its lines, where it leaves the sample, and how it looks. */
interface Execution {
  items: Item[];
  to: number;
  duration: number;
  /** Preview points, from the execution's start (s, mm). */
  time: number[];
  distance: number[];
}

/**
 * The moves of one execution, run from `from` mm. Straight moves and sigmoids
 * end at absolute positions, so where an execution leaves the sample does not
 * depend on where it started unless it holds none of them; either way the
 * second execution of a set and every one after it start at the same place,
 * and are the same.
 */
function runExecution(moves: readonly Move[], from: number): Execution {
  const items: Item[] = [];
  const time: number[] = [];
  const distance: number[] = [];
  let t = 0;
  let at = from;
  const point = (pt: number, x: number) => {
    time.push(pt);
    distance.push(x);
  };

  for (const move of moves) {
    const p = move.moveParameters;
    const position = Number(p.position) || 0;
    const velocity = Number(p.velocity) || 0;
    const startPosition = at;
    const startTime = t;

    switch (move.moveType) {
      case 'linear': {
        items.push(`G1 X${position} F${velocity}`);
        at = position;
        t += Math.abs(at - startPosition) / (velocity || 1);
        point(startTime, startPosition);
        point(t, at);
        break;
      }
      case 'dwell': {
        const dwellTime = Number(p.time) || 0;
        items.push(`G4 P${dwellTime}`);
        t += dwellTime / 1000;
        point(startTime, startPosition);
        point(t, startPosition);
        break;
      }
      case 'math': {
        if (p.waveform === 'sigmoid') {
          // An S-curve move, sent as straight segments whose speeds follow
          // the curve: short ones through the speed-up and braking, one
          // through the cruise. The firmware carries the speed from each
          // into the next (look-ahead), so they run as one smooth motion;
          // their targets are absolute, so the move ends exactly on position.
          const plan = planSigmoid(position - startPosition, velocity, Number(p.acceleration) || 0);
          if (plan === null) break;
          const dir = position >= startPosition ? 1 : -1;
          items.push(`; sigmoid to ${position} mm at ${velocity} mm/s, ${Number(p.acceleration) || 0} mm/s2`);
          const ends = sigmoidSegmentEnds(plan);
          let fromT = 0;
          let fromX = startPosition;
          point(startTime, startPosition);
          ends.forEach((te, k) => {
            // The last segment always lands on the position, however
            // short the rounding has left it.
            const last = k === ends.length - 1;
            const to = last ? position : round3(startPosition + dir * plan.at(te));
            if (last ? to !== fromX : Math.abs(to - fromX) >= 0.001) {
              const feed = Math.max(0.001, round3(Math.abs(to - fromX) / (te - fromT)));
              items.push(`G1 X${to} F${feed}`);
              fromX = to;
              fromT = te;
            }
            point(startTime + te, to);
          });
          t = startTime + plan.duration;
          at = position;
          break;
        }
        if (p.waveform === 'chirp') {
          // The firmware's own G123 with an end frequency: one sweep of
          // whole cycles, a cosine from rest where the gantry is.
          const amplitude = Number(p.amplitude) || 0;
          const f0 = Number(p.frequency) || 0;
          const f1 = Number(p.endFrequency) || 0;
          const sweep = chirpCycles(f0, f1, Number(p.duration) || 0);
          if (!(Math.abs(amplitude) > 0 && f0 > 0 && f1 > 0 && sweep.cycles > 0)) break;
          items.push(
            `G123 A${round4(amplitude)} F${round6(f0)} C${sweep.cycles} W0 E${round6(f1)}` +
              ` ; chirp A=${amplitude}mm ${f0}->${f1}Hz, ${sweep.cycles} cycle(s) in ${round3(sweep.duration)}s`,
          );
          const steps = Math.min(WAVEFORM_MAX_SEGMENTS, sweep.cycles * WAVEFORM_SEGMENTS_PER_CYCLE * 2);
          point(t, startPosition);
          for (let k = 1; k <= steps; k++) {
            const tk = (k / steps) * sweep.duration;
            point(t + tk, startPosition + amplitude * waveFromStart(chirpTurns(f0, f1, sweep.duration, tk)));
          }
          t += sweep.duration;
          at = startPosition;
          break;
        }
        // Sine: one cycle of the firmware's own G123 canned cycle, a cosine
        // from rest where the gantry is, which is a peak of the wave. One
        // wave of N cycles and N back-to-back one-cycle waves trace the
        // same path, but one command lets the firmware run them without a
        // handover at every cycle, so identical cycles are joined.
        // Signed: the direction the wave sets off in from where it starts.
        const amplitude = Number(p.amplitude) || 0;
        const frequency = Number(p.frequency) || 0;
        if (!(Math.abs(amplitude) > 0 && frequency > 0)) break;
        const wave: Wave = { amplitude, frequency, cycles: 1 };
        const prev = items[items.length - 1];
        if (isWave(prev) && joinable(prev, wave)) prev.cycles += 1;
        else items.push(wave);
        const cycleS = 1 / frequency;
        point(t, startPosition);
        for (let k = 1; k <= WAVEFORM_SEGMENTS_PER_CYCLE; k++) {
          point(t + (k / WAVEFORM_SEGMENTS_PER_CYCLE) * cycleS, startPosition + amplitude * waveFromStart(k / WAVEFORM_SEGMENTS_PER_CYCLE));
        }
        t += cycleS;
        at = startPosition; // a whole cycle ends where it started
        break;
      }
      default:
        break;
    }
  }
  return { items, to: at, duration: t, time, distance };
}

/** The program's pieces as it is being written: appending joins a wave onto the one before it. */
class ProgramBuilder {
  readonly pieces: Piece[] = [];
  /** Comment lines, and where they go: before item `item` of piece `piece`. */
  readonly notes: { piece: number; item: number; lines: string[] }[] = [];

  /** Comment lines at the end of the program so far. */
  note(lines: string[]): void {
    const last = this.pieces[this.pieces.length - 1];
    if (last !== undefined && last.repeat === 1) this.notes.push({ piece: this.pieces.length - 1, item: last.items.length, lines });
    else this.notes.push({ piece: this.pieces.length, item: 0, lines });
  }

  /** Lines that run once, after everything so far. */
  plain(items: readonly Item[]): void {
    let last = this.pieces[this.pieces.length - 1];
    if (last === undefined || last.repeat !== 1) {
      last = { items: [], repeat: 1 };
      this.pieces.push(last);
    }
    for (const item of items) {
      const tail = last.items[last.items.length - 1];
      if (isWave(tail) && isWave(item) && joinable(tail, item)) tail.cycles += item.cycles;
      else last.items.push(isWave(item) ? { ...item } : item);
    }
  }

  /** Lines that run `repeat` times in a row, after everything so far. */
  repeated(items: readonly Item[], repeat: number): void {
    if (repeat <= 0 || items.length === 0) return;
    if (repeat === 1) this.plain(items);
    else this.pieces.push({ items: items.map((i) => (isWave(i) ? { ...i } : i)), repeat });
  }

  /** The last line written, if it is a wave that runs once: the next identical cycle joins it. */
  openWave(): Wave | null {
    const last = this.pieces[this.pieces.length - 1];
    if (last === undefined || last.repeat !== 1) return null;
    const tail = last.items[last.items.length - 1];
    return isWave(tail) ? tail : null;
  }
}

const sameItems = (a: readonly Item[], b: readonly Item[]): boolean =>
  a.length === b.length &&
  a.every((x, i) => {
    const y = b[i];
    return isWave(x) ? isWave(y) && joinable(x, y) && x.cycles === y.cycles : x === y;
  });

/** Whether an execution ends on the same wave it starts on, so back-to-back executions join there. */
const wraps = (body: readonly Item[]): boolean => body.length > 1 && joinable(body[body.length - 1], body[0]);

/**
 * Write `count` back-to-back executions of `body` after everything so far.
 *
 * However many there are, they go out as one repeated block, so a set of a
 * million executions costs no more to build, preview or keep than a set of
 * one. Where an execution starts and ends on the same wave, the cycles meet
 * across the boundary and are joined (the wave written last already holds the
 * first execution's), so the block holds the execution with its last wave and
 * the next one's first joined.
 */
function writeRepeats(out: ProgramBuilder, body: Item[], count: number): void {
  if (count <= 0 || body.length === 0) return;
  const head = body[0];
  const tail = body[body.length - 1];
  if (body.length === 1 && isWave(head)) {
    // The whole execution is one wave: every execution is more cycles of it.
    out.plain([{ ...head, cycles: head.cycles * count }]);
    return;
  }
  let repeat: Item[] = body;
  let last: Item[] = body;
  const open = out.openWave();
  if (isWave(head) && isWave(tail) && wraps(body) && open !== null && joinable(open, head)) {
    open.cycles += head.cycles;
    const mid = body.slice(1, -1);
    repeat = [...mid, { ...tail, cycles: tail.cycles + head.cycles }];
    last = [...mid, tail];
  }
  // The last execution is kept out of the block when it differs, or when it
  // ends on a wave, which whatever follows may join.
  if (sameItems(repeat, last) && !isWave(last[last.length - 1])) {
    out.repeated(repeat, count);
  } else {
    out.repeated(repeat, count - 1);
    out.plain(last);
  }
}

/** A wave as G123 lines: one, or a repeated block of the most a line carries when it is longer. */
function waveLines(w: Wave): { lines: string[]; repeat: number }[] {
  const line = (cycles: number) =>
    `G123 A${round4(w.amplitude)} F${round6(w.frequency)} C${cycles} W0` +
    ` ; sine A=${w.amplitude}mm f=${w.frequency}Hz x${cycles} cycle(s)`;
  const full = Math.floor(w.cycles / WAVE_MAX_CYCLES);
  const rest = w.cycles - full * WAVE_MAX_CYCLES;
  const out: { lines: string[]; repeat: number }[] = [];
  if (full > 0) out.push({ lines: [line(WAVE_MAX_CYCLES)], repeat: full });
  if (rest > 0) out.push({ lines: [line(rest)], repeat: 1 });
  return out;
}

export interface GeneratedGcode {
  /**
   * The program. A run of lines repeated back to back is written once, as a
   * block between `O<n> REPEAT [<count>]` and `O<n> ENDREPEAT`, so the program
   * is as long as the profile, not as long as the test; {@link expandGcode}
   * turns it into the lines the machine runs.
   */
  gcode: string[];
  /** How long the program takes to run, s. */
  durationS: number;
  /**
   * Parallel arrays for the distance-vs-time preview chart. At most about
   * {@link PREVIEW_MAX_POINTS} points: a longer program is drawn from its
   * start, up to `time[time.length - 1]`, short of `durationS`.
   */
  time: number[];
  distance: number[];
}

/**
 * The test program for `profile`, run from where the sample is when it starts:
 * `startExtensionMm`, its extension from zero length. Straight moves go to
 * absolute positions wherever they start, and a wave sets off from wherever the
 * gantry is, but a sigmoid's curve is planned over the distance it has to
 * cover, and the preview is drawn from that start.
 *
 * Its cost follows the moves in the profile, not the executions or cycles they
 * add up to: the second execution of a set and every one after it are the
 * same, so they are written once, as a repeated block.
 */
export function generateTestGcode(profile: MotionProfile, startExtensionMm: number): GeneratedGcode {
  const time: number[] = [0];
  const distance: number[] = [round3(startExtensionMm)];
  let durationS = 0;
  let at = startExtensionMm;
  const out = new ProgramBuilder();

  // The preview draws executions while the chart has room.
  let drawing = true;
  const draw = (e: Execution, offset: number): void => {
    if (!drawing) return;
    if (time.length > 1 && time.length + e.time.length > PREVIEW_MAX_POINTS) {
      drawing = false;
      return;
    }
    for (let k = 0; k < e.time.length; k++) {
      time.push(round3(offset + e.time[k]));
      distance.push(round3(e.distance[k]));
    }
  };

  profile.sets.forEach((set, setIndex) => {
    const executions = Number.isFinite(set.executions) ? Math.max(0, Math.floor(set.executions)) : 0;
    out.note([`; Set ${setIndex + 1}: ${set.name} (${set.executions} executions)`, '']);
    if (executions < 1) return;

    const first = runExecution(set.moves, at);
    const next = executions > 1 ? runExecution(set.moves, first.to) : first;
    const open = out.openWave();
    // The first execution joins the block of the rest when it is the same as
    // them and nothing before it has to join its first wave.
    const folds =
      executions > 1 && sameItems(first.items, next.items) && !wraps(next.items) && !(open !== null && joinable(open, first.items[0]));
    if (folds) {
      writeRepeats(out, next.items, executions);
    } else {
      out.plain(first.items);
      writeRepeats(out, next.items, executions - 1);
    }
    draw(first, durationS);
    for (let k = 1; k < executions && drawing; k++) draw(next, durationS + first.duration + (k - 1) * next.duration);
    durationS += first.duration + (executions - 1) * next.duration;
    at = next.to;
  });

  const gcode: string[] = [`; Test Profile: ${profile.name}`, `; Description: ${profile.description}`, '', 'G90 ; Set absolute positioning'];
  let block = 0;
  const write = (lines: string[], repeat: number) => {
    if (repeat === 1) {
      gcode.push(...lines);
      return;
    }
    block += 1;
    gcode.push(`O${block} REPEAT [${repeat}]`, ...lines, `O${block} ENDREPEAT`);
  };
  const notesAt = (piece: number, item: number) => {
    for (const n of out.notes) if (n.piece === piece && n.item === item) gcode.push(...n.lines);
  };
  out.pieces.forEach((piece, pi) => {
    if (piece.repeat === 1) {
      piece.items.forEach((item, ii) => {
        notesAt(pi, ii);
        if (isWave(item)) for (const w of waveLines(item)) write(w.lines, w.repeat);
        else gcode.push(item);
      });
      notesAt(pi, piece.items.length);
    } else {
      notesAt(pi, 0);
      // A repeated block holds waves of a few cycles each: one line apiece.
      write(piece.items.flatMap((item) => (isWave(item) ? waveLines(item).flatMap((w) => w.lines) : [item])), piece.repeat);
    }
  });
  for (const n of out.notes) if (n.piece >= out.pieces.length) gcode.push(...n.lines);
  gcode.push('');
  gcode.push('G122 ; Stop - signal test complete');

  return { gcode, durationS, time, distance };
}
