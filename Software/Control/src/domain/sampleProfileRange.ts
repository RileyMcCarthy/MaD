/**
 * What a sample profile can carry to the machine.
 *
 * The machine holds each limit as a whole number of its own unit in 32 bits
 * (SampleProfile in Protocol/MaDProtocol.yaml): force in mN, speed in µm/s,
 * displacement in nm, width and thickness in µm. A value beyond that range
 * cannot be sent, so a profile carrying one is refused where it is saved and
 * where it is written to the machine. These scales mirror the schema and are
 * kept in step with it by hand.
 */

import { encodeSampleProfile } from '@/protocol/generated/protoemb';
import { sampleProfileFromShared } from './mapping';
import type { SampleProfile } from './types';

const UINT32_MAX = 0xffff_ffff;

type LimitField = 'maxForce' | 'maxVelocity' | 'maxDisplacement' | 'sampleWidth' | 'sampleThickness';

/** Each field's label and unit as the editor shows them, and the machine's steps per unit. */
const FIELDS: ReadonlyArray<{ key: LimitField; label: string; unit: string; scale: number }> = [
  { key: 'maxForce', label: 'Max force', unit: 'N', scale: 1_000 },
  { key: 'maxVelocity', label: 'Max velocity', unit: 'mm/s', scale: 1_000 },
  { key: 'maxDisplacement', label: 'Max displacement', unit: 'mm', scale: 1_000_000 },
  { key: 'sampleWidth', label: 'Sample width', unit: 'mm', scale: 1_000 },
  { key: 'sampleThickness', label: 'Sample thickness', unit: 'mm', scale: 1_000 },
];

/** The largest value each field can carry, in the editor's units. */
export const SAMPLE_PROFILE_FIELD_MAX: Readonly<Record<LimitField, number>> = Object.fromEntries(
  FIELDS.map((f) => [f.key, UINT32_MAX / f.scale]),
) as Record<LimitField, number>;

/** Thrown when a sample profile holds a value the machine cannot be sent. */
export class SampleProfileRangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SampleProfileRangeError';
  }
}

/**
 * The first field the machine cannot be sent, as a sentence for the operator,
 * or null when every field fits.
 */
export function sampleProfileRangeProblem(profile: SampleProfile): string | null {
  for (const { key, label, unit, scale } of FIELDS) {
    const value = profile[key];
    if (!Number.isFinite(value)) return `${label} must be a number.`;
    if (value < 0) return `${label} cannot be negative.`;
    if (Math.round(value * scale) > UINT32_MAX) {
      // Shown to the micrometre (or millinewton), rounded down so it is a value that fits.
      const most = Math.floor(UINT32_MAX / (scale / 1000)) / 1000;
      return `${label} of ${value} ${unit} is more than the machine can hold (at most ${most} ${unit}).`;
    }
  }
  return null;
}

/**
 * Whether two sample profiles hold the same limits and sample size as the
 * machine keeps them (to its own unit: mN, µm/s, nm, µm).
 */
export function sameOnMachine(a: SampleProfile, b: SampleProfile): boolean {
  return FIELDS.every(({ key, scale }) => Math.round(a[key] * scale) === Math.round(b[key] * scale));
}

/**
 * Whether the machine holds no sample profile: one has not been sent since it
 * started, which it reports as every value 0.
 */
export function noSampleProfile(profile: SampleProfile): boolean {
  return FIELDS.every(({ key }) => profile[key] === 0);
}

/** Encode a sample profile for the machine, refusing one it cannot be sent. */
export function validateAndEncodeSampleProfile(profile: SampleProfile): Uint8Array {
  const problem = sampleProfileRangeProblem(profile);
  if (problem !== null) throw new SampleProfileRangeError(problem);
  return encodeSampleProfile(sampleProfileFromShared(profile));
}
