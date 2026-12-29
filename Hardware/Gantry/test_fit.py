"""The geometry, not the drawings, decides whether the machine works and prints.

Generic checks over every part the modules contribute (parts.PRINT_UP, printed_parts(),
static_parts(), every .fasteners list), so new parts are covered without touching this
file. Area-specific checks live with their package: test_endstops.py, test_grips.py,
test_top.py, test_console.py.

    .venv/bin/pytest -q
"""

import math
import sys
from collections import Counter
from dataclasses import fields
from pathlib import Path

import pytest
from build123d import Cylinder, GeomType, Pos
from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.BRepTools import BRepTools

import assembly as A
import geom
import hardware as HW
import params as P
import parts
import render
import vitamins as V
from conftest import FIRST_LAYER, LIP_MEASURED, SEATED, SLOT_SEEN_OPEN, STANCE

sys.path.insert(0, str(Path(__file__).resolve().parent / "tools"))
import printcheck  # noqa: E402
import printrules  # noqa: E402


# Render materials that are prints (anything else is bought: aluminium, steel, boards...).
# Yellow is not one of them: the only yellow part is the bought E-stop legend.
PRINTED_KINDS = {"printed", "accent"}


def _printed(d: dict) -> dict:
    """The printed parts of an assembly dict, by name: whatever has a print orientation or
    renders in a printed material. New modules are picked up through parts.PRINT_UP/KIND."""
    return {k: v for k, v in d.items() if k in parts.PRINT_UP or render.kind(k) in PRINTED_KINDS}


# --- fit ---------------------------------------------------------------------------------
def test_nothing_static_overlaps(statics):
    """Requirement 25 (clearances)."""
    assert A.clashes(statics, statics) == []


def test_soft_travel_covers_the_strain_length(L):
    """Requirement 2 (travel)."""
    assert L.soft_travel >= P.TRAVEL_REQUIRED


@pytest.mark.parametrize("frac", [0.0, 0.25, 0.5, 0.75, 1.0])
def test_the_carriage_runs_its_whole_travel_clear_of_everything(statics, L, frac):
    """Requirement 25 (clearances)."""
    cz = L.soft_lo + frac * L.soft_travel
    stat = {k: v for k, v in statics.items() if not k.startswith("switch")}
    assert A.clashes(A.moving_parts(cz), stat) == []


def test_the_rail_carries_the_carriage_at_both_hard_stops_whichever_length_is_bought(L):
    """The rail is set by its top end, so the shorter of the two lengths sold loses its bottom.

    Requirements 2 (travel) and 71 (bought from McMaster-Carr or Digi-Key)."""
    for length in P.RAIL_LENGTHS:
        assert L.hard_lo - P.CAR_L / 2 >= P.RAIL_TOP_Z - length
        assert L.hard_hi + P.CAR_L / 2 <= P.RAIL_TOP_Z


def test_the_belt_runs_clear_of_the_brackets_and_carriage_body(L):
    """Requirement 25 (clearances)."""
    for cz in (L.soft_lo, L.soft_hi):
        belt = {"belt": V.belt(cz)}
        others = {k: v for k, v in (A.static_parts(L) | A.moving_parts(cz)).items()
                  if k in ("motor_bracket", "idler_bracket", "carriage_plate", "column", "rail", "mgn_carriage")}
        assert A.clashes(belt, others) == []


def _gap(L, cz):
    return L.upper_jaw_z0 - (cz + P.SEAT_TOP + P.JAW_H)


def test_the_jaws_never_touch_even_at_the_hard_stop_and_open_by_the_soft_travel(L):
    """Requirements 2 (travel) and 25 (clearances)."""
    assert _gap(L, L.hard_hi) == pytest.approx(P.JAW_CLEAR, abs=1e-6)
    assert _gap(L, L.soft_hi) <= 16.0
    assert _gap(L, L.soft_lo) - _gap(L, L.soft_hi) == pytest.approx(L.soft_travel)


def test_both_grips_clamp_on_one_load_line(L):
    """Requirement 36 (one load line)."""
    lo = A.moving_parts(L.soft_hi)["lower_jaw"].bounding_box()
    up = A.static_parts(L)["upper_jaw"].bounding_box()
    assert (lo.min.X, lo.max.X, lo.min.Y, lo.max.Y) == pytest.approx((up.min.X, up.max.X, up.min.Y, up.max.Y))
    a, b = V.cell_holes("free")
    assert (a + b) / 2 == pytest.approx(P.LOAD_Y)


def test_every_nut_sits_in_its_trap(L):
    """Requirement 19 (no inserts, no tapping)."""
    mov = A.moving_parts(L.soft_hi)
    stat = A.static_parts(L)
    printed = _printed(mov | stat)
    fs = A.moving_fasteners(L.soft_hi) + A.static_fasteners(stat)
    nuts = [HW.nut(f) for f in fs if f.nut_at is not None]
    assert len(nuts) >= 10
    for n in nuts:
        assert [k for k, v in printed.items() if (n & v).volume > 0.05] == []


# --- the extrusion, as measured ------------------------------------------------------------
# Riley's photo of the profile's end was not taken square-on: the camera was about 5 degrees
# off. docs/extrusion.md squares the image up before anything is measured; what is left is a
# band for each feature, not a number. The model has to sit inside each band, and every screw
# and T-nut has to work at both ends of it.
EXTRUSIONS = ("column", "arm", "xbeam", "spoke_f", "spoke_r")
ALU_G_PER_MM3 = 2.70e-3
OUTSIDE_MEASURED = (39.5, 40.4)     # by the coin
CORNER_R_MEASURED = (4.4, 4.6)
SLOT_OPEN_MEASURED = (8.0, 8.3)     # the four mouths, between the hook tips
HOOK_MEASURED = (2.6, 2.9)
CAVITY_MEASURED = (20.1, 20.3)      # behind the hooks
CHAMBER_WALL_MEASURED = (1.6, 1.8)
AREA_MEASURED = (500.0, 530.0)      # mm2 of aluminium, by pixel count
CAVITY_TAPER = (8.5, 37.10, 2.00)   # below 8.5 deep the webs close the cavity in: width = 37.10 - 2.00 x depth


def cavity_width(depth: float, cavity: float = CAVITY_MEASURED[0]) -> float:
    """The slot's cavity across at `depth` from the face, as docs/extrusion.md measures it: the
    chamber walls' width down to CAVITY_TAPER[0], then the webs closing it at 1.0 a side per mm."""
    deep, at0, per = CAVITY_TAPER
    return cavity if depth <= deep else min(cavity, at0 - per * depth)
DEEP_SCREWS = ()                    # the parts whose screws run deeper than that: none


def test_the_modelled_section_weighs_what_params_says():
    """The tipping model weighs the extrusions by their solids, so the section's area and
    params.EXT_KG_PER_M are one number written twice.

    Requirements 13 (tipping) and 16 (size)."""
    assert V.section_area() * ALU_G_PER_MM3 == pytest.approx(P.EXT_KG_PER_M, rel=0.02)
    assert AREA_MEASURED[0] <= V.section_area() <= AREA_MEASURED[1]


