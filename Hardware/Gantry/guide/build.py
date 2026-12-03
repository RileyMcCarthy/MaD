"""The build guide: facts.json + guide.glb + a machine manifest -> a GitBuilding project -> a static site.

    python -m guide.build --facts DIR --manifest machine.json --out OUT
    python -m guide.build --out OUT                     # a preview from this commit (collects the facts first)

OUT/project is the GitBuilding project, OUT/project/_site the site. Every link in it is relative, so the
same files serve from /MaD/build/ and from /MaD/build/vX.Y/.

The manifest pins one release per section (a machine release); without one the guide is a preview
from the commit the facts came from, and says so on every page:

    {"machine": "machine-v1.0", "date": "2026-12-01",
     "sections": {"boards": {"tag": "boards-v0.3", "date": "...", "url": "<release page>",
                             "assets": {"<file name>": "<download url>", ...}},
                  "frame": {...}, "firmware": {...}, "madcontrol": {...}},
     "pcb_projects": {"edge_board": "<PCB house shared-project url>", "ds2_addon": ""},
     "makerworld": "<MakerWorld project url>"}

GitBuilding is found from GITBUILDING (the executable), else on PATH (guide/requirements.txt pins it).
three.js comes from guide/node_modules (npm ci in guide/), else THREE_DIR.
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import os
import re
import shutil
import subprocess
import sys
from collections import Counter
from html import escape
from itertools import zip_longest
from pathlib import Path
from urllib.parse import quote_plus, urlencode

HERE = Path(__file__).resolve().parent
REPO = "RileyMcCarthy/MaD"
GANTRY_PATH = "Hardware/Gantry"
SECTIONS = {"boards": "Boards", "frame": "Frame", "firmware": "Firmware", "madcontrol": "MaD Control"}
TITLE = "Build your own MaD"

DIGIKEY = "Digi-Key"
MCMASTER = "McMaster-Carr"
AMAZON = "Amazon"
FASTADD = "https://www.digikey.com/classic/ordering/fastadd.aspx"
FASTADD_MAX = 1700             # a FastAdd link longer than this is not sent whole: the CSV takes its place
CREF = "MaD"                   # the customer reference on every Digi-Key line (it prints on the bags)
START = "0"
PRINTED = "Printed parts"
NUTS = ("nuts", "black_nuts")
OUT = ' target="_blank" rel="noopener"'      # a link out of the guide opens beside it
SHOW = '<button type="button" class="mad-show-button" title="Show this part in the 3D view">Show</button>'
PAGE = {START: "start.md"}     # step id -> page; the README's steps are step<N>.md
# README sections the guide carries in its own pages, and the one it sends the builder to besides those its words
# link: the buy page and the part sheets' checks point at the arrival checks.
CARRIED = {"assembly-order": "index.md", "printed-parts": "start.md"}
READ_TOO = ("arrival-checks",)
CHECK_SOURCES = "**Check sources**"
# Each project board's files in a boards release: the release's assets whose names start with its KiCad project's.
BOARD_FILES = {"edge_board": "MaD_Edge", "ds2_addon": "DS2_Addon"}
THREE_FILES = (("build/three.module.min.js", "three.module.min.js"),
               ("examples/jsm/loaders/GLTFLoader.js", "addons/loaders/GLTFLoader.js"),
               ("examples/jsm/controls/OrbitControls.js", "addons/controls/OrbitControls.js"),
               ("examples/jsm/utils/BufferGeometryUtils.js", "addons/utils/BufferGeometryUtils.js"))


# --- names and links -----------------------------------------------------------------------------
def page(step: str) -> str:
    return PAGE.get(step, f"step{step.split('.')[0]}.md")


def html(md_page: str) -> str:
    return md_page[:-3] + ".html"


def labels(names: dict[str, str]) -> dict[str, str]:
    """{id: label}: each name cut to as few of its comma-separated parts as keep it unique, brackets dropped."""
    parts = {k: [p.strip() for p in re.sub(r"\s*\([^)]*\)", "", v).replace("[", "").replace("]", "").split(",")]
             for k, v in names.items()}
    out = {}
    for k, p in parts.items():
        for n in range(1, len(p) + 1):
            mine = ", ".join(p[:n])
            if all(", ".join(q[:n]) != mine for j, q in parts.items() if j != k):
                break
        out[k] = re.sub(r"\s+", " ", mine)
    return out


def amazon_search(phrase: str) -> str:
    return f"https://www.amazon.com/s?k={quote_plus(phrase)}"


def source_link(source: dict, record: dict) -> tuple[str, str]:
    """(label, url) of a source. Amazon is only ever a search: for the phrase the record gives, else the maker's
    part number."""
    if source["company"] == AMAZON:
        phrase = source["search"] or " ".join(x for x in (record["maker"], record["maker_pn"]) if x) or record["name"]
        return f'{AMAZON} search: "{phrase}"', amazon_search(phrase)
    return source["seller"], source["url"]


class Links:
    """Where the guide's links point for one build: the manifest's releases, or the commit (a preview)."""

    def __init__(self, facts: dict, manifest: dict | None):
        self.manifest = manifest or {}
        self.sections = self.manifest.get("sections", {})
        frame = self.sections.get("frame")
        self.ref = frame["tag"] if frame else facts["commit"]["sha"] or "main"
        self.preview = manifest is None
        self.local: dict[str, str] = {}      # README anchor -> the guide page (from the site's root) that carries it

    def repo(self, path: str, raw: bool = False) -> str:
        return f"https://github.com/{REPO}/{'raw' if raw else 'blob'}/{self.ref}/{GANTRY_PATH}/{path}"

    def readme(self, anchor: str, up: str = "") -> str:
        """A README anchor ("#belt-tension"): the guide's own page that carries it, else the README at the ref."""
        local = self.local.get(anchor[1:])
        return up + local if local else self.repo("README.md") + anchor

    def assets(self, section: str) -> dict[str, str]:
        return self.sections.get(section, {}).get("assets", {})

    def releases(self, section: str) -> str:
        s = self.sections.get(section)
        prefix = {"boards": "boards-v", "frame": "frame-v", "firmware": "firmware-v", "madcontrol": "madcontrol-v"}[section]
        return s["url"] if s else f"https://github.com/{REPO}/releases?q={prefix}&expanded=true"

    def printed_file(self, part: dict, ext: str) -> tuple[str, str]:
        """(label, url) of a printed part's file: the frame release's own, else its batch folder's at the frame's ref."""
        name = f"{part['name']}.{ext}"
        if name in (own := self.assets("frame")):
            return name, own[name]
        rel = part["release"]
        return f"{name} ({rel['title'].split(':')[0]})", self.repo(f"{rel['folder']}/{name}", raw=True)


_MD_LINK = re.compile(r"(!?)\[([^\]]*)\]\(([^)\s]+)\)")


def readme_md(text: str, links: Links, up: str = "") -> str:
    """README Markdown for a guide page `up` below the site's root: an anchor goes to the guide page that carries
    its section, else into the README; a relative path goes into the repository at the frame's ref."""
    def fix(m: re.Match) -> str:
        bang, label, url = m.groups()
        if url.startswith(("http://", "https://", "mailto:")):
            return m.group(0)
        url = links.readme(url, up) if url.startswith("#") else links.repo(url, raw=bool(bang))
        return f"{bang}[{label}]({url})"
    return _MD_LINK.sub(fix, text)


