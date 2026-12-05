"""Limit switches: a soft-limit switch and an ESD switch at each end of travel, each on its
own bracket in the column's -X slot (requirements 61, 69)."""

import math
from functools import lru_cache

from build123d import Circle, Edge, Part, Plane, Pos, Wire, sweep

from geom import bore, box, hex_corner, hex_y, rprism
from hardware import Fastener as F, moved, tnut_length
import params as P
import vitamins as V
from .common import H, TRAP, X, Y, _with, nut_slot
from .drive import KEY_D, KEY_W, end_chamfers

# =====================================================================================
# Four brackets, one switch each: lower ESD, lower soft, upper soft, upper ESD, in that order
# up the slot.
#
# Each switch stands with its swing plane in XZ (vitamins.switch): body along Z, roller toward
# the fin (+X), M2 along Y. At each end of travel the soft switch's body lies inward of its
# roller and the ESD switch's outward, so the two rollers face each other: a mirrored pair.
#
# A bracket is one XY section extruded along Z, so it prints standing on its end:
# - a plate on the column's -X face: a key in the slot mouth and ONE M5 into a T-nut. Loosen
#   it, slide the bracket, tighten. Nothing else holds it, so moving one never moves another.
# - a wall the switch's +Y face bears on, joined to the plate by a short bridge behind the
#   fin's path.
# - a hood round the switch's terminal side: a lip across its front and a side wall across
#   its -X end. Only the lever end of the switch shows from the front, and nothing of its tabs
#   or its lead from the front or the side. The switch's two M2 x 16 go in through the lip
#   (heads on the lip, nuts in traps in the wall's back face, tips flush with it), so they
#   clamp the switch between lip and wall.
#
# Spacing: the two brackets of an end close up until two pads on their facing ends meet. The
# rollers are then SW_STACK apart and the visible faces a REVEAL apart. They are solid on the
# same face of the same slot, so they cannot pass each other.
#
# The lead (two loose cores, soldered to C and NC) runs inside the hood to a way through the
# wall at the hood's corner, turns along the wall's back face over a tie saddle, and crosses
# the bracket's back into a port in the plate, at the bracket's end toward mid-travel. A soft
# bracket's end toward mid-travel is in view from a chair, so a lip across it closes the saddle
# and the lead off behind the wall. It goes
# straight in through the slot's mouth, ENTRY_T inside that end, to behind the slot's hooks,
# and from there into a lane beside the T-nuts, so that it is behind a hook before it passes
# the bracket's end: the cover strip starts a gap past the bracket with no lead under it. The
# M5 stands off centre, away from the port: the lead crosses the T-nuts' corridor between
# this bracket's nut and the next bracket's, and needs the room. The side wall reaches back
# past the slot mouth, so none of that shows from the side; the M5 is driven through a hole
# in it.
# =====================================================================================
ORDER = ("esd_lo", "soft_lo", "soft_hi", "esd_hi")                      # up the slot: they cannot pass each other
BODY_DIR = {"soft_lo": +1, "esd_lo": -1, "soft_hi": -1, "esd_hi": +1}   # roller -> body, along Z
LETTER = {"soft_lo": "S", "esd_lo": "E", "soft_hi": "S", "esd_hi": "E"}

XF = -H                                        # the column's -X face
PLATE_T = 6.0
FIN_CLEAR = 2.5                                # bracket to the fin's swept envelope, X and Y
Y_PLATE0 = (P.FRONT - 1.0) + FIN_CLEAR         # the fin's back face is y = FRONT - 1
Y_PLATE1 = 14.0
WALL_X1 = P.FIN_X0 - FIN_CLEAR
M2_LEN = 16.0                                  # stock M2 x 16: through the lip, the switch and the wall
HOOD_FIT = 0.2                                 # lip to the switch's front face, before the M2 close it
HOOD_T = P.WALL_SHELL                          # the lip and the side wall
LIP_Y0 = V.SW_Y1 - P.SW_T - HOOD_FIT - HOOD_T  # the lip's front face: the M2 heads bear on it
WALL_Y1 = LIP_Y0 + M2_LEN                      # the wall's back face: the M2 tips land flush
HOOD_ROOM = 4.5                                # hood's inside past the tabs' tips: the soldered cores turn here
HOOD_X0 = V.SW_X0 - P.SW_TERM_L - HOOD_ROOM - HOOD_T   # the side wall's outer face
LIP_X1 = V.SW_HX + 3.4                         # the lip covers the terminal side and 1.5 mm past the M2 heads
SIDE_Y1 = P.SLOT_OPEN / 2 + 2.5                # the side wall reaches back past the slot mouth: it hides the port
KEY_PORT_D = 6.5                               # hole through the side wall for the M5's 4 mm key
END_MARGIN = 2.0                               # bracket past its switch's pivot end
S_ROLLER = (P.SW_STACK - P.REVEAL) / 2         # bracket past its roller, toward its neighbour
S_PIVOT = P.SW_ROLLER_U + END_MARGIN           # ...and from the roller to its other end
LENGTH = S_ROLLER + S_PIVOT
M5_LEN = tnut_length(PLATE_T)                  # head on the plate, T-nut under the slot lip
STOP_PAD = (7.0, 12.0, 3.0)                    # pad on the roller-end face: y0, y1, depth from the column face
WAY_W, WAY_H = 3.2, 7.0                        # the lead's way through the wall at the hood's corner: across, along Z
                                               # (the cores pass it on their quarter turn)
SW_TABS_U = (V.SW_TAB_U[0], V.SW_TAB_U[2])     # the lead is soldered to C and NC
POST = 2.0                                     # each of the tie saddle's two posts
NUT_WAY = hex_corner(P.NUT_AF["M2"]) + 0.2     # nothing on the wall's back face stands nearer an M2 nut's line than this,
                                               # across the screw: a nut, corner first, goes straight into its trap
SADDLE_X = V.SW_HX                             # the tie saddle's bar, along X on the wall's back face, bridges the screws'
                                               # line: a post either side of the nuts' way in, the bar beside it along the
                                               # slot. The lead's turn out of the way through the wall lands on it.
# A soft bracket's end toward mid-travel is in view from a chair (from above at the lower pair, from below at the upper):
# a lip that thick closes it behind the wall, over the saddle and the lead.
END_LIP = 2.0
# The marks in the lip's front face, which stands upright on the bed: strokes two lines wide, one line deep, so each
# stroke's upper side is one line laid over air.
MARK_DEEP, MARK_STROKE = 0.4, 0.8
LETTER_H, LETTER_W = 5 * MARK_STROKE, 3.5 * MARK_STROKE   # an E's three bars and the two lands between them, all alike
POINTER = 2.0                                  # the trip mark: a debossed arrowhead this long, its tip level with the roller;
POINTER_IN = 0.5                               # the tip this far inside where the lip's flat face ends at its corner round
# S and E as strokes on the letter's cell (a across from its left, b up from its foot): (a0, b0, a1, b1) outlines.
_S = MARK_STROKE
_BARS = [(0.0, b, LETTER_W, b + _S) for b in (0.0, 2 * _S, 4 * _S)]
STROKES = {"E": _BARS + [(0.0, 0.0, _S, LETTER_H)],
           "S": _BARS + [(0.0, 2 * _S, _S, LETTER_H), (LETTER_W - _S, 0.0, LETTER_W, 3 * _S)]}
