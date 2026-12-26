// @vitest-environment jsdom
/**
 * When the app reconnects on its own at startup. The device client and the
 * data folder are stood in with `vi.mock`, so no worker, port or folder exists.
 */
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';

const port = vi.hoisted(() => ({ getInfo: () => ({ usbVendorId: 0x0403, usbProductId: 0x6015 }) }));
const device = vi.hoisted(() => ({ connects: 0 }));
const folder = vi.hoisted(() => ({ connected: false, needsPermission: true }));

vi.mock('@/device/session', () => ({
  DEFAULT_BAUD_RATE: 2_000_000,
  deviceClient: {
    subscribe: () => () => {},
    setMotionBlock: () => {},
    motionBlockReason: () => null,
    getPorts: async () => [port],
    connect: async () => {
      device.connects += 1;
    },
    getStoredSamples: async () => [],
  },
}));
vi.mock('@/storage/DataStore', () => ({
  dataStore: {
    restoreDirectory: async () => undefined,
    requestPermission: async () => {
      folder.connected = true;
      folder.needsPermission = false;
    },
    get connected() {
      return folder.connected;
    },
    get needsPermission() {
      return folder.needsPermission;
    },
    directoryName: 'MaD data',
  },
}));
vi.mock('@/diagnostics/github', () => ({ loadToken: async () => undefined }));
vi.mock('./firmwareCheck', () => ({ checkConnectedFirmware: async () => undefined }));

const { useStore, __resetStoreForTests } = await import('./useStore');

/** Let the startup's chained promises settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  __resetStoreForTests();
  device.connects = 0;
  folder.connected = false;
  folder.needsPermission = true;
  localStorage.setItem('mad.serialPref', JSON.stringify({ baud: 2_000_000, vendorId: 0x0403, productId: 0x6015 }));
});
afterEach(() => {
  __resetStoreForTests();
  localStorage.clear();
});

behaviour(
  {
    id: 'store.auto-connect-waits-for-data-folder',
    covers: 'src/store/useStore.ts#autoConnectOnceFolderOpen',
    given:
      'the app starting with its last control port still granted, and a remembered data folder the browser needs permission for again',
    expect: {
      'held-while-gated': 'the machine is not connected while the data folder screen is shown',
      'connects-once-granted': 'once the operator allows the folder, the app connects to the remembered port',
    },
    why: {
      'held-while-gated':
        'the data folder screen replaces the whole app, STOP and the machine state included, so a machine connected then would be out of sight',
    },
  },
  async () => {
    useStore.getState().init();
    await settle();
    expect(useStore.getState().dataFolderChecked).toBe(true);
    expect(device.connects).toBe(0);
    expect(useStore.getState().connection).toBe('disconnected');

    await useStore.getState().grantDataFolder();
    await settle();
    expect(device.connects).toBe(1);
  },
);

behaviour(
  {
    id: 'store.auto-connect-with-open-folder',
    covers: 'src/store/useStore.ts#autoConnectOnceFolderOpen',
    given: 'the app starting with its last control port still granted and its data folder opening without a prompt',
    expect: {
      'connects-at-start': 'the app connects to the remembered port once, without a click',
    },
  },
  async () => {
    folder.connected = true;
    folder.needsPermission = false;
    useStore.getState().init();
    await settle();
    await settle();
    expect(device.connects).toBe(1);
  },
);
