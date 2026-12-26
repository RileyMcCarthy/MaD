// @vitest-environment jsdom
/**
 * What the Machine configuration section on Settings says when it has no
 * configuration to show. The device client and data folder are stood in with
 * `vi.mock`, so the store loads without a worker or a file system.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import type { FirmwareCompat, MachineConfiguration } from '@/domain';

const device = vi.hoisted(() => ({
  blockReason: null as string | null,
  readMachineConfiguration: vi.fn(),
}));

vi.mock('@/device/session', () => ({
  DEFAULT_BAUD_RATE: 2_000_000,
  deviceClient: {
    motionBlockReason: () => device.blockReason,
    readMachineConfiguration: device.readMachineConfiguration,
  },
}));
vi.mock('@/storage/DataStore', () => ({ dataStore: {} }));

const { useStore } = await import('@/store/useStore');
const { default: Config } = await import('./Config');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const fieldNamed = (label: string) =>
  [...document.querySelectorAll('label')].find((l) => l.textContent?.startsWith(label))?.querySelector('input');

const LAST_BOARD = {
  Name: 'Last board',
  'Encoder (step/mm)': 2400,
  'Servo (step/mm)': 6400,
} as unknown as MachineConfiguration;

const TOO_OLD: FirmwareCompat = { kind: 'firmwareTooOld', deviceProtocol: null, appProtocol: 4 };

describe('Machine configuration with nothing to show', () => {
  let root: Root | undefined;

  beforeEach(() => {
    device.blockReason = null;
    device.readMachineConfiguration.mockReset();
  });
  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
    useStore.setState({ connection: 'disconnected', config: null, configError: null, firmwareCompat: null });
  });

  async function mount() {
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => root!.render(createElement(Config, { embedded: true })));
  }

  behaviour(
    {
      id: 'settings.config-read-failure-shown',
      covers: 'src/ui/screens/Config.tsx#Config',
      given: 'Settings opened on a connected machine that does not answer the configuration read',
      expect: {
        'reason-shown': 'Settings says the configuration could not be read, and why',
        'not-waiting': 'Settings stops saying it is reading the configuration',
      },
    },
    async () => {
      device.readMachineConfiguration.mockRejectedValue(new Error('Timed out after 3000 ms'));
      useStore.setState({ connection: 'connected', firmwareCompat: { kind: 'ok' } });
      await mount();

      expect(byTestId('config-read-error')?.textContent).toBe(
        'The configuration could not be read: Timed out after 3000 ms',
      );
      expect(document.body.textContent).not.toContain('Reading configuration');
    },
  );

  behaviour(
    {
      id: 'settings.config-not-read-on-other-firmware',
      covers: 'src/ui/screens/Config.tsx#Config',
      given: "a new connection to firmware too old for this app, while Settings shows the last board's configuration",
      expect: {
        'last-board-gone': "the last board's values leave the screen",
        'says-why': 'Settings says the configuration is not read from this firmware, and points to the banner',
        'read-disabled': 'Read from device is disabled, and the board is never asked',
      },
      why: { 'says-why': 'firmware on another protocol lays its configuration out differently, so its values would be misread' },
    },
    async () => {
      useStore.setState({ connection: 'connected', firmwareCompat: { kind: 'ok' }, config: LAST_BOARD });
      await mount();
      expect(fieldNamed('Name')?.value).toBe('Last board');

      device.blockReason = 'The firmware is too old.';
      await act(async () => useStore.setState({ config: null, firmwareCompat: TOO_OLD }));

      expect(fieldNamed('Name')).toBeUndefined();
      expect(byTestId('config-not-read')?.textContent).toMatch(/Not read: .*protocol.*banner/);
      expect((byTestId('read-machine-config') as HTMLButtonElement).disabled).toBe(true);
      expect(device.readMachineConfiguration).not.toHaveBeenCalled();
    },
  );
});
