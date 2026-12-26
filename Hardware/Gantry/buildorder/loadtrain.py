"""Chapters 7 to 11: the lower grip, the load cell and upper grip, the head, its cables, the limit switches.

The two grips are the same jaw frame built the same way: the lower one is part of the carriage plate and is
built on the machine, the upper one is built on the bench, on the load cell on its saddle. Every T-nut of the arm
goes in before the saddle, which closes the arm's front end. The two cables of the column's back slot are laid
before the cable cover closes over them, and each switch bracket is made up whole before it goes into the slot.
"""

from __future__ import annotations

from buildorder.model import Chapter, Pick, Step

SWITCH_PLACES = ("esd_lo", "soft_lo", "soft_hi", "esd_hi")            # from the bottom of the column up
BRACKETS = tuple(f"endstop_{p}" for p in SWITCH_PLACES)
SWITCHES = tuple(f"switch_{p}" for p in SWITCH_PLACES)
SWITCH_LEADS = ("W5a", "W5b", "W5c", "W5d")                           # lower ESD, lower soft, upper soft, upper ESD
SWITCH_TIES = ("ES-ESD-LO", "ES-SOFT-LO", "ES-SOFT-HI", "ES-ESD-HI")      # the saddle behind each bracket's wall
ARM_PARTS = ("cell_plate", "ds2_carrier", "head_cap", "cable_cover")  # the parts whose T-nuts are in the arm's slots
LOAD_TRAIN = "The load train, and how it stays in line"               # the README heading the grips and gauge cite


def grip(where: str, jaw: str, on: tuple[str, ...] = ()) -> tuple[Step, ...]:
    """The eight steps that build a grip in its jaw frame: the lower one on the machine, the upper one on the bench.
    `jaw` is the action that puts the loose jaw on, which depends on which way up the frame is."""
    loose, pins, washers, knob = (f"{where}_{part}" for part in ("jaw", "pins", "washers", "knob"))
    return (
        Step(f"{where}-square-nut",
             "Drop a blackened square nut into the square trap in the back wall, from the channel.",
             on=on,
             hw=(Pick("black_nuts", (loose,), record="nut_m6_square_thin"),)),
        Step(f"{where}-knob-bolt",
             "Thread the knob bolt through the square nut from outside.",
             on=on,
             hw=(Pick("screws", (loose,)),),
             warn=("No washer under it.",)),
        Step(f"{where}-tip-nut",
             "Threadlock a second nut on the bolt's tip.",
             on=on,
             hw=(Pick("black_nuts", (loose,), record="nut_m6"),),
             uses=("threadlocker",), tools=("spanner",),
             warn=("Threadlocker on steel only: it cracks PETG.",)),
        Step(f"{where}-jaw",
             jaw,
             fits=(loose,), on=on),
        Step(f"{where}-pins",
             "Press the two dowel pins in from the back wall's outer face, through the jaw, until each bottoms.",
             fits=(pins,), on=on,
             done="Each ends 4 mm under the face."),
        Step(f"{where}-washers",
             "Slide a black washer into each slit in the fixed jaw, push a black nut into each trap, and keep two "
             "washers for the tie screws' heads.",
             fits=(washers,), on=on,
             hw=(Pick("black_nuts", (washers,)),)),
        Step(f"{where}-tie-screws",
             "Push the two tie screws through, a black washer under each head, and snug them with threadlocker.",
             on=on,
             hw=(Pick("screws", (washers,)),),
             uses=("threadlocker",),
             warn=("Snug only: torque bends the frame shut.",)),
        Step(f"{where}-knob",
             "Press the knob onto the bolt's hex head.",
             fits=(knob,), on=on),
    )


LOWER_GRIP = Chapter("lower-grip", "Lower grip", "The lower grip is built on the carriage.", grip(
    "lower", "Drop the loose jaw onto the bolt's tip."))

