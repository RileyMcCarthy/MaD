/* global console */
/**
 * A set-up jog for the HIL UI modules (ui-workflows.mjs, extras-ui.mjs): a
 * jog on Control that a scenario needs only to put the axis somewhere, not to
 * judge.
 *
 * On this bench the bare motor has latched SERVO_STALL part-way through
 * ordinary moves (2026-11-13: jogs at 5 mm/s stopped 0.15 and 0.87 of 1 mm,
 * 0.23 and 1.36 of 2 mm, 3.09 of 5 mm; a test move at 2 mm/s once; the
 * machine reports faulted SERVO_STALL and turns motion off). That is not what these modules
 * judge, so a set-up jog that latches one says so (the note is kept with the
 * verdicts that follow), clears it the way the app offers ('Clear stall
 * (disable motion)', domain/motionControl.ts), enables motion again and jogs
 * the rest of the way again (twice at most). Any other failure, or a third
 * stall, throws.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { press, enableMotion, DEVICE_WAIT_MS } from '../fixtures.mjs';
import { BenchFault } from './verdicts.mjs';

const BEHAVIOURS = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'behaviours.json'), 'utf8'));
/** A behaviour's expected text (e2e/hil/behaviours.json). */
export const expectedOf = (id) => BEHAVIOURS.find((b) => b.id === id)?.expected ?? '(see behaviours.json)';

const f3 = (n) => (Number.isFinite(n) ? n.toFixed(3) : String(n));

/**
 * A set-up move the bench could not make because SERVO_STALL kept latching:
 * the behaviours that need it are BLOCKED on the bench's axis, not judged.
 */
export class BenchStallError extends BenchFault {
  constructor(what, notes) {
    super(`${what}; ${notes.join('; ')}`);
    this.name = 'BenchStallError';
    this.notes = notes;
  }
}

/** The BLOCKED note for a behaviour the stalling axis kept from being checked. */
export const stallBlocked = (err, expected) =>
  `the bench's axis kept latching SERVO_STALL on ordinary set-up moves (${err.message}), so this was not checked; ` +
  'a person must find why the bare motor/encoder stalls (the drive, the coupling, the encoder wiring, or a firmware change) — ' +
  `then rerun; expected: ${expected}`;

/** The machine's fault as Control's badge shows it ('NONE', 'SERVO_STALL', …), or null while unknown. Works on a built bundle too. */
export async function faultOf(page) {
  const badge = page.getByText(/^Fault: \S+$/).first();
  if (!(await badge.count())) return null;
  const label = ((await badge.textContent()) ?? '').replace(/^Fault: /, '').trim();
  return label === '—' ? null : label;
}

/** The page's clock as the app log stamps it (Date.now()). */
export const logNow = (page) => page.evaluate(() => Date.now());

/**
 * Whether the machine reported SERVO_STALL since app-log time `t0`: the
 * store logs every machine-state transition (store/machine-state, data.faulted),
 * so a stall is seen even after a disable has cleared it. Falls back to the
 * fault badge when the log cannot be read.
 */
export async function stallSince(H, page, t0) {
  try {
    const log = await H.appLogEntries(page);
    return log.some((e) => e.t >= t0 && e.cat === 'store' && e.tag === 'machine-state' && e.data?.faulted === 'SERVO_STALL');
  } catch {
    return (await faultOf(page)) === 'SERVO_STALL';
  }
}

/** Clear a latched stall from Control as the app offers it, and enable motion again. */
export async function clearStall(page) {
  const clear = page.getByRole('button', { name: 'Clear stall (disable motion)' });
  if (await clear.waitFor({ timeout: 3000 }).then(() => true, () => false)) await press(clear);
  await page.getByText('Fault: NONE').waitFor({ timeout: DEVICE_WAIT_MS });
  await enableMotion(page);
}

/**
 * Jog `mm` (up when positive) at `speed` mm/s on Control, motion already on,
 * and settle there (H.settleMotion). Returns the settled Machine Position.
 * `notes` collects what happened when a stall had to be cleared.
 *
 * `fieldOf(label)` returns the input of Control's 'Jog (mm)' / 'Speed (mm/s)'
 * field (each module has its own field helper).
 */
export async function setupJog(H, page, { mm, speed, fieldOf, notes = [] }) {
  const start = await H.readoutNum(page, 'Machine Position');
  for (let attempt = 1; ; attempt += 1) {
    const at = await H.readoutNum(page, 'Machine Position');
    const left = start + mm - at;
    await fieldOf('Speed (mm/s)').fill(String(speed));
    await fieldOf('Jog (mm)').fill(Math.abs(left).toFixed(3));
    const setWas = await H.readoutNum(page, 'Machine Target');
    const t0 = await logNow(page);
    await press(page.getByRole('button', { name: left >= 0 ? '+ Jog up' : '− Jog down' }));
    try {
      const timeoutMs = Math.max(30_000, (Math.abs(left) / speed) * 3000 + 15_000);
      // After a stall the machine keeps the abandoned target (BUG-50), which a retry may land on: no 'before' to wait off.
      const settled = await H.settleMotion(page, { setpointWas: attempt === 1 && Number.isFinite(setWas) ? setWas : null, timeoutMs });
      // settleMotion's 0.12 mm arrival band can take a stall just short of the target for arrival.
      if (await stallSince(H, page, t0)) throw new Error(`SERVO_STALL latched, at ${f3(settled)} mm`);
      return settled;
    } catch (err) {
      if (!(await stallSince(H, page, t0))) throw err;
      const stuck = await H.readoutNum(page, 'Machine Position');
      if (attempt > 2) {
        throw new BenchStallError(`a set-up jog of ${f3(mm)} mm at ${speed} mm/s latched SERVO_STALL a third time, ${f3(stuck - start)} mm in`, notes);
      }
      notes.push(
        `bench: a set-up jog of ${f3(mm)} mm at ${speed} mm/s latched SERVO_STALL ${f3(stuck - start)} mm in (motion off); ` +
          "cleared with 'Clear stall (disable motion)' and the rest jogged again",
      );
      console.log(`    · ${notes[notes.length - 1]}`);
      await clearStall(page);
    }
  }
}
