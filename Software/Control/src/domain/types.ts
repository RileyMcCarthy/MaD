/**
 * Display-layer domain types.
 *
 * These are the
 * human-facing shapes the UI works with, independent of the wire protocol.
 * Conversion to/from the generated protocol structs lives in `mapping.ts`.
 */

export enum NotificationType {
  ERROR = 'ERROR',
  WARN = 'WARN',
  INFO = 'INFO',
  SUCCESS = 'SUCCESS',
}

export interface Notification {
  Type: NotificationType;
  Message: string;
}

export interface SampleData {
  'Machine Force (N)': number;
  'Machine Position (mm)': number;
  'Machine Setpoint (mm)': number;
  /** Where the trajectory says the machine should be right now (the setpoint is where the move ends). */
  'Machine Commanded (mm)': number;
  'Sample Force (N)': number;
  'Sample Position (mm)': number;
}

export enum FaultedReason {
  NONE,
  COG,
  WATCHDOG,
  ESD_POWER,
  ESD_SWITCH,
  ESD_UPPER,
  ESD_LOWER,
  SERVO_COMMUNICATION,
  FORCE_GAUGE_COMMUNICATION,
  SERVO_STALL,
  FORCE_OVERLOAD,
  SERVO_SETTLING_TIMEOUT,
  SERVO_NOT_READY,
  /* Domain-only, past the end of the wire enum: the app sets this when the
   * user disables the machine, and the firmware never sends it. It therefore
   * has to stay LAST -- a new wire variant takes the next ordinal, and if
   * USER_REQUEST still held it every stall arriving from the machine would be
   * displayed as the operator's own button press. */
  USER_REQUEST,
}

export enum RestrictedReason {
  NONE,
  SAMPLE_LENGTH,
  SAMPLE_TENSION,
  MACHINE_TENSION,
  UPPER_ENDSTOP,
  LOWER_ENDSTOP,
  DOOR,
}

/** How the drive's ready output (SERVO_RDY) is wired; mirrors the wire's DriveReadyInput. */
export enum DriveReadyInput {
  NOT_WIRED,
  READY_WHEN_HIGH,
  READY_WHEN_LOW,
}

export interface MachineState {
  faultedReason: FaultedReason;
  restrictedReason: RestrictedReason;
  testRunning: boolean;
  motionEnabled: boolean;
}

export interface MachineConfiguration {
  Name: string;
  'Encoder (step/mm)': number;
  'Servo (step/mm)': number;
  /** Wire fields loadCell* (MaDProtocol.yaml) — intrinsic load-cell constants. */
  'Load Cell Capacity (N)': number;
  'Load Cell Sensitivity (mV/V)': number;
  'Load Cell Zero Balance (mV/V)': number;
  'Position Max (mm)': number;
  'Velocity Max (mm/s)': number;
  'Acceleration Max (mm/s^2)': number;
  'Tensile Force Max (N)': number;
  'Homing Velocity (mm/s)': number;
  'Homing Offset (mm)': number;
  'Jaw Offset (mm)': number;
  /* Speed ceiling while the machine is RESTRICTED -- on an endstop, with the
   * door open, or past a force or length limit. Zero holds the machine still
   * while it is restricted. */
  'Restricted Velocity (mm/s)': number;
  /** Servo loop proportional gain (1/s). */
  'Servo Kp (1/s)': number;
  /** Servo loop integral gain (1/s^2); 0 switches the integral off. */
  'Servo Ki (1/s^2)': number;
  /** Which level of the drive's enable input enables it: false = energized
   *  (high) enables, the DMM DYN4's default; true = energized disables, as
   *  on most stepper drivers. A property of the drive, not the board. */
  'Drive Enable Active Low': boolean;
  /** How close the axis must be to its target to count as arrived; the servo
   *  holds still inside it (whole micrometres, at least two encoder counts). */
  'In-Position Window (um)': number;
  /** How long the axis may take to come inside the window once a move's
   *  trajectory has reached its target; longer faults the machine. */
  'Settling Time (ms)': number;
  /** How the drive's ready output is wired: not wired (ignored), or which
   *  level means ready. Wired and not ready faults the machine. */
  'Drive Ready Input': DriveReadyInput;
}

export interface FirmwareVersion {
  version: string;
}

/** The compatibility handshake's reply: the protocol version the firmware speaks. */
export interface DeviceInfo {
  protocolVersion: number;
}

/**
 * Where the erase of the machine's SD card stands: none since the machine
 * started, under way, done, or stopped at a file or folder the card would not
 * remove (the card still works).
 */
