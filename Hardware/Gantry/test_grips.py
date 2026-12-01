"""The grips and the carriage: the sample, the tie screws (on washers) and the guide pins
over them, the knob bolt's square nut, the root fill, the retracting jaw and its play, the
one-piece seat, the guide lip, the raked keel, the plate's window and the carriage's weight,
the upper grip located on the cell, the alignment gauge, the belt-clamp screws and the
carriage's travel.

    .venv/bin/pytest -q -m "not slow" test_grips.py       # the slow test re-runs the voxel FE (minutes)
"""

import math
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from build123d import Box, CenterOf, Cylinder, Pos, Rot

import assembly as A
import hardware as HW
import loadtrain as LT
import params as P
import test_fit as T
import vitamins as V
from geom import box, cyl_x
from parts import carriage as C
from parts import grip as G

sys.path.insert(0, str(Path(__file__).parent / "tools"))
import printcheck  # noqa: E402
import printrules  # noqa: E402

OPENINGS = [0.0, 0.5, 1.0, 2.0, 3.2, 4.0, 6.0, P.JAW_TRAVEL]
CZ = 400.0                     # any carriage height: the carriage is moved, not rebuilt
UZ = 600.0                     # any upper-grip height


def _ties(opening: float):
    return [HW.screw(f) for f in G._grip_fasteners(opening) if f.size == "M3"]


def _guide_pins():
    """The grip's two guide pins as drawn, one part each (-PIN_Y, +PIN_Y)."""
    pins = G.guide_pins_local()
    return [pins & box(-100.0, 100.0, *sorted((0.0, s * 100.0)), -100.0, 100.0) for s in (-1, 1)]


def _knob_bolt(opening: float):
    return HW.screw(next(f for f in G._grip_fasteners(opening) if f.size == P.GRIP_SCREW))


def _sample(opening: float):
    """The widest sample, between the tooth tips (loose jaw at -opening, fixed jaw at 0)."""
    w = P.SAMPLE_W_MAX / 2
    return box(-max(opening, 0.2), 0.0, -w, w, 0.0, P.JAW_H)


@pytest.fixture(scope="module")
def frames():
    """The upper grip's frame, and the lower grip's (the carriage, back in grip-local)."""
    lower = G.place_lower(CZ).inverse() * C.carriage_plate(CZ)
    return {"upper": G.upper_grip_local()[0], "lower": lower}


# --- the sample, the tie screws and the guide pins ------------------------------------------
@pytest.mark.parametrize("opening", OPENINGS)
def test_the_ties_and_the_guide_pins_stay_clear_of_the_widest_sample_at_every_opening(opening):
    """Requirement 42 (clamp loop in steel)."""
    assert all((tie & _sample(opening)).volume < 1e-6 for tie in _ties(opening))
    assert all((pin & _sample(opening)).volume < 1e-6 for pin in _guide_pins())
    assert P.PIN_Y - (P.CLR["M3"] - 0.5) / 2 >= P.SAMPLE_W_MAX / 2 + 1.0
    assert P.PIN_Y - G.GUIDE_D / 2 >= P.SAMPLE_W_MAX / 2 + 1.0


@pytest.mark.parametrize("opening", OPENINGS)
def test_the_ties_run_free_in_the_jaw_and_frame_and_stay_engaged(frames, opening):
    """The ties carry the clamp and locate nothing: the loose jaw stands TIE_JAW_CLEAR round
    each, so it stays clear of a tie lying anywhere in its 3.4 holes in the frame.

    Requirement 42 (clamp loop in steel)."""
    jaw = G.grip_jaw_local(opening)
    for tie in _ties(opening):
        assert (tie & jaw).volume < 1e-6
        assert (tie & frames["upper"]).volume < 1e-6 and (tie & frames["lower"]).volume < 1e-6
        for dy, dz in ((0.2, 0.0), (-0.2, 0.0), (0.0, 0.2), (0.0, -0.2)):
            assert (Pos(0, dy, dz) * tie & jaw).volume < 1e-6, (opening, dy, dz)
    tip = G.TIE_HEAD_X + G.TIE_L
    assert tip >= G.MX1 + P.SERRATION_H + 1.0      # right through the jaw at every opening...
    assert G.FX0 + 5.0 <= tip <= G.FX1 - 1.0        # ...into the fixed jaw, 1 mm under its outer face
    # a tie off by its holes' play, the jaw off by its socket's and its bore's: still clear
    assert (G.TIE_JAW_CLEAR - G.TIE_D) / 2 >= (P.CLR["M3"] - G.TIE_D) / 2 + (G.GUIDE_SOCKET_D - G.GUIDE_D + G.GUIDE_FIT) / 2


def test_the_ties_tie_the_back_wall_to_the_fixed_jaw_in_steel(frames):
    """The knob pushes the back wall and the fixed jaw apart. Each tie's head bears (on its
    washer) on the back wall's outer face and its nut (on its washer) on a wall inside the
    fixed jaw, so that reaction closes through two steel M3s instead of round the printed U.
    The tip and the nut stay inside the trap; the back wall has no M3 trap to weaken it. A
    plain M3 x 45 socket screw, any thread length: ISO 4762, from two sources.

    Requirement 42 (clamp loop in steel)."""
    ties = [f for f in G._grip_fasteners(0.0) if f.size == "M3"]
    assert len(ties) == 2 and all(HW.record_id(f) == "m3x45" for f in ties)
    r = G.TIE_WASHER_D / 2 - 0.4                                     # a ring under each washer
    for f in ties:
        x0, y, z = f.head
        assert x0 == G.TIE_HEAD_X == G.BACK0 - G.TIE_WASHER_T and f.dir == (1, 0, 0) and f.length in HW.STOCK_LEN
        nut0, tip = x0 + f.nut_at, x0 + f.length                    # nut's bearing face, tip
        assert nut0 == pytest.approx(G.TIE_NUT_X0)
        assert nut0 + P.NUT_H["M3"] + 1.0 <= tip + 1e-9 and tip <= G.FX1 - 1.0   # two pitches past the nut, not proud
        assert G.FX1 - (nut0 + P.NUT_H["M3"]) == pytest.approx(G.TIE_NUT_SINK) and G.TIE_NUT_SINK >= 1.5   # nor is the nut
        n = HW.hexnut(f)
        for name, fr in frames.items():
            assert (n & fr).volume < 0.05, name
            for dy, dz in ((r, 0.0), (-r, 0.0), (0.0, -r), (0.0, r)):
                assert fr.is_inside((G.TIE_SEAT_X - 0.3, y + dy, z + dz)), (name, "the nut washer's wall")
                assert fr.is_inside((G.BACK0 + 0.3, y + dy, z + dz)), (name, "the head washer's wall")
                assert fr.is_inside((G.BACK1 - 0.3, y + dy, z + dz)), (name, "no trap in the back wall")
            assert not fr.is_inside((nut0 + 0.3, y + 2.2, z)) and not fr.is_inside((G.FX1 - 0.3, y + 2.2, z))
            assert G.TIE_SEAT_X - G.FX0 >= 8.0                        # fixed jaw in front of that wall


def _washer(x0: float, y: float, z: float):
    return cyl_x(x0, x0 + G.TIE_WASHER_T, y, z, G.TIE_WASHER_D) - cyl_x(x0 - 1, x0 + 1, y, z, 3.2)


def _knob_nut():
    """The knob bolt's square nut on its seat, in the grip's frame."""
    return HW.hexnut(next(f for f in G._grip_fasteners(1.0) if f.size == P.GRIP_SCREW))


def _about_the_bolt(deg: float):
    """A turn about the knob bolt's axis."""
    return Pos(0, 0, G.ZM) * Rot(deg, 0, 0) * Pos(0, 0, -G.ZM)


def test_the_washers_and_the_knob_nut_are_drawn_where_they_go(frames):
    """Bought parts, shown in the assembly on both grips: four washers on the ties, which no
    Fastener draws, and the knob bolt's square nut, which its Fastener does. All are clear of
    the print, each on the wall it bears on, and none in the way of a rod, the bolt or a rod's
    nut. The two washers under each grip's rod heads show, and a seated eye looks into the
    upper grip's open channel at the knob nut: washers and nut are black, like the ties and
    their nuts, and are drawn that way.

    Requirements 35 (bought parts) and 52 (renders tell the truth)."""
    w = G.rod_washers_local()
    assert len(w.solids()) == 4 and w.volume == pytest.approx(4 * math.pi / 4 * (7.0 ** 2 - 3.2 ** 2) * 0.5, rel=0.01)
    xs = sorted({round(s.bounding_box().min.X, 3) for s in w.solids()})
    assert xs == [pytest.approx(G.TIE_HEAD_X), pytest.approx(G.TIE_SEAT_X + 0.2)]
    five, nut = w + _knob_nut(), _knob_nut()
    (bolt,) = [f for f in G._grip_fasteners(1.0) if f.size == P.GRIP_SCREW]
    assert bolt.square_nut == (P.KNOB_NUT_AF, P.KNOB_NUT_H) and bolt.head[0] + bolt.nut_at == pytest.approx(G.KNOB_NUT_X0)
    assert len(five.solids()) == 5 and five.volume == pytest.approx(w.volume + nut.volume, rel=1e-6)
    assert nut.volume == pytest.approx((P.KNOB_NUT_AF ** 2 - math.pi / 4 * 6.0 ** 2) * P.KNOB_NUT_H, rel=0.02)
    for which, fr in frames.items():
        assert (five & fr).volume < 1e-6, which
    for f in G._grip_fasteners(1.0):
        assert (w & HW.screw(f)).volume < 1e-6 and (w & HW.hexnut(f)).volume < 1e-6, f.size
    assert G.KIND["upper_washers"] == G.KIND["lower_washers"] == "bolt"
    drawn = A.drawn_hardware(G._grip_fasteners(1.0))               # one grip's nuts: all three show, none is drawn zinc
    assert A.is_knob_bolt(bolt) and "nuts" not in drawn and len(drawn["black_nuts"].solids()) == 3
    assert (drawn["black_nuts"] & nut).volume == pytest.approx(nut.volume, rel=1e-6)
    fake = SimpleNamespace(upper_jaw_z0=UZ, soft_hi=CZ)
    upper, lower = G.assembly_parts(fake)["upper_washers"], C.moving_parts_at_zero()["lower_washers"]
    assert len(upper.solids()) == len(lower.solids()) == 4
    assert upper.volume == pytest.approx(w.volume) and lower.volume == pytest.approx(w.volume)


def test_a_washer_goes_under_each_rod_head_and_slides_in_under_each_nut(frames):
    """ISO 7089 M3 washers, 7 x 0.5. The head's lies on the back wall's outer face, above the
    carriage's foot. The nut's slides into a slit from the grip's side face and stops centred
    on the rod, across the floor of the nut's trap; nothing else is in its way.

    Requirements 19 (no inserts, no tapping) and 42 (clamp loop in steel)."""
    for name, fr in frames.items():
        for sy in (-1, 1):
            y = sy * P.PIN_Y
            assert (_washer(G.TIE_HEAD_X, y, G.ZM) & fr).volume < 1e-6, name
            assert G.ZM - G.TIE_WASHER_D / 2 >= G.FOOT_Z
            seated = _washer(G.TIE_SEAT_X + 0.2, y, G.ZM)             # in the slit, 0.2 clear each side
            assert G.TIE_SLIT - G.TIE_WASHER_T == pytest.approx(0.4)
            for dy in (0.0, 2.0, G.GW - P.PIN_Y + G.TIE_WASHER_D / 2):   # home, half way, just outside the side face
                assert (Pos(0, sy * dy, 0) * seated & fr).volume < 1e-6, (name, dy)
            assert (Pos(0, -sy * 0.3, 0) * seated & fr).volume > 0.01, (name, "the slit's end centres it")
            mid = (G.TIE_SEAT_X + G.TIE_NUT_X0) / 2
            assert not fr.is_inside((mid, sy * (G.GW - 0.2), G.ZM)), (name, "open at the side face")


def test_the_rods_and_the_knob_nut_bear_on_enough_plastic_at_400_N(frames):
    """Requirement 42. All 400 N in the ties (the voxel FE says about 90%): 200 N each. A
    bare M3 head bears on its 5.07 washer face over the 3.4 hole, a bare nut on 4.6: 18 and
    27 MPa. The washers bring both to 6.8. A hex M6 nut's 8.9 face over the 6.6 bore would
    carry 14 MPa; the square nut's whole 10 x 10 face, less the bore and its roof, carries
    6.2 in both grips: 62 % of the limit, and still inside 70 % with a nut at the small end
    of DIN 562's band (9.64 across)."""
    hole = math.pi / 4 * P.CLR["M3"] ** 2
    washer = math.pi / 4 * G.TIE_WASHER_D ** 2 - hole
    assert 200.0 / washer <= 7.0
    assert 200.0 / (math.pi / 4 * 5.07 ** 2 - hole) > 15.0 and 200.0 / (math.pi / 4 * 4.6 ** 2 - hole) > 25.0
    bore = math.pi / 4 * P.CLR[P.GRIP_SCREW] ** 2
    assert 400.0 / (math.pi / 4 * 8.9 ** 2 - bore) > 14.0
    af, x0 = P.KNOB_NUT_AF, G.KNOB_NUT_X0
    seat = G.knob_seat_area()
    assert af ** 2 - bore - 1.5 <= seat < af ** 2 - bore                        # the roof takes a little more than the bore
    for which, fr in frames.items():                                           # what the nut's face meets, on the solid
        behind = box(x0 - 0.02, x0, -af / 2, af / 2, G.ZM - af / 2, G.ZM + af / 2)
        assert (behind & fr).volume / 0.02 == pytest.approx(seat, abs=0.1), which
    assert 400.0 / seat == pytest.approx(6.21, abs=0.02) and 400.0 / seat <= 0.70 * LT.LIMIT_CLAMP
    small = 9.64
    assert 400.0 / (seat - (af ** 2 - small ** 2)) <= 0.70 * LT.LIMIT_CLAMP


