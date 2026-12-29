# Machine configuration

The **machine configuration** is the calibration and limits stored on the
machine itself. It describes *this* machine (its mechanics, drive and load
cell) and rarely changes. It is on the **Settings** screen, under the data
folder.

![The Machine configuration panel](../assets/screenshots/settings-machine-configuration.png)

## Reading and writing

- The configuration is read from the machine when you connect.
- Edit a field, then **Write to device**. The machine stores it and keeps it
  through power cycles. The button shows **Saved ✓** when the write worked.
  If the machine rejects the write, the message under the button says so and
  gives its reason. The machine refuses a write while a test is starting,
  running or ending, and refuses the whole write, saving nothing, when any
  value is outside the range in the table below; a warning names the field
  and its range. If the machine doesn't answer at all, the message says the
  configuration *may not have been saved*: the write may have landed with only
  its answer lost, so **Read from device** to see what the machine holds.
- Each number is held to the range in the table below, shown under its box: a
  value typed past either end is brought back to it when you leave the box.
  A configuration read from the machine with a value outside its range says
  which, and **Write to device** stays disabled until it is fixed, so the
  machine is never sent a write it would refuse.
- **Read from device** re-reads it, discarding unsaved edits.
- Leaving **Settings** with unsaved edits asks first.
- If the machine doesn't answer a read, Settings says so and why. Values
  already on screen stay, from the last read that worked.
- Each connection reads its own configuration: what the last connection read
  is cleared when you connect, so values on screen always come from the
  machine connected now.
- The configuration is read only from firmware that speaks this app's
  protocol. On other firmware Settings shows no values, says why, and **Read
  from device** is disabled; the banner at the top says what to do (see
  [Firmware](firmware-and-diagnostics.md)).

!!! info "Reboot after writing"
    The machine loads its configuration when it starts, so a written value
    takes effect after a reboot. After a write the app asks:

    - **Reboot now** tells the machine to restart, then reconnects once it has
      booted. The machine finishes saving the configuration to its SD card
      before it restarts. It is unavailable while a test is running.
    - **Do it later** keeps the machine running on its old values until it
      next restarts (power-cycle it, for example).

    If the app can't reconnect after the reboot, reconnect from **Connect** or
    power-cycle the machine. A reset while the configuration is being saved
    leaves the machine on the old configuration or the new one, in full.

!!! warning "These values calibrate the machine"
    Wrong steps/mm or load cell values make every measurement wrong, and wrong
    limits can drive the carriage past safe travel. The
    [motor calibration](motor-calibration.md) and
    [load cell calibration](load-cell-calibration.md) check them against the
    hardware.

## Fields

In the order they appear.

