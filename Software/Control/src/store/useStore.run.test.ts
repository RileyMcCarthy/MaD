/**
 * The store following a test run from the press of Run test until it ends,
 * fed the device events a real session delivers (the start's acknowledgement,
 * state reports, the machine's notifications). The device client and the data
 * folder are stood in with `vi.mock`, so no screen is mounted: what is tested
 * holds on whichever page the operator has open.
 */
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import type { DeviceEvent } from '@/device/events';
import {
  FaultedReason,
  NotificationType,
  RestrictedReason,
  type MachineState,
  type MotionProfile,
  type ProgramCheck,
  type SampleProfile,
  type TestRunEntry,
} from '@/domain';
import { followedRunMessage, runInProgress, runWatchdogMs } from '@/domain/runTracking';
import { MSG_WRITE_TEST_RUN } from '@/protocol/generated/protoemb';

const device = vi.hoisted(() => ({
  sink: null as null | ((events: DeviceEvent[]) => void),
  readProgramCheck: vi.fn<() => Promise<ProgramCheck>>(),
}));

vi.mock('@/device/session', () => ({
  DEFAULT_BAUD_RATE: 2_000_000,
  deviceClient: {
    subscribe: (sink: (events: DeviceEvent[]) => void) => {
      device.sink = sink;
      return () => {
        device.sink = null;
      };
    },
    getPorts: async () => [],
    motionBlockReason: () => null,
    setMotionBlock: () => undefined,
    readProgramCheck: () => device.readProgramCheck(),
  },
}));

const folder = vi.hoisted(() => ({
  connected: true,
  directoryName: 'runs',
  needsPermission: false,
  restoreDirectory: async () => undefined,
  updateTestRun: vi.fn(async () => true),
  getTestRunIndex: vi.fn(async () => [] as Array<{ testName: string; status: string; startedAt: string }>),
  getTestRun: vi.fn(async (): Promise<TestRunEntry | null> => null),
}));

vi.mock('@/storage/DataStore', () => ({ dataStore: folder }));
vi.mock('@/diagnostics/github', () => ({ loadToken: async () => undefined }));

const { useStore, __resetStoreForTests } = await import('./useStore');

const NAME = '000018';
const PROGRAM = ['G90', 'G1 X25 F3', 'G122'];
const EXPECTED_SEC = 9;

function machine(testRunning: boolean): MachineState {
  return {
    faultedReason: FaultedReason.NONE,
    restrictedReason: RestrictedReason.NONE,
    testRunning,
    motionEnabled: true,
  };
}

function deliver(...events: DeviceEvent[]): void {
  device.sink?.(events);
}

const startAcknowledged: DeviceEvent = { kind: 'ack', command: MSG_WRITE_TEST_RUN, success: true };
const report = (testRunning: boolean): DeviceEvent => ({ kind: 'state', data: machine(testRunning) });
const notice = (Type: NotificationType, Message: string): DeviceEvent => ({
  kind: 'notification',
  data: { Type, Message },
});

