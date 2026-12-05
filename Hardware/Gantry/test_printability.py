"""Requirement 17: every printed part prints as it lies on the bed, without supports, and no
feature of it is too small to answer for.

tools/printcheck.py slices each part in its print orientation and classes every face.
tools/printrules.py lists what in that needs a reason (a layer that hangs, a face that is
narrow, a wall under two lines, a floor under four layers) and holds the named rules that may
give one. Here every printed part is run through both: anything no rule names fails, with no
size below which a feature is let through, in the check or in a rule.

Each rule is then shown on a shape made for it: one case it accepts, and a near case it does
not.

A big part's check takes minutes. Its result depends only on its shape on the bed and on the
checker, so printrules.checked keeps it under a hash of those (.printcheck/): a part is sliced
again only when one of them changes.
"""

import math
import re
import sys
from pathlib import Path

import pytest
from build123d import Align, Cone, Cylinder, Plane, Polygon, Pos, Rot, Shape, extrude

import assembly as A
import hardware as HW
import params as P
import parts
from geom import box, cyl_x, cyl_y, cyl_z
from parts import grip, top

sys.path.insert(0, str(Path(__file__).resolve().parent / "tools"))
import printcheck as PC  # noqa: E402
import printrules as PR  # noqa: E402


@pytest.fixture(scope="module")
def printed():
    return A.printed_parts()


def test_every_printed_part_is_checked(printed):
    """Requirement 17 (no supports)."""
    assert sorted(printed) == sorted(parts.PRINT_UP)


@pytest.mark.parametrize("name", sorted(parts.PRINT_UP))
def test_the_part_prints_and_every_small_feature_of_it_has_a_named_rule(name, printed):
    """No layer that hangs, no island, no ceiling without a bridge, no face of an unknown kind,
    and no narrow face, thin wall or thin floor but those a named rule accepts.

    Requirement 17 (no supports)."""
    out = PR.checked(name, printed[name], PR.screws_of(printed))
    stands, _ = PR.judge(name, out)
    assert [PR.describe(f) for f in stands] == []


def test_the_check_tells_the_calibration_shapes_apart():
    """A 20 mm bridge passes and a 30 mm one fails; a 20 mm round hole fails and its teardrop
    passes; a 3 mm round hole passes and a 3.4 mm one fails; an island, a 10 mm shelf and a
    counterbore that opens downward fail; a 45 degree chamfer passes; a 0.6 mm wall is thin.

    Requirement 17 (no supports)."""
    assert sorted(n for n, r in PC.selftest().items() if not r["ok"]) == []


def test_no_overhang_is_let_through_for_being_small():
    """A ledge half a line out and one layer high is a finding like any other: the check has
    no size under which a step past 45 degrees is only noted.

    Requirement 17 (no supports)."""
    ledge = box(*BLOCK, 0.0, 20.0) + box(20.0, 20.5, 5.0, 15.0, 10.0, 10.2)
    out = PR.check_shape(ledge)
    hangs = [f for f in PR.findings(out) if f["kind"] == "layer"]
    assert hangs and all(f["severity"] in ("warn", "fail") for f in out["layer_features"])
    assert [f for f in PR.judge("case", out)[0] if f["kind"] == "layer"] == hangs


def test_the_house_hole_is_the_checks_hole():
    """Requirements 17 (no supports) and 57 (one way to do each thing)."""
    assert PC.HOLE_ROUND_OK == 3.0


# --- each rule, on a shape made for it -----------------------------------------------------
BLOCK = (0.0, 20.0, 0.0, 20.0)


def _prism_z(pts, z0, z1):
    return extrude(Plane.XY.offset(z0) * Polygon(*pts, align=None), amount=z1 - z0, dir=(0, 0, 1))


def _jog(lift):
    """A plate whose outline steps out 0.3 mm, chamfered round its bed face: the chamfer has a
    short piece on the step. `lift` stands the plate on a smaller foot, so the same chamfer is
    no longer on the bed."""
    plate = top.bed_chamfer(_prism_z([(0.0, 0.0), (20.0, 0.0), (20.0, 10.0), (20.3, 10.0), (20.3, 20.0), (0.0, 20.0)], 0.0, 5.0),
                            (0, 0, 1))
    return plate if not lift else Pos(0, 0, lift) * plate + box(2.0, 18.0, 2.0, 18.0, 0.0, lift)


def _stroke(deep, high):
    """A block with one horizontal stroke cut into its -X face."""
    return box(*BLOCK, 0.0, 20.0) - box(-1.0, deep, 5.0, 15.0, 10.0 - high / 2, 10.0 + high / 2)


