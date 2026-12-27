"""Requirement 20: everything that is fitted can be fitted, in the order the machine is built.

The order is buildorder's: the steps the README's "Assembly order" and the build guide are written
from. tools/accesscheck.py reads the order the parts reach the machine in from it
(buildorder.machine_order) and checks every fastener and every tie station against it: a nut
reaches its trap past its own part and the parts already on; a driver reaches every head; a T-nut
drops into a mouth that is still open; a hammer nut drops in and turns at every site where it is
placed blind, and lies across a switch lead under each switch bracket, which takes the roll-in nut;
a tie threads through its saddle. Here the whole machine is run through it once, and the steps are
held to what it finds: the order names every part and agrees with every screw's own `before`, a nut
or a T-nut whose way a later part covers goes in at a step before that part's, and the screws the
one named rule (KEY_NOT_HEAD) passes are the ones a bench step puts in.
"""

import io

import pytest

import assembly as A
import buildorder as B
import hardware as HW
from guide import resolve as R
from tools import accesscheck as AC

NEAR = 0.006                  # an access row gives a point to 0.01 mm: the screw it is about lies this near, on every axis
NUT_KINDS = ("nuts", "black_nuts")


@pytest.fixture(scope="module")
def machine():
    L = A.layout()
    return A.static_parts(L) | A.moving_parts((L.soft_lo + L.soft_hi) / 2)


@pytest.fixture(scope="module")
def access():
    return AC.run(log=io.StringIO())


class Fitted:
    """The step that puts in each bought part of the screw an access row is about."""

    def __init__(self, L):
        at = R.placed(L)
        lift = (L.soft_lo + L.soft_hi) / 2                # the access run has the carriage at mid travel; the model lists its screws at zero
        carriage = A._moving_at_zero()
        self.solids = [(s, at[s], lift if s.lister in carriage else 0.0) for s in R.fasteners(L)]

    def _of(self, row, point: str, kinds: tuple[str, ...]) -> list[tuple[R.Solid, B.Step]]:
        """The solids of `kinds` of the one screw whose `point` (its head, or its entry into a slot) is the row's."""
        found = [(s, step) for s, step, lift in self.solids
                 if s.kind in kinds and s.fastener.size == row["size"] and list(s.fastener.dir) == row["dir"]
                 and all(abs(p + (lift if i == 2 else 0.0) - w) < NEAR
                         for i, (p, w) in enumerate(zip(getattr(s.fastener, point), row[point], strict=True)))]
        assert len({s.screw for s, _ in found}) == 1, row
        return found

    def screw(self, row) -> tuple[R.Solid, B.Step]:
        """A driver row's screw (not the washer under its head) and the step that puts it in."""
        (found,) = [(s, step) for s, step in self._of(row, "head", ("screws",)) if s.record == HW.record_id(s.fastener)]
        return found

    def nut(self, row) -> B.Step:
        """The step that puts a nut row's nut in its trap: the first of its screw's nuts (a knob bolt has a second,
        on its tip)."""
        return self._of(row, "head", NUT_KINDS)[0][1]

    def tnut(self, row) -> tuple[R.Solid, B.Step]:
        """A T-nut row's nut and the step that puts it in its slot."""
        (found,) = self._of(row, "entry", ("tnuts",))
        return found

    def screws(self, key: str) -> set[tuple[str, str]]:
        """(the part that lists it, its size) of every screw a step puts in."""
        return {(s.lister, s.fastener.size) for s, step, _ in self.solids
                if step.key == key and s.record == HW.record_id(s.fastener)}


@pytest.fixture(scope="module")
def fitted(L):
    return Fitted(L)


def _failed(rows):
    return [{k: v for k, v in r.items() if k != "all_ways"} for r in rows if r["fail"]]


def _meets(cover: str, part: str) -> B.Step:
    """The step from which `cover` stands in front of `part`: the one that fits it, where the two are parts of one
    body; otherwise the one that puts its body on the machine."""
    return B.fitted_at(cover) if B.root(cover) == B.root(part) else B.mounted_at(cover)


def _late(step: B.Step, covers: dict[str, B.Step]) -> list[tuple[str, str, str]]:
    """(the step, a covering part, that part's step) for every cover that is there no later than `step`."""
    return [(step.key, cover, at.key) for cover, at in covers.items() if B.rank(step.key) >= B.rank(at.key)]


# --- the order names the whole machine, and the screws agree with it ----------------------------
def test_the_build_order_names_every_part_of_the_machine_once(machine):
    """Requirement 20 (reach, in the order it is built)."""
    assert sorted(B.machine_order()) == sorted(machine)


