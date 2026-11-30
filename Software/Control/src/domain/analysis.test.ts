import { describe, expect } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import {
  EXPECTED_MAX_POINTS,
  generateExpectedMotion,
  interpolateExpected,
  computeStressStrain,
  setOffFromRecord,
} from './analysis';
import { TestDataPoint } from './sample';
import { SampleProfile } from './types';

describe('generateExpectedMotion', () => {
  behaviour(
    {
      id: 'analysis.expected-motion-from-gcode',
      covers: 'src/domain/analysis.ts#generateExpectedMotion',
      given: 'a program that moves absolutely to 10 mm at 5 mm/s, pauses one second, then moves relatively minus 4 mm at 2 mm/s',
      expect: {
        'ends-at-six': 'the expected motion ends at 6 mm',
        'time-moves-forward': 'time only moves forward',
        'run-takes-five-seconds': 'the whole run takes five seconds',
      },
    },
    () => {
      const gcode = ['G90', 'G1 X10 F5', 'G4 P1000', 'G91', 'G1 X-4 F2', 'G122'];
      const { time, position } = generateExpectedMotion(gcode, 0);
      // ends at 10 then 10 (dwell) then 6 (relative -4)
      expect(position[position.length - 1]).toBeCloseTo(6, 5);
      // time monotonic, includes the 1s dwell and travel times
      for (let i = 1; i < time.length; i++) expect(time[i]).toBeGreaterThanOrEqual(time[i - 1]);
      expect(time[time.length - 1]).toBeCloseTo(10 / 5 + 1 + 4 / 2, 5);
    },
  );

  behaviour(
    {
      id: 'analysis.expected-motion-starts-at-anchor',
      covers: 'src/domain/analysis.ts#generateExpectedMotion',
      given: 'a relative move of 5 mm starting from 100 mm',
      expect: {
        'starts-at-anchor': 'the expected motion starts at 100 mm',
        'ends-five-further': 'it ends at 105 mm',
      },
    },
    () => {
      const { position } = generateExpectedMotion(['G91', 'G1 X5 F5'], 100);
      expect(position[0]).toBe(100);
      expect(position[position.length - 1]).toBeCloseTo(105, 5);
    },
  );
});

