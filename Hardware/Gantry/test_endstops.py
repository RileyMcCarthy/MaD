"""Endstops: four Omron SS-01GL2 switches, each on its own bracket in the column's -X slot, and how
the carriage's fin works them (requirements 61 and 69).

Pressed is DISPLACEMENT-based: a switch operates once the fin has pushed its roller at
least SW_PT (free position -> operating point, from Omron's SS datasheet) toward
its body. The displacement is measured from the geometry: the furthest the free roller can
be slid along -X and still meet the carriage.

    .venv/bin/pytest -q test_endstops.py
"""

import math
import random

import pytest
from build123d import Cylinder, Pos, Vector

import assembly as A
import hardware as HW
import params as P
import vitamins as V
import vitamins_console as VC
from geom import box
from parts import endstops as E
import test_fit as T
from test_drive import _unhidden

ENDS = ["lo", "hi"]
NAMES = [E.name(k) for k in E.ORDER]


@pytest.fixture(scope="module")
def world(L, statics):
    """The machine without the endstops and without the -X slot's cover strip: the strip is
    cut to suit wherever the brackets are set."""
    mine = E.assembly_parts(L)
    return {k: v for k, v in statics.items() if k not in mine and k != "slot_covers"}


@pytest.fixture(scope="module")
def fin_zone():
    """The carriage plate (fin and all) near the switches, at carriage centre 0."""
    car = A.moving_parts(0.0)["carriage_plate"]
    return car & box(P.FIN_X0 - 10.0, P.PLATE_X0 + 5.0, P.PLATE_Y0 - 5.0, P.FRONT + 5.0,
                     -P.FIN_HALF_Z - 5.0, P.FIN_HALF_Z + 5.0)


def _meets(fin_zone, cz: float, roller) -> bool:
    return (Pos(0, 0, cz) * fin_zone & roller).volume > 1e-4


def displacement(fin_zone, zr: float, cz: float) -> float:
    """How far the carriage at cz pushes the roller of a switch at zr from its free position."""
    roller = V.switch_roller(zr)
    if not _meets(fin_zone, cz, roller):
        return 0.0
    lo, hi = 0.0, P.LEVER_REACH + 1.0
    while hi - lo > 0.005:
        m = (lo + hi) / 2
        lo, hi = (m, hi) if _meets(fin_zone, cz, Pos(-m, 0, 0) * roller) else (lo, m)
    return lo


def pressed(fin_zone, zr: float, cz: float) -> bool:
    """The roller is pushed at least SW_PT: the switch has operated."""
    return _meets(fin_zone, cz, Pos(-P.SW_PT, 0, 0) * V.switch_roller(zr))


def trip(fin_zone, zr: float, out: float) -> float:
    """Carriage centre at which a switch at zr operates as the carriage comes toward it
    travelling in direction `out` (+1 up, -1 down)."""
    good = zr - out * (P.FIN_HALF_Z - P.FIN_RAMP)         # the roller on the flank: pressed
    bad = good - out * 25.0                               # well short of it: not pressed
    assert pressed(fin_zone, zr, good) and not pressed(fin_zone, zr, bad)
    while abs(good - bad) > 0.01:
        m = (good + bad) / 2
        good, bad = (m, bad) if pressed(fin_zone, zr, m) else (good, m)
    return good


def _fixed(k: str, zr: float) -> dict:
    """A bracket at zr with its screws and its switch's case."""
    b = E.endstop_bracket(k, zr)
    return {E.name(k): b, f"body_{k}": V.switch_body(zr, E.BODY_DIR[k]),
            **{f"hw_{k}_{n}": v for n, v in HW.parts_for(b.fasteners).items()}}


_BOXES: dict[int, tuple] = {}


def _blockers(f, everything) -> list[str]:
    """test_fit's straight-key check, run only against the parts whose boxes the key's box meets."""
    tool = A._bounds(T._tool(f))
    near = {}
    for k, v in everything.items():
        if id(v) not in _BOXES:
            _BOXES[id(v)] = (v, A._bounds(v))
        if not A._apart(tool, _BOXES[id(v)][1]):
            near[k] = v
    return T._blockers(f, near)


# --- the bought part, turned the right way ------------------------------------------------
def test_each_switch_swings_in_xz_so_its_roller_rolls_along_the_fin(L):
    """Requirement 61 (four switches, each adjustable on its own)."""
    for k, body in E.BODY_DIR.items():
        z = L.switch_z(k)
        rb = V.switch_roller(z).bounding_box()
        assert rb.size.Y == pytest.approx(P.ROLLER_W) and rb.size.X == pytest.approx(P.ROLLER_D)   # axle along Y
        assert P.PLATE_Y0 + 1.0 <= rb.min.Y and rb.max.Y <= P.FRONT - 1.0 - 1.0       # on the fin's face
        bb = V.switch_body(z, body).bounding_box()
        assert bb.size.Z == pytest.approx(P.SW_L, abs=0.05) and bb.size.Y == pytest.approx(P.SW_T)
        # the roller sits past the body centre, toward the end that faces the other switch
        assert abs((bb.min.Z + bb.max.Z) / 2 - z) == pytest.approx(P.SW_ROLLER_U - P.SW_L / 2, abs=0.05)


def test_the_flank_pushes_the_roller_past_the_operating_point_but_within_over_travel():
    """Requirement 61 (four switches, each adjustable on its own)."""
    assert P.SW_FULL <= P.SW_OP - P.SW_OP_TOL             # trips even at the low end of OP's tolerance
    assert P.SW_OP - P.SW_FULL <= P.SW_OT + 1e-9          # nominal: no further than the rated over-travel
    assert P.FIN_RAMP >= P.LEVER_REACH + 0.5              # the free roller meets the ramp, not the fin's end


def test_the_four_brackets_stand_where_the_layout_trips_one_switch_each(L):
    """Requirement 61: four brackets, one switch each, named for their switch, at the
    layout's trip heights, in slot order: lower ESD, lower soft, upper soft, upper ESD."""
    mine = E.assembly_parts(L)
    assert sorted(mine) == sorted(NAMES + [f"switch_{k}" for k in E.ORDER])
    assert set(E.print_parts(L)) == set(NAMES) == set(E.PRINT_UP)
    assert E.ORDER == ("esd_lo", "soft_lo", "soft_hi", "esd_hi")
    spans = [E.bracket_z(k, L.switch_z(k)) for k in E.ORDER]
    for k, (z0, z1) in zip(E.ORDER, spans):
        bb = mine[E.name(k)].bounding_box()
        assert bb.min.Z == pytest.approx(min(z0, bb.min.Z)) and bb.max.Z == pytest.approx(max(z1, bb.max.Z))
        assert z0 < L.switch_z(k) < z1 and z1 - z0 == pytest.approx(E.LENGTH)
        sw = mine[f"switch_{k}"].bounding_box()
        assert z0 - 0.5 <= sw.min.Z and sw.max.Z <= z1 + 0.5                   # its own switch, and only that
    assert all(a[1] < b[0] for a, b in zip(spans, spans[1:]))


# --- the trip sequence ----------------------------------------------------------------------
@pytest.mark.parametrize("end", ENDS)
def test_the_soft_switch_trips_first_then_the_esd_switch(fin_zone, L, end):
    """Requirement 61 (four switches, each adjustable on its own)."""
    soft, esd = getattr(L, f"soft_{end}"), getattr(L, f"esd_{end}")
    out = 1.0 if end == "hi" else -1.0
    zs, ze = L.switch_z(f"soft_{end}"), L.switch_z(f"esd_{end}")
    # at the declared soft limit the soft roller is fully pushed; the ESD roller is untouched
    assert displacement(fin_zone, zs, soft) == pytest.approx(P.LEVER_REACH, abs=0.02)
    assert displacement(fin_zone, ze, soft) == 0.0
    # 3 mm short of it the soft switch has not operated yet
    assert not pressed(fin_zone, zs, soft - 3.0 * out)
    # the real trips: soft first, ESD exactly SW_STACK further out, both no later than declared
    t_soft, t_esd = trip(fin_zone, zs, out), trip(fin_zone, ze, out)
    assert (t_esd - t_soft) * out == pytest.approx(P.SW_STACK, abs=0.03)
    assert 0.0 <= (soft - t_soft) * out <= 3.0
    assert displacement(fin_zone, ze, t_soft) == 0.0     # ESD untouched when the soft switch trips
    # at the declared ESD trip both are held on the flank
    assert pressed(fin_zone, zs, esd) and pressed(fin_zone, ze, esd)


@pytest.mark.parametrize("end", ENDS)
def test_the_carriage_overruns_to_the_hard_stop_touching_no_switch_body_lever_or_bracket(fin_zone, L, end):
    """From the soft limit to the hard stop the fin only ever touches the rollers: the bodies,
    the levers (drawn at the measured displacement), the brackets and their screws stay clear.

    Requirement 61 (four switches, each adjustable on its own)."""
    soft, hard = getattr(L, f"soft_{end}"), getattr(L, f"hard_{end}")
    keys = (f"soft_{end}", f"esd_{end}")
    fixed = {}
    for k in keys:
        fixed |= _fixed(k, L.switch_z(k))
    n = 8
    for i in range(n + 1):
        cz = soft + (hard - soft) * i / n
        mov = A.moving_parts(cz)
        assert A.clashes(mov, fixed) == [], cz
        for k in keys:
            d = displacement(fin_zone, L.switch_z(k), cz)
            assert d <= P.LEVER_REACH + 0.01
            lever = V.switch_lever(L.switch_z(k), E.BODY_DIR[k], d)
            assert A.clashes(mov, {k: lever}) == [], (cz, k, d)
    for k in keys:                                          # at the hard stop both ride the flank
        assert displacement(fin_zone, L.switch_z(k), hard) == pytest.approx(P.LEVER_REACH, abs=0.02)


@pytest.mark.parametrize("end", ENDS)
def test_the_brackets_keep_2_mm_from_the_carriage_all_the_way_to_the_hard_stop(L, end):
    """Requirements 25 (clearances) and 61 (four switches, each adjustable on its own)."""
    soft, hard = getattr(L, f"soft_{end}"), getattr(L, f"hard_{end}")
    mine = E.brackets(L)
    for i in range(5):
        cz = soft + (hard - soft) * i / 4
        for name, part in A.moving_parts(cz).items():
            for k in (f"soft_{end}", f"esd_{end}"):
                assert mine[E.name(k)].distance_to(part) >= 2.0 - 1e-6, (cz, name, k)


@pytest.mark.parametrize("frac", [0.0, 0.5, 1.0])
def test_the_carriage_runs_its_soft_travel_clear_of_the_brackets_and_switch_bodies(L, frac):
    """Requirements 25 (clearances) and 61 (four switches, each adjustable on its own)."""
    cz = L.soft_lo + frac * L.soft_travel
    fixed = E.brackets(L) | {k: V.switch_body(L.switch_z(k), b) for k, b in E.BODY_DIR.items()}
    assert A.clashes(A.moving_parts(cz), fixed) == []


def test_nothing_else_on_the_machine_touches_the_endstops(L, statics):
    """Requirements 25 (clearances) and 61 (four switches, each adjustable on its own)."""
    mine = E.assembly_parts(L)
    others = {k: v for k, v in statics.items() if k not in mine}
    assert A.clashes(mine, others) == []
    assert A.clashes(mine, mine) == []


