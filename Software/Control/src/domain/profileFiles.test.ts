import { describe, expect } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import {
  EMPTY_SAMPLE_PROFILE,
  motionProfileEntryToSave,
  nextSetName,
  parseMotionProfile,
  parseMotionProfileJson,
  parseMotionSetJson,
  parseSampleProfileJson,
  replaceSetAt,
  sampleProfileNameFromFile,
} from './profileFiles';
import type { MotionProfileEntry, Set as MotionSet } from './types';

const SET: MotionSet = {
  name: 'Preload',
  executions: 2,
  moves: [
    {
      moveType: 'linear',
      moveParameters: { position: 10, velocity: 5, time: 0 },
    },
  ],
};

describe('sampleProfileNameFromFile', () => {
  behaviour(
    {
      id: 'profiles.sp-filename-becomes-the-sample-name',
      covers: 'src/domain/profileFiles.ts#sampleProfileNameFromFile',
      given: 'a sample-profile file named AL-6061-01, with a lowercase or an uppercase .sp extension',
      expect: {
        'stem-is-the-name': 'the sample name is the filename without its extension',
        'uppercase-extension': 'an uppercase extension is dropped as well',
      },
    },
    () => {
      expect(sampleProfileNameFromFile('AL-6061-01.sp')).toBe('AL-6061-01');
      expect(sampleProfileNameFromFile('AL-6061-01.SP')).toBe('AL-6061-01');
    },
  );

  behaviour(
    {
      id: 'profiles.empty-sp-stem-is-imported',
      covers: 'src/domain/profileFiles.ts#sampleProfileNameFromFile',
      given: 'a sample-profile file whose name is only the .sp extension, or is empty',
      expect: {
        'default-name': 'the sample name is "imported"',
      },
    },
    () => {
      expect(sampleProfileNameFromFile('.sp')).toBe('imported');
      expect(sampleProfileNameFromFile('')).toBe('imported');
    },
  );
});

describe('parseSampleProfileJson (F3)', () => {
  behaviour(
    {
      id: 'profiles.sp-json-fills-the-editor',
      covers: 'src/domain/profileFiles.ts#parseSampleProfileJson',
      given: 'a .sp file whose JSON is a bare sample profile from the file-formats spec',
      expect: {
        'fields-loaded':
          'max force, max velocity, max displacement, width, thickness and serial load into the editor',
      },
    },
    () => {
      const profile = parseSampleProfileJson(
        JSON.stringify({
          maxForce: 10,
          maxVelocity: 50,
          maxDisplacement: 120,
          sampleWidth: 10,
          sampleThickness: 2,
          serial: 'PDMS-10A',
        }),
      );
      expect(profile).toEqual({
        maxForce: 10,
        maxVelocity: 50,
        maxDisplacement: 120,
        sampleWidth: 10,
        sampleThickness: 2,
        serial: 'PDMS-10A',
      });
    },
  );

  behaviour(
    {
      id: 'profiles.sp-entry-wrapper-uses-inner-profile',
      covers: 'src/domain/profileFiles.ts#parseSampleProfileJson',
      given: 'a .sp file that is a saved folder entry wrapping a profile object',
      expect: {
        'inner-fields-used': 'the inner profile fields load, including its serial',
      },
    },
    () => {
      const profile = parseSampleProfileJson(
        JSON.stringify({
          id: 'abc',
          name: 'from-entry',
          createdAt: '2026-01-01T00:00:00.000Z',
          profile: { ...EMPTY_SAMPLE_PROFILE, maxForce: 25, serial: 'inner' },
        }),
      );
      expect(profile.maxForce).toBe(25);
      expect(profile.serial).toBe('inner');
    },
  );

  behaviour(
    {
      id: 'profiles.sp-entry-name-fills-missing-serial',
      covers: 'src/domain/profileFiles.ts#parseSampleProfileJson',
      given: 'a wrapped sample-profile entry whose inner profile has no serial',
      expect: {
        'entry-name-as-serial': 'the entry name becomes the serial',
      },
    },
    () => {
      const profile = parseSampleProfileJson(
        JSON.stringify({
          name: 'folder-name',
          profile: { maxForce: 1, maxVelocity: 0, maxDisplacement: 0, sampleWidth: 0, sampleThickness: 0 },
        }),
      );
      expect(profile.serial).toBe('folder-name');
    },
  );

  behaviour(
    {
      id: 'profiles.partial-sp-zeros-missing-numbers',
      covers: 'src/domain/profileFiles.ts#parseSampleProfileJson',
      given: 'a .sp file that only names the serial',
      expect: {
        'opens-with-serial': 'the profile opens in the editor carrying that serial',
        'missing-numbers-zero': 'the numeric limits it leaves out come back as zero',
      },
    },
    () => {
      expect(parseSampleProfileJson('{"serial":"x"}')).toEqual({
        ...EMPTY_SAMPLE_PROFILE,
        serial: 'x',
      });
    },
  );

  behaviour(
    {
      id: 'profiles.sp-must-be-a-json-object',
      covers: 'src/domain/profileFiles.ts#parseSampleProfileJson',
      given: 'a .sp file that is not JSON, or whose JSON is a list or the bare null literal',
      expect: {
        'import-rejected': 'the import is rejected and nothing opens in the editor',
      },
    },
    () => {
      expect(() => parseSampleProfileJson('not json')).toThrow(/not JSON/);
      expect(() => parseSampleProfileJson('[]')).toThrow(/JSON object/);
      expect(() => parseSampleProfileJson('null')).toThrow(/JSON object/);
    },
  );
});