def test_the_model_lies_inside_every_band_measured_on_the_squared_up_photo():
    """Requirement 35 (bought parts)."""
    for value, (lo, hi) in ((P.EXT, OUTSIDE_MEASURED), (P.EXT_R, CORNER_R_MEASURED),
                            (P.SLOT_OPEN, SLOT_OPEN_MEASURED), (P.SLOT_LIP, LIP_MEASURED),
                            (P.SLOT_HOOK_W, HOOK_MEASURED), (P.SLOT_CAVITY_W, CAVITY_MEASURED),
                            (P.EXT_WALL, CHAMBER_WALL_MEASURED)):
        assert lo <= value <= hi, (value, lo, hi)
    assert P.SLOT_OFFSET == 0.0                              # one slot, centred on each face
    assert P.FLAT_HALF == pytest.approx(P.HALF - P.EXT_R)    # a face is flat only this far from its centre line


def test_the_section_is_the_light_profile_hooked_lips_hollow_corners_round_edges():
    """Probes on a slice of the modelled extrusion: where the photo shows aluminium there is
    aluminium, and where it shows air there is air. The centre (hidden by the coin) is not
    probed: nothing locates on it.

    Requirement 35 (bought parts)."""
    col = V.column(10.0)
    h, w, lip, hook, g = P.HALF, P.SLOT_OPEN / 2, P.SLOT_LIP, P.SLOT_HOOK_W, 0.05

    def filled(x0, x1, y0, y1) -> float:
        b = geom.box(x0, x1, y0, y1, 2.0, 8.0)
        return (col & b).volume / b.volume

    c = h - P.EXT_WALL - P.CORNER_CAVITY / 2                 # a corner chamber's centre: 15.05
    assert c == pytest.approx(15.05)
    for sx in (-1, 1):
        for sy in (-1, 1):
            assert filled(*sorted((sx * (h - 1.0), sx * h)), *sorted((sy * (h - 1.0), sy * h))) < 1e-6     # the R4.5 corner
            r = P.CORNER_CAVITY / 2 - g
            assert filled(sx * c - r, sx * c + r, sy * c - r, sy * c + r) < 1e-6                          # the chamber
    for rot in range(4):                                     # the same slot on all four faces
        def on_face(x0, x1, d0, d1, rot=rot):
            """A box across x0..x1 and d0..d1 below the face, turned onto face `rot`."""
            ya, yb = h - d1, h - d0
            return [(x0, x1, ya, yb), (ya, yb, -x1, -x0), (-x1, -x0, -yb, -ya), (-yb, -ya, x0, x1)][rot]
        assert filled(*on_face(-w + g, w - g, 0.0, lip + 3.0)) < 1e-6                 # the mouth
        for s in (-1, 1):
            x0, x1 = sorted((s * (w + g), s * (w + hook - g)))
            assert filled(*on_face(x0, x1, g, lip - g)) > 1 - 1e-6                    # a hook, face to its underside
            assert filled(*on_face(x0, x1, lip + g, lip + 3.0)) < 1e-6                # air under it: where the T-nut sits
            x0, x1 = sorted((s * (w + hook + g), s * (P.SLOT_CAVITY_W / 2 - g)))
            assert filled(*on_face(x0, x1, P.SLOT_SKIN + g, lip + 3.0)) < 1e-6        # the cavity beside it
            assert filled(*on_face(x0, x1, g, P.SLOT_SKIN - g)) > 1 - 1e-6            # the face skin over the cavity
            x0, x1 = sorted((s * (w + g), s * (P.FLAT_HALF - g)))
            assert filled(*on_face(x0, x1, 0.0, 0.5)) > 1 - 1e-6                      # the flat, mouth to corner


def test_a_t_nut_bears_on_both_hooks_and_fits_the_measured_cavity_at_either_end_of_the_bands():
    """The nut bears only on the two hooks. It must overlap each by at least 1 mm with the
    widest mouth measured, touch nothing but the hooks where it reaches past them (the face skin
    over the cavity stands clear of its top), and at every depth it reaches, with its shoulder
    0.3 under the deepest lip, keep 0.5 a side inside the narrowest cavity where the webs close
    it in: the M5 hammer nut, the roll-in nut and the rail's 13179, whose wings taper to a V
    and whose neck drops into the narrowest mouth.

    Requirements 19 (no inserts, no tapping) and 35 (bought parts)."""
    _, wings, _ = P.TNUT_M3
    neck, _ = P.TNUT_M3_NECK
    nuts = {"hammer": (P.TNUT, lambda z: P.TNUT[1]), "roll-in": (P.ROLL_IN_TNUT, lambda z: P.ROLL_IN_TNUT[1]),
            "13179": (P.TNUT_M3, lambda z: wings - 2 * z)}                  # the V's 45 degree flanks from the shoulder
    assert HW.tnut_size(A.rail_fasteners()[0]) == P.TNUT_M3
    assert neck <= SLOT_OPEN_MEASURED[0]                                    # the neck into the narrowest mouth
    for name, ((_, across, t), width) in nuts.items():
        assert across >= 11.0, name                                         # a 40-series nut: a 2020 nut would pull through
        assert (across - SLOT_OPEN_MEASURED[1]) / 2 >= 1.0, name
        if across / 2 > SLOT_OPEN_MEASURED[0] / 2 + HOOK_MEASURED[0]:
            assert LIP_MEASURED[0] - P.SLOT_SKIN >= 1.0                    # past the hooks: air over the nut, under the skin
        for lip in LIP_MEASURED:
            for i in range(41):
                z = t * i / 40                                              # below the shoulder
                assert width(z) <= cavity_width(lip + 0.3 + z) - 1.0, (name, lip, z)


# --- fasteners: everything meets the 4040 through T-nuts, nothing is tapped ---------------
@pytest.fixture(scope="module")
def fasteners(statics):
    return A.static_fasteners(statics)


def test_every_frame_screw_has_a_t_nut_and_every_t_nut_sits_in_a_slot(statics, fasteners):
    """Each T-nut lies in a slot cavity of the real section: it cuts no aluminium (hooks,
    skins, chamber walls) and it is inside one extrusion's envelope.

    Requirement 19 (no inserts, no tapping)."""
    frame = [f for f in fasteners if f.entry is not None]
    assert len(frame) >= 60
    assert [k for k in EXTRUSIONS if k not in statics] == []
    for f in frame:
        nut = HW.tnut(f)
        hits = [k for k in EXTRUSIONS if (nut & statics[k]).volume > 1e-3]
        inside = [k for k in EXTRUSIONS if nut.bounding_box().within(statics[k].bounding_box())]
        assert hits == [] and inside, (f, hits, inside)


def test_every_screw_into_the_extrusion_enters_at_a_slot_mouth_on_the_faces_centre_line(statics, fasteners):
    """Entry points lie on a face of one extrusion, within the narrowest mouth measured less
    the shank: one centred slot per face, and nothing counts on a second slot.

    Requirement 19 (no inserts, no tapping)."""
    for f in [f for f in fasteners if f.entry is not None]:
        k = [abs(v) for v in f.dir].index(1)
        hit = []
        for name in EXTRUSIONS:
            bb = statics[name].bounding_box()
            lo, hi = tuple(bb.min), tuple(bb.max)
            face = hi[k] if f.dir[k] < 0 else lo[k]
            if abs(f.entry[k] - face) > 1e-3:
                continue
            j = "xyz".index(f.slot)
            across = [i for i in range(3) if i not in (k, j)][0]
            if j != max(range(3), key=lambda i: hi[i] - lo[i]) or not lo[j] - 1e-6 <= f.entry[j] <= hi[j] + 1e-6:
                continue                                     # the slot runs along the extrusion, and the screw is on it
            off = abs(f.entry[across] - (lo[across] + hi[across]) / 2)
            if off <= (SLOT_OPEN_MEASURED[0] - (P.CLR[f.size] - 0.5)) / 2:
                hit.append(name)
        assert hit, f


