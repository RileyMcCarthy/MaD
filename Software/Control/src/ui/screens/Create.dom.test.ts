// @vitest-environment jsdom
/**
 * The Motion profiles editor, driven the way an operator drives it: its
 * buttons, fields and lists. The data folder is stood in with an in-memory
 * one that names files the way the real one does, so saving over a profile
 * replaces its file.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import type { MotionProfileEntry, Set as MotionSet } from '@/domain';
import { setLogFilter, subscribeLog, type LogEntry } from '@/diagnostics/log';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The data folder's motion profiles and sets, by file name. */
const folder = vi.hoisted(() => ({
  motion: new Map<string, MotionProfileEntry>(),
  sets: new Map<string, MotionSet>(),
}));

vi.mock('@/storage/DataStore', () => {
  const fileOf = (name: string) => `${(name || 'untitled').replace(/[^a-z0-9_-]/gi, '_')}.json`;
  return {
    dataStore: {
      connected: true,
      getMotionProfiles: async () => [...folder.motion.values()].map((e) => structuredClone(e)),
      saveMotionProfile: async (entry: MotionProfileEntry, overwrite = false) => {
        if (!overwrite && folder.motion.has(fileOf(entry.name))) return false;
        folder.motion.set(fileOf(entry.name), structuredClone(entry));
        return true;
      },
      deleteMotionProfile: async (id: string) => {
        for (const [file, entry] of folder.motion) {
          if (entry.id === id) {
            folder.motion.delete(file);
            return;
          }
        }
      },
      getSets: async () => [...folder.sets.values()].map((s) => structuredClone(s)),
      saveSet: async (set: MotionSet, overwrite = false) => {
        if (!overwrite && folder.sets.has(fileOf(set.name))) return false;
        folder.sets.set(fileOf(set.name), structuredClone(set));
        return true;
      },
    },
  };
});
vi.mock('@/device/session', () => ({ DEFAULT_BAUD_RATE: 2_000_000, deviceClient: {} }));
// The preview's chart draws on a canvas, which the test page has none of.
vi.mock('@/ui/components/StaticLineChart', () => ({ default: () => null }));

// The preview's chart library reads the screen's pixel ratio when it loads.
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  addEventListener: () => {},
  removeEventListener: () => {},
})) as unknown as typeof window.matchMedia;

const { useStore } = await import('@/store/useStore');
const { default: Create } = await import('./Create');

const buttons = (text: string) => [...document.querySelectorAll('button')].filter((b) => b.textContent?.trim() === text);
const button = (text: string) => buttons(text)[0];
const field = (label: string, within: ParentNode = document) =>
  [...within.querySelectorAll('label')].find((l) => l.textContent?.startsWith(label))?.querySelector('input') as HTMLInputElement;
const setCards = () => [...document.querySelectorAll<HTMLElement>('.set-card')];
const setNames = () => setCards().map((card) => field('Set name', card).value);
const moveRows = () => [...document.querySelectorAll<HTMLElement>('.move-row')];
/** What a move row says stops it running. */
const moveProblemTexts = (row: HTMLElement) =>
  [...row.querySelectorAll('[data-testid="move-problem"]')].map((e) => e.textContent ?? '');
/** The "Load saved profile…" list. */
const savedList = () =>
  [...document.querySelectorAll('select')].find((s) => s.options[0]?.text === 'Load saved profile…') as HTMLSelectElement;
/** The editor's own message line. */
const message = () => document.querySelector('[data-testid="create-message"]')?.textContent ?? '';
const importInput = () =>
  [...document.querySelectorAll('label.filebtn')].find((l) => l.textContent?.includes('Import .mp'))?.querySelector('input') as HTMLInputElement;

/** Let pending saves, loads and deletes settle. */
const settle = () => act(async () => {});

