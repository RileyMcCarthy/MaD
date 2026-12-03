# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

MaD is a low-cost open-source uniaxial tensile testing machine. The monorepo has these main parts:

- **Firmware** (`Firmware/MaDCore/`) — Embedded C for the Parallax Propeller 2
- **Software** (`Software/Control/`) — the **shipped, deployed** control app: a frontend-only browser PWA (React + Vite, Web Serial + WebAssembly).
- **SIL** (`SIL/`) — Software-in-the-loop: a Rust workspace (`models`, `p2core`, `p2iss`, `mad-catalog`, `mad-runner`, and the out-of-tree `protocol` crate at `Protocol/rust/`). The reusable emulator framework at `SIL/embsim/` is a **git submodule** → [RileyMcCarthy/embsim](https://github.com/RileyMcCarthy/embsim).
- **Protocol** (`Protocol/`) — YAML schema (`MaDProtocol.yaml`) → generated C / TypeScript / Rust. The toolchain at `Protocol/ProtoEmb/` is a **git submodule** → [RileyMcCarthy/protoemb](https://github.com/RileyMcCarthy/protoemb). The shipped app runs the protocol logic as **WebAssembly** (compiled from `Protocol/ProtoEmb/runtime`).
- **Vibes** (`Vibes/`) — the behaviour ledger that reports what each PR's tests claim. A **git submodule** → [RileyMcCarthy/vibes](https://github.com/RileyMcCarthy/vibes). MaD keeps its own `behaviours.jsonl` and the `vibes.suite.json` files; tool changes land upstream first.
- **Hardware** (`Hardware/`) — KiCad PCB designs, and the printed frame (`Hardware/Gantry/`): a parametric build123d model with its tests, print files and buy list (see its README; `tools/release.py` builds the STL/STEP files and Bambu Studio projects)

Submodules must be initialized before building: `git submodule update --init --recursive` (or clone with `--recurse-submodules`).

## Coding Guidelines

Per-language coding standards (grounded in this codebase, with the exact lint/check rules) live in [`docs/coding-guidelines/`](docs/coding-guidelines/README.md). Read the guide for whatever you're touching before writing code:

- [C / Firmware](docs/coding-guidelines/c-firmware.md) — naming, template/banner layout, MISRA C:2023 + CERT idioms, HAL locking discipline
- [TypeScript / React](.github/instructions/typescript.instructions.md) — there is no standalone guide; these are the review notes for `Software/Control/src` (what `tsc` and ESLint can't decide). The gate is `npm run verify`.
- [Rust / SIL](docs/coding-guidelines/rust.md) — workspace layout, where `unsafe` is allowed (the OS edge only — the emulator runs the P2 image, no HAL trampolines), error handling
- [Python (build hooks + ProtoEmb generator)](docs/coding-guidelines/python.md) — the PlatformIO SCons hooks, and the conventions shared with the ProtoEmb generator (`generate.py`, Jinja2 templates)
- [Protocol YAML](docs/coding-guidelines/protocol-yaml.md) — `MaDProtocol.yaml` authoring + the regenerate-all-three-targets workflow
- [Vibes behaviours](docs/coding-guidelines/vibes-behaviours.md) — annotating tests so they publish claims to `behaviours.jsonl`: wording, stable ids, per-language bindings

## Build & Development Commands

### Firmware (from `Firmware/MaDCore/`)
```bash
pio run -e MaD                  # The production build (what ships and what the bench runs): no debug output, nothing on J1
pio run -e MaD_debug            # The same firmware with the DEBUG_* log on J1 (P62) at 230400 (MAD_DEBUG_LOG)
pio run -e MaD -t upload        # Upload to board (over J1, the programming port)
pio test -e native_test         # Run Unity unit tests (native_test_noasan on macOS)
pio check -e MaD --fail-on-defect=medium --fail-on-defect=high  # MISRA/cppcheck (low disabled)
```

### Software (from `Software/Control/`) — the shipped app
```bash
npm install            # First-time setup
npm run build:wasm     # Compile the Rust protocol core → src/wasm/ (needs wasm-pack + wasm32-unknown-unknown)
npm run generate:proto # Generate the TS codec → src/protocol/generated/ from the YAML schema
npm run dev            # Dev server on http://localhost:5174
npm run app            # Dev server + open your real browser (real Web Serial → hardware)
npm run build          # Typecheck + production PWA bundle → dist/
npm run lint           # ESLint (flat config)
npm test               # Vitest unit tests (codec + domain + diagnostics)
npm run verify         # tsc + eslint + tests + build — the offline CI gate
npm run e2e            # node e2e/run-all.mjs — drives the SIL emulator (fakes live in e2e/, never src/)
```

### SIL Testing (from `SIL/`)
```bash
make p2image      # the P2 images, MaD (the project files' flash, most ISS cases) and MaD_debug (the cases that read the P62 log)
make protocol     # Regenerate the Rust codec into ../Protocol/rust/src/generated
make emulator     # protocol, then cargo build workspace
make test         # emulator + the image, then `cargo test`
make playground   # mad-playground.toml (mad-cosim.toml, headed) under embsim run: MaD Control in a Chrome window on the board's clock
make check        # flash + card images, then `embsim check` on the eight project files (mad*.toml)
make e2e          # the e2e suite on the machine's project, mad-cosim.toml, headless (SCENARIOS=… selects); e2e-emulator for the board alone
make e2e-motion   # the scenarios that move the carriage (run-all.mjs --list --moves), on mad-cosim.toml; MOTION_SHARD=K/N splits
make e2e-rom      # FW-ISS: the app's flasher against the mask ROM, on mad-serial-boot-cosim.toml (the ROM's serial boot)
make e2e-stall    # SERVO-stall on mad-hard-stop-cosim.toml: mad-cosim.toml with a hard stop on the carriage (MaD #298)
make e2e-compat   # the firmware-compat scenarios on firmware the app can't drive: firmware-v0.14 as released, and this tree one protocol_version ahead
make e2e-reflash   # FW1 and COMPAT-reflash: the app flashing the firmware for real, DTR resetting the chip, on mad-reflash-cosim.toml (MaD #134)
make playground-pty  # mad.toml under embsim run, its host a PTY at /tmp/tty.iss, for a serial console (no browser behind it)
make clean        # Remove build artifacts
```

### Protocol Code Generation
```bash
# From repo root:
python3 ./Protocol/ProtoEmb/core/generate.py --schema ./Protocol/MaDProtocol.yaml --target c  --output ./Firmware/MaDCore/src/Generated --templates ./Protocol/ProtoEmb/core/templates
python3 ./Protocol/ProtoEmb/core/generate.py --schema ./Protocol/MaDProtocol.yaml --target ts --output ./Software/Control/src/protocol/generated --templates ./Protocol/ProtoEmb/core/templates
python3 ./Protocol/ProtoEmb/core/generate.py --schema ./Protocol/MaDProtocol.yaml --target rs --output ./Protocol/rust/src/generated --templates ./Protocol/ProtoEmb/core/templates
# The shipped app regenerates its TS target via `npm run generate:proto`; the firmware regenerates its C target via the `platformio.ini` pre-hook (`extra_scripts/generate_protocol.py`).
```

## Architecture

### Firmware Layered Architecture (strict — each layer only calls the layer below)
```
APP/      — Application logic, state machines (control, motion, monitor, notifications)
DEV/      — Device drivers (servo, force gauge, cog manager, NVRAM, watchdog)
IO/       — Protocols & peripheral drivers (serial protocol, G-code, ADS122U04)
Library/  — Small shared utilities (e.g. timer, static queue) — no upward deps
HAL/      — Hardware abstraction — `HAL/P2/` on device; headers in `HAL/Include/`
Generated/— Code-generated protocol encode/decode (from YAML — do not hand-edit)
```

Configuration lives in `Config/` subfolders (e.g. `DEV/Config/dev_cogManager_config.h`).

### Machine State Machine
```
DISABLED → RESTRICTED → MANUAL
               │           │
               └─────────→ TEST
```
All motion is gated through `app_control_motionEnabled()`. States, faults, and restrictions are defined in `APP/app_control.h`.

### Propeller 2 Multi-Core (COGs)
The P2 has 8 cores. `dev_cogManager` allocates tasks across cores with watchdog integration. Channels are defined in `DEV/Config/dev_cogManager_config.h` using `DEV_COGMANAGER_CHANNEL_CREATE_INIT/RUN` macros.

### Software (Control) Architecture
Frontend-only browser PWA — the browser talks straight to the Propeller 2 over the **Web Serial API**; protocol logic runs as **WebAssembly** compiled from the same Rust core (`Protocol/ProtoEmb/runtime`) used by the firmware tooling and SIL.

- **Web Worker** (`src/device/DeviceSession.worker.ts`): owns the serial read loop and all protocol work so the ~100 Hz sample stream never blocks rendering. Reads `port.readable` → `wasm.feed_bytes()`; `wasm.poll()` → decode → events → store; `wasm.take_outgoing()` → `port.writable`. The port is opened on the main thread (user gesture required) and its streams are transferred to the worker.
- **Main-thread client** (`src/device/session.ts`) ↔ worker via **Comlink**.
- **State**: **Zustand** store (`src/store/`) + an out-of-React `liveBuffer`; uPlot live charts in `src/ui/`.
- **Pure logic** (`src/domain/`): G-code build/transform, sample→CSV, proto↔display mapping.
- **Persistence** (`src/storage/`): `DataStore` over the **File System Access API**.
- **Protocol**: generated TS codec in `src/protocol/generated/`; `wasm-pack` output in `src/wasm/`.
- **Purity rule**: `src/` uses only Web Serial + File System Access. Test-only fakes (SIL serial, OPFS) live in `e2e/`, **never** in `src/`.
- **Chromium-only**: Web Serial + File System Access are Chrome/Edge desktop only.


### SIL Emulator Architecture
Rust **Cargo workspace** under `SIL/` (see `SIL/Cargo.toml`; members are the MaD-side crates — `mad-catalog`, `mad-runner`, `models`, `p2core`, `p2iss`, and `protocol` (an out-of-tree member living at `Protocol/rust/`, next to its schema). The `embsim/*` crates below live in the `SIL/embsim` submodule, which is its own workspace, and are consumed as path deps):

- **The project files** (`SIL/mad.toml`, `mad-cosim.toml`, `mad-hard-stop-cosim.toml` (`mad-cosim.toml` plus a hard stop, for SERVO-stall), `mad-serial-boot.toml`, `mad-serial-boot-cosim.toml`, `mad-reflash-cosim.toml` (`mad-cosim.toml` with the host on `J1` and the Prop Plug's reset on `J1.3`, for FW1 and COMPAT-reflash, `make e2e-reflash`), and the playgrounds `mad-playground.toml`, `mad-serial-boot-playground.toml`) — the machine as embsim projects: the Edge carrier PCBA as built (the 2023 fab with its `IC14` ground rework, `mad-catalog/netlists/mad_edge.net`; never a drawing in progress), the module fitted in its socket, a plain P2-EC (embsim's `p2-ec`), with the ISS as its core booting the firmware (pio env `MaD`; the reflash file the debug build `MaD_debug`, whose boot line on `J1` FW1 reads) off its flash, the DS2 add-on, the machine, and one host: on the control port `J4` (through the isolator `IC2` to P53/P55) in the flash-boot files, on the programming port, the debug header `J1`, in the serial-boot files and the reflash file. `embsim run` hands them to `mad-runner`; `mad-catalog/tests/projects.rs` holds them to one another. The e2e suite runs on `mad-cosim.toml` (the host's Chrome on the board's clock, `make e2e`); the scenarios that move the carriage run there too (`make e2e-motion`), since the built board's `IC14` drive side is grounded (MaD #299). FW-ISS runs on `mad-serial-boot-cosim.toml` (`make e2e-rom`). The playgrounds are headed copies of `mad-cosim.toml` and of the serial boot's.
- **`mad-catalog/`** — MaD's kinds (`mad-edge`, `mad-ds2`, `mad-p2iss`, `mad-machine`) and the project files' tests; **`mad-runner/`** — the embsim command over them.
- **`p2core/`** — the Propeller 2 instruction-set simulator (ISS); **`p2iss/`** — the ISS as an embsim component, in the P2 package the project files' module holds (`mad-p2iss`).
- **`embsim/cdp`** — `chrome-cdp`: the host's Chrome on a host's serial pins, metered over DevTools, its Web Serial a shim on the line.
- **`embsim/core`** — PTY, timing, shared plumbing.
- **`embsim/board`** — the board engine: nets, netlists, and the one interface between a part and the board (`PinDecl` with its role and thresholds, `Drive`, `Sense`).
- **`protocol`** (at `Protocol/rust/`, next to the schema) — **generated** Rust codec under `src/generated/` (do not hand-edit; `make protocol`). Imported by nothing; exists so the generated code + roundtrip tests stay compiled in `cargo test`.
- **`embsim/boards`** — the P2 Edge modules (the P2-EC the machine fits, and the P2-EC32MB) from their vendor netlists, and the P2 package a CPU core sits in.
- **`embsim/models`** — part and machine models (flash, SD card, ADS122U04, stepper, encoder, switches, rails).
- **`embsim/tools/*`** — trace viewer, memory inspect, UI shell helpers.

End-to-end coverage lives with the app it exercises: `Software/Control/e2e/` drives the shipped app against the project's board (`SIL/scripts/board-route.sh`).

### Communication Protocol
Firmware ↔ UI communicates over serial (2,000,000 baud on hardware) using the generated protocol from `Protocol/MaDProtocol.yaml`. Two ports, two roles: the protocol runs on the **control port**, P53 (RX) / P55 (TX) (the Edge carrier's J4 through isolator IC2; an FTDI adapter on a P2-EVAL bench), which never resets the chip. The Edge carrier takes a plain P2-EC module: the P2-EC32MB's PSRAM uses P40–P57. **J1** (P62/P63, the Prop Plug / P2-EVAL USB) is the **programming port** only — its adapter's DTR resets the P2. The production build (`MaD`) prints nothing there; the debug build (`MaD_debug`) carries its debug log on it. MaD Control connects on the control port and flashes on J1; it reboots the machine with the protocol's `reboot` command. Motion profiles become G-code (`G0`, `G1`, `G4`, `G28`, `G90`, `G91`, `G122`, `G123`) and are streamed line-by-line.

## Firmware Naming & File Conventions

Files are prefixed with their layer: `IO_SDCard.c`, `dev_servo.c`, `app_control.c`, `lib_timer.c`. Use `src/template.ch` / `src/template.cx` for new files — standard section layout (includes, constants, typedefs, APIs, etc.).

## CI/CD & Releases

Releases are triggered by pushing version tags. **MaD Control** version lives in
`Software/Control/package.json` — never tag `madcontrol-v*` by hand (and never
`webapp-v*`; that prefix is retired). The boards release as `boards-v*` (the earlier
`hardware-v*` releases keep their names); the printed frame as `frame-v*`:
```bash
Software/Control/scripts/release.sh patch --no-tag   # bump package.json, then PR
Software/Control/scripts/release.sh --publish        # tag origin/main as madcontrol-vX.Y.Z
git tag firmware-v1.0.0 && git push --tags   # Firmware release
git tag boards-v1.0.0 && git push --tags     # Boards release (Edge, DS2 Addon: KiBot files)
git tag frame-v1.0.0 && git push --tags      # Frame release (STL, STEP, Bambu projects, guide inputs, order files)
```

**Machine releases** (`machine-vX.Y`) are what a builder builds: `machine/machine.yml`
pins one release of each section, and the build guide on Pages (`/MaD/build/vX.Y/`,
every version kept; `/MaD/build/` opens the latest) is built from exactly those.
Release the sections first; then set `version` and the pins in `machine/machine.yml`,
check them, merge, and tag the merged commit:
```bash
python machine/release.py check                 # every pin is a published release; firmware and app speak one protocol
git tag machine-v1.0 origin/main && git push origin machine-v1.0   # after machine.yml (version: v1.0) is on main
```
The tag runs `release-machine` in `pages.yml` (check, build the guide, attach it, redeploy).
The frame release must carry `facts.json` and `guide.glb` (any `frame-v*` cut by
`gantry-prints.yml` does).

**Release order.** MaD Control drives only firmware on its own `protocol_version`
(the frozen `device_info` handshake). After a bump, release firmware before the
app: `release.sh --check`/`--publish` refuse until a firmware release speaks the
app's protocol. `Protocol/scripts/check_protocol_compat.py` (CI) fails a
wire-incompatible schema change made without a bump.

**Linking issues.** A PR that resolves a filed issue says `Fixes #N` in its
description (one line per issue), so merging it closes the issue. This includes
the in-app bug reports titled `[app] …`. A PR that only relates to an issue, or
was prompted by one without fixing it, says `Refs #N`. GitHub closes issues only
on a closing keyword (`Fixes` / `Closes` / `Resolves`), never on prose like
"prompted by #N". Before opening a PR, check for an open issue it resolves.

## Key Constraints

- **Firmware layer violations**: Do not include or call low-level MCU headers from APP/DEV/IO — go through HAL (and appropriate HW headers only where HAL already depends on them).
- **Thread safety**: the protocol runtime and its shared buffers are not casually thread-safe from multiple cogs — use the project locking patterns where applicable.
- **Locking rules**: `lib_staticQueue` (and Library data structures generally) are unsynchronized — the owning module wraps ops in its own HAL lock when its topology needs one (SPSC use is lock-free by contract). HAL locks are **not reentrant**, and a module must **never call another module's API while holding its own lock** (prevents both self-deadlock and cross-cog ABBA deadlocks).
- **Native vs P2**: `pio test -e native_test` is the host Unity suite. The SIL runs the `MaD` image on the ISS (off the project files' flash, and in the mad-catalog/p2core/p2iss suites), not a host-compiled firmware library. Pointer sizes still differ; a host unit test does not stand in for a P2 build.
- **SIL concurrency**: Treat the emulator as single-instance — don't run two emulator-backed suites at once.
- **G-code**: Profiles/tests that must signal completion to firmware should end appropriately (e.g. **`G122`** where the firmware contract requires it).
- **Generated code**: Do not hand-edit `Firmware/MaDCore/src/Generated/`, `Software/Control/src/protocol/generated/`, or `Protocol/rust/src/generated/` — change `Protocol/MaDProtocol.yaml` (or templates) and regenerate.
- **Submodules** (`SIL/embsim`, `Protocol/ProtoEmb`, `Vibes`): library changes land upstream ([embsim](https://github.com/RileyMcCarthy/embsim), [protoemb](https://github.com/RileyMcCarthy/protoemb), [vibes](https://github.com/RileyMcCarthy/vibes)) — commit + push there (their own CI gates them), then bump the pinned commit here in a MaD PR. Don't leave a MaD PR pointing at an unpushed submodule commit. `SIL/Cargo.toml` `exclude`s `embsim` (the submodule is its own Cargo workspace); its crates are consumed as path deps.
