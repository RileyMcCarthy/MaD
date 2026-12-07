"""The load train (requirements 36-47): one load line, a datum at every joint, one adjustment
set with a gauge, a clamp loop in steel, printed members inside their stress limits, the
stiffness budget, a carriage that holds itself up, and no screw in plastic.

Every number is measured on the built solids by loadtrain.py. docs/loadtrain.md prints the
same tables (`.venv/bin/python loadtrain.py` rewrites them).

    .venv/bin/pytest -q test_loadtrain.py        # add -s to see the tables

NOT_MET lists what the model does not meet today: nothing. An entry is asserted at the value
it has, so the suite stays green while the list is honest: a change that breaks a requirement
fails the verdict test until the entry and the test that pins it are written.
"""

import math
from dataclasses import replace
from pathlib import Path

import pytest
from build123d import Pos

import assembly as A
import hardware as HW
import loadtrain as LT
import params as P
import parts
import vitamins as V
from geom import box
from parts import carriage as C
from parts import frame as FR
from parts import grip as G
from parts import top as TOP
from test_top import _blockers, _hits
from conftest import LIP_MEASURED, SLOT_SEEN_OPEN

NOT_MET: dict[str, str] = {}


@pytest.fixture(scope="module")
def chain(L):
    return LT.joints(L)


@pytest.fixture(scope="module")
def rows(L):
    return LT.structure(L)


def _heights(L) -> dict[str, float]:
    return {"bottom": L.soft_lo, "mid": (L.soft_lo + L.soft_hi) / 2, "top": L.soft_hi}


# --- the slicer: checked on shapes whose answers are known ------------------------------------
def test_the_slicer_reads_area_centroid_and_second_moments_off_a_solid():
    """Requirements 42 (clamp loop in steel), 43 (overload) and 44 (creep)."""
    bar = box(0, 10, 0, 4, 0, 50)
    s, t = LT.axis_cut(bar, "z", 25.0, "x"), LT.axis_cut(bar, "z", 25.0, "y")
    assert s.area == pytest.approx(40.0) and s.c == pytest.approx((5.0, 2.0, 25.0))
    assert s.inertia == pytest.approx(10 * 4 ** 3 / 12, rel=1e-4) and t.inertia == pytest.approx(4 * 10 ** 3 / 12, rel=1e-4)
    assert s.modulus == pytest.approx(10 * 4 ** 2 / 6, rel=1e-4) and t.modulus == pytest.approx(4 * 10 ** 2 / 6, rel=1e-4)
    holed = bar - box(4, 6, -1, 5, 20, 30)                               # a slot through it: the window finds one leg
    assert LT.axis_cut(holed, "z", 25.0, "x").area == pytest.approx(32.0)
    assert LT.axis_cut(holed, "z", 25.0, "x", (0, 4.5, 0, 0, 0, 0)).area == pytest.approx(16.0)
    assert LT.axis_cut(bar, "z", 60.0, "x").area == 0.0                  # beyond its end: nothing
    c = LT.axis_cut(bar, "z", 25.0, "x")
    assert (c.area, c.reach) == pytest.approx((40.0, 2.0)) and c.fill == 1.0     # 4 mm thick: all wall
    thick = LT.axis_cut(box(0, 40, 0, 40, 0, 50), "z", 25.0, "x")
    assert thick.fill == pytest.approx(0.4 + 0.6 * LT.WALL_T * 160 / 1600)       # a 40 mm block: mostly infill
    slant = LT.cut(box(0, 10, -20, 20, -10, 10), (5, 0, 0), (1, 0, -1), (0, 1, 0), (0, 10, -20, 20, -10, 10))
    assert slant.area == pytest.approx(40 * 10 * math.sqrt(2), rel=1e-3)
    assert slant.reach == pytest.approx(5 * math.sqrt(2), abs=0.02) and slant.c == pytest.approx((5.0, 0.0, 0.0), abs=1e-6)
    assert LT.chord(holed, (5, 2, 25), "x") == pytest.approx(8.0) and LT.gap(holed, (5, 2, 25), "x", 5.0) == pytest.approx(2.0)


def test_free_travel_finds_a_contact_a_clearance_and_an_open_side():
    """Requirement 38 (every joint located)."""
    a, b = box(0, 10, 0, 10, 0, 10), box(10.3, 20, 0, 10, 0, 10)
    assert LT.free_travel(a, b, (1, 0, 0)) == pytest.approx(0.3, abs=0.005)
    assert LT.free_travel(a, b, (-1, 0, 0)) == LT.TRAVEL_LIMIT
    assert LT.free_travel(a, box(10, 20, 0, 10, 0, 10), (1, 0, 0)) == pytest.approx(0.0, abs=0.005)


# --- requirement 36: one load line ------------------------------------------------------------
@pytest.mark.parametrize("where", ["bottom", "mid", "top"])
def test_both_fixed_jaw_faces_lie_in_the_sample_plane_and_both_jaws_centre_on_the_load_line(L, where):
    """Measured on the solids with the lower grip at each end of the soft travel and in the
    middle: the plane the teeth's tips lie in, and the centres across the sample of the teeth,
    the fixed-jaw block and the loose jaw, for both grips.

    Requirement 36 (one load line)."""
    m = LT.load_line(L, _heights(L)[where])
    for g in ("upper", "lower"):
        assert m[g]["plane_x"] == pytest.approx(P.LOAD_X, abs=1e-6), g
        assert m[g]["teeth_y"] == pytest.approx(P.LOAD_Y, abs=1e-6) and m[g]["block_y"] == pytest.approx(P.LOAD_Y, abs=1e-6), g
        assert m["jaw_y"][g] == pytest.approx(P.LOAD_Y, abs=1e-6), g
        assert m["jaw_face_x"][g] == pytest.approx(P.LOAD_X, abs=1e-6), g       # closed, the loose jaw meets that plane
        assert m[g]["teeth_w"] >= P.SAMPLE_W_MAX and m[g]["block_w"] == pytest.approx(P.FIXED_W)
    assert m["upper"] == pytest.approx(m["lower"], abs=1e-6)


