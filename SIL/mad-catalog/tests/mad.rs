//! `SIL/mad.toml`, the machine as it runs, stepped: the Edge carrier, the
//! P2-EC module in its socket with MaD's instruction-set simulator as
//! its processor booting the firmware off the module's flash, the module's
//! card, the DS2 add-on on the force cable, the machine on the carrier's
//! connectors and a `host-serial` on the carrier's control port `J4`, where
//! the machine's FTDI adapter sits (embsim `MIGRATING-MAD.md` step 9). The file is loaded with `Project::load` and built with the set
//! `mad-runner` runs (`embsim_cli::shipped()` and `mad_catalog::register`),
//! as embsim's `board/tests/edge_project_live.rs` builds its file; its paths
//! are made relative to a scratch directory holding the two images it
//! names, laid out as `make flash-image` and `make sd-image` lay them out.
//!
//! What the board as built does, held as the plan's checks are (`NODES.md`
//! §13, review item 1):
//!
//! - **The protocol over `J4`.** The firmware's MAIN channel is
//!   `P53`/`P55` (`HW_pins.h`, `HW_PIN_MAIN_RX`/`TX`), which the isolator
//!   `IC2` carries to and from `J4`. Once the firmware has booted off the
//!   flash, the host's protocol requests cross `J4` and `IC2` to the chip's
//!   own `P53`, and the firmware's answers on `P55` come back through `IC2`
//!   to the host, framed as ProtoEmb frames them and decoded with MaD's
//!   generated codec. A state
//!   read in the firmware's first passes can answer a core fault while its
//!   cog manager brings its channels up, over two passes of its 100 ms
//!   loop (measured: a fault at 1.244 s of board time, none by 1.308 s);
//!   once the machine reads unfaulted, the firmware accepts the host's
//!   request to enable motion.
//! - **The inputs at rest.** The end switches, the door, the emergency
//!   stops and the emergency-stop circuit's power each present the level
//!   the firmware reads as inactive. The emergency stops' wires show in
//!   nothing at rest: a stop rests open, an open loop and an unwired one
//!   both leave its input on its pull-up, and the machine's kind cannot
//!   press a stop. The power input, `P22`, reads low only while the loop
//!   on `J17` carries current, which the file's own wires give it
//!   (`mad.toml`, "The machine on the carrier's connectors").
//! - **The drive.** `IC14`, the isolator between the processor and the
//!   drive, has its secondary ground pins on `EN_GND` (the rework of the
//!   built board, `netlists/mad_edge.net`), so `P5` follows the drive's
//!   ready line. Nothing on the board pulls the enable pin `P6`, so while
//!   the chip runs its boot ROM, its pads released, `IC14` gives its open
//!   input's default high and the drive's enable reads high. The firmware enables motion and jogs the carriage
//!   as the app does, and the encoder comes to rest within the firmware's
//!   In-Position Window of each target. The firmware drives `P6` from its
//!   servo loop, active high: low at rest, high once motion is enabled, low
//!   again once it is disabled. `IC14`'s `OUTC` carries it to the drive's
//!   enable (`JP1` on its default pads 1-2), which is energized = enabled.
//! - **The encoder.** With the chip held in reset from the debug header and
//!   the processor's step, direction and enable pins driven from the bench,
//!   through `IC14` and the line driver `U24` to the drive, the drive turns
//!   the encoder, whose pairs reach `P9` and `P10` through the line
//!   receiver `U25` and the isolator `IC16`, `A` on `P9` and `B` on `P10` in
//!   the encoder's own phase, each pair's `-` leg the opposite of its `+`
//!   leg. With the machine's real NPN open-collector encoder on the `+`
//!   legs and the ground jumpers closed, `P9` and `P10` stay high and the
//!   run names `U25`'s pairs (embsim `board/tests/edge_encoder_pairs.rs`).
//!   The bench, the probes and the open collector's three changes are the
//!   cases' own, added to the file as loaded; the file is unchanged.
//! - **The firmware's limits.** Once homed, a full-speed jog toward the upper
//!   travel limit stops where its switch opens, a jog further that way moves
//!   nothing, a jog away runs, and homing from the limit takes its reference
//!   on a fresh approach to the switch. With a card whose machine profile
//!   rates the load cell at 2 N, a jog into the sample faults at 120 % of
//!   that and the drive is disabled. An emergency stop, its loop closed from
//!   the bench for 200 ms (the machine's kind cannot press one), holds the
//!   machine off after it is released, until a request for motion off
//!   acknowledges it. A jog that takes the force past Tensile Force Max is
//!   held to Restricted Velocity from there on, homing after it too, and a
//!   waveform faster than that is refused.
//! - **What the firmware refuses, and what it keeps.** On a card whose
//!   profile has no encoder scale, a jog and a test start are refused,
//!   naming the profile. A program whose upload was sent again after part or
//!   all of it was stored runs each of its moves once.
//!
//! Stepped (`TESTING.md` rule 9): the clock stepped before the project
//! builds (the converter's protocol thread joins it as an actor), the
//! system started with time held, the case's thread a registered actor;
//! every assertion is on virtual time and the board's state. Each case
//! skips, saying why, when the image is absent (`make p2image`), as
//! `tests/boot.rs` does; `MAD_REQUIRE_P2_IMAGE` turns the skip into a
//! failure. The cases take one
//! lock: the clock is the process's.

use std::io::{Read as _, Write as _};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use embsim_board::net::{DEFAULT_PUSH_PULL_IMPEDANCE, V_IH, V_IL};
use embsim_board::{
    jesd8c01_lvcmos_thresholds, AttachError, Component, ComponentNetIo, DeadBand, EndpointRef,
    Finding, Harness, Level, NetState, PinDecl, Project, Report, Reports, ScriptedSource, Step,
    SystemHandle,
};
use embsim_boards::catalog::CatalogSet;
use embsim_boards::p2::P2_RESTART_DELAY_NS;
use embsim_core::virtual_clock::{self, ClockMode};
use embsim_models::ads122u04_component::PUMP_POLL_VIRTUAL_US;
use embsim_models::oscillator::TG2520SMN_START_UP_NS;
use embsim_models::rail::AP62301_SOFT_START_NS;
use protoemb_framing::{FrameParser, ParsedFrame};
use vibes_behaviour::{behaviour, expect, Test};

// ============================================================
// The set, the file and its images
// ============================================================

/// The catalogs embsim ships, with MaD's added: the set `mad-runner` runs.
fn set() -> CatalogSet {
    let mut set = embsim_cli::shipped();
    mad_catalog::register(&mut set).expect("MaD's catalog joins the set");
    set
}

/// `SIL/`, where the project files are.
fn sil() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..")
}

/// The firmware's program (pio env `MaD`), the one `make flash-image` lays
/// out: `MAD_P2_IMAGE` names a copy kept out of `.pio` (the CI jobs'), else
/// the build's own.
fn image_path() -> PathBuf {
    let p = std::env::var_os("MAD_P2_IMAGE").map_or_else(
        || sil().join("../Firmware/MaDCore/.pio/build/MaD/program"),
        PathBuf::from,
    );
    if !p.exists() && std::env::var_os("MAD_REQUIRE_P2_IMAGE").is_some() {
        panic!(
            "MAD_REQUIRE_P2_IMAGE is set but the P2 image is missing at {}. \
             Build it with `make p2image` (or `cd Firmware/MaDCore && pio run -e MaD`).",
            p.display()
        );
    }
    p
}

/// The card's size: what `make sd-image` writes.
const CARD_BYTES: usize = 32 * 1024 * 1024;

/// A directory of the case's own under Cargo's scratch directory for
/// integration tests, holding the two images `mad.toml` names at the paths
/// it names them by (`build/flash.bin`, `build/sd.img`): the flash laid out
/// from the program by `embsim flash-image`, the command `make
/// flash-image` runs, here in process; the card `make sd-image` writes,
/// `SIL/sd` mirrored onto it when it is there. With them, the program's
/// bytes. `None`, having said why, without the program.
fn images(case: &str) -> Option<(PathBuf, Vec<u8>)> {
    let image = image_path();
    let Ok(program) = std::fs::read(&image) else {
        eprintln!(
            "\n*** SKIPPED: {}::{case} needs the P2 image at\n***   {}\n*** Build it \
             with `make p2image`.\n*** This test asserted NOTHING.\n",
            module_path!(),
            image.display()
        );
        return None;
    };
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR"))
        .join("mad-catalog-mad")
        .join(case);
    let _ = std::fs::remove_dir_all(&dir);
    let build = dir.join("build");
    std::fs::create_dir_all(&build).expect("the scratch directory is writable");
    let flash = build.join("flash.bin");
    let (mut out, mut err) = (Vec::new(), Vec::new());
    let code = embsim_cli::run(
        &set(),
        [
            "embsim",
            "flash-image",
            image.to_str().expect("the image path is UTF-8"),
            "-o",
            flash.to_str().expect("the scratch path is UTF-8"),
        ],
        &mut out,
        &mut err,
    );
    assert_eq!(
        code,
        ExitCode::SUCCESS,
        "flash-image: {}",
        String::from_utf8_lossy(&err)
    );
    let card = p2iss::sdimage::mad_card(CARD_BYTES, Some(&sil().join("sd")))
        .expect("the card image builds");
    std::fs::write(build.join("sd.img"), card).expect("sd.img is writable");
    Some((dir, program))
}

/// `mad.toml`'s text.
fn mad_toml() -> String {
    std::fs::read_to_string(sil().join("mad.toml")).expect("SIL/mad.toml reads")
}

/// `text` with `old` replaced by `new`, `old` there exactly once.
fn replaced(text: &str, old: &str, new: &str) -> String {
    assert_eq!(text.matches(old).count(), 1, "mad.toml has {old:?} once");
    text.replacen(old, new, 1)
}

// ============================================================
// The run
// ============================================================

/// The runs share the process's one virtual clock.
static CLOCK: Mutex<()> = Mutex::new(());

fn clock() -> MutexGuard<'static, ()> {
    CLOCK.lock().unwrap_or_else(|poisoned| {
        CLOCK.clear_poison();
        poisoned.into_inner()
    })
}

/// The virtual time the run is handed before it reads: 10.1 ms, past the
/// longest chain the boards arm from their supplies (the module's bucks'
/// 2.5 ms soft-start, the P2's 3 ms restart, the TCXO's 1 ms start-up), and
/// off the converter pump's 250 µs polls, as `edge_project_live.rs` settles
/// it. The core starts at 5.5 ms and runs its ROM from then on.
const SETTLE_NS: u64 = 10_100_000;
const _: () =
    assert!(SETTLE_NS > AP62301_SOFT_START_NS + P2_RESTART_DELAY_NS + TG2520SMN_START_UP_NS);
const _: () = assert!(!SETTLE_NS.is_multiple_of(PUMP_POLL_VIRTUAL_US * 1_000));

/// How long, in wall time, a case waits for the converter's protocol
/// thread to end after the system shuts down: sized for a hang.
const THREAD_END_HANG: Duration = Duration::from_secs(20);

/// What a probe saw on its net: each state the engine reported, in order.
type Seen = Arc<Mutex<Vec<NetState>>>;

/// A bench probe: one digital input that records every state the engine
/// reports for its net (`ComponentNetIo::on_net_report`, the instrument's
/// subscription). It drives nothing. A probe names no threshold of its own,
/// so it reads through JESD8C.01's 3.3 V LVCMOS pair, the P2's own bank
/// voltage; a digital input keeps the net's report the engine's digital
/// projection, as the P2's released pad there would.
struct Probe {
    seen: Seen,
}

const PROBE_PINS: [PinDecl; 1] = [PinDecl::digital_in(
    "IN",
    jesd8c01_lvcmos_thresholds(DeadBand::Unknown),
)];

impl Component for Probe {
    fn pins(&self) -> &[PinDecl] {
        &PROBE_PINS
    }

    fn attach(&mut self, io: ComponentNetIo) -> Result<(), AttachError> {
        let seen = Arc::clone(&self.seen);
        io.on_net_report("IN", move |state| {
            seen.lock()
                .expect("the probe's log is never poisoned")
                .push(state);
        })
    }
}

fn ep(endpoint: &str) -> EndpointRef {
    EndpointRef::parse(endpoint).expect("endpoint parses")
}

/// A running `mad.toml`.
struct Rig {
    system: SystemHandle,
    reports: Vec<Box<dyn Report>>,
    probes: Vec<(String, Seen)>,
    actor: Option<virtual_clock::Actor>,
    actors_before: usize,
    _clock: MutexGuard<'static, ()>,
}

/// A bench component a case adds, its one pin wired to an endpoint.
struct BenchPart {
    name: String,
    part: Box<dyn Component>,
    /// The part's pin, as `NAME.PIN`, and the endpoint it is wired to.
    wire: (String, String),
}

/// What a case adds to the file's system: bench components, and probes on
/// connector pins, each `(name, connector pin)`.
#[derive(Default)]
struct Bench {
    components: Vec<BenchPart>,
    probes: Vec<(String, String)>,
}

impl Bench {
    /// A probe named `name` on the connector pin `at`.
    fn probe(mut self, name: &str, at: &str) -> Self {
        self.probes.push((name.to_string(), at.to_string()));
        self
    }

    /// A bench component `name`, its pin `pin` wired to `to`.
    fn component(mut self, name: &str, part: Box<dyn Component>, pin: &str, to: &str) -> Self {
        self.components.push(BenchPart {
            name: name.to_string(),
            part,
            wire: (format!("{name}.{pin}"), to.to_string()),
        });
        self
    }
}

