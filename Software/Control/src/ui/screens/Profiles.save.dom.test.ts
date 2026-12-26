// @vitest-environment jsdom
/**
 * Saving on the Sample profiles screen when the name is already taken. The
 * data folder is stood in with a name-keyed map that follows the DataStore
 * contract: a taken name is refused unless the save asks to overwrite.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import type { SampleProfileEntry } from '@/domain';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const folder = vi.hoisted(() => ({ profiles: new Map<string, SampleProfileEntry>() }));

vi.mock('@/device/session', () => ({ DEFAULT_BAUD_RATE: 2_000_000, deviceClient: {} }));
vi.mock('@/storage/DataStore', () => ({
  dataStore: {
    connected: true,
    getSampleProfiles: async () => [...folder.profiles.values()],
    saveSampleProfile: async (entry: SampleProfileEntry, overwrite = false) => {
      if (folder.profiles.has(entry.name) && !overwrite) return false;
      folder.profiles.set(entry.name, entry);
      return true;
    },
    deleteSampleProfile: async () => {},
  },
}));

const { useStore } = await import('@/store/useStore');
const { default: Profiles } = await import('./Profiles');

const button = (testId: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!;
const field = (label: string) =>
  [...document.querySelectorAll('label')].find((l) => l.textContent?.startsWith(label))?.querySelector('input') as HTMLInputElement;

function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function save() {
  await act(async () => {
    button('save-sample-profile').click();
    await Promise.resolve();
  });
}

describe('saving a sample profile under a name already saved', () => {
  let root: Root | undefined;
  beforeEach(async () => {
    folder.profiles.clear();
    useStore.setState({ dataFolderReady: true });
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => root?.render(createElement(Profiles)));
    type(field('Sample name'), 'HIL-AL-01');
    type(field('Max force'), '10');
    await save();
    type(field('Max force'), '20');
  });
  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  behaviour(
    {
      id: 'ui.sample-profile-replace-asks',
      covers: 'src/ui/screens/Profiles.tsx#Profiles',
      given: 'a sample profile saved as HIL-AL-01 at 10 N, edited to 20 N and saved again, and the user declines to replace it',
      expect: {
        'asked-by-name': 'the user is asked whether to replace the saved HIL-AL-01',
        'original-kept': 'the saved HIL-AL-01 keeps its 10 N limit',
        'told-not-saved': 'the screen says the profile was not saved',
      },
    },
    async () => {
      const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
      await save();
      expect(ask).toHaveBeenCalledOnce();
      expect(ask.mock.calls[0]?.[0]).toContain('"HIL-AL-01"');
      expect(folder.profiles.get('HIL-AL-01')?.profile.maxForce).toBe(10);
      expect(document.body.textContent).toContain('Not saved');
    },
  );

  behaviour(
    {
      id: 'ui.sample-profile-replace-confirmed',
      covers: 'src/ui/screens/Profiles.tsx#Profiles',
      given: 'a sample profile saved as HIL-AL-01 at 10 N, edited to 20 N and saved again, and the user agrees to replace it',
      expect: {
        'replaced': 'the saved HIL-AL-01 now holds the 20 N limit',
      },
    },
    async () => {
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      await save();
      expect(folder.profiles.get('HIL-AL-01')?.profile.maxForce).toBe(20);
    },
  );
});
