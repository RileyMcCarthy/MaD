"""The build guide (guide/): its steps are the README's, every part of the model goes on at exactly one of them
in an order the screws allow, every node of its 3D model goes on along a way that was tried against the model,
and the site it builds lists every bought part with the model's quantity on its first page beside the whole
machine, shows each step's parts coming together in the order they are fitted, orders each part from its one
seller in that seller's units with the buy list's totals, keeps the workshop out of both, links Amazon only as
a search, gives every printed part its files and plates, says of every node of the 3D view what it is and where
to get it, carries the README sections its words point to, and has no broken link of its own.

The site build needs GitBuilding (guide/requirements.txt; GITBUILDING names the executable): without it those
tests are skipped. three.js is not needed here: stand-in files take its place.
"""

import csv
import json
import os
import re
import shutil
import subprocess
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

GANTRY = Path(__file__).resolve().parent

import pytest

import numpy as np
import trimesh

import assembly as A
import hardware as HW
import harness
import sourcing as S
import viewer_export as VE
from guide import build as GB
from guide import buildsteps as B
from guide import facts as GF
from guide import fit as FIT
from tools import accesscheck as AC
from tools import release as R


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
def fitted(L):
    """[(the part that lists a screw, the screw, the part it is fitted with)] for every screw of the model."""
    static, at_zero = A.static_parts(L), A._moving_at_zero()
    boxed = GF.Boxed(static | at_zero)
    return [(lister, f, GF.fitted_with(lister, f, at_zero if lister in at_zero else static, boxed)[0])
            for lister, f in VE._owners(L)]


@pytest.fixture(scope="module")
def model_nodes(L):
    return set(A.static_parts(L)) | set(A._moving_at_zero()) | {r.part for r in harness.RUNS} | {GF.BELT}


def _is_part(n: dict) -> bool:
    return "hw" not in n and not n["run"]


# --- the steps ------------------------------------------------------------------------------------
def test_every_readme_step_is_a_guide_step(facts):
    readme = [s.id for s in B.steps()]
    assert readme == [str(n) for n in range(1, len(readme) + 1)]
    assert [s["id"] for s in facts["order"]["steps"]] == readme
    assert set(B.step_ids()) | {GF.START} == set(facts["steps"])


def test_build_order_and_bench_name_readme_steps():
    assert [step for step, _ in AC.BUILD_ORDER if step not in B.step_ids()] == []
    bench = next(s for s in B.steps() if s.id == B.BENCH_STEP)
    assert set(B.BENCH) == {x.title for x in bench.subs}
    assert B.BELT_STEP in B.step_ids()
    for title, named in B.STAGES.items():
        step = next(s for s in B.steps() if s.title == title)
        for key in named:
            if isinstance(key, int):
                assert not step.subs[key - 1].id and not step.subs[key - 1].title, (title, key)
            else:
                assert key in {x.title for x in step.subs}, (title, key)
    assert set(B.SLOTS_STEP) == set(AC.SLOTS_LOADED)
    for extrusion, step in B.SLOTS_STEP.items():
        assert B.rank(step) < B.rank(B.part_steps()[AC.SLOTS_LOADED[extrusion]])


def test_the_bullets_without_a_number_name_every_part_their_step_fits(facts):
    """Where a step's bullets have no numbers, each part the step's own line fits is in exactly one of them."""
    for step, named in facts["stages"].items():
        fitted = {n["name"] for n in facts["nodes"] if n["step"] == step and _is_part(n) and n["name"] != GF.BELT}
        parts = [p for names in named.values() for p in names]
        assert len(parts) == len(set(parts)), step
        assert set(parts) == fitted, step
        assert len(named) == len(B.STAGES[next(s.title for s in B.steps() if s.id == step)])


def test_every_model_node_is_fitted_at_exactly_one_step(facts, model_nodes):
    names = [n["name"] for n in facts["nodes"]]
    assert len(names) == len(set(names))
    parts = {n for n in names if not n.startswith(GF.HW_PREFIX)}
    assert parts == model_nodes
    assert [n["name"] for n in facts["nodes"] if n["step"] not in B.step_ids()] == []
    placed = Counter(n for s in facts["steps"].values() for n in s["nodes"])
    assert {n for n, k in placed.items() if k != 1} == set() and set(placed) == set(names)


