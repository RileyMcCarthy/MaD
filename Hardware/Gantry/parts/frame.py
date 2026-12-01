"""Frame: the column, the arm's -X top plate (used by parts.top; its tab carries the force
cable's tie saddle), the rail jig, and the column's slot cover strips."""

import math
from functools import lru_cache

from build123d import Cone, Part, Plane, Pos, Rectangle, Rot, extrude

from geom import bore, box, rprism
from hardware import Fastener as F
import params as P
import vitamins as V
from .common import H, NX, NY, Y, Z, _with
from .plinth import tie_saddle


# =====================================================================================
# Frame joints
# =====================================================================================
def _side_plate(side: int, outline, holes, slots, window=None) -> Part:
    """A 6 mm joining plate on the frame's +X (side=+1) or -X face; outline in (y, z)."""
    t = 6.0
    x0 = side * H
    lo, hi = sorted((x0, x0 + side * t))
    plate = rprism(Plane.YZ.offset(lo), outline, 6.0, t)
    if window:
        plate -= rprism(Plane.YZ.offset(lo - 1), window, 3.5, t + 2)
    fs = []
    for (y, z), sl in zip(holes, slots):
        plate -= bore("x", lo - 0.1, hi + 0.1, y, z, P.CLR["M5"])
        fs.append(F("M5", (x0 + side * t, y, z), (-side, 0, 0), 12.0, entry=(x0, y, z), slot=sl))
    return _with(plate, fs)


GUSSET_NOSE = (8.0, 4.0)   # the top plate's gusset: its nose stands this far in front of the column, this far under the arm


def top_plate_chin(column_h: float) -> tuple[tuple[float, float], tuple[float, float]]:
    """(y, z) of the two ends of the top plate's lower front edge: from the arm's underside, a
    reveal behind the cell saddle's ring, down to the gusset's nose in front of the column."""
    return (P.CELL_PLATE_CHEEK_Y1 + P.REVEAL, column_h), (-H - GUSSET_NOSE[0], column_h - GUSSET_NOSE[1])


