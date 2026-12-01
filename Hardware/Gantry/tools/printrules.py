"""What a print check has to answer for, and the named rules that may answer.

tools/printcheck.py measures a printed part in its print orientation. findings() lists what in
its result needs a reason, with no size cut-off:

    layer       an island, a bridge too long, or a step out further than 45 degrees allows,
                however small
    face        a face whose own verdict warns or fails: a ceiling not bridged, a face flat or
                curved that leans past 45 degrees, a round horizontal hole without a teardrop
    small_face  a face narrower than one line, lower than one layer, or under 0.01 mm2
    thin_wall   a wall under two lines in some layer
    sheet       a floor or roof under four layers thick
    first_layer a first-layer island too small to stick

A finding stands unless a rule in RULES accepts it. A rule is a name, the kinds of finding it
may accept, a predicate on the finding and the part's measured result, and the reason the
feature is wanted and prints. A rule never accepts by size alone: its predicate says what the
feature is (which faces bound it, at what angle they meet, which screw passes through it), and
a length appears in one only as that feature's own dimension. test_printability.py shows, for
each rule, one case it accepts and a near case it does not.

checked() is check_part with a cache: the result is a function of the part's mesh on the bed
and of printcheck.py itself, so it is kept under a hash of those two (.printcheck/) and the
minutes a big part takes are paid once per shape.

    .venv/bin/python tools/printrules.py                 # every printed part: what stands, what each rule accepted
    .venv/bin/python tools/printrules.py --parts foot    # some
    .venv/bin/python tools/printrules.py --out x.json    # the same as JSON: per part, what stands and each rule's count
"""

from __future__ import annotations

import functools
import hashlib
import json
import math
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import params as P      # noqa: E402
import printcheck as PC  # noqa: E402

CACHE = HERE / ".printcheck"
SMALL_TAGS = ("sliver_width", "sliver_height", "step_under_layer", "tiny_area")
CLASSES = ("bed", "wall", "up", "overhang<=45", "overhang>45", "ceiling", "hole", "hole_flank", "round_under")


# =============================================================================================
# the cached check
# =============================================================================================
def _key(name: str, bed, res: float) -> str:
    V, T, _, faces = PC.mesh(bed)
    h = hashlib.sha1()
    h.update(Path(PC.__file__).read_bytes())
    h.update(f"{name}|{res}|{len(faces)}|".encode())
    h.update((V * 1e4).round().astype("int64").tobytes())
    h.update(T.astype("int64").tobytes())
    return h.hexdigest()[:20]


def screws_of(printed: dict) -> list:
    """Every screw the printed parts list: a screw one part lists may pass through another."""
    return [f for p in printed.values() for f in getattr(p, "fasteners", [])]


def _on_bed(screws: list, fwd, bed) -> list[dict]:
    """The screws that pass through the part, in the bed's frame, as printcheck.bed_fasteners gives a part's own."""
    bb = bed.bounding_box()
    lo, hi = (bb.min.X, bb.min.Y, bb.min.Z), (bb.max.X, bb.max.Y, bb.max.Z)
    out = []
    for f in screws:
        ends = [fwd(f.head), fwd(tuple(f.head[i] + f.dir[i] * f.length for i in range(3)))]
        if all(min(e[i] for e in ends) <= hi[i] and max(e[i] for e in ends) >= lo[i] for i in range(3)):
            out.append({"size": f.size, "head": [round(v, 4) for v in ends[0]],
                        "dir": [round((ends[1][i] - ends[0][i]) / f.length, 4) for i in range(3)], "length": f.length})
    return out


def checked(name: str, part, screws: list, res: float = 0.1) -> dict:
    """printcheck.check_part(name, part), from the cache when this shape has been checked
    before, with the machine's screws that pass through the part (`screws`: in the part's own
    frame) as its "fasteners"."""
    bed, fwd, back = PC.bed_transform(name, part)
    path = CACHE / f"{name}-{_key(name, bed, res)}.json"
    if not path.exists():
        out = PC.check_part(name, part, res, prov=False, bed=bed, fwd=fwd, back=back)
        CACHE.mkdir(exist_ok=True)
        for old in CACHE.glob(f"{name}-*.json"):        # one result a part: an earlier shape's is of no use
            old.unlink()
        path.write_text(json.dumps(out, default=str))
    out = json.loads(path.read_text())
    out["fasteners"] = _on_bed(screws, fwd, bed)
    return out


