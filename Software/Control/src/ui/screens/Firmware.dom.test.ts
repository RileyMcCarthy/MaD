// @vitest-environment jsdom
/**
 * The Firmware screen around a flash: whether it lets one start, and what it
 * reports once the board is back. The device client, the release list and the
 * flash itself are stood in with `vi.mock`; the flash stand-in plays the
 * reconnect through the store.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { CHECKING, FaultedReason, RestrictedReason, type MachineState } from '@/domain';
import type { FirmwareManifestEntry } from '@/firmware/release';
import type { FlashWithSessionDeps } from '@/firmware/flashWithSession';
import type { ProgramResult } from '@/firmware/program';

/** The programming port (J1) and the control port the session holds. */
const J1 = { getInfo: () => ({ usbVendorId: 0x0403, usbProductId: 0x6015 }) } as unknown as SerialPort;
const CONTROL = { getInfo: () => ({ usbVendorId: 0x0403, usbProductId: 0x6001 }) } as unknown as SerialPort;

const RELEASE: FirmwareManifestEntry = {
  tag: 'firmware-v0.15',
  version: '0.15',
  assetName: 'MaD-Firmware-0.15.bin',
  size: 300_000,
  sha256: '00',
  publishedAt: null,
  htmlUrl: 'https://example.invalid/release',
  path: 'firmware/MaD-Firmware-0.15.bin',
  protocolVersion: 4,
};

const fakes = vi.hoisted(() => ({
  flashWithSession: vi.fn(),
  fetchReleaseImage: vi.fn(),
}));

vi.mock('@/device/session', () => ({
  DEFAULT_BAUD_RATE: 2_000_000,
  deviceClient: {
    getPorts: async () => [CONTROL, J1],
    heldPort: () => CONTROL,
  },
}));
vi.mock('@/storage/DataStore', () => ({ dataStore: {} }));
vi.mock('@/firmware/flashWithSession', () => ({ flashWithSession: fakes.flashWithSession }));
vi.mock('@/firmware/release', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/firmware/release')>()),
  fetchFirmwareManifest: async () => ({ releases: [RELEASE] }),
  recommendedRelease: () => RELEASE,
  fetchReleaseImage: fakes.fetchReleaseImage,
}));

const { useStore } = await import('@/store/useStore');
const { default: Firmware } = await import('./Firmware');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const byTestId = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);

const machine = (testRunning: boolean): MachineState => ({
  faultedReason: FaultedReason.NONE,
  restrictedReason: RestrictedReason.NONE,
  testRunning,
  motionEnabled: true,
});

