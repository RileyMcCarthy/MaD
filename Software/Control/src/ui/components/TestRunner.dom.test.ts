// @vitest-environment jsdom
/**
 * The New test card, driven the way an operator drives it: its lists, file
 * pickers and buttons. The data folder is stood in with an in-memory one, and
 * the machine with a connected store whose device is never reached.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { DriveReadyInput, type MachineConfiguration, type MotionProfileEntry, type SampleProfileEntry, type TestRunEntry } from '@/domain';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The data folder's sample and motion profiles, by id. */
const folder = vi.hoisted(() => ({
  samples: new Map<string, SampleProfileEntry>(),
  motion: new Map<string, MotionProfileEntry>(),
  runsCreated: 0,
  created: [] as TestRunEntry[],
}));
/** Why the device client refuses firmware-dependent commands, or null. */
const firmware = vi.hoisted(() => ({ block: null as string | null, calls: 0 }));

vi.mock('@/storage/DataStore', () => ({
  dataStore: {
    connected: true,
    getSampleProfiles: async () => [...folder.samples.values()].map((e) => structuredClone(e)),
    getMotionProfiles: async () => [...folder.motion.values()].map((e) => structuredClone(e)),
    saveSampleProfile: async (entry: SampleProfileEntry) => {
      folder.samples.set(entry.id, structuredClone(entry));
      return true;
    },
    saveMotionProfile: async (entry: MotionProfileEntry) => {
      folder.motion.set(entry.id, structuredClone(entry));
      return true;
    },
    createTestRun: async (entry: TestRunEntry) => {
      folder.runsCreated += 1;
      folder.created.push(structuredClone(entry));
    },
    nextTestName: async () => '000007',
    updateTestRun: async () => true,
  },
}));
vi.mock('@/device/session', () => {
  const reached = () => {
    firmware.calls += 1;
    throw new Error('the machine was reached');
  };
  return {
    DEFAULT_BAUD_RATE: 2_000_000,
    deviceClient: {
      motionBlockReason: () => firmware.block,
      recordingExists: reached,
      setMotionEnabled: reached,
      writeSampleProfile: reached,
      runTest: reached,
    },
  };
});

// The preview's chart library reads the screen's pixel ratio when it loads.
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  addEventListener: () => {},
  removeEventListener: () => {},
})) as unknown as typeof window.matchMedia;

const { useStore } = await import('@/store/useStore');
const { default: TestRunner } = await import('./TestRunner');

const SAMPLE: SampleProfileEntry = {
  id: 'sample-1',
  name: 'Dogbone',
  createdAt: '2026-11-01T00:00:00.000Z',
  profile: { maxForce: 100, maxVelocity: 0, maxDisplacement: 50, sampleWidth: 4, sampleThickness: 1, serial: 'Dogbone' },
};

const runButton = () => document.querySelector<HTMLButtonElement>('[data-testid="run-test"]')!;
const lists = () => [...document.querySelectorAll('select')];
const fileInput = (label: string) =>
  [...document.querySelectorAll('label.filebtn')].find((l) => l.textContent?.includes(label))?.querySelector('input') as HTMLInputElement;
const refusal = () => document.querySelector('[data-testid="legacy-profile"]');

/** Let pending loads and saves settle. */
const settle = () => act(async () => {});