def _shape_id(bed) -> bytes:
    V, T, _, faces = PC.mesh(bed)
    return hashlib.sha1((V * 1e4).round().astype("int64").tobytes() + T.astype("int64").tobytes()).digest()


@functools.lru_cache(maxsize=1)
def _machine() -> tuple[dict, dict]:
    """(the machine's printed parts, the name of each by its shape on the bed)."""
    import assembly as A
    printed = A.printed_parts()
    return printed, {_shape_id(A.on_bed(n, p)): n for n, p in printed.items()}


def standing(bed) -> list[dict]:
    """The findings no named rule accepts on a shape standing on the bed. A printed part is
    judged with its name and the machine's screws through it, from the cache when it has been
    checked; any other shape is checked as it stands."""
    printed, names = _machine()
    name = names.get(_shape_id(bed))
    if name is None:
        name, out = "shape", check_shape(bed)
    else:
        out = checked(name, printed[name], screws_of(printed))
    return judge(name, out)[0]


def overhangs(bed) -> list[str]:
    """What of that shape would not print: every layer that hangs, every face that fails and
    every piece that starts off the bed's first layer, one line each."""
    return [describe(f) for f in standing(bed) if f["kind"] in ("layer", "face", "first_layer")]


# =============================================================================================
# findings
# =============================================================================================
def findings(out: dict) -> list[dict]:
    """Everything in a check_part result that needs a reason."""
    fs = []
    for k, f in enumerate(out["layer_features"]):
        fs.append({**f, "kind": "layer", "what": f["kind"], "id": k})
    for r in out["faces"]:
        if r["class"] not in CLASSES:
            fs.append({"kind": "face", "id": r["i"], "unclassified": True, **r})
        elif r["own_verdict"] in ("warn", "fail"):
            fs.append({"kind": "face", "id": r["i"], **r})
        if r["tags"]:
            fs.append({"kind": "small_face", "id": r["i"], **r})
    for k, w in enumerate(out["thin_walls"]):
        fs.append({"kind": "thin_wall", "id": k, **w})
    for k, s in enumerate(out["thin_sheets"]):
        fs.append({"kind": "sheet", "id": k, **s})
    for k, i in enumerate(out["first_layer_islands"]):
        if i["suspect"]:
            fs.append({"kind": "first_layer", "id": k, **i})
    return fs


def describe(f: dict) -> str:
    """One line for a finding, for a failing test or the summary."""
    k = f["kind"]
    if k == "layer":
        return (f"layer feature {f['id']}: {f['what']} ({f['severity']}) at bed z {f['z']}, box {f['bbox_bed']}, "
                f"{f['area_mm2']} mm2, under faces {f['faces']}: {f['rule']}")
    if k in ("face", "small_face"):
        what = "unclassified face" if f.get("unclassified") else k.replace("_", " ")
        return (f"{what} {f['i']}: {f['type']} {f['class']} {f['tags']}, area {f['area']}, width {f['width']}, "
                f"box {f['bbox']}, normal {f['n_mean']}: {f['rule']}")
    if k == "thin_wall":
        corner = "no outside corner at its tip" if f["corner_deg"] is None else f"an outside corner of {f['corner_deg']} degrees at its tip"
        off = {k: v for k, v in f["off_slope_mm"].items() if v is not None}
        slope = f"a 45 degree side within {off} of all of it" if off else "no 45 degree side along it"
        return (f"thin wall {f['id']}: bed z {f['z']}, box {f['bbox_bed']}, {f['area_mm2_sum']} mm2 over {f['layers']} layers, "
                f"{f['out_mm']} out from thick material, {corner}, {slope}, its first layer on {f['under']}")
    if k == "sheet":
        return (f"sheet {f['id']}: {f['thickness']} thick, top at bed z {f['z_top']}, box {f['bbox_bed']}, "
                f"{f['area_mm2']} mm2, {f['out_mm']} out from the material beside it, thickness growing {f['taper']} mm per mm "
                f"at the least" + (" (from the bed)" if f["from_bed"] else ""))
    return f"first-layer island {f['id']}: {f['area_mm2']} mm2 at {f['bed_xy']}"


