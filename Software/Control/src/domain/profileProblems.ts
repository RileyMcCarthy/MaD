/**
 * What stops a motion profile from running as written.
 *
 * Each move needs the settings that make it move: a straight move or sigmoid
 * a speed, a sine an amplitude and a frequency, and so on. A move missing one
 * would produce no motion, or a command the machine cannot finish, and a test
 * that skips or stalls on a move measures something other than what its
 * profile says. The editor marks each problem where it is, and the runner
 * will not preview or run a profile that has any.
 *
 * How long a test runs is not one of them: a set may run any number of
 * executions, and the program writes them as one repeated block.
 */

import type { MotionProfile, Move } from './types';

export interface ProfileProblem {
  /** Index of the set it is in; null for the profile as a whole. */
  set: number | null;
  /** Index of the move within that set; null for the set as a whole. */
  move: number | null;
  message: string;
}

const positive = (v: number | undefined): boolean => (v ?? 0) > 0;

/** What a move needs and lacks, in words; empty when it can run. */
export function moveProblems(move: Move): string[] {
  const p = move.moveParameters;
  const out: string[] = [];
  const needsVelocity = (what: string) => {
    if (!positive(p.velocity)) out.push(`${what} needs a velocity above 0 mm/s`);
  };
  if (move.moveType === 'linear') {
    needsVelocity('a linear move');
  } else if (move.moveType === 'dwell') {
    if (!((p.time ?? 0) >= 0)) out.push('a dwell needs a time of 0 ms or more');
  } else {
    const waveform = p.waveform ?? 'sine';
    if (waveform === 'sigmoid') {
      needsVelocity('a sigmoid');
      if (!positive(p.acceleration)) out.push('a sigmoid needs an acceleration above 0 mm/s²');
    } else {
      const what = waveform === 'chirp' ? 'a chirp' : 'a sine';
      if (!(Math.abs(p.amplitude ?? 0) > 0)) out.push(`${what} needs an amplitude other than 0 mm`);
      if (waveform === 'chirp') {
        if (!positive(p.frequency)) out.push('a chirp needs a start frequency above 0 Hz');
        if (!positive(p.endFrequency)) out.push('a chirp needs an end frequency above 0 Hz');
        if (!positive(p.duration)) out.push('a chirp needs a duration above 0 s');
      } else if (!positive(p.frequency)) {
        out.push('a sine needs a frequency above 0 Hz');
      }
    }
  }
  return out;
}

/** Every problem in the profile, in order; empty when it can run as written. */
export function motionProfileProblems(profile: MotionProfile): ProfileProblem[] {
  const problems: ProfileProblem[] = [];
  profile.sets.forEach((set, si) => {
    const where = `Set ${si + 1}`;
    if (!(Number.isInteger(set.executions) && set.executions >= 1)) {
      problems.push({ set: si, move: null, message: `${where} needs a whole number of executions, at least 1` });
    }
    if (set.moves.length === 0) {
      problems.push({ set: si, move: null, message: `${where} has no moves` });
    }
    set.moves.forEach((move, mi) => {
      for (const what of moveProblems(move)) {
        problems.push({ set: si, move: mi, message: `${where}, move ${mi + 1}: ${what}` });
      }
    });
  });
  if (profile.sets.length === 0) {
    problems.push({ set: null, move: null, message: 'The profile has no sets' });
  }
  return problems;
}
