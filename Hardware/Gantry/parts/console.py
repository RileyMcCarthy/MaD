"""Controls and electronics in the plinth: E-stop, RESET, power rocker and NavKey on the
front bevels; the MaD Edge board (v0.3), the host ports, the drive-side supplies, TB6600,
relay, fuses, inrush resistor, Wagos and inlet in the rear bays.

The plinth's tray() calls tray_features(qx, qy) to merge these into each tray: it adds
`add`, then cuts `cut`, and carries the returned fasteners. Everything is in the machine
frame. The bevel features are drawn in the bevel frame of vitamins_console (u = +X,
v = up the slant, w = out of the outer face): every face there is at 0 or 45 degrees to
the bed, so the 45-degree bevel prints its cut-outs, bosses and nut grooves unsupported.

    FL (-,-): power rocker (x -140), blue RESET (x -70), debossed IEC labels
    FR (+,-): NavKey (x 70) behind its printed mask and inside its printed trim ring, E-stop on
              its bought yellow legend (x 140)
    RL (-,+): MaD Edge on four bosses; two host ports, PROG (the Prop Plug's Micro-B, a
              ribbon to J1) under CTRL (the CP2102N Friend's USB-C, a lead to J4), both boards
              in the usb_block that hangs over the Edge from the rear wall, their sockets in its
              plate facing -X; the carrier with the two drive-side DC-DCs on three pads on the
              outer side wall; the frame bond
    RR (+,+): TB6600 on ribs, held by ties through four floor arches; DIN rail with K1, F1
              and F2 (nuts pressed in from the floor's underside); the inrush resistor on
              saddles; the Wago holder (junction X1) with its tie shelf; the 24 V jack in the
              jack_block over it, facing +X; louvres

The outside cables stay inside (requirement 64): each socket faces along X in a port pocket
under the lid, so its plug lies along the rear wall, and its cable turns its least bend
toward the rear wall, is tied on a saddle at its mouth and leaves through the mouth: an
open-topped notch for the brick's lead, a window its device plug threads through for each
host cable (ports()). Nothing hangs behind the machine, and a tug stops at the tie.

The harness is held here too (requirements 64, 65, 66): a tie saddle that faces every
device's terminals and can be reached from the saddle before it on the wire's least bend,
tie windows in the carrier and on the Wago holder's shelf, and the mouth saddles.
harness_anchors() gives every station's position, the bar's direction and the side the
cable lies on, so the runs and the tests read them from the parts.

Seven printed parts live here: the RL carrier, the RL usb_block and its socket plate, the RR
Wago holder and jack_block, and the NavKey's mask and trim ring.
"""

import math
from dataclasses import dataclass

from build123d import Axis, CenterArc, Face, Part, Plane, Polygon, Polyline, Pos, Rot, Wire, extrude, loft, revolve

from geom import bore, box, cyl_x, cyl_z, hex_z, rprism
from hardware import Fastener as F, tnut_length
import params as P
import vitamins_console as VC
from . import plinth
from .common import H, NX, NY, NZ, TRAP, X, Y, Z, _with  # noqa: F401

WALL = P.WALL_PANEL
FLOOR_TOP = P.FLOOR_Z0 + P.FLOOR_T            # -40
REAR_IN = P.PLINTH_HALF - WALL                # 172: rear wall inner face
XBEAM_IN = P.SEAM + WALL                      # 23.5: X-beam-side / spoke-side wall inner faces
M3_TRAP = P.NUT_AF["M3"] + TRAP               # 5.8
M3_PRESS = P.NUT_AF["M3"] + 0.1               # a floor pocket entered from below: a press fit, so the nut stays
                                              # put while the tray is turned back onto its feet
SIDE_SLOT_Z = (FLOOR_TOP + 1.6, FLOOR_TOP + 1.6 + P.NUT_H["M3"] + 0.4)   # -38.4..-35.6: side-entry M3 slots
FENCE_T, FENCE_H = 1.2, 2.0                   # locating stubs round a module on a printed carrier
TIE_SLOT = (2.0, 4.5)                         # a tie slot through a carrier: along the tie, across it
BRIDGE_SKIN = 0.2                             # one printed layer left across a bore where it meets a nut slot's or a
                                              # pocket's ceiling: the ceiling bridges whole, the screw pierces the skin


def _corner(af: float) -> float:
    """A hex nut's corner radius."""
    return af / math.sqrt(3)


def _union(parts: list[Part]) -> Part | None:
    parts = [p for p in parts if p is not None]
    if not parts:
        return None
    out = parts[0]
    for p in parts[1:]:
        out = out + p
    return out


# =====================================================================================
# Front bevels
# =====================================================================================
def _through(x: float, shape: Part) -> Part:
    """A local-frame cutter, placed at control x."""
    return VC.on_bevel(x, shape)


BEVEL_ROOF = 30.0                              # degrees off the slant: the flanks of a bore's roof (bevel_bore)
BEVEL_EASE = 0.5                               # the C0.5 round a bore's mouth on the bevel face
RING_SILL = 0.8                                # what the trim ring's key notch leaves of the wall behind it


def roof_half(d: float) -> float:
    """Half the width of the flat roof over a bore d across (bevel_bore)."""
    a = math.radians(BEVEL_ROOF)
    return d / 2 * (math.cos(a) - (1.0 - math.sin(a)) * math.tan(a))


def _roofed(d: float) -> Face:
    """(u, v) outline of a bore through the bevel: the circle up to BEVEL_ROOF above its
    middle, then its tangents there, then a flat roof level with the circle's top."""
    r = d / 2
    a = math.radians(BEVEL_ROOF)
    tu, tv, half = r * math.cos(a), r * math.sin(a), roof_half(d)
    arc = CenterArc((0.0, 0.0), r, 180.0 - BEVEL_ROOF, 180.0 + 2 * BEVEL_ROOF)
    return Face(Wire([*arc.edges(), *Polyline((tu, tv), (half, r), (-half, r), (-tu, tv)).edges()]))


def bevel_bore(d: float, w0: float, w1: float, u: float = 0.0, v: float = 0.0, ease: float = 0.0) -> Part:
    """A bore d across along w (local frame), w0..w1, that prints in the bevel. The bevel's
    inner face leans over the bay at 45 degrees, and a bore's own crown is at 45 degrees the
    other way, so where the two meet the material above the bore begins on a line with only
    air under it. Round, that line is an arch whose ends reach toward each other further and
    further each layer; no chamfer cures it, since any face that eases the lip hangs flatter
    still. So the bore is roofed: flanks that lean BEVEL_ROOF off the slant (the lip then
    steps 1.3 layers a layer, less than a square corner of two 45 degree slopes) up to a flat
    roof, whose lip is one straight bridge. `ease` chamfers the mouth at w = 0 by that much:
    without it the bore's lower lip on the bevel face is a crescent that thins to nothing."""
    cut = extrude(Plane.XY.offset(w0) * _roofed(d), amount=w1 - w0, dir=(0, 0, 1))
    if ease > 0.0:
        cut += loft([Plane.XY.offset(-ease) * _roofed(d), Plane.XY.offset(w1) * _roofed(d + 2 * (ease + w1))], ruled=True)
    return Pos(u, v, 0.0) * cut


def _key_notch(half_w: float, reach: float, floor_w: float) -> Part:
    """A notch below a bevel bore (local frame): 2 x half_w wide, down the slant to `reach`
    from the bore's centre, from the bevel face in to w = floor_w. Its sides are upright as
    printed and its end looks up, so it prints as cut. The end's lip on the bevel face is
    eased like a bore's mouth, to a level land: square, the end and the bevel face would meet
    in a ridge that thins to nothing."""
    key = [(0.0, floor_w), (-reach, floor_w), (-reach, -BEVEL_EASE), (-reach - BEVEL_EASE - 0.5, 0.5), (0.0, 0.5)]
    return rprism(Plane.YZ.offset(-half_w), key, 0.0, 2 * half_w)


def xb5_outline_r() -> float:
    """How far from its centre an XB5 hole reaches on the bevel face: the further of its
    roof's corners and its notch's, each with the eased mouth."""
    grow = (P.ESTOP_CUT_D / 2 + BEVEL_EASE) / (P.ESTOP_CUT_D / 2)
    roof = math.hypot(roof_half(P.ESTOP_CUT_D), P.ESTOP_CUT_D / 2) * grow
    notch = math.hypot(P.ESTOP_KEY_W / 2, P.ESTOP_KEY_FLAT - P.ESTOP_CUT_D / 2 + BEVEL_EASE)
    return max(roof, notch)


def _xb5_hole(x: float) -> Part:
    """Harmony XB5 dia-22.5 hole (bevel_bore) with Schneider's anti-rotation notch, 3.2 wide to
    24.1 from the hole's far side, right through the wall: the head's lug then fits whatever
    its length. The notch points DOWN the slant, so the head goes in with its lug down. Up
    the slant it would part the roof's lip in two, each half held at one end only; down it
    opens the bore's floor, where nothing hangs."""
    c = bevel_bore(P.ESTOP_CUT_D, -WALL - 0.5, 0.5, ease=BEVEL_EASE)
    c += _key_notch(P.ESTOP_KEY_W / 2, P.ESTOP_KEY_FLAT - P.ESTOP_CUT_D / 2, -WALL - 0.5)
    return _through(x, c)


def navkey_slot_w() -> tuple[float, float]:
    """The M2 nut slot's w range: its outer face NAVKEY_SLOT_SKIN under the bevel face."""
    top = -P.NAVKEY_SLOT_SKIN
    return top - P.NAVKEY_NUT_SLOT[1], top


def navkey_key() -> tuple[float, float, float, float]:
    """(u0, u1, v0, v1) of the notch under the dial's cut-out that takes the trim ring's lower
    prong: NAVKEY_RING_KEY down the slant from the circle. It is cut from
    the bevel face (_key_notch) and stops RING_SILL short of the inner one, so the wall stays
    shut behind it."""
    kw, kd = P.NAVKEY_RING_KEY
    r = P.NAVKEY_CUT_D / 2
    return -kw / 2, kw / 2, -r - kd, -math.sqrt(r * r - kw * kw / 4)


NAVKEY_CLEAR = 1.0                             # a boss's rail stands this far off the dial's cut-out
NAVKEY_RAIL = 1.2                              # the rail that joins a side's two bosses, outboard of the cut-out
NAVKEY_BOSS_OUT = P.NAVKEY_CUT_D / 2 + NAVKEY_CLEAR + NAVKEY_RAIL    # 20.2: every boss's outboard face, |u|
NAVKEY_GROOVE = 4.8                            # the nut's groove beyond that face: an M2 nut is 4.62 corner to corner
NAVKEY_FOOT = 0.5                              # a rail's foot this far into the front wall
NAVKEY_NUT_WALL = 0.8                          # the least of a boss between a nut's slot and the boss's own faces


def navkey_boss(s: int, board: str = P.NAV_BOARD) -> list[tuple[float, float]]:
    """(u, v) outline of the rail and lower boss on the side s (+1 = +u) of the dial. Nothing
    can start on the underside of the bevel, which leans over the bay at 45 degrees, so the
    two bosses stand on a rail that comes up the slant from the front wall: full width up to
    the lower boss, NAVKEY_RAIL wide past the cut-out and on up the upper boss's outboard
    side (navkey_upper widens it to that boss). Its outboard face is straight, where the nuts'
    grooves open. The lower boss's inboard top corner gives way to the cut-out's clearance,
    and no further: the nut's slot stays under the boss."""
    bd = P.NAVKEY_BOSS[0]
    hu, hv = (d / 2 for d in P.NAV_HOLES[board])
    out, rail, inner, top = NAVKEY_BOSS_OUT, NAVKEY_BOSS_OUT - NAVKEY_RAIL, hu - bd / 2, -hv + bd / 2
    foot = (-REAR_IN - NAVKEY_FOOT - P.CTRL_YZ[0]) * math.sqrt(2.0) - WALL - P.NAVKEY_BOSS[1]   # in the front wall
    ease = max(0.0, (P.NAVKEY_CUT_D / 2 + NAVKEY_CLEAR) * math.sqrt(2.0) - (inner - top))
    pts = [(inner, foot), (out, foot), (out, hv + bd / 2), (rail, hv + bd / 2), (rail, top), (inner + ease, top),
           (inner, top - ease)]
    return [(s * u, v) for u, v in pts]


