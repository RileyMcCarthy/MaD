"""Drive ends: the motor bracket and plate (bottom), the idler bracket, its pulley guard and
the encoder plate (top), and the two printed covers that close them: the motor turret and
the encoder pod.

Both pulley pockets are closed round their nips (requirement 11): nothing larger than the 8 x 3
belt slots opens within 10 mm of a pulley nip.

- Motor end: the bracket is a box open only toward +X, where the motor plate closes it.
  Its floor and roof are thick enough that the plate still covers the opening at either
  end of its +-3 mm tension travel. It prints standing on its column face (+X up), so the
  floor and roof are walls, not bridges. The roof has one more hole, the tension key's: it is
  15 mm or more from the pulley, and the turret's roof closes it.
- Idler end: the pocket is closed above. Below, a separate 2 mm guard slides in from the
  front along 45-degree grooves, after the pulley is on its shaft. An integral floor would
  leave no way to get the pulley into the pocket. Once the belt runs through the guard's
  two slots it locks the guard in place.

Both brackets take M5 x 16 into the column (the most common screw on the machine): each column
screw's head sits COL_CLAMP from the column face. The belt pulls the motor bracket up the slot
and the idler bracket down it, and clamp friction is all that holds a bracket along a slot, so
each has enough screws to hold five times the pull: four at the motor (three on spotfaces in
the pocket's floor, one in the apron), two at the idler (one down a long counterbore, one in a
tower above the block). The motor plate does not rely on friction at all: a tension screw
down through a lug on the plate into a nut in the bracket's floor pulls it down against the
belt. It is turned from above, through a hole in the bracket's roof that the turret covers.

The covers (requirements 48, 49) are a pair: COVER_WALL walls, R4 on the edges that run away
from the column, C1 round the far face, their rear faces in one plane just inside the column's
back face, the same rear-top corner standing proud of that plane and of the roof (the encoder's
cord turns in the pod's), the plinth louvres' 3 mm vent slots high at the rear (the pod's under
that corner, the turret's in its rear face, with a second row at its foot, the way in), and ONE M3 x 10 each, from the rear, into a nut boxed in a pocket
that the motor plate / encoder plate closes. Both slide on from +X after everything else, and
come off the same way with a 2.5 mm key.
- Turret: wraps the motor, its plate and the bracket's cheeks from the plinth deck (a 1 mm
  reveal above it) to the bracket's top, and runs out to the pod's length. Its roof rests on
  two shoulders cut into the bracket's top either side of the belt slots, flush with the land
  between them, so the carriage's bottom hard stop stays the bracket's top. An apron under the bracket
  closes the side that faces the column.
- Pod: one shell over the whole idler bracket, the encoder plate and the encoder, in the
  turret's planes (it starts the same reveal off the column, its front and rear faces are the
  turret's, and so is its outer end), from the bracket's underside to a reveal under the head
  cap. Closed on five
  sides; its underside is cut out round the bracket's own bottom face, a reveal all round, so
  the carriage's top hard stop is the bracket's underside. The idler bracket is hidden structure
  inside; its apron on the column's face closes the pod's sixth side, as the motor bracket's
  does for the turret.

Wiring (requirements 63-66). The motor's leads are tied to an arm clamped under one of the
motor plate's screws before they drop through the deck. The encoder's own cord is used as it
comes, uncut: it leaves the body through a rigid gland, which is clocked toward the pod's rear-top
corner, and turns from the gland's tip toward the column inside that corner, which stands proud of
the pod's roof and rear plane by just what the turn needs (pod_corner; the turret carries the same
corner, so the two read as a pair), runs along under the roof by the rear wall and comes down at
the pod's rim, behind the idler bracket's tower, to encoder_hand_over(). It leaves the pod through
a notch in the rear wall's rim, and the head's cable cover takes it on round the column's edge from
there. It is tied past the gland to a finger off the encoder plate. Which encoder arrives is not
known when the parts are printed: the pod, the plate and its ring take every gland, body and hole
circle the sources ship (params.ENC_*_RANGE), at any angle between the gland and the face holes.

Assembly order at the idler (the belt goes in last):
  1. Press both 625ZZ in. Drop the bracket's key into the column's +X slot and bolt it on with its
     two M5 x 16: one down the long counterbore from the arms' open end (its head passes along a
     relief in the rear arm's inner face; a 4 mm key reaching about 60 mm), one in the tower above
     the block.
  2. Put the pulley into the pocket from below, hub toward +X and grub down. Push the shaft in
     from outside, through the outer bearing, the pulley and the inner bearing. Tighten the grub
     from below.
  3. Push the five M3 nuts into the arms: four from inside the coupler bay (the plate screws'),
     one into the pocket in the rear arm's end (the pod's). Fit the coupler. On the bench, put
     the encoder's spigot through the plate's bore and the clamp ring over it from the other
     side, start the three M3 x 10 through the ring into the body, turn the encoder until its
     gland points at the notch in the plate's top edge (params.ENC_OUTLET_CLOCK: up and back,
     behind the plate's finger) and tighten them. Then the plate to the arms.
  4. Slide the guard in from the front until it meets the back wall.
  5. Belt: push one end up through the guard's front slot until it meets the pulley, then turn
     the coupler (reach it between the arms) to draw it round the idler and down through the
     back slot.
  6. Tension it: slacken the motor plate's four M4, turn the tension screw (a 2.5 mm key down
     through the hole in the motor bracket's roof) until the back span plucks at the pitch
     params.BELT_PRETENSION gives, tighten the M4.
  7. Last: tie the encoder's cord to the rung of the plate's finger it passes, lay it along to the column's rear
     corner, slide the pod on from +X over it (the cord leaves through the notch in its rear
     wall's rim) and fit its M3 x 10. At the motor: tie the leads to the lead arm, drop them
     through the deck, slide the turret on from +X until its roof sits on the bracket's
     shoulders, one M3 x 10.
"""

import math
from functools import lru_cache

from build123d import Part, Plane, Pos, chamfer

from geom import bore, box, cyl_x, hex_corner, rprism, slot_x
from hardware import Fastener as F, tnut_length
import params as P
import vitamins as V
from .common import H, NX, NY, NZ, TRAP, X, Y, Z, _side_slot_x, _with, nut_slot

R_S, R_M = P.R_S, P.R_M                   # design language: the only outer radii are 0 / 1 / 4 / 12
C_FOOT, C_EDGE = P.C_FOOT, P.C_EDGE       # 45-degree chamfers: on bed edges, on visible horizontal edges
REVEAL = P.REVEAL
GUARD_T = 2.0                             # the idler pocket's slide-in floor
BELT_SLOT = (8.0, 3.0)                    # along X (belt width), along Y (belt thickness)
# Printed wall under each column M5's head. tnut_length(6.5) = 16 with 0.6 mm in hand on the
# measured 4.6 mm slot lip (a 7.0 wall would leave 0.1): the thread runs 1.1 past the T-nut's far face.
COL_CLAMP = 6.5
COL_CBORE_D = P.HEAD_D["M5"] + P.CBORE_EXTRA_D   # 9.1: spotface / counterbore round the head

# --- the two covers' shared form (the turret and the pod are built from the same numbers) ---
COVER_WALL = P.WALL_SHELL
COVER_FIT = P.FIT                              # cover to the printed part it slides over
COVER_SCREW_L = 10.0                           # one M3 x 10 each (the motor's own screw size), 2.5 mm key
COVER_NUT_SKIN = 3.0                           # printed wall between each cover nut's seat and the face under the cover
VENT_W, VENT_PITCH = P.LOUVRE[4:6]             # the plinth louvres' slot and pitch


def _cover_nut_pocket(x_face: float, y_seat: float, z: float) -> Part:
    """Pocket for the M3 nut of a cover screw (which runs along -Y), entered along -X from the
    bracket face at x_face and closed by the plate that bolts onto that face. Across flats in
    X, so the nut sits between the pocket's end and the plate and cannot turn or fall out;
    corner to corner in Z. The screw pulls the nut against y_seat."""
    af = P.NUT_AF["M3"] + TRAP
    r = hex_corner(af)
    return box(x_face - af, x_face + 0.1, y_seat - nut_slot("M3"), y_seat, z - r, z + r)


def _cover_nut_x(x_face: float) -> float:
    """x of a cover screw whose nut pocket opens in the bracket face at x_face."""
    return x_face - (P.NUT_AF["M3"] + TRAP) / 2


def _belt_slots(z0: float, z1: float) -> Part:
    """The two 8 x 3 belt slots, one on each run, from z0 to z1."""
    sx, sy = BELT_SLOT
    return sum((box(P.BELT_X - sx / 2, P.BELT_X + sx / 2, y - sy / 2, y + sy / 2, z0, z1)
                for y in (P.BELT_FRONT_Y, P.BELT_BACK_Y)), Part())


def _outer_edges(part: Part, i: int, v: float) -> list:
    faces = [f for f in part.faces() if abs(tuple(f.center())[i] - v) < 1e-6
             and abs(abs(tuple(f.normal_at(f.center()))[i]) - 1.0) < 1e-6]
    return [e for f in faces for e in f.outer_wire().edges()]


def end_chamfers(part: Part, axis: str, bed: float, top: float | None) -> Part:
    """C_FOOT round the outline of the face at `bed` and C_EDGE round the face at `top`
    (both normal to `axis`; top None leaves that face square): the print's horizontal edges.
    Applied to the plain prism before any hole is cut. If OCCT can't do it, the part is
    returned unchanged."""
    i = "xyz".index(axis)
    for v, c in ((bed, C_FOOT), (top, C_EDGE)):
        if v is None:
            continue
        try:
            nxt = chamfer(_outer_edges(part, i, v), c)
            if nxt.is_valid and len(nxt.solids()) == 1:
                part = nxt
        except Exception:
            pass
    return part