# The lead: two 0.14 mm2 cores, side by side. Each core keeps CORE_BEND on its own centre line;
# the pair's centre line keeps LEAD_BEND where the two bend in one plane, one inside the other.
LEAD_D = 1.3                                   # one core
CORE_BEND = 6 * LEAD_D                         # requirement 66, for one core
LEAD_BEND = CORE_BEND + LEAD_D / 2             # ... and for the pair's centre line
LEAD_AIR = 0.3                                 # a core's surface off the column, a nut or a strip it passes
# In the slot the pair lies flat in a lane: against the cavity's side wall, behind a hook, clear
# of the T-nuts' corridor between the lanes. Legs stack in depth, a core's thickness each. Only
# the layers deep enough to pass under the hooks can turn from one lane to the other.
LANE_Y = P.SLOT_CAVITY_W / 2 - LEAD_D - LEAD_AIR   # a lane's centre line
LANE_DEPTH = (XF + P.SLOT_SKIN + LEAD_AIR,     # x of the legs: from under the face skin to where the profile's diagonal web
              XF + H - (LANE_Y + LEAD_D) - P.EXT_WEB / math.sqrt(2) - 0.1)   # meets the lane's outer edge
LANE_LEGS = int((LANE_DEPTH[1] - LANE_DEPTH[0]) / LEAD_D)   # how many layers a lane has, a leg in each
LAYER_X = tuple(LANE_DEPTH[0] + (i + 0.5) * LEAD_D for i in range(LANE_LEGS))   # each layer's centre, shallowest first
# Under those layers a lane has room for one leg more, SPARE_IN nearer the nut: there the profile's diagonal web
# narrows the cavity, and the pair still clears the widest nut by a millimetre. The lays drawn do not need it; a
# setting that crowds all four brackets together does, beside one nut.
SPARE_IN = 0.2
SPARE_XY = (LANE_DEPTH[0] + (LANE_LEGS + 0.5) * LEAD_D, LANE_Y - SPARE_IN)   # the spare leg's centre line: depth, off the slot's middle
LANE_ROOM = LANE_LEGS + 1                      # how many legs a lane holds: its layers and the spare
TURN_LAYERS = tuple(i for i, x in enumerate(LAYER_X) if x - LEAD_D / 2 >= XF + P.SLOT_LIP + LEAD_AIR)
X_IN = LAYER_X[-1]                             # every lead goes in to the deepest layer
MOUTH_Y = P.SLOT_OPEN / 2 - 0.75 * LEAD_D - LEAD_AIR   # ... through the mouth this far off its middle, on the side away
                                               # from its lane: the two cores one above the other, rolling over as
                                               # they go in, take three quarters of the pair's width across it
TURN = math.pi * LANE_Y                        # a turn from one lane to the other: a half circle across the T-nuts' corridor
TURN_OUT = LANE_Y + LEAD_D                     # its outer edge, from its centre
TURN_IN = math.sqrt((LANE_Y - LEAD_D) ** 2 - (P.ROLL_IN_TNUT[1] / 2) ** 2)   # where its inner edge comes inside a nut's width
# The bracket's end toward mid-travel, where the lead goes in. Distances from that end:
ENTRY_T = 6.2                                  # the lead's line into the slot: far enough in to be behind a hook by the end
PORT_H = ENTRY_T + LEAD_D + LEAD_AIR           # the port in the plate: from the end to just past the lead
M5_T = 15.7                                    # the M5: its nut ends short of the lead here, and inside the bracket's far end
KEY_T = (PORT_H + 1.0, LENGTH - 0.5)           # the key in the slot mouth: clear of the port, to just inside the far end
# What the lead needs along the slot.
ENTRY_SLACK = 0.3                              # straight left between the two bends of the lead's way in
HAND = 2.5                                     # straight in front of the first of them: the lead is level with its line in
                                               # as it passes the port in the plate; the bracket's piece ends in its middle
SHIFT_PAD = 1.5                                # straight kept between a change of layer and the next bend
CROSS_RUN = 24.0                               # a lead crossing from one lane to the other without turning back: along the slot
FOLD_MIN = 12.0                                # the shortest leg between a fold's two turns: room to change layer
FOOT_ROOM = 25.0                               # nothing turns or crosses this close to the slot's foot: the leads leave there
STEP = 1.0                                     # how finely lead_routes looks for a turn's place along the slot
# Which lane each lead goes into. A fold has two legs in one lane, and both need a layer that
# can turn, so two folds cannot share a lane: the upper soft lead folds in the rear lane, the
# upper ESD lead in the front one, and crosses to the rear lane further down. The lower leads
# go up the front lane, turn once and come down the rear one.
ENTRY_LANE = {"esd_lo": -1, "soft_lo": -1, "soft_hi": +1, "esd_hi": -1}
# Between the lower pair and the upper pair a lead of each turns round: the brackets stop this far apart.
LEAD_ROOM = 32.0


PORT_Y = (WALL_Y1 + 1.0, P.SLOT_OPEN / 2)      # the port: from behind the wall to the slot mouth's far edge


def _z(which: str, z_roller: float, s: float) -> float:
    """Machine z of a point s from the roller toward the body's pivot end."""
    return z_roller + BODY_DIR[which] * s


def _span(which: str, z_roller: float, s0: float, s1: float) -> tuple[float, float]:
    return tuple(sorted((_z(which, z_roller, s0), _z(which, z_roller, s1))))


def _port_end(which: str) -> tuple[float, int]:
    """(s of the bracket's end toward mid-travel, the way s runs from it into the bracket): the
    pivot end of a soft switch's bracket, the roller end of an ESD switch's."""
    return (S_PIVOT, -1) if which.startswith("soft") else (-S_ROLLER, +1)


def _from_port(which: str, t: float) -> float:
    """s of a point t inside the bracket's end toward mid-travel."""
    s0, into = _port_end(which)
    return s0 + into * t


def toward(which: str) -> int:
    """The way along Z (+1 up, -1 down) from a bracket to mid-travel: the way its lead sets off."""
    return +1 if which.endswith("_lo") else -1


def bracket_z(which: str, z_roller: float) -> tuple[float, float]:
    """(z0, z1) of a bracket whose switch's roller is at z_roller."""
    return _span(which, z_roller, -S_ROLLER, S_PIVOT)


def port_s(which: str) -> tuple[float, float]:
    """(s0, s1) of the lead port: PORT_H long, from the bracket's end toward mid-travel."""
    return tuple(sorted((_from_port(which, 0.0), _from_port(which, PORT_H))))


def port_z(which: str, z_roller: float) -> tuple[float, float]:
    """(z0, z1) of the lead port of bracket `which` with its roller axle at z_roller."""
    return _span(which, z_roller, *port_s(which))


def has_end_lip(which: str) -> bool:
    """Whether the bracket's end toward mid-travel carries END_LIP: a soft switch's does (an ESD
    bracket's faces its soft neighbour across a reveal)."""
    return which.startswith("soft")


def end_lip_s(which: str) -> tuple[float, float]:
    """(s0, s1) of the end lip, for a bracket that has one."""
    return tuple(sorted((_from_port(which, 0.0), _from_port(which, END_LIP))))


def nut_s(which: str) -> tuple[float, float]:
    """s of the switch's two M2, nearer the roller first."""
    return tuple(sorted(BODY_DIR[which] * z for _, z in V.switch_holes(0.0, BODY_DIR[which])))


def saddle_s(which: str) -> tuple[float, float]:
    """(s0, s1) of the tie saddle's bar. An ESD bracket's stands at its open end toward
    mid-travel, past the nearer nut. A soft bracket's nut is too near that end, and the end is
    closed by the lip: its bar stands between the two nuts, beside the way in of the one toward
    the port. The lead on it is then level with nothing of the M5's key hole, and a tie's tip
    is free to turn on either side of it."""
    w = P.TIE_BRIDGE[1]
    if has_end_lip(which):
        s1 = max(nut_s(which)) - NUT_WAY
        return s1 - w, s1
    return tuple(sorted((_from_port(which, 0.0), _from_port(which, w))))


