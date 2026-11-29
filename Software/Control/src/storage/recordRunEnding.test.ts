/**
 * Recording how the machine ended a test run: a run whose record is missing
 * must warn the operator by name instead of dropping the ending silently
 * (issue #171).
 */
import { describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { NotificationType } from '@/domain';
import { recordRunEnding } from './recordRunEnding';

const NOW = new Date('2026-10-17T12:00:00.000Z');

describe('recordRunEnding', () => {
  behaviour(
    {
      id: 'test-runner.completion-without-record-warns',
      covers: 'src/storage/recordRunEnding.ts#recordRunEnding',
      given: 'the firmware finishes a test whose run record is missing from the data folder',
      expect: {
        'operator-warned-once': 'the operator is warned once, with a warning that names the test',
        'reports-not-saved': 'the handler reports that the completion was not saved',
      },
    },
    async () => {
      const updateTestRun = vi.fn(async () => false);
      const notify = vi.fn();

      const saved = await recordRunEnding({ updateTestRun }, '000042', { status: 'completed' }, notify, () => NOW);

      expect(notify).toHaveBeenCalledTimes(1);
      expect(notify.mock.calls[0]?.[0]).toBe(NotificationType.WARN);
      expect(String(notify.mock.calls[0]?.[1])).toContain('000042');
      expect(saved).toBe(false);
    },
  );

  behaviour(
    {
      id: 'test-runner.completion-saved',
      covers: 'src/storage/recordRunEnding.ts#recordRunEnding',
      given: 'the firmware finishes a test whose run record exists',
      expect: {
        'marked-completed': 'the run is marked completed with the time it finished',
        'no-warning': 'the operator is not warned',
      },
    },
    async () => {
      const updateTestRun = vi.fn(async () => true);
      const notify = vi.fn();

      const saved = await recordRunEnding({ updateTestRun }, '000043', { status: 'completed' }, notify, () => NOW);

      expect(updateTestRun).toHaveBeenCalledWith('000043', {
        status: 'completed',
        completedAt: NOW.toISOString(),
      });
      expect(saved).toBe(true);
      expect(notify).not.toHaveBeenCalled();
    },
  );

  behaviour(
    {
      id: 'test-runner.early-end-saved',
      covers: 'src/storage/recordRunEnding.ts#recordRunEnding',
      given: 'the firmware ends a test early, with a reason, and the run record exists',
      expect: {
        'marked-error': "the run is marked error, with the machine's reason to show under its badge",
        'no-warning': 'the operator is not warned',
      },
    },
    async () => {
      const updateTestRun = vi.fn(async () => true);
      const notify = vi.fn();

      const saved = await recordRunEnding(
        { updateTestRun },
        '000044',
        { status: 'error', reason: 'Test aborted: motion disabled' },
        notify,
        () => NOW,
      );

      expect(updateTestRun).toHaveBeenCalledWith('000044', {
        status: 'error',
        errorMessage: 'Test aborted: motion disabled',
      });
      expect(saved).toBe(true);
      expect(notify).not.toHaveBeenCalled();
    },
  );
});
