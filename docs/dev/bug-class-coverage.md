# Bug-class coverage checklist

When fixing a product bug, land **both**:

1. A **specific** regression that would fail on the exact broken behavior.
2. **Class-level** coverage that would catch the same *kind* of mistake nearby.

This document tracks the recurring classes mined from MaD history and where
they are guarded today. Update it when you add a new class or close a gap.

## How to use

- **Before merge of a bugfix:** add or extend the rows below.
- **Prefer the cheapest layer that locks the contract:**
  - pure unit (firmware Unity / vitest) for math, enums, races, timeouts
  - SIL / WASM e2e only when the bug is cross-layer
- Name tests after the failure mode (`*_does_not_spurious_timeout`,
  `*_idle_does_not_end`), not only after the happy path.

## Classes

| Class | Historical incidents | Specific guards | Class guards |
|-------|----------------------|-----------------|--------------|
| **Concurrency / lifecycle races** (`isBusy`, pending flags, self-cancel) | `c081e6c8` test_run self-cancel; pending start accepted manual move | `test_app_testManagement_*`; `test_onWrite_test_run_idle_does_not_end` / `_while_busy_is_refused`; SIL `testmanagement-lifecycle`; WASM e2e `TM-busy-restart`, `TM-manual-gate`, `TM-run-during-jog` | **M5** phase matrix + restart-after-terminal; messageSlave NACK matrix |
| **Fault / restriction priority** | first-fault-wins; enable refused while faulted | existing per-fault tests | **M4** each fault alone + enable refuse + adjacent pairs; restriction chain |
| **Unsigned time / rollover** | `86b657ec` `(now-period)>start` underflow in a receive timeout (the module is since removed) | `test_lib_utility_elapsed_gt_boundaries`; `test_lib_utility_elapsed_gt_uint32_wrap`; `test_lib_timer_expires_across_uint32_ms_wrap`; `test_lib_timer_near_zero_start_no_spurious_expiry` | `lib_utility_elapsed_gt` + unit tests; `lib_timer` wrap + near-zero tests; timers use the helper |
| **Unit scale (×1000 N/mN, mm/µm)** | slope stored as N not mN; SIL 1000× mismatches | SIL `regression-scaling-motion`; WASM `sample.test.ts` | force-gauge mN math units; dashboard unit bounds; codec golden vectors |
| **Protocol enum / wire drift** | G-code enum-compat OOB hang `6972ec9a`; `FORCE_GAUGE_COMMUNICATION` spelling | `test_enum_compat_*`; `stateLabels.test.ts` proto lockstep | `_Static_assert` + runtime enum equality; badge labels non-empty strings |
| **Packed-field bit wrap** | over-range X/F/P silent wrap | `gcode.test.ts` out-of-range rejects | boundary encode/decode; unknown G-code reject |
| **Resource / stack / SD bounds** | large JSON stack overflow; SD close-while-INIT; a batch sent again after a full SD queue ran its moves twice | `test_IO_SDCard` guards; NVRAM file path; board `a_program_a_slow_card_holds_up_runs_each_move_once` | pop bounds; open-failure paths in testManagement |
| **UI status / object-as-React-child** | firmware version object render; status stuck on defaults | `faultBadgeLabel` / `restrictionBadgeLabel` always strings; About fw string | `stateLabels` covers every enum ordinal |
| **Motion precision / tracking** | async stepper drift; fractional mm | SIL settled jog; WASM D2-settled-jog; fractional profile | **M8** jog matrix; **M10** waveform matrix |
| **Force model (slack→tension)** | slack-zone zero force | `D3+SR-slack` | **M9** mid-slack / past-slack cells |
| **Link loss / reconnect** | status stuck; crash on drop | `B5-reconnect` | **M11** idle + mid-test drop |
| **Operator actions at the wrong moment** (second start, STOP or Disable motion mid-upload, a jog off the travel, a link dropped mid-test) | the bench suite's BUG-1, 2, 4, 6, 7, 17, 18, 19, 20, 21 (`e2e/hil/bugs.json`) | WASM e2e `REG-second-start`, `REG-stop-upload`, `REG-disable-upload`, `REG-travel`, `REG-zero-speed`, `REG-refused-start`, `REG-run-endings` (`e2e/regressions.mjs`) | the bench suite's `HIL-*` scenarios |
| **Sample limits applied as set** | Max velocity ignored, Max displacement rounded to whole mm (BUG-10, 16) | WASM e2e `REG-sample-velocity`, `REG-sample-displacement` | firmware monitor limit tests |
| **A rule that holds on one path only** (a cap jogs obey and homing does not, a refusal a jog gets and a test start does not, an upload stored twice when it is sent again) | the bench suite's BUG-5, 13, 73 | board tests `a_restricted_machine_holds_every_motion_to_its_restricted_velocity`, `a_machine_without_an_encoder_scale_refuses_a_jog_and_a_test`, `a_program_sent_again_runs_each_move_once` (`SIL/mad-catalog/tests/mad.rs`) | `test_app_messageSlave`, `test_app_motion`, `test_dev_servo` |
| **Host reliability (worker / storage)** | poisoned WASM; index drop under concurrent write | `session.test.ts` crash fanout + recreate; `DataStore.test.ts` mutex + rebuildIndex | **M7** sessionPolicy; single-in-flight op mutex |