@pytest.mark.parametrize("which", ["upper", "lower"])
def test_the_knob_nut_is_a_thin_square_nut_in_a_square_trap_in_the_back_wall(frames, which):
    """Requirement 42. A DIN 562 M6 nut, 10 across and 3.2 thick. Its trap opens on the
    channel and is 0.3 over the nut across both pairs of flats, so the nut drops in from the
    channel and cannot turn; it is as deep as the nut plus the 0.5 its inner face lies under
    the channel's wall, so the jaw still opens fully. The nut bears on the trap's floor with
    its whole face. Behind that floor the back wall is whole, 6.3 mm of it, and there is wall
    over, under and beside the trap: no pocket, no slit.

    Requirements 19 (no inserts, no tapping) and 42 (clamp loop in steel)."""
    fr, (af, h) = frames[which], (P.KNOB_NUT_AF, P.KNOB_NUT_H)
    assert (af, h) == (10.0, 3.2)
    x0 = G.KNOB_NUT_X0
    assert x0 == pytest.approx(G.BACK1 - G.KNOB_NUT_SINK - h) and G.KNOB_NUT_SINK >= 0.3
    assert G.KNOB_SKIN == pytest.approx(x0 - G.BACK0) == pytest.approx(6.3) and G.KNOB_SKIN >= P.BACK_T / 2
    nut = _knob_nut()
    bb = nut.bounding_box()
    assert (bb.min.X, bb.max.X) == pytest.approx((x0, G.BACK1 - G.KNOB_NUT_SINK))
    assert (bb.size.Y, bb.size.Z, bb.center().Y, bb.center().Z) == pytest.approx((af, af, 0.0, G.ZM))
    assert (nut & fr).volume < 1e-6                                # clear of the print...
    assert (Pos(-0.2, 0, 0) * nut & fr).volume == pytest.approx(0.2 * G.knob_seat_area(), rel=0.02)   # ...on its seat, all of it
    for k in range(0, 9):                                          # in from the channel, straight down the trap
        assert (Pos(float(k), 0, 0) * nut & fr).volume < 1e-6, k
    for deg in (5.0, -5.0):                                        # held on its flats
        assert (_about_the_bolt(deg) * nut & fr).volume > 0.5, deg
    for dy, dz in ((0.2, 0.0), (-0.2, 0.0), (0.0, 0.2), (0.0, -0.2)):
        assert (Pos(0, dy, dz) * nut & fr).volume > 0.05, (dy, dz)
    xm, a = x0 + h / 2, (af + 0.3) / 2
    for y, z in ((0.0, G.ZM + a + 0.4), (0.0, G.ZM - a - 0.4), (a + 0.4, G.ZM), (-a - 0.4, G.ZM),      # wall round the trap...
                 (0.0, P.JAW_H - 0.2), (a - 1.0, P.JAW_H - 0.2), (G.GW - 0.3, G.ZM + a - 1.0)):        # ...to the jaw tips and the sides
        assert fr.is_inside((xm, y, z)), (which, y, z)
    for y, z in ((a - 0.3, G.ZM + a - 0.3), (-a + 0.3, G.ZM - a + 0.3), (0.0, G.ZM + a - 0.3)):        # the trap itself, corner to corner
        assert not fr.is_inside((xm, y, z)) and not fr.is_inside((G.BACK1 - 0.1, y, z)), (which, y, z)
    skin = (G.BACK0 + x0) / 2                                      # half way through the wall behind the seat
    for deg in range(0, 360, 30):
        y, z = 4.6 * math.cos(math.radians(deg)), G.ZM + 4.6 * math.sin(math.radians(deg))
        assert fr.is_inside((skin, y, z)) and fr.is_inside((x0 - 0.2, y, z)), (which, deg)
    assert P.PIN_Y - P.CLR["M3"] / 2 - a >= 6.0                    # the trap's side wall to the ties' bores
    assert (nut & G.grip_jaw_local(P.JAW_TRAVEL)).volume < 1e-6    # the jaw backs right up to the wall over it


def test_both_grips_have_the_same_knob_nut_seat(frames):
    """One grip design: round the bolt the two back walls are the same solid, from 1 mm behind
    the nut's seat to the channel and from just over the root fill to the jaw tips.

    Requirement 42 (clamp loop in steel)."""
    region = box(G.KNOB_NUT_X0 - 1.0, G.BACK1, -G.GW, G.GW, G.ROOT_CH + 0.1, P.JAW_H)
    upper, lower = (frames[k] & region for k in ("upper", "lower"))
    assert upper.volume == pytest.approx(lower.volume, rel=1e-6) and (upper - lower).volume < 1e-3
    for fr in frames.values():                                     # and neither has a slit in its jaw-tip face
        top = fr & box(G.BACK0 + 1.5, G.BACK1, -G.GW, G.GW, P.JAW_H - 0.3, P.JAW_H)
        assert top.volume == pytest.approx((P.BACK_T - 1.5) * 2 * G.GW * 0.3, rel=1e-6)


def test_the_nut_traps_keep_walls_round_them():
    """Requirement 19 (no inserts, no tapping)."""
    m6 = (P.KNOB_NUT_AF + 0.3) / 2                                 # the knob nut's square trap, flats level
    m3 = (P.NUT_AF["M3"] + 0.3) / 2
    wr = G.TIE_WASHER_D / 2 + G.TIE_SLIT_CLEAR
    assert P.PIN_Y - P.CLR["M3"] / 2 - m6 >= 1.2                   # back wall: M6 trap to the pin bores
    assert G.GW - (P.PIN_Y + m3) >= 1.2                            # fixed jaw: outside the pin traps
    assert G.ZM + G.TIE_TRAP_ROOF <= P.JAW_H - G.C_EDGE - 1.2      # under the jaw's top
    assert G.ZM + wr <= P.JAW_H - 6.0 and G.ZM - wr >= 6.0         # 6 mm of jaw above and below each washer slit
    assert P.PIN_Y - wr >= P.SAMPLE_W_MAX / 2 - 2.0                # the slits end outside the sample's middle 16 mm
    assert P.JAW_W / 2 - (P.PIN_Y + (G.GUIDE_D + G.GUIDE_FIT + G.GUIDE_SLOT) / 2) >= 1.2   # jaw wall round its slot
    assert G.ZM + m6 <= P.JAW_H - G.C_EDGE - 3.0                   # back wall: over the M6 trap's roof
    assert G.ZM - m6 >= G.ROOT_CH + 0.3                            # ...and its floor clear of the root fill


# --- the back wall's root ------------------------------------------------------------------
def _chord(shape, p, d, length: float = 20.0, w: float = 0.2) -> float:
    """Length of solid a thin square rod through p along d (in the XZ plane) crosses."""
    ang = math.degrees(math.atan2(d[0], d[2]))
    rod = Pos(*p) * (Rot(0, ang, 0) * Box(w, w, length))
    return (shape & rod).volume / (w * w)


def test_the_channel_root_is_filled_and_the_jaw_still_backs_fully_open(frames):
    """A ROOT_CH 45-degree fill in the channel's inside corner at the back wall, in both
    grips; the loose jaw's lower back edge is cut back JAW_CH, so at full opening the two
    faces stand (JAW_CH - ROOT_CH) / sqrt 2 apart (the solids are checked above). That
    chamfer passes under the jaw's retract pocket and leaves 1.2 mm of jaw there.

    Requirement 42 (clamp loop in steel)."""
    c = G.ROOT_CH
    assert c == 4.55 and G.JAW_CH == 5.05
    for name, fr in frames.items():
        for y in (-15.0, 0.0, 6.0, 15.0):
            assert fr.is_inside((G.BACK1 + c / 2 - 0.1, y, c / 2 - 0.1)), (name, y)
            assert not fr.is_inside((G.BACK1 + c / 2 + 0.1, y, c / 2 + 0.1)), (name, y)
    assert G.JAW_CH - G.ROOT_CH >= 0.5
    for opening in (0.0, P.JAW_TRAVEL):
        jaw, x0 = G.grip_jaw_local(opening), G.MX0 - opening
        for y in (-15.0, 0.0, 15.0):
            assert not jaw.is_inside((x0 + G.JAW_CH / 2 - 0.1, y, G.JAW_CH / 2 - 0.1))
            assert jaw.is_inside((x0 + G.JAW_CH / 2 + 0.1, y, G.JAW_CH / 2 + 0.1))
    jaw = G.grip_jaw_local()
    corner = (G.MX0 + G.RET_WALL, 0.0, G.ZM - G.RET_POCKET_D / 2)       # the pocket's lowest line, at its back wall
    wall = _chord(jaw, (corner[0] - 1.0, 0.0, corner[2] - 1.0), (1, 0, 1), length=2 * math.sqrt(2) - 0.02)
    assert wall == pytest.approx((G.RET_WALL + corner[2] - G.JAW_CH) / math.sqrt(2), abs=0.05) and wall >= G.JAW_POCKET_WALL >= 1.2


def test_the_lower_back_walls_neck_is_as_thick_as_the_foot_and_the_jaw_allow(frames):
    """The carriage's 45-degree foot (pinned by the MGN driver path) leaves the lower back wall
    4.0 mm at the channel's floor; the root fill makes that 8.55 mm on every layer up to the
    fill's top and 6.0 mm square to the foot, the neck the printed U bends at (measured
    through the solid, between the bores). The upper grip has no foot: its wall is whole.

    Requirement 42 (clamp loop in steel)."""
    lo, c = frames["lower"], G.ROOT_CH
    assert G.BACK1 - (G.BACK0 + G.FOOT_Z) == pytest.approx(4.0)        # the foot's line at the channel's floor
    for z in (0.15, 1.0, 2.0, 3.0, 4.0):                              # the rod is 0.2 thick
        assert _chord(lo, (G.BACK1, 6.0, z), (1, 0, 0), length=24.0) == pytest.approx(4.0 + c, abs=0.05), z
    mid = (G.BACK1 + c / 2, 6.0, c / 2)                               # on the fill's face
    neck = _chord(lo, mid, (1, 0, 1))
    assert neck == pytest.approx((4.0 + c) / math.sqrt(2), abs=0.05) and neck >= 6.0
    assert _chord(frames["upper"], mid, (1, 0, 1)) > neck + 3.0
    u, lever, _ = LT.u_section("lower")                               # loadtrain reads its stress on the first of those layers
    assert u.area == pytest.approx((4.0 + c) * 2 * G.GW, rel=0.01) and u.modulus == pytest.approx(2 * G.GW * (4.0 + c) ** 2 / 6, rel=0.01)
    assert lever == pytest.approx(G.ZM, abs=0.3)


def test_the_lower_necks_weakest_layer_sees_no_more_than_1_mpa_across_the_layers_as_printed(frames):
    """Requirement 42. The rods leave the printed U a tenth of the clamp force, and on the
    carriage that bends the back wall's root across its layers. The joint between layers
    that works hardest is the first one above the channel's floor: the bolt's lever is longest
    there, and the section between the foot and the root fill is 8.55 x 36 on every layer up to
    the fill's top. Printed with 1.8 mm of wall and 40 % infill it is two solid skins round a
    core, nine tenths as stiff in bending as the solid section, and its outer fibre sees
    0.9 MPa at 400 N (the voxel FE, on the solid section: 0.7). The upper grip has no foot:
    its root is the whole wall and the fill, three times that section."""
    lo = frames["lower"]
    window = (G.BACK0 - 1.0, G.BACK1 + G.ROOT_CH + 0.5, 0, 0, 0, 0)
    first = LT.axis_cut(lo, "z", 0.05, "y", window)
    chord = first.area / (2 * G.GW)
    assert chord == pytest.approx(4.0 + G.ROOT_CH, abs=0.02) and first.reach == pytest.approx(chord / 2, abs=0.03)
    for z in (1.0, 2.5, G.ROOT_CH - 0.1):                             # no layer above it is smaller
        assert LT.axis_cut(lo, "z", z, "y", window).modulus >= first.modulus - 0.5, z
    core = (2 * G.GW - 2 * LT.WALL_T) * (chord - 2 * LT.WALL_T) ** 3 / 12
    printed = first.inertia - (1 - LT.INFILL) * core                  # the core carries INFILL of what it would solid
    assert printed / first.inertia == pytest.approx(0.90, abs=0.01)
    moment = (1 - LT.FE_ROD_SHARE["lower"]) * LT.N_CLAMP * (G.ZM - 0.05)
    assert moment * first.reach / printed <= 1.0
    assert LT.axis_cut(frames["upper"], "z", 0.05, "y", window).modulus >= 2.5 * first.modulus


def test_the_back_wall_keeps_the_section_its_stress_is_taken_on(frames):
    """With the rods in, the printed section that works hardest is the back wall where it
    spans the 13 mm from the bolt to each rod: the slab at y = 0, cut by the M6 bore, its
    roof and the nut's trap (and by the foot, on the carriage). The square trap is 3.7 deep
    and 10.3 high, so the wall keeps 99 mm2 of it on the carriage and 117 on the upper grip;
    tools/clamp_loop.py reads the wall's moment on this section and loadtrain.py its stress.

    Requirement 42 (clamp loop in steel)."""
    area = {k: (fr & box(G.BACK0 - 1.0, G.BACK1, -0.5, 0.5, 0.0, P.JAW_H)).volume for k, fr in frames.items()}
    assert area["upper"] >= 117.0 and area["lower"] >= 99.0
    for which, (a, z) in {"upper": (117.5, 174.6), "lower": (99.5, 142.5)}.items():
        w = LT.wall_section(which)
        assert w.area == pytest.approx(a, abs=0.3) and w.modulus == pytest.approx(z, abs=0.5) and w.fill == 1.0, which
    assert G.BACK1 - G.BACK0 == P.BACK_T >= 10.0
    d, flat = P.CLR[P.GRIP_SCREW], G.ROOF_FLAT
    roof = G.ZM + d / math.sqrt(2) - flat / 2                            # the flat's height
    for name, fr in frames.items():
        x = G.BACK0 + 2.0
        assert not fr.is_inside((x, 0.0, roof - 0.05)) and not fr.is_inside((x, flat / 2 - 0.05, roof - 0.05)), name
        assert fr.is_inside((x, 0.0, roof + 0.05)) and fr.is_inside((x, flat / 2 + 0.3, roof - 0.2)), name
        assert not fr.is_inside((x, 0.0, G.ZM - d / 2 + 0.05)) and not fr.is_inside((x, d / 2 - 0.05, G.ZM)), name
    assert flat <= 2.0                                                   # a bridge that short prints anywhere


