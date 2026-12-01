"""The plinth: a 4040 cross under the column, wrapped in four printed trays and four lids,
with a drip tray in the front channel, a printed closure on each of the cross's four ends,
a hood over the cables at the column's foot and a grommet where the motor's leads go
through the deck. (See the spec, sections 3-6, and
docs/requirements.md 13-16, 22, 24, 50, 62, 64, 65.)

    tray(qx, qy)     one function, four prints (floor-down). qx = sign(x), qy = sign(y):
                     FL (-,-), FR (+,-), RL (-,+), RR (+,+). The front trays carry the 45 deg
                     bevel and its land; the console module adds the controls and electronics
                     mounts through console.tray_features(qx, qy).
    lid(qx, qy)      one function, four prints (deck-down).
    drip_tray()      one print (floor-down), accent grey, in the channel over the front spoke.
    end_closure(p)   one design, printed face-down: three with a riser, the front one without.
    foot_hood()      one print (roof-down), over the two signal cables behind the column's foot.
    lead_grommet()   one print (kerb-down), in the motor leads' slot under the turret.
    foot(qx, qy)     one design, four prints (pad face down): a puck under each tray with a
                     bought pad bonded on.

Assembly (spec 14):
  1. Bench: a foot under each tray (its countersunk M5 up into the nut in the floor boss),
     then its pad stuck on over the screw's head; the long ballast flat under the X beam.
  2. Roll a T-nut into every frame-screw slot BEFORE the skeleton goes in, set with a ruler:
     the X beam's front and rear slots at x +-30 and +-140, the spokes' side slots at
     y +-160 (and the console's frame-bond nut). Once the skeleton is down those faces
     stand 0.5 mm behind the tray walls and no slot can be reached.
  3. Stand the trays in a square, a hair apart, lower the skeleton so the spokes land on the
     floor lips, drive the 12 frame screws from inside (before any electronics): each pulls
     its tray's register pad onto the cross, and that sets every seam.
  4. The short ballast flat onto the X beam's top at the -X end; the four end closures,
     pushed on along each arm.
  5. The harness, tied at the saddles (harness_anchors).
  6. Last: the drip tray, then the lids: the front-right one before the front-left, whose
     strip lies on its drip lip; the rear ones in either order (lid_fitting gives each one's
     motion; the motor turret comes off before the two right-hand lids). Then the hood,
     pressed straight down behind the column's foot: its liner goes into the rear lids'
     cut-out. It comes off first, before either rear lid. And the grommet, slipped round
     the motor's leads and pressed into the closed end of their slot in the right-rear
     lid, before the turret goes on; it comes out before that lid.

Seams (requirement 62): every joint that shows is a REVEAL wide, on the aluminium's outline
and a REVEAL outside it (params.SEAM_SHOWN), with C1 or R1 on both edges and a floor
REVEAL_DEPTH down: the step in the walls' tops under the lids, the closures' and the drip
tray's wider backs beside the cross, the front-right lid's lip under the front-left one's
strip. test_plinth's seam audit scans the built solids for them.
"""

import math
from dataclasses import dataclass
from functools import lru_cache

from build123d import Cone, Location, Part, Plane, Polygon, Pos, Rot, chamfer, extrude, fillet

from geom import bore, box, cyl_z, hex_x, hex_y, hex_z, rprism
from hardware import Fastener as F, tnut_length
import params as P
import vitamins_plinth as VP
from .common import H, NX, NZ, TRAP, X, Y, Z, _with
from .grip import chamfered

HP = P.PLINTH_HALF                    # 175: outer faces
S = P.SEAM                            # 20.5: seam faces, 0.5 off the aluminium
SS = P.SEAM_SHOWN                     # 21: the same faces where they show, a reveal off it
W = P.WALL_PANEL                      # 3
IN_OUT = HP - W                       # 172: outer walls' inner faces
IN_SEAM = S + W                       # 23.5: seam walls' inner faces
ZB = P.FLOOR_Z0                       # -44: tray bottom (on the feet)
ZF = ZB + P.FLOOR_T                   # -40: floor top = skeleton bottom
ZT, ZD = P.WALL_TOP, P.DECK_Z         # 42, 45
SQ2 = math.sqrt(2.0)
BEV = P.BEVEL_P0[1] - P.BEVEL_P0[0]   # 175: outer bevel plane z = y + BEV (front, y < 0)
BEV_IN = BEV - W * SQ2                # 170.757: its inner face, 3 mm in (normal)
LAND_Y1 = P.BEVEL_P1[0] + W * SQ2     # -125.757: the land at z 45 runs y -130..here
LID_FACE = BEV_IN - P.REVEAL          # front lid's 45 deg edge: z = y + LID_FACE (1 mm off the bevel)

JOINT_FLOOR = SS - H - P.FIT          # 0.75: behind a reveal beside the cross, the closure or the drip tray stands this
                                      # much wider, a FIT off the tray's shown face
SLOT_Z = -H                           # skeleton slot centres, z -20
WASHER_T = 1.0                        # ISO 7089 M5 under each frame screw head
PAD_D, PAD_T = P.FRAME_PAD
LID_PAD_T = P.LID_PAD_T
LID_PAD_H = 10.0                      # straight part of a lid pad, under the wall top
PIN_D, PIN_HOLE_D, PIN_L = 3.0, 3.4, 4.0
PIN_IN = (W + LID_PAD_T + P.REVEAL_DEPTH) / 2    # pin axis in from the outer face of its wall: midway between the
                                      # reveal under the lid and the pad's inner face
CB_DEPTH = P.HEAD_H["M3"] + P.CBORE_EXTRA_H      # head 0.5 under the face
CB_D = P.HEAD_D["M3"] + P.CBORE_EXTRA_D
LID_BOSS_D = 9.0                      # a lid boss, across its screw
LID_BOSS_WALL = 1.0                   # ... and what it keeps of itself beyond its nut (so a nut in the pocket's mouth is
                                      # on the screw's tip) and under the pocket's peak
LID_NUT_FIT = 0.1                     # the lid nuts' pockets over the largest nut's flats: a nut lies free in its pocket
LID_NUT_AF = (5.32, P.NUT_AF["M3"])   # an ISO 4032 M3 nut across its flats, least and most
PRINT_BAND = 0.1                      # what a printed opening may be out, either way, and still hold its nut
FRONT_LID_Y0 = -130.0                 # front lid's plan outline before its 45 deg front cut
LID_NOSE = 0.8                        # a front lid's 45 deg edge would run out to a feather on the print's last layer: it
                                      # ends in a vertical nose this tall instead (four layers: a wall, for an edge that is handled)
HOOD_NOSE = 0.6                       # ... and so does the lean of the hood's brow, a FIT off the column's face (three layers:
                                      # what the roof's thickness leaves it under the skin); over the mouth it stands back to a
                                      # FIT off the strip's cap, the cap's height taller
REST_GAP = 11.0                       # between the two rests of a pair
REST_W = 4.0                          # rest thickness, normal to the bevel
REST_RIB = 4.0                        # ... and its rib's width, along the lid's edge
REAR_TONGUE = (10.0, 1.5, 4.0)        # rear-lid tongue: wide, thick at the tip, long; its top rises at 45 deg
REAR_TONGUE_Z0 = 34.0                 # its flat underside (z); the tip is at y -24
WINDOW_W, WINDOW_CLR = 11.0, 0.35     # its slanted window in the front tray's X-beam-side wall
SEAM_EASE = 1.0                       # a seam face runs out from SEAM to SEAM_SHOWN over this length


def _rear_tongue(clr: float = 0.0):
    """(y, z) outline of the rear lid's tongue (clr = 0) or its window (clr > 0): a flat
    underside, a 45 deg top rising from the tip at y -24 toward the lid, so both the tongue
    (deck-down) and the window's roof (floor-down) print, and the lid's front edge is held
    down by the wall above the window."""
    _, t, l = REAR_TONGUE
    y_tip, z0 = -20.0 - l, REAR_TONGUE_Z0
    if clr <= 0.0:
        return [(y_tip, z0), (-19.5, z0), (-19.5, z0 + t + (-19.5 - y_tip)), (y_tip, z0 + t)]
    ya, yb = y_tip - 0.5, -(S - 0.5)
    return [(ya, z0 - clr), (yb, z0 - clr), (yb, z0 + t + clr + (yb - y_tip)), (ya, z0 + t + clr + (ya - y_tip))]
FOOT_BOSS_D, FOOT_BOSS_H = P.FOOT_BOSS
FOOT_POCKET = (P.NUT_AF["M5"] + TRAP, P.FOOT_NUT_DEPTH)


def _q(qx: int, qy: int, pts):
    return [(qx * x, qy * y) for x, y in pts]


def _outline(pts, radii):
    """A flat outline with a radius per corner."""
    face = Polygon(*pts, align=None)
    for r in sorted({r for r in radii if r > 0}, reverse=True):
        targets = [p for p, rr in zip(pts, radii) if rr == r]
        vs = [v for v in face.vertices() if any(abs(v.X - x) < 1e-6 and abs(v.Y - y) < 1e-6 for x, y in targets)]
        if vs:
            face = fillet(vs, r)
    return face


def _plan(pts, radii, z0: float, z1: float) -> Part:
    """A plan (XY) outline with a radius per corner, extruded z0..z1."""
    return extrude(Plane.XY.offset(z0) * _outline(pts, radii), amount=z1 - z0, dir=(0, 0, 1))   # whatever the winding


def _yz(pts, x0: float, x1: float) -> Part:
    """A (y, z) outline extruded x0..x1."""
    lo, hi = sorted((x0, x1))
    return rprism(Plane.YZ.offset(lo), pts, 0.0, hi - lo)


def _xz(pts, y0: float, y1: float) -> Part:
    """An (x, z) outline extruded y0..y1."""
    lo, hi = sorted((y0, y1))
    return rprism(Plane.XZ.offset(-hi), pts, 0.0, hi - lo)


def _octagon(c1: float, c2: float, af: float):
    s = af / 2
    t = s * math.tan(math.radians(22.5))
    return [(c1 + s, c2 - t), (c1 + s, c2 + t), (c1 + t, c2 + s), (c1 - t, c2 + s), (c1 - s, c2 + t),
            (c1 - s, c2 - t), (c1 - t, c2 - s), (c1 + t, c2 - s)]


def _chamfer(part: Part, pick, c: float) -> Part:
    edges = [e for e in part.edges() if pick(e)]
    if not edges:
        return part
    try:
        out = chamfer(edges, c)
        return out if out.is_valid else part
    except Exception:          # noqa: BLE001 - OCCT refuses some edge sets; keep the sharp edge
        return part