def test_every_name_the_steps_use_is_a_part(model_nodes):
    named = {n for _, names in AC.BUILD_ORDER for n in names} | {n for names in B.BENCH.values() for n in names}
    named |= {n for stages in B.STAGES.values() for names in stages.values() for n in names}
    named |= set(B.RIDES_ON) | set(B.RIDES_ON.values()) | set(B.FITTED_FROM) | set(B.APPEARS)
    named |= set(B.PRESSED_INTO) | {n for names in B.PRESSED_INTO.values() for n in names}
    assert named - model_nodes == set()


def test_a_lead_in_keeps_the_readmes_mark():
    """A sub-step's bold lead-in ends as the README ends it: a bay's with its colon, a bench item's with its stop."""
    readme = B.README.read_text()
    subs = [x for s in B.steps() for x in s.subs if x.title]
    assert {x.stop for x in subs} == {".", ":"}
    for x in subs:
        assert f"**{x.title}{x.stop}**" in readme, x.title


def test_no_part_goes_on_before_what_it_needs(fitted):
    ranks = [B.rank(step) for step, _ in AC.BUILD_ORDER]
    assert ranks == sorted(ranks)
    late = []
    for _, f, owner in fitted:
        at = B.rank(B.fastener_step(owner, f))
        if B.rank(B.part_steps()[owner]) < at:
            late.append((owner, "screw after its part"))
        late += [(owner, p) for p in f.before if p in B.part_steps() and B.rank(B.part_steps()[p]) < at]
    assert late == []


def test_cables_go_in_after_the_bench_and_by_the_harness_step():
    for r in harness.RUNS:
        assert B.rank(B.BENCH_STEP) < B.rank(B.cable_step(r.id)) <= B.rank(B.harness_step())


def test_per_step_counts_add_up_to_the_model(facts, L):
    counts = VE.bought_counts(L)
    total = Counter()
    for s in facts["steps"].values():
        total.update(s["records"])
    for r in facts["records"]:
        want = counts[r["id"]] if r["id"] not in VE.NOT_DRAWN else GF._undrawn_count(S.record(r["id"]))
        assert total[r["id"]] == pytest.approx(want), r["id"]
    printed = Counter()
    for s in facts["steps"].values():
        printed.update(s["printed"])
    assert {p["name"]: p["qty"] for p in facts["printed"]} == dict(printed)


def test_every_printed_copy_is_one_printed_part(facts):
    for p in facts["printed"]:
        assert p["release"] is not None, p["name"]
        assert len(p["nodes"]) == (0 if p["step"] else p["qty"]), p["name"]
        assert p["kit_plate"]["number"] >= 1 and p["release"]["plate"]["number"] >= 1, p["name"]


def test_a_group_in_the_3d_view_lists_what_it_is_made_of(facts, L):
    """A step's screw, nut and T-nut nodes together hold every record of the screws whose part goes on there."""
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


def test_a_group_says_at_which_step_each_of_its_parts_goes_in(facts, fitted, L):
    """A screw goes in on the bench or with the part it is fitted with (the last to go on of the part that lists
    it, the part its nut lies in and the parts it passes through), its T-nut then or when its extrusion's slots
    are loaded: each node says so of each of its parts, and a screw put in on the bench is shown from the step its
    part reaches the machine at."""
    static = A.static_parts(L)
    want = Counter()
    for lister, f, owner in fitted:
        extrusion = AC._extrusion_of(f, static) if f.entry is not None else None
        for rid, kind in VE.fastener_parts(lister, f):
            want[rid, B.tnut_step(owner, f, extrusion) if kind == "tnuts" else B.fastener_step(owner, f)] += 1
    got = Counter()
    for n in facts["nodes"]:
        if n["name"].startswith(GF.HW_PREFIX):
            assert {rid: sum(at.values()) for rid, at in n["fitted"].items()} == n["group"], n["name"]
            got.update({(rid, s): c for rid, at in n["fitted"].items() for s, c in at.items()})
            assert n["step"] == B.part_steps()[n["owner"]] or (n["hw"] == "tnuts" and n["step"] in B.SLOTS_STEP.values())
    assert got == want
    assert any(s != n["step"] for n in facts["nodes"] for at in n["fitted"].values() for s in at)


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
            r = GF.SHANK_RING * float(f.size[1:])
            for a in np.radians(range(0, 360, 45)):
                start = np.array(f.head) + GF.SHANK_ENDS * axis + r * (np.cos(a) * e1 + np.sin(a) * e2)
                reach = f.length - 2 * GF.SHANK_ENDS
                early += [(name, p) for p in later if solids.free(start, axis, reach, [p]) < reach]
    assert sorted(set(early)) == []
    assert {n["host"]: n["owner"] for n in by_name.values() if n.get("host") and AC.on_before(n["owner"], n["host"])} == {}
    owners = {n["owner"] for n in by_name.values() if "hw" in n}
    assert {"usb_block", "jack_block", "belt_clamp", "edge_board", "rl_carrier", "wago_holder", "lower_jaw", "lower_washers"} <= owners


