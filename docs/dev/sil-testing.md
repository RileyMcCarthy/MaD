# SIL testing

The [SIL emulator](../how-it-works/sil-emulator.md) executes the **Propeller 2
image** on the instruction-set simulator, with the machine's pins on nets, so
you can test the whole stack — firmware, protocol, app — without hardware. All
`make` commands run from `SIL/`.

## Build the emulator

```bash
cd SIL
git submodule update --init --recursive   # first time: embsim + ProtoEmb submodules
make emulator     # Rust protocol types, then cargo build
make p2image      # the MaD image the ISS executes
```

`make emulator` generates the Rust codec into `Protocol/rust/src/generated`
(`make protocol`) and then `cargo build`. The image is a runtime input, built
by `make p2image` (`pio run -e MaD -e MaD_debug`): the production image,
the same one the hardware runs, and the debug build, for the cases that read
the firmware's log on `P62`. The `playground*`, `e2e*` and `check` targets build it and
lay out the module's
flash and card (`make flash-image sd-image`), and the embsim tool builds
`mad-runner`. SERVO-stall (`e2e-stall`) runs on `mad-hard-stop-cosim.toml`
(MaD #298).

| Target | What it does |
|---|---|
| `make p2image` | Build the P2 images the ISS executes: `MaD`, the one the project files' flash holds, and `MaD_debug`, for the cases that read the `P62` log |
| `make protocol` | Regenerate the Rust protocol types for SIL |
| `make emulator` | Protocol + the Rust workspace |
| `make playground` | `mad-playground.toml` under `embsim run`: the machine's project, MaD Control in a **Chrome window on the board's clock**, the app served by its dev server on 5174 (started for you). For a person. |
| `make playground-iss` | The same target, under the name it had beside the native playground. |
| `make playground-rom` | `mad-serial-boot-playground.toml`: the ROM's serial boot on `J1` (USB `0403:6015`), the app's flasher in a Chrome window on the board's clock. The flasher writes the flash, as FW-ISS does; a RAM load's reply is garbled until MaD #295 is fixed. |
| `make playground-pty` | `mad.toml` under `embsim run`, its host a PTY at `/tmp/tty.iss`, for a serial console. No browser belongs behind it (below). |
| `make e2e-emulator` | The machine's project with the host's Chrome on the control port `J4`, `mad-cosim.toml`, under `embsim run`: a **headless** Chrome on the board's clock, DevTools on 9222, nothing open, until Ctrl-C; attach the e2e suite to it |
| `make e2e` | The dev server, `e2e-emulator`'s board and the suite against it, then everything stopped (`SCENARIOS=…` selects) |
| `make e2e-rom` | FW-ISS: the app's flasher in a headless Chrome on the board's clock, against the ISS booting the mask ROM on the project's serial boot (`mad-serial-boot-cosim.toml`) |
| `make e2e-bundle` | BUNDLE-live on `e2e-emulator`'s board: the app as it ships (built as `pages.yml` builds it, served by `vite preview`): connect, samples, machine state, unplug, and replug with the app reconnecting by itself |
| `make e2e-motion` | The scenarios that move the carriage (`node e2e/run-all.mjs --list --moves`), on `mad-cosim.toml` (`SCENARIOS=…` narrows the set; `MOTION_SHARD=K/N` runs every N-th of it from the K-th); SERVO-stall is skipped there, since nothing stops that board's carriage |
| `make e2e-stall` | SERVO-stall on `mad-hard-stop-cosim.toml`, `mad-cosim.toml` with a hard stop 3 mm above the carriage's start (MaD #298): a jog into the stop latches the stall, Live clears it and re-enables motion, and a jog takes the carriage off the stop |
| `make flash-image` | `build/flash.bin`: stage-1 and the `MaD` image, the module's boot flash |
| `make sd-image` | `build/sd.img`: a 32 MiB FAT16 card mirroring `./sd` |
| `make check` | `embsim check` on the eight project files (`mad*.toml`), after `flash-image` and `sd-image` |
| `make test` | Build the image + protocol, then `cargo test` (includes `mad-catalog`'s PTY round trip on `mad.toml` — no Chrome) |
| `make clean` | Remove build artifacts and `cargo clean` |

## The machine's project files

`SIL/mad.toml` is the machine as an embsim project: the Edge carrier as
built, the P2-EC module in its socket with the ISS as its
processor (`mad-p2iss`), the module's flash and card, the DS2 add-on and the machine on
the carrier's connectors (embsim `MIGRATING-MAD.md` §1 and §4). The module's
flash holds the production build (`pio run -e MaD`), whose MAIN channel is
on `P53`/`P55` at 2,000,000 baud (`HW_pins.h`, `HAL_serial_config.c`). The
flash-boot files put the host on the carrier's **control port `J4`**, through
`IC2` to `P53`/`P55`, USB `0403:6001`, as the app
connects on the machine. The serial-boot files put it on the **debug header
`J1`** (`P62`, `P63` and `GND`; `RESn`, `J1.3`, unwired), where the machine's
Prop Plug sits, USB `0403:6015`, because the app flashes over `J1`
(`Software/Control/docs/FLASHING.md`); `P62` also carries the debug build's
log ([board design](sil-board-simulation-design.md#the-p2-edge-module-gap)).

| File | The module boots | The host |
|---|---|---|
| `mad.toml` | the firmware, off the flash | `host-serial` on `J4` |
| `mad-cosim.toml` | the same | `chrome-cdp` on `J4`, USB `0403:6001` |
| `mad-serial-boot.toml` | the ROM's serial boot, the flash erased | `host-serial` on `J1` |
| `mad-serial-boot-cosim.toml` | the same | `chrome-cdp` on `J1`, USB `0403:6015` |
| `mad-playground.toml` | `mad-cosim.toml` | its Chrome headed, a window on the app |
| `mad-hard-stop-cosim.toml` | `mad-cosim.toml` with a hard stop on the carriage, 3 mm above its start (the machine's `hard_stop_mm`) | `chrome-cdp` on `J4` |
| `mad-serial-boot-playground.toml` | `mad-serial-boot-cosim.toml` | its Chrome headed, a window on the app's Firmware page |
| `mad-reflash-cosim.toml` | `mad-cosim.toml`'s flash boot, `S301`'s `P59` pulls open so the ROM listens 100 ms after a reset | `chrome-cdp` on `J1`, USB `0403:6015`, DTR inverted into a Prop Plug reset stage on `J1.3` (`make e2e-reflash`: FW1, COMPAT-reflash) |

The reflash board's host is on `J1`, the programming port, because that is
where the app flashes; the firmware it writes answers on `J4`, which that
board's one Chrome port does not reach. FW1 and COMPAT-reflash therefore
end with the flash written and the new firmware's boot line,
`Starting MaD Board <version>`, in the board's log on `P62`; so that board
boots the debug build (`MaD_debug`) and FW1 flashes one, since the production
image prints nothing there
(`E2E_BOARD_LOG`, exported by `SIL/scripts/board-route.sh`); the app opens
nothing after the flash, having held no control port. Reconnecting to the
new firmware on that board waits on embsim's `chrome-cdp` carrying two
ports, so a board can have the host on `J1` and `J4`.

Every file takes the machine's boards as built, never a drawing in progress:
`mad_edge.net` is the Edge carrier PCBA of the 2023 fab with the owner's
rework of `IC14`'s ground, exported from `Hardware/EdgeBoard/KiCad` as it
stood before the v0.3 revision (its header says how), and the module in
its socket is the one fitted, a plain P2-EC (embsim's `p2-ec`), which
brings `P53`/`P55` to its fingers. `IC14`, the isolator between the
processor and the servo drive, has its drive-side ground pins 9 and 15 on
`EN_GND` (MaD #299), so the carriage moves. `U25` is the AM26LV32IDR,
`IC14` the ISO6741DWR, and `IC2`'s side on `J4` runs from `J4.1`, the
adapter's 5 V. `U25`'s enables are `J20`'s `Z` pair, which `JP4` ties on;
every file closes it. The
hard-stop file is word for word `mad-cosim.toml` but the machine's
`hard_stop_mm = 3.0`; `tests/projects.rs` holds it to that.
Every file takes `JP1`, the enable jumper, on its default pads 1–2, which put `IC14`'s TTL
output `OUTC` on the drive's enable `SC_ENA`. The firmware drives the enable
pin `P6` active high from the servo loop: low from start-up and while motion
is disabled, high while it is enabled, and the drive's enable is energized =
enabled (ENA high enables), so the drive follows the firmware's motion
enable. Which pads the machine's carrier has closed is not
confirmed.

```bash
cd SIL
make flash-image sd-image check    # the image, the flash and card laid out, all eight files checked
MAD_REQUIRE_P2_IMAGE=1 cargo test -p mad-catalog --test mad --test projects
```

`mad-catalog/tests/mad.rs` runs `mad.toml` stepped: the inputs at rest; the
firmware booted off the flash and answering the host over `J4` (its version
and the machine's state, framed by ProtoEmb's framing crate and decoded with
the generated Rust codec, then the machine reading unfaulted and taking the
host's request to enable motion); the encoder's pairs with the chip held
in reset (`P5` following the drive's ready line); and the
firmware jogging the carriage
0.5 mm forward and 0.25 mm back, each to rest within its 8-count
In-Position Window, the drive enabled and `P5` reading the drive's ready line.
A case can boot on a machine profile of its own (`card_with_profile`): the
load cell's overload, Restricted Velocity and a profile without an encoder
scale are tested that way, the last being one the firmware would refuse to
save.
`tests/pty_protocol.rs` runs `mad.toml` live, the command `embsim run
mad.toml --pty PATH` hands `mad-runner` run in its own process, and reads the
firmware's version on the PTY before the run's 2 s of board time end.
`tests/projects.rs` holds the eight files to one another. The same images
(`make p2image`) run where a run needs the firmware's MAIN channel on the bare
chip's `P53`/`P55` (the production image) or its log on `P62` (the debug
build, named by each case that reads it): the `p2core` and `p2iss` suites,
and `mad-catalog/tests/boot.rs`.

## The board route: the app in Chrome on the board's clock

There is **one** configuration a browser belongs in: the P2 image on the ISS,
with MaD Control in the host's Chrome held to the board's clock by embsim's
`chrome-cdp` node (embsim `PROJECTS.md` §5). One board carries it:

- **The machine's project**, under `embsim run`: the e2e on `mad-cosim.toml`
  (`make e2e-emulator`, embsim `MIGRATING-MAD.md` step 10), the carrier and
  the module as built, the firmware booted off the module's flash,
  and the node on the carrier's control port `J4`; the scenarios that move
  the carriage on the same file (`make e2e-motion`); SERVO-stall on
  `mad-hard-stop-cosim.toml`, that file with a hard stop on its carriage
  (`make e2e-stall`, MaD #298); FW-ISS on the ROM's serial boot,
  `mad-serial-boot-cosim.toml` (`make e2e-rom`); and the playgrounds on
  headed copies, `mad-playground.toml` and `mad-serial-boot-playground.toml`
  (step 11).

- **Time.** Every page and dedicated worker in that Chrome lives the board's
  time, a 1 ms quantum at a time over DevTools
  (`Emulation.setVirtualTimePolicy`). JavaScript runs in no virtual time;
  timers, `Date.now()`, `performance.now()` and the protocol core's clock
  advance only when the board's does. So the app's 2 s response timeout is
  2 s of the **board's** time, however slowly the ISS runs on the host.
- **Serial.** Every page's `navigator.serial` is the node's shim, whose one
  port is the board's protocol line, 2,000,000 baud 8N1, granted to every
  origin: on the flash-boot project files the control port `J4` (through
  `IC2` to `P53`/`P55`), USB `0403:6001`; on the serial-boot files and the
  reflash file `J1` (`P63`/`P62`), USB `0403:6015`, an FTDI FT231X, the chip
  in the Prop Plug. It follows Chrome's rules: a `close()` refused while a stream
  is locked, `NetworkError` on an unplug, a new `SerialPort` and `connect` on
  a replug. DTR is the line's one modem pin: `open()` asserts it and
  `setSignals()` moves it, and only the reflash file wires it, through the
  Prop Plug's reset stage onto `J1.3`, so there it resets the P2. RTS and a
  break reach nothing.
- **The host's pins.** On the project, the file's wires: on the flash-boot
  files to `J4`'s receive and transmit lines (through `IC2` to `P53`/`P55`)
  and its ground, `HOST.VIO` and `J4.1` on the adapter's 5 V; on the
  serial-boot files and the reflash file `HOST.TX` to `EDGE.J1.2` (`P63`),
  `EDGE.J1.1` (`P62`) to `HOST.RX`, `HOST.GND` on `J1.4`, `HOST.VIO` on the
  adapter's 3.3 V.
- **What it costs.** The ISS runs at a few percent of real time, so a second
  of the board's time is tens of seconds of the host's. On the project
  (measured, Apple M2, 2026-10-21): each board first boots the firmware off
  the module's flash, about 1.3 s of board time in about 24 s of host time,
  and `board-route.sh` starts a scenario once the firmware's boot line is
  out (a hint for pacing: the scenario's connect is the check, below); the
  board then ran at about 0.1x with the app attached, and at a few
  hundredths of that while the firmware works its card (G1, 3.1 s of board
  time in 184 s). The 23 scenarios the project runs (14 on a board, and 9
  that need none: A1 and FW1–3, FW5–9) took 753 s, boards included, and
  BUNDLE-live on the bundle 36 s; the per-PR ten 512 s. The node adds about
  half a millisecond of host time per 1 ms slice.
- **What it does not test.** Chrome's own Web Serial and the OS's serial
  driver are not in the byte path; animation frames, `ResizeObserver` and
  `IntersectionObserver` barely run on virtual time, so the live charts
  redraw only now and then.
- **What the project cannot do.** Nothing stops the project's carriage, so
  the suite skips SERVO-stall on it, saying why (`e2e/run-all.mjs`,
  `PROJECT_CANNOT`, listed by `--list --cannot`), and `make e2e-stall` runs
  it on `mad-hard-stop-cosim.toml`, that file with a hard stop 3 mm above
  the carriage's start, where the suite skips the other scenarios that move
  the carriage (MaD #298). `E2E_PROJECT_CANNOT=run` runs it anyway, for a
  change that may lift the reason. The scenarios that move the carriage run
  on `mad-cosim.toml`: `make e2e-motion` (the set from
  `node e2e/run-all.mjs --list --moves`; `--list --no-moves` lists the
  rest), per PR G2+G3+H2+I and nightly the whole set.

### Playground

```bash
cd SIL
make playground
```

`mad-playground.toml` runs under `embsim run`: a headed copy of
`mad-cosim.toml`, the carriage moving. Its Chrome opens a window on the app at the
file's url, the dev server on 5174 (connect on the Connect screen: the port
is granted). The board's log follows in the terminal, and the run prints
where Chrome's DevTools are. Ctrl-C stops the board, Chrome and the dev
server it started. `make playground-rom` does the same on
`mad-serial-boot-playground.toml`, the window on the app's Firmware page:
the app's flasher writes the module's flash through the ROM, as FW-ISS does
on the headless copy. A RAM load's reply is garbled there until MaD #295 is
fixed.

### Running the e2e suite

```bash
cd SIL
make e2e                                   # the whole suite, then everything stopped
make e2e SCENARIOS=B1+C1,F7                # a subset
make e2e BOARD_PER_SCENARIO=1              # a fresh board for each scenario (as CI runs)
```

or by hand, in three terminals:

```bash
make e2e-emulator                          # wait for "… reached … DevTools at http://127.0.0.1:9222"
cd ../Software/Control && npm run dev
CDP_URL=http://127.0.0.1:9222 npm run e2e  # or SCENARIOS=… as well
```

`make e2e` serves the app with the dev server (on `APP_PORT`, 5174, unless
this checkout's dev server already answers there, which it then uses; a
server another checkout started there is refused, by the working directory
`lsof` reports for it), and `make e2e-bundle` with the production bundle
(`vite preview`); BUNDLE-live runs only on the bundle. The dev server stays
the suite's server because a failure report carries the app's log
(`__madLog`), which a dev build exposes without an opt-in
(`src/diagnostics/log.ts`). The M13 scenarios (`make e2e-motion`) also read
the live stream through `__madLive`, which only a dev build has
(`src/store/liveBuffer.ts`).

A scenario's connect is done only once the firmware has answered: samples
arriving and the opening handshake's firmware version in the status bar,
waited for in page time (`e2e/fixtures.mjs`, `connectToSil`). The status
dot turns connected as soon as the port opens, before anything is heard from
the board, so the connect is what makes a silent firmware fail every
scenario. On the project `board-route.sh` also waits for the firmware's boot
line before starting a scenario, as pacing only: a page that connected
while the module was in its ROM and stage-1 would spend its first opening
read on a board that cannot answer it, the others queued behind it (2252 ms
of board time until the response timeout, measured on a silent board).

Wait for the run's **"reached"** line before attaching: a page made before the
node holds Chrome is not on the board's clock. The suite makes a fresh browser
context per scenario, and its page at about:blank, then navigates it: Chrome
holds a page made that way from birth, and the node stops the run on a page
made with a URL.

Every budget in the suite is board time: a locator's `waitFor({ timeout })`,
`waitPageTime()` (in place of `waitForTimeout`) and `pageClock()` (in place of
`Date.now()` deadlines) all count the page's clock, which is the board's.
Nothing asserts on host time; each scenario prints its host and board time.
Clicks go through `press()`: Playwright's "stable" check waits on animation
frames, which barely run on virtual time, so `press()` checks the element is
visible, enabled and what `elementFromPoint` finds at its centre, then forces
the click. The link-drop scenarios (B5-reconnect, M11-idle-drop,
M11-mid-test-drop) pull the node's cable (`__embsim.link('unplug')`) and put it
back.
SERVO-stall runs on `mad-hard-stop-cosim.toml` (`make e2e-stall`; MaD
#298), whose machine has a hard stop 3 mm above the carriage's start (the
`mad-machine` kind's `hard_stop_mm`, `SIL/mad-catalog/src/machine.rs`, "The
hard stop"): the drive counts every step it is sent while the carriage,
and the encoder on its side of the drive, stay on the stop, and the travel
the stop refuses is lost, so a jog back leaves the stop at once. The scenario jogs
5 mm into the stop, waits for `Fault: SERVO_STALL`, clears it, re-enables
motion, watches 2 s with no move commanded, then jogs 2 mm off the stop.
It reads the stop from the file `E2E_PROJECT` names, and fails at once on a
board whose machine has none.

**In CI:** `control-e2e-board` gates a subset per PR on the project
(`make check`, then `make e2e`, one board per scenario, on the runner's
Chrome; `ci.yml`), then BUNDLE-live on the built bundle, then G2+G3+H2+I on
the same file (`make e2e-motion`), then SERVO-stall on that file with a
hard stop (`make e2e-stall`, `mad-hard-stop-cosim.toml`). The nightly
(`e2e-nightly.yml`) runs the suite but the scenarios that move the carriage
(`--list --no-moves`) the same way after the node's Chrome canary, and
FW-ISS on the project's serial boot (`make e2e-rom`,
`mad-serial-boot-cosim.toml`); beside it three jobs run the scenarios that
move the carriage on `mad-cosim.toml`, a third each (`make e2e-motion
MOTION_SHARD=K/3`).
`control-e2e-boardless` gates the scenarios that need no board (A1 and the
firmware-flash `FW*` ones, a host Chrome against in-page fakes).

!!! note "One scenario, one board"
    A fetch that holds a virtual-time budget for 2 s is granted that budget
    again under `advance`. A grant that still does not end stops the run after
    `stuck_after`. `make e2e BOARD_PER_SCENARIO=1` gives each scenario a fresh
    board, as CI does, so that stop costs one scenario.

## A browser on the host's clock is not a SIL configuration

!!! warning "The ISS behind a PTY or the WS bridge measures the host"
    The browser cannot open a PTY. A WS↔PTY bridge relays one to a faked Web
    Serial port; the one this repo carried defaulted to `/tmp/tty.rpi`, the
    native firmware library's path, which no target serves any more, and has
    been removed. `make playground-pty` is on `/tmp/tty.iss`, and nothing in
    the repo puts a browser behind it. Pairing the ISS with such a bridge hands
    the board's bytes to a browser running at host speed, and the ISS
    interprets far slower than real time, so every wait the app makes measures
    the host rather than the machine. A WebSocket-to-serial bridge remains for
    real hardware (`tools/hw-ws-bridge.mjs`, `e2e/hw-read-save-config.mjs`), which runs in
    real time.

`mad-catalog` has a Chrome-free PTY round trip (`tests/pty_protocol.rs`):
`mad.toml` run live, a `firmware_version` READ on the PTY from the run's
start and again until answered, and a DATA frame back before the run's 2 s
of board time end. It runs as part of `make test` / `sil-rust` and does not
use `/tmp/tty.rpi`. It runs the command `embsim run mad.toml --pty PATH`
hands `mad-runner` in its own process (`embsim_cli::run`, over the same
kinds), on a copy of `mad.toml` beside images it lays out itself, so `cargo
test` needs neither the `embsim` binary nor `make flash-image sd-image`. The
hand-over from `embsim` to `mad-runner` and the checked-in file with the
`make` images are exercised by `make check` and `make e2e`.

!!! note "SIL is single-instance"
    There is exactly [one emulator per process](../how-it-works/sil-emulator.md#one-emulator-per-process),
    so scenarios run serially against one emulator (the moral equivalent of
    `workers: 1`), and only one board runs on a machine at a time: stop a
    playground before `make e2e`. The project fixes its Chrome's DevTools
    port, 9222, and `board-route.sh` refuses to start a board while
    something already answers there.

The test harness and its parity criteria are documented in
[TEST_PLAN.md](https://github.com/RileyMcCarthy/MaD/blob/main/Software/Control/docs/TEST_PLAN.md).

## Capturing screenshots

The documentation screenshots are produced the same way — see
[Running the app → Regenerating screenshots](running-the-app.md#regenerating-documentation-screenshots).

## Firmware unit tests

Separate from SIL, the firmware has Unity unit tests:

```bash
cd Firmware/MaDCore && pio test -e native_test
```
