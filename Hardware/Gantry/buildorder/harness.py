"""Chapters 14 to 17: the harness in the plinth: its leads cut on the bench, then the drive side's runs, the Edge's
loops and host ports, and power with the relay chain.

A run is cut and terminated in one step (`make`) and routed, tied, crimped and plugged in over one or more
(`lay`): the card of the step that cuts a run gives its wire, its length and its colours, and the card of a step
that fits one of its ends gives where each core goes. The two signal cables from the column go lowest; the
rear-left bay's runs, the rear-right bay's and the bundle to junction X1 go over them; the motor's leads go in
last. A saddle's tie is closed by the step that lays the last lead through it.
"""

from __future__ import annotations

from buildorder.model import Chapter, Step

FROM_COLUMN = ("W4", "W2")                         # the force cable and the encoder's cord, out of the back slot
ESTOP_PAIRS = ("W6a", "W6b")                       # the relay chain's pair and the firmware's sense pair
SOFT_LEADS = ("W5b", "W5c")                        # the two soft limit switches' leads, to the Edge's loops
ESD_LEADS = ("W5a", "W5d")                         # the two ESD switches' leads, to junction X1
FLAG = ("heat_shrink_white",)                      # the white heat-shrink a run's flags are cut from
CUT = ("wire-strippers", "heat-gun")               # what cutting and flagging a run takes

TIES = "A lead lies in every saddle it passes, and a saddle's tie is closed only at the step whose chip counts it."
REFERENCE = "J14's silkscreen reads ENDUpper and J16's reads Door: go by the reference, not the name."

CUTTING = Chapter(
    "harness-cut", "Harness: cut the leads",
    "Every lead cut for the plinth is cut, flagged and given its bench-fitted ends here. Each card gives its lead's "
    "wire, its length and its colours. Pull-test every 0.25 mm² ferrule.", (
        Step("estop-pairs-cut",
             "Cut W6a and W6b and fit ferrules at their E-stop ends.",
             make=ESTOP_PAIRS, ends=("W6a", "W6b: ferrule"),
             uses=FLAG, tools=(*CUT, "crimper-ferrule"),
             done="Each pair is its length and flagged at both ends.",
             see="The harness"),
        Step("step-cores-cut",
             "Cut W10's three pairs and fit ferrules at their driver ends.",
             make=("W10",), ends=("W10: ferrule",),
             uses=FLAG, tools=(*CUT, "crimper-ferrule"),
             done="Each pair is its length, and the run is flagged at both ends."),
        Step("sense-pair-cut",
             "Cut W11f and fit ferrules at its driver end.",
             make=("W11f",), ends=("W11f: ferrule",),
             uses=FLAG, tools=(*CUT, "crimper-ferrule"),
             done="The pair is its length and flagged at both ends."),
        Step("sense-resistor",
             "Cut W11f's red core and solder the 2.2 kΩ resistor in between the two cut ends.",
             shows=("driver",), uses=("r_2k2",), tools=("wire-strippers", "soldering-iron"),
             done="The resistor is in line in the red core, the one for the driver's VCC.",
             see="What the firmware senses"),
        Step("sense-resistor-sleeve",
             "Heat-shrink the resistor and both of its joints.",
             shows=("driver",), uses=("heat_shrink_kit",), tools=("heat-gun",),
             done="The resistor is covered from end to end."),
        Step("loop-links-cut",
             "Cut W11h's five cores.",
             make=("W11h",), uses=FLAG, tools=CUT,
             done="Each core is its length."),
        Step("reset-pair-cut",
             "Cut W7 and fit ferrules at RESET's end and on the black core's other end, for K1.",
             make=("W7",), ends=("W7",),
             uses=FLAG, tools=(*CUT, "crimper-ferrule"),
             done="The pair is its length and flagged at both ends.",
             see="The relay chain"),
        Step("motor-branch-cut",
             "Cut W11b's three pieces and fit their ferrules.",
             make=("W11b",), ends=("W11b: ferrule",),
             uses=FLAG, tools=(*CUT, "crimper-ferrule"),
             done="Each piece is its length.",
             see="Power"),
        Step("edge-feed-cut",
             "Cut W11d, crimp the SL two-way housing on and mark the core in its way 1.",
             make=("W11d",), ends=("W11d",), uses=FLAG, tools=(*CUT, "crimper-contacts"),
             done="The pair is its length and flagged at both ends, and the core for SW is marked."),
    ))