def _frame_pad(axis: str, c: float, n0: float, n1: float) -> Part:
    """What a frame-screw pad adds on one face of its wall: the octagon at `c` along the wall
    whose normal is `axis`, standing from the wall's face at n0 out to n1, and under its bottom
    facet a keel that falls back to the wall at 45 degrees between the two lower facets' planes
    carried on down. Floor-down the pad then has no level underside, and the keel adds no
    edge of its own."""
    ext, across = (_xz, _yz) if axis == "y" else (_yz, _xz)
    t = abs(n1 - n0)
    s = PAD_D / 2
    half, zb = s * math.tan(math.radians(22.5)), SLOT_Z - s
    lap = 0.5                                 # into the octagon, along its lower facets
    keel = ext([(c - half - lap, zb + lap), (c + half + lap, zb + lap), (c + half - t, zb - t), (c - half + t, zb - t)], n0, n1)
    fall = across([(n0, zb + lap), (n1, zb + lap), (n1, zb), (n0, zb - t)], c - half - lap, c + half + lap)
    return ext(_octagon(c, SLOT_Z, PAD_D), n0, n1) + (keel & fall)


def _later() -> tuple[str, ...]:
    """Everything fitted after the skeleton screws: the lids, the drip tray and every console /
    electronics part (read from those modules, so names they add later are covered)."""
    from . import console, electronics
    names = set(LIDS) | {"drip_tray", HOOD, GROMMET} | set(CLOSURES)
    for m in (console, electronics):
        names |= set(m.KIND) | set(m.PRINT_UP)
    return tuple(sorted(names))


def _slab(axis: str, q: int, t_in: float, z1: float, along: tuple[float, float], face: float) -> Part:
    """A pad on the inside of a wall whose inner face is at `face` (q*face toward the wall):
    LID_PAD_H straight under z1, then a 45 deg underside back into the wall. `axis` is the
    wall's normal ('x' or 'y'); `along` its extent along the wall."""
    w0 = face + q * 0.5                       # 0.5 into the wall
    w1 = face - q * t_in
    prof = [(w0, z1), (w1, z1), (w1, z1 - LID_PAD_H), (w0, z1 - LID_PAD_H - t_in - 0.5)]
    if axis == "y":
        return _yz(prof, *along)
    return _xz(prof, *along)


# =====================================================================================
# Trays
# =====================================================================================
Z_REVEAL = ZT - P.REVEAL               # 41: the floor of the reveal under the lids, all round the plinth


def _tray_plan(qx: int, qy: int) -> tuple[list[tuple[float, float]], list[float]]:
    """A tray's plan outline and corner radii: R12 at the plinth's corner, R1 where a seam
    face meets an outer face. Each seam face stands SEAM off the cross where it is hidden and
    SEAM_SHOWN where it shows: beside the closure at an arm's end, and, on a front tray's
    spoke side, from the land's rear edge forward (beside the drip tray). It eases from one
    to the other over SEAM_EASE, in the hidden part: a square step that small would leave
    the edge chamfers a face narrower than a line to end on."""
    spoke = _shown_from("x", qy)
    pts = [(S, S), (END - SEAM_EASE, S), (END, SS), (HP, SS), (HP, HP), (SS, HP), (SS, spoke), (S, spoke - SEAM_EASE)]
    return _q(qx, qy, pts), [P.R_S, 0.0, 0.0, P.R_S, P.R_L, P.R_S, 0.0, 0.0]


def _shown_from(axis: str, qy: int) -> float:
    """How far along the wall whose normal is `axis` a tray's seam face starts to show (and
    stands at SEAM_SHOWN): the arm's end, or the land's rear edge on a front tray's spoke side."""
    return END if axis == "y" or qy > 0 else -LAND_Y1


def _reveal_cut(qx: int, qy: int) -> Part:
    """What the step under the lid takes off a tray's wall top: everything within REVEAL_DEPTH
    of an outer face above Z_REVEAL, and a C1 on the edge that leaves, built as a 45 degree
    plane along each outer face and a cone round the R12 corner (an edge chamfer cannot end
    on the seam faces' own top chamfers). A front tray's front is its bevel: no step there."""
    d, c = P.REVEAL_DEPTH, P.C_EDGE
    rear = qy > 0
    c0, big = HP - P.R_L, HP + 5.0
    z0, z1 = Z_REVEAL - c, Z_REVEAL

    def inside(t0: float, t1: float, za: float, zb: float) -> Part:
        """The tray's plan less a margin along its outer faces that grows from t0 at za to t1
        at zb."""
        keep = _xz([(-qx * 5.0, za), (qx * (HP - t0), za), (qx * (HP - t1), zb), (-qx * 5.0, zb)], -big, big)
        if not rear:
            return keep
        keep = keep & _yz([(-5.0, za), (HP - t0, za), (HP - t1, zb), (-5.0, zb)], -big, big)
        corner = box(qx * c0, qx * big, c0, big, za, zb)
        round_ = cyl_z(za, zb, qx * c0, c0, 2 * (P.R_L - t0)) if t0 == t1 else \
            Pos(qx * c0, c0, (za + zb) / 2) * Cone(P.R_L - t0, P.R_L - t1, zb - za)
        return (keep - corner) + (round_ & corner)

    slab = box(-big, big, -big, big, z0, z1) - inside(0.0, c, z0, z1)
    return slab + (box(-big, big, -big, big, z1, ZT + 1.0) - inside(d, d, z1, ZT + 1.0))


def _bevel_edge_cut(x: float, into: int) -> Part:
    """A C1 along the edge where a bevel face meets a face at x, the part on the `into` side:
    the seam between a front tray and the drip tray gets the same eased edges up the bevel
    as on the deck."""
    c = P.C_EDGE
    y0, z0 = P.BEVEL_P0
    down = Plane(origin=(x, y0, z0), x_dir=(1, 0, 0), z_dir=(0, 1, 1))     # its y axis points into the bevel wall
    return rprism(Pos(0, -1.0, -1.0) * down, [(-into * 0.1, -0.1), (into * c, -0.1), (into * c, 0.0), (0.0, c), (-into * 0.1, c)],
                  0.0, (ZD - z0 + 2.0) * SQ2)


def _tray_outer(qx: int, qy: int) -> Part:
    """The tray's outer body before the cavity: a plan prism with C0.6 on the bed edges and C1
    on the wall tops. Along the outer faces the wall top is stepped: the lid sits on the inner
    part, and the outer REVEAL_DEPTH stands a REVEAL lower with its own C1, so the lid floats
    on a shadow gap of the same width as every other seam (requirement 62). The front trays
    are cut on the bevel and get the land."""
    pts, radii = _tray_plan(qx, qy)
    # with the floor lip the spoke rests on: one outline on the bed, so one bed chamfer round it
    lip = _plan(_q(qx, qy, [(P.LIP[0], 24.0), (SS + 0.5, 24.0), (SS + 0.5, 168.0), (P.LIP[0], 168.0)]),
                [P.R_S] * 4, ZB, ZF)
    body = _plan(pts, radii, ZB, ZT) + lip
    body = _chamfer(body, lambda e: abs(e.center().Z - ZB) < 1e-6, P.C_FOOT)
    body = _chamfer(body, lambda e: abs(e.center().Z - ZT) < 1e-6, P.C_EDGE)
    if qy < 0:
        y0, z0 = P.BEVEL_P0
        body = body & _yz([(y0, z0), (y0, ZB - 1.0), (0.0, ZB - 1.0), (0.0, ZD + 5.0), (ZD + 5.0 - BEV, ZD + 5.0)],
                          -HP - 1.0, HP + 1.0)
    body = body - _reveal_cut(qx, qy)
    if qy < 0:
        # the land: the bevel wall carried up to z 45, from under the reveal's chamfer, so the reveal
        # ends on the land's rear face. Behind the bevel's inner face the side walls stay at z 42, so
        # the lid's 45 deg edge clears. C1 on its rear and side top edges: with the lid's sloping
        # edge a REVEAL behind its rear face, that seam has the section of every other one.
        zl, c = Z_REVEAL - P.C_EDGE, P.C_EDGE
        land = [(zl - BEV, zl), (P.BEVEL_P1[0], ZD), (LAND_Y1 - 2 * c, ZD), (LAND_Y1 - c, ZD - c), (zl - BEV_IN, zl)]
        across = [(qx * x, z) for x, z in ((SS, ZB), (HP, ZB), (HP, ZD - c), (HP - c, ZD), (SS + c, ZD), (SS, ZD - c))]
        body = body + (_yz(land, -HP - 1.0, HP + 1.0) & _xz(across, -HP - 1.0, 0.0) & _plan(pts, radii, ZB, ZD + 1.0))
        body = body - _bevel_edge_cut(qx * SS, qx)
    return body


def _tray_cavity(qx: int, qy: int) -> Part:
    """The bay. Its outer plan corner is rounded concentric with the tray's R12, so the wall
    keeps its thickness round the corner: a sharp inner corner there lies outside the R12
    round (12.7 mm from its centre) and would open a slit down the corner."""
    pts = _q(qx, qy, [(IN_SEAM, IN_SEAM), (IN_OUT, IN_SEAM), (IN_OUT, IN_OUT), (IN_SEAM, IN_OUT)])
    cav = _plan(pts, [0.0, 0.0, P.R_L - W, 0.0], ZF, ZD + 5.0)
    if qy < 0:
        top = ZD + 5.0
        cav = cav & _yz([(-IN_OUT, ZF), (-IN_SEAM, ZF), (-IN_SEAM, top), (top - BEV_IN, top),
                         (-IN_OUT, -IN_OUT + BEV_IN)], -HP, HP)
    return cav


def register_pads(qx: int, qy: int) -> list[tuple[str, float]]:
    """(the wall's normal axis, position along the wall) of a tray's three register pads: one
    round each frame screw. For the tests."""
    return [("y", qx * x) for x in P.TRAY_SCREW_XBEAM_X] + [("x", qy * P.TRAY_SCREW_SPOKE_Y)]


def _frame_screws(qx: int, qy: int) -> tuple[Part, Part, list[F]]:
    """Two M5 x 16 through the X-beam-side wall into the beam's front/rear slot, one through
    the spoke-side wall into the spoke's side slot; heads inside on octagonal pads, with
    washers, driven from inside before any electronics. Round each, on the wall's outer face,
    a register pad of the same outline fills the gap to the aluminium: the screw clamps wall
    and pad solid onto the cross's face (on its flats, either side of the slot mouth), so the
    three pads place the tray and every seam face stands its drawn distance off the cross.
    Each nut is a roll-in one (ROLL_IN_TNUT): it is set in its slot before the skeleton goes
    in, where no hand reaches it again, and its spring leaf holds it where the ruler put it.
    Both pads have a 45 degree keel under them (_frame_pad)."""
    add, cut, fs = [], [], []
    head = IN_SEAM + PAD_T + WASHER_T
    n = tnut_length(head - H)
    later = _later()
    for axis, c in register_pads(qx, qy):
        q = qy if axis == "y" else qx
        seam = SS if abs(c) > _shown_from(axis, qy) else S
        add.append(_frame_pad(axis, c, q * IN_SEAM, q * (IN_SEAM + PAD_T)))             # under the head
        add.append(_frame_pad(axis, c, q * seam, q * H))                               # the register pad
        cut.append(bore(axis, q * (H - 0.1), q * (IN_SEAM + PAD_T + 0.1), c, SLOT_Z, P.CLR["M5"], Z))
        if axis == "y":
            fs.append(F("M5", (c, q * head, SLOT_Z), (0, -q, 0), n, entry=(c, q * H, SLOT_Z), slot="x", before=later,
                        tnut=P.ROLL_IN_TNUT))
        else:
            fs.append(F("M5", (q * head, c, SLOT_Z), (-q, 0, 0), n, entry=(q * H, c, SLOT_Z), slot="y", before=later,
                        tnut=P.ROLL_IN_TNUT))
    return add, cut, fs


