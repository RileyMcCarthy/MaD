"""The head (requirements 17, 24, 29-31, 38-40, 44, 50, 51, 62, 64-68, 71): arm + corner bracket, the
cell saddle (the one adjustable joint) and its lead clamp, the DS2 Addon's carrier, the -X top
plate (the arm's datums and the force cable's tie), the cable cover and the head cap; the
rail jig (a printed tool); the column's slot cover strips; and the head's wiring.

    .venv/bin/pytest -q test_top.py
"""

import math
from dataclasses import replace
from functools import reduce

import pytest
from build123d import Cylinder, GeomType, Plane, Pos, Rot, Sphere, Vector

import assembly as A
import hardware as HW
import params as P
import parts
import render
import vitamins as V
from geom import bore, box, cyl_z
from parts import drive, endstops, frame, top
import test_fit as T
from conftest import END_REACH, FIRST_LAYER, KEEP_OFF, SEATED, SLOT_SEEN_OPEN, STANCE, TIE_SPAN, apart

MINE_PRINTED = ("cell_plate", "head_cap", "top_plate_nx", "cable_cover", "ds2_carrier", "lead_clamp")
MINE_BOUGHT = ("arm", "arm_bracket", "load_cell", "board")
TOOLS = ("rail_jig",)                      # printed, but not part of the machine
EXTRUSIONS = ("column", "arm")
COVERS = ("head_cap", "cable_cover", "slot_covers")      # they come off without cutting a tie (requirement 65)
SEAM, FLUSH = 0.05, 0.1                    # requirement 62: a seam is a REVEAL wide within SEAM, the faces beside it flush within FLUSH


@pytest.fixture(scope="module")
def mine(statics):
    return {k: statics[k] for k in MINE_BOUGHT + MINE_PRINTED}


@pytest.fixture(scope="module")
def prints(L):
    return top.print_parts(L) | frame.print_parts(L)


@pytest.fixture(scope="module")
def alu(statics):
    """The column and the arm as one solid: what the head's parts bear on."""
    return statics["column"] + statics["arm"]


def _my_fasteners(mine):
    return [f for n, p in mine.items() for f in getattr(p, "fasteners", [])]


def _fill(part, b) -> float:
    """How much of the box b = (x0, x1, y0, y1, z0, z1) the part fills, 0..1."""
    probe = box(*b)
    return (probe & part).volume / probe.volume