def _seat(skin, screw):
    """A block with an M3 counterbore that opens downward, `skin` left across the hole above it."""
    part = box(*BLOCK, 0.0, 10.0) - cyl_z(-1.0, 4.0, 10.0, 10.0, 9.0) - cyl_z(4.0 + skin, 11.0, 10.0, 10.0, P.CLR["M3"])
    return part, ([HW.Fastener("M3", (10.0, 10.0, 4.0), (0, 0, 1), 8.0)] if screw else [])


def _ridge(flap):
    """A block with a 45 degree ridge along its +X side; or with a flap two layers thick that
    stands no further out than the ridge's own thin edge is wide."""
    if flap:
        return box(*BLOCK, 0.0, 20.0) + box(20.0, 20.7, 0.0, 20.0, 10.0, 10.4)
    sec = Polygon((20.0, 9.0), (20.0, 11.0), (21.0, 10.0), align=None)
    return box(*BLOCK, 0.0, 20.0) + extrude(Plane.XZ * sec, amount=20.0, dir=(0, 1, 0))


def _teeth(row):
    """A jaw face with its row of teeth, or with one tooth alone."""
    body = box(-10.0, 0.0, -15.0, 15.0, 0.0, P.JAW_H)
    if row:
        return body + grip._teeth(0.0, +1, 10.0)
    one = Polygon((-0.3, 5.0), (0.0, 5.0), (P.SERRATION_H, 5.0 + P.SERRATION_PITCH / 2), (0.0, 5.0 + P.SERRATION_PITCH),
                  (-0.3, 5.0 + P.SERRATION_PITCH), align=None)
    return body + extrude(Plane.XZ.offset(-10.0) * one, amount=20.0, dir=(0, -1, 0))


def _rib(high, wide=P.CLOSURE_RIB[0]):
    """A block with a rib `wide` at its foot (the crush rib's width) up its +X wall, `high` out."""
    return box(*BLOCK, 0.0, 10.0) + _prism_z([(19.9, 10.0 - wide / 2), (19.9, 10.0 + wide / 2), (20.0 + high, 10.0)], 2.0, 7.0)


def _not_a_rib(what):
    """Something as far out as a crush rib up a block's +X wall that is no crush rib: an upright
    fin with a square end; a ridge as high as the rib and half as wide; or the rib's own
    section cut into the wall, a groove."""
    rw, _, rh = P.CLOSURE_RIB
    block = box(*BLOCK, 0.0, 10.0)
    if what == "fin":
        return block + box(20.0, 20.0 + rh, 10.0 - 0.3, 10.0 + 0.3, 2.0, 7.0)
    if what == "spike":
        return _rib(rh, rw / 2)
    return block - _prism_z([(20.1, 10.0 - rw / 2), (20.1, 10.0 + rw / 2), (20.0 - rh, 10.0)], 2.0, 7.0)


def _rib_off_raster(fin):
    """A rib like _rib's, 0.19 out, on a wall whose face and the rib's crest fall where the
    raster puts a column of pixels outside the face, as on a closure's peg; or an upright fin as
    far out and as wide at the face."""
    rw, x, y = P.CLOSURE_RIB[0], 20.09, 10.04
    body = box(0.0, x, 0.0, 20.0, 0.0, 10.0)
    if fin:
        return body + box(x - 0.1, x + 0.19, y - 0.13, y + 0.13, 2.0, 7.0)
    return body + _prism_z([(x - 0.1, y - rw / 2), (x - 0.1, y + rw / 2), (x + 0.19, y)], 2.0, 7.0)


def _crest(fin):
    """A 0.9 mm wall with a 0.3 lead-in on its top edge; or a 0.6 mm fin with the same top."""
    t = 0.6 if fin else 0.9
    sec = Polygon((10.0, 5.0), (10.0 + t, 5.0), (10.0 + t, 9.7), (10.0 + t - 0.3, 10.0), (10.0, 10.0), align=None)
    return box(*BLOCK, 0.0, 5.0) + extrude(Plane.XZ * sec, amount=20.0, dir=(0, 1, 0))


def _fin_by_chamfer():
    """A block with a 1 mm chamfer along its top edge and, at that chamfer's top, a fin one line
    wide and three layers tall: thin for as few layers as a slope's end, with a slope beside its
    foot, and upright on both sides."""
    cut = extrude(Plane.XZ * Polygon((19.0, 20.0), (20.0, 20.0), (20.0, 19.0), align=None), amount=20.0, dir=(0, 1, 0))
    return box(*BLOCK, 0.0, 20.0) - cut + box(18.6, 19.0, 5.0, 15.0, 20.0, 20.6)


