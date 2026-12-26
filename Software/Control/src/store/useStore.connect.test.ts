// @vitest-environment jsdom
/**
 * What the store holds about the machine when a connection is established.
 * The device client and the firmware check are stood in with `vi.mock`, so the
 * store connects without a worker or a serial port.
 */
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import type { SampleData } from '@/domain';

const listeners = vi.hoisted(() => ({ emit: (_events: unknown[]) => {} }));

vi.mock('@/device/session', () => ({
  DEFAULT_BAUD_RATE: 2_000_000,
  deviceClient: {
    subscribe: (fn: (events: unknown[]) => void) => {
      listeners.emit = fn;
      return () => {};
    },
    setMotionBlock: () => {},
    motionBlockReason: () => null,
    connect: async () => {},
    getStoredSamples: async () => [],
  },
}));
vi.mock('@/storage/DataStore', () => ({ dataStore: { restoreDirectory: async () => undefined } }));
vi.mock('./firmwareCheck', () => ({ checkConnectedFirmware: async () => undefined }));

const { useStore, __resetStoreForTests } = await import('./useStore');

const port = { getInfo: () => ({ usbVendorId: 0x0403, usbProductId: 0x6015 }) } as unknown as SerialPort;

beforeEach(() => __resetStoreForTests());
afterEach(() => __resetStoreForTests());

describe('connecting', () => {
  behaviour(
    {
      id: 'store.connect-forgets-earlier-position',
      covers: 'src/store/useStore.ts#afterConnect',
      given: 'the machine position last read before the link was lost, and the machine connected again',
      expect: {
        'position-unknown': 'the machine position is unknown until the new connection reports one',
      },
      why: {
        'position-unknown':
          'a test records its gauge length from the machine position, and a machine that reset while disconnected is somewhere else',
      },
    },
    async () => {
      useStore.setState({
        connection: 'disconnected',
        latestSample: { 'Machine Position (mm)': 25, 'Sample Position (mm)': 0 } as SampleData,
      });
      await useStore.getState().connect({ port, baud: 2_000_000 });
      expect(useStore.getState().connection).toBe('connected');
      expect(useStore.getState().latestSample).toBeNull();
    },
  );
});

describe('the latest reading', () => {
  behaviour(
    {
      id: 'store.latest-sample-taken-fresh',
      covers: 'src/store/useStore.ts#takeLatestSample',
      given: 'a connected machine whose newest reading arrived after the screens were last given one (they are given one every 250 ms)',
      expect: {
        'newest-reading': 'taking the latest reading gives the newest one, and the screens are given it too',
      },
      why: {
        'newest-reading':
          'a test plans its moves from the gauge length in that reading, so one from before a Zero length would send every move to the wrong place',
      },
    },
    async () => {
      useStore.getState().init();
      await useStore.getState().connect({ port, baud: 2_000_000 });
      const before = { 'Machine Position (mm)': 5, 'Sample Position (mm)': 5 } as SampleData;
      const zeroed = { 'Machine Position (mm)': 5, 'Sample Position (mm)': 0 } as SampleData;
      useStore.setState({ latestSample: before });
      listeners.emit([{ kind: 'sample', data: zeroed }]);
      expect(useStore.getState().takeLatestSample()).toEqual(zeroed);
      expect(useStore.getState().latestSample).toEqual(zeroed);
    },
  );
});
