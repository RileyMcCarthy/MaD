"""Assemble the public site's /build/ folder: the latest machine release's build guide.

    site/build/            the latest machine release's guide, unpacked from its mad-build-guide-v<X.Y>.zip
    site/build/preview/    the guide built from main, when given: marked on every page as not a release

The guide is built once, when its machine-v* tag is pushed (pages.yml, release-machine), so a change to the
generator or the model never changes the published guide; a deploy only unpacks what was released. Earlier
machine releases stay on GitHub, each with its guide as a zip; the site does not serve them.

    python machine/assemble_pages.py --out site/build [--preview DIR]          # from GitHub (gh, GH_TOKEN)
    python machine/assemble_pages.py --out /tmp/build --zip-dir /tmp/zips      # local dry run

With --zip-dir the release is the newest mad-build-guide-v*.zip in that folder instead of GitHub's.
With no release, /build/ opens the preview; with neither, a page that says no guide is released yet.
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
from html import escape
from pathlib import Path

REPO = os.environ.get("GITHUB_REPOSITORY", "RileyMcCarthy/MaD")
TAG = "machine-"
ZIP = re.compile(r"^mad-build-guide-(v\d+(?:\.\d+)*)\.zip$")
PREVIEW = "preview"


def zip_name(version: str) -> str:
    return f"mad-build-guide-{version}.zip"


def version_key(version: str) -> tuple[int, ...]:
    return tuple(int(p) for p in version.removeprefix("v").split("."))


def latest_from_github(work: Path) -> Path | None:
    """The guide zip of the newest published machine release that carries one, downloaded into `work`."""
    run = subprocess.run(["gh", "api", "--paginate", "--slurp", f"repos/{REPO}/releases?per_page=100"],
                         capture_output=True, text=True, check=True)
    versions = [r["tag_name"].removeprefix(TAG) for page in json.loads(run.stdout) for r in page
                if r["tag_name"].startswith(TAG) and not r["draft"] and not r["prerelease"]
                and any(a["name"] == zip_name(r["tag_name"].removeprefix(TAG)) for a in r["assets"])]
    if not versions:
        return None
    latest = max(versions, key=version_key)
    subprocess.run(["gh", "release", "download", TAG + latest, "-R", REPO, "-p", zip_name(latest),
                    "-D", str(work), "--clobber"], check=True)
    return work / zip_name(latest)


def latest_from_dir(folder: Path) -> Path | None:
    """The newest mad-build-guide-v*.zip in `folder`."""
    found = {m.group(1): p for p in folder.iterdir() if (m := ZIP.match(p.name))}
    return found[max(found, key=version_key)] if found else None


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


def assemble(out: Path, guide: Path | None, preview: Path | None, log=print) -> None:
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    if guide is not None:
        with zipfile.ZipFile(guide) as z:
            z.extractall(out)
        if not (out / "index.html").exists():
            sys.exit(f"{guide.name} holds no index.html: not a built guide")
        if (out / PREVIEW).exists():
            sys.exit(f"{guide.name} holds a {PREVIEW}/ folder, which is where the site serves main's preview")
        log(f"[assemble] build/ <- {guide.name}")
    elif preview is not None:
        (out / "index.html").write_text(redirect_page(f"{PREVIEW}/", "the preview from main"))
        log("[assemble] no machine release: /build/ opens the preview")
    else:
        (out / "index.html").write_text(none_page())
        log("[assemble] no machine release: /build/ says none is released")
    if preview is not None:
        shutil.copytree(preview, out / PREVIEW)
        log(f"[assemble] build/{PREVIEW}/ <- {preview}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", type=Path, required=True, help="the folder to (re)create as the site's /build/")
    ap.add_argument("--zip-dir", type=Path, help="read the release from this folder instead of GitHub")
    ap.add_argument("--preview", type=Path, help="the guide built from main (a site folder), served at /build/preview/")
    args = ap.parse_args()
    if args.preview is not None and not (args.preview / "index.html").exists():
        sys.exit(f"{args.preview} holds no index.html: not a built guide")
    with tempfile.TemporaryDirectory() as work:
        guide = latest_from_dir(args.zip_dir) if args.zip_dir else latest_from_github(Path(work))
        assemble(args.out.resolve(), guide, args.preview)


if __name__ == "__main__":
    main()
