"""The grips: a fixed jaw and back wall (one frame) tied by two steel screws, a loose jaw on
two hardened guide pins, a knob. The lower grip's frame is printed with the carriage
plate (one outline with its seat, see carriage.py); the upper grip has its own floor, sits
on the load cell's free end between two shoulders and a stop, and is clamped to it by two
M4 through that floor, inside the channel. The alignment gauge that sets the two grips on
one line is here too."""

import math

from build123d import Line, Location, Part, Plane, Polygon, Polyline, ThreePointArc, extrude, make_face

from geom import bore, box, cyl_x, hex_corner, hex_x, rprism
from hardware import Fastener as F
import params as P
import vitamins as V
from .common import NZ, TRAP, X, Z, _with

C_FOOT = P.C_FOOT                            # design language: 45-degree chamfer on bed edges
C_EDGE = P.C_EDGE                            # ...and on visible horizontal edges
R_S = P.R_S                                  # fillet on edges vertical in print


# =====================================================================================
# Grip. Built in its own frame: the sample plane is x = 0, the load line y = 0, the jaws
# run z = 0..JAW_H on a floor below z = 0. A fixed jaw (+X), a back wall (-X) holding the
# knob's nut, two tie screws and two guide pins, and between them a loose jaw that slides on
# the pins.
# =====================================================================================
FX0 = P.SERRATION_H                          # fixed jaw face
FX1 = FX0 + P.FIXED_T
MX1 = -P.SERRATION_H                         # moving jaw face, closed
MX0 = MX1 - P.MOVE_T
BACK1 = MX0 - P.JAW_TRAVEL                   # back wall, inner face
BACK0 = BACK1 - P.BACK_T
ZM = P.JAW_H / 2                             # knob screw and tie screws
GW = P.FIXED_W / 2
TEETH_HALF = P.SAMPLE_W_MAX / 2 + 0.5        # teeth only across the sample, inside the ties and pins

# Two tie screws close the clamp loop in steel. The knob bolt pushes the back wall and the
# fixed jaw apart; without ties that reaction runs round the printed U in bending, through
# the lower grip's neck over the carriage's 45-degree foot (across the layers) and the upper
# grip's floor. Two M3 x 45 (fully threaded: any ISO 4762 M3 x 45 fits) run from the back
# wall's outer face (head) through the loose jaw, clear, into a nut in a trap in the fixed
# jaw's outer face, so the loop closes in steel.
# A voxel FE of both built solids (tools/clamp_loop.py: 1 mm, PETG 2 GPa, the ties as
# springs) at 400 N of clamp force gives the share the ties take and the bending left in the
# printed U; loadtrain.py holds the numbers. What still works in print is each back wall
# where it spans the 13 mm from the knob nut to a tie, in its layers, peaking beside the
# bolt's bore.
# A washer (ISO 7089 M3, 7 x 0.5) sits under each head and each nut: 6.8 MPa on the print at
# 200 N a tie, against 18 under a bare head's 5.07 face and 27 under a bare nut's 4.6. The
# nut's washer slides into a slit from the grip's side face, across the trap's floor, and
# keeps TIE_SEAT_X - FX0 of fixed jaw in front of it. The tip ends TIE_TIP_IN under the
# fixed jaw's outer face and the nut TIE_NUT_SINK under it; the nut seats TIE_THREAD_PAST
# short of the tip. Snug them only (and threadlock the nuts, which carry no preload):
# nothing but the U holds the walls apart (it gives 1.1 to 1.4 um/N), so torque bends it shut.
# Head and nut both show from the sides: ties, nuts and the washers under the heads are
# black-oxide.
TIE_D = 3.0                                  # the ties' nominal diameter
TIE_L = 45.0
TIE_WASHER_D, TIE_WASHER_T = 7.0, 0.5
TIE_SLIT = TIE_WASHER_T + 0.4                # the nut-side washer's slit, along X
TIE_SLIT_CLEAR = 0.3                         # ...and its room over and under the washer: its ceiling is then laid one
                                             # layer after the nut trap's roof beside it, each as its own bridge
TIE_HEAD_X = BACK0 - TIE_WASHER_T            # the head's bearing face, on its washer
TIE_THREAD_PAST = 1.0                        # thread beyond the nut (two pitches)
TIE_NUT_X0 = TIE_HEAD_X + TIE_L - TIE_THREAD_PAST - P.NUT_H["M3"]   # the nut's bearing face, on its washer
TIE_SEAT_X = TIE_NUT_X0 - TIE_SLIT           # the wall that washer bears on
TIE_TIP_IN = FX1 - (TIE_HEAD_X + TIE_L)      # 1.0: the tip stays inside the trap
TIE_NUT_SINK = FX1 - (TIE_NUT_X0 + P.NUT_H["M3"])   # 2.0: the nut lies wholly under the fixed jaw's outer face
TIE_JAW_CLEAR = 4.0                          # the loose jaw's hole round each tie: it never touches them
assert TIE_TIP_IN >= 1.0 and TIE_SEAT_X - FX0 >= 8.0, "the nut's washer needs 8 mm of fixed jaw in front of it"

