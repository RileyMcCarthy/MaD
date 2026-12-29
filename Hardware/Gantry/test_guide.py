"""The build guide (guide/): what the build's steps (buildorder) mean against the model, and the site built from it.

The facts hold buildorder's chapters and steps and the README carries them; every part of the model is fitted by
one step and every screw, nut and T-nut is put in by the one step whose pick selects it, when what it goes into is
there; every cable is made once and laid before it is closed in; the counts of the steps add up to the model's;
every node of the 3D model goes on along a way that was tried against the model, and every step is seen from a
side its parts go on from.

The site gives each chapter a page with one card and one 3D stage per step. A card lists what its step fits, a
stage plays its step's parts in the order they are fitted, the first page lists every part with the cards that
use it, and "Before you start" is a checklist that leads to the pages for buying, printing and the tools.
Each part is ordered from its one seller in that seller's units with the buy list's totals, the workshop
is kept out of both, Amazon is only ever a search, and no link of the site is broken.

The site build needs GitBuilding (guide/requirements.txt; GITBUILDING names the executable): without it those
tests are skipped. three.js is not needed here: stand-in files take its place.
"""

import csv
import io
import json
import os
import re
import shutil
import subprocess
from collections import Counter, defaultdict
from dataclasses import replace
from html import unescape
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

GANTRY = Path(__file__).resolve().parent
README = GANTRY / "README.md"

import pytest

import numpy as np
import trimesh

import assembly as A
import buildorder as B
import hardware as HW
import harness
import params as P
import sourcing as S
import viewer_export as VE
from guide import build as GB
from guide import facts as GF
from guide import fit as FIT
from guide import resolve as R
from parts import endstops, frame
from parts import plinth as PL
from tools import accesscheck as AC
from tools import release

CABLE_COVER = "cable_cover"
STRUCTURE = ("fits", "on", "make", "lay", "ends", "ties", "uses", "shows")     # what a step holds beside its words and picks
ACTS = ("tnuts", "nuts", "parts", "screws", "cables")                          # the order a stage plays its own nodes in
SIDE_ON = 1e-6                # a view looks from a side when it looks this much along it
TIE = "tie_100"               # the record of the tie a step closes at a station
# What "Before you start" lists, in order: (its key, the page its one link opens).
TODO = (("order", "buy.html"), ("boards", f"buy.html#{GB.BOARDS}"), ("print", "print.html"), ("tools", "tools.html"))


@pytest.fixture(scope="module")
def collected(L):
    return GF.collect(L)


@pytest.fixture(scope="module")
def hardware(collected):
    return collected[1]


@pytest.fixture(scope="module")
def meshes(collected, L):
    """The model's meshes as the guide takes them, the Edge board as the boxes round its solids (its mesh alone
    takes minutes)."""
    return GF.meshes(*collected, L, boxed=GF.THINNED)


@pytest.fixture(scope="module")
def solids(meshes):
    return FIT.Solids(meshes)


@pytest.fixture(scope="module")
def facts(collected, meshes):
    FIT.add(collected[0], meshes, collected[1])
    return collected[0]


@pytest.fixture(scope="module")
def by_name(facts):
    return {n["name"]: n for n in facts["nodes"]}


@pytest.fixture(scope="module")
def placed(L):
    """{each screw, nut, T-nut and washer of the model: the step whose pick puts it in}."""
    return R.placed(L)


@pytest.fixture(scope="module")
def screws(placed):
    """{each screw of the model (not the washer under its head, its nut or its T-nut): the step that puts it in}."""
    return {s: step for s, step in placed.items() if s.record == HW.record_id(s.fastener)}


@pytest.fixture(scope="module")
def model_nodes(L):
    return set(A.static_parts(L)) | set(A._moving_at_zero()) | {r.part for r in harness.RUNS} | {GF.BELT}


def _is_part(n: dict) -> bool:
    return "hw" not in n and not n["run"]


def _between(text: str, tag: str) -> str:
    a, b = f"<!-- {tag}:begin -->", f"<!-- {tag}:end -->"
    assert a in text and b in text, tag
    return text.split(a)[1].split(b)[0].strip()


def _there(step: B.Step, part: str) -> bool:
    """A part is there for a step to put something into: on the machine by then or, for bench work, one of the
    parts fixed together on that bench by then."""
    if step.bench:
        return part in FIT.joined(B.rides_on(), [*step.on, *step.fits],
                                  lambda rider: B.rank(B.fitted_at(rider).key) <= B.rank(step.key))
    return B.rank(B.mounted_at(part).key) <= B.rank(step.key)


def _stands_by(part: str, other: str) -> B.Step:
    """The step from which `part` stands beside `other`: the one that fits it, where the two are parts of one
    body; otherwise the one that puts its body on the machine."""
    return B.fitted_at(part) if B.root(part) == B.root(other) else B.mounted_at(part)


def _goes_on_after(part: str, owner: str, step: B.Step) -> bool:
    """`part` comes to stand by `owner` after the screws `step` fits `owner` with: at a later step, or later in
    that step's own `fits` than `owner` (a step fits its parts in the order it lists them, each with its screws)."""
    at = _stands_by(part, owner)
    if at.key != step.key:
        return B.rank(step.key) < B.rank(at.key)
    return owner in step.fits and part in step.fits and step.fits.index(owner) < step.fits.index(part)


# --- the steps ------------------------------------------------------------------------------------
def test_the_readme_carries_the_build(facts):
    """The facts hold buildorder's chapters and steps in order, each step with its number, its words (their fields
    filled) and what it fits, makes, lays and uses. The README's "Assembly order" and its table of tools are the
    ones viewer_export writes from the facts (--readme): a heading per chapter, a numbered line per step."""
    build = facts["build"]
    assert [(c["key"], c["title"], c["intro"], c["steps"]) for c in build["chapters"]] == \
        [(c.key, c.title, c.intro, [s.key for s in c.steps]) for c in B.BUILD]
    assert list(build["steps"]) == [s.key for s in B.steps()]

    def filled(text: str) -> str:
        return B.model.FIELD.sub(lambda m: build["fields"][m.group(1)], text)

    for s in B.steps():
        held = build["steps"][s.key]
        assert (held["number"], held["chapter"]) == (B.number(s.key), B.chapter_of(s.key).key), s.key
        assert (held["do"], held["warn"], held["done"], held["see"]) == \
            (filled(s.do), [filled(w) for w in s.warn], filled(s.done), s.see), s.key
        assert {k: held[k] for k in STRUCTURE} == {k: list(getattr(s, k)) for k in STRUCTURE}, s.key
    block = VE.assembly_markdown(facts)
    lines = block.splitlines()
    assert [x for x in lines if x.startswith("### ")] == [f"### {k}. {c.title}" for k, c in enumerate(B.BUILD, start=1)]
    numbered = [x for x in lines if re.match(r"\d+\. ", x)]
    assert len(numbered) == len(B.steps())
    for line, s in zip(numbered, B.steps()):
        assert line.startswith(f"{B.number(s.key).split('.')[1]}. {build['steps'][s.key]['do']}"), s.key
    readme = README.read_text()
    assert _between(readme, "assembly") == block, "README.md's Assembly order is out of date: run viewer_export.py --readme"
    assert _between(readme, "tools") == VE.tools_markdown(facts), "README.md's tools are out of date: run viewer_export.py --readme"


def test_every_model_node_is_fitted_at_exactly_one_step(facts, model_nodes):
    """Every part of the model, every cable and the belt is a node, and every node is in the list of exactly one
    step: a part's is the step that fits it, a cable's the first step that lays it."""
    steps = facts["build"]["steps"]
    names = [n["name"] for n in facts["nodes"]]
    assert len(names) == len(set(names))
    assert {n for n in names if not n.startswith(GF.HW_PREFIX)} == model_nodes
    assert [n["name"] for n in facts["nodes"] if n["step"] not in steps or n["mount"] not in steps] == []
    listed = Counter(n for s in steps.values() for n in s["nodes"])
    assert {n for n, k in listed.items() if k != 1} == set() and set(listed) == set(names)
    assert {name: key for key, s in steps.items() for name in s["nodes"]} == {n["name"]: n["step"] for n in facts["nodes"]}
    first_lay = {}
    for s in B.steps():
        for run in s.lay:
            first_lay.setdefault(harness.RUN[run].part, s.key)
    for n in facts["nodes"]:
        if n["run"]:
            assert n["step"] == n["mount"] == first_lay[n["name"]], n["name"]
        elif _is_part(n):
            assert (n["step"], n["mount"]) == (B.fitted_at(n["name"]).key, B.mounted_at(n["name"]).key), n["name"]


def test_every_fastener_is_put_in_by_exactly_one_pick(L):
    """Every pick selects something, and every screw, nut, T-nut and washer of the model is selected by one pick of
    one step: guide.resolve finds nothing wrong, and they are counted again here."""
    assert [p.text for p in R.problems(L)[1]] == []
    solids = R.fasteners(L)
    picks = [(step.key, pick) for step in B.steps() for pick in step.hw]
    assert [(key, pick) for key, pick in picks if not any(R.selects(pick, s) for s in solids)] == []
    times = Counter(sum(R.selects(pick, s) for _, pick in picks) for s in solids)
    assert times == {1: len(solids)}
    assert set(R.placed(L)) == set(solids)


def test_a_pick_that_selects_nothing_and_a_fastener_picked_twice_or_never_are_named(L, monkeypatch):
    """guide.resolve on steps made wrong three ways: one step's picks are taken away, another step is given
    them as well as its own, and a third is given a pick of a part that does not exist. Each is reported, by
    step."""
    steps = list(B.steps())
    lost, doubled, other = [s for s in steps if s.hw][:3]
    nothing = B.Pick("screws", ("no_such_part",))
    wrong = {lost.key: replace(lost, hw=()), other.key: replace(other, hw=(*other.hw, *doubled.hw)),
             doubled.key: replace(doubled, hw=(*doubled.hw, nothing))}
    monkeypatch.setattr(B, "steps", lambda: tuple(wrong.get(s.key, s) for s in steps))
    _, problems = R._problems.__wrapped__(L)
    assert [p.steps for p in problems if "selects nothing" in p.text] == [(doubled.key,)]
    twice = {p.steps for p in problems if "picked by" in p.text and p.steps}
    assert twice == {tuple(sorted((doubled.key, other.key), key=B.rank))}
    never = [p for p in problems if p.text.endswith("picked by no step")]
    assert never and all(p.steps == () for p in never)
    assert "selects nothing" in str(R.Unplaced(problems))


