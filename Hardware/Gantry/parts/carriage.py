"""The carriage plate (with the lower grip, belt ear and endstop fin) and the belt clamp."""

import math

from build123d import Box, Part, Plane, Polygon, Pos, loft

from geom import _hex, bore, box, hex_y, rprism
from hardware import Fastener as F
import params as P
import vitamins as V
from .common import NY, Y, Z, _with
from .grip import (BACK0, C_EDGE, C_FOOT, FOOT_Z, FX1, GW, R_S, _grip_fasteners, _placed_fasteners, chamfered,
                   frame_features, place_lower, xz_prism)

EAR_FACE_Y = P.BELT_FRONT_Y - P.BELT_T / 2       # the belt's smooth back rests here
CLAMP_Y0 = P.BELT_FRONT_Y + P.BELT_T / 2         # tooth tips
CLAMP_Y1 = CLAMP_Y0 + P.CLAMP_T                  # the clamp's rear face
CB_D = P.HEAD_D["M3"] + 0.6                      # an M3 head's counterbore
# Four clamp screws, a pair across each belt end at the middle of its clamped length: the
# clamp's ridges stand in the belt's teeth, so a belt end can only slip by lifting the clamp,
# and its pair holds the clamp down with more than five times the motor's stall force (the
# strip between the two belt ends holds no belt and needs no screw). They go in from the
# operator's side, like the guide block's four beside them: heads down counterbores in the
# plate's front face, nuts in traps in the clamp's rear face, so no nut and no thread shows
# from the front. The counterbores keep CLAMP_CB_WALL to the ear's two side faces, which puts
# the shanks 1.25 mm off the belt's edges. The ear's rear face is square to those side faces
# right across, the clamp's own outline: each shank leaves the ear through that flat face with
# EAR_BORE_WALL of it to the side, where a corner cut across a hole would leave a knife edge
# along the hole. M3 x 16, a stock length every M3 kit carries: its
# head bears on 8.6 mm of ear in front of the belt, its nut lies CLAMP_NUT_SINK under the
# clamp's rear face and its tip stands CLAMP_THREAD_PAST beyond the nut, 5.3 mm short of the
# back strand.
# The traps open backward, toward the back strand, where no finger holds a nut while its screw
# pushes on it: so each nut is a light press in its trap (CLAMP_NUT_PRESS over the nut across
# flats, and a printed hexagon comes out a little under), led in by a C_FOOT chamfer round the
# mouth, and stays there on the bench. The clamp prints on its rear face, so each trap's seat is
# a ceiling: CLAMP_NUT_SKIN is left across the screw's hole there, a bridge from flat to flat
# that the screw pierces, and no loop of the hole is laid in air.
CLAMP_CB_WALL = 1.2
CLAMP_SCREW_DX = (P.EAR_X1 - P.EAR_X0) / 2 - CLAMP_CB_WALL - CB_D / 2          # 5.75 from the belt's centre
CLAMP_SCREW_DZ = (P.CLAMP_GAP_Z + P.PLATE_HALF_Z) / 2                          # 18 from the carriage's centre
CLAMP_SCREWS = [(P.BELT_X + sx * CLAMP_SCREW_DX, sz * CLAMP_SCREW_DZ) for sx in (-1, 1) for sz in (-1, 1)]
CLAMP_SCREW_L = 16.0
CLAMP_NUT_SINK = 0.2
CLAMP_NUT_PRESS = 0.1
CLAMP_NUT_SKIN = 0.2
CLAMP_THREAD_PAST = 1.2
CLAMP_NUT_Y0 = CLAMP_Y1 - CLAMP_NUT_SINK - P.NUT_H["M3"]      # the nut's seat: the floor of its trap
CLAMP_TIP_Y = CLAMP_Y1 - CLAMP_NUT_SINK + CLAMP_THREAD_PAST
CLAMP_HEAD_Y = CLAMP_TIP_Y - CLAMP_SCREW_L                    # the head's bearing face
BACK_STRAND_Y = P.BELT_BACK_Y - P.BELT_T / 2                  # the back strand's near face
EAR_BORE_WALL = (P.EAR_X1 - P.EAR_X0) / 2 - CLAMP_SCREW_DX - P.CLR["M3"] / 2 - R_S   # flat face beside a shank, to the corner's round
assert (P.EAR_X0 + P.EAR_X1) / 2 == P.BELT_X, "the ear is centred on the belt"
assert EAR_BORE_WALL >= 0.8, "a clamp screw's hole must leave the ear's rear face two lines inside its rounded corner"
assert BACK_STRAND_Y - CLAMP_TIP_Y >= 1.5, "the clamp screws' tips must clear the back strand"
assert EAR_FACE_Y - CLAMP_HEAD_Y >= 5.0, "the clamp screws' heads need 5 mm of ear in front of the belt"