# The loose jaw rides two hardened dowel pins (GUIDE_PIN), one GUIDE_PIN_DZ over each tie,
# toward the jaw tips. Each is pressed into a GUIDE_PRESS_D bore through the back wall (a
# printed hole comes out a little under size: that is the press) and its far end sits in a
# GUIDE_SOCKET_D socket GUIDE_SOCKET deep in the fixed jaw's channel face, on the socket's
# floor: so it stands GUIDE_SINK under the back wall's outer face. Press it in from outside
# through the back wall and the loose jaw until it bottoms; to take it out, drive it back from
# the fixed jaw's outer face through the GUIDE_OUT_D hole behind the socket. The pins locate
# the jaw only: the ties carry the clamp. They show across the channel, so they are the
# black-oxide grade of the dowel (requirement 50: every fastener that shows is black).
# The jaw's bore is GUIDE_FIT over the pin at +PIN_Y and, at -PIN_Y, a slot of the same
# height GUIDE_SLOT longer across: the bore sets the jaw, the slot only stops it turning about
# the bolt, so the pins' spacing can be out by +-GUIDE_SLOT / 2 without binding. Both lie on
# their side in print and are over 3 mm, so the last of each round, where it would lean past
# 45 degrees, is two 45-degree flanks up to a flat level with the round's crown (_pin_way): no
# higher, because the slot's height is what stops the jaw turning, and a teardrop's point over
# the slot would let the pin rise into it. A printed hole is not round enough to hold that
# fit: drill or ream both after printing, GUIDE_FIT over the pins (m6: 3.002 to 3.008).
GUIDE_D, GUIDE_L = P.GUIDE_PIN
GUIDE_Z = ZM + P.GUIDE_PIN_DZ                # the pins' axis
GUIDE_X1 = FX0 + P.GUIDE_SOCKET              # the pin's end, on its socket's floor
GUIDE_X0 = GUIDE_X1 - GUIDE_L                # ...and its other end, in the back wall
GUIDE_SINK = GUIDE_X0 - BACK0                # 4.0
GUIDE_PRESS_D = GUIDE_D                      # the back wall's bore
GUIDE_SOCKET_D = GUIDE_D + 0.2               # the fixed jaw's socket: it locates, the press holds
GUIDE_OUT_D = 2.0                            # the push-out hole, socket floor to the fixed jaw's outer face
GUIDE_FIT = 0.1
GUIDE_SLOT = 1.0
assert GUIDE_SINK >= 1.0 and BACK1 - GUIDE_X0 >= 2 * GUIDE_D, "the pin needs two diameters pressed in the back wall"
assert P.JAW_H - GUIDE_Z - GUIDE_D / 2 >= 2.0 + C_EDGE, "the pin needs 2 mm of jaw over it"
assert GUIDE_Z - GUIDE_D / 2 - (ZM + TIE_JAW_CLEAR / 2) >= 1.5, "the loose jaw needs 1.5 mm between a pin's bore and a tie's hole"

# The knob bolt's nut is a thin square nut (DIN 562) in a square trap in the back wall's inner
# face, flats level, the same in both grips. Its whole square face bears on the wall: 6.2 MPa
# at 400 N, where a hex nut's 8.9 mm washer face would carry 14. The trap is as shallow as the
# nut is thin and no taller than its flats, so KNOB_SKIN of back wall is left behind the nut
# and the wall keeps its section above and below the bolt: that section is what bends between
# the nut and the two ties. The trap's roof is a bridge the nut's width long, held at both
# ends. The nut goes in from the channel, then the bolt through it.
KNOB_NUT_SINK = 0.5                          # the nut's inner face under the channel's wall, so the jaw still opens fully
KNOB_NUT_X0 = BACK1 - KNOB_NUT_SINK - P.KNOB_NUT_H                     # the nut's bearing face: the trap's floor
KNOB_SKIN = KNOB_NUT_X0 - BACK0              # back wall left behind the nut
assert KNOB_SKIN >= P.BACK_T / 2, "the knob nut needs half the back wall behind it"

ROOF_FLAT = 2.0                              # a 45-degree roof (the knob bolt's bore, a tie nut's trap) ends in a flat this
                                             # wide: a bridge that short prints clean, and no sharp tip stands in the wall

# A 45-degree fill in the channel's inside corner at the back wall's root. On the carriage the
# back wall stands on the 45-degree foot the MGN driver path pins, so the fill is all that can
# thicken the neck between them: (4 + ROOT_CH) / sqrt 2 square to the foot, 4 + ROOT_CH on the
# layer through the channel's floor. The ties leave the printed U a tenth of the clamp force
# and the neck is where it bends across the layers: ROOT_CH is what keeps its first layer at
# 1 MPa or less as printed (requirement 42). The fill also props the back wall, which
# takes bending off the wall's own section. The loose jaw's lower back edge is chamfered
# JAW_CH, a little more, so it still opens fully; that chamfer runs under the jaw's retract
# pocket (below) and is as large as JAW_POCKET_WALL lets it be.
ROOT_CH = 4.55
JAW_CH = ROOT_CH + 0.5
JAW_POCKET_WALL = 1.2                        # jaw left between its back chamfer and its retract pocket, at least