KEY_SIDE_CLEAR = 0.2                 # a printed key in the narrowest mouth measured, per side


def test_every_printed_key_in_a_slot_mouth_fits_the_narrowest_mouth_measured(statics):
    """The four mouths measure 8.0..8.3 and the model's is 8.1. A key cut to the model's mouth
    would jam in the narrowest one, so no print may lie in the last strip of the modelled
    mouth: between KEY_SIDE_CLEAR inside an 8.0 mouth and the modelled hook, down the lip.

    Requirements 35 (bought parts) and 38 (every joint located)."""
    printed = _printed(statics)
    boxes = {k: v.bounding_box() for k, v in printed.items()}
    inner, outer = SLOT_OPEN_MEASURED[0] / 2 - KEY_SIDE_CLEAR + 0.01, P.SLOT_OPEN / 2
    assert outer - inner > 0.1
    tight, keyed = [], set()
    for name in EXTRUSIONS:
        bb = statics[name].bounding_box()
        lo, hi = tuple(bb.min), tuple(bb.max)
        j = max(range(3), key=lambda i: hi[i] - lo[i])           # the slots run along the extrusion
        for k in (i for i in range(3) if i != j):                # each face normal...
            a = next(i for i in range(3) if i not in (j, k))     # ...and the direction across its slot
            mid = (lo[a] + hi[a]) / 2
            for face, into in ((lo[k], 1), (hi[k], -1)):
                for a0, a1, found in ((inner, outer, tight), (-outer, -inner, tight), (-1.0, 1.0, None)):
                    span = [None, None, None]
                    span[j] = (lo[j], hi[j])
                    span[k] = tuple(sorted((face + into * 0.2, face + into * (LIP_MEASURED[0] - 0.1))))
                    span[a] = (mid + a0, mid + a1)
                    strip = geom.box(*span[0], *span[1], *span[2])
                    sb = strip.bounding_box()
                    for part, pb in boxes.items():
                        if all(tuple(pb.min)[i] <= tuple(sb.max)[i] and tuple(pb.max)[i] >= tuple(sb.min)[i] for i in range(3)) \
                                and (strip & printed[part]).volume > 0.05:
                            if found is None:
                                keyed.add(part)                  # it has a key in this mouth: the check is looking at real keys
                            else:
                                found.append((part, name, "xyz"[k], face))
    assert tight == []
    assert SLOT_OPEN_MEASURED[0] - 2 * KEY_SIDE_CLEAR == pytest.approx(P.COVER_KEY[0])     # the keys are cut to it
    assert {"idler_bracket", "cell_plate", "cable_cover", "ds2_carrier", "endstop_esd_lo", "endstop_soft_lo",
            "endstop_soft_hi", "endstop_esd_hi"} <= keyed, keyed


def _engagement(f: HW.Fastener, lip: float | None = None) -> tuple[float, float]:
    """(thread in the T-nut, up to the thread it needs; tip depth past the extrusion face). The
    nut's near face sits 0.3 under the hooks (hardware.tnut), `lip` below the face."""
    lip = P.SLOT_LIP if lip is None else lip
    past_face = f.length - math.dist(f.head, f.entry)
    return min(past_face - (lip + 0.3), P.TNUT_ENGAGE[f.size]), past_face


def test_every_screw_into_the_extrusion_fully_engages_its_t_nut_and_stops_short_of_the_slot_floor(L, fasteners):
    """length - |head -> entry| must reach through the lip and the thread the T-nut needs, at the lip the
    model uses and at both ends of the band the photo gives, and its tip must stay inside the
    slot cavity (< SLOT_DEPTH past the face). Rail and carriage too.

    Requirements 19 (no inserts, no tapping) and 47 (nothing loosens)."""
    fs = fasteners + A.moving_fasteners(L.soft_hi)
    into = [f for f in fs if f.entry is not None]
    assert into
    bad = []
    for f in into:
        for lip in (P.SLOT_LIP, *LIP_MEASURED):
            engaged, past = _engagement(f, lip)
            if engaged < P.TNUT_ENGAGE[f.size] - 1e-6 or past >= P.SLOT_DEPTH:
                bad.append((f.size, f.length, tuple(round(v, 1) for v in f.head), lip, round(engaged, 2), round(past, 2)))
    assert bad == []


def test_no_screw_runs_deeper_than_the_photo_shows_the_slot_open(statics):
    """The coin hides the slot floor: the cavity is seen open to 10.5 mm and assumed open to
    SLOT_DEPTH. Every screw's tip stays inside what is seen: the ten through the extruded corner
    brackets' legs (four at the foot, the rear one cut, and the arm's) are M5 x 16, the length
    hardware.tnut_length picks.

    Requirements 19 (no inserts, no tapping) and 35 (bought parts)."""
    deep = set()
    for name, p in statics.items():
        for f in getattr(p, "fasteners", []):
            if f.entry is not None and _engagement(f)[1] > SLOT_SEEN_OPEN:
                deep.add(name)
                assert _engagement(f)[1] <= P.SLOT_DEPTH - 0.2 + 1e-6, (name, f)
    assert deep == set(DEEP_SCREWS) == set()
    brackets = ("bracket_px", "bracket_nx", "bracket_ny", "bracket_py", "arm_bracket")
    assert sorted(k for k in statics if "bracket" in k and k not in brackets and k not in parts.PRINT_UP) == []   # all bought
    for k in brackets:
        fs = statics[k].fasteners
        assert len(fs) == 2 and {f.length for f in fs} == {HW.tnut_length(P.BRACKET_T)} == {16.0}, k
        assert all(f.button_flange and f.entry is not None for f in fs), k
    assert all(_engagement(f)[1] <= SLOT_SEEN_OPEN for f in A.rail_fasteners())


def test_every_screw_into_the_extrusion_is_a_stock_length(L, fasteners):
    """Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    into = [f for f in fasteners + A.moving_fasteners(L.soft_hi) if f.entry is not None]
    odd = sorted({(f.size, f.length) for f in into if f.length not in HW.STOCK_LEN})
    assert odd == []


def _in_the_way(f, solids: dict) -> list:
    """The parts the drawn screw f runs into. One thing is not in its way: a single printed layer
    (params.SEAT_SKIN) left across its hole where a seat or a nut trap's ceiling would otherwise
    print as a rim in mid-air. The screw pierces it the first time it goes in. What is let
    through is that and no more: a disc of the shank's section, one layer thick along the screw."""
    sc = HW.screw(f)
    k = [abs(v) for v in f.dir].index(1)
    skin = math.pi / 4 * (P.CLR[f.size] - 0.5) ** 2 * P.SEAT_SKIN
    bad = []
    for name, part in solids.items():
        hit = sc & part
        if hit.volume <= 0.05:
            continue
        discs = hit.solids()
        one_layer = all(tuple(d.bounding_box().size)[k] <= P.SEAT_SKIN + 1e-3 and d.volume <= skin + 0.01 for d in discs)
        if not one_layer:
            bad.append((name, round(hit.volume, 2)))
    return bad