DRIVE_SIDE = Chapter(
    "harness-drive", "Harness: the drive side",
    TIES + " A cable that comes on a device is trimmed at its far end only. "
    "Flag both ends of every lead 20 mm from its last tie.", (
        Step("column-cables-out",
             "Lead the force cable and the encoder's cord out of the back slot on one bend, over the rear bracket's "
             "cut leg and onto the fin in the rear-left tray.",
             lay=FROM_COLUMN,
             warn=("These two go lowest: every run that crosses the rear spoke goes over them.",
                   "The cord bends no tighter than a 28 mm radius, the force cable no tighter than 33 mm."),
             done="They make one quarter turn onto the fin, which stands in the tray's low notch.",
             see="The harness"),
        Step("column-cables-tie",
             "Close one tie round both on the fin, the force cable on the fin and the cord on top of it.",
             lay=FROM_COLUMN, ties=("RL-Q",)),
        Step("force-cable-across",
             "Take the force cable in an S across the bay into the saddle between J9 and J19.",
             lay=("W4",)),
        Step("force-cable-j9",
             "Crimp the force cable's six-way housing on, the drain in pin 6, and plug it into J9.",
             lay=("W4",), ends=("W4: Edge J9",), tools=("wire-strippers", "crimper-contacts"),
             warn=("Go by the colours you wrote down at J1.", "J19 stays unplugged."),
             see="The drive side"),
        Step("cord-strip",
             "Strip the cord's jacket 7 mm past the fin and take its cores over the force cable, level, to above "
             "J20 and J25.",
             lay=("W2",), tools=("wire-strippers",),
             warn=("Trim the cord at this end only.",)),
        Step("cord-plug",
             "Crimp the cord's A, B and 0 V cores and its drain into ways 1, 3, 5 and 6 of the J20 housing, and "
             "plug it in.",
             lay=("W2",), ends=("W2: Edge J20",), tools=("crimper-contacts",),
             checks=("encoder: open collector",),
             see="The drive side"),
        Step("drive-5v-lay",
             "Lay W11g from the carrier's saddle right along the rear wall and forward along the spoke-side wall "
             "to the bridge beside J21.",
             lay=("W11g",)),
        Step("encoder-5v-plug",
             "Crimp the cord's +V core into way 2 of the J25 housing, W11g's green into way 1 and its white into "
             "way 3, and plug it in.",
             lay=("W2", "W11g"), ends=("W2: Edge J25", "W11g: Edge J25"), tools=("crimper-contacts",)),
        Step("step-cores-lay",
             "Lay W10 from J21 back along the spoke-side wall, over the rear spoke at the back notches and forward "
             "to the floor saddles in front of the driver.",
             lay=("W10",), ties=("RR-G1",),
             warn=("Signal block on the left: W10 stops at the first floor saddle from the left. On the right: on "
                   "to the third.",
                   "Leave its six ferrules free: they are landed after the 5 V is measured."),
             see="The harness"),
        Step("drive-5v-splice",
             "Solder W11g's red core onto the red of W10's red and white pair under heat-shrink, short of the J21 "
             "housing.",
             lay=("W10", "W11g"), uses=("heat_shrink_kit",), tools=("soldering-iron", "heat-gun"),
             done="The spliced red is W10's SC_5V core, for J21 way 1 and the driver's ENA+.",
             see="The drive side"),
        Step("step-cores-plug",
             "Crimp W10's six cores and W11g's black core into the J21 housing and plug it in.",
             lay=("W10", "W11g"), ends=("W10: Edge J21", "W11g: Edge J21"), tools=("crimper-contacts",),
             warn=("Ways 2 and 3: the black pair's red and black. Ways 5 and 4: the green pair's green and white.",
                   "Way 1: the spliced red. Way 7: that pair's white. Way 8: W11g's black."),
             see="The drive side"),
        Step("sense-pair-lay",
             "Lay W11f from the driver with W10 over the spoke to the bridge beside J17.",
             lay=("W11f",),
             warn=("Signal block on the left: from the fourth floor saddle and the first. On the right: straight "
                   "off the bridge in the bay's front corner.",)),
        Step("sense-pair-plug",
             "Crimp W11f into its three-way housing, black in way 1 and red in way 2, and plug it into J17.",
             lay=("W11f",), ends=("W11f: Edge J17",), tools=("crimper-contacts",)),
    ))

