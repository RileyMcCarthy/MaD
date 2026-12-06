import { describe, expect } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { programRecordLine } from './gcode';
import { isProgramRefusal, programRefusalReason } from './programRefusal';

/** Comments and blank lines hold no record; the repeated block holds two moves run three times. */
const PROGRAM = [
  '; pull to 2 mm, then cycle',
  'G90',
  '',
  'G1 X2 F1',
  'O100 REPEAT [3]',
  'G1 X3 F1',
  'G1 X2 F1',
  'O100 ENDREPEAT',
  'G1 X10 F1',
  'G122',
];

describe('the program line behind a machine record', () => {
  behaviour(
    {
      id: 'program-record.line-through-repeats',
      covers: 'src/domain/gcode.ts#programRecordLine',
      given:
        'a program with a comment, a blank line, and a two-move block repeated three times, and the machine naming one of its records',
      expect: {
        'repeat-maps-to-block':
          'a record inside the third repetition of the block names the line of the block it repeats',
        'after-block':
          'the first record after the block names the line after it, every repetition counted before it',
        'past-end': 'a record beyond the end of the program names no line',
      },
    },
    () => {
      // Records: G90, G1 X2, then (G1 X3, G1 X2) x3, G1 X10, G122.
      expect(programRecordLine(PROGRAM, 7)).toEqual({ line: 6, text: 'G1 X2 F1' });
      expect(programRecordLine(PROGRAM, 8)).toEqual({ line: 8, text: 'G1 X10 F1' });
      expect(programRecordLine(PROGRAM, 10)).toBeNull();
    },
  );
});

describe('telling the operator why a program was refused', () => {
  behaviour(
    {
      id: 'program-refusal.names-line',
      covers: 'src/domain/programRefusal.ts#programRefusalReason',
      given: "the machine's check naming the program's ninth line as a move outside the travel",
      expect: {
        'line-and-rule':
          'the reason gives the line number counted from 1 as the program is written, the G-code on it, and the rule it breaks',
      },
    },
    () => {
      expect(programRefusalReason({ fault: 'outside-travel', record: 8 }, PROGRAM)).toBe(
        'the machine refused its program: line 9 (G1 X10 F1) would leave the travel, 0 to Position Max.',
      );
    },
  );

  behaviour(
    {
      id: 'program-refusal.comment-left-out',
      covers: 'src/domain/programRefusal.ts#programRefusalReason',
      given: "the machine's check naming a waveform line that ends in the author's comment",
      expect: {
        'gcode-only': 'the reason quotes the G-code on the line, without the comment',
      },
    },
    () => {
      const waves = ['G90', 'G1 X5 F5', 'G123 A3 F2 C1 W0 ; sine A=3mm f=2Hz x1 cycle(s)', 'G122'];
      expect(programRefusalReason({ fault: 'waveform', record: 2 }, waves)).toBe(
        'the machine refused its program: line 3 (G123 A3 F2 C1 W0) is a waveform too fast for the machine or the sample.',
      );
    },
  );

  behaviour(
    {
      id: 'program-refusal.passed-check',
      covers: 'src/domain/programRefusal.ts#programRefusalReason',
      given: "the machine's check finding nothing wrong with the program",
      expect: { 'no-reason': 'there is no refusal to tell' },
    },
    () => {
      expect(programRefusalReason({ fault: 'none', record: 0 }, PROGRAM)).toBeNull();
    },
  );

  behaviour(
    {
      id: 'program-refusal.notice-recognised',
      covers: 'src/domain/programRefusal.ts#isProgramRefusal',
      given: 'notifications from the machine',
      expect: {
        'refusal': 'one starting "Test refused: " says the machine refused the program',
        'abort': 'one starting "Test aborted: " ends a test that ran and names no refused program',
      },
    },
    () => {
      expect(isProgramRefusal('Test refused: program record 3 is a waveform too fast for the machine or the sample')).toBe(
        true,
      );
      expect(isProgramRefusal('Test aborted: motion disabled')).toBe(false);
    },
  );
});
