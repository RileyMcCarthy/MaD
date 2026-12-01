"""Drive ends: motor bracket + plate, idler bracket + guard, encoder plate, the two covers
(the motor turret and the encoder pod), and where the motor's and the encoder's leads are held.

    .venv/bin/pytest -q test_drive.py
"""

import math

import pytest
from build123d import GeomType, Pos, Rot, Vector

import assembly as A
import hardware as HW
import loadtrain as LT
import params as P
import parts.drive as D
import test_fit as T
import vitamins as V
from geom import box, cyl_x, cyl_y, cyl_z

PRINTED = ("motor_bracket", "motor_plate", "idler_bracket", "idler_guard", "encoder_plate", "encoder_ring", "motor_cover",
           "encoder_cover", "motor_lead_arm")
GLANDS = (V.GLAND, *V.GLAND_ENDS)             # the gland drawn, and the four ends of what the sources ship
COVERS = ("motor_cover", "encoder_cover")


@pytest.fixture(scope="module")
def drive():
    return D.assembly_parts()


@pytest.fixture(scope="module")
def column():
    return V.column(P.IDLER_Z + 60.0)


def _fasteners(drive):
    return [f for k in PRINTED for f in getattr(drive[k], "fasteners", [])]


# --- printing ---------------------------------------------------------------------------
@pytest.mark.parametrize("name", PRINTED)
def test_each_drive_part_is_one_valid_solid_that_prints_without_support(drive, name):
    """Requirement 17 (no supports)."""
    p = drive[name]
    assert p.is_valid and len(p.solids()) == 1
    bed = A.on_bed(name, p)
    assert T._overhangs(bed) == []
    bb = bed.bounding_box()
    assert max(bb.size.X, bb.size.Y) <= T.BED[0] and bb.size.Z <= T.BED[2]


@pytest.mark.parametrize("name", PRINTED)
def test_no_sliver_faces_or_edges(drive, name):
    """Requirement 17 (no supports)."""
    p = drive[name]
    assert [f.area for f in p.faces() if f.area < 0.5] == []
    assert [e.length for e in p.edges() if e.length < 0.3] == []


# --- fit -------------------------------------------------------------------------------
def test_the_drive_parts_clear_each_other_and_the_column(drive, column):
    """Requirement 25 (clearances)."""
    assert A.clashes(drive, drive) == []
    env = {"motor_env": V.motor_envelope()}           # the motor STEP is a shell: booleans can't see it
    assert A.clashes(env, {k: drive[k] for k in PRINTED}) == []
    assert A.clashes({k: drive[k] for k in PRINTED}, {"column": column}) == []


def test_the_travel_stops_on_the_motor_brackets_top_and_the_idler_brackets_bottom(drive):
    """The bisection in assembly.layout() stops on the motor bracket's top and the idler
    bracket's bottom. The pod stops at the bracket's bottom and the turret's
    roof at the bracket's top; only the turret's rear corner (the pod's, for the pair's sake)
    stands above it, behind the carriage's way.

    Requirement 2 (travel)."""
    top, bottom = P.MOTOR_Z + D.MB_HALF, P.IDLER_Z - D.IDLER_BOTTOM
    assert drive["motor_bracket"].bounding_box().max.Z == pytest.approx(top)
    assert drive["idler_bracket"].bounding_box().min.Z == pytest.approx(bottom)
    mc = drive["motor_cover"]
    assert D.motor_cover_box()[5] == pytest.approx(top) and mc.bounding_box().max.Z == pytest.approx(top + D.POD_CORNER[1])
    assert (mc & box(-200, 200, -200, D.turret_corner()["ya"] - 0.01, top + 0.01, top + 50)).volume < 1e-6
    assert drive["encoder_cover"].bounding_box().min.Z == pytest.approx(bottom)


def test_both_pulleys_are_stock_16_mm_pulleys_with_their_hubs_toward_plus_x(drive):
    """Requirement 35 (bought parts)."""
    f0, f1, h0, h1 = V.pulley_span(+1)
    assert (h1 - f0) == pytest.approx(16.0) and (h1 - h0) == pytest.approx(P.PULLEY_HUB_L)
    assert (f0 + f1) / 2 == pytest.approx(P.BELT_X)
    for name in ("idler_pulley", "drive_pulley"):
        bb = drive[name].bounding_box()
        assert (bb.min.X, bb.max.X) == pytest.approx((f0, h1))
    # idler: clear of both bearings; drive: the hub clears the NEMA boss
    assert f0 - P.POCKET_X0 >= 0.5 and P.IDLER_POCKET_X1 - h1 >= 0.5
    assert V.MOTOR_FACE_X - P.NEMA_BOSS_H - h1 >= 0.5


def test_either_sources_pulley_fits_without_reprinting(drive):
    """Requirement 71: the buy list's limits on the pulley (PULLEY_HUB_L_MAX, PULLEY_FLANGE_D_MAX)
    are what both pockets take. A hub that long still clears the motor's pilot and the idler
    pocket's bearing side by 0.5; a flange that large clears the idler pocket's walls and roof
    by 1.0 (so does the drive pulley's in the motor pocket, over the tension travel).

    Requirements 35 (bought parts) and 71 (bought from McMaster-Carr or Digi-Key)."""
    _, f1, _, _ = V.pulley_span(+1)
    assert P.PULLEY_HUB_L <= P.PULLEY_HUB_L_MAX and P.PULLEY_FLANGE_D <= P.PULLEY_FLANGE_D_MAX
    assert V.MOTOR_FACE_X - P.NEMA_BOSS_H - f1 - 0.5 >= P.PULLEY_HUB_L_MAX
    assert P.IDLER_POCKET_X1 - f1 - 0.5 >= P.PULLEY_HUB_L_MAX
    r = P.PULLEY_FLANGE_D_MAX / 2
    assert min(P.PULLEY_Y - P.POCKET_Y0, P.POCKET_Y1 - P.PULLEY_Y, D.IDLER_ROOF_UP) - r >= 1.0
    assert min(P.PULLEY_Y - (D.MB_Y0 + D.CHEEK), (D.MB_Y1 - D.CHEEK) - P.PULLEY_Y,
               P.MOTOR_Z - D.TENSION - D.MB_INNER, D.MB_ROOF - (P.MOTOR_Z + D.TENSION)) - r >= 1.0


def test_the_encoder_plate_stands_for_the_longest_shaft_sold_and_holds_the_shortest():
    """Requirement 71: the encoder's shaft runs 12.5 to 15 mm at the two sources. The plate's
    face is placed for the longest, so its tip reaches no deeper than COUPLER_X1 - 11 (the
    coupler's own half and a millimetre's gap to the idler shaft's end); the shortest still
    has 8 mm inside the coupler. A body up to ENC_BODY_D_MAX x ENC_BODY_L_MAX fits the pod
    with the air behind it.

    Requirements 35 (bought parts) and 71 (bought from McMaster-Carr or Digi-Key)."""
    lo, hi = P.ENC_SHAFT_L_RANGE
    assert lo <= P.ENC_SHAFT_L <= hi
    for length in (lo, hi):
        tip = V.ENC_BOSS_FACE - length
        assert tip >= V.COUPLER_X1 - 11.0 - 1e-9 and V.COUPLER_X1 - tip >= 8.0, length
    assert V.ENC_BOSS_FACE == pytest.approx(V.COUPLER_X1 - 11.0 + hi)
    assert V.SHAFT_X1 <= V.COUPLER_X1 - 11.0 - 0.5                                   # the idler shaft's end short of it
    x0, x1, y0, y1, z0, z1 = D.encoder_cover_box()
    assert x1 - D.COVER_WALL - (V.ENC_BODY_FACE + P.ENC_BODY_L_MAX) >= 0.5
    assert P.ENC_BODY_D_MAX / 2 <= min(P.PULLEY_Y - (y0 + D.COVER_WALL), (y1 - D.COVER_WALL) - P.PULLEY_Y) - 0.5
    assert V.counts_per_mm() == pytest.approx(4 * P.ENC_PPR / (P.PULLEY_TEETH * P.GT2_PITCH)) == pytest.approx(60.0)



def test_the_encoders_gland_is_a_rigid_hex_and_the_one_drawn_is_14_out_15_from_the_rear_end():
    """The cord leaves the bought encoder through a rigid gland, not a boot. The one drawn is the
    owner's: a hex 10 across flats standing 14 mm out of the body's side, 15 mm in from the
    body's rear end, on a 5 mm cord. The cord cannot bend before the gland's tip, so the tip
    (gland_tip) is where its path and its first bend start. The gland is part of the encoder's
    solid at whatever clock it is given, so every clash and sweep check sees it. A gland is
    given as (tip above the body's side, axis from the body's FACE): the face is the plate's
    datum, and the sources' bodies differ in length.

    Requirements 35 (bought parts) and 63 (the harness is part of the model)."""
    assert (P.ENC_OUTLET_H, P.ENC_OUTLET_IN, P.ENC_GLAND_AF, P.ENC_LEAD_D) == (14.0, 15.0, 10.0, 5.0)
    assert P.ENC_LEAD_D_MAX >= P.ENC_LEAD_D and P.ENC_OUTLET_CLOCK == 56.0
    assert V.GLAND == (P.ENC_OUTLET_H, P.ENC_L - P.ENC_OUTLET_IN) == (14.0, 20.0)
    xg = V.ENC_BODY_FACE + P.ENC_L - P.ENC_OUTLET_IN
    for clock in _clocks():
        g = V.encoder_gland(clock)
        a = math.radians(clock)
        tip = D.gland_tip(clock)
        assert tip == pytest.approx((xg, P.PULLEY_Y + (P.ENC_D / 2 + P.ENC_OUTLET_H) * math.cos(a),
                                     P.IDLER_Z + (P.ENC_D / 2 + P.ENC_OUTLET_H) * math.sin(a)))
        far = max(math.hypot(v.Y - P.PULLEY_Y, v.Z - P.IDLER_Z) for v in g.vertices())
        assert far == pytest.approx(math.hypot(P.ENC_D / 2 + P.ENC_OUTLET_H, P.ENC_GLAND_AF / 2), abs=0.01)      # its tip's flats' edges
        inside = Vector(*tip) - Vector(0, math.cos(a), math.sin(a)) * 0.2
        across = Vector(0, -math.sin(a), math.cos(a))
        for side, reach in ((Vector(1, 0, 0), P.ENC_GLAND_AF / math.sqrt(3)), (across, P.ENC_GLAND_AF / 2)):   # corner, flat
            assert g.is_inside(inside + side * (reach - 0.1)) and not g.is_inside(inside + side * (reach + 0.1))
            assert g.is_inside(inside - side * (reach - 0.1)) and not g.is_inside(inside - side * (reach + 0.1))
        assert not g.is_inside(Vector(*tip) + Vector(0, math.cos(a), math.sin(a)) * 0.2)
        enc = V.encoder(clock)
        assert (g & enc).volume == pytest.approx(g.volume, rel=1e-6) and (g & V.encoder_envelope()).volume > 1.0
    assert (V.encoder_gland() & V.encoder()).volume == pytest.approx(V.encoder_gland().volume, rel=1e-6)   # the drawn one: nominal


def test_the_gland_ranges_are_what_the_sources_ship_and_the_room_checks_stand_at_their_ends():
    """Two kinds of this encoder are sold: the gland near the body's rear end and short, or
    mid-body and long. The ranges take both with a margin: the tip 3 to 15 mm above the body's
    side, the axis 5 to 17 mm from the rear end, a hex up to 13 across flats, a cord up to 7 mm.
    Measured as the room checks need them, from the body drawn: the longest gland on the largest
    body (Ø39) stands half a millimetre further out, and along the body the gland lies anywhere
    from 17 in on a 35 mm body to 5 in on the longest (36.5), 18 to 31.5 mm from the face. The
    one drawn lies inside all of them. The largest gland for the checks is a round across the
    hex's corners: how its flats stand is not known.

    Requirements 35 (bought parts) and 71 (bought from McMaster-Carr or Digi-Key)."""
    assert P.ENC_OUTLET_H_RANGE == (3.0, 15.0) and P.ENC_OUTLET_IN_RANGE == (5.0, 17.0)
    assert (P.ENC_GLAND_AF_MAX, P.ENC_LEAD_D_MAX, P.ENC_BODY_D_MAX, P.ENC_BODY_L_MAX) == (13.0, 7.0, 39.0, 36.5)
    assert V.GLAND_OUT_RANGE == (3.0, 15.5) and V.GLAND_ALONG_RANGE == (18.0, 31.5)
    assert sorted(V.GLAND_ENDS) == [(3.0, 18.0), (3.0, 31.5), (15.5, 18.0), (15.5, 31.5)]
    assert V.GLAND_OUT_RANGE[0] <= V.GLAND[0] <= V.GLAND_OUT_RANGE[1] and V.GLAND_ALONG_RANGE[0] <= V.GLAND[1] <= V.GLAND_ALONG_RANGE[1]
    assert P.ENC_OUTLET_H_RANGE[0] <= P.ENC_OUTLET_H <= P.ENC_OUTLET_H_RANGE[1] and P.ENC_GLAND_AF <= P.ENC_GLAND_AF_MAX
    assert P.ENC_OUTLET_IN_RANGE[0] <= P.ENC_OUTLET_IN <= P.ENC_OUTLET_IN_RANGE[1]
    for gland in V.GLAND_ENDS:
        out, along = gland
        g = V.gland_largest(P.ENC_OUTLET_CLOCK, gland)
        a = math.radians(P.ENC_OUTLET_CLOCK)
        tip = Vector(*D.gland_tip(P.ENC_OUTLET_CLOCK, gland))
        assert tip.X == pytest.approx(V.ENC_BODY_FACE + along) and math.hypot(tip.Y - P.PULLEY_Y, tip.Z - P.IDLER_Z) == pytest.approx(P.ENC_D / 2 + out)
        r = P.ENC_GLAND_AF_MAX / math.sqrt(3)                                              # across corners: 7.5
        axis = Vector(0, math.cos(a), math.sin(a))
        for side in (Vector(1, 0, 0), Vector(0, -math.sin(a), math.cos(a))):
            assert g.is_inside(tip - axis * 0.2 + side * (r - 0.1)) and not g.is_inside(tip - axis * 0.2 + side * (r + 0.1))
        assert not g.is_inside(tip + axis * 0.2)
    body = V.body_largest().bounding_box()
    assert (body.size.X, body.size.Y) == pytest.approx((P.ENC_BODY_L_MAX, P.ENC_BODY_D_MAX)) and body.min.X == pytest.approx(V.ENC_BODY_FACE)


def test_a_substitute_motor_must_fall_inside_the_limits_the_buy_list_prints():
    """Requirement 71: the LDO-42STH40-1684AC is the motor drawn and counted; a substitute fits if
    its torque per amp, phase resistance and rated current lie inside the limits, and so does
    the motor drawn. Its lead plugs into a socket on the body's underside at its rear end,
    which the deck's lead window lies under.

    Requirements 43 (overload) and 71 (bought from McMaster-Carr or Digi-Key)."""
    kt = P.NEMA_HOLD_NM / P.NEMA_RATED_A
    assert P.NEMA_KT_RANGE[0] <= kt <= P.NEMA_KT_RANGE[1], kt
    assert P.NEMA_R_PHASE <= P.NEMA_R_MAX and P.NEMA_RATED_A >= P.NEMA_RATED_MIN
    sb = V.motor_socket().bounding_box()
    w, proud, along = P.NEMA_SOCKET
    assert (sb.size.Y, sb.min.Z, sb.max.X) == pytest.approx((w, P.MOTOR_Z - P.NEMA_W / 2 - proud, V.MOTOR_FACE_X + P.NEMA_L))
    assert (V.motor_socket() & V.motor_envelope()).volume == pytest.approx(V.motor_socket().volume, rel=1e-6)
    x0, x1, y0, y1 = P.MOTOR_LEAD_WINDOW
    assert x0 <= sb.min.X and sb.max.X <= x1 and y0 <= sb.min.Y and sb.max.Y <= y1


def test_nothing_printed_comes_near_the_motors_socket_wherever_it_stands_in_the_bodys_rear_half(drive):
    """Where the lead's socket stands along the motor's body is on no drawing. Drawn at the rear
    end or half the body's length nearer the plate, at either end of the tension travel, it is
    over the deck's lead window and 10 mm or more from every printed drive part.

    Requirement 35 (bought parts)."""
    x0, x1, y0, y1 = P.MOTOR_LEAD_WINDOW
    printed = [drive[n] for n in ("motor_bracket", "motor_plate", "motor_cover", "motor_lead_arm")]
    for back in (0.0, P.NEMA_L / 2):
        for dz in (-D.TENSION, D.TENSION):
            sock = Pos(-back, 0, dz) * V.motor_socket()
            sb = sock.bounding_box()
            assert x0 <= sb.min.X and sb.max.X <= x1 and y0 <= sb.min.Y and sb.max.Y <= y1, back
            assert min(p.distance_to(sock) for p in printed) >= 10.0, (back, dz)


