import { describe, expect } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { refLinesOffData } from './refLineNotes';

describe('limit lines the data never reaches', () => {
  behaviour(
    {
      id: 'chart.limit-beyond-data-noted',
      covers: 'src/ui/components/refLineNotes.ts#refLinesOffData',
      given: "a force chart whose data runs from -1.2 N to -0.9 N, with a Max Force of 500 N and a Min Force of -5 N",
      expect: {
        'above-noted': 'the 500 N limit is listed as above the data, with its value and unit',
        'below-noted': 'the -5 N limit is listed as below the data',
      },
      why: {
        'above-noted': 'the chart fits its axis to the data, so a limit outside it is not drawn and would otherwise go unmentioned',
      },
    },
    () => {
      const notes = refLinesOffData(
        [
          { value: 500, label: 'Max Force', color: 'red' },
          { value: -5, label: 'Min Force', color: 'red' },
        ],
        [[-1.161, -0.9, -1.2]],
        'Force (N)',
      );
      expect(notes).toEqual(['Max Force 500 N: above the data', 'Min Force -5 N: below the data']);
    },
  );

  behaviour(
    {
      id: 'chart.limit-inside-data-not-noted',
      covers: 'src/ui/components/refLineNotes.ts#refLinesOffData',
      given: 'a limit inside the range the data covers',
      expect: { 'not-noted': 'nothing is listed, since the chart draws the line' },
    },
    () => {
      expect(refLinesOffData([{ value: 5, label: 'Max Displacement', color: 'o' }], [[0, 10]], 'Sample extension (mm)')).toEqual([]);
    },
  );
});
