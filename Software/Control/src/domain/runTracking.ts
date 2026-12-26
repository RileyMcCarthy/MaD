/**
 * Deciding when, and how, a test run has ended, from the machine's own reports.
 *
 * The machine runs a test from its SD card. When the test ends it says how, in
 * a notification: "Test Complete!" once the program has run to its end,
 * "Test stopped: sample limit exceeded" once the sample has reached a limit of
 * its sample profile (the test's own end condition, so the run is completed
 * too), a "Test aborted: ..." warning when something ended it early (motion
 * turned off, a waveform it could not deliver), a "Test refused: ..." warning
 * when its check of the program found a record it would not run (nothing
 * moved), or an error naming the program when it could not open it. Its state, polled
 * about once a second, also says whether a test is running.
 *
 * The run is followed from the press of Run test. Until the machine accepts
 * the start it is idle while the program is still being sent, and an ending it
 * reports then belongs to whatever ran before. Once the start is accepted, the
 * machine's notification ends the run, however short the run was.
 *
 * The state reports cover an ending whose notification never arrived (it was
 * lost, or the link was down when the test ended): once the machine has been
 * idle for `graceMs` since it accepted the start or last reported the test
 * running, the test is over and taken as completed, as a run left running by
 * a reload is (`staleRunningRuns`). A test that ran was either reported
 * running or, if shorter than the poll, ended with a notification; so when
 * the machine was heard throughout and did neither, it accepted the test but
 * never started it, and the run ends in error.
 *
 * A machine found running a test the app is not following (the page was
 * reloaded mid-test) is running the newest run still marked running
 * (`runningRunToFollow`), which is then followed again.
 */

import { isProgramRefusal } from './programRefusal';

/** How a run ended: ran to its end, or ended early for the machine's `reason`. */
export type RunEnding = { status: 'completed' } | { status: 'error'; reason: string };

export interface RunTrack {
  testName: string;
  /** When the machine accepted the start (ms), or null while the program is still being sent. */
  acceptedAtMs: number | null;
  /** When a state report last showed the test running (ms), or null if none has. */
  seenRunningAtMs: number | null;
  /** When the last state report since the start was accepted arrived (ms), or null if none has. */
  lastHeardAtMs: number | null;
  /** Whether the machine has gone unheard for the grace period or longer since it accepted the start. */
  outOfTouch: boolean;
}

export interface RunTrackStep {
  track: RunTrack | null;
  /** Set when this step decided how the followed run ended. */
  ended?: RunEnding;
}

/** How long an accepted run's machine may sit idle, saying nothing, before the run counts as over. */
export const RUN_END_GRACE_MS = 3000;

/** Why an accepted run the machine was heard idle throughout ended in error. */
export const NEVER_STARTED = 'the machine accepted the test but never started it';

/** Characters of a run's name the machine keeps as its program's name. */
const PROGRAM_ID_LENGTH = 6;

const TEST_COMPLETE = 'Test Complete!';
const SAMPLE_LIMIT_REACHED = 'Test stopped: sample limit exceeded';
const ABORTED = /^Test aborted: /;
const OPEN_FAILED = /^Failed to open test gcode '([^']*)'/;

/** A state report about the followed run. */
export function stepRunTrack(
  track: RunTrack | null,
  machine: { testRunning: boolean } | null,
  nowMs: number,
  graceMs: number = RUN_END_GRACE_MS,
): RunTrackStep {
  if (track === null || track.acceptedAtMs === null) return { track };
  if (machine === null) return { track: { ...track, outOfTouch: true } };
  const heard: RunTrack = {
    ...track,
    lastHeardAtMs: nowMs,
    outOfTouch: track.outOfTouch || nowMs - (track.lastHeardAtMs ?? track.acceptedAtMs) >= graceMs,
  };
  if (machine.testRunning) return { track: { ...heard, seenRunningAtMs: nowMs } };
  const lastActiveMs = Math.max(track.acceptedAtMs, track.seenRunningAtMs ?? track.acceptedAtMs);
  if (nowMs - lastActiveMs < graceMs) return { track: heard };
  const ended: RunEnding =
    track.seenRunningAtMs === null && !heard.outOfTouch
      ? { status: 'error', reason: NEVER_STARTED }
      : { status: 'completed' };
  return { track: null, ended };
}