# Auto-retract: a threadlocked M6 nut on the knob bolt's tip turns in a round pocket in the
# jaw's back. The tip pushes the jaw shut; the nut pulls it open when the knob backs off.
# The pocket and the shank slot behind it open to local +Z only (the jaw drops onto the
# nut before the pins go in), and stay clear of the pins and ties at +-PIN_Y.
RET_WALL = 3.0                               # jaw back face -> pocket: the nut pulls on this
RET_POCKET_L = P.NUT_H[P.GRIP_SCREW] + 0.6   # along X
RET_POCKET_D = 12.4                          # M6 nut is 11.55 across corners
TIP_IN = RET_WALL + RET_POCKET_L             # bolt tip (= the nut's front face) from the jaw's back face
assert P.MOVE_T - TIP_IN >= 3.0, "the jaw needs 3 mm in front of the retract pocket"
assert (RET_WALL + ZM - RET_POCKET_D / 2 - JAW_CH) / math.sqrt(2) >= JAW_POCKET_WALL, "the jaw's chamfer is into its pocket"

# On the carriage the back wall's outer foot is a 45-degree face, one line with the seat's
# -X shoulder; it meets the back wall's outer face this high (local z). It stays below the
# M6 bore and the washers under the ties' heads.
FOOT_Z = 6.0
assert FOOT_Z <= ZM - P.CLR[P.GRIP_SCREW] / 2 - 0.5 and FOOT_Z <= ZM - TIE_WASHER_D / 2 - 0.4


def chamfered(pts: list[tuple[float, float]], ch: dict[int, float]) -> list[tuple[float, float]]:
    """The polygon with corner i cut back ch[i] along both its edges (45 degrees on a right
    angle). A design-language chamfer drawn in 2D, so it never trips OCCT."""
    out = []
    n = len(pts)
    for i, p in enumerate(pts):
        c = ch.get(i, 0.0)
        if c <= 0.0:
            out.append(p)
            continue
        for q in (pts[i - 1], pts[(i + 1) % n]):
            dx, dy = q[0] - p[0], q[1] - p[1]
            k = c / math.hypot(dx, dy)
            out.append((p[0] + dx * k, p[1] + dy * k))
    return out


def xz_prism(pts: list[tuple[float, float]], y0: float, y1: float) -> Part:
    """An XZ outline (already chamfered) extruded from y0 to y1, square corners."""
    return rprism(Plane.XZ.offset(-max(y0, y1)), pts, 0.0, abs(y1 - y0))


def _teeth(x_face: float, outward: int, y_half: float) -> Part:
    """45-degree sawtooth across the pull: bites the sample, prints on a vertical face."""
    t, back = P.SERRATION_H, x_face - outward * 0.3
    pts, z = [(back, 0.6), (x_face, 0.6)], 0.6
    while z + P.SERRATION_PITCH <= P.JAW_H - 0.6:
        pts += [(x_face + outward * t, z + P.SERRATION_PITCH / 2), (x_face, z + P.SERRATION_PITCH)]
        z += P.SERRATION_PITCH
    pts.append((back, z))
    face = Plane.XZ.offset(-y_half) * Polygon(*pts, align=None)
    return extrude(face, amount=2 * y_half, dir=(0, -1, 0))


def _root_fill() -> Part:
    """The channel's inside corner at the back wall's root, filled at 45 degrees (ROOT_CH
    legs). It reaches 0.5 into the wall and the floor, so the union never leaves a seam."""
    pts = [(BACK1 - 0.5, -0.5), (BACK1 + ROOT_CH + 0.5, -0.5), (BACK1 - 0.5, ROOT_CH + 0.5)]
    return xz_prism(pts, -GW, GW)


def _bolt_bore(x0: float, x1: float, up) -> Part:
    """The knob bolt's clearance bore through the back wall. Its teardrop roof is cut off
    ROOF_FLAT wide: the wall spans from the bolt to
    the ties as a beam, its outer face is in tension right here, and a teardrop's sharp tip
    would stand in that tension and take a millimetre more of the section."""
    d = P.CLR[P.GRIP_SCREW]
    k = "xyz".index("y" if abs(up[1]) > 0.5 else "z")
    top = d / math.sqrt(2) - ROOF_FLAT / 2                    # the flat, above the bore's axis
    lo, hi = sorted((0.0, (1 if up[k] > 0 else -1) * top))
    keep = box(x0, x1, -d, d, ZM + lo, ZM + hi) if k == 2 else box(x0, x1, lo, hi, ZM - d, ZM + d)
    return cyl_x(x0, x1, 0.0, ZM, d) + (bore("x", x0, x1, 0.0, ZM, d, up) & keep)


def _knob_trap() -> Part:
    """The knob nut's square trap, from the channel's wall down to the nut's seat."""
    a = (P.KNOB_NUT_AF + TRAP) / 2
    return box(KNOB_NUT_X0, BACK1 + 0.1, -a, a, ZM - a, ZM + a)


# A tie's nut lies in a hex trap whose axis is level in print. The nut's flats stand upright
# against the trap's two upright walls (they are what stops it turning), a corner down; over
# them the trap's roof is two 45-degree faces up to a ROOF_FLAT bridge, where a hexagon's own
# upper flats would lean 60 degrees. The roof stays TIE_TRAP_ROOF_WALL under the guide pin's
# push-out hole.
TIE_TRAP_AF = P.NUT_AF["M3"] + TRAP
TIE_TRAP_ROOF = TIE_TRAP_AF / (2 * math.sqrt(3)) + (TIE_TRAP_AF - ROOF_FLAT) / 2    # the roof's flat, over the tie's axis
TIE_TRAP_ROOF_WALL = GUIDE_Z - GUIDE_OUT_D / 2 - (ZM + TIE_TRAP_ROOF)
assert TIE_TRAP_ROOF >= hex_corner(P.NUT_AF["M3"]) + 0.15, "the nut's upper corner needs room under the trap's roof"
assert TIE_TRAP_ROOF_WALL >= 0.8, "two lines of wall between a tie nut's trap and the push-out hole over it"
assert TIE_WASHER_D / 2 + TIE_SLIT_CLEAR - TIE_TRAP_ROOF >= 0.2, "the slit's ceiling must come a layer after the trap's roof"


