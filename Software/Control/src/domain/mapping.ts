/**
 * Conversion between generated protocol structs (wire units / field names)
 * and the display-layer domain types. Ported from the desktop
 * `BridgeHandler.ts` type-mapping section — pure functions, no I/O.
 */

import {
  Sample as ProtoSample,
  MachineState as ProtoMachineState,
  MachineConfiguration as ProtoMachineConfiguration,
  SampleProfile as ProtoSampleProfile,
  NotificationType as ProtoNotificationType,
  Notification as ProtoNotification,
  SdCardEraseState as ProtoSdCardEraseState,
  SdCardEraseStatus as ProtoSdCardEraseStatus,
  ProgramFault as ProtoProgramFault,
  ProgramCheck as ProtoProgramCheck,
} from '@/protocol/generated/protoemb';
import {
  SampleData,
  MachineState,
  FaultedReason,
  RestrictedReason,
  MachineConfiguration,
  DriveReadyInput,
  SampleProfile,
  Notification,
  NotificationType,
  SdCardEraseStatus,
  ProgramCheck,
} from './types';

export function sampleToShared(sample: ProtoSample): SampleData {
  return {
    'Machine Force (N)': sample.machineForce,
    'Machine Position (mm)': sample.machinePosition,
    'Machine Setpoint (mm)': sample.machineSetpoint,
    'Machine Commanded (mm)': sample.machineCommanded,
    'Sample Force (N)': sample.sampleForce,
    'Sample Position (mm)': sample.samplePosition,
  };
}

export function stateToShared(state: ProtoMachineState): MachineState {
  return {
    faultedReason: state.faultedReason as unknown as FaultedReason,
    restrictedReason: state.restrictedReason as unknown as RestrictedReason,
    testRunning: state.testRunning,
    motionEnabled: state.motionEnabled,
  };
}

export function configToShared(
  config: ProtoMachineConfiguration,
): MachineConfiguration {
  return {
    Name: config.name,
    'Encoder (step/mm)': config.encoderStepsPerMM,
    'Servo (step/mm)': config.servoStepsPerMM,
    // capacity is N in TS (codec applies the mN scale); sensitivity/zero are raw nV/V — display mV/V
    'Load Cell Capacity (N)': config.loadCellCapacity,
    'Load Cell Sensitivity (mV/V)': config.loadCellSensitivity / 1e6,
    'Load Cell Zero Balance (mV/V)': config.loadCellZeroBalance / 1e6,
    'Position Max (mm)': config.maxPosition,
    'Velocity Max (mm/s)': config.maxVelocity,
    'Acceleration Max (mm/s^2)': config.maxAcceleration,
    'Tensile Force Max (N)': config.maxForceTensile,
    'Homing Velocity (mm/s)': config.homingVelocity,
    'Homing Offset (mm)': config.homingOffset,
    'Jaw Offset (mm)': config.jawOffset,
    'Restricted Velocity (mm/s)': config.restrictedVelocity,
    'Servo Kp (1/s)': config.servoKp,
    'Servo Ki (1/s^2)': config.servoKi,
    'Drive Enable Active Low': config.servoEnableActiveLow !== 0,
    'In-Position Window (um)': config.servoInPositionWindow,
    'Settling Time (ms)': config.servoSettlingTime,
    'Drive Ready Input': config.servoReadyInput as unknown as DriveReadyInput,
  };
}

export function configFromShared(
  config: MachineConfiguration,
): ProtoMachineConfiguration {
  return {
    name: config.Name,
    encoderStepsPerMM: config['Encoder (step/mm)'],
    servoStepsPerMM: config['Servo (step/mm)'],
    loadCellCapacity: config['Load Cell Capacity (N)'],
    loadCellSensitivity: Math.round(config['Load Cell Sensitivity (mV/V)'] * 1e6),
    loadCellZeroBalance: Math.round(config['Load Cell Zero Balance (mV/V)'] * 1e6),
    maxPosition: config['Position Max (mm)'],
    maxVelocity: config['Velocity Max (mm/s)'],
    maxAcceleration: config['Acceleration Max (mm/s^2)'],
    maxForceTensile: config['Tensile Force Max (N)'],
    homingVelocity: config['Homing Velocity (mm/s)'],
    homingOffset: config['Homing Offset (mm)'],
    jawOffset: config['Jaw Offset (mm)'],
    restrictedVelocity: config['Restricted Velocity (mm/s)'],
    servoKp: config['Servo Kp (1/s)'],
    servoKi: config['Servo Ki (1/s^2)'],
    servoEnableActiveLow: config['Drive Enable Active Low'] ? 1 : 0,
    servoInPositionWindow: config['In-Position Window (um)'],
    servoSettlingTime: config['Settling Time (ms)'],
    servoReadyInput: config['Drive Ready Input'] as unknown as ProtoMachineConfiguration['servoReadyInput'],
  };
}

export function sampleProfileToShared(
  profile: ProtoSampleProfile,
): SampleProfile {
  return {
    maxForce: profile.maxForce,
    maxVelocity: profile.maxVelocity,
    maxDisplacement: profile.maxDisplacement,
    sampleWidth: profile.sampleWidth,
    sampleThickness: profile.sampleThickness,
    serial: '', // UI-only field, not on the wire
  };
}

const SD_CARD_ERASE_STATES: Record<ProtoSdCardEraseState, SdCardEraseStatus['state']> = {
  [ProtoSdCardEraseState.IDLE]: 'idle',
  [ProtoSdCardEraseState.ERASING]: 'erasing',
  [ProtoSdCardEraseState.DONE]: 'done',
  [ProtoSdCardEraseState.FAILED]: 'failed',
};

export function sdCardEraseStatusToShared(status: ProtoSdCardEraseStatus): SdCardEraseStatus {
  return { state: SD_CARD_ERASE_STATES[status.state], filesRemoved: status.filesRemoved };
}

const PROGRAM_FAULTS: Record<ProtoProgramFault, ProgramCheck['fault']> = {
  [ProtoProgramFault.NONE]: 'none',
  [ProtoProgramFault.NO_SPEED]: 'no-speed',
  [ProtoProgramFault.OUTSIDE_TRAVEL]: 'outside-travel',
  [ProtoProgramFault.WAVEFORM]: 'waveform',
  [ProtoProgramFault.WAVEFORM_SHAPE]: 'waveform-shape',
};

export function programCheckToShared(check: ProtoProgramCheck): ProgramCheck {
  return { fault: PROGRAM_FAULTS[check.fault] ?? 'none', record: check.record };
}

export function sampleProfileFromShared(
  profile: SampleProfile,
): ProtoSampleProfile {
  return {
    maxForce: profile.maxForce,
    maxVelocity: profile.maxVelocity,
    maxDisplacement: profile.maxDisplacement,
    sampleWidth: profile.sampleWidth,
    sampleThickness: profile.sampleThickness,
  };
}

const NOTIFICATION_TYPE_MAP: Record<ProtoNotificationType, NotificationType> = {
  [ProtoNotificationType.MESSAGE]: NotificationType.INFO,
  [ProtoNotificationType.INFO]: NotificationType.INFO,
  [ProtoNotificationType.WARNING]: NotificationType.WARN,
  [ProtoNotificationType.ERROR]: NotificationType.ERROR,
  [ProtoNotificationType.SUCCESS]: NotificationType.SUCCESS,
};

export function notificationToShared(n: ProtoNotification): Notification {
  return {
    Type: NOTIFICATION_TYPE_MAP[n.type] ?? NotificationType.INFO,
    Message: n.message,
  };
}