impl Rig {
    /// Build `project` with the set and `bench`, start it with time held,
    /// release it and settle to [`SETTLE_NS`].
    fn start(project: Project, bench: Bench) -> Self {
        let lock = clock();
        let actors_before = virtual_clock::registered_actors();
        virtual_clock::init_mode(ClockMode::Stepped, 1_000_000);
        // Held from zero across the build, as `embsim run` holds it: the
        // converter's protocol thread joins the clock as an actor when it is
        // built, and with nothing else holding time its waits would run the
        // clock on before the system starts.
        let hold = virtual_clock::take_time_authority();
        let reports = Reports::new();
        let mut system = project
            .instantiate_with(&set(), &reports)
            .expect("mad.toml builds with embsim's catalogs and MaD's");
        let mut harness = Harness::new();
        let mut probes = Vec::new();
        for (name, at) in bench.probes {
            let seen = Seen::default();
            system = system.component(
                &name,
                Box::new(Probe {
                    seen: Arc::clone(&seen),
                }),
            );
            harness = harness.connect(ep(&format!("{name}.IN")), ep(&at));
            probes.push((name, seen));
        }
        for BenchPart { name, part, wire } in bench.components {
            system = system.component(&name, part);
            harness = harness.connect(ep(&wire.0), ep(&wire.1));
        }
        let system = system
            .harness(harness)
            .hold_time()
            .start()
            .expect("the machine starts");
        // The live engine holds its own authority from here.
        drop(hold);
        let reports = reports.take();
        let actor = virtual_clock::register_actor("mad-project-case");
        system.release_time();
        virtual_clock::wait_virtual_ns(SETTLE_NS);
        Self {
            system,
            reports,
            probes,
            actor: Some(actor),
            actors_before,
            _clock: lock,
        }
    }

    /// The level a net reads, driven or pulled; `None` for anything else.
    fn level(&self, net: &str) -> Option<Level> {
        match self.system.net_state(net) {
            Some(NetState::Driven(level) | NetState::Pulled(level, _)) => Some(level),
            _ => None,
        }
    }

    fn state(&self, net: &str) -> Option<NetState> {
        self.system.net_state(net)
    }

    /// The reports whose subject is `subject`: a part can have several (the
    /// P2's package and its core both report under the part).
    fn reports(&mut self, subject: &str) -> impl Iterator<Item = &mut Box<dyn Report>> {
        let subject = subject.to_string();
        self.reports
            .iter_mut()
            .filter(move |report| report.subject() == subject)
    }

    /// Why a report on `subject` says its subject failed, if one does.
    fn failure(&mut self, subject: &str) -> Option<String> {
        self.reports(subject).find_map(|report| report.failure())
    }

    /// The summary line of `subject`'s that holds `holds`.
    fn summary_line(&mut self, subject: &str, holds: &str) -> String {
        let lines: Vec<String> = self
            .reports(subject)
            .flat_map(|report| report.summary())
            .collect();
        lines
            .iter()
            .find(|line| line.contains(holds))
            .cloned()
            .unwrap_or_else(|| panic!("{subject}'s summary has a line {holds:?}: {lines:?}"))
    }

    /// The first line of `subject`'s summary.
    fn summary(&mut self, subject: &str) -> String {
        self.reports(subject)
            .flat_map(|report| report.summary())
            .next()
            .unwrap_or_default()
    }

    /// What the probe `name` saw.
    fn seen(&self, name: &str) -> Vec<NetState> {
        let (_, seen) = self
            .probes
            .iter()
            .find(|(probe, _)| probe == name)
            .unwrap_or_else(|| panic!("the case has a probe {name}"));
        seen.lock()
            .expect("the probe's log is never poisoned")
            .clone()
    }

    /// The encoder's count, from the machine's summary.
    fn encoder_count(&mut self) -> i64 {
        let summary = self.summary("MACHINE");
        summary
            .strip_prefix("encoder at ")
            .and_then(|rest| rest.split_once(" counts"))
            .and_then(|(count, _)| count.parse().ok())
            .unwrap_or_else(|| panic!("the machine's summary gives the count: {summary}"))
    }

    /// End the case: the findings the run made, with no quiescence timeout
    /// among them, and every actor the run added gone.
    fn finish(mut self) -> Vec<Finding> {
        drop(self.actor.take());
        let findings = self.system.findings();
        let stalled: Vec<&Finding> = findings
            .iter()
            .filter(|finding| matches!(finding, Finding::QuiescenceTimeout { .. }))
            .collect();
        assert!(
            stalled.is_empty(),
            "the engine stopped waiting for the case's thread: {stalled:?}"
        );
        self.system.shutdown();
        let start = Instant::now();
        while virtual_clock::registered_actors() > self.actors_before {
            assert!(
                start.elapsed() < THREAD_END_HANG,
                "an actor outlived its system: {:?}",
                virtual_clock::registered_actor_names()
            );
            std::thread::sleep(Duration::from_millis(1));
        }
        findings
    }
}

/// `mad.toml`, its paths relative to `dir`.
fn load(dir: &Path) -> Project {
    Project::load(sil().join("mad.toml"))
        .expect("SIL/mad.toml loads")
        .relative_to(dir)
}

/// The number of times the states `seen` go from a high to a low.
fn falls(seen: &[NetState]) -> usize {
    let level = |state: &NetState| match state {
        NetState::Driven(level) | NetState::Pulled(level, _) => Some(*level),
        _ => None,
    };
    seen.windows(2)
        .filter(|pair| level(&pair[0]) == Some(Level::High) && level(&pair[1]) == Some(Level::Low))
        .count()
}

// ============================================================
// At rest: the inputs
// ============================================================

#[test]
fn the_inputs_at_rest() {
    behaviour!(Test {
        id: "mad-project.at-rest",
        covers: Some("SIL/mad.toml"),
        given: "the machine's project file, its host a serial port on the carrier's control port, \
                run 10.1 ms from power-on, past every supply's start-up",
    });
    expect!(
        "switches-inactive",
        "P19 to P21, the end switches' and the door's inputs, read low, the level the firmware \
         reads as inactive",
        "the end switches and the door rest closed, and current in a loop pulls its input low \
         through the loop's optocoupler"
    );
    expect!(
        "stops-inactive",
        "P16 to P18, the emergency stops' inputs, read high, the level the firmware reads as \
         inactive",
        "the emergency stops rest open, and an open loop lights no optocoupler, so each input \
         reads high with its stop wired or with none"
    );
    expect!(
        "power-present",
        "P22, the emergency-stop circuit's power input, reads low, the level the firmware reads \
         as a powered circuit",
        "current in the loop on J17 lights its optocoupler, which pulls the input low"
    );
    expect!(
        "enable-unreached",
        "while the chip runs its boot ROM, the drive's enable input reads high, the level that \
         enables the drive",
        "the ROM leaves the processor's enable pin released, the carrier has no pull-down on \
         it, and the servo isolator IC14 drives an open input's default high, which the enable \
         jumper on its default pads puts on the drive's enable"
    );
    expect!(
        "ready-unread",
        "P5, the firmware's drive-ready input, reads low while the drive holds its ready line \
         low",
        "IC14 carries the ready line to P5 without inverting it"
    );
    expect!(
        "receiver-over-range",
        "the run reports the line receiver U25's supply once, at 5 volts, above its \
         recommended 3.6 volts",
        "the carrier feeds its low-voltage AM26LV32 from the servo side's 5 volt rail"
    );
    let Some((dir, _)) = images("at-rest") else {
        return;
    };
    let mut project = load(&dir);
    project
        .set_component_option(
            "HOST",
            "path",
            dir.join("host.pty").to_str().expect("UTF-8"),
        )
        .expect("the file has a HOST");
    let rig = Rig::start(project, Bench::default());

    for net in ["EDGE.P19", "EDGE.P20", "EDGE.P21"] {
        assert_eq!(
            rig.level(net),
            Some(Level::Low),
            "{net}: {:?}",
            rig.state(net)
        );
    }
    for net in ["EDGE.P16", "EDGE.P17", "EDGE.P18"] {
        assert_eq!(
            rig.level(net),
            Some(Level::High),
            "{net}: {:?}",
            rig.state(net)
        );
    }
    assert_eq!(
        rig.level("EDGE.P22"),
        Some(Level::Low),
        "{:?}",
        rig.state("EDGE.P22")
    );
    assert_eq!(
        level_of(rig.state(SC_ENA)),
        Some(Level::High),
        "{:?}",
        rig.state(SC_ENA)
    );
    assert_eq!(
        rig.state("EDGE./MaD_Edge_Sheet3/SC_SRDY"),
        Some(NetState::Driven(Level::Low))
    );
    assert_eq!(
        rig.level("EDGE.P5"),
        Some(Level::Low),
        "{:?}",
        rig.state("EDGE.P5")
    );

    let findings = rig.finish();
    let u25 = findings.iter().filter(|finding| {
        matches!(finding, Finding::PinAboveRecommended { part, pin, volts, max, .. }
            if part == "EDGE.U25" && pin == "16" && (*volts - 5.0).abs() < 1e-9
                && (*max - 3.6).abs() < 1e-9)
    });
    assert_eq!(u25.count(), 1, "{findings:?}");
}

// ============================================================
// The firmware booted: the protocol over the control port
// ============================================================

/// The START instant: the module's reset releases at 2.5 ms (the AP62301
/// bucks' soft-start) and the chip starts 3 ms after.
const START_NS: u64 = AP62301_SOFT_START_NS + P2_RESTART_DELAY_NS;

/// Board time stage-1 takes a byte of the program, with room: it streams
/// the flash at about 3.84 µs a byte (`tests/boot.rs`, measured).
const STAGE1_NS_PER_BYTE: u64 = 4_000;

/// The board time between two of the host's requests while the firmware
/// has not answered, as the app's own runtime asks again after a timeout.
/// The host starts asking once stage-1 has streamed the program, before the
/// firmware's serial core takes the line; a request that lands before then,
/// or on a receiver still at the console's rate, would go unanswered
/// (inferred). On this file the first request, at 1.226 s, was answered at
/// 1.235 s (measured).
const RETRY_NS: u64 = 20_000_000;

/// The most board time the host asks for, from its first request: past
/// the firmware's start-up with room.
const ANSWER_WAIT_NS: u64 = 600_000_000;

/// The step the case hands the engine while it waits for an answer.
const ANSWER_STEP_NS: u64 = 1_000_000;

/// The firmware's MAIN channel rate (`HAL_serial_config.c`), on `P55`.
const MAIN_BAUD: f64 = 2_000_000.0;

/// The host's end of the line: the PTY `host-serial` made, which the case
/// writes, and a thread of the case's own reads into `received`. That thread
/// is no actor: it reads what the PTY holds and touches no clock.
struct HostPort {
    port: std::fs::File,
    received: Arc<Mutex<Vec<u8>>>,
    /// Where `received` ended at each request the case sent, and the
    /// request.
    sent: Vec<(usize, Vec<u8>)>,
}

impl HostPort {
    fn open(path: &Path) -> Self {
        let port = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(path)
            .expect("the host's PTY opens");
        let mut reader = port.try_clone().expect("the PTY's handle clones");
        let received = Arc::<Mutex<Vec<u8>>>::default();
        let sink = Arc::clone(&received);
        // The read ends, with an error or the end of the file, once the
        // run's shutdown closes the PTY.
        std::thread::spawn(move || {
            let mut buf = [0u8; 512];
            while let Ok(n @ 1..) = reader.read(&mut buf) {
                sink.lock()
                    .expect("the host's buffer is never poisoned")
                    .extend_from_slice(&buf[..n]);
            }
        });
        Self {
            port,
            received,
            sent: Vec::new(),
        }
    }

    fn received(&self) -> Vec<u8> {
        self.received
            .lock()
            .expect("the host's buffer is never poisoned")
            .clone()
    }

    /// Send `request`, keeping where `received` ended as it went.
    fn send(&mut self, request: Vec<u8>) {
        let at = self.received().len();
        self.port.write_all(&request).expect("the host writes");
        self.port.flush().expect("the host flushes");
        self.sent.push((at, request));
    }

    /// Send a READ request for `command`, as the app's runtime frames it.
    fn read(&mut self, command: u8) {
        self.send(protoemb_framing::build_read_frame(command));
    }

    /// Send a WRITE request for `command` carrying `data`, as the app's
    /// runtime frames it.
    fn write(&mut self, command: u8, data: &[u8]) {
        self.send(protoemb_framing::build_write_frame(command, data));
    }

    /// The first frame `pick` takes in what the host received after one of
    /// its requests from the `since`-th on, parsed from each request's
    /// instant: the bytes before a request (the firmware's boot line, at
    /// its console rate, or the answer to an earlier request) are not this
    /// request's answer, and a parser that took the boot line for a header
    /// could swallow the answer as a payload.
    fn first<T>(&self, since: usize, pick: impl Fn(ParsedFrame) -> Option<T>) -> Option<T> {
        let received = self.received();
        self.sent[since..].iter().find_map(|(at, _)| {
            FrameParser::new()
                .feed_bytes(&received[*at..])
                .into_iter()
                .find_map(&pick)
        })
    }

    /// The payload of the first data frame answering `command` after the
    /// requests from the `since`-th on.
    fn answer(&self, command: u8, since: usize) -> Option<Vec<u8>> {
        self.first(since, |frame| match frame {
            ParsedFrame::Data {
                command: answered,
                payload,
            } if answered == command => Some(payload),
            _ => None,
        })
    }

    /// The firmware's first answer to the write of `command` after the
    /// requests from the `since`-th on.
    fn outcome(&self, command: u8, since: usize) -> Option<Outcome> {
        self.first(since, |frame| outcome_of(&frame, command))
    }
}

/// How the firmware answered a write: acknowledged, or refused with a reason
/// (`protocol::NACK_REASONS`, by name).
type Outcome = Result<(), &'static str>;

