/**
 * G-code parsing and machine-frame transformation.
 *
 * Ported from the desktop `DeviceInterface.ts` (parseGcodeToMove,
 * moveGcodeNumber, gcodeLinesToMachineMoveBuffers, resolveGaugeLengthMm).
 * Pure functions — output is `Uint8Array` (browser-safe) instead of Node Buffer.
 */

import {
  encodeMove,
  encodeWaveformMove,
  Move as ProtoMove,
  WaveformMove as ProtoWaveformMove,
  WaveformShape,
  GCode,
  GCODE_VALUE_TO_WIRE,
  GCODE_WIRE_TO_VALUE,
} from '@/protocol/generated/protoemb';
import { SampleData } from './types';

/** Moves to batch into a single TEST_MOVE message (matches firmware contract). */
export const BATCH_MOVE_COUNT = 32;

/**
 * G-codes whose absolute X target is in the *sample* frame and must have the
 * gauge length added to reach the *machine* frame. Only true positioning moves
 * (G0 rapid, G1 linear) qualify. Arcs (G2/G3) are NOT here: current firmware has
 * no arc kinematics and executes G2/G3 as a dwell (app_motion.c), ignoring X, so
 * adding gauge to an arc target is meaningless (and could push X out of range).
 */
const GCODE_GAUGE_FRAME_MOVE = new Set([0, 1]);

/**
 * Error thrown when a Move cannot be safely encoded. The packed Move fields have
 * no range check in the codec (`packBits` silently keeps only the low bits), so a
 * value past the field width wraps to a *different physical value* — e.g. an X
 * target beyond the encodable range flips to the opposite extreme. We reject such
 * moves before they reach the wire rather than command unintended motion.
 */
export class MoveValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MoveValidationError';
  }
}

/** Encodable range of a packed Move numeric field, derived from the wire codec
 *  (bit width / offset / scale must match `encodeMove` in the generated codec). */
function packedFieldRange(bits: number, offset: number, scale: number) {
  return { min: offset, max: (2 ** bits - 1) / scale + offset };
}

/** Safe ranges for Move fields. Outside these, the codec bit-wraps the value. */
export const MOVE_FIELD_RANGE = {
  x: packedFieldRange(22, -200, 1000), // mm   → [-200, 3994.303]
  f: packedFieldRange(22, 0, 1000), //    mm/s → [0, 4194.303]
  p: packedFieldRange(16, 0, 1), //       ms   → [0, 65535]
} as const;

/** Encodable ranges of the packed WaveformMove fields (must match encodeWaveformMove). */
// Mirrors WaveformMove in Protocol/MaDProtocol.yaml. These must be kept in step
// with it by hand: the generator emits the codec but not the ranges, so a
// widened field that is not reflected here is caught only when a value wraps on
// the wire, which looks like a wrong test rather than a bug.
export const WAVEFORM_FIELD_RANGE = {
  amplitude: packedFieldRange(26, -3000, 10000), // mm → 0.1 µm steps; signed: the direction it sets off in
  frequency: packedFieldRange(27, 0, 1000000), // Hz  → µHz steps
  cycles: packedFieldRange(24, 1, 1), //        count
  dwellHigh: packedFieldRange(22, 0, 1000), //  s     → ms steps
  dwellLow: packedFieldRange(22, 0, 1000), //   s     → ms steps
  skewPerMille: packedFieldRange(10, 1, 1), //  per mille of the traverse
  endFrequency: packedFieldRange(27, 0, 1000000), // Hz → µHz steps; 0 = no sweep
} as const;

function assertFieldInRange(
  name: string,
  value: number,
  range: { min: number; max: number },
  unit: string,
): void {
  if (!Number.isFinite(value) || value < range.min || value > range.max) {
    throw new MoveValidationError(
      `Move ${name}=${value} ${unit} is outside the encodable range ` +
        `[${range.min}, ${Math.round(range.max * 1000) / 1000}] ${unit}; refusing to send.`,
    );
  }
}

