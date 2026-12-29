"""Chapters 11 to 13: the harness in the plinth, one step a cable: the drive side's runs, the Edge's loops and host
ports, and power with the relay chain.

A run is cut and terminated in one step (`make`) and routed, tied, crimped and plugged in over one or more
(`lay`). A saddle's tie is closed by the step that lays the last lead through it.
"""

from __future__ import annotations

from buildorder.model import Chapter, Step

FROM_COLUMN = ("W4", "W2")                         # the force cable and the encoder's cord, out of the back slot
ESTOP_PAIRS = ("W6a", "W6b")                       # the relay chain's pair and the firmware's sense pair
SOFT_LEADS = ("W5b", "W5c")                        # the two soft limit switches' leads, to the Edge's loops
ESD_LEADS = ("W5a", "W5d")                         # the two ESD switches' leads, to junction X1
FLAG = ("heat_shrink_white",)                      # the white heat-shrink a run's flags are cut from
CUT = ("wire-strippers", "heat-gun")               # what cutting and flagging a run takes

RULES = "Cut and flag each lead from the cut list."

DRIVE_SIDE = Chapter(
    "harness-drive", "Harness: the drive side",
    RULES + " Pull-test each 0.25 mm² ferrule.", (
        Step("force-cable-j9",
             "Tie the force cable under the encoder's cord on the rear-left tray's fin and crimp the force cable "
             "into J9's housing, the drain in pin 6.",
             lay=FROM_COLUMN, ends=("W4: Edge J9",), ties=("RL-Q",), tools=("wire-strippers", "crimper-contacts"),
             warn=("RX and TX cross: J1's RX core goes to J9 pin 4, its TX core to pin 2.",
                   "Every later run crosses the rear spoke over these two."),
             see="The drive side"),
        Step("cord-plug",
             "Strip the cord's jacket to 7 mm past the fin and crimp its A, B and 0 V cores into J20's housing, "
             "the drain in way 6.",
             lay=("W2",), ends=("W2: Edge J20",), tools=("wire-strippers", "crimper-contacts"),
             checks=("encoder: open collector", "encoder: the cord's core colours"),
             warn=("Find A, B, 0 V and +V by the label on the encoder's body.",),
             see="The drive side"),
        Step("encoder-5v-plug",
             "Lay W11g from the carrier along the bay's walls to J21 and crimp its green and white with the cord's "
             "+V into J25's housing.",
             lay=("W2", "W11g"), ends=("W2: Edge J25", "W11g: Edge J25"), tools=("crimper-contacts",)),
        Step("step-cores-plug",
             "Cut W10, lay it from J21 over the rear spoke to the driver, splice W11g's red onto its red and white "
             "pair's red and crimp both into J21's housing.",
             make=("W10",), lay=("W10", "W11g"),
             ends=("W10: ferrule", "W10: Edge J21", "W11g: Edge J21"), ties=("RR-G1",),
             uses=(*FLAG, "heat_shrink_kit"),
             tools=(*CUT, "crimper-ferrule", "soldering-iron", "crimper-contacts"),
             warn=("Leave its six ferrules free of the driver.",),
             see="The drive side"),
        Step("sense-pair-lay",
             "Cut W11f, solder the 2.2 kΩ resistor into its red core's driver end under heat-shrink, lay it with W10 "
             "over the spoke and crimp it into J17's housing.",
             make=("W11f",), lay=("W11f",), ends=("W11f: ferrule", "W11f: Edge J17"),
             uses=(*FLAG, "r_2k2", "heat_shrink_kit"),
             tools=(*CUT, "crimper-ferrule", "soldering-iron", "crimper-contacts"),
             see="What the firmware senses"),
    ))

LOOPS = Chapter(
    "harness-loops", "Harness: the loops and the host ports",
    RULES, (
        Step("loop-links-lay",
             "Cut W11h's five cores and lay them from J5 to J8 along the rear wall's saddles to the bridge beside "
             "J13 to J16.",
             make=("W11h",), lay=("W11h",), uses=FLAG, tools=CUT),
        Step("soft-leads-lay",
             "Lay W5b and W5c from the column's foot along the top steel piece, in through the rear-left notch to "
             "J15 and J16, their red cores on to J7 and J6.",
             lay=SOFT_LEADS),
        Step("estop-pairs-lay",
             "Cut W6a and W6b and lay them from the E-stop's blocks over the cross beam to the rear-right bay, W6b "
             "on over the rear spoke to J13 and J5.",
             make=ESTOP_PAIRS, lay=ESTOP_PAIRS, ends=("W6a", "W6b: ferrule"),
             ties=("FR-F1", "FR-F2", "TB-FR-a", "RR-S3", "TB-RR-W5"),
             uses=FLAG, tools=(*CUT, "crimper-ferrule", "screwdriver"),
             see="The relay chain"),
        Step("loop-plug",
             "Crimp W11h's links with the E-stop's and soft switches' cores into the eight housings of J5 to J8 "
             "and J13 to J16 and plug them in.",
             lay=("W11h", "W6b", "W5c", "W5b"),
             ends=("W11h: Edge J5", "W11h: Edge J13", "W6b: Edge J13", "W6b: Edge J5",
                   "W11h: Edge J6", "W11h: Edge J16", "W5c", "W11h: Edge J7", "W11h: Edge J15", "W5b",
                   "W11h: Edge J8", "W11h: Edge J14"),
             tools=("crimper-contacts",),
             warn=("W11h's black links J5 to J13, its green J6 to J16, its first white J7 to J15, its red and "
                   "last white J8 to J14.",
                   "The board prints DOOR beside J14 and UPPER beside J16, next to it."),
             see="What the firmware senses"),
        Step("ctrl-lead-lay",
             "Lay W12b from the host-port block's right end, under the block's arm, to the post behind J4 and "
             "crimp it into J4's housing.",
             lay=("W12b",), ends=("W12b",), ties=("RL-P2",), tools=("crimper-contacts",),
             see="The two USB ports"),
        Step("prog-ribbon-lay",
             "Lay W12d along the spoke-side wall to the saddle between J9 and J19, trim it at J1 and crimp it "
             "into J1's housing.",
             lay=("W12d",), ends=("W12d",), ties=("TB-RL-E2",),
             tools=("side-cutters", "wire-strippers", "crimper-contacts"),
             warn=("The marked way goes in J1's pin 4, the end marked G, away from the square pad.",),
             see="The two USB ports"),
    ))