def demote(text: str) -> str:
    """A README section's headings one level up, so the section's own title is the page's only top heading."""
    return re.sub(r"^#(#+) ", r"\1 ", text, flags=re.M)


def anchors(text: str) -> set[str]:
    return {url[1:] for _, _, url in _MD_LINK.findall(text) if url.startswith("#")}


# --- the buy plans -------------------------------------------------------------------------------
def is_board(r: dict) -> bool:
    return r["id"] in BOARD_FILES


def plan(facts: dict, budget: bool) -> dict[str, list[tuple[dict, dict]]]:
    """{shop: [(record, line)]}: the order lists of the reference build, or of the budget build with every budget
    option taken (viewer_export's, in facts.json). A line is its record's seller's order ("source"), marked as a
    budget option's or as the reference parts a budget option keeps. The project boards are their own step."""
    records = {r["id"]: r for r in facts["records"]}
    out: dict[str, list] = {}
    for shop, lines in facts["plans"]["budget" if budget else "reference"].items():
        mine = [(records[x["record"]], x) for x in lines if not is_board(records[x["record"]])]
        if mine:
            out[shop] = mine
    return out


def part_numbers(s: dict) -> list[str]:
    """A source's part numbers: one, or the several its unit is made of ('A + B': one unit is one of each)."""
    return [p.strip() for p in s["seller_pn"].split(" + ")]


def order_lines(lines: list[tuple[dict, dict]]) -> list[tuple[str, int]]:
    """(part number, quantity in the seller's units) for every part number the lines order, in their order: a part
    number two lines order (a budget part for two records) once, with both quantities."""
    out: dict[str, int] = {}
    for _, x in lines:
        for pn in part_numbers(x["source"]):
            out[pn] = out.get(pn, 0) + x["source"]["units"]
    return list(out.items())


def fastadd_fields(lines: list[tuple[str, int]]) -> list[tuple[str, str]]:
    """FastAdd's numbered fields: part, quantity and customer reference per line."""
    return [kv for i, (pn, n) in enumerate(lines, 1)
            for kv in ((f"part{i}", pn), (f"qty{i}", str(n)), (f"cref{i}", CREF))]


def fastadd_url(lines: list[tuple[str, int]], new_cart: bool) -> str:
    return f"{FASTADD}?{urlencode(([('newcart', 'true')] if new_cart else []) + fastadd_fields(lines))}"


def fastadd_links(lines: list[tuple[str, int]]) -> list[tuple[int, int, str]]:
    """(first line, last line, link) of FastAdd links no longer than FASTADD_MAX, to open in order: the first starts
    a new cart, each next one adds to it."""
    out, start = [], 0
    for end in range(1, len(lines) + 1):
        if end < len(lines) and len(fastadd_url(lines[start:end + 1], not out)) <= FASTADD_MAX:
            continue
        out.append((start + 1, end, fastadd_url(lines[start:end], not out)))
        start = end
    return out


def fastadd_form(lines: list[tuple[str, int]]) -> str:
    """One button that posts every part number to FastAdd (a post has no length limit; a new cart is asked for in
    the URL, the only place FastAdd reads it)."""
    fields = "".join(f'<input type="hidden" name="{k}" value="{escape(v)}">' for k, v in fastadd_fields(lines))
    return (f'<form class="mad-order-form" method="post" action="{escape(FASTADD)}?newcart=true" target="_blank">'
            f'{fields}<button type="submit">Add all {len(lines)} part numbers to a new Digi-Key cart</button></form>')


def digikey_csv(lines: list[tuple[str, int]]) -> str:
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(["Digi-Key Part Number", "Quantity", "Customer Reference"])
    w.writerows([pn, n, CREF] for pn, n in lines)
    return buf.getvalue()


def mcmaster_paste(lines: list[tuple[dict, dict]]) -> str:
    """McMaster-Carr's order pad: one 'part number, quantity' per part number."""
    return "\n".join(f"{pn}, {n}" for pn, n in order_lines(lines))


def money(x: float | None) -> str:
    return "" if x is None else f"${x:,.2f}"


def counted(n: int, what: str) -> str:
    return f"{n} {what}{'' if n == 1 else 's'}"


