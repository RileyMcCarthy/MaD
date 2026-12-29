"""Chapters 6 to 8: the grips and the load cell, the head with its cables, the limit switches.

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


def grip(where: str, on: tuple[str, ...] = ()) -> tuple[Step, ...]:
    """The two steps that build a grip in its jaw frame: the lower one on the machine, the upper one on the bench,
    where the load cell it hangs from must not take the press."""
    backed = ("Back the fixed jaw on the bench while you press the pins and the knob, never the saddle or the cell.",)
    loose, pins, washers, knob = (f"{where}_{part}" for part in ("jaw", "pins", "washers", "knob"))
    return (
        Step(f"{where}-knob-bolt",
             "Drop the square nut into the back wall's trap from the channel, thread the knob bolt through it from "
             "outside and threadlock a second nut on the bolt's tip.",
             on=on,
             hw=(Pick("black_nuts", (loose,), record="nut_m6_square_thin"),
                 Pick("screws", (loose,)),
                 Pick("black_nuts", (loose,), record="nut_m6")),
             uses=("threadlocker",), tools=("spanner",),
             warn=("Keep threadlocker off the plastic.",)),
        Step(f"{where}-jaw",
             "Pin the loose jaw onto the bolt's tip, pins 4 mm under the face, fit the tie screws with threadlocker "
             "and press the knob on.",
             fits=(loose, pins, washers, knob), on=on,
             hw=(Pick("black_nuts", (washers,)), Pick("screws", (washers,))),
             uses=("threadlocker",),
             warn=("Snug the tie screws only.", *(backed if on else ()))),
    )


GRIPS = Chapter("grips", "Grips and load cell", "The upper grip is built on the bench, on the saddle.", (
    *grip("lower"),
    Step("cell-on-saddle",
         "Snip the post from the saddle's gate, drop a nut into its top trap and screw the load cell on from above.",
         fits=("load_cell",), on=("cell_plate",),
         hw=(Pick("nuts", ("lead_clamp",)), Pick("screws", ("load_cell",))),
         tools=("side-cutters",),
         see=LOAD_TRAIN),
    Step("lead-clamp",
         "Clamp the cell's leads out through the gate with the lead clamp.",
         fits=("lead_clamp",), on=("cell_plate",),
         hw=(Pick("screws", ("lead_clamp",)),),
         warn=("Do not cut the leads.",)),
    Step("upper-grip",
         "Push the upper grip onto the cell's free end, against its end face, and drive the screws up through "
         "its floor into the cell.",
         fits=("upper_grip",), on=("load_cell",),
         hw=(Pick("screws", ("upper_grip",)),),
         see=LOAD_TRAIN),
    *grip("upper", on=("upper_grip",)),
))

HEAD = Chapter("head", "Head", "", (
    Step("board-on-carrier",
         "Slide a nut into each boss slot of the DS2 carrier and screw the DS2 Addon on, components up.",
         fits=("board",), on=("ds2_carrier",),
         hw=(Pick("nuts", ("board",)), Pick("screws", ("board",)))),
    Step("tnuts-arm",
         "Put a T-nut in the arm's top, bottom, left and right slots at each mark.",
         hw=(Pick("tnuts", ARM_PARTS, into="arm"),),
         marks=True, tools=("ruler",)),
    Step("saddle",
         "Slide the saddle onto the arm, raise the carriage until the jaw tips are {gauge_gap} mm apart, clamp the "
         "alignment gauge in both grips and tighten the saddle's screws.",
         fits=("cell_plate",),
         hw=(Pick("screws", ("cell_plate",)),),
         shows=("carriage_plate", "lower_knob", "upper_grip", "upper_knob"),
         tools=("align-gauge",),
         done="The gauge lies on both fixed jaws' teeth, its two rails either side of both fixed-jaw blocks with no play.",
         see=LOAD_TRAIN),
    Step("carrier",
         "Set the carrier on the arm's top, its keys in the slot's mouth, and drive its screws.",
         fits=("ds2_carrier",),
         hw=(Pick("screws", ("ds2_carrier",)),)),
    Step("cell-leads-plug",
         "Lead the cell's leads up behind the saddle's right cheek, tie them to the carrier's front wall and trim "
         "and crimp them into J2's housing.",
         lay=("W3",), ends=("W3",), ties=("DS2-J2",), tools=("wire-strippers", "crimper-contacts")),
    Step("force-cable-plug",
         "Cut the force cable, strip 35 mm of its jacket, sleeve the cut-back drain, crimp it into J1's housing "
         "and tie it down the back slot's left.",
         make=("W4",), lay=("W4",), ends=("W4: DS2 Addon J1",), ties=("DS2-J1", "DS2-S", "DS2-R", "TP-T"),
         uses=("heat_shrink_kit",), tools=("wire-strippers", "heat-gun", "crimper-contacts")),
    Step("encoder-cord",
         "Lead the encoder's cord down behind the idler bracket's tower and down the back slot's middle, in front "
         "of the force cable.",
         lay=("W2",),
         warn=("No bend tighter than a 28 mm radius.",)),
    Step("cable-cover",
         "Fit the cable cover from behind, its key in the back slot's mouth under both cables.",
         fits=("cable_cover",),
         hw=(Pick("screws", ("cable_cover",)),)),
))

LIMIT_SWITCHES = Chapter("limit-switches", "Limit switches",
                         "From the bottom up the brackets are lower ESD (E), lower soft (S), upper soft (S) and "
                         "upper ESD (E).", (
    Step("bracket-screws",
         "Put each switch bracket's screw into its plate hole from inside the hood.",
         on=BRACKETS,
         hw=(Pick("screws", BRACKETS),)),
    Step("switches",
         "Screw each switch into its bracket on black nuts pushed in behind the wall, solder its lead to its C and "
         "NC tabs and tie it through the hood's corner.",
         fits=SWITCHES, on=BRACKETS,
         hw=(Pick("black_nuts", SWITCHES), Pick("screws", SWITCHES)),
         make=SWITCH_LEADS, ties=SWITCH_TIES,
         uses=("heat_shrink_white", "heat_shrink_kit"), tools=("wire-strippers", "soldering-iron", "heat-gun")),
    Step("switch-brackets",
         "Fit the four brackets on roll-in T-nuts in the column's left slot, key and lead in the mouth, each "
         "pair's pads meeting, screwed through the hood's side hole.",
         fits=BRACKETS,
         hw=(Pick("tnuts", BRACKETS),),
         tools=("hex-4",),
         done="The rollers are {roller_esd_lo}, {roller_soft_lo}, {roller_soft_hi} and {roller_esd_hi} mm above "
              "the column's foot.",
         see="Limit switches"),
    Step("switch-leads-out",
         "Lay the lower leads up the slot's front lane, round one turn and down the rear, the upper leads down, and "
         "bring all four out 70 mm above the foot.",
         lay=SWITCH_LEADS,
         done="No lead lies across a T-nut."),
))

CHAPTERS = (GRIPS, HEAD, LIMIT_SWITCHES)