POWER = Chapter(
    "harness-power", "Harness: power and the relay chain",
    RULES + " The bundle to X1 runs through the front notches over the rear spoke, over the driver and down at "
    "the jack.", (
        Step("motor-branch-lay",
             "Cut W11b's three pieces and lay them: F1 to K1 11, K1 14 to the resistor's lead in a butt splice, "
             "the resistor's other lead to the driver's VCC.",
             make=("W11b",), lay=("W11b",), ends=("W11b: ferrule", "W11b: butt_splice"),
             ties=("RR-F6", "RR-R", "RR-F3", "RR-G3"),
             uses=(*FLAG, "heat_shrink_kit"),
             tools=(*CUT, "crimper-ferrule", "crimper-terminals", "screwdriver"),
             see="Power"),
        Step("logic-cores-lay",
             "Lay W11c's cores along the shelf: F2 to X1's SW, K1 21 to N3, K1 A2 to 0 V, and the link along K1's side "
             "from 24 toward A1.",
             lay=("W11c",), ties=("RR-E1", "RR-F8"), tools=("screwdriver",),
             warn=("Go by the numbers printed on K1.",
                   "Leave the link's A1 end bare and free.",),
             see="The relay chain"),
        Step("supply-cores-lay",
             "Lay W11a from the jack, + to F1, one 0 V into X1 and the other to the driver's GND with W11f's black, "
             "and land W11f's red on VCC.",
             lay=("W11a", "W11f"), ties=("TB-RR-W2", "RR-F1", "RR-F2"), tools=("screwdriver",),
             see="Power"),
        Step("estop-chain-on",
             "Take W6a back over the driver, down onto the saddle in front of the jack and into X1, green in SW "
             "and black in N1.",
             lay=("W6a",),
             see="The relay chain"),
        Step("reset-pair-lay",
             "Cut W7 and lay it from RESET over the cross beam, along the rear-left bay's wall and through the "
             "front notches, green into X1's N3, black into K1's A1.",
             make=("W7",), lay=("W7",), ends=("W7",), ties=("FL-F1", "FL-F2", "TB-FL-a", "RR-N3"),
             uses=FLAG, tools=(*CUT, "crimper-ferrule", "screwdriver"),
             warn=("Trim the link at A1 and ferrule it before it goes in the clamp with W7's black.",),
             done="Both ferrules hold a pull with A1 at 0.5 N·m.",
             see="The relay chain"),
        Step("rocker-pair-lay",
             "Lay W8 from the jack through the front notches and along the rear-left bay's wall to the rocker's "
             "tabs, its other core into F2.",
             lay=("W8",), ties=("FL-W1", "FL-W2", "RR-P1", "RR-N2"), tools=("screwdriver",),
             see="Power"),
        Step("esd-leads-lay",
             "Lay W5a, W5d and W13 with the bundle to X1: W5a's green in N3, W5d's green in N1, both blacks in N2 "
             "and W13 in 0 V.",
             lay=(*ESD_LEADS, "W13"), ties=("RL-S2",),
             see="The relay chain"),
        Step("edge-feed-lay",
             "Cut W11d and lay it from J2, and W11e from the DC-DC, with the bundle to X1, marked cores into SW and "
             "the others into 0 V.",
             make=("W11d",), lay=("W11d", "W11e"), ends=("W11d",),
             ties=("RL-N4", "RL-N3", "RL-N2", "RL-N1", "TB-RL-E6", "TB-RL-E5", "RL-E3",
                   "TB-RL-Sa", "RL-S1", "RR-J2", "RR-J1", "WAG-1", "WAG-2", "WAG-3"),
             uses=FLAG, tools=(*CUT, "crimper-contacts"),
             warn=("Mark W11d's way 1 core.",
                   "Keep W11e under the lid's screw boss.")),
        Step("motor-leads-land",
             "Tie the motor's leads to the lead arm and lay them along the cross beam, in over the notch "
             "bridge and down the upright saddle to the driver's motor terminals.",
             lay=("W1",), ends=("W1",), ties=("MOTOR-ARM", "TB-RR-Sa", "RR-S1", "RR-S2"),
             tools=("wire-strippers", "crimper-ferrule", "screwdriver", "multimeter"),
             checks=("motor: each coil's resistance",),
             warn=("24 AWG leads take the 0.25 mm² ferrules, 22 AWG the 0.34.",
                   "Black to A+, green to A−, red to B+, blue to B−, after a meter shows black–green and red–blue "
                   "are the two coils.")),
    ))

CHAPTERS = (DRIVE_SIDE, LOOPS, POWER)