def far_tab_s(which: str) -> float:
    """s of the solder tab further from the saddle: the lead is formed from there."""
    mid = sum(saddle_s(which)) / 2
    return max((P.SW_ROLLER_U - u for u in SW_TABS_U), key=lambda s: abs(s - mid))


def m5_s(which: str) -> float:
    """s of the bracket's M5 and its T-nut."""
    return _from_port(which, M5_T)


def key_s(which: str) -> tuple[float, float]:
    """(s0, s1) of the key in the slot mouth."""
    return tuple(sorted(_from_port(which, t) for t in KEY_T))


def entry_z(which: str, z_roller: float) -> float:
    """z at which the bracket's lead goes into the slot."""
    return _z(which, z_roller, _from_port(which, ENTRY_T))


def print_up(which: str) -> tuple[int, int, int]:
    """Every bracket prints standing on its pivot end, roller end up (the stop pad is on top)."""
    return (0, 0, -BODY_DIR[which])


def way_z(which: str, z_roller: float) -> tuple[float, float]:
    """(z0, z1) of the lead's way through the wall at the hood's corner: level with the saddle's
    bar, and from there WAY_H toward the lead's further tab, the side the cores come round from."""
    s0, s1 = saddle_s(which)
    return _span(which, z_roller, s0, s0 + WAY_H) if far_tab_s(which) > s1 else _span(which, z_roller, s1 - WAY_H, s1)


def end_lip(which: str, z_roller: float) -> Part:
    """END_LIP across the bracket's end toward mid-travel, behind the wall: from the side wall's
    outer face to the plate and from the wall to the side wall's back end, so the saddle, the
    tie and the lead on it are closed off at that end. It prints on the bed, and is part of
    the bracket's outline there: its one free corner is the side wall's own, and the other
    three lie a round's depth inside the side wall, the wall and the plate."""
    z0, z1 = _span(which, z_roller, *end_lip_s(which))
    bury = P.R_S + 0.2
    x1, y0 = XF - PLATE_T + bury, WALL_Y1 - bury
    return rprism(Plane.XY.offset(z0), [(HOOD_X0, y0), (x1, y0), (x1, SIDE_Y1), (HOOD_X0, SIDE_Y1)], P.R_S, z1 - z0)


def _tie_saddle(which: str, z_roller: float) -> Part:
    """The harness's tie saddle (params.TIE_BRIDGE) on the wall's back face, bar along X: a bar
    standing the tie's gap off the wall between two posts. The posts' undersides climb at 45
    degrees from the wall and the bar bridges the gap between them, so it prints with the
    bracket. The lead runs along the bar; a 2.5 mm tie goes through the window and round both."""
    free, w, gap, t = P.TIE_BRIDGE
    s0, s1 = saddle_s(which)
    out_y = WALL_Y1 + gap + t
    za, zb = _z(which, z_roller, s0), _z(which, z_roller, s1)            # zb: the bar's underside in print
    zc = _z(which, z_roller, s1 + gap + t + 0.5)                          # where the posts' undersides meet the wall
    post = [(WALL_Y1 - 0.5, za), (out_y, za), (out_y, zb), (WALL_Y1 - 0.5, zc)]
    bar = [(WALL_Y1 + gap, za), (out_y, za), (out_y, zb), (WALL_Y1 + gap, zb)]
    xa = SADDLE_X - free / 2
    out = rprism(Plane.YZ.offset(xa - 0.1), bar, 0.0, free + 0.2)
    for x0 in (xa - POST, xa + free):
        out += rprism(Plane.YZ.offset(x0), post, 0.0, POST)
    return out & box(HOOD_X0, XF, WALL_Y1 - 1.0, out_y + 1.0, *bracket_z(which, z_roller))


def letter_at(which: str, z_roller: float) -> tuple[float, float]:
    """(x, z) of the foot of the letter's cell: the letter stands upright between the two M2 heads."""
    zs = [z for _, z in V.switch_holes(z_roller, BODY_DIR[which])]
    return V.SW_HX - LETTER_W / 2, sum(zs) / 2 - LETTER_H / 2


def pointer_tip(z_roller: float) -> tuple[float, float]:
    """(x, z) of the arrowhead's tip."""
    return LIP_X1 - P.R_S - POINTER_IN, z_roller


def _marks(which: str, z_roller: float) -> Part:
    """Debossed MARK_DEEP in the lip's front face: an arrowhead whose tip, just inside the face's
    edge, is level with the roller (where the fin's flank holds the switch tripped), and S or
    E between the two M2 heads. The arrowhead's flanks stand at 45 degrees, so the upper one
    prints as an overhang, not a ceiling."""
    y0, y1 = LIP_Y0 - 0.5, LIP_Y0 + MARK_DEEP
    xt, zt = pointer_tip(z_roller)
    cut = rprism(Plane.XZ.offset(-y1), [(xt, zt), (xt - POINTER, zt + POINTER), (xt - POINTER, zt - POINTER)], 0.0, y1 - y0)
    xl, zl = letter_at(which, z_roller)
    for a0, b0, a1, b1 in STROKES[LETTER[which]]:
        cut += box(xl + a0, xl + a1, y0, y1, zl + b0, zl + b1)
    return cut


def _nut_trap(x: float, z: float, up_z: int) -> Part:
    """An M2 nut's trap in the wall's back face, its axis level on the bed: the hex, a corner
    toward up_z, under a roof that climbs at 45 degrees from the hex's two upright flats to a
    peak, as geom.bore's does. The four flats under and beside the nut hold it."""
    af = P.NUT_AF["M2"] + TRAP
    y0 = WALL_Y1 - nut_slot("M2")
    eave = z + up_z * hex_corner(af) / 2                     # where the upright flats end
    roof = [(x - af / 2, eave), (x + af / 2, eave), (x, eave + up_z * af / 2)]
    return hex_y(y0, WALL_Y1, x, z, af) + rprism(Plane.XZ.offset(-WALL_Y1), roof, 0.0, WALL_Y1 - y0)


def endstop_bracket(which: str, z_roller: float) -> Part:
    """The bracket of switch `which` (soft_lo, esd_lo, soft_hi, esd_hi) with its roller's axle
    at z_roller. Holds the switch on two M2 x 16 through the hood's lip and takes one M5 into
    the column's -X slot. Its shape does not change with height: it is built once and moved."""
    at_zero = _bracket_at_zero(which)
    return _with(Pos(0, 0, z_roller) * at_zero, [moved(f, dz=z_roller) for f in at_zero.fasteners])


