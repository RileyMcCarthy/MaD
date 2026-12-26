/**
 * The store's view of motion around a stop: a stop the machine acknowledged
 * shows as motion off at once, before the next once-a-second state report,
 * so a routine driving the carriage sends nothing after it. The device client
 * and data folder are stood in with `vi.mock`.
 */
import { beforeEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { FaultedReason, RestrictedReason, type MachineState } from '@/domain';
import type { CommandResult } from '@/device/events';

const device = vi.hoisted(() => ({
  emergencyStop: vi.fn(),
  setMotionEnabled: vi.fn(),
}));

vi.mock('@/device/session', () => ({
  DEFAULT_BAUD_RATE: 2_000_000,
  deviceClient: {
    emergencyStop: device.emergencyStop,
    setMotionEnabled: device.setMotionEnabled,
    motionBlockReason: () => null,
    setMotionBlock: () => undefined,
  },
}));

vi.mock('@/storage/DataStore', () => ({ dataStore: {} }));

const { useStore, __resetStoreForTests } = await import('./useStore');

const MOVING: MachineState = {
  faultedReason: FaultedReason.NONE,
  restrictedReason: RestrictedReason.NONE,
  testRunning: false,
  motionEnabled: true,
};
const ACCEPTED: CommandResult = { outcome: 'accepted' };

beforeEach(() => {
  __resetStoreForTests();
  device.emergencyStop.mockReset().mockResolvedValue(ACCEPTED);
  device.setMotionEnabled.mockReset().mockResolvedValue(ACCEPTED);
  useStore.setState({ machineState: MOVING, notifications: [] });
});

describe('motion after a stop', () => {
  behaviour(
    {
      id: 'store.acknowledged-stop-shows-motion-off',
      covers: 'src/store/useStore.ts',
      given: 'motion on, and the operator pressing STOP or Disable, which the machine acknowledges',
      expect: {
        'stop-off-at-once': 'after STOP the machine state reads motion off at once, before the next state report',
        'disable-off-at-once': 'after Disable the machine state reads motion off at once',
      },
      why: {
        'stop-off-at-once': 'the state report comes once a second, and a routine checking motion before each move must not send one after a stop',
      },
    },
    async () => {
      await useStore.getState().emergencyStop();
      expect(useStore.getState().machineState?.motionEnabled).toBe(false);

      useStore.setState({ machineState: MOVING });
      await useStore.getState().setMotionEnabled(false);
      expect(useStore.getState().machineState?.motionEnabled).toBe(false);
    },
  );

  behaviour(
    {
      id: 'store.unanswered-stop-leaves-state',
      covers: 'src/store/useStore.ts',
      given: 'motion on, and a STOP the machine does not answer',
      expect: {
        'state-kept': 'the machine state keeps showing motion on until the machine reports otherwise',
      },
    },
    async () => {
      device.emergencyStop.mockResolvedValue({ outcome: 'unanswered' });
      await useStore.getState().emergencyStop();
      expect(useStore.getState().machineState?.motionEnabled).toBe(true);
    },
  );
});