LOOPS = Chapter(
    "harness-loops", "Harness: the loops and the host ports",
    TIES + " Each loop on the Edge is two housings that share a core of W11h. " + REFERENCE, (
        Step("loop-links-lay",
             "Lay W11h's cores from J5, J6, J7 and J8 along the rear wall's saddles and round the corner to the "
             "bridge beside J13 to J16.",
             lay=("W11h",)),
        Step("soft-leads-lay",
             "Lay W5b and W5c from the column's foot left on the top steel piece, in through the rear-left notch, "
             "and along the walls to the bridge beside J13 to J16.",
             lay=SOFT_LEADS,
             warn=("Twist each pair from the steel piece on.",)),
        Step("soft-leads-on",
             "Take each lead's red core on round the next corner to the rear wall's saddle beside its connector, "
             "J7 for W5b and J6 for W5c.",
             lay=SOFT_LEADS),
        Step("estop-pairs-land",
             "Land W6a's ferrules in the E-stop's NC contact block and W6b's in its NO block.",
             lay=ESTOP_PAIRS, tools=("screwdriver",),
             see="The relay chain"),
        Step("estop-pairs-lay",
             "Lay W6a and W6b together from the E-stop over the cross beam and along the rear-right bay's wall to "
             "the bridge by the front notch.",
             lay=ESTOP_PAIRS, ties=("FR-F1", "FR-F2", "TB-FR-a", "RR-S3")),
        Step("estop-sense-on",
             "Take W6b on over the spoke at the back notches: its white core to the bridge beside J13, its red "
             "core along the rear wall to the saddle beside J5.",
             lay=("W6b",), ties=("TB-RR-W5",)),
        Step("loop-estop",
             "Crimp the E-stop's loop: J5 takes W6b's red in way 1 and W11h's black in way 3, J13 the black in "
             "way 1 and W6b's white in way 2.",
             lay=("W11h", "W6b"), ends=("W11h: Edge J5", "W11h: Edge J13", "W6b: Edge J13", "W6b: Edge J5"),
             tools=("crimper-contacts",),
             see="What the firmware senses"),
        Step("loop-upper-soft",
             "Crimp the upper soft loop: J6 takes W5c's red in way 1 and W11h's green in way 3, J16 the "
             "green in way 1 and W5c's white in way 2.",
             lay=("W11h", "W5c"), ends=("W11h: Edge J6", "W11h: Edge J16", "W5c"), tools=("crimper-contacts",)),
        Step("loop-lower-soft",
             "Crimp the lower soft loop: J7 takes W5b's red in way 1 and W11h's white in way 3, J15 that "
             "white in way 1 and W5b's white in way 2.",
             lay=("W11h", "W5b"), ends=("W11h: Edge J7", "W11h: Edge J15", "W5b"), tools=("crimper-contacts",)),
        Step("loop-door",
             "Crimp the door link: J8 takes W11h's red in way 1 and its last white in way 3, J14 the red in way 2 "
             "and the white in way 1.",
             lay=("W11h",), ends=("W11h: Edge J8", "W11h: Edge J14"), tools=("crimper-contacts",)),
        Step("loop-plug",
             "Plug the eight housings in.",
             lay=("W11h",),
             warn=(REFERENCE,),
             done="The door link is in J14."),
        Step("ctrl-lead-lay",
             "Lay W12b from the block's right end round the bay's corner and under the block's arm to the post "
             "behind J4.",
             lay=("W12b",), ties=("RL-P2",),
             see="The two USB ports"),
        Step("ctrl-lead-plug",
             "Crimp W12b into the J4 housing, red in way 1, green in way 2, white in way 3 and black in way 6, "
             "and plug it into J4.",
             lay=("W12b",), ends=("W12b",), tools=("crimper-contacts",)),
        Step("prog-ribbon-lay",
             "Lay W12d forward along the spoke-side wall to the saddle between J9 and J19.",
             lay=("W12d",), ties=("TB-RL-E2",),
             see="The two USB ports"),
        Step("prog-ribbon-plug",
             "Trim W12d at J1, crimp its four ways into the J1 housing and plug it into J1.",
             lay=("W12d",), ends=("W12d",), tools=("side-cutters", "wire-strippers", "crimper-contacts")),
    ))