describe('parseMotionSetJson + replaceSetAt (F5)', () => {
  behaviour(
    {
      id: 'profiles.set-json-round-trips',
      covers: 'src/domain/profileFiles.ts#parseMotionSetJson',
      given: 'the JSON of a saved motion set with a name, repeat count, and moves',
      expect: {
        'set-restored': 'the name, how many times it runs, and its moves all come back',
      },
    },
    () => {
      expect(parseMotionSetJson(JSON.stringify(SET))).toEqual(SET);
    },
  );

  behaviour(
    {
      id: 'profiles.set-missing-repeats-runs-once',
      covers: 'src/domain/profileFiles.ts#parseMotionSetJson',
      given: 'a motion set JSON with no repeat count, or a repeat count of zero',
      expect: {
        'runs-once': 'the set runs once',
      },
    },
    () => {
      const parsed = parseMotionSetJson(JSON.stringify({ name: 'S', moves: [] }));
      expect(parsed.executions).toBe(1);
      expect(parseMotionSetJson(JSON.stringify({ name: 'S', executions: 0, moves: [] })).executions).toBe(
        1,
      );
    },
  );

  behaviour(
    {
      id: 'profiles.set-json-requires-name-and-moves',
      covers: 'src/domain/profileFiles.ts#parseMotionSetJson',
      given: 'motion set JSON missing a name, missing a moves list, or not JSON at all',
      expect: {
        'load-rejected': 'the load is rejected and no set is filled in',
      },
    },
    () => {
      expect(() => parseMotionSetJson('{"moves":[]}')).toThrow(/name/);
      expect(() => parseMotionSetJson('{"name":"S"}')).toThrow(/moves/);
      expect(() => parseMotionSetJson('not json')).toThrow(/not JSON/);
    },
  );

  behaviour(
    {
      id: 'profiles.load-set-replaces-only-the-target',
      covers: 'src/domain/profileFiles.ts#replaceSetAt',
      given: 'loading a set from file into the second slot of a two-set motion profile',
      expect: {
        'target-replaced': 'the second slot holds the loaded set',
        'others-unchanged': 'the other slot keeps the set it already had',
      },
    },
    () => {
      const other: MotionSet = { name: 'Hold', executions: 1, moves: [] };
      const next = { ...SET, name: 'Loaded' };
      const out = replaceSetAt([SET, other], 1, next);
      expect(out[0]).toBe(SET);
      expect(out[1]).toEqual(next);
      expect(replaceSetAt([SET, other], 1, next)[0].name).toBe('Preload');
    },
  );

  behaviour(
    {
      id: 'profiles.load-set-rejects-a-missing-slot',
      covers: 'src/domain/profileFiles.ts#replaceSetAt',
      given: 'a motion profile with one set and a load target past the end, or before the start',
      expect: {
        'load-rejected': 'the load is rejected and the profile keeps its sets',
      },
    },
    () => {
      expect(() => replaceSetAt([SET], 1, SET)).toThrow(/out of range/);
      expect(() => replaceSetAt([SET], -1, SET)).toThrow(/out of range/);
    },
  );
});