UPPER_GRIP = Chapter("upper-grip", "Load cell and upper grip",
                     "All of this is bench work, on the saddle. The upper grip is built the way the lower one was.", (
    Step("gate-post",
         "Snip the thin post out of the saddle's gate.",
         on=("cell_plate",), shows=("cell_plate",),
         tools=("side-cutters",),
         done="The gate is open."),
    Step("clamp-nut",
         "Drop a nut into the trap in the saddle's top face.",
         on=("cell_plate",),
         hw=(Pick("nuts", ("lead_clamp",)),)),
    Step("cell-on-saddle",
         "Screw the load cell to the saddle from above.",
         fits=("load_cell",), on=("cell_plate",),
         hw=(Pick("screws", ("load_cell",)),),
         see=LOAD_TRAIN),
    Step("cell-leads",
         "Fold the cell's leads back at the end of their sleeve and lay them beside the sleeve, across the bay "
         "under the saddle and out through the gate.",
         on=("cell_plate",), shows=("load_cell", "cell_plate"),
         warn=("Do not shorten the leads here: they are trimmed at J2 later, and 125 mm must stay free from the "
               "end of the sleeve.",),
         done="The leads leave through the gate with no kink."),
    Step("lead-clamp",
         "Fit the lead clamp with the leads in its groove.",
         fits=("lead_clamp",), on=("cell_plate",),
         hw=(Pick("screws", ("lead_clamp",)),)),
    Step("grip-pad",
         "Check that the pad the cell sits on in the upper grip is flat.",
         on=("upper_grip",), shows=("upper_grip",),
         done="Nothing stands proud of it."),
    Step("upper-grip",
         "Push the bare upper grip onto the cell's free end, back against the cell's end face.",
         fits=("upper_grip",), on=("load_cell",),
         see=LOAD_TRAIN),
    Step("upper-grip-screws",
         "Drive two screws up through the grip's floor into the cell.",
         on=("upper_grip",),
         hw=(Pick("screws", ("upper_grip",)),),
         warn=("The first time, each screw pierces a one-layer skin under the pad the cell sits on.",)),
    *grip("upper", "Hold the saddle upside down and drop the loose jaw onto the bolt's tip.", on=("upper_grip",)),
))

HEAD = Chapter("head", "Head",
               "The saddle on the arm is the one joint of the load train set by hand: its two screws stay snug, "
               "not tight, until the alignment gauge has lined the grips up.", (
    Step("carrier-nuts",
         "Slide a nut into each of the DS2 carrier's two boss slots.",
         on=("ds2_carrier",),
         hw=(Pick("nuts", ("board",)),)),
    Step("board-on-carrier",
         "Screw the DS2 Addon on, components up.",
         fits=("board",), on=("ds2_carrier",),
         hw=(Pick("screws", ("board",)),)),
    Step("tnuts-arm-top",
         "Put five T-nuts in the arm's top slot at their marks, each turned a quarter turn under the hooks.",
         hw=(Pick("tnuts", ARM_PARTS, into="arm", face="top"),),
         marks=True, tools=("ruler",),
         warn=("Every T-nut of the arm goes in now: the saddle closes the arm's front end.",)),
    Step("tnuts-arm-bottom",
         "Put one T-nut in the arm's bottom slot at its mark.",
         hw=(Pick("tnuts", ARM_PARTS, into="arm", face="bottom"),),
         marks=True, tools=("ruler",)),
    Step("tnuts-arm-left",
         "Put one T-nut in the arm's left slot at its mark.",
         hw=(Pick("tnuts", ARM_PARTS, into="arm", face="left"),),
         marks=True, tools=("ruler",)),
    Step("tnuts-arm-right",
         "Put two T-nuts in the arm's right slot at their marks.",
         hw=(Pick("tnuts", ARM_PARTS, into="arm", face="right"),),
         marks=True, tools=("ruler",),
         done="Nine went in."),
    Step("saddle",
         "Slide the saddle, with the cell and the upper grip, onto the arm from the front until it meets the column.",
         fits=("cell_plate",)),
    Step("saddle-screws",
         "Bring the saddle forward 0.8 mm and start its two screws, one down through its strap and one up behind "
         "the cell, snug, not tight.",
         hw=(Pick("screws", ("cell_plate",)),)),
    Step("carrier",
         "Set the carrier on the arm's top, its keys in the slot's mouth, and drive its two screws.",
         fits=("ds2_carrier",),
         hw=(Pick("screws", ("ds2_carrier",)),)),
    Step("gauge-in",
         "Drop the alignment gauge into the open lower grip and close that knob.",
         shows=("carriage_plate", "lower_knob"), tools=("align-gauge",),
         done="The lower grip holds the gauge.",
         see=LOAD_TRAIN),
    Step("gauge-up",
         "Raise the carriage slowly by hand until the gauge's top slides into the open upper grip.",
         shows=("carriage_plate", "upper_grip"), tools=("align-gauge",),
         done="The gauge's top is in the upper grip."),
    Step("gauge-closed",
         "Close the upper knob.",
         shows=("upper_grip", "upper_knob"), tools=("align-gauge",),
         done="The gauge sits on both fixed jaws and between both jaw blocks."),
    Step("saddle-tight",
         "Tighten the saddle's two screws.",
         shows=("cell_plate",), tools=("hex-4",),
         done="Both are tight with the gauge still closed in both grips."),
    Step("gauge-out",
         "Open both knobs and take the gauge out.",
         shows=("lower_knob", "upper_knob"), tools=("align-gauge",),
         done="It comes out freely."),
))

