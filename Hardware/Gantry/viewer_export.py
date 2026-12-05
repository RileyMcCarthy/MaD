"""Export the assembly for the web viewer: one GLB node per part, plus the numbers, the part
metadata and the buy list the page shows. The README carries the same buy list and fastener
table, and docs/where_to_buy.md every source and the budget build, all generated from sourcing.py's
records with the quantities the model counts.

    .venv/bin/python viewer_export.py          # -> viewer/machine.glb, viewer/data.json
    .venv/bin/python viewer_export.py --bom    # the fastener table as Markdown (README, "Fasteners")
    .venv/bin/python viewer_export.py --buy    # the buy list as Markdown (README, "What to buy")
    .venv/bin/python viewer_export.py --readme # write the README's tables between their markers, and docs/where_to_buy.md
"""

import json
import math
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

import assembly as A
import hardware as HW
import harness
import params as P
import render
import sourcing as S
import vitamins as V
from parts import console

OUT = Path(__file__).parent / "viewer"

MOVING_HW = "hw_moving_"            # the carriage's drawn fasteners

_LOOSE_JAW = ("Loose jaw", "Rides the grip's two hardened guide pins (a reamed bore on one, a slot on the other), clear of the two tie screws. The knob bolt pushes it shut; the threadlocked nut on the bolt's tip pulls it open.")
_KNOB = ("Knob", "Light grey, knurled; presses onto the M6 hex bolt's head.")
_WASHERS = ("Grip washers", "A black M3 washer under each tie screw's head and nut, so the screws pull on the print over a washer, not a screw head or a nut's face.")
_CLOSURE = ("End closure", "Closes a cross end and the opening above it: a panel the cross's own width, flush with the plinth's faces from its bottom line up. Pushes on: four pegs in the profile's corner chambers. No screws.")
_CLOSURE_FRONT = ("End closure, front", "The same without the riser, under the drip tray.")
_BRACKET = ("Corner bracket", "80/20 40-4302, black: an extruded 40-series inside corner tying the column's foot to the cross. Two flanged button-head M5 x 16 into roll-in T-nuts.")
_ENDSTOP = "One Omron SS-01GL2 switch under a hood, on its own bracket in the column's -X slot: a key in the slot mouth and one M5 x 16 into a narrow roll-in T-nut (4 mm key through the hole in the hood's side). Loosen, slide, tighten: it moves alone. The arrowhead is where its roller trips. Its lead goes straight into the slot inside the bracket's end and lies beside the nut."
_BLACK_NUTS = ("Nuts that show", "Black, because they can be seen. Grips: the tie screws' M3 nuts, sunk in the fixed jaw's outer face (threadlock them, they are only snugged), and the knob bolt's thin square M6 nut in a trap in the back wall, dropped in from the channel. Switch brackets: the two M2 clamp nuts in each bracket's back face. Idler bracket: the four M3 nuts in its arms, under the encoder plate's screws, seen through the slot along the pod's floor.")
_FOOT = ("Foot", "Printed puck, dia 25, on a countersunk M5 x 25 into a nut in the tray floor's boss. The pad is stuck on over the screw's head.")
_FOOT_PAD = ("Foot pad", "3M Bumpon SJ5744, dia 19.05 x 4.1, black: the only thing that touches the bench.")
_PINS = ("Guide pins", "Two black-oxide hardened dowels, 3 m6 x 32 (DIN 6325 / ISO 8734), pressed through the back wall into a socket in the fixed jaw: the loose jaw slides on them. Drive one out from the fixed jaw's outer face through the 2 mm hole.")
_SWITCH_SOFT = "Omron SS-01GL2 roller-lever switch. Firmware input (the Edge's J16 at the top, J15 at the bottom)."
_SWITCH_ESD = "Omron SS-01GL2 roller-lever switch, NC in relay K1's coil chain: opens to cut motor power."