# =============================================================================================
# rules
# =============================================================================================
@dataclass(frozen=True)
class Rule:
    name: str
    kinds: tuple[str, ...]
    accepts: Callable[[str, dict, dict], bool]       # (part name, finding, the part's whole result) -> bool
    reason: str


RULES: list[Rule] = []


def rule(name: str, kinds: tuple[str, ...], reason: str):
    def add(fn):
        RULES.append(Rule(name, kinds, fn, reason))
        return fn
    return add


def judge(name: str, out: dict) -> tuple[list[dict], list[tuple[dict, str]]]:
    """(the findings no rule accepts, [(finding, the rule that accepted it)]). A face that
    warns or fails only through the layer feature under it has no finding of its own: the layer
    feature is the finding."""
    stands, named = [], []
    for f in findings(out):
        hit = None if f.get("unclassified") else next((r.name for r in RULES if f["kind"] in r.kinds and r.accepts(name, f, out)), None)
        if hit is None:
            stands.append(f)
        else:
            named.append((f, hit))
    return stands, named


# --- helpers the predicates share --------------------------------------------------------------
SQ = math.sqrt(0.5)
RASTER = 0.1                    # the check's pixel: a box read off the raster is true to this
SHARPEST = 60.0                 # degrees: the sharpest outside corner the nozzle still rounds off as it turns


def _faces_in(out: dict, box: tuple[float, float, float, float, float, float], grow: float = 0.15) -> list[dict]:
    """The face rows whose box meets `box` (bed frame: x0, y0, z0, x1, y1, z1) grown by `grow`."""
    x0, y0, z0, x1, y1, z1 = box
    return [r for r in out["faces"]
            if r["bbox"][0] <= x1 + grow and r["bbox"][3] >= x0 - grow and r["bbox"][1] <= y1 + grow and r["bbox"][4] >= y0 - grow
            and r["bbox"][2] <= z1 + grow and r["bbox"][5] >= z0 - grow]


def _box3(f: dict) -> tuple[float, float, float, float, float, float]:
    """A thin wall's or a sheet's box in the bed frame."""
    b = f["bbox_bed"]
    z0, z1 = f["z"] if f["kind"] == "thin_wall" else (f["z_top"] - f["thickness"], f["z_top"])
    return b[0], b[1], z0, b[2], b[3], z1


def _extents(b) -> tuple[float, float, float]:
    return b[3] - b[0], b[4] - b[1], b[5] - b[2]


def _axis_distance(s: dict, p) -> tuple[float, float]:
    """(along, radial) of bed point p from screw s's head, along and across its axis."""
    rel = [p[i] - s["head"][i] for i in range(3)]
    along = sum(rel[i] * s["dir"][i] for i in range(3))
    return along, math.sqrt(max(0.0, sum(v * v for v in rel) - along * along))


def _parallel(a: dict, b: dict) -> bool:
    """Two faces look the same way. A face's mean normal is shorter than 1 where the face curves, so the two are
    compared by direction."""
    la, lb = (math.sqrt(sum(v * v for v in r["n_mean"])) for r in (a, b))
    return la > 0 and lb > 0 and sum(a["n_mean"][i] * b["n_mean"][i] for i in range(3)) > 0.9999 * la * lb


def recesses(out: dict) -> list[tuple[dict, dict]]:
    """Every (surface, floor) in the part: two parallel flat faces looking the same way, the
    floor MARK_DEEP behind the surface and beside it. That is what a
    debossed mark is: its strokes' floors, two layers behind the face it is cut into."""
    if "_recesses" not in out:
        flat = [r for r in out["faces"] if r["type"] == "PLANE" and "d" in r]
        pairs = []
        for fl in flat:
            for su in flat:
                if su is fl or not _parallel(su, fl) or abs(su["d"] - fl["d"] - MARK_DEEP) > 0.011:
                    continue
                if su["area"] > fl["area"] and _faces_in({"faces": [su]}, tuple(fl["bbox"]), MARK_DEEP + 0.05):
                    pairs.append((su, fl))
        out["_recesses"] = pairs
    return out["_recesses"]


