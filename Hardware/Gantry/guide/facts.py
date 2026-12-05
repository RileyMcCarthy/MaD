"""Everything the build guide takes from the model, in one file, and the guide's 3D model.

    .venv/bin/python -m guide.facts OUT_DIR [--glb viewer/machine.glb]

writes OUT_DIR/facts.json and OUT_DIR/guide.glb. The frame release attaches both, so a guide is built from
exactly the frame it documents, without the CAD model.

facts.json holds the README's assembly order (its words); every sourcing record with the model's
count, its one seller's order and its budget option; the buy list's order lists of the reference and
the budget build, their totals and each shop's subtotal, and the optional workshop apart (viewer_export); every
printed part with its batch and its plates (tools/release.py's plan); per step: the records,
printed parts and model nodes it fits; and per node: the body it reaches the machine with and the way it
goes on (guide/fit.py).

guide.glb is the machine as the guide's 3D views take it apart: one node per part and per cable (the viewer's
meshes, read from its GLB), the belt, and the screws, T-nuts and nuts as the nodes that move
as one (a part's screws along one axis, its T-nuts along one axis, each nut on its own), each with its part
kind's material (render.STYLE).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import struct
import subprocess
import sys
from collections import Counter, defaultdict
from dataclasses import asdict, dataclass
from pathlib import Path

from build123d import Cylinder, Pos

import assembly as A
import hardware as HW
import harness
import render
import sourcing as S
import vitamins as V
import viewer_export as VE
from parts import plinth as PL
from tools import accesscheck as AC
from tools import release

from guide import buildsteps as B
from guide import fit

GANTRY = Path(__file__).resolve().parent.parent
START = "0"                    # the guide's own first page: print the parts, gather the tools
HW_PREFIX = "hw_"              # the fastener nodes
BELT = "belt"
INDEX_16 = 1 << 16             # a mesh of fewer vertices than this is indexed with 16-bit numbers
BOARD_TRIANGLES = 60_000       # the Edge board's display mesh is thinned to about this many: it is 40 % of the model's otherwise
THINNED = ("edge_board",)
SHANK_RING = 0.75              # what a screw holds is felt this many thread diameters out from its axis: inside its head's rim
SHANK_ENDS = 0.3               # ... along its shank but this much at each end
SHANK_OVERLAP = 0.01           # ... where a part has more than this much material, mm3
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


def _run_records(r: harness.Run) -> list[str]:
    """The records a harness run is made of: the wire it is cut from (none for a cable that comes on its device),
    then what its ends take (as harness.terminations counts them over every run)."""
    wire = [VE.WIRE_RECORDS[harness.BUY[r.wire]]] if r.wire in harness.BUY else []
    housings = [harness.HOUSING[c.ref] for c in r.crimps]
    fitted = [rid for f in r.fits
              for rid in ([harness.FERRULE[mm2] for mm2 in harness.STOCK[r.wire].copper] if f.kind == "ferrule" else [f.kind])]
    contacts = [harness.contact(c.ref, r.wire) for c in r.crimps]
    return list(dict.fromkeys(wire + housings + contacts + fitted))


def _order_json() -> dict:
    o = B.order()
    return {"intro": o.intro, "after": o.after,
            "steps": [{"id": s.id, "title": s.title, "text": s.text, "subs": [asdict(x) | {"stage": B.stage_name(x)} for x in s.subs]} for s in o.steps]}


def _section(title: str, upto: str) -> str:
    """A README section's words, from its heading to the next heading named `upto`."""
    text = B.README.read_text()
    return text.split(f"\n## {title}\n", 1)[1].split(f"\n{upto}\n", 1)[0].strip()


@dataclass
class Hardware:
    """A fastener node of the 3D model: the screws (or T-nuts) of one part along one axis, or one nut."""
    kind: str                          # screws, tnuts, nuts or black_nuts (assembly.drawn_hardware)
    owner: str                         # the part they are fitted with (fitted_with)
    fasteners: list[HW.Fastener]       # where the machine has them (a carriage part's at the top soft limit)
    host: str | None = None            # a nut: the part its trap is in


def _hardware_title(kind: str) -> str:
    return VE.INFO.get(f"{HW_PREFIX}{kind}", (kind.replace("_", " ").capitalize(), ""))[0]