# --- pages ---------------------------------------------------------------------------------------
class Guide:
    def __init__(self, facts: dict, manifest: dict | None):
        self.f = facts
        self.links = Links(facts, manifest)
        self.records = {r["id"]: r for r in facts["records"]}
        self.printed = {p["name"]: p for p in facts["printed"]}
        self.labels = labels({**{k: r["name"] for k, r in self.records.items()},
                              **{k: f"{p['title']}, printed" if p["title"] in {r["name"] for r in facts["records"]}
                                 else p["title"] for k, p in self.printed.items()}})
        self.steps = facts["order"]["steps"]
        self.nodes = {n["name"]: n for n in facts["nodes"]}
        ids = [START]
        for s in self.steps:
            ids += [s["id"]] + [x["id"] for x in s["subs"] if x["id"]]
        self.rank = {s: i for i, s in enumerate(ids)}
        self.readme = facts["readme"]
        self.reference = self.reference_pages()
        self.links.local |= CARRIED
        for a in self.reference:
            self.links.local[a] = f"readme/{a}.md"
            self.links.local |= {sub: f"readme/{a}.md#{sub}" for sub in self.readme[a]["subs"]}
        self.items = self.item_index()
        self.pages = self.view_pages()

    def reference_pages(self) -> list[str]:
        """The README sections the guide's words link to (and READ_TOO), in the README's order: each is a guide page."""
        o = self.f["order"]
        words = [o["intro"], o["after"], self.f["printing"], self.f["harness"]]
        words += [s["text"] for s in o["steps"]] + [x["text"] for s in o["steps"] for x in s["subs"]]
        wanted = set(READ_TOO).union(*map(anchors, words))
        return [a for a, sec in self.readme.items()
                if a not in CARRIED and (a in wanted or wanted & set(sec["subs"]))]

    # where a record or printed part is used
    def used_at(self, kind: str, key: str) -> list[str]:
        return [s for s, v in self.f["steps"].items() if v[kind].get(key)]

    def step_title(self, step: str) -> str:
        if step == START:
            return "Before you start"
        main = next(s for s in self.steps if s["id"] == step.split(".")[0])
        return f"Step {main['id']}: {main['title']}"

    def step_link(self, step: str, up: str = "", md: bool = False) -> str:
        """A link to a step: from a Markdown page (md), or from a part sheet's description (to the built page)."""
        anchor = f"#{sub_anchor(step)}" if "." in step else ""
        target = page(step) if md else html(page(step))
        return f"[{'step ' + step if step != START else 'before you start'}]({up}{target}{anchor})"

    def version_note(self) -> str:
        if self.links.preview:
            c = self.f["commit"]
            built = f"Built from commit `{c['sha'][:10]}`" if c["sha"] else "Built outside a git checkout"
            return (f"**Preview, not a release.** {built}"
                    f"{' with changes not yet committed' if c['dirty'] else ''}. A machine release pins a "
                    "version of every section; use a released guide to build.")
        m = self.links.manifest
        return f"**Machine {m['machine'].removeprefix('machine-')}**, released {m.get('date', '')}."

    def overview(self) -> str:
        rows = ["| Section | Version | Released |", "|---|---|---|"]
        for key, name in SECTIONS.items():
            s = self.links.sections.get(key)
            rows.append(f"| {name} | [{s['tag']}]({s['url']}) | {s.get('date', '')} |" if s else
                        f"| {name} | not pinned: [its releases]({self.links.releases(key)}) | |")
        steps = "\n".join(f"1. [.]({page(s)}){{step}}" for s in [START] + [x["id"] for x in self.steps])
        t = self.f["totals"]
        first = self.steps[0]["id"]
        return "\n".join([
            f"# {TITLE}", "", self.version_note(), "",
            readme_md(self.f["order"]["intro"], self.links), "",
            f'<p class="mad-start"><a class="mad-button" href="{html(page(first))}">Start building: step {first}</a> '
            f'<a href="{html(page(START))}">Before you start: print and tools</a></p>', "",
            "Every part of the machine, in 3D and as a list. Click a part in the view to find it in the list; click "
            "a row to see where the part is. Each row links the step that fits it and where to buy it.", "",
            f'<div class="mad-explorer">{view_div("index", self.pages["index"])}{self.bom_block()}</div>', "",
            "## The steps", "", steps, "",
            "## Buying", "",
            f"The [Buy](buy.md) page orders everything, one step per seller; the same list as a plain page and CSV "
            f"is the [bill of materials]{{BOM}}. The priced lines come to {money(t['reference'])} for the reference "
            f"build and {money(t['budget'])} with every budget option taken; shipping, tax, the boards and the optional "
            f"[workshop](workshop.md) (the filament, tools and supplies you may already own: {self.workshop_totals()}) "
            "are not in either.",
            "", "The harness: [cut list](harness.md).", "",
            "## Versions", "", "\n".join(rows), "",
            readme_md(self.f["order"]["after"], self.links), ""])

    # the parts, as the first page lists them and the 3D views name them
    def item_index(self) -> dict[str, dict]:
        """{key: item}: every sourcing record ("r-<id>") and printed part ("p-<name>") with its quantity over all
        steps, the steps that fit it, its nodes in the 3D model, its sheet and where it comes from: a record's
        seller and its budget option, a printed part's files."""
        total: Counter = Counter()
        for s in self.f["steps"].values():
            total.update(s["records"])
        out = {}
        for k, r in self.records.items():
            label, url = source_link(r["primary"], r)
            budget = None
            if r["budget"]:
                b = r["budget"]["primary"]
                budget = dict(zip(("label", "url"), source_link(b, r))) if b else {"text": self.budget_text(r, plain=True)}
            out[record_key(k)] = {
                "title": self.labels[k], "group": r["group"], "sheet": f"Parts/{k}.html", "qty": qty_text(total[k]),
                "steps": sorted(self.used_at("records", k), key=self.rank.get),
                "nodes": [n["name"] for n in self.f["nodes"] if k in n["records"]],
                "buy": {"label": label, "url": url}, "budget": budget, "files": None}
        for k, p in self.printed.items():
            out[printed_key(k)] = {
                "title": self.labels[k], "group": PRINTED, "sheet": f"Printed/{k}.html", "qty": str(p["qty"]),
                "steps": sorted(self.used_at("printed", k), key=self.rank.get), "nodes": p["nodes"],
                "buy": None, "budget": None,
                "files": {ext: self.links.printed_file(p, ext)[1] for ext in ("stl", "step")}}
        return out

    def step_ref(self, step: str) -> tuple[str, str]:
        """(label, link from the site's root) of a step or numbered sub-step."""
        if step == START:
            return "Before you start", html(page(START))
        return f"Step {step}", html(page(step)) + (f"#{sub_anchor(step)}" if "." in step else "")

    def bom_block(self) -> str:
        """The first page's list of every part, one line of HTML: a filter and one table, a body per buy-list
        group and one for the printed parts. Each row is an item of the model index (data-item)."""
        def link(label: str, url: str, out: bool = False) -> str:
            return f'<a href="{escape(url)}"{OUT if out else ""}>{escape(label)}</a>'

        def row(key: str, it: dict) -> str:
            show = f' {SHOW}' if it["nodes"] else ""
            steps = ", ".join(link(*self.step_ref(s)) for s in it["steps"])
            if it["files"]:
                source = " · ".join(link(ext.upper(), url, True) for ext, url in it["files"].items())
            else:
                source = link(it["buy"]["label"], it["buy"]["url"], True)
                if it["budget"]:
                    b = it["budget"]
                    source += f'<br><span class="mad-budget">budget: {link(b["label"], b["url"], True) if "url" in b else escape(b["text"])}</span>'
            return (f'<tr id="bom-{key}" data-item="{key}"><td>{escape(it["qty"])}</td><td>{escape(it["title"])}{show}</td>'
                    f'<td>{steps}</td><td>{source}</td><td>{link("Sheet", it["sheet"])}</td></tr>')

        bodies = []
        for group in [*self.f["groups"], PRINTED]:
            rows = [row(k, it) for k, it in self.items.items() if it["group"] == group]
            bodies.append(f'<tbody><tr class="mad-group"><th colspan="5">{escape(group)}</th></tr>{"".join(rows)}</tbody>')
        head = "<thead><tr><th>Qty</th><th>Part</th><th>Fitted at</th><th>Where to get it</th><th></th></tr></thead>"
        return ('<div class="mad-bom"><input type="search" class="mad-filter" placeholder="Filter parts" '
                f'aria-label="Filter parts"><table>{head}{"".join(bodies)}</table></div>')

    def refs(self, step_ids: list[str]) -> tuple[list[str], list[str]]:
        """The reference lines and the hidden quantity links for the parts of these steps."""
        recs, prints = Counter(), Counter()
        for s in step_ids:
            recs.update(self.f["steps"][s]["records"])
            prints.update(self.f["steps"][s]["printed"])
        refs = [f"[{self.labels[k]}]:Parts.yaml#{k}" for k in recs] + [f"[{self.labels[k]}]:Printed.yaml#{k}" for k in prints]
        qty = [f"[{self.labels[k]}]{{Qty: {qty_text(n)}, Cat: {category(self.records[k]['group'])}}}"
               for k, n in recs.items()]
        qty += [f"[{self.labels[k]}]{{Qty: {n}, Cat: printed}}" for k, n in prints.items()]
        return refs, qty

    # the 3D views: what each page shows, and how its parts come together
    def own_ids(self, step: dict) -> list[str]:
        return [step["id"]] + [x["id"] for x in step["subs"] if x["id"]]

    def step_stages(self, step: dict) -> list[tuple[str, list[str]]]:
        """[(stage, its nodes)] of a step after the bench, in the order its page reads: the step's own line, each
        sub-step that fits something, then the cables the step's own line lays. A part is in its body's stage; a
        screw, nut or T-nut in the stage of the part that lists it, or in the sub-step that puts it in."""
        own = self.own_ids(step)
        named = {p: stage for stage, parts in self.f["stages"].get(step["id"], {}).items() for p in parts}
        main, cables = f"Step {step['id']}", "Cables"

        def of_part(name: str) -> str:
            at = self.nodes[self.nodes[name]["body"]]["step"]
            return at if at != step["id"] else named.get(self.nodes[name]["body"], main)

        stages: dict[str, list[str]] = {s: [] for s in [main] + [x["stage"] for x in step["subs"]] + [cables]}
        for n in self.f["nodes"]:
            if n["step"] not in own:
                continue
            if n["run"]:
                stage = n["step"] if n["step"] != step["id"] else cables
            elif "hw" in n:
                stage = of_part(n["owner"]) if n["step"] == self.nodes[n["owner"]]["step"] else n["step"]
            else:
                stage = of_part(n["name"])
            stages[stage].append(n["name"])
        return [(k, v) for k, v in stages.items() if v]

    def bench_stages(self) -> list[tuple[str, list[str]]]:
        """[(bench sub-step, the parts it names and the screws, nuts and T-nuts that go into them before they reach
        the machine)]; a screw is in the first sub-step that names its part."""
        taken: set[str] = set()
        out = []
        for title, names in self.f["bench"]["parts"].items():
            hw = [n["name"] for n in self.f["nodes"] if n.get("early") and n["owner"] in names and n["name"] not in taken]
            taken |= set(hw)
            out.append((title, list(names) + hw))
        return out

    def acts(self, names: list[str], bench: bool) -> list[tuple[float, list[tuple[str, str]], list[str]]]:
        """A stage as acts in order: (weight, [(node, the fit it moves by)], the nodes that fade in).

        Parts fitted to one another before they reach the machine come together in order: each with its T-nuts
        and nuts before it; a riding part's screws right after it, the screws of the part the others ride on
        last. On the bench that is the stage, its bodies side by side. After the bench a body moves as one: the
        parts that ride on it and were not fitted to it on the bench join it first, while it is still apart;
        then its T-nuts and nuts, the body, and its screws. A body shown in place comes first, and the rest goes
        into it there. T-nuts put in ahead of their part come before everything, the cables after."""
        mine = set(names)
        parts = [n for n in names if "hw" not in self.nodes[n] and not self.nodes[n]["run"]]
        hw = [self.nodes[n] for n in names if "hw" in self.nodes[n]]
        Act = tuple[float, list[tuple[str, str]], list[str]]

        def act(weight: float, moving: list[str], fit: str = "fit") -> list[Act]:
            moves = [(n, fit) for n in moving if self.nodes[n][fit]["dist"]]
            fades = [n for n in moving if not self.nodes[n][fit]["dist"]]
            return [(weight if moves else weight / 2, moves, fades)] if moves or fades else []

        def of(owners: list[str], early: bool, *kinds: str) -> list[str]:
            return [h["name"] for h in hw if h["owner"] in owners and h["early"] == early and h["hw"] in kinds]

        def rides(p: str) -> bool:
            return "bench_fit" in self.nodes[p] and self.f["rides_on"][p] in mine

        def gathered(group: list[str]) -> list[Act]:
            out = []
            for p in group:
                out += act(0.5, of([p], True, "tnuts")) + act(0.5, of([p], True, *NUTS))
                if rides(p):
                    out += act(1.0, [p], "bench_fit") + act(0.5, of([p], True, "screws"))
            return out + act(0.5, of([p for p in group if not rides(p)], True, "screws"))

        bodies = {root: [p for p in parts if self.nodes[p]["body"] == root]
                  for root in dict.fromkeys(self.nodes[p]["body"] for p in parts)}
        if bench:
            rows = [[a for a in row if a] for row in zip_longest(*(gathered(body) for body in bodies.values()))]
            return [(max(a[0] for a in row), [m for a in row for m in a[1]], [n for a in row for n in a[2]]) for row in rows]
        out = act(0.5, [h["name"] for h in hw if h["owner"] not in mine])
        for root, body in bodies.items():
            joins = gathered([p for p in body if p != root and not self.nodes[p]["benched"]])
            before = act(0.5, of(body, False, "tnuts")) + act(0.5, of(body, False, *NUTS))
            arrive = act(1.0, body)
            out += joins + before + arrive if self.nodes[root]["fit"]["dist"] else arrive + joins + before
            out += act(0.5, of(body, False, "screws"))
        return out + act(0.5, [n for n in names if self.nodes[n]["run"]])

    def carried_by(self, name: str, names: set[str], bench: bool) -> list[tuple[str, str]]:
        """The moves a screw, nut or T-nut shares in besides its own: [(the part whose move it is, which fit)]. A
        nut put into a riding part's trap before that part joins the others goes with it. After the bench, what
        is in a body before it reaches the machine arrives with it: the screws put in early, and a nut whose trap
        is in the body."""
        n = self.nodes[name]
        if "hw" not in n:
            return []
        out = []
        if n["early"] and n["host"] == n["owner"]:
            out.append((n["owner"], "bench_fit"))
        if not bench and (n["early"] or (n["host"] and self.nodes[n["host"]]["body"] == n["body"])):
            out.append((n["body"], "fit"))
        return out

    def timeline(self, stages: list[tuple[str, list[str]]], bench: bool) -> dict:
        """A page's stages on one clock from 0 to 1: each stage's span, and per node the moves it makes ([start, end,
        the offset it starts the move at]: its own, and those it is carried through) and the span it fades in
        over. A viewer only interpolates."""
        staged = [(stage, names, self.acts(names, bench)) for stage, names in stages]
        total = sum(w for _, _, acts in staged for w, _, _ in acts) or 1.0
        out = {"stages": [], "moves": {}, "fades": {}}
        clock = 0.0
        for stage, names, acts in staged:
            start = clock
            moved: dict[tuple[str, str], list[float]] = {}
            faded: dict[str, list[float]] = {}
            for w, moves, fades in acts:
                span = [round(clock / total, 4), round((clock + w) / total, 4)]
                clock += w
                moved |= {m: span for m in moves}
                faded |= {n: span for n in fades}
            for name in names:
                through = [(name, fit) for fit in ("bench_fit", "fit")] + self.carried_by(name, set(names), bench)
                for of, fit in through:
                    if (of, fit) in moved:
                        f = self.nodes[of][fit]
                        out["moves"].setdefault(name, []).append([*moved[of, fit], *(round(v * f["dist"], 1) for v in f["dir"])])
                fade = next((faded[of] for of, _ in [(name, "")] + through[2:] if of in faded), None)
                if fade and name not in out["fades"]:
                    out["fades"][name] = fade
            out["stages"].append({"id": stage, "nodes": names, "weight": round(clock - start, 2),
                                  "span": [round(start / total, 4), round(clock / total, 4)]})
        return out

    def view_pages(self) -> dict[str, dict]:
        """{page: what its 3D view shows}: the first page the whole machine; a step the machine as far as it
        ("first": the rank its own parts start at), its stages coming together; the bench its parts alone."""
        out = {"index": {"mode": "home"}}
        for s in self.steps:
            bench = s["id"] == self.f["bench"]["step"]
            stages = self.bench_stages() if bench else self.step_stages(s)
            out[f"step{s['id']}"] = {"mode": "bench" if bench else "step", "first": self.rank[s["id"]],
                                     **self.timeline(stages, bench)}
        return out

    def model_index(self) -> dict:
        """What the 3D views and the first page's list share (assets/model.json): every node of the model with the
        parts it is (a cable: its row of the cut list, "cut"), every part with its nodes, steps and sources, and
        each page's view."""
        def node_items(n: dict) -> list:
            if n["print"]:
                return [[printed_key(n["print"]), 1]]
            return [[record_key(k), n["group"].get(k, 0)] for k in n["records"]]

        def item(it: dict) -> dict:
            return {k: v for k, v in it.items() if k != "group"} | {"steps": [list(self.step_ref(s)) for s in it["steps"]]}

        return {"nodes": {n["name"]: {"rank": self.rank[n["step"]], "title": n["title"], "what": n["what"],
                                      "items": node_items(n),
                                      "cut": f"harness.html#{run_anchor(n['run'])}" if n["run"] else None}
                          for n in self.f["nodes"]},
                "items": {k: item(it) for k, it in self.items.items()},
                "pages": self.pages}

    def step_nav(self, step: dict) -> str:
        """Previous step, where this one is, next step, and the way back to every part: one line of HTML."""
        ids = [s["id"] for s in self.steps]
        k = ids.index(step["id"])
        before = html(page(ids[k - 1])) if k else html(page(START))
        links = [f'<a rel="prev" href="{before}">Previous: {escape(self.step_title(ids[k - 1]) if k else "Before you start")}</a>',
                 f'<span>{k + 1} of {len(ids)}</span>']
        if k + 1 < len(ids):
            links.append(f'<a rel="next" href="{html(page(ids[k + 1]))}">Next: {escape(self.step_title(ids[k + 1]))}</a>')
        links.append('<a href="index.html">All parts</a>')
        return f'<nav class="mad-steps-nav" aria-label="Steps">{"".join(links)}</nav>'

    def step_page(self, step: dict) -> str:
        refs, qty = self.refs(self.own_ids(step))
        staged = {s["id"] for s in self.pages[f"step{step['id']}"]["stages"]}
        items = []
        for i, x in enumerate(step["subs"], 1):
            mark = f"{i}." if x["id"] else "-"
            anchor = f'<a id="{sub_anchor(x["id"])}"></a>' if x["id"] else ""
            button = (f'<button type="button" class="mad-stage-button" data-stage="{escape(x["stage"])}" '
                      'aria-pressed="false" title="Show how these parts go on">Show</button> ') if x["stage"] in staged else ""
            lead = f"**{x['title']}{x['stop']}** " if x["title"] else ""
            items.append(f"{mark} {anchor}{button}{lead}{readme_md(x['text'], self.links)}")
        return "\n".join([
            *refs, "", f"# Step {step['id']}: {step['title']}", "", self.step_nav(step), "",
            view_div(key := f"step{step['id']}", self.pages[key]), "", "{{BOM}}", "",
            readme_md(step["text"], self.links), "", *items, "",
            '<div class="mad-qty" hidden>', "", *[f"* {q}" for q in qty], "", "</div>", ""])

    def start_page(self) -> str:
        refs, qty = self.refs([START])
        prints = sorted(self.printed.values(), key=lambda p: p["title"])
        table = ["| Part | Qty | Colour | Released in | Files |", "|---|---|---|---|---|"]
        for p in prints:
            stl, step = self.links.printed_file(p, "stl"), self.links.printed_file(p, "step")
            table.append(f"| [{self.labels[p['name']]}] | {p['qty']} | {p['colour']} | "
                         f"{p['release']['title'] if p['release'] else ''} | [STL]({stl[1]}) · [STEP]({step[1]}) |")
        refs += [f"[{self.labels[k]}]:Printed.yaml#{k}" for k in self.printed if k not in self.f["steps"][START]["printed"]]
        return "\n".join([
            *refs, "", "# Before you start", "", "{{BOM}}", "",
            "Print every part first: nothing printed waits for a bought part. The [Buy](buy.md) page has the print "
            "files as one kit and as the released batches.", "",
            readme_md(self.f["printing"], self.links), "", "## Every printed part", "", *table, "",
            '<div class="mad-qty" hidden>', "", *[f"* {q}" for q in qty], "", "</div>", ""])

    def buy_page(self) -> str:
        t = self.f["totals"]
        out = [f"[{self.labels[k]}]:Parts.yaml#{k}" for k in self.records] + [
               "", "# Buy the parts", "", self.version_note(), "",
               "Two plans. The **reference build** buys every part as the model is drawn and checked. The **budget "
               "build** swaps in the cheaper options where a part has one; each says what it gives up on its own "
               "sheet. Each plan is one order per seller. Prices are what each seller's page showed on the date its "
               "sheet gives: read them again before ordering.", "",
               f"- Reference build, priced lines: **{money(t['reference'])}**",
               f"- Budget build, priced lines: **{money(t['budget'])}**",
               f"- Not in either: shipping, tax, the boards ({', '.join(t['unpriced'])}: the PCB house quotes them), and the "
               "[workshop](workshop.md): the filament, tools and supplies you may already own. It is optional: buy "
               f"only what you do not already have ({self.workshop_totals()}).", "",
               readme_md(self.check_sources(), self.links), "",
               "When the parts come, check each against the "
               f"[arrival checks]({self.links.local['arrival-checks']}).", ""]
        for budget in (False, True):
            out += [f"## {'Budget' if budget else 'Reference'} build", ""]
            out += self.plan_steps(plan(self.f, budget), "budget" if budget else "reference")
        return "\n".join(out)

    def plan_steps(self, shops: dict[str, list], which: str) -> list[str]:
        out, n = [], 0
        subtotals = self.f["totals"]["shops"][which]
        for shop in self.f["shops"]:
            lines = shops.get(shop)
            if not lines:
                continue
            n += 1
            numbers = len(order_lines(lines))
            count = counted(len(lines), "line") + (f" ({numbers} part numbers)" if numbers != len(lines) else "")
            out += [f"### {n}. {shop}: {count}, {money(subtotals[shop])} priced", ""]
            if shop == DIGIKEY:
                dk = order_lines(lines)
                name = f"digikey-{which}.csv"
                (self.out / "assets" / "buy").mkdir(parents=True, exist_ok=True)
                (self.out / "assets" / "buy" / name).write_text(digikey_csv(dk))
                links = "".join(f'<li><a href="{escape(u)}" target="_blank" rel="noopener">Part numbers {a} to {b}</a></li>'
                                for a, b, u in fastadd_links(dk))
                out += ["One press puts every part number in a new Digi-Key cart, each with its quantity in Digi-Key's "
                        "units and MaD as its customer reference. Check the cart before ordering.", "",
                        fastadd_form(dk), "",
                        "If the button does not work, open these links in order: the first starts a new cart, each "
                        "next one adds to it.", "", f'<ol class="mad-fastadd">{links}</ol>', "",
                        f"Or upload [{name}](assets/buy/{name}) to Digi-Key's cart (Cart, then Upload a file; map the "
                        "three columns).", ""]
            elif shop == MCMASTER:
                out += ["Paste these into McMaster-Carr's order pad (Order, then Paste products and quantities): "
                        "part number and how many of its units, one per line.", "",
                        f'<div class="mad-paste"><pre>{escape(mcmaster_paste(lines))}</pre>'
                        '<button type="button">Copy</button></div>', ""]
            else:
                out += ["Order each from its seller's page:", ""]
            second = any(r["second_seller"] for r, _ in lines)
            out += ["| Part | Seller | Part number | Order | Line |" + (" Or |" if second else ""),
                    "|---|---|---|---|---|" + ("---|" if second else "")]
            for r, x in lines:
                s = x["source"]
                seller, url = source_link(s, r)
                mark = " (budget)" if x["budget"] else " (kept where the budget part cannot go)" if x["kept"] else ""
                row = (f"| [{self.labels[r['id']]}]{mark} | {f'[{seller}]({url})' if url else seller} | "
                       f"{cell(s['seller_pn'] or s['search'])} | {cell(s['order'])} | {money(s['cost'])} |")
                if second:
                    row += f" {self.seller_md(r['second_seller'], r)} |"
                out.append(row)
            out.append("")
        if which == "budget":
            out += self.budget_without_line()
        n += 1
        out += self.boards_step(n) + self.prints_step(n + 1) + [
            f"### {n + 2}. The harness", "", "Wire, housings, contacts and ties are in the lists above. Cut the runs "
            "from the [cut list](harness.md).", ""]
        return out

    def seller_md(self, s: dict | None, r: dict) -> str:
        """A seller as a link, with its part number where it has one."""
        if s is None:
            return ""
        label, url = source_link(s, r)
        if s["company"] != AMAZON and s["seller_pn"]:
            label = f"{label} {s['seller_pn']}"
        return f"[{label}]({url})" if url else label

    def budget_link(self, r: dict) -> str:
        """budget_text for a part sheet: the record it is cut from as a link to its sheet."""
        b = r["budget"]
        if b["cut_from"]:
            return f"cut from the [{self.labels[b['cut_from']]}](../Parts/{b['cut_from']}.html) pack"
        return "nothing bought"

    def board_files(self, r: dict, up: str = "") -> list[str]:
        """A project board's files: the pinned boards release's, else the boards releases."""
        files = [f"[{k}]({v})" for k, v in sorted(self.links.assets("boards").items()) if k.startswith(BOARD_FILES[r["id"]])]
        if files:
            return [f"**Its files** ({self.links.sections['boards']['tag']}): " + ", ".join(files)]
        return [f"**Its files:** the {BOARD_FILES[r['id']]} Gerber, BOM and placement files in the "
                f"[boards release]({self.links.releases('boards')})."]

    def budget_text(self, r: dict, plain: bool = False) -> str:
        """A budget option with no order of its own: what it is cut from (a link to it, or `plain`), or that it
        buys nothing."""
        b = r["budget"]
        if b["cut_from"]:
            name = self.labels[b["cut_from"]]
            return f"cut from the {name if plain else f'[{name}]'} pack"
        return "nothing bought"

    def budget_without_line(self) -> list[str]:
        """The budget build's options that buy nothing of their own: a screw cut from a longer one's pack."""
        rows = [r for r in self.f["records"]
                if r["budget"] and r["budget"]["primary"] is None and r["id"] not in self.f["workshop"]]
        if not rows:
            return []
        return ["The budget options with no line of their own:", "",
                *[f"- [{self.labels[r['id']]}]: {self.budget_text(r)}. {sentence(r['budget']['definition'])}" for r in rows],
                ""]

    def workshop_totals(self) -> str:
        """The workshop's two subtotals in a sentence: every line, and with its budget options."""
        t = self.f["totals"]
        return f"{money(t['workshop'])} for every line, {money(t['workshop_budget'])} with its budget options taken"

    def workshop_budget(self, r: dict) -> str:
        """A workshop record's budget option as its row shows it: its seller's order and cost, or that it buys
        nothing."""
        b = r["budget"]
        if b is None:
            return ""
        s = b["primary"]
        if s is None:
            return f"{self.budget_text(r)}. {cell(sentence(b['definition']))}"
        seller, url = source_link(s, r)
        return f"[{seller}]({url}) {cell(s['seller_pn'])}, {cell(s['order'])}, {money(b['cost'])}"

    def workshop_page(self) -> str:
        """The filament, tools and supplies a builder may already own: optional, in neither build's total, with
        their own subtotals."""
        rows = [self.records[k] for k in self.f["workshop"]]
        t = self.f["totals"]
        out = [*[f"[{self.labels[r['id']]}]:Parts.yaml#{r['id']}" for r in rows], "",
               "# Workshop and things you may own", "",
               "The filament, tools and supplies the build needs that you may already have. This list is optional: "
               "buy only what you do not already have. It is in neither the reference nor the budget build's total "
               "and in no seller's order list. Where a line has a budget option, its sheet says what that gives up.", "",
               "| Part | Qty | Seller | Part number | Order | Line | Budget option | Used at |",
               "|---|---|---|---|---|---|---|---|"]
        for r in rows:
            s = r["primary"]
            seller, url = source_link(s, r)
            used = sorted(self.used_at("records", r["id"]), key=self.rank.get)
            out.append(f"| [{self.labels[r['id']]}] | {cell(r['qty'] or r['qty_buy'])} | [{seller}]({url}) | "
                       f"{cell(s['seller_pn'])} | {cell(s['order'])} | {money(s['cost'])} | {self.workshop_budget(r)} | "
                       f"{', '.join(self.step_link(x, md=True) for x in used)} |")
        return "\n".join(out + ["", f"Workshop subtotal, every line: **{money(t['workshop'])}**; with its budget "
                                    f"options taken: **{money(t['workshop_budget'])}**.", ""])

    def boards_step(self, n: int) -> list[str]:
        boards = [r for r in self.f["records"] if is_board(r)]
        projects = self.links.manifest.get("pcb_projects", {})
        out = [f"### {n}. The boards: {', '.join(self.labels[r['id']] for r in boards)}", "",
               "Each board is made from this project's files by a PCB house that builds and assembles boards "
               "(PCBWay or JLCPCB): upload its Gerber zip, its BOM and its placement file, and order the "
               "assembled board. The house's smallest panel is the order (usually 5).", ""]
        for r in boards:
            link = projects.get(r["id"], "")
            out.append(f"- [{self.labels[r['id']]}]: " + (f"[order it from its shared project]({link}). " if link else "") +
                       self.board_files(r)[0])
        return out + [""]

    def prints_step(self, n: int) -> list[str]:
        assets = self.links.assets("frame")
        projects = [f"[{k}]({v})" for k, v in sorted(assets.items()) if k.endswith(".3mf")]
        zips = [f"[{k}]({v})" for k, v in sorted(assets.items()) if k.endswith(".zip")]
        mw = self.links.manifest.get("makerworld", "")
        petg = [r for r in self.f["records"] if r["id"].startswith("petg_")]
        out = [f"### {n}. The printed parts", "",
               f"Print them yourself (filament: {', '.join(self.labels[r['id']] for r in petg)}, in the optional "
               "[workshop](workshop.md) list), or have a print service print the files. Every part and its file: "
               "[Before you start](start.md).", ""]
        if mw:
            out += [f"- MakerWorld: [the project]({mw})"]
        out += [f"- Bambu Studio projects: {', '.join(projects)}" if projects else
                f"- Bambu Studio projects and print files: the [frame release]({self.links.releases('frame')})"]
        if zips:
            out += [f"- Every part as STL or STEP: {', '.join(zips)}"]
        return out + [""]

    def check_sources(self) -> str:
        """The README's paragraph on re-reading each seller's page before ordering."""
        text = self.readme["what-to-buy"]["text"]
        return next(p for p in text.split("\n\n") if p.startswith(CHECK_SOURCES))

    def harness_page(self) -> str:
        table = re.sub(r"^\| (W\w+) \|", lambda m: f'| <a id="{run_anchor(m.group(1))}"></a>{m.group(1)} |',
                       self.f["harness"], flags=re.M)
        return "\n".join(["# Harness cut list", "", "Every run of the harness: what it joins, its wire, its "
                          "connectors, where it is tied and how long to cut it.", "",
                          readme_md(table, self.links), ""])

    def reference_page(self, a: str) -> str:
        sec = self.readme[a]
        return "\n".join([f"# {sec['title']}", "", readme_md(demote(sec["text"]), self.links, "../"), ""])

    # part libraries
    def part_library(self) -> dict:
        lib = {}
        for k, r in self.records.items():
            lib[k] = {"Name": self.labels[k], "Description": self.record_sheet(r), "Specs": {
                "Defined by": r["defined_by"], **({"Maker": f"{r['maker']} {r['maker_pn']}"} if r["maker_pn"] else {}),
                "Group": r["group"], "In one machine": r["qty"] or "see the note"},
                "Suppliers": {label: {"PartNo": s["seller_pn"] or s["search"] or "-", "Link": url}
                              for s in (r["primary"], r["second_seller"]) if s for label, url in [source_link(s, r)] if url}}
        return lib

    def record_sheet(self, r: dict) -> str:
        out = [r["name"] + ".", ""]
        if r["drawing"]:
            out += [f"Drawing: {r['drawing']}" + (f" (read {r['drawing_read']})" if r["drawing_read"] else ""), ""]
        for e in r["equivalents"]:
            out += [f"**Also accepted:** {e['pn']}: {sentence(e['differs'])}", ""]
        for label, text in (("Bought elsewhere", r["exception"]), ("Note", r["note"])):
            if text:
                out += [f"**{label}.** {text}", ""]
        if r["id"] in self.f["workshop"]:
            out += ["**In the workshop list:** optional, for a builder who does not already have it; in neither "
                    "build's total ([the workshop](../workshop.html)).", ""]
        used = sorted(self.used_at("records", r["id"]), key=self.rank.get)
        if used:
            out += [("**Used at:** " if r["id"] in self.f["workshop"] else "**Fitted at:** ") +
                    ", ".join(self.step_link(s, "../") for s in used), ""]
        out += self.in_the_model(record_key(r["id"]))
        if is_board(r):
            out += self.board_files(r, "../") + [""]
        out += ["**Where to buy**", "", "| | Seller | Part number | Unit | Order | Price seen | Stock seen | Read |",
                "|---|---|---|---|---|---|---|---|"]
        roles = [("Seller", r["primary"]), ("Second seller", r["second_seller"])]
        if r["budget"]:
            roles += [("Budget", r["budget"]["primary"])]
        for role, s in roles:
            if s is None:
                continue
            label, url = source_link(s, r)
            out.append(f"| {role} | {f'[{label}]({url})' if url else label} | {cell(s['seller_pn'] if s['company'] != AMAZON else '')} | "
                       f"{cell(s['unit'])} | {cell(s['order'])} | {cell(s['price_seen'])} | {cell(s['stock_seen'])} | "
                       f"{cell(s['last_read'] if s['company'] != AMAZON else 'a search')} |")
        out.append("")
        if r["budget"]:
            b = r["budget"]
            bought = "" if b["primary"] else f" With the option taken it is {self.budget_link(r)}."
            kept = f" The budget build still orders {b['keep']} of this part, where the budget one cannot go." if b["keep"] else ""
            out += [f"**Budget option.** {sentence(b['definition'])}{bought}{kept} Gives up: {sentence(b['gives_up'])}" +
                    (f" Not for: {sentence(b['not_for'])}" if b["not_for"] else "") +
                    (f" Keeps: {sentence(b['listing'])}" if b["listing"] else ""), ""]
        checks = r["checks"] + (r["budget"]["checks"] if r["budget"] else [])
        if checks:
            out += ["**Checks**", ""] + [f"- {sentence(c['what'])} ({c['accepted']}), {c['when']}: {sentence(c['how'])} "
                                         f"Outside it: {sentence(c['outside'])}" for c in checks] + [""]
        if r["not_this"]:
            out += ["**Not this:** " + "; ".join(r["not_this"]) + ".", ""]
        return "\n".join(out)

    def printed_library(self) -> dict:
        lib = {}
        for k, p in self.printed.items():
            stl, step = self.links.printed_file(p, "stl"), self.links.printed_file(p, "step")
            used = sorted(self.used_at("printed", k), key=self.rank.get)
            text = [p["what"] or p["title"], "",
                    f"**Download:** [{stl[0]}]({stl[1]}) · [{step[0]}]({step[1]})", "",
                    f"**Print:** {p['qty']} in {p['colour']} PETG, about {p['grams']} g each, "
                    f"{' x '.join(str(v) for v in p['size'])} mm on the bed.", ""]
            if p["release"]:
                rel = p["release"]
                text += [f"**Released in:** {rel['title']}: plate {rel['plate']['number']} ({rel['plate']['name']}) "
                         f"of {self.project_link(rel['file'])}.", ""]
            text += [f"**In the whole kit:** plate {p['kit_plate']['number']} ({p['kit_plate']['name']}) of "
                     f"{self.project_link('kit.3mf')}.", ""]
            if p["fasteners"]:
                each = f" (for all {p['qty']})" if p["qty"] > 1 else ""
                text += [f"**Screws and nuts it takes{each}:** " + ", ".join(
                    f"{qty_text(c)} × [{self.labels[k]}](../Parts/{k}.html)"
                    for k, c in sorted(p["fasteners"].items(), key=lambda kv: self.labels[kv[0]])) + ".", ""]
            if used:
                text += ["**Fitted at:** " + ", ".join(self.step_link(s, "../") for s in used), ""]
            text += self.in_the_model(printed_key(k))
            lib[k] = {"Name": self.labels[k], "Description": "\n".join(text),
                      "Specs": {"Quantity": str(p["qty"]), "Colour": p["colour"], "Mass": f"{p['grams']} g"}}
        return lib

    def in_the_model(self, key: str) -> list[str]:
        """A part sheet's way to the part in the first page's 3D view, for a part the model draws."""
        return [f"**In the model:** [show it](../index.html#bom-{key})", ""] if self.items[key]["nodes"] else []

    def project_link(self, name: str) -> str:
        """A Bambu Studio project: the frame release's file, else its name (the frame release attaches it)."""
        url = self.links.assets("frame").get(name)
        return f"[{name}]({url})" if url else name

    def buildconf(self) -> dict:
        return {
            "Title": TITLE, "Authors": ["the MaD project"], "LandingPage": "index.md",
            "PageBOMTitle": "### For this step", "Fussy": False,
            "CustomCategories": {**{category(g): {"Reuse": False, "DisplayName": g} for g in self.f["groups"]},
                                 "printed": {"Reuse": False, "DisplayName": PRINTED}},
            "Exclude": ["README.md"],
            "Navigation": [
                {"Title": "Before you start", "Link": "start.md"},
                {"Title": "Steps", "Link": "step1.md", "SubNavigation": [
                    {"Title": f"{s['id']}. {s['title']}", "Link": page(s["id"])} for s in self.steps]},
                {"Title": "Buy", "Link": "buy.md"},
                {"Title": "Workshop", "Link": "workshop.md"},
                {"Title": "Harness cut list", "Link": "harness.md"},
                {"Title": "Reference", "Link": f"readme/{self.reference[0]}.md", "SubNavigation": [
                    {"Title": self.readme[a]["title"], "Link": f"readme/{a}.md"} for a in self.reference]}]}

    def write(self, out: Path, glb: Path, three: Path) -> None:
        self.out = out
        if out.exists():
            shutil.rmtree(out)
        (out / "assets").mkdir(parents=True)
        (out / "_templates").mkdir()
        dump = lambda name, data: (out / name).write_text(json.dumps(data, indent=1, ensure_ascii=False))  # noqa: E731
        dump("buildconf.yaml", self.buildconf())
        dump("Parts.yaml", self.part_library())
        dump("Printed.yaml", self.printed_library())
        (out / "index.md").write_text(self.overview())
        (out / "start.md").write_text(self.start_page())
        for s in self.steps:
            (out / page(s["id"])).write_text(self.step_page(s))
        (out / "buy.md").write_text(self.buy_page())
        (out / "workshop.md").write_text(self.workshop_page())
        (out / "harness.md").write_text(self.harness_page())
        (out / "readme").mkdir()
        for a in self.reference:
            (out / "readme" / f"{a}.md").write_text(self.reference_page(a))
        shutil.copy(glb, out / "assets" / "guide.glb")
        (out / "assets" / "model.json").write_text(json.dumps(self.model_index(), ensure_ascii=False, separators=(",", ":")))
        (out / "assets" / "guide.json").write_text(json.dumps(self.page_info()))
        for src, dst in THREE_FILES:
            target = out / "assets" / "three" / dst
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(three / src, target)
        for f in (HERE / "static").iterdir():
            shutil.copy(f, out / "assets" / f.name)
        shutil.copy(HERE / "templates" / "footer.html.jinja", out / "_templates" / "footer.html.jinja")

    def page_info(self) -> dict:
        m = self.links.manifest
        return {"machine": m.get("machine", ""), "preview": self.links.preview, "commit": self.f["commit"]["sha"],
                "notes": f"https://github.com/{REPO}/releases/tag/"}