def _tie_trap(y: float, up) -> Part:
    """One tie nut's trap, from the fixed jaw's outer face in to the nut's seat."""
    assert abs(up[2]) == 1, "the trap's roof is drawn for a grip printed with its jaws upright"
    h, v, f, s = TIE_TRAP_AF / 2, TIE_TRAP_AF / (2 * math.sqrt(3)), ROOF_FLAT / 2, up[2]
    pts = [(h, -s * v), (0.0, -s * 2 * v), (-h, -s * v), (-h, s * v), (-f, s * TIE_TRAP_ROOF), (f, s * TIE_TRAP_ROOF), (h, s * v)]
    return rprism(Plane.YZ.offset(TIE_NUT_X0), [(y + py, ZM + pz) for py, pz in pts], 0.0, FX1 + 0.1 - TIE_NUT_X0)


def frame_features(frame: Part, up) -> Part:
    """Everything the grip needs cut into (or added to) a solid that already holds its fixed
    jaw and back wall: the channel with its root fill, the teeth, the knob's M6 with its
    square nut trap, the two tie screws (clear through the back wall; in the fixed jaw a nut
    trap from the outer face and, across its floor, the washer's slit from the side face)
    and the two guide pins over them (pressed through the back wall, a socket in the fixed
    jaw with a push-out hole behind it). Shared by the carriage and the upper grip."""
    frame -= box(BACK1, FX0, -GW - 1.0, GW + 1.0, 0.0, P.JAW_H + 1.0)          # square channel inside
    frame += _root_fill()
    frame += _teeth(FX0, -1, TEETH_HALF)
    frame -= _bolt_bore(BACK0 - 0.1, BACK1 + 0.1, up)
    frame -= _knob_trap()
    wr = TIE_WASHER_D / 2
    for s in (-1, 1):
        y = s * P.PIN_Y
        frame -= bore("x", BACK0 - 0.1, BACK1 + 0.1, y, ZM, P.CLR["M3"], up)
        frame -= bore("x", FX0 - 0.1, TIE_SEAT_X + 0.1, y, ZM, P.CLR["M3"], up)
        # the washer's slit: its end 0.1 past the washer when it is on the tie
        frame -= box(TIE_SEAT_X, TIE_NUT_X0, s * (P.PIN_Y - wr - 0.1), s * (GW + 0.1), ZM - wr - TIE_SLIT_CLEAR,
                     ZM + wr + TIE_SLIT_CLEAR)
        frame -= _tie_trap(y, up)
        frame -= bore("x", BACK0 - 0.1, BACK1 + 0.1, y, GUIDE_Z, GUIDE_PRESS_D, up)
        frame -= bore("x", FX0 - 0.1, GUIDE_X1, y, GUIDE_Z, GUIDE_SOCKET_D, up)
        frame -= bore("x", GUIDE_X1 - 0.1, FX1 + 0.1, y, GUIDE_Z, GUIDE_OUT_D, up)
    return frame


def _upper_outline() -> list[tuple[float, float]]:
    """The upper grip's XZ outline: its floor is BASE_T + CELL_PAD thick (the pad is part of
    it) and carries the shoulders beyond that, down to CELL_SHOULDER_Z. It prints shoulders-down,
    so their corners are bed edges, the jaw tips top edges."""
    pts = [(BACK0, CELL_SHOULDER_Z), (FX1, CELL_SHOULDER_Z), (FX1, P.JAW_H), (BACK0, P.JAW_H)]
    return chamfered(pts, {0: C_FOOT, 1: C_FOOT, 2: C_EDGE, 3: C_EDGE})


def grip_frame_local(with_floor: bool = True, up=Z) -> Part:
    """Fixed jaw and back wall, one U-section extruded across the sample. with_floor: the
    upper grip's own floor (the cell's free end sits on it). Without: the frame alone above
    z = 0 (on the carriage the seat is the floor; carriage.py draws the two as one outline)."""
    if with_floor:
        frame = xz_prism(_upper_outline(), -GW, GW)
    else:
        frame = xz_prism(chamfered([(BACK0, 0.0), (FX1, 0.0), (FX1, P.JAW_H), (BACK0, P.JAW_H)],
                                   {2: C_EDGE, 3: C_EDGE}), -GW, GW)
    return frame_features(frame, up)