**Where the WASM e2e guards that move the carriage run.** The e2e runs on the
machine's project (`SIL/mad-cosim.toml`): `TM-busy-restart`,
`TM-manual-gate`, `D2-settled-jog`, `D3+SR-slack`, the M8, M9, M10 and M12
cells, the M11 mid-test drop and the `REG-` scenarios among them (`e2e/run-all.mjs`, `MOVES`;
`node e2e/run-all.mjs --list --moves`), run by `cd SIL && make e2e-motion`:
the nightly runs them all, and each PR runs G2+G3+H2+I. SERVO-stall is
skipped there (`PROJECT_CANNOT`), since nothing stops that board's carriage:
it runs on that file with a hard stop, `SIL/mad-hard-stop-cosim.toml` (`cd SIL
&& make e2e-stall`, MaD #298).

## Shared helpers (prefer these)

| Helper | Purpose |
|--------|---------|
| `lib_utility_elapsed_gt(now, start, period)` | Rollover-safe timeout/expiry. **Never** write `(now - period) > start` for uint32 clocks. |
| `workerCrashEvents(message)` | Canonical fanout for worker/WASM crash → UI disconnect. |
| `FAULT_HINTS` / `RESTRICTION_HINTS` / `faultBadgeLabel` | Display lockstep for machine state enums. |

## Adding a new class

1. One-line description of the *pattern*, not only the ticket.
2. At least one unit test that would fail if the anti-pattern is reintroduced.
3. Cross-layer e2e only if pure unit cannot express the contract.
4. Link the original fix commit in the table above.

## Commands

```bash
# Firmware unit suites (includes new timeout / isBusy / elapsed helpers)
cd Firmware/MaDCore && pio test -e native_test

# WASM offline gate (vitest includes DataStore, session, stateLabels, M1/M2 matrices)
cd Software/Control && npm run verify

# Schema ↔ domain lockstep (M12)
python3 Protocol/scripts/check_schema_domain_lockstep.py

# WASM e2e vs live SIL, on the board route: the ISS + the app in Chrome on
# the board's clock (cd SIL && make e2e does all of it, on the project);
# by hand, with `make e2e-emulator` and `npm run dev` up:
export CDP_URL=http://127.0.0.1:9222
npm run e2e
# smoke subset (see e2e/smoke-ids.txt):
npm run e2e:smoke
# what moves the carriage (TM-busy-restart / TM-manual-gate and the
# matrices) runs on mad-cosim.toml:
cd SIL && make e2e-motion SCENARIOS=TM-busy-restart,TM-manual-gate
```

Parameterized matrix roadmap: [bulletproof-test-plan.md](./bulletproof-test-plan.md).