def _shift(b, n, d: float):
    """The box b moved d along the axis direction n."""
    return tuple(v + d * n[i // 2] for i, v in enumerate(b))


_BOXES: dict = {}


def _bb(part):
    """The part's bounding box, computed once (the part is kept, so its id stays its own)."""
    if id(part) not in _BOXES:
        _BOXES[id(part)] = (part, part.bounding_box())
    return _BOXES[id(part)][1]


def _hits(shape, others: dict, tol: float = 1e-3) -> list[str]:
    """Names in `others` that share more than tol mm3 with `shape`. Bounding boxes first: two
    solids whose boxes are apart cannot touch, and most of the machine is far from the head."""
    a = shape.bounding_box()
    return [k for k, v in others.items() if not apart(a, _bb(v)) and (shape & v).volume > tol]


def _blockers(f, everything: dict) -> list[str]:
    """test_fit's tool check, on the parts near the tool only."""
    a = T._tool(f).bounding_box()
    return T._blockers(f, {k: v for k, v in everything.items() if not apart(a, _bb(v))})


def _ray(at, d, length: float = 150.0, w: float = 1.0):
    """A thin square bar from `at` out along the axis direction d."""
    lo = [a - w / 2 if v == 0 else (a if v > 0 else a - length) for a, v in zip(at, d)]
    hi = [a + w / 2 if v == 0 else (a + length if v > 0 else a) for a, v in zip(at, d)]
    return box(lo[0], hi[0], lo[1], hi[1], lo[2], hi[2])


def _seen(points, dirs, occ, c):
    """The points from which a look along one of `dirs` meets nothing in occ, as far as the
    machine reaches (a look down the inside of the arm ends at the cap's front wall)."""
    return [(tuple(round(v - (c if i == 2 else 0), 1) for i, v in enumerate(q)), d)
            for q in points for d in dirs if not _hits(_ray(q, d, 400.0), occ, 0.1)]


# --- cables: a centre line through waypoints, every corner rounded at the cable's least bend ---
def _rounded(pts, r, step: float = 5.0):
    """The polyline with each corner replaced by an arc of radius r (one radius, or one a
    corner; points every `step` degrees). Fails if a leg is too short for the arcs at its two
    ends: then the cable could not be laid there without bending it tighter than that."""
    p = [Vector(*q) for q in pts]
    radii = [r] * (len(p) - 2) if isinstance(r, (int, float)) else list(r)
    assert len(radii) == len(p) - 2
    out, used = [p[0]], 0.0
    for i in range(1, len(p) - 1):
        r = radii[i - 1]
        u, v = p[i] - p[i - 1], p[i + 1] - p[i]
        lu, lv = u.length, v.length
        u, v = u.normalized(), v.normalized()
        cos = max(-1.0, min(1.0, u.dot(v)))
        phi = math.acos(cos)
        if phi < 1e-6:
            out.append(p[i])
            used = 0.0
            continue
        t = r * math.tan(phi / 2)
        assert t + used <= lu + 1e-6 and t <= lv + 1e-6, (i, round(t + used, 2), round(lu, 2), round(lv, 2))
        n = (v - u * cos).normalized()                    # toward the inside of the bend
        centre = p[i] - u * t + n * r
        k = max(2, math.ceil(math.degrees(phi) / step))
        out += [centre + (u * math.sin(phi * j / k) - n * math.cos(phi * j / k)) * r for j in range(k + 1)]
        used = t
    return [tuple(q) for q in out + [p[-1]]]


def _pieces(pts, d: float):
    """A cable of diameter d along the points, as separate solids: a ball at each point and a
    cylinder along each leg (one fused solid of a hundred tangent pieces is fragile)."""
    out = [Pos(*pts[0]) * Sphere(d / 2)]
    for a, b in zip(pts, pts[1:]):
        va, vb = Vector(*a), Vector(*b)
        if (vb - va).length < 1e-6:
            continue
        out.append(Plane(origin=(va + vb) * 0.5, z_dir=(vb - va).normalized()).location * Cylinder(d / 2, (vb - va).length))
        out.append(Pos(*b) * Sphere(d / 2))
    return out


def _cable_hits(pts, d: float, others: dict, tol: float = 0.01) -> list[str]:
    """Names in `others` that the cable cuts into (a piece that only lies on a face shares nothing)."""
    out = set()
    for piece in _pieces(pts, d):
        out |= set(_hits(piece, others, tol))
    return sorted(out)


def _along(pts, at) -> tuple[float, float]:
    """(distance along the line to its point nearest `at`, how far that point is from `at`)."""
    best, s = (0.0, math.inf), 0.0
    for a, b in zip(pts, pts[1:]):
        va, vb, q = Vector(*a), Vector(*b), Vector(*at)
        n = (vb - va).length
        if n < 1e-9:
            continue
        f = max(0.0, min(1.0, (q - va).dot(vb - va) / n ** 2))
        gap = (va + (vb - va) * f - q).length
        if gap < best[1]:
            best = (s + f * n, gap)
        s += n
    return best


def _dense(pts, step: float):
    """The line with points added along each leg, no more than `step` apart."""
    out = [pts[0]]
    for a, b in zip(pts, pts[1:]):
        n = max(1, math.ceil(math.dist(a, b) / step))
        out += [tuple(u + (v - u) * k / n for u, v in zip(a, b)) for k in range(1, n + 1)]
    return out


def _length(pts) -> float:
    return sum(math.dist(a, b) for a, b in zip(pts, pts[1:]))


def _tightest(pts) -> float:
    """The least radius of the circles through each three neighbouring points of the line."""
    tight = math.inf
    for a, b, c in zip(pts, pts[1:], pts[2:]):
        ab, bc, ca = math.dist(a, b), math.dist(b, c), math.dist(c, a)
        s = (ab + bc + ca) / 2
        area = math.sqrt(max(s * (s - ab) * (s - bc) * (s - ca), 0.0))
        if area > 1e-6 and min(ab, bc) > 0.05:
            tight = min(tight, ab * bc * ca / (4 * area))
    return tight


def _every(pts, step: float = 3.0):
    """Points of the line about `step` apart."""
    out, since = [pts[0]], 0.0
    for a, b in zip(pts, pts[1:]):
        since += math.dist(a, b)
        if since >= step:
            out.append(b)
            since = 0.0
    return out + [pts[-1]]


@pytest.fixture(scope="module")
def runs(L):
    """The head's three cables, as the parts route them: name -> (centre line, diameter, least bend).
    The encoder's cord at the largest any source ships, the cell's leads at the largest bundle
    (each way is sized for that one)."""
    c = L.column_h
    lead_d, lead_bend = P.CELL_LEAD_D_MAX, P.CELL_LEAD[1]
    return {"force": (_rounded(top.force_cable_path(c), top.SIG_R, 2.0), top.SIG_D, top.SIG_R),
            "encoder": (_rounded(top.enc_lead_path(c), top.ENC_R, 2.0), top.ENC_D, top.ENC_R),
            "cell": (_rounded(top.cell_lead_path(L.cell_z0, c), top.cell_lead_bends()), lead_d, lead_bend)}


# --- printing -----------------------------------------------------------------------------
@pytest.mark.parametrize("name", MINE_PRINTED + TOOLS)
def test_each_head_part_is_one_valid_solid_that_prints_without_support_on_the_bed(prints, name):
    """Requirements 17 (no supports) and 18 (bed)."""
    p = prints[name]
    assert len(p.solids()) == 1 and p.is_valid
    bed = A.on_bed(name, p)
    assert T._overhangs(bed) == []
    bb = bed.bounding_box()
    assert bb.size.X <= P.BED_NEW[0] and bb.size.Y <= P.BED_NEW[1] and bb.size.Z <= P.BED_NEW[2]


def test_the_top_plate_prints_on_its_outer_face_with_its_stops_and_its_tie_saddle_standing_up(L, prints):
    """Its inner face is the datum (it lies on the extrusions), so it is the print's top; the
    countersinks open on the bed, where a 45-degree cone needs no bridge. The tab's pillar and
    the force cable's tie saddle on its end stand tallest.

    Requirement 17 (no supports)."""
    assert parts.PRINT_UP["top_plate_nx"] == (1, 0, 0)
    bed = A.on_bed("top_plate_nx", prints["top_plate_nx"])
    (bar, _) = frame.tab_saddle(L.column_h)
    assert bed.bounding_box().size.Z == pytest.approx(bar[0] + P.TIE_BRIDGE[3] / 2 + P.HALF + P.TOP_PLATE_T)
    low = bed & box(-200, 200, -200, 200, 0.0, P.TOP_PLATE_T)                # the plate itself is the first 6 mm
    assert low.volume > 0.9 * bed.volume
    # the pillar widens at 45 degrees from the tab's lower edge, and nothing hangs out under that face: the strip over
    # the pillar starts on its top, and the saddle's posts stand on its end face, not let into it
    c = L.column_h
    xf, zf = frame.pillar_foot(c)
    xe, _ = frame._tab_end(c)
    hung = box(xf + 0.02, xe - 0.02, P.HALF + 0.02, 100.0, zf - 30.0, top.tab_top(c) - 0.002) - frame._past((xf, P.HALF, zf), (-1.0, 1.0, -1.0))
    assert (prints["top_plate_nx"] & hung).volume < 1e-5


LINE = 0.42                # one extruded line from the 0.4 mm nozzle
BED_EDGE = 2 * (P.C_FOOT - FIRST_LAYER)    # ...which the bed chamfer makes this much narrower than the face it is cut on


def _on_the_side(plate):
    """What of the -X top plate lies on the column's side face (not its tab and pillar on the back face,
    inside the cable cover)."""
    return plate & box(-100.0, -P.HALF, -200.0, 200.0, -100.0, 2000.0)


@pytest.mark.parametrize("name", MINE_PRINTED + TOOLS)
def test_each_head_part_stands_no_taller_than_four_times_its_footprints_shorter_side(prints, name):
    """A tall print on a narrow foot comes off the bed or wobbles under the nozzle.

    Requirement 17 (no supports)."""
    tall, a, b = T._stance(A.on_bed(name, prints[name]))
    assert tall <= STANCE * min(a, b), (name, round(tall, 1), round(a, 1), round(b, 1))


def test_the_carrier_prints_standing_on_its_front_wall(L, prints):
    """The carrier is as long as the arm behind the saddle and prints on end (Y up). Its foot is
    the wall across its front edge, with the key under it: DS2_FRONT_WALL makes that foot over
    a quarter as wide as the carrier is tall. The cell leads' tie window is in the same wall.

    Requirement 17 (no supports)."""
    c = L.column_h
    zl = c + P.EXT
    assert parts.PRINT_UP["ds2_carrier"] == (0, 1, 0)
    car = prints["ds2_carrier"]
    tall, a, b = T._stance(A.on_bed("ds2_carrier", car))
    assert tall == pytest.approx(P.DS2_SPINE[3] - (P.CELL_PLATE_CHEEK_Y1 + P.DS2_EDGE)) and tall > 110.0
    assert min(a, b) == pytest.approx(P.DS2_FRONT_WALL + top.SLOT_KEY[1] - BED_EDGE, abs=0.1)   # the wall and the key under it
    assert tall / min(a, b) <= 3.8
    y0 = P.CELL_PLATE_CHEEK_Y1 + P.DS2_EDGE
    (wx, _, wz), _ = top.ds2_lead_tie(c)
    edge = wx + P.TIE_WEB / 2
    wall = (-P.BOARD_L / 2 + 1.0, edge - 2 * P.TIE_WEB - P.TIE_BRIDGE[2] - 0.5, y0 + P.C_FOOT + 0.05, y0 + P.TIE_BRIDGE[1] - 0.02,
            zl + 1.0, zl + P.DS2_FRONT_WALL - 0.02)
    assert _fill(car, wall) == pytest.approx(1.0, abs=1e-3)                    # one wall, from the -X edge to the tie window
    assert (car & box(-100, 100, y0 - 1.0, y0 + P.TIE_BRIDGE[1], zl + P.DS2_FRONT_WALL + 0.02, zl + 60.0)).volume < 1e-3
    assert wz + P.TIE_BRIDGE[0] / 2 + P.TIE_WEB <= zl + P.DS2_FRONT_WALL       # the window, and a web over it
    # its +X end, which the leads rise along, falls back at 45 degrees from where they begin their turn over into J2
    z_turn = top.lead_plug(c)[1]
    assert zl + P.DS2_FRONT_WALL - z_turn >= 1.5
    for up in (0.5, 1.0, 1.5):
        cut = car & box(-100, 100, y0 + 1.0, y0 + P.TIE_BRIDGE[1] - 0.5, z_turn + up - 0.01, z_turn + up + 0.01)
        assert cut.bounding_box().max.X == pytest.approx(edge - up, abs=0.02), up
    below = car & box(-100, 100, y0 + 1.0, y0 + P.TIE_BRIDGE[1] - 0.5, z_turn - 1.0, z_turn - 0.5)
    assert below.bounding_box().max.X == pytest.approx(edge)
    assert zl + P.DS2_FRONT_WALL <= top.head_cap_dims(c)["ceil"] - 5.0         # under the cap, with room over it


def test_the_carrier_has_no_ledge_thin_wall_or_round_hole_across_its_print(L, prints):
    """Printed Y up. The plate is as wide as its bosses stand, so each nut slot has a full wall
    either side; its +X corner, cut back for the cell leads, grows back out at 45 degrees; the
    spine's rear corner is cut right through beside the force cable (no wall left there); the
    tilted tie window's upper end is at 45 degrees; and every hole across the print is a
    teardrop, the cap tubes' cut flat TUBE_ROOF under the M5 behind them.

    Requirement 17 (no supports)."""
    c = L.column_h
    zl = c + P.EXT
    car = prints["ds2_carrier"]
    dm = top.ds2_dims(c)
    holes = top.ds2_holes()
    half = max(abs(bx) for bx, _ in holes) + P.DS2_BOSS / 2
    bb = car.bounding_box()
    assert bb.min.X == pytest.approx(-half)
    af = P.NUT_AF["M3"] + top.TRAP
    zn1 = dm["board_z0"] - top.M3_NUT_GAP
    wall = (P.DS2_BOSS - af) / 2
    assert wall >= 3 * LINE
    for bx, by in holes:
        for sgn in (-1, 1):                                                      # the wall that stops the nut turning, both sides
            x0, x1 = sorted((bx + sgn * (af / 2 + 0.05), bx + sgn * (P.DS2_BOSS / 2 - 0.05)))
            assert _fill(car, (x0, x1, by - 1.0, by + 2.0, zn1 - P.NUT_H["M3"], zn1 - 0.1)) == pytest.approx(1.0, abs=1e-3), (bx, sgn)
        r = P.CLR["M3"] / 2                                                      # its screw's hole: a teardrop
        z_plate = zl + P.DS2_CARRIER_T / 2
        assert not car.is_inside(Vector(bx, by + 1.25 * r, z_plate)) and car.is_inside(Vector(bx, by + 1.6 * r, z_plate))
    # the relief over the top plate's edge takes the whole of the -X hole with it: no half of a teardrop roof is left
    bx, by = holes[0]
    assert bx - P.CLR["M3"] / 2 < -P.HALF < bx + P.CLR["M3"] / 2
    assert (car & box(-100.0, bx + P.CLR["M3"] / 2 - 0.02, by - 5.0, by + 5.0, zl - 1.0, zl + top.RELIEF - 0.02)).volume < 1e-3
    # the +X corner
    (wx, wy, _), _ = top.ds2_lead_tie(c)
    edge = wx + P.TIE_WEB / 2
    y_cut = wy + max(P.TIE_BRIDGE[1], P.CELL_LEAD_D_MAX) / 2 + top.BAY_FIT
    z_mid = zl + P.DS2_CARRIER_T / 2
    for out in (0.5, 1.5, half - edge - 0.5):
        assert not car.is_inside(Vector(edge + out, y_cut + out - 0.15, z_mid)) and car.is_inside(Vector(edge + out, y_cut + out + 0.15, z_mid)), out
    # the spine's rear corner: beside the cable and outward, only what lies under the cable's bend
    sx0, sx1, s_t, s_y1 = P.DS2_SPINE
    yb, zc, _ = top.arm_end_bend(c)
    r_bend = top.SIG_R - P.SIGNAL_CABLE_D_MAX / 2
    beside = box(P.DS2_FIN_X - P.SIGNAL_CABLE_D_MAX / 2 - top.CABLE_AIR + 0.02, 100.0, s_y1 - 3.0, s_y1 + 1.0, zl - 1.0, zl + s_t + 1.0)
    under = Pos(0.0, yb, zc - top.SIG_R) * Rot(0, 90, 0) * Cylinder(r_bend + 0.01, 200.0)
    assert (car & box(sx1 + 0.01, 100.0, s_y1 - 3.0, s_y1 + 1.0, zl - 1.0, zl + s_t + 1.0)).volume < 1e-4 and ((car & beside) - under).volume < 1e-4
    # the tie windows: no face of them looks down more steeply than 45 degrees, bar a flat one bridged between two webs
    up = Vector(*parts.PRINT_UP["ds2_carrier"])
    ties = top.ds2_fin_ties(c)
    assert [t for _, _, t in ties].count(0.0) == 2 and len(ties) == 3
    for at, _, tilt in ties:
        zone = box(at[0] - 3.0, at[0] + 3.0, at[1] - 6.0, at[1] + 6.0, at[2] - 6.0, at[2] + 1.0)
        for f in car.faces():
            if f.geom_type == GeomType.PLANE and zone.is_inside(f.center()):
                down = -f.normal_at(f.center()).dot(up)
                assert down <= math.sqrt(0.5) + 1e-6 or (down > 0.999 and tilt == 0.0), (tilt, round(down, 3))
    # the holes along the arm's slot
    r5 = P.CLR["M5"] / 2
    for y in P.DS2_SCREW_Y:
        assert not car.is_inside(Vector(0.0, y + 1.25 * r5, zl + s_t / 2)) and car.is_inside(Vector(0.0, y + 1.6 * r5, zl + s_t / 2)), y
    rt = (P.HEAD_TUBE_D + 1.0) / 2
    flat = P.DS2_SCREW_Y[1] - r5 - top.TUBE_ROOF - P.HEAD_TUBE_Y[1]
    assert rt < flat < rt * math.sqrt(2) and top.TUBE_ROOF >= 2 * LINE
    for ty in P.HEAD_TUBE_Y:
        assert not car.is_inside(Vector(0.0, ty + flat - 0.1, zl + s_t / 2)) and car.is_inside(Vector(0.0, ty + flat + 0.1, zl + s_t / 2)), ty
    roof = (-1.0, 1.0, P.HEAD_TUBE_Y[1] + flat + 0.02, P.DS2_SCREW_Y[1] - r5 - 0.02, zl + 1.0, zl + s_t - 1.0)
    assert _fill(car, roof) == pytest.approx(1.0, abs=1e-3)                     # the spine left between the rear tube and the M5 behind it


def test_the_cable_cover_prints_on_both_walls_tops_the_long_one_most_of_its_foot(L, prints):
    """-Z up. The +X wall runs the arm's length, so the two rails it stands on reach 114 mm one
    way and are 46 apart the other.

    Requirement 17 (no supports)."""
    assert parts.PRINT_UP["cable_cover"] == (0, 0, -1)
    bed = A.on_bed("cable_cover", prints["cable_cover"])
    tall, a, b = T._stance(bed)
    assert min(a, b) == pytest.approx(2 * top.ARM_OUT - BED_EDGE, abs=0.1) and max(a, b) > 110.0
    assert tall / min(a, b) <= 3.0
    rails = bed & box(-200, 200, -200, 200, 0.0, FIRST_LAYER)
    assert rails.volume / FIRST_LAYER >= 700.0                                 # mm2 on the bed


# --- fit ---------------------------------------------------------------------------------
def test_the_head_is_clear_of_everything_static_and_of_itself(statics, mine):
    """Requirement 25 (clearances)."""
    rest = {k: v for k, v in statics.items() if k not in mine}
    assert {k: _hits(v, rest) for k, v in mine.items() if _hits(v, rest)} == {}
    assert A.clashes(mine, mine) == []


def test_the_head_is_clear_of_the_carriage_at_the_top_hard_stop(L, mine):
    """Requirement 25 (clearances)."""
    mov = A.moving_parts(L.hard_hi)
    assert {k: _hits(v, mov) for k, v in mine.items() if _hits(v, mov)} == {}


# --- every bearing face lies on a flat (the measured profile has R4.5 corners) --------------
def test_the_top_plates_reach_down_the_column_is_one_number(L, statics, monkeypatch):
    """The -X top plate comes TOP_PLATE_REACH down the column's side, and the switch brackets'
    slot ends a reveal under it. Both read the one value in params: neither module keeps a
    copy, and both follow it when it changes.

    Requirements 56 (parameters are the design) and 61 (four switches, each adjustable on its own)."""
    c = L.column_h
    assert _on_the_side(statics["top_plate_nx"]).bounding_box().min.Z == pytest.approx(c - P.TOP_PLATE_REACH)
    assert endstops.free_slot(L)[1] == pytest.approx(c - P.TOP_PLATE_REACH - P.REVEAL)
    assert not hasattr(frame, "TOP_PLATE_REACH") and not hasattr(endstops, "TOP_PLATE_REACH")
    monkeypatch.setattr(P, "TOP_PLATE_REACH", P.TOP_PLATE_REACH + 4.0)
    assert _on_the_side(frame.top_plate(-1, c)).bounding_box().min.Z == pytest.approx(c - P.TOP_PLATE_REACH)
    assert endstops.free_slot(L)[1] == pytest.approx(c - P.TOP_PLATE_REACH - P.REVEAL)


def test_the_profile_is_flat_only_between_the_slot_mouth_and_the_corner_radius(L, alu):
    """What the bearing tests rely on: just under a face, the arm is solid from the slot's
    mouth out to FLAT_HALF, and falls away past it.

    Requirements 35 (bought parts) and 38 (every joint located)."""
    c, g = L.column_h, 0.2
    zl = c + P.EXT
    assert P.FLAT_HALF == pytest.approx(P.HALF - P.EXT_R) and top.MOUTH == pytest.approx(P.SLOT_OPEN / 2)
    assert _fill(alu, (top.MOUTH + 0.05, P.FLAT_HALF, -40.0, -30.0, zl - g, zl)) == pytest.approx(1.0, abs=1e-3)
    assert _fill(alu, (0.0, top.MOUTH - 0.05, -40.0, -30.0, zl - g, zl)) < 1e-3              # the mouth
    assert _fill(alu, (P.FLAT_HALF + 1.0, P.HALF, -40.0, -30.0, zl - g, zl)) < 0.97          # the corner


def _bearing(L):
    c = L.column_h
    return {f"saddle {k}": ("cell_plate", v) for k, v in top.saddle_bearing(c).items()} \
        | {f"top plate {k}": ("top_plate_nx", v) for k, v in frame.top_plate_datums(c).items()} \
        | {f"rail jig {k}": ("rail_jig", v) for k, v in frame.rail_jig_bearing().items()} \
        | {f"cable cover {k}": ("cable_cover", v) for k, v in top.cover_lips(c).items()}


def test_every_bearing_face_lies_on_a_flat_and_the_part_really_bears_there(L, alu, mine):
    """The saddle's strap and base, the top plate's inner face and its tab, the rail jig's legs
    and back, the cable cover's two lips: each bears on aluminium that is flat and solid under
    the whole patch, between the slot mouth and the corner radius, and the printed part covers
    the whole patch.

    Requirement 38 (every joint located)."""
    c = L.column_h
    solids = mine | {"rail_jig": frame.rail_jig()}
    patches = _bearing(L)
    assert len(patches) == 4 + 5 + 4 + 2
    for name, (part, (b, n, gap)) in patches.items():
        assert _fill(alu, b) == pytest.approx(1.0, abs=1e-3), name                  # flat, solid aluminium
        k = [abs(v) for v in n].index(1)
        on_arm = b[4] >= c - 1e-6                                                  # else on the column
        along = 1 if on_arm else 2                                                 # the profile's own axis
        i = ({0, 1, 2} - {k, along}).pop()                                         # across the face
        centre = c + P.EXT / 2 if i == 2 else 0.0
        lo, hi = sorted((abs(b[2 * i] - centre), abs(b[2 * i + 1] - centre)))
        assert (b[2 * i] - centre) * (b[2 * i + 1] - centre) > 0, name             # one side of the slot
        assert top.MOUTH <= lo and hi <= P.FLAT_HALF + 1e-6, name                  # between its mouth and the corner radius
        g = b[2 * k + 1] - b[2 * k]
        out = _shift(b, n, g + gap)                                                # the same patch, just outside the face
        assert _fill(solids[part], out) == pytest.approx(1.0, abs=1e-3), name
        if gap == 0.0:
            assert (solids[part] & alu).volume < 1e-3, name                        # touching, not overlapping


def test_the_saddle_bears_on_the_arm_top_in_front_of_the_cell_and_on_its_underside_behind_it(L, mine):
    """The strap presses DOWN on the arm's top at its front end; the base presses UP on its
    underside from the clamp pad back: both reactions to the cell's moment are compression.

    Requirement 38 (every joint located)."""
    b = top.saddle_bearing(L.column_h)
    ha, hb = V.cell_holes("fixed")
    assert P.CELL_PLATE_FRONT < P.CELL_PLATE_CHEEK_Y1 < hb                     # the strap sits in front of the clamp
    for s in ("nx", "px"):
        strap, base = b[f"strap_{s}"][0], b[f"base_{s}"][0]
        assert strap[3] <= P.CELL_PLATE_CHEEK_Y1 and base[2] > P.CELL_PLATE_CHEEK_Y1 - 6.5
        assert (strap[1] - strap[0]) >= 10.0 and (strap[3] - strap[2]) >= 20.0   # 2 x 11 x 23 mm on the arm's top
        assert base[3] - base[2] >= 20.0                                         # and 20 mm of flat behind the cell's screws
    # the lever: the front reaction (strap) against the rear screw's
    y_load, y_rear = P.LOAD_Y, P.FRONT - 1.0
    y_strap = (P.CELL_PLATE_FRONT + P.CELL_PLATE_CHEEK_Y1) / 2
    assert (y_rear - y_load) / (y_rear - y_strap) < 2.0


def test_the_strap_is_5_mm_thick_and_stays_under_1_mpa_at_10_n_even_as_a_bare_cantilever(L, mine):
    """Requirement 44. The strap over the arm's top is CELL_PLATE_STRAP[0] thick; under the
    sustained 10 N its root stress stays within the creep limit without counting on the
    cheek's frame action."""
    import loadtrain as LT
    c = L.column_h
    zl = c + P.EXT
    st, rib_h, rib_w = P.CELL_PLATE_STRAP
    assert st == 5.0
    sad = mine["cell_plate"]
    beside_rib = (rib_w + 0.5, P.FLAT_HALF, P.CELL_PLATE_FRONT + 1.0, P.CELL_PLATE_CHEEK_Y1 - 1.0)
    assert _fill(sad, (*beside_rib, zl + 0.02, zl + st - 0.02)) == pytest.approx(1.0, abs=1e-3)
    assert (box(*beside_rib, zl + st + 0.02, zl + st + 2.0) & sad).volume < 1e-3
    s = LT.saddle_statics(L)
    strap, _ = s["sections"]
    alone = s["strap"] / 2 * s["a"] / strap.modulus / strap.fill * LT.F_TEST
    assert alone <= LT.LIMIT_CREEP and alone == pytest.approx(0.76, abs=0.05)


def test_the_cell_touches_the_saddle_only_within_the_pad(L, mine):
    """Requirement 38 (every joint located)."""
    c = L.column_h
    _, fixed = V.cell_y()
    w = P.CELL_W / 2
    grown = box(P.CELL_X - w, P.CELL_X + w, -200, fixed - P.CELL_PLATE_PAD - 0.5, L.cell_z0, c - P.CELL_PLATE_T + 1.5)
    assert (grown & mine["cell_plate"]).volume < 1e-3          # 1.5 mm of air over the flexure, at least


def test_the_cells_channel_hugs_it_within_0_2_mm_beside_the_clamp_pad_only(L, mine):
    """Requirement 38: the two countersunk screws centre the cell; the channel's -X wall stands
    CELL_PAD_CLEAR off it beside the pad, and CELL_SIDE_CLEAR or more over the flexure. On +X
    the potted sleeve has its room beside the pad, and beside that a lane is wide enough for
    the leads folded back; one 45-degree face closes both onto the cell's rear corner. Every
    narrowing is a 45-degree face in plan: the saddle prints Y up, and a square step there is
    a ledge held along one edge."""
    sad = mine["cell_plate"]
    z0 = L.cell_z0
    _, fixed = V.cell_y()
    w, pc, side = P.CELL_W / 2, P.CELL_PAD_CLEAR, P.CELL_SIDE_CLEAR
    assert pc <= 0.2
    y_pad, y_end = fixed - P.CELL_PLATE_PAD, fixed - P.CELL_LEAD_BOSS[1]
    xm, xp = P.CELL_X - w, P.CELL_X + w
    zr = (z0 + 1.0, z0 + P.CELL_W - 1.0)
    assert (box(xm - pc + 0.02, xm, y_pad + 0.5, fixed, *zr) & sad).volume < 1e-3            # air right beside the cell
    assert _fill(sad, (xm - pc - 0.5, xm - pc - 0.05, y_pad + side - pc, fixed, *zr)) == pytest.approx(1.0, abs=1e-3)    # ...then the wall,
                                                                                # from where the flexure's clearance has narrowed to it
    assert (box(xp, xp + pc - 0.02, y_pad, fixed, *zr) & sad).volume < 1e-3                 # on +X nothing nearer than that either
    front = (P.CELL_PLATE_FRONT, y_pad - 0.5)
    assert (box(xm - side + 0.02, xm, *front, *zr) & sad).volume < 1e-3
    # on -X the flexure's clearance narrows to the pad's across a 45-degree face that starts at the pad's front edge
    for out in (0.2, 0.4, 0.6):                                                 # mm outside the wall that hugs the pad
        x, y = xm - pc - out, y_pad + (side - pc) - out
        assert (box(x - 0.05, x + 0.05, y_pad - 1.0, y - 0.1, *zr) & sad).volume < 1e-3, out
        assert _fill(sad, (x - 0.05, x + 0.05, y + 0.1, y + 1.0, *zr)) == pytest.approx(1.0, abs=1e-3), out
    yaw = math.degrees(math.atan(2 * pc / (fixed - y_pad)))                      # the -X wall alone, over the pad
    assert yaw < 1.0
    # the lane: the real cell's sleeve fits it, and so do the leads beside the sleeve
    lane = P.CELL_LEAD_BOSS[0]
    flex = xp + P.CELL_LEAD_SLEEVE + side                                        # the sleeve's room, at the channel's full depth
    seat = top.lead_way(z0)["seat"]
    sleeve = (V.load_cell(z0) & box(xp + 0.05, xp + 10.0, -200, 0, z0 - 5, z0 + 20)).bounding_box()
    assert sleeve.max.X - xp == pytest.approx(P.CELL_LEAD_SLEEVE, abs=0.05) and sleeve.max.Y < y_end
    assert lane >= P.CELL_LEAD_SLEEVE + P.CELL_LEAD_D_MAX + 2 * top.BAY_FIT - 1e-9
    # the sleeve's size comes off a model of another maker's cell: a sleeve up to 1.7 proud still goes into its room
    # at the channel's full depth with the bay's fit, and the lane still takes a bundle a third larger than the leads
    # drawn beside it
    proud = P.CELL_LEAD_SLEEVE + side - top.BAY_FIT
    assert proud == pytest.approx(1.7) and (box(xp + pc, xp + proud, y_pad + 1.0, y_end - 1.0, *zr) & sad).volume < 1e-3
    assert lane - proud - 2 * top.BAY_FIT == pytest.approx(3.3) and 3.3 >= 1.3 * P.CELL_LEAD[0]

    def close(x: float) -> float:
        """y of the one 45-degree face that closes the lane and the sleeve's room, onto the cell's rear corner."""
        return fixed - (x - xp - pc)

    assert (box(xp, flex - 0.02, front[0], close(flex) - 0.05, *zr) & sad).volume < 1e-3
    assert (box(flex, xp + lane - 0.02, y_pad, close(xp + lane) - 0.05, zr[0], seat - 0.02) & sad).volume < 1e-3
    assert close(xp + lane) - top.lead_way(z0)["yb"] >= 1.5                     # it is down on the lane's wall behind the bay
    for x in (xp + pc + 0.3, flex - 0.3, flex + 0.3, xp + lane - 0.3):
        z_hi = zr[1] if x < flex else seat - 0.05
        assert (box(x - 0.1, x + 0.1, close(x) - 1.5, close(x) - 0.25, zr[0], z_hi) & sad).volume < 1e-3, x
        assert _fill(sad, (x - 0.1, x + 0.1, close(x) + 0.25, close(x) + 1.0, zr[0], z_hi)) == pytest.approx(1.0, abs=1e-3), x
    # the lane is only as deep as the bay's ceiling: over it the base is solid up to the cell's seat, so what the
    # base spans under the front screw is the channel alone (base_span)
    assert _fill(sad, (flex + 0.05, xp + lane - 0.02, y_pad + 0.5, close(xp + lane) - 0.5, seat + 0.02, z0 + P.CELL_W - 0.02)) \
        == pytest.approx(1.0, abs=1e-3)
    assert top.base_span() == pytest.approx(flex - (xm - pc)) and top.base_span() < 2 * (w + pc) + lane - 3.0
    # every M5 through the saddle is a teardrop toward the print's top (Y): a 5.5 mm round hole on its side sags
    r = P.CLR["M5"] / 2
    c = L.column_h
    assert len(sad.fasteners) == 4 and all(f.size == "M5" for f in sad.fasteners)
    for f in sad.fasteners:
        if f.entry:
            za, zb = sorted((f.head[2], f.entry[2]))
        else:                                                                   # countersunk: the hole under its cone
            za, zb = c - P.CELL_PLATE_T, c - (top.CSK_D - 2 * r) / 2
        apex = box(f.head[0] - 0.05, f.head[0] + 0.05, f.head[1] + 1.1 * r, f.head[1] + 1.3 * r, za + 0.3, zb - 0.3)
        assert zb - za > 2.0 and (apex & sad).volume < 1e-3, f.head


def test_the_countersunk_cell_screws_can_drop_straight_into_their_seats(L, mine):
    """Requirements 20 (reach, in the order it is built) and 38 (every joint located)."""
    c = L.column_h
    for path in top.cell_head_paths(c - P.CELL_PLATE_T, c):
        assert (path & mine["cell_plate"]).volume < 1e-3


def test_the_saddles_ring_is_closed_in_front_of_the_arms_cut_end(L, statics, mine):
    """Requirement 50. A wall SADDLE_END_WALL thick stands its gap in front of the arm's cut end
    and covers the arm's whole section, so no bare end shows under the cap. The saddle still
    goes on from the front: with the T-nuts in the arm's slots it slides back until the column
    stops it, and the wall is then still off the arm."""
    c = L.column_h
    zl = c + P.EXT
    sad, arm = mine["cell_plate"], statics["arm"]
    t, gap = P.SADDLE_END_WALL
    assert (t, gap) == (2.0, 1.0)
    yf = top.saddle_front()
    assert yf == pytest.approx(P.ARM_FRONT - gap - t) and sad.bounding_box().min.Y == pytest.approx(yf)
    ab = arm.bounding_box()
    wall = (ab.min.X - 0.5, ab.max.X + 0.5, yf + P.C_FOOT + 0.05, yf + t - 0.02, c - 2.0, zl + 0.5)
    assert _fill(sad, wall) == pytest.approx(1.0, abs=1e-3)                    # solid over the arm's end, and past it all round
    air = box(-P.HALF, P.HALF, yf + t + 0.02, P.ARM_FRONT - 0.02, c + top.KEY_H + 0.5, zl - 0.02)
    assert (air & sad).volume < 1e-3 and (sad & arm).volume < 1e-3             # ...its gap off it
    seen = _ray((0.0, P.ARM_FRONT + 0.5, c + P.EXT / 2), (0, -1, 0), 30.0, 2 * P.HALF - 0.5)   # the arm's end, looked at square-on
    assert (seen & sad).volume == pytest.approx(t * (2 * P.HALF - 0.5) ** 2, rel=0.02)
    # it slides on from the front, over the T-nuts its two screws take, and stops on the column with the wall off the arm
    nuts = {f"tnut{i}": HW.tnut(f) for i, f in enumerate(f for f in sad.fasteners if f.entry is not None)}
    assert len(nuts) == 2
    there = {"arm": arm, "column": statics["column"], "top_plate_nx": statics["top_plate_nx"]} | nuts
    for dy in (-70.0, -40.0, -15.0, -2.0, 0.0, P.SADDLE_Y_STOP - 0.01):
        assert [k for k, v in there.items() if ((Pos(0, dy, 0) * sad) & v).volume > 1e-3] == [], dy
    assert gap - P.SADDLE_Y_STOP >= 0.2 - 1e-9


def test_the_saddles_front_falls_back_under_the_wall_and_keeps_off_the_upper_grip(L, statics, mine):
    """The wall's foot is level with the ceiling of the cell's channel: the cell comes out under
    it. From there the front is a 45-degree chin back to the saddle's underside. The upper
    grip hangs on the cell's free end right in front and may touch nothing: the chin keeps the
    saddle 2 mm or more off it, and the saddle prints standing on the wall.

    Requirement 25 (clearances)."""
    c = L.column_h
    sad = mine["cell_plate"]
    yf = top.saddle_front()
    z_foot = L.cell_z0 + P.CELL_W + P.CELL_GAP
    zb = L.cell_z0
    low = sad & box(-100, 100, yf - 1.0, yf + 0.5, c - 100, c + 100)
    assert low.bounding_box().min.Z == pytest.approx(z_foot - 0.5, abs=0.02)   # the chin starts at the wall's foot
    for drop in (2.0, 6.0, 12.0):                                              # ...and falls back at 45 degrees
        cut = sad & box(15.0, 20.0, -200, 0, z_foot - drop - 0.02, z_foot - drop + 0.02)
        assert cut.bounding_box().min.Y == pytest.approx(yf + drop, abs=0.05), drop
    assert sad.bounding_box().min.Z == pytest.approx(zb) and yf + (z_foot - zb) < P.CELL_PLATE_CHEEK_Y1 - 5.0
    cell = statics["load_cell"]
    assert cell.bounding_box().max.Z < z_foot - 1.5 and (sad & box(P.CELL_X - 6.0, P.CELL_X + 6.0, yf - 1, yf + 3, zb, z_foot - 0.02)).volume < 1e-3
    for k in ("upper_grip", "upper_jaw", "upper_knob", "upper_washers"):
        assert sad.distance_to(statics[k]) >= 2.0, k
    assert parts.PRINT_UP["cell_plate"] == (0, 1, 0)
    bed = A.on_bed("cell_plate", sad)
    first = (bed & box(-200, 200, -200, 200, 0.0, FIRST_LAYER)).bounding_box()
    assert first.size.X == pytest.approx(2 * top.ARM_OUT - BED_EDGE, abs=0.05)  # the wall's whole width
    tall = c + P.EXT + P.CELL_PLATE_STRAP[0] - z_foot                            # ...from its foot (the chin is its relief) to the strap's top
    assert first.size.Y == pytest.approx(tall - BED_EDGE / 2 + FIRST_LAYER, abs=0.05)


# --- requirement 38: the arm on the column -----------------------------------------------
def test_the_top_plate_stops_the_arm_in_y_on_the_columns_back_face_and_the_arms_rear_end(L, statics, mine):
    """Y: the plate's tab bears on the column's back face (push the plate forward: it stops),
    and its lip bears on the arm's rear end face (push the arm back: it stops). X: the plate
    lies flat on both -X faces (the bearing test). The arm's own screws run in Y slots, so
    without the two stops nothing would set its Y.

    Requirement 38 (every joint located)."""
    c = L.column_h
    plate, col, arm = mine["top_plate_nx"], statics["column"], statics["arm"]
    end, _ = frame._tab_end(c)                                                  # the pillar's end face, inside the cover
    assert (plate & col).volume < 1e-3 and (plate & arm).volume < 1e-3
    assert ((Pos(0, -0.05, 0) * plate) & col).volume > 0.05 * 0.9 * P.COLUMN_STOP[1] * (end + P.FLAT_HALF)
    assert ((Pos(0, 0.05, 0) * arm) & plate).volume > 0.5                       # the arm's end is a ring of walls
    assert end >= -P.FLAT_HALF + 5.0                                            # the tab bears on 5 mm of flat or more
    bb = plate.bounding_box()
    assert bb.max.Y == pytest.approx(P.ARM_REAR + P.ARM_STOP[0])
    lip = plate & box(-P.HALF, 0.0, P.ARM_REAR, P.ARM_REAR + 0.2, c, c + P.EXT)
    ring = arm & box(-P.HALF, 0.0, P.ARM_REAR - 0.2, P.ARM_REAR, c, c + P.EXT)
    both = (Pos(0, 0.2, 0) * ring) & lip                                         # the lip against the end's walls
    assert both.volume / 0.2 >= 25.0                                             # mm2 of contact
    # the arm's two screws and the column's three all sit in slots that let the stops decide
    slots = {(f.slot, f.head[2] > c) for f in plate.fasteners}
    assert slots == {("z", False), ("y", True)}


def test_the_stops_are_out_of_sight_the_tab_in_the_cable_cover_the_finger_under_the_cap(L, statics, mine):
    """Requirements 38 (every joint located) and 50 (no raw ends)."""
    c = L.column_h
    plate, cov = mine["top_plate_nx"], mine["cable_cover"]
    ty, th = P.COLUMN_STOP
    z1 = top.tab_top(c)
    assert z1 == pytest.approx(c - P.BRACKET_LEG - 1.0)                         # 1 mm under the arm bracket's foot
    end, _ = frame._tab_end(c)
    tab = (-P.HALF + 1.0, end - 0.5, P.HALF + 0.2, P.HALF + ty - 2.2, z1 - 2.0, z1 - 0.2)    # above its 45-degree underside
    assert _fill(plate, tab) == pytest.approx(1.0, abs=1e-3)
    mid = ((tab[0] + tab[1]) / 2, (tab[2] + tab[3]) / 2, (tab[4] + tab[5]) / 2)
    for d in ((0, 1, 0), (0, 0, -1)):                                           # inside the cover: behind its slope
        assert (_ray(mid, d) & cov).volume > 0.1
    assert (_ray(mid, (0, 0, 1)) & statics["arm_bracket"]).volume > 0.1          # under the bracket's foot
    inside = plate & box(-P.HALF + 0.05, 100, P.HALF, 200, c - 200, c - 0.05)    # the pillar and its saddle
    ib = inside.bounding_box()
    assert ib.max.X < top.ARM_IN and ib.max.Y < P.HEAD_Y1 - P.COVER_WALL          # all of it inside the cover
    finger = plate & box(-100, 0, P.HALF + 1.0, 200, c, c + 200)
    fb = finger.bounding_box()
    assert fb.min.Z >= c + P.COVER_TOP + P.REVEAL - 1e-6                         # above the cover's wall
    inner = P.HEAD_HALF_X - P.HEAD_WALL
    assert fb.min.X >= -inner + P.REVEAL - 1e-6 and fb.max.Y <= P.HEAD_Y1 - P.HEAD_WALL - 1.0   # inside the cap, a reveal clear


# --- requirement 39: the saddle is the one adjustable joint --------------------------------
def _moved(part, dx: float, dy: float, yaw: float):
    """The part shifted (dx, dy) and turned `yaw` degrees about the vertical through the middle
    of the saddle's key."""
    ym = (P.CELL_PLATE_FRONT + P.FRONT) / 2
    return Pos(dx, ym + dy, 0) * Rot(0, 0, yaw) * Pos(0, -ym, 0) * part


def test_the_saddle_can_be_set_half_a_millimetre_in_x_and_y_and_a_degree_in_yaw(L, statics, mine):
    """Cheeks and key stand SADDLE_CLEAR off the arm; the saddle slides in Y. Inside that range
    it touches nothing (the carrier behind it, the pod beside its lead skin, the cap that goes
    on after); just past it, it stops on the arm (X, yaw) and on the column's front face (Y back).

    Requirement 39 (one adjustment, with a gauge)."""
    sad = mine["cell_plate"]
    fixed = {k: statics[k] for k in ("arm", "column", "top_plate_nx", "head_cap", "board", "ds2_carrier", "cable_cover",
                                     "encoder_cover", "idler_bracket")}
    assert 0.5 <= P.SADDLE_CLEAR <= 0.6
    for dx, dy, yaw in ((0.5, 0.0, 0.0), (-0.5, 0.0, 0.0), (0.0, 0.5, 0.0), (0.0, -0.5, 0.0), (0.0, 0.0, 1.0),
                        (0.0, 0.0, -1.0), (0.25, 0.5, 0.5), (-0.25, -0.5, -0.5)):
        m = _moved(sad, dx, dy, yaw)
        assert [k for k, v in fixed.items() if (m & v).volume > 1e-3] == [], (dx, dy, yaw)
    arm, col = fixed["arm"], fixed["column"]
    for dx in (P.SADDLE_CLEAR + 0.1, -P.SADDLE_CLEAR - 0.1):
        assert (_moved(sad, dx, 0.0, 0.0) & arm).volume > 0.1
    assert (_moved(sad, 0.0, 0.0, 1.5) & arm).volume > 0.1
    assert (_moved(sad, 0.0, P.SADDLE_Y_STOP + 0.1, 0.0) & col).volume > 0.1
    key_l = (P.FRONT - P.SADDLE_Y_STOP - 1.0) - P.CELL_PLATE_FRONT
    assert math.degrees(math.atan(2 * P.SADDLE_CLEAR / key_l)) >= 1.0            # what the key allows
    assert P.DS2_EDGE >= P.SADDLE_Y_STOP + 0.5                                   # the carrier stands clear of its whole range
    # Y's nominal: the front wall its gap off the arm's cut end, SADDLE_Y_STOP in front of the stop on the column
    assert sad.bounding_box().min.Y == pytest.approx(top.saddle_front()) and arm.bounding_box().min.Y == pytest.approx(P.ARM_FRONT)
    assert P.SADDLE_END_WALL[1] > P.SADDLE_Y_STOP                                # the column stops it before the wall meets the arm
    # the ring is a little taller inside than the arm: it slides on whatever the profile's tolerance
    relief = (top.MOUTH, P.FLAT_HALF, P.CELL_PLATE_FRONT + 1.0, P.CELL_PLATE_FRONT + 15.0,
              L.column_h - P.SADDLE_Z_CLEAR + 0.02, L.column_h)
    assert (box(*relief) & sad).volume < 1e-3 and 0.2 <= P.SADDLE_Z_CLEAR <= 0.5


def test_the_saddles_two_screws_clamp_in_z_only_so_tightening_cannot_drag_it_sideways(L, mine):
    """No screw crosses the cheeks' clearance: one M5 down through the strap into the arm's top
    slot, one up behind the cell into its bottom slot; the two countersunk ones hold the cell.

    Requirement 39 (one adjustment, with a gauge)."""
    c = L.column_h
    fs = mine["cell_plate"].fasteners
    clamp = [f for f in fs if f.entry is not None]
    assert len(fs) == 4 and len(clamp) == 2
    assert sorted(f.dir for f in clamp) == [(0, 0, -1), (0, 0, 1)]
    assert {f.slot for f in clamp} == {"y"}                                      # both slots let it slide in Y
    down = [f for f in clamp if f.dir == (0, 0, -1)][0]
    up = [f for f in clamp if f.dir == (0, 0, 1)][0]
    assert down.entry[2] == pytest.approx(c + P.EXT) and up.entry[2] == pytest.approx(c)
    assert down.head[1] == P.CELL_PLATE_SCREW_Y < V.cell_holes("fixed")[0] < V.cell_y()[1] < up.head[1]   # one each side of the cell's clamp
    hf = abs(down.head[2] - down.entry[2])
    col = cyl_z(*sorted((down.head[2], down.entry[2])), down.head[0], down.head[1], P.HEAD_D["M5"]) \
        - bore("z", c - 30, c + 90, down.head[0], down.head[1], P.CLR["M5"] + 0.2, (0, 1, 0))      # its hole, a teardrop in the print
    assert (col & mine["cell_plate"]).volume == pytest.approx(col.volume, rel=1e-3) and hf == pytest.approx(P.CELL_PLATE_STRAP[1])


def test_the_saddles_screws_are_reachable_with_the_gauge_in_both_grips_and_only_the_cap_off(L, statics):
    """Requirement 39's procedure: gauge in both grips, cap off, tighten the saddle's two M5
    with a straight key, then fit the cap. The carrier and the DS2 Addon on it stay where they
    are: neither stands over the strap's screw."""
    cz, gauge = parts.grip.gauge_cz(L), parts.grip.align_gauge(L)
    assert L.soft_lo < cz <= L.soft_hi
    gb = gauge.bounding_box()                                                    # it really spans both grips
    assert gb.min.Z < cz + P.SEAT_TOP + P.JAW_H and gb.max.Z > L.upper_jaw_z0
    assert abs((gb.min.Y + gb.max.Y) / 2 - P.LOAD_Y) < 0.5
    everything = {k: v for k, v in statics.items() if k != "head_cap"} | A.moving_parts(cz)
    everything["gauge"] = gauge
    clamp = [f for f in statics["cell_plate"].fasteners if f.entry is not None]
    assert len(clamp) == 2 and {"ds2_carrier", "board"} <= set(everything)
    for f in clamp:
        assert _blockers(replace(f, before=()), everything) == [], f
    strap = [f for f in clamp if f.dir == (0, 0, -1)][0]
    assert strap.before == ("head_cap",)                                         # the cap covers it afterwards
    assert _blockers(replace(strap, before=()), statics) == ["head_cap"]


# --- fasteners ---------------------------------------------------------------------------
def test_every_head_screw_into_the_extrusion_fully_engages_its_t_nut(mine):
    """Requirements 19 (no inserts, no tapping) and 47 (nothing loosens)."""
    fs = [f for f in _my_fasteners(mine) if f.entry is not None]
    assert len(fs) == 16                             # saddle 2, bracket 2, top plate 5, cover 3, carrier 2, cap 2
    for f in fs:
        d = sum(abs(a - b) for a, b in zip(f.head, f.entry))
        assert f.length - d - (P.SLOT_LIP + 0.3) >= P.TNUT_ENGAGE["M5"], f
        assert f.length - d <= P.SLOT_DEPTH, f


def test_every_head_t_nut_sits_in_a_slot(statics, mine):
    """Requirement 19 (no inserts, no tapping)."""
    for f in _my_fasteners(mine):
        if f.entry is None:
            continue
        nut = HW.tnut(f)
        hits = [k for k in EXTRUSIONS if (nut & statics[k]).volume > 1e-3]
        nb = nut.bounding_box()
        inside = [k for k in EXTRUSIONS if all(a >= b - 1e-6 for a, b in zip(tuple(nb.min), tuple(_bb(statics[k]).min)))
                  and all(a <= b + 1e-6 for a, b in zip(tuple(nb.max), tuple(_bb(statics[k]).max)))]
        assert hits == [] and inside, (f, hits, inside)


def test_no_two_t_nuts_or_keys_want_the_same_place_in_the_arms_top_slot(L, mine):
    """The arm's top slot takes five T-nuts (the saddle's strap, the cap's two tubes, the
    carrier's two) and the carrier's two keys. Each nut needs its own length of slot.

    Requirement 19 (no inserts, no tapping)."""
    c = L.column_h
    zl = c + P.EXT
    nuts = [f for f in _my_fasteners(mine) if f.entry is not None and f.entry[2] == pytest.approx(zl)]
    ys = sorted(f.head[1] for f in nuts)
    assert len(ys) == 5
    need = max(HW.tnut_size(f)[0] for f in nuts)                                 # hardware.tnut draws each nut this long
    assert min(b - a for a, b in zip(ys, ys[1:])) >= need + 0.5
    key = mine["ds2_carrier"] & box(-top.MOUTH, top.MOUTH, -200, 200, zl - P.SLOT_LIP, zl - 0.05)
    spans = sorted((s.bounding_box().min.Y, s.bounding_box().max.Y) for s in key.solids())
    assert len(spans) == 2
    for y in ys:
        assert all(b < y - need / 2 or a > y + need / 2 for a, b in spans), y


def _seat_skins(cap) -> list:
    """The one-layer skins the cap leaves across its two screw holes under the heads' seats (the
    seats are ceilings in the print); each screw pushes through its own."""
    return [cyl_z(f.head[2] - P.SEAT_SKIN - 0.01, f.head[2] + 0.01, f.head[0], f.head[1], P.CLR["M5"]) for f in cap.fasteners]


def test_each_cap_screws_seat_prints_as_one_bridge_under_a_skin_the_screw_pierces(L, mine):
    """The cap prints ceiling-down, so each counterbore opens on the bed and its seat is its
    ceiling. The screw's hole stops SEAT_SKIN (one layer) short of the seat: the seat prints as
    one flat bridge across the counterbore with no hole in it, and the hole starts on it.

    Requirement 17 (no supports)."""
    cap = mine["head_cap"]
    assert P.SEAT_SKIN == pytest.approx(0.2) and parts.PRINT_UP["head_cap"] == (0, 0, -1) and len(cap.fasteners) == 2
    for f, skin in zip(cap.fasteners, _seat_skins(cap)):
        x, y, z = f.head
        assert (skin & cap).volume == pytest.approx(math.pi * (P.CLR["M5"] / 2) ** 2 * P.SEAT_SKIN, rel=0.03)
        assert cap.is_inside(Vector(x, y, z - P.SEAT_SKIN / 2))                      # the skin
        assert not cap.is_inside(Vector(x, y, z - P.SEAT_SKIN - 0.1))                # the hole under it
        assert not cap.is_inside(Vector(x, y, z + 0.1))                              # the counterbore over it


def test_every_head_screw_passes_its_holes(statics, mine):
    """...once the cap's two seat skins are pierced: they are the only printed material a screw
    has to go through.

    Requirement 19 (no inserts, no tapping)."""
    solid = {k: statics[k] for k in MINE_PRINTED + EXTRUSIONS}
    skins = _seat_skins(mine["head_cap"])
    solid["head_cap"] = solid["head_cap"] - skins[0] - skins[1]
    for f in _my_fasteners(mine):
        sc = HW.screw(f)
        assert [k for k, v in solid.items() if (sc & v).volume > 0.05] == [], f


def test_the_board_nuts_sit_in_their_slots_and_slide_in_from_behind(L, mine):
    """Requirements 19 (no inserts, no tapping) and 20 (reach, in the order it is built)."""
    car = mine["ds2_carrier"]
    m3 = [f for f in car.fasteners if f.size == "M3"]
    assert len(m3) == 2 and all(f.bench and f.side_nut and f.length == P.DS2_SCREW_L for f in m3)
    for f in m3:
        n = HW.hexnut(f)
        assert n is not None and (n & car).volume < 1e-3
        bb = n.bounding_box()
        swept = box(bb.min.X, bb.max.X, bb.min.Y, f.head[1] + P.DS2_BOSS / 2 + 3.0, bb.min.Z, bb.max.Z)   # out the rear
        assert (swept & car).volume < 1e-3, f
        assert f.length >= f.nut_at + P.NUT_H["M3"] + 1.0                         # the screw reaches through the nut
        assert f.head[2] - f.length > L.column_h + P.EXT                          # and stops short of the arm


def test_the_board_sits_flat_on_two_bosses_components_up_with_its_plugs_on_top(L, mine):
    """Requirement 29 (DS2 Addon)."""
    c = L.column_h
    dm = top.ds2_dims(c)
    car, board = mine["ds2_carrier"], mine["board"]
    for x, y in top.ds2_holes():
        seat = box(x - 3.0, x + 3.0, y - 3.0, y + 4.5, dm["board_z0"] - 0.3, dm["board_z0"]) \
            - bore("z", dm["board_z0"] - 1, dm["board_z0"] + 1, x, y, P.CLR["M3"] + 0.2, (0, 1, 0))     # a teardrop in the print
        assert (seat & car).volume == pytest.approx(seat.volume, rel=1e-3)
    assert (board & car).volume < 1e-3
    bb = board.bounding_box()
    assert bb.min.Z == pytest.approx(dm["board_z0"] - V._HEADER_TAIL, abs=0.05)    # tails under it, over the plate
    assert bb.min.Z >= dm["plate"] + 0.5
    assert bb.max.Z == pytest.approx(dm["board_top"] + V._HEADER_H, abs=0.05)      # headers standing up


def test_the_board_comes_from_the_kicad_file_and_lies_across_the_arm(L):
    """Requirements 29 (DS2 Addon) and 35 (bought parts)."""
    pcb = V.board_pcb()
    assert set(pcb["headers"]) >= {"J1", "J2", "J3", "J4", "J5"}
    want = sorted((P.BOARD_L / 2 - along, P.DS2_Y0 + across) for along, across in P.BOARD_HOLES)
    flat = lambda pts: [v for p in sorted(pts) for v in p]  # noqa: E731
    assert flat(top.ds2_holes()) == pytest.approx(flat(want), abs=1e-3)
    heads = top.ds2_headers()
    assert min(x for x, _ in heads["J2"]) > P.BOARD_L / 2 - 5.0                 # J2 (the cell) along the +X edge
    assert min(y for _, y in heads["J1"]) > P.DS2_Y0 + P.BOARD_W - 5.0          # J1 (the force link) along the rear edge
    b = top.ds2_board(L.column_h).bounding_box()
    assert (b.min.X, b.max.X) == pytest.approx((-P.BOARD_L / 2, P.BOARD_L / 2), abs=0.05)
    assert (b.min.Y, b.max.Y) == pytest.approx((P.DS2_Y0, P.DS2_Y0 + P.BOARD_W), abs=0.05)


def test_the_cap_has_room_over_the_plugs_and_the_cables(L, mine, runs):
    """HEAD_CAP_H is what stands on the arm: the plate, the board, a crimp housing on a header
    and the cell leads' turn over into it; and the force cable on its fin.

    Requirements 25 (clearances) and 29 (DS2 Addon)."""
    c = L.column_h
    dm, ceil = top.ds2_dims(c), top.head_cap_dims(c)["ceil"]
    assert dm["lead_top"] == pytest.approx(dm["plug_top"] + P.CELL_LEAD[1] + P.CELL_LEAD_D_MAX / 2)
    assert ceil - dm["lead_top"] >= 1.0
    # ...and a housing 0.4 longer than the one drawn, under the largest leads' turn, still has its millimetre
    assert ceil - (dm["lead_top"] + 0.4) >= 1.0 - 1e-6 and P.DS2_PLUG_H == 14.0
    for name in ("cell", "force"):
        pts, d, _ = runs[name]
        assert ceil - (max(p[2] for p in pts) + d / 2) >= 1.0, name
    assert P.HEAD_END_GAP >= top.SIG_D + 2 * 2.0                                 # the force cable's drop behind the arm's end


def test_every_head_screw_can_be_reached_with_a_driver(L, statics, mine):
    """Requirement 20 (reach, in the order it is built)."""
    blocked = []
    for f in _my_fasteners(mine):
        if f.bench:
            continue
        results = [_blockers(f, statics | A.moving_parts(cz)) for cz in (L.soft_lo, L.soft_hi)]
        if all(results):
            blocked.append((f.size, tuple(round(v, 1) for v in f.head), f.dir, min(results, key=len)))
    assert blocked == []


def test_the_bench_screws_can_be_reached_on_the_bench(mine):
    """The DS2 Addon's screws go in with the carrier on the bench; the cell's and the lead
    clamp's with the saddle on the bench, before it slides onto the arm (the clamp's nut drops
    into the saddle's top face, which the arm then closes).

    Requirement 20 (reach, in the order it is built)."""
    bench = {"ds2_carrier": mine["ds2_carrier"], "board": mine["board"]}
    done = 0
    for f in mine["ds2_carrier"].fasteners:
        if f.bench:
            assert T._blockers(f, bench) == [], f
            done += 1
    for f in mine["cell_plate"].fasteners:
        if f.bench:
            assert T._blockers(f, {"cell_plate": mine["cell_plate"]}) == [], f
            done += 1
    (clamp,) = mine["lead_clamp"].fasteners
    assert clamp.bench and T._blockers(clamp, {k: mine[k] for k in ("cell_plate", "lead_clamp", "load_cell")}) == []
    assert done == 4


def test_the_head_goes_together_in_the_order_the_readme_gives(mine):
    """Arm bracket, then the cables, then the cable cover over them, then the cap last: each
    screw names what closes over it. The saddle's strap screw and the carrier's two are under
    the cap only.

    Requirement 20 (reach, in the order it is built)."""
    assert all(f.before == ("cable_cover",) for f in mine["arm_bracket"].fasteners)
    assert all(f.before == ("head_cap",) for f in mine["cable_cover"].fasteners)
    assert all(f.before == ("head_cap",) for f in mine["ds2_carrier"].fasteners if f.size == "M5")
    assert all(f.before == () for f in mine["head_cap"].fasteners)
    assert all(f.before == () for f in mine["lead_clamp"].fasteners)             # under the saddle: never covered


def test_the_wordmark_is_debossed_on_the_front_face(mine):
    """WORDMARK_DEEP into the front wall. The cap prints ceiling-down, so the lower side of every
    stroke is a roof in the print: it runs out to the face at 45 degrees. What is cut at the
    deboss's floor is cut again at the face, moved down by the depth.

    Requirement 34 (fasteners)."""
    cap = mine["head_cap"]
    c0 = cap.bounding_box()
    deep = top.WORDMARK_DEEP
    assert deep == pytest.approx(0.4)                                             # two layers of floor
    band = box(-20, 20, P.HEAD_Y0 - 0.1, P.HEAD_Y0 + deep - 0.05, c0.min.Z + 20, c0.min.Z + 42)
    assert 0.0 < (band & cap).volume < 0.9 * band.volume

    def cut(depth: float):
        """The strokes' section a little way inside the face, as a slab 0.04 thick."""
        slab = box(-20, 20, P.HEAD_Y0 + depth - 0.02, P.HEAD_Y0 + depth + 0.02, c0.min.Z + 18, c0.min.Z + 42)
        return slab - cap

    floor, face = cut(deep - 0.05), cut(0.05)
    assert cut(deep + 0.05).volume < 1e-4 and floor.volume > 1.0                  # no deeper than that, and there
    assert (floor - Pos(0, deep - 0.1, 0) * face).volume < 0.02 * floor.volume     # the strokes go straight in...
    down = Pos(0, -(deep - 0.1), -(deep - 0.1)) * floor
    assert (down - face).volume < 0.02 * floor.volume                            # ...and out again on the 45-degree slant
    assert face.volume > 1.05 * floor.volume                                     # so the mark is that much bolder at the face


# --- the cap is the head (requirements 29-31, 50, 65) ---------------------------------------
def test_the_caps_four_walls_drop_to_the_arms_underside_with_no_open_sides_or_notches(L, mine):
    """Requirements 30 (three masses) and 50 (no raw ends)."""
    c = L.column_h
    cap = mine["head_cap"]
    assert cap.bounding_box().min.Z == pytest.approx(c, abs=1e-6)
    x, t = P.HEAD_HALF_X, P.HEAD_WALL
    for s in (-1, 1):                          # the skirts, from just above the foot chamfer to the arm's top
        skirt = box(s * (x - t + 0.2), s * (x - 1.2), P.HEAD_Y0 + 5.0, P.HEAD_Y1 - 5.0, c + 0.2, c + P.EXT)
        assert (skirt & cap).volume == pytest.approx(skirt.volume, rel=1e-3)
    for ya, yb in ((P.HEAD_Y0 + 1.2, P.HEAD_Y0 + t - 0.2), (P.HEAD_Y1 - t + 0.2, P.HEAD_Y1 - 1.2)):
        foot = box(-15.0, 15.0, ya, yb, c + 0.2, c + 12.0)
        assert (foot & cap).volume == pytest.approx(foot.volume, rel=1e-3)


def test_the_cap_has_r4_vertical_edges_a_c1_foot_and_a_c3_top(L, mine):
    """Requirement 31: outer radii 0 / 1 / 4 / 12 only; C1 on visible edges, C3 round the head's top."""
    c = L.column_h
    cap = mine["head_cap"]
    top_z = top.head_cap_dims(c)["top"]
    x, y0, y1 = P.HEAD_HALF_X, P.HEAD_Y0, P.HEAD_Y1

    def half_x(z: float) -> float:
        return (cap & box(-100, 100, -200, 200, z, z + 0.02)).bounding_box().max.X

    assert half_x(c + P.EXT) == pytest.approx(x, abs=1e-3)
    assert half_x(c) == pytest.approx(x - P.C_EDGE + 0.02, abs=0.03)             # C1 round the foot
    assert half_x(top_z - 0.02) == pytest.approx(x - P.C_SIG + 0.02, abs=0.03)   # C3 round the top
    radii = set()
    for f in cap.faces():
        if f.geom_type == GeomType.CYLINDER and abs(f.normal_at(f.center()).Z) < 1e-6:
            r, convex, arc = T._cylinder(f)
            bb = f.bounding_box()
            if convex and arc < 179.0 and bb.size.Z > P.EXT and max(abs(bb.min.X), abs(bb.max.X)) > x - 0.01:
                radii.add(round(r, 3))
    assert radii == {P.R_M}                                                       # the four corners, nothing else
    for sx in (-1, 1):
        for yc in (y0, y1):                                                       # each corner really is rounded
            sy = 1 if yc == y0 else -1
            corner = box(sx * x, sx * (x - 1.0), yc, yc + sy * 1.0, c + 10.0, c + 20.0)
            assert (corner & cap).volume < 1e-3


def test_the_cap_is_a_cover_it_carries_nothing_and_lifts_off_with_every_plug_in(L, statics, mine, runs):
    """Requirements 29 and 65. The DS2 Addon stands on its carrier on the arm, inside the cap;
    the cap holds no board, no nut and no tie, only its own two M5; and lifted straight up it
    takes nothing with it: not the carrier, the board, a cable or the cable cover."""
    c = L.column_h
    cap = mine["head_cap"]
    assert [(f.size, f.length) for f in cap.fasteners] == [("M5", 16.0)] * 2 and all(f.nut_at is None for f in cap.fasteners)
    xi = P.HEAD_HALF_X - P.HEAD_WALL
    bb = mine["board"].bounding_box()
    assert -xi < bb.min.X and bb.max.X < xi and P.HEAD_Y0 + P.HEAD_WALL < bb.min.Y and bb.max.Y < P.HEAD_Y1 - P.HEAD_WALL
    assert c + P.EXT < bb.min.Z and bb.max.Z < top.head_cap_dims(c)["ceil"]
    under = {k: v for k, v in statics.items() if k != "head_cap"}
    screws = {f"screw{i}": HW.screw(f) for i, f in enumerate(_my_fasteners(mine)) if "head_cap" in f.before}
    assert len(screws) == 8                                      # saddle's strap, carrier 2, top plate 2, cable cover 3
    for dz in (0.0, 5.0, 20.0, P.EXT + P.HEAD_CAP_H):
        up = Pos(0, 0, dz) * cap
        assert _hits(up, under) == [] and _hits(up, screws) == [], dz
        for name, (pts, d, _) in runs.items():
            assert _cable_hits(pts, d, {"head_cap": up}) == [], (name, dz)


def test_everything_above_the_arms_underside_is_inside_the_cap(L, statics, mine):
    """The arm, the saddle's ring, the carrier and its board, the top plate's arm end and
    finger, the cable cover's walls: nothing of them reaches the cap's walls, so nothing shows
    beside it.

    Requirements 29 (DS2 Addon) and 30 (three masses)."""
    c = L.column_h
    xi = P.HEAD_HALF_X - P.HEAD_WALL
    ya, yb = P.HEAD_Y0 + P.HEAD_WALL, P.HEAD_Y1 - P.HEAD_WALL
    above = box(-200, 200, -300, 300, c + 0.05, c + 300)
    for name in ("arm", "cell_plate", "top_plate_nx", "cable_cover", "board", "ds2_carrier"):
        bb = (statics[name] & above).bounding_box()
        assert -xi < bb.min.X and bb.max.X < xi and ya < bb.min.Y and bb.max.Y < yb, name
        assert bb.max.Z < top.head_cap_dims(c)["ceil"], name
    side = [f for f in _my_fasteners(mine) if f.dir[0] != 0 and f.head[2] > c]
    assert len(side) == 5                                        # the top plate's two into the arm, the cable cover's three
    for f in side:                                               # flush in the cladding: the skirts pass them a reveal off
        assert f.countersunk and abs(f.head[0]) == pytest.approx(top.ARM_OUT) and abs(f.head[0]) <= xi - P.REVEAL + 1e-6, f
        assert "head_cap" in f.before


def test_no_screw_head_shows_from_the_front_or_the_sides_but_the_gussets_three_flush_ones(L, statics, mine):
    """Requirement 50 at the head. From each screw head's middle, look out toward the front
    (-Y) and both sides (+-X): something printed or bought is in the way. The exception, on
    purpose: the top plate's three column screws, countersunk flush in its outer (-X) face
    below the cap."""
    c = L.column_h
    occ = {k: v for k, v in statics.items() if k != "slot_covers"}
    seen = []
    for f in _my_fasteners(mine):
        back = 0.5 if f.countersunk else P.HEAD_H[f.size] / 2
        mid = tuple(h - back * d if not f.countersunk else h + back * d for h, d in zip(f.head, f.dir))
        for d in ((0, -1, 0), (1, 0, 0), (-1, 0, 0)):
            if not _hits(_ray(mid, d), occ, 0.1):
                seen.append((tuple(round(v - (c if i == 2 else 0), 1) for i, v in enumerate(f.head)), d))
    assert sorted(seen) == sorted(((-P.HALF - P.TOP_PLATE_T, 0.0, z), (-1, 0, 0)) for z in (-12.0, -30.0, -48.0))
    flush = [f for f in mine["top_plate_nx"].fasteners]
    assert len(flush) == 5 and all(f.countersunk and f.head[0] == pytest.approx(-P.HALF - P.TOP_PLATE_T) for f in flush)


# --- requirement 62 at the head: every seam a reveal, the faces beside it flush ---------------
HEAD_SEAMS = (("head_cap", "cable_cover"), ("head_cap", "encoder_cover"), ("encoder_cover", "cable_cover"),
              ("encoder_cover", "column"), ("encoder_cover", "cell_plate"),
              ("head_cap", "cell_plate"), ("head_cap", "top_plate_nx"), ("cell_plate", "top_plate_nx"), ("cell_plate", "cable_cover"),
              ("cell_plate", "idler_bracket"), ("cable_cover", "top_plate_nx"))


def _span(part, b, axis: int) -> tuple[float, float]:
    """(lowest, highest) coordinate along `axis` of what the part has inside the box b."""
    bb = (part & box(*b)).bounding_box()
    return tuple(bb.min)[axis], tuple(bb.max)[axis]


@pytest.mark.parametrize("pair", HEAD_SEAMS, ids=lambda p: f"{p[0]} | {p[1]}")
def test_every_seam_of_the_head_is_one_reveal_wide(statics, pair):
    """Measured between the solids: the cap against the cable cover, the pod, the saddle and the
    top plate; the pod against the cable cover, the column and the saddle; the saddle against
    the top plate, the cable cover's wall and the idler bracket's apron (which fills the pod's
    open side); the cable cover against the top plate, round its tab too. Nowhere do two of
    them come nearer.

    Requirements 32 (seams) and 62 (seams are designed, and measured)."""
    a, b = pair
    assert statics[a].distance_to(statics[b]) == pytest.approx(P.REVEAL, abs=SEAM)


def test_the_faces_beside_each_seam_of_the_head_are_flush(L, statics, mine):
    """Where a seam has a face on each side that runs on across it, the two are in one plane:
    the cable cover's rear face and the cap's; the pod's roof one reveal under the cap's foot,
    and the cover's top a reveal (square to it) under the rear wall's inner edge; the saddle's cheeks, the top plate and the cable
    cover's walls (the cladding the skirts stand a reveal off); the saddle's side toward the
    pod and the column's face (one reveal along the pod's rim); the +X wall's front end and
    the pod's front face; the wall's underside and the cap's foot.

    Requirement 62 (seams are designed, and measured)."""
    c = L.column_h
    cap, cov, pod, sad, plate, col = (statics[k] for k in ("head_cap", "cable_cover", "encoder_cover", "cell_plate",
                                                           "top_plate_nx", "column"))
    box_of = lambda p: p.bounding_box()  # noqa: E731
    assert box_of(cov).max.Y == pytest.approx(box_of(cap).max.Y, abs=FLUSH)                    # rear faces
    ledge = _span(cov, (-10, 10, P.HEAD_Y1 - P.HEAD_WALL, P.HEAD_Y1, c - 5, c + 5), 2)[1]
    assert ledge == pytest.approx(c - P.REVEAL * math.sqrt(2), abs=FLUSH)                        # a reveal off the edge, on the 45-degree fall
    assert drive.encoder_cover_box(c - P.REVEAL)[5] == pytest.approx(c - P.REVEAL, abs=FLUSH)   # the pod's roof (its corner duct stands beside the cap)
    assert box_of(cap).min.Z == pytest.approx(c, abs=FLUSH)
    # the cladding: one plane each side of the arm
    assert box_of(sad).max.X == pytest.approx(top.ARM_OUT, abs=FLUSH) and box_of(sad).min.X == pytest.approx(-top.ARM_OUT, abs=FLUSH)
    assert box_of(plate).min.X == pytest.approx(-top.ARM_OUT, abs=FLUSH)
    _, x1, _, z0, z1 = top.enc_entry(c)                                         # bar the bulge round the cord's rebate
    plain = cov - box(top.ARM_OUT - 0.5, 100, -100, 200, z0 - 10.0, z1 + 2 * (x1 + P.WALL_SHELL - top.ARM_OUT) + P.WALL_SHELL)
    assert (box_of(plain).min.X, box_of(plain).max.X) == pytest.approx((-top.ARM_OUT, top.ARM_OUT), abs=FLUSH)
    # the saddle's rib beside the pod's roof: the column's +X face carried forward, between the idler bracket's
    # apron under it and the cable cover's wall over it
    rib = (0, 100, box_of(pod).min.Y + 2.0, P.FRONT - 2.0, drive.pod_apron_top() + P.REVEAL + 0.05, c - P.REVEAL - 0.05)
    side = _span(sad, rib, 0)[1]
    assert side == pytest.approx(box_of(col).max.X, abs=FLUSH) == pytest.approx(box_of(pod).min.X - P.REVEAL, abs=FLUSH)
    assert _span(sad, (0, 100, box_of(pod).min.Y + 2.0, P.FRONT - 2.0, L.cell_z0 + 1.0, drive.pod_apron_top()), 0)[1] \
        == pytest.approx(box_of(statics["idler_bracket"] & box(P.HALF - 0.5, 100, -200, P.FRONT, c - 15, c)).min.X - P.REVEAL, abs=FLUSH)
    # the cable cover's +X wall over the pod: its front end in the pod's front plane, its underside in the cap's foot plane
    over = (top.ARM_IN, 100, -200, P.HALF, c - 5, c + 100)
    assert _span(cov, over, 1)[0] == pytest.approx(box_of(pod).min.Y, abs=FLUSH)
    assert _span(cov, over, 2)[0] == pytest.approx(box_of(cap).min.Z, abs=FLUSH)


def test_the_caps_underside_is_closed_but_for_a_reveal_all_round(L, statics, mine):
    """Requirement 62 (no open slot under the cap). Just above the cap's foot, a REVEAL inside
    each wall, stands a part: the saddle's front wall; its cheeks, then the top plate (-X) and
    the saddle's skin and the cable cover's wall (+X) along both skirts; the cable cover's
    walls and its top at the rear. Between them and the cap nothing but the reveal."""
    c = L.column_h
    inside = {k: v for k, v in statics.items() if k != "head_cap"}
    xi = P.HEAD_HALF_X - P.HEAD_WALL
    ya, yb = P.HEAD_Y0 + P.HEAD_WALL, P.HEAD_Y1 - P.HEAD_WALL
    z = (c + 1.5, c + 2.5)                                        # above the foot's chamfer
    g = P.REVEAL
    skin_end = top.lead_way(L.cell_z0)["y_skin"]
    e = P.C_FOOT + 0.4                                            # in from each part's end: past its bed chamfer or corner radius
    along = {-1: {"cell_plate": (ya + g + e, P.CELL_PLATE_CHEEK_Y1 - e), "top_plate_nx": (P.CELL_PLATE_CHEEK_Y1 + g + e, P.HALF - e),
                  "cable_cover": (P.COVER_Y0 + e, yb - g - e)},
             +1: {"cell_plate": (ya + g + e, skin_end - e), "cable_cover": (skin_end + g + e, yb - g - e)}}
    for s, parts_ in along.items():
        covered = 0.0
        for name, (y0, y1) in parts_.items():
            x0, x1 = sorted((s * (xi - g - 0.5), s * (xi - g - 0.02)))
            assert _fill(statics[name], (x0, x1, y0, y1, *z)) == pytest.approx(1.0, abs=1e-3), (s, name)   # the part, a reveal inside the skirt
            x0, x1 = sorted((s * (xi - g + 0.02), s * (xi - 0.02)))
            assert _hits(box(x0, x1, y0, y1, *z), inside) == [], (s, name)                               # ...and the reveal, empty
            covered += y1 - y0
        assert covered == pytest.approx((yb - ya) - (len(parts_) + 1) * g - 2 * e * len(parts_))   # all the skirt's length but the reveals
    front = (-top.ARM_OUT + 1.0, top.ARM_OUT - 1.0)
    assert _fill(mine["cell_plate"], (*front, ya + g + 0.02 + P.C_FOOT, ya + g + P.SADDLE_END_WALL[0] - 0.02, *z)) == pytest.approx(1.0, abs=1e-3)
    assert _hits(box(*front, ya + 0.02, ya + g - 0.02, *z), inside) == []
    # the rear: the gap the force cable drops through is closed from below by the cable cover, whose top falls back
    # under the rear wall from skirt to skirt, a reveal (square to it) under the wall's inner edge
    across = (-top.ARM_OUT + 1.0, top.ARM_OUT - 1.0)
    fall = lambda y: c - g * math.sqrt(2) - (y - yb)  # noqa: E731  z of the cover's top behind the wall's inner face
    for y in (yb + 0.5, yb + 1.5, P.HEAD_Y1 - 0.5):
        assert _fill(mine["cable_cover"], (*across, y - 0.1, y + 0.1, fall(y) - 1.5, fall(y) - 0.2)) == pytest.approx(1.0, abs=1e-3), y
        assert _hits(box(*across, y - 0.1, y + 0.1, fall(y) + 0.2, c - 0.02), inside) == [], y
    assert mine["cable_cover"].distance_to(statics["head_cap"]) == pytest.approx(g, abs=1e-3)
    assert xi - top.ARM_OUT == pytest.approx(g) and top.saddle_front() - ya == pytest.approx(g)   # skirts and front wall, a reveal off them


# --- requirement 50 from a chair: no bare arm, bracket, board or nut shows under the cap ------
BARE_AT_THE_HEAD = ("arm", "arm_bracket", "board", "hw_tnuts", "hw_nuts")


@pytest.fixture(scope="module")
def head_scene(L, statics, mine):
    """Meshes for render.seen of everything that stands at the head (the column's top 150 mm):
    the parts, the head's own screws, T-nuts and nuts, and the board as its box (it shows as a
    box if it shows at all)."""
    c = L.column_h
    near = {k: v for k, v in statics.items() if _bb(v).max.Z > c - 150.0}
    hw = {f"hw_{k}": v for k, v in HW.parts_for(_my_fasteners(mine)).items()}
    bb = _bb(statics["board"])
    near["board"] = box(bb.min.X, bb.max.X, bb.min.Y, bb.max.Y, bb.min.Z, bb.max.Z)
    return {k: render.mesh(v, tol=0.15) for k, v in (near | hw).items()}


def _seated(turn: float) -> tuple[float, float, float]:
    """Where a seated eye is, `turn` degrees round the column from straight in front of it."""
    a = math.radians(turn)
    return render.SEATED_OUT * math.sin(a), -render.SEATED_OUT * math.cos(a), P.BENCH_Z + render.SEATED_UP


def _looked_up_at(scene: dict, eye, aim) -> dict:
    """What render.seen makes of the scene looking square to the line from `aim` to `eye`: from
    the eye's direction, at the elevation that line has (negative here: the eye is below)."""
    out = Vector(*eye) - Vector(*aim)
    rise = math.degrees(math.atan2(out.Z, math.hypot(out.X, out.Y)))
    return render.seen(scene, (out.X, out.Y, 0.0), rise)


def test_from_three_seated_eyes_no_bare_arm_bracket_board_or_nut_shows_under_the_cap(L, head_scene):
    """Requirement 50, from where its owner sits: an eye 450 mm above the desk and 700 mm in
    front of the column looks UP into the head, straight ahead and from 30 degrees to either
    side. The saddle's front wall, the cladding on the arm's sides and the reveals round the
    cap's foot leave nothing bare to see: not the arm's cut end or its sides, not the corner
    bracket, the board, a T-nut or a nut. The eye is near, so it looks up more steeply at the
    head's front than at its rear: each eye is tried along its line to the front edge, the
    middle and the rear edge of the cap's foot."""
    c = L.column_h
    aims = {"front": P.HEAD_Y0, "middle": (P.HEAD_Y0 + P.HEAD_Y1) / 2, "rear": P.HEAD_Y1}
    assert set(BARE_AT_THE_HEAD) <= set(head_scene) and P.BENCH_Z + render.SEATED_UP < c - 300.0
    shows, rises = {}, []
    for name, turn in SEATED.items():
        eye = _seated(turn)
        for at, y in aims.items():
            seen = _looked_up_at(head_scene, eye, (0.0, y, c))
            bare = {n: round(seen[n][0], 1) for n in BARE_AT_THE_HEAD if n in seen and seen[n][0] > T.SHOWS_MM2}
            if bare:
                shows[name, at] = bare
            # the eye really is looking up into the head: the cap and the saddle's underside fill the picture
            assert seen["head_cap"][0] > 3000.0 and seen["cell_plate"][0] > 500.0 and "load_cell" in seen, (name, at)
            rises.append(math.degrees(math.atan2(c - eye[2], math.hypot(eye[0], eye[1] - y))))
    assert shows == {}
    assert 25.0 < min(rises) < max(rises) < 36.0 and max(rises) - min(rises) > 5.0


def test_the_seated_eye_does_see_the_arms_end_once_the_saddle_is_taken_away(L, head_scene):
    """The check above can fail: without the saddle the arm's cut end and underside show.

    Requirement 50 (no raw ends)."""
    c = L.column_h
    aim = (0.0, (P.HEAD_Y0 + P.HEAD_Y1) / 2, c)
    bare = {k: v for k, v in head_scene.items() if k != "cell_plate"}
    seen = _looked_up_at(bare, _seated(0.0), aim)
    assert seen["arm"][0] > 100.0


# --- screw lengths -------------------------------------------------------------------------
def test_every_m5_in_the_head_is_an_m5_x_16(mine):
    """Requirements 19 (no inserts, no tapping) and 71 (bought from McMaster-Carr or Digi-Key)."""
    m5 = [f for f in _my_fasteners(mine) if f.size == "M5"]
    assert len(m5) == 18                             # saddle 2 + 2, bracket 2, top plate 5, cover 3, carrier 2, cap 2
    assert {f.length for f in m5} == {P.HEAD_SCREW_L} == {16.0}
    assert sum(f.countersunk for f in m5) == 10                  # the cell's two, the top plate's five, the cable cover's three
    assert [f for f in m5 if f.button_flange] == mine["arm_bracket"].fasteners      # the bracket's two only
    for head_to_face in (P.HEAD_CAP_SCREW_HF, P.TOP_PLATE_T, P.CELL_PLATE_STRAP[1], P.DS2_SPINE[2], P.BRACKET_T):
        assert HW.tnut_length(head_to_face) == 16.0             # each is the shortest stock length that engages
        # ...and keeps the T-nut's whole thread at the deepest lip the photo measured (4.75), not only at the model's 4.6
        assert 16.0 - head_to_face - (4.75 + 0.3) >= P.TNUT_ENGAGE["M5"] - 1e-9, head_to_face
    # the cap's tubes stand on the arm's top either side of the slot mouth, on the flat
    assert top.MOUTH + 2.5 <= P.HEAD_TUBE_D / 2 <= P.FLAT_HALF


def test_the_arm_bracket_is_the_plinths_extruded_l_on_two_flanged_button_heads(L, mine):
    """Requirement 71: the arm's bracket is 80/20 40-4302 (sourcing.py's corner_bracket), the
    plinth's corner bracket: a plain L, 40 legs, 36 wide, 6.0 thick, an 8.3 hole 20 from the
    heel in each leg, no gussets. Each leg takes an ISO 7380-2 M5 x 16 whose flange spans the
    hole, and whose tip stays inside the 10.5 mm of slot seen open in the photo."""
    c = L.column_h
    br = mine["arm_bracket"]
    leg, w, t, hole = P.BRACKET_LEG, P.BRACKET_W, P.BRACKET_T, P.BRACKET_HOLE
    assert (leg, w, t, hole, P.BRACKET_HOLE_D) == (40.0, 36.0, 6.0, 20.0, 8.3)
    solid = box(-w / 2, w / 2, P.HALF, P.HALF + t, c - leg, c) + box(-w / 2, w / 2, P.HALF, P.HALF + leg, c - t, c)
    holes = [Pos(0.0, P.HALF + t / 2, c - hole) * Rot(90, 0, 0) * Cylinder(P.BRACKET_HOLE_D / 2, t),
             Pos(0.0, P.HALF + hole, c - t / 2) * Cylinder(P.BRACKET_HOLE_D / 2, t)]
    assert br.volume == pytest.approx((solid - holes[0] - holes[1]).volume, rel=1e-6)          # no gussets, nothing else
    assert all((h & br).volume < 1e-6 for h in holes)
    fs = br.fasteners
    assert len(fs) == 2
    for f in fs:
        assert f.button_flange and f.size == "M5" and f.length == HW.tnut_length(P.BRACKET_T) == 16.0
        assert P.FLANGE_HEAD["M5"][0] >= P.BRACKET_HOLE_D + 2.5                 # the flange bears round the hole, no washer
        assert HW.record_id(f) == "m5x16_button_flange"
        engaged, past = T._engagement(f)
        assert engaged >= P.TNUT_ENGAGE["M5"] and past == pytest.approx(10.0) and past <= SLOT_SEEN_OPEN


def test_the_cells_countersunk_screws_end_inside_its_body_with_10_mm_of_thread(L, mine):
    """Requirement 47 (nothing loosens)."""
    cz0, cz1 = L.cell_z0, L.cell_z0 + P.CELL_W
    csk = [f for f in mine["cell_plate"].fasteners if f.countersunk]
    assert len(csk) == 2
    for f in csk:
        tip = f.head[2] - f.length
        assert cz0 + 1.0 < tip < cz1, f                            # never out of the cell's bottom
        assert cz1 - tip >= 8.0, f                                 # 1.6 d of thread in the (through-threaded) cell


# --- the cable cover -----------------------------------------------------------------------
def test_the_cable_cover_hides_the_arm_bracket_and_goes_on_after_its_screws(L, statics):
    """Requirements 20 (reach, in the order it is built) and 50 (no raw ends)."""
    c = L.column_h
    cov, br = statics["cable_cover"], statics["arm_bracket"]
    (yr, zr), (yv, zv) = top.bracket_corners(c)
    w = P.BRACKET_W / 2
    for q, d in [((w, (yr + yv) / 2, c - 10.0), (1, 0, 0)), ((-w, (yr + yv) / 2, c - 10.0), (-1, 0, 0)),
                 ((0.0, yr, zr + 1.0), (0, 1, 0)), ((0.0, (yr + yv) / 2, (zr + zv) / 2), (0, 1, 0)),
                 ((0.0, yv + 1.0, zv), (0, 0, -1))]:
        assert (_ray(q, d) & cov).volume > 0.1, (q, d)
    for f in br.fasteners:
        assert f.before == ("cable_cover",)
        assert T._blockers(replace(f, before=()), {"cable_cover": cov}) == ["cable_cover"]


def test_the_cable_covers_key_keeps_the_house_fit_in_the_narrowest_mouth_measured(L, statics, runs):
    """The key is SLOT_OPEN - 2 FIT wide (7.6): 0.2 a side in the 8.0 mm end of the measured
    band. It stands in the mouth inside the tail where neither cable is, between the largest
    cord crossing the back face under it and the force cable at its largest coming down the
    slope into the mouth over it, and stays off the T-nuts' level.

    Requirement 35 (bought parts)."""
    c = L.column_h
    cov = statics["cable_cover"]
    kw, kd, kh = P.COVER_KEY
    assert kw == pytest.approx(P.SLOT_OPEN - 2 * P.FIT) == pytest.approx(7.6)
    assert (T.SLOT_OPEN_MEASURED[0] - kw) / 2 >= 0.2 - 1e-9
    mouth = box(-P.SLOT_OPEN / 2, P.SLOT_OPEN / 2, P.HALF - P.SLOT_LIP, P.HALF - 0.05, c - 200.0, c)
    key = cov & mouth
    assert len(key.solids()) == 1
    kb = key.bounding_box()
    assert (kb.max.X - kb.min.X) == pytest.approx(kw, abs=1e-3) and kb.min.X == pytest.approx(-kw / 2, abs=1e-3)
    assert kb.min.Y == pytest.approx(P.HALF - kd) and kd < P.SLOT_LIP - 0.5
    z0, z1, _ = top.cover_key(c)
    assert kb.min.Z == pytest.approx(z0) and z1 - z0 >= kh
    tl = top.cover_tail(c)
    assert tl["foot"] < z0 < tl["top"]                                          # inside the tail
    for name, size in (("encoder", P.ENC_LEAD_D_MAX), ("force", P.SIGNAL_CABLE_D_MAX)):
        pts = runs[name][0]
        assert _cable_hits(pts, size + 2 * 0.25, {"cable_cover": key}) == [], name     # CABLE_AIR, less a sliver for the
                                                                                      # polyline the bends are drawn as


def test_the_cover_is_notched_round_the_top_plates_tab_and_slides_on_from_behind(L, statics):
    """The tab on the column's back face passes through the cover's -X wall: the notch clears
    it by a reveal all round, and the cover still slides on from behind over the tab's
    pillar and the tie saddle on it (the notch is open to the front).

    Requirement 20 (reach, in the order it is built)."""
    cov, plate = statics["cable_cover"], statics["top_plate_nx"]
    assert (cov & plate).volume < 1e-3
    for d in ((0.0, 0.0, 0.4), (0.0, 0.0, -0.4), (0.0, -0.4, 0.0)):
        assert ((Pos(*d) * cov) & plate).volume < 1e-3, d
    for dy in (2.0, 5.0, 10.0, 20.0, 40.0):                          # coming on from behind: nothing in the way
        assert ((Pos(0, dy, 0) * cov) & plate).volume < 1e-3
        assert ((Pos(0, dy, 0) * cov) & statics["arm_bracket"]).volume < 1e-3


def test_the_cable_covers_wedge_stands_one_reveal_behind_the_pod_and_tucks_under_the_cap(L, statics):
    """From the side the cover is one clean wedge between the cap and the encoder pod: its +X
    wall's front edge is straight, a REVEAL behind the pod's rear face from the wall's foot to
    the cap; its outer face is flat but for one small bulge, a shell round the cord's rebate
    and no more; the pod's rear face runs on past the wall; its rear face is the cap's; and its
    top falls back at 45 degrees under the cap's rear wall, a reveal under the wall's inner edge.

    Requirement 62 (seams are designed, and measured)."""
    c = L.column_h
    cov, pod, cap = statics["cable_cover"], statics["encoder_cover"], statics["head_cap"]
    pb, cb = pod.bounding_box(), cov.bounding_box()
    wall = cov & box(top.ARM_IN, 100, -100, 200, c - 200, c - 0.05)             # the +X wall, below the arm's underside
    wb = wall.bounding_box()
    rear = drive.encoder_cover_box(c - P.REVEAL)[3]                             # the pod's rear face (its lip stands proud of it)
    assert rear == pytest.approx(drive.COVER_REAR_Y) and wb.min.Y == pytest.approx(rear + P.REVEAL)
    # flat at ARM_OUT but for the bulge round the cord's rebate (enc_entry), a shell outside it, over its height only
    _, x1, _, z0, z1 = top.enc_entry(c)
    w = P.WALL_SHELL
    xb = x1 + w
    # its lower face leaves the tail's side at the knee of the tail's funnel (so no strip of the tail's side shows
    # under it), which is a shell under the rebate's ramp and a hair more
    t = math.radians(top.ENC_CROSS_DEG)
    cw = P.COVER_WALL
    knee = top.cover_tail(c)["neck"] - cw * math.cos(t) + cw * (1 - math.sin(t)) * math.tan(t) + (top.ARM_IN - P.COVER_TAIL[0]) * math.tan(t)
    low = knee - (top.ARM_IN + cw)                                              # the face is z = low + x
    shell = z0 - top.ARM_IN - w * math.sqrt(2)
    assert shell - 0.5 < low <= shell
    assert cov.is_inside(Vector(top.ARM_IN + cw + 0.3, wb.min.Y + 2.0, knee + 0.3 + 0.2)) and not cov.is_inside(Vector(top.ARM_IN + cw + 0.3, wb.min.Y + 2.0, knee + 0.3 - 0.2))
    band = (low + top.ARM_OUT, z1 + w + xb - top.ARM_OUT)
    assert wb.max.X == pytest.approx(xb) and band[1] - band[0] < 45.0 and xb - top.ARM_OUT < 4.0
    plain = (wall - box(top.ARM_OUT - 0.5, 100, -100, 200, *band)).bounding_box()
    assert plain.max.X == pytest.approx(top.ARM_OUT) and pb.max.X > xb + 50.0 and pb.min.X <= wb.min.X + 1.0
    foot = c + wb.min.Y - top.cover_slopes(c)[1]                     # where the wall's front edge meets its slope
    roof = drive.encoder_cover_box(c - P.REVEAL)[5]                             # the pod's roof (its corner duct stands beside the cap)
    for z in (foot + 1.0, (z0 + z1) / 2, c - 40.0, c - 20.0, roof - 0.5, c - 0.3):
        s = (wall & box(0, 100, -100, 200, z, z + 0.2)).bounding_box()
        ramp = xb - top.ARM_OUT                                                 # the bulge's 45-degree ends
        out = xb if band[0] + ramp + 0.5 < z < band[1] - ramp - 0.5 else top.ARM_OUT if not band[0] - 0.5 < z < band[1] + 0.5 \
            else s.max.X
        assert s.min.Y == pytest.approx(wb.min.Y, abs=1e-3) and s.max.X == pytest.approx(out, abs=0.1), z
    assert pb.min.Z < foot and 0.7 <= c - roof <= P.REVEAL + 1e-6        # the pod spans the wedge's height, a reveal under the cap
    assert cb.max.Y == pytest.approx(cap.bounding_box().max.Y) == pytest.approx(P.HEAD_Y1)
    y_wall = P.HEAD_Y1 - P.HEAD_WALL                                            # the rear wall's inner face
    for back in (0.0, 1.0, P.HEAD_WALL - 0.02):                                 # its top, under the cap's rear wall: 45 degrees
        under_wall = cov & box(-100, 100, y_wall + back, 200, c - 200, c + 100)
        assert c - under_wall.bounding_box().max.Z == pytest.approx(P.REVEAL * math.sqrt(2) + back), back
    assert (cov & pod).volume < 1e-3 and (cov & cap).volume < 1e-3
    # nothing of the cover stands in either reveal beside the column: past the column's side faces it starts
    # where its side walls do (above the arm's underside the +X wall runs on forward, over the pod)
    for s, y_wall in ((1, wb.min.Y), (-1, P.COVER_Y0)):
        x0, x1 = sorted((s * (P.HALF + 0.02), s * 100.0))
        assert (cov & box(x0, x1, -100, y_wall - 0.02, c - 200, c - 0.02)).volume < 1e-3, s


# --- wiring at the head (requirements 24, 63-68) --------------------------------------------
def test_the_cable_covers_top_grows_from_a_web_that_stands_on_the_bed(L, statics, prints, runs):
    """Printed -Z up, the plate that closes the cover under the cap's rear wall would start in
    mid-air between the two side walls. A web a wall thick stands on the bed between them, in
    the cap's end gap behind the force cable, and the plate grows from it at 45 degrees. The
    cable has a lane down through the web, open to the bed; under the cap's foot plane the skin
    left behind the cable bridges the lane, a bridge held at both ends.

    Requirement 17 (no supports)."""
    c = L.column_h
    cov = statics["cable_cover"]
    w, g = P.COVER_WALL, P.REVEAL
    yt, zt = P.HEAD_Y1 - P.HEAD_WALL - g, c + P.COVER_TOP
    crest = c - g * (math.sqrt(2) - 1)                                           # where the fall under the cap's wall starts
    x0, x1 = top.web_lane(c)
    skin = top.web_skin(c)
    assert skin >= 2 * LINE and x1 - x0 <= 25.0 and -top.ARM_IN < x0 - 2 * w and x1 + 2 * w < top.ARM_IN
    for xa, xb in ((-top.ARM_IN, x0), (x1, top.ARM_IN)):                         # the web's two halves, from the bed to the plate
        assert _fill(cov, (xa + 0.05, xb - 0.05, yt - w + 0.02, yt - 0.02, crest - 0.5, zt - P.C_FOOT - 0.05)) == pytest.approx(1.0, abs=1e-3)
        assert _fill(cov, (xa + 1.0, xb - 1.0, yt - w + P.C_FOOT + 0.05, yt - P.C_FOOT - 0.05, zt - FIRST_LAYER, zt)) == pytest.approx(1.0, abs=1e-3)
    assert (cov & box(x0 + 0.02, x1 - 0.02, yt - w - 1.0, yt + 0.5, crest + 0.02, zt + 1.0)).volume < 1e-3     # the lane, open to the bed
    assert _fill(cov, (x0 + 0.05, x1 - 0.05, yt - skin + 0.02, yt - 0.02, crest - 1.0, crest - 0.02)) == pytest.approx(1.0, abs=1e-3)   # the skin
    assert (cov & box(x0 + 0.02, x1 - 0.02, yt - w - 1.0, yt - skin - 0.02, crest - 1.0, crest)).volume < 1e-3  # ...and only the skin
    pts = runs["force"][0]
    assert _cable_hits(pts, P.SIGNAL_CABLE_D_MAX + 2 * 0.25, {"cable_cover": cov}) == []       # CABLE_AIR, less a sliver for the polyline
    for piece in (cov & box(-100, 100, -100, 200, crest + 0.1, zt + 1.0)).solids():           # everything above the plate stands on the bed
        assert piece.bounding_box().max.Z == pytest.approx(zt)
    # on the bed: the bed chamfer is cut (it is left off if a face is too thin to take it)
    bed = A.on_bed("cable_cover", prints["cable_cover"])
    assert (bed & box(-200, 200, -200, 200, 0.0, 0.02)).volume / 0.02 < (bed & box(-200, 200, -200, 200, P.C_FOOT, P.C_FOOT + 0.02)).volume / 0.02 - 50.0
    # the tail's +X funnel wall comes inside the column's side-face line (a reveal in) below cover_tail's 'blind'. In
    # front of the cover wall's front face it starts there from that face and grows forward to the column at 45 degrees
    tl = top.cover_tail(c)
    inside, yfp = P.HALF - g, top.cover_front_px()
    # ...and only from where the wall is EDGE_FLAT inside that line, so what grows forward is never a feather
    z_in = top.funnel_z(tl, inside - top.EDGE_FLAT)
    assert top.EDGE_FLAT == 0.8 and z_in < tl["blind"] == pytest.approx(top.funnel_z(tl, inside))
    for back in (0.1, 0.3, yfp - P.HALF - 0.1):                                   # mm in front of the wall's front face
        y = yfp - back
        assert not cov.is_inside(Vector(inside - 0.05, y, z_in - back + 0.08)), back
        assert cov.is_inside(Vector(inside - 0.3, y, z_in - back - 0.6)), back
        for x in (inside - 0.05, inside - top.EDGE_FLAT + 0.05):                  # its first layer: EDGE_FLAT wide
            assert cov.is_inside(Vector(x, y, z_in - back - 0.15)), (back, x)


def test_each_cable_keeps_its_least_bend(L, runs):
    """Requirement 66: 10 x its diameter for the two shielded signal cables; for the cell's four
    leads 6 x one lead plus half the bundle where they are held at both ends, the turn up
    between the clamp and the carrier's tie, and 6 x a lead (twice what a formed end needs) at
    the corners of their two formed ends. The fixture rounds every corner of each route at
    its radius and fails if a leg is too short for it; here the rounded lines are measured."""
    assert top.SIG_R >= 10 * top.SIG_D and P.CELL_LEAD[1] >= 6 * 1.0
    # the encoder's cord is static (fixed to the frame, it never flexes in use): 4 x its largest, at nominal and largest
    assert top.ENC_R == P.ENC_LEAD_BEND == 4 * P.ENC_LEAD_D_MAX == 28.0 and top.ENC_D == P.ENC_LEAD_D_MAX
    assert top.ENC_R >= 4 * P.ENC_LEAD_D_MAX >= 4 * P.ENC_LEAD_D
    import harness as H
    assert P.CELL_LEAD_D_MAX == pytest.approx(H.largest(P.CELL_LEAD[0])) == 4.0                 # the largest bundle the harness lays
    assert P.CELL_LEAD_BEND == pytest.approx(6 * 1.0 + P.CELL_LEAD_D_MAX / 2) and P.CELL_LEAD_BEND == pytest.approx(8.0)
    assert top.cell_lead_bends() == (P.CELL_LEAD[1], P.CELL_LEAD_BEND, P.CELL_LEAD[1], P.CELL_LEAD[1])
    w = top.lead_way(L.cell_z0)
    turn = [p for p in runs["cell"][0] if p[0] > top.lead_turn_x(L.cell_z0) - 0.5 and p[2] < w["z_riser"] + 0.5]
    assert len(turn) >= 15 and turn[0][2] == pytest.approx(w["z"]) and turn[-1][0] == pytest.approx(w["xs"])
    assert _tightest(turn) >= P.CELL_LEAD_BEND - 0.05                           # the turn up, on its own: at the group's bend
    assert w["z_riser"] == pytest.approx(w["z"] + P.CELL_LEAD_BEND)
    assert w["xs"] - top.lead_turn_x(L.cell_z0) == pytest.approx(P.CELL_LEAD_BEND)
    for name, (pts, d, bend) in runs.items():
        assert _tightest(pts) >= bend - 0.05, name


def test_no_cable_cuts_into_anything_or_into_another_cable(statics, runs):
    """Requirement 63: each run is a path of the cable's real diameter, tested like a part."""
    for name, (pts, d, _) in runs.items():
        assert _cable_hits(pts, d, statics) == [], name
    names = list(runs)
    for i, a in enumerate(names):
        for b in names[i + 1:]:
            other = {f"{b}{k}": piece for k, piece in enumerate(_pieces(runs[b][0], runs[b][1]))}
            assert _cable_hits(runs[a][0], runs[a][1], other) == [], (a, b)


@pytest.mark.parametrize("size", ["nominal", "largest"])
def test_both_cables_into_the_back_slot_clear_everything_at_either_size(statics, runs, size):
    """Requirement 63 and the device-cable rule: the encoder's cord at its nominal and at the
    largest diameter any source ships, and the force cable at 78106's nominal and its maximum
    (the substitute rule's bound), each on its one centre line, cut into no part and not into
    each other. The force cable lies on the top plate's tie saddle."""
    enc_d = {"nominal": P.ENC_LEAD_D, "largest": P.ENC_LEAD_D_MAX}[size]
    sig_d = {"nominal": P.SIGNAL_CABLE_D, "largest": P.SIGNAL_CABLE_D_MAX}[size]
    assert P.ENC_LEAD_D_MAX >= max(1.3 * P.ENC_LEAD_D, P.ENC_LEAD_D + 1.5)          # the margin the rule asks
    enc, force = runs["encoder"][0], runs["force"][0]
    assert _cable_hits(enc, enc_d, statics) == []
    assert set(_cable_hits(force, sig_d, statics)) <= {"top_plate_nx"}
    other = {f"force{k}": piece for k, piece in enumerate(_pieces(force, sig_d))}
    assert _cable_hits(enc, enc_d, other) == []


def test_no_cable_shows_from_the_front_or_the_sides(L, statics, runs):
    """Requirement 24. From points along each cable, a look toward the front and toward either
    side meets a part. (Where the encoder cable crosses the reveal between the pod and the
    cable cover, the lip on the pod's rear wall stands over it.)"""
    c = L.column_h
    occ = {k: v for k, v in statics.items() if k != "slot_covers"}
    for name, (pts, d, _) in runs.items():
        assert _seen(_every(pts, 4.0), [(0, -1, 0), (1, 0, 0), (-1, 0, 0)], occ, c) == [], name
    # the force cable and the cell's leads are hidden from behind as well; the encoder cable from its wrap on
    assert _seen(_every(runs["force"][0], 4.0), [(0, 1, 0)], occ | {"slot_covers": statics["slot_covers"]}, c) == []
    assert _seen(_every(runs["cell"][0], 4.0), [(0, 1, 0)], occ, c) == []


@pytest.fixture(scope="module")
def cable_scene(L, statics, runs):
    """Meshes for render.seen of everything that stands at the head (the column's top 250 mm)
    and of the head's three cables, each as one mesh of its real diameter."""
    c = L.column_h
    scene = {k: render.mesh(v, tol=0.1) for k, v in statics.items() if _bb(v).max.Z > c - 250.0}
    for name, (pts, d, _) in runs.items():
        scene[f"cable {name}"] = reduce(lambda a, b: a.merge(b), (render.mesh(piece, tol=0.05) for piece in _pieces(pts, d)))
    return scene


def _cables_seen(scene: dict, eye) -> dict:
    """Cable -> (mm2, window) of each of the scene's cables that shows from `eye`, by test_fit's
    measure: more than SHOWS_MM2 of it, in a window HAIRLINE wide or more."""
    return {n: (round(mm2, 2), w) for n, (mm2, w) in render.seen(scene, eye).items()
            if n.startswith("cable ") and mm2 > T.SHOWS_MM2 and min(w[1] - w[0], w[3] - w[2]) >= T.HAIRLINE}


@pytest.mark.parametrize("view", list(T.VIEWS))
def test_no_cable_of_the_head_shows_square_on_from_the_front_or_either_side(cable_scene, view):
    """Requirement 24 as the machine's view test measures it: the picture render.seen takes
    square-on, with the cables in the scene as solids. From the front the cell's leads lie
    behind the channel's wall (all but a hairline of them, deep in the clearance beside the
    cell's potting). From -X the reveal between the top plate and the cable cover ends on the
    cover's blind and the tab's pillar. From +X the reveal between the pod and the cable cover
    is the one the encoder cable crosses: the lip on the pod's rear wall stands over it down
    to where the cover's tail closes it (cover_tail's 'blind')."""
    assert _cables_seen(cable_scene, T.VIEWS[view]) == {}


def test_the_pods_lip_stands_over_the_reveal_as_far_down_as_the_encoder_cable_is_in_line_with_it(L):
    """The encoder cable passes from the pod into the cable cover across the reveal between them,
    and behind the column's rear edge it stays in line with that reveal down to the height at
    which the cover's tail closes it (cover_tail's 'blind'). The lip on the pod's rear wall,
    outside the cover's wall, has to stand over the reveal from above the cable's way through
    the pod's wall down past that height.

    Requirement 24 (cables)."""
    c = L.column_h
    x0, _, y0, y1, z0, z1 = drive.pod_lip()
    at = top.enc_lead_corners(c)
    assert x0 > top.ARM_OUT + 1.0                                                 # beside the cover's wall, clear of it
    assert y0 == pytest.approx(drive.COVER_REAR_Y) and y1 >= top.cover_front_px() + 0.4      # across the whole reveal
    assert z1 >= at["turn"][2] + top.ENC_D
    assert z0 <= top.cover_tail(c)["blind"]


def test_the_view_check_does_see_the_cables_once_the_cable_cover_is_taken_away(cable_scene):
    """The check above can fail: without the cover both signal cables show from either side.

    Requirement 24 (cables)."""
    bare = {k: v for k, v in cable_scene.items() if k != "cable_cover"}
    for view in ("+X side", "-X side"):
        assert {"cable force", "cable encoder"} <= set(_cables_seen(bare, T.VIEWS[view])), view


def test_a_look_through_the_reveal_beside_the_top_plate_ends_on_the_covers_blind_or_the_tabs_pillar(L, statics):
    """The reveal between the top plate's rear edge and the cable cover's -X wall lies in the
    plane of the column's back face, which both signal cables cross inside the cover. Behind
    it the tail's -X wall is carried on up as a blind, a reveal inside the column's side face,
    to a reveal under the tab's pillar; above that the pillar, the tab and the arm bracket's
    leg stand in it: beside the bracket the tab's crown laps the bracket's foot (tab_crown),
    so no look passes between the two. So a look through it, at any height, ends on a printed
    or a black part before it reaches a cable.

    Requirements 24 (cables) and 62 (seams are designed, and measured)."""
    c = L.column_h
    cov, plate, bracket = statics["cable_cover"], statics["top_plate_nx"], statics["arm_bracket"]
    inside = P.HALF - P.REVEAL                                    # the blind's outer face: a reveal inside the column's
    tl = top.cover_tail(c)
    x_p, z_p = frame.pillar_foot(c)
    assert (x_p, z_p) == pytest.approx((frame.tab_inside(), top.tab_top(c) - P.COLUMN_STOP[1]))
    # the blind's top is one plane: the floor of the wall's notch round the tab (a reveal under the tab's sloping
    # underside), carried on inward. It rises at 45 degrees with y and falls at 45 degrees with x, as the pillar's
    # underside over it does, so every layer of it grows from the wall
    x_t, y_t, z_t = top.blind_top(c)
    assert (x_t, y_t) == pytest.approx((-top.ARM_IN, P.HALF)) and z_t == pytest.approx(z_p - P.REVEAL * math.sqrt(2))

    def top_at(x: float, y: float) -> float:
        return z_t - (x - x_t) + (y - y_t)

    under = lambda x, y: z_p - (x - x_p) + (y - P.HALF)  # noqa: E731  the pillar's underside
    assert P.REVEAL <= (under(0.0, 0.0) - top_at(0.0, 0.0)) / math.sqrt(3) <= P.REVEAL + 0.1    # a reveal under it, square to it
    z_top = top_at(-inside, P.HALF)                               # ...at the blind's outer face, on the column's back face
    w = P.COVER_WALL
    z_wall = top.funnel_z(tl, -(inside - w)) - w                  # the funnel's wall is whole on that line up to here
    skin = (-inside + 0.02, -inside + 0.6, P.HALF + 0.02, P.COVER_Y0 - 0.02, z_wall + 0.1, top_at(-inside + 0.6, P.HALF) - 0.05)
    assert z_top - z_wall > 5.0 and _fill(cov, skin) == pytest.approx(1.0, abs=1e-3)   # the reveal's whole width, from the funnel up
    # that plane meets the blind's outer face (in front of the wall) and its rear face (behind it) at 45 degrees
    # inside every layer of the print: each of those two edges is a flat EDGE_FLAT wide instead, itself at 45 degrees
    flat = top.EDGE_FLAT
    rear = tl["yi"] + 0.1

    def blind_at(x: float, y: float) -> float:
        return top_at(max(x, -inside + flat), y) if y < P.COVER_Y0 else top_at(x, min(y, rear - flat))

    for y in (P.HALF + 0.1, P.COVER_Y0 - 0.1, P.COVER_Y0 + 2.0, rear - 0.3):       # under that plane, and nothing over it
        for x in (-inside + 0.1, -inside + flat - 0.1, -inside + 1.0, -inside + w - 0.1):
            assert cov.is_inside(Vector(x, y, blind_at(x, y) - 0.1)) and not cov.is_inside(Vector(x, y, blind_at(x, y) + 0.1)), (x, y)
    assert (cov & box(-P.HALF - 1.0, -inside - 0.02, P.HALF - 1.0, P.COVER_Y0 - 0.02, c - 200, c)).volume < 1e-3   # nothing in the reveal itself
    assert z_top > tl["top"] + 2.0 and tl["blind"] < tl["top"]    # it reaches above the tail, where nothing else would close it
    lo, hi = c - P.TOP_PLATE_REACH, c - P.BRACKET_LEG            # the reveal's height below the bracket's foot
    ends = {}
    for i in range(int((hi - lo) / 0.5) + 1):
        z = lo + 0.25 + 0.5 * i
        for y in (P.HALF + 0.25, P.COVER_Y0 - 0.25):
            look = _ray((-P.HALF, y, z), (1, 0, 0), P.HALF - top.MOUTH, 0.2)      # as far as the slot's mouth, where the cables are
            if not [k for k, v in (("cable_cover", cov), ("top_plate_nx", plate), ("arm_bracket", bracket)) if (look & v).volume > 1e-4]:
                ends[round(z - c, 2), y] = "nothing"
    assert ends == {}
    # the crown: beside the bracket wherever its holes let it sit, and over its foot however low the foot comes
    assert top.tab_crown(c) - hi == pytest.approx(top.TAB_LAP) and top.TAB_LAP >= 1.0
    play = (P.BRACKET_HOLE_D - 5.0) / 2
    assert frame.tab_inside() < -(P.BRACKET_W / 2 + play)
    for dx in (-play, play):
        assert ((Pos(dx, 0, 0) * bracket) & plate).volume < 1e-3 and ((Pos(dx, 0, -0.9) * bracket) & plate).volume < 1e-3


def test_no_cable_comes_near_anything_that_moves(L, statics, runs):
    """Requirement 68: 5 mm or more from the carriage's swept volume (the fin and the lower grip
    with it), the belt and both pulleys."""
    lo, hi = A.moving_parts(L.hard_lo), A.moving_parts(L.hard_hi)
    boxes = [v.bounding_box() for v in lo.values()] + [v.bounding_box() for v in hi.values()]
    swept = (min(b.min.X for b in boxes), max(b.max.X for b in boxes), min(b.min.Y for b in boxes), max(b.max.Y for b in boxes),
             min(b.min.Z for b in boxes), max(b.max.Z for b in boxes))
    keep = [swept]
    for k in ("idler_pulley", "drive_pulley"):
        b = statics[k].bounding_box()
        keep.append((b.min.X, b.max.X, b.min.Y, b.max.Y, b.min.Z, b.max.Z))
    b = V.belt(L.soft_hi).bounding_box()
    keep.append((b.min.X, b.max.X, b.min.Y, b.max.Y, b.min.Z, b.max.Z))
    for name, (pts, d, _) in runs.items():
        for bx in keep:
            gap = min(math.dist(p, tuple(min(max(p[i], bx[2 * i]), bx[2 * i + 1]) for i in range(3))) for p in pts)
            assert gap - d / 2 >= KEEP_OFF, (name, bx, gap)


def test_the_head_carries_six_anchors_none_of_them_on_a_cover(L, statics):
    """Requirements 64 and 65: every tie or clamp is on the saddle, the carrier or the top
    plate. The cap, the cable cover and the slot strips carry none."""
    an = top.harness_anchors(L)
    assert set(an) == {"SAD-C", "DS2-J2", "DS2-J1", "DS2-S", "DS2-R", "TP-T"}
    assert {k: v[2] for k, v in an.items()} == {"SAD-C": top.CLAMP} | {k: top.SADDLE for k in an if k != "SAD-C"}
    host = {"SAD-C": "lead_clamp", "DS2-J2": "ds2_carrier", "DS2-J1": "ds2_carrier", "DS2-S": "ds2_carrier",
            "DS2-R": "ds2_carrier", "TP-T": "top_plate_nx"}
    assert not set(host.values()) & set(COVERS)
    for name, (at, along, _) in an.items():
        assert abs(math.hypot(*along) - 1.0) < 1e-9, name
        probe = Pos(*at) * Sphere(0.4)
        if name == "SAD-C":                                           # the leads' line in the strap's groove
            assert not apart(probe.bounding_box(), statics[host[name]].bounding_box())
            continue
        assert (probe & statics[host[name]]).volume == pytest.approx(probe.volume, rel=1e-3), name   # a bar or a web
        assert [k for k in COVERS if (probe & statics[k]).volume > 1e-6] == [], name
    ch = top.harness_channels(L)
    assert set(ch) == {"saddle", "pod", "cover-tail", "slot-front", "slot-back", "slot-nx", "slot-px"}
    assert ch["pod"] == drive.encoder_cover_box(L.column_h - P.REVEAL)       # the pod, closed all round
    assert all(b[0] < b[1] and b[2] < b[3] and b[4] < b[5] for b in ch.values())


def test_each_cable_lies_on_its_anchors_and_is_held_near_both_ends_and_along_the_way(L, statics, runs):
    """Requirement 64: an anchor within 40 mm of each end, measured along the cable.
    Requirement 65: no more than 120 mm between anchors, or from an anchor to a channel."""
    c = L.column_h
    an = top.harness_anchors(L)
    behind_hooks = P.HALF - P.SLOT_LIP                                           # in the back slot's cavity

    def stations(run, names):
        pts, d, _ = runs[run]
        out = []
        for n in names:
            s, gap = _along(pts, an[n][0])
            assert gap <= d / 2 + max(P.TIE_BRIDGE[3], P.TIE_WEB) / 2 + 0.3, (n, gap)     # the cable lies on the bar or web
            out.append(s)
        assert out == sorted(out), run
        return pts, out

    # the cell's leads: the clamp near the sleeve's end, the fin's tie near the plug
    pts, (clamp, tie) = stations("cell", ("SAD-C", "DS2-J2"))
    assert clamp + top.LEAD_START + P.CELL_LEAD[1] <= END_REACH                  # with the fold back at the sleeve's end
    assert _length(pts) - tie <= END_REACH and tie - clamp <= TIE_SPAN
    assert pts[-1][:2] == pytest.approx(top.lead_plug(c)[0]) and pts[-1][2] == pytest.approx(top.lead_plug(c)[1])
    # the force cable: tied where its jacket ends behind J1, on the fin, on the bend over the arm's end, and
    # inside the cable cover where it leaves the head; from there the slot's strip takes over
    pts, (j1, mid, bend, tab) = stations("force", ("DS2-J1", "DS2-S", "DS2-R", "TP-T"))
    pins = top.ds2_headers()["J1"]
    plug = (sum(p[0] for p in pins) / len(pins), sum(p[1] for p in pins) / len(pins), top.ds2_dims(c)["plug_top"])
    cores = math.dist(an["DS2-J1"][0], plug) + (math.pi / 2 - 1) * 2 * P.CELL_LEAD[1]     # level, then up and over into the plug
    assert cores <= END_REACH - 5.0
    assert max(mid - j1, bend - mid, tab - bend) <= TIE_SPAN
    in_slot = min(s for s, p in zip(_cumulative(pts), pts) if p[2] < c and 0 < p[1] <= behind_hooks - runs["force"][1] / 2)
    assert 0.0 < in_slot - tab <= END_REACH                                      # tied as it leaves the head for the slot
    # the encoder cable: the cover holds nothing. The drive's pod is a channel from the cord's tie by the gland to the
    # hand-over, so from there it must be no further than a tie span to where the cable lies in the channel the
    # cover's tail makes with the column's back face
    pts, d, _ = runs["encoder"]
    ch = top.harness_channels(L)
    tail, pod = ch["cover-tail"], ch["pod"]
    in_tail = min(s for s, p in zip(_cumulative(pts), pts) if p[2] <= tail[5] and p[1] > P.HALF)
    ties = drive.harness_anchors()
    assert ties["ENC-EXIT"][0] == pytest.approx(pts[0]) and in_tail <= TIE_SPAN
    assert all(pod[0] < p[0] < pod[1] and pod[2] < p[1] < pod[3] and pod[4] < p[2] < pod[5]
               for p in (ties["ENC-FINGER"][0], pts[0]))
    assert all(p[1] + d / 2 <= tail[3] + 1e-6 and abs(p[0]) + d / 2 <= tail[1] for p in pts if tail[4] <= p[2] <= tail[5] and p[1] > P.HALF)


def _cumulative(pts) -> list[float]:
    out, s = [0.0], 0.0
    for a, b in zip(pts, pts[1:]):
        s += math.dist(a, b)
        out.append(s)
    return out


def test_the_cell_leads_are_clamped_on_the_cells_fixed_end_after_a_slack_turn(L, statics, mine, runs):
    """Requirement 68. The leads run beside the potted sleeve on the clamped end of the cell,
    never forward of the clamp pad (the flexure and the free block), and are clamped on the
    saddle two quarter turns after the sleeve's end: slack, so nothing pulls on the cell."""
    c = L.column_h
    pts, d, bend = runs["cell"]
    w = top.lead_way(L.cell_z0)
    _, fixed = V.cell_y()
    y_pad = fixed - P.CELL_PLATE_PAD
    assert min(p[1] for p in pts) - d / 2 >= y_pad + 2.0                        # behind the pad's front edge
    assert pts[0][1] == pytest.approx(w["y_end"] - top.LEAD_START) and pts[0][0] == pytest.approx(w["x_rel"])
    clamp_at = (w["xm"], w["yc"], w["z"])
    s, gap = _along(pts, clamp_at)
    assert gap < 1e-6 and y_pad < w["yc"] < fixed                               # the clamp is beside the pad
    assert s - math.dist(pts[0], clamp_at) >= 3.0                               # mm of slack in the two turns
    for k in ("upper_grip", "upper_jaw", "upper_knob"):
        b = statics[k].bounding_box()
        assert min(p[1] for p in pts) - d / 2 - b.max.Y >= 15.0, k               # nowhere near the grip
    sad = mine["cell_plate"]
    low = [p for p in pts if p[2] < c]
    assert all(sad.bounding_box().min.Z <= p[2] - d / 2 for p in low)            # nothing hangs under the saddle


def test_the_lead_clamp_is_a_lever_in_a_bay_under_the_saddle(L, statics, mine):
    """The strap lies in its bay, its screw head inside the saddle's underside. The leads cross
    its groove, which is as wide as the largest bundle and LEAD_CLAMP_NIP shallower than the
    smallest; the heel at its other end bears on the bay's ceiling; the M3 x 12 between them
    goes up into a nut dropped into a trap in the saddle's top face, which the arm closes. Any
    bundle from CELL_LEAD[0] to CELL_LEAD_D_MAX stands proud of the groove, so the strap tips up
    onto it and grips it before its face lands on the ceiling. Undo the screw and the leads
    lift out.

    Requirements 64 (strain relief at every end) and 68 (clear of the mechanism)."""
    c = L.column_h
    sad, strap = mine["cell_plate"], mine["lead_clamp"]
    w = top.lead_way(L.cell_z0)
    ln, wd, th = P.LEAD_CLAMP
    d, d_max = P.CELL_LEAD[0], P.CELL_LEAD_D_MAX
    sb = strap.bounding_box()
    assert (sb.size.X, sb.size.Y) == pytest.approx((wd, ln)) and sb.size.Z == pytest.approx(th + P.LEAD_CLAMP_HEEL)
    assert (strap & sad).volume < 1e-3 and sb.min.Z - sad.bounding_box().min.Z == pytest.approx(top.CLAMP_HEAD)
    assert sb.max.Z == pytest.approx(w["seat"])                                  # the heel touches the ceiling
    heel = (w["x0"] + 0.5, w["x1"] - 0.5, w["y_far"] - top.CLAMP_HEEL_L + 0.2, w["y_far"] - 0.2)
    assert _fill(strap, (*heel, w["seat"] - 0.5, w["seat"])) == pytest.approx(1.0, abs=1e-3)
    assert _fill(sad, (*heel, w["seat"] + 0.02, w["seat"] + 0.5)) == pytest.approx(1.0, abs=1e-3)
    groove = (w["x0"] + 0.2, w["x1"] - 0.2, w["yc"] - d_max / 2, w["yc"] + d_max / 2)
    floor = sb.min.Z + th - (d - P.LEAD_CLAMP_NIP)
    assert (box(*groove, floor + 0.02, w["seat"]) & strap).volume < 1e-3          # the groove, open upward
    lip = (w["x0"] + 0.2, w["x1"] - 0.2, sb.min.Y + 0.02, w["yc"] - d_max / 2 - top.BAY_FIT - 0.02)
    assert lip[3] - lip[2] >= 2 * LINE and _fill(strap, (*lip, floor + 0.02, sb.min.Z + th - 0.02)) == pytest.approx(1.0, abs=1e-3)   # the lip
                                                                                 # in front of it: two full lines
    assert _fill(strap, (*groove, floor - 0.5, floor - 0.02)) == pytest.approx(1.0, abs=1e-3)
    assert w["z"] == pytest.approx(floor + d_max / 2)                            # drawn: the largest, the strap flat
    assert w["seat"] - (floor + d) == pytest.approx(P.LEAD_CLAMP_HEEL - P.LEAD_CLAMP_NIP) and P.LEAD_CLAMP_NIP > 0
    face = sb.min.Z + th
    for size in (d, (d + d_max) / 2, d_max):                                     # the whole range
        rise = w["seat"] - (floor + size)                                       # how far the groove's end tips up to grip it
        assert size - (face - floor) >= P.LEAD_CLAMP_NIP - 1e-9, size           # proud of the strap's face: gripped before it lands
        assert rise >= P.LEAD_CLAMP_NIP - 1e-9, size                            # ...and not already jammed with the strap flat
    (f,) = strap.fasteners
    assert (f.size, f.length, f.dir) == ("M3", P.LEAD_CLAMP_SCREW_L, (0, 0, 1)) and f.length in HW.STOCK_LEN
    assert w["yc"] + d / 2 < f.head[1] - P.HEAD_D["M3"] / 2 and f.head[1] + P.HEAD_D["M3"] / 2 < w["y_far"] - top.CLAMP_HEEL_L
    assert f.head[2] - P.HEAD_H["M3"] >= sad.bounding_box().min.Z                 # the head does not hang below
    nut = HW.hexnut(f)
    assert (nut & sad).volume < 0.05 and (HW.screw(f) & sad).volume < 0.05 and (HW.screw(f) & strap).volume < 0.05
    nb = nut.bounding_box()
    assert f.length >= f.nut_at + P.NUT_H["M3"] + 0.5 and f.head[2] + f.length < c - 1.0
    for dz in (2.0, 4.0, c - nb.max.Z + 0.5):                                    # it drops in from the top face
        assert ((Pos(0, 0, dz) * nut) & sad).volume < 0.05, dz
    seat = cyl_z(w["z_nut"] - P.LEAD_CLAMP_SKIN + 0.2, w["z_nut"] - 0.2, w["xm"], w["ys"], P.NUT_AF["M3"] - 0.2) \
        - bore("z", w["z_nut"] - 5.0, w["z_nut"] + 1.0, w["xm"], w["ys"], P.CLR["M3"] + 0.2, (0, 1, 0))   # a teardrop in the print
    assert (seat & sad).volume == pytest.approx(seat.volume, rel=1e-2)            # the skin the nut pulls against
    assert (box(nb.min.X, nb.max.X, nb.min.Y, nb.max.Y, c, c + 0.2) & statics["arm"]).volume > 0.5 * (nb.size.X * nb.size.Y * 0.2)   # the arm closes it


def test_no_roof_over_the_cell_leads_way_starts_in_mid_air(L, mine):
    """The saddle prints Y up, and the leads lie in from below, so the bay's door to the lane and
    the gate through the +X wall are open underneath: a roof over either has only its closed
    end to start from. The door's roof starts on the bay's ceiling and climbs at 45 degrees to
    the underside. The gate's roof is at 45 degrees in plan (the wall over it has to stay, for
    the look through the reveal behind the cheek's skin), and its first line bridges from the
    gate's closed end to a post two lines square across the open one, snipped out before the
    leads go in.

    Requirement 17 (no supports)."""
    sad = mine["cell_plate"]
    w = top.lead_way(L.cell_z0)
    zb, seat = L.cell_z0, w["seat"]
    x_wall = (w["x_lane"] + w["xa"]) / 2                                        # in the wall between the lane and the bay
    assert not sad.is_inside(Vector(x_wall, w["y_door"] - 0.5, seat - 0.2))      # the door, to the ceiling
    for dy in (1.0, 3.0, 6.0, seat - zb - 0.5):
        assert not sad.is_inside(Vector(x_wall, w["y_door"] + dy, seat - dy - 0.15)), dy
        assert sad.is_inside(Vector(x_wall, w["y_door"] + dy, seat - dy + 0.15)), dy
    sw, _ = P.CELL_LEAD_CHASE
    yd0, yd1 = w["yc"] - sw / 2, w["yc"] + sw / 2
    w0, post = P.HALF - P.REVEAL, top.GATE_POST
    assert post == pytest.approx(2 * 0.4)
    assert _fill(sad, (w0 - post + 0.02, w0 - 0.02, yd0 + 0.02, yd1 + post - 0.05, zb + 0.02, zb + post - 0.02)) == pytest.approx(1.0, abs=1e-3)
    assert (sad & box(w["xb"] + 0.05, w0 - 0.02, yd0 + 0.05, yd1 - 0.05, zb + post + 0.05, w["z"] + P.CELL_LEAD_D_MAX / 2)).volume < 1e-3   # open over it
    for back in (0.3, 1.0, w0 - w["xb"] - 0.2):                                 # the roof: back from the +X face, 45 degrees in plan
        assert not sad.is_inside(Vector(w0 - back, yd1 + back - 0.15, w["z"])) and sad.is_inside(Vector(w0 - back, yd1 + back + 0.15, w["z"])), back
    # the leads pass over the post untouched; it is cut out all the same, so they can be laid in from below
    assert w["z"] - P.CELL_LEAD_D_MAX / 2 - (zb + post) >= 2.0


def test_the_gates_top_rises_with_the_leads_turn_and_leaves_a_whole_wall_under_the_nuts_trap(L, mine):
    """The gate's top is a face that rises from the bay's ceiling, where the leads leave the bay,
    to what their turn up needs at the base's +X face. Cut at that height all the way in, it came
    up beside the clamp nut's trap with half a millimetre between the two over two layers of the
    print. The largest bundle on its turn passes under it all the way, and a whole wall (BAY_WALL)
    stands between it and the trap's corner.

    Requirement 17 (no supports)."""
    sad = mine["cell_plate"]
    zb = L.cell_z0
    w = top.lead_way(zb)
    w0, xi = P.HALF - P.REVEAL, w["xb"] - 0.1
    turn, d = P.CELL_LEAD_BEND, P.CELL_LEAD_D_MAX
    upper = lambda x: w["z"] + turn - math.sqrt((turn - d / 2) ** 2 - (x - top.lead_turn_x(zb)) ** 2)   # noqa: E731
    gate_top = upper(w0) + top.BAY_FIT
    roof = lambda x: w["seat"] + (gate_top - w["seat"]) * (x - xi) / (w0 - xi)             # noqa: E731
    assert gate_top > w["z_nut"] + 0.2                                                    # at full height it reached past the trap's floor
    for k in range(1, 8):
        x = xi + (w0 - xi) * k / 8
        assert not sad.is_inside(Vector(x, w["yc"], roof(x) - 0.1)) and sad.is_inside(Vector(x, w["yc"], roof(x) + 0.1)), x
        assert roof(x) >= upper(x) + 0.05, x                                              # the bundle itself is under it
    af = P.NUT_AF["M3"] + top.TRAP
    corner = (w["xm"] + af / 2, w["z_nut"])                                              # the trap's nearest corner, in XZ
    gx, gz = w0 - xi, gate_top - w["seat"]
    apart = ((corner[1] - w["seat"]) * gx - (corner[0] - xi) * gz) / math.hypot(gx, gz)
    assert apart >= top.BAY_WALL
    for dx, dz in ((0.25, -0.25), (0.5, -0.5), (0.7, -0.9)):                              # solid between them
        assert sad.is_inside(Vector(corner[0] + dx, w["yc"], corner[1] + dz)), (dx, dz)


def test_the_board_bosses_ramps_are_drawn_at_45_degrees(L, mine):
    """The carrier prints standing on its front wall, so each boss starts as a ramp. Its foot is
    as far in front of the boss as the ramp's top is above it, counting the tenth it is sunk in
    the plate: drawn from the plate's face instead, the ramp leaned 45.7 degrees.

    Requirement 17 (no supports)."""
    from build123d import GeomType
    car = mine["ds2_carrier"]
    dm = top.ds2_dims(L.column_h)
    ramps = [f for f in car.faces() if f.geom_type == GeomType.PLANE and f.normal_at().Y < -0.3 and f.normal_at().Z > 0.3
             and dm["plate"] - 0.2 <= f.bounding_box().min.Z and f.bounding_box().max.Z <= dm["board_z0"] + 1e-6
             and f.bounding_box().max.Y <= top.ds2_holes()[0][1]]                           # in front of the board's screws
    assert len(ramps) == 2
    for f in ramps:
        n = f.normal_at()
        assert abs(n.X) < 1e-9 and -n.Y == pytest.approx(n.Z, abs=1e-9)
        assert f.bounding_box().max.Z == pytest.approx(dm["board_z0"])


def test_the_cell_leads_rise_behind_the_cheeks_skin_to_a_tie_on_the_carriers_fin(L, statics, mine, runs):
    """The +X cheek's outer skin runs on behind the ring, the cheek's full height, to a reveal in
    front of the pod, and covers the leads' rise; above the arm's underside the cap's skirt
    does too. On the carrier they lie along the +X end of the front wall, tied through a
    window TIE_WEB in from that end.

    Requirements 24 (cables) and 64 (strain relief at every end)."""
    c = L.column_h
    zl = c + P.EXT
    sad, car = mine["cell_plate"], mine["ds2_carrier"]
    pts, d, _ = runs["cell"]
    w = top.lead_way(L.cell_z0)
    sw, skin = P.CELL_LEAD_CHASE
    x_rise, y_rise = w["xs"], w["yc"]
    assert y_rise == pytest.approx(top.lead_rise_y()) and P.CELL_PLATE_CHEEK_Y1 + d / 2 < y_rise
    pod_front = statics["encoder_cover"].bounding_box().min.Y
    assert w["y_skin"] == pytest.approx(pod_front - P.REVEAL) and P.REVEAL > P.SADDLE_Y_STOP    # a reveal in front of the pod, whatever the saddle's setting
    wing = (top.ARM_OUT - skin + 0.02, top.ARM_OUT - 0.02, P.CELL_PLATE_CHEEK_Y1, w["y_skin"] - 0.02)
    assert _fill(sad, (*wing, L.cell_z0 + 1.0, zl + P.CELL_PLATE_STRAP[0] - 1.0)) == pytest.approx(1.0, abs=1e-3)   # the cheek's full height
    assert (sad & box(top.ARM_OUT - skin, 100, w["y_skin"] + 0.02, 0, c - 100, c + 100)).volume < 1e-3
    assert y_rise + d / 2 + 1.0 <= w["y_skin"] and x_rise + d / 2 <= top.ARM_OUT - skin + 1e-9
    assert x_rise - d / 2 - P.HALF == pytest.approx(0.5) and x_rise - P.CELL_LEAD[0] / 2 - P.HALF >= 1.0   # beside the arm: half a
    assert top.BAY_FIT < 0.5                                                     # millimetre off it at the largest bundle, by design
    assert _cable_hits(pts, d, {k: mine[k] for k in ("cell_plate", "lead_clamp", "ds2_carrier")}) == []   # the largest bundle, all the way
    # the fin and its window
    (wx, wy, wz), along = top.ds2_lead_tie(c)
    ln, h, g, _ = P.TIE_BRIDGE
    edge = wx + P.TIE_WEB / 2
    assert along == (0, 0, 1) and wy == pytest.approx(y_rise) and edge == pytest.approx(x_rise - d / 2)
    assert _fill(car, (edge - P.TIE_WEB + 0.02, edge - 0.02, wy - h / 2 + P.C_FOOT + 0.05, wy + h / 2 - 0.02, wz - ln / 2, wz + ln / 2)) \
        == pytest.approx(1.0, abs=1e-3)                                          # the web the tie goes round (above the bed's chamfer)
    window = box(edge - P.TIE_WEB - g + 0.02, edge - P.TIE_WEB - 0.02, wy - h / 2 - 1.0, wy + h / 2 + 1.0, wz - ln / 2 + 0.02, wz + ln / 2 - 0.02)
    assert _hits(window, statics) == []                                          # open right through, for a 2.5 mm tie
    assert g >= 2.5 + 1.0 and ln >= 4.0
    assert (car & box(edge + 0.02, 100, wy - h / 2, wy + h / 2, zl - 1.0, zl + 60.0)).volume < 1e-3   # nothing past the edge they lie on
    assert wz - zl == pytest.approx(P.DS2_LEAD_TIE) and wz + ln / 2 < top.lead_plug(c)[1]
    beyond = box(edge + 0.02, P.HEAD_HALF_X - P.HEAD_WALL - 0.02, wy - h / 2, wy + h / 2, wz - ln / 2, wz + ln / 2)
    assert _hits(beyond, {k: v for k, v in statics.items() if k != "head_cap"}) == []
    assert P.HEAD_HALF_X - P.HEAD_WALL - (edge + d) >= 2.0                       # the leads and the tie's strap, inside the skirt
    in_front = box(edge - P.TIE_WEB - g - 1.0, edge + d, wy - h / 2 - 5.0, wy - h / 2 - 0.05, wz - ln / 2, wz + ln / 2)
    assert _hits(in_front, statics) == []                                        # the tie's head lies in front of the wall, over the saddle's strap


def test_the_force_cable_lies_on_the_carriers_fin_and_bends_over_the_arms_end(L, statics, mine, runs):
    """Its three ties on the carrier are windows TIE_WEB under the fin's edge: two where it lies
    level, one on its bend. The bend is the cable's least radius, and the fin and the spine's
    end are cut to it, so the cable is carried round the arm's end, not left to hang.

    Requirements 64 (strain relief at every end), 65 (held along the way) and 66 (bends)."""
    c = L.column_h
    zl = c + P.EXT
    car = mine["ds2_carrier"]
    pts, d, bend = runs["force"]
    y0, crest, y_drop = top.arm_end_bend(c)
    assert y_drop == pytest.approx(P.ARM_REAR + P.HEAD_END_GAP / 2) and y0 == pytest.approx(y_drop - bend)
    assert max(p[2] for p in pts) == pytest.approx(crest)
    _, near = _along(pts, (P.DS2_FIN_X, P.ARM_REAR, zl))                         # the arm's top rear edge
    assert near - d / 2 == pytest.approx(top.CABLE_AIR, abs=0.02)
    ln, h, g, _ = P.TIE_BRIDGE
    ties = top.ds2_fin_ties(c)
    assert [round(t[0][1], 1) for t in ties][:2] == list(P.DS2_TIE_Y[:2]) and [t[2] == 0.0 for t in ties] == [True, True, False]
    for at, along, tilt in ties:
        s, gap = _along(pts, at)
        assert gap == pytest.approx(top.SIG_D_MAX / 2 + P.TIE_WEB / 2, abs=0.05)   # the web, right under the largest cable
        on = Vector(*along)
        radial = Vector(0.0, -on.Z, on.Y)                                        # across the cable, away from the web
        if radial.Z < 0:
            radial = radial * -1
        hole = Vector(*at) - radial * (P.TIE_WEB / 2 + g / 2)
        probe = Pos(*hole) * Sphere(1.2)
        assert (probe & car).volume < 1e-3, at                                   # the window under the web
        assert P.DS2_FIN_X - h / 2 - 0.5 > P.HEAD_TUBE_D / 2 and abs(at[0] - P.DS2_FIN_X) < 1e-9
    assert P.HEAD_TUBE_Y[0] < P.DS2_TIE_Y[0] < P.DS2_TIE_Y[1] < P.HEAD_TUBE_Y[1] - P.HEAD_TUBE_D / 2
    # the cable passes both of the cap's tubes and both of the carrier's own screw heads
    for ty in P.HEAD_TUBE_Y:
        assert P.DS2_FIN_X - d / 2 - P.HEAD_TUBE_D / 2 >= 1.0
    for y in P.DS2_SCREW_Y:
        assert P.DS2_FIN_X - d / 2 - P.HEAD_D["M5"] / 2 >= 2.0


def test_the_tabs_45_degree_edges_end_in_flats_not_feathers(L, mine):
    """The -X top plate prints X up, so each layer is a section across the tab's and its pillar's
    planes. Where two of them, or one and the column's face, would meet at 45 degrees inside a
    layer the edge is a flat TAB_BLUNT (two lines) wide instead: the tab's lower edge on the
    column, the pillar's rear edge under its top, its foot on the column, and the strip's crest.

    Requirement 17 (no supports)."""
    c = L.column_h
    plate = mine["top_plate_nx"]
    b = frame.TAB_BLUNT
    assert b == 0.8
    ty, th = P.COLUMN_STOP
    z1, x0 = top.tab_top(c), frame.tab_inside()
    xa = x0 - 2.0                                                                # the tab's plain section
    assert plate.is_inside(Vector(xa, P.HALF + b - 0.1, z1 - th + b + 0.1)) and not plate.is_inside(Vector(xa, P.HALF + 0.1, z1 - th + b - 0.1))
    assert not plate.is_inside(Vector(xa, P.HALF + b + 0.5, z1 - th + b + 0.5 - 0.15))    # and at 45 degrees from the flat
    d = 3.0                                                                      # the pillar, d inside the wall
    rear = P.HALF + ty - b + d
    for z in (z1 - 0.1, z1 - b + 0.1):                                           # its rear edge: upright, b tall
        assert plate.is_inside(Vector(x0 + d, rear - 0.1, z)) and not plate.is_inside(Vector(x0 + d, rear + 0.1, z)), z
    assert not plate.is_inside(Vector(x0 + d, rear - 0.1, z1 - b - 0.3))
    xf, zf = frame.pillar_foot(c)                                                # its foot on the column: b wide
    under = zf - d + b
    for y in (P.HALF + 0.1, P.HALF + b - 0.1):
        assert plate.is_inside(Vector(xf + d, y, under + 0.1)) and not plate.is_inside(Vector(xf + d, y, under - 0.1)), y
    xp, k = frame._tab_end(c)                                                    # the strip's crest, by the end face
    d = xp - 0.5 - x0
    crest = c + P.HALF + ty - b - (k - P.TIE_BRIDGE[1] * math.sqrt(2)) + d       # where its upper and rear faces would meet
    y = P.HALF + ty - b + d - 0.1
    assert plate.is_inside(Vector(x0 + d, y, crest - b - 0.2)) and not plate.is_inside(Vector(x0 + d, y, crest - b + 0.1))


def test_the_saddles_z_clearance_runs_out_on_a_lean_not_a_step(L, mine):
    """The ring's clearance under the arm ends behind the cell's screws. In the saddle's print
    (Y up) a square end would be a ceiling a layer and a half across: it runs out to the arm's
    face over four times its depth instead.

    Requirement 17 (no supports)."""
    c = L.column_h
    sad = mine["cell_plate"]
    cl = P.SADDLE_Z_CLEAR
    ha, _ = V.cell_holes("fixed")
    y_rel = ha - top.CSK_D / 2 - 0.2
    x = top.SADDLE_IN - 1.0
    assert not sad.is_inside(Vector(x, y_rel - 4 * cl - 0.2, c - cl + 0.04)) and sad.is_inside(Vector(x, y_rel - 4 * cl - 0.2, c - cl - 0.04))
    ym = y_rel - 2 * cl                                                          # half way along the lean: half the depth
    assert not sad.is_inside(Vector(x, ym, c - cl / 2 + 0.04)) and sad.is_inside(Vector(x, ym, c - cl / 2 - 0.04))
    assert sad.is_inside(Vector(x, y_rel + 0.1, c - 0.03))


def test_the_cable_covers_tail_stands_on_a_flat_toe_and_its_walls_foot_ends_on_the_swell(L, mine):
    """Two more edges of the cover that would be feathers in its print. The tail's foot plate
    rises at 45 degrees from the column's face: it starts from a flat toe EDGE_FLAT wide. In
    front of the plate's own front face the +X wall's foot would hang under the swell's lower
    face as a wedge: it ends on that face. In plan the swell runs back into the wall at 45
    degrees and ends on the tail's rear corner.

    Requirement 17 (no supports)."""
    c = L.column_h
    cov = mine["cable_cover"]
    tl = top.cover_tail(c)
    flat, z_f = top.EDGE_FLAT, tl["foot"]
    for y in (P.HALF + 0.1, P.HALF + flat - 0.1):
        assert cov.is_inside(Vector(0.0, y, z_f + 0.1)) and not cov.is_inside(Vector(0.0, y, z_f - 0.1)), y
    y = P.HALF + flat + 1.0
    assert cov.is_inside(Vector(0.0, y, z_f + 1.0 + 0.15)) and not cov.is_inside(Vector(0.0, y, z_f + 1.0 - 0.15))
    t = math.radians(top.ENC_CROSS_DEG)
    cw, xi = P.COVER_WALL, top.ARM_IN
    knee = tl["neck"] - cw * math.cos(t) + cw * (1 - math.sin(t)) * math.tan(t) + (xi - P.COVER_TAIL[0]) * math.tan(t)
    low = knee - (xi + cw)                                                       # the swell's lower face: z = low + x
    yfp = top.cover_front_px()
    for x in (xi + cw + 0.5, top.ARM_OUT - 0.5):
        assert not cov.is_inside(Vector(x, yfp + 1.0, low + x - 0.2)) and cov.is_inside(Vector(x, yfp + 1.0, low + x + 0.2)), x
    _, x1, _, z0, z1 = top.enc_entry(c)
    y_end = tl["yi"] + P.WALL_SHELL                                              # the tail's rear face
    x = top.ARM_OUT + 1.0                                                        # outside the wall's own face
    edge = y_end - (x - xi - cw)
    assert cov.is_inside(Vector(x, edge - 0.3, z1 - 1.0)) and not cov.is_inside(Vector(x, edge + 0.3, z1 - 1.0))


def test_the_force_cable_is_tied_on_the_top_plates_tab_inside_the_cable_cover(L, statics, mine, runs):
    """Where it leaves the head for the slot. The saddle stands on the end of the tab's pillar,
    its bar along the cable's line down the cover's slope and the cable on the bar's +X face,
    as far up that line as the pillar can carry it (behind the arm bracket's leg), which keeps
    the stretch from the carrier's last tie inside the limit. The cable cover closes over it
    and holds nothing.

    Requirement 64 (strain relief at every end)."""
    c = L.column_h
    plate, cov = mine["top_plate_nx"], mine["cable_cover"]
    pts, d, _ = runs["force"]
    (bx, by, bz), along = frame.tab_saddle(c)
    ln, h, g, t = P.TIE_BRIDGE
    assert along == pytest.approx((0.0, math.sqrt(0.5), math.sqrt(0.5)))
    xm, k = top.force_line(c)
    assert bx == pytest.approx(xm - d / 2 - t / 2) and bz - c == pytest.approx(by - k)     # on the cable's line
    s, gap = _along(pts, (bx, by, bz))
    assert gap == pytest.approx(d / 2 + t / 2, abs=0.05)
    bar = Pos(bx, by, bz) * Sphere(t / 2 - 0.2)
    window = Pos(bx - t / 2 - g / 2, by, bz) * Sphere(g / 2 - 0.3)
    assert (bar & plate).volume == pytest.approx(bar.volume, rel=1e-3) and _hits(window, statics) == []
    k_in = top.cover_slopes(c)[0]
    assert (k_in - k) / math.sqrt(2) - d / 2 >= 1.2                              # a tie passes between cable and cover
    room = box(bx + t / 2 + d + 0.3, bx + t / 2 + P.TIE_ROOM, by - h / 2, by + h / 2, bz - h / 2, bz + h / 2)
    assert _hits(room, statics) == []                                            # for the tie's head
    end, _ = frame._tab_end(c)
    s45 = math.sqrt(0.5)
    post = (ln / 2 + P.TIE_POST) * s45                                           # the bar and a post, along Y and along Z
    # the bar's line stays behind the bracket's vertical leg with LEG_CLEAR; the lower post's foot comes under the
    # leg's plane by less than half a millimetre, well below the leg's end, and the saddle stays clear of the bracket
    assert by - post > P.HALF + P.BRACKET_T + frame.LEG_CLEAR
    assert bz - post + h / 2 * s45 < c - P.BRACKET_LEG - 5.0 and by - post - h / 2 * s45 > P.HALF + P.BRACKET_T - 0.5
    saddle = plate & box(end + 0.01, end + 20.0, P.HALF, by + 20.0, bz - 20.0, bz + 20.0)
    assert saddle.distance_to(statics["arm_bracket"]) >= 4.0
    assert by + post + h / 2 * s45 <= P.HALF + P.COLUMN_STOP[0] + (end - frame.tab_inside()) + 1e-6   # ...and on the pillar's end face
    for sgn in (-1, 1):                                                          # a post at each end of the bar, down to that face
        q = (end + 1.0, by + sgn * (post - P.TIE_POST * s45 / 2), bz + sgn * (post - P.TIE_POST * s45 / 2))
        foot = Pos(*q) * Sphere(0.6)
        assert (foot & plate).volume == pytest.approx(foot.volume, rel=1e-3), sgn
        under = Pos(end - 1.0, q[1], q[2]) * Sphere(0.6)
        assert (under & plate).volume == pytest.approx(under.volume, rel=1e-3), sgn
    assert (cov & plate).volume < 1e-3 and cov.fasteners and all(f.size == "M5" for f in cov.fasteners)


def _turn(u, v) -> float:
    """Degrees between two directions."""
    return Vector(*u).get_angle(Vector(*v))


def test_the_encoder_cable_goes_on_from_the_drives_hand_over_without_a_kink(L, runs):
    """Requirement 66 (no kinks) and the one-owner rule: the drive's path ends inside the pod,
    beside the column with the largest cord's air inside the pod's rim, with a stated tangent;
    the head's path starts there, on that tangent, and turns from it. From there to the slot's
    cavity it is one smooth line: every bend at the cable's least radius, tangent to the
    straights and to the next bend."""
    c = L.column_h
    p0, tangent = drive.encoder_hand_over()
    pod = drive.encoder_cover_box(c - P.REVEAL)
    assert p0 == pytest.approx((P.HALF + 7.5, 16.8, P.IDLER_Z + 14.0))            # where the cover's rebate and bulge are sized from
    assert p0[0] - P.ENC_LEAD_D_MAX / 2 - drive.CORD_AIR >= pod[0] and pod[0] < p0[0] < pod[1] and pod[2] < p0[1] < pod[3] and pod[4] < p0[2] < pod[5]   # inside the pod
    assert math.hypot(*tangent) == pytest.approx(1.0) and tangent[0] < 0 and tangent[2] < 0                    # toward the column, and down
    way = top.enc_lead_path(c)
    at = top.enc_lead_corners(c)
    assert list(at) == ["hand", "turn", "edge", "mouth", "dive", "cavity", "end"] and way == list(at.values())
    assert way[0] == pytest.approx(p0)
    assert _turn(Vector(*way[1]) - Vector(*way[0]), tangent) < 1e-6                       # its first leg IS the tangent
    pts, d, r = runs["encoder"]
    first = next(Vector(*q) - Vector(*pts[0]) for q in pts[1:] if math.dist(q, pts[0]) > 1e-6)
    assert _turn(first, tangent) <= 1.0                                                   # ...and so is the rounded line's first step
    # the drive's own path arrives on the same tangent
    pod_path = drive.encoder_cable_path(240)
    assert pod_path[-1] == pytest.approx(p0) and _turn(Vector(*pod_path[-1]) - Vector(*pod_path[-2]), tangent) <= 1.0
    # no kink anywhere: the fixture lays each bend in 2-degree steps, so no two neighbouring steps differ by more
    steps = [Vector(*b) - Vector(*a) for a, b in zip(pts, pts[1:]) if math.dist(a, b) > 1e-6]
    assert max(_turn(u, v) for u, v in zip(steps, steps[1:])) <= 2.0 + 0.05
    # each straight is long enough for the bends at its ends (the fixture would have failed), with a little to spare
    legs = [Vector(*b) - Vector(*a) for a, b in zip(way, way[1:])]
    bends = [r * math.tan(math.radians(_turn(u, v)) / 2) for u, v in zip(legs, legs[1:])]
    need = [bends[0]] + [a + b + top.BEND_SPARE for a, b in zip(bends, bends[1:])]
    assert all(leg.length >= n - 1e-6 for leg, n in zip(legs, need)), [(round(leg.length, 2), round(n, 2)) for leg, n in zip(legs, need)]
    assert legs[1].length == pytest.approx(need[1], abs=1e-4)                            # the run between the two bends of the wrap: no longer than it must be


def test_the_encoder_cable_wraps_the_columns_edge_inside_the_cover_and_goes_into_the_slot(L, statics, runs):
    """From the pod it turns out through the notch in the pod's rear wall, comes through the
    cover's front face inside a rebate in the +X wall (open to the front only), wraps the
    column's rounded edge falling steeply, crosses the back face under the arm bracket's foot
    inside the cover's tail and goes into the slot beside the force cable.

    Requirements 24 (cables), 49 (encoder in a matching pod) and 63 (the harness is part of the
    model)."""
    c = L.column_h
    cov, pod = statics["cable_cover"], statics["encoder_cover"]
    at = top.enc_lead_corners(c)
    pts, d, _ = runs["encoder"]
    off = P.HALF + d / 2 + top.CABLE_AIR
    assert at["edge"][1] == pytest.approx(off) and at["mouth"][:2] == pytest.approx((top.ENC_X, off))
    fall = math.degrees(math.asin(-drive.encoder_hand_over()[1][2]))
    run = Vector(*at["edge"]) - Vector(*at["turn"])
    assert math.degrees(math.asin(-run.Z / run.length)) == pytest.approx(fall, abs=1e-6) and fall > 60.0      # steep all the way round
    across = Vector(*at["mouth"]) - Vector(*at["edge"])
    assert math.degrees(math.asin(-across.Z / across.length)) == pytest.approx(top.ENC_CROSS_DEG) and across.Y == pytest.approx(0.0)
    # through the pod's rear wall inside the drive's notch, with air round it
    y_in, y_out = drive.COVER_REAR_Y - drive.COVER_WALL, drive.COVER_REAR_Y
    in_wall = [p for p in pts if y_in - d / 2 <= p[1] <= y_out + d / 2 and p[2] > at["mouth"][2]]
    assert len(in_wall) > 5 and max(p[0] for p in in_wall) + d / 2 < drive.rear_notch(c - P.REVEAL)[0]
    assert _cable_hits(pts, d + 2 * top.CABLE_AIR, {"encoder_cover": pod}) == []
    zone = drive.encoder_lead_zone()
    assert any(zone.is_inside(Vector(*p)) for p in pts)
    for k in MINE_PRINTED:
        assert (zone & statics[k]).volume < 1e-3, k
    # the rebate inside the cover's +X wall: from the cover's front face back to the tail's inner face, as far out and
    # up as the largest cord with its air goes behind that face; where that is past the wall's shell the wall bulges
    # out round it, a shell thick, and no further
    x0, x1, y, z0, z1 = top.enc_entry(c)
    tl = top.cover_tail(c)
    w = P.WALL_SHELL
    assert y == pytest.approx(drive.COVER_REAR_Y + P.REVEAL)
    behind = box(top.ARM_IN, 60.0, y, tl["yi"], c - 150.0, c)
    found = [(pc & behind).bounding_box() for pc in _pieces(pts, d + 2 * top.CABLE_AIR) if (pc & behind).volume > 1e-4]
    assert x1 == pytest.approx(max(b.max.X for b in found), abs=0.1) and z1 == pytest.approx(max(b.max.Z for b in found), abs=0.1)
    assert z0 < at["edge"][2] - d / 2 and x1 + w > top.ARM_OUT
    ramp = x1 - top.ARM_IN                                                       # its lower end, the print's roof, at 45 degrees
    keep = top.enc_taper(c)                                                      # it keeps its full reach this far back, then its outer
    reach = lambda yy: x1 - max(0.0, yy - y - keep)  # noqa: E731                # wall turns in at 45 degrees in plan, with the cord
    assert 0.0 <= keep < tl["yi"] - y and reach(tl["yi"]) > top.ARM_IN + 0.8
    mid = (z0 + ramp + z1) / 2
    for yy in (y + 0.1, y + keep, (y + keep + tl["yi"]) / 2, tl["yi"] - 0.1):
        assert (box(top.ARM_IN + 0.05, reach(yy) - 0.1, yy - 0.04, yy + 0.04, z0 + ramp + 0.1, z1 - 0.1) & cov).volume < 1e-3, yy    # open...
        wall = (_ray((reach(yy) + 0.02, yy, mid), (1, 0, 0), 30.0, 0.05) & cov).volume / 0.05 ** 2
        assert wall >= w - 0.1, yy                                               # ...behind a wall that closes it from +X
    # under the ramp the shell is solid from the rebate's outer wall in: the ramp (a roof in the print) grows from it
    for x in (top.ARM_IN + 1.0, (top.ARM_IN + x1) / 2, x1 - 1.0):
        on = z0 + x - top.ARM_IN
        assert _fill(cov, (x - 0.1, x + 0.1, y + 0.2, y + keep, on - 1.5, on - 0.2)) == pytest.approx(1.0, abs=1e-3), x
    assert cov.bounding_box().max.X == pytest.approx(x1 + w)                     # the bulge: a shell round the rebate
    out_x = (cov & box(top.ARM_OUT + 0.05, 60.0, y - 1.0, 80.0, c - 150.0, c)).bounding_box()
    assert out_x.max.Y <= tl["yi"] + w + 1e-6 and z0 - 10.0 < out_x.min.Z and out_x.max.Z < z1 + w + x1 + w - top.ARM_OUT + 1e-6
    assert _cable_hits(pts, d + 2 * top.CABLE_AIR, {"cable_cover": cov}) == []
    in_cover = [p for p in pts if p[1] + d / 2 > y and p[0] + d / 2 > top.ARM_IN and p[2] > at["mouth"][2]]
    assert len(in_cover) > 5 and all(p[2] < z1 and p[1] + d / 2 < tl["yi"] for p in in_cover)
    assert at["edge"][2] + d < c - P.BRACKET_LEG                                 # onto the back face below the bracket's foot
    # the tail covers it until it is in the slot: from a strip gap under the tail's foot down, the largest cord is under
    # the strip's inner face (behind the hooks only if the slot is as deep as modelled: it passes the mouth with 0.55
    # a side); at the foot it is already inside the face
    inner = P.HALF - P.SLOT_COVER[1]
    strip_top = tl["foot"] - P.SLOT_COVER_GAP
    below = [p for p in _dense(pts, 0.5) if p[2] <= strip_top + 1e-6]
    assert below and all(p[1] + d / 2 + top.CABLE_AIR <= inner + 0.02 for p in below)
    at_foot = [p for p in _dense(pts, 0.5) if abs(p[2] - tl["foot"]) < 0.5]
    assert at_foot and all(p[1] + d / 2 < P.HALF for p in at_foot)
    out = [p for p in pts if p[1] > P.HALF and p[2] < at["edge"][2]]
    assert all((abs(p[0]) + d / 2 <= top.ARM_IN or z0 + p[0] + d / 2 - top.ARM_IN <= p[2] and p[0] + d / 2 <= x1)
               and p[1] + d / 2 <= tl["yi"] + 1e-6 for p in out if p[2] < tl["top"])   # inside the tail, or in the rebate over it
    narrow = [p for p in out if p[2] <= tl["neck"]]                              # below its neck the tail is a channel over the mouth
    assert narrow and all(abs(p[0]) + d / 2 + top.CABLE_AIR <= P.COVER_TAIL[0] + 1e-6 for p in narrow)
    # through the mouth in its middle, 0.55 a side for the largest cord; down the cavity beside the force cable, which
    # came in through the mouth's -X side higher up and has stepped aside under the -X hook
    fo = runs["force"][0]
    sig = P.SIGNAL_CABLE_D_MAX
    assert pts[-1][0] == pytest.approx(top.ENC_X) == 0.0 and top.MOUTH - d / 2 == pytest.approx(0.55)
    assert top.MOUTH - abs(top.FORCE_X) - sig / 2 >= top.CABLE_AIR                 # the force cable's way in, at its largest
    assert fo[-1][0] == pytest.approx(top.FORCE_CAV_X) and P.SLOT_CAVITY_W / 2 - abs(top.FORCE_CAV_X) - sig / 2 == pytest.approx(top.CABLE_AIR)
    assert abs(top.FORCE_CAV_X) - sig / 2 >= top.MOUTH + top.CABLE_AIR             # behind the hook, out of the mouth's way
    assert abs(top.FORCE_CAV_X) - sig / 2 - d / 2 >= 2 * top.CABLE_AIR             # beside the largest cord
    for q, dq in ((fo[-1], sig), (pts[-1], d)):
        assert P.HALF - P.SLOT_DEPTH + dq / 2 + top.CABLE_AIR <= q[1] + 1e-9 and abs(q[0]) + dq / 2 <= P.SLOT_CAVITY_W / 2
    assert fo[-1][1] + sig / 2 == pytest.approx(P.HALF - P.SLOT_LIP - top.CABLE_AIR)  # just under the hook, so even if the slot
    assert P.HALF - SLOT_SEEN_OPEN + top.CABLE_AIR <= fo[-1][1] - sig / 2          # is no deeper than the photo shows it fits


def test_the_signal_cables_keep_their_air_off_the_column_and_the_covers_that_close_over_them(L, statics, runs):
    """Requirement 63, with a margin: grown 0.2 mm all round, neither signal cable touches the
    column, the cable cover, the arm bracket, the top plate or the idler bracket. (The pod's
    notch is the drive's: the clash test covers it at the cable's own diameter.)"""
    near = {k: statics[k] for k in ("column", "cable_cover", "arm_bracket", "top_plate_nx", "idler_bracket", "arm")}
    for name in ("force", "encoder"):
        pts, d, _ = runs[name]
        on_saddle = {"top_plate_nx"} if name == "force" else set()               # the force cable lies on the tab's tie saddle
        assert set(_cable_hits(pts, d + 2 * 0.2, near)) <= on_saddle, name


# --- requirement 40: the rail jig ----------------------------------------------------------
def test_the_rail_jig_centres_the_rail_on_the_column_within_0_125_mm(L, statics):
    """Requirement 40 (travel parallel to the load line)."""
    jig = frame.rail_jig()
    col, rail = statics["column"], statics["rail"]
    assert (jig & col).volume < 1e-3 and (jig & rail).volume < 1e-3
    for dx in (-0.15, 0.15):                                         # its legs bear on the column's sides
        assert ((Pos(dx, 0, 0) * jig) & col).volume > 1.0
    for dx in (-0.1, 0.1):                                           # its channel holds the rail
        assert ((Pos(dx, 0, 0) * rail) & jig).volume > 1.0
    _, inner, chan, _, reach = P.RAIL_JIG
    assert (inner - P.EXT) / 2 + (chan - P.RAIL_W) / 2 <= 0.125 + 1e-9
    # the legs: on the side faces' flats, past the rounded front edges, short of the side slots' mouths
    assert P.FRONT + reach <= -P.SLOT_OPEN / 2 and (P.FRONT + reach) + P.FLAT_HALF >= 8.0
    # a key reaches the rail screw under it through the jig
    z = (jig.bounding_box().min.Z + jig.bounding_box().max.Z) / 2
    f = [f for f in A.rail_fasteners() if abs(f.head[2] - z) < 1e-6]
    assert len(f) == 1 and T._blockers(f[0], {"rail_jig": jig}) == []
    assert "rail_jig" not in statics and "rail_jig" in frame.print_parts(L)


def _rail_of_length(monkeypatch, length: float) -> None:
    """params as for a rail of `length` (one of RAIL_LENGTHS), hung from RAIL_TOP_Z as params derives it."""
    holes = int((length - 2 * P.RAIL_END_MIN) // P.RAIL_PITCH) + 1
    for k, v in (("RAIL_LEN", length), ("RAIL_HOLES", holes), ("RAIL_Z0", P.RAIL_TOP_Z - length),
                 ("RAIL_END", (length - (holes - 1) * P.RAIL_PITCH) / 2)):
        monkeypatch.setattr(P, k, v)


@pytest.mark.parametrize("length", P.RAIL_LENGTHS)
def test_the_rail_jig_fits_at_three_stations_along_the_rail(L, statics, monkeypatch, length):
    """Top, middle and bottom (requirement 40), at either rail length the sources ship
    (requirement 71): the rail goes on a bare column, before the brackets, so only the column
    and the rail matter. At each station the jig sits over one rail screw, and its key hole
    lets the key through to it; the outer stations are 525 mm apart at both lengths."""
    _rail_of_length(monkeypatch, length)
    zs = V.rail_screw_z()
    stations = [zs[1], zs[len(zs) // 2], zs[-2]]
    bare = {"column": statics["column"], "rail": V.rail()}
    assert V.rail().bounding_box().max.Z == pytest.approx(P.RAIL_TOP_Z)
    screws = {round(f.head[2], 3): f for f in A.rail_fasteners()}
    for z in stations:
        jig = frame.rail_jig(z)
        assert _hits(jig, bare) == [], z
        assert T._blockers(screws[round(z, 3)], {"rail_jig": jig}) == [], z
    assert stations[-1] - stations[0] == pytest.approx(525.0) and stations[-1] - stations[0] >= P.TRAVEL_REQUIRED


@pytest.mark.parametrize("length", P.RAIL_LENGTHS)
def test_the_front_strips_run_from_the_plinth_to_the_rails_foot_and_from_its_top_at_either_length(L, monkeypatch, length):
    """The rail hangs from RAIL_TOP_Z, so the upper front strip is the same at both lengths and
    the lower one is 5 mm longer under the 595 mm rail: 82.0 or 87.0 mm, and 72.6 above.

    Requirement 51 (closed slots)."""
    c, g = L.column_h, P.SLOT_COVER_GAP
    _rail_of_length(monkeypatch, length)
    runs = frame.slot_cover_runs(L)["front"]
    assert runs == [pytest.approx((P.WALL_TOP, P.RAIL_TOP_Z - length - g)), pytest.approx((P.RAIL_TOP_Z + g, c - g))]
    assert [round(b - a, 1) for a, b in runs] == ({600.0: [82.0, 72.6], 595.0: [87.0, 72.6]}[length])


# --- requirement 51: slot cover strips -----------------------------------------------------
def _gaps(foot: float, spans, g: float) -> list[tuple[float, float]]:
    """What is left of a slot above `foot` between the things that sit on it, g short of each,
    where at least SLOT_COVER_MIN is left."""
    z, out = foot, []
    for a, b in sorted(spans):
        if a - g - z >= P.SLOT_COVER_MIN:
            out.append((z, a - g))
        z = max(z, b + g)
    return out


def test_every_open_column_slot_carries_a_cover_strip_the_fronts_too(L, statics):
    """All four faces. Front: from the plinth to the rail's foot and from the rail's top to the
    column's top. Back: from where the two cables come out at the foot up to the cable cover's
    tail. -X: from where the switch leads come out at the foot, between the two pairs
    of switch brackets, to the top plate. +X: between the motor and idler brackets (the turret
    and the pod close the rest).

    Requirement 51 (closed slots)."""
    c, g = L.column_h, P.SLOT_COVER_GAP
    runs = frame.slot_cover_runs(L)
    assert set(runs) == {"front", "back", "nx", "px"}
    assert all(b - a >= P.SLOT_COVER_MIN for v in runs.values() for a, b in v)
    span = lambda k: (statics[k].bounding_box().min.Z, statics[k].bounding_box().max.Z)  # noqa: E731
    assert runs["front"] == [pytest.approx((P.WALL_TOP, P.RAIL_Z0 - g)), pytest.approx((P.RAIL_TOP_Z + g, c - g))]
    rail = span("rail")
    assert rail == pytest.approx((P.RAIL_Z0, P.RAIL_TOP_Z), abs=0.5)
    assert runs["back"] == [pytest.approx((frame.back_slot_exit()[1], top.cover_tail(c)["foot"] - g))]
    brackets = [span(endstops.name(k)) for k in endstops.ORDER]
    side = _on_the_side(statics["top_plate_nx"]).bounding_box()
    top_plate = (side.min.Z, side.max.Z)
    assert top_plate[0] == pytest.approx(c - P.TOP_PLATE_REACH)
    want = _gaps(frame.side_slot_exit(), brackets + [top_plate], g)
    assert len(want) == 2 and runs["nx"] == [pytest.approx(w) for w in want]
    assert want[1][1] == pytest.approx(min(b[0] for b in brackets[2:]) - g)
    want = _gaps(P.WALL_TOP, [span("motor_bracket"), span("idler_bracket"), (c, c)], g)
    assert runs["px"] == [pytest.approx(w) for w in want] and len(want) == 1
    mc, pod = span("motor_cover"), span("encoder_cover")
    assert mc[0] <= P.DECK_Z + 2 * P.REVEAL and mc[1] >= want[0][0] - g - 1e-6   # the turret closes the slot below the strip
    assert pod[0] <= want[0][1] + g + 1e-6 and pod[1] >= c - 1.0 - 1e-6          # the pod closes it above
    assert parts.KIND["slot_covers"] == "dark"
    strips = statics["slot_covers"]
    assert len(strips.solids()) == sum(len(v) for v in runs.values()) == 6
    # each strip closes its slot's mouth, its legs in the mouth and its cap wider than it, standing proud of the face
    w, t = P.SLOT_COVER
    cw, proud = P.SLOT_COVER_CAP
    assert 0.0 < P.SLOT_OPEN - w <= 0.3 and cw > P.SLOT_OPEN
    bb = strips.bounding_box()
    out = P.HALF + proud
    assert (bb.min.X, bb.max.X, bb.min.Y, bb.max.Y) == pytest.approx((-out, out, -out, out))
    assert bb.min.Z == pytest.approx(P.WALL_TOP) and bb.max.Z == pytest.approx(c - g)
    assert strips.volume == pytest.approx((w * t + cw * proud) * sum(b - a for v in runs.values() for a, b in v), rel=1e-6)
    rest = {k: v for k, v in statics.items() if k != "slot_covers"}
    assert _hits(strips, rest) == []
    for cz in (L.hard_lo, (L.soft_lo + L.soft_hi) / 2, L.hard_hi):
        assert _hits(strips, A.moving_parts(cz)) == []
    for f in A.rail_fasteners():                                     # no strip over a rail screw
        assert runs["front"][0][1] < f.head[2] < runs["front"][1][0]


def test_the_bought_strip_stands_proud_and_clears_every_part_at_both_ends_of_its_depth(L, statics):
    """5537T25 is rigid and stands SLOT_COVER_CAP[1] proud of the face. Drawn that way, with its
    legs as deep as the drawn strip and as SLOT_COVER_IN_MAX, every piece clears every part
    that sits on or over its slot, and the carriage's travel. At the back the foot hood's brow
    stands a FIT off the cap over the mouth, so the hood goes straight on and off past the
    back piece at every height of its push.

    Requirement 51 (closed slots)."""
    runs = frame.slot_cover_runs(L)
    rest = {k: v for k, v in statics.items() if k != "slot_covers"}
    moving = [A.moving_parts(cz) for cz in (L.hard_lo, (L.soft_lo + L.soft_hi) / 2, L.hard_hi)]
    for depth in (P.SLOT_COVER[1], P.SLOT_COVER_IN_MAX):
        for face, v in runs.items():
            for a, b in v:
                piece = frame.strip_section(face, a, b, depth)
                assert _hits(piece, rest) == [], (face, a, depth)
                assert all(_hits(piece, m) == [] for m in moving), (face, a, depth)
    hood = statics["foot_hood"]
    back = frame.strip_section("back", *runs["back"][0])
    for dz in (0.0, 0.5, 1.0, 2.0, 3.0, 5.0, 10.0, 15.0, 20.0, 25.0):
        assert (Pos(0.0, 0.0, dz) * hood).distance_to(back) >= P.FIT - 1e-6, dz


def test_only_the_pieces_cables_turn_out_under_are_trimmed_and_every_piece_leaves_every_cable_its_air(L):
    """Every strip piece, against every cable at both sizes. The pieces cables turn out of the
    mouth just under (frame.cable_pieces: the back piece over the encoder's cord and the
    lower -X piece over the switch leads) leave each cable CABLE_AIR with legs
    SLOT_COVER_IN_CABLE deep, but not with legs as deep as SLOT_COVER_IN_MAX, and the
    tightest of them not with legs a tenth deeper. Every other piece leaves each cable its air
    with legs SLOT_COVER_IN_MAX deep and as deep as 5537T25's drawing scales to.

    Requirement 51 (closed slots)."""
    import re

    import numpy as np

    import harness as HN
    import sourcing as S
    w, cw, proud = P.SLOT_COVER[0], *P.SLOT_COVER_CAP
    pts = np.array([(*p, HN.STOCK[s.stock].d / 2) for big in (False, True) for ch in HN.chains(L, big).values()
                    for chain in ch for s in chain for p in s.points(0.05)])
    across = {"front": (0, 1, -1), "back": (0, 1, 1), "nx": (1, 0, -1), "px": (1, 0, 1)}   # along the face, out, sign

    def air(face, z0, z1, depth):
        u, n, sign = across[face]
        local = np.column_stack((pts[:, u], sign * pts[:, n], pts[:, 2]))
        out = np.inf
        for half, a, b in ((cw / 2, P.HALF, P.HALF + proud), (w / 2, P.HALF - depth, P.HALF)):
            lo, hi = np.array((-half, a, z0)), np.array((half, b, z1))
            out = np.minimum(out, np.linalg.norm(np.maximum(np.maximum(lo - local, 0.0), local - hi), axis=1))
        return float(np.min(out - pts[:, 3]))

    (drawing,) = [float(re.search(r"scales to about ([\d.]+)", c.what)[1]) for c in S.record("slot_cover").checks
                  if c.param == "SLOT_COVER_IN_MAX"]
    assert P.SLOT_COVER[1] < P.SLOT_COVER_IN_CABLE < P.SLOT_COVER_IN_MAX < drawing
    runs = frame.slot_cover_runs(L)
    cable = frame.cable_pieces(L)
    assert cable == [("back", *runs["back"][0]), ("nx", *runs["nx"][0])]
    for face, v in runs.items():
        for z0, z1 in v:
            if (face, z0, z1) in cable:
                assert air(face, z0, z1, P.SLOT_COVER_IN_CABLE) >= top.CABLE_AIR, (face, z0)
                assert air(face, z0, z1, P.SLOT_COVER_IN_MAX) < top.CABLE_AIR, (face, z0)
            else:
                for depth in (P.SLOT_COVER_IN_MAX, drawing):
                    assert air(face, z0, z1, depth) >= top.CABLE_AIR, (face, z0, depth)
    assert min(air(*piece, P.SLOT_COVER_IN_CABLE + 0.1) for piece in cable) < top.CABLE_AIR


def test_the_strips_run_down_into_the_plinth_at_the_columns_foot(L, statics):
    """At the front and +X the strip runs down to the tray walls' tops (z 42), below the deck,
    so no open slot shows above the plinth. At -X it runs down past the deck's top, into the
    lid's cut-out, to where the switch leads turn out of the mouth over the corner bracket's
    leg: no lead shows over the deck. At the back it stops where the two signal cables, on
    their least bend, come out to it.

    Requirement 51 (closed slots)."""
    runs = frame.slot_cover_runs(L)
    assert runs["front"][0][0] == P.WALL_TOP < P.DECK_Z
    foot = frame.side_slot_exit()
    assert runs["nx"][0][0] == pytest.approx(foot) and P.WALL_TOP < foot < P.DECK_Z - 0.5
    d, r = 2 * endstops.LEAD_D, endstops.LANE_Y                    # a lead (two cores), and the bend it leaves the slot on
    level = P.BRACKET_LEG + d / 2 + top.CABLE_AIR                  # its centre line, level over the corner bracket's leg
    behind = P.HALF - P.SLOT_LIP - d / 2 - top.CABLE_AIR           # ...and coming down behind the hooks, from the column's axis
    inner = P.HALF - P.SLOT_COVER[1]                               # the strip's inner face
    upper = level + r - math.sqrt((r - d / 2) ** 2 - (r - (inner - behind)) ** 2)   # the lead's upper side where it meets that face
    assert foot == pytest.approx(upper + top.CABLE_AIR) and level + d / 2 < foot
    start, stop = frame.back_slot_exit()
    assert stop == P.FOOT_STRIP_STOP and runs["back"][0][0] == pytest.approx(stop)
    out = (P.HALF - P.SLOT_COVER[1]) - top.ENC_D / 2 - top.CABLE_AIR - top.SLOT_CAV_Y      # the largest cord's way out to the strip
    assert stop == pytest.approx(start - math.sqrt(top.ENC_R ** 2 - (top.ENC_R - out) ** 2))
    # with no bracket over the back slot's mouth, the stop is where the largest cord's bend out of the mouth puts it
    assert stop == pytest.approx(P.DECK_Z + 7.6)
    assert stop + P.WALL_SHELL - (P.DECK_Z + P.REVEAL) == pytest.approx(9.0, abs=0.05)    # the hood, its roof a shell over the stop
    ch = frame.slot_channels(L)
    assert ch["slot-back"][4:] == pytest.approx((stop, runs["back"][0][1]))
    assert ch["slot-nx"][:2] == pytest.approx((-P.HALF, -P.HALF + P.SLOT_DEPTH))


def test_the_x_strip_is_open_at_the_four_switch_brackets_and_nowhere_else(L, statics):
    """frame.slot_cover_runs leaves the -X strip open exactly where endstops.strip_gaps says
    (the four brackets, each with its usual gap), and the top plate ends it. What else is
    left open between the foot and the top plate is only the reveal between the two brackets
    of a pair and the one under the top plate, too short for a piece of strip.

    Requirements 51 (closed slots), 61 (four switches, each adjustable on its own) and 69
    (adjustable switches keep their wiring)."""
    c, g = L.column_h, P.SLOT_COVER_GAP
    gaps = endstops.strip_gaps(L)
    assert len(gaps) == 4 and gaps == sorted(gaps)
    for k, (a, b) in zip(endstops.ORDER, gaps):                    # each gap is its bracket, end to end (a stop pad
        bb = statics[endstops.name(k)].bounding_box()              # stands half a reveal proud of one end)
        assert (a, b) == pytest.approx((bb.min.Z, bb.max.Z), abs=P.REVEAL / 2 + 1e-6) and b - a == pytest.approx(endstops.LENGTH), k
    runs = frame.slot_cover_runs(L)["nx"]
    foot, end = frame.side_slot_exit(), c - P.TOP_PLATE_REACH
    covered = sum(b - a for a, b in runs)
    taken = sum(b - a + 2 * g for a, b in gaps)                    # each bracket and the gap each side of it
    left = (end - foot) - covered - taken
    assert -2 * g - 1e-6 <= left <= 1e-6                           # nothing more: the brackets of a pair share their reveal
    edges = sorted(z for run in runs for z in run)
    ends = sorted([foot, end - g] + [z for a, b in gaps for z in (a - g, b + g)])
    assert all(any(abs(z - e) < 1e-6 for e in ends) for z in edges)                 # every strip end is one of those
    # the pieces follow a bracket that is moved
    low, high = endstops.bracket_range(L, "soft_hi")
    at = endstops.pushed(L, "soft_hi", (2 * low + high) / 3)
    moved = frame.slot_cover_runs(L, at)["nx"]
    assert len(moved) == 3 and moved != runs
    for a, b in endstops.strip_gaps(L, at):
        assert all(q <= a - g + 1e-6 or p >= b + g - 1e-6 for p, q in moved)


def test_no_strip_end_sits_on_a_switch_lead(L, statics):
    """Each lead goes in behind the slot's hooks inside its own bracket's length, so a strip
    piece that starts its gap past the bracket lies over the cavity, not over a lead: no core
    touches a strip, and each lead is behind a hook well before the nearest strip end.

    Requirements 51 (closed slots) and 69 (adjustable switches keep their wiring)."""
    g = P.SLOT_COVER_GAP
    strips = statics["slot_covers"]
    runs = frame.slot_cover_runs(L)["nx"]
    edges = [z for run in runs for z in run]
    for k in endstops.ORDER:
        z_in = endstops.entry_z(k, L.switch_z(k))
        a, b = endstops.bracket_z(k, L.switch_z(k))
        assert a + 1.0 < z_in < b - 1.0, k                          # the way in is inside the bracket
        assert min(abs(z - z_in) for z in edges) >= endstops.ENTRY_T + g - 1e-6, k   # ...its depth and a gap from any strip end
        for i, core in enumerate(endstops.lead_solids(L, k)):
            assert (core & strips).volume < 1e-3, (k, i)


def test_the_cables_in_the_back_slot_lie_under_the_strip(L, statics, runs):
    """Both cables go into the back slot's cavity, behind the hooks, under the cable cover's
    tail; the strip closes the mouth over them from just under the tail's key.

    Requirements 24 (cables) and 51 (closed slots)."""
    (z0, z1), = frame.slot_cover_runs(L)["back"]
    tl = top.cover_tail(L.column_h)
    assert z1 == pytest.approx(tl["foot"] - P.SLOT_COVER_GAP)
    # the largest cord on the floor the photo shows (the slot may be no deeper) stands into the mouth, but under the strip
    assert (P.HALF - SLOT_SEEN_OPEN) + top.CABLE_AIR + top.ENC_D + top.CABLE_AIR <= P.HALF - P.SLOT_COVER[1]
    # the strip's section is on no drawing. The deepest that still leaves the cord that room is SLOT_COVER_IN_MAX, and the
    # tail is as long as that strip needs: where it starts, a gap under the tail's foot, the largest cord is already
    # CABLE_AIR inside its inner face. The strip drawn is shallower and has more
    assert P.SLOT_COVER_IN_MAX == pytest.approx(SLOT_SEEN_OPEN - top.ENC_D - 2 * top.CABLE_AIR) == 2.9 > P.SLOT_COVER[1]
    cord = top._on_way_into_cavity(L.column_h, P.HALF - P.SLOT_COVER_IN_MAX - top.CABLE_AIR - top.ENC_D / 2)
    assert tl["foot"] - P.SLOT_COVER_GAP <= cord + 1e-6
    assert cord < top._on_way_into_cavity(L.column_h, P.HALF - P.SLOT_COVER[1] - top.CABLE_AIR - top.ENC_D / 2)
    for name in ("force", "encoder"):
        pts, d, _ = runs[name]
        x, y, z = pts[-1]
        assert tl["foot"] < z < tl["top"] or z < z1, name                        # under the tail, or already under the strip
        assert P.HALF - P.SLOT_DEPTH + d / 2 <= y <= P.HALF - P.SLOT_LIP - d / 2       # in the cavity
        assert abs(x) + d / 2 <= P.SLOT_CAVITY_W / 2
        assert _cable_hits(pts, d, {"slot_covers": statics["slot_covers"]}) == []