def _pin_way(x0: float, x1: float, y: float, z: float, d: float, slot: float = 0.0) -> Part:
    """A guide pin's way through the loose jaw, along X: a round hole d across, or a slot that
    much longer across the jaw, drawn as one outline for a jaw printed tips up. Its roof is two
    45-degree flanks from where the round reaches 45 degrees up to a flat level with the crown."""
    r, s = d / 2, slot / 2
    a, f = r / math.sqrt(2), r * (math.sqrt(2) - 1)             # the flanks start a out from an end's centre and end f out
    edges = [ThreePointArc((y - s - a, z + a), (y - s - r, z), (y - s, z - r)),
             ThreePointArc((y + s, z - r), (y + s + r, z), (y + s + a, z + a)),
             Polyline((y + s + a, z + a), (y + s + f, z + r), (y - s - f, z + r), (y - s - a, z + a))]
    if slot > 0:
        edges.append(Line((y - s, z - r), (y + s, z - r)))
    return extrude(Plane.YZ.offset(x0) * make_face(edges), amount=x1 - x0)


def grip_jaw_local(opening: float = 0.0) -> Part:
    """The loose jaw: rides the two guide pins (a close bore on one, a slot on the other),
    clear of the two tie screws under them, pushed shut by the knob bolt's tip and pulled
    open by the nut locked on that tip. Its
    lower back edge is chamfered (JAW_CH, a 45-degree bed edge) so it backs fully open over
    the channel's root chamfer."""
    hw = P.JAW_W / 2
    jaw = rprism(Plane.XY, [(MX0, -hw), (MX1, -hw), (MX1, hw), (MX0, hw)], R_S, P.JAW_H)
    jaw -= xz_prism([(MX0 - 1.0, -1.0), (MX0 + JAW_CH + 1.0, -1.0), (MX0 - 1.0, JAW_CH + 1.0)], -hw - 1.0, hw + 1.0)
    jaw += _teeth(MX1, +1, TEETH_HALF)
    d, z = GUIDE_D + GUIDE_FIT, GUIDE_Z                                     # through, out of the face
    x0, x1 = MX0 - 0.1, MX1 + P.SERRATION_H + 0.1
    jaw -= _pin_way(x0, x1, P.PIN_Y, z, d) + _pin_way(x0, x1, -P.PIN_Y, z, d, GUIDE_SLOT)   # the bore and the slot
    for s in (-1, 1):                                                       # clear round the ties
        jaw -= bore("x", x0, x1, s * P.PIN_Y, ZM, TIE_JAW_CLEAR, Z)
    shank = P.CLR[P.GRIP_SCREW]
    p0, p1 = MX0 + RET_WALL, MX0 + TIP_IN
    jaw -= cyl_x(MX0 - 0.1, p0 + 0.1, 0.0, ZM, shank) + box(MX0 - 0.1, p0 + 0.1, -shank / 2, shank / 2, ZM, P.JAW_H + 0.1)
    jaw -= cyl_x(p0, p1, 0.0, ZM, RET_POCKET_D) + box(p0, p1, -RET_POCKET_D / 2, RET_POCKET_D / 2, ZM, P.JAW_H + 0.1)
    return Location((-opening, 0, 0)) * jaw


def jaw_play() -> dict[str, float]:
    """The loose jaw's free play on its pins, in degrees, from the fits alone. Turning about
    the bolt (roll) is held by the bore and the slot 2 * PIN_Y apart. Tilting the gripping
    face (yaw about the pull, pitch about the sample's width) is held only by the bore's own
    length on its pin: parallel pins can't do more, whatever their spacing. Under load the
    flat nut on the bolt's tip squares the jaw; this is what it can do before that."""
    turn = math.degrees(math.atan(GUIDE_FIT / (2 * P.PIN_Y)))
    tilt = math.degrees(math.atan(GUIDE_FIT / P.MOVE_T))
    return {"roll": turn, "yaw": tilt, "pitch": tilt}


def bore_on_pin(opening: float) -> float:
    """How much of the loose jaw's bore lies on its guide pin at this opening."""
    x0, x1 = MX0 - opening, MX1 - opening
    return max(0.0, min(x1, GUIDE_X1) - max(x0, GUIDE_X0))


def knob_head_x(opening: float) -> float:
    """The knob bolt's head bearing face (local x) at this opening."""
    return MX0 - opening + TIP_IN - P.KNOB_SCREW_L


KNOB_HEAD_SINK = 0.2                         # the head's bearing face, under the knob's face


def grip_knob_local(opening: float = 0.0) -> Part:
    """Knurled knob: the M6 bolt's hex head presses into its socket and bottoms on the socket's
    floor. The socket is drawn to the head's own size across flats (a printed socket comes out
    a little under: that is the press) and KNOB_HEAD_SINK deeper than the head is high, so the
    tallest head in tolerance still lies under the knob's face."""
    r = P.KNOB_D / 2
    head = knob_head_x(opening)                                               # bolt head's bearing face
    x1 = head + KNOB_HEAD_SINK
    x0 = x1 - P.KNOB_T
    k = cyl_x(x0, x1, 0.0, ZM, P.KNOB_D)
    for i in range(16):
        a = 2 * math.pi * i / 16
        k -= cyl_x(x0 - 0.1, x1 + 0.1, r * math.cos(a), ZM + r * math.sin(a), 3.0)
    k -= hex_x(head - P.KNOB_HEAD_H, x1 + 0.1, 0.0, ZM, P.KNOB_HEAD_AF)
    return k


def retract_nut_local(opening: float) -> Part:
    """The threadlocked M6 nut on the bolt tip (for the checks; it moves with the jaw)."""
    tip = knob_head_x(opening) + P.KNOB_SCREW_L
    return hex_x(tip - P.NUT_H[P.GRIP_SCREW], tip, 0.0, ZM, P.NUT_AF[P.GRIP_SCREW])