# Title and one line per part. Fasteners are listed from each part's own .fasteners,
# so the viewer can't drift from the model.
INFO = {
    # carriage and grips
    "carriage_plate": ("Carriage plate + lower grip", "One print: screws to the MGN12H against a lip on the block's side, carries the belt ear, the ramped endstop fin and the lower grip's fixed jaw and back wall. Two M3 x 45 tie screws close the clamp loop in steel; two pressed dowels guide the loose jaw. A window between the guide block and the belt ear, and one through each shoulder of the seat, take weight off where the plate carries little. Every screw is driven from the front. Print it at 40% infill, not solid."),
    "belt_clamp": ("Belt clamp", "Pinches both belt ends against the ear; its ridges sit in the belt teeth. Its four nuts lie in traps in its rear face."),
    "lower_jaw": _LOOSE_JAW, "upper_jaw": _LOOSE_JAW, "grip_jaw": _LOOSE_JAW,
    "lower_knob": _KNOB, "upper_knob": _KNOB, "grip_knob": _KNOB,
    "lower_washers": _WASHERS, "upper_washers": _WASHERS, "lower_pins": _PINS, "upper_pins": _PINS,
    "upper_grip": ("Upper grip", "The same jaw frame with its own floor. Two M4 run up through the floor into the load cell's free end; shoulders hug the cell's sides and a stop meets its end face, so the grip sits on the load line without measuring. Its knob bolt turns in a thin square nut in the back wall, like the lower grip's."),
    "align_gauge": ("Alignment gauge", "A tool, not a machine part. Clamped in both grips at once, it registers on both fixed jaws in X and Y while the saddle's two screws are tightened."),
    "mgn_carriage": ("MGN12H carriage", "Z1 preload if you can, Z0 at least: its tilt is a third of the jaw-to-jaw compliance."),
    # head
    "cell_plate": ("Load-cell saddle", "A ring round the arm's front end, closed in front by a wall over the arm's cut end. It holds the cell's fixed end under the arm and its strap bears on the arm's top, so the cell's moment is carried in compression on aluminium. Its cheeks clad the arm's sides. The machine's one adjustable joint: set with the alignment gauge, clamped by two M5 that pull in Z only."),
    "head_cap": ("Head cap", "A cover: it closes the arm, the saddle's ring, the DS2 Addon and the top plate's finger, one reveal outside the parts that clad the arm, and nothing is fixed or tied to it. Two M5 x 16, fitted last; it lifts off with every plug in. The MaD wordmark is on its front."),
    "board": ("DS2 Addon", "Force piggyback board, from its KiCad file. On its carrier, components up."),
    "ds2_carrier": ("DS2 Addon carrier", "Bolts to the arm's top slot under the head cap. Carries the DS2 Addon components-up and the tie points of the cell leads (on its front wall) and the force cable, so the cap lifts off with every plug in. Two M5 x 16; the board on two M3 x 8. Prints standing on its front wall."),
    "lead_clamp": ("Cell lead clamp", "A lever strap in a bay under the saddle. One M3 x 12 clamps the load cell's leads on the cell's fixed end, so a pull on them never reaches the measuring end."),
    "arm": ("Top arm", "40x40 x 140."),
    "arm_bracket": ("Arm bracket", "The plinth's 80/20 40-4302, tying the arm to the column's back face under the cable cover. Two flanged button-head M5 x 16."),
    "top_plate_nx": ("Top plate", "Joins the arm to the column and locates it: flat on both -X faces, a tab on the column's back face, a lip on the arm's rear end. It clads the arm's -X side. Five countersunk M5 x 16, flush. Its tab carries the force cable's tie saddle inside the cable cover."),
    "cable_cover": ("Cable cover", "Hides the arm bracket behind the column, and its long +X wall clads the arm over the pod. Where the encoder's cord comes in round the column's edge, the +X wall bulges out round it. Its tail runs down the column's back face over the force cable and the encoder's own cord until both are in the back slot. Three countersunk M5 x 16, flush, before the head cap."),
    "load_cell": ("10 kg bar load cell", "A 2 kg (20 N) cell in the same body suits 1-10 N better. Fit it only once the firmware faults on over-force."),
    # column
    "column": ("Column", "40x40 slot-8 light profile, one centred slot per face, measured from a photo (docs/extrusion.md)."),
    "slot_covers": ("Slot cover strips", "Black rigid strip pressed into the column's open slots over the cables, its 8.8 mm cap about 0.5 proud of the face, in six pieces: the back slot, the +X slot, the -X slot each side of the switch brackets, and the front slot below and above the rail. Re-cut the -X pieces when a switch bracket is moved."),
    "rail": ("MGN12 rail, 595 or 600 mm", "Down the column's front centre slot, its top end 725 mm above the column's foot whichever length it is, on 24 M3 x 12 into T-nuts. Centred with the printed rail jig."),
    "rail_jig": ("Rail jig", "A tool, not a machine part. A U over the column that holds the rail on its centre line while the rail screws are tightened."),
    # drive
    "motor_bracket": ("Motor bracket", "A box on the column's +X face, open toward +X, with the drive pulley inside. Four M5 x 16: three on spotfaces in the pocket, one in a boss underneath. The belt tension screw's nut sits in a slot in its floor, pushed in from the front; the hole in its roof is for the key. Its top carries the turret's roof."),
    "motor_plate": ("Motor plate", "Carries the NEMA17 and closes the bracket. Slides 3 mm either way in Z. The M3 x 25 tension screw goes down through its lug (a gusset stiffens it) into the nut in the bracket's floor: turned from above with the turret off, it pulls the plate down and tightens the belt."),
    "motor_lead_arm": ("Motor lead arm", "Clamped under the motor plate's rear lower screw. The motor's leads are tied to it before they drop through the deck, so it moves with the motor when the belt is tensioned."),
    "motor_cover": ("Motor turret", "Covers the motor, its plate and the lower belt nip, from the plinth deck to the bracket's top, in the pod's outline: the two drive covers are a pair. Slides on from +X, over the grommet the motor's leads go down through; one M3 x 10 from the rear. Vent slots low and high on its rear face."),
    "idler_bracket": ("Idler bracket", "Idler shaft on two 625ZZ; arms out to the encoder plate. Two M5 x 16 (one down a long counterbore, one in the tower) and a key in the slot mouth. Its apron closes the pod's side toward the column."),
    "idler_guard": ("Idler guard", "Closes the idler pulley's nip from below. Slides in from the front; the belt locks it."),
    "encoder_plate": ("Encoder plate", "The encoder is clamped to it on the bench: its three face screws pass freely through the plate's bore and pull the clamp ring behind it, so the encoder goes on at any angle and is turned until its gland points at the notch in the plate's top edge. The plate screws to the bracket's arms. Its finger is a ladder: the cord is tied to the rung it passes, just past its gland."),
    "encoder_ring": ("Encoder clamp ring", "Lies on the plate's face toward the coupler, round the bore. Three M3 x 10 go through its radial slots and the plate's bore into the encoder's face, on either hole circle (28 or 30 mm), and clamp the plate's rim between the ring and the encoder's body."),
    "encoder_cover": ("Encoder pod", "One shell over the whole idler bracket, the coupler, the encoder and its plug, in the turret's outline. The encoder's cord turns off its gland under the roof and leaves through a notch in the rear rim at the column's corner; a lip on the rear face hides it where it crosses to the cable cover. Its floor is open along the encoder's lowest line, so the largest body sold keeps a millimetre of air and the pod slides past it. Slides on from +X; one M3 x 10 from the rear."),
    "motor": ("NEMA17, 40 mm", "LDO-42STH40-1684AC. Its lead plugs into the socket on the body's underside at its rear end. Run it at the TB6600's 0.5 A (0.7 A peak) row."),
    "encoder": ("600 P/R encoder", "E38S6G5-600B-G24N, on the idler shaft: 60 counts/mm on a 20T pulley. Its cord's gland is turned to the notch in the plate's top edge: up and to the rear, toward the pod's corner."),
    "drive_pulley": ("GT2 20T pulley", "5 mm bore, on the motor shaft. Grub screw down."),
    "idler_pulley": ("GT2 20T pulley", "5 mm bore, on the idler shaft. Grub screw down."),
    "idler_shaft": ("Idler shaft", "5 mm, through both bearings, the pulley and into the coupler."),
    "bearings": ("625ZZ bearings", "Two, pressed into the idler bracket."),
    "coupler": ("Coupler 5 to 6 mm", "Joins the idler shaft to the encoder."),
    # endstops
    "endstop_esd_lo": ("Lower ESD bracket (E)", _ENDSTOP), "endstop_soft_lo": ("Lower soft-limit bracket (S)", _ENDSTOP),
    "endstop_soft_hi": ("Upper soft-limit bracket (S)", _ENDSTOP), "endstop_esd_hi": ("Upper ESD bracket (E)", _ENDSTOP),
    "switch_soft_lo": ("Soft-limit switch (bottom)", _SWITCH_SOFT), "switch_soft_hi": ("Soft-limit switch (top)", _SWITCH_SOFT),
    "switch_esd_lo": ("ESD switch (bottom)", _SWITCH_ESD), "switch_esd_hi": ("ESD switch (top)", _SWITCH_ESD),
    # plinth
    "tray_fl": ("Plinth tray, front-left", "Power rocker and blue RESET on the 45-degree bevel."),
    "tray_fr": ("Plinth tray, front-right", "E-stop on the 45-degree bevel."),
    "tray_rl": ("Plinth tray, rear-left", "Holds the MaD Edge board, the host-port block over it (the CP2102N's USB-C for CTRL over the Prop Plug's Micro-B for PROG, both plugged in inside the bay), and the carrier with the DC-DC on its outer wall. The frame bond is here."),
    "tray_rr": ("Plinth tray, rear-right", "Holds the TB6600 (two ties through four floor arches), the DIN rail with relay K1 and fuses F1 and F2, the inrush resistor, the Wago holder and, over it, the jack block with the 24 V jack, behind louvres."),
    "lid_fl": ("Lid, front-left", "Carries the strip in front of the column. One M3 from the side."),
    "lid_fr": ("Lid, front-right", "Take the motor turret off first. One M3 from the side."),
    "lid_rl": ("Lid, rear-left", "Lift to reach the Edge board, its SD card and both host adapters; the two USB cables are plugged in, tied at their mouths and laid with it off. Lift the hood behind the column off first. Two M3 from the rear."),
    "lid_rr": ("Lid, rear-right", "Over the driver, relay, fuses and the 24 V jack; the brick's lead is plugged in, tied and dropped into its notch with it off. Take the motor turret off, pull the grommet out of the motor leads' slot and lift the hood behind the column off first. Two M3 from the rear."),
    "foot_hood": ("Hood at the column's foot", "Covers the force and encoder cables where they leave the back slot. No screw: press it down behind the column after both rear lids; lift it off before either."),
    "lead_grommet": ("Motor lead grommet", "In the closed end of the motor leads' slot in the rear-right lid, under the turret. Its kerb stands 3 mm over the deck round the leads, so they do not show through the reveal under the turret's skirt. No screw: slip the leads in one at a time through the slit on the column's side, then press it down into the slot. Pull it out before that lid."),
    "drip_tray": ("Drip tray", "Light grey. Slides out forward from under the sample."),
    "end_closure": _CLOSURE, "end_closure_px": _CLOSURE, "end_closure_nx": _CLOSURE, "end_closure_py": _CLOSURE,
    "end_closure_front": _CLOSURE_FRONT, "end_closure_ny": _CLOSURE_FRONT,
    "xbeam": ("Cross beam", "40x40 x 340 under the column."), "spoke_f": ("Front spoke", "40x40 x 150."),
    "spoke_r": ("Rear spoke", "40x40 x 150."),
    "ballast": ("Ballast, under the beam", "1018 steel flat 5/8 x 1-1/2 in (15.9 x 38.1), 330 long, under the cross beam, two countersunk M5 x 25. Blackened: it shows under the plinth's bottom line. Not optional: the machine tips too easily without it."),
    "ballast_top": ("Ballast, on the beam", "The same flat, 100 long, on the cross beam's top at the left end, under the rear-left lid. Blackened."),
    "bracket_px": _BRACKET, "bracket_nx": _BRACKET, "bracket_ny": _BRACKET,
    "bracket_py": ("Corner bracket, rear (cut)", "The same 80/20 40-4302 on the column's back face, its upright leg cut to 26 mm from the heel (hacksaw, file) so the force and encoder cables pass over it where they leave the back slot. Its cut is above its screw's flange: it ties the column like the other three."),
    "foot": _FOOT, "foot_fl": _FOOT, "foot_fr": _FOOT, "foot_rl": _FOOT, "foot_rr": _FOOT,
    "foot_pad_fl": _FOOT_PAD, "foot_pad_fr": _FOOT_PAD, "foot_pad_rl": _FOOT_PAD, "foot_pad_rr": _FOOT_PAD,
    # console and electronics
    "estop": ("E-stop", "Schneider XB5AS8445, 1 NO + 1 NC (envelope of the head). NC in the relay chain, NO to the Edge's J13."),
    "estop_block": ("E-stop body", "The XB5's fixing base and two contact blocks, behind the bevel (envelope)."),
    "estop_legend": ("E-stop legend", "Schneider ZBY9101, yellow, dia 60, bought. The machine's only yellow part."),
    "reset_button": ("RESET", "Schneider XB5AA61, blue. Re-arms motor power after an E-stop or ESD trip."),
    "reset_block": ("RESET body", "The XB5's fixing base and its one NO contact block, behind the bevel (envelope)."),
    "rocker": ("Power switch", "E-Switch RA1113112R, ahead of fuse F2."),
    "edge_board": ("MaD Edge v0.3", "From its KiCad file. Four M3 x 10 into nuts in the bosses."),
    "p2_module": ("P2 Edge module", "Parallax P2-EC, the plain one: the EC32MB's PSRAM takes the control port's pins (envelope: nothing printed stands within 3 mm of its faces or 15 mm of its top)."),
    "prop_plug": ("Prop Plug", "Parallax 32201 Rev E in the host-port block: its own Micro-B is the PROG port, flashing only. Opening this port resets the machine. Its 4-way socket goes to J1 on a jumper ribbon."),
    "usb_block": ("Host-port block", "Holds the two host adapters inside the rear-left bay, each in its own pocket with its socket facing -X: the CP2102N's USB-C (CTRL) over the Prop Plug's Micro-B (PROG). The boards slide in from -X at the bench and the socket plate closes them in. It hangs over the Edge board from an arm on the rear wall: two M3 x 8 from the rear face."),
    "usb_plate": ("Host-port socket plate", "Closes the host-port block's pockets: each socket's opening, two M3 x 8 into the block."),
    "jack_block": ("Jack block", "The 24 V jack's port pocket over the Wago holder: the PJ-005A faces +X in its fin, the brick's plug lies along the rear wall and its lead is tied on the floor's saddle before it drops into the notch. Two M3 x 8 from the rear face; lift it out before the Wago holder."),
    "ctrl_adapter": ("CTRL adapter", "Adafruit 5335 CP2102N Friend (10C4:EA60) in the host-port block: its USB-C is the CTRL port, its pads go to the Edge's J4 (3V to J4.1)."),
    "dcdc_5v": ("5 V DC-DC", "Mean Well SPBW03F-05 (Traco TMR 3-2411 the same body), isolated and regulated, fed after F2: the drive side's 5 V into J21.1 (5.25 V at most) and the encoder's supply into J25.1."),
    "rl_carrier": ("Module carrier", "Screws to pads on the rear-left tray's outer wall. Holds the DC-DC in its rear pocket between corner stubs, one tie; the front pocket stays empty. One tie window holds its leads."),
    "driver": ("TB6600", "In the rear-right bay, fins down. Set to 0.5 A (0.7 A peak)."),
    "din_rail": ("DIN rail", "TS35 x 7.5 slotted, cut to 45 mm. Two M3 x 6 through its slots, each on two washers, into nuts pressed in from under the floor."),
    "din_washers": ("DIN rail washers", "Under each rail screw an ISO 7093-1 M3 (9 x 0.8) on the rail, spanning its 6.3 mm slot, and an ISO 7089 M3 on that: together they keep the screw's tip inside the floor."),
    "k1_relay": ("Relay K1", "Finder 38.52, self-holding: only RESET re-arms it. Its contact switches the TB6600's V+."),
    "f1_fuse": ("Fuse F1", "T3.15A in a Phoenix UT 4-HESI fuse terminal, motor branch, ahead of K1."),
    "f2_fuse": ("Fuse F2", "T2A in a Phoenix UT 4-HESI fuse terminal, logic branch, after the rocker."),
    "r_inrush": ("Inrush resistor", "2.2 ohm 3 W wirewound after K1 11-14: limits the charge current into the TB6600's capacitor."),
    "wagos": ("Wago 221-413", "Eight, junction X1: switched 24 V x 2, 0 V x 3 and the relay chain's joints N1 to N3."),
    "wago_holder": ("Wago holder", "Eight pockets in two rows on the rear-right floor, with a shelf over the levers whose three slots tie the junction's cores. Two M3 x 6."),
    "dc_inlet": ("24 V jack", "Same Sky PJ-005A in the jack block's fin, facing +X inside the rear-right bay: the Mean Well GST60A24-P1J brick's 5.5 x 2.1 plug goes in with the lid off. Hold the lugs while tightening its nut."),
    # drawn fasteners
    "hw_screws": ("Screws", "See the Buy list for the whole table."),
    "hw_tnuts": ("Slot-8 T-nuts", "Every part meets the extrusion through these. Nothing is tapped."),
    "hw_nuts": ("Hex nuts", "In printed traps or side slots."),
    "hw_moving_screws": ("Screws (carriage)", ""), "hw_moving_tnuts": ("T-nuts (carriage)", ""),
    "hw_moving_nuts": ("Hex nuts (carriage)", ""),
    "hw_black_nuts": _BLACK_NUTS, "hw_moving_black_nuts": _BLACK_NUTS,
}