def test_a_part_a_screw_is_fitted_before_goes_on_after_the_screws_own(machine):
    """A screw's `before` excuses the parts it names from its driver's way. A name stands for
    every part whose name ends with it (both grips have a knob), so each name must be a part,
    and one of the parts it stands for must go on later than the screw's own.

    Requirement 20 (reach, in the order it is built)."""
    order = AC.arrival()
    wrong, stale = [], []
    for owner, p in machine.items():
        for f in getattr(p, "fasteners", []):
            if f.bench:
                continue
            for b in f.before:
                covered = [k for k in machine if AC._covers(k, (b,))]
                stale += [(owner, b)] if not covered else []
                wrong += [(owner, b)] if covered and not any(AC.on_before(owner, k, order) for k in covered) else []
    assert stale == []
    assert wrong == []


# --- the machine ---------------------------------------------------------------------------------
def test_every_nut_reaches_its_trap(access):
    """Along its trap's own way in, clear of the part the trap is in and of every part that is on
    the machine before that part.

    Requirement 20 (reach, in the order it is built)."""
    assert _failed(access["nuts"]) == []
    assert len(access["nuts"]) >= 60


# The parts that hold a nut whose way in is covered by a part fitted later: such a nut goes in first.
NUTS_FIRST = {"carriage_plate", "idler_bracket", "motor_bracket", "tray_rl", "upper_grip"}


def test_no_nut_goes_in_after_a_part_that_covers_its_way(access, fitted):
    """A nut whose way in a later part covers is put in at a step before the one from which that part
    stands in front of its trap. The parts that hold such nuts are these, and no others.

    Requirement 20 (reach, in the order it is built)."""
    covered = [r for r in access["nuts"] if r["covered_later_mm3"]]
    late = [x for r in covered for x in _late(fitted.nut(r), {c: _meets(c, r["host"]) for c in r["covered_later_mm3"]})]
    assert sorted(set(late)) == []
    assert {r["host"] for r in covered} == NUTS_FIRST


def test_every_screw_can_be_driven(access):
    """A shaft of the head's diameter, DRIVER_L long, reaches every head past the parts that are
    on when the screw is fitted; or the screw is one KEY_NOT_HEAD passes.

    Requirement 20 (reach, in the order it is built)."""
    assert _failed(access["drivers"]) == []
    assert len(access["drivers"]) >= 150


# The screws KEY_NOT_HEAD passes: a wall stands over each head with a port for the key, and the screw has its own
# length of room in front of its seat. (the part that lists it, its size) -> the step that puts it in.
KEYED = {
    ("cell_plate", "M5"): "cell-on-saddle",
    ("endstop_esd_hi", "M5"): "bracket-screws",
    ("endstop_esd_lo", "M5"): "bracket-screws",
    ("endstop_soft_hi", "M5"): "bracket-screws",
    ("endstop_soft_lo", "M5"): "bracket-screws",
}


def test_the_screws_driven_by_a_key_past_a_wall_are_the_ones_a_bench_step_puts_in(access, fitted):
    """KEY_NOT_HEAD passes a screw whose head-sized driver is blocked when its key is clear and
    the screw has room to come in along its axis. Those screws are these, and no others. Each is
    put in by its step, on the bench, and that step puts in no screw of another kind. One that
    holds its own part to the frame is in its hole before anything is fitted to that part:
    afterwards only its key reaches it.

    Requirement 20 (reach, in the order it is built)."""
    keyed = [(r, *fitted.screw(r)) for r in access["drivers"] if r["rule"] and not r["fail"]]
    assert {(r["part"], r["size"]): step.key for r, _, step in keyed} == KEYED
    for key in set(KEYED.values()):
        assert B.step(key).bench, key
        assert fitted.screws(key) == {k for k, at in KEYED.items() if at == key}, key
    own = {s.lister: step for _, s, step in keyed if s.owner == s.lister}
    assert sorted(own) == sorted(part for (part, _), key in KEYED.items() if key == "bracket-screws")
    riders = {part: [n for n, onto in B.rides_on().items() if onto == part] for part in own}
    assert all(riders.values()), riders
    assert [x for part, step in own.items() for x in _late(step, {n: B.fitted_at(n) for n in riders[part]})] == []


def test_every_tnut_drops_into_an_open_mouth(access):
    """Requirement 20 (reach, in the order it is built)."""
    assert _failed(access["tnuts"]) == []
    assert len(access["tnuts"]) >= 75