# --- how the parts come together ----------------------------------------------------------------------
def _way(fit: dict) -> str:
    return "".join("+-"[v < 0] + "xyz"[k] for k, v in enumerate(fit["dir"]) if abs(v) > 1e-6)


def test_a_part_that_rides_on_another_arrives_with_it_and_after_it(model_nodes):
    order = AC.arrival()
    steps = B.part_steps()
    for part, on in B.RIDES_ON.items():
        assert {part, on} <= model_nodes, part
        assert steps[part] == steps[on] and order[on] < order[part], part
        assert B.root(part) not in B.RIDES_ON, part
    for title, names in B.BENCH.items():
        for part in names:
            if B.RIDES_ON.get(part) in names:
                assert names.index(B.RIDES_ON[part]) < names.index(part), (title, part)


def test_every_node_has_a_way_on(facts, by_name):
    """A unit direction and a travel no shorter than a screw's least and no longer than a body's most, or shown in
    place; a riding part has its body's, and its own way onto what it rides on."""
    for n in facts["nodes"]:
        for fit in [n["fit"]] + ([n["bench_fit"]] if "bench_fit" in n else []):
            length = float(np.linalg.norm(fit["dir"]))
            assert (fit["dist"] == 0 and length == 0) or (abs(length - 1) < 1e-3 and FIT.SCREW_MIN <= fit["dist"] <= FIT.FAR), n["name"]
        if _is_part(n):
            assert n["fit"] == by_name[n["body"]]["fit"], n["name"]
            assert ("bench_fit" in n) == (n["name"] in B.RIDES_ON), n["name"]


def test_only_the_parts_declared_so_are_shown_in_place(facts):
    """Every other part moves: the first body stands where it is, the belt and the cables are laid, and
    buildsteps.APPEARS names the parts with no single way in."""
    first = next(iter(FIT.bodies(facts)))
    still = {n["name"] for n in facts["nodes"] if "hw" not in n and not n["fit"]["dist"]}
    cables = {n["name"] for n in facts["nodes"] if n["run"]}
    assert still == cables | {GF.BELT} | set(FIT.bodies(facts)[first]) | (set(B.APPEARS) - set(B.RIDES_ON))
    assert {n["name"] for n in facts["nodes"] if "bench_fit" in n and not n["bench_fit"]["dist"]} == set(B.APPEARS) & set(B.RIDES_ON)


def test_the_parts_go_on_the_way_the_readme_says(by_name):
    machine = {"spoke_f": "-y", "spoke_r": "+y", "column": "+z", "idler_pulley": "-z", "idler_shaft": "+x",
               "idler_guard": "-y", "cell_plate": "-y", "cable_cover": "+y", "encoder_cover": "+x", "motor_cover": "+x",
               "head_cap": "+z", "drip_tray": "-y", "foot_hood": "+z", "estop": "-y+z", "rocker": "-y+z",
               **{f"tray_{q}": "-z" for q in "fl fr rl rr".split()}, **{f"lid_{q}": "+z" for q in "fl fr rl rr".split()}}
    bench = {"usb_plate": "-x", "ctrl_adapter": "-x", "prop_plug": "-x", "upper_grip": "-y", "load_cell": "-z",
             "mgn_carriage": "+z", **{f"foot_{q}": "-z" for q in "fl fr rl rr".split()},
             **{f"foot_pad_{q}": "-z" for q in "fl fr rl rr".split()}}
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
    assert FIT.way(solids, ["peg"], [])["by"] == "base"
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