POWER = Chapter(
    "harness-power", "Harness: power and the relay chain",
    "Every core into junction X1 goes in a lever of its own, tied in the shelf slot beside its Wago. The runs bound "
    "for X1 from the left-hand bays go as one bundle through the front notches over the rear spoke, back along the "
    "rear-right bay's spoke-side wall over the driver, and down only at the jack: nothing goes down the wall beside "
    "the driver. " + TIES, (
        Step("motor-branch-lay",
             "Lay W11b: F1 to K1 11, K1 14 to the resistor, the resistor to the driver's VCC.",
             lay=("W11b",), ties=("RR-F6", "RR-R", "RR-F3", "RR-G3"), tools=("screwdriver",),
             warn=("Signal block on the left: its last piece stops at the fifth floor saddle. On the right: on "
                   "through the fourth to the second.",),
             see="Power"),
        Step("resistor-splice",
             "Butt-splice the resistor's two leads to W11b under heat-shrink.",
             lay=("W11b",), ends=("W11b: butt_splice",),
             uses=("heat_shrink_kit",), tools=("crimper-terminals", "heat-gun")),
        Step("logic-cores-lay",
             "Lay W11c's cores: F2 and K1 21 over the DIN rail and left along the shelf into X1's SW and N3, "
             "K1 A2 down onto the shelf into 0 V.",
             lay=("W11c",), ties=("RR-E1", "RR-F8"), tools=("screwdriver",),
             warn=("K1 is drawn with its coil terminals, A1 and A2, at the rear and its contacts at the front: go by "
                   "the numbers on yours.",),
             see="The relay chain"),
        Step("hold-in-link",
             "Fit the link from K1 24 to A1 along K1's side.",
             lay=("W11c",), tools=("screwdriver",),
             warn=("Leave room in A1: RESET's black core lands there too.",),
             see="The relay chain"),
        Step("supply-cores-lay",
             "Lay W11a's cores from the jack: + to F1, one 0 V into X1, the other 0 V forward and along the floor "
             "saddles to the driver's GND.",
             lay=("W11a",), ties=("TB-RR-W2", "RR-F1", "RR-F2"), tools=("screwdriver",),
             warn=("Signal block on the left: by the first and fourth floor saddles. On the right: straight off "
                   "the bridge in the bay's front corner.",),
             see="Power"),
        Step("sense-pair-land",
             "Land W11f's red core on the driver's VCC and its black core on GND.",
             lay=("W11f",), tools=("screwdriver",),
             see="What the firmware senses"),
        Step("estop-chain-on",
             "Take W6a back over the driver at the bridges' height, down onto the saddle in front of the jack, and "
             "into X1: green in SW and black in N1.",
             lay=("W6a",),
             see="The relay chain"),
        Step("reset-pair-land",
             "Land the two ferrules at W7's RESET end in RESET's contact block.",
             lay=("W7",), tools=("screwdriver",),
             see="The relay chain"),
        Step("reset-pair-lay",
             "Lay W7 from RESET over the cross beam, along the rear-left bay's wall and through the front notches "
             "to the shelf behind the Wagos.",
             lay=("W7",), ties=("FL-F1", "FL-F2", "TB-FL-a")),
        Step("reset-pair-x1",
             "Put W7's green core into X1's N3 and land its black core in K1's A1, beside the link.",
             lay=("W7",), ties=("RR-N3",), tools=("screwdriver",),
             see="The relay chain"),
        Step("rocker-pair-lay",
             "Lay W8 from the jack through the front notches and along the rear-left bay's wall to the rocker, and "
             "push its receptacles on.",
             lay=("W8",), ties=("FL-W1", "FL-W2", "RR-P1"),
             warn=("It is too stiff to dip to a bridge: tie it twice on the front-left bay's outer wall and let "
                   "it lie above the saddles.",),
             see="The harness"),
        Step("rocker-core-land",
             "Land W8's other core in F2.",
             lay=("W8",), ties=("RR-N2",), tools=("screwdriver",),
             see="Power"),
        Step("esd-leads-lay",
             "Lay W5a and W5d from the column's foot left on the top steel piece, in through the rear-left notch, "
             "and with the bundle to X1.",
             lay=ESD_LEADS,
             warn=("Twist each pair from the steel piece on.",),
             done="W5a's green is in N3 and its black in N2, W5d's green in N1 and its black in N2.",
             see="The relay chain"),
        Step("frame-bond-lay",
             "Lay W13 from the frame bond's lug with the bundle to X1 0 V.",
             lay=("W13",), ties=("RL-S2",),
             see="Power"),
        Step("edge-feed-lay",
             "Plug W11d into J2 and lay it by the saddle between J9 and J19 with the bundle to X1, its marked "
             "core into SW and the other into 0 V.",
             lay=("W11d",),
             warn=("It shares the force cable's saddle and never goes down to the floor strip.",)),
        Step("dcdc-feed-lay",
             "Lay W11e from the DC-DC along the rear-left bay's walls and with the bundle to X1, its marked core "
             "into SW and the other into 0 V.",
             lay=("W11e",), ties=("RL-N4", "RL-N3", "RL-N2", "RL-N1", "TB-RL-E6", "TB-RL-E5", "RL-E3"),
             warn=("Keep it under the lid's screw boss until it is past it.",)),
        Step("bundle-tie",
             "Close the bundle's ties: either side of the rear spoke, on the two saddles over the driver and in "
             "the Wago holder's three shelf slots.",
             shows=("spoke_r", "wago_holder"),
             ties=("TB-RL-Sa", "RL-S1", "RR-J2", "RR-J1", "WAG-1", "WAG-2", "WAG-3"),
             done="It crosses the rear spoke just under the lid, above the two signal cables, and does not rest on "
                  "the notch's floor.",
             see="The harness"),
        Step("x1-check",
             "Check X1 from the left end, front row first: SW, 0 V, SW, N1, 0 V, N3, N2, 0 V.",
             shows=("wagos",),
             done="One core in each lever."),
        Step("motor-leads-tie",
             "Tie the motor's leads to the lead arm.",
             lay=("W1",), ties=("MOTOR-ARM",),
             warn=("Tie them before they drop: the arm moves with the motor when the belt is tensioned.",)),
        Step("motor-leads-down",
             "Take the motor's leads down to the cross beam, right along it, in over the notch bridge and down "
             "the upright saddle beside the driver's motor terminals.",
             lay=("W1",), ties=("TB-RR-Sa", "RR-S1", "RR-S2"),
             warn=("They do not go down to the floor.",
                   "Signal block on the left: down the first upright saddle. On the right: on along the wall to "
                   "the second.")),
        Step("motor-leads-land",
             "Trim the motor's leads at the driver, fit ferrules and land A+, A−, B+ and B−.",
             lay=("W1",), ends=("W1",), tools=("wire-strippers", "crimper-ferrule", "screwdriver"),
             warn=("24 AWG leads take the 0.25 mm² ferrules, 22 AWG the 0.34.",)),
        Step("walk-leads",
             "Walk every lead.",
             shows=("edge_board", "driver", "wagos"),
             done="Each is tied beside its terminal and at every saddle it passes, and flagged at both ends."),
    ))

CHAPTERS = (CUTTING, DRIVE_SIDE, LOOPS, POWER)