/**
 * Validate a Move against the codec's encodable ranges and the known G-code set.
 * Throws `MoveValidationError` on a value that would bit-wrap or a G-code that
 * would be coerced to a rapid move. Call before `encodeMove` on any path that
 * commands real motion.
 */
export function validateMove(move: ProtoMove): void {
  if (GCODE_VALUE_TO_WIRE[move.g as number] === undefined) {
    throw new MoveValidationError(
      `Unsupported G-code G${moveGcodeNumber(move.g)}: refusing to send ` +
        `(unknown commands are otherwise sent as a rapid move).`,
    );
  }
  assertFieldInRange('X', move.x, MOVE_FIELD_RANGE.x, 'mm');
  assertFieldInRange('F', move.f, MOVE_FIELD_RANGE.f, 'mm/s');
  assertFieldInRange('P', move.p, MOVE_FIELD_RANGE.p, 'ms');
}

/** Validate then encode a Move (single choke point for motion-commanding code). */
export function validateAndEncodeMove(move: ProtoMove): Uint8Array {
  validateMove(move);
  return encodeMove(move);
}

/**
 * Parse a `G123` waveform canned-cycle line into a WaveformMove.
 *
 *   G123 A<mm> F<Hz> C<cycles> [W<shape>] [H<s>] [L<s>] [S<skew>] [E<Hz>]
 *
 * One cycle is four segments in phase order:
 *
 *     [ hold at +A ] [ traverse down ] [ hold at -A ] [ traverse up ]
 *          H                                L
 *
 *   A  peak excursion from the mean, mm (not peak-to-peak)
 *   F  frequency of the WHOLE cycle, holds included, Hz
 *   C  whole cycles
 *   W  traverse profile: 0 sine (default), 1 triangle
 *   H  hold at the upper peak, seconds (default 0)
 *   L  hold at the lower peak, seconds (default 0)
 *   S  of the traversing time, the share spent descending; 0.5 symmetric
 *   E  chirp: the frequency it sweeps to, linearly across the C cycles
 *      (default 0, no sweep); a plain sine only — no W1, H, L or S
 *
 * `W` names only the TRAVERSE — how the carriage gets from one peak to the
 * other — so H, L and S apply to every shape. That is what stops the shape list
 * having to grow a variant per combination ("triangle with a hold", "skewed
 * sine"); it also means `H` means the same thing on every line, rather than
 * being a polymorphic knob whose meaning depends on W.
 *
 * Returns null if the line is not a G123. The wave starts at rest where the
 * carriage stands, which is one of its peaks, and sets off in the direction of
 * A's sign: + rises first (the centre is A above the start), - falls first. It
 * ends back on that peak after whole cycles, so a program that wants a wave
 * centred somewhere moves onto a peak first.
 */
export function parseGcodeWaveform(line: string): ProtoWaveformMove | null {
  const tokens = line.trim().split(/\s+/);
  if (tokens.length === 0 || tokens[0].toUpperCase() !== 'G123') return null;

  let amplitude = 0; // mm
  let frequency = 0; // Hz
  let cycles = 0; // count
  let shape: number = WaveformShape.SINE;
  let dwellHigh = 0; // s
  let dwellLow = 0; // s
  let skewPerMille = 500; // share of the traverse spent descending, per mille
  let endFrequency = 0; // Hz; 0 = no sweep

  for (const token of tokens) {
    if (token.length === 0) continue;
    const code = token[0].toUpperCase();
    if (code === ';') break; // trailing comment
    const value = parseFloat(token.substring(1));
    if (Number.isNaN(value)) continue;
    switch (code) {
      case 'A':
        amplitude = value;
        break;
      case 'F':
        frequency = value;
        break;
      case 'C':
        cycles = Math.round(value);
        break;
      case 'W':
        shape = Math.round(value);
        break;
      case 'H':
        dwellHigh = value;
        break;
      case 'L':
        dwellLow = value;
        break;
      case 'S':
        // Authored as a RATIO because that is how a person thinks about it
        // ("80% of the cycle loading"); carried as per mille because the wire
        // field is integral.
        skewPerMille = Math.round(value * 1000);
        break;
      case 'E':
        endFrequency = value;
        break;
      default:
        break;
    }
  }

  return { shape, amplitude, frequency, cycles, dwellHigh, dwellLow, skewPerMille, endFrequency };
}

