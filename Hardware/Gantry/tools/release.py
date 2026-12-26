"""Print files for every printed part, and Bambu Studio projects ready to print or post on MakerWorld.

    .venv/bin/python tools/release.py                 # everything into dist/
    .venv/bin/python tools/release.py --no-projects   # STL and STEP only (no Bambu Studio needed)

dist/
    parts/<name>.stl, .step     every printed part from today's design, in its print orientation
    bambu/kit.3mf               every part with its quantity, one plate per area of the machine
    bambu/batch_<n>.3mf         each released batch, from the files in its batch folder (what was released)

The projects are made by Bambu Studio's own command line, never written by hand: it loads the STLs on named
plates, arranges each plate, slices it (which proves every plate prints and records its time and filament), and
saves the project. They use only Bambu's system presets, as MakerWorld requires: the Bambu Lab P1S 0.4 nozzle,
0.20mm Standard @BBL X1C on the textured PEI plate, Bambu PETG HF, with the house settings (4 walls, 40 % infill,
no supports). A plate holds one colour, so no plate needs an AMS: charcoal for the parts, light grey for the parts
the renders draw as the accent (the grip knobs and the drip tray).

Bambu Studio is found from BAMBU_STUDIO (the executable), else the macOS install. Its system presets come from
the profiles folder inside that install.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

PRINTER = "Bambu Lab P1S 0.4 nozzle"
PROCESS = "0.20mm Standard @BBL X1C"
FILAMENT = "Bambu PETG HF @BBL P1S 0.4 nozzle"
HOUSE = {"wall_loops": "4", "sparse_infill_density": "40%", "enable_support": "0",
         "curr_bed_type": "Textured PEI Plate"}
COLOURS = {"charcoal": "#3A3A3C", "light grey": "#C5C7C4"}   # filament 1 and 2; light grey is RAL 7035, as rendered
BED = 256.0                      # the P1S's printable square
PLATE_FILL = 0.5                 # footprint area per plate, as a share of the bed: what the arranger packs with room
EDGE = 8.0                       # no part closer to the bed's edge than this (the arranger's own margin is less)
TITLE = "MaD tensile tester: printed frame parts"

AREAS = {"frame": "Frame", "grip": "Grips", "carriage": "Carriage", "drive": "Drive", "endstops": "Limit switches",
         "top": "Head", "electronics": "Electronics", "plinth": "Plinth", "console": "Console"}
BATCH_ROW = re.compile(r"^\| `(\w+)\.stl` \| (\d+) ")


def studio() -> Path:
    exe = Path(os.environ.get("BAMBU_STUDIO", "/Applications/BambuStudio.app/Contents/MacOS/BambuStudio"))
    if not exe.exists():
        sys.exit(f"Bambu Studio not found at {exe}: set BAMBU_STUDIO, or pass --no-projects")
    return exe


def profiles_dir(exe: Path) -> Path:
    for cand in (exe.parent.parent / "Resources" / "profiles" / "BBL",          # macOS app bundle
                 exe.parent / "resources" / "profiles" / "BBL",                  # extracted AppImage (AppRun beside it)
                 exe.parent.parent / "resources" / "profiles" / "BBL"):          # extracted AppImage (bin/ below it)
        if cand.is_dir():
            return cand
    sys.exit(f"no profiles/BBL folder beside {exe}")


def flat_presets(profiles: Path) -> dict[str, dict]:
    """The three system presets resolved through their `inherits` chains and `include`s, as the CLI loads them."""
    index: dict[tuple[str, str], dict] = {}
    for kind in ("machine", "process", "filament"):
        for f in (profiles / kind).glob("*.json"):
            d = json.loads(f.read_text())
            if "name" in d:
                index[(kind, d["name"])] = d

    def flat(kind: str, name: str) -> dict:
        d = index[(kind, name)]
        out = flat(kind, d["inherits"]) if d.get("inherits") else {}
        for inc in d.get("include", []):
            out.update({k: v for k, v in index[(kind, inc)].items() if k not in ("name", "instantiation")})
        out.update({k: v for k, v in d.items() if k != "include"})
        out["from"] = "system"
        return out

    machine = flat("machine", PRINTER)
    machine.pop("inherits", None)
    process = flat("process", PROCESS) | HOUSE
    return {"machine": machine, "process": process, "filament": flat("filament", FILAMENT)}


def colour(name: str) -> str:
    """A printed part's filament: light grey for the parts the renders draw as the accent, else charcoal."""
    import parts
    return "light grey" if parts.KIND.get(name) == "accent" else "charcoal"