SOURCES = {
    "encoder": "Real model: E38S6G5-600B-G24N (GitHub kaidenAshvini)",
    "load_cell": "Real model: 10/20 kg straight bar (GitHub meierjoel-engineer)",
    "motor": "Real model: NEMA17 40 mm, step.parts (MIT)",
    "driver": "Real model: TB6600 (GitHub cjohst/orobot)",
    "edge_board": "Real model: kicad-cli export of Hardware/EdgeBoard at v0.3 (models/mad_edge_v03)",
    "board": "Real model: outline, holes and headers from Hardware/DS2Addon's KiCad file",
}

# Printed mass: PETG at 1.27 g/cm3. Parts whose walls are 4 mm or thinner print nearly solid;
# the rest are 4 walls and 40 % infill. test_plinth's tipping model uses the same two numbers
# (test_fit checks that they agree).
PETG_G_PER_CM3 = 1.27
THIN_WALLED = ("tray_", "lid_", "drip_tray", "end_closure")
PRINT_FILL_THIN, PRINT_FILL = 0.9, 0.6


def print_grams(name: str, part) -> float:
    fill = PRINT_FILL_THIN if name.startswith(THIN_WALLED) else PRINT_FILL
    return part.volume / 1000.0 * PETG_G_PER_CM3 * fill


