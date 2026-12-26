// @vitest-environment jsdom
/**
 * Connecting from the Connect page's list of granted devices, when one of
 * them is the port the Firmware page programs through. The device client is
 * stood in with `vi.mock`, and the store's connect is a spy.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const J1 = { getInfo: () => ({ usbVendorId: 0x0403, usbProductId: 0x6015 }) } as unknown as SerialPort;

vi.mock('@/device/session', () => ({
  DEFAULT_BAUD_RATE: 2_000_000,
  deviceClient: { motionBlockReason: () => null, getPorts: async () => [J1] },
}));
vi.mock('@/storage/DataStore', () => ({ dataStore: {} }));

const { useStore } = await import('@/store/useStore');
const { default: Connect } = await import('./Connect');

const connect = vi.fn(async () => undefined);
const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe('connecting to the programming port', () => {
  let root: Root | undefined;

  beforeEach(async () => {
    (globalThis as { SerialPort?: unknown }).SerialPort ??= class {};
    localStorage.setItem('mad.flashPort', JSON.stringify({ vendorId: 0x0403, productId: 0x6015, index: 0 }));
    connect.mockClear();
    useStore.setState({ connection: 'disconnected', connect });
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(Connect));
      await Promise.resolve();
    });
  });

  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
    localStorage.clear();
  });

  behaviour(
    {
      id: 'ui.programming-port-connect-confirmed',
      covers: 'src/ui/screens/Connect.tsx#Connect',
      given: "Connect pressed on the granted device the Firmware page programs through",
      expect: {
        'asks-first': 'the app asks first, saying that opening this port restarts the machine, and opens nothing',
        'connects-on-confirm': 'confirming connects to that port',
      },
      why: { 'asks-first': "the programming port's DTR line resets the board, which would stop a running machine" },
    },
    async () => {
      await act(async () => {
        byTestId('connect-granted')?.click();
        await Promise.resolve();
      });
      expect(connect).not.toHaveBeenCalled();
      expect(byTestId('programming-port-warning')?.textContent).toMatch(/restarts the machine/);

      await act(async () => {
        byTestId('connect-programming-port')?.click();
        await Promise.resolve();
      });
      expect(connect).toHaveBeenCalledWith({ port: J1, baud: 2_000_000 });
    },
  );
});

describe('disconnecting while a test runs', () => {
  let root: Root | undefined;
  const disconnect = vi.fn(async () => undefined);
  const emergencyStop = vi.fn(async () => undefined);
  const setMotionEnabled = vi.fn(async () => ({ outcome: 'accepted' as const }));

  beforeEach(async () => {
    (globalThis as { SerialPort?: unknown }).SerialPort ??= class {};
    disconnect.mockClear();
    emergencyStop.mockClear();
    setMotionEnabled.mockClear();
    useStore.setState({
      connection: 'connected',
      disconnect,
      emergencyStop,
      setMotionEnabled,
      run: null,
      machineState: { testRunning: true, motionEnabled: true } as never,
    });
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(Connect));
      await Promise.resolve();
    });
  });

  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
    useStore.setState({ connection: 'disconnected', machineState: null });
  });

  behaviour(
    {
      id: 'ui.disconnect-during-test-confirmed',
      covers: 'src/ui/screens/Connect.tsx#Connect',
      given: 'Disconnect pressed while the machine reports a test running',
      expect: {
        'asks-first':
          'the app asks first, saying the test keeps running on the machine and is followed again after reconnecting, and keeps the link open',
        'disconnects-on-confirm': 'confirming disconnects, and sends nothing that stops the test',
      },
      why: {
        'asks-first': 'an operator may expect Disconnect to stop the machine, which runs the test from its SD card',
      },
    },
    async () => {
      await act(async () => {
        byTestId('disconnect')?.click();
        await Promise.resolve();
      });
      expect(disconnect).not.toHaveBeenCalled();
      const warning = byTestId('disconnect-test-warning')?.textContent ?? '';
      expect(warning).toMatch(/keeps running on the machine/);
      expect(warning).toMatch(/follows the run again/);

      await act(async () => {
        byTestId('confirm-disconnect')?.click();
        await Promise.resolve();
      });
      expect(disconnect).toHaveBeenCalledTimes(1);
      expect(emergencyStop).not.toHaveBeenCalled();
      expect(setMotionEnabled).not.toHaveBeenCalled();
    },
  );

  behaviour(
    {
      id: 'ui.disconnect-idle-immediate',
      covers: 'src/ui/screens/Connect.tsx#Connect',
      given: 'Disconnect pressed while the machine reports no test running',
      expect: { 'disconnects-at-once': 'the link closes without a question' },
    },
    async () => {
      act(() => useStore.setState({ machineState: { testRunning: false, motionEnabled: false } as never }));
      await act(async () => {
        byTestId('disconnect')?.click();
        await Promise.resolve();
      });
      expect(byTestId('disconnect-test-warning')).toBeNull();
      expect(disconnect).toHaveBeenCalledTimes(1);
    },
  );
});