@pytest.mark.slow
def test_the_voxel_fe_gives_the_constants_loadtrain_uses_and_a_lower_back_wall_under_7_mpa(tmp_path):
    """Requirement 42. tools/clamp_loop.py, run on the lower grip as it is built
    (the one that works hardest; about two minutes): the share of the clamp force the rods
    carry and the moment left in the back wall are the two constants loadtrain.py holds, within
    5 %, and the section they were read on is the solid's. With them the back wall bends to
    no more than 70 % of the 10 MPa limit at 400 N."""
    import clamp_loop
    out = clamp_loop.constants("lower", tmp_path, log=lambda *_: None)
    assert (tmp_path / "clamp_loop_lower.json").stat().st_size > 1000
    assert out["rod_share"] == pytest.approx(LT.FE_ROD_SHARE["lower"], rel=0.05)
    assert out["wall_m"] == pytest.approx(LT.FE_WALL_M["lower"], rel=0.05)
    w = LT.wall_section("lower")
    a, i = out["wall_section"]
    assert abs(w.area / a - 1) <= LT.FE_SECTION_TOL and abs(w.inertia / i - 1) <= LT.FE_SECTION_TOL
    wall = LT.N_CLAMP * (out["wall_m"] / w.modulus + out["wall_f"] / w.area) / w.fill
    assert wall <= 0.70 * LT.LIMIT_CLAMP, wall
    assert LT.N_CLAMP * out["root_across"] <= 1.0                        # the wall's root, across the layers at the channel's floor


# --- the loose jaw: slides clear, is pushed shut and pulled open by the knob bolt --------------
@pytest.mark.parametrize("opening", OPENINGS)
def test_the_loose_jaw_slides_its_whole_travel_clear_of_both_frames(frames, opening):
    """Requirement 41 (jaws stay parallel)."""
    jaw = G.grip_jaw_local(opening)
    assert (jaw & frames["upper"]).volume < 1e-6 and (jaw & frames["lower"]).volume < 1e-6


@pytest.mark.parametrize("opening", OPENINGS)
def test_the_knob_bolt_pushes_the_jaw_shut_and_its_tip_nut_pulls_it_open(opening):
    """Requirements 41 (jaws stay parallel) and 42 (clamp loop in steel)."""
    jaw = G.grip_jaw_local(opening)
    bolt, nut = _knob_bolt(opening), G.retract_nut_local(opening)
    assert (bolt & jaw).volume < 0.05 and (nut & jaw).volume < 1e-6
    # captured both ways: the jaw can't move 0.7 mm toward the sample without the nut
    # pulling it, nor away from it without the bolt tip pushing it
    assert (nut & Pos(0.7, 0, 0) * jaw).volume > 0.5
    assert (bolt & Pos(-0.7, 0, 0) * jaw).volume > 0.5
    assert G.knob_head_x(opening) < G.BACK0 - 2.0                  # the knob never reaches the back wall


@pytest.mark.parametrize("which", ["upper", "lower"])
def test_each_tie_nut_trap_has_a_45_degree_roof_up_to_a_short_bridge_and_still_holds_its_nut(frames, which):
    """Both frames print with the ties level. A hexagon's own upper flats would lean 60 degrees:
    over the nut's two upright flats the trap's roof is two 45-degree faces up to a 2 mm
    bridge, 0.93 mm under the guide pin's push-out hole. No face of the trap leans more than
    45 degrees apart from that bridge; the nut still goes straight in from the fixed jaw's outer
    face, sits on the trap's floor and cannot turn. The washer's slit beside it closes one
    layer later, so each ceiling is laid as its own bridge.

    Requirements 17 (no supports) and 19 (no inserts, no tapping)."""
    fr = frames[which]
    af, flat, roof = G.TIE_TRAP_AF, G.ROOF_FLAT, G.TIE_TRAP_ROOF
    assert (af, flat) == (pytest.approx(5.8), 2.0) and roof == pytest.approx(3.574, abs=0.001)
    assert G.TIE_TRAP_ROOF_WALL == pytest.approx(0.93, abs=0.01) and G.TIE_TRAP_ROOF_WALL >= 0.8
    assert roof - P.NUT_AF["M3"] / math.sqrt(3) >= 0.15                       # room over the nut's upper corner
    slit_top = G.TIE_WASHER_D / 2 + G.TIE_SLIT_CLEAR
    assert slit_top - roof >= 0.2 and (G.ZM + slit_top) / 0.2 == pytest.approx(round((G.ZM + slit_top) / 0.2))
    x, v = (G.TIE_NUT_X0 + G.FX1) / 2, af / (2 * math.sqrt(3))
    for s in (-1, 1):
        y = s * P.PIN_Y
        for h in (0.3, 1.0, 1.7):                                            # the 45-degree faces: af / 2 - h half wide, h up
            for side in (-1, 1):
                edge = y + side * (af / 2 - h)
                assert not fr.is_inside((x, edge - side * 0.08, G.ZM + v + h)), (which, s, h)
                assert fr.is_inside((x, edge + side * 0.08, G.ZM + v + h)), (which, s, h)
        for dy in (0.0, flat / 2 - 0.08, -flat / 2 + 0.08):                  # the bridge
            assert not fr.is_inside((x, y + dy, G.ZM + roof - 0.05)) and fr.is_inside((x, y + dy, G.ZM + roof + 0.05))
        assert fr.is_inside((x, y, G.GUIDE_Z - G.GUIDE_OUT_D / 2 - 0.1))     # wall under the push-out hole
        trap = box(G.TIE_NUT_X0 + 0.05, G.FX1 - 0.05, y - af / 2 - 0.01, y + af / 2 + 0.01, G.ZM, G.ZM + roof + 0.01)
        down = []
        for f in fr.faces():
            c = f.center()
            if f.normal_at(c).Z < -0.01 and trap.is_inside((c.X, c.Y, c.Z)):
                down.append((round(f.normal_at(c).Z, 3), round(f.bounding_box().size.Y, 2)))
        assert sorted(down) == [(-1.0, flat), (-0.707, pytest.approx(af / 2 - flat / 2, abs=0.01)),
                                (-0.707, pytest.approx(af / 2 - flat / 2, abs=0.01))], (which, s, down)
    for f in [f for f in G._grip_fasteners(1.0) if f.size == "M3"]:
        nut = HW.hexnut(f)
        assert (nut & fr).volume < 1e-6
        assert nut.bounding_box().min.X == pytest.approx(G.TIE_NUT_X0)
        for k in (1.0, 2.0, 4.0, 6.0):                                       # straight in from the outer face
            assert (Pos(k, 0, 0) * nut & fr).volume < 1e-6, k
        c = nut.center()
        for deg in (12.0, -12.0):                                            # held on its upright flats
            assert (Pos(0, c.Y, c.Z) * Rot(deg, 0, 0) * Pos(0, -c.Y, -c.Z) * nut & fr).volume > 0.05, deg


def test_the_knob_socket_takes_an_iso_4017_m6_head_as_a_press_and_seats_it_under_the_knobs_face():
    """The knob bolt is an ISO 4017 M6 x 30: its head is 10.0 across flats (9.78 at least) and
    4.0 high (3.85 to 4.15). The knob's socket is drawn 10.0 across flats, which prints a
    little under and so holds the head, and 4.2 deep: the head bottoms on the socket's floor
    with its bearing face 0.2 under the knob's face, whatever its height in tolerance, and
    7.8 mm of knob is left behind it.

    Requirement 21 (tools)."""
    assert (P.KNOB_HEAD_AF, P.KNOB_HEAD_H) == (10.0, 4.0) and G.KNOB_HEAD_SINK == 0.2
    assert 4.15 <= P.KNOB_HEAD_H + G.KNOB_HEAD_SINK and P.KNOB_T - P.KNOB_HEAD_H - G.KNOB_HEAD_SINK >= 7.5
    k, head = G.grip_knob_local(0.0), G.knob_head_x(0.0)
    bb = k.bounding_box()
    assert bb.max.X == pytest.approx(head + G.KNOB_HEAD_SINK) and bb.size.X == pytest.approx(P.KNOB_T)
    floor = head - P.KNOB_HEAD_H                                             # where the head's top lands
    assert not k.is_inside((floor + 0.05, 0.0, G.ZM)) and k.is_inside((floor - 0.05, 0.0, G.ZM))
    for x in (floor + 0.2, head, bb.max.X - 0.05):                           # flats 10.0 apart, to the knob's face
        for sy in (-1, 1):
            assert not k.is_inside((x, sy * (P.KNOB_HEAD_AF / 2 - 0.03), G.ZM)), x
            assert k.is_inside((x, sy * (P.KNOB_HEAD_AF / 2 + 0.03), G.ZM)), x
    corner = P.KNOB_HEAD_AF / math.sqrt(3)
    assert not k.is_inside((head, 0.0, G.ZM + corner - 0.05)) and k.is_inside((head, 0.0, G.ZM + corner + 0.05))
    assert P.KNOB_D / 2 - 1.5 - corner >= 2.0                                # knob left outside the socket's corners
    assert G.BACK0 - G.TIE_WASHER_T - (G.knob_head_x(0.0) + G.KNOB_HEAD_SINK) >= 2.0     # the knob's face off the ties' washers, shut


@pytest.mark.parametrize("opening", OPENINGS)
def test_the_knob_turns_clear_of_the_frame_and_the_tie_heads(frames, opening):
    """Requirement 25 (clearances)."""
    knob = G.grip_knob_local(opening)
    assert (knob & frames["upper"]).volume < 1e-6 and (knob & frames["lower"]).volume < 1e-6
    assert all((knob & tie).volume < 1e-6 for tie in _ties(opening))


def test_the_loose_jaw_rides_a_bore_and_a_slot_and_its_play_is_bounded():
    """Requirement 41. The two guide pins are 26 mm apart. The jaw has a 3.1 bore on one
    (drilled or reamed after printing) and a slot as high and 1 mm longer on the other, so
    the pins' spacing (each sits within 0.1 of its 3.2 socket) can never bind it. From the
    fits alone: it turns about the bolt by at most 0.1 / 26 (0.22 degrees); its face tilts
    by at most 0.1 over the bore's 12 mm (0.48 degrees), whatever the pin spacing."""
    assert 2 * P.PIN_Y >= 25.0 and G.GUIDE_FIT == 0.1 and G.GUIDE_D == 3.0
    jaw, d, zp = G.grip_jaw_local(), G.GUIDE_D + G.GUIDE_FIT, G.GUIDE_Z
    xm = (G.MX0 + G.MX1) / 2
    for dy, dz in ((1, 0), (-1, 0), (0, 1), (0, -1)):                       # the bore: round, d across
        assert not jaw.is_inside((xm, P.PIN_Y + dy * (d / 2 - 0.03), zp + dz * (d / 2 - 0.03)))
        assert jaw.is_inside((xm, P.PIN_Y + dy * (d / 2 + 0.03), zp + dz * (d / 2 + 0.03)))
    for sz in (-1, 1):                                                      # the slot: as high...
        assert not jaw.is_inside((xm, -P.PIN_Y, zp + sz * (d / 2 - 0.03)))
        assert jaw.is_inside((xm, -P.PIN_Y, zp + sz * (d / 2 + 0.03)))
    for sy in (-1, 1):                                                      # ...and GUIDE_SLOT longer
        assert not jaw.is_inside((xm, -P.PIN_Y + sy * ((d + G.GUIDE_SLOT) / 2 - 0.03), zp))
        assert jaw.is_inside((xm, -P.PIN_Y + sy * ((d + G.GUIDE_SLOT) / 2 + 0.03), zp))
    for x in (G.MX0 + 0.2, G.MX1 - 0.2):                                    # both run the jaw's whole thickness
        assert not jaw.is_inside((x, P.PIN_Y, zp)) and not jaw.is_inside((x, -P.PIN_Y, zp))
    assert 2 * (G.GUIDE_SOCKET_D - G.GUIDE_D) / 2 <= G.GUIDE_SLOT / 2 + 1e-9  # both pins off by their sockets' play
    for sy in (-1, 1):                                                      # the ties' holes: TIE_JAW_CLEAR across
        r = G.TIE_JAW_CLEAR / 2
        assert not jaw.is_inside((xm, sy * P.PIN_Y + r - 0.03, G.ZM)) and jaw.is_inside((xm, sy * P.PIN_Y + r + 0.03, G.ZM))
        assert not jaw.is_inside((xm, sy * P.PIN_Y, G.ZM - r + 0.03)) and jaw.is_inside((xm, sy * P.PIN_Y, G.ZM - r - 0.03))
        assert jaw.is_inside((xm, sy * P.PIN_Y, (G.ZM + r + zp - d / 2) / 2))   # jaw between a tie's hole and a pin's bore
    play = G.jaw_play()
    assert play["roll"] == pytest.approx(math.degrees(math.atan(G.GUIDE_FIT / (2 * P.PIN_Y)))) and play["roll"] <= 0.5
    assert play["yaw"] == play["pitch"] == pytest.approx(math.degrees(math.atan(G.GUIDE_FIT / P.MOVE_T)))
    assert play["yaw"] <= 0.5


@pytest.mark.parametrize("opening", OPENINGS)
def test_the_loose_jaws_bore_lies_on_the_pin_at_every_opening(frames, opening):
    """Requirement 41. Each pin runs from inside the back wall, across the channel, into its
    socket in the fixed jaw, so the loose jaw's bore lies on the pin over all of its 12 mm at
    every opening, and the jaw slides on both pins clear of them."""
    assert G.bore_on_pin(opening) == pytest.approx(P.MOVE_T)
    assert G.GUIDE_X0 <= G.MX0 - P.JAW_TRAVEL and G.GUIDE_X1 >= G.MX1
    jaw = G.grip_jaw_local(opening)
    for pin in _guide_pins():
        assert (pin & jaw).volume < 1e-6
        on = Pos(0, 0, 0.1) * pin & jaw                         # lifted 0.1 the pin is in the jaw: along its whole bore
        assert on.volume > 0.0 and on.bounding_box().size.X == pytest.approx(P.MOVE_T, abs=0.05), opening