def navkey_upper(s: int, board: str = P.NAV_BOARD) -> tuple[list[tuple[float, float]], float]:
    """The upper boss on the side s: ((u, v) outline of the block it is cut from, k). The
    block is the boss's width from the lower boss's top to its own; it keeps what lies on or
    over the plane s * u + (v + w) / sqrt 2 = k. That plane leans 45 degrees toward the dial
    as printed, level front to back, so each layer of the boss starts on the rail's side of
    the one below, and it meets the boss's face square in plan: a plane through the w axis
    would meet it at an acute corner on every layer. k keeps NAVKEY_NUT_WALL under the nut's
    slot, and stands NAVKEY_CLEAR off the cut-out where the two allow."""
    bd, gw = P.NAVKEY_BOSS[0], P.NAVKEY_NUT_SLOT[0]
    hu, hv = (d / 2 for d in P.NAV_HOLES[board])
    rail, inner = NAVKEY_BOSS_OUT - NAVKEY_RAIL, hu - bd / 2
    sq = math.sqrt(0.5)
    clear = (P.NAVKEY_CUT_D / 2 + NAVKEY_CLEAR) * math.sqrt(1.5) - WALL * sq           # at the boss's root, w = -WALL
    slot = hu - _corner(gw) - 0.2 + (hv - gw / 2 + navkey_slot_w()[0]) * sq - NAVKEY_NUT_WALL * math.sqrt(2.0)
    block = [(inner, -hv + bd / 2), (rail, -hv + bd / 2), (rail, hv + bd / 2), (inner, hv + bd / 2)]
    return [(s * u, v) for u, v in block], min(clear, slot)


def _navkey_bosses(s: int, board: str) -> Part:
    """One side's bosses, rail and all, in the machine frame."""
    bh = P.NAVKEY_BOSS[1]
    base = Plane.XY.offset(-WALL - bh)
    block, k = navkey_upper(s, board)
    x, z, far = P.NAVKEY_X, P.CTRL_YZ[1], 300.0
    over = rprism(Plane.XZ, [(x + s * (k + far), z - far), (x + s * far, z - far), (x + s * far, z + far),
                           (x + s * (k - far), z + far)], 0.0, far)                  # s (x - x0) + (z - z0) >= k
    return _through(x, rprism(base, navkey_boss(s, board), 0.0, bh + 0.5)) + (_through(x, rprism(base, block, 0.0, bh + 0.5)) & over)


def _navkey_features(board: str = P.NAV_BOARD) -> tuple[Part, Part]:
    """Dia-36 cut-out (bevel_bore) with a C0.5 outside and the trim ring's key notch under it
    (navkey_key); the dial board's four bosses,
    NAVKEY_BOSS[1] high, on the inner face (navkey_boss, navkey_upper), with M2 side-entry nut
    slots, open outboard along u: each nut is laid in the groove beside its boss and slid
    under it. The bore stops NAVKEY_SKIN under the outer face and the slot NAVKEY_SLOT_SKIN
    under it, so the visible face stays whole over both."""
    d, (_, bh) = P.NAVKEY_CUT_D, P.NAVKEY_BOSS
    cut = bevel_bore(d, -WALL - 0.5, 0.5, ease=BEVEL_EASE)
    ku0, ku1, kv0, _ = navkey_key()
    cut += _key_notch((ku1 - ku0) / 2, -kv0, -WALL + RING_SILL)
    inside = box(-P.PLINTH_HALF, P.PLINTH_HALF, -REAR_IN - NAVKEY_FOOT, 0.0, P.FLOOR_Z0, P.WALL_TOP)
    add = _union([_navkey_bosses(s, board) for s in (-1, 1)]) & inside    # 0.5 into the bevel; its foot ends in the front wall
    gw = P.NAVKEY_NUT_SLOT[0]
    w0, w1 = navkey_slot_w()
    for hu, hv in VC.navkey_holes(board):
        s = 1 if hu > 0 else -1
        cut += bevel_bore(P.CLR["M2"], -WALL - bh - 0.1, -P.NAVKEY_SKIN, hu, hv)
        u0, u1 = sorted((hu - s * (_corner(gw) + 0.2), s * (NAVKEY_BOSS_OUT + NAVKEY_GROOVE)))
        cut += VC.lbox(u0, u1, hv - gw / 2, hv + gw / 2, w0, w1)
    return add, _through(P.NAVKEY_X, cut)


def _rocker_cut() -> Part:
    cu, cv = P.ROCKER_CUT
    pu, pv = P.ROCKER_POCKET
    c = VC.lbox(-cu / 2, cu / 2, -cv / 2, cv / 2, -WALL - 0.5, 0.5)
    c += VC.lbox(-pu / 2, pu / 2, -pv / 2, pv / 2, -WALL - 0.5, -P.ROCKER_WALL)
    return _through(P.ROCKER_X, c)


STROKE = 0.8                                   # glyph line width: two lines of a 0.4 nozzle
DEBOSS = 0.4                                   # ... and depth: two layers, so a stroke's ceiling hangs no further
ARROW_LEN, ARROW_END = 1.4, 0.4                # the RESET arrow's head: its length, and its square end (one line: up the
                                               # 45 degree bevel that is over a layer between its two sides)


def _ring(d: float, u: float, v: float) -> Part:
    return VC.lcyl(d, -DEBOSS, 0.5, u, v) - VC.lcyl(d - 2 * STROKE, -DEBOSS - 0.1, 0.6, u, v)


def _label_power(v: float) -> Part:
    """IEC 60417-5007/5008 'I' and 'O', LABEL_CAP_H tall, debossed DEBOSS."""
    h = P.LABEL_CAP_H
    bar = VC.lbox(-3.0 - STROKE / 2, -3.0 + STROKE / 2, v - h / 2, v + h / 2, -DEBOSS, 0.5)
    return bar + _ring(h, 1.5, v)


def _label_reset(v: float) -> Part:
    """A circular arrow (re-arm), LABEL_CAP_H tall, debossed DEBOSS."""
    h = P.LABEL_CAP_H
    arc = _ring(h, 0.0, v) - VC.lbox(0.0, h, v, v + h, -1.0, 1.0)      # a quarter open at top-right
    r = (h - STROKE) / 2                                                # the arc's mid-line radius
    # The head's inner barb stops at the stroke's inner edge: one inside the ring would close the
    # island there into a land that narrows to nothing under the ring's top. Its point is cut
    # square, ARROW_END wide: the head's upper side faces down and its lower side's lip on the
    # bevel face is a slope's last layers, and at a sharp point the two would share a layer.
    tip = extrude(Plane.XY.offset(-DEBOSS) * Polygon((0.0, v + r - STROKE / 2), (0.0, v + r + 0.9),
                                                       (ARROW_LEN, v + r + ARROW_END / 2), (ARROW_LEN, v + r - ARROW_END / 2),
                                                       align=None), amount=DEBOSS + 0.5, dir=(0, 0, 1))   # whatever the winding
    return arc + tip


def _front_features(qx: int) -> tuple[Part | None, Part | None, list[F]]:
    if qx > 0:                                             # FR: NavKey, E-stop, their tie saddles
        add, cut = _navkey_features()
        cut += _xb5_hole(P.ESTOP_X)
        return _union([add] + _saddles("FR")), cut, []
    cut = _rocker_cut() + _xb5_hole(P.RESET_X)           # FL: rocker, RESET, labels, their tie saddles
    bezel = P.ROCKER_BEZEL[1] / 2
    cut += _through(P.ROCKER_X, _label_power(bezel + 3.0 + P.LABEL_CAP_H / 2))
    cut += _through(P.RESET_X, _label_reset(P.XB5_BEZEL_D / 2 + 2.0 + P.LABEL_CAP_H / 2))
    return _union(_saddles("FL")), cut, []


@dataclass(frozen=True)
class BevelScrew:
    """A screw on the 45-degree bevel axis, which hardware.Fastener (axis directions only)
    can't draw yet: head bearing-face centre, unit direction head -> tip, length, the hex
    nut's near face this far along the shank, and the washer under its head."""
    size: str
    head: tuple[float, float, float]
    dir: tuple[float, float, float]
    length: float
    nut_at: float
    before: tuple[str, ...] = ()
    washer: str = ""


NAVKEY_PCB_BACK = VC.NAVKEY_PCB_W - P.NAVKEY_PCB[2]                   # -7.2: the washers lie on the board's back
NAVKEY_HEAD_W = NAVKEY_PCB_BACK - P.NAVKEY_WASHER[2]                  # -7.5: the screw heads bear on them
NAVKEY_WASHER = "M2 washer, ISO 7089"


def bevel_screws(qx: int, qy: int) -> list[BevelScrew]:
    """The NavKey's four M2 x 6, each on a washer (the board's holes are 3 mm), in from the
    PCB side through the board and the mask into the side-entry nuts."""
    if (qx, qy) != (1, -1):
        return []
    d = tuple(VC.N_OUT)
    return [BevelScrew("M2", VC.bevel_point(P.NAVKEY_X, hu, hv, NAVKEY_HEAD_W), d, P.NAVKEY_SCREW_L,
                       nut_at=navkey_slot_w()[0] - NAVKEY_HEAD_W, before=("lid_fr",), washer=NAVKEY_WASHER)
            for hu, hv in VC.navkey_holes()]


def navkey_mask_local() -> Part:
    """The NavKey's mask in the bevel frame, lying on w = 0..its thickness: a plate the size
    of the board, clamped between the bosses and the board by the same four screws, with a
    bore just over the dial. The cut-out's clearance round the dial then shows the mask, not
    the bare board (requirement 50), and the bore centres the dial in the cut-out (an M2 in
    the board's 3 mm hole leaves 0.5 mm of play). Prints flat."""
    a, b, _ = P.NAVKEY_PCB
    t, bore_d = P.NAVKEY_MASK
    m = rprism(Plane.XY, [(-a / 2, -b / 2), (a / 2, -b / 2), (a / 2, b / 2), (-a / 2, b / 2)], P.R_S, t)
    m -= VC.lcyl(bore_d, -0.1, t + 0.1)
    for hu, hv in VC.navkey_holes():
        m -= VC.lcyl(P.CLR["M2"], -0.1, t + 0.1, hu, hv)
    return m


def navkey_mask() -> Part:
    """The mask where it sits: on the board's face, under the bosses."""
    return VC.on_bevel(P.NAVKEY_X, Pos(0.0, 0.0, VC.NAVKEY_PCB_W) * navkey_mask_local())


RING_PRONG = WALL - RING_SILL - 0.2             # 2.0: a prong's reach into the wall, 0.2 short of the key notch's floor
RING_PRONG_MIN = 1.0                           # a corner prong ends where its pocket is this deep beyond the circle
RING_RIB_LEAD = 0.6                            # a prong is this far in before its rib bites
RING_NIP = P.CLOSURE_RIB[2] / 2                # 0.1: how far each rib's crest stands into the face it bears on, as drawn
RING_FIT_BAND = 2 * RING_NIP                   # so the press takes the cut-out's span up the slant and the ring's own, each
                                               # 0.1 out either way: at the loose end the crests still touch, at the tight
                                               # end the ribs are crushed whole and the prongs' own faces arrive


def ring_prongs() -> dict[str, tuple[list[tuple[float, float]], tuple[float, float, int]]]:
    """The trim ring's three prongs in the bevel frame: name -> ((u, v) outline before the
    dial's circle is bored through it, (u, v of its crush rib's root, the way the rib points
    along v)). Two stand in the corners the cut-out's flat roof leaves beyond its circle, one
    in the key notch under it (navkey_key). A rib on each roof face and one on the lower
    prong's underside bear up the slant against down it, so the ring is pressed in and held
    by the three. The faces that carry a rib stand the rib's height less RING_NIP off the
    tray; every other face of a prong stands the rib's whole height off it."""
    rh = P.CLOSURE_RIB[2]
    gap = rh - RING_NIP
    r = P.NAVKEY_CUT_D / 2
    ri, top = r - rh, r - gap                                                # the flanks' line; the roof faces' line
    lean = math.radians(BEVEL_ROOF)
    ra = r + RING_PRONG_MIN
    a0 = lean + math.acos(ri / ra)                                           # where the flank is RING_PRONG_MIN off the circle
    corner = (roof_half(2 * ri) - (top - ri) * math.tan(lean), top)          # the flank's line, carried up to the roof face
    end = (math.sqrt(ra * ra - top * top), top)                              # ... and where the roof is
    out = {}
    for name, s in (("left", -1), ("right", 1)):
        pts = [(0.0, 0.0), (ra * math.cos(a0), ra * math.sin(a0)), corner, end]
        out[name] = ([(s * u, v) for u, v in pts], (s * (corner[0] + end[0]) / 2, top, 1))
    u0, u1, v0, v1 = navkey_key()
    out["lower"] = ([(u0 + rh, v0 + gap), (u1 - rh, v0 + gap), (u1 - rh, v1 + 1.0), (u0 + rh, v1 + 1.0)], (0.0, v0 + gap, -1))
    return out