def test_the_cells_two_load_screws_straddle_the_load_line(L):
    """Requirement 36 (one load line)."""
    m = LT.load_line(L, L.soft_hi)
    y0, y1 = m["screws_y"]
    assert P.LOAD_Y - y0 == pytest.approx(y1 - P.LOAD_Y, abs=1e-9) == pytest.approx(P.CELL_HOLE_PITCH / 2)
    # the bought cell model's own bores: where the screws are, within the model's placement (it is put in
    # by its body's middle, rounded to 0.05)
    bores = m["bores"]["free"]
    assert len(bores) == 2 and len(m["bores"]["fixed"]) == 2
    for (bx, by), y in zip(bores, (y0, y1)):
        assert abs(by - y) <= 0.05 and abs(bx - P.CELL_X) <= 0.05
    assert [round(b[1] - a[1], 3) for a, b in (bores, m["bores"]["fixed"])] == [P.CELL_HOLE_PITCH] * 2


# --- requirement 37: the cell over the jaw gap ---------------------------------------------------
def test_the_cells_axis_is_4_mm_from_the_sample_plane_over_the_open_jaw_gap(L):
    """Requirement 37 (cell over the jaw gap)."""
    m = LT.load_line(L, L.soft_hi)
    assert [abs(x - P.LOAD_X) for x in m["screws_x"]] == [4.0, 4.0] and abs(P.CELL_X - P.LOAD_X) == 4.0
    assert m["cell_x"] == pytest.approx(P.CELL_X, abs=0.05) and m["cell_w"] == pytest.approx(P.CELL_W, abs=0.01)
    # it can't be closer: the screws' counterbores, measured in the solid, fill the gap between the fixed
    # jaw's teeth and the loose jaw's when it is backed fully open
    up = LT.grip_frames()["upper"]
    cx = P.CELL_X - P.LOAD_X
    for y in (-(v - P.LOAD_Y) for v in V.cell_holes("free")):
        cb = LT.gap(up, (cx, y, -G.CB_DEPTH / 2), "x", 6.0)
        assert cb == pytest.approx(P.HEAD_D["M4"] + 0.6, abs=0.02)
        assert 0.0 < G.FX0 - P.SERRATION_H - (cx + cb / 2) <= 0.5               # 0.2 short of the fixed jaw's teeth
        assert 0.0 < (cx - cb / 2) - (-P.JAW_TRAVEL) <= 1.0                      # 0.7 inside the open loose jaw's
    # the twist it puts on the cell: at most 40 N.mm at 10 N, and fixed by the sample's thickness
    assert LT.cell_offset(0.0) == 4.0 and LT.cell_offset(0.0) * LT.F_TEST == pytest.approx(40.0)
    twists = [LT.cell_offset(t) for t in (0.0, 1.0, 3.2, P.JAW_TRAVEL)]
    assert twists == sorted(twists, reverse=True) and min(twists) >= 0.0


# --- requirement 38: every joint located ---------------------------------------------------------
KINDS = {"stop", "lip", "key", "fit", "cone", "one piece", "guide", "gauge"}
CHAIN = {"lower": ["rail on the column", "guide block on the rail", "carriage plate on the guide block",
                   "lower grip on the carriage plate"],
         "upper": ["arm on the column", "saddle on the arm", "load cell in the saddle", "upper grip on the cell"]}


def _undatumed(js) -> list[str]:
    """Joints with nothing locating them in x or in y, or located more loosely than DATUM_MAX a side."""
    bad = []
    for j in js:
        for axis in "xy":
            d = getattr(j, axis)
            if d is None or d.kind not in KINDS or d.play > LT.DATUM_MAX + 1e-9:
                bad.append(f"{j.name}: {axis}")
    return bad


def test_every_joint_from_the_column_to_each_grip_has_a_datum_in_x_and_in_y(chain):
    """The table of docs/loadtrain.md, asserted. Each play is the distance one part can be moved
    against the other in the built model before they meet.

    Requirement 38 (every joint located)."""
    for side, names in CHAIN.items():
        assert [j.name for j in chain if j.chain == side] == names
    assert _undatumed(chain) == []
    by = {j.name: j for j in chain}
    # the rail: the jig's legs stand 0.1 off the column's sides, the rail 0.025 in its channel; back on the face
    rail = by["rail on the column"]
    assert rail.x.measured == pytest.approx((0.1, 0.1, 0.025, 0.025), abs=0.006) and rail.x.play <= 0.13
    assert rail.y.play == 0.0
    # the block on the rail: its ball tracks, with the rock its arrival check accepts carried out
    # to the lower jaw: 0.005 a side over half the block's width, times the 83 mm to the jaw
    guide = by["guide block on the rail"]
    assert P.CAR_ROCK_MAX == 0.010 and guide.x.kind == "guide"
    assert guide.x.play == guide.y.play == LT.guide_play() == pytest.approx(0.031, abs=0.001)
    # the plate on the block: the lip and the block's top face, both touching
    plate = by["carriage plate on the guide block"]
    assert (plate.x.kind, plate.x.play, plate.y.play) == ("lip", 0.0, 0.0)
    # the arm: the top plate's faces touch the column's back, both -X faces and the arm's rear end
    arm = by["arm on the column"]
    assert arm.x.measured == (0.0, 0.0) and arm.y.measured == (0.0, 0.0)
    # the cell: a cone on each of its two holes; beside the pad the channel's -X wall is 0.2 off it, and its +X
    # wall stands back by the potted sleeve's room as well
    cell = by["load cell in the saddle"]
    assert cell.x.kind == cell.y.kind == "cone" and cell.x.measured[0] == pytest.approx(0.0, abs=1e-3)
    assert cell.x.measured[1:] == pytest.approx((P.CELL_PAD_CLEAR + P.CELL_LEAD_SLEEVE, P.CELL_PAD_CLEAR), abs=0.006)
    # the upper grip: shoulders 0.1 a side, the stop on the cell's end
    grip = by["upper grip on the cell"]
    assert grip.x.measured == pytest.approx((0.1, 0.1), abs=0.006) and grip.x.play <= 0.1 + 0.006 and grip.y.play == 0.0


def test_the_cell_is_centred_by_two_countersunk_screws_in_cones(L):
    """Requirement 38 (every joint located)."""
    sad = TOP.cell_plate(L.cell_z0 + P.CELL_W, L.column_h)
    cones = LT.saddle_cones(sad)
    assert sorted((x, y) for x, y, _ in cones) == [(P.CELL_X, y) for y in V.cell_holes("fixed")]
    assert all(a == 45.0 for _, _, a in cones)                                   # ISO 10642 heads: 90 degrees
    csk = [f for f in sad.fasteners if f.countersunk]
    assert sorted((f.head[0], f.head[1]) for f in csk) == sorted((x, y) for x, y, _ in cones) and all(f.bench for f in csk)


