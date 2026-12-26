/**
 * Stored-sample decoding for downloaded test data.
 *
 * Ported from the desktop `DeviceInterface.ts` decodeBinarySampleDataToCSV —
 * pure function, browser-safe (`Uint8Array`).
 */

import {
  decodeStoredSample,
  STOREDSAMPLE_WIRE_SIZE,
} from '@/protocol/generated/protoemb';

/** The machine stamps a stored sample with a 32-bit microsecond count, which
 *  rolls over to zero every 2^32 µs (about 71.6 minutes). */
const SAMPLE_CLOCK_PERIOD_US = 2 ** 32;

/**
 * Decode a buffer of binary `StoredSample` structs into a CSV string.
 * Columns mirror the firmware sample frame: time_us, force_mN, position_nm,
 * setpoint_nm (the decoded structs are in UI units, converted back to raw).
 *
 * NANOMETRES, not micrometres. One encoder count is 122 nm, so a micrometre
 * column could not express what the machine actually measures — it collapsed
 * 8192 distinguishable states per mm onto 1000, and the servo's own accuracy
 * (~0.07 um) sat entirely inside one column step.
 *
 * time_us counts from the start of the test for the whole recording. The
 * samples are in time order, so a stamp smaller than the one before it is the
 * machine clock rolling over, and every later stamp is one clock period on.
 */
export function decodeBinarySampleDataToCSV(data: Uint8Array): string {
  const lines: string[] = ['time_us,force_mN,position_nm,setpoint_nm'];
  const numSamples = Math.floor(data.length / STOREDSAMPLE_WIRE_SIZE);
  let rollovers = 0;
  let previousStamp = 0;

  for (let i = 0; i < numSamples; i++) {
    const offset = i * STOREDSAMPLE_WIRE_SIZE;
    const sample = decodeStoredSample(
      data.subarray(offset, offset + STOREDSAMPLE_WIRE_SIZE),
    );
    if (sample.time < previousStamp) rollovers += 1;
    previousStamp = sample.time;
    const timeUs = sample.time + rollovers * SAMPLE_CLOCK_PERIOD_US;
    const forceMN = Math.round(sample.force * 1000);
    const positionNM = Math.round(sample.position * 1_000_000);
    const setpointNM = Math.round(sample.setpoint * 1_000_000);
    lines.push(`${timeUs},${forceMN},${positionNM},${setpointNM}`);
  }

  return `${lines.join('\n')}\n`;
}

/** Parsed downloaded CSV row in engineering units (N, mm). */
export interface TestDataPoint {
  timeS: number;
  forceN: number;
  positionMm: number;
  setpointMm: number;
}

/** Parse the CSV produced by `decodeBinarySampleDataToCSV` back into points. */
export function parseTestCSV(csv: string): TestDataPoint[] {
  const points: TestDataPoint[] = [];
  const rows = csv.split('\n');
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i].trim();
    if (!row) continue;
    const [timeUs, forceMn, posNm, setNm] = row.split(',').map(Number);
    if ([timeUs, forceMn, posNm, setNm].some((n) => Number.isNaN(n))) continue;
    points.push({
      timeS: timeUs / 1_000_000,
      forceN: forceMn / 1000,
      positionMm: posNm / 1_000_000,
      setpointMm: setNm / 1_000_000,
    });
  }
  return points;
}

/**
 * Linear interpolation of `values` at virtual time `tUs`.
 *
 * Firmware sample `time` is `HAL_time_getUs()`, which SIL maps to the
 * emulator's `virtual_us` counter. Times must be non-decreasing. Out of
 * range or empty series → `undefined`.
 */
export function interpolateAtUs(
  timesUs: readonly number[],
  values: readonly number[],
  tUs: number,
): number | undefined {
  const n = timesUs.length;
  if (n === 0 || n !== values.length) return undefined;
  if (tUs < timesUs[0] || tUs > timesUs[n - 1]) return undefined;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (timesUs[mid] < tUs) lo = mid + 1;
    else hi = mid;
  }
  if (timesUs[lo] === tUs) return values[lo];
  const i0 = lo - 1;
  if (i0 < 0) return values[lo];
  const span = timesUs[lo] - timesUs[i0];
  if (span === 0) return values[i0];
  const w = (tUs - timesUs[i0]) / span;
  return values[i0] + w * (values[lo] - values[i0]);
}

/**
 * First sample time at which position has moved at least `minDeltaUm`
 * from the opening sample — the motion-start instant on the virtual clock.
 */
export function motionStartTimeUs(
  timesUs: readonly number[],
  positionsUm: readonly number[],
  minDeltaUm = 80,
): number | undefined {
  if (timesUs.length < 2 || timesUs.length !== positionsUm.length) {
    return undefined;
  }
  const p0 = positionsUm[0];
  for (let i = 1; i < timesUs.length; i++) {
    if (Math.abs(positionsUm[i] - p0) >= minDeltaUm) return timesUs[i];
  }
  return undefined;
}