def _span(vee, edge=10.0):
    """Two posts with a deck between them, and under the deck across the gap: the down-pointing
    edge of a 45 degree vee at height `edge`, whose first line bridges the gap; or a bar 0.6
    wide with upright sides, bridging it just the same."""
    posts = box(0.0, 5.0, 0.0, 20.0, 0.0, 14.0) + box(15.0, 20.0, 0.0, 20.0, 0.0, 14.0) + box(0.0, 20.0, 6.0, 14.0, 12.0, 14.0)
    if not vee:
        return posts + box(4.0, 16.0, 9.7, 10.3, 10.0, 12.0)
    sec = Polygon((10.0, edge), (22.0 - edge, 12.0), (edge - 2.0, 12.0), align=None)          # (y, z)
    return posts + extrude(Plane.YZ.offset(4.0) * sec, amount=12.0, dir=(1, 0, 0))


def _lean(degrees, turn):
    """A block with a face that leans out `degrees` from upright as it rises, turned `turn`
    about the vertical so that the face runs across the raster at that angle."""
    out = 10.0 * math.tan(math.radians(degrees))
    wedge = extrude(Plane.XZ * Polygon((20.0, 10.0), (20.0, 20.0), (20.0 + out, 20.0), align=None), amount=20.0, dir=(0, 1, 0))
    return Rot(0, 0, turn) * (box(*BLOCK, 0.0, 20.0) + wedge)


def _round_under(degrees, radius, turn=0.0):
    """A block with a round along its +X side whose underside leans out from upright to
    `degrees` and there stops against the wall, turned `turn` about the vertical."""
    lean = math.radians(degrees)
    cx, cz, out = 20.0 - radius * math.cos(lean), 15.0, radius * (1.0 - math.cos(lean))
    under = cyl_y(0.0, 20.0, cx, cz, 2 * radius) & box(20.0, 20.0 + out, 0.0, 20.0, cz - radius, cz)
    return Rot(0, 0, turn) * (box(*BLOCK, 0.0, 20.0) + under + box(20.0, 20.0 + out, 0.0, 20.0, cz, 20.0))


def _cove(degrees, radius=10.0):
    """A block with a shelf along its +X side whose underside is a concave round: it leaves the
    wall upright and leans out to `degrees`, where an upright face takes over (at 90 degrees, a
    flat ceiling). The round is a piece of a bore that has no crown."""
    lean = math.radians(degrees)
    out, cz = radius * (1.0 - math.cos(lean)), 8.0
    shelf = box(20.0, 20.0 + out, 0.0, 20.0, cz, 20.0) - cyl_y(-1.0, 21.0, 20.0 + radius, cz, 2 * radius)
    return box(*BLOCK, 0.0, 20.0) + shelf


def _bore_seamed_at_crown(d):
    """_hole(d), its cylinder turned about its axis so that the surface's seam lies on the crown."""
    seamed = Plane((-1.0, 10.0, 10.1), x_dir=(0, 0, 1), z_dir=(1, 0, 0)) * Cylinder(d / 2, 22.0, align=(Align.CENTER, Align.CENTER, Align.MIN))
    return box(*BLOCK, 0.0, 20.0) - seamed


def _bore_in_two_faces(d):
    """_hole(d) in a block that is two halves, joined on the upright plane through the hole's
    axis without their faces being merged: the roof is two faces meeting at the crown."""
    from OCP.BRepAlgoAPI import BRepAlgoAPI_Fuse
    bore = cyl_x(-1.0, 21.0, 10.0, 10.1, d)
    halves = BRepAlgoAPI_Fuse((box(0.0, 20.0, 0.0, 10.0, 0.0, 20.0) - bore).wrapped, (box(0.0, 20.0, 10.0, 20.0, 0.0, 20.0) - bore).wrapped)
    halves.Build()
    (joined,) = Shape.cast(halves.Shape()).solids()
    return joined


def _mushroom(degrees):
    """A post whose head flares out in a cone leaning `degrees` from upright."""
    return cyl_z(0.0, 10.0, 0.0, 0.0, 10.0) + Pos(0, 0, 10.0) * Cone(5.0, 5.0 + 4.0 * math.tan(math.radians(degrees)), 4.0,
                                                                     align=(Align.CENTER, Align.CENTER, Align.MIN))


def _corner(degrees):
    """A bar standing on the bed, pointed at one end: that one upright edge is `degrees` sharp
    and every other is square or blunter."""
    half = 20.0 * math.tan(math.radians(degrees / 2))
    return _prism_z([(0.0, 0.0), (20.0, -half), (40.0, -half), (40.0, half), (20.0, half)], 0.0, 10.0)


def _hole(d):
    """A block with a round hole of diameter d through it, lying on its side, its axis at a
    height that puts a layer through the roof's last and longest step."""
    return box(*BLOCK, 0.0, 20.0) - cyl_x(-1.0, 21.0, 10.0, 10.1, d)


