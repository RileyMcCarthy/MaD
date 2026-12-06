/**
 * What the operator is told when the machine refuses a test program.
 *
 * Before a test moves, the machine reads its whole program once and judges
 * every record by the rules it runs moves by. A record that breaks one ends
 * the start: the machine says "Test refused: program record <n> <why>", and
 * keeps the record and the rule, which the app reads (program_check). The app
 * knows the program it sent, so it names the line of G-code that record came
 * from.
 */

import { programRecordLine } from './gcode';
import type { ProgramCheck } from './types';

const REFUSED = /^Test refused: /;

/** Whether the machine's notification `message` says it refused the test's program. */
export function isProgramRefusal(message: string): boolean {
  return REFUSED.test(message.trim());
}

const WHY: Record<Exclude<ProgramCheck['fault'], 'none'>, string> = {
  'no-speed': 'moves at speed 0 (a move needs a speed above 0, and Home, G28, needs Restricted Velocity above 0)',
  'outside-travel': 'would leave the travel, 0 to Position Max',
  waveform: 'is a waveform too fast for the machine or the sample',
  'waveform-shape': 'is a waveform of a shape this firmware does not know',
};

/**
 * Why the machine refused the program `gcode`, by the line its check names
 * (1 for the first line of the program as written) and the G-code on it, or
 * null when the check names no rule.
 */
export function programRefusalReason(check: ProgramCheck, gcode: readonly string[]): string | null {
  if (check.fault === 'none') return null;
  const source = programRecordLine(gcode, check.record);
  // The G-code on the line, without the author's comment.
  const where = source === null ? `record ${check.record}` : `line ${source.line + 1} (${source.text.split(';')[0].trim()})`;
  return `the machine refused its program: ${where} ${WHY[check.fault]}.`;
}
