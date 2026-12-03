"""The README's "Assembly order" as steps, and the step that fits each part of the model.

steps() reads the README each time: the guide carries its words, never a copy. A step is a main
item of the list (its number and bold title); its sub-steps are the items under it, numbered
("5.1") or bulleted (then they have no number, only their bold lead-in, if any).

Where each part goes on is accesscheck's BUILD_ORDER (the README's order as data, held to the
README and to every screw by test_access). This module adds what that order does not place:

- the bench (step 1): BENCH names the parts each bench sub-step works on, for its 3D view;
- the electronics bays: BAYS names the parts each bay's bullet fits, for its 3D view;
- the belt, which the model draws apart from the parts (BELT_STEP);
- the cables: a run goes in at the first step after the bench whose words name it (W2 ...),
  every other run at the harness step;
- the screws, nuts and T-nuts: with the part that lists them, or on the bench (Fastener.bench).
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import vitamins_plinth as VP
from parts import plinth as PL
from tools import accesscheck as AC

GANTRY = Path(__file__).resolve().parent.parent
README = GANTRY / "README.md"
SECTION = "## Assembly order"

BENCH_STEP = "1"
HARNESS_TITLE = "Harness"
BELT_STEP = "5.6"              # "Feed one belt end up through the guard's front slot"

# The parts each bench sub-step works on (its bold lead-in -> part names): its 3D view shows them alone.
BENCH: dict[str, tuple[str, ...]] = {
    "Feet": tuple(f"{p}_{q}" for p in ("tray", "foot", "foot_pad") for q in PL.QUADS),
    "Rear-right tray, upside down": ("tray_rr",),
    "Ballast": ("ballast", "ballast_top", "xbeam"),
    "Motor": ("motor_plate", "motor", "drive_pulley"),
    "Encoder": ("encoder_plate", "encoder_ring", "encoder"),
    "Load cell": ("cell_plate", "load_cell", "lead_clamp"),
    "DS2 Addon": ("ds2_carrier", "board"),
    "Switches": tuple(f"{p}_{w}" for p in ("endstop", "switch") for w in ("esd_lo", "soft_lo", "soft_hi", "esd_hi")),
    "Carrier": ("rl_carrier", "dcdc_5v"),
    "Host adapters": ("usb_block", "usb_plate", "ctrl_adapter", "prop_plug"),
    "Lid nuts": tuple(f"lid_{q}" for q in PL.QUADS),
    "Rail": ("rail", "mgn_carriage"),
    "Rear corner bracket": (f"bracket_{VP.REAR}",),
}

# The parts each bay of the electronics step fits (its bold lead-in -> part names): its 3D view lights them in place.
BAYS: dict[str, tuple[str, ...]] = {
    "Rear-left bay": ("edge_board", "p2_module", "prop_plug", "rl_carrier", "dcdc_5v", "usb_block", "usb_plate",
                      "ctrl_adapter"),
    "Rear-right bay": ("driver", "din_rail", "din_washers", "k1_relay", "f1_fuse", "f2_fuse", "r_inrush", "wago_holder",
                       "wagos", "jack_block", "dc_inlet"),
    "Front-right bevel": ("estop", "estop_block", "estop_legend"),
    "Front-left bevel": ("rocker", "reset_button", "reset_block"),
}
ELECTRONICS_TITLE = "Electronics"

_TOP = re.compile(r"^(\d+)\. \*\*(.+?)\.?\*\*\s*(.*)$")
_SUB = re.compile(r"^ {3,4}(?:- |(\d+)\. )(.*)$")
_LEAD = re.compile(r"^\*\*([^*]+?)([.:])\*\*\s*(.*)$")
_RUN = re.compile(r"\bW\d+[a-z]?\b")


@dataclass(frozen=True)
class Sub:
    id: str                  # "5.1" for a numbered sub-step, "" for a bullet
    title: str               # its bold lead-in, without its closing full stop or colon, or ""
    text: str                # the README's Markdown after the lead-in
    stop: str                # the lead-in's closing mark as the README writes it ("." or ":"), or ""


@dataclass(frozen=True)
class Step:
    id: str                  # "1" .. "12"
    title: str
    text: str                # the words after the title on the step's own line
    subs: tuple[Sub, ...]

    @property
    def words(self) -> str:
        """Everything the step says."""
        return " ".join([self.title, self.text] + [f"{s.title} {s.text}" for s in self.subs])


@dataclass(frozen=True)
class Order:
    intro: str               # the paragraph before the list
    steps: tuple[Step, ...]
    after: str               # what follows the list (the service note)


def _section(readme: str) -> str:
    return readme.split(SECTION, 1)[1].split("\n## ", 1)[0]


@lru_cache(maxsize=4)
def order(readme: str | None = None) -> Order:
    """The README's assembly order, parsed."""
    lines = _section(readme if readme is not None else README.read_text()).strip("\n").splitlines()
    intro, after, steps = [], [], []
    for line in lines:
        if m := _TOP.match(line):
            steps.append([m.group(1), m.group(2).rstrip("."), m.group(3), []])
        elif (m := _SUB.match(line)) and steps and not after:
            num, body = m.groups()
            lead = _LEAD.match(body)
            title, stop, text = lead.groups() if lead else ("", "", body)
            steps[-1][3].append(Sub(f"{steps[-1][0]}.{num}" if num else "", title, text, stop))
        elif line.startswith("  ") and steps and steps[-1][3] and not after:
            s = steps[-1][3][-1]
            steps[-1][3][-1] = Sub(s.id, s.title, f"{s.text} {line.strip()}", s.stop)
        elif not steps:
            intro.append(line)
        elif line.strip() or after:
            after.append(line)
    return Order("\n".join(intro).strip(), tuple(Step(i, t, x, tuple(s)) for i, t, x, s in steps),
                 "\n".join(after).strip())


