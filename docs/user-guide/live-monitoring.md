# Control screen

The **Control** screen is the hub: readouts, machine state, manual controls,
the **New test** runner and live charts, all updating while you're connected.

![The Control screen](../assets/screenshots/live.png)

## Readouts

![The readouts](../assets/screenshots/live-readouts.png)

| Readout | Meaning |
|---|---|
| **Machine Force** | The absolute force at the load cell |
| **Machine Position** | Jaw separation, from the encoder |
| **Machine Setpoint** | Where the motion trajectory says the gantry should be right now, acceleration included. **Machine Position** follows it, and a test run records it as the setpoint. |
| **Machine Target** | Where the current move ends. It changes in one step when a move starts. A move stopped short (**STOP**, a fault, the end of a test) no longer ends anywhere, so it then reads where the gantry came to rest. |
| **Sample Force** | Force since **Zero force** |
| **Sample Position** | Extension since **Zero length** |

Forces are in **N**, positions in **mm**. The numbers refresh four times a
second so they stay readable; the charts draw every sample. Hover a readout for
its description.

When the machine stops sending readings for 2 seconds (the status bar reads
**Not responding**), the readouts keep their last values but turn grey, under
a note saying they are not live. They return to normal as soon as readings
resume.

The machine reports positions from **-1,000 mm to +1,147.48 mm** and forces from
**-1,000,000 N to +1,147,483 N**, more than any travel or load cell the machine
takes. Past either end a reading holds at that end — a carriage at -1,005 mm
reads -1,000 mm — and recorded test data holds the same way.
A reading sitting exactly at one of those values means the true value may be
further out.

## State

A coloured **status banner** says what the machine is doing and what to do
next:

| Banner | Colour | Next step |
|---|---|---|
| **Ready** | Green | Motion is on. Jog, home, or start a test. |
| **Motion is off** | Amber | Press **Enable motion** to jog or home. |
| **Restricted:** the reason | Amber | The restriction's remedy. The gantry moves at reduced speed until it clears. |
| **Faulted:** the reason | Red | The fault's remedy. Motion stays off until the fault clears. |
| **Test running** | Blue | Manual controls are locked. Use **STOP** to halt. |
| **Waiting for the machine** | Grey | Controls unlock once the machine reports its state. |

Below it, four badges show the state in detail:

![State badges with nothing wrong](../assets/screenshots/state-manual.png)

| Badge | Values |
|---|---|
| **Motion** | *enabled* or *disabled*: whether the machine will act on a move |
| **Test** | *running* or *idle* |
| **Fault** | `NONE`, or the reason motion is switched off. Turns red. See [Faults](../troubleshooting/faults.md). |
| **Restriction** | `NONE`, or a condition limiting motion. See [Restrictions](../troubleshooting/restrictions.md). |

Hover a fault or restriction badge for a one-line explanation. While a fault
or restriction is showing, the banner gives the same explanation.

A badge showing **—** means the machine has not reported its state yet. The
controls stay locked until it does:

![State unknown: waiting for the machine](../assets/screenshots/live-waiting-for-state.png)

How these badges relate to the machine's internal state (DISABLED, RESTRICTED,
MANUAL, TEST) is in the
[theory of operation](../how-it-works/the-machine.md#the-state-machine).

## Force & Position chart

![The Force & Position chart](../assets/screenshots/live-chart.png)

A 60-second rolling chart of **Position**, **Setpoint** and **Expected**
(left axis) and **Force** (right axis).

- **Setpoint** is the machine's trajectory, acceleration included.
- **Expected** (dashed) is the ideal path a jog or test asks for: a straight
  line at exactly the commanded speed, with no acceleration. The gap between
  Expected, Setpoint and Position shows how closely the machine follows the
  commands.
- **Machine / Sample** switches between absolute values and values since
  zeroing. **Sample** shows position and force only.
- The dashed lines are the limits: **Max Position** and **Max Force** from the
  machine configuration, and the sample profile's limits once one is selected
  for a run. Each axis reaches up to its own limit, so the two lines often
  share the top row: there they alternate dashes in their two colours, with
  the labels one above the other.
- **Pause** freezes the sweep so you can inspect a moment. The connection and
  recording are unaffected.
- Hover the chart for a vertical line and a tooltip with every series' value
  at that moment.

The chart starts empty when you connect and fills from that moment, keeping
the last 60 seconds. Each new connection starts it again.

## Stress–strain chart

Plots stress against strain **only while a test is running**, and clears at
the start of each test. It needs the sample's width and thickness from the
[sample profile](sample-profiles.md).

## Controls and New test

Enable motion, home, zero and jog are covered in
[Manual control](manual-control.md). The **New test** panel is covered in
[Running a test](running-a-test.md).