/// `frame` as the answer to a write of `command`, if it is one.
fn outcome_of(frame: &ParsedFrame, command: u8) -> Option<Outcome> {
    match *frame {
        ParsedFrame::Ack(answered) if answered == command => Some(Ok(())),
        ParsedFrame::Nack {
            command: answered,
            reason,
        } if answered == command => Some(Err(protocol::NACK_REASONS
            .iter()
            .find(|(code, ..)| *code == reason)
            .map_or("a reason the protocol does not name", |(_, name, _)| name))),
        _ => None,
    }
}

/// The falls `bytes` make on an idle-high line, each framed 8N1: the start
/// bit low, the data least significant bit first, the stop bit high.
fn frame_falls(bytes: &[u8]) -> usize {
    let mut level = true;
    let mut falls = 0;
    for byte in bytes {
        let bits = std::iter::once(false)
            .chain((0..8).map(|bit| (byte >> bit) & 1 == 1))
            .chain(std::iter::once(true));
        for bit in bits {
            if level && !bit {
                falls += 1;
            }
            level = bit;
        }
    }
    falls
}

/// Read `command` until the firmware answers: a request, then another every
/// [`RETRY_NS`], stepping the board [`ANSWER_STEP_NS`] at a time, for at most
/// [`ANSWER_WAIT_NS`] from `rig`'s instant `at`. The answer's payload, and
/// the instant it was found. Only an answer after this call's own requests
/// counts.
fn ask(rig: &mut Rig, host: &mut HostPort, command: u8, mut at: u64) -> (Vec<u8>, u64) {
    let first = at;
    let since = host.sent.len();
    let mut next_request = at;
    loop {
        if at >= next_request {
            host.read(command);
            next_request = at + RETRY_NS;
        }
        step(rig, &mut at);
        if let Some(payload) = host.answer(command, since) {
            return (payload, at);
        }
        assert!(
            at - first < ANSWER_WAIT_NS,
            "no answer to command {command} after {} requests in {} ns of board time: the \
             host received {:02X?}; {}; {}",
            host.sent.len() - since,
            at - first,
            host.received(),
            rig.summary("HOST"),
            rig.summary_line("P2EC.U100", " cogs running; ")
        );
    }
}

/// Step the board [`ANSWER_STEP_NS`] from `at`, stopping the case if the
/// core has failed.
fn step(rig: &mut Rig, at: &mut u64) {
    virtual_clock::wait_virtual_ns(ANSWER_STEP_NS);
    *at += ANSWER_STEP_NS;
    if let Some(failure) = rig.failure("P2EC.U100") {
        panic!("the core failed at {at} ns: {failure}");
    }
}

/// The machine's state, read by [`ask`].
fn read_state(rig: &mut Rig, host: &mut HostPort, at: u64) -> (protocol::MachineState, u64) {
    let (state, at) = ask(rig, host, protocol::MSG_READ_STATE, at);
    let state = protocol::MachineState::decode(&state)
        .unwrap_or_else(|| panic!("the state's payload decodes: {state:02X?}"));
    (state, at)
}

/// Read the state every [`RETRY_NS`] from `at` until it reads unfaulted,
/// for at most [`ANSWER_WAIT_NS`]: the reading, and its instant.
fn settled(rig: &mut Rig, host: &mut HostPort, at: u64) -> (protocol::MachineState, u64) {
    let first = at;
    let mut at = at;
    loop {
        let (state, read_at) = read_state(rig, host, at);
        at = read_at;
        if state.faulted_reason == protocol::FaultedReason::None {
            return (state, at);
        }
        assert!(
            at - first < ANSWER_WAIT_NS,
            "the machine still reads faulted after {} ns of board time: {state:?}",
            at - first
        );
        while at - read_at < RETRY_NS {
            step(rig, &mut at);
        }
    }
}

/// Send the firmware one WRITE of `command` carrying `data`, and wait at
/// most [`ANSWER_WAIT_NS`] from `at` for its answer: whether it
/// acknowledged the write, and the instant it answered.
fn write(rig: &mut Rig, host: &mut HostPort, command: u8, data: &[u8], at: u64) -> (bool, u64) {
    let (outcome, at) = write_outcome(rig, host, command, data, at);
    (outcome.is_ok(), at)
}

/// [`write`], with the reason of a refusal.
fn write_outcome(
    rig: &mut Rig,
    host: &mut HostPort,
    command: u8,
    data: &[u8],
    at: u64,
) -> (Outcome, u64) {
    let first = at;
    let since = host.sent.len();
    let mut at = at;
    host.write(command, data);
    loop {
        step(rig, &mut at);
        if let Some(outcome) = host.outcome(command, since) {
            return (outcome, at);
        }
        assert!(
            at - first < ANSWER_WAIT_NS,
            "no answer to the write of command {command} in {} ns of board time: the host \
             received {:02X?}",
            at - first,
            host.received()
        );
    }
}

/// Ask the firmware to enable motion, once: whether it acknowledged the
/// request, and the instant it answered ([`write`]).
fn enable_motion(rig: &mut Rig, host: &mut HostPort, at: u64) -> (bool, u64) {
    write(rig, host, protocol::MSG_WRITE_MOTION_ENABLE, &[1], at)
}

/// Whether `program` holds `text` as a C string: its bytes, then a NUL.
fn holds_c_string(program: &[u8], text: &str) -> bool {
    let mut needle = text.as_bytes().to_vec();
    needle.push(0);
    program.windows(needle.len()).any(|window| window == needle)
}

#[test]
fn the_firmware_answers_the_host_on_the_control_port() {
    behaviour!(Test {
        id: "mad-project.protocol-on-j4",
        covers: Some("SIL/mad.toml"),
        given: "the firmware booted from flash, with a host on the carrier's control port that \
                reads the version until answered, reads the state until unfaulted, then enables \
                motion and reads the state again",
    });
    expect!(
        "version-answered",
        "the host receives a data frame answering the version read, its check byte intact",
        "the firmware's protocol channel receives on P53 and transmits on P55, which the \
         carrier's isolator carries to and from the control port"
    );
    expect!(
        "version-decodes",
        "the answer reads, by MaD's protocol, as a firmware version that the program carries \
         as text"
    );
    expect!(
        "requests-reach-p53",
        "the chip's own P53 falls once for every fall of every request the host sent"
    );
    expect!(
        "state-answered",
        "the host's state read is answered with a frame showing motion disabled and no test \
         running",
        "the firmware starts with motion off, and only the operator turns it on; a fault \
         holds motion off as well, so this reading also holds on a faulted machine"
    );
    expect!(
        "settles-unfaulted",
        "within 600 ms of board time of the first state read, the machine reads with no fault",
        "the cog manager reports every channel running from the second pass of its 100 ms \
         loop, and every input that faults the machine, the emergency-stop circuit's power \
         among them, rests at its inactive level"
    );
    expect!(
        "motion-enable-acknowledged",
        "the firmware acknowledges the request to enable motion",
        "a machine with no fault takes the operator's request to enable motion"
    );
    expect!(
        "motion-on",
        "a state read 20 ms after the acknowledgement reads motion enabled and no fault",
        "the control loop applies the request on its next tick, at 1 kHz"
    );
    expect!(
        "main-at-2m",
        "the core's summary gives the rate the firmware programmed on P55, within 0.1 percent \
         of 2 000 000 baud"
    );
    let Some((dir, program)) = images("protocol") else {
        return;
    };
    let pty = dir.join("host.pty");
    let mut project = load(&dir);
    project
        .set_component_option("HOST", "path", pty.to_str().expect("UTF-8"))
        .expect("the file has a HOST");
    let mut rig = Rig::start(project, Bench::default().probe("P53", "P2EC.J203.61"));
    let mut host = HostPort::open(&pty);

    // Stage-1 streams the program; the host starts asking after it.
    let streamed = START_NS + program.len() as u64 * STAGE1_NS_PER_BYTE;
    virtual_clock::wait_virtual_ns(streamed - SETTLE_NS);
    let (version, answered_at) = ask(
        &mut rig,
        &mut host,
        protocol::MSG_READ_FIRMWARE_VERSION,
        streamed,
    );
    let tries = host.sent.len();
    let version = protocol::FirmwareVersion::decode(&version)
        .unwrap_or_else(|| panic!("the version's payload decodes: {version:02X?}"))
        .version;
    assert!(
        !version.is_empty() && holds_c_string(&program, &version),
        "the firmware version {version:?} is a string the program holds"
    );

    let (state, state_at) = read_state(&mut rig, &mut host, answered_at);
    assert!(
        !state.motion_enabled && !state.test_running,
        "a machine just booted: {state:?}"
    );

    // A read in the firmware's first passes can answer a core fault: the
    // cog manager brings its channels up over two passes of its 100 ms
    // loop (`dev_cogManager.c`, `Main/MaD.c`).
    let (unfaulted, unfaulted_at) = settled(&mut rig, &mut host, state_at);
    let (acknowledged, acknowledged_at) = enable_motion(&mut rig, &mut host, unfaulted_at);
    assert!(
        acknowledged,
        "the firmware refused to enable motion at {acknowledged_at} ns, after the state \
         {unfaulted:?} at {unfaulted_at} ns"
    );
    let mut at = acknowledged_at;
    while at - acknowledged_at < RETRY_NS {
        step(&mut rig, &mut at);
    }
    let (enabled, enabled_at) = read_state(&mut rig, &mut host, at);
    assert!(
        enabled.motion_enabled && enabled.faulted_reason == protocol::FaultedReason::None,
        "the state after enabling motion: {enabled:?} at {enabled_at} ns"
    );
    let core: Vec<String> = rig
        .reports("P2EC.U100")
        .flat_map(|report| report.summary())
        .collect();
    let _ = writeln!(
        std::io::stderr(),
        "version {version:?} answered at {answered_at} ns after {tries} requests; state \
         {state:?} at {state_at} ns; unfaulted at {unfaulted_at} ns; motion enabled at \
         {acknowledged_at} ns, then {enabled:?} at {enabled_at} ns; {}; the core's summary: \
         {core:#?}",
        rig.summary("HOST"),
    );

    // Every request's last stop bit has crossed.
    virtual_clock::wait_virtual_ns(ANSWER_STEP_NS);
    let falls_sent: usize = host
        .sent
        .iter()
        .map(|(_, request)| frame_falls(request))
        .sum();
    assert_eq!(
        falls(&rig.seen("P53")),
        falls_sent,
        "the chip's P53 fell once for each fall of the host's {} requests",
        host.sent.len()
    );

    let core = rig.summary_line("P2EC.U100", " cogs running; ");
    let baud: f64 = core
        .split_once("P55 at ")
        .and_then(|(_, rest)| rest.split_once(" baud"))
        .and_then(|(baud, _)| baud.parse().ok())
        .unwrap_or_else(|| panic!("the core transmitted on P55: {core}"));
    assert!(
        (baud - MAIN_BAUD).abs() / MAIN_BAUD < 0.001,
        "P55 at {baud} baud: {core}"
    );
    rig.finish();
}

// ============================================================
// The encoder, turned by the drive
// ============================================================

/// The bench's drive on the processor's step, direction and enable pins
/// while the chip is held in reset: each a source behind embsim's stated
/// push-pull default, at the 3.3 V of the chip's bank supply. The carrier
/// carries them to the drive as it carries the firmware's: `IC14`, then the
/// line driver `U24` for step and direction, `JP1` for the enable.
const BENCH_HIGH_V: f64 = 3.3;

/// The module's card-edge fingers for the processor's enable, direction
/// and step pins, `P6`, `P7` and `P8` (read: `netlists/mad_edge.net`, `J3`
/// pins 34, 33 and 32; the module's `J203` lands on `J3` finger for finger).
const P6_FINGER: &str = "P2EC.J203.34";
const P7_FINGER: &str = "P2EC.J203.33";
const P8_FINGER: &str = "P2EC.J203.32";

/// The steps: the first rise 12.107 ms after the start, then one every
/// 2 ms, each 100 µs high, every instant off the converter pump's 250 µs
/// polls.
const FIRST_STEP_NS: u64 = 12_107_000;
const STEP_PERIOD_NS: u64 = 2_000_000;
const STEP_HIGH_NS: u64 = 100_000;
const STEPS: u64 = 8;
const _: () = assert!(FIRST_STEP_NS > SETTLE_NS);

/// The encoder is read every millisecond, half a millisecond off each step,
/// from before the first step until 150 ms after it. The drive folds its
/// steps into the carriage at a 1 ms observation, through a 20 ms velocity
/// lag (embsim's `StepperMotor`), so the carriage comes to rest well inside
/// the window, and at the drive's 500 steps a second it moves less than a
/// count between two reads.
const FIRST_READ_NS: u64 = FIRST_STEP_NS + 500_000;
const READ_EVERY_NS: u64 = 1_000_000;
const READS: u64 = 150;
const _: () = assert!(!FIRST_READ_NS.is_multiple_of(PUMP_POLL_VIRTUAL_US * 1_000));

fn source(steps: Vec<Step>) -> Box<dyn Component> {
    Box::new(ScriptedSource::new(DEFAULT_PUSH_PULL_IMPEDANCE, steps).expect("a valid source"))
}

/// A source at 0 V from the start.
fn held_low() -> Box<dyn Component> {
    source(vec![Step {
        at_ns: 0,
        volts: 0.0,
    }])
}

/// A source at [`BENCH_HIGH_V`] from the start.
fn held_high() -> Box<dyn Component> {
    source(vec![Step {
        at_ns: 0,
        volts: BENCH_HIGH_V,
    }])
}