def anchor(heading: str) -> str:
    """A heading's anchor, as GitHub and GitBuilding both make it."""
    return re.sub(r"[^\w\- ]", "", heading.strip().lower()).replace(" ", "-")


@dataclass(frozen=True)
class Section:
    anchor: str
    title: str
    text: str                # its words to the next "## " heading, its own "### " sections included
    subs: tuple[str, ...]    # the anchors of its "### " sections


def sections(readme: str | None = None) -> dict[str, Section]:
    """Every "## " section of the README, by anchor."""
    text = readme if readme is not None else README.read_text()
    out = {}
    for chunk in text.split("\n## ")[1:]:
        title, _, body = chunk.partition("\n")
        subs = tuple(anchor(m) for m in re.findall(r"^### (.+)$", body, re.M))
        out[anchor(title)] = Section(anchor(title), title.strip(), body.strip(), subs)
    return out


def steps() -> tuple[Step, ...]:
    return order().steps


def step_ids() -> list[str]:
    """Every step and numbered sub-step, in the README's order: "1", "2", ..., "5", "5.1", ..."""
    out = []
    for s in steps():
        out.append(s.id)
        out += [sub.id for sub in s.subs if sub.id]
    return out


def main_step(step_id: str) -> str:
    return step_id.split(".", 1)[0]


def _titled(title: str) -> str:
    return next(s.id for s in steps() if s.title == title)


def harness_step() -> str:
    return _titled(HARNESS_TITLE)


def electronics_step() -> str:
    return _titled(ELECTRONICS_TITLE)


def part_steps() -> dict[str, str]:
    """Every part the model draws (not its cables or screws) -> the step that puts it on the machine."""
    out = {name: step for step, names in AC.BUILD_ORDER for name in names}
    out["belt"] = BELT_STEP
    return out


def cable_step(run_id: str) -> str:
    """The step a harness run goes in at: the first after the bench that names it, else the harness step."""
    for s in steps():
        if s.id != BENCH_STEP and run_id in _RUN.findall(s.words):
            named = [sub.id for sub in s.subs if run_id in _RUN.findall(f"{sub.title} {sub.text}") and sub.id]
            return named[0] if named else s.id
    return harness_step()


def fastener_step(owner: str, fastener) -> str:
    """A screw (with its nut, washer or T-nut) goes in on the bench, or with the part that lists it."""
    return BENCH_STEP if fastener.bench else part_steps()[owner]


def rank(step_id: str) -> int:
    """A step's place in the README's order."""
    return step_ids().index(step_id)