def _flare(degrees):
    """A corner of `degrees` in plan whose two sides lean out at 45 degrees as they rise: the
    edge where the two slopes meet leans out further than either."""
    lean = extrude(Plane.XZ.offset(40.0) * Polygon((0.0, 0.0), (40.0, 0.0), (40.0, 40.0), align=None), amount=80.0, dir=(0, 1, 0))
    body = box(-20.0, 20.0, -20.0, 20.0, 0.0, 6.0)
    for turn in (90.0 - degrees / 2, degrees / 2 - 90.0):
        body = body - Rot(0, 0, turn) * lean
    return body


# rule -> (the part's name as the rule sees it, the case it accepts, the near case it does not): each a (shape, screws)
CASES = {
    "BED_CHAMFER": ("case", lambda: (_jog(0.0), []), lambda: (_jog(2.0), [])),
    "DEBOSS": ("case", lambda: (_stroke(PR.MARK_DEEP, 0.3), []), lambda: (_stroke(0.6, 0.3), [])),
    "SCREW_SKIN": ("case", lambda: _seat(P.SEAT_SKIN, True), lambda: _seat(P.SEAT_SKIN, False)),
    "ROUND_HOLE": ("case", lambda: (_hole(3.0), []), lambda: (_hole(3.4), [])),
    "FEATHER_EDGE": ("case", lambda: (_ridge(False), []), lambda: (_ridge(True), [])),
    "SERRATION": ("case", lambda: (_teeth(True), []), lambda: (_teeth(False), [])),
    "CRUSH_RIB": ("case", lambda: (_rib(P.CLOSURE_RIB[2]), []), lambda: (_rib(2 * P.CLOSURE_RIB[2]), [])),
    "SLOPE_FEATHER": ("case", lambda: (_crest(False), []), lambda: (_fin_by_chamfer(), [])),
    "BRIDGE_START": ("case", lambda: (_span(True), []), lambda: (_span(False), [])),
    "ACUTE_EDGE": ("case", lambda: (_corner(60.0), []), lambda: (_corner(50.0), [])),
}


def test_an_upright_wall_is_no_sheet_however_it_runs_across_the_raster():
    """A wall at 45 degrees in plan runs through the raster's pixel centres, which fall inside it
    in one layer and outside in the next. No surface ends those columns: they are no sheets.

    Requirement 17 (no supports)."""
    out = PR.check_shape(_prism_z([(0.0, 0.0), (20.0, 0.0), (0.0, 20.0)], 0.0, 13.0))
    assert out["thin_sheets"] == []


def test_a_sheets_taper_is_the_slope_between_the_faces_over_and_under_it():
    """Two 45 degree slopes that meet close at 2 mm per mm, one on a level face at 1, and a flap
    between two level faces does not taper at all.

    Requirement 17 (no supports)."""
    wedge = box(*BLOCK, 0.0, 20.0) + extrude(Plane.XZ * Polygon((20.0, 9.0), (20.0, 10.0), (21.0, 10.0), align=None),
                                              amount=20.0, dir=(0, 1, 0))
    for shape, rate in ((_ridge(False), 2.0), (wedge, 1.0), (_ridge(True), 0.0)):
        sheets = [s for s in PR.check_shape(shape)["thin_sheets"] if s["z_top"] < 20.0]
        assert sheets and {s["taper"] for s in sheets} == {rate}


@pytest.mark.parametrize("degrees", [50.0, 60.0, 75.0])
def test_a_thin_tips_corner_is_read_off_the_outline(degrees):
    """Requirement 17 (no supports)."""
    tips = [w for w in PR.check_shape(_corner(degrees))["thin_walls"] if w["bbox_bed"][0] < 1.0]
    assert len(tips) == 1 and tips[0]["corner_deg"] == pytest.approx(degrees, abs=0.5)


def test_a_crush_ribs_crest_read_as_a_thin_wall_is_named_by_its_two_flanks():
    """Where the raster puts a column of pixels outside a wall's face, a crush rib's crest reads
    as a thin wall. CRUSH_RIB names it by the faces it is cut from: the rib's two flanks, which
    lean together to meet at the crest. An upright fin as far out and as wide has parallel sides,
    and its thin wall stands.

    Requirement 17 (no supports)."""
    out = PR.check_shape(_rib_off_raster(False))
    assert out["thin_walls"] and [f for f in PR.judge("case", out)[0] if f["kind"] == "thin_wall"] == []
    out = PR.check_shape(_rib_off_raster(True))
    assert out["thin_walls"] and [f for f in PR.judge("case", out)[0] if f["kind"] == "thin_wall"] != []
    assert "CRUSH_RIB" not in {r for _, r in PR.judge("case", out)[1]}