def test_a_joint_with_no_datum_fails_the_check_and_the_plate_without_its_lip_is_one(L, chain):
    """The four M3 into the guide block sit in 3.4 holes. Without the lip nothing else stops the
    plate in X, and 0.2 mm of play at one screw against another turns the plate about the rail's
    normal by more at the lower jaw than the saddle can take up.

    Requirement 38 (every joint located)."""
    cz = G.gauge_cz(L)
    plate, block = C.carriage_plate(cz), V.mgn_carriage(cz)
    lip = box(C.LIP_X - C.LIP_T - 0.1, C.LIP_X + 0.1, P.CAR_TOP_Y, P.CAR_TOP_Y + C.LIP_D + 0.1, cz - 40, cz + 40)
    span = 2 * P.PLATE_HALF_Z                                                    # the lip, less its relief past the land
    relief = C.LIP_RELIEF * (span - C.LIP_LAND - C.LIP_RELIEF)
    assert (plate & lip).volume == pytest.approx(C.LIP_D * (C.LIP_T * span - relief), rel=0.005)
    near = lambda p: LT._near(p, (-32, 32), (P.PLATE_Y0 - 1, P.FRONT), (cz - 34, cz + 34))      # noqa: E731
    assert LT.free_travel(near(plate), block, (1, 0, 0)) == 0.0
    assert LT.free_travel(near(plate - lip), block, (1, 0, 0)) == LT.TRAVEL_LIMIT                # nothing stops it
    hole = LT.gap(plate, (P.RAIL_X + P.CAR_HOLE_B / 2, P.CAR_TOP_Y - 1.0, cz + P.CAR_HOLE_C / 2), "x", 3.0)
    play = (hole - 3.0) / 2
    assert hole == pytest.approx(P.CLR["M3"], abs=0.02) and play == pytest.approx(0.2, abs=0.01)
    turn = play / (math.hypot(P.CAR_HOLE_B, P.CAR_HOLE_C) / 2)                   # radians about the rail's normal
    at_jaw = turn * (P.SEAT_TOP + P.JAW_H / 2)
    assert at_jaw == pytest.approx(0.59, abs=0.01) and at_jaw > LT.saddle_range(chain)[0]    # against the saddle's 0.55
    # the check itself: take a datum away, or loosen it past 0.2, and it is named
    i = [j.name for j in chain].index("carriage plate on the guide block")
    for worse in (replace(chain[i], x=None), replace(chain[i], x=replace(chain[i].x, play=play + 0.05))):
        assert _undatumed(chain[:i] + (worse,) + chain[i + 1:]) == ["carriage plate on the guide block: x"]


def test_the_lower_grip_is_one_piece_with_the_carriage_plate():
    """Requirement 38 (every joint located)."""
    cp = C.carriage_plate(0.0)
    assert len(cp.solids()) == 1
    teeth = cp & box(P.LOAD_X - 0.3, P.LOAD_X + G.FX0, P.LOAD_Y - 11, P.LOAD_Y + 11, P.SEAT_TOP, P.SEAT_TOP + P.JAW_H)
    assert teeth.volume > 50.0                                                   # the teeth are that solid's


def test_every_datum_bears_on_a_flat_even_at_the_wide_end_of_what_the_photo_gives(L):
    """The photo the profile was measured from was taken about 5 degrees off square; after the
    correction its small features are good to 0.2 mm (docs/extrusion.md). So each face that
    locates something on the column or the arm must still lie on flat aluminium with the corner
    radius 0.2 larger and the slot mouth 0.2 wider than modelled.

    Requirements 35 (bought parts) and 38 (every joint located)."""
    c = L.column_h
    flat = P.HALF - (P.EXT_R + LT.PHOTO_TOL)                                     # 15.3 from the centre line
    mouth = (P.SLOT_OPEN + LT.PHOTO_TOL) / 2                                     # 4.15
    patches = FR.top_plate_datums(c) | FR.rail_jig_bearing() | TOP.saddle_bearing(c)
    assert len(patches) == 13
    for name, (b, normal, _) in patches.items():
        on_arm = any(k in name for k in ("arm", "strap", "base"))
        along = 1 if on_arm else 2                                               # the extrusion's own axis
        (across,) = [i for i in range(3) if i != along and normal[i] == 0]
        centre = (0.0, 0.0, c + P.HALF if on_arm else 0.0)[across]
        lo, hi = sorted(abs(v - centre) for v in b[2 * across:2 * across + 2])
        assert (b[2 * across] - centre) * (b[2 * across + 1] - centre) > 0, name  # one side of the slot
        left = min(hi, flat) - max(lo, mouth)
        assert left >= 5.0 and left >= 0.9 * (hi - lo), (name, round(left, 2))
    # and nothing in the chain is located on the profile's centre bore, which the coin hid
    assert P.CORE_BORE_D < 2 * 9.5


def test_one_joint_is_adjustable_and_its_range_covers_every_other_joints_play(chain):
    """Requirement 39. The saddle on the arm is the only joint that is set, not located; what
    the other joints can be out by adds up to less than half of what it can move."""
    adj = [j for j in chain if j.adjustable]
    assert [j.name for j in adj] == ["saddle on the arm"] and adj[0].x.kind == adj[0].y.kind == "gauge"
    rx, ry = LT.saddle_range(chain)
    assert rx == pytest.approx(P.SADDLE_CLEAR, abs=0.006) and 0.5 <= rx <= 0.6
    assert ry == pytest.approx(P.SADDLE_Y_STOP, abs=0.006) and ry >= 0.5
    assert LT.datum_stack(chain, "x") == pytest.approx(0.256, abs=0.01) and LT.datum_stack(chain, "x") <= rx / 2
    assert LT.datum_stack(chain, "y") <= ry / 2


# --- requirement 39: the gauge -------------------------------------------------------------------
def _gauged(L, statics) -> tuple[float, dict]:
    """The carriage height the gauge is used at, and the whole machine there with both loose
    jaws closed on the gauge."""
    cz, t = G.gauge_cz(L), G.GAUGE_T
    closed = {f"{w}_{k}": v for w, loc in (("lower", G.place_lower(cz)), ("upper", G.place_upper(L.upper_jaw_z0)))
              for k, v in G.grip_moving(loc, t).items()}
    return cz, (statics | A.moving_parts(cz)) | closed