@lru_cache(maxsize=None)
def _bracket_at_zero(which: str) -> Part:
    z_roller = 0.0
    up = print_up(which)
    z0, z1 = bracket_z(which, z_roller)
    bed = _z(which, z_roller, S_PIVOT)
    # Three outlines, each rounded on its own and lapped a round's depth into the next, so the corners where the
    # wall meets the side wall and the plate stay square: the lead's way is cut through one of them.
    hood = [(HOOD_X0, LIP_Y0), (LIP_X1, LIP_Y0), (LIP_X1, LIP_Y0 + HOOD_T), (HOOD_X0 + HOOD_T, LIP_Y0 + HOOD_T),
            (HOOD_X0 + HOOD_T, SIDE_Y1), (HOOD_X0, SIDE_Y1)]                 # the lip and the side wall
    wall = [(HOOD_X0 + HOOD_T / 2, V.SW_Y1), (WALL_X1, V.SW_Y1), (WALL_X1, WALL_Y1), (HOOD_X0 + HOOD_T / 2, WALL_Y1)]
    plate = [(XF, Y_PLATE0), (XF, Y_PLATE1), (XF - PLATE_T, Y_PLATE1), (XF - PLATE_T, WALL_Y1),
             (WALL_X1 - 2.5, WALL_Y1), (WALL_X1 - 2.5, Y_PLATE0)]            # laps the wall by 2.5
    part = rprism(Plane.XY.offset(z0), hood, P.R_S, z1 - z0)
    for outline in (wall, plate):
        part += rprism(Plane.XY.offset(z0), outline, P.R_S, z1 - z0)
    if has_end_lip(which):
        part += end_lip(which, z_roller)
    part = end_chamfers(part, "z", bed, None)
    # the key in the slot mouth: it stops the bracket turning about its one screw
    ka, kb = _span(which, z_roller, *key_s(which))
    lead_in = KEY_D + 1.0
    part += rprism(Plane.XZ.offset(-KEY_W / 2), [(XF - 1.0, ka), (XF - 1.0, kb), (XF + KEY_D, kb - lead_in),
                                                (XF + KEY_D, ka + lead_in)], 0.0, KEY_W)
    # the pad that meets the neighbour's: on the roller-end face, in the depth of the reveal
    y0, y1, depth = STOP_PAD
    part += box(XF - depth, XF, y0, y1, *_span(which, z_roller, -P.SW_STACK / 2, -S_ROLLER + 0.5))
    part += _tie_saddle(which, z_roller)

    fs = []
    head_y, nut_y = LIP_Y0, WALL_Y1 - nut_slot("M2")
    for x, z in V.switch_holes(z_roller, BODY_DIR[which]):
        part -= bore("y", LIP_Y0 - 0.1, WALL_Y1 + 0.1, x, z, P.CLR["M2"], up)
        part -= _nut_trap(x, z, up[2])
        fs.append(F("M2", (x, head_y, z), Y, M2_LEN, nut_at=nut_y - head_y, bench=True))
    z5 = _z(which, z_roller, m5_s(which))
    part -= bore("x", XF - PLATE_T - 0.1, XF + KEY_D + 0.1, 0.0, z5, P.CLR["M5"], up)
    part -= bore("x", HOOD_X0 - 0.1, HOOD_X0 + HOOD_T + 0.1, 0.0, z5, KEY_PORT_D, up)
    fs.append(F("M5", (XF - PLATE_T, 0.0, z5), X, M5_LEN, entry=(XF, 0.0, z5), tnut=P.ROLL_IN_TNUT))
    # the port stops on the plate's own face, which the end lip stands flush with
    part -= box(XF - PLATE_T, XF + 0.1, PORT_Y[0], PORT_Y[1], *port_z(which, z_roller))
    part -= box(HOOD_X0 + HOOD_T, HOOD_X0 + HOOD_T + WAY_W, V.SW_Y1 - 0.1, WALL_Y1 + 0.1, *way_z(which, z_roller))
    part -= _marks(which, z_roller)
    return _with(part, fs)


def name(which: str) -> str:
    """The part name of bracket `which`."""
    return f"endstop_{which}"


def brackets(L, at: dict[str, float] | None = None) -> dict[str, Part]:
    """The four brackets where the layout puts them, or with the rollers in `at` moved."""
    at = at or {}
    return {name(k): endstop_bracket(k, at.get(k, L.switch_z(k))) for k in ORDER}


def switches(L, push: float = 0.0) -> dict[str, Part]:
    """The four microswitches at their trip heights, each lever pushed `push` from free."""
    return {f"switch_{k}": V.switch(L.switch_z(k), b, push) for k, b in BODY_DIR.items()}


def is_switch_screw(f: F) -> bool:
    """One of the M2 x 16 that clamp a switch in its hood. Their nuts lie in the wall's back
    face and show from behind the machine, so they are bought black (the buy list says so)."""
    return f.size == "M2" and f.dir == Y and abs(f.head[0] - V.SW_HX) < 1e-6 and abs(f.head[1] - LIP_Y0) < 1e-6


# =====================================================================================
# Where each bracket can go
# =====================================================================================
def free_slot(L) -> tuple[float, float]:
    """(z0, z1) of the -X slot's free length: a reveal above the plinth deck to a reveal under
    the top plate."""
    return P.DECK_Z + P.REVEAL, L.column_h - P.TOP_PLATE_REACH - P.REVEAL


def _gap(lower: str) -> float:
    """What two neighbouring brackets keep between them, by the lower one's name: a reveal
    inside a pair, LEAD_ROOM between the lower pair and the upper pair."""
    return LEAD_ROOM if lower == "soft_lo" else P.REVEAL


def bracket_range(L, which: str) -> tuple[float, float]:
    """(lowest, highest) roller height of bracket `which`: the whole free slot, less the room
    the brackets below and above it take when they are closed up at the slot's ends, and less
    the LEAD_ROOM the two pairs keep between them for their leads to turn round in."""
    z0, z1 = free_slot(L)
    i = ORDER.index(which)
    below = sum(LENGTH + _gap(k) for k in ORDER[:i])
    above = sum(LENGTH + _gap(k) for k in ORDER[i:-1])
    to_roller = S_PIVOT if BODY_DIR[which] < 0 else S_ROLLER          # bracket's lower end -> roller
    return z0 + below + to_roller, z1 - LENGTH - above + to_roller


def pushed(L, which: str | None = None, z_roller: float | None = None) -> dict[str, float]:
    """Roller height of all four brackets with `which` slid to z_roller (the layout's heights
    if None). They cannot pass each other, so a neighbour in the way is pushed along."""
    at = {k: L.switch_z(k) for k in ORDER}
    if which is None:
        return at
    at[which] = z_roller
    i = ORDER.index(which)
    for j in range(i + 1, len(ORDER)):                     # those above: each stays its gap over the one below
        low = bracket_z(ORDER[j - 1], at[ORDER[j - 1]])[1] + _gap(ORDER[j - 1])
        at[ORDER[j]] += max(0.0, low - bracket_z(ORDER[j], at[ORDER[j]])[0])
    for j in range(i - 1, -1, -1):                         # those below
        high = bracket_z(ORDER[j + 1], at[ORDER[j + 1]])[0] - _gap(ORDER[j])
        at[ORDER[j]] -= max(0.0, bracket_z(ORDER[j], at[ORDER[j]])[1] - high)
    return at


def tnut_z(L, at: dict[str, float] | None = None) -> dict[str, float]:
    """Height of each bracket's T-nut."""
    at = at or {}
    return {k: _z(k, at.get(k, L.switch_z(k)), m5_s(k)) for k in ORDER}


def strip_gaps(L, at: dict[str, float] | None = None) -> list[tuple[float, float]]:
    """(z0, z1) of each stretch of the -X slot's mouth that its cover strip leaves open, lowest
    first: the four brackets. A lead is behind a hook before it passes its bracket's end, so a
    strip piece starts its usual gap past a bracket and lies over no lead."""
    at = at or {}
    return sorted(bracket_z(k, at.get(k, L.switch_z(k))) for k in ORDER)


# =====================================================================================
# The leads (requirement 69): a small centre-line kernel
# =====================================================================================
Vec = tuple[float, float, float]


def _add(a: Vec, b: Vec) -> Vec:
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def _sub(a: Vec, b: Vec) -> Vec:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _mul(a: Vec, k: float) -> Vec:
    return (a[0] * k, a[1] * k, a[2] * k)


def _dot(a: Vec, b: Vec) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _cross(a: Vec, b: Vec) -> Vec:
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def _unit(a: Vec) -> Vec:
    return _mul(a, 1.0 / math.sqrt(_dot(a, a)))