# --- each bracket moves on its own (requirement 61) -------------------------------------------
@pytest.mark.parametrize("k", E.ORDER)
def test_each_bracket_slides_alone_over_the_free_slot_and_clashes_with_nothing(L, world, k):
    """Its range is the free slot (a reveal above the deck to a reveal under the top plate)
    less the room the brackets beyond it take closed up at that end: a reveal apart inside a
    pair, LEAD_ROOM between the lower pair and the upper pair, where a lead of each turns
    round. At five stations over it the bracket, its switch and its screws touch nothing on
    the machine, nor the other three brackets where they then stand (pushed only if they
    were in the way).

    Requirement 61 (four switches, each adjustable on its own)."""
    z0, z1 = E.free_slot(L)
    assert z0 == pytest.approx(P.DECK_Z + P.REVEAL) and z1 == pytest.approx(L.column_h - P.TOP_PLATE_REACH - P.REVEAL)
    assert not hasattr(E, "TOP_PLATE_REACH")                                             # one number, in params
    lo, hi = E.bracket_range(L, k)
    i = E.ORDER.index(k)
    assert GAPS == [P.REVEAL, E.LEAD_ROOM, P.REVEAL]
    half = E._entry()["reach"] - E.ENTRY_T + E.TURN_OUT                                  # a lead's way in past its bracket's end, and its turn
    assert 2 * (half + E.LEAD_AIR) <= E.LEAD_ROOM <= 2 * half + 2.0
    assert E.bracket_z(k, lo)[0] == pytest.approx(z0 + i * E.LENGTH + sum(GAPS[:i]))
    assert E.bracket_z(k, hi)[1] == pytest.approx(z1 - (3 - i) * E.LENGTH - sum(GAPS[i:]))
    assert hi - lo == pytest.approx(z1 - z0 - 4 * E.LENGTH - sum(GAPS)) and hi - lo >= P.TRAVEL_REQUIRED
    assert lo - 1e-6 <= L.switch_z(k) <= hi + 1e-6                                      # the layout's setting is inside it
    for n in range(5):
        zr = lo + (hi - lo) * n / 4
        at = E.pushed(L, k, zr)
        assert at[k] == zr
        assert {j: at[j] for j in E.ORDER if abs(at[j] - L.switch_z(j)) > 1e-9 and j != k} == \
            {j: at[j] for j in E.ORDER if j != k and _in_the_way(L, k, zr, j)}        # only those in the way moved
        mine = _fixed(k, zr) | {f"lever_{k}": V.switch_lever(zr, E.BODY_DIR[k]), f"roller_{k}": V.switch_roller(zr)}
        rest = {}
        for j in E.ORDER:
            if j != k:
                rest |= _fixed(j, at[j])
        assert A.clashes(mine, world) == [], (k, zr)
        assert A.clashes(mine, rest) == [], (k, zr)
        spans = [E.bracket_z(j, at[j]) for j in E.ORDER]
        assert all(b[0] - a[1] >= g - 1e-6 for a, b, g in zip(spans, spans[1:], GAPS))    # still in order, their gaps kept
        assert spans[0][0] >= z0 - 1e-6 and spans[-1][1] <= z1 + 1e-6


GAPS = [P.REVEAL, E.LEAD_ROOM, P.REVEAL]        # what neighbouring brackets keep between them, up the slot


def _in_the_way(L, k: str, zr: float, j: str) -> bool:
    """Bracket j, at the layout's height, lies in the path of k slid to zr (or of one k pushes)."""
    i, n = E.ORDER.index(k), E.ORDER.index(j)
    step = 1 if n > i else -1
    edge = E.bracket_z(k, zr)[1 if step > 0 else 0]
    for m in range(i + step, n + step, step):
        a, b = E.bracket_z(E.ORDER[m], L.switch_z(E.ORDER[m]))
        near = a if step > 0 else b
        gap = GAPS[min(m, m - step)]
        if (near - edge) * step >= gap - 1e-9:
            return False
        edge += step * (gap + E.LENGTH)
    return True


@pytest.mark.parametrize("k", E.ORDER)
def test_the_fin_pushes_the_roller_aside_and_slides_past_wherever_the_bracket_is_set(fin_zone, L, k):
    """Set anywhere inside the carriage's travel, the switch is passed whole: the fin's ramp
    lifts the roller, its flank holds it at LEVER_REACH (within the rated over-travel) and its
    other ramp lets it back, touching neither the case, the lever, the bracket nor a screw.

    Requirement 61 (four switches, each adjustable on its own)."""
    lo, hi = E.bracket_range(L, k)
    reach = P.FIN_HALF_Z + P.ROLLER_D
    zr = min(max((L.hard_lo + L.hard_hi) / 2 + 37.0, lo), hi)
    assert L.hard_lo + reach < zr < L.hard_hi - reach
    fixed = _fixed(k, zr)
    seen = []
    for n in range(13):
        cz = zr - reach + 2 * reach * n / 12
        mov = A.moving_parts(cz)
        assert A.clashes(mov, fixed) == [], cz
        d = displacement(fin_zone, zr, cz)
        assert d <= P.LEVER_REACH + 0.01
        assert A.clashes(mov, {"lever": V.switch_lever(zr, E.BODY_DIR[k], d)}) == [], (cz, d)
        seen.append(d)
    assert seen[0] == 0.0 and seen[-1] == 0.0 and max(seen) == pytest.approx(P.LEVER_REACH, abs=0.02)
    assert seen[6] == pytest.approx(P.LEVER_REACH, abs=0.02)                             # on the flank at mid-pass


@pytest.mark.parametrize("end", ENDS)
def test_the_pair_at_one_end_closes_up_to_sw_stack_and_no_closer(fin_zone, L, end):
    """The two brackets of an end meet on their stop pads with the rollers SW_STACK apart: the
    soft limit then trips 8 mm before the ESD switch. That is the layout's setting. The
    visible faces stay a reveal apart; half a millimetre closer and the pads overlap.

    Requirement 61 (four switches, each adjustable on its own)."""
    s, e = f"soft_{end}", f"esd_{end}"
    zs, ze = L.switch_z(s), L.switch_z(e)
    assert abs(ze - zs) == pytest.approx(P.SW_STACK) and P.SW_STACK == 8.0
    bs, be = E.endstop_bracket(s, zs), E.endstop_bracket(e, ze)
    assert (bs & be).volume < 1e-6 and bs.distance_to(be) < 1e-6                       # touching: the pads
    out = 1.0 if end == "hi" else -1.0
    closer = Pos(0, 0, -out * 0.5) * be
    assert (bs & closer).volume > 0.5
    y0, y1, depth = E.STOP_PAD
    pad = box(E.XF - depth, E.XF, y0, y1, min(zs, ze), max(zs, ze))
    assert (bs & closer & pad).volume == pytest.approx((bs & closer).volume, rel=1e-6)   # ...and only there
    assert y0 >= P.SLOT_OPEN / 2 + 2.0 and E.XF - depth >= E.XF - E.PLATE_T                # on the plate, clear of the mouth
    (a0, a1), (b0, b1) = sorted((E.bracket_z(s, zs), E.bracket_z(e, ze)))
    assert b0 - a1 == pytest.approx(P.REVEAL)                                            # the faces that show
    # a mirrored pair: each body lies away from the other's, so the rollers can come this close
    assert E.BODY_DIR[s] == -E.BODY_DIR[e]
    cs, ce = V.switch_body(zs, E.BODY_DIR[s]), V.switch_body(ze, E.BODY_DIR[e])
    assert cs.distance_to(ce) >= 0.5 and cs.distance_to(be) >= 0.5 and ce.distance_to(bs) >= 0.5
    assert V.switch_roller(zs).distance_to(V.switch_roller(ze)) == pytest.approx(P.SW_STACK - P.ROLLER_D, abs=1e-3)
    # the trip order holds: soft first, by SW_STACK
    assert (trip(fin_zone, ze, out) - trip(fin_zone, zs, out)) * out == pytest.approx(P.SW_STACK, abs=0.03)
    # pushed() never sets them closer
    assert abs(E.pushed(L, s, ze)[e] - ze) == pytest.approx(P.SW_STACK)


def test_no_bracket_can_pass_another_in_the_slot(L):
    """All four are solid on the same face of the same slot, with a key in the same mouth and a
    T-nut in the same cavity: slid to a neighbour's place a bracket overlaps it wholly, so the
    ESD switch stays outboard of its soft limit.

    Requirement 61 (four switches, each adjustable on its own)."""
    for a, b in zip(E.ORDER, E.ORDER[1:]):
        za = L.switch_z(a)
        pa = E.endstop_bracket(a, za)
        z0, z1 = E.bracket_z(a, za)
        for zr in (z0 + E.S_PIVOT, z0 + E.S_ROLLER, z1 - E.S_ROLLER, z1 - E.S_PIVOT):
            over = (pa & E.endstop_bracket(b, zr)).volume
            assert over > 500.0, (a, b, zr, over)
    f = [f for f in E.endstop_bracket("soft_lo", 300.0).fasteners if f.size == "M5"][0]
    g = [g for g in E.endstop_bracket("esd_lo", 300.0 + E.m5_s("soft_lo") + E.m5_s("esd_lo")).fasteners if g.size == "M5"][0]
    assert f.head[2] == pytest.approx(g.head[2]) and (HW.tnut(f) & HW.tnut(g)).volume > 50.0   # nor can their T-nuts


# --- the brackets ----------------------------------------------------------------------------
@pytest.mark.parametrize("name", NAMES)
def test_the_bracket_is_one_solid_that_prints_on_its_pivot_end_without_support(L, name):
    """Requirement 17 (no supports)."""
    p = E.print_parts(L)[name]
    assert len(p.solids()) == 1 and p.is_valid
    bed = A.on_bed(name, p)
    assert T._overhangs(bed) == []
    bb = bed.bounding_box()
    assert max(bb.size.X, bb.size.Y) <= T.BED[0] and bb.size.Z <= T.BED[2]
    k = name.removeprefix("endstop_")
    assert E.PRINT_UP[name] == (0, 0, -E.BODY_DIR[k])                                    # roller end (and its pad) up
    assert bb.size.Z == pytest.approx(E.LENGTH + P.REVEAL / 2)                           # the pad stands half a reveal proud