class Boxed:
    """The model's parts as their solids, each with its box, worked out the first time a part is asked for: a board
    is hundreds of solids, and only those near a screw pay for a boolean."""

    def __init__(self, parts: dict):
        self.parts = parts
        self._solids: dict[str, list] = {}

    def meets(self, name: str, shape) -> bool:
        """The part's material and `shape` overlap."""
        if name not in self._solids:
            self._solids[name] = [(s, A._bounds(s)) for s in self.parts[name].solids()]
        box = A._bounds(shape)
        return any(not A._apart(b, box) and sum(x.volume for x in s.intersect(shape) or ()) > SHANK_OVERLAP
                   for s, b in self._solids[name])


def through(f: HW.Fastener, boxed: Boxed, names: list[str]) -> list[str]:
    """Those of `names` a screw passes through or ends in: the parts with material round its shank, inside the rim
    of its head, anywhere along it."""
    reach = f.length - 2 * SHANK_ENDS
    sleeve = Pos(*f.head) * (AC._turn(f.dir) * Pos(0, 0, SHANK_ENDS + reach / 2) * Cylinder(SHANK_RING * float(f.size[1:]), reach))
    return [n for n in names if boxed.meets(n, sleeve)]


def fitted_with(lister: str, f: HW.Fastener, frame: dict, boxed: Boxed) -> tuple[str, str | None]:
    """(the part a screw is fitted with, the part its nut's trap is in), among the parts of the lister's `frame`
    (the machine's still parts, or the carriage's). A screw goes in with the last part to reach the machine of
    the one that lists it, the one its nut lies in and those it passes through: the trays list the screws that
    hold the Edge board down and hang the host-port block on a wall; they go in when the board and the block do."""
    order = AC.arrival()
    host = AC.nut_host(f, frame, lister) if f.nut_at is not None else None
    owner = host if host is not None and AC.on_before(lister, host) else lister
    later = through(f, boxed, [n for n in frame if AC.on_before(owner, n, order)])
    return max(later, key=order.get, default=owner), host


def early(owner: str, f: HW.Fastener) -> bool:
    """A screw that is in before its part's body reaches the machine: one put in on the bench, and any screw of a
    part that rides on another."""
    return f.bench or owner in B.RIDES_ON


def benched(name: str) -> bool:
    """A riding part that a bench sub-step fits to the part it rides on (the others join it at their own step)."""
    return any(name in names and B.RIDES_ON.get(name) in names for names in B.BENCH.values())