describe('parseMotionProfileJson', () => {
  const PROFILE = {
    name: 'Cyclic',
    description: 'Preload then a sine',
    sets: [
      SET,
      {
        name: 'Wave',
        executions: 3,
        moves: [{ moveType: 'math', moveParameters: { position: 0, velocity: 0, time: 0, waveform: 'sine', amplitude: 1, frequency: 0.5 } }],
      },
    ],
  };

  behaviour(
    {
      id: 'profiles.mp-json-round-trips',
      covers: 'src/domain/profileFiles.ts#parseMotionProfileJson',
      given: 'the JSON of a saved motion profile with a straight move and a sine wave',
      expect: {
        'profile-restored': 'the name, description, every set and every move with its settings come back',
      },
    },
    () => {
      expect(parseMotionProfileJson(JSON.stringify(PROFILE))).toEqual(PROFILE);
    },
  );

  behaviour(
    {
      id: 'profiles.mp-malformed-refused',
      covers: 'src/domain/profileFiles.ts#parseMotionProfileJson',
      given: 'a motion profile file that is an empty object, has a set without a moves list, or has a move of an unknown kind',
      expect: {
        'no-sets-refused': 'a file without a list of sets is refused and says the sets are missing',
        'set-without-moves-refused': 'a set without a moves list is refused and names the set',
        'unknown-move-refused': 'a move of an unknown kind is refused and names the set and move',
      },
      why: {
        'no-sets-refused': 'a profile that opens with nothing in place of its sets breaks the editor and the preview',
      },
    },
    () => {
      expect(() => parseMotionProfileJson('{}')).toThrow(/sets/);
      expect(() => parseMotionProfileJson(JSON.stringify({ name: 'A', sets: [{ name: 'S', executions: 1 }] }))).toThrow(
        /set 1.*moves/,
      );
      expect(() =>
        parseMotionProfileJson(
          JSON.stringify({ name: 'A', sets: [SET, { name: 'S', moves: [{ moveType: 'jump', moveParameters: {} }] }] }),
        ),
      ).toThrow(/set 2, move 1/);
    },
  );

  behaviour(
    {
      id: 'profiles.mp-old-format-refused',
      covers: 'src/domain/profileFiles.ts#parseMotionProfile',
      given: 'a saved motion profile with a relative move from the old format',
      expect: { 'refused-with-reason': 'it is refused, and the reason names the old-format setting it uses' },
    },
    () => {
      const old = {
        name: 'Old',
        description: '',
        sets: [{ name: 'S', executions: 1, moves: [{ moveType: 'linear', absoluteOrRelative: 'relative', moveParameters: { distance: 10, velocity: 5, time: 0 } }] }],
      };
      expect(() => parseMotionProfile(old)).toThrow(/absoluteOrRelative/);
    },
  );
});

describe('nextSetName', () => {
  behaviour(
    {
      id: 'profiles.new-set-name-unused',
      covers: 'src/domain/profileFiles.ts#nextSetName',
      given: 'a profile whose only set is "Set 2", left after "Set 1" was deleted',
      expect: { 'unused-name': 'a set added next is named "Set 3", a name no set in the profile has' },
      why: { 'unused-name': 'sets are saved under their names, so two sets of one name would overwrite each other' },
    },
    () => {
      const only: MotionSet = { name: 'Set 2', executions: 1, moves: [] };
      expect(nextSetName([only])).toBe('Set 3');
      expect(nextSetName([])).toBe('Set 1');
      expect(nextSetName([{ ...only, name: 'Set 1' }])).toBe('Set 2');
    },
  );
});

describe('motionProfileEntryToSave', () => {
  const saved: MotionProfileEntry = {
    id: 'kept-id',
    name: 'Cyclic',
    description: 'old words',
    createdAt: '2026-01-01T00:00:00.000Z',
    profile: { name: 'Cyclic', description: 'old words', sets: [] },
  };

  behaviour(
    {
      id: 'profiles.resave-keeps-identity',
      covers: 'src/domain/profileFiles.ts#motionProfileEntryToSave',
      given: 'a saved motion profile opened, its description edited, and saved again under the same name',
      expect: {
        'same-id': 'the saved profile keeps the identity it had, so deleting the profile on screen deletes that file',
        'same-created': 'it keeps the time it was first created',
        'new-content': 'the file holds the edited description',
      },
    },
    () => {
      const entry = motionProfileEntryToSave(
        { name: 'Cyclic', description: 'new words', sets: [] },
        [saved],
        'fresh-id',
        '2026-11-12T00:00:00.000Z',
      );
      expect(entry.id).toBe('kept-id');
      expect(entry.createdAt).toBe('2026-01-01T00:00:00.000Z');
      expect(entry.description).toBe('new words');
      expect(entry.profile.description).toBe('new words');
    },
  );

  behaviour(
    {
      id: 'profiles.new-name-new-identity',
      covers: 'src/domain/profileFiles.ts#motionProfileEntryToSave',
      given: 'a motion profile saved under a name no saved profile has',
      expect: { 'fresh-id': 'it is saved as a new profile, with a new identity and the time of saving' },
    },
    () => {
      const entry = motionProfileEntryToSave(
        { name: 'Other', description: '', sets: [] },
        [saved],
        'fresh-id',
        '2026-11-12T00:00:00.000Z',
      );
      expect(entry.id).toBe('fresh-id');
      expect(entry.createdAt).toBe('2026-11-12T00:00:00.000Z');
    },
  );
});