def _fastener_text(part) -> str:
    fs = getattr(part, "fasteners", [])
    c = Counter((f.size, int(round(f.length)), f.countersunk, f.entry is not None, f.nut_at is not None) for f in fs)
    out = []
    for (size, length, csk, tnut, nut), n in sorted(c.items()):
        t = f"{n} x {size}x{length}{' countersunk' if csk else ''}"
        t += " + T-nuts" if tnut else (" + nuts" if nut else "")
        out.append(t)
    return ", ".join(out)


# --- fastener table ------------------------------------------------------------------------
BLACK = ("Black oxide: every socket head screw (they are drawn so; the tie screws, the belt clamp's and the guide block's "
         "show), the four tie-screw nuts and their eight washers, the four M3 nuts in the idler bracket's arms (they show "
         "through the slot along the encoder pod's floor), and the eight M2 nuts of the switch brackets (they show "
         "from behind). The two square knob nuts are sold zinc-plated: blacken them (cold blue or matte black paint). "
         "Zinc for the rest.")
FAMILIES = (("tray_", "trays"), ("lid_", "lids"), ("bracket_", "corner brackets"), ("endstop_", "limit-switch brackets"),
            ("ballast", "ballast"), ("rail", "MGN12 rail"), ("ds2_carrier", "DS2 Addon carrier"), ("foot_", "feet"))


def _family(owner: str) -> str:
    """The name a screw's owner goes by in the table's Where column."""
    for prefix, label in FAMILIES:
        if owner.startswith(prefix):
            return label
    return INFO.get(owner, (owner.replace("_", " "),))[0].lower()


# --- bought parts, counted from the model by sourcing record ----------------------------
# Every bought part the assembly draws, by part name: the sourcing records (sourcing.BY_ID) it
# is, and how the model counts it: "one" a part, "solids" one per solid (two bearings, eight
# Wagos), "with" counted under another part (the MGN12H comes on its rail).
VITAMIN_RECORDS: dict[str, tuple[tuple[str, str], ...]] = {
    "column": (("extrusion_4040", "one"),), "arm": (("extrusion_4040", "one"),), "xbeam": (("extrusion_4040", "one"),),
    "spoke_f": (("extrusion_4040", "one"),), "spoke_r": (("extrusion_4040", "one"),),
    "slot_covers": (("slot_cover", "solids"),),
    "bracket_px": (("corner_bracket", "one"),), "bracket_nx": (("corner_bracket", "one"),),
    "bracket_ny": (("corner_bracket", "one"),), "bracket_py": (("corner_bracket", "one"),),
    "arm_bracket": (("corner_bracket", "one"),),
    "ballast": (("ballast_bar", "one"),), "ballast_top": (("ballast_bar", "with"),),
    "foot_pad_fl": (("foot_pad", "one"),), "foot_pad_fr": (("foot_pad", "one"),),
    "foot_pad_rl": (("foot_pad", "one"),), "foot_pad_rr": (("foot_pad", "one"),),
    "rail": (("rail_mgn12", "one"),), "mgn_carriage": (("rail_mgn12", "with"),),
    "motor": (("motor", "one"),), "belt": (("belt_gt2", "one"),),
    "drive_pulley": (("pulley_gt2_20t", "one"),), "idler_pulley": (("pulley_gt2_20t", "one"),),
    "bearings": (("bearing_625zz", "solids"),), "idler_shaft": (("idler_shaft", "one"),), "coupler": (("coupler", "one"),),
    "encoder": (("encoder", "one"),),
    "switch_soft_lo": (("limit_switch", "one"),), "switch_soft_hi": (("limit_switch", "one"),),
    "switch_esd_lo": (("limit_switch", "one"),), "switch_esd_hi": (("limit_switch", "one"),),
    "load_cell": (("load_cell", "one"),),
    "lower_pins": (("dowel_3x32", "solids"),), "upper_pins": (("dowel_3x32", "solids"),),
    "lower_washers": (("washer_m3", "solids"),), "upper_washers": (("washer_m3", "solids"),),
    "edge_board": (("edge_board", "one"),), "board": (("ds2_addon", "one"),), "p2_module": (("p2_edge", "one"),),
    "driver": (("driver_tb6600", "one"),),
    "estop": (("estop", "one"),), "estop_block": (("estop", "with"),), "estop_legend": (("estop_legend", "one"),),
    "reset_button": (("reset_button", "one"),), "reset_block": (("reset_button", "with"),), "rocker": (("rocker", "one"),),
    "k1_relay": (("relay_k1", "one"),), "din_rail": (("din_rail", "one"),),
    "din_washers": (("washer_m3_large", "solids"), ("washer_m3", "solids")),     # each stack: one of each
    "f1_fuse": (("fuse_terminal", "one"), ("fuse_f1", "one")), "f2_fuse": (("fuse_terminal", "one"), ("fuse_f2", "one")),
    "r_inrush": (("r_inrush", "one"),), "dcdc_5v": (("dcdc_5v", "one"),),
    "wagos": (("wago_221_413", "solids"),), "dc_inlet": (("dc_jack", "one"),),
    "ctrl_adapter": (("ctrl_adapter", "one"),), "prop_plug": (("prop_plug", "one"),),
}
# The wire the harness cuts (harness.wire_lengths), by record: bought by the metre with WIRE_SPARE over.
WIRE_RECORDS = {"6 x 28 AWG foil-shielded mini cable": "shielded_6x28", "0.14 mm2 hook-up wire": "wire_26awg",
                "0.34 mm2 hook-up wire": "wire_22awg", "0.75 mm2 hook-up wire": "wire_18awg"}