def test_frame_screws_pass_the_slot_mouths_and_their_parts_holes(statics, fasteners):
    """Requirement 19 (no inserts, no tapping)."""
    solid = _printed(statics) | {k: statics[k] for k in EXTRUSIONS if k in statics}
    for f in fasteners:
        assert _in_the_way(f, solid) == [], f


def test_the_carriage_screws_clear_their_holes(L):
    """Requirement 19 (no inserts, no tapping)."""
    mov = A.moving_parts(L.soft_hi)
    printed = _printed(mov)
    for f in A.moving_fasteners(L.soft_hi):
        assert _in_the_way(f, printed) == [], f


def test_a_screw_may_pierce_one_printed_layer_across_its_hole_and_nothing_thicker():
    """Requirements 17 (no supports) and 19 (no inserts, no tapping)."""
    f = HW.Fastener("M3", (0.0, 0.0, 10.0), (0, 0, -1), 10.0)
    block = geom.box(-5, 5, -5, 5, 0, 10) - geom.cyl_z(-1, 11, 0, 0, P.CLR["M3"])
    assert _in_the_way(f, {"clear": block}) == []
    assert _in_the_way(f, {"skin": block + geom.cyl_z(4.0, 4.0 + P.SEAT_SKIN, 0, 0, P.CLR["M3"])}) == []
    assert [n for n, _ in _in_the_way(f, {"two layers": block + geom.cyl_z(4.0, 4.0 + 2 * P.SEAT_SKIN, 0, 0, P.CLR["M3"])})] == ["two layers"]
    assert [n for n, _ in _in_the_way(f, {"tight": geom.box(-5, 5, -5, 5, 0, 10) - geom.cyl_z(-1, 11, 0, 0, 2.5)})] == ["tight"]


def test_moving_a_fastener_keeps_every_field_and_moves_its_t_nut_with_it():
    """Requirements 20 (reach, in the order it is built) and 71 (bought from McMaster-Carr or Digi-
    Key)."""
    f = HW.Fastener("M5", (1.0, 2.0, 3.0), (0, 1, 0), 16.0, entry=(1.0, 8.0, 3.0), slot="x",
                    countersunk=True, nut_at=5.0, bench=True, before=("knob",), side_nut=True, square_nut=(10.0, 3.2),
                    tnut=(16.0, 12.0, 4.8))
    m = HW.moved(f, dz=10.0, flip_about_x=True, origin=(5.0, 0.0, 0.0))
    for fld in fields(HW.Fastener):
        if fld.name not in ("head", "dir", "entry"):
            assert getattr(m, fld.name) == getattr(f, fld.name), fld.name
    assert m.head == pytest.approx((6.0, -2.0, 7.0)) and m.entry == pytest.approx((6.0, -8.0, 7.0))
    assert m.dir == (0, -1, 0)
    assert math.dist(m.head, m.entry) == pytest.approx(math.dist(f.head, f.entry))


def test_the_carriage_fasteners_move_with_the_carriage_whole():
    """moving_fasteners(cz) is the cz = 0 list moved up: no field is dropped on the way.

    Requirements 20 (reach, in the order it is built) and 71 (bought from McMaster-Carr or Digi-
    Key)."""
    at0 = [f for p in A._moving_at_zero().values() for f in getattr(p, "fasteners", [])]
    cz = 123.0
    up = A.moving_fasteners(cz)
    assert len(up) == len(at0) > 0
    for f, m in zip(at0, up):
        assert m == HW.moved(f, dz=cz)
        assert (m.side_nut, m.slot, m.countersunk, m.nut_at, m.bench, m.before) == \
               (f.side_nut, f.slot, f.countersunk, f.nut_at, f.bench, f.before)
        if f.entry is not None:
            assert m.entry == pytest.approx((f.entry[0], f.entry[1], f.entry[2] + cz))


# --- the fastener table and the buy list: one count, three places --------------------------
def _between(text: str, tag: str) -> str:
    a, b = f"<!-- {tag}:begin -->", f"<!-- {tag}:end -->"
    assert a in text and b in text, tag
    return text.split(a)[1].split(b)[0].strip()


def test_the_fastener_table_counts_every_screw_once(L, statics, fasteners):
    """viewer_export.hardware_counts sums the static parts, the carriage and the rail, by
    sourcing record (requirement 71)."""
    import sourcing as S
    import viewer_export as VE
    hc = {rid: sum(w.values()) for rid, w in VE.hardware_counts(L).items()}
    screws = {rid: n for rid, n in hc.items() if S.record(rid).group == "Fasteners"}
    assert sum(screws.values()) == len(fasteners) + len(A.moving_fasteners(L.soft_hi))
    assert all(f.length in HW.STOCK_LEN for f in fasteners + A.moving_fasteners(L.soft_hi))
    assert hc["tnut_m3"] == len(A.rail_fasteners())
    assert hc["tnut_m5_hammer"] + hc["tnut_m5_roll_in"] == sum(f.entry is not None and f.size == "M5" for f in fasteners)
    # the roll-in nut under the switch brackets' four screws only (their leads lie beside it)
    assert hc["tnut_m5_roll_in"] == 4 and P.ROLL_IN_TNUT[1] <= 12.0
    assert hc["nut_m6"] == 2 and hc["nut_m6_square_thin"] == 2        # each knob bolt: a hex nut on its tip, a square one in the wall
    assert hc["nut_m2"] == 8                                 # the four switch brackets' two clamp nuts each
    assert len(screws) == 14                                 # kinds of screw to order
    assert screws["m3x6"] == 4                               # the shortest M3: only where a tip must stay inside the tray's 3 mm floor


def test_the_readme_carries_the_models_fastener_table_buy_list_and_harness_table(L):
    """The README's tables are written by viewer_export (--readme) from sourcing.py and the
    model's counts; the viewer shows the same rows from data.json. If the model changes, this
    says to run it again.

    Requirements 55 (one description per part), 63 (the harness is part of the model) and 71 (bought
    from McMaster-Carr or Digi-Key)."""
    import viewer_export as VE
    readme = (A.OUT.parent / "README.md").read_text()
    counts = VE.bought_counts(L)
    assert _between(readme, "fasteners") == VE.bom_markdown(L, counts)
    assert _between(readme, "buy") == VE.buy_markdown(counts)
    import harness
    assert _between(readme, "harness") == harness.table(L)                      # requirement 63: the same table


def test_the_readmes_prose_quotes_the_models_numbers(L, printed):
    """The README's sentences name numbers too: the cover strips' lengths (in the step of the
    Assembly order that cuts them), and in its hand-written half the print plates, the switch
    brackets' ranges, the carriage's margin, the kinds of screw and the lengths of the motor's
    leads and the encoder's cord. Each is formatted from the model here and must be found there.

    Requirement 55 (one description per part)."""
    import harness
    import loadtrain as LT
    import viewer_export as VE
    from parts import endstops, frame
    readme = (A.OUT.parent / "README.md").read_text()
    mm = {face: [f"{b - a:.0f}" for a, b in runs] for face, runs in frame.slot_cover_runs(L).items()}
    beds = render.pack_beds({n: tuple(A.on_bed(n, p).bounding_box().size)[:2] for n, p in printed.items()}, A.QTY)
    ranges = [endstops.bracket_range(L, k) for k in endstops.ORDER]
    w = LT.carriage_weight()
    quoted = [
        f"front {mm['front'][0]} and {mm['front'][1]} mm (below and above the rail), back {mm['back'][0]}, "
        f"left {mm['nx'][0]} and {mm['nx'][1]}, right {mm['px'][0]}",
        f"{sum(len(b) for b in beds)} parts on {len(beds)} beds",
        f"Each slides over {ranges[0][1] - ranges[0][0]:.0f} mm",
        *[f"{lo:.1f}–{hi:.1f}" for lo, hi in ranges],
        f"{100 * (1 - w['weight'] / w['detent']):.1f}% in hand",
        f"{len([r for r in VE.hardware_counts(L) if r.startswith('m')])} kinds",
        f"motor's leads: at least {harness.cut_length(L, 'W1')} mm",
        f"encoder's cord: at least {harness.cut_length(L, 'W2')} mm",
    ]
    missing = [q for q in quoted if q not in readme]
    assert missing == [], "README.md's prose is out of date"


