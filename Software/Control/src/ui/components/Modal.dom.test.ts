// @vitest-environment jsdom
/**
 * The dialog's keyboard focus while the screen under it redraws. Screens hand
 * a dialog a new close callback on every render, and the Control page renders
 * with every reading the machine sends.
 */
import { act, createElement, Fragment } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, describe, expect } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import Modal from './Modal';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Press Tab on whatever has focus. */
function tab() {
  act(() => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }),
    );
  });
}

describe('Modal', () => {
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
  });

  /** STOP and an open dialog holding two buttons, drawn with a fresh close callback each time. */
  const draw = () =>
    act(() =>
      root!.render(
        createElement(
          Fragment,
          null,
          createElement('button', { 'data-above-dialogs': '', 'data-testid': 'estop' }, 'STOP'),
          createElement(Modal, {
            open: true,
            title: 'Preview',
            onClose: () => undefined,
            children: [
              createElement('button', { key: 'zoom', 'data-testid': 'zoom' }, 'Zoom'),
              createElement('button', { key: 'export', 'data-testid': 'export' }, 'Export'),
            ],
          }),
        ),
      ),
    );

  behaviour(
    {
      id: 'ui.dialog-focus-survives-redraw',
      covers: 'src/ui/components/Modal.tsx#Modal',
      given: 'an open dialog over a screen that redraws while the operator has moved the keyboard focus',
      expect: {
        'focus-stays': 'the focus stays where the operator moved it, on STOP or on a control in the dialog',
      },
      why: {
        'focus-stays':
          'the Control page redraws four times a second while connected, and a focus pulled back to the dialog turns Space on STOP into a press of the dialog’s Close',
      },
    },
    () => {
      root = createRoot(document.body.appendChild(document.createElement('div')));
      draw();
      const at = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

      tab();
      expect(document.activeElement).toBe(at('zoom'));
      draw();
      expect(document.activeElement).toBe(at('zoom'));

      tab();
      tab();
      expect(document.activeElement).toBe(at('estop'));
      draw();
      expect(document.activeElement).toBe(at('estop'));
    },
  );

  behaviour(
    {
      id: 'ui.dialog-tab-skips-disabled',
      covers: 'src/ui/components/Modal.tsx#Modal',
      given: 'an open dialog whose field between two buttons is disabled, with STOP on screen',
      expect: {
        'tab-passes': 'Tab moves from the button before the field to the button after it, then on to STOP',
      },
      why: {
        'tab-passes': 'a disabled field takes no focus, and a Tab aimed at it would leave the focus where it was',
      },
    },
    () => {
      root = createRoot(document.body.appendChild(document.createElement('div')));
      act(() =>
        root!.render(
          createElement(
            Fragment,
            null,
            createElement('button', { 'data-above-dialogs': '', 'data-testid': 'estop' }, 'STOP'),
            createElement(Modal, {
              open: true,
              title: 'Preview',
              onClose: () => undefined,
              children: [
                createElement('button', { key: 'zoom', 'data-testid': 'zoom' }, 'Zoom'),
                createElement('input', { key: 'name', disabled: true, 'data-testid': 'name' }),
                createElement('button', { key: 'export', 'data-testid': 'export' }, 'Export'),
              ],
            }),
          ),
        ),
      );
      const at = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

      tab();
      expect(document.activeElement).toBe(at('zoom'));
      tab();
      expect(document.activeElement).toBe(at('export'));
      tab();
      expect(document.activeElement).toBe(at('estop'));
    },
  );
});