# =====================================================================================
# Carriage: plate, belt ear, endstop fin, seat and the lower grip, all one print.
# =====================================================================================
SEAT_Y1 = P.LOAD_Y - P.FIXED_W / 2              # the seat ends flush with the grip


# The fin's ramps run on, in their own planes, through the plate's two -X corners, so each is
# one face down to the bed and up to the plate's top. Behind the plate the fin stands on the bed
# by itself: its root lies FIN_FOOT past the ramp's end, which is the width of that footing.
FIN_FOOT = 0.8
FIN_RAMP_X = P.FIN_X0 + P.FIN_RAMP              # where a ramp meets the plate's end face
FIN_ROOT_X = FIN_RAMP_X + FIN_FOOT              # the fin's root, inside the plate
assert P.PLATE_X0 < FIN_RAMP_X < FIN_ROOT_X <= P.PLATE_X0 + 2.0, "the fin's ramps end in the plate's corners, on its root"


def _fin(cz: float) -> Part:
    """Fin on -X with a 45-degree lead-in FIN_RAMP long on each end: it pushes the switch
    rollers aside and they ride along its flank, so the carriage can overrun them."""
    z0, z1 = cz - P.FIN_HALF_Z, cz + P.FIN_HALF_Z
    r = P.FIN_RAMP
    side = [(P.FIN_X0, z0 + r), (FIN_RAMP_X, z0), (FIN_ROOT_X, z0), (FIN_ROOT_X, z1), (FIN_RAMP_X, z1), (P.FIN_X0, z1 - r)]
    return rprism(Plane.XZ.offset(-(P.FRONT - 1.0)), side, 0.0, (P.FRONT - 1.0) - P.PLATE_Y0)


# Seat + lower grip, one XZ outline in grip-local coordinates (x from the sample plane, z
# from the seat top). A web between the MGN screw columns (x = +-10) rises from the plate's
# foot; 45-degree shoulders start at z = cz + SHOULDER_Z and keep every MGN driver path
# clear by MGN_DRIVER_R = 7 / sqrt 2 = 4.95 mm (a shaft up to 9.9 mm). The +X shoulder meets the fixed
# jaw's outer face; the -X shoulder runs on, one line, up the back wall's foot to FOOT_Z.
# Behind the grip the -X shoulder would run out into the seat's top in a knife edge: it stops
# instead under the line where the fin's top ramp meets the plate's top, and the seat's edge
# there is an upright face SEAT_EDGE high.
SEAT_WEB = 3.0                                  # web half-width
SHOULDER_Z = 10.0                               # above carriage centre, at x = +-SEAT_WEB
_ZS = SHOULDER_Z - P.SEAT_TOP                   # in grip-local z
_ZBED = -P.SEAT_TOP - P.PLATE_HALF_Z
_SEAT_X0 = FIN_RAMP_X - P.LOAD_X                # the seat's -X edge, grip-local
SEAT_EDGE = -(_ZS - SEAT_WEB - _SEAT_X0)        # its height: from the shoulder to the seat's top
assert P.SEAT_TOP == P.PLATE_HALF_Z and SEAT_EDGE >= 0.8, "the seat's -X edge is a wall four layers high or more"
assert _ZS + (-SEAT_WEB - BACK0) == FOOT_Z, "the -X shoulder must meet the back wall's foot exactly"
assert _ZS + FX1 - SEAT_WEB <= 0.0, "the +X shoulder must meet the fixed jaw below the seat top"
MGN_DRIVER_R = (SHOULDER_Z - P.CAR_HOLE_C / 2 + P.CAR_HOLE_B / 2 - SEAT_WEB) / math.sqrt(2)
# The pull comes in on the load line and the seat's moment grows from there to the plate, so
# the keel under the grip carries nothing: a 45-degree rake takes it off, from the grip's front
# face at KEEL_FRONT_Z (grip-local) back and down to the bed. The carriage's weight is what
# the unpowered motor has to hold. The rake stops where it does for the print's sake: the
# plate stands on the bed on what is left of the keel's foot, and its centre of mass has to
# stay behind that foot's front end (KEEL_STAND, test_grips).
KEEL_FRONT_Z = -2 * P.BASE_T                    # the front edge keeps twice the floor under the jaws
KEEL_STAND = 5.0                                # centre of mass behind the foot's front end, at least