WIRE_SPARE = 1.25          # wire to buy over what the runs cut: stripped ends, a re-termination or two, one mistake
WIRE_STEP = 0.5            # ... rounded up to this, metres
TIE_SPARE = 1.5            # zip ties to buy over the tie points the harness uses: some are cut and redone
ZIP_TIED = ("tie saddle", "tie arch")     # the kinds of station (harness.Station.kind) a zip tie closes
# Bought parts the model neither draws nor counts: what goes outside the machine, the threadlocker, the
# sense resistor W11f's heat-shrink covers, the heat-shrink itself, and every workshop line. Their
# quantity is the record's own.
NOT_DRAWN = ("brick_24v", "mains_cord", "usb_c_cable", "usb_microb_cable", "jumper_ribbon", "threadlocker", "r_2k2",
             "heat_shrink_kit", "heat_shrink_white", "petg_charcoal", "petg_light", "paint_black", "drill_3_1", "drill_3_0",
             "crimper_contacts", "crimper_terminals", "crimper_ferrule")
TABLED = ("Fasteners", "Nuts and washers")       # the groups the fastener table carries, with where each goes


def _owners(L) -> list[tuple[str, HW.Fastener]]:
    """Every screw the model draws, with the part that lists it: the static parts, the
    carriage at zero and the rail's."""
    owners = [(k, f) for k, p in (A.static_parts(L) | A._moving_at_zero()).items() for f in getattr(p, "fasteners", [])]
    return owners + [("rail", f) for f in A.rail_fasteners()]


def _is_frame_bond(owner: str, f: HW.Fastener) -> bool:
    """The frame bond's M5: a serrated washer and the ring lug under its head, not a flat washer."""
    return owner == "tray_rl" and f.size == "M5" and f.head[0] == P.FRAME_BOND_X


def _frame_screw(owner: str, f: HW.Fastener) -> bool:
    """A tray's M5 into the skeleton: a flat washer under its head on the tray's floor or wall."""
    return owner.startswith("tray_") and f.entry is not None and not _is_frame_bond(owner, f)


def fastener_parts(owner: str, f: HW.Fastener) -> list[tuple[str, str]]:
    """(record id, drawn kind) of each bought part one drawn screw takes: the screw, its T-nut, its nut (a grip's
    knob bolt also the retract nut threadlocked on its tip) and its washer. The kind is the hardware node it is
    drawn in (assembly.drawn_hardware); a washer is drawn with its screw."""
    nut = "black_nuts" if A.nut_shows(f) else "nuts"
    out = [(HW.record_id(f), "screws")]
    if (t := HW.tnut_record_id(f)) is not None:
        out.append((t, "tnuts"))
    if f.square_nut is not None:
        out.append(("nut_m6_square_thin", nut))
    elif f.nut_at is not None:
        out.append((f"nut_{f.size.lower()}", nut))
    if f.size == P.GRIP_SCREW:
        out.append((f"nut_{f.size.lower()}", nut))
    if _frame_screw(owner, f):
        out.append(("washer_m5", "screws"))
    if _is_frame_bond(owner, f):
        out.append(("washer_m5_serrated", "screws"))
    return out


def hardware_counts(L) -> dict[str, Counter]:
    """{record id: Counter(where -> how many)} for every screw, T-nut, nut and washer, read from
    the parts' fasteners and the drawn washers and pins."""
    out: dict[str, Counter] = defaultdict(Counter)
    for owner, f in _owners(L):
        where = _family(owner)
        for rid, _ in fastener_parts(owner, f):
            out[rid]["frame bond" if rid == "washer_m5_serrated" else where] += 1
    return out


def bought_counts(L) -> Counter:
    """{record id: how many the model uses} for every bought part it draws or counts: the
    vitamins by VITAMIN_RECORDS, the hardware, the wire in metres, the zip ties (the harness's, and
    the two long ones that strap the TB6600 down through its four arches) and the harness's
    terminations."""
    st = A.static_parts(L) | A._moving_at_zero() | {"belt": V.belt(L.soft_lo)}
    out: Counter = Counter()
    for name, recs in VITAMIN_RECORDS.items():
        for rid, how in recs:
            out[rid] += {"one": 1, "solids": len(st[name].solids()), "with": 0}[how]
    for rid, where in hardware_counts(L).items():
        out[rid] += sum(where.values())
    for wire, metres in harness.wire_lengths(L).items():
        out[WIRE_RECORDS[wire]] = metres
    held = harness.stations(L)
    out["tie_100"] = sum(held[t].kind in ZIP_TIED for t in {t for r in harness.RUNS for row in harness.ROWS for t in r.tied(row)})
    out["tie_290"] = len(console.tb6600_arches()) // 2
    out.update(harness.terminations())
    return out


def drawn_bought(L) -> list[str]:
    """The names of the parts the model draws that are bought: everything not printed, not a
    cable and not drawn hardware."""
    names = set(A.static_parts(L)) | set(A._moving_at_zero()) | {"belt"}
    return sorted(n for n in names if render.kind(n) not in ("printed", "accent"))


def _pieces(rid: str, counts: Counter) -> int | None:
    """How many of a record the model counts by the piece (zip ties with their spares), or None
    for wire, which is bought by length, and for what the model does not count."""
    n = counts.get(rid, 0)
    if rid in WIRE_RECORDS.values() or not n:
        return None
    return 10 * math.ceil(n * TIE_SPARE / 10) if rid == "tie_100" else int(n)


def _order(r, s, counts: Counter) -> str:
    """The seller's units to order from `s` for the model's count, where the seller does not
    sell by the piece and the record does not already say what to order."""
    n = _pieces(r.id, counts)
    if n is None or r.qty_buy or (s.pack == 1 and s.unit == "each"):
        return ""
    return S.order(s, n)


def quantity_text(rid: str, counts: Counter) -> str:
    """A record's quantity as the buy list prints it: the model's count (metres to buy for
    wire, ties with spares), then what to order when that differs."""
    r = S.record(rid)
    n = counts.get(rid, 0)
    if rid in WIRE_RECORDS.values():
        q = f"{math.ceil(n * WIRE_SPARE / WIRE_STEP) * WIRE_STEP:g} m ({n:.1f} m cut)"
    elif rid == "tie_100":
        q = f"{_pieces(rid, counts)} ({n} tie points)"
    else:
        q = f"{n:g}" if n else ""
    return "; ".join(x for x in (q, r.qty_buy, _order(r, r.primary, counts)) if x)


def _seller(s) -> str:
    """A source as the tables name it: McMaster-Carr and Digi-Key with their part number."""
    if s.search:
        return f"{s.seller} search"
    return f"{s.seller} {s.seller_pn}" if s.company in S.PRIMARY else s.seller


def _sellers(r) -> str:
    """The seller; a named exception, bought elsewhere, with its second seller."""
    if r.exception:
        return f"{_seller(r.primary)} / {_seller(r.second_seller)} (bought elsewhere)"
    return _seller(r.primary)


def budget_seller(r) -> str:
    """A record's budget option as the tables name it: its seller and part number, what it is cut from, or
    nothing bought; with the reference parts it still orders."""
    if not r.budget:
        return ""
    b = r.budget
    if b.primary is not None:
        text = f"{b.primary.seller} {b.primary.seller_pn}"
    elif b.cut_from:
        text = f"cut from the {S.record(b.cut_from).defined_by}"
    else:
        text = "nothing bought"
    return text + (f", and {b.keep} of the reference part" if b.keep else "")


def _md(text: str) -> str:
    return text.replace("|", "/")


