// @vitest-environment jsdom
/**
 * The test runner and the gauge length a run records. The data folder holds
 * one sample and one motion profile; the device client is stood in, and the
 * machine's position arrives through the store's latest sample.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import type { SampleData } from '@/domain';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('./GcodePreview', () => ({ default: () => null }));
vi.mock('@/device/session', () => ({ DEFAULT_BAUD_RATE: 2_000_000, deviceClient: {} }));
vi.mock('@/storage/DataStore', () => ({
  dataStore: {
    connected: true,
    getSampleProfiles: async () => [
      {
        id: 'sp',
        name: 'AL',
        createdAt: '',
        profile: { maxForce: 100, maxVelocity: 5, maxDisplacement: 10, sampleWidth: 2, sampleThickness: 1, serial: 'AL' },
      },
    ],
    getMotionProfiles: async () => [
      {
        id: 'mp',
        name: 'Pull',
        createdAt: '',
        profile: {
          name: 'Pull',
          description: '',
          sets: [
            {
              name: 'Pull',
              executions: 1,
              moves: [{ moveType: 'linear', moveParameters: { position: 5, velocity: 2, time: 0 } }],
            },
          ],
        },
      },
    ],
  },
}));

const { useStore } = await import('@/store/useStore');
const { default: TestRunner } = await import('./TestRunner');

const runButton = () => document.querySelector<HTMLButtonElement>('[data-testid="run-test"]')!;

function choose(select: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(select, value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

describe('starting a test before the machine has reported its position', () => {
  let root: Root | undefined;
  beforeEach(async () => {
    useStore.setState({
      connection: 'connected',
      dataFolderReady: true,
      latestSample: null,
      machineState: { motionEnabled: true, testRunning: false } as never,
    });
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => root?.render(createElement(TestRunner, { onChanged: () => {} })));
    const [sample, motion] = [...document.querySelectorAll('select')];
    choose(sample, 'sp');
    choose(motion, 'mp');
  });
  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
  });

  behaviour(
    {
      id: 'ui.run-waits-for-gauge-length',
      covers: 'src/ui/components/TestRunner.tsx#TestRunner',
      given: 'a connected machine with both profiles chosen, before its first position report has arrived',
      expect: {
        'run-unavailable': 'Run test cannot be pressed',
        'says-why': 'the runner says it is waiting for the machine position, which gives the gauge length',
        'run-once-known': 'Run test can be pressed once a position report arrives',
      },
      why: { 'run-unavailable': 'the gauge length recorded with the run scales its strain, and it comes from the machine position' },
    },
    () => {
      expect(runButton().disabled).toBe(true);
      expect(document.body.textContent).toContain('Waiting for the machine position');
      act(() =>
        useStore.setState({
          latestSample: { 'Machine Position (mm)': 25, 'Sample Position (mm)': 0 } as SampleData,
        }),
      );
      expect(runButton().disabled).toBe(false);
    },
  );
});