# --- what the renders and the viewer show (requirements 33, 52) ----------------------------
def test_every_part_has_a_colour_a_title_and_a_place_in_the_exploded_view(L, statics):
    """Requirements 33 (colour), 52 (renders tell the truth) and 55 (one description per part)."""
    import viewer_export as VE
    names = set(statics) | set(A.moving_parts(L.soft_hi))
    assert sorted(n for n in names if render.kind(n) not in render.STYLE) == []
    assert sorted(n for n in names | set(parts.PRINT_UP) if n not in VE.INFO) == []
    unmoved = {"column", "xbeam", "spoke_f", "spoke_r", "slot_covers", "bracket_px", "bracket_nx", "bracket_ny",
               "bracket_py"}
    assert sorted(n for n in names - unmoved if n not in render.EXPLODE) == []
    assert sorted(n for n in list(render.EXPLODE) + list(render.LABELS) if n not in names) == []      # nothing stale
    page = (A.OUT.parent / "viewer" / "index.html").read_text()
    kinds = page.split("const KIND = {")[1].split("};")[0]
    for k in render.STYLE:
        assert f"{k}: {{" in kinds, k                        # the viewer knows every colour kind the renders do


def test_the_assembly_draws_every_cable_and_the_nuts_that_show_black(L, statics):
    """Requirements 52 and 63: the renders and the viewer show the harness (black, as it will
    be; coloured by class only in the wiring diagram) and the nuts that can be seen: each
    grip's two tie-rod nuts and its square knob nut, and the switch brackets' eight clamp nuts."""
    import harness
    import viewer_export as VE
    cables = A.harness_parts(L)
    assert set(cables) == set(harness.KIND) and len(cables) == len(harness.RUNS) >= 25
    assert all(render.kind(n) == "dark" and render.cable_colour(n) in render.CABLE_COLOURS.values() for n in cables)
    assert {render.cable_run(n).kind for n in cables} == set(render.CABLE_COLOURS) == set(render.CABLE_LEGEND)
    assert not render._is_cable("cable_cover") and render.kind("cable_cover") == "printed"   # a print, not a run
    info = VE.cable_info(L)
    assert set(info) == set(cables) and all(title and what for title, what in info.values())
    still, moving = A.static_fasteners(statics), A.moving_fasteners(L.soft_hi)
    for fs, shown in ((still, 3 + 8 + 4), (moving, 3)):
        hw = A.drawn_hardware(fs)
        assert len(hw["black_nuts"].solids()) == shown == sum(A.nut_shows(f) for f in fs)
        assert len(hw["nuts"].solids()) == sum(f.nut_at is not None for f in fs) - shown
    assert sum(parts.is_switch_screw(f) for f in still) == 8 and not any(parts.is_switch_screw(f) for f in moving)
    assert render.kind("hw_black_nuts") == render.kind("hw_moving_black_nuts") == "bolt" and render.kind("hw_nuts") == "zinc"
    black = Counter(f.size for f in still + moving if A.nut_shows(f) and f.square_nut is None)
    assert sum(parts.is_plate_screw(f) for f in still) == 4 and not any(parts.is_plate_screw(f) for f in moving)
    assert black["M2"] == 8 and black["M3"] == 8


def test_colour_says_what_a_part_is(L, statics):
    """Light grey: the two knobs and the drip tray. Red: the E-stop's head. Yellow: its bought
    legend. Blue: the RESET. Nothing else.

    Requirements 33 (colour) and 52 (renders tell the truth)."""
    names = set(statics) | set(A.moving_parts(L.soft_hi)) | set(parts.PRINT_UP)
    by = {}
    for n in names:
        by.setdefault(render.kind(n), set()).add(n)
    assert by["accent"] == {"lower_knob", "upper_knob", "grip_knob", "drip_tray"}
    assert (by["red"], by["yellow"], by["blue"]) == ({"estop"}, {"estop_legend"}, {"reset_button"})
    assert not (set(by) - set(render.STYLE))
    assert [n for n in parts.PRINT_UP if render.kind(n) not in PRINTED_KINDS] == []
    assert sorted(n for n in names if render.kind(n) in PRINTED_KINDS and n not in parts.PRINT_UP
                  and n not in ("lower_jaw", "upper_jaw", "lower_knob", "upper_knob")
                  and not n.startswith(("end_closure_", "foot_"))) == []            # no bought part drawn as a print


def test_charcoal_is_at_least_80_percent_of_the_printed_mass(printed):
    """Requirement 33 (colour)."""
    import viewer_export as VE
    grams = {n: VE.print_grams(n, p) * A.QTY.get(n, 1) for n, p in printed.items()}
    accent = sum(g for n, g in grams.items() if render.kind(n) == "accent")
    assert accent / sum(grams.values()) <= 0.20
    import test_plinth as TP                                 # one fill rule, written in two places
    assert (VE.THIN_WALLED, VE.PRINT_FILL_THIN, VE.PRINT_FILL) == (TP.THIN_WALLED, TP.PRINT_FILL_THIN, TP.PRINT_FILL)
    assert VE.PETG_G_PER_CM3 == TP.DENSITY["printed"]


# --- no raw ends (requirement 50) ----------------------------------------------------------
# Looking square-on from the front and from each side, with every part of the machine in the
# way, no bare metal or circuit board shows except what requirement 50 names. Cast brackets and
# the ballast are bought or made black, and every screw is black: they are 'dark' and 'bolt',
# not bare. test_drive's _unhidden could not do this for the whole machine: it works on a part's
# bounding box and a hand-picked list of depths, so a wedge-shaped cover over a triangular
# bracket reads as exposed. render.seen draws each part flat in a colour of its own and counts
# what is left of it on the picture.
BARE_KINDS = {"steel", "alu", "zinc", "pcb", "cell"}
BARE_SHOWN = {"column": "the frame's one visible member", "rail": "the guide", "mgn_carriage": "the guide's block",
              "load_cell": "the cell, between the saddle and the upper grip"}
VIEWS = {"front": (0, -1, 0), "+X side": (1, 0, 0), "-X side": (-1, 0, 0)}
SHOWS_MM2 = 0.5            # less than this of a part is a sliver between two pixels, not a view of it
HAIRLINE = 0.5             # ...and what shows through a slit narrower than this is not seen: nobody looks 5 mm into a
#                            quarter-millimetre fit gap (the front closure under the drip tray is one)


