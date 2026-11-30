"""Requirement 20: everything that is fitted can be fitted, in the order the README builds the
machine.

tools/accesscheck.py holds that order as data (BUILD_ORDER: each part under the README step that
puts it on) and checks every fastener and every tie station against it: a nut reaches its trap
past its own part and the parts already on; a driver reaches every head; a T-nut drops into a
mouth that is still open; a tie threads through its saddle. Here the whole machine is run
through it once, the order is held to the README and to every screw's own `before`, and the one
named rule (KEY_NOT_HEAD) is held to the screws it passes. The NavKey's four screws stand square
to the console's bevel, on no machine axis: they are checked like every other.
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
    named = [n for _, names in AC.BUILD_ORDER for n in names]
    assert sorted(named) == sorted(machine)


def test_the_build_order_follows_the_readmes_steps():
    steps = _readme_steps()
    mine = [s for s, _ in AC.BUILD_ORDER]
    assert [s for s in mine if s not in steps] == []
    assert mine == sorted(mine, key=steps.index)


def test_a_part_a_screw_is_fitted_before_goes_on_after_the_screws_own(machine):
    """A screw's `before` excuses the parts it names from its driver's way. A name stands for
    every part whose name ends with it (both grips have a knob), so each name must be a part,
    and one of the parts it stands for must go on later than the screw's own."""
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
    the machine before that part."""
    assert _failed(access["nuts"]) == []
    assert len(access["nuts"]) >= 60


# A nut whose way in is covered by a part fitted later goes in first. The README says so at the step that fits its host:
# host (or the start of its name) -> the words of that step.
NUTS_FIRST = {
    "carriage_plate": "drop a blackened square M6 nut into the square trap in the back wall, from the channel",
    "idler_bracket": "Push five M3 nuts into the arms: four from inside the coupler bay, one into the pocket in the rear arm's end",
    "motor_bracket": "Three kinds of nut go into the bracket now, because the motor plate closes their ways in",
    "tray_fr": "first lay each of the four M2 nuts flat in the groove beside its boss and slide it under the boss",
    "tray_rl": "nuts into the four Edge bosses and the wall pads",
    "upper_grip": "drop a blackened square M6 nut into the square trap in the back wall, from the channel",
}


def test_the_readme_says_which_nuts_go_in_before_a_later_part_covers_them(access):
    covered = sorted({r["host"] for r in access["nuts"] if r["covered_later_mm3"]})
    assert [h for h in covered if not any(h.startswith(k) for k in NUTS_FIRST)] == []
    assert [k for k in NUTS_FIRST if not any(h.startswith(k) for h in covered)] == []        # nothing stale
    assert [k for k, words in NUTS_FIRST.items() if words not in README] == []


def test_every_screw_can_be_driven(access):
    """A shaft of the head's diameter, DRIVER_L long, reaches every head past the parts that are
    on when the screw is fitted; or the screw is one KEY_NOT_HEAD passes."""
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
    the screw has room to come in along its axis. Those screws are these, and no others."""
    keyed = sorted({(r["part"], r["size"]) for r in access["drivers"] if r["rule"] and not r["fail"]})
    assert keyed == sorted(KEYED)
    assert [k for k, words in KEYED.items() if words not in README] == []


def test_the_navkeys_screws_on_the_bevel_are_checked(access):
    """Four M2 screws square to the bevel, each with a nut slid into a side slot: every one has
    its nut's way in and its driver's way checked, along a direction that is no machine axis."""
    nuts = [r for r in access["nuts"] if r["part"] == "navkey"]
    drivers = [r for r in access["drivers"] if r["part"] == "navkey"]
    assert len(nuts) == 4 and len(drivers) == 4
    assert all(r["size"] == "M2" and r["side_nut"] and r["host"].startswith("tray_f") for r in nuts)
    assert all(sorted(abs(round(v, 3)) for v in r["dir"]) == [0.0, 0.707, 0.707] for r in nuts + drivers)


def test_every_tnut_drops_into_an_open_mouth(access):
    assert _failed(access["tnuts"]) == []
    assert len(access["tnuts"]) >= 75


def test_every_tie_can_be_threaded(access):
    assert _failed(access["ties"]) == []
    assert len(access["ties"]) >= 58


# --- the checker, on made-up parts -----------------------------------------------------------------
def test_the_checker_tells_its_calibration_cases_apart():
    """A clear trap passes and one with a bar across its mouth does not. KEY_NOT_HEAD: a screw
    behind a key port passes when it has its own length of room in front of its seat, and the
    near case, a port so low that it has not, does not. A screw leant 45 degrees with its nut in a
    side slot: the nut slides in along the slot, a bar across the slot stops it, and a plate
    over the head stops the driver."""
    out = AC.selftest(log=io.StringIO())
    assert out["nut_clear"] <= AC.FLAG_MM3 < out["nut_barred"]
    assert out["driver_open"] == {"head_blocked": False, "key_rule": None}
    assert out["driver_port"] == {"head_blocked": True, "key_rule": True}
    assert out["driver_low_port"] == {"head_blocked": True, "key_rule": False}
    assert out["bevel_clear"] == {"nut": 0, "head_blocked": False}
    assert out["bevel_barred"]["nut"] > AC.FLAG_MM3 and not out["bevel_barred"]["head_blocked"]
    assert out["bevel_plated"] == {"nut": 0, "head_blocked": True}