| Field | What it sets |
|---|---|
| **Name** | A label for this machine |
| **Encoder (step/mm)** | Encoder counts per millimetre of travel. 1 to 100000. |
| **Servo (step/mm)** | Drive pulses per millimetre of travel. 1 to 100000. |
| **Load Cell Capacity (N)** | 0 to 1000000. The load cell's rated force, from its datasheet. The machine stops with a [`FORCE_OVERLOAD`](../troubleshooting/faults.md#force_overload) fault when the force passes 120% of this value, in tension or compression. **0 switches that check off.** The default, 100 N, only trips at 120 N: a smaller cell, such as a 2 kg (about 19.6 N) one, is protected only once its real capacity is entered here. |
| **Load Cell Sensitivity (mV/V)** | -100 to 100, and not 0. The load cell's output at capacity, per volt of excitation. Start from the datasheet's rated output; the [load cell calibration](load-cell-calibration.md#sensitivity-from-known-weights) measures it. |
| **Load Cell Zero Balance (mV/V)** | -100 to 100. What the load cell reads with nothing on it. The [load cell calibration](load-cell-calibration.md#zero-and-noise) measures it. |
| **Position Max (mm)** | 1 to 1000. How far the carriage is allowed to travel, from 0 mm. A jog, move or waveform that would end outside 0 to Position Max is refused with a warning; one that brings the carriage back toward the travel is allowed. Before the machine is homed, 0 mm is where it powered up, so the travel runs from there: **Home** first. **Home** is not limited: it seeks the end stop for up to Position Max. |
| **Velocity Max (mm/s)** | 1 to 1000. The fastest the machine will move |
| **Acceleration Max (mm/s²)** | 1 to 10000. The acceleration every move uses |
| **Tensile Force Max (N)** | 0.001 to 1000000. The force past which the machine reports a `MACHINE_TENSION` [restriction](../troubleshooting/restrictions.md), in tension or compression: it applies to the size of the force either way. |
| **Homing Velocity (mm/s)** | 1 to 1000. Speed used when homing. |
| **Homing Offset (mm)** | 0 to 1000. Offset applied after homing |
| **Jaw Offset (mm)** | 0 to 1000. Distance from the home reference to the jaw |
| **Restricted Velocity (mm/s)** | 0 to 1000. The speed cap on every move while a [restriction](../troubleshooting/restrictions.md) is active (an end stop, the door, a force or length limit). Default **10**. **0 means no motion while restricted**: a move under way brakes to rest and holds, and nothing else moves until the restriction clears, so the carriage can't be jogged off an end stop either, and **Home** is refused with a warning, because homing ends by backing off the upper end stop. |
| **Servo Kp (1/s)** | 0.001 to 1000. How hard the servo corrects a position error. The [motion calibration](motor-calibration.md) suggests a value. |
| **Servo Ki (1/s²)** | 0 to 1000. Removes a steady position error under load. 0 switches it off. |
| **In-Position Window (um)** | How close the axis must be to its target to count as arrived. The servo holds still once it is inside. 1 to 1000 µm; default **1**. |
| **Settling Time (ms)** | How long the axis may take to settle inside the window after a move. Longer raises a [`SERVO_SETTLING_TIMEOUT`](../troubleshooting/faults.md#servo_settling_timeout) fault. 10 to 5000 ms; default **1000**. |
| **Drive ready input** | How the drive's ready output is wired to the controller (P5): **Not wired** (the default: the input is ignored), **Ready when high** or **Ready when low**. Which level means ready depends on the drive and the board's isolator. When it is wired, a drive that reads not ready while motion is on raises a [`SERVO_NOT_READY`](../troubleshooting/faults.md#servo_not_ready) fault, once it has had 2 s to come up. |
| **Drive enable** | Which level of the drive's enable input turns the drive on. Servo drives such as the DMM DYN4 are on while the input is energized (**High enables**); most stepper drivers are off while it is energized (**Low enables**). If this is wrong, the drive never turns on and the carriage doesn't move. |

These are *machine* limits. The per-test limits are in the
[sample profile](sample-profiles.md), and both apply.

## In position and settling

A move has arrived, or is **in position**, once its commanded trajectory has
reached the target and the encoder has read within the **In-Position Window** of
it for 20 ms. A dwell, a waveform, homing and the end of a test all wait for the move
before them to be in position. Moves that run into each other without
stopping are not judged at the junction, only at the end.

The carriage may overshoot a target when it stops or reverses. That is fine as
long as it comes back inside the window within the **Settling Time**, counted
from the moment the trajectory reached the target. If it is still outside the
window after that, the machine raises `SERVO_SETTLING_TIMEOUT` and stops, as it
does for a stall.

The window is converted to whole encoder counts and is never less than two
counts, so a one-count flicker of a carriage standing still doesn't count as
leaving the target. The default 1 µm is 8 counts on an 8192 counts/mm encoder
and 2 counts (0.83 µm) on a 2400 counts/mm encoder.

**Tuning:**

- Leave the window at 1 µm unless the machine can't hold it. A wider window
  makes moves end sooner and less exactly. A window narrower than two encoder
  counts behaves as two counts.
- The default 1000 ms leaves room for a slow settle at the default **Servo
  Kp**: on the simulated machine ordinary moves come inside 1 µm 150 to
  650 ms after their trajectory arrives.
- Set the settling time a little longer than the slowest settle you see. The
  [motion calibration](motor-calibration.md) reports each move's overshoot and
  settle time. A low **Servo Kp** settles slowly: the servo closes about 63%
  of the remaining error every 1/Kp seconds, so a 5 µm overshoot at Kp 10
  takes about 160 ms to come inside 1 µm.
- If `SERVO_SETTLING_TIMEOUT` appears with nothing in the way, first check
  **Servo Kp** and **Acceleration Max**, then widen the window or lengthen the
  settling time.