@pytest.mark.parametrize("what", ["fin", "spike", "groove"])
def test_a_crush_ribs_faces_are_its_two_flanks_and_their_ends_and_nothing_its_size(what):
    """CRUSH_RIB names a flank by its mirror image, the two leaning apart from the crest at the
    rib's own angle. An upright fin's sides are parallel, a ridge half the rib's width meets at
    a crest far sharper, and a groove's sides lean toward each other: none of their narrow faces
    is a crush rib's, and they stand.

    Requirement 17 (no supports)."""
    out = PR.check_shape(_not_a_rib(what))
    stands, named = PR.judge("case", out)
    assert "CRUSH_RIB" not in {r for _, r in named}
    assert [f for f in stands if f["kind"] == "small_face" and f["class"] == "wall"] != []


def test_a_thin_wall_with_no_corner_at_its_end_has_no_corner_angle():
    """Requirement 17 (no supports)."""
    walls = PR.check_shape(_crest(True))["thin_walls"]
    assert walls and all(w["corner_deg"] is None for w in walls)


def _thin(shape):
    out = PR.check_shape(shape)
    return out, [{**w, "kind": "thin_wall"} for w in out["thin_walls"]]


def test_a_thin_wall_is_a_slopes_end_only_by_its_own_sides():
    """The last layer under a lead-in is the end of that slope: the slope bounds it along its
    whole length and comes from below it. A fin with a lead-in on its top is thin below the
    lead-in too; a fin beside a chamfer has upright sides; and a ridge standing on a level face
    has slopes that start at its own foot. None of the three is a slope's end.

    Requirement 17 (no supports)."""
    out, walls = _thin(_crest(False))
    assert walls and {PR.slope_run(w, out) for w in walls} == {"end"}
    ridge = box(*BLOCK, 0.0, 20.0) + extrude(Plane.XZ * Polygon((10.0, 20.0), (10.6, 20.0), (10.0, 20.6), align=None),
                                              amount=20.0, dir=(0, 1, 0))
    for shape in (_crest(True), _fin_by_chamfer(), ridge):
        out, walls = _thin(shape)
        assert walls and {PR.slope_run(w, out) for w in walls} == {None}


def test_a_thin_wall_knows_what_its_first_layer_lies_on():
    """A vee's edge across a gap is a slope's start whose first line is a bridge: BRIDGE_START
    names it and SLOPE_FEATHER, which is for layers that lie on material, does not.

    Requirement 17 (no supports)."""
    out, walls = _thin(_span(True))
    assert len(walls) == 1 and PR.slope_run(walls[0], out) == "start"
    assert walls[0]["under"]["bridged"] > 0 and walls[0]["under_bridge_mm"] == pytest.approx(10.0, abs=0.01)
    assert not PR.slope_feather("case", walls[0], out) and PR.bridge_start("case", walls[0], out)


@pytest.mark.parametrize("edge", [10.1, 10.096])
def test_a_strip_narrower_than_the_raster_is_no_piece_of_its_layer(edge):
    """A vee whose edge lies at the height a layer is cut at, or a few microns under it, leaves
    that layer an outline with no pixel across the gap. Nothing of it hangs, and it holds nothing
    up: the vee's first line is the bridge it would be with its edge anywhere else.

    Requirement 17 (no supports)."""
    out, walls = _thin(_span(True, edge))
    assert [f for f in out["layer_features"] if f["kind"] != "bridge"] == []
    assert len(walls) == 1 and walls[0]["z"][0] == 10.2 and set(walls[0]["under"]) == {"bridged", "supported"}
    assert walls[0]["under"]["bridged"] > 9 * walls[0]["under"]["supported"]        # all of it but its two ends on the posts
    assert walls[0]["under_bridge_mm"] == pytest.approx(10.0, abs=0.01) and PR.bridge_start("case", walls[0], out)


@pytest.mark.parametrize("turn", [0.0, 45.0])
def test_a_bridge_is_as_long_as_the_gap_it_spans(turn):
    """A bridge is measured from edge to edge of the layer below, not over the pixels that hang:
    one across a 25.0 mm gap reads 25.0 and is held, wherever the gap's edges fall between pixel
    centres and along the raster or across its diagonal, and one across 25.2 is too long.

    Requirement 17 (no supports)."""
    def deck(gap):
        return box(0.0, 5.0, 0.0, 10.0, 0.0, 6.0) + box(5.0 + gap, 10.0 + gap, 0.0, 10.0, 0.0, 6.0) + box(0.0, 10.0 + gap, 0.0, 10.0, 4.0, 6.0)
    for shift in (0.0, 0.03, 0.07):
        out = PR.check_shape(Pos(shift, shift, 0) * Rot(0, 0, turn) * deck(25.0))
        assert [f["kind"] for f in out["layer_features"]] == []
        (ceiling,) = [f for f in out["faces"] if f["class"] == "ceiling"]
        assert ceiling["verdict"] == "ok" and ceiling["slice_bridge_max"] == pytest.approx(25.0, abs=0.01)
        out = PR.check_shape(Pos(shift, shift, 0) * Rot(0, 0, turn) * deck(25.2))
        assert [(f["kind"], f["bridge_mm"]) for f in out["layer_features"]] == [("long_bridge", pytest.approx(25.2, abs=0.01))]