HEAD_CABLES = Chapter("head-cables", "Cables in the head",
                      "A cable that comes on a device is never cut at the device: trim it at its far end only.", (
    Step("cell-leads-up",
         "Lead the cell's leads (W3) up behind the saddle's right cheek and tie them to the carrier's front wall.",
         lay=("W3",), ties=("DS2-J2",)),
    Step("cell-leads-plug",
         "Trim the cell's leads to reach J2, crimp the 4-way housing on and plug it into J2.",
         lay=("W3",), ends=("W3",), tools=("wire-strippers", "crimper-contacts")),
    Step("force-cable-cut",
         "Cut the force cable (W4) and strip 35 mm of its jacket at one end.",
         make=("W4",), tools=("wire-strippers",),
         done="35 mm of its cores are free of the jacket at one end."),
    Step("force-cable-drain",
         "Cut the force cable's drain wire back at that end and sleeve it.",
         shows=("board",), uses=("heat_shrink_kit",), tools=("heat-gun",),
         done="No bare drain wire shows at that end."),
    Step("force-cable-plug",
         "Crimp the 5-way housing on and plug it into J1 on the DS2 Addon.",
         lay=("W4",), ends=("W4: DS2 Addon J1",), tools=("crimper-contacts",),
         done="You have written down which colour is on 3V3, GND, RX and TX: the Edge end follows it."),
    Step("force-cable-fin",
         "Tie the force cable at the three windows of the carrier's long fin.",
         lay=("W4",), ties=("DS2-J1", "DS2-S", "DS2-R")),
    Step("force-cable-arm",
         "Take the force cable over the arm's rear end, down the gap, and tie it at the tie saddle on the top "
         "plate's tab.",
         lay=("W4",), ties=("TP-T",)),
    Step("force-cable-slot",
         "Lay the force cable into the back slot's mouth on the left side and down the slot to the column's foot, "
         "at the back of the slot.",
         lay=("W4",)),
    Step("encoder-cord",
         "Lead the encoder's cord (W2) out of its gland toward where the pod's rear-top corner will be, and down "
         "behind the idler bracket's tower.",
         lay=("W2",),
         warn=("No bend tighter than a 28 mm radius.",)),
    Step("encoder-cord-slot",
         "Take the cord round the column's rear right edge into the middle of the back slot's mouth and down to "
         "the foot, in front of the force cable.",
         lay=("W2",)),
    Step("cable-cover",
         "Fit the cable cover from behind, its key in the back slot's mouth under both cables.",
         fits=("cable_cover",),
         hw=(Pick("screws", ("cable_cover",)),)),
))

