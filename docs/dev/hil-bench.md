# HIL bench in GitHub Actions

The HIL suite (`Software/Control/e2e/hil`) runs the e2e scenarios on a real
machine, through the app's buttons. `.github/workflows/hil.yml` runs it on a
bench from GitHub Actions. The bench is a computer with the machine plugged
in, running a self-hosted runner.

## How it is built

This follows the usual pattern for hardware in the loop on GitHub Actions
(Golioth's and Ferrous Systems' write-ups, Nordic's runner setup):

- **One runner per bench.** Each runner is labelled `mad-hil` plus the
  bench's own name (`p2-eval`), and registered with no default labels. A job
  lands on a bench only by naming it, so no ordinary CI job can take the
  machine. A computer with two benches runs two runners.
- **One run per bench.** The workflow's concurrency group is
  `hil-<bench>`. `e2e/hil/bench.sh` also takes the bench lock, a file shared
  with runs started by hand, so CI and a person at the desk never drive the
  machine at once.
- **The bench describes itself.** The serial adapters, USB id and firmware
  folder are in the runner's `.env` file, not in the workflow. The same
  workflow then runs on any bench.
- **Run by hand only.** The repository is public, and GitHub advises against
  letting fork pull requests reach a self-hosted runner. `hil.yml` has only
  `workflow_dispatch`, which needs write access. It has no `pull_request`
  or `push` trigger.

## What a run does

`bench.sh` runs the same steps by hand and in CI:

1. It takes the bench lock (`MAD_HIL_LOCK`, default `~/.mad-hil/bench.lock`).
   Exit 75 means the bench stayed busy.
2. It starts a `tools/hw-ws-bridge.mjs` on each adapter and a Vite dev
   server, each on a free port.
3. With `--image` and `--name`, it flashes that image through the app's
   Firmware page over J1 (`e2e/hw-flash.mjs`).
4. It runs `e2e/run-all.mjs` on the HIL route. The run first checks that the
   board reports the expected firmware and writes the bench's machine
   profile if it differs.
5. It writes `hil-results.jsonl`, `REPORT.md` and `hil-report.html` to the
   `--out` folder, along with the bridge, Vite and run logs.
6. It stops everything it started.

In CI, the workflow builds the firmware at the chosen ref, stamped
`hil-<sha>`, and flashes it. It also builds the same tree stamped `hil-fw02`
and passes it as `E2E_HIL_NEW_IMAGE`: the flash scenarios write it to come
back on a new version. It then puts `REPORT.md` on the run's summary page and
uploads the folder.

## Setting up a bench

On the computer wired to the bench:

1. Install the tools the build needs:
   - Node 20;
   - PlatformIO with the Propeller 2 platform;
   - Rust with `wasm32-unknown-unknown` and `wasm-pack`;
   - Python 3 with the ProtoEmb requirements;
   - Google Chrome. The suite drives the host Chrome.
2. Add a runner: repository Settings → Actions → Runners → New self-hosted
   runner. Configure it with the bench's labels and none of the defaults:

    ```bash
    ./config.sh --url https://github.com/RileyMcCarthy/MaD --token <token> \
      --name p2-eval --labels mad-hil,p2-eval --no-default-labels
    ```

3. Describe the bench in the runner's `.env` file, next to `config.sh`. The
   runner passes it to every job:

    ```bash
    MAD_HIL_CONTROL_SERIAL=/dev/cu.usbserial-A5069RR4
    MAD_HIL_PROG_SERIAL=/dev/cu.usbserial-PLX6ZJLYQ
    MAD_HIL_CONTROL_USB=0403:6001
    MAD_HIL_FW_DIR=/Users/<you>/.mad-hil/fw
    MAD_HIL_FIRMWARE=hil-f452b6d
    ```

   - `MAD_HIL_FIRMWARE` is what the bench runs now, for runs with
     `firmware: bench`.
   - `MAD_HIL_PROFILE` points at the bench's machine profile when it isn't
     `e2e/hil/bench-profile.json`.
   - The firmware scenarios (HIL-FLASH and others) also need the older
     images they flash in `MAD_HIL_FW_DIR`. A scenario whose image is
     missing reports itself blocked. By hand, the new-version image is
     `MAD_HIL_FW_DIR/hil-fw02.bin` unless `E2E_HIL_NEW_IMAGE` names one:
     build it from the tree under test with `FIRMWARE_VERSION` `hil-fw02`.
4. Run it as a service, so it survives logout and restarts: `./svc.sh install`,
   then `./svc.sh start`. A Mac must not sleep with the bench connected.
   `bench.sh` holds it awake during a run with `caffeinate`, and the
   Energy settings should keep it awake while idle.
5. Optional: under Settings → Environments → `hil-bench`, add yourself as a
   required reviewer. Every bench run then waits for an approval.

Bridges you started by hand hold the serial ports. Stop them before a CI run,
or the run's bridges cannot open the adapters.

## Running

From Actions → HIL → Run workflow, or with the CLI:

```bash
gh workflow run hil.yml --ref <branch> -f bench=p2-eval -f scenarios=HIL-PREFLIGHT,HIL-STOP-2
```

- `scenarios=all` runs the whole suite, which takes hours. An empty field gets the default smoke set instead, because a dispatch replaces an empty input with its default.
- `firmware: bench` skips the build and flash, and tests the image the bench
  already runs.
- `E2E_ROUTE=hil node e2e/run-all.mjs --list` lists the scenario ids.

By hand, on the bench computer, with the same `.env` values exported:

```bash
cd Software/Control
SCENARIOS=HIL-STOP-2 e2e/hil/bench.sh --image ../../Firmware/MaDCore/.pio/build/MaD/program --name hil-local
```

## Adding a bench

1. Wire the machine to a computer.
2. Register one more runner on it with `mad-hil` and the new bench's name.
3. Give that runner its own `.env` and its own `MAD_HIL_LOCK`.
4. Choose the new name in the `bench` field.

Nothing in the workflow changes.
