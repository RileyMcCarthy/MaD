"""Chapters 1 to 3: the cuts, the skeleton, the plinth with the rail.

Chapter 1 is the work that needs a saw, a drill, a file or paint. The skeleton is the cross (the beam and two
spokes), the column and the arm, held by five corner brackets and the top plate. The plinth is four trays hung
on the cross from inside, on T-nuts that are set with a ruler before the skeleton goes into them.
"""

from __future__ import annotations

from buildorder.model import Chapter, Pick, Step

QUADS = ("fl", "fr", "rl", "rr")
TRAYS = tuple(f"tray_{q}" for q in QUADS)
FEET = tuple(f"foot_{q}" for q in QUADS)
PADS = tuple(f"foot_pad_{q}" for q in QUADS)
FOOT_BRACKETS = ("bracket_px", "bracket_nx", "bracket_ny", "bracket_py")       # right, left, front, back (the cut one)
BRACKETS = (*FOOT_BRACKETS, "arm_bracket")
CLOSURES = ("end_closure_px", "end_closure_py", "end_closure_nx", "end_closure_ny")      # the front one has no riser
STEEL = ("ballast", "ballast_top")                                              # the long piece, the short piece
JAWS = ("lower_jaw", "upper_jaw")
PINS = ("lower_pins", "upper_pins")
KNOBS = ("lower_knob", "upper_knob")

CUTS = Chapter("cuts", "The cuts",
               "Start a day early so the paint can dry. Where a printed screw hole is closed by one layer, drive the "
               "screw through it.", (
    Step("rail-cut",
         "Cut the rail to 600 mm, keeping the 24 holes centred.",
         fits=("mgn_carriage",), on=("rail",),
         tools=("ruler", "cut-off-disc"),
         checks=("rail_mgn12: rail length as cut",),
         warn=("Never slide the block off a bare rail end.",)),
    Step("steel-cut",
         "Cut the steel flat into a 330 mm and a 100 mm piece and drill and countersink two holes in each.",
         on=STEEL, shows=STEEL, tools=("hacksaw", "drill-5.5", "countersink"),
         done="Holes 65 mm from each end of the long piece, 30 and 70 mm from one end of the short."),
    Step("bracket-cut",
         "Cut one leg of one corner bracket 26 mm from its outside corner.",
         on=("bracket_py",), shows=("bracket_py",), tools=("hacksaw", "calipers")),
    Step("shaft-cut",
         "Cut the idler shaft to 43 mm.",
         on=("idler_shaft",), shows=("idler_shaft",), tools=("hacksaw", "calipers"),
         checks=("idler_shaft: cut length", "idler_shaft: slides into the bearings by hand")),
    Step("shaft-flat",
         "File the flat on the motor's shaft on toward the motor until it ends 4 mm from the motor's face.",
         on=("motor",), shows=("motor",), tools=("file", "calipers")),
    Step("paint",
         "Spray the five brackets, both steel pieces and the grip knobs' two square nuts matte black.",
         on=BRACKETS, shows=(*BRACKETS, *STEEL, *KNOBS), uses=("paint_black",)),
    Step("pins-blacken",
         "Blacken the four dowel pins with cold blue.",
         on=PINS, shows=PINS,
         checks=("dowel_3x32: black",),
         warn=("Do not paint the pins.",)),
    Step("jaws-ream",
         "Ream each loose jaw's pin bore and slot with the drill, by hand, until a dowel pin slides through.",
         on=JAWS, shows=JAWS, tools=("drill-3.1",),
         see="Printed parts"),
))