/** Validate a WaveformMove against the codec's encodable ranges (prevents bit-wrap). */
export function validateWaveform(wf: ProtoWaveformMove): void {
  // A waveform with zero amplitude or frequency is physically meaningless
  // (no motion / infinite period); reject rather than emit a no-op record.
  // The amplitude's sign is the direction the wave sets off in.
  if (!(Math.abs(wf.amplitude) > 0) || !(wf.frequency > 0)) {
    throw new MoveValidationError(
      `Waveform requires a non-zero amplitude and frequency > 0 (got A=${wf.amplitude} mm, f=${wf.frequency} Hz).`,
    );
  }
  assertFieldInRange('amplitude', wf.amplitude, WAVEFORM_FIELD_RANGE.amplitude, 'mm');
  assertFieldInRange('frequency', wf.frequency, WAVEFORM_FIELD_RANGE.frequency, 'Hz');
  assertFieldInRange('cycles', wf.cycles, WAVEFORM_FIELD_RANGE.cycles, 'cycles');
  assertFieldInRange('dwellHigh', wf.dwellHigh, WAVEFORM_FIELD_RANGE.dwellHigh, 's');
  assertFieldInRange('dwellLow', wf.dwellLow, WAVEFORM_FIELD_RANGE.dwellLow, 's');
  assertFieldInRange('endFrequency', wf.endFrequency, WAVEFORM_FIELD_RANGE.endFrequency, 'Hz');
  // A chirp is a plain sine: holds and skew are laid out as a share of a
  // period, which a sweeping frequency would stretch unevenly. Firmware refuses
  // it too.
  if (
    wf.endFrequency > 0 &&
    (wf.shape !== WaveformShape.SINE || wf.dwellHigh > 0 || wf.dwellLow > 0 || wf.skewPerMille !== 500)
  ) {
    throw new MoveValidationError('A chirp (E) must be a plain sine: no W1, H, L or S.');
  }

  // An unknown traverse profile is refused rather than run as a sine. Firmware
  // refuses it too; catching it here means the author finds out at authoring
  // time instead of after a run that silently performed a different test.
  if (!(wf.shape in WaveformShape)) {
    throw new MoveValidationError(
      `Unknown waveform shape W${wf.shape}. Known: 0 sine, 1 triangle.`,
    );
  }

  // Skew is a share of the traversing time, so neither end can be the whole
  // cycle: a traverse of zero duration is an infinite rate.
  //
  // Checked against the SCHEMA bound, not the packed range. packedFieldRange
  // reports what the bit width can hold (1..1024 here), which is wider than
  // what the schema permits (1..999) and wider still than what means anything.
  // A value that fits the field but not the machine must fail here.
  if (!Number.isInteger(wf.skewPerMille) || wf.skewPerMille < 1 || wf.skewPerMille > 999) {
    throw new MoveValidationError(
      `Waveform skew must leave time for both traverses: S between 0.001 and 0.999 ` +
        `(got ${wf.skewPerMille / 1000}).`,
    );
  }

  // The holds take their time from the traverses, so together they cannot
  // exceed the period — otherwise there is no time left to move at all.
  const period = 1 / wf.frequency;
  if (wf.dwellHigh + wf.dwellLow >= period) {
    throw new MoveValidationError(
      `Waveform holds (H=${wf.dwellHigh}s + L=${wf.dwellLow}s) leave no time to move ` +
        `within one ${period.toFixed(4)}s cycle at F=${wf.frequency} Hz.`,
    );
  }
}