def test_the_loose_jaws_bore_and_slot_end_in_45_degree_flanks_under_a_flat_level_with_the_crown():
    """The bore (3.1) and the slot lie on their side in print and are over the 3 mm a round
    roof may span. Each is round from one 45-degree point down and round to the other; above
    those points two 45-degree flanks rise to a flat level with the round's crown, 1.28 mm
    long over the bore and 2.28 over the slot. The way is no higher than a round hole of the same size,
    over the slot's whole length: its height is what stops the jaw turning about the bolt.

    Requirement 17 (no supports)."""
    jaw = G.grip_jaw_local()
    d = G.GUIDE_D + G.GUIDE_FIT
    r, z, xm = d / 2, G.GUIDE_Z, (G.MX0 + G.MX1) / 2
    assert d > printcheck.HOLE_ROUND_OK
    f, a = r * (math.sqrt(2) - 1), r / math.sqrt(2)
    assert 2 * f == pytest.approx(1.284, abs=0.001) and 2 * f + G.GUIDE_SLOT == pytest.approx(2.284, abs=0.001)
    for yc, s in ((P.PIN_Y, 0.0), (-P.PIN_Y, G.GUIDE_SLOT / 2)):
        for y in (yc - s - f + 0.05, yc, yc + s + f - 0.05):                              # the flat: at the crown, no higher
            assert not jaw.is_inside((xm, y, z + r - 0.03)) and jaw.is_inside((xm, y, z + r + 0.03)), (yc, y)
        for sy in (-1, 1):
            ye = yc + sy * s                                                              # this end's centre
            for deg in (50.0, 90.0, 135.0, 179.0):                                        # round below the 45-degree points
                u, v = sy * math.sin(math.radians(deg)), math.cos(math.radians(deg))
                assert not jaw.is_inside((xm, ye + (r - 0.03) * u, z + (r - 0.03) * v)), (yc, sy, deg)
                assert jaw.is_inside((xm, ye + (r + 0.03) * u, z + (r + 0.03) * v)), (yc, sy, deg)
            for t in (0.2, 0.5, 0.8):                                                     # the flank: from (a, a) up to (f, r), at 45 degrees
                u, v = a - t * (a - f), a + t * (r - a)
                assert not jaw.is_inside((xm, ye + sy * (u - 0.03), z + v - 0.03)), (yc, sy, t)
                assert jaw.is_inside((xm, ye + sy * (u + 0.03), z + v + 0.03)), (yc, sy, t)
            assert (r - a) == pytest.approx(a - f)                                        # as far up as in
    bed = A.on_bed("grip_jaw", jaw)                                                       # and no round on the part passes 45 degrees
    over = [fc for fc in bed.faces() if fc.geom_type.name == "CYLINDER" and fc.radius == pytest.approx(r)
            and min(fc.normal_at(fc.position_at(u, v)).Z for u in (0.02, 0.5, 0.98) for v in (0.02, 0.5, 0.98)) < -0.72]
    assert over == []
    assert LT.jaw_play()["slot_h"] == pytest.approx(d, abs=0.01)


def test_the_guide_pins_are_pressed_into_the_back_wall_and_sit_in_a_socket_in_the_fixed_jaw(frames):
    """Requirement 71: the pins are DIN 6325 / ISO 8734 3 m6 x 32 hardened dowels, a part two
    shops sell. Each is pressed through a 3.0 bore in the back wall (6 mm of it) and sits on
    the floor of a 3.2 socket 4.5 deep in the fixed jaw's channel face, so it ends 4 mm under
    the back wall's outer face. A 2 mm hole runs from the socket's floor to the fixed jaw's
    outer face, to drive the pin back out. Pin, socket and hole miss the ties' nut traps and
    washer slits, and every hole has its teardrop roof. Requirement 50: the pins show across
    the channel, so they are the black-oxide grade and are drawn black, like the ties.

    Requirements 41 (jaws stay parallel) and 71 (bought from McMaster-Carr or Digi-Key)."""
    assert P.GUIDE_PIN == (3.0, 32.0) and P.GUIDE_SOCKET == 4.5 and P.GUIDE_PIN_DZ == 5.5
    assert G.KIND["lower_pins"] == G.KIND["upper_pins"] == "bolt"
    assert (G.GUIDE_PRESS_D, G.GUIDE_SOCKET_D, G.GUIDE_OUT_D) == (3.0, 3.2, 2.0)
    assert G.GUIDE_X1 == pytest.approx(G.FX0 + 4.5) and G.GUIDE_X0 == pytest.approx(G.BACK0 + 4.0)
    assert G.BACK1 - G.GUIDE_X0 == pytest.approx(6.0)
    pins = _guide_pins()
    assert len(G.guide_pins_local().solids()) == 2 and [round(p.center().Y, 3) for p in pins] == [-P.PIN_Y, P.PIN_Y]
    assert all(p.volume == pytest.approx(math.pi / 4 * 9.0 * 32.0, rel=1e-3) for p in pins)
    zp, r = G.GUIDE_Z, G.GUIDE_D / 2
    for name, fr in frames.items():
        for pin in pins:
            assert (pin & fr).volume < 1e-6, name
        for s in (-1, 1):
            y = s * P.PIN_Y
            for x in (G.GUIDE_X0 + 0.3, G.BACK1 - 0.3):                       # the press: the bore is the pin's size
                assert fr.is_inside((x, y + r + 0.03, zp)) and fr.is_inside((x, y, zp - r - 0.03)), (name, x)
                assert not fr.is_inside((x, y + r - 0.03, zp)), (name, x)
            assert not fr.is_inside((G.BACK0 + 0.3, y, zp)), (name, "open to the outer face")
            sr = G.GUIDE_SOCKET_D / 2                                        # the socket
            assert not fr.is_inside((G.GUIDE_X1 - 0.3, y + sr - 0.03, zp)) and fr.is_inside((G.GUIDE_X1 - 0.3, y + sr + 0.03, zp))
            assert fr.is_inside((G.GUIDE_X1 + 0.3, y + 1.2, zp)), (name, "the socket's floor")
            for x in (G.GUIDE_X1 + 0.3, (G.GUIDE_X1 + G.FX1) / 2, G.FX1 - 0.3):   # the push-out hole, right through
                assert not fr.is_inside((x, y, zp)) and not fr.is_inside((x, y + 0.97, zp)), (name, x)
                assert fr.is_inside((x, y + 1.03, zp)), (name, x)
            for x, d in ((G.BACK0 + 1.0, G.GUIDE_PRESS_D), (G.FX1 - 1.0, G.GUIDE_OUT_D)):   # teardrop roofs toward the jaw tips
                assert not fr.is_inside((x, y, zp + d / 2 + 0.2)) and fr.is_inside((x, y, zp + d / math.sqrt(2) + 0.1)), (name, x)
        # the ties' nut traps and slits stay 0.8 under the push-out hole's lowest line
        slit_top = G.ZM + G.TIE_WASHER_D / 2 + 0.2
        trap_top = G.ZM + (P.NUT_AF["M3"] + 0.3) / math.sqrt(3)
        assert zp - G.GUIDE_OUT_D / 2 - max(slit_top, trap_top) >= 0.8


def test_the_cell_screws_pass_the_fitted_pins():
    """The upper grip's two M4 go up through the channel after the pins and ties are in. A
    7 mm head at +-7.5 from the load line passes a 3 mm pin or tie at +-PIN_Y with 0.5 mm
    to spare.

    Requirement 20 (reach, in the order it is built)."""
    ys = [abs(y - P.LOAD_Y) for y in V.cell_holes("free")]
    assert ys == pytest.approx([7.5, 7.5])
    for y in ys:
        assert P.PIN_Y - max(G.GUIDE_D, G.TIE_D) / 2 - (y + P.HEAD_D["M4"] / 2) >= 0.5 - 1e-9


def test_the_bolt_stays_in_the_back_wall_nut_over_the_whole_travel():
    """Requirement 42 (clamp loop in steel)."""
    for opening in (0.0, P.JAW_TRAVEL):
        head, tip = G.knob_head_x(opening), G.knob_head_x(opening) + P.KNOB_SCREW_L
        assert head < G.KNOB_NUT_X0 - 0.6 and tip > G.BACK1                # head short of the nut's seat, tip through the nut


# --- printing -----------------------------------------------------------------------------
@pytest.fixture(scope="module")
def printed():
    return {"carriage_plate": C.carriage_plate(CZ), "belt_clamp": C.belt_clamp(CZ), "grip_jaw": G.grip_jaw_local(),
            "grip_knob": G.grip_knob_local(), "upper_grip": G.upper_grip(UZ), "align_gauge": G.align_gauge_local()}


@pytest.mark.parametrize("name", [pytest.param("carriage_plate", marks=pytest.mark.slow), "belt_clamp", "grip_jaw", "grip_knob",
                                  "upper_grip", "align_gauge"])
def test_each_grip_part_is_one_valid_solid_that_prints_without_support(printed, name):
    """tools/printcheck.py on the part as it lies on the bed, every layer and every face with
    no size cut-off: no layer steps out further than a 45-degree overhang or a bridge held at
    both ends allows, no piece of a layer starts in mid-air, no face is steeper than 45
    degrees or a ceiling that is not bridged. A wall under two lines, a face narrower than one
    line or a sheet under four layers is there only by a named rule of tools/printrules.py.
    (The carriage plate takes a minute when its shape is new: it is marked slow.)

    Requirement 17 (no supports)."""
    p = printed[name]
    assert len(p.solids()) == 1 and all(s.is_valid for s in p.solids())
    bed = A.on_bed(name, p)
    assert [printrules.describe(f) for f in printrules.standing(bed)] == []
    assert not [f for f in bed.faces() if f.area < 0.05], "sliver faces"
    size = bed.bounding_box().size
    assert size.X <= 220 and size.Y <= 220 and size.Z <= 200


def test_the_seat_and_lower_grip_are_one_outline_with_no_groove(printed):
    """Just inside both outer faces of the lower grip, from the shoulders to the jaw tops,
    is solid all the way: no seam where the seat meets the grip.

    Requirement 38 (every joint located)."""
    cp = printed["carriage_plate"]
    z0 = CZ + P.SEAT_TOP
    a = math.radians(C.HIP_TURN)
    for y in (P.LOAD_Y - 16.0, P.LOAD_Y + 7.0, P.LOAD_Y + 16.0):          # between the bores
        for dz in [k * 0.25 for k in range(int((G.FOOT_Z + 1.0) / 0.25), int((P.JAW_H - 1.5) / 0.25))]:
            assert cp.is_inside((P.LOAD_X + G.BACK0 + 0.2, y, z0 + dz)), (y, dz)
        u, v = G.FX1 - 0.2 - C.SEAT_WEB, C._HIP_Y - (y - P.LOAD_Y)       # the shoulder's face there, or the hip's face over it
        low = C._ZS + max(u, u * math.cos(a) + v * math.sin(a))
        for dz in [k * 0.25 for k in range(int((low + 0.5) / 0.25), int((P.JAW_H - 1.5) / 0.25))]:
            assert cp.is_inside((P.LOAD_X + G.FX1 - 0.2, y, z0 + dz)), (y, dz)


# --- the MGN screws under the seat --------------------------------------------------------
def test_a_long_driver_reaches_the_upper_mgn_screws_under_the_seat(printed):
    """Requirement 20 (reach, in the order it is built)."""
    cp = printed["carriage_plate"]
    """A 9 mm shaft (a long-series 2.5 mm key or a bit holder) runs from the plate's front
    face past the seat's front along each upper screw's axis without touching the carriage."""
    assert C.MGN_DRIVER_R >= 4.9
    for sx in (-1, 1):
        x, z = P.RAIL_X + sx * P.CAR_HOLE_B / 2, CZ + P.CAR_HOLE_C / 2
        y0 = P.PLATE_Y0 - 0.1                                  # from the plate's front face...
        length = y0 - C.SEAT_Y1 + 10.0                         # ...past the seat's front
        rod = Pos(x, y0 - length / 2, z) * (HW._ROT[(0, 1, 0)] * Cylinder(4.5, length))
        assert (rod & cp).volume < 1e-6, sx


# --- the plate on the guide block -----------------------------------------------------------
def test_the_guide_lip_bears_on_the_blocks_steel_body_and_stands_back_from_its_end_caps(printed):
    """Requirement 38. The lip down the guide block's -X side is the plate's X datum. It
    bears over the middle 30 mm, inside the 32.4 mm steel body of an MGN12H; beyond +-15 mm
    it stands 0.3 mm back, so the plastic end caps and seals can never be what it meets."""
    cp, block = printed["carriage_plate"], V.mgn_carriage(CZ)
    assert C.LIP_LAND == 30.0 <= 32.4 - 2.0 and C.LIP_RELIEF == 0.3 and C.LIP_X == P.RAIL_X - P.CAR_W / 2
    assert P.CAR_L / 2 - C.LIP_LAND / 2 >= 7.0                     # the land ends this far inside the block's ends
    assert (cp & block).volume < 1e-6
    for push in (0.05, 0.25):                                      # the plate pushed toward +X: only the land meets the block
        hit = (Pos(push, 0, 0) * cp & block).bounding_box()
        assert hit.min.Z >= CZ - 15.0 - push - 1e-6 and hit.max.Z <= CZ + 15.0 + push + 1e-6, push
        assert hit.size.Z >= 30.0 - 1e-6 and hit.size.Y == pytest.approx(C.LIP_D, abs=0.01), push
    y = P.CAR_TOP_Y + C.LIP_D / 2
    for dz in (0.0, 14.5, -14.5):                                  # the land: on the block's face
        assert cp.is_inside((C.LIP_X - 0.05, y, CZ + dz)), dz
    for dz in (16.0, -16.0, 22.0, -22.0, 31.0, -31.0):             # beyond it: 0.3 back, past the end caps to the plate's ends
        assert not cp.is_inside((C.LIP_X - 0.25, y, CZ + dz)) and cp.is_inside((C.LIP_X - 0.35, y, CZ + dz)), dz