def navkey_ring_local(seated: bool = False) -> Part:
    """The NavKey's trim ring in the bevel frame, its back on w = 0: a flat ring on the bevel
    face, bored the cut-out's own circle, wide enough to cover the cut-out's flat roof and its
    corners, so the dial sits in a round opening as the E-stop and the RESET sit in their
    bezels. Three prongs on its back press into the cut-out (ring_prongs): no glue, no screw,
    and it goes on from the front at any time. Its bore is flush with the cut-out's, which
    leaves the dial the cut-out's own clearance. As printed each rib is CLOSURE_RIB high;
    `seated`, its crest is flat on the face that crushed it (RING_NIP of it gone)."""
    od, t = P.NAVKEY_RING
    r, ro, c = P.NAVKEY_CUT_D / 2, od / 2, P.C_FOOT
    rw, _, rh = P.CLOSURE_RIB
    lap = 0.5                                                                # drawn into the bore, which is cut last
    ring = revolve(Plane.XZ * Polygon((r - lap, 0.0), (ro, 0.0), (ro, t - c), (ro - c, t), (r + c, t), (r - lap, t - c - lap),
                                      align=None), Axis.Z)
    crest = RING_NIP / rh * rw / 2 if seated else 0.0                         # half the flat a crushed rib ends in
    high = rh - RING_NIP if seated else rh
    for pts, (ur, vr, sv) in ring_prongs().values():
        ring += rprism(Plane.XY.offset(-RING_PRONG), pts, 0.0, RING_PRONG + 0.1)
        rib = [(ur - rw / 2, vr - sv * 0.1), (ur + rw / 2, vr - sv * 0.1), (ur + crest, vr + sv * high), (ur - crest, vr + sv * high)]
        ring += rprism(Plane.XY.offset(-RING_PRONG + RING_RIB_LEAD), rib[:4 if seated else 3], 0.0, RING_PRONG - RING_RIB_LEAD + 0.1)
    return ring - VC.lcyl(2 * r, -RING_PRONG - 1.0, t + 1.0)


def navkey_ring() -> Part:
    """The trim ring where it sits, pressed home: on the bevel's outer face, round the dial."""
    return VC.on_bevel(P.NAVKEY_X, navkey_ring_local(seated=True))


def navkey_ring_print() -> Part:
    """The trim ring as it prints: its visible face on the bed, its prongs up."""
    return Pos(0.0, 0.0, P.NAVKEY_RING[1]) * Rot(180.0, 0.0, 0.0) * navkey_ring_local()


# =====================================================================================
# Rear bays
# =====================================================================================
def _corbel(depth: float, ztop: float, zflat: float) -> list[tuple[float, float]]:
    """(out of the wall, z) section of a pad on a wall's inner face: 0.5 into the wall, flat
    from ztop down to zflat on its face, and under that a slope that falls back to the wall
    at 45 degrees, so every layer of it starts on the wall."""
    return [(-0.5, ztop), (depth, ztop), (depth, zflat), (0.0, zflat - depth), (-0.5, zflat - depth)]


def _wall_pad(x0: float, x1: float, ztop: float, zflat: float, y_face: float, depth: float, inward: int) -> Part:
    """A pad on a wall's inner face (y = y_face), spanning x0..x1: a _corbel."""
    pts = [(y_face + inward * n, z) for n, z in _corbel(depth, ztop, zflat)]
    return rprism(Plane.YZ.offset(x0), pts, 0.0, x1 - x0)


def _side_nut_boss(x: float, y: float, top: float, head_z: float, length: float, s: int,
                   before: tuple[str, ...]) -> tuple[Part, list[Part], F]:
    """A boss from the floor to `top` under an M3 driven down from head_z, its nut slid into a
    side slot near the floor that opens toward s (+1 = +Y): round (EDGE_BOSS_D) behind the
    screw and square toward the slot's mouth, a cheek each side of the whole nut, so the
    slot's roof is a bridge from cheek to cheek right to the mouth."""
    r = P.EDGE_BOSS_D / 2
    mouth = y + s * (_corner(M3_TRAP) + 0.3)
    add = (cyl_z(FLOOR_TOP - 0.5, top, x, y, P.EDGE_BOSS_D) + box(x - r, x + r, *sorted((y, mouth)), FLOOR_TOP - 0.5, top)) \
        & box(x - r, x + r, *sorted((y - s * r, mouth)), FLOOR_TOP - 0.5, top)       # flat at the mouth
    roof = SIDE_SLOT_Z[1]
    cuts = [cyl_z(P.FLOOR_Z0 - 0.1, roof, x, y, P.CLR["M3"]),         # the slot's roof is bridged whole: the screw
            cyl_z(roof + BRIDGE_SKIN, top + 0.1, x, y, P.CLR["M3"]),  # pierces one layer of it
            hex_z(*SIDE_SLOT_Z, x, y, M3_TRAP),                       # the slot's back fits the nut's corner, so the
            box(x - M3_TRAP / 2, x + M3_TRAP / 2, *sorted((y, mouth + s * 0.1)), *SIDE_SLOT_Z)]   # boss is whole behind it
    f = F("M3", (x, y, head_z), NZ, length, nut_at=head_z - SIDE_SLOT_Z[1] + 0.05, side_nut=True, before=before)
    return add, cuts, f


# --- stroke glyphs for the rear-wall port labels ------------------------------------------------
GLYPH_W, GLYPH_GAP = 2.5, 1.0                 # cap width and letter gap (LABEL_CAP_H tall, STROKE wide)
_L, _R, _B, _T, _M = STROKE / 2, GLYPH_W - STROKE / 2, STROKE / 2, P.LABEL_CAP_H - STROKE / 2, P.LABEL_CAP_H / 2
GLYPHS = {   # centre-line strokes in (a across, b up); a diagonal (R's leg, V's two) as (a0, b0, a1, b1, "d")
    "C": [(_L, _T, _R, _T), (_L, _B, _R, _B), (_L, _B, _L, _T)],
    "T": [(_L - STROKE / 2, _T, _R + STROKE / 2, _T), (GLYPH_W / 2, _B, GLYPH_W / 2, _T)],
    "R": [(_L, _B, _L, _T), (_L, _T, _R, _T), (_R, _M, _R, _T), (_L, _M, _R, _M), (1.1, _M, _R, 0.0, "d")],
    "L": [(_L, _B, _L, _T), (_L, _B, _R, _B)],
    "P": [(_L, _B, _L, _T), (_L, _T, _R, _T), (_R, _M, _R, _T), (_L, _M, _R, _M)],
    "O": [(_L, _B, _L, _T), (_R, _B, _R, _T), (_L, _T, _R, _T), (_L, _B, _R, _B)],
    "G": [(_L, _T, _R, _T), (_L, _B, _L, _T), (_L, _B, _R, _B), (_R, _B, _R, _M), (1.4, _M, _R, _M)],
    "2": [(_L, _T, _R, _T), (_R, _M, _R, _T), (_L, _M, _R, _M), (_L, _B, _L, _M), (_L, _B, _R, _B)],
    "4": [(_L, _M, _L, _T), (_L, _M, _R, _M), (_R, _B, _R, _T)],
    "V": [(_L, P.LABEL_CAP_H, GLYPH_W / 2, 0.0, "d"), (_R, P.LABEL_CAP_H, GLYPH_W / 2, 0.0, "d")],
}


def _glyph_strokes(ch: str) -> list[list[tuple[float, float]]]:
    """Each stroke of a glyph as a closed (a, b) outline: axis strokes are STROKE-wide bars
    that run STROKE/2 past their ends (so corners overlap whole, no slivers); a diagonal is
    a parallelogram with level ends, on the cap line or inside the bar it starts from, and
    on the baseline."""
    out = []
    h = STROKE / 2
    for st in GLYPHS[ch]:
        a0, b0, a1, b1 = st[:4]
        if len(st) == 5:
            dx = STROKE / 2 * math.hypot(a1 - a0, b1 - b0) / abs(b1 - b0)     # half-width along a at a level cut
            out.append([(a0 - dx, b0), (a0 + dx, b0), (a1 + dx, b1), (a1 - dx, b1)])
            continue
        lo_a, hi_a = sorted((a0, a1))
        lo_b, hi_b = sorted((b0, b1))
        out.append([(lo_a - h, lo_b - h), (hi_a + h, lo_b - h), (hi_a + h, hi_b + h), (lo_a - h, hi_b + h)])
    return out


def rear_label(text: str, x_start: float, z_mid: float) -> Part:
    """`text` debossed DEBOSS into the rear wall's outer face (y = PLINTH_HALF), read from
    behind: it runs toward -X from x_start, LABEL_CAP_H tall, centred on z_mid."""
    y = P.PLINTH_HALF
    pieces = []
    for k, ch in enumerate(text):
        a_off = k * (GLYPH_W + GLYPH_GAP)
        for outline in _glyph_strokes(ch):
            pts = [(x_start - (a_off + a), z_mid - P.LABEL_CAP_H / 2 + b) for a, b in outline]
            pieces.append(rprism(Plane.XZ.offset(-(y + 0.5)), pts, 0.0, 0.5 + DEBOSS))
    return _union(pieces)


def label_extent(text: str) -> float:
    return len(text) * GLYPH_W + (len(text) - 1) * GLYPH_GAP


LABEL_X = -122.0                               # the host ports' labels start here, on the viewer's left of their mouths
JACK_LABEL_GAP = 2.0                           # '24V' this far beside its mouth


# --- the RL carrier ------------------------------------------------------------------------------
CARRIER_PAD_W = 10.0                          # a wall pad's width along the wall
CARRIER_SKIN = 1.6                            # pad skin between the carrier's back and the nut slot
CARRIER_SCREW_L = 8.0                         # M3 x 8: plate 3 + skin 1.6 + nut 2.4, its tip inside the pad
STUB_LEG = 2.0                                # each leg of a corner stub, along the module's edge
CARRIER_MODULES = {"dcdc_12v": (P.RL_DCDC_12V_YZ, P.DCDC_12V), "dcdc_5v": (P.RL_DCDC_5V_YZ, P.DCDC_5V)}


def _module_rects() -> dict[str, tuple[float, float, float, float]]:
    """Footprints (y0, y1, z0, z1) of the carrier's two modules on its face."""
    return {name: (c[0] - l / 2, c[0] + l / 2, c[1] - h / 2, c[1] + h / 2) for name, (c, (l, _, h)) in CARRIER_MODULES.items()}


def dcdc_pin_x(name: str) -> float:
    """x of a DC-DC's pin row: DCDC_PIN_ROW in from its marked face, which faces away from the
    carrier."""
    return VC.CARRIER_X + CARRIER_MODULES[name][1][1] - P.DCDC_PIN_ROW


def carrier_tie_slots() -> dict[str, list[tuple[float, float, float, float]]]:
    """(y0, y1, z0, z1) of each module's two tie slots. A DC-DC's tie runs along its length
    (its pins fill the top edge), through a slot just past each end."""
    a, b = TIE_SLOT
    c = P.DCDC_FENCE_CLR
    out = {}
    for name, (y0, y1, z0, z1) in _module_rects().items():
        zm = (z0 + z1) / 2
        out[name] = [(y0 - c - a, y0 - c, zm - b / 2, zm + b / 2), (y1 + c, y1 + c + a, zm - b / 2, zm + b / 2)]
    return out


def _corner_stubs(rect, leg: float, clr: float) -> list[Part]:
    """L-shaped stubs at a module's four corners, `clr` off it, standing FENCE_H off the
    carrier's face: they locate it along and across the wall, carry it while its tie is
    closed, and leave the middle of every edge free (pins, ties)."""
    y0, y1, z0, z1 = rect
    t = FENCE_T
    xa, xb = VC.CARRIER_X - 0.5, VC.CARRIER_X + FENCE_H
    out = []
    for yc, sy in ((y0 - clr, -1), (y1 + clr, 1)):
        for zc, sz in ((z0 - clr, -1), (z1 + clr, 1)):
            out.append(box(xa, xb, yc, yc + sy * t, zc - sz * leg, zc + sz * t))
            out.append(box(xa, xb, yc - sy * leg, yc + sy * t, zc, zc + sz * t))
    return out


