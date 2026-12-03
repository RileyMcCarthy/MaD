/**
 * Event/types contract between the device worker and the main thread.
 *
 * The worker decodes raw protocol payloads into display-layer domain types
 * (so the main thread / store never touches wire bytes for the common path),
 * and emits them through a single `DeviceEventSink` callback.
 */

import {
  SampleData,
  MachineState,
  MachineConfiguration,
  SampleProfile,
  FirmwareVersion,
  DeviceInfo,
  Notification,
  SdCardEraseStatus,
  ProgramCheck,
} from '@/domain';

export type DeviceEvent =
  | { kind: 'connected' }
  /** `reason` is set when the link dropped unexpectedly (unplug, stream error). */
  | { kind: 'disconnected'; reason?: string }
  /** A granted serial port (re)appeared — e.g. the device was plugged back in. */
  | { kind: 'portAvailable' }
  | { kind: 'sample'; data: SampleData }
  | { kind: 'state'; data: MachineState }
  | { kind: 'configuration'; data: MachineConfiguration }
  | { kind: 'sampleProfile'; data: SampleProfile }
  | { kind: 'firmwareVersion'; data: FirmwareVersion }
  | { kind: 'deviceInfo'; data: DeviceInfo }
  | { kind: 'sdCardEraseStatus'; data: SdCardEraseStatus }
  | { kind: 'programCheck'; data: ProgramCheck }
  | { kind: 'notification'; data: Notification }
  /** `reason` is the device's code for a refusal (`success: false`); see nackReason.ts. */
  | { kind: 'ack'; command: number; success: boolean; reason?: number }
  | { kind: 'data'; command: number; payload: Uint8Array }
  | { kind: 'timeout' }
  | { kind: 'error'; message: string };

/**
 * How a command to the machine ended.
 *
 * - `accepted`: the machine acknowledged it.
 * - `refused`: the machine refused it; `reason` is its code (see nackReason.ts).
 * - `unanswered`: no answer came in time, or the link was lost, so whether the
 *   machine acted on it is unknown.
 * - `withheld`: the app did not send it, for the reason in `why`.
 */
export type CommandResult =
  | { outcome: 'accepted' }
  | { outcome: 'refused'; reason?: number }
  | { outcome: 'unanswered' }
  | { outcome: 'withheld'; why: string };

/** A batch of events delivered to the main thread per poll tick. */
export type DeviceEventSink = (events: DeviceEvent[]) => void;

/** Serial streams handed from the main thread to the worker on connect. */
export interface PortStreams {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
}

export interface ConnectOptions {
  /** Response timeout for the protocol client (ms). */
  responseTimeoutMs?: number;
}

export interface FileDownloadProgress {
  fileName: string;
  bytesDownloaded: number;
  totalBytes: number;
  status: 'downloading' | 'complete' | 'error';
  error?: string;
}

export interface RunTestParams {
  gcode: string[];
  gcodeId: string;
  testDataId: string;
  gaugeLengthMm?: number;
}

export interface RunTestResult {
  success: boolean;
  gcodeId: string;
  testDataId: string;
  error?: string;
}

export interface DownloadResult {
  success: boolean;
  /** Decoded CSV content (caller persists it via the File System Access API). */
  csv?: string;
  sampleBytes?: number;
  error?: string;
}
