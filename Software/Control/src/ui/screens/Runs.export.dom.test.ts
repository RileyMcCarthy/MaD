// @vitest-environment jsdom
/**
 * Exporting a downloaded run from the Test runs history when its data file
 * has gone from the data folder. The data folder is stood in with one run
 * record whose CSV is missing.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import type { TestRunEntry } from '@/domain';
import type { TestRunIndexRow } from '@/storage/DataStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const folder = vi.hoisted(() => ({ run: null as unknown as TestRunEntry }));

vi.mock('@/device/session', () => ({ DEFAULT_BAUD_RATE: 2_000_000, deviceClient: {} }));
vi.mock('@/storage/DataStore', () => ({
  dataStore: {
    connected: true,
    getTestRunIndex: async (): Promise<TestRunIndexRow[]> => [
      { id: folder.run.id, testName: folder.run.testName, startedAt: folder.run.startedAt, status: folder.run.status, errorMessage: folder.run.errorMessage },
    ],
    getTestRun: async () => folder.run,
    readTestCsv: async () => null,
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

describe('exporting a run whose data file is missing', () => {
  let root: Root | undefined;
  beforeEach(async () => {
    folder.run = {
      id: 'r1',
      testName: '000007',
      status: 'downloaded',
      dataFilePath: 'testRuns/000007.csv',
      gcode: ['G122'],
      sampleProfileId: 'sp',
      motionProfileId: 'mp',
      sampleProfile: { maxForce: 10, maxVelocity: 1, maxDisplacement: 5, sampleWidth: 1, sampleThickness: 1, serial: 'S' },
      motionProfile: { name: 'M', description: '', sets: [] },
      startedAt: new Date(2020, 0, 1).toISOString(),
    } as TestRunEntry;
    useStore.setState({ connection: 'connected', dataFolderReady: true, notifications: [] });
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => root?.render(createElement(MemoryRouter, null, createElement(Runs))));
  });
  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
  });

  behaviour(
    {
      id: 'ui.export-missing-data-file',
      covers: 'src/ui/screens/Runs.tsx#Runs',
      given: 'a downloaded run whose data file has been deleted from the data folder, exported with Export CSV',
      expect: {
        'error-shown': 'an error notification names the run and says its data file is missing',
        'download-offered': 'the run returns to not downloaded, offering Download data again',
      },
    },
    async () => {
      await act(async () => {
        button('Export CSV')?.click();
        await new Promise((r) => setTimeout(r, 0));
      });
      const errors = useStore.getState().notifications.filter((n) => n.Type === NotificationType.ERROR);
      expect(errors.map((n) => n.Message).join('\n')).toMatch(/000007.*data file is missing/);
      expect(folder.run.status).toBe('completed');
      expect(button('Download data')).toBeDefined();
    },
  );
});
