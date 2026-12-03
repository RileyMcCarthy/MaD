/**
 * Build an export CSV with a metadata header prepended to the raw sample CSV.
 * Mirrors the desktop "export with metadata" feature. Pure function.
 *
 * `# Machine configuration:` is the configuration the machine ran the test
 * with, when it was known. `# Status:` is how the run ended; `# Downloaded:` says its data was
 * downloaded, with when, for a run downloaded since that time was kept.
 */

import { DriveReadyInput, MachineConfiguration, TestRunEntry } from './types';

/** Every setting of a machine configuration as `name=value`, separated by `; `. */
export function machineConfigurationLine(config: MachineConfiguration): string {
  return Object.entries(config)
    .map(([name, value]) => `${name}=${name === 'Drive Ready Input' ? DriveReadyInput[value as DriveReadyInput] : String(value)}`)
    .join('; ');
}

export function buildExportCsv(run: TestRunEntry, csv: string): string {
  const sp = run.sampleProfile;
  const header = [
    `# Test: ${run.testName}`,
    `# Status: ${run.status}`,
    run.dataFilePath !== undefined ? `# Downloaded: ${run.downloadedAt ?? 'yes'}` : undefined,
    `# Started: ${run.startedAt}`,
    run.completedAt ? `# Completed: ${run.completedAt}` : undefined,
    `# Motion profile: ${run.motionProfile?.name ?? ''}`,
    sp
      ? `# Sample profile: ${sp.serial || ''} (maxForce=${sp.maxForce}N, maxDisp=${sp.maxDisplacement}mm, w×t=${sp.sampleWidth}×${sp.sampleThickness}mm)`
      : undefined,
    run.gaugeLengthMm !== undefined ? `# Gauge length (mm): ${run.gaugeLengthMm}` : undefined,
    run.machineConfiguration !== undefined
      ? `# Machine configuration: ${machineConfigurationLine(run.machineConfiguration)}`
      : undefined,
    '',
  ].filter((l): l is string => l !== undefined);

  return `${header.join('\n')}\n${csv}`;
}
