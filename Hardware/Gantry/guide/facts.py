"""Everything the build guide takes from the model, in one file, and the guide's 3D model.

    .venv/bin/python -m guide.facts OUT_DIR [--glb viewer/machine.glb]
    .venv/bin/python -m guide.facts --words OUT_DIR

The first writes OUT_DIR/facts.json and OUT_DIR/guide.glb. The frame release attaches both, so a guide is built
from exactly the frame it documents, without the CAD model. The second rewrites only the words of a facts.json
that is already there (reword): the steps' sentences, warnings and done lines, the chapters' titles and intros,
the tools and the README's sections. It refuses where a step fits, places or lays something else than the file
holds: that takes the first.

facts.json holds the build (buildorder's chapters and steps: each step with its words, the records, printed parts
and model nodes it fits, its ruler marks, its checks, and the side its 3D view looks from); every sourcing record with the model's count and its
one seller's order; the buy list's order list per shop, the machine's total and each shop's subtotal, and the
optional workshop apart (viewer_export); every printed part with its batch and its plates (tools/release.py's
plan); the README's sections; and per node: the step that fits it, the step that puts its body on the machine,
that body, and the way it goes on (guide/fit.py, which also gives each step its view's side and its bench layout).

guide.glb is the machine as the guide's 3D views take it apart: one node per part and per cable (the viewer's
meshes, read from its GLB), the belt, and the screws, T-nuts and nuts as the nodes that move as one (a part's
screws along one axis that go in at one step, its T-nuts likewise, each screw's nuts on their own), each with its
part kind's material (render.STYLE).
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import struct
import subprocess
import sys
from collections import Counter, defaultdict
from dataclasses import asdict, dataclass, replace
from pathlib import Path

import assembly as A
import buildorder as B
import hardware as HW
import harness
import params as P
import render
import sourcing as S
import vitamins as V
import viewer_export as VE
from parts import endstops
from parts import frame
from parts import grip
from parts import plinth as PL
from tools import release

from guide import fit
from guide import resolve as R

GANTRY = Path(__file__).resolve().parent.parent
README = GANTRY / "README.md"
FACTS = "facts.json"
HW_PREFIX = "hw_"              # the fastener nodes
BELT = B.BELT
INDEX_16 = 1 << 16             # a mesh of fewer vertices than this is indexed with 16-bit numbers
BOARD_TRIANGLES = 60_000       # the Edge board's display mesh is thinned to about this many: it is 40 % of the model's otherwise
THINNED = ("edge_board",)
GRIP_PRINTS = {"lower_jaw": "grip_jaw", "upper_jaw": "grip_jaw", "lower_knob": "grip_knob", "upper_knob": "grip_knob"}
ONE_EACH = ("nuts", "black_nuts")                  # the kinds of fastener node that hold one screw's nuts each
METRES = 3                     # a run's wire is counted in metres to this many decimals: to the millimetre
# What a step holds beside its words: reword() rewrites a facts.json only where none of these has changed.
STRUCTURE = ("fits", "on", "hw", "make", "lay", "ends", "ties", "uses", "shows", "checks")


def print_of(node: str, printed: set[str]) -> str | None:
    """The printed part a model node is a copy of, or None for a bought part."""
    if node in printed:
        return node
    if node in PL.FEET:
        return PL.FOOT
    if node.startswith("end_closure_"):
        return "end_closure_front" if node == f"end_closure_{PL.CLOSURE_FRONT}" else "end_closure"
    return GRIP_PRINTS.get(node)


def _commit() -> dict:
    """The commit the facts come from, and whether the model's folder differs from it; outside a git checkout, the
    commit CI names (GITHUB_SHA), else none."""
    def git(*args: str) -> str:
        return subprocess.run(["git", *args], cwd=GANTRY, capture_output=True, text=True, check=True).stdout.strip()
    try:
        return {"sha": git("rev-parse", "HEAD"), "dirty": bool(git("status", "--porcelain", "--", "."))}
    except (OSError, subprocess.CalledProcessError):
        return {"sha": os.environ.get("GITHUB_SHA", ""), "dirty": False}


def _check(c: S.Check) -> dict:
    return asdict(c) | {"accepted": VE.accepted_text(c)}


def _source(r: S.Record, s: S.Source | None, qty_buy: str, counts: Counter) -> dict | None:
    """A seller's line for a record: the source, and its order in the seller's units, its cost and its shop."""
    if s is None:
        return None
    return asdict(s) | {"units": VE.order_units(r, s, qty_buy, counts), "cost": VE.line_cost(r, s, qty_buy, counts),
                        "order": VE.order_text(r, s, qty_buy, counts), "shop": VE.shop_of(s)}


def _record(r: S.Record, counts: Counter) -> dict:
    """A sourcing record: its definition, its one seller (a named exception's second seller too) and its checks."""
    return {"id": r.id, "group": r.group, "name": r.name, "defined_by": r.defined_by, "maker": r.maker,
            "maker_pn": r.maker_pn, "drawing": r.drawing, "drawing_read": r.drawing_read,
            "equivalents": [asdict(e) for e in r.equivalents], "qty_buy": r.qty_buy, "exception": r.exception,
            "not_this": list(r.not_this), "note": r.note,
            "checks": [_check(c) for c in r.checks], "count": counts.get(r.id, 0), "qty": VE.quantity_text(r.id, counts),
            "primary": _source(r, r.primary, r.qty_buy, counts),
            "second_seller": _source(r, r.second_seller, r.qty_buy, counts)}


def _undrawn_count(r: S.Record) -> int:
    """What the guide counts of a record the model does not: the number its order starts with, else one."""
    m = re.match(r"(\d+)\b", r.qty_buy)
    return int(m.group(1)) if m else 1


def _plate_of(plan: list[dict]) -> dict[str, dict]:
    """{part: {"number", "name"}}: the first plate of a release.plates plan that holds the part."""
    out = {}
    for k, plate in enumerate(plan, start=1):
        for o in plate["objects"]:
            out.setdefault(Path(o["path"]).stem, {"number": k, "name": plate["plate_name"]})
    return out


def _printed(printed: dict[str, dict], nodes: list[str], fasteners: dict[str, Counter]) -> list[dict]:
    """Every printed part (release.printed): what it is, how many, its colour, the screws and nuts it takes, its plate
    in the kit, and the latest batch that released its file with its plate there. "step" is a printed tool's: the
    first step that uses it (_tools)."""
    released = {}
    for stem, title, folder, items in release.batches():
        plates = _plate_of(release.batch_plates(title, folder, items, printed))
        for name, _ in items:
            released[name] = {"batch": stem, "title": title, "folder": folder.name, "file": f"{stem}.3mf",
                              "plate": plates[name]}
    kit = _plate_of(release.kit_plates(printed, Path()))
    copies = defaultdict(list)
    for n in nodes:
        if (p := print_of(n, set(printed))) is not None:
            copies[p].append(n)
    return [{"name": name, "title": VE.INFO.get(name, (name.replace("_", " ").capitalize(), ""))[0],
             "what": VE.INFO.get(name, ("", ""))[1], "colour": d["colour"], "qty": d["qty"],
             "grams": round(VE.print_grams(name, d["part"])), "size": [round(v) for v in d["size"]],
             "nodes": copies.get(name, []), "step": None, "release": released.get(name),
             "kit_plate": kit[name], "fasteners": dict(fasteners.get(name, {}))} for name, d in printed.items()]


def _run_records(r: harness.Run) -> list[str]:
    """The records a harness run is made of: the wire it is cut from (none for a cable that comes on its device),
    then what its ends take (as harness.terminations counts them over every run)."""
    wire = [VE.WIRE_RECORDS[harness.BUY[r.wire]]] if r.wire in harness.BUY else []
    housings = [harness.HOUSING[c.ref] for c in r.crimps]
    fitted = [rid for f in r.fits for rid in _fitting_records(r, f)]
    contacts = [harness.contact(c.ref, r.wire) for c in r.crimps]
    return list(dict.fromkeys(wire + housings + contacts + fitted))


def anchor(heading: str) -> str:
    """A heading's anchor, as GitHub and GitBuilding both make it."""
    return re.sub(r"[^\w\- ]", "", heading.strip().lower()).replace(" ", "-")


@dataclass(frozen=True)
class Section:
    anchor: str
    title: str
    text: str                # its words to the next "## " heading, its own "### " sections included
    subs: tuple[str, ...]    # the anchors of its "### " sections


def sections(readme: str | None = None) -> dict[str, Section]:
    """Every "## " section of the README, by anchor."""
    text = readme if readme is not None else README.read_text()
    out = {}
    for chunk in text.split("\n## ")[1:]:
        title, _, body = chunk.partition("\n")
        subs = tuple(anchor(m) for m in re.findall(r"^### (.+)$", body, re.M))
        out[anchor(title)] = Section(anchor(title), title.strip(), body.strip(), subs)
    return out


def _section(title: str, upto: str) -> str:
    """A README section's words, from its heading to the next heading named `upto`."""
    text = README.read_text()
    return text.split(f"\n## {title}\n", 1)[1].split(f"\n{upto}\n", 1)[0].strip()


def _readme() -> dict:
    """What the facts carry of the README: its "Printed parts" down to the batches, and every section."""
    return {"print": _section("Printed parts", "### Batches"), "readme": {k: asdict(v) for k, v in sections().items()}}


def _mm(v: float) -> str:
    """A length as a step's words give it: to a tenth of a millimetre."""
    return f"{round(v, 1):g}"


def fields(L) -> dict[str, str]:
    """The numbers the steps' words take from the model (buildorder.FIELDS), as the words print them: the six
    cover-strip pieces and where two of them start (parts.frame.slot_cover_runs), the rail's top end (params),
    the jaw tips' gap with the gauge in (parts.grip),
    and each limit switch's roller (the layout's)."""
    runs = frame.slot_cover_runs(L)
    (below, above), (back,), (lower, upper), (right,) = (runs[face] for face in ("front", "back", "nx", "px"))

    def cut(piece: tuple[float, float]) -> str:
        return f"{piece[1] - piece[0]:.0f}"

    return {
        "strip_cuts": f"front {cut(below)} and {cut(above)} mm (below and above the rail), back {cut(back)}, "
                      f"left {cut(lower)} and {cut(upper)}, right {cut(right)}",
        "strip_back_start": f"{back[0]:.0f}",
        "strip_left_start": f"{lower[0]:.0f}",
        "rail_top_below": _mm(L.column_h - P.RAIL_TOP_Z),
        "gauge_gap": _mm(grip.GAUGE_GAP),
        **{f"roller_{which}": _mm(L.switch_z(which)) for which in endstops.ORDER},
    }


def _filled(text: str, values: dict[str, str]) -> str:
    """A step's words with each {field} filled."""
    return B.model.FIELD.sub(lambda m: values[m.group(1)], text)


def _words(step: B.Step, values: dict[str, str]) -> dict:
    """What a builder reads of a step, its fields filled."""
    return {"do": _filled(step.do, values), "warn": [_filled(w, values) for w in step.warn],
            "done": _filled(step.done, values), "see": step.see}


def _checks(step: B.Step) -> list[dict]:
    """The sourcing checks a step carries, as its card prints them."""
    out = []
    for ref in step.checks:
        record, c = R.check(ref)
        out.append({"record": record.id, "what": c.what, "how": c.how,
                    "accepted": VE.accepted_text(replace(c, param="")), "outside": c.outside})
    return out


def _structure(step: B.Step) -> dict:
    """What a step holds beside its words (STRUCTURE), as the facts hold it."""
    return {"fits": list(step.fits), "on": list(step.on),
            "hw": [asdict(pick) | {"owners": list(pick.owners)} for pick in step.hw],
            "make": list(step.make), "lay": list(step.lay), "ends": list(step.ends), "ties": list(step.ties),
            "uses": list(step.uses), "shows": list(step.shows),
            "checks": _checks(step)}


def _chapters() -> list[dict]:
    return [{"key": c.key, "title": c.title, "intro": c.intro, "steps": [s.key for s in c.steps]} for c in B.BUILD]


def _tools(build: dict, printed: list[dict]) -> None:
    """Give each step its tools (the hex keys its screws take, then those it names), the build its table of tools,
    each with the steps that use it, and the build what is in hand before the first step ("before"): the records
    buildorder.BEFORE names, and every tool that is a sourcing record or a printed part. A printed tool's row
    names the first step that uses it."""
    used: dict[str, list[str]] = defaultdict(list)
    for step in B.steps():
        held = build["steps"][step.key]
        held["tools"] = list(dict.fromkeys([*held["keys"], *step.tools]))
        for tool_id in held["tools"]:
            used[tool_id].append(step.key)
    build["tools"] = {tool_id: {"name": tool.name, "record": tool.record, "printed": tool.printed, "steps": used[tool_id]}
                      for tool_id, tool in B.TOOLS.items() if used[tool_id]}
    rows = {p["name"]: p for p in printed}
    for row in rows.values():
        row["step"] = None
    before = {"records": {rid: _undrawn_count(S.record(rid)) for rid in B.BEFORE}, "printed": {}}
    for tool in build["tools"].values():
        if tool["record"]:
            before["records"][tool["record"]] = _undrawn_count(S.record(tool["record"]))
        if tool["printed"]:
            before["printed"][tool["printed"]] = rows[tool["printed"]]["qty"]
            rows[tool["printed"]]["step"] = tool["steps"][0]
    build["before"] = before


@dataclass
class Hardware:
    """A fastener node of the 3D model: the screws (or T-nuts) of one part along one axis that go in at one step,
    or one screw's nuts."""
    kind: str                          # screws, tnuts, nuts or black_nuts (assembly.drawn_hardware)
    owner: str                         # the part they are fitted with (resolve.fitted_with)
    fasteners: list[HW.Fastener]       # where the machine has them (a carriage part's at the top soft limit)


def _hardware_title(kind: str) -> str:
    return VE.INFO.get(f"{HW_PREFIX}{kind}", (kind.replace("_", " ").capitalize(), ""))[0]


def _seat(s: R.Solid, kind: str, step: B.Step) -> str:
    """The part a fastener is put into or onto at its step: a nut's is the part its trap is in, a T-nut's its
    extrusion, a screw's the part it is fitted with or, where that one is not there yet, the part that lists it.
    On a bench step "there" is on that bench, on a machine step on the machine."""
    mine = B.rank(step.key)
    if step.bench:
        there = fit.joined(B.rides_on(), [*step.on, *step.fits], lambda rider: B.rank(B.fitted_at(rider).key) <= mine)
    else:
        there = {name for name in B.machine_order() if B.rank(B.mounted_at(name).key) <= mine}
    first = s.into if kind == "tnuts" else s.host if kind in ONE_EACH else None
    for part in (first, s.owner, s.lister, s.host):
        if part in there:
            return part
    raise ValueError(f"{B.number(step.key)} {step.key}: no part its {kind} of {s.owner} go into is there at that step")


def _fitting_records(r: harness.Run, f: harness.Fit) -> list[str]:
    """The records one fitted core end of a run takes: a ferrule in every size its stock's copper may come in,
    else the fitting's own."""
    return [harness.FERRULE[mm2] for mm2 in harness.STOCK[r.wire].copper] if f.kind == "ferrule" else [f.kind]


def _runs(L) -> dict[str, dict]:
    """{run: what a card says of it beside its row of the cut list}: its cores' colours in the order the row's To
    column names their terminals, and, where it is cut as several pieces, each piece's length in mm in that order:
    as long as the driver's terminal row that makes it longest needs, as the run's cut length is."""
    out = {}
    for r in harness.RUNS:
        rows = harness.ROWS if r.rows else (harness.DRAWN_ROW,)
        pieces = [math.ceil(max(way)) for way in zip(*(harness._pieces(L, r.id, row=row) for row in rows), strict=True)]
        out[r.id] = {"colours": list(r.colours), "pieces": pieces if len(pieces) > 1 else []}
    return out


def _cables(L) -> tuple[dict[str, str], dict[str, Counter]]:
    """({run: the step it is first laid at}, {step: the records its cables take}). A run's wire is counted where
    it is made, in metres. What its core ends take is counted at the step that names the end (Step.ends): a
    fitting there; a contact for each way the run fills in a housing there; the housing itself at the first step
    that crimps into it. A zip tie is counted at the step that closes it (Step.ties)."""
    rank = {s.key: k for k, s in enumerate(B.steps())}
    made: dict[str, list[str]] = defaultdict(list)
    laid: dict[str, list[str]] = defaultdict(list)
    for step in B.steps():
        for run in step.make:
            made[run].append(step.key)
        for run in step.lay:
            laid[run].append(step.key)
    wrong = [f"{r.id} is laid by no step" for r in harness.RUNS if not laid[r.id]]
    wrong += [f"{r.id} is cut from stock and made by {len(made[r.id])} steps, not one" for r in harness.RUNS
              if r.wire in harness.BUY and len(made[r.id]) != 1]
    wrong += [f"{r.id} comes ready-made and is made by a step" for r in harness.RUNS
              if r.wire not in harness.BUY and made[r.id]]
    wrong += [f"{r.id} is laid at {laid[r.id][0]}, before it is made at {made[r.id][0]}" for r in harness.RUNS
              if laid[r.id] and made[r.id] and rank[laid[r.id][0]] < rank[made[r.id][0]]]

    # Each end of each run -> the steps that name it: a crimp by its connector, a fitting by its kind.
    ended: dict[tuple[str, str], list[str]] = {(r.id, what): [] for r in harness.RUNS
                                               for what in [*(c.ref for c in r.crimps), *(f.kind for f in r.fits)]}
    for step in B.steps():
        for end in step.ends:
            run, _, what = (part.strip() for part in end.partition(":"))
            named = [key for key in ended if key[0] == run and what in ("", key[1])]
            if not named:
                wrong.append(f"{step.key} ends {end!r}, which is no end of a run")
            elif run not in (*step.make, *step.lay):
                wrong.append(f"{step.key} ends {end!r} and neither makes nor lays {run}")
            for key in named:
                ended[key].append(step.key)
    wrong += [f"{run}'s {what} is fitted by {len(at)} steps, not one" for (run, what), at in ended.items() if len(at) != 1]

    held = harness.stations(L)
    tied = {t for r in harness.RUNS for row in harness.ROWS for t in r.tied(row) if held[t].kind in VE.ZIP_TIED}
    closed: dict[str, list[str]] = {station: [] for station in tied}
    for step in B.steps():
        for station in step.ties:
            if station not in tied:
                wrong.append(f"{step.key} closes a tie at {station}, where no run is held by one")
            else:
                closed[station].append(step.key)
    wrong += [f"the tie at {station} is closed by {len(at)} steps, not one" for station, at in closed.items() if len(at) != 1]
    if wrong:
        raise ValueError("the steps do not make, lay, end and tie every harness run:\n" + "\n".join(f"  {w}" for w in wrong))

    per_step: dict[str, Counter] = defaultdict(Counter)
    crimped: dict[str, list[str]] = defaultdict(list)                    # connector -> the steps that crimp into it
    filled: set[tuple[str, str]] = set()
    for r in harness.RUNS:
        if r.wire in harness.BUY:
            metres = harness.cut_length(L, r.id) * harness.STOCK[r.wire].n / 1000.0
            per_step[made[r.id][0]][VE.WIRE_RECORDS[harness.BUY[r.wire]]] += metres
        for f in r.fits:
            for rid in _fitting_records(r, f):
                per_step[ended[r.id, f.kind][0]][rid] += f.n
        for c in r.crimps:
            at = ended[r.id, c.ref][0]
            crimped[c.ref].append(at)
            for way in c.ways:
                if (c.ref, way) not in filled:
                    filled.add((c.ref, way))
                    per_step[at][harness.contact(c.ref, r.wire)] += 1
    for ref, steps in crimped.items():
        per_step[min(steps, key=rank.get)][harness.HOUSING[ref]] += 1
    for station, (at,) in closed.items():
        per_step[at]["tie_100"] += 1
    return {r.id: laid[r.id][0] for r in harness.RUNS}, per_step


def collect(L=None) -> tuple[dict, dict[str, Hardware]]:
    """(facts without the ways in, {fastener node name: its screws}): fit.add works the ways in from the meshes."""
    L = L or A.layout()
    counts = VE.bought_counts(L)
    static, at_zero = A.static_parts(L), A._moving_at_zero()
    st = static | at_zero
    rank = {s.key: k for k, s in enumerate(B.steps())}
    part_names = [*B.machine_order(), BELT]
    if unplaced := sorted((set(st) | {BELT}) ^ set(part_names)):
        raise ValueError(f"the steps and the model do not name the same parts: {', '.join(unplaced)}")

    per_step: dict[str, Counter] = defaultdict(Counter)
    in_node: dict[str, Counter] = {}                 # the records each drawn bought part counts
    for name, recs in VE.VITAMIN_RECORDS.items():
        solid = st[name] if name in st else V.belt(L.soft_lo)
        in_node[name] = Counter()
        for rid, how in recs:
            in_node[name][rid] += {"one": 1, "solids": len(solid.solids()), "with": 0}[how]
        per_step[B.fitted_at(name).key].update(in_node[name])
    printed = release.printed(L)
    printed_names = set(printed)
    on_print: dict[str, Counter] = defaultdict(Counter)

    placed = R.placed(L)
    hardware: dict[str, Hardware] = {}
    hw_facts: dict[str, dict] = {}
    grouped: dict[tuple, str] = {}                   # the screws or T-nuts that move as one -> their node
    numbered: Counter = Counter()

    def node_for(kind: str, s: R.Solid, f: HW.Fastener, step: B.Step) -> dict:
        """The node one screw's solids of a kind are drawn in: its own for its nuts; for its screw or its T-nut,
        the one of every screw alike in owner, way in, step and the part it goes into."""
        seat = _seat(s, kind, step)
        key = (s.owner, kind, f.dir, step.key, seat)
        if kind not in ONE_EACH and key in grouped:
            hardware[grouped[key]].fasteners.append(f)
            return hw_facts[grouped[key]]
        numbered[s.owner, kind] += 1
        name = f"{HW_PREFIX}{s.owner}_{kind}_{numbered[s.owner, kind]}"
        hardware[name] = Hardware(kind, s.owner, [f])
        hw_facts[name] = {"name": name, "step": step.key, "mount": B.mounted_at(seat).key if step.bench else step.key,
                          "kind": render.KIND[f"{HW_PREFIX}{kind}"], "title": _hardware_title(kind),
                          "what": f"Fastens: {VE.INFO.get(s.owner, (s.owner,))[0]}.", "print": None, "run": None,
                          "group": Counter(), "fitted": defaultdict(Counter), "hw": kind, "owner": s.owner,
                          "seat": seat, "body": B.root(seat), "host": s.host if kind in ONE_EACH else None}
        grouped[key] = name
        return hw_facts[name]

    by_screw: dict[int, list[R.Solid]] = defaultdict(list)
    for s in R.fasteners(L):
        by_screw[s.screw].append(s)
    for solids in by_screw.values():
        lister, f = solids[0].lister, solids[0].fastener
        where = HW.moved(f, dz=L.soft_hi) if lister in at_zero else f
        drawn = A.drawn_hardware([where])
        shown: dict[str, list[R.Solid]] = defaultdict(list)       # a nut drawn with nothing of its own: with its screw
        for s in solids:
            shown[s.kind if s.kind in drawn else "screws"].append(s)
        if set(shown) != set(drawn):
            raise ValueError(f"a screw of {lister} is drawn as {sorted(drawn)} and bought as {sorted(shown)}")
        for kind, group in shown.items():
            node = node_for(kind, group[0], where, min((placed[s] for s in group), key=lambda step: rank[step.key]))
            for s in group:
                per_step[placed[s].key][s.record] += 1
                node["group"][s.record] += 1
                node["fitted"][s.record][placed[s].key] += 1
                if (p := print_of(lister, printed_names)) is not None:
                    on_print[p][s.record] += 1

    first_lay, cabled = _cables(L)
    for step, records in cabled.items():
        per_step[step].update(records)
    tool_records = [tool.record for tool in B.TOOLS.values() if tool.record]
    used = list(dict.fromkeys(rid for step in B.steps() for rid in step.uses))
    told = Counter([*used, *tool_records, *B.BEFORE])
    if lost := [rid for rid in VE.NOT_DRAWN if told[rid] != 1]:
        raise ValueError(f"each record the model does not draw is used by a step, is a tool or is in BEFORE, one of "
                         f"the three: not {', '.join(lost)}")
    for rid in used:
        if any(rid in records for records in per_step.values()):
            continue                                  # the model counts it where it is fitted: a step that uses one names it
        first = next(step for step in B.steps() if rid in step.uses)
        per_step[first.key][rid] += _undrawn_count(S.record(rid)) if rid in VE.NOT_DRAWN else counts[rid]

    runs = VE.cable_info(L)
    nodes = []
    for name in part_names:
        title, what = VE.INFO.get(name, (name.replace("_", " ").capitalize(), ""))
        recs = [rid for rid, how in VE.VITAMIN_RECORDS.get(name, ()) if how != "with"] or \
               [rid for rid, how in VE.VITAMIN_RECORDS.get(name, ())]
        group = {rid: n for rid, n in in_node.get(name, Counter()).items() if n}
        step = B.fitted_at(name).key
        nodes.append({"name": name, "step": step, "mount": B.mounted_at(name).key, "kind": render.kind(name),
                      "title": title, "what": what, "print": print_of(name, printed_names), "records": recs, "run": None,
                      "group": group, "fitted": {rid: {step: n} for rid, n in group.items()}, "body": B.root(name),
                      "moving": name in at_zero})
    for r in harness.RUNS:
        title, what = runs[r.part]
        nodes.append({"name": r.part, "step": first_lay[r.id], "mount": first_lay[r.id], "kind": render.kind(r.part),
                      "title": title, "what": what, "print": None, "records": _run_records(r), "run": r.id, "group": {},
                      "fitted": {}, "body": r.part, "moving": False})
    for n in hw_facts.values():
        nodes.append(n | {"records": sorted(n["group"]), "group": dict(n["group"]),
                          "fitted": {rid: dict(at) for rid, at in n["fitted"].items()}})

    printed_rows = _printed(printed, [n["name"] for n in nodes], on_print)
    step_of = {n["name"]: n["step"] for n in nodes}
    per_step_printed: dict[str, Counter] = defaultdict(Counter)
    for p in printed_rows:
        for name in p["nodes"]:
            per_step_printed[step_of[name]][p["name"]] += 1

    values = fields(L)
    if set(values) != set(B.FIELDS):
        raise ValueError(f"the model fills {sorted(values)}, the steps' fields are {sorted(B.FIELDS)}")
    steps = {}
    for chapter in B.BUILD:
        for step in chapter.steps:
            mine = [n["name"] for n in nodes if n["step"] == step.key]
            on_bench = fit.joined(B.rides_on(), step.on, lambda rider: rank[B.fitted_at(rider).key] < rank[step.key])
            cables = [harness.RUN[run].part for run in (*step.lay, *step.make)]
            topped_up = [n["name"] for n in hw_facts.values() if any(step.key in at for at in n["fitted"].values())]
            steps[step.key] = {
                "number": B.number(step.key), "chapter": chapter.key, **_words(step, values), **_structure(step),
                "marks": list(R.marks(step, L)), "keys": list(R.hex_keys(step, placed)),
                "records": {rid: round(n, METRES) for rid, n in per_step[step.key].items() if n},
                "printed": dict(per_step_printed[step.key]), "nodes": mine,
                "bench": [name for name in part_names if name in on_bench]
                         + [n["name"] for n in hw_facts.values()
                            if B.step(n["step"]).bench and rank[n["step"]] < rank[step.key] and n["seat"] in on_bench],
                "lit": list(dict.fromkeys(name for name in (*step.shows, *cables, *topped_up) if name not in mine)),
            }
    build = {"chapters": _chapters(), "steps": steps, "fields": values, "rides_on": dict(B.rides_on())}
    _tools(build, printed_rows)

    machine, unpriced = VE.build_costs(counts)
    workshop = [r.id for r in VE.workshop()]
    facts = {
        "commit": _commit(),
        "build": build,
        **_readme(),
        "records": [_record(r, counts) for r in S.RECORDS],
        "groups": list(S.GROUPS),
        "shops": [*S.PRIMARY, *S.OTHER_SHOPS, VE.ELSEWHERE],
        "exceptions": list(S.EXCEPTIONS),
        "orders": {shop: [r.id for r in rows] for shop, rows in VE.shop_lists().items()},
        "workshop": workshop,
        "printed": printed_rows,
        "nodes": nodes,
        "totals": {"machine": machine, "workshop": VE.workshop_cost(counts), "unpriced": unpriced,
                   "shops": VE.shop_totals(counts)},
        "harness": harness.table(L),
        "harness_notes": "## " + harness.document(L).partition("\n## ")[2],     # its sections under the table
        "runs": _runs(L),
        "colours": {k: v["color"] for k, v in render.STYLE.items()},
    }
    return facts, hardware


def reword(facts: dict) -> None:
    """Rewrite the words of `facts` from the steps and the README as they are now: each step's sentence, warnings,
    done line, reason and tools, the chapters' titles and intros, the README's sections. The model is not read:
    the fields keep the values the facts hold. Raises where anything else of the build has changed."""
    build = facts["build"]
    if [(c["key"], c["steps"]) for c in build["chapters"]] != [(c["key"], c["steps"]) for c in _chapters()]:
        raise ValueError("the chapters or the order of their steps have changed: run guide.facts in full")
    wrong = [] if set(build["fields"]) == set(B.FIELDS) else ["the fields"]
    for step in B.steps():
        held, now = build["steps"][step.key], _structure(step)
        wrong += [f"{step.key}: {name}" for name in STRUCTURE if held[name] != now[name]]
        if bool(held["marks"]) != step.marks:
            wrong.append(f"{step.key}: marks")
    if wrong:
        raise ValueError("more than words has changed: run guide.facts in full\n" + "\n".join(f"  {w}" for w in wrong))
    build["chapters"] = _chapters()
    for step in B.steps():
        build["steps"][step.key].update(_words(step, build["fields"]))
    _tools(build, facts["printed"])
    facts.update(_readme())


def _trimesh(solid, **how):
    import numpy as np
    import trimesh
    m = render.mesh(solid, **how)
    return trimesh.Trimesh(vertices=np.asarray(m.points), faces=m.faces.reshape(-1, 4)[:, 1:], process=False)


def meshes(facts: dict, hardware: dict[str, Hardware], L=None, glb: Path | None = None, boxed: tuple[str, ...] = ()) -> dict:
    """{node name: its mesh, in the machine's frame}: the parts' and cables' from the viewer's GLB, or tessellated
    as viewer_export does when a test asks for them without one (a part named in `boxed` as the boxes round its
    solids: enough to try the ways on, where the Edge board's mesh alone takes minutes); the belt's and the fasteners' from their
    solids."""
    import trimesh
    L = L or A.layout()
    names = [n["name"] for n in facts["nodes"] if n["name"] not in hardware and n["name"] != BELT]
    if glb is not None:
        scene = trimesh.load(glb, force="scene")
        out = {}
        for name in names:
            transform, geom = scene.graph[name]
            out[name] = scene.geometry[geom].copy().apply_transform(transform)
    else:
        asm = A.full(L.soft_hi, hardware=False)
        cables = {n["name"] for n in facts["nodes"] if n["run"]}
        out = {}
        for name in names:
            if name in boxed:
                boxes = [s.bounding_box() for s in asm[name].solids()]
                out[name] = trimesh.util.concatenate([trimesh.creation.box(bounds=[tuple(b.min), tuple(b.max)]) for b in boxes])
            else:
                out[name] = _trimesh(asm[name], **(VE.CABLE_MESH if name in cables else VE.PART_MESH))
    out[BELT] = _trimesh(V.belt(L.soft_hi), **VE.PART_MESH)
    for name, h in hardware.items():
        out[name] = _trimesh(A.drawn_hardware(h.fasteners)[h.kind], **VE.PART_MESH)
    return out


def _thinned(mesh, triangles: int):
    """A display mesh cut down to about `triangles` (VTK's quadric decimation)."""
    import numpy as np
    import pyvista as pv
    import trimesh
    faces = np.hstack([np.full((len(mesh.faces), 1), 3), mesh.faces]).astype(np.int64).ravel()
    out = pv.PolyData(np.asarray(mesh.vertices, float), faces).decimate(1 - triangles / len(mesh.faces))
    return trimesh.Trimesh(vertices=np.asarray(out.points), faces=out.faces.reshape(-1, 4)[:, 1:], process=False)


def write_glb(path: Path, facts: dict, node_meshes: dict) -> None:
    """The guide's model: one node per fact node, named as it, its positions and triangle indices only (a viewer
    shades it flat), a material per part kind. Indices are 16-bit wherever the mesh allows: they are most of the
    file."""
    import numpy as np
    styles = list(render.STYLE)
    gltf = {"asset": {"version": "2.0", "generator": "MaD guide/facts.py"}, "scene": 0, "scenes": [{"nodes": []}],
            "nodes": [], "meshes": [], "accessors": [], "bufferViews": [], "buffers": [{}],
            "materials": [{"name": k, "pbrMetallicRoughness": {
                "baseColorFactor": [*(int(v["color"][i:i + 2], 16) / 255 for i in (1, 3, 5)), 1.0],
                "metallicFactor": v["metallic"], "roughnessFactor": v["roughness"]}} for k, v in render.STYLE.items()]}
    blob = bytearray()

    def view(data: bytes, target: int) -> int:
        blob.extend(b"\0" * (-len(blob) % 4))
        gltf["bufferViews"].append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(data), "target": target})
        blob.extend(data)
        return len(gltf["bufferViews"]) - 1

    for n in facts["nodes"]:
        mesh = node_meshes[n["name"]]
        if n["name"] in THINNED:
            mesh = _thinned(mesh, BOARD_TRIANGLES)
        v = np.asarray(mesh.vertices, dtype="<f4")
        wide = len(v) >= INDEX_16
        i = np.asarray(mesh.faces, dtype="<u4" if wide else "<u2").ravel()
        gltf["accessors"] += [
            {"bufferView": view(v.tobytes(), 34962), "componentType": 5126, "count": len(v), "type": "VEC3",
             "min": v.min(0).tolist(), "max": v.max(0).tolist()},
            {"bufferView": view(i.tobytes(), 34963), "componentType": 5125 if wide else 5123, "count": len(i),
             "type": "SCALAR"}]
        a = len(gltf["accessors"])
        gltf["meshes"].append({"name": n["name"], "primitives": [
            {"attributes": {"POSITION": a - 2}, "indices": a - 1, "material": styles.index(n["kind"])}]})
        gltf["nodes"].append({"name": n["name"], "mesh": len(gltf["meshes"]) - 1})
        gltf["scenes"][0]["nodes"].append(len(gltf["nodes"]) - 1)
    gltf["buffers"][0]["byteLength"] = len(blob)
    head = json.dumps(gltf, separators=(",", ":")).encode()
    head += b" " * (-len(head) % 4)
    blob.extend(b"\0" * (-len(blob) % 4))
    chunks = struct.pack("<II", len(head), 0x4E4F534A) + head + struct.pack("<II", len(blob), 0x004E4942) + bytes(blob)
    path.write_bytes(struct.pack("<III", 0x46546C67, 2, 12 + len(chunks)) + chunks)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("out", type=Path, nargs="?", help="where facts.json and guide.glb are written")
    ap.add_argument("--words", type=Path, metavar="DIR", help="rewrite only the words of DIR/facts.json")
    ap.add_argument("--glb", type=Path, default=VE.OUT / "machine.glb", help="the viewer's GLB (viewer_export.py)")
    ap.add_argument("--no-glb", action="store_true", help="facts.json only")
    args = ap.parse_args()
    if (args.out is None) == (args.words is None):
        ap.error("give OUT_DIR, or --words DIR")
    if args.words is not None:
        path = args.words / FACTS
        facts = json.loads(path.read_text())
        try:
            reword(facts)
        except ValueError as e:
            sys.exit(str(e))
        path.write_text(json.dumps(facts, indent=1))
        print(f"reworded {len(facts['build']['steps'])} steps in {path}")
        return
    if not args.glb.exists():
        sys.exit(f"{args.glb} not found: run viewer_export.py first")
    args.out.mkdir(parents=True, exist_ok=True)
    L = A.layout()
    facts, hardware = collect(L)
    node_meshes = meshes(facts, hardware, L, args.glb)
    fit.add(facts, node_meshes, hardware)
    (args.out / FACTS).write_text(json.dumps(facts, indent=1))
    if not args.no_glb:
        write_glb(args.out / "guide.glb", facts, node_meshes)
    print(f"{len(facts['build']['steps'])} steps, {len(facts['records'])} records, {len(facts['printed'])} printed parts, "
          f"{len(facts['nodes'])} nodes")


if __name__ == "__main__":
    main()