def test_a_nut_goes_in_along_an_open_way(facts, by_name, hardware, solids):
    """Along a machine axis, clear of the parts of its own body where its trap is in one of them, else of what is
    on the machine before its body."""
    nuts = [n for n in facts["nodes"] if n.get("hw") in GB.NUTS]
    for n in nuts:
        fit = n["fit"]
        if not fit["dist"]:
            continue
        assert tuple(fit["dir"]) in FIT.AXES, n["name"]
        mine = FIT.bodies(facts)[n["body"]]
        there = mine if n["host"] in mine else FIT.in_the_way(facts, n["body"])
        assert solids.blocked([n["name"]], there, fit["dir"], AC.CORRIDOR_OUT) <= FIT.CLEAR, n["name"]
    assert sum(1 for n in nuts if n["fit"]["dist"]) >= 0.9 * len(nuts)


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
    info = R.printed(L)
    plan = R.kit_plates(info, Path())
    copies = Counter()
    first = {}
    for k, plate in enumerate(plan, start=1):
        for o in plate["objects"]:
            copies[Path(o["path"]).stem] += o["count"]
            first.setdefault(Path(o["path"]).stem, k)
    assert copies == Counter({name: d["qty"] for name, d in info.items()})
    assert {p["name"]: p["kit_plate"]["number"] for p in facts["printed"]} == first
    assert {p["name"]: p["colour"] for p in facts["printed"]} == {name: R.colour(name) for name in info}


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
        if tag == "input" and self.forms:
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
    """The reference build orders each record from its seller; the budget build from its budget option's seller,
    plus the reference parts a budget option keeps. Only a named exception has a second seller."""
    records = {r["id"]: r for r in facts["records"]}
    for plan in ("reference", "budget"):
        for shop, lines in facts["plans"][plan].items():
            for x in lines:
                r = records[x["record"]]
                own = r["budget"]["primary"] if x["budget"] else r["primary"]
                assert x["source"]["seller_pn"] == own["seller_pn"] and x["source"]["shop"] == shop, (plan, r["id"])
    assert {r["id"] for r in facts["records"] if r["second_seller"]} == set(facts["exceptions"])
    workshop = set(facts["workshop"])
    assert workshop and not workshop & {x["record"] for p in facts["plans"].values() for ls in p.values() for x in ls}


def test_the_bom_lists_every_bought_part_with_the_models_quantity(site, facts):
    rows = list(csv.DictReader((site / "index_BOM.csv").open(), delimiter="\t"))
    labels = GB.Guide(facts, None).labels
    by_label = {row["Name in documentation"]: row["Qty"] for row in rows}
    total = Counter()
    for s in facts["steps"].values():
        total.update(s["records"])
    for r in facts["records"]:
        assert by_label[labels[r["id"]]] == GB.qty_text(total[r["id"]]), r["id"]
    for p in facts["printed"]:
        assert by_label[labels[p["name"]]] == str(p["qty"]), p["name"]


def _plan_units(facts, budget, shop):
    want = Counter()
    for _, x in GB.plan(facts, budget)[shop]:
        want.update({pn: x["source"]["units"] for pn in GB.part_numbers(x["source"])})
    return want


def _fastadd_units(fields: dict[str, str]) -> Counter:
    n = sum(1 for k in fields if k.startswith("part"))
    assert set(fields) == {f"{k}{i}" for i in range(1, n + 1) for k in ("part", "qty", "cref")}
    return Counter({fields[f"part{i}"]: int(fields[f"qty{i}"]) for i in range(1, n + 1)})


