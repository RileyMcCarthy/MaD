// @vitest-environment jsdom
/**
 * Toasts: what a click on one records, and how long each stays. The device
 * client and data folder are stood in with `vi.mock`, so the store loads
 * without a worker or a file system; time runs on fake timers.
 */
import { createElement } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { setLogFilter, subscribeLog, type LogEntry } from '../diagnostics/log';
import { trackUserActions } from '../diagnostics/actions';
import { NotificationType } from '../domain/types';

vi.mock('@/device/session', () => ({ DEFAULT_BAUD_RATE: 2_000_000, deviceClient: {} }));
vi.mock('@/storage/DataStore', () => ({ dataStore: {} }));

const { useStore } = await import('@/store/useStore');
const { default: Toast, Toasts } = await import('./Toast');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The messages of the toasts on screen, oldest first. */
const shown = () => [...document.querySelectorAll('.toast')].map((t) => t.textContent);

describe('Toast', () => {
  let root: Root | undefined;
  beforeAll(() => {
    setLogFilter('');
    trackUserActions();
  });
  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
    useStore.setState({ notifications: [] });
    vi.useRealTimers();
  });

  /** Mount the notification stack the app shows. */
  function mountToasts() {
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    act(() => root!.render(createElement(Toasts)));
  }

  const notify = (type: NotificationType, message: string) =>
    act(() => useStore.getState().notify(type, message));
  const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

  behaviour(
    {
      id: 'ui.toast-click-hides-message',
      covers: 'src/ui/Toast.tsx#Toast',
      given: 'a toast saying a test the user named "Jo secret tensile" was saved, clicked to dismiss it',
      expect: {
        'message-absent': 'the message appears nowhere in the logged click',
        'named-by-test-id': 'the click is named by the toast\u2019s test id',
        'still-described': 'the toast keeps a fixed accessible name and the message as its description',
      },
      why: { 'message-absent': 'toast messages can carry names the user typed, and the report becomes a public issue' },
    },
    () => {
      const message = 'Test "Jo secret tensile" saved';
      const onDismiss = vi.fn();
      const host = document.body.appendChild(document.createElement('div'));
      root = createRoot(host);
      act(() => {
        root!.render(
          createElement(Toast, { n: { id: 7, t: 0, Type: NotificationType.SUCCESS, Message: message }, onDismiss }),
        );
      });

      const toast = host.querySelector<HTMLElement>('[role="button"]')!;
      const clicks: LogEntry[] = [];
      const stop = subscribeLog((e) => {
        if (e.cat === 'ui' && e.tag === 'click') clicks.push(e);
      });
      act(() => toast.click());
      stop();

      expect(clicks).toHaveLength(1);
      expect(JSON.stringify(clicks[0])).not.toContain('secret');
      expect(clicks[0].msg).toBe('toast-dismiss');
      expect(onDismiss).toHaveBeenCalled();
      expect(toast.getAttribute('aria-label')).toBe('Dismiss notification');
      expect(document.getElementById(toast.getAttribute('aria-describedby')!)?.textContent).toBe(message);
    },
  );

  behaviour(
    {
      id: 'ui.toast-lifetime-from-raised',
      covers: 'src/ui/Toast.tsx#Toasts',
      given: 'a second information toast raised 3 seconds after the first',
      expect: {
        'first-leaves-on-time': 'the first leaves 4 seconds after it appeared, while the second is still showing',
        'second-leaves-on-time': 'the second leaves 4 seconds after it appeared',
      },
      why: {
        'first-leaves-on-time': 'a toast that outstays its time covers the controls under it',
      },
    },
    () => {
      vi.useFakeTimers();
      mountToasts();
      notify(NotificationType.INFO, 'first');
      advance(3000);
      notify(NotificationType.INFO, 'second');
      advance(999);
      expect(shown()).toEqual(['first', 'second']);
      advance(1);
      expect(shown()).toEqual(['second']);
      advance(2999);
      expect(shown()).toEqual(['second']);
      advance(1);
      expect(shown()).toEqual([]);
    },
  );

  behaviour(
    {
      id: 'ui.toast-warning-lifetime',
      covers: 'src/ui/Toast.tsx#Toasts',
      given: 'a warning and an error raised together',
      expect: { 'eight-seconds': 'both stay 8 seconds and then leave' },
    },
    () => {
      vi.useFakeTimers();
      mountToasts();
      notify(NotificationType.WARN, 'warning');
      notify(NotificationType.ERROR, 'error');
      advance(7999);
      expect(shown()).toEqual(['warning', 'error']);
      advance(1);
      expect(shown()).toEqual([]);
    },
  );

  behaviour(
    {
      id: 'ui.toast-backlog-expires',
      covers: 'src/ui/Toast.tsx#Toasts',
      given: 'seven information toasts raised at once',
      expect: {
        'newest-five': 'only the newest five show',
        'backlog-expires': 'all seven are gone 4 seconds later, and the two that never showed do not appear afterwards',
      },
    },
    () => {
      vi.useFakeTimers();
      mountToasts();
      for (let i = 1; i <= 7; i += 1) notify(NotificationType.INFO, `toast ${i}`);
      expect(shown()).toEqual(['toast 3', 'toast 4', 'toast 5', 'toast 6', 'toast 7']);
      advance(4000);
      expect(shown()).toEqual([]);
      expect(useStore.getState().notifications).toEqual([]);
    },
  );
});