export interface SdCardEraseStatus {
  state: 'idle' | 'erasing' | 'done' | 'failed';
  /** Files the erase has removed so far: recordings and programs. */
  filesRemoved: number;
}

/**
 * The machine's check of a test program before the test moves: the rule the
 * first offending record breaks, or `none` when every record passed (or no
 * program has been checked since the machine started).
 *  - `no-speed`: a move at speed 0 (an F of 0, or a G28 with Restricted Velocity 0).
 *  - `outside-travel`: a move that would leave the travel, 0 to Position Max.
 *  - `waveform`: a waveform too fast for the machine or the sample.
 *  - `waveform-shape`: a waveform of a shape the firmware does not know.
 */
export interface ProgramCheck {
  fault: 'none' | 'no-speed' | 'outside-travel' | 'waveform' | 'waveform-shape';
  /** The offending record, counted from 0 in the order the program runs. */
  record: number;
}

/**
 * The waveform a `math` move runs:
 *  - `sine`: a cosine from rest where the gantry is (amplitude, frequency): it
 *    swings out twice the amplitude, in the direction of the amplitude's sign,
 *    and back. One move is one cycle; repeat it with the set's executions.
 *  - `sigmoid`: an S-curve move to a position: like a linear move, but its
 *    acceleration rises and falls smoothly instead of switching on and off.
 *  - `chirp`: a sine whose frequency sweeps linearly from `frequency` to
 *    `endFrequency` over `duration`, from rest where the gantry is.
 */
export type WaveformFn = 'sine' | 'sigmoid' | 'chirp';

/** Every position is absolute: sample extension, mm, from zero length. */
export interface MoveParameters {
  /** Linear, sigmoid: where the move ends, mm. */
  position: number;
  /** Linear, sigmoid: cruise speed, mm/s. */
  velocity: number;
  /** Dwell time, ms. */
  time: number;
  // ── Waveform ("math") move parameters ──
  /** Waveform type; `sine` when absent. */
  waveform?: WaveformFn;
  /** Sine, chirp: peak deviation, mm; its sign is the direction it sets off in. */
  amplitude?: number;
  /** Sine: cycles per second, Hz. Chirp: the frequency it starts at. */
  frequency?: number;
  /** Chirp: the frequency it sweeps to, Hz. */
  endFrequency?: number;
  /** Chirp: how long the sweep takes, s (rounded to whole cycles). */
  duration?: number;
  /** Sigmoid: peak acceleration, mm/s². */
  acceleration?: number;
}

export interface Move {
  moveType: 'linear' | 'dwell' | 'math';
  moveParameters: MoveParameters;
}

export interface Set {
  name: string;
  executions: number;
  moves: Move[];
}

export interface SampleProfile {
  maxForce: number;
  maxVelocity: number;
  maxDisplacement: number;
  sampleWidth: number;
  sampleThickness: number;
  serial: string;
}

export interface MotionProfile {
  name: string;
  description: string;
  sets: Set[];
}

export interface TestProfile extends MotionProfile {
  sampleProfile: SampleProfile;
}

// ─── Persistence record types (mirror the desktop dataManager layout) ───

export interface SampleProfileEntry {
  id: string;
  name: string;
  createdAt: string;
  profile: SampleProfile;
}

export interface MotionProfileEntry {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  profile: MotionProfile;
}

export interface TestRunEntry {
  id: string;
  /** Six-digit run key, reused as firmware gcode + sample-log id. */
  testName: string;
  sampleProfileId: string;
  motionProfileId: string;
  sampleProfile: SampleProfile;
  motionProfile: MotionProfile;
  gcode: string[];
  gaugeLengthMm?: number;
  initialMachinePositionMm?: number;
  /**
   * The configuration the machine ran the test with, as it reported it when
   * the run started. Absent when that was not known: a configuration had been
   * written since the machine started, which it does not run until it
   * restarts.
   */
  machineConfiguration?: MachineConfiguration;
  startedAt: string;
  completedAt?: string;
  /** How the run ended (or that it has not yet): kept whatever happens to its data. */
  status: 'running' | 'completed' | 'error';
  /**
   * Relative path of the CSV inside the data folder (e.g. `testRuns/000123.csv`):
   * set once the recorded data is downloaded, which is what makes a run
   * downloaded.
   */
  dataFilePath?: string;
  /** When the data was downloaded, for a run downloaded since that time was kept. */
  downloadedAt?: string;
  /**
   * When the machine's SD card was erased with this run's data not downloaded:
   * from then on its data is nowhere, so it can no longer be downloaded.
   */
  erasedFromMachineAt?: string;
  /** Why the run is in error, shown in the history. */
  errorMessage?: string;
}