def buy_markdown(counts: Counter) -> str:
    """The README's buy list: one row per record outside the fastener table and the workshop, in the
    records' order, quantities from the model."""
    out = ["| | What | Qty | Defined by | Buy from | Budget | Note |", "|---|---|---|---|---|---|---|"]
    last = None
    for r in S.RECORDS:
        if r.group in TABLED + (S.WORKSHOP,):
            continue
        out.append(f"| {r.group if r.group != last else ''} | {_md(r.name)} | {_md(quantity_text(r.id, counts))} | "
                   f"{_md(r.defined_by)} | {_md(_sellers(r))} | {_md(budget_seller(r))} | {_md(r.note)} |")
        last = r.group
    return "\n".join(out)


def workshop_markdown(counts: Counter) -> str:
    """The README's workshop list: the filament, tools and supplies a builder may already own, each
    with its line and its budget option's, and their subtotals, kept out of both builds."""
    out = ["| What | Qty | Defined by | Buy from | Line | Budget | Note |", "|---|---|---|---|---|---|---|"]
    for r in workshop():
        budget = f"{budget_seller(r)} {_money(budget_cost(r, counts))}" if r.budget else ""
        out.append(f"| {_md(r.name)} | {_md(quantity_text(r.id, counts))} | {_md(r.defined_by)} | {_md(_sellers(r))} | "
                   f"{_money(line_cost(r, r.primary, r.qty_buy, counts))} | {_md(budget)} | {_md(r.note)} |")
    return "\n".join(out + ["", f"Workshop subtotal, every line: {_money(workshop_cost(counts))}; with its budget "
                                f"options taken: {_money(workshop_cost(counts, budget=True))}."])


def bom_markdown(L, counts: Counter) -> str:
    """The README's fastener table: each screw, nut and washer record, how many and where."""
    where = hardware_counts(L)
    out = ["| Part | Defined by | Qty | Where | Buy from |", "|---|---|---|---|---|"]
    for r in S.RECORDS:
        if r.group not in TABLED:
            continue
        at = ", ".join(f"{n} {w}" for w, n in where[r.id].most_common()) if r.id in where else _md(r.note)
        out.append(f"| {_md(r.name)} | {_md(r.defined_by)} | {_md(quantity_text(r.id, counts))} | {at} | {_md(_sellers(r))} |")
    return "\n".join(out + ["", BLACK])


def checks_markdown() -> str:
    """'Arrival checks': every record's check made on arrival, with its pass band and what to do
    with a part outside it."""
    out = []
    for r in S.RECORDS:
        own = [(r.name, c) for c in r.checks] + [(f"{r.name}, budget option", c) for c in (r.budget.checks if r.budget else ())]
        for name, c in own:
            if c.when.startswith("on arrival"):
                out.append(f"- **{name}**: {c.what} ({accepted_text(c)}). {_sentence(c.how)} Outside it: {_sentence(c.outside)}")
    return "\n".join(out)


def _sentence(text: str) -> str:
    return text[:1].upper() + text[1:] + ("" if text.endswith(".") else ".")


def accepted_text(c) -> str:
    if isinstance(c.accepted, frozenset):
        return "one of " + ", ".join(f"{v:g}" if isinstance(v, float) else str(v) for v in sorted(c.accepted, key=str))
    lo, hi = c.accepted
    if lo is not None and hi is not None:
        rng = f"{lo:g} to {hi:g}" if lo != hi else f"{lo:g}"
    else:
        rng = f"at least {lo:g}" if lo is not None else f"at most {hi:g}"
    return rng + (f"; modelled as {c.param}" if c.param else "")


WHERE_TO_BUY = Path(__file__).parent / "docs" / "where_to_buy.md"


def where_to_buy(counts: Counter) -> str:
    """docs/where_to_buy.md: every record with its definition, sources, checks and look-alikes."""
    out = ["# Where to buy the parts", "",
           "Written by `viewer_export.py --readme` from `sourcing.py`, one record per bought part, with the quantity the "
           "model uses (requirement 71). Every part is defined by a published standard, a maker's part number or a "
           "McMaster-Carr catalogue number with its drawing, and is bought from one seller: McMaster-Carr or Digi-Key. "
           "The named exceptions are bought elsewhere, say why, and name a second seller. **Order** is the seller's "
           "units for the model's count. **Last read** is the date a seller's page was read; re-read every source "
           "before ordering (README, 'Check sources'). Some parts also have a budget option, optional and per part: "
           "'Budget build', at the end, lists them with what each gives up, the order list per shop and both totals. "
           "The workshop group is the filament, tools and supplies a builder may already own. It is optional: buy "
           "only what you do not already have. It is priced on its own, in neither total and in no order list.", ""]
    last = None
    for r in S.RECORDS:
        if r.group != last:
            out += [f"## {r.group}", ""]
            last = r.group
        out += [f"### {r.name}", "",
                f"- **Defined by:** {r.defined_by}" + (f" ({r.maker} {r.maker_pn})" if r.maker_pn else "")]
        if r.drawing:
            out += [f"- **Drawing:** {r.drawing}" + (f" (read {r.drawing_read})" if r.drawing_read else "")]
        out += [f"- **Quantity:** {quantity_text(r.id, counts) or 'see note'}"]
        out += [f"- **Also accepted:** {e.pn}: {e.differs}" for e in r.equivalents]
        if r.exception:
            out += [f"- **Bought elsewhere.** {r.exception}"]
        if r.note:
            out += [f"- **Note:** {r.note}"]
        if r.budget:
            out += [f"- **Budget option** (optional, see 'Budget build'): {r.budget.definition}"]
        out += ["", "| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |",
                "|---|---|---|---|---|---|---|---|---|"]
        roles = (("seller", r.primary),) + ((("second seller", r.second_seller),) if r.second_seller else ())
        if r.budget and r.budget.primary:
            roles += (("budget", r.budget.primary),)
        for role, s in roles:
            seller = f"[{s.seller}]({s.url})" if s.url else s.seller
            pn = f'search "{s.search}"' if s.search else s.seller_pn
            out.append(f"| {role} | {seller} | {_md(pn)} | {_md(s.unit)} | {_order(r, s, counts)} | {s.last_read} | "
                       f"{_md(s.price_seen)} | {_md(s.stock_seen)} | {_md(s.notes)} |")
        if r.checks:
            out += ["", "Check:"] + [f"- {c.what} ({accepted_text(c)}): {c.when}. {_sentence(c.how)} Outside it: {_sentence(c.outside)}" for c in r.checks]
        if r.not_this:
            out += ["", "Not this: " + "; ".join(r.not_this) + "."]
        out.append("")
    return "\n".join(out + budget_build(counts))


# --- what a build costs, at the prices the sellers' pages showed ------------------------------
_DOLLARS = re.compile(r"\$([\d,]+(?:\.\d+)?)")
_TIER = re.compile(r"(?:\bat|each for) ([\d,]+)$")
ELSEWHERE = "Bought elsewhere"


def _unit_price(s, units: int) -> float | None:
    """The price of one of the seller's units in an order of `units`, from the price its page showed:
    notes in brackets aside, parts sold together ('$a block + $b rail') add, and of the price breaks
    ('$p at N', '$p each for N') the order takes the largest it reaches."""
    breaks = []
    for clause in re.sub(r"\([^)]*\)", "", s.price_seen).split(", "):
        found = _DOLLARS.findall(clause)
        if found:
            at = _TIER.search(clause.strip())
            breaks.append((int(at.group(1).replace(",", "")) if at else 1, sum(float(x.replace(",", "")) for x in found)))
    reached = [(n, p) for n, p in breaks if n <= units]
    return max(reached)[1] if reached else None


