/**
 * The store's machine configuration: the two guards for firmware it cannot
 * drive (a configuration laid out for another protocol is neither read nor
 * overwritten), why a read brought nothing back, and what a new connection
 * forgets. The device client and data folder are stood in with `vi.mock`, so
 * the store module loads without a worker or a file system.
 */
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { subscribeLog, type LogEntry } from '@/diagnostics/log';
import { NotificationType, type MachineConfiguration } from '@/domain';

const device = vi.hoisted(() => ({
  blockReason: null as string | null,
  readMachineConfiguration: vi.fn(),
  writeMachineConfiguration: vi.fn(),
  connect: vi.fn(),
  zeroForce: vi.fn(),
  zeroLength: vi.fn(),
}));

vi.mock('@/device/session', () => ({
  DEFAULT_BAUD_RATE: 2_000_000,
  deviceClient: {
    motionBlockReason: () => device.blockReason,
    readMachineConfiguration: device.readMachineConfiguration,
    writeMachineConfiguration: device.writeMachineConfiguration,
    connect: device.connect,
    zeroForce: device.zeroForce,
    zeroLength: device.zeroLength,
    setMotionBlock: () => undefined,
    getStoredSamples: async () => [],
    // The board never answers the firmware check: only the moment the
    // connection opens is under test.
    readFirmwareVersion: () => new Promise(() => undefined),
  },
}));

vi.mock('@/storage/DataStore', () => ({ dataStore: {} }));

const { useStore, __resetStoreForTests } = await import('./useStore');

const REASON = 'This firmware is too old for this app.';
const ON_BOARD = { name: 'on the board' } as unknown as MachineConfiguration;
const EDITED = { name: 'edited' } as unknown as MachineConfiguration;

let logged: LogEntry[] = [];
let stopLog: () => void = () => {};

beforeEach(() => {
  __resetStoreForTests();
  device.blockReason = null;
  device.readMachineConfiguration.mockReset().mockResolvedValue(ON_BOARD);
  device.writeMachineConfiguration.mockReset().mockResolvedValue({ outcome: 'accepted' });
  useStore.setState({ config: null, bootConfig: null, error: null, notifications: [] });
  logged = [];
  stopLog = subscribeLog((e) => void logged.push(e));
});

afterEach(() => {
  stopLog();
  __resetStoreForTests();
});

describe('zeroing guard', () => {
  behaviour(
    {
      id: 'store.zero-refused-on-other-firmware',
      covers: 'src/store/useStore.ts',
      given: 'a board connected whose firmware the app cannot vouch for, and Zero force then Zero length pressed',
      expect: {
        'not-sent': 'neither zero is sent to the board',
        'warned-why': 'the operator is warned, with the firmware banner\'s reason, each time',
      },
      why: { 'not-sent': 'the commands that zero the readings may mean something else to firmware on another protocol' },
    },
    async () => {
      device.blockReason = REASON;
      await useStore.getState().zeroForce();
      await useStore.getState().zeroLength();
      expect(device.zeroForce).not.toHaveBeenCalled();
      expect(device.zeroLength).not.toHaveBeenCalled();
      expect(useStore.getState().notifications.map((n) => [n.Type, n.Message])).toEqual([
        [NotificationType.WARN, REASON],
        [NotificationType.WARN, REASON],
      ]);
    },
  );
});