@pytest.mark.parametrize("name", NAMES)
def test_the_bracket_takes_one_m5_into_a_t_nut_and_a_key_in_the_slot_mouth(L, statics, name):
    """Requirement 61: loosen ONE screw, slide, tighten. The M5 stands M5_T from the bracket's
    end toward mid-travel, away from the lead's way in. The key in the mouth keeps the bracket
    square on its one screw; it is narrower than the narrowest mouth measured, ends above the
    T-nut, and leaves the mouth free at the bracket's end where the lead goes in."""
    k = name.removeprefix("endstop_")
    zr = L.switch_z(k)
    b, col = E.brackets(L)[name], statics["column"]
    m5 = [f for f in b.fasteners if f.size == "M5"]
    assert len(m5) == 1 and len(b.fasteners) == 3
    (f,) = m5
    assert f.dir == (1, 0, 0) and f.entry == pytest.approx((-P.HALF, 0.0, E.tnut_z(L)[k])) and f.nut_at is None
    assert f.length == HW.tnut_length(E.PLATE_T) == 16.0 and P.KEY["M5"] == 4.0
    assert 16.0 - (E.PLATE_T + P.SLOT_LIP + 0.3 + P.TNUT_ENGAGE["M5"]) >= 0.5              # in hand on the measured lip
    nut = HW.tnut(f)
    assert (nut & col).volume < 1e-3 and nut.bounding_box().within(col.bounding_box())
    assert (HW.screw(f) & b).volume < 0.05 and (HW.screw(f) & col).volume < 0.05
    z0, z1 = E.bracket_z(k, zr)
    port_end = z1 if E.toward(k) > 0 else z0                                             # the end toward mid-travel
    assert abs(f.head[2] - port_end) == pytest.approx(E.M5_T) and E.LENGTH / 2 < E.M5_T < E.LENGTH - P.HEAD_D["M5"] / 2 - 2.5
    assert min(f.head[2] - z0, z1 - f.head[2]) - P.HEAD_D["M5"] / 2 >= 2.5               # plate round the head
    # the key
    ka, kb = sorted(E._z(k, zr, s) for s in E.key_s(k))
    key = b & box(E.XF + 0.01, E.XF + E.KEY_D + 1.0, -10.0, 10.0, z0 - 1.0, z1 + 1.0)
    kbb = key.bounding_box()
    assert (kbb.min.Y, kbb.max.Y) == pytest.approx((-E.KEY_W / 2, E.KEY_W / 2)) and kbb.max.X == pytest.approx(E.XF + E.KEY_D)
    assert (kbb.min.Z, kbb.max.Z) == pytest.approx((ka + 1.0, kb - 1.0), abs=0.02) and kb - ka - 2.0 >= 13.5   # past its 45-degree ends
    assert 8.0 - E.KEY_W >= 0.39 and P.SLOT_LIP + 0.3 - E.KEY_D >= 1.0                  # fits an 8.0 mouth; stops above the T-nut
    assert (key & col).volume < 1e-3 and (key & nut).volume < 1e-6
    p0, p1 = E.port_z(k, zr)
    assert min(abs(ka - p1), abs(kb - p0), abs(ka - p0), abs(kb - p1)) >= 1.0 and not (ka < (p0 + p1) / 2 < kb)
    assert b.bounding_box().max.X == pytest.approx(E.XF + E.KEY_D)                       # nothing else enters the slot


@pytest.mark.parametrize("name", NAMES)
def test_the_plate_bears_on_the_columns_flat_either_side_of_the_slot(L, statics, name):
    """The -X face is flat within P.FLAT_HALF (15.5) of its centre line; past that the R4.5 corner
    falls away. The plate lies on the flat both sides of the slot mouth: the whole flat on the
    rear side, and as far as the fin's path allows on the front side.

    Requirement 61 (four switches, each adjustable on its own)."""
    k = name.removeprefix("endstop_")
    b, col = E.brackets(L)[name], statics["column"]
    z0, z1 = E.bracket_z(k, L.switch_z(k))
    p0, p1 = E.port_z(k, L.switch_z(k))
    za, zb = (p1 + 1.0, z1 - 1.0) if p0 <= z0 + 1e-6 else (z0 + 1.0, p0 - 1.0)        # clear of the port
    width = {}
    for s in (-1, 1):
        y0, y1 = sorted((s * P.SLOT_OPEN / 2, s * P.FLAT_HALF))
        strip = box(-P.HALF - 0.2, -P.HALF, y0, y1, za, zb)
        width[s] = (strip & b).volume / (0.2 * (zb - za))
        skin = box(-P.HALF, -P.HALF + 0.2, y0 + 0.01, y1 - 0.01, za, zb)
        assert (skin & col).volume == pytest.approx(skin.volume, rel=1e-6)
    assert width[1] >= 9.0 and width[-1] >= 11.0                                         # 8 mm a side is the house minimum
    assert E.Y_PLATE1 <= P.FLAT_HALF and E.Y_PLATE0 >= -P.FLAT_HALF - 3.0                              # 3 mm at most over the corner's round


@pytest.mark.parametrize("name", NAMES)
def test_the_switch_is_clamped_between_the_lip_and_the_wall_by_two_m2_x_16(L, name):
    """The M2 heads bear on the hood's lip, the screws pass the lip, the switch's own holes and
    the wall, and their nuts sit in traps in the wall's back face with the tips flush: no
    thread tip and no loose nut shows (requirement 50).

    Requirements 19 (no inserts, no tapping) and 61 (four switches, each adjustable on its own)."""
    k = name.removeprefix("endstop_")
    zr = L.switch_z(k)
    b = E.brackets(L)[name]
    body = V.switch_body(zr, E.BODY_DIR[k])
    m2 = [f for f in b.fasteners if f.size == "M2"]
    assert len(m2) == 2
    assert sorted(f.head[2] for f in m2) == pytest.approx(sorted(z for _, z in V.switch_holes(zr, E.BODY_DIR[k])))
    for f in m2:
        assert f.bench and f.dir == (0, 1, 0) and f.length == E.M2_LEN == 16.0 and f.length in HW.STOCK_LEN
        assert f.head[0] == pytest.approx(V.SW_HX) and f.head[1] == pytest.approx(E.LIP_Y0)
        sc, nut = HW.screw(f), HW.hexnut(f)
        assert (sc & b).volume < 0.05 and (nut & b).volume < 0.05 and (sc & body).volume < 0.05
        assert f.head[1] + f.length == pytest.approx(E.WALL_Y1)                          # tip flush with the wall's back
        nb = nut.bounding_box()
        assert nb.max.Y <= E.WALL_Y1 + 1e-6 and f.nut_at + P.NUT_H["M2"] <= f.length + 1e-9
        assert nb.min.Y - V.SW_Y1 >= 4.0                                                 # wall between the switch and the trap
        assert b.is_inside(Vector(f.head[0] + P.HEAD_D["M2"] / 2 - 0.2, E.LIP_Y0 + 0.2, f.head[2]))   # lip under the head
    # the lip stands HOOD_FIT off the switch until the screws close it
    assert body.bounding_box().min.Y - (E.LIP_Y0 + E.HOOD_T) == pytest.approx(E.HOOD_FIT)
    assert (body & b).volume < 1e-6 and body.bounding_box().max.Y == pytest.approx(V.SW_Y1)
    assert b.is_inside(Vector(V.SW_HX, V.SW_Y1 + 0.3, zr + E.BODY_DIR[k] * 10.0))        # the wall the switch bears on, between its holes


def test_every_endstop_screw_can_be_reached_with_a_driver(L, statics):
    """M2: on the bench, with the bracket and its switch. M5: on the machine, through the hole
    in the hood's side wall, with the carriage at either end of its travel; and with the
    bracket set anywhere else in its range.

    Requirement 20 (reach, in the order it is built)."""
    sw = E.switches(L)
    for name, b in E.brackets(L).items():
        k = name.removeprefix("endstop_")
        bench = {"bracket": b, "switch": sw[f"switch_{k}"]}
        for f in b.fasteners:
            if f.bench:
                assert _blockers(f, bench) == [], f
            else:
                options = [statics | A.moving_parts(cz) for cz in (L.soft_lo, L.soft_hi)]
                assert any(_blockers(f, e) == [] for e in options), f
                assert P.KEY[f.size] + 2.0 <= E.KEY_PORT_D                             # the key passes the side wall
    others = {k: v for k, v in statics.items() if k not in E.assembly_parts(L) and k != "slot_covers"}
    for k in E.ORDER:
        lo, hi = E.bracket_range(L, k)
        for zr in (lo, (lo + hi) / 2, hi):
            b = E.endstop_bracket(k, zr)
            (f,) = [f for f in b.fasteners if not f.bench]
            env = others | {E.name(k): b, "switch": V.switch(zr, E.BODY_DIR[k])}
            assert _blockers(f, env) == [], (k, zr)


def test_the_switches_are_drawn_as_bought_black_parts_not_in_safety_colours():
    """Red and yellow belong to the E-stop alone; the debossed S and E say which is which.

    Requirement 33 (colour)."""
    import parts
    names = [f"switch_{k}" for k in E.BODY_DIR]
    assert {parts.KIND[k] for k in names} == {"dark"}
    assert all(E.KIND[k] == "dark" for k in names)
    assert all(parts.KIND.get(n, "printed") == "printed" for n in NAMES)


# --- the marks (requirement 61) -----------------------------------------------------------------
@pytest.mark.parametrize("name", NAMES)
def test_each_bracket_carries_a_pointer_at_its_trip_point_and_a_debossed_s_or_e(L, name):
    """The marks are in a face that stands upright on the bed, so they are drawn for the nozzle:
    every stroke and every land between two strokes two lines wide, one line deep. The
    arrowhead's flanks stand at 45 degrees and its tip stops inside the lip's edge.

    Requirement 61 (four switches, each adjustable on its own)."""
    k = name.removeprefix("endstop_")
    zr = L.switch_z(k)
    b = E.brackets(L)[name]
    d, w = E.MARK_DEEP, E.MARK_STROKE
    assert d == pytest.approx(0.4) and w >= 0.8 - 1e-9
    y = E.LIP_Y0 + d / 2
    # the arrowhead: its tip level with the roller's axle, POINTER_IN inside the flat face's end at the corner round
    xt, zt = E.pointer_tip(zr)
    assert zt == pytest.approx(zr) and E.LIP_X1 - P.R_S - xt == pytest.approx(E.POINTER_IN) and E.POINTER_IN >= 0.5
    assert not b.is_inside(Vector(xt - 0.3, y, zr))
    assert b.is_inside(Vector(xt + E.POINTER_IN / 2, y, zr))                             # the edge is whole
    for sgn in (-1, 1):                                                                   # 45 degree flanks
        assert not b.is_inside(Vector(xt - E.POINTER + 0.2, y, zr + sgn * (E.POINTER - 0.5)))
        assert b.is_inside(Vector(xt - E.POINTER / 2, y, zr + sgn * (E.POINTER / 2 + 0.3)))
        head = min(abs(z - zr) for _, z in V.switch_holes(zr, E.BODY_DIR[k])) - P.HEAD_D["M2"] / 2
        assert head - E.POINTER >= 1.0                                                    # clear of the nearer M2 head
    assert b.is_inside(Vector(xt - E.POINTER / 2, E.LIP_Y0 + d + 0.2, zr))               # debossed, not cut through
    assert not b.is_inside(Vector(xt - E.POINTER / 2, E.LIP_Y0 + d - 0.05, zr))
    # the letter: between the two M2 heads, at least LABEL_CAP_H tall
    zs = [z for _, z in V.switch_holes(zr, E.BODY_DIR[k])]
    xl, zl = E.letter_at(k, zr)
    h, wide = E.LETTER_H, E.LETTER_W
    assert h >= P.LABEL_CAP_H and (xl + wide / 2, zl + h / 2) == pytest.approx((V.SW_HX, sum(zs) / 2))
    cell = box(xl - 0.5, xl + wide + 0.5, E.LIP_Y0, E.LIP_Y0 + d, zl - 0.5, zl + h + 0.5)
    ink = (cell.volume - (cell & b).volume) / d                                          # the letter's face, mm2
    strokes = E.STROKES[E.LETTER[k]]
    assert ink == pytest.approx({"E": 3 * wide * w + 2 * w * w, "S": 3 * wide * w + 2 * w * w}[E.LETTER[k]], abs=0.01)
    assert (box(xl - 0.5, xl + wide + 0.5, E.LIP_Y0 + d + 0.01, E.LIP_Y0 + d + 0.3, zl - 0.5, zl + h + 0.5) & b).volume \
        == pytest.approx((wide + 1.0) * 0.29 * (h + 1.0), rel=1e-6)                      # no deeper than MARK_DEEP
    for a0, b0, a1, b1 in strokes:                                                        # every stroke two lines wide
        assert min(a1 - a0, b1 - b0) >= 0.8 - 1e-9
        assert (box(xl + a0 + 0.01, xl + a1 - 0.01, E.LIP_Y0, E.LIP_Y0 + d - 0.01, zl + b0 + 0.01, zl + b1 - 0.01) & b).volume < 1e-9
    for land in (1, 3):                                                                   # ... and every land between two bars
        mid = Vector(xl + wide / 2, y, zl + (land + 0.5) * w)
        assert b.is_inside(mid) and b.is_inside(mid + Vector(0, 0, 0.39)) and b.is_inside(mid - Vector(0, 0, 0.39))
    assert E.LETTER[k] == ("S" if k.startswith("soft") else "E")
    assert abs(zs[0] - zs[1]) - P.HEAD_D["M2"] >= h + 0.4                                # it stays between the heads
    # S and E differ, and each letter stands upright (it reads the same on both brackets that carry it)
    assert E.LETTER == {"soft_lo": "S", "esd_lo": "E", "soft_hi": "S", "esd_hi": "E"}
    assert E.STROKES["S"] != E.STROKES["E"]
    left_stem = lambda z: not b.is_inside(Vector(xl + w / 2, y, z))                      # noqa: E731
    assert left_stem(zl + 3.5 * w) and left_stem(zl + 1.5 * w) == (E.LETTER[k] == "E")   # an S's stems: upper left, lower right
    assert (not b.is_inside(Vector(xl + wide - w / 2, y, zl + 1.5 * w))) == (E.LETTER[k] == "S")


