"""Chapters 14 to 16: first power, close it up, calibrate.

The bench check is done with the lids and covers off: it measures at J21 and watches K1, which are under them,
and the left cover-strip pieces are cut to where the switch brackets end up.
"""

from __future__ import annotations

from buildorder.model import Chapter, Pick, Step

LIDS = ("lid_fr", "lid_fl", "lid_rl", "lid_rr")   # front-right goes on before front-left, the rear two last
SWITCHES = ("switch_esd_lo", "switch_soft_lo", "switch_soft_hi", "switch_esd_hi")
BENCH_CHECK = "Bench check, before the first powered move"

FIRST_POWER = Chapter(
    "first-power", "First power",
    "Each check must pass before the next.", (
        Step("brick",
             "Plug the brick's lead into the jack, tie it on the jack block's saddle and drop it into the notch.",
             lay=("W14a",), ties=("RR-M1",), uses=("brick_24v", "mains_cord")),
        Step("five-volts",
             "With the carriage at mid-travel, switch on at the rocker and measure J21.1 against J21.8.",
             shows=("edge_board", "rocker", "carriage_plate"), tools=("multimeter",),
             warn=("Higher: switch off and do not connect the TB6600.",
                   "Keep W10's six free ferrules apart and off the driver's case."),
             done="4.75 to 5.25 V.",
             see=BENCH_CHECK),
        Step("driver-signals",
             "Switch off and land W10 on the TB6600: red on PUL+, black on PUL−, green on DIR+, white on DIR−, "
             "the spliced red on ENA+, its white on ENA−.",
             lay=("W10",), shows=("driver",), tools=("screwdriver",)),
        Step("usb-ctrl",
             "Thread the USB-C and Micro-B cables in through the window in the rear-left bay's rear wall, plug "
             "them into CTRL and PROG and tie each on its saddle.",
             lay=("W14b", "W14c"), ties=("RL-M1", "RL-M2"), uses=("usb_c_cable", "usb_microb_cable"),
             warn=("The PROG socket is upside down.",)),
        Step("firmware",
             "In MaD Control in Chrome, install the recommended firmware through PROG, connect through CTRL, set "
             "Drive enable to Low enables, click Write to device and switch off and on.",
             shows=("usb_block", "edge_board", "driver"),
             done="MaD Control shows the machine connected.",
             see="The two USB ports"),
        Step("encoder-counts",
             "With the motor's power off, lift the carriage by hand a little way and lower it, watching Machine "
             "Position in the app.",
             shows=("carriage_plate", "encoder"),
             checks=("encoder: counts cleanly",),
             warn=("If it rises as the carriage rises, switch off and swap the cores in J20's pins 1 and 3.",),
             done="Machine Position falls as the carriage rises and returns to where it started."),
        Step("check-estop",
             "With the door link fitted, press RESET, press the E-stop, release it and press RESET again.",
             shows=("reset_button", "estop", "k1_relay"),
             done="K1 pulls in, drops on E-stop with DISABLED shown, stays out on release and pulls in on RESET.",
             see=BENCH_CHECK),
        Step("check-switches",
             "Push each limit switch's roller in turn.",
             shows=(*SWITCHES, "k1_relay"),
             done="A soft switch shows its endstop restriction and RESTRICTED until you let go, and an ESD switch "
                  "drops K1 until you let go and press RESET."),
        Step("check-door",
             "Pull the door link out of J14, printed DOOR.",
             shows=("edge_board",),
             done="The app shows the restriction door and RESTRICTED until the link is refitted."),
        Step("check-broken-wire",
             "Unplug J16, printed UPPER beside DOOR.",
             shows=("edge_board",),
             warn=("Plug J16 back in before homing.",),
             done="The app reads the carriage as at the upper limit."),
        Step("check-home",
             "Home the machine.",
             shows=("carriage_plate", "switch_soft_hi"),
             warn=("If it runs down, switch off and swap the two motor leads on A+ and A−.",),
             done="The carriage runs up and stops on the upper soft switch."),
        Step("check-estop-holding",
             "With the motor holding, press the E-stop, read J13 in the app, twist to release and try to jog "
             "before and after pressing RESET.",
             shows=("estop", "reset_button", "k1_relay"),
             checks=("estop: pressed, the motor's power drops", "reset_button: after the E-stop is pressed"),
             done="The motor's power dropped, J13 read pressed and the carriage jogs only after RESET is pressed."),
    ))

