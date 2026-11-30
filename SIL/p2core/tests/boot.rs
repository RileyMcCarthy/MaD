//! Boot and slice-B acceptance tests against the real firmware images.
//!
//! Two builds of one firmware: the shipped image (pio env `MaD`), which
//! writes nothing on the debug pin `P62`, and the debug build (`MaD_debug`),
//! which logs there. A test that reads the console boots the debug build;
//! every other test boots the shipped image.
//!
//! These skip (rather than fail) when an artifact is absent, so the crate
//! still tests standalone. Build both with:
//!
//! ```text
//! cd Firmware/MaDCore && pio run -e MaD -e MaD_debug
//! ```

use std::path::PathBuf;

use p2core::board::{PIN_PROTO_RX, PIN_PROTO_TX};
use p2core::{baud_matches, Board, Machine, PinMode, SdCard, SmartPins};

/// Where hub execution begins: below this the unified PC is cog RAM ($000-$1FF)
/// or LUT ($200-$3FF).
const HUB_BASE: u32 = 0x400;

// `_main`'s hub address used to be a constant here (0x10B4C, from one
// particular local build). It moves whenever the firmware does, so the moment
// CI builds the image this test failed on every PR that shifted a byte — which
// is why it could only ever run on a laptop whose constant happened to match.
//
// The property is asserted instead of the address. The FlexC boot trampoline
// is entirely cog-resident and `call #_main` is its first jump into hub, so
// the FIRST hub address cog 0 executes IS `_main` by construction. Reaching
// hub code at all is the claim; the specific address is a build artifact and
// the test reports it rather than requiring it.

