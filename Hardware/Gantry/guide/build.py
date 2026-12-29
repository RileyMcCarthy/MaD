"""The build guide: facts.json + guide.glb + a machine manifest -> a GitBuilding project -> a static site.

    python -m guide.build --facts DIR --manifest machine.json --out OUT
    python -m guide.build --out OUT                     # a preview from this commit (collects the facts first)

OUT/project is the GitBuilding project, OUT/project/_site the site. Every link in it is relative, so the
same files serve from /MaD/build/ and from /MaD/build/preview/.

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
PRINTED = "Printed parts"
NUTS = ("nuts", "black_nuts")
OUT = ' target="_blank" rel="noopener"'      # a link out of the guide opens beside it
SHOW = '<button type="button" class="mad-show-button" title="Show this part in the 3D view">Show</button>'
START_PAGE = "start.md"
# README sections the guide carries in its own pages.
CARRIED = {"assembly-order": "index.md", "arrival-checks": "checks.md"}
PRINT_SETTINGS = "**Settings.**"   # the README's list of slicer settings: the Print page gives each one's bold lead
IMAGES = "assets/readme"       # the README's pictures, in the site
FACING = "Front is the side the grips are on; left and right are as you face it."
# The checks the checks page gives, in its order: those done on a part as it arrives. A part's sheet has every check.
ON_ARRIVAL = ("on arrival", "on arrival, before wiring")
MODELLED = "; modelled as "    # where a check's accepted range names the model's parameter
SIDE_MIN = 0.3                 # a view is "from the left" or "from above" when this much of its direction is that way
COLOURS = "; colours, "        # where a run's wire, in the cut list, goes on to its cores' colours
HARNESS_NOTES = ("Junction X1",)                  # the README's notes under the cut list that its page carries
HARNESS_COLUMNS = ("Run", "What", "From", "To", "Connectors", "Wire", "Cut (mm)")    # the cut list's columns its page gives
KIT_TITLE = "### Parts"        # the heading over GitBuilding's list of a chapter's parts, inside the chapter's kit list
BY_THE_METRE = re.compile(r"[\d.]+ m\b")     # a record's quantity that is a length of wire, not a count
BOARDS = "boards"              # the Buy page's boards step
VERSIONS = "Versions"          # the first page's table of pinned releases, in a released guide
# Each project board's files in a boards release: the release's assets whose names start with its KiCad project's.
BOARD_FILES = {"edge_board": "MaD_Edge", "ds2_addon": "DS2_Addon"}
THREE_FILES = (("build/three.module.min.js", "three.module.min.js"),
               ("examples/jsm/loaders/GLTFLoader.js", "addons/loaders/GLTFLoader.js"),
               ("examples/jsm/controls/OrbitControls.js", "addons/controls/OrbitControls.js"),
               ("examples/jsm/utils/BufferGeometryUtils.js", "addons/utils/BufferGeometryUtils.js"))


# --- names and links -----------------------------------------------------------------------------
def chapter_page(key: str) -> str:
    return f"ch-{key}.md"


def html(md_link: str) -> str:
    """A link to a Markdown page of the guide, as a link to the page it is built into."""
    path, _, fragment = md_link.partition("#")
    return path.removesuffix(".md") + ".html" + (f"#{fragment}" if fragment else "")


def anchor(heading: str) -> str:
    """A heading's anchor, as GitHub and GitBuilding both make it."""
    return re.sub(r"[^\w\- ]", "", heading.strip().lower()).replace(" ", "-")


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


def part_labels(facts: dict) -> dict[str, str]:
    """{record id or printed part: its name as every page, chip and list of the guide gives it}. A printed part
    with a bought part's name says that it is printed."""
    bought = {r["id"]: r["name"] for r in facts["records"]}
    printed = {p["name"]: f"{p['title']}, printed" if p["title"] in bought.values() else p["title"] for p in facts["printed"]}
    return labels(bought | printed)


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
        self.local: dict[str, str] = {}      # README anchor -> the guide page (from the site's root) that carries it:
                                             # a section the guide carries or shows as a reference page, a chapter
        self.images: set[str] = set()        # the README's pictures the pages show: copied into the site (IMAGES)

    def repo(self, path: str, raw: bool = False) -> str:
        return f"https://github.com/{REPO}/{'raw' if raw else 'blob'}/{self.ref}/{GANTRY_PATH}/{path}"

    def image(self, path: str, up: str = "") -> str:
        """A picture of the README: the site's own copy of it, so a page shows it whatever the ref."""
        self.images.add(path)
        return f"{up}{IMAGES}/{Path(path).name}"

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
_LIST_AFTER_TEXT = re.compile(r"^(?![-*] |\d+\. |\||\s)(.+)\n(?=[-*] |\d+\. )", re.M)    # a list straight under a line of text


def readme_md(text: str, links: Links, up: str = "") -> str:
    """README Markdown for a guide page `up` below the site's root: an anchor goes to the guide page that carries
    its section, else into the README; a picture is the site's own copy; any other relative path goes into the
    repository at the frame's ref. A list straight under a line of text gets the blank line GitBuilding's Markdown
    needs before it reads it as a list."""
    def fix(m: re.Match) -> str:
        bang, label, url = m.groups()
        if url.startswith(("http://", "https://", "mailto:")):
            return m.group(0)
        url = links.readme(url, up) if url.startswith("#") else links.image(url, up) if bang else links.repo(url)
        return f"{bang}[{label}]({url})"
    return _MD_LINK.sub(fix, _LIST_AFTER_TEXT.sub(r"\1\n\n", text))


def demote(text: str) -> str:
    """A README section's headings one level up, so the section's own title is the page's only top heading."""
    return re.sub(r"^#(#+) ", r"\1 ", text, flags=re.M)


def anchors(text: str) -> set[str]:
    return {url[1:] for _, _, url in _MD_LINK.findall(text) if url.startswith("#")}