@pytest.mark.parametrize("which", ["reference", "budget"])
def test_the_digikey_order_carries_every_line_in_digikeys_units(site, facts, which):
    """One button (a form) and, as its fallback, links in order and a CSV: each carries every line, once."""
    want = _plan_units(facts, which == "budget", GB.DIGIKEY)
    assert all(isinstance(n, int) and n > 0 for n in want.values())
    rows = list(csv.DictReader((site / "assets" / "buy" / f"digikey-{which}.csv").open()))
    assert Counter({r["Digi-Key Part Number"]: int(r["Quantity"]) for r in rows}) == want
    assert len(rows) == len(want)
    page = _parse(site / "buy.html")
    plan = {"reference": 0, "budget": 1}[which]
    form = page.forms[plan]
    assert form["action"] == f"{GB.FASTADD}?newcart=true" and form["method"] == "post"
    assert _fastadd_units(form["fields"]) == want
    links = [u for u in page.links if u.startswith(GB.FASTADD)]
    runs, run = [], []
    for u in links:
        if "newcart=true" in u:
            run = []
            runs.append(run)
        run.append(u)
    got = Counter()
    for u in runs[plan]:
        assert len(u) <= GB.FASTADD_MAX
        got += _fastadd_units({k: v[0] for k, v in parse_qs(urlparse(u).query).items() if k != "newcart"})
    assert got == want and len(runs) == 2
    text = (site / "buy.html").read_text()
    lines = len(GB.plan(facts, which == "budget")[GB.DIGIKEY])
    numbers = len(want)
    assert f"Add all {numbers} part numbers to a new Digi-Key cart" in text
    assert re.search(rf"Digi-Key: {lines} lines \({numbers} part numbers\)" if numbers != lines else
                     rf"Digi-Key: {lines} lines,", text), (which, lines, numbers)


def test_the_buy_pages_totals_are_the_buy_lists(site, L):
    """Both builds' totals and every shop's subtotal are viewer_export's (the README's), and the workshop is a page
    of its own with its two subtotals (every line, and with its budget options), optional and in neither build."""
    counts = VE.bought_counts(L)
    reference, budget, _ = VE.build_costs(counts)
    buy = (site / "buy.html").read_text()
    for x in (reference, budget):
        assert GB.money(x) in buy
    plans = dict(zip((False, True), re.split(r"<h2[^>]*>Budget build</h2>", buy)))
    for is_budget, part in plans.items():
        for shop, total in VE.shop_totals(counts, is_budget).items():
            if total:
                assert re.search(rf"{re.escape(shop)}: \d+ lines?[^,]*, {re.escape(GB.money(total))} priced", part), (is_budget, shop)
    workshop = (site / "workshop.html").read_text()
    every, cheaper = (GB.money(VE.workshop_cost(counts, budget=b)) for b in (False, True))
    assert (f"Workshop subtotal, every line: <strong>{every}</strong>; with its budget options taken: "
            f"<strong>{cheaper}</strong>") in workshop
    assert every in buy and cheaper in buy
    assert "buy only what you do not already have" in workshop and "buy only what you do not already have" in buy
    for r in VE.workshop():
        assert f"Parts/{r.id}.html" in workshop, r.id
        if r.budget:
            assert VE.budget_seller(r).split(",")[0] in re.sub(r"<[^>]+>", "", workshop), r.id
    for is_budget in plans:
        assert all(r.group != S.WORKSHOP for shop in VE.shop_lists(counts, is_budget).values() for r, *_ in shop)


def test_a_budget_option_that_buys_nothing_says_so(site, facts):
    """A screw cut from a longer one's pack names that pack; a part printed in the other colour buys nothing. Each
    says so on its sheet and on the page that lists it: the buy page, or the workshop page for a workshop line."""
    labels = GB.Guide(facts, None).labels
    none = [r for r in facts["records"] if r["budget"] and r["budget"]["primary"] is None]
    assert {bool(r["budget"]["cut_from"]) for r in none} == {True, False}
    assert {r["id"] in facts["workshop"] for r in none} == {True, False}
    for r in none:
        page = (site / ("workshop.html" if r["id"] in facts["workshop"] else "buy.html")).read_text()
        text = f"cut from the {labels[r['budget']['cut_from']]} pack" if r["budget"]["cut_from"] else "nothing bought"
        assert text in re.sub(r"<[^>]+>", "", page), r["id"]
        assert text in re.sub(r"<[^>]+>", "", (site / "Parts" / f"{r['id']}.html").read_text()), r["id"]


