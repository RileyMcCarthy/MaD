# Design: Netlist-grounded board simulation for SIL

> **Status (2026-11-11): landed.** The engine is embsim's `board` crate, and
> MaD's side of it is `SIL/mad-catalog` (the carrier, add-on, ISS and machine
> kinds) plus the `SIL/mad*.toml` project files, run by `SIL/mad-runner`
> (`embsim run`). The firmware under test is the `MaD` P2 image on the ISS
> (`SIL/p2core`, `SIL/p2iss`); nothing links a host-compiled firmware library.
> This page is the design as written: its references to `SIL/MaDSim`,
> `wiring.rs`, `libfirmware.a` / `pio run -e native_emulator`, HAL trampolines
> and the Electron app are of the tree at the time. For the tree as it is, see
> [SIL testing](sil-testing.md) and [The SIL emulator](../how-it-works/sil-emulator.md).

**Status at the time of writing:** design accepted (2026-07-11, revised after adversarial review); Phase 0 implemented
**Scope:** MaD-side view — system architecture, decision record, integration and phasing. The generic engine design lives upstream in [`SIL/embsim/BOARD_ENGINE.md`](https://github.com/RileyMcCarthy/embsim).

## Motivation

Today the SIL machine is hand-assembled in `SIL/MaDSim/src/wiring.rs`: Rust model
objects soldered together with callbacks and file descriptors. That wiring encodes
what we *meant* the hardware to be, not what the PCBs *are* — so an entire class of
real-world failures is invisible to simulation by construction.

The July 2026 force-gauge bring-up made that cost concrete. Every blocking bug was
found on the bench with a multimeter and a logic analyzer; the table below shows
what a netlist-grounded simulation reproduces, **with the specific engine
mechanism that fires** (each row was adversarially traced through the engine
spec):

| Real bring-up bug | Hand-wired SIL | Netlist-grounded SIL — mechanism |
|---|---|---|
| ADS122U04 `~RESET` floating (net has exactly one pin) → chip never responds | invisible | **caught**: build-time resolution pass reports `FloatingSense` to the chip model, whose datasheet behavior is silence |
| AVDD unpowered (analog domain isolated on PCB) → POR never releases | invisible | **caught**: VDDA net has no `PowerOut` source → `PowerNetUnsourced`; model's `PowerIn` sees domain down |
| TX/RX crossed in the harness | invisible | **caught**: stream routing finds producer-facing-producer through the collapsed 47 Ω series Rs → `StreamMismatch` (+ `Contention` on the fought net; mid-rail voltage available from the Thevenin solve) |
| JP1/JP2 solder jumpers open → ADC inputs floating, wild readings | invisible | **caught**: source-free analog cluster solves to `Floating`; ADC model applies its declared floating-input noise policy (deterministic signature the regression asserts) |
| PGA common-mode range at gain 128 | invisible | **caught**: load-cell transducer contributes parameterized bridge-leg resistors to the cluster; MNA yields absolute AIN voltages; range check lives in the ADC model, reading gain/mux from its own firmware-written registers |
| UART auto-stream byte rotation | found on bench; protocol model then extended (RDATA/manual mode) and now regression-covers the fix | same — the byte-*drop trigger* is out of scope at byte-pipe fidelity in both columns; `stream_drop` fault injection exercises loss-handling paths |

The bug class that burns us is **connectivity and power-domain truth** — exactly
what the KiCad schematics already encode.

## Decision record: SPICE vs netlist + chip models

**Decision: netlist-structural simulation with behavioral chip models and a
lightweight quasi-static analog solver. No SPICE engine in the core.**

The deciding observations:

1. **The dichotomy is partly false.** Vendors do not publish SPICE models for
   digital-heavy mixed-signal parts (there is no SPICE model of the ADS122U04's
   UART state machine). Behavioral Rust chip models must be written either way;
   SPICE could only ever cover the passives.
2. **Our passives don't need SPICE.** The analog content of these boards is a
   Wheatstone bridge (resistor algebra — the bridge itself is the off-board load
   cell, contributed to the solver as parameterized legs), RC filters
   (closed-form single-pole), dividers and pull-ups (algebra). Quasi-static
   nodal analysis recomputed on input change answers every question these
   circuits pose, deterministically, orders of magnitude faster than transient
   SPICE.
3. **SIL runs near-real-time.** Playwright drives a real UI build (currently the
   frozen legacy Electron app; the shipped WASM app has its own emulator harness
   in `Software/MaDWasmControl/e2e/`) over a PTY while firmware makes ~1 kHz ADC
   round-trips against the virtual clock. Lockstep SPICE transient across
   seconds of virtual time is a 10–1000× wall-clock cost with no additional
   bug-catching power for this hardware.
4. **Escape hatch preserved at zero cost.** The analog cluster solver sits behind
   a trait; a SPICE backend is a future additional implementation, not a rewrite.
   We revisit only if a bench bug appears that quasi-static + closed-form-RC math
   cannot express. Until then, no ngspice dependency, no cluster-marking syntax.

## Architecture: component-centric SIL

The architectural inversion: **the firmware is not the center of the simulation.
The P2 is one component among peers.** A simulated *system* is:

```
System
├── Board "EdgeBoard"    netlist → parts: P2Component(firmware.a), inverters,
│                        isolators, transceivers, regulators, LEDs, connectors…
├── Board "DS2Addon"     netlist → parts: ADS122U04, series Rs, decoupling Cs,
│                        solder jumpers, connectors (the bridge itself is the
│                        off-board load cell, modeled as a transducer plant)
├── Harness "machine"    EdgeBoard J? ↔ DS2Addon J1, pin-to-pin  (or "bench")
└── Plants               gantry, sample, load-cell physics — attached at
                         transducer components (the only part a netlist
                         cannot express)
```

`wiring.rs` shrinks to: the system description (which boards, which harness,
which scenario overrides) plus the physics plant models.

### The P2 as a component

The P2 component's **boundary is its pins**; its internals are:

1. **The firmware image** — `libfirmware.a` built by `pio run -e native_emulator`,
   entered via `mad_begin()` on a component-owned thread.
2. **The silicon peripherals** — embsim's serial/GPIO/pulse/encoder/i2c
   emulations, today process-global channel tables, becoming fields of the P2
   component instance (they live inside the silicon on the real part). This
   dissolves the emulator-side half of the single-instance constraint; the
   firmware's own C statics still limit one P2-running-a-given-image per
   process. The trampoline-routing consequences are an embsim `CONTRACT.md`
   revision — see the engine doc.
3. **The pin facade** — the HAL channel → physical pin map, read from the
   firmware's own compiled HAL config tables (see Phase 0), so the component's
   pinout is derived from the same data that runs on hardware. A pin-config vs
   PCB mismatch becomes a visible SIL failure, exactly as it would be on the
   bench.

Behavioral granularity stays at the HAL level (a serial channel is a byte pipe
attached to pins — with routing through the board's series resistors derived
from the netlist — not a bit-timed shift register). If a bug class ever demands
bit-level timing, that is a peripheral-internal upgrade behind the same pin
interface.

### The P2 Edge Module gap

The EdgeBoard netlist contains the **socket** (`P2_EDGE_MODULE_SOCKET`), not the
P2 Edge Module that plugs into it — the module is a separate Parallax product
(its own PCB: P2 chip, boot flash, card socket, LDOs, pull-ups, and on the
EC32MB variant, PSRAM). Folding the module into the P2 component (chip pin ≡
edge finger, module internals behavioral) hides real failure classes: the
boot-flash/SD bus sharing on P58–61 is module-internal wiring, and the EC32MB
variant keeps P40–P57 for its PSRAM and brings none of them to its card edge.
Module choice is a pin-validity question the simulation enforces.

So the module is a board of its own. Parallax publishes the module schematics
(PDF for both variants), and embsim carries each as a committed netlist
transcribed from the vendor PDF and pinned to its revision: `p2-ec` (the plain
P2-EC, Rev D, `boards/netlists/p2_ec.net`) and `p2-ec32mb` (Rev B,
`boards/netlists/p2_ec32mb.net`). The P2 *chip* is the MCU component boundary
(`U100`, the processor slot), flash, card socket, LDOs and pull-ups are
registry parts, and the socket↔module mate is a 1:1 80-finger harness
(`[[mate]]`). Vendor module netlists are exempt from the CI-regeneration rule,
which applies to boards we author in `Hardware/`.

**The machine fits a plain P2-EC**, and the project files seat one (kind
`p2-ec`, board `P2EC`). Every P2 I/O, P0–P63, reaches its own finger on it.
The carrier as built wires P40–P57: the isolator IC2's carrier side is on
P52–P55 (OUTD P52, OUTC P53, INB P54, INA P55) and header J24 fans out
P40–P47. The firmware's protocol, the MAIN channel, receives on P53 from
IC2's OUTC and transmits on P55 into its INA, at 2,000,000 baud (`HW_pins.h`,
`HAL_serial_config.c`), and IC2 carries the pair to the control port J4. On a
P2-EC32MB those fingers (55, 56, 59–67, 69–77) are no-connects and a host on
J4 receives nothing, which is why the SIL follows the module actually fitted.