def test_every_name_the_steps_use_is_a_part(facts, model_nodes, L):
    """The parts a step fits, works on, shows and picks the fasteners of, and the parts guide.fit declares a way
    for, are nodes of the model; a run a step makes or lays is a run of the harness and a tie it closes is at one
    of its stations; a printed tool is a printed part and no part of the machine."""
    named = {n for s in B.steps() for n in (*s.fits, *s.on, *s.shows)}
    named |= {owner for s in B.steps() for pick in s.hw for owner in pick.owners}
    named |= set(FIT.FITTED_FROM) | set(FIT.APPEARS) | set(FIT.PRESSED_INTO) | {n for names in FIT.PRESSED_INTO.values() for n in names}
    assert named - model_nodes == set()
    assert {run for s in B.steps() for run in (*s.make, *s.lay)} - set(harness.RUN) == set()
    assert {t for s in B.steps() for t in s.ties} - set(harness.stations(L)) == set()
    tools = {t.printed for t in B.TOOLS.values() if t.printed}
    assert tools and tools <= {p["name"] for p in facts["printed"]} and not tools & model_nodes


def test_no_fastener_goes_in_before_the_part_it_goes_into(placed):
    """At the step that puts it in, a T-nut's extrusion is there, the part a nut's trap is in is there, and for a
    screw the part that lists it or the part it is fitted with is (a grip's knob bolt goes through the grip's wall
    before the jaw drops onto it). On the machine "there" is on the machine; on a bench, fixed to the body on that
    bench."""
    early = set()
    for s, step in placed.items():
        into = [s.into] if s.kind == "tnuts" else [s.host or s.lister] if s.kind in GF.ONE_EACH else [s.lister, s.owner]
        if not any(_there(step, part) for part in into):
            early.add((step.key, s.kind, s.owner))
    assert sorted(early) == []


def test_a_screw_goes_in_before_the_parts_its_drivers_way_was_cleared_of(screws):
    """A screw's `before` names parts the driver check leaves out of its way because they are fitted after it. A
    name stands for every part whose name ends with it (both grips have a knob): one of them comes to stand by
    the screw's part after the screw is in, at a later step or later in the screw's own step."""
    parts = B.machine_order()
    early = set()
    for s, step in screws.items():
        for name in s.fastener.before:
            later = [p for p in parts if AC._covers(p, (name,)) and _goes_on_after(p, s.owner, step)]
            if not later:
                early.add((step.key, s.lister, name))
    assert sorted(early) == []


def test_a_screw_goes_in_on_the_bench_only_where_it_has_to(screws, L):
    """A screw the driver check tries against its own part alone (Fastener.bench), and a screw of a part that is
    fixed to another on the bench, go in on the bench. No other screw does, but one the driver check passes by its
    key alone (KEY_NOT_HEAD): a wall stands over its head with a port only its key goes through, so it is put in
    its hole on the bench and driven on the machine. The driver check is run again here on those."""
    must = {s for s in screws if s.fastener.bench or s.owner in B.rides_on()}
    assert sorted((step.key, s.lister) for s, step in screws.items() if s in must and not step.bench) == []
    others = [s for s, step in screws.items() if step.bench and s not in must]
    mid = (L.soft_lo + L.soft_hi) / 2
    carriage = A._moving_at_zero()
    still = {s: s.fastener for s in others if s.lister not in carriage}
    moving = {s: HW.moved(s.fastener, dz=mid) for s in others if s.lister in carriage}
    own = {id(f): s.lister for s, f in (still | moving).items()}
    rows = AC.check_drivers(L, A.static_parts(L), list(still.values()), list(moving.values()), own, io.StringIO())
    assert len(rows) == len(others)
    assert sorted((r["part"], r["size"]) for r in rows if r["fail"] or not r["rule"]) == []


def test_every_cable_is_made_once_and_laid_before_it_is_closed_in(by_name, solids):
    """Every run of the harness is laid by a step. A run cut from stock is made by exactly one step, no later than
    the first that lays it; a cable that comes on its device is made by none. Every run is laid before the first lid
    goes on, and a run the cable cover closes in (seen along the way the cover goes on, the cover hides part of
    it) is first laid before the cover."""
    made, laid = defaultdict(list), defaultdict(list)
    for s in B.steps():
        for run in s.make:
            made[run].append(B.rank(s.key))
        for run in s.lay:
            laid[run].append(B.rank(s.key))
    first_lid = min(B.rank(B.fitted_at(lid).key) for lid in PL.LIDS)
    for r in harness.RUNS:
        assert laid[r.id], r.id
        assert len(made[r.id]) == (1 if r.wire in harness.BUY else 0), r.id
        assert all(at <= laid[r.id][0] for at in made[r.id]), r.id
        assert laid[r.id][-1] < first_lid, r.id
    off = by_name[CABLE_COVER]["fit"]
    assert off["dist"]
    closed_in = [r.id for r in harness.RUNS
                 if solids.hidden(np.asarray(solids.meshes[r.part].triangles_center), off["dir"], [CABLE_COVER]) > 0]
    assert closed_in
    assert [run for run in closed_in if laid[run][0] >= B.rank(B.fitted_at(CABLE_COVER).key)] == []


def test_per_step_counts_add_up_to_the_model(facts, L):
    """What the steps take, with what is in hand before the first, is what the model counts of every bought part
    (of one the model does not draw: what its order says) and every copy of every printed part."""
    build = facts["build"]
    counts = VE.bought_counts(L)
    total, printed = Counter(), Counter()
    for s in [build["before"], *build["steps"].values()]:
        total.update(s["records"])
        printed.update(s["printed"])
    for r in facts["records"]:
        want = counts[r["id"]] if r["id"] not in VE.NOT_DRAWN else GF._undrawn_count(S.record(r["id"]))
        assert total[r["id"]] == pytest.approx(want), r["id"]
    assert set(total) <= {r["id"] for r in facts["records"]}
    assert {p["name"]: p["qty"] for p in facts["printed"]} == dict(printed)


def test_a_step_takes_what_it_fits_and_what_its_picks_place(facts, placed, statics):
    """A step takes the fasteners its picks place, of each bought part it fits what the buy list counts of that
    part (viewer_export.VITAMIN_RECORDS: one, one per solid, or none where it comes with another), and one tie for
    each station it closes. A step that makes or ends no cable, and uses nothing but parts that some step fits (a
    nut tried and taken out again is named, not taken twice), takes exactly those. The printed parts a step takes
    are the copies it fits."""
    drawn = statics | A._moving_at_zero()
    names = {p["name"] for p in facts["printed"]}
    put_in = defaultdict(Counter)
    for s, step in placed.items():
        put_in[step.key][s.record] += 1
    taken = {}
    for step in B.steps():
        takes = Counter(put_in[step.key])
        for name in step.fits:
            for rid, how in VE.VITAMIN_RECORDS.get(name, ()):
                takes[rid] += {"one": 1, "solids": len(drawn[name].solids()) if how == "solids" else 0, "with": 0}[how]
        takes[TIE] += len(step.ties)
        taken[step.key] = +takes
    fitted = {rid for takes in taken.values() for rid in takes}
    exact = 0
    for step in B.steps():
        held, takes = facts["build"]["steps"][step.key], taken[step.key]
        assert not takes - Counter(held["records"]), step.key
        if not (step.make or step.ends) and set(step.uses) <= fitted:
            assert held["records"] == dict(takes), step.key
            exact += bool(takes)
        assert held["printed"] == dict(Counter(p for p in (GF.print_of(n, names) for n in step.fits) if p)), step.key
    assert exact > len(B.steps()) / 3


def test_a_steps_tools_are_the_keys_its_screws_take_and_the_tools_it_names(facts, screws):
    """The hex keys come first, smallest first, each from its screw's head (hardware.key). The build's table of
    tools gives each tool the steps that take it, and a tool that is bought or printed is in hand before the
    first step: no step takes it as a part."""
    build = facts["build"]
    sizes = defaultdict(set)
    for s, step in screws.items():
        sizes[step.key].add(HW.key(s.fastener))
    used = defaultdict(list)
    for step in B.steps():
        want = list(dict.fromkeys([*(B.HEX_KEYS[mm] for mm in sorted(sizes[step.key] - {None})), *step.tools]))
        assert build["steps"][step.key]["tools"] == want, step.key
        for tool in want:
            used[tool].append(step.key)
    assert {k: (t["name"], t["record"], t["printed"], t["steps"]) for k, t in build["tools"].items()} == \
        {k: (B.TOOLS[k].name, B.TOOLS[k].record, B.TOOLS[k].printed, at) for k, at in used.items()}
    assert list(build["tools"]) == [k for k in B.TOOLS if k in used]
    for kind, field in (("records", "record"), ("printed", "printed")):
        mine = {t[field] for t in build["tools"].values() if t[field]}
        assert mine <= set(build["before"][kind])
        assert {key for key, s in build["steps"].items() if mine & set(s[kind])} == set()
    assert set(B.BEFORE) <= set(build["before"]["records"])


def test_every_printed_copy_is_one_printed_part(facts):
    for p in facts["printed"]:
        assert p["release"] is not None, p["name"]
        assert len(p["nodes"]) == (0 if p["step"] else p["qty"]), p["name"]
        assert p["kit_plate"]["number"] >= 1 and p["release"]["plate"]["number"] >= 1, p["name"]


def test_a_group_in_the_3d_view_lists_what_it_is_made_of(facts, L):
    """The screw, nut and T-nut nodes together hold every record of every screw of the model."""
    want = Counter()
    for owner, f in VE._owners(L):
        want.update(rid for rid, _ in VE.fastener_parts(owner, f))
    got = Counter()
    for n in facts["nodes"]:
        if n["name"].startswith(GF.HW_PREFIX):
            assert n["group"], n["name"]
            got.update(n["group"])
    assert got == want
    printed = Counter()
    for p in facts["printed"]:
        printed.update(p["fasteners"])
    on_prints = Counter()
    names = {p["name"] for p in facts["printed"]}
    for owner, f in VE._owners(L):
        if GF.print_of(owner, names):
            on_prints.update(rid for rid, _ in VE.fastener_parts(owner, f))
    assert printed == on_prints