def _grip_fasteners(opening: float) -> list[F]:
    head = knob_head_x(opening)
    m6 = P.GRIP_SCREW
    out = [F(m6, (head, 0.0, ZM), X, P.KNOB_SCREW_L, nut_at=KNOB_NUT_X0 - head, square_nut=(P.KNOB_NUT_AF, P.KNOB_NUT_H),
             before=("knob",))]
    for s in (-1, 1):                                                 # tie screws
        # the jaw is already on the bolt and the pins: the ties go through it, then the knob is pressed on
        out.append(F("M3", (TIE_HEAD_X, s * P.PIN_Y, ZM), X, TIE_L, nut_at=TIE_NUT_X0 - TIE_HEAD_X, before=("knob",)))
    return out


def guide_pins_local() -> Part:
    """One grip's two dowel pins (bought; drawn so the model counts them and the renders
    show them across the channel), each on its socket's floor."""
    return cyl_x(GUIDE_X0, GUIDE_X1, -P.PIN_Y, GUIDE_Z, GUIDE_D) + cyl_x(GUIDE_X0, GUIDE_X1, P.PIN_Y, GUIDE_Z, GUIDE_D)


def rod_washers_local() -> Part:
    """The four washers on one grip's tie screws (bought; drawn so the renders show them): one
    under each head on the back wall, one under each nut in its slit."""
    hole = TIE_D + 0.2
    out = None
    for s in (-1, 1):
        for x0 in (TIE_HEAD_X, TIE_SEAT_X + (TIE_SLIT - TIE_WASHER_T) / 2):
            w = cyl_x(x0, x0 + TIE_WASHER_T, s * P.PIN_Y, ZM, TIE_WASHER_D) - cyl_x(x0 - 0.1, x0 + TIE_WASHER_T + 0.1,
                                                                                    s * P.PIN_Y, ZM, hole)
            out = w if out is None else out + w
    return out


def knob_seat_area() -> float:
    """What a knob nut bears on (mm2): its square face less the bolt's bore and the flat-topped
    teardrop over it."""
    d = P.CLR[P.GRIP_SCREW]
    roof = d ** 2 / 4 * (1 - math.pi / 4) - ROOF_FLAT ** 2 / 4
    return P.KNOB_NUT_AF ** 2 - math.pi / 4 * d ** 2 - roof


def place_lower(cz: float) -> Location:
    """The lower grip on the carriage seat, with the carriage centre at cz."""
    return Location((P.LOAD_X, P.LOAD_Y, cz + P.SEAT_TOP))


def place_upper(z0: float) -> Location:
    """The upper grip, turned over about X; z0 is its jaws' bottom."""
    return Location((P.LOAD_X, P.LOAD_Y, z0 + P.JAW_H), (180, 0, 0))


def _placed_fasteners(loc: Location, fs: list[F]) -> list[F]:
    from hardware import moved
    o = loc.position
    flip = abs(loc.orientation.X) > 90
    return [moved(f, flip_about_x=flip, origin=(o.X, o.Y, o.Z)) for f in fs]


def grip_moving(loc: Location, opening: float = 1.0) -> dict[str, Part]:
    """A grip's loose jaw and knob at `loc`, the jaws `opening` apart."""
    return {"jaw": loc * grip_jaw_local(opening), "knob": loc * grip_knob_local(opening)}


# =====================================================================================
# Upper grip: the same frame with its own floor. Two M4 go up through the floor INSIDE the
# channel into the cell's free-end holes, heads in counterbores flush with the channel
# floor, so the cell's axis sits over the sample. Reach them with a 3 mm key through the
# channel with the jaw backed fully open (the knob pulls it there).
#
# The cell locates the grip, the M4 only clamp it (their holes have 0.25 of play all round):
# beyond the pad the floor carries two shoulders that hug the cell's sides over the last
# CELL_SHOULDER_L of its free-end block (X and yaw) and a stop in front of its end face (Y).
# Push the grip back against the stop while tightening. Past CELL_SHOULDER_L the slot stands
# CELL_SHOULDER_CLEAR off each side, so nothing printed touches the cell near its flexure.
# The shoulders stand out of the face the grip prints on, so the pad is a bridge between
# them, CELL_W + 2 * CELL_SHOULDER_FIT long, laid in one piece and held on both: nothing
# hangs from one wall, and the two M4 holes are closed across it by a CELL_SKIN the screws
# pierce, so no strand of the bridge ends in air round a hole. A bridge's first layer hangs a
# little in the middle, so the build scrapes the pad flat before the cell goes on (README).
# =====================================================================================
CELL_SCREW_L = 16.0                     # M4 x 16: 4.7 through the floor, 11.3 into the 12.7 cell
CB_DEPTH = P.HEAD_H["M4"] + 0.3         # head 0.3 below the channel floor
PAD_Z = -P.BASE_T - P.CELL_PAD          # the pad: the cell's free end sits on this face
CELL_SHOULDER_H = 6.0                   # shoulders and stop, up the cell's sides and end
CELL_SHOULDER_L = 15.0                  # along the cell from its free end
CELL_SHOULDER_FIT = 0.1                 # per side: a 12.9 slot on the 12.7 cell
CELL_SHOULDER_CLEAR = 1.0               # per side, past CELL_SHOULDER_L
CELL_SHOULDER_Z = PAD_Z - CELL_SHOULDER_H   # their end face: the grip prints on it
CELL_SKIN = 0.2                         # one layer left across each M4 hole at the pad
CELL_END_Y = -(V.cell_y()[0] - P.LOAD_Y)    # the cell's free end face, local y (the upper grip is turned over)


