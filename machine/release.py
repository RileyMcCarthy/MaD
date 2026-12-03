"""A machine release: check machine.yml's pins, resolve them for the build guide, and write the release notes.

    python machine/release.py check [--tag machine-vX.Y]   every pinned release exists and the pair talks
    python machine/release.py resolve --out DIR            DIR/machine.json (the guide's manifest) and
                                                           DIR/facts/ (the frame release's facts.json, guide.glb)
    python machine/release.py notes --out FILE              the release notes: what changed since the last one

check fails when a pinned tag has no published release, a tag has the wrong prefix for its section, the
frame release lacks the guide's inputs, or the firmware and MaD Control pinned speak different protocol
versions (protocol_version of Protocol/MaDProtocol.yaml at each tag, the value both were generated
from). With --tag it also fails when machine.yml's version is not that tag's.

Reads releases with the gh CLI (GH_TOKEN in CI) and tags with git, so run it in a clone with its tags.
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import subprocess
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
MANIFEST = Path(__file__).resolve().parent / "machine.yml"
REPO = os.environ.get("GITHUB_REPOSITORY", "RileyMcCarthy/MaD")
TAG = "machine-"
PREFIXES = {"boards": ("boards-v", "hardware-v"), "frame": ("frame-v",), "firmware": ("firmware-v",),
            "madcontrol": ("madcontrol-v",)}
NAMES = {"boards": "Boards", "frame": "Frame", "firmware": "Firmware", "madcontrol": "MaD Control"}
FRAME_INPUTS = ("facts.json", "guide.glb")
PROTOCOL = re.compile(r"^protocol_version:\s*(\d+)\s*$", re.M)


def site() -> str:
    owner, name = REPO.split("/")
    return f"https://{owner.lower()}.github.io/{name}/build/"


def load(path: Path = MANIFEST) -> dict:
    return yaml.safe_load(path.read_text())


def version_key(version: str) -> tuple[int, ...]:
    return tuple(int(p) for p in version.removeprefix("v").split("."))


def gh_json(path: str) -> dict | list | None:
    """GET a GitHub API path; None when it is not found."""
    run = subprocess.run(["gh", "api", "-H", "Accept: application/vnd.github+json", path],
                         capture_output=True, text=True)
    if run.returncode != 0:
        if "Not Found" in run.stderr or "HTTP 404" in run.stderr:
            return None
        sys.exit(f"gh api {path}: {run.stderr.strip()}")
    return json.loads(run.stdout)


def release(tag: str) -> dict | None:
    return gh_json(f"repos/{REPO}/releases/tags/{tag}")


def machine_releases() -> list[dict]:
    """Every published machine release, newest first."""
    pages = subprocess.run(["gh", "api", "--paginate", "--slurp", f"repos/{REPO}/releases?per_page=100"],
                           capture_output=True, text=True, check=True)
    out = [r for page in json.loads(pages.stdout) for r in page
           if r["tag_name"].startswith(TAG) and not r["draft"] and not r["prerelease"]]
    return sorted(out, key=lambda r: version_key(r["tag_name"].removeprefix(TAG)), reverse=True)


def protocol_at(tag: str) -> int | None:
    run = subprocess.run(["git", "show", f"{tag}:Protocol/MaDProtocol.yaml"], cwd=ROOT, capture_output=True, text=True)
    m = PROTOCOL.search(run.stdout) if run.returncode == 0 else None
    return int(m.group(1)) if m else None


def manifest_at(tag: str) -> dict | None:
    run = subprocess.run(["git", "show", f"{tag}:machine/machine.yml"], cwd=ROOT, capture_output=True, text=True)
    return yaml.safe_load(run.stdout) if run.returncode == 0 else None


# --- check ---------------------------------------------------------------------------------------
def check(m: dict, tag: str | None) -> list[str]:
    errors = []
    if tag is not None and tag != TAG + m["version"]:
        errors.append(f"machine.yml says version {m['version']}, but the tag is {tag}")
    if set(m["sections"]) != set(PREFIXES):
        errors.append(f"machine.yml pins {sorted(m['sections'])}; it must pin exactly {sorted(PREFIXES)}")
    for section, t in m["sections"].items():
        if not t.startswith(PREFIXES.get(section, ())):
            errors.append(f"{section}: {t} is not a {' or '.join(p + '*' for p in PREFIXES.get(section, ()))} tag")
            continue
        r = release(t)
        if r is None:
            errors.append(f"{section}: no published release {t}")
            continue
        if r["draft"] or r["prerelease"]:
            errors.append(f"{section}: {t} is a draft or a pre-release")
        names = {a["name"] for a in r["assets"]}
        if section == "frame" and (missing := [n for n in FRAME_INPUTS if n not in names]):
            errors.append(f"frame: {t} lacks {', '.join(missing)} (the build guide's inputs)")
        print(f"{NAMES[section]:12} {t:20} {r['published_at'][:10]}  {len(names)} files")
    fw, app = m["sections"].get("firmware", ""), m["sections"].get("madcontrol", "")
    p_fw, p_app = protocol_at(fw), protocol_at(app)
    if p_fw is None or p_app is None:
        errors.append(f"no protocol_version in Protocol/MaDProtocol.yaml at {fw if p_fw is None else app}")
    elif p_fw != p_app:
        errors.append(f"{fw} speaks protocol {p_fw} and {app} speaks {p_app}: MaD Control drives only firmware "
                      "on its own protocol, so pin a pair that matches")
    else:
        print(f"{fw} and {app} both speak protocol {p_fw}")
    return errors


# --- resolve -------------------------------------------------------------------------------------
def resolve(m: dict, out: Path) -> None:
    """The guide's manifest (guide/build.py) for these pins, and the frame release's guide inputs."""
    sections = {}
    for section, t in m["sections"].items():
        r = release(t)
        if r is None:
            sys.exit(f"{section}: no published release {t}")
        sections[section] = {"tag": t, "date": r["published_at"][:10], "url": r["html_url"],
                             "assets": {a["name"]: a["browser_download_url"] for a in r["assets"]}}
    out.mkdir(parents=True, exist_ok=True)
    guide = {"machine": TAG + m["version"], "date": datetime.datetime.now(datetime.timezone.utc).date().isoformat(),
             "sections": sections, "pcb_projects": {k: v for k, v in (m.get("pcb_projects") or {}).items() if v},
             "makerworld": m.get("makerworld") or ""}
    (out / "machine.json").write_text(json.dumps(guide, indent=1))
    pattern = [a for n in FRAME_INPUTS for a in ("-p", n)]
    subprocess.run(["gh", "release", "download", m["sections"]["frame"], "-R", REPO, *pattern,
                    "-D", str(out / "facts"), "--clobber"], check=True)
    print(out / "machine.json")


# --- notes ---------------------------------------------------------------------------------------
def notes(m: dict) -> str:
    version = m["version"]
    url = f"{site()}{version}/"
    earlier = [r for r in machine_releases() if version_key(r["tag_name"].removeprefix(TAG)) < version_key(version)]
    prev_tag = earlier[0]["tag_name"] if earlier else None
    prev = manifest_at(prev_tag) if prev_tag else None
    lines = [f"The build guide for machine **{version}**: {url}", "",
             f"({site()} always opens the latest machine release; every release stays at its own address.)", "",
             "| Section | This release |" + (f" {prev_tag.removeprefix(TAG)} |" if prev else ""),
             "|---|---|" + ("---|" if prev else "")]
    changed = []
    for section, t in m["sections"].items():
        link = f"[{t}](https://github.com/{REPO}/releases/tag/{t})"
        if not prev:
            lines.append(f"| {NAMES[section]} | {link} |")
            continue
        old = prev["sections"].get(section, "")
        same = old == t
        lines.append(f"| {NAMES[section]} | {link}{'' if same else ' (new)'} | {old or 'not pinned'} |")
        if not same and old:
            changed.append(f"- **{NAMES[section]}**: {old} to {t}. What changed: the release notes of "
                           f"{link}; every commit: https://github.com/{REPO}/compare/{old}...{t}")
    lines.append("")
    if not prev:
        lines += ["The first machine release.", ""]
    elif changed:
        lines += [f"## Changed since {prev_tag.removeprefix(TAG)}", "", *changed, "",
                  "A machine built to the earlier release keeps its own guide at "
                  f"{site()}{prev_tag.removeprefix(TAG)}/.", ""]
    else:
        lines += [f"No section changed since {prev_tag.removeprefix(TAG)}; the guide itself did.", ""]
    lines += ["The files attached here: the guide as a static site (unzip and open index.html), the manifest, "
              "and the order files of the reference and budget builds (Digi-Key cart upload, McMaster-Carr "
              "paste, the other sellers' links), the workshop list and the harness cut list.", ""]
    return "\n".join(lines)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("command", choices=("check", "resolve", "notes"))
    ap.add_argument("--manifest", type=Path, default=MANIFEST)
    ap.add_argument("--tag", help="the machine-v* tag being released")
    ap.add_argument("--out", type=Path)
    args = ap.parse_args()
    m = load(args.manifest)
    if args.command == "check":
        errors = check(m, args.tag)
        for e in errors:
            print(f"error: {e}", file=sys.stderr)
        sys.exit(1 if errors else 0)
    if args.out is None:
        ap.error(f"{args.command} needs --out")
    if args.command == "resolve":
        resolve(m, args.out)
    else:
        args.out.write_text(notes(m))


if __name__ == "__main__":
    main()