# --- the order lists -----------------------------------------------------------------------------
def is_board(r: dict) -> bool:
    return r["id"] in BOARD_FILES


def orders(facts: dict) -> dict[str, list[dict]]:
    """{shop: its records}: the order lists (viewer_export's, in facts.json). A record's order is its seller's
    ("primary"). The project boards are their own step."""
    records = {r["id"]: r for r in facts["records"]}
    out: dict[str, list[dict]] = {}
    for shop, ids in facts["orders"].items():
        mine = [records[k] for k in ids if not is_board(records[k])]
        if mine:
            out[shop] = mine
    return out


def part_numbers(s: dict) -> list[str]:
    """A source's part numbers: one, or the several its unit is made of ('A + B': one unit is one of each)."""
    return [p.strip() for p in s["seller_pn"].split(" + ")]


def order_lines(lines: list[dict]) -> list[tuple[str, int]]:
    """(part number, quantity in the seller's units) for every part number the lines order, in their order: a part
    number two lines order once, with both quantities."""
    out: dict[str, int] = {}
    for r in lines:
        for pn in part_numbers(r["primary"]):
            out[pn] = out.get(pn, 0) + r["primary"]["units"]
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


def mcmaster_paste(lines: list[dict]) -> str:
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
        self.labels = part_labels(facts)
        self.metres = {k for k, r in self.records.items() if BY_THE_METRE.match(r["qty"])}
        self.build = facts["build"]
        self.chapters = self.build["chapters"]
        self.steps = self.build["steps"]
        self.order = [k for c in self.chapters for k in c["steps"]]
        self.rank = {k: i for i, k in enumerate(self.order)}
        self.nodes = {n["name"]: n for n in facts["nodes"]}
        self.runs = cut_list(facts["harness"])
        self.readme = facts["readme"]
        self.reference = self.reference_pages()
        self.links.local |= CARRIED
        self.links.local |= {anchor(self.chapter_title(c)): chapter_page(c["key"]) for c in self.chapters}
        for a in self.reference:
            self.links.local[a] = f"readme/{a}.md"
            self.links.local |= {sub: f"readme/{a}.md#{sub}" for sub in self.readme[a]["subs"]}
        self.items = self.item_index()
        self.pages = self.view_pages()

    def about(self) -> str:
        """What the machine is: the first sentence of the README's first section."""
        return re.match(r"[^.]*\.", self.readme["what-the-machine-does"]["text"].strip()).group(0)

    def print_settings(self) -> list[str]:
        """The slicer settings: the bold lead of each line of the README's list of them."""
        block = next(b for b in self.f["print"].split("\n\n") if b.startswith(PRINT_SETTINGS))
        lines = [x for x in block.splitlines() if x.startswith("- ")]
        leads = [m.group(1).rstrip(".:") for x in lines if (m := re.match(r"- \*\*(.+?)\*\*", x))]
        if len(leads) != len(lines):
            raise ValueError("a print setting of the README does not start with its setting in bold")
        return leads

    def reference_pages(self) -> list[str]:
        """The README sections the guide's words link to and its steps cite, in the README's order: each is a
        guide page."""
        words = [self.f["harness"], *(c["intro"] for c in self.chapters)]
        wanted = set().union(*map(anchors, words)) | {anchor(s["see"]) for s in self.steps.values() if s["see"]}
        return [a for a, sec in self.readme.items()
                if a not in CARRIED and (a in wanted or wanted & set(sec["subs"]))]

    # where a step is, and where a record or printed part is used
    def chapter(self, key: str) -> dict:
        return next(c for c in self.chapters if c["key"] == key)

    def chapter_title(self, c: dict) -> str:
        return f"{self.chapters.index(c) + 1}. {c['title']}"

    def step_ref(self, step: str | None) -> tuple[str, str]:
        """(label, link from the site's root to the built page) of a step; of the start page for what is used
        before the first."""
        target = START_PAGE if step is None else f"{chapter_page(self.steps[step]['chapter'])}#{step}"
        return "Before you start" if step is None else self.steps[step]["number"], html(target)

    def used_at(self, kind: str, key: str) -> list[str | None]:
        """The steps that use a record or printed part, in order: a tool's are the steps that take it in hand;
        any other's the steps that fit it, None first for one used before the first step."""
        field = {"records": "record", "printed": "printed"}[kind]
        if tool := next((t for t in self.build["tools"].values() if t[field] == key), None):
            return list(tool["steps"])
        before = [None] if self.build["before"][kind].get(key) else []
        return before + [k for k in self.order if self.steps[k][kind].get(key)]

    def step_links(self, kind: str, key: str, up: str) -> str:
        """The steps that use a record or printed part, as Markdown links from a part sheet `up` below the site's
        root."""
        def one(step: str | None) -> str:
            label, link = self.step_ref(step)
            return f"[{label.lower() if step is None else 'step ' + label}]({up}{link})"
        return ", ".join(one(s) for s in self.used_at(kind, key))

    def amount(self, record: str, n: float) -> str:
        """How much of a record: a count, or metres of wire."""
        return f"{n:.2f} m" if record in self.metres else f"{n:g}"

    def version_note(self) -> str:
        if self.links.preview:
            c = self.f["commit"]
            built = f"Built from commit `{c['sha'][:10]}`" if c["sha"] else "Built outside a git checkout"
            return (f"**Preview, not a release.** {built}"
                    f"{' with changes not yet committed' if c['dirty'] else ''}. A machine release pins a "
                    "version of every section; use a released guide to build.")
        m = self.links.manifest
        return f"**Machine {m['machine'].removeprefix('machine-')}**, released {m.get('date', '')}."

    def kit(self, steps: list[dict]) -> tuple[list[str], list[str]]:
        """The reference lines and the hidden quantity links for what these steps use: GitBuilding's page list
        and the whole machine's bill of materials are made from them."""
        recs, prints = Counter(), Counter()
        for s in steps:
            recs.update(s["records"])
            prints.update(s["printed"])
        refs = [f"[{self.labels[k]}]:Parts.yaml#{k}" for k in recs] + [f"[{self.labels[k]}]:Printed.yaml#{k}" for k in prints]
        qty = [f"[{self.labels[k]}]{{Qty: {self.amount(k, n)}, Cat: {category(self.records[k]['group'])}}}"
               for k, n in recs.items()]
        qty += [f"[{self.labels[k]}]{{Qty: {n}, Cat: printed}}" for k, n in prints.items()]
        return refs, ['<div class="mad-qty" hidden>', "", *[f"* {q}" for q in qty], "", "</div>"] if qty else []

    def overview(self) -> str:
        versions = [f"| {name} | [{s['tag']}]({s['url']}) | {s.get('date', '')} |"
                    for key, name in SECTIONS.items() if (s := self.links.sections.get(key))]
        pinned = [f"## {VERSIONS}", "", "| Section | Version | Released |", "|---|---|---|", *versions, ""] if versions else []
        first = self.chapters[0]
        chapters = [f'1. [{c["title"]}]({chapter_page(c["key"])}){{step}}: {counted(len(c["steps"]), "step")} '
                    f'<span class="mad-progress" data-chapter="{c["key"]}"></span>' for c in self.chapters]
        refs, qty = self.kit([self.build["before"]])
        t = self.f["totals"]
        return "\n".join([
            *refs, "", f"# {TITLE}", "", self.version_note(), "",
            self.about(), "",
            f'<p class="mad-start"><a class="mad-button" href="{html(chapter_page(first["key"]))}">Start building: '
            f'{escape(first["title"])}</a> <a class="mad-button mad-continue" href="{html(chapter_page(first["key"]))}" hidden>'
            f'Continue</a> <a href="{html(START_PAGE)}">Before you start</a></p>', "",
            "## The chapters", "", FACING, "", *chapters, "",
            "## Every part", "", "Click a part or a row to find it in the other.", "",
            f'<div class="mad-explorer">{view_div("index", self.pages["index"])}{self.bom_block()}</div>', "",
            "## Buying", "",
            f"- [Buy](buy.md): {money(t['machine'])} priced, before shipping, tax and the boards",
            "- [Bill of materials]{BOM}",
            "- [Harness cut list](harness.md)", "",
            *pinned, *qty, ""])

    # the parts, as the first page lists them and the 3D views name them
    def item_index(self) -> dict[str, dict]:
        """{key: item}: every sourcing record ("r-<id>") and printed part ("p-<name>") with its quantity over the
        whole build, the steps that use it, its nodes in the 3D model, its sheet and where it comes from: a
        record's seller, a printed part's files."""
        total: Counter = Counter()
        for s in [self.build["before"], *self.steps.values()]:
            total.update(s["records"])
        out = {}
        for k, r in self.records.items():
            label, url = source_link(r["primary"], r)
            out[record_key(k)] = {
                "title": self.labels[k], "group": r["group"], "sheet": f"Parts/{k}.html", "qty": self.amount(k, total[k]),
                "steps": self.used_at("records", k),
                "nodes": [n["name"] for n in self.f["nodes"] if k in n["records"]],
                "buy": {"label": label, "url": url}, "files": None}
        for k, p in self.printed.items():
            out[printed_key(k)] = {
                "title": self.labels[k], "group": PRINTED, "sheet": f"Printed/{k}.html", "qty": str(p["qty"]),
                "steps": self.used_at("printed", k), "nodes": p["nodes"],
                "buy": None,
                "files": {ext: self.links.printed_file(p, ext)[1] for ext in ("stl", "step")}}
        return out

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
                buy = it["buy"]
                source = link(buy["label"], buy["url"], True) if buy["url"] else escape(buy["label"])
            return (f'<tr id="bom-{key}" data-item="{key}"><td>{escape(it["qty"])}</td><td>{escape(it["title"])}{show}</td>'
                    f'<td>{steps}</td><td>{source}</td><td>{link("Sheet", it["sheet"])}</td></tr>')

        bodies = []
        for group in [*self.f["groups"], PRINTED]:
            rows = [row(k, it) for k, it in self.items.items() if it["group"] == group]
            bodies.append(f'<tbody><tr class="mad-group"><th colspan="5">{escape(group)}</th></tr>{"".join(rows)}</tbody>')
        head = "<thead><tr><th>Qty</th><th>Part</th><th>Used at</th><th>Where to get it</th><th></th></tr></thead>"
        return ('<div class="mad-bom"><input type="search" class="mad-filter" placeholder="Filter parts" '
                f'aria-label="Filter parts"><table>{head}{"".join(bodies)}</table></div>')

    # the 3D views: what each page shows, and how each step's parts come together
    def carriers(self, name: str) -> list[str]:
        """The parts a node sits on, nearest first: a screw, nut or T-nut its seat, a part the part it rides on,
        and so on up to the part that reaches the machine."""
        n = self.nodes[name]
        out, at = [], n["seat"] if "hw" in n else self.build["rides_on"].get(name)
        while at:
            out.append(at)
            at = self.build["rides_on"].get(at)
        return out

    def stage(self, key: str) -> dict:
        """A step's view on its own clock from 0 (apart) to 1 (fitted): per node the moves it makes ([start, end,
        the offset it starts the move at]) and the span it fades in over. A viewer only interpolates.

        The step's own nodes go in order: its T-nuts, its nuts, its parts, its screws, then its cables fading in.
        On the bench a part goes onto the part it rides on. On the machine a part arrives as one with everything
        fitted to it at earlier steps: each of those shares its move. A node whose way on has no length fades in.

        "into" is what the step's own nodes go into or onto: each one's seat or the part it rides on, which the
        view draws in its own colour among the ghosts. "seen" says in the build's words which side of the machine
        the view opens on (a bench part is turned in the hand: it has none). "view" is the side the camera looks from (the unit direction
        from the work to it) and "laid" where each node lies when the bench holds several loose bodies ({node: its
        offset from its place in the machine}): both are guide/fit.py's."""
        step, rank = self.steps[key], self.rank[key]
        bench = bool(step["on"])
        own = [self.nodes[n] for n in step["nodes"]]
        hw = lambda *kinds: [n["name"] for n in own if n.get("hw") in kinds]                    # noqa: E731
        parts = [n["name"] for n in own if "hw" not in n and not n["run"]]
        cables = [n["name"] for n in own if n["run"]]
        way = lambda name: self.nodes[name]["bench_fit" if bench and name in parts else "fit"]  # noqa: E731
        acts = [(0.5, hw("tnuts")), (0.5, hw(*NUTS)), (1.0, parts), (0.5, hw("screws")), (0.5, cables)]
        acts = [(w if any(way(n)["dist"] for n in names) else w / 2, names) for w, names in acts if names]
        total = sum(w for w, _ in acts)
        moves: dict[str, list] = {}
        fades: dict[str, list] = {}
        clock = 0.0
        for w, names in acts:
            span = [round(clock / total, 4), round((clock + w) / total, 4)]
            clock += w
            for name in names:
                with_it = [name] if name not in parts else [name] + [
                    m for m, n in self.nodes.items() if name in self.carriers(m) and
                    (self.rank[n["step"]] < rank or (n["step"] == key and n.get("hw") in ("tnuts", *NUTS)))]
                if not (f := way(name))["dist"]:
                    fades |= {m: span for m in with_it}
                    continue
                for m in with_it:
                    moves.setdefault(m, []).append([*span, *(round(v * f["dist"], 1) for v in f["dir"])])
        into = list(dict.fromkeys(c for name in step["nodes"] for c in self.carriers(name)[:1] if c not in step["nodes"]))
        return {"id": key, "rank": rank, "bench": step["bench"] if bench else None,
                "nodes": step["nodes"], "lit": step["lit"], "into": into, "moves": moves, "fades": fades,
                "seen": None if bench else seen_from(step["view"]),
                "view": step["view"], "laid": step["laid"]}

    def view_pages(self) -> dict[str, dict]:
        """{page: what its 3D view shows}: the first page the whole machine, from the side "view"; a chapter
        one stage per step."""
        return {"index": {"mode": "home", "view": self.f["view"]},
                **{chapter_page(c["key"])[:-3]: {"stages": [self.stage(k) for k in c["steps"]]} for c in self.chapters}}

    def model_index(self) -> dict:
        """What the 3D views and the lists share (assets/model.json): the steps in order (a step's rank is its
        place), every node of the model with the rank it is fitted at, the rank its body reaches the machine at,
        that body and the parts it is (a cable: its row of the cut list, "cut"; a screw, nut or T-nut: "small"),
        every part with its nodes, steps and sources, and each page's view."""
        def node_items(n: dict) -> list:
            if n["print"]:
                return [[printed_key(n["print"]), 1]]
            return [[record_key(k), n["group"].get(k, 0)] for k in n["records"]]

        def item(it: dict) -> dict:
            return {k: v for k, v in it.items() if k != "group"} | {"steps": [list(self.step_ref(s)) for s in it["steps"]]}

        return {"steps": self.order,
                "nodes": {n["name"]: {"at": self.rank[n["step"]], "on": self.rank[n["mount"]], "body": n["body"],
                                      "title": n["title"], "what": n["what"], "items": node_items(n),
                                      "cut": f"harness.html#{run_anchor(n['run'])}" if n["run"] else None,
                                      "small": "hw" in n}
                          for n in self.f["nodes"]},
                "items": {k: item(it) for k, it in self.items.items()},
                "pages": self.pages}

    # a chapter's page
    def chapter_nav(self, c: dict) -> str:
        """Previous chapter, where this one is, next chapter, and the way back to every part: one line of HTML.
        A narrow page drops each neighbour's title (.mad-where)."""
        k = self.chapters.index(c)
        before = (html(chapter_page(self.chapters[k - 1]["key"])), self.chapter_title(self.chapters[k - 1])) if k else (
            html(START_PAGE), "Before you start")
        def way(rel: str, href: str, word: str, where: str) -> str:
            return f'<a rel="{rel}" href="{href}">{word}<span class="mad-where">: {escape(where)}</span></a>'

        links = [way("prev", before[0], "Previous", before[1]), f'<span>Chapter {k + 1} of {len(self.chapters)}</span>']
        if k + 1 < len(self.chapters):
            after = self.chapters[k + 1]
            links.append(way("next", html(chapter_page(after["key"])), "Next", self.chapter_title(after)))
        links.append('<a href="index.html">All parts</a>')
        return f'<nav class="mad-steps-nav" aria-label="Chapters">{"".join(links)}</nav>'

    def kit_list(self, c: dict, parts: bool) -> list[str]:
        """A chapter's kit list, folded shut under one line that says how much is in it: GitBuilding's list of
        the chapter's parts (where it has any) and its tools."""
        steps = [self.steps[k] for k in c["steps"]]
        kinds = len({k for s in steps for k in (*s["records"], *s["printed"])})
        tools = list(dict.fromkeys(t for s in steps for t in s["tools"]))
        holds = [counted(kinds, "part")] * bool(kinds) + [counted(len(tools), "tool")] * bool(tools)
        out = ['<details class="mad-kit" markdown="1">', f"<summary>For this chapter: {', '.join(holds)}</summary>", ""]
        if parts:
            out += ["{{BOM}}", ""]
        if tools:
            out += ["**Tools:** " + "; ".join(f"[{self.build['tools'][t]['name']}](tools.md#{tool_anchor(t)})" for t in tools) + ".", ""]
        return [*out, "</details>", ""]

    def chip(self, item: str, qty: float | None = None, said: str = "") -> str:
        """A part a step takes, with how many (and that as the chip says it): a link to its sheet. Without a
        count: one the step uses again."""
        it = self.items[item]
        count = "" if qty is None else f' data-qty="{qty:g}"'
        amount = "" if qty is None else f'<span class="mad-n">{said}</span> '
        return f'<a class="mad-chip" data-item="{item}"{count} href="{it["sheet"]}">{amount}{escape(it["title"])}</a>'

    def tool(self, tool_id: str) -> str:
        """A tool a step takes: its name, linked to its sheet where it is bought for this build or printed."""
        t = self.build["tools"][tool_id]
        sheet = f"Parts/{t['record']}.html" if t["record"] else f"Printed/{t['printed']}.html" if t["printed"] else ""
        if sheet:
            return f'<a class="mad-tool" data-tool="{tool_id}" href="{sheet}">{escape(t["name"])}</a>'
        return f'<span class="mad-tool" data-tool="{tool_id}">{escape(t["name"])}</span>'

    def cut_line(self, run: str, made: bool) -> str:
        """A run on the card of a step that cuts it or fits one of its ends: its name, linked to its row of the cut
        list, where it goes and its cores' colours in the order of those terminals. The step that cuts it gives its
        wire and its length first (each piece's, where it is several)."""
        row, more = self.runs[run], self.f["runs"][run]
        said = []
        if made:
            pieces = f", as pieces of {listed([str(p) for p in more['pieces']])} mm in the order of its terminals" * bool(more["pieces"])
            said.append(f"{row['Wire'].split(COLOURS)[0]}, cut {row['Cut (mm)']} mm{pieces}")
        said.append(f"From {row['From']} to {row['To']}")
        if more["colours"]:
            said.append(f"Colours in that order: {', '.join(more['colours'])}")
        return (f'<p data-run="{run}"><a href="{html("harness.md")}#{run_anchor(run)}">{run}</a> '
                f'{escape(row["What"])}{"".join(f". {escape(sentence(s))[:-1]}" for s in said)}.</p>')

    def card(self, key: str) -> str:
        """A step's card, one line of HTML: its tick, number and action, what it takes (a chip per record and
        printed part it fits or uses up, then its tools), its ruler marks, the cut list's row of each run it cuts or
        ends, its warnings, and how to tell it is done."""
        s = self.steps[key]
        chips = [self.chip(record_key(k), n, f"{self.amount(k, n)} of" if k in self.metres else f"{n} ×")
                 for k, n in s["records"].items()]
        chips += [self.chip(printed_key(k), n, f"{n} ×") for k, n in s["printed"].items()]
        chips += [self.chip(record_key(k)) for k in s["uses"] if k not in s["records"]]
        tools = [self.tool(t) for t in s["tools"]]
        out = [f'<input type="checkbox" class="mad-tick" data-tick="{key}" aria-label="Step {s["number"]} done">',
               f'<a class="mad-num" href="#{key}">{s["number"]}</a>',
               f'<p class="mad-do">{escape(s["do"])}</p>']
        if chips or tools:
            out.append(f'<div class="mad-need">{" ".join(chips + tools)}</div>')
        if s["marks"]:
            out.append(f'<p class="mad-marks"><span class="mad-label">Marks:</span> {escape("; ".join(s["marks"]))}.</p>')
        runs = cut_runs(s)
        if runs:
            out.append(f'<div class="mad-cut">{"".join(self.cut_line(r, r in s["make"]) for r in runs)}</div>')
        if s["warn"]:
            warn = "".join(f'<p><span class="mad-label">Take care:</span> {escape(w)}</p>' for w in s["warn"])
            out.append(f'<div class="mad-warn">{warn}</div>')
        if s["done"]:
            out.append(f'<p class="mad-done"><span class="mad-label">Done:</span> {escape(s["done"])}</p>')
        return f'<li class="mad-card" id="{key}" data-step="{key}">{"".join(out)}</li>'

    def chapter_md(self, c: dict) -> str:
        steps = [self.steps[k] for k in c["steps"]]
        refs, qty = self.kit(steps)
        key = chapter_page(c["key"])[:-3]
        return "\n".join([
            *refs, "", f"# {self.chapter_title(c)}", "", self.chapter_nav(c), "",
            view_div(key, self.pages[key]), "",
            *self.kit_list(c, bool(qty)),
            readme_md(c["intro"], self.links), "",
            '<ol class="mad-cards">', *[self.card(k) for k in c["steps"]], "</ol>", "", self.chapter_end(c), "", *qty, ""])

    def chapter_end(self, c: dict) -> str:
        """Under a chapter's last card: the chapter that follows, by name, or that the build is done."""
        k = self.chapters.index(c)
        if k + 1 == len(self.chapters):
            return '<p class="mad-onward">The machine is built. <a href="index.html">All parts</a></p>'
        after = self.chapters[k + 1]
        return (f'<p class="mad-onward">Next: <a href="{html(chapter_page(after["key"]))}">'
                f'{escape(self.chapter_title(after))}</a></p>')

    # the pages before the build
    def start_page(self) -> str:
        """Before you start: one sentence and the list of what to do first, each a tick box, one line and one link."""
        t = self.f["totals"]
        boards = [r for r in self.f["records"] if is_board(r)]
        tools = self.build["tools"]
        todo = [
            ("order", "Order the parts", f"{counted(len(orders(self.f)), 'order')}, {money(t['machine'])} priced",
             "Buy", html("buy.md")),
            ("boards", "Order the two boards", ", ".join(self.labels[r["id"]] for r in boards),
             "The boards", f"{html('buy.md')}#{BOARDS}"),
            ("print", "Print the parts, or have them printed",
             f"{sum(p['qty'] for p in self.printed.values())} parts from {counted(len(self.printed), 'file')}",
             "Print", html("print.md")),
            ("tools", "Gather the tools",
             f"{counted(len(tools), 'tool')}; {sum(1 for x in tools.values() if x['record'])} you may need to buy",
             "Tools", html("tools.md"))]
        items = [f'<li id="start-{k}"><label><input type="checkbox" class="mad-tick" data-tick="start-{k}"> {escape(what)}</label>: '
                 f'{escape(shown)}. <a href="{link}">{escape(label)}</a></li>' for k, what, shown, label, link in todo]
        return "\n".join(["# Before you start", "", "Tick these off; each links to its detail.", "",
                          '<ol class="mad-todo">', *items, "</ol>", ""])

    def print_page(self) -> str:
        prints = sorted(self.printed.values(), key=lambda p: p["title"])
        table = ["| Part | Qty | Colour | Files |", "|---|---|---|---|"]
        for p in prints:
            stl, step = self.links.printed_file(p, "stl"), self.links.printed_file(p, "step")
            table.append(f"| [{self.labels[p['name']]}] | {p['qty']} | {p['colour']} | [STL]({stl[1]}) · [STEP]({step[1]}) |")
        return "\n".join([
            *[f"[{self.labels[k]}]:Printed.yaml#{k}" for k in self.printed], "", "# Print the parts", "",
            "Print every part before you start.", "",
            *[f"- {x}" for x in self.print_settings()], "", *table, ""])

    def tools_page(self) -> str:
        """Every tool a step names or a screw implies, and where it comes from if it is bought for this build or
        printed."""
        def source(tool: dict) -> str:
            if tool["record"]:
                r = self.records[tool["record"]]
                s = r["primary"]
                seller, url = source_link(s, r)
                return f"[{self.labels[r['id']]}]: [{seller}]({url}) {cell(s['seller_pn'])}, {money(s['cost'])}"
            return f"[{self.labels[tool['printed']]}]" if tool["printed"] else ""

        tools = self.build["tools"]
        refs = [f"[{self.labels[t['record']]}]:Parts.yaml#{t['record']}" for t in tools.values() if t["record"]]
        refs += [f"[{self.labels[t['printed']]}]:Printed.yaml#{t['printed']}" for t in tools.values() if t["printed"]]
        rows = [f'| <a id="{tool_anchor(k)}"></a>{cell(tool["name"])} | {source(tool)} |' for k, tool in tools.items()]
        return "\n".join([*refs, "", "# Tools", "",
                          "Buy only the tools you do not have.", "",
                          "| Tool | Where to get it |", "|---|---|", *rows, ""])

    def checks_page(self) -> str:
        """The checks to do on the bought parts as they arrive, by when, then by part: what, how and what is
        accepted. What to do with a part outside it is on the part's sheet."""
        out = [*[f"[{self.labels[k]}]:Parts.yaml#{k}" for k, r in self.records.items()
                 if any(x["when"] in ON_ARRIVAL for x in r["checks"])], "",
               "# Checks", "", '<a id="arrival-checks"></a>Check each part as it arrives.', ""]
        for w in ON_ARRIVAL:
            out += [f"## {w[:1].upper() + w[1:]}", ""]
            for r in self.records.values():
                if checks := [x for x in r["checks"] if x["when"] == w]:
                    out += [f"**[{self.labels[r['id']]}]**", "", "| Check | How | Accepted |", "|---|---|---|",
                            *[f"| {cell(x['what'])} | {cell(x['how'])} | {cell(accepted(x))} |" for x in checks], ""]
        return "\n".join(out)

    def buy_page(self) -> str:
        t = self.f["totals"]
        out = [f"[{self.labels[k]}]:Parts.yaml#{k}" for k in self.records] + [
               "", "# Buy the parts", "", self.version_note(), "",
               "One order per seller; read each price again before you order.", "",
               f"- The machine, priced lines: **{money(t['machine'])}**",
               f"- Not in it: shipping, tax, the boards and the [workshop](workshop.md) list ({money(t['workshop'])}): "
               "buy only what you do not already have",
               f"- [Checks on arrival](checks.md#{anchor(ON_ARRIVAL[0])})", ""]
        return "\n".join(out + self.order_steps(orders(self.f)))

    def order_steps(self, shops: dict[str, list]) -> list[str]:
        out, n = [], 0
        subtotals = self.f["totals"]["shops"]
        for shop in self.f["shops"]:
            lines = shops.get(shop)
            if not lines:
                continue
            n += 1
            numbers = len(order_lines(lines))
            count = counted(len(lines), "line") + (f" ({numbers} part numbers)" if numbers != len(lines) else "")
            out += [f"## {n}. {shop}: {count}, {money(subtotals[shop])} priced", ""]
            if shop == DIGIKEY:
                dk = order_lines(lines)
                name = "digikey.csv"
                (self.out / "assets" / "buy").mkdir(parents=True, exist_ok=True)
                (self.out / "assets" / "buy" / name).write_text(digikey_csv(dk))
                links = "".join(f'<li><a href="{escape(u)}" target="_blank" rel="noopener">Part numbers {a} to {b}</a></li>'
                                for a, b, u in fastadd_links(dk))
                out += [fastadd_form(dk), "",
                        "If the button does not work, open these links in order:", "",
                        f'<ol class="mad-fastadd">{links}</ol>', "",
                        f"Or upload [{name}](assets/buy/{name}) to Digi-Key's cart.", ""]
            elif shop == MCMASTER:
                out += ["Paste these into McMaster-Carr's order pad:", "",
                        f'<div class="mad-paste"><pre>{escape(mcmaster_paste(lines))}</pre>'
                        '<button type="button">Copy</button></div>', ""]
            else:
                out += ["Order each from its seller's page:", ""]
            second = any(r["second_seller"] for r in lines)
            out += ["| Part | Seller | Part number | Order | Line |" + (" Or |" if second else ""),
                    "|---|---|---|---|---|" + ("---|" if second else "")]
            for r in lines:
                s = r["primary"]
                seller, url = source_link(s, r)
                row = (f"| [{self.labels[r['id']]}] | {f'[{seller}]({url})' if url else seller} | "
                       f"{cell(s['seller_pn'] or s['search'])} | {cell(s['order'])} | {money(s['cost'])} |")
                if second:
                    row += f" {self.seller_md(r['second_seller'], r)} |"
                out.append(row)
            out.append("")
        n += 1
        return out + self.boards_step(n) + self.prints_step(n + 1)

    def seller_md(self, s: dict | None, r: dict) -> str:
        """A seller as a link, with its part number where it has one."""
        if s is None:
            return ""
        label, url = source_link(s, r)
        if s["company"] != AMAZON and s["seller_pn"]:
            label = f"{label} {s['seller_pn']}"
        return f"[{label}]({url})" if url else label

    def board_files(self, r: dict, up: str = "") -> list[str]:
        """A project board's files: the pinned boards release's, else the boards releases."""
        files = [f"[{k}]({v})" for k, v in sorted(self.links.assets("boards").items()) if k.startswith(BOARD_FILES[r["id"]])]
        if files:
            return [f"**Its files** ({self.links.sections['boards']['tag']}): " + ", ".join(files)]
        return [f"**Its files:** the {BOARD_FILES[r['id']]} Gerber, BOM and placement files in the "
                f"[boards release]({self.links.releases('boards')})."]

    def workshop_page(self) -> str:
        """The filament, tools and supplies a builder may already own, with their own subtotal."""
        rows = [self.records[k] for k in self.f["workshop"]]
        t = self.f["totals"]
        out = [*[f"[{self.labels[r['id']]}]:Parts.yaml#{r['id']}" for r in rows], "",
               "# Workshop and things you may own", "",
               "Buy only what you do not already have.", "",
               "| Part | Qty | Seller | Part number | Order | Line |",
               "|---|---|---|---|---|---|"]
        for r in rows:
            s = r["primary"]
            seller, url = source_link(s, r)
            out.append(f"| [{self.labels[r['id']]}] | {cell(r['qty'] or r['qty_buy'])} | [{seller}]({url}) | "
                       f"{cell(s['seller_pn'])} | {cell(s['order'])} | {money(s['cost'])} |")
        return "\n".join(out + ["", f"Workshop subtotal, every line: **{money(t['workshop'])}**.", ""])

    def boards_step(self, n: int) -> list[str]:
        boards = [r for r in self.f["records"] if is_board(r)]
        projects = self.links.manifest.get("pcb_projects", {})
        out = [f'<a id="{BOARDS}"></a>', "", f"## {n}. The boards: {', '.join(self.labels[r['id']] for r in boards)}", "",
               "Upload each board's Gerber zip, BOM and placement file to a PCB house that assembles boards "
               "(PCBWay or JLCPCB), and order it assembled.", ""]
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
        out = [f"## {n}. The printed parts", "", "Print them, or have them printed: [Print](print.md).", ""]
        if mw:
            out += [f"- MakerWorld: [the project]({mw})"]
        out += [f"- Bambu Studio projects: {', '.join(projects)}" if projects else
                f"- Bambu Studio projects and print files: the [frame release]({self.links.releases('frame')})"]
        if zips:
            out += [f"- Every part as STL or STEP: {', '.join(zips)}"]
        return out + [""]

    def harness_page(self) -> str:
        """The cut list: each run's row without its route and tie stations, which the steps and their views give."""
        head, _, *runs = ([c.strip() for c in line.strip().strip("|").split(" | ")] for line in self.f["harness"].splitlines())
        keep = [head.index(name) for name in HARNESS_COLUMNS]
        table = ["| " + " | ".join(HARNESS_COLUMNS) + " |", "|" + "---|" * len(keep)] + [
            f'| <a id="{run_anchor(row[0])}"></a>' + " | ".join(row[k] for k in keep) + " |" for row in runs]
        notes = {s.partition("\n")[0]: s for s in re.split(r"^## ", self.f["harness_notes"], flags=re.M)[1:]}
        after = "\n".join(f"## {notes[title]}" for title in HARNESS_NOTES)
        return "\n".join(["# Harness cut list", "", "Every run, with its wire and its cut length.", "",
                          readme_md("\n".join(table), self.links), "", readme_md(after, self.links), ""])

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
        for label, text in (("Named exception", r["exception"]), ("Note", r["note"])):
            if text:
                out += [f"**{label}.** {text}", ""]
        if r["id"] in self.f["workshop"]:
            out += ["**In the workshop list:** for a builder who does not already have it; in no machine total "
                    "([the workshop](../workshop.html)).", ""]
        if used := self.step_links("records", r["id"], "../"):
            out += [("**Used at:** " if r["id"] in self.f["workshop"] else "**Fitted at:** ") + used, ""]
        out += self.in_the_model(record_key(r["id"]))
        if is_board(r):
            out += self.board_files(r, "../") + [""]
        out += ["**Where to buy**", "", "| | Seller | Part number | Unit | Order | Price seen | Stock seen | Read |",
                "|---|---|---|---|---|---|---|---|"]
        for role, s in (("Seller", r["primary"]), ("Second seller", r["second_seller"])):
            if s is None:
                continue
            label, url = source_link(s, r)
            out.append(f"| {role} | {f'[{label}]({url})' if url else label} | {cell(s['seller_pn'] if s['company'] != AMAZON else '')} | "
                       f"{cell(s['unit'])} | {cell(s['order'])} | {cell(s['price_seen'])} | {cell(s['stock_seen'])} | "
                       f"{cell(s['last_read'] if s['company'] != AMAZON else 'a search')} |")
        out.append("")
        if r["checks"]:
            out += ["**Checks**", ""] + [f"- {check_text(c)} ({c['when']})" for c in r["checks"]] + [""]
        if r["not_this"]:
            out += ["**Not this:** " + "; ".join(r["not_this"]) + ".", ""]
        return "\n".join(out)

    def printed_library(self) -> dict:
        lib = {}
        for k, p in self.printed.items():
            stl, step = self.links.printed_file(p, "stl"), self.links.printed_file(p, "step")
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
                    f"{c} × [{self.labels[k]}](../Parts/{k}.html)"
                    for k, c in sorted(p["fasteners"].items(), key=lambda kv: self.labels[kv[0]])) + ".", ""]
            if used := self.step_links("printed", k, "../"):
                text += [("**Used at:** " if p["step"] else "**Fitted at:** ") + used, ""]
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
            "PageBOMTitle": KIT_TITLE, "Fussy": False,
            "CustomCategories": {**{category(g): {"Reuse": False, "DisplayName": g} for g in self.f["groups"]},
                                 "printed": {"Reuse": False, "DisplayName": PRINTED}},
            "Exclude": ["README.md"],
            "Navigation": [
                {"Title": "Before you start", "Link": START_PAGE},
                {"Title": "Build", "Link": chapter_page(self.chapters[0]["key"]), "SubNavigation": [
                    {"Title": self.chapter_title(c), "Link": chapter_page(c["key"])} for c in self.chapters]},
                {"Title": "Parts and tools", "Link": "buy.md", "SubNavigation": [
                    {"Title": "Buy", "Link": "buy.md"},
                    {"Title": "Print", "Link": "print.md"},
                    {"Title": "Tools", "Link": "tools.md"},
                    {"Title": "Checks", "Link": "checks.md"},
                    {"Title": "Workshop", "Link": "workshop.md"},
                    {"Title": "Harness cut list", "Link": "harness.md"}]},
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
        (out / START_PAGE).write_text(self.start_page())
        (out / "print.md").write_text(self.print_page())
        (out / "tools.md").write_text(self.tools_page())
        (out / "checks.md").write_text(self.checks_page())
        for c in self.chapters:
            (out / chapter_page(c["key"])).write_text(self.chapter_md(c))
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
        (out / IMAGES).mkdir(parents=True)
        for path in sorted(self.links.images):
            shutil.copy(HERE.parent / path, out / IMAGES / Path(path).name)

    def page_info(self) -> dict:
        return {"preview": self.links.preview, "commit": self.f["commit"]["sha"]}


def sentence(text: str) -> str:
    text = text.strip()
    return text[:1].upper() + text[1:] + ("" if text.endswith((".", "!", "?")) else ".")


def seen_from(view: list[float]) -> str:
    """The side of the machine a camera at `view` (the unit direction from the work to it) looks from, in the
    build's words: front is the side the grips are on, left and right as you face it."""
    x, y, z = view
    sides = [word for v, word in ((y, "back" if y > 0 else "front"), (x, "right" if x > 0 else "left")) if abs(v) >= SIDE_MIN]
    height = "from above" if z >= SIDE_MIN else "from below" if z <= -SIDE_MIN else "level"
    return f"the {' '.join(sides)}, {height}" if sides else f"straight {height[5:]}"


def listed(items: list[str]) -> str:
    """Items as a sentence lists them: "67, 66 and 114"."""
    return " and ".join([", ".join(items[:-1]), items[-1]]) if len(items) > 1 else "".join(items)


def cell(text: str) -> str:
    return (text or "").replace("|", "/").replace("\n", " ")


def category(group: str) -> str:
    """A sourcing group's GitBuilding category."""
    return re.sub(r"\W+", "_", group.lower())


def cut_runs(step: dict) -> list[str]:
    """The runs a step's card gives the cut list's row of: those it cuts, then those it fits an end of."""
    return list(dict.fromkeys(step["make"] + [end.partition(":")[0].strip() for end in step["ends"]]))


def run_anchor(run: str) -> str:
    return f"run-{run.lower()}"


def tool_anchor(tool: str) -> str:
    return f"tool-{tool}"


def accepted(check: dict) -> str:
    """What a check accepts, in the builder's words: without the name of the model's parameter."""
    return check["accepted"].split(MODELLED)[0]


def check_line(check: dict) -> str:
    """A check as a step's card gives it: what, what is accepted, and how."""
    return f"{sentence(check['what'])} Accepted: {sentence(accepted(check))} How: {sentence(check['how'])}"


def check_text(check: dict) -> str:
    """A check in full, as its part's sheet gives it: with what to do with a part outside it."""
    return f"{check_line(check)} Outside it: {sentence(check['outside'])}"


def cut_list(table: str) -> dict[str, dict[str, str]]:
    """{run: {column: cell}} of the harness table."""
    rows = [[c.strip() for c in line.strip().strip("|").split(" | ")] for line in table.splitlines() if line.startswith("|")]
    return {row[0]: dict(zip(rows[0], row)) for row in rows[2:]}


def record_key(record: str) -> str:
    return f"r-{record}"


def printed_key(name: str) -> str:
    return f"p-{name}"


def view_div(page_key: str, view: dict) -> str:
    """A page's 3D view, one line of HTML: its controls (those its view has no use for hidden), the canvas's place
    and the panel that says what was clicked. The page holds their room from the start; the guide's script fills
    them from the page's entry in assets/model.json."""
    stages = view.get("stages", [])
    timed = "" if any(s["moves"] or s["fades"] for s in stages) else " hidden"
    ghost = "" if stages else " hidden"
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
            f'{arrow("earlier", "‹", "The step before")}'
            '<span class="mad-scope"></span>'
            f'{arrow("later", "›", "The next step")}</span>'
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