def _drawn(solids: dict, prefix: str, fasteners: list) -> dict:
    """Meshes of `solids` and of their drawn hardware (hw_...), for render.seen. A circuit board
    is drawn as its bounding box: the KiCad models take minutes to mesh, and a board that is
    out of sight as a box is out of sight as it is."""
    def envelope(p):
        bb = p.bounding_box()
        return geom.box(bb.min.X, bb.max.X, bb.min.Y, bb.max.Y, bb.min.Z, bb.max.Z)

    hw = {f"{prefix}{k}": v for k, v in A.drawn_hardware(fasteners).items()}
    return {k: render.mesh(envelope(v) if render.kind(k) == "pcb" else v, tol=0.15) for k, v in (solids | hw).items()}


@pytest.fixture(scope="module")
def scenes(L, statics):
    """(what stands still, the carriage at mid-travel), as meshes with their screws and nuts."""
    cz = (L.soft_lo + L.soft_hi) / 2
    return _drawn(statics, "hw_", A.static_fasteners(statics)), _drawn(A.moving_parts(cz), "hw_moving_", A.moving_fasteners(cz))


def _bare(found: dict, names: set) -> list[tuple]:
    """(part, mm2, where) of every bare part of `names` in what render.seen or render.seen_from
    found showing, the parts on the list left out."""
    return [(n, round(mm2, 1), w) for n, (mm2, w) in sorted(found.items())
            if n in names and render.kind(n) in BARE_KINDS and n not in BARE_SHOWN
            and mm2 > SHOWS_MM2 and min(w[1] - w[0], w[3] - w[2]) >= HAIRLINE]


def _bare_seen(scene: dict, names: set, eye) -> list[tuple]:
    """_bare of what shows of `scene` looking square-on from the level direction `eye`."""
    return _bare(render.seen(scene, eye), names)


def test_the_view_check_sees_bare_metal_through_a_hole_and_past_an_edge_and_not_behind_a_wall():
    """Requirements 24 (cables) and 50 (no raw ends)."""
    bare = geom.box(-10, 10, 20, 30, 0, 10)                              # 'arm' is aluminium: a bare kind
    wall = geom.box(-12, 12, 0, 2, -2, 12)
    holed = wall - geom.cyl_y(-1, 3, 0.0, 5.0, 4.0)                      # a 4 mm hole through it
    short = geom.box(-12, 5, 0, 2, -2, 12)                               # ...and one that stops 5 mm short
    see = lambda w: _bare_seen({"arm": render.mesh(bare), "tray_fl": render.mesh(w)}, {"arm"}, VIEWS["front"])  # noqa: E731
    assert see(wall) == []
    ((name, mm2, where),) = see(holed)
    assert name == "arm" and mm2 == pytest.approx(math.pi * 2.0 ** 2, rel=0.1)
    assert where == pytest.approx((-2.0, 2.0, 3.0, 7.0), abs=0.3)
    ((_, mm2, _),) = see(short)
    assert mm2 == pytest.approx(5.0 * 10.0, rel=0.05)
    slit = lambda h: wall - geom.box(-8, 8, -1, 3, 5.0, 5.0 + h)         # noqa: E731
    assert see(slit(0.25)) == [] and see(slit(1.0)) != []                # a fit gap is not a view; a reveal is
    assert _bare_seen({"arm": render.mesh(bare), "tray_fl": render.mesh(wall)}, {"arm"}, VIEWS["+X side"]) != []
    assert render.kind("arm") in BARE_KINDS and render.kind("tray_fl") not in BARE_KINDS


def test_the_view_check_looks_up_under_a_skirt_from_below_and_down_over_it_from_above():
    """render.seen with an elevation, and render.seen_from an eye's own place: a bar under a cap
    whose front skirt hides it square-on shows from below the skirt's foot, and not from above.

    Requirements 24 (cables) and 50 (no raw ends)."""
    bar = geom.box(-10, 10, 10, 30, 0, 10)
    cap = geom.box(-14, 14, 0, 34, 10.5, 13) + geom.box(-14, 14, 0, 2, -2, 13)       # a roof and a skirt down its front
    scene = {"arm": render.mesh(bar), "tray_fl": render.mesh(cap)}
    assert "arm" not in render.seen(scene, VIEWS["front"]) and "arm" not in render.seen(scene, VIEWS["front"], 30.0)
    up = render.seen(scene, VIEWS["front"], -30.0)["arm"][0]                     # from 30 degrees below: the bar's whole
    lit = 8.0 * math.tan(math.radians(30.0)) - 2.0                               # underside, and its front face as far up as
    assert up == pytest.approx(20.0 * 20.0 * math.sin(math.radians(30.0))       # the line of sight past the skirt's foot
                               + 20.0 * lit * math.cos(math.radians(30.0)), rel=0.05)
    tile = geom.box(-10, 10, 0, 10, -2, 0)                                       # 30 degrees above: its top and its front face
    mm2 = render.seen({"arm": render.mesh(tile)}, VIEWS["front"], 30.0)["arm"][0]
    assert mm2 == pytest.approx(200.0 * math.sin(math.radians(30.0)) + 40.0 * math.cos(math.radians(30.0)), rel=0.02)
    below, above = (0.0, -60.0, -40.0), (0.0, -60.0, 60.0)                        # an eye in front: under the skirt, over the roof
    assert _bare(render.seen_from(scene, below), {"arm"}) != [] and "arm" not in render.seen_from(scene, above)
    square = {"arm": render.mesh(geom.box(-5, 5, 0, 1, -5, 5)), "tray_fl": render.mesh(geom.box(-200, 200, 300, 301, -300, 300))}
    mm2, where = render.seen_from(square, (0.0, -700.0, 0.0))["arm"]             # 10 x 10, face on, 700 mm away
    assert mm2 == pytest.approx(100.0, rel=0.05) and where == pytest.approx((-5.0, 5.0, -5.0, 5.0), abs=0.3)
    assert "arm" not in render.seen_from({"arm": square["arm"], "tray_fl": render.mesh(geom.box(-200, 200, -3, -1, -300, 300))},
                                         (0.0, -700.0, 0.0))                     # behind a wall: nothing


def test_from_the_front_and_the_sides_no_bare_metal_or_board_shows_but_the_frame_the_guide_and_the_cell(scenes):
    """Requirement 50, for the whole machine. Static parts are looked at without the carriage
    in front of them (it can stand anywhere); the carriage's own nuts with the machine round it."""
    still, moving = scenes
    assert set(BARE_SHOWN) <= set(still) | set(moving)
    assert all(render.kind(n) in BARE_KINDS for n in BARE_SHOWN)
    bare = {n for n in set(still) | set(moving) if render.kind(n) in BARE_KINDS}
    assert {"arm", "xbeam", "edge_board", "board", "hw_tnuts", "hw_nuts", "hw_moving_nuts"} <= bare
    shows = {}
    for view, eye in VIEWS.items():
        found = _bare_seen(still, set(still), eye) + _bare_seen(still | moving, set(moving), eye)
        if found:
            shows[view] = found
    assert shows == {}
    # what is allowed to show does show: the check is looking at the machine, not at a blank picture
    front = render.seen(still | moving, VIEWS["front"])
    assert all(front[n][0] > 100.0 for n in ("column", "rail", "load_cell"))


