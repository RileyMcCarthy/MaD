import { describe, expect } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { motionProfileProblems } from './profileProblems';
import type { MotionProfile, Move, MoveParameters } from './types';

const move = (moveType: Move['moveType'], p: Partial<MoveParameters>): Move => ({
  moveType,
  moveParameters: { position: 0, velocity: 0, time: 0, ...p },
});

const profileOf = (...moves: Move[]): MotionProfile => ({
  name: 'P',
  description: '',
  sets: [{ name: 'Set 1', executions: 1, moves }],
});

describe('motionProfileProblems', () => {
  behaviour(
    {
      id: 'profile-check.runnable-profile-has-no-problems',
      covers: 'src/domain/profileProblems.ts#motionProfileProblems',
      given:
        'a profile with a straight move at 5 mm/s, a 1 s dwell, a sine, a sigmoid and a chirp, each with all its settings filled in',
      expect: { 'no-problems': 'nothing is flagged' },
    },
    () => {
      expect(
        motionProfileProblems(
          profileOf(
            move('linear', { position: 10, velocity: 5 }),
            move('dwell', { time: 1000 }),
            move('math', { waveform: 'sine', amplitude: 1, frequency: 0.5 }),
            move('math', { waveform: 'sigmoid', position: 5, velocity: 5, acceleration: 50 }),
            move('math', { waveform: 'chirp', amplitude: -1, frequency: 0.1, endFrequency: 1, duration: 30 }),
          ),
        ),
      ).toEqual([]);
    },
  );

  behaviour(
    {
      id: 'profile-check.zero-speed-move-flagged',
      covers: 'src/domain/profileProblems.ts#motionProfileProblems',
      given: 'a straight move, and a sigmoid, each with a velocity of 0 mm/s',
      expect: {
        'straight-flagged': 'the straight move is flagged as needing a velocity above zero, naming its set and move',
        'sigmoid-flagged': 'the sigmoid is flagged as needing a velocity above zero',
      },
      why: { 'straight-flagged': 'a move at zero speed never arrives, so the machine cannot run it' },
    },
    () => {
      const problems = motionProfileProblems(
        profileOf(
          move('linear', { position: 5, velocity: 0 }),
          move('math', { waveform: 'sigmoid', position: 5, velocity: 0, acceleration: 50 }),
        ),
      );
      expect(problems).toHaveLength(2);
      expect(problems[0]).toMatchObject({ set: 0, move: 0 });
      expect(problems[0].message).toMatch(/Set 1, move 1.*velocity above 0/);
      expect(problems[1]).toMatchObject({ set: 0, move: 1 });
      expect(problems[1].message).toMatch(/velocity above 0/);
    },
  );

  behaviour(
    {
      id: 'profile-check.empty-waveform-flagged',
      covers: 'src/domain/profileProblems.ts#motionProfileProblems',
      given:
        'a sine with no amplitude, a sine with no frequency, a chirp with no duration and a sigmoid with no acceleration',
      expect: {
        'each-flagged': 'each of the four is flagged, and the message names the setting it is missing',
      },
      why: {
        'each-flagged':
          'a waveform without an amplitude, a frequency or a duration does no motion, and a test that skips a move measures something else',
      },
    },
    () => {
      const problems = motionProfileProblems(
        profileOf(
          move('math', { waveform: 'sine', amplitude: 0, frequency: 0.5 }),
          move('math', { waveform: 'sine', amplitude: 1, frequency: 0 }),
          move('math', { waveform: 'chirp', amplitude: 1, frequency: 0.1, endFrequency: 1, duration: 0 }),
          move('math', { waveform: 'sigmoid', position: 5, velocity: 5, acceleration: 0 }),
        ),
      );
      expect(problems.map((p) => p.move)).toEqual([0, 1, 2, 3]);
      expect(problems[0].message).toMatch(/amplitude/);
      expect(problems[1].message).toMatch(/frequency/);
      expect(problems[2].message).toMatch(/duration/);
      expect(problems[3].message).toMatch(/acceleration/);
    },
  );

  behaviour(
    {
      id: 'profile-check.set-repeats-whole-times',
      covers: 'src/domain/profileProblems.ts#motionProfileProblems',
      given: 'a set to run 2.5 times, and a set with no moves',
      expect: {
        'fraction-flagged': 'the set to run 2.5 times is flagged as needing a whole number of runs',
        'empty-flagged': 'the set with no moves is flagged as having none',
      },
    },
    () => {
      const problems = motionProfileProblems({
        name: 'P',
        description: '',
        sets: [
          { name: 'A', executions: 2.5, moves: [move('dwell', { time: 1 })] },
          { name: 'B', executions: 1, moves: [] },
        ],
      });
      expect(problems).toHaveLength(2);
      expect(problems[0]).toMatchObject({ set: 0, move: null });
      expect(problems[0].message).toMatch(/whole number/);
      expect(problems[1]).toMatchObject({ set: 1, move: null });
      expect(problems[1].message).toMatch(/no moves/);
    },
  );
});

describe('motionProfileProblems — program size', () => {
  behaviour(
    {
      id: 'profile-check.no-size-limit',
      covers: 'src/domain/profileProblems.ts#motionProfileProblems',
      given: 'a million executions of a 1 ms dwell, a million of an S-curve there and back, and one very slow S-curve over 1,000 mm',
      expect: { 'none-flagged': 'none of them is flagged: a test may run any number of executions, cycles or segments' },
      why: {
        'none-flagged':
          'the program writes repeated executions once with their count, so a long test costs no more to build than a short one',
      },
    },
    () => {
      const dwells = profileOf(move('dwell', { time: 1 }));
      dwells.sets[0].executions = 1_000_000;
      expect(motionProfileProblems(dwells)).toEqual([]);
      const sigmoids = profileOf(
        move('math', { waveform: 'sigmoid', position: 10, velocity: 10, acceleration: 10 }),
        move('math', { waveform: 'sigmoid', position: 0, velocity: 10, acceleration: 10 }),
      );
      sigmoids.sets[0].executions = 1_000_000;
      expect(motionProfileProblems(sigmoids)).toEqual([]);
      const far = profileOf(move('math', { waveform: 'sigmoid', position: 1000, velocity: 1000, acceleration: 0.001 }));
      expect(motionProfileProblems(far)).toEqual([]);
    },
  );

  behaviour(
    {
      id: 'profile-check.no-sets-flagged',
      covers: 'src/domain/profileProblems.ts#motionProfileProblems',
      given: 'a motion profile with no sets',
      expect: { flagged: 'it is flagged as having no sets' },
      why: { flagged: 'it would start a test that does nothing' },
    },
    () => {
      expect(motionProfileProblems({ name: 'P', description: '', sets: [] })).toEqual([
        { set: null, move: null, message: 'The profile has no sets' },
      ]);
    },
  );
});