def test_a_project_boards_sheet_links_its_own_files_of_the_pinned_release(facts):
    manifest = {"machine": "machine-v9.9", "sections": {"boards": {"tag": "boards-v9.9", "url": "https://example.org/b", "assets": {
        "MaD_Edge_gerbers.zip": "https://example.org/edge.zip", "DS2_Addon_gerbers.zip": "https://example.org/ds2.zip"}}}}
    guide = GB.Guide(facts, manifest)
    edge, ds2 = (guide.record_sheet(guide.records[k]) for k in ("edge_board", "ds2_addon"))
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
    assert got == [_plan_units(facts, False, GB.MCMASTER), _plan_units(facts, True, GB.MCMASTER)]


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


# --- the 3D views and the first page's list --------------------------------------------------------------
@pytest.fixture(scope="module")
def model(site):
    return json.loads((site / "assets" / "model.json").read_text())


class _Rows(HTMLParser):
    """The first page's list: per row its item, its cells' text (not its Show button's) and its links; and every
    data-* mark of a page."""

    def __init__(self):
        super().__init__()
        self.rows, self.marks = {}, []
        self._row = None
        self._button = False

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        self.marks += [(k, v) for k, v in a.items() if k in ("data-item", "data-stage", "data-page")]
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


def test_the_first_page_lists_every_part_with_its_step_and_where_to_get_it(site, facts, model):
    """One row per bought part and per printed part: the quantity the bill of materials has, a link to each step
    that fits it (or to Before you start), its seller's page (a printed part's STL and STEP), its budget option,
    and its sheet."""
    rows = _rows(site / "index.html").rows
    labels = GB.Guide(facts, None).labels
    bom = {r["Name in documentation"]: r["Qty"] for r in csv.DictReader((site / "index_BOM.csv").open(), delimiter="\t")}
    assert set(rows) == {GB.record_key(r["id"]) for r in facts["records"]} | {GB.printed_key(p["name"]) for p in facts["printed"]}
    index = site / "index.html"
    start_only = 0
    for key, row in rows.items():
        qty, name, steps, source, sheet = (c.strip() for c in row["cells"])
        kind, _, ident = key.partition("-")
        assert row["id"] == f"bom-{key}" and qty == bom[labels[ident]] and name == labels[ident], key
        assert f"{'Parts' if kind == 'r' else 'Printed'}/{ident}.html" == row["links"][-1], key
        fitted = [u for u in row["links"] if re.match(r"(step\d+|start)\.html", u)]
        assert fitted and all(_resolves(site, index, u) for u in fitted), key
        assert [label for label, _ in model["items"][key]["steps"]] == [t.strip() for t in steps.split(",")], key
        start_only += fitted == ["start.html"]
        assert row["show"] == bool(model["items"][key]["nodes"]), key
    assert start_only
    for r in facts["records"]:
        row = rows[GB.record_key(r["id"])]
        _, url = GB.source_link(r["primary"], r)
        assert url in row["links"], r["id"]
        if r["budget"] and r["budget"]["primary"]:
            assert GB.source_link(r["budget"]["primary"], r)[1] in row["links"], r["id"]
        elif r["budget"]:
            cut = r["budget"]["cut_from"]
            assert (f"budget: cut from the {labels[cut]} pack" if cut else "budget: nothing bought") in row["cells"][3], r["id"]
    for p in facts["printed"]:
        links = rows[GB.printed_key(p["name"])]["links"]
        assert [e for e in ("stl", "step") if any(urlparse(u).path.endswith(f"/{p['name']}.{e}") for u in links)] == ["stl", "step"]
    home = index.read_text()
    assert re.search(r'<a class="mad-button" href="step1\.html">Start building: step 1</a>', home)
    assert home.index('class="mad-explorer"') < home.index("The steps</h2>") < home.index("Versions</h2>")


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