def test_the_gauge_in_use_clashes_with_nothing_in_the_machine(L, statics):
    """Requirement 39 (one adjustment, with a gauge)."""
    cz, machine = _gauged(L, statics)
    gauge = G.align_gauge(L)
    assert cz == L.soft_hi and L.upper_jaw_z0 - (cz + P.SEAT_TOP + P.JAW_H) == pytest.approx(G.GAUGE_GAP)
    assert _hits(gauge, machine) == []
    assert sorted(_hits(Pos(0.05, 0, 0) * gauge, machine)) == ["carriage_plate", "upper_grip"]   # it lies ON both fixed jaws


def test_the_gauge_registers_both_fixed_jaws_in_x_and_in_y(L, statics, chain):
    """X: its datum face touches the teeth of both fixed jaws across the sample's width. Y: its
    rails stand 0.1 off both sides of both fixed-jaw blocks.

    Requirement 39 (one adjustment, with a gauge)."""
    (saddle,) = [j for j in chain if j.adjustable]
    assert saddle.x.measured[:2] == (0.0, 0.0) and saddle.x.play == 0.0
    assert saddle.y.measured[:4] == pytest.approx((G.GAUGE_FIT,) * 4, abs=0.006) and saddle.y.play <= 0.1 + 0.006
    cz, machine = _gauged(L, statics)
    gauge = G.align_gauge(L)
    for name, height in (("carriage_plate", 10.0), ("upper_grip", 3.0)):
        on = (Pos(0.05, 0, 0) * gauge) & machine[name]
        bb = on.bounding_box()
        assert bb.size.Y >= P.SAMPLE_W_MAX - 0.1 and bb.size.Z >= height, name
        assert abs((bb.min.Y + bb.max.Y) / 2 - P.LOAD_Y) < 1e-6 and bb.min.X >= P.LOAD_X - 1e-6, name
    for loose in ("lower_jaw", "upper_jaw"):                                     # both loose jaws are on its back
        assert ((Pos(-0.05, 0, 0) * gauge) & machine[loose]).volume > 0.05, loose


def test_the_saddles_two_screws_take_a_straight_key_with_the_gauge_clamped_and_the_cap_off(L, statics):
    """The procedure: gauge in both grips, head cap off (the DS2 Addon stays on its carrier),
    tighten the saddle's two M5, fit the cap. test_fit's 45 mm key, against every part of the
    machine.

    Requirement 39 (one adjustment, with a gauge)."""
    cz, machine = _gauged(L, statics)
    machine = {k: v for k, v in machine.items() if k != "head_cap"} | {"align_gauge": G.align_gauge(L)}
    clamp = [f for f in statics["cell_plate"].fasteners if f.entry is not None]
    assert sorted(f.dir for f in clamp) == [(0, 0, -1), (0, 0, 1)]               # both clamp in Z: tightening drags nothing
    for f in clamp:
        assert _blockers(replace(f, before=()), machine) == [], f
    (strap,) = [f for f in clamp if f.dir == (0, 0, -1)]
    assert set(strap.before) == {"head_cap"}
    assert _blockers(replace(strap, before=()), statics) != []                   # the cap closes it afterwards


# --- requirement 41: the loose jaws ----------------------------------------------------------------
def test_each_loose_jaw_rides_two_guide_pins_25_mm_apart_and_turns_less_than_half_a_degree_about_the_bolt():
    """Requirement 41 (jaws stay parallel)."""
    p = LT.jaw_play()
    assert p["spacing"] >= 25.0 and p["spacing"] == pytest.approx(2 * P.PIN_Y)
    assert p["bore"] == pytest.approx(G.GUIDE_D + G.GUIDE_FIT, abs=0.01) and p["slot_h"] == pytest.approx(p["bore"], abs=0.01)
    assert p["slot_l"] == pytest.approx(p["bore"] + G.GUIDE_SLOT, abs=0.01) and p["length"] == pytest.approx(P.MOVE_T, abs=0.01)
    assert p["roll"] <= 0.5
    own = G.jaw_play()                                                           # the grip module's own figures
    assert p["roll"] == pytest.approx(own["roll"], abs=0.01) and p["tilt"] == pytest.approx(own["yaw"], abs=0.01)


def test_the_loose_jaws_face_tilts_less_than_half_a_degree_on_its_reamed_bore():
    """Requirement 41. Parallel pins hold the face square only through the bore's own length:
    0.1 mm of fit on 12 mm, measured on the solid, reamed to 3.1 after printing. A hardened
    3 m6 dowel is 3.002 to 3.008, so the fit only tightens on the real pin; a bore left 0.14
    over (as printed, unreamed) gives over a degree."""
    p = LT.jaw_play()
    assert p["fit"] == pytest.approx(G.GUIDE_FIT, abs=0.005) and G.GUIDE_FIT == 0.1
    assert 0.4 <= p["tilt"] <= 0.5
    for m6 in (0.002, 0.008):
        assert math.degrees(math.atan((p["fit"] - m6) / p["length"])) <= 0.5
    assert math.degrees(math.atan((p["fit"] + 0.14) / p["length"])) > 1.0


# --- requirement 42: the clamp loop -----------------------------------------------------------------
CLAMP_SEAT = 6.21          # MPa under each knob bolt's square nut at 400 N: one seat design in both grips
WALL_SHARE = 0.7           # of the 10 MPa limit: the most the knob nut's seat and the back wall may see
NECK_MAX = 1.0             # MPa across the layers of the lower grip's neck at 400 N


def test_each_grips_clamp_loop_closes_in_steel_through_two_tie_screws_on_washers():
    """The knob bolt on one side, two M3 from the back wall's outer face to nuts in the fixed
    jaw on the other.

    Requirement 42 (clamp loop in steel)."""
    fs = G._grip_fasteners(0.0)
    (bolt,) = [f for f in fs if f.size == P.GRIP_SCREW]
    rods = [f for f in fs if f.size == "M3"]
    assert bolt.square_nut == (P.KNOB_NUT_AF, P.KNOB_NUT_H) and bolt.nut_at is not None      # DIN 562, in the back wall
    assert len(rods) == 2 and all(f.nut_at is not None and f.dir == (1, 0, 0) for f in rods)
    for f in rods:
        assert f.head[0] <= G.BACK0 and f.head[0] + f.nut_at >= G.FX0 + 8.0      # head outside the wall, nut deep in the jaw
        assert f.head[0] + f.length <= G.FX1                                     # the tip stays inside
    assert sorted(f.head[1] for f in rods) == [-P.PIN_Y, P.PIN_Y]
    w = G.rod_washers_local()
    assert len(w.solids()) == 4 and w.volume == pytest.approx(
        4 * math.pi / 4 * (G.TIE_WASHER_D ** 2 - (G.TIE_D + 0.2) ** 2) * G.TIE_WASHER_T, rel=0.01)


