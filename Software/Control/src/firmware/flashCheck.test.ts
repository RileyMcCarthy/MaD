import { describe, expect } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { imageCarriesVersion, judgeFlash } from './flashCheck';

/** An image whose code is surrounded by its version string, as a C string literal. */
function imageWith(version: string): Uint8Array {
  return new TextEncoder().encode(`\x01\x02code\0${version}\0more code\x03`);
}

const IMAGE = imageWith('0.15');

describe('flash check', () => {
  behaviour(
    {
      id: 'flash.confirmed-by-reported-version',
      covers: 'src/firmware/flashCheck.ts#judgeFlash',
      given: 'a flash onto a board on other firmware, after which the board reports firmware 0.15, a version the image sent carries',
      expect: {
        written: 'the flash is reported as written, naming the firmware the board now runs',
      },
    },
    () => {
      expect(judgeFlash(IMAGE, 305_544, 'hil-7de1132', { kind: 'reconnected', version: '0.15' })).toEqual({
        ok: true,
        message: `Wrote ${(305_544).toLocaleString()} bytes to flash. The board now runs firmware 0.15.`,
      });
    },
  );

  behaviour(
    {
      id: 'flash.not-taken-when-board-runs-other-firmware',
      covers: 'src/firmware/flashCheck.ts#judgeFlash',
      given: 'a flash of a 0.15 image after which the board reports firmware hil-7de1132',
      expect: {
        failed: "the flash is reported as failed: the new firmware did not reach the board's flash",
      },
      why: {
        failed: "the board's flash loader acknowledges nothing, so an upload that never reached the chip ends like one that did",
      },
    },
    () => {
      const verdict = judgeFlash(IMAGE, 305_544, 'hil-7de1132', { kind: 'reconnected', version: 'hil-7de1132' });
      expect(verdict.ok).toBe(false);
      expect(verdict.message).toMatch(/^The new firmware did not reach the board's flash: .* hil-7de1132/);
    },
  );

  behaviour(
    {
      id: 'flash.same-version-unproven',
      covers: 'src/firmware/flashCheck.ts#judgeFlash',
      given: 'a flash of a 0.15 image onto a board that reported firmware 0.15 before the flash and reports 0.15 afterwards',
      expect: {
        'sent-only':
          'the screen says the image was sent and the board runs 0.15, as it did before, and leaves open whether the flash was rewritten',
      },
      why: {
        'sent-only': 'an upload that never reached the chip leaves the board on the firmware it had, which here is the same version',
      },
    },
    () => {
      expect(judgeFlash(IMAGE, 305_544, '0.15', { kind: 'reconnected', version: '0.15' })).toEqual({
        ok: true,
        message: `Sent ${(305_544).toLocaleString()} bytes to the board's flash loader. The board runs firmware 0.15, the version it ran before the flash, so whether the flash was rewritten cannot be told.`,
      });
    },
  );

  behaviour(
    {
      id: 'flash.unconfirmed-without-answer',
      covers: 'src/firmware/flashCheck.ts#judgeFlash',
      given: 'a flash after which the control port does not reopen, or reopens on a board that reports no version',
      expect: {
        'not-confirmed': 'the flash is reported as failed to confirm, and never as written',
      },
    },
    () => {
      for (const after of [{ kind: 'no-connection' } as const, { kind: 'reconnected', version: null } as const]) {
        const verdict = judgeFlash(IMAGE, 305_544, 'hil-7de1132', after);
        expect(verdict.ok).toBe(false);
        expect(verdict.message).toMatch(/not confirmed/);
        expect(verdict.message).not.toMatch(/^Wrote/);
      }
    },
  );

  behaviour(
    {
      id: 'flash.nothing-to-ask',
      covers: 'src/firmware/flashCheck.ts#judgeFlash',
      given: 'a flash with no connection open before it, so none to reopen',
      expect: {
        'sent-only': 'the screen says the image was sent and asks the operator to connect to check, and never that it was written',
      },
    },
    () => {
      const verdict = judgeFlash(IMAGE, 305_544, null, { kind: 'not-asked' });
      expect(verdict.ok).toBe(true);
      expect(verdict.message).toMatch(/^Sent .* Connect on the Connect page to check/);
    },
  );

  behaviour(
    {
      id: 'flash.version-found-whole',
      covers: 'src/firmware/flashCheck.ts#imageCarriesVersion',
      given: 'an image carrying the version string 0.15',
      expect: {
        found: '0.15 is found in it',
        'string-ends-there': '0.1 is not, though the image’s 0.15 begins with it',
        'empty-never': 'an empty version is never found',
      },
    },
    () => {
      expect(imageCarriesVersion(IMAGE, '0.15')).toBe(true);
      expect(imageCarriesVersion(IMAGE, '0.1')).toBe(false);
      expect(imageCarriesVersion(IMAGE, '')).toBe(false);
    },
  );
});
