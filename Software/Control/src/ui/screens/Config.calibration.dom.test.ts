// @vitest-environment jsdom
/**
 * Which machine configuration the calibration panels on the Machine
 * configuration screen compute from: the one the machine runs, which is the
 * one it started with until it restarts. The device client is stood in with
 * `vi.mock`; the panels are stood in with stubs that keep their props.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import type { MachineConfiguration } from '@/domain';
import type { CommandResult } from '@/device/events';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const panels = vi.hoisted(() => ({
  motorSaved: [] as Array<{ encoderStepsPerMM: number }>,
  zeroSaved: [] as Array<{ zeroBalanceMvV: number }>,
}));

vi.mock('@/device/session', () => ({
  DEFAULT_BAUD_RATE: 2_000_000,
  deviceClient: {
    motionBlockReason: () => null,
    writeMachineConfiguration: async (): Promise<CommandResult> => ({ outcome: 'accepted' }),
  },
}));
vi.mock('@/storage/DataStore', () => ({ dataStore: {} }));
vi.mock('@/ui/components/MotorCalibrationPanel', () => ({
  default: (p: { saved: { encoderStepsPerMM: number } }) => {
    panels.motorSaved.push(p.saved);
    return null;
  },
}));
vi.mock('@/ui/components/ForceZeroPanel', () => ({
  default: (p: { saved: { zeroBalanceMvV: number } }) => {
    panels.zeroSaved.push(p.saved);
    return null;
  },
}));
vi.mock('@/ui/components/LoadCellSensitivityPanel', () => ({ default: () => null }));

const { useStore } = await import('@/store/useStore');
const { default: Config } = await import('./Config');

const STARTED_WITH = {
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
} as unknown as MachineConfiguration;
const WRITTEN = { ...STARTED_WITH, 'Encoder (step/mm)': 2401, 'Load Cell Zero Balance (mV/V)': 0.2 };

describe('calibration on the Machine configuration screen', () => {
  let root: Root | undefined;

  function render(): void {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root?.render(createElement(Config, { embedded: true })));
  }

  beforeEach(() => {
    panels.motorSaved.length = 0;
    panels.zeroSaved.length = 0;
  });

  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
  });

  behaviour(
    {
      id: 'ui.calibration-uses-running-config',
      covers: 'src/ui/screens/Config.tsx#Config',
      given: 'a configuration written to the machine since it started, which it has not restarted to load',
      expect: {
        'motor-from-running': 'motor calibration computes from the steps/mm the machine started with',
        'zero-from-running': 'the load cell zero is read against the zero balance the machine started with',
      },
      why: {
        'motor-from-running': 'a check that passed on written but unloaded steps/mm would unlock moves driven at the old scale',
      },
    },
    () => {
      useStore.setState({ connection: 'connected', config: WRITTEN, bootConfig: STARTED_WITH, refreshConfig: async () => {} });
      render();
      expect(panels.motorSaved.at(-1)?.encoderStepsPerMM).toBe(2400);
      expect(panels.zeroSaved.at(-1)?.zeroBalanceMvV).toBe(0.01);
    },
  );

  behaviour(
    {
      id: 'ui.calibration-waits-for-restart',
      covers: 'src/ui/screens/Config.tsx#Config',
      given: 'a configuration on screen, and the configuration the machine runs not known (a write, then a reconnect with no restart)',
      expect: {
        'asks-for-restart': 'the calibration panels are replaced by a request to restart the machine first',
      },
    },
    () => {
      useStore.setState({ connection: 'connected', config: WRITTEN, bootConfig: null, refreshConfig: async () => {} });
      render();
      expect(panels.motorSaved).toHaveLength(0);
      expect(panels.zeroSaved).toHaveLength(0);
      expect(document.querySelector('[data-testid="calibration-needs-restart"]')?.textContent).toMatch(/^Restart the machine first/);
    },
  );
});
