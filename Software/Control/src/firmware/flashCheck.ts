/**
 * Whether a flash took, judged from what the board says once the app is back
 * on its control port.
 *
 * The board's flash loader acknowledges nothing, so an upload whose bytes
 * never reached the chip (an adapter come off J1 takes them without error)
 * ends just as one that did. What proves the flash is the firmware the board
 * runs afterwards: every image carries its version string (ci.yml checks the
 * release builds for it), so the version the board reports must be one that
 * the image sent carries. A board that ran that version before the flash as
 * well gives no proof either way.
 */

/** What the board said after the flash. */
export type AfterFlash =
  /** No session was open before the flash, so none was reopened to ask. */
  | { kind: 'not-asked' }
  /** The control port did not reopen. */
  | { kind: 'no-connection' }
  /** The control port reopened; the version the board reported, or null for none. */
  | { kind: 'reconnected'; version: string | null };

export interface FlashVerdict {
  /** True only when the board is known to run the image, or there was nothing to ask. */
  ok: boolean;
  message: string;
}

/** Whether `image` carries `version` as a NUL-terminated string. */
export function imageCarriesVersion(image: Uint8Array, version: string): boolean {
  if (version.length === 0) return false;
  const needle = new TextEncoder().encode(`${version}\0`);
  const last = image.length - needle.length;
  for (let i = image.indexOf(needle[0]); i >= 0 && i <= last; i = image.indexOf(needle[0], i + 1)) {
    if (needle.every((b, j) => image[i + j] === b)) return true;
  }
  return false;
}

/**
 * The flash's outcome for the screen. `image` is the firmware file that was
 * sent, `imageBytes` what went out to the loader (the file and its boot stub),
 * `before` the firmware version the board reported before the flash (null for
 * none).
 */
export function judgeFlash(
  image: Uint8Array,
  imageBytes: number,
  before: string | null,
  after: AfterFlash,
): FlashVerdict {
  const sent = `Sent ${imageBytes.toLocaleString()} bytes to the board's flash loader`;
  switch (after.kind) {
    case 'not-asked':
      return {
        ok: true,
        message: `${sent}. Connect on the Connect page to check which firmware the board now runs.`,
      };
    case 'no-connection':
      return {
        ok: false,
        message: `${sent}, but the control port did not reopen afterwards, so the new firmware is not confirmed. Reconnect on the Connect page and check the Installed version.`,
      };
    case 'reconnected':
      if (after.version === null) {
        return {
          ok: false,
          message: `${sent}, but afterwards the board did not report its firmware version, so the new firmware is not confirmed.`,
        };
      }
      if (!imageCarriesVersion(image, after.version)) {
        return {
          ok: false,
          message: `The new firmware did not reach the board's flash: afterwards the board reports firmware ${after.version}, which is not the image that was sent. Flash it again.`,
        };
      }
      return after.version === before
        ? {
            ok: true,
            message: `${sent}. The board runs firmware ${after.version}, the version it ran before the flash, so whether the flash was rewritten cannot be told.`,
          }
        : {
            ok: true,
            message: `Wrote ${imageBytes.toLocaleString()} bytes to flash. The board now runs firmware ${after.version}.`,
          };
  }
}