describe('Firmware screen', () => {
  let root: Root | undefined;

  beforeEach(() => {
    fakes.flashWithSession.mockReset().mockResolvedValue(undefined);
    fakes.fetchReleaseImage.mockReset().mockResolvedValue(new Uint8Array(RELEASE.size));
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    // The session holds the control port, where its firmware reported this app's protocol.
    useStore.setState({ firmwareCompat: { kind: 'ok' } });
  });
  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
    useStore.setState({ connection: 'disconnected', machineState: null, firmwareVersion: null, firmwareCompat: null });
    vi.restoreAllMocks();
  });

  /** Flash the recommended release, image `image`; the flash ends with the
   *  board back on its control port and its firmware check under way. */
  async function installRecommended(image: Uint8Array) {
    fakes.fetchReleaseImage.mockResolvedValue(image);
    fakes.flashWithSession.mockImplementation(async (deps: FlashWithSessionDeps<SerialPort, ProgramResult>) => {
      deps.onDone({ romVersion: 'G', imageBytes: image.byteLength + 496 });
      useStore.setState({ connection: 'connected', firmwareCompat: CHECKING, firmwareVersion: null });
    });
    await act(async () => byTestId('install-recommended')!.click());
  }

  /** The board answers the firmware check with `version`. */
  async function boardReports(version: string) {
    await act(async () => useStore.setState({ firmwareVersion: version, firmwareCompat: { kind: 'ok' } }));
  }

  const statusLine = () => byTestId('flash-status');

  /** The Firmware screen, connected to a board on `firmware`, once the release list and the ports are in. */
  async function mount(state: MachineState, firmware: string | null = null) {
    useStore.setState({ connection: 'connected', machineState: state, firmwareVersion: firmware });
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => root!.render(createElement(Firmware)));
  }

  behaviour(
    {
      id: 'flash.locked-while-test-runs',
      covers: 'src/ui/screens/Firmware.tsx#Firmware',
      given: 'a connected machine running a test, with a recommended release and a programming port ready',
      expect: {
        'buttons-disabled': 'Install recommended firmware and Write to flash are both disabled',
        'says-why': 'the screen says a test is running and that flashing would restart the machine and end it',
      },
      why: { 'buttons-disabled': 'a flash resets the board, which ends the test mid-run' },
    },
    async () => {
      await mount(machine(true));
      expect(byTestId('install-recommended')?.disabled).toBe(true);
      expect(byTestId('flash-firmware')?.disabled).toBe(true);
      expect(byTestId('flash-blocked')?.textContent).toMatch(/test is running.*restarts the machine/i);
    },
  );

  behaviour(
    {
      id: 'flash.refused-when-test-starts',
      covers: 'src/ui/screens/Firmware.tsx#Firmware',
      given:
        'a test that starts while the recommended release downloads, after Install recommended firmware was pressed on an idle machine',
      expect: {
        'not-flashed': 'the board is never flashed',
        'says-why': 'the screen reports that a test is running',
      },
    },
    async () => {
      let release: (image: Uint8Array) => void = () => {};
      fakes.fetchReleaseImage.mockReturnValue(new Promise<Uint8Array>((resolve) => (release = resolve)));
      await mount(machine(false));
      expect(byTestId('install-recommended')?.disabled).toBe(false);

      await act(async () => byTestId('install-recommended')!.click());
      act(() => useStore.setState({ machineState: machine(true) }));
      await act(async () => release(new Uint8Array(RELEASE.size)));

      expect(fakes.flashWithSession).not.toHaveBeenCalled();
      expect(byTestId('flash-status')?.textContent).toMatch(/test is running/i);
    },
  );

  behaviour(
    {
      id: 'flash.screen-confirms-by-board-version',
      covers: 'src/ui/screens/Firmware.tsx#Firmware',
      given:
        'a flash of the recommended release, after which the board comes back on its control port reporting the version the release carries',
      expect: {
        'checks-first': 'until the board answers, the screen says it is checking which firmware the board runs',
        written: 'once the board has answered, the screen reports the flash as written, naming the firmware the board now runs',
      },
    },
    async () => {
      await mount(machine(false), 'hil-7de1132');
      await installRecommended(new TextEncoder().encode('code\x000.15\x00code'));
      expect(statusLine()?.textContent).toBe('Checking which firmware the board now runs…');

      await boardReports('0.15');
      expect(statusLine()?.textContent).toMatch(/^Wrote .* The board now runs firmware 0\.15\.$/);
      expect(statusLine()?.classList.contains('error')).toBe(false);
    },
  );

  behaviour(
    {
      id: 'flash.screen-reports-flash-not-taken',
      covers: 'src/ui/screens/Firmware.tsx#Firmware',
      given:
        'a flash of the recommended release, after which the board comes back on its control port still reporting other firmware',
      expect: {
        failed: "the screen reports a failure: the new firmware did not reach the board's flash",
        'never-written': 'it never says the flash was written',
      },
      why: { failed: "the board's flash loader acknowledges nothing, so an upload that never reached the chip ends like one that did" },
    },
    async () => {
      await mount(machine(false), 'hil-7de1132');
      await installRecommended(new TextEncoder().encode('code\x000.15\x00code'));
      await boardReports('hil-7de1132');
      expect(statusLine()?.classList.contains('error')).toBe(true);
      expect(statusLine()?.textContent).toMatch(/^The new firmware did not reach the board's flash/);
      expect(statusLine()?.textContent).not.toMatch(/Wrote/);
    },
  );

  behaviour(
    {
      id: 'flash.screen-reinstall-unproven',
      covers: 'src/ui/screens/Firmware.tsx#Firmware',
      given:
        'a flash of the recommended release onto a board already running that version, after which the board reports it again',
      expect: {
        'sent-only': 'the screen says the image was sent and the board runs that version, as it did before',
      },
      why: {
        'sent-only': 'an upload that never reached the chip leaves the board on the firmware it had, which here is the same version',
      },
    },
    async () => {
      await mount(machine(false), '0.15');
      await installRecommended(new TextEncoder().encode('code\x000.15\x00code'));
      await boardReports('0.15');
      expect(statusLine()?.classList.contains('error')).toBe(false);
      expect(statusLine()?.textContent).toMatch(
        /^Sent .* bytes to the board's flash loader\. The board runs firmware 0\.15, the version it ran before the flash/,
      );
    },
  );

  behaviour(
    {
      id: 'flash.held-port-not-proven-control-not-passed-over',
      covers: 'src/ui/screens/Firmware.tsx#Firmware',
      given:
        'a session holding one of two granted ports, on firmware that reports no protocol there (0.14 or earlier, which speaks on the programming port)',
      expect: {
        'no-port-offered': 'no programming port is offered, and Write to flash is disabled',
        'says-why': 'the screen says to disconnect and flash the port the app holds, which may be the programming port',
      },
      why: { 'no-port-offered': 'the other port is then the control adapter, which has no reset line to the board' },
    },
    async () => {
      useStore.setState({ firmwareCompat: { kind: 'firmwareTooOld', deviceProtocol: null, appProtocol: 5 } });
      await mount(machine(false), '0.14');
      expect(byTestId('flash-target')?.textContent).toMatch(/may be the programming port.*disconnect on the Connect page, then flash it/);
      expect(byTestId('flash-firmware')?.disabled).toBe(true);
    },
  );
});
