// @vitest-environment jsdom
/**
 * What the Reboot needed prompt says after Reboot now, by how the reboot
 * ended. The store's reboot is stood in; the device client is mocked so the
 * store loads without a worker.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import type { RebootOutcome } from '@/store/useStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/device/session', () => ({
  DEFAULT_BAUD_RATE: 2_000_000,
  deviceClient: { motionBlockReason: () => null },
}));
vi.mock('@/storage/DataStore', () => ({ dataStore: {} }));

const { useStore } = await import('@/store/useStore');
const { default: RebootPrompt } = await import('./RebootPrompt');

const text = (id: string) => document.querySelector(`[data-testid="${id}"]`)?.textContent ?? null;
const rebootNow = () => document.querySelector<HTMLButtonElement>('[data-testid="reboot-now"]');

describe('the Reboot needed prompt', () => {
  let root: Root | undefined;

  function rebootEndsAs(outcome: RebootOutcome): void {
    useStore.setState({
      connection: 'connected',
      rebootNeeded: true,
      machineState: null,
      rebootMachine: async () => outcome,
    });
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root?.render(createElement(RebootPrompt)));
  }

  async function pressRebootNow(): Promise<void> {
    await act(async () => {
      rebootNow()?.click();
      await Promise.resolve();
    });
  }

  beforeEach(() => {
    document.body.innerHTML = '';
  });
  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
  });

  behaviour(
    {
      id: 'ui.reboot-refused-says-why',
      covers: 'src/ui/components/RebootPrompt.tsx#RebootPrompt',
      given: 'Reboot now pressed, and the machine refusing the reboot because a test is busy',
      expect: {
        'says-refused': 'the prompt says the reboot was refused and to try once the test has finished',
        'can-retry': 'Reboot now stays available to try again',
      },
    },
    async () => {
      rebootEndsAs('refused');
      await pressRebootNow();
      expect(text('reboot-failed')).toBe(
        'The machine refused the reboot: a test is starting or running. Reboot once it has finished.',
      );
      expect(rebootNow()?.disabled).toBe(false);
    },
  );

  behaviour(
    {
      id: 'ui.reboot-reconnect-failed',
      covers: 'src/ui/components/RebootPrompt.tsx#RebootPrompt',
      given: 'Reboot now pressed, and the machine restarting but the app not reconnecting',
      expect: { 'says-reconnect': 'the prompt says the app could not reconnect after the reboot and how to recover' },
    },
    async () => {
      rebootEndsAs('reconnect-failed');
      await pressRebootNow();
      expect(text('reboot-failed')).toBe(
        'The app could not reconnect after the reboot. Reconnect from the Connect page, or power-cycle the machine.',
      );
    },
  );
});
