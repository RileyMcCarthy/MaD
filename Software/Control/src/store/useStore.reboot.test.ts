/**
 * How a reboot from the app ends, by how the machine answers it. The device
 * client is stood in with `vi.mock`.
 */
import { beforeEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { NACK_REASON } from '@/protocol/generated/protoemb';
import type { CommandResult } from '@/device/events';

const device = vi.hoisted(() => ({
  reboot: vi.fn<() => Promise<CommandResult>>(),
  disconnect: vi.fn(async () => undefined),
}));

vi.mock('@/device/session', () => ({
  DEFAULT_BAUD_RATE: 2_000_000,
  deviceClient: {
    subscribe: () => () => {},
    setMotionBlock: () => {},
    motionBlockReason: () => null,
    connect: async () => {},
    getStoredSamples: async () => [],
    reboot: device.reboot,
    disconnect: device.disconnect,
    readFirmwareVersion: () => new Promise(() => undefined),
  },
}));
vi.mock('@/storage/DataStore', () => ({ dataStore: {} }));

const { useStore, __resetStoreForTests } = await import('./useStore');

const port = { getInfo: () => ({}) } as unknown as SerialPort;

beforeEach(async () => {
  __resetStoreForTests();
  device.reboot.mockReset();
  device.disconnect.mockClear();
  await useStore.getState().connect({ port });
});

describe('rebooting from the app', () => {
  behaviour(
    {
      id: 'store.refused-reboot-stays-connected',
      covers: 'src/store/useStore.ts',
      given: 'a reboot the machine refuses because a test is busy',
      expect: {
        'refused': 'the reboot ends as refused by the machine',
        'still-connected': 'the app stays connected and does not drop the link',
      },
    },
    async () => {
      device.reboot.mockResolvedValue({ outcome: 'refused', reason: NACK_REASON.BUSY });
      expect(await useStore.getState().rebootMachine()).toBe('refused');
      expect(useStore.getState().connection).toBe('connected');
      expect(device.disconnect).not.toHaveBeenCalled();
    },
  );

  behaviour(
    {
      id: 'store.unanswered-reboot-stays-connected',
      covers: 'src/store/useStore.ts',
      given: 'a reboot the machine never answers',
      expect: { unanswered: 'the reboot ends as unanswered, and the app stays connected' },
    },
    async () => {
      device.reboot.mockResolvedValue({ outcome: 'unanswered' });
      expect(await useStore.getState().rebootMachine()).toBe('unanswered');
      expect(useStore.getState().connection).toBe('connected');
    },
  );
});
