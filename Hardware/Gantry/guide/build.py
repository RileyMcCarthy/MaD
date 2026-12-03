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
        anchor = f"#sub-{step.replace('.', '-')}" if "." in step else ""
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
        return "\n".join([
            f"# {TITLE}", "", self.version_note(), "", "\n".join(rows), "",
            readme_md(self.f["order"]["intro"], self.links), "",
            viewer_div("all", [{"label": "The whole machine", "upto": len(self.rank), "focus": []}]), "",
            "## The steps", "", steps, "",
            "## Buying", "",
            f"Everything to buy is in the [bill of materials]{{BOM}}; the [Buy](buy.md) page orders it, one step per "
            f"seller. The priced lines come to {money(t['reference'])} for the reference build and "
            f"{money(t['budget'])} with every budget option taken; shipping, tax, the boards and the optional "
            f"[workshop](workshop.md) (the filament, tools and supplies you may already own: {self.workshop_totals()}) "
            "are not in either.",
            "", "The harness: [cut list](harness.md).", "",
            readme_md(self.f["order"]["after"], self.links), ""])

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

    def views(self, step: dict) -> list[dict]:
        own = [step["id"]] + [x["id"] for x in step["subs"] if x["id"]]
        end = max(self.rank[s] for s in own) + 1
        out = [{"label": "This step", "upto": end, "focus": [self.rank[s] for s in own]}]
        for x in step["subs"]:
            if x["id"] and self.f["steps"][x["id"]]["nodes"]:
                out.append({"label": x["id"], "upto": self.rank[x["id"]] + 1, "focus": [self.rank[x["id"]]]})
        cables = [n for s in own for n in self.f["steps"][s]["nodes"] if self.nodes[n]["run"]]
        if cables:
            out.append({"label": "Its cables", "upto": end, "names": cables})
        return out

    def bench_views(self, bench: dict[str, list[str]]) -> list[dict]:
        everything = sorted({n for names in bench.values() for n in names})
        return [{"label": "The bench", "only": everything, "focus": everything}] + \
               [{"label": t, "only": list(n), "focus": list(n)} for t, n in bench.items()]

    def bay_views(self, step: dict, bays: dict[str, list[str]]) -> list[dict]:
        """One view per bay: the machine as the step leaves it, the bay's parts lit."""
        end = max(self.rank[s] for s in [step["id"]] + [x["id"] for x in step["subs"] if x["id"]]) + 1
        return [{"label": t, "upto": end, "names": list(n)} for t, n in bays.items()]

    def step_page(self, step: dict, bench: dict[str, list[str]]) -> str:
        own = [step["id"]] + [x["id"] for x in step["subs"] if x["id"]]
        refs, qty = self.refs(own)
        is_bench = step["id"] == "1"
        bays = self.f["bays"]["views"] if step["id"] == self.f["bays"]["step"] else {}
        views = self.bench_views(bench) if is_bench else self.views(step) + self.bay_views(step, bays)
        named = bench if is_bench else bays
        items = []
        for i, x in enumerate(step["subs"], 1):
            mark = f"{i}." if x["id"] else "-"
            if x["id"] and self.f["steps"][x["id"]]["nodes"]:
                show = x["id"]
            else:
                show = x["title"] if x["title"] in named else ""
            anchor = f'<a id="sub-{x["id"].replace(".", "-")}"></a>' if x["id"] else ""
            button = f'<span class="mad-show" data-view="{escape(show)}"></span> ' if show else ""
            lead = f"**{x['title']}{x['stop']}** " if x["title"] else ""
            items.append(f"{mark} {anchor}{button}{lead}{readme_md(x['text'], self.links)}")
        return "\n".join([
            *refs, "", f"# Step {step['id']}: {step['title']}", "", "{{BOM}}", "",
            viewer_div(step["id"], views), "",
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

    def budget_text(self, r: dict) -> str:
        """A budget option with no order of its own: what it is cut from, or that it buys nothing."""
        b = r["budget"]
        if b["cut_from"]:
            return f"cut from the [{self.labels[b['cut_from']]}] pack"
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

    def group_page(self, n: dict) -> str:
        """A 3D node that is several parts (a step's screws, nuts or T-nuts): each part, how many, its sheet, and the
        steps it goes in at (a screw put in on the bench reaches the machine with its part)."""
        rows = sorted(n["group"].items(), key=lambda kv: self.labels[kv[0]])

        def fitted(rid: str) -> str:
            at = sorted(n["fitted"][rid].items(), key=lambda kv: self.rank[kv[0]])
            return ", ".join(self.step_link(s, "../", md=True) + (f" ({qty_text(c)})" if len(at) > 1 else "") for s, c in at)
        return "\n".join([
            *[f"[{self.labels[k]}]:../Parts.yaml#{k}" for k, _ in rows], "",
            f"# {n['title']}, step {n['step']}", "",
            f"{n['what']} In the 3D view they are one part, shown from {self.step_link(n['step'], '../', md=True)} on.", "",
            "| Part | How many | Fitted at |", "|---|---|---|",
            *[f"| [{self.labels[k]}] | {qty_text(c)} | {fitted(k)} |" for k, c in rows], ""])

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
            lib[k] = {"Name": self.labels[k], "Description": "\n".join(text),
                      "Specs": {"Quantity": str(p["qty"]), "Colour": p["colour"], "Mass": f"{p['grams']} g"}}
        return lib

    def project_link(self, name: str) -> str:
        """A Bambu Studio project: the frame release's file, else its name (the frame release attaches it)."""
        url = self.links.assets("frame").get(name)
        return f"[{name}]({url})" if url else name

    def groups(self) -> list[dict]:
        return [n for n in self.f["nodes"] if n["group"]]

    def sheet(self, n: dict) -> str:
        """Where a click on a node in the 3D view goes: its printed part, its harness run, its group of parts, its
        bought part, else its step."""
        if n["print"]:
            return f"Printed/{n['print']}.html"
        if n["run"]:
            return f"harness.html#{run_anchor(n['run'])}"
        if n["group"]:
            return f"groups/{n['name']}.html"
        if n["records"]:
            return f"Parts/{n['records'][0]}.html"
        return html(page(n["step"]))

    def node_index(self) -> dict:
        """{node: [rank, title, sheet]}: what the 3D views show and where a click on a part goes."""
        return {n["name"]: [self.rank[n["step"]], n["title"], self.sheet(n)] for n in self.f["nodes"]}

    def buildconf(self) -> dict:
        return {
            "Title": TITLE, "Authors": ["the MaD project"], "LandingPage": "index.md",
            "PageBOMTitle": "### For this step", "Fussy": False,
            "CustomCategories": {**{category(g): {"Reuse": False, "DisplayName": g} for g in self.f["groups"]},
                                 "printed": {"Reuse": False, "DisplayName": "Printed parts"}},
            "Exclude": ["README.md"],
            "Navigation": [
                {"Title": "Before you start", "Link": "start.md"},
                {"Title": "Steps", "Link": "step1.md", "SubNavigation": [
                    {"Title": f"{s['id']}. {s['title']}", "Link": page(s["id"])} for s in self.steps]},
                {"Title": "Buy", "Link": "buy.md"},
                {"Title": "Workshop", "Link": "workshop.md"},
                {"Title": "Bill of materials", "Link": "index_BOM.md"},
                {"Title": "Harness cut list", "Link": "harness.md"},
                {"Title": "Reference", "Link": f"readme/{self.reference[0]}.md", "SubNavigation": [
                    {"Title": self.readme[a]["title"], "Link": f"readme/{a}.md"} for a in self.reference]}]}

    def write(self, out: Path, glb: Path, three: Path, bench: dict[str, list[str]]) -> None:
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
            (out / page(s["id"])).write_text(self.step_page(s, bench))
        (out / "buy.md").write_text(self.buy_page())
        (out / "workshop.md").write_text(self.workshop_page())
        (out / "harness.md").write_text(self.harness_page())
        (out / "readme").mkdir()
        for a in self.reference:
            (out / "readme" / f"{a}.md").write_text(self.reference_page(a))
        (out / "groups").mkdir()
        for n in self.groups():
            (out / "groups" / f"{n['name']}.md").write_text(self.group_page(n))
        shutil.copy(glb, out / "assets" / "guide.glb")
        (out / "assets" / "nodes.json").write_text(json.dumps(self.node_index()))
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


def viewer_div(key: str, views: list[dict]) -> str:
    return f'<div class="mad-step-view" data-key="{escape(key)}" data-views="{escape(json.dumps(views))}"></div>'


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
    Guide(facts, manifest).write(project, glb, three or three_dir(), facts["bench"])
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