**Two ports.** The firmware is one image (`pio run -e MaD`; `make p2image`).
Its protocol is on the control port J4; P62/P63, the debug header J1 with RESn
on J1.3, is for programming and the debug log only, because the Prop Plug's
DTR resets the chip whenever a port is opened on it. Each release carries the
one image, `MaD-Firmware-<version>.bin`, which the app flashes over J1 and
then talks to over the control port. The flash-boot project files
(`SIL/mad.toml`, `mad-cosim.toml`, `mad-playground.toml`,
`mad-hard-stop-cosim.toml`) put the host on J4, through IC2 to P53/P55 (USB
`0403:6001`); the serial-boot files (`mad-serial-boot*.toml`) and
`mad-reflash-cosim.toml` put it on J1 (`0403:6015`) to flash. The `p2core` and
`p2iss` suites put a host straight on the chip's P53/P55.

**The board as built.** The project files model the Edge carrier PCBA as
built, never a drawing in progress: `SIL/mad-catalog/netlists/mad_edge.net`
is exported from `Hardware/EdgeBoard/KiCad` as it stood before the v0.3
revision (MaD #309), which is the 2023 fab with the owner's rework of IC14's
ground, and its header lists what the SIL relies on. IC14 (STEP, DIR, ENA out
to the drive, SRDY back) has its secondary ground pins 9 and 15 on EN_GND
(MaD #285, #299), so P5 follows the drive's ready line and the firmware jogs
the carriage (`SIL/mad-catalog/tests/mad.rs`). IC14 is the non-F ISO6741DWR
and nothing pulls P6, so while the chip runs its boot ROM the drive's enable
reads high (`Hardware/EdgeBoard/readme.md`, SRV-F6).
IC2's side 2 runs from J4.1, RPI_5V, so the control-port adapter's levels are
5 V. U25's enables are J20's Z pair, which JP4 ties on, and with no pull-up on
the + legs the machine's NPN open-collector encoder leaves P9 and P10 high.

### Part classification (no separate "type file")

Every KiCad netlist component carries a `libsource` (lib + part). The **part
name** reliably encodes function class; the lib name is best-effort (real
exports from our boards contain empty lib names and `*-rescue` libs), so
classification keys on the part name with rescue-mangling normalized. Three
tiers (full rules in the engine doc):

1. **Auto-assigned**: `R*`/`C*`/`L*`/`LED`/`D_*` passives (values parsed:
   `47R`, `0.1uF`, `4k7`; two-terminal classes are pin-count-validated),
   `Conn*` boundaries, `Jumper*` stateful shorts (default from the name:
   `_NO`/`_Open` open, `_NC` closed — our boards use `Jumper_NO_Small`
   via a rescue lib and `Jumper_2_Open`/`Jumper_3_Open`), mechanical ignored.
2. **Registry lookup** for everything else — active parts come from custom
   *and* standard libraries alike. Measured on the real netlists: the DS2Addon
   needs one registry entry (`ADS122U04` → the existing protocol model, given
   rescue-lib-tolerant jumper matching); the EdgeBoard (168 components) needs
   **~17 part types**, several as explicit stubs: the `SN74LVC1G14` Schmitt
   inverter, seven isolator/optocoupler types (`VO2631`, `6N137`, `ISO6721B`,
   `ISO6731`, `ISO6740F`, `ISO6741`, `ISO6742`), the `AM26LS31`/`AM26LV32`
   RS-422 transceivers, `XL1509`/`UCC12040` regulators as power-domain sources,
   the `NSI50010` LED driver, `APM4953` and `2N3904` discretes, `SW_Push`, and
   `P2_EDGE_MODULE_SOCKET`. Most are one-line behaviors or stubs; the socket is
   the load-bearing one.
3. **Hard error on unknown parts.** A missing model fails system construction,
   with an explicit per-board stub list for genuinely don't-care parts. Never
   silently ignore.

**DNP policy:** this repo marks do-not-populate parts with `value = "X"`; the
engine treats those (and KiCad's native `dnp` attribute, when present) as
absent. Solder jumpers are present but stateful, overridable per scenario.

### Harness files — the only hand-maintained wiring

Three links connect firmware to a peripheral chip; two are derived:

| Link | Source of truth |
|---|---|
| HAL channel → P2 pin | firmware HAL config tables (Phase 0), read from `libfirmware.a` |
| P2 pin → board net | EdgeBoard netlist (`P2_EDGE_MODULE_SOCKET` pin map) |
| **board ↔ board** | **harness file** — no schematic describes the cable loom |

The harness file is small data (TOML), one per physical setup. Bench-rig
endpoints that source power declare it, which is how a strap makes a power
domain live:

```toml
# harness/bench.toml — P2-EVAL bring-up rig
[[connect]]
from = "P2EVAL.P0"                # bare MCU-pin endpoints allowed for bench rigs
to   = "DS2Addon.J1.4"            # silk "TX"
[[connect]]
from = "P2EVAL.3V3"
kind = "power(3.3V)"              # sources the domain — this is the AVDD strap
to   = "DS2Addon.J2.1"
# …
```

Harness errors are a real-world failure mode (the crossed TX/RX cost a bench
day); deliberately broken harnesses are checked in as regression fixtures, with
the engine's `StreamMismatch`/`Contention`/`FloatingSense` findings as the
assertion targets. Grounds are connected explicitly — the engine never merges
same-named nets across boards.

## Phasing

**Phase 0 — HAL config/implementation split** (firmware-only, standalone value)
Extract the per-channel config tables (`HAL_serial_channelConfig`, GPIO,
encoder, pulse-out) from `src/HAL/P2/*.c` into **data-only** translation units
(`src/HAL/Config/*.c` — no HAL function definitions, no P2 intrinsics, so they
compile natively without colliding with the emulator's Rust HAL trampolines),
with **external linkage**, unique `HAL_`-prefixed names, and
`__attribute__((used))`; struct definitions to `HAL/Include`; the units added
to the base `build_src_filter` so both targets compile them. The P2
implementations consume them unchanged. The emulator reads the table *values*
from `libfirmware.a` itself (symbol + DWARF layout over the archive's data
sections — the linker never extracts data-only archive members into the
process image, so the archive is the readable source of truth), with a
build-time check that the table symbols are present in the archive. Side effect: the
emulator's *default* pacing comes from the firmware's own table instead of an
independent guess — `MAD_SIM_BAUD` remains as an explicit test override (the
low-baud session-regression test and instant-TX playground mode depend on
overriding the firmware's 2 Mbaud).
*Gate:* both P2 and native targets build; SIL boots and the force path runs;
CI table-presence check green.

**Phase 1 — `embsim-board` + DS2Addon pilot**
Netlist parser (version-gated), `Component` trait, single-writer net engine
with Thevenin drive resolution, cluster MNA v1, stream routing, part registry;
minimal two-node system: P2 component + DS2Addon board + bench harness.
*Gate:* the force path works as today (happy-path Playwright equivalence),
**and** three bench-bug scenarios reproduce as SIL regression tests:
floating-`~RESET` (via `pin_detach` on the pull-up once the board rev adds R10,
or stock netlist for pre-R10 boards), AVDD-unstrapped (harness without the
power connect), and crossed TX/RX (swapped harness fixture).

**Phase 2 — net semantics hardening + peripheral ownership**
Power-domain volts everywhere, contention/ambiguous-level diagnostics
completeness, jumper/DNP scenario overrides, fault algebra
(`pin_detach`/`pin_short`/`net_stuck`/`value_override`/`stream_drop`); embsim
peripherals move from process globals into the P2 component instance
(CONTRACT.md revision upstream).

**Phase 3 — EdgeBoard + machine harness**
Hierarchical-sheet netlist ingestion, the ~17-entry EdgeBoard registry (mostly
stubs), machine harness file; `wiring.rs` reduced to system description + plant
models. CI regenerates netlists from `Hardware/` (committed, diff-checked) so
simulation cannot drift from the schematics.

## Testing strategy

- **Engine unit tests** (upstream, embsim): netlist parsing fixtures per KiCad
  major, net-state truth tables including impedance-escalation boundaries, MNA
  hand-checks (bridge, dividers, source-free singular clusters), stream-routing
  cases.
- **Scenario regression tests** (MaD): each real bring-up bug becomes a named
  scenario asserting the specific engine finding and the model-level failure
  signature (silent ADC, POR-held chip, `StreamMismatch`).
- **Equivalence gate** (migration safety): phase 1 must keep force-path
  behavior equivalent to the current hand-wired path for the happy-path
  Playwright suite.

## Upstream split (embsim is a standalone repo)

| Lands upstream (embsim) | Lands in MaD |
|---|---|
| `embsim-board` crate: netlist parser, `Component` trait, net engine, cluster solver, stream routing, registry + fault-algebra mechanisms | Part registry *entries* (ADS122U04 → model, EdgeBoard actives/stubs) |
| Auto-classification of standard part classes | Board netlist exports (`Hardware/` → committed artifacts) |
| MCU-as-component pattern + CONTRACT.md revision | Harness files (bench, machine, broken-fixture variants) |
| Peripheral de-globalization | Plant models + system description (`wiring.rs` successor) |
| SymbolResolver value-read path in memory-inspect | HAL/Config data-only TUs (Phase 0, firmware) |

Per repo policy: engine changes are committed and pushed upstream first (embsim
CI gates), then MaD bumps the submodule pin.

## Decisions (were open questions)

1. **Netlist artifacts: regenerate in CI + diff-check against committed
   exports** for boards authored in `Hardware/` — schematic changes appear as
   reviewable netlist diffs in PRs. Vendor netlists (P2 Edge Module) are
   one-time committed artifacts pinned to a module revision.
2. **Fault injection is test-only** — no trace-viewer surface initially.
3. *(still open)* Bench-rig boards (P2-EVAL): trivial board definition vs raw
   MCU-pin harness endpoints — the design allows both; pick when phase 1 lands.
4. **EdgeBoard actives get real behavioral models only where they add
   bug-catching value at negligible runtime cost**; the default is a gated-wire
   stub. Latency rule of thumb: nothing on a net-resolution path may block or
   add per-event work beyond O(cluster) — a model that needs its own thread or
   timers must justify itself with a concrete failure class it catches.
5. **The machine uses the plain P2-EC module.** Consequences: the module is a
   board of its own from its vendor netlist (embsim's `p2-ec`), every finger
   carries a net, and the carrier's IC2 (P52–P55) and J24 (P40–P47) reach the
   chip; a P2-EC32MB in the same socket would leave them unconnected (see "The
   P2 Edge Module gap").