/// The processor's drive pins from the bench: the drive enabled (its enable
/// is active high) and forward (direction low) from the start, and
/// [`STEPS`] steps; and the chip held in reset from the debug header's
/// `RESn` (`J1.3`), so the processor runs nothing while the bench turns the
/// drive: its pads, `P6` to `P10` among them, rest released, as they do
/// while its ROM runs.
fn bench_drive(bench: Bench) -> Bench {
    let mut steps = vec![Step {
        at_ns: 0,
        volts: 0.0,
    }];
    for k in 0..STEPS {
        let rise = FIRST_STEP_NS + k * STEP_PERIOD_NS;
        steps.push(Step {
            at_ns: rise,
            volts: BENCH_HIGH_V,
        });
        steps.push(Step {
            at_ns: rise + STEP_HIGH_NS,
            volts: 0.0,
        });
    }
    bench
        .component("BENCH_RESET", held_low(), "OUT", "EDGE.J1.3")
        .component("BENCH_ENA", held_high(), "OUT", P6_FINGER)
        .component("BENCH_DIR", held_low(), "OUT", P7_FINGER)
        .component("BENCH_STEP", source(steps), "OUT", P8_FINGER)
}

/// The encoder connector's four legs, as `J20` carries them to `U25`:
/// `A+` (`J20.1`, `1A`), `A-` (`J20.2`, `1B`), `B+` (`J20.3`, `2A`) and
/// `B-` (`J20.4`, `2B`) (read: `netlists/mad_edge.net`).
const LEGS: [&str; 4] = [
    "EDGE./MaD_Edge_Sheet3/A+",
    "EDGE./MaD_Edge_Sheet3/A-",
    "EDGE./MaD_Edge_Sheet3/B+",
    "EDGE./MaD_Edge_Sheet3/B-",
];

/// One read of the encoder: its count, what `P9` and `P10` read, and what
/// its four legs on `J20` read, in [`LEGS`]' order.
#[derive(Debug, Clone, Copy)]
struct Read {
    count: i64,
    p9: Option<Level>,
    p10: Option<Level>,
    legs: [Option<NetState>; 4],
}

/// Read the encoder every millisecond through the bench's steps and the
/// carriage coming to rest: the first read, then each read whose count
/// differs from the one before it.
fn walk(rig: &mut Rig) -> Vec<Read> {
    let read = |rig: &mut Rig| Read {
        count: rig.encoder_count(),
        p9: rig.level("EDGE.P9"),
        p10: rig.level("EDGE.P10"),
        legs: LEGS.map(|net| rig.state(net)),
    };
    let mut seen = vec![read(rig)];
    let mut at = SETTLE_NS;
    for k in 0..READS {
        let deadline = FIRST_READ_NS + k * READ_EVERY_NS;
        virtual_clock::wait_virtual_ns(deadline - at);
        at = deadline;
        let now = read(rig);
        if now.count != seen.last().expect("one read at least").count {
            seen.push(now);
        }
    }
    seen
}

/// The encoder's channels `(A, B)` at a count: the Gray sequence with `A`
/// leading `B` as the count rises, the order embsim's `QuadratureEncoder`
/// takes by default (`models/src/machine/quadrature_encoder.rs`, its
/// `phase`) and `mad-machine` keeps. The firmware reads `A` on `P9` and `B`
/// on `P10` (`HW_PIN_SERVO_ENCODER_A`/`_B`, `HW_pins.h`).
fn channels(count: i64) -> (Level, Level) {
    match count.rem_euclid(4) {
        0 => (Level::Low, Level::Low),
        1 => (Level::High, Level::Low),
        2 => (Level::High, Level::High),
        _ => (Level::Low, Level::High),
    }
}

fn opposite(level: Level) -> Level {
    match level {
        Level::Low => Level::High,
        Level::High => Level::Low,
    }
}

/// The level a leg reads: driven or pulled, or a solved voltage read
/// through the engine's own net-level pair, JESD8C.01's 3.3 V LVCMOS
/// `V_IL`/`V_IH`, as the probes read; `None` for anything else. The
/// encoder's legs solve to voltages: each leg's drive into the receiver's
/// inputs.
fn level_of(state: Option<NetState>) -> Option<Level> {
    match state {
        Some(NetState::Driven(level) | NetState::Pulled(level, _)) => Some(level),
        Some(NetState::Analog(volts)) if volts <= V_IL => Some(Level::Low),
        Some(NetState::Analog(volts)) if volts >= V_IH => Some(Level::High),
        _ => None,
    }
}

/// The chip stayed in reset the whole walk: the package's summary says the
/// core is held, never started.
fn assert_held_in_reset(rig: &mut Rig) {
    let package = rig.summary_line("P2EC.U100", "core \"mad-p2iss\": ");
    assert!(package.contains(": held in reset"), "{package}");
}

/// The drive's steps commanded, from the machine's summary.
fn steps_commanded(rig: &mut Rig) -> i64 {
    let summary = rig.summary("MACHINE");
    summary
        .split_once(" steps commanded")
        .and_then(|(head, _)| head.rsplit(", ").next())
        .and_then(|steps| steps.parse().ok())
        .unwrap_or_else(|| panic!("the machine's summary gives its steps: {summary}"))
}

/// `U25`'s pairs the run reported as read inside their band, as `(pin,
/// inverting)`, each with the fail-safe high it took.
fn u25_pairs_reported(findings: &[Finding]) -> Vec<(String, String)> {
    findings
        .iter()
        .filter_map(|finding| match finding {
            Finding::PairInBand {
                part,
                pin,
                inverting,
                output,
                ..
            } => {
                assert_eq!(part, "EDGE.U25", "{finding}");
                assert_eq!(*output, Level::High, "{finding}");
                Some((pin.clone(), inverting.clone()))
            }
            _ => None,
        })
        .collect()
}

#[test]
fn the_encoders_pairs_reach_p9_and_p10() {
    behaviour!(Test {
        id: "mad-project.encoder-pairs",
        covers: Some("SIL/mad.toml"),
        given: "the machine's project file, a debug-header source holding the chip in reset, \
                and bench sources on its step, direction and enable pins giving the drive eight \
                forward steps",
    });
    expect!(
        "one-count-a-step",
        "the encoder passes through every count and comes to rest one count a step on, as \
         many as the drive was given",
        "the drive follows its steps through a 20 ms velocity lag, so the carriage comes to \
         rest after the last step"
    );
    expect!(
        "quadrature-on-p9-p10",
        "at every count P9 carries the encoder's A channel and P10 its B channel, so P9 leads \
         P10 while the drive steps forward",
        "the carrier's line receiver reads each of the encoder's pairs as a valid level and \
         the isolator after it passes the level to the module, neither inverting it"
    );
    expect!(
        "pairs-wired",
        "at every count each pair's plus leg on the carrier's encoder connector carries its \
         channel's level and its minus leg the opposite level",
        "the encoder drives both legs of each pair, and the jumpers that would ground the minus \
         legs are open"
    );
    expect!(
        "pairs-silent",
        "no pair of the line receiver is reported inside its band"
    );
    let Some((dir, _)) = images("encoder-pairs") else {
        return;
    };
    let mut project = load(&dir);
    project
        .set_component_option(
            "HOST",
            "path",
            dir.join("host.pty").to_str().expect("UTF-8"),
        )
        .expect("the file has a HOST");
    let mut rig = Rig::start(project, bench_drive(Bench::default()));
    let read = walk(&mut rig);
    let counts: Vec<i64> = read.iter().map(|at| at.count).collect();
    assert_eq!(counts, (0..=8).collect::<Vec<i64>>(), "{read:?}");
    assert_eq!(steps_commanded(&mut rig), 8, "{}", rig.summary("MACHINE"));
    assert_held_in_reset(&mut rig);
    for at in &read {
        let (a, b) = channels(at.count);
        assert_eq!(
            (at.p9, at.p10),
            (Some(a), Some(b)),
            "P9 and P10 at count {}: {read:?}",
            at.count
        );
        assert_eq!(
            at.legs.map(level_of),
            [Some(a), Some(opposite(a)), Some(b), Some(opposite(b))],
            "J20's legs at count {}: {:?}",
            at.count,
            at.legs
        );
    }
    let findings = rig.finish();
    assert!(u25_pairs_reported(&findings).is_empty(), "{findings:?}");
}

#[test]
fn the_machines_open_collector_encoder_sticks_p9_and_p10_high() {
    behaviour!(Test {
        id: "mad-project.open-collector-encoder",
        covers: Some("SIL/mad.toml"),
        given: "the machine's real NPN open-collector encoder on the encoder connector's + \
                legs, ground jumpers closed, a debug-header bench source holding the chip in \
                reset, and the drive given eight forward steps",
    });
    expect!(
        "one-count-a-step",
        "the encoder passes through every count and comes to rest one count a step on, as \
         many as the drive was given"
    );
    expect!(
        "stuck-high",
        "P9 and P10 read high at every count",
        "the carrier has no pull-up on the + legs: a released output rests at the line \
         receiver's own input bias, a valid high against the grounded - leg, and a sinking \
         one leaves the pair no difference, which the AM26LV32 reads as its fail-safe high"
    );
    expect!(
        "pairs-reported",
        "the run reports the line receiver's A and B pairs (pins 2 and 1, pins 6 and 7) once \
         each inside their band, outputs high",
        "the AM26LV32's datasheet guarantees no level for a pair within 0.2 volts with a \
         common-mode voltage applied"
    );
    let Some((dir, _)) = images("open-collector") else {
        return;
    };
    // mad.toml's three changes for the open collector: the output stage,
    // no wire on the - legs (the stage has none), and JP2 and JP3 closed.
    let mut text = replaced(
        &mad_toml(),
        "\nencoder_output = \"rs422\"\n",
        "\nencoder_output = \"npn-open-collector\"\n",
    );
    for leg in [
        "MACHINE.ENC_A-\"\nto = \"EDGE.J20.2",
        "MACHINE.ENC_B-\"\nto = \"EDGE.J20.4",
    ] {
        text = replaced(&text, &format!("[[wire]]\nfrom = \"{leg}\"\n"), "");
    }
    text.push_str(
        "\n[[jumper]]\npart = \"EDGE.JP2\"\nstate = \"closed\"\n\n\
         [[jumper]]\npart = \"EDGE.JP3\"\nstate = \"closed\"\n",
    );
    let mut project = Project::parse(&text)
        .expect("the open-collector file is a project")
        .relative_to(&dir);
    project
        .set_component_option(
            "HOST",
            "path",
            dir.join("host.pty").to_str().expect("UTF-8"),
        )
        .expect("the file has a HOST");
    let mut rig = Rig::start(project, bench_drive(Bench::default()));
    let read = walk(&mut rig);
    let counts: Vec<i64> = read.iter().map(|at| at.count).collect();
    assert_eq!(counts, (0..=8).collect::<Vec<i64>>(), "{read:?}");
    assert_eq!(steps_commanded(&mut rig), 8, "{}", rig.summary("MACHINE"));
    assert_held_in_reset(&mut rig);
    for at in &read {
        assert_eq!(
            (at.p9, at.p10),
            (Some(Level::High), Some(Level::High)),
            "at count {}: {read:?}",
            at.count
        );
    }
    let findings = rig.finish();
    let pair = |pin: &str, inverting: &str| (pin.to_string(), inverting.to_string());
    assert_eq!(
        u25_pairs_reported(&findings),
        [pair("2", "1"), pair("6", "7")],
        "{findings:?}"
    );
}

// ============================================================
// The drive takes the firmware's lines
// ============================================================

/// The drive's enable input, `J21.7`, from `JP1`'s common pad.
const SC_ENA: &str = "EDGE./MaD_Edge_Sheet3/SC_ENA";

/// Encoder counts, and drive steps, a millimetre: `mad-machine`'s scale.
const COUNTS_PER_MM: i64 = mad_catalog::machine::STEPS_PER_MM as i64;

/// The firmware's In-Position Window on this machine: a commanded position
/// counts as reached within this many encoder counts of it. The default
/// profile's 1 um at 8192 counts/mm (`servoInPositionWindow`,
/// `Firmware/MaDCore/src/DEV/Config/dev_nvram_config.c`; `inPositionWindow`,
/// `Firmware/MaDCore/src/DEV/dev_servo.c`).
const IN_POSITION_WINDOW_COUNTS: i64 = 8;

/// The jogs, in micrometres, as the app sends them (`manualMove`,
/// `Software/Control/src/device/DeviceSession.worker.ts`: incremental
/// positioning, then a rapid move by the distance), at 5 mm/s.
const JOG_FORWARD_UM: i32 = 500;
const JOG_BACK_UM: i32 = -250;
const JOG_SPEED_UM_S: i32 = 5_000;

/// The carriage is at rest once the encoder's count has not changed for
/// this long; a jog gets at most [`JOG_WAIT_NS`] to come to rest.
const REST_NS: u64 = 50_000_000;
const JOG_WAIT_NS: u64 = 3_000_000_000;

/// Board time the firmware gets to carry a change of motion enable to the
/// drive's enable input: its control loop's 1 kHz tick and the servo loop's,
/// with room.
const ENABLE_WAIT_NS: u64 = 100_000_000;

/// Step the board from `at` until `net` reads `level`, for at most
/// [`ENABLE_WAIT_NS`]: the instant it did.
fn until_level(rig: &mut Rig, net: &str, level: Level, at: u64) -> u64 {
    let first = at;
    let mut at = at;
    while level_of(rig.state(net)) != Some(level) {
        assert!(
            at - first < ENABLE_WAIT_NS,
            "{net} still reads {:?} {} ns after the motion enable changed; {}",
            rig.state(net),
            at - first,
            rig.summary("MACHINE")
        );
        step(rig, &mut at);
    }
    at
}