def test_a_nub_three_pixels_out_is_a_thin_wall():
    """A nub 0.3 mm square on a wall is a thin piece, found and left standing: the check has no
    reach under which a thin piece is taken for a corner of thick material.

    Requirement 17 (no supports)."""
    out = PR.check_shape(box(*BLOCK, 0.0, 5.0) + box(20.0, 20.3, 9.85, 10.15, 0.0, 5.0))
    assert [w["out_mm"] for w in out["thin_walls"]] == [0.3]
    assert [f for f in PR.judge("case", out)[0] if f["kind"] == "thin_wall"] != []


def test_a_thin_piece_one_pixel_deep_is_the_rasters_own():
    """What the check allows for its 0.1 mm raster in a layer: a thin piece no pixel of which
    is clear of thick material is the raster's step on an edge that runs across it. Round posts
    give no thin wall at all; a square prism turned across the raster gives none but the tips
    of its four corners, each read as 90 degrees and named by ACUTE_EDGE.

    Requirement 17 (no supports)."""
    assert PR.check_shape(cyl_z(0.0, 3.0, 0.0, 0.0, 10.0) + cyl_z(0.0, 3.0, 20.0, 0.0, 3.0))["thin_walls"] == []
    for turn in (0.0, 10.0, 30.0, 45.0):
        out = PR.check_shape(Rot(0, 0, turn) * box(*BLOCK, 0.0, 3.0))
        assert all(w["corner_deg"] == pytest.approx(90.0, abs=0.5) for w in out["thin_walls"])
        assert PR.judge("case", out)[0] == []


@pytest.mark.parametrize("turn", [0.0, 5.0, 10.0, 20.0, 30.0, 45.0])
def test_a_45_degree_step_is_held_however_the_face_runs_across_the_raster(turn):
    """A layer's step is measured to the outline of the layer below, not between pixel centres:
    a 45 degree face reads as held at any angle in plan, with no pixel of it past the limit.

    Requirement 17 (no supports)."""
    out = PR.check_shape(_lean(45.0, turn))
    assert [f for f in out["layer_features"] if f["kind"] == "overhang"] == []
    assert [f["i"] for f in out["faces"] if f["verdict"] != "ok"] == []


@pytest.mark.parametrize("turn", [0.0, 10.0, 45.0])
def test_a_ledge_three_pixels_out_hangs_wherever_the_raster_falls(turn):
    """The near case: a ledge one layer high and 0.3 mm out, past the 0.29 a square corner of
    two 45 degree faces steps (CORNER_STEP), is found at any angle in plan and wherever its
    edge falls between pixel centres.

    Requirement 17 (no supports)."""
    for shift in (0.0, 0.03, 0.07):
        ledge = box(*BLOCK, 0.0, 20.0) + box(20.0, 20.3, 5.0, 15.0, 10.0, 10.2)
        out = PR.check_shape(Pos(shift, shift, 0) * Rot(0, 0, turn) * ledge)
        hangs = [f for f in out["layer_features"] if f["kind"] == "overhang"]
        assert hangs and max(f["max_layer_depth"] for f in hangs) == pytest.approx(0.3, abs=0.005)


def test_the_corner_of_two_45_degree_faces_is_held_square_and_hangs_sharper():
    """Where two 45 degree faces meet square in plan each layer's corner lies 0.28 past the one
    below, a face's own line either side of it: held. At 70 degrees in plan the corner steps
    0.35 a layer, in a tip narrower than a pixel: every layer of it is found, at its true depth.

    Requirement 17 (no supports)."""
    assert [f for f in PR.check_shape(_flare(90.0))["layer_features"] if f["kind"] == "overhang"] == []
    out = PR.check_shape(_flare(70.0))
    hangs = [f for f in out["layer_features"] if f["kind"] == "overhang"]
    assert sum(f["layers"] for f in hangs) == 29            # every layer over the first, up the 6 mm corner
    assert {f["max_layer_depth"] for f in hangs} == {round(PC.LAYER / math.sin(math.radians(35.0)), 2)}
    assert [f for f in PR.judge("case", out)[0] if f["kind"] == "layer"] == [{**f, "kind": "layer", "what": "overhang", "id": k}
                                                                              for k, f in enumerate(out["layer_features"])]