def _grip_block() -> list[tuple[float, float]]:
    """Seat and frame, up to the jaw tops (y over the grip's width)."""
    pts = [(-SEAT_WEB, _ZBED), (SEAT_WEB, _ZBED), (SEAT_WEB, _ZS), (FX1, _ZS + FX1 - SEAT_WEB), (FX1, P.JAW_H),
           (BACK0, P.JAW_H), (BACK0, FOOT_Z), (-SEAT_WEB, _ZS)]
    return chamfered(pts, {0: C_FOOT, 1: C_FOOT, 4: C_EDGE, 5: C_EDGE})


def _seat_only() -> list[tuple[float, float]]:
    """The same outline cut at the seat top (y from the grip back to the plate)."""
    pts = [(-SEAT_WEB, _ZBED), (SEAT_WEB, _ZBED), (SEAT_WEB, _ZS), (FX1, _ZS + FX1 - SEAT_WEB), (FX1, 0.0),
           (_SEAT_X0, 0.0), (_SEAT_X0, -SEAT_EDGE), (-SEAT_WEB, _ZS)]
    return chamfered(pts, {0: C_FOOT, 1: C_FOOT, 4: C_EDGE})


def _keel_rake() -> Part:
    """What the rake takes off the keel: all that lies under a 45-degree plane through the
    grip's front face at KEEL_FRONT_Z, falling toward the plate until it meets the bed."""
    run = KEEL_FRONT_Z - _ZBED                                  # front face -> where the rake meets the bed
    pts = [(-GW - 1.0, KEEL_FRONT_Z + 1.0), (-GW - 1.0, _ZBED - 1.0), (-GW + run + 1.0, _ZBED - 1.0)]
    return rprism(Plane.YZ.offset(BACK0 - 1.0), pts, 0.0, FX1 - BACK0 + 2.0)


# Where the rake meets a shoulder the two 45-degree faces would meet in a hip, an edge that
# leans 54.7 degrees with a square corner at every layer, which stands out furthest and curls.
# A third 45-degree face takes each hip off: it starts at the hip's foot and is turned
# HIP_TURN from the shoulder's heading toward the rake's, so every layer there has two blunt
# corners instead, and it runs out on the grip's front face under the seat's top, clear of the
# back wall's foot.
HIP_TURN = 60.0
_HIP_Y = -GW + KEEL_FRONT_Z - _ZS                           # the hip's foot: where the rake crosses the shoulders' start
assert (KEEL_FRONT_Z - _ZS) / math.tan(math.radians(HIP_TURN / 2)) <= -_ZS - 2.0, "the hip faces must end under the seat's top"


def _hip_faces() -> Part:
    """What the two hip faces take off, one each side of the web."""
    a, far = math.radians(HIP_TURN), 60.0
    out = None
    for s in (-1, 1):
        normal = (s * math.cos(a), -math.sin(a), -1.0)
        beyond = Plane(origin=(s * SEAT_WEB, _HIP_Y, _ZS), z_dir=normal) * Pos(0, 0, far / 2) * Box(2 * far, 2 * far, far)
        cut = beyond & box(s * SEAT_WEB, s * far, -GW - 1.0, _HIP_Y, _ZS, 1.0)
        out = cut if out is None else out + cut
    return out


