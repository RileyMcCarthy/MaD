import { describe, expect } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import {
  decodeBinarySampleDataToCSV,
  interpolateAtUs,
  motionStartTimeUs,
  parseTestCSV,
} from './sample';
import { encodeStoredSample, STOREDSAMPLE_WIRE_SIZE } from '@/protocol/generated/protoemb';

describe('decodeBinarySampleDataToCSV', () => {
  behaviour(
    {
      id: 'sample.binary-decodes-to-raw-csv',
      covers: 'src/domain/sample.ts#decodeBinarySampleDataToCSV',
      given: 'two stored samples, one at 1.5 N and 10.25 mm, one at -2 N and 11 mm',
      expect: {
        'header-row': 'the CSV opens with a header naming the time, force, position and setpoint columns',
        'scaled-rows':
          'each sample decodes to a CSV row in microseconds, millinewtons and nanometres: force scaled by a thousand, position and setpoint by a million',
      },
    },
    () => {
      const a = encodeStoredSample({ force: 1.5, position: 10.25, time: 1000, setpoint: 10 });
      const b = encodeStoredSample({ force: -2.0, position: 11.0, time: 2000, setpoint: 11 });
      const buf = new Uint8Array(STOREDSAMPLE_WIRE_SIZE * 2);
      buf.set(a, 0);
      buf.set(b, STOREDSAMPLE_WIRE_SIZE);

      const csv = decodeBinarySampleDataToCSV(buf);
      const lines = csv.trim().split('\n');
      expect(lines[0]).toBe('time_us,force_mN,position_nm,setpoint_nm');
      // row 1: time 1000, force 1.5 N → 1500 mN, position 10.25 mm → 10,250,000 nm
      expect(lines[1]).toBe('1000,1500,10250000,10000000');
      expect(lines[2]).toBe('2000,-2000,11000000,11000000');
    },
  );

  behaviour(
    {
      id: 'sample.beyond-wire-range-recorded-at-its-end',
      covers: 'src/domain/sample.ts#decodeBinarySampleDataToCSV',
      given: 'a recorded sample at -1,000,235 N and -1,001 mm, past the range a recording can carry',
      expect: {
        'held-at-limit': 'the CSV row reads -1,000,000 N and -1,000 mm, the ends of the range it passed',
      },
      why: {
        'held-at-limit': 'a value past the range would otherwise be recorded as a reading from the far end of the scale',
      },
    },
    () => {
      const row = decodeBinarySampleDataToCSV(
        encodeStoredSample({ force: -1_000_235, position: -1001, time: 0, setpoint: 0 }),
      )
        .trim()
        .split('\n')[1];
      const [, forceMN, positionNM] = row.split(',').map(Number);
      expect(forceMN).toBe(-1_000_000_000);
      expect(positionNM).toBe(-1_000_000_000);
    },
  );

  behaviour(
    {
      id: 'sample.large-values-recorded-true',
      covers: 'src/domain/sample.ts#decodeBinarySampleDataToCSV',
      given: 'a recorded sample at 5,000 N and 750 mm, with its setpoint at -400 mm',
      expect: {
        'force-true': 'the CSV row reads 5,000 N to the millinewton',
        'positions-true': 'the CSV row reads the position and setpoint to the nanometre',
      },
      why: {
        'force-true': 'a load cell well past 100 N, or a gantry with long travel, records what it measured',
      },
    },
    () => {
      const row = decodeBinarySampleDataToCSV(
        encodeStoredSample({ force: 5000, position: 750.000001, time: 0, setpoint: -400.000123 }),
      )
        .trim()
        .split('\n')[1];
      const [, forceMN, positionNM, setpointNM] = row.split(',').map(Number);
      expect(forceMN).toBe(5_000_000);
      expect(positionNM).toBe(750_000_001);
      expect(setpointNM).toBe(-400_000_123);
    },
  );

  behaviour(
    {
      id: 'sample.time-counts-on-past-the-machine-clock-rollover',
      covers: 'src/domain/sample.ts#decodeBinarySampleDataToCSV',
      given:
        'a recording that runs past 4294.97 seconds, where the machine\'s microsecond clock rolls over to zero',
      expect: {
        'time-keeps-rising': 'the time column keeps rising through the rollover, one row after another',
        'spacing-kept':
          'each row after the rollover sits as far after the row before it as the machine recorded',
      },
      why: {
        'time-keeps-rising':
          'the machine stamps each sample with a 32-bit microsecond count from the start of the test',
      },
    },
    () => {
      const times = [4294966296, 4294967000, 704, 1704];
      const buf = new Uint8Array(STOREDSAMPLE_WIRE_SIZE * times.length);
      times.forEach((time, i) => {
        buf.set(encodeStoredSample({ force: 0, position: 0, time, setpoint: 0 }), i * STOREDSAMPLE_WIRE_SIZE);
      });

      const rows = decodeBinarySampleDataToCSV(buf).trim().split('\n').slice(1);
      const csvTimes = rows.map((row) => Number(row.split(',')[0]));
      expect(csvTimes).toEqual([4294966296, 4294967000, 4294968000, 4294969000]);
      for (let i = 1; i < csvTimes.length; i++) expect(csvTimes[i]).toBeGreaterThan(csvTimes[i - 1]);
    },
  );
});

