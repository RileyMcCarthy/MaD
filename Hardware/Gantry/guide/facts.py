"""Everything the build guide takes from the model, in one file, and the guide's 3D model.

    .venv/bin/python -m guide.facts OUT_DIR [--glb viewer/machine.glb]

writes OUT_DIR/facts.json and, from the viewer's GLB, OUT_DIR/guide.glb. The frame release attaches
both, so a guide is built from exactly the frame it documents, without the CAD model.

facts.json holds the README's assembly order (its words); every sourcing record with the model's
count, its one seller's order and its budget option; the buy list's order lists of the reference and
the budget build, their totals and each shop's subtotal, and the optional workshop apart (viewer_export); every
printed part with its batch and its plates (tools/release.py's plan); and per step: the records,
printed parts and model nodes it fits.

guide.glb is the viewer's machine.glb with its seven fastener nodes split by step (hw_<step>_<kind>, 5.1 as 5-1),
so a step can show its own screws, and with a material per part kind (render.STYLE), so any glTF
viewer shows the machine in its colours.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
from collections import Counter, defaultdict
from dataclasses import asdict
from pathlib import Path

import assembly as A
import hardware as HW
import harness
import render
import sourcing as S
import vitamins as V
import viewer_export as VE
from parts import plinth as PL
from tools import release

from guide import buildsteps as B

GANTRY = Path(__file__).resolve().parent.parent
START = "0"                    # the guide's own first page: print the parts, gather the tools
HW_PREFIX = "hw_"              # the viewer's fastener nodes
GRIP_PRINTS = {"lower_jaw": "grip_jaw", "upper_jaw": "grip_jaw", "lower_knob": "grip_knob", "upper_knob": "grip_knob"}

# The records the model neither draws nor counts (viewer_export.NOT_DRAWN), at the step that uses them first.
UNDRAWN_STEPS = {
    "brick_24v": "10", "mains_cord": "10", "usb_c_cable": "10", "usb_microb_cable": "10", "r_2k2": "10",
    "heat_shrink_white": "10", "jumper_ribbon": "1", "heat_shrink_kit": "1", "paint_black": "1", "threadlocker": "6.3",
    "petg_charcoal": START, "petg_light": START, "drill_3_1": START, "drill_3_0": START,
    "crimper_contacts": "10", "crimper_terminals": "10", "crimper_ferrule": "10",
}
# Printed tools: not in the machine, used at a step.
TOOL_STEPS = {"rail_jig": "4", "align_gauge": "7.4"}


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
    """A sourcing record: its definition, its one seller (a named exception's second seller too), its budget option
    (one seller, cut from another record's pack, or nothing bought) and its checks."""
    budget = None
    if r.budget:
        b = r.budget
        budget = {"definition": b.definition, "gives_up": b.gives_up, "not_for": b.not_for, "listing": b.listing,
                  "qty_buy": b.qty_buy, "keep": b.keep, "cut_from": b.cut_from, "checks": [_check(c) for c in b.checks],
                  "seller": VE.budget_seller(r), "cost": VE.budget_cost(r, counts),
                  "primary": _source(r, b.primary, b.qty_buy, counts)}
    return {"id": r.id, "group": r.group, "name": r.name, "defined_by": r.defined_by, "maker": r.maker,
            "maker_pn": r.maker_pn, "drawing": r.drawing, "drawing_read": r.drawing_read,
            "equivalents": [asdict(e) for e in r.equivalents], "qty_buy": r.qty_buy, "exception": r.exception,
            "not_this": list(r.not_this), "note": r.note,
            "checks": [_check(c) for c in r.checks], "count": counts.get(r.id, 0), "qty": VE.quantity_text(r.id, counts),
            "primary": _source(r, r.primary, r.qty_buy, counts),
            "second_seller": _source(r, r.second_seller, r.qty_buy, counts), "budget": budget}


def _plans(counts: Counter) -> dict[str, dict[str, list[dict]]]:
    """{plan: {shop: [line]}}: viewer_export's order lists of the reference and the budget build, each line its record,
    its seller's order, and whether it is a budget option's or the reference parts a budget option keeps."""
    out = {}
    for plan, budget in (("reference", False), ("budget", True)):
        out[plan] = {shop: [{"record": r.id, "what": what,
                             "budget": budget and r.budget is not None and s is not r.primary,
                             "kept": budget and r.budget is not None and s is r.primary,
                             "source": _source(r, s, q, counts)} for r, s, q, what in rows]
                     for shop, rows in VE.shop_lists(counts, budget).items()}
    return out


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
    in the kit, and the latest batch that released its file with its plate there."""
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
             "nodes": copies.get(name, []), "step": TOOL_STEPS.get(name), "release": released.get(name),
             "kit_plate": kit[name], "fasteners": dict(fasteners.get(name, {}))} for name, d in printed.items()]


def _order_json() -> dict:
    o = B.order()
    return {"intro": o.intro, "after": o.after,
            "steps": [{"id": s.id, "title": s.title, "text": s.text, "subs": [asdict(x) for x in s.subs]} for s in o.steps]}


def _section(title: str, upto: str) -> str:
    """A README section's words, from its heading to the next heading named `upto`."""
    text = B.README.read_text()
    return text.split(f"\n## {title}\n", 1)[1].split(f"\n{upto}\n", 1)[0].strip()


def collect(L=None) -> tuple[dict, dict]:
    """(facts, {node name: [fastener ...]} of the steps' screws, for the GLB)."""
    L = L or A.layout()
    counts = VE.bought_counts(L)
    st = A.static_parts(L) | A._moving_at_zero()
    moving = set(A._moving_at_zero())
    parts_at = B.part_steps()

    per_step: dict[str, Counter] = defaultdict(Counter)
    in_node: dict[str, Counter] = {}                 # the records each drawn bought part counts
    for name, recs in VE.VITAMIN_RECORDS.items():
        solid = st[name] if name in st else V.belt(L.soft_lo)
        in_node[name] = Counter()
        for rid, how in recs:
            in_node[name][rid] += {"one": 1, "solids": len(solid.solids()), "with": 0}[how]
        per_step[parts_at[name]].update(in_node[name])
    screws: dict[str, list[HW.Fastener]] = defaultdict(list)
    # step -> kind -> record -> the steps they go in at
    drawn: dict[str, dict[str, dict[str, Counter]]] = defaultdict(lambda: defaultdict(lambda: defaultdict(Counter)))
    printed = release.printed(L)
    printed_names = set(printed)
    on_print: dict[str, Counter] = defaultdict(Counter)
    for owner, f in VE._owners(L):
        on = parts_at[owner]               # a screw put in on the bench reaches the machine with its part
        for rid, kind in VE.fastener_parts(owner, f):
            per_step[B.fastener_step(owner, f)][rid] += 1
            drawn[on][kind][rid][B.fastener_step(owner, f)] += 1
            if (p := print_of(owner, printed_names)) is not None:
                on_print[p][rid] += 1
        screws[on].append(HW.moved(f, dz=L.soft_hi) if owner in moving else f)
    harness_step = B.harness_step()
    wired = set(VE.WIRE_RECORDS.values()) | {"tie_100"} | set(harness.terminations())
    for rid in wired:
        per_step[harness_step][rid] += counts[rid]
    per_step[parts_at["driver"]]["tie_290"] += counts["tie_290"]
    for rid in VE.NOT_DRAWN:
        per_step[UNDRAWN_STEPS[rid]][rid] += _undrawn_count(S.record(rid))

    runs = VE.cable_info(L)
    node_step = {n: s for n, s in parts_at.items() if n in st}
    node_step |= {r.part: B.cable_step(r.id) for r in harness.RUNS}
    run_of = {r.part: r.id for r in harness.RUNS}
    printed_rows = _printed(printed, list(node_step), on_print)
    per_step_printed: dict[str, Counter] = defaultdict(Counter)
    for p in printed_rows:
        for n in p["nodes"]:
            per_step_printed[node_step[n]][p["name"]] += 1
        if p["step"]:
            per_step_printed[p["step"]][p["name"]] += p["qty"]

    nodes = []
    for name, step in node_step.items():
        title, what = runs.get(name) or VE.INFO.get(name, (name.replace("_", " ").capitalize(), ""))
        recs = [rid for rid, how in VE.VITAMIN_RECORDS.get(name, ()) if how != "with"] or \
               [rid for rid, how in VE.VITAMIN_RECORDS.get(name, ())]
        group = {rid: n for rid, n in in_node.get(name, Counter()).items() if n} if len(recs) > 1 else {}
        nodes.append({"name": name, "step": step, "kind": render.kind(name), "title": title, "what": what,
                      "print": print_of(name, printed_names), "records": recs, "run": run_of.get(name), "group": group,
                      "fitted": {rid: {step: n} for rid, n in group.items()}})
    hw_nodes = {}
    for step, fs in screws.items():
        solids = A.drawn_hardware(fs)
        groups = drawn[step]
        for kind in [k for k in groups if k not in solids]:      # a nut drawn with nothing of its own: with the screws
            for rid, at in groups.pop(kind).items():
                groups["screws"][rid].update(at)
        for kind, solid in solids.items():
            name = f"{HW_PREFIX}{step.replace('.', '-')}_{kind}"     # glTF loaders drop dots from node names
            hw_nodes[name] = solid
            nodes.append({"name": name, "step": step, "kind": render.KIND[f"{HW_PREFIX}{kind}"],
                          "title": VE.INFO.get(f"{HW_PREFIX}{kind}", (kind.replace("_", " ").capitalize(), ""))[0],
                          "what": f"The screws, nuts and T-nuts that are in place once step {step} is done.", "print": None,
                          "records": sorted(groups[kind]), "run": None,
                          "group": {rid: sum(at.values()) for rid, at in groups[kind].items()},
                          "fitted": {rid: dict(at) for rid, at in groups[kind].items()}})

    reference, budget, unpriced = VE.build_costs(counts)
    workshop = [r.id for r in VE.workshop()]
    facts = {
        "commit": _commit(),
        "order": _order_json(),
        "printing": _section("Printed parts", "### Batches"),
        "records": [_record(r, counts) for r in S.RECORDS],
        "groups": list(S.GROUPS),
        "shops": [*S.PRIMARY, *S.BUDGET_SHOPS, VE.ELSEWHERE],
        "exceptions": list(S.EXCEPTIONS),
        "plans": _plans(counts),
        "workshop": workshop,
        "printed": printed_rows,
        "nodes": nodes,
        "steps": {s: {"records": dict(per_step[s]), "printed": dict(per_step_printed[s]),
                      "nodes": [n["name"] for n in nodes if n["step"] == s]}
                  for s in [START] + B.step_ids()},
        "totals": {"reference": reference, "budget": budget, "workshop": VE.workshop_cost(counts),
                   "workshop_budget": VE.workshop_cost(counts, budget=True), "unpriced": unpriced,
                   "shops": {"reference": VE.shop_totals(counts, False), "budget": VE.shop_totals(counts, True)}},
        "harness": harness.table(L),
        "bench": {k: list(v) for k, v in B.BENCH.items()},
        "bays": {"step": B.electronics_step(), "views": {k: list(v) for k, v in B.BAYS.items()}},
        "readme": {k: asdict(v) for k, v in B.sections().items()},
        "colours": {k: v["color"] for k, v in render.STYLE.items()},
    }
    return facts, hw_nodes


def write_glb(glb_in: Path, glb_out: Path, facts: dict, hw_nodes: dict) -> None:
    """The viewer's GLB with its fastener nodes split by step and a material per part kind."""
    import numpy as np
    import trimesh
    from trimesh.visual.material import PBRMaterial
    scene = trimesh.load(glb_in, force="scene")
    kinds = {n["name"]: n["kind"] for n in facts["nodes"]}
    out = trimesh.Scene()
    materials = {k: PBRMaterial(name=k, baseColorFactor=[*(int(v["color"][i:i + 2], 16) for i in (1, 3, 5)), 255],
                                metallicFactor=v["metallic"], roughnessFactor=v["roughness"])
                 for k, v in render.STYLE.items()}

    def add(name: str, mesh) -> None:
        mesh.visual = trimesh.visual.TextureVisuals(material=materials[kinds[name]])
        out.add_geometry(mesh, node_name=name, geom_name=name)

    for name in scene.graph.nodes_geometry:
        if name.startswith(HW_PREFIX) and not name[len(HW_PREFIX):][:1].isdigit():
            continue
        transform, geom = scene.graph[name]
        add(name, scene.geometry[geom].copy().apply_transform(transform))
    for name, solid in hw_nodes.items():
        m = render.mesh(solid, **VE.PART_MESH)
        add(name, trimesh.Trimesh(vertices=np.asarray(m.points), faces=m.faces.reshape(-1, 4)[:, 1:], process=False))
    out.export(glb_out)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("out", type=Path)
    ap.add_argument("--glb", type=Path, default=VE.OUT / "machine.glb", help="the viewer's GLB (viewer_export.py)")
    ap.add_argument("--no-glb", action="store_true", help="facts.json only")
    args = ap.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    facts, hw_nodes = collect()
    (args.out / "facts.json").write_text(json.dumps(facts, indent=1))
    if not args.no_glb:
        write_glb(args.glb, args.out / "guide.glb", facts, hw_nodes)
    print(f"{len(facts['records'])} records, {len(facts['printed'])} printed parts, {len(facts['nodes'])} nodes")


if __name__ == "__main__":
    main()