def top_plate(side: int, column_h: float) -> Part:
    """Joins the arm to the column's top and locates it there (req 38); a gusset with a
    window. Only the -X one is fitted (the arm_bracket under the arm's rear is the metal
    tie). It clads the arm's -X side from a reveal behind the cell saddle's cheek back, from
    the arm's underside up, so nothing of that side shows under the head cap's skirt. The +X
    variant reaches less far down the column: the idler bracket sits just below.

    X: its inner face lies flat on the column's and the arm's side faces (on their flats,
    either side of the slot mouths), so the two are in one plane.
    Y: a tab at its rear edge bears on the column's back face (COLUMN_STOP: on the flat, inside
    the cable cover, just under the arm bracket's foot), and a lip at the end of a finger along
    the arm's side bears on the arm's rear end face (ARM_STOP: the finger runs above the cable
    cover's wall, under the cap's skirt). Seat the tab and tighten the three column screws,
    then push the arm back against the lip and tighten its two.

    The tab also anchors the force cable where it leaves the head for the back slot
    (requirement 64): inside the cable cover it grows into a pillar that ends in a tie saddle,
    its bar along the cable's line down the cover's slope (tab_saddle).

    Five countersunk M5 x 16, flush in the outer face: the three on the column show from the
    side, the two into the arm sit under the cap's skirt. Prints on its outer face, the stops
    and the pillar standing up (the pillar widens at 45 degrees, the saddle's bar bridges its
    two posts)."""
    from hardware import tnut_length
    from .top import _poly, bed_chamfer
    c = column_h
    t = P.TOP_PLATE_T
    r, r_s = P.R_M, P.R_S
    (f, _), nose = top_plate_chin(c)
    if side < 0:
        reach = P.TOP_PLATE_REACH
    else:
        from .drive import IDLER_TOP
        reach = c - (P.IDLER_Z + IDLER_TOP) - 2.0
    x0 = side * H                                                        # the inner face
    lo = min(x0, x0 + side * t)
    stops = side < 0
    # the finger: from the column's back face to the arm's rear end, above the cable cover's wall
    zf = c + P.COVER_TOP + P.REVEAL
    yl = P.ARM_REAR + P.ARM_STOP[0]
    back = [(H, zf), (yl, zf), (yl, c + P.EXT)] if stops else [(H, c + P.EXT)]
    outline = [(-H, c - reach), (H, c - reach)] + back + [(f, c + P.EXT), (f, c), nose]
    rounds = {i: (r_s if (stops and p[0] == yl) or p == (f, c) else r) for i, p in enumerate(outline)}   # the chin's front corner
                                                                         # small: the arm's side is clad from its underside up
    if stops:
        del rounds[2]                                                    # the finger's root: an inside corner, left sharp
    window = [(f + 16.0, c + 5.0), (-H - 6.0, c + 5.0), (-H - 6.0, c + 13.0), (f + 16.0, c + 13.0)]
    plate = _poly(Plane.YZ.offset(lo), outline, rounds, t) - rprism(Plane.YZ.offset(lo - 1), window, r, t + 2)
    if stops:
        plate += _tab(c, lo)
        lip = [(P.ARM_REAR, zf), (yl, zf), (yl, c + P.EXT), (P.ARM_REAR, c + P.EXT)]
        plate += _poly(Plane.YZ.offset(lo), lip, {1: r_s, 2: r_s}, t + P.ARM_STOP[1])
    plate = bed_chamfer(plate, (-side, 0, 0))                            # before the holes: only the outline is chamfered

    zc = [c - min(12.0, reach - 6.0)] + ([c - 30.0, c - 48.0] if reach > 50.0 else [])
    holes = [(0.0, z, "z", ()) for z in zc]
    holes += [(y, c + P.EXT / 2, "y", ("head_cap",)) for y in (-10.0, f + 10.0)]   # under the cap's skirt
    cd, d = P.CSK_D["M5"] + 0.2, P.CLR["M5"]
    hh = (cd - d) / 2
    xh = x0 + side * t                                                   # the outer face
    fs = []
    for y, z, sl, before in holes:
        plate -= bore("x", lo - 0.1, lo + t + 0.1, y, z, d)
        plate -= Pos(xh - side * hh / 2, y, z) * Rot(0, -90 * side, 0) * Cone(cd / 2, d / 2, hh)   # flush
        fs.append(F("M5", (xh, y, z), (-side, 0, 0), tnut_length(t), entry=(x0, y, z), slot=sl,
                    countersunk=True, before=before))
    return _with(plate, fs)


def tab_saddle(column_h: float) -> tuple[tuple[float, float, float], tuple[float, float, float]]:
    """(bar centre, bar direction) of the force cable's tie saddle on the end of the top
    plate's tab. The cable comes down inside the cable cover's slope on the line top.force_line
    gives; the bar lies along that line beside the cable (the cable on its +X face), as far up
    it as the tab's pillar can carry a post: the pillar widens at 45 degrees from the tab's
    section (less TAB_BLUNT), so its end face reaches as far behind the column as it stands off
    the plate. The
    higher the saddle, the shorter the cable's free stretch from its last tie on the carrier,
    and the further its lower post stands behind the arm bracket's leg."""
    from .top import SIG_D, force_line
    c = column_h
    xm, k = force_line(c)
    ln, h, g, t = P.TIE_BRIDGE
    s = math.sqrt(0.5)
    bx = xm - SIG_D / 2 - t / 2
    reach = H + P.COLUMN_STOP[0] - TAB_BLUNT + (bx - t / 2 - g - tab_inside())   # y of the end face's rear edge
    ym = reach - (ln / 2 + P.TIE_POST + h / 2) * s - TAB_MARGIN
    return (bx, ym, c + ym - k), (0.0, s, s)


