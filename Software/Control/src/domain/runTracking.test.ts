import { describe, expect } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import {
  RUN_END_GRACE_MS,
  followedRunMessage,
  noticeRunTrack,
  runEndingFromNotice,
  runWatchdogMs,
  runningRunToFollow,
  stepRunTrack,
  staleRunningRuns,
  type FollowedRun,
  type RunTrack,
} from './runTracking';

const idle = { testRunning: false };
const running = { testRunning: true };
const starting: RunTrack = { testName: '000007', acceptedAtMs: null, seenRunningAtMs: null, lastHeardAtMs: null, outOfTouch: false };
const accepted: RunTrack = { ...starting, acceptedAtMs: 1000 };

describe('test run tracking', () => {
  behaviour(
    {
      id: 'run-tracking.idle-while-uploading',
      covers: 'src/domain/runTracking.ts#stepRunTrack',
      given: 'a run whose program is still being sent, with the machine idle',
      expect: { 'still-waiting': 'the run is not treated as finished' },
      why: { 'still-waiting': 'the machine stays idle until the whole program has arrived and the test starts' },
    },
    () => {
      const step = stepRunTrack(starting, idle, 60_000);
      expect(step.ended).toBeUndefined();
      expect(step.track).toEqual(starting);
    },
  );

  behaviour(
    {
      id: 'run-tracking.running-then-idle',
      covers: 'src/domain/runTracking.ts#stepRunTrack',
      given: 'an accepted run the machine reports running and then idle, without saying how it ended',
      expect: {
        'waits-for-word': 'the run is not finished while the machine has been idle for less than the grace period since it last reported the test running',
        'completed-after-grace': 'once the grace period has passed, the run is finished as completed',
      },
      why: {
        'waits-for-word':
          "the machine's word on how the test ended can arrive just after a report that shows it idle",
      },
    },
    () => {
      const seen = stepRunTrack(accepted, running, 5000);
      expect(seen.ended).toBeUndefined();
      expect(stepRunTrack(seen.track, idle, 5000 + RUN_END_GRACE_MS - 1).ended).toBeUndefined();
      const done = stepRunTrack(seen.track, idle, 5000 + RUN_END_GRACE_MS);
      expect(done.ended).toEqual({ status: 'completed' });
      expect(done.track).toBeNull();
    },
  );

  behaviour(
    {
      id: 'run-tracking.accepted-never-started',
      covers: 'src/domain/runTracking.ts#stepRunTrack',
      given: 'an accepted run the machine reports idle every second and never says how it ended',
      expect: {
        'waits-grace': 'the run is not finished while the machine has been idle for less than the grace period since the start was accepted',
        'error-after-grace':
          'once the grace period has passed, the run is finished in error because the machine accepted the test but never started it',
      },
      why: {
        'error-after-grace':
          'a test that ran, however short, is either seen running or ends with the machine saying how; with neither, the test never ran',
      },
    },
    () => {
      let track: RunTrack | null = accepted;
      for (const at of [2000, 3000]) track = stepRunTrack(track, idle, at).track;
      expect(stepRunTrack(track, idle, 1000 + RUN_END_GRACE_MS - 1).ended).toBeUndefined();
      const step = stepRunTrack(track, idle, 1000 + RUN_END_GRACE_MS);
      expect(step.ended).toEqual({ status: 'error', reason: 'the machine accepted the test but never started it' });
      expect(step.track).toBeNull();
    },
  );

  behaviour(
    {
      id: 'run-tracking.unseen-start-while-away',
      covers: 'src/domain/runTracking.ts#stepRunTrack',
      given: 'an accepted run never reported running, and the first state report after the start comes long after it, with the machine idle',
      expect: { 'completed': 'the run is finished as completed at that report' },
      why: {
        'completed': 'the machine went unheard for longer than the grace period, so the test may have started and ended unseen, its word on how lost with the link',
      },
    },
    () => {
      expect(stepRunTrack(accepted, idle, 60_000).ended).toEqual({ status: 'completed' });
    },
  );

  behaviour(
    {
      id: 'run-tracking.unknown-state',
      covers: 'src/domain/runTracking.ts#stepRunTrack',
      given: 'a run that was seen running, while the machine state is unknown (the link dropped)',
      expect: { 'kept': 'the run stays tracked and is not finished' },
      why: { 'kept': 'the machine keeps running the test from its SD card while the app is disconnected' },
    },
    () => {
      const seen: RunTrack = { ...accepted, seenRunningAtMs: 2000 };
      const step = stepRunTrack(seen, null, 99_000);
      expect(step.ended).toBeUndefined();
      expect(step.track).toEqual({ ...seen, outOfTouch: true });
    },
  );

  behaviour(
    {
      id: 'run-tracking.ended-unseen-while-away',
      covers: 'src/domain/runTracking.ts#stepRunTrack',
      given: 'a run seen running before the link dropped, and the first report after reconnecting long after shows the machine idle',
      expect: { 'completed': 'the run is finished as completed at that first report' },
      why: { 'completed': 'the test ended while the app was away, so the machine\'s word on how was never heard' },
    },
    () => {
      const seen: RunTrack = { ...accepted, seenRunningAtMs: 5000 };
      expect(stepRunTrack(seen, idle, 60_000).ended).toEqual({ status: 'completed' });
    },
  );

  behaviour(
    {
      id: 'run-tracking.complete-notice-ends-run',
      covers: 'src/domain/runTracking.ts#noticeRunTrack',
      given: 'an accepted run never reported running, and the machine says "Test Complete!"',
      expect: { 'completed-at-once': 'the run is finished as completed straight away' },
      why: { 'completed-at-once': 'a test shorter than a second can start and end between two state reports' },
    },
    () => {
      const step = noticeRunTrack(accepted, 'Test Complete!');
      expect(step.ended).toEqual({ status: 'completed' });
      expect(step.track).toBeNull();
    },
  );

  behaviour(
    {
      id: 'run-tracking.early-end-notice',
      covers: 'src/domain/runTracking.ts#runEndingFromNotice',
      given: 'the machine says it aborted the test: motion turned off, or a waveform it could not deliver',
      expect: { 'error-with-reason': "the run ended in error, with the machine's words as the reason" },
    },
    () => {
      for (const text of ['Test aborted: motion disabled', 'Test aborted: waveform refused']) {
        expect(runEndingFromNotice(text, '000007')).toEqual({ status: 'error', reason: text });
      }
    },
  );

  behaviour(
    {
      id: 'run-tracking.sample-limit-notice',
      covers: 'src/domain/runTracking.ts#runEndingFromNotice',
      given: 'the machine says it stopped the test because the sample reached a limit of its sample profile',
      expect: { 'completed': 'the run is completed' },
      why: { 'completed': "the sample profile's limits are part of the test, so reaching one is how that test ends" },
    },
    () => {
      expect(runEndingFromNotice('Test stopped: sample limit exceeded', '000007')).toEqual({ status: 'completed' });
    },
  );

  behaviour(
    {
      id: 'run-tracking.open-failure-notice',
      covers: 'src/domain/runTracking.ts#runEndingFromNotice',
      given: 'the machine says it could not open a test program',
      expect: {
        'own-program': "a failure naming the run's own program ends the run in error, with the machine's words as the reason",
        'other-program': "a failure naming another program says nothing about the run",
      },
    },
    () => {
      expect(runEndingFromNotice("Failed to open test gcode '000007'", '000007')).toEqual({
        status: 'error',
        reason: "Failed to open test gcode '000007'",
      });
      expect(runEndingFromNotice("Failed to open test gcode '000006'", '000007')).toBeNull();
    },
  );

  behaviour(
    {
      id: 'run-tracking.other-notices',
      covers: 'src/domain/runTracking.ts#runEndingFromNotice',
      given: 'a notification from the machine about something other than a test ending',
      expect: { 'no-ending': 'it says nothing about how the run ended' },
    },
    () => {
      expect(runEndingFromNotice('Machine profile saved to SD Card, please reboot\n', '000007')).toBeNull();
      expect(noticeRunTrack(accepted, 'Recording incomplete: 12 samples were dropped').track).toEqual(accepted);
    },
  );

  behaviour(
    {
      id: 'run-tracking.ending-before-accept',
      covers: 'src/domain/runTracking.ts#noticeRunTrack',
      given: 'a run whose program is still being sent, and the machine says a test ended',
      expect: { 'kept': 'the run is still followed, waiting for its start' },
      why: { 'kept': 'a test cannot end before the machine has accepted its start, so the ending is a test that ran before' },
    },
    () => {
      const step = noticeRunTrack(starting, 'Test aborted: motion disabled');
      expect(step.ended).toBeUndefined();
      expect(step.track).toEqual(starting);
    },
  );

  behaviour(
    {
      id: 'run-tracking.stale-runs',
      covers: 'src/domain/runTracking.ts#staleRunningRuns',
      given: 'run records still marked running, with the machine idle',
      expect: {
        'untracked-stale': 'every running record the app is not tracking is reported as over',
        'tracked-kept': 'the run the app is tracking is left alone',
        'others-ignored': 'records in any other status are left alone',
      },
    },
    () => {
      const runs = [
        { testName: '000001', status: 'running' },
        { testName: '000002', status: 'completed' },
        { testName: '000003', status: 'running' },
      ];
      const stale = staleRunningRuns(runs, idle, '000003');
      expect(stale).toContain('000001');
      expect(stale).not.toContain('000003');
      expect(stale).not.toContain('000002');
    },
  );

  behaviour(
    {
      id: 'run-tracking.stale-needs-idle',
      covers: 'src/domain/runTracking.ts#staleRunningRuns',
      given: 'a record marked running while the machine is running a test or its state is unknown',
      expect: { 'none-stale': 'no record is reported as over' },
    },
    () => {
      const runs = [{ testName: '000001', status: 'running' }];
      expect(staleRunningRuns(runs, running, null)).toEqual([]);
      expect(staleRunningRuns(runs, null, null)).toEqual([]);
    },
  );

  behaviour(
    {
      id: 'run-tracking.runner-quiet-while-sending',
      covers: 'src/domain/runTracking.ts#followedRunMessage',
      given: 'a run whose program is still being sent, connected or with the link dropped',
      expect: { 'no-status': 'the runner shows no status for the run until its start succeeds or fails' },
      why: { 'no-status': 'a test the machine has not accepted cannot be running on it' },
    },
    () => {
      const run: FollowedRun = { testName: '000007', expectedSec: 5, phase: 'starting' };
      expect(followedRunMessage(run, true)).toBeNull();
      expect(followedRunMessage(run, false)).toBeNull();
    },
  );

  behaviour(
    {
      id: 'run-tracking.runner-link-lost-mid-test',
      covers: 'src/domain/runTracking.ts#followedRunMessage',
      given: 'a run the machine accepted, after the link dropped',
      expect: {
        'continues': 'the runner says the test continues on the machine and to reconnect to monitor it',
      },
    },
    () => {
      const run: FollowedRun = { testName: '000007', expectedSec: 5, phase: 'running', overdue: false };
      expect(followedRunMessage(run, false)).toBe(
        'Disconnected during 000007; the test continues on the machine. Reconnect to monitor.',
      );
    },
  );

  behaviour(
    {
      id: 'run-tracking.runner-ending',
      covers: 'src/domain/runTracking.ts#followedRunMessage',
      given: 'a run the machine has ended',
      expect: {
        'completed': 'a completed run is reported finished, with where to download its data',
        'early-end': "a run ended early is reported as not finished, with the machine's reason",
      },
    },
    () => {
      const done: FollowedRun = { testName: '000007', expectedSec: 5, phase: 'ended', ending: { status: 'completed' } };
      expect(followedRunMessage(done, true)).toBe('Test 000007 finished. Download its data from Test runs.');
      const stopped: FollowedRun = {
        testName: '000007',
        expectedSec: 5,
        phase: 'ended',
        ending: { status: 'error', reason: 'Test aborted: motion disabled' },
      };
      expect(followedRunMessage(stopped, true)).toBe('Test 000007 did not finish: Test aborted: motion disabled');
    },
  );

  behaviour(
    {
      id: 'run-tracking.runner-overdue',
      covers: 'src/domain/runTracking.ts#followedRunMessage',
      given: 'a run that has gone past its stuck-run time while connected',
      expect: {
        'names-times': 'the runner says how long the run has gone and how long it should take',
        'offers-resolution': 'the runner says the firmware may be stuck and that the run can be marked done or failed in History',
      },
    },
    () => {
      const run: FollowedRun = { testName: '000007', expectedSec: 20, phase: 'running', overdue: true };
      const text = followedRunMessage(run, true) ?? '';
      expect(text).toContain('000007 has run ~55s (expected ~20s)');
      expect(text).toContain('The firmware may be stuck — you can mark the run done or failed in History.');
    },
  );

  behaviour(
    {
      id: 'run-tracking.watchdog-time',
      covers: 'src/domain/runTracking.ts#runWatchdogMs',
      given: 'runs expected to take different lengths of time',
      expect: {
        'twice-plus-margin': 'a run is overdue after twice its expected time plus 15 seconds',
        'floor': 'no run is overdue in under 30 seconds',
      },
    },
    () => {
      expect(runWatchdogMs(20)).toBe(55_000);
      expect(runWatchdogMs(1)).toBe(30_000);
    },
  );

  behaviour(
    {
      id: 'run-tracking.running-run-to-follow',
      covers: 'src/domain/runTracking.ts#runningRunToFollow',
      given: 'run records of which several are still marked running, and a machine reporting a test running',
      expect: {
        'newest-running': 'the run to follow again is the newest one still marked running',
        'idle-none': 'with the machine idle there is no run to follow',
      },
      why: { 'newest-running': 'the machine runs one test at a time, so older runs still marked running are over' },
    },
    () => {
      const runs = [
        { testName: '000001', status: 'running', startedAt: '2026-11-12T09:00:00Z' },
        { testName: '000003', status: 'running', startedAt: '2026-11-12T11:00:00Z' },
        { testName: '000004', status: 'completed', startedAt: '2026-11-12T12:00:00Z' },
        { testName: '000002', status: 'running', startedAt: '2026-11-12T10:00:00Z' },
      ];
      expect(runningRunToFollow(runs, running)).toBe('000003');
      expect(runningRunToFollow(runs, idle)).toBeNull();
    },
  );
});