describe('configuration guards', () => {
  behaviour(
    {
      id: 'store.config-refused-on-other-firmware',
      covers: 'src/store/useStore.ts',
      given: "a board connected whose firmware the app cannot drive, and a machine configuration already on screen",
      expect: {
        'not-read': "refreshing the configuration never asks the board for it, and the one on screen stays",
        'not-saved':
          'saving a configuration never sends it to the board, resolves false, and warns the operator why',
      },
      why: {
        'not-read':
          'firmware on another protocol lays its configuration out differently, so every value read from it would be wrong',
        'not-saved': 'a configuration written in this layout would overwrite the other firmware\'s with misplaced values',
      },
    },
    async () => {
      device.blockReason = REASON;
      useStore.setState({ config: EDITED });

      await useStore.getState().refreshConfig();
      expect(device.readMachineConfiguration).not.toHaveBeenCalled();
      expect(useStore.getState().config).toBe(EDITED);

      expect(await useStore.getState().saveConfig(ON_BOARD)).toEqual({ outcome: 'withheld', why: REASON });
      expect(device.writeMachineConfiguration).not.toHaveBeenCalled();
      expect(useStore.getState().config).toBe(EDITED);
      expect(logged).toContainEqual(
        expect.objectContaining({ level: 'warn', cat: 'store', tag: 'save-config-refused', msg: REASON }),
      );
      expect(useStore.getState().notifications).toContainEqual(
        expect.objectContaining({ Type: NotificationType.WARN, Message: REASON }),
      );
    },
  );

  behaviour(
    {
      id: 'store.config-allowed-on-matching-firmware',
      covers: 'src/store/useStore.ts',
      given: "a board connected whose firmware the app can drive",
      expect: {
        read: 'refreshing the configuration reads it from the board and shows it',
        saved: 'saving a configuration sends it to the board and shows it once the board accepts it',
      },
    },
    async () => {
      await useStore.getState().refreshConfig();
      expect(device.readMachineConfiguration).toHaveBeenCalledTimes(1);
      expect(useStore.getState().config).toBe(ON_BOARD);

      expect(await useStore.getState().saveConfig(EDITED)).toEqual({ outcome: 'accepted' });
      expect(device.writeMachineConfiguration).toHaveBeenCalledWith(EDITED);
      expect(useStore.getState().config).toBe(EDITED);
      expect(logged.some((e) => e.tag === 'save-config-refused')).toBe(false);
    },
  );

  behaviour(
    {
      id: 'store.config-read-failure-kept',
      covers: 'src/store/useStore.ts',
      given: 'a board whose firmware the app can drive, a configuration on screen, and a re-read the board does not answer',
      expect: {
        'reason-kept': 'the reason the read failed is kept for the Settings screen',
        'config-kept': 'the configuration on screen stays',
        'cleared-by-next-read': 'the next read that succeeds clears the reason',
      },
    },
    async () => {
      useStore.setState({ config: EDITED });
      device.readMachineConfiguration.mockRejectedValueOnce(new Error('Timed out after 3000 ms'));

      await useStore.getState().refreshConfig();
      expect(useStore.getState().configError).toBe('The configuration could not be read: Timed out after 3000 ms');
      expect(useStore.getState().config).toBe(EDITED);
      expect(useStore.getState().error).toBeNull();

      await useStore.getState().refreshConfig();
      expect(useStore.getState().configError).toBeNull();
      expect(useStore.getState().config).toBe(ON_BOARD);
    },
  );
});

describe('logging a configuration write', () => {
  behaviour(
    {
      id: 'store.config-write-logs-text-by-length',
      covers: 'src/store/useStore.ts',
      given: 'a configuration written with a new machine name and a new Position Max',
      expect: {
        'name-by-length': 'the log gives the old and new name by their length only',
        'number-by-value': 'the log gives the old and new Position Max by value',
      },
      why: { 'name-by-length': 'the log goes into bug reports, which become public issues' },
    },
    async () => {
      const before = { Name: 'Default', 'Position Max (mm)': 100 } as unknown as MachineConfiguration;
      const after = { Name: 'HILSECRET789', 'Position Max (mm)': 120 } as unknown as MachineConfiguration;
      useStore.setState({ config: before });

      await useStore.getState().saveConfig(after);

      const entry = logged.find((e) => e.tag === 'saveConfig' && e.data?.changedCount === 2);
      expect(JSON.stringify(entry)).not.toContain('HILSECRET789');
      expect(JSON.stringify(entry)).not.toContain('Default');
      expect(entry?.data?.Name).toBe('7 characters→12 characters');
      expect(entry?.data?.['Position Max (mm)']).toBe('100→120');
    },
  );
});