def sentence(text: str) -> str:
    text = text.strip()
    return text[:1].upper() + text[1:] + ("" if text.endswith((".", "!", "?")) else ".")


def cell(text: str) -> str:
    return (text or "").replace("|", "/").replace("\n", " ")


def category(group: str) -> str:
    """A sourcing group's GitBuilding category."""
    return re.sub(r"\W+", "_", group.lower())


def run_anchor(run: str) -> str:
    return f"run-{run.lower()}"


def qty_text(n: float) -> str:
    return f"{n:g}" if float(n).is_integer() else f"{n:.2f} m"


def sub_anchor(step: str) -> str:
    return f"sub-{step.replace('.', '-')}"


def record_key(record: str) -> str:
    return f"r-{record}"


def printed_key(name: str) -> str:
    return f"p-{name}"


def view_div(page_key: str, view: dict) -> str:
    """A page's 3D view, one line of HTML: its controls (those its view has no use for hidden), the canvas's place
    and the panel that says what was clicked. The page holds their room from the start; the guide's script fills
    them from the page's entry in assets/model.json."""
    stages = view.get("stages", [])
    timed = "" if any(s["weight"] > 0 for s in stages) else " hidden"
    ghost = "" if view["mode"] == "step" and stages else " hidden"
    several = "" if len(stages) > 1 else " hidden"

    def button(name: str, text: str, title: str, more: str = "") -> str:
        return f'<button type="button" class="mad-{name}" title="{title}"{more}>{text}</button>'

    def arrow(name: str, text: str, title: str) -> str:
        return button(name, text, title, f' aria-label="{title}"')

    return (f'<div class="mad-view" data-page="{escape(page_key)}"><div class="mad-bar">'
            f'{button("play", "Play", "Bring the parts together", timed)}'
            f'{button("restart", "Restart", "Take the parts apart again", timed)}'
            f'<label class="mad-scrub"{timed}>Apart<input type="range" min="0" max="1000" step="1" '
            'aria-label="Apart to fitted">Fitted</label>'
            f'<label class="mad-check"{ghost}><input type="checkbox" checked>Ghost earlier parts</label>'
            f'<span class="mad-stages"{several}>'
            f'{arrow("earlier", "‹", "The stage before")}'
            '<span class="mad-scope"></span>'
            f'{arrow("later", "›", "The next stage")}'
            f'{button("whole", "Whole step", "Show every part of this step")}</span>'
            f'{button("reset", "Reset view", "Turn the view back to where it started")}</div>'
            '<div class="mad-canvas" tabindex="0" role="application" aria-label="3D view. Drag to turn it, scroll to '
            'zoom, click a part to see what it is."></div>'
            '<div class="mad-info" aria-live="polite">Loading the model...</div></div>')


