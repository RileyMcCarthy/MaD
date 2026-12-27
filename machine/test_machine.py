"""The site's /build/ folder (assemble_pages.py) and a machine release's notes (release.py)."""

import zipfile
from pathlib import Path

import pytest

import assemble_pages as A
import release as R


def _guide_zip(folder: Path, version: str) -> Path:
    path = folder / A.zip_name(version)
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("index.html", f"guide {version}")
        z.writestr("assets/guide.json", "{}")
    return path


def _files(out: Path) -> set[str]:
    return {p.relative_to(out).as_posix() for p in out.rglob("*") if p.is_file()}


@pytest.fixture
def preview(tmp_path):
    folder = tmp_path / "main"
    folder.mkdir()
    (folder / "index.html").write_text("preview")
    return folder


def test_the_newest_zip_in_a_folder_is_the_release(tmp_path):
    for version in ("v0.9", "v0.10", "v0.2"):
        _guide_zip(tmp_path, version)
    (tmp_path / "mad-control-v9.9.9.zip").write_text("")
    assert A.latest_from_dir(tmp_path).name == "mad-build-guide-v0.10.zip"


def test_a_folder_with_no_guide_zip_has_no_release(tmp_path):
    assert A.latest_from_dir(tmp_path) is None


def test_build_is_the_latest_guide_itself_with_the_preview_under_it(tmp_path, preview):
    out = tmp_path / "build"
    (out / "v0.1").mkdir(parents=True)
    (out / "v0.1" / "index.html").write_text("an earlier deploy")
    A.assemble(out, _guide_zip(tmp_path, "v0.2"), preview, log=lambda _: None)
    assert _files(out) == {"index.html", "assets/guide.json", "preview/index.html"}
    assert (out / "index.html").read_text() == "guide v0.2"
    assert (out / "preview" / "index.html").read_text() == "preview"


def test_with_no_release_build_opens_the_preview(tmp_path, preview):
    out = tmp_path / "build"
    A.assemble(out, None, preview, log=lambda _: None)
    assert _files(out) == {"index.html", "preview/index.html"}
    assert 'location.replace("preview/"' in (out / "index.html").read_text()


def test_with_no_release_and_no_preview_build_says_none_is_released(tmp_path):
    out = tmp_path / "build"
    A.assemble(out, None, None, log=lambda _: None)
    assert _files(out) == {"index.html"}
    assert "No build guide is released yet" in (out / "index.html").read_text()


def test_a_guide_zip_with_a_preview_folder_is_refused(tmp_path, preview):
    path = _guide_zip(tmp_path, "v0.3")
    with zipfile.ZipFile(path, "a") as z:
        z.writestr("preview/index.html", "")
    with pytest.raises(SystemExit):
        A.assemble(tmp_path / "build", path, preview, log=lambda _: None)


MANIFEST = {"version": "v0.3", "sections": {"boards": "boards-v0.3", "frame": "frame-v0.3",
                                            "firmware": "firmware-v0.15", "madcontrol": "madcontrol-v0.4.3"}}
EARLIER = {"version": "v0.2", "sections": {"boards": "hardware-v0.2", "frame": "frame-v0.2",
                                           "firmware": "firmware-v0.15", "madcontrol": "madcontrol-v0.4.3"}}


def test_the_notes_link_the_one_guide_address_and_what_changed(monkeypatch):
    monkeypatch.setattr(R, "machine_releases", lambda: [{"tag_name": "machine-v0.3"}, {"tag_name": "machine-v0.2"}])
    monkeypatch.setattr(R, "manifest_at", lambda tag: EARLIER)
    text = R.notes(MANIFEST)
    assert f"The build guide: {R.site()} " in text
    assert "/build/v" not in text
    assert "## Changed since v0.2" in text
    assert "**Frame**: frame-v0.2 to frame-v0.3" in text and "**Firmware**" not in text


def test_the_first_machine_releases_notes_say_so(monkeypatch):
    monkeypatch.setattr(R, "machine_releases", lambda: [])
    text = R.notes(MANIFEST)
    assert "The first machine release." in text and "/build/v" not in text
