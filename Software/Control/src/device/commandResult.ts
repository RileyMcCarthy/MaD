/**
 * Reading a command's result (events.ts, CommandResult) for the operator.
 *
 * A refusal and a missing answer mean different things at the machine: a
 * refused command did nothing, an unanswered one may or may not have been
 * carried out. What the operator is told keeps them apart.
 */

import type { CommandResult } from './events';

export const ACCEPTED: CommandResult = { outcome: 'accepted' };
export const UNANSWERED: CommandResult = { outcome: 'unanswered' };

/** The machine took the command. */
export function accepted(result: CommandResult): boolean {
  return result.outcome === 'accepted';
}

/**
 * What to tell the operator about `action` (e.g. `Home`) when the machine did
 * not take it, or null when there is nothing to say: it was accepted, or the
 * app withheld it for a reason already on screen (a stop, the firmware
 * banner, an invalid move).
 */
export function commandFailureMessage(action: string, result: CommandResult): string | null {
  switch (result.outcome) {
    case 'refused':
      return `${action} was rejected by the machine.`;
    case 'unanswered':
      return `${action} got no answer from the machine.`;
    case 'accepted':
    case 'withheld':
      return null;
  }
}
