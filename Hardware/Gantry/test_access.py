"""Requirement 20: everything that is fitted can be fitted, in the order the README builds the
machine.

tools/accesscheck.py holds that order as data (BUILD_ORDER: each part under the README step that
puts it on) and checks every fastener and every tie station against it: a nut reaches its trap
past its own part and the parts already on; a driver reaches every head; a T-nut drops into a
mouth that is still open; a hammer nut drops in and turns at every site where it is placed blind,
and lies across a switch lead under each switch bracket, which takes the roll-in nut; a tie
threads through its saddle. Here the whole
machine is run through it once, the order is held to the README and to every screw's own
`before`, and the one named rule (KEY_NOT_HEAD) is held to the screws it passes.
"""

import io
import re
import sys
from pathlib import Path

import pytest

import assembly as A

sys.path.insert(0, str(Path(__file__).resolve().parent / "tools"))
import accesscheck as AC  # noqa: E402

README = (Path(__file__).resolve().parent / "README.md").read_text()


@pytest.fixture(scope="module")
def machine():
    L = A.layout()
    return A.static_parts(L) | A.moving_parts((L.soft_lo + L.soft_hi) / 2)


@pytest.fixture(scope="module")
def access():
    return AC.run(log=io.StringIO())


def _failed(rows):
    return [{k: v for k, v in r.items() if k != "all_ways"} for r in rows if r["fail"]]


# --- the order is the README's, and the screws agree with it -----------------------------------
def _readme_steps() -> list[str]:
    """The labels of the README's assembly steps, in order: "4", "5", "5.1", ..."""
    text = README.split("## Assembly order")[1].split("\n## ")[0]
    steps, top = [], ""
    for line in text.splitlines():
        m = re.match(r"^(\s*)(\d+)\. ", line)
        if m and not m.group(1):
            top = m.group(2)
            steps.append(top)
        elif m:
            steps.append(f"{top}.{m.group(2)}")
    return steps


def test_the_build_order_names_every_part_of_the_machine_once(machine):
    """Requirement 20 (reach, in the order it is built)."""
    named = [n for _, names in AC.BUILD_ORDER for n in names]
    assert sorted(named) == sorted(machine)


def test_the_build_order_follows_the_readmes_steps():
    """Requirement 20 (reach, in the order it is built)."""
    steps = _readme_steps()
    mine = [s for s, _ in AC.BUILD_ORDER]
    assert [s for s in mine if s not in steps] == []
    assert mine == sorted(mine, key=steps.index)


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


# A nut whose way in is covered by a part fitted later goes in first. The README says so at the step that fits its host:
# host (or the start of its name) -> the words of that step.
NUTS_FIRST = {
    "carriage_plate": "drop a blackened square M6 nut into the square trap in the back wall, from the channel",
    "idler_bracket": "Push five M3 nuts into the arms: four from inside the coupler bay, one into the pocket in the rear arm's end",
    "motor_bracket": "Three kinds of nut go into the bracket now, because the motor plate closes their ways in",
    "tray_rl": "nuts into the four Edge bosses and the wall pads",
    "upper_grip": "drop a blackened square M6 nut into the square trap in the back wall, from the channel",
}


def test_the_readme_says_which_nuts_go_in_before_a_later_part_covers_them(access):
    """Requirement 20 (reach, in the order it is built)."""
    covered = sorted({r["host"] for r in access["nuts"] if r["covered_later_mm3"]})
    assert [h for h in covered if not any(h.startswith(k) for k in NUTS_FIRST)] == []
    assert [k for k in NUTS_FIRST if not any(h.startswith(k) for h in covered)] == []        # nothing stale
    assert [k for k, words in NUTS_FIRST.items() if words not in README] == []


def test_every_screw_can_be_driven(access):
    """A shaft of the head's diameter, DRIVER_L long, reaches every head past the parts that are
    on when the screw is fitted; or the screw is one KEY_NOT_HEAD passes.

    Requirement 20 (reach, in the order it is built)."""
    assert _failed(access["drivers"]) == []
    assert len(access["drivers"]) >= 150


# The screws KEY_NOT_HEAD passes: a wall stands over each head with a port for the key, and the screw has its own
# length of room in front of its seat. (its part, its size) -> the README's words for it.
KEYED = {
    ("cell_plate", "M5"): "Screw the cell to the saddle: two countersunk M5 × 16 from above",
    ("endstop_esd_hi", "M5"): "Put each bracket's M5 × 16 into its hole in the plate first, from inside the hood",
    ("endstop_esd_lo", "M5"): "Put each bracket's M5 × 16 into its hole in the plate first, from inside the hood",
    ("endstop_soft_hi", "M5"): "Put each bracket's M5 × 16 into its hole in the plate first, from inside the hood",
    ("endstop_soft_lo", "M5"): "Put each bracket's M5 × 16 into its hole in the plate first, from inside the hood",
}


def test_the_screws_driven_by_a_key_past_a_wall_are_the_ones_the_readme_fits_that_way(access):
    """KEY_NOT_HEAD passes a screw whose head-sized driver is blocked when its key is clear and
    the screw has room to come in along its axis. Those screws are these, and no others.

    Requirement 20 (reach, in the order it is built)."""
    keyed = sorted({(r["part"], r["size"]) for r in access["drivers"] if r["rule"] and not r["fail"]})
    assert keyed == sorted(KEYED)
    assert [k for k, words in KEYED.items() if words not in README] == []


def test_every_tnut_drops_into_an_open_mouth(access):
    """Requirement 20 (reach, in the order it is built)."""
    assert _failed(access["tnuts"]) == []
    assert len(access["tnuts"]) >= 75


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