def _feet(qx: int, qy: int) -> tuple[Part, Part, list[F]]:
    """A boss on the floor over each foot, with a hex pocket open upward from the boss top for
    the foot screw's nut (dropped in from inside). The screw is the foot's (foot())."""
    x, y = qx * P.FOOT_XY, qy * P.FOOT_XY
    top = ZF + FOOT_BOSS_H
    add = cyl_z(ZF - 0.5, top, x, y, FOOT_BOSS_D)
    af, depth = FOOT_POCKET
    cut = bore("z", ZB - 0.1, top + 0.1, x, y, P.CLR["M5"]) + hex_z(top - depth, top + 0.1, x, y, af)
    return [add], [cut], []


def _notches(qx: int, qy: int) -> list[Part]:
    w, d = P.NOTCH
    out = [box(qx * (P.NOTCH_XBEAM_X - w / 2), qx * (P.NOTCH_XBEAM_X + w / 2), qy * (S - 1.0), qy * (IN_SEAM + 1.0),
               ZT - d, ZD + 1.0)]
    if qy > 0:
        for y in P.NOTCH_SPOKE_Y:
            out.append(box(qx * (S - 1.0), qx * (IN_SEAM + 1.0), qy * (y - w / 2), qy * (y + w / 2), ZT - d, ZD + 1.0))
    return out


# =====================================================================================
# Harness anchors (requirements 64, 65)
# =====================================================================================
SADDLE = "tie saddle"                 # the kind every station below reports
_AXES = {"x": 0, "y": 1, "z": 2}


def _axis_sign(v) -> tuple[int, int]:
    """(axis index, sign) of an axis direction given as a letter or a unit tuple."""
    if isinstance(v, str):
        return _AXES[v[-1]], -1 if v.startswith("-") else 1
    k = max(range(3), key=lambda i: abs(v[i]))
    return k, 1 if v[k] > 0 else -1


def _on_axes(k: int, pts, lo: float, hi: float) -> Part:
    """A profile extruded along axis k from lo to hi; its points are in the other two axes,
    in x, y, z order."""
    if k == 0:
        return _yz(pts, lo, hi)
    if k == 1:
        return _xz(pts, lo, hi)
    return _plan(pts, [0.0] * len(pts), lo, hi)


def tie_saddle(at, normal, along) -> Part:
    """One harness anchor, the same everywhere (params.TIE_BRIDGE): a bar standing off a
    surface between two posts. A 2.5 mm zip tie goes through the window behind the bar and
    round bar and bundle; the cable always runs ALONG the bar.

    `at` is the bar's centre, `normal` the direction out of the surface it stands on (Z for
    a floor, a horizontal axis for a wall's inner face) and `along` the bar's axis; both are
    axis letters ('x', '-y') or unit tuples. The surface is TIE_BRIDGE's gap plus half the
    bar's thickness behind `at`, and the posts run 0.5 mm into it. Three mountings, each
    printing with its tray floor-down:

        floor               the bar bridges between two pedestals;
        wall, bar level     posts with 45 degree undersides, the bar bridging between them;
        wall, bar upright   a post with a 45 degree underside carries the bar; the upper
                            post's underside rises at 45 degrees from the wall to the bar,
                            so the window is the full length at the bar and narrower at
                            the wall.

    Keep params.TIE_ROOM clear beyond the bar (tie_room) for the bundle and the tie's head."""
    L, h, g, t = P.TIE_BRIDGE
    post = P.TIE_POST
    k, s = _axis_sign(normal)
    j, _ = _axis_sign(along)
    assert j != k, "the bar lies in the surface"
    i = 3 - j - k                                         # the axis across the bar, in the surface
    face = at[k] - s * (g + t / 2)
    n0, n1, nb = face - s * 0.5, face + s * (g + t), face + s * g
    a0, a1 = at[j] - L / 2, at[j] + L / 2
    c0, c1 = at[i] - h / 2, at[i] + h / 2

    def span(lo_j, hi_j, lo_n, hi_n) -> Part:
        """A box over those ranges along the bar and along the normal, the bar's width across."""
        r = [None, None, None]
        r[j], r[k], r[i] = (lo_j, hi_j), tuple(sorted((lo_n, hi_n))), (c0, c1)
        return box(*r[0], *r[1], *r[2])

    if k == 2:                                            # on a floor
        return span(a0 - 0.1, a1 + 0.1, nb, n1) + span(a0 - post, a0, n0, n1) + span(a1, a1 + post, n0, n1)
    if j != 2:                                            # on a wall, the bar level: profiles in (normal, z)
        z1, z0 = c1, c0
        post_prof = [(n0, z1), (n1, z1), (n1, z0), (n0, z0 - (g + t + 0.5))]
        bar_prof = [(nb, z1), (n1, z1), (n1, z0), (nb, z0)]
        out = _on_axes(j, bar_prof, a0 - 0.1, a1 + 0.1)
        for lo, hi in ((a0 - post, a0), (a1, a1 + post)):
            out += _on_axes(j, post_prof, lo, hi)
        return out
    # on a wall, the bar upright: one silhouette in (normal, z), less the window with its 45 degree roof
    body = [(n0, a0 - post - (g + t + 0.5)), (n1, a0 - post), (n1, a1 + post), (n0, a1 + post)]
    window = [(face, a0), (nb, a0), (nb, a1), (face, a1 - g)]
    return _on_axes(i, body, c0, c1) - _on_axes(i, window, c0 - 0.1, c1 + 0.1)


def tie_room(at, normal, along) -> Part:
    """The space a saddle's bundle and tie head need: TIE_ROOM beyond the bar, over the bar
    and both posts. Nothing but the cables it holds may stand in it."""
    L, h, g, t = P.TIE_BRIDGE
    k, s = _axis_sign(normal)
    j, _ = _axis_sign(along)
    i = 3 - j - k
    r = [None, None, None]
    r[j] = (at[j] - L / 2 - P.TIE_POST, at[j] + L / 2 + P.TIE_POST)
    r[k] = tuple(sorted((at[k] + s * t / 2, at[k] + s * (t / 2 + P.TIE_ROOM))))
    r[i] = (at[i] - h / 2, at[i] + h / 2)
    return box(*r[0], *r[1], *r[2])


def tie_window(at, through, along, depth: float) -> Part:
    """The same window where a cable lies on the edge of a wall, a fin or a plate: TIE_BRIDGE's
    length along the cable by its gap, cut through the host (`depth` along `through`, centred
    on `at`) with params.TIE_WEB of host left between it and the edge the cable lies on. That
    web is the bar: the tie goes through the window and round web and cable."""
    L, _, g, _ = P.TIE_BRIDGE
    k, _ = _axis_sign(through)
    j, _ = _axis_sign(along)
    i = 3 - j - k
    r = [None, None, None]
    r[j], r[k], r[i] = (at[j] - L / 2, at[j] + L / 2), (at[k] - depth / 2, at[k] + depth / 2), (at[i] - g / 2, at[i] + g / 2)
    return box(*r[0], *r[1], *r[2])


@dataclass(frozen=True)
class Anchor:
    """One harness station on a tray, as the harness needs it: `at` is the middle of the bar
    (of the web, over a tie window), `along` the way the cable runs over it, `off` the side
    of the bar the cable lies on (out of the surface the saddle stands on), `reach` how far
    from `at` the face it lies on is, `host` the part that carries it."""
    at: tuple[float, float, float]
    along: tuple[int, int, int]
    off: tuple[int, int, int]
    reach: float
    host: str
    kind: str = SADDLE


# The quarter points of the cable notches that carry a saddle. A bundle lies along the bar on its
# way to the notch's middle, so a saddle serves what comes along the wall from its own side of the
# notch; a quarter point no run comes to has none. On the X-beam-side walls 'a' is the one nearer
# the column; on the rear trays' spoke-side walls they are numbered from the X beam back (3 and 4
# are the console's, between the two notches).
NOTCH_TIES = ("TB-FL-a", "TB-FR-a", "TB-RL-Sa", "TB-RL-E2", "TB-RL-E5", "TB-RL-E6", "TB-RR-Sa", "TB-RR-W2", "TB-RR-W5")


def _notch_saddles(qx: int, qy: int) -> dict[str, tuple]:
    """The saddles under a tray's cable notches (NOTCH_TIES), each at a quarter point of its
    notch, TIE_BRIDGE_DROP under the notch floor: a bundle is tied where it enters a bay, so
    a pull from outside stops there and lifting a lid never tugs a connector. Station name ->
    (bar centre, normal, along), as tie_saddle takes them."""
    w, d = P.NOTCH
    _, h, g, t = P.TIE_BRIDGE
    q = QUAD_NAME[(qx, qy)]
    z = ZT - d - P.TIE_BRIDGE_DROP - h / 2
    off = IN_SEAM + g + t / 2
    side = "S" if qy > 0 else ""
    out = {f"TB-{q}-{side}{n}": ((qx * (P.NOTCH_XBEAM_X + sgn * w / 4), qy * off, z), (0, qy, 0), "x")
           for n, sgn in (("a", -1), ("b", 1))}
    if qy > 0:
        wall = "E" if qx < 0 else "W"
        ys = [y + sgn * w / 4 for y in P.NOTCH_SPOKE_Y for sgn in (-1, 1)]
        for n, y in zip((1, 2, 5, 6), ys):
            out[f"TB-{q}-{wall}{n}"] = ((qx * off, y, z), (qx, 0, 0), "y")
    return {name: station for name, station in out.items() if name in NOTCH_TIES}


# Where the force and encoder cables enter the rear-left bay. They leave the column's back slot
# on one bend into the spoke channel and take a second, to the left, so they cross that bay's
# spoke-side wall square, two bends behind the slot's cavity. A window in the wall itself would
# put the tie parallel to a cable that crosses the wall; the window is in a fin that stands on
# from the wall into the bay, along the cables, and its web is the bar. The fin ends short of
# the Edge board's edge, so the board still lifts straight out past it.
RLQ = "RL-Q"
RLQ_Y = H - (P.SLOT_LIP + P.SLOT_DEPTH) / 2 + 2 * P.SIGNAL_CABLE_BEND      # 77.6