/// A move record: `g` to (or by) `x` micrometres at `f` micrometres a second.
fn record(g: protocol::GCode, x: i32, f: i32) -> protocol::Move {
    protocol::Move { g, x, f, p: 0 }
}

/// Send a jog of `um` at `um_s` as the app does, both writes acknowledged:
/// the instant the second was.
fn send_jog(rig: &mut Rig, host: &mut HostPort, um: i32, um_s: i32, at: u64) -> u64 {
    let mut at = at;
    for mv in [
        record(protocol::GCode::Incremental, 0, 0),
        record(protocol::GCode::RapidMove, um, um_s),
    ] {
        let (acknowledged, answered) =
            write(rig, host, protocol::MSG_WRITE_MANUAL_MOVE, &mv.encode(), at);
        assert!(acknowledged, "the firmware refused {mv:?} at {answered} ns");
        at = answered;
    }
    at
}

/// Jog the carriage by `um` as the app does, both writes acknowledged, and
/// step the board until the encoder comes to rest: its count, and the
/// instant.
fn jog(rig: &mut Rig, host: &mut HostPort, um: i32, at: u64) -> (i64, u64) {
    jog_at(rig, host, um, JOG_SPEED_UM_S, JOG_WAIT_NS, at)
}

/// [`jog`] at `um_s` micrometres a second, the carriage at rest within
/// `wait_ns`.
fn jog_at(
    rig: &mut Rig,
    host: &mut HostPort,
    um: i32,
    um_s: i32,
    wait_ns: u64,
    at: u64,
) -> (i64, u64) {
    jog_resting(rig, host, um, um_s, wait_ns, REST_NS, at)
}

/// [`jog_at`], the carriage at rest once its encoder has held one count for
/// `rest_ns`.
fn jog_resting(
    rig: &mut Rig,
    host: &mut HostPort,
    um: i32,
    um_s: i32,
    wait_ns: u64,
    rest_ns: u64,
    at: u64,
) -> (i64, u64) {
    let at = send_jog(rig, host, um, um_s, at);
    until_rest(rig, wait_ns, rest_ns, at)
}

/// Step the board from `at` until the encoder has held one count for
/// `rest_ns`, for at most `wait_ns`: the count, and the instant.
fn until_rest(rig: &mut Rig, wait_ns: u64, rest_ns: u64, at: u64) -> (i64, u64) {
    let first = at;
    let mut at = at;
    let (mut count, mut since) = (rig.encoder_count(), at);
    loop {
        step(rig, &mut at);
        let now = rig.encoder_count();
        if now != count {
            (count, since) = (now, at);
        } else if at - since >= rest_ns {
            return (count, at);
        }
        assert!(
            at - first < wait_ns,
            "the carriage was still moving after {} ns: {}",
            at - first,
            rig.summary("MACHINE")
        );
    }
}

#[test]
fn the_firmware_jogs_the_carriage() {
    behaviour!(Test {
        id: "mad-project.ic14-fixed-jog",
        covers: Some("SIL/mad.toml"),
        given: "the machine's project file with the firmware booted; a host enables motion, \
                jogs 0.5 mm forward and 0.25 mm back, then disables motion",
    });
    expect!(
        "disabled-at-rest",
        "before motion is enabled, the processor's enable pin and the drive's enable input \
         both read low, the level that disables the drive",
        "the firmware drives the enable pin low from start-up, and the isolator carries it to \
         the drive with the carrier's enable jumper on its default pads"
    );
    expect!(
        "enable-held",
        "once motion is enabled, the processor's enable pin and the drive's enable input both \
         read high, the level that enables the drive",
        "the drive's enable is energized = enabled, and the firmware's servo loop drives the \
         pin from the motion enable"
    );
    expect!(
        "disable-drops-enable",
        "once motion is disabled after the jogs, the drive's enable input reads low again"
    );
    expect!(
        "ready-on-p5",
        "P5, the firmware's drive-ready input, reads low, the level the drive holds its ready \
         line at"
    );
    expect!(
        "jog-forward",
        "the forward jog brings the encoder to rest within the firmware's 8-count \
         In-Position Window of the position it commanded",
        "the step and direction lines reach the drive through the isolator and the line \
         driver, and the firmware closes its loop on the encoder"
    );
    expect!(
        "jog-back",
        "the jog back brings the encoder to rest within the same window of the position it \
         commanded, 0.25 mm forward of the start"
    );
    expect!(
        "no-stall",
        "a state read after both jogs reads motion still enabled and no fault",
        "the firmware latches a servo stall when it commands motion that the encoder does not \
         show"
    );
    expect!(
        "ground-returned",
        "the run reports neither the servo isolator's drive-side ground nor the drive side's \
         return as a power net no source reaches"
    );
    let Some((dir, program)) = images("jog") else {
        return;
    };
    let pty = dir.join("host.pty");
    let mut project = load(&dir);
    project
        .set_component_option("HOST", "path", pty.to_str().expect("UTF-8"))
        .expect("the file has a HOST");
    let mut rig = Rig::start(project, Bench::default());
    let mut host = HostPort::open(&pty);

    let streamed = START_NS + program.len() as u64 * STAGE1_NS_PER_BYTE;
    virtual_clock::wait_virtual_ns(streamed - SETTLE_NS);
    let (_, answered_at) = ask(
        &mut rig,
        &mut host,
        protocol::MSG_READ_FIRMWARE_VERSION,
        streamed,
    );
    let (unfaulted, unfaulted_at) = settled(&mut rig, &mut host, answered_at);
    let rest_ena = rig.state(SC_ENA);
    let rest_p6 = rig.state("EDGE.P6");
    let (acknowledged, acknowledged_at) = enable_motion(&mut rig, &mut host, unfaulted_at);
    assert!(
        acknowledged,
        "the firmware refused to enable motion at {acknowledged_at} ns, after {unfaulted:?}"
    );
    let enabled_at = until_level(&mut rig, SC_ENA, Level::High, acknowledged_at);
    let ena = rig.state(SC_ENA);
    let p5 = rig.level("EDGE.P5");
    let p6 = rig.state("EDGE.P6");

    let start = rig.encoder_count();
    let (forward, forward_at) = jog(&mut rig, &mut host, JOG_FORWARD_UM, enabled_at);
    let (back, back_at) = jog(&mut rig, &mut host, JOG_BACK_UM, forward_at);
    let (state, state_at) = read_state(&mut rig, &mut host, back_at);
    let (disabled, disabled_ack_at) = write(
        &mut rig,
        &mut host,
        protocol::MSG_WRITE_MOTION_ENABLE,
        &[0],
        state_at,
    );
    assert!(
        disabled,
        "the firmware refused to disable motion at {disabled_ack_at} ns"
    );
    let disabled_at = until_level(&mut rig, SC_ENA, Level::Low, disabled_ack_at);
    let _ = writeln!(
        std::io::stderr(),
        "at rest: SC_ENA {rest_ena:?}, P6 {rest_p6:?}; motion enabled at {enabled_at} ns: \
         SC_ENA {ena:?}, P5 {p5:?}, P6 {p6:?}; encoder {start} at the start, {forward} at \
         {forward_at} ns, {back} at {back_at} ns; {state:?} at {state_at} ns; SC_ENA low again \
         at {disabled_at} ns; {}",
        rig.summary("MACHINE")
    );

    assert_eq!(
        level_of(rest_p6),
        Some(Level::Low),
        "P6 at rest: {rest_p6:?}"
    );
    assert_eq!(
        level_of(rest_ena),
        Some(Level::Low),
        "SC_ENA at rest: {rest_ena:?}"
    );
    assert_eq!(level_of(p6), Some(Level::High), "P6 enabled: {p6:?}");
    assert_eq!(level_of(ena), Some(Level::High), "SC_ENA enabled: {ena:?}");
    assert_eq!(p5, Some(Level::Low), "P5: {:?}", rig.state("EDGE.P5"));
    let to_counts = |um: i32| i64::from(um) * COUNTS_PER_MM / 1_000;
    let forward_target = start + to_counts(JOG_FORWARD_UM);
    assert!(
        (forward - forward_target).abs() <= IN_POSITION_WINDOW_COUNTS,
        "the forward jog came to rest at {forward}, against {forward_target}"
    );
    let back_target = forward_target + to_counts(JOG_BACK_UM);
    assert!(
        (back - back_target).abs() <= IN_POSITION_WINDOW_COUNTS,
        "the jog back came to rest at {back}, against {back_target}"
    );
    assert!(
        state.motion_enabled && state.faulted_reason == protocol::FaultedReason::None,
        "the state after the jogs: {state:?}"
    );
    let findings = rig.finish();
    // Neither the drive side's return nor any net named after IC14's pins is
    // unsourced.
    let unsourced: Vec<&Finding> = findings
        .iter()
        .filter(|finding| {
            matches!(finding, Finding::PowerNetUnsourced { net }
                if net.contains("IC14") || net == "EDGE./MaD_Edge_Sheet3/EN_GND")
        })
        .collect();
    assert!(unsourced.is_empty(), "{unsourced:?}");
}

// ============================================================
// The firmware's limits: travel, overload, the emergency stop
// ============================================================

/// The card in the module's socket.
#[derive(Default)]
struct Card {
    /// What it holds, in place of the card `make sd-image` writes.
    image: Option<Vec<u8>>,
    /// How long it is busy after each block it takes, as the `sd-card` kind's
    /// `write_busy` is written; none when it is not given.
    write_busy: Option<&'static str>,
}

/// The machine's project with the firmware booted and motion enabled, as
/// [`the_firmware_jogs_the_carriage`] brings it up: the rig, the host's
/// port, and the instant the drive's enable input read high. `machine` sets
/// options of the machine's kind (`machine.rs`, "Options"). `None`, having
/// said why, without the program.
fn booted_with_motion(
    case: &str,
    bench: Bench,
    card: Card,
    machine: &[(&str, f64)],
) -> Option<(Rig, HostPort, u64)> {
    let (dir, program) = images(case)?;
    if let Some(image) = card.image {
        std::fs::write(dir.join("build").join("sd.img"), image).expect("sd.img is writable");
    }
    let mut text = mad_toml();
    if let Some(busy) = card.write_busy {
        let image = "image = \"build/sd.img\"\n";
        text = replaced(&text, image, &format!("{image}write_busy = \"{busy}\"\n"));
    }
    let pty = dir.join("host.pty");
    let mut project = Project::parse(&text)
        .expect("mad.toml is a project")
        .relative_to(&dir);
    project
        .set_component_option("HOST", "path", pty.to_str().expect("UTF-8"))
        .expect("the file has a HOST");
    for &(option, value) in machine {
        project
            .set_component_option("MACHINE", option, value)
            .expect("the file has a MACHINE");
    }
    let mut rig = Rig::start(project, bench);
    let mut host = HostPort::open(&pty);

    let streamed = START_NS + program.len() as u64 * STAGE1_NS_PER_BYTE;
    virtual_clock::wait_virtual_ns(streamed - SETTLE_NS);
    let (_, answered_at) = ask(
        &mut rig,
        &mut host,
        protocol::MSG_READ_FIRMWARE_VERSION,
        streamed,
    );
    let (unfaulted, unfaulted_at) = settled(&mut rig, &mut host, answered_at);
    let (acknowledged, acknowledged_at) = enable_motion(&mut rig, &mut host, unfaulted_at);
    assert!(
        acknowledged,
        "the firmware refused to enable motion at {acknowledged_at} ns, after {unfaulted:?}"
    );
    let enabled_at = until_level(&mut rig, SC_ENA, Level::High, acknowledged_at);
    Some((rig, host, enabled_at))
}

/// Step the board from `at` to `until`.
fn step_until(rig: &mut Rig, at: &mut u64, until: u64) {
    while *at < until {
        step(rig, at);
    }
}

/// The firmware's live sample, read by [`ask`].
fn read_sample(rig: &mut Rig, host: &mut HostPort, at: u64) -> (protocol::Sample, u64) {
    let (sample, at) = ask(rig, host, protocol::MSG_READ_SAMPLE, at);
    let sample = protocol::Sample::decode(&sample)
        .unwrap_or_else(|| panic!("the sample's payload decodes: {sample:02X?}"));
    (sample, at)
}

/// Encoder counts for `mm` millimetres of carriage travel.
fn counts(mm: f64) -> i64 {
    (mm * COUNTS_PER_MM as f64).round() as i64
}

/// The jog onto the upper travel limit: 15 mm toward it at the profile's
/// full 50 mm/s, from where homing leaves the carriage, 5 mm short of the
/// switch, so the carriage is at full speed when the switch opens (2.1 mm to
/// reach it at 600 mm/s²). It ends at 15 mm on the homed axis, inside the
/// travel: before homing the travel ends at the position the machine powered
/// up at, 10 mm short of the switch, and the firmware refuses a jog past it.
const ONTO_THE_LIMIT_UM: i32 = -15_000;
const FULL_SPEED_UM_S: i32 = 50_000;

/// How far past the switch the carriage may come to rest. The firmware
/// brakes its trajectory at the profile's 600 mm/s², 2.1 mm from 50 mm/s;
/// the trajectory is 1 mm ahead of the carriage when the switch opens (the
/// drive's 20 ms lag at 50 mm/s); and the switch's loop and the control
/// tick take a few milliseconds to be read: 3.36 mm measured, 4.5 mm with
/// room, and short of the 5 mm the jog would go past the switch if nothing
/// stopped it.
const LIMIT_OVERRUN_MM: f64 = 4.5;

/// The profile's homing figures (`dev_nvram_config.c`): the position homing
/// defines at the switch, 25 mm, and the distance it backs off, 5 mm.
const JAW_OFFSET_MM: f64 = 25.0;
const HOMING_OFFSET_MM: f64 = 5.0;

