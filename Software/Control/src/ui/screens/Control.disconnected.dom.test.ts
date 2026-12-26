// @vitest-environment jsdom
/**
 * The Control screen with the link down. The data folder and the device
 * client are stood in with `vi.mock`; the live charts, which need a link, are
 * left out.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/device/session', () => ({ DEFAULT_BAUD_RATE: 2_000_000, deviceClient: {} }));
vi.mock('@/storage/DataStore', () => ({
  dataStore: { connected: true, getSampleProfiles: async () => [], getMotionProfiles: async () => [] },
}));
vi.mock('@/ui/components/LiveCombinedChart', () => ({ default: () => null }));
vi.mock('@/ui/components/LiveStressStrainChart', () => ({ default: () => null }));

// The G-code preview's chart library reads the screen's pixel ratio when it loads.
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  addEventListener: () => {},
  removeEventListener: () => {},
})) as unknown as typeof window.matchMedia;

const { useStore } = await import('@/store/useStore');
const { default: Control } = await import('./Control');

describe('the Control screen without a link', () => {
  let root: Root | undefined;

  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
  });

  behaviour(
    {
      id: 'ui.control-disconnected-mid-test',
      covers: 'src/ui/screens/Control.tsx#Control',
      given: 'the link dropped while the machine was running test 000289',
      expect: {
        'test-continues-shown':
          "the test runner says 'Disconnected during 000289; the test continues on the machine. Reconnect to monitor.'",
        'run-held': 'Run test stays disabled',
      },
      why: {
        'test-continues-shown': 'the machine runs the test from its SD card, so it goes on moving the gantry while the app cannot see it',
      },
    },
    async () => {
      useStore.setState({
        connection: 'disconnected',
        machineState: null,
        latestSample: null,
        dataFolderReady: true,
        run: { testName: '000289', expectedSec: 20, phase: 'running', overdue: false },
      });
      const host = document.createElement('div');
      document.body.appendChild(host);
      root = createRoot(host);
      act(() => root?.render(createElement(Control)));
      await act(async () => {});

      expect(document.querySelector('[data-testid="run-status"]')?.textContent).toBe(
        'Disconnected during 000289; the test continues on the machine. Reconnect to monitor.',
      );
      expect(document.querySelector<HTMLButtonElement>('[data-testid="run-test"]')?.disabled).toBe(true);
    },
  );
});