def _cell_slot(half: float, y0: float, y1: float) -> Part:
    """The cell's slot between the shoulders, 2 * half wide from y0 to y1, open at the
    shoulders' end face with a C_FOOT lead-in (it also keeps the first layers' spread out of
    the fit)."""
    cx = P.CELL_X - P.LOAD_X
    a, b, c, zb = cx - half, cx + half, C_FOOT, CELL_SHOULDER_Z
    pts = [(a - c, zb - 0.1), (b + c, zb - 0.1), (b + c, zb), (b, zb + c), (b, PAD_Z), (a, PAD_Z), (a, zb + c), (a - c, zb)]
    return xz_prism(pts, y0, y1)


def upper_grip_local() -> tuple[Part, list[F]]:
    """The upper grip's frame and its screws in the grip's own frame, before place_upper turns it over."""
    up = Z                                          # prints shoulders-down: the jaws stand up, like the lower grip's
    g = grip_frame_local(with_floor=True, up=up)
    cx = P.CELL_X - P.LOAD_X                        # cell axis, local x
    hw = P.CELL_W / 2
    free_y = sorted(-(y - P.LOAD_Y) for y in V.cell_holes("free"))
    y_hug, ye = CELL_END_Y - CELL_SHOULDER_L, CELL_END_Y
    g -= _cell_slot(hw + CELL_SHOULDER_FIT, y_hug, ye)               # hugged: X and yaw; its end wall is the stop
    g -= _cell_slot(hw + CELL_SHOULDER_CLEAR, -GW - 0.1, y_hug)      # clear of the cell from there on
    # The lead-in round the hugged slot's mouth, the stop's edge included: one frustum, C_FOOT
    # wider than the slot at the shoulders' end face, so the chamfers on the two walls and on
    # the stop meet in a mitre at each inside corner.
    c, zb, a, b = C_FOOT, CELL_SHOULDER_Z, cx - hw - CELL_SHOULDER_FIT, cx + hw + CELL_SHOULDER_FIT
    across = xz_prism([(a - c, zb - 0.1), (b + c, zb - 0.1), (b + c, zb), (b, zb + c), (a, zb + c), (a - c, zb)], y_hug, ye + c)
    along = rprism(Plane.YZ.offset(a - c), [(y_hug, zb - 0.1), (ye + c, zb - 0.1), (ye + c, zb), (ye, zb + c), (y_hug, zb + c)],
                   0.0, b - a + 2 * c)
    g -= across & along
    # The pad touches the cell only under its free-end block: a relief toward the flexure.
    g -= box(cx - hw - CELL_SHOULDER_CLEAR, cx + hw + CELL_SHOULDER_CLEAR, -GW - 0.1, free_y[0] - 4.5, PAD_Z - 0.1,
             -P.BASE_T)
    fs = []
    for y in free_y:
        g -= bore("z", PAD_Z + CELL_SKIN, 0.1, cx, y, P.CELL_BOLT_D_FREE, up)
        g -= bore("z", -CB_DEPTH, 0.1, cx, y, P.HEAD_D["M4"] + 0.6, up)
        fs.append(F("M4", (cx, y, -CB_DEPTH), NZ, CELL_SCREW_L, before=("upper_jaw",)))   # jaw fully open
    return g, fs


def upper_grip(jaw_z0: float) -> Part:
    """Sits on the cell's free end between its shoulders and stop, clamped by two M4 x 16 up
    through its floor into the cell's threads."""
    g, fs = upper_grip_local()
    loc = place_upper(jaw_z0)
    return _with(loc * g, _placed_fasteners(loc, fs) + _placed_fasteners(loc, _grip_fasteners(GRIP_OPEN)))