def carrier_tab() -> tuple[float, float, float, float]:
    """(y0, y1, z0, z1) of the tab above the plate's top edge that carries CAR-1's window:
    RL_CARRIER_TAB, its middle a window's clear length and a forming bend behind the 12 V
    module's last pin. A wire that comes along the rear wall and turns south along the top
    edge is straight again by there; it turns down onto the 12 V module's pins. (The 5 V
    module stands under that turn: its wires are tied on the rear wall, at RL-N4.)"""
    w, h = P.RL_CARRIER_TAB
    z1 = P.RL_CARRIER_YZ[3]
    last_pin = max(VC.dcdc_pin_y(P.RL_DCDC_12V_YZ[0]).values())
    yc = last_pin + P.TIE_WINDOW_CLEAR + P.LEAD_FORM[0.34] + P.TIE_EASE
    return yc - w / 2, yc + w / 2, z1, z1 + h


def carrier_windows() -> dict[str, tuple[float, float, float, float]]:
    """(y0, y1, z0, z1) of the carrier's harness tie window, params.TIE_WEB in from the edge
    its cable lies along (the plate stands off the wall, so the tie closes behind it): CAR-1
    in the tab over the top edge, above the DC-DCs' pins: a wire runs along the edge and
    turns down onto its pin."""
    slot, _, gap, _ = P.TIE_BRIDGE
    ty0, ty1, _, top = carrier_tab()
    return {"CAR-1": ((ty0 + ty1 - slot) / 2, (ty0 + ty1 + slot) / 2, top - P.TIE_WEB - gap, top - P.TIE_WEB)}


def rl_carrier() -> Part:
    """The RL carrier: a 3 mm plate (R4 corners) in the plane of the bay's outer side wall,
    screwed to three wall pads. On its +X face it carries the two DC-DCs with their pins up,
    each located by corner stubs and held by one zip tie through two slots (the plate stands
    RL_CARRIER_PAD off the wall, so a tie closes behind it). A tie window in a tab over the
    top edge holds the harness (carrier_windows). The modules are tied on at the bench; the
    carrier then goes onto the wall. It hangs clear of the floor strip. Prints flat, stubs up."""
    y0, y1, z0, z1 = P.RL_CARRIER_YZ
    xb, xf = VC.CARRIER_BACK_X, VC.CARRIER_X
    plate = rprism(Plane.YZ.offset(xb), [(y0, z0), (y1, z0), (y1, z1), (y0, z1)], P.R_M, P.RL_CARRIER_T)
    ty0, ty1, _, top = carrier_tab()
    root = z1 - P.R_M - 1.0                                               # rooted below the plate's corner round
    plate = plate + rprism(Plane.YZ.offset(xb), [(ty0, root), (ty1, root), (ty1, top), (ty0, top)], P.R_S,
                           P.RL_CARRIER_T)
    for rect in _module_rects().values():
        for stub in _corner_stubs(rect, STUB_LEG, P.DCDC_FENCE_CLR):
            plate = plate + stub
    cuts = [slot for slots in carrier_tie_slots().values() for slot in slots] + list(carrier_windows().values())
    for cy0, cy1, cz0, cz1 in cuts:
        plate = plate - box(xb - 0.1, xf + 0.1, cy0, cy1, cz0, cz1)
    for y, z in P.RL_CARRIER_SCREWS_YZ:
        plate = plate - cyl_x(xb - 0.1, xf + 0.1, y, z, P.CLR["M3"])
    return plate


def carrier_pads() -> list[tuple[float, float, float, float]]:
    """(y0, y1, z flat bottom, z top) of the carrier's wall pads: one per column of screws."""
    cols: dict[float, list[float]] = {}
    for y, z in P.RL_CARRIER_SCREWS_YZ:
        cols.setdefault(y, []).append(z)
    return [(y - CARRIER_PAD_W / 2, y + CARRIER_PAD_W / 2, min(zs) - 4.5, max(zs) + 5.0) for y, zs in cols.items()]


def _carrier_mounts() -> tuple[list[Part], list[Part], list[F]]:
    """Pads on the outer side wall's inner face (flat-topped, a 45-degree slope back to the wall
    underneath, so they print with the tray). Each M3 x 8 goes in from the bay through the plate and a CARRIER_SKIN
    skin into a nut slid into a slot from the pad's -Y side (flats up and down, so it cannot
    turn), and stops inside the pad: nothing reaches the plinth's outer face."""
    xw, xb, xf = VC.CARRIER_WALL_X, VC.CARRIER_BACK_X, VC.CARRIER_X
    slot = (xb - CARRIER_SKIN - P.NUT_H["M3"] - 0.4, xb - CARRIER_SKIN)
    add, cut, fs = [], [], []
    for y0, y1, zflat, ztop in carrier_pads():
        pts = [(xw + n, z) for n, z in _corbel(P.RL_CARRIER_PAD, ztop, zflat)]
        add.append(rprism(Plane.XZ.offset(-y1), pts, 0.0, y1 - y0))
    for y, z in P.RL_CARRIER_SCREWS_YZ:
        cut.append(bore("x", xf - CARRIER_SCREW_L - 0.2, xb + 0.1, y, z, P.CLR["M3"], Z))
        cut.append(box(*slot, y - CARRIER_PAD_W / 2 - 0.1, y + _corner(M3_TRAP) + 0.3, z - M3_TRAP / 2, z + M3_TRAP / 2))
        fs.append(F("M3", (xf, y, z), NX, CARRIER_SCREW_L, nut_at=xf - slot[1] + 0.05, side_nut=True,
                    before=("lid_rl",)))
    return add, cut, fs


# --- the RL usb_block: the two host ports' boards over the Edge ------------------------------------
BOARD_FIT = 0.2                               # a PCB's grooves stand this far off its long edges, its bar off its end
BOARD_RAIL = 0.5                              # each rail under a PCB's long edge reaches this far in from that edge
BOARD_SLACK = 0.3                             # a groove over the thickest PCB; a pocket under the tallest part
BOARD_BACK = 2.5                              # the room over a PCB's bare face, between the grooves: its soldered ends,
                                              # and its leads' way out over the bar
BAR_LIFT = 0.3                                # the bar's underside over the rails: a socket that hangs past the PCB's end
                                              # passes under it
WINDOW_AIR = 0.1                              # a window round a receptacle's shell at the end of every band
BLOCK_WALL, BLOCK_ROOF = 1.6, 1.4             # beside and under the pockets; over the upper one
PLATE_RIM = 1.2                               # the least of the plate round an opening, and between one and a screw's head
BLOCK_STOP = 2.0                              # the bar behind each PCB, along X
BLOCK_SCREW_DY, BLOCK_SCREW_L = 6.0, 8.0      # the plate's two M3 x 8, either side of the sockets' axis, over the
                                              # upper pocket: plate 3, skin 1.2, nut 2.4, and through it
ARM_X1 = -74.0                                # the arm's east edge, west of the lid screw's pad
ARM_Z = (20.75, 29.0)                         # the arm: over the bundle on the rear wall's saddles (top 20.25)
ARM_SCREW_X = (-89.0, -79.0)                  # its two M3 x 8 from outside, through the rear wall: the west nut's slot
                                              # 1.2 inside the block's -X face
HOST_BOARDS = ("ctrl_adapter", "prop_plug")
HOST_LIP = 0.8                                # the last of the plate round each host socket: its receptacle's window
PLATE_X = (P.USB_SOCKET_X, VC.SOCKET_X)       # the socket plate's outer and inner faces


@dataclass(frozen=True)
class Pocket:
    """A host board's pocket in the usb_block (machine frame). The board lies component face
    down: `rail` is z of the two rails its long edges rest on, the plane its maker measures
    the socket's axis from, so neither the PCB's thickness nor what stands on it moves the
    socket. `groove` (y0, y1, z top) takes the PCB's edges, to the thickest; `cavity`
    (y0, y1, z0, z1) between the rails takes everything on the board, to the tallest, and the
    leads; `end` is x of the bar across the grooves behind the PCB and `bar` (z0, z1) its
    height: a plug pushed in drives the PCB's rear edge onto it."""
    rail: float
    groove: tuple[float, float, float]
    cavity: tuple[float, float, float, float]
    end: float
    bar: tuple[float, float]


def host_pocket(name: str) -> Pocket:
    b = VC.host_board(name)
    y0, y1 = b.y
    return Pocket(b.face, (y0 - BOARD_FIT, y1 + BOARD_FIT, b.face + b.thick[2] + BOARD_SLACK),
                  (y0 + BOARD_RAIL, y1 - BOARD_RAIL, b.face - b.tall[2] - BOARD_SLACK, b.face + b.thick[2] + BOARD_BACK),
                  b.x[1] + BOARD_FIT, (b.face + BAR_LIFT, b.face + b.thick[0]))


def host_window(name: str) -> tuple[float, float]:
    """(wide, high) of the plate's window for a board's receptacle: its shell, the band its
    axis may be out by (HOST_AXIS_BAND), across also the PCB's play in its grooves, and
    WINDOW_AIR."""
    w, h, _ = VC.host_board(name).shell
    grow = P.HOST_AXIS_BAND + WINDOW_AIR
    return w + 2 * (grow + BOARD_FIT), h + 2 * grow


HOST_OPENINGS = (("ctrl", P.USB_C_OPEN, host_window("ctrl_adapter")), ("prog", P.USB_MICROB_OPEN, host_window("prop_plug")))


def usb_block_box() -> tuple[float, float, float, float, float, float]:
    """(x0, x1, y0, y1, z0, z1) of the usb_block's body: wide enough for the wider board's
    grooves, long enough for the longer board and the bar behind it, from a wall under the
    lower pocket (and PLATE_RIM of the plate under its lowest opening) to the arm's top (the
    plate's screws and their nuts stand over the upper pocket)."""
    pockets = [host_pocket(n) for n in HOST_BOARDS]
    half = max(p.groove[1] - p.groove[0] for p in pockets) / 2 + BLOCK_WALL
    bottom = min(min(p.cavity[2] for p in pockets) - BLOCK_WALL,
                 min(VC.host_socket(port)[2] - size[1] / 2 for port, size, _ in HOST_OPENINGS) - PLATE_RIM)
    y = P.USB_SOCKET_Y
    return VC.SOCKET_X, max(p.end for p in pockets) + BLOCK_STOP, y - half, y + half, bottom, ARM_Z[1]


def usb_plate_screw_z() -> float:
    """z of the plate's two screws: their nuts, flats down, a wall over the upper board's pocket,
    and their heads PLATE_RIM over the highest opening."""
    z1 = max(host_pocket(n).cavity[3] for n in HOST_BOARDS)
    opening = max(VC.host_socket(port)[2] + size[1] / 2 for port, size, _ in HOST_OPENINGS)
    return max(z1 + BLOCK_ROOF + M3_TRAP / 2, opening + PLATE_RIM + P.HEAD_D["M3"] / 2)


PLATE_NUT_X = (VC.SOCKET_X + 1.2, VC.SOCKET_X + 1.2 + P.NUT_H["M3"] + 0.4)   # a nut slot 1.2 behind the body's face
ARM_NUT_Y = (REAR_IN - 1.2 - P.NUT_H["M3"] - 0.4, REAR_IN - 1.2)           # ... and 1.2 inside the arm's wall face
ARM_SCREW_Z = ARM_Z[0] + _corner(M3_TRAP)                                     # its screws: each nut, corner down, then
                                                                              # stands in its slot over the arm's underside


