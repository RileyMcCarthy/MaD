"""Chapters 4 and 5: the drive on the column's right face, and the belt."""

from __future__ import annotations

from buildorder.model import BELT, Chapter, Pick, Step

DRIVE = Chapter("drive", "Drive", "", (
    Step("motor-bracket",
         "Put the T-nuts in the column's right slot at the marks, bolt the motor bracket on and push the nuts into "
         "its front slot and its cheeks.",
         fits=("motor_bracket",),
         hw=(Pick("tnuts", ("motor_bracket", "idler_bracket")), Pick("screws", ("motor_bracket",)),
             Pick("nuts", ("motor_plate",), record="nut_m3"),
             Pick("nuts", ("motor_cover",)),
             Pick("nuts", ("motor_plate", "motor_lead_arm"), record="nut_m4")),
         marks=True, tools=("ruler", "masking-tape")),
    Step("bearings",
         "Press both bearings into the idler bracket and push the nuts into its arms from inside the coupler bay.",
         fits=("bearings",), on=("idler_bracket",),
         hw=(Pick("black_nuts", ("encoder_plate",)),
             Pick("nuts", ("encoder_cover",)))),
    Step("idler-bracket",
         "Set the idler bracket's key in the slot and drive one screw down the long counterbore and one in the "
         "tower.",
         fits=("idler_bracket",),
         hw=(Pick("screws", ("idler_bracket",)),),
         tools=("hex-4-long",)),
    Step("idler-shaft",
         "Hold the idler pulley in the bracket, hub outward and grub down, and push the shaft through from outside "
         "until 11 mm stands out of the bracket's outer wall.",
         fits=("idler_pulley", "idler_shaft"),
         tools=("hex-1.5",)),
    Step("encoder",
         "Clamp the encoder to the encoder plate, the ring on the face away from the finger, its cord at the top "
         "notch and tied to the finger's rung.",
         fits=("encoder_ring", "encoder"), on=("encoder_plate",),
         hw=(Pick("screws", ("encoder",)),),
         ties=("ENC-FINGER",),
         warn=("Never cut the encoder's cord.",)),
    Step("encoder-plate",
         "Slide the coupler's 5 mm bore onto the idler shaft and screw the encoder plate on, the encoder's shaft "
         "in the coupler, each clamp gripping 6 mm or more.",
         fits=("coupler", "encoder_plate"),
         hw=(Pick("screws", ("encoder_plate",)),),
         tools=("hex-2",),
         checks=("coupler: each clamp grips 6 mm or more", "coupler: the hex key its two clamp screws take")),
    Step("idler-guard",
         "Slide the idler guard in from the front.",
         fits=("idler_guard",)),
))

BELT_CHAPTER = Chapter("belt", "Belt", "", (
    Step("motor",
         "Screw the motor to the motor plate, lead socket on the lower side, and fit the drive pulley hub-first, "
         "0.5 mm clear of the boss, its grub on the flat.",
         fits=("motor", "drive_pulley"), on=("motor_plate", "motor"),
         hw=(Pick("screws", ("motor",)),),
         tools=("hex-1.5",)),
    Step("motor-plate",
         "Cut the belt to 1,326 mm, feed it up through the idler guard and down through the motor bracket, slide "
         "the motor plate in, belt over its pulley, screws started.",
         fits=(BELT, "motor_plate", "motor_lead_arm"),
         hw=(Pick("screws", ("motor_plate", "motor_lead_arm"), record="m4x16"),
             Pick("screws", ("motor_plate",), record="m3x25")),
         tools=("hex-2.5-long", "side-cutters"),
         warn=("The lead arm goes under the rear lower screw.",)),
    Step("belt-clamp",
         "Pull a nut into each trap of the belt clamp and screw it behind both belt ends on the carriage's ear, "
         "ridges in the teeth, tips 8 mm apart.",
         fits=("belt_clamp",),
         hw=(Pick("nuts", ("belt_clamp",)),
             Pick("screws", ("belt_clamp",)))),
    Step("belt-tension",
         "With the carriage at mid-rail, turn the tension screw clockwise until the belt's back span plucks at 48 Hz "
         "and tighten the motor plate's screws.",
         shows=("motor_plate", BELT), tools=("hex-2.5-long", "tuner", "hex-3"),
         done="The carriage moves by hand from end to end.",
         see="Belt tension"),
))

CHAPTERS = (DRIVE, BELT_CHAPTER)
