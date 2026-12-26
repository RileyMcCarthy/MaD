/**
 * The name a new run is filed under is also the name of its recording on the
 * machine's SD card, and the card is shared by every data folder and browser
 * that ever ran a test on that machine.
 */
import { describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { reserveTestName, type TestNameDevice, type TestNameStore } from './reserveTestName';

/** A data folder that numbers runs from `first` up. */
function fakeStore(first: number): TestNameStore & { nextTestName: ReturnType<typeof vi.fn> } {
  let next = first;
  return {
    nextTestName: vi.fn(async (atLeast = 1) => {
      next = Math.max(next, atLeast);
      const name = String(next).padStart(6, '0');
      next += 1;
      return name;
    }),
  };
}

/** A machine whose card holds recordings under `onCard`. */
function fakeDevice(onCard: string[]): TestNameDevice & { recordingExists: ReturnType<typeof vi.fn> } {
  return { recordingExists: vi.fn(async (name: string) => onCard.includes(name)) };
}

describe('reserveTestName', () => {
  behaviour(
    {
      id: 'test-runner.run-name-skips-recordings-on-card',
      covers: 'src/ui/components/reserveTestName.ts#reserveTestName',
      given:
        "a data folder whose next run numbers are 000001 and 000002, on a machine whose SD card already holds recordings 000001 and 000002 from another folder",
      expect: {
        'next-free-number': 'the run is named 000003, the first number with no recording on the card',
      },
      why: {
        'next-free-number':
          'a recording is stored under the run name, so a reused name would overwrite another run on the card and its download would return the new data',
      },
    },
    async () => {
      const store = fakeStore(1);
      const device = fakeDevice(['000001', '000002']);
      await expect(reserveTestName(store, device)).resolves.toBe('000003');
    },
  );

  behaviour(
    {
      id: 'test-runner.run-name-found-quickly-on-a-full-card',
      covers: 'src/ui/components/reserveTestName.ts#reserveTestName',
      given:
        "a new data folder numbering from 000001, on a machine whose SD card holds recordings 000001 to 000700 from other folders",
      expect: {
        'first-free-number': 'the run is named 000701, the first number with no recording on the card',
        'few-requests': 'the card is asked about at most 25 names',
        'numbering-skips': "the folder's numbering skips to 000701, so it does not hand out the numbers on the card",
      },
      why: {
        'few-requests':
          'each question is a request to the machine, and asking about every recording one at a time held the start of a run for half a minute on a card this full',
      },
    },
    async () => {
      const store = fakeStore(1);
      const onCard = Array.from({ length: 700 }, (_, i) => String(i + 1).padStart(6, '0'));
      const device = fakeDevice(onCard);
      await expect(reserveTestName(store, device)).resolves.toBe('000701');
      expect(device.recordingExists.mock.calls.length).toBeLessThanOrEqual(25);
      expect(store.nextTestName).toHaveBeenLastCalledWith(701);
    },
  );

  behaviour(
    {
      id: 'test-runner.run-name-free-past-a-gap',
      covers: 'src/ui/components/reserveTestName.ts#reserveTestName',
      given:
        "a new data folder numbering from 000001, on a machine whose SD card holds recordings 000001 to 000900 except 000500",
      expect: {
        'free-on-card': 'the run is named a number with no recording on the card',
        'past-a-recording': 'the number before it is on the card',
      },
      why: {
        'free-on-card':
          'finding the lowest free number past a gap would mean asking about every recording, so any free number is taken; none overwrites a recording',
      },
    },
    async () => {
      const onCard = Array.from({ length: 900 }, (_, i) => String(i + 1).padStart(6, '0')).filter((n) => n !== '000500');
      const name = await reserveTestName(fakeStore(1), fakeDevice(onCard));
      expect(onCard).not.toContain(name);
      expect(onCard).toContain(String(Number(name) - 1).padStart(6, '0'));
    },
  );

  behaviour(
    {
      id: 'test-runner.run-name-kept-when-free',
      covers: 'src/ui/components/reserveTestName.ts#reserveTestName',
      given: "a data folder's next run number, with no recording under it on the machine's SD card",
      expect: {
        'name-kept': 'the run takes that number',
      },
    },
    async () => {
      const store = fakeStore(42);
      await expect(reserveTestName(store, fakeDevice([]))).resolves.toBe('000042');
      expect(store.nextTestName).toHaveBeenCalledTimes(1);
    },
  );

  behaviour(
    {
      id: 'test-runner.run-name-check-failure-stops-the-start',
      covers: 'src/ui/components/reserveTestName.ts#reserveTestName',
      given: 'a machine that cannot say whether a run number is in use on its SD card',
      expect: {
        'start-fails': 'no name is reserved, and the error reaches the caller',
      },
    },
    async () => {
      const device: TestNameDevice = {
        recordingExists: vi.fn(async () => {
          throw new Error('The machine could not say whether recording 000001 is on its SD card');
        }),
      };
      await expect(reserveTestName(fakeStore(1), device)).rejects.toThrow(/could not say/);
    },
  );
});