# =====================================================================================
# Motor end: a box on the column's +X face, open toward +X where the motor plate closes it.
# Screw the motor and pulley to the plate on the bench, then the plate to the bracket.
# =====================================================================================
MB_Y0, MB_Y1 = -45.0, 17.0                     # bracket / plate span in Y
CHEEK = 11.0                                   # cheek width (Y): the M4 side slots keep 1.29 mm walls
EAR_Y = (MB_Y0 + CHEEK / 2, MB_Y1 - CHEEK / 2)  # (-39.5, 11.5): motor plate screws
MB_HALF = 30.0                                 # bracket z = MOTOR_Z +- 30
PLATE_HALF = 24.0                              # motor plate z = MOTOR_Z +- 24: fully up, its top is 0.6 under the turret's roof
TENSION = 3.0                                  # the plate's slots let it slide +-3 in Z
EAR_DZ = 16.0                                  # plate screws at MOTOR_Z +- 16: the slot ends keep 2.75 mm walls
COL_DZ = 16.0                                  # column M5s in the pocket's floor: on the motor's axis and this far either side
MB_INNER = P.MOTOR_Z - PLATE_HALF + TENSION - 0.5   # floor top: the plate covers the opening at full travel
MB_ROOF = P.MOTOR_Z + PLATE_HALF - TENSION + 0.5    # roof underside
EAR_NUT_X0 = P.POCKET_X1 - 7.0                 # M4 side nut slot's near face
# In the bracket's print (+X up) each M4 nut slot's roof is a bridge, and the nut is pulled up against it. The screw's
# hole starts one layer above the roof, so the roof prints as a whole bridge (the screw pierces that skin the first time
# it goes in), and the slot is a layer deeper below the nut for what the bridge sags.
ROOF_SKIN = P.SEAT_SKIN
PLATE_X1 = V.MOTOR_FACE_X                      # motor plate, x POCKET_X1 .. MOTOR_FACE_X (7 thick)
# The turret's roof rests on the bracket: the top keeps its full height only over the belt
# slots (the land, 4.1 mm of roof each side of them) and drops COVER_WALL either side of it.
LAND_Y = (-26.0, -2.0)
MB_SHOULDER_Z = P.MOTOR_Z + MB_HALF - COVER_WALL  # 132.6: the shoulders, and the underside of the turret's roof
APRON_Z0 = P.DECK_Z + REVEAL                   # 46: the apron's and the turret's foot, a reveal above the deck
COVER_FRONT_Y = MB_Y0 - COVER_FIT - COVER_WALL  # -47.65: both covers' front face
COVER_REAR_Y = MB_Y1 + COVER_FIT + COVER_WALL  # 19.65: both covers' rear face, 0.35 inside the column's back face
# The fourth column M5 sits in a boss on the apron, under the bracket: with the three in the
# pocket's floor the clamp holds over five times the belt's pull along the slot. The boss ends
# 15 mm above the deck: the rear-right lid tilts in under it.
APRON_SCREW_DZ = 7.5                           # that M5, below the bracket's underside
APRON_BOSS = (17.0, 7.5)                       # its boss: width (Y), reach below the screw
# The tension screw: an M3 x 25 down through a lug on the motor plate
# and the pocket's floor, into a nut in the floor. Its head bears on the lug, so turning it
# pulls the plate down against the belt, and the belt cannot pull the plate back up: the
# plate's four M4 only clamp it. It is put in and turned from above, through a hole in the
# pocket's roof under the turret's roof: a straight 2.5 mm key, with the turret lifted off and
# nothing else disturbed.
TENSION_XY = (P.POCKET_X1 - 7.0, MB_Y0 + CHEEK + 3.5)   # (35, -30.5): in front of the pulley; its key hole lies wholly
                                               # under the turret's roof, in front of the land's reveal
TENSION_SCREW_L = 25.0
TENSION_KEY_D = P.HEAD_D["M3"] + P.CBORE_EXTRA_D   # the hole in the roof: the screw's head passes it
TENSION_LUG = (12.0, 7.2)                      # the plate's lug: reach into the pocket (X), height (Z), as tall as the M3 x 25
                                               # still reaches through its nut at full travel
TENSION_LUG_Y = (MB_Y0 + CHEEK + COVER_FIT, P.PULLEY_Y - (P.NEMA_BOSS_D + 0.5) / 2 - 0.25)   # ... and its span (Y): a fit off the
                                               # pocket's front wall, short of the bore for the motor's boss
TENSION_LUG_Z0 = P.MOTOR_Z - P.NEMA_HOLE_SPACING / 2 + P.HEAD_D["M3"] / 2 + 0.75   # its underside (plate at mid-travel):
                                               # just above the lower front motor screw's head
TENSION_HEAD_ROOM = 0.5                        # the screw's head to the gusset that stiffens the lug's root
TENSION_NUT_SKIN = 2.15                        # floor left over the nut: the screw pulls the nut up against it
# The motor's leads are tied to an arm clamped under the rear lower plate screw's head, so it
# moves with the motor when the belt is tensioned (requirement 64: the turret and the lid are
# covers and carry no tie).
ARM_SEAT = 1.6                                 # the arm under that screw's head: an M4 x 16 still runs 0.8 past its nut
ARM_PAD = (4.0, 6.0)                           # the arm's pad on the plate: thickness, reach above the screw
ARM_BEAM = (3.0, 8.0)                          # its beam behind the motor: thickness (Y), height (Z)
ARM_DROP = (P.HEAD_D["M4"] + P.CBORE_EXTRA_D) / 2   # the beam's top below the screw's axis: the floor of the
                                               # head's recess, under the screw's key
TIE_WEB = P.TIE_WEB                            # a tie window stands this far in from the edge the cable lies on
MOTOR_LEAD_ROOM = 2.5                          # behind the motor's rear end: its leads turn here, from under the motor
                                               # toward the lead arm


def motor_bracket() -> Part:
    """Bottom of the column, +X face: an inner wall, two cheeks, a floor and a roof round the
    drive pulley. The belt leaves through two 8 x 3 slots in the roof. Three column M5 go in
    from the open +X side before the motor plate, the fourth through a boss on the apron.
    Prints on its column face (+X up).

    The tension screw's nut sits in a slot in the pocket's floor, pushed in from the front
    face; the screw comes down to it through the plate's lug. The hole above it in the roof
    lets the screw and its key through, and is closed by the turret's roof.

    For the turret: the roof's two shoulders carry it (its top lies flush with the land between
    them), a nut pocket in the rear cheek's +X face takes its screw (the motor plate closes the
    pocket), and an apron one wall thick hangs from the column face down to the turret's foot.
    The turret is open toward the column, so without the apron the motor's lead would show from
    the -X side through the gap under the bracket, in front of the column."""
    up = X
    z = P.MOTOR_Z
    zb, zt = z - MB_HALF, z + MB_HALF
    part = rprism(Plane.YZ.offset(H), [(MB_Y0, zb), (MB_Y1, zb), (MB_Y1, MB_SHOULDER_Z), (MB_Y0, MB_SHOULDER_Z)], R_M,
                  P.POCKET_X1 - H)
    part += box(H, P.POCKET_X1, MB_Y0, MB_Y1, z, MB_SHOULDER_Z)       # square shoulders: they fill the turret's corners
    part += box(H, P.POCKET_X1, LAND_Y[0], LAND_Y[1], MB_SHOULDER_Z - 1.0, zt)                # the land
    part += box(H, H + COVER_WALL, MB_Y0, MB_Y1, APRON_Z0, zb + R_M + 1.0)                 # the apron
    za = zb - APRON_SCREW_DZ
    part += box(H, H + COL_CLAMP, -APRON_BOSS[0] / 2, APRON_BOSS[0] / 2, za - APRON_BOSS[1], zb + 1.0)   # its boss
    part = end_chamfers(part, "x", H, P.POCKET_X1)
    part -= box(P.POCKET_X0, P.POCKET_X1 + 1.0, MB_Y0 + CHEEK, MB_Y1 - CHEEK, MB_INNER, MB_ROOF)
    part -= _belt_slots(MB_ROOF - 1.0, zt + 1.0)
    part -= slot_x(V.MOTOR_FACE_X - P.NEMA_SHAFT_L - 1.5, P.POCKET_X0 + 1.0, P.PULLEY_Y, z - TENSION, z + TENSION,
                   P.NEMA_SHAFT_D + 2.0)                                     # shaft tip, over the tension travel
    fs = []
    for zz in (z - COL_DZ, z, z + COL_DZ):                                       # spotfaced: M5 x 16, not x 18
        part -= bore("x", H - 1.0, P.POCKET_X0 + 1.0, 0.0, zz, P.CLR["M5"], up)
        part -= bore("x", H + COL_CLAMP, P.POCKET_X0 + 1.0, 0.0, zz, COL_CBORE_D, up)
        fs.append(F("M5", (H + COL_CLAMP, 0.0, zz), NX, tnut_length(COL_CLAMP), entry=(H, 0.0, zz),
                    before=("motor_plate", "motor", "drive_pulley", "motor_cover")))
    part -= bore("x", H - 1.0, H + COL_CLAMP + 1.0, 0.0, za, P.CLR["M5"], up)
    fs.append(F("M5", (H + COL_CLAMP, 0.0, za), NX, tnut_length(COL_CLAMP), entry=(H, 0.0, za), before=("motor_cover",)))
    for y in EAR_Y:                                                              # plate screws: side nut slots
        for zz in (z - EAR_DZ, z + EAR_DZ):
            outer = MB_Y0 - 1.0 if y < 0 else MB_Y1 + 1.0
            slot = _side_slot_x(EAR_NUT_X0, y, outer, zz, "M4")
            roof = slot.bounding_box().max.X
            part -= slot + Pos(-ROOF_SKIN, 0, 0) * slot
            part -= bore("x", EAR_NUT_X0 - 4.0, roof, y, zz, P.CLR["M4"], up)       # the screw's end, past the nut
            part -= bore("x", roof + ROOF_SKIN, P.POCKET_X1 + 1.0, y, zz, P.CLR["M4"], up)
    xs, tip = _cover_nut_x(P.POCKET_X1), COVER_REAR_Y - COVER_SCREW_L                 # the turret's M3, blind in the cheek
    part -= _cover_nut_pocket(P.POCKET_X1, MB_Y1 - COVER_NUT_SKIN, z)
    part -= bore("y", tip - 0.6, MB_Y1 + 0.1, xs, z, P.CLR["M3"], up)
    tx, ty = TENSION_XY                                                          # the tension screw: its way down through the
    part -= bore("z", zb - 0.1, MB_INNER + 0.1, tx, ty, P.CLR["M3"], up)         # floor (its tip stands out below at full tension),
    af, nt = P.NUT_AF["M3"] + TRAP, nut_slot("M3")                          # its nut's slot, and the hole in the roof
    part -= box(tx - af / 2, tx + af / 2, MB_Y0 - 0.1, ty + hex_corner(af), tension_nut_z() - nt, tension_nut_z())
    part -= bore("z", MB_ROOF - 0.1, zt + 0.1, tx, ty, TENSION_KEY_D, up)
    return _with(part, fs)


def tension_nut_z() -> float:
    """z of the tension nut's seat: the top of its slot in the motor bracket's floor."""
    return MB_INNER - TENSION_NUT_SKIN


def tension_head_z() -> float:
    """z of the tension screw's head seat, the top of the plate's lug, with the plate at mid-travel."""
    return TENSION_LUG_Z0 + TENSION_LUG[1]


def tension_gusset() -> float:
    """Height (and length) of the 45-degree gusset on the lug's top, between the tension screw's
    head and the plate: the belt's whole pull bends the lug at its root, across the print's layers."""
    return P.POCKET_X1 - TENSION_XY[0] - P.HEAD_D["M3"] / 2 - TENSION_HEAD_ROOM


def motor_plate() -> Part:
    """Carries the NEMA17. Its four ear slots let it slide in Z; a lug on its inner face, in
    the bracket's pocket in front of the pulley, takes the tension screw: head on the lug's
    top, thread down into the nut in the bracket's floor. A gusset beside the head carries the
    lug's root up the plate."""
    up = NX
    z = P.MOTOR_Z
    x0, x1 = P.POCKET_X1, PLATE_X1
    part = rprism(Plane.YZ.offset(x0), [(MB_Y0, z - PLATE_HALF), (MB_Y1, z - PLATE_HALF), (MB_Y1, z + PLATE_HALF),
                                        (MB_Y0, z + PLATE_HALF)], R_M, x1 - x0)
    part = end_chamfers(part, "x", x1, x0)
    part -= bore("x", x0 - 1.0, x1 + 1.0, P.PULLEY_Y, z, P.NEMA_BOSS_D + 0.5, up)
    s = P.NEMA_HOLE_SPACING / 2
    fs = []
    for dy in (-s, s):
        for dz in (-s, s):
            part -= bore("x", x0 - 1.0, x1 + 1.0, P.PULLEY_Y + dy, z + dz, P.CLR["M3"], up)
            fs.append(F("M3", (x0, P.PULLEY_Y + dy, z + dz), X, 10.0, bench=True))   # 7 plate + 3 thread
    for y in EAR_Y:
        for zz in (z - EAR_DZ, z + EAR_DZ):
            part -= slot_x(x0 - 1.0, x1 + 1.0, y, zz - TENSION, zz + TENSION, P.CLR["M4"])
            seat = ARM_SEAT if (y, zz) == arm_screw() else 0.0                   # the lead arm lies under this one's head
            fs.append(F("M4", (x1 + seat, y, zz), NX, 16.0, nut_at=x1 + seat - (EAR_NUT_X0 + P.NUT_H["M4"] + 0.4),
                        side_nut=True, before=("motor_cover",)))
    tx, ty = TENSION_XY                                                          # the tension screw's lug
    lx, lz = TENSION_LUG
    z0 = TENSION_LUG_Z0
    part += box(x0 - lx, x0 + 0.5, TENSION_LUG_Y[0], TENSION_LUG_Y[1], z0, z0 + lz)
    g, top = tension_gusset(), z0 + lz                                           # the gusset: 45 degrees, from beside the
    part += rprism(Plane.XZ.offset(-TENSION_LUG_Y[1]), [(x0 - g - 0.5, top - 0.5), (x0 + 0.5, top - 0.5),   # head up the plate
                                                        (x0 + 0.5, top + g + 0.5)], 0.0, TENSION_LUG_Y[1] - TENSION_LUG_Y[0])
    part -= bore("z", z0 - 0.1, z0 + lz + 0.1, tx, ty, P.CLR["M3"], up)
    head = tension_head_z()                                                      # the nut is drawn 0.2 off its seat
    fs.append(F("M3", (tx, ty, head), NZ, TENSION_SCREW_L, nut_at=head - tension_nut_z() + 0.2, before=("motor_cover",)))
    return _with(part, fs)