# --- the carriage's weight (requirement 46) ---------------------------------------------------
def test_the_keel_is_raked_at_45_degrees_and_the_plate_still_stands_on_its_foot(printed):
    """The carriage's weight is what the unpowered motor has to hold. The pull comes in on the
    load line, so the keel under the grip carries nothing: a 45-degree rake takes it off, from
    the grip's front face two floor thicknesses under the seat top, back and down to the bed.
    The plate prints standing on its bottom face and what is left of the keel's foot: its
    centre of mass stays KEEL_STAND behind that foot's front end.

    Requirements 17 (no supports) and 46 (holds position)."""
    cp = printed["carriage_plate"]
    front, top, bed = P.LOAD_Y - G.GW, CZ + P.SEAT_TOP, CZ - P.PLATE_HALF_Z
    assert C.KEEL_FRONT_Z == -2 * P.BASE_T
    for run in (4.0, 20.0, 40.0):                                  # along the rake: web above the plane, air below it
        y, z = front + run, top + C.KEEL_FRONT_Z - run
        assert cp.is_inside((P.LOAD_X, y, z + 0.5)) and not cp.is_inside((P.LOAD_X, y, z - 0.5)), run
    assert cp.is_inside((P.LOAD_X, front + 0.3, top + C.KEEL_FRONT_Z + 0.5))        # the front edge keeps its depth
    foot = (cp & box(-C.SEAT_WEB, C.SEAT_WEB, front - 1.0, P.PLATE_Y0 - 1.0, bed - 0.01, bed + 0.05)).bounding_box()
    end = front + C.KEEL_FRONT_Z - C._ZBED                         # where the rake meets the bed
    assert foot.min.Y == pytest.approx(end, abs=0.1) and P.PLATE_Y0 - end >= 20.0
    assert cp.center(CenterOf.MASS).Y - end >= C.KEEL_STAND >= 5.0


def test_the_plate_has_a_window_on_its_neutral_axis_between_the_guide_block_and_the_belt_ear(printed):
    """Requirement 46. The belt pulls up on the ear and the sample down on the seat; the plate
    between the guide block's side and the ear carries that across as a beam 64 mm deep, and
    its middle carries nothing. The window there is 8.5 wide and 44 high between its 45-degree
    points, right through the plate: 1.5 mm from the guide block's side and from the ear, a
    10 mm rail above and below it. Each rail takes half the pull across the window as a short
    beam: 1.13 MPa at the LDO motor's rated stall force (71 N), in its layers, against
    requirement 43's 15 MPa there. The guide block's seat, the grip seat's foot, the
    lip and the fin's root are whole."""
    cp = printed["carriage_plate"]
    x0, x1 = C.WINDOW_X
    assert x0 == pytest.approx(P.RAIL_X + P.CAR_W / 2 + C.WINDOW_WALL) and x1 == pytest.approx(P.EAR_X0 - C.WINDOW_WALL)
    assert C.WINDOW_WALL >= 1.5 and C.WINDOW_RAIL >= 10.0 and x1 - x0 == pytest.approx(8.5)
    xm, h = (x0 + x1) / 2, (x1 - x0) / 2
    ym, tip = (P.PLATE_Y0 + P.CAR_TOP_Y) / 2, P.PLATE_HALF_Z - C.WINDOW_RAIL
    for dz in (0.0, tip - 0.3, -(tip - 0.3)):                     # open from face to face, point to point
        for y in (P.PLATE_Y0 + 0.1, ym, P.CAR_TOP_Y - 0.1):
            assert not cp.is_inside((xm, y, CZ + dz)), (dz, y)
    for sz in (-1, 1):
        assert cp.is_inside((xm, ym, CZ + sz * (tip + 0.3))) and cp.is_inside((xm, ym, CZ + sz * (P.PLATE_HALF_Z - 0.3)))   # the rails
        for x in (x0 + 0.3, x1 - 0.3):                           # 45-degree points: the sides end h short of them
            assert not cp.is_inside((x, ym, CZ + sz * (tip - h - 0.3))) and cp.is_inside((x, ym, CZ + sz * (tip - h + 0.7))), (sz, x)
    assert cp.is_inside((x0 - 0.3, ym, CZ)) and cp.is_inside((x1 + 0.3, ym, CZ))        # plate both sides of it
    gone = box(x0, x1, P.PLATE_Y0, P.CAR_TOP_Y, CZ - tip, CZ + tip) - cp
    assert gone.volume == pytest.approx(((x1 - x0) * 2 * tip - 2 * h ** 2) * P.PLATE_T, rel=1e-3)
    # what it leaves whole
    assert x0 - (P.RAIL_X + P.CAR_W / 2) >= 1.5 and x0 - (P.LOAD_X + G.FX1) >= 0.5       # off the block's seat and the grip seat's foot
    assert x0 - (P.RAIL_X + P.CAR_HOLE_B / 2 + C.CB_D / 2) >= 1.9                        # and the guide screws' counterbores
    assert min(x for x, _ in C.CLAMP_SCREWS) - C.CB_D / 2 - x1 >= 2.5                    # ...and the clamp screws'
    for dz in (-22.0, -15.0, 0.0, 15.0, 22.0):
        assert cp.is_inside((P.RAIL_X + P.CAR_W / 2 - 0.2, P.CAR_TOP_Y - 0.2, CZ + dz)), dz                 # the block's seat, to its edge
        assert cp.is_inside((C.LIP_X - C.LIP_T / 2, P.CAR_TOP_Y + C.LIP_D / 2, CZ + dz)), dz                # the lip
        assert cp.is_inside((P.PLATE_X0 + 0.5, ym, CZ + dz)) and cp.is_inside((P.PLATE_X0 + 3.0, ym, CZ + dz)), dz   # the fin's root
    # the two rails are the plate's section there, and they take the pull across the window
    assert LT.axis_cut(cp, "x", xm, "y").area == pytest.approx(2 * C.WINDOW_RAIL * P.PLATE_T, rel=1e-3)
    rail_z = P.PLATE_T * C.WINDOW_RAIL ** 2 / 6
    assert LT.F_STALL == pytest.approx(70.7, abs=0.1)
    rail = LT.F_STALL / 2 * h / rail_z
    assert rail == pytest.approx(1.13, abs=0.01) and rail <= LT.LIMIT_STALL["in"]
    assert LT.F_TEST / 2 * h / rail_z <= 0.2


def test_the_seat_is_lightened_through_its_shoulders_and_nothing_left_there_starts_in_mid_air(printed):
    """Requirement 46. The seat bends about X between the grip and the plate; its keel and
    its top carry that, each shoulder's middle almost nothing. Between the grip and the plate,
    1.8 mm (four perimeters) from each and from the web, that middle is cut away: on -X all of the
    shoulder, a notch open to the side (it would leave only a sliver of rim); on +X a pocket
    from the seat's top down to a floor 1.8 mm square over the shoulder's 45-degree face,
    with a 1.8 mm rail left along the seat's +X face. The rail stands on that floor all
    along: no layer of it starts over air. Between them the two take 4.8 g off the carriage.
    Every section through them sees less at the stall force than the seat where it leaves the
    plate (1.1 MPa, in its layers).

    Requirements 17 (no supports) and 46 (holds position)."""
    cp = printed["carriage_plate"]
    lw = G.place_lower(CZ)
    assert C.SEAT_LIGHT_WALL == 1.8
    assert C.SEAT_NOTCH_X == pytest.approx(-4.8) and C.SEAT_POCKET_X == pytest.approx((4.8, 12.7))
    y0, y1 = (P.LOAD_Y + y for y in C.SEAT_LIGHT_Y)
    assert y0 == pytest.approx(P.LOAD_Y + G.GW + 1.8) and y1 == pytest.approx(P.PLATE_Y0 - 1.8)
    top = lw.position.Z
    ym = (y0 + y1) / 2
    ys = (y0 + 0.2, ym, y1 - 0.2)
    for y in ys:
        for x in (C.SEAT_NOTCH_X - 0.2, -12.0, C._SEAT_X0 + 0.1):                # the notch: nothing, at any height
            assert not any(cp.is_inside((x, y, top - d)) for d in (0.1, 1.0, 4.0, 10.0, 19.0, 21.9)), (x, y)
        assert cp.is_inside((-C.SEAT_WEB - 1.6, y, top - 10.0)) and cp.is_inside((C.SEAT_WEB + 1.6, y, top - 10.0))   # beside the web
    px0, px1 = C.SEAT_POCKET_X
    rise = C.SEAT_LIGHT_WALL * math.sqrt(2)
    for y in ys:
        for x in (px0 + 0.2, (px0 + px1) / 2, px1 - 0.2):                        # the pocket: open from the top to its floor...
            floor = top + C.pocket_floor(x)
            assert floor == pytest.approx(top + C._ZS + x - C.SEAT_WEB + rise)
            assert not cp.is_inside((x, y, top - 0.1)) and not cp.is_inside((x, y, floor + 0.1)), (x, y)
            assert cp.is_inside((x, y, floor - 0.1)) and cp.is_inside((x, y, floor - rise + 0.1)), (x, y)   # ...which is whole...
            assert not cp.is_inside((x, y, floor - rise - 0.15)), (x, y)         # ...down to the shoulder's face
        for x in (px1 + 0.3, G.FX1 - 0.3):                                       # the rail, solid from the shoulder's face up
            face = top + C._ZS + x - C.SEAT_WEB
            zs = [face + 0.1 + k * 0.2 for k in range(int((top - G.C_EDGE - face - 0.2) / 0.2) + 1)]     # to its top chamfer
            assert all(cp.is_inside((x, y, z)) for z in zs) and not cp.is_inside((x, y, face - 0.1)), (x, y)
    for x in (-12.0, px0 + 1.0):                                   # the grip's and the plate's ends are whole
        assert cp.is_inside((x, y0 - 1.6, top - 0.5)) and cp.is_inside((x, y1 + 1.6, top - 0.5))
    def stall(y):
        c = LT.axis_cut(cp, "y", y, "x")
        return LT.F_STALL * (y - P.LOAD_Y) / c.modulus / c.fill
    root = stall(P.PLATE_Y0 - 0.1)
    assert root == pytest.approx(1.1, abs=0.05)
    assert all(stall(y) < root for y in (y1 - 0.1, ym, y0 + 0.1))
    filled = cp + lw * (C.xz_prism(C._seat_only(), -G.GW, P.PLATE_Y0 - P.LOAD_Y) & C._seat_lightening())
    grams = lambda p: p.volume * LT.RHO["printed"] * LT.print_fill(p)      # noqa: E731
    assert grams(filled) - grams(cp) == pytest.approx(4.8, abs=0.1)


def test_the_hips_where_the_rake_meets_the_shoulders_are_taken_off_by_a_third_45_degree_face(printed):
    """The keel's rake and each shoulder are 45-degree faces; left to meet, their edge would
    lean 54.7 degrees with a square corner in every layer. A third 45-degree face, turned
    60 degrees from the shoulder's heading toward the rake's, starts at each hip's foot and
    takes the hip off: every layer there has a 120 and a 150 degree corner instead. It runs
    out on the grip's front face 17.3 mm over the hip's foot, under the seat's top.

    Requirements 17 (no supports) and 46 (holds position)."""
    cp = printed["carriage_plate"]
    assert C.HIP_TURN == 60.0 and C._HIP_Y == pytest.approx(-G.GW + C.KEEL_FRONT_Z - C._ZS)
    run_out = (C.KEEL_FRONT_Z - C._ZS) / math.tan(math.radians(C.HIP_TURN / 2))
    assert run_out == pytest.approx(17.3, abs=0.05) and C._ZS + run_out <= -2.0
    o = G.place_lower(CZ).position
    at = lambda x, y, z: (o.X + x, o.Y + y, o.Z + z)                        # noqa: E731
    ca, sa = math.cos(math.radians(C.HIP_TURN)), math.sin(math.radians(C.HIP_TURN))
    for s in (-1, 1):
        for t in (1.0, 5.0, 9.5):                                            # just over where the hip would be: air
            assert not cp.is_inside(at(s * (C.SEAT_WEB + t), C._HIP_Y - t, C._ZS + t + 0.15)), (s, t)
        for u, v in ((4.0, 5.0), (3.0, 7.0), (8.0, 9.5), (9.0, 10.0)):       # the third face: h = u cos + v sin over the foot
            h = u * ca + v * sa
            assert u <= h and v <= h
            assert cp.is_inside(at(s * (C.SEAT_WEB + u), C._HIP_Y - v, C._ZS + h + 0.15)), (s, u, v)
            assert not cp.is_inside(at(s * (C.SEAT_WEB + u), C._HIP_Y - v, C._ZS + h - 0.15)), (s, u, v)
        for u, v in ((6.0, 1.0), (1.0, 6.0)):                                # beside it the shoulder and the rake stand whole
            h = max(u, v)
            assert cp.is_inside(at(s * (C.SEAT_WEB + u), C._HIP_Y - v, C._ZS + h + 0.15)), (s, u, v)
            assert not cp.is_inside(at(s * (C.SEAT_WEB + u), C._HIP_Y - v, C._ZS + h - 0.15)), (s, u, v)
        assert cp.is_inside(at(s * (C.SEAT_WEB + 8.0), -G.GW + 0.1, C._ZS + run_out + 0.5))      # past its run-out the front edge is whole
    bed = A.on_bed("carriage_plate", cp)                                     # and the part has no face steeper than 45 degrees
    assert min(f.normal_at(f.center()).Z for f in bed.faces() if f.geom_type.name == "PLANE" and f.center().Z > 0.05) >= -1.0
    steep = [f for f in bed.faces() if f.geom_type.name == "PLANE" and -0.999 < f.normal_at(f.center()).Z < -0.7072]
    assert steep == []


