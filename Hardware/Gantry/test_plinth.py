"""The Cross Plinth (requirements 13-16, 22, 24, 25, 27, 50, 62, 64, 65):
skeleton, ballast, feet, trays, lids, drip tray, end closures, the seams between them and the
harness anchors the trays carry.

    .venv/bin/pytest -q test_plinth.py        # one layout(), then the checks: a few minutes
"""

import math

import numpy as np
import pytest
from build123d import Compound, GeomType, Location, Plane, Pos, Vector, Vertex, extrude, mirror

import assembly as A
import hardware as HW
import loadtrain as LT
import params as P
import render
import vitamins as V
import vitamins_plinth as VP
from geom import box, cyl_z
from parts import drive as D
from parts import frame as FR
from parts import plinth as PL
import test_fit as T
from conftest import SLOT_SEEN_OPEN, apart

PRINTS = list(PL.PRINT_UP)
SKELETON = ("xbeam", "spoke_f", "spoke_r")
BALLAST = VP.BALLAST
TURRET = "motor_cover"            # the motor turret (parts.drive): it comes off before the right-hand lids
GROMMET = PL.GROMMET              # the grommet in the motor leads' slot, under the turret
HP, ZT, ZD, END = PL.HP, PL.ZT, PL.ZD, PL.END


@pytest.fixture(scope="module")
def prints():
    return PL.plinth_prints()


@pytest.fixture(scope="module")
def printed(prints):
    """One of each print, as print_parts() gives them (built from `prints`, not built twice)."""
    out = {k: v for k, v in prints.items() if k not in PL.CLOSURES + PL.FEET}
    return out | {k: PL._closure(riser) for k, riser in PL.CLOSURE_PRINTS.items()} | {PL.FOOT: prints["foot_rr"]}


@pytest.fixture(scope="module")
def skeleton():
    return PL.skeleton_parts()


@pytest.fixture(scope="module")
def world(L, statics):
    """Every part of the machine with its bounding box (the carriage at the top of its travel)."""
    parts = statics | A.moving_parts(L.soft_hi)
    return {k: (p, p.bounding_box()) for k, p in parts.items()}


def _fasteners(parts):
    return [f for p in parts.values() for f in getattr(p, "fasteners", [])]


def _overlaps(part, world, skip=(), tol: float = 1e-3) -> dict[str, float]:
    """Overlap volume of `part` with each part of `world` (name -> (part, bounding box))."""
    bb = part.bounding_box()
    out = {}
    for k, (p, b) in world.items():
        if k in skip or apart(bb, b):
            continue
        v = (part & p).volume
        if v > tol:
            out[k] = round(v, 3)
    return out


def _vol(part, x0, x1, y0, y1, z0, z1) -> float:
    return (part & box(x0, x1, y0, y1, z0, z1)).volume


# --- printing ---------------------------------------------------------------------------
def test_print_parts_gives_one_of_each_design_under_its_print_name(printed):
    """Requirement 55 (one description per part)."""
    assert set(printed) == set(PL.PRINT_UP) == set(PL.QTY)
    assert PL.QTY["end_closure"] == 3 and PL.QTY["end_closure_front"] == 1
    assert sum(PL.QTY[k] for k in PL.CLOSURE_PRINTS) == len(PL.CLOSURES) == 4
    assert PL.QTY[PL.FOOT] == len(PL.FEET) == 4


@pytest.mark.parametrize("name", PRINTS)
def test_each_plinth_print_is_one_valid_solid_that_prints_without_support_on_the_bed(printed, name):
    """Requirements 17 (no supports) and 18 (bed)."""
    p = printed[name]
    assert len(p.solids()) == 1 and all(s.is_valid for s in p.solids())
    bed = A.on_bed(name, p)
    assert T._overhangs(bed) == []
    bb = bed.bounding_box()
    assert bb.size.X <= P.BED[0] and bb.size.Y <= P.BED[1] and bb.size.Z <= P.BED[2]


def test_only_the_drip_tray_is_accent_grey_and_every_other_plinth_print_is_charcoal():
    """Requirement 33 (colour)."""
    for name in list(PL.PRINT_UP) + list(PL.CLOSURES) + list(PL.FEET):
        assert PL.KIND[name] == ("accent" if name == "drip_tray" else "printed"), name


# --- fit, without the layout --------------------------------------------------------------
def test_the_skeleton_ballast_trays_lids_drip_tray_and_closures_do_not_overlap(prints, skeleton):
    """Requirement 25 (clearances)."""
    allp = prints | skeleton
    assert A.clashes(allp, allp) == []


def test_the_spokes_rest_on_the_tray_lips_and_the_column_stands_on_the_x_beam(skeleton):
    """Requirement 14 (base)."""
    for name in ("spoke_f", "spoke_r"):
        assert skeleton[name].bounding_box().min.Z == pytest.approx(PL.ZF)
    lip = box(P.LIP[0], P.LIP[1], 24.0, 168.0, PL.ZB, PL.ZF)
    assert lip.bounding_box().max.Z == pytest.approx(skeleton["spoke_r"].bounding_box().min.Z)
    assert skeleton["xbeam"].bounding_box().max.Z == pytest.approx(0.0)


def test_the_spokes_bear_on_the_lips_inside_the_flat_of_the_profiles_face():
    """The face is flat only between the slot's hooks and the corner radius.

    Requirement 14 (base)."""
    flat = (P.SLOT_OPEN / 2, P.HALF - P.EXT_R)
    assert min(P.LIP[1], flat[1]) - max(P.LIP[0], flat[0]) >= 6.0


def test_the_plinth_is_350_square_and_104_tall_on_its_feet(prints, skeleton):
    """Requirement 16. Nothing stands outside the square: the outside cables plug in inside the
    rear bays (requirement 64, the console's port pockets). The height is the deck's: the hood
    behind the column's foot and the grommet under the turret stand on it."""
    housing = [v for k, v in prints.items() if k not in (PL.HOOD, GROMMET)]
    bb = Compound(children=housing + [skeleton[f"foot_pad_{q}"] for q in PL.QUADS]).bounding_box()
    assert (bb.min.X, bb.max.X, bb.min.Y, bb.max.Y) == pytest.approx((-175, 175, -175, 175), abs=0.01)
    assert (bb.min.Z, bb.max.Z) == pytest.approx((P.BENCH_Z, P.DECK_Z), abs=0.01)
    assert P.DECK_Z - P.BENCH_Z == pytest.approx(104.0)
    assert not [k for k, v in prints.items() if v.bounding_box().max.Y > HP + 1e-6]


# --- fasteners ----------------------------------------------------------------------------
def test_every_skeleton_and_tray_screw_has_its_t_nut_in_a_slot_cavity_and_passes_its_holes(prints, skeleton):
    """Requirement 19 (no inserts, no tapping)."""
    exts = {k: skeleton[k] for k in SKELETON} | {"column": V.column(200.0)}
    fs = [f for f in _fasteners(prints | skeleton) if f.entry is not None]
    assert len(fs) >= 12 + 8 + 4
    solid = prints | skeleton
    for f in fs:
        nut = HW.tnut(f)
        assert [k for k, v in exts.items() if (nut & v).volume > 1e-3] == [], f
        assert [k for k, v in exts.items() if nut.bounding_box().is_inside(v.bounding_box())], f
        sc = HW.screw(f)
        assert [k for k, v in solid.items() if (sc & v).volume > 0.05] == [], f


def test_every_t_nut_screw_engages_its_t_nut_under_the_measured_lip_and_stays_off_the_slot_floor(prints, skeleton):
    """Against SLOT_LIP 4.6 (measured). Every one is the length hardware.tnut_length picks:
    no screw is lengthened by hand to save a size.

    Requirements 19 (no inserts, no tapping) and 35 (bought parts)."""
    assert P.SLOT_LIP == pytest.approx(4.6)
    n = 0
    for f in _fasteners(prints | skeleton):
        if f.entry is None:
            continue
        through = math.dist(f.head, f.entry)
        reach = f.length - through
        assert reach - (P.SLOT_LIP + 0.3) >= P.TNUT_ENGAGE["M5"], f
        assert reach <= P.SLOT_DEPTH, f
        assert f.length in HW.STOCK_LEN
        assert f.length == HW.tnut_length(through), f
        n += 1
    assert n >= 12 + 8 + 4


def test_each_tray_takes_its_place_from_the_cross_on_three_pads_round_its_frame_screws(prints, skeleton):
    """Requirement 62: the trays register on the aluminium, not on each other. Round each
    frame screw the wall is carried out to the cross's face, on the flats either side of the
    slot mouth; everywhere else the seam face stands SEAM - HALF off it. Three pads on two
    faces at right angles fix a tray in the plane; the floor lip under the spoke sets its height."""
    gap = P.SEAM - P.HALF
    assert gap == pytest.approx(0.5) and PL.PAD_D / 2 - P.SLOT_OPEN / 2 >= 3.5       # a 3.5 mm land each side of the mouth
    cross = {k: skeleton[k] for k in SKELETON}
    for q, (qx, qy) in PL.QUADS.items():
        tray = prints[f"tray_{q}"]
        pads = PL.register_pads(qx, qy)
        assert sorted(a for a, _ in pads) == ["x", "y", "y"]
        for axis, c in pads:
            s = qy if axis == "y" else qx
            n0, n1 = sorted((s * (P.HALF + 0.02), s * (P.SEAM - 0.02)))

            def probe(a0, a1):
                """Between the cross's face and the seam face, a0..a1 along the wall from the screw's axis."""
                lo, hi = sorted((c + a0, c + a1))
                if axis == "y":
                    return box(lo, hi, n0, n1, PL.SLOT_Z - 2.0, PL.SLOT_Z + 2.0)
                return box(n0, n1, lo, hi, PL.SLOT_Z - 2.0, PL.SLOT_Z + 2.0)

            for side in (-1, 1):
                land = probe(side * (P.SLOT_OPEN / 2 + 0.5), side * (PL.PAD_D / 2 - 1.0))
                assert (tray & land).volume == pytest.approx(land.volume, rel=1e-6), (q, axis, c)
                assert (tray & probe(side * (PL.PAD_D / 2 + 2.0), side * (PL.PAD_D / 2 + 6.0))).volume < 1e-9, (q, axis, c)
        assert A.clashes({q: tray}, cross) == []


def test_the_twelve_frame_screws_are_m5_x_16_into_the_cross(prints):
    """Requirement 19 (no inserts, no tapping)."""
    trays = {k: v for k, v in prints.items() if k.startswith("tray_")}
    frame = [f for f in _fasteners(trays) if f.entry is not None and f.size == "M5" and abs(f.head[2] + 20) < 1e-6
             and (abs(abs(f.entry[1]) - P.HALF) < 1e-6 or abs(abs(f.entry[0]) - P.HALF) < 1e-6)]
    assert len(frame) >= 12
    assert {f.length for f in frame} == {16.0}


def test_the_twelve_frame_screws_go_into_hammer_nuts_set_before_the_skeleton_goes_in(prints):
    """They are placed blind: once the skeleton is down no hand reaches the slots, so each
    screw is fitted before the parts that cover it, into a hammer nut dropped in, turned under
    the hooks and left at its mark (tools/accesscheck.py, check (e), proves each drops in and
    turns).

    Requirement 20 (reach, in the order it is built)."""
    frame = [f for k, v in prints.items() if k.startswith("tray_") for f in v.fasteners
             if f.entry is not None and f.before == PL._later()]
    assert len(frame) == 12
    assert {HW.tnut_size(f) for f in frame} == {P.TNUT}
    assert {HW.tnut_record_id(f) for f in frame} == {"tnut_m5_hammer"}


def test_the_eight_column_foot_screws_stop_inside_the_slot_depth_the_photo_shows(skeleton):
    """The column stands on these: two in each of the four corner brackets. The coin hid the
    slot's floor: the cavity is seen open to 10.5 mm and assumed open to SLOT_DEPTH. A screw
    one stock size longer would end 0.2 mm short of that assumed floor and could bottom on a
    real one, leaving the foot loose while it feels tight. The 80/20 40-4302's 6 mm legs take
    M5 x 16 flanged button heads, whose flange spans the 8.3 holes.

    Requirements 14 (base) and 35 (bought parts)."""
    fs = [f for k, v in skeleton.items() if k.startswith("bracket_") for f in v.fasteners]
    assert len(fs) == 8
    assert P.BRACKET_T == pytest.approx(6.0) and P.BRACKET_HOLE_D == pytest.approx(8.3)
    assert VP.BRACKET_SCREW_L == HW.tnut_length(P.BRACKET_T) == 16.0
    assert {(f.size, f.length, f.countersunk, f.button_flange) for f in fs} == {("M5", VP.BRACKET_SCREW_L, False, True)}
    assert P.FLANGE_HEAD["M5"][0] >= P.BRACKET_HOLE_D + 3.0                   # 1.5 mm of flange bears all round
    for f in fs:
        tip = f.length - math.dist(f.head, f.entry)
        assert tip <= SLOT_SEEN_OPEN
        assert tip - (P.SLOT_LIP + 0.3) >= P.TNUT_ENGAGE["M5"]               # and the thread the T-nut needs is engaged


def test_the_corner_brackets_are_plain_extruded_ls_with_one_hole_per_leg(skeleton):
    """80/20 40-4302 as drawn: 40 x 40 legs, 36 wide, 6 thick, an 8.3 hole 20 from the heel in
    each, no gussets. One on each face of the column's foot; the rear one's upright leg is
    cut down (the next test).

    Requirements 14 (base) and 71 (bought from McMaster-Carr or Digi-Key)."""
    leg, w, t = P.BRACKET_LEG, P.BRACKET_W, P.BRACKET_T
    plain = leg * w * t * 2 - w * t * t
    holes = math.pi * P.BRACKET_HOLE_D ** 2 / 4 * t * 2
    assert VP.BRACKETS == ("px", "py", "nx", "ny") and VP.REAR == "py"
    assert {k for k in skeleton if k.startswith("bracket_")} == {f"bracket_{p}" for p in VP.BRACKETS}
    for p in VP.BRACKETS:
        b = skeleton[f"bracket_{p}"]
        up = P.REAR_BRACKET[2] if p == VP.REAR else leg
        assert len(b.solids()) == 1
        assert b.volume == pytest.approx(plain - holes - (leg - up) * w * t, rel=2e-3), p
        bb = b.bounding_box()
        assert sorted((bb.size.X, bb.size.Y)) == pytest.approx(sorted((leg, w))) and bb.size.Z == pytest.approx(up)
        assert PL.KIND[f"bracket_{p}"] == "dark" and VP.DENSITY[f"bracket_{p}"] == pytest.approx(2.70)


def test_the_rear_bracket_is_a_40_4302_with_its_upright_leg_cut_just_above_its_screws_flange(skeleton, world):
    """Requirement 14 on the back face: the same bought bracket as the other three, its
    upright leg sawn off and filed at REAR_BRACKET[2]. The cut clears the flange of the
    screw in that leg's own hole and leaves aluminium over the hole; everything else is the
    drawing's. It stands on the rear spoke's top against the column's back face, one M5 into
    the back slot and one into the spoke's top slot, and nothing else of the machine is in
    it."""
    w, base, up, t = P.REAR_BRACKET
    assert (w, base, t) == (P.BRACKET_W, P.BRACKET_LEG, P.BRACKET_T) and up == pytest.approx(26.0)
    flange = P.FLANGE_HEAD["M5"][0] / 2
    assert P.BRACKET_HOLE + flange <= up <= P.BRACKET_HOLE + flange + 0.5         # the cut: as low as the flange lets it be
    assert up - (P.BRACKET_HOLE + P.BRACKET_HOLE_D / 2) >= 1.5                    # metal left over the hole
    b = skeleton[f"bracket_{VP.REAR}"]
    bb = b.bounding_box()
    assert (bb.min.X, bb.max.X, bb.min.Y, bb.max.Y, bb.min.Z, bb.max.Z) == pytest.approx(
        (-w / 2, w / 2, P.HALF, P.HALF + base, 0.0, up))
    face, foot = b.fasteners
    assert face.head == pytest.approx((0.0, P.HALF + t, P.BRACKET_HOLE)) and face.dir == (0, -1, 0) and face.slot == "z"
    assert foot.head == pytest.approx((0.0, P.HALF + P.BRACKET_HOLE, t)) and foot.dir == (0, 0, -1) and foot.slot == "y"
    assert all(f.before == PL.SKELETON_BEFORE and f.button_flange for f in b.fasteners)
    clash = _overlaps(b, world, skip=(f"bracket_{VP.REAR}",), tol=0.01)
    assert clash == {}, clash
    assert "rear_bracket" not in PL.PRINT_UP and "rear_bracket" not in world      # no printed bracket is left


