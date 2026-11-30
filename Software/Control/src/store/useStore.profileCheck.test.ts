// @vitest-environment jsdom
/**
 * What the operator is told at connect about the machine configuration the
 * machine runs. The firmware check is stood in to pass at once and the device
 * client answers the configuration read, so the store connects without a
 * worker or a serial port.
 */
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { NotificationType, type MachineConfiguration } from '@/domain';

const device = vi.hoisted(() => ({ config: null as MachineConfiguration | null }));

vi.mock('@/device/session', () => ({
  DEFAULT_BAUD_RATE: 2_000_000,
  deviceClient: {
    subscribe: () => () => {},
    setMotionBlock: () => {},
    motionBlockReason: () => null,
    connect: async () => {},
    getStoredSamples: async () => [],
    readMachineConfiguration: async () => device.config,
    readSampleProfile: async () => null,
  },
}));
vi.mock('@/storage/DataStore', () => ({ dataStore: {} }));
vi.mock('./firmwareCheck', () => ({
  checkConnectedFirmware: async (opts: { afterCompatible: () => void }) => opts.afterCompatible(),
}));

const { useStore, __resetStoreForTests, PROFILE_INVALID_MESSAGE } = await import('./useStore');

const port = { getInfo: () => ({ usbVendorId: 0x0403, usbProductId: 0x6015 }) } as unknown as SerialPort;
const USABLE = { 'Encoder (step/mm)': 2400, 'Servo (step/mm)': 6400 } as MachineConfiguration;

async function connectAndRead(): Promise<void> {
  await useStore.getState().connect({ port, baud: 2_000_000 });
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

const errors = () =>
  useStore.getState().notifications.filter((n) => n.Type === NotificationType.ERROR).map((n) => n.Message);

beforeEach(() => {
  __resetStoreForTests();
  useStore.setState({ notifications: [], config: null, bootConfig: null });
});
afterEach(() => __resetStoreForTests());

describe('the machine profile at connect', () => {
  behaviour(
    {
      id: 'store.unusable-profile-reported-at-connect',
      covers: 'src/store/useStore.ts#afterConnect',
      given: 'a machine whose configuration, read at connect, has an encoder steps/mm of 0',
      expect: {
        'error-shown': 'the operator is shown an error that the machine profile is missing or invalid and motion is refused',
      },
      why: {
        'error-shown':
          'the machine says so only once, a moment into its startup, which a connect after a restart never hears',
      },
    },
    async () => {
      device.config = { ...USABLE, 'Encoder (step/mm)': 0 };
      await connectAndRead();
      expect(errors()).toEqual([PROFILE_INVALID_MESSAGE]);
    },
  );

  behaviour(
    {
      id: 'store.usable-profile-silent-at-connect',
      covers: 'src/store/useStore.ts#afterConnect',
      given: 'a machine whose configuration, read at connect, has both steps/mm above 0',
      expect: { silent: 'no error is shown' },
    },
    async () => {
      device.config = USABLE;
      await connectAndRead();
      expect(errors()).toEqual([]);
    },
  );
});