TAB_MARGIN = 0.2           # the saddle's upper post stands this far inside the pillar's end face, so the pillar is under
                           # the whole of it


def tab_inside() -> float:
    """x at which the tab, through the cable cover's -X wall on its plain section, starts to
    widen into its pillar: far enough inside the wall's inner face that its 45-degree flanks
    stand a reveal off the edges of the wall's notch."""
    from .top import ARM_IN
    return -ARM_IN + P.REVEAL * (math.sqrt(2) - 1)


TAB_BLUNT = 0.8           # the pillar and its strip grow on 45-degree planes, which meet each other and the column's face
                          # at 45 degrees in every layer of the print: each such edge is cut back to a flat this wide
LEG_CLEAR = 0.5           # the pillar's upper part stands this far behind the arm bracket's vertical leg


def pillar_foot(column_h: float) -> tuple[float, float]:
    """(x, z) of the edge on the column's back face from which the tab's pillar widens downward:
    the tab's lower edge, where it comes inside the cable cover's wall. The pillar's underside
    falls from it at 45 degrees toward the column's middle and rises at 45 degrees with y."""
    from .top import tab_top
    return tab_inside(), tab_top(column_h) - P.COLUMN_STOP[1]


def _tab_end(column_h: float) -> tuple[float, float]:
    """(x of the face the tab's saddle stands on, k of the pillar's sloped face: the plane
    z - column_h = y - k, under the bar's outer edge)."""
    _, h, g, t = P.TIE_BRIDGE
    (bx, by, bz), _ = tab_saddle(column_h)
    return bx - t / 2 - g, by - (bz - column_h) + h / 2 * math.sqrt(2)


def _past(pt: tuple[float, float, float], n: tuple[float, float, float], size: float = 120.0) -> Part:
    """A block filling the side of the plane through pt that n points away from."""
    return extrude(Plane(origin=pt, z_dir=n) * Rectangle(size, size), amount=-size)


def _tab(column_h: float, lo: float) -> Part:
    """The -X top plate's tab on the column's back face. Where it passes the cable cover's
    -X wall it is COLUMN_STOP in section, its underside at 45 degrees (the cover's notch
    prints), under a crown that laps the arm bracket's foot beside the bracket (top.tab_crown).
    Inside the cover it widens at 45 degrees, in Y and downward, into a pillar that
    fills the corner between the column's face, the arm bracket's foot and a plane parallel to
    the cover's slope. Behind the bracket's vertical leg the pillar carries on up that slope
    as a strip one bar wide (it widens upward at 45 degrees too), and the tie saddle stands on
    the end face of both (tab_saddle). The plate prints X up, so every layer is a section across
    these planes: where two of them (or one and the column's face) would meet in a 45-degree
    edge, the edge is a flat TAB_BLUNT wide instead."""
    from .top import _poly, tab_crown, tab_top
    c = column_h
    ty, th = P.COLUMN_STOP
    z1 = tab_top(c)
    xp, k = _tab_end(c)
    (_, by, bz), _ = tab_saddle(c)
    s = math.sqrt(0.5)
    reach = (P.TIE_BRIDGE[0] / 2 + P.TIE_POST) * s                       # the bar and a post, along Y and along Z
    yp = k + z1 - c                                                      # the pillar's reach along its top
    k_up = k - P.TIE_BRIDGE[1] / s                                       # the strip's upper face: one bar's width above
    y_leg = H + P.BRACKET_T + LEG_CLEAR
    x0 = tab_inside()
    assert xp - x0 >= P.EXT_R + 5.0 and xp - x0 >= z1 - th - (c + H - k)   # on the flat, and full size at the foot
    assert by - reach > y_leg and bz + reach + P.TIE_BRIDGE[1] / 2 * s <= z1 + (xp - x0)    # the saddle's posts stand on it
    assert x0 < -(P.BRACKET_W / 2 + (P.BRACKET_HOLE_D - 5.0) / 2)        # the crown is beside the bracket wherever its holes let it sit
    b = TAB_BLUNT
    tab = _poly(Plane.YZ.offset(lo), [(H, z1 - th + b), (H + b, z1 - th + b), (H + ty, z1 - th + ty), (H + ty, tab_crown(c)),
                                      (H, tab_crown(c))], {}, x0 - lo)
    widen = _past((x0, H + ty - b, z1), (-1.0, 1.0, 0.0))                # widening in Y from the tab's section, less the flat
    slope = _past((0.0, H, c + H - k), (0.0, 1.0, -1.0))                 # parallel to the cover's slope
    pillar = box(x0, xp, H, yp + 1.0, c + H - k - 1.0, z1) & slope & widen
    xf, zf = pillar_foot(c)
    pillar &= _past((xf, H, zf), (-1.0, 1.0, -1.0))                      # ...and downward,
    pillar &= _past((xf + b, H, zf), (-1.0, 0.0, -1.0))                  # to a flat foot on the column's face
    strip = box(x0, xp, y_leg, yp + 20.0, z1, z1 + 20.0) & slope & widen
    strip &= _past((0.0, H, c + H - k_up), (0.0, -1.0, 1.0))             # its upper face
    crest = c + H + ty - b - k_up                                        # where its upper face meets its rear one, at x0
    assert crest - b < z1
    strip &= _past((x0, H, crest - b), (-1.0, 0.0, 1.0))                 # ...widening upward, to a flat crest
    at, _ = tab_saddle(c)
    saddle = Pos(*at) * Rot(45, 0, 0) * Rot(0, 90, 0) * tie_saddle((0.0, 0.0, 0.0), Z, "y")
    # the posts stand ON the end face: a root let into the pillar would hang out past its 45-degree underside
    return tab + pillar + strip + (saddle & box(xp, xp + 20.0, H, yp + 20.0, z1 - 20.0, z1 + 20.0))