def test_the_plinths_own_screws_are_four_kinds(prints, skeleton):
    """M5 x 16 (frame), M5 x 16 flanged button heads (the corner brackets), countersunk M5 x 25
    (both ballast flats and the four feet), M3 x 10 (lids): each one a sourcing record.

    Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    import sourcing
    mine = [f for k, v in (prints | skeleton).items() for f in getattr(v, "fasteners", [])
            if k.startswith(("lid_", "bracket_", "ballast", "foot_"))]
    mine += [f for k, v in prints.items() if k.startswith("tray_") for f in v.fasteners
             if f.entry is not None and f.before == PL._later()]
    assert len([f for f in mine if f.bench and f.countersunk and f.entry is None]) == 4      # the feet
    ids = {HW.record_id(f) for f in mine}
    assert ids == {"m5x16", "m5x16_button_flange", "m5x25_csk", "m3x10"}
    assert ids <= set(sourcing.BY_ID)


def test_every_nut_sits_in_its_trap(prints):
    """Requirement 19 (no inserts, no tapping)."""
    fs = [f for f in _fasteners(prints) if f.nut_at is not None]
    assert len(fs) >= 4 + 6
    for f in fs:
        n = HW.nut(f)
        assert [k for k, v in prints.items() if (n & v).volume > 0.05] == [], f


def test_no_fastener_head_sits_on_the_plinth_top_front_or_bevel(prints):
    """Requirement 34 (fasteners)."""
    for f in _fasteners(prints):
        x, y, z = f.head
        assert not (z > P.WALL_TOP - 0.5 and abs(x) < 175 and abs(y) < 175 and f.dir[2] < 0), f   # on the deck
        if y < -130:
            assert f.dir[1] <= 0 or z < 0, f       # nothing driven in from the front face or the bevel


def test_the_drip_tray_holds_100_ml_and_its_opening_covers_the_drip_footprint(prints):
    """Requirement 27 (drip tray)."""
    assert PL.drip_capacity_ml() >= 100.0
    d = prints["drip_tray"]
    probe = box(-10, 10, -110, -90, P.DECK_Z - 1.0, P.DECK_Z + 1.0)       # the open top over the footprint
    assert (probe & d).volume < 1e-6
    floor = box(-10, 10, -110, -90, 0.0, 2.4)
    assert (floor & d).volume == pytest.approx(floor.volume, rel=1e-3)
    bb = d.bounding_box()
    assert bb.min.Y <= P.LOAD_Y - 15 - 50 and bb.max.Y >= P.LOAD_Y + 15


# --- end closures (requirement 50) ----------------------------------------------------------
def test_no_bought_end_cap_is_left_and_each_arm_end_carries_a_printed_closure(prints, skeleton):
    """Requirement 50 (no raw ends)."""
    assert not [k for k in prints | skeleton if "endcap" in k or "end_cap" in k]
    for pose, (axis, sign) in {"px": ("X", 1), "nx": ("X", -1), "py": ("Y", 1), "ny": ("Y", -1)}.items():
        bb = prints[f"end_closure_{pose}"].bounding_box()
        lo, hi = getattr(bb.min, axis), getattr(bb.max, axis)
        outer, inner = (hi, lo) if sign > 0 else (lo, hi)
        assert outer == pytest.approx(sign * HP, abs=1e-6)                 # flush with the plinth's face
        assert inner == pytest.approx(sign * (END - P.CLOSURE_PEG[1]), abs=1e-6)
        across = "Y" if axis == "X" else "X"
        wide = P.HALF + PL.JOINT_FLOOR                                      # behind the reveal; its face is the cross's width
        assert (getattr(bb.min, across), getattr(bb.max, across)) == pytest.approx((-wide, wide), abs=1e-6)
        assert bb.min.Z == pytest.approx(PL.ZB, abs=1e-6)                   # down to the trays' bottom line
        assert bb.max.Z == pytest.approx((0.0 if pose == PL.CLOSURE_FRONT else ZT) - P.FIT, abs=1e-6)


def test_the_closure_is_one_design_a_plate_the_cross_s_width_with_the_trays_own_edges(printed):
    """The same plate, pegs and slot at all four ends; the three risered ones are one print.
    It is a panel in the plinth's wall, from the bottom line up, so it has the wall's
    edges and no round of its own: C1 down both sides, C0.6 along the foot, and the step
    under the lid (or under the drip tray's foot) that the trays' walls have.

    Requirement 50 (no raw ends)."""
    tall, front = printed["end_closure"], printed["end_closure_front"]
    below = box(END - 20.0, HP + 1.0, -30.0, 30.0, PL.ZB - 1.0, -P.REVEAL - P.C_EDGE - 0.01)
    assert (tall & below).volume == pytest.approx((front & below).volume, rel=1e-6)   # identical up to the front one's top
    assert P.SEAM_SHOWN - P.HALF == pytest.approx(P.REVEAL)                # a reveal inside the trays' faces beside it
    for part, top in ((tall, ZT), (front, 0.0)):
        assert [f.geom_type for f in part.faces() if f.geom_type != GeomType.PLANE] == []
        skin = (part & box(HP - 0.05, HP, -30.0, 30.0, -30.0, -10.0)).bounding_box()
        assert (skin.min.Y, skin.max.Y) == pytest.approx((-P.HALF + P.C_EDGE, P.HALF - P.C_EDGE), abs=0.06)
        face = (part & box(HP - 0.05, HP, -5.0, 5.0, -60.0, 60.0)).bounding_box()
        assert face.min.Z == pytest.approx(PL.ZB + P.C_FOOT, abs=0.06)
        assert face.max.Z == pytest.approx(top - P.REVEAL - P.C_EDGE, abs=0.06)      # C1, then the reveal's floor
        floor = box(HP - P.REVEAL_DEPTH + 0.05, HP - P.C_EDGE - 0.05, -5.0, 5.0, top - P.REVEAL - 0.3, top - P.REVEAL)
        assert (part & floor).volume == pytest.approx(floor.volume, rel=1e-6)
        assert _vol(part, HP - P.REVEAL_DEPTH + 0.05, HP + 1.0, -30.0, 30.0, top - P.REVEAL + 0.01, top + 1.0) < 1e-9
        seat = box(END + 0.5, HP - P.REVEAL_DEPTH - P.REVEAL, -5.0, 5.0, top - P.REVEAL, top - P.FIT - 0.01)
        assert (part & seat).volume == pytest.approx(seat.volume, rel=1e-6)
        # the joint down each side: the cross's own width for the reveal's depth, then a floor that widens
        # at 45 degrees to a FIT off the trays' faces
        f = P.SEAM_SHOWN - P.HALF - P.FIT
        assert PL.JOINT_FLOOR == pytest.approx(f) and f == pytest.approx(0.75)
        slot = (part & box(HP - P.REVEAL_DEPTH + 0.02, HP - P.C_EDGE - 0.02, -30.0, 30.0, -30.0, -10.0)).bounding_box()
        assert (slot.min.Y, slot.max.Y) == pytest.approx((-P.HALF, P.HALF), abs=1e-6)
        wide = (part & box(END + 0.02, HP - P.REVEAL_DEPTH - f - 0.02, -30.0, 30.0, -30.0, -10.0)).bounding_box()
        assert (wide.min.Y, wide.max.Y) == pytest.approx((-P.HALF - f, P.HALF + f), abs=1e-6)


def test_the_closure_locates_by_four_pegs_in_the_corner_chambers_and_not_in_the_centre_bore(printed, prints, skeleton):
    """Requirement 50 (no raw ends)."""
    c = P.HALF - P.EXT_WALL - P.CORNER_CAVITY / 2
    assert c == pytest.approx(15.05) and PL.chamber() == pytest.approx((P.HALF - P.EXT_WALL, c))
    a, length, lead = P.CLOSURE_PEG
    rib = P.CLOSURE_RIB[2]
    assert 5.8 <= a <= 6.1 and length == pytest.approx(8.0) and lead >= 0.8
    # The photo is good to +-0.2 mm on small features: the ribs seat on the outward walls (the 40 mm
    # outside less the wall), and the plain peg keeps that off them and twice that off the inward walls.
    photo = 0.2
    assert rib >= photo - 1e-9 and P.CORNER_CAVITY - a - rib >= 2 * photo - 1e-9
    half = P.CORNER_CAVITY / 2
    for name in PL.CLOSURE_PRINTS:
        inside = printed[name] & box(END - 20.0, END - 1e-6, -30.0, 30.0, -50.0, 10.0)   # what enters the profile
        assert len(inside.solids()) == 4
        chambers = 0.0
        for sy in (-1, 1):
            for sz in (-1, 1):
                cy, cz = sy * c, -P.HALF + sz * c
                peg = inside & box(END - 20.0, END, cy - half, cy + half, cz - half, cz + half)
                chambers += peg.volume
                bb = peg.bounding_box()
                assert bb.min.X == pytest.approx(END - length)
                # the crush ribs reach the chamber's two outward walls (0.01 short, so nothing overlaps)
                assert (bb.max.Y - cy if sy > 0 else cy - bb.min.Y) == pytest.approx(half - 0.01, abs=1e-6)
                assert (bb.max.Z - cz if sz > 0 else cz - bb.min.Z) == pytest.approx(half - 0.01, abs=1e-6)
                # ... the plain peg's other two faces stand off the inward walls, and its tip has the lead-in
                assert (cy - bb.min.Y if sy > 0 else bb.max.Y - cy) == pytest.approx(a + rib - half, abs=1e-6)
                assert (cz - bb.min.Z if sz > 0 else bb.max.Z - cz) == pytest.approx(a + rib - half, abs=1e-6)
                tip = (peg & box(END - length, END - length + 0.05, -30, 30, -50, 10)).bounding_box()
                assert tip.size.Y == pytest.approx(a - 2 * lead, abs=0.11)
        assert chambers == pytest.approx(inside.volume, rel=1e-9)                       # nothing anywhere else
        assert _vol(printed[name], END - 20.0, END - 1e-6, -P.EXT_HUB_D / 2, P.EXT_HUB_D / 2,
                    -P.HALF - P.EXT_HUB_D / 2, -P.HALF + P.EXT_HUB_D / 2) < 1e-9          # not the hub or its bore
    assert A.clashes({k: prints[k] for k in PL.CLOSURES}, {k: skeleton[k] for k in SKELETON}) == []


ITEM_SECTION = {"EXT_WALL": 1.2, "CORNER_CAVITY": 8.6}     # item Profile 8 40x40 E, 7.0.000.09: thinner walls, wider chambers


def test_a_closure_drawn_for_the_item_section_seats_its_ribs_on_that_sections_chambers(monkeypatch):
    """The closures are drawn from EXT_WALL and CORNER_CAVITY, so a section outside the
    extrusion's checks is taken by setting the two to it and reprinting the four. Built for
    another maker's section (item 7.0.000.09: thinner walls, wider chambers), each peg's crush
    ribs reach that section's outward walls, the peg keeps clear of its inward walls, and
    nothing else of the closure enters the profile.

    Requirement 50 (no raw ends)."""
    for k, v in ITEM_SECTION.items():
        monkeypatch.setattr(P, k, v)
    wall_out, c = PL.chamber()
    assert (wall_out, c) == pytest.approx((18.8, 14.5))
    face = V._profile_face.__wrapped__()                           # the profile drawn with item's chambers
    stub = Location((END - 20.0, 0.0, -P.HALF), (0, 90, 0)) * extrude(face, amount=20.0)
    a, _, _ = P.CLOSURE_PEG
    rib = P.CLOSURE_RIB[2]
    half = P.CORNER_CAVITY / 2
    for riser in (True, False):
        part = PL._closure(riser)
        assert len(part.solids()) == 1 and part.is_valid
        assert (part & stub).volume < 1e-6                               # it goes on: nothing meets the aluminium
        inside = part & box(END - 20.0, END - 1e-6, -30.0, 30.0, -50.0, 10.0)
        assert len(inside.solids()) == 4
        for sy in (-1, 1):
            for sz in (-1, 1):
                cy, cz = sy * c, -P.HALF + sz * c
                bb = (inside & box(END - 20.0, END, cy - half, cy + half, cz - half, cz + half)).bounding_box()
                assert (bb.max.Y - cy if sy > 0 else cy - bb.min.Y) == pytest.approx(half - 0.01, abs=1e-6)
                assert (bb.max.Z - cz if sz > 0 else cz - bb.min.Z) == pytest.approx(half - 0.01, abs=1e-6)
                assert (cy - bb.min.Y if sy > 0 else bb.max.Y - cy) == pytest.approx(a + rib - half, abs=1e-6)
                assert P.CORNER_CAVITY - (a + rib) >= 2.0                # off the inward walls
    # and the measured section's closure would not have seated there: its ribs stop short of item's walls
    monkeypatch.setattr(P, "EXT_WALL", 1.7)
    assert PL.chamber()[0] - (wall_out - 0.01) < -0.4


def test_the_risers_close_the_openings_over_the_beam_ends_and_the_rear_spoke_end(prints):
    """The opening between two trays' wall ends, over the extrusion and under the lid. The
    front end has the drip tray's bevel instead.

    Requirement 50 (no raw ends)."""
    inner = HP - P.REVEAL_DEPTH - P.REVEAL                  # behind the step under the lid
    for pose in ("px", "nx", "py"):
        part = prints[f"end_closure_{pose}"]
        if pose == "py":
            probe = box(-P.HALF + 0.1, P.HALF - 0.1, END + 0.5, inner, 0.0, ZT - P.FIT - 0.1)
            face = box(-P.HALF + P.C_EDGE + 0.1, P.HALF - P.C_EDGE - 0.1, HP - 0.3, HP, 0.0, PL.Z_REVEAL - P.C_EDGE - 0.1)
        else:
            s = 1 if pose == "px" else -1
            probe = box(s * (END + 0.5), s * inner, -P.HALF + 0.1, P.HALF - 0.1, 0.0, ZT - P.FIT - 0.1)
            face = box(s * (HP - 0.3), s * HP, -P.HALF + P.C_EDGE + 0.1, P.HALF - P.C_EDGE - 0.1, 0.0,
                       PL.Z_REVEAL - P.C_EDGE - 0.1)
        assert (part & probe).volume == pytest.approx(probe.volume, rel=1e-6), pose
        assert (part & face).volume == pytest.approx(face.volume, rel=1e-6), pose
    front = prints[f"end_closure_{PL.CLOSURE_FRONT}"]
    assert front.bounding_box().max.Z <= -P.FIT + 1e-9
    assert (front & prints["drip_tray"]).volume < 1e-6


def test_the_closures_go_on_after_the_frame_screws_and_hang_off_no_tray(prints):
    """Requirements 20 (reach, in the order it is built) and 50 (no raw ends)."""
    trays = {k: v for k, v in prints.items() if k.startswith("tray_")}
    frame = [f for f in _fasteners(trays) if f.entry is not None and "drip_tray" in f.before]
    assert len(frame) == 12
    for f in frame:
        assert set(PL.CLOSURES) <= set(f.before)
    for name in PL.CLOSURES:                                                   # a separate print, touching no tray
        assert [k for k, v in trays.items() if (prints[name] & v).volume > 1e-6] == []
        assert not getattr(prints[name], "fasteners", [])


def test_the_closure_prints_face_down_with_a_screwdriver_slot_up_the_back_of_its_foot(printed, skeleton):
    """The slot is open at the bottom line and ends above the extrusion's bottom edge: a
    blade pushed up behind the foot lands between the plate and the extrusion's end face.

    Requirements 17 (no supports) and 50 (no raw ends)."""
    w, d, h = P.CLOSURE_PRY
    for name in PL.CLOSURE_PRINTS:
        assert PL.PRINT_UP[name] == (-1, 0, 0)
        bed = A.on_bed(name, printed[name])
        assert bed.bounding_box().size.Z == pytest.approx(HP - END + P.CLOSURE_PEG[1])
        assert _vol(printed[name], END, END + d - 0.05, -w / 2 + 0.05, w / 2 - 0.05, PL.ZB, -P.EXT + h - 0.05) < 1e-9
        assert _vol(printed[name], END + d + 0.05, END + d + 0.5, -1.0, 1.0, PL.ZB + 1.0, -P.EXT + 1.0) > 0.3
        assert _vol(printed[name], END + 0.05, END + d, -1.0, 1.0, -P.EXT + h + 0.05, -P.EXT + h + 1.0) > 0.3
    # the blade's way up behind the foot: nothing of the skeleton between the beam's end and the flat's
    assert END - skeleton["ballast"].bounding_box().max.X >= 4.0


# --- seams (requirement 62) -----------------------------------------------------------------
# The audit looks at the built solids the way an eye does: square on to each face of the plinth
# (the deck, the four sides, the bevel), along scan lines across it. On a line, a joint is two
# stretches of face that belong to different parts with a groove between them. Its gap is the
# groove's width below the edge breaks (deeper than a C1 under the lower of the two faces); its
# step is the difference between the heights of the two faces beside it.
HOUSING = ("tray_", "lid_", "drip_tray", "end_closure_")
SEAM_TOL, FLUSH_TOL = 0.1, 0.1
SCAN_STEP = 0.01                    # between samples on a scan line
SCAN_PITCH = 7.0                    # between scan lines
SCAN_OFFSET = 3.37                  # first line in from the face's edge: no line runs along a seam
FACE_BAND = 0.2                     # a sample is on the face when it lies this close to the face's plane
EDGE_BREAK = P.C_EDGE + 0.03        # deeper than this is the groove itself, not a chamfered edge
MOUTH_MAX = 8.0                     # wider than this is an opening (a slot cut-out, the drip tray's well), not a joint
RUN_MIN = 0.1                       # shorter stretches of face are ignored
R2 = math.sqrt(2.0)
BEV_Y0, BEV_Z0 = P.BEVEL_P0
# view -> ((x, y, z) -> (u, v, w)), u range, v range, extra v stations. u and v run across the face; w rises
# toward the eye and is 0 on the face.
VIEWS = {
    "deck": (lambda x, y, z: (x, y, z - ZD), (-HP, HP), (-HP, HP),
             ((P.DRIP_Y1 + P.REVEAL + P.LID_APRON[1]) / 2,)),                  # across the short seam between the front lids
    "+x": (lambda x, y, z: (y, z, x - HP), (-HP, HP), (PL.ZB, ZD), (ZD - 1.5,)),   # ... and along the lids' 1 mm edge faces
    "-x": (lambda x, y, z: (y, z, -x - HP), (-HP, HP), (PL.ZB, ZD), (ZD - 1.5,)),
    "rear": (lambda x, y, z: (x, z, y - HP), (-HP, HP), (PL.ZB, ZD), (ZD - 1.5,)),
    "front": (lambda x, y, z: (x, z, -y - HP), (-HP, HP), (PL.ZB, ZD), ()),
    "bevel": (lambda x, y, z: (x, (y - BEV_Y0 + z - BEV_Z0) / R2, (z - BEV_Z0 - y + BEV_Y0) / R2), (-HP, HP),
              (0.0, (ZD - BEV_Z0) * R2), ()),
}


def _mesh(part, tol: float) -> np.ndarray:
    """The part's surface as triangles: an (n, 3, 3) array of corner coordinates."""
    verts, tris = part.tessellate(tol, 0.2)
    return np.array([(v.X, v.Y, v.Z) for v in verts])[np.array(tris)]


def _inside_a_bay(bb) -> bool:
    """Wholly behind the walls, under the deck and behind the bevel: it shows from nowhere."""
    return (bb.max.Z < ZT and bb.min.Z > PL.ZB and max(abs(bb.min.X), abs(bb.max.X)) < PL.IN_OUT
            and bb.max.Y < PL.IN_OUT and bb.min.Y > -PL.IN_OUT and bb.max.Z - bb.min.Y < PL.BEV_IN)


@pytest.fixture(scope="module")
def scene(statics, skeleton):
    """Meshes of the housing, the skeleton, every other part that reaches the plinth's skin
    (the column, the turret, the controls, the sockets) and their screws: what an eye at the
    plinth could see."""
    out = {}
    for k, part in statics.items():
        bb = part.bounding_box()
        if k.startswith(HOUSING):
            out[k] = _mesh(part, 0.02)
        elif k in skeleton or (bb.min.Z < ZD + 5.0 and not _inside_a_bay(bb)):
            out[k] = _mesh(part, 0.1)
    screws = [f for k in out for f in getattr(statics[k], "fasteners", [])]
    return out | {f"hw_{k}": _mesh(v, 0.1) for k, v in HW.parts_for(screws).items()}


def _in_view(scene, view):
    """Each mesh's corners in the view's (u, v, w), u and v as (min, max) per triangle too."""
    to = VIEWS[view][0]
    out = {}
    for k, tri in scene.items():
        u, v, w = to(tri[..., 0], tri[..., 1], tri[..., 2])
        out[k] = (u, v, w, (u.min(axis=1), u.max(axis=1)), (v.min(axis=1), v.max(axis=1)))
    return out


def _profile(mesh, along: str, at: float, a0: float, n: int, step: float) -> np.ndarray:
    """How high a mesh stands (w) at each of n samples from a0 along a scan line: the upper
    envelope of its section with the plane (the other face coordinate) = at."""
    u, v, w, ulim, vlim = mesh
    run, fix, rlim, flim = (u, v, ulim, vlim) if along == "u" else (v, u, vlim, ulim)
    out = np.full(n, -np.inf)
    hit = (flim[0] < at) & (flim[1] > at) & (rlim[1] >= a0) & (rlim[0] <= a0 + (n - 1) * step)
    if not hit.any():
        return out
    run, fix, w = run[hit], fix[hit], w[hit]
    order = np.argsort(fix, axis=1)
    rows = np.arange(len(run))[:, None]
    run, fix, w = run[rows, order], fix[rows, order], w[rows, order]

    def cross(i, j):
        t = (at - fix[:, i]) / (fix[:, j] - fix[:, i])
        return run[:, i] + t * (run[:, j] - run[:, i]), w[:, i] + t * (w[:, j] - w[:, i])

    with np.errstate(divide="ignore", invalid="ignore"):
        r1, w1 = cross(0, 2)
        low = at < fix[:, 1]
        ra, wa = cross(0, 1)
        rb, wb = cross(1, 2)
    r2, w2 = np.where(low, ra, rb), np.where(low, wa, wb)
    for p, q, hp, hq in zip(r1, r2, w1, w2):
        if p > q:
            p, q, hp, hq = q, p, hq, hp
        k0, k1 = max(0, math.ceil((p - a0) / step - 1e-9)), min(n - 1, math.floor((q - a0) / step + 1e-9))
        if k1 < k0:
            continue
        if q - p < 1e-9:
            out[k0:k1 + 1] = np.maximum(out[k0:k1 + 1], max(hp, hq))
        else:
            pos = a0 + step * np.arange(k0, k1 + 1)
            np.maximum(out[k0:k1 + 1], hp + (hq - hp) * (pos - p) / (q - p), out=out[k0:k1 + 1])
    return out


def _scan(meshes, along: str, at: float, a0: float, a1: float, step: float):
    """(names, owner index and height of whatever stands highest at each sample) on one line."""
    n = int(round((a1 - a0) / step)) + 1
    names = list(meshes)
    w = np.stack([_profile(meshes[k], along, at, a0, n, step) for k in names])
    return names, np.argmax(w, axis=0), w.max(axis=0)


def _joints(names, owner, top, a0: float, step: float):
    """The joints on one scan line: (part, part, gap, step, position)."""
    face = np.abs(top) <= FACE_BAND
    proud = top > FACE_BAND
    runs, k, n = [], 0, len(top)
    while k < n:
        if not face[k]:
            k += 1
            continue
        j = k
        while j + 1 < n and face[j + 1] and owner[j + 1] == owner[k]:
            j += 1
        if (j - k + 1) * step >= RUN_MIN:
            runs.append((owner[k], k, j))
        k = j + 1
    reach = int(round(4.0 / step))
    out = []
    for (oa, a0_, a1), (ob, b0, b1) in zip(runs, runs[1:]):
        between = slice(a1 + 1, b0)
        if oa == ob or proud[between].any() or (b0 - a1 - 1) * step > MOUTH_MAX:
            continue
        level_a = float(top[max(a1 - reach, a0_):a1 + 1].max())             # the faces' heights within 4 mm of the joint
        level_b = float(top[b0:min(b0 + reach, b1) + 1].max())
        gap = float(np.count_nonzero(top[between] < min(level_a, level_b) - EDGE_BREAK)) * step
        out.append((names[oa], names[ob], gap, abs(level_a - level_b), a0 + step * (a1 + b0) / 2))
    return out


def seam_audit(scene) -> dict[frozenset, list[tuple[str, str, float, float, float, float]]]:
    """Every joint between two housing parts on every scan line of every view:
    {the two parts} -> [(view, scan direction, line, position on it, gap, step)]."""
    table = {}
    for view, (_, urange, vrange, extra) in VIEWS.items():
        meshes = _in_view(scene, view)
        for along, (r0, r1), (f0, f1), more in (("u", urange, vrange, extra), ("v", vrange, urange, ())):
            for at in list(np.arange(f0 + SCAN_OFFSET, f1, SCAN_PITCH)) + list(more):
                names, owner, top = _scan(meshes, along, float(at), r0 - 2.0, r1 + 2.0, SCAN_STEP)
                for a, b, gap, stp, pos in _joints(names, owner, top, r0 - 2.0, SCAN_STEP):
                    if a.startswith(HOUSING) and b.startswith(HOUSING):
                        table.setdefault(frozenset((a, b)), []).append((view, along, float(at), pos, gap, stp))
    return table


def _neighbours() -> set[frozenset]:
    """The pairs of housing parts that meet at a joint that shows."""
    out = {frozenset((f"tray_{q}", f"lid_{q}")) for q in PL.QUADS}
    out |= {frozenset(("drip_tray", f"{k}_{q}")) for k in ("tray", "lid") for q in ("fl", "fr")}
    out |= {frozenset(pair) for pair in (("lid_fl", "lid_fr"), ("lid_fl", "lid_rl"), ("lid_fr", "lid_rr"), ("lid_rl", "lid_rr"))}
    beside = {"px": ("tray_fr", "tray_rr", "lid_rr"), "nx": ("tray_fl", "tray_rl", "lid_rl"),
              "py": ("tray_rl", "tray_rr", "lid_rl", "lid_rr"), "ny": ("tray_fl", "tray_fr", "drip_tray")}
    return out | {frozenset((f"end_closure_{p}", k)) for p, ks in beside.items() for k in ks}


def seam_table(table) -> str:
    rows = ["| joint | seen in | stations | gap, mm | step, mm |", "|---|---|---|---|---|"]
    for pair in sorted(table, key=sorted):
        found = table[pair]
        gaps, steps = [r[4] for r in found], [r[5] for r in found]
        rows.append(f"| {' / '.join(sorted(pair))} | {', '.join(sorted({r[0] for r in found}))} | {len(found)} | "
                    f"{min(gaps):.2f} .. {max(gaps):.2f} | {max(steps):.2f} |")
    return "\n".join(rows)


def test_every_visible_joint_between_housing_parts_is_a_one_millimetre_reveal_with_flush_faces(scene):
    """Requirement 62. The audit finds the joints itself; the list of neighbours only makes
    sure none was missed. A gap reads up to two samples (0.02 mm) narrow."""
    table = seam_audit(scene)
    print("\n" + seam_table(table))
    assert set(table) == _neighbours()
    bad = [(sorted(pair), r) for pair, found in table.items() for r in found
           if abs(r[4] - P.REVEAL) > SEAM_TOL or r[5] > FLUSH_TOL]
    assert bad == []
    assert min(len(found) for found in table.values()) >= 2
    assert P.REVEAL == pytest.approx(1.0)


def test_the_seam_audit_catches_a_wide_joint_a_butt_joint_and_a_step(scene):
    """The same scan on a deck with one lid moved: half a millimetre sideways opens the
    joint or half closes it; sunk 0.15 mm it leaves a step.

    Requirement 62 (seams are designed, and measured)."""
    def moved(dx, dz):
        s = dict(scene)
        s["lid_rr"] = scene["lid_rr"] + np.array([dx, 0.0, dz])
        meshes = _in_view(s, "deck")
        names, owner, top = _scan(meshes, "u", 100.0 + SCAN_OFFSET, -HP - 2.0, HP + 2.0, SCAN_STEP)
        return {frozenset((a, b)): (gap, stp) for a, b, gap, stp, _ in _joints(names, owner, top, -HP - 2.0, SCAN_STEP)}

    pair = frozenset(("lid_rl", "lid_rr"))
    assert moved(0.0, 0.0)[pair] == pytest.approx((P.REVEAL, 0.0), abs=0.03)
    assert moved(0.5, 0.0)[pair][0] == pytest.approx(P.REVEAL + 0.5, abs=0.03)
    assert moved(-0.5, 0.0)[pair][0] == pytest.approx(P.REVEAL - 0.5, abs=0.03)
    assert moved(0.0, -0.15)[pair][1] == pytest.approx(0.15, abs=0.03)


def test_the_lids_stand_a_reveal_off_the_column_and_the_turret_a_reveal_above_the_deck(world):
    """The column and the turret are not housing parts, but the eye reads the joints round
    them with the rest: the lids' edges a REVEAL off the column's faces, the turret's skirt
    and the motor bracket's apron a REVEAL above the deck.

    Requirements 32 (seams) and 62 (seams are designed, and measured)."""
    h, r, e = P.HALF, P.REVEAL, 0.05
    z0, z1 = ZT + P.C_EDGE + e, ZD - P.C_EDGE - e                        # the lids' edge faces, between their chamfers
    cw = P.COLUMN_SLOT_CUT / 2 + P.R_S + 0.5                             # clear of the -X slot's cut-out and its corner rounds
    cb = P.SIGNAL_CUT[0] / 2 + 0.5                                       # ... and of the one behind the back slot
    edges = {"lid_fl": [("y", -1, -15.0, 15.0)],                         # (normal axis, side, from, to) along the face
             "lid_rl": [("x", -1, -h + 2.0, -cw), ("x", -1, cw, h - 2.0), ("y", 1, -h + 2.0, -cb)],
             "lid_rr": [("y", 1, cb, h - 2.0)]}
    for name, faces in edges.items():
        lid = world[name][0]
        for axis, side, a, b in faces:
            def band(n0, n1):
                lo, hi = sorted((side * (h + n0), side * (h + n1)))
                return box(a, b, lo, hi, z0, z1) if axis == "y" else box(lo, hi, a, b, z0, z1)
            assert (lid & band(0.0, r - e)).volume < 1e-9, (name, axis, a)
            solid = band(r + e, r + 0.5)
            assert (lid & solid).volume == pytest.approx(solid.volume, rel=1e-6), (name, axis, a)
    # the turret and the apron: nothing of them below a REVEAL over the deck, and they come down to it
    for name in (TURRET, "motor_bracket"):
        part, bb = world[name]
        assert bb.min.Z == pytest.approx(ZD + r, abs=1e-6), name
    lids = [world[f"lid_{q}"][0] for q in PL.QUADS]
    assert max(lid.bounding_box().max.Z for lid in lids) == pytest.approx(ZD, abs=1e-6)
    tb = world[TURRET][1]
    assert tb.min.X - h == pytest.approx(r, abs=1e-6)                    # and the turret a REVEAL off the column's face


def test_no_seam_near_the_load_line_drops_into_a_bay(prints):
    """Requirement 27. The joints within 60 mm of the load line are the drip tray's own, the
    seam between the two front lids and the land's. The one between the lids has nothing
    under it but the front-right tray's floor, so the front-right lid's drip lip lies under
    it. What runs down beside the drip tray lands on the tray's wall top and goes down
    outside the bay, beside the spoke."""
    x0, x1, y0, y1, z0, z1 = PL.lap_tongue()
    fl, fr = prints["lid_fl"], prints["lid_fr"]
    seam = (P.LID_STRIP_X, P.SEAM_SHOWN)
    t, rise = P.LID_LAP, P.FIT * math.sqrt(2.0)
    assert seam[1] - seam[0] == pytest.approx(P.REVEAL)
    # the lip is a wedge on the right lid's edge: as far out as it is tall, so deck-down it grows off that edge at 45
    # degrees with nothing in the air; across the reveal and half a millimetre on under the strip; its top on a layer
    assert (x1, z0, z1 - z0, x1 - x0) == pytest.approx((seam[1], ZT, t, t))
    assert x0 <= seam[0] - 0.5 and (ZD - z1) / 0.2 == pytest.approx(round((ZD - z1) / 0.2))
    assert y0 <= P.DRIP_Y1 + P.REVEAL + 1.0 and y1 == pytest.approx(P.LID_APRON[1] - P.R_S)   # from the strip's front to where
    assert z1 <= ZD - EDGE_BREAK                                          # the right lid's edge turns in under the turret
    for y in (y0 + 0.1, (y0 + y1) / 2, y1 - 0.1):
        for u in (0.1, 0.5, 1.0, t - 0.1):                                # u out from the right lid's edge
            assert fr.is_inside(Vector(x1 - u, y, z1 - u - 0.05)) and not fr.is_inside(Vector(x1 - u, y, z1 - u + 0.05)), (y, u)
        for x in (seam[0] + 0.05, sum(seam) / 2, seam[1] - 0.05):         # a floor under the whole seam
            assert fr.is_inside(Vector(x, y, ZT + 0.05))
        for u in (1.2, 1.5):                                              # the strip's eased edge lies over it, a FIT off it
            assert fl.is_inside(Vector(x1 - u, y, z1 - u + rise + 0.05)) and not fl.is_inside(Vector(x1 - u, y, z1 - u + rise - 0.05))
    assert (fl & fr).volume < 1e-9
    # beside the drip tray: the tray's seam wall stands under the joint, its top a few mm down
    for q, sx in (("fl", -1), ("fr", 1)):
        wall = prints[f"tray_{q}"] & box(*sorted((sx * (P.SEAM + 0.1), sx * (P.SEAM + 0.4))), -110.0, -90.0, ZT - 1.1, ZT)
        assert wall.volume > 0.0 and wall.bounding_box().max.Z >= ZT - P.C_EDGE - 1e-6
        assert _vol(prints[f"tray_{q}"], *sorted((sx * (P.SEAM + 0.05), sx * (PL.IN_SEAM - 0.05))), -110.0, -90.0,
                    PL.ZF + 1.0, ZT - 1.5) == pytest.approx((PL.IN_SEAM - P.SEAM - 0.1) * 20.0 * (ZT - 1.5 - PL.ZF - 1.0), rel=1e-6)


# --- lids -----------------------------------------------------------------------------------
def test_no_lid_hangs_anything_between_two_trays_wall_ends_or_deeper_than_its_screw_bosses(prints):
    """A rear lid has no drop over an arm's end (one at the X-beam end would lock the lid)
    and no legs: nothing hangs more than 12.5 mm under a deck (the screw bosses, down to a
    wall's thickness under their nut pockets' peaks), so every lid can lift clear of the
    walls within the 30 mm under the motor bracket.

    Requirement 22 (one way only)."""
    for q in PL.QUADS:
        lid = prints[f"lid_{q}"]
        assert lid.bounding_box().min.Z >= ZT - 12.5
        assert _vol(lid, END - 3.0, HP + 1.0, -P.SEAM, P.SEAM, -50.0, ZT - 1e-3) < 1e-9       # +X beam end
        assert _vol(lid, -HP - 1.0, -END + 3.0, -P.SEAM, P.SEAM, -50.0, ZT - 1e-3) < 1e-9     # -X beam end
        assert _vol(lid, -P.SEAM, P.SEAM, END - 3.0, HP + 1.0, -50.0, ZT - 1e-3) < 1e-9       # rear spoke end


def test_no_lid_fits_another_lids_place(prints):
    """Requirement 22: mirrored onto its neighbour, each lid differs from it by its own
    cut-outs (FL's strip, FR's and RR's stand-back from the apron, RR's cable slot, RL's
    cable notch); front and rear lids differ in size."""
    for a, b in (("fl", "fr"), ("rl", "rr")):
        flipped = mirror(prints[f"lid_{a}"], Plane.YZ)
        other = prints[f"lid_{b}"]
        assert (flipped - other).volume + (other - flipped).volume >= 100.0
    assert prints["lid_rl"].bounding_box().size.Y - prints["lid_fl"].bounding_box().size.Y >= 50.0


# --- what the print and access audit found, each fix pinned on the solids ---------------------------
def test_each_front_lid_rest_is_a_rib_that_grows_off_the_front_wall_up_the_bevels_inner_face(prints):
    """The front trays print floor-down. A rest that began part-way up the bevel's inner
    face began in the air: its lowest corner had nothing under it, and nothing above that
    corner had either. Each rest is a rib REST_W thick down the whole inner face to the
    front wall, so its underside is one 45 degree plane that leaves a vertical wall; its
    flat top at the wall top carries the front lid's edge.

    Requirement 17 (no supports)."""
    c2 = PL.BEV_IN - PL.REST_W * PL.SQ2
    mid = (PL.BEV_IN + c2) / 2
    y_wall = -PL.IN_OUT
    assert y_wall + PL.BEV_IN < 0.0 < ZT                                    # the bevel's inner face leaves the front wall
    for q, qx in (("fl", -1), ("fr", 1)):
        tray = prints[f"tray_{q}"]
        for c in P.FRONT_LID_REST_X:
            for sgn in (-1, 1):
                x = qx * (c + sgn * (PL.REST_GAP / 2 + 2.0))
                ys = np.arange(y_wall + 0.1, ZT - mid - 0.1, 1.0)
                assert all(tray.is_inside(Vector(x, y, y + mid)) for y in ys), (q, x)          # solid from the wall to its top
                assert not any(tray.is_inside(Vector(x, y, y + c2 - 0.2)) for y in ys[2:]), (q, x)   # one plane under it
                assert tray.is_inside(Vector(x, y_wall + 0.05, y_wall + c2 + 0.3))             # which starts on the wall
                top = [y for y in np.arange(-135.0, -120.0, 0.25) if tray.is_inside(Vector(x, y, ZT - 0.05))]
                assert min(top) < PL.FRONT_PIVOT[0] - 1.0 and max(top) > PL.FRONT_PIVOT[0] + 3.0   # the lid's edge lies on it


def test_each_frame_screw_pad_has_a_45_degree_keel_under_it_on_both_faces_of_its_wall(prints):
    """Floor-down, an octagon's bottom facet standing out of a wall is a level shelf: 2 mm
    deep under the screw's head, 0.5 or 1 mm on the register pad outside. Under each the pad
    falls back to the wall at 45 degrees, between the planes of the two lower facets carried
    on down, so it is as wide as the facet at the pad's face and narrower at the wall.

    Requirement 17 (no supports)."""
    s = PL.PAD_D / 2
    half, zb = s * math.tan(math.radians(22.5)), PL.SLOT_Z - s
    seen = set()
    for q, (qx, qy) in PL.QUADS.items():
        tray = prints[f"tray_{q}"]
        for axis, c in PL.register_pads(qx, qy):
            sg = qy if axis == "y" else qx
            seam = P.SEAM_SHOWN if abs(c) > PL._shown_from(axis, qy) else P.SEAM
            for face, t, out in ((PL.IN_SEAM, PL.PAD_T, 1), (seam, seam - P.HALF, -1)):
                seen.add(round(t, 3))

                def at(n, down, a=0.0):
                    """n out of the wall's face, `down` under the bottom facet, a along the wall from the screw."""
                    w = sg * (face + out * n)
                    return Vector(c + a, w, zb - down) if axis == "y" else Vector(w, c + a, zb - down)

                assert tray.is_inside(at(0.25 * t, 0.5 * t)) and not tray.is_inside(at(0.75 * t, 0.5 * t)), (q, axis, c, t)
                for side in (-1, 1):
                    edge = half - 0.5 * t                                   # the keel's half-width half-way down
                    assert tray.is_inside(at(0.25 * t, 0.5 * t, side * (edge - 0.1))), (q, axis, c, t)
                    assert not tray.is_inside(at(0.25 * t, 0.5 * t, side * (edge + 0.1))), (q, axis, c, t)
    assert seen == {2.0, 0.5, 1.0}                                          # under the head; the two register gaps


def test_each_lid_screws_bore_has_a_teardrop_toward_the_prints_top(prints):
    """A lid prints deck-down, so its M3 bores lie on their side, 3.4 across: over the house's
    3 mm for a round hole. Each has geom.bore's 45 degree roof toward the print's top, which
    is down in the machine, into the boss below the screw.

    Requirement 17 (no supports)."""
    r = P.CLR["M3"] / 2
    assert 2 * r > T.printcheck.HOLE_ROUND_OK and all(PL.PRINT_UP[f"lid_{q}"] == (0, 0, -1) for q in PL.QUADS)
    n = 0
    for q in PL.QUADS:
        lid = prints[f"lid_{q}"]
        for f in lid.fasteners:
            n += 1
            k = 0 if f.dir[0] else 1
            for along in (f.nut_at - 2.0, f.nut_at - 0.5):                       # in the boss, short of the nut's pocket
                p = [f.head[i] + f.dir[i] * along for i in range(3)]
                assert not lid.is_inside((p[0], p[1], p[2] - 1.2 * r)), (q, along)   # the roof, beyond the round
                assert lid.is_inside((p[0], p[1], p[2] + 1.2 * r)), (q, along)       # round on the side the print starts from
                side = list(p)
                side[1 - k] += 1.2 * r
                assert lid.is_inside(tuple(side)), (q, along)
    assert n == 6


def test_each_lid_nut_goes_into_a_peaked_pocket_and_starts_on_its_screws_tip(prints):
    """The lids print deck-down with their screws level. Each M3 nut goes into a hex pocket
    from the boss's inner face: LID_NUT_FIT over its flats, so it lies free once it is in;
    toward the print's top the pocket is a 45 degree peak, not the hex's two flats at 60. The
    boss ends LID_BOSS_WALL behind the seated nut, so a nut set in the pocket's mouth is
    already on the tip of the M3 x 10 and cannot be pushed out of reach, and the screw pulls
    it home against the pocket's end. The boss's underside is a gable LID_BOSS_WALL off the
    peak, so nothing hangs at its shoulders, where the cables along the wall pass.

    Requirements 17 (no supports) and 19 (no inserts, no tapping)."""
    af = P.NUT_AF["M3"] + PL.LID_NUT_FIT
    r = af / math.sqrt(3)
    apex = r / 2 + af / 2
    assert PL.LID_NUT_FIT == pytest.approx(0.1) and PL.LID_BOSS_WALL == pytest.approx(1.0)
    n = 0
    for q in PL.QUADS:
        lid = prints[f"lid_{q}"]
        assert lid.bounding_box().min.Z == pytest.approx(P.LID_SCREW_Z - apex - PL.LID_BOSS_WALL)
        for f in lid.fasteners:
            n += 1
            k = 0 if f.dir[0] else 1
            assert (f.size, f.length, f.nut_at, f.side_nut, f.dir[2]) == ("M3", 10.0, 6.0, False, 0)

            def at(along, u, w):
                """`along` the shank from the head's seat, u across it, w up."""
                p = list(f.head)
                p[k] += f.dir[k] * along
                p[1 - k] += u
                p[2] += w
                return Vector(*p)

            mid = f.nut_at + P.NUT_H["M3"] / 2
            for side in (-1, 1):                                            # snug on the two upright flats
                assert not lid.is_inside(at(mid, side * (af / 2 - 0.03), 0.0)) and lid.is_inside(at(mid, side * (af / 2 + 0.03), 0.0))
            for u in (-2.0, -1.0, 0.0, 1.0, 2.0):                           # the peak, at 45 degrees
                assert not lid.is_inside(at(mid, u, -(apex - abs(u) - 0.05))), (q, u)
                assert lid.is_inside(at(mid, u, -(apex - abs(u) + 0.05))), (q, u)
            assert not lid.is_inside(at(mid, 0.0, r - 0.05)) and lid.is_inside(at(mid, 0.0, r + 0.05))   # the hex's corner
            for u in (-4.0, -2.0, 0.0, 2.0, 4.0):                           # the gable, one wall off the peak
                under = apex + PL.LID_BOSS_WALL - max(0.0, abs(u) - PL.LID_BOSS_WALL * (math.sqrt(2) - 1))
                assert lid.is_inside(at(mid, u, -(under - 0.05))) and not lid.is_inside(at(mid, u, -(under + 0.05))), (q, u)
            assert lid.is_inside(at(f.nut_at - 0.1, 2.3, 0.0))              # its seat, toward the head
            end = f.nut_at + P.NUT_H["M3"] + PL.LID_BOSS_WALL               # the boss's inner face
            assert lid.is_inside(at(end - 0.05, af / 2 + 0.5, 0.0)) and not lid.is_inside(at(end + 0.05, af / 2 + 0.5, 0.0))
            assert not lid.is_inside(at(end - 0.05, 0.0, 0.0))              # the pocket is open there
            assert f.length >= end                                          # the tip is through a nut that sits in the mouth
    assert n == 6


def _crest_gap(lid, f, along: float, w: float) -> float:
    """The open width of a lid nut's pocket across its two upright flats, `along` the shank
    from the head's seat and w above its axis: found on the solid, to a micron."""
    k = 0 if f.dir[0] else 1

    def solid(u: float) -> bool:
        p = list(f.head)
        p[k] += f.dir[k] * along
        p[1 - k] += u
        p[2] += w
        return lid.is_inside(Vector(*p))

    gap = 0.0
    for side in (-1, 1):
        lo, hi = 1.8, 3.5                                                     # open at lo (past the screw's bore), solid at hi
        assert not solid(side * lo) and solid(side * hi)
        while hi - lo > 1e-3:
            mid = (lo + hi) / 2
            lo, hi = (lo, mid) if solid(side * mid) else (mid, hi)
        gap += lo
    return gap


def test_each_lid_nut_is_kept_by_two_ridges_for_any_m3_nut_and_a_pocket_a_tenth_out_either_way(prints):
    """No lid waits on a press-fit trial. A crush rib stands across each upright flat of the
    pocket, in the boss's last millimetre behind the seated nut. The band they take: an ISO
    4032 M3 nut is 5.32 to 5.50 across its flats, and a printed pocket may be PRINT_BAND out
    either way. At the loose end (the largest pocket, the smallest nut) the gap between the
    crests is still under the nut, so it cannot fall out; at the tight end (the smallest
    pocket, the largest nut) the nut still lies free behind the ridges, which it has crushed
    whole on its way in. In every case a nut set on the ridges is a thread or more onto the
    screw's tip, so the screw draws it past them. The ridges run the flats' whole height.

    Requirement 19 (no inserts, no tapping)."""
    rw, _, rh = P.CLOSURE_RIB
    af = P.NUT_AF["M3"] + PL.LID_NUT_FIT
    t0, t1, crests = PL.lid_nut_ridge()
    lo, hi = PL.LID_NUT_AF
    band = PL.PRINT_BAND
    assert (lo, hi, band) == (5.32, 5.5, 0.1)
    assert crests + band < lo                                                # loose end: kept
    assert af - band >= hi - 1e-9 and rh + 1e-9 >= (hi - (crests - band)) / 2   # tight end: free behind, a whole rib crushed at most
    assert t0 >= PL.LID_NUT_AT + P.NUT_H["M3"] + 0.2 - 1e-9                  # the seated nut is clear of their feet
    pitch = 0.5                                                              # ISO 261 M3
    n = 0
    for q in PL.QUADS:
        lid = prints[f"lid_{q}"]
        for f in lid.fasteners:
            n += 1
            for w in (-af / math.sqrt(3) / 2 + 0.1, 0.0, af / math.sqrt(3) / 2 - 0.1):           # the flat, top to bottom
                assert _crest_gap(lid, f, (t0 + t1) / 2, w) == pytest.approx(crests, abs=5e-3), (q, w)
                assert _crest_gap(lid, f, PL.LID_NUT_AT + P.NUT_H["M3"] / 2, w) == pytest.approx(af, abs=5e-3), (q, w)
            assert t1 == pytest.approx(PL.LID_NUT_AT + P.NUT_H["M3"] + PL.LID_BOSS_WALL)         # their feet at the mouth
            for pocket, nut in ((af + band, lo), (af, hi), (af - band, hi)):
                rests = (t0 + t1) / 2 + rw / 2 * (1.0 - max(0.0, pocket - nut) / (2 * rh))       # where its face meets the flanks
                assert t0 < rests <= t1 + 1e-9 and f.length - rests >= pitch, (q, pocket, nut)
    assert n == 6


def test_the_front_lids_45_degree_edge_ends_in_a_nose_that_lies_on_the_rests(prints):
    """Deck-down, a 45 degree edge cut to nothing ends in a last layer with no width. The
    front lids' edge stops LID_NOSE short of that in a vertical nose; its foot is the line
    the lid lies on the rests with and turns about (FRONT_PIVOT).

    Requirement 17 (no supports)."""
    yn = PL.FRONT_PIVOT[0]
    assert PL.FRONT_PIVOT == pytest.approx((ZT - PL.LID_FACE + PL.LID_NOSE, ZT)) and PL.LID_NOSE == pytest.approx(0.8)
    for q, qx in (("fl", -1), ("fr", 1)):
        lid = prints[f"lid_{q}"]
        assert lid.bounding_box().min.Y == pytest.approx(yn)
        for x in (qx * 40.0, qx * 100.0, qx * 160.0):
            assert lid.is_inside(Vector(x, yn + 0.05, ZT + 0.05)) and lid.is_inside(Vector(x, yn + 0.05, ZT + PL.LID_NOSE - 0.05))
            assert not lid.is_inside(Vector(x, yn + 0.05, ZT + PL.LID_NOSE + 0.15))            # the 45 degree face from there up
            assert lid.is_inside(Vector(x, yn + 1.0, ZT + PL.LID_NOSE + 0.9))
            assert not lid.is_inside(Vector(x, yn + 1.0, ZT + PL.LID_NOSE + 1.1))


def test_the_rear_lids_tongue_roots_fill_the_decks_lower_chamfer(prints):
    """The deck's lower edge is eased all round. Over a tongue's root that left a groove half
    a millimetre deep between the root's top and the chamfer: deck-down, a ledge in the air.
    The root's front follows the chamfer; beside it the edge keeps it.

    Requirement 17 (no supports)."""
    tw = PL.REAR_TONGUE[0]
    for q, qx in (("rl", -1), ("rr", 1)):
        lid = prints[f"lid_{q}"]
        for c in P.REAR_LID_TONGUE_X:
            for dx in (-tw / 2 + 0.5, 0.0, tw / 2 - 0.5):
                assert lid.is_inside(Vector(qx * c + dx, -P.HALF + 0.1, ZT + 0.75)), (q, c)
                assert not lid.is_inside(Vector(qx * c + dx, -P.HALF - 0.05, ZT + 0.75)), (q, c)   # flush with the edge
            assert not lid.is_inside(Vector(qx * c + tw / 2 + 2.0, -P.HALF + 0.1, ZT + 0.75)), (q, c)


LINE = 0.4                           # one extrusion width


def _narrow(part) -> list[tuple[float, tuple[float, float, float]]]:
    """Every face of `part` narrower than a line, whatever its size: (mean width = 2 x area /
    perimeter, its bounding box's sides in rising order)."""
    out = []
    for f in part.faces():
        w = 2.0 * f.area / sum(e.length for e in f.edges())
        if w < LINE:
            out.append((w, tuple(sorted(f.bounding_box().size))))
    return out


def _is_crush_rib(sides) -> bool:
    """CRUSH_RIB: a flank or an end of a crush rib (CLOSURE_RIB: a triangle its width across
    and its height tall, run along a peg or a liner). It is drawn narrower than a line on
    purpose: a rib that prints a little fat is the crush."""
    rw, _, rh = P.CLOSURE_RIB
    return sides[0] <= rh + 1e-6 and sides[1] <= rw + 1e-6


def test_no_plinth_print_has_a_face_narrower_than_a_line_but_the_crush_ribs(printed, monkeypatch):
    """No size cut-off: every face narrower than one extrusion width is either a crush rib's
    (the one named rule here) or it is not there. The drip tray and the feet have none; the
    hood, the grommet and the closures have their ribs' and no other; each lid has the two
    keeper ridges of each of its nut pockets, the same rib (two flanks and an end each). The
    trays are checked as this module builds them, without the console's features
    (test_console answers for those): none.

    Requirement 17 (no supports)."""
    ribs = {PL.HOOD: 4 * 4, PL.GROMMET: 4 * 3, "end_closure": 8 * 3, "end_closure_front": 8 * 3}
    ribs |= {f"lid_{q}": 2 * 3 * len(PL.lid(*PL.QUADS[q]).fasteners) for q in PL.QUADS}
    for name, part in printed.items():
        if name.startswith("tray_"):
            continue
        narrow = _narrow(part)
        other = [n for n in narrow if not _is_crush_rib(n[1])]
        assert other == [], name
        assert len(narrow) == ribs.get(name, 0), name
    from parts import console
    monkeypatch.setattr(console, "tray_features", lambda qx, qy: (None, None, []))
    for q, (qx, qy) in PL.QUADS.items():
        assert _narrow(PL.tray(qx, qy)) == [], q


# The front-right lid goes on before the front-left, whose strip lies on its drip lip; both rear lids before the
# hood at the column's foot, whose liner stands in their cut-out; the right-rear one before the grommet in its slot.
FITTED_AFTER = {"fr": ("lid_fl",), "rl": (PL.HOOD,), "rr": (PL.HOOD, GROMMET)}


@pytest.fixture(scope="module", params=[False, True], ids=["nominal", "largest"])
def cables(L, request):
    """The harness's runs as harness.py lays them, each with its bounding box: they are all in
    before the lids go on. Once with the devices' cables at their nominal size, once at their
    largest."""
    import harness
    return {k: (p, p.bounding_box()) for k, p in harness.cable_parts(L, request.param).items()}


@pytest.mark.parametrize("q", list(PL.QUADS))
def test_each_lid_goes_on_by_its_fitting_motion_without_touching_anything(world, cables, q):
    """Requirement 22: the whole motion, from clear of the machine to seated, in small steps,
    against every other part of the built machine (trays, skeleton, ballast, closures, bay
    contents, column, drive, the other lids) and every cable of the harness, at nominal and at
    largest sizes, except the motor turret, and except a lid, the hood or the grommet that goes
    on after it."""
    qx, qy = PL.QUADS[q]
    name = f"lid_{q}"
    lid = world[name][0]
    poses = PL.lid_fitting(qx, qy)
    assert len(poses) >= 25
    first = (poses[0] * lid).bounding_box()
    assert first.min.Y > HP or first.min.X > HP or first.max.X < -HP             # starts outside the plinth
    last = poses[-1].position
    assert (last.X, last.Y, last.Z) == pytest.approx((0, 0, 0), abs=1e-9)        # ends seated
    assert tuple(poses[-1].orientation) == pytest.approx((0, 0, 0), abs=1e-9)
    bad = []
    for i, loc in enumerate(poses):
        hit = _overlaps(loc * lid, world | cables, skip=(name, TURRET) + FITTED_AFTER.get(q, ()), tol=0.01)
        if hit:
            bad.append((i, hit))
    assert bad == []


def test_the_front_right_lid_goes_on_before_the_front_left(world):
    """The left one's strip lies on the right one's drip lip: with the left lid seated the
    right one's lip cannot come down under it.

    Requirement 22 (one way only)."""
    lid = world["lid_fr"][0]
    hits = [i for i, loc in enumerate(PL.lid_fitting(1, -1)[:-1])
            if "lid_fl" in _overlaps(loc * lid, {"lid_fl": world["lid_fl"]}, tol=0.01)]
    assert hits


def test_the_sweep_catches_a_front_lid_put_on_straight_down_or_back_and_down(world):
    """Straight down, or 3 mm back and down, a front lid meets the land or the column.

    Requirement 22 (one way only)."""
    lid = world["lid_fr"][0]
    assert _overlaps(Pos(0, 0, 2.0) * lid, world, skip=("lid_fr", TURRET))
    lid = world["lid_fl"][0]
    assert "column" in _overlaps(Pos(0, 3.0, 5.0) * lid, world, skip=("lid_fl", TURRET))
    lid = world["lid_rr"][0]
    assert _overlaps(Pos(0, 1.0, 0.0) * lid, world, skip=("lid_rr", TURRET))


def test_the_fitting_motions_are_the_documented_ones():
    """Requirement 22 (one way only)."""
    assert P.REAR_LID_FIT == (4.0, 5.0, 10.0) and P.FRONT_LID_FIT == (10.0, 1.75, 8.0)
    # a front lid can go back only until its strip meets the column: its slide is less than the gap it opens
    th, back, up = P.FRONT_LID_FIT
    depth = -21.0 - PL.FRONT_PIVOT[0]                                # pivot -> the lid's rear edge
    rear = PL.FRONT_PIVOT[0] + depth * math.cos(math.radians(th)) + back
    assert -P.HALF - rear >= 0.3
    # ... and stays under the motor bracket (z 75) on the way in
    top = ZT + up + depth * math.sin(math.radians(th)) + (ZD - ZT) * math.cos(math.radians(th))
    assert top <= P.MOTOR_Z - 30.0 - 2.0


def test_the_right_hand_lids_stand_back_from_under_the_motor_brackets_apron(world):
    """The apron hangs on the column's +X face 1 mm above the deck: a lid under it could not
    lift. The turret covers the gap this leaves in the deck.

    Requirement 22 (one way only)."""
    bracket = world["motor_bracket"][0]
    foot = bracket & box(P.HALF - 1.0, 200.0, -200.0, 200.0, ZD, ZD + 6.0)
    assert foot.volume > 1.0                                                     # the apron is there
    fb = foot.bounding_box()
    m = P.FIT - 0.01                                                             # a FIT all round its footprint
    under = box(fb.min.X - m, fb.max.X + m, fb.min.Y - m, fb.max.Y + m, ZT - 20.0, ZD + 0.5)
    for q in PL.QUADS:
        assert (world[f"lid_{q}"][0] & under).volume < 1e-9, q
    if TURRET in world:
        tb = world[TURRET][1]
        ax, ay0, ay1 = P.LID_APRON                                              # the gap the lids leave is under it
        assert tb.min.X <= P.HALF + 1.0 + 1e-6 and tb.max.X >= ax and tb.min.Y <= ay0 and tb.max.Y >= ay1
        assert tb.min.Z == pytest.approx(ZD + 1.0)


def test_the_motor_cable_drops_through_the_rr_deck_inside_the_turret(world):
    """Requirement 48 (motor in a turret)."""
    x0, x1, y1 = P.MOTOR_CABLE_SLOT
    wx0, wx1, wy0, wy1 = P.MOTOR_LEAD_WINDOW
    assert wx0 <= x0 < x1 <= wx1 and wy0 <= -P.HALF and y1 <= wy1
    assert x1 - x0 >= 8.0 and y1 + P.HALF >= 20.0                               # room for a 4-way plug
    lid = world["lid_rr"][0]
    r = P.R_S                                                                   # its closed end has R1 corners
    assert _vol(lid, x0 + 0.05, x1 - 0.05, -P.HALF + 0.05, y1 - r - 0.05, ZT - 1.0, ZD + 1.0) < 1e-9
    assert _vol(lid, x0 + r + 0.05, x1 - r - 0.05, y1 - r - 0.05, y1 - 0.05, ZT - 1.0, ZD + 1.0) < 1e-9
    assert _vol(lid, x0 - 2.0, x0 - 1.0, -P.HALF + 2.0, y1 - 1.0, ZT + 1.1, ZD - 1.1) > 0.0
    if TURRET in world:
        tb = world[TURRET][1]
        assert tb.min.X < x0 and x1 < tb.max.X and tb.min.Y < -P.HALF and y1 < tb.max.Y


# --- lid stiffness ---------------------------------------------------------------------------
def _rib_boxes(qx, qy, drop: float = 0.0):
    hw = P.LID_RIB[0] / 2
    out = []
    for axis, c, a, b in PL.lid_ribs(qx, qy):
        if axis == "y":
            out.append(box(c - hw, c + hw, a, b, PL.RIB_Z0 - drop, ZT))
        else:
            out.append(box(a, b, c - hw, c + hw, PL.RIB_Z0 - drop, ZT))
    return out


def lid_press_mm(span: float = P.PLINTH_HALF - 2 * P.WALL_PANEL - P.SEAM, load: float = 50.0) -> tuple[float, float]:
    """(bare deck, ribbed deck) deflection under a hand press at the bay's centre: a simply
    supported square plate, and the same plate in parallel with the two crossing T-ribs
    (each rib with 40 mm of deck as its flange). An estimate, for the README."""
    e, nu, t = 1900.0, 0.35, ZD - ZT
    bare = 0.0116 * load * span ** 2 / (e * t ** 3 / (12 * (1 - nu ** 2)))
    rw, rd = P.LID_RIB
    areas = ((40.0 * t, t / 2), (rw * rd, t + rd / 2))
    zc = sum(a * z for a, z in areas) / sum(a for a, _ in areas)
    i = 40.0 * t ** 3 / 12 + rw * rd ** 3 / 12 + sum(a * (z - zc) ** 2 for a, z in areas)
    k = load / bare + 2 * 48 * e * i / span ** 3
    return bare, load / k


@pytest.mark.parametrize("q", list(PL.QUADS))
def test_each_lid_has_crossing_ribs_under_its_deck_near_the_bays_centre(prints, q):
    """Requirement 53 (every feature has a reason)."""
    qx, qy = PL.QUADS[q]
    ribs = PL.lid_ribs(qx, qy)
    assert P.LID_RIB == (2.0, 8.0) and PL.RIB_Z0 == pytest.approx(34.0)
    centre = (qx * (PL.IN_SEAM + PL.IN_OUT) / 2, (PL.IN_SEAM + PL.IN_OUT) / 2 if qy > 0 else (PL.FRONT_PIVOT[0] - 21.0) / 2)
    along = {"x": 0.0, "y": 0.0}
    for axis, c, a, b in ribs:
        along[axis] += b - a
        assert abs(c - centre[1 if axis == "x" else 0]) <= 15.0, (axis, c)
    assert along["y"] >= (140.0 if qy > 0 else 90.0) and along["x"] >= 110.0
    lid = prints[f"lid_{q}"]
    for rib in _rib_boxes(qx, qy):
        assert (lid & rib).volume == pytest.approx(rib.volume, rel=1e-6)          # solid, from z 34 up to the deck
    bare, ribbed = lid_press_mm()
    print(f"lid press, 50 N at the bay centre: bare deck {bare:.2f} mm, ribbed {ribbed:.2f} mm")
    assert ribbed <= 1.0 and ribbed <= bare / 2.5


def test_the_lid_ribs_keep_their_headroom_over_everything_in_the_bays(world):
    """Contract with the console: bay contents stay below z 33 except the K1 / fuse / DIN
    stack, the P2 module and the TB6600. The ribs keep 3 mm over everything (so they are
    cut back round K1) and never pass over the P2 module.

    Requirement 25 (clearances)."""
    contents = [k for k, _, _ in PL._bay_contents()]
    assert {"k1_relay", "p2_module", "driver"} <= set(contents)
    avoided = []
    for q, (qx, qy) in PL.QUADS.items():
        PL.lid_ribs(qx, qy, cut_by=avoided)
        for name in contents:
            part, bb = world[name]
            room = PL.RIB_Z0 - bb.min.Z if name in PL.RIB_NEVER_OVER else P.LID_RIB_HEADROOM
            for rib in _rib_boxes(qx, qy, drop=room):
                if not apart(rib.bounding_box(), bb):
                    assert (rib & part).volume < 1e-6, (q, name)
    print("ribs cut back for:", sorted(set(avoided)))
    assert set(avoided) >= {"k1_relay", "p2_module"}
    k1, kb = world["k1_relay"]
    over = box(kb.min.X, kb.max.X, kb.min.Y, kb.max.Y, kb.max.Z, kb.max.Z + 3.0)
    assert ZT - kb.max.Z >= 3.0 and (world["lid_rr"][0] & over).volume < 1e-9
    p2, pb = world["p2_module"]
    over = box(pb.min.X, pb.max.X, pb.min.Y, pb.max.Y, pb.max.Z, ZT - 1e-3)     # nothing but the deck over the P2
    assert ZT - pb.max.Z >= 15.0 and (world["lid_rl"][0] & over).volume < 1e-9


def test_a_rib_carries_each_rear_lids_strip_over_the_x_beam(prints, skeleton):
    """In place of the legs: the strip over the cable channel is carried by a rib, which
    stops the fitting slide short of the rear tray's seam wall, stays out of the cable
    notches' way and clear of the ballast.

    Requirement 22 (one way only)."""
    y0, y1 = P.LID_CHANNEL_RIB_Y
    assert y1 + P.REAR_LID_FIT[1] <= P.SEAM - 1.0
    assert abs(P.LID_RIB_REAR[0] - P.NOTCH_XBEAM_X) >= P.NOTCH[0] / 2 + 5.0
    for q, x in (("rr", P.LID_RIB_REAR[0]), ("rl", -P.LID_RIB_REAR[0])):
        rib = box(x - 1.0, x + 1.0, y0, y1, PL.RIB_Z0, ZT)
        assert (prints[f"lid_{q}"] & rib).volume == pytest.approx(rib.volume, rel=1e-6)
    assert PL.RIB_Z0 - skeleton["ballast_top"].bounding_box().max.Z >= 15.0      # the leads pass between


# --- harness anchors ----------------------------------------------------------------------
def _axis(v) -> tuple[int, int]:
    """(axis index, sign) of an axis letter ('x', '-y') or a unit tuple."""
    if isinstance(v, str):
        return "xyz".index(v[-1]), -1 if v.startswith("-") else 1
    k = max(range(3), key=lambda i: abs(v[i]))
    return k, 1 if v[k] > 0 else -1


def _notch_walls(qx, qy):
    """(axis, wall inner face, inward sign, notch centre along the wall) of a tray's cable notches."""
    out = [("y", qy * PL.IN_SEAM, qy, qx * P.NOTCH_XBEAM_X)]
    if qy > 0:
        out += [("x", qx * PL.IN_SEAM, qx, y) for y in P.NOTCH_SPOKE_Y]
    return out


UNUSED_QUARTERS = ("TB-FL-b", "TB-FR-b", "TB-RL-Sb", "TB-RL-E1", "TB-RR-Sb", "TB-RR-W1", "TB-RR-W6")   # quarter points no run comes to


def test_a_tie_bridge_stands_8_mm_under_a_cable_notch_at_each_quarter_point_a_run_comes_to(prints):
    """Requirements 64, 65, and 53 (no feature without a job). A bundle is tied on the bridge
    on its own side of the notch it crosses a wall by. Nine of the notches' sixteen quarter
    points have one; the seven that no run comes to have none."""
    slot, bar_h, gap, bar_t = P.TIE_BRIDGE
    assert (slot, bar_h, gap) == (6.0, 3.0, 4.0) and P.TIE_BRIDGE_DROP == pytest.approx(8.0)
    z1 = ZT - P.NOTCH[1] - P.TIE_BRIDGE_DROP
    anchors = PL.harness_anchors()
    bridges = {name: a for name, a in anchors.items() if name.startswith("TB-")}
    found, bare = set(), 0
    for q, (qx, qy) in PL.QUADS.items():
        tray = prints[f"tray_{q}"]
        for axis, face, inward, centre in _notch_walls(qx, qy):
            for s in (-1, 1):
                c = centre + s * P.NOTCH[0] / 4
                n = face + inward * (gap + bar_t / 2)
                middle = (c, n, z1 - bar_h / 2) if axis == "y" else (n, c, z1 - bar_h / 2)
                here = [name for name, a in bridges.items() if math.dist(a.at, middle) < 1e-6]

                def probe(n0, n1, half, za, zb):
                    lo, hi = sorted((face + inward * n0, face + inward * n1))
                    if axis == "y":
                        return box(c - half, c + half, lo, hi, za, zb)
                    return box(lo, hi, c - half, c + half, za, zb)

                bar = probe(gap + 0.1, gap + bar_t - 0.1, slot / 2, z1 - bar_h + 0.1, z1 - 0.1)
                if not here:
                    assert (tray & bar).volume < 1e-9, (q, axis, c)
                    bare += 1
                    continue
                assert len(here) == 1 and anchors[here[0]].host == f"tray_{q}"
                found.add(here[0])
                assert (tray & bar).volume == pytest.approx(bar.volume, rel=1e-6), here
                behind = probe(0.1, gap - 0.1, slot / 2 - 0.1, z1 - bar_h - 6.0, z1 + 6.0)   # the tie's way down
                assert (tray & behind).volume < 1e-9, here
    assert found == set(bridges) == set(PL.NOTCH_TIES) and len(found) == 9 and bare == 7
    assert not set(UNUSED_QUARTERS) & set(anchors)


@pytest.mark.parametrize("normal, along", [("z", "x"), ("z", "y"), ("y", "x"), ("-y", "x"), ("x", "y"), ("-x", "y"),
                                           ("x", "z"), ("-y", "z")])
def test_one_tie_saddle_stands_on_a_floor_or_a_wall_with_its_bar_level_or_upright_and_prints_there(normal, along):
    """The harness's one anchor (params.TIE_BRIDGE): a bar a tie's width off its surface
    between two posts. Built here on a bare slab the way a tray prints it, floor down.

    Requirements 17 (no supports), 57 (one way to do each thing), 64 (strain relief at every end)
    and 65 (held along the way)."""
    slot, bar_h, gap, bar_t = P.TIE_BRIDGE
    assert (slot, bar_h, gap, bar_t) == (6.0, 3.0, 4.0, 2.5) and P.TIE_POST == pytest.approx(2.0)
    at = (10.0, 20.0, 30.0)
    k, sgn = _axis(normal)
    j, _ = _axis(along)
    i = 3 - j - k
    face = at[k] - sgn * (gap + bar_t / 2)

    def block(dn0, dn1, half_j, half_i):
        """A box from dn0 to dn1 off the surface, +-half_j along the bar and +-half_i across it."""
        r = [None, None, None]
        r[k] = tuple(sorted((face + sgn * dn0, face + sgn * dn1)))
        r[j], r[i] = (at[j] - half_j, at[j] + half_j), (at[i] - half_i, at[i] + half_i)
        return box(*r[0], *r[1], *r[2])

    part = block(-3.0, 0.0, 20.0, 20.0) + PL.tie_saddle(at, normal, along)
    assert len(part.solids()) == 1 and part.is_valid
    assert T._overhangs(Pos(0, 0, -part.bounding_box().min.Z) * part) == []
    bar = block(gap + 0.05, gap + bar_t - 0.05, slot / 2, bar_h / 2 - 0.05)
    assert (part & bar).volume == pytest.approx(bar.volume, rel=1e-6)            # the bar, the tie's width off the surface
    # the window behind the bar, right through. Under an upright bar its roof rises at 45 degrees from the
    # wall to the bar: the outer 1.5 mm, where the tie lies against the bar, is open for 4.4 of the 6 mm
    r = [None, None, None]
    r[k] = tuple(sorted((face + sgn * (gap - 1.5), face + sgn * (gap - 0.05))))
    r[j] = (at[j] - slot / 2 + 0.05, at[j] + slot / 2 - (1.55 if j == 2 and k != 2 else 0.05))
    r[i] = (at[i] - bar_h / 2 - 2.0, at[i] + bar_h / 2 + 2.0)
    assert (part & box(*r[0], *r[1], *r[2])).volume < 1e-9
    posts = block(0.05, gap + bar_t - 0.05, slot / 2 + P.TIE_POST - 0.05, bar_h / 2 - 0.05) - \
        block(0.0, gap + bar_t, slot / 2 + 0.05, bar_h)
    assert (part & posts).volume == pytest.approx(posts.volume, rel=1e-6)        # a post each end, out to the bar's face
    assert tuple(part.bounding_box().size)[k] == pytest.approx(3.0 + gap + bar_t)
    room = PL.tie_room(at, normal, along)
    assert (part & room).volume < 1e-9 and tuple(room.bounding_box().size)[k] == pytest.approx(P.TIE_ROOM)


def test_the_trays_report_ten_harness_stations_with_all_the_harness_needs_and_a_saddle_stands_at_each(prints, world):
    """Requirements 64, 65: harness_anchors() is where the harness reads the trays' tie
    points from, and it gives everything needed to lay a cable on one: the bar's middle,
    the way the cable runs over it, the side of the bar it lies on, how far from the middle
    that face is, and the tray that carries it. At each the bar is there, its window is open
    and the bundle's room beyond it is clear of every part of the machine."""
    anchors = PL.harness_anchors()
    assert set(anchors) == set(PL.NOTCH_TIES) | {PL.RLQ} and len(anchors) == 10
    assert anchors == PL.harness_anchors(None)                               # nothing here moves with the layout
    for name, at in {"TB-RL-Sa": (-112.0, 28.75, 18.5), "TB-RL-E2": (-28.75, 48.0, 18.5), "TB-RL-E6": (-28.75, 148.0, 18.5),
                     "TB-RR-W2": (28.75, 48.0, 18.5), "TB-RR-W5": (28.75, 132.0, 18.5), "TB-RR-Sa": (112.0, 28.75, 18.5),
                     "TB-FR-a": (112.0, -28.75, 18.5), "TB-FL-a": (-112.0, -28.75, 18.5)}.items():
        assert anchors[name].at == pytest.approx(at), name
    slot, bar_h, gap, bar_t = P.TIE_BRIDGE
    for name, a in anchors.items():
        assert a.kind == "tie saddle" and a.host == ("tray_rl" if name == PL.RLQ else f"tray_{name.split('-')[1].lower()}")
        (k, sgn), (j, _) = _axis(a.off), _axis(a.along)
        i = 3 - j - k
        assert j != k and sorted(abs(v) for v in a.along) == sorted(abs(v) for v in a.off) == [0, 0, 1], name
        if name == PL.RLQ:
            assert (a.off, a.along, a.reach) == ((0, 0, 1), (1, 0, 0), pytest.approx(P.TIE_WEB / 2))   # on top of the fin's web
        else:
            wall = 1 if abs(a.at[1]) < abs(a.at[0]) else 0                           # a seam wall: the cross's side of its bay
            assert k == wall and sgn == (1 if a.at[k] > 0 else -1) and a.reach == pytest.approx(bar_t / 2), name   # the bay's side
        tray = prints[a.host]

        def block(n0, n1, half_j, half_i):
            r = [None, None, None]
            r[k] = tuple(sorted((a.at[k] + sgn * n0, a.at[k] + sgn * n1)))
            r[j], r[i] = (a.at[j] - half_j, a.at[j] + half_j), (a.at[i] - half_i, a.at[i] + half_i)
            return box(*r[0], *r[1], *r[2])

        bar = block(-a.reach + 0.05, a.reach - 0.05, slot / 2 - 0.05, bar_h / 2 - 0.05)
        assert (tray & bar).volume == pytest.approx(bar.volume, rel=1e-6), name
        window = block(-a.reach - gap + 0.05, -a.reach - 0.05, slot / 2 - 0.05, bar_h / 2 + 1.0)
        assert (tray & window).volume < 1e-9, name
        lies = block(a.reach + 0.05, a.reach + 1.0, slot / 2, bar_h / 2 - 0.05)          # the face the cable lies on is bare
        assert (tray & lies).volume < 1e-9, name
        room = PL.tie_room(a.at, a.off, a.along)
        assert _overlaps(room, world, tol=1e-6) == {}, name


def test_the_ties_along_each_rear_trays_walls_are_no_more_than_120_mm_apart():
    """Requirement 65, for the bundles that follow the walls: from the saddles under the
    X-beam-side notch, round the corner by the column and up the spoke-side wall."""
    anchors = PL.harness_anchors()
    for path in (["TB-RL-Sa", "TB-RL-E2", "TB-RL-E5", "TB-RL-E6"], ["TB-RR-Sa", "TB-RR-W2", "TB-RR-W5"]):
        pts = [anchors[k].at for k in path]
        hops = [abs(a[0] - b[0]) + abs(a[1] - b[1]) for a, b in zip(pts, pts[1:])]      # along the walls
        print(path[0][:5], "tie to tie along the walls:", [round(h, 1) for h in hops])
        assert max(hops) <= 120.0
        assert max(hops) == pytest.approx(P.NOTCH_XBEAM_X - P.NOTCH[0] / 4 - PL.IN_SEAM + P.NOTCH_SPOKE_Y[0] + P.NOTCH[0] / 4
                                          - PL.IN_SEAM - 2 * (P.TIE_BRIDGE[2] + P.TIE_BRIDGE[3] / 2))   # round the corner


def test_every_cable_that_comes_down_through_the_deck_is_tied_where_it_enters_its_bay(prints, skeleton):
    """Requirements 64, 65. Three ways in. The motor lead drops through the right-rear lid's
    slot under the turret; the eight switch cores turn out of the column's -X slot over the
    corner bracket's leg and down the left-rear lid's cut-out. Both then lie in the channel
    over the X beam, under a lid (a channel needs no tie), to the notch into their bay, and
    are tied at the saddle just inside it. The force and encoder cables come out of the back
    slot on their bend, down the rear lids' cut-out under the hood, and are tied at RL-Q
    where they cross the bay's wall (the tests of the column's foot follow them there)."""
    a = PL.harness_anchors()
    x0, x1, y1 = P.MOTOR_CABLE_SLOT
    ways = {"motor": ((x0 + x1) / 2, "TB-RR-Sa"), "switches": (-P.HALF - P.COLUMN_SLOT_CUT_NX / 2, "TB-RL-Sa")}
    for run, (x, tie) in ways.items():
        at = a[tie].at
        notch_x = math.copysign(P.NOTCH_XBEAM_X, at[0])
        assert abs(at[0] - notch_x) <= P.NOTCH[0] / 2                     # the tie stands under the notch it comes in by
        into_bay = (at[1] - P.SEAM) + (ZT - P.NOTCH[1] - at[2])          # from the wall's outer face, over the notch's floor
        print(run, "channel:", round(abs(notch_x - x), 1), "mm; wall to tie:", round(into_bay, 1), "mm")
        assert into_bay <= 40.0, run
        # the channel: over the beam, between the seam walls, under the rear lid all the way
        lid = prints["lid_rr" if at[0] > 0 else "lid_rl"]
        over = box(*sorted((x, notch_x)), -P.HALF + 2.0, P.HALF - 2.0, ZT + 0.1, ZD - P.C_EDGE - 0.05) - \
            box(x0 - 1.1, x1 + 1.1, -P.HALF, y1 + 1.1, ZT, ZD) - \
            box(-P.HALF - P.COLUMN_SLOT_CUT_NX - 2.0, -P.HALF, -P.HALF, P.HALF, ZT, ZD)
        assert (lid & over).volume == pytest.approx(over.volume, rel=1e-6), run
        room = ZT - (skeleton["ballast_top"].bounding_box().max.Z if at[0] < 0 else 0.0)
        assert room >= 25.0, run                                          # over the top ballast on the -X side


@pytest.mark.parametrize("largest", [False, True], ids=["nominal", "largest"])
def test_the_motor_lead_climbs_off_its_saddle_and_crosses_the_wall_inside_the_notch(L, largest):
    """Requirements 64, 66. The motor lead lies level over TB-RR-Sa's bar, then climbs at its
    own bend toward the notch's middle and turns square across the wall on the notch's floor.
    At its largest (the 4.89 group) the point where it turns across still keeps half its
    diameter and AIR inside the notch's edge."""
    import harness as H
    k = H._size("motor", largest)
    d = H.STOCK[k].d
    _, b = H._over_bridge(L, "TB-RR-Sa", k)
    edge = P.NOTCH_XBEAM_X + P.NOTCH[0] / 2
    print("motor", "largest" if largest else "nominal", "d", d, "crosses at x", round(b[0], 2), "notch edge", edge)
    assert edge - b[0] >= d / 2 + H.AIR
    assert b[0] - (P.NOTCH_XBEAM_X - P.NOTCH[0] / 2) >= d / 2 + H.AIR


def test_rl_qs_fin_stands_two_bends_behind_the_back_slot_over_a_notch_floor_the_cables_clear(prints, world):
    """Requirement 64. The two signal cables make a quarter turn out of the back slot and a
    second one into the rear-left bay, so they cross its wall two bend radii behind the
    slot's cavity. The notch there is the left tray's alone and deeper than the others; the
    fin beside it carries the tie window. Its top stands CABLE_ROOM over the notch's floor,
    so the cables bear on the web and pass the wall clear of it, and it stops short of the
    Edge board's edge, so the board still lifts straight out."""
    q = PL.harness_anchors()[PL.RLQ].at
    r, d = P.SIGNAL_CABLE_BEND, P.SIGNAL_CABLE_D
    assert r >= 10 * d
    cavity_y = P.HALF - (P.SLOT_LIP + P.SLOT_DEPTH) / 2                   # the back slot's cavity centre
    assert q[1] == pytest.approx(cavity_y + 2 * r)
    y0, y1n, floor = P.NOTCH_RLQ
    assert (y0, y1n, floor) == (60.0, 90.0, 13.0) and floor < ZT - P.NOTCH[1]      # deeper than the other notches
    at_wall = cavity_y + r + r * math.sin(math.acos(1.0 - (P.SEAM + P.WALL_PANEL / 2) / r))
    assert y0 + 2 * d <= at_wall - d and at_wall + d <= y1n - 2 * d       # a second quarter turn crosses the wall inside it
    top = floor + P.CABLE_ROOM
    assert q[2] == pytest.approx(top - P.TIE_WEB / 2) and abs(q[0]) - PL.IN_SEAM == pytest.approx(P.TIE_BRIDGE[0] / 2 + P.TIE_POST)
    tray = prints["tray_rl"]
    notch = box(-PL.IN_SEAM + 0.05, -P.SEAM + 0.5, y0 + 0.1, y1n - 0.1, floor + 0.05, ZT + 1.0)
    assert (tray & notch).volume < 1e-9                                   # the notch, through the spoke-side wall
    under = box(-PL.IN_SEAM + 0.1, -P.SEAM - 0.1, y0 + 0.1, y1n - 0.1, floor - 5.0, floor - 0.1)
    assert (tray & under).volume == pytest.approx(under.volume, rel=1e-6)
    plain = box(P.SEAM + 0.1, PL.IN_SEAM - 0.1, y0 + 5.0, y1n - 5.0, floor + 0.5, ZT - P.NOTCH[1] - 0.5)
    assert (prints["tray_rr"] & plain).volume == pytest.approx(plain.volume, rel=1e-6)   # the left tray's alone
    # the fin: from the wall's inner face, its top CABLE_ROOM over the notch's floor all the way
    fin = tray & box(-PL.IN_SEAM - 30.0, -PL.IN_SEAM - 0.05, q[1] - 1.4, q[1] + 1.4, floor - 30.0, ZT)
    fb = fin.bounding_box()
    assert fb.max.Z == pytest.approx(top) and fb.max.X == pytest.approx(-PL.IN_SEAM - 0.05)
    crest = box(fb.min.X + 0.05, -PL.IN_SEAM - 0.1, q[1] - 1.4, q[1] + 1.4, top - P.TIE_WEB + 0.05, top - 0.05)
    assert (tray & crest).volume == pytest.approx(crest.volume, rel=1e-6)
    assert world["edge_board"][1].max.X <= fb.min.X - 1.0                 # nothing of the fin over the board


# --- the column's foot (requirements 24, 62, 63) -------------------------------------------
@pytest.fixture(scope="module", params=[False, True], ids=["nominal", "largest"])
def signal_cables(L, request):
    """The force and encoder cables as the harness lays them (W4 and W2), the cord at its
    nominal and at its largest: each one's jacketed length, from the head down the back slot
    to RL-Q and on."""
    import harness
    jacket = {"W4": "signal", "W2": "encoder"}
    return {rid: [s for s in harness.chains(L, request.param)[rid][0] if s.stock.startswith(jacket[rid])][-1]
            for rid in jacket}


@pytest.mark.parametrize("largest", [False, True], ids=["nominal", "largest"])
def test_the_signal_cables_and_the_bundle_to_x1_pass_cable_room_over_the_rear_bracket(L, skeleton, largest):
    """Requirement 63, at the column's foot. Out of the back slot's mouth the two signal
    cables slope down to RL-Q over the rear spoke, and the bundle to X1 crosses the spoke
    at the y 40 notches: the bracket that ties the column's back face to that spoke stands
    under all of them and every one keeps CABLE_ROOM off it, with the cord at its nominal
    and at its largest. Uncut, its 40 mm leg stood 12 mm over the notches' floor, under the
    mouth."""
    import harness
    bracket = skeleton[f"bracket_{VP.REAR}"]
    bb = bracket.bounding_box()
    floor = ZT - P.NOTCH[1]
    y0, y1 = (P.NOTCH_SPOKE_Y[0] + s * P.NOTCH[0] / 2 for s in (-1, 1))
    assert y0 < bb.max.Y and bb.min.Y < y1                                        # it stands in the notches' span
    assert bb.max.Z == pytest.approx(P.REAR_BRACKET[2]) and bb.max.Z <= floor - P.CABLE_ROOM
    assert P.BRACKET_LEG > floor                                                  # an uncut leg does not
    chains = harness.chains(L, largest)
    jacket = {"W4": "signal", "W2": "encoder"}
    room = {}
    for rid, k in jacket.items():
        sec = [s for s in chains[rid][0] if s.stock.startswith(k)][-1]
        pts = [p for p in sec.points(0.25) if bb.min.Y < p[1] < bb.max.Y + 10.0 and abs(p[0]) < P.HALF]
        assert pts, rid
        room[rid] = min(Vertex(*p).distance_to(bracket) for p in pts) - sec.d / 2
    print("largest" if largest else "nominal", {k: round(v, 2) for k, v in room.items()})
    assert min(room.values()) >= P.CABLE_ROOM - 0.05


def _at_the_foot(p) -> bool:
    """A point of a cable's centre line between the back slot and the bay wall, by the deck."""
    return abs(p[0]) < P.HALF and p[1] > 0.0 and ZT - 12.0 < p[2] < ZD + 30.0


def _room(section, part, where) -> float:
    """The least gap between a cable and a part: from the cable's centre line (a point every
    0.25 mm, where `where` says) to the part, less the cable's radius."""
    return min(Vertex(*p).distance_to(part) for p in section.points(0.25) if where(p)) - section.d / 2


def test_the_left_rear_lid_opens_at_the_minus_x_slot_only_as_wide_as_the_slot(prints, skeleton):
    """Down the cut-out the eye meets the slot's own width and a bracket painted black, so it reads
    as the slot going on into the plinth. It lets the switch cores turn down over the
    bracket's 6 mm leg through a 4 mm throat.

    Requirements 24 (cables) and 62 (seams are designed, and measured)."""
    w = P.COLUMN_SLOT_CUT
    assert w == pytest.approx(P.SLOT_OPEN + 1.0) and w <= 9.1 + 1e-9
    h, nx = P.HALF, P.COLUMN_SLOT_CUT_NX
    rl = prints["lid_rl"]
    z0, z1 = ZT + P.C_EDGE + 0.05, ZD - P.C_EDGE - 0.05                     # the lid's edge faces, between their chamfers
    assert _vol(rl, -h - nx + 1.05, -h, -w / 2 + 0.05, w / 2 - 0.05, ZT - 1.0, ZD + 1.0) < 1e-9
    assert _vol(rl, -h - nx + 0.05, -h, -w / 2 + 1.05, w / 2 - 1.05, ZT - 1.0, ZD + 1.0) < 1e-9      # R1 in its two corners
    for sy in (-1, 1):
        beside = box(-h - nx + 1.05, -h - P.REVEAL - 1.05, *sorted((sy * (w / 2 + 0.05), sy * (w / 2 + 1.0))), z0, z1)
        assert (rl & beside).volume == pytest.approx(beside.volume, rel=1e-6)
    beyond = box(-h - nx - 1.0, -h - nx - 0.05, -w / 2 + 1.5, w / 2 - 1.5, z0, z1)
    assert (rl & beyond).volume == pytest.approx(beyond.volume, rel=1e-6)
    throat = nx - P.BRACKET_T                                               # between the bracket's leg and the cut-out's end
    assert throat == pytest.approx(4.0)
    assert throat * w >= 2.5 * 8 * math.pi * 0.65 ** 2                      # eight 1.3 mm cores, loosely
    # what shows down it is black
    assert PL.KIND["bracket_nx"] == "dark"
    bb = skeleton["bracket_nx"].bounding_box()
    assert bb.min.X == pytest.approx(-h - P.BRACKET_LEG) and bb.max.Z <= ZT - 2.0


def test_the_rear_lids_share_one_square_edged_cut_out_behind_the_back_slot_under_the_hood(prints):
    """The two signal cables go down through it on their bend. It takes the hood's liner:
    the hood's inside width, the liner and a crush rib each side. Half of it is in each rear
    lid, and its edges are square: it lies under the hood, whose liner bears on them over
    the deck's whole thickness. Nothing else is open at the foot but the reveal round the
    column.

    Requirements 24 (cables), 62 (seams are designed, and measured) and 63 (the harness is part of
    the model)."""
    w, depth = P.SIGNAL_CUT
    assert w == pytest.approx(P.FOOT_HOOD_IN + 2 * (P.WALL_SHELL - P.REVEAL_DEPTH + P.CLOSURE_RIB[2])) and depth == 16.0
    assert P.CABLE_ROOM == pytest.approx(1.0)
    h = P.HALF
    rl, rr = prints["lid_rl"], prints["lid_rr"]
    for lid, sx in ((rl, -1), (rr, 1)):
        assert _vol(lid, *sorted((0.0, sx * (w / 2 - 0.02))), h, h + depth - 1.05, ZT - 1.0, ZD + 1.0) < 1e-9
        assert _vol(lid, *sorted((0.0, sx * (w / 2 - 1.05))), h, h + depth - 0.02, ZT - 1.0, ZD + 1.0) < 1e-9   # R1 in its corner
        # square edges: the deck is whole right up to its top beside the cut-out and behind it
        beside = box(*sorted((sx * (w / 2 + 0.02), sx * (w / 2 + 1.0))), h + P.REVEAL + 1.5, h + depth - 1.5, ZT + 0.02, ZD - 0.02)
        assert (lid & beside).volume == pytest.approx(beside.volume, rel=1e-6)
        behind = box(*sorted((sx * (P.REVEAL / 2 + 1.1), sx * (w / 2 - 1.5))), h + depth + 0.02, h + depth + 1.0, ZT + 0.02, ZD - 0.02)
        assert (lid & behind).volume == pytest.approx(behind.volume, rel=1e-6)
        ring = box(*sorted((sx * (w / 2 + 1.5), sx * (h - 2.0))), h + P.REVEAL + 0.05, h + 3.0, ZT + P.C_EDGE + 0.05,
                   ZD - P.C_EDGE - 0.05)
        assert (lid & ring).volume == pytest.approx(ring.volume, rel=1e-6)
    x0, x1, _, y1, _, _ = PL.foot_hood_box()                                # its edges lie under the hood's skin
    assert x0 < -w / 2 < x0 + P.REVEAL_DEPTH and x1 - P.REVEAL_DEPTH < w / 2 < x1 and y1 - P.REVEAL_DEPTH < h + depth < y1


def test_the_signal_cables_keep_a_millimetre_from_the_lids_the_hood_and_the_bay_wall_and_lie_on_rl_qs_web(
        signal_cables, prints):
    """Requirement 63, on the path the harness actually lays (not a quarter turn to a level
    run): out of the back slot's mouth on their bend, down through the rear lids' cut-out
    inside the hood, sloping on down the spoke channel, and by one tilted turn through the
    notch in the rear-left tray's wall onto RL-Q's fin. They keep CABLE_ROOM from the lids,
    the hood and the wall; on the fin the lower one comes down to the web, where the tie
    closes what is left."""
    zone = box(-P.HALF, P.HALF, 0.0, P.HALF + 60.0, ZT - 5.0, ZD + 20.0)
    near = {name: prints[name] & zone for name in ("lid_rl", "lid_rr", PL.HOOD)}
    tray = prints["tray_rl"]
    y0, y1n, floor = P.NOTCH_RLQ
    wall = tray & box(-PL.IN_SEAM + 0.001, -P.SEAM, y0 - 10.0, y1n + 10.0, floor - 10.0, ZT)
    a = PL.harness_anchors()[PL.RLQ]
    slot = P.TIE_BRIDGE[0]
    web = box(a.at[0] - slot / 2, a.at[0] + slot / 2, a.at[1] - 1.5, a.at[1] + 1.5, a.at[2] - a.reach, a.at[2] + a.reach)
    rooms = {}
    for rid, cable in signal_cables.items():
        assert any(_at_the_foot(p) for p in cable.points(0.25)), rid
        for name, part in near.items():
            rooms[(rid, name)] = _room(cable, part, _at_the_foot)
        rooms[(rid, "wall")] = _room(cable, wall, lambda p: -PL.IN_SEAM <= p[0] <= -P.SEAM and p[1] > P.HALF)
        rooms[(rid, "web")] = _room(cable, web, lambda p: abs(p[0] - a.at[0]) <= slot / 2 and p[1] > P.HALF)
    print({k: round(v, 2) for k, v in rooms.items()})
    assert min(v for (_, name), v in rooms.items() if name != "web") >= P.CABLE_ROOM - 1e-6
    lower = min(rooms[(rid, "web")] for rid in signal_cables)
    assert 0.0 < lower <= 0.75                                              # over the window: a tie's pull from the web
    for rid, cable in signal_cables.items():                               # ... and along the web, within half a bar's width
        over = [p for p in cable.points(0.25) if abs(p[0] - a.at[0]) <= slot / 2 and p[1] > P.HALF]
        assert max(abs(p[1] - a.at[1]) for p in over) <= P.TIE_BRIDGE[1] / 2, rid


def test_the_hood_is_the_covers_shell_a_reveal_over_the_deck_and_off_the_column_with_a_liner_behind_both_joints(prints, L):
    """Requirements 24 and 62. About 15 x 16 x 9: its inside width and a shell wall each
    side, R4 on the two edges away from the column, C1 round its roof and C0.6 round its
    skirt, like the turret. The outer REVEAL_DEPTH of its walls and roof is the skin: a
    REVEAL over the deck and a REVEAL off the column. The inner part is a liner that goes on
    down past the deck's top and forward to the column's face (to a FIT off the cover strip's
    cap under the roof), so neither joint gives a view of the cables. The roof's underside is
    level with the foot of the back slot's cover strip: the strip's cut end stands behind
    the roof."""
    hood = prints[PL.HOOD]
    assert PL.KIND[PL.HOOD] == "printed" and PL.PRINT_UP[PL.HOOD] == (0, 0, -1) and PL.QTY[PL.HOOD] == 1
    x0, x1, y0, y1, z0, z1 = PL.foot_hood_box()
    t, d, r, f, h, e = P.WALL_SHELL, P.REVEAL_DEPTH, P.REVEAL, P.FIT, P.HALF, 0.02
    xi, yi, xl, yl = x1 - t, y1 - t, x1 - d, y1 - d                          # the cavity's and the liner's faces
    assert P.FOOT_HOOD_IN == pytest.approx(P.SLOT_OPEN + 2 * P.CABLE_ROOM) and 2 * (P.SIGNAL_CABLE_D + P.CABLE_ROOM) <= 2 * xi
    assert (x0, x1, y0, z0) == pytest.approx((-P.FOOT_HOOD_IN / 2 - t, P.FOOT_HOOD_IN / 2 + t, h + r, ZD + r))
    assert 14.5 <= x1 - x0 <= 15.5 and 15.5 <= y1 - y0 <= 17.0
    assert z1 - z0 == pytest.approx(P.FOOT_STRIP_STOP + t - (ZD + r)) and z1 - z0 <= 9.0 + 1e-9   # nothing behind the mouth holds it up
    bb = hood.bounding_box()
    assert (bb.min.X, bb.max.X, bb.max.Y, bb.max.Z) == pytest.approx((x0, x1, y1, z1))
    strip = FR.slot_cover_runs(L)["back"][0][0]
    assert z1 - t == pytest.approx(strip) and z1 - strip >= 2.0             # even a strip cut 2 mm short ends behind the roof
    # the skin: nothing of the hood stands in the REVEAL over the deck or in the REVEAL off the column
    # outside the liner's faces, and the skin comes down and forward to there
    for xa, xb in ((x0 - 1.0, -xl - e), (xl + e, x1 + 1.0)):
        assert _vol(hood, xa, xb, h - 1.0, y1 + 1.0, ZD + e, z0 - e) < 1e-9
        assert _vol(hood, xa, xb, h - 1.0, y0 - e, ZD + e, z1 + 1.0) < 1e-9
    assert _vol(hood, x0 - 1.0, x1 + 1.0, yl + e, y1 + 1.0, ZD + e, z0 - e) < 1e-9
    lean = z1 - t + PL.HOOD_NOSE + (y0 - h - f)                             # where the brow's lean leaves the skin's face
    assert z1 - lean == pytest.approx(1.05) and z1 - lean <= d
    assert _vol(hood, x0 - 1.0, x1 + 1.0, h - 1.0, y0 - e, lean + e, z1 + 1.0) < 1e-9
    for sx in (-1, 1):
        skin = box(*sorted((sx * (xl + e), sx * (x1 - 0.7))), y0 + e, y1 - 6.0, z0 + 0.7, z1 - 1.1)
        assert (hood & skin).volume == pytest.approx(skin.volume, rel=1e-6)
        # the liner: the wall's inner part, from the column's face back, from under the deck's top up to the roof
        side = box(*sorted((sx * (xi + e), sx * (xl - e))), h + e, yl - 2.0, ZD - 1.0, z1 - t - e)
        assert (hood & side).volume == pytest.approx(side.volume, rel=1e-6)
    rear = box(-xi + 1.5, xi - 1.5, yi + e, yl - e, ZD - 1.0, z1 - 1.1)
    assert (hood & rear).volume == pytest.approx(rear.volume, rel=1e-6)
    assert bb.min.Y == pytest.approx(h)                                      # its two front ends reach the column's face
    # the roof's edge: a 45 degree lean from the skin's face, three layers over the roof's underside a FIT off the face
    # (printed roof-down, no layer of it thins out to nothing), ending over the mouth in a nose a FIT off the strip's cap,
    # so the hood goes on and off past it; at the liner's two ends the lean runs on to the column's face, so no ledge is
    # left on them
    proud = P.SLOT_COVER_CAP[1]
    assert PL.HOOD_NOSE == pytest.approx(0.6) and PL.HOOD_NOSE / 0.2 == pytest.approx(3.0)
    brow = box(-xi + e, xi - e, h + proud + f + e, y0, z1 - t + e, z1 - t + PL.HOOD_NOSE + proud - e)
    assert (hood & brow).volume == pytest.approx(brow.volume, rel=1e-6)
    assert _vol(hood, -xi + e, xi - e, h - 1.0, h + proud + f - e, z1 - t + e, z1 + 1.0) < 1e-9   # ... a FIT off the cap
    for u in (0.05, y0 - h - proud - f - 0.05):                             # the lean itself, at 45 degrees, to the nose
        assert hood.is_inside(Vector(0.0, y0 - u, lean - u - 0.05)) and not hood.is_inside(Vector(0.0, y0 - u, lean - u + 0.05))
    for sx in (-1, 1):
        xm = sx * (xi + xl) / 2
        assert hood.is_inside(Vector(xm, h + 0.05, lean - (y0 - h) - 0.1))
        assert not hood.is_inside(Vector(xm, h + 0.05, lean - (y0 - h) + 0.1))
    # closed above, behind and at both sides; open to the column and downward only
    for solid in (box(-xi, xi, y0 + 1.1, yi, z1 - t + e, z1 - 1.1), box(-xi, xi, yi + e, yl - e, z0 + 0.7, z1 - 1.1)):
        assert (hood & solid).volume == pytest.approx(solid.volume, rel=1e-6)
    assert _vol(hood, -xi + e, xi - e, h - 1.0, yi - e, ZD - 5.0, z1 - t - e) < 1e-9
    # the covers' form: R4 on the two rear edges, square against the column, C1 round the roof, C0.6 round the skirt
    zm, ym = (z0 + z1) / 2, y0 + 3.0
    for sx in (-1, 1):
        assert not hood.is_inside(Vector(sx * (x1 - 0.5), y1 - 0.5, zm)) and hood.is_inside(Vector(sx * (x1 - 1.4), y1 - 1.4, zm))
        assert hood.is_inside(Vector(sx * (x1 - 0.2), y0 + 0.2, zm))
        assert not hood.is_inside(Vector(sx * (x1 - 0.2), ym, z1 - 0.2)) and hood.is_inside(Vector(sx * (x1 - 0.7), ym, z1 - 0.7))
        assert not hood.is_inside(Vector(sx * (x1 - 0.15), ym, z0 + 0.15)) and hood.is_inside(Vector(sx * (x1 - 0.5), ym, z0 + 0.5))
    assert (P.R_M, P.C_EDGE, P.C_FOOT, P.WALL_SHELL) == (4.0, 1.0, 0.6, 2.4)


def test_the_hoods_liner_keys_into_the_cut_out_and_grips_both_rear_lids(prints):
    """No fastener: below the deck's top the liner stands in the rear lids' cut-out, inside
    the deck's thickness, a crush rib's height off its two sides and its end, with a rib on
    each side and two on the rear drawn to the lids' faces. Two ribs touch each lid, so the
    hood is pegged into both, and the rear ones press its front ends onto the column.

    Requirements 22 (one way only), 24 (cables) and 62 (seams are designed, and measured)."""
    hood, lids = prints[PL.HOOD], (prints["lid_rl"], prints["lid_rr"])
    w, depth = P.SIGNAL_CUT
    deep, lead = P.FOOT_HOOD_RIM
    rib_w, _, rib_h = P.CLOSURE_RIB
    x0, x1, y0, y1, _, _ = PL.foot_hood_box()
    t, d, h, e = P.WALL_SHELL, P.REVEAL_DEPTH, P.HALF, 0.02
    xi, yi, xl, yl, foot = x1 - t, y1 - t, x1 - d, y1 - d, ZD - deep
    assert not getattr(hood, "fasteners", [])
    assert (w / 2 - xl, h + depth - yl) == pytest.approx((rib_h, rib_h)) and rib_h == pytest.approx(0.2)
    assert deep >= 2.5 and foot >= ZT + 0.2                                 # deep in the deck, and not through it
    rim = hood & box(-20.0, 20.0, 0.0, 60.0, ZT - 5.0, ZD - e)              # what stands below the deck's top
    rb = rim.bounding_box()
    assert len(rim.solids()) == 1 and (rb.min.Z, rb.min.Y) == pytest.approx((foot, h))
    assert (rb.min.X, rb.max.X, rb.max.Y) == pytest.approx((-w / 2 + 0.01, w / 2 - 0.01, h + depth - 0.01))
    for sx in (-1, 1):
        leg = box(*sorted((sx * (xi + e), sx * (xl - e))), h + 1.0, yl - 2.0, foot + lead + e, ZD)
        assert (hood & leg).volume == pytest.approx(leg.volume, rel=1e-6)
    back = box(-xi + 1.5, xi - 1.5, yi + e, yl - e, foot + lead + e, ZD)
    assert (hood & back).volume == pytest.approx(back.volume, rel=1e-6)
    assert _vol(hood, -xi + e, xi - e, h - 1.0, yi - e, ZT - 5.0, ZD) < 1e-9                # the cables' way down is open
    assert not rim.is_inside(Vector(0.0, yl - 0.1, foot + 0.1)) and rim.is_inside(Vector(0.0, yl - 0.45, foot + 0.45))   # lead-in
    for lid, sx in zip(lids, (-1, 1)):
        assert (hood & lid).volume < 1e-6
        end = box(*sorted((sx * 0.6, sx * (xl - 1.2))), yl + e, h + depth, foot + lead, ZD - e)
        side = box(*sorted((sx * (xl + e), sx * w / 2)), h + 1.5, yl - 1.2, foot + lead, ZD - e)
        for where, across in ((end, "X"), (side, "Y")):                     # one rib on each face, the closures' section
            rib = rim & where
            ribb = rib.bounding_box()
            assert len(rib.solids()) == 1 and rib.volume > 0.03 and getattr(ribb.size, across) <= rib_w, sx
            assert (ribb.min.Z, ribb.max.Z) == pytest.approx((foot + lead, ZD - lead))   # inside the deck: none shows in the reveal
        assert hood.distance_to(lid) == pytest.approx(0.01, abs=1e-3)       # drawn to the lid's faces: the print's fat is the crush
        # the faces the ribs bear on are flat and square: the cut-out's edges are not eased
        face = box(*sorted((sx * (w / 2 + e), sx * (w / 2 + 0.3))), h + P.REVEAL + P.C_EDGE + 0.1, yl - 1.2, ZT + e, ZD - e)
        assert (lid & face).volume == pytest.approx(face.volume, rel=1e-6)


def test_the_hood_goes_straight_down_after_both_rear_lids_and_comes_off_before_either(world):
    """Its fitting motion is a straight push down behind the column's foot, over the cables,
    its front ends sliding down the column's face. Seated, its liner stands in both rear
    lids' cut-out: neither lid can make its own last move until the hood is lifted off.

    Requirements 22 (one way only) and 24 (cables)."""
    hood = world[PL.HOOD][0]
    assert hood.distance_to(world["column"][0]) < 1e-6                       # it bears on the column
    for dz in (25.0, 20.0, 15.0, 10.0, 8.0, 6.0, 5.0, 4.0, 3.0, 2.5, 2.0, 1.5, 1.0, 0.5, 0.0):
        assert _overlaps(Pos(0.0, 0.0, dz) * hood, world, skip=(PL.HOOD,), tol=0.01) == {}, dz
    for q in ("rl", "rr"):
        lid = world[f"lid_{q}"][0]
        poses = PL.lid_fitting(*PL.QUADS[q])[:-1]
        assert [i for i, loc in enumerate(poses) if _overlaps(loc * lid, {PL.HOOD: world[PL.HOOD]}, tol=0.01)], q
    assert PL.HOOD in PL.SKELETON_BEFORE


FOOT_EYES = {"+X side": (1, 0, 0), "-X side": (-1, 0, 0), "rear": (0, 1, 0), "rear, toward +X": (1, 1, 0),
             "rear, toward -X": (-1, 1, 0)}
FOOT_OPEN = ("rear", "rear, toward +X", "rear, toward -X")      # the looks that reach into the back slot's mouth
SWITCH_RUNS = ("W5a", "W5b", "W5c", "W5d")       # the four switch leads, down the column's -X slot


def _shown(seen, names) -> dict[str, float]:
    """What shows of `names` in a render.seen result, by test_fit's rule: over SHOWS_MM2, and
    not through a slit under HAIRLINE."""
    return {k: round(seen[k][0], 1) for k in names if k in seen and seen[k][0] > T.SHOWS_MM2
            and min(seen[k][1][1] - seen[k][1][0], seen[k][1][3] - seen[k][1][2]) >= T.HAIRLINE}


def test_with_the_hood_on_neither_signal_cable_shows_above_the_deck_from_the_sides_or_from_behind(signal_cables, world):
    """Requirement 24, at the column's foot. Looking square-on from each side, from behind
    and from the two quarters between, with the column, its cover strips, the rear trays and
    lids and the rear closure in the way: nothing of either cable shows, and the hood is what
    is seen there. Lift the hood off and the cord shows in the mouth, between the deck and the
    strip's foot, from behind and from both quarters (the force cable lies behind it in the
    slot). Square-on from a side the column's own back face stands in front of the mouth, so
    that look shows little of the cables even without the hood, less than the quarter look
    beside it: it cannot tell whether the hood is on, and the three looks into the mouth are
    the ones that prove it."""
    zone = box(-P.HALF - 10.0, P.HALF + 10.0, 0.0, P.HALF + 30.0, ZD, ZD + 40.0)        # the cables, above the deck
    scene = {k: render.mesh(world[k][0], tol=0.1) for k in ("column", "slot_covers", "tray_rl", "tray_rr", "lid_rl", "lid_rr",
                                                            "end_closure_py", PL.HOOD)}
    cables = {f"cable_{rid}": render.mesh(c.solid() & zone, tol=0.05) for rid, c in signal_cables.items()}
    bare = {k: v for k, v in scene.items() if k != PL.HOOD}
    lifted = {}
    for view, eye in FOOT_EYES.items():
        covered = render.seen(scene | cables, eye)
        assert _shown(covered, cables) == {}, view
        assert covered[PL.HOOD][0] > 50.0, view                              # the hood is what is seen there
        lifted[view] = sum(v[0] for k, v in render.seen(bare | cables, eye).items() if k in cables)
    print({k: round(v, 1) for k, v in lifted.items()})
    assert set(FOOT_OPEN) < set(FOOT_EYES)
    for view in FOOT_OPEN:
        assert lifted[view] > 10.0, view
    assert lifted["+X side"] < lifted["rear, toward +X"] and lifted["-X side"] < lifted["rear, toward -X"]


def test_from_the_minus_x_side_no_switch_lead_shows_over_the_deck(L, world):
    """Requirement 24, at the foot of the column's -X slot. Nothing of the plinth stands on
    the deck there: a switch bracket may come down to a REVEAL over it. The slot's cover
    strip closes the mouth instead. Its foot stands below the deck's top, in the left-rear
    lid's cut-out, which is the mouth's own width and leaves the strip's way down free.
    Looking square-on from -X, with the column, its strips, the left-hand trays and lids and
    the closure in the way, nothing of a switch lead shows over the deck; with the mouth
    bare they would."""
    import harness
    strips = FR.slot_cover_runs(L)["nx"]
    foot, top = strips[0]
    assert foot <= ZD - 0.5 and top >= ZD + 40.0                            # one piece from inside the cut-out up
    way = box(-P.HALF - 0.01, -P.HALF + P.SLOT_COVER[1], -P.SLOT_COVER[0] / 2, P.SLOT_COVER[0] / 2, ZT - 1.0, ZD + 1.0)
    assert (world["lid_rl"][0] & way).volume < 1e-9
    zone = box(-P.HALF - 30.0, 0.0, -P.HALF, P.HALF, ZD, ZD + 40.0)        # the leads, above the deck
    scene = {k: render.mesh(world[k][0], tol=0.1) for k in ("column", "slot_covers", "tray_fl", "tray_rl", "lid_fl", "lid_rl",
                                                            "end_closure_nx")}
    leads = {}
    for rid in SWITCH_RUNS:
        lengths = [s.solid() & zone for chain in harness.RUN[rid].route(L) for s in chain]
        lengths = [p for p in lengths if p.volume > 1e-6]
        assert lengths, rid                                                 # every one of them comes down to the foot
        leads[f"cable_{rid}"] = render.mesh(Compound(children=lengths), tol=0.05)
    eye = FOOT_EYES["-X side"]
    assert _shown(render.seen(scene | leads, eye), leads) == {}
    bare = {k: v for k, v in scene.items() if k != "slot_covers"}
    assert sum(_shown(render.seen(bare | leads, eye), leads).values()) > 1.0


def test_the_turrets_skirt_stands_a_reveal_over_a_closed_flat_deck_whatever_its_length(world):
    """Requirement 62, turret | deck, read from drive.motor_cover_box() so it holds for any
    turret: the skirt a REVEAL over the deck all round, nothing standing in that reveal but
    the kerb of the motor leads' grommet, far inside the walls; the deck under its three
    outer walls the two right-hand lids' flat tops, broken only by the one seam between
    them. The gap the lids leave beside the column for the bracket's apron and the motor
    cable's slot lie inside it, and it ends well inside the plinth's side."""
    x0, x1, y0, y1, z0, _ = D.motor_cover_box()
    tb = world[TURRET][1]
    assert (tb.min.X, tb.max.X, tb.min.Y, tb.min.Z) == pytest.approx((x0, x1, y0, z0))
    assert tb.max.Y == pytest.approx(D.turret_corner()["y"])                 # its rear-top corner stands behind the rear plane
    skirt = (world[TURRET][0] & box(x0 - 1.0, x1 + 1.0, y0 - 1.0, tb.max.Y + 1.0, z0 - 1.0, z0 + 10.0)).bounding_box()
    assert (skirt.min.Y, skirt.max.Y) == pytest.approx((y0, y1))             # ... and the skirt is the box's own foot
    assert z0 == pytest.approx(ZD + P.REVEAL) and x0 == pytest.approx(P.HALF + P.REVEAL) and x1 <= HP - 40.0
    reveal = box(x0, x1, y0, y1, ZD + 0.02, z0 - 0.02)
    assert _overlaps(reveal, world, skip=(GROMMET,), tol=1e-6) == {}
    w = P.WALL_SHELL
    gb = world[GROMMET][1]                                                   # the kerb: 10 mm and more inside the skirt
    assert min(gb.min.X - x0, x1 - w - gb.max.X, gb.min.Y - (y0 + w), y1 - w - gb.max.Y) >= 10.0
    ax, ay0, ay1 = P.LID_APRON
    sx0, sx1, sy1 = P.MOTOR_CABLE_SLOT
    assert y0 <= ay0 and ay1 <= y1 and x0 <= ax <= x1 - w                   # the lids' gap for the apron is under it
    assert x0 + w <= sx0 and sx1 <= x1 - w and y0 + w <= -P.HALF and sy1 <= y1 - w   # ... and the cable slot inside its walls
    fr, rr = world["lid_fr"][0], world["lid_rr"][0]
    z = ZD - P.C_EDGE - 0.3                                                 # in the deck, under the edges' chamfers
    line = [(x, y0 + w / 2) for x in np.arange(ax + 0.5, x1, 2.0)] + [(x, y1 - w / 2) for x in np.arange(ax + 0.5, x1, 2.0)] \
        + [(x1 - w / 2, y) for y in np.arange(y0 + 0.5, y1, 2.0)]
    seam = [(x, y) for x, y in line if -P.SEAM_SHOWN - 0.01 <= y <= -P.HALF + 0.01]
    deck = [(x, y) for x, y in line if (x, y) not in seam]
    assert len(deck) >= 100 and len(seam) <= 1
    assert all(fr.is_inside(Vector(x, y, z)) or rr.is_inside(Vector(x, y, z)) for x, y in deck)
    for lid in (fr, rr):                                                    # flat: nothing of a lid stands over the deck
        assert lid.bounding_box().max.Z == pytest.approx(ZD, abs=1e-6)


# --- the grommet in the motor leads' slot (requirements 24, 63) -----------------------------
@pytest.fixture(scope="module")
def motor_leads(L):
    """The motor's four leads as the harness lays them (W1): the bundle from the lead arm,
    down through the deck and on to the driver's saddle."""
    import harness
    return max(harness.RUN["W1"].route(L)[0], key=lambda s: s.length)


def test_the_motor_leads_slot_has_square_edges_under_the_grommet(prints):
    """It takes the grommet's liner, which bears on its two sides and its closed end over
    the deck's whole thickness, and the grommet's kerb sits on the deck right up to it: its
    edges are not eased. R1 in the corners of its closed end; open at the lid's front edge.

    Requirements 24 (cables) and 63 (the harness is part of the model)."""
    x0, x1, y1 = P.MOTOR_CABLE_SLOT
    lid, e, r, h = prints["lid_rr"], 0.02, P.R_S, P.HALF
    for xa, xb in ((x0 - 1.0, x0 - e), (x1 + e, x1 + 1.0)):
        beside = box(xa, xb, -h + P.C_EDGE + 0.1, y1 - r, ZT + e, ZD - e)
        assert (lid & beside).volume == pytest.approx(beside.volume, rel=1e-6)
    behind = box(x0 + r, x1 - r, y1 + e, y1 + 1.0, ZT + e, ZD - e)
    assert (lid & behind).volume == pytest.approx(behind.volume, rel=1e-6)
    for x, s in ((x0, 1), (x1, -1)):
        assert lid.is_inside(Vector(x + s * 0.2, y1 - 0.2, ZD - 0.5)) and not lid.is_inside(Vector(x + s * 0.5, y1 - 0.5, ZD - 0.5))


def test_the_lead_grommet_is_a_kerb_on_the_deck_round_the_leads_with_a_liner_pressed_into_the_slot(prints, motor_leads):
    """Requirement 24's part under the turret. A kerb LEAD_KERB high sits on the deck round
    the motor's leads, 2 mm higher than the turret's skirt stands over the deck, and closed
    in front, behind and toward +X. Under it a liner of the hood's kind goes into the
    slot's closed end: inside the deck's thickness, a crush rib's height off the slot's two
    sides and its end, with four ribs drawn to the lid's faces (the print's fat is the
    crush) and no fastener. The bore is plumb on the slot's centre line and keeps
    CABLE_ROOM round the leads as the harness lays them. A slit toward the column, one lead
    and CABLE_ROOM wide, lets them in sideways: nothing is threaded through."""
    g, lid = prints[GROMMET], prints["lid_rr"]
    assert PL.KIND[GROMMET] == "printed" and PL.PRINT_UP[GROMMET] == (0, 0, -1) and PL.QTY[GROMMET] == 1
    assert not getattr(g, "fasteners", [])
    sx0, sx1, sy1 = P.MOTOR_CABLE_SLOT
    height, seat = P.LEAD_KERB
    deep, lead = P.FOOT_HOOD_RIM
    rib_w, _, rib_h = P.CLOSURE_RIB
    cx, cy, d = PL.lead_bore()
    slit = PL.lead_slit()
    x0, x1, y0, y1, z0, z1 = PL.lead_grommet_box()
    e, liner, foot = 0.02, PL.LINER, ZD - deep
    half = d / 2 + liner
    # the kerb: on the deck, 3 mm high, its seat 2 mm beyond the slot's edges
    assert (height, seat) == (3.0, 2.0) and height >= P.REVEAL + 2.0
    bb = g.bounding_box()
    assert (bb.min.X, bb.max.X, bb.min.Y, bb.max.Y, bb.min.Z, bb.max.Z) == pytest.approx((x0, x1, y0, y1, foot, z1), abs=1e-6)
    assert (z0, z1) == pytest.approx((ZD, ZD + height))
    assert (x0, x1, y1) == pytest.approx((sx0 - seat, sx1 + seat, sy1 + seat)) and y1 - y0 == pytest.approx(x1 - x0)
    for wall in (box(cx - d / 2, cx + d / 2, y0 + 0.7, cy - d / 2 - e, z0 + e, z1 - 0.7),      # in front of the leads
                 box(cx - d / 2, cx + d / 2, cy + d / 2 + e, y1 - 0.7, z0 + e, z1 - 0.7),      # behind them
                 box(cx + d / 2 + e, x1 - 0.7, cy - d / 2, cy + d / 2, z0 + e, z1 - 0.7)):     # toward +X
        assert (g & wall).volume == pytest.approx(wall.volume, rel=1e-6)
    seats = [box(sx1 + 0.1, x1 - 0.1, cy - d / 2, cy + d / 2, ZD - 0.5, ZD + 0.5),             # either side of the slot
             box(x0 + 0.1, sx0 - 0.1, cy + slit / 2 + 0.1, cy + d / 2, ZD - 0.5, ZD + 0.5),
             box(cx - d / 2, cx + d / 2, sy1 + 0.1, y1 - 0.1, ZD - 0.5, ZD + 0.5)]             # and behind its end
    for pad in seats:
        for part, half_pad in ((lid, box(-HP, HP, -HP, HP, ZD - 0.5, ZD - e)), (g, box(-HP, HP, -HP, HP, ZD + e, ZD + 0.5))):
            want = pad & half_pad
            assert (part & want).volume == pytest.approx(want.volume, rel=1e-6)
    # the liner: in the slot, inside the deck's thickness, a rib's height off its faces
    assert liner == pytest.approx(P.WALL_SHELL - P.REVEAL_DEPTH) and deep >= 2.5 and foot >= ZT + 0.2
    assert (sx1 - (cx + half), sy1 - (cy + half), (cx - half) - sx0) == pytest.approx((rib_h,) * 3) and rib_h == pytest.approx(0.2)
    rim = g & box(x0 - 1.0, x1 + 1.0, y0 - 1.0, y1 + 1.0, ZT - 5.0, ZD - e)        # what stands below the deck's top
    rb = rim.bounding_box()
    assert len(rim.solids()) == 1
    assert (rb.min.X, rb.max.X, rb.min.Y, rb.max.Y, rb.min.Z) == pytest.approx((sx0 + 0.01, sx1 - 0.01, cy - half, sy1 - 0.01, foot))
    for wall in (box(cx + d / 2 + e, cx + half - e, cy - 1.0, cy + 1.0, foot + lead + e, ZD),
                 box(cx - 1.0, cx + 1.0, cy + d / 2 + e, cy + half - e, foot + lead + e, ZD),
                 box(cx - 1.0, cx + 1.0, cy - half + e, cy - d / 2 - e, foot + lead + e, ZD)):
        assert (g & wall).volume == pytest.approx(wall.volume, rel=1e-6)
    assert not rim.is_inside(Vector(cx + half - 0.1, cy, foot + 0.1)) and rim.is_inside(Vector(cx + half - 0.45, cy, foot + 0.45))   # lead-in
    assert (g & lid).volume < 1e-6
    ribs = {"rear": (box(cx - 1.5, cx + 1.5, cy + half + e, sy1, foot, ZD - e), "X"),
            "+X": (box(cx + half + e, sx1, cy - 1.5, cy + 1.5, foot, ZD - e), "Y"),
            "-X, in front of the slit": (box(sx0, cx - half - e, cy - half + 0.1, cy - slit / 2, foot, ZD - e), "Y"),
            "-X, behind the slit": (box(sx0, cx - half - e, cy + slit / 2, cy + half, foot, ZD - e), "Y")}
    for name, (where, across) in ribs.items():                                # one rib on each, the closures' section
        rib = rim & where
        ribb = rib.bounding_box()
        assert len(rib.solids()) == 1 and rib.volume > 0.03 and getattr(ribb.size, across) <= rib_w, name
        assert ribb.min.Z == pytest.approx(foot + lead) and ribb.max.Z >= ZD - e - 1e-6, name      # up to the kerb's underside
    assert rim.distance_to(lid) == pytest.approx(0.01, abs=1e-3)              # drawn to the lid's faces
    # the bore and the slit
    assert (cx, cy) == pytest.approx(((sx0 + sx1) / 2, sy1 - rib_h - liner - d / 2))
    assert d == pytest.approx(sx1 - sx0 - 2 * (rib_h + liner)) and d >= P.MOTOR_BUNDLE[0] + 2 * P.CABLE_ROOM
    assert (g & cyl_z(foot - 1.0, z1 + 1.0, cx, cy, d - e)).volume < 1e-9
    assert (g & box(x0 - 1.0, cx, cy - slit / 2 + e, cy + slit / 2 - e, foot - 1.0, z1 + 1.0)).volume < 1e-9   # toward the column
    assert slit == pytest.approx(P.MOTOR_LEAD_D + P.CABLE_ROOM) and slit < P.MOTOR_BUNDLE[0] < d
    assert slit - P.MOTOR_LEAD_MOST >= 0.5 and d - 2.42 * P.MOTOR_LEAD_MOST >= P.CABLE_ROOM   # the thickest leads a NEMA 17 has
    # the leads: plumb on the bore's axis from the kerb's top down through the deck, CABLE_ROOM from the grommet
    assert motor_leads.d == pytest.approx(P.MOTOR_BUNDLE[0])
    through = [p for p in motor_leads.points(0.25) if foot - 2.0 <= p[2] <= z1 and math.hypot(p[0] - cx, p[1] - cy) < 10.0]
    assert len(through) >= 25 and max(math.hypot(p[0] - cx, p[1] - cy) for p in through) < 1e-6
    room = _room(motor_leads, g, lambda p: ZT - 10.0 < p[2] < z1 + 15.0 and abs(p[0] - cx) < 20.0)
    print("leads to grommet:", round(room, 2), "mm")
    assert room >= P.CABLE_ROOM


def test_the_grommet_stands_inside_the_turret_and_the_turret_slides_on_over_it(world):
    """Its kerb is higher than the skirt's foot, so it has to stand clear of everything of the
    turret that moves over the deck. The turret is open toward the column and slides on from
    +X: its front and rear walls run along themselves and its end wall stops short. The kerb
    stands between the two walls and far from the end wall's last place.

    Requirements 24 (cables) and 63 (the harness is part of the model)."""
    g, gb = world[GROMMET]
    turret, tb = world[TURRET]
    x0, x1, y0, y1, z0, _ = D.motor_cover_box()
    assert gb.max.Z >= z0 + 2.0                                              # in the skirt's height: 2 mm over its foot
    for dx in (0.0, 0.5, 2.0, 6.0, 15.0, 40.0, 80.0, tb.size.X + 5.0):
        moved = Pos(dx, 0, 0) * turret
        assert (moved & g).volume < 1e-9 and moved.distance_to(g) >= 10.0, dx


def test_the_grommet_goes_straight_down_after_the_right_rear_lid_and_comes_out_before_it(world):
    """Its fitting motion is a straight push down into the slot's closed end, the leads in
    its bore, with the turret off. Seated, its liner stands in the lid's slot: the lid cannot
    make its own last move until the grommet is pulled out.

    Requirements 22 (one way only) and 24 (cables)."""
    g = world[GROMMET][0]
    for dz in (20.0, 15.0, 10.0, 8.0, 6.0, 5.0, 4.0, 3.0, 2.5, 2.0, 1.5, 1.0, 0.5, 0.0):
        assert _overlaps(Pos(0.0, 0.0, dz) * g, world, skip=(GROMMET, TURRET), tol=0.01) == {}, dz
    lid = world["lid_rr"][0]
    poses = PL.lid_fitting(*PL.QUADS["rr"])[:-1]
    assert [i for i, loc in enumerate(poses) if _overlaps(loc * lid, {GROMMET: world[GROMMET]}, tol=0.01)]
    assert GROMMET in PL.SKELETON_BEFORE and GROMMET in FITTED_AFTER["rr"]


def test_with_the_grommet_in_the_motor_leads_do_not_show_under_the_turrets_skirt(motor_leads, world):
    """Requirement 24, under the turret. Looking square-on from the front and from each side,
    with the turret, the motor bracket, the column and the lids and trays round it in the
    way, no more of the leads shows than test_fit allows of any cable. Pull the grommet out
    and they show from the front and from +X, through the reveal under the skirt."""
    zone = box(P.HALF, HP, -HP, HP, ZD - 1.0, ZD + 12.0)                    # the leads where they pass the deck
    scene = {k: render.mesh(world[k][0], tol=0.1) for k in ("column", "slot_covers", TURRET, "motor_bracket", "lid_fl", "lid_fr",
                                                            "lid_rr", "tray_fr", "tray_rr", "end_closure_px", GROMMET)}
    leads = {"cable_w1": render.mesh(motor_leads.solid() & zone, tol=0.05)}
    bare = {k: v for k, v in scene.items() if k != GROMMET}

    def shows(meshes, view) -> float:
        return render.seen(meshes | leads, T.VIEWS[view]).get("cable_w1", (0.0,))[0]

    for view in T.VIEWS:
        assert shows(scene, view) <= T.SHOWS_MM2, view
    for view in ("front", "+X side"):
        assert shows(bare, view) > 2.0, view


# --- fit in the machine -----------------------------------------------------------------
def test_the_plinth_is_clear_of_every_other_part_of_the_machine(world, prints, skeleton):
    """Requirement 25 (clearances)."""
    mine = set(prints) | set(skeleton)
    assert {"column", "motor_bracket", "motor_cover", "slot_covers", "edge_board", "driver", "k1_relay"} <= set(world) - mine
    others = {k: v for k, v in world.items() if k not in mine}
    bad = {k: hit for k in mine if (hit := _overlaps(world[k][0], others))}
    assert bad == {}


@pytest.mark.parametrize("end", ["lo", "hi"])
def test_the_carriage_clears_the_plinth_at_both_hard_stops(L, prints, skeleton, end):
    """Requirement 25 (clearances)."""
    assert A.clashes(A.moving_parts(getattr(L, f"hard_{end}")), prints | skeleton) == []


UNDER_BRACKET_SPARE = 2.0     # mm: how much higher a right-hand lid could be carried in and still pass under the motor bracket


def test_the_right_hand_lids_pass_under_the_motor_bracket_with_room_to_spare(world):
    """The bracket's body stands 30 mm over the deck, but its foot beside the column comes
    lower (to z 60): the sweep above shows the lids clear it; this shows they would still
    clear it carried UNDER_BRACKET_SPARE higher, and says how much there really is.

    Requirement 25 (clearances)."""
    bracket = {"motor_bracket": world["motor_bracket"]}
    body = world["motor_bracket"][0] & box(P.HALF + 8.0, 200.0, -200.0, 200.0, 0.0, 200.0)     # outboard of its foot
    assert body.bounding_box().min.Z - P.DECK_Z >= 25.0
    for q in ("fr", "rr"):
        lid = world[f"lid_{q}"][0]
        poses = PL.lid_fitting(*PL.QUADS[q])

        def clear(lift: float) -> bool:
            return not any(_overlaps(Pos(0, 0, lift) * loc * lid, bracket) for loc in poses)

        assert clear(UNDER_BRACKET_SPARE), q
        print(f"lid_{q} passes under the motor bracket with", next((s for s in (3.0, 2.0, 1.0) if clear(s)), UNDER_BRACKET_SPARE),
              "mm or more to spare")


def test_the_lower_jaw_stays_150_above_the_drip_rim(L):
    """Requirement 25 (clearances)."""
    jaw = A.moving_parts(L.hard_lo)["lower_jaw"].bounding_box().min.Z
    assert jaw - P.DECK_Z >= 150.0


def _tool_blockers(f, everything):
    """test_fit's straight-key check, with exact before-names (k == b or k ends with '_' + b),
    so a screw's own part is never dropped from what stands in the key's way."""
    names = {k for k in everything if not any(k == b or k.endswith("_" + b) for b in f.before)}
    tool = T._tool(f)
    return [k for k in names if (tool & everything[k]).volume > 0.5]


def test_the_frame_skeleton_and_top_ballast_screws_can_be_reached_in_assembly_order(L, statics):
    """Requirement 20 (reach, in the order it is built)."""
    mine = PL.assembly_parts(L)
    fs = [f for f in _fasteners(mine) if not f.bench and f.entry is not None]
    assert len(fs) >= 12 + 8 + 2
    blocked = []
    for f in fs:
        results = [_tool_blockers(f, statics | A.moving_parts(cz)) for cz in (L.soft_lo, L.soft_hi)]
        if all(results):
            blocked.append((f.size, f.head, min(results, key=len)))
    assert blocked == []


def test_the_lid_screws_are_reached_from_outside_with_everything_fitted(L, statics):
    """Requirements 20 (reach, in the order it is built) and 23 (service)."""
    fs = [f for k in PL.QUADS for f in statics[f"lid_{k}"].fasteners]
    assert len(fs) == 6
    for f in fs:
        assert _tool_blockers(f, statics | A.moving_parts(L.soft_hi)) == [], f


# --- ballast --------------------------------------------------------------------------------
def test_the_ballast_is_two_cuts_of_one_blackened_flat_bolted_to_the_x_beam(prints, skeleton):
    """Requirement 13 (tipping)."""
    lx, ly, t = P.BALLAST
    a, b = skeleton["ballast"], skeleton["ballast_top"]
    ab, bb = a.bounding_box(), b.bounding_box()
    assert (ab.size.Y, ab.size.Z) == pytest.approx((ly, t)) and (bb.size.Y, bb.size.Z) == pytest.approx((ly, t))
    assert ly <= P.EXT and 2 * P.SEAM - ly >= 1.0 - 1e-9          # lies between the trays' seam faces
    assert ab.max.Z == pytest.approx(-P.EXT) and ab.min.Z - P.BENCH_Z == pytest.approx(3.125)   # under the beam, off the bench
    assert bb.min.Z == pytest.approx(0.0, abs=1e-6)                # on the beam's top
    for box_ in (ab, bb):                                          # inside the plinth: 10 mm from its side faces
        assert box_.min.X >= -HP + 10.0 - 1e-9 and box_.max.X <= HP - 10.0 + 1e-9
    assert bb.max.X <= -P.HALF - P.BRACKET_LEG - 4.0               # short of the -X corner bracket
    assert ZT - bb.max.Z >= 25.0                                   # the -X leads cross over it under the lid
    for part, n, bench in ((a, 2, True), (b, 2, False)):
        fs = part.fasteners
        assert len(fs) == n
        for f in fs:
            assert (f.size, f.length, f.countersunk, f.bench) == ("M5", 25.0, True, bench) and f.entry is not None
            assert f.length == HW.tnut_length(t)
    assert set(PL.LIDS) <= set(b.fasteners[0].before)
    assert VP.ballast_kg() == pytest.approx((a.volume + b.volume) * VP.STEEL, rel=0.01)
    assert (ly, t) == pytest.approx((1.5 * 25.4, 0.625 * 25.4))     # 5/8 x 1-1/2 in: the flat on sale in the US
    assert VP.ballast_kg() == pytest.approx(2.04, abs=0.01)
    # blackened, and the brackets painted black: drawn dark, weighed as the metal they are
    assert {PL.KIND[k] for k in BALLAST} == {"dark"} and {PL.KIND[f"bracket_{p}"] for p in VP.BRACKETS} == {"dark"}
    assert [VP.DENSITY[k] for k in BALLAST] == pytest.approx([7.85, 7.85])
    assert [VP.DENSITY[f"bracket_{p}"] for p in VP.BRACKETS] == pytest.approx([2.70] * 4)


SIDES = ("+x", "-x", "front", "rear")


def test_from_every_side_the_skeleton_is_hidden_and_only_the_blackened_flat_shows_under_the_bottom_line(scene, prints,
                                                                                                         skeleton):
    """Requirement 50, as a silhouette: looking square on at each side of the plinth, from
    the bench to the deck, no sight line ends on the cross, a corner bracket or the top
    ballast. The plinth has one bottom line (the trays' and the closures' at z -44): above
    it nothing of the long flat shows either; under it, between the feet, the flat's ends
    and sides do, 10 mm and more behind the faces, and they are black. (Screws are drawn so
    that a hole does not read as a view of the cross; what shows of them is the fastener
    tests' business.)"""
    flat = skeleton["ballast"].bounding_box()
    assert flat.min.Z == pytest.approx(PL.ZB - 11.875)     # it hangs 11.9 mm under the bottom line
    assert -END + 4.0 <= flat.min.X and flat.max.X <= END - 4.0      # its ends behind the +-X closures' feet
    for name in ("tray_fl", "tray_fr", "tray_rl", "tray_rr") + PL.CLOSURES:
        assert prints[name].bounding_box().min.Z == pytest.approx(PL.ZB), name
    step, e = 0.1, 0.033                                   # no sample lies on a face seen edge-on
    above, below = set(), set()
    for view in SIDES:
        meshes = _in_view(scene, view)
        for z in np.arange(P.BENCH_Z + 0.5, ZD, 1.0):
            names, owner, top = _scan(meshes, "u", float(z) + e, -HP - 2.0 + e, HP + 2.0, step)
            seen = {names[i] for i in np.unique(owner[np.isfinite(top)])}
            (above if z > PL.ZB else below).update((view, k) for k in seen)
    hidden = set(skeleton) - {f"foot_pad_{q}" for q in PL.QUADS}
    assert sorted((v, k) for v, k in above if k in hidden) == []
    assert {k for _, k in above} >= {"tray_fl", "end_closure_px", "end_closure_nx", "end_closure_py", "end_closure_ny"}
    under = {k for _, k in below if not k.startswith("hw_")}
    assert "ballast" in under and under <= {"ballast"} | {f"foot_pad_{q}" for q in PL.QUADS} | set(PL.FEET)
    assert {render.kind(k) for k in under} <= {"dark", "rubber", "printed"}       # the feet are charcoal


# --- tipping (requirement 13) -----------------------------------------------------------------
DENSITY = {"printed": 1.27, "accent": 1.27, "grip": 1.27, "yellow": 1.27, "alu": 2.7, "cell": 2.7, "steel": 7.85,
           "brass": 8.5, "rubber": 1.2, "pcb": 1.9, "dark": 1.2, "red": 1.2, "blue": 1.2, "esd": 1.2, "zinc": 7.0,
           "bolt": 7.85}
PRINT_KINDS = ("printed", "accent")                             # yellow is the bought E-stop legend, not a print
THIN_WALLED = ("tray_", "lid_", "drip_tray", "end_closure")     # walls <= 4 mm: all perimeter, ~90 % of the solid
PRINT_FILL_THIN, PRINT_FILL = 0.9, 0.6                          # ... against 4 walls + 40 % infill for chunky parts
TIP_MIN_N, TIP_MIN_DEG, MASS_MAX_KG = 15.5, 30.0, 9.5


def _fill(name: str) -> float:
    return PRINT_FILL_THIN if name.startswith(THIN_WALLED) else PRINT_FILL


def mass_table(parts) -> dict[str, tuple[float, tuple[float, float, float]]]:
    """name -> (kg, centre of mass). Bought parts in VP.MASS_KG weigh that (at their box's
    centre); every other part weighs its solid, the extrusions included (2.70 g/cm3 on the
    measured section is params.EXT_KG_PER_M); prints weigh their solid times a fill factor;
    metal drawn black (VP.DENSITY) weighs what it is made of."""
    out = {}
    for k, p in parts.items():
        if k in VP.MASS_KG:
            c = p.bounding_box().center()
            out[k] = (VP.MASS_KG[k], (c.X, c.Y, c.Z))
            continue
        kind = render.kind(k)
        rho = VP.DENSITY[k] if k in VP.DENSITY else DENSITY.get(kind, 1.2) * (_fill(k) if kind in PRINT_KINDS else 1.0)
        try:
            c = p.center()
            out[k] = (abs(p.volume) * rho * 1e-6, (c.X, c.Y, c.Z))
        except Exception:      # noqa: BLE001
            out[k] = (0.0, (0.0, 0.0, 0.0))
    return out


@pytest.fixture(scope="module")
def masses(L, statics):
    return mass_table(statics | A.moving_parts(L.soft_hi))


def test_the_extrusions_weigh_what_the_measured_section_weighs(masses, statics):
    """Requirement 13 (tipping)."""
    assert not hasattr(VP, "EXTRUSION_KG_PER_M")                    # no override beside params.EXT_KG_PER_M
    assert P.EXT_KG_PER_M == pytest.approx(1.38)
    for name in VP.EXTRUSIONS:
        s = statics[name].bounding_box().size
        assert masses[name][0] / (max(s.X, s.Y, s.Z) / 1000.0) == pytest.approx(P.EXT_KG_PER_M, rel=0.01), name


def test_thin_walled_prints_are_weighed_nearly_solid(masses, statics):
    """Requirement 13 (tipping)."""
    assert (PRINT_FILL_THIN, PRINT_FILL) == (0.9, 0.6)
    assert masses["tray_fl"][0] == pytest.approx(statics["tray_fl"].volume * 1.27e-6 * 0.9, rel=1e-6)
    assert masses["end_closure_px"][0] == pytest.approx(statics["end_closure_px"].volume * 1.27e-6 * 0.9, rel=1e-6)
    assert masses["motor_bracket"][0] == pytest.approx(statics["motor_bracket"].volume * 1.27e-6 * 0.6, rel=1e-6)


def test_with_the_ballast_it_takes_15_5_n_at_the_upper_knob_to_tip_the_machine_any_way(masses):
    """Requirement 13 (tipping)."""
    r = VP.tip_report(masses)
    print("tip, with the ballast:", r["with"])
    print("tip, without it:      ", r["without"])
    assert min(r["with"]["forces"].values()) >= TIP_MIN_N, r["with"]
    assert r["with"]["angle"] >= TIP_MIN_DEG
    # the ballast is not optional (requirement 13): without it the machine misses on both counts
    assert min(r["without"]["forces"].values()) < TIP_MIN_N and r["without"]["angle"] < TIP_MIN_DEG


def test_an_en_40_x_16_flat_in_place_of_the_inch_one_also_fits_and_meets_the_tip_force(masses):
    """The buy row takes an EN 40 x 16 flat too: 5.8 % heavier, as wide as the beam, 0.1 mm
    nearer the bench, and the same countersunk M5 x 25.

    Requirements 13 (tipping) and 71 (bought from McMaster-Carr or Digi-Key)."""
    ly, t = 40.0, 16.0
    assert ly <= P.EXT and 2 * P.SEAM - ly >= 1.0 - 1e-9                        # between the trays' seam faces
    assert -P.EXT - t - P.BENCH_Z >= 3.0 - 1e-9                                  # off the bench
    assert HW.tnut_length(t) == HW.tnut_length(P.BALLAST[2]) == 25.0
    r = VP.tip_report(masses, steel=ly * t / (P.BALLAST[1] * P.BALLAST[2]))
    print("tip, EN 40 x 16 flat:", r["with"])
    assert min(r["with"]["forces"].values()) >= TIP_MIN_N, r["with"]


def test_the_tip_force_holds_over_the_weight_range_the_photo_allows(masses):
    """The photo was not square-on; squared up, its pixel count puts the section between 500
    and 530 mm2 (1.35..1.43 kg/m) round the modelled 509. A lighter frame tips sooner.

    Requirements 13 (tipping) and 35 (bought parts)."""
    area = V.section_area()
    assert 500.0 <= area <= 530.0
    light = VP.tip_report(masses, alu=500.0 / area)["with"]
    print("tip, 500 mm2 section:", light["forces"])
    assert min(light["forces"].values()) >= TIP_MIN_N + 0.2
    # for the README: the lightest catalogue 4040 (1.25 kg/m) would use the margin up. Weigh a cut length.
    print("tip, 1.25 kg/m:      ", VP.tip_report(masses, alu=1.25 / P.EXT_KG_PER_M)["with"]["forces"])


def test_the_machine_with_its_ballast_and_hardware_weighs_no_more_than_9_5_kg(masses):
    """Requirement 16: 9.5 kg without the brick. The modelled solids (the 2.2 kg ballast that
    requirement 13 needs among them) and 0.7 kg for what no solid stands for: screws, nuts,
    T-nuts, the belt, cables and connectors."""
    r = VP.tip_report(masses)["with"]
    print(f"modelled {r['mass']} kg + {VP.UNMODELLED_KG} kg unmodelled hardware = {r['total']} kg")
    assert MASS_MAX_KG == pytest.approx(9.5)
    assert r["total"] <= MASS_MAX_KG
    assert VP.UNMODELLED_KG == pytest.approx(0.7)


# --- feet (requirement 15) ----------------------------------------------------------------------
def test_each_foot_is_a_printed_puck_with_a_bought_pad_on_a_countersunk_m5_into_a_trapped_nut(prints, skeleton, world):
    """Requirement 15. A 25 mm PETG puck under each tray, a 3M Bumpon SJ5744 bonded under it:
    together 15 mm, the height the footprint and the bench clearance are drawn to. One ISO 10642
    M5 x 25 goes up through the puck and the floor boss into the nut in its pocket, its head
    flush in the pad face, where the pad covers it."""
    d, h = P.FOOT_PAD
    puck = PL.ZB - PL.PAD_FACE
    assert P.FOOT_H == pytest.approx(15.0) and puck + h == pytest.approx(P.FOOT_H) and puck == pytest.approx(10.9)
    assert P.FOOT_PAD_RANGE_H[0] <= h <= P.FOOT_PAD_RANGE_H[1]
    cd = P.CSK_D["M5"] + 0.2
    assert d >= cd + 6.0 and P.FOOT_D >= d                                   # the pad covers the head, the puck the pad
    top = PL.ZF + P.FOOT_BOSS[1]
    for q, (qx, qy) in PL.QUADS.items():
        x, y = qx * P.FOOT_XY, qy * P.FOOT_XY
        pad, foot = skeleton[f"foot_pad_{q}"], prints[f"foot_{q}"]
        assert pad.volume == pytest.approx(math.pi * d * d / 4 * h, rel=1e-3)
        pb, fb = pad.bounding_box(), foot.bounding_box()
        assert (pb.min.Z, pb.max.Z) == pytest.approx((P.BENCH_Z, PL.PAD_FACE))
        assert (fb.min.Z, fb.max.Z) == pytest.approx((PL.PAD_FACE, PL.ZB))
        assert (fb.center().X, fb.center().Y, pb.center().X, pb.center().Y) == pytest.approx((x, y, x, y))
        assert fb.size.X == pytest.approx(P.FOOT_D)
        # the countersink: open at the pad face as wide as the head, and no wider than the pad
        assert _vol(foot, x - 4.5, x + 4.5, y - 0.5, y + 0.5, PL.PAD_FACE, PL.PAD_FACE + 0.5) < 1e-9
        assert _vol(foot, x + cd / 2 + 0.1, x + cd / 2 + 1.0, y - 0.2, y + 0.2, PL.PAD_FACE + 0.7, PL.PAD_FACE + 1.0) > 0.0
        assert [f for f in prints[f"tray_{q}"].fasteners if f.bench and f.entry is None] == []
        assert len(foot.fasteners) == 1
        f = foot.fasteners[0]
        assert (f.size, f.length, f.countersunk, f.bench, f.entry) == ("M5", P.FOOT_SCREW_L, True, True, None)
        assert HW.record_id(f) == "m5x25_csk" and f.length in HW.STOCK_LEN
        assert f.head == pytest.approx((x, y, PL.PAD_FACE)) and f.dir == (0, 0, 1)
        nut_bottom = PL.PAD_FACE + f.nut_at
        tip = PL.PAD_FACE + f.length
        assert nut_bottom - PL.ZB >= P.FLOOR_T + 1.0 - 1e-9                       # the nut bears on 5 mm of floor
        assert tip - (nut_bottom + P.NUT_H["M5"]) >= 1.0                         # the thread runs through the nut
        assert tip - top == pytest.approx(4.1)                                    # and stands 4.1 over the boss
        assert (HW.nut(f) & prints[f"tray_{q}"]).volume < 0.05
        sc = HW.screw(f)
        assert [k for k, (p, _) in world.items() if (sc & p).volume > 0.05] == [], q   # nothing in the bay over it
    # the ballast stays off the bench on the thinnest pad the buy row takes
    low = PL.ZB - puck - P.FOOT_PAD_RANGE_H[0]
    assert skeleton["ballast"].bounding_box().min.Z - low >= 2.5


def test_the_pads_stiffness_meets_the_sway_estimates_800_n_per_mm_even_at_the_buy_rows_softest_corner():
    """Requirement 15. Gent's estimate for a bonded 19.05 pad: 1419 N/mm at 70 Shore A and 4.1
    thick; 862 at the softest, thickest pad the buy row accepts (65 A, 4.6). The dial-indicator
    check after assembly is the acceptance.

    Requirements 15 (sway) and 35 (bought parts)."""
    assert VP.foot_stiffness() == pytest.approx(1419.0, abs=1.0)
    corner = VP.foot_stiffness(65.0, P.FOOT_PAD_RANGE_H[1])
    assert corner == pytest.approx(862.0, abs=1.0) and corner >= 800.0


def test_the_cut_bracket_carries_the_column_with_a_whole_brackets_section(monkeypatch):
    """The foot joint counts each bracket by what its upright leg has between the base leg and
    its screw, and by how much of the screw's flange sits on the leg: both sliced from the
    solid. Cut at 26 mm the rear one has an uncut bracket's 166 mm2 (the leg's width less its
    hole, by its thickness) and the whole flange on it, so it counts whole. Cut 2 mm lower the
    flange hangs over the cut and it counts for less; cut through the hole, for a quarter.

    Requirements 14 (base) and 15 (sway)."""
    w, t, d = P.BRACKET_W, P.BRACKET_T, P.BRACKET_HOLE_D
    full = VP.upright_section(P.BRACKET_LEG)
    cut = VP.upright_section(P.REAR_BRACKET[2])
    assert full == pytest.approx(((w - d) * t, 1.0), rel=1e-4) and cut == pytest.approx(full, rel=1e-6)
    assert VP.upright(VP.REAR) == P.REAR_BRACKET[2] and all(VP.upright(p) == P.BRACKET_LEG for p in VP.BRACKETS if p != VP.REAR)
    assert {p: VP.bracket_share(p) for p in VP.BRACKETS} == pytest.approx({p: 1.0 for p in VP.BRACKETS})
    over = P.REAR_BRACKET[2] - (P.BRACKET_HOLE + d / 2)
    assert over == pytest.approx(1.85)                                           # what the cut leaves over the hole
    monkeypatch.setattr(P, "REAR_BRACKET", (w, P.BRACKET_LEG, 24.0, t))
    lower = VP.bracket_share(VP.REAR)
    assert 0.7 < lower < 0.85 and VP.foot_joint()["-Y"] == pytest.approx(0.5 + lower)
    monkeypatch.setattr(P, "REAR_BRACKET", (w, P.BRACKET_LEG, P.BRACKET_HOLE, t))
    assert VP.bracket_share(VP.REAR) == pytest.approx(0.25, abs=0.01)


def test_the_feet_the_column_and_its_foot_joint_keep_the_sway_estimate_inside_requirement_15(masses, monkeypatch):
    """The joint is loadtrain's JOINT_K, one bracket's corner, with its range, times
    vitamins_plinth.foot_joint's multiple: with a 40-4302 on each of the column's four faces
    it is the same tipping toward every side, the bracket on the face that lifts and a quarter
    each of the two on the side faces. At the nominal joint and over its whole range the
    estimate (vitamins_plinth.sway_report) meets 0.25 mm and 20 Hz, the soft end included.
    Without the rear bracket the column tipping forward has half a corner, and the soft end
    misses: the fourth bracket is needed, and it is the cut one because an uncut leg stands
    in the cables' way.

    Requirement 15 (sway)."""
    share = VP.foot_joint()
    assert share == pytest.approx({"+X": 1.5, "-X": 1.5, "+Y": 1.5, "-Y": 1.5})
    assert (VP.SWAY_FORCE, VP.SWAY_MAX) == (5.0, 0.25)
    k = min(share.values()) * LT.JOINT_K
    rigid = VP.sway_report(masses, k_joint=None)
    r = VP.sway_report(masses, k_joint=k)
    soft, stiff = (VP.sway_report(masses, k_joint=min(share.values()) * j) for j in LT.JOINT_K_RANGE)
    corner = VP.sway_report(masses, k_foot=VP.foot_stiffness(65.0, P.FOOT_PAD_RANGE_H[1]), k_joint=k)   # the softest pad
    need = VP.joint_needed(masses)
    print("the foot joint as a multiple of JOINT_K, tipping toward each side:", share)
    print("sway and first mode, rigid joints:      ", rigid)
    print(f"with the foot joint at {k / 1e6:.1f} kN.m/rad:        ", r)
    print(f"over its range: sway {soft['sway']}..{stiff['sway']} mm, first mode {soft['f']}..{stiff['f']} Hz")
    print(f"the joint must measure at least {need / 1e6:.0f} kN.m/rad for 0.25 mm")
    print("with the softest pad the buy row takes:  ", corner)
    assert VP.foot_stiffness() >= 800.0                                          # N/mm each
    assert rigid["sway_feet"] <= 0.05 and rigid["sway"] <= 0.20                  # of 0.25: the rest is for the joints
    assert LT.JOINT_K_RANGE[0] < LT.JOINT_K < LT.JOINT_K_RANGE[1]
    zk = masses["upper_knob"][1][2]
    assert r["sway_joint"] == pytest.approx(5.0 * zk * zk / k, abs=1e-3)
    assert r["sway"] <= 0.25 and soft["sway"] <= 0.25 and stiff["sway"] <= 0.25 and corner["sway"] <= 0.25
    assert r["f"] >= 20.0 and soft["f"] >= 20.0 and rigid["f"] >= 22.0
    assert need <= 0.9 * min(share.values()) * LT.JOINT_K_RANGE[0]                # a margin even at the soft end
    monkeypatch.setattr(VP, "_POSE", {p: d for p, d in VP._POSE.items() if p != VP.REAR})
    bare = VP.foot_joint()
    assert min(bare, key=bare.get) == "-Y" and bare["-Y"] == pytest.approx(0.5)
    assert bare["-Y"] * LT.JOINT_K_RANGE[0] < need
    # a 70 Shore A bumper 25 x 15 with a dia 12 recess, the kind this design began with: Gent's modulus, the annulus
    s = 25.0 / (4 * 15.0)
    soft_foot = VP.shore_a_modulus(70.0) * (1 + 2 * s * s) * math.pi * (25.0 ** 2 - 12.0 ** 2) / 4 / 15.0
    old = VP.sway_report(masses, k_foot=soft_foot, k_joint=None)
    print("with 70 A recessed bumpers, rigid:      ", old)
    assert old["sway"] > 0.25 and old["f"] < 20.0


def test_one_weight_for_the_guide_block():
    """The tip estimate and loadtrain's carriage weight use the HIWIN figure for the MGN12H block.

    Requirements 13 (tipping) and 46 (holds position)."""
    assert VP.MASS_KG["mgn_carriage"] == pytest.approx(0.054)
    assert LT.MGN_BLOCK_G == pytest.approx(VP.MASS_KG["mgn_carriage"] * 1000.0)