def _rounded(corners: list[Vec], radii: list[float]) -> list[tuple]:
    """Straight legs through `corners`, corner i rounded with an arc of radius radii[i] tangent
    to both its legs (a point on a straight leg is no corner). Pieces in order: ("line", a, b)
    and ("arc", a, b, centre). A leg shorter than the bends at its ends is an error."""
    keep = [0] + [i for i in range(1, len(corners) - 1)
                  if _dot(_unit(_sub(corners[i], corners[i - 1])), _unit(_sub(corners[i + 1], corners[i]))) < 1.0 - 1e-12]
    corners, radii = [corners[i] for i in keep] + [corners[-1]], [radii[i] for i in keep] + [0.0]
    out, cur, used = [], corners[0], 0.0
    for i in range(1, len(corners) - 1):
        u, v = _unit(_sub(corners[i], corners[i - 1])), _unit(_sub(corners[i + 1], corners[i]))
        turn = math.acos(max(-1.0, min(1.0, _dot(u, v))))
        t = radii[i] * math.tan(turn / 2)
        leg = math.dist(corners[i], corners[i - 1])
        if used + t > leg + 1e-6:
            raise ValueError(f"leg {i - 1} is {leg:.2f} long; its bends need {used + t:.2f}")
        a, b = _sub(corners[i], _mul(u, t)), _add(corners[i], _mul(v, t))
        c = _add(corners[i], _mul(_unit(_sub(v, u)), radii[i] / math.cos(turn / 2)))
        if math.dist(cur, a) > 1e-6:
            out.append(("line", cur, a))
        out.append(("arc", a, b, c))
        cur, used = b, t
    if used > math.dist(corners[-1], corners[-2]) + 1e-6:
        raise ValueError("the last leg is shorter than its bend")
    if math.dist(cur, corners[-1]) > 1e-6:
        out.append(("line", cur, corners[-1]))
    return out


def _arc_at(piece: tuple, f: float) -> Vec:
    """The point a fraction f of the way round an arc."""
    _, a, b, c = piece
    u, w = _sub(a, c), _sub(b, c)
    r = math.sqrt(_dot(u, u))
    v = _unit(_sub(w, _mul(u, _dot(w, u) / (r * r))))
    phi = f * math.acos(max(-1.0, min(1.0, _dot(u, w) / (r * r))))
    return _add(c, _add(_mul(u, math.cos(phi)), _mul(v, r * math.sin(phi))))


def _piece_length(piece: tuple) -> float:
    if piece[0] == "line":
        return math.dist(piece[1], piece[2])
    _, a, b, c = piece
    u, w = _sub(a, c), _sub(b, c)
    r2 = _dot(u, u)
    return math.sqrt(r2) * math.acos(max(-1.0, min(1.0, _dot(u, w) / r2)))


def _length(pieces: list[tuple]) -> float:
    return sum(_piece_length(q) for q in pieces)


def _points(pieces: list[tuple], step: float = 0.5) -> list[Vec]:
    """The pieces as points no further apart than step, the ends of every piece among them."""
    out = [pieces[0][1]]
    for q in pieces:
        n = max(2 if q[0] == "arc" else 1, math.ceil(_piece_length(q) / step))
        if q[0] == "line":
            out += [_add(q[1], _mul(_sub(q[2], q[1]), i / n)) for i in range(1, n + 1)]
        else:
            out += [_arc_at(q, i / n) for i in range(1, n)] + [q[2]]
    return out


def _carried(a: Vec, u: Vec, v: Vec) -> Vec:
    """Vector a after the least rotation that turns direction u into direction v."""
    w = _cross(u, v)
    s, c = math.sqrt(_dot(w, w)), _dot(u, v)
    if s < 1e-12:
        return a
    k = _mul(w, 1.0 / s)
    return _add(_add(_mul(a, c), _mul(_cross(k, a), s)), _mul(k, _dot(k, a) * (1.0 - c)))


def _beside(corners: list[Vec], across: Vec, turned: dict[int, Vec]) -> list[Vec]:
    """Corners of a line that runs beside the line through `corners`, `across` from it on the
    first leg (its length is the distance). Round a corner the offset is carried with the
    line, as a core lying beside another is; on leg j of `turned` the core rolls over to the
    offset given for that leg's end."""
    d = math.sqrt(_dot(across, across))
    a = _unit(across)
    out = [_add(corners[0], _mul(a, d))]
    for i in range(1, len(corners) - 1):
        u, v = _unit(_sub(corners[i], corners[i - 1])), _unit(_sub(corners[i + 1], corners[i]))
        a = _unit(turned.get(i - 1, a))
        b = _carried(a, u, v)
        out.append(_add(corners[i], _mul(_add(a, b), d / (1.0 + _dot(a, b)))))
        a = b
    out.append(_add(corners[-1], _mul(_unit(turned.get(len(corners) - 2, a)), d)))
    return out


# =====================================================================================
# The lead on its bracket, and its way into the slot
# =====================================================================================
R_FORM = 4 * LEAD_D                            # the two quarter turns between the tabs and the tie: formed by hand, on the
                                               # cores' free ends, where 3 x a core is allowed
LAY = 0.05                                     # drawn between a core and the bar or wall it lies on
X_WAY = HOOD_X0 + HOOD_T + LAY + LEAD_D / 2    # the cores' line inside the hood and through the wall: against the side
                                               # wall, so their turn onto the bar ends where the saddle's first post begins
Y_BAR = WALL_Y1 + P.TIE_BRIDGE[2] + P.TIE_BRIDGE[3] + LAY + LEAD_D / 2   # the pair flat on the saddle's bar
Y_RUN = V.SW_Y1 - LEAD_D - LEAD_AIR / 2        # ... and inside the hood, one core behind the other, just off the wall


@lru_cache(maxsize=1)
def _entry() -> dict[str, float]:
    """The lead's way from the mouth to a lane, the same for every bracket: straight in to X_IN,
    a quarter turn toward the lane and along the slot at once, and a second turn into the
    lane. `slope` is the angle of the leg between the two turns off square across the slot,
    `rise` how far along the slot the second corner stands from the lead's line in, `reach`
    where the lead lies along its lane, `length` the centre line from the hand-over point to
    there."""
    r, dy = LANE_Y, LANE_Y + MOUTH_Y
    lo, hi = 0.0, math.radians(80.0)
    for _ in range(60):                                    # the least slope that leaves both bends their room
        phi = (lo + hi) / 2
        lo, hi = (lo, phi) if dy / math.cos(phi) >= r * (1 + math.tan(math.pi / 4 - phi / 2)) + ENTRY_SLACK else (phi, hi)
    rise = dy * math.tan(hi)
    reach = rise + r * math.tan(math.pi / 4 - hi / 2)
    way = _rounded([(X_IN - r - HAND / 2, -MOUTH_Y, 0.0), (X_IN, -MOUTH_Y, 0.0), (X_IN, LANE_Y, rise), (X_IN, LANE_Y, reach)],
                   [0.0, r, r, 0.0])
    return {"slope": hi, "rise": rise, "reach": reach, "length": _length(way)}