describe('generateExpectedMotion — as the machine runs it', () => {
  /** Linear interpolation of an expected curve at `t`. */
  const at = (m: { time: number[]; position: number[] }, t: number) => interpolateExpected(m, [t])?.[0];

  behaviour(
    {
      id: 'analysis.expected-motion-ramps',
      covers: 'src/domain/analysis.ts#generateExpectedMotion',
      given: 'a move of 4 mm at 4 mm/s, a 1 s pause, and a move back, on a machine that accelerates at 40 mm/s²',
      expect: {
        'ramps-up': 'each move starts from rest and speeds up at 40 mm/s², reading 0.05 mm 50 ms in',
        'takes-ramp-time': 'each move takes its distance over its speed plus speed over acceleration, 1.1 s',
      },
      why: { 'takes-ramp-time': 'an expected curve without the ramps runs ahead of the machine by more at every move' },
    },
    () => {
      const m = generateExpectedMotion(['G90', 'G1 X4 F4', 'G4 P1000', 'G1 X0 F4', 'G122'], 0, { accelMmPerS2: 40 });
      expect(at(m, 0.05)).toBeCloseTo(0.05, 6);
      expect(at(m, 1.1)).toBeCloseTo(4, 6);
      expect(m.time[m.time.length - 1]).toBeCloseTo(1.1 + 1 + 1.1, 6);
    },
  );

  behaviour(
    {
      id: 'analysis.expected-motion-blends-same-way',
      covers: 'src/domain/analysis.ts#generateExpectedMotion',
      given: 'two moves of 2 mm the same way at 4 mm/s, on a machine that accelerates at 40 mm/s²',
      expect: {
        'no-stop-between': 'the carriage carries its speed from one move into the next, so both take 1.1 s together',
      },
    },
    () => {
      const m = generateExpectedMotion(['G90', 'G1 X2 F4', 'G1 X4 F4'], 0, { accelMmPerS2: 40 });
      expect(m.time[m.time.length - 1]).toBeCloseTo(4 / 4 + 4 / 40, 6);
      expect(at(m, 0.55)).toBeCloseTo(2, 6);
    },
  );

  behaviour(
    {
      id: 'analysis.expected-motion-waits-for-arrival',
      covers: 'src/domain/analysis.ts#generateExpectedMotion',
      given:
        'a move followed by a 1 s pause and a move back, where the run record shows the carriage setting off again 1.2 s after its trajectory arrived',
      expect: {
        'pause-from-arrival': 'the expected motion holds at the target until the carriage set off, then takes its own time back',
      },
      why: {
        'pause-from-arrival':
          'the machine starts a pause only once the carriage has settled on its target, which the record shows and the G-code does not',
      },
    },
    () => {
      const m = generateExpectedMotion(['G90', 'G1 X4 F4', 'G4 P1000', 'G1 X0 F4'], 0, {
        accelMmPerS2: 40,
        setOffAt: (restS) => (restS === 0 ? 0 : restS + 1.2),
      });
      expect(at(m, 1.1 + 1.2)).toBeCloseTo(4, 6);
      expect(m.time[m.time.length - 1]).toBeCloseTo(1.1 + 1.2 + 1.1, 6);
    },
  );

  behaviour(
    {
      id: 'analysis.expected-motion-sets-off-with-record',
      covers: 'src/domain/analysis.ts#generateExpectedMotion',
      given: 'a move to 4 mm at 4 mm/s from rest, where the run record shows the carriage setting off 0.03 s after recording began',
      expect: {
        'starts-late': 'the expected motion holds at its start until 0.03 s, then takes its own time to arrive',
      },
      why: { 'starts-late': 'the machine starts the program on its own control tick, after the recording has begun' },
    },
    () => {
      const m = generateExpectedMotion(['G90', 'G1 X4 F4'], 0, {
        accelMmPerS2: 40,
        setOffAt: (_restS, dueS) => dueS + 0.03,
      });
      expect(at(m, 0.03)).toBeCloseTo(0, 9);
      expect(m.time[m.time.length - 1]).toBeCloseTo(0.03 + 1.1, 6);
    },
  );

  behaviour(
    {
      id: 'analysis.expected-motion-sets-off-early',
      covers: 'src/domain/analysis.ts#generateExpectedMotion',
      given:
        'a move, a 1 s pause and a move back, where the run record shows the carriage setting off again 0.05 s before the pause was due to end',
      expect: {
        'follows-record': 'the expected curve leaves the target early by that margin, and ends that much sooner',
      },
      why: {
        'follows-record': 'the record times the machine; a carriage settled before the expected curve put it there sets off sooner',
      },
    },
    () => {
      const m = generateExpectedMotion(['G90', 'G1 X4 F4', 'G4 P1000', 'G1 X0 F4'], 0, {
        accelMmPerS2: 40,
        setOffAt: (restS, dueS) => (restS === 0 ? 0 : dueS - 0.05),
      });
      expect(m.time[m.time.length - 1]).toBeCloseTo(1.1 + 1 - 0.05 + 1.1, 6);
    },
  );
});

describe('setOffFromRecord', () => {
  /** A record at 200 Hz from `fromS`, its commanded positions given per sample. */
  const record = (fromS: number, setpoints: number[]) =>
    setpoints.map((setpointMm, i) => ({ timeS: fromS + i * 0.005, forceN: 0, positionMm: setpointMm, setpointMm }));

  behaviour(
    {
      id: 'analysis.set-off-read-from-record',
      covers: 'src/domain/analysis.ts#setOffFromRecord',
      given: 'the record of a run on a 2400 count/mm encoder, whose commanded position rests at 0 mm and then leaves it',
      expect: {
        'set-off-time':
          'the carriage is taken to have set off at the last sample before the commanded position moved more than an encoder count from its rest',
        'before-due': 'a set-off the record shows before the step was due is taken from the record',
        'never-left': 'a rest the record never leaves is taken as left when the step was due',
      },
    },
    () => {
      const setOff = setOffFromRecord(record(0, [0, 0, 0, 0.0002, 0.002, 0.01]), 2400);
      expect(setOff(0, 0)).toBeCloseTo(0.015, 9);
      expect(setOff(0, 0.025)).toBeCloseTo(0.015, 9);
      const resting = setOffFromRecord(record(0, [4, 4, 4, 4]), 2400);
      expect(resting(0, 0.002)).toBe(0.002);
    },
  );
});

