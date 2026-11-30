/**
 * Where the live chart's history begins. The device client is stood in with
 * `vi.mock`, so the store module loads without a worker; the chart buffer is
 * the real one the store fills.
 */
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import type { SampleData } from '@/domain';

const device = vi.hoisted(() => ({
  /** What the new connection's worker decoded before the chart was listening. */
  stored: [] as SampleData[],
}));

vi.mock('@/device/session', () => ({
  DEFAULT_BAUD_RATE: 2_000_000,
  deviceClient: {
    setMotionBlock: () => undefined,
    motionBlockReason: () => null,
    connect: () => Promise.resolve(),
    getStoredSamples: () => Promise.resolve(device.stored),
    // The firmware check waits on these; the chart does not.
    readFirmwareVersion: () => new Promise<string>(() => undefined),
    readDeviceInfo: () => new Promise<null>(() => undefined),
  },
}));

vi.mock('@/storage/DataStore', () => ({ dataStore: {} }));

const { useStore, __resetStoreForTests } = await import('./useStore');
const { getLiveSeries, pushSample, resetLiveBuffer } = await import('./liveBuffer');

function reading(forceN: number): SampleData {
  return {
    'Machine Force (N)': forceN,
    'Machine Position (mm)': 10,
    'Machine Setpoint (mm)': 10,
    'Machine Commanded (mm)': 10,
    'Sample Force (N)': forceN,
    'Sample Position (mm)': 0,
  };
}

const PORT = { getInfo: () => ({ usbVendorId: 0x0403, usbProductId: 0x6015 }) } as unknown as SerialPort;

beforeEach(() => {
  __resetStoreForTests();
  resetLiveBuffer();
  device.stored = [];
});

afterEach(() => __resetStoreForTests());

describe('live chart on connect', () => {
  behaviour(
    {
      id: 'live.chart-history-starts-at-connect',
      covers: 'src/store/useStore.ts#connectOnce',
      given:
        "a live chart holding readings from an earlier connection, then a new connection that received two readings before the chart was listening",
      expect: {
        'earlier-readings-cleared': "the earlier connection's readings are cleared from the chart",
        'starts-with-own-readings': "the chart starts from the new connection's own two readings, oldest first",
      },
      why: {
        'earlier-readings-cleared':
          'the machine sends only live readings and keeps no history the app can load, so the chart describes the connection it is drawn from',
      },
    },
    async () => {
      for (let i = 0; i < 50; i++) pushSample(reading(100 + i));
      expect(getLiveSeries().length).toBe(50);

      device.stored = [reading(1), reading(2)];
      await useStore.getState().connect({ port: PORT });

      await vi.waitFor(() => expect(getLiveSeries().length).toBe(2));
      expect(Array.from(getLiveSeries().machineForce)).toEqual([1, 2]);
    },
  );
});