def arm_screw() -> tuple[float, float]:
    """(y, z) of the motor plate screw the lead arm sits under: the rear lower one."""
    return EAR_Y[1], P.MOTOR_Z - EAR_DZ


def _arm_span() -> tuple[float, float, float, float, float]:
    """(pad's y on the motor's side, beam's underside, beam's top, pad's top, beam's tip x)."""
    ys, zs = arm_screw()
    top = zs - ARM_DROP
    return P.PULLEY_Y + P.NEMA_W / 2 + COVER_FIT, top - ARM_BEAM[1], top, zs + ARM_PAD[1], V.MOTOR_FACE_X + P.NEMA_L - 1.0


def motor_lead_arm() -> Part:
    """The motor leads' strain relief: a pad on the motor plate's outer face under the rear lower
    plate screw's head (the head sits ARM_SEAT off the plate in a recess; the pad's edge lies
    along the motor's side, which stops it turning), and a beam back along the motor to a tie
    window by its rear end. The leads come from under the motor, lie along the beam's lower
    edge and are tied there through the window, then drop through the deck. Prints on the face
    that lies along the motor (+Y up)."""
    up = Y
    ys, zs = arm_screw()
    x0 = PLATE_X1
    ya, zlo, ztop, zpad, xt = _arm_span()
    pt, bt = ARM_PAD[0], ARM_BEAM[0]
    flat = [(x0, zlo), (xt, zlo), (xt, ztop), (x0 + pt, ztop), (x0 + pt, zpad), (x0, zpad)]
    part = rprism(Plane.XZ.offset(-(ya + bt)), flat, R_S, bt) + box(x0, x0 + pt, ya, MB_Y1, zlo, zpad)
    part = end_chamfers(part, "y", ya, None)
    part -= bore("x", x0 - 0.1, x0 + pt + 0.1, ys, zs, P.CLR["M4"], up)
    # the head's recess: open toward the motor, and toward +X over the beam for the key
    part -= box(x0 + ARM_SEAT, x0 + pt + R_S + 0.1, ya - 0.1, ys + ARM_DROP, zs - ARM_DROP, zs + ARM_DROP)
    (wx, _, wz), _, _ = harness_anchors()["MOTOR-ARM"]
    free, _, gap, _ = P.TIE_BRIDGE
    part -= box(wx - free / 2, wx + free / 2, ya - 0.1, ya + bt + 0.1, wz + TIE_WEB / 2, wz + TIE_WEB / 2 + gap)
    return _with(part, [])


# =====================================================================================
# Idler end: a block on the column's +X face carrying the idler shaft on two 625ZZ, a
# slide-in guard under the pulley, and two arms out to the encoder plate.
# =====================================================================================
ARM_Y = ((-39.2, -30.0), (3.5, 12.7))          # encoder cage arms, 9.2 wide; the coupler bay lies between them
IDLER_BLOCK_TOP = 24.0                         # the block's and the arms' top above the idler axis
IDLER_BOTTOM = 21.0                            # bracket bottom below it (sets the carriage's top hard stop)
TOWER_UP = 8.5                                 # the second column M5 above the block's top, and the tower's top above that screw
IDLER_TOP = IDLER_BLOCK_TOP + 2 * TOWER_UP     # the bracket's top on the column: the tower's
# The encoder plate's four screws stand ENC_SCREW_IN inside the arms' outer faces. Their nut
# slots open into the coupler bay, under the pod: no nut shows (requirement 50).
ENC_SCREW_IN = 6.0
ENC_SCREW_Y = (ARM_Y[0][0] + ENC_SCREW_IN, ARM_Y[1][1] - ENC_SCREW_IN)   # (-33.2, 6.7)
ENC_DZ = 15.0                                  # ...at IDLER_Z +- 15 (3.1 mm of arm under the lower slots)
ENC_PLATE_IN = COVER_WALL + COVER_FIT          # the plate's edge inside the arms' section: the pod's floor passes under it
IDLER_ROOF_UP = P.PULLEY_FLANGE_D / 2 + 2.0    # the pocket's roof above the idler axis
IDLER_ROOF_SKIN = 1.5                          # solid left under and over the first column M5's counterbore
IDLER_COL_UP = IDLER_ROOF_UP + IDLER_ROOF_SKIN + COL_CBORE_D / 2   # that M5, above the pocket
BRG_FLAT = 1.25                                # the bearing seats' teardrop roofs are cut flat this far above the seat
# Key into the column's +X slot mouth: stops the twist. The mouth measures 8.0..8.3 (SLOT_OPEN 8.1)
# and its hooks are SLOT_LIP 4.6 deep, so the key clears the T-nut under them by 1.4.
KEY_W, KEY_D = P.SLOT_OPEN - 2 * COVER_FIT, 3.5
GUARD_RECESS = 1.0                             # the guard sits this far up inside the bracket's bottom face
GUARD_GAP = 0.3                                # guard to groove, along X
GROOVE_D = GUARD_T + GUARD_GAP                 # how far the 45-degree grooves reach into the walls
GUARD_ENTRY_SAG = 0.6                          # over the way in through the front wall the groove's ceiling is one bridge the
                                               # groove's full width: it stands this much higher, so its sag stays off the guard
GUARD_EDGE = 0.6                               # the guard's two long edges are cut back to a flat this high: a knife edge on the
                                               # bed spreads, and the guard has only GUARD_GAP a side
# The encoder's own cord (params.ENC_LEAD_D_MAX, ENC_LEAD_BEND), used as it comes. Its gland points radially out of the
# body and does not bend, so the cord goes ENC_LEAD_BEND further out along the gland's axis before it can run toward
# the column: the gland is clocked (ENC_OUTLET_CLOCK) toward the pod's rear-top corner, where the pod's section is
# deepest. The cord turns there
# toward the column, runs along under the pod's roof by its rear wall to over the hand-over, and comes down on a second
# bend to HAND_OVER beside the column, falling DESCENT below level in an upright plane (XZ), behind the idler bracket's
# tower and over its rear arm. The head's cable cover takes it on from there round the column's
# rear edge (parts/top).
HAND_OVER = (H + 7.5, 16.8, 14.0)              # x, y, z above the idler axis: as far forward and in as the largest cord, coming
                                               # down past the tower and wrapping the column's edge, keeps its air off both;
                                               # so it goes behind the cable cover's front face late, and the cover's +X wall
                                               # bulges out least to take it (parts/top.enc_entry)
DESCENT = 62.0                                 # degrees below level
# The encoder is clamped to its plate at ANY angle: where a maker puts the gland round the body from the face holes is on
# no drawing, and a clone may be mirrored. The three face screws go through a loose printed ring behind the plate
# (encoder_ring) and through the plate's bore into the body, and pull the body's face flat onto the plate's: the plate's
# rim is clamped between the two, wherever the holes stand. The builder turns the encoder until its gland points at
# params.ENC_OUTLET_CLOCK (the notch in the plate's top edge) and tightens it there within ENC_CLOCK_TOL by eye.
ENC_CLOCK_TOL = 5.0
RING_T = 2.5                                   # the ring's flange, on the plate's face toward the coupler
RING_PILOT = 1.5                               # ...and its pilot, this far into the plate's bore: it centres the ring, and the
                                               # ring's own bore centres the encoder's spigot, so the shaft stays in the idler's line
RING_FIT = 0.1                                 # the pilot in the plate's bore, and the ring's bore on the spigot, on radius
RING_LUG_GAP = 20.0                            # degrees: each pilot lug ends this far round from a face screw's slot
RING_LAP = 1.5                                 # the flange laps this much of the plate's rim, opposite the body's face
ENC_FACE_SCREW_L = 10.0                        # M3 x 10 through the ring and the plate: params.ENC_FACE_THREAD in the body
ENC_HEAD_AIR = 0.5                             # round the ring and the face screws' heads, in the arms' pockets
CLOCK_NOTCH = 1.5                              # the V in the plate's top edge the gland is pointed at: its depth (and half-width)
# The pod's rear-top corner: how far it stands behind the pod's rear plane and above its roof. The cord leaves the
# gland's tip radially and turns toward the column at ENC_LEAD_BEND, so it stands a bend radius further from the
# encoder's axis than the tip before it can run along the pod: well past the pod's own section. The corner is that
# much and no more, for the largest cord with GLAND_AIR, from every gland the sources ship (vitamins.GLAND_ENDS) at every
# clock within ENC_CLOCK_TOL, with the roof at the lowest the layout may put it (pod_tops; test_drive builds each and
# measures the air).
POD_CORNER = (11.5, 13.75)
GLAND_AIR = 1.0                                # the gland and the cord off the printed parts, whichever gland it is
LANE_RUN = 46.0                                # the lane every gland's turn is aimed at lies this far toward the column from the
                                               # gland drawn: nearer, the cord has no length for its two bends; further, a gland
                                               # at either end of the tolerance bulges more on its way there
POD_CORNER_X0 = P.HEAD_HALF_X + REVEAL         # it starts a reveal outside the head cap's skirt, which stands over the roof
# The cord's tie past the gland: a finger off the encoder plate's top reaches back over the encoder, in front of every
# gland and of the cord where it rises from the gland's tip. It is a ladder: two rails with a thinner web between them,
# and tie windows through the web. Wherever along the body the bought gland stands, its cord passes a rung (the web left
# between two windows, or past the last one) within half the rungs' pitch: the tie goes through the windows either side,
# round the rung and round the cord.
FINGER_T = 3.0                                 # the web the tie goes round: its thickness (Y), flush with the rails' rear
FINGER_RAIL = (TIE_WEB, 7.5)                   # each rail: its height (Z) and thickness (Y). The rails alone carry a pull on
                                               # the cord past a window (the finger prints standing up: across its layers)
FINGER_H = P.TIE_BRIDGE[2] + 2 * FINGER_RAIL[0]   # the finger's height (Z): the tie windows and a rail over and under them
FINGER_UP = 7.0                                # the tie's middle above the tip of the gland drawn
FINGER_RUNGS = (-1, 0, 1)                      # the rungs, in pitches from the one the cord drawn passes
FINGER_PITCH = P.TIE_BRIDGE[0] + TIE_WEB       # a tie window and a rung
TOP_BAND = 0.25                                # assembly.layout()'s search step: the head cap's foot stands this much
                                               # under cap_foot_at_most() at the most