describe('parseTestCSV', () => {
  behaviour(
    {
      id: 'sample.csv-parses-to-engineering-units',
      covers: 'src/domain/sample.ts#parseTestCSV',
      given: 'a CSV row of 1000000 microseconds, 1500 millinewtons, and 10250000 nanometres',
      expect: {
        'one-reading': 'exactly one reading comes back',
        'engineering-units': 'the reading is 1 s, 1.5 N, and 10.25 mm',
      },
    },
    () => {
      const csv = 'time_us,force_mN,position_nm,setpoint_nm\n1000000,1500,10250000,10000000\n';
      const pts = parseTestCSV(csv);
      expect(pts).toHaveLength(1);
      expect(pts[0].timeS).toBeCloseTo(1, 6);
      expect(pts[0].forceN).toBeCloseTo(1.5, 6);
      expect(pts[0].positionMm).toBeCloseTo(10.25, 6);
      expect(pts[0].setpointMm).toBeCloseTo(10, 6);
    },
  );

  behaviour(
    {
      id: 'sample.csv-skips-malformed-rows',
      covers: 'src/domain/sample.ts#parseTestCSV',
      given: 'a CSV with a header, a malformed row, and one valid row',
      expect: { 'only-valid-row': 'parsing returns only the valid row' },
    },
    () => {
      const csv = 'time_us,force_mN,position_nm,setpoint_nm\nbad,row\n0,0,0,0\n';
      expect(parseTestCSV(csv)).toHaveLength(1);
    },
  );
});

describe('interpolateAtUs', () => {
  const t = [0, 100_000, 200_000];
  const x = [0, 1000, 2000];

  behaviour(
    {
      id: 'sample.interpolate-at-recorded-time',
      covers: 'src/domain/sample.ts#interpolateAtUs',
      given: 'a recorded series and a timestamp that matches a sample exactly',
      expect: { 'sample-value': 'the interpolated result is that sample\'s own value' },
    },
    () => {
      expect(interpolateAtUs(t, x, 100_000)).toBe(1000);
    },
  );

  behaviour(
    {
      id: 'sample.interpolate-between-samples',
      covers: 'src/domain/sample.ts#interpolateAtUs',
      given: 'a recorded series and timestamps halfway between samples',
      expect: {
        'halfway-value': 'the interpolated result is halfway between the two neighbouring sample values',
      },
    },
    () => {
      expect(interpolateAtUs(t, x, 50_000)).toBe(500);
      expect(interpolateAtUs(t, x, 150_000)).toBe(1500);
    },
  );

  behaviour(
    {
      id: 'sample.interpolate-outside-span',
      covers: 'src/domain/sample.ts#interpolateAtUs',
      given: 'a timestamp before the first sample, after the last, or an empty series',
      expect: { 'no-value': 'no interpolated value is produced' },
    },
    () => {
      expect(interpolateAtUs(t, x, -1)).toBeUndefined();
      expect(interpolateAtUs(t, x, 200_001)).toBeUndefined();
      expect(interpolateAtUs([], [], 0)).toBeUndefined();
    },
  );
});

describe('motionStartTimeUs', () => {
  behaviour(
    {
      id: 'sample.motion-starts-at-first-move',
      covers: 'src/domain/sample.ts#motionStartTimeUs',
      given: 'a position series that stays put for two samples then moves well past the threshold',
      expect: {
        'first-sample-past-threshold':
          'motion start is reported at the time of the first sample past the threshold',
      },
    },
    () => {
      const t = [1_000_000, 1_010_000, 1_020_000, 1_030_000];
      const p = [100, 100, 200, 400];
      expect(motionStartTimeUs(t, p, 80)).toBe(1_020_000);
    },
  );

  behaviour(
    {
      id: 'sample.motion-start-when-still',
      covers: 'src/domain/sample.ts#motionStartTimeUs',
      given: 'a position series that never leaves the opening position',
      expect: { 'no-start-time': 'no motion-start time is reported' },
    },
    () => {
      expect(motionStartTimeUs([0, 100], [10, 10], 80)).toBeUndefined();
    },
  );
});