def test_each_steps_stages_hold_its_nodes_once(site, facts, model, by_name):
    """After the bench a step's stages together are exactly the nodes that step shows first, each once; the
    harness step's cables are one stage; the bench's stages are the parts its sub-steps name and every screw that
    is in before its part's body reaches the machine, where a sub-step names that part."""
    for step in facts["order"]["steps"]:
        page = model["pages"][f"step{step['id']}"]
        staged = [n for s in page["stages"] for n in s["nodes"]]
        if page["mode"] == "bench":
            assert {s["id"]: [n for n in s["nodes"] if "hw" not in by_name[n]] for s in page["stages"]} == facts["bench"]["parts"]
            hw = [n for n in staged if "hw" in by_name[n]]
            named = {p for names in facts["bench"]["parts"].values() for p in names}
            assert len(hw) == len(set(hw))
            assert set(hw) == {n["name"] for n in facts["nodes"] if n.get("early") and n["owner"] in named}
            continue
        own = [step["id"]] + [x["id"] for x in step["subs"] if x["id"]]
        assert sorted(staged) == sorted(n["name"] for n in facts["nodes"] if n["step"] in own), step["id"]
        assert page["first"] == B.rank(step["id"]) + 1
        where = {}
        for k, s in enumerate(page["stages"]):
            for n in s["nodes"]:
                if _is_part(by_name[n]):
                    where.setdefault(by_name[n]["body"], set()).add(k)
        assert {body for body, stages in where.items() if len(stages) != 1} == set(), step["id"]
    cables = next(s for s in model["pages"][f"step{B.harness_step()}"]["stages"] if s["id"] == "Cables")
    assert set(cables["nodes"]) == {n["name"] for n in facts["nodes"] if n["run"] and n["step"] == B.harness_step()}
    assert model["pages"]["index"] == {"mode": "home"}


def test_a_stage_plays_in_the_order_the_parts_are_fitted(model, by_name):
    """On each page's clock every stage node moves or fades inside its own stage, or stands still; a body's T-nuts
    and nuts are in before it arrives and its screws go in after; a part that rides joins what it rides on before
    the body moves; what was put in early arrives with the body."""
    moved = 0
    for key, page in model["pages"].items():
        if page["mode"] == "home":
            continue
        spans = [s["span"] for s in page["stages"]]
        assert spans == sorted(spans) and all(0 <= a <= b <= 1 for a, b in spans), key
        assert not spans or (spans[0][0] == 0 and spans[-1][1] == 1), key
        first = {}
        for s in page["stages"]:
            for n in s["nodes"]:
                first.setdefault(n, s)
        assert set(page["moves"]) | set(page["fades"]) <= set(first), key
        for name, moves in page["moves"].items():
            a, b = first[name]["span"]
            assert all(a <= t0 < t1 <= b for t0, t1, *_ in moves), (key, name)
            assert all(any(abs(v) > 0 for v in off) for *_, x, y, z in moves for off in [(x, y, z)]), (key, name)
        for name, (t0, t1) in page["fades"].items():
            a, b = first[name]["span"]
            assert a <= t0 < t1 <= b, (key, name)
        if page["mode"] != "step":
            continue
        for name, moves in page["moves"].items():
            n = by_name[name]
            arrive = page["moves"].get(n["body"], [None])[-1]      # the body's own move: the last of the part it is named for
            if "hw" not in n:
                if "bench_fit" in n and len(moves) == 2:
                    assert moves[0][1] <= moves[1][0], (key, name)
                continue
            if arrive is None or first[name] is not first.get(n["body"]):
                continue
            own = moves[0]
            moved += 1
            if n["early"]:
                assert arrive in moves, (key, name)
            elif not n["fit"]["dist"]:
                assert moves == [arrive], (key, name)
            elif n["hw"] == "screws":
                assert own[0] >= arrive[1] and len(moves) == 1, (key, name)
            else:
                assert own[1] <= arrive[0], (key, name)
    assert moved > 100
    assert not model["pages"]["step12"]["stages"]


def test_every_mark_in_the_pages_names_something_in_the_model(site, facts, model):
    """The script finds what a page's marks name: each view's page, each sub-step's stage, each row's part; a
    sub-step that fits something has its mark."""
    pages = 0
    for path in site.glob("*.html"):
        for attr, value in _rows(path).marks:
            if attr == "data-page":
                pages += 1
                assert value == path.stem and value in model["pages"], path.name
            elif attr == "data-stage":
                assert value in {s["id"] for s in model["pages"][path.stem]["stages"]}, (path.name, value)
            else:
                assert value in model["items"], (path.name, value)
    assert pages == len(facts["order"]["steps"]) + 1
    for step in facts["order"]["steps"]:
        marked = {v for a, v in _rows(site / f"step{step['id']}.html").marks if a == "data-stage"}
        staged = {s["id"] for s in model["pages"][f"step{step['id']}"]["stages"]}
        assert marked == staged & {x["stage"] for x in step["subs"]}, step["id"]