def test_the_carriage_weighs_213_g_against_the_240_g_the_detent_holds():
    """Requirement 46. Everything that rides the rail, prints at 4 walls and 40 % infill:
    212.7 g, 11.5 % under what a 15 mN.m detent holds at the belt. The print is the plate with
    its window and the seat lightened through its shoulders (4.8 g less than without
    that); the steel is four clamp screws (M3 x 16), the guide block's four, the grip's bolt,
    ties, nuts and washers (the knob bolt drawn with its ISO 4017 hex head), and its two 3 x 32 guide pins (3.55 g). A margin of 15 % (204 g)
    is not reached: what is left in the print carries the belt, the grip or the print itself
    while it is printed."""
    w = LT.carriage_weight()
    assert w["detent"] / 9.80665e-3 == pytest.approx(240.3, abs=0.2)
    assert w["grams"]["lower_pins"] == pytest.approx(2 * math.pi / 4 * 3.0 ** 2 * 32.0 * LT.RHO["steel"], rel=1e-3)
    assert w["grams"]["carriage_plate"] == pytest.approx(104.9, abs=0.1)
    assert w["grams"]["screws and nuts"] + w["grams"]["lower_washers"] <= 32.4          # every screw, nut and washer on it
    assert w["total_g"] == pytest.approx(212.7, abs=0.1) and w["weight"] < w["detent"]
    assert 1 - w["weight"] / w["detent"] == pytest.approx(0.115, abs=0.001)


def test_the_fin_has_a_45_degree_ramp_fin_ramp_long_at_each_end_ending_on_its_root(printed):
    """The fin's ends are 45-degree ramps FIN_RAMP long (the drive's switch sets it: the
    Omron lever's free roller meets the ramp, never the fin's end). Each ramp runs on in its
    own plane through the plate's -X corner, so it is one face to the bed (and to the plate's
    top) with no strip of the plate's end left beside it; behind the plate the fin stands on
    the bed on a footing 0.8 wide, its root that far past the ramp's end. The seat's -X edge
    stops under the line where the top ramp meets the plate's top, an upright face 1.5 high,
    not a knife edge. assembly.Layout.reach, the carriage centre to a roller at full push, is
    where the ramp meets the flank.

    Requirement 61 (four switches, each adjustable on its own)."""
    cp = printed["carriage_plate"]
    r, z0, z1 = P.FIN_RAMP, CZ - P.FIN_HALF_Z, CZ + P.FIN_HALF_Z
    assert r == 6.5 and C.FIN_RAMP_X == pytest.approx(P.FIN_X0 + r) and C.FIN_FOOT == 0.8
    assert C.FIN_ROOT_X == pytest.approx(C.FIN_RAMP_X + C.FIN_FOOT) and P.PLATE_X0 < C.FIN_RAMP_X
    y_plate, y_behind = (P.PLATE_Y0 + P.CAR_TOP_Y) / 2, (P.CAR_TOP_Y + P.FRONT - 1.0) / 2
    for ym in (y_plate, y_behind):
        for a in (0.3, 3.0, r - 0.3):                                       # the last is inside the plate's corner
            for lo, sgn in ((z0, 1), (z1, -1)):
                edge = lo + sgn * (r - a)                                   # the ramp's line at x = FIN_X0 + a
                assert cp.is_inside((P.FIN_X0 + a, ym, edge + sgn * 0.1)), (ym, a, sgn)
                assert not cp.is_inside((P.FIN_X0 + a, ym, edge - sgn * 0.1)), (ym, a, sgn)
        assert cp.is_inside((P.FIN_X0 + 0.3, ym, CZ)) and cp.is_inside((P.FIN_X0 + 0.3, ym, z1 - r + 0.1))
    foot = (cp & box(P.FIN_X0 - 1.0, P.PLATE_X0 + 3.0, P.CAR_TOP_Y + 0.5, P.FRONT - 1.5, z0 - 0.01, z0 + 0.01)).bounding_box()
    assert (foot.min.X, foot.max.X) == pytest.approx((C.FIN_RAMP_X - 0.01, C.FIN_ROOT_X), abs=0.011)
    assert foot.max.X - foot.min.X >= 0.8                                   # two lines on the bed
    top, ys = CZ + P.SEAT_TOP, P.PLATE_Y0 - 0.9                             # the seat's edge, in its wall at the plate
    assert C.SEAT_EDGE == pytest.approx(1.5) and C._SEAT_X0 == pytest.approx(C.FIN_RAMP_X - P.LOAD_X)
    for dz in (0.1, 0.7, 1.4):
        assert cp.is_inside((C.FIN_RAMP_X + 0.05, ys, top - dz)) and not cp.is_inside((C.FIN_RAMP_X - 0.05, ys, top - dz)), dz
    assert not cp.is_inside((C.FIN_RAMP_X + 0.05, ys, top - C.SEAT_EDGE - 0.15))
    assert A.Layout.reach.fget(None) == pytest.approx(P.FIN_HALF_Z - r)


def test_nothing_on_the_carriage_or_the_grips_is_wired():
    """Requirement 63's opening line: no cable flexes in use. The harness takes its tie points
    from the part modules' harness_anchors(); the carriage and the grips offer none, and no
    part of theirs is a cable or carries a connector."""
    assert not hasattr(C, "harness_anchors") and not hasattr(G, "harness_anchors")
    moving = C.moving_parts_at_zero()
    assert set(moving) == {"mgn_carriage", "carriage_plate", "belt_clamp", "lower_jaw", "lower_knob", "lower_washers",
                           "lower_pins"}
    assert not [k for k in list(moving) + list(G.KIND) if k.startswith("cable_")]
    assert set(C.KIND.values()) | set(G.KIND.values()) <= {"steel", "printed", "accent", "bolt"}


# --- the upper grip and the load cell ------------------------------------------------------
def test_the_upper_grips_m4s_land_in_the_cells_free_end_holes_inside_the_channel():
    """Requirement 38 (every joint located)."""
    up = G.upper_grip(UZ)
    m4 = [f for f in up.fasteners if f.size == "M4"]
    assert sorted(round(f.head[1], 3) for f in m4) == sorted(round(h, 3) for h in V.cell_holes("free"))
    assert all(abs(f.head[0] - P.CELL_X) < 1e-6 and f.dir == (0, 0, 1) for f in m4)
    cb = (P.HEAD_D["M4"] + 0.6) / 2
    assert G.BACK1 < P.CELL_X - cb and P.CELL_X + cb < G.FX0 - 0.5     # in the channel, clear of the teeth
    # Alignment (spec 5) is set at assembly in the holes' play. Opening them would need a
    # wider counterbore, and that may not leave under 1 mm to the fixed jaw's root (it leaves 0.7).
    assert P.CELL_BOLT_D_FREE <= 4.5 or G.FX0 - (P.CELL_X + cb) >= 1.0
    assert P.CELL_X - cb > G.MX1 - P.JAW_TRAVEL + P.SERRATION_H       # clear of the jaw when it is open
    cell_z0 = UZ + P.JAW_H + P.BASE_T + P.CELL_PAD
    for f in m4:                                                  # tip well into the cell, not out of its top
        tip = f.head[2] + f.length
        assert cell_z0 + 8.0 <= tip <= cell_z0 + P.CELL_W - 0.5


def test_the_load_line_is_within_4mm_of_the_cell_axis_for_every_sample():
    """Requirement 37 (cell over the jaw gap)."""
    for t in (0.0, 1.0, 3.2, 4.0, P.JAW_TRAVEL):
        assert abs(P.CELL_X - (P.LOAD_X - t / 2)) <= 4.0 + 1e-9


def test_the_upper_grip_m4s_can_be_reached_with_the_jaw_open():
    """Requirement 20 (reach, in the order it is built)."""
    loc = G.place_upper(UZ)
    everything = {"upper_grip": G.upper_grip(UZ), "upper_jaw": loc * G.grip_jaw_local(P.JAW_TRAVEL),
                  "upper_knob": loc * G.grip_knob_local(P.JAW_TRAVEL),
                  "load_cell": V.load_cell(UZ + P.JAW_H + P.BASE_T + P.CELL_PAD)}
    for f in [f for f in everything["upper_grip"].fasteners if f.size == "M4"]:
        tool = T._tool(f)
        assert [k for k, v in everything.items() if (tool & v).volume > 0.5] == []
        hit = HW.screw(f) & everything["upper_grip"]                # all it meets is the skin over its hole, which it pierces
        assert hit.volume == pytest.approx(math.pi / 4 * (P.CLR["M4"] - 0.5) ** 2 * G.CELL_SKIN, rel=0.02)
        pad_z = UZ + P.JAW_H + P.BASE_T + P.CELL_PAD
        assert hit.bounding_box().min.Z >= pad_z - G.CELL_SKIN - 1e-6 and hit.bounding_box().max.Z <= pad_z + 1e-6


def test_the_upper_grip_touches_the_cell_only_at_its_free_end():
    """Requirement 37 (cell over the jaw gap)."""
    cell_z0 = UZ + P.JAW_H + P.BASE_T + P.CELL_PAD
    up = G.upper_grip(UZ)
    cell = V.load_cell_envelope(cell_z0)
    assert (up & cell).volume < 1e-6
    free, fixed = V.cell_y()
    contact = up & box(P.CELL_X - P.CELL_W / 2, P.CELL_X + P.CELL_W / 2, free, fixed, cell_z0 - 0.2, cell_z0)
    bb = contact.bounding_box()
    assert bb.min.Y == pytest.approx(free, abs=0.01) and bb.max.Y <= max(V.cell_holes("free")) + 5.0


def test_the_cell_locates_the_upper_grip_between_two_shoulders_and_a_stop():
    """Requirement 38. Past the pad the floor carries two shoulders that hug the cell's sides
    over the last 15 mm of its free end (a 12.9 slot on the 12.7 cell: X within 0.1, yaw
    within 0.8 degrees) and a stop in front of its end face (Y). The M4 holes have more play
    than that, so the screws only clamp. Past those 15 mm nothing printed comes within 1 mm of
    the cell's sides."""
    cell_z0 = UZ + P.JAW_H + P.BASE_T + P.CELL_PAD
    up = G.upper_grip(UZ)
    free, fixed = V.cell_y()
    w, fit, clear = P.CELL_W / 2, G.CELL_SHOULDER_FIT, G.CELL_SHOULDER_CLEAR
    assert fit <= 0.1 and 2 * fit <= 0.2 and P.CELL_BOLT_D_FREE - 4.0 >= 4 * fit
    assert math.degrees(math.atan(2 * fit / G.CELL_SHOULDER_L)) <= 0.8
    top = cell_z0 + G.CELL_SHOULDER_H                         # the shoulders' end face; a C_FOOT lead-in under it
    for z in (cell_z0 + 0.8, top - G.C_FOOT - 0.2):
        for sx in (-1, 1):
            for y in (free + 0.5, free + 7.0, free + G.CELL_SHOULDER_L - 0.5):          # hugged, centred on the cell
                assert up.is_inside((P.CELL_X + sx * (w + fit + 0.03), y, z)), (sx, y, z)
                assert not up.is_inside((P.CELL_X + sx * (w + fit - 0.03), y, z)), (sx, y, z)
            for y in (free + G.CELL_SHOULDER_L + 0.5, P.LOAD_Y + G.GW - 0.5):           # clear from there back
                assert up.is_inside((P.CELL_X + sx * (w + clear + 0.03), y, z)), (sx, y, z)
                assert not up.is_inside((P.CELL_X + sx * (w + clear - 0.03), y, z)), (sx, y, z)
        for x in (P.CELL_X - w + 1.0, P.CELL_X, P.CELL_X + w - 1.0):                    # the stop, on the end face
            assert up.is_inside((x, free - 0.03, z)) and not up.is_inside((x, free + 0.03, z)), (x, z)
    assert up.is_inside((P.CELL_X + w + 3.0, free + 5.0, top - 0.1)) and not up.is_inside((P.CELL_X + w + 3.0, free + 5.0, top + 0.1))
    for sx in (-1, 1):                                        # the lead-in: C_FOOT wider at the mouth
        assert not up.is_inside((P.CELL_X + sx * (w + fit + G.C_FOOT - 0.15), free + 7.0, top - 0.05))
    assert not up.is_inside((P.CELL_X, free - G.C_FOOT + 0.15, top - 0.05))
    assert G.CELL_SHOULDER_H <= P.CELL_W / 2 and 15.0 <= G.CELL_SHOULDER_L <= 20.0
    # the pad under the cell is whole from shoulder to shoulder: one bridge in print, held on both,
    # with nothing hung from one wall and no hole through it (a 0.2 skin closes each M4 hole there)
    for y in (free + 2.0, free + 12.0, free + 20.0):
        for x in (P.CELL_X - w + 0.2, P.CELL_X - 2.0, P.CELL_X, P.CELL_X + 2.0, P.CELL_X + w - 0.2):
            assert up.is_inside((x, y, cell_z0 - 0.05)) and not up.is_inside((x, y, cell_z0 + 0.05)), (x, y)
    assert G.CELL_SKIN == 0.2
    for y in V.cell_holes("free"):
        for dx, dy in ((0.0, 0.0), (2.0, 0.0), (0.0, -2.0)):
            assert up.is_inside((P.CELL_X + dx, y + dy, cell_z0 - 0.1)), y                    # the skin
            assert not up.is_inside((P.CELL_X + dx, y + dy, cell_z0 - G.CELL_SKIN - 0.1)), y  # the hole behind it
    bed = A.on_bed("upper_grip", up)
    pad = [f for f in bed.faces() if f.geom_type.name == "PLANE" and f.normal_at(f.center()).Z < -0.999
           and f.center().Z == pytest.approx(G.CELL_SHOULDER_H)]
    assert len(pad) == 1 and not pad[0].inner_wires()
    bb = pad[0].bounding_box()
    assert bb.size.X == pytest.approx(P.CELL_W + 2 * clear) and bb.size.X <= printcheck.BRIDGE_MAX
    assert pad[0].area == pytest.approx((P.CELL_W + 2 * fit) * G.CELL_SHOULDER_L + (P.CELL_W + 2 * clear) * (bb.size.Y - G.CELL_SHOULDER_L))
    # the lead-in is mitred round the slot's two inside corners at the stop: no pillar stands in them
    for sx in (-1, 1):
        for d, inside in ((0.3, False), (G.C_FOOT - 0.15, False), (G.C_FOOT + 0.1, True)):
            assert up.is_inside((P.CELL_X + sx * (w + fit + d), free - d, top - 0.05)) is inside, (sx, d)
    # neither the nominal bar nor the real model is cut, and past the hug nothing is within 1 mm of its sides
    assert (up & V.load_cell_envelope(cell_z0)).volume < 1e-6 and (up & V.load_cell(cell_z0)).volume < 1e-3
    near = box(P.CELL_X - w - clear + 0.02, P.CELL_X + w + clear - 0.02, free + G.CELL_SHOULDER_L + 0.02, fixed,
               cell_z0 + 0.02, cell_z0 + P.CELL_W)
    assert (up & near).volume < 1e-6