/** Validate then encode a WaveformMove. */
export function validateAndEncodeWaveform(wf: ProtoWaveformMove): Uint8Array {
  validateWaveform(wf);
  return encodeWaveformMove(wf);
}

/**
 * A single item in an uploadable program: a binary Move (sent via `test_move`)
 * or a binary WaveformMove (sent via `test_waveform`). Order is preserved so the
 * firmware appends them to the SD program in sequence.
 */
export type ProgramOp =
  | { kind: 'move'; buf: Uint8Array }
  | { kind: 'waveform'; buf: Uint8Array };

/** Parse a G-code text line into a ProtoMove. Returns null if unparseable. */
export function parseGcodeToMove(line: string): ProtoMove | null {
  const tokens = line.trim().split(/\s+/);
  if (tokens.length === 0) return null;

  let g = 0;
  let x = 0; // mm
  let f = 0; // mm/s
  let p = 0; // ms

  for (const token of tokens) {
    if (token.length === 0) continue;
    const code = token[0].toUpperCase();
    // Stop at a trailing comment. Without this, a token inside the comment is
    // parsed as a parameter: `G1 X10 F5 ; X50 fast` moved to X50, and
    // `G0 X0 ; G1 X999` changed both the command and the target. Matches
    // parseGcodeWaveform, which has always had this guard.
    if (code === ';') break;
    const value = parseFloat(token.substring(1));
    if (Number.isNaN(value)) continue;

    switch (code) {
      case 'G':
        g = Math.round(value);
        break;
      case 'X':
        x = value;
        break;
      case 'F':
        f = value;
        break;
      case 'P':
        p = Math.round(value);
        break;
      default:
        break;
    }
  }

  return { g: g as GCode, x, f, p };
}

/** G-code command number (0, 1, 90, 91, …) from a Move.g (wire index or literal). */
export function moveGcodeNumber(g: GCode): number {
  const raw = g as number;
  if (GCODE_VALUE_TO_WIRE[raw] !== undefined) {
    return raw;
  }
  return GCODE_WIRE_TO_VALUE[raw] ?? raw;
}

/**
 * The gauge length (mm) a machine sample implies: its machine position less
 * its sample position. Null without a sample, or when either is not finite.
 */
export function gaugeLengthFromSample(sample: SampleData | null): number | null {
  if (!sample) return null;
  const g = sample['Machine Position (mm)'] - sample['Sample Position (mm)'];
  return Number.isFinite(g) ? g : null;
}

/**
 * Resolve gauge length (mm) for sample → machine G-code conversion.
 * Falls back to (machine − sample) position from the latest sample.
 */
export function resolveGaugeLengthMm(
  gaugeLengthMm: number | undefined,
  lastSample: SampleData | null,
): number {
  if (gaugeLengthMm !== undefined && Number.isFinite(gaugeLengthMm)) {
    return gaugeLengthMm;
  }
  return gaugeLengthFromSample(lastSample) ?? 0;
}

const REPEAT_OPEN = /^O(\d+)\s+REPEAT\s*\[\s*(\d+)\s*\]$/i;
const REPEAT_CLOSE = /^O(\d+)\s+ENDREPEAT$/i;

/**
 * The lines a program runs, in order, with each repeated block written out
 * as many times as it repeats. Lazy: a block repeated a million times is
 * walked, never held.
 *
 * A block is the lines between `O<n> REPEAT [<count>]` and `O<n> ENDREPEAT`
 * (the RS274NGC O-word loop); blocks do not nest. The machine has no loop of
 * its own, so the app sends every repetition. `maxRepeat` caps how many
 * times each block is walked, which is enough to check a program: every
 * repetition of a block is the same lines.
 */