def test_the_rail_is_placed_by_its_top_end_and_either_length_takes_its_screws():
    """Requirement 71: the two sellers stock 595 and 600 mm rails. Its top end is fixed at
    RAIL_TOP_Z; at either length its holes stand symmetric about its middle, at least
    RAIL_END_MIN from each end, and both lengths have the same count (24). The counterbore
    is HIWIN's.

    Requirements 2 (travel) and 71 (bought from McMaster-Carr or Digi-Key)."""
    for length in P.RAIL_LENGTHS:
        holes = int((length - 2 * P.RAIL_END_MIN) // P.RAIL_PITCH) + 1
        end = (length - (holes - 1) * P.RAIL_PITCH) / 2
        assert holes == 24 and end >= P.RAIL_END_MIN, length
    assert (P.RAIL_Z0, P.RAIL_Z0 + P.RAIL_LEN) == pytest.approx((P.RAIL_TOP_Z - P.RAIL_LEN, P.RAIL_TOP_Z))
    zs = V.rail_screw_z()
    assert len(zs) == P.RAIL_HOLES == 24 and (zs[0], zs[-1]) == pytest.approx((137.5, 712.5))
    assert zs[0] - P.RAIL_Z0 == pytest.approx(P.RAIL_Z0 + P.RAIL_LEN - zs[-1])
    assert P.RAIL_CBORE == (6.0, 4.5) and P.RAIL_CBORE_MIN <= P.RAIL_CBORE[1]
    rb = V.rail()
    probe = Vector(P.RAIL_X, P.RAIL_TOP_Y + P.RAIL_CBORE[1] - 0.2, zs[0])
    assert not rb.is_inside(probe) and rb.is_inside(probe + Vector(0, 0.4, 0))


def _cut_rail(ends: tuple[float, float], holes: int, lost: tuple[int, int], keep: tuple[float, float]) -> tuple[float, int]:
    """A rail with `holes` holes and `ends` (each from the end hole's centre to the rail's end),
    cut at each end `lost` holes in and to `keep` past the last hole kept there: (its length, its
    holes). A cut takes metal off, never adds it."""
    for e, n, k in zip(ends, lost, keep):
        assert 0.0 <= e + n * P.RAIL_PITCH - k and k < P.RAIL_PITCH, (e, n, k)                # the cut lies past the holes lost
    holes -= sum(lost)
    return (holes - 1) * P.RAIL_PITCH + sum(keep), holes


def test_the_bought_635_rail_cuts_to_a_length_the_frame_takes_whatever_its_end_holes():
    """The rail is bought 635 mm long (HIWIN MGN-R12-R635, Digi-Key; HIWIN's MG catalogue, table
    2-4-15: MGNR12 pitch 25, standard end 10, and an end no longer than half a pitch). 635 is not
    a standard length, so its ends are one of: HIWIN's symmetric 17.5 (25 holes) or 5 (26 holes),
    or a seller's cut from a long rail, with a factory 10 at one end and 25 at the cut end. With
    17.5 or 5 at both ends, one cut cannot leave 12.5 at both: the builder cuts each end, 12.5
    past its last hole kept (17.5 ends: 5 off one end and 30 off the other; 5 ends: 17.5 off
    each), and has 600 with 24 holes. With a factory 10 at one end, that end stays and the other
    is cut 10 past its last hole: 595 with 24 holes and 10 at each end. Both are lengths the
    frame takes (RAIL_LENGTHS); one 35 mm cut, leaving 17.5 and 7.5, is not.

    Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    assert P.RAIL_PITCH == 25.0 and P.RAIL_END == 12.5 == P.RAIL_PITCH / 2 and P.RAIL_LENGTHS == (595.0, 600.0)
    layouts = {"HIWIN 17.5": ((17.5, 17.5), 25), "HIWIN 5": ((5.0, 5.0), 26), "factory 10": ((10.0, 25.0), 25)}
    for ends, holes in layouts.values():
        assert (holes - 1) * P.RAIL_PITCH + sum(ends) == 635.0
    end = (P.RAIL_END, P.RAIL_END)
    assert _cut_rail(*layouts["HIWIN 17.5"], (0, 1), end) == (P.RAIL_LEN, P.RAIL_HOLES) == (600.0, 24)
    assert _cut_rail(*layouts["HIWIN 5"], (1, 1), end) == (600.0, 24)
    assert {17.5 - 5.0, 17.5 + P.RAIL_PITCH - 30.0, 5.0 + P.RAIL_PITCH - 17.5} == {P.RAIL_END}   # the README's cuts
    assert _cut_rail(*layouts["factory 10"], (0, 1), (10.0, P.RAIL_END_MIN)) == (595.0, 24)
    with pytest.raises(AssertionError):                                                  # a factory 10 cannot become 12.5
        _cut_rail(*layouts["factory 10"], (0, 1), end)
    length, _ = _cut_rail(*layouts["HIWIN 17.5"], (0, 1), (17.5, 7.5))                   # one 35 mm cut
    assert length == 600.0 and 7.5 < P.RAIL_END_MIN


def test_the_idler_grub_can_be_reached_from_below_before_the_guard_goes_in(drive):
    """Requirement 20 (reach, in the order it is built)."""
    (gx, gy, gz), d = V.pulley_grub(P.IDLER_Z)
    assert d == (0, 0, 1)
    tool = cyl_z(gz - 0.3 - T.TOOL_L, gz - 0.3, gx, gy, P.KEY["M2"] + 2.0)       # 1.5 mm key (M3 grub)
    fitted = ("idler_bracket", "bearings", "idler_shaft", "coupler", "encoder", "encoder_plate", "rail")
    assert [k for k in fitted if (tool & drive[k]).volume > 0.5] == []


def test_the_drive_grub_is_set_on_the_bench_before_the_motor_goes_on_its_plate(drive):
    """With the bare motor on the bench nothing is round the hub: only the motor's own
    boss is near, and the grub's key clears it.

    Requirement 20 (reach, in the order it is built)."""
    (gx, gy, gz), _ = V.pulley_grub(P.MOTOR_Z)
    tool = cyl_z(gz - 0.3 - T.TOOL_L, gz - 0.3, gx, gy, P.KEY["M2"] + 2.0)
    assert (tool & V.motor_envelope()).volume < 0.5


def test_the_idler_pulley_drops_into_its_pocket_from_below(drive):
    """Requirement 20 (reach, in the order it is built)."""
    ip = drive["idler_pulley"]
    for dz in (0.0, 5.0, 10.0, 20.0, 30.0):
        assert (Pos(0, 0, -dz) * ip & drive["idler_bracket"]).volume < 1e-3


def test_the_guard_slides_in_from_the_front_with_the_pulley_in_place(drive):
    """Requirement 20 (reach, in the order it is built)."""
    others = {k: drive[k] for k in ("idler_bracket", "idler_pulley", "idler_shaft", "bearings")}
    y0 = D.ARM_Y[0][0]
    span = (P.POCKET_Y1 - D.GUARD_GAP) - y0
    for dy in (0.0, 0.25, 0.5, 0.75, 1.0):
        assert A.clashes({"g": Pos(0, -dy * (span + 1.0), 0) * drive["idler_guard"]}, others) == []


def test_the_guard_sits_on_its_45_degree_lips(drive):
    """Dropped 0.5 mm, the guard meets the bracket: its lips carry it.

    Requirement 11 (pinch points)."""
    g = Pos(0, 0, -0.5) * drive["idler_guard"]
    assert (g & drive["idler_bracket"]).volume > 1.0


def test_the_guards_way_has_no_ledge_over_it_and_its_way_in_is_one_bridge_clear_of_the_guard(drive):
    """The bracket prints standing on its underside, so the top of the guard's groove is a
    ceiling. Inside the pocket the groove's sides turn back in at 45 degrees above the guard:
    no flat ledge hangs over it. Through the front wall the way in keeps its width under one
    flat bridge, held on both walls and under the printer's limit, GUARD_ENTRY_SAG above the
    guard's room so its sag never reaches the guard, and no opening taller than that is left
    over the guard there.

    Requirement 17 (no supports)."""
    ib, guard = drive["idler_bracket"], drive["idler_guard"]
    _, zb, _, g0 = D._idler_z()
    gd = D.GROOVE_D
    assert gd == pytest.approx(D.GUARD_T + D.GUARD_GAP) and D.PRINT_UP["idler_bracket"] == (0, 0, 1)
    ym = (P.POCKET_Y0 + P.POCKET_Y1) / 2
    for s, x in ((-1, P.POCKET_X0), (1, P.IDLER_POCKET_X1)):
        assert not ib.is_inside(Vector(x + s * (gd - 0.2), ym, g0 + gd))                    # the groove's full reach
        for up in (0.5, 1.0, 1.5, 2.0):                                                     # above it: back in at 45 degrees
            assert not ib.is_inside(Vector(x + s * (gd - up - 0.15), ym, g0 + gd + up)), (s, up)
            assert ib.is_inside(Vector(x + s * (gd - up + 0.15), ym, g0 + gd + up)), (s, up)
    ye = (D.ARM_Y[0][0] + P.POCKET_Y0) / 2                                                  # in the front wall
    top = g0 + gd + D.GUARD_ENTRY_SAG
    assert 0.4 <= D.GUARD_ENTRY_SAG <= 0.8
    xc = (P.POCKET_X0 + P.IDLER_POCKET_X1) / 2
    assert not ib.is_inside(Vector(xc, ye, top - 0.05)) and ib.is_inside(Vector(xc, ye, top + 0.05))
    span = P.IDLER_POCKET_X1 - P.POCKET_X0 + 2 * (gd - D.GUARD_ENTRY_SAG)
    assert span <= T.BRIDGE_MAX
    for s, x in ((-1, P.POCKET_X0), (1, P.IDLER_POCKET_X1)):                                # held at both ends
        assert ib.is_inside(Vector(x + s * (gd - D.GUARD_ENTRY_SAG + 0.2), ye, top - 0.05))
    assert top - guard.bounding_box().max.Z == pytest.approx(D.GUARD_GAP + D.GUARD_ENTRY_SAG) and top - guard.bounding_box().max.Z <= 1.2
    assert T._overhangs(A.on_bed("idler_bracket", ib)) == []


def test_the_guards_long_edges_end_in_a_flat_not_a_knife_edge(drive):
    """The guard prints wide face down with GUARD_GAP a side in its groove. Its two long edges
    are cut back to a GUARD_EDGE flat, so the first layers' spread is inside the fit.

    Requirement 17 (no supports)."""
    guard = drive["idler_guard"]
    _, _, _, g0 = D._idler_z()
    t, e = D.GUARD_T, D.GUARD_EDGE
    gb = guard.bounding_box()
    assert 0.4 < e <= t / 3 and D.PRINT_UP["idler_guard"] == (0, 0, -1)
    assert (gb.min.X, gb.max.X) == pytest.approx((P.POCKET_X0 + D.GUARD_GAP - t + e, P.IDLER_POCKET_X1 - D.GUARD_GAP + t - e))
    ym = (gb.min.Y + gb.max.Y) / 2
    for z in (g0 + t - 0.05, g0 + t - e + 0.05):                                            # upright over the flat's height
        assert guard.is_inside(Vector(gb.max.X - 0.05, ym, z)) and guard.is_inside(Vector(gb.min.X + 0.05, ym, z))
    assert not guard.is_inside(Vector(gb.max.X - 0.05, ym, g0 + t - e - 0.15))             # 45 degrees below it
    yp = (P.POCKET_Y0 + P.POCKET_Y1) / 2                                                    # GUARD_GAP a side, and more at the flats
    ib = drive["idler_bracket"]
    for s, x in ((-1, gb.min.X), (1, gb.max.X)):
        assert not ib.is_inside(Vector(x + s * (D.GUARD_GAP + e / 2 - 0.05), yp, g0 + t - e / 2))
        assert ib.is_inside(Vector(x + s * (D.GUARD_GAP + e / 2 + 0.05), yp, g0 + t - e / 2))


def test_the_motor_plate_slides_in_and_runs_its_tension_travel(drive):
    """Requirement 25 (clearances)."""
    group = {k: drive[k] for k in ("motor_plate", "drive_pulley")} | {"motor": V.motor_envelope()}   # the STEP is a shell
    for move in [Pos(dx, 0, 0) for dx in (0.0, 5.0, 15.0, 30.0)] + [Pos(0, 0, s) for s in (-D.TENSION, D.TENSION)]:
        assert A.clashes({k + "_": move * v for k, v in group.items()}, {"motor_bracket": drive["motor_bracket"]}) == []


@pytest.mark.parametrize("cz", [200.0, 450.0, 690.0])
def test_the_belt_runs_through_the_guard_slots(drive, cz):
    """Requirement 11 (pinch points)."""
    guards = {k: drive[k] for k in ("motor_bracket", "motor_plate", "idler_bracket", "idler_guard")}
    assert A.clashes({"belt": V.belt(cz)}, guards) == []


# --- guarding: nothing bigger than a belt slot opens round a pulley ---------------------
def _openings(slab, blockers, axis):
    """The through-openings in `slab` (a box filling one pocket wall, face to face): what is
    left after the blockers, kept only where it runs the wall's whole thickness along `axis`.
    Each is (its two cross dimensions, sorted; 2 x area / perimeter of its cross-section)."""
    i = "xyz".index(axis)
    left = slab
    for b in blockers:
        if not left.solids():
            return []                              # nothing left: the wall is solid
        left = left - b
    sb = slab.bounding_box()
    lo, hi = tuple(sb.min)[i], tuple(sb.max)[i]
    out = []
    for s in left.solids():
        bb = s.bounding_box()
        if tuple(bb.min)[i] < lo + 1e-3 and tuple(bb.max)[i] > hi - 1e-3:
            ends = []                              # judge the passage by its narrower end
            for v in (lo, hi):
                faces = [f for f in s.faces() if abs(tuple(f.center())[i] - v) < 1e-3]
                if faces:
                    f = max(faces, key=lambda f: f.area)
                    fb = f.bounding_box()
                    dims = sorted(tuple(fb.size)[k] for k in range(3) if k != i)
                    ends.append((round(2 * f.area / sum(e.length for e in f.edges()), 2), dims))
            w, dims = min(ends) if ends else (0.0, [0.0, 0.0])
            out.append((dims, w))
    return out


def _slot_ok(dims, w):
    sx, sy = D.BELT_SLOT
    return (dims[0] <= sy + 0.05 and dims[1] <= sx + 0.05) or w <= 1.2     # a belt slot, or a fit gap


def _pocket_faces(x0, x1, y0, y1, z0, z1, walls):
    """One box per wall of a pocket, filling the wall from the pocket's face out through its
    thickness (walls = -x, +x, -y, +y, -z, +z thicknesses), 0.05 short of each surface."""
    e = 0.05
    wx0, wx1, wy0, wy1, wz0, wz1 = walls
    return [
        ("x", box(x0 - e, x0 - wx0 + e, y0, y1, z0, z1)), ("x", box(x1 + e, x1 + wx1 - e, y0, y1, z0, z1)),
        ("y", box(x0, x1, y0 - e, y0 - wy0 + e, z0, z1)), ("y", box(x0, x1, y1 + e, y1 + wy1 - e, z0, z1)),
        ("z", box(x0, x1, y0, y1, z0 - e, z0 - wz0 + e)), ("z", box(x0, x1, y0, y1, z1 + e, z1 + wz1 - e)),
    ]


def _motor_pocket_openings(drive, column, more=()) -> list:
    """What opens in the motor pocket's six walls beyond a belt slot or a fit gap, with `more` fitted."""
    blockers = [drive[k] for k in ("motor_bracket", "motor_plate", "drive_pulley")] + [V.motor_envelope(), column]
    blockers += [HW.screw(f) for f in _fasteners(drive)] + list(more)
    y0, y1 = D.MB_Y0 + D.CHEEK, D.MB_Y1 - D.CHEEK
    bad = []
    walls = (P.POCKET_X0 - P.HALF, D.PLATE_X1 - P.POCKET_X1, D.CHEEK, D.CHEEK,
             D.MB_INNER - (P.MOTOR_Z - D.MB_HALF), P.MOTOR_Z + D.MB_HALF - D.MB_ROOF)
    for axis, slab in _pocket_faces(P.POCKET_X0, P.POCKET_X1, y0, y1, D.MB_INNER, D.MB_ROOF, walls):
        bad += [(axis, o) for o in _openings(slab, blockers, axis) if not _slot_ok(*o)]
    return bad


def test_the_motor_pocket_opens_only_at_the_belt_slots_and_the_tension_keys_hole(drive, column):
    """Requirement 11: no opening over 8 x 3 within 10 mm of a pulley. With the turret on, the
    pocket has none at all. With it lifted to set the belt, one more hole is open: the tension
    key's, through the roof, and it stands 15 mm or more from the pulley wherever the plate is
    in its tension travel."""
    assert _motor_pocket_openings(drive, column, [drive["motor_cover"]]) == []
    (axis, (dims, _)), = _motor_pocket_openings(drive, column)
    tx, ty = D.TENSION_XY
    r = D.TENSION_KEY_D / 2
    assert axis == "z" and dims == pytest.approx([2 * r, r * (1 + math.sqrt(2))], abs=0.01)   # its teardrop: the roof prints upright
    way = cyl_z(D.MB_ROOF, P.MOTOR_Z + D.MB_HALF, tx, ty, D.TENSION_KEY_D)
    assert (way & drive["motor_bracket"]).volume < 1e-6                                      # that opening is the key's way
    for dz in (-D.TENSION, 0.0, D.TENSION):
        assert way.distance_to(Pos(0, 0, dz) * drive["drive_pulley"]) >= 15.0, dz


def test_the_idler_pocket_has_no_opening_bigger_than_a_belt_slot(drive, column):
    """Requirement 11 (pinch points)."""
    blockers = [drive[k] for k in ("idler_bracket", "idler_guard", "idler_shaft", "bearings", "idler_pulley")] + [column]
    blockers += [HW.screw(f) for f in _fasteners(drive)]
    z, zb, zt, g0 = D._idler_z()
    top = z + P.PULLEY_FLANGE_D / 2 + 2.0
    walls = (P.POCKET_X0 - P.HALF, V.OUTER_WALL_X1 - P.IDLER_POCKET_X1, P.POCKET_Y0 - D.ARM_Y[0][0],
             D.ARM_Y[1][1] - P.POCKET_Y1, D.GUARD_T, zt - top)
    bad = []
    for axis, slab in _pocket_faces(P.POCKET_X0, P.IDLER_POCKET_X1, P.POCKET_Y0, P.POCKET_Y1, g0 + D.GUARD_T,
                                    top, walls):
        bad += [(axis, o) for o in _openings(slab, blockers, axis) if not _slot_ok(*o)]
    assert bad == []


def test_the_opening_check_catches_a_hole_in_a_wall():
    """Requirement 11 (pinch points)."""
    wall = box(0, 3, -10, 10, -10, 10) - cyl_x(-1, 4, 0, 0, 5.0)
    assert [o for o in _openings(box(0.05, 2.95, -5, 5, -5, 5), [wall], "x") if not _slot_ok(*o)]
    slotted = box(0, 3, -10, 10, -10, 10) - box(-1, 4, -4, 4, -1.5, 1.5)          # an 8 x 3 slot passes
    assert [o for o in _openings(box(0.05, 2.95, -5, 5, -5, 5), [slotted], "x") if not _slot_ok(*o)] == []


# --- fasteners -------------------------------------------------------------------------
def test_every_extrusion_screw_fully_engages_its_t_nut_without_bottoming(drive):
    """Requirements 19 (no inserts, no tapping) and 47 (nothing loosens)."""
    frame = [f for f in _fasteners(drive) if f.entry is not None]
    assert len(frame) == 6                              # four at the motor bracket, two at the idler bracket
    for f in frame:
        h2f = (Vector(*f.entry) - Vector(*f.head)).length
        assert f.length - h2f - (P.SLOT_LIP + 0.3) >= P.TNUT_ENGAGE["M5"], f
        assert f.length - h2f <= P.SLOT_DEPTH, f
        assert f.length in HW.STOCK_LEN


def _roof_skins() -> list:
    """The one-layer skins the motor bracket leaves across its four M4 holes at its nut slots'
    roofs (the print's bridges): each screw pierces its own the first time it goes in."""
    x = D.EAR_NUT_X0 + P.NUT_H["M4"] + 0.4
    return [cyl_x(x - 0.01, x + D.ROOF_SKIN + 0.01, y, zz, P.CLR["M4"])
            for y in D.EAR_Y for zz in (P.MOTOR_Z - D.EAR_DZ, P.MOTOR_Z + D.EAR_DZ)]


def test_screws_clear_their_holes_and_nuts_sit_in_their_slots(drive):
    """Every screw passes its holes and every nut sits free in its slot. The motor bracket's
    sacrificial roof skins are the only printed material a screw has to go through.

    Requirement 19 (no inserts, no tapping)."""
    printed = {k: drive[k] for k in PRINTED}
    skins = sum(_roof_skins()[1:], _roof_skins()[0])
    printed["motor_bracket"] = printed["motor_bracket"] - skins
    for f in _fasteners(drive):
        assert [k for k, v in printed.items() if (HW.screw(f) & v).volume > 0.05] == [], f
        if (n := HW.hexnut(f)) is not None:
            assert [k for k, v in printed.items() if (n & v).volume > 0.05] == [], f


def test_each_m4_nut_slots_roof_in_the_motor_bracket_prints_as_one_bridge_under_a_skin_the_screw_pierces(drive):
    """Printed +X up, each M4 side slot's roof is a bridge the nut is pulled up against. The
    screw's hole starts ROOF_SKIN (one layer) above it, so the bridge has no hole in it and no
    line of it ends in mid-air, and the slot is one layer deeper than the nut's room for the
    bridge's sag. The nut still slides in from the side.

    Requirements 17 (no supports) and 19 (no inserts, no tapping)."""
    mb = drive["motor_bracket"]
    t = P.NUT_H["M4"] + 0.4
    roof = D.EAR_NUT_X0 + t
    assert D.ROOF_SKIN == pytest.approx(0.2) and D.PRINT_UP["motor_bracket"] == (1, 0, 0)
    for skin in _roof_skins():
        assert (skin & mb).volume == pytest.approx(math.pi * (P.CLR["M4"] / 2) ** 2 * D.ROOF_SKIN, rel=0.02)
    for y in D.EAR_Y:
        for zz in (P.MOTOR_Z - D.EAR_DZ, P.MOTOR_Z + D.EAR_DZ):
            assert mb.is_inside(Vector(roof + D.ROOF_SKIN / 2, y, zz))                      # the skin
            assert not mb.is_inside(Vector(roof + D.ROOF_SKIN + 0.1, y, zz))                # the hole above it
            assert not mb.is_inside(Vector(D.EAR_NUT_X0 - D.ROOF_SKIN + 0.05, y, zz + 3.0))  # the slot's floor, a layer down
            assert mb.is_inside(Vector(D.EAR_NUT_X0 - D.ROOF_SKIN - 0.05, y, zz + 3.0))
    bed = A.on_bed("motor_bracket", mb)
    assert T._overhangs(bed) == []
    for f in drive["motor_plate"].fasteners:
        if f.side_nut:                                                                       # drawn against the roof
            assert f.head[0] - f.nut_at == pytest.approx(roof)


def test_every_drive_screw_can_be_reached_in_assembly_order(drive):
    """The straight-driver check of test_fit, but against the part itself too (test_fit's
    prefix match on `before` drops "motor_bracket" along with "motor").

    Requirement 20 (reach, in the order it is built)."""
    everything = drive | A.moving_parts((P.MOTOR_Z + P.IDLER_Z) / 2)
    blocked = []
    for f in _fasteners(drive):
        if f.bench:
            continue
        tool = T._tool(f)
        hit = [k for k, v in everything.items() if k not in f.before and (tool & v).volume > 0.5]
        if hit:
            blocked.append((f.size, f.head, hit))
    assert blocked == []


def test_both_brackets_take_m5_x_16_into_the_column(drive):
    """The column screws' heads sit COL_CLAMP from the column face, which makes them M5 x 16,
    the machine's most common screw.

    Requirement 19 (no inserts, no tapping)."""
    frame = [f for f in _fasteners(drive) if f.entry is not None]
    assert [f.length for f in frame] == [16.0] * 6
    for f in frame:
        assert f.head[0] - f.entry[0] == pytest.approx(D.COL_CLAMP) and f.dir == (-1, 0, 0)
        assert HW.tnut_length(D.COL_CLAMP) == 16.0


def test_the_column_screws_keep_half_a_millimetre_in_hand_on_the_measured_slot_lip():
    """hardware.tnut_length asks for the lip, 0.3 and the thread the T-nut needs. On the lip
    measured at 4.6 a 6.5 mm clamp wall leaves 0.6 mm of an M5 x 16 in hand. The screw still
    fully engages at the deepest lip measured (4.75), and its tip stays inside the depth the
    photo shows the slot open to (10.5).

    Requirements 19 (no inserts, no tapping) and 35 (bought parts)."""
    need = D.COL_CLAMP + P.SLOT_LIP + 0.3 + P.TNUT_ENGAGE["M5"]
    assert HW.tnut_length(D.COL_CLAMP) == 16.0 and 16.0 - need >= 0.5
    assert 16.0 - D.COL_CLAMP - (4.75 + 0.3) >= P.TNUT_ENGAGE["M5"]
    assert 16.0 - D.COL_CLAMP <= 10.5 < P.SLOT_DEPTH
    assert D.COL_CLAMP >= 6.0                                                   # still a real clamp wall


def test_the_idler_key_fits_the_narrowest_slot_mouth_measured_and_stops_short_of_the_t_nut(drive, column):
    """The four mouths measure 8.0..8.3 and the hooks are SLOT_LIP deep: the key keeps 0.2 a
    side in the narrowest and ends above the T-nut that sits under the hooks.

    Requirement 35 (bought parts)."""
    assert 8.0 - D.KEY_W >= 0.39 and P.SLOT_OPEN - D.KEY_W == pytest.approx(2 * P.FIT)
    assert P.SLOT_LIP + 0.3 - D.KEY_D >= 1.0
    ib = drive["idler_bracket"]
    assert ib.bounding_box().min.X == pytest.approx(P.HALF - D.KEY_D)
    key = ib & box(P.HALF - D.KEY_D - 1.0, P.HALF - 0.01, -10.0, 10.0, P.IDLER_Z - 30.0, P.IDLER_Z + 30.0)
    kb = key.bounding_box()
    assert (kb.min.Y, kb.max.Y) == pytest.approx((-D.KEY_W / 2, D.KEY_W / 2))
    assert (key & column).volume < 1e-3


@pytest.mark.parametrize("name", ["motor_bracket", "idler_bracket"])
def test_the_brackets_bear_on_the_columns_flats_either_side_of_the_slot(drive, column, name):
    """Each +X face is flat only within P.FLAT_HALF (15.5) of its centre line, then the R4.5 corner
    falls away. Each bracket lies on the flat on both sides of the slot mouth, at least 8 mm
    wide a side, with its column screws between the two strips; nothing bears past the flat.

    Requirement 35 (bought parts)."""
    part = drive[name]
    bb = part.bounding_box()
    z0, z1 = (P.MOTOR_Z - D.MB_HALF, P.MOTOR_Z + D.MB_HALF) if name == "motor_bracket" else (bb.min.Z, bb.max.Z)
    for s in (-1, 1):
        y0, y1 = sorted((s * P.SLOT_OPEN / 2, s * P.FLAT_HALF))
        strip = box(P.HALF, P.HALF + 0.2, y0, y1, z0 + 2.0, z1 - 2.0)
        width = (strip & part).volume / (0.2 * (z1 - z0 - 4.0))
        assert width >= 8.0, (name, s, width)
        skin = box(P.HALF - 0.2, P.HALF, y0 + 0.01, y1 - 0.01, z0 + 2.0, z1 - 2.0)        # the column is there, and flat
        assert (skin & column).volume == pytest.approx(skin.volume, rel=1e-6)
    past = box(P.HALF - 2.0, P.HALF - 0.01, P.FLAT_HALF + 0.5, P.HALF + 5.0, z0, z1) + \
        box(P.HALF - 2.0, P.HALF - 0.01, -P.HALF - 5.0, -P.FLAT_HALF - 0.5, z0, z1)
    assert (past & part).volume < 1e-6                         # nothing reaches round the corner radius
    for f in [f for f in part.fasteners if f.entry is not None]:
        assert abs(f.entry[1]) < P.SLOT_OPEN / 2


def test_the_motor_bracket_spotfaces_three_column_screws_into_the_pocket_and_takes_a_fourth_in_the_apron(drive):
    """Requirement 19 (no inserts, no tapping)."""
    mb = drive["motor_bracket"]
    r = D.COL_CBORE_D / 2
    frame = sorted((f for f in mb.fasteners if f.entry is not None), key=lambda f: f.head[2])
    assert len(frame) == 4
    apron, pocket = frame[0], frame[1:]
    assert [f.head[2] for f in pocket] == pytest.approx([P.MOTOR_Z - D.COL_DZ, P.MOTOR_Z, P.MOTOR_Z + D.COL_DZ])
    for f in pocket:
        _, y, z = f.head
        assert P.POCKET_X0 - f.head[0] == pytest.approx(P.POCKET_X0 - P.HALF - D.COL_CLAMP) and \
            P.POCKET_X0 - f.head[0] >= 1.0
        for dy, dz in ((r - 0.2, 0.0), (0.0, r - 0.2), (0.0, -(r - 0.2))):
            assert not mb.is_inside(Vector(f.head[0] + 0.5, y + dy, z + dz))     # the spotface is open
            assert mb.is_inside(Vector(f.head[0] - 0.5, y + dy, z + dz))         # the head bears on its floor
        assert z - r - D.MB_INNER >= 0.5 and D.MB_ROOF - (z + r) >= 0.5          # inside the pocket
        assert (HW.screw(f) & mb).volume < 0.05
    # the fourth: under the bracket, its head on a boss that stands COL_CLAMP off the column
    zb = P.MOTOR_Z - D.MB_HALF
    assert apron.head == pytest.approx((P.HALF + D.COL_CLAMP, 0.0, zb - D.APRON_SCREW_DZ)) and apron.dir == (-1, 0, 0)
    hd = P.HEAD_D["M5"] / 2
    for dy, dz in ((hd - 0.3, 0.0), (-(hd - 0.3), 0.0), (0.0, -(hd - 0.3)), (0.0, hd - 0.3)):
        assert mb.is_inside(Vector(apron.head[0] - 0.3, dy, apron.head[2] + dz))  # boss under the whole head
    assert D.APRON_BOSS[0] / 2 - hd >= 4.0 and D.APRON_BOSS[1] - hd >= 3.0        # and round it
    assert zb - (apron.head[2] + hd) >= 3.0                                       # the head clears the bracket's underside
    # the boss ends 15 mm above the deck: the rear-right lid tilts in under it (test_plinth has the motion)
    foot = apron.head[2] - D.APRON_BOSS[1]
    assert foot == pytest.approx(P.DECK_Z + 15.0) and foot >= D.APRON_Z0 + 5.0
    assert mb.is_inside(Vector(apron.head[0] - 0.5, 0.0, foot + 0.3)) and not mb.is_inside(Vector(apron.head[0] - 0.5, 0.0, foot - 0.3))
    assert (HW.screw(apron) & mb).volume < 0.05 and "motor_cover" in apron.before
    zs = sorted(f.entry[2] for f in frame)                                        # its T-nut clear of the next one up the slot
    assert zs[1] - zs[0] >= P.TNUT[0] + 4.0


def test_the_idler_bracket_takes_one_m5_down_a_counterbore_and_one_in_a_tower(drive):
    """The first column M5's counterbore runs from its head out through the bracket's outer
    face and on, as a relief along the rear arm's inner face, to the arms' open end: the screw's
    HEAD travels that whole way to its seat (the bay between the arms is narrower than the head
    on that side), not only the 4 mm key. It leaves IDLER_ROOF_SKIN of solid over the pocket
    roof where its teardrop is cut flat. The second stands in a tower above the block, its head
    on the tower's face: no hole near the nip.

    Requirements 19 (no inserts, no tapping) and 20 (reach, in the order it is built)."""
    ib = drive["idler_bracket"]
    block, tower = sorted((f for f in ib.fasteners if f.entry is not None), key=lambda f: f.head[2])
    hx, _, zs = block.head
    path = cyl_x(hx + 0.05, V.OUTER_WALL_X1 + 0.5, 0.0, zs, D.COL_CBORE_D - 0.2)
    assert (path & ib).volume < 1e-3
    head_way = cyl_x(hx + 0.05, V.ENC_BOSS_FACE + 20.0, 0.0, zs, P.HEAD_D["M5"] + 0.2)    # the head, from beyond the arms' ends
    assert (head_way & ib).volume < 1e-3
    assert D.ARM_Y[1][0] < P.HEAD_D["M5"] / 2 < D.COL_CBORE_D / 2                          # the arm's face does stand in its path
    assert ib.is_inside(Vector(V.ENC_BOSS_FACE - 20.0, D.COL_CBORE_D / 2 + 0.3, zs))       # a relief, not a cut-through
    assert (cyl_x(hx + 0.05, hx + 80.0, 0.0, zs, P.HEAD_D["M5"] + 0.2) & drive["idler_guard"]).volume < 1e-3
    roof = P.IDLER_Z + D.IDLER_ROOF_UP
    skin = box(P.POCKET_X0, P.IDLER_POCKET_X1, -D.COL_CBORE_D / 2, 0.0, roof, roof + D.IDLER_ROOF_SKIN - 0.01)
    assert (skin & ib).volume == pytest.approx(skin.volume, rel=1e-6)
    assert not ib.is_inside(Vector(P.POCKET_X0 + 5.0, -0.2, roof + D.IDLER_ROOF_SKIN + 0.05))   # the flat roof
    assert zs + D.COL_CBORE_D / 2 <= P.IDLER_Z + D.IDLER_BLOCK_TOP - 2.0      # and 2 mm under the block's top
    zt = P.IDLER_Z + D.IDLER_BLOCK_TOP
    assert tower.head == pytest.approx((P.HALF + D.COL_CLAMP, 0.0, zt + D.TOWER_UP)) and tower.dir == (-1, 0, 0)
    hd = P.HEAD_D["M5"] / 2
    top = P.IDLER_Z + D.IDLER_TOP
    assert top == pytest.approx(zt + 2 * D.TOWER_UP)
    assert ib.is_inside(Vector(tower.head[0] - 0.5, 0.0, top - 0.3)) and not ib.is_inside(Vector(tower.head[0] - 0.5, 0.0, top + 0.3))
    for dy, dz in ((hd - 0.3, 0.0), (-(hd - 0.3), 0.0), (0.0, hd - 0.3), (0.0, -(hd - 0.3))):
        assert ib.is_inside(Vector(tower.head[0] - 0.3, dy, tower.head[2] + dz))
    assert D.TOWER_UP - hd >= 4.0 and D.ARM_Y[1][1] - hd >= 4.0                # tower round the head, above and beside
    assert not ib.is_inside(Vector(tower.head[0] + 0.5, 0.0, tower.head[2] + hd - 0.3))        # the head stands on its face
    assert tower.head[2] - block.head[2] >= P.TNUT[0] + 4.0                # two T-nuts, end to end and 4 mm more
    # the key in the slot mouth runs on up through the tower
    assert ib.is_inside(Vector(P.HALF - D.KEY_D + 0.3, D.KEY_W / 2 - 0.3, tower.head[2]))
    for f in (block, tower):
        assert (HW.screw(f) & ib).volume < 0.05 and "encoder_cover" in f.before


def _nut_slot_walls(face, y_axis, ym, size):
    """Wall left between a side nut slot's closed end and the far face of its arm or cheek."""
    r = (P.NUT_AF[size] + 0.3) / math.sqrt(3)
    return abs(face - (ym + r if face > ym else ym - r))


def test_side_nut_slots_keep_1_2_mm_walls_and_open_where_a_cover_hides_them(drive):
    """The motor bracket's M4 slots open on its cheeks' outer faces, under the turret's walls.
    The idler arms' M3 slots open into the coupler bay, under the pod: none shows from the
    front (requirement 50).

    Requirements 19 (no inserts, no tapping) and 50 (no raw ends)."""
    for y in D.EAR_Y:                                           # motor bracket, M4
        inner = D.MB_Y0 + D.CHEEK if y < 0 else D.MB_Y1 - D.CHEEK
        assert _nut_slot_walls(inner, "y", y, "M4") >= 1.2
    for (lo, hi), ym in zip(D.ARM_Y, D.ENC_SCREW_Y):            # idler arms, M3: wall to the arm's outer face
        assert _nut_slot_walls(lo if ym < P.PULLEY_Y else hi, "y", ym, "M3") >= 1.2
    # each slot is open from its nut position out to the face (the nut can be pushed in)
    mb, ib = drive["motor_bracket"], drive["idler_bracket"]
    t4, t3 = P.NUT_H["M4"] + 0.4, P.NUT_H["M3"] + 0.4
    for y in D.EAR_Y:
        outer = D.MB_Y0 if y < 0 else D.MB_Y1
        for zz in (P.MOTOR_Z - D.EAR_DZ, P.MOTOR_Z + D.EAR_DZ):
            for k in range(11):
                assert not mb.is_inside(Vector(D.EAR_NUT_X0 + t4 / 2, y + (outer - y) * k / 10, zz))
    for (lo, hi), ym in zip(D.ARM_Y, D.ENC_SCREW_Y):
        bay, outer = (hi, lo) if ym < P.PULLEY_Y else (lo, hi)
        for zz in (P.IDLER_Z - D.ENC_DZ, P.IDLER_Z + D.ENC_DZ):
            assert zz - (P.NUT_AF["M3"] + 0.3) / 2 - (P.IDLER_Z - D.IDLER_BOTTOM) >= 1.5     # floor under the slot
            for k in range(11):
                assert not ib.is_inside(Vector(V.ENC_BOSS_FACE - 7.0 + t3 / 2, ym + (bay - ym) * k / 10, zz))
            for x in (V.ENC_BOSS_FACE - 7.0 + t3 / 2, V.ENC_BOSS_FACE - 3.0):               # the outer face is unbroken
                assert ib.is_inside(Vector(x, outer + (0.3 if outer < ym else -0.3), zz))


def test_the_motor_plate_slots_stay_closed_inside_the_plate():
    """The ear slots, at their ends, keep a wall to the plate's edge and rounded corner.

    Requirement 17 (no supports)."""
    z = P.MOTOR_Z
    for y in D.EAR_Y:
        top = z + D.EAR_DZ + D.TENSION + P.CLR["M4"] / 2
        assert z + D.PLATE_HALF - top >= 2.0
        corner = (D.MB_Y0 + D.R_M if y < 0 else D.MB_Y1 - D.R_M, z + D.PLATE_HALF - D.R_M)
        d = math.hypot(y - corner[0], z + D.EAR_DZ + D.TENSION - corner[1])
        beyond = (y < corner[0]) if y < 0 else (y > corner[0])
        assert not beyond or D.R_M - d - P.CLR["M4"] / 2 >= 1.2



@pytest.mark.parametrize("pcd", P.ENC_FACE_PCD_RANGE)
def test_the_clamp_ring_holds_the_encoder_flat_at_any_angle_on_either_hole_circle(drive, pcd):
    """Where the gland stands round the body from the three face holes is on no drawing, and a
    clone may be mirrored: the encoder must go on at ANY angle, so its gland can be turned to its
    clock. Arc slots cannot give that (three slots that cover 120 degrees leave no plate between
    them). So the plate has a plain bore, and the three M3 go through a loose ring behind it:
    - every 5 degrees round, on Ø28 or Ø30, a screw's shank passes the plate's bore freely;
    - all the way round, the plate's rim is solid right through under the ring's lap and under
      the body's face (the seat): the three screws clamp the rim between the two, flat (the lap
      loses the plate's bed chamfer along its lower edge and nowhere else);
    - the seat is at least 1.5 mm wide under the smallest body sold, and the ring's lap lies
      opposite it, so the rim is squeezed, not bent;
    - the ring's lugs pilot it in the bore and its own bore centres the encoder's spigot, RING_FIT
      a side each: the shaft stays within 0.2 mm of the idler's line, which the coupler takes;
    - each screw's head bears on solid ring both sides of its slot, and an M3 x 10 takes
      ENC_FACE_THREAD in the body: no deeper than a stock length must.

    Requirement 35 (bought parts)."""
    ep, ring = drive["encoder_plate"], drive["encoder_ring"]
    x0, x1 = V.ENC_BOSS_FACE, V.ENC_BODY_FACE
    y, z = P.PULLEY_Y, P.IDLER_Z
    bore_r, flange_r, head_r = D._ring_r()
    assert not hasattr(P, "ENC_GLAND_TO_HOLE_RANGE")                                       # no printed part depends on that angle
    assert bore_r == pytest.approx(max(P.ENC_FACE_PCD_RANGE) / 2 + P.ENC_FACE_HOLE_D / 2) and flange_r - bore_r == D.RING_LAP == 1.5
    si, so = D.encoder_seat()
    assert si == bore_r and so - si >= 1.5 and so <= P.ENC_BODY_D_MIN / 2 and P.ENC_BODY_D_MIN == 37.0
    for deg in range(0, 360, 5):
        t = math.radians(deg)
        c, sn = math.cos(t), math.sin(t)
        shank = cyl_x(x0 - 1.0, x1 + 1.0, y + pcd / 2 * c, z + pcd / 2 * sn, P.ENC_FACE_HOLE_D - 0.1)
        assert (shank & ep).volume < 1e-6, deg
        for r in (bore_r + 0.15, flange_r - 0.1, so - 0.1):                                # the rim, right through
            for x in ((x0 + x1) / 2, x1 - 0.1):
                assert ep.is_inside(Vector(x, y + r * c, z + r * sn)), (deg, r, x)
        # under the ring: all of the lap, but for the plate's own bed chamfer where its lower edge runs nearest
        for r in (bore_r + 0.15, bore_r + D.RING_LAP - P.C_FOOT):
            assert ep.is_inside(Vector(x0 + 0.1, y + r * c, z + r * sn)), (deg, r)
        assert ep.is_inside(Vector(x0 + 0.1, y + (flange_r - 0.1) * c, z + (flange_r - 0.1) * sn)) or 255 <= deg <= 285, deg
        assert not ep.is_inside(Vector((x0 + x1) / 2, y + (bore_r - 0.1) * c, z + (bore_r - 0.1) * sn)), deg
    # the ring: a flange on the plate's rear face, lugs in the bore, its bore on the spigot
    assert ring.is_valid and len(ring.solids()) == 1 and (ring & ep).volume < 1e-6 and ring.distance_to(ep) < 1e-6
    rb = ring.bounding_box()
    assert (rb.min.X, rb.max.X) == pytest.approx((x0 - D.RING_T, x0 + D.RING_PILOT)) and rb.size.Y == pytest.approx(2 * flange_r)
    assert (D.RING_T, D.RING_PILOT, D.RING_FIT) == (2.5, 1.5, 0.1)
    for k, a in enumerate(P.ENC_FACE_HOLE_ANGLES):
        t = math.radians(a)
        c, sn = math.cos(t), math.sin(t)
        hy, hz = y + pcd / 2 * c, z + pcd / 2 * sn
        assert (cyl_x(x0 - D.RING_T - 1.0, x0 + D.RING_PILOT + 1.0, hy, hz, P.ENC_FACE_HOLE_D - 0.1) & ring).volume < 1e-6, a
        land = P.HEAD_D["M3"] / 2 - 0.3                                                    # under the head, either side of the slot
        for q in (-land, land):
            assert ring.is_inside(Vector(x0 - D.RING_T + 0.7, hy - q * sn, hz + q * c)), (a, q)
        m = math.radians(a + 60.0)                                                         # a lug midway to the next slot
        for r, inside in ((bore_r - D.RING_FIT - 0.1, True), (bore_r - D.RING_FIT + 0.1, False), (P.ENC_BOSS_D / 2 + D.RING_FIT + 0.1, True),
                          (P.ENC_BOSS_D / 2 + D.RING_FIT - 0.1, False)):
            assert ring.is_inside(Vector(x0 + D.RING_PILOT / 2, y + r * math.cos(m), z + r * math.sin(m))) == inside, (a, r)
        assert not ring.is_inside(Vector(x0 + D.RING_PILOT / 2, y + (bore_r - 1.0) * c, z + (bore_r - 1.0) * sn))   # no lug at a slot
    assert P.HEAD_D["M3"] - P.ENC_FACE_HOLE_D >= 2 * 1.0 and 2 * D.RING_FIT <= 0.2
    fs = [f for f in ring.fasteners]
    assert len(fs) == 3 and all(f.bench and f.size == "M3" and f.dir == (1, 0, 0) for f in fs)
    assert not [f for f in ep.fasteners if f.bench]                                        # the plate lists only its arm screws
    for f in fs:
        assert f.head[0] == pytest.approx(x0 - D.RING_T) and f.length == D.ENC_FACE_SCREW_L == 10.0 and f.length in HW.STOCK_LEN
        assert f.length - D.RING_T - (x1 - x0) == pytest.approx(P.ENC_FACE_THREAD) and P.ENC_FACE_THREAD == 2.5
    assert D.PRINT_UP["encoder_ring"] == (1, 0, 0) and D.KIND["encoder_ring"] == "printed"
    assert "encoder_ring" in D.print_parts(A.layout())



@pytest.mark.parametrize("pcd", P.ENC_FACE_PCD_RANGE)
def test_the_ring_and_the_face_screws_heads_clear_the_arms_at_any_angle(drive, pcd):
    """The ring and the face screws' heads stand off the plate into the coupler bay and reach past
    its two sides, and the heads may be anywhere round their circle: each arm's end has a pocket
    for them. Every 5 degrees round, on either hole circle, a head with ENC_HEAD_AIR less a hair
    round it touches nothing of the bracket, and nor does the ring with the same air. Each pocket
    is open to the arm's end (the plate goes on with the encoder screwed to it), is a segment of
    a circle about the encoder's axis whose roof leans well under 45 degrees (the bracket prints
    Z up), stays 0.8 clear of the arm's plate screws and their nut slots, leaves 6 mm of the
    front arm, and leaves a whole wall in front of the blind end of the pod screw's hole in the
    rear arm.

    Requirement 35 (bought parts)."""
    ib = drive["idler_bracket"]
    x0, y, z = V.ENC_BOSS_FACE, P.PULLEY_Y, P.IDLER_Z
    air = D.ENC_HEAD_AIR - 0.05
    assert D.ENC_HEAD_AIR == 0.5
    _, flange_r, head_r = D._ring_r()
    stand = D.RING_T + P.HEAD_H["M3"]
    for deg in range(0, 360, 5):
        t = math.radians(deg)
        hy, hz = y + pcd / 2 * math.cos(t), z + pcd / 2 * math.sin(t)
        swept = cyl_x(x0 - stand - air, x0 + 0.1, hy, hz, P.HEAD_D["M3"] + 2 * air)
        assert (swept & ib).volume < 1e-6, deg
    assert (cyl_x(x0 - D.RING_T - air, x0 + 0.1, y, z, 2 * (flange_r + air)) & ib).volume < 1e-6
    assert ib.distance_to(drive["encoder_ring"]) >= D.ENC_HEAD_AIR - 1e-6
    (a0, a1), (b0, b1) = D.ARM_Y
    r = max(flange_r, head_r) + D.ENC_HEAD_AIR
    assert math.degrees(math.acos((y - a1) / r)) <= 35.0 and math.degrees(math.acos((b0 - y) / r)) <= 35.0   # the roofs' lean
    x = x0 - 1.0
    for face, sign, arm_far in ((a1, -1, a0), (b0, +1, b1)):
        deep = r - abs(face - y)                                                           # the pocket's depth into the arm
        assert 0.5 < deep and abs(arm_far - face) - deep >= 6.0, face
        assert not ib.is_inside(Vector(x, face + sign * (deep - 0.1), z)) and ib.is_inside(Vector(x, face + sign * (deep + 0.2), z))
        assert ib.is_inside(Vector(x0 - stand - D.ENC_HEAD_AIR - 0.2, face + sign * 0.3, z))     # it ends: the arm is whole behind it
        half = math.sqrt(r * r - (abs(face - y) + 0.05) ** 2)                              # the pocket's chord, where it is probed
        zs = [zz for zz in (z + k * 0.1 for k in range(-int(half * 10) - 20, int(half * 10) + 21)) if not ib.is_inside(Vector(x, face + sign * 0.05, zz))]
        assert (min(zs), max(zs)) == pytest.approx((z - half, z + half), abs=0.15)
        clear = z + D.ENC_DZ - P.NUT_AF["M3"] / math.sqrt(3) - 0.3                        # the plate screws' nut slots' near edge
        assert clear - max(zs) >= 0.8 and min(zs) - (2 * z - clear) >= 0.8
    # the pod screw's hole in the rear arm ends blind, a whole wall from the pocket
    xs = D._cover_nut_x(x0)
    solid = [yy / 100 for yy in range(int(b0 * 100), int(b1 * 100)) if ib.is_inside(Vector(xs, yy / 100, z))]
    end = next((p for p, q in zip(solid, solid[1:]) if q - p > 0.05), solid[-1])            # where the hole's blind end is
    assert solid[0] == pytest.approx(y + r, abs=0.02) and end - solid[0] >= 0.8 and end < b1 - 3.0


# --- colours and the motor's current -----------------------------------------------------
def test_the_coupler_is_bought_aluminium_and_no_drive_part_wears_a_safety_colour():
    """Red and yellow belong to the E-stop alone (spec 33); the coupler is aluminium.

    Requirement 33 (colour)."""
    import parts
    assert D.KIND["coupler"] == "alu" and parts.KIND["coupler"] == "alu"
    assert [k for k, v in D.KIND.items() if v in ("red", "esd", "yellow")] == []


# --- the motor's current (requirements 26, 43) -------------------------------------------------
# What the belt has to pull, worst case, all at once. Each figure is the cautious end.
TEST_N = 10.0                  # the largest test load (requirement 1)
GUIDE_FRICTION_N = 1.0         # an MGN12H with its end seals: catalogues give none
BELT_FRICTION_N = 0.5          # the belt round two 20T pulleys and the idler's two 625ZZ under the pretension: likewise.
                               # The row keeps its margin with both doubled (asserted below)
ACCEL = 1.0                    # m/s2: to the top speed of 50 mm/s (requirement 3) in 50 ms
TRAIN_KG_M2 = 2.0e-6           # two pulleys, the idler shaft, the coupler and the encoder's rotor, turning with the motor
PULL_OUT = 0.7                 # what a microstepped motor still pulls at low speed, of its holding torque at the same peak current
ROOM_C, CASE_LIMIT_C = 25.0, 50.0
# The turret's heat paths, for an estimate (requirement 26 is checked by measurement).
FILM_IN, FILM_OUT = 8.0, 10.0  # W/m2.K, still air inside the turret; the room side (convection and radiation)
PETG_K = 0.2                   # W/m.K
VENT_CD = 0.6                  # a sharp-edged slot


def _stall_n(amps: float) -> float:
    """The belt force at which the motor stalls with `amps` in its windings."""
    return P.NEMA_HOLD_NM * amps / P.NEMA_RATED_A / (P.PULLEY_PD / 2 / 1000.0)


def _carriage_n() -> float:
    """Weight of everything the belt carries: the printed parts at their solid volume (heavier
    than they print), the guide block from its catalogue, the screws from the fastener list."""
    grams = 0.0
    for name, part in A.moving_parts(0.0).items():
        kind = D.KIND.get(name) or __import__("parts").KIND.get(name, "printed")
        rho = {"steel": 7.85e-3, "alu": 2.70e-3, "brass": 8.5e-3}.get(kind, 1.27e-3)
        grams += 54.0 if name == "mgn_carriage" else part.volume * rho
    grams += sum(HW.screw(f).volume * 7.85e-3 for f in A.moving_fasteners(0.0))
    return grams / 1000.0 * 9.80665


def test_the_tb6600_row_drives_a_10_n_test_with_margin_on_an_honest_force_budget():
    """Requirement 43's motor figures, and the margin at the specified 0.5 A / 0.7 A-peak row.
    The belt stalls at about 71 N at rated current and about 29.5 N at this row. The budget adds
    the test load, the carriage's whole weight, guide and belt friction and the force to reach
    top speed, as if they all opposed the motor at once (in a test the weight helps). Against
    that the motor is counted at PULL_OUT of its holding torque: at least 1.25 times the need.
    Holding still, it has at least 1.7 times.

    Requirements 26 (heat) and 43 (overload)."""
    rated, row = _stall_n(P.NEMA_RATED_A), _stall_n(P.DRIVER_PEAK_A)
    assert (P.DRIVER_RUN_A, P.DRIVER_PEAK_A) == (0.5, 0.7) and P.DRIVER_PEAK_A < P.NEMA_RATED_A
    assert rated == pytest.approx(70.7, abs=1.0) and row == pytest.approx(29.5, abs=0.5)
    weight = _carriage_n()
    assert 1.5 <= weight <= 4.0
    r = P.PULLEY_PD / 2 / 1000.0
    mass = weight / 9.80665 + (P.NEMA_ROTOR_KG_M2 + TRAIN_KG_M2) / r ** 2 + P.BELT_KG_PER_M * 2 * (P.IDLER_Z - P.MOTOR_Z) / 1000.0
    need = TEST_N + weight + GUIDE_FRICTION_N + BELT_FRICTION_N + mass * ACCEL
    assert 0.3 <= mass <= 0.8 and 13.0 <= need <= 16.0, (mass, need)
    assert PULL_OUT * row >= 1.25 * need, (row, need)
    assert row >= 1.7 * need
    # neither friction figure is on a data sheet: with both doubled, and the heaviest belt, the margin is still there
    worst = need + GUIDE_FRICTION_N + BELT_FRICTION_N + (P.BELT_KG_PER_M_MAX - P.BELT_KG_PER_M) * 2 * (P.IDLER_Z - P.MOTOR_Z) / 1000.0 * ACCEL
    assert PULL_OUT * row >= 1.25 * worst and PULL_OUT * row < 1.25 * (worst + GUIDE_FRICTION_N + BELT_FRICTION_N)
    # the belt's pretension keeps the slack span taut right up to that stall
    assert P.BELT_PRETENSION >= row and P.BELT_PRETENSION == 30.0


def _case_rise(amps_peak: float) -> float:
    """Estimated rise of the motor's case over the room, inside the turret, with `amps_peak`
    in sine microstepping (copper loss I2R, both phases together). Two resistances in series:
    case to the turret's air, then that air to the room through the walls and by the draught
    between the two vent rows (found by iteration: it grows with the air's own rise)."""
    watts = amps_peak ** 2 * P.NEMA_R_PHASE
    w, n = P.NEMA_W / 1000.0, P.NEMA_L / 1000.0
    case = FILM_IN * (4 * w * n + w * w)                              # the four sides and the rear end; the face is on the plate
    x0, x1, y0, y1, z0, z1 = (v / 1000.0 for v in D.motor_cover_box())
    area = 2 * (x1 - x0) * (z1 - z0) + (y1 - y0) * (z1 - z0) + (x1 - x0) * (y1 - y0)   # front, rear, end and roof
    walls = area / (1 / FILM_IN + D.COVER_WALL / 1000.0 / PETG_K + 1 / FILM_OUT)
    row = D.MOTOR_VENTS * D.VENT_W * D.VENT_H * 1e-6 / math.sqrt(2.0)   # two equal rows in series
    (_, low), (_, high) = D.turret_vent_rows()
    height = (high - low) / 1000.0
    air = 5.0
    for _ in range(50):
        draught = VENT_CD * row * math.sqrt(2 * 9.81 * height * air / (273.0 + ROOM_C)) * 1200.0   # W/K: rho cp of air
        air = watts / (walls + draught)
    return air + watts / case


def test_the_motor_case_stays_under_50_c_inside_the_turret_at_this_row_by_estimate():
    """Requirement 26. At 0.7 A peak the copper loss is under 1 W and the estimate puts the
    case near 43 C in a 25 C room, inside a turret as long as the pod (the longer shell has more
    wall to lose heat through, and the estimate counts it). At the 1.0 A / 1.2 A-peak row it
    would be 2.6 W and well over 50 C inside the turret, which is why this row is the one
    specified. Measure it after assembly."""
    loss = P.DRIVER_PEAK_A ** 2 * P.NEMA_R_PHASE
    assert loss <= 1.0 and loss <= 0.2 * P.NEMA_RATED_A ** 2 * P.NEMA_R_PHASE
    rise = _case_rise(P.DRIVER_PEAK_A)
    assert 10.0 <= rise <= 19.0, rise
    assert ROOM_C + rise <= CASE_LIMIT_C - 6.0
    assert ROOM_C + _case_rise(1.2) > CASE_LIMIT_C
    assert D.MOTOR_VENTS * D.VENT_W * D.VENT_H >= 400.0


# --- the brackets hold positively along the slot ---------------------------------------------
MU_JOINT, PRELOAD_M5 = 0.2, 1000.0     # the load-train check's figures: PETG on anodised aluminium; an M5 nipped up by hand


def test_both_brackets_hold_five_times_the_belts_pull_along_the_slot(drive):
    """The belt pulls the motor bracket up the +X slot with both spans' pretension and the
    motor's stall force at rated current, and the idler bracket down it with the pretension.
    Clamp friction is all that holds a bracket along a slot, and PETG relaxes, so each has the
    screws to hold five times that: four at the motor, two at the idler.

    Requirement 43 (overload)."""
    stall = _stall_n(P.NEMA_RATED_A)
    pulls = {"motor_bracket": 2 * P.BELT_PRETENSION + stall, "idler_bracket": 2 * P.BELT_PRETENSION}
    screws = {k: [f for f in drive[k].fasteners if f.entry is not None] for k in pulls}
    assert {k: len(v) for k, v in screws.items()} == {"motor_bracket": 4, "idler_bracket": 2}
    # the belt's weight a metre is on no data sheet: plucked to the pitch the lightest figure gives, the heaviest belt
    # sold carries that much more tension, and the brackets hold five times its pull as well
    tight = P.BELT_PRETENSION * P.BELT_KG_PER_M_MAX / P.BELT_KG_PER_M
    assert P.BELT_KG_PER_M_MAX == 0.010 and tight == pytest.approx(38.5, abs=0.1)
    for k, pull in pulls.items():
        assert all(f.size == "M5" and f.slot == "z" and f.entry[:2] == pytest.approx((P.HALF, 0.0)) for f in screws[k])
        margin = len(screws[k]) * MU_JOINT * PRELOAD_M5 / pull
        assert margin >= 5.0, (k, margin)
        assert len(screws[k]) * MU_JOINT * PRELOAD_M5 / (pull + 2 * (tight - P.BELT_PRETENSION)) >= 5.0, k
        zs = sorted(f.entry[2] for f in screws[k])
        assert all(b - a >= P.TNUT[0] + 1.0 for a, b in zip(zs, zs[1:]))          # the T-nuts do not meet in the slot


def test_a_tension_screw_driven_from_above_holds_the_motor_plate_against_the_belt(drive):
    """The motor plate slides in its four slots, so friction alone would hold it against the
    belt. An M3 x 25 goes down through a lug on the plate, head on the lug's top, and through
    the pocket's floor into a nut trapped in the floor: the belt cannot pull the plate up
    without pulling the nut through the floor. Turning the screw sets the tension; the four M4
    then only clamp. The screw goes in and is turned from above, through a hole in the
    bracket's roof that the turret's roof covers.

    Requirement 43 (overload)."""
    mb, mp, mc = drive["motor_bracket"], drive["motor_plate"], drive["motor_cover"]
    (f,) = [f for f in mp.fasteners if f.dir == (0, 0, -1)]
    assert [g for g in mb.fasteners if g.size == "M3"] == []                    # the bracket has no screw of its own for it
    tx, ty = D.TENSION_XY
    zb, zt = P.MOTOR_Z - D.MB_HALF, P.MOTOR_Z + D.MB_HALF
    assert f.size == "M3" and f.length == D.TENSION_SCREW_L == 25.0 and f.length in HW.STOCK_LEN and P.KEY["M3"] == 2.5
    assert f.head == pytest.approx((tx, ty, D.tension_head_z())) and not f.bench and f.before == ("motor_cover",)
    # the head bears on the lug's top, all round, a HEAD_ROOM short of the gusset
    lx, lz = D.TENSION_LUG
    y0, y1 = D.TENSION_LUG_Y
    z0, g = D.TENSION_LUG_Z0, D.tension_gusset()
    assert f.head[2] == pytest.approx(z0 + lz)
    hr = P.HEAD_D["M3"] / 2
    for dx, dy in ((hr - 0.2, 0.0), (-(hr - 0.2), 0.0), (0.0, hr - 0.2), (0.0, -(hr - 0.2))):
        assert mp.is_inside(Vector(tx + dx, ty + dy, f.head[2] - 0.3)) and not mp.is_inside(Vector(tx + dx, ty + dy, f.head[2] + 0.3))
    assert not mp.is_inside(Vector(tx, ty, f.head[2] - 0.3))
    assert (HW.screw(f) & mp).volume < 0.05 and (HW.screw(f) & mb).volume < 0.05
    assert P.POCKET_X1 - tx - hr - g == pytest.approx(D.TENSION_HEAD_ROOM) and D.TENSION_HEAD_ROOM >= 0.5
    assert mp.is_inside(Vector(P.POCKET_X1 - 0.3, ty, f.head[2] + g - 0.6))      # the gusset, up the plate
    assert not mp.is_inside(Vector(P.POCKET_X1 - g + 0.3, ty, f.head[2] + 0.6))  # ... at 45 degrees
    # the lug: a fit off the pocket's front wall, over the lower front motor screw's head, short of the bore for the motor's boss
    assert y0 - (D.MB_Y0 + D.CHEEK) == pytest.approx(P.FIT) and z0 - (P.MOTOR_Z - P.NEMA_HOLE_SPACING / 2 + hr) >= 0.5
    bore_edge = P.PULLEY_Y - math.sqrt(((P.NEMA_BOSS_D + 0.5) / 2) ** 2 - (f.head[2] + g - P.MOTOR_Z) ** 2)
    assert bore_edge - y1 >= 0.0
    # the nut: in a slot in the pocket's floor, pushed in from the bracket's front face, pulled up against the floor's skin
    nut = HW.hexnut(f)
    seat = D.tension_nut_z()
    assert D.MB_INNER - seat == pytest.approx(D.TENSION_NUT_SKIN) and D.TENSION_NUT_SKIN >= 2.0
    assert (nut & mb).volume < 0.05 and (nut & mp).volume < 1e-6
    hexagon = 0.866 * P.NUT_AF["M3"] ** 2 - math.pi * (P.CLR["M3"] / 2) ** 2
    assert (Pos(0, 0, 0.7) * nut & mb).volume >= 0.5 * 0.9 * hexagon            # floor over the whole nut (it is drawn 0.2 off its seat)
    c = Vector(tx, ty, f.head[2] - f.nut_at - P.NUT_H["M3"] / 2)
    assert (Pos(*c) * Rot(0, 0, 30) * Pos(*(-c)) * nut & mb).volume > 0.3      # it cannot turn in its slot
    for k in range(9):                                                          # the slot runs out to the front face
        assert not mb.is_inside(Vector(tx, D.MB_Y0 - 0.2 + (ty - D.MB_Y0 + 0.2) * k / 8, c.Z))
    assert mb.is_inside(Vector(tx, ty + P.NUT_AF["M3"] / math.sqrt(3) + 0.6, c.Z))   # ... and ends behind the nut
    slot_top, slot_foot = seat, seat - (P.NUT_H["M3"] + 0.4)
    assert slot_foot - zb >= 3.0                                                # floor left under the slot
    lowest_m4 = P.MOTOR_Z - D.EAR_DZ - (P.NUT_AF["M4"] + 0.3) / math.sqrt(3)
    assert lowest_m4 - slot_top >= 3.0                                          # ... and between it and the plate screw's nut slot
    assert mc.bounding_box().min.Y < D.MB_Y0 - P.FIT                            # the turret's front wall covers the slot's mouth
    # over the whole tension travel the screw stays right through the nut, and the lug clear of the bracket and the pulley
    for dz in (-D.TENSION, 0.0, D.TENSION):
        assert f.nut_at + dz >= lz + 2.0 and f.nut_at + dz + P.NUT_H["M3"] <= f.length - 0.5, dz
        up = Pos(0, 0, dz)
        fixed = {"motor_bracket": mb, "pulley": up * drive["drive_pulley"]}
        assert A.clashes({"plate": up * mp, "screw": up * HW.screw(f)}, fixed) == [], dz
    assert z0 - D.TENSION - D.MB_INNER >= 2.0                                   # the lug's underside over the floor, plate fully down
    assert f.head[2] - f.length - D.TENSION >= P.DECK_Z + 20.0                  # the tip, plate fully down: far above the lids
    # the key's way: a hole through the roof, wide enough for the head, wholly under the turret's roof
    r = D.TENSION_KEY_D / 2
    assert D.TENSION_KEY_D >= P.HEAD_D["M3"] + 0.5
    for z in (D.MB_ROOF + 0.3, D.MB_SHOULDER_Z - 0.3):
        for dx, dy in ((r - 0.2, 0.0), (-(r - 0.2), 0.0), (0.0, r - 0.2), (0.0, -(r - 0.2))):
            assert not mb.is_inside(Vector(tx + dx, ty + dy, z))
        assert mb.is_inside(Vector(tx, ty - r - 0.3, z)) and mb.is_inside(Vector(tx - r - 0.3, ty, z))
    lid = cyl_z(D.MB_SHOULDER_Z + 0.2, zt - P.C_EDGE - 0.2, tx, ty, D.TENSION_KEY_D) \
        + box(tx, tx + r * math.sqrt(2), ty - r, ty + r, D.MB_SHOULDER_Z + 0.2, zt - P.C_EDGE - 0.2)   # with its teardrop
    assert (lid & mc).volume == pytest.approx(lid.volume, rel=1e-6)
    assert ty + r <= D.LAND_Y[0] - P.REVEAL - 0.4 and mb.bounding_box().max.X - (tx + r * math.sqrt(2)) >= 2.5
    # requirement 43, at both spans' pretension and the stall force together: the lug bends at its root across the
    # print's layers; the head and the nut bear in compression; the nut shears the floor's skin between layers
    pull = 2 * P.BELT_PRETENSION + _stall_n(P.NEMA_RATED_A)
    width, arm = y1 - y0, P.POCKET_X1 - tx
    assert LT.layer(D.PRINT_UP["motor_plate"], "x") == "across" and LT.layer(D.PRINT_UP["motor_bracket"], "x") == "across"
    toe = 6 * pull * (arm - g) / (width * lz ** 2)                              # where the gusset ends, beside the head
    root = 6 * pull * arm / (width * (lz + g) ** 2)
    assert max(toe, root) <= LT.LIMIT_STALL["across"] - 1.0, (toe, root)
    assert pull / (math.pi / 4 * (P.HEAD_D["M3"] ** 2 - P.CLR["M3"] ** 2)) <= 10.0 and pull / hexagon <= 10.0
    skin = 2 * (2 * P.NUT_AF["M3"] / math.sqrt(3)) * D.TENSION_NUT_SKIN         # along the nut's two flats, through the skin
    assert pull / skin <= LT.LIMIT_STALL["across"] - 2.0


def test_the_tension_screws_holes_lie_across_both_prints_and_have_teardrop_roofs(drive):
    """The tension screw runs along Z; the bracket prints +X up and the plate -X up, so its 3.4 mm
    holes through the bracket's floor and the plate's lug lie across the layers. Each has a
    45-degree teardrop roof toward its own print's up: open between the round and the peak on
    that side, round on the other.

    Requirement 17 (no supports)."""
    tx, ty = D.TENSION_XY
    r = P.CLR["M3"] / 2
    assert 2 * r > 3.0                                                                     # over the size a round hole bridges
    lug_z = D.TENSION_LUG_Z0 + D.TENSION_LUG[1] / 2
    floor_z = D.MB_INNER - 1.0
    assert floor_z < D.tension_nut_z() - P.NUT_H["M3"] - 0.4 or floor_z > D.tension_nut_z()
    for name, z in (("motor_bracket", floor_z), ("motor_plate", lug_z)):
        part, up = drive[name], Vector(*D.PRINT_UP[name])
        assert abs(up.X) == 1.0
        at = Vector(tx, ty, z)
        assert not part.is_inside(at + up * (r * 1.2)) and part.is_inside(at + up * (r * math.sqrt(2) + 0.2)), name
        assert part.is_inside(at - up * (r + 0.2)) and not part.is_inside(at - up * (r - 0.2)), name
        assert part.is_inside(at + Vector(0, r + 0.2, 0)) and part.is_inside(at - Vector(0, r + 0.2, 0)), name


def test_the_upper_rear_plate_screws_hole_opens_into_the_m5_heads_relief_as_a_v(drive):
    """The idler bracket's upper rear encoder-plate screw passes 0.45 mm from the relief the
    column screw's head sits in: too thin to print. Its hole is opened into the relief instead,
    as a V toward the bay: the roof climbs at 45 degrees from the hole's own teardrop peak and
    the floor falls at 45 degrees (the bracket prints Z up), so nothing thinner than a wall is
    left between them. The lower rear hole, with no relief beside it, stays a plain teardrop.

    Requirement 17 (no supports)."""
    ib = drive["idler_bracket"]
    ym, r = D.ENC_SCREW_Y[1], P.CLR["M3"] / 2
    zz = P.IDLER_Z + D.ENC_DZ
    relief_y = D.COL_CBORE_D / 2                                                           # the relief's side, on the hole's level
    assert 0.0 < (ym - r) - relief_y < 0.8
    x = V.ENC_BOSS_FACE - 2.0                                                              # (past the nut slots)
    for y in (ym - r - 0.1, ym - r - 0.3, relief_y - 0.1):                                 # where that strip stood
        assert not ib.is_inside(Vector(x, y, zz))
    peak, d = zz + r * math.sqrt(2), 1.0
    assert not ib.is_inside(Vector(x, ym - d, peak + d - 0.3)) and ib.is_inside(Vector(x, ym - d, peak + d + 0.3))
    assert not ib.is_inside(Vector(x, ym - d, zz - r - d + 0.3)) and ib.is_inside(Vector(x, ym - d, zz - r - d - 0.3))
    low = P.IDLER_Z - D.ENC_DZ
    assert ib.is_inside(Vector(x, ym - r - 0.3, low)) and not ib.is_inside(Vector(x, ym - r + 0.3, low))


def test_the_tension_screw_is_reached_with_a_straight_key_once_the_turret_is_lifted_and_nothing_else(L, statics, drive):
    """Requirement 20. The key comes straight down through the roof's hole. With the turret off
    and everything else in place (both front lids, both rear lids, the drip tray, the carriage
    at either end of its travel) nothing is in its way; the turret alone covers it.

    Requirements 20 (reach, in the order it is built) and 21 (tools)."""
    (f,) = [f for f in statics["motor_plate"].fasteners if f.dir == (0, 0, -1)]
    assert f.before == ("motor_cover",) and {"lid_fl", "lid_fr", "lid_rl", "lid_rr"} <= set(statics)
    for cz in (L.soft_lo, L.soft_hi):
        everything = statics | A.moving_parts(cz) | {"belt": V.belt(cz)}
        assert T._blockers(f, everything) == [], cz
    with_turret = [k for k, v in statics.items() if (T._tool(f) & v).volume > 0.5]
    assert with_turret == ["motor_cover"]


def test_the_belt_is_tensioned_to_30_n_a_span_by_the_pitch_of_its_back_span():
    """params.BELT_PRETENSION, and how to set it: the back span is free from pulley to pulley
    whatever the carriage's height, and plucks at sqrt(T / m) / (2 x span): about 48 Hz.

    Requirement 45 (stiffness budget)."""
    span = (P.IDLER_Z - P.MOTOR_Z) / 1000.0
    hz = math.sqrt(P.BELT_PRETENSION / P.BELT_KG_PER_M) / (2 * span)
    assert P.BELT_PRETENSION == 30.0 and hz == pytest.approx(48.0, abs=1.5)
    # 10 % off in pitch is 20 % off in tension: a phone tuner resolves it
    assert math.sqrt(1.2 * P.BELT_PRETENSION / P.BELT_KG_PER_M) / (2 * span) - hz >= 4.0


# --- the covers: the motor turret and the encoder pod (requirements 48, 49) ----------------
def _wall(part, at, axis: str, face: float, inward: int, t: float) -> bool:
    """True if `part` is solid from the outer face at `face` to `t` inside it, and open beyond."""
    i = "xyz".index(axis)

    def pt(depth):
        q = list(at)
        q[i] = face + inward * depth
        return Vector(*q)

    return part.is_inside(pt(0.2)) and part.is_inside(pt(t - 0.2)) and not part.is_inside(pt(t + 0.2))


def _convex_radii(part) -> set[float]:
    """Radii of the part's outside rounds (convex cylinder arcs under 180 degrees)."""
    out = set()
    for f in part.faces():
        if f.geom_type == GeomType.CYLINDER:
            radius, convex, arc = T._cylinder(f)
            if convex and arc < 179.0:
                out.add(round(radius, 3))
    return out


def test_the_two_covers_are_built_as_a_pair(drive):
    """What matches: the outline seen from above (the reveal off the column, the outer end, the
    front and rear planes: the turret reads its own from the pod's), the wall (WALL_SHELL), R4
    on the edges that run away from the column and nothing else rounded, C1 round the far face,
    one rear plane just inside the column's back face, the rear-top corner (the pod's, which the
    cord's turn sizes: the turret's is the same section on its own rear plane and roof), the
    plinth louvres' 3 mm slots at 6 mm pitch in the rear wall under the corner's foot, the way each prints (closed end
    down), and one M3 x 10 (2.5 mm key) from the rear into a nut that sits COVER_NUT_SKIN under
    the bracket's face.

    Requirements 48 (motor in a turret) and 49 (encoder in a matching pod)."""
    mc, pod = drive["motor_cover"], drive["encoder_cover"]
    w = D.COVER_WALL
    assert w == P.WALL_SHELL and 2.4 <= w <= 3.0
    mx0, mx1, my0, my1, mz0, mz1 = D.motor_cover_box()
    ex0, ex1, ey0, ey1, ez0, ez1 = D.encoder_cover_box()
    assert (mx0, mx1, my0, my1) == pytest.approx((ex0, ex1, ey0, ey1))                     # one outline
    tb, pb = mc.bounding_box(), pod.bounding_box()
    assert (tb.min.X, tb.max.X, tb.min.Y) == pytest.approx((pb.min.X, pb.max.X, pb.min.Y))
    zm, ze = 90.0, P.IDLER_Z
    assert _wall(mc, (60.0, 0.0, zm), "y", my0, +1, w) and _wall(mc, (0.0, P.PULLEY_Y, zm), "x", mx1, -1, w)
    assert _wall(mc, (60.0, P.PULLEY_Y - 20.0, 0.0), "z", mz1, -1, w)                       # the roof
    assert _wall(mc, (50.0, 0.0, zm), "y", my1, -1, w)                                      # rear, clear of vents and screw
    assert _wall(pod, (100.0, 0.0, ze), "y", ey0, +1, w) and _wall(pod, (0.0, P.PULLEY_Y, ze), "x", ex1, -1, w)
    assert _wall(pod, (100.0, P.PULLEY_Y, 0.0), "z", ez1, -1, w)
    assert _wall(pod, (120.0, 0.0, ze), "y", ey1, -1, w)
    assert _convex_radii(mc) == {P.R_M} and _convex_radii(pod) == {P.R_M}
    # C1 round the far face: each one's +X end
    for part, far in ((mc, Vector(mx1, P.PULLEY_Y, mz1)), (pod, Vector(ex1, P.PULLEY_Y, ez1))):
        assert not part.is_inside(far - Vector(0.3, 0.0, 0.3)) and part.is_inside(far - Vector(0.7, 0.0, 0.7))
    # one rear plane, inside the column's back face; only the pod's lip by its cable notch and each one's corner
    # stand proud of it
    cn, tn = D.pod_corner(), D.turret_corner()
    back, up = D.POD_CORNER
    assert tb.max.Y == pytest.approx(D.COVER_REAR_Y + back) and pb.max.Y == pytest.approx(D.COVER_REAR_Y + back)
    assert (tb.max.Z, pb.max.Z) == pytest.approx((mz1 + up, ez1 + up))
    # the corner: one section on both, measured from each one's own rear plane and roof
    assert (tn["y"] - my1, tn["z"] - mz1, tn["zf"] - mz1, tn["ya"]) == pytest.approx((cn["y"] - ey1, cn["z"] - ez1, cn["zf"] - ez1, cn["ya"]))
    assert (mc & box(mx0 - 1, mx1 + 1, D.COVER_REAR_Y + 0.01, my1 + 20, mz0 - 1, tn["zf"])).volume < 1e-6
    xh = D.turret_vent_rows()[1][0]
    for part, c, z1 in ((mc, tn, mz1), (pod, cn, ez1)):
        xm = (c["x0"] + mx1) / 2
        assert _wall(part, (xh, 0.0, c["z"] - w - 3.0), "y", c["y"], -1, w)
        assert _wall(part, (xm, c["y"] - w - 3.0, 0.0), "z", c["z"], -1, w)
        assert part.is_inside(Vector(xm, D.COVER_REAR_Y + 1.0, c["zf"] + 1.0 + 0.3))        # 45-degree flanks
        assert not part.is_inside(Vector(xm, D.COVER_REAR_Y + 1.0, c["zf"] + 1.0 - 0.3))
        assert part.is_inside(Vector(xm, c["ya"] + 1.0 + 0.3, z1 + 1.0)) and not part.is_inside(Vector(xm, c["ya"] + 1.0 - 0.3, z1 + 1.0))
        assert part.is_inside(Vector(mx1 - w / 2, D.COVER_REAR_Y + back / 2, z1 + up / 2))  # closed at the outer end
    # the turret's starts a reveal outside the motor pocket's end, clear of the belt's way up the column's face, and is
    # closed there: each cover prints closed end down, so that end closes over on two 45-degree corbels, one off the
    # corner's rear wall and one off its top, which meet a wall thick at the end
    assert tn["x0"] == pytest.approx(P.POCKET_X1 + P.REVEAL)
    assert (mc & box(mx0 - 1, tn["x0"] - 0.01, my0 - 1, tn["y"] + 1, mz1 + 0.01, tn["z"] + 1)).volume < 1e-6
    yi, zi = tn["y"] - w, tn["z"] - w
    g = D._corner_cap(tn, my1, mz1)                                                        # how far the closed end runs
    for d in (2.0, 6.0, 10.0):                                                             # d from the end: solid within g - d
        x, near = tn["x0"] + w + d, g - d                                                  # of either wall, open beyond
        assert mc.is_inside(Vector(x, yi - near + 0.4, zi - near - 1.0)) and mc.is_inside(Vector(x, yi - near - 1.0, zi - near + 0.4))
        assert not mc.is_inside(Vector(x, yi - near - 0.4, zi - near - 0.4))
    assert mc.is_inside(Vector(tn["x0"] + w / 2, yi - 3.0, zi - 3.0))                      # the end itself: a whole wall
    assert not mc.is_inside(Vector(tn["x0"] + w + g + 0.5, yi - 0.5, zi - 0.5))            # and past it the corner is open
    assert (pod & box(ex0 - 1, ex1 + 1, D.COVER_REAR_Y + D.POD_LIP[1] + 0.01, ey1 + 10, ez0 - 1, cn["zf"])).volume < 1e-6
    assert (pod & box(ex0 - 1, ex1 + 1, D.COVER_REAR_Y + 0.01, ey1 + 10, ez0 - 1, cn["zf"])).bounding_box().size.X < 5.0   # (the lip)
    assert P.HALF - 0.5 <= D.COVER_REAR_Y <= P.HALF
    # vents: the plinth louvres' slot and pitch, high in the rear wall: each one's tops POD_VENT_DROP under its
    # corner's foot
    assert (D.VENT_W, D.VENT_PITCH) == (P.LOUVRE[4], P.LOUVRE[5])
    zh = D.turret_vent_rows()[1][1]
    assert zh + D.VENT_H == pytest.approx(tn["zf"] - D.POD_VENT_DROP)
    rows = ((mc, xh, D.MOTOR_VENTS, zh + D.VENT_H / 2, mz0, mz1, D.COVER_REAR_Y),
            (pod, V.ENC_BODY_FACE + P.ENC_L / 2, D.POD_VENTS, cn["zf"] - D.POD_VENT_DROP - D.POD_VENT_H / 2, ez0, ez1, D.COVER_REAR_Y))
    assert D.MOTOR_VENTS * D.VENT_W * D.VENT_H >= 400.0
    for part, xc, n, zv, z0, z1, face in rows:
        assert zv > (z0 + z1) / 2                                                           # in the upper half
        for k in range(n):
            x = xc + (k - (n - 1) / 2) * D.VENT_PITCH
            y = face - w / 2
            assert not part.is_inside(Vector(x, y, zv)) and not part.is_inside(Vector(x + D.VENT_W / 2 - 0.1, y, zv))
            assert part.is_inside(Vector(x + D.VENT_W / 2 + 0.1, y, zv))
            assert part.is_inside(Vector(x + D.VENT_PITCH / 2, y, zv))
    # the screw
    seats = {"motor_cover": D.MB_Y1, "encoder_cover": D.ARM_Y[1][1]}
    for name in COVERS:
        (f,) = drive[name].fasteners
        assert (f.size, f.length, f.dir) == ("M3", D.COVER_SCREW_L, (0, -1, 0)) and f.length == 10.0
        assert P.KEY[f.size] == 2.5 and f.length in HW.STOCK_LEN
        assert D.COVER_REAR_Y - f.head[1] <= D.POD_CBORE + 1e-9                              # on (or flush in) the rear face
        assert f.nut_at + P.NUT_H["M3"] <= f.length - 0.5                                    # thread right through the nut
        assert seats[name] - (f.head[1] - f.nut_at) == pytest.approx(D.COVER_NUT_SKIN)
    assert D.PRINT_UP["motor_cover"] == D.PRINT_UP["encoder_cover"] == (-1, 0, 0)
    assert D.KIND["motor_cover"] == D.KIND["encoder_cover"] == "printed"


def test_the_turret_stands_in_the_pods_outline_from_the_deck_reveal_to_the_brackets_top(drive):
    """Requirement 49: the two drive ends match. The turret's plan is the pod's: the same reveal
    off the column, the same outer end, the same front and rear planes. It is longer than the
    motor needs; the room behind the motor is where its leads turn toward the lead arm."""
    mc = drive["motor_cover"]
    w = D.COVER_WALL
    x0, x1, y0, y1, z0, z1 = D.motor_cover_box()
    bb = mc.bounding_box()
    back, up = D.POD_CORNER                                                               # (its rear-top corner stands proud)
    assert (bb.min.X, bb.max.X, bb.min.Y, bb.max.Y, bb.min.Z, bb.max.Z) == pytest.approx((x0, x1, y0, y1 + back, z0, z1 + up))
    assert (x0, x1, y0, y1) == pytest.approx(D.encoder_cover_box()[:4])
    assert x1 == pytest.approx(V.ENC_BODY_FACE + D.POD_REACH + w) and x1 - x0 == pytest.approx(bb.size.X)
    assert z0 == pytest.approx(P.DECK_Z + 1.0) and z1 == pytest.approx(P.MOTOR_Z + D.MB_HALF)
    assert (y0, y1) == pytest.approx((D.MB_Y0 - P.FIT - w, D.MB_Y1 + P.FIT + w))          # a slip fit over the cheeks
    assert x0 - P.HALF == pytest.approx(P.REVEAL)
    behind = x1 - w - (V.MOTOR_FACE_X + P.NEMA_L)                                         # inside, behind the motor's rear end
    assert behind >= D.MOTOR_LEAD_ROOM + 20.0 and 2.0 <= D.MOTOR_LEAD_ROOM <= 3.0
    room = box(V.MOTOR_FACE_X + P.NEMA_L + 0.05, V.MOTOR_FACE_X + P.NEMA_L + D.MOTOR_LEAD_ROOM, P.PULLEY_Y - P.NEMA_W / 2,
               P.PULLEY_Y + P.NEMA_W / 2, P.MOTOR_Z - P.NEMA_W / 2 - D.TENSION, P.MOTOR_Z + P.NEMA_W / 2 + D.TENSION)
    assert A.clashes({"room": room}, {k: v for k, v in drive.items() if k != "motor"}) == []   # the leads' turn, free
    # open underneath and toward the column; the plinth's deck slot for the motor's leads lies inside it
    assert (box(x0 + w + 0.5, x1 - w - 0.5, y0 + w + 0.5, y1 - w - 0.5, z0 - 1.0, D.MB_SHOULDER_Z - 0.3) & mc).volume < 1e-6
    assert (box(x0 - 1.0, x0 + 5.0, y0 + w + 0.5, y1 - w - 0.5, z0 - 1.0, D.MB_SHOULDER_Z - 0.3) & mc).volume < 1e-6
    lx0, lx1, ly0, ly1 = P.MOTOR_LEAD_WINDOW
    assert x0 + w <= lx0 and lx1 <= x1 - w - 1.0 and y0 + w + 1.0 <= ly0 and ly1 <= y1 - w - 1.0
    assert (D.motor_lead_zone() & mc).volume < 1e-6


def test_the_turrets_roof_rests_on_the_brackets_shoulders_flush_round_the_land(drive):
    """The roof sits on the two shoulders (so the turret hangs on the bracket, located in Z),
    and its notch leaves a reveal round the land the belt comes out of: one flush top.

    Requirements 48 (motor in a turret) and 49 (encoder in a matching pod)."""
    mc, mb = drive["motor_cover"], drive["motor_bracket"]
    z1 = P.MOTOR_Z + D.MB_HALF
    assert A.clashes({"motor_cover": mc}, {"motor_bracket": mb}) == []
    assert (Pos(0, 0, -0.3) * mc & mb).volume > 50.0                                       # the shoulders carry it
    assert D.MB_SHOULDER_Z == pytest.approx(z1 - D.COVER_WALL)
    ya, yb = D.LAND_Y
    zt = z1 - 1.0
    for y, s in ((ya, -1), (yb, +1)):
        assert mb.is_inside(Vector(26.0, y - s * 0.3, zt)) and not mb.is_inside(Vector(26.0, y + s * 0.3, zt))  # the land
        assert not mc.is_inside(Vector(26.0, y + s * (P.REVEAL - 0.2), zt))                 # the reveal
        assert mc.is_inside(Vector(26.0, y + s * (P.REVEAL + 0.2), zt))                     # the roof, over the shoulder
        assert mb.is_inside(Vector(26.0, y + s * 5.0, D.MB_SHOULDER_Z - 0.3))                  # the shoulder under it
    assert not mc.is_inside(Vector(P.POCKET_X1 + P.REVEAL - 0.2, P.PULLEY_Y, zt))
    assert mc.is_inside(Vector(P.POCKET_X1 + P.REVEAL + 0.2, P.PULLEY_Y, zt))
    assert not mc.is_inside(Vector(P.HALF + P.REVEAL + 0.2, P.PULLEY_Y, zt))                # open toward -X
    # the belt slots keep 4 mm of land each side and 5 mm of pocket roof under the shoulders
    sy = D.BELT_SLOT[1]
    assert P.BELT_FRONT_Y - sy / 2 - ya >= 4.0 and yb - (P.BELT_BACK_Y + sy / 2) >= 4.0
    assert D.MB_SHOULDER_Z - D.MB_ROOF >= 5.0
    for cz in (200.0, 450.0):
        assert A.clashes({"belt": V.belt(cz)}, {"motor_cover": mc}) == []


def test_the_motor_bracket_has_an_apron_that_closes_the_turrets_open_side(drive):
    """The turret is open toward the column. The apron (one wall thick, on the column face, from
    the bracket down to the turret's foot) closes that side under the bracket, with the turret's
    walls lapping its edges. Only the fourth column screw's boss stands out of it.

    Requirements 48 (motor in a turret) and 49 (encoder in a matching pod)."""
    mb = drive["motor_bracket"]
    x0, _, y0, y1, z0, _ = D.motor_cover_box()
    zb = P.MOTOR_Z - D.MB_HALF
    (f,) = [f for f in mb.fasteners if f.entry is not None and f.head[2] < zb]
    apron = box(P.HALF + P.C_FOOT + 0.01, P.HALF + D.COVER_WALL, D.MB_Y0, D.MB_Y1, z0, zb) \
        - cyl_x(P.HALF, P.HALF + D.COVER_WALL + 1.0, 0.0, f.head[2], P.CLR["M5"] + 0.1)
    assert (apron & mb).volume == pytest.approx(apron.volume, rel=1e-6)            # above its bed chamfer, the full width
    assert not mb.is_inside(Vector(P.HALF + 0.2, 20.0 - 4.5 - 6.0, z0 + 0.2)) and mb.is_inside(Vector(P.HALF + 0.5, 0.0, z0 + 0.5))
    assert mb.bounding_box().min.Z == pytest.approx(z0)
    bw, bd = D.APRON_BOSS
    boss = box(P.HALF, P.HALF + D.COL_CLAMP, -bw / 2, bw / 2, f.head[2] - bd, zb)
    beyond = box(P.HALF + D.COVER_WALL + 0.01, P.POCKET_X1, D.MB_Y0, D.MB_Y1, z0, zb - 0.01) - boss
    assert (beyond & mb).volume < 1e-6                                                     # one wall thick but for the boss
    assert x0 < P.HALF + D.COVER_WALL - 1.0                                                # the walls lap it by > 1 mm
    assert D.MB_Y0 - (y0 + D.COVER_WALL) == pytest.approx(P.FIT) and (y1 - D.COVER_WALL) - D.MB_Y1 == pytest.approx(P.FIT)


def test_the_idler_bracket_has_an_apron_that_closes_the_pods_open_side(drive):
    """The pod is open toward the column too. The idler bracket's apron (one wall thick, on the
    column's face) closes that side in front of the block and above it, up to half a
    millimetre under the pod's roof, with the pod's walls lapping its edges: from the -X side
    nothing inside the pod shows in front of the column.

    Requirements 48 (motor in a turret) and 49 (encoder in a matching pod)."""
    ib, pod = drive["idler_bracket"], drive["encoder_cover"]
    w = D.COVER_WALL
    x0, _, y0, _, z0, z1 = D.encoder_cover_box()
    (a0, _), (_, b1) = D.ARM_Y
    zt, za = P.IDLER_Z + D.IDLER_BLOCK_TOP, D.pod_apron_top()
    e = 0.01
    front = box(P.HALF + e, P.HALF + w - e, D.MB_Y0 + e, a0, z0 + 1.0, zt)                # in front of the block
    above = box(P.HALF + e, P.HALF + w - e, D.MB_Y0 + e, -b1 - e, zt, za - e)              # above it, in front of the tower
    for slab in (front, above):
        assert (slab & ib).volume == pytest.approx(slab.volume, rel=1e-6)
    beyond = box(P.HALF + w + P.R_S + e, P.POCKET_X0, D.MB_Y0, a0 - e, z0, za) + \
        box(P.HALF + D.COL_CLAMP + e, P.POCKET_X0, D.MB_Y0, -b1 - e, zt + e, za)
    assert (beyond & ib).volume < 1e-6                                                     # one wall thick
    assert ib.bounding_box().max.Z == pytest.approx(za) and ib.bounding_box().min.Y == pytest.approx(D.MB_Y0)
    assert (z1 - w) - za == pytest.approx(D.POD_APRON_GAP) and D.POD_APRON_GAP >= 0.25 + P.FIT   # under the roof, wherever the layout puts it
    assert x0 < P.HALF + w - 1.0 and D.MB_Y0 - (y0 + w) == pytest.approx(P.FIT)             # the walls lap it
    inside = box(x0 + 3.0, x0 + 8.0, D.MB_Y0 + 0.05, -P.HALF - 0.1, z0 + P.C_FOOT + 0.1, za - 0.1)
    assert _unhidden(inside, "x", -1, [P.HALF + w / 2], [ib]) <= 0.05
    assert A.clashes({"pod": pod}, {"idler_bracket": ib}) == []


def test_the_turret_breathes_through_its_rear_low_in_and_high_out(drive):
    """Requirement 26. The skirt is only a reveal above the deck, so the rear wall has two rows of
    slots over the motor's length: one at its foot (in) and one POD_VENT_DROP under the corner's
    foot (out), where the pod has its own: as high as the plain rear wall goes. Each is at least
    400 mm2 and they stand at least 45 mm apart in height (the case's estimated rise is taken
    with that height: test_the_motor_case_stays_under_50_c). Nothing else is cut in the turret:
    the front, the +X face, the roof and the whole corner stay closed."""
    mc = drive["motor_cover"]
    w = D.COVER_WALL
    x0, x1, y0, y1, z0, z1 = D.motor_cover_box()
    cn = D.turret_corner()
    (xl, zl), (xh, zh) = D.turret_vent_rows()
    assert zl == pytest.approx(z0 + D.VENT_FOOT) and zh + D.VENT_H == pytest.approx(cn["zf"] - D.POD_VENT_DROP)
    assert zh - zl >= 45.0 and D.MOTOR_VENTS * D.VENT_W * D.VENT_H >= 400.0
    span = (D.MOTOR_VENTS - 1) / 2 * D.VENT_PITCH + D.VENT_W / 2
    assert xl == xh == pytest.approx(V.MOTOR_FACE_X + P.NEMA_L / 2)
    assert V.MOTOR_FACE_X <= xl - span and xl + span <= V.MOTOR_FACE_X + P.NEMA_L
    (screw,) = mc.fasteners                                                                # the turret's screw stands beside the
    assert screw.head[0] + P.HEAD_D["M3"] / 2 + 3.0 <= xl - span                           # upper row, clear of it
    for zv in (zl, zh):
        row = box(xl - span - 2.0, x1 - D.R_M - 1.0, y1 - w + 0.01, y1 - 0.01, zv + 0.01, zv + D.VENT_H - 0.01)   # (past the screw)
        open_area = (row.volume - (row & mc).volume) / (w - 0.02)
        assert open_area == pytest.approx(D.MOTOR_VENTS * D.VENT_W * (D.VENT_H - 0.02), rel=1e-3)
        for k in range(D.MOTOR_VENTS):
            x = xl + (k - (D.MOTOR_VENTS - 1) / 2) * D.VENT_PITCH
            assert not mc.is_inside(Vector(x, y1 - w / 2, zv + D.VENT_H / 2))
            # each slot opens onto air inside the turret, not onto the bracket or the motor
            way = box(x - D.VENT_W / 2 + 0.05, x + D.VENT_W / 2 - 0.05, y1 - w - 2.0, y1 + 1.0, zv + 0.05, zv + D.VENT_H - 0.05)
            assert A.clashes({"way": way}, {k_: drive[k_] for k_ in ("motor_bracket", "motor_plate", "motor")}) == [], (zv, k)
    e = 0.05
    closed = (box(x0 + 5.0, x1 - 5.0, y0 + e, y0 + w - e, z0 + 2.0, z1 - 5.0),                # the front wall
              box(x1 - w + e, x1 - e, y0 + 5.0, y1 - 5.0, z0 + 2.0, z1 - 5.0),                # the +X wall
              box(P.POCKET_X1 + P.REVEAL + 0.5, x1 - 5.0, y0 + 5.0, cn["ya"] - 1.0, z1 - w + e, z1 - e),   # the roof past the land
              box(cn["x0"] + 1.0, x1 - 5.0, y1, cn["y"] - 5.0, cn["z"] - w + e, cn["z"] - e),     # the corner's top
              box(cn["x0"] + 1.0, x1 - 5.0, cn["y"] - w + e, cn["y"] - e, cn["zf"] + D.POD_CORNER[0] + 1.0, cn["z"] - 5.0))   # and its rear
    for slab in closed:
        assert (slab & mc).volume == pytest.approx(slab.volume, rel=1e-6)


def test_the_turret_keeps_2_mm_of_air_round_the_motor_over_the_whole_tension_travel(drive):
    """Requirements 26 (heat) and 48 (motor in a turret)."""
    mc = drive["motor_cover"]
    for dz in (-D.TENSION, 0.0, D.TENSION):
        mv = Pos(0, 0, dz)
        assert mc.distance_to(mv * V.motor_envelope()) >= 2.0, dz
        moved = {"motor_plate": mv * drive["motor_plate"], "drive_pulley": mv * drive["drive_pulley"]}
        assert A.clashes({"motor_cover": mc}, moved) == []
        assert mc.distance_to(moved["motor_plate"]) >= P.FIT - 1e-6, dz
    # the plate at full up-tension still passes under the roof as the turret slides on
    assert D.MB_SHOULDER_Z - (P.MOTOR_Z + D.PLATE_HALF + D.TENSION) >= 0.5


def _hardware_but(drive, mine):
    """Every drive screw, T-nut and nut except those of `mine`, as parts."""
    fs = [f for f in _fasteners(drive) if f not in mine]
    return {f"hw_{k}": v for k, v in HW.parts_for(fs).items()}


def _encoder_runs(L):
    """The harness's encoder cable solids (every run whose route starts at the encoder)."""
    import harness as HR
    runs = [r for r in HR.RUNS if r.id.startswith("W2")]
    return {f"{r.id}_{k}_{i}": s.solid() for r in runs for k, chain in enumerate(r.route(L)) for i, s in enumerate(chain)}


@pytest.mark.parametrize("name", COVERS)
def test_each_cover_slides_off_toward_plus_x_with_only_its_screw_removed(L, drive, column, name):
    """Moved out along +X in steps, the cover touches nothing: not its bracket, plate, motor or
    encoder, not the fitted belt, the column or any other screw, and the pod not the largest
    hex or the largest cord of any gland the sources ship, at any clock the builder may leave
    it at, nor any piece of the harness's encoder cables. (The motor plate is taken at full
    up-tension as well.)

    Requirements 23 (service), 48 (motor in a turret) and 49 (encoder in a matching pod)."""
    cover = drive[name]
    cb = cover.bounding_box()
    others = {k: v for k, v in drive.items() if k not in (name, "motor")}
    others |= {"motor": V.motor_envelope(), "column": column, "belt": V.belt(400.0)} | _hardware_but(drive, cover.fasteners)
    if name == "motor_cover":
        up = Pos(0, 0, D.TENSION)
        others |= {"plate_up": up * drive["motor_plate"], "motor_up": up * V.motor_envelope(),
                   "arm_up": up * drive["motor_lead_arm"]}
    else:
        for g in GLANDS:
            for clock in _clocks():
                cord = _cord(P.ENC_LEAD_D_MAX, clock, n=24, gland=g)
                others |= {f"gland_{g}_{clock:g}": V.gland_largest(clock, g)} | {f"{g}_{k}": v for k, v in cord.items()}
        others |= {"body": V.body_largest()} | _encoder_runs(L)

    def near(p):                                    # in the tunnel the cover sweeps
        b = p.bounding_box()
        return b.max.X > cb.min.X and b.max.Y > cb.min.Y and b.min.Y < cb.max.Y and b.max.Z > cb.min.Z and b.min.Z < cb.max.Z

    tunnel = {k: v for k, v in others.items() if near(v)}
    assert len(tunnel) >= 4
    far = max(v.bounding_box().max.X for k, v in tunnel.items())
    out = far - cb.min.X + 2.0                                                             # by then it is clear of all of it
    for dx in [0.5, 2.0, 5.0] + [10.0 + 6.0 * k for k in range(int((out - 10.0) // 6.0) + 1)] + [out]:
        assert A.clashes({name: Pos(dx, 0, 0) * cover}, tunnel) == [], dx


COVER_SEATS = [("motor_cover", "motor_bracket", "motor_plate", P.POCKET_X1),
               ("encoder_cover", "idler_bracket", "encoder_plate", V.ENC_BOSS_FACE)]


@pytest.mark.parametrize("name, bracket, plate, x_face", COVER_SEATS)
def test_each_cover_nut_is_boxed_in_by_its_bracket_and_the_plate_bolted_over_it(drive, name, bracket, plate, x_face):
    """The nut's pocket opens only in the bracket's +X face, and the plate bolted onto that face
    closes it: the nut cannot fall out, slide or turn, with the cover on or off. The screw's
    hole is blind (no opening into the pulley pocket or the coupler bay).

    Requirements 19 (no inserts, no tapping), 48 (motor in a turret) and 49 (encoder in a matching
    pod)."""
    (f,) = drive[name].fasteners
    br, pl = drive[bracket], drive[plate]
    nut = HW.hexnut(f)
    for part in (br, pl, drive[name]):
        assert (nut & part).volume < 0.05
    assert (HW.screw(f) & br).volume < 0.05 and (HW.screw(f) & drive[name]).volume < 0.05
    y_seat = f.head[1] - f.nut_at
    c = Vector(f.head[0], y_seat - P.NUT_H["M3"] / 2, f.head[2])
    assert c.X == pytest.approx(x_face - (P.NUT_AF["M3"] + 0.3) / 2)
    assert (Pos(-1.0, 0, 0) * nut & br).volume > 0.5 and (Pos(1.0, 0, 0) * nut & pl).volume > 0.5
    assert (Pos(0, 0, 1.0) * nut & br).volume > 0.5 and (Pos(0, 0, -1.0) * nut & br).volume > 0.5
    assert (Pos(0, 0.5, 0) * nut & br).volume > 5.0                                        # the screw pulls it onto solid
    turned = Pos(*c) * Rot(0, 30, 0) * Pos(*(-c)) * nut
    assert (turned & br).volume + (turned & pl).volume > 0.3                               # it cannot turn
    # the pocket's mouth lies wholly under the plate (the motor plate anywhere in its tension travel)
    r = (P.NUT_AF["M3"] + 0.3) / math.sqrt(3)
    moves = (-D.TENSION, 0.0, D.TENSION) if plate == "motor_plate" else (0.0,)
    for dz in moves:
        for y in (y_seat - P.NUT_H["M3"] - 0.4, y_seat):
            for z in (c.Z - r, c.Z + r):
                assert pl.is_inside(Vector(x_face + 0.5, y, z - dz)), (dz, y, z)
    assert not br.is_inside(Vector(x_face - 0.2, c.Y, c.Z))                                # open at the face
    tip = Vector(*f.head) + Vector(*f.dir) * f.length
    assert br.is_inside(tip + Vector(*f.dir) * 1.0)                                        # blind


TIE_100_BUNDLE = 22.0      # the largest bundle a 100 x 2.5 mm tie closes round (Panduit PLT1M)


def _clocks() -> tuple[float, ...]:
    """The clocks the builder may leave the gland at: the nominal, and ENC_CLOCK_TOL either side
    (the clamp ring takes up where the maker put the gland; this is how well the builder sets it)."""
    return P.ENC_OUTLET_CLOCK - D.ENC_CLOCK_TOL, P.ENC_OUTLET_CLOCK, P.ENC_OUTLET_CLOCK + D.ENC_CLOCK_TOL


def _cord(d: float, clock: float = P.ENC_OUTLET_CLOCK, n: int = 48, until: float | None = None,
          gland: tuple[float, float] = V.GLAND) -> dict:
    """The encoder's cord inside the pod at diameter d, from `gland` clocked `clock`: a ball at each
    step of its centre line and a cylinder along each step, as separate solids (one fused solid
    of a hundred tangent pieces is slow and fragile). It ends square on the gland's tip: nothing
    of the pieces by the tip is kept behind the tip's plane, where the gland is. `until`: only as
    far toward the column as this x."""
    from build123d import Cylinder, Plane, Sphere
    pts = [p for p in D.rounded(D.cord_corners(clock, gland), P.ENC_LEAD_BEND, 180.0 / n) if until is None or p[0] >= until]
    tip, a = Vector(*pts[0]), math.radians(clock)
    axis = Vector(0, math.cos(a), math.sin(a))
    behind = Plane(origin=tip - axis * d, z_dir=axis).location * Cylinder(2 * d, 2 * d)

    def kept(piece, at):
        return piece - behind if (at - tip).length < d else piece

    out = {f"cord{clock:g}_b0": kept(Pos(*pts[0]) * Sphere(d / 2), tip)}
    for k, (p, q) in enumerate(zip(pts, pts[1:])):
        va, vb = Vector(*p), Vector(*q)
        if (vb - va).length < 1e-6:
            continue
        out[f"cord{clock:g}_c{k}"] = kept(Plane(origin=(va + vb) * 0.5, z_dir=(vb - va).normalized()).location *
                                         Cylinder(d / 2, (vb - va).length), va)
        out[f"cord{clock:g}_b{k + 1}"] = kept(Pos(*q) * Sphere(d / 2), vb)
    return out


INSIDE_POD = ("idler_bracket", "idler_guard", "encoder_plate", "encoder_ring", "coupler", "idler_shaft", "encoder", "idler_pulley", "bearings")


def test_the_pod_is_one_shell_over_the_whole_idler_bracket_in_the_turrets_planes(drive):
    """Requirement 49. The pod and the turret have one outline in plan: the same reveal off the
    column, the same outer end (set by the encoder and the air behind it), the same front and
    rear planes. The pod stands from the bracket's underside to a reveal under the head cap.
    The bracket, the plate, the coupler and the encoder are all inside it."""
    pod = drive["encoder_cover"]
    w = D.COVER_WALL
    x0, x1, y0, y1, z0, z1 = D.encoder_cover_box()
    bb = pod.bounding_box()
    assert (bb.min.X, bb.max.X, bb.min.Y, bb.min.Z) == pytest.approx((x0, x1, y0, z0))
    assert (bb.max.Y, bb.max.Z) == pytest.approx((y1 + D.POD_CORNER[0], z1 + D.POD_CORNER[1]))   # its corner duct
    below = pod & box(x0 - 1, x1 + 1, y0 - 1, y1 + 10, z0 - 1, D.pod_corner()["zf"] - 0.01)
    assert below.bounding_box().max.Y == pytest.approx(y1 + D.POD_LIP[1])                  # under it: only the lip, on the rear face
    assert (x0, x1, y0, y1) == pytest.approx(D.motor_cover_box()[:4]) and x0 == pytest.approx(P.HALF + P.REVEAL)
    assert z0 == pytest.approx(P.IDLER_Z - D.IDLER_BOTTOM) and z1 == pytest.approx(D.cap_foot_at_most() - P.REVEAL)
    # its outer end: GLAND_AIR behind the largest hex on the gland nearest the rear end of the longest body
    assert x1 - w - V.ENC_BODY_FACE == pytest.approx(D.POD_REACH) == pytest.approx(P.ENC_BODY_L_MAX - P.ENC_OUTLET_IN_RANGE[0]
                                                                                 + P.ENC_GLAND_AF_MAX / math.sqrt(3) + D.GLAND_AIR)
    assert D.POD_REACH == pytest.approx(40.0, abs=0.01) and D.POD_REACH - P.ENC_BODY_L_MAX >= 2.0
    assert len(pod.solids()) == 1                                                          # no second piece, no seam
    for k in INSIDE_POD:
        b = drive[k].bounding_box()
        assert y0 + w <= b.min.Y and b.max.Y <= y1 - w and z0 <= b.min.Z + 1e-6 and b.max.Z <= z1 - w and b.max.X <= x1 - w, k
    assert A.clashes({"pod": pod}, {k: drive[k] for k in INSIDE_POD}) == []
    assert pod.distance_to(drive["encoder"]) >= D.BODY_AIR - 1e-6
    # from the front, from above and from the end the bracket is wholly behind it
    hidden = box(x0, V.ENC_BOSS_FACE, D.MB_Y0, D.ARM_Y[1][1], z0 + P.R_M, D.pod_apron_top())   # above the pod's bottom round
    assert _unhidden(hidden, "y", -1, [y0 + w / 2], [pod]) <= 0.05
    cn = D.pod_corner()                                                                    # (all but the strip between the corner
    slot = (cn["x0"] - x0) * (D.ARM_Y[1][1] - cn["ya"])                                    # duct's open end and the rim, which lies
    above = [cn["z"] - w / 2] + [cn["z"] - 0.5 * k for k in range(2, int(2 * D.POD_CORNER[1]) + 3)] + [z1 - w / 2]
    assert _unhidden(hidden, "z", +1, above, [pod]) <= slot + 0.05                         # under the head cap's skirt)
    assert _unhidden(hidden, "x", +1, [x1 - w / 2], [pod]) <= 0.05
    # from the rear: all but the cord's notch at the rim, and the screw's own socket and the clearance round its head
    xn, zn0, zn1 = D.rear_notch()
    (f,) = pod.fasteners
    behind = [cn["y"] - w / 2] + [cn["y"] - 0.5 * k for k in range(2, int(2 * D.POD_CORNER[0]) + 3)] + [y1 - w / 2]
    rim = (cn["x0"] - x0) * (D.pod_apron_top() - zn1)                                      # ...and the rim beside the duct's open end
    assert _unhidden(hidden, "y", +1, behind, [pod, HW.screw(f)]) <= (xn - x0) * (zn1 - zn0) + rim + 15.0


def test_the_pods_underside_is_the_brackets_own_bottom_face_with_a_reveal_round_it(drive):
    """Five sides are closed. Underneath, the pod is cut out round the bracket's block and arms,
    a reveal all round, and the bracket's bottom face fills the cut-out flush: the belt and the
    carriage come up to the plane they always did. What is left of the floor closes the gap in
    front of the bracket and the coupler bay, and under the encoder lies either side of a slot
    along the body's lowest line.

    Requirements 11 (pinch points), 32 (seams) and 49 (encoder in a matching pod)."""
    pod, ib = drive["encoder_cover"], drive["idler_bracket"]
    w = D.COVER_WALL
    x0, x1, y0, y1, z0, z1 = D.encoder_cover_box()
    (a0, a1), (b0, b1) = D.ARM_Y
    xo, xr = V.OUTER_WALL_X1 + P.REVEAL, V.ENC_BOSS_FACE + P.REVEAL
    assert ib.bounding_box().min.Z == pytest.approx(z0)                                    # flush
    zf = z0 + w / 2
    for x in (30.0, 50.0, 70.0):                                                           # along the front arm
        assert pod.is_inside(Vector(x, a0 - P.REVEAL - 0.2, zf)) and not pod.is_inside(Vector(x, a0 - P.REVEAL + 0.2, zf))
        assert pod.is_inside(Vector(x, (y0 + a0 - P.REVEAL) / 2, zf))                      # the strip in front of the bracket
    xa = P.HALF + w                                                                        # ...which stops a reveal off the apron
    assert not pod.is_inside(Vector(xa + P.REVEAL - 0.2, (y0 + a0) / 2, zf)) and pod.is_inside(Vector(xa + P.REVEAL + 0.2, (y0 + a0) / 2, zf))
    for y in (a1 + P.REVEAL + 0.2, b0 - P.REVEAL - 0.2):                                   # the tongue under the coupler bay
        assert pod.is_inside(Vector(xo + 0.2, y, zf)) and not pod.is_inside(Vector(xo - 0.2, y, zf))
    assert not pod.is_inside(Vector(70.0, a1 + P.REVEAL - 0.2, zf)) and not pod.is_inside(Vector(70.0, b0 - P.REVEAL + 0.2, zf))
    assert pod.is_inside(Vector(xr + 0.2, a0 + 3.0, zf)) and not pod.is_inside(Vector(xr - 0.2, a0 + 3.0, zf))   # past the arms' ends
    assert not pod.is_inside(Vector(30.0, b1 + P.REVEAL - 0.2, zf))
    cb = drive["coupler"].bounding_box()
    assert a1 + P.REVEAL <= cb.min.Y and cb.max.Y <= b0 - P.REVEAL and xo <= cb.min.X + 1e-6 + P.REVEAL and cb.max.X <= xr
    # under the encoder the floor is open along its lowest line: the largest body sold stands lower than the floor's
    # top, too near the underside for a floor to pass under it with air. The slot puts the floor's two top inner
    # edges BODY_AIR off that body, and runs from the cut round the bracket's block to the end wall, through the
    # tongue, so no floor in that line meets the body as the pod slides off toward +X
    sx0, sx1, sy0, sy1 = D.floor_slot()
    assert P.IDLER_Z - P.ENC_BODY_D_MAX / 2 - z0 < w and D.BODY_AIR == 1.0
    for y in (sy0, sy1):
        assert math.hypot(y - P.PULLEY_Y, P.IDLER_Z - (z0 + w)) == pytest.approx(P.ENC_BODY_D_MAX / 2 + D.BODY_AIR)
    assert (sx0, sx1) == pytest.approx((xo, x1 - w))
    for x in (sx0 + 0.2, (xo + xr) / 2, V.ENC_BODY_FACE, (sx0 + sx1) / 2, sx1 - 0.2):
        assert not pod.is_inside(Vector(x, P.PULLEY_Y, zf)) and not pod.is_inside(Vector(x, sy0 + 0.2, zf))
        assert pod.is_inside(Vector(x, sy0 - 0.2, zf)) and pod.is_inside(Vector(x, sy1 + 0.2, zf))
    # nothing over 8 x 3 opens under the idler: the pocket's floor is still the guard (requirement 11)
    gb = drive["idler_guard"].bounding_box()
    assert gb.min.Z - z0 == pytest.approx(D.GUARD_RECESS) and P.REVEAL <= D.BELT_SLOT[1]
    # the pod hangs on the bracket: a rib under its roof on the front arm, its lug on the rear arm
    assert A.clashes({"pod": pod}, {"idler_bracket": ib}) == []
    assert (Pos(0, 0, -0.3) * pod & ib).volume > 5.0
    assert pod.distance_to(ib) < 1e-6


def test_the_encoder_plate_sits_inside_the_pod_and_its_finger_ties_the_cord_by_the_gland(drive):
    """The plate's edge stands inside the arms' section; its four screws go into the arms. A
    finger stands up from its top edge and reaches back over the encoder, in front of the gland
    and of the cord where it rises from the gland's tip. It is a ladder: two rails, a web between
    them, tie windows through the web and a rung left past each. Wherever along the body the
    bought gland stands, its cord passes a rung: the tie goes through the windows either side,
    round the rung and round the cord within 40 mm of the gland (requirement 64), so a pull on
    the cord stops at the plate and never reaches the encoder.

    Requirements 49 (encoder in a matching pod) and 64 (strain relief at every end)."""
    ep, pod = drive["encoder_plate"], drive["encoder_cover"]
    eb = ep.bounding_box()
    inn = D.COVER_WALL + P.FIT
    (a0, _), (_, b1) = D.ARM_Y
    zb, zt = P.IDLER_Z - D.IDLER_BOTTOM, P.IDLER_Z + D.IDLER_BLOCK_TOP
    assert (eb.min.Y, eb.min.Z) == pytest.approx((a0 + inn, zb + inn)) and inn == pytest.approx(D.ENC_PLATE_IN)
    assert ep.is_inside(Vector(V.ENC_BOSS_FACE + 1.0, b1 - inn - 0.3, P.IDLER_Z))
    assert not ep.is_inside(Vector(V.ENC_BOSS_FACE + 1.0, b1 - inn + 0.3, P.IDLER_Z))      # the body's rear edge
    assert ep.is_inside(Vector(V.ENC_BOSS_FACE + 1.0, P.PULLEY_Y - 15.0, zt - inn - 0.3))
    assert not ep.is_inside(Vector(V.ENC_BOSS_FACE + 1.0, P.PULLEY_Y - 15.0, zt - inn + 0.3))   # and its top edge
    assert pod.distance_to(ep) >= P.FIT - 0.02
    arm = [f for f in ep.fasteners if f.side_nut]
    assert len(arm) == 4 and sorted({f.head[1] for f in arm}) == pytest.approx(sorted(D.ENC_SCREW_Y))
    r = P.HEAD_D["M3"] / 2
    for f in arm:
        _, y, z = f.head
        assert min(y - r - eb.min.Y, (b1 - inn) - (y + r), z - r - eb.min.Z, (zt - inn) - (z + r)) >= 0.5
        assert pod.distance_to(HW.screw(f)) >= 0.5
        assert "encoder_cover" in f.before                                                 # the pod goes on after them
    # the finger: two rails and a web, the web cut by a tie window on the plate's side of each rung
    free, _, gap, _ = P.TIE_BRIDGE
    (x, y, z), along, kind = D.harness_anchors()["ENC-FINGER"]
    tx, ty, tz = D.cord_tie()
    f1 = D.finger_face()
    rail_h, rail_t = D.FINGER_RAIL
    f0 = f1 - rail_t
    assert kind == "tie saddle" and along == (0, 0, 1)
    rungs, windows = D.finger_rungs(), D.finger_windows()
    assert len(rungs) == len(windows) == 3 and rungs[1] == pytest.approx(tx)               # the cord drawn passes the middle one
    assert [q - p for p, q in zip(rungs, rungs[1:])] == pytest.approx([free + D.TIE_WEB] * 2) == [D.FINGER_PITCH] * 2
    assert (x, y, z) == pytest.approx((tx, f1 - D.FINGER_T / 2, tz)) and ep.is_inside(Vector(x, y, z))   # in that rung
    assert (D.TIE_WEB, free, gap, D.FINGER_T, D.FINGER_RAIL) == (2.0, 6.0, 4.0, 3.0, (2.0, 7.5))
    assert D.FINGER_H == gap + 2 * rail_h and eb.max.X == pytest.approx(rungs[-1] + D.TIE_WEB / 2)
    e = 0.05
    for (wx0, wx1), rx in zip(windows, rungs):
        assert (wx0, wx1) == pytest.approx((rx - D.TIE_WEB / 2 - free, rx - D.TIE_WEB / 2))
        assert (box(wx0 + e, wx1 - e, f0 - 1.0, f1 + 1.0, tz - gap / 2 + e, tz + gap / 2 - e) & ep).volume < 1e-6   # right through
        rung = box(rx - D.TIE_WEB / 2 + e, rx + D.TIE_WEB / 2 - e, f1 - D.FINGER_T + e, f1 - e, tz - gap / 2, tz + gap / 2)
        assert (rung & ep).volume == pytest.approx(rung.volume, rel=1e-6), rx
        assert not ep.is_inside(Vector(rx, f1 - D.FINGER_T - 0.3, tz))                     # no deeper than the web: the tie's loop stays short
    for lo in (tz - gap / 2 - rail_h, tz + gap / 2):                                       # the rails run whole from the plate to the end
        rail = box(V.ENC_BODY_FACE, eb.max.X - e, f0 + e, f1 - e, lo + e, lo + rail_h - e)
        assert (rail & ep).volume == pytest.approx(rail.volume, rel=1e-6), lo
    assert windows[0][0] >= V.ENC_BODY_FACE + 2.5
    assert tz - D.FINGER_H / 2 >= P.IDLER_Z + P.ENC_BODY_D_MAX / 2 + D.CORD_AIR           # over the largest body
    finger = box(V.ENC_BODY_FACE + 0.5, eb.max.X, f0, f1, tz - D.FINGER_H / 2, tz + D.FINGER_H / 2)
    assert finger.distance_to(V.body_largest()) >= D.CORD_AIR - 1e-6 and pod.distance_to(finger) >= 2.5
    # whichever gland the encoder has (the one drawn and the four ends of what the sources ship) and wherever in the
    # tolerance it is left: the finger and the plate stand GLAND_AIR in front of its largest hex and of the largest cord,
    # the cord passes within reach of a rung, a 100 mm tie closes round that rung and the cord (out and back between
    # the web's front and the cord's far side, leaning to the rung, and across each), and the tie is within reach of
    # the gland's tip (requirement 64: 40 mm, less the 15 the cord may lie along the tie's own width and slack)
    assert _clocks() == (51.0, 56.0, 61.0)
    loops, lean, reach = {}, {}, {}
    for g in GLANDS:
        for clock in _clocks():
            assert ep.distance_to(V.gland_largest(clock, g)) >= D.GLAND_AIR - 1e-3, (g, clock)
            assert A.clashes({"plate": ep}, _cord(P.ENC_LEAD_D_MAX + 2 * D.GLAND_AIR - 0.02, clock, gland=g)) == [], (g, clock)
            (cx, cy, cz), rx = D.cord_rung(clock, g)
            lean[g, clock] = abs(cx - rx)
            loops[g, clock] = 2 * math.hypot(cy + P.ENC_LEAD_D_MAX / 2 - (f1 - D.FINGER_T), cx - rx) + D.TIE_WEB + P.ENC_LEAD_D_MAX
            reach[g, clock] = math.dist((cx, cy, cz), D.gland_tip(clock, g))
    assert max(lean.values()) <= D.FINGER_PITCH / 2 + 0.5, lean
    assert max(loops.values()) <= math.pi * TIE_100_BUNDLE - 5.0, loops
    assert max(reach.values()) <= 40.0 - 15.0, reach
    # the clock mark: a V in the plate's top edge on the line from the encoder's axis at ENC_OUTLET_CLOCK, in the plain
    # edge behind the finger. The gland is turned to point at it
    ny, nz = D.clock_notch()
    assert math.degrees(math.atan2(nz + D.CLOCK_NOTCH - P.IDLER_Z, ny - P.PULLEY_Y)) == pytest.approx(P.ENC_OUTLET_CLOCK)
    assert nz + D.CLOCK_NOTCH == pytest.approx(zt - inn) and D.CLOCK_NOTCH == 1.5
    xm = (V.ENC_BOSS_FACE + V.ENC_BODY_FACE) / 2
    assert not ep.is_inside(Vector(xm, ny, nz + 0.2)) and ep.is_inside(Vector(xm, ny, nz - 0.2))
    assert ep.is_inside(Vector(xm, ny - D.CLOCK_NOTCH - 0.3, zt - inn - 0.2)) and ep.is_inside(Vector(xm, ny + D.CLOCK_NOTCH + 0.3, zt - inn - 0.2))
    assert f1 + 1.0 <= ny - D.CLOCK_NOTCH and ny + D.CLOCK_NOTCH <= b1 - inn - 1.0
    # a pull on the cord bends the finger across its layers (it prints standing up). Past the first window only the
    # rails carry it: 10 N at the furthest rung stays under requirement 43's 7 MPa across the layers at the window
    # nearest the plate, where the web alone would not
    arm = rungs[-1] - windows[0][0]
    rails = 2 * rail_h * rail_t ** 2 / 6
    assert 10.0 * arm / rails <= 7.0 < 10.0 * arm / (2 * rail_h * D.FINGER_T ** 2 / 6)
    assert 10.0 * (rungs[-1] - V.ENC_BODY_FACE) / (rails + gap * D.FINGER_T ** 2 / 6) <= 7.0   # and at the root, web and all


def _radius(a, b, c) -> float:
    """Radius of the circle through three points (inf if they are in line)."""
    ab, bc, ca = math.dist(a, b), math.dist(b, c), math.dist(c, a)
    s = (ab + bc + ca) / 2
    area = math.sqrt(max(s * (s - ab) * (s - bc) * (s - ca), 0.0))
    return math.inf if area < 1e-9 else ab * bc * ca / (4 * area)


def test_the_cord_runs_uncut_from_the_gland_on_its_static_bend_to_the_hand_over(drive):
    """Requirements 63-66 and the static-cord exception. The encoder's own cord runs uncut from
    its gland. It is fixed to the frame and never flexes in use, so it bends no tighter than 4 x
    its largest diameter (R28), nominal and largest alike: out of the gland along its axis, a
    bend toward the column, along under the pod's roof, and down on a second bend to the
    hand-over inside the pod beside the column's rear corner. There this module's path ends,
    going down toward the column; encoder_hand_over() gives the point and the unit tangent, and
    the head's cable cover takes it on from there, through the notch in the pod's rim."""
    r = P.ENC_LEAD_BEND
    assert r == 4 * P.ENC_LEAD_D_MAX == 28.0 and r >= 4 * P.ENC_LEAD_D
    pts = D.encoder_cable_path(240)
    assert min(_radius(a, b, c) for a, b, c in zip(pts, pts[1:], pts[2:])) >= r - 0.05
    gland = D.gland_tip()
    a = math.radians(P.ENC_OUTLET_CLOCK)
    step = next(Vector(*q) - Vector(*pts[0]) for q in pts[1:] if math.dist(q, pts[0]) > 0.1)
    assert pts[0] == pytest.approx(gland) and step.normalized().dot(Vector(0, math.cos(a), math.sin(a))) >= math.cos(math.radians(2.0))
    # the hand-over: where the path ends, and how
    point, tangent = D.encoder_hand_over()
    hx, hy, hz = D.HAND_OVER
    # the head's cable cover sizes its bulge and its entry from this point: it moves only with them (test_top)
    assert (hx, hy, hz) == pytest.approx((P.HALF + 7.5, 16.8, 14.0))
    assert point == pytest.approx((hx, hy, P.IDLER_Z + hz)) and pts[-1] == pytest.approx(point)
    assert D.harness_anchors()["ENC-EXIT"][0] == pytest.approx(point)
    assert math.sqrt(sum(v * v for v in tangent)) == pytest.approx(1.0)
    last = [q - p for p, q in zip(pts[-2], pts[-1])]
    turn = math.degrees(math.acos(min(1.0, sum(u * v for u, v in zip(last, tangent)) / math.sqrt(sum(v * v for v in last)))))
    assert turn <= 0.5                                                                     # tangent to the path: no kink to hand on
    assert hx - P.ENC_LEAD_D_MAX / 2 - D.CORD_AIR >= D.encoder_cover_box()[0] and tangent[0] < 0 and tangent[2] < 0 and 0 <= tangent[1] <= 0.2     # toward the column and down, leaning back
    assert math.degrees(math.asin(-tangent[2])) > 60.0                                     # steep, for the wrap round the edge
    # beside the column, behind the idler bracket's tower and over its rear arm: the largest cord with air clears the
    # bracket, the plate, the encoder and all else inside the pod
    cord = _cord(P.ENC_LEAD_D_MAX + 2 * D.CORD_AIR)
    assert A.clashes(cord, {k: drive[k] for k in INSIDE_POD}) == []
    # the notch in the rear wall's rim: open from the rim to past the cord, as far up and down as the cord reaches into
    # that wall on its way down and round the column's edge; the wall goes on round it
    pod = drive["encoder_cover"]
    w = D.COVER_WALL
    x0, _, _, y1, z0, z1 = D.encoder_cover_box()
    xn, zn0, zn1 = D.rear_notch()
    rr = P.ENC_LEAD_D_MAX / 2 + D.CORD_AIR
    assert xn >= hx + rr and z0 < zn0 < point[2] - rr and point[2] + rr < zn1 <= z1
    for xx in (x0 + 0.2, xn - 0.2):
        for zz in (zn0 + 0.2, min(zn1, z1 - w) - 0.2):
            assert not pod.is_inside(Vector(xx, y1 - w / 2, zz))
    assert pod.is_inside(Vector(xn + 0.3, y1 - w / 2, (zn0 + zn1) / 2))
    assert pod.is_inside(Vector((x0 + xn) / 2, y1 - w / 2, zn0 - 0.3))                    # the wall goes on under it
    (f,) = pod.fasteners                                                                   # clear of the pod's screw and its lug
    assert f.head[0] - D.POD_LUG[0] - xn >= 30.0
    zone = D.encoder_lead_zone()
    zb = zone.bounding_box()
    assert zb.min.X <= point[0] <= zb.max.X and zb.min.Y <= point[1] <= zb.max.Y and zb.min.Z <= point[2] <= zb.max.Z
    assert (zb.min.Z, zb.max.Z, zb.max.X) == pytest.approx((zn0, zn1, xn))
    assert A.clashes({"lead": zone}, {k: v for k, v in drive.items() if k != "motor"}) == []


def test_the_pods_section_gives_the_cord_room_to_turn_off_its_gland(drive):
    """The gland points radially out of the encoder's body, so the cord goes at least its least
    bend out along the gland's axis before it can run toward the column (the bend turns it a
    right angle at most one radius out). The pod's section must reach that far, with the largest
    cord and its air round it, along the gland's axis at the clock it is set to: the roof and
    rear wall of the pod's rear-top corner, measured from the encoder's axis. The pod's own
    roof and rear wall fall short of it, which is why the corner stands proud.

    Requirements 49 (encoder in a matching pod) and 66 (bends)."""
    _, _, _, y1, _, z1 = D.encoder_cover_box()
    cn = D.pod_corner()
    w = D.COVER_WALL
    rr = P.ENC_LEAD_D_MAX / 2 + D.GLAND_AIR
    a = math.radians(P.ENC_OUTLET_CLOCK)
    need = P.ENC_D / 2 + V.GLAND_OUT_RANGE[1] + P.ENC_LEAD_BEND                           # the longest gland's
    plain = min((y1 - w - P.PULLEY_Y - rr) / math.cos(a), (z1 - w - P.IDLER_Z - rr) / math.sin(a))
    room = min((cn["y"] - w - P.PULLEY_Y - rr) / math.cos(a), (cn["z"] - w - P.IDLER_Z - rr) / math.sin(a))
    assert plain < P.ENC_D / 2 + V.GLAND_OUT_RANGE[0] + P.ENC_LEAD_BEND                    # even the shortest needs the corner
    assert need <= room + P.ENC_LEAD_BEND * (1 - math.sin(math.radians(60.0)))              # the longest: it turns before a right angle
    # the largest cord keeps GLAND_AIR off the pod all the way from the gland to the rear notch's outer edge, whichever
    # gland it is and wherever in the tolerance it is left; through the notch, which is cut round it, it keeps CORD_AIR
    assert D.GLAND_AIR == 1.0 and D.CORD_AIR == 0.3
    pod, xn = drive["encoder_cover"], D.rear_notch()[0]
    for gland in GLANDS:
        for clock in _clocks():
            assert A.clashes({"pod": pod}, _cord(P.ENC_LEAD_D_MAX + 2 * D.GLAND_AIR - 0.02, clock, until=xn, gland=gland)) == [], (gland, clock)
            assert A.clashes({"pod": pod}, _cord(P.ENC_LEAD_D_MAX + 2 * D.CORD_AIR, clock, gland=gland)) == [], (gland, clock)


def test_the_pods_rear_top_corner_is_a_duct_just_big_enough_for_the_cords_turn(drive):
    """The corner stands POD_CORNER (11.5 back, 13.75 up) proud of the pod's rear plane and roof,
    a wall thick, from a reveal outside the head cap's skirt to the pod's outer end, its outer
    edge the pod's own R4 and its two flanks at 45 degrees. It is sized by the cord and nothing
    else: a gland is rigid, so the cord's R28 turn starts at its tip; from every gland the
    sources ship, set at its clock and 5 degrees either side of it, the largest cord keeps
    GLAND_AIR (1 mm) off the corner's two faces, and from one of them comes within 0.3 more of
    each. Every gland's turn is aimed at one lane in the corner (cord_lane), LANE_RUN toward the
    column from the gland drawn. Between the duct's open end and the pod's rim the roof and the
    rear wall are cut away on the duct's section, so the pod still slides off over the cord.

    Requirements 49 (encoder in a matching pod) and 66 (bends)."""
    pod = drive["encoder_cover"]
    w = D.COVER_WALL
    x0, x1, y0, y1, z0, z1 = D.encoder_cover_box()
    cn = D.pod_corner()
    back, up = D.POD_CORNER
    assert (cn["y"], cn["z"]) == pytest.approx((y1 + back, z1 + up)) and (back, up) == (11.5, 13.75)
    assert _clocks() == (51.0, 56.0, 61.0)
    assert cn["x0"] == pytest.approx(P.HEAD_HALF_X + P.REVEAL) == D.POD_CORNER_X0
    rr = P.ENC_LEAD_D_MAX / 2 + D.GLAND_AIR
    spare_y, spare_z = [], []
    for g in GLANDS:
        for clock in _clocks():
            pts = [p for p in D.rounded(D.cord_corners(clock, g), P.ENC_LEAD_BEND, 1.0) if p[0] >= cn["x0"]]
            spare_y.append(cn["y"] - w - rr - max(p[1] for p in pts))
            spare_z.append(cn["z"] - w - rr - max(p[2] for p in pts))
            corners = D.cord_corners(clock, g)
            assert corners[2] == pytest.approx(D.cord_lane())                              # one lane for every gland and clock
            # the gland is rigid: the path starts at its tip along its axis, and its first bend starts there too (the
            # first corner is its own bend's tangent length out)
            tip, a = D.gland_tip(clock, g), math.radians(clock)
            assert corners[0] == pytest.approx(tip) and math.dist(tip, (tip[0], P.PULLEY_Y, P.IDLER_Z)) == pytest.approx(P.ENC_D / 2 + g[0])
            assert tip[0] == pytest.approx(V.ENC_BODY_FACE + g[1])
            out = math.dist(corners[1], tip)
            assert corners[1] == pytest.approx((tip[0], tip[1] + out * math.cos(a), tip[2] + out * math.sin(a)))
            u, v = Vector(0, math.cos(a), math.sin(a)), (Vector(*corners[2]) - Vector(*corners[1])).normalized()
            assert out == pytest.approx(P.ENC_LEAD_BEND * math.tan(math.acos(u.dot(v)) / 2), abs=1e-6)
            path = D.rounded(corners, P.ENC_LEAD_BEND, 1.0)
            path = [p for p, q in zip(path, path[1:]) if math.dist(p, q) > 1e-6] + [path[-1]]
            assert min(_radius(p, q, r) for p, q, r in zip(path, path[1:], path[2:])) >= P.ENC_LEAD_BEND - 0.05, (g, clock)
    # the lane is in the corner of the pod at its lowest (pod_tops: the layout puts the roof within its search step
    # of the highest it can be), so with the roof at its highest the cord has the band's height more over it
    low, high = D.pod_tops()
    assert high == pytest.approx(z1) and high - low == D.TOP_BAND == 0.25
    assert 0.0 <= min(spare_y) <= 0.3 and 0.0 <= min(spare_z) - D.TOP_BAND <= 0.3, (spare_y, spare_z)
    lane = D.cord_lane()
    assert (lane[1], lane[2]) == pytest.approx((cn["y"] - w - rr, cn["z"] - D.TOP_BAND - w - rr))
    assert lane[0] == pytest.approx(D.gland_tip()[0] - D.LANE_RUN) and D.LANE_RUN == 46.0
    # the duct: a wall thick on its rear and top faces, open inside to the pod, from x0 to the pod's end
    xm = (cn["x0"] + x1) / 2
    assert _wall(pod, (xm, 0.0, cn["z"] - w - 3.0), "y", cn["y"], -1, w)
    assert _wall(pod, (xm, cn["y"] - w - 3.0, 0.0), "z", cn["z"], -1, w)
    assert not pod.is_inside(Vector(xm, y1 - w / 2, z1 - w - 1.0)) and not pod.is_inside(Vector(xm, y1 - w - 1.0, z1 - w / 2))
    assert not pod.is_inside(Vector(cn["x0"] - 0.2, cn["y"] - w / 2, cn["z"] - w - 3.0))    # nothing of it nearer the cap
    assert not pod.is_inside(Vector(cn["x0"] - 0.2, cn["y"] - w - 3.0, cn["z"] - w / 2))
    assert pod.is_inside(Vector(cn["x0"] + 0.5, cn["y"] - w / 2, cn["z"] - w - 3.0)) and pod.is_inside(Vector(cn["x0"] + 0.5, cn["y"] - w - 3.0, cn["z"] - w / 2))
    assert pod.is_inside(Vector(x1 - w / 2, y1 + back / 2, z1 + up / 2))                    # closed at the pod's outer end
    # its flanks leave the rear face and the roof at 45 degrees
    assert pod.is_inside(Vector(xm, y1 + 1.0, cn["zf"] + 1.0 + 0.3)) and not pod.is_inside(Vector(xm, y1 + 1.0, cn["zf"] + 1.0 - 0.3))
    assert pod.is_inside(Vector(xm, cn["ya"] + 1.0 + 0.3, z1 + 1.0)) and not pod.is_inside(Vector(xm, cn["ya"] + 1.0 - 0.3, z1 + 1.0))
    assert cn["zf"] > P.IDLER_Z + P.ENC_BODY_D_MAX / 2 and cn["ya"] > P.PULLEY_Y           # a corner, not a second roof
    # between the open end and the rim: the same section cut through the roof and the rear wall
    xr = (x0 + cn["x0"]) / 2
    assert not pod.is_inside(Vector(xr, y1 - w - 2.0, z1 - w / 2)) and not pod.is_inside(Vector(xr, y1 - w / 2, z1 - w - 2.0))
    assert pod.is_inside(Vector(xr, cn["ya"] - w - 2.0, z1 - w / 2))                         # the roof in front of it is whole
    # that cut would leave the roof's edge a 45-degree feather in the print (the pod prints -X up): it ends square
    _, reach = D._corner_flanks()
    edge = y1 - w - reach
    for zz in (z1 - 0.3, z1 - w + 0.3):
        assert pod.is_inside(Vector(xr, edge - 0.2, zz)) and not pod.is_inside(Vector(xr, edge + 0.2, zz)), zz
    # and so does the lower flank's end where the rear notch runs up through it: square to the flank
    xn, zn0, zn1 = D.rear_notch()
    assert D.NOTCH_BACK == D.POD_LIP[1]                                                     # as far back as the lip hides
    back = y1 + D.NOTCH_BACK
    za = cn["zf"] - w + back - (y1 - w)
    q = w / math.sqrt(2)
    xq = (x0 + xn) / 2
    assert zn0 < za and za + 2 * q < zn1
    assert not pod.is_inside(Vector(xq, back + q / 3, za + q))                              # the feather's place: cut away
    assert not pod.is_inside(Vector(xq, back + 0.1, za + 2 * q - 0.3)) and not pod.is_inside(Vector(xq, back + 0.1, za + 0.3))
    assert pod.is_inside(Vector(xq, back + q / 2 + 0.3, za + 1.5 * q + 0.3))                # the flank goes on behind the cut
    # under the cap: nothing of the pod above a reveal under the cap's foot, inside the cap's plan
    assert (pod & box(x0 - 1, P.HEAD_HALF_X + P.REVEAL - 0.01, y0 - 1, cn["y"] + 1, z1 + 0.01, cn["z"] + 1)).volume < 1e-6
    # the vents sit under its foot
    assert cn["zf"] - D.POD_VENT_DROP - D.POD_VENT_H > P.IDLER_Z


def test_the_cord_as_the_harness_lays_it_keeps_its_air_off_the_pod_at_any_height_the_layout_gives_it(L, monkeypatch):
    """The pod is built to the layout: its roof a reveal under the head cap's foot, which
    assembly.layout() finds by bisection within its search step (TOP_BAND) under the highest it
    can be. With the pod at either end of that band, and at the layout's own height, the largest
    cord as harness.py lays it (run W2) from every encoder the prints take keeps GLAND_AIR off
    the pod all the way, out through the rear notch too. The corner's lane and flanks are sized
    over the band; the notch is cut NOTCH_BACK deep, and cut only as deep as one and a half
    reveals it would not leave the cord its air.

    Requirements 49 (encoder in a matching pod) and 63 (the harness is part of the model)."""
    import inspect
    import harness as HR
    assert inspect.signature(A.layout).parameters["step"].default == D.TOP_BAND
    low, high = D.pod_tops()
    assert low <= L.column_h - P.REVEAL <= high
    cords = {enc: HR.chains(L, True, enc)["W2"][0][0].solid() for enc in HR.ENCODERS}
    assert len(cords) == 10
    for top in (low, high, L.column_h - P.REVEAL):
        pod = D.encoder_cover(top)
        for enc, cord in cords.items():
            assert cord.distance_to(pod) >= D.GLAND_AIR - 1e-3, (top, enc)
    monkeypatch.setattr(D, "NOTCH_BACK", 1.5 * P.REVEAL)
    monkeypatch.setattr(D, "POD_LIP", (D.POD_LIP[0], 1.5 * P.REVEAL, *D.POD_LIP[2:]))
    pod = D.encoder_cover(high)
    assert min(cord.distance_to(pod) for cord in cords.values()) < D.GLAND_AIR - 0.04


def _gland_fit(drive, gland: tuple[float, float], clock: float) -> dict:
    """What a bought encoder with `gland` (its tip above the body's side, its axis from the body's
    face) left at `clock` has to spare in the printed parts: the largest hex's air to the nearest
    of them, the largest bare cord's air to the nearest of pod, plate and ring (the pod as far
    as its rear notch, which is cut round the cord), and how far the cord passes from a rung."""
    from build123d import Polyline
    printed = [drive[n] for n in ("encoder_cover", "encoder_plate", "encoder_ring", "idler_bracket")]
    hexagon = V.gland_largest(clock, gland)
    pts = D.rounded(D.cord_corners(clock, gland), P.ENC_LEAD_BEND, 1.0)
    pts = [p for p, q in zip(pts, pts[1:]) if math.dist(p, q) > 1e-4] + [pts[-1]]
    xn = D.rear_notch()[0]
    in_pod, whole = Polyline(*[p for p in pts if p[0] >= xn]), Polyline(*pts)
    (cx, _, _), rx = D.cord_rung(clock, gland)
    return {"gland": min(p.distance_to(hexagon) for p in printed),
            "cord": min(printed[0].distance_to(in_pod), printed[1].distance_to(whole), printed[2].distance_to(whole)) - P.ENC_LEAD_D_MAX / 2,
            "rung": abs(cx - rx)}


def test_the_printed_pod_plate_and_ring_take_every_gland_the_sources_ship(drive, monkeypatch):
    """Nobody has the encoder to measure. The pod, the plate, the ring and the bracket as drawn
    take a gland whose tip stands 3 to 15.5 above the body's side and whose axis is 18 to 31.5
    from the body's face (5 to 17 from the rear end of a body 35 to 36.5 long), with a hex up to
    13 across flats, at any clock the builder may leave it: at each of the four ends and at the
    gland drawn, the largest hex and the largest bare cord on its R28 turn keep GLAND_AIR off
    every printed part, with the pod at either end of the height the layout may give it, and
    the cord passes within reach of a rung of the finger. The range stops where the parts do: a
    gland a millimetre longer puts the cord into the corner's air (the pod at its lowest), a
    millimetre further from the body's face puts the hex in the pod's end wall, and a millimetre
    nearer the face leaves the cord no length for its two bends. A shorter gland only has more
    room.

    Requirements 35 (bought parts) and 49 (encoder in a matching pod)."""
    assert V.GLAND_OUT_RANGE == (3.0, 15.5) and V.GLAND_ALONG_RANGE == (18.0, 31.5) and len(V.GLAND_ENDS) == 4
    assert set(V.GLAND_ENDS) == {(o, a) for o in V.GLAND_OUT_RANGE for a in V.GLAND_ALONG_RANGE}
    lane = D.cord_lane()
    monkeypatch.setattr(D, "cord_lane", lambda: lane)                                     # the printed corner's lane stays put
    low = drive | {"encoder_cover": D.encoder_cover(D.pod_tops()[0])}                    # the pod as low as the layout puts it
    for parts in (drive, low):
        for g in GLANDS:
            for clock in _clocks():
                fit = _gland_fit(parts, g, clock)
                assert fit["gland"] >= D.GLAND_AIR - 1e-3 and fit["cord"] >= D.GLAND_AIR - 1e-3, (g, clock, fit)
                assert fit["rung"] <= D.FINGER_PITCH / 2 + 0.5, (g, clock, fit)
    (lo, hi), (near, far) = V.GLAND_OUT_RANGE, V.GLAND_ALONG_RANGE
    assert _gland_fit(low, (hi + 1.0, far), _clocks()[-1])["cord"] < D.GLAND_AIR - 0.3      # longer: into the corner's air
    assert _gland_fit(drive, (hi, far + 1.0), _clocks()[0])["gland"] < 0.1                  # further out: in the end wall
    with pytest.raises((AssertionError, ValueError)):                                      # nearer the plate: no room to bend
        _gland_fit(drive, (hi, near - 1.0), _clocks()[0])
    for clock in _clocks():                                                                # shorter: more room, not less
        short = _gland_fit(drive, (lo - 2.0, far), clock)
        assert short["gland"] >= D.GLAND_AIR - 1e-3 and short["cord"] >= D.GLAND_AIR, (clock, short)
    # the largest body sold touches nothing printed but the plate it is screwed to, and keeps BODY_AIR off the pod
    # (its floor is open under it: floor_slot); a body a millimetre fatter would not
    body = V.body_largest()
    assert drive["encoder_cover"].distance_to(body) >= D.BODY_AIR - 1e-6 and drive["idler_bracket"].distance_to(body) >= 1.0
    for d in (P.ENC_BODY_D_MIN, P.ENC_D):
        assert drive["encoder_cover"].distance_to(cyl_x(V.ENC_BODY_FACE, V.ENC_BODY_FACE + P.ENC_BODY_L_MAX, P.PULLEY_Y,
                                                         P.IDLER_Z, d)) >= D.BODY_AIR - 1e-6, d
    fatter = cyl_x(V.ENC_BODY_FACE, V.ENC_BODY_FACE + P.ENC_BODY_L_MAX, P.PULLEY_Y, P.IDLER_Z, P.ENC_BODY_D_MAX + 1.0)
    assert drive["encoder_cover"].distance_to(fatter) < D.BODY_AIR - 0.3
    assert drive["encoder_plate"].distance_to(body) < 1e-6 and (drive["encoder_plate"] & body).volume < 1e-6


def test_the_pods_front_wall_ends_in_a_flat_foot_beside_the_apron(drive):
    """At the rim the pod's floor is cut away in front of the bracket's apron, from the front
    wall's inner face. That face meets the round of the pod's bottom front edge a third of a
    millimetre up, which left the wall's foot a knife edge along the round (the pod prints rim
    up: a 57-degree tip in every layer there). The foot ends in a flat RIM_FOOT_FLAT wide.

    Requirements 17 (no supports) and 49 (encoder in a matching pod)."""
    pod = drive["encoder_cover"]
    x0, _, y0, _, zb, _ = D.encoder_cover_box()
    w, f = D.COVER_WALL, D.RIM_FOOT_FLAT
    assert f == 1.4 and w - f >= 0.8
    zf = zb + P.R_M - math.sqrt(P.R_M ** 2 - (P.R_M - (w - f)) ** 2)                        # where the round is w - f in
    x = x0 + 2.0                                                                           # past the rim's chamfer
    for y in (y0 + w - f + 0.2, y0 + w - 0.2):
        assert pod.is_inside(Vector(x, y, zf + 0.15)) and not pod.is_inside(Vector(x, y, zf - 0.15)), y
    assert not pod.is_inside(Vector(x, y0 + w + 0.2, zf + 0.15))                            # the apron's way, in front of it
    xa = P.HALF + w + P.REVEAL                                                             # ...and only as far as that cut goes
    assert pod.is_inside(Vector(xa + 0.5, y0 + w - 0.2, zf - 0.15))


def test_the_pods_screw_lug_never_sweeps_the_cord_or_the_gland_at_any_clock(drive):
    """As the pod slides on or off along X, its screw lug on the rear arm
    sweeps a tunnel from its seat out past the pod's end. Whichever gland the sources ship and
    at every clock it may be left at, neither its largest hex nor the largest cord with air
    reaches into that tunnel.

    Requirements 49 (encoder in a matching pod) and 63 (the harness is part of the model)."""
    pod = drive["encoder_cover"]
    (f,) = pod.fasteners
    _, x1, _, y1, _, _ = D.encoder_cover_box()
    lx, lz = D.POD_LUG
    yl = D.ARM_Y[1][1] + P.FIT
    lug = pod & box(f.head[0] - lx, V.ENC_BOSS_FACE + P.REVEAL + 1.0 + (y1 - D.COVER_WALL - yl), yl, y1 - D.COVER_WALL,
                    P.IDLER_Z - lz, P.IDLER_Z + lz)
    lb = lug.bounding_box()
    assert lug.volume > 50.0
    tunnel = box(lb.min.X, x1 + 1.0, lb.min.Y, lb.max.Y, lb.min.Z, lb.max.Z)
    for g in GLANDS:
        for clock in _clocks():
            assert A.clashes({"tunnel": tunnel}, {"gland": V.gland_largest(clock, g)}
                             | _cord(P.ENC_LEAD_D_MAX + 2 * D.CORD_AIR, clock, gland=g)) == [], (g, clock)


def test_a_lip_on_the_pods_rear_face_hides_the_cord_where_it_crosses_to_the_cable_cover(drive):
    """Requirement 24. Behind the notch the encoder's cord crosses the 1 mm reveal between the
    pod and the head's cable cover. A lip along the notch's outer edge stands as far off the
    pod's rear face as the notch is cut (over one and a half reveals), over the notch's whole height, 2 mm more above it (up to
    the pod's top) and 6 mm more below (down to its bottom round): from the +X side it stands in front of that crossing. Its outer flank leans back to the
    face at 45 degrees, which is how it prints on a pod that stands on its closed end."""
    pod = drive["encoder_cover"]
    x0, x1, y0, y1, z0, z1 = D.pod_lip()
    t, proud, below, above = D.POD_LIP
    edge, zn0, zn1 = D.rear_notch()                                                        # the notch's outer edge
    assert (x0, y0) == pytest.approx((edge, D.COVER_REAR_Y)) and x1 - x0 == pytest.approx(t) and t >= 1.5
    assert y1 - y0 == pytest.approx(proud) == pytest.approx(D.NOTCH_BACK) and proud >= 1.5 * P.REVEAL
    zb, zt = D.encoder_cover_box()[4:]
    foot = D.pod_corner()["zf"] + proud                                                   # up into the corner duct's lower flank: from
    assert zb < foot < zt                                                                  # there up the cord is inside the duct
    assert (z0, z1) == pytest.approx((max(zn0 - below, zb + P.R_M), min(zn1 + above, foot))) and below >= above >= 2.0
    e = 0.05
    rib = box(x0 + e, x1 - e, y0 - e, y1 - e, z0 + e, z1 - e)
    assert (rib & pod).volume == pytest.approx(rib.volume, rel=1e-6)
    ex0, ex1, ey0, ey1, _, _ = D.encoder_cover_box()
    assert (pod & box(ex0 - 1, ex1 + 1, ey0 - 1, ey1 + 10, zb - 1, foot - proud - 0.01)).bounding_box().max.Y == pytest.approx(y1)
    zm = (z0 + z1) / 2
    assert pod.is_inside(Vector(x1 + 0.3 * proud, y0 + 0.3 * proud, zm)) and not pod.is_inside(Vector(x1 + 0.8 * proud, y0 + 0.8 * proud, zm))
    assert not pod.is_inside(Vector(x1 + proud + 0.3, y0 + 0.1, zm)) and not pod.is_inside(Vector(x0 - 0.3, y0 + 0.3, zm))
    # the crossing: the reveal's depth behind the pod's rear face, over the notch
    crossing = box(P.HALF + 0.2, edge - 0.2, D.COVER_REAR_Y + e, D.COVER_REAR_Y + P.REVEAL - e, zn0, zn1)
    seen = [ex1 - D.COVER_WALL / 2, (x0 + x1) / 2]                                         # (above the lip: the duct's end wall)
    assert _unhidden(crossing, "x", +1, seen, [pod]) <= 0.05
    bare = pod - box(x0 - 0.1, x1 + proud + 0.5, y0 + 0.01, y1 + 0.5, z0 - 0.5, z1 + 0.5)
    assert _unhidden(crossing, "x", +1, seen, [bare]) >= 0.8 * P.REVEAL * (z1 - zn0)       # without it the reveal shows


def test_the_motor_leads_are_tied_to_an_arm_under_a_plate_screw_not_to_a_cover(drive):
    """Requirements 64 and 65. No frame part is within 40 mm of the motor's lead exit, and the
    turret and the lid are covers. So an arm is clamped under the rear lower motor-plate
    screw's head and reaches back beside the motor to a tie window by its rear end. It moves
    with the motor when the belt is tensioned."""
    arm, mp, mc, mb = (drive[k] for k in ("motor_lead_arm", "motor_plate", "motor_cover", "motor_bracket"))
    ys, zs = D.arm_screw()
    assert (ys, zs) == pytest.approx((D.EAR_Y[1], P.MOTOR_Z - D.EAR_DZ))
    (f,) = [f for f in mp.fasteners if f.size == "M4" and f.head[1:] == pytest.approx((ys, zs))]
    plain = [g for g in mp.fasteners if g.size == "M4" and g is not f]
    assert f.head[0] == pytest.approx(D.PLATE_X1 + D.ARM_SEAT) and all(g.head[0] == pytest.approx(D.PLATE_X1) for g in plain)
    assert f.length == 16.0 and f.length - f.nut_at - P.NUT_H["M4"] >= 0.5               # still right through its nut
    ring = (P.CLR["M4"] + P.HEAD_D["M4"]) / 4
    assert arm.is_inside(Vector(f.head[0] - 0.3, ys - ring, zs)) and arm.is_inside(Vector(f.head[0] - 0.3, ys, zs - ring))
    assert not arm.is_inside(Vector(f.head[0] + 0.3, ys - ring, zs))                       # the head's recess
    assert (HW.screw(f) & arm).volume < 0.05 and A.clashes({"arm": arm}, {"plate": mp, "motor": V.motor_envelope()}) == []
    assert arm.distance_to(V.motor_envelope()) == pytest.approx(P.FIT, abs=0.02)           # its edge along the motor: it cannot turn
    assert arm.bounding_box().min.X == pytest.approx(D.PLATE_X1)                           # flat on the plate
    # the tie window, a web under it for the leads to lie on
    free, _, gap, _ = P.TIE_BRIDGE
    (x, y, z), along, kind = D.harness_anchors()["MOTOR-ARM"]
    ya, zlo, ztop, _, xt = D._arm_span()
    assert kind == "tie saddle" and along == (1, 0, 0) and z == pytest.approx(zlo + D.TIE_WEB / 2)
    e = 0.05
    window = box(x - free / 2 + e, x + free / 2 - e, ya, ya + D.ARM_BEAM[0], zlo + D.TIE_WEB + e, zlo + D.TIE_WEB + gap - e)
    web = box(x - free / 2, x + free / 2, ya + P.C_FOOT + e, ya + D.ARM_BEAM[0] - e, zlo + e, zlo + D.TIE_WEB - e)
    assert (window & arm).volume < 1e-6 and (web & arm).volume == pytest.approx(web.volume, rel=1e-6)
    assert ztop - (zlo + D.TIE_WEB + gap) >= 2.0 and xt - (x + free / 2) >= 2.0           # beam left over and beyond the window
    # within 30 mm of where the leads leave the motor: the socket on its underside, wherever it stands in the body's
    # rear half (its place along the body is on no drawing)
    for back in (0.0, P.NEMA_SOCKET[2] / 2, P.NEMA_L / 2 + P.NEMA_SOCKET[2] / 2):
        lead_exit = (V.MOTOR_FACE_X + P.NEMA_L - back, P.PULLEY_Y, P.MOTOR_Z - P.NEMA_W / 2)
        assert math.dist(lead_exit, (x, y, z)) <= 40.0 - 10.0, back
    # under the turret, clear of it and of the bracket over the tension travel, with room for the bundle and the tie
    for dz in (-D.TENSION, 0.0, D.TENSION):
        up = Pos(0, 0, dz) * arm
        assert A.clashes({"arm": up}, {"motor_cover": mc, "motor_bracket": mb}) == [], dz
        assert up.distance_to(mc) >= P.FIT - 0.02                                          # its pad ends in the cheek's plane
    room = box(x - free / 2, x + free / 2, ya, ya + D.ARM_BEAM[0], zlo - 12.0, zlo - 0.1)
    assert A.clashes({"room": room}, {k: v for k, v in drive.items() if k != "motor"}) == []
    assert (room & V.motor_envelope()).volume < 1e-6
    assert D.KIND["motor_lead_arm"] == "printed" and D.PRINT_UP["motor_lead_arm"] == (0, 1, 0)


def test_harness_anchors_gives_every_drive_tie_its_position_direction_and_kind():
    """Requirements 64 (strain relief at every end) and 65 (held along the way)."""
    h = D.harness_anchors()
    assert sorted(h) == ["ENC-EXIT", "ENC-FINGER", "MOTOR-ARM"] and h == D.harness_anchors(None)
    assert {k: v[2] for k, v in h.items()} == {"ENC-EXIT": "hand-over", "ENC-FINGER": "tie saddle", "MOTOR-ARM": "tie saddle"}
    assert {k: v[1] for k, v in h.items()} == {"ENC-EXIT": (1, 0, 0), "ENC-FINGER": (0, 0, 1), "MOTOR-ARM": (1, 0, 0)}
    assert all(len(v[0]) == 3 for v in h.values())
    assert h["ENC-EXIT"][0] == pytest.approx(D.encoder_hand_over()[0])
    # none is on a cover (requirement 65): each lies in a bracket, a plate or the arm
    drive = D.assembly_parts()
    hosts = {"ENC-FINGER": "encoder_plate", "MOTOR-ARM": "motor_lead_arm"}
    for name, host in hosts.items():
        assert drive[host].is_inside(Vector(*h[name][0])), name
        assert not any(drive[c].is_inside(Vector(*h[name][0])) for c in COVERS)


def _unhidden(target, axis: str, viewer: int, planes, occluders, e: float = 0.2) -> float:
    """mm2 of `target`'s outline (its bounding box seen along `axis` from the `viewer` side,
    +1 or -1) that no occluder covers at any of the depths `planes`, each of which lies between
    the viewer and the target. A slab the size of the outline is carried from depth to depth
    and whatever the occluders cover there is cut out of it. Material between the planes is
    not counted, so this can only under-state what is hidden."""
    i = "xyz".index(axis)
    bb = target.bounding_box()
    lo, hi = list(tuple(bb.min)), list(tuple(bb.max))
    near = hi[i] if viewer > 0 else lo[i]
    left, at = None, None
    for p in planes:
        assert (p - near) * viewer > 0, (p, near)
        if left is None:
            a, b = list(lo), list(hi)
            a[i], b[i] = p - e / 2, p + e / 2
            left = box(a[0], b[0], a[1], b[1], a[2], b[2])
        else:
            shift = [0.0, 0.0, 0.0]
            shift[i] = p - at
            left = Pos(*shift) * left
        at = p
        for o in occluders:
            if not left.solids():
                return 0.0
            left = left - o
    return left.volume / e if left.solids() else 0.0


def test_the_unhidden_check_sees_through_a_hole_and_past_an_edge():
    """Requirements 24 (cables) and 50 (no raw ends)."""
    target = box(0, 10, 20, 30, 0, 10)
    wall = box(-1, 11, 0, 2, -1, 11)
    assert _unhidden(target, "y", -1, [1.0], [wall]) == pytest.approx(0.0, abs=1e-6)
    holed = wall - cyl_y(-1, 3, 5.0, 5.0, 2.0)                                              # a 2 mm hole through it
    assert _unhidden(target, "y", -1, [1.0], [holed]) == pytest.approx(math.pi, rel=0.02)
    short = box(-1, 6, 0, 2, -1, 11)
    assert _unhidden(target, "y", -1, [1.0], [short]) == pytest.approx(40.0, abs=1e-3)
    assert _unhidden(target, "y", -1, [1.0, 5.0], [short, box(5, 11, 4, 6, -1, 11)]) == pytest.approx(0.0, abs=1e-6)


def test_no_motor_or_encoder_metal_or_lead_shows_from_the_front_or_the_sides(drive, column):
    """Requirements 24, 48-50. From the front (-Y) and from either side (+-X), every straight
    line to the motor, to where its leads hang, to the encoder, the coupler or the encoder's
    cord (the largest sold), meets a printed part or the column first."""
    w = D.COVER_WALL
    hw = [HW.screw(f) for f in _fasteners(drive)]
    skin, hub = -P.HALF + 0.8, -(P.EXT_HUB_D / 2 - 1.3)             # planes through the column's -X skin and its hub
    chamber = P.HALF - P.EXT_WALL - P.CORNER_CAVITY - P.EXT_WALL / 2   # ...and the wall of its two +X corner chambers
    # motor end
    mx0, mx1, my0, my1, _, _ = D.motor_cover_box()
    mc, mb = drive["motor_cover"], drive["motor_bracket"]
    for target in (V.motor_envelope(), D.motor_lead_zone()):
        assert _unhidden(target, "y", -1, [my0 + w / 2], [mc]) <= 0.5
        assert _unhidden(target, "x", +1, [mx1 - w / 2], [mc]) <= 0.5
        assert _unhidden(target, "x", -1, [P.HALF + w / 2, skin, hub], [mb, column] + hw) <= 0.5
    # encoder end
    _, ex1, ey0, _, _, _ = D.encoder_cover_box()
    pod, ib, ep = drive["encoder_cover"], drive["idler_bracket"], drive["encoder_plate"]
    body = cyl_x(V.ENC_BODY_FACE, V.ENC_BODY_FACE + P.ENC_L, P.PULLEY_Y, P.IDLER_Z, P.ENC_D)
    nose = cyl_x(V.ENC_SHAFT_TIP, V.ENC_BODY_FACE, P.PULLEY_Y, P.IDLER_Z, P.ENC_BOSS_D)       # its boss and shaft
    cn = D.pod_corner()
    flank = [cn["ya"] + 0.5 * k for k in range(int(2 * (D.POD_CORNER[1] + w)) + 1)]     # planes through the corner duct's front flank
    for target in (body, nose, drive["coupler"], D.encoder_lead_zone(), *_cord(P.ENC_LEAD_D_MAX, n=12).values()):
        front = [ey0 + w / 2, D.ARM_Y[0][0] + 2.0] + [y for y in flank if y < target.bounding_box().min.Y - 0.05]
        assert _unhidden(target, "y", -1, front, [pod, ib]) <= 0.5
        lx0, lx1 = D.pod_lip()[:2]                                                         # (the lip, for what crosses to the cover)
        assert _unhidden(target, "x", +1, [ex1 - w / 2] + [x for x in ((lx0 + lx1) / 2,) if x > target.bounding_box().max.X + 0.05],
                         [pod]) <= 0.5
        planes = [p for p in (P.HALF + 1.5,) if p < target.bounding_box().min.X - 0.1] + [skin, hub, chamber]
        tb = target.bounding_box()                                                         # behind the column's back face the head's
        if tb.min.Y < P.HALF:                                                               # cable cover and cap stand in the way
            beside = box(tb.min.X, tb.max.X, tb.min.Y, min(tb.max.Y, P.HALF), tb.min.Z, tb.max.Z)   # (test_top, test_fit)
            assert _unhidden(beside, "x", -1, planes, [ib, ep, column] + hw) <= 0.5


# --- the covers on the whole machine (these need the layout) -------------------------------
def test_the_covers_clear_the_rest_of_the_machine_and_the_carriage_at_both_hard_stops(L, statics, drive):
    """Requirement 25 (clearances)."""
    covers = {k: statics[k] for k in COVERS} | D.fitted_parts(L)
    pod = covers["encoder_cover"]
    under_cap = pod & box(P.HALF, P.HEAD_HALF_X + P.REVEAL - 0.01, -100, 100, 0, L.column_h + 50)
    assert under_cap.bounding_box().max.Z == pytest.approx(L.column_h - P.REVEAL)             # a reveal under the head cap
    assert pod.bounding_box().max.Z == pytest.approx(L.column_h - P.REVEAL + D.POD_CORNER[1])   # its corner duct, beside the cap
    assert pod.distance_to(statics["head_cap"]) >= P.REVEAL - 1e-6
    # from above, the strip of the idler bracket the pod's rim leaves open beside its corner duct lies under the cap
    cn = D.pod_corner(L.column_h - P.REVEAL)
    x0, _, _, _, z0, z1 = D.encoder_cover_box(L.column_h - P.REVEAL)
    strip = box(x0, cn["x0"], cn["ya"] - 1.0, D.ARM_Y[1][1], z0 + P.R_M, D.pod_apron_top())
    assert _unhidden(strip, "z", +1, [L.column_h + P.EXT + P.HEAD_CAP_H - 1.0, cn["z"] - D.COVER_WALL / 2, z1 - D.COVER_WALL / 2],
                     [statics["head_cap"], pod]) <= P.REVEAL * (D.ARM_Y[1][1] - cn["ya"] + 1.0) + 0.05
    assert D.cap_foot_at_most() - 0.25 <= L.column_h <= D.cap_foot_at_most()                      # ...within the layout's search step
    others = {k: v for k, v in statics.items() if k not in COVERS}
    assert A.clashes(covers, others) == []
    for cz in (L.hard_lo, L.hard_hi):
        assert A.clashes(covers, A.moving_parts(cz) | {"belt": V.belt(cz)}) == []
    # the turret stands a reveal above the deck and touches no lid or tray
    mc = covers["motor_cover"]
    assert mc.bounding_box().min.Z >= P.DECK_Z + P.REVEAL - 1e-6
    for k, v in statics.items():
        if k.startswith(("lid_", "tray_")):
            assert mc.distance_to(v) >= P.REVEAL - 1e-6, k
    # the leads' ways are free: under the motor down to the turret's foot, and behind the rear arm to the cable cover
    leads = {"motor_lead": D.motor_lead_zone(), "encoder_lead": D.encoder_lead_zone()}
    assert A.clashes(leads, {k: v for k, v in statics.items() if k != "motor"}) == []
    # each cover still slides off toward +X on the built machine: the pod past the head's cap and cable cover (its lip
    # leaves the cover's reveal backward), the turret over the deck
    rest = {k: v for k, v in others.items() if k not in drive}
    for name, cover in covers.items():
        for dx in (0.5, 2.0, 6.0, 15.0, 40.0, cover.bounding_box().size.X + 5.0):
            assert A.clashes({name: Pos(dx, 0, 0) * cover}, rest) == [], (name, dx)


def test_each_covers_screw_is_reached_from_the_rear_with_a_straight_key_on_the_built_machine(L, statics, drive):
    """Requirement 20 (reach, in the order it is built)."""
    everything = statics | A.moving_parts(L.soft_lo)
    for name in COVERS:
        (f,) = statics[name].fasteners
        assert not f.bench and T._blockers(f, everything) == [], name