# --- the alignment gauge --------------------------------------------------------------------
GZ = CZ + P.SEAT_TOP + P.JAW_H + G.GAUGE_GAP         # the upper jaws' tips when the gauge is in


def _upper_side(opening: float, at=(0.0, 0.0, 0.0)) -> dict:
    """The upper grip, its jaw and knob at this opening and the cell, GAUGE_GAP above the lower jaws."""
    up, mv = G.place_upper(GZ), Pos(*at)
    return {"upper_grip": mv * G.upper_grip(GZ), "upper_jaw": mv * (up * G.grip_jaw_local(opening)),
            "upper_knob": mv * (up * G.grip_knob_local(opening)),
            "load_cell": mv * V.load_cell(GZ + P.JAW_H + P.BASE_T + P.CELL_PAD)}


@pytest.fixture(scope="module")
def gauged(printed):
    """Both grips with the gauge clamped in them: the carriage at CZ, the upper grip GAUGE_GAP
    above its jaw tops, both loose jaws closed to the gauge's thickness."""
    lo, up, t = G.place_lower(CZ), G.place_upper(GZ), G.GAUGE_T
    hw = [HW.screw(f) for loc in (lo, up) for f in G._placed_fasteners(loc, G._grip_fasteners(t))]
    hw += [loc * G.guide_pins_local() for loc in (lo, up)]
    return {"gauge": lo * G.align_gauge_local(), "carriage_plate": printed["carriage_plate"],
            "lower_jaw": lo * G.grip_jaw_local(t), "lower_knob": lo * G.grip_knob_local(t), "hardware": hw} | _upper_side(t)


def test_the_gauge_clamps_in_both_grips_at_once_and_touches_nothing_else(gauged):
    """Requirement 39. At the top soft limit the jaw tips stand GAUGE_GAP apart. The gauge's
    tongue passes between the ties into both grips; both loose jaws close on it; its
    datum face lies on both fixed jaws' teeth: eleven of the lower jaw's (12 mm of its height)
    and the last four of the upper jaw's (3.6 mm: what the overrun to the hard stop leaves)."""
    g = gauged["gauge"]
    assert 4.0 <= G.GAUGE_T <= P.JAW_TRAVEL - 1.0
    assert G.GAUGE_GAP == pytest.approx(P.JAW_CLEAR + P.SW_COAST + P.SW_STACK) and 13.0 <= G.GAUGE_GAP <= 15.0
    for name in ("carriage_plate", "upper_grip", "lower_jaw", "upper_jaw", "lower_knob", "upper_knob", "load_cell"):
        assert (g & gauged[name]).volume < 1e-6, name
    assert all((g & sc).volume < 1e-6 for sc in gauged["hardware"])
    for fixed_jaw, loose, height in (("carriage_plate", "lower_jaw", 12.0), ("upper_grip", "upper_jaw", 3.6)):
        on = Pos(0.05, 0, 0) * g & gauged[fixed_jaw]                # its datum face is ON the fixed jaw's teeth...
        assert on.volume > 0.05 and on.bounding_box().size.Z >= height, fixed_jaw    # ...over this much of the jaw
        assert on.bounding_box().size.Y >= P.SAMPLE_W_MAX - 0.1                      # ...across the sample's width
        assert (Pos(-0.05, 0, 0) * g & gauged[loose]).volume > 0.05, loose       # ...and the loose jaw is on its back
    bb = g.bounding_box()
    assert bb.max.X == pytest.approx(P.LOAD_X + G.GAUGE_RAIL[1]) and bb.min.X == pytest.approx(P.LOAD_X - G.GAUGE_T)


def test_the_gauge_sets_both_fixed_jaw_blocks_within_a_tenth_in_y(gauged):
    """Its two rails run past the side faces of both fixed-jaw blocks, 0.1 off each: moved
    0.08 either way it is still free, moved 0.12 it is into both blocks, each over 10 mm of
    the block's height. So the two blocks' centres agree within 0.1 mm.

    Requirement 39 (one adjustment, with a gauge)."""
    g = gauged["gauge"]
    assert G.GAUGE_FIT <= 0.1
    for sy in (-1, 1):
        for name in ("carriage_plate", "upper_grip"):
            assert (Pos(0, sy * (G.GAUGE_FIT - 0.02), 0) * g & gauged[name]).volume < 1e-6, (sy, name)
            hit = Pos(0, sy * (G.GAUGE_FIT + 0.02), 0) * g & gauged[name]
            assert hit.volume > 0.05 and hit.bounding_box().size.Z >= 10.0, (sy, name)
            assert hit.bounding_box().min.X >= P.LOAD_X + G.FX0 - 1e-6, "on the fixed-jaw block, not the back wall"


def test_a_carriage_that_overruns_the_soft_limit_crushes_nothing_on_the_gauge(gauged):
    """The gauge is clamped in the lower grip and rides up with the carriage into the open
    upper grip. Everything of it between the jaws lies in the slab the jaws leave free, its
    bridges stop under the upper grip's pins and its top short of the upper grip's floor: at
    every height up to the hard stop (GAUGE_OVERRUN past the soft limit, where the jaws
    stand JAW_CLEAR apart) it touches nothing. The firmware does not yet stop a jog on the
    soft limit, so this is what protects the load cell.

    Requirements 25 (clearances) and 39 (one adjustment, with a gauge)."""
    assert G.GAUGE_OVERRUN == pytest.approx(P.SW_STACK + P.SW_COAST) and G.GAUGE_GAP - G.GAUGE_OVERRUN == pytest.approx(P.JAW_CLEAR)
    assert P.JAW_H - G.GAUGE_UPPER - G.GAUGE_OVERRUN >= 0.5                    # tongue to the upper channel's floor
    pins_lo, pins_hi = G.GUIDE_Z + G.GUIDE_D / 2, P.JAW_H + P.JAW_CLEAR + (P.JAW_H - G.GUIDE_Z) - G.GUIDE_D / 2
    assert G.GAUGE_WEB_Z0 >= pins_lo + 1.0 and G.GAUGE_WEB_Z1 <= pins_hi - 0.5   # the bridges between the two pairs of pins
    assert G.GAUGE_WEB_Z1 - G.GAUGE_WEB_Z0 >= 5.0
    upper = _upper_side(P.JAW_TRAVEL)                                          # the upper jaw backed open
    up = G.place_upper(GZ)
    upper["rods"] = [HW.screw(f) for f in G._placed_fasteners(up, G._grip_fasteners(P.JAW_TRAVEL))]
    upper["pins"] = up * G.guide_pins_local()
    lower = [gauged[k] for k in ("gauge", "carriage_plate", "lower_jaw", "lower_knob")]
    for rise in (0.0, 4.0, 8.0, G.GAUGE_OVERRUN):
        for name, part in upper.items():
            for p in part if isinstance(part, list) else [part]:
                assert all((Pos(0, 0, rise) * m & p).volume < 1e-6 for m in lower), (rise, name)


def test_the_gauge_leaves_a_lane_for_each_grips_tie_and_pin_and_bridges_it_between_the_pins():
    """Each grip's tie and guide pin cross the gauge's slab at +-PIN_Y, so the gauge leaves
    a lane there through its whole height except one bridge: it drops into the lower grip
    past that grip's pair, and the upper grip comes down past it onto the bridge's top. The
    columns beyond the lanes run the tongue's full height and carry the rails, so the rails
    are held over their length, and a bridge spans only its 4.4 mm lane.

    Requirement 39 (one adjustment, with a gauge)."""
    g = G.align_gauge_local()
    lane = P.PIN_Y + G.GAUGE_LANE
    z0, z1 = P.JAW_H - G.GAUGE_LOWER, P.JAW_H + G.GAUGE_GAP + G.GAUGE_UPPER
    assert 2 * G.GAUGE_LANE == pytest.approx(4.4) and P.PIN_Y - G.GAUGE_LANE >= P.SAMPLE_W_MAX / 2
    x = -G.GAUGE_T / 2
    for s in (-1, 1):
        for z in (z0 + 0.5, G.ZM, G.GUIDE_Z, G.GAUGE_WEB_Z0 - 0.1, G.GAUGE_WEB_Z1 + 0.1, z1 - 2.0):   # the lane: open...
            assert not g.is_inside((x, s * P.PIN_Y, z)) and not g.is_inside((x, s * (lane - 0.1), z)), (s, z)
        for z in (G.GAUGE_WEB_Z0 + 0.1, G.GAUGE_WEB_Z1 - 0.1):                                       # ...but for its bridge
            assert g.is_inside((x, s * P.PIN_Y, z)), (s, z)
        for z in (z0 + 0.5, G.ZM, (z0 + z1) / 2, z1 - 2.0):                                         # the column, full height
            assert g.is_inside((x, s * (lane + 0.1), z)) and g.is_inside((x, s * (G.GW + 0.5), z)), (s, z)
    assert G.GAUGE_WEB_Z1 - G.GAUGE_WEB_Z0 == pytest.approx(5.5)


def test_the_gauge_leads_itself_into_an_upper_grip_that_is_half_a_millimetre_out(gauged):
    """The saddle lets the upper grip sit up to 0.5 mm off in X or Y before it is set. As the
    carriage brings the gauge up, the rails' tops reach the upper block first, then the
    tongue's top reaches the jaws: each end has a GAUGE_LEAD chamfer wider than that offset.

    Requirement 39 (one adjustment, with a gauge)."""
    g = gauged["gauge"]
    assert G.GAUGE_LEAD >= 0.5 + 0.3 and G.GAUGE_RAIL[3] > G.GAUGE_UPPER
    for drop, offsets in ((G.GAUGE_RAIL[3] - 0.3, ((0, 0.5), (0, -0.5))), (G.GAUGE_UPPER - 0.3, ((0.5, 0), (-0.5, 0)))):
        for dx, dy in offsets:                                   # the gauge 0.3 mm into the upper grip, the grip offset
            upper = _upper_side(P.JAW_TRAVEL, (dx, dy, 0.0))
            assert all((Pos(0, 0, -drop) * g & part).volume < 1e-6 for part in upper.values()), (drop, dx, dy)


def test_the_gauge_is_a_printed_tool_that_is_in_no_assembly():
    """Requirements 39 (one adjustment, with a gauge) and 55 (one description per part)."""
    assert G.PRINT_UP["align_gauge"] == (1, 0, 0) and G.KIND["align_gauge"] == "printed" and G.QTY["align_gauge"] == 1
    fake = SimpleNamespace(upper_jaw_z0=UZ, soft_hi=CZ)
    assert "align_gauge" in G.print_parts(fake)
    assert "align_gauge" not in G.assembly_parts(fake) and "align_gauge" not in C.moving_parts_at_zero()
    bed = A.on_bed("align_gauge", G.align_gauge_local()).bounding_box()
    assert bed.size.Z == pytest.approx(G.GAUGE_T + G.GAUGE_RAIL[1]) and max(bed.size.X, bed.size.Y) <= 60.0   # lies flat
    assert G.align_gauge(fake).bounding_box().min.Z == pytest.approx(CZ + P.SEAT_TOP + P.JAW_H - G.GAUGE_LOWER)


# --- the carriage's screws and nuts -----------------------------------------------------------
def test_the_carriage_screws_clear_their_holes_and_their_nuts_sit_in_traps(printed):
    """Requirement 19 (no inserts, no tapping)."""
    cp, bc = printed["carriage_plate"], printed["belt_clamp"]
    skin = math.pi / 4 * (P.CLR["M3"] - 0.5) ** 2 * C.CLAMP_NUT_SKIN        # what a clamp screw pierces under its nut's seat
    for f in cp.fasteners:
        sc = HW.screw(f)
        assert (sc & cp).volume < 0.05, f
        assert (sc & bc).volume == pytest.approx(skin if f in _clamp_screws(cp) else 0.0, abs=0.05), f
        if (n := HW.hexnut(f)) is not None:
            assert (n & cp).volume < 0.05 and (n & bc).volume < 0.05, f


def _clamp_screws(cp):
    return [f for f in cp.fasteners if f.size == "M3" and f.nut_at is not None and f.dir == (0, 1, 0)]


def test_the_belt_clamp_screws_go_in_from_the_operators_side_and_no_nut_shows_there(printed):
    """Requirement 50. Four M3 x 16 (a stock length; requirement 71), driven from the front
    like the guide block's four beside them: each head lies at the bottom of a counterbore in
    the plate's front face and bears on 8.6 mm of ear in front of the belt; each nut lies in a trap in
    the belt clamp's rear face, on that trap's floor. The only other screws on the plate's
    front face are the guide block's, and neither kind has a nut there."""
    cp, bc = printed["carriage_plate"], printed["belt_clamp"]
    clamp = _clamp_screws(cp)
    assert len(clamp) == 4 and sorted({round(f.head[0], 2) for f in clamp}) == [P.BELT_X - 5.75, P.BELT_X + 5.75]
    assert sorted({f.head[2] - CZ for f in clamp}) == [-18.0, 18.0]
    for f in clamp:
        x, y, z = f.head
        assert f.length == C.CLAMP_SCREW_L == 16.0 and f.length in HW.STOCK_LEN and HW.record_id(f) == "m3x16"
        assert y == pytest.approx(C.CLAMP_HEAD_Y) and C.EAR_FACE_Y - y == pytest.approx(8.62, abs=0.01)   # ear under the head
        assert cp.is_inside((x + 2.3, y + 0.2, z)) and not cp.is_inside((x + 2.3, y - 0.2, z)), f   # the head's seat
        for yy in (P.PLATE_Y0 + 0.2, (P.PLATE_Y0 + y) / 2):                                   # the counterbore, open to the front
            assert not cp.is_inside((x, yy, z)) and not cp.is_inside((x + C.CB_D / 2 - 0.2, yy, z)), f
        assert HW.screw(f).bounding_box().min.Y >= P.PLATE_Y0 + 1.0                          # the head is well under the face
        nut = HW.hexnut(f).bounding_box()
        assert nut.min.Y == pytest.approx(C.CLAMP_NUT_Y0) and nut.max.Y <= C.CLAMP_Y1 - C.CLAMP_NUT_SINK + 1e-9
        assert nut.min.Y >= C.CLAMP_Y0 + 2.0                                                 # clamp left under the nut
        assert bc.is_inside((x + 2.2, nut.min.Y - 0.2, z)) and not bc.is_inside((x + 2.2, nut.min.Y + 0.2, z)), f
        assert not bc.is_inside((x + 2.2, C.CLAMP_Y1 - 0.1, z))                              # the trap opens on the rear face
    front = [f for f in cp.fasteners if f.dir == (0, 1, 0)]       # everything driven from the front
    assert len(front) == 8 and all(f.nut_at is None or f in clamp for f in front)
    assert not [f for f in cp.fasteners if f.dir == (0, -1, 0)]                              # nothing is driven from behind


