"""The release tool's plate planning: what it hands Bambu Studio, checked without Bambu Studio."""

from pathlib import Path

import pytest

from tools import release as R


def test_every_batch_folder_lists_its_parts_and_each_file_exists():
    """Requirement 55 (one description per part)."""
    found = R.batches()
    assert [stem for stem, *_ in found] == [f"batch_{n}" for n in range(1, len(found) + 1)]
    for stem, title, folder, items in found:
        assert title.startswith("Batch "), (stem, title)
        assert items, f"{folder.name}/README.md lists no `name.stl` rows"
        for name, qty in items:
            assert qty >= 1
            assert (folder / f"{name}.stl").exists(), f"{folder.name} lists {name} but has no STL"


def _item(name, colour, x, y, qty=1):
    return (name, Path(f"/{name}.stl"), qty, (colour, x, y))


def test_a_plate_holds_one_colour_and_no_more_than_its_share_of_the_bed():
    """Requirements 18 (bed) and 33 (colour)."""
    items = [_item("big", "charcoal", 170, 170), _item("mid", "charcoal", 90, 60, qty=3),
             _item("knob", "light grey", 19, 19, qty=2)]
    plates = R.plates("Area", items)
    for p in plates:
        filaments = {f for o in p["objects"] for f in o["filaments"]}
        assert len(filaments) == 1, p
    grey = [p for p in plates if p["objects"][0]["filaments"] == [2]]
    assert len(grey) == 1 and grey[0]["plate_name"] == "Area (light grey)"
    assert sum(o["count"] for p in plates for o in p["objects"]) == 1 + 3 + 2
    size = {i[1]: i[3][1:] for i in items}
    for p in plates:
        area = sum((size[Path(o["path"])][0] + 6) * (size[Path(o["path"])][1] + 6) * o["count"] for o in p["objects"])
        assert area <= R.PLATE_FILL * R.BED ** 2


def test_a_part_too_big_for_the_bed_is_refused():
    """Requirement 18 (bed)."""
    with pytest.raises(SystemExit):
        R.plates("Area", [_item("huge", "charcoal", R.BED, 50)])


def test_the_projects_use_only_bambu_system_presets_with_the_house_settings():
    """Requirement 17 (no supports)."""
    assert R.PRINTER == "Bambu Lab P1S 0.4 nozzle"
    assert R.FILAMENT.startswith("Bambu PETG HF @BBL P1S")
    assert R.HOUSE == {"wall_loops": "4", "sparse_infill_density": "40%", "enable_support": "0",
                       "curr_bed_type": "Textured PEI Plate"}
