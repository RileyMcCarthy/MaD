// @vitest-environment jsdom
/**
 * The Test runs history: what a row shows of how a run ended and of its data,
 * and what Download data and Export CSV do to the run's record. The data
 * folder is stood in with one run record, and the device client with a fake
 * download.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import type { TestRunEntry } from '@/domain';
import type { TestRunIndexRow } from '@/storage/DataStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const folder = vi.hoisted(() => ({ run: null as unknown as TestRunEntry, csv: null as string | null }));
const device = vi.hoisted(() => ({ block: null as string | null, downloads: 0 }));

vi.mock('@/device/session', () => ({
  DEFAULT_BAUD_RATE: 2_000_000,
  deviceClient: {
    motionBlockReason: () => device.block,
    downloadTestFile: async () => {
      device.downloads += 1;
      return { success: true, csv: 'time_us,force_mN,position_nm,setpoint_nm\n0,1,2,3\n', sampleBytes: 16 };
    },
  },
}));
vi.mock('@/storage/DataStore', () => ({
  dataStore: {
    connected: true,
    getTestRunIndex: async (): Promise<TestRunIndexRow[]> => [
      {
        id: folder.run.id,
        testName: folder.run.testName,
        startedAt: folder.run.startedAt,
        status: folder.run.status,
        downloaded: folder.run.dataFilePath !== undefined,
        erasedFromMachine: folder.run.erasedFromMachineAt !== undefined,
        errorMessage: folder.run.errorMessage,
      },
    ],
    getTestRun: async () => folder.run,
    readTestCsv: async () => folder.csv,
    saveTestCsv: async (name: string, csv: string) => {
      folder.csv = csv;
      return `testRuns/${name}.csv`;
    },
    updateTestRun: async (_name: string, patch: Partial<TestRunEntry>) => {
      folder.run = { ...folder.run, ...patch };
      return true;
    },
  },
}));

const { useStore } = await import('@/store/useStore');
const { NotificationType } = await import('@/domain');
const { default: Runs } = await import('./Runs');

const button = (text: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

/** Let the screen's file and device calls settle. */
const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)));

describe('the test runs history', () => {
  let root: Root | undefined;
  beforeEach(async () => {
    device.block = null;
    device.downloads = 0;
    folder.csv = null;
    folder.run = {
      id: 'r1',
      testName: '000007',
      status: 'completed',
      gcode: ['G122'],
      sampleProfileId: 'sp',
      motionProfileId: 'mp',
      sampleProfile: { maxForce: 10, maxVelocity: 1, maxDisplacement: 5, sampleWidth: 1, sampleThickness: 1, serial: 'S' },
      motionProfile: { name: 'M', description: '', sets: [] },
      startedAt: new Date(2020, 0, 1).toISOString(),
    } as TestRunEntry;
  });
  const open = async () => {
    useStore.setState({ connection: 'connected', dataFolderReady: true, notifications: [] });
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => root?.render(createElement(MemoryRouter, null, createElement(Runs))));
    await settle();
  };
  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
  });

  behaviour(
    {
      id: 'ui.export-missing-data-file',
      covers: 'src/ui/screens/Runs.tsx#Runs',
      given: 'a completed run downloaded earlier whose data file has been deleted from the data folder, exported with Export CSV',
      expect: {
        'error-shown': 'an error notification names the run and says its data file is missing',
        'download-offered': 'the run returns to not downloaded, offering Download data again',
        'ending-kept': 'the run still reads completed',
      },
    },
    async () => {
      folder.run = { ...folder.run, dataFilePath: 'testRuns/000007.csv' };
      await open();
      await act(async () => {
        button('Export CSV')?.click();
      });
      await settle();
      const errors = useStore.getState().notifications.filter((n) => n.Type === NotificationType.ERROR);
      expect(errors.map((n) => n.Message).join('\n')).toMatch(/000007.*data file is missing/);
      expect(folder.run.dataFilePath).toBeUndefined();
      expect(folder.run.status).toBe('completed');
      expect(button('Download data')).toBeDefined();
      expect(byTestId('run-downloaded')).toBeNull();
    },
  );

  behaviour(
    {
      id: 'ui.download-keeps-how-the-run-ended',
      covers: 'src/ui/screens/Runs.tsx#Runs',
      given: 'a run the machine ended early with a reason, whose data is then downloaded with Download data',
      expect: {
        'ending-kept': 'the row and the record still say the run ended in error, with the reason',
        'downloaded-shown': 'the row also says the data is downloaded, and offers View and Export CSV',
      },
      why: { 'ending-kept': 'the export header and the history are how an operator tells a stopped run from a completed one' },
    },
    async () => {
      folder.run = { ...folder.run, status: 'error', errorMessage: 'Test aborted: motion disabled' };
      await open();
      await act(async () => {
        button('Download data')?.click();
      });
      await settle();
      expect(device.downloads).toBe(1);
      expect(folder.run).toMatchObject({ status: 'error', errorMessage: 'Test aborted: motion disabled', dataFilePath: 'testRuns/000007.csv' });
      expect(byTestId('run-ending')?.textContent).toBe('error');
      expect(byTestId('run-error')?.textContent).toBe('Test aborted: motion disabled');
      expect(byTestId('run-downloaded')?.textContent).toBe('downloaded');
      expect(button('View')).toBeDefined();
      expect(button('Export CSV')).toBeDefined();
    },
  );

  behaviour(
    {
      id: 'ui.download-refused-on-unvouched-firmware',
      covers: 'src/ui/screens/Runs.tsx#Runs',
      given: 'a completed run, and Download data pressed while connected to firmware the app cannot vouch for',
      expect: {
        'not-downloaded': 'nothing is asked of the machine and the run stays not downloaded',
        'warned-why': 'the operator is warned with the firmware banner\'s reason',
      },
      why: { 'not-downloaded': 'a recording is decoded in the app\'s sample layout, which firmware on another protocol may not share' },
    },
    async () => {
      device.block = "The machine's firmware is too old for this version of MaD Control.";
      await open();
      await act(async () => {
        button('Download data')?.click();
      });
      await settle();
      expect(device.downloads).toBe(0);
      expect(folder.run.dataFilePath).toBeUndefined();
      expect(useStore.getState().notifications.map((n) => [n.Type, n.Message])).toEqual([[NotificationType.WARN, device.block]]);
    },
  );
  behaviour(
    {
      id: 'ui.run-erased-from-machine',
      covers: 'src/ui/screens/Runs.tsx#Runs',
      given: "a run not downloaded whose data was on the machine's SD card when the card was erased",
      expect: {
        'says-gone': 'its row says its data is no longer on the machine',
        'no-download': 'Download data is not offered',
        'ending-kept': 'the run still reads how it ended',
      },
    },
    async () => {
      folder.run = { ...folder.run, erasedFromMachineAt: '2020-02-02T00:00:00.000Z' };
      await open();
      expect(byTestId('run-erased')?.textContent).toBe('not on the machine');
      expect(button('Download data')).toBeUndefined();
      expect(byTestId('run-ending')?.textContent).toBe('completed');
    },
  );
});
