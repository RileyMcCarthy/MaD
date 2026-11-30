# Faults

A **fault** switches motion off. The **Fault** badge on the Control screen turns
red, the status banner turns red with the fault's remedy, the machine refuses
to enable motion, and a running test is ended.

Every fault **latches**. When one stops a machine that had motion enabled, it
stays showing after its cause has gone, and motion stays off, until you click
**Disable motion** to acknowledge it. Then click **Enable motion**. If the
cause is still there when you acknowledge (the emergency stop still pressed),
the fault stays until it is gone.

The machine remembers that you asked for motion, and a fault overrides that
request without cancelling it. The latch is what stops the machine switching
back on by itself when the cause goes away: an emergency stop released, a
force gauge plugged back in, or a stall or an overload relieved because the
drive switched off. Disable motion withdraws the request.

With motion already off, a fault follows its cause and needs no
acknowledgement: the emergency stop circuit has no power until **ON** is
pressed, and the force gauge takes a moment to answer at power-up. A stopped
core (`COG`, `WATCHDOG`, `SERVO_COMMUNICATION`) doesn't come back by itself:
power-cycle the machine.

Only one fault is shown at a time: the first in the order below, which puts a
cause ahead of what it causes. A pressed emergency stop shows as `ESD_SWITCH`
even though the circuit's lost power (`ESD_POWER`) is active too. Fix it and
the next one, if any, appears.

Reconnecting the app never clears a fault and never restarts the machine.

## COG

![Fault: COG](../assets/screenshots/fault-cog.png)

**A processor core in the controller stopped running.**

The controller runs each job (motion, force reading, communication, logging) on its own core. One of them is no longer running.