def _rlq_fin() -> tuple[float, float, float, float]:
    """(x at the wall, x at the tip, top z, window centre z) of RL-Q's fin. Its top stands
    CABLE_ROOM over the notch's floor: the cables come down onto the web and pass the wall
    clear of it."""
    L, _, g, _ = P.TIE_BRIDGE
    top = P.NOTCH_RLQ[2] + P.CABLE_ROOM
    return -IN_SEAM, -IN_SEAM - (L + 2 * P.TIE_POST), top, top - P.TIE_WEB - g / 2


def _rlq_station() -> tuple:
    """(bar centre, normal, along): the fin's web, the cables lying on it along X."""
    x0, x1, top, _ = _rlq_fin()
    return ((x0 + x1) / 2, RLQ_Y, top - P.TIE_WEB / 2), Z, "x"


def _rlq(qx: int, qy: int) -> tuple[list[Part], list[Part]]:
    """RL only: the third notch in the spoke-side wall, deeper than the other two, and the
    fin beside it with the tie window."""
    if (qx, qy) != (-1, 1):
        return [], []
    y0, y1, floor = P.NOTCH_RLQ
    _, h, g, _ = P.TIE_BRIDGE
    x0, x1, top, zw = _rlq_fin()
    low = zw - g / 2 - P.TIE_WEB                          # as much fin under the window as over it
    fin = _xz([(x0 + 0.5, floor), (x0, floor), (x0, top), (x1, top), (x1, low), (x0 + 0.5, low - (x0 + 0.5 - x1))],
              RLQ_Y - h / 2, RLQ_Y + h / 2)
    notch = box(x0, -S + 1.0, y0, y1, floor, ZD + 1.0)
    return [fin], [notch, tie_window(((x0 + x1) / 2, RLQ_Y, zw), "y", "x", h + 1.0)]


def harness_anchors(L=None) -> dict[str, Anchor]:
    """Every anchor the trays carry for the harness, by station name: the saddles under the
    cable notches and RL-Q, each with what the harness needs to lay a cable on it (Anchor).
    None depends on the layout. The console's stations are in parts.console."""
    unit = {"x": X, "y": Y, "z": Z}
    _, _, _, t = P.TIE_BRIDGE
    out = {}
    for q, (qx, qy) in QUADS.items():
        for name, (at, normal, along) in _notch_saddles(qx, qy).items():
            out[name] = Anchor(at, unit[along], normal, t / 2, f"tray_{q}")
    at, normal, along = _rlq_station()
    out[RLQ] = Anchor(at, unit[along], normal, P.TIE_WEB / 2, "tray_rl")
    return out


def _pin_hole(x: float, y: float) -> Part:
    """Locating-pin hole in a wall top. Round: every lid's last move is a turn about its far
    edge, which brings the pins straight down."""
    return cyl_z(ZT - PIN_L, ZT + 1.0, x, y, PIN_HOLE_D)


def _lid_features(qx: int, qy: int) -> tuple[list[Part], list[Part]]:
    """Pads, screw holes, pin holes, windows and rests that take the lids."""
    add, cut = [], []
    zs = P.LID_SCREW_Z
    if qy > 0:
        for c in P.REAR_LID_SCREW_X:
            x = qx * c
            add.append(_slab("y", qy, LID_PAD_T, ZT, (x - 12.0, x + 12.0), qy * IN_OUT))
            cut.append(bore("y", qy * (HP + 0.1), qy * (IN_OUT - LID_PAD_T - 0.1), x, zs, P.CLR["M3"], Z))
            cut.append(bore("y", qy * (HP + 0.1), qy * (HP - CB_DEPTH), x, zs, CB_D, Z))
            cut.append(_pin_hole(qx * (c + 7.0), qy * (HP - PIN_IN)))
        return add, cut
    # front trays: one side screw, two pins (outer side and spoke side), the rear lid's windows
    y = P.FRONT_LID_SCREW_Y
    yp = y - 10.0
    add.append(_slab("x", qx, LID_PAD_T, ZT, (y - 16.0, y + 12.0), qx * IN_OUT))
    cut.append(bore("x", qx * (HP + 0.1), qx * (IN_OUT - LID_PAD_T - 0.1), y, zs, P.CLR["M3"], Z))
    cut.append(bore("x", qx * (HP + 0.1), qx * (HP - CB_DEPTH), y, zs, CB_D, Z))
    cut.append(_pin_hole(qx * (HP - PIN_IN), yp))
    add.append(_slab("x", -qx, LID_PAD_T, ZT, (yp - 6.0, yp + 6.0), qx * IN_SEAM))
    cut.append(_pin_hole(qx * (S + PIN_IN), yp))
    # windows for the rear lid's tongues, through the X-beam-side wall
    for c in P.REAR_LID_TONGUE_X:
        cut.append(_yz(_rear_tongue(WINDOW_CLR), qx * (c - WINDOW_W / 2), qx * (c + WINDOW_W / 2)))
    # rests under the land: the front lid's edge lies on their flat tops. Each is a rib down the bevel's whole
    # inner face to the front wall, so it grows off that wall at 45 degrees and no part of it starts in the air
    c2 = BEV_IN - REST_W * SQ2
    y0 = -IN_OUT - 0.5
    prof = [(y0, y0 + c2), (y0, y0 + BEV_IN + 1.0), (ZT - BEV_IN - 1.0, ZT), (ZT - c2, ZT)]
    for c in P.FRONT_LID_REST_X:
        for sgn in (-1, 1):
            add.append(_yz(prof, qx * (c + sgn * REST_GAP / 2), qx * (c + sgn * (REST_GAP / 2 + REST_RIB))))
    return add, cut


def tray(qx: int, qy: int) -> Part:
    """One quadrant tray, spec section 4. Walls 3, floor 4 with a lip under the spoke, R12 at
    the outer plan corner and R1 at the seams, C0.6 on the bed edges, C1 on the wall tops."""
    from . import console
    part = _tray_outer(qx, qy) - _tray_cavity(qx, qy)
    adds, cuts, fs = [], [], []
    for a, c, f in (_frame_screws(qx, qy), _feet(qx, qy)):
        adds += a
        cuts += c
        fs += f
    la, lc = _lid_features(qx, qy)
    qa, qc = _rlq(qx, qy)
    adds += la + qa + [tie_saddle(*st) for st in _notch_saddles(qx, qy).values()]
    cuts += lc + qc + _notches(qx, qy)
    c_add, c_cut, c_fs = console.tray_features(qx, qy)
    for a in adds:
        part = part + a
    if c_add is not None:
        part = part + c_add
    for c in cuts:
        part = part - c
    if c_cut is not None:
        part = part - c_cut
    return _with(part, fs + list(c_fs or []))


# =====================================================================================
# Lids
# =====================================================================================
def _deck(pts, radii, outer) -> Part:
    """The 3 mm deck, z 42..45: C1 on every top edge, and C1 on the outer bottom edges so it
    makes the V-reveal at z 42 with the trays' C1. (The spec's C_SIG 3 top perimeter does
    not fit a 3 mm deck together with that C1: 3 + 1 > 3.)"""
    deck = _plan(pts, radii, ZT, ZD)
    deck = _chamfer(deck, lambda e: abs(e.center().Z - ZT) < 1e-6 and outer(e.center()), P.C_EDGE)
    deck = _chamfer(deck, lambda e: abs(e.center().Z - ZD) < 1e-6, P.C_EDGE)
    return deck


def _outer_test(qx: int, qy: int):
    """True for points on the plinth's outer faces (side, rear) or a rear lid's R12 corner arc."""
    cx, cy = qx * (HP - P.R_L), HP - P.R_L                   # the R12 corner's centre

    def outer(c) -> bool:
        if abs(abs(c.X) - HP) < 1e-3 or (qy > 0 and abs(c.Y - HP) < 1e-3):
            return True
        return qy > 0 and abs(c.X - cx) <= P.R_L + 1e-3 and abs(c.Y - cy) <= P.R_L + 1e-3 and \
            abs(math.hypot(c.X - cx, c.Y - cy) - P.R_L) < 0.5
    return outer


def _peaked_hex(axis: str, a0: float, a1: float, c: float, z: float, af: float) -> Part:
    """A hex pocket along `axis` ('x' or 'y') for a lid, which prints deck-down: a corner up
    and down as geom.hex_x cuts it, and toward the print's top (-Z here) the two flats beside
    that corner give way to a 45 degree peak, like geom.bore's teardrop."""
    r = af / math.sqrt(3)
    peak = [(-af / 2, 0.0), (af / 2, 0.0), (af / 2, -r / 2), (0.0, -r / 2 - af / 2), (-af / 2, -r / 2)]
    if axis == "x":
        return hex_x(a0, a1, c, z, af) + _yz([(c + u, z + w) for u, w in peak], a0, a1)
    return hex_y(a0, a1, c, z, af) + _xz([(c + u, z + w) for u, w in peak], a0, a1)


def lid_boss_foot() -> float:
    """z of a lid boss's lowest edge, the ridge under its nut pocket's peak: what runs along a
    wall under a boss passes below this."""
    af = P.NUT_AF["M3"] + LID_NUT_FIT
    return P.LID_SCREW_Z - (af / math.sqrt(3) / 2 + af / 2) - LID_BOSS_WALL


def lid_nut_ridge() -> tuple[float, float, float]:
    """A lid nut's two keeper ridges: (from, to along the shank from the head's seat, the gap
    between their crests). One stands on each upright flat of the pocket, in the boss's last
    LID_BOSS_WALL behind the seated nut, its foot at the pocket's mouth: a crush rib
    (CLOSURE_RIB) across the nut's way in. The screw draws the nut past them and they close
    behind it, so the nut stays when its screw is out and the lid is turned over."""
    rw, _, rh = P.CLOSURE_RIB
    far = LID_NUT_AT + P.NUT_H["M3"] + LID_BOSS_WALL                        # the boss's inner face
    return far - rw, far, P.NUT_AF["M3"] + LID_NUT_FIT - 2 * rh


LID_NUT_AT = 6.0                      # a lid nut this far along its M3 x 10's shank from the head