# --- the hood (requirements 24, 50) --------------------------------------------------------------
def _span_of(points) -> tuple:
    xs, ys, zs = zip(*points)
    return min(xs), max(xs), min(ys), max(ys), min(zs), max(zs)


@pytest.mark.parametrize("name", NAMES)
def test_the_hood_hides_the_terminals_and_the_lead_from_the_front_and_the_side(L, name):
    """From the front (-Y) the lip covers the switch's terminal side: only its lever end shows.
    From the side (-X) the hood's side wall covers the solder tabs, the soldered cores and the
    whole of the lead's way round the wall, over the saddle and across the bracket's back to
    where it goes into the slot. The side wall's one opening is the M5's key hole, level with
    nothing but the plate.

    Requirements 24 (cables) and 50 (no raw ends)."""
    k = name.removeprefix("endstop_")
    zr = L.switch_z(k)
    b = E.brackets(L)[name]
    body = V.switch_body(zr, E.BODY_DIR[k])
    bb = body.bounding_box()
    tabs = body & box(V.SW_X0 - P.SW_TERM_L - 0.1, V.SW_X0 - 0.01, bb.min.Y, bb.max.Y, bb.min.Z, bb.max.Z)
    assert tabs.volume > 3.0
    terminal_side = box(V.SW_X0 - P.SW_TERM_L, V.SW_X0 + 1.5, bb.min.Y, bb.max.Y, bb.min.Z, bb.max.Z)   # the tabs and the case
                                                                                          # as far as its M2 holes
    r = E.LEAD_D / 2
    cores = [q for line in E.lead_cores(L, k) for q in line if q[0] <= E.XF]             # the two cores, outside the column
    x0, x1, y0, y1, z0, z1 = _span_of([q for q in cores if q[1] <= E.WALL_Y1])
    in_hood = box(x0 - r, x1 + r, y0 - r, E.WALL_Y1, z0 - r, z1 + r)                      # from the tabs through the wall
    x0, x1, y0, y1, z0, z1 = _span_of([q for q in cores if q[1] >= E.WALL_Y1])
    behind_wall = box(x0 - r, E.XF, E.WALL_Y1 + 0.1, y1 + r, z0 - r, z1 + r)              # over the saddle to the mouth
    a, c = E.bracket_z(k, zr)
    assert a <= z0 - r and z1 + r <= c and y1 + r <= P.SLOT_OPEN / 2                      # all of it within the bracket's length
    front, side = E.LIP_Y0 + E.HOOD_T / 2, E.HOOD_X0 + E.HOOD_T / 2
    for target in (tabs, terminal_side):
        assert _unhidden(target, "y", -1, [front], [b]) <= 0.05
        assert _unhidden(target, "x", -1, [side], [b]) <= 0.05
    for target in (in_hood, behind_wall):
        assert _unhidden(target, "x", -1, [side], [b]) <= 0.05
    # from the front the lead is behind the M2 heads, the lip, the wall and the bridge in turn
    heads = [HW.screw(f) for f in b.fasteners if f.size == "M2"]
    seen = _unhidden(behind_wall, "y", -1, [E.LIP_Y0 - P.HEAD_H["M2"] / 2, front, E.WALL_Y1 - 1.0], [b] + heads)
    assert seen <= P.C_FOOT ** 2 / 2 + 0.05                                              # all but a bed chamfer's corner at the column
    assert _unhidden(in_hood, "y", -1, [front], [b]) <= 0.05
    # what the lip leaves in view: the case's lever side, the lever and the roller
    assert E.LIP_X1 - V.SW_HX >= P.HEAD_D["M2"] / 2 + 1.0                                # 1 mm of lip past the M2 heads
    assert bb.max.X - E.LIP_X1 >= 3.9 - 1e-9 and V.switch_roller(zr).bounding_box().min.X > E.LIP_X1 + 4.0
    # the side wall reaches back past the slot mouth, and its key hole is in line with the M5 only
    assert E.SIDE_Y1 >= P.SLOT_OPEN / 2 + 2.0
    (f,) = [f for f in b.fasteners if f.size == "M5"]
    hole = box(E.HOOD_X0 - 0.1, E.HOOD_X0 + E.HOOD_T + 0.1, -0.5, 0.5, f.head[2] - 0.5, f.head[2] + 0.5)
    assert (hole & b).volume < 1e-6
    assert all(math.hypot(q[1] - f.head[1], q[2] - f.head[2]) > E.KEY_PORT_D / 2 + E.LEAD_D
               for q in cores if q[1] > E.WALL_Y1)                                        # seen through it, the lead passes clear
    assert bb.min.Y - E.KEY_PORT_D / 2 > 10.0 or bb.max.Y < -E.KEY_PORT_D / 2            # no tab behind the hole


# --- the lead: anchored on its own bracket, with slack for the whole range (requirement 69) -------
def _kinks(points) -> float:
    """The largest change of direction, in degrees, between one step of a line of points and the next."""
    worst = 0.0
    for a, b, c in zip(points, points[1:], points[2:]):
        u, v = E._unit(E._sub(b, a)), E._unit(E._sub(c, b))
        worst = max(worst, math.degrees(math.acos(max(-1.0, min(1.0, E._dot(u, v))))))
    return worst


@pytest.mark.parametrize("name", NAMES)
def test_each_bracket_anchors_its_own_lead_on_a_tie_saddle_behind_the_wall(L, name):
    """The harness's tie saddle (params.TIE_BRIDGE) on the wall's back face, its bar along X: a
    6 x 4 window under a bar 3 wide and 2.5 thick, between two posts. The lead comes straight
    through the way in the wall between two hand-formed quarter turns, lies flat on the bar
    and is tied there within 40 mm of the solder tabs in a straight line and 80 mm along the
    cores (requirement 64). It prints with the bracket.

    Requirements 64 (strain relief at every end) and 69 (adjustable switches keep their wiring)."""
    k = name.removeprefix("endstop_")
    zr = L.switch_z(k)
    b = E.brackets(L)[name]
    free, w, gap, t = P.TIE_BRIDGE
    (sx, sy, sz), bar_dir, kind = E.harness_anchors(L)[f"ES-{k.upper().replace('_', '-')}"]
    assert kind == "tie saddle" and bar_dir == (1, 0, 0)
    assert (sx, sy) == pytest.approx((E.SADDLE_X, E.WALL_Y1 + gap + t / 2))
    z0, z1 = sorted(E._z(k, zr, s) for s in E.saddle_s(k))
    assert sz == pytest.approx((z0 + z1) / 2) and z1 - z0 == pytest.approx(w)
    e = 0.05
    bar = box(sx - free / 2, sx + free / 2, sy - t / 2 + e, sy + t / 2 - e, z0 + e, z1 - e)
    window = box(sx - free / 2 + e, sx + free / 2 - e, E.WALL_Y1 + e, E.WALL_Y1 + gap - e, z0 - 1.0, z1 + 1.0)
    assert (bar & b).volume == pytest.approx(bar.volume, rel=1e-6) and (window & b).volume < 1e-6
    for x0 in (sx - free / 2 - E.POST + e, sx + free / 2 + e):
        post = box(x0, x0 + E.POST - 2 * e, E.WALL_Y1, sy + t / 2 - e, z0 + e, z1 - e)
        assert (post & b).volume == pytest.approx(post.volume, rel=1e-6)
    assert b.is_inside(Vector(sx, E.WALL_Y1 - 0.5, sz))                                   # on the wall
    # room for the bundle and the tie's head beyond the bar, behind the hood's side wall
    room = box(sx - free / 2, sx + free / 2, sy + t / 2 + e, sy + t / 2 + 12.0, z0, z1)
    assert (room & b).volume < 1e-6 and sy + t / 2 + 2 * E.LEAD_D <= E.SIDE_Y1
    # the centre line: through air all the way, no kink, flat on the bar from its first post to the end of its free length
    pts = E.lead_on_bracket(k, zr)
    b0, b1 = E.bracket_z(k, zr)
    assert all(b0 + E.LEAD_D <= z <= b1 - E.LEAD_D for _, _, z in pts)
    assert [q for q in pts if b.is_inside(Vector(*q))] == []
    assert _kinks(pts) <= math.degrees(0.5 / E.R_FORM) + 0.5                              # half-millimetre steps round R_FORM and more
    on_bar = [q for q in pts if sx - free / 2 - E.POST <= q[0] <= sx + free / 2]
    assert len(on_bar) >= 10 and all(q[1] == pytest.approx(sy + t / 2 + E.LAY + E.LEAD_D / 2) and q[2] == pytest.approx(sz) for q in on_bar)
    assert E.LAY <= 0.1 and w >= 2 * E.LEAD_D                                             # both cores on the bar
    assert pts[0][0] < V.SW_X0 - P.SW_TERM_L and E.HOOD_ROOM >= 2 * E.LEAD_D            # past the tabs' tips, inside the hood
    # the bends: by hand before the tie (3 x a core is allowed there), the pair's own bend after it
    assert E.CORE_BEND == pytest.approx(6 * E.LEAD_D) and E.LEAD_D == 1.3 and E.LEAD_BEND == pytest.approx(E.CORE_BEND + E.LEAD_D / 2)
    assert E.R_FORM - E.LEAD_D / 2 >= 3 * E.LEAD_D and E.LANE_Y >= E.LEAD_BEND
    for core in E._core_lines(L, k):
        for q in core:
            if q[0] == "arc":
                radius = math.dist(q[1], q[3])
                past_tie = min(q[1][0], q[2][0]) >= sx - 1e-6
                assert radius >= (E.CORE_BEND if past_tie else 3 * E.LEAD_D) - 1e-6, (radius, q[1])
    # requirement 64: the further tab to the tie
    tab_z = max((E._z(k, zr, P.SW_ROLLER_U - u) for u in E.SW_TABS_U), key=lambda z: abs(z - sz))
    tab = (V.SW_X0 - P.SW_TERM_L / 2, V.SW_Y, tab_z)
    assert math.dist(tab, (sx, sy, sz)) <= 40.0 - 10.0
    assert 25.0 <= E.tab_to_tie(k) <= 80.0 - 35.0, E.tab_to_tie(k)
    upto = 0.0                                                                            # the same length, measured on the line itself
    for q in E._rounded(*E._on_bracket(k, zr)[:2]):
        if q[0] == "line" and q[1][0] <= sx <= q[2][0]:
            upto += sx - q[1][0]
            break
        upto += E._piece_length(q)
    assert upto == pytest.approx(E.tab_to_tie(k), abs=1e-6)