@pytest.mark.parametrize("turn", [0.0, 30.0])
def test_a_curved_underside_is_judged_by_its_steepest_normal(turn):
    """A round whose underside stops at 45 degrees is a 45 degree face. One that goes on to 48
    or 50 steps out less in a layer than a square corner does, so the layers hold it; its
    surface says it leans past 45 over a layer or more, and it stands.

    Requirement 17 (no supports)."""
    out = PR.check_shape(_round_under(45.0, 10.0, turn))
    assert [f["i"] for f in out["faces"] if f["verdict"] != "ok"] == [] and PR.judge("case", out)[0] == []
    for degrees in (48.0, 50.0):
        out = PR.check_shape(_round_under(degrees, 10.0, turn))
        assert [f for f in out["layer_features"] if f["kind"] == "overhang"] == []
        bad = [f for f in out["faces"] if f["verdict"] != "ok"]
        assert [(f["class"], f["verdict"]) for f in bad] == [("round_under", "warn")]
        assert bad[0]["lean_deg"] == pytest.approx(degrees, abs=0.05)
        assert bad[0]["steep_mm"] == pytest.approx(10.0 * (math.sin(math.radians(degrees)) - math.sin(math.radians(PC.LEAN_MAX))), abs=0.02)
        assert [f["id"] for f in PR.judge("case", out)[0] if f["kind"] == "face"] == [bad[0]["i"]]


@pytest.mark.parametrize("turn", [0.0, 20.0])
def test_a_concave_round_that_is_no_bore_is_judged_by_its_steepest_normal(turn):
    """A concave round under a shelf that stops at 45 degrees is a teardrop's flank and prints.
    One that goes on to 48 has no crown to be a hole's roof: it is a face 48 degrees past
    upright, and it stands as one (not as a round hole too wide for its roof). Carried on to
    90 degrees it meets the shelf's ceiling, and is still no hole.

    Requirement 17 (no supports)."""
    out = PR.check_shape(Rot(0, 0, turn) * _cove(45.0))
    (cove,) = [f for f in out["faces"] if f["type"] == "CYLINDER"]
    assert (cove["class"], cove["verdict"]) == ("hole_flank", "ok") and PR.judge("case", out)[0] == []
    out = PR.check_shape(Rot(0, 0, turn) * _cove(48.0))
    (cove,) = [f for f in out["faces"] if f["type"] == "CYLINDER"]
    assert (cove["class"], cove["verdict"]) == ("overhang>45", "warn") and cove["rule"].startswith("OVERHANG_GT45: 48.0 deg")
    assert "bore" not in cove and "hole" not in cove
    assert [f["id"] for f in PR.judge("case", out)[0] if f["kind"] == "face"] == [cove["i"]]
    out = PR.check_shape(Rot(0, 0, turn) * _cove(90.0))
    (cove,) = [f for f in out["faces"] if f["type"] == "CYLINDER"]
    assert cove["class"] == "overhang>45" and cove["rule"].startswith("OVERHANG_GT45: 90.0 deg") and "hole" not in cove


@pytest.mark.parametrize("d", [3.0, 3.4])
@pytest.mark.parametrize("shape, roofs", [(_hole, 1), (_bore_seamed_at_crown, 1), (_bore_in_two_faces, 2)])
def test_a_bore_is_a_hole_wherever_its_seam_lies(shape, roofs, d):
    """A round hole on its side is a hole by its crown, however its surface is cut into faces:
    3 mm prints with a round roof, 3.4 does not.

    Requirement 17 (no supports)."""
    out = PR.check_shape(shape(d))
    bores = [f for f in out["faces"] if f["type"] == "CYLINDER" and f["lean_deg"] > PC.LEAN_MAX]
    assert len(bores) == roofs
    for bore in bores:
        assert bore["class"] == "hole" and bore["bore"] and bore["hole"]["d"] == pytest.approx(d)
        assert bore["rule"].startswith("HOLE_ROUND_OK" if d <= PC.HOLE_ROUND_OK else "HOLE_ROUND:")


def test_a_round_that_passes_45_degrees_within_one_layer_is_that_layers_step():
    """A slope that starts and ends inside one layer is printed as a step, and the layers judge
    a step: a 1 mm round leaning to 50 degrees is past 45 over 0.05 mm of height, and held.

    Requirement 17 (no supports)."""
    out = PR.check_shape(_round_under(50.0, 1.0))
    (face,) = [f for f in out["faces"] if f["class"] == "round_under"]
    assert face["lean_deg"] == pytest.approx(50.0, abs=0.05) and 0.0 < face["steep_mm"] < PC.LAYER
    assert face["verdict"] == "ok" and PR.judge("case", out)[0] == []


