// @vitest-environment jsdom
/**
 * Deleting a saved sample profile on the Sample profiles screen. The data
 * folder is stood in with one saved profile.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import type { SampleProfileEntry } from '@/domain';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const folder = vi.hoisted(() => ({ profiles: new Map<string, SampleProfileEntry>() }));

vi.mock('@/device/session', () => ({ DEFAULT_BAUD_RATE: 2_000_000, deviceClient: {} }));
vi.mock('@/storage/DataStore', () => ({
  dataStore: {
    connected: true,
    getSampleProfiles: async () => [...folder.profiles.values()],
    deleteSampleProfile: async (id: string) => {
      folder.profiles.delete(id);
    },
  },
}));

const { useStore } = await import('@/store/useStore');
const { default: Profiles } = await import('./Profiles');

const PROFILE: SampleProfileEntry = {
  id: 'p1',
  name: 'Dogbone',
  createdAt: '2026-11-01T00:00:00.000Z',
  profile: { maxForce: 100, maxVelocity: 0, maxDisplacement: 50, sampleWidth: 4, sampleThickness: 1, serial: 'Dogbone' },
};

const buttonText = (text: string) =>
  [...document.querySelectorAll('button')].filter((b) => b.textContent?.trim() === text);
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)));

let root: Root | undefined;
beforeEach(async () => {
  folder.profiles.clear();
  folder.profiles.set(PROFILE.id, PROFILE);
  useStore.setState({ dataFolderReady: true });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root?.render(createElement(Profiles)));
  await settle();
});
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
});

behaviour(
  {
    id: 'ui.sample-profile-delete-confirmed',
    covers: 'src/ui/screens/Profiles.tsx#Profiles',
    given: 'a saved sample profile, and Delete pressed beside it',
    expect: {
      'asks-first': 'the app asks first, naming the profile and saying it cannot be undone, and deletes nothing',
      'cancel-keeps': 'Cancel keeps the profile listed and saved',
      'confirm-deletes': 'confirming deletes it and removes it from the list',
    },
    why: { 'asks-first': 'a deleted profile has no undo, so a misclick must not lose it' },
  },
  async () => {
    act(() => buttonText('Delete')[0].click());
    expect(dialog()?.textContent).toMatch(/Dogbone.*cannot be undone/);
    expect(folder.profiles.has('p1')).toBe(true);

    act(() => buttonText('Cancel')[0].click());
    expect(dialog()).toBeNull();
    expect(folder.profiles.has('p1')).toBe(true);
    expect(document.body.textContent).toContain('Dogbone');

    act(() => buttonText('Delete')[0].click());
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="confirm-delete"]')?.click();
    });
    await settle();
    expect(folder.profiles.has('p1')).toBe(false);
    expect(dialog()).toBeNull();
    expect(document.querySelector('tbody')).toBeNull();
  },
);
