/**
 * Erasing the machine's SD card from the store: what the operator is told,
 * and what the data folder records, by how the erase ends. The device client
 * and the data folder are stood in with `vi.mock`.
 */
import { beforeEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { NACK_REASON } from '@/protocol/generated/protoemb';
import type { CommandResult } from '@/device/events';
import type { SdCardEraseStatus } from '@/domain';

const device = vi.hoisted(() => ({
  block: null as string | null,
  erase: vi.fn<() => Promise<CommandResult>>(),
  status: vi.fn<() => Promise<SdCardEraseStatus>>(),
}));
const folder = vi.hoisted(() => ({
  connected: true,
  marked: [] as string[],
  mark: vi.fn<(at: string) => Promise<string[]>>(),
}));

vi.mock('@/device/session', () => ({
  DEFAULT_BAUD_RATE: 2_000_000,
  deviceClient: {
    subscribe: () => () => {},
    setMotionBlock: () => {},
    motionBlockReason: () => device.block,
    connect: async () => {},
    getStoredSamples: async () => [],
    readFirmwareVersion: () => new Promise(() => undefined),
    eraseSdCard: device.erase,
    readSdCardEraseStatus: device.status,
  },
}));
vi.mock('@/storage/DataStore', () => ({
  dataStore: {
    get connected() {
      return folder.connected;
    },
    markRunsErasedFromMachine: folder.mark,
  },
}));

const { useStore, __resetStoreForTests } = await import('./useStore');
const { NotificationType } = await import('@/domain');

const port = { getInfo: () => ({}) } as unknown as SerialPort;
const toasts = () => useStore.getState().notifications.map((n) => ({ type: n.Type, message: n.Message }));

beforeEach(async () => {
  __resetStoreForTests();
  device.block = null;
  device.erase.mockReset();
  device.status.mockReset();
  folder.connected = true;
  folder.mark.mockReset();
  folder.mark.mockResolvedValue(['001201', '001202', '001203']);
  await useStore.getState().connect({ port });
  useStore.setState({ notifications: [] });
});

describe('erasing the SD card from the app', () => {
  behaviour(
    {
      id: 'store.sd-card-erase-done-marks-runs',
      covers: 'src/store/useStore.ts',
      given: 'an erase the machine finishes, with three runs in the data folder not downloaded',
      expect: {
        'ends-done': 'the erase ends done, with the count of files the machine removed',
        'runs-marked': 'the data folder marks the runs not downloaded as no longer on the machine',
        'operator-told': 'a warning says how many runs of this data folder had not been downloaded and that their data is gone',
        'history-refreshed': 'the history is told its runs changed',
      },
    },
    async () => {
      device.erase.mockResolvedValue({ outcome: 'accepted' });
      device.status.mockResolvedValue({ state: 'done', filesRemoved: 2450 });
      const before = useStore.getState().runsChangedAt;
      const outcome = await useStore.getState().eraseSdCard(() => undefined);
      expect(outcome).toEqual({ kind: 'done', filesRemoved: 2450 });
      expect(folder.mark).toHaveBeenCalledTimes(1);
      expect(toasts()).toEqual([
        {
          type: NotificationType.WARN,
          message: '3 runs in this data folder had not been downloaded; their data is no longer on the machine.',
        },
      ]);
      expect(useStore.getState().runsChangedAt).toBeGreaterThan(before);
    },
  );

  behaviour(
    {
      id: 'store.sd-card-erase-refused-says-why',
      covers: 'src/store/useStore.ts',
      given: 'an erase the machine refuses because motion is on',
      expect: {
        'error-with-reason': "an error says the card was not erased, with the machine's reason",
        'runs-untouched': 'no run in the data folder is marked',
      },
    },
    async () => {
      device.erase.mockResolvedValue({ outcome: 'refused', reason: NACK_REASON.MOTION_ENABLED });
      expect(await useStore.getState().eraseSdCard(() => undefined)).toEqual({
        kind: 'refused',
        reason: NACK_REASON.MOTION_ENABLED,
      });
      expect(toasts()).toEqual([
        {
          type: NotificationType.ERROR,
          message: 'The machine did not erase its SD card. Motion is on. Turn motion off first.',
        },
      ]);
      expect(folder.mark).not.toHaveBeenCalled();
    },
  );

  behaviour(
    {
      id: 'store.sd-card-erase-withheld-for-firmware',
      covers: 'src/store/useStore.ts',
      given: "firmware not shown to speak the app's protocol, and an erase asked for",
      expect: {
        'withheld': "the erase is withheld with the firmware banner's reason",
        'not-sent': 'no erase request reaches the machine',
      },
    },
    async () => {
      device.block = 'firmware too old';
      expect(await useStore.getState().eraseSdCard(() => undefined)).toEqual({
        kind: 'withheld',
        why: 'firmware too old',
      });
      expect(device.erase).not.toHaveBeenCalled();
    },
  );

  behaviour(
    {
      id: 'store.sd-card-erase-failed-leaves-runs',
      covers: 'src/store/useStore.ts',
      given: 'an erase the machine stops at a file its card would not remove',
      expect: {
        'ends-failed': 'the erase ends failed',
        'runs-untouched': "no run in the data folder is marked, since which runs are gone is not known",
        'machine-tells': "the app adds nothing to the machine's own notification",
      },
    },
    async () => {
      device.erase.mockResolvedValue({ outcome: 'accepted' });
      device.status.mockResolvedValue({ state: 'failed', filesRemoved: 4 });
      expect(await useStore.getState().eraseSdCard(() => undefined)).toEqual({ kind: 'failed', filesRemoved: 4 });
      expect(folder.mark).not.toHaveBeenCalled();
      expect(toasts()).toEqual([]);
    },
  );
});