POD_APRON_GAP = 0.5                            # the idler bracket's apron stops this far under the pod's roof: the layout's
                                               # search step and a fit
CORD_AIR = 0.3                                 # the cord's surface off a face it passes


def _idler_z() -> tuple[float, float, float, float]:
    """(axis, bottom, block top, guard underside) z of the idler bracket."""
    z = P.IDLER_Z
    zb = z - IDLER_BOTTOM
    return z, zb, z + IDLER_BLOCK_TOP, zb + GUARD_RECESS


def gland_tip(clock: float = P.ENC_OUTLET_CLOCK, gland: tuple[float, float] = V.GLAND) -> tuple[float, float, float]:
    """Where the encoder's cord leaves its gland's tip, with the gland clocked `clock` degrees above
    the rear horizontal. `gland`: (its tip above the body's side, its axis from the body's face);
    the one drawn if not given. The cord is straight up to here."""
    out, along = gland
    r, a = P.ENC_D / 2 + out, math.radians(clock)
    return V.ENC_BODY_FACE + along, P.PULLEY_Y + r * math.cos(a), P.IDLER_Z + r * math.sin(a)


def encoder_hand_over() -> tuple[tuple[float, float, float], tuple[float, float, float]]:
    """(point, unit tangent) at which this module's path for the encoder's cord ends, inside
    the pod beside the column's rear +X corner: the cord goes on from here the way the tangent
    points, toward the column and down at DESCENT. Whoever takes it on (the head's cable cover)
    starts tangent to it."""
    a = math.radians(DESCENT)
    point = (HAND_OVER[0], HAND_OVER[1], P.IDLER_Z + HAND_OVER[2])
    return point, (-math.cos(a), 0.0, -math.sin(a))


def cord_lane() -> tuple[float, float, float]:
    """The point the cord heads for as it turns off its gland, whatever gland the encoder has and
    whatever clock it is left at: in the pod's rear-top corner (POD_CORNER), the largest cord
    GLAND_AIR inside the corner's two faces, LANE_RUN toward the column from the gland drawn.
    Aiming every turn at one point is what keeps the corner small: a gland left high leans its
    turn back and down, one left low or a short one leans it forward and up. The corner's top
    face is taken where the pod's roof is lowest (pod_tops), so the cord keeps its air whichever
    height the layout gives the pod."""
    _, _, _, y1, _, _ = encoder_cover_box()
    z1 = pod_tops()[0]
    r = P.ENC_LEAD_D_MAX / 2 + GLAND_AIR
    return (gland_tip()[0] - LANE_RUN, y1 + POD_CORNER[0] - COVER_WALL - r, z1 + POD_CORNER[1] - COVER_WALL - r)


def cord_corners(clock: float = P.ENC_OUTLET_CLOCK, gland: tuple[float, float] = V.GLAND) -> list[tuple[float, float, float]]:
    """Corners of the cord's centre line from the tip of `gland` (clocked `clock`) to the hand-over,
    each to be rounded at ENC_LEAD_BEND: out along the gland's axis just as far as the bend there
    takes (so the bend starts at the tip: the gland is rigid, the cord beyond it is not straight
    for any length), through the lane in the pod's corner (cord_lane), down under the pod's roof
    proper (its largest size GLAND_AIR under it, where it is lowest) to over the hand-over, and
    down along the hand-over's tangent."""
    tip = gland_tip(clock, gland)
    a = math.radians(clock)
    u = (0.0, math.cos(a), math.sin(a))
    level = pod_tops()[0] - COVER_WALL - P.ENC_LEAD_D_MAX / 2 - GLAND_AIR
    (hx, hy, hz), t = encoder_hand_over()
    s = (level - hz) / -t[2]
    over = (hx - t[0] * s, hy - t[1] * s, level)
    lane = cord_lane()

    def short(d: float) -> float:
        """How far the corner d out along the axis is short of its own bend's tangent length."""
        v = [o - (p + q * d) for o, p, q in zip(lane, tip, u)]
        cos = sum(x * y for x, y in zip(u, v)) / math.sqrt(sum(x * x for x in v))
        return P.ENC_LEAD_BEND * math.tan(math.acos(cos) / 2) - d

    lo, hi = 0.0, 4 * P.ENC_LEAD_BEND                                       # the corner's tangent length is its distance from
    assert short(lo) > 0.0 > short(hi)                                      # the tip: found by halving
    for _ in range(60):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if short(mid) > 0.0 else (lo, mid)
    return [tip, tuple(p + q * hi for p, q in zip(tip, u)), lane, over, (hx, hy, hz)]


def rounded(corners: list[tuple[float, float, float]], r: float, step: float = 3.0) -> list[tuple[float, float, float]]:
    """The polyline with each inner corner replaced by an arc of radius r, as points every `step`
    degrees along the arcs. Raises if a leg is too short for the arcs at its two ends."""
    def sub(a, b):
        return tuple(x - y for x, y in zip(a, b))

    def unit(a):
        n = math.sqrt(sum(x * x for x in a))
        return tuple(x / n for x in a), n

    out, used = [corners[0]], 0.0
    for i in range(1, len(corners) - 1):
        u, lu = unit(sub(corners[i], corners[i - 1]))
        v, lv = unit(sub(corners[i + 1], corners[i]))
        cos = max(-1.0, min(1.0, sum(x * y for x, y in zip(u, v))))
        phi = math.acos(cos)
        t = r * math.tan(phi / 2)
        if t + used > lu + 1e-6 or t > lv + 1e-6:
            raise ValueError(f"corner {i}: legs {lu:.2f}, {lv:.2f} too short for R{r}")
        n, _ = unit(tuple(b - a * cos for a, b in zip(u, v)))
        c = tuple(p - a * t + b * r for p, a, b in zip(corners[i], u, n))
        k = max(2, math.ceil(math.degrees(phi) / step))
        out += [tuple(cc + (a * math.sin(phi * j / k) - b * math.cos(phi * j / k)) * r for cc, a, b in zip(c, u, n))
                for j in range(k + 1)]
        used = t
    return out + [corners[-1]]


def encoder_cable_path(n: int = 48) -> list[tuple[float, float, float]]:
    """Centre line of the encoder's cord from its gland's tip to the hand-over, rounded at its least
    bend, as about n points or more. For the harness and the tests."""
    step = max(0.5, 180.0 / max(n, 1))
    return rounded(cord_corners(), P.ENC_LEAD_BEND, step)


def _finger_z() -> tuple[float, float]:
    """(z of the finger's underside, z of its tie windows' middle)."""
    tz = gland_tip()[2] + FINGER_UP
    return tz - FINGER_H / 2, tz


def finger_face() -> float:
    """y of the finger's face toward the cord: GLAND_AIR in front of the largest gland's hex (taken
    as its circle across corners) wherever it passes the finger's height, whichever gland the
    encoder has and whichever clock within ENC_CLOCK_TOL it is left at. A gland's front flank
    leans back as it rises, so it is nearest at the finger's underside, the longest gland left
    highest. The cord leans away from the finger as it rises."""
    fz0, _ = _finger_z()
    a = math.radians(P.ENC_OUTLET_CLOCK + ENC_CLOCK_TOL)
    hex_r = hex_corner(P.ENC_GLAND_AF_MAX)
    along = (fz0 - P.IDLER_Z) / math.sin(a)                                # from the encoder's axis out to that height
    assert P.ENC_D / 2 < along - hex_r / math.tan(a) < P.ENC_D / 2 + V.GLAND_OUT_RANGE[1]   # the flank is there: not past the tip
    return P.PULLEY_Y + along * math.cos(a) - (hex_r + GLAND_AIR) / math.sin(a)


def _at_tie(path: list[tuple[float, float, float]]) -> tuple[float, float, float]:
    """Where a cord's centre line first rises through the middle of the finger's tie windows."""
    _, tz = _finger_z()
    p, q = next((p, q) for p, q in zip(path, path[1:]) if p[2] < tz <= q[2])
    k = (tz - p[2]) / (q[2] - p[2])
    return tuple(a + (b - a) * k for a, b in zip(p, q))


def cord_tie() -> tuple[float, float, float]:
    """The centre of the cord drawn where the finger's tie holds it: where it has risen FINGER_UP
    above its gland's tip."""
    return _at_tie(encoder_cable_path(240))


def finger_rungs() -> tuple[float, ...]:
    """x of the middle of each rung of the finger's ladder: FINGER_PITCH apart, one of them where
    the cord drawn passes. The last is the finger's free end."""
    return tuple(cord_tie()[0] + k * FINGER_PITCH for k in FINGER_RUNGS)


def finger_windows() -> tuple[tuple[float, float], ...]:
    """(x0, x1) of each tie window: one on the plate's side of every rung."""
    return tuple((x - TIE_WEB / 2 - P.TIE_BRIDGE[0], x - TIE_WEB / 2) for x in finger_rungs())


def cord_rung(clock: float, gland: tuple[float, float]) -> tuple[tuple[float, float, float], float]:
    """(the cord's centre where it passes the finger's tie height, x of the rung nearest it) for
    `gland` left at `clock`: where that encoder's cord is tied."""
    at = _at_tie(rounded(cord_corners(clock, gland), P.ENC_LEAD_BEND, 0.5))
    return at, min(finger_rungs(), key=lambda x: abs(x - at[0]))


def _guard_profile(gap: float) -> list[tuple[float, float]]:
    """XZ outline of the guard (gap = GUARD_GAP) or of its groove (gap = 0): 45-degree sides,
    wider at the top, so the walls' lips carry it. The guard's two edges end in a GUARD_EDGE
    flat. The groove's sides turn back in at 45 degrees above the guard, so in the bracket's
    print (Z up) no ledge hangs over it."""
    _, _, _, g0 = _idler_z()
    xa, xb = P.POCKET_X0 + gap, P.IDLER_POCKET_X1 - gap
    if gap > 0:
        t, e = GUARD_T, GUARD_EDGE
        return [(xa, g0), (xb, g0), (xb + t - e, g0 + t - e), (xb + t - e, g0 + t), (xa - t + e, g0 + t), (xa - t + e, g0 + t - e)]
    t = GROOVE_D
    return [(xa, g0), (xb, g0), (xb + t, g0 + t), (xb, g0 + 2 * t), (xa, g0 + 2 * t), (xa - t, g0 + t)]