# The seat bends about X between the grip and the plate: its keel and its top carry that, and
# each shoulder's middle, between the web and the seat's side faces, carries almost nothing.
# Between the grip and the plate that middle is taken out; the carriage's weight is what the
# unpowered motor has to hold. SEAT_LIGHT_WALL (the print's four perimeters) is kept to the web,
# to the grip and to the plate.
# - The -X shoulder runs out into the seat's top and would leave only a sliver of rim outside
#   an opening: it is cut away whole, a notch open to the side.
# - The +X shoulder keeps a rail of that wall along the seat's +X face, and under the rail as
#   much of the shoulder, square to its 45-degree face: a pocket open at the seat's top, whose
#   floor is that face moved up. So the rail stands on the layer below all along, where a
#   window through the shoulder would start it on a line in mid-air.
SEAT_LIGHT_WALL = 1.8
SEAT_LIGHT_Y = (GW + SEAT_LIGHT_WALL, P.PLATE_Y0 - P.LOAD_Y - SEAT_LIGHT_WALL)         # grip-local
SEAT_NOTCH_X = -SEAT_WEB - SEAT_LIGHT_WALL                                             # the notch: all of the seat beyond this
SEAT_POCKET_X = (SEAT_WEB + SEAT_LIGHT_WALL, FX1 - SEAT_LIGHT_WALL)


def pocket_floor(x: float) -> float:
    """The +X pocket's floor (grip-local z) at local x."""
    return _ZS + x - SEAT_WEB + SEAT_LIGHT_WALL * math.sqrt(2)


def _seat_lightening() -> Part:
    y0, y1 = SEAT_LIGHT_Y
    x0, x1 = SEAT_POCKET_X
    notch = box(_SEAT_X0 - 1.0, SEAT_NOTCH_X, y0, y1, _ZBED - 1.0, 1.0)
    pocket = xz_prism([(x0, pocket_floor(x0)), (x1, pocket_floor(x1)), (x1, 1.0), (x0, 1.0)], y0, y1)
    return notch + pocket


def seat_and_grip_local() -> Part:
    """The seat cantilevered forward from the plate and the lower grip's frame on it, in
    grip-local coordinates: one outline, so no seam, groove or ledge where they meet."""
    y_plate = P.PLATE_Y0 - P.LOAD_Y + 0.5                       # 0.5 into the plate
    block = (xz_prism(_grip_block(), -GW, GW) + xz_prism(_seat_only(), -GW, y_plate) - _keel_rake() - _hip_faces()
             - _seat_lightening())
    return frame_features(block, Z)


# The plate's X datum on the guide block (requirement 38): a lip down the block's -X side
# face. The four M3 alone leave the plate 0.2 mm of play in their 3.4 holes, and that play at
# one screw against another turns the plate about the rail's normal: 0.6 mm at the lower jaw,
# more than the saddle's adjustment takes up. Push the plate toward +X until the lip meets
# the block, then tighten. The lip's bed corner is chamfered, so the first layers' spread
# never stands between it and the block. The lip bears only over LIP_LAND at the block's
# middle, inside the 32.4 mm of an MGN12H's steel body; past that it stands LIP_RELIEF back,
# so the plastic end caps and seals (which locate nothing) can never be what it meets.
LIP_T, LIP_D = 3.0, 4.0                         # thickness (X), depth down the block's side (Y)
LIP_X = P.RAIL_X - P.CAR_W / 2                  # its face: the block's -X side
LIP_LAND, LIP_RELIEF = 30.0, 0.3


