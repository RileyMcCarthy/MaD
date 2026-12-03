# Settings & data

The **Settings** screen holds the data folder, the
[machine configuration](machine-configuration.md), the
[motor](motor-calibration.md) and [load cell](load-cell-calibration.md)
calibration, the optional GitHub connection for
[bug reports](firmware-and-diagnostics.md#reporting-a-bug), and
[erasing the machine's SD card](#erasing-the-machines-sd-card).

![The Data folder panel](../assets/screenshots/settings-data-folder.png)

## The data folder

The app saves sample profiles, motion profiles, sets, and test results to a
**folder on your computer** that you choose.

- The app asks for the folder when it first opens: click **Choose data folder**
  and pick (or create) one. The app remembers it across reloads.

    ![The data folder prompt](../assets/screenshots/data-folder-gate.png){ width=520 }

- The current folder is shown as **Current: …**. Use **Change data folder** to switch.
- If the browser needs you to re-confirm access after a restart, the app asks again
  when it opens — click **Allow access to “…”**.

### How data is organised

Inside the folder you'll find separate subfolders for sample profiles, motion
profiles, sets, and test runs — each test run keeping its record alongside its
CSV. There's also a small index file the app uses to find things quickly.

!!! tip "Rescan folder"
    The index is just a cache, and it can be rebuilt at any time. If runs don't
    show up after switching folders or editing files outside the app, click
    **Rescan folder** to regenerate it from what's actually on disk.

### Test naming

New runs are numbered automatically: the next name is one more than the highest
existing numeric name in the folder, so switching folders can't silently
overwrite earlier results. Names are six digits (`000001` to `999999`)
because the machine stores a run on its SD card under at most six
characters; once 999999 has been used, **Run test** is refused with a message
saying so.

The name is also the name of the run's recording on the machine's SD card,
which every folder and browser that uses the machine shares. Before a run
starts, the app checks the card: a number that already has a recording there is
skipped, so a run never overwrites another one's recording, and **Download
data** always returns that run's own data.

!!! info "Why a browser can't 'open in Finder'"
    A web app can't open your OS file explorer or read arbitrary paths — it only
    has access to the folder you explicitly granted. That's a browser security
    boundary, not a missing feature.

## The rest of the screen

With a machine connected, Settings continues with the machine configuration and
the two calibration panels:

![The whole Settings screen with a machine connected](../assets/screenshots/settings.png){ width=520 }

## Erasing the machine's SD card

Every test run is recorded on the machine's SD card: its recording and its
program. The card keeps them all, and the more it holds, the longer the
machine takes to find a file on it; with over a thousand runs on the card,
recordings can start dropping samples (*Sample logging is falling behind*).
**Erase SD card**, in the **SD card** panel at the bottom of Settings, deletes
every test run on the card. The machine configuration, which is on the same
card, is kept.

The button can be pressed only while the app is connected, with motion off and
no test running; otherwise it says what to do first. Pressing it opens a
dialog that asks before anything is deleted:

- It says plainly that every test run on the card is deleted, that runs whose
  data has not been downloaded are lost for good, and that the machine
  configuration is kept.
- It names the runs in this data folder that have not been downloaded (for
  example *3 runs in this data folder have not been downloaded: 001201, 001202,
  001203*). Download any you want first: **Cancel**, then **Download data** on
  the [Test runs](test-history-and-analysis.md) page.
- Runs recorded from another computer, or into another data folder, can't be
  checked: download them there first.

**Erase the SD card** starts it. The machine erases the card on its own, a
file at a time, and the dialog shows how many files it has removed; a card
holding a thousand runs takes a few minutes. When it is done the machine says
*SD card erased: N files removed*. Each run of this data folder that had not
been downloaded then reads **not on the machine** in the history, without
**Download data**; its record stays, and so does every downloaded run's data.

If the card refuses to remove a file, the erase stops there and the machine
says which file: *SD card erase stopped at … ; the card still works*. Nothing
it had not reached is touched, and tests run as before. Erase again to finish,
or see [Tests & data](../troubleshooting/tests-and-data.md#erasing-the-sd-card-stops).

## Keeping your data safe

When you choose a folder, the app also asks the browser not to clear its stored
data. If anything goes wrong saving — access denied, disk full — you'll get a
notification rather than a silent failure. Your results live in your own folder,
so they're yours to back up and move like any other files.