def _on_bracket(which: str, z_roller: float) -> tuple[list[Vec], list[float], Vec]:
    """(corners, the radius at each, the corner behind the hooks) of the lead's centre line on
    its bracket: from the solder tab further from the saddle along the hood's inside, a quarter
    turn through the way in the wall, a quarter turn onto the tie saddle's bar, and an S across
    the bracket's back to the lead's line into the slot."""
    r = LANE_Y
    z_bar = sum(_span(which, z_roller, *saddle_s(which))) / 2
    zp = entry_z(which, z_roller)
    z_tab = _z(which, z_roller, far_tab_s(which))
    y_m = -ENTRY_LANE[which] * MOUTH_Y
    shift = math.hypot(y_m - Y_BAR, zp - z_bar)
    lo, hi = 0.0, math.acos(1.0 - shift / (2 * r))
    for _ in range(60):                                    # the S's steepest slope that leaves its two bends their room
        a = (lo + hi) / 2
        lo, hi = (a, hi) if shift / math.sin(a) >= 2 * r * math.tan(a / 2) + ENTRY_SLACK else (lo, a)
    x2 = X_IN - r - HAND - r * math.tan(lo / 2)
    x1 = x2 - shift / math.tan(lo)
    x_bar = SADDLE_X + P.TIE_BRIDGE[0] / 2                 # the end of the bar's free length: square on the bar up to here
    corners = [(X_WAY, Y_RUN, z_tab), (X_WAY, Y_RUN, z_bar), (X_WAY, Y_BAR, z_bar), (x_bar, Y_BAR, z_bar),
               (x1, Y_BAR, z_bar), (x2, y_m, zp)]
    return corners, [0.0, R_FORM, R_FORM, r, r, r], (X_IN, y_m, zp)


def hand_over(which: str, z_roller: float) -> Vec:
    """Where the piece of the lead on the bracket ends and its piece in the slot begins: on its
    straight line into the slot, just outside the column's face."""
    _, _, (x, y, z) = _on_bracket(which, z_roller)
    return (x - LANE_Y - HAND / 2, y, z)


def lead_on_bracket(which: str, z_roller: float) -> list[tuple[float, float, float]]:
    """Centre line of the two cores on the bracket, as closely spaced points on its straights
    and arcs: from the solder tab further from the saddle to hand_over(), where it heads
    straight into the slot. Up to the tie the bends are R_FORM; after it, LANE_Y."""
    corners, radii, _ = _on_bracket(which, z_roller)
    return _points(_rounded(corners + [hand_over(which, z_roller)], radii + [0.0]))


def tab_to_tie(which: str) -> float:
    """Length of the lead from its further solder tab to the middle of the tie saddle's bar
    (requirement 64): along the hood, a quarter turn, through the wall, a quarter turn, and
    along the bar."""
    far = abs(far_tab_s(which) - sum(saddle_s(which)) / 2)
    return far + (Y_BAR - Y_RUN) + (SADDLE_X - X_WAY) + (math.pi - 4) * R_FORM


# =====================================================================================
# The leads in the slot
# =====================================================================================
def lead_slot_length(L) -> float:
    """What every lead is cut to past hand_over(): enough for the upper ESD lead, set at the top
    of the slot, to reach the foot with the shortest fold and its crossing to the rear lane.
    Every other lead and setting has more to spare, and lays it as a longer fold or loop."""
    _, z1 = free_slot(L)
    e = _entry()
    return e["length"] - e["reach"] + (z1 - LENGTH + ENTRY_T - P.DECK_Z) + 2 * TURN + 2 * FOLD_MIN + _cross_extra()


def _cross_bend() -> float:
    """How far before and after its CROSS_RUN a crossing's two bends reach along the lanes."""
    return LANE_Y * math.tan(math.atan2(2 * LANE_Y, CROSS_RUN) / 2)


def _cross_extra() -> float:
    """How much longer a lead is for crossing from one lane to the other over CROSS_RUN."""
    a = math.atan2(2 * LANE_Y, CROSS_RUN)
    return 2 * LANE_Y * a + math.hypot(2 * LANE_Y, CROSS_RUN) - 4 * _cross_bend() - CROSS_RUN


def _shift_run(layers: int) -> float:
    """Length along a lane over which a leg changes depth by `layers`."""
    return 6.0 + 2 * layers * LEAD_D


def _shift_bend(layers: int) -> float:
    """How far before and after its run a change of depth's two bends reach along the lane."""
    return LANE_Y * math.tan(math.atan2(layers * LEAD_D, _shift_run(layers)) / 2)


def _turn_band(z: float, bulge: int) -> tuple[float, float]:
    """(z0, z1) over which a turn centred at z, bulging up (+1) or down (-1), crosses the T-nuts' corridor."""
    return tuple(sorted((z + bulge * TURN_IN, z + bulge * TURN_OUT)))


def _corridor(zs: dict[str, float]) -> list[tuple[float, float]]:
    """(z0, z1) of every stretch of the corridor between the lanes that is taken: each bracket's
    T-nut (params.ROLL_IN_TNUT) and its lead's way in, up to where it lies along its lane."""
    spans = []
    for k in ORDER:
        n, zp, d = _z(k, zs[k], m5_s(k)), entry_z(k, zs[k]), toward(k)
        spans.append((n - P.ROLL_IN_TNUT[0] / 2, n + P.ROLL_IN_TNUT[0] / 2))
        spans.append(tuple(sorted((zp - d * LEAD_D, zp + d * (_entry()["reach"] + SHIFT_PAD)))))
    out: list[tuple[float, float]] = []
    for a, b in sorted(spans):                             # merged where they meet
        if out and a <= out[-1][1]:
            out[-1] = (out[-1][0], max(out[-1][1], b))
        else:
            out.append((a, b))
    return out


def _legs(k: str, zp: float, foot: float, turns: list[tuple[float, int]], cross: float | None) -> list[tuple[str, float, float]]:
    """(lane, z0, z1) of each straight leg of a lead that goes in at zp, from where it lies along
    its lane to the slot's foot. Its way in crosses the corridor and is no leg (_corridor has it)."""
    lane = {-1: "front", +1: "rear"}
    side, z, out = ENTRY_LANE[k], zp + toward(k) * _entry()["reach"], []
    for zt, _ in turns:
        out.append((lane[side], min(z, zt), max(z, zt)))
        side, z = -side, zt
    if cross is not None:
        out.append((lane[side], cross, z))
        side, z = -side, cross
    return out + [(lane[side], foot, z)]


