// @vitest-environment jsdom
/**
 * The Control screen's readouts: the value each one shows, and how they look
 * once the machine stops sending readings, and again when it resumes. The
 * store is set directly; the device client is never reached, and the charts
 * and test runner are left out.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { FaultedReason, RestrictedReason, type SampleData } from '@/domain';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/device/session', () => ({ DEFAULT_BAUD_RATE: 2_000_000, deviceClient: { motionBlockReason: () => null } }));
vi.mock('@/storage/DataStore', () => ({ dataStore: {} }));
vi.mock('@/ui/components/LiveCombinedChart', () => ({ default: () => null }));
vi.mock('@/ui/components/LiveStressStrainChart', () => ({ default: () => null }));
vi.mock('@/ui/components/TestRunner', () => ({ default: () => null }));

const { useStore } = await import('@/store/useStore');
const { default: Control } = await import('./Control');

const READING = {
  'Machine Force (N)': 12.5,
  'Machine Position (mm)': 30,
  'Machine Commanded (mm)': 30,
  'Machine Setpoint (mm)': 30,
  'Sample Force (N)': 12.5,
  'Sample Position (mm)': 5,
} as SampleData;

const readouts = () => [...document.querySelectorAll<HTMLElement>('.readout')];
/** The value a readout shows, by its label. */
const shown = (label: string) =>
  parseFloat(
    readouts()
      .find((r) => r.textContent?.includes(label))
      ?.textContent?.replace(label, '') ?? '',
  );
const note = () => document.querySelector<HTMLElement>('[data-testid="readouts-stale"]');

let root: Root | undefined;

beforeEach(() => {
  useStore.setState({
    connection: 'connected',
    responding: true,
    latestSample: READING,
    machineState: { faultedReason: FaultedReason.NONE, restrictedReason: RestrictedReason.NONE, testRunning: false, motionEnabled: false },
  });
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() => root?.render(createElement(Control)));
});

afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
});

behaviour(
  {
    id: 'ui.readouts-greyed-while-not-responding',
    covers: 'src/ui/screens/Control.tsx#Control',
    given: 'the Control screen showing readings, then the machine stopping its readings long enough to read as Not responding, then resuming',
    expect: {
      greyed: 'while it is not responding every readout is greyed and keeps its last value',
      explained: 'each greyed readout points to a note, announced to assistive technology, saying these are the last readings and not live',
      'normal-on-resume': 'once readings resume the readouts look normal again and the note is empty',
    },
    why: {
      greyed: 'an operator reads the number more often than the status badge, and would take a stale force or position for a live one',
    },
  },
  () => {
    expect(readouts()).toHaveLength(6);
    expect(readouts().some((r) => r.classList.contains('stale'))).toBe(false);

    act(() => useStore.setState({ responding: false }));
    for (const r of readouts()) {
      expect(r.classList.contains('stale')).toBe(true);
      expect(r.getAttribute('aria-describedby')).toBe(note()?.id);
    }
    expect(readouts()[0].textContent).toContain('12.500');
    expect(note()?.getAttribute('role')).toBe('status');
    expect(note()?.textContent).toMatch(/last readings .* not live/);

    act(() => useStore.setState({ responding: true }));
    expect(readouts().some((r) => r.classList.contains('stale'))).toBe(false);
    expect(readouts()[0].getAttribute('aria-describedby')).toBeNull();
    expect(note()?.textContent).toBe('');
  },
);

behaviour(
  {
    id: 'ui.readouts-name-what-they-show',
    covers: 'src/ui/screens/Control.tsx#Control',
    given: 'a move to 40 mm under way, its trajectory at 31 mm and the encoder at 30.5 mm, on a sample gripped at 10 mm and carrying 12 N of the 12.5 N on the load cell',
    expect: {
      'machine-force': 'Machine Force reads 12.5 N, the load on the cell',
      'machine-position': 'Machine Position reads 30.5 mm, where the encoder is',
      'machine-setpoint': 'Machine Setpoint reads 31 mm, where the trajectory is now',
      'machine-target': 'Machine Target reads 40 mm, where the move ends',
      'sample-force': 'Sample Force reads 12 N',
      'sample-position': 'Sample Position reads 20.5 mm',
    },
    why: {
      'machine-setpoint': 'the gap between it and Machine Position is how far the carriage trails its trajectory',
    },
  },
  () => {
    act(() =>
      useStore.setState({
        latestSample: {
          'Machine Force (N)': 12.5,
          'Machine Position (mm)': 30.5,
          'Machine Commanded (mm)': 31,
          'Machine Setpoint (mm)': 40,
          'Sample Force (N)': 12,
          'Sample Position (mm)': 20.5,
        } as SampleData,
      }),
    );
    expect(shown('Machine Force')).toBe(12.5);
    expect(shown('Machine Position')).toBe(30.5);
    expect(shown('Machine Setpoint')).toBe(31);
    expect(shown('Machine Target')).toBe(40);
    expect(shown('Sample Force')).toBe(12);
    expect(shown('Sample Position')).toBe(20.5);
  },
);
