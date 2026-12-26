# Test history & analysis

Every run is recorded in the **History** table on the **Test runs** screen, and
each finished run can be opened in the **run viewer** for analysis. Runs start
from the **New test** panel on the [Control](running-a-test.md) screen.

![The History table](../assets/screenshots/test-runs-history.png)

## The history table

Each row shows the test name, the **sample** and **motion** profile names, the
start time, a **status** badge saying how the run ended, and a **downloaded**
badge once its data is in your data folder:

| Status | Meaning |
|---|---|
| `running` | The test is in progress |
| `completed` | The program ran to its end, or the sample reached a limit of its sample profile |
| `error` | The run failed to start, the machine ended it early (STOP, **Disable motion**, a fault, a waveform it couldn't deliver, or a program it couldn't open), it was marked failed, or it recorded no data. The reason shows under the badge. |

Downloading keeps the status: a run stopped with **STOP** still reads *error*,
with its reason, after its data is downloaded.

Row actions:

- **Download data** — pull the recorded CSV off the machine (a progress bar shows
  transfer). The row gains the *downloaded* badge.
- **View** — open the run viewer (available once downloaded).
- **Export CSV** — save the CSV (with a metadata header) to a file. If the
  run's data file has gone from the data folder, you get an error instead, and
  the run loses its *downloaded* badge so you can **Download data** again.
- **Delete** — remove the run (with a confirmation dialog).
- **Mark done / Mark failed** — resolve a run stuck in *running*.

A run that finishes while you are on another screen updates here by itself.

Use **Refresh** to reload the table, and **load older runs** to page through
history.

## The run viewer

Click **View** to open the analysis for a run:

![The run viewer](../assets/screenshots/run-viewer.png)

It shows:

- **Info cards** — the sample-profile details and run details (motion profile,
  start/complete times, number of data points, gauge length).
- **Force vs time** — the recorded force with a **Max force** reference line.
- **Position vs Time** — where the jaw **actually** went, what the machine was
  **commanding**, and what the motion profile **expected**, with a
  **Max displacement** reference line. Divergence between the three is the
  quickest way to spot a slipping grip or a limit being hit.
- **Stress–strain** — stress (σ = |F| / (width·thickness), MPa) against strain
  (ΔL from the first recorded point / gauge length, %), with **Max Stress**
  (max force / area) and **Max Strain** (max displacement / gauge length) limit
  lines. A run that recorded no gauge length shows *Not recorded* in its
  details and no strain; one whose gauge length was zero or less shows that
  length and no strain.

The Y axes fit the recorded data. Drag across a chart to zoom into that stretch,
hover to read the values under the cursor, and use the reset button to zoom back
out. A run that finished without any data shows why instead of the charts.

## The data

Results are stored as **CSV** in your [data folder](settings-and-data.md), so you
can open them in a spreadsheet or analysis tool. The run viewer shows values in the
usual units (N and mm). The CSV, downloaded or exported, keeps the machine's finer
units (mN, nm and µs), so expect larger numbers if you open the file directly.
Its values are in the sample frame, measured from **Zero force** and **Zero
length**. [File formats](file-formats.md#recorded-data-csv) has the exact column
layout.