def test_a_group_says_at_which_step_each_of_its_parts_goes_in(facts, placed):
    """A fastener node's parts go in where the picks place them: the node says of each of its parts at which step,
    and it is first shown at the earliest of them. Put in on a bench, it reaches the machine with the part it was put into."""
    want = Counter((s.record, step.key) for s, step in placed.items())
    got = Counter()
    for n in facts["nodes"]:
        if "hw" not in n:
            continue
        assert {rid: sum(at.values()) for rid, at in n["fitted"].items()} == n["group"], n["name"]
        got.update({(rid, key): c for rid, at in n["fitted"].items() for key, c in at.items()})
        assert n["step"] == min((key for at in n["fitted"].values() for key in at), key=B.rank), n["name"]
        assert n["mount"] == (B.mounted_at(n["seat"]).key if B.step(n["step"]).bench else n["step"]), n["name"]
        assert n["body"] == B.root(n["seat"]) and _there(B.step(n["step"]), n["seat"]), n["name"]
    assert got == want


def test_no_screw_goes_in_before_a_part_it_holds(facts, by_name, hardware, solids):
    """Tried on the meshes: lines down each screw beside its shank, under its head's rim, strike no part that goes
    on after the part the screw is fitted with; nor does its nut lie in one. The trays list the screws that hold
    the electronics down and hang the port blocks on their walls, the carriage plate the belt clamp's and the lower
    grip's knob bolt and tie screws: each goes in with the part it holds."""
    parts = [n["name"] for n in facts["nodes"] if _is_part(n) and n["name"] in AC.arrival()]
    early = []
    for name, h in hardware.items():
        if h.kind != "screws":
            continue
        later = [p for p in parts if AC.on_before(h.owner, p)]
        for f in h.fasteners:
            axis = np.array(f.dir, float)
            e1 = np.array((0, 1, 0) if f.dir[1] == 0 else (1, 0, 0), float)
            e2 = np.cross(axis, e1)
            r = R.SHANK_RING * float(f.size[1:])
            for a in np.radians(range(0, 360, 45)):
                start = np.array(f.head) + R.SHANK_ENDS * axis + r * (np.cos(a) * e1 + np.sin(a) * e2)
                reach = f.length - 2 * R.SHANK_ENDS
                early += [(name, p) for p in later if solids.free(start, axis, reach, [p]) < reach]
    assert sorted(set(early)) == []
    assert {n["host"]: n["owner"] for n in by_name.values() if n.get("host") and AC.on_before(n["owner"], n["host"])} == {}
    owners = {n["owner"] for n in by_name.values() if "hw" in n}
    assert {"usb_block", "jack_block", "belt_clamp", "edge_board", "rl_carrier", "wago_holder", "lower_jaw", "lower_washers"} <= owners


# --- how the parts come together ----------------------------------------------------------------------
def _way(fit: dict) -> str:
    return "".join("+-"[v < 0] + "xyz"[k] for k, v in enumerate(fit["dir"]) if abs(v) > 1e-6)


def test_a_part_that_rides_on_another_arrives_with_it_and_after_it(model_nodes):
    """A part fixed to another on the bench reaches the machine at that one's step, after it in the order, and is
    fitted by a bench step after the one that fits what it rides on (or after it in the same step)."""
    order = AC.arrival()
    riding = B.rides_on()

    def place(name: str) -> tuple[int, int]:
        step = B.fitted_at(name)
        return B.rank(step.key), step.fits.index(name)

    for part, on in riding.items():
        assert {part, on} <= model_nodes, part
        assert B.mounted_at(part) == B.mounted_at(on) and order[on] < order[part], part
        assert B.root(part) not in riding, part
        assert B.fitted_at(part).bench and B.rank(B.fitted_at(part).key) < B.rank(B.mounted_at(part).key), part
        if on in riding:
            assert place(on) < place(part), part


def test_every_node_has_a_way_on(facts, by_name):
    """A unit direction and a travel no shorter than a screw's least and no longer than a body's most, or shown in
    place; a riding part has its body's, and its own way onto what it rides on."""
    for n in facts["nodes"]:
        for fit in [n["fit"]] + ([n["bench_fit"]] if "bench_fit" in n else []):
            length = float(np.linalg.norm(fit["dir"]))
            assert (fit["dist"] == 0 and length == 0) or (abs(length - 1) < 1e-3 and FIT.SCREW_MIN <= fit["dist"] <= FIT.FAR), n["name"]
        if _is_part(n):
            assert n["fit"] == by_name[n["body"]]["fit"], n["name"]
            assert ("bench_fit" in n) == (n["name"] in B.rides_on()), n["name"]


def test_only_the_parts_declared_so_are_shown_in_place(facts):
    """Every other part moves: the first body has nothing in its way and stands where it is, the belt and the
    cables are laid, and guide.fit.APPEARS names the parts with no single way in."""
    riding = B.rides_on()
    first = next(iter(FIT.bodies(facts)))
    assert FIT.in_the_way(facts, first) == [] and {n["fit"]["by"] for n in facts["nodes"] if n["body"] == first and _is_part(n)} == {"base"}
    still = {n["name"] for n in facts["nodes"] if "hw" not in n and not n["fit"]["dist"]}
    cables = {n["name"] for n in facts["nodes"] if n["run"]}
    assert still == cables | {GF.BELT} | set(FIT.bodies(facts)[first]) | (set(FIT.APPEARS) - set(riding))
    assert {n["name"] for n in facts["nodes"] if "bench_fit" in n and not n["bench_fit"]["dist"]} == set(FIT.APPEARS) & set(riding)


def test_the_parts_go_on_the_way_the_readme_says(by_name):
    machine = {"spoke_f": "-y", "spoke_r": "+y", "column": "+z", "idler_pulley": "-z", "idler_shaft": "+x",
               "idler_guard": "-y", "cell_plate": "-y", "cable_cover": "+y", "encoder_cover": "+x", "motor_cover": "+x",
               "head_cap": "+z", "drip_tray": "-y", "foot_hood": "+z", "estop": "-y+z", "rocker": "-y+z",
               **{f"tray_{q}": "-z" for q in PL.QUADS}, **{lid: "+z" for lid in PL.LIDS}}
    bench = {"usb_plate": "-x", "ctrl_adapter": "-x", "prop_plug": "-x", "upper_grip": "-y", "load_cell": "-z",
             "mgn_carriage": "+z", **{foot: "-z" for foot in PL.FEET}, **{f"foot_pad_{q}": "-z" for q in PL.QUADS}}
    assert {k: _way(by_name[k]["fit"]) for k in machine} == machine
    assert {k: _way(by_name[k]["bench_fit"]) for k in bench} == bench


def test_no_body_passes_through_what_is_already_there(facts, by_name, solids):
    """Tried again here: along its way on, a body's rays strike what is in its way no more than CLEAR (PAST where
    the README gives the way); so does a riding part's onto what it rides on."""
    through = {}
    for root, names in FIT.bodies(facts).items():
        fit = by_name[root]["fit"]
        if fit["dist"]:
            score = solids.blocked(names, FIT.in_the_way(facts, root), fit["dir"])
            if score > (FIT.PAST if fit["by"] == "declared" else FIT.CLEAR):
                through[root] = score
        for name in names:
            fit = by_name[name].get("bench_fit")
            if fit and fit["dist"]:
                score = solids.blocked([name], FIT.fitted_before(facts, name), fit["dir"])
                if score > (FIT.PAST if fit["by"] == "declared" else FIT.CLEAR):
                    through[name, "bench"] = score
    assert through == {}


def _box(lo, hi):
    return trimesh.creation.box(bounds=[lo, hi])


def test_a_way_on_is_found_by_trying_it():
    """A peg in a blind hole comes out of its mouth and no other way; shut in, it is shown in place; with the hole
    turned across two axes it comes out along the diagonal."""
    walls = {"floor": _box((-20, -20, -10), (20, 20, 0)), "west": _box((-20, -20, 0), (-6, 20, 30)),
             "east": _box((6, -20, 0), (20, 20, 30)), "south": _box((-6, -20, 0), (6, -6, 30)),
             "north": _box((-6, 6, 0), (6, 20, 30))}
    peg = {"peg": _box((-5, -5, 1), (5, 5, 25))}
    solids = FIT.Solids(walls | peg)
    assert solids.blocked(["peg"], list(walls), (0, 0, 1)) == 0 and solids.blocked(["peg"], list(walls), (1, 0, 0)) > 0.5
    fit = FIT.way(solids, ["peg"], list(walls))
    assert fit["dir"] == [0, 0, 1] and fit["dist"] == 24 + FIT.MARGIN
    shut = FIT.Solids(walls | peg | {"lid": _box((-20, -20, 30), (20, 20, 40))})
    assert FIT.way(shut, ["peg"], [*walls, "lid"]) == FIT.APPEAR
    turn = trimesh.transformations.rotation_matrix(np.pi / 4, (1, 0, 0))
    turned = FIT.Solids({k: m.copy().apply_transform(turn) for k, m in (walls | peg).items()})
    fit = FIT.way(turned, ["peg"], list(walls))
    assert fit["by"] == "diagonal" and np.allclose(fit["dir"], (0, -np.sqrt(0.5), np.sqrt(0.5)), atol=1e-3)
    assert FIT.way(solids, ["peg"], list(walls), declared=(1, 0, 0))["by"] == "declared"


def test_screws_and_tnuts_come_out_along_their_axis(facts, by_name, hardware, solids):
    """A screw is drawn back head first, a T-nut out through its slot's mouth: both against the screw's direction.
    A screw goes no further back than the first thing behind its head."""
    kinds = Counter()
    for name, h in hardware.items():
        fit = by_name[name]["fit"]
        kinds[h.kind] += 1
        if h.kind in ("screws", "tnuts") and fit["dist"]:
            for f in h.fasteners:
                assert fit["dir"] == [-v for v in f.dir], name
        if h.kind == "tnuts":
            assert fit["dist"] == AC.TNUT_OUT + max(HW.tnut_size(f)[2] for f in h.fasteners), name
        if h.kind == "screws" and fit["dist"]:
            out = np.array(fit["dir"])
            for f in h.fasteners:
                room = solids.free(np.array(f.head) + 0.1 * out, out, fit["dist"] + 5, FIT.behind_the_head(facts, name))
                assert fit["dist"] < room, name
    assert kinds["nuts"] + kinds["black_nuts"] == sum(1 for _, f in VE._owners(A.layout()) if f.nut_at is not None)
    moving = [n for n in facts["nodes"] if n.get("hw") == "screws" and n["fit"]["dist"]]
    assert len(moving) >= 0.9 * kinds["screws"]