def in_mark(out: dict, r: dict) -> bool:
    """Face r is a mark's floor, or a side of one of its strokes: every corner of it lies between
    a floor and its surface, and it touches the floor."""
    known = out.setdefault("_in_mark", {})
    if r["i"] not in known:
        known[r["i"]] = any(_in_recess(r, su, fl) for su, fl in recesses(out))
    return known[r["i"]]


def _in_recess(r: dict, su: dict, fl: dict) -> bool:
    if r["i"] == fl["i"]:
        return True
    if r["i"] == su["i"] or not r.get("verts"):
        return False
    n = su["n_mean"]
    ds = [sum(n[i] * v[i] for i in range(3)) for v in r["verts"]]
    return min(ds) >= fl["d"] - 0.011 and max(ds) <= su["d"] + 0.011 and bool(_faces_in({"faces": [fl]}, tuple(r["bbox"]), 0.05))


def _repeats(f: dict, others: list[dict], box, same, pitch: float) -> bool:
    """There is another face like f one pitch along exactly one axis."""
    b = box(f)
    for o in others:
        if o["i"] == f["i"] or not same(f, o):
            continue
        shift = [box(o)[i] - b[i] for i in range(len(b))]
        half = len(b) // 2
        moved = [k for k in range(half) if abs(shift[k]) > 0.021 or abs(shift[k + half]) > 0.021]
        if len(moved) == 1 and all(abs(abs(shift[k + j * half]) - pitch) <= 0.021 for k in moved for j in (0, 1)):
            return True
    return False


# --- the rules ---------------------------------------------------------------------------------
MARK_DEEP = 0.4                 # a debossed mark's depth (console.DEBOSS, top.WORDMARK_DEEP, the brackets' marks): two layers


@rule("BED_CHAMFER", ("small_face",),
      "the 45 degree chamfer round the face on the bed (C_FOOT): it keeps the first layers' spread inside the outline. "
      "A narrow piece of it is a short stretch between two corners of the outline; it prints as the outline's own line")
def bed_chamfer(name, f, out):
    return (f["type"] in ("PLANE", "CONE") and f["class"] == "overhang<=45" and abs(f["nz_min"] + SQ) <= 0.01
            and abs(f["nz_max"] + SQ) <= 0.01 and f["bbox"][2] <= 1e-3 and abs(f["bbox"][5] - P.C_FOOT) <= 0.011)


@rule("DEBOSS", ("small_face", "face", "layer", "thin_wall", "sheet"),
      "a debossed mark, two layers deep: a stroke's floor, side or ceiling, or the land left between two strokes. A ceiling "
      "hangs one line (0.4) at most, which the line beside it carries; a land has the mark's floor behind it. It is read, not loaded")
def deboss(name, f, out):
    if f["kind"] == "small_face":
        return in_mark(out, f)
    if f["kind"] == "face":
        return f["class"] == "ceiling" and in_mark(out, f)
    if f["kind"] == "layer":                     # the layers that hang under a stroke's ceiling or its upper side
        return f["what"] == "overhang" and bool(f["faces"]) and all(in_mark(out, out["faces"][i]) for i in f["faces"])
    near = [r for r in _faces_in(out, _box3(f))]
    hosts = [su for su, _ in recesses(out)]

    def surface(r):                              # the face a mark is cut into, or the island of it a closed stroke leaves
        return r["type"] == "PLANE" and any(_parallel(r, su) and abs(r["d"] - su["d"]) <= 0.011 for su in hosts)
    marks = [r for r in near if in_mark(out, r)]
    return bool(marks) and all(in_mark(out, r) or surface(r) for r in near)


@rule("SCREW_SKIN", ("sheet",),
      "one layer (SEAT_SKIN) left across a screw's hole where its seat or its trap's roof prints as a ceiling, so that "
      "ceiling is a bridge held all round and not a ring in mid-air; the screw pierces it the first time it goes in")