def test_the_back_walls_are_the_sections_the_fe_shares_were_read_on():
    """The split between the tie screws and the printed U, and the moment left in the back wall, come
    from the voxel FE of tools/clamp_loop.py. They hold while the section holds; test_grips'
    slow test runs the FE again on the built solid and compares both constants within 5 %.

    Requirement 42 (clamp loop in steel)."""
    for which, (a0, i0) in LT.FE_WALL_SECTION.items():
        w = LT.wall_section(which)
        assert abs(w.area / a0 - 1) <= LT.FE_SECTION_TOL and abs(w.inertia / i0 - 1) <= LT.FE_SECTION_TOL, which
        assert w.fill == 1.0                                                     # all wall: no infill in it
    assert LT.FE_ROD_SHARE == {"upper": 0.893, "lower": 0.914}


def test_no_printed_section_of_either_clamp_loop_is_over_10_mpa_at_400_n(rows):
    """Requirement 42. Each knob bolt turns in a thin square nut (DIN 562) whose whole face
    bears on the floor of a square trap in the back wall: the same seat in both grips. The
    seat and the back wall behind it stay at 70 % of the limit or less; the highest section of
    all is the lower grip's back wall."""
    clamp = [r for r in rows if r.clamp is not None]
    assert len(clamp) == 12
    assert [r.member for r in clamp if "clamp" in r.over()] == []
    by = {r.member: r for r in clamp}
    for g in ("upper", "lower"):
        seat = by[f"{g} grip: knob nut on its seat in the back wall"]
        assert seat.how == "bearing" and seat.clamp == pytest.approx(CLAMP_SEAT, abs=0.02)
        assert seat.clamp == pytest.approx(LT.N_CLAMP / G.knob_seat_area())
        wall = by[f"{g} grip: back wall, from the knob nut to each tie screw"]
        assert max(seat.clamp, wall.clamp) <= WALL_SHARE * LT.LIMIT_CLAMP, g
    top = max(clamp, key=lambda r: r.clamp)
    assert top.member == "lower grip: back wall, from the knob nut to each tie screw" and top.clamp == pytest.approx(6.84, abs=0.05)


def test_no_member_the_steel_bears_on_is_pulled_across_its_layers(rows):
    """Requirement 42. The loop closes through the bolt and the tie screws; the printed members
    between them (back wall, fixed jaw, loose jaw, the nuts' and washers' seats) are bent or
    pressed in their layers. Each back wall still bends between the knob nut and the tie screws: with
    the floor's help (the FE's share) it stays under 7 MPa, taken alone it would be over 10. The
    printed U beside the tie screws is the one member loaded across its layers, on the lower grip's
    neck where it leaves the channel's floor: it carries what the tie screws leave, 1 MPa or less
    there; without the tie screws it would be over the limit."""
    clamp = [r for r in rows if r.clamp is not None]
    pulled = [r for r in clamp if r.layers == "across" and r.how in ("bending", "tension")]
    assert [r.member for r in pulled] == ["lower grip: printed U, neck at the back wall's root"]
    (neck,) = pulled
    assert LT.LOOP_BYPASS in neck.member and neck.clamp <= NECK_MAX and neck.alone > LT.LIMIT_CLAMP
    by = {r.member: r for r in rows}
    for g in ("upper", "lower"):
        wall = by[f"{g} grip: back wall, from the knob nut to each tie screw"]
        assert wall.how == "bending" and wall.layers == "in" and wall.clamp <= WALL_SHARE * LT.LIMIT_CLAMP
        assert wall.alone > LT.LIMIT_CLAMP
    floor = by["upper grip: printed U, floor through the cell screws' counterbores"]      # bent in its layers
    assert floor.layers == "in" and floor.clamp <= 2.5 and floor.alone >= 2 * LT.LIMIT_CLAMP
    assert [r for r in rows if LT.LOOP_BYPASS in r.member] == [floor, neck]


# --- requirements 43, 44: the load train at stall and under the held load -------------------------------
MEMBERS = ["back wall", "printed U", "loose jaw", "fixed jaw", "floor", "shoulder", "upper grip: the pad", "seat", "plate between",
           "belt ear", "belt clamp", "saddle: the pad", "cheek", "strap", "top plate", "motor plate", "motor bracket",
           "idler bracket"]


def test_the_structure_table_covers_every_printed_member_of_the_loops_and_slices_each_from_its_solid(rows):
    """Requirements 43 (overload) and 44 (creep)."""
    names = [r.member for r in rows]
    assert len(names) == len(set(names)) == 33
    for m in MEMBERS:
        assert any(m in n for n in names), m
    assert {r.part for r in rows} == {"upper_grip", "carriage_plate", "grip_jaw", "belt_clamp", "cell_plate",
                                      "top_plate_nx", "motor_plate", "motor_bracket", "idler_bracket"}
    assert all(r.part in parts.PRINT_UP and r.layers in ("in", "across") and "A " in r.section for r in rows)
    # 'across' is told from each part's print orientation
    assert LT.layer(parts.PRINT_UP["cell_plate"], "y") == "across" and LT.layer(parts.PRINT_UP["cell_plate"], "x") == "in"
    assert LT.layer(parts.PRINT_UP["carriage_plate"], "z") == "across" and LT.layer(parts.PRINT_UP["top_plate_nx"], "z") == "in"


