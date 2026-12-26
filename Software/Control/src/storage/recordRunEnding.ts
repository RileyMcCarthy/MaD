import { NotificationType } from '@/domain';
import type { RunEnding } from '@/domain/runTracking';
import type { DataStore } from '@/storage/DataStore';

export type Notify = (type: NotificationType, message: string) => void;

/**
 * Record how the machine ended `testName`: `completed` with the time it
 * finished, or `error` with the machine's reason, which History shows under
 * the badge. When the run has no record in the data folder (its file was
 * moved or deleted) nothing can be saved, and the operator is warned once, by
 * name, instead of the ending vanishing.
 *
 * Resolves whether the ending was saved.
 */
export async function recordRunEnding(
  store: Pick<DataStore, 'updateTestRun'>,
  testName: string,
  ending: RunEnding,
  notify: Notify,
  now: () => Date = () => new Date(),
): Promise<boolean> {
  const saved = await store.updateTestRun(
    testName,
    ending.status === 'completed'
      ? { status: 'completed', completedAt: now().toISOString() }
      : { status: 'error', errorMessage: ending.reason },
  );
  if (!saved) {
    notify(
      NotificationType.WARN,
      `Test ${testName} ended, but its run record is missing from the data folder, so how it ended was not saved.`,
    );
  }
  return saved;
}
