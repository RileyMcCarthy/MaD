// @vitest-environment jsdom
/**
 * What the Machine configuration screen says after Write to device, by how
 * the machine answered the write. The device client is stood in with
 * `vi.mock`; the calibration panels below the editor are left out.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { NACK_REASON } from '@/protocol/generated/protoemb';
import { DriveReadyInput, type MachineConfiguration } from '@/domain';
import type { CommandResult } from '@/device/events';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const device = vi.hoisted(() => ({
  writeMachineConfiguration: vi.fn<(config: MachineConfiguration) => Promise<CommandResult>>(),
}));

vi.mock('@/device/session', () => ({
  DEFAULT_BAUD_RATE: 2_000_000,
  deviceClient: { ...device, motionBlockReason: () => null },
}));
vi.mock('@/storage/DataStore', () => ({ dataStore: {} }));
vi.mock('@/ui/components/MotorCalibrationPanel', () => ({ default: () => null }));
vi.mock('@/ui/components/ForceZeroPanel', () => ({ default: () => null }));
vi.mock('@/ui/components/LoadCellSensitivityPanel', () => ({ default: () => null }));

const { useStore } = await import('@/store/useStore');
const { default: Config } = await import('./Config');

const CONFIG = {
  Name: 'Bench',
  'Encoder (step/mm)': 2400,
  'Servo (step/mm)': 6400,
  'Load Cell Capacity (N)': 100,
  'Load Cell Sensitivity (mV/V)': 2,
  'Load Cell Zero Balance (mV/V)': 0.01,
  'Position Max (mm)': 100,
  'Velocity Max (mm/s)': 5,
  'Acceleration Max (mm/s^2)': 50,
  'Tensile Force Max (N)': 90,
  'Homing Velocity (mm/s)': 2,
  'Homing Offset (mm)': 0,
  'Jaw Offset (mm)': 0,
  'Restricted Velocity (mm/s)': 1,
  'Servo Kp (1/s)': 10,
  'Servo Ki (1/s^2)': 0,
  'Drive Enable Active Low': true,
  'In-Position Window (um)': 1,
  'Settling Time (ms)': 100,
  'Drive Ready Input': DriveReadyInput.NOT_WIRED,
} satisfies MachineConfiguration;

/** The message under the Write to device button. */
const message = () => document.querySelector('.run-error, .save-ok')?.textContent ?? null;

async function writeToDevice(): Promise<void> {
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="save-machine-config"]')?.click();
    await Promise.resolve();
  });
}

