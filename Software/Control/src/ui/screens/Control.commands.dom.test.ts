// @vitest-environment jsdom
/**
 * What the Control screen tells the operator when the machine turns down a
 * command pressed there. The device client is stood in with `vi.mock` and
 * answers each command the way the firmware does; the charts and the test
 * runner, which need a live link, are left out.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { NACK_REASON } from '@/protocol/generated/protoemb';
import { FaultedReason, NotificationType, RestrictedReason, type MachineState } from '@/domain';
import type { CommandResult } from '@/device/events';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The machine's answer to the next command of each kind. */
const device = vi.hoisted(() => ({
  homeAxis: vi.fn<() => Promise<CommandResult>>(),
  setMotionEnabled: vi.fn<(enabled: boolean) => Promise<CommandResult>>(),
  manualMove: vi.fn<(mm: number, speed: number) => Promise<CommandResult>>(),
}));

vi.mock('@/device/session', () => ({
  DEFAULT_BAUD_RATE: 2_000_000,
  deviceClient: { ...device, motionBlockReason: () => null },
}));
vi.mock('@/storage/DataStore', () => ({ dataStore: {} }));
vi.mock('@/ui/components/LiveCombinedChart', () => ({ default: () => null }));
vi.mock('@/ui/components/LiveStressStrainChart', () => ({ default: () => null }));
vi.mock('@/ui/components/TestRunner', () => ({ default: () => null }));

const { useStore } = await import('@/store/useStore');
const { default: Control } = await import('./Control');

const idle = (motionEnabled: boolean): MachineState => ({
  faultedReason: FaultedReason.NONE,
  restrictedReason: RestrictedReason.NONE,
  testRunning: false,
  motionEnabled,
});

const button = (text: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement;

async function press(text: string): Promise<void> {
  await act(async () => {
    button(text).click();
    await Promise.resolve();
  });
}

const toasts = () => useStore.getState().notifications.map(({ Type, Message }) => ({ Type, Message }));

describe('commands the machine turns down on the Control screen', () => {
  let root: Root | undefined;

  function render(machineState: MachineState): void {
    useStore.setState({ connection: 'connected', machineState, notifications: [] });
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root?.render(createElement(Control)));
  }

  beforeEach(() => {
    device.homeAxis.mockReset();
    device.setMotionEnabled.mockReset();
    device.manualMove.mockReset();
  });

  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
  });

  behaviour(
    {
      id: 'ui.refused-home-reported',
      covers: 'src/ui/screens/Control.tsx#Control',
      given: 'Home pressed, and the machine refuses it because motion is off',
      expect: {
        'warning-shown': 'a warning says Home was rejected by the machine, worded as for a refused jog',
      },
      why: {
        'warning-shown':
          'a home the machine refuses never moves the gantry, and without a word the operator cannot tell it from a home still on its way',
      },
    },
    async () => {
      device.homeAxis.mockResolvedValue({ outcome: 'refused', reason: NACK_REASON.MOTION_DISABLED });
      render(idle(true));

      await press('Home');

      expect(toasts()).toContainEqual({
        Type: NotificationType.WARN,
        Message: 'Home was rejected by the machine.',
      });
    },
  );

  behaviour(
    {
      id: 'ui.refused-enable-reported',
      covers: 'src/ui/screens/Control.tsx#Control',
      given: 'Enable motion pressed, and the machine refuses it because a fault latched since the screen last heard from it',
      expect: {
        'warning-shown': 'a warning says Enable motion was rejected by the machine, worded as for a refused jog',
      },
      why: {
        'warning-shown': 'the screen learns of a fault only at the next state report, up to a second later',
      },
    },
    async () => {
      device.setMotionEnabled.mockResolvedValue({ outcome: 'refused', reason: NACK_REASON.FAULTED });
      render(idle(false));

      await press('Enable motion');

      expect(device.setMotionEnabled).toHaveBeenCalledWith(true);
      expect(toasts()).toContainEqual({
        Type: NotificationType.WARN,
        Message: 'Enable motion was rejected by the machine.',
      });
    },
  );

  behaviour(
    {
      id: 'ui.refused-jog-reported',
      covers: 'src/ui/screens/Control.tsx#Control',
      given: 'a jog pressed that the machine refuses because it is busy',
      expect: {
        'warning-shown': "a warning reads 'Jog was rejected by the machine.'",
      },
    },
    async () => {
      device.manualMove.mockResolvedValue({ outcome: 'refused', reason: NACK_REASON.BUSY });
      render(idle(true));

      await press('+ Jog up');

      expect(toasts()).toContainEqual({
        Type: NotificationType.WARN,
        Message: 'Jog was rejected by the machine.',
      });
    },
  );

  behaviour(
    {
      id: 'ui.unanswered-jog-reported',
      covers: 'src/ui/screens/Control.tsx#Control',
      given: 'a jog pressed that the machine never answers',
      expect: {
        'warning-shown': 'a warning says the jog got no answer from the machine',
      },
    },
    async () => {
      device.manualMove.mockResolvedValue({ outcome: 'unanswered' });
      render(idle(true));

      await press('+ Jog up');

      expect(toasts()).toContainEqual({
        Type: NotificationType.WARN,
        Message: 'Jog got no answer from the machine.',
      });
    },
  );
});