def lead_routes(L, at: dict[str, float] | None = None) -> dict[str, dict | None]:
    """How the four leads lie in the slot with the rollers at `at` (the layout's heights where
    it names none). Each lead is cut to lead_slot_length and sets off toward mid-travel. What a
    setting leaves over is laid:
    - a lower lead: up the front lane, one turn, down the rear lane to the foot (a loop). Where
      that turn would land on a bracket or overfill a lane, the turn is made lower and the rest
      lies as a fold further down the rear lane, the shortest fold that fits;
    - an upper lead: down its lane, a turn, up the other lane, a turn, down its lane again (a
      fold), as high as it fits. The upper ESD lead, whose lane is the front one, then crosses
      to the rear lane in the lowest clear stretch of the slot under its fold; where the
      brackets leave none, on its way down beside the fold. Its fold keeps a change of layer's
      room from the upper soft lead's where the slot has that room.
    A turn or a crossing passes between the lanes, so it keeps clear of every bracket's T-nut
    and of every lead's way in, and no more turns overlap than there are layers that can turn
    (TURN_LAYERS). No lane holds more than LANE_ROOM legs. The leads are laid upper soft, upper
    ESD, lower soft, lower ESD; each takes the first lay that fits in that order of preference.

    Per lead: slack (mm over a straight drop to the foot), turns ((z of the centre, +1 bulging
    up / -1 down), each a half circle of radius LANE_Y), cross (z at which a crossing starts,
    or None), legs ((lane, z0, z1)) and top (the highest point it reaches). None if no lay
    fits. This counts legs and turns; lead_in_slot gives each leg its depth, and that is
    solved for the layout's own setting (test_endstops clash-tests the cores there)."""
    zs = pushed(L) | (at or {})
    foot, top = P.DECK_Z, free_slot(L)[1]
    e = _entry()
    busy = _corridor(zs)
    bands: list[tuple[float, float]] = []
    out: dict[str, dict | None] = {}

    def clear(band: tuple[float, float], more: tuple = ()) -> bool:
        a, b = band
        if a < foot + FOOT_ROOM or b > top or any(a - LEAD_AIR < q and p < b + LEAD_AIR for p, q in busy):
            return False
        return sum(1 for p, q in (*bands, *more) if a < q and p < b) < len(TURN_LAYERS)

    def lanes(k: str, legs: list[tuple[str, float, float]]) -> bool:
        """No lane overfull: this lead, those laid, and one leg down its own lane for each still to lay."""
        legs = legs + [leg for r in out.values() if r for leg in r["legs"]]
        legs += [("front" if ENTRY_LANE[j] * toward(j) > 0 else "rear", foot, entry_z(j, zs[j]))
                 for j in ORDER if j != k and j not in out]
        cuts = sorted({z for _, a, b in legs for z in (a, b)})
        return all(sum(1 for ln, a, b in legs if ln == lane and a < (lo + hi) / 2 < b) <= LANE_ROOM
                   for lo, hi in zip(cuts, cuts[1:]) for lane in ("front", "rear"))

    def folds(k: str, back: float, highest: float, apart: bool, more: tuple = ()):
        """Folds of `back` between their turns, the upper turn under `highest`, highest first."""
        zb = min(highest, top - TURN_OUT)
        while zb - back - TURN_OUT >= foot + FOOT_ROOM:
            turns = [(zb - back, -1), (zb, +1)]
            if all(clear(_turn_band(z, b), more) for z, b in turns) and not (apart and _crowds(k, turns, out)):
                yield turns
            zb -= STEP

    def crossings(turns: list[tuple[float, int]]):
        """Where a lead can cross to the other lane after its fold: the top of each clear stretch of
        the corridor, lowest first; under the fold with room to change layer twice on the way, or
        failing that under the fold's upper turn."""
        mine = tuple(_turn_band(z, b) for z, b in turns)
        edges = [foot + FOOT_ROOM] + [z for span in busy for z in span] + [top]
        under_fold = turns[0][0] - TURN_OUT - 4 * SHIFT_PAD - _shift_run(TURN_LAYERS[0]) - _shift_run(TURN_LAYERS[-1]) - _cross_bend()
        under_turn = turns[1][0] - 2 * SHIFT_PAD - _shift_run(1) - _cross_bend()
        for limit in (under_fold, under_turn):
            for lo, hi in zip(edges[::2], edges[1::2]):
                z = min(hi - LEAD_AIR - _cross_bend(), limit)
                if z - CROSS_RUN - _cross_bend() >= lo + LEAD_AIR and clear((z - CROSS_RUN, z), mine):
                    yield z

    def lays(k: str, zp: float, slack: float):
        """(turns, cross) of every lay of lead k, in order of preference."""
        if toward(k) < 0:
            crosses = ENTRY_LANE[k] < 0
            back = (slack - 2 * TURN - (_cross_extra() if crosses else 0.0)) / 2
            if back < FOLD_MIN - 1e-6:
                return
            for apart in (True, False):
                for turns in folds(k, back, zp - e["reach"] - SHIFT_PAD + back, apart):
                    if not crosses:
                        yield turns, None
                    for cross in crossings(turns) if crosses else ():
                        yield turns, cross
            return
        low = zp + e["reach"] + SHIFT_PAD                  # the lowest a lower lead can turn: just past its way in
        zt = zp + (slack - TURN) / 2
        if zt >= low and clear(_turn_band(zt, +1)):
            yield [(zt, +1)], None
        z1 = zp + (slack - 3 * TURN) / 2 - FOLD_MIN        # a lower turn and a fold: the shortest fold first
        while z1 >= low:
            first = _turn_band(z1, +1)
            if clear(first):
                for rest in folds(k, (slack - 3 * TURN) / 2 - (z1 - zp), z1 - 2 * TURN_OUT - SHIFT_PAD, False, (first,)):
                    yield [(z1, +1)] + rest, None
            z1 -= STEP

    for k in ("soft_hi", "esd_hi", "soft_lo", "esd_lo"):
        zp = entry_z(k, zs[k])
        slack = lead_slot_length(L) - (e["length"] - e["reach"] + zp - foot)
        out[k] = None
        for turns, cross in lays(k, zp, slack):
            legs = _legs(k, zp, foot, turns, cross)
            if lanes(k, legs):
                bands += [_turn_band(z, b) for z, b in turns] + ([(cross - CROSS_RUN, cross)] if cross is not None else [])
                out[k] = {"slack": slack, "turns": turns, "cross": cross, "legs": legs,
                          "top": max([zp] + [_turn_band(z, b)[1] for z, b in turns])}
                break
    return {k: out[k] for k in ORDER}


def _crowds(k: str, turns: list[tuple[float, int]], laid: dict[str, dict | None]) -> bool:
    """True if the upper ESD lead's fold `turns` lies within a change of layer's room of the upper
    soft lead's: wholly above or below it, each lead can move out of the other's layers between
    the two folds, which is how the layout's setting is laid."""
    other = laid.get("soft_hi")
    if k != "esd_hi" or not other or len(other["turns"]) != 2:
        return False
    room = TURN_OUT + 2 * SHIFT_PAD + _shift_run(2)
    lo, hi = other["turns"][0][0] - room, other["turns"][1][0] + room
    return turns[0][0] - TURN_OUT < hi and lo < turns[-1][0] + TURN_OUT


class _Lay:
    """The corners of a lead in the slot, laid leg by leg: which lane it is in, which way it
    is going, at which depth, and from where on its present leg is straight."""

    def __init__(self, lane: int, z: float, d: int):
        self.pts: list[Vec] = []
        self.lane, self.z, self.d, self.layer = lane, z, d, LANE_LEGS - 1

    def _at(self, z: float, layer: int | None = None) -> Vec:
        return (LAYER_X[self.layer if layer is None else layer], self.lane * LANE_Y, z)

    def shift(self, to: int, z0: float | None = None, until: float | None = None) -> None:
        """Change depth to layer `to` on the leg being laid, from z0 on (as soon as its last
        bend is past, if None). Left out if the leg is too short before `until`."""
        if to == self.layer:
            return
        z0 = self.z + self.d * SHIFT_PAD if z0 is None else z0
        z1 = z0 + self.d * _shift_run(abs(to - self.layer))
        if (z0 - self.z) * self.d < SHIFT_PAD - 1e-9 or (until is not None and (until - z1) * self.d < SHIFT_PAD - 1e-9):
            return
        self.pts += [self._at(z0), self._at(z1, to)]
        self.z = z1 + self.d * _shift_bend(abs(to - self.layer))        # straight again past the run's second bend
        self.layer = to

    def turn(self, zc: float) -> None:
        """A half turn into the other lane about z = zc, bulging the way the lead is going."""
        z = zc + self.d * LANE_Y
        self.pts.append(self._at(z))
        self.lane = -self.lane
        self.pts.append(self._at(z))
        self.d, self.z = -self.d, zc

    def cross(self, z0: float) -> None:
        """Across to the other lane over CROSS_RUN, going on the same way."""
        z1 = z0 + self.d * CROSS_RUN
        self.pts.append(self._at(z0))
        self.lane = -self.lane
        self.pts.append(self._at(z1))
        self.z = z1

    def end(self, z: float) -> list[Vec]:
        return self.pts + [self._at(z)]