def screw_skin(name, f, out):
    if abs(f["thickness"] - P.SEAT_SKIN) > 1e-6:
        return False
    b = f["bbox_bed"]
    across = max(b[2] - b[0], b[3] - b[1])
    mid = ((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, f["z_top"] - f["thickness"] / 2)
    for s in out["fasteners"]:
        along, radial = _axis_distance(s, mid)
        if (abs(abs(s["dir"][2]) - 1.0) <= 1e-3 and radial <= RASTER and -RASTER <= along <= s["length"] + RASTER
                and abs(across - P.CLR[s["size"]]) <= 2 * RASTER):
            return True
    return False


@rule("ROUND_HOLE", ("layer",),
      "the roof of a round hole lying on its side, 3 mm across or less (HOLE_ROUND_OK): the last layers under its crown "
      "step out past 45 degrees over half a line each side and the crown bridges; a hole over 3 mm gets a teardrop instead")
def round_hole(name, f, out):
    def small_hole(r):
        return r["class"] == "hole" and r["hole"]["d"] <= PC.HOLE_ROUND_OK + 1e-6
    return f["what"] == "overhang" and bool(f["faces"]) and all(small_hole(out["faces"][i]) for i in f["faces"])


@rule("FEATHER_EDGE", ("sheet",),
      "the thin edge where a slope of 45 degrees or steeper runs out onto another face: from that edge the thickness grows "
      "at least as fast as the distance in, so within two lines it is four layers thick and it is laid as that material's edge")
def feather_edge(name, f, out):
    return f["taper"] >= 1.0 - 0.02              # a 45 degree cone's facets lie a little either side of it


@rule("SERRATION", ("small_face",),
      "the end of a jaw tooth: a triangle SERRATION_H high, one of a row at SERRATION_PITCH. The teeth are the grip; each "
      "is a 45 degree ridge on the jaw's face and its end is the wall's own line")
def serration(name, f, out):
    def box(r):
        return r["bbox"]

    def same(a, b):
        return a["type"] == b["type"] and abs(a["area"] - b["area"]) <= 1e-3 and _parallel(a, b)
    e = sorted(_extents(f["bbox"]))
    return (f["type"] == "PLANE" and f["class"] == "wall" and abs(e[1] - P.SERRATION_H) <= 0.011
            and _repeats(f, [r for r in out["faces"] if r["tags"]], box, same, P.SERRATION_PITCH))


RIB_SINK = 0.1                  # a crush rib's foot is drawn on the face it stands on or this far into it, to fuse with it


def _union(a: dict, b: dict) -> list[float]:
    """The box round two faces."""
    return [min(a["bbox"][k], b["bbox"][k]) for k in range(3)] + [max(a["bbox"][k], b["bbox"][k]) for k in range(3, 6)]


def _inside(box, outer, grow: float) -> bool:
    """A box lies inside another grown by `grow`."""
    return all(box[k] >= outer[k] - grow and box[k + 3] <= outer[k + 3] + grow for k in range(3))


def _touch(a, b) -> bool:
    """Two boxes meet."""
    return all(a[k] <= b[k + 3] + 1e-3 and b[k] <= a[k + 3] + 1e-3 for k in range(3))


def _plan_normal(r: dict) -> tuple[float, float]:
    """An upright face's normal in plan, of unit length."""
    nx, ny = r["n_mean"][:2]
    n = math.hypot(nx, ny)
    return nx / n, ny / n


def rib_flanks(a: dict, b: dict) -> bool:
    """Faces a and b are a crush rib's two flanks: flat, upright, alike, and side by side the
    rib's whole length; they meet in its crest and lean apart from it (a ridge, not a groove), at
    the crest angle of a triangle as wide at its foot as the rib and as tall as the rib is high,
    or up to RIB_SINK taller. Together they stand no further out than the rib is high and are no
    wider than it is wide. An upright fin's sides are parallel: no crest, so no flanks."""
    rw, _, rh = P.CLOSURE_RIB
    if (a["i"] == b["i"] or any(r["type"] != "PLANE" or r["class"] != "wall" for r in (a, b))
            or abs(a["area"] - b["area"]) > 1e-3 or any(abs(a["bbox"][k] - b["bbox"][k]) > 1e-3 for k in (2, 5))):
        return False
    u = _union(a, b)
    out, wide = sorted(_extents(u)[:2])
    if out > rh + 1e-3 or wide > rw + 1e-3 or not _touch(a["bbox"], b["bbox"]):
        return False
    na, nb = (_plan_normal(r) for r in (a, b))
    ca, cb = (((r["bbox"][0] + r["bbox"][3]) / 2, (r["bbox"][1] + r["bbox"][4]) / 2) for r in (a, b))
    apart = (ca[0] - cb[0]) * (na[0] - nb[0]) + (ca[1] - cb[1]) * (na[1] - nb[1]) > 0
    half = 90.0 - math.degrees(math.acos(max(-1.0, min(1.0, na[0] * nb[0] + na[1] * nb[1])))) / 2   # half the crest's angle
    blunt, sharp = (math.degrees(math.atan2(rw / 2, high)) for high in (rh, rh + RIB_SINK))
    return apart and sharp - 0.5 <= half <= blunt + 0.5


def _rib_pairs(out: dict, box, grow: float) -> list[list[float]]:
    """The box round each crush rib whose two flanks meet `box` grown by `grow`."""
    walls = [r for r in _faces_in(out, box, grow) if r["type"] == "PLANE" and r["class"] == "wall"]
    return [_union(a, b) for k, a in enumerate(walls) for b in walls[k + 1:] if rib_flanks(a, b)]


@rule("CRUSH_RIB", ("small_face", "thin_wall"),
      "a crush rib (CLOSURE_RIB): a ridge 0.8 wide and 0.2 high up a wall, which the fit squeezes so a peg or a liner "
      "holds without glue. It is a bump on the wall's own line; filing it sets the fit. Its two flanks, its two ends, "
      "and its crest where the raster reads it as a thin wall: one whose sides are the two flanks and nothing else")
def crush_rib(name, f, out):
    if f["kind"] == "thin_wall":
        sides = sorted({i for _, i, *_ in f["sides"]})
        return len(sides) == 2 and rib_flanks(*(out["faces"][i] for i in sides))
    if f["class"] == "wall":
        return any(rib_flanks(f, g) for g in _faces_in(out, tuple(f["bbox"]), 0.01))
    end = f["type"] == "PLANE" and f["class"] in ("up", "ceiling") and min(_extents(f["bbox"])) <= 1e-3
    return end and any(_inside(f["bbox"], rib, 1e-3) and (abs(f["bbox"][2] - rib[2]) <= 1e-3 or abs(f["bbox"][5] - rib[5]) <= 1e-3)
                       for rib in _rib_pairs(out, tuple(f["bbox"]), 0.01))


def slope_run(f: dict, out: dict) -> str | None:
    """Which end of a slope a thin wall is, read off its sides (the faces its outline is cut from, layer by layer).

    "start": in every layer a face leaning out at 45 degrees as it rises runs the wall's whole length (no pixel of the
    wall lies further from it than a wall is wide), no side of it faces up or hangs past 45 degrees, and such a face
    goes on above the wall. The wall is that slope's first layers: it gains a line every two layers.
    "end": the same turned over. A face of 45 degrees or flatter, facing up, runs its whole length in every layer, no
    side faces down, and such a face comes from below the wall, where it is full width.
    None: neither. A wall whose sides are upright is a fin, whatever slope lies beside its foot; a ridge whose
    slopes start at its own foot is a ridge, not the end of a slope."""
    z0, z1 = f["z"]
    tilted = {(i, nz) for _, i, _, _, nz in f["sides"] if abs(nz) > PC.UPRIGHT}
    rising, falling = f["off_slope_mm"]["rising"], f["off_slope_mm"]["falling"]
    if (rising is not None and rising <= PC.THIN_WALL and all(-SQ - 0.01 <= nz < 0 for _, nz in tilted)
            and any(out["faces"][i]["bbox"][5] > z1 + 1e-3 for i, nz in tilted if nz <= -PC.SLOPE_45)):
        return "start"
    if (falling is not None and falling <= PC.THIN_WALL and all(nz > 0 for _, nz in tilted)
            and any(out["faces"][i]["bbox"][2] < z0 - 1e-3 for i, nz in tilted if nz >= PC.SLOPE_45)):
        return "end"
    return None


@rule("SLOPE_FEATHER", ("thin_wall",),
      "the first or last layers of a 45 degree slope, chamfer or lead-in, read off the wall's own sides: the slope runs "
      "its whole length in every layer and goes on past it to full width, so it gains a line every two layers. The first "
      "layers lie on material; a wall with upright sides is a fin, and stands")
def slope_feather(name, f, out):
    run = slope_run(f, out)
    return run == "end" or (run == "start" and set(f["under"]) <= {"supported"})


@rule("BRIDGE_START", ("thin_wall",),
      "the first lines of a bridge that a 45 degree slope starts from (the flat roof of a bore or slot, a slab's lower "
      "edge): one line laid across air, held at both ends and no longer than BRIDGE_MAX, and each layer after it lies "
      "half a line out on the last. Read off the wall's sides as SLOPE_FEATHER is; a bridged bar with upright sides stands")
def bridge_start(name, f, out):
    return slope_run(f, out) == "start" and "bridged" in f["under"] and set(f["under"]) <= {"supported", "bridged"}


def corner_tip(degrees: float) -> float:
    """How far the tip of an outside corner lies from material two lines wide: what a disc
    THIN_WALL across, pushed into the corner, cannot reach."""
    return PC.THIN_WALL / 2 * (1 / math.sin(math.radians(degrees) / 2) - 1)


@rule("ACUTE_EDGE", ("thin_wall",),
      "the tip of an outside corner of 60 degrees or more, and nothing but that tip: the nozzle rounds it off as it turns "
      "the corner, one line from material two lines wide. A corner sharper than that is a fin, and stands")
def acute_edge(name, f, out):
    deg = f["corner_deg"]
    return (deg is not None and deg >= SHARPEST - 0.5 and f["out_mm"] is not None
            and f["out_mm"] <= corner_tip(min(deg, 180.0)) + RASTER + 1e-6)    # a pixel's worth of room for the raster


def check_shape(shape, screws=()) -> dict:
    """check_part for a shape that already stands on the bed (z up, on z = 0), with its screws
    given in that frame: the cases the rules are shown on."""
    def same(q):
        return tuple(q)
    shape.fasteners = list(screws)
    return json.loads(json.dumps(PC.check_part("case", shape, prov=False, bed=shape, fwd=same, back=same), default=str))


def where(f: dict) -> tuple[list[float], list[float]]:
    """(a finding's z range, its box in plan), on the bed."""
    if f["kind"] in ("face", "small_face"):
        b = f["bbox"]
        return [b[2], b[5]], [b[0], b[1], b[3], b[4]]
    if f["kind"] == "first_layer":
        return [0.0, PC.LAYER], f["bed_xy"]
    return ([round(f["z_top"] - f["thickness"], 2), f["z_top"]] if f["kind"] == "sheet" else f["z"]), f["bbox_bed"]


def main() -> None:
    import argparse
    import assembly as A
    ap = argparse.ArgumentParser()
    ap.add_argument("--parts", default="")
    ap.add_argument("--out", default="")
    a = ap.parse_args()
    want = set(a.parts.split(",")) if a.parts else None
    report = {}
    printed = A.printed_parts()
    screws = screws_of(printed)
    for n, p in printed.items():
        if want and n not in want:
            continue
        out = checked(n, p, screws)
        stands, named = judge(n, out)
        by: dict[str, int] = {}
        for _, r in named:
            by[r] = by.get(r, 0) + 1
        print(f"{n:22s} stands={len(stands)} accepted={dict(sorted(by.items()))}", flush=True)
        for f in stands:
            print("    " + describe(f))
        report[n] = {"stands": [{"kind": f["kind"], "z_bed": where(f)[0], "box_bed": where(f)[1], "what": describe(f)} for f in stands],
                     "accepted": dict(sorted(by.items()))}
    if a.out:
        Path(a.out).write_text(json.dumps(report, indent=1))
    sys.exit(1 if any(r["stands"] for r in report.values()) else 0)


if __name__ == "__main__":
    main()