def order_units(r, s, qty_buy: str, counts: Counter) -> int | None:
    """How many of the seller's units an order takes: the number the order (qty_buy) starts with,
    else the model's count by the piece. None for wire whose order names no number."""
    if m := re.match(r"(\d+)\b", qty_buy):
        return math.ceil(int(m.group(1)) / s.pack)
    if (n := _pieces(r.id, counts)) is not None:
        return math.ceil(n / s.pack)
    return None


def line_cost(r, s, qty_buy: str, counts: Counter) -> float | None:
    """What a record's order from `s` costs at the price seen, or None where the price or the
    number of units is not known."""
    units = order_units(r, s, qty_buy, counts)
    price = None if units is None else _unit_price(s, units)
    return None if price is None else round(units * price, 2)


def order_text(r, s, qty_buy: str, counts: Counter) -> str:
    units = order_units(r, s, qty_buy, counts)
    if units is None:
        return qty_buy
    return f"{units}" if s.unit == "each" else f"{units} x {s.unit}"


def budget_lines(r) -> list[tuple]:
    """The orders a record's budget option takes, as (source, qty_buy, kept): its own seller's, and the
    reference parts it still orders; none where nothing is bought."""
    b = r.budget
    out = [(b.primary, b.qty_buy, False)] if b.primary is not None else []
    return out + ([(r.primary, str(b.keep), True)] if b.keep else [])


def budget_cost(r, counts: Counter) -> float | None:
    """What a record's budget option costs, every line it orders; None where a line has no price."""
    costs = [line_cost(r, s, q, counts) for s, q, _ in budget_lines(r)]
    return None if None in costs else round(sum(costs), 2)


def workshop() -> list:
    return [r for r in S.RECORDS if r.group == S.WORKSHOP]


def workshop_cost(counts: Counter, budget: bool = False) -> float:
    """The workshop's lines together, or with each of its budget options in its line's place: priced
    apart, in neither build."""
    return round(sum(budget_cost(r, counts) if budget and r.budget else line_cost(r, r.primary, r.qty_buy, counts)
                     for r in workshop()), 2)


def build_costs(counts: Counter) -> tuple[float, float, list[str]]:
    """(reference build, budget build, the records priced in neither): every record's order from its
    seller, and in the budget build each budget option's orders in its place; the workshop in neither.
    A record is left out of both totals where either of its lines has no price."""
    reference = budget = 0.0
    unpriced = []
    for r in S.RECORDS:
        if r.group == S.WORKSHOP:
            continue
        a = line_cost(r, r.primary, r.qty_buy, counts)
        b = budget_cost(r, counts) if r.budget else a
        if a is None or b is None:
            unpriced.append(r.name)
            continue
        reference, budget = reference + a, budget + b
    return round(reference, 2), round(budget, 2), unpriced


def shop_of(s) -> str:
    """The order list a source goes in: McMaster-Carr, Digi-Key, a budget shop, or bought elsewhere."""
    return s.company if s.company in S.PRIMARY + S.BUDGET_SHOPS else ELSEWHERE


def _money(x: float | None) -> str:
    return "" if x is None else f"${x:,.2f}"


def shop_lists(counts: Counter, budget: bool) -> dict[str, list[tuple]]:
    """{shop: [(record, source, qty_buy, what)]}: the reference build's orders, or the budget build's
    with every budget option taken; the workshop in neither."""
    lists: dict[str, list[tuple]] = defaultdict(list)
    for r in S.RECORDS:
        if r.group == S.WORKSHOP:
            continue
        if budget and r.budget:
            for s, q, kept in budget_lines(r):
                what = f"{r.name}, the reference part where the budget one cannot go" if kept else f"Budget option for: {r.name}"
                lists[shop_of(s)].append((r, s, q, what))
        else:
            lists[shop_of(r.primary)].append((r, r.primary, r.qty_buy, r.name))
    return lists


def shop_totals(counts: Counter, budget: bool) -> dict[str, float]:
    """{shop: its priced lines} for the reference or the budget build."""
    return {shop: round(sum(c for r, s, q, _ in rows if (c := line_cost(r, s, q, counts)) is not None), 2)
            for shop, rows in shop_lists(counts, budget).items()}


def budget_build(counts: Counter) -> list[str]:
    """where_to_buy.md's 'Budget build': the budget options against the reference parts, what each
    gives up and its own checks, the order list per shop with every budget option taken, and the
    totals."""
    budgeted = [r for r in S.RECORDS if r.budget]
    out = ["## Budget build", "",
           "Optional, part by part. The reference part above is what the model is drawn and checked against; a budget "
           "option is a cheaper part for a builder who does not need what the reference part gives, held to the "
           "reference part's checks and its own. Take any of them, all or none. Each is bought from one seller: "
           f"McMaster-Carr, Digi-Key or one of the other shops in the budget list ({', '.join(S.BUDGET_SHOPS)}); some buy "
           "nothing, a screw cut from a longer one or a part printed in the other colour; the safety-path parts keep "
           "their listing. The build's options come first: their savings add to the difference between the two "
           "builds' totals. The workshop's follow: a cheaper choice within the workshop, like it optional, in "
           "neither build's total and in no order list."]
    for title, rows in (("The build's budget options", [r for r in budgeted if r.group != S.WORKSHOP]),
                        ("The workshop's budget options", [r for r in budgeted if r.group == S.WORKSHOP])):
        out += ["", f"### {title}", "", "| Part | Reference | Budget | Saves |", "|---|---|---|---|"]
        saved = 0.0
        for r in rows:
            a = line_cost(r, r.primary, r.qty_buy, counts)
            b = budget_cost(r, counts)
            saved += a - b
            out.append(f"| {_md(r.name)} | {_md(_seller(r.primary))} {_money(a)} | {_md(budget_seller(r))} {_money(b)} | "
                       f"{_money(a - b)} |")
        out.append(f"| **Every one taken** | | | **{_money(saved)}** |")
    for r in budgeted:
        b = r.budget
        out += ["", f"### {r.name}", "", f"- **Budget part:** {b.definition}", f"- **Gives up:** {_sentence(b.gives_up)}"]
        if b.not_for:
            out += [f"- **Not for:** {_sentence(b.not_for)}"]
        if b.listing:
            out += [f"- **Listing it keeps:** {b.listing}"]
        out += ["", "Its own checks, besides the reference part's:"]
        out += [f"- {c.what} ({accepted_text(c)}): {c.when}. {_sentence(c.how)} Outside it: {_sentence(c.outside)}" for c in b.checks]
    lists = shop_lists(counts, budget=True)
    out += ["", "### Order lists, every budget option taken", "",
            "Grouped by shop; a budget part is marked. Without a budget option its line moves back to the reference "
            "part's seller. A budget option that buys nothing has no line, and the workshop is in none of the lists."]
    for shop in S.PRIMARY + S.BUDGET_SHOPS + (ELSEWHERE,):
        rows = lists[shop]
        costs = [line_cost(r, s, q, counts) for r, s, q, _ in rows]
        out += ["", f"#### {shop}: {len(rows)} line{'s' if len(rows) != 1 else ''}, {_money(sum(c for c in costs if c is not None))} priced", "",
                "| What | Seller | Part number | Order | Line |", "|---|---|---|---|---|"]
        for (r, s, q, what), cost in zip(rows, costs):
            out.append(f"| {_md(what)} | {_md(s.seller)} | {_md(s.seller_pn)} | {_md(order_text(r, s, q, counts))} | "
                       f"{_money(cost)} |")
    out += ["", "### Totals", ""] + totals_markdown(counts).split("\n") + [
            "", "Each line is its order (the record's, else the model's count in the seller's units) at the price its "
            "seller's page showed, at the price break the order reaches.", ""]
    return out