/// The board time homing may take from the limit: the move off the switch,
/// the approach, the firmware's 1 s pause on the switch and the 5 mm back
/// off at 10 mm/s, about 2.5 s; 8 s with room.
const HOMING_WAIT_NS: u64 = 8_000_000_000;

/// Where homing leaves the carriage, against where the switch opens plus
/// the back-off: within the approach's own overrun at the homing speed,
/// since the firmware takes its reference where the carriage comes to rest
/// (10 mm/s: 0.08 mm of braking, the drive's 0.2 mm lag and the read of the
/// switch; 0.47 mm measured), 0.8 mm with room. A reference taken where the
/// carriage stood after the full-speed jog would be out by that jog's
/// overrun as well, over 3 mm.
const HOMED_WITHIN_MM: f64 = 0.8;

/// Home the machine: the position the firmware reports with the carriage at
/// rest where homing leaves it, and the instant that was read.
fn home(rig: &mut Rig, host: &mut HostPort, at: u64) -> (i32, u64) {
    let command = protocol::Move {
        g: protocol::GCode::Home,
        x: 0,
        f: 0,
        p: 0,
    };
    let (acknowledged, mut at) = write(
        rig,
        host,
        protocol::MSG_WRITE_MANUAL_MOVE,
        &command.encode(),
        at,
    );
    assert!(acknowledged, "the firmware refused {command:?} at {at} ns");
    let homing_from = at;
    let homed_nm = ((JAW_OFFSET_MM + HOMING_OFFSET_MM) * 1e6) as i32;
    let (mut count, mut since) = (rig.encoder_count(), at);
    let reported = loop {
        let (sample, read_at) = read_sample(rig, host, at);
        at = read_at;
        let now = rig.encoder_count();
        if now != count {
            (count, since) = (now, at);
        }
        if (sample.machine_position - homed_nm).abs() < 50_000 && at - since >= REST_NS {
            break sample.machine_position;
        }
        assert!(
            at - homing_from < HOMING_WAIT_NS,
            "homing had not finished {} ns after it was asked for: the firmware reports \
             {} nm; {}",
            at - homing_from,
            sample.machine_position,
            rig.summary("MACHINE")
        );
        step_until(rig, &mut at, read_at + 10_000_000);
    };
    (reported, at)
}

#[test]
fn the_firmware_holds_the_carriage_to_the_upper_travel_limit_and_homes_off_it() {
    behaviour!(Test {
        id: "mad-project.upper-travel-limit",
        covers: Some("SIL/mad.toml"),
        given: "the machine's project file, homed, motion enabled; a host jogs 15 mm at \
                50 mm/s toward the upper travel limit 5 mm away, then 1 mm further, 1 mm back, \
                and homes again",
    });
    expect!(
        "stops-at-the-limit",
        "the first jog comes to rest within 4.5 mm past the point where the switch opens, \
         short of the 15 mm it was sent",
        "the firmware stops a move that is heading into a travel limit when the limit goes \
         active, and brakes at the profile's acceleration"
    );
    expect!(
        "restricted-not-faulted",
        "a state read there gives the upper endstop as the restriction, with motion still \
         enabled and no fault"
    );
    expect!(
        "refuses-further",
        "the jog further toward the limit is acknowledged and moves the carriage nowhere",
        "a move deeper into an active limit is never sent to the drive"
    );
    expect!(
        "moves-away",
        "the jog away moves the carriage its 1 mm",
        "away is the way off a limit"
    );
    expect!(
        "homes-to-the-switch",
        "homing from the open switch leaves the carriage 5 mm below where the switch opens, \
         to within 0.8 mm, and the firmware reporting 30 mm",
        "homing first moves off a switch that is already active and takes its reference \
         where the switch goes active on the approach; taken where the carriage stood, it \
         would be out by the 3 mm the full-speed jog overran"
    );
    let Some((mut rig, mut host, enabled_at)) =
        booted_with_motion("upper-limit", Bench::default(), Card::default(), &[])
    else {
        return;
    };
    let switch = counts(mad_catalog::machine::UPPER_MM);

    let (_, homed_at) = home(&mut rig, &mut host, enabled_at);
    let (stopped, stopped_at) = jog_at(
        &mut rig,
        &mut host,
        ONTO_THE_LIMIT_UM,
        FULL_SPEED_UM_S,
        JOG_WAIT_NS,
        homed_at,
    );
    let (at_limit, at_limit_at) = read_state(&mut rig, &mut host, stopped_at);
    let (further, further_at) = jog(&mut rig, &mut host, -1_000, at_limit_at);
    let (away, away_at) = jog(&mut rig, &mut host, 1_000, further_at);

    let (reported, at) = home(&mut rig, &mut host, away_at);
    let homed = rig.encoder_count();
    let (after, after_at) = read_state(&mut rig, &mut host, at);
    let _ = writeln!(
        std::io::stderr(),
        "the switch opens at {switch} counts; the jog onto it came to rest at {stopped} at \
         {stopped_at} ns, {at_limit:?}; the jog further at {further}, the jog away at {away}; \
         homed at {homed} counts, the firmware reporting {reported} nm, {after:?} at \
         {after_at} ns; {}",
        rig.summary("MACHINE")
    );
    rig.finish();

    assert!(
        stopped < switch && stopped > switch - counts(LIMIT_OVERRUN_MM),
        "the jog onto the limit came to rest at {stopped}; the switch opens at {switch}"
    );
    assert!(
        at_limit.restricted_reason == protocol::RestrictedReason::UpperEndstop
            && at_limit.motion_enabled
            && at_limit.faulted_reason == protocol::FaultedReason::None,
        "the state at the limit: {at_limit:?}"
    );
    assert!(
        (further - stopped).abs() <= IN_POSITION_WINDOW_COUNTS,
        "the jog further toward the limit moved the carriage from {stopped} to {further}"
    );
    assert!(
        (away - (further + counts(1.0))).abs() <= 3 * IN_POSITION_WINDOW_COUNTS,
        "the jog away came to rest at {away}, from {further}"
    );
    let expected = switch + counts(HOMING_OFFSET_MM);
    assert!(
        (homed - expected).abs() <= counts(HOMED_WITHIN_MM),
        "homing left the carriage at {homed}, against {expected}"
    );
    assert!(
        after.faulted_reason == protocol::FaultedReason::None && after.motion_enabled,
        "the state after homing: {after:?}"
    );
}

/// The load cell's rated capacity in the firmware's failsafe profile
/// (`dev_nvram_config.c`), millinewtons.
const FAILSAFE_CAPACITY_MN: i32 = 100_000;

/// What a case's machine profile sets apart from the firmware's failsafe
/// profile (`dev_nvram_config.c`), whose figures are the defaults here but
/// for Restricted Velocity.
struct Profile {
    encoder_per_mm: i32,
    drive_per_mm: i32,
    /// The load cell's rated capacity, mN. Its rated output scales with it:
    /// the same cell, so the force reads true, rated lower.
    capacity_mn: i32,
    /// Tensile Force Max, mN: the force past which the machine is restricted.
    tension_max_mn: i32,
    /// Restricted Velocity, mm/s. Velocity Max by default: never slower.
    restricted_mm_s: i32,
}

impl Default for Profile {
    fn default() -> Self {
        Self {
            encoder_per_mm: 8_192,
            drive_per_mm: 8_192,
            capacity_mn: FAILSAFE_CAPACITY_MN,
            tension_max_mn: 5_000,
            restricted_mm_s: 50,
        }
    }
}

impl Profile {
    /// The profile as the firmware keeps it on the card (`profile.bin`, the
    /// raw `MachineProfile` of `dev_nvram_machineProfile.h`: 20 bytes of
    /// name, then 18 little-endian 32-bit integers).
    fn to_bytes(&self) -> Vec<u8> {
        const FAILSAFE_SENSITIVITY_NV_V: i64 = -4_868_009;
        let sensitivity = (FAILSAFE_SENSITIVITY_NV_V * i64::from(self.capacity_mn)
            / i64::from(FAILSAFE_CAPACITY_MN)) as i32;
        let mut record = vec![0u8; 20];
        record[..3].copy_from_slice(b"SIL");
        for field in [
            self.encoder_per_mm,  // encoderStepsPerMM
            self.drive_per_mm,    // servoStepsPerMM
            self.capacity_mn,     // loadCellCapacity, mN
            sensitivity,          // loadCellSensitivity, nV/V at capacity
            0,                    // loadCellZeroBalance
            100,                  // maxPosition, mm
            50,                   // maxVelocity, mm/s
            600,                  // maxAcceleration, mm/s²
            self.tension_max_mn,  // maxForceTensile, mN
            10,                   // homingVelocity, mm/s
            5,                    // homingOffset, mm
            25,                   // jawOffset, mm
            self.restricted_mm_s, // restrictedVelocity, mm/s
            8_000,                // servoKp
            0,                    // servoKi
            0,                    // servoEnableActiveLow
            1,                    // servoInPositionWindow, µm
            1_000,                // servoSettlingTime, ms
        ] {
            record.extend_from_slice(&i32::to_le_bytes(field));
        }
        record
    }
}

/// The card `make sd-image` writes, with `profile` as its `profile.bin`.
fn card_with_profile(profile: &Profile) -> Card {
    let mut root = p2iss::sdimage::Dir::new();
    root.dir("test");
    root.dir("gcode");
    root.file("profile.bin", profile.to_bytes());
    Card {
        image: Some(p2iss::sdimage::build(CARD_BYTES, &root).expect("the card image builds")),
        ..Card::default()
    }
}

/// The load cell's rated capacity in the overload case's profile, 2 N, and
/// the force the firmware faults past, 120 % of it.
const RATED_MN: i32 = 2_000;
const OVERLOAD_N: f64 = 2.4;

/// Where the reference sample carries [`OVERLOAD_N`]: past the 15 mm of grip
/// slack, 5 N over the 85 mm to the end of travel (`machine.rs`,
/// `SamplePreset::SilLinearReference`), 55.8 mm.
const OVERLOAD_AT_MM: f64 = mad_catalog::machine::GANTRY_SLACK_MM
    + OVERLOAD_N * (mad_catalog::machine::TRAVEL_MM - mad_catalog::machine::GANTRY_SLACK_MM) / 5.0;

/// The jog into the sample: 60 mm at 20 mm/s, 4.2 mm past the overload.
const INTO_THE_SAMPLE_UM: i32 = 60_000;
const INTO_THE_SAMPLE_UM_S: i32 = 20_000;
const INTO_THE_SAMPLE_WAIT_NS: u64 = 6_000_000_000;

/// How far past the overload the carriage may come to rest: the force
/// converter's reading and the fault's control tick at 20 mm/s, then the
/// drive's 20 ms lag, 0.4 mm; 2.5 mm with room, and short of the 60 mm the
/// jog was sent.
const OVERLOAD_OVERRUN_MM: f64 = 2.5;

#[test]
fn the_firmware_faults_when_a_jog_overloads_the_load_cell() {
    behaviour!(Test {
        id: "mad-project.overload-stops-a-jog",
        covers: Some("SIL/mad.toml"),
        given: "the machine's project file with a load cell rated 2 N, motion enabled; a host \
                jogs 60 mm into the sample, which carries 2.4 N at 55.8 mm, and asks for \
                motion again",
    });
    expect!(
        "stops-at-the-overload",
        "the carriage comes to rest between 55.8 mm and 58.3 mm, short of the 60 mm it was \
         sent",
        "the firmware faults when the force passes 120 percent of the cell's rated \
         capacity, in a jog as in a test, and a fault disables the drive"
    );
    expect!(
        "fault-named",
        "a state read there gives the load cell overload as the fault, with motion off"
    );
    expect!(
        "enable-refused",
        "the request for motion, with the load still on the cell, is refused"
    );
    let Some((mut rig, mut host, enabled_at)) = booted_with_motion(
        "overload",
        Bench::default(),
        card_with_profile(&Profile {
            capacity_mn: RATED_MN,
            ..Profile::default()
        }),
        &[],
    ) else {
        return;
    };

    let (rest, rest_at) = jog_at(
        &mut rig,
        &mut host,
        INTO_THE_SAMPLE_UM,
        INTO_THE_SAMPLE_UM_S,
        INTO_THE_SAMPLE_WAIT_NS,
        enabled_at,
    );
    let (state, state_at) = read_state(&mut rig, &mut host, rest_at);
    let (sample, sample_at) = read_sample(&mut rig, &mut host, state_at);
    let (enabled_again, again_at) = enable_motion(&mut rig, &mut host, sample_at);
    let _ = writeln!(
        std::io::stderr(),
        "the jog into the sample came to rest at {rest} counts at {rest_at} ns, the firmware \
         reading {} mN; {state:?}; motion asked for again at {again_at} ns: {enabled_again}; \
         {}",
        sample.machine_force,
        rig.summary("MACHINE")
    );
    rig.finish();

    assert!(
        rest >= counts(OVERLOAD_AT_MM) && rest <= counts(OVERLOAD_AT_MM + OVERLOAD_OVERRUN_MM),
        "the carriage came to rest at {rest} counts; the sample carries {OVERLOAD_N} N at {}",
        counts(OVERLOAD_AT_MM)
    );
    assert!(
        state.faulted_reason == protocol::FaultedReason::ForceOverload && !state.motion_enabled,
        "the state after the jog: {state:?}"
    );
    assert!(
        !enabled_again,
        "the firmware enabled motion with {} mN on a cell rated {RATED_MN} mN",
        sample.machine_force
    );
}