def test_a_pair_of_screws_holds_each_belt_end_at_five_times_the_motors_stall_force(printed):
    """Requirement 43. Four clamp screws: a pair across each belt end, at the middle of its
    clamped length. The strip between the two ends holds no belt, and has no screw, hole or
    trap. The clamp's ridges stand in the belt's teeth, so an end slips only by shearing them
    or by lifting the clamp off them. At five times the LDO motor's rated stall force (71 N)
    on top of the pretension, 383 N in one end, the twelve ridges under it carry 5.3 MPa,
    inside what is allowed across layers at stall; and the pair's hand preload, 600 N, is
    1.5 times that pull (8.5 times the stall force), so the clamp stays shut even on teeth
    that were 45-degree ramps without friction (a GT2 tooth's flank is far steeper)."""
    cp, bc = printed["carriage_plate"], printed["belt_clamp"]
    clamp = _clamp_screws(cp)
    for sz in (-1, 1):
        pair = [f for f in clamp if (f.head[2] - CZ) * sz > 0]
        assert sorted(round(f.head[0] - P.BELT_X, 2) for f in pair) == [-5.75, 5.75], sz     # one either side of the belt
        for f in pair:
            assert abs(f.head[2] - CZ) == pytest.approx((P.CLAMP_GAP_Z + P.PLATE_HALF_Z) / 2) == pytest.approx(C.CLAMP_SCREW_DZ)
    for sx in (-1, 1):                                             # between the belt ends: solid ear and solid clamp
        x = P.BELT_X + sx * C.CLAMP_SCREW_DX
        assert all(cp.is_inside((x, y, CZ)) for y in (P.PLATE_Y0 + 0.5, C.CLAMP_HEAD_Y, C.EAR_FACE_Y - 0.5))
        assert all(bc.is_inside((x, y, CZ)) for y in (C.CLAMP_Y0 + 0.5, C.CLAMP_Y1 - 0.5))
    pull = 5 * LT.F_STALL + LT.BELT_PRETENSION
    assert pull == pytest.approx(383.4, abs=1.0)
    ridges = LT.axis_cut(bc, "y", C.CLAMP_Y0 - 0.05, "x").area / 2                           # under one belt end
    assert ridges == pytest.approx(12 * P.BELT_W * 1.0, rel=0.01)
    assert pull / ridges == pytest.approx(5.3, abs=0.1) and pull / ridges <= LT.LIMIT_STALL["across"]
    assert 2 * LT.PRELOAD["M3"] >= 1.5 * pull and 2 * LT.PRELOAD["M3"] / LT.F_STALL == pytest.approx(8.5, abs=0.05)


def test_the_belt_clamp_screws_tips_stop_short_of_the_back_strand():
    """Each screw runs through its nut by 1.2 mm (two pitches and a bit) and ends 5.3 mm
    short of the belt's back strand, which runs past behind the clamp.

    Requirement 25 (clearances)."""
    assert C.BACK_STRAND_Y == pytest.approx(P.BELT_BACK_Y - P.BELT_T / 2)
    for f in _clamp_screws(C.carriage_plate(CZ)):
        tip = f.head[1] + f.length
        nut_far = f.head[1] + f.nut_at + P.NUT_H["M3"]
        assert tip == pytest.approx(C.CLAMP_TIP_Y) and tip >= nut_far + 1.0, f
        assert C.BACK_STRAND_Y - tip >= 1.5 and C.BACK_STRAND_Y - tip == pytest.approx(5.36, abs=0.05), f


def test_the_belt_clamp_screws_clear_the_belt_and_keep_walls_round_their_heads_and_nuts():
    """Requirement 19 (no inserts, no tapping)."""
    for x, _ in C.CLAMP_SCREWS:
        assert abs(x - P.BELT_X) - (P.CLR["M3"] - 0.5) / 2 >= P.BELT_W / 2 + 1.0       # shank to belt edge
        trap = (P.NUT_AF["M3"] + C.CLAMP_NUT_PRESS) / 2
        for half, wall in ((trap, 1.0), (trap + G.C_FOOT, 0.8), (C.CB_D / 2, 1.0)):   # the nut's trap, its mouth, the head's counterbore
            assert min(P.PLATE_X1, P.EAR_X1) - (x + half) >= wall and (x - half) - P.EAR_X0 >= wall
    cp = C.carriage_plate(CZ)                                     # each counterbore lies level in print: it has a teardrop roof
    for x, dz in C.CLAMP_SCREWS:
        tip = CZ + dz + C.CB_D / 2 * 1.3                          # over the circle, under the teardrop's point
        assert C.CB_D > 3.0 and not cp.is_inside((x, P.PLATE_Y0 + 1.0, tip)) and cp.is_inside((x, P.PLATE_Y0 + 1.0, tip + 0.6))


def test_each_clamp_screw_leaves_the_ear_through_its_flat_rear_face(printed):
    """The ear's rear face, where the belt lies, is flat right across and square to both side
    faces, the clamp's own outline, with the house 1 mm round on each corner. Each screw's hole
    comes out through that flat with 1.55 mm of it to the side before the corner's round
    begins: no corner cut crosses a hole, so no knife edge runs along one.

    Requirement 19 (no inserts, no tapping)."""
    cp = printed["carriage_plate"]
    assert C.EAR_BORE_WALL == pytest.approx(1.55) and C.EAR_BORE_WALL >= printcheck.THIN_WALL
    r, y = P.CLR["M3"] / 2, C.EAR_FACE_Y - 0.05
    for x, dz in C.CLAMP_SCREWS:
        z = CZ + dz
        assert not cp.is_inside((x, y, z))                                              # the hole
        for sx in (-1, 1):                                                              # the flat either side of it
            assert all(cp.is_inside((x + sx * (r + u), y, z)) for u in (0.05, 0.4, 0.8, C.EAR_BORE_WALL - 0.05)), (x, sx)
    for xc, sx in ((P.EAR_X0, 1), (P.EAR_X1, -1)):                                      # both rear corners: a 1 mm round
        for z in (CZ - P.PLATE_HALF_Z + 0.3, CZ - C.CLAMP_SCREW_DZ, CZ, CZ + C.CLAMP_SCREW_DZ, CZ + P.PLATE_HALF_Z - 0.3):
            assert cp.is_inside((xc + sx * 0.4, C.EAR_FACE_Y - 0.4, z)), (xc, z)
            assert not cp.is_inside((xc + sx * 0.2, C.EAR_FACE_Y - 0.2, z)), (xc, z)
    rear = [f for f in cp.faces() if f.geom_type.name == "PLANE" and abs(f.normal_at(f.center()).Y) > 0.999
            and abs(f.center().Y - C.EAR_FACE_Y) < 1e-6]
    (flat,) = rear                                                                      # one face, the ear's whole width less its rounds
    assert flat.bounding_box().size.X == pytest.approx(P.EAR_X1 - P.EAR_X0 - 2 * G.R_S)
    upright = [f for f in cp.faces() if f.geom_type.name == "PLANE" and abs(f.normal_at(f.center()).Z) < 1e-6
               and f.center().Y > P.CAR_TOP_Y + 0.5 and P.EAR_X0 - 0.1 < f.center().X < P.EAR_X1 + 0.1]
    assert all(max(abs(f.normal_at(f.center()).X), abs(f.normal_at(f.center()).Y)) > 0.999 for f in upright)   # none askew in plan


def test_the_clamp_nuts_press_into_led_in_traps_whose_seats_are_bridged_by_a_skin_the_screw_pierces(printed):
    """The traps open on the clamp's rear face, 6.35 mm in front of the back strand, where no
    finger holds a nut while its screw pushes on it. Each is 5.6 across flats for the 5.5 nut
    (a printed hexagon comes out a little under: a light press, so the nut stays in on the
    bench) with a 0.6 chamfer round its mouth to lead the nut in. The clamp prints on that
    face, so each seat is a ceiling: one 0.2 layer is left across the screw's hole there, a
    bridge from flat to flat, and the M3 pierces it.

    Requirements 17 (no supports) and 19 (no inserts, no tapping)."""
    cp, bc = printed["carriage_plate"], printed["belt_clamp"]
    assert C.CLAMP_NUT_PRESS == 0.1 and C.CLAMP_NUT_SKIN == 0.2
    assert C.BACK_STRAND_Y - C.CLAMP_Y1 == pytest.approx(6.35, abs=0.01)
    af, seat, c = P.NUT_AF["M3"] + C.CLAMP_NUT_PRESS, C.CLAMP_NUT_Y0, G.C_FOOT
    for f in _clamp_screws(cp):
        x, z = f.head[0], f.head[2]
        for dx, dz in ((0.0, 0.0), (1.2, 0.0), (0.0, -1.2), (2.4, 0.0)):                 # the skin: whole across the hole and round it
            assert bc.is_inside((x + dx, seat - 0.1, z + dz)), f
        assert not bc.is_inside((x, seat - C.CLAMP_NUT_SKIN - 0.1, z)) and not bc.is_inside((x, seat + 0.1, z)), f
        for sx in (-1, 1):                                                               # flats 5.6 apart...
            assert not bc.is_inside((x + sx * (af / 2 - 0.03), seat + 1.0, z)), f
            assert bc.is_inside((x + sx * (af / 2 + 0.03), seat + 1.0, z)), f
            assert not bc.is_inside((x + sx * (af / 2 + c - 0.1), C.CLAMP_Y1 - 0.05, z)), f   # ...and 0.6 wider all round at the mouth
            assert bc.is_inside((x + sx * (af / 2 + c + 0.05), C.CLAMP_Y1 - 0.05, z)), f
            assert bc.is_inside((x + sx * (af / 2 + 0.1), C.CLAMP_Y1 - c - 0.1, z)), f
        nut = HW.hexnut(f)
        assert (nut & bc).volume < 1e-6
        for sx in (-1, 1):                                                               # 0.05 a side: the press
            assert (Pos(sx * 0.1, 0, 0) * nut & bc).volume > 0.02, f
    bed = A.on_bed("belt_clamp", bc)                              # each ceiling is the nut's hexagon, with no hole in it
    seats = [f for f in bed.faces() if f.geom_type.name == "PLANE" and f.normal_at(f.center()).Z < -0.999 and f.center().Z > 0.05]
    assert len(seats) == 4 and all(not f.inner_wires() for f in seats)
    assert all(f.area == pytest.approx(math.sqrt(3) / 2 * af ** 2, rel=1e-3) and f.center().Z == pytest.approx(C.CLAMP_Y1 - seat)
               for f in seats)


# --- in the machine (lays the machine out: slow) ----------------------------------------------
def test_the_soft_travel_covers_500_mm_and_the_jaws_stay_1mm_apart(L):
    """Requirement 2 (travel)."""
    assert L.soft_travel >= P.TRAVEL_REQUIRED
    assert L.upper_jaw_z0 - (L.hard_hi + P.SEAT_TOP + P.JAW_H) == pytest.approx(P.JAW_CLEAR, abs=1e-6)


@pytest.mark.parametrize("frac", [0.0, 0.5, 1.0])
def test_the_carriage_runs_clear_of_everything(L, frac):
    """Requirement 25 (clearances)."""
    stat = {k: v for k, v in A.static_parts(L).items() if not k.startswith("switch")}
    cz = L.soft_lo + frac * L.soft_travel
    assert A.clashes(A.moving_parts(cz), stat) == []


def test_the_gauge_goes_into_the_machine_at_the_top_soft_limit(L):
    """With the carriage at the top soft limit, the real gap is the gauge's, and the gauge at
    its in-use pose touches nothing in the machine (both loose jaws closed to its thickness).

    Requirement 39 (one adjustment, with a gauge)."""
    cz = G.gauge_cz(L)
    assert cz == L.soft_hi and L.upper_jaw_z0 - (cz + P.SEAT_TOP + P.JAW_H) == pytest.approx(G.GAUGE_GAP)
    t = G.GAUGE_T
    closed = {f"{w}_{k}": v for w, loc in (("lower", G.place_lower(cz)), ("upper", G.place_upper(L.upper_jaw_z0)))
              for k, v in G.grip_moving(loc, t).items()}
    stat = A.static_parts(L)
    assert A.clashes({"align_gauge": G.align_gauge(L)}, (stat | A.moving_parts(cz)) | closed) == []
    # carried on up to the hard stop in the lower grip, the upper jaw open: still nothing (the head is above it too)
    over = L.hard_hi - cz
    assert over == pytest.approx(G.GAUGE_OVERRUN)
    opened = {f"upper_{k}": v for k, v in G.grip_moving(G.place_upper(L.upper_jaw_z0), P.JAW_TRAVEL).items()}
    assert A.clashes({"align_gauge": Pos(0, 0, over) * G.align_gauge(L)}, stat | opened) == []


def test_the_upper_grips_shoulders_clear_the_head(L):
    """Requirement 25 (clearances)."""
    stat = A.static_parts(L)
    assert A.clashes({"upper_grip": stat["upper_grip"]}, stat) == []


def test_the_upper_grip_screws_are_reachable_in_the_machine(L):
    """Requirement 20 (reach, in the order it is built)."""
    stat = A.static_parts(L)
    for f in [f for f in stat["upper_grip"].fasteners]:
        results = [T._blockers(f, stat | A.moving_parts(cz)) for cz in (L.soft_lo, L.soft_hi)]
        assert not all(results), (f, results)
