# Tests and data

## Run test is refused

| Message or symptom | Cause and fix |
|---|---|
| A red firmware banner is showing | The app won't start a test on firmware it can't talk to. See [Firmware problems](firmware.md). |
| Nothing to select in **New test** (on **Control**) | No profiles saved yet. Create a [sample profile](../user-guide/sample-profiles.md) and a [motion profile](../user-guide/motion-profiles.md), or use **Import .sp / .mp**. |
| The test starts and ends at once | A [fault](faults.md) is showing, so motion can't be enabled. Check the status banner on the Control screen. |
| The error names `PROFILE_INVALID` | The machine configuration is missing or has a steps/mm of 0, so the machine refuses to move. See [The machine won't move](machine-wont-move.md#jog-was-rejected-by-the-machine). |
| *Run past the limits?* | The test goes beyond the machine configuration or the sample profile (speed, acceleration, travel or force), or has a straight move with a speed of 0, or the machine is restricted with a Restricted Velocity of 0, so the test would hold still until the restriction clears; each problem is listed. **Cancel** and change the profiles, or **Run anyway**. |
| *This motion profile can't be run* | The profile is in the old format, the file is not a complete motion profile, a move is missing a setting it needs to move (a velocity, an amplitude, a frequency). The message names the set and move; fix it in [Motion profiles](../user-guide/motion-profiles.md#what-a-profile-needs-to-run). |
| *Test failed: … SD_OPEN_FAILED …* | The machine could not create the program file on its SD card: the card is missing, full or faulty. Check the card, then reboot the machine (it mounts the card when it starts). |
| *Failed to open test gcode '…'* | The machine could not store the test's program on its SD card, or read it back, so the test ended before anything moved. Check the card and run again. |
| *Every test number up to 999999 has been used* | The machine stores a run under a six-digit name, and every one has been given out. See [Test naming](../user-guide/settings-and-data.md#test-naming). |
| A sine or chirp is refused | The machine won't run a sine or chirp it can't deliver at the amplitude asked (too fast for the machine's velocity or acceleration limit, or for the sample's **Max velocity**). Lower the frequency or amplitude; the motion profile editor shows the peak velocity. Straight and sigmoid moves aren't refused for speed: they run at those limits, slower than written. Any move or waveform that would leave the travel, 0 to **Position Max**, is refused. |
| *Moves slowed to the sample Max velocity of ... mm/s* | The program asks for more speed than the sample profile's **Max velocity**, so those moves run at Max velocity and the test takes longer than written. Raise Max velocity if the sample allows it, or slow the motion profile. |

## A test stops early

A test the sample's own limit stopped is marked *completed* in History. One
that was aborted is marked *error*, with the toast's words under the badge.
Either way the data recorded up to the stop can still be downloaded.

| Toast | Cause |
|---|---|
| *Test stopped: sample limit exceeded* | The sample reached **Max force** or **Max displacement** from its sample profile. This is the limit doing its job; raise it if it was too tight. |
| *Test aborted: motion disabled* | Motion was switched off: **STOP**, **Disable motion**, or a [fault](faults.md). The Fault badge on Control shows which, if it is still present. |
| *Test aborted: waveform refused* | The machine could not deliver a waveform in the program. The toast before it says why. |
| *Test aborted: homing failed* | A home in the program covered **Position Max** without meeting the end stop, so no origin was set and the rest of the program was not run. Check the end stop and its wiring, and that Position Max covers the travel. |
| *Test aborted: move refused* | The machine refused a move in the program, and the rest of the program with it. The toast before it says why: *… is outside the travel* is a move or waveform that would leave 0 to **Position Max**, *Move refused: its speed is 0* is a straight move with a velocity of 0, and *Homing refused* is a **Homing Velocity** of 0 in the [machine configuration](../user-guide/machine-configuration.md). |
| *Test aborted: recording failed* | The machine could not open the test's data file on its SD card, so nothing of the test would be recorded. The error before it, *Recording failed: ...*, names the test. Check the card: it may be full, locked or failing. |

| Toast during a test | Cause |
|---|---|
| *Sample logging is falling behind; samples are being dropped* | The SD card is too slow for the recording. The file has gaps; the total lost is reported when the test ends. A card holding many runs is slower to write: download the runs you want, then [erase the SD card](../user-guide/settings-and-data.md#erasing-the-machines-sd-card). |

## A run is stuck in *running*

![History with a run still marked running](../assets/screenshots/test-runs-history.png)

The app records a run's ending when the machine says how the test ended, and
on connecting it completes any run left *running* once the machine reports it
is idle. A run that stays *running* means the machine still reports a test in
progress, or the app has not connected since.

Connect, and check **Control** shows `Test: idle`. If the row is still
*running*, use **Mark done** (or **Mark failed**) on it. **Download data**
still works.

## A run can't be viewed

**View** appears once the run is *downloaded*. Click **Download data** first.

If the download finds the machine recorded nothing, the run is marked *error*
with the reason under its badge: the test most likely failed to start or
stopped straight away.

## Download data fails

- The machine must be connected and responding.
- The recording is on the machine's SD card. If the card was removed or
  replaced, the data is gone from the machine.
- A part of the recording the machine doesn't answer is asked for again, a
  few times, a second apart, so a single lost reply only slows the download.
  *The machine stopped answering* means it went unanswered every time: check
  the connection, then click **Download data** again.

A run that reads **not on the machine** had not been downloaded when the
machine's SD card was erased: its data is gone, and **Download data** is no
longer offered.

## Erasing the SD card stops

- **Erase SD card can't be pressed**: connect, turn motion off on Control, and
  wait for any test to finish; the line under the button says which.
- *The machine did not erase its SD card. …* The machine refused; the rest of
  the message says why (motion on, a test or program upload under way, or an
  erase already running).
- *SD card erase stopped at … ; the card still works* The card would not
  remove that file or folder. The runs the erase had not reached are still
  there, and tests run as before. Erase again; if it stops at the same file,
  the card may be failing or write-protected: take it out and check it on a
  computer.
- *The machine stopped answering before it said how the SD card erase ended*
  The link was lost, or the machine restarted, part-way. Reconnect and erase
  again to finish.
- While the card is being erased the machine refuses tests, program uploads,
  downloads, machine configuration saves and reboots (*The SD card is being
  erased*): wait for the erase to end.

## Runs or profiles are missing

The History table is built from an index file in the data folder. If you
switched folders or changed files outside the app, click **Settings → Rescan
folder** to rebuild it from the files that are there.

## Data folder

| Symptom | Cause and fix |
|---|---|
| The app asks for the folder when it opens | First run, or the browser forgot the folder. Click **Choose data folder** and pick the same one: your files are still in it. |
| *The browser needs your permission again* | Chrome re-asks after a restart. Click the **Allow** button. |
| Saves fail with an error toast | The disk is full, the folder was moved or deleted, or permission was withdrawn. Choose the folder again in **Settings**. |

![The data folder prompt](../assets/screenshots/data-folder-gate.png){ width=520 }

## Numbers in the CSV look too large

The CSV uses the machine's units (µs, mN, nm), both on disk and from **Export
CSV**. The run viewer shows s, N and mm. Force and position count from the
last **Zero force** and **Zero length**, so a first row far from 0 means the
machine was not zeroed just before the run (or was never zeroed since it
started). See
[File formats](../user-guide/file-formats.md#recorded-data-csv).
