// @vitest-environment jsdom
/**
 * The motor calibration panel leaving the screen while a routine runs. The
 * device client and live samples are stood in with `vi.mock`, and the
 * routine's waits run on fake timers.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { FaultedReason, RestrictedReason } from '@/domain';

const device = vi.hoisted(() => ({
  openLoopMove: vi.fn(),
  setMotionEnabled: vi.fn(),
}));

vi.mock('@/device/session', () => ({
  DEFAULT_BAUD_RATE: 2_000_000,
  deviceClient: { openLoopMove: device.openLoopMove, setMotionEnabled: device.setMotionEnabled },
}));
vi.mock('@/storage/DataStore', () => ({ dataStore: {} }));
vi.mock('@/store/liveBuffer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/store/liveBuffer')>()),
  liveClockSeconds: () => 0,
  liveSamplesSince: () => [],
  latestLiveSample: () => ({ machinePosition: 0 }),
}));

const { useStore } = await import('@/store/useStore');
const { default: MotorCalibrationPanel } = await import('./MotorCalibrationPanel');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BENCH = { encoderStepsPerMM: 2400, servoStepsPerMM: 6400 };
const SAVED = {
  ...BENCH,
  maxPositionMm: 100,
  maxVelocityMmPerS: 5,
  maxAccelMmPerS2: 50,
  inPositionWindowUm: 1,
  servoKp: 10,
  servoKi: 0,
};

const button = (text: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement;

describe('Motor calibration panel', () => {
  let root: Root | undefined;

  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
    useStore.setState({ machineState: null });
    vi.useRealTimers();
  });

  behaviour(
    {
      id: 'motorcal.panel-left-mid-check',
      covers: 'src/ui/components/MotorCalibrationPanel.tsx#MotorCalibrationPanel',
      given: 'the operator leaving Settings while the drive and encoder check drives the carriage',
      expect: {
        'motion-disabled': 'the check disables motion',
        'no-more-moves': 'no further move is sent',
      },
      why: { 'motion-disabled': 'nothing would show the check, or stop it, once its panel is gone' },
    },
    async () => {
      vi.useFakeTimers();
      device.openLoopMove.mockReset().mockResolvedValue({ outcome: 'accepted' });
      device.setMotionEnabled.mockReset().mockResolvedValue({ outcome: 'accepted' });
      useStore.setState({
        machineState: {
          faultedReason: FaultedReason.NONE,
          restrictedReason: RestrictedReason.NONE,
          testRunning: false,
          motionEnabled: true,
        },
      });
      const host = document.body.appendChild(document.createElement('div'));
      root = createRoot(host);
      act(() => root!.render(createElement(MotorCalibrationPanel, { profile: BENCH, saved: SAVED })));

      await act(async () => button('Run check').click());
      await act(async () => vi.advanceTimersByTimeAsync(300));
      expect(device.openLoopMove).toHaveBeenCalledTimes(1);

      act(() => root!.unmount());
      root = undefined;
      await vi.advanceTimersByTimeAsync(30_000);

      expect(device.setMotionEnabled).toHaveBeenCalledWith(false);
      expect(device.openLoopMove).toHaveBeenCalledTimes(1);
    },
  );
});
