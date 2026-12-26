# Control — Test Plan

Goal: a complete, automated test suite covering every scenario below, kept green.

The app source stays **pure** (Web Serial + File System Access only). All test-only
abstractions (SIL serial, OPFS data folder) live in the harness — never in `src/`.

> **Status:** offline `npm run verify`, the board-free e2e scenarios (A1 and the
> firmware-flash `FW*` ones, no emulator), and a subset of the board scenarios
> **gate CI** (`control-e2e-boardless` and `control-e2e-board` are in
> `ci-gate.needs`). The nightly runs the whole suite. The scenarios that touch the
> board run on one SIL configuration only: the P2 image on the ISS with the app in
> the host's Chrome, every page and worker held to the board's clock by embsim's
> `chrome-cdp`, on the machine's project (`SIL/mad-cosim.toml`, `cd SIL && make
> e2e`); the scenarios that move the carriage run on the same file (`cd SIL &&
> make e2e-motion`). Nothing stops that board's carriage, so the suite skips
> SERVO-stall there, saying why (`PROJECT_CANNOT`), and runs it on that file with
> a hard stop, `SIL/mad-hard-stop-cosim.toml` (`cd SIL && make e2e-stall`). Do not run the
> suite against the ISS on a PTY (`make playground-pty`'s `/tmp/tty.iss`) behind
> a bridge to a browser on the host's clock: that measures the host, not the
> machine.

---

## 1. Test layers

| Layer | Tool | Scope | Command |
|---|---|---|---|
| Rust unit | `cargo test` | protocol core (framing, queue, storage, client) | `cd Protocol/ProtoEmb/runtime && cargo test` |
| Project PTY round trip | `cargo test -p mad-catalog --test pty_protocol` | `SIL/mad.toml` run live on a PTY, one `firmware_version` round trip, no Chrome | `cd SIL && make test` |
| TS unit | `vitest` (`src/**/*.test.ts`) | domain, codec, device policy, storage, firmware loader, diagnostics | `npm test` |
| E2E smoke | Playwright | the IDs in `e2e/smoke-ids.txt` | `npm run e2e:smoke` |
| E2E full | Playwright | every scenario in `e2e/run-all.mjs` (parity + matrices M8–M11 + FW*) | `npm run e2e` |

`npm run verify` is the offline Control gate (tsc + eslint + vitest + coverage + production build). Coverage thresholds apply only to `src/firmware/**`.

WASM-pack browser tests remain a stretch (`wasm-pack test --headless --chrome`); native runtime tests run in `protoemb-ci`.

---

## 2. Unit coverage (vitest, `src/**/*.test.ts`)

Pure, no DOM/device needed. Current files cover:

- **Codec parity** — `src/protocol/codec.parity.test.ts`
- **G-code / profiles** — `gcode.test.ts`, `gcode.matrix.test.ts` (M2), `testProfile.test.ts`, `profileFiles.test.ts` (F3 `.sp` parse, F5 set replace)
- **Sample → CSV / export** — `sample.test.ts`, `exportCsv.test.ts`
- **Type mapping / units / labels** — `mapping.test.ts`, `unitScale.matrix.test.ts` (M1), `stateLabels.test.ts` (C2 tooltips)
- **Expected motion / analysis** — `analysis.test.ts`
- **Worker policy / store** — `sessionPolicy.test.ts` (M7), `deviceEventReduce.test.ts` (B4), `liveBuffer.test.ts`, `DataStore.test.ts` (incl. F5 set save/load)
- **Firmware loader** — `src/firmware/*.test.ts` (coverage-gated)
- **Diagnostics** — `src/diagnostics/*.test.ts`
- **Catalog integrity** — `e2eMatrixCatalog.test.ts` (must stay in lockstep with `e2e/smoke-ids.txt`)

---

## 3. E2E harness

Built on `e2e/fixtures.mjs`. On the board route (`CDP_URL` set) it attaches to
the Chrome the board's run launched (`embsim run mad-cosim.toml`, `make
e2e-emulator`), makes a fresh browser context per
scenario and its page at about:blank, and installs no serial fake: the node's
shim is `navigator.serial`, its one port the board's protocol line. It overrides
`showDirectoryPicker` to return an **OPFS** directory. That context is off the
record, so Chrome holds its OPFS in memory and deletes its files, keeping the
directories, once nothing touches them for 9 to 13 minutes of host time.
`keepOpfsAlive` (fixtures.mjs) walks the folder once a host minute while the
page lives; on the board M12-linear-10mm-1 takes 10 to 12 host minutes.
Every budget is board time (`waitFor` timeouts, `waitPageTime`, `pageClock`),
clicks go through `press()` (visible, enabled, `elementFromPoint` at the centre, then a forced
click: Playwright's "stable" check waits on animation frames, which barely run on
virtual time), and the link drops pull the node's cable (`__embsim.link`).

**Preconditions:**
```bash
cd SIL && make e2e                 # all of it, then everything stopped (SCENARIOS=… selects)
# or by hand:
cd SIL && make e2e-emulator        # wait for its "reached … DevTools at http://127.0.0.1:9222" line
npm run dev
CDP_URL=http://127.0.0.1:9222 npm run e2e
```
The runner (`e2e/run-all.mjs`) asserts the dev server (5174) is reachable and resets
the OPFS test dir between runs, and prints each scenario's host and board time
(`E2E_TIMINGS=<file>` writes them as JSON). Without `CDP_URL` only the board-free
scenarios run (`SCENARIOS=A1,FW1,FW2,FW3,FW5,FW6,FW7,FW8,FW9 npm run e2e`, no
emulator); naming a board scenario without it is refused. The WebSocket fake
serial stays for the real-hardware harness (`hw-read-save-config.mjs` over
`tools/hw-ws-bridge.mjs`).

```
e2e/
  fixtures.mjs            # board mode (CDP_URL) + OPFS picker + newSilPage/connectToSil, press, pageClock
  run-all.mjs             # every scenario, serial, system Chrome
  run-smoke.mjs           # SCENARIOS= from smoke-ids.txt → run-all.mjs
  smoke-ids.txt           # CI/nightly subset (must match matrix-catalog.json)
  matrix-catalog.json     # M8–M11 cells + smoke_ids
  diagnostics-smoke.mjs   # logging capture (no SIL; wasm-control-ci)
```

SIL is single-instance: scenarios run serially against one long-lived emulator.

Motion waits use `settleMotion` (position vs setpoint). Sample stream and
calibrate waits use `awaitResponding` (Responding **and** `fw <version>` in
the status bar — handshake done, not the first sample) / `awaitReadoutNear`.
Reconnect retries until the port opens (`clickReconnect`). Remaining
`waitForTimeout`s are poll
intervals inside those helpers, plus a few UI ticks (chart toggle, form settle).

**Long-lived emulator state:** position accumulates across scenarios. Motion
scenarios start from absolute machine zero via `zeroLength(page)`.
`window.__silDropLink()` severs the link for M11 / B5.

---

## 4. E2E acceptance scenarios (the parity suite)

Each maps to a feature of the retired desktop app (its parity-list section in
parentheses). A scenario is "green" when it
runs against the live SIL emulator with no page errors and the listed assertions pass.

### A. Capability gate (§1)
- A1. With `navigator.serial` / `showDirectoryPicker` **absent**, the app shows the
  "Unsupported browser" screen and does not crash.

### B. Connection (§2, §14)
- B1. Click Connect → app connects to SIL; status shows Connected.
- B2. Baud-rate selectable; chosen baud is used on `open`.
- B3. Granted-ports list from `navigator.serial.getPorts()` shown.
- B4. Device-responding indicator turns true once samples flow.
- B5. Disconnect → status returns to Disconnected; reconnect works.

### C. Live monitoring (§3)
- C1. After connect, numeric readouts update to finite values.
- C2. Machine-state shows fault/restriction/motion/test; **tooltips** explain each
  fault/restriction. *Unit-locked by `stateLabels.test.ts` (Live.tsx `title={FAULT_HINTS…}`).*
- C3. Combined live chart renders force and position with a machine/sample toggle.
- C4. Live stress–strain chart accumulates during a running test and clears at test start.

### D. Manual control (§4)
- D1. Enable motion → `motionEnabled` becomes true.
- D2. Jog +N / −N at a speed → position moves in the expected direction.
- D3. Home, Zero force, Zero length issue commands without error.

### E. Machine configuration (§5)
- E1. Config loads from device; edit a field, Save, Reload → value round-trips.

### F. Sample + motion profiles / Create (§6, §7, §8)
- F1. Choose OPFS data folder (Settings).
- F2. Create + save a **sample profile**; it appears in the load dropdown; reload page →
  still listed; delete asks for confirmation, then removes it.
- F3. Import a `.sp` file → fields populate. *Unit-locked by `parseSampleProfileJson`.*
- F4. Build a **motion profile**: add set, add moves, drag-reorder, Save; load restores it.
- F5. Save/Load an individual **Set**. *Unit-locked by `parseMotionSetJson` / `replaceSetAt` / DataStore `saveSet`.*
- F6. Import a `.mp` file.
- F7. Preview G-code modal shows generated G-code (contains `G122`) and the distance/time chart.

### G. Run a test end-to-end (§9)
- G1. Run Test: run record `running`; firmware `testRunning` goes true.
- G2. When the machine says *Test Complete!* or *Test stopped: sample limit exceeded*,
  status auto-updates to `completed`; a test it aborts (STOP, a refused waveform) or a
  program it can't open becomes `error` with the machine's reason under the badge.
- G3. Gauge length + initial position are persisted on the run record.

### H. Run history (§10)
- H1. New run appears in the History table.
- H2. Download data pulls the CSV from SIL, status → `downloaded`.
- H3. Columns show sample/motion profile names; pagination loads older runs.
- H4. Delete removes the run (with confirm).
- H5. Export CSV with metadata produces a file. *Header composition unit-locked by `exportCsv.test.ts`.*

### I. Run viewer (§11)
- I1. View a downloaded run → info cards.
- I2. Force vs Time chart with a Max Force line.
- I3. Position vs Time: actual + setpoint + expected (from G-code).
- I4. Stress–strain scatter with Max Stress/Max Strain lines.

### J. Notifications (§ cross-cutting)
- J1. A firmware notification surfaces as a toast of the right severity.

### K. Firmware/About (§13)
- K1. Current firmware version is displayed when responding.

### Additional runner IDs (not in the original A–K list)

Ported SIL regressions and matrices, all in `run-all.mjs`: `G-limit`, `TC1-multiset`,
`TC4-dwell`, `TC6-disable-stops`, `TC11-velocity`, `TC14-jog`, `VT-linear`, `NAV`,
`P1-precision`, `BB-back-to-back`, `TM-busy-restart`, `TM-manual-gate`, `D2-settled-jog`,
`D3+SR-slack`, M8 jog cells, M9 slack cells, M10 WAVE-* cells, M11 link-loss cells,
`FW1`–`FW3` / `FW5`–`FW9` (in-app loader UI; native `loadp2` CLI is still out of scope),
`CAL1` (Settings → Motor calibration: the open-loop `G124` drive and encoder check, then motion calibration, the closed-loop run it unlocks, on the SIL's matched 8192/mm
drive and encoder reports a match, with pulses signed by direction),
`CAL2` (Settings → Load cell calibration, read only: **Read zero** then **Use this zero** puts the zero read into
Machine configuration, and a 1 kg weight that never went on is refused by name),
`SERVO-stall` (a carriage jogged into a hard stop latches `SERVO_STALL`, Live
clears it and re-enables motion, and a jog takes the carriage off the stop;
needs the board with the stop, `make e2e-stall`, which CI runs on every PR).

The smoke subset is the list in `e2e/smoke-ids.txt` (kept in lockstep with
`e2e/matrix-catalog.json` by `e2eMatrixCatalog.test.ts`).

---

## 5. Definition of "test parity" (pass criteria)

On a clean checkout after `npm run build:wasm && npm run generate:proto && npm install`:

1. `cd Protocol/ProtoEmb/runtime && cargo test` — green.
2. `npm test` — green (includes the unit targets in §2).
3. `npm run build` — green, no type errors.
4. `npm run e2e` — every scenario in `run-all.mjs` green against live SIL, zero page errors.

`npm run verify` runs 2–3 plus ESLint (offline); `wasm-control-ci` runs 1 as its
own step and then `npm run verify`, and **gates** on both.
`npm run e2e` runs 4 (needs the board route: `cd SIL && make e2e`). Its
board-free scenarios **gate** `control-e2e-boardless`, a subset of its board
scenarios **gates** `control-e2e-board`, and the nightly runs all of it.
BUNDLE-live (connect, samples, machine state, unplug, and replug with the app
reconnecting by itself) runs only on the built bundle
(`cd SIL && make e2e-bundle`), and gates `control-e2e-board`.

---

## 5a. HIL: the same suite on the real machine

`E2E_ROUTE=hil` runs the suite against the machine on the bench: a host
Chrome whose fake `navigator.serial` has the machine's two ports, each a
`tools/hw-ws-bridge.mjs`, in real time. Every scenario that touches a device
runs there with real button presses, plus the HIL-only scenarios in
`e2e/hil/`.

```bash
node tools/hw-ws-bridge.mjs                                                    # control port (FTDI, 0403:6001) on 9999
MAD_SERIAL=/dev/cu.usbserial-<J1> PORT=9998 node tools/hw-ws-bridge.mjs        # programming port J1 (0403:6015) on 9998
npm run dev
node e2e/hil-profile.mjs --save bench-profile.json              # once: the bench's own profile
E2E_HIL_PROFILE=bench-profile.json E2E_HIL_FIRMWARE=<version> E2E_PROG_BRIDGE_URL=ws://localhost:9998 npm run e2e:hil
npm run e2e:hil:report > e2e/hil/REPORT.md                       # the pass/fail list
```

- **The bench.** A Parallax P2-EVAL with a bare NEMA17, its drive and a
  600-line encoder on the free shaft, and a load cell on an ADS122U04: no
  carriage, endstops, door or ESD switches. The control port is an FTDI
  FT232R (0403:6001) wired to P53/P55 at 2 Mbaud; J1 is the P2-EVAL's own
  FT231X (0403:6015). Main's `HW_pins.h` puts the protocol (MAIN) on P30/P32,
  so the bench runs a **bench build**: main with only `HW_PIN_MAIN_RX/TX`
  moved to 53/55 and a version name of its own (`hil-<sha>`), which
  `E2E_HIL_FIRMWARE` names. Any image a scenario flashes must be a bench build
  too, or the control port goes dead; a scenario that flashes leaves the bench
  build in flash, checked by reading the version back.
- **Local bench scripts.** Building and flashing bench images, the bench lock
  that keeps runs one at a time, and the run wrapper live in a local `.hil/`
  directory beside the checkout and are not part of the repository.
- **Two ports.** The app connects through the control port, whose adapter has
  no reset line: a Connect, a reload or a Reconnect never reboots the machine,
  so state carries from one scenario to the next. J1 (the programming port) is
  for flashing and the debug log; opening it resets the P2. The fake lists
  both (control first) and the chooser returns the control port; scenarios can
  change either (`hilSerialArg`). A scenario that opens J1 without saying so
  (`opensProgrammingPort`) fails.
- **Reboots are explicit** (`e2e/hil-reset.mjs`): the protocol's reboot
  command (the app's Reboot now) or a J1 DTR reset, each proved by a marker
  sample profile in RAM that a restart clears.
- **Preflight.** One connect reads the machine's firmware, protocol and
  profile. The run refuses firmware other than `E2E_HIL_FIRMWARE`, one that
  does not speak the app's protocol, and a machine that still faults at rest
  after a reboot. It writes `E2E_HIL_PROFILE` to the machine when the card
  holds something else, reboots it to load it and reads it back. The motion
  checks take the encoder's steps/mm, the In-Position Window and the Settling
  Time from that profile, not from the SIL plant.
- **Bench motor health.** The preflight also jogs out and back (2 mm at
  5 mm/s, 10 mm at Velocity Max) and watches the following error and
  SERVO_STALL. A motor that does not track marks the run degraded: every FAIL
  note says so, and a check the bench's motor stopped (a `BenchFault`, for
  example `zeroLength` defeated by stalls) is BLOCKED, not FAIL.
  `E2E_HIL_BENCH_PROBE=0` skips the probe.
- **Between scenarios.** After a pass, a test still running is stopped and
  motion turned off; after a failure, the machine is rebooted (through J1 when
  the control port no longer answers).
- **Restore.** After the last scenario the machine is rebooted and the profile
  it loads is compared with the bench's; it is written back (with a reboot)
  if any scenario changed it.
- **Per behaviour.** `e2e/hil/behaviours.json` lists every behaviour of MaD
  Control and MaDCore (P0 safety first). Each run appends one verdict per
  behaviour to `e2e/artifacts/hil-results.jsonl`: PASS, FAIL, BLOCKED (needs a
  person or hardware the bench lacks) or BENCH-LIMIT (the bench's profile
  decides). Each downloaded run's CSV is kept beside the failure artifacts.
- **Skipped on HIL, with why** (`HIL_CANNOT`): SERVO-stall (no hard stop),
  BUNDLE-live (needs the built bundle), D3+SR-slack and M9-past-slack (no
  specimen); FW-ISS and COMPAT-reflash belong to the ROM and reflash boards
  (`ONLY_ON`), as on the board route.

## 6. Out of scope / N/A in the browser

- Native `loadp2` CLI flashing — desktop/CLI only. In-app flashing is covered by
  firmware vitest goldens + e2e `FW*` (fake boot ROM, no SIL).
- "Open data folder in Finder/Explorer" — verify once manually with a real granted folder.
- Non-Chromium browsers (A1 covers the gate).