@pytest.mark.parametrize("name", NAMES)
def test_a_soft_brackets_end_toward_mid_travel_is_closed_over_its_saddle_and_lead(L, name):
    """From a chair the soft brackets' ends toward mid-travel are in view (the lower pair's from
    above, the upper pair's from below), and the lead's loop on the saddle showed there. A lip
    END_LIP thick closes that end behind the wall, from the side wall to the plate: looking
    along the column from mid-travel, every point of the lead behind the wall up to the plate's
    port, the saddle and the tie's strap round it lie behind the lip. The saddle stands well inside it, midway
    between the switch's two screws. An ESD bracket's end faces its soft neighbour across a reveal: no lip, and its
    saddle stands at that end.

    Requirements 24 (cables) and 50 (no raw ends)."""
    k = name.removeprefix("endstop_")
    zr = L.switch_z(k)
    b = E.brackets(L)[name]
    if not E.has_end_lip(k):
        assert E.saddle_s(k) == tuple(sorted((E._from_port(k, 0.0), E._from_port(k, P.TIE_BRIDGE[1]))))
        return
    assert E.END_LIP >= 2.0
    s0, s1 = E.saddle_s(k)
    n0, n1 = E.nut_s(k)
    assert n0 + E.NUT_WAY <= s0 and s1 == pytest.approx(n1 - E.NUT_WAY)                   # between the two M2, beside the one toward the port
    end = E._z(k, zr, E._from_port(k, 0.0))
    inside = E._z(k, zr, E._from_port(k, E.END_LIP / 2))                                  # a plane through the lip
    lip_z0, lip_z1 = sorted(E._z(k, zr, s) for s in E.end_lip_s(k))
    assert end in (pytest.approx(lip_z0), pytest.approx(lip_z1))
    free, w, gap, t = P.TIE_BRIDGE
    sx, sy = E.SADDLE_X, E.WALL_Y1 + gap + t / 2
    strap = [(sx + dx, y) for dx in (-free / 2, 0.0, free / 2) for y in (E.WALL_Y1 + 0.5, sy + t / 2 + 2 * E.LEAD_D + 1.1)]
    behind = [(x, y) for x, y, _ in E.lead_on_bracket(k, zr) if y - E.LEAD_D / 2 >= E.WALL_Y1 and x <= E.XF - E.PLATE_T - 0.2]
    assert len(behind) >= 20
    for x, y in behind + strap:
        assert b.is_inside(Vector(x, y, inside)), (x, y)
    # the lead and the saddle keep off the lip
    near = min(abs(z - end) for _, y, z in E.lead_on_bracket(k, zr) if y >= E.WALL_Y1 - 1.0)
    assert near - E.LEAD_D / 2 >= E.END_LIP + 1.0


# --- fitting it together and printing it: nuts, the tie, and every small face ---------------------
def _nut_sweep(b, f, out: float = 15.0, step: float = 0.25) -> float:
    """The most (mm3) a screw's own nut overlaps its part, seated and drawn straight out of its
    trap along the screw."""
    nut = HW.hexnut(f)
    return max((Pos(*(c * step * i for c in f.dir)) * nut & b).volume for i in range(int(out / step) + 1))


@pytest.mark.parametrize("k", E.ORDER)
def test_each_m2_nut_goes_straight_into_its_trap_past_the_tie_saddle(monkeypatch, k):
    """A nut is put in corner first along its screw's line. Nothing on the wall's back face
    stands within NUT_WAY of either nut's way in: the saddle's posts stand either side of the
    screws' line and its bar beside both nuts along the slot. With the saddle where a printed
    bracket had it (its post, and on a soft bracket its bar, over a trap) the same sweep is
    blocked.

    Requirement 20 (reach, in the order it is built)."""
    b = E.endstop_bracket(k, 0.0)
    m2 = [f for f in b.fasteners if f.size == "M2"]
    assert len(m2) == 2 and all(f.nut_at is not None for f in m2)
    free, w = P.TIE_BRIDGE[:2]
    assert E.NUT_WAY >= P.NUT_AF["M2"] / math.sqrt(3) + 0.2 - 1e-9                       # the nut's corner and a fifth of a millimetre
    assert E.SADDLE_X == pytest.approx(V.SW_HX) and free / 2 >= E.NUT_WAY                # the posts' faces toward the line
    s0, s1 = E.saddle_s(k)
    assert min(abs(n - s) for n in E.nut_s(k) for s in (s0, s1)) >= E.NUT_WAY            # the bar, along the slot
    assert not any(s0 < n < s1 for n in E.nut_s(k))
    for f in m2:
        assert _nut_sweep(b, f) < 1e-6, f
        x, z = f.head[0], f.head[2]
        way = box(x - E.NUT_WAY + 0.01, x + E.NUT_WAY - 0.01, E.WALL_Y1 + 0.01, E.WALL_Y1 + 15.0, z - E.NUT_WAY, z + E.NUT_WAY)
        assert (way & b).volume < 1e-6, f
    lip_side = (E.END_LIP + 1.5) if E.has_end_lip(k) else 0.0                             # as printed: at the end, a strap inside the lip
    monkeypatch.setattr(E, "SADDLE_X", V.SW_HX + 1.5)
    monkeypatch.setattr(E, "saddle_s", lambda which: tuple(sorted((E._from_port(which, lip_side), E._from_port(which, lip_side + w)))))
    old = E._bracket_at_zero.__wrapped__(k)
    assert max(_nut_sweep(old, f) for f in old.fasteners if f.size == "M2") > 1.0


@pytest.mark.parametrize("k", E.ORDER)
def test_each_nut_trap_has_a_45_degree_peaked_roof_as_printed(k):
    """The trap's axis is level on the bed. Above the hex's two upright flats the roof climbs at
    45 degrees to a peak, so no layer of it steps out further than it rises; the nut still
    sits on the four flats under and beside it.

    Requirement 17 (no supports)."""
    b = E.endstop_bracket(k, 0.0)
    up = E.print_up(k)[2]
    af = P.NUT_AF["M2"] + 0.3
    eave = af / math.sqrt(3) / 2
    y = E.WALL_Y1 - 0.3
    for f in (f for f in b.fasteners if f.size == "M2"):
        x, z = f.head[0], f.head[2]
        assert (HW.hexnut(f) & b).volume < 1e-6
        for sgn in (-1, 1):
            assert not b.is_inside(Vector(x + sgn * af / 4, y, z + up * (eave + af / 4 - 0.1)))     # under the 45 degree roof
            assert b.is_inside(Vector(x + sgn * af / 4, y, z + up * (eave + af / 4 + 0.1)))
            assert b.is_inside(Vector(x + sgn * (af / 2 + 0.1), y, z))                                # the upright flats
            assert b.is_inside(Vector(x + sgn * af / 4, y, z - up * (af / math.sqrt(3) - af / 4 * math.tan(math.radians(30)) + 0.1)))
        assert not b.is_inside(Vector(x, y, z + up * (eave + af / 2 - 0.1)))                         # the peak
        assert b.is_inside(Vector(x, y, z + up * (eave + af / 2 + 0.1)))


TIE_T, TIE_TURN = 1.0, 2.5      # a 2.5 mm tie's strap, and the radius its tip turns on when it is pushed against a face


@pytest.mark.parametrize("k", E.ORDER)
def test_a_ties_tip_has_room_to_turn_on_both_sides_of_the_saddles_bar(k):
    """The tie is pushed through the window under the bar and its tip has to turn a quarter to
    come out on the open side. Wherever something closes the far side (a soft bracket's end
    lip), the pocket between it and the bar is at least the strap's thickness and the radius
    its tip turns on: a pocket only just wider than the strap takes tweezers.

    Requirements 64 (strain relief at every end) and 69 (adjustable switches keep their wiring)."""
    b = E.endstop_bracket(k, 0.0)
    free, w, gap, t = P.TIE_BRIDGE
    z0, z1 = sorted(E._z(k, 0.0, s) for s in E.saddle_s(k))
    x0, x1 = E.SADDLE_X - free / 2, E.SADDLE_X + free / 2
    b0, b1 = E.bracket_z(k, 0.0)
    room = TIE_T + TIE_TURN
    for lo, hi, end in ((z0 - room, z0, b0), (z1, z1 + room, b1)):
        lo, hi = max(lo, end) if end == b0 else lo, min(hi, end) if end == b1 else hi  # past an open end there is only air
        if hi - lo < 0.02:
            assert not E.has_end_lip(k)                                                    # the bar at an open end
            continue
        pocket = box(x0 + 0.01, x1 - 0.01, E.WALL_Y1 + 0.01, E.WALL_Y1 + gap + t + 5.0, lo + 0.01, hi - 0.01)
        assert (pocket & b).volume < 1e-6, (lo, hi)
    window = box(x0 + 0.01, x1 - 0.01, E.WALL_Y1 + 0.01, E.WALL_Y1 + gap - 0.01, max(z0 - room, b0) + 0.01, min(z1 + room, b1) - 0.01)
    assert (window & b).volume < 1e-6                                                     # straight through under the bar
    if E.has_end_lip(k):
        lip_in = E._z(k, 0.0, E._from_port(k, E.END_LIP))
        assert min(abs(z0 - lip_in), abs(z1 - lip_in)) >= room + 4.0


def _extent(f) -> tuple[float, float, float, float, float, float]:
    bb = f.bounding_box()
    return bb.min.X, bb.max.X, bb.min.Y, bb.max.Y, bb.min.Z, bb.max.Z