# =====================================================================================
# Alignment gauge (requirement 39): a printed tool, not a part of the machine. It sets the
# saddle on the arm, the one adjustable joint, so the upper grip stands over the lower one.
# - X, and one jaw face square to the other: its datum face (x = 0, the plate's top as
#   printed) lies on both fixed jaws' teeth.
# - Y: two rails run past both fixed-jaw blocks' side faces, GAUGE_FIT off each.
# Use: drop it into the open lower grip and close that knob; jog the carriage up to the top
# soft limit, where the jaw tips stand GAUGE_GAP apart (its top slides into the open upper
# grip, led in by GAUGE_LEAD chamfers); close the upper knob; tighten the saddle.
# All of it between the jaws lies in the GAUGE_T slab the jaws themselves leave free, it
# reaches only GAUGE_UPPER into the upper grip, and its bridges stop under the upper grip's
# pins, so a carriage that runs on past the soft limit to the hard stop crushes nothing.
# Each grip's tie and guide pin cross that slab at +-PIN_Y, one over the other, so the gauge
# leaves a lane there from top to bottom: it drops in past the lower grip's and the upper grip
# comes down past it. A column each side of the lanes carries a rail, and a bridge over each
# lane, between the lower grip's pins and the upper grip's, joins the columns to the tongue.
# In the lower grip's frame: z from its seat top; the upper grip's jaw tips at JAW_H + GAUGE_GAP.
# =====================================================================================
GAUGE_OVERRUN = P.SW_STACK + P.SW_COAST              # top soft limit -> hard stop (assembly.layout)
GAUGE_GAP = P.JAW_CLEAR + GAUGE_OVERRUN              # jaw tips apart at the top soft limit
GAUGE_T = 5.0                           # plate thickness: the opening both jaws close to
GAUGE_FIT = 0.1                         # rail to fixed-jaw block, per side
GAUGE_LOWER = 15.0                      # the tongue reaches this far down into the lower grip, between the ties...
GAUGE_UPPER = P.JAW_H - GAUGE_OVERRUN - 0.5          # ...and up into the upper one: 0.5 short of its floor at the hard stop
GAUGE_LANE = max(TIE_D, GUIDE_D) / 2 + 0.7          # half the lane left at +-PIN_Y for each grip's tie and pin
GAUGE_WEB_Z0 = GUIDE_Z + GUIDE_D / 2 + 1.0          # the bridges over the lanes: from 1.0 above the lower pins...
GAUGE_WEB_Z1 = P.JAW_H + P.JAW_CLEAR + (P.JAW_H - GUIDE_Z) - GUIDE_D / 2 - 0.5   # ...to 0.5 under the upper pins at the hard stop
GAUGE_RAIL = (6.0, 8.0, 11.0, 12.0)     # rails: width (Y), height past the datum face (X), reach down the lower
                                        # block and up the upper one (Z)
GAUGE_LEAD = 1.0                        # lead-in chamfers on the end that enters the upper grip


def align_gauge_local() -> Part:
    """A flat plate GAUGE_T thick: a tongue between the ties of both grips, a column each side
    beyond the lanes their ties and pins cross, a bridge over each lane between the lower
    grip's pins and the upper grip's, and a rail on each column that stands GAUGE_RAIL[1] past
    the datum face to straddle the fixed-jaw blocks. It prints flat on the face the loose jaws
    press, datum face and rails up."""
    zl, zu = P.JAW_H, P.JAW_H + GAUGE_GAP                 # lower jaw tops, upper jaw tips
    w, up, down, rise = GAUGE_RAIL
    yi, hw, c = GW + GAUGE_FIT, P.SAMPLE_W_MAX / 2, GAUGE_LEAD
    z0, z1 = zl - GAUGE_LOWER, zu + GAUGE_UPPER
    side = [(-GAUGE_T, z0), (0.0, z0), (0.0, z1 - c), (-c, z1), (-GAUGE_T, z1)]
    g = xz_prism(side, -hw, hw)                                                   # the tongue
    lane = P.PIN_Y + GAUGE_LANE
    for s in (-1, 1):
        g += xz_prism(side, s * lane, s * (yi + 0.5))                             # a column
        g += box(-GAUGE_T, 0.0, *sorted((s * (hw - 0.5), s * (lane + 0.5))), GAUGE_WEB_Z0, GAUGE_WEB_Z1)   # its bridge
    for s in (-1, 1):
        rail = [(s * yi, zl - down), (s * (yi + w), zl - down), (s * (yi + w), zu + rise), (s * (yi + c), zu + rise),
                (s * yi, zu + rise - c)]
        g += rprism(Plane.YZ.offset(-GAUGE_T), rail, 0.0, GAUGE_T + up)
    return g


def gauge_cz(L) -> float:
    """The carriage height the gauge is used at: the top soft limit."""
    return L.soft_hi


def align_gauge(L) -> Part:
    """The gauge where it is used: clamped in both grips with the carriage at gauge_cz(L)
    and both jaws closed to GAUGE_T."""
    return place_lower(gauge_cz(L)) * align_gauge_local()


# --- this module's contribution to the machine --------------------------------------
GRIP_OPEN = 1.0          # jaw opening shown in the assembly (mm)
PRINT_UP = {"grip_jaw": Z, "grip_knob": X, "upper_grip": NZ, "align_gauge": X}
QTY = {"grip_jaw": 2, "grip_knob": 2, "align_gauge": 1}
KIND = {"lower_jaw": "printed", "upper_jaw": "printed", "lower_knob": "accent", "upper_knob": "accent",
        "grip_jaw": "printed", "grip_knob": "accent", "upper_grip": "printed", "align_gauge": "printed",
        "lower_washers": "bolt", "upper_washers": "bolt",       # black, like the ties whose heads they show under
        "lower_pins": "bolt", "upper_pins": "bolt"}             # black-oxide dowels: their ends show across the channel


def assembly_parts(L) -> dict[str, Part]:
    """The upper grip under the cell with its jaw, knob, washers and guide pins; the lower grip rides the carriage."""
    loc = place_upper(L.upper_jaw_z0)
    ug = grip_moving(loc, GRIP_OPEN)
    return {"upper_grip": upper_grip(L.upper_jaw_z0), "upper_jaw": ug["jaw"], "upper_knob": ug["knob"],
            "upper_washers": loc * rod_washers_local(), "upper_pins": loc * guide_pins_local()}


def print_parts(L) -> dict[str, Part]:
    """The gauge is printed, never assembled: it is in no assembly dict and no render."""
    return {"grip_jaw": grip_jaw_local(), "grip_knob": grip_knob_local(), "upper_grip": upper_grip(L.upper_jaw_z0),
            "align_gauge": align_gauge_local()}