def totals_markdown(counts: Counter) -> str:
    """The totals, saying what neither holds: the README's and where_to_buy.md's."""
    reference, budget, unpriced = build_costs(counts)
    return "\n".join([
        f"- **Reference build, the priced lines:** {_money(reference)}",
        f"- **Budget build, the priced lines with every budget option taken:** {_money(budget)} "
        f"({_money(reference - budget)} less)",
        f"- **Workshop, optional, in neither:** {_money(workshop_cost(counts))} if every line is bought, "
        f"{_money(workshop_cost(counts, budget=True))} with its budget options taken", "",
        "Neither is the whole cost of a machine. Not in either: shipping and tax, the workshop (the filament, tools and "
        "supplies a builder may already own: buy only what you do not already have), and the lines with no "
        f"price to add ({'; '.join(unpriced)}: the project boards are quoted by the PCB house that builds them)."])


def buy_rows(L, counts: Counter) -> list[dict]:
    """The buy list as the viewer shows it: every record, with where the hardware goes."""
    where = hardware_counts(L)
    return [{"group": r.group, "what": r.name, "qty": quantity_text(r.id, counts), "defined": r.defined_by, "from": _sellers(r),
             "budget": budget_seller(r), "note": ", ".join(f"{n} {w}" for w, n in where[r.id].most_common()) if r.id in where else r.note}
            for r in S.RECORDS]


def write_readme_tables(L=None) -> None:
    """Replace the README's fastener table, buy list, arrival checks, build totals, workshop list and harness table (between
    the `<!-- tag:begin -->` / `<!-- tag:end -->` markers) with the model's, and write
    docs/where_to_buy.md."""
    L = L or A.layout()
    counts = bought_counts(L)
    readme = Path(__file__).parent / "README.md"
    text = readme.read_text()
    for tag, body in (("fasteners", bom_markdown(L, counts)), ("buy", buy_markdown(counts)), ("checks", checks_markdown()),
                      ("totals", totals_markdown(counts)), ("workshop", workshop_markdown(counts)),
                      ("harness", harness.table(L))):
        a, b = f"<!-- {tag}:begin -->", f"<!-- {tag}:end -->"
        i, j = text.index(a) + len(a), text.index(b)
        text = text[:i] + "\n" + body + "\n" + text[j:]
    readme.write_text(text)
    WHERE_TO_BUY.write_text(where_to_buy(counts))


# The viewer's meshes. A cable is a thin tube a metre long: at the parts' tolerance the thirty of
# them are 40 % of the model's triangles, so they are drawn as nine-sided tubes.
PART_MESH = dict(tol=0.15)
CABLE_MESH = dict(tol=0.3, angular=0.7)


def cable_info(L) -> dict[str, tuple[str, str]]:
    """{part name: (title, what)} for every cable the assembly draws: its row of the harness table."""
    out = {}
    for r in harness.RUNS:
        what = (f"{r.src} to {r.dst}. {harness.STOCK[r.wire].text}; cut {harness.cut_length(L, r.id)} mm. "
                f"Route: {r.way}. Held at: {', '.join(r.ties)}.")
        out[r.part] = (f"{r.id}: {r.name}", what)
    return out


def main() -> None:
    import numpy as np
    import trimesh
    OUT.mkdir(exist_ok=True)
    L = A.layout()
    asm = A.full(L.soft_hi)
    asm.pop("belt")
    runs = cable_info(L)
    scene = trimesh.Scene()
    nodes = []
    for name, part in asm.items():
        m = render.mesh(part, **(CABLE_MESH if name in runs else PART_MESH))
        tm = trimesh.Trimesh(vertices=np.asarray(m.points), faces=m.faces.reshape(-1, 4)[:, 1:], process=False)
        scene.add_geometry(tm, node_name=name, geom_name=name)
        title, what = runs.get(name) or INFO.get(name, (name.replace("_", " ").capitalize(), ""))
        if name == "column":
            what = f"Cut to {L.column_h:.0f} mm. " + what
        moving = name in A._moving_at_zero() or name.startswith(MOVING_HW)
        nodes.append({"name": name, "kind": render.kind(name), "title": title, "what": what,
                      "fasteners": _fastener_text(part), "moving": moving, "source": SOURCES.get(name, ""),
                      "explode": render.EXPLODE.get(name, (0, 0, 0)),
                      "cable": render.cable_run(name).kind if name in runs else ""})
    scene.export(OUT / "machine.glb")

    printed = A.printed_parts()
    rows = []
    for n, p in printed.items():
        bb = A.on_bed(n, p).bounding_box()
        rows.append({"name": n, "title": INFO.get(n, (n.replace("_", " ").capitalize(), ""))[0],
                     "kind": render.kind(n), "qty": A.QTY.get(n, 1), "grams": round(print_grams(n, p), 0),
                     "size": [round(bb.size.X), round(bb.size.Y), round(bb.size.Z)]})
    counts = bought_counts(L)
    data = {
        "nodes": nodes, "printed": rows, "buy": buy_rows(L, counts), "finish": BLACK,
        "wiring_hides": [n for n in asm if n.startswith("lid_") or n in render.ON_LIDS + render.GHOSTED + render.UNDRAWN],
        "cable_colours": render.CABLE_COLOURS, "cable_legend": render.CABLE_LEGEND,
        "layout": {"soft_lo": L.soft_lo, "soft_hi": L.soft_hi, "travel": L.soft_travel,
                   "gauge_min": L.upper_jaw_z0 - (L.soft_hi + P.SEAT_TOP + P.JAW_H), "column_h": L.column_h, "counts_per_mm": V.counts_per_mm(),
                   "plate_half_z": P.PLATE_HALF_Z, "jaw_h": P.JAW_H, "upper_jaw_z0": L.upper_jaw_z0, "bench_z": P.BENCH_Z},
        "belt": {"x0": P.BELT_X - P.BELT_W / 2, "x1": P.BELT_X + P.BELT_W / 2, "t": P.BELT_T,
                 "front_y": P.BELT_FRONT_Y, "back_y": P.BELT_BACK_Y, "motor_z": P.MOTOR_Z,
                 "idler_z": P.IDLER_Z, "gap": P.CLAMP_GAP_Z},
    }
    (OUT / "data.json").write_text(json.dumps(data, indent=1))
    screws = {rid: n for rid, n in counts.items() if S.record(rid).group == "Fasteners"}
    print(f"glb {(OUT / 'machine.glb').stat().st_size / 1e6:.1f} MB, {len(nodes)} nodes, "
          f"{sum(screws.values()):g} screws and pins of {len(screws)} kinds")


if __name__ == "__main__":
    if "--bom" in sys.argv:
        _L = A.layout()
        print(bom_markdown(_L, bought_counts(_L)))
    elif "--buy" in sys.argv:
        print(buy_markdown(bought_counts(A.layout())))
    elif "--readme" in sys.argv:
        write_readme_tables()
    else:
        main()