def test_a_nut_goes_in_along_an_open_way(facts, solids):
    """Along a machine axis, clear of what is there when it goes in: on a bench the parts fixed together with the
    one its trap is in, on the machine the parts that are on it."""
    nuts = [n for n in facts["nodes"] if n.get("hw") in GB.NUTS]
    for n in nuts:
        fit = n["fit"]
        if not fit["dist"]:
            continue
        assert tuple(fit["dir"]) in FIT.AXES, n["name"]
        assert solids.blocked([n["name"]], FIT.round_the_nut(facts, n["name"]), fit["dir"], AC.CORRIDOR_OUT) <= FIT.CLEAR, n["name"]
    assert sum(1 for n in nuts if n["fit"]["dist"]) >= 0.9 * len(nuts)


# --- the side each step is seen from -------------------------------------------------------------------
def _may_look_up(facts: dict, by_name: dict, solids, key: str) -> bool:
    """A builder can look at a step's work from below: it is on a bench, or it stands BELOW_ROOM above the lowest
    part that is on the machine by then."""
    step = facts["build"]["steps"][key]
    if step["on"]:
        return True
    rank = FIT.ranks(facts)
    about = [*step["nodes"], *step["lit"]]
    there = [n["name"] for n in FIT.parts(facts) if rank[n["mount"]] <= rank[key] and n["name"] not in about]
    return bool(about and there) and solids.bounds(about)[0][2] - solids.bounds(there)[0][2] >= FIT.BELOW_ROOM


def _comes_from(step: dict, by_name: dict) -> np.ndarray | None:
    """The side a step's own nodes are drawn back to, taken together: the mean of the ways they go on, each as a
    unit direction (a riding part's is its way onto what it rides on). None where nothing moves or the ways
    cancel."""
    ways = []
    for name in step["nodes"]:
        n = by_name[name]
        fit = n["bench_fit"] if step["on"] and _is_part(n) else n["fit"]
        if fit["dist"]:
            ways.append(fit["dir"])
    mean = np.mean(ways, axis=0) if ways else np.zeros(3)
    return mean if np.linalg.norm(mean) > SIDE_ON else None


def test_every_step_is_seen_from_one_side_a_builder_can_look_from(facts, by_name, solids):
    """Each step has one view: a unit direction from the work to the camera, never square on to a face of the
    machine, looking down at one of the heights guide.fit allows; or up, only where a builder can look up at the
    work. The first page's view is the machine from the front right."""
    above = {tuple(round(float(v), 4) for v in FIT.toward(turn, up)) for up in FIT.VIEW_ABOVE for turn in FIT.VIEW_TURNS}
    below = {tuple(round(float(v), 4) for v in FIT.toward(turn, up)) for up in FIT.VIEW_BELOW for turn in FIT.VIEW_TURNS}
    assert all(min(abs(d[0]), abs(d[1])) > 0.1 for d in above | below)
    assert all(d[2] > 0 for d in above) and all(d[2] < 0 for d in below)
    looked_up = 0
    for key, step in facts["build"]["steps"].items():
        view = tuple(step["view"])
        assert abs(np.linalg.norm(view) - 1) < 1e-3, key
        assert view in above or (view in below and _may_look_up(facts, by_name, solids, key)), key
        looked_up += view in below
    assert looked_up
    home = np.array(facts["view"])
    assert tuple(home) in above and home[0] > 0 and home[1] < 0


def test_a_step_is_seen_from_the_side_its_parts_go_on_from(facts, by_name, solids):
    """Where a step's nodes are drawn back to one side, the camera stands on that side: it looks along the way they
    go on, not from behind the work. That holds wherever a builder can look from that side at all: a part that
    comes up from under the machine as it stands on the bench is seen from above."""
    sides = {False: [FIT.toward(turn, up) for up in FIT.VIEW_ABOVE for turn in FIT.VIEW_TURNS]}
    sides[True] = sides[False] + [FIT.toward(turn, up) for up in FIT.VIEW_BELOW for turn in FIT.VIEW_TURNS]
    behind, tried = [], 0
    for key, step in facts["build"]["steps"].items():
        way = _comes_from(step, by_name)
        if way is None:
            continue
        tried += 1
        allowed = sides[_may_look_up(facts, by_name, solids, key)]
        if float(way @ np.array(step["view"])) <= SIDE_ON and any(float(way @ d) > SIDE_ON for d in allowed):
            behind.append(key)
    assert behind == []
    assert tried > len(facts["build"]["steps"]) // 3


def test_loose_bodies_on_a_bench_lie_side_by_side(facts, solids):
    """Where a bench step shows two or more loose bodies, each is laid out whole (its nodes share one offset), on
    one plane, GAP or more from every other; a bench with one body, and the machine, are shown as they stand."""
    laid_out = 0
    for key, step in facts["build"]["steps"].items():
        laid = step["laid"]
        if not step["on"]:
            assert laid == {}, key
        if not laid:
            continue
        laid_out += 1
        assert {*step["bench"], *step["nodes"], *step["lit"]} <= set(laid), key
        bodies = defaultdict(list)
        for name, offset in laid.items():
            bodies[tuple(offset)].append(name)
        assert len(bodies) >= 2, key
        boxes = [tuple(corner + np.array(offset) for corner in solids.bounds(names)) for offset, names in bodies.items()]
        assert max(lo[2] for lo, _ in boxes) - min(lo[2] for lo, _ in boxes) < 0.2, key
        for i, (lo, hi) in enumerate(boxes):
            for lo2, hi2 in boxes[i + 1:]:
                apart = max(float(max(lo[k] - hi2[k], lo2[k] - hi[k])) for k in (0, 1))
                assert apart >= FIT.GAP - 0.2, key
    assert laid_out


def test_the_guides_model_has_a_node_for_every_fact_node(facts, meshes, tmp_path):
    """guide.glb as a glTF loader reads it: every node by name, with its mesh, its triangles indexed with 16-bit
    numbers where the mesh has few enough vertices."""
    GF.write_glb(tmp_path / "guide.glb", facts, meshes)
    scene = trimesh.load(tmp_path / "guide.glb", force="scene")
    assert set(scene.graph.nodes_geometry) == {n["name"] for n in facts["nodes"]}
    for name in ("column", "hw_motor_bracket_screws_1", GF.BELT):
        _, geom = scene.graph[name]
        assert len(scene.geometry[geom].faces) == len(meshes[name].faces), name
    raw = (tmp_path / "guide.glb").read_bytes()
    head = json.loads(raw[20:20 + int.from_bytes(raw[12:16], "little")])
    indices = [head["accessors"][m["primitives"][0]["indices"]] for m in head["meshes"]]
    points = [head["accessors"][m["primitives"][0]["attributes"]["POSITION"]] for m in head["meshes"]]
    assert all((i["componentType"] == 5123) == (p["count"] < GF.INDEX_16) for i, p in zip(indices, points))


def test_the_hardware_counts_are_the_guides_fastener_parts(L):
    """One expansion of a screw into the bought parts it takes: the buy list's counts and the guide's groups."""
    want = Counter()
    for owner, f in VE._owners(L):
        want.update(rid for rid, _ in VE.fastener_parts(owner, f))
    assert Counter({rid: sum(where.values()) for rid, where in VE.hardware_counts(L).items()}) == want


def test_each_printed_parts_kit_plate_is_the_release_tools(facts, L):
    """A part sheet's plate in kit.3mf is the plate tools/release.py puts it on, and the plan holds every copy."""
    info = release.printed(L)
    plan = release.kit_plates(info, Path())
    copies = Counter()
    first = {}
    for k, plate in enumerate(plan, start=1):
        for o in plate["objects"]:
            copies[Path(o["path"]).stem] += o["count"]
            first.setdefault(Path(o["path"]).stem, k)
    assert copies == Counter({name: d["qty"] for name, d in info.items()})
    assert {p["name"]: p["kit_plate"]["number"] for p in facts["printed"]} == first
    assert {p["name"]: p["colour"] for p in facts["printed"]} == {name: release.colour(name) for name in info}


# --- the numbers a step's words take from the model -------------------------------------------------------
def _measured(s, column, arm) -> tuple[str, float]:
    """(the datum as a card names it, mm from it) of a T-nut along its slot: in the cross beam or a spoke from the
    column's nearer face, in the arm from its front end, in the column from its nearer end."""
    x, y, z = s.fastener.entry
    if s.into == "xbeam":
        return f"from the column's {'left' if x < 0 else 'right'} face", min(abs(x - column.min.X), abs(x - column.max.X))
    if s.into in ("spoke_f", "spoke_r"):
        return (f"from the column's {'front' if s.into == 'spoke_f' else 'back'} face",
                min(abs(y - column.min.Y), abs(y - column.max.Y)))
    if s.into == "arm":
        return "from the arm's front end", y - arm.min.Y
    foot, top = z - column.min.Z, column.max.Z - z
    return ("above the column's foot", foot) if foot < top else ("below the column's top", top)