def usb_block() -> Part:
    """The usb_block over the Edge: a printed block with a pocket for each host port's board,
    open at its -X face; the socket plate then closes it. Each board slides in component face
    down, far end first, its long edges in two grooves: it lies on the grooves' lower lips,
    the rails, by its component face, the face its socket's height is given from. So the
    socket comes to its window whatever the PCB's thickness and whatever stands on it, and
    the grooves and the pocket between them are cut for the largest of both (host_pocket). A
    plug pushed in drives the PCB's rear edge onto the bar across the pocket's far end; a plug
    pulled out draws its front edge onto the plate beside the window. The leads leave over
    the bar, the Prop Plug's ribbon under it. It hangs from the RL rear wall on an arm over
    the saddles there: two M3 x 8 from outside into nuts pressed up into slots in the arm's
    underside, corner first, so their flats cannot turn and they stay put while the block is
    lowered in. The plate's nuts drop into slots from the top. Prints on its -X face: the
    pockets are upright shafts, each bar a bridge across one, and a slot's ceiling is bridged
    whole across its screw's bore (BRIDGE_SKIN)."""
    x0, x1, y0, y1, z0, z1 = usb_block_box()
    part = rprism(Plane.YZ.offset(x0), [(y0, z0), (y1, z0), (y1, z1), (y0, z1)], P.R_S, x1 - x0)
    part = part + rprism(Plane.YZ.offset(x0), [(y1 - P.R_S - 1.0, ARM_Z[0]), (REAR_IN, ARM_Z[0]), (REAR_IN, z1),
                                               (y1 - P.R_S - 1.0, z1)], 0.0, ARM_X1 - x0)
    for name in HOST_BOARDS:
        k = host_pocket(name)
        cy0, cy1, cz0, cz1 = k.cavity
        gy0, gy1, gz1 = k.groove
        part -= box(x0 - 0.1, x1 + 0.1, cy0, cy1, cz0, cz1)                         # the pocket and the grooves, right
        part -= box(x0 - 0.1, x1 + 0.1, gy0, gy1, k.rail, gz1)                      # through: upright shafts as printed
        part += box(k.end, k.end + BLOCK_STOP, gy0 - 0.5, gy1 + 0.5, *k.bar)        # the bar, from groove wall to groove wall
    z = usb_plate_screw_z()
    for s in (-1, 1):
        y = P.USB_SOCKET_Y + s * BLOCK_SCREW_DY
        part -= bore("x", x0 - 0.1, PLATE_NUT_X[1], y, z, P.CLR["M3"], X)
        part -= bore("x", PLATE_NUT_X[1] + BRIDGE_SKIN, PLATE_X[0] + BLOCK_SCREW_L + 0.5, y, z, P.CLR["M3"], X)
        part -= box(*PLATE_NUT_X, y - _corner(M3_TRAP) - 0.3, y + _corner(M3_TRAP) + 0.3, z - M3_TRAP / 2, z1 + 0.1)
    for x in ARM_SCREW_X:
        part -= bore("y", REAR_IN - BLOCK_SCREW_L + P.WALL_PANEL - 0.5, REAR_IN + 0.1, x, ARM_SCREW_Z, P.CLR["M3"], X)
        part -= box(x - M3_PRESS / 2, x + M3_PRESS / 2, *ARM_NUT_Y, ARM_Z[0] - 0.1, ARM_SCREW_Z + _corner(M3_TRAP) + 0.3)
    return part


def usb_plate() -> Part:
    """The socket plate on the usb_block's -X face: each host socket's opening, for its plug's
    overmold through the outer 2.2 mm, and in the last 0.8 a window for the receptacle's own
    shell (host_window): the shell stands in it wherever in its band its axis is, and the
    PCB's front edge bears on the plate beside it. Two M3 x 8 from its outer face into the
    body's nuts, fitted at the bench with the boards in. Prints flat on its inner face: the
    lips are its first layers, the wider openings over them."""
    _, _, y0, y1, z0, z1 = usb_block_box()
    xo, xi = PLATE_X
    plate = rprism(Plane.YZ.offset(xo), [(y0, z0), (y1, z0), (y1, z1), (y0, z1)], P.R_S, xi - xo)

    def opening(port, size, a, b, r):
        (_, y, z), (w, h) = VC.host_socket(port), size
        return rprism(Plane.YZ.offset(a), [(y - w / 2, z - h / 2), (y + w / 2, z - h / 2), (y + w / 2, z + h / 2),
                                           (y - w / 2, z + h / 2)], r, b - a)

    for port, overmold, window in HOST_OPENINGS:
        plate -= opening(port, overmold, xo - 0.5, xi - HOST_LIP, P.R_S)
        plate -= opening(port, window, xi - HOST_LIP - 0.1, xi + 0.5, 0.0)
    fs = []
    for s in (-1, 1):
        y, z = P.USB_SOCKET_Y + s * BLOCK_SCREW_DY, usb_plate_screw_z()
        plate -= cyl_x(xo - 0.1, xi + 0.1, y, z, P.CLR["M3"])
        fs.append(F("M3", (xo, y, z), X, BLOCK_SCREW_L, nut_at=PLATE_NUT_X[0] - xo + 0.05, side_nut=True, bench=True))
    return _with(plate, fs)


def _usb_block_mounts() -> tuple[list[Part], list[F]]:
    """The arm's two bores through the RL rear wall and its two screws from outside. (The
    plate's two are the plate's own: usb_plate().fasteners.)"""
    cut, fs = [], []
    y = P.PLINTH_HALF
    for x in ARM_SCREW_X:
        cut.append(bore("y", REAR_IN - 0.1, y + 0.1, x, ARM_SCREW_Z, P.CLR["M3"], Z))
        fs.append(F("M3", (x, y, ARM_SCREW_Z), NY, BLOCK_SCREW_L, nut_at=y - ARM_NUT_Y[1] + 0.05, side_nut=True))
    return cut, fs


# --- the RR Wago holder ---------------------------------------------------------------------------
WAGO_POCKET = (P.WAGO_221[0] + VC.WAGO_FIT, P.WAGO_221[1] + VC.WAGO_FIT)
WAGO_WALL, WAGO_BASE = 1.6, P.FLOOR_SCREW_STACK   # end walls and lips; the base, which the two screw heads bear on
WAGO_DIV_H, WAGO_LIP_H = 6.0, 2.0             # dividers between Wagos / lips on the lever faces
WAGO_LAND = (3.5, 5.0)                        # a screw land beyond each end wall: half-width along X, along Y
SHELF_END = 2.0                               # shelf left beyond a tie slot's end


def _wago_half() -> tuple[float, float]:
    pw, ph = WAGO_POCKET
    nx, ny = P.WAGO_GRID
    gx, gy = P.WAGO_GAP
    assert ny == 2, "two rows back to back, so every lever faces outward"
    return nx / 2 * pw + (nx - 1) / 2 * gx + WAGO_WALL, ph + gy / 2 + WAGO_WALL


def wago_tie_x() -> list[float]:
    """x of the shelf's tie slots: midway between neighbouring columns of Wagos, so each slot
    serves the column on either side, whichever way a core comes along the shelf."""
    cols = sorted({x for x, _ in VC.wago_cells()})
    return [(a + b) / 2 for a, b in zip(cols, cols[1:])]


def _shelf_y() -> tuple[float, float, float, float]:
    """y of the tie shelf's front edge, of its slots' front, of the fence's face and of the
    fence's back."""
    _, _, fence, off = P.WAGO_SHELF
    y3 = REAR_IN - off
    y2 = y3 - fence
    y1 = y2 - P.TIE_BRIDGE[2]
    return y1 - P.TIE_WEB, y1, y2, y3


def wago_shelf() -> tuple[tuple[float, float, float, float], tuple[float, float], tuple[float, float]]:
    """The tie shelf behind the rear row: ((y of its front edge, of the slots' front, of the
    fence's face, of the fence's back), (z of its underside, of its top), (x of its ends)). It
    stands on a fence WAGO_SHELF[3] off the bay's rear wall, beyond the reach of an open lever,
    and its front TIE_WEB is the bar: a tie goes down through a slot, under the web and over
    the cores lying on it."""
    up, thick, _, _ = P.WAGO_SHELF
    slot = P.TIE_BRIDGE[0]
    y0, y1, y2, y3 = _shelf_y()
    top = VC.WAGO_Z0 + P.WAGO_221[2] + up
    ties = wago_tie_x()
    return (y0, y1, y2, y3), (top - thick, top), (ties[0] - slot / 2 - SHELF_END, ties[-1] + slot / 2 + SHELF_END)


def wago_holder() -> Part:
    """Junction X1's holder: the Wago 221 stand entries-up in two rows, levers facing out
    (+-Y), between 6 mm dividers and on 2 mm lips; two lands at the ends for M3 x 6 into
    floor nut pockets. Behind the rear row the base runs on to a fence that carries the tie
    shelf (wago_shelf) on a 45-degree corbel, above the levers: the cores of X1 lie along it
    and each turns off over the rear strip and down into its entry."""
    cx, cy = P.WAGO_HOLDER_C
    hx, hy = _wago_half()
    pw, ph = WAGO_POCKET
    gx, gy = P.WAGO_GAP
    z0 = FLOOR_TOP
    xl, xr = P.WAGO_SCREW_X
    lx, e = WAGO_LAND
    pts = [(xl - lx, cy - e), (cx - hx, cy - e), (cx - hx, cy - hy), (cx + hx, cy - hy), (cx + hx, cy - e),
           (xr + lx, cy - e), (xr + lx, cy + e), (cx + hx, cy + e), (cx + hx, cy + hy), (cx - hx, cy + hy),
           (cx - hx, cy + e), (xl - lx, cy + e)]
    part = rprism(Plane.XY.offset(z0), pts, 0.0, WAGO_BASE)                  # sharp: the walls stand on its edges
    top = z0 + WAGO_BASE
    a = cx - hx + WAGO_WALL                                                  # the first pocket's -X face
    walls = [(cx - hx, a), (cx + hx - WAGO_WALL, cx + hx)]                   # end walls, then the dividers
    walls += [(a + k * pw + (k - 1) * gx, a + k * (pw + gx)) for k in range(1, P.WAGO_GRID[0])]
    for wx0, wx1 in walls:
        part = part + box(wx0, wx1, cy - hy, cy + hy, top - 0.5, top + WAGO_DIV_H)
    part = part + box(cx - hx, cx + hx, cy - gy / 2, cy + gy / 2, top - 0.5, top + WAGO_DIV_H)
    for s in (-1, 1):                                                        # lips on the lever faces
        y = cy + s * (hy - WAGO_WALL / 2)
        part = part + box(cx - hx, cx + hx, y - WAGO_WALL / 2, y + WAGO_WALL / 2, top - 0.5, top + WAGO_LIP_H)
    for x in (xl, xr):
        part = part - cyl_z(z0 - 0.1, top + 0.1, x, cy, P.CLR["M3"])
    # the shelf: base, fence, corbel and shelf in one profile, then the tie slots
    (y0, y1, y2, y3), (zb, zt), (x0, x1) = wago_shelf()
    slot = P.TIE_BRIDGE[0]
    prof = [(cy + hy - 0.5, z0), (y3, z0), (y3, zt), (y0, zt), (y0, zb), (y2, zb - (y2 - y0)), (y2, top),
            (cy + hy - 0.5, top)]
    part = part + rprism(Plane.YZ.offset(x0), prof, 0.0, x1 - x0)
    for x in wago_tie_x():
        part = part - box(x - slot / 2, x + slot / 2, y1, y2, zb - (y2 - y0) - 0.1, zt + 0.1)
    return part


def _floor_pocket(x: float, y: float, stack: float, before: tuple[str, ...]) -> tuple[list[Part], F]:
    """An M3 x FLOOR_SCREW_L down through the floor into a nut pressed into a pocket from the
    floor's underside, DIN_NUT_SKIN under the floor top: the screw clamps the part and the skin
    into the nut. Its head bears `stack` over the floor top, so its tip ends inside the floor,
    in the pocket, past the whole nut: nothing stands out under the tray. The pocket's roof
    is bridged whole (BRIDGE_SKIN)."""
    roof = FLOOR_TOP - P.DIN_NUT_SKIN
    head_z = FLOOR_TOP + stack
    cuts = [cyl_z(roof + BRIDGE_SKIN, FLOOR_TOP + 0.1, x, y, P.CLR["M3"]), hex_z(P.FLOOR_Z0 - 0.1, roof, x, y, M3_PRESS)]
    return cuts, F("M3", (x, y, head_z), NZ, P.FLOOR_SCREW_L, nut_at=head_z - roof, before=before)


def _tie_arch(x: float, y: float) -> tuple[Part, Part]:
    """A printed arch on the floor top: a zip tie U-turns under its bridge (tunnel along Y, so
    the strap bends flat, not edgewise). Its 4 mm tunnel roof is a short bridge."""
    ax, ay, ah = P.TIE_ARCH
    tw, th = P.TIE_TUNNEL
    add = box(x - ax / 2, x + ax / 2, y - ay / 2, y + ay / 2, FLOOR_TOP - 0.5, FLOOR_TOP + ah)
    cut = box(x - tw / 2, x + tw / 2, y - ay / 2 - 0.1, y + ay / 2 + 0.1, FLOOR_TOP, FLOOR_TOP + th)
    return add, cut


def tb6600_arches() -> list[tuple[float, float]]:
    """(x, y) of the four TB6600 tie arches: two ties, each down the driver's -Y face, under
    arch A, over the top, under arch B, closed on top; clear of the terminal span."""
    _, _, y0, y1, _, _ = P.TB6600_BOX
    off = P.TIE_ARCH_GAP + P.TIE_ARCH[1] / 2
    return [(x, y) for x in P.TB6600_TIE_X for y in (y0 - off, y1 + off)]