def collect(L=None) -> tuple[dict, dict[str, Hardware]]:
    """(facts without the ways in, {fastener node name: its screws}): fit.add works the ways in from the meshes."""
    L = L or A.layout()
    counts = VE.bought_counts(L)
    static, at_zero = A.static_parts(L), A._moving_at_zero()
    st = static | at_zero
    parts_at = B.part_steps()

    per_step: dict[str, Counter] = defaultdict(Counter)
    in_node: dict[str, Counter] = {}                 # the records each drawn bought part counts
    for name, recs in VE.VITAMIN_RECORDS.items():
        solid = st[name] if name in st else V.belt(L.soft_lo)
        in_node[name] = Counter()
        for rid, how in recs:
            in_node[name][rid] += {"one": 1, "solids": len(solid.solids()), "with": 0}[how]
        per_step[parts_at[name]].update(in_node[name])
    printed = release.printed(L)
    printed_names = set(printed)
    on_print: dict[str, Counter] = defaultdict(Counter)

    boxed = Boxed(st)
    hardware: dict[str, Hardware] = {}
    hw_facts: dict[str, dict] = {}
    grouped: dict[tuple, str] = {}                   # the screws or T-nuts that move as one -> their node
    numbered: Counter = Counter()

    def node_for(key: tuple, f: HW.Fastener, host: str | None) -> str:
        """The node of the fastener's solid of a kind: one per nut; one for the screws (or T-nuts) alike in `key`."""
        owner, kind, before, _, shown = key
        one_each = kind not in ("screws", "tnuts")
        if not one_each and key in grouped:
            hardware[grouped[key]].fasteners.append(f)
            return grouped[key]
        numbered[owner, kind] += 1
        name = f"{HW_PREFIX}{owner}_{kind}_{numbered[owner, kind]}"
        hardware[name] = Hardware(kind, owner, [f], host if one_each else None)
        hw_facts[name] = {"name": name, "step": shown, "kind": render.KIND[f"{HW_PREFIX}{kind}"],
                          "title": _hardware_title(kind), "what": f"Fastens: {VE.INFO.get(owner, (owner,))[0]}.",
                          "print": None, "run": None, "group": Counter(), "fitted": defaultdict(Counter),
                          "hw": kind, "owner": owner, "early": before, "host": host if one_each else None}
        grouped[key] = name
        return name

    for lister, f in VE._owners(L):
        owner, host = fitted_with(lister, f, at_zero if lister in at_zero else static, boxed)
        on = parts_at[owner]               # a screw put in on the bench reaches the machine with its part
        at = {"screws": B.fastener_step(owner, f),
              "tnuts": B.tnut_step(owner, f, AC._extrusion_of(f, static) if f.entry is not None else None)}
        placed = HW.moved(f, dz=L.soft_hi) if lister in at_zero else f
        before = early(owner, f)
        mine = {kind: node_for((owner, kind, before, f.dir, on if before else at.get(kind, at["screws"])), placed, host)
                for kind in A.drawn_hardware([placed])}
        for rid, kind in VE.fastener_parts(lister, f):
            step = at.get(kind, at["screws"])
            per_step[step][rid] += 1
            node = hw_facts[mine.get(kind, mine["screws"])]    # a nut drawn with nothing of its own: with its screw
            node["group"][rid] += 1
            node["fitted"][rid][step] += 1
            if (p := print_of(lister, printed_names)) is not None:
                on_print[p][rid] += 1
    harness_step = B.harness_step()
    wired = set(VE.WIRE_RECORDS.values()) | {"tie_100"} | set(harness.terminations())
    for rid in wired:
        per_step[harness_step][rid] += counts[rid]
    per_step[parts_at["driver"]]["tie_290"] += counts["tie_290"]
    for rid in VE.NOT_DRAWN:
        per_step[UNDRAWN_STEPS[rid]][rid] += _undrawn_count(S.record(rid))

    runs = VE.cable_info(L)
    node_step = {n: s for n, s in parts_at.items() if n in st or n == BELT}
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
        if name in run_of:
            recs = _run_records(harness.RUN[run_of[name]])
        group = {rid: n for rid, n in in_node.get(name, Counter()).items() if n}
        nodes.append({"name": name, "step": step, "kind": render.kind(name), "title": title, "what": what,
                      "print": print_of(name, printed_names), "records": recs, "run": run_of.get(name), "group": group,
                      "fitted": {rid: {step: n} for rid, n in group.items()},
                      "body": B.root(name), "benched": benched(name),
                      "moving": name in at_zero})
    for n in hw_facts.values():
        nodes.append(n | {"records": sorted(n["group"]), "group": dict(n["group"]),
                          "fitted": {rid: dict(at) for rid, at in n["fitted"].items()}, "body": B.root(n["owner"])})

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
        "bench": {"step": B.BENCH_STEP, "parts": {k: list(v) for k, v in B.BENCH.items()}},
        "stages": {step: {k: list(v) for k, v in named.items()} for step, named in B.stages().items()},
        "rides_on": dict(B.RIDES_ON),
        "readme": {k: asdict(v) for k, v in B.sections().items()},
        "colours": {k: v["color"] for k, v in render.STYLE.items()},
    }
    return facts, hardware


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
    ap.add_argument("out", type=Path)
    ap.add_argument("--glb", type=Path, default=VE.OUT / "machine.glb", help="the viewer's GLB (viewer_export.py)")
    ap.add_argument("--no-glb", action="store_true", help="facts.json only")
    args = ap.parse_args()
    if not args.glb.exists():
        sys.exit(f"{args.glb} not found: run viewer_export.py first")
    args.out.mkdir(parents=True, exist_ok=True)
    L = A.layout()
    facts, hardware = collect(L)
    node_meshes = meshes(facts, hardware, L, args.glb)
    fit.add(facts, node_meshes, hardware)
    (args.out / "facts.json").write_text(json.dumps(facts, indent=1))
    if not args.no_glb:
        write_glb(args.out / "guide.glb", facts, node_meshes)
    print(f"{len(facts['records'])} records, {len(facts['printed'])} printed parts, {len(facts['nodes'])} nodes")


if __name__ == "__main__":
    main()