def test_marks_are_the_models(facts, placed, statics):
    """A step that sets T-nuts with a ruler prints each T-nut's place along its slot, as the model has it, from a
    face a ruler can sit on; where it loads more than one slot it names each slot's extrusion and face. Only such
    a step prints marks."""
    column, arm = statics["column"].bounding_box(), statics["arm"].bounding_box()
    each_side = "from the column's face, on each side"
    clause = re.compile(r"((?:[\d.]+(?:, | and )?)+) mm ((?:from|above|below) [^;:]*?)(?=;|$)")
    marked = 0
    for step in B.steps():
        printed = facts["build"]["steps"][step.key]["marks"]
        if not step.marks:
            assert printed == [], step.key
            continue
        marked += 1
        tnuts = [s for s, at in placed.items() if at.key == step.key and s.kind == "tnuts"]
        want = {(datum, f"{round(mm, R.MARK_ROUND):g}") for datum, mm in (_measured(s, column, arm) for s in tnuts)}
        got = set()
        for line in printed:
            found = clause.findall(line)
            assert found, (step.key, line)
            for numbers, datum in found:
                data = [d for d in (f"from the column's {side} face" for side in ("left", "right"))] if datum == each_side else [datum]
                got |= {(d, n) for d in data for n in re.findall(r"[\d.]+", numbers)}
        assert got == want, step.key
        slots = {(s.into, s.face) for s in tnuts}
        if len(slots) > 1:
            text = " ".join(printed)
            assert all(R.EXTRUSION_NAMES[into] in text and face in text for into, face in slots), step.key
    assert marked


def test_the_fields_are_the_models(facts, L):
    """Each number a step's words take from the model is formatted from the model here and is the one the facts
    fill in: the six cover-strip pieces, where two of them start, the rail's top end, the jaw tips' gap with the
    gauge in, each switch's roller."""
    runs = frame.slot_cover_runs(L)
    assert {face: len(pieces) for face, pieces in runs.items()} == {"front": 2, "back": 1, "nx": 2, "px": 1}
    mm = {face: [f"{b - a:.0f}" for a, b in pieces] for face, pieces in runs.items()}
    want = {
        "strip_cuts": f"front {mm['front'][0]} and {mm['front'][1]} mm (below and above the rail), back {mm['back'][0]}, "
                      f"left {mm['nx'][0]} and {mm['nx'][1]}, right {mm['px'][0]}",
        "strip_back_start": f"{runs['back'][0][0]:.0f}",
        "strip_left_start": f"{runs['nx'][0][0]:.0f}",
        "rail_top_below": f"{round(L.column_h - P.RAIL_TOP_Z, 1):g}",
        "gauge_gap": f"{round(P.JAW_CLEAR + P.SW_STACK + P.SW_COAST, 1):g}",
        **{f"roller_{which}": f"{round(L.switch_z(which), 1):g}" for which in endstops.ORDER},
    }
    assert facts["build"]["fields"] == want
    assert set(want) == set(B.FIELDS)


# --- the site -------------------------------------------------------------------------------------
@pytest.fixture(scope="module")
def site(facts, tmp_path_factory):
    if not (os.environ.get("GITBUILDING") or shutil.which("gitbuilding")):
        pytest.skip("GitBuilding is not installed (guide/requirements.txt)")
    tmp = tmp_path_factory.mktemp("guide")
    three = tmp / "three"
    for src, _ in GB.THREE_FILES:
        (three / src).parent.mkdir(parents=True, exist_ok=True)
        (three / src).write_text("")
    glb = tmp / "guide.glb"
    glb.write_bytes(b"glTF")
    return GB.build(facts, glb, None, tmp / "out", three)


@pytest.fixture(scope="module")
def guide(facts):
    return GB.Guide(facts, None)


