/**
 * Parse the JSON files the Create / Samples screens import (.sp sample
 * profiles, .mp motion profiles, saved Sets). Kept pure so F3/F5 do not depend
 * on a file picker.
 */

import { legacyProfileProblem } from './legacyProfile';
import { MotionProfile, MotionProfileEntry, Move, MoveParameters, SampleProfile, Set as MotionSet, WaveformFn } from './types';

export const EMPTY_SAMPLE_PROFILE: SampleProfile = {
  maxForce: 0,
  maxVelocity: 0,
  maxDisplacement: 0,
  sampleWidth: 0,
  sampleThickness: 0,
  serial: '',
};

function asObject(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${what} must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

function finiteNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** Stem of `AL-6061-01.sp` → `AL-6061-01`; empty / extension-only → `imported`. */
export function sampleProfileNameFromFile(fileName: string): string {
  const stem = fileName.replace(/\.sp$/i, '').trim();
  return stem.length > 0 ? stem : 'imported';
}

/**
 * Accept a bare SampleProfile or a persisted SampleProfileEntry (`{ profile, name }`).
 * Missing numeric fields become 0 so a partial .sp still opens in the editor.
 */
export function parseSampleProfileJson(text: string): SampleProfile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('sample profile is not JSON');
  }
  const obj = asObject(parsed, 'sample profile');
  const src =
    obj.profile && typeof obj.profile === 'object' && !Array.isArray(obj.profile)
      ? (obj.profile as Record<string, unknown>)
      : obj;
  const serialFromProfile = typeof src.serial === 'string' ? src.serial : '';
  const serialFromEntry = typeof obj.name === 'string' ? obj.name : '';
  return {
    maxForce: finiteNumber(src.maxForce),
    maxVelocity: finiteNumber(src.maxVelocity),
    maxDisplacement: finiteNumber(src.maxDisplacement),
    sampleWidth: finiteNumber(src.sampleWidth),
    sampleThickness: finiteNumber(src.sampleThickness),
    serial: serialFromProfile || serialFromEntry,
  };
}

const MOVE_TYPES: ReadonlySet<string> = new Set<Move['moveType']>(['linear', 'dwell', 'math']);
const WAVEFORMS: ReadonlySet<string> = new Set<WaveformFn>(['sine', 'sigmoid', 'chirp']);
const OPTIONAL_PARAMETERS = ['amplitude', 'frequency', 'endFrequency', 'duration', 'acceleration'] as const;

function parseMove(value: unknown, where: string): Move {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${where} is not a move`);
  const move = value as Record<string, unknown>;
  if (typeof move.moveType !== 'string' || !MOVE_TYPES.has(move.moveType)) {
    throw new Error(`${where} has no move type (linear, dwell or waveform)`);
  }
  const params = asObject(move.moveParameters, `${where}'s settings`);
  const moveParameters: MoveParameters = {
    position: finiteNumber(params.position),
    velocity: finiteNumber(params.velocity),
    time: finiteNumber(params.time),
  };
  if (params.waveform !== undefined) {
    if (typeof params.waveform !== 'string' || !WAVEFORMS.has(params.waveform)) {
      throw new Error(`${where} has an unknown waveform`);
    }
    moveParameters.waveform = params.waveform as WaveformFn;
  }
  for (const key of OPTIONAL_PARAMETERS) {
    if (params[key] !== undefined) moveParameters[key] = finiteNumber(params[key]);
  }
  return { moveType: move.moveType as Move['moveType'], moveParameters };
}

/** A set's name, how many times it runs (at least once) and its moves. */
function parseSet(value: unknown, where: string, nameRequired: boolean): MotionSet {
  const obj = asObject(value, where);
  if (typeof obj.name !== 'string' || (nameRequired && obj.name.trim().length === 0)) {
    throw new Error(`${where} is missing a name`);
  }
  if (!Array.isArray(obj.moves)) {
    throw new Error(`${where} is missing a moves array`);
  }
  const executions = finiteNumber(obj.executions);
  return {
    name: obj.name,
    executions: executions > 0 ? executions : 1,
    moves: obj.moves.map((m, i) => parseMove(m, `${where}, move ${i + 1}`)),
  };
}

/** A saved Set JSON object (`sets/<name>.json` in the data folder). */
export function parseMotionSetJson(text: string): MotionSet {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('motion set is not JSON');
  }
  return parseSet(parsed, 'motion set', true);
}

/**
 * A motion profile, as read from an .mp file or the data folder: its name,
 * description, sets and moves. A profile in the old format, or one missing
 * any of these, is refused with the reason, so the editor and the runner only
 * ever hold a profile they can show and run.
 */
export function parseMotionProfile(value: unknown): MotionProfile {
  const obj = asObject(value, 'motion profile');
  const legacy = legacyProfileProblem(obj);
  if (legacy) throw new Error(legacy);
  if (!Array.isArray(obj.sets)) throw new Error('motion profile is missing its list of sets');
  return {
    name: typeof obj.name === 'string' ? obj.name : '',
    description: typeof obj.description === 'string' ? obj.description : '',
    sets: obj.sets.map((set, i) => parseSet(set, `set ${i + 1}`, false)),
  };
}

/** An .mp motion-profile file. */
export function parseMotionProfileJson(text: string): MotionProfile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('motion profile is not JSON');
  }
  return parseMotionProfile(parsed);
}

/**
 * The file a saved profile, set or run is stored in, without its extension:
 * the name with anything but letters, digits, `-` and `_` turned into `_`.
 * Two names with the same stem are the same file.
 */
export function profileFileStem(name: string): string {
  return (name || 'untitled').replace(/[^a-z0-9_-]/gi, '_');
}

/** The name a set added to the profile gets: `Set N`, for a number no set's name uses. */
export function nextSetName(sets: readonly MotionSet[]): string {
  const taken = new Set(sets.map((s) => profileFileStem(s.name)));
  let n = sets.length + 1;
  while (taken.has(profileFileStem(`Set ${n}`))) n += 1;
  return `Set ${n}`;
}

/**
 * The entry a motion profile is saved as. A saved profile is identified by its
 * exact name, so saving under the name of one already saved replaces that
 * profile and keeps its identity and creation time; a new name is a new
 * profile.
 */
export function motionProfileEntryToSave(
  profile: MotionProfile,
  saved: readonly MotionProfileEntry[],
  newId: string,
  now: string,
): MotionProfileEntry {
  const existing = saved.find((e) => e.name === profile.name);
  return {
    id: existing?.id ?? newId,
    name: profile.name,
    description: profile.description,
    createdAt: existing?.createdAt ?? now,
    profile,
  };
}

/** Replace one set in a profile (Load Set in the motion editor). */
export function replaceSetAt(sets: MotionSet[], index: number, next: MotionSet): MotionSet[] {
  if (index < 0 || index >= sets.length) {
    throw new Error(`set index ${index} is out of range`);
  }
  return sets.map((set, i) => (i === index ? next : set));
}
