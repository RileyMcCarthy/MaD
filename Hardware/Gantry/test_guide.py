"""The build guide (guide/): its steps are the README's, every part of the model goes on at exactly one of them
in an order the screws allow, and the site it builds lists every bought part with the model's quantity, orders
each part from its one seller in that seller's units with the buy list's totals, keeps the workshop out of both,
links Amazon only as a search, gives every printed part its files and plates, sends every click in the 3D view to
a page that says what was clicked, carries the README sections its words point to, and has no broken link of its
own.

The site build needs GitBuilding (guide/requirements.txt; GITBUILDING names the executable): without it those
tests are skipped. three.js is not needed here: stand-in files take its place.
"""

import csv
import json
import os
import re
import shutil
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

GANTRY = Path(__file__).resolve().parent

import pytest

import assembly as A
import harness
import sourcing as S
import viewer_export as VE
from guide import build as GB
from guide import buildsteps as B
from guide import facts as GF
from tools import accesscheck as AC
from tools import release as R


@pytest.fixture(scope="module")
def collected(L):
    return GF.collect(L)


@pytest.fixture(scope="module")
def facts(collected):
    return collected[0]


@pytest.fixture(scope="module")
def model_nodes(L):
    return set(A.static_parts(L)) | set(A._moving_at_zero()) | {r.part for r in harness.RUNS}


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
    bays = next(s for s in B.steps() if s.id == B.electronics_step())
    assert set(B.BAYS) == {x.title for x in bays.subs if x.title}


def test_the_bays_light_every_part_of_the_electronics_step(facts):
    fitted = {n["name"] for n in facts["nodes"]
              if n["step"] == B.electronics_step() and not n["name"].startswith(GF.HW_PREFIX)}
    named = [n for names in B.BAYS.values() for n in names]
    assert len(named) == len(set(named))
    assert set(named) == fitted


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
    named |= {n for names in B.BAYS.values() for n in names}
    assert named - model_nodes == set()


def test_a_lead_in_keeps_the_readmes_mark():
    """A sub-step's bold lead-in ends as the README ends it: a bay's with its colon, a bench item's with its stop."""
    readme = B.README.read_text()
    subs = [x for s in B.steps() for x in s.subs if x.title]
    assert {x.stop for x in subs} == {".", ":"}
    for x in subs:
        assert f"**{x.title}{x.stop}**" in readme, x.title


def test_no_part_goes_on_before_what_it_needs(L):
    ranks = [B.rank(step) for step, _ in AC.BUILD_ORDER]
    assert ranks == sorted(ranks)
    late = []
    for owner, f in VE._owners(L):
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


def test_a_group_says_at_which_step_each_of_its_parts_goes_in(facts, L):
    """A screw put in on the bench is shown with its part's step but goes in at the bench: the group says both."""
    want = Counter()
    for owner, f in VE._owners(L):
        want.update((rid, B.part_steps()[owner], B.fastener_step(owner, f)) for rid, _ in VE.fastener_parts(owner, f))
    got = Counter()
    for n in facts["nodes"]:
        if n["name"].startswith(GF.HW_PREFIX):
            assert {rid: sum(at.values()) for rid, at in n["fitted"].items()} == n["group"], n["name"]
            got.update({(rid, n["step"], s): c for rid, at in n["fitted"].items() for s, c in at.items()})
    assert got == want
    assert any(len(at) > 1 for n in facts["nodes"] for at in n.get("fitted", {}).values())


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


def test_a_step_that_lays_cables_has_a_view_of_them(facts):
    """The cables are thin: a view lights only them, so a click lands on one."""
    guide = GB.Guide(facts, None)
    step = next(s for s in guide.steps if s["id"] == B.harness_step())
    view = next(v for v in guide.views(step) if v["label"] == "Its cables")
    assert set(view["names"]) == {n["name"] for n in facts["nodes"] if n["run"] and n["step"] == B.harness_step()}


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


def test_a_click_on_any_part_opens_a_page_that_names_it(site, facts):
    """A printed part opens its sheet, a harness run its row of the cut list, a group (a step's screws) a sheet
    of each part in it with how many, a bought part its sheet."""
    index = json.loads((site / "assets" / "nodes.json").read_text())
    assert set(index) == {n["name"] for n in facts["nodes"]}
    for n in facts["nodes"]:
        sheet = index[n["name"]][2]
        assert _resolves(site, site / "index.html", sheet), (n["name"], sheet)
        if n["run"]:
            assert sheet.startswith("harness.html#"), n["name"]
        elif n["group"] and not n["print"]:
            text = (site / sheet).read_text()
            for rid, count in n["group"].items():
                assert f"Parts/{rid}.html" in text and f"<td>{GB.qty_text(count)}</td>" in text, (n["name"], rid)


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
