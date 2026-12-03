# Protocol messages

The MaD message map, generated from
[`Protocol/MaDProtocol.yaml`](https://github.com/RileyMcCarthy/MaD/blob/main/Protocol/MaDProtocol.yaml).
For the wire framing and encoding rules, see
[Communication protocol](../how-it-works/protocol.md) and the
[wire-format spec](https://github.com/RileyMcCarthy/protoemb/blob/main/docs/wire-format.md).

`protocol_version: 6`. Nodes: `ui`, `madcore`.

## Reads (host requests, device responds with DATA)

| Message | CMD | Period | Priority | Response struct |
|---|---|---|---|---|
| `sample` | 0 | ~10 ms | low | `Sample` |
| `state` | 1 | ~1 s | low | `MachineState` |
| `machine_configuration` | 2 | on demand | high | `MachineConfiguration` |
| `firmware_version` | 3 | on demand | high | `FirmwareVersion` |
| `sample_profile` | 4 | on demand | high | `SampleProfile` — the profile on the machine, whose limits are in force (all zero before one is written) |
| `device_info` | 5 | on demand | high | `DeviceInfo` |
| `program_check` | 6 | on demand | high | `ProgramCheck` — the last test start's check of its program |
| `sd_card_erase_status` | 7 | on demand | high | `SdCardEraseStatus` — where the erase of the SD card's runs stands |

## Writes (host commands, device ACK/NACKs)

| Message | CMD | Priority | Request |
|---|---|---|---|
| `machine_configuration_write` | 0 | high | `MachineConfiguration` — refused while a test is busy, or when a value is out of range |
| `motion_enable` | 1 | high | `bool` |
| `test_run` | 2 | high | `TestRun` |
| `manual_move` | 3 | high | `Move` |
| `test_move` | 4 | high | raw: opens a program, or appends a batch of moves to it (see below) |
| `sample_profile_write` | 5 | high | `SampleProfile` |
| `gauge_length` | 6 | high | none |
| `gauge_force` | 7 | high | none |
| `test_waveform` | 8 | high | raw: the program position, then one `WaveformMove` — appends a `G123` waveform record to the open program |
| `file_download` | 9 | high | raw → `StoredSample` |
| `reboot` | 10 | high | none — ACKed, then the firmware disables motion and reboots ~100 ms later, once a machine configuration being saved is on the SD card; NACKed BUSY while a test starts, runs or ends, and while a program upload is under way (a part of it arrived within the last second). The control port has no reset line, so this is how the app restarts the machine. |
| `sd_card_erase` | 11 | high | none — ACKed once the erase of every test run on the SD card has started (see below) |

A test program is opened, then uploaded as records appended in program order.
`test_move` with the program's ASCII id (MaD Control sends 6 bytes; any
non-empty payload that is not a batch) opens a new program. A batch of moves is
`position(u32) + n × Move` (4 + 8n bytes, n ≥ 1), and a waveform is
`position(u32) + WaveformMove` (25 bytes). The position is the index of the
first record in the upload, counted from the open (a move and a waveform are
one record each). The firmware appends only the records the program does not
hold yet, so an upload sent again — its ACK was lost, or the SD queue filled
part-way through it — adds nothing twice. An empty `test_move` is refused with
`BAD_SIZE`.

A `test_run` is ACKed once the start is accepted. Before anything moves the
firmware waits for earlier moves (jogs) to finish, sets positioning to
absolute (G90), and reads the whole stored program once through the same
checks each record meets when it runs (`app_motion_checkMove`). A record that
breaks one ends the start: a `WARNING` notification names the record and the
rule (`Test refused: program record N ...`), the state never shows the test
running, and `program_check` returns `{fault, record}`, where `record` is the
program position as the upload counts it (from 0). A program that passes
reads `{NONE, 0}`.

`file_download` sends a binary request (`testName(16) + sampleIndex(u32) +
sampleCount(u32)`) and the device streams `StoredSample` records.

A program upload is a `test_move` carrying the 6-byte program id, which opens
a new program file, then its moves and waveforms. Every opening starts a fresh
file: one still open from an upload that was given up is closed, and none of
its moves reach the new one. The card opens the file a moment after the ACK,
so a file it can't open shows on the records that follow (`SD_OPEN_FAILED`),
and those records are dropped.

`sd_card_erase` removes every test run on the SD card: every file and folder
in `/sd/test` (the recordings) and `/sd/gcode` (the programs). Everything else
on the card is kept, `/sd/profile.bin` (the machine configuration) above all.
The LOGGER cog, which owns the card, does the work: it first ends every open
file's session (a file being written writes what it holds, then closes), then
removes one file or folder per cycle, so the other cores and the watchdog keep
their pace. Each run folder, once empty, is removed and made again: FatFs
keeps a folder as long as it ever was, and a lookup of a name it does not hold
(each new run's file) reads it to its end, so only a new folder is as quick as
an empty one. `sd_card_erase_status` returns `{state, filesRemoved}`: `IDLE`
(no erase since start-up), `ERASING` (counting up), `DONE` or `FAILED` (the
final count; both stay until the next erase or restart). When it ends the
firmware sends a notification: `INFO` *SD card erased: N files removed*, or
`ERROR` *SD card erase stopped at <path> after N files removed; the card still
works* when the card would not remove a file or folder (or make a run folder
again). The erase stops there; what it had not reached is left as it was, and
the card is still used as before.

## NACK reasons

A NACK is `[0x55][0x00][CMD][REASON]` (protocol 3 on). The runtime sends
`UNKNOWN_COMMAND` (`0x01`) for a command with no handler, `BAD_CRC` (`0x02`)
for a write whose payload fails its CRC, `BAD_SIZE` (`0x03`) when a `bool` or
empty-payload write has the wrong size, `UNAVAILABLE` (`0x04`) when a read
provider declines, and `BAD_VALUE` (`0x05`) when a struct write names an enum
variant the schema does not define — a `manual_move` whose G-code field holds
a number no G-code has is refused this way, and nothing moves. The handlers
(`APP/app_messageSlave.c`) add these:

| Message | Reason | When |
|---|---|---|
| `motion_enable` (on) | `FAULTED` (`0x21`) | a fault is latched |
| `machine_configuration_write` | `BUSY` (`0x22`) | a test is starting, running or ending |
| `machine_configuration_write` | `CONFIG_OUT_OF_RANGE` (`0x29`) | a value is outside `MachineConfiguration`'s min/max (or Load Cell Sensitivity is 0); nothing is saved, and a `WARNING` notification names the field and its range |
| `test_run` | `MOTION_DISABLED` (`0x20`) | motion is off |
| `test_run` | `BUSY` (`0x22`) | a test is starting, running or ending; that test carries on |
| `sample_profile_write` | `BUSY` (`0x22`) | a test is starting, running or ending: it keeps the limits it started with |
| `manual_move` | `MOTION_DISABLED` / `BUSY` | motion is off / a test is running or the move slots are full |
| `test_run`, `manual_move` | `PROFILE_INVALID` (`0x27`) | the machine profile read at boot is missing or has a steps/mm of 0, so every move would be refused (named before the other two) |
| `test_move`, `test_waveform` | `BUSY` (`0x22`) | a test is starting, running or ending: its program file can't be replaced |
| `test_move` (moves), `test_waveform` | `SD_OPEN_FAILED` (`0x26`) | the card could not open the program file this upload opened |
| `test_move` (moves), `test_waveform` | `SD_QUEUE_FULL` (`0x23`) | the SD write queue is full; the records before the one it could not take are kept |
| `test_move` (moves), `test_waveform` | `REFUSED` (`0x00`) | no program file is open |
| `test_move` (moves), `test_waveform` | `PROGRAM_GAP` (`0x28`) | the upload's position is past the end of the program so far |
| `test_move` (moves) | `BAD_VALUE` (`0x05`) | a move in the batch names no G-code; none of the batch is stored |
| `test_move` (empty), `test_waveform` | `BAD_SIZE` (`0x03`) | the `test_move` payload is empty, or the `test_waveform` payload is not 25 bytes |
| `file_download` | `BAD_SIZE` (`0x03`) | the request is shorter than its 24-byte header |
| `file_download` | `SD_BUSY` (`0x25`) | the test's data file is still being written (the app retries) |
| `file_download` | `SD_READ_FAILED` (`0x24`) | the data file could not be opened, or not read at the asked sample |
| `sd_card_erase` | `MOTION_ENABLED` (`0x2A`) | motion is on |
| `sd_card_erase` | `BUSY` (`0x22`) | a test is starting, running or ending, or a program upload is under way (a part of it arrived within the last second) |
| `sd_card_erase` | `SD_ERASING` (`0x2B`) | an erase is already under way |
| `test_run`, `test_move`, `test_waveform`, `file_download`, `machine_configuration_write`, `reboot` | `SD_ERASING` (`0x2B`) | the SD card is being erased (named before any other reason) |
| every struct write | `BAD_SIZE` (`0x03`) | the payload is not the struct's wire size |

Any other refusal is `REFUSED` (`0x00`). The codes and descriptions are
`nack_reasons` in `Protocol/MaDProtocol.yaml`; append new ones, never renumber.

## Async (device transmits unsolicited)

| Message | Priority | Payload |
|---|---|---|
| `notification` | high | `Notification` (type + message) |

## Structs & wire sizes

| Struct | Encoding | Wire size | Purpose |
|---|---|---|---|
| `Sample` | packed | 24 B | Live force/position/setpoint at ~100 Hz: forces in mN from -1,000,000 N, positions in nm from -1,000 mm, 31 bits each |
| `MachineState` | packed | 2 B | Fault, restriction, motion enabled, test running |
| `Move` | packed | 8 B | A G-code move (position/velocity/dwell) |
| `WaveformMove` | packed | 21 B | A `G123` waveform canned cycle (shape, amplitude, frequency, cycles) |
| `StoredSample` | packed | 16 B | A logged sample as downloaded: force, position and setpoint as in `Sample`, time in µs (32 bits). On the SD card each sample is the firmware's own 16-byte record (int32 mN, int32 nm, uint32 µs, int32 nm), encoded as a `StoredSample` when it is downloaded |
| `MachineConfiguration` | aligned | 93 B | Calibration & limits (NVRAM); its min/max are the ranges a write must keep to |
| `ProgramCheck` | aligned | 5 B | `fault` (`ProgramFault`) and `record` (`uint32`): the first program record that breaks a rule |
| `SdCardEraseStatus` | aligned | 5 B | `state` (`SdCardEraseState`) and `filesRemoved` (`uint32`) |
| `SampleProfile` | aligned | 20 B | Per-test material limits: force in mN, speed in µm/s, displacement in nm, width and thickness in µm (each a `uint32`) |
| `TestRun` | aligned | 14 B | gcodeId + testDataId references |
| `FirmwareVersion` | aligned | 16 B | Version string |
| `Notification` | aligned | 101 B | Type + message string |

## Enums

- **`FaultedReason`** — `NONE, COG, WATCHDOG, ESD_POWER, ESD_SWITCH, ESD_UPPER,
  ESD_LOWER, SERVO_COMMUNICATION, FORCE_GAUGE_COMMUNICATION, SERVO_STALL,
  FORCE_OVERLOAD, SERVO_SETTLING_TIMEOUT, SERVO_NOT_READY`
- **`RestrictedReason`** — `NONE, SAMPLE_LENGTH, SAMPLE_TENSION, MACHINE_TENSION,
  UPPER_ENDSTOP, LOWER_ENDSTOP, DOOR`
- **`DriveReadyInput`** — `NOT_WIRED, READY_WHEN_HIGH, READY_WHEN_LOW`
  (`MachineConfiguration.servoReadyInput`)
- **`ProgramFault`** — `NONE, NO_SPEED, OUTSIDE_TRAVEL, WAVEFORM, WAVEFORM_SHAPE`
- **`SdCardEraseState`** — `IDLE, ERASING, DONE, FAILED`
- **`MotionState`** — `DISABLED, WAITING, MOVING`
- **`GCode`** — `RAPID_MOVE(0), LINEAR_MOVE(1), CW_ARC(2), CCW_ARC(3), DWELL(4),
  HOME(28), ABSOLUTE(90), INCREMENTAL(91), STOP(122), WAVEFORM(123),
  OPEN_LOOP_MOVE(124)` (the values are the G-code numbers; `STOP` is the
  test-complete `G122`, `WAVEFORM` is the firmware-native `G123` canned cycle,
  `OPEN_LOOP_MOVE` is `G124`, a linear move with the servo feedback off, used by
  the motor calibration)
- **`WaveformShape`** — `SINE, TRIANGLE` (firmware-native `G123` is SINE-only in
  v1; the app pins triangle to sine)
- **`NotificationType`**, **`LoggingState`**

See [Faults](../troubleshooting/faults.md) and [Restrictions](../troubleshooting/restrictions.md) for what each
fault and restriction means.