@pytest.mark.parametrize("k", E.ORDER)
def test_every_narrow_face_and_every_ceiling_of_a_bracket_is_a_named_feature_that_prints(k):
    """No size is let through unexamined. Every face narrower than one line (0.4) or lower than
    one layer (0.2), and every flat face that looks down in print, is one of the features named
    here, each with the reason it prints; every other plane that looks down stands within 45
    degrees of upright. Anything else is a leftover of a boolean and fails.

    Requirement 17 (no supports)."""
    b = E.endstop_bracket(k, 0.0)
    up = E.print_up(k)[2]
    bed = E._z(k, 0.0, E.S_PIVOT)
    free, w, gap, t = P.TIE_BRIDGE
    xl, zl = E.letter_at(k, 0.0)
    xt, zt = E.pointer_tip(0.0)
    flat = E.HOOD_T - 2 * P.R_S                                                           # left between two corner rounds
    port_in = E._z(k, 0.0, E._from_port(k, E.PORT_H))
    way_top = max(E.way_z(k, 0.0), key=lambda z: abs(z - bed))                           # the way's end away from the bed
    bar_under = E._z(k, 0.0, max(E.saddle_s(k)))                                          # the bar's face toward the bed
    roller_end = E._z(k, 0.0, -E.S_ROLLER)

    def in_marks(e) -> bool:
        x0, x1, y0, y1, z0, z1 = e
        if not (E.LIP_Y0 - 1e-6 <= y0 and y1 <= E.LIP_Y0 + E.MARK_DEEP + 1e-6):
            return False
        letter = xl - 1e-6 <= x0 and x1 <= xl + E.LETTER_W + 1e-6 and zl - 1e-6 <= z0 and z1 <= zl + E.LETTER_H + 1e-6
        arrow = xt - E.POINTER - 1e-6 <= x0 and x1 <= xt + 1e-6 and zt - E.POINTER - 1e-6 <= z0 and z1 <= zt + E.POINTER + 1e-6
        return letter or arrow

    def named(f, e, n) -> str | None:
        x0, x1, y0, y1, z0, z1 = e
        if in_marks(e):
            return "a mark's wall or floor: MARK_DEEP is one line, so its upper side is one line over air"
        full = abs(z1 - z0) >= E.LENGTH - P.C_FOOT - 1e-6
        if abs(n.Z) < 1e-6 and full and max(x1 - x0, y1 - y0) == pytest.approx(flat, abs=1e-6):
            return "the flat between a wall end's two rounds: upright, the full height"
        if min(abs(z0 - bed), abs(z1 - bed)) < 1e-6 and abs(z1 - z0) == pytest.approx(P.C_FOOT, abs=1e-6) \
                and max(x1 - x0, y1 - y0) == pytest.approx(P.C_FOOT, abs=1e-6):
            return "that flat's bed chamfer: 45 degrees"
        return None

    def ceiling(f, e) -> str | None:
        x0, x1, y0, y1, z0, z1 = e
        if in_marks(e):
            return "a mark's upper side: one line deep"
        if z0 == pytest.approx(bar_under) and f.area == pytest.approx(free * t):
            return "the saddle's bar: a bridge between its posts"
        if E.has_end_lip(k) and z0 == pytest.approx(port_in) and y1 - y0 <= 25.0:                # held at both ends, within the printer's bridge
            return "the port's end: a bridge from the wall's foot to the plate"
        if abs(way_top - roller_end) > 1e-6 and z0 == pytest.approx(way_top) and x1 - x0 == pytest.approx(E.WAY_W):
            return "the way's end: a bridge across the way"
        return None

    unnamed = []
    for i, f in enumerate(b.faces()):
        e = _extent(f)
        n = f.normal_at(f.center()) if f.geom_type.name == "PLANE" else None
        width = 2 * f.area / sum(g.length for g in f.edges())
        low = e[5] - e[4] < 0.2 and not (n is not None and abs(abs(n.Z) - 1.0) < 1e-6)
        if (width < 0.4 or low) and named(f, e, n if n is not None else Vector(0, 0, 0)) is None:
            unnamed.append(("narrow", i, f.geom_type.name, round(f.area, 3), round(width, 3), [round(v, 2) for v in e]))
        if n is None or n.Z * up > -0.02 or abs(e[4] - bed) < 1e-6 and abs(e[5] - bed) < 1e-6:
            continue
        lean = math.degrees(math.asin(min(1.0, -n.Z * up)))                               # from upright
        if lean > 45.0 + 1e-6 and not (lean > 89.99 and ceiling(f, e)):
            unnamed.append(("looks down", i, round(lean, 1), round(f.area, 3), [round(v, 2) for v in e]))
    assert unnamed == []


@pytest.mark.parametrize("k", E.ORDER)
def test_the_end_lip_is_part_of_the_outline_and_the_way_and_port_leave_no_leftover(k):
    """The end lip is built into the bracket's outline before its bed edge is chamfered: the
    chamfer and the side wall's corner round run on round it, with no square toe and no bare
    stretch. The port stops flush on the plate's face. The corners where the wall meets the
    side wall are square, so the way through one of them is WAY_W wide at both of the wall's
    faces and cuts no round into a cusp.

    Requirements 17 (no supports) and 53 (every feature has a reason)."""
    b = E.endstop_bracket(k, 0.0)
    up = E.print_up(k)[2]
    bed = E._z(k, 0.0, E.S_PIVOT)
    inner = E.HOOD_X0 + E.HOOD_T
    z0, z1 = E.way_z(k, 0.0)
    mouth = box(inner + 0.01, inner + E.WAY_W - 0.01, V.SW_Y1 - 0.5, E.WALL_Y1 + 0.5, z0 + 0.01, z1 - 0.01)
    assert (mouth & b).volume < 1e-9
    off_way = E._z(k, 0.0, 2.0 if E.has_end_lip(k) else E.S_PIVOT - 3.0)                 # a height the way does not reach
    assert not z0 <= off_way <= z1
    for y in (V.SW_Y1 - 0.15, E.WALL_Y1 + 0.15):                                          # square, not rounded
        assert not b.is_inside(Vector(inner + 0.15, y, off_way))
    assert b.is_inside(Vector(inner + 0.15, (V.SW_Y1 + E.WALL_Y1) / 2, off_way))
    if not E.has_end_lip(k):
        return
    mid = E._z(k, 0.0, E._from_port(k, E.END_LIP / 2))
    in_foot = bed + up * P.C_FOOT / 4                                                     # inside the bed chamfer's height
    assert b.is_inside(Vector(E.HOOD_X0 + 0.1, -4.0, mid)) and b.is_inside(Vector(-40.0, E.SIDE_Y1 - 0.1, mid))
    assert not b.is_inside(Vector(E.HOOD_X0 + 0.1, -4.0, in_foot))                        # chamfered along the side wall
    assert not b.is_inside(Vector(-40.0, E.SIDE_Y1 - 0.1, in_foot))                       # ... and along the lip's back edge
    assert not b.is_inside(Vector(E.HOOD_X0 + 0.15, E.SIDE_Y1 - 0.15, mid))               # the corner is the side wall's round
    pa, pb = E.PORT_Y
    assert b.is_inside(Vector(E.XF - E.PLATE_T - 0.05, (pa + pb) / 2, mid))               # the lip, flush with the plate's face
    assert not b.is_inside(Vector(E.XF - E.PLATE_T + 0.05, (pa + pb) / 2, mid))


@pytest.mark.parametrize("name", NAMES)
def test_the_lead_port_opens_from_behind_the_wall_into_the_slot_mouth_toward_mid_travel(L, statics, name):
    """A notch through the plate at the bracket's end toward mid-travel, from behind the wall
    across the slot mouth, PORT_H long: the lead crosses the bracket's back into it and goes
    straight into the -X slot ENTRY_T inside the bracket's end, beside the key. The bridge
    stands in front of it, so it cannot be seen from the front.

    Requirement 69 (adjustable switches keep their wiring)."""
    k = name.removeprefix("endstop_")
    zr = L.switch_z(k)
    b, col = E.brackets(L)[name], statics["column"]
    p0, p1 = E.port_z(k, zr)
    z0, z1 = E.bracket_z(k, zr)
    ya, yb = E.PORT_Y
    assert p1 - p0 == pytest.approx(E.PORT_H) and (p0 == pytest.approx(z0) or p1 == pytest.approx(z1))
    assert E.PORT_H == pytest.approx(E.ENTRY_T + E.LEAD_D + E.LEAD_AIR) and 7.0 <= E.PORT_H <= 10.0
    mid = (L.soft_lo + L.soft_hi) / 2
    assert abs((p0 + p1) / 2 - mid) < abs((z0 + z1) / 2 - mid)                           # the end toward mid-travel
    assert (E.toward(k) > 0) == (p1 == pytest.approx(z1))
    notch = box(E.XF - E.PLATE_T, E.XF, ya + 0.01, yb - 0.01, p0 + 0.01, p1 - 0.01)
    assert (notch & b).volume < 1e-6
    assert ya <= E.WALL_Y1 + 1.0 + 1e-9 and ya < -P.SLOT_OPEN / 2 and yb >= P.SLOT_OPEN / 2 - 1e-9
    mouth = box(E.XF, E.XF + P.SLOT_LIP, -P.SLOT_OPEN / 2 + 0.05, P.SLOT_OPEN / 2 - 0.05, p0, p1)
    assert (mouth & col).volume < 1e-6 and (mouth & b).volume < 1e-6                    # the mouth is there, and the key is not
    front = box(E.XF - E.PLATE_T, E.XF, E.Y_PLATE0 + 1.0, ya - 0.01, p0 + P.C_FOOT + 0.1, p1 - P.C_FOOT - 0.1)   # inside the bed chamfer
    assert (front & b).volume == pytest.approx(front.volume, rel=1e-6)
    assert _unhidden(notch, "y", -1, [(E.Y_PLATE0 + ya) / 2], [b]) <= P.C_FOOT ** 2 / 2 + 0.05    # all but a bed chamfer's corner
    (px, py, pz), _, kind = E.harness_anchors(L)[f"EP-{k.upper().replace('_', '-')}"]
    ze = E.entry_z(k, zr)
    assert kind == "lead port" and (px, py, pz) == pytest.approx((E.XF, -E.ENTRY_LANE[k] * E.MOUTH_Y, ze))
    assert abs(ze - (z1 if E.toward(k) > 0 else z0)) == pytest.approx(E.ENTRY_T)
    assert p0 + E.LEAD_D + E.LEAD_AIR <= ze + 1e-9 and ze <= p1 - E.LEAD_D - E.LEAD_AIR + 1e-9   # the pair, any way up, inside the port
    assert abs(py) + 0.75 * E.LEAD_D + E.LEAD_AIR <= P.SLOT_OPEN / 2 + 1e-9             # ... and inside the mouth


def test_harness_anchors_follow_the_brackets():
    """harness_anchors() gives each bracket's saddle and port, and they move with a bracket.

    Requirement 69 (adjustable switches keep their wiring)."""
    L = A.layout()
    h = E.harness_anchors(L)
    assert sorted(h) == sorted([f"E{s}-{k.upper().replace('_', '-')}" for s in "SP" for k in E.ORDER])
    moved = E.harness_anchors(L, {"soft_hi": L.switch_z("soft_hi") - 100.0})
    for name, (at, d, kind) in h.items():
        dz = -100.0 if name.endswith("SOFT-HI") else 0.0
        assert moved[name][0] == pytest.approx((at[0], at[1], at[2] + dz)) and moved[name][1:] == (d, kind)


# --- the T-nut the leads lie beside (requirement 69) ------------------------------------------------
def _nut_box(z: float, grow: float = 0.0):
    """The largest nut params.ROLL_IN_TNUT allows, under the slot's lip at height z, `grow` larger all round."""
    ln, wide, thick = P.ROLL_IN_TNUT
    x0 = E.XF + P.SLOT_LIP + 0.3
    return box(x0 - grow, x0 + thick + grow, -wide / 2 - grow, wide / 2 + grow, z - ln / 2 - grow, z + ln / 2 + grow)