export function* expandGcode(lines: Iterable<string>, maxRepeat = Infinity): Generator<string> {
  for (const { text } of expandGcodeLines(lines, maxRepeat)) yield text;
}

/** A line of a program as it runs: its text, and its index in the program as written. */
export interface ProgramLine {
  /** Index of the line in the program as written (0 for its first line). */
  line: number;
  text: string;
}

/** {@link expandGcode}, each line carrying where it is written in the program. */
export function* expandGcodeLines(lines: Iterable<string>, maxRepeat = Infinity): Generator<ProgramLine> {
  let block: { id: string; count: number; lines: ProgramLine[] } | null = null;
  let index = 0;
  for (const raw of lines) {
    const line = index++;
    const code = raw.split(';')[0].trim();
    const open = REPEAT_OPEN.exec(code);
    const close = REPEAT_CLOSE.exec(code);
    if (open) {
      if (block !== null) throw new MoveValidationError(`O${open[1]} REPEAT inside O${block.id}: repeated blocks do not nest.`);
      block = { id: open[1], count: Number(open[2]), lines: [] };
    } else if (close) {
      if (block === null || block.id !== close[1]) throw new MoveValidationError(`O${close[1]} ENDREPEAT without its O${close[1]} REPEAT.`);
      const times = Math.min(block.count, maxRepeat);
      for (let i = 0; i < times; i++) yield* block.lines;
      block = null;
    } else if (block !== null) {
      block.lines.push({ line, text: raw });
    } else {
      yield { line, text: raw };
    }
  }
  if (block !== null) throw new MoveValidationError(`O${block.id} REPEAT is never closed by O${block.id} ENDREPEAT.`);
}

/** A line of a program that becomes one record on the machine, parsed. */
type RecordLine = ProgramLine &
  ({ kind: 'waveform'; waveform: NonNullable<ReturnType<typeof parseGcodeWaveform>> } | { kind: 'move'; move: ProtoMove });

/**
 * The lines of a program that each become one record on the machine, in the
 * order the machine holds them: every move (G0, G1, G4, G28, G90, G91, G122)
 * and every G123 waveform, repeated blocks written out. Blank lines, comments
 * and lines that are not a command add none.
 */
function* recordLines(lines: Iterable<string>, maxRepeat = Infinity): Generator<RecordLine> {
  for (const programLine of expandGcodeLines(lines, maxRepeat)) {
    const trimmed = programLine.text.trim();
    if (trimmed === '' || trimmed.startsWith(';')) continue;
    if (/^G123\b/i.test(trimmed)) {
      const waveform = parseGcodeWaveform(trimmed);
      if (waveform) yield { ...programLine, kind: 'waveform', waveform };
      continue;
    }
    const move = parseGcodeToMove(trimmed);
    if (move) yield { ...programLine, kind: 'move', move };
  }
}

/**
 * The line of `lines` that the machine holds as its record `record` (0 for
 * the first), or null when the program has fewer records.
 */
export function programRecordLine(lines: Iterable<string>, record: number): ProgramLine | null {
  let index = 0;
  for (const { line, text } of recordLines(lines)) {
    if (index++ === record) return { line, text };
  }
  return null;
}

/**
 * Parse profile G-code (sample frame, mm) and encode moves in the machine
 * frame for the firmware SD card, in program order, repeated blocks expanded
 * (see {@link expandGcode}; `maxRepeat` caps each block). Absolute G0/G1
 * targets get gauge length added; G91 relative deltas are left unchanged.
 * Lazy, so a long program streams to the machine without being held whole.
 */