function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function choose(select: HTMLSelectElement, value: string) {
  act(() => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function press(b: HTMLButtonElement) {
  act(() => b.click());
  await settle();
}

async function pick(input: HTMLInputElement, name: string, text: string) {
  Object.defineProperty(input, 'files', { value: [new File([text], name, { type: 'application/json' })], configurable: true });
  act(() => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle();
}

/** A saved profile, as the data folder holds it: one set with one straight move. */
function savedProfile(id: string, name: string, description: string): MotionProfileEntry {
  const profile = {
    name,
    description,
    sets: [{ name: 'Pull', executions: 1, moves: [{ moveType: 'linear' as const, moveParameters: { position: 5, velocity: 2, time: 0 } }] }],
  };
  return { id, name, description, createdAt: '2026-11-01T00:00:00.000Z', profile };
}

describe('motion profiles editor', () => {
  let root: Root | undefined;
  /** Open the editor on whatever the data folder holds now. */
  const open = async () => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root?.render(createElement(Create)));
    await settle();
  };
  beforeEach(async () => {
    folder.motion.clear();
    folder.sets.clear();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    useStore.setState({ dataFolderReady: true, config: null, notifications: [] });
    await open();
  });
  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  behaviour(
    {
      id: 'ui.motion-added-set-name-is-unused',
      covers: 'src/ui/screens/Create.tsx#Create',
      given: 'a profile with sets Set 1 and Set 2, the first deleted and a set added again',
      expect: { 'names-unique': 'the sets are Set 2 and Set 3' },
      why: { 'names-unique': 'sets are saved to the data folder by name, so a repeated name would overwrite the other set' },
    },
    async () => {
      await press(button('+ Add set'));
      expect(setNames()).toEqual(['Set 1', 'Set 2']);
      await press(buttons('Delete set')[0]);
      await press(button('+ Add set'));
      expect(setNames()).toEqual(['Set 2', 'Set 3']);
    },
  );

  behaviour(
    {
      id: 'ui.motion-delete-after-resave',
      covers: 'src/ui/screens/Create.tsx#Create',
      given: 'a saved motion profile chosen from the saved list, its description edited, and saved over itself',
      expect: {
        'one-file': 'the data folder still holds one profile, with the new description',
        'file-removed': 'Delete then removes the profile from the data folder',
        'option-removed': 'Delete removes the profile from the saved list',
      },
    },
    async () => {
      folder.motion.set('Pull_test.json', savedProfile('first-save', 'Pull test', 'slow'));
      await open();
      choose(savedList(), 'first-save');
      type(field('Description'), 'slower');
      await press(button('Save motion profile'));
      expect([...folder.motion.values()].map((e) => e.description)).toEqual(['slower']);

      await press(button('Delete'));
      expect(folder.motion.size).toBe(0);
      expect([...savedList().options].map((o) => o.text)).toEqual(['Load saved profile…']);
    },
  );

  behaviour(
    {
      id: 'ui.motion-new-move-can-run',
      covers: 'src/ui/screens/Create.tsx#Create',
      given: 'a new profile, and a move added to its set with + Add move',
      expect: {
        'has-speed': 'each straight move starts with a velocity above 0 mm/s',
        'nothing-marked': 'no move is marked as unable to run',
      },
    },
    async () => {
      await press(button('+ Add move'));
      const speeds = moveRows().map((row) => Number(field('Velocity (mm/s)', row).value));
      expect(speeds).toHaveLength(2);
      expect(speeds.every((v) => v > 0)).toBe(true);
      expect(moveRows().map(moveProblemTexts)).toEqual([[], []]);
    },
  );

  behaviour(
    {
      id: 'ui.motion-move-that-cannot-run-marked',
      covers: 'src/ui/screens/Create.tsx#Create',
      given: 'a straight move whose velocity is set to 0, then turned into a sine with no amplitude, then previewed',
      expect: {
        'speed-marked': 'the straight move is marked: it needs a velocity above 0 mm/s',
        'wave-marked': 'the sine is marked: it needs an amplitude other than 0',
        'no-program': 'Preview G-code lists the problems in place of the program',
      },
    },
    async () => {
      type(field('Velocity (mm/s)', moveRows()[0]), '0');
      expect(moveProblemTexts(moveRows()[0])).toEqual(['a linear move needs a velocity above 0 mm/s']);
      choose(moveRows()[0].querySelector('select')!, 'math');
      expect(moveProblemTexts(moveRows()[0])).toContain('a sine needs an amplitude other than 0 mm');
      await press(button('Preview G-code'));
      expect(document.querySelector('[data-testid="profile-problems"]')?.textContent).toMatch(/Set 1, move 1: a sine needs/);
      expect(document.querySelector('.code-block')).toBeNull();
    },
  );

  behaviour(
    {
      id: 'ui.motion-million-executions-preview',
      covers: 'src/ui/components/GcodePreview.tsx#GcodePreview',
      given: 'a set of one 1-millisecond dwell whose executions are set to a million, then previewed',
      expect: {
        'not-marked': 'nothing in the profile is marked as a problem',
        'compact': 'Preview G-code shows the dwell once, in a block marked to repeat a million times',
        'duration': 'the preview says the program runs for 1,000 seconds',
        'fast': 'the preview opens in well under a second',
      },
      why: { 'compact': 'the program writes repeated executions once with their count, so its length follows the profile' },
    },
    async () => {
      choose(moveRows()[0].querySelector('select')!, 'dwell');
      type(field('Time (ms)', moveRows()[0]), '1');
      type(field('Executions', setCards()[0]), '1000000');
      expect(document.querySelector('[data-testid="profile-problem"]')).toBeNull();
      const t0 = performance.now();
      await press(button('Preview G-code'));
      expect(performance.now() - t0).toBeLessThan(1000);
      const program = document.querySelector('.code-block')?.textContent ?? '';
      expect(program.split('\n').filter((l) => l.startsWith('G4 '))).toEqual(['G4 P1']);
      expect(program).toContain('O1 REPEAT [1000000]');
      expect(document.querySelector('[data-testid="program-duration"]')?.textContent).toMatch(/^Runs for 1000 s\./);
    },
  );

  behaviour(
    {
      id: 'ui.motion-save-logs-no-typed-text',
      covers: 'src/ui/screens/Create.tsx#Create',
      given: 'a motion profile with a typed name and description, saved',
      expect: {
        'toast-shown': 'a notification says the motion profile was saved',
        'text-absent': 'neither the name nor the description appears in anything logged',
      },
      why: { 'text-absent': 'the log is what a bug report carries, and a report becomes a public issue' },
    },
    async () => {
      setLogFilter('');
      const logged: LogEntry[] = [];
      const stop = subscribeLog((e) => logged.push(e));
      type(field('Name'), 'Secret pull');
      type(field('Description'), 'for the secret client');
      await press(button('Save motion profile'));
      stop();
      expect(useStore.getState().notifications.map((n) => n.Message)).toContain('Motion profile saved.');
      expect(logged.length).toBeGreaterThan(0);
      expect(JSON.stringify(logged)).not.toContain('ecret');
    },
  );

  behaviour(
    {
      id: 'ui.motion-import-refuses-a-non-profile',
      covers: 'src/ui/screens/Create.tsx#Create',
      given: 'an .mp file holding only an empty object, then one whose set has no list of moves, imported into the editor',
      expect: {
        'refused-with-reason': 'each import is refused with the reason, naming the set when a set is wrong',
        'editor-kept': 'the editor keeps the profile it already held',
      },
    },
    async () => {
      type(field('Name'), 'Mine');
      await pick(importInput(), 'empty.mp', '{}');
      expect(message()).toBe('Motion profile not imported: motion profile is missing its list of sets');
      await pick(importInput(), 'nomoves.mp', JSON.stringify({ name: 'NoMoves', description: '', sets: [{ name: 'S', executions: 1 }] }));
      expect(message()).toBe('Motion profile not imported: set 1 is missing a moves array');
      expect(field('Name').value).toBe('Mine');
      expect(setNames()).toEqual(['Set 1']);
    },
  );
});
