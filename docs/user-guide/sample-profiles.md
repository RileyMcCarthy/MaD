# Sample profiles

A **sample profile** describes the material you're testing: its dimensions and
the safety limits the machine must respect. You manage sample profiles on the
**Sample profiles** screen.

![The Samples screen](../assets/screenshots/sample-profiles.png)

A sample profile is one half of a test — the other half is a
[motion profile](motion-profiles.md). They're combined when you
[run a test](running-a-test.md).

## Fields

| Field | Unit | Meaning |
|---|---|---|
| **Max force** | N | The test stops if sample force exceeds this |
| **Max velocity** | mm/s | The fastest the test moves: faster straight moves run at this speed, and a sine or chirp that would go faster is refused. 0 means no limit |
| **Max displacement** | mm | The test stops if extension exceeds this |
| **Sample width** | mm | Cross-section width — used for stress (σ = F / (w·t)) |
| **Sample thickness** | mm | Cross-section thickness |
| **Serial / name** | — | An identifier for this sample/material |

!!! info "Limits are enforced by the firmware"
    Max force and max displacement aren't just UI hints — the firmware **stops
    the running test** if the sample exceeds either, raising a warning
    notification. This protects both the sample and the machine.

    Max velocity is held the same way the machine's own Velocity Max is: a
    straight move written faster runs at Max velocity, and the machine warns
    once per test (*Moves slowed to the sample Max velocity of 1.000 mm/s*). A sine
    or chirp can't be slowed without changing the loading it applies, so one
    that would go faster is refused (*Test aborted: waveform refused*).

The machine keeps each value as you enter it, down to a thousandth of a unit:
a 2.6 mm displacement limit stops the test just past 2.6 mm. Each field has a
largest value the machine can hold — 4294.967 mm for max displacement and
4,294,967 N for max force (the other fields go far beyond anything a test
needs). A value beyond that, or below zero, is refused: the profile is not
saved, and a test that uses it does not start, with a message naming the field.

The width and thickness define the cross-sectional area used to convert force
into **stress**, and the gauge length (captured at run time) converts extension
into **strain** — that's what produces the stress–strain curve in the
[run viewer](test-history-and-analysis.md).

## Saving, loading, importing

- **Save sample profile** stores the profile in your [data folder](settings-and-data.md)
  so it's available later and appears in the load list.
- A profile is known by its exact name. Saving (or importing) under a name that
  is already saved asks before replacing it; say no and the saved profile is
  kept. Names that differ only in spaces or punctuation, such as `AL 1` and
  `AL_1`, are separate profiles.
- The list of saved profiles lets you **load** a profile back into the editor or
  **delete** it. Delete asks first, since it cannot be undone; runs that used
  the profile keep their own copy of it.
- **Import `.sp`** loads a profile from a JSON `.sp` file (interchangeable with
  saved profiles). See the [file formats reference](file-formats.md).
- There is nothing to send to the machine from here: when you start a test,
  the app writes the selected sample profile to the machine for that test.
- The save button shows **Saved ✓** when it worked, and leaving with unsaved
  changes asks first.
