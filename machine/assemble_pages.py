"""Assemble the public site's /build/ folder from the machine releases' build guides.

    site/build/v<X.Y>/            each machine release's guide, unpacked from its mad-build-guide-v<X.Y>.zip
    site/build/v<X.Y>/versions.json   { latest, versions: [{ id, path }] }, paths relative to that copy: the
                                  guide's version picker and its "not the latest" banner (guide/static/guide.js)
    site/build/versions.json      { latest, versions: [{ id, path, publishedAt }] }, newest first
    site/build/index.html         redirects to the latest release, keeping the page and anchor
    site/build/preview/           the guide built from main, when given: marked on every page as not a release

Each guide is built once, when its machine-v* tag is pushed (pages.yml, release-machine), so a change to the
generator or the model never changes a published guide; a deploy only re-assembles what was released.

    python machine/assemble_pages.py --out site/build [--preview DIR]          # from GitHub (gh, GH_TOKEN)
    python machine/assemble_pages.py --out /tmp/build --zip-dir /tmp/zips      # local dry run

With --zip-dir the releases are read from mad-build-guide-v*.zip files in that folder instead of GitHub.
With no release, /build/ is the preview; with neither, a page that says no guide is released yet.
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
import zipfile
from dataclasses import dataclass
from html import escape
from pathlib import Path

REPO = os.environ.get("GITHUB_REPOSITORY", "RileyMcCarthy/MaD")
TAG = "machine-"
ZIP = re.compile(r"^mad-build-guide-(v\d+(?:\.\d+)*)\.zip$")


@dataclass
class Release:
    version: str               # v0.1
    published_at: str | None
    zip: Path


def zip_name(version: str) -> str:
    return f"mad-build-guide-{version}.zip"


def version_key(version: str) -> tuple[int, ...]:
    return tuple(int(p) for p in version.removeprefix("v").split("."))


def releases_from_github(work: Path) -> list[Release]:
    run = subprocess.run(["gh", "api", "--paginate", "--slurp", f"repos/{REPO}/releases?per_page=100"],
                         capture_output=True, text=True, check=True)
    out = []
    for r in (r for page in json.loads(run.stdout) for r in page):
        if r["draft"] or r["prerelease"] or not r["tag_name"].startswith(TAG):
            continue
        version = r["tag_name"].removeprefix(TAG)
        if not any(a["name"] == zip_name(version) for a in r["assets"]):
            continue
        subprocess.run(["gh", "release", "download", r["tag_name"], "-R", REPO, "-p", zip_name(version),
                        "-D", str(work), "--clobber"], check=True)
        out.append(Release(version, r["published_at"], work / zip_name(version)))
    return out


def releases_from_dir(folder: Path) -> list[Release]:
    return [Release(m.group(1), None, folder / m.group(0))
            for m in (ZIP.match(p.name) for p in sorted(folder.iterdir())) if m]


def redirect_page(target: str, label: str) -> str:
    """/build/'s entry page: straight on to the guide it names, same page and anchor."""
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Build your own MaD</title>
<script>location.replace({json.dumps(target)} + location.search + location.hash);</script>
<noscript><meta http-equiv="refresh" content="0; url={escape(target)}"></noscript>
</head>
<body style="font-family:system-ui,sans-serif">
<p>Opening the build guide for {escape(label)}… <a href="{escape(target)}">continue</a></p>
</body>
</html>
"""


def none_page() -> str:
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Build your own MaD</title>
</head>
<body style="font-family:system-ui,sans-serif;max-width:40em;margin:3em auto;line-height:1.5">
<h1>Build your own MaD</h1>
<p>No build guide is released yet. Each part of the machine has its own releases meanwhile:
<a href="https://github.com/{REPO}/releases">the project's releases</a>.</p>
</body>
</html>
"""


def unpack(zip_path: Path, folder: Path) -> None:
    folder.mkdir(parents=True)
    with zipfile.ZipFile(zip_path) as z:
        z.extractall(folder)


def assemble(out: Path, releases: list[Release], preview: Path | None, log=print) -> None:
    releases = sorted(releases, key=lambda r: version_key(r.version), reverse=True)
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    for r in releases:
        unpack(r.zip, out / r.version)
        log(f"[assemble] build/{r.version}/ <- {r.zip.name}")
    if preview is not None:
        shutil.copytree(preview, out / "preview")
        log(f"[assemble] build/preview/ <- {preview}")
    if not releases:
        (out / "index.html").write_text(redirect_page("preview/", "the preview from main") if preview else none_page())
        log("[assemble] no machine release: /build/ " + ("opens the preview" if preview else "says none is released"))
        return
    latest = releases[0].version
    for r in releases:
        mine = {"latest": latest, "versions": [{"id": o.version, "path": f"../{o.version}/"} for o in releases]}
        (out / r.version / "versions.json").write_text(json.dumps(mine, indent=1))
    top = {"latest": latest, "versions": [{"id": r.version, "path": f"{r.version}/", "publishedAt": r.published_at}
                                          for r in releases]}
    (out / "versions.json").write_text(json.dumps(top, indent=1))
    (out / "index.html").write_text(redirect_page(f"{latest}/", f"machine {latest}"))
    log(f"[assemble] latest machine {latest}; {len(releases)} release(s)")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", type=Path, required=True, help="the folder to (re)create as the site's /build/")
    ap.add_argument("--zip-dir", type=Path, help="read the releases from this folder instead of GitHub")
    ap.add_argument("--preview", type=Path, help="the guide built from main (a site folder), served at /build/preview/")
    args = ap.parse_args()
    if args.preview is not None and not (args.preview / "index.html").exists():
        sys.exit(f"{args.preview} holds no index.html: not a built guide")
    with tempfile.TemporaryDirectory() as work:
        releases = releases_from_dir(args.zip_dir) if args.zip_dir else releases_from_github(Path(work))
        assemble(args.out.resolve(), releases, args.preview)


if __name__ == "__main__":
    main()