SKELETON = Chapter("skeleton", "Skeleton", "", (
    Step("ballast-on-beam",
         "Bolt the long steel piece under the cross beam, 5 mm inside each end.",
         fits=("ballast",), on=("xbeam",),
         hw=(Pick("tnuts", ("ballast",)), Pick("screws", ("ballast",))),
         tools=("ruler",)),
    Step("brackets",
         "Stand the column on the middle of the beam with a spoke against each side and fit the four corner "
         "brackets, the cut one at the back, cut leg up.",
         fits=("xbeam", "spoke_f", "spoke_r", "column", *FOOT_BRACKETS),
         hw=(Pick("tnuts", FOOT_BRACKETS), Pick("screws", FOOT_BRACKETS)),
         tools=("square",),
         warn=("Pack each spoke up on a piece of the steel flat, level with the beam on its steel piece.",),
         see="Strong enough, stiff enough"),
    Step("top-plate",
         "Set the arm on the column, pointing front to back, and screw the top plate to their left faces, the "
         "arm pushed back against its lip.",
         fits=("arm", "top_plate_nx"),
         hw=(Pick("tnuts", ("top_plate_nx",)), Pick("screws", ("top_plate_nx",))),
         marks=True, tools=("ruler",)),
    Step("arm-bracket",
         "Fit the arm bracket behind the column, under the arm.",
         fits=("arm_bracket",),
         hw=(Pick("tnuts", ("arm_bracket",)), Pick("screws", ("arm_bracket",)))),
))

PLINTH = Chapter("plinth", "Plinth and rail", "Set every tray T-nut before the skeleton goes into the trays.", (
    Step("feet",
         "Screw a foot under each tray into a nut dropped in from above, stick a pad on it and push a nut into "
         "each pocket under the rear-right tray's floor.",
         fits=(*FEET, *PADS), on=(*TRAYS, *FEET),
         hw=(Pick("nuts", FEET), Pick("screws", FEET), Pick("nuts", ("din_washers", "wago_holder")))),
    Step("tnuts-trays",
         "Put a T-nut at each mark in the beam's front and rear slots and both side slots of each spoke, "
         "turned under the hooks.",
         hw=(Pick("tnuts", TRAYS),),
         marks=True, tools=("ruler", "masking-tape"),
         checks=("tnut_m5_hammer: under one tray",),
         see="The extrusion, as measured"),
    Step("trays",
         "Stand the four trays in their square, lower the skeleton into them and screw each to the cross from inside.",
         fits=TRAYS,
         hw=(Pick("screws", TRAYS, record="washer_m5"),)),
    Step("frame-bond",
         "Cut W13, crimp its ring lug on and bolt the lug to the T-nut nearest the beam's left end, in the "
         "rear-left tray, under the serrated washer.",
         hw=(Pick("screws", ("tray_rl",), record="washer_m5_serrated"),),
         make=("W13",), ends=("W13",), tools=("wire-strippers", "crimper-terminals")),
    Step("ballast-top",
         "Bolt the short steel piece into the beam's top slot, left of the column, countersinks up.",
         fits=("ballast_top",),
         hw=(Pick("tnuts", ("ballast_top",)), Pick("screws", ("ballast_top",))),
         marks=True, tools=("ruler",)),
    Step("closures",
         "Push an end closure onto each end of the cross, the one without a riser at the front.",
         fits=CLOSURES),
    Step("rail",
         "Screw the rail to T-nuts in the column's front slot, top end {rail_top_below} mm below the column's "
         "top, tightening through the rail jig from the middle outward.",
         fits=("rail",),
         hw=(Pick("tnuts", ("rail",)), Pick("screws", ("rail",))),
         tools=("ruler", "masking-tape", "rail-jig", "dial-indicator"),
         checks=("tnut_m3: the neck drops into each face's mouth",),
         warn=("Press the jig to the same side at every screw.",
               "Keep tape across the rail's lower end until the belt is clamped."),
         done="The block runs within 0.1 mm of the column's side face over the whole travel.",
         see="The load train, and how it stays in line"),
    Step("carriage-plate",
         "Screw the carriage plate to the guide block from the front, pushed to the right until its lip meets "
         "the block's side.",
         fits=("carriage_plate",),
         hw=(Pick("screws", ("carriage_plate",)),),
         tools=("hex-2.5-long",)),
))

CHAPTERS = (CUTS, SKELETON, PLINTH)