/// The emergency stop, pressed and released: the loop's `+` (`J13.2`) at
/// the loop supply's 5 V from 2.0 s to 2.2 s of board time, and at 0 V, no
/// current, before and after. The machine's own contact on that loop rests
/// open and is never pressed (`machine.rs`, "Not modelled"), so the bench
/// closes the loop in its place. The firmware is up and motion enabled
/// about 1.3 s in.
const ESTOP_PRESSED_NS: u64 = 2_000_000_000;
const ESTOP_RELEASED_NS: u64 = 2_200_000_000;
const ESTOP_LOOP_V: f64 = 5.0;

#[test]
fn an_emergency_stop_holds_the_machine_off_until_it_is_acknowledged() {
    behaviour!(Test {
        id: "mad-project.emergency-stop-latches",
        covers: Some("SIL/mad.toml"),
        given: "the machine's project file with motion enabled; the emergency stop's loop is \
                closed for 200 ms and opened again, and a host then asks for motion off and \
                for motion on",
    });
    expect!(
        "stops-while-pressed",
        "with the loop closed, a state read gives the emergency stop as the fault, with \
         motion off and the drive's enable input low"
    );
    expect!(
        "held-after-release",
        "200 ms after the loop opens, the state still gives the emergency stop as the fault, \
         with motion off and the drive's enable low",
        "the firmware keeps the request for motion through a fault, so a fault that cleared \
         with its input would switch the drive back on with nobody asking"
    );
    expect!(
        "acknowledged-by-motion-off",
        "after the request for motion off, a state read gives no fault, with motion off"
    );
    expect!(
        "enabled-on-request",
        "the request for motion on is then acknowledged, and the drive's enable input reads \
         high again"
    );
    let pressed_and_released = source(vec![
        Step {
            at_ns: 0,
            volts: 0.0,
        },
        Step {
            at_ns: ESTOP_PRESSED_NS,
            volts: ESTOP_LOOP_V,
        },
        Step {
            at_ns: ESTOP_RELEASED_NS,
            volts: 0.0,
        },
    ]);
    let Some((mut rig, mut host, enabled_at)) = booted_with_motion(
        "emergency-stop",
        Bench::default().component("ESTOP", pressed_and_released, "OUT", "EDGE.J13.2"),
        Card::default(),
        &[],
    ) else {
        return;
    };
    assert!(
        enabled_at < ESTOP_PRESSED_NS,
        "motion was enabled at {enabled_at} ns, after the stop's press at {ESTOP_PRESSED_NS}"
    );

    let mut at = enabled_at;
    step_until(&mut rig, &mut at, ESTOP_PRESSED_NS + 100_000_000);
    let (pressed, pressed_at) = read_state(&mut rig, &mut host, at);
    let pressed_ena = level_of(rig.state(SC_ENA));
    at = pressed_at;
    step_until(&mut rig, &mut at, ESTOP_RELEASED_NS + 200_000_000);
    let (released, released_at) = read_state(&mut rig, &mut host, at);
    let released_ena = level_of(rig.state(SC_ENA));

    let (acknowledged, acknowledged_at) = write(
        &mut rig,
        &mut host,
        protocol::MSG_WRITE_MOTION_ENABLE,
        &[0],
        released_at,
    );
    let mut at = acknowledged_at;
    step_until(&mut rig, &mut at, acknowledged_at + 20_000_000);
    let (cleared, cleared_at) = read_state(&mut rig, &mut host, at);
    let (enabled_again, again_at) = enable_motion(&mut rig, &mut host, cleared_at);
    let _ = writeln!(
        std::io::stderr(),
        "pressed: {pressed:?}, SC_ENA {pressed_ena:?}; released: {released:?} at \
         {released_at} ns, SC_ENA {released_ena:?}; motion off acknowledged: {acknowledged}; \
         {cleared:?} at {cleared_at} ns; motion on acknowledged at {again_at} ns: \
         {enabled_again}"
    );
    assert!(
        enabled_again,
        "the firmware refused motion at {again_at} ns, after {cleared:?}"
    );
    let _ = until_level(&mut rig, SC_ENA, Level::High, again_at);
    rig.finish();

    for (when, state, ena) in [
        ("pressed", pressed, pressed_ena),
        ("released", released, released_ena),
    ] {
        assert!(
            state.faulted_reason == protocol::FaultedReason::EsdSwitch && !state.motion_enabled,
            "the state with the stop {when}: {state:?}"
        );
        assert_eq!(ena, Some(Level::Low), "SC_ENA with the stop {when}");
    }
    assert!(
        acknowledged,
        "the firmware refused the request for motion off"
    );
    assert!(
        cleared.faulted_reason == protocol::FaultedReason::None && !cleared.motion_enabled,
        "the state after the acknowledgement: {cleared:?}"
    );
}

// ============================================================
// Restricted Velocity
// ============================================================

/// The restricted case's Tensile Force Max, which the reference sample
/// passes at 18.4 mm (15 mm of grip slack, then 5 N over 85 mm), and its
/// Restricted Velocity. Homing Velocity stays 10 mm/s.
const TENSION_MAX_MN: i32 = 200;
const RESTRICTED_MM_S: i32 = 2;

/// The jog across that force: 30 mm at 40 mm/s, so the carriage is at speed
/// when the machine is restricted and has 10 mm left to crawl.
const ACROSS_THE_LIMIT_UM: i32 = 30_000;
const ACROSS_THE_LIMIT_UM_S: i32 = 40_000;

/// How long a move is given to reach its speed, or to brake to a lower one,
/// before that speed is measured (the servo's Kp of 8 /s closes on a new
/// speed with a 125 ms time constant), and the time it is measured over.
const SPEED_SETTLE_NS: u64 = 700_000_000;
const SPEED_OVER_NS: u64 = 300_000_000;

/// The waveform sent while restricted: a 2 mm, 0.5 Hz sine, whose 6.3 mm/s
/// peak is within the machine's 50 mm/s and past the restricted 2 mm/s.
const WAVE_AMPLITUDE_TENTH_UM: i32 = 20_000;
const WAVE_FREQUENCY_UHZ: i32 = 500_000;

/// The carriage's speed over [`SPEED_OVER_NS`] from `at`, mm/s, positive as
/// the jaws part.
fn speed(rig: &mut Rig, at: &mut u64) -> f64 {
    let (from, since) = (rig.encoder_count(), *at);
    step_until(rig, at, since + SPEED_OVER_NS);
    let mm = (rig.encoder_count() - from) as f64 / COUNTS_PER_MM as f64;
    mm / ((*at - since) as f64 / 1e9)
}

/// Turn motion off, which drops the move under way, and on again.
fn drop_the_move(rig: &mut Rig, host: &mut HostPort, at: u64) -> u64 {
    let (off, at) = write(rig, host, protocol::MSG_WRITE_MOTION_ENABLE, &[0], at);
    assert!(off, "the firmware refused motion off at {at} ns");
    let at = until_level(rig, SC_ENA, Level::Low, at);
    let (on, at) = enable_motion(rig, host, at);
    assert!(on, "the firmware refused motion on at {at} ns");
    until_level(rig, SC_ENA, Level::High, at)
}

#[test]
fn a_restricted_machine_holds_every_motion_to_its_restricted_velocity() {
    behaviour!(Test {
        id: "mad-project.restricted-velocity-holds-every-motion",
        covers: Some("SIL/mad.toml"),
        given: "the machine's project file with a Tensile Force Max of 0.2 N, a Restricted \
                Velocity of 2 mm/s and a Homing Velocity of 10 mm/s; a host jogs into the \
                sample at 40 mm/s, past 0.2 N, then runs a test of one sine that peaks at \
                6.3 mm/s, then homes",
    });
    expect!(
        "move-under-way",
        "the jog slows to 2 mm/s once the force passes 0.2 N",
        "the restriction caps the actuator, so it holds the move already running as well as \
         the next one"
    );
    expect!(
        "waveform-refused",
        "the sine is refused with a message naming Restricted Velocity, and the carriage \
         stays where it is",
        "a waveform run slower than it was written is a different test"
    );
    expect!(
        "homing",
        "homing sets off toward the upper end stop at 2 mm/s"
    );
    let Some((mut rig, mut host, enabled_at)) = booted_with_motion(
        "restricted-velocity",
        Bench::default(),
        card_with_profile(&Profile {
            tension_max_mn: TENSION_MAX_MN,
            restricted_mm_s: RESTRICTED_MM_S,
            ..Profile::default()
        }),
        &[],
    ) else {
        return;
    };

    let sent_at = send_jog(
        &mut rig,
        &mut host,
        ACROSS_THE_LIMIT_UM,
        ACROSS_THE_LIMIT_UM_S,
        enabled_at,
    );
    let (restricted, mut at) = until_state(&mut rig, &mut host, sent_at, |state| {
        state.restricted_reason == protocol::RestrictedReason::MachineTension
    });
    let reached = rig.encoder_count();
    let steady_at = at + SPEED_SETTLE_NS;
    step_until(&mut rig, &mut at, steady_at);
    let jogging = speed(&mut rig, &mut at);

    let at = drop_the_move(&mut rig, &mut host, at);
    let wave = protocol::WaveformMove {
        shape: 0,
        amplitude: WAVE_AMPLITUDE_TENTH_UM,
        frequency: WAVE_FREQUENCY_UHZ,
        cycles: 1,
        dwell_high: 0,
        dwell_low: 0,
        skew_per_mille: 500,
        end_frequency: 0,
    };
    let mut upload = 0u32.to_le_bytes().to_vec();
    upload.extend_from_slice(&wave.encode());
    let at = [
        (protocol::MSG_WRITE_TEST_MOVE, b"wave01".to_vec()),
        (protocol::MSG_WRITE_TEST_WAVEFORM, upload),
        (
            protocol::MSG_WRITE_TEST_MOVE,
            batch(1, &[record(protocol::GCode::Stop, 0, 0)]),
        ),
    ]
    .iter()
    .fold(at, |at, (command, data)| {
        let (outcome, at) = write_outcome(&mut rig, &mut host, *command, data, at);
        assert_eq!(outcome, Ok(()), "the upload's write {command} at {at} ns");
        at
    });
    let (rest, rest_at) = until_rest(&mut rig, JOG_WAIT_NS, REST_NS, at);
    let (started, mut at) = start_test(&mut rig, &mut host, "wave01", rest_at);
    let mut strayed = 0;
    let until = at + 1_000_000_000;
    while at < until {
        step(&mut rig, &mut at);
        strayed = strayed.max((rig.encoder_count() - rest).abs());
    }
    let refusal = b"Waveform refused: too fast for Restricted Velocity";
    let told = host
        .received()
        .windows(refusal.len())
        .any(|window| window == refusal);

    let at = drop_the_move(&mut rig, &mut host, at);
    let (acknowledged, mut at) = write(
        &mut rig,
        &mut host,
        protocol::MSG_WRITE_MANUAL_MOVE,
        &record(protocol::GCode::Home, 0, 0).encode(),
        at,
    );
    assert!(acknowledged, "the firmware refused to home at {at} ns");
    let steady_at = at + SPEED_SETTLE_NS;
    step_until(&mut rig, &mut at, steady_at);
    let homing = speed(&mut rig, &mut at);
    let (state, state_at) = read_state(&mut rig, &mut host, at);
    let _ = writeln!(
        std::io::stderr(),
        "restricted at {reached} counts, {restricted:?}; the jog then at {jogging:.3} mm/s; \
         the waveform's test start {started:?}, its refusal told: {told}, strayed {strayed} \
         counts from {rest}; homing at {homing:.3} mm/s; {state:?} at {state_at} ns; {}",
        rig.summary("MACHINE")
    );
    rig.finish();

    let cap = f64::from(RESTRICTED_MM_S);
    assert!(
        (jogging - cap).abs() < 0.1,
        "the jog under way runs at {jogging:.3} mm/s once restricted, against {cap}"
    );
    assert_eq!(started, Ok(()), "the waveform's test start");
    assert!(
        told,
        "no message named Restricted Velocity for the waveform"
    );
    assert!(
        strayed <= IN_POSITION_WINDOW_COUNTS,
        "the refused waveform moved the carriage {strayed} counts"
    );
    assert!(
        (homing + cap).abs() < 0.1,
        "homing runs at {homing:.3} mm/s while restricted, against -{cap}"
    );
    assert!(
        state.restricted_reason == protocol::RestrictedReason::MachineTension,
        "the machine was still restricted while homing was measured: {state:?}"
    );
}

// ============================================================
// An unusable profile, and an upload sent again
// ============================================================

/// The upload of `records` at program position `first`: a TEST_MOVE batch.
fn batch(first: u32, records: &[protocol::Move]) -> Vec<u8> {
    let mut bytes = first.to_le_bytes().to_vec();
    for record in records {
        bytes.extend_from_slice(&record.encode());
    }
    bytes
}

/// Ask the firmware to run the uploaded program `id` as a test: its answer,
/// and the instant it came.
fn start_test(rig: &mut Rig, host: &mut HostPort, id: &str, at: u64) -> (Outcome, u64) {
    let run = protocol::TestRun {
        gcode_id: id.to_owned(),
        test_data_id: id.to_owned(),
    };
    write_outcome(rig, host, protocol::MSG_WRITE_TEST_RUN, &run.encode(), at)
}

/// Read the state from `at` until `wanted` takes it, for at most
/// [`STATE_WAIT_NS`]: the reading, and its instant.
const STATE_WAIT_NS: u64 = 3_000_000_000;
fn until_state(
    rig: &mut Rig,
    host: &mut HostPort,
    at: u64,
    wanted: impl Fn(&protocol::MachineState) -> bool,
) -> (protocol::MachineState, u64) {
    let first = at;
    let mut at = at;
    loop {
        let (state, read_at) = read_state(rig, host, at);
        at = read_at;
        if wanted(&state) {
            return (state, at);
        }
        assert!(
            at - first < STATE_WAIT_NS,
            "the state waited for never came: {state:?} at {at} ns"
        );
    }
}

