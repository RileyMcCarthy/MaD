# Running a test

You run tests from the **New test** panel on the **Control** screen. It
combines a sample profile with a motion profile and starts the run. The
**History** table on the **Test runs** screen tracks every run.

![The Control screen with the New test panel](../assets/screenshots/test-runs.png)

## Before you run

You'll want:

1. A **connected, responding** machine ([Connect](connecting.md)).
2. A **data folder** chosen ([Settings](settings-and-data.md)) so results can be
   saved.
3. A **sample profile** ([Samples](sample-profiles.md)) and a **motion profile**
   ([Motion profiles](motion-profiles.md)).

## Start a run

1. In **New test**, select a saved **sample** profile and a saved **motion**
   profile (or **Import** a `.sp` / `.mp` on the spot).
2. Optionally click **Preview G-code** to review the exact motion.
3. Click **Run test**.

Before it runs, the app checks the test against the
[machine configuration](machine-configuration.md) and the sample profile:
speed, acceleration (including short moves too short to reach their speed),
travel and force, and any straight move with a speed of 0, which the machine
refuses. Each problem is listed under the profiles, for example
*Motion profile speed of 60 mm/s exceeds machine limit of 50 mm/s*. With any
listed, **Run test** asks again: **Cancel** to change the profiles, or **Run
anyway**.

**Run test** waits for the machine's first position report after connecting
(*Waiting for the machine position, which gives the gauge length*), since every
run records the gauge length its strain is measured against.

A motion profile in the old format, or one with a move missing a setting it
needs to run (a velocity, an amplitude, a frequency), can't be run; the panel
names the set and move to fix (see
[Motion profiles](motion-profiles.md#what-a-profile-needs-to-run)).

When you run, the app:

- reserves a test name that no recording on the machine's SD card already has,
  and creates a **run record**,
- captures the **gauge length** and **initial machine position** from the latest
  sample,
- enables motion,
- pushes the selected **sample profile** to the firmware (so its limits are
  enforced),
- generates the G-code and **uploads** it to the machine's SD card,
- **starts** the test.

The run appears in **History** with a *running* badge.

If any step fails, the panel says why and the test does not start. Motion is
turned off again if it was off when you pressed **Run test**, and the run is
marked *error* with the reason.

## While it runs

The machine executes the motion **autonomously from its SD card**. **Run test**
reads *Starting…* while the program is sent, then *Test running…*, and stays
unavailable until the run has ended, so a second test can't be started into
it. The app follows the run whichever screen you are on, and the New test
panel shows where it is when you come back to **Control**.

When the test ends the machine says how, and History records it:

- *Test Complete!*: the program ran to its end. The run is marked
  **completed**.
- *Test stopped: sample limit exceeded*: the sample reached a limit of its
  sample profile (see below), which ends the test as the profile asks. The run
  is marked **completed**.
- *Test aborted: …*: something ended the test early (see below). The run is marked **error**, with the machine's words under the
  badge, and the panel says *Test 000012 did not finish: …*.
- *Test refused: …*: before anything moved, the machine's check of the program
  found a line it would not run (see below). The run is marked **error**, and
  the reason names that line of the program, counted from 1, and the rule it
  breaks, e.g. *the machine refused its program: line 9 (G1 X210 F5) would
  leave the travel, 0 to Position Max.*
- *Failed to open test gcode '000012'*: the machine couldn't read the program
  from its SD card. The run is marked **error** the same way.

One test runs at a time. Until it ends, the machine turns down another test,
a program upload and a new sample profile, so the running test keeps its own
program, its own sample limits and its own recording.

!!! warning "Losing the UI doesn't stop the test"
    The test keeps running even if you close the tab, unplug USB or press
    **Disconnect** (which asks first during a test) — the app just reconnects
    to keep monitoring. If you reload or reopen the app while the
    machine is still running the test, it follows the newest run still marked
    *running* again and records how it ends. A run still marked *running* when
    the app reconnects to an idle machine is marked **completed**, so its data
    can be downloaded. If the machine runs well past the profile's expected
    time, the panel warns that the firmware may be stuck; the history row's
    **Mark done / Mark failed** resolve it.

If the sample reaches its **Max force** or **Max displacement**, the machine
stops the test and the app shows a warning toast (*Test stopped: sample limit
exceeded*). No move of the test runs faster than the sample's **Max velocity**
(see [Sample profiles](sample-profiles.md)).

Before the test moves, the machine reads its whole program once and checks
every line by the rules it runs moves by: a speed above 0 (a **G28** needs
**Homing Velocity** and **Restricted Velocity** above 0), a target inside 0 to
**Position Max**, and a sine or chirp of a known shape that the machine and the
sample's **Max velocity** can deliver. The first line that breaks one refuses
the test, and nothing moves.

Disabling motion, with **STOP** or **Disable motion**, also ends
the test (*Test aborted: motion disabled*), and so does any
[fault](../troubleshooting/faults.md). A move the machine refuses ends the test
where it is (*Test aborted: move refused*), after a toast saying why: one that
would leave 0 to **Position Max** (before the machine is homed, 0 is where it
powered up, so **Home** first), or one with a speed of 0. If the machine
can't open the test's data file on its SD card, nothing would be recorded, so
it stops the test at once (*Test aborted: recording failed*). Any other run
that stopped or was aborted still recorded data up to that point: **Download
data** pulls it.
Disabling motion while the program is still uploading stops the upload, and
the test never starts (*motion was disabled before the program finished
uploading*).

## After it finishes

Once a run shows **completed**, click **Download data** to pull the recorded CSV
off the machine, then **View** to analyse it — see
[Test history & analysis](test-history-and-analysis.md).
