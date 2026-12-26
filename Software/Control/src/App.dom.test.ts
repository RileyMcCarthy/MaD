// @vitest-environment jsdom
/**
 * The shell around every screen: STOP stays on screen and usable whatever the
 * route or dialog. The device client and data folder are stood in with
 * `vi.mock`, and the Connect screen with a heading, since only the shell is
 * under test.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';

const device = vi.hoisted(() => ({ emergencyStop: vi.fn() }));

vi.mock('@/device/session', () => ({
  DEFAULT_BAUD_RATE: 2_000_000,
  deviceClient: { emergencyStop: device.emergencyStop },
}));
vi.mock('@/storage/DataStore', () => ({ dataStore: {} }));
vi.mock('./ui/screens/Connect', async () => {
  const react = await import('react');
  return { default: () => react.createElement('h1', null, 'Connect screen') };
});
vi.mock('./ui/screens/Control', async () => {
  const react = await import('react');
  return { default: () => react.createElement('h1', null, 'Control screen') };
});

const { useStore } = await import('@/store/useStore');
const { AppRoutes } = await import('./App');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

/** Press Tab (or Shift+Tab) on whatever has focus. */
function tab(shiftKey = false) {
  act(() => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true }),
    );
  });
}

/** The declarations of a stylesheet rule, by its exact selector. */
function ruleOf(css: string, selector: string): string {
  const at = css.indexOf(`\n${selector} {`);
  return at < 0 ? '' : css.slice(at, css.indexOf('}', at));
}

const zIndexOf = (rule: string) => Number(/z-index:\s*(\d+)/.exec(rule)?.[1] ?? NaN);

describe('app shell', () => {
  let root: Root | undefined;
  const offsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent');

  beforeAll(() => {
    // jsdom lays nothing out, so every element would read as hidden.
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
      configurable: true,
      get(this: HTMLElement) {
        return this.parentElement;
      },
    });
  });
  afterAll(() => {
    if (offsetParent) Object.defineProperty(HTMLElement.prototype, 'offsetParent', offsetParent);
  });
  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
    useStore.setState({ connection: 'disconnected', rebootNeeded: false, notifications: [] });
  });

  /** The app at `path`, connected. */
  function mountAt(path: string) {
    useStore.setState({ connection: 'connected' });
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    act(() => root!.render(createElement(MemoryRouter, { initialEntries: [path] }, createElement(AppRoutes))));
  }

  behaviour(
    {
      id: 'ui.stop-usable-over-dialog',
      covers: 'src/ui/components/Modal.tsx#Modal',
      given: 'a connected machine with a dialog open over the screen',
      expect: {
        'tab-reaches-stop': 'Tab moves from the dialog’s last control to STOP, and from STOP back to the dialog',
        'shift-tab-reaches-stop': 'Shift+Tab moves from the dialog’s first control to STOP',
        'click-stops': 'pressing STOP disables motion and leaves the dialog open',
      },
      why: {
        'click-stops': 'STOP is on every screen, dialogs included, and a dialog can be open while the machine moves',
      },
    },
    async () => {
      device.emergencyStop.mockReset().mockResolvedValue(true);
      useStore.setState({ rebootNeeded: true });
      mountAt('/connect');
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
      const estop = byTestId('estop')!;
      const controls = [...dialog.querySelectorAll<HTMLElement>('button:not([disabled])')];
      const first = controls[0];
      const last = controls[controls.length - 1];

      act(() => last.focus());
      tab();
      expect(document.activeElement).toBe(estop);
      tab();
      expect(document.activeElement).toBe(first);
      tab(true);
      expect(document.activeElement).toBe(estop);

      await act(async () => estop.click());
      expect(device.emergencyStop).toHaveBeenCalledTimes(1);
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    },
  );

  behaviour(
    {
      id: 'ui.unknown-route-keeps-shell',
      covers: 'src/App.tsx#AppRoutes',
      given: 'a link, followed while connected, to a page that does not exist',
      expect: {
        'lands-on-connect': 'the app shows the Connect page',
        'shell-shown': 'the sidebar and STOP stay on screen',
      },
      why: { 'shell-shown': 'the machine can be moving while the operator follows a stale bookmark' },
    },
    () => {
      mountAt('/nope');
      expect(document.querySelector('h1')?.textContent).toBe('Connect screen');
      expect(document.querySelector('.nav a.active')?.textContent).toBe('Connect');
      expect(byTestId('estop')).not.toBeNull();
    },
  );

  behaviour(
    {
      id: 'ui.old-live-address-opens-control',
      covers: 'src/App.tsx#AppRoutes',
      given: 'a bookmark to the old Live address, followed while connected',
      expect: {
        'lands-on-control': 'the app shows the Control page, with the sidebar and STOP on screen',
      },
      why: { 'lands-on-control': 'the Control page holds the live readouts and charts the Live address showed' },
    },
    async () => {
      mountAt('/live');
      // Control is loaded on demand, behind the shell's loading placeholder.
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      expect(document.querySelector('h1')?.textContent).toBe('Control screen');
      expect(document.querySelector('.nav a.active')?.textContent).toBe('Control');
      expect(byTestId('estop')).not.toBeNull();
    },
  );

  behaviour(
    {
      id: 'ui.stop-stacked-over-dialog',
      covers: 'src/styles.css',
      given: 'the app’s stylesheet',
      expect: {
        'above-backdrop': 'STOP is stacked above the dimmed backdrop of an open dialog, so a click there lands on STOP',
      },
    },
    () => {
      const css = readFileSync(join(__dirname, 'styles.css'), 'utf8');
      const stop = ruleOf(css, '[data-above-dialogs]');
      expect(stop).toMatch(/position:\s*relative/);
      expect(zIndexOf(stop)).toBeGreaterThan(zIndexOf(ruleOf(css, '.modal-overlay')));
    },
  );
});