/** A notification from the machine, while following a run. */
export function noticeRunTrack(track: RunTrack | null, message: string): RunTrackStep {
  if (track === null || track.acceptedAtMs === null) return { track };
  const ended = runEndingFromNotice(message, track.testName);
  return ended === null ? { track } : { track: null, ended };
}

/** How the machine's notification `message` says the test `testName` ended, or null when it says nothing of it. */
export function runEndingFromNotice(message: string, testName: string): RunEnding | null {
  const text = message.trim();
  if (text === TEST_COMPLETE || text === SAMPLE_LIMIT_REACHED) return { status: 'completed' };
  if (ABORTED.test(text) || isProgramRefusal(text)) return { status: 'error', reason: text };
  const open = OPEN_FAILED.exec(text);
  if (open !== null && open[1] === testName.slice(0, PROGRAM_ID_LENGTH)) return { status: 'error', reason: text };
  return null;
}

/**
 * The run the app follows, as the operator sees it: from the press of Run
 * test until the next one.
 *  - `starting`: the program is still being sent.
 *  - `running`: the machine accepted the start; `overdue` once the run has
 *    gone past its stuck-run watchdog (`runWatchdogMs`) without ending.
 *  - `ended`: the machine ended it, as `ending` says.
 *  - `failed`: the start failed, for `reason`.
 */
export type FollowedRun =
  | { testName: string; expectedSec: number; phase: 'starting' }
  | { testName: string; expectedSec: number; phase: 'running'; overdue: boolean }
  | { testName: string; expectedSec: number; phase: 'ended'; ending: RunEnding }
  | { testName: string; expectedSec: number; phase: 'failed'; reason: string };

/** Whether a run is between Run test and its end, so no other test may start. */
export function runInProgress(run: FollowedRun | null): boolean {
  return run !== null && (run.phase === 'starting' || run.phase === 'running');
}

/** How long a run may go without ending before the operator is told the machine may be stuck. */
export function runWatchdogMs(expectedSec: number): number {
  return Math.max(30_000, expectedSec * 2 * 1000 + 15_000);
}

/** What the test runner says about the followed run, or null when nothing. */
export function followedRunMessage(run: FollowedRun | null, connected: boolean): string | null {
  if (run === null) return null;
  const name = run.testName;
  switch (run.phase) {
    case 'starting':
      return null;
    case 'failed':
      return run.reason;
    case 'ended':
      return run.ending.status === 'completed'
        ? `Test ${name} finished. Download its data from Test runs.`
        : `Test ${name} did not finish: ${run.ending.reason}`;
    case 'running':
      if (!connected) {
        return `Disconnected during ${name}; the test continues on the machine. Reconnect to monitor.`;
      }
      if (run.overdue) {
        return (
          `${name} has run ~${Math.round(runWatchdogMs(run.expectedSec) / 1000)}s ` +
          `(expected ~${Math.max(1, Math.round(run.expectedSec))}s). ` +
          'The firmware may be stuck — you can mark the run done or failed in History.'
        );
      }
      return `Test ${name} started.`;
  }
}

/**
 * The run a machine is running when the app finds it running a test it is not
 * following (the page was reloaded, or the app reopened, mid-test): the newest
 * record still marked running, since the machine runs one test at a time. Null
 * when the machine is not running a test or no record is marked running.
 */
export function runningRunToFollow(
  runs: ReadonlyArray<{ testName: string; status: string; startedAt: string }>,
  machine: { testRunning: boolean } | null,
): string | null {
  if (machine === null || !machine.testRunning) return null;
  let newest: { testName: string; startedAt: string } | null = null;
  for (const r of runs) {
    if (r.status === 'running' && (newest === null || r.startedAt > newest.startedAt)) newest = r;
  }
  return newest?.testName ?? null;
}

/** Names of runs marked running that are over: the machine is idle and nothing tracks them. */
export function staleRunningRuns(
  runs: ReadonlyArray<{ testName: string; status: string }>,
  machine: { testRunning: boolean } | null,
  trackedName: string | null,
): string[] {
  if (machine === null || machine.testRunning) return [];
  return runs.filter((r) => r.status === 'running' && r.testName !== trackedName).map((r) => r.testName);
}
