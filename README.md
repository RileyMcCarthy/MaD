# MaD — Low-Cost Open-Source Tensile Testing Machine

A relatively low-cost (**< $4,000**), portable, spray-resistant, user-modifiable,
open-source **uniaxial tensile testing machine** designed for low-modulus
elastomeric and biologic materials.

**📖 Documentation: <https://rileymccarthy.github.io/MaD/>** ·
**🚀 Run the control app: <https://rileymccarthy.github.io/MaD/app/>** (Chrome/Edge)

> The full guides — first-time setup, every UI screen with screenshots, the
> architecture, and developer/reference material — live on the
> [documentation site](https://rileymccarthy.github.io/MaD/). This README is the
> quick map.

## Specifications

| Parameter | Range |
|---|---|
| Strain Rate | 0 – 2 m/s |
| Force Measurement | 1 – 10 N |
| Gauge Length | 10 – 150 mm |
| Strain Length | 0 – 500 mm |
| Data Rate | 1000 samples/sec |

## The control app runs in your browser

The control app — **Control** — is a frontend-only Progressive Web App.
There is **nothing to install**: the browser talks straight to the Propeller 2
over the **Web Serial API**, and the protocol logic runs as **WebAssembly**
compiled from the same Rust core used by the firmware tooling and the test rig.

Open **<https://rileymccarthy.github.io/MaD/app/>** in Chrome or Edge, connect
over USB, and run a test. See the
[getting started guide](https://rileymccarthy.github.io/MaD/getting-started/).

> **Chromium-only:** Web Serial and the File System Access API are available only
> in Chrome/Edge on desktop.

## Repository structure

```
MaD/
├── Firmware/MaDCore/        Embedded C for the Propeller 2 (APP/DEV/IO/Library/HAL/HW)
├── Software/
│   └── Control/      Browser control app (Web Serial + WASM) — the app you ship
├── Protocol/                Schema + toolchain + Rust codec crate
│   ├── MaDProtocol.yaml     Single source-of-truth schema
│   ├── rust/                The `protocol` crate — generated Rust codec (SIL workspace member)
│   └── ProtoEmb/            ⎘ submodule → github.com/RileyMcCarthy/protoemb (YAML→C/TS/Rust codegen + runtime)
├── SIL/                     Software-in-the-loop test rig (Rust workspace)
│   ├── embsim/              ⎘ submodule → github.com/RileyMcCarthy/embsim (reusable SIL framework)
│   ├── models/              MaD physics models (gantry, sample, strain gauge)
│   ├── p2core/              The Propeller 2 instruction-set simulator (ISS)
│   ├── p2iss/               The ISS as an embsim component
│   ├── mad-catalog/         MaD's embsim kinds (carrier, add-on, ISS, machine); mad*.toml are the machine's projects
│   └── mad-runner/          The embsim command over MaD's kinds
├── Vibes/                   ⎘ submodule → github.com/RileyMcCarthy/vibes (behaviour ledger tool; the ledger is behaviours.jsonl)
├── Hardware/                KiCad PCB designs (EdgeBoard, DS2Addon)
└── docs/  +  mkdocs.yml     The documentation site
```

> Three components are **git submodules** (they are standalone open-source
> libraries): [`Protocol/ProtoEmb`](https://github.com/RileyMcCarthy/protoemb),
> [`SIL/embsim`](https://github.com/RileyMcCarthy/embsim) and
> [`Vibes`](https://github.com/RileyMcCarthy/vibes). Clone with
> `git clone --recurse-submodules`, or run
> `git submodule update --init --recursive` in an existing checkout.

## How it fits together

A single YAML schema (`Protocol/MaDProtocol.yaml`) generates the encode/decode
code for the firmware (C), the app (TypeScript + WASM), and the test rig (Rust),
so every layer agrees on the wire format byte-for-byte. The app and firmware speak
this **ProtoEmb** binary protocol over serial; motion profiles compile to G-code
that the firmware plays back from its SD card.

See [How it works](https://rileymccarthy.github.io/MaD/how-it-works/) for the
architecture with diagrams.

## Quick start

### Use the app
Open <https://rileymccarthy.github.io/MaD/app/> in Chrome/Edge — no install.

### Run the app from source
```bash
cd Software/Control
npm install
npm run build:wasm        # compile the Rust protocol core → src/wasm/
npm run generate:proto    # generate the TS codec from the YAML schema
npm run app               # opens your browser; connect on the control port via Web Serial
```

### Build the firmware
```bash
cd Firmware/MaDCore
pio run -e MaD                 # the production firmware: hardware and the SIL run this image
pio run -e MaD_debug           # the same firmware with its debug log on J1
pio run -e MaD -t upload       # flash a connected board through J1 (the programming port)
pio test -e native_test        # unit tests
pio check -e MaD --fail-on-defect=medium --fail-on-defect=high  # MISRA (medium+high)
```

The machine has two serial ports: the **control port** (J4 on the Edge carrier,
through isolator IC2 to P53/P55), which carries the protocol and never resets
the chip, and the **programming port** (a Prop Plug on J1, or the P2-EVAL's own
USB), whose DTR resets the chip for flashing; the debug build (`MaD_debug`) carries its debug log there.
The Edge carrier takes a plain P2-EC module (the P2-EC32MB's PSRAM uses
P40-P57).

### Run the full simulation (no hardware)
```bash
cd SIL
make test         # build the P2 image + the workspace, run the Rust test suite
make playground   # the machine's project + the app in a Chrome window on the board's clock
make e2e          # the e2e suite on the machine's project, mad-cosim.toml (SCENARIOS=… for a subset)
```

### Regenerate the protocol
After editing `Protocol/MaDProtocol.yaml`, regenerate all three targets so they
stay in lock-step (the firmware also regenerates its C target on every build):
```bash
# from repo root
python3 ./Protocol/ProtoEmb/core/generate.py --schema ./Protocol/MaDProtocol.yaml --target c  --output ./Firmware/MaDCore/src/Generated         --templates ./Protocol/ProtoEmb/core/templates
python3 ./Protocol/ProtoEmb/core/generate.py --schema ./Protocol/MaDProtocol.yaml --target ts --output ./Software/Control/src/protocol/generated --templates ./Protocol/ProtoEmb/core/templates
python3 ./Protocol/ProtoEmb/core/generate.py --schema ./Protocol/MaDProtocol.yaml --target rs --output ./Protocol/rust/src/generated          --templates ./Protocol/ProtoEmb/core/templates
```

## Documentation

| If you want to… | Go to |
|---|---|
| Set up a machine and run your first test | [Getting started](https://rileymccarthy.github.io/MaD/getting-started/) |
| Learn every screen | [User guide](https://rileymccarthy.github.io/MaD/user-guide/) |
| Understand the design | [How it works](https://rileymccarthy.github.io/MaD/how-it-works/) |
| Build & contribute | [Developer guide](https://rileymccarthy.github.io/MaD/dev/) |
| Look up the protocol / G-code / formats | [Protocol messages](https://rileymccarthy.github.io/MaD/dev/protocol-messages/) · [G-code](https://rileymccarthy.github.io/MaD/dev/gcode/) · [File formats](https://rileymccarthy.github.io/MaD/user-guide/file-formats/) |

To work on the docs locally:
```bash
pip install -r docs/requirements.txt
mkdocs serve     # http://127.0.0.1:8000
```

## CI/CD & releases

GitHub Actions builds and tests on every push/PR (`.github/workflows/ci.yml`) and
deploys the docs + app to GitHub Pages (`.github/workflows/pages.yml`). Releases
are cut with version tags:

```bash
Software/Control/scripts/release.sh patch --no-tag   # bump package.json, then PR
Software/Control/scripts/release.sh --publish        # tag origin/main as madcontrol-vX.Y.Z
git tag firmware-v1.0.0 && git push origin firmware-v1.0.0   # firmware binaries
git tag hardware-v1.0.0 && git push origin hardware-v1.0.0   # hardware manufacturing files
```

## License

MIT