CLOSE_UP = Chapter(
    "close-up", "Close it up",
    "", (
        Step("strip-cut",
             "Cut the strip into six pieces, {strip_cuts}, and trim the legs of the back and lower left pieces to "
             "1.8 mm and of the others to 2.9 mm.",
             on=("slot_covers",), shows=("slot_covers",), uses=("slot_cover",), tools=("knife", "calipers"),
             checks=("slot_cover: how deep the strip reaches", "slot_cover: how deep the back piece")),
        Step("strip-front",
             "Press the six pieces in: back from {strip_back_start} mm above the column's foot, lower left from "
             "{strip_left_start} mm, upper left 1 mm past the lower switch brackets.",
             fits=("slot_covers",)),
        Step("encoder-pod",
             "Slide the encoder pod on from the right, its rear notch over the cord, and drive its screw from "
             "the rear.",
             fits=("encoder_cover",),
             hw=(Pick("screws", ("encoder_cover",)),)),
        Step("head-cap",
             "Screw the head cap on and slide the drip tray in from the front.",
             fits=("head_cap", "drip_tray"),
             hw=(Pick("screws", ("head_cap",)),)),
        Step("lid-nuts",
             "Draw a nut into each lid boss's pocket from the boss's inner face with a lid screw and take the "
             "screw out again.",
             on=LIDS,
             hw=(Pick("nuts", LIDS),),
             uses=("m3x10",), tools=("hex-2.5",),
             done="Each nut snaps past two ridges and stays."),
        Step("lids",
             "Fit the front lids from the side, the right one first, and the rear lids from behind, each with its "
             "rear edge raised.",
             fits=LIDS,
             hw=(Pick("screws", LIDS),),
             warn=("Bring the motor's leads up through the rear-right lid's slot.",)),
        Step("hood",
             "Press the hood straight down behind the column's foot, over the two signal cables.",
             fits=("foot_hood",)),
        Step("turret",
             "Press the grommet into the closed end of the lid's slot round the motor's leads, slit toward the "
             "column, and slide the motor turret on from the right.",
             fits=("lead_grommet", "motor_cover"),
             hw=(Pick("screws", ("motor_cover",)),)),
    ))

CALIBRATE = Chapter("calibrate", "Calibrate", "", (
    Step("motor-heat",
         "Hold the motor energised for 30 minutes with the turret on and measure its case.",
         shows=("motor_cover",), tools=("thermometer",),
         done="50 °C or less.",
         see="TB6600 current"),
    Step("carriage-holds",
         "Switch off at the rocker and move the carriage by hand.",
         shows=("carriage_plate",),
         done="It stays where it is put."),
    Step("sway",
         "Push 5 N sideways at the upper knob against a dial indicator.",
         shows=("upper_knob",), tools=("spring-scale", "dial-indicator"),
         checks=("foot_pad: sway under 5 N",),
         done="0.25 mm or less.",
         see="Strong enough, stiff enough"),
    Step("tap-test",
         "Film the upper knob in slow motion against a fixed ruler, flick the head sideways and count the frames "
         "in five swings.",
         shows=("column",), tools=("slow-motion", "ruler"),
         done="60 frames or fewer at 240 frames a second, 30 at 120: 20 Hz or more.",
         see="Strong enough, stiff enough"),
    Step("counts",
         "Set Encoder (step/mm) to 60, click Write to device, switch off and on, and jog 10 mm at 1 mm/s against "
         "a dial indicator on the carriage.",
         shows=("carriage_plate", "encoder"), tools=("dial-indicator",),
         warn=("Repeat after any belt re-tension.",),
         done="The dial's travel and the change in Machine Position agree within 0.08 mm.",
         see="Belt tension"),
    Step("compliance",
         "Clamp a steel strip in both grips, press Zero force and Zero length and jog 0.05 mm at a time until "
         "Sample Force reads 10 N, at three heights.",
         shows=("upper_grip", "carriage_plate"),
         done="Sample Position reads 0.12 mm or less at each height."),
))

CHAPTERS = (FIRST_POWER, CLOSE_UP, CALIBRATE)