def _lid_boss(axis: str, cx: float, cy: float, sgn: int) -> tuple[Part, Part, F]:
    """A boss hanging from the deck for an M3 x 10 driven from outside along `axis` (sgn = +1
    when the head is on the + side): LID_BOSS_D across the screw, its outer face at (cx, cy)
    a FIT off the tray's pad. The nut goes into a hex pocket (_peaked_hex, LID_NUT_FIT over
    its flats) from the boss's inner face, past two keeper ridges (lid_nut_ridge), and the
    screw pulls it against the pocket's end. The boss ends LID_BOSS_WALL behind the nut: a
    nut set in the pocket's mouth, on the ridges, is already on the screw's tip, which draws
    it home. Its underside follows the pocket's peak LID_BOSS_WALL off it, a gable with a
    flat ridge, so the cables laid along the wall pass under its shoulders."""
    zs = P.LID_SCREW_Z
    head = HP - CB_DEPTH
    r = LID_BOSS_D / 2
    af = P.NUT_AF["M3"] + LID_NUT_FIT
    outer = (cx if axis == "x" else cy) * sgn               # the boss's outer face, positive
    seat = head - LID_NUT_AT
    inner = seat - P.NUT_H["M3"] - LID_BOSS_WALL
    z0 = lid_boss_foot()
    ridge = LID_BOSS_WALL * (SQ2 - 1.0)                     # half the flat a wall's offset from the peak leaves at z0
    lo, hi = sorted((sgn * inner, sgn * outer))
    across = cy if axis == "x" else cx
    section = [(across + u, w) for u, w in ((-r, ZT + 0.5), (r, ZT + 0.5), (r, z0 + r - ridge), (ridge, z0),
                                            (-ridge, z0), (-r, z0 + r - ridge))]
    boss = (_yz if axis == "x" else _xz)(section, lo, hi)
    cut = bore(axis, sgn * (outer + 0.1), sgn * (inner - 0.1), across, zs, P.CLR["M3"], NZ)   # teardrop, as the lid prints
    cut += _peaked_hex(axis, *sorted((sgn * seat, sgn * (inner - 0.1))), across, zs, af)
    # the keeper ridges: each runs the height of its upright flat, from the peak's foot (the print's top) down into
    # the hex's lower flats, so it is a ridge up a wall as it prints
    t0, t1, _ = lid_nut_ridge()
    rh = P.CLOSURE_RIB[2]
    corner = af / math.sqrt(3)
    for side in (-1, 1):
        flat = across + side * af / 2
        tri = [(sgn * (head - t0), flat), (sgn * (head - t1), flat), (sgn * (head - (t0 + t1) / 2), flat - side * rh)]
        cut -= _plan(tri if axis == "x" else [(v, u) for u, v in tri], [0.0] * 3, zs - corner / 2, zs + corner)
    f = F("M3", (sgn * head, cy, zs) if axis == "x" else (cx, sgn * head, zs),
          (-sgn, 0, 0) if axis == "x" else (0, -sgn, 0), 10.0, nut_at=LID_NUT_AT)
    return boss, cut, f


FRONT_PIVOT = (ZT - LID_FACE + LID_NOSE, ZT)         # (-126.96, 42): a front lid's front bottom edge, lying on the rests:
                                                 # the line its last move turns about
RIB_Z0 = ZT - P.LID_RIB[1]            # 34: the ribs' underside
RIB_NEVER_OVER = ("p2_module",)       # no rib over it at any height: its seat's height is drawn, and its card comes out upward


@lru_cache(maxsize=1)
def _bay_contents() -> tuple[tuple[str, Part, float], ...]:
    """(name, part, top z) of everything the console and electronics modules put in the bays,
    where it sits."""
    from . import console, electronics
    return tuple((k, p, p.bounding_box().max.Z) for m in (console, electronics)
                 for k, p in m.assembly_parts(None).items())


def _rib_pieces(axis: str, c: float, a0: float, a1: float, cut_by: list | None = None) -> list[tuple[float, float]]:
    """The stretches of a rib along `axis` ('x' or 'y') at cross position c, from a0 to a1,
    that keep their headroom: the rib is cut back LID_RIB_GAP clear of every bay part that
    comes within LID_RIB_HEADROOM of its underside, and of the P2 module whatever its
    height. Today that is K1 and the P2; if another part is raised later, the ribs give way
    to it. Pieces under LID_RIB_MIN are dropped. `cut_by` collects the names that cut it."""
    g = P.LID_RIB_GAP
    hw = P.LID_RIB[0] / 2 + g
    lo, hi = sorted((a0, a1))
    pieces = [(lo, hi)]
    for name, part, top in _bay_contents():
        z0 = min(RIB_Z0 - P.LID_RIB_HEADROOM, top - 1.0 if name in RIB_NEVER_OVER else ZT)
        if top <= z0:
            continue
        probe = box(lo, hi, c - hw, c + hw, z0, ZT) if axis == "x" else box(c - hw, c + hw, lo, hi, z0, ZT)
        hit = probe & part
        if hit.volume < 1e-6:
            continue
        if cut_by is not None:
            cut_by.append(name)
        hb = hit.bounding_box()
        k0, k1 = (hb.min.X - g, hb.max.X + g) if axis == "x" else (hb.min.Y - g, hb.max.Y + g)
        pieces = [q for p0, p1 in pieces for q in ((p0, min(p1, k0)), (max(p0, k1), p1)) if q[1] > q[0]]
    return [q for q in pieces if q[1] - q[0] >= P.LID_RIB_MIN]


def lid_ribs(qx: int, qy: int, cut_by: list | None = None) -> list[tuple[str, float, float, float]]:
    """The stiffening ribs of lid (qx, qy) as (axis, cross position, from, to): one along X
    and one along Y, crossing near the bay's centre, cut back where they lack headroom."""
    lo, hi = IN_SEAM + 2.0, IN_OUT - 2.0
    if qy > 0:
        xr, yr = P.LID_RIB_REAR
        y_end = IN_OUT - 2.5                                           # into the lid's rear-wall rib
        if qx < 0:
            xr, y_end = P.LID_RIB_REAR_RL_X, IN_OUT - LID_PAD_T - 2.0   # short of the rear lid-screw pad
        ys = (lo, y_end)
    else:
        xr, yr = P.LID_RIB_FRONT
        ys = (-(BEV_IN - ZT) + 8.0, -lo)                               # from 8 behind the bevel's inner face at z 42
    out = [("y", qx * xr, a, b) for a, b in _rib_pieces("y", qx * xr, *ys, cut_by)]
    return out + [("x", yr, a, b) for a, b in _rib_pieces("x", yr, qx * lo, qx * hi, cut_by)]


def _lid_ribs(qx: int, qy: int) -> list[Part]:
    """Two crossing ribs under the deck (LID_RIB wide, z 34..42): the 3 mm deck spans ~148 mm
    and oil-cans under a hand without them. Lids print deck-down,
    so they grow off the deck. They stay 2 mm off the walls, and they are cut back wherever
    a part in the bay stands close under them (_rib_pieces): K1, which keeps its 3 mm to
    the deck. RL's Y rib runs beside the P2 module and the Prop Plug, and its X rib is cut
    over the P2."""
    hw = P.LID_RIB[0] / 2
    out = []
    for axis, c, a, b in lid_ribs(qx, qy):
        if axis == "y":
            out.append(box(c - hw, c + hw, a, b, RIB_Z0, ZT + 0.5))
        else:
            out.append(box(a, b, c - hw, c + hw, RIB_Z0, ZT + 0.5))
    return out


def lap_tongue() -> tuple[float, float, float, float, float, float]:
    """(x0, x1, y0, y1, z0, z1) of the drip lip under the seam between the front lids: a wedge
    on FR's edge, LID_LAP tall there, whose top falls at 45 degrees across the reveal and on
    under FL's strip, so it prints deck-down off the edge with nothing under it in the air.
    From just behind the drip tray to where FR's edge turns in under the turret."""
    t = P.LID_LAP
    return (SS - t, SS, P.DRIP_Y1 + P.REVEAL + 2 * P.FIT, P.LID_APRON[1] - P.R_S, ZT, ZT + t)


def _lap_section(grow: float = 0.0) -> list[tuple[float, float]]:
    """The drip lip's (x, z) section (grow = 0), or what FL's strip gives way to over it: the
    same wedge with `grow` more between the two 45 degree faces."""
    x0, x1, _, _, z0, z1 = lap_tongue()
    up = grow * SQ2
    return [(x1 + 0.5, z0), (x1 + 0.5, z1 + up), (x1, z1 + up), (x0 - up, z0)]


def signal_cut() -> Part:
    """What the rear lids' shared cut-out behind the column's back slot takes out of the
    deck (SIGNAL_CUT). It is cut after the deck's edges are eased, so its own edges stay
    square: the hood stands over it, and the hood's liner bears on its sides and end over
    the deck's whole thickness."""
    w, depth = P.SIGNAL_CUT
    return _plan([(-w / 2, H - 1.0), (w / 2, H - 1.0), (w / 2, H + depth), (-w / 2, H + depth)],
                 [0.0, 0.0, P.R_S, P.R_S], ZT - 1.0, ZD + 1.0)