/// How long the carriage is watched for a move the firmware refused.
const REFUSED_WATCH_NS: u64 = 300_000_000;

#[test]
fn a_machine_without_an_encoder_scale_refuses_a_jog_and_a_test() {
    behaviour!(Test {
        id: "mad-project.unusable-profile-refuses-motion",
        covers: Some("SIL/mad.toml"),
        given: "the machine's project file with a card whose machine profile has an encoder \
                scale of 0, motion enabled; a host uploads a 1 mm program, starts it, and \
                jogs 1 mm",
    });
    expect!(
        "test-refused",
        "the test start is refused, naming the machine profile, and no test is running",
        "a test accepted on a machine that takes no move would wait for ever"
    );
    expect!(
        "jog-refused",
        "the jog is refused, naming the machine profile, and the carriage stays where it is"
    );
    let Some((mut rig, mut host, enabled_at)) = booted_with_motion(
        "unusable-profile",
        Bench::default(),
        card_with_profile(&Profile {
            encoder_per_mm: 0,
            ..Profile::default()
        }),
        &[],
    ) else {
        return;
    };
    let start = rig.encoder_count();
    let program = [
        record(protocol::GCode::LinearMove, 1_000, JOG_SPEED_UM_S),
        record(protocol::GCode::Stop, 0, 0),
    ];
    let mut at = enabled_at;
    for data in [b"noscal".to_vec(), batch(0, &program)] {
        let (outcome, answered) = write_outcome(
            &mut rig,
            &mut host,
            protocol::MSG_WRITE_TEST_MOVE,
            &data,
            at,
        );
        assert_eq!(outcome, Ok(()), "the upload at {answered} ns");
        at = answered;
    }
    let (test, tested_at) = start_test(&mut rig, &mut host, "noscal", at);
    let (jog, jogged_at) = write_outcome(
        &mut rig,
        &mut host,
        protocol::MSG_WRITE_MANUAL_MOVE,
        &program[0].encode(),
        tested_at,
    );
    let mut at = jogged_at;
    step_until(&mut rig, &mut at, jogged_at + REFUSED_WATCH_NS);
    let (state, _) = read_state(&mut rig, &mut host, at);
    let moved = rig.encoder_count() - start;
    let _ = writeln!(
        std::io::stderr(),
        "the test start {test:?}, the jog {jog:?}; {state:?}, moved {moved} counts"
    );
    rig.finish();

    assert_eq!(test, Err("PROFILE_INVALID"), "the test start");
    assert_eq!(jog, Err("PROFILE_INVALID"), "the jog");
    assert!(!state.test_running, "the state after both: {state:?}");
    assert!(moved == 0, "the carriage moved {moved} counts");
}

/// The staircase sent again: 62 steps of 25 µm between a switch to relative
/// moves and the program's end, two batches of 32 records as the app sends
/// them. A relative move that runs twice leaves the carriage a step further.
const STAIR_STEPS: i32 = 62;
const STAIR_STEP_UM: i32 = 25;
const STAIR_UM_S: i32 = 10_000;
const BATCH_RECORDS: usize = 32;

/// The records of a staircase of `steps`.
fn stairs(steps: i32) -> Vec<protocol::Move> {
    let mut program = vec![record(protocol::GCode::Incremental, 0, 0)];
    program
        .extend((0..steps).map(|_| record(protocol::GCode::LinearMove, STAIR_STEP_UM, STAIR_UM_S)));
    program.push(record(protocol::GCode::Stop, 0, 0));
    program
}

/// Run the uploaded staircase: the encoder's count when the carriage has come
/// to rest after it.
fn run_stairs(rig: &mut Rig, host: &mut HostPort, at: u64) -> i64 {
    let (started, at) = start_test(rig, host, "stairs", at);
    assert_eq!(started, Ok(()), "the test start at {at} ns");
    let (_, at) = until_state(rig, host, at, |state| state.test_running);
    let (_, at) = until_state(rig, host, at, |state| !state.test_running);
    let (rest, rest_at) = until_rest(rig, JOG_WAIT_NS, REST_NS, at);
    let _ = writeln!(
        std::io::stderr(),
        "the program came to {rest} counts at {rest_at} ns; {}",
        rig.summary("MACHINE")
    );
    rest
}

/// The carriage climbed a staircase of `steps` from `start` to `rest` once.
fn assert_climbed_once(steps: i32, start: i64, rest: i64) {
    let target = start + counts(f64::from(steps * STAIR_STEP_UM) / 1_000.0);
    let step_counts = counts(f64::from(STAIR_STEP_UM) / 1_000.0);
    assert!(
        (rest - target).abs() < step_counts / 2,
        "the program ended at {rest} counts, against {target}: {:+.1} steps",
        (rest - target) as f64 / step_counts as f64
    );
}

#[test]
fn a_program_sent_again_runs_each_move_once() {
    behaviour!(Test {
        id: "mad-project.resent-upload-runs-each-move-once",
        covers: Some("SIL/mad.toml"),
        given: "the machine's project file with motion enabled; a host uploads 62 relative \
                steps of 25 um in two batches, the first sent whole after its first half was \
                stored and the second sent twice, and runs the program",
    });
    expect!(
        "each-move-once",
        "the carriage comes to rest 62 steps from where it started",
        "a batch comes again when the card's queue filled part-way through it, or when its \
         acknowledgement was lost; the machine stores only the moves it does not hold yet"
    );
    let Some((mut rig, mut host, enabled_at)) =
        booted_with_motion("resent-upload", Bench::default(), Card::default(), &[])
    else {
        return;
    };
    let program = stairs(STAIR_STEPS);
    let (first, second) = program.split_at(BATCH_RECORDS);
    let second = batch(BATCH_RECORDS as u32, second);

    let start = rig.encoder_count();
    let mut at = enabled_at;
    for data in [
        b"stairs".to_vec(),
        batch(0, &first[..BATCH_RECORDS / 2]),
        batch(0, first),
        second.clone(),
        second,
    ] {
        let (outcome, answered) = write_outcome(
            &mut rig,
            &mut host,
            protocol::MSG_WRITE_TEST_MOVE,
            &data,
            at,
        );
        assert_eq!(outcome, Ok(()), "the upload at {answered} ns");
        at = answered;
    }
    let rest = run_stairs(&mut rig, &mut host, at);
    rig.finish();
    assert_climbed_once(STAIR_STEPS, start, rest);
}

/// The staircase for the slow card: four batches, twice what the firmware
/// queues for the card.
const LONG_STAIR_STEPS: i32 = 126;

/// How long the slow card is busy after each block it takes: a batch arrives
/// in far less. The firmware's driver waits up to 500 ms for one.
const SLOW_CARD_BUSY: &str = "100ms";

/// How long the host waits before it sends a refused batch again, and how
/// many times it does.
const RESEND_NS: u64 = 50_000_000;
const RESENDS: usize = 100;

#[test]
fn a_program_a_slow_card_holds_up_runs_each_move_once() {
    behaviour!(Test {
        id: "mad-project.slow-card-program-runs-each-move-once",
        covers: Some("SIL/mad.toml"),
        given: "the machine's project file with motion enabled and an SD card that takes 100 ms \
                to write each block; a host uploads 126 relative steps of 25 um in four batches, \
                sending a refused batch again until it is taken, and runs the program",
    });
    expect!(
        "queue-fills",
        "a batch is refused because the machine's queue of moves for the card is full"
    );
    expect!(
        "each-move-once",
        "the carriage comes to rest 126 steps from where it started",
        "the machine keeps the moves of a refused batch that fitted, and skips them when the \
         batch comes again"
    );
    let Some((mut rig, mut host, enabled_at)) = booted_with_motion(
        "slow-card",
        Bench::default(),
        Card {
            write_busy: Some(SLOW_CARD_BUSY),
            ..Card::default()
        },
        &[],
    ) else {
        return;
    };
    let mut upload = vec![b"stairs".to_vec()];
    for (index, records) in stairs(LONG_STAIR_STEPS).chunks(BATCH_RECORDS).enumerate() {
        upload.push(batch((index * BATCH_RECORDS) as u32, records));
    }

    let start = rig.encoder_count();
    let mut at = enabled_at;
    let mut refusals = Vec::new();
    for data in upload {
        loop {
            let (outcome, answered) = write_outcome(
                &mut rig,
                &mut host,
                protocol::MSG_WRITE_TEST_MOVE,
                &data,
                at,
            );
            at = answered;
            let Err(reason) = outcome else { break };
            refusals.push(reason);
            assert!(refusals.len() < RESENDS, "still refused: {refusals:?}");
            step_until(&mut rig, &mut at, answered + RESEND_NS);
        }
    }
    let rest = run_stairs(&mut rig, &mut host, at);
    rig.finish();

    assert!(!refusals.is_empty(), "the queue never filled");
    assert!(
        refusals.iter().all(|&reason| reason == "SD_QUEUE_FULL"),
        "refused for {refusals:?}"
    );
    assert_climbed_once(LONG_STAIR_STEPS, start, rest);
}

// ============================================================
// The machine's own scales
// ============================================================

/// The machine's encoder, a 600 pulse/rev encoder on the belt's idler: 2400
/// counts a turn over the 40 mm a 20-tooth GT2 pulley carries the belt, 60
/// counts a millimetre (`Hardware/Gantry`'s README).
const BELT_COUNTS_PER_MM: i32 = 60;

/// The drive's steps a millimetre in the case: a 200-step motor at 1/32
/// microstepping on the same pulley, 160. The case's own figure, not one
/// read off the machine: what matters here is that it differs from the
/// encoder's, so the firmware pulses the drive by their ratio.
const BELT_STEPS_PER_MM: i32 = 160;

/// The firmware's in-position window at 60 counts a millimetre: 1 µm is less
/// than a count, so its two-count floor (`dev_servo.c`).
const BELT_WINDOW_COUNTS: i64 = 2;

/// The jogs: 10 mm forward and 5 mm back at the jog test's 5 mm/s, each at
/// rest within 5 s. At rest is one count held for 300 ms, not the fine
/// encoder's 50 ms: a count is 17 µm here, so the first one of a move comes
/// 75 ms to 100 ms after the jog is sent (measured), and the last one or two
/// up to 125 ms apart as the loop closes on its target.
const BELT_JOG_FORWARD_UM: i32 = 10_000;
const BELT_JOG_BACK_UM: i32 = -5_000;
const BELT_JOG_WAIT_NS: u64 = 5_000_000_000;
const BELT_REST_NS: u64 = 300_000_000;

#[test]
fn the_firmware_jogs_the_carriage_on_the_belts_encoder() {
    behaviour!(Test {
        id: "mad-project.belt-encoder-jog",
        covers: Some("SIL/mad.toml"),
        given: "the machine's project file on a 60 counts/mm encoder and a 160 steps/mm \
                drive, motion enabled; a host jogs 10 mm forward and 5 mm back at 5 mm/s",
    });
    expect!(
        "jog-forward",
        "the forward jog brings the encoder to rest within two counts of the 600 counts it \
         commanded",
        "the firmware's positioning, stall and integral figures are lengths and speeds \
         converted at the profile's encoder scale, so they hold on an encoder 137 times \
         coarser than the one they were tuned on"
    );
    expect!(
        "jog-back",
        "the jog back brings the encoder to rest within two counts of 300 counts short of \
         where the first left it"
    );
    expect!(
        "no-fault",
        "a state read after both jogs reads motion still enabled and no fault",
        "the stall guard judges the same 1 mm and 2 mm of following error here as on a fine \
         encoder"
    );
    let Some((mut rig, mut host, enabled_at)) = booted_with_motion(
        "belt-encoder",
        Bench::default(),
        card_with_profile(&Profile {
            encoder_per_mm: BELT_COUNTS_PER_MM,
            drive_per_mm: BELT_STEPS_PER_MM,
            ..Profile::default()
        }),
        &[
            ("encoder_counts_per_mm", f64::from(BELT_COUNTS_PER_MM)),
            ("drive_steps_per_mm", f64::from(BELT_STEPS_PER_MM)),
        ],
    ) else {
        return;
    };
    let start = rig.encoder_count();
    let mut legs = Vec::new();
    let mut at = enabled_at;
    for um in [BELT_JOG_FORWARD_UM, BELT_JOG_BACK_UM] {
        let (rest, rest_at) = jog_resting(
            &mut rig,
            &mut host,
            um,
            JOG_SPEED_UM_S,
            BELT_JOG_WAIT_NS,
            BELT_REST_NS,
            at,
        );
        at = rest_at;
        legs.push(rest);
    }
    let (state, state_at) = read_state(&mut rig, &mut host, at);
    let _ = writeln!(
        std::io::stderr(),
        "encoder {start} at the start, {legs:?} after the jogs; {state:?} at {state_at} ns; {}",
        rig.summary("MACHINE")
    );
    rig.finish();

    let per_mm = i64::from(BELT_COUNTS_PER_MM);
    let forward_target = start + i64::from(BELT_JOG_FORWARD_UM) * per_mm / 1_000;
    assert!(
        (legs[0] - forward_target).abs() <= BELT_WINDOW_COUNTS,
        "the forward jog came to rest at {}, against {forward_target}",
        legs[0]
    );
    let back_target = legs[0] + i64::from(BELT_JOG_BACK_UM) * per_mm / 1_000;
    assert!(
        (legs[1] - back_target).abs() <= BELT_WINDOW_COUNTS,
        "the jog back came to rest at {}, against {back_target}",
        legs[1]
    );
    assert!(
        state.motion_enabled && state.faulted_reason == protocol::FaultedReason::None,
        "the state after the jogs: {state:?}"
    );
}