class _Links(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links, self.pre, self.ids, self.forms = [], [], set(), []
        self._in_pre = False

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        for key in ("href", "src"):
            if a.get(key):
                self.links.append(a[key])
        if a.get("id"):
            self.ids.add(a["id"])
        if tag == "form":
            self.forms.append({"action": a.get("action"), "method": a.get("method"), "fields": {}})
        if tag == "input" and self.forms and "name" in a:
            self.forms[-1]["fields"][a["name"]] = a["value"]
        if tag == "pre":
            self._in_pre = True
            self.pre.append("")

    def handle_endtag(self, tag):
        if tag == "pre":
            self._in_pre = False

    def handle_data(self, data):
        if self._in_pre:
            self.pre[-1] += data


def _parse(path: Path) -> _Links:
    p = _Links()
    p.feed(path.read_text())
    return p


def test_each_line_is_bought_from_its_records_one_seller(facts):
    """Every record is in the order list of its seller's shop, once, but the workshop's, which are in none. Only a
    named exception has a second seller."""
    records = {r["id"]: r for r in facts["records"]}
    for shop, ids in facts["orders"].items():
        assert all(records[k]["primary"]["shop"] == shop for k in ids), shop
    ordered = [k for ids in facts["orders"].values() for k in ids]
    workshop = set(facts["workshop"])
    assert workshop and sorted(ordered) == sorted(set(records) - workshop)
    assert {r["id"] for r in facts["records"] if r["second_seller"]} == set(facts["exceptions"])


def test_the_bom_lists_every_bought_part_with_the_models_quantity(site, facts, guide):
    rows = list(csv.DictReader((site / "index_BOM.csv").open(), delimiter="\t"))
    by_label = {row["Name in documentation"]: row["Qty"] for row in rows}
    total = Counter()
    for s in [facts["build"]["before"], *facts["build"]["steps"].values()]:
        total.update(s["records"])
    for r in facts["records"]:
        wire = r["id"] in VE.WIRE_RECORDS.values()
        assert by_label[guide.labels[r["id"]]] == (f"{total[r['id']]:.2f} m" if wire else f"{total[r['id']]:g}"), r["id"]
    for p in facts["printed"]:
        assert by_label[guide.labels[p["name"]]] == str(p["qty"]), p["name"]


def _order_units(facts, shop):
    want = Counter()
    for r in GB.orders(facts)[shop]:
        want.update({pn: r["primary"]["units"] for pn in GB.part_numbers(r["primary"])})
    return want


def _fastadd_units(fields: dict[str, str]) -> Counter:
    n = sum(1 for k in fields if k.startswith("part"))
    assert set(fields) == {f"{k}{i}" for i in range(1, n + 1) for k in ("part", "qty", "cref")}
    return Counter({fields[f"part{i}"]: int(fields[f"qty{i}"]) for i in range(1, n + 1)})


def test_the_digikey_order_carries_every_line_in_digikeys_units(site, facts):
    """One button (a form) and, as its fallback, links in order and a CSV: each carries every line, once."""
    want = _order_units(facts, GB.DIGIKEY)
    assert all(isinstance(n, int) and n > 0 for n in want.values())
    rows = list(csv.DictReader((site / "assets" / "buy" / "digikey.csv").open()))
    assert Counter({r["Digi-Key Part Number"]: int(r["Quantity"]) for r in rows}) == want
    assert len(rows) == len(want)
    page = _parse(site / "buy.html")
    (form,) = page.forms
    assert form["action"] == f"{GB.FASTADD}?newcart=true" and form["method"] == "post"
    assert _fastadd_units(form["fields"]) == want
    links = [u for u in page.links if u.startswith(GB.FASTADD)]
    assert [u for u in links if "newcart=true" in u] == links[:1]
    got = Counter()
    for u in links:
        assert len(u) <= GB.FASTADD_MAX
        got += _fastadd_units({k: v[0] for k, v in parse_qs(urlparse(u).query).items() if k != "newcart"})
    assert got == want
    text = (site / "buy.html").read_text()
    lines = len(GB.orders(facts)[GB.DIGIKEY])
    numbers = len(want)
    assert f"Add all {numbers} part numbers to a new Digi-Key cart" in text
    assert re.search(rf"Digi-Key: {lines} lines \({numbers} part numbers\)" if numbers != lines else
                     rf"Digi-Key: {lines} lines,", text), (lines, numbers)


def test_the_buy_pages_totals_are_the_buy_lists(site, L):
    """The machine's total and every shop's subtotal are viewer_export's (the README's), and the workshop is a page
    of its own with its subtotal, in no machine total."""
    counts = VE.bought_counts(L)
    total, _ = VE.build_costs(counts)
    buy = (site / "buy.html").read_text()
    assert f"The machine, priced lines: <strong>{GB.money(total)}</strong>" in buy
    subtotals = VE.shop_totals(counts)
    assert sum(subtotals.values()) == pytest.approx(total)
    for shop, subtotal in subtotals.items():
        if subtotal:
            assert re.search(rf"{re.escape(shop)}: \d+ lines?[^,]*, {re.escape(GB.money(subtotal))} priced", buy), shop
    workshop = (site / "workshop.html").read_text()
    every = GB.money(VE.workshop_cost(counts))
    assert f"Workshop subtotal, every line: <strong>{every}</strong>." in workshop
    assert every in buy
    assert "Buy only what you do not already have." in workshop and "buy only what you do not already have" in buy
    for r in VE.workshop():
        assert f"Parts/{r.id}.html" in workshop, r.id
    assert all(r.group != S.WORKSHOP for rows in VE.shop_lists().values() for r in rows)


def test_a_project_boards_sheet_links_its_own_files_of_the_pinned_release(facts):
    manifest = {"machine": "machine-v9.9", "sections": {"boards": {"tag": "boards-v9.9", "url": "https://example.org/b", "assets": {
        "MaD_Edge_gerbers.zip": "https://example.org/edge.zip", "DS2_Addon_gerbers.zip": "https://example.org/ds2.zip"}}}}
    pinned = GB.Guide(facts, manifest)
    edge, ds2 = (pinned.record_sheet(pinned.records[k]) for k in ("edge_board", "ds2_addon"))
    assert "https://example.org/edge.zip" in edge and "https://example.org/ds2.zip" not in edge
    assert "https://example.org/ds2.zip" in ds2 and "https://example.org/edge.zip" not in ds2


def test_a_frame_release_waits_for_the_tests():
    """A frame-v* tag publishes the frame's files only once the guide's, the release tool's and the buy list's
    tests pass."""
    text = (GANTRY.parent.parent / ".github" / "workflows" / "gantry-prints.yml").read_text()
    job = text.split("\n  release:\n", 1)[1]
    needs = re.search(r"^    needs: \[([^\]]*)\]", job, re.M).group(1)
    assert {n.strip() for n in needs.split(",")} >= {"tests", "prints", "guide"}


def test_the_mcmaster_paste_blocks_carry_every_line(site, facts):
    blocks = [b for b in _parse(site / "buy.html").pre if b.strip()]
    got = [Counter({pn: int(n) for pn, n in (line.split(", ") for line in b.strip().splitlines())}) for b in blocks]
    assert got == [_order_units(facts, GB.MCMASTER)]


def test_amazon_is_only_ever_a_search(site):
    found = set()
    for page in site.rglob("*.html"):
        found |= {u for u in _parse(page).links if "amazon." in urlparse(u).netloc}
    assert found and {u for u in found if urlparse(u).path != "/s" or "k" not in parse_qs(urlparse(u).query)} == set()


def test_every_printed_part_has_its_stl_and_step(site, facts):
    for p in facts["printed"]:
        links = _parse(site / "Printed" / f"{p['name']}.html").links
        for ext in ("stl", "step"):
            assert any(urlparse(u).path.endswith(f"/{p['name']}.{ext}") for u in links), (p["name"], ext)


def _resolves(site: Path, page: Path, u: str) -> bool:
    """A link from a page to a file of the site, and to an anchor that file has."""
    parts = urlparse(u)
    target = (page.parent / unquote(parts.path)).resolve() if parts.path else page
    if parts.path.endswith("/") or target.is_dir():
        target = target / "index.html"
    if not target.exists():
        return False
    return not parts.fragment or target.suffix != ".html" or parts.fragment in _parse(target).ids


def test_every_internal_link_resolves(site):
    broken = []
    for page in site.rglob("*.html"):
        for u in _parse(page).links:
            parts = urlparse(u)
            if parts.scheme or parts.netloc or u.startswith(("#", "mailto:", "javascript:")) or "{{" in u or "${" in u:
                continue
            if not _resolves(site, page, u):
                broken.append((str(page.relative_to(site)), u))
    assert broken == []


# --- the chapter pages: a card and a 3D stage per step ------------------------------------------------------
@pytest.fixture(scope="module")
def model(site):
    return json.loads((site / "assets" / "model.json").read_text())


MARKS = ("data-page", "data-step", "data-tick", "data-item", "data-tool", "data-run", "data-chapter")


class _Rows(HTMLParser):
    """The first page's list: per row its item, its cells' text (not its Show button's) and its links; and every
    data-* mark of a page (MARKS), in order."""

    def __init__(self):
        super().__init__()
        self.rows, self.marks = {}, []
        self._row = None
        self._button = False

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        self.marks += [(k, v) for k, v in a.items() if k in MARKS]
        if tag == "tr" and "data-item" in a:
            self._row = self.rows[a["data-item"]] = {"id": a.get("id"), "cells": [], "links": [], "show": False}
        elif self._row is not None and tag == "td":
            self._row["cells"].append("")
        elif self._row is not None and tag == "a":
            self._row["links"].append(a["href"])
        elif self._row is not None and tag == "button":
            self._button = True
            self._row["show"] = a.get("class") == "mad-show-button"

    def handle_endtag(self, tag):
        if tag == "tr":
            self._row = None
        elif tag == "button":
            self._button = False

    def handle_data(self, data):
        if self._row is not None and self._row["cells"] and not self._button:
            self._row["cells"][-1] += data


def _rows(path: Path) -> _Rows:
    p = _Rows()
    p.feed(path.read_text())
    return p


class _Cards(HTMLParser):
    """A chapter page's cards, in order: per card its id, step and tick, its chips (item, count, sheet), its tools,
    the runs its cut lines are of, and its words by the class of each element that holds them."""

    def __init__(self):
        super().__init__()
        self.cards = []
        self._card = None
        self._open = []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        cls = a.get("class", "")
        if tag == "li" and cls == "mad-card":
            self._card = {"id": a.get("id"), "step": a.get("data-step"), "tick": None, "chips": [], "tools": [],
                          "runs": [], "text": defaultdict(str)}
            self.cards.append(self._card)
            self._open = []
        elif self._card is not None and tag == "input":
            self._card["tick"] = a.get("data-tick")
        elif self._card is not None:
            self._open.append(cls)
            if cls == "mad-chip":
                self._card["chips"].append((a["data-item"], a.get("data-qty"), a["href"]))
            if cls == "mad-tool":
                self._card["tools"].append(a["data-tool"])
            if "data-run" in a:
                self._card["runs"].append(a["data-run"])

    def handle_endtag(self, tag):
        if self._card is not None and tag == "li":
            self._card = None
        elif self._card is not None and tag != "input":
            self._open.pop()

    def handle_data(self, data):
        if self._card is not None:
            for cls in {c for c in self._open if c}:
                self._card["text"][cls] += data


def _cards(path: Path) -> list[dict]:
    p = _Cards()
    p.feed(path.read_text())
    return p.cards


def _chapter_pages(site: Path, facts: dict) -> list[tuple[dict, Path]]:
    return [(c, site / f"ch-{c['key']}.html") for c in facts["build"]["chapters"]]


def test_every_mark_in_the_pages_names_something_in_the_model(site, facts, model):
    """What the script finds by a page's marks is there: each view's page, each card's step (a chapter page's cards
    are its steps in order, each with its key as its id and its tick), each chip's and each row's part, each
    tool, each run, and on the first page each chapter's progress mark."""
    build = facts["build"]
    viewed = 0
    for path in site.glob("*.html"):
        for attr, value in _rows(path).marks:
            if attr == "data-page":
                viewed += 1
                assert value == path.stem and value in model["pages"], path.name
            elif attr == "data-item":
                assert value in model["items"], (path.name, value)
            elif attr == "data-tool":
                assert value in build["tools"], (path.name, value)
            elif attr == "data-run":
                assert value in harness.RUN, (path.name, value)
    assert viewed == len(build["chapters"]) + 1
    for c, path in _chapter_pages(site, facts):
        cards = _cards(path)
        assert [x["step"] for x in cards] == [x["id"] for x in cards] == [x["tick"] for x in cards] == c["steps"], c["key"]
    marks = _rows(site / "index.html").marks
    assert [v for a, v in marks if a == "data-chapter"] == [c["key"] for c in build["chapters"]]
    assert [v for a, v in marks if a in ("data-step", "data-tick")] == []


def test_a_card_lists_what_its_step_fits(site, facts, guide):
    """Every card carries its step's number and sentence; a chip with its count for each bought and printed part
    the step takes, linked to that part's sheet, and one without a count for what it uses again; the step's
    tools; its ruler marks; the cut list's row of each run it cuts or fits an end of, and of no other; its warnings
    and how to tell it is done. A card holds nothing else: no check and no reason. Each check a step does is on its
    part's sheet in full, with what to do with a part outside it."""
    classes = {"mad-card", "mad-num", "mad-do", "mad-need", "mad-chip", "mad-n", "mad-tool", "mad-marks", "mad-cut",
               "mad-warn", "mad-done", "mad-label"}
    for c, path in _chapter_pages(site, facts):
        for card in _cards(path):
            step = facts["build"]["steps"][card["step"]]
            text = dict(card["text"])
            assert text["mad-num"] == step["number"] and text["mad-do"] == step["do"], card["step"]
            takes = {GB.record_key(k): n for k, n in step["records"].items()}
            takes |= {GB.printed_key(k): n for k, n in step["printed"].items()}
            assert {item: float(qty) for item, qty, _ in card["chips"] if qty is not None} == takes, card["step"]
            again = [GB.record_key(k) for k in step["uses"] if k not in step["records"]]
            assert [item for item, qty, _ in card["chips"] if qty is None] == again, card["step"]
            assert len(card["chips"]) == len(takes) + len(again), card["step"]
            for item, _, sheet in card["chips"]:
                kind, _, ident = item.partition("-")
                assert sheet == f"{'Parts' if kind == 'r' else 'Printed'}/{ident}.html", (card["step"], item)
            assert card["tools"] == step["tools"], card["step"]
            assert [t for t in step["tools"] if guide.build["tools"][t]["name"] not in text["mad-tool"]] == [], card["step"]
            runs = list(dict.fromkeys(step["make"] + [end.partition(":")[0].strip() for end in step["ends"]]))
            said = {"mad-marks": step["marks"], "mad-warn": step["warn"], "mad-done": [step["done"]] * bool(step["done"]),
                    "mad-cut": runs}
            for cls, words in said.items():
                assert bool(words) == (cls in text) and all(w in text.get(cls, "") for w in words), (card["step"], cls)
            assert card["runs"] == runs, card["step"]
            assert set(text) <= classes, (card["step"], sorted(set(text) - classes))


def test_each_chapter_has_one_stage_per_step_and_every_node_is_in_one_stage(model, facts, by_name):
    """A chapter page's stages are its steps in order: each holds its step's nodes and what the step lights, at its
    place in the build, seen from the step's side. Every node of the model is in exactly one stage of the whole
    guide. A bench stage shows the parts and fasteners fixed together, by earlier steps, with what the step works
    on, and nothing else; a node is fitted no later than it reaches the machine. The first page shows the whole
    machine."""
    build = facts["build"]
    order = [key for c in build["chapters"] for key in c["steps"]]
    assert model["steps"] == order
    assert set(model["pages"]) == {"index"} | {f"ch-{c['key']}" for c in build["chapters"]}
    assert model["pages"]["index"] == {"mode": "home", "view": facts["view"]}
    assert set(model["nodes"]) == set(by_name)
    for name, n in by_name.items():
        m = model["nodes"][name]
        assert (m["at"], m["on"], m["body"]) == (order.index(n["step"]), order.index(n["mount"]), n["body"]), name
        assert m["at"] <= m["on"], name
    staged = Counter()
    for c in build["chapters"]:
        stages = model["pages"][f"ch-{c['key']}"]["stages"]
        assert [s["id"] for s in stages] == c["steps"], c["key"]
        for s in stages:
            step, rank = build["steps"][s["id"]], order.index(s["id"])
            assert s["rank"] == rank, s["id"]
            assert s["nodes"] == step["nodes"], s["id"]
            assert sorted(s["nodes"]) == sorted(k for k, n in by_name.items() if n["step"] == s["id"]), s["id"]
            assert s["lit"] == step["lit"] and not set(s["lit"]) & set(s["nodes"]), s["id"]
            assert (s["view"], s["laid"]) == (step["view"], step["laid"]), s["id"]
            staged.update(s["nodes"])
            if not step["on"]:
                assert s["bench"] is None, s["id"]
                continue
            fixed, counted = set(step["on"]), 0
            while len(fixed) != counted:
                counted = len(fixed)
                for name, n in by_name.items():
                    onto = n["seat"] if "hw" in n else build["rides_on"].get(name)
                    if order.index(n["step"]) < rank and (onto in fixed or (onto and _is_part(n) and name in fixed)):
                        fixed |= {name, onto}
            assert set(s["bench"]) == fixed and len(s["bench"]) == len(fixed), s["id"]
    assert staged == Counter(list(by_name))


def _held_by(by_name: dict, riding: dict, name: str) -> list[str]:
    """The parts a node sits on, nearest first: a fastener's is the part it is put into, a part's the part it rides
    on, and so on up to the part that reaches the machine."""
    n = by_name[name]
    at = n["seat"] if "hw" in n else riding.get(name)
    out = []
    while at:
        out.append(at)
        at = riding.get(at)
    return out


def test_a_stage_plays_in_the_order_the_parts_are_fitted(model, facts, by_name):
    """On a stage's own clock, from apart (0) to fitted (1): its T-nuts go in, then its nuts, then its parts, then
    its screws, and its cables fade in last. Each of its nodes comes in along its own way on (a part fitted on a
    bench, its way onto what it rides on) or, where it has none, fades in. A part brings with it everything put on
    it before, and the nuts and T-nuts this step puts in it: on the machine a body arrives as one. Nothing else
    moves, and a step that fits nothing moves nothing and lights what it works on."""
    riding = facts["build"]["rides_on"]

    def act(n: dict) -> str:
        return "cables" if n["run"] else "parts" if "hw" not in n else "nuts" if n["hw"] in GB.NUTS else n["hw"]

    brought = 0
    for key, page in model["pages"].items():
        for s in page.get("stages", []):
            own, moves, fades = s["nodes"], s["moves"], s["fades"]
            if not own:
                assert not moves and not fades and s["lit"], s["id"]
                continue
            bench = s["bench"] is not None
            spans = defaultdict(set)
            for name in own:
                n = by_name[name]
                fit = n["bench_fit"] if bench and _is_part(n) else n["fit"]
                if fit["dist"]:
                    t0, t1, *offset = moves[name][0]
                    assert offset == [round(v * fit["dist"], 1) for v in fit["dir"]], (s["id"], name)
                else:
                    assert name in fades, (s["id"], name)
                    t0, t1 = fades[name] if name not in moves else (None, None)
                if t0 is not None:
                    assert 0 <= t0 < t1 <= 1, (s["id"], name)
                    spans[act(n)].add((t0, t1))
            played = [a for a in ACTS if spans[a]]
            assert all(len(spans[a]) == 1 for a in played), s["id"]
            clock = [t for a in played for t in next(iter(spans[a]))]
            assert clock == sorted(clock), s["id"]
            follows = set()
            for part in own:
                if act(by_name[part]) != "parts":
                    continue
                with_it = {m for m, n in by_name.items() if part in _held_by(by_name, riding, m)
                           and (model["nodes"][m]["at"] < s["rank"] or (m in own and act(n) in ("tnuts", "nuts")))}
                follows |= with_it
                brought += bool(with_it) and not bench
                if part in moves:
                    assert all(moves[part][0] in moves.get(m, []) for m in with_it), (s["id"], part)
                else:
                    assert all(m in fades for m in with_it), (s["id"], part)
            assert set(moves) | set(fades) == set(own) | follows, s["id"]
    assert brought > 20


def test_each_chapter_links_the_chapters_either_side(site, facts):
    """A chapter page says which chapter it is of how many and links the one before (the first: Before you start),
    the one after and the list of every part; it holds its links, then its 3D view, then its kit list, then its
    cards."""
    chapters = facts["build"]["chapters"]
    for k, (c, path) in enumerate(_chapter_pages(site, facts)):
        text = path.read_text()
        nav = re.search(r'<nav class="mad-steps-nav".*?</nav>', text, re.S).group(0)
        before = re.search(r'<a rel="prev" href="([^"]+)"', nav).group(1)
        after = re.search(r'<a rel="next" href="([^"]+)"', nav)
        assert before == (f"ch-{chapters[k - 1]['key']}.html" if k else "start.html"), c["key"]
        assert (after.group(1) if after else None) == (f"ch-{chapters[k + 1]['key']}.html" if k + 1 < len(chapters) else None), c["key"]
        assert f"Chapter {k + 1} of {len(chapters)}" in nav and '<a href="index.html">All parts</a>' in nav, c["key"]
        assert f">{k + 1}. {c['title']}</h1>" in text, c["key"]
        places = [text.index(mark) for mark in ('class="mad-steps-nav"', 'class="mad-view"', 'class="mad-kit"', 'class="mad-cards"')]
        assert places == sorted(places), c["key"]
        takes = [facts["build"]["steps"][s] for s in c["steps"]]
        assert ('class="pagebom"' in text[places[2]:places[3]]) == any(s["records"] or s["printed"] for s in takes), c["key"]


def test_the_page_script_parses(site, tmp_path):
    if not shutil.which("node"):
        pytest.skip("node is not installed")
    module = tmp_path / "guide.mjs"
    shutil.copy(site / "assets" / "guide.js", module)
    assert subprocess.run(["node", "--check", str(module)], capture_output=True, text=True).stderr == ""


def test_each_view_is_in_its_page_before_the_script_runs(site, model):
    """A page arrives with its view's controls, canvas and panel in place, so nothing moves when the model loads:
    the controls its view has no use for are hidden, the rest are there. A view plays one step at a time."""
    controls = ("play", "restart", "scrub", "check", "stages", "earlier", "later", "reset", "canvas")
    for key, page in model["pages"].items():
        text = (site / f"{key}.html").read_text()
        view = re.search(rf'<div class="mad-view" data-page="{key}">(.*?)<div class="mad-info"[^>]*>[^<]*</div></div>', text, re.S)
        assert view, key
        stages = page.get("stages", [])
        want = set() if any(s["moves"] or s["fades"] for s in stages) else {"play", "restart", "scrub"}
        want |= set() if stages else {"check"}
        want |= set() if len(stages) > 1 else {"stages"}
        found = re.findall(r'class="mad-(\w+)"([^>]*)>', view.group(1))
        assert {name for name, _ in found} == {*controls, "bar", "scope"}, key
        assert {name for name, rest in found if rest.endswith(" hidden")} == want, key


def test_the_readme_sections_the_steps_cite_are_guide_pages(site, facts, guide):
    """Every section a step cites, and every section a chapter's intro links, is a reference page of the guide. No
    page links the README for a section the guide carries."""
    steps = facts["build"]["steps"]
    cited = {GB.anchor(s["see"]) for s in steps.values() if s["see"]}
    cited |= set().union(*(GB.anchors(c["intro"]) for c in facts["build"]["chapters"]))
    assert cited and cited <= set(guide.links.local)
    for a in cited:
        assert _resolves(site, site / "index.html", GB.html(guide.links.local[a])), a
    for a in guide.reference:
        assert (site / "readme" / f"{a}.html").exists(), a
    out = []
    for page in site.rglob("*.html"):
        out += [u for u in _parse(page).links if "/README.md#" in u and u.split("#")[1] in guide.links.local]
    assert out == []


# --- the first page and the pages before the build --------------------------------------------------------
def test_the_first_page_lists_every_part_with_its_step_and_where_to_get_it(site, facts, model, guide):
    """One row per bought part and per printed part: the quantity the bill of materials has, a link to each card
    that carries its chip with a count (a tool: each card that names it; what is in hand before the first step:
    Before you start), its seller's page (a printed part's STL and STEP; a seller with no page, the boards' PCB
    house, as plain text) and its sheet. Above the list: the way in to the first chapter and to Before you start,
    then every chapter with its number of steps."""
    build = facts["build"]
    index = site / "index.html"
    rows = _rows(index).rows
    labels = guide.labels
    bom = {r["Name in documentation"]: r["Qty"] for r in csv.DictReader((site / "index_BOM.csv").open(), delimiter="\t")}
    assert set(rows) == {GB.record_key(r["id"]) for r in facts["records"]} | {GB.printed_key(p["name"]) for p in facts["printed"]}
    carried = defaultdict(list)
    for c, path in _chapter_pages(site, facts):
        for card in _cards(path):
            for item, qty, _ in card["chips"]:
                if qty is not None:
                    carried[item].append(f"{path.name}#{card['step']}")
            for tool in card["tools"]:
                t = build["tools"][tool]
                if t["record"] or t["printed"]:
                    item = GB.record_key(t["record"]) if t["record"] else GB.printed_key(t["printed"])
                    carried[item].append(f"{path.name}#{card['step']}")
    start_only = 0
    for key, row in rows.items():
        qty, name, steps, source, sheet = (c.strip() for c in row["cells"])
        kind, _, ident = key.partition("-")
        assert row["id"] == f"bom-{key}" and qty == bom[labels[ident]] and name == labels[ident], key
        assert f"{'Parts' if kind == 'r' else 'Printed'}/{ident}.html" == row["links"][-1], key
        fitted = [u for u in row["links"] if re.fullmatch(r"ch-[\w-]+\.html#[\w-]+|start\.html", u)]
        before = build["before"]["records" if kind == "r" else "printed"].get(ident) and not carried[key]
        assert fitted == (["start.html"] if before else []) + carried[key], key
        assert fitted and all(_resolves(site, index, u) for u in fitted), key
        assert [href for _, href in model["items"][key]["steps"]] == fitted, key
        assert [label for label, _ in model["items"][key]["steps"]] == [t.strip() for t in steps.split(",")], key
        assert [label for label, href in model["items"][key]["steps"] if href != "start.html"] == \
            [build["steps"][u.split("#")[1]]["number"] for u in fitted if u != "start.html"], key
        start_only += fitted == ["start.html"]
        assert row["show"] == bool(model["items"][key]["nodes"]), key
    assert start_only
    for r in facts["records"]:
        row = rows[GB.record_key(r["id"])]
        label, url = GB.source_link(r["primary"], r)
        sellers = [u for u in row["links"][:-1] if not re.fullmatch(r"ch-[\w-]+\.html#[\w-]+|start\.html", u)]
        assert sellers == ([url] if url else []) and label in row["cells"][3], r["id"]
    for p in facts["printed"]:
        links = rows[GB.printed_key(p["name"])]["links"]
        assert [e for e in ("stl", "step") if any(urlparse(u).path.endswith(f"/{p['name']}.{e}") for u in links)] == ["stl", "step"]
    home = index.read_text()
    first = build["chapters"][0]
    assert f'<a class="mad-button" href="ch-{first["key"]}.html">Start building: {first["title"]}</a>' in home
    assert re.search(rf'<a class="mad-button mad-continue" href="ch-{first["key"]}\.html" hidden>Continue</a>', home)
    assert '<a href="start.html">Before you start' in home
    places = [home.index(mark) for mark in ('class="mad-start"', "The chapters</h2>", 'class="mad-explorer"')]
    assert places == sorted(places)
    assert f"{GB.VERSIONS}</h2>" not in home
    pinned = {"machine": "machine-v9.9", "sections": {"frame": {"tag": "frame-v9.9", "url": "https://example.org/f", "date": "2026-01-02"}}}
    released = GB.Guide(facts, pinned).overview()
    assert f"## {GB.VERSIONS}" in released and "| Frame | [frame-v9.9](https://example.org/f) | 2026-01-02 |" in released
    assert [name for name in GB.SECTIONS.values() if f"| {name} |" in released] == ["Frame"]
    listed = re.findall(r'<li><a href="(ch-[\w-]+)\.html"[^>]*>([^<]+)</a>: (\d+) steps? '
                        r'<span class="mad-progress" data-chapter="([\w-]+)"></span></li>', home)
    assert listed == [(f"ch-{c['key']}", c["title"], str(len(c["steps"])), c["key"]) for c in build["chapters"]]


def _counted(n: int, what: str) -> str:
    return f"{n} {what}{'' if n == 1 else 's'}"


def test_before_you_start_is_a_checklist(site, facts, guide, L):
    """One sentence, then four things to do, in order: each one line with a tick box of its own and one link, to
    the page that has its detail. The line gives the number that matters, counted here from the model and the buy
    list: the orders and their total, the two boards, the printed parts and their files, the tools."""
    text = (site / "start.html").read_text()
    head, items = re.search(r'<h1 id="before-you-start">[^<]*</h1>(.*?)<ol class="mad-todo">(.*?)</ol>', text, re.S).groups()
    (sentence,) = re.findall(r"<p>(.*?)</p>", head, re.S)
    assert len(re.findall(r"[.!?](?:\s|$)", sentence)) == 1
    lines = re.findall(r'<li id="([\w-]+)">(.*?)</li>', items, re.S)
    assert [key for key, _ in lines] == [f"start-{key}" for key, _ in TODO]
    counts = VE.bought_counts(L)
    orders = sum(1 for rows in VE.shop_lists().values() if any(r.id not in GB.BOARD_FILES for r in rows))
    tools = facts["build"]["tools"]
    shown = [f"{_counted(orders, 'order')}, {GB.money(VE.build_costs(counts)[0])} priced",
             ", ".join(guide.labels[k] for k in GB.BOARD_FILES),
             f"{sum(p['qty'] for p in facts['printed'])} parts from {_counted(len(facts['printed']), 'file')}",
             f"{_counted(len(tools), 'tool')}; {sum(1 for t in tools.values() if t['record'])} you may need to buy"]
    for (key, line), (_, target), says in zip(lines, TODO, shown, strict=True):
        assert re.findall(r"<input[^>]*>", line) == [f'<input type="checkbox" class="mad-tick" data-tick="{key}">'], key
        assert re.findall(r'<a href="([^"]+)"', line) == [target] and _resolves(site, site / "start.html", target), key
        assert f": {says}. <a" in line, key


class _Cells(HTMLParser):
    """A page's table rows: per row its cells (each its text, its links and the ids in it), the id of the heading
    it is under and the link of the bold line over its table."""

    def __init__(self):
        super().__init__()
        self.rows = []
        self._under = self._over = self._row = None
        self._bold = False

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "h2":
            self._under = a.get("id")
        elif tag == "strong":
            self._bold = True
        elif tag == "tr":
            self._row = []
        elif tag == "td" and self._row is not None:
            self._row.append({"text": "", "links": [], "ids": []})
        elif tag == "a" and self._row:
            self._row[-1]["links"] += [a["href"]] if a.get("href") else []
            self._row[-1]["ids"] += [a["id"]] if a.get("id") else []
        elif tag == "a" and self._bold and a.get("href"):
            self._over = a["href"]

    def handle_endtag(self, tag):
        if tag == "strong":
            self._bold = False
        elif tag == "tr":
            if self._row:
                self.rows.append({"under": self._under, "over": self._over, "cells": self._row})
            self._row = None

    def handle_data(self, data):
        if self._row:
            self._row[-1]["text"] += data


def _table_rows(path: Path) -> list[dict]:
    p = _Cells()
    p.feed(path.read_text())
    return p.rows


def test_the_checks_page_has_every_arrival_check_once(site):
    """Every check done on a bought part as it arrives is a row: under the heading for when it is done, in its
    part's table, with how it is done and what is accepted. The page gives those sections in the order the checks
    are done, carries the README's anchor for them, and names no parameter of the model. Every check of every
    part, whenever it is done, is on the part's sheet in full, with what to do with a part outside it."""
    path = site / "checks.html"
    text = path.read_text()

    def said(words: str) -> str:
        return " ".join(GB.cell(words).split())

    got = Counter((row["under"], row["over"], *(" ".join(c["text"].split()) for c in row["cells"])) for row in _table_rows(path))
    want = Counter((GB.anchor(c.when), f"Parts/{r.id}.html", said(c.what), said(c.how), said(VE.accepted_text(replace(c, param=""))))
                   for r in S.RECORDS for c in r.checks if c.when in GB.ON_ARRIVAL)
    assert got == want
    assert max(got.values()) == 1
    assert set(GB.ON_ARRIVAL) < set(S.WHENS)
    assert re.findall(r'<h2 id="([\w-]+)">', text) == [GB.anchor(w) for w in S.WHENS if w in GB.ON_ARRIVAL]
    assert 'id="arrival-checks"' in text and "modelled as" not in text


def test_every_check_is_on_its_parts_sheet(site, facts):
    for r in facts["records"]:
        if r["checks"]:
            sheet = unescape(re.sub(r"<[^>]+>", "", (site / "Parts" / f"{r['id']}.html").read_text()))
            assert [x["what"] for x in r["checks"] if GB.check_text(x) not in sheet] == [], r["id"]


def test_the_tools_page_names_every_tool_and_where_it_comes_from(site, facts):
    """One row per tool the build uses, in buildorder's order: its name and where it comes from: its sheet and its
    seller for one that is bought for this build, its sheet for one that is printed."""
    build = facts["build"]
    records = {r["id"]: r for r in facts["records"]}
    rows = _table_rows(site / "tools.html")
    assert [row["cells"][0]["ids"] for row in rows] == [[GB.tool_anchor(k)] for k in build["tools"]]
    for row, (key, tool) in zip(rows, build["tools"].items()):
        name, source = row["cells"]
        assert name["text"].strip() == tool["name"], key
        if tool["record"]:
            _, url = GB.source_link(records[tool["record"]]["primary"], records[tool["record"]])
            assert source["links"] == [f"Parts/{tool['record']}.html", *([url] if url else [])], key
        elif tool["printed"]:
            assert source["links"] == [f"Printed/{tool['printed']}.html"], key
        else:
            assert source["links"] == [] and not source["text"].strip(), key


def test_every_node_of_the_3d_view_says_what_it_is(site, facts, model):
    """Every node is a part of the list (or a cable that comes on its device, whose page is its row of the cut
    list), each part's nodes are the model's, a node's parts are counted as the model counts them, a cable is the
    wire it is cut from and what its ends take, and every page it names is there."""
    assert set(model["nodes"]) == {n["name"] for n in facts["nodes"]}
    listed = Counter(n for it in model["items"].values() for n in it["nodes"])
    on_cables = set()
    for n in facts["nodes"]:
        m = model["nodes"][n["name"]]
        assert listed[n["name"]] or m["cut"], n["name"]
        assert all(n["name"] in model["items"][key]["nodes"] for key, _ in m["items"]), n["name"]
        assert bool(m["cut"]) == bool(n["run"]), n["name"]
        if n["run"]:
            assert m["cut"].startswith("harness.html#") and _resolves(site, site / "index.html", m["cut"]), n["name"]
            run = harness.RUN[n["run"]]
            wire = [VE.WIRE_RECORDS[harness.BUY[run.wire]]] if run.wire in harness.BUY else []
            assert [key for key, _ in m["items"]][:len(wire)] == [GB.record_key(k) for k in wire], n["name"]
            on_cables |= {key for key, _ in m["items"]}
        elif "hw" in n:
            assert dict(m["items"]) == {GB.record_key(k): c for k, c in n["group"].items()}, n["name"]
        elif n["print"]:
            assert m["items"] == [[GB.printed_key(n["print"]), 1]], n["name"]
    assert on_cables == {GB.record_key(k) for k in [*VE.WIRE_RECORDS.values(), *harness.terminations()]}
    assert set(listed) <= set(model["nodes"])
    for key, it in model["items"].items():
        assert _resolves(site, site / "index.html", it["sheet"]), key
        assert all(_resolves(site, site / "index.html", href) for _, href in it["steps"]), key
        if it["nodes"]:
            kind, _, ident = key.partition("-")
            sheet = site / ("Parts" if kind == "r" else "Printed") / f"{ident}.html"
            assert f"index.html#bom-{key}" in sheet.read_text(), key


def test_the_bom_is_grouped_as_the_buy_list_is(site, facts, guide):
    rows = list(csv.DictReader((site / "index_BOM.csv").open(), delimiter="\t"))
    category = {row["Name in documentation"]: row["Category"] for row in rows}
    for r in facts["records"]:
        assert category[guide.labels[r["id"]]] == GB.category(r["group"]), r["id"]


def test_no_link_starts_at_the_server_root(site):
    rooted = {u for page in site.rglob("*.html") for u in _parse(page).links if u.startswith("/") and not u.startswith("//")}
    assert rooted == set()


def test_a_preview_says_it_is_not_a_release(site, facts):
    sha = facts["commit"]["sha"][:10]
    for page in ("index.html", "buy.html"):
        assert re.search(rf"Preview, not a release\..*{sha}", (site / page).read_text(), re.S)