def lid(qx: int, qy: int) -> Part:
    """One quadrant lid, spec section 5: a 3 mm deck (z 42..45) printed deck-down, located by
    ribs and pins, held down at one edge (a front lid's 45 deg edge under the bevel land, a
    rear lid's tongues in the front tray's windows) and by M3 x 10 from outside at the other.
    Nothing hangs deeper than the 12 mm screw bosses, so a lid lifts clear of the walls with
    30 mm of headroom: the right-hand lids come out under the motor bracket.

    Every edge that shows stands a REVEAL from its neighbour: SEAM_SHOWN round the column and
    beside the drip tray, the strip's end on the column's +X face. The one seam with nothing
    under it, between the two front lids in front of the turret, has a floor: lap_tongue."""
    outer = _outer_test(qx, qy)
    adds, cuts, fs = [], [], []
    rib_h = 6.0
    ax, ay0, ay1 = P.LID_APRON
    hw = P.LID_RIB[0] / 2
    if qy < 0:
        y_strip = P.DRIP_Y1 + P.REVEAL                           # the strip's front edge, a reveal behind the drip tray
        if qx > 0:                                               # FR: back from under the motor bracket's apron
            pts = [(ax, -SS), (HP, -SS), (HP, FRONT_LID_Y0), (SS, FRONT_LID_Y0), (SS, ay0), (ax, ay0)]
            radii = [P.R_S] * 5 + [0.0]                          # the step's inner corner square: R1 on both would
                                                                 # leave half a millimetre of edge between them
            _, _, ly0, ly1, _, _ = lap_tongue()
            adds.append(_xz(_lap_section(), ly0, ly1))
        else:                                                    # FL: with the strip in front of the column. Behind
            xs = P.LID_STRIP_X - P.FIT                           # the turret's front wall its end eases a FIT back
            pts = [(xs, -SS), (-HP, -SS), (-HP, FRONT_LID_Y0), (-SS, FRONT_LID_Y0), (-SS, y_strip),   # from the apron's
                   (P.LID_STRIP_X, y_strip), (P.LID_STRIP_X, ay0), (xs, ay0 + 4 * P.FIT)]             # face: it passes
            radii = [P.R_S] * 6 + [0.0, 0.0]                     # the apron on its way in
            ry, rx0, rx1 = P.LID_STRIP_RIB
            adds.append(box(rx0, rx1, ry - hw, ry + hw, RIB_Z0, ZT + 0.5))
            # the lower edge of the strip's end is eased a FIT off FR's drip lip, its whole length: the lip
            # stops the strip's free end under a hand
            cuts.append(_xz(_lap_section(P.FIT), y_strip - 1.0, -SS + 1.0))
        part = _deck(pts, radii, outer)                          # no R12: the front corner lies under the land
        # the front edge: 45 deg, parallel to the bevel's inner face, 1 mm off it, under the land, down to a nose
        yn = FRONT_PIVOT[0]
        part = part & _yz([(yn, ZT), (yn, yn + LID_FACE), (ZD - LID_FACE, ZD), (0.0, ZD), (0.0, ZT)], -HP - 1, HP + 1)
        # ribs against both side walls, pins into their tops
        for y0, y1 in ((-110.0, -90.0), (-45.0, -25.0)):
            adds.append(box(qx * (IN_OUT - 0.5 - 2.0), qx * (IN_OUT - 0.5), y0, y1, ZT - rib_h, ZT + 0.5))
            adds.append(box(qx * (IN_SEAM + 0.5), qx * (IN_SEAM + 2.5), y0, y1, ZT - rib_h, ZT + 0.5))
        yp = P.FRONT_LID_SCREW_Y - 10.0
        for x in (qx * (HP - PIN_IN), qx * (S + PIN_IN)):
            adds.append(cyl_z(ZT - PIN_L, ZT + 0.5, x, yp, PIN_D))
        b, c, f = _lid_boss("x", qx * (IN_OUT - LID_PAD_T - P.FIT), P.FRONT_LID_SCREW_Y, qx)
        adds.append(b)
        cuts.append(c)
        fs.append(f)
    else:
        cw = P.COLUMN_SLOT_CUT / 2
        pts = [(ax if qx > 0 else SS, -H)]                       # RR: back from under the apron
        half = P.REVEAL / 2
        pts += [(HP, -H), (HP, HP), (half, HP), (half, SS), (SS, SS)]
        if qx > 0:
            pts += [(SS, ay1), (ax, ay1)]
        else:                                                    # RL: the -X slot's width, for the switch leads
            pts += [(SS, cw), (H + P.COLUMN_SLOT_CUT_NX, cw), (H + P.COLUMN_SLOT_CUT_NX, -cw), (SS, -cw)]
        radii = [P.R_L if p == (HP, HP) else 0.0 if p == (ax, ay1) else P.R_S for p in pts]   # as on FR's step
        pts = _q(qx, 1, pts)
        part = _deck(pts, radii, outer)
        # behind the column the two rear lids share one cut-out: the force and encoder cables leave
        # the back slot just over the deck and go down through it on their bend
        cuts.append(signal_cut())
        if qx > 0:                                               # RR: the motor leads' slot, under the motor turret
            cuts.append(lead_slot())
        # No drops over the X-beam end or the rear spoke end: one there would sit between two
        # trays' wall ends and lock the lid, and the end closures' risers close those openings.
        # No legs on the X beam either: a leg under the motor could not be lifted out. A rib
        # under the strip over the beam carries it instead, clear of the cable notches' x
        # (NOTCH_XBEAM_X +- 15).
        tw = REAR_TONGUE[0]
        for c in P.REAR_LID_TONGUE_X:
            # its root, up into the deck; in front it follows the C1 of the deck's lower edge, so no ledge is left there
            root = [(-H, REAR_TONGUE_Z0), (-11.0, REAR_TONGUE_Z0), (-11.0, ZT + 0.5), (-H + 0.5, ZT + 0.5), (-H, ZT + P.C_EDGE)]
            adds.append(_yz(root, qx * (c - tw / 2), qx * (c + tw / 2)))
            adds.append(_yz(_rear_tongue(), qx * (c - tw / 2), qx * (c + tw / 2)))
        xr = qx * P.LID_RIB_REAR[0]
        adds.append(box(xr - hw, xr + hw, *P.LID_CHANNEL_RIB_Y, RIB_Z0, ZT + 0.5))
        for x0, x1 in ((25.0, 45.0), (85.0, 105.0)):
            adds.append(box(qx * x0, qx * x1, IN_OUT - 2.5, IN_OUT - 0.5, ZT - rib_h, ZT + 0.5))
        for y0, y1 in ((40.0, 60.0), (120.0, 140.0)):
            adds.append(box(qx * (IN_OUT - 2.5), qx * (IN_OUT - 0.5), y0, y1, ZT - rib_h, ZT + 0.5))
        for c in P.REAR_LID_SCREW_X:
            adds.append(cyl_z(ZT - PIN_L, ZT + 0.5, qx * (c + 7.0), HP - PIN_IN, PIN_D))
            b, cc, f = _lid_boss("y", qx * c, IN_OUT - LID_PAD_T - P.FIT, 1)
            adds.append(b)
            cuts.append(cc)
            fs.append(f)
    adds += _lid_ribs(qx, qy)
    for a in adds:
        part = part + a
    for c in cuts:
        part = part - c
    return _with(part, fs)


# --- how the lids go on (requirement 22) ---------------------------------------------------
# The line a rear lid's last move turns about: over the tongues' tips, where their sloping
# tops stay parallel to the windows' roofs (2.5 mm lower and the tops rise into the roofs).
REAR_PIVOT = (-20.0 - REAR_TONGUE[2], REAR_TONGUE_Z0 + REAR_TONGUE[1] + 2.5)   # (-24, 38)


def _lid_pose(theta: float, dy: float, dz: float, pivot: tuple[float, float], dx: float = 0.0) -> Location:
    """The seated lid turned `theta` degrees about the X-parallel line through pivot (y, z),
    its far edge up, then moved (dx, dy, dz)."""
    y0, z0 = pivot
    return Pos(dx, dy, dz) * Pos(0.0, y0, z0) * Rot(theta, 0.0, 0.0) * Pos(0.0, -y0, -z0)


def _ramp(a: float, b: float, step: float) -> list[float]:
    n = max(1, math.ceil(abs(b - a) / step - 1e-9))
    return [a + (b - a) * k / n for k in range(1, n + 1)]


def lid_fitting(qx: int, qy: int) -> list[Location]:
    """The fitting motion of lid (qx, qy), as poses of the seated lid from clear of the
    machine to seated; taking it off is the same backwards. test_plinth sweeps every pose
    against the machine.

    Rear lids (after their two rear M3 are out): hold the lid with its rear edge up
    REAR_LID_FIT[0] degrees (about 14 mm) and bring it in from behind, 10 mm above the
    walls: the right one passes under the motor bracket. Set it down 5 mm back, slide it
    forward until the tongues stop in the front tray's windows, lower the rear edge onto
    its pins.

    Front lids (one side M3): bring the lid in from the side with its rear edge up
    FRONT_LID_FIT[0] degrees (about 19 mm), 8 mm above the walls and 1.75 mm back: the right
    one passes under the motor bracket, and neither can go further back, for the column.
    Set its front edge down on the rests, push it forward under the land, lower the rear
    edge onto its pins. The right one goes on first: the left one's strip comes down over
    its drip lip (lap_tongue), and comes off before it."""
    if qy > 0:
        th, back, up = P.REAR_LID_FIT
        poses = [_lid_pose(th, dy, up, REAR_PIVOT) for dy in [2 * HP] + _ramp(2 * HP, back, 20.0)]
        poses += [_lid_pose(th, back, dz, REAR_PIVOT) for dz in _ramp(up, 0.0, 2.0)]
        poses += [_lid_pose(th, dy, 0.0, REAR_PIVOT) for dy in _ramp(back, 0.0, 0.5)]
        return poses + [_lid_pose(a, 0.0, 0.0, REAR_PIVOT) for a in _ramp(th, 0.0, 0.5)]
    th, back, up = P.FRONT_LID_FIT
    side = qx * (HP + 25.0)
    poses = [_lid_pose(th, back, up, FRONT_PIVOT, dx) for dx in [side] + _ramp(side, 0.0, 20.0)]
    poses += [_lid_pose(th, back, dz, FRONT_PIVOT) for dz in _ramp(up, 0.0, 2.0)]
    poses += [_lid_pose(th, dy, 0.0, FRONT_PIVOT) for dy in _ramp(back, 0.0, 0.5)]
    return poses + [_lid_pose(a, 0.0, 0.0, FRONT_PIVOT) for a in _ramp(th, 0.0, 1.0)]


# =====================================================================================
# Drip tray
# =====================================================================================
DRIP_WEDGE = (-160.0, 2.4)            # the floor rises at 45 deg from here to the bevel's inner face
FINGER = (20.0, 6.0, 1.0)             # finger pull at the front base: wide, deep, and the floor left under it: the
#                                       tray's own floor covers the front spoke's top there, which a seated eye looks down on


def drip_tray() -> Part:
    """Accent grey, floor-down, in the channel over the front spoke, the cross's own width:
    its front is the bevel (continuing the trays'), its rim flush with the lids, open over
    y -125.8..-63.4. Slides out forward by the finger pull at its base."""
    hw, y1, t = P.DRIP_HALF_W, P.DRIP_Y1, P.DRIP_WALL
    outer = chamfered([(P.BEVEL_P0[0], P.BEVEL_P0[1]), (y1, 0.0), (y1, ZD), (P.BEVEL_P1[0], ZD)],
                      {1: P.C_FOOT, 2: P.C_EDGE})
    side = chamfered([(-hw, 0.0), (hw, 0.0), (hw, ZD), (-hw, ZD)], {0: P.C_FOOT, 1: P.C_FOOT, 2: P.C_EDGE, 3: P.C_EDGE})
    body = _yz(outer, -hw, hw) & _xz(side, -HP - 1.0, y1 + 1.0)
    body = body & _plan([(-hw, -HP - 1), (hw, -HP - 1), (hw, y1), (-hw, y1)], [0.0, 0.0, P.R_S, P.R_S], -1.0, ZD + 1)
    # cavity: 2.4 floor and walls; the bevel wall 3 thick like the trays' so the land matches
    fz = t
    wy = DRIP_WEDGE[0]
    top = ZD + 5.0
    # the floor rises at 45 deg from (wy, fz), z = fz + (wy - y), to the bevel's inner face z = y + BEV_IN
    yi = (fz + wy - BEV_IN) / 2
    cav = [(wy, fz), (y1 - t, fz), (y1 - t, top), (top - BEV_IN, top), (yi, yi + BEV_IN)]
    body -= _yz(cav, -hw + t, hw - t)
    fw, fd, skin = FINGER
    y0 = P.BEVEL_P0[0]
    body -= _yz([(y0 + skin - 1.0, skin), (y0 + fd, skin), (y0 + fd, fd + 1.0)], -fw / 2, fw / 2)
    # cheeks: under the reveal's depth the tray is wider, a FIT off the front trays' faces, as far back as
    # those faces stand a REVEAL off it (the land's rear edge). They are the floor of the joint down each
    # side of the bevel and the land, and they close the sight line along the spoke.
    f, drop = JOINT_FLOOR, P.REVEAL_DEPTH * SQ2
    cheek = [(drop - BEV, 0.0), (LAND_Y1 - P.FIT, 0.0), (LAND_Y1 - P.FIT, ZD - P.REVEAL_DEPTH),
             (ZD - P.REVEAL_DEPTH + drop - BEV, ZD - P.REVEAL_DEPTH)]
    for sgn in (-1, 1):
        across = [(sgn * x, z) for x, z in ((hw - 1.0, 0.0), (hw + f - P.C_FOOT, 0.0), (hw + f, P.C_FOOT), (hw + f, ZD),
                                            (hw - 1.0, ZD))]
        body += _yz(cheek, sgn * (hw - 1.0), sgn * (hw + f)) & _xz(across, -HP - 1.0, 0.0)
    for sgn in (-1, 1):
        body -= _bevel_edge_cut(sgn * hw, -sgn)
    return body