def _saddle(x0: float, x1: float, y: float, axis_z: float, r: float) -> Part:
    """A floor V-block under a horizontal cylinder (axis along X at (y, axis_z), radius r):
    a 90 deg V, so its faces are 45 deg and it prints unsupported."""
    apex = axis_z - r * math.sqrt(2.0) - 0.05                     # 0.05 clear: a bought part's size varies
    a = axis_z - apex
    hw = a + 2.5
    pts = [(y - hw, FLOOR_TOP - 0.5), (y + hw, FLOOR_TOP - 0.5), (y + hw, axis_z), (y + a, axis_z), (y, apex),
           (y - a, axis_z), (y - hw, axis_z)]
    return rprism(Plane.YZ.offset(x0), pts, 0.0, x1 - x0)


# =====================================================================================
# Harness anchors (requirements 64, 65, 66)
# =====================================================================================
BRIDGE_Z = P.WALL_TOP - P.NOTCH[1] - P.TIE_BRIDGE_DROP - P.TIE_BRIDGE[1] / 2     # 18.5: the notch bridges' bar centres
FRONT_WALL_TOP = P.BEVEL_P0[1] - WALL * (math.sqrt(2.0) - 1.0)                   # -1.24: the front wall's inner face
                                                                                 # ends here, under the bevel
TIE_ROOM_CLR = 0.5                            # a saddle's room this far clear of a part beside it
TB_SILL = 3.0                                 # the sill and posts beyond the TB6600's +X end, to their far face
TB_FIT = 0.5                                  # ... and off each of its ends: a driver a millimetre longer than the
                                              # model goes in, and the two ties hold a shorter one
DRIVER_ROOM = 1.0                             # a driver's shaft is its hex key and this much all round (the fit test's)
POST_WEB_TOP = -H - P.KEY["M5"] / 2 - DRIVER_ROOM - 1.0     # a post's web ends here, 1 mm under a frame screw's driver
TRAY = {"RL": "tray_rl", "RR": "tray_rr", "FL": "tray_fl", "FR": "tray_fr"}
Anchor = plinth.Anchor                        # a station as the harness reads it: at, along, off, reach, host, kind.
                                              # A cable of diameter d held there has its centre at
                                              # at + off * (reach + d / 2).
SADDLE = plinth.SADDLE                        # a bar or a web a tie closes round; the other kind here:
ARCH = "tie arch"


def _axis(v: tuple[int, int, int]) -> int:
    return [abs(c) for c in v].index(1)


def _on_floor(tray: str, x: float, y: float, along: tuple[int, int, int]) -> Anchor:
    _, _, gap, t = P.TIE_BRIDGE
    return Anchor((x, y, FLOOR_TOP + gap + t / 2), along, Z, t / 2, TRAY[tray])


def _on_wall(tray: str, off: tuple[int, int, int], face: float, c: float, z: float) -> Anchor:
    """A saddle on a wall's inner face (at `face` along its normal, the bay toward `off`),
    its level bar centred at c along the wall and at z."""
    _, _, gap, t = P.TIE_BRIDGE
    n = face + sum(off) * (gap + t / 2)
    at, along = ((n, c, z), Y) if _axis(off) == 0 else ((c, n, z), X)
    return Anchor(at, along, off, t / 2, TRAY[tray])


def tie_saddle(a: Anchor) -> Part:
    """One params.TIE_BRIDGE saddle at a station: the plinth's helper, which builds the same
    bar on a floor or a wall and prints with the tray."""
    return plinth.tie_saddle(a.at, a.off, a.along)


def tie_post(a: Anchor, web: int = -1) -> Part:
    """A floor saddle raised to a terminal's height on a T-section post: a fin under the bar
    and a web across it on the `web` side (away from what stands beside it: -1 for RL-P2's
    board, +1 for RR-P1's, whose west side F1's core passes). The web stops under the driver
    of a frame screw (z -20)."""
    slot, h, gap, t = P.TIE_BRIDGE
    ka, kw = _axis(a.along), 3 - _axis(a.along) - 2
    top = a.at[2] - gap - t / 2                               # the window's floor
    c, w = a.at[ka], a.at[kw]
    half = slot / 2 + P.TIE_POST
    lim = [None, None, (FLOOR_TOP - 0.5, top)]
    lim[ka], lim[kw] = (c - half, c + half), (w - h / 2, w + h / 2)
    fin = box(*lim[0], *lim[1], *lim[2])
    lim[ka], lim[kw], lim[2] = (c - h / 2, c + h / 2), tuple(sorted((w + web * half, w - web * h / 2))), \
        (FLOOR_TOP - 0.5, POST_WEB_TOP)
    return fin + box(*lim[0], *lim[1], *lim[2]) + tie_saddle(a)


def mouth_corbel(a: Anchor) -> Part:
    """A mouth saddle on a corbel off the rear wall's inner face: its bar along Y, its far post
    on the wall, on a flat top that a 45-degree underside carries back down into the wall (it
    prints with the tray)."""
    slot, h, gap, t = P.TIE_BRIDGE
    top = a.at[2] - gap - t / 2
    front = a.at[1] - slot / 2 - P.TIE_POST - 0.5
    prof = [(REAR_IN + 0.5, top), (front, top), (front, top - 1.0), (REAR_IN + 0.5, top - 1.0 - (REAR_IN + 0.5 - front))]
    return rprism(Plane.YZ.offset(a.at[0] - h / 2 - 1.0), prof, 0.0, h + 2.0) + tie_saddle(a)


STANDS = {"RL-P2": tie_post, "RR-P1": lambda a: tie_post(a, web=1), "RL-M1": mouth_corbel,
          "RL-M2": mouth_corbel}             # the saddles that do not stand on a floor or a wall


# --- the port pockets: the brick's lead and the two host cables inside the rear bays ---------------
MOUTH_Y = REAR_IN - P.TIE_BRIDGE[0] / 2 - P.TIE_POST          # a mouth saddle's middle: its far post on the wall
PORT_LINE = MOUTH_Y - P.TIE_CLEAR                             # each outside cable is straight from here out
PORT_OUT = 20.0                                               # ... and drawn this far past the plinth's rear face
MOUTH_APART = 6.0                                             # PROG's mouth this far west of CTRL's: its cable clears
                                                              # CTRL's corbel, and its corbel's tie room CTRL's cable


@dataclass(frozen=True)
class Port:
    """An outside cable in its port pocket (requirement 64): its plug in the socket at `socket`,
    its overmold `plug` (length, width, thickness) lying from there toward `way` (+1 = +X)
    along the rear wall; its cable (nominal `d`, largest `d_max`) turns `bend` toward the rear
    wall, is tied at the mouth saddle `clip` and leaves through the mouth in the rear wall."""
    socket: tuple[float, float, float]
    way: int
    plug: tuple[float, float, float]
    d: float
    d_max: float
    bend: float
    clip: str
    tray: str

    @property
    def x(self) -> float:
        """x of the cable's run out through its mouth."""
        return self.socket[0] + self.way * (self.plug[0] + self.bend)

    def corners(self) -> list[tuple[float, float, float]]:
        """The cable's centre line as corners, its plug's length the first straight and the turn
        (radius `bend`) at the second corner: from the socket to PORT_OUT past the rear face."""
        sx, sy, sz = self.socket
        return [(sx, sy, sz), (self.x, sy, sz), (self.x, P.PLINTH_HALF + PORT_OUT, sz)]


def ports() -> dict[str, Port]:
    """The three outside cables. The brick's plug lies toward +X from the jack in RR, its lead on
    6 x its largest; the host cables' plugs lie toward -X from the usb_block's plate in RL, one
    over the other: CTRL's cable turns on 6 x its diameter, PROG's wider, so its mouth stands
    MOUTH_APART west of CTRL's."""
    usb = P.USB_CABLE_D
    prog_bend = P.USB_C_PLUG[2] + 6.0 * usb + MOUTH_APART - P.USB_MICROB_PLUG[2]
    return {"24v": Port(VC.jack_mouth(), 1, (P.PLUG_24V_L, P.PLUG_24V_D, P.PLUG_24V_D), *P.BRICK_LEAD, VC.BRICK_BEND,
                        "RR-M1", "tray_rr"),
            "ctrl": Port(VC.host_socket("ctrl"), -1, (P.USB_C_PLUG[2], P.USB_C_PLUG[0], P.USB_C_PLUG[1]), usb, usb,
                         6.0 * usb, "RL-M1", "tray_rl"),
            "prog": Port(VC.host_socket("prog"), -1, (P.USB_MICROB_PLUG[2], P.USB_MICROB_PLUG[0], P.USB_MICROB_PLUG[1]),
                         usb, usb, prog_bend, "RL-M2", "tray_rl")}


def mouth_saddle(p: Port) -> Anchor:
    """A port's mouth saddle: its bar along Y at MOUTH_Y, under its cable at its largest, which
    lies on the bar level with its plug's axis."""
    _, _, gap, t = P.TIE_BRIDGE
    host = "jack_block" if p.clip.startswith("RR") else p.tray
    return Anchor((p.x, MOUTH_Y, p.socket[2] - t / 2 - p.d_max / 2), Y, Z, t / 2, host)


def _mouth(p: Port, size: tuple[float, float] | None) -> Part:
    """A port's mouth through the rear wall, its sill level with the saddle's bar: the brick's
    an open-topped notch that its lead drops into (the lid closes it), a host cable's a window
    that its device plug threads through (`size`: its overmold's opening)."""
    sill = p.socket[2] - p.d_max / 2
    if size is None:
        w, z1 = p.d_max + 1.0, P.WALL_TOP + 1.0
    else:
        w, z1 = size[0], sill + size[1]
    return rprism(Plane.XZ.offset(-(P.PLINTH_HALF + 0.1)), [(p.x - w / 2, sill), (p.x + w / 2, sill), (p.x + w / 2, z1),
                                                            (p.x - w / 2, z1)], 0.0 if size is None else P.R_S,
                  P.PLINTH_HALF - REAR_IN + 0.2)


# --- the RR jack_block: the 24 V jack's port pocket over the Wago holder ------------------------
JACK_HOLE_D, JACK_POCKET_D = 8.3, 11.6        # the jack's bushing through the fin's panel; the pocket for its flange
JACK_POCKET = 1.0                             # ... and how deep that is
JACK_FIN_TOP = 3.0                            # the fin's top over the flange pocket
JB_FLOOR_T = 2.0
JB_FLOOR_Y0 = P.TB6600_BOX[3] + 6.0           # the floor's front edge: the fin's 45-degree foot in front of it then
                                              # stays 3 mm over the TB6600 and the strap of its tie
JB_PLATE_T = 1.2 + P.NUT_H["M3"] + 0.4 + 2.4  # the rear plate on the wall: skin, nut slot, wall behind (the screws'
                                              # blind bores end 0.9 short of its inner face)
JB_SCREW_X = (75.0, 115.0)                    # its two M3 x 8 from outside, clear of the mouth and the lid's pads
JB_NUT_Y = (REAR_IN - 1.2 - P.NUT_H["M3"] - 0.4, REAR_IN - 1.2)


def jack_block_box() -> tuple[float, float, float, float, float, float]:
    """(x0, x1, y0, y1, z0, z1) of the jack_block's floor: from the fin's flange face to past the
    mouth saddle, from in front of the jack to the rear wall; its top carries RR-M1."""
    p = ports()["24v"]
    gap, t = P.TIE_BRIDGE[2], P.TIE_BRIDGE[3]
    top = mouth_saddle(p).at[2] - gap - t / 2
    fl = VC.jack_axis()[0]
    return fl - JACK_POCKET, p.x + P.TIE_BRIDGE[1] / 2 + 1.0, JB_FLOOR_Y0, REAR_IN, top - JB_FLOOR_T, top


def jack_block_screw_z() -> float:
    """z of the rear plate's two screws: their nuts, corner first, pushed up into slots from the
    floor's underside, as low as they then stand."""
    return jack_block_box()[4] + _corner(M3_TRAP)


