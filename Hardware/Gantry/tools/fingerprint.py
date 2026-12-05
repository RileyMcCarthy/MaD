"""What the machine is, as numbers: the record a change to the code must not alter by accident.

    .venv/bin/python tools/fingerprint.py out/fingerprint.json            # write today's record
    .venv/bin/python tools/fingerprint.py --against before.json           # compare; exit 1 on any difference
    .venv/bin/python tools/fingerprint.py --against before.json --allow allowed.json

The record holds the layout, every part standing in the machine (carriage at mid-travel), every
print, every cable and every screw. A part is its volume, bounding box, centre of mass and face
count, so two builds of the same shape agree and any real change shows. A part that kept its
shape under a new name is reported as a rename, not as one part lost and one gained.

`--allow` names the differences that are meant: a JSON object {"changed": [names], "removed":
[names], "added": [names], "layout": [fields]}. Anything else that differs fails.
"""

import argparse
import json
import sys
from dataclasses import asdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from build123d import CenterOf  # noqa: E402

import assembly as A   # noqa: E402
import parts           # noqa: E402

LENGTH_TOL = 2e-3      # mm: coordinates and box corners
VOLUME_TOL = 1e-5      # relative, with a 0.02 mm3 floor


def _shape(p) -> dict:
    bb = p.bounding_box()
    c = p.center(CenterOf.MASS)
    return {
        "volume": round(p.volume, 4),
        "box": [round(v, 4) for v in (bb.min.X, bb.min.Y, bb.min.Z, bb.max.X, bb.max.Y, bb.max.Z)],
        "centre": [round(v, 4) for v in (c.X, c.Y, c.Z)],
        "faces": len(p.faces()),
        "solids": len(p.solids()),
    }


def _screw(f) -> dict:
    d = asdict(f)
    return {k: (list(v) if isinstance(v, tuple) else v) for k, v in d.items()}


def record() -> dict:
    L = A.layout()
    cz = (L.soft_lo + L.soft_hi) / 2
    statics = A.static_parts(L)
    standing = A.full(cz, hardware=False, cables=False)
    prints = A.printed_parts()
    screws = sorted((_screw(f) for f in A.static_fasteners(statics) + A.moving_fasteners(cz)),
                    key=lambda s: (s["size"], s["length"], s["head"], s["dir"]))
    return {
        "layout": {k: round(v, 4) for k, v in asdict(L).items() if isinstance(v, (int, float))},
        "standing": {k: _shape(v) for k, v in sorted(standing.items())},
        "prints": {k: _shape(A.on_bed(k, v)) for k, v in sorted(prints.items())},
        "cables": {k: _shape(v) for k, v in sorted(A.harness_parts(L).items())},
        "kind": dict(sorted(parts.KIND.items())),
        "qty": dict(sorted(parts.QTY.items())),
        "print_up": {k: list(v) if isinstance(v, tuple) else v for k, v in sorted(parts.PRINT_UP.items())},
        "screws": screws,
    }


def _same_shape(a: dict, b: dict) -> bool:
    if a["faces"] != b["faces"] or a["solids"] != b["solids"]:
        return False
    if abs(a["volume"] - b["volume"]) > max(0.02, VOLUME_TOL * abs(a["volume"])):
        return False
    return all(abs(x - y) <= LENGTH_TOL for x, y in zip(a["box"] + a["centre"], b["box"] + b["centre"]))


def _how(a: dict, b: dict) -> str:
    out = []
    if a["volume"] != b["volume"]:
        out.append(f"volume {a['volume']} -> {b['volume']}")
    if any(abs(x - y) > LENGTH_TOL for x, y in zip(a["box"], b["box"])):
        out.append(f"box {a['box']} -> {b['box']}")
    if a["faces"] != b["faces"]:
        out.append(f"faces {a['faces']} -> {b['faces']}")
    if a["solids"] != b["solids"]:
        out.append(f"solids {a['solids']} -> {b['solids']}")
    return "; ".join(out) or "centre of mass moved"


def _compare_shapes(group: str, before: dict, after: dict) -> list[tuple[str, str, str]]:
    """(kind, name, text) for every difference: kind is changed, removed, added or renamed."""
    out = []
    gone = {k: v for k, v in before.items() if k not in after}
    new = {k: v for k, v in after.items() if k not in before}
    for k in sorted(set(before) & set(after)):
        if not _same_shape(before[k], after[k]):
            out.append(("changed", k, f"{group} {k}: {_how(before[k], after[k])}"))
    for k, v in sorted(gone.items()):
        twin = next((n for n, w in new.items() if _same_shape(v, w)), None)
        if twin:
            del new[twin]
            out.append(("renamed", k, f"{group} {k} is now {twin} (same shape)"))
        else:
            out.append(("removed", k, f"{group} {k} is gone"))
    out += [("added", k, f"{group} {k} is new") for k in sorted(new)]
    return out


def compare(before: dict, after: dict) -> list[tuple[str, str, str]]:
    out = []
    for k in sorted(set(before["layout"]) | set(after["layout"])):
        a, b = before["layout"].get(k), after["layout"].get(k)
        if a is None or b is None or abs(a - b) > LENGTH_TOL:
            out.append(("layout", k, f"layout {k}: {a} -> {b}"))
    for group in ("standing", "prints", "cables"):
        out += _compare_shapes(group, before[group], after[group])
    for table in ("kind", "qty", "print_up"):
        for k in sorted(set(before[table]) | set(after[table])):
            a, b = before[table].get(k), after[table].get(k)
            if a != b:
                out.append(("changed" if a is not None and b is not None else ("removed" if b is None else "added"),
                            k, f"{table} {k}: {a} -> {b}"))
    key = lambda s: json.dumps(s, sort_keys=True)   # noqa: E731
    a, b = {key(s) for s in before["screws"]}, {key(s) for s in after["screws"]}
    out += [("screw", "-", f"screw gone: {s}") for s in sorted(a - b)]
    out += [("screw", "+", f"screw new: {s}") for s in sorted(b - a)]
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("out", nargs="?", help="write today's record to this JSON file")
    ap.add_argument("--against", help="compare today's machine with this earlier record")
    ap.add_argument("--allow", help="JSON file naming the differences that are meant")
    args = ap.parse_args()
    today = record()
    if args.out:
        Path(args.out).write_text(json.dumps(today, indent=1))
        print(f"{args.out}: {len(today['standing'])} standing parts, {len(today['prints'])} prints, "
              f"{len(today['cables'])} cables, {len(today['screws'])} screws")
    if not args.against:
        return 0
    allow = json.loads(Path(args.allow).read_text()) if args.allow else {}
    meant = {(kind, name) for kind in ("changed", "removed", "added", "layout") for name in allow.get(kind, [])}
    diffs = compare(json.loads(Path(args.against).read_text()), today)
    renames = [t for kind, _, t in diffs if kind == "renamed"]
    unmeant = [t for kind, name, t in diffs if kind != "renamed" and (kind, name) not in meant
               and not (kind == "screw" and allow.get("screws"))]
    for t in renames:
        print("renamed:", t)
    for t in unmeant:
        print("DIFFERENT:", t)
    print(f"{len(diffs)} differences: {len(renames)} renames, {len(diffs) - len(renames) - len(unmeant)} meant, "
          f"{len(unmeant)} not meant")
    return 1 if unmeant else 0


if __name__ == "__main__":
    sys.exit(main())