def test_with_the_harness_in_the_scene_no_inside_cable_shows_from_the_front_or_the_sides(L, scenes):
    """Requirement 24. Every run of the harness stands in the machine as its solid, and the
    machine is looked at square-on from the front and from each side. The carriage is left
    out: it can stand anywhere, so it hides nothing. The 24 V lead and the two USB cables leave
    at the rear and are outside the machine: they are not counted."""
    import harness
    still, _ = scenes
    cables = {k: render.mesh(v, tol=0.15) for k, v in A.harness_parts(L).items()}
    inside = {k for k in cables if render.cable_run(k).kind != "outside"}
    assert len(inside) == len(cables) - 3 >= 24
    scene = still | cables
    shows = {}
    for view, eye in VIEWS.items():
        found = render.seen(scene, eye)
        seen = {k: (round(found[k][0], 2), found[k][1]) for k in sorted(inside) if k in found and found[k][0] > SHOWS_MM2}
        if seen:
            shows[view] = seen
    assert shows == {}
    # the check is looking at the cables: with the pod off, the encoder's leads show from the side it covers
    bare = render.seen({k: m for k, m in scene.items() if k != "encoder_cover"}, VIEWS["+X side"])
    assert sum(bare[harness.RUN[r].part][0] for r in ("W2",) if harness.RUN[r].part in bare) > 50.0




def test_from_three_seated_eyes_no_bare_metal_or_board_shows_but_the_frame_the_guide_and_the_cell(scenes):
    """Requirement 50, from where its owner sits: an eye 450 mm above the desk and 700 mm from
    the column, straight in front of it and 30 degrees to either side, in perspective. It looks
    down on the plinth and up into the head, under the pod and under the motor bracket. Static
    parts are looked at without the carriage in the way, the carriage's own nuts with the
    machine round it, as from the front and the sides."""
    still, moving = scenes
    assert (render.SEATED_UP, render.SEATED_OUT) == (450.0, 700.0)
    shows = {}
    for name, turn in SEATED.items():
        eye = render.seated_eye(turn)
        assert eye[2] == pytest.approx(P.BENCH_Z + 450.0) and math.hypot(eye[0], eye[1]) == pytest.approx(700.0)
        whole = render.seen_from(still | moving, eye)
        found = _bare(render.seen_from(still, eye), set(still)) + _bare(whole, set(moving))
        if found:
            shows[name] = found
        # the eye is looking at the machine: up at the cap's and the pod's undersides, down on the deck
        assert whole["head_cap"][0] > 3000.0 and whole["encoder_cover"][0] > 3000.0 and whole["lid_fr"][0] > 3000.0, name
        assert all(whole[n][0] > 1000.0 for n in ("column", "rail")) and whole["load_cell"][0] > 20.0, name
    assert shows == {}


# --- bought parts -------------------------------------------------------------------------
def test_the_encoder_sits_on_the_idler_shaft():
    """Its shaft, not its outline: the cord's gland stands out of one side of the body.

    Requirement 35 (bought parts)."""
    y, z = P.PULLEY_Y, P.IDLER_Z
    shaft = (V.encoder() & geom.box(V.ENC_SHAFT_TIP - 1.0, V.ENC_BOSS_FACE - 0.5, y - 30.0, y + 30.0, z - 30.0, z + 30.0)).bounding_box()
    assert (shaft.center().Y, shaft.center().Z) == pytest.approx((y, z), abs=0.01)
    assert (shaft.size.Y, shaft.size.Z) == pytest.approx((P.ENC_SHAFT_D, P.ENC_SHAFT_D), abs=0.05)


@pytest.mark.parametrize("rel", ["encoder/e38s6g5_600b_g24n.step", "load_cell/loadcell_bar_10kg.stp",
                                 "nema17/nema17_l0040.step", "tb6600/tb6600.step"])
def test_the_downloaded_models_are_used(rel):
    """Requirements 35 (bought parts) and 52 (renders tell the truth)."""
    assert V._model(rel) is not None


def test_the_real_encoder_shaft_reaches_into_the_coupler_and_its_boss_seats_in_the_cage():
    """Requirement 35 (bought parts)."""
    enc = V.encoder().bounding_box()
    assert enc.min.X == pytest.approx(V.ENC_SHAFT_TIP, abs=0.05)
    assert V.COUPLER_X0 < enc.min.X < V.COUPLER_X1


def test_the_real_load_cell_puts_its_m4_end_forward_over_the_load_line():
    """Requirements 35 (bought parts) and 36 (one load line)."""
    cell = V.load_cell(0.0).bounding_box()
    free, fixed = V.cell_y()
    assert (cell.min.Y, cell.max.Y) == pytest.approx((free, fixed), abs=0.05)


# --- printability -----------------------------------------------------------------------
# Whether each part prints (every layer and every face, no size cut-off) is test_printability.py's,
# with tools/printcheck.py. Here: each is one valid solid that fits the bed and stands on it. The
# other test files ask the same check about one part, or about a shape of their own, through
# _overhangs.
BED = (220.0, 220.0, 200.0)   # requirement 18
BRIDGE_MAX = printcheck.BRIDGE_MAX


def _overhangs(bed) -> list[str]:
    """What of a shape standing on the bed would not print without support."""
    return printrules.overhangs(bed)


def _cylinder(f):
    """(radius, convex, arc in degrees) of a cylindrical face. Convex: material inside the
    radius (an outside round); concave: a hole or an inside round."""
    s = BRepAdaptor_Surface(f.wrapped)
    cyl = s.Cylinder()
    u0, u1, _, _ = BRepTools.UVBounds_s(f.wrapped)
    ax, loc = cyl.Axis().Direction(), cyl.Axis().Location()
    p, n = f.position_at(0.5, 0.5), f.normal_at(0.5, 0.5)
    rel = (p.X - loc.X(), p.Y - loc.Y(), p.Z - loc.Z())
    along = rel[0] * ax.X() + rel[1] * ax.Y() + rel[2] * ax.Z()
    radial = (rel[0] - along * ax.X(), rel[1] - along * ax.Y(), rel[2] - along * ax.Z())
    convex = radial[0] * n.X + radial[1] * n.Y + radial[2] * n.Z > 0
    return cyl.Radius(), convex, math.degrees(u1 - u0)


@pytest.fixture(scope="module")
def rprism_radii(monkeypatch_module):
    """Every radius any module passes to geom.rprism while the printed parts are built."""
    seen: set[float] = set()
    real = geom.rprism

    def recording(plane, pts, r, amount):
        seen.add(round(float(r), 3))
        return real(plane, pts, r, amount)

    import sys
    for mod in list(sys.modules.values()):
        if getattr(mod, "rprism", None) is real and mod is not geom:
            monkeypatch_module.setattr(mod, "rprism", recording)
    return seen


@pytest.fixture(scope="module")
def monkeypatch_module():
    mp = pytest.MonkeyPatch()
    yield mp
    mp.undo()


@pytest.fixture(scope="module")
def printed(rprism_radii):
    return A.printed_parts()


def test_every_printed_part_has_a_print_orientation(printed):
    """Requirements 17 (no supports) and 55 (one description per part)."""
    assert sorted(set(printed) - set(parts.PRINT_UP)) == []


@pytest.mark.parametrize("name", list(parts.PRINT_UP))
def test_each_printed_part_is_one_valid_solid_that_fits_the_bed(printed, name):
    """Requirements 17 (no supports) and 18 (bed)."""
    p = printed[name]
    assert all(s.is_valid for s in p.solids()) and len(p.solids()) == 1
    bb = A.on_bed(name, p).bounding_box()
    assert max(bb.size.X, bb.size.Y) <= BED[0] and bb.size.Z <= BED[2]