describe('interpolateExpected', () => {
  behaviour(
    {
      id: 'analysis.expected-curve-interpolates-and-clamps',
      covers: 'src/domain/analysis.ts#interpolateExpected',
      given: 'an expected curve from 0 to 10 mm over two seconds, sampled before, during, and after that span',
      expect: {
        'held-outside-span': 'samples outside the span hold the start and end positions',
        'midpoint-interpolated': 'a sample between two expected points reads the straight-line value between them',
      },
    },
    () => {
      const exp = { time: [0, 2], position: [0, 10] };
      expect(interpolateExpected(exp, [-1, 0, 1, 2, 3])).toEqual([0, 0, 5, 10, 10]);
    },
  );
});

describe('computeStressStrain', () => {
  const profile: SampleProfile = {
    maxForce: 200,
    maxVelocity: 0,
    maxDisplacement: 5,
    sampleWidth: 2,
    sampleThickness: 1,
    serial: '',
  };
  const points: TestDataPoint[] = [
    { timeS: 0, forceN: 0, positionMm: 10, setpointMm: 10 },
    { timeS: 1, forceN: 100, positionMm: 11, setpointMm: 11 },
  ];

  behaviour(
    {
      id: 'analysis.stress-strain-from-force-and-extension',
      covers: 'src/domain/analysis.ts#computeStressStrain',
      given: 'a sample 2 mm by 1 mm, with a 100 N reading after 1 mm of extension on a 10 mm gauge, and limits of 200 N and 5 mm',
      expect: {
        'stress-at-point': 'stress is 50 megapascals',
        'strain-at-point': 'strain is 10 percent',
        'stress-limit': 'the chart stress limit is 100 megapascals',
        'strain-limit': 'the chart strain limit is 50 percent',
      },
    },
    () => {
      const { data, maxStress, maxStrain } = computeStressStrain(points, profile, 10);
      // area = 2; stress at 2nd point = 100/2 = 50 MPa; strain = (11-10)/10*100 = 10%
      expect(data[1].y).toBeCloseTo(50, 5);
      expect(data[1].x).toBeCloseTo(10, 5);
      expect(maxStress).toBeCloseTo(100, 5); // 200/2
      expect(maxStrain).toBeCloseTo(50, 5); // 5/10*100
    },
  );

  behaviour(
    {
      id: 'analysis.zero-section-has-no-stress-strain',
      covers: 'src/domain/analysis.ts#computeStressStrain',
      given: 'logged force and position for a sample whose width is zero',
      expect: {
        'curve-empty': 'the stress-strain curve comes out empty',
      },
    },
    () => {
      expect(computeStressStrain(points, { ...profile, sampleWidth: 0 }, 10).data).toEqual([]);
    },
  );

  behaviour(
    {
      id: 'analysis.strain-limit-from-gauge-length',
      covers: 'src/domain/analysis.ts#computeStressStrain',
      given: 'a run on a 20 mm gauge whose logged extension starts at zero, with a 5 mm displacement limit',
      expect: {
        'strain-limit': 'the chart strain limit is the displacement limit over the gauge length, 25 percent',
      },
    },
    () => {
      const fromZero: TestDataPoint[] = [
        { timeS: 0, forceN: 0, positionMm: 0, setpointMm: 0 },
        { timeS: 1, forceN: 100, positionMm: 2, setpointMm: 2 },
      ];
      expect(computeStressStrain(fromZero, profile, 20).maxStrain).toBeCloseTo(25, 9);
    },
  );

  behaviour(
    {
      id: 'analysis.no-strain-without-gauge-length',
      covers: 'src/domain/analysis.ts#computeStressStrain',
      given: 'logged force and position for a run that recorded no gauge length',
      expect: {
        'curve-empty': 'the stress-strain curve comes out empty',
        'no-strain-limit': 'no strain limit is drawn',
      },
    },
    () => {
      const result = computeStressStrain(points, profile, undefined);
      expect(result.data).toEqual([]);
      expect(result.maxStrain).toBeUndefined();
    },
  );
});