def idler_bracket() -> Part:
    """Top of the column, +X face: the idler shaft on two 625ZZ in a pocket that is closed
    except for the guard's belt slots, and two arms out to the encoder plate. Hidden under the
    pod. Prints standing on its underside (+Z up).

    Two M5 hold it on the column: one above the pocket, its head at the bottom of a counterbore
    that runs out through the block and on as a relief along the rear arm's inner face (the
    screw's head goes in from the arms' open end, before the encoder plate), and one in a tower
    that stands on the block against the column. The key in the slot mouth runs up through the
    tower.

    The arms' outer faces are unbroken: the plate screws' nut slots open into the coupler bay
    between them, and the pod's nut sits in a pocket in the rear arm's end, under the plate.
    The encoder's cord comes down behind the tower and over the rear arm to the hand-over.

    The pod is open toward the column. An apron one wall thick on the column's face closes that
    side in front of the block and above it, as the motor bracket's does for the turret: the
    pod's walls lap its edges, and from the -X side the pod reads as closed."""
    up = Z
    z, zb, zt, _ = _idler_z()
    ztw = z + IDLER_TOP
    x_out, ebf = V.OUTER_WALL_X1, V.ENC_BOSS_FACE
    (a0, a1), (b0, b1) = ARM_Y
    xa = H + COVER_WALL                                                     # the apron: in front of the block, and above it
    outline = [(H, MB_Y0), (xa, MB_Y0), (xa, a0), (ebf, a0), (ebf, a1), (x_out, a1), (x_out, b0), (ebf, b0), (ebf, b1), (H, b1)]
    part = rprism(Plane.XY.offset(zb), outline, R_S, zt - zb)               # one outline: no joints
    part += box(H, xa, MB_Y0, MB_Y0 + R_S, zb, zt)                          # (the apron's thin end stays square)
    part = end_chamfers(part, "z", zb, zt)
    part += rprism(Plane.XY.offset(zt - 1.0), [(H, -b1), (H + COL_CLAMP, -b1), (H + COL_CLAMP, b1), (H, b1)], R_S,
                   ztw - zt + 1.0)                                          # the tower
    part += box(H, xa, MB_Y0, b1 - R_S, zt - 1.0, pod_apron_top())          # (short of the block's rounded rear corner)
    part -= box(P.POCKET_X0, P.IDLER_POCKET_X1, P.POCKET_Y0, P.POCKET_Y1, zb - 1.0, z + IDLER_ROOF_UP)
    # the guard's way: inside the pocket its sides turn back in at 45 degrees; through the front wall it keeps its
    # width under one flat bridge, so nothing over GUARD_ENTRY_SAG opens over the guard there
    g0, gd = zb + GUARD_RECESS, GROOVE_D
    part -= rprism(Plane.XZ.offset(-P.POCKET_Y1), _guard_profile(0.0), 0.0, P.POCKET_Y1 - P.POCKET_Y0)
    sag = GUARD_ENTRY_SAG                                                   # (its sides lean in as the pocket's do: no step where they meet)
    way_in = [(P.POCKET_X0, g0), (P.IDLER_POCKET_X1, g0), (P.IDLER_POCKET_X1 + gd, g0 + gd),
              (P.IDLER_POCKET_X1 + gd - sag, g0 + gd + sag), (P.POCKET_X0 - gd + sag, g0 + gd + sag), (P.POCKET_X0 - gd, g0 + gd)]
    part -= rprism(Plane.XZ.offset(-P.POCKET_Y0), way_in, 0.0, P.POCKET_Y0 - a0 + 1.0)
    # the bearing seats: their teardrop roofs are cut flat, so nothing of them stands above the pocket's roof
    seat = box(H, x_out + 1.0, P.PULLEY_Y - P.BRG_OD, P.PULLEY_Y + P.BRG_OD, z - P.BRG_OD, z + (P.BRG_OD + P.BRG_FIT) / 2 + BRG_FLAT)
    part -= bore("x", P.POCKET_X0 - P.BRG_W, P.POCKET_X0 + 1.0, P.PULLEY_Y, z, P.BRG_OD + P.BRG_FIT, up) & seat
    part -= bore("x", P.IDLER_POCKET_X1 - 1.0, P.IDLER_POCKET_X1 + P.BRG_W, P.PULLEY_Y, z, P.BRG_OD + P.BRG_FIT, up) & seat
    part -= bore("x", P.IDLER_POCKET_X1 + P.BRG_W - 1.0, x_out + 1.0, P.PULLEY_Y, z, 7.0, up)
    # A key in the column's slot takes the belt's twist. A second M5 through the pocket would
    # need an access hole that opens 8.7 mm from the back-run nip, so it stands above the block.
    part += rprism(Plane.XZ.offset(-KEY_W / 2), [(H + 1.0, zb + 1.5), (H + 1.0, ztw - 1.5),
                                                (H - KEY_D, ztw - 1.5 - KEY_D - 1.0), (H - KEY_D, zb + 1.5 + KEY_D + 1.0)],
                   0.0, KEY_W)
    fs = []
    after = ("encoder_plate", "encoder_ring", "encoder", "coupler", "encoder_cover")
    head = H + COL_CLAMP
    zs = z + IDLER_COL_UP                                                    # in the block: its counterbore runs out over the pocket
    part -= bore("x", H - KEY_D - 1.0, x_out + 1.0, 0.0, zs, P.CLR["M5"], up)   # and on along the rear arm's inner face to the arm's
    part -= bore("x", head, ebf + 1.0, 0.0, zs, COL_CBORE_D, up)             # end: the head is wider than the bay's half there
    fs.append(F("M5", (head, 0.0, zs), NX, tnut_length(COL_CLAMP), entry=(H, 0.0, zs), before=after))
    zs = zt + TOWER_UP                                                       # in the tower: its head on the tower's face
    part -= bore("x", H - KEY_D - 1.0, head + 1.0, 0.0, zs, P.CLR["M5"], up)
    fs.append(F("M5", (head, 0.0, zs), NX, tnut_length(COL_CLAMP), entry=(H, 0.0, zs), before=after))
    for (lo, hi), ym in zip(ARM_Y, ENC_SCREW_Y):                               # encoder plate screws
        for zz in (z - ENC_DZ, z + ENC_DZ):
            part -= bore("x", ebf - 12.0, ebf + 1.0, ym, zz, P.CLR["M3"], up)
            bay = hi + 1.0 if ym < P.PULLEY_Y else lo - 1.0                    # nut slots open into the coupler bay
            part -= _side_slot_x(ebf - 7.0, ym, bay, zz, "M3")
    # The upper rear plate screw passes beside the M5 head's relief with under two lines of arm between them: its hole
    # is opened into the relief instead, as a V toward the bay. Its roof climbs at 45 degrees from the hole's own
    # teardrop (the bracket prints Z up) and its floor falls at 45 degrees to below the relief, so no strip of the
    # relief is left standing beside it
    ym, zz, r = ENC_SCREW_Y[1], z + ENC_DZ, P.CLR["M3"] / 2
    peak, run = zz + r * math.sqrt(2), ym - b0 + 0.1
    assert zz - r - run < z + IDLER_COL_UP - COL_CBORE_D / 2
    part -= rprism(Plane.YZ.offset(ebf - 12.0), [(ym, zz - r), (ym, peak), (ym - run, peak + run), (ym - run, zz - r - run)], 0.0, 13.0)
    part -= _ring_reliefs(ebf)
    # the pod's M3: its nut in a pocket in the rear arm's end, which the encoder plate closes
    xs, tip = _cover_nut_x(ebf), COVER_REAR_Y - POD_CBORE - COVER_SCREW_L
    part -= _cover_nut_pocket(ebf, b1 - COVER_NUT_SKIN, z)
    # its hole is blind, COVER_FIT and a little past the screw's tip (the pod's lug can come that much nearer), so a whole
    # wall is left between its end and the ring's pocket in the arm's bay face
    part -= bore("y", tip - COVER_FIT - 0.15, b1 + 0.1, xs, z, P.CLR["M3"], up)
    return _with(part, fs)


def idler_guard() -> Part:
    """The idler pocket's floor: a 2 mm plate with 45-degree edges that slides in from the
    front along grooves in the bracket's walls, with an 8 x 3 slot for each belt run.
    Prints wide face down (-Z up)."""
    _, _, _, g0 = _idler_z()
    y0 = ARM_Y[0][0]
    part = rprism(Plane.XZ.offset(-(P.POCKET_Y1 - GUARD_GAP)), _guard_profile(GUARD_GAP), 0.0,
                  P.POCKET_Y1 - GUARD_GAP - y0)
    return part - _belt_slots(g0 - 1.0, g0 + GUARD_T + 1.0)


def _ring_r() -> tuple[float, float, float]:
    """(the plate's bore, the ring's flange, the heads' sweep) as radii about the encoder's axis.
    The bore passes a face screw's shank on the larger hole circle at any angle; the flange laps
    RING_LAP of the rim beyond it; the heads sweep the larger circle."""
    reach = max(P.ENC_FACE_PCD_RANGE) / 2
    bore_r = reach + P.ENC_FACE_HOLE_D / 2
    return bore_r, bore_r + RING_LAP, reach + P.HEAD_D["M3"] / 2


def encoder_seat() -> tuple[float, float]:
    """(inner, outer) radius of the ring of the plate's face the encoder's body bears on all the
    way round: from the bore out to the smallest body's edge, or to the plate's own lower edge
    where that is nearer."""
    return _ring_r()[0], min(P.ENC_BODY_D_MIN / 2, IDLER_BOTTOM - ENC_PLATE_IN)


def clock_notch() -> tuple[float, float]:
    """(y, z) of the point of the V in the plate's top edge: on the line from the encoder's axis
    at params.ENC_OUTLET_CLOCK. The gland is turned to point at it."""
    _, _, zt, _ = _idler_z()
    up = zt - ENC_PLATE_IN - P.IDLER_Z
    return P.PULLEY_Y + up / math.tan(math.radians(P.ENC_OUTLET_CLOCK)), zt - ENC_PLATE_IN - CLOCK_NOTCH


def encoder_plate() -> Part:
    """Carries the encoder. Screw the encoder on at the bench, then screw this plate to the cage
    arms. The body's face lies flat on the plate round a bore that the three face screws pass
    through freely at any angle; their heads bear on the clamp ring behind it (encoder_ring), so
    the plate's rim is clamped between the ring and the body wherever the face holes stand from
    the gland, on either hole circle. A V in the top edge marks params.ENC_OUTLET_CLOCK: the
    encoder is turned until its gland points at it. The plate's edge stands ENC_PLATE_IN inside
    the arms' section all round, so the pod's floor passes under it.

    A finger stands up from its top edge and reaches back over the encoder, in front of the gland
    and of the cord where it rises from the gland's tip: two rails, a web between them, and a
    tie window through the web on the plate's side of each rung (finger_rungs). The tie goes
    through the windows either side of the rung the cord passes, round the rung and round the
    cord, so a pull on the cord stops at the plate and never reaches the encoder. Prints on the
    face that lies on the arms (+X up), the finger standing up."""
    up = X
    z, zb, zt, _ = _idler_z()
    x0, x1 = V.ENC_BOSS_FACE, V.ENC_BODY_FACE
    ya, yb = ARM_Y[0][0] + ENC_PLATE_IN, ARM_Y[1][1] - ENC_PLATE_IN
    za, zc = zb + ENC_PLATE_IN, zt - ENC_PLATE_IN
    fz0, tz = _finger_z()
    f1 = finger_face()
    f0 = f1 - FINGER_RAIL[1]
    fz1 = fz0 + FINGER_H
    assert fz0 > z + P.ENC_BODY_D_MAX / 2 + CORD_AIR                       # over the largest body
    ny, nz = clock_notch()
    assert f1 + R_S < ny - CLOCK_NOTCH and ny + CLOCK_NOTCH < yb - R_S      # the notch: in the plain edge behind the finger
    post = fz0 + R_S                                                        # the finger's root: its rounds inside the lower rail
    outline = [(ya, za), (yb, za), (yb, zc), (f1, zc), (f1, post), (f0, post), (f0, zc), (ya, zc)]
    part = rprism(Plane.YZ.offset(x0), outline, R_S, x1 - x0)
    part -= rprism(Plane.YZ.offset(x0 - 1.0), [(ny - CLOCK_NOTCH - 0.1, zc + 0.1), (ny, nz), (ny + CLOCK_NOTCH + 0.1, zc + 0.1)],
                   0.0, x1 - x0 + 2.0)
    end = finger_rungs()[-1] + TIE_WEB / 2
    rail, gap = FINGER_RAIL[0], P.TIE_BRIDGE[2]
    for lo in (fz0, fz1 - rail):                                             # the two rails, and the web between them
        part += box(x0, end, f0, f1, lo, lo + rail)
    part += box(x0, end, f1 - FINGER_T, f1, fz0, fz1)
    part = end_chamfers(part, "x", x0, None)
    for wx0, wx1 in finger_windows():
        part -= box(wx0, wx1, f0 - 0.1, f1 + 0.1, tz - gap / 2, tz + gap / 2)
    part -= cyl_x(x0 - 1.0, x1 + 1.0, P.PULLEY_Y, z, 2 * _ring_r()[0])
    fs = []
    for ym in ENC_SCREW_Y:
        for zz in (z - ENC_DZ, z + ENC_DZ):
            part -= bore("x", x0 - 1.0, x1 + 1.0, ym, zz, P.CLR["M3"], up)
            fs.append(F("M3", (x1, ym, zz), NX, 12.0, nut_at=x1 - (x0 - 7.0 + P.NUT_H["M3"] + 0.4), side_nut=True,
                        before=("encoder_cover",)))
    return _with(part, fs)


