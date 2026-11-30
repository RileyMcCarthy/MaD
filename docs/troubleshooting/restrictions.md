# Restrictions

A **restriction** is a condition the machine wants you to get out of: an end
stop, an open door, a force or length limit. It shows in the **Restriction**
badge on the Control screen and, while motion is on, in the amber status
banner with its remedy.

What a restriction does:

- **It does not switch motion off.**
- **It caps the speed** of every move at **Restricted Velocity** from the
  [machine configuration](../user-guide/machine-configuration.md): jogs, test
  moves, **Home** and waveforms, including one already under way, which slows
  to the cap at once. A waveform that would need more speed than the cap is
  refused while the restriction lasts; one already running is held to the cap
  and catches up with its program once it ends. A move started or queued
  while the machine is restricted keeps the cap to its end, even if the
  restriction clears first.
- **An end stop also stops travel toward it.** A move heading into an active
  end stop is stopped, and further moves that way are refused, in a jog and in
  a test. A move away from it runs. A waveform does not start on an end stop.
- **It clears by itself** as soon as the condition ends.

!!! warning "Restricted Velocity 0 means no motion"
    With a **Restricted Velocity** of **0** nothing moves while the machine is
    restricted: a move under way brakes to rest and holds there, with its
    target kept, and jogs and test moves wait in the queue. Everything carries
    on from where it stopped once the restriction clears; turning motion off
    drops the waiting moves. A test held this way waits until the restriction
    clears or you stop it. With 0 you also can't jog off an end stop, and
    **Home** is refused, because homing ends by backing off the upper end
    stop. Set Restricted Velocity (default 10 mm/s) to a speed you're
    comfortable backing off one at.

The two sample limits and the two end stops also **stop a running test**.

Only one restriction is shown at a time: the first in the order below.

## SAMPLE_LENGTH

![Restriction: SAMPLE_LENGTH](../assets/screenshots/restriction-sample-length.png)

**The sample reached its maximum displacement.**

Extension passed **Max displacement** in the sample profile on the machine. Checked from the moment a sample profile is written to the machine, in manual motion as well as in a test.

**What to do:** If a test was running, the machine has stopped it. Jog back, then raise the limit in the [sample profile](../user-guide/sample-profiles.md) if it was too tight.

## SAMPLE_TENSION

![Restriction: SAMPLE_TENSION](../assets/screenshots/restriction-sample-tension.png)

**The sample reached its maximum force.**

Sample force passed **Max force** in the sample profile on the machine. Checked from the moment a sample profile is written to the machine, in manual motion as well as in a test.

**What to do:** If a test was running, the machine has stopped it. Jog back to unload the sample, then raise the limit in the sample profile if it was too tight.

## MACHINE_TENSION

![Restriction: MACHINE_TENSION](../assets/screenshots/restriction-machine-tension.png)

**Force is past the machine's own limit, in tension or compression.**

**Machine Force** is above **Tensile Force Max** in the machine configuration, or below minus it: the limit applies to the size of the force in either direction. Checked all the time, test or not. It does not stop a running test.

**What to do:** Jog to relieve the load. If it shows with nothing loaded, the load cell values are wrong: run the [load cell calibration](../user-guide/load-cell-calibration.md).

## UPPER_ENDSTOP

![Restriction: UPPER_ENDSTOP](../assets/screenshots/restriction-upper-endstop.png)

**The carriage is on the upper end stop.**

The upper end stop switch is active: the jaws are as close together as the machine allows. A move that would bring them closer is stopped and refused.

**What to do:** Jog away from the switch. While it is active the machine accepts only a move that increases **Machine Position** (**+ Jog up**).

## LOWER_ENDSTOP

![Restriction: LOWER_ENDSTOP](../assets/screenshots/restriction-lower-endstop.png)

**The carriage is on the lower end stop.**

The lower end stop switch is active: the jaws are as far apart as the machine allows. A move that would take them further apart is stopped and refused.

**What to do:** Jog away from the switch. While it is active the machine accepts only a move that decreases **Machine Position** (**− Jog down**).

## DOOR

![Restriction: DOOR](../assets/screenshots/restriction-door.png)

**The door is open.**

The door interlock switch is active.

**What to do:** Close the door.

## End stops and emergency-stop limits

Each end of travel is watched twice. The **end stop** raises a restriction and
stops travel toward it. The **emergency-stop limit** beyond it is part of the
emergency stop chain and raises an
[`ESD_UPPER` / `ESD_LOWER`](faults.md#esd_upper) fault, which switches motion
off.
