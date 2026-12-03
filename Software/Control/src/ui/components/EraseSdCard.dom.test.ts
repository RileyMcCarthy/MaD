// @vitest-environment jsdom
/**
 * Erase SD card in Settings: when it can be pressed, what its dialog says
 * about the runs at risk, and the dialog while the machine erases. The data
 * folder is stood in with a run index, and the store's erase with a scripted
 * one; the device client is mocked so the store loads without a worker.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import type { TestRunIndexRow } from '@/storage/DataStore';
import type { MachineState } from '@/domain';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const folder = vi.hoisted(() => ({ connected: true, rows: [] as TestRunIndexRow[] }));

vi.mock('@/device/session', () => ({
  DEFAULT_BAUD_RATE: 2_000_000,
  deviceClient: { motionBlockReason: () => null },
}));
vi.mock('@/storage/DataStore', () => ({
  dataStore: {
    get connected() {
      return folder.connected;
    },
    getTestRunIndex: async () => folder.rows,
  },
}));

const { useStore } = await import('@/store/useStore');
const { FaultedReason, RestrictedReason } = await import('@/domain');
const { default: EraseSdCard } = await import('./EraseSdCard');

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const eraseButton = () => byTestId('erase-sd-card') as HTMLButtonElement | null;
const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)));

function row(testName: string, downloaded: boolean, erasedFromMachine = false): TestRunIndexRow {
  return { id: testName, testName, startedAt: '2020-01-01T00:00:00.000Z', status: 'completed', downloaded, erasedFromMachine };
}

function machine(patch: Partial<MachineState> = {}): MachineState {
  return {
    faultedReason: FaultedReason.NONE,
    restrictedReason: RestrictedReason.NONE,
    testRunning: false,
    motionEnabled: false,
    ...patch,
  } as MachineState;
}

describe('Erase SD card', () => {
  let root: Root | undefined;

  async function draw(state: Partial<ReturnType<typeof useStore.getState>> = {}): Promise<void> {
    useStore.setState({
      connection: 'connected',
      firmwareCompat: { kind: 'ok' },
      machineState: machine(),
      dataFolderReady: true,
      ...state,
    });
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => root?.render(createElement(EraseSdCard)));
  }

  async function openDialog(): Promise<void> {
    await act(async () => eraseButton()?.click());
    await settle();
  }

  beforeEach(() => {
    folder.connected = true;
    folder.rows = [];
  });
  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
  });

  behaviour(
    {
      id: 'ui.erase-sd-card-blocked-says-why',
      covers: 'src/ui/components/EraseSdCard.tsx#EraseSdCard',
      given: 'Settings with no connection, then with motion on, then with a test running, then with firmware not vouched for',
      expect: {
        'disabled-each-time': 'Erase SD card cannot be pressed in any of them',
        'disconnected-said': 'with no connection it says to connect first',
        'motion-said': 'with motion on it says to turn motion off first',
        'test-said': 'with a test running it says to wait for the test to finish',
        'firmware-said': 'with firmware not vouched for it points at the firmware banner',
      },
    },
    async () => {
      const cases: Array<[Partial<ReturnType<typeof useStore.getState>>, RegExp]> = [
        [{ connection: 'disconnected', machineState: null }, /^Connect to the machine/],
        [{ machineState: machine({ motionEnabled: true }) }, /^Motion is on\. Turn motion off/],
        [{ machineState: machine({ testRunning: true, motionEnabled: true }) }, /^A test is running/],
        [{ firmwareCompat: { kind: 'unanswered' } }, /banner above/],
      ];
      for (const [state, said] of cases) {
        await draw(state);
        expect(eraseButton()?.disabled).toBe(true);
        expect(byTestId('erase-sd-card-blocked')?.textContent).toMatch(said);
        act(() => root?.unmount());
        document.body.innerHTML = '';
      }
    },
  );

  behaviour(
    {
      id: 'ui.erase-sd-card-dialog-names-runs-at-risk',
      covers: 'src/ui/components/EraseSdCard.tsx#EraseSdCard',
      given:
        'a connected machine with motion off, and a data folder holding three runs not downloaded, one downloaded and one already gone from the machine, when Erase SD card is pressed',
      expect: {
        'warns-plainly': 'the dialog says every test run on the card is deleted, runs not downloaded are lost for good, and the machine configuration is kept',
        'names-runs-at-risk': 'it counts and names the three runs not downloaded',
        'other-computers': "it says runs recorded from another computer can't be checked",
        'cancel-focused': 'Cancel has the keyboard focus',
        'confirm-explicit': 'the confirming button reads Erase the SD card',
      },
    },
    async () => {
      folder.rows = [row('001203', false), row('001201', false), row('001150', true), row('001202', false), row('001100', false, true)];
      await draw();
      expect(eraseButton()?.disabled).toBe(false);
      await openDialog();
      expect(byTestId('erase-sd-card-warning')?.textContent).toBe(
        "This deletes every test run stored on the machine's SD card. Runs whose data has not been downloaded are lost for good. The machine configuration is kept.",
      );
      expect(byTestId('erase-sd-card-not-downloaded')?.textContent).toBe(
        '3 runs in this data folder have not been downloaded: 001201, 001202, 001203.',
      );
      expect(document.body.textContent).toContain("Runs recorded from another computer, or into another data folder, can't be checked.");
      expect(document.activeElement).toBe(byTestId('erase-sd-card-cancel'));
      expect(byTestId('confirm-erase-sd-card')?.textContent).toBe('Erase the SD card');
    },
  );

  behaviour(
    {
      id: 'ui.erase-sd-card-dialog-long-list-and-no-folder',
      covers: 'src/ui/components/EraseSdCard.tsx#notDownloadedText',
      given: 'the dialog with twelve runs not downloaded, then with every run downloaded, then with no data folder open',
      expect: {
        'first-ten-then-count': 'twelve runs are named up to ten, with the rest counted',
        'all-downloaded': 'with every run downloaded it says so',
        'no-folder': 'with no data folder it says the app cannot check',
      },
    },
    async () => {
      folder.rows = Array.from({ length: 12 }, (_, i) => row(`0012${String(i).padStart(2, '0')}`, false));
      await draw();
      await openDialog();
      expect(byTestId('erase-sd-card-not-downloaded')?.textContent).toBe(
        '12 runs in this data folder have not been downloaded: 001200, 001201, 001202, 001203, 001204, 001205, 001206, 001207, 001208, 001209 and 2 more.',
      );
      act(() => root?.unmount());
      document.body.innerHTML = '';

      folder.rows = [row('001150', true)];
      await draw();
      await openDialog();
      expect(byTestId('erase-sd-card-not-downloaded')?.textContent).toBe('Every run in this data folder has been downloaded.');
      act(() => root?.unmount());
      document.body.innerHTML = '';

      folder.connected = false;
      await draw({ dataFolderReady: false });
      await openDialog();
      expect(byTestId('erase-sd-card-not-downloaded')?.textContent).toBe(
        'No data folder is open, so MaD Control cannot check which runs have not been downloaded.',
      );
    },
  );

  behaviour(
    {
      id: 'ui.erase-sd-card-progress-then-closes',
      covers: 'src/ui/components/EraseSdCard.tsx#EraseSdCard',
      given: 'Erase the SD card confirmed, the machine reporting 340 files removed so far, then finishing',
      expect: {
        'progress-shown': 'the dialog shows the count of files removed so far',
        'held-open': 'while it erases, neither Cancel nor the confirming button can be pressed',
        'closes-when-done': 'the dialog closes once the erase has ended',
      },
    },
    async () => {
      let progress: (n: number) => void = () => undefined;
      let finish: () => void = () => undefined;
      await draw({
        eraseSdCard: (onProgress) =>
          new Promise((resolve) => {
            progress = onProgress;
            finish = () => resolve({ kind: 'done', filesRemoved: 2450 });
          }),
      });
      await openDialog();
      await act(async () => byTestId('confirm-erase-sd-card')?.click());
      act(() => progress(340));
      expect(byTestId('erase-sd-card-progress')?.textContent).toContain('Erasing the SD card… 340 files removed');
      expect((byTestId('erase-sd-card-cancel') as HTMLButtonElement).disabled).toBe(true);
      expect((byTestId('confirm-erase-sd-card') as HTMLButtonElement).disabled).toBe(true);
      await act(async () => finish());
      await settle();
      expect(byTestId('erase-sd-card-warning')).toBeNull();
    },
  );
});