/// Remove ANSI SGR escape sequences from captured console text.
///
/// The debug macro emits the colour immediately before the timestamp, so
/// `\x1b[32m0.001` is a single whitespace-delimited token that will not parse
/// as a float.
fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            for e in chars.by_ref() {
                if e.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// The shipped image (pio env `MaD`).
fn image() -> Option<Vec<u8>> {
    build_image("MaD")
}

/// The debug build (pio env `MaD_debug`): the shipped firmware with its log
/// on `P62`.
fn debug_image() -> Option<Vec<u8>> {
    build_image("MaD_debug")
}

fn build_image(env: &str) -> Option<Vec<u8>> {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join(format!("../../Firmware/MaDCore/.pio/build/{env}/program"));
    // See the note on MAD_REQUIRE_P2_IMAGE in the p2iss suites: skipping is
    // right on a laptop that has not built the image and wrong in a job whose
    // whole purpose is to execute the FlexC-compiled firmware.
    if !p.exists() && std::env::var_os("MAD_REQUIRE_P2_IMAGE").is_some() {
        panic!(
            "MAD_REQUIRE_P2_IMAGE is set but the P2 image is missing at {}. \
             Build it with `make p2image` (or `cd Firmware/MaDCore && pio run -e {env}`).",
            p.display()
        );
    }
    std::fs::read(p).ok()
}

#[test]
fn boot_trampoline_reaches_main() {
    let Some(img) = image() else {
        eprintln!("skipping: MaD/program not built");
        return;
    };
    let mut m = Machine::new(&img, SmartPins::default());

    // The first hub address executed: the trampoline is cog-resident, so this
    // is the target of its `call #_main`.
    let mut first_hub: Option<u32> = None;
    let mut stopped_early = false;
    for _ in 0..2_000 {
        let pc = m.cogs[0].pc;
        if pc >= HUB_BASE {
            first_hub = Some(pc);
            break;
        }
        if m.step(1).is_err() {
            stopped_early = true;
            break;
        }
    }
    let Some(main_addr) = first_hub else {
        panic!(
            "cog 0 never left cog space for hub code in 2000 steps; stopped at ${:05X}{}.\n\
             The FlexC boot trampoline is cog-resident and its first jump into hub is \
             `call #_main`, so never reaching hub means the trampoline did not run — \
             disassemble with `cargo run --release --example disasm -- <image> 0 32`.",
            m.cogs[0].pc,
            if stopped_early {
                " (stepping errored)"
            } else {
                ""
            }
        );
    };
    // Reported, not asserted: it is a build artifact, and printing it is what
    // makes a genuine relocation legible without failing the run.
    eprintln!("boot: cog 0 entered hub at ${main_addr:05X} (_main)");
}

#[test]
fn clock_setup_records_clkfreq() {
    let Some(img) = image() else {
        eprintln!("skipping: MaD/program not built");
        return;
    };
    let mut m = Machine::new(&img, SmartPins::default());
    for _ in 0..200 {
        if m.step(1).is_err() {
            break;
        }
    }
    // The kernel writes `_clkfreq` to hub $14 before calling _main
    // (program.p2asm:26, `wrlong ##160000000, #20`).
    assert_eq!(
        m.clkfreq(),
        160_000_000,
        "clkfreq at hub $14 should be the image's _clkfreq, not the P2's max"
    );
}

#[test]
fn all_zero_word_is_nop_not_ret_ror() {
    // Regression: an all-zero word decodes as ROR under the `_RET_` condition
    // unless NOP is special-cased, which returns through an empty stack and
    // spins at $0 forever.
    let d = p2core::decode(0).expect("zero word decodes");
    assert_eq!(d.op.mnemonic(), "nop");
    assert_eq!(d.cond, 15, "NOP must not carry the _RET_ condition");
}

#[test]
fn augd_decodes_as_well_as_augs() {
    // Regression: keying the AUG table on `op >> 4` matched AUGS only, so
    // every AUGD in the clock-setup sequence came back undecoded.
    assert_eq!(p2core::decode(0xFF000002).unwrap().op.mnemonic(), "augs");
    assert_eq!(p2core::decode(0xFF808003).unwrap().op.mnemonic(), "augd");
}

#[test]
fn hub_write_with_l_bit_decodes() {
    // Regression: bit 19 is the L (D-is-literal) mode bit for `operand_lsp`,
    // not WZ, so `wrlong ##160000000, #20` failed to decode.
    let d = p2core::decode(0xFC6C0014).expect("wrlong with L set decodes");
    assert_eq!(d.op.mnemonic(), "wrlong");
    assert!(d.l, "L bit should be set");
}

/// Slice B: the debug build initialises its serial smart pins and transmits.
///
/// `__system___txraw` (program.p2asm:25805) polls `rdpin #62 wc` — C means
/// BUSY, not ready — then `drvl #62` / `wypin local01, #62`. WYPIN is the real
/// hardware interface an async-TX smart pin receives its byte through, so this
/// exercises the whole path from `DEBUG_INFO` down to the pin.
#[test]
fn firmware_transmits_its_startup_banner() {
    let Some(img) = debug_image() else {
        eprintln!("skipping: MaD_debug/program not built");
        return;
    };
    let mut m = Machine::new(&img, SmartPins::default());
    m.step(50_000_000).expect("no trap");

    assert!(
        m.pins.mode[62] != 0,
        "firmware never configured the TX smart pin"
    );
    let text = m.pins.console();
    assert!(
        text.contains("Starting MaD"),
        "startup banner missing from {} transmitted bytes",
        m.pins.tx_bytes(62).len()
    );
    // The debug logger emits file/line/function, so a real log line landed too.
    assert!(
        text.contains("dev_nvram.c"),
        "expected a DEBUG log line with its source file"
    );
}

/// The SD card is absent, so the firmware must take its documented
/// mount-failure path rather than spinning on the SPI smart pin.
#[test]
fn absent_sd_card_takes_the_failure_path() {
    let Some(img) = debug_image() else {
        eprintln!("skipping: MaD_debug/program not built");
        return;
    };
    let mut m = Machine::new(&img, SmartPins::default());
    m.step(200_000_000).expect("no trap");

    let text = m.pins.console();
    assert!(
        text.contains("failed to mount sd card"),
        "expected the mount-failure path"
    );
    assert!(
        text.contains("Using failsafe records"),
        "expected the failsafe-records path, got:\n{text}"
    );
}

/// The soft-float path works, so formatted numbers are sane.
///
/// Regression: the P2's shifts set C to the last bit shifted out and `ENCOD`
/// sets C from `S != 0`. Leaving those flags untouched left integer behaviour
/// perfect but corrupted every float the firmware computes — the log's
/// `HAL_time_getUs() / 1000000.0f` timestamp printed 155128140.000 seconds.
/// MaD's force and position maths is float, so this was never cosmetic.
#[test]
fn soft_float_produces_sane_timestamps() {
    let Some(img) = debug_image() else {
        eprintln!("skipping: MaD_debug/program not built");
        return;
    };
    let mut m = Machine::new(&img, SmartPins::default());
    m.step(200_000_000).expect("no trap");

    // Strip ANSI colour codes: the debug macro emits the colour immediately
    // before the timestamp, so `\x1b[32m0.001` is one whitespace-delimited
    // token and will not parse as a float.
    let raw = m.pins.console();
    let text = strip_ansi(&raw);
    let stamps: Vec<f64> = text
        .split_whitespace()
        .filter(|w| w.contains('.'))
        .filter_map(|w| w.parse::<f64>().ok())
        .collect();
    assert!(!stamps.is_empty(), "no timestamps found in the console");

    // Virtual time is a few seconds; a broken float path printed 1.5e8.
    let elapsed_s = m.now_us() as f64 / 1e6;
    for t in &stamps {
        assert!(
            *t <= elapsed_s + 1.0,
            "timestamp {t} exceeds elapsed virtual time {elapsed_s:.3}s -- soft float is wrong"
        );
    }
}

/// FlexC tags pointers and relies on the hub masking them.
///
/// `$015E8` builds `$0004B8A0 | $02D00000` with an `augs`/`or` pair and hands
/// the tagged value straight to `rdbyte`. Silicon ignores the upper bits, so
/// the ISS must too -- `strict_hub` would call this out-of-range, which is why
/// it is off by default and documented as a bring-up aid rather than a check.
#[test]
fn tagged_pointers_are_masked_to_the_hub_map() {
    let Some(img) = image() else {
        return;
    };
    let mut m = Machine::new(&img, SmartPins::default());
    assert!(
        !m.strict_hub,
        "strict_hub must default off: it false-positives on tagged pointers"
    );
    m.step(200_000_000).expect("tagged pointers must not trap");
}

/// Multi-cog bring-up: the cog manager starts the whole machine.
///
/// `REP D,S` repeats D instructions S times. With the operands swapped the
/// block ran one instruction long, so an FCACHE'd loop executed its trailing
/// `_ret_` every iteration, popping the call stack until it underflowed and
/// returned to the address after `call #_main` — ending the program before any
/// worker cog started.
#[test]
fn cog_manager_starts_the_other_cogs() {
    let Some(img) = debug_image() else {
        return;
    };
    let mut m = Machine::new(&img, SmartPins::default());
    m.step(400_000_000).expect("no trap");

    let running = m.cogs.iter().filter(|c| c.running).count();
    assert!(
        running > 1,
        "expected the cog manager to start workers; only {running} cog(s) running"
    );
    let text = strip_ansi(&m.pins.console());
    assert!(
        text.contains("Monitor cog init"),
        "expected the cog manager to announce startup"
    );
}

/// SIL readiness: the shipped image boots to a fully-populated machine.
///
/// All eight cogs run and every peripheral the machine needs has its smart
/// pins configured -- the force gauge UART (0/2), the protocol link to the
/// host (2,000,000 baud) and the SD SPI (58-61). That is the point at which a
/// host-side test can start driving the protocol. The debug console's pins
/// (62/63) stay untouched: the shipped image leaves J1 to the ROM loader.
#[test]
fn boots_to_a_fully_configured_machine() {
    let Some(img) = image() else {
        return;
    };
    let mut m = Machine::new(&img, Board::new(SdCard::blank(32 * 1024 * 1024)));
    m.step(400_000_000).expect("no trap");

    let running = m.cogs.iter().filter(|c| c.running).count();
    assert_eq!(running, 8, "expected all eight cogs running");

    for (pin, what) in [
        (0u8, "force-gauge RX"),
        (2, "force-gauge TX"),
        (PIN_PROTO_RX, "protocol RX"),
        (PIN_PROTO_TX, "protocol TX"),
    ] {
        assert!(
            m.pins.is_configured(pin),
            "{what} (pin {pin}) was never configured"
        );
    }
    for (pin, what) in [(62u8, "debug TX"), (63, "debug RX")] {
        assert!(
            !m.pins.is_configured(pin),
            "{what} (pin {pin}) was configured by the shipped image"
        );
    }
    let console = m.pins.console();
    assert!(
        console.is_empty(),
        "the shipped image wrote on P62: {console:?}"
    );
}

/// The full SIL loop: a host request in, a structured protocol response out.
///
/// Frames are `[SYNC, frameType, command, ...]` per the generated runtime
/// (`protoemb_runtime.c`), so asking for the firmware version is
/// `[0x55, READ, PROTOEMB_MSG_READ_FIRMWARE_VERSION]`. The reply carries the
/// version string, which is what makes this a round trip rather than an echo.
#[test]
fn firmware_answers_a_protocol_request() {
    let Some(img) = image() else {
        return;
    };
    let mut m = Machine::new(&img, Board::new(SdCard::blank(32 * 1024 * 1024)));

    // Let the machine finish booting before asking it anything.
    m.step(200_000_000).expect("no trap during boot");
    let before = m.pins.proto_tx.len();

    const SYNC: u8 = 0x55;
    const FRAME_READ: u8 = 0x00;
    const MSG_READ_FIRMWARE_VERSION: u8 = 3;
    m.pins
        .send_protocol(&[SYNC, FRAME_READ, MSG_READ_FIRMWARE_VERSION]);
    m.step(200_000_000).expect("no trap while answering");

    let reply = &m.pins.proto_tx[before..];
    assert!(
        !reply.is_empty(),
        "firmware sent nothing back on the protocol link"
    );

    let sync = reply
        .iter()
        .position(|&b| b == SYNC)
        .expect("no frame sync in the reply");
    let frame = &reply[sync..];
    assert!(frame.len() >= 3, "reply truncated: {frame:02X?}");
    assert_eq!(
        frame[2], MSG_READ_FIRMWARE_VERSION,
        "reply is for the wrong command: {frame:02X?}"
    );

    // The payload carries the version string, so the response is real data
    // rather than a bare ack.
    let text = String::from_utf8_lossy(frame);
    assert!(
        text.contains("0.0.0"),
        "expected a version string in the payload, got {frame:02X?}"
    );
}

/// The firmware's smart-pin configuration is decoded, not ignored — and the
/// derived baud rates validate `clkfreq` end to end. The debug build, whose
/// console on 62/63 is one of the links.
///
/// A model that only watches `WYPIN` takes the byte and discards the mode word
/// and bit period, so a wrong `clkfreq` produces bytes that look perfectly
/// fine. Deriving the rate from the bit period the firmware computed turns that
/// into a visible mismatch: at 160 MHz, 2,000,000 baud is exactly 80 clocks,
/// and 230,400 rounds to 694 clocks giving 230,547.
#[test]
fn smart_pin_configuration_is_decoded_and_baud_rates_are_right() {
    let Some(img) = debug_image() else {
        return;
    };
    let mut m = Machine::new(&img, Board::new(SdCard::blank(32 * 1024 * 1024)));
    m.step(400_000_000).expect("no trap");
    let clk = m.clkfreq();
    assert_eq!(clk, 160_000_000, "clkfreq should be the image's _clkfreq");

    // Async serial links, with the rate derived rather than assumed.
    for (pin, mode, nominal, what) in [
        (2u8, PinMode::AsyncTx, 115_200u32, "force gauge TX"),
        (0, PinMode::AsyncRx, 115_200, "force gauge RX"),
        (PIN_PROTO_TX, PinMode::AsyncTx, 2_000_000, "protocol TX"),
        (PIN_PROTO_RX, PinMode::AsyncRx, 2_000_000, "protocol RX"),
        (62, PinMode::AsyncTx, 230_400, "debug console TX"),
        (63, PinMode::AsyncRx, 230_400, "debug console RX"),
    ] {
        assert_eq!(m.pins.mode_of(pin), mode, "{what} (pin {pin}) mode");
        let baud = m
            .pins
            .baud_of(pin, clk)
            .unwrap_or_else(|| panic!("{what} (pin {pin}) has no derived baud"));
        assert!(
            baud_matches(baud, nominal, 0.5),
            "{what} (pin {pin}) derived {baud} baud, expected ~{nominal} --              a mismatch here means the bit period or clkfreq is wrong"
        );
    }

    // The non-serial peripherals, identified by the mode the firmware chose.
    assert_eq!(
        m.pins.programmed_mode_of(9),
        PinMode::Quadrature,
        "servo encoder"
    );
    // The SD pins are asserted on what the firmware *programmed*, not on what
    // they hold at the end: once the card initialises, `sdmm.cc` clears all
    // five pins from `disk_deinitialize` whenever the layer above closes the
    // handle. Asserting current state here would pass only while SD init was
    // broken enough never to reach the teardown.
    assert_eq!(m.pins.programmed_mode_of(58), PinMode::SyncRx, "SD MISO");
    assert_eq!(m.pins.programmed_mode_of(59), PinMode::SyncTx, "SD MOSI");
    assert_eq!(m.pins.programmed_mode_of(61), PinMode::Pulse, "SD clock");

    let unmodelled = m.pins.unmodelled_modes();
    assert!(
        unmodelled.is_empty(),
        "firmware programmed smart-pin modes this model does not implement: {unmodelled:02X?}"
    );
}