def printed(L) -> dict[str, dict]:
    """Every printed part on the bed: {name: {"part", "area", "qty", "colour", "size"}}."""
    import assembly as A
    import parts
    info: dict[str, dict] = {}
    for m in parts.ALL_MODULES:
        area = AREAS[m.__name__.rsplit(".", 1)[-1]]
        for name, part in m.print_parts(L).items():
            p = A.on_bed(name, part)
            bb = p.bounding_box()
            info[name] = {"part": p, "area": area, "qty": parts.QTY.get(name, 1), "colour": colour(name),
                          "size": (bb.size.X, bb.size.Y, bb.size.Z)}
    return info


def export_parts(out: Path) -> dict[str, dict]:
    """Every printed part's STL and STEP on the bed; returns printed()'s record of each."""
    import assembly as A
    from build123d import export_step, export_stl
    info = printed(A.layout())
    out.mkdir(parents=True, exist_ok=True)
    for name, d in info.items():
        export_stl(d["part"], str(out / f"{name}.stl"), tolerance=0.01, angular_tolerance=0.1)
        export_step(d["part"], str(out / f"{name}.step"))
        x, y, z = d["size"]
        print(f"  {name:18s} {d['area']:15s} x{d['qty']}  {x:.0f} x {y:.0f} x {z:.0f}")
    return info


def plates(title: str, items: list[tuple[str, Path, int, tuple]]) -> list[dict]:
    """One colour per plate; within a colour, largest first onto the first plate with room (by footprint area)."""
    room = BED - 2 * EDGE
    out: list[dict] = []
    for colour in COLOURS:
        mine = sorted((i for i in items if i[3][0] == colour), key=lambda i: -i[3][1] * i[3][2])
        bins: list[tuple[float, list]] = []
        for name, path, qty, (_, x, y) in mine:
            if max(x, y) > room:
                sys.exit(f"{name} ({x:.0f} x {y:.0f}) does not fit the {BED:.0f} mm bed")
            for _ in range(qty):
                a = (x + 6) * (y + 6)
                for k, (used, objs) in enumerate(bins):
                    if used + a <= PLATE_FILL * BED * BED:
                        bins[k] = (used + a, objs + [(name, path)])
                        break
                else:
                    bins.append((a, [(name, path)]))
        for k, (_, objs) in enumerate(bins):
            count: dict[str, tuple[Path, int]] = {}
            for name, path in objs:
                count[name] = (path, count.get(name, (path, 0))[1] + 1)
            label = title if len(bins) == 1 else f"{title} {k + 1} of {len(bins)}"
            if colour != "charcoal":
                label += f" ({colour})"
            out.append({"plate_name": label, "need_arrange": True,
                        "objects": [{"path": str(p), "count": n, "filaments": [list(COLOURS).index(colour) + 1]}
                                    for p, n in count.values()]})
    return out


def kit_plates(info: dict[str, dict], parts_dir: Path) -> list[dict]:
    """kit.3mf's plates: every part of printed() with its quantity, one area of the machine after another."""
    by_area: dict[str, list] = {}
    for name, d in info.items():
        by_area.setdefault(d["area"], []).append((name, parts_dir / f"{name}.stl", d["qty"],
                                                  (d["colour"], d["size"][0], d["size"][1])))
    return [p for area, items in by_area.items() for p in plates(area, items)]


def batch_plates(title: str, folder: Path, items: list[tuple[str, int]], info: dict[str, dict]) -> list[dict]:
    """A released batch's plates, from the batch folder's own STLs: each part's footprint as it was released."""
    import trimesh
    loaded = []
    for name, qty in items:
        if name not in info:
            sys.exit(f"{name} is in {folder} but no longer a printed part")
        lo, hi = trimesh.load(folder / f"{name}.stl").bounds
        loaded.append((name, folder / f"{name}.stl", qty, (info[name]["colour"], hi[0] - lo[0], hi[1] - lo[1])))
    return plates(title.split(":", 1)[0], loaded)


