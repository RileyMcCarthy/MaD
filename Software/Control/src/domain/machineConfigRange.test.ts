import { describe, expect } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MACHINE_CONFIG_RANGES, machineConfigRangeProblem } from './machineConfigRange';
import type { MachineConfiguration } from './types';
import { DriveReadyInput } from './types';

const FIRMWARE_TABLE = join(__dirname, '../../../../Firmware/MaDCore/src/APP/app_messageSlave.c');

/** The firmware's range table: name, min and max in the operator's units. */
function firmwareRanges(): Map<string, { min: number; max: number }> {
  const source = readFileSync(FIRMWARE_TABLE, 'utf8');
  const table = /app_message_slave_profileRanges\[[^\]]*\] = \{([\s\S]*?)\n\};/.exec(source)?.[1] ?? '';
  const rows = new Map<string, { min: number; max: number }>();
  for (const row of table.matchAll(/\{"([^"]+)", "[^"]*", (-?\d+), (-?\d+), (\d+)\}/g)) {
    const scale = Number(row[4]);
    rows.set(row[1], { min: Number(row[2]) / scale, max: Number(row[3]) / scale });
  }
  return rows;
}

const config = (over: Partial<MachineConfiguration> = {}): MachineConfiguration => ({
  Name: 'Bench',
  'Encoder (step/mm)': 2400,
  'Servo (step/mm)': 6400,
  'Load Cell Capacity (N)': 500,
  'Load Cell Sensitivity (mV/V)': 2,
  'Load Cell Zero Balance (mV/V)': 0.01,
  'Position Max (mm)': 200,
  'Velocity Max (mm/s)': 50,
  'Acceleration Max (mm/s^2)': 500,
  'Tensile Force Max (N)': 450,
  'Homing Velocity (mm/s)': 10,
  'Homing Offset (mm)': 5,
  'Jaw Offset (mm)': 25,
  'Restricted Velocity (mm/s)': 10,
  'Servo Kp (1/s)': 30,
  'Servo Ki (1/s^2)': 0,
  'Drive Enable Active Low': false,
  'In-Position Window (um)': 20,
  'Settling Time (ms)': 500,
  'Drive Ready Input': DriveReadyInput.NOT_WIRED,
  ...over,
});

describe('machine configuration ranges', () => {
  behaviour(
    {
      id: 'config-range.matches-firmware',
      covers: 'src/domain/machineConfigRange.ts#MACHINE_CONFIG_RANGES',
      given: "the firmware's table of the values it accepts in a machine configuration",
      expect: {
        'same-ranges': 'the editor holds every numeric field to the same lowest and highest value the firmware accepts',
      },
    },
    () => {
      const firmware = firmwareRanges();
      // The drive enable is a choice in the editor, not a number.
      const numeric = [...firmware.keys()].filter((name) => name !== 'Drive enable');
      expect(MACHINE_CONFIG_RANGES.map((r) => r.firmwareName).sort()).toEqual(numeric.sort());
      for (const range of MACHINE_CONFIG_RANGES) {
        expect({ field: range.field, ...firmware.get(range.firmwareName) }).toEqual({
          field: range.field,
          min: range.min,
          max: range.max,
        });
      }
    },
  );

  behaviour(
    {
      id: 'config-range.problem-named',
      covers: 'src/domain/machineConfigRange.ts#machineConfigRangeProblem',
      given: 'a machine configuration whose Velocity Max is 0',
      expect: {
        'field-and-range': 'the problem names Velocity Max and the range the machine accepts, 1 to 1000 mm/s',
      },
    },
    () => {
      expect(machineConfigRangeProblem(config({ 'Velocity Max (mm/s)': 0 }))).toBe(
        'Velocity Max (mm/s) must be 1 to 1000 mm/s.',
      );
    },
  );

  behaviour(
    {
      id: 'config-range.restricted-zero-accepted',
      covers: 'src/domain/machineConfigRange.ts#machineConfigRangeProblem',
      given: 'a machine configuration with Restricted Velocity 0 and every other value in range',
      expect: {
        'accepted': 'the configuration has no range problem, since 0 holds the machine still while it is restricted',
      },
    },
    () => {
      expect(machineConfigRangeProblem(config({ 'Restricted Velocity (mm/s)': 0 }))).toBeNull();
    },
  );

  behaviour(
    {
      id: 'config-range.zero-sensitivity',
      covers: 'src/domain/machineConfigRange.ts#machineConfigRangeProblem',
      given: 'a machine configuration with a load cell sensitivity of 0 mV/V',
      expect: {
        'refused': 'the configuration has a problem: force is worked out by dividing by the sensitivity',
      },
    },
    () => {
      expect(machineConfigRangeProblem(config({ 'Load Cell Sensitivity (mV/V)': 0 }))).toBe(
        'Load Cell Sensitivity (mV/V) must not be 0.',
      );
    },
  );
});