def _guide_lip(cz: float) -> Part:
    z0, z1 = cz - P.PLATE_HALF_Z, cz + P.PLATE_HALF_Z
    a, b, r = cz - LIP_LAND / 2, cz + LIP_LAND / 2, LIP_RELIEF
    pts = [(LIP_X - LIP_T, z0), (LIP_X - r, z0), (LIP_X - r, a - r), (LIP_X, a), (LIP_X, b), (LIP_X - r, b + r),
           (LIP_X - r, z1), (LIP_X - LIP_T, z1)]
    return xz_prism(chamfered(pts, {1: C_FOOT}), P.CAR_TOP_Y - 0.5, P.CAR_TOP_Y + LIP_D)


# The belt pulls up on the ear, the sample down on the seat, and the plate between the guide
# block's side and the ear carries that across as a beam the plate's whole height deep. Its
# middle is that beam's neutral axis and carries nothing: a window there leaves a rail above
# and below, which take the shear. The carriage's weight is what the unpowered motor has to
# hold. The window's ends are 45-degree points, so it prints without a bridge.
WINDOW_WALL = 1.5                               # plate left beside the window: to the guide block's side, to the ear
WINDOW_RAIL = 10.0                              # ...and above and below it, to the plate's ends
WINDOW_X = (P.RAIL_X + P.CAR_W / 2 + WINDOW_WALL, P.EAR_X0 - WINDOW_WALL)
assert WINDOW_X[0] >= P.LOAD_X + FX1, "the window stays off the grip seat's foot on the plate"


def _window(cz: float) -> Part:
    """The lightening window through the plate, between the guide block and the belt ear."""
    x0, x1 = WINDOW_X
    xm, h = (x0 + x1) / 2, (x1 - x0) / 2
    z0, z1 = cz - P.PLATE_HALF_Z + WINDOW_RAIL, cz + P.PLATE_HALF_Z - WINDOW_RAIL
    pts = [(x0, z0 + h), (xm, z0), (x1, z0 + h), (x1, z1 - h), (xm, z1), (x0, z1 - h)]
    return xz_prism(pts, P.PLATE_Y0 - 0.1, P.CAR_TOP_Y + 0.1)


def carriage_plate(cz: float) -> Part:
    """Screws to the MGN12H. One print: the plate, the belt ear (+X), the endstop fin (-X),
    a lip that locates it on the guide block's side, and a seat cantilevered forward (lightened
    through its shoulders) that carries the lower grip's fixed jaw and back wall. Prints
    standing on its bottom face.
    The ear covers the plate's +X end; its -X corners are cut in the planes of the fin's ramps."""
    up = Z
    z0, z1 = cz - P.PLATE_HALF_Z, cz + P.PLATE_HALF_Z
    d = FIN_RAMP_X - P.PLATE_X0
    plate = xz_prism([(P.PLATE_X0, z0 + d), (FIN_RAMP_X, z0), (P.PLATE_X1, z0), (P.PLATE_X1, z1), (FIN_RAMP_X, z1),
                      (P.PLATE_X0, z1 - d)], P.PLATE_Y0, P.CAR_TOP_Y) - _window(cz)
    ear = rprism(Plane.XY.offset(z0), [(P.EAR_X0, P.PLATE_Y0), (P.EAR_X1, P.PLATE_Y0), (P.EAR_X1, EAR_FACE_Y),
                                       (P.EAR_X0, EAR_FACE_Y)], R_S, 2 * P.PLATE_HALF_Z)
    part = plate + ear + _fin(cz) + _guide_lip(cz) + place_lower(cz) * seat_and_grip_local()

    fs = []
    for sx in (-1, 1):
        for sz in (-1, 1):
            x, z = P.RAIL_X + sx * P.CAR_HOLE_B / 2, cz + sz * P.CAR_HOLE_C / 2
            part -= bore("y", P.PLATE_Y0 - 0.1, P.CAR_TOP_Y + 0.1, x, z, P.CLR["M3"], up)
            part -= bore("y", P.PLATE_Y0 - 0.1, P.PLATE_Y0 + P.HEAD_H["M3"] + 0.3, x, z, CB_D, up)
            fs.append(F("M3", (x, P.PLATE_Y0 + P.HEAD_H["M3"] + 0.3, z), Y, 8.0))
    for x, dz in CLAMP_SCREWS:
        part -= bore("y", P.PLATE_Y0 - 0.1, EAR_FACE_Y + 0.1, x, cz + dz, P.CLR["M3"], up)
        part -= bore("y", P.PLATE_Y0 - 0.1, CLAMP_HEAD_Y, x, cz + dz, CB_D, up)
        fs.append(F("M3", (x, CLAMP_HEAD_Y, cz + dz), Y, CLAMP_SCREW_L, nut_at=CLAMP_NUT_Y0 - CLAMP_HEAD_Y))
    fs += _placed_fasteners(place_lower(cz), _grip_fasteners(1.0))
    return _with(part, fs)