def drip_capacity_ml(fill_z: float = ZD - 5.0) -> float:
    """Water the drip tray holds when filled to `fill_z` (5 mm under the rim by default)."""
    hw, y1, t = P.DRIP_HALF_W, P.DRIP_Y1, P.DRIP_WALL
    wy, fz = DRIP_WEDGE[0], t
    yi = (fz + wy - BEV_IN) / 2
    cav = _yz([(wy, fz), (y1 - t, fz), (y1 - t, fill_z), (fill_z - BEV_IN, fill_z), (yi, yi + BEV_IN)],
              -hw + t, hw - t)
    return cav.volume / 1000.0


# =====================================================================================
# End closures
# =====================================================================================
CLOSURE_POSE = {"px": 0, "py": 90, "nx": 180, "ny": 270}     # rotation about Z from the +X pose
CLOSURES = tuple(f"end_closure_{p}" for p in CLOSURE_POSE)
CLOSURE_FRONT = "ny"                                          # the drip tray's bevel stands over this one: no riser
END = P.XBEAM_LEN / 2                                         # 170: every arm end (beam and spokes)
assert abs(END - (P.HALF + P.SPOKE_LEN)) < 1e-9


def chamber() -> tuple[float, float]:
    """(outward wall, centre) of the profile's corner chambers, from its centre lines: 18.3 and
    15.05 on the measured section. Read when a closure is built, so a closure drawn for another
    section (EXT_WALL, CORNER_CAVITY) seats in that one's chambers."""
    wall_out = H - P.EXT_WALL
    return wall_out, wall_out - P.CORNER_CAVITY / 2


def _closure_peg(sy: int, sz: int) -> Part:
    """One peg in the corner chamber at (sy, sz), built at +X: square, a lead-in chamfer on
    its tip, and a crush rib on each of its two faces toward the profile's corner. The ribs
    seat on the chamber's two outward walls (chamber()), and are drawn
    just short of them: a printed rib comes out a little fat, and that is the crush. The
    peg's other two faces stand well off the inward walls, which the photo fixes less well."""
    a, length, lead = P.CLOSURE_PEG
    rw, back, rh = P.CLOSURE_RIB
    wall_out, _ = chamber()
    cy, cz = sy * (wall_out - rh - a / 2), -H + sz * (wall_out - rh - a / 2)
    peg = box(END - length, END + 0.5, cy - a / 2, cy + a / 2, cz - a / 2, cz + a / 2)
    peg = _chamfer(peg, lambda e: abs(e.center().X - (END - length)) < 1e-6, lead)
    crest = a / 2 + rh - 0.01
    x0 = END - length + back
    tri_y = [(cy + sy * (a / 2 - 0.1), cz - rw / 2), (cy + sy * (a / 2 - 0.1), cz + rw / 2), (cy + sy * crest, cz)]
    tri_z = [(cy - rw / 2, cz + sz * (a / 2 - 0.1)), (cy + rw / 2, cz + sz * (a / 2 - 0.1)), (cy, cz + sz * crest)]
    return peg + _yz(tri_y, x0, END + 0.5) + _yz(tri_z, x0, END + 0.5)


def _closure(riser: bool) -> Part:
    """The closure at the +X beam end: a plate the cross's own width, flush with the plinth's
    side face, from the trays' bottom line up to a REVEAL under whatever lies over it: the
    lid, with `riser` (it then closes the opening over the beam end between the two trays'
    wall ends), or the drip tray's foot without. C1 down its two sides and C0.6 along its
    foot, like the trays beside it; at its top the same stepped edge as the trays' walls, so
    the reveal under the lids runs on across it. Behind the reveal's depth the plate widens
    at 45 degrees to a FIT off the trays' faces: that is the floor of the joint down each
    side, and it closes the sight line along the cross. It prints face-down, so the face is
    the bed's finish and the pegs stand up as columns."""
    top = (ZT if riser else 0.0) - P.FIT
    zr = (ZT if riser else 0.0) - P.REVEAL
    c, d, f = P.C_EDGE, P.REVEAL_DEPTH, JOINT_FLOOR
    side = [(END, ZB), (HP - P.C_FOOT, ZB), (HP, ZB + P.C_FOOT), (HP, zr - c), (HP - c, zr), (HP - d, zr),
            (HP - d - (top - zr), top), (END, top)]             # the step's back leans at 45 degrees: it prints face-down
    plan = [(END, -H - f), (HP - d - f, -H - f), (HP - d, -H), (HP - c, -H), (HP, -H + c), (HP, H - c), (HP - c, H),
            (HP - d, H), (HP - d - f, H + f), (END, H + f)]
    part = _xz(side, -H - f, H + f) & _plan(plan, [0.0] * len(plan), ZB - 1.0, top + 1.0)
    for sy in (-1, 1):
        for sz in (-1, 1):
            part = part + _closure_peg(sy, sz)
    # the pry slot: up the foot's inner face and on past the extrusion's bottom edge, so a blade pushed
    # up behind the foot ends between the plate and the extrusion's end face
    pw, pd, ph = P.CLOSURE_PRY
    return part - box(END - 0.1, END + pd, -pw / 2, pw / 2, ZB - 0.1, -P.EXT + ph)


def end_closure(pose: str) -> Part:
    """Charcoal closure of an arm end (requirement 50; replaces the bought end caps). One
    design at all four ends: a 5 mm plate the cross's width, pushed onto the end along the
    arm after the frame screws, located by four pegs in the profile's corner chambers
    (measured; the centre bore is not). It runs down to the trays' bottom line, so the plinth
    has one bottom edge all round and the ballast flat's ends stand behind it. Pulled off
    with a screwdriver pushed up behind its foot, in the slot that ends just above the
    extrusion's bottom edge. At both
    X-beam ends and the rear spoke end it carries a riser to the lid, which closes the
    41 x 42 opening over the extrusion. The front one has none: the drip tray's bevel stands
    there."""
    return Rot(0, 0, CLOSURE_POSE[pose]) * _closure(pose != CLOSURE_FRONT)


# =====================================================================================
# The hood at the column's foot
# =====================================================================================
HOOD = "foot_hood"


def foot_hood_box() -> tuple[float, float, float, float, float, float]:
    """(x0, x1, y0, y1, z0, z1) of the hood's shell: its inside width and a shell wall each
    side; from a REVEAL behind the column's back face to REVEAL_DEPTH behind its liner, which
    stands a crush rib inside the cut-out's end; from a REVEAL over the deck to a roof whose
    underside is level with the foot of the back slot's cover strip, so the strip's cut end
    stands behind it."""
    from .frame import back_slot_exit
    half = P.FOOT_HOOD_IN / 2 + P.WALL_SHELL
    liner_y1 = H + P.SIGNAL_CUT[1] - P.CLOSURE_RIB[2]
    return (-half, half, H + P.REVEAL, liner_y1 + P.REVEAL_DEPTH, ZD + P.REVEAL, back_slot_exit()[1] + P.WALL_SHELL)


def foot_hood() -> Part:
    """Charcoal hood over the two signal cables where they leave the back slot's mouth above
    the deck, and over the cut-out they go down through (requirement 24): the covers' form,
    a shell with R4 on the two edges away from the column.

    The outer REVEAL_DEPTH of its walls and roof is the skin that shows: a REVEAL over the
    deck and a REVEAL off the column, like every housing joint. The inner part is a liner.
    Its two front ends bear on the column's face beside the slot's mouth (the hood's stop),
    its roof's edge leans on to a FIT off the cover strip's cap (at 45 degrees, so it prints), and
    below the skin it goes on down into the rear lids' cut-out. No straight line leads past
    it to a cable, from the side, from behind or down either joint.

    No fastener. The liner stands a crush rib off the cut-out's faces and carries one on each
    side and two on its rear, so it grips both rear lids and they press it onto the column.
    Pressed straight down after both rear lids; lifted off before either. Prints roof-down:
    every wall is vertical."""
    x0, x1, y0, y1, z0, z1 = foot_hood_box()
    t, d, f = P.WALL_SHELL, P.REVEAL_DEPTH, P.FIT
    deep, lead = P.FOOT_HOOD_RIM
    rw, _, rh = P.CLOSURE_RIB
    shell = rprism(Plane.XY.offset(z0), [(x0, y0), (x1, y0), (x1, y1), (x0, y1)], P.R_M, z1 - z0) \
        + box(x0, x1, y0, (y0 + y1) / 2, z0, z1)                                 # square where it meets the column
    shell = _chamfer(shell, lambda e: abs(e.center().Z - z0) < 1e-6, P.C_FOOT)
    shell = _chamfer(shell, lambda e: abs(e.center().Z - z1) < 1e-6, P.C_EDGE)
    xl, yl, foot = x1 - d, y1 - d, ZD - deep                                     # the liner's outer faces and its foot
    # the roof's edge leans from the skin's face to the column's. Over the mouth it stops a FIT off the strip's cap in a nose
    # down to the roof's underside; at the liner's two ends it runs on to their faces
    lean = z1 - t + HOOD_NOSE + (y0 - H - f)
    brow = [(H, foot), (yl, foot), (yl, z1 - d), (y0 + 0.5, z1 - d), (y0 + 0.5, lean), (y0, lean), (H, lean - (y0 - H))]
    liner = _yz(brow, -xl, xl) & _plan([(-xl, H), (xl, H), (xl, yl), (-xl, yl)], [0.0, 0.0, P.R_S, P.R_S], foot, z1)
    liner = _chamfer(liner, lambda e: abs(e.center().Z - foot) < 1e-6 and e.center().Y > H + 1e-6, lead)   # not on the column
    part = shell + liner - box(-(x1 - t), x1 - t, H - 1.0, y1 - t, foot - 1.0, z1 - t)
    part -= box(-(x1 - t), x1 - t, H - 1.0, H + P.SLOT_COVER_CAP[1] + f, z1 - t - 0.1, z1)   # over the mouth, a FIT off the cap
    crest = rh - 0.01                                      # drawn just short of the lids' faces: the print's fat is the crush
    ym = (y0 + yl) / 2
    for s in (-1, 1):                                      # one on each side and one each side of the rear: two a lid
        xr = s * xl / 2
        for tri in ([(xr - rw / 2, yl - 0.1), (xr + rw / 2, yl - 0.1), (xr, yl + crest)],
                    [(s * (xl - 0.1), ym - rw / 2), (s * (xl - 0.1), ym + rw / 2), (s * (xl + crest), ym)]):
            part += _plan(tri, [0.0] * 3, foot + lead, ZD - lead)
    return part


