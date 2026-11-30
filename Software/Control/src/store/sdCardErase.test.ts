/**
 * Following an erase of the machine's SD card: the request, then the erase
 * status read until the machine says how it ended. The device client is a
 * stand-in that answers from a script.
 */
import { describe, expect } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { NACK_REASON } from '@/protocol/generated/protoemb';
import type { CommandResult } from '@/device/events';
import type { SdCardEraseStatus } from '@/domain';
import { eraseSdCard, SD_CARD_ERASE_STATUS_MISSES } from './sdCardErase';

/** A client that answers the request with `answer`, then each status read with the next of `statuses` (null: no answer). */
function client(answer: CommandResult, statuses: Array<SdCardEraseStatus | null>) {
  const calls = { erase: 0, reads: 0 };
  return {
    calls,
    eraseSdCard: async () => {
      calls.erase += 1;
      return answer;
    },
    readSdCardEraseStatus: async () => {
      calls.reads += 1;
      const next = statuses.shift();
      if (next === undefined || next === null) throw new Error('no answer');
      return next;
    },
  };
}

const follow = (c: ReturnType<typeof client>, progress: number[] = [], connected = () => true) =>
  eraseSdCard({ client: c, onProgress: (n) => progress.push(n), isConnected: connected, pollMs: 0 });

describe('following an erase of the SD card', () => {
  behaviour(
    {
      id: 'erase.followed-to-done',
      covers: 'src/store/sdCardErase.ts#eraseSdCard',
      given: 'an erase the machine starts, reports under way twice, then done with 12 files removed',
      expect: {
        'progress-reported': 'each count of files removed is passed on while it runs, starting from none',
        'done-with-count': 'it ends done, with the 12 files',
      },
    },
    async () => {
      const progress: number[] = [];
      const c = client({ outcome: 'accepted' }, [
        { state: 'erasing', filesRemoved: 3 },
        { state: 'erasing', filesRemoved: 9 },
        { state: 'done', filesRemoved: 12 },
      ]);
      expect(await follow(c, progress)).toEqual({ kind: 'done', filesRemoved: 12 });
      expect(progress).toEqual([0, 3, 9]);
    },
  );

  behaviour(
    {
      id: 'erase.failure-ends-failed',
      covers: 'src/store/sdCardErase.ts#eraseSdCard',
      given: 'an erase the machine stops at a file its card would not remove, after 4 files',
      expect: { 'failed-with-count': 'it ends failed, with the 4 files removed' },
    },
    async () => {
      const c = client({ outcome: 'accepted' }, [{ state: 'failed', filesRemoved: 4 }]);
      expect(await follow(c)).toEqual({ kind: 'failed', filesRemoved: 4 });
    },
  );

  behaviour(
    {
      id: 'erase.refusal-not-followed',
      covers: 'src/store/sdCardErase.ts#eraseSdCard',
      given: 'an erase the machine refuses because motion is on',
      expect: {
        'refused-with-reason': "it ends refused, with the machine's reason",
        'status-not-read': 'the erase status is never read',
      },
    },
    async () => {
      const c = client({ outcome: 'refused', reason: NACK_REASON.MOTION_ENABLED }, []);
      expect(await follow(c)).toEqual({ kind: 'refused', reason: NACK_REASON.MOTION_ENABLED });
      expect(c.calls.reads).toBe(0);
    },
  );

  behaviour(
    {
      id: 'erase.lost-replies-tolerated',
      covers: 'src/store/sdCardErase.ts#eraseSdCard',
      given: 'an erase whose status reads go unanswered a few times in a row, fewer than the limit, before it reads done',
      expect: { 'done-despite-gaps': 'it carries on reading and ends done' },
    },
    async () => {
      const gaps = Array<null>(SD_CARD_ERASE_STATUS_MISSES - 1).fill(null);
      const c = client({ outcome: 'accepted' }, [...gaps, { state: 'done', filesRemoved: 2 }]);
      expect(await follow(c)).toEqual({ kind: 'done', filesRemoved: 2 });
    },
  );

  behaviour(
    {
      id: 'erase.silent-machine-unanswered',
      covers: 'src/store/sdCardErase.ts#eraseSdCard',
      given: 'an erase the machine starts, then stops answering its status reads',
      expect: { unanswered: 'it ends unanswered after the limit of unanswered reads in a row' },
    },
    async () => {
      const c = client({ outcome: 'accepted' }, []);
      expect(await follow(c)).toEqual({ kind: 'unanswered' });
      expect(c.calls.reads).toBe(SD_CARD_ERASE_STATUS_MISSES);
    },
  );

  behaviour(
    {
      id: 'erase.restart-unanswered',
      covers: 'src/store/sdCardErase.ts#eraseSdCard',
      given: 'an erase the machine starts, then reports no erase since it started, as after a restart',
      expect: { unanswered: 'it ends unanswered, the outcome unknown' },
    },
    async () => {
      const c = client({ outcome: 'accepted' }, [{ state: 'idle', filesRemoved: 0 }]);
      expect(await follow(c)).toEqual({ kind: 'unanswered' });
    },
  );

  behaviour(
    {
      id: 'erase.disconnect-unanswered',
      covers: 'src/store/sdCardErase.ts#eraseSdCard',
      given: 'an erase the machine starts, with the connection then lost',
      expect: {
        unanswered: 'it ends unanswered',
        'status-not-read': 'no status read is sent over the lost connection',
      },
    },
    async () => {
      const c = client({ outcome: 'accepted' }, [{ state: 'done', filesRemoved: 1 }]);
      expect(await follow(c, [], () => false)).toEqual({ kind: 'unanswered' });
      expect(c.calls.reads).toBe(0);
    },
  );
});