def top_plate_datums(column_h: float) -> dict[str, tuple[tuple[float, ...], tuple[int, int, int], float]]:
    """The -X top plate's datum faces on the column and the arm, each as (a 0.2-thick box
    (x0, x1, y0, y1, z0, z1) just inside the extrusion's face, the face's outward normal, the
    gap to the plate: 0, they touch): its inner face on both -X flats, either side of the slot
    mouths and clear of its countersinks; its tab on the column's back flat. (The lip's face
    is the arm's rear END, not a flat.) For the tests."""
    c, fl, g = column_h, P.FLAT_HALF, 0.2
    k = (P.CSK_D["M5"] + 0.2) / 2 + 0.7                                 # clear of the countersinks
    from .top import tab_top
    _, th = P.COLUMN_STOP
    z1 = tab_top(c)
    xp, _ = _tab_end(c)
    za = c + P.EXT / 2
    return {
        "x_column_front": ((-H, -H + g, -fl, -k, c - 52.0, c - 1.0), NX, 0.0),
        "x_column_back": ((-H, -H + g, k, fl, c - 52.0, c - 1.0), NX, 0.0),
        "x_arm_low": ((-H, -H + g, -H + 2.0, H - 2.0, za - fl + 0.5, za - k), NX, 0.0),
        "x_arm_high": ((-H, -H + g, -H + 2.0, H - 2.0, za + k, za + fl - 0.5), NX, 0.0),
        "y_column": ((-fl, xp, H - g, H, z1 - th + TAB_BLUNT, z1), Y, 0.0),
    }


# =====================================================================================
# Rail jig (a tool, printed once; not part of the machine)
# =====================================================================================
JIG_KEY_HOLE_D = 6.0       # a 2.5 mm key or a ball driver reaches the rail screw through the jig


