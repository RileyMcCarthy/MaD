/**
 * The range the machine accepts for each machine configuration value.
 *
 * The firmware refuses a whole configuration write (CONFIG_OUT_OF_RANGE,
 * nothing saved) when any value is outside its range
 * (app_message_slave_profileRanges in Firmware/MaDCore/src/APP/app_messageSlave.c).
 * The editor holds each field to the same range, so a write the machine would
 * refuse is never sent. machineConfigRange.test.ts reads the firmware's table
 * and fails when the two differ.
 */

import type { MachineConfiguration } from './types';

/** A numeric machine configuration field. */
export type MachineConfigNumberField = Exclude<
  keyof MachineConfiguration,
  'Name' | 'Drive Enable Active Low' | 'Drive Ready Input'
>;

export interface MachineConfigRange {
  field: MachineConfigNumberField;
  /** The firmware's name for the field, as its refusal names it. */
  firmwareName: string;
  min: number;
  max: number;
  /** Decimal places the machine keeps: 0 for whole numbers. */
  decimals: number;
}

/** Every numeric field, in the editor's order, with the range the machine accepts. */
export const MACHINE_CONFIG_RANGES: readonly MachineConfigRange[] = [
  { field: 'Encoder (step/mm)', firmwareName: 'Encoder', min: 1, max: 100_000, decimals: 0 },
  { field: 'Servo (step/mm)', firmwareName: 'Servo', min: 1, max: 100_000, decimals: 0 },
  { field: 'Load Cell Capacity (N)', firmwareName: 'Load Cell Capacity', min: 0, max: 1_000_000, decimals: 3 },
  { field: 'Load Cell Sensitivity (mV/V)', firmwareName: 'Load Cell Sensitivity', min: -100, max: 100, decimals: 6 },
  { field: 'Load Cell Zero Balance (mV/V)', firmwareName: 'Load Cell Zero Balance', min: -100, max: 100, decimals: 6 },
  { field: 'Position Max (mm)', firmwareName: 'Position Max', min: 1, max: 1000, decimals: 0 },
  { field: 'Velocity Max (mm/s)', firmwareName: 'Velocity Max', min: 1, max: 1000, decimals: 0 },
  { field: 'Acceleration Max (mm/s^2)', firmwareName: 'Acceleration Max', min: 1, max: 10_000, decimals: 0 },
  { field: 'Tensile Force Max (N)', firmwareName: 'Tensile Force Max', min: 0.001, max: 1_000_000, decimals: 3 },
  { field: 'Homing Velocity (mm/s)', firmwareName: 'Homing Velocity', min: 1, max: 1000, decimals: 0 },
  { field: 'Homing Offset (mm)', firmwareName: 'Homing Offset', min: 0, max: 1000, decimals: 0 },
  { field: 'Jaw Offset (mm)', firmwareName: 'Jaw Offset', min: 0, max: 1000, decimals: 0 },
  { field: 'Restricted Velocity (mm/s)', firmwareName: 'Restricted Velocity', min: 0, max: 1000, decimals: 0 },
  { field: 'Servo Kp (1/s)', firmwareName: 'Servo Kp', min: 0.001, max: 1000, decimals: 3 },
  { field: 'Servo Ki (1/s^2)', firmwareName: 'Servo Ki', min: 0, max: 1000, decimals: 3 },
  { field: 'In-Position Window (um)', firmwareName: 'In-Position Window', min: 1, max: 1000, decimals: 0 },
  { field: 'Settling Time (ms)', firmwareName: 'Settling Time', min: 10, max: 5000, decimals: 0 },
];

/** The unit in a field's label, e.g. `mm/s` for `Velocity Max (mm/s)`. */
export function machineConfigUnit(field: MachineConfigNumberField): string {
  return /\(([^)]*)\)$/.exec(field)?.[1] ?? '';
}

/**
 * The first value of `config` the machine would refuse, as a sentence for the
 * operator, or null when it would accept all of them.
 */
export function machineConfigRangeProblem(config: MachineConfiguration): string | null {
  for (const { field, min, max } of MACHINE_CONFIG_RANGES) {
    const value = config[field];
    if (!Number.isFinite(value) || value < min || value > max) {
      return `${field} must be ${min} to ${max} ${machineConfigUnit(field)}.`;
    }
  }
  // Force is the bridge signal times capacity over sensitivity.
  if (config['Load Cell Sensitivity (mV/V)'] === 0) return 'Load Cell Sensitivity (mV/V) must not be 0.';
  return null;
}