def _in_slot(which: str, zs: dict[str, float], routes: dict[str, dict | None]) -> list[Vec]:
    """Corners of lead `which` from behind the hooks to the slot's foot. Every lead goes in at
    the deepest layer; this is where each leg then lies in depth, so that no two leads share a
    layer where they pass, and each turn is made in a layer that can turn:
    - lower soft: stays deepest, turns, and moves up one layer once the lower ESD lead has left it;
    - lower ESD: one layer up before it passes the lower soft bracket, turns there, one more up
      on its way down;
    - upper soft: folds between the two layers that can turn, then goes to the shallowest;
    - upper ESD: two layers up past the upper soft lead's fold, back down to fold as that one
      does, up to the shallowest, and down again to cross to the rear lane, deepest."""
    r, foot, e = routes[which], P.DECK_Z, _entry()
    zp, d, side = entry_z(which, zs[which]), toward(which), ENTRY_LANE[which]
    deep, mid = TURN_LAYERS[-1], TURN_LAYERS[0]
    lay = _Lay(side, zp + d * e["reach"], d)
    turns = [z for z, _ in r["turns"]]
    out = [(X_IN, -side * MOUTH_Y, zp), (X_IN, side * LANE_Y, zp + d * e["rise"])]
    below = turns[0] - TURN_OUT - SHIFT_PAD                 # under a fold's lower turn (an upper lead's first)
    if which == "soft_hi":
        lay.turn(turns[0])
        lay.shift(mid, until=turns[1])
        lay.turn(turns[1])
        lay.shift(0, below, foot + FOOT_ROOM)
    elif which == "esd_hi":
        lay.shift(mid - 1, until=turns[0])
        other = routes.get("soft_hi")
        past = other["turns"][0][0] - TURN_OUT - SHIFT_PAD if other and other["turns"][0][0] > turns[0] else None
        lay.shift(deep, past, turns[0])
        lay.turn(turns[0])
        lay.shift(mid, until=turns[1])
        lay.turn(turns[1])
        ahead = r["cross"] + _cross_bend()                   # where the crossing's first bend begins
        lay.shift(0, below, ahead)
        lay.shift(deep, ahead + SHIFT_PAD + _shift_run(deep), ahead)
        lay.cross(r["cross"])
    else:
        if which == "esd_lo":
            lay.shift(mid, until=turns[0])
        lay.turn(turns[0])
        if len(turns) == 1:
            pair = [routes[k]["turns"][0][0] for k in ("esd_lo", "soft_lo") if routes.get(k) and len(routes[k]["turns"]) == 1]
            z0 = min(pair) - TURN_OUT - SHIFT_PAD            # under both lower leads' turns
            if which == "soft_lo":
                z0 -= _shift_run(1) + 2 * SHIFT_PAD          # ... and after the lower ESD lead has moved up
            lay.shift(lay.layer - 1, z0, foot + FOOT_ROOM)
        else:
            lay.turn(turns[1])
            lay.shift(mid if lay.layer == deep else deep, until=turns[2])
            lay.turn(turns[2])
    return out + lay.end(foot)


def lead_in_slot(L, which: str, at: dict[str, float] | None = None) -> list[tuple[float, float, float]]:
    """Corner waypoints of lead `which` from hand_over() to the slot's foot, as lead_routes lays
    it: straight in behind the hooks, into its lane, then leg by leg. Round every corner at
    LANE_Y: two corners LANE_Y past a turn's centre make its half circle."""
    zs = pushed(L) | (at or {})
    return [hand_over(which, zs[which])] + _in_slot(which, zs, lead_routes(L, zs))


def lead_length(L, which: str, at: dict[str, float] | None = None) -> float:
    """Length of lead `which` from hand_over() to the slot's foot, along its rounded centre line."""
    pts = lead_in_slot(L, which, at)
    return _length(_rounded(pts, [LANE_Y] * len(pts)))


def _core_lines(L, which: str, at: dict[str, float] | None = None) -> list[list[tuple]]:
    """The two cores of lead `which`, from the solder tab to the slot's foot, each as the pieces
    of its own centre line."""
    zs = pushed(L) | (at or {})
    corners, radii, behind = _on_bracket(which, zs[which])
    slot = _in_slot(which, zs, lead_routes(L, zs))
    line = corners + slot
    radii = radii + [LANE_Y] * len(slot)
    # In the hood the two cores stand one behind the other off the wall; from the way through the
    # wall to the lead's line in they lie one above the other (flat on the saddle's bar). The bend
    # behind the hooks is across both, so on the straight before it the pair rolls over a little,
    # square to that bend; it then comes into its lane lying flat in its layer.
    along = math.copysign(1.0, corners[1][2] - corners[0][2])        # from the tab toward the tie, along Z
    square = _cross(X, _unit(_sub(slot[1], slot[0])))
    square = square if -along * square[2] > 0 else _mul(square, -1.0)
    out = []
    for k in (+1, -1):
        offset = _beside(line, _mul(Y, k * LEAD_D / 2), {len(corners) - 1: _mul(square, k)})
        out.append(_rounded(offset, [max(q - LEAD_D / 2, 0.0) for q in radii]))
    return out


def lead_cores(L, which: str, at: dict[str, float] | None = None) -> list[list[tuple[float, float, float]]]:
    """Centre lines of the two cores of lead `which`, as it lies: closely spaced points on each
    core's own straights and arcs, from the solder tab (the one further from the saddle, for
    both) to the slot's foot. Each core is LEAD_D thick and bends no tighter than CORE_BEND
    after its tie."""
    return [_points(pieces) for pieces in _core_lines(L, which, at)]


def lead_solids(L, which: str, at: dict[str, float] | None = None) -> list[Part]:
    """The two cores of lead `which` as solids: a disc of LEAD_D swept along each centre line."""
    out = []
    for pieces in _core_lines(L, which, at):
        edges = [Edge.make_line(q[1], q[2]) if q[0] == "line" else Edge.make_three_point_arc(q[1], _arc_at(q, 0.5), q[2])
                 for q in pieces]
        wire = Wire(edges)
        out.append(sweep(Plane(origin=wire.position_at(0), z_dir=wire.tangent_at(0)) * Circle(LEAD_D / 2), path=wire))
    return out


def harness_anchors(L, at: dict[str, float] | None = None) -> dict[str, tuple[tuple[float, float, float], tuple[int, int, int], str]]:
    """{station: (position, bar direction, kind)}: each bracket's tie saddle (the bar's centre)
    and its lead port (where the lead crosses the column's face, into the slot mouth)."""
    at = at or {}
    _, _, gap, t = P.TIE_BRIDGE
    out = {}
    for k in ORDER:
        zr = at.get(k, L.switch_z(k))
        tag = k.upper().replace("_", "-")
        out[f"ES-{tag}"] = ((SADDLE_X, WALL_Y1 + gap + t / 2, sum(_span(k, zr, *saddle_s(k))) / 2), X, "tie saddle")
        out[f"EP-{tag}"] = ((XF, -ENTRY_LANE[k] * MOUTH_Y, entry_z(k, zr)), X, "lead port")
    return out


# --- this module's contribution to the machine --------------------------------------
PRINT_UP = {name(k): print_up(k) for k in ORDER}
QTY = {}
# Bought black switches: red and yellow belong to the E-stop alone. The brackets carry an S or an E.
KIND = {f"switch_{k}": "dark" for k in BODY_DIR}


def assembly_parts(L) -> dict[str, Part]:
    """The four brackets and their switches."""
    return brackets(L) | switches(L)


def print_parts(L) -> dict[str, Part]:
    """The four brackets, each its own print."""
    return brackets(L)