LIMIT_SWITCHES = Chapter("limit-switches", "Limit switches",
                         "From the bottom up the brackets are lower ESD (E), lower soft (S), upper soft (S) and "
                         "upper ESD (E). Each is made up on the bench with its switch and its lead. Tighten a "
                         "fitted bracket's screw with the key through the hole in the hood's side.", (
    Step("bracket-screws",
         "Put each bracket's screw into its hole in the plate, from inside the hood.",
         on=BRACKETS,
         hw=(Pick("screws", BRACKETS),),
         warn=("Do this first: once the switch is on, only the key reaches the screw.",)),
    Step("switch-nuts",
         "Push two black nuts straight into the traps in the back of each bracket's wall.",
         on=BRACKETS,
         hw=(Pick("black_nuts", SWITCHES),)),
    Step("switches",
         "Slide each switch between the hood's lip and the wall and drive two screws through the lip into the nuts.",
         fits=SWITCHES, on=BRACKETS,
         hw=(Pick("screws", SWITCHES),)),
    Step("switch-leads-cut",
         "Cut the four switch leads and flag both ends of each.",
         make=SWITCH_LEADS, uses=("heat_shrink_white",), tools=("wire-strippers", "heat-gun"),
         warn=("The lengths and colours differ: take each bracket's own.",),
         done="Each lead carries its run's name at both ends."),
    Step("switch-leads-solder",
         "Solder each lead's two cores to its switch's C and NC tabs and heat-shrink both.",
         on=BRACKETS, shows=SWITCHES,
         uses=("heat_shrink_kit",), tools=("soldering-iron", "heat-gun"),
         done="No bare joint shows on any switch."),
    Step("switch-leads-tied",
         "Take each lead through the hood's corner and tie it on the tie saddle behind the bracket's wall.",
         on=BRACKETS, shows=BRACKETS, ties=SWITCH_TIES,
         done="A pull on the lead does not reach the tabs."),
    Step("tnuts-switches",
         "Put four roll-in T-nuts in the column's left slot.",
         hw=(Pick("tnuts", BRACKETS),),
         warn=("Roll-in nuts only: a hammer nut here would lie across a switch lead.",),
         see="The extrusion, as measured"),
    Step("bracket-esd-lo",
         "Fit the lower ESD bracket (E) lowest, its key in the slot's mouth, its lead in through the mouth inside "
         "its end, and nip its screw into a T-nut.",
         fits=("endstop_esd_lo",), tools=("hex-4",),
         warn=("Nip the screw only, with the key through the hole in the hood's side: the switches are set later, "
               "under power.",),
         done="Its roller is {roller_esd_lo} mm above the column's foot.",
         see="Limit switches"),
    Step("bracket-soft-lo",
         "Fit the lower soft bracket (S) above it the same way, their pads meeting.",
         fits=("endstop_soft_lo",), tools=("hex-4",),
         done="Its roller is {roller_soft_lo} mm above the column's foot."),
    Step("bracket-soft-hi",
         "Fit the upper soft bracket (S) the same way, its roller {roller_soft_hi} mm above the column's foot.",
         fits=("endstop_soft_hi",), tools=("hex-4",),
         done="Its roller is {roller_soft_hi} mm above the column's foot."),
    Step("bracket-esd-hi",
         "Fit the upper ESD bracket (E) above it the same way, their pads meeting.",
         fits=("endstop_esd_hi",), tools=("hex-4",),
         done="Its roller is {roller_esd_hi} mm above the column's foot."),
    Step("switch-leads-lower",
         "Lay the lower pair's leads up the front lane, round one turn, and down the rear lane.",
         lay=("W5a", "W5b"),
         warn=("To slide a bracket past another lead's turn, lift the turn out through the mouth and tuck it back.",)),
    Step("switch-lead-upper-soft",
         "Fold the upper soft lead down the rear lane.",
         lay=("W5c",)),
    Step("switch-lead-upper-esd",
         "Fold the upper ESD lead down the front lane and cross it to the rear lane under the lowest bracket.",
         lay=("W5d",)),
    Step("switch-leads-out",
         "Bring the four leads together behind the hooks 70 mm above the column's foot and out through the mouth, "
         "as two layers of four cores, over the corner bracket's leg.",
         lay=SWITCH_LEADS,
         done="No lead lies across a T-nut."),
))

CHAPTERS = (LOWER_GRIP, UPPER_GRIP, HEAD, HEAD_CABLES, LIMIT_SWITCHES)