def jack_block() -> Part:
    """The 24 V jack's port pocket (requirement 64), a print over the Wago holder in RR: a floor
    from the fin to past the mouth, a fin at its west end whose 2 mm panel the PJ-005A clamps
    facing +X, and a plate on the rear wall. The brick's plug lies on the floor along the wall;
    its lead turns toward the rear wall, is tied on the saddle on the floor (RR-M1) and drops
    into the mouth's notch, which the lid closes. Two M3 x 8 from outside into nuts pressed up
    into the plate from underneath, corner first: they stay put while the block is lowered in. It comes out before the Wago holder below
    it, the jack and its cores with it. Prints on its floor."""
    x0, x1, y0, y1, z0, z1 = jack_block_box()
    fl, ya, za = VC.jack_axis()
    part = rprism(Plane.XY.offset(z0), [(x0, y0), (x1, y0), (x1, y1), (x0, y1)], P.R_S, z1 - z0)
    fy0 = ya - JACK_POCKET_D / 2 - 1.6
    top = za + JACK_POCKET_D / 2 + JACK_FIN_TOP
    fin = [(y1, z0), (y0, z0), (fy0, z0 + y0 - fy0), (fy0, top), (y1, top)]
    part = part + rprism(Plane.YZ.offset(x0), fin, 0.0, fl + P.DC_JACK_PANEL - x0)
    z = jack_block_screw_z()
    plate_top = z + _corner(M3_TRAP) + 0.3 + 1.6
    px1 = ports()["24v"].x - P.BRICK_LEAD[1] / 2 - 1.5
    part = part + rprism(Plane.XZ.offset(-y1), [(x0, z0), (px1, z0), (px1, plate_top), (x0, plate_top)], P.R_S, JB_PLATE_T)
    part = part + tie_saddle(mouth_saddle(ports()["24v"]))
    part -= bore("x", fl - 0.1, fl + P.DC_JACK_PANEL + 0.1, ya, za, JACK_HOLE_D, Z)
    part -= bore("x", x0 - 0.1, fl, ya, za, JACK_POCKET_D, Z)
    for x in JB_SCREW_X:
        part -= bore("y", y1 - BLOCK_SCREW_L + P.WALL_PANEL - 0.5, y1 + 0.1, x, z, P.CLR["M3"], Z)
        part -= box(x - M3_PRESS / 2, x + M3_PRESS / 2, *JB_NUT_Y, z0 - 0.1, z + _corner(M3_TRAP) + 0.3)
    return part


def _jack_block_mounts() -> tuple[list[Part], list[F]]:
    cut, fs = [], []
    y, z = P.PLINTH_HALF, jack_block_screw_z()
    for x in JB_SCREW_X:
        cut.append(bore("y", REAR_IN - 0.1, y + 0.1, x, z, P.CLR["M3"], Z))
        fs.append(F("M3", (x, y, z), NY, BLOCK_SCREW_L, nut_at=y - JB_NUT_Y[1] + 0.05, side_nut=True))
    return cut, fs


def saddle_stations() -> dict[str, Anchor]:
    """Every tie saddle this package prints on a tray. A station's first two letters name its
    tray. One that is a cable's last tie before a terminal faces that terminal: it stands
    TIE_CLEAR, the core's forming bend (LEAD_FORM) and TIE_EASE short of it along its bar, so
    the core runs on past the post and turns in. Each can be reached from the station before
    it on the least bend of the cable that comes to it.

    RL  E3 on the spoke-side wall south of J13 and J16 (the soft limits' leads come north);
        N1, N2 and N3 on the rear wall east of J7, J6 and J5, level with the notch bridges (a
        bundle runs level from a bridge round the bay's corner onto them); N1 stands west of
        the Edge's mounting screw, clear of its driver, so J8, beside that screw, is reached
        from N1 over an arch; N4 on the rear wall beside the carrier, level with its tab, east
        of the 5 V module's pin row; S1 between J9 and J19, also facing J2 behind them; S2 east
        of the frame bond's lug; P2 on a post north of J4, facing it (the lead to J4 comes
        along the rear wall); M1 and M2 on corbels off the rear wall in the CTRL and PROG
        cables' mouths.
    RR  F1 west of the TB6600's signal block on the near lane; F2 west and F3 east of its
        power block on the far lane; S1 upright on the X-beam-side wall under the notch
        bridge the motor leads come in over: they turn down off the bridge on their least
        bend and fan out from S1 to their terminals; F6 on the floor under E1, a quarter turn
        from the resistor's east lead; F8 in the aisle, south of the DIN rail (K1's front
        terminals are reached from it); E1 on the outer wall south of the fuses, N2 and N3
        on the rear wall west of the fuses and of K1, each at the middle of where its
        terminals may be (their makers leave the heights open); P1 on a post north of F2, a
        quarter turn south off N2, for F2's core;
        J1 and J2 on the spoke-side wall north and south of the jack, level with it, for the
        cores that go north and south from its lugs: each core turns onto its saddle on its
        forming bend. The runs for X1 come north along that wall over the driver, and are tied
        on J2 and J1 on their way past the jack and down onto the Wago shelf; S3
        on the X-beam-side wall between the notch and the corner.
    FR  S1 under the NavKey's plug, F1 behind the E-stop's contact blocks, F2 and F3 on the
        way to the notch.
    FL  W1 on the outer wall where the rocker's cores reach it square, W2 further back under
        the lid screw's pad, as high as the pair's S between the two can take it, F1 behind the RESET's contact
        block, F2 on the way to the notch."""
    slot, h, gap, t = P.TIE_BRIDGE
    half = slot / 2 + P.TIE_POST
    clear, form = P.TIE_CLEAR, P.LEAD_FORM
    short = {mm2: clear + bend + P.TIE_EASE for mm2, bend in form.items()}     # from a tie to its terminal's axis
    notch_w = P.NOTCH[0]
    j = VC.edge_connector

    def mid(span: tuple[float, float]) -> float:
        return (span[0] + span[1]) / 2

    def block_end(behind: float) -> float:                    # y of an XB5 contact block's bay end
        return VC.bevel_point(0.0, 0.0, P.XB5_BODY[1] / 2, -behind)[1]

    out = {}
    # RL
    west = VC.edge_board_envelope().bounding_box().min.X
    out["RL-E3"] = _on_wall("RL", NX, -XBEAM_IN, j("J13")[1] - short[0.14], P.TIE_EDGE_Z)
    screw = max(VC.edge_holes(), key=lambda xy: xy[0] + xy[1])[0]             # the Edge's mounting screw in the bay's corner
    out["RL-N1"] = _on_wall("RL", NY, REAR_IN, screw - P.KEY["M3"] / 2 - DRIVER_ROOM - P.TIE_EASE - half, BRIDGE_Z)
    out["RL-N2"] = _on_wall("RL", NY, REAR_IN, j("J6")[0] + short[0.14], BRIDGE_Z)
    out["RL-N3"] = _on_wall("RL", NY, REAR_IN, j("J5")[0] + short[0.14], BRIDGE_Z)
    out["RL-N4"] = _on_wall("RL", NY, REAR_IN, dcdc_pin_x("dcdc_5v") + short[0.34], carrier_tab()[3] - P.TIE_WEB / 2)
    out["RL-S1"] = _on_wall("RL", Y, XBEAM_IN, (j("J9")[0] + j("J19")[0]) / 2, P.TIE_EDGE_Z_FRONT)
    out["RL-S2"] = _on_wall("RL", Y, XBEAM_IN, P.FRAME_BOND_X + short[0.75], P.TIE_EDGE_Z_FRONT)
    out["RL-P2"] = Anchor((west - P.TIE_POST_OFF, j("J4")[1] + short[0.14], P.TIE_POST_Z), Y, Z, t / 2, TRAY["RL"])
    for name, port in (("RL-M1", "ctrl"), ("RL-M2", "prog")):
        out[name] = mouth_saddle(ports()[port])
    # RR
    _, tb_x1, tb_y0, _, _, _ = P.TB6600_BOX
    near, far = (tb_y0 - d for d in P.TB6600_LANE)
    out["RR-F1"] = _on_floor("RR", mid(P.TB6600_TERMINAL_X["signal"]) - short[0.14], near, X)
    out["RR-F2"] = _on_floor("RR", mid(P.TB6600_TERMINAL_X["power"]) - short[0.75], far, X)
    out["RR-F3"] = _on_floor("RR", mid(P.TB6600_TERMINAL_X["power"]) + short[0.75], far, X)
    bridge = plinth.harness_anchors()["TB-RR-Sa"].at          # the motor leads come in over this notch bridge, heading -X
    motor_bend = P.MOTOR_BUNDLE[1]
    out["RR-S1"] = Anchor((bridge[0] - clear - motor_bend - P.TIE_EASE, XBEAM_IN + gap + t / 2,
                           bridge[2] - motor_bend - clear), Z, Y, t / 2, TRAY["RR"])
    yc = P.DIN_RAIL[2]
    k1 = (yc - P.K1_SIZE[1] / 2, yc + P.K1_SIZE[1] / 2)
    fuse_s = yc - P.F1_SIZE[1] / 2
    rail_s = VC.din_rail().bounding_box().min.Y
    out["RR-E1"] = _on_wall("RR", NX, REAR_IN, min(fuse_s - short[0.75] - form[0.75], k1[0] - half - TIE_ROOM_CLR),
                            mid(P.DIN_TERMINAL_Z))            # an S to F1, its room clear of K1's south end
    out["RR-F6"] = _on_floor("RR", _hold(out["RR-E1"], P.HOOKUP_D[0.75])[0], P.R_INRUSH_XYZ[1] + short[0.75], Y)
    out["RR-F8"] = _on_floor("RR", (tb_x1 + TB_SILL + P.K1_X0) / 2, (k1[0] + rail_s) / 2, Y)
    # P1 holds F2's core on F2's axis north of it, where the core comes south off N2 on a quarter turn of its least
    # bend: N2 on the rear wall is over 40 mm from F2's terminal at the ends of its range of heights. N2 stands where
    # it reaches both F1, on a forming turn, and P1.
    f2_axis = P.F2_X0 + P.F1_SIZE[0] / 2
    turn = P.TIE_CLEAR + P.LEAD_BEND[0.75] + P.TIE_EASE
    out["RR-N2"] = _on_wall("RR", NY, REAR_IN, min(P.F1_X0 + P.F1_SIZE[0] / 2 - short[0.75], f2_axis - turn),
                            mid(P.FUSE_TERMINAL_Z))
    n2 = _hold(out["RR-N2"], P.HOOKUP_D[0.75])
    out["RR-P1"] = Anchor((f2_axis, n2[1] - turn, mid(P.FUSE_TERMINAL_Z) - t / 2 - P.HOOKUP_D[0.75] / 2),
                          Y, Z, t / 2, TRAY["RR"])
    out["RR-N3"] = _on_wall("RR", NY, REAR_IN, P.K1_X0 - half - 0.5, mid(P.DIN_TERMINAL_Z))     # its bundle beside K1's end
    _, cy, cz = VC.jack_cups()
    w5 = plinth.harness_anchors()["TB-RR-W5"].at[1]           # J1's window stands north of that bridge's post, and
    out["RR-J1"] = _on_wall("RR", X, XBEAM_IN, max(cy + short[0.75], w5 + half + slot / 2 + TIE_ROOM_CLR), cz)
    out["RR-J2"] = _on_wall("RR", X, XBEAM_IN, cy - short[0.75], cz)
    out["RR-S3"] = _on_wall("RR", Y, XBEAM_IN, (XBEAM_IN + P.NOTCH_XBEAM_X - notch_w / 4) / 2, BRIDGE_Z)
    # FR
    out["FR-S1"] = _on_wall("FR", Y, -REAR_IN, P.NAVKEY_X, FRONT_WALL_TOP - 4.0 - h / 2)
    out["FR-F1"] = _on_floor("FR", P.ESTOP_X, block_end(P.ESTOP_BEHIND) + P.TIE_BESIDE, Y)
    out["FR-F2"] = _on_floor("FR", P.NOTCH_XBEAM_X + notch_w / 4, P.FRONT_LID_SCREW_Y, Y)
    out["FR-F3"] = _on_floor("FR", mid((P.NAVKEY_X + P.NAVKEY_PCB[0] / 2, P.ESTOP_X - P.XB5_BODY[0] / 2)),
                             mid((out["FR-S1"].at[1], out["FR-F2"].at[1])), Y)
    # FL
    turn = form[0.75] + 0.1                                   # the rocker's cores: out of its tabs square to the bevel,
    tabs = VC.bevel_point(P.ROCKER_X, 0.0, 0.0, -P.ROCKER_LEADS - turn)       # a quarter turn toward the outer wall,
    out["FL-W1"] = _on_wall("FL", X, -REAR_IN, tabs[1] + clear + turn, tabs[2])   # a second one along it
    y2 = P.ROCKER_W2_Y
    out["FL-W2"] = _on_wall("FL", X, -REAR_IN, y2, tabs[2] + _s_rise(y2 - out["FL-W1"].at[1] - 2 * clear,
                                                                        P.ROCKER_PAIR[1]) - 1.0)
    out["FL-F1"] = _on_floor("FL", P.RESET_X, block_end(P.RESET_BEHIND) + P.TIE_BESIDE, Y)
    out["FL-F2"] = _on_floor("FL", -P.NOTCH_XBEAM_X, P.FRONT_LID_SCREW_Y, Y)
    return out