def rail_jig(z: float | None = None) -> Part:
    """Centres the MGN12 rail on the column (req 38, 40: the carriage's travel parallel to the
    load line). Nothing else locates the rail across the column: it
    sits on drop-in T-nuts in the slot mouth, so it floats about +-0.5..1 mm until its screws
    are tight.

    A U whose legs straddle the column's +-X faces (RAIL_JIG inner width, 0.1 clear a side)
    and whose channel (12.05 wide, 0.5 deeper than the rail) holds the rail on the column's
    centre line, so the rail lands within +-0.125 mm of it. Its legs and its back bear on the
    faces' flats only (rail_jig_bearing): the legs reach past the column's rounded front edges
    to the side slots' mouths, and small reliefs keep its inside corners off those edges.
    Fit every rail screw finger-tight, then at the top, the middle and the bottom screw in
    turn sit the jig over the screw, back on the column's front face, press it toward the
    SAME side each time, and tighten that screw through the key hole; then tighten the rest
    from the middle outward. Drawn round the column at height z (the middle rail screw), as in
    use. Prints U-down (Z up): all walls vertical."""
    length, inner, chan, wall, reach = P.RAIL_JIG
    zs = V.rail_screw_z()
    z = zs[len(zs) // 2] if z is None else z
    xi, xo = inner / 2, inner / 2 + wall
    yf = P.FRONT                                                           # the column's front face
    depth = P.RAIL_H + 0.5
    y0, y1 = yf - depth - wall, yf + reach
    z0, z1 = z - length / 2, z + length / 2
    assert y1 <= -P.SLOT_OPEN / 2 and y1 - (-P.FLAT_HALF) >= 8.0            # the legs: >= 8 mm of flat, short of the mouth
    jig = rprism(Plane.XY.offset(z0), [(-xo, y0), (xo, y0), (xo, y1), (-xo, y1)], P.R_M, length)
    jig -= box(-xi, xi, yf, y1 + 1.0, z0 - 1.0, z1 + 1.0)                        # the column
    jig -= box(P.RAIL_X - chan / 2, P.RAIL_X + chan / 2, yf - depth, yf + 0.1, z0 - 1.0, z1 + 1.0)   # the rail
    for s in (-1, 1):                                                       # its inside corners, off the column's edges
        jig -= box(s * xi - 1.0, s * xi + 1.0, yf - 1.0, yf + 1.0, z0 - 1.0, z1 + 1.0)
    jig -= bore("y", y0 - 1.0, yf - depth + 0.1, P.RAIL_X, z, JIG_KEY_HOLE_D, Z)
    from .top import bed_chamfer
    return bed_chamfer(jig, Z)


def rail_jig_bearing(z: float | None = None) -> dict[str, tuple[tuple[float, ...], tuple[int, int, int], float]]:
    """The jig's four bearing faces on the column, as top_plate_datums gives them: its two
    legs on the side faces' flats (0.1 clear until it is pressed to one side), its back on the
    front face's flats either side of the rail. For the tests."""
    length, inner, chan, _, reach = P.RAIL_JIG
    zs = V.rail_screw_z()
    z = zs[len(zs) // 2] if z is None else z
    g, fl = 0.2, P.FLAT_HALF
    z0, z1 = z - length / 2 + 1.0, z + length / 2 - 1.0
    out = {}
    for s, n in ((-1, "nx"), (1, "px")):
        xa, xb = sorted((s * H, s * (H - g)))
        out[f"leg_{n}"] = ((xa, xb, -fl, P.FRONT + reach, z0, z1), (s, 0, 0), (inner - P.EXT) / 2)
        xa, xb = sorted((s * (chan / 2 + 0.5), s * fl))
        out[f"back_{n}"] = ((xa, xb, P.FRONT, P.FRONT + g, z0, z1), NY, 0.0)
    return out


# =====================================================================================
# Slot cover strips (bought)
# =====================================================================================
def back_slot_exit() -> tuple[float, float]:
    """(z where the encoder's cord's bend out of the back slot starts, z below which the mouth
    has to stay open for it). The cord comes down the middle of the slot's cavity and leaves
    through the mouth on one bend at its least radius. The strip stops at FOOT_STRIP_STOP, just
    over the deck (the foot hood 9 mm): only the low rear bracket (the cut 40-4302) stands behind the mouth. The bend
    starts where it brings the largest cord to the strip's inner face just there. The force
    cable, under the -X hook above, leaves below the strip, under the cord."""
    from .top import CABLE_AIR, ENC_D, ENC_R, SLOT_CAV_Y
    stop = P.FOOT_STRIP_STOP
    out = (H - P.SLOT_COVER[1]) - ENC_D / 2 - CABLE_AIR - SLOT_CAV_Y      # how far the cord has come out when it meets the strip
    return stop + math.sqrt(ENC_R ** 2 - (ENC_R - out) ** 2), stop


def side_slot_exit() -> float:
    """z below which the -X slot's mouth has to stay open at the column's foot. The switch leads
    come down behind the hooks and turn out through the mouth on a bend of their lane's radius,
    level over the top of the corner bracket's leg; the strip stops where that bend brings a
    lead's upper side to its inner face. That is below the deck's top, in the lid's cut-out, so
    no lead shows over the deck."""
    from . import endstops as E
    from .top import CABLE_AIR
    d, r = 2 * E.LEAD_D, E.LANE_Y                                        # a lead: two cores, side by side
    level = P.BRACKET_LEG + d / 2 + CABLE_AIR                            # its centre line over the leg...
    behind = -H + P.SLOT_LIP + d / 2 + CABLE_AIR                         # ...and behind the hooks, before the bend
    out = behind - (-H + P.SLOT_COVER[1])                                # that line from the strip's inner face
    return level + r - math.sqrt((r - d / 2) ** 2 - (r - out) ** 2) + CABLE_AIR


def cable_exits() -> dict[str, float]:
    """Face -> z below which that slot's mouth stays open at the column's foot because cables
    turn out of it there: the encoder's cord and the force cable out of the back slot
    (back_slot_exit), the switch leads out of the -X slot (side_slot_exit)."""
    return {"back": back_slot_exit()[1], "nx": side_slot_exit()}


def cable_pieces(L) -> list[tuple[str, float, float]]:
    """(face, z0, z1) of each strip piece that cables turn out of the mouth just under: the
    piece that starts at a cable exit. Its legs reach in no deeper than SLOT_COVER_IN_CABLE;
    every other piece's may reach SLOT_COVER_IN_MAX."""
    exits = cable_exits()
    return [(face, z0, z1) for face, runs in slot_cover_runs(L).items() for z0, z1 in runs
            if face in exits and z0 == exits[face]]


@lru_cache(maxsize=1)
def _drive_spans() -> tuple[tuple[float, float], ...]:
    """(z0, z1) of the motor bracket and of the idler bracket on the column's +X slot."""
    from . import drive as D
    return tuple((bb.min.Z, bb.max.Z) for bb in (D.motor_bracket().bounding_box(), D.idler_bracket().bounding_box()))


def strip_section(face: str, z0: float, z1: float, depth: float | None = None) -> Part:
    """What a strip from z0 to z1 fills on one face: its cap, SLOT_COVER_CAP wide and standing
    proud of the face, over its legs in the slot mouth, `depth` in (default: the strip drawn)."""
    w, t = P.SLOT_COVER
    cw, proud = P.SLOT_COVER_CAP
    t = t if depth is None else depth
    out = []
    for half, a, b in ((cw / 2, H, H + proud), (w / 2, H - t, H)):
        if face in ("front", "back"):
            s = -1 if face == "front" else 1
            out.append(box(-half, half, *sorted((s * a, s * b)), z0, z1))
        else:
            s = -1 if face == "nx" else 1
            out.append(box(*sorted((s * a, s * b)), -half, half, z0, z1))
    return out[0] + out[1]


def slot_cover_runs(L, at: dict[str, float] | None = None) -> dict[str, list[tuple[float, float]]]:
    """(z0, z1) of each cover-strip run on the column, by face (req 51: every open slot is
    closed). 'front': below and above the rail. 'back': from where the two signal cables leave
    the mouth at the foot (back_slot_exit) up to the cable cover's tail. 'nx': from where the
    switch leads leave the mouth at the foot (side_slot_exit) up to the top plate, open exactly
    where endstops.strip_gaps says (the four switch brackets: each lead goes in behind the
    hooks inside its own bracket's length); the pieces are re-cut when a bracket is moved
    (`at`: the brackets' roller heights, as endstops takes them).
    'px': between the motor and idler brackets, and from the idler bracket up to the arm. Each
    run stops SLOT_COVER_GAP short of whatever sits on that slot; runs under SLOT_COVER_MIN
    are left open.

    At the foot a strip runs down into the lid's cut-out, so no open mouth shows above the
    deck: to the tray walls' tops at the front and on +X, and on the other two faces as far as
    the cables that leave the mouth there allow."""
    from . import endstops as E
    from .top import cover_tail
    c, g = L.column_h, P.SLOT_COVER_GAP
    foot = {"front": P.WALL_TOP, "px": P.WALL_TOP, **cable_exits()}
    blocked = {
        "front": [(P.RAIL_TOP_Z - P.RAIL_LEN, P.RAIL_TOP_Z), (c, c)],      # the rail hangs from its top end, at either length
        "back": [(cover_tail(c)["foot"], c)],
        "nx": E.strip_gaps(L, at) + [(c - P.TOP_PLATE_REACH, c)],
        "px": list(_drive_spans()) + [(c, c)],
    }
    runs = {}
    for face, spans in blocked.items():
        z, out = foot[face], []
        for a, b in sorted(spans):
            if a - g - z >= P.SLOT_COVER_MIN:
                out.append((z, a - g))
            z = max(z, b + g)
        runs[face] = out
    return runs


def slot_channels(L) -> dict[str, tuple[float, float, float, float, float, float]]:
    """Name -> (x0, x1, y0, y1, z0, z1) of each column slot's cavity over the height its strips
    close it (between two strips, what sits on the slot closes it): a cable lying there needs
    no tie (requirement 65)."""
    half = P.SLOT_CAVITY_W / 2
    out = {}
    for face, runs in slot_cover_runs(L).items():
        if not runs:
            continue
        z0, z1 = runs[0][0], runs[-1][1]
        s = -1 if face in ("front", "nx") else 1
        a, b = sorted((s * (H - P.SLOT_DEPTH), s * H))
        out[f"slot-{face}"] = (-half, half, a, b, z0, z1) if face in ("front", "back") else (a, b, -half, half, z0, z1)
    return out


def slot_covers(L) -> Part:
    """8 mm black slot cover strip, pressed into the column's slot mouths over the cables, its
    cap standing proud of the faces (slot_cover_runs, strip_section). Cut to length with a
    knife."""
    strips = [strip_section(face, z0, z1) for face, runs in slot_cover_runs(L).items() for z0, z1 in runs]
    return sum(strips[1:], strips[0])


# --- this module's contribution to the machine --------------------------------------
# The column stands on the plinth's 4040 cross (parts/plinth.py, vitamins_plinth.py).
# The rail jig is a tool: printed (print_parts) but not in the assembly.
PRINT_UP = {"rail_jig": Z}
QTY = {"rail_jig": 1}
KIND = {"column": "alu", "rail_jig": "printed", "slot_covers": "dark"}


def assembly_parts(L) -> dict[str, Part]:
    """The column, cut to layout L, and its slot covers."""
    return {"column": V.column(L.column_h), "slot_covers": slot_covers(L)}


def print_parts(L) -> dict[str, Part]:
    """The rail jig: a tool, in no assembly."""
    return {"rail_jig": rail_jig()}