def test_no_tnut_goes_in_after_a_part_that_covers_its_mouth(access, fitted):
    """A T-nut is put in at a step before the one that mounts any part that covers its mouth, and a
    T-nut of an extrusion whose slots are all loaded before one part closes them (SLOTS_LOADED)
    before that part's. The one cover that may come at the T-nut's own step is a part that reaches the
    machine on the part the T-nut holds (the carriage, on the rail): that step sets the nut, then fits
    the part onto it.

    Requirement 20 (reach, in the order it is built)."""
    late = []
    for r in access["tnuts"]:
        nut, step = fitted.tnut(r)
        covers = {k for k, v in r["covered_later_mm3"].items() if v > AC.FLAG_MM3 or v < 0}
        covers |= {AC.SLOTS_LOADED[r["extrusion"]]} if r["extrusion"] in AC.SLOTS_LOADED else set()
        rides = {c for c in covers if c != nut.owner and B.root(c) == nut.owner}
        late += _late(step, {c: B.mounted_at(c) for c in covers - rides})
        late += [(step.key, c, B.mounted_at(c).key) for c in rides if B.rank(step.key) > B.rank(B.mounted_at(c).key)]
    assert sorted(set(late)) == []


def test_a_hammer_nut_goes_in_at_every_blind_site_and_fouls_a_lead_under_each_switch_bracket(access):
    """At the trays' twelve frame screws and the frame bond, where the nut is set before the
    skeleton goes in, the hammer nut (params.TNUT) the site is drawn with drops into an open mouth
    lengthwise and turns under the lip clear of its cavity, every part on then and every T-nut.
    Under the four switch brackets a hammer nut goes in and turns too, but turned it lies across a
    switch lead in the slot beside it: at the lower three as they are drawn, and at the upper ESD
    bracket once it is set lower than drawn, at the middle and the bottom of its range. Those
    four are drawn with the roll-in nut.

    Requirements 20 (reach, in the order it is built) and 69 (adjustable switches keep their wiring)."""
    rows = access["hammer"]
    assert len(rows) == 17
    takes = sorted(r["part"] for r in rows if not r["fail"])
    assert takes == sorted(["tray_rl"] + [f"tray_{q}" for q in ("fl", "fr", "rl", "rr") for _ in range(3)])
    assert {r["drawn"] for r in rows if not r["fail"]} == {"tnut_m5_hammer"}
    assert {r["drawn"] for r in rows if r["fail"]} == {"tnut_m5_roll_in"}
    for r in rows:
        assert r["drop_covered_by_mm3"] == {} and r["turn_hits_mm3"] == {}, r["part"]
        assert r["turn_past_extrusion_mm"] == [] and r["tnuts_hit_mm3"] == {}, r["part"]
    leads = {r["part"]: sorted(r["cables_hit_mm3"]) for r in rows if r["fail"]}
    assert leads == {"endstop_esd_lo": ["cable_w5a", "cable_w5b", "cable_w5d"], "endstop_soft_lo": ["cable_w5a", "cable_w5b"],
                     "endstop_soft_hi": ["cable_w5d"], "endstop_esd_hi": []}
    ranged = {r["part"]: sorted(r["range_leads_hit_mm3"]) for r in rows if r["range_leads_hit_mm3"]}
    assert ranged == {f"endstop_{k}": ["high", "low", "mid"] for k in ("esd_lo", "soft_lo", "soft_hi")} | {
        "endstop_esd_hi": ["low", "mid"]}
    hi = next(r for r in rows if r["part"] == "endstop_esd_hi")["range_leads_hit_mm3"]
    assert sorted(hi["low"]) == [f"lead of endstop_{k}" for k in ("esd_hi", "esd_lo", "soft_hi", "soft_lo")]


def test_every_tie_can_be_threaded(access):
    """Requirements 20 (reach, in the order it is built) and 64 (strain relief at every end)."""
    assert _failed(access["ties"]) == []
    assert len(access["ties"]) >= 58


# --- the checker, on made-up parts -----------------------------------------------------------------
def test_the_checker_tells_its_calibration_cases_apart():
    """A clear trap passes and one with a bar across its mouth does not. KEY_NOT_HEAD: a screw
    behind a key port passes when it has its own length of room in front of its seat, and the
    near case, a port so low that it has not, does not.

    Requirement 20 (reach, in the order it is built)."""
    out = AC.selftest(log=io.StringIO())
    assert out["nut_clear"] <= AC.FLAG_MM3 < out["nut_barred"]
    assert out["driver_open"] == {"head_blocked": False, "key_rule": None}
    assert out["driver_port"] == {"head_blocked": True, "key_rule": True}
    assert out["driver_low_port"] == {"head_blocked": True, "key_rule": False}