def test_the_stall_force_is_the_motors_holding_torque_at_the_belt():
    """Requirement 43 (overload)."""
    assert LT.F_STALL == pytest.approx(P.NEMA_HOLD_NM / (P.PULLEY_PD / 2000), rel=1e-9) == pytest.approx(70.7, abs=0.1)
    assert (P.DRIVER_RUN_A, P.DRIVER_PEAK_A) == (0.5, 0.7)                       # the TB6600 row the design specifies
    assert LT.F_STALL_SET == pytest.approx(29.5, abs=0.1) and LT.F_TEST == 10.0 and LT.N_CLAMP == 400.0
    # the slack span stays taut at stall on the highest row the README allows (1.0 A / 1.2 A peak)
    assert LT.F_STALL_TOP == pytest.approx(LT.F_STALL * 1.2 / P.NEMA_RATED_A) == pytest.approx(50.5, abs=0.1)
    assert LT.BELT_PRETENSION == P.BELT_PRETENSION >= LT.F_STALL_TOP * 0.45
    lo, hi = P.NEMA_KT_RANGE                                                     # requirement 43's torque per amp
    assert (lo, hi) == (0.235, 0.27) and lo <= P.NEMA_HOLD_NM / P.NEMA_RATED_A <= hi


def test_nothing_printed_is_over_a_third_of_its_strength_at_the_motors_stall_force(rows):
    """Requirement 43, at the rated-current stall force (71 N); the specified 0.7 A peak gives
    29 N. 15 MPa where the stress runs in the layers, 7 MPa where it pulls or shears them apart."""
    stall = [r for r in rows if r.stall is not None]
    assert len(stall) == 21
    assert [r.member for r in stall if "stall" in r.over()] == []
    assert max(r.stall / LT.LIMIT_STALL[r.layers] for r in stall) <= 0.5         # nothing is past half its limit
    # the 10 kg cell: its safe overload is 1.5 times the stall at rated current
    assert LT.CELL_SAFE_OVERLOAD == 1.2 and LT.CELL_FULL_SCALE * LT.CELL_SAFE_OVERLOAD >= 1.5 * LT.F_STALL
    two_kg = 2.0 * 9.80665
    # a 2 kg cell: at 150 % of its full scale at the specified row, past it at any higher one
    assert two_kg < LT.F_STALL_SET == pytest.approx(1.5 * two_kg, rel=0.01) and 1.5 * two_kg < LT.F_STALL_TOP


def test_under_a_held_10_n_no_printed_member_is_over_1_mpa(rows):
    """Requirement 44. Drive members carry the belt's pretension as well as the test load."""
    held = [r for r in rows if r.creep is not None]
    assert len(held) == 21
    assert [r.member for r in held if "creep" in r.over()] == []
    by = {r.member: r for r in held}
    strap = by["saddle: the strap where it leaves the arm's flat"]
    assert strap.creep <= 0.6 and strap.alone <= 0.8 * LT.LIMIT_CREEP           # inside the limit even as a bare cantilever
    assert by["motor plate: between the motor's screws and its own"].creep <= 0.8


def test_the_metal_in_the_loops_is_far_inside_its_yield(L):
    """Requirements 42 (clamp loop in steel) and 43 (overload)."""
    for name, mpa, limit, _ in LT.metal_rows(L):
        assert mpa <= limit / 3, name


def test_the_joints_that_hold_by_friction_hold_twice_the_stall_load(L):
    """The belt's pull on both brackets and the arm's tie runs along a slot: only the screws'
    clamp holds it. At a hand-tight preload each still holds over twice, and both drive brackets
    over six times. The motor plate does not rest on friction alone: the belt pulls its lug up
    against the head of the tension screw, which ends in a nut under the bracket's floor.

    Requirement 43 (overload)."""
    fj = LT.friction_joints(L)
    assert len(fj) == 5 and all(has >= 2.0 * need for _, need, has in fj)
    by = {n.split(" (")[0]: has / need for n, need, has in fj}
    assert by["motor bracket on the column"] >= 6.0 and by["idler bracket on the column"] >= 6.0
    (tension,) = [f for f in LT.D.motor_plate().fasteners if f.size == "M3" and f.nut_at is not None]
    assert tension.dir == (0, 0, -1) and tension.head[2] == pytest.approx(LT.D.tension_head_z())     # down from the lug's top
    assert 0.0 <= LT.D.tension_nut_z() - (tension.head[2] - tension.nut_at) <= 0.3                   # into the nut under the floor


# --- requirement 45: the stiffness budget ---------------------------------------------------------------
TERMS = ["belt, idler to carriage", "load cell", "guide block, tilting", "column, bending between the carriage and the arm",
         "arm on the column, the joint", "arm, bending", "saddle on the arm", "carriage seat, cantilever",
         "carriage plate on the guide block", "upper grip floor and its screw seats", "idler shaft and bearings"]


def test_the_budget_lists_every_member_between_the_jaws(L):
    """Requirement 45 (stiffness budget)."""
    for cz in _heights(L).values():
        ts = LT.compliance(L, cz)
        assert [t.name for t in ts] == TERMS and all(t.um > 0 for t in ts)
        assert LT.budget(L, cz)[0] == pytest.approx(sum(t.um for t in ts))
        lo, hi = LT.budget(L, cz)[1:]
        assert lo < LT.budget(L, cz)[0] < hi


def test_the_belt_is_reported_by_height_and_only_the_span_above_the_carriage_is_unseen(L):
    """Both belt ends are clamped on the carriage, so the pull divides between the span down to
    the motor and the path up over the idler. The encoder on the idler misses only the stretch
    of the span above, under its share: nothing at either end of the travel, most in the middle.

    Requirement 45 (stiffness budget)."""
    h = _heights(L)
    give = {k: 1000 * LT.belt_give(z) for k, z in h.items()}
    assert give["mid"] > give["bottom"] > 0 and give["mid"] > give["top"] > 0
    below, above, rest = LT.belt_spans(h["mid"])
    assert give["mid"] == pytest.approx(1000 * below * above / (LT.BELT_EA * (below + above + rest)))
    assert below + above == pytest.approx(P.IDLER_Z - P.MOTOR_Z - 2 * P.PLATE_HALF_Z)
    assert max(1000 * LT.belt_give(L.soft_lo + i * L.soft_travel / 40) for i in range(41)) <= 3.0
    # counted in motor steps instead, the whole loop's give is unseen: over the 10 um/N on its own at the top
    assert 1000 * LT.belt_give(h["top"], seen_from="motor") > 10.0 > 4 * give["mid"] / 1.2