# --- running it ----------------------------------------------------------------------------------
def gitbuilding() -> str:
    exe = os.environ.get("GITBUILDING") or shutil.which("gitbuilding")
    if not exe:
        sys.exit("GitBuilding not found: pip install -r guide/requirements.txt, or set GITBUILDING")
    return exe


def three_dir() -> Path:
    d = Path(os.environ.get("THREE_DIR", HERE / "node_modules" / "three"))
    if not (d / "build" / "three.module.min.js").exists():
        sys.exit(f"three.js not found at {d}: run npm ci in guide/, or set THREE_DIR")
    return d


def build(facts: dict, glb: Path, manifest: dict | None, out: Path, three: Path | None = None) -> Path:
    """Write the GitBuilding project to out/project and build it; returns the site folder."""
    project = out / "project"
    Guide(facts, manifest).write(project, glb, three or three_dir())
    subprocess.run([gitbuilding(), "build-html", "--hardwarnings", "--promotefussy"], cwd=project, check=True)
    return project / "_site"


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--facts", type=Path, help="the folder holding facts.json and guide.glb (guide/facts.py)")
    ap.add_argument("--manifest", type=Path, help="the machine release's manifest; without it, a preview")
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()
    facts_dir = args.facts
    if facts_dir is None:
        facts_dir = args.out / "facts"
        subprocess.run([sys.executable, "-m", "guide.facts", str(facts_dir)], cwd=HERE.parent, check=True)
    manifest = json.loads(args.manifest.read_text()) if args.manifest else None
    site = build(json.loads((facts_dir / "facts.json").read_text()), facts_dir / "guide.glb", manifest, args.out)
    print(f"site: {site}")


if __name__ == "__main__":
    main()
