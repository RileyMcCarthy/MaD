import { describe, expect } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { buildExportCsv } from './exportCsv';
import { DriveReadyInput, type TestRunEntry } from './types';

const csv = 'time_us,force_mN,position_nm,setpoint_nm\n0,0,0,0\n';

function run(over: Partial<TestRunEntry> = {}): TestRunEntry {
  return {
    id: 'id-1',
    testName: '000042',
    sampleProfileId: 'sp',
    motionProfileId: 'mp',
    sampleProfile: {
      maxForce: 100,
      maxVelocity: 10,
      maxDisplacement: 50,
      sampleWidth: 12,
      sampleThickness: 3,
      serial: 'PDMS-10A',
    },
    motionProfile: { name: 'Cyclic', description: '', sets: [] },
    gcode: ['G1 X1 F1', 'G122'],
    startedAt: '2026-01-15T12:00:00.000Z',
    completedAt: '2026-01-15T12:01:00.000Z',
    status: 'completed',
    dataFilePath: 'testRuns/000042.csv',
    downloadedAt: '2026-01-15T12:05:00.000Z',
    gaugeLengthMm: 25.4,
    ...over,
  };
}

describe('buildExportCsv', () => {
  behaviour(
    {
      id: 'export.csv-header-names-the-run',
      covers: 'src/domain/exportCsv.ts#buildExportCsv',
      given: 'a downloaded run with sample, motion, and gauge length, plus the raw sample CSV',
      expect: {
        'header-names-the-run':
          'the exported CSV opens with comment lines naming the test, how it ended, when it was downloaded, start, completion, motion profile, sample profile and gauge length',
        'blank-line-before-rows': 'a blank line separates the comments from the sample rows',
        'rows-unchanged': 'the raw sample rows follow unchanged at the end',
      },
    },
    () => {
      const out = buildExportCsv(run(), csv);
      expect(out).toContain('# Test: 000042');
      expect(out).toContain('# Status: completed');
      expect(out).toContain('# Downloaded: 2026-01-15T12:05:00.000Z');
      expect(out).toContain('# Started: 2026-01-15T12:00:00.000Z');
      expect(out).toContain('# Completed: 2026-01-15T12:01:00.000Z');
      expect(out).toContain('# Motion profile: Cyclic');
      expect(out).toContain('# Sample profile: PDMS-10A (maxForce=100N, maxDisp=50mm, w×t=12×3mm)');
      expect(out).toContain('# Gauge length (mm): 25.4');
      expect(out.endsWith(csv)).toBe(true);
      expect(out.split('\n').filter((l) => l === '').length).toBeGreaterThanOrEqual(1);
    },
  );

  behaviour(
    {
      id: 'export.csv-omits-absent-fields',
      covers: 'src/domain/exportCsv.ts#buildExportCsv',
      given: 'a run with no completion time, no motion profile, no sample profile, and no gauge length',
      expect: {
        'absent-fields-omitted':
          'the completion, sample profile and gauge length comment lines are left out',
        'motion-line-kept': 'the motion profile comment line is still written',
        'rows-unchanged': 'the raw sample rows still end the export',
      },
    },
    () => {
      const out = buildExportCsv(
        run({
          completedAt: undefined,
          sampleProfile: undefined as unknown as TestRunEntry['sampleProfile'],
          motionProfile: undefined as unknown as TestRunEntry['motionProfile'],
          gaugeLengthMm: undefined,
        }),
        csv,
      );
      expect(out).not.toContain('# Completed:');
      expect(out).not.toContain('# Sample profile:');
      expect(out).not.toContain('# Gauge length');
      expect(out).toContain('# Motion profile: ');
      expect(out.endsWith(csv)).toBe(true);
    },
  );

  behaviour(
    {
      id: 'export.csv-keeps-the-ending-after-download',
      covers: 'src/domain/exportCsv.ts#buildExportCsv',
      given: 'a run the machine ended early with a reason, whose data was then downloaded',
      expect: {
        'ending-kept': 'the status comment line says the run ended in error',
        'download-marked': 'a separate comment line says its data was downloaded',
      },
    },
    () => {
      const out = buildExportCsv(run({ status: 'error', errorMessage: 'Test aborted: motion disabled' }), csv);
      expect(out).toContain('# Status: error');
      expect(out).toContain('# Downloaded: 2026-01-15T12:05:00.000Z');
    },
  );

  behaviour(
    {
      id: 'export.csv-header-machine-configuration',
      covers: 'src/domain/exportCsv.ts#buildExportCsv',
      given: 'a run recorded with the configuration the machine ran it with',
      expect: {
        'every-setting':
          'the header carries one machine configuration line holding every setting as name=value, the drive ready input by name',
      },
    },
    () => {
      const exported = buildExportCsv(
        run({
          machineConfiguration: {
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
            'Drive Enable Active Low': true,
            'In-Position Window (um)': 20,
            'Settling Time (ms)': 500,
            'Drive Ready Input': DriveReadyInput.READY_WHEN_LOW,
          },
        }),
        csv,
      );
      const line = exported.split('\n').find((l) => l.startsWith('# Machine configuration: '));
      expect(line).toBe(
        '# Machine configuration: Name=Bench; Encoder (step/mm)=2400; Servo (step/mm)=6400; ' +
          'Load Cell Capacity (N)=500; Load Cell Sensitivity (mV/V)=2; Load Cell Zero Balance (mV/V)=0.01; ' +
          'Position Max (mm)=200; Velocity Max (mm/s)=50; Acceleration Max (mm/s^2)=500; Tensile Force Max (N)=450; ' +
          'Homing Velocity (mm/s)=10; Homing Offset (mm)=5; Jaw Offset (mm)=25; Restricted Velocity (mm/s)=10; ' +
          'Servo Kp (1/s)=30; Servo Ki (1/s^2)=0; Drive Enable Active Low=true; In-Position Window (um)=20; ' +
          'Settling Time (ms)=500; Drive Ready Input=READY_WHEN_LOW',
      );
    },
  );
});