def project(exe: Path, presets: dict, plate_list: list[dict], out: Path, title: str) -> dict:
    """Bambu Studio builds, arranges, slices and saves the project; returns its per-plate time and filament."""
    with tempfile.TemporaryDirectory() as tmp:
        t = Path(tmp)
        for kind in ("machine", "process"):
            (t / f"{kind}.json").write_text(json.dumps(presets[kind]))
        fils = []
        for k, colour in enumerate(COLOURS.values()):
            (t / f"filament_{k}.json").write_text(json.dumps(presets["filament"] | {"filament_colour": [colour]}))
            fils.append(str(t / f"filament_{k}.json"))
        (t / "assemble.json").write_text(json.dumps({"plates": plate_list}, indent=1))
        work = t / "out"
        cmd = [str(exe), "--load-settings", f"{t / 'machine.json'};{t / 'process.json'}",
               "--load-filaments", ";".join(fils), "--load-assemble-list", str(t / "assemble.json"),
               "--metadata-name", "Title", "--metadata-value", title,
               "--slice", "0", "--export-3mf", out.name, "--outputdir", str(work)]
        run = subprocess.run(cmd, capture_output=True, text=True)
        result = json.loads((work / "result.json").read_text()) if (work / "result.json").exists() else {}
        if run.returncode != 0 or result.get("return_code", -1) != 0:
            sys.exit(f"Bambu Studio failed on {out.name}: {result.get('error_string') or run.stdout[-2000:]}")
        out.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(work / out.name), out)
        return result


def summary(path: Path) -> list[str]:
    """Each plate's name, print time and filament, read back from the saved project."""
    import zipfile
    z = zipfile.ZipFile(path)
    names = re.findall(r'plater_name" value="([^"]*)"', z.read("Metadata/model_settings.config").decode())
    info = z.read("Metadata/slice_info.config").decode()
    rows = []
    for k, block in enumerate(re.findall(r"<plate>(.*?)</plate>", info, re.S)):
        sec = int(re.search(r'key="prediction" value="(\d+)"', block).group(1))
        grams = float(re.search(r'key="weight" value="([\d.]+)"', block).group(1))
        rows.append(f"| {k + 1} | {names[k] if k < len(names) else ''} | {sec // 3600} h {sec % 3600 // 60:02d} min | {grams:.0f} g |")
    return rows


def batches() -> list[tuple[str, str, Path, list[tuple[str, int]]]]:
    """The released batch folders, (file stem, title, folder, [(part, qty)]), read from each folder's README table.
    Batch 1 is print_now/."""
    folders = [ROOT / "print_now"] + sorted(ROOT.glob("print_batch_*"), key=lambda p: int(p.name.rsplit("_", 1)[1]))
    rows = []
    for n, folder in enumerate(folders, start=1):
        text = (folder / "README.md").read_text()
        head = text.splitlines()[0].lstrip("# ").strip()
        title = head if head.startswith("Batch") else f"Batch {n}: {head[0].lower()}{head[1:]}"
        items = [(m.group(1), int(m.group(2))) for line in text.splitlines() if (m := BATCH_ROW.match(line))]
        rows.append((f"batch_{n}", title, folder, items))
    return rows


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default=str(ROOT / "dist"))
    ap.add_argument("--no-projects", action="store_true", help="STL and STEP only")
    args = ap.parse_args()
    dist = Path(args.out)
    print("Printed parts:")
    info = export_parts(dist / "parts")
    if args.no_projects:
        return
    exe = studio()
    presets = flat_presets(profiles_dir(exe))
    lines = [f"# {TITLE}", "", f"Bambu Lab P1S, 0.4 nozzle, textured PEI plate. Bambu PETG HF, {PROCESS} with 4 walls, "
             "40 % infill, no supports. One colour per plate: charcoal (#3A3A3C) unless the plate says light grey.", ""]

    jobs = [("kit", f"{TITLE}: every part", kit_plates(info, dist / "parts"))]
    jobs += [(stem, title, batch_plates(title, folder, items, info)) for stem, title, folder, items in batches()]
    for stem, title, plate_list in jobs:
        path = dist / "bambu" / f"{stem}.3mf"
        print(f"{path.name}: {len(plate_list)} plates")
        project(exe, presets, plate_list, path, title)
        lines += [f"## {path.name}: {title}", "", "| Plate | Name | Time | PETG |", "|---|---|---|---|",
                  *summary(path), ""]
    (dist / "bambu" / "README.md").write_text("\n".join(lines))
    print((dist / "bambu" / "README.md").read_text())


if __name__ == "__main__":
    main()
