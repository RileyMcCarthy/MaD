/**
 * The device steps TestRunner takes to start a test (issue #238): the selected
 * sample profile is the only thing that sends its limits to the firmware, so it
 * must be written before the test starts, and a refused write must stop the
 * start and fail the run.
 */
import { describe, expect, it, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import type { SampleProfile } from '@/domain';
import type { CommandResult, RunTestParams, RunTestResult } from '@/device/events';
import { ACCEPTED } from '@/device/commandResult';
import {
  SAMPLE_PROFILE_WRITE_FAILED,
  startTestOnDevice,
  type TestStartDevice,
} from './startTestOnDevice';

const SAMPLE: SampleProfile = {
  maxForce: 500,
  maxVelocity: 10,
  maxDisplacement: 40,
  sampleWidth: 6,
  sampleThickness: 2,
  serial: 'S-238',
};

const RUN_ARGS: RunTestParams = {
  gcode: ['G90', 'G1 X10 F5', 'G122'],
  gcodeId: '000238',
  testDataId: '000238',
  gaugeLengthMm: 25,
};

/** A fake device that logs each call, in order. */
function fakeDevice(write: () => Promise<CommandResult>, run?: Partial<RunTestResult>) {
  const calls: string[] = [];
  const device = {
    setMotionEnabled: vi.fn(async (enabled: boolean): Promise<CommandResult> => {
      calls.push(enabled ? 'setMotionEnabled' : 'setMotionDisabled');
      return ACCEPTED;
    }),
    writeSampleProfile: vi.fn(async (_profile: SampleProfile) => {
      calls.push('writeSampleProfile');
      return write();
    }),
    runTest: vi.fn(async (params: RunTestParams): Promise<RunTestResult> => {
      calls.push('runTest');
      return { success: true, gcodeId: params.gcodeId, testDataId: params.testDataId, ...run };
    }),
  } satisfies TestStartDevice;
  return { device, calls };
}

function fakeStore() {
  return { updateTestRun: vi.fn(async () => true) };
}

describe('startTestOnDevice', () => {
  behaviour(
    {
      id: 'test-runner.sample-profile-written-before-start',
      covers: 'src/ui/components/startTestOnDevice.ts#startTestOnDevice',
      given: 'the operator starts a test with a sample profile selected',
      expect: {
        'selected-profile-sent': 'the selected sample profile is sent to the machine',
        'sent-before-start': 'the sample profile is sent before the test is started',
      },
      why: {
        'sent-before-start':
          "the sample profile carries the force, displacement and speed limits the firmware enforces for the whole test",
      },
    },
    async () => {
      const { device, calls } = fakeDevice(async () => ACCEPTED);
      const store = fakeStore();

      const started = await startTestOnDevice(device, store, SAMPLE, RUN_ARGS, false);

      expect(started).toEqual({ ok: true });
      expect(device.writeSampleProfile).toHaveBeenCalledWith(SAMPLE);
      expect(device.runTest).toHaveBeenCalledWith(RUN_ARGS);
      expect(calls).toEqual(['setMotionEnabled', 'writeSampleProfile', 'runTest']);
      expect(store.updateTestRun).not.toHaveBeenCalled();
    },
  );

  behaviour(
    {
      id: 'test-runner.refused-sample-profile-stops-start',
      covers: 'src/ui/components/startTestOnDevice.ts#startTestOnDevice',
      given: 'the machine refuses the sample profile when a test is started',
      expect: {
        'test-not-started': 'the test is not started',
        'run-marked-error': 'the run is recorded as an error',
        'operator-told': "the operator is told the sample profile couldn't be written to the machine",
      },
    },
    async () => {
      const { device } = fakeDevice(async () => ({ outcome: 'refused' }));
      const store = fakeStore();

      const started = await startTestOnDevice(device, store, SAMPLE, RUN_ARGS, false);

      expect(device.runTest).not.toHaveBeenCalled();
      expect(store.updateTestRun).toHaveBeenCalledWith('000238', {
        status: 'error',
        errorMessage: SAMPLE_PROFILE_WRITE_FAILED,
      });
      expect(started).toEqual({ ok: false, error: SAMPLE_PROFILE_WRITE_FAILED });
    },
  );

  behaviour(
    {
      id: 'test-runner.failed-sample-profile-send-stops-start',
      covers: 'src/ui/components/startTestOnDevice.ts#startTestOnDevice',
      given: 'sending the sample profile to the machine fails with an error when a test is started',
      expect: {
        'test-not-started': 'the test is not started',
        'run-marked-error': 'the run is recorded as an error',
        'operator-told':
          "the operator is told the sample profile couldn't be written to the machine, along with the error",
      },
    },
    async () => {
      const { device } = fakeDevice(async () => {
        throw new Error('Timed out waiting for acknowledgement');
      });
      const store = fakeStore();

      const started = await startTestOnDevice(device, store, SAMPLE, RUN_ARGS, false);

      expect(device.runTest).not.toHaveBeenCalled();
      expect(store.updateTestRun).toHaveBeenCalledWith('000238', expect.objectContaining({ status: 'error' }));
      expect(started.ok).toBe(false);
      if (started.ok) return;
      expect(started.error).toContain(SAMPLE_PROFILE_WRITE_FAILED);
      expect(started.error).toContain('Timed out waiting for acknowledgement');
    },
  );

  it('marks the run as an error when the machine rejects the test itself', async () => {
    const { device } = fakeDevice(async () => ACCEPTED, { success: false, error: 'busy' });
    const store = fakeStore();

    const started = await startTestOnDevice(device, store, SAMPLE, RUN_ARGS, false);

    expect(store.updateTestRun).toHaveBeenCalledWith('000238', { status: 'error', errorMessage: 'Test failed: busy' });
    expect(started).toEqual({ ok: false, error: 'Test failed: busy' });
  });

  behaviour(
    {
      id: 'test-runner.refused-start-restores-motion',
      covers: 'src/ui/components/startTestOnDevice.ts#startTestOnDevice',
      given: 'motion turned off, and a test start the app refuses after turning motion on for it',
      expect: {
        'motion-off-again': 'motion is turned off again once the start has failed',
        'run-records-why': 'the run is recorded as an error with the reason the start failed',
      },
      why: {
        'motion-off-again': 'a start that did not happen must leave the machine as the operator had it',
      },
    },
    async () => {
      const refusal = 'Move F=5000 mm/s exceeds the limit; refusing to send.';
      const { device, calls } = fakeDevice(async () => ACCEPTED, { success: false, error: refusal });
      const store = fakeStore();

      const started = await startTestOnDevice(device, store, SAMPLE, RUN_ARGS, false);

      expect(calls).toEqual(['setMotionEnabled', 'writeSampleProfile', 'runTest', 'setMotionDisabled']);
      expect(store.updateTestRun).toHaveBeenCalledWith('000238', {
        status: 'error',
        errorMessage: `Test failed: ${refusal}`,
      });
      expect(started).toEqual({ ok: false, error: `Test failed: ${refusal}` });
    },
  );

  behaviour(
    {
      id: 'test-runner.lost-start-restores-motion',
      covers: 'src/ui/components/startTestOnDevice.ts#startTestOnDevice',
      given: 'motion turned off, and a test start whose upload fails with an error part-way',
      expect: {
        'motion-off-again': 'motion is turned off again once the start has failed',
        'operator-told': 'the start fails with the error, for the operator',
      },
    },
    async () => {
      const { device, calls } = fakeDevice(async () => ACCEPTED);
      device.runTest.mockRejectedValueOnce(new Error('the connection to the machine was closed before it answered'));
      const store = fakeStore();

      const started = await startTestOnDevice(device, store, SAMPLE, RUN_ARGS, false);

      expect(calls).toEqual(['setMotionEnabled', 'writeSampleProfile', 'setMotionDisabled']);
      expect(started).toEqual({
        ok: false,
        error: 'Test failed: the connection to the machine was closed before it answered',
      });
    },
  );

  behaviour(
    {
      id: 'test-runner.refused-enable-left-as-it-was',
      covers: 'src/ui/components/startTestOnDevice.ts#startTestOnDevice',
      given: 'motion turned off, and a test start whose request to turn motion on the machine refuses (a latched fault)',
      expect: {
        'no-motion-off-sent': 'no request to turn motion off is sent after the start fails',
      },
      why: {
        'no-motion-off-sent':
          'turning motion off is how a latched stall is cleared, so a start that changed nothing must not send it',
      },
    },
    async () => {
      const { device, calls } = fakeDevice(async () => ACCEPTED, { success: false, error: 'MOTION_DISABLED' });
      device.setMotionEnabled.mockImplementation(async (enabled: boolean): Promise<CommandResult> => {
        calls.push(enabled ? 'setMotionEnabled' : 'setMotionDisabled');
        return enabled ? { outcome: 'refused' } : ACCEPTED;
      });

      const started = await startTestOnDevice(device, fakeStore(), SAMPLE, RUN_ARGS, false);

      expect(started.ok).toBe(false);
      expect(calls).not.toContain('setMotionDisabled');
    },
  );

  behaviour(
    {
      id: 'test-runner.withheld-enable-sends-nothing-more',
      covers: 'src/ui/components/startTestOnDevice.ts#startTestOnDevice',
      given: 'a test start whose request to turn motion on the app withholds, because it cannot vouch for the firmware',
      expect: {
        'nothing-else-sent': 'neither the sample profile nor the program is sent',
        'run-records-why': 'the start fails, and the run is recorded as an error, with the reason the app gave',
      },
    },
    async () => {
      const reason = "The machine's firmware is too old for this version of MaD Control.";
      const { device, calls } = fakeDevice(async () => ACCEPTED);
      device.setMotionEnabled.mockImplementation(async (enabled: boolean): Promise<CommandResult> => {
        calls.push(enabled ? 'setMotionEnabled' : 'setMotionDisabled');
        return enabled ? { outcome: 'withheld', why: reason } : ACCEPTED;
      });
      const store = fakeStore();

      const started = await startTestOnDevice(device, store, SAMPLE, RUN_ARGS, false);

      expect(calls).toEqual(['setMotionEnabled']);
      expect(started).toEqual({ ok: false, error: `Test failed: ${reason}` });
      expect(store.updateTestRun).toHaveBeenCalledWith('000238', { status: 'error', errorMessage: `Test failed: ${reason}` });
    },
  );

  behaviour(
    {
      id: 'test-runner.failed-start-keeps-motion-on',
      covers: 'src/ui/components/startTestOnDevice.ts#startTestOnDevice',
      given: 'motion already turned on by the operator, and a test start the machine refuses',
      expect: { 'motion-left-on': 'motion is left on' },
    },
    async () => {
      const { device, calls } = fakeDevice(async () => ACCEPTED, { success: false, error: 'busy' });

      await startTestOnDevice(device, fakeStore(), SAMPLE, RUN_ARGS, true);

      expect(calls).not.toContain('setMotionDisabled');
    },
  );
});
