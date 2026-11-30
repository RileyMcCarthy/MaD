import type { SampleProfile } from '@/domain';
import type { CommandResult, RunTestParams } from '@/device/events';
import type { DeviceClient } from '@/device/session';
import type { DataStore } from '@/storage/DataStore';
import { accepted } from '@/device/commandResult';

/** The device calls that start a test (a fake stands in for it in tests). */
export type TestStartDevice = Pick<DeviceClient, 'setMotionEnabled' | 'writeSampleProfile' | 'runTest'>;

export type StartTestResult = { ok: true } | { ok: false; error: string };

/** What the operator sees when the firmware did not take the sample profile. */
export const SAMPLE_PROFILE_WRITE_FAILED =
  "The sample profile couldn't be written to the machine, so the test was not started.";

/**
 * The device steps of starting the already-created run `runArgs.testDataId`:
 * enable motion, send the selected sample profile (its force / displacement /
 * velocity limits), then upload and start the G-code.
 *
 * The sample profile write is the only thing that sends those limits to the
 * firmware, so when the machine does not accept it, or the write throws, the
 * test is NOT started:
 * it would otherwise run with the previous profile's limits still active.
 *
 * An enable the app withholds (firmware it cannot vouch for) ends the start
 * there, so neither the sample profile nor the program is sent.
 *
 * A start that fails at any step leaves the machine as it found it: motion is
 * turned off again only when this start turned it on (it was off before,
 * `motionWasEnabled`, and the machine accepted the enable), and the run's
 * record is marked `error` with the reason. A refused enable changed nothing,
 * so nothing is put back: turning motion off would clear a latched fault. Resolves `{ ok: false, error }`
 * with the message for the operator, or `{ ok: true }` once the test started.
 */
export async function startTestOnDevice(
  device: TestStartDevice,
  store: Pick<DataStore, 'updateTestRun'>,
  sample: SampleProfile,
  runArgs: RunTestParams,
  motionWasEnabled: boolean,
): Promise<StartTestResult> {
  const { result: started, motionTurnedOn } = await sendStart(device, sample, runArgs);
  if (started.ok) return started;
  if (motionTurnedOn && !motionWasEnabled) {
    // Best effort: the link that failed the start may not carry this either.
    await device.setMotionEnabled(false).catch(() => false);
  }
  await store.updateTestRun(runArgs.testDataId, { status: 'error', errorMessage: started.error });
  return started;
}

/**
 * Enable motion, write the sample profile, upload and start: the first step to
 * fail ends it. `motionTurnedOn` says whether the machine accepted the enable.
 */
async function sendStart(
  device: TestStartDevice,
  sample: SampleProfile,
  runArgs: RunTestParams,
): Promise<{ result: StartTestResult; motionTurnedOn: boolean }> {
  // Motion is gated by the firmware state machine: a test won't move the
  // gantry unless motion is enabled first.
  let enabled: CommandResult;
  try {
    enabled = await device.setMotionEnabled(true);
  } catch (err) {
    return { result: { ok: false, error: `Test failed: ${why(err)}` }, motionTurnedOn: false };
  }
  // The app withheld the enable (firmware it cannot vouch for): nothing else
  // of the start may be sent either.
  if (enabled.outcome === 'withheld') {
    return { result: { ok: false, error: `Test failed: ${enabled.why}` }, motionTurnedOn: false };
  }
  return { result: await sendProgram(device, sample, runArgs), motionTurnedOn: accepted(enabled) };
}

function why(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Write the sample profile, then upload and start the program. */
async function sendProgram(
  device: TestStartDevice,
  sample: SampleProfile,
  runArgs: RunTestParams,
): Promise<StartTestResult> {
  let written: boolean;
  try {
    written = accepted(await device.writeSampleProfile(sample));
  } catch (err) {
    return { ok: false, error: `${SAMPLE_PROFILE_WRITE_FAILED} (${why(err)})` };
  }
  if (!written) return { ok: false, error: SAMPLE_PROFILE_WRITE_FAILED };

  try {
    const result = await device.runTest(runArgs);
    return result.success ? { ok: true } : { ok: false, error: `Test failed: ${result.error ?? 'unknown'}` };
  } catch (err) {
    return { ok: false, error: `Test failed: ${why(err)}` };
  }
}