@pytest.mark.parametrize("name", ["tray_fl", "tray_fr", "tray_rl", "tray_rr"])
def test_each_trays_walls_join_round_its_outer_corner(printed, name):
    """The plinth's outer plan corner is R12 on a 3 mm wall. A sharp corner inside it lies
    12.7 mm from the round's centre, outside the round, and opens a slit down the corner (the
    back render showed the bay through it). The bay's corner is rounded concentric with the
    outside instead: a slice through the corner is one piece, the wall's thickness on the
    diagonal.

    Requirement 31 (radii)."""
    from build123d import Vector
    tray = printed[name]
    qx, qy = (-1 if name[-1] == "l" else 1), (-1 if name[-2] == "f" else 1)
    hp, w, c = P.PLINTH_HALF, P.WALL_PANEL, P.PLINTH_HALF - P.R_L
    z = P.FLOOR_Z0 + P.FLOOR_T + 10.0                        # above the foot's boss, below the front bevel
    piece = tray & geom.box(qx * (hp - 16.0), qx * (hp + 1.0), qy * (hp - 16.0), qy * (hp + 1.0), z, z + 0.5)
    assert len(piece.solids()) == 1
    d = math.sqrt(0.5)
    for r, solid in ((P.R_L - 0.2, True), (P.R_L - w + 0.2, True), (P.R_L - w - 0.2, False), (P.R_L + 0.2, False)):
        assert tray.is_inside(Vector(qx * (c + r * d), qy * (c + r * d), z + 0.25)) == solid, r


# --- print stance (requirement 17) -----------------------------------------------------------


def _stance(bed) -> tuple[float, float, float]:
    """(height, the two sides of the box round what touches the bed) of a part in its print orientation."""
    bb = bed.bounding_box()
    foot = (bed & geom.box(bb.min.X - 1.0, bb.max.X + 1.0, bb.min.Y - 1.0, bb.max.Y + 1.0, 0.0, FIRST_LAYER)).bounding_box()
    return bb.size.Z, foot.size.X, foot.size.Y


@pytest.mark.parametrize("name", list(parts.PRINT_UP))
def test_each_printed_part_stands_no_taller_than_four_times_its_footprints_shorter_side(printed, name):
    """Requirement 17. A tall print on a narrow foot comes off the bed or sways under the
    nozzle. None of these does, so none needs a brim."""
    tall, a, b = _stance(A.on_bed(name, printed[name]))
    assert tall <= STANCE * min(a, b), (name, round(tall, 1), round(a, 1), round(b, 1))


def test_the_stance_check_measures_the_foot_and_not_the_outline():
    """Requirement 17 (no supports)."""
    post = geom.box(0, 20, 0, 60, 0, 100)
    assert _stance(post) == pytest.approx((100.0, 20.0, 60.0)) and _stance(post)[0] > STANCE * 20.0
    tee = geom.box(0, 60, 0, 60, 60, 100) + geom.box(20, 40, 0, 60, 0, 60)       # the same foot under a wide head
    assert _stance(tee) == pytest.approx((100.0, 20.0, 60.0))
    assert _stance(geom.box(0, 30, 0, 60, 0, 100))[0] <= STANCE * 30.0


OUTER_RADII = {0.0, P.R_S, P.R_M, P.R_L}


@pytest.mark.parametrize("name", list(parts.PRINT_UP))
def test_each_printed_parts_outside_rounds_use_the_house_radii(printed, rprism_radii, name):
    """Outer radii only {0, 1, 4, 12}. rprism rounds every corner, inside and out, so a
    radius it was given counts only where it shows as an outside round (a convex arc of
    less than 180 degrees) on this part. Bosses and knobs are whole cylinders.

    Requirement 31 (radii)."""
    odd = {r for r in rprism_radii if r not in OUTER_RADII}
    found = set()
    for f in printed[name].faces():
        if f.geom_type != GeomType.CYLINDER:
            continue
        radius, convex, arc = _cylinder(f)
        if convex and arc < 179.0 and any(abs(radius - r) < 1e-3 for r in odd):
            found.add(round(radius, 3))
    assert found == set()


# --- tool access: every screw can be reached with a hex key when it goes in ---------------
TOOL_L = 45.0


def _tool(f):
    """A hex-key-sized shaft (KEY + 2 mm: a ball driver or bit, not a handle) along the
    screw's axis, out from its head, 45 mm long. It does not model a driver handle."""
    d = P.KEY[f.size] + 2.0
    rot = HW._ROT[tuple(-v for v in f.dir)]
    return Pos(*f.head) * (rot * Pos(0, 0, TOOL_L / 2 + 0.3) * Cylinder(d / 2, TOOL_L))


def _covers(name: str, before: tuple[str, ...]) -> bool:
    """`name` is one of the parts fitted after the screw: named exactly, or as a variant
    (lower_knob / upper_knob for 'knob'). A prefix is not enough: motor_bracket is not
    'motor', and the screw's own bracket must stay in the check."""
    return any(name == b or name.endswith("_" + b) for b in before)


_BOXES: dict[int, tuple] = {}     # id(part) -> (part, its bounding box); the part is kept so its id is never reused


def _box(part):
    hit = _BOXES.get(id(part))
    if hit is None or hit[0] is not part:
        hit = _BOXES[id(part)] = (part, A._bounds(part))
    return hit[1]


def _blockers(f, everything):
    """The parts a driver on screw f would cut into. Only parts whose bounding box the driver's
    box reaches pay for a boolean."""
    tool = _tool(f)
    reach = A._bounds(tool)
    return [k for k, part in everything.items()
            if not _covers(k, f.before) and not A._apart(reach, _box(part)) and (tool & part).volume > 0.5]


def test_the_tool_check_keeps_the_screws_own_part():
    """Requirement 20 (reach, in the order it is built)."""
    assert not _covers("motor_bracket", ("motor_plate", "motor", "drive_pulley"))
    assert not _covers("driver_cradle", ("driver",)) and not _covers("board_plate", ("board",))
    assert _covers("motor", ("motor",)) and _covers("lower_knob", ("knob",)) and _covers("upper_jaw", ("jaw",))


def test_every_screw_can_be_reached_with_a_driver(L):
    """Static screws: with the carriage at either end of its travel (move it out of the
    way). Bench screws go in before the part is mounted, so aren't checked here.

    Requirements 20 (reach, in the order it is built) and 21 (tools)."""
    stat = A.static_parts(L)
    fs = [f for f in A.static_fasteners(stat) if not f.bench]
    blocked = []
    options = [stat | A.moving_parts(cz) for cz in (L.soft_lo, L.soft_hi)]
    for f in fs:
        results = [_blockers(f, e) for e in options]
        if all(results):
            blocked.append((f.size, tuple(round(v, 1) for v in f.head), f.dir, min(results, key=len)))
    for cz in ((L.soft_lo + L.soft_hi) / 2,):
        everything = stat | A.moving_parts(cz)
        for f in A.moving_fasteners(cz):
            if not f.bench and (b := _blockers(f, everything)):
                blocked.append((f.size, tuple(round(v, 1) for v in f.head), f.dir, b))
    assert blocked == []