def _clamp_trap(x: float, z: float) -> Part:
    """One clamp nut's trap, from the clamp's rear face in to the nut's seat, with its lead-in."""
    af, c = P.NUT_AF["M3"] + CLAMP_NUT_PRESS, C_FOOT
    mouth, throat = (Pos(x, 0, z) * (Plane.XZ.offset(-y) * Polygon(*_hex(a), align=None))
                     for a, y in ((af + 2 * c, CLAMP_Y1), (af, CLAMP_Y1 - c)))
    return hex_y(CLAMP_NUT_Y0, CLAMP_Y1, x, z, af) + loft([mouth, throat]) + hex_y(CLAMP_Y1, CLAMP_Y1 + 0.1, x, z, af + 2 * c)


def belt_clamp(cz: float) -> Part:
    """Presses both belt ends onto the ear; its ridges sit in the belt's tooth gaps. The
    clamp screws' nuts are pressed into traps in its rear face."""
    y0, y1 = CLAMP_Y0, CLAMP_Y1
    z0, z1 = cz - P.PLATE_HALF_Z, cz + P.PLATE_HALF_Z
    part = rprism(Plane.XZ.offset(-y1), [(P.EAR_X0, z0), (P.EAR_X1, z0), (P.EAR_X1, z1), (P.EAR_X0, z1)], 4.0,
                  P.CLAMP_T)
    tooth = P.BELT_T - P.BELT_BODY_T
    for sign in (-1, 1):
        z = P.CLAMP_GAP_Z + 1.0
        while z + 1.0 <= P.PLATE_HALF_Z - 3.0:
            zz = cz + sign * z
            part += box(P.BELT_X - P.BELT_W / 2, P.BELT_X + P.BELT_W / 2, y0 - tooth, y0, zz - 0.5, zz + 0.5)
            z += P.GT2_PITCH
    for x, dz in CLAMP_SCREWS:
        part -= bore("y", y0 - 1.0, CLAMP_NUT_Y0 - CLAMP_NUT_SKIN, x, cz + dz, P.CLR["M3"])
        part -= _clamp_trap(x, cz + dz)
    return part


# --- this module's contribution to the machine --------------------------------------
PRINT_UP = {"carriage_plate": Z, "belt_clamp": NY}
QTY = {}
KIND = {"mgn_carriage": "steel", "carriage_plate": "printed", "belt_clamp": "printed"}


def moving_parts_at_zero() -> dict[str, Part]:
    """The carriage and everything on it, built at carriage centre z = 0 (moved, not rebuilt)."""
    from .grip import GRIP_OPEN, grip_moving, guide_pins_local, rod_washers_local
    g = grip_moving(place_lower(0.0), GRIP_OPEN)
    return {"mgn_carriage": V.mgn_carriage(0.0), "carriage_plate": carriage_plate(0.0), "belt_clamp": belt_clamp(0.0),
            "lower_jaw": g["jaw"], "lower_knob": g["knob"],
            "lower_washers": place_lower(0.0) * rod_washers_local(), "lower_pins": place_lower(0.0) * guide_pins_local()}


def print_parts(L) -> dict[str, Part]:
    """The carriage plate and the belt clamp, built at mid-travel."""
    cz = (L.soft_lo + L.soft_hi) / 2
    return {"carriage_plate": carriage_plate(cz), "belt_clamp": belt_clamp(cz)}