# =====================================================================================
# The grommet in the motor leads' slot
# =====================================================================================
GROMMET = "lead_grommet"
LINER = P.WALL_SHELL - P.REVEAL_DEPTH      # 0.9: a press-in liner's wall, the hood's


def lead_slot() -> Part:
    """What the motor leads' slot takes out of the right-rear lid's deck (MOTOR_CABLE_SLOT):
    open at the lid's front edge, R1 in the corners of its closed end. Like the cut-out behind
    the column it is cut after the deck's edges are eased, so its own edges stay square: the
    grommet's liner bears on them over the deck's whole thickness, and its kerb sits on the
    deck right up to them."""
    x0, x1, y1 = P.MOTOR_CABLE_SLOT
    return _plan([(x0, -H - 1.0), (x1, -H - 1.0), (x1, y1), (x0, y1)], [0.0, 0.0, P.R_S, P.R_S], ZT - 1.0, ZD + 1.0)


def lead_bore() -> tuple[float, float, float]:
    """(x, y, diameter) of the grommet's bore, the plumb way the motor's leads take through the
    deck: on the slot's centre line, in its closed end, as wide as the slot leaves inside a
    liner and a crush rib each side."""
    x0, x1, y1 = P.MOTOR_CABLE_SLOT
    d = x1 - x0 - 2 * (P.CLOSURE_RIB[2] + LINER)
    return (x0 + x1) / 2, y1 - P.CLOSURE_RIB[2] - LINER - d / 2, d


def lead_slit() -> float:
    """Width of the slit down the grommet's side toward the column: one of the motor's leads
    and CABLE_ROOM. They go in one at a time."""
    return P.MOTOR_LEAD_D + P.CABLE_ROOM


def lead_grommet_box() -> tuple[float, float, float, float, float, float]:
    """(x0, x1, y0, y1, z0, z1) of the grommet's kerb: square round the bore, its seat on the
    deck beyond the slot's edges all round, from the deck up."""
    cx, cy, d = lead_bore()
    height, seat = P.LEAD_KERB
    half = d / 2 + LINER + P.CLOSURE_RIB[2] + seat
    return cx - half, cx + half, cy - half, cy + half, ZD, ZD + height


def lead_grommet() -> Part:
    """Charcoal grommet in the closed end of the motor leads' slot, under the turret
    (requirement 24). The turret's skirt stands a REVEAL over the deck and the leads go plumb
    through the deck inside it: without the grommet they show through that reveal, square-on
    from the front and from +X.

    A kerb sits on the deck round the leads, higher than the reveal: no level line under the
    skirt reaches them. Under it a liner goes down into the slot, the hood's kind: a crush
    rib's height off the slot's two sides and its end, with a rib on its rear, one on its +X
    face and two on its -X face, so it lines the slot's edge where the leads pass and needs
    no fastener. A slit down the -X side of kerb and liner lets the leads in sideways, one at
    a time (they carry ferrules, so nothing is threaded through); seated, the slot's edge
    closes the slit below the deck, and the column stands in the way of a look into it above.

    Pressed in after the right-rear lid and before the turret; pulled out before that lid.
    It stands inside the turret's walls, so the turret slides on over it. Prints kerb-down:
    every wall is vertical."""
    x0, x1, y0, y1, z0, z1 = lead_grommet_box()
    cx, cy, d = lead_bore()
    deep, lead = P.FOOT_HOOD_RIM
    rw, _, rh = P.CLOSURE_RIB
    kerb = rprism(Plane.XY.offset(z0), [(x0, y0), (x1, y0), (x1, y1), (x0, y1)], P.R_S, z1 - z0)
    kerb = _chamfer(kerb, lambda e: abs(e.center().Z - z1) < 1e-6, P.C_FOOT)
    half, foot = d / 2 + LINER, ZD - deep
    liner = _plan([(cx - half, cy - half), (cx + half, cy - half), (cx + half, cy + half), (cx - half, cy + half)],
                  [0.0, 0.0, P.R_S, P.R_S], foot, z0 + 0.5)                      # R1 where the slot's closed end has it
    liner = _chamfer(liner, lambda e: abs(e.center().Z - foot) < 1e-6, lead)
    slit = lead_slit()
    part = kerb + liner - cyl_z(foot - 1.0, z1 + 1.0, cx, cy, d) - box(x0 - 1.0, cx, cy - slit / 2, cy + slit / 2, foot - 1.0, z1 + 1.0)
    crest = rh - 0.01                                      # drawn just short of the lid's faces: the print's fat is the crush
    beside = (slit / 2 + half - P.R_S) / 2                 # the -X ribs: midway between the slit and the rear corner's round,
                                                           # and as far the other side of it
    for tri in ([(cx - rw / 2, cy + half - 0.1), (cx + rw / 2, cy + half - 0.1), (cx, cy + half + crest)],
                [(cx + half - 0.1, cy - rw / 2), (cx + half - 0.1, cy + rw / 2), (cx + half + crest, cy)],
                *([(cx - half + 0.1, cy + s * beside - rw / 2), (cx - half + 0.1, cy + s * beside + rw / 2),
                   (cx - half - crest, cy + s * beside)] for s in (-1, 1))):
        part += _plan(tri, [0.0] * 3, foot + lead, z0 + 0.5)                     # up to the kerb: no ledge on the bed side
    return part


# =====================================================================================
# The feet
# =====================================================================================
FOOT = "foot"
PAD_FACE = P.BENCH_Z + P.FOOT_PAD[1]                         # the puck's underside, where the pad is bonded


def foot(qx: int, qy: int) -> Part:
    """The printed foot under tray (qx, qy) (requirement 15): a FOOT_D puck from the pad's top
    face up to the tray's bottom, printed pad face down. One ISO 10642 M5 x 25 goes up through
    it, its head flush in a countersink in the pad face, and through the floor boss into the nut
    in the boss's pocket (_feet). The pad (vitamins_plinth.foot_pad) is stuck on over the head:
    the pad carries the machine on its whole face, and the screw is turned with the pad off."""
    x, y = qx * P.FOOT_XY, qy * P.FOOT_XY
    puck = _chamfer(cyl_z(PAD_FACE, ZB, x, y, P.FOOT_D), lambda e: abs(e.center().Z - PAD_FACE) < 1e-6, P.C_FOOT)
    cd, d = P.CSK_D["M5"] + 0.2, P.CLR["M5"]
    h = (cd - d) / 2                                          # 90 degrees: the cone is a 45 degree overhang on the bed
    sink = Pos(x, y, PAD_FACE + (h - 0.1) / 2) * Cone(cd / 2 + 0.05, d / 2, h + 0.1)
    puck = puck - sink - bore("z", PAD_FACE - 0.1, ZB + 0.1, x, y, d)
    af, depth = FOOT_POCKET
    top = ZF + FOOT_BOSS_H
    f = F("M5", (x, y, PAD_FACE), Z, P.FOOT_SCREW_L, countersunk=True, nut_at=(top - depth) - PAD_FACE, bench=True)
    return _with(puck, [f])


# =====================================================================================
# The skeleton and this module's contribution to the machine
# =====================================================================================
QUADS = {"fl": (-1, -1), "fr": (1, -1), "rl": (-1, 1), "rr": (1, 1)}
FEET = tuple(f"{FOOT}_{q}" for q in QUADS)
QUAD_NAME = {v: k.upper() for k, v in QUADS.items()}
LIDS = tuple(f"lid_{q}" for q in QUADS)
SKELETON_BEFORE = LIDS + ("drip_tray", "ballast_top", HOOD, GROMMET) + CLOSURES
CLOSURE_PRINTS = {"end_closure": True, "end_closure_front": False}    # print name -> has the riser

PRINT_UP = {**{f"tray_{q}": Z for q in QUADS}, **{f"lid_{q}": NZ for q in QUADS}, "drip_tray": Z,
            **{k: NX for k in CLOSURE_PRINTS}, HOOD: NZ, GROMMET: NZ, FOOT: Z}
QTY = {**{f"tray_{q}": 1 for q in QUADS}, **{f"lid_{q}": 1 for q in QUADS}, "drip_tray": 1,
       "end_closure": 3, "end_closure_front": 1, HOOD: 1, GROMMET: 1, FOOT: 4}
KIND = {**{f"tray_{q}": "printed" for q in QUADS}, **{f"lid_{q}": "printed" for q in QUADS}, "drip_tray": "accent",
        **{k: "printed" for k in CLOSURES}, **{k: "printed" for k in CLOSURE_PRINTS}, HOOD: "printed", GROMMET: "printed",
        FOOT: "printed", **{k: "printed" for k in FEET},
        "xbeam": "alu", "spoke_f": "alu", "spoke_r": "alu",
        # blackened steel and black brackets: the flat's ends stand under the plinth's sides and
        # the -X bracket shows down the left-rear lid's slot cut-out (their weights: vitamins_plinth.DENSITY)
        "ballast": "dark", "ballast_top": "dark", **{f"bracket_{p}": "dark" for p in VP.BRACKETS},
        **{f"foot_pad_{q}": "rubber" for q in QUADS}}


def skeleton_parts() -> dict[str, Part]:
    out = {"xbeam": VP.xbeam(), "spoke_f": VP.spoke_f(), "spoke_r": VP.spoke_r(), "ballast": VP.ballast(),
           "ballast_top": VP.ballast_top(before=LIDS)}
    for p in VP.BRACKETS:
        out[f"bracket_{p}"] = VP.corner_bracket(p, before=SKELETON_BEFORE)
    for q, (qx, qy) in QUADS.items():
        out[f"foot_pad_{q}"] = VP.foot_pad(qx * P.FOOT_XY, qy * P.FOOT_XY)
    return out


def plinth_prints() -> dict[str, Part]:
    """Every printed plinth part where it sits in the machine (all four end closures and feet)."""
    out = {}
    for q, (qx, qy) in QUADS.items():
        out[f"tray_{q}"] = tray(qx, qy)
        out[f"lid_{q}"] = lid(qx, qy)
        out[f"{FOOT}_{q}"] = foot(qx, qy)
    out["drip_tray"] = drip_tray()
    for p in CLOSURE_POSE:
        out[f"end_closure_{p}"] = end_closure(p)
    out[HOOD] = foot_hood()
    out[GROMMET] = lead_grommet()
    return out


def assembly_parts(L=None) -> dict[str, Part]:
    return skeleton_parts() | plinth_prints()


def print_parts(L=None) -> dict[str, Part]:
    """One of each design. The end closures print as end_closure (with the riser, x 3) and
    end_closure_front (x 1), both in the +X pose; the feet as foot (x 4), the rear-right one."""
    out = {k: v for k, v in plinth_prints().items() if k not in CLOSURES + FEET}
    for k, riser in CLOSURE_PRINTS.items():
        out[k] = _closure(riser)
    out[FOOT] = foot(1, 1)
    return out