def is_plate_screw(f: F) -> bool:
    """One of the encoder plate's four M3 x 12 into the idler bracket's arms. Their nuts lie in
    the arms' side slots, which face the coupler bay, and the slot along the pod's floor opens
    that bay downward: a seated eye sees them, so they are bought black (the buy list says so)."""
    return f.size == "M3" and f.dir == NX and f.side_nut and any(abs(f.head[1] - y) < 1e-6 for y in ENC_SCREW_Y)


def encoder_ring() -> Part:
    """The clamp ring behind the encoder plate: a flange on the plate's face toward the coupler,
    lapping the rim of the plate's bore, with three lugs that pilot it in the bore and a bore of
    its own that centres the encoder's spigot. The three face screws go through it into the body
    in radial slots, as long as the two hole circles differ. It is loose until they are tight,
    and turns with the encoder: the screws find their holes at any angle. Prints flange down
    (+X up)."""
    z = P.IDLER_Z
    x0 = V.ENC_BOSS_FACE
    bore_r, flange_r, _ = _ring_r()
    part = cyl_x(x0 - RING_T, x0, P.PULLEY_Y, z, 2 * flange_r)
    part = end_chamfers(part, "x", x0 - RING_T, None)
    r0, r1 = (d / 2 for d in P.ENC_FACE_PCD_RANGE)
    pilot = cyl_x(x0 - 0.1, x0 + RING_PILOT, P.PULLEY_Y, z, 2 * (bore_r - RING_FIT))
    fs = []
    for k in range(3):
        t = math.radians(P.ENC_FACE_HOLE_ANGLES[k])
        c, sn = math.cos(t), math.sin(t)
        # between two lugs: a sector cut out of the pilot round each slot, so the lugs' ends are square to its rim
        far = 2 * bore_r
        wedge = [(0.0, 0.0)] + [(far * math.cos(t + math.radians(d)), far * math.sin(t + math.radians(d)))
                                for d in (-RING_LUG_GAP, 0.0, RING_LUG_GAP)]
        pilot -= rprism(Plane.YZ.offset(x0 - 0.2), [(P.PULLEY_Y + u, z + v) for u, v in wedge], 0.0, RING_PILOT + 0.4)
        slot = Part()
        for r in (r0, r1):
            slot += cyl_x(x0 - RING_T - 1.0, x0 + 1.0, P.PULLEY_Y + r * c, z + r * sn, P.ENC_FACE_HOLE_D)
        h = P.ENC_FACE_HOLE_D / 2
        slot += rprism(Plane.YZ.offset(x0 - RING_T - 1.0), [(P.PULLEY_Y + r * c - q * sn, z + r * sn + q * c)
                                                            for r, q in ((r0, -h), (r1, -h), (r1, h), (r0, h))], 0.0, RING_T + 2.0)
        part -= slot
        hy, hz = P.PULLEY_Y + P.ENC_FACE_PCD / 2 * c, z + P.ENC_FACE_PCD / 2 * sn
        fs.append(F("M3", (x0 - RING_T, hy, hz), X, ENC_FACE_SCREW_L, bench=True))
    part += pilot
    part -= cyl_x(x0 - RING_T - 1.0, x0 + RING_PILOT + 1.0, P.PULLEY_Y, z, P.ENC_BOSS_D + 2 * RING_FIT)
    return _with(part, fs)


def _ring_reliefs(x_end: float) -> Part:
    """What the arms' ends give up to the clamp ring's rim and the face screws' heads: both stand
    off the plate into the coupler bay and reach past the bay's two sides, and the heads may be
    at any angle. A pocket in each arm's bay face, open to the arm's end so the plate goes on
    with the encoder screwed to it, ENC_HEAD_AIR clear of the ring and of a head anywhere round
    either hole circle. Each is a segment of a circle about the encoder's axis: in the bracket's
    print (Z up) its roof leans no more than the segment's half angle."""
    _, flange_r, head_r = _ring_r()
    r = max(flange_r, head_r) + ENC_HEAD_AIR
    stand = RING_T + P.HEAD_H["M3"] + ENC_HEAD_AIR
    (_, a1), (b0, _) = ARM_Y
    assert math.degrees(math.acos(min(P.PULLEY_Y - a1, b0 - P.PULLEY_Y) / r)) <= 45.0
    bay = box(x_end - stand - 1.0, x_end + 1.0, a1 + 0.1, b0 - 0.1, P.IDLER_Z - r - 1.0, P.IDLER_Z + r + 1.0)
    return cyl_x(x_end - stand, x_end + 0.1, P.PULLEY_Y, P.IDLER_Z, 2 * r) - bay


# =====================================================================================
# The covers (requirements 48, 49): the motor turret and the encoder pod, built as a pair.
# =====================================================================================
# Turret vents: the skirt stands only a reveal above the deck, so the rear carries its own way in
# as well as the way out: a row of slots at the rear wall's foot and a row under the corner's foot,
# as high as the plain rear wall goes, both over the motor's length. 420 mm2 each.
MOTOR_VENTS, VENT_H = 7, 20.0                  # slots per row, their height
VENT_FOOT = 4.0                                # lower row's feet above the skirt's
POD_VENT_DROP = 3.0                            # either cover's upper vents: their tops below the corner's foot on the rear face,
POD_REACH = V.GLAND_ALONG_RANGE[1] + hex_corner(P.ENC_GLAND_AF_MAX) + GLAND_AIR   # the pod's end wall from the encoder
                                               # body's face: GLAND_AIR behind the largest hex on the gland nearest the rear end
                                               # of the longest body, which stands past that end
POD_CBORE = P.HEAD_H["M3"] + P.CBORE_EXTRA_H   # 3.5: the pod screw's head sits flush in its lug
POD_LUG = (5.0, 6.0)                           # the lug round that screw: half-length along X (toward -X), half-height
POD_VENT_H, POD_VENTS = 10.0, 3                # their height, how many
RIM_FOOT_FLAT = 1.4                            # the front wall's foot beside the apron ends in a flat this wide: narrower, and the
                                               # rim's chamfer leaves it a corner a third of a millimetre long
BODY_AIR = 1.0                                 # the largest body sold (params.ENC_BODY_D_MAX) off the pod. Its lowest line is
                                               # 1.5 above the pod's underside, so the floor is open under it (floor_slot)
# A lip on the pod's rear face along the rear notch's outer edge. The cord crosses the reveal between the pod and the
# head's cable cover behind the notch; from the side the lip stands in front of that crossing.
NOTCH_BACK = 1.6                               # the rear notch is cut this far behind the rear face, up through the corner's
                                               # lower flank: the largest cord on its way down stands 0.55 out through the
                                               # face, and the flank's cut end keeps GLAND_AIR off it
POD_LIP = (1.6, NOTCH_BACK, 6.0, 2.0)          # its thickness (X), how far it stands off the rear face (as far as the notch
                                               # is cut, so the cord stays behind it: over half a reveal past the cable
                                               # cover's front face), how far it runs on below the notch and (short of the
                                               # corner duct's foot) above it


def rear_notch(top: float | None = None) -> tuple[float, float, float]:
    """(x of its outer edge, z0, z1) of the cord's notch through the pod's rear wall at the rim,
    open to the rim: wherever the largest cord, CORD_AIR round it, reaches into that wall inside
    the pod's length on its way down from over the hand-over and round the column's edge
    (parts/top.enc_lead_corners), so the pod slides on and off past it."""
    from .top import enc_lead_corners
    x0, x1, y0, y1, z0, z1 = encoder_cover_box(top)
    r = P.ENC_LEAD_D_MAX / 2 + CORD_AIR
    over = cord_corners()[3]
    at = enc_lead_corners(cap_foot_at_most() if top is None else top + REVEAL)
    pts = [p for p in encoder_cable_path(240) if p[0] <= over[0]] + \
        rounded([at[k] for k in ("hand", "turn", "edge", "mouth")], P.ENC_LEAD_BEND, 1.0)
    near = [p for p in pts if p[0] + r > x0 and p[1] + r > y1 - COVER_WALL and z0 < p[2] < z1]
    return max(p[0] for p in near) + r, min(p[2] for p in near) - r, max(p[2] for p in near) + r


def motor_lead_zone() -> Part:
    """Where the motor's leads hang under the turret, from the motor's underside down to the top
    of the kerb of the grommet they go through the deck in (params.LEAD_KERB), over the window
    the plinth keeps its deck slot in (params.MOTOR_LEAD_WINDOW). For the tests: nothing stands
    in it, and nothing but the covers and the brackets hides it."""
    x0, x1, y0, y1 = P.MOTOR_LEAD_WINDOW
    return box(x0, x1, y0, y1, P.DECK_Z + P.LEAD_KERB[0], P.MOTOR_Z - P.NEMA_W / 2 + TENSION)


def encoder_lead_zone() -> Part:
    """Where the encoder's cord passes from the pod to the head's cable cover: the corner between
    the column's +X face, the bracket's rear face and the pod's rear plane, over the height of the
    pod's rear notch. The cord arrives at HAND_OVER and wraps the column's rounded edge through
    here. For the tests."""
    xn, zn0, zn1 = rear_notch()
    return box(H + 0.2, xn, ARM_Y[1][1] + 0.3, COVER_REAR_Y, zn0, zn1)


def pod_lip(top: float | None = None) -> tuple[float, float, float, float, float, float]:
    """(x0, x1, y0, y1, z0, z1) of the lip on the pod's rear face, at its full height (beyond x1
    it tapers back to the face at 45 degrees, which is how it prints). It runs up into the lower
    flank of the pod's corner duct, which leaves the rear face at 45 degrees: from there up the
    cord is inside the duct. The cable cover keeps a reveal off it."""
    xn, zn0, zn1 = rear_notch(top)
    t, proud, below, above = POD_LIP
    _, _, _, _, zb, _ = encoder_cover_box(top)
    return xn, xn + t, COVER_REAR_Y, COVER_REAR_Y + proud, max(zn0 - below, zb + R_M), min(zn1 + above, pod_corner(top)["zf"] + proud)


def _vents(xc: float, n: int, y_in: float, y_out: float, z0: float, z1: float) -> Part:
    """A row of n vent slots through a rear wall, centred on xc: the plinth louvres' width and pitch."""
    xs = [xc + (k - (n - 1) / 2) * VENT_PITCH for k in range(n)]
    return sum((box(x - VENT_W / 2, x + VENT_W / 2, y_in - 1.0, y_out + 1.0, z0, z1) for x in xs), Part())