def test_the_switch_brackets_nut_is_a_narrow_roll_in_nut_and_the_lanes_clear_it_by_a_millimetre(L, statics):
    """The four brackets take a roll-in spring-leaf nut no larger than params.ROLL_IN_TNUT
    (16 x 12 x 4.8: 80/20's 13091 is 16 x 11.8 x 4.8), not a hammer-head nut, which turns to
    span the cavity. The lead lanes lie against the cavity's side walls and clear the widest
    such nut by 1.0 mm or more; the M5 x 16 threads right through the thickest; the nut the
    machine draws lies inside that envelope; and the nut stays inside its own bracket's
    length, so two brackets close up nut and all.

    Requirement 69 (adjustable switches keep their wiring)."""
    ln, wide, thick = P.ROLL_IN_TNUT
    assert (ln, wide, thick) == (16.0, 12.0, 4.8) and wide <= 12.0
    assert E.LANE_Y - E.LEAD_D - wide / 2 >= 1.0                                          # the pair's inner edge to the nut
    assert P.SLOT_CAVITY_W / 2 - (E.LANE_Y + E.LEAD_D) == pytest.approx(E.LEAD_AIR)       # ... and its outer edge off the wall
    assert E.LANE_Y - E.LEAD_D >= P.SLOT_OPEN / 2 + P.SLOT_HOOK_W + E.LEAD_AIR            # behind a hook
    assert wide < P.SLOT_CAVITY_W - 4 * E.LEAD_D and wide > P.SLOT_OPEN + 2.0             # it bears on both hooks
    assert E.M5_LEN - E.PLATE_T - (P.SLOT_LIP + 0.3) >= thick                             # full thread in the thickest nut
    assert E.M5_LEN - E.PLATE_T <= P.SLOT_DEPTH
    col = statics["column"]
    for k in E.ORDER:
        zr = L.switch_z(k)
        b = E.endstop_bracket(k, zr)
        (f,) = [f for f in b.fasteners if f.size == "M5"]
        envelope = _nut_box(f.head[2])
        drawn = HW.tnut(f)
        assert (drawn & envelope).volume == pytest.approx(drawn.volume, rel=1e-6)
        assert (envelope & col).volume < 1e-6 and (envelope & b).volume < 1e-6          # in the cavity, under the key
        z0, z1 = E.bracket_z(k, zr)
        assert z0 + 0.25 <= f.head[2] - ln / 2 and f.head[2] + ln / 2 <= z1 - 0.25
        ze = E.entry_z(k, zr)                                                            # and short of the lead's way in
        assert abs(f.head[2] - ze) - ln / 2 >= E.LEAD_D + 0.2
    for s in (-1, 1):                                                                    # a lane, every layer of it
        lane = box(E.LANE_DEPTH[0], E.LANE_DEPTH[0] + E.LANE_LEGS * E.LEAD_D, s * E.LANE_Y - E.LEAD_D, s * E.LANE_Y + E.LEAD_D,
                   300.0, 320.0)
        assert (lane & col).volume < 1e-6 and (lane & _nut_box(310.0, 0.99)).volume < 1e-6


def test_a_lane_holds_its_four_layers_and_one_spare_leg_beside_the_widest_nut(statics):
    """Requirement 69. Beside a nut a lane is the only room there is. Four legs lie in it one
    under the other, each pair flat against the cavity's wall; under them the profile's
    diagonal web narrows the cavity, and a fifth leg lies SPARE_IN nearer the nut. Every core
    of the five, as a round wire, keeps LEAD_AIR from the column and a millimetre from the
    widest nut; a sixth leg would stand in the web."""
    col = statics["column"]
    assert E.LANE_LEGS == 4 and E.LANE_ROOM == E.LANE_LEGS + 1 and E.SPARE_IN == pytest.approx(0.2)
    sx, sy = E.SPARE_XY
    assert sx == pytest.approx(E.LAYER_X[-1] + E.LEAD_D) and sy == pytest.approx(E.LANE_Y - E.SPARE_IN)
    assert sy - E.LEAD_D - P.ROLL_IN_TNUT[1] / 2 >= 1.0 - 1e-9                              # the spare leg's inner edge to the nut
    assert sx + E.LEAD_D / 2 <= E.XF + P.SLOT_DEPTH - 1.0
    legs = [(x, E.LANE_Y) for x in E.LAYER_X] + [E.SPARE_XY]

    def core(x: float, y: float):
        return Pos(x, y, 310.0) * Cylinder(E.LEAD_D / 2, 20.0)

    for side in (-1, 1):
        for x, y in legs:
            for half in (-1, 1):
                c = core(x, side * (y + half * E.LEAD_D / 2))
                assert (c & col).volume < 1e-9 and c.distance_to(col) >= E.LEAD_AIR - 0.01, (side, x, y, half)
                assert (c & _nut_box(310.0, 0.99)).volume < 1e-9
        sixth = core(sx + E.LEAD_D, side * (sy + E.LEAD_D / 2))
        assert (sixth & col).volume > 1.0
    assert core(sx, E.LANE_Y + E.LEAD_D / 2).distance_to(col) < E.LEAD_AIR - 0.1         # without SPARE_IN it is too near the web


# --- the leads as they lie (requirements 63, 66, 69) ------------------------------------------------
@pytest.fixture(scope="module")
def cores(L):
    """The two cores of each lead at the layout's setting, as solids."""
    return {f"{k}_{i}": c for k in E.ORDER for i, c in enumerate(E.lead_solids(L, k))}


def test_the_strip_leaves_open_what_strip_gaps_says_and_lies_over_no_lead(L, statics, cores):
    """Requirements 24 and 51. strip_gaps() gives the brackets' own lengths, lowest first, and
    nothing more: each lead is behind a hook before it passes its bracket's end, so the frame
    starts a strip piece SLOT_COVER_GAP past a bracket and no lead crosses the open mouth
    beyond it. No core comes within a millimetre of a piece it fits."""
    from parts import frame
    gaps = E.strip_gaps(L)
    assert gaps == sorted(E.bracket_z(k, L.switch_z(k)) for k in E.ORDER) and len(gaps) == 4
    assert E.strip_gaps(L, {"soft_lo": 300.0})[1] == pytest.approx(E.bracket_z("soft_lo", 300.0))
    g = P.SLOT_COVER_GAP
    pieces = frame.slot_cover_runs(L)["nx"]
    assert len(pieces) == 2 and pieces[0][1] == pytest.approx(gaps[0][0] - g) and pieces[1][0] == pytest.approx(gaps[1][1] + g)
    assert pieces[1][1] == pytest.approx(gaps[2][0] - g)                                 # the lower pair | the long piece | the upper pair
    moved = frame.slot_cover_runs(L, {"soft_lo": 300.0})["nx"]                           # it is re-cut where a bracket goes
    assert any(b == pytest.approx(E.bracket_z("soft_lo", 300.0)[0] - g) for _, b in moved)
    assert any(a == pytest.approx(E.bracket_z("soft_lo", 300.0)[1] + g) for a, _ in moved)
    w, t = P.SLOT_COVER
    cw, proud = P.SLOT_COVER_CAP
    near = sum((box(E.XF - 1.0, E.XF + t + 1.0, -w / 2 - 1.0, w / 2 + 1.0, a - 1.0, b + 1.0) for a, b in pieces[1:]),
               box(E.XF - 1.0, E.XF + t + 1.0, -w / 2 - 1.0, w / 2 + 1.0, pieces[0][0], pieces[0][1] + 1.0))
    strips = statics["slot_covers"] & near
    assert strips.volume == pytest.approx(sum((w * t + cw * proud) * (b - a) for a, b in pieces), rel=1e-6)
    assert [n for n, c in cores.items() if (c & near).volume > 1e-6] == []
    # behind a hook by the bracket's end: in the gap between the bracket and the strip no core lies in the mouth's width
    for k in E.ORDER:
        z0, z1 = E.bracket_z(k, L.switch_z(k))
        d = E.toward(k)
        end = z1 if d > 0 else z0
        for line in E.lead_cores(L, k):
            gap = [q for q in line if 0.0 <= (q[2] - end) * d <= g + 1.0]
            assert len(gap) >= 3 and all(abs(q[1]) - E.LEAD_D / 2 >= P.SLOT_OPEN / 2 for q in gap), k
            first = next(i for i, q in enumerate(line) if q[0] > E.XF)                   # its way in, as far as its lane
            last = next(i for i, q in enumerate(line) if i > first and abs(q[1]) >= E.LANE_Y - E.LEAD_D / 2 - 1e-6)
            inside = [q for q in line[first:last] if abs(q[1]) - E.LEAD_D / 2 < P.SLOT_OPEN / 2]
            assert inside and all((end - q[2]) * d > 0.0 for q in inside), k             # where it is in the mouth, the bracket covers it


def test_no_lead_cuts_the_slots_hook_a_hood_a_strip_a_screw_or_a_t_nut(L, statics, cores):
    """Requirement 63, for the four switch leads from tab to slot foot. Each lead is two cores,
    modelled as they lie. No core overlaps the column, a bracket, a switch, a strip, one of the
    brackets' screws or nuts, or the largest T-nut allowed at any bracket; a core keeps 0.25 mm
    or more from every such nut (the closest is an ESD lead passing its soft bracket's nut)
    and from the column."""
    assert len(cores) == 8
    for c in cores.values():
        assert c.is_valid and 820.0 <= c.volume / (math.pi * (E.LEAD_D / 2) ** 2) <= 860.0   # about 840 mm of core; a soft
                                                                                         # lead's tie is nearer its tabs
    mine = E.assembly_parts(L)
    hw = {f"hw_{n}": v for n, v in HW.parts_for([f for b in E.brackets(L).values() for f in b.fasteners]).items()}
    nuts = {f"nut_{k}": _nut_box(z) for k, z in E.tnut_z(L).items()}
    others = {"column": statics["column"], "slot_covers": statics["slot_covers"]} | mine | hw | nuts
    assert A.clashes(cores, others) == []
    grown = {f"nut_{k}": _nut_box(z, 0.25) for k, z in E.tnut_z(L).items()}
    assert A.clashes(cores, grown) == []
    assert A.clashes(cores, {k: _nut_box(z, 0.35) for k, z in E.tnut_z(L).items()}) != []      # the check can see a near miss
    for n, c in cores.items():                                                           # the column, as close as 0.25
        for dx, dy in ((0.25, 0.0), (-0.25, 0.0), (0.0, 0.25), (0.0, -0.25)):
            assert (Pos(dx, dy, 0) * c & statics["column"]).volume < 1e-3, (n, dx, dy)