def test_a_cones_lean_is_its_surfaces_not_its_facets():
    """The mesh's facets lie to one side of a cone. A 45 degree cone is a 45 degree face; one
    of 47 degrees stands, as a flat face a degree past 45 does.

    Requirement 17 (no supports)."""
    out = PR.check_shape(_mushroom(45.0))
    (cone,) = [f for f in out["faces"] if f["type"] == "CONE"]
    assert cone["lean_deg"] == pytest.approx(45.0, abs=0.01) and cone["class"] == "overhang<=45" and cone["verdict"] == "ok"
    out = PR.check_shape(_mushroom(47.0))
    (cone,) = [f for f in out["faces"] if f["type"] == "CONE"]
    assert cone["lean_deg"] == pytest.approx(47.0, abs=0.01) and (cone["class"], cone["verdict"]) == ("overhang>45", "warn")
    assert [f["id"] for f in PR.judge("case", out)[0] if f["kind"] == "face"] == [cone["i"]]


@pytest.mark.parametrize("turn", [0.0, 10.0, 30.0, 45.0])
def test_a_face_a_degree_past_45_warns_however_it_runs_across_the_raster(turn):
    """The layers hold a 46 degree face as they hold the corner of two 45 degree ones: the face's
    own normal tells them apart, and the face stands.

    Requirement 17 (no supports)."""
    out = PR.check_shape(_lean(46.0, turn))
    assert [f["class"] for f in out["faces"] if f["verdict"] != "ok"] == ["overhang>45"]
    assert [f for f in PR.judge("case", out)[0] if f["kind"] == "face"] != []


def test_two_faces_are_parallel_by_direction_not_by_the_length_of_a_mean_normal():
    """A curved face's mean normal is shorter than 1: it still looks the way it looks.

    Requirement 17 (no supports)."""
    flat, curved, turned = {"n_mean": [0.0, 0.0, 1.0]}, {"n_mean": [0.0, 0.0, 0.6]}, {"n_mean": [0.0, 0.3, 0.6]}
    assert PR._parallel(flat, curved) and PR._parallel(curved, curved)
    assert not PR._parallel(flat, turned) and not PR._parallel(flat, {"n_mean": [0.0, 0.0, 0.0]})


def test_the_island_a_closed_stroke_leaves_is_a_land_of_its_mark():
    """The middle of an O: a land with the mark's floor all round it, whose own face is a piece
    of the face the mark is cut into. Cut deeper than a mark, it stands.

    Requirement 17 (no supports)."""
    def ring(deep):
        return box(*BLOCK, 0.0, 20.0) - (box(-1.0, deep, 8.0, 12.0, 9.0, 11.0) - box(-1.0, deep, 9.5, 10.5, 9.7, 10.3))
    lands = [f for f, r in PR.judge("case", PR.check_shape(ring(PR.MARK_DEEP)))[1] if r == "DEBOSS" and f["kind"] == "sheet"]
    assert [f["thickness"] for f in lands] == [0.6]
    assert [f for f in PR.judge("case", PR.check_shape(ring(0.6)))[0] if f["kind"] == "sheet"] != []


def test_every_rule_has_its_two_cases():
    """Requirement 17 (no supports)."""
    assert sorted(CASES) == sorted(r.name for r in PR.RULES)
    assert len({r.name for r in PR.RULES}) == len(PR.RULES)
    assert all(r.reason and r.kinds for r in PR.RULES)


def test_the_readme_lists_every_rule_and_no_other():
    """Requirement 17 (no supports)."""
    readme = (Path(__file__).resolve().parent / "README.md").read_text()
    table = readme.split("| Named rule |")[1].split("\n\n")[0]
    assert sorted(re.findall(r"^\| `([A-Z_]+)` \|", table, re.M)) == sorted(r.name for r in PR.RULES)


@pytest.mark.parametrize("rule", sorted(CASES))
def test_the_rule_accepts_its_case_and_not_the_near_one(rule):
    """Requirement 17 (no supports)."""
    name, yes, near = CASES[rule]
    kinds = next(r.kinds for r in PR.RULES if r.name == rule)
    _, named = PR.judge(name, PR.check_shape(*yes()))
    assert rule in {r for _, r in named}
    out = PR.check_shape(*near())
    stands, named = PR.judge(name, out)
    assert rule not in {r for _, r in named}
    assert [f for f in stands if f["kind"] in kinds] != []            # and what it refused is there, standing