def motor_cover_box() -> tuple[float, float, float, float, float, float]:
    """(x0, x1, y0, y1, z0, z1) of the turret: the pod's reveal off the column, the pod's outer
    end and its front and rear planes, from a reveal above the deck to the bracket's top."""
    x0, x1, y0, y1, _, _ = encoder_cover_box()
    return x0, x1, y0, y1, APRON_Z0, P.MOTOR_Z + MB_HALF


def turret_corner() -> dict[str, float]:
    """The turret's rear-top corner: the pod's (pod_corner), on the turret's rear plane and roof,
    so the two covers have one section. It starts where the roof's notch round the bracket's land
    ends, behind the belt, and nothing runs in it."""
    _, _, _, y1, _, z1 = motor_cover_box()
    return _corner(P.POCKET_X1 + REVEAL, y1, z1)


def turret_vent_rows() -> tuple[tuple[float, float], tuple[float, float]]:
    """(x of the row's middle, z of its slots' feet) of the turret's two rows of vent slots, both
    in the rear wall over the motor's length: the way in at the wall's foot, and the way out
    POD_VENT_DROP under the corner's foot, where the pod has its own."""
    _, _, _, _, z0, _ = motor_cover_box()
    xm = V.MOTOR_FACE_X + P.NEMA_L / 2
    return (xm, z0 + VENT_FOOT), (xm, turret_corner()["zf"] - POD_VENT_DROP - VENT_H)


def motor_cover() -> Part:
    """The motor turret: one shell over the motor, the motor plate and the bracket's cheeks,
    from a reveal above the plinth deck to the bracket's top, as long as the pod and in its
    section: R4 along its top front edge, the pod's rear-top corner (turret_corner). Open
    underneath and toward the column: it slides on from +X, over the fitted belt, until its roof
    sits on the bracket's two shoulders. The roof's notch (open toward -X) takes the land the
    belt comes out of, a reveal all round, so the roof is one flush face there and no higher
    than the bracket's top. One M3 x 10 through the rear wall into the nut boxed in the rear cheek.

    The motor's leads leave it downward and drop through the deck inside the skirt, in the
    plinth's grommet, whose kerb stands higher than the skirt's foot and inside the walls. Air comes
    in under the skirt and by the slots at the rear wall's foot, and leaves by the slots under the
    corner's foot. Prints closed end down (-X up), as the pod does: the corner's section is
    the same all the way up, and its end toward the column closes over on 45-degree corbels."""
    up = NX
    w = COVER_WALL
    x0, x1, y0, y1, z0, z1 = motor_cover_box()
    cn = turret_corner()
    shell = _cover_shell((x0, x1, y0, y1, z0, z1), cn) + box(x0, x1, y0, y1, z0, (z0 + z1) / 2)   # the foot stays square
    shell = end_chamfers(shell, "x", x0, x1)
    part = shell - box(x0 - 10.0, x1 - w, y0 + w, y1 - w, z0 - 1.0, MB_SHOULDER_Z)
    part -= _corner_way(cn, y1, z1, cn["x0"] + w, x1 - w, capped=True)
    part -= box(x0 - 1.0, P.POCKET_X1 + REVEAL, LAND_Y[0] - REVEAL, LAND_Y[1] + REVEAL, MB_SHOULDER_Z - 1.0, z1 + 1.0)
    (xl, zl), (xh, zh) = turret_vent_rows()
    part -= _vents(xl, MOTOR_VENTS, y1 - w, y1, zl, zl + VENT_H)
    part -= _vents(xh, MOTOR_VENTS, y1 - w, y1, zh, zh + VENT_H)
    xs, zs = _cover_nut_x(P.POCKET_X1), P.MOTOR_Z
    part -= bore("y", y1 - w - 0.1, y1 + 0.1, xs, zs, P.CLR["M3"], up)
    return _with(part, [F("M3", (xs, y1, zs), NY, COVER_SCREW_L, nut_at=y1 - (MB_Y1 - COVER_NUT_SKIN))])


def pod_apron_top() -> float:
    """z of the top of the idler bracket's apron: POD_APRON_GAP under the lowest the pod's roof can be."""
    return cap_foot_at_most() - REVEAL - COVER_WALL - POD_APRON_GAP


def cap_foot_at_most() -> float:
    """The highest the head cap's foot (the column's top) can stand. assembly.layout() stacks
    the upper grip, the cell and its saddle on the carriage's top hard stop, and that stop is
    this bracket's underside meeting the carriage plate's top. The layout finds the stop by
    bisection, so the real foot is within its search step below this. The travel sweep runs
    against the drive parts, so the pod cannot ask the layout: before one exists it is built
    to this height (assembly_parts), afterwards to the layout's (fitted_parts)."""
    stop = P.IDLER_Z - IDLER_BOTTOM - P.PLATE_HALF_Z
    return stop + P.SEAT_TOP + 2 * P.JAW_H + P.JAW_CLEAR + P.BASE_T + P.CELL_PAD + P.CELL_W + P.CELL_PLATE_T


def pod_tops() -> tuple[float, float]:
    """(lowest, highest) the pod's roof can stand: a reveal under the head cap's foot, which
    assembly.layout() puts within its search step, TOP_BAND, under cap_foot_at_most()."""
    hi = cap_foot_at_most() - REVEAL
    return hi - TOP_BAND, hi


def encoder_cover_box(top: float | None = None) -> tuple[float, float, float, float, float, float]:
    """(x0, x1, y0, y1, z0, z1) of the pod: the turret's reveal off the column, the turret's
    front and rear planes, the bracket's underside, and `top` (a reveal under the head cap's
    foot; the highest it can be if None)."""
    _, zb, _, _ = _idler_z()
    top = cap_foot_at_most() - REVEAL if top is None else top
    return (H + REVEAL, V.ENC_BODY_FACE + POD_REACH + COVER_WALL, COVER_FRONT_Y, COVER_REAR_Y, zb, top)


@lru_cache(maxsize=1)
def _corner_flanks() -> tuple[float, float]:
    """(drop, reach) of the corner's two 45-degree flanks, on its inside: how far under the
    roof's underside the lower one leaves the rear wall's inner face, and how far in front of that
    face the front one leaves the roof's underside. Each is as close to the corner as the largest
    cord, GLAND_AIR round it, allows from any gland the sources ship (vitamins.GLAND_ENDS, and the
    one drawn) at any clock within ENC_CLOCK_TOL, from the gland's tip to where the cord comes
    down into the rear notch, at either end of the height the layout may give the pod's roof
    (pod_tops): the flanks move with the roof and the cord does not, so the lower flank is
    nearest the cord with the roof at its highest, the front one with it at its lowest."""
    _, _, _, y1, _, _ = encoder_cover_box()
    yin = y1 - COVER_WALL
    r = (P.ENC_LEAD_D_MAX / 2 + GLAND_AIR) * math.sqrt(2)
    x_over = cord_corners()[3][0]
    drop = reach = 0.0
    for gland in (V.GLAND, *V.GLAND_ENDS):
        for clock in (P.ENC_OUTLET_CLOCK - ENC_CLOCK_TOL, P.ENC_OUTLET_CLOCK, P.ENC_OUTLET_CLOCK + ENC_CLOCK_TOL):
            for px, py, pz in rounded(cord_corners(clock, gland), P.ENC_LEAD_BEND, 1.0):
                if px < x_over:
                    continue
                for zt in pod_tops():
                    zin = zt - COVER_WALL
                    if py + r / math.sqrt(2) > yin:
                        drop = max(drop, zin - (pz - (py - yin) - r))
                    if pz + r / math.sqrt(2) > zin:
                        reach = max(reach, yin - (py - (pz - zin) - r))
    return drop, reach


def floor_slot() -> tuple[float, float, float, float]:
    """(x0, x1, y0, y1) of the slot through the pod's floor along the encoder's lowest line. The
    largest body's lowest line stands under the floor's top face, closer to its underside than a
    wall can be thin, so the floor is cut through under it: as wide as puts the floor's two top
    inner edges BODY_AIR off that body. The pod comes off by sliding toward +X, so every bit of
    floor in that line would run into the body on the way: the slot runs the floor's whole length,
    from the cut round the bracket's block to the end wall, and splits the tongue under the
    coupler bay in two."""
    x1 = encoder_cover_box()[1] - COVER_WALL
    zb = _idler_z()[1]
    r, below = P.ENC_BODY_D_MAX / 2 + BODY_AIR, P.IDLER_Z - (zb + COVER_WALL)
    half = math.sqrt(r * r - below * below)
    return V.OUTER_WALL_X1 + REVEAL, x1, P.PULLEY_Y - half, P.PULLEY_Y + half


def _corner(x0: float, y1: float, zt: float) -> dict[str, float]:
    """A cover's rear-top corner: a duct POD_CORNER proud of the rear plane y1 and the roof zt, a
    wall thick, from x0 to the cover's outer end. 'y', 'z': its rear and top faces; 'zf': where
    its lower flank leaves the rear face; 'ya': where its front flank leaves the roof (both
    flanks at 45 degrees); 'x0': its end toward the column."""
    drop, reach = _corner_flanks()
    lean = COVER_WALL * (math.sqrt(2) - 1)                                  # a flank's outer face meets a face this much
    return {"x0": x0, "y": y1 + POD_CORNER[0], "z": zt + POD_CORNER[1],     # nearer the corner than its inner one
            "zf": zt - COVER_WALL - drop - lean, "ya": y1 - COVER_WALL - reach - lean}


def pod_corner(top: float | None = None) -> dict[str, float]:
    """The pod's rear-top corner, where the cord turns off its gland (_corner). Its open end is a
    reveal outside the head cap's skirt. Inside it is one space with the pod; between its open
    end and the pod's rim the roof and the rear wall are cut away on the same section, so the
    pod still slides off along X over the cord."""
    _, _, _, y1, _, zt = encoder_cover_box(top)
    return _corner(POD_CORNER_X0, y1, zt)


def _corner_sections(c: dict[str, float], y1: float, zt: float) -> tuple[list[tuple[float, float]], list[tuple[float, float]]]:
    """(outer, inner) YZ outlines of the corner duct c on a cover whose rear plane is y1 and whose
    roof is zt. The outer one closes on the cover's inside corner, the inner one runs on into the
    cover's own space."""
    w = COVER_WALL
    yin, zin = y1 - w, zt - w
    drop, reach = _corner_flanks()
    outer = [(yin, c["zf"] - w), (c["y"], c["zf"] + POD_CORNER[0]), (c["y"], c["z"]), (c["ya"] + POD_CORNER[1], c["z"]),
             (c["ya"] - w, zin), (yin, zin)]
    yi, zi = c["y"] - w, c["z"] - w
    inner = [(yin - 1.0, zin - drop - 1.0), (yi, zin - drop + yi - yin), (yi, zi), (yin - reach + zi - zin, zi),
             (yin - reach - 1.0, zin - 1.0)]
    return outer, inner


def _cover_shell(span: tuple[float, float, float, float, float, float], c: dict[str, float]) -> Part:
    """A cover's solid outline before it is hollowed: the box `span` with R4 on its four edges
    along X, and the corner duct c with the same R4 on its outer edge."""
    x0, x1, y0, y1, zb, zt = span
    shell = rprism(Plane.YZ.offset(x0), [(y0, zb), (y1, zb), (y1, zt), (y0, zt)], R_M, x1 - x0)
    duct, _ = _corner_sections(c, y1, zt)
    rounded_corner = rprism(Plane.YZ.offset(c["x0"]), [(y0, zb), (c["y"], zb), (c["y"], c["z"]), (y0, c["z"])], R_M,
                            x1 - c["x0"])
    return shell + (rprism(Plane.YZ.offset(c["x0"]), duct, 0.0, x1 - c["x0"]) & rounded_corner)