def test_no_lead_cuts_another_and_a_leads_two_cores_lie_side_by_side(L, cores):
    """Requirement 63: the four leads lie in the same two lanes and never overlap, each leg in
    its own layer of depth. A lead's own two cores lie side by side: their centre lines are a
    core apart all the way (they are drawn up to 0.08 mm closer where the pair rolls over, most on a soft
    lead, which climbs from its saddle to its port as it crosses the bracket's back)."""
    names = list(cores)
    for i, a in enumerate(names):
        for b in names[i + 1:]:
            v = (cores[a] & cores[b]).volume
            assert v < (0.15 if a[:-2] == b[:-2] else 1e-3), (a, b, v)      # a pair's own: the roll's 0.08, as drawn
    for k in E.ORDER:
        one, two = E.lead_cores(L, k)
        step = max(1, len(one) // 400)
        for i in range(0, len(one), step):
            j = min(len(two) - 1, round(i * len(two) / len(one)))
            near = min(math.dist(one[i], q) for q in two[max(0, j - 60):j + 60])
            assert E.LEAD_D - 0.08 <= near <= E.LEAD_D * 1.45, (k, i, near)


@pytest.mark.parametrize("k", E.ORDER)
def test_each_lead_goes_straight_in_behind_the_hooks_then_to_its_lane_without_a_kink(L, statics, k):
    """Requirement 66 at the port. The piece on the bracket ends at hand_over() heading square
    into the slot; the piece in the slot starts there, goes straight on to X_IN, which is
    behind the hooks by the lead's own width and more, and only then turns to its lane. The
    two pieces are tangent, every corner in the slot has room for LANE_Y, and that is the
    pair's bend or more."""
    zr = L.switch_z(k)
    on = E.lead_on_bracket(k, zr)
    slot = E.lead_in_slot(L, k)
    assert on[-1] == pytest.approx(E.hand_over(k, zr)) and slot[0] == pytest.approx(on[-1])
    assert E._unit(E._sub(on[-1], on[-2])) == pytest.approx((1.0, 0.0, 0.0), abs=1e-9)   # square to the column's face
    assert E._unit(E._sub(slot[1], slot[0])) == pytest.approx((1.0, 0.0, 0.0), abs=1e-9)
    assert slot[1][0] == pytest.approx(E.X_IN) and E.X_IN >= E.XF + P.SLOT_LIP + E.LEAD_D + 0.3
    assert slot[0][0] < E.XF < slot[1][0] and slot[1][1:] == pytest.approx(slot[0][1:])
    assert abs(slot[1][1]) == pytest.approx(E.MOUTH_Y) and slot[1][1] * E.ENTRY_LANE[k] < 0   # on the side away from its lane
    assert slot[2][:2] == pytest.approx((E.X_IN, E.ENTRY_LANE[k] * E.LANE_Y)) and (slot[2][2] - slot[1][2]) * E.toward(k) > 0
    whole = E._rounded(slot, [E.LANE_Y] * len(slot))                                     # raises if a leg is too short for its bends
    assert _kinks(on[-20:] + E._points(whole)[1:]) <= math.degrees(0.5 / E.LANE_Y) + 0.5   # half-millimetre steps round LANE_Y
    assert all(math.dist(q[1], q[3]) == pytest.approx(E.LANE_Y) for q in whole if q[0] == "arc") and E.LANE_Y >= E.LEAD_BEND
    assert all(abs(abs(q[1]) - E.LANE_Y) < 1e-9 for q in slot[2:])                       # from there on, in a lane
    assert all(q[0] in E.LAYER_X or q[0] == pytest.approx(E.X_IN) for q in slot[1:])     # ... and in a layer
    assert E.lead_length(L, k) == pytest.approx(E._length(whole)) and slot[-1][2] == pytest.approx(P.DECK_Z)


def _settings(L):
    """The layout's setting, then each bracket at the bottom, the middle and the top of its
    range, with whatever it pushes."""
    out = [("layout", E.pushed(L))]
    for k in E.ORDER:
        lo, hi = E.bracket_range(L, k)
        out += [(f"{k} low", E.pushed(L, k, lo)), (f"{k} mid", E.pushed(L, k, (lo + hi) / 2)), (f"{k} high", E.pushed(L, k, hi))]
    return out


def _random_settings(L, n: int):
    """n settings with the four brackets anywhere in the free slot, in order, their gaps kept."""
    rng = random.Random(69)
    z0, z1 = E.free_slot(L)
    out = []
    while len(out) < n:
        lows = sorted(rng.uniform(z0, z1 - E.LENGTH) for _ in E.ORDER)
        if all(b - a >= E.LENGTH + g for a, b, g in zip(lows, lows[1:], GAPS)):
            at = {k: lo + (E.S_PIVOT if E.BODY_DIR[k] < 0 else E.S_ROLLER) for k, lo in zip(E.ORDER, lows)}
            out.append((f"random {len(out)}", at))
    return out


def test_every_lead_has_slack_for_its_brackets_whole_range_and_lies_under_the_strip(L, statics):
    """Requirement 69. All four leads are cut alike. At the layout's setting, with each bracket
    at either end and the middle of its range, and at 200 other settings picked at random
    over the whole slot, every lead has a lay: it sets off toward mid-travel, and what the
    setting leaves over lies as a loop (a lower lead), a fold (an upper lead) or a turn and a
    fold; every turn is a half circle of LANE_Y between the two lanes, clear of every
    bracket's T-nut and of every lead's way in, inside the free slot; no more turns overlap
    than there are layers that can turn; no lane holds more than LANE_ROOM legs; and the
    waypoints add up to the cut length."""
    z0, z1 = E.free_slot(L)
    foot = P.DECK_Z
    cut = E.lead_slot_length(L)
    e = E._entry()
    assert cut == pytest.approx(e["length"] - e["reach"] + (z1 - E.LENGTH + E.ENTRY_T - foot) + 2 * E.TURN + 2 * E.FOLD_MIN
                                + E._cross_extra())
    assert E.TURN == pytest.approx(math.pi * E.LANE_Y) and 4.0 <= E._cross_extra() <= 6.0
    for label, at in _settings(L) + _random_settings(L, 200):
        routes = E.lead_routes(L, at)
        busy = E._corridor(at)
        bands, legs = [], []
        for k in E.ORDER:
            r = routes[k]
            assert r is not None, (label, k)
            assert r["slack"] >= 2 * E.TURN + 2 * E.FOLD_MIN - 1e-6, (label, k)          # it always reaches, with a fold in hand
            assert len(r["turns"]) in ((1, 3) if E.toward(k) > 0 else (2,)) and r["top"] <= z1 + 1e-6
            assert (r["cross"] is not None) == (k == "esd_hi")
            mine = [E._turn_band(z, d) for z, d in r["turns"]] + ([(r["cross"] - E.CROSS_RUN, r["cross"])] if r["cross"] else [])
            for a, b in mine:
                assert foot + E.FOOT_ROOM <= a and b <= z1, (label, k)
                assert all(b + E.LEAD_AIR <= p or q + E.LEAD_AIR <= a for p, q in busy), (label, k, a, b)
            bands += mine
            # the waypoints: the turns where the route says, and nothing left loose
            pts = E.lead_in_slot(L, k, at)
            assert pts[0] == pytest.approx(E.hand_over(k, at[k])) and pts[-1][1:] == pytest.approx((E.LANE_Y, foot))
            assert E.lead_length(L, k, at) == pytest.approx(cut, abs=2.5), (label, k)
            tops = sorted(q[2] for q, n in zip(pts[2:], pts[3:]) if abs(q[1] - n[1]) > 1.0 and abs(q[2] - n[2]) < 1e-9)
            assert tops == pytest.approx(sorted(z + d * E.LANE_Y for z, d in r["turns"])), (label, k)
            legs += r["legs"]
        edges = sorted({z for band in bands for z in band})                              # turns one behind the other, two at most
        for a, b in zip(edges, edges[1:]):
            assert sum(1 for p, q in bands if p < (a + b) / 2 < q) <= len(E.TURN_LAYERS), (label, a, b)
        cuts = sorted({z for _, a, b in legs for z in (a, b)})
        for a, b in zip(cuts, cuts[1:]):
            for lane in ("front", "rear"):
                n = sum(1 for ln, p, q in legs if ln == lane and p < (a + b) / 2 < q)
                assert n <= E.LANE_ROOM, (label, lane, a, b, n)
    # the lanes are in the slot's cavity, behind the hooks, under the strip; only the deep layers pass under the hooks
    col = statics["column"]
    x0, x1 = E.LANE_DEPTH
    assert E.LANE_LEGS * E.LEAD_D <= x1 - x0 and E.LANE_LEGS == len(E.ORDER) == len(E.LAYER_X)
    assert E.TURN_LAYERS == (2, 3) and E.X_IN == E.LAYER_X[-1]
    assert all(E.LAYER_X[i] - E.LEAD_D / 2 >= E.XF + P.SLOT_LIP + E.LEAD_AIR for i in E.TURN_LAYERS)
    for s in (-1, 1):
        lane = box(x0, x1, s * E.LANE_Y - E.LEAD_D, s * E.LANE_Y + E.LEAD_D, 300.0, 310.0)
        assert (lane & col).volume < 1e-6
        assert abs(s * E.LANE_Y) - E.LEAD_D >= P.SLOT_OPEN / 2 + 1.0                     # behind a hook: the strip closes the mouth
    assert x0 >= E.XF + P.SLOT_SKIN and x1 <= E.XF + P.SLOT_DEPTH - 1.0
    assert P.SLOT_LIP - E.KEY_D >= 1.0                                                   # a turn passes under the brackets' keys


def test_the_layouts_setting_lays_the_lower_leads_as_loops_and_the_upper_ones_as_folds(L):
    """The lay at the layout's setting: the lower pair go up the front lane, make one turn and
    come down the rear lane; the upper soft lead folds in the rear lane under its bracket; the
    upper ESD lead folds in the front lane below that, and crosses to the rear lane in the
    clear slot under the lowest bracket. Lowering an upper bracket lengthens its fold.

    Requirements 63 (the harness is part of the model) and 69 (adjustable switches keep their
    wiring)."""
    r = E.lead_routes(L)
    for k in ("esd_lo", "soft_lo"):
        assert len(r[k]["turns"]) == 1 and r[k]["turns"][0][1] == +1
        assert [ln for ln, _, _ in r[k]["legs"]] == ["front", "rear"]
        assert r[k]["top"] < E.bracket_z("soft_hi", L.switch_z("soft_hi"))[0]            # under the strip between the pairs
    assert [ln for ln, _, _ in r["soft_hi"]["legs"]] == ["rear", "front", "rear"]
    assert [ln for ln, _, _ in r["esd_hi"]["legs"]] == ["front", "rear", "front", "rear"]
    for k in ("soft_hi", "esd_hi"):
        assert [d for _, d in r[k]["turns"]] == [-1, +1]
        assert r[k]["top"] == pytest.approx(E.entry_z(k, L.switch_z(k)))
        assert r[k]["turns"][1][0] + E.TURN_OUT <= E.bracket_z("soft_hi", L.switch_z("soft_hi"))[0]   # below both brackets
    assert r["esd_hi"]["turns"][1][0] + E.TURN_OUT < r["soft_hi"]["turns"][0][0] - E.TURN_OUT        # one fold under the other
    fold = r["esd_hi"]["turns"][1][0] - r["esd_hi"]["turns"][0][0]
    assert E.FOLD_MIN <= fold < E.FOLD_MIN + E.STEP                                                 # the shortest fold there is
    assert r["esd_hi"]["cross"] < E.bracket_z("esd_lo", L.switch_z("esd_lo"))[0] and r["esd_hi"]["cross"] - E.CROSS_RUN >= P.DECK_Z + E.FOOT_ROOM
    low = E.lead_routes(L, E.pushed(L, "soft_hi", L.switch_z("soft_hi") - 300.0))
    assert len(low["soft_hi"]["turns"]) == 2 and low["soft_hi"]["slack"] == pytest.approx(r["soft_hi"]["slack"] + 300.0)
    assert low["soft_hi"]["turns"][1][0] - low["soft_hi"]["turns"][0][0] == pytest.approx(
        r["soft_hi"]["turns"][1][0] - r["soft_hi"]["turns"][0][0] + 150.0)


def test_the_switch_clamp_screws_are_the_ones_whose_nuts_are_bought_black(L):
    """Requirement 50. Each bracket shows two M2 nuts from behind the machine, in traps in its
    wall's back face. is_switch_screw() picks out exactly those eight screws, so the assembly
    can draw their nuts black and the buy list can say so."""
    fs = [f for b in E.brackets(L).values() for f in b.fasteners]
    black = [f for f in fs if E.is_switch_screw(f)]
    assert len(black) == 8 and all(f.size == "M2" and f.nut_at is not None and f.bench for f in black)
    assert [f for f in fs if f.size == "M5" and E.is_switch_screw(f)] == []
    other = HW.Fastener("M2", VC.jack_axis(), (0, 1, 0), 16.0, nut_at=10.0)
    assert not E.is_switch_screw(other)                                                  # an M2 x 16 in the plinth is not
    for f in black:                                                                      # the nut's face is flush in the wall's back
        assert HW.hexnut(f).bounding_box().max.Y <= E.WALL_Y1 + 1e-6