def test_the_budget_sums_to_under_12_um_per_n_at_its_worst_height_and_bought_parts_make_most_of_it(L):
    """Requirements 4 and 45: 12 um/N raw. The three large terms are bought: the cell (3.1), the
    guide block's tilt under an 80 mm overhang (2.9, the least certain) and the belt (2.7 at mid
    travel). The margin is a few percent; the dummy calibration is what the results rest on."""
    h = _heights(L)
    sums = {k: LT.budget(L, z)[0] for k, z in h.items()}
    zw = LT.worst_height(L)
    worst = LT.budget(L, zw)[0]
    assert sums["top"] <= 9.5 < sums["bottom"] < sums["mid"] <= worst
    assert LT.RAW_LIMIT == 12.0 and 11.0 <= worst <= LT.RAW_LIMIT
    assert h["bottom"] < zw < h["mid"]
    by = {t.name: t for t in LT.compliance(L, zw)}
    big = sorted(by.values(), key=lambda t: -t.um)[:3]
    assert [t.name for t in big] == ["load cell", "guide block, tilting", "belt, idler to carriage"]
    assert sum(t.um for t in big) >= 0.7 * worst
    # with the soft end of every named range it is far out: the raw figure is an estimate until measured
    lo, hi = LT.budget(L, zw)[1:]
    assert lo <= 10.0 and hi >= 15.0
    # a 2 kg cell of the same body gives five times the 10 kg cell's 3.1 um/N on its own
    assert 5 * by["load cell"].um > LT.RAW_LIMIT


def test_the_column_and_arm_are_the_measured_section_and_the_photos_tolerance_moves_the_budget_little(L):
    """The profile's walls come from a photo taken off square. The budget carries the section as
    modelled and with every wall 0.2 thinner: the difference is a tenth of a micron per newton.

    Requirements 35 (bought parts) and 45 (stiffness budget)."""
    secs = LT.extrusion_sections()
    area, inertia = secs["model"]
    assert area == pytest.approx(V.section_area(), rel=1e-6)
    assert area * 2.70e-3 == pytest.approx(P.EXT_KG_PER_M, abs=0.01)             # the same section the tipping model weighs
    assert 7.5e4 <= inertia <= 8.5e4
    thin_a, thin_i = secs["thin"]
    assert thin_a < 500.0 <= area                                                # thinner than the photo's own lower bound
    assert 0.88 <= thin_i / inertia < 1.0
    assert P.EXT_WALL == 1.7 and P.SLOT_SKIN == 2.1 and P.EXT_WEB == 2.05        # the section as measured
    col = [t for t in LT.compliance(L, L.soft_lo) if t.name.startswith("column")][0]
    assert col.hi - col.lo <= 0.15 and col.hi == pytest.approx(col.um * inertia / thin_i)


# --- requirement 46: the carriage holds itself up ------------------------------------------------------
def test_the_carriage_weighs_less_than_the_motors_detent_force_at_the_belt_but_not_if_printed_solid():
    """Volumes times densities: prints at the README's 4 walls and 40 % infill, the MGN12H
    block at its catalogue weight. 11.5 % in hand at a 15 mN.m detent (the aim is 15 %): a
    carriage printed solid would fall.

    Requirement 46 (holds position)."""
    w = LT.carriage_weight()
    assert set(w["grams"]) == {"mgn_carriage", "carriage_plate", "belt_clamp", "lower_jaw", "lower_knob", "lower_washers",
                               "lower_pins", "screws and nuts"}
    assert w["detent"] == pytest.approx(LT.DETENT_NM / (P.PULLEY_PD / 2000)) == pytest.approx(2.36, abs=0.01)
    assert w["weight"] == pytest.approx(w["total_g"] * 9.80665e-3) and w["total_g"] == pytest.approx(212.7, abs=0.3)
    assert w["weight"] <= 0.89 * w["detent"] and w["detent"] < w["solid_weight"]
    assert 0.93 <= w["fill_limit"] <= 0.96
    import vitamins_plinth as VP
    assert LT.MGN_BLOCK_G == pytest.approx(VP.MASS_KG["mgn_carriage"] * 1000) == pytest.approx(54.0)
    cp = parts.MOVING_MODULE.moving_parts_at_zero()["carriage_plate"]
    assert LT.print_fill(cp) < w["fill_limit"] and w["grams"]["carriage_plate"] == pytest.approx(
        cp.volume * 1.27e-3 * LT.print_fill(cp))


# --- requirement 47: nothing loosens --------------------------------------------------------------------
def test_every_screw_in_the_load_train_ends_in_a_steel_nut_a_t_nut_or_a_bought_parts_own_thread(L):
    """None ends in plastic. Into the extrusion: a T-nut, fully engaged. Elsewhere: a steel nut
    with the thread right through it, except the screws into the guide block, the load cell,
    the motor and the encoder, which use those parts' own tapped holes: at least a diameter, but
    the encoder's, which take params.ENC_FACE_THREAD. Its holes' depth is on no maker's drawing,
    so its face screws go no deeper than that; they carry the encoder and the coupler's drag only.

    Requirement 47 (nothing loosens)."""
    owners, bought, lists = LT.train_fasteners(L, L.soft_hi)
    found = LT.anchors(owners, bought, lists)
    assert len(found) == sum(len(v) for v in lists.values()) == 73
    assert [a for a in found if a[3] is None] == []
    kinds = {a[3] for a in found}
    assert kinds == {"T-nut", "steel nut"} | set(LT.TAPPED.values())
    for owner, size, length, what, thread in found:
        if what == "T-nut":
            assert thread == pytest.approx(P.TNUT_ENGAGE[size]), (owner, size)
        elif what == "steel nut":                            # the knob bolts' are thin square nuts, the rest hex
            assert thread == pytest.approx(P.KNOB_NUT_H if size == P.GRIP_SCREW else P.NUT_H[size]), (owner, size)
        elif what == LT.TAPPED["encoder"]:
            assert thread == pytest.approx(P.ENC_FACE_THREAD, abs=0.01), (owner, size, thread)
        else:
            assert thread >= float(size[1:]) - 0.05, (owner, size, what, thread)
        assert length in HW.STOCK_LEN, (owner, size, length)
    own = {(a[0], a[3]) for a in found if a[3] in LT.TAPPED.values()}
    assert own == {("carriage_plate", LT.TAPPED["mgn_carriage"]), ("upper_grip", LT.TAPPED["load_cell"]),
                   ("cell_plate", LT.TAPPED["load_cell"]), ("motor_plate", LT.TAPPED["motor"]),
                   ("encoder_ring", LT.TAPPED["encoder"])}
    assert {a[3] for a in found if a[0] == "rail"} == {"T-nut"} and len(lists["rail"]) == 24