describe('generateExpectedMotion — sine', () => {
  behaviour(
    {
      id: 'analysis.expected-wave-from-rest',
      covers: 'src/domain/analysis.ts#generateExpectedMotion',
      given: 'a program running a 5 mm, 1 Hz wave of two cycles from 10 mm, and one of minus 5 mm',
      expect: {
        'rises-from-start': 'the expected curve starts at rest at 10 mm and rises, reaching 20 mm half a cycle in',
        'full-stroke': 'it swings between 10 mm and 20 mm',
        'two-seconds': 'it lasts the two seconds of its cycles and ends back at 10 mm',
        'negative-falls': 'with a negative amplitude it falls to 0 mm instead',
      },
      why: { 'rises-from-start': 'the machine starts a wave at rest where the carriage is and sets off in the direction of the amplitude' },
    },
    () => {
      const { time, position } = generateExpectedMotion(['G90', 'G123 A5 F1 C2 W0 ; sine'], 10);
      const at = (t: number) => position[time.findIndex((x) => Math.abs(x - t) < 1e-9)];
      expect(position[0]).toBe(10);
      expect(at(0.5)).toBeCloseTo(20, 6);
      expect(Math.min(...position)).toBeCloseTo(10, 6);
      expect(Math.max(...position)).toBeCloseTo(20, 6);
      const down = generateExpectedMotion(['G123 A-5 F1 C1 W0'], 10).position;
      expect(Math.min(...down)).toBeCloseTo(0, 6);
      expect(time[time.length - 1]).toBeCloseTo(2, 9);
      expect(position[position.length - 1]).toBeCloseTo(10, 6);
    },
  );
});

describe('generateExpectedMotion — chirp', () => {
  behaviour(
    {
      id: 'analysis.expected-chirp',
      covers: 'src/domain/analysis.ts#generateExpectedMotion',
      given: 'a program running a 1 mm chirp of three cycles sweeping from 1 Hz to 2 Hz, from 0 mm',
      expect: {
        'span': 'the expected curve lasts two seconds, three cycles at the 1.5 Hz mean',
        'speeds-up': 'its second half holds more of the motion than its first, as the frequency rises',
        'ends-at-rest': 'it ends back at 0 mm',
      },
    },
    () => {
      const { time, position } = generateExpectedMotion(['G123 A1 F1 C3 W0 E2'], 0);
      expect(time[time.length - 1]).toBeCloseTo(2, 9);
      expect(position[position.length - 1]).toBeCloseTo(0, 6);
      const travel = (from: number, to: number) => {
        let sum = 0;
        for (let i = 1; i < time.length; i++) {
          if (time[i] > from && time[i] <= to) sum += Math.abs(position[i] - position[i - 1]);
        }
        return sum;
      };
      expect(travel(1, 2)).toBeGreaterThan(travel(0, 1));
    },
  );
});

describe('generateExpectedMotion — repeated blocks', () => {
  behaviour(
    {
      id: 'analysis.expected-motion-repeats',
      covers: 'src/domain/analysis.ts#generateExpectedMotion',
      given: 'a block of a 1 s dwell and moves to 10 mm and back at 5 mm/s, repeated twice, and repeated a billion times',
      expect: {
        'repeated': 'twice through, the expected motion takes ten seconds and reaches 10 mm twice',
        'bounded': 'a billion times through, it is drawn from the start with at most its fixed number of points, in well under a second',
      },
    },
    () => {
      const block = (n: number) => [`O1 REPEAT [${n}]`, 'G4 P1000', 'G1 X10 F5', 'G1 X0 F5', 'O1 ENDREPEAT'];
      const twice = generateExpectedMotion(['G90', ...block(2)], 0);
      expect(twice.time[twice.time.length - 1]).toBeCloseTo(10, 9);
      expect(twice.time.filter((_, i) => twice.position[i] === 10 && twice.position[i - 1] === 0)).toHaveLength(2);
      const t0 = performance.now();
      const long = generateExpectedMotion(['G90', ...block(1_000_000_000)], 0);
      expect(performance.now() - t0).toBeLessThan(1000);
      expect(long.time.length).toBeLessThanOrEqual(EXPECTED_MAX_POINTS + 2);
      expect(long.time[0]).toBe(0);
    },
  );
});
