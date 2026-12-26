# File formats

The app reads and writes three kinds of file in your
[data folder](settings-and-data.md): sample profiles (`.sp`), motion
profiles (`.mp`), and recorded test data (CSV).

## Sample profile — `.sp`

JSON describing a material's dimensions and test limits.

```json
{
  "maxForce": 10,
  "maxVelocity": 50,
  "maxDisplacement": 120,
  "sampleWidth": 10,
  "sampleThickness": 2,
  "serial": "PDMS-10A"
}
```

| Field | Unit | Meaning |
|---|---|---|
| `maxForce` | N | Test stops above this force |
| `maxVelocity` | mm/s | Velocity ceiling |
| `maxDisplacement` | mm | Test stops above this extension |
| `sampleWidth` | mm | Cross-section width (for stress) |
| `sampleThickness` | mm | Cross-section thickness (for stress) |
| `serial` | — | Sample / material identifier (also the profile's saved name) |

!!! note "`serial` stays on your computer"
    `serial` names and identifies the profile in the app and in your data folder.
    Only the five numeric limits are sent to the machine, so renaming a profile
    never changes how a test runs.

## Motion profile — `.mp`

JSON describing the test motion: a list of **sets**, each repeated `executions`
times, each containing ordered **moves**.

```json
{
  "name": "Cyclic Tension",
  "description": "Preload then 3 load/unload cycles",
  "sets": [
    {
      "name": "Preload",
      "executions": 1,
      "moves": [
        { "moveType": "linear",
          "moveParameters": { "position": 5, "velocity": 5, "time": 0 } }
      ]
    },
    {
      "name": "Cycle",
      "executions": 3,
      "moves": [
        { "moveType": "math",
          "moveParameters": { "position": 0, "velocity": 0, "time": 0,
                              "waveform": "sine", "amplitude": 10, "frequency": 0.25 } },
        { "moveType": "dwell",
          "moveParameters": { "position": 0, "velocity": 0, "time": 500 } }
      ]
    }
  ]
}
```

### Move parameters

`moveType` is `linear`, `dwell`, or `math` (waveform). Every move carries
`position`, `velocity` and `time` (0 where unused); a `math` move adds the
fields for its waveform:

| Field | Used by | Meaning |
|---|---|---|
| `position` | linear, sigmoid | Where the move ends (mm, absolute: sample extension from zero length) |
| `velocity` | linear, sigmoid | Speed (mm/s) |
| `time` | dwell | Hold time (ms) |
| `waveform` | math | `sine` (the default when absent), `sigmoid` or `chirp` |
| `amplitude` | sine, chirp | Peak deviation (mm); its sign is the direction it sets off in |
| `frequency` | sine, chirp | Sine: cycles per second (Hz). Chirp: the frequency it starts at |
| `endFrequency` | chirp | The frequency it sweeps to (Hz) |
| `duration` | chirp | How long the sweep takes (s), rounded to whole cycles |
| `acceleration` | sigmoid | Peak acceleration (mm/s²) |

Every position is absolute. A file with the old fields (`absoluteOrRelative`,
`distance`, `cycles`, `phase`, `centre`, `dwellHigh`, `dwellLow`, `skew`, or a `triangle`
waveform) is **refused** on load, import and run, with a message naming the
move; rebuild it in [Motion profiles](motion-profiles.md).

## Recorded data — CSV

Downloaded test data is CSV, one row per sample. Note the units: the machine
records in **finer units** than the app displays, so the numbers here are larger
than what you see on screen.

```text
time_us,force_mN,position_nm,setpoint_nm
0,3,0,0
50000,114,298100,300000
...
```

| Column | Unit | Meaning |
|---|---|---|
| `time_us` | µs | Time since the test started; it keeps counting for runs of any length |
| `force_mN` | mN | Force since **Zero force** (the **Sample Force** readout) |
| `position_nm` | nm | Extension since **Zero length** (the **Sample Position** readout) |
| `setpoint_nm` | nm | Where the motion trajectory put the gantry at that moment (the **Machine Setpoint** readout), measured from **Zero length** like `position_nm` |

Every value is in the
[sample frame](../how-it-works/the-machine.md#machine-and-sample-coordinates):
force and position count from the last **Zero force** and **Zero length**. If
you zero with the sample mounted just before a run, its first row reads about 0,
whatever the jaw separation. Until you zero after the machine starts, the
sample frame is the machine frame: positions are the jaw separation and forces
the absolute load.

Force is recorded from -1,000,000 N to +1,147,483.647 N and positions from
-1,000 mm to +1,147.483647 mm, to the millinewton and the nanometre; a reading
past either end is recorded at that end (see
[Live monitoring](live-monitoring.md#readouts)).

The [run viewer](test-history-and-analysis.md) converts these to N
and mm and derives stress/strain.

### Export CSV

**Export CSV** saves the same rows in the same units, after a header: comment
lines starting with `#` that name the test, its status (how it ended:
`completed` or `error`), when its data was downloaded, start and completion
times, the motion and sample profiles, the gauge length and the machine
configuration the test ran with (every setting as `name=value`, when the app
knew it: a configuration written since the machine started is not run until it
restarts, so such a run records none), then a blank line.
A run downloaded by an app version from before the download time was kept
reads `# Downloaded: yes`.

```text
# Test: 000042
# Status: completed
# Downloaded: 2026-01-15T12:03:00.000Z
# Started: 2026-01-15T12:00:00.000Z
# Completed: 2026-01-15T12:01:00.000Z
# Motion profile: Cyclic Tension
# Sample profile: PDMS-10A (maxForce=10N, maxDisp=120mm, w×t=10×2mm)
# Gauge length (mm): 25.4
# Machine configuration: Name=MaD; Encoder (step/mm)=2400; Servo (step/mm)=6400; ...; Drive Ready Input=NOT_WIRED

time_us,force_mN,position_nm,setpoint_nm
...
```

!!! note "Saved vs. shared files"
    Inside your data folder, the app wraps each profile in a small record that
    tracks when it was created. The `.sp` / `.mp` files you **import and export**
    are just the plain profile shown above — which is what makes them easy to
    write by hand, email to a colleague, or keep in version control.