export function* gcodeLinesToProgram(
  lines: Iterable<string>,
  gaugeLengthMm: number,
  maxRepeat = Infinity,
): Generator<ProgramOp> {
  let absoluteMode = true;

  for (const record of recordLines(lines, maxRepeat)) {
    // Waveform canned cycle (G123): its params don't fit a Move, so it becomes a
    // separate WaveformMove record. Amplitude is a relative excursion → no gauge
    // offset (the preceding G1 to the mean carries the frame conversion).
    if (record.kind === 'waveform') {
      yield { kind: 'waveform', buf: validateAndEncodeWaveform(record.waveform) };
      continue;
    }

    const { move } = record;
    const gNum = moveGcodeNumber(move.g);
    if (gNum === 90) {
      absoluteMode = true;
    } else if (gNum === 91) {
      absoluteMode = false;
    } else if (
      absoluteMode &&
      GCODE_GAUGE_FRAME_MOVE.has(gNum) &&
      Number.isFinite(gaugeLengthMm)
    ) {
      move.x += gaugeLengthMm;
    }

    // Validate after the gauge offset (so the actual machine-frame target is
    // checked) and fail the whole upload loudly rather than wrap a value.
    yield { kind: 'move', buf: validateAndEncodeMove(move) };
  }
}

/**
 * Check every record of a program encodes, without walking all of it: each
 * repeated block is walked twice, the second time in the positioning mode the
 * first left, and every repetition after that is the same lines in the same
 * mode. Throws as {@link gcodeLinesToProgram} would at the first bad record.
 */
export function checkProgram(lines: Iterable<string>, gaugeLengthMm: number): void {
  for (const op of gcodeLinesToProgram(lines, gaugeLengthMm, 2)) void op;
}

/**
 * Move-only convenience over {@link gcodeLinesToProgram}. Throws if the program
 * contains a waveform (those require the ordered `test_waveform` upload path).
 */
export function gcodeLinesToMachineMoveBuffers(
  lines: string[],
  gaugeLengthMm: number,
): Uint8Array[] {
  return Array.from(gcodeLinesToProgram(lines, gaugeLengthMm), (op) => {
    if (op.kind !== 'move') {
      throw new MoveValidationError('Program contains a G123 waveform; use gcodeLinesToProgram for upload.');
    }
    return op.buf;
  });
}

/** Bytes of the program position that starts every upload of program records. */
export const PROGRAM_POSITION_BYTES = 4;

/** One message of a program upload: a batch of moves, or a single waveform. */
export interface ProgramUpload {
  kind: 'moves' | 'waveform';
  /** The program position (little-endian uint32), then the records. */
  payload: Uint8Array;
  /** How many records it carries. */
  records: number;
}

/**
 * The messages that upload a program, in program order: consecutive moves in
 * batches of up to `batchCount` (`test_move`), each waveform on its own
 * (`test_waveform`).
 *
 * Each starts with its program position, the index of its first record counted
 * from the start of the program (a move and a waveform are one record each).
 * The machine appends only the records it does not hold yet, so sending an
 * upload again, after a lost acknowledgement or a refusal part-way through,
 * adds nothing twice.
 */
export function* programUploads(ops: Iterable<ProgramOp>, batchCount = BATCH_MOVE_COUNT): Generator<ProgramUpload> {
  let position = 0;
  const upload = (kind: ProgramUpload['kind'], records: Uint8Array[]): ProgramUpload => {
    const payload = new Uint8Array(records.reduce((n, b) => n + b.length, PROGRAM_POSITION_BYTES));
    new DataView(payload.buffer).setUint32(0, position, true);
    let offset = PROGRAM_POSITION_BYTES;
    for (const record of records) {
      payload.set(record, offset);
      offset += record.length;
    }
    position += records.length;
    return { kind, payload, records: records.length };
  };

  let moves: Uint8Array[] = [];
  for (const op of ops) {
    if (op.kind === 'move') {
      moves.push(op.buf);
      if (moves.length === batchCount) {
        yield upload('moves', moves);
        moves = [];
      }
    } else {
      if (moves.length > 0) yield upload('moves', moves);
      moves = [];
      yield upload('waveform', [op.buf]);
    }
  }
  if (moves.length > 0) yield upload('moves', moves);
}