function choose(select: HTMLSelectElement, value: string) {
  act(() => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function pick(input: HTMLInputElement, name: string, text: string) {
  Object.defineProperty(input, 'files', { value: [new File([text], name, { type: 'application/json' })], configurable: true });
  act(() => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle();
}

describe('new test card', () => {
  let root: Root | undefined;
  /** Open the card on whatever the data folder holds now. */
  const open = async () => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root?.render(createElement(TestRunner, { onChanged: () => {} })));
    await settle();
  };
  beforeEach(async () => {
    firmware.block = null;
    firmware.calls = 0;
    folder.runsCreated = 0;
    folder.created = [];
    folder.samples.clear();
    folder.motion.clear();
    folder.samples.set(SAMPLE.id, SAMPLE);
    useStore.setState({
      dataFolderReady: true,
      connection: 'connected',
      machineState: { faultedReason: 0, restrictedReason: 0, testRunning: false, motionEnabled: true },
      config: null,
      latestSample: null,
    });
    await open();
  });
  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
  });

  behaviour(
    {
      id: 'ui.runner-mp-import-refuses-a-non-profile',
      covers: 'src/ui/components/TestRunner.tsx#TestRunner',
      given: 'an .mp file holding only an empty object, imported on the New test card',
      expect: {
        'refused-with-reason': 'the card says the motion profile was not imported, and why',
        'nothing-saved': 'nothing is saved to the data folder',
      },
    },
    async () => {
      await pick(fileInput('Import .mp'), 'empty.mp', '{}');
      expect(document.body.textContent).toContain('Motion profile not imported: motion profile is missing its list of sets');
      expect(folder.motion.size).toBe(0);
    },
  );

  behaviour(
    {
      id: 'ui.runner-refuses-a-broken-saved-profile',
      covers: 'src/ui/components/TestRunner.tsx#TestRunner',
      given: 'a sample profile and a saved motion profile whose only set has no list of moves, both chosen for a new test',
      expect: {
        'says-why': 'the card says the motion profile cannot be run, naming the set',
        'run-off': 'Run test is unavailable',
      },
    },
    async () => {
      folder.motion.set('broken', {
        id: 'broken',
        name: 'Broken',
        description: '',
        createdAt: '2026-11-01T00:00:00.000Z',
        profile: { name: 'Broken', description: '', sets: [{ name: 'S', executions: 1 }] },
      } as unknown as MotionProfileEntry);
      await open();
      choose(lists()[0], SAMPLE.id);
      choose(lists()[1], 'broken');
      expect(refusal()?.textContent).toContain('set 1 is missing a moves array');
      expect(runButton().disabled).toBe(true);
    },
  );

  behaviour(
    {
      id: 'ui.runner-refuses-moves-that-cannot-run',
      covers: 'src/ui/components/TestRunner.tsx#TestRunner',
      given: 'a sample profile and a saved motion profile with a straight move at 0 mm/s and a sine with no amplitude, chosen for a new test',
      expect: {
        'lists-each': 'the card lists each move that cannot run, by set and move, with what to change',
        'run-off': 'Run test is unavailable',
      },
      why: { 'run-off': 'run as written, the test would finish without making those moves, and nothing would say so' },
    },
    async () => {
      folder.motion.set('zeros', {
        id: 'zeros',
        name: 'Zeros',
        description: '',
        createdAt: '2026-11-01T00:00:00.000Z',
        profile: {
          name: 'Zeros',
          description: '',
          sets: [
            {
              name: 'S',
              executions: 1,
              moves: [
                { moveType: 'linear', moveParameters: { position: 5, velocity: 0, time: 0 } },
                { moveType: 'math', moveParameters: { position: 0, velocity: 0, time: 0, waveform: 'sine', amplitude: 0, frequency: 1 } },
              ],
            },
          ],
        },
      });
      await open();
      choose(lists()[0], SAMPLE.id);
      choose(lists()[1], 'zeros');
      const items = [...(refusal()?.querySelectorAll('li') ?? [])].map((li) => li.textContent);
      expect(items).toEqual([
        'Set 1, move 1: a linear move needs a velocity above 0 mm/s',
        'Set 1, move 2: a sine needs an amplitude other than 0 mm',
      ]);
      expect(runButton().disabled).toBe(true);
    },
  );

  behaviour(
    {
      id: 'ui.runner-takes-a-million-executions',
      covers: 'src/ui/components/TestRunner.tsx#TestRunner',
      given: 'a sample profile and a saved motion profile of a 1-millisecond pause executed a million times, chosen for a new test',
      expect: {
        'not-refused': 'the card raises no objection to the profile',
        'preview-on': 'Preview G-code is available',
      },
    },
    async () => {
      folder.motion.set('pauses', {
        id: 'pauses',
        name: 'Pauses',
        description: '',
        createdAt: '2026-11-01T00:00:00.000Z',
        profile: {
          name: 'Pauses',
          description: '',
          sets: [{ name: 'S', executions: 1_000_000, moves: [{ moveType: 'dwell', moveParameters: { position: 0, velocity: 0, time: 1 } }] }],
        },
      });
      await open();
      choose(lists()[0], SAMPLE.id);
      choose(lists()[1], 'pauses');
      expect(refusal()).toBeNull();
      const preview = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Preview G-code')!;
      expect(preview.disabled).toBe(false);
    },
  );

  behaviour(
    {
      id: 'ui.runner-refuses-unvouched-firmware',
      covers: 'src/ui/components/TestRunner.tsx#TestRunner',
      given: 'a runnable test chosen, on a machine whose firmware the app cannot vouch for, and Run test pressed',
      expect: {
        'says-why': 'the card shows the firmware banner\'s reason, and the operator gets it as a warning too',
        'nothing-sent': 'nothing reaches the machine: no name check, no motion, no sample profile, no program',
        'no-run-recorded': 'no run is added to History',
      },
    },
    async () => {
      const reason = "The machine's firmware is too old for this version of MaD Control.";
      firmware.block = reason;
      folder.motion.set('pull', {
        id: 'pull',
        name: 'Pull',
        description: '',
        createdAt: '2026-11-01T00:00:00.000Z',
        profile: {
          name: 'Pull',
          description: '',
          sets: [{ name: 'S', executions: 1, moves: [{ moveType: 'linear', moveParameters: { position: 5, velocity: 1, time: 0 } }] }],
        },
      });
      act(() =>
        useStore.setState({
          latestSample: { 'Machine Position (mm)': 30, 'Sample Position (mm)': 0 } as never,
          notifications: [],
        }),
      );
      await open();
      choose(lists()[0], SAMPLE.id);
      choose(lists()[1], 'pull');
      expect(runButton().disabled).toBe(false);
      await act(async () => {
        runButton().click();
      });
      await settle();
      expect(document.body.textContent).toContain(reason);
      expect(useStore.getState().notifications.map((n) => n.Message)).toContain(reason);
      expect(firmware.calls).toBe(0);
      expect(folder.runsCreated).toBe(0);
    },
  );

  behaviour(
    {
      id: 'ui.runner-records-machine-configuration',
      covers: 'src/ui/components/TestRunner.tsx#TestRunner',
      given: 'a test started on a machine whose running configuration the app has read since the machine started',
      expect: {
        'config-recorded':
          'the run is recorded with that machine configuration, alongside its sample and motion profiles',
      },
    },
    async () => {
      const running: MachineConfiguration = {
        Name: 'Bench',
        'Encoder (step/mm)': 2400,
        'Servo (step/mm)': 6400,
        'Load Cell Capacity (N)': 500,
        'Load Cell Sensitivity (mV/V)': 2,
        'Load Cell Zero Balance (mV/V)': 0.01,
        'Position Max (mm)': 200,
        'Velocity Max (mm/s)': 50,
        'Acceleration Max (mm/s^2)': 500,
        'Tensile Force Max (N)': 450,
        'Homing Velocity (mm/s)': 10,
        'Homing Offset (mm)': 5,
        'Jaw Offset (mm)': 25,
        'Restricted Velocity (mm/s)': 10,
        'Servo Kp (1/s)': 30,
        'Servo Ki (1/s^2)': 0,
        'Drive Enable Active Low': false,
        'In-Position Window (um)': 20,
        'Settling Time (ms)': 500,
        'Drive Ready Input': DriveReadyInput.READY_WHEN_HIGH,
      };
      const { deviceClient } = await import('@/device/session');
      const machine = deviceClient as unknown as Record<string, unknown>;
      const unreached = { ...machine };
      Object.assign(machine, {
        recordingExists: async () => false,
        setMotionEnabled: async () => ({ outcome: 'accepted' }),
        writeSampleProfile: async () => ({ outcome: 'accepted' }),
        runTest: async () => ({ success: true, gcodeId: '000007', testDataId: '000007' }),
      });
      try {
        folder.motion.set('pull', {
          id: 'pull',
          name: 'Pull',
          description: '',
          createdAt: '2026-11-01T00:00:00.000Z',
          profile: {
            name: 'Pull',
            description: '',
            sets: [{ name: 'S', executions: 1, moves: [{ moveType: 'linear', moveParameters: { position: 5, velocity: 1, time: 0 } }] }],
          },
        });
        act(() =>
          useStore.setState({
            bootConfig: running,
            latestSample: { 'Machine Position (mm)': 30, 'Sample Position (mm)': 0 } as never,
          }),
        );
        await open();
        choose(lists()[0], SAMPLE.id);
        choose(lists()[1], 'pull');
        await act(async () => {
          runButton().click();
        });
        await settle();

        expect(folder.created).toHaveLength(1);
        expect(folder.created[0].machineConfiguration).toEqual(running);
      } finally {
        Object.assign(machine, unreached);
      }
    },
  );
});