describe('the configuration the machine runs', () => {
  behaviour(
    {
      id: 'store.boot-config-kept-until-restart',
      covers: 'src/store/useStore.ts',
      given: 'the board reporting its configuration, then a new one written to it and read back, with no restart between',
      expect: {
        'read-is-running': 'the configuration read before the write is the one the machine runs',
        'write-not-running': 'after the write, the machine is still taken to run the configuration it started with',
        'editor-shows-written': 'the editor shows the configuration written',
      },
      why: {
        'write-not-running':
          'the machine loads its configuration only when it starts, so checks that compute from it must use the one it started with until it restarts',
      },
    },
    async () => {
      await useStore.getState().refreshConfig();
      expect(useStore.getState().bootConfig).toBe(ON_BOARD);

      await useStore.getState().saveConfig(EDITED);
      device.readMachineConfiguration.mockResolvedValue(EDITED);
      await useStore.getState().refreshConfig();
      expect(useStore.getState().bootConfig).toBe(ON_BOARD);
      expect(useStore.getState().config).toBe(EDITED);
    },
  );
});

describe('a new connection', () => {
  behaviour(
    {
      id: 'store.connect-forgets-last-board',
      covers: 'src/store/useStore.ts',
      given:
        'a configuration, sample profile, firmware version and configuration read failure from the last connection, and a new connection opening',
      expect: {
        forgotten: 'none of them is shown for the new connection until its board reports its own',
      },
      why: {
        forgotten: 'the new connection may be another board, or the same one on new firmware',
      },
    },
    async () => {
      let opened: () => void = () => undefined;
      device.connect.mockReturnValueOnce(new Promise<void>((resolve) => (opened = resolve)));
      useStore.setState({
        config: ON_BOARD,
        configError: 'The configuration could not be read: Timed out after 3000 ms',
        sampleProfile: { name: 'last sample' } as never,
        firmwareVersion: '0.14',
      });
      const port = { getInfo: () => ({}) } as unknown as SerialPort;

      const connecting = useStore.getState().connect({ port });
      const s = useStore.getState();
      expect(s.connection).toBe('connecting');
      expect([s.config, s.configError, s.sampleProfile, s.firmwareVersion]).toEqual([null, null, null, null]);

      opened();
      await connecting;
    },
  );

  behaviour(
    {
      id: 'store.config-read-outlived-dropped',
      covers: 'src/store/useStore.ts',
      given: 'a configuration read the operator asked for, whose answer arrives after a new connection has opened',
      expect: {
        'answer-dropped': 'the answer is dropped, and the new connection shows only what its own board reports',
        'failure-dropped': 'a failure arriving that late is dropped as well',
      },
      why: { 'answer-dropped': 'the new connection may be another board, or the same one on new firmware' },
    },
    async () => {
      const port = { getInfo: () => ({}) } as unknown as SerialPort;
      device.connect.mockResolvedValue(undefined);
      let answer: (config: MachineConfiguration) => void = () => undefined;
      let fail: (err: Error) => void = () => undefined;
      device.readMachineConfiguration
        .mockReturnValueOnce(new Promise<MachineConfiguration>((resolve) => (answer = resolve)))
        .mockReturnValueOnce(new Promise<MachineConfiguration>((_, reject) => (fail = reject)));

      const answered = useStore.getState().refreshConfig();
      await useStore.getState().connect({ port });
      answer(ON_BOARD);
      await answered;
      expect(useStore.getState().config).toBeNull();

      const failed = useStore.getState().refreshConfig();
      await useStore.getState().connect({ port });
      fail(new Error('Timed out after 3000 ms'));
      await failed;
      expect(useStore.getState().configError).toBeNull();
    },
  );
});