def _hold(a: Anchor, d: float) -> tuple[float, float, float]:
    """The centre of a cable of diameter d held at a station."""
    return tuple(c + o * (a.reach + d / 2) for c, o in zip(a.at, a.off))


def _s_rise(run: float, bend: float) -> float:
    """How far sideways a cable can move over `run` of length in one S of two bends of radius
    `bend`, with no straight between them."""
    return 2 * bend - math.sqrt(4 * bend * bend - run * run)


def _saddles(tray: str) -> list[Part]:
    """The saddles of one tray ('RL', 'RR', 'FL' or 'FR'), each on what it stands on."""
    return [STANDS.get(name, tie_saddle)(a) for name, a in saddle_stations().items() if name.startswith(tray)]


def harness_anchors(L=None) -> dict[str, Anchor]:
    """Every harness station this package provides, by name: the tray saddles, the tie
    windows of the carrier and of the Wago holder's shelf (the web between window and edge
    is the bar), the brick lead's mouth saddle on the jack_block and the resistor's tie arch.
    Each Anchor gives the position of the bar (of the web; under the resistor, the point its
    surface touches), the bar's direction, the side the cable lies on and how far the bar's
    face is, the part it is on and the kind. The layout is not needed: nothing here moves
    with the travel."""
    x = VC.CARRIER_BACK_X + P.RL_CARRIER_T / 2
    win = carrier_windows()
    out = dict(saddle_stations())

    def on_carrier(name: str, at: tuple[float, float, float], along: tuple[int, int, int]) -> None:
        out[name] = Anchor(at, along, X, P.RL_CARRIER_T / 2, "rl_carrier")

    on_carrier("CAR-1", (x, (win["CAR-1"][0] + win["CAR-1"][1]) / 2, carrier_tab()[3] - P.TIE_WEB / 2), Y)
    (sy0, sy1, _, _), (zb, zt), _ = wago_shelf()
    for k, tx in enumerate(wago_tie_x(), start=1):
        out[f"WAG-{k}"] = Anchor((tx, (sy0 + sy1) / 2, (zb + zt) / 2), X, Z, (zt - zb) / 2, "wago_holder")
    out["RR-M1"] = mouth_saddle(ports()["24v"])
    rx, ry, rz = P.R_INRUSH_XYZ
    out["RR-R"] = Anchor((rx, ry, rz - P.R_INRUSH[1] / 2), X, Z, 0.0, TRAY["RR"], ARCH)    # the resistor's underside
    return out


def _rl_features() -> tuple[Part, Part, list[F]]:
    add, cut, fs = [], [], []
    # MaD Edge: four bosses, M3 x 10 down through the board into side-entry nuts.
    for x, y in VC.edge_holes():
        a, c, f = _side_nut_boss(x, y, VC.EDGE_Z0, VC.EDGE_TOP, P.EDGE_SCREW_L, 1 if y < 100 else -1, ("lid_rl",))
        add.append(a)
        cut += c
        fs.append(f)
    # Host ports: the usb_block hangs on its arm (two M3 x 8 from outside); each cable's mouth is a window in the rear
    # wall that its device plug threads through, with its label beside it.
    c, f = _usb_block_mounts()
    cut += c
    fs += f
    for name, opening in (("ctrl", P.USB_C_OPEN), ("prog", P.USB_MICROB_OPEN)):
        p = ports()[name]
        cut.append(_mouth(p, opening))
        cut.append(rear_label(name.upper(), LABEL_X, p.socket[2] - p.d_max / 2 + opening[1] / 2))
    # The carrier: three pads on the outer side wall, four M3 x 8 in from the bay into side-entry nuts.
    a, c, f = _carrier_mounts()
    add += a
    cut += c
    fs += f
    # Frame bond: one M5 + serrated washer + ring lug into the X beam's rear slot.
    bx = P.FRAME_BOND_X
    pad = P.FRAME_PAD[1]
    add.append(_wall_pad(bx - 8.0, bx + 8.0, -12.0, -20.0 - P.CLR["M5"] / 2 - 3.0, XBEAM_IN, pad, +1))    # 3 under the bore
    cut.append(bore("y", P.SEAM - 0.1, XBEAM_IN + pad + 0.1, bx, -20.0, P.CLR["M5"], Z))
    lug = 1.4                                                             # serrated washer 0.6 + ring lug 0.8
    head = XBEAM_IN + pad + lug
    fs.append(F("M5", (bx, head, -20.0), NY, tnut_length(head - H), entry=(bx, H, -20.0), slot="x",
                tnut=P.ROLL_IN_TNUT, before=RL_PARTS))           # placed blind, before the skeleton goes in
    # The harness: tie saddles on the walls, a post and the mouths' corbels.
    add += _saddles("RL")
    return _union(add), _union(cut), fs


RL_PARTS = ("edge_board", "usb_block", "usb_plate", "p2_module", "prop_plug", "rl_carrier", "ctrl_adapter", "dcdc_5v",
            "dcdc_12v")


def _rr_features() -> tuple[Part, Part, list[F]]:
    add, cut, fs = [], [], []
    x0, x1, y0, y1, z0, _ = P.TB6600_BOX
    # TB6600, fins down: two ribs under its outermost fin and heatsink side plate (along the
    # fins, so the channels stay open), a sill and two posts TB_FIT off each end that keep it in
    # X without capping the fin channels; two ties through four arches on the floor top hold it
    # (through-floor slots would need every tie threaded under the standing plinth). Nothing
    # stands in front of its terminal face: a deeper driver lies further that way.
    for ry in P.TB6600_RIB_Y:
        add.append(box(x0, x1, ry - 2.0, ry + 2.0, FLOOR_TOP - 0.5, z0))
    sill_y = (P.TB6600_RIB_Y[0] - 3.25, y1)                               # to its +Y face
    for e0, e1 in ((XBEAM_IN - 0.5, x0 - TB_FIT), (x1 + TB_FIT, x1 + TB_SILL)):
        add.append(box(e0, e1, *sill_y, FLOOR_TOP - 0.5, z0))
        for py in ((sill_y[0], sill_y[0] + 5.0), (sill_y[1] - 5.0, sill_y[1])):
            add.append(box(e0, e1, *py, FLOOR_TOP - 0.5, -7.0))
    for x, y in tb6600_arches():
        a, c = _tie_arch(x, y)
        add.append(a)
        cut.append(c)
    vx0, vx1 = x0 + 9.5, x1 - 11.5
    vy0 = P.TB6600_RIB_Y[0] + 3.75
    for k in range(8):                                                    # 8 floor vents 3 x 50 under the fins
        xc = vx0 + k * (vx1 - vx0) / 7
        cut.append(box(xc - 1.5, xc + 1.5, vy0, vy0 + 50.0, P.FLOOR_Z0 - 0.1, FLOOR_TOP + 0.1))
    # DIN rail on the floor: two M3 x 6 on two washers down through its web's slots and a 1.2 skin into
    # nuts pressed into pockets from the floor's underside, so they clamp the rail to the tray (not just
    # to a loose nut).
    yc = P.DIN_RAIL[2]
    for sx in P.DIN_RAIL_SCREW_X:
        c, f = _floor_pocket(sx, yc, P.DIN_SCREW_STACK, ("k1_relay", "f1_fuse", "f2_fuse", "lid_rr"))
        cut += c
        fs.append(f)
    # The inrush resistor on two V saddles, one tie round it through an arch between them.
    rl, rd, _ = P.R_INRUSH
    rx, ry, rz = P.R_INRUSH_XYZ
    for s in (-1, 1):
        xa = rx + s * rl / 2
        add.append(_saddle(*sorted((xa, xa - s * 2.5)), ry, rz, rd / 2))
    a, c = _tie_arch(rx, ry)
    add.append(a)
    cut.append(c)
    # The Wago holder: two M3 x 6 down through its lands into floor nut pockets.
    for x in P.WAGO_SCREW_X:
        c, f = _floor_pocket(x, P.WAGO_HOLDER_C[1], P.FLOOR_SCREW_STACK, ("wagos", "jack_block", "lid_rr"))
        cut += c
        fs.append(f)
    # The 24 V jack's port pocket: the jack_block (two M3 x 8 from outside), the brick lead's mouth and '24V' beside it.
    c, f = _jack_block_mounts()
    cut += c
    fs += f
    p = ports()["24v"]
    cut.append(_mouth(p, None))
    cut.append(rear_label("24V", p.x - p.d_max / 2 - 0.5 - JACK_LABEL_GAP, p.socket[2]))
    # Louvres: vertical slots low in the rear wall, behind the Wagos.
    lx0, lx1, lz0, lz1, lw, lp = P.LOUVRE
    n = int(round((lx1 - lx0) / lp)) + 1
    for k in range(n):
        lx = lx0 + k * lp
        cut.append(box(lx, lx + lw, REAR_IN - 0.1, P.PLINTH_HALF + 0.1, lz0, lz1))
    # The harness: tie saddles on the floor and walls.
    add += _saddles("RR")
    return _union(add), _union(cut), fs


def tray_features(qx: int, qy: int):
    """What this module adds to tray (qx, qy): (solid to add or None, solid to cut or None,
    list of hardware.Fastener). Coordinates are the machine frame. The bevel's NavKey
    screws are not in the list (non-axis): see bevel_screws()."""
    if qy < 0:
        return _front_features(qx)
    return _rl_features() if qx < 0 else _rr_features()


# =====================================================================================
# The machine's share
# =====================================================================================
PRINT_UP = {"rl_carrier": X, "wago_holder": Z, "navkey_mask": Z, "navkey_ring": Z, "usb_block": X, "usb_plate": NX,
            "jack_block": Z}
QTY = {"rl_carrier": 1, "wago_holder": 1, "navkey_mask": 1, "navkey_ring": 1, "usb_block": 1, "usb_plate": 1, "jack_block": 1}
KIND = {"rl_carrier": "printed", "wago_holder": "printed", "navkey_mask": "printed", "navkey_ring": "printed",
        "usb_block": "printed", "usb_plate": "printed", "jack_block": "printed",
        "estop": "red", "estop_block": "dark", "estop_legend": "yellow", "reset_button": "blue", "reset_block": "dark",
        "rocker": "dark", "navkey": "dark", "navkey_washers": "zinc", "edge_board": "pcb", "p2_module": "pcb",
        "prop_plug": "pcb", "ctrl_adapter": "pcb", "dcdc_5v": "dark",
        "dcdc_12v": "dark", "din_rail": "zinc", "k1_relay": "dark", "f1_fuse": "dark", "f2_fuse": "dark",
        "din_washers": "zinc", "r_inrush": "dark", "wagos": "dark", "dc_inlet": "dark"}


def vitamin_parts() -> dict[str, Part]:
    return {"estop": VC.estop(), "estop_block": VC.estop_block(), "estop_legend": VC.estop_legend(),
            "reset_button": VC.reset_button(), "reset_block": VC.reset_block(), "rocker": VC.rocker(),
            "navkey": VC.navkey(), "navkey_washers": VC.navkey_washers(),
            "edge_board": VC.edge_board(), "p2_module": VC.p2_module(), "prop_plug": VC.prop_plug(),
            "ctrl_adapter": VC.ctrl_adapter(),
            "dcdc_5v": VC.dcdc_5v(), "dcdc_12v": VC.dcdc_12v(), "din_rail": VC.din_rail(),
            "din_washers": VC.din_washers(), "k1_relay": VC.k1_relay(), "f1_fuse": VC.f1_fuse(), "f2_fuse": VC.f2_fuse(), "r_inrush": VC.r_inrush(),
            "wagos": VC.wagos(), "dc_inlet": VC.dc_inlet()}


def placed_prints() -> dict[str, Part]:
    """The seven prints where they sit in the machine."""
    return {"rl_carrier": rl_carrier(), "wago_holder": wago_holder(), "navkey_mask": navkey_mask(), "navkey_ring": navkey_ring(),
            "usb_block": usb_block(), "usb_plate": usb_plate(), "jack_block": jack_block()}


def assembly_parts(L) -> dict[str, Part]:
    return vitamin_parts() | placed_prints()


def print_parts(L) -> dict[str, Part]:
    """The Wago holder and the jack_block are built lying flat in RR (print Z up), the carrier
    standing on the RL outer wall with its stubs toward +X (prints X up), the usb_block on its
    -X face (prints X up) and its socket plate on its inner face (prints -X up); the NavKey's mask and trim ring sit on
    the 45-degree bevel, so each is given flat in its own frame (prints Z up), the ring on its visible face."""
    return placed_prints() | {"navkey_mask": navkey_mask_local(), "navkey_ring": navkey_ring_print()}