describe('writing the machine configuration', () => {
  let root: Root | undefined;

  beforeEach(() => {
    device.writeMachineConfiguration.mockReset();
    useStore.setState({ connection: 'connected', config: { ...CONFIG }, refreshConfig: async () => {} });
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root?.render(createElement(Config, { embedded: true })));
  });

  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
  });

  behaviour(
    {
      id: 'ui.unanswered-config-write',
      covers: 'src/ui/screens/Config.tsx#Config',
      given: 'Write to device pressed, and the machine never answers the write',
      expect: {
        'says-unanswered':
          'the screen says the machine did not answer, that the configuration may not have been saved, and to read it back to check',
      },
      why: {
        'says-unanswered':
          'a write whose answer was lost may still have been saved, so the configuration on the machine is unknown until it is read back',
      },
    },
    async () => {
      device.writeMachineConfiguration.mockResolvedValue({ outcome: 'unanswered' });

      await writeToDevice();

      expect(message()).toBe(
        'The machine did not answer, so the configuration may not have been saved. Read from device to check.',
      );
    },
  );

  behaviour(
    {
      id: 'ui.refused-config-write',
      covers: 'src/ui/screens/Config.tsx#Config',
      given: 'Write to device pressed, and the machine refuses the write because its size is wrong',
      expect: {
        'says-rejected': "the screen says the configuration was not saved because the machine rejected it, followed by the machine's reason",
      },
    },
    async () => {
      device.writeMachineConfiguration.mockResolvedValue({ outcome: 'refused', reason: NACK_REASON.BAD_SIZE });

      await writeToDevice();

      expect(message()).toBe(
        'Not saved: the machine rejected the configuration. The payload is not the size this command takes.',
      );
    },
  );

  behaviour(
    {
      id: 'ui.config-in-position-settings',
      covers: 'src/ui/screens/Config.tsx#Config',
      given: 'the machine configuration screen for a machine with a 1 um In-Position Window and a 100 ms Settling Time, with the window changed to 5 and Write to device pressed',
      expect: {
        'fields-with-hints': 'both settings are shown with their units and a plain-words line saying what each means',
        'written': 'the configuration written to the machine carries the 5 um window and the 100 ms settling time',
      },
    },
    async () => {
      device.writeMachineConfiguration.mockResolvedValue({ outcome: 'accepted' });
      const window = document.querySelector<HTMLInputElement>('[data-testid="in-position-window"]')!;
      const settling = document.querySelector<HTMLInputElement>('[data-testid="settling-time"]')!;
      expect(window.closest('label')?.textContent).toContain('In-Position Window (um)');
      expect(window.closest('label')?.textContent).toContain(
        'How close the axis must be to its target to count as arrived',
      );
      expect(settling.closest('label')?.textContent).toContain('Settling Time (ms)');
      expect(settling.closest('label')?.textContent).toContain(
        'How long the axis may take to settle inside the window after a move',
      );

      act(() => {
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        set.call(window, '5');
        window.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await writeToDevice();

      expect(device.writeMachineConfiguration).toHaveBeenCalledTimes(1);
      const sent = device.writeMachineConfiguration.mock.calls[0][0] as MachineConfiguration;
      expect(sent['In-Position Window (um)']).toBe(5);
      expect(sent['Settling Time (ms)']).toBe(100);
    },
  );

  behaviour(
    {
      id: 'ui.config-drive-ready-input',
      covers: 'src/ui/screens/Config.tsx#Config',
      given: "the machine configuration screen with the drive's ready input set to Low means ready and Write to device pressed",
      expect: {
        'three-choices': 'the ready input offers not wired, high means ready and low means ready',
        'written': 'the configuration written to the machine says a low ready input means the drive is ready',
      },
    },
    async () => {
      device.writeMachineConfiguration.mockResolvedValue({ outcome: 'accepted' });
      const select = document.querySelector<HTMLSelectElement>('[data-testid="drive-ready-input"]')!;
      expect([...select.options].map((o) => o.textContent)).toEqual([
        'Not wired (ignored)',
        'High means ready',
        'Low means ready',
      ]);

      act(() => {
        select.value = String(DriveReadyInput.READY_WHEN_LOW);
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await writeToDevice();

      const sent = device.writeMachineConfiguration.mock.calls[0][0];
      expect(sent['Drive Ready Input']).toBe(DriveReadyInput.READY_WHEN_LOW);
    },
  );

  behaviour(
    {
      id: 'ui.config-out-of-range-held',
      covers: 'src/ui/screens/Config.tsx#Config',
      given: 'a configuration read from the machine with a Velocity Max of 0 mm/s, outside the 1 to 1000 mm/s the machine accepts',
      expect: {
        'says-range': 'the screen names Velocity Max and its range, 1 to 1000 mm/s',
        'write-disabled': 'Write to device cannot be pressed, so nothing is sent to the machine',
        'range-shown': 'every number in the editor shows the range the machine accepts under it',
      },
    },
    async () => {
      act(() => useStore.setState({ config: { ...CONFIG, 'Velocity Max (mm/s)': 0 } }));

      expect(document.querySelector('[data-testid="config-range-problem"]')?.textContent).toBe(
        'Not written: Velocity Max (mm/s) must be 1 to 1000 mm/s.',
      );
      const write = document.querySelector<HTMLButtonElement>('[data-testid="save-machine-config"]')!;
      expect(write.disabled).toBe(true);
      await writeToDevice();
      expect(device.writeMachineConfiguration).not.toHaveBeenCalled();
      const velocity = document.querySelector('[data-testid="velocity-max"]')!.closest('label')!;
      expect(velocity.querySelector('.field-hint')?.textContent).toBe('1 to 1000 mm/s');
    },
  );
});
