# Manual control

The **Controls** panel on the [Control](live-monitoring.md) screen positions the
carriage, homes the axis, and zeroes force and length before a test.

![The Controls panel](../assets/screenshots/live-controls.png)

## Enable motion

The machine starts with motion disabled. Click **Enable motion**; the
**Motion** badge changes to *enabled* and the button becomes **Disable
motion**.

Enabling motion permits movement. It does not move anything.

The button changes with the machine's state:

| Button | When |
|---|---|
| **Enable motion** | Motion is off and nothing is wrong |
| **Disable motion** | Motion is on, **or** a fault is showing (the machine refuses to enable while faulted, so the button offers the disable) |
| **Clear stall (disable motion)** | A `SERVO_STALL` fault is showing |
| **Clear settling fault (disable motion)** | A `SERVO_SETTLING_TIMEOUT` fault is showing |
| **Motion …** (greyed out) | The machine has not reported its state yet |

If the button does nothing or a banner is showing, see
[The machine won't move](../troubleshooting/machine-wont-move.md).

## When the controls are locked

**Jog** and **Home** are greyed out while motion is off, while the machine has
not reported its state, while it is faulted, and while a test is running.
Hover a locked button for the reason. **Zero force** and **Zero length** don't
move the carriage, so they work with motion off; they lock only while the
state is unknown or a test is running.

## Jog

1. Set **Jog (mm)**: type a distance or pick **0.1 / 1 / 5 / 10 mm**.
2. Set **Speed (mm/s)**.
3. Click **+ Jog up** or **− Jog down**.

A blank or zero distance or speed is refused with a message. The machine moves
in steps of 0.001 mm/s, so a speed below that is zero to it: it refuses the
jog with a warning (*Move refused: its speed is 0*) and the next jog runs as
normal. A speed of 0.001 mm/s or more always runs; the slowest the machine
moves is one encoder count a second.

A jog that would end outside the travel, 0 to **Position Max** in the
[machine configuration](machine-configuration.md), is refused with a warning
such as *Move refused: 15.000 mm is outside the travel, 0 to 10 mm*. Until the
machine is homed, 0 mm is where it powered up, so a jog down from there is
refused: **Home** first.

Jogs clicked faster than the gantry moves line up and run in turn; once the
line is full (about 50 jogs), the machine turns further jogs down until it
catches up. Every jog either runs or is turned down. If the machine turns a
jog down, a toast says so; **Home** and **Enable motion** do the same. A
command the machine never answers gets a toast saying so.

![Toast: jog rejected by the machine](../assets/screenshots/toast-jog-rejected.png)

## Home, Zero force, Zero length

| Button | Action |
|---|---|
| **Home** | Homes the axis to its reference: the upper end stop |
| **Zero force** | Makes the current load the origin of **Sample Force** |
| **Zero length** | Makes the current position the origin of **Sample Position** (the gauge length) |

Zeroing defines the **sample** coordinates a test records. **Machine Force**
and **Machine Position** stay absolute.

Homing drives the carriage toward the upper end stop at **Homing Velocity**,
for up to **Position Max**, and defines the position where the switch goes
active. If the switch is already active, the carriage first moves off it and
then approaches again. If the switch does not release, or is not met within
Position Max, homing stops with a *Homing failed* error and the position is left
as it was.

## Sample limits

The **Sample limits** panel, above **Controls**, shows the sample profile the
machine holds: its name, when it is one saved in your data folder, and its
force, velocity and displacement limits and sample size. It says *None* when no
profile has been applied since the machine started. The machine restricts
motion past these limits in manual moves as well as in tests, so apply the
sample's profile before jogging a loaded sample.

Choose a saved profile and click **Apply to machine**. Starting a test applies
that test's sample profile, which stays applied after the test. While a test
runs, **Apply to machine** is unavailable: the test keeps the limits it
started with.

## During a test

Jog, home and zero are locked while a test is running. **Disable motion**
and the status bar's **STOP** stay available: either one disables motion,
which ends the test.

**Disable motion** and **STOP** both stop the machine: the drive brakes the
carriage to rest at **Acceleration Max**, then switches off. A fault, such as
the emergency-stop switch or a servo stall, switches the drive off at once.
Either button reaches the machine straight away, even while a test program is
still uploading (its test then never starts) or test data is downloading. A jog, home or **Enable motion**
pressed before the stop and still waiting its turn is dropped. While test data
downloads, jogs and the other controls take turns with it and go out straight
away. **STOP** also ends the download (*aborted: emergency stop*; click
**Download data** again to fetch it); **Disable motion** lets it finish.

![Controls while a test is running](../assets/screenshots/state-test.png)

## Clearing a servo stall

A stall means the carriage stopped following the drive. It stays set until you
acknowledge it:

1. Clear whatever is blocking the carriage.
2. Click **Clear stall (disable motion)**.
3. Click **Enable motion**.

[Faults → SERVO_STALL](../troubleshooting/faults.md#servo_stall) has the
details.
