"""The order the machine is built in: 16 chapters of steps, one job each.

    .venv/bin/python -m buildorder                  # the outline: chapter, number, key, action
    .venv/bin/python -m guide.resolve --chapter KEY  # a chapter's steps with what each fits, from the model

    model.py        the dataclasses (Pick, Step, Chapter, Tool) and the pure functions over a build
    frame.py        chapters 1-3    (the cuts, skeleton, plinth and rail)
    drive.py        chapters 4-5    (drive, belt)
    loadtrain.py    chapters 6-8    (grips and load cell, head, limit switches)
    electronics.py  chapters 9-10   (the two rear bays and the controls)
    harness.py      chapters 11-13  (the drive side, the loops and host ports, power)
    finish.py       chapters 14-16  (first power, close it up, calibrate)

BUILD is the chapters in order. The README's "Assembly order", the guide's pages and 3D views, and the order the
reach tests assume (tools/accesscheck.py) are all read from it: a part is fitted where its step says, a screw,
nut or T-nut goes in at the one step whose Pick selects it, and a cable at the steps that make and lay it.

Front is the side the grips are on; left and right are as you face it. A step says left, right, front and back,
never a model axis.
"""

from __future__ import annotations

from functools import lru_cache

from buildorder import drive, electronics, finish, frame, harness, loadtrain, model
from buildorder.model import BELT, Chapter, Pick, Step, Tool

BUILD: tuple[Chapter, ...] = (*frame.CHAPTERS, *drive.CHAPTERS, *loadtrain.CHAPTERS, *electronics.CHAPTERS,
                              *harness.CHAPTERS, *finish.CHAPTERS)

# The tools a step can name (Step.tools). A step's screws imply their hex key (hardware.key): a step names a key
# only for work that puts no screw in (a grub, a screw started earlier), or where a plain key will not do.
HEX_KEYS = {1.5: "hex-1.5", 2.5: "hex-2.5", 3.0: "hex-3", 4.0: "hex-4"}      # across flats, mm -> its TOOLS id
TOOLS: dict[str, Tool] = {
    "hex-1.5": Tool("1.5 mm hex key"),
    "hex-2.5": Tool("2.5 mm hex key"),
    "hex-3": Tool("3 mm hex key"),
    "hex-4": Tool("4 mm hex key"),
    "hex-2": Tool("2 mm hex key"),
    "hex-4-long": Tool("4 mm hex key, long arm (60 mm or more)"),
    "hex-2.5-long": Tool("2.5 mm hex driver, straight, with a blade of 80 mm or more"),
    "ruler": Tool("Steel ruler, 300 mm"),
    "square": Tool("Engineer's square"),
    "calipers": Tool("Calipers"),
    "dial-indicator": Tool("Dial indicator on a stand"),
    "hacksaw": Tool("Hacksaw"),
    "file": Tool("Flat file"),
    "cut-off-disc": Tool("Rotary tool with an abrasive cut-off disc"),
    "drill-5.5": Tool("Drill with a 5.5 mm bit"),
    "countersink": Tool("90° countersink"),
    "drill-3.1": Tool("3.1 mm drill bit, turned by hand", record="drill_3_1"),
    "side-cutters": Tool("Side cutters"),
    "spanner": Tool("Small adjustable spanner"),
    "knife": Tool("Craft knife"),
    "masking-tape": Tool("Masking tape"),
    "wire-strippers": Tool("Wire strippers"),
    "screwdriver": Tool("Small screwdriver, for screw terminals"),
    "soldering-iron": Tool("Soldering iron and solder"),
    "heat-gun": Tool("Heat gun, for heat-shrink"),
    "crimper-contacts": Tool("Crimper for open-barrel contacts", record="crimper_contacts"),
    "crimper-terminals": Tool("Crimper for insulated terminals and butt splices", record="crimper_terminals"),
    "crimper-ferrule": Tool("Crimper for wire ferrules", record="crimper_ferrule"),
    "multimeter": Tool("Multimeter"),
    "clip-leads": Tool("Two clip leads"),
    "tuner": Tool("Phone with a tuner app"),
    "slow-motion": Tool("Phone that films slow motion"),
    "thermometer": Tool("Thermometer, contact or infrared"),
    "spring-scale": Tool("Spring scale or force gauge that reads 5 N"),
    "rail-jig": Tool("Rail jig", printed="rail_jig"),
    "align-gauge": Tool("Alignment gauge", printed="align_gauge"),
}

# The numbers a step's words take from the model: "{name}" in do, warn or done (guide.facts.fields fills them).
FIELDS: dict[str, str] = {
    "strip_cuts": "the six cover-strip pieces: where each goes and its length, mm",
    "strip_back_start": "where the back piece starts above the column's foot, mm",
    "strip_left_start": "where the lower left piece starts above the column's foot, mm",
    "rail_top_below": "the rail's top end below the column's top, mm",
    "gauge_gap": "the jaw tips apart with the alignment gauge in, mm",
    "roller_esd_lo": "the lower ESD switch's roller above the column's foot, mm",
    "roller_soft_lo": "the lower soft switch's roller above the column's foot, mm",
    "roller_soft_hi": "the upper soft switch's roller above the column's foot, mm",
    "roller_esd_hi": "the upper ESD switch's roller above the column's foot, mm",
}

# The sourcing records used before chapter 1: the filament the parts are printed from, and the drill no step names.
BEFORE: tuple[str, ...] = ("petg_charcoal", "petg_light", "drill_3_0")


@lru_cache(maxsize=None)
def steps() -> tuple[Step, ...]:
    """Every step, in order."""
    return model.steps(BUILD)


def step(key: str) -> Step:
    return model.step(BUILD, key)


def chapter_of(key: str) -> Chapter:
    """The chapter a step is in."""
    return model.chapter_of(BUILD, key)


@lru_cache(maxsize=None)
def rank(key: str) -> int:
    """A step's place in the whole build, from 0."""
    return model.rank(BUILD, key)


def number(key: str) -> str:
    """A step's place as a builder reads it: "5.14"."""
    return model.number(BUILD, key)


@lru_cache(maxsize=None)
def rides_on() -> dict[str, str]:
    """{part: the part it is fixed to before that one reaches the machine}."""
    return model.rides_on(BUILD)


def root(name: str) -> str:
    """The part a part reaches the machine on."""
    return model.root(BUILD, name)


def fitted_at(name: str) -> Step:
    """The step that fits a part."""
    return model.fitted_at(BUILD, name)


def mounted_at(name: str) -> Step:
    """The step that puts a part's root on the machine."""
    return model.mounted_at(BUILD, name)


@lru_cache(maxsize=None)
def machine_order() -> tuple[str, ...]:
    """The parts in the order they reach the machine (the belt is not in it)."""
    return model.machine_order(BUILD)


__all__ = ["BELT", "BUILD", "BEFORE", "FIELDS", "HEX_KEYS", "TOOLS", "Chapter", "Pick", "Step", "Tool", "chapter_of",
           "fitted_at", "machine_order", "mounted_at", "number", "rank", "rides_on", "root", "step", "steps"]