**What to do:** **Power-cycle the machine.** If it comes back, note what the machine was doing and [report it](../user-guide/firmware-and-diagnostics.md#reporting-a-bug).

## WATCHDOG

![Fault: WATCHDOG](../assets/screenshots/fault-watchdog.png)

**A task in the controller stopped checking in.**

Each core has to report in regularly. One missed its deadline, so the machine no longer trusts it.

**What to do:** **Power-cycle the machine.** If it repeats, report it with the session log.

## ESD_SWITCH

![Fault: ESD_SWITCH](../assets/screenshots/fault-esd-switch.png)

**The emergency stop is pressed.**

The emergency stop switch is open, which also removes power from the drive.

**What to do:** Make sure the machine is safe, then release the emergency stop and press **ON**. If it was pressed while motion was enabled, the fault stays after you release it: click **Disable motion** to acknowledge it, then **Enable motion**. The machine never switches the drive back on by itself.

## ESD_UPPER

![Fault: ESD_UPPER](../assets/screenshots/fault-esd-upper.png)

**The upper emergency-stop limit tripped.**

The upper limit input of the emergency stop chain is active: the carriage ran past the top of its travel. This is the hard limit, separate from the upper end stop that raises a restriction.

**What to do:** Motion stays off while this is tripped, so the carriage can't be jogged off it: move it back by hand, press **ON**, then click **Disable motion** to acknowledge the fault and **Enable motion**. Then find out why it over-travelled: the end stop before it should have stopped the move.

## ESD_LOWER

![Fault: ESD_LOWER](../assets/screenshots/fault-esd-lower.png)

**The lower emergency-stop limit tripped.**

As `ESD_UPPER`, at the bottom of travel.

**What to do:** As `ESD_UPPER`.

## ESD_POWER

![Fault: ESD_POWER](../assets/screenshots/fault-esd-power.png)

**The emergency stop circuit has no power.**

The DC supply for the emergency stop chain is off, and none of the three inputs above explains it: the **ON** button hasn't been pressed, or the supply has dropped.

**What to do:** Press **ON** ([power-up sequence](../how-it-works/the-machine.md#power-up-sequence)). If it stays, check the supply and wiring of the emergency stop chain. If it stopped a machine that had motion enabled, click **Disable motion** to acknowledge it, then **Enable motion**.

## SERVO_NOT_READY

**The motor drive reports it is not ready.**

The drive's ready output (SERVO_RDY, input P5) reads not ready while motion
is on. The drive is powered through the charge pump's contactor, so it is
only judged while motion is allowed, and only once it has had 2 s to come up
after motion is enabled. It is only checked when **Drive ready input** in the
[machine configuration](../user-guide/machine-configuration.md) says how the
input is wired; **Not wired**, the default, ignores it.

Typical causes: the drive is off or has no mains power, it is in alarm (see
its display), or **Drive ready input** names the wrong level for this drive
and board.

**What to do:** Check the drive's power and alarm display and clear the
alarm. Click **Disable motion** to acknowledge the fault, then **Enable
motion**. If the drive is healthy and the fault still shows, set **Drive
ready input** to the other level, or to **Not wired**.

## SERVO_COMMUNICATION

![Fault: SERVO_COMMUNICATION](../assets/screenshots/fault-servo-communication.png)

**The motor control loop is not running.**

Despite the name, this is not a cable to the drive: it means the core that generates step pulses and closes the position loop has stopped ticking.

**What to do:** **Power-cycle the machine.** If it repeats, report it.

## FORCE_GAUGE_COMMUNICATION

![Fault: FORCE_GAUGE_COMMUNICATION](../assets/screenshots/fault-force-gauge-communication.png)

**The load cell amplifier stopped answering.**

The controller reads the load cell through an ADC on the force gauge board. It retried and got no reply.

**What to do:** Check the cable between the controller and the force gauge board and that the board has power. If it stopped a machine that had motion enabled, the fault stays after readings resume: click **Disable motion** to acknowledge it, then **Enable motion**. If it doesn't clear, power-cycle.

## FORCE_OVERLOAD

![Fault: FORCE_OVERLOAD](../assets/screenshots/fault-force-overload.png)

**The force passed 120% of the load cell's rated capacity.**

**Machine Force** went past 120% of the **Load Cell Capacity** in the machine configuration, in tension or compression. It is checked all the time, in a jog as in a test, and it is separate from the sample's and the machine's force limits, which only restrict.

**What to do:** Relieve the load by hand. Click **Disable motion** to acknowledge the fault, then **Enable motion**. If it shows with nothing loaded, the load cell values are wrong: check the capacity and run the [load cell calibration](../user-guide/load-cell-calibration.md).

The fault latches for the reason a stall does: switching the drive off lets the load relax, so a fault that followed the reading would clear itself and switch the drive back on against the same load.

## SERVO_STALL

![Fault: SERVO_STALL](../assets/screenshots/fault-servo-stall.png)

**The carriage stopped following the drive.**

The machine compares where it is driving the carriage with where the encoder
says it is. It declares a stall when any of these happens:

- the position error passes 2 mm;
- the position error stays above 1 mm;
- about 1 mm of step pulses go out and the encoder covers too little of it.

Typical causes: the carriage hit something or reached the end of its travel,
the sample is stiffer than the motor can pull, **Acceleration Max** or
**Velocity Max** is more than the motor can deliver, the drive is off, or the
encoder isn't counting.

**What to do:**

1. Clear whatever is blocking the carriage.
2. Click **Clear stall (disable motion)**. The Fault badge returns to `NONE`.
3. Click **Enable motion**.

A stall latches on purpose. Disabling motion is what makes the stall condition
go away, so a stall that cleared itself would re-enable and drive into the same
obstruction again.

If it stalls with nothing in the way, run the
[motor calibration](../user-guide/motor-calibration.md): the drive and encoder
check finds wiring and steps/mm problems, and the motion calibration tells you
whether **Acceleration Max** is too high.

## SERVO_SETTLING_TIMEOUT

**The axis did not settle on its target in time.**

A move's trajectory reached its target, but the encoder was not inside the
**In-Position Window** within the **Settling Time** after it (both in
[Machine configuration](../user-guide/machine-configuration.md#in-position-and-settling)).
An overshoot that comes back inside in time is normal and raises nothing.

Typical causes: something holds the carriage just off its target (a load, a
tight spot, a sample pulling back), **Servo Kp** is too low to close the last
of the error in time, or the window is narrower than the machine can hold.

**What to do:**

1. Check for anything pushing or pulling the carriage at the target.
2. Click **Clear settling fault (disable motion)**. The Fault badge returns to
   `NONE`.
3. Click **Enable motion**.

If it happens with nothing in the way, raise **Servo Kp**, or widen the
**In-Position Window** or lengthen the **Settling Time**. Like a stall, it
latches until you disable motion.
