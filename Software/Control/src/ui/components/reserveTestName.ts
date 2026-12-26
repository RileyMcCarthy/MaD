import type { DeviceClient } from '@/device/session';
import type { DataStore } from '@/storage/DataStore';
import { LAST_RUN_NUMBER, runName } from '@/domain/runName';

/** The data folder's run numbering (a fake stands in for it in tests). */
export type TestNameStore = Pick<DataStore, 'nextTestName'>;

/** The machine's answer to whether a recording is on its card (faked in tests). */
export type TestNameDevice = Pick<DeviceClient, 'recordingExists'>;

/**
 * The name for a new run: a number from the data folder's numbering that has
 * no recording on the machine's SD card.
 *
 * A run's name is also the name of its recording on the card, and the card is
 * shared by every data folder and browser that runs tests on that machine,
 * while each numbers its runs on its own. Starting a run under a name the card
 * already holds would overwrite that recording, and downloading the other run
 * would then return this one's data.
 *
 * A folder that is new to a machine with hundreds of recordings would ask the
 * card about every one of them, one request each, before the run could start.
 * Instead, when the folder's next number is taken, the numbers above it are
 * tried at doubling distances until one is free, and the gap between the last
 * taken and that free one is then halved down to a free number just past a
 * taken one. Where the card has gaps this may not be the lowest free number;
 * any free number is safe. The folder's numbering skips to it, so the numbers
 * passed over stay reserved.
 */
export async function reserveTestName(store: TestNameStore, device: TestNameDevice): Promise<string> {
  let name = await store.nextTestName();
  while (await device.recordingExists(name)) {
    const free = await freeAbove(Number(name), device);
    name = await store.nextTestName(free);
  }
  return name;
}

/** Whether run number `n` is free on the card; a number past the last is never free to probe, so it counts as free. */
async function isFree(n: number, device: TestNameDevice): Promise<boolean> {
  const name = runName(n);
  return name === null || !(await device.recordingExists(name));
}

/**
 * A free run number above `taken`, which is on the card, whose predecessor is
 * also on the card, found in about 2·log2(its distance from `taken`) requests.
 * When the card holds every number from `taken` up, it is the first free one.
 * Past the last run number the result is LAST_RUN_NUMBER + 1, which the
 * folder's numbering refuses.
 */
async function freeAbove(taken: number, device: TestNameDevice): Promise<number> {
  let low = taken;
  let step = 1;
  let high = Math.min(low + step, LAST_RUN_NUMBER + 1);
  while (!(await isFree(high, device))) {
    low = high;
    step *= 2;
    high = Math.min(low + step, LAST_RUN_NUMBER + 1);
  }
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (await isFree(mid, device)) high = mid;
    else low = mid;
  }
  return high;
}