def test_a_screw_that_ended_in_plastic_would_be_named(L):
    """Requirement 47 (nothing loosens)."""
    owners, bought, lists = LT.train_fasteners(L, L.soft_hi)
    f = [f for f in lists["upper_grip"] if f.size == "M4"][0]
    stray = replace(f, head=(f.head[0] + 12.0, f.head[1], f.head[2]))            # beside the cell, into the grip's own floor
    (a,) = LT.anchors(owners, bought, {"upper_grip": [stray]})
    assert a[3] is None and a[4] == 0.0


# --- the extrusion as the photo gives it -------------------------------------------------------------


def test_the_load_trains_t_nut_screws_hold_over_the_lip_the_photo_gives_and_none_counts_on_the_slots_depth(L):
    """Every screw into the extrusion engages the thread its T-nut needs at either end of the
    measured lip, and ends inside the depth the photo shows open: the arm bracket's two are M5 x 16.

    Requirements 35 (bought parts) and 47 (nothing loosens)."""
    _, _, lists = LT.train_fasteners(L, L.soft_hi)
    deep = []
    for owner, fs in lists.items():
        for f in fs:
            if f.entry is None:
                continue
            past = f.length - math.dist(f.head, f.entry)
            assert all(past - (lip + 0.3) >= P.TNUT_ENGAGE[f.size] - 1e-9 for lip in LIP_MEASURED), (owner, past)
            assert past < P.SLOT_DEPTH
            if past > SLOT_SEEN_OPEN:
                deep.append((owner, round(past, 1)))
    assert LIP_MEASURED[0] <= P.SLOT_LIP <= LIP_MEASURED[1]
    assert deep == [], "a screw counts on the slot's unverified depth"
    assert HW.tnut_length(P.BRACKET_T) == 16.0 and {f.length for f in lists["arm_bracket"]} == {16.0}


# --- the tables --------------------------------------------------------------------------------------
def test_the_requirements_this_model_does_not_meet_are_the_ones_listed(L):
    """The verdicts are decided from the model, not written by hand.

    Requirements 36 to 47."""
    verdicts = {req: v for req, v, _ in LT.standing(L)}
    assert list(verdicts) == [str(n) for n in range(36, 48)]
    assert {r for r, v in verdicts.items() if v == "not met"} == set(NOT_MET)
    assert {r for r, v in verdicts.items() if v == "measure"} == {"40"}
    for key, why in NOT_MET.items():
        print(f"NOT MET {key}: {why}")


def _doc() -> str:
    return (Path(__file__).parent / "docs" / "loadtrain.md").read_text()


def _block(text: str, begin: str, end: str) -> str:
    return text[text.index(begin) + len(begin):text.index(end)].strip()


def test_the_docs_tables_are_the_ones_this_model_prints(L):
    """docs/loadtrain.md carries its tables between markers; they are generated, not copied.
    If this fails, the model changed: run `.venv/bin/python loadtrain.py` and read the diff.

    Requirements 38 (every joint located) and 45 (stiffness budget)."""
    report, standing = LT.report(L), LT.standing_table(L)
    print("\n" + standing + "\n" + report)
    text = _doc()
    assert _block(text, LT.BEGIN_STANDING, LT.END_STANDING) == standing.strip()
    assert _block(text, LT.BEGIN, LT.END) == report.strip()


def test_the_docs_prose_quotes_the_models_numbers(L, rows):
    """The hand-written half of the doc (what fails, what is marginal) names numbers too. Each
    is formatted from the model here and must be found there.

    Requirements 43 (overload), 44 (creep) and 45 (stiffness budget)."""
    text = _doc()
    prose = text[:text.index(LT.BEGIN_STANDING)] + text[text.index(LT.END_STANDING):text.index(LT.BEGIN)]
    by = {r.member: r for r in rows}
    seats = [by[f"{g} grip: knob nut on its seat in the back wall"] for g in ("upper", "lower")]
    walls = [by[f"{g} grip: back wall, from the knob nut to each tie screw"] for g in ("upper", "lower")]
    assert seats[0].clamp == pytest.approx(seats[1].clamp)                       # the prose gives one figure for both
    neck = by["lower grip: printed U, neck at the back wall's root"]
    strap = by["saddle: the strap where it leaves the arm's flat"]
    motor = by["motor plate: between the motor's screws and its own"]
    zw = LT.worst_height(L)
    terms = {t.name: t for t in LT.compliance(L, (L.soft_lo + L.soft_hi) / 2)}
    w = LT.carriage_weight()
    fj = [has / need for _, need, has in LT.friction_joints(L)]
    jp = LT.jaw_play()
    quoted = [
        f"{seats[0].clamp:.1f} MPa in both grips at {LT.N_CLAMP:.0f} N", f"{100 * seats[1].clamp / LT.LIMIT_CLAMP:.0f} % of the limit",
        f"{walls[0].clamp:.1f} MPa (upper) and {walls[1].clamp:.1f} MPa (lower)",
        f"{walls[0].alone:.1f} and {walls[1].alone:.1f}",
        f"{100 * walls[1].clamp / LT.LIMIT_CLAMP:.0f} %", f"{neck.clamp:.2f} MPa across its layers",
        f"{neck.alone:.0f} MPa without the tie screws", f"{jp['tilt']:.2f}°",
        f"{LT.budget(L, zw)[0]:.1f} µm/N", f"the load cell, {terms['load cell'].um:.1f}",
        f"the guide block tilting, {terms['guide block, tilting'].um:.1f}",
        f"({terms['guide block, tilting'].lo:.1f} to {terms['guide block, tilting'].hi:.1f})",
        f"the belt, {terms['belt, idler to carriage'].um:.1f} at mid travel",
        f"{100 * (1 - w['weight'] / w['detent']):.1f} % in hand", f"under {w['fill_limit'] * w['printed_solid_g']:.0f} g",
        f"Saddle strap, {strap.creep:.2f} MPa held", f"it would be {strap.alone:.2f}",
        f"Motor plate, {motor.creep:.2f} MPa held",
        f"{min(fj):.1f} to {max(fj):.1f} times", f"{LT.F_STALL_SET:.0f} N at the specified",
        f"{100 * LT.FE_ROD_SHARE['upper']:.0f} % upper, {100 * LT.FE_ROD_SHARE['lower']:.0f} % lower",
    ]
    missing = [q for q in quoted if q not in prose]
    assert missing == [], "docs/loadtrain.md's prose is out of date"
    assert all(f"requirement {k}" in prose.lower() for k in NOT_MET)
