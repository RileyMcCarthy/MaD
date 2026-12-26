import { describe, expect } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { decodeSampleProfile } from '@/protocol/generated/protoemb';
import {
  SampleProfileRangeError,
  sampleProfileRangeProblem,
  validateAndEncodeSampleProfile,
} from './sampleProfileRange';
import type { SampleProfile } from './types';

const profile = (over: Partial<SampleProfile>): SampleProfile => ({
  maxForce: 50,
  maxVelocity: 5,
  maxDisplacement: 10,
  sampleWidth: 12,
  sampleThickness: 3,
  serial: 'S1',
  ...over,
});

describe('sample profile range', () => {
  behaviour(
    {
      id: 'sample-profile.fractional-limits-reach-machine',
      covers: 'src/domain/sampleProfileRange.ts#validateAndEncodeSampleProfile',
      given:
        'a sample profile with a 2.6 mm displacement limit, a 0.4 mm/s speed limit, and a sample 12.5 mm wide and 1.25 mm thick',
      expect: {
        'fractions-kept': 'the machine is sent every one of those values to the micrometre, fractions included',
      },
    },
    () => {
      const sent = decodeSampleProfile(
        validateAndEncodeSampleProfile(
          profile({ maxDisplacement: 2.6, maxVelocity: 0.4, sampleWidth: 12.5, sampleThickness: 1.25 }),
        ),
      );
      expect(sent.maxDisplacement).toBeCloseTo(2.6, 6);
      expect(sent.maxVelocity).toBeCloseTo(0.4, 6);
      expect(sent.sampleWidth).toBeCloseTo(12.5, 6);
      expect(sent.sampleThickness).toBeCloseTo(1.25, 6);
    },
  );

  behaviour(
    {
      id: 'sample-profile.limits-beyond-machine-range-refused',
      covers: 'src/domain/sampleProfileRange.ts#sampleProfileRangeProblem',
      given:
        'a sample profile whose displacement limit is 4295 mm, then one whose force limit is 4,294,968 N, the first values past what the machine can hold',
      expect: {
        'refused-naming-field': 'each is refused with a sentence naming the field and the most it can be',
        'not-sent': 'neither is encoded for the machine',
      },
      why: {
        'not-sent': 'a value past the range would reach the machine as a small number and stop the test at once',
      },
    },
    () => {
      expect(sampleProfileRangeProblem(profile({ maxDisplacement: 4295 }))).toBe(
        'Max displacement of 4295 mm is more than the machine can hold (at most 4294.967 mm).',
      );
      expect(sampleProfileRangeProblem(profile({ maxForce: 4_294_968 }))).toBe(
        'Max force of 4294968 N is more than the machine can hold (at most 4294967.295 N).',
      );
      expect(() => validateAndEncodeSampleProfile(profile({ maxDisplacement: 4295 }))).toThrow(SampleProfileRangeError);
      expect(() => validateAndEncodeSampleProfile(profile({ maxForce: 4_294_968 }))).toThrow(SampleProfileRangeError);
    },
  );

  behaviour(
    {
      id: 'sample-profile.largest-limits-accepted',
      covers: 'src/domain/sampleProfileRange.ts#sampleProfileRangeProblem',
      given: 'a sample profile at the most each field can hold: 4294.967 mm of displacement and 4,294,967 N of force',
      expect: {
        'accepted': 'it is accepted and reaches the machine unchanged',
      },
    },
    () => {
      const largest = profile({ maxDisplacement: 4294.967, maxForce: 4_294_967 });
      expect(sampleProfileRangeProblem(largest)).toBeNull();
      const sent = decodeSampleProfile(validateAndEncodeSampleProfile(largest));
      expect(sent.maxDisplacement).toBeCloseTo(4294.967, 6);
      expect(sent.maxForce).toBe(4_294_967);
    },
  );

  behaviour(
    {
      id: 'sample-profile.negative-limit-refused',
      covers: 'src/domain/sampleProfileRange.ts#sampleProfileRangeProblem',
      given: 'a sample profile whose force limit is -5 N',
      expect: {
        'refused': 'it is refused with a sentence saying the force limit cannot be negative',
      },
    },
    () => {
      expect(sampleProfileRangeProblem(profile({ maxForce: -5 }))).toBe('Max force cannot be negative.');
    },
  );
});
