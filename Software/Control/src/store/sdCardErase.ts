/**
 * Erasing the machine's SD card from the app: ask the machine to erase every
 * test run on its card, then follow its erase status until it says how the
 * erase ended. The machine erases on its own, one card operation at a time,
 * so a card holding thousands of runs takes a while; the status says how far
 * it has got.
 *
 * Kept out of useStore so the sequence can be tested without the store's
 * singletons; the store passes the real device client.
 */

import type { CommandResult } from '@/device/events';
import { UNANSWERED } from '@/device/commandResult';
import type { SdCardEraseStatus } from '@/domain';

/**
 * How an erase of the machine's SD card ended:
 * - `done`: every test run on the card is removed.
 * - `failed`: the machine stopped at a file or folder its card would not
 *   remove; the card still works, and the machine's notification names it.
 * - `refused` by the machine, which erased nothing; `reason` is its code.
 * - `unanswered`: the request, or the machine, went unanswered (or the machine
 *   restarted) before it said how the erase ended.
 * - `withheld` by the app, for the reason in `why`.
 */
export type SdCardEraseOutcome =
  | { kind: 'done'; filesRemoved: number }
  | { kind: 'failed'; filesRemoved: number }
  | { kind: 'refused'; reason?: number }
  | { kind: 'unanswered' }
  | { kind: 'withheld'; why: string };

export interface SdCardEraseClient {
  eraseSdCard(): Promise<CommandResult>;
  readSdCardEraseStatus(): Promise<SdCardEraseStatus>;
}

export interface SdCardEraseOptions {
  client: SdCardEraseClient;
  /** Called with the files removed so far, each time the machine says the erase is under way. */
  onProgress: (filesRemoved: number) => void;
  /** False once the connection the erase was started on has gone. */
  isConnected: () => boolean;
  /** Time between status reads. */
  pollMs?: number;
}

/** How often the status is read while the machine erases. */
export const SD_CARD_ERASE_POLL_MS = 500;

/**
 * Status reads in a row that may go unanswered before the erase is given up
 * on: one lost reply is the link, five (each waited on for 3 s) is a machine
 * that has stopped answering.
 */
export const SD_CARD_ERASE_STATUS_MISSES = 5;

function commandOutcome(answer: CommandResult): SdCardEraseOutcome | null {
  switch (answer.outcome) {
    case 'accepted':
      return null;
    case 'refused':
      return { kind: 'refused', reason: answer.reason };
    case 'withheld':
      return { kind: 'withheld', why: answer.why };
    case 'unanswered':
      return { kind: 'unanswered' };
  }
}

/** Start the erase and follow it to its end. */
export async function eraseSdCard(opts: SdCardEraseOptions): Promise<SdCardEraseOutcome> {
  const { client, onProgress, isConnected, pollMs = SD_CARD_ERASE_POLL_MS } = opts;
  const refused = commandOutcome(await client.eraseSdCard().catch(() => UNANSWERED));
  if (refused !== null) return refused;
  onProgress(0);
  let misses = 0;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    if (!isConnected()) return { kind: 'unanswered' };
    let status: SdCardEraseStatus;
    try {
      status = await client.readSdCardEraseStatus();
    } catch {
      misses += 1;
      if (misses >= SD_CARD_ERASE_STATUS_MISSES) return { kind: 'unanswered' };
      continue;
    }
    misses = 0;
    switch (status.state) {
      case 'erasing':
        onProgress(status.filesRemoved);
        break;
      case 'done':
        return { kind: 'done', filesRemoved: status.filesRemoved };
      case 'failed':
        return { kind: 'failed', filesRemoved: status.filesRemoved };
      case 'idle':
        // The machine has had no erase since it started: it restarted part-way.
        return { kind: 'unanswered' };
    }
  }
}