def _corner_cap(c: dict[str, float], y1: float, zt: float) -> float:
    """How far along x a corner duct's closed end runs: the furthest any of the duct's way is from
    both its rear and its top wall, which is how far the two 45-degree corbels have to come."""
    _, way = _corner_sections(c, y1, zt)
    return max(min(c["y"] - COVER_WALL - y, c["z"] - COVER_WALL - z) for y, z in way)


def _corner_way(c: dict[str, float], y1: float, zt: float, xa: float, xb: float, capped: bool = False) -> Part:
    """The space inside the corner duct c, from xa to xb. Capped: its end at xa is closed. In the
    cover's print (-X up) that end is a ceiling, so it closes over from the duct's rear and top
    walls on two 45-degree corbels that meet a wall thick at xa."""
    _, way = _corner_sections(c, y1, zt)
    space = rprism(Plane.YZ.offset(xa), way, 0.0, xb - xa)
    if not capped:
        return space
    yi, zi = c["y"] - COVER_WALL, c["z"] - COVER_WALL
    g = _corner_cap(c, y1, zt)
    zs, ys = [z for _, z in way], [y for y, _ in way]
    rear = rprism(Plane.XY.offset(min(zs) - 1.0), [(xa - 1.0, yi - g - 1.0), (xa + g, yi), (xa + g, yi + 1.0), (xa - 1.0, yi + 1.0)],
                  0.0, max(zs) - min(zs) + 2.0)
    top = rprism(Plane.XZ.offset(-(max(ys) + 1.0)), [(xa - 1.0, zi - g - 1.0), (xa + g, zi), (xa + g, zi + 1.0), (xa - 1.0, zi + 1.0)],
                 0.0, max(ys) - min(ys) + 2.0)
    return space - rear - top


def encoder_cover(top: float | None = None) -> Part:
    """The encoder pod: one shell over the idler bracket, the coupler, the encoder plate and the
    encoder. It starts a reveal off the column and stands in the turret's front and rear planes
    (the same wall, radii, vents and screw), from the bracket's underside to a reveal under
    the head cap. It slides on from +X.

    Five sides are closed; the bracket's apron fills the sixth, toward the column. The underside
    is cut out round the bracket's block, arms and apron, a reveal all round, so the bracket's
    own bottom face fills it: the belt and the carriage come up to the same plane as before.
    What is left of the floor is a strip along each wall and the tongue under the coupler bay,
    open along the encoder's lowest line from the bracket to the end wall (floor_slot: the
    largest body stands only 1.5 mm above the bracket's underside, and the pod slides off past it).

    A rib under the roof rests on the front arm's top and carries the pod; a lug on the rear
    wall lies on the rear arm and takes the one M3 x 10, head flush, into the nut boxed in the
    arm's end. The encoder's cord turns off its gland inside the rear-top corner, which stands
    proud of the roof and the rear plane as a duct along the pod (pod_corner), and leaves through
    the notch in the rear wall's rim, at the column (rear_notch: open to the rim, so the pod
    slides on and off past it), behind a lip that hides it from the side where it crosses to
    the cable cover. Prints closed end down (-X up): the duct's section is the same all the way
    up."""
    up = NX
    w = COVER_WALL
    z = P.IDLER_Z
    (a0, a1), (b0, b1) = ARM_Y
    x0, x1, y0, y1, zb, zt = encoder_cover_box(top)
    xo, xr = V.OUTER_WALL_X1 + REVEAL, V.ENC_BOSS_FACE + REVEAL
    cn = pod_corner(top)
    shell = end_chamfers(_cover_shell((x0, x1, y0, y1, zb, zt), cn), "x", x0, x1)
    part = shell - rprism(Plane.YZ.offset(x0 - 1.0), [(y0 + w, zb + w), (y1 - w, zb + w), (y1 - w, zt - w),
                                                      (y0 + w, zt - w)], R_S, x1 - w - (x0 - 1.0))
    part -= _corner_way(cn, y1, zt, x0 - 1.0, x1 - w)
    # between the rim and the duct's open end that cut leaves the roof's edge at 45 degrees, a fin in the print: it is
    # cut back square
    _, reach = _corner_flanks()
    part -= box(x0 - 1.0, cn["x0"], y1 - w - reach, y1 - reach + 0.1, zt - w, zt + 0.1)
    # the underside: the bracket's footprint, a reveal larger
    floor = (zb - 1.0, zb + w + 0.1)
    part -= box(x0 - 1.0, xo, a0 - REVEAL, b1 + REVEAL, *floor)
    part -= box(x0 - 1.0, xr, a0 - REVEAL, a1 + REVEAL, *floor)
    part -= box(x0 - 1.0, xr, b0 - REVEAL, b1 + REVEAL, *floor)
    sx0, sx1, sy0, sy1 = floor_slot()
    part -= box(sx0 - 1.0, sx1, sy0, sy1, *floor)
    xa = H + COVER_WALL                                                    # the bracket's apron fills the rim
    part -= box(x0 - 1.0, xa + REVEAL, y0 + w, a0, floor[0], floor[1] + R_S)
    # that cut meets the round of the pod's bottom front edge a third of a millimetre up, and would leave the front
    # wall's foot a knife edge along the round: the foot ends in a flat RIM_FOOT_FLAT wide instead
    ya = y0 + w - RIM_FOOT_FLAT
    part -= box(x0 - 1.0, xa + REVEAL, ya, y0 + w + 0.1, floor[0], zb + R_M - math.sqrt(R_M ** 2 - (y0 + R_M - ya) ** 2))
    # the rib that carries it: under the roof, down to the front arm's top
    ry = (a0 + a1) / 2
    part += box(xa + COVER_FIT, x1 - w + 0.1, ry - w / 2, ry + w / 2, z + IDLER_BLOCK_TOP, zt - w + 0.1)
    # the lug on the rear arm: its inner end leans back into the rear wall at 45 degrees (it prints)
    xs = _cover_nut_x(V.ENC_BOSS_FACE)
    yl, lx, lz = b1 + COVER_FIT, POD_LUG[0], POD_LUG[1]
    d = (y1 - w) - yl
    part += rprism(Plane.XY.offset(z - lz), [(xs - lx, yl), (xr + 1.0, yl), (xr + 1.0 + d, y1 - w), (xr + 1.0 + d, y1),
                                             (xs - lx, y1)], 0.0, 2 * lz)
    xn, zn0, zn1 = rear_notch(top)
    back = y1 + NOTCH_BACK
    part -= box(x0 - 1.0, xn, y1 - w - 0.1, back, zn0, zn1)
    # the notch runs up through the duct's lower flank and would leave it a 45-degree edge too: that end of the flank
    # is cut square to the flank
    za = cn["zf"] - w + back - (y1 - w)                                    # where the flank's outer face meets the notch's back
    assert zn0 < za and za + w * math.sqrt(2) < zn1
    part -= rprism(Plane.YZ.offset(x0 - 1.0), [(back - 0.1, za - 0.1), (back + w / math.sqrt(2), za + w / math.sqrt(2)),
                                               (back - 0.1, za + w * math.sqrt(2) + 0.1)], 0.0, xn - (x0 - 1.0))
    lx0, lx1, ly0, ly1, lz0, lz1 = pod_lip(top)
    part += rprism(Plane.XY.offset(lz0), [(lx0, ly0 - 0.5), (lx0, ly1), (lx1, ly1), (lx1 + ly1 - ly0, ly0), (lx1 + ly1 - ly0, ly0 - 0.5)],
                   0.0, lz1 - lz0)
    vz1 = cn["zf"] - POD_VENT_DROP                                         # under the corner duct's foot
    part -= _vents(V.ENC_BODY_FACE + P.ENC_L / 2, POD_VENTS, y1 - w, y1, vz1 - POD_VENT_H, vz1)
    part -= bore("y", yl - 0.1, y1 + 0.1, xs, z, P.CLR["M3"], up)
    part -= bore("y", y1 - POD_CBORE, y1 + 0.1, xs, z, P.HEAD_D["M3"] + P.CBORE_EXTRA_D, up)
    return _with(part, [F("M3", (xs, y1 - POD_CBORE, z), NY, COVER_SCREW_L,
                          nut_at=(y1 - POD_CBORE) - (b1 - COVER_NUT_SKIN))])


def harness_anchors(L=None) -> dict[str, tuple[tuple[float, float, float], tuple[int, int, int], str]]:
    """{station: (position, the cable's direction there, kind)}: the tie windows on the motor
    lead arm and on the encoder plate's finger (the cord's, by its gland, at the web past the
    finger's window), each a web the tie goes round, and where this module hands the cord over (encoder_hand_over). None depends on
    the layout."""
    ya, zlo, _, _, xt = _arm_span()
    free = P.TIE_BRIDGE[0]
    tx, _, tz = cord_tie()
    return {
        "MOTOR-ARM": ((xt - free, ya + ARM_BEAM[0] / 2, zlo + TIE_WEB / 2), X, "tie saddle"),
        "ENC-FINGER": ((tx, finger_face() - FINGER_T / 2, tz), Z, "tie saddle"),
        "ENC-EXIT": (encoder_hand_over()[0], X, "hand-over"),
    }


# --- this module's contribution to the machine --------------------------------------
PRINT_UP = {"motor_bracket": X, "motor_plate": NX, "idler_bracket": Z, "idler_guard": NZ, "encoder_plate": X,
            "encoder_ring": X, "motor_cover": NX, "encoder_cover": NX, "motor_lead_arm": Y}
QTY = {}
KIND = {"rail": "steel", "motor": "dark", "encoder": "dark", "coupler": "alu", "drive_pulley": "brass",
        "idler_pulley": "brass", "idler_shaft": "steel", "bearings": "steel", "idler_guard": "printed", "encoder_ring": "printed",
        "motor_cover": "printed", "encoder_cover": "printed", "motor_lead_arm": "printed"}


def assembly_parts(L=None) -> dict[str, Part]:
    """The drive end parts. The travel sweep runs against them, so they are built before the
    layout exists (L None): the pod then stands to cap_foot_at_most() less a reveal."""
    return {
        "rail": V.rail(), "motor_bracket": motor_bracket(), "motor_plate": motor_plate(),
        "idler_bracket": idler_bracket(), "idler_guard": idler_guard(), "encoder_plate": encoder_plate(),
        "encoder_ring": encoder_ring(), "motor": V.motor(), "drive_pulley": V.pulley(P.MOTOR_Z, +1), "idler_pulley": V.pulley(P.IDLER_Z, +1),
        "idler_shaft": V.idler_shaft(), "bearings": V.bearings(), "coupler": V.coupler(), "encoder": V.encoder(),
        "motor_lead_arm": motor_lead_arm(), "motor_cover": motor_cover(),
        "encoder_cover": encoder_cover(None if L is None else L.column_h - REVEAL),
    }


def fitted_parts(L) -> dict[str, Part]:
    """The drive parts whose size follows the layout: the pod, a reveal under the head cap."""
    return {"encoder_cover": encoder_cover(L.column_h - REVEAL)}


def print_parts(L) -> dict[str, Part]:
    """Every printed drive part where it sits, the covers sized for layout L."""
    return {"motor_bracket": motor_bracket(), "motor_plate": motor_plate(), "idler_bracket": idler_bracket(),
            "idler_guard": idler_guard(), "encoder_plate": encoder_plate(), "encoder_ring": encoder_ring(),
            "motor_cover": motor_cover(),
            "motor_lead_arm": motor_lead_arm()} | fitted_parts(L)
