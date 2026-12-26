/**
 * Human-readable labels for machine fault/restriction enums.
 *
 * Kept as a pure domain module (not inline in Live.tsx) so unit tests can
 * lockstep every proto enum value to a non-empty display string — the class
 * of bug that once broke FORCE_GAUGE_COMMUNICATION via a spelling drift.
 */

import { FaultedReason, RestrictedReason } from './types';

export const FAULT_HINTS: Record<FaultedReason, string> = {
  [FaultedReason.NONE]: 'No faults detected.',
  // "COG" is a Propeller 2 processor core, NOT motor cogging. The fault is raised
  // by app_control.c when dev_cogManager_isAllRunning() goes false — i.e. a core
  // stopped. Do not reword this toward the motor sense.
  [FaultedReason.COG]: 'A processor core in the machine controller stopped running. Reboot the machine.',
  [FaultedReason.WATCHDOG]: 'A control loop in the machine controller stopped responding. Reboot the machine.',
  // Every fault latches in the firmware when it stops a machine that had
  // motion enabled (app_control.c): it stays after its cause has gone until a
  // motion-off request acknowledges it, so each hint ends with that step or
  // with a reboot, which clears it too.
  [FaultedReason.ESD_POWER]:
    'The emergency stop circuit has no power. Restore it, then disable and re-enable motion.',
  [FaultedReason.ESD_SWITCH]:
    'The emergency stop was pressed. Release it and reset the circuit, then disable and re-enable motion.',
  [FaultedReason.ESD_UPPER]:
    'The upper end-of-travel emergency switch tripped. Move the gantry off it by hand and reset the circuit, then disable and re-enable motion.',
  [FaultedReason.ESD_LOWER]:
    'The lower end-of-travel emergency switch tripped. Move the gantry off it by hand and reset the circuit, then disable and re-enable motion.',
  [FaultedReason.SERVO_COMMUNICATION]: 'The motor control loop stopped running. Reboot the machine.',
  [FaultedReason.FORCE_GAUGE_COMMUNICATION]:
    'The force gauge stopped answering. Check its cable and power, then disable and re-enable motion.',
  [FaultedReason.SERVO_STALL]:
    'The carriage stopped moving while the drive was still pushing it. Clear the obstruction, then disable and re-enable motion.',
  [FaultedReason.FORCE_OVERLOAD]:
    'The force passed 120% of the load cell\'s rated capacity. Relieve the load by hand, then disable and re-enable motion.',
  [FaultedReason.SERVO_SETTLING_TIMEOUT]:
    'The axis did not settle inside the In-Position Window within the Settling Time after a move. Check for a load or obstruction at the target, or widen the window or lengthen the settling time in Machine configuration, then disable and re-enable motion.',
  [FaultedReason.SERVO_NOT_READY]:
    'The motor drive reports it is not ready: it is off, or in alarm. Check its power and its alarm display, then disable and re-enable motion.',
  [FaultedReason.USER_REQUEST]: 'User requested to disable the machine.',
};

export const RESTRICTION_HINTS: Record<RestrictedReason, string> = {
  [RestrictedReason.NONE]: 'No restrictions detected.',
  [RestrictedReason.SAMPLE_LENGTH]: 'Sample length restriction.',
  [RestrictedReason.SAMPLE_TENSION]: 'Sample tension restriction.',
  [RestrictedReason.MACHINE_TENSION]: 'Machine tension restriction.',
  [RestrictedReason.UPPER_ENDSTOP]: 'Upper endstop restriction.',
  [RestrictedReason.LOWER_ENDSTOP]: 'Lower endstop restriction.',
  [RestrictedReason.DOOR]: 'Door restriction.',
};

/** Enum member name used as the short badge label (must be a string, never an object). */
export function faultBadgeLabel(reason: FaultedReason): string {
  return FaultedReason[reason] ?? 'UNKNOWN';
}

export function restrictionBadgeLabel(reason: RestrictedReason): string {
  return RestrictedReason[reason] ?? 'UNKNOWN';
}