/** Let the store's record writes settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
  __resetStoreForTests();
  folder.updateTestRun.mockClear();
  folder.getTestRunIndex.mockReset().mockResolvedValue([]);
  folder.getTestRun.mockReset().mockResolvedValue(null);
  useStore.setState({ run: null, machineState: null, notifications: [] });
  useStore.getState().init();
});

afterEach(() => {
  __resetStoreForTests();
  vi.useRealTimers();
});

describe('following a test run', () => {
  behaviour(
    {
      id: 'store.run-under-way-until-it-ends',
      covers: 'src/store/useStore.ts',
      given: 'a run whose start the machine has acknowledged, while its state reports still say no test is running',
      expect: {
        'under-way': 'the run is under way, so Run test stays unavailable',
        'shown-started': 'the runner says the test started',
      },
      why: {
        'under-way':
          'the machine reports its state about once a second and reports a test that is still starting as not running, so a second press in that gap would start a second test into the first',
      },
    },
    () => {
      useStore.getState().followRun(NAME, PROGRAM, EXPECTED_SEC);
      deliver(startAcknowledged, report(false));
      vi.advanceTimersByTime(900);
      deliver(report(false));

      const run = useStore.getState().run;
      expect(runInProgress(run)).toBe(true);
      expect(run).toMatchObject({ testName: NAME, phase: 'running' });
    },
  );

  behaviour(
    {
      id: 'store.run-under-way-while-sending',
      covers: 'src/store/useStore.ts',
      given: 'a run whose program is still being sent to the machine',
      expect: { 'under-way': 'the run is under way, so Run test stays unavailable' },
    },
    () => {
      useStore.getState().followRun(NAME, PROGRAM, EXPECTED_SEC);
      deliver(report(false));

      expect(runInProgress(useStore.getState().run)).toBe(true);
      expect(useStore.getState().run).toMatchObject({ phase: 'starting' });
    },
  );

  behaviour(
    {
      id: 'store.failed-start-frees-runner',
      covers: 'src/store/useStore.ts',
      given: 'a run whose start fails while its program is being sent',
      expect: {
        'not-under-way': 'the run is over, so another test can be started',
        'reason-kept': 'the reason the start failed is kept for the runner to show',
      },
    },
    () => {
      useStore.getState().followRun(NAME, PROGRAM, EXPECTED_SEC);
      useStore.getState().failRunStart(NAME, 'Test failed: not connected to the machine');

      const run = useStore.getState().run;
      expect(runInProgress(run)).toBe(false);
      expect(run).toMatchObject({ phase: 'failed', reason: 'Test failed: not connected to the machine' });
    },
  );

  behaviour(
    {
      id: 'store.run-watchdog-on-any-screen',
      covers: 'src/store/useStore.ts',
      given: 'a started run that never ends, with no test runner on screen',
      expect: {
        'quiet-before': 'the run is not called overdue before its stuck-run time',
        'overdue-after': 'once the stuck-run time has passed, the run is marked overdue for the runner to warn about',
      },
      why: {
        'overdue-after': 'the operator may have gone to another screen during the test and comes back to the runner later',
      },
    },
    () => {
      useStore.getState().followRun(NAME, PROGRAM, EXPECTED_SEC);
      deliver(startAcknowledged, report(true));

      vi.advanceTimersByTime(runWatchdogMs(EXPECTED_SEC) - 1);
      expect(useStore.getState().run).toMatchObject({ phase: 'running', overdue: false });
      vi.advanceTimersByTime(1);
      expect(useStore.getState().run).toMatchObject({ phase: 'running', overdue: true });
    },
  );

  behaviour(
    {
      id: 'store.run-watchdog-for-a-month-long-test',
      covers: 'src/store/useStore.ts',
      given: 'a started run expected to take a month, longer than one timer can wait',
      expect: {
        'quiet-before': 'the run is not called overdue before its stuck-run time, two months on',
        'overdue-after': 'once that time has passed, the run is marked overdue',
      },
    },
    () => {
      const monthSec = 30 * 24 * 3600;
      useStore.getState().followRun(NAME, PROGRAM, monthSec);
      deliver(startAcknowledged, report(true));

      vi.advanceTimersByTime(runWatchdogMs(monthSec) - 1);
      expect(useStore.getState().run).toMatchObject({ phase: 'running', overdue: false });
      vi.advanceTimersByTime(1);
      expect(useStore.getState().run).toMatchObject({ phase: 'running', overdue: true });
    },
  );

  behaviour(
    {
      id: 'store.run-kept-across-link-loss',
      covers: 'src/store/useStore.ts',
      given: 'a run seen running, then the link drops and is connected again to a machine still running the test',
      expect: {
        'still-running': 'the run is still under way and its record stays running',
      },
      why: {
        'still-running': 'the machine runs the test from its SD card whether or not the app is connected',
      },
    },
    async () => {
      useStore.getState().followRun(NAME, PROGRAM, EXPECTED_SEC);
      deliver(startAcknowledged, report(true));
      deliver({ kind: 'disconnected', reason: 'serial stream closed' });
      vi.advanceTimersByTime(10_000);
      deliver({ kind: 'connected' }, report(true));
      await settle();

      expect(useStore.getState().run).toMatchObject({ testName: NAME, phase: 'running' });
      expect(folder.updateTestRun).not.toHaveBeenCalled();
    },
  );

  behaviour(
    {
      id: 'store.stopped-run-recorded-as-error',
      covers: 'src/store/useStore.ts',
      given: 'a running test ended by STOP, whose idle state report arrives just before the machine says it aborted the test',
      expect: {
        'record-error': "the run's record is marked error, with the machine's reason",
        'runner-told': 'the runner shows the run ended early, with the reason',
        'not-under-way': 'the run is over, so the next test can be started',
      },
    },
    async () => {
      folder.getTestRunIndex.mockResolvedValue([{ testName: NAME, status: 'running', startedAt: '2026-11-12T10:00:00Z' }]);
      useStore.getState().followRun(NAME, PROGRAM, EXPECTED_SEC);
      deliver(startAcknowledged, report(true));
      vi.advanceTimersByTime(1000);
      deliver(report(false));
      vi.advanceTimersByTime(5);
      deliver(notice(NotificationType.WARN, 'Test aborted: motion disabled'));
      await settle();

      expect(folder.updateTestRun).toHaveBeenCalledTimes(1);
      expect(folder.updateTestRun).toHaveBeenCalledWith(NAME, {
        status: 'error',
        errorMessage: 'Test aborted: motion disabled',
      });
      const run = useStore.getState().run;
      expect(run).toMatchObject({ phase: 'ended', ending: { status: 'error', reason: 'Test aborted: motion disabled' } });
      expect(runInProgress(run)).toBe(false);
    },
  );

  behaviour(
    {
      id: 'store.short-run-completes-on-notice',
      covers: 'src/store/useStore.ts',
      given: 'a test so short that it starts and ends between two state reports, and the machine says "Test Complete!"',
      expect: {
        'record-completed': "the run's record is marked completed as soon as the machine says so",
        'runner-told': 'the runner says the test finished',
      },
    },
    async () => {
      useStore.getState().followRun(NAME, PROGRAM, 0.5);
      deliver(startAcknowledged);
      vi.advanceTimersByTime(470);
      deliver(notice(NotificationType.INFO, 'Test Complete!'));
      await settle();

      expect(folder.updateTestRun).toHaveBeenCalledWith(NAME, expect.objectContaining({ status: 'completed' }));
      expect(useStore.getState().run).toMatchObject({ phase: 'ended', ending: { status: 'completed' } });
    },
  );

  behaviour(
    {
      id: 'store.unopened-program-recorded-as-error',
      covers: 'src/store/useStore.ts',
      given: "an accepted run whose program the machine then says it could not open",
      expect: {
        'record-error': "the run's record is marked error, with the machine's words as the reason",
        'not-under-way': 'the run is over, so the next test can be started',
      },
    },
    async () => {
      useStore.getState().followRun(NAME, PROGRAM, EXPECTED_SEC);
      deliver(startAcknowledged, notice(NotificationType.ERROR, `Failed to open test gcode '${NAME}'`));
      await settle();

      expect(folder.updateTestRun).toHaveBeenCalledWith(NAME, {
        status: 'error',
        errorMessage: `Failed to open test gcode '${NAME}'`,
      });
      expect(runInProgress(useStore.getState().run)).toBe(false);
    },
  );

  behaviour(
    {
      id: 'store.silent-end-completes',
      covers: 'src/store/useStore.ts',
      given: 'a run reported running and then idle, with no word from the machine on how it ended',
      expect: {
        'waits': "the run's record is left running for the grace period after the last report of it running",
        'completed': "the run's record is then marked completed",
      },
    },
    async () => {
      useStore.getState().followRun(NAME, PROGRAM, EXPECTED_SEC);
      deliver(startAcknowledged, report(true));
      for (let i = 0; i < 2; i++) {
        vi.advanceTimersByTime(1000);
        deliver(report(false));
      }
      await settle();
      expect(folder.updateTestRun).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1000);
      deliver(report(false));
      await settle();
      expect(folder.updateTestRun).toHaveBeenCalledWith(NAME, expect.objectContaining({ status: 'completed' }));
    },
  );

  behaviour(
    {
      id: 'store.unstarted-run-recorded-as-error',
      covers: 'src/store/useStore.ts',
      given: 'a run whose start the machine acknowledged, then reports idle every second and never says how it ended',
      expect: {
        'record-error': "once the grace period has passed, the run's record is marked error because the machine accepted the test but never started it",
        'runner-told': 'the runner says the test did not finish, and why',
      },
    },
    async () => {
      useStore.getState().followRun(NAME, PROGRAM, EXPECTED_SEC);
      deliver(startAcknowledged);
      for (let i = 0; i < 5; i++) {
        vi.advanceTimersByTime(1000);
        deliver(report(false));
      }
      await settle();

      expect(folder.updateTestRun).toHaveBeenCalledWith(NAME, {
        status: 'error',
        errorMessage: 'the machine accepted the test but never started it',
      });
      expect(followedRunMessage(useStore.getState().run, true)).toBe(
        `Test ${NAME} did not finish: the machine accepted the test but never started it`,
      );
    },
  );

  behaviour(
    {
      id: 'store.reload-follows-running-test',
      covers: 'src/store/useStore.ts',
      given: 'the app opened again while the machine runs a test, whose record is the newest still marked running',
      expect: {
        'followed-again': 'the run is followed again, so Run test stays unavailable until it ends',
        'ending-recorded': "when the machine says it aborted the test, the run's record is marked error with the machine's reason",
      },
      why: {
        'followed-again':
          'a reload connects to the machine without restarting it, so the test it was running carries on',
      },
    },
    async () => {
      const startedAt = new Date(Date.now() - 5000).toISOString();
      folder.getTestRunIndex.mockResolvedValue([{ testName: NAME, status: 'running', startedAt }]);
      folder.getTestRun.mockResolvedValue({
        id: 'run-18',
        testName: NAME,
        sampleProfileId: 's',
        motionProfileId: 'm',
        sampleProfile: {} as SampleProfile,
        motionProfile: { name: 'Pull', description: '', moves: [] } as unknown as MotionProfile,
        gcode: PROGRAM,
        startedAt,
        status: 'running',
      });
      deliver({ kind: 'connected' }, report(true));
      await settle();

      expect(useStore.getState().run).toMatchObject({ testName: NAME, phase: 'running' });
      expect(runInProgress(useStore.getState().run)).toBe(true);

      deliver(notice(NotificationType.WARN, 'Test aborted: motion disabled'), report(false));
      await settle();
      expect(folder.updateTestRun).toHaveBeenCalledTimes(1);
      expect(folder.updateTestRun).toHaveBeenCalledWith(NAME, {
        status: 'error',
        errorMessage: 'Test aborted: motion disabled',
      });
    },
  );

  behaviour(
    {
      id: 'store.stale-runs-completed-when-idle',
      covers: 'src/store/useStore.ts',
      given: 'the app opened again to an idle machine, with a run record still marked running',
      expect: {
        'completed': 'the run is marked completed, so its data can be downloaded',
        'not-followed': 'no run is followed, so Run test is available',
      },
    },
    async () => {
      folder.getTestRunIndex.mockResolvedValue([
        { testName: NAME, status: 'running', startedAt: '2026-11-12T10:00:00Z' },
      ]);
      deliver({ kind: 'connected' }, report(false));
      await settle();

      expect(folder.updateTestRun).toHaveBeenCalledWith(NAME, expect.objectContaining({ status: 'completed' }));
      expect(runInProgress(useStore.getState().run)).toBe(false);
    },
  );

  behaviour(
    {
      id: 'store.refused-program-names-line',
      covers: 'src/store/useStore.ts',
      given:
        "a run whose start the machine acknowledged, then refused because its check found the program's second line would leave the travel",
      expect: {
        'ended-error': 'the run ends in error at once, without waiting for state reports',
        'line-named':
          'the reason recorded and shown names line 2 of the program, its G-code, and that it would leave the travel',
      },
    },
    async () => {
      device.readProgramCheck.mockResolvedValue({ fault: 'outside-travel', record: 1 });
      useStore.getState().followRun(NAME, PROGRAM, EXPECTED_SEC);
      deliver(startAcknowledged);
      deliver(notice(NotificationType.WARN, 'Test refused: program record 1 would leave the travel, 0 to Position Max'));
      await settle();
      await settle();

      const reason = 'the machine refused its program: line 2 (G1 X25 F3) would leave the travel, 0 to Position Max.';
      expect(useStore.getState().run).toMatchObject({ phase: 'ended', ending: { status: 'error', reason } });
      expect(folder.updateTestRun).toHaveBeenCalledWith(NAME, expect.objectContaining({ status: 'error', errorMessage: reason }));
    },
  );

  behaviour(
    {
      id: 'store.refused-program-check-unread',
      covers: 'src/store/useStore.ts',
      given: "a run the machine refused, whose program check the machine does not answer when it is read",
      expect: {
        'notice-kept': "the run ends in error with the machine's own refusal as the reason",
      },
    },
    async () => {
      device.readProgramCheck.mockRejectedValue(new Error('timeout'));
      useStore.getState().followRun(NAME, PROGRAM, EXPECTED_SEC);
      deliver(startAcknowledged);
      const refusal = 'Test refused: program record 1 would leave the travel, 0 to Position Max';
      deliver(notice(NotificationType.WARN, refusal));
      await settle();
      await settle();

      expect(useStore.getState().run).toMatchObject({ phase: 'ended', ending: { status: 'error', reason: refusal } });
    },
  );
});