def test_each_step_links_the_steps_either_side(site, facts):
    ids = [s["id"] for s in facts["order"]["steps"]]
    for k, step in enumerate(ids):
        text = (site / f"step{step}.html").read_text()
        nav = re.search(r'<nav class="mad-steps-nav".*?</nav>', text, re.S).group(0)
        before = re.search(r'<a rel="prev" href="([^"]+)"', nav).group(1)
        after = re.search(r'<a rel="next" href="([^"]+)"', nav)
        assert before == (f"step{ids[k - 1]}.html" if k else "start.html"), step
        assert (after.group(1) if after else None) == (f"step{ids[k + 1]}.html" if k + 1 < len(ids) else None), step
        assert f"{k + 1} of {len(ids)}" in nav and 'href="index.html"' in nav, step
        assert text.index('class="mad-steps-nav"') < text.index('class="mad-view"') < text.index('class="pagebom"'), step


def test_the_page_script_parses(site, tmp_path):
    if not shutil.which("node"):
        pytest.skip("node is not installed")
    module = tmp_path / "guide.mjs"
    shutil.copy(site / "assets" / "guide.js", module)
    assert subprocess.run(["node", "--check", str(module)], capture_output=True, text=True).stderr == ""


def test_each_view_is_in_its_page_before_the_script_runs(site, facts, model):
    """A page arrives with its view's controls, canvas and panel in place, so nothing moves when the model loads:
    the controls its view has no use for are hidden, the rest are there."""
    for key, page in model["pages"].items():
        text = (site / f"{key}.html").read_text()
        view = re.search(rf'<div class="mad-view" data-page="{key}">(.*?)<div class="mad-info"[^>]*>[^<]*</div></div>', text, re.S)
        assert view, key
        stages = page.get("stages", [])
        want = set() if any(s["weight"] > 0 for s in stages) else {"play", "restart", "scrub"}
        want |= set() if page["mode"] == "step" and stages else {"check"}
        want |= set() if len(stages) > 1 else {"stages"}
        controls = dict(re.findall(r'class="mad-(play|restart|scrub|check|stages|earlier|later|whole|reset|canvas)"([^>]*)>', view.group(1)))
        assert set(controls) == {"play", "restart", "scrub", "check", "stages", "earlier", "later", "whole", "reset", "canvas"}, key
        assert {k for k, rest in controls.items() if rest.endswith(" hidden")} == want, key


def test_the_readme_sections_the_steps_cite_are_guide_pages(site, facts):
    """No step sends the builder out of the guide for a README section: each one cited is a page of the guide,
    built from the README."""
    guide = GB.Guide(facts, None)
    cited = {"setting-it-up", "the-load-train-and-how-it-stays-in-line", "limit-switches", "wiring", "arrival-checks"}
    assert cited <= set(guide.reference)
    for a in guide.reference:
        assert (site / "readme" / f"{a}.html").exists(), a
    out = []
    for page in site.rglob("*.html"):
        out += [u for u in _parse(page).links if "/README.md#" in u and u.split("#")[1] in guide.links.local]
    assert out == []


def test_the_bom_is_grouped_as_the_buy_list_is(site, facts):
    rows = list(csv.DictReader((site / "index_BOM.csv").open(), delimiter="\t"))
    labels = GB.Guide(facts, None).labels
    category = {row["Name in documentation"]: row["Category"] for row in rows}
    for r in facts["records"]:
        assert category[labels[r["id"]]] == GB.category(r["group"]), r["id"]


def test_no_link_starts_at_the_server_root(site):
    rooted = {u for page in site.rglob("*.html") for u in _parse(page).links if u.startswith("/") and not u.startswith("//")}
    assert rooted == set()


def test_a_preview_says_it_is_not_a_release(site, facts):
    sha = facts["commit"]["sha"][:10]
    for page in ("index.html", "buy.html"):
        assert re.search(rf"Preview, not a release\..*{sha}", (site / page).read_text(), re.S)
