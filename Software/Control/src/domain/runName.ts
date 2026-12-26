/**
 * A test run's name: the number the app gives it, and the name the machine
 * stores the run's program and recording under on its SD card.
 *
 * The machine keeps six characters of a run's name (the request that opens
 * the program file carries six, app_messageSlave.c), so a name is six digits
 * and the numbers end at 999999. A longer name would be stored under a
 * shorter one, overwriting the run that already has that name, and the run
 * could never be downloaded by its own.
 */

export const RUN_NAME_LENGTH = 6;

/** The highest run number a six-digit name holds. */
export const LAST_RUN_NUMBER = 10 ** RUN_NAME_LENGTH - 1;

/** What the operator is told when every run number has been used. */
export const RUN_NUMBERS_USED_UP =
  `Every test number up to ${LAST_RUN_NUMBER} has been used, and the machine stores a run under at most ` +
  `${RUN_NAME_LENGTH} characters, so a new test cannot be named.`;

/** Run number `n`'s name, zero-padded to six digits (`000042`); null past the last run number. */
export function runName(n: number): string | null {
  if (!Number.isInteger(n) || n < 1 || n > LAST_RUN_NUMBER) return null;
  return String(n).padStart(RUN_NAME_LENGTH, '0');
}

const RUN_FILE = new RegExp(`^(\\d{1,${RUN_NAME_LENGTH}})\\.(json|csv)$`);

/**
 * The run number a data-folder file is named after (`000042.json` → 42), or
 * null for any other file. A longer numeric name is not a run name, so no run
 * this app names can collide with it, and it does not use up a number.
 */
export function runNumberOfFile(fileName: string): number | null {
  const m = RUN_FILE.exec(fileName);
  return m === null ? null : parseInt(m[1], 10);
}

/** Why the machine cannot store a run under `name`, or null when it can. */
export function runNameProblem(name: string): string | null {
  if (name.length === 0) return 'A test run needs a name.';
  if (name.length > RUN_NAME_LENGTH) {
    return `Test run name "${name}" is longer than the ${RUN_NAME_LENGTH} characters the machine stores a run under.`;
  }
  return null;
}
