// @vitest-environment jsdom
/**
 * Sample limits on the Control screen: what it says the machine holds, and
 * applying a saved sample profile. The data folder is stood in with one saved
 * profile, and the device client with a mocked sample profile write.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import type { CommandResult } from '@/device/events';
import type { MachineState, SampleProfile, SampleProfileEntry } from '@/domain';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const device = vi.hoisted(() => ({
  writeSampleProfile: vi.fn<(profile: SampleProfile) => Promise<CommandResult>>(),
}));

const PDMS = vi.hoisted(
  (): SampleProfileEntry => ({
    id: 'pdms',
    name: 'PDMS-10A',
    createdAt: '2026-11-01T00:00:00.000Z',
    profile: { maxForce: 10, maxVelocity: 2, maxDisplacement: 120, sampleWidth: 10, sampleThickness: 2, serial: 'PDMS-10A' },
  }),
);

vi.mock('@/device/session', () => ({
  DEFAULT_BAUD_RATE: 2_000_000,
  deviceClient: { ...device, motionBlockReason: () => null },
}));
vi.mock('@/storage/DataStore', () => ({
  dataStore: { connected: true, getSampleProfiles: async () => [PDMS] },
}));

const { useStore } = await import('@/store/useStore');
const { FaultedReason, RestrictedReason } = await import('@/domain');
const { default: SampleLimitsPanel } = await import('./SampleLimitsPanel');

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const applyButton = () => byTestId('apply-sample-profile') as HTMLButtonElement;
const activeText = () => byTestId('sample-limits-active')?.textContent;
const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)));

const idle: MachineState = {
  faultedReason: FaultedReason.NONE,
  restrictedReason: RestrictedReason.NONE,
  testRunning: false,
  motionEnabled: true,
};

/** What the machine reports when it holds PDMS-10A's limits: the name is not on the wire. */
const PDMS_ON_MACHINE: SampleProfile = { ...PDMS.profile, serial: '' };
const NONE_ON_MACHINE: SampleProfile = {
  maxForce: 0,
  maxVelocity: 0,
  maxDisplacement: 0,
  sampleWidth: 0,
  sampleThickness: 0,
  serial: '',
};

describe('sample limits on the Control screen', () => {
  let root: Root | undefined;

  async function draw(state: Partial<ReturnType<typeof useStore.getState>>): Promise<void> {
    useStore.setState({ connection: 'connected', dataFolderReady: true, machineState: idle, notifications: [], ...state });
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root?.render(createElement(SampleLimitsPanel)));
    await settle();
  }

  function choose(id: string): void {
    const select = byTestId('sample-limits-choice') as HTMLSelectElement;
    act(() => {
      select.value = id;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  beforeEach(() => {
    device.writeSampleProfile.mockReset();
  });

  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
  });

  behaviour(
    {
      id: 'ui.sample-limits-names-held-profile',
      covers: 'src/ui/components/SampleLimitsPanel.tsx#SampleLimitsPanel',
      given: "a machine reporting the limits of a sample profile saved in the data folder, which the machine holds without its name",
      expect: {
        'named-with-limits': "the panel names the saved profile and shows the machine's force, speed and displacement limits",
      },
    },
    async () => {
      await draw({ sampleProfile: PDMS_ON_MACHINE });
      expect(activeText()).toBe(
        'PDMS-10A: Max force 10 N · Max velocity 2 mm/s · Max displacement 120 mm · Sample 10 × 2 mm',
      );
    },
  );

  behaviour(
    {
      id: 'ui.sample-limits-none-held',
      covers: 'src/ui/components/SampleLimitsPanel.tsx#SampleLimitsPanel',
      given: 'a machine that has had no sample profile applied since it started',
      expect: { 'says-none': 'the panel says no sample limits hold' },
    },
    async () => {
      await draw({ sampleProfile: NONE_ON_MACHINE });
      expect(activeText()).toBe(
        'None: no sample profile has been applied since the machine started, so no sample limits hold.',
      );
    },
  );

  behaviour(
    {
      id: 'ui.sample-limits-apply',
      covers: 'src/ui/components/SampleLimitsPanel.tsx#SampleLimitsPanel',
      given: 'an idle machine holding no sample profile, with a saved sample profile chosen and Apply to machine pressed',
      expect: {
        'sent': "the chosen profile's limits are sent to the machine",
        'shown-held': 'once the machine accepts them, the panel shows them as the limits the machine holds',
      },
    },
    async () => {
      device.writeSampleProfile.mockResolvedValue({ outcome: 'accepted' });
      await draw({ sampleProfile: NONE_ON_MACHINE });
      choose(PDMS.id);
      await act(async () => {
        applyButton().click();
      });
      await settle();

      expect(device.writeSampleProfile).toHaveBeenCalledWith(PDMS.profile);
      expect(activeText()).toBe(
        'PDMS-10A: Max force 10 N · Max velocity 2 mm/s · Max displacement 120 mm · Sample 10 × 2 mm',
      );
    },
  );

  behaviour(
    {
      id: 'ui.sample-limits-held-during-test',
      covers: 'src/ui/components/SampleLimitsPanel.tsx#SampleLimitsPanel',
      given: 'a machine running a test, with a saved sample profile chosen',
      expect: {
        'apply-disabled': 'Apply to machine cannot be pressed, since the test runs to the limits it started with',
      },
    },
    async () => {
      await draw({ sampleProfile: PDMS_ON_MACHINE, machineState: { ...idle, testRunning: true } });
      choose(PDMS.id);
      expect(applyButton().disabled).toBe(true);
    },
  );
});
