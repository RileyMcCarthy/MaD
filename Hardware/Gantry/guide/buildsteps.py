"""The README's "Assembly order" as steps, and the step that fits each part of the model.

steps() reads the README each time: the guide carries its words, never a copy. A step is a main
item of the list (its number and bold title); its sub-steps are the items under it, numbered
("5.1") or bulleted (then they have no number, only their bold lead-in, if any).

Where each part goes on is accesscheck's BUILD_ORDER (the README's order as data, held to the
README and to every screw by test_access). This module adds what that order does not place:

- the bench (step 1): BENCH names the parts each bench sub-step works on, in the order it fits them;
- the bullets that have no number: STAGES names the parts each one fits (the skeleton's, the plinth's, the
  electronics bays');
- the belt, which the model draws apart from the parts (BELT_STEP);
- the cables: a run goes in at the first step after the bench whose words name it (W2 ...),
  every other run at the harness step;
- the screws, nuts and T-nuts: with the part that lists them, or on the bench (Fastener.bench); the T-nuts of an
  extrusion whose slots are all loaded at one step (accesscheck.SLOTS_LOADED), at that step (SLOTS_STEP).

And how the parts come together, for the 3D views (guide/fit.py works each part's way in from these and the
model's solids):

- RIDES_ON: a part fixed to another before that one reaches the machine, so the two arrive as one body;
- PRESSED_INTO: a part pressed into a bore of its own size, which the model draws touching it all round;
- FITTED_FROM: the way in the README gives where the solids alone leave it open or a close fit hides it;
- APPEARS: the parts with no single way in, which are shown in place.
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

# The parts each bench sub-step works on (its bold lead-in -> part names), in the order it fits them: the part the
# others are fixed to comes first.
BENCH: dict[str, tuple[str, ...]] = {
    "Feet": tuple(f"{p}_{q}" for p in ("tray", "foot", "foot_pad") for q in PL.QUADS),
    "Rear-right tray, upside down": ("tray_rr",),
    "Ballast": ("xbeam", "ballast", "ballast_top"),
    "Motor": ("motor_plate", "motor", "drive_pulley"),
    "Encoder": ("encoder_plate", "encoder_ring", "encoder"),
    "Load cell": ("cell_plate", "load_cell", "lead_clamp"),
    "DS2 Addon": ("ds2_carrier", "board"),
    "Switches": tuple(f"{p}_{w}" for p in ("endstop", "switch") for w in ("esd_lo", "soft_lo", "soft_hi", "esd_hi")),
    "Carrier": ("rl_carrier", "dcdc_5v"),
    "Host adapters": ("usb_block", "ctrl_adapter", "prop_plug", "usb_plate"),
    "Lid nuts": tuple(f"lid_{q}" for q in PL.QUADS),
    "Rail": ("rail", "mgn_carriage"),
    "Rear corner bracket": (f"bracket_{VP.REAR}",),
}

# The parts each un-numbered bullet of a step fits: {step title: {the bullet's bold lead-in, or its place among the
# step's bullets counted from 1: part names}}. Its 3D view fits them together, apart from the step's other bullets.
STAGES: dict[str, dict[str | int, tuple[str, ...]]] = {
    "Skeleton": {
        1: ("xbeam", "ballast", "spoke_f", "spoke_r", "column", "bracket_px", "bracket_nx", "bracket_ny", "bracket_py"),
        "Arm and top plate": ("arm", "top_plate_nx"),
        3: ("arm_bracket",),
    },
    "Plinth": {
        2: tuple(f"{p}_{q}" for q in PL.QUADS for p in ("tray", "foot", "foot_pad")),
        3: ("ballast_top",),
        4: tuple(f"end_closure_{s}" for s in ("px", "py", "nx", "ny")),
    },
    "Electronics": {
        "Rear-left bay": ("edge_board", "p2_module", "prop_plug", "rl_carrier", "dcdc_5v", "usb_block", "usb_plate",
                          "ctrl_adapter"),
        "Rear-right bay": ("driver", "din_rail", "din_washers", "k1_relay", "f1_fuse", "f2_fuse", "r_inrush",
                           "wago_holder", "wagos", "jack_block", "dc_inlet"),
        "Front-right bevel": ("estop", "estop_block", "estop_legend"),
        "Front-left bevel": ("rocker", "reset_button", "reset_block"),
    },
}

# A part fixed to another before that one reaches the machine -> the part it is fixed to. The two go on at the same
# step, as one body.
RIDES_ON: dict[str, str] = {
    **{f"foot_{q}": f"tray_{q}" for q in PL.QUADS}, **{f"foot_pad_{q}": f"foot_{q}" for q in PL.QUADS},
    "ballast": "xbeam", "mgn_carriage": "rail",
    "motor": "motor_plate", "drive_pulley": "motor",
    "encoder_ring": "encoder_plate", "encoder": "encoder_plate",
    "load_cell": "cell_plate", "lead_clamp": "cell_plate",
    "upper_grip": "load_cell", "upper_pins": "upper_grip", "upper_jaw": "upper_grip", "upper_washers": "upper_grip",
    "upper_knob": "upper_grip",
    "board": "ds2_carrier",
    **{f"switch_{w}": f"endstop_{w}" for w in ("esd_lo", "soft_lo", "soft_hi", "esd_hi")},
    "dcdc_5v": "rl_carrier",
    "ctrl_adapter": "usb_block", "prop_plug": "usb_block", "usb_plate": "usb_block",
    "wagos": "wago_holder", "dc_inlet": "jack_block", "estop_legend": "estop",
}
# A part pressed into a bore of its own size -> the parts that bore is in: they do not stand in its way.
PRESSED_INTO: dict[str, tuple[str, ...]] = {
    "bearings": ("idler_bracket",),
    "idler_shaft": ("idler_bracket", "bearings", "idler_pulley"),
}
# The way a part is taken off again (so it goes on against it), where the README gives one that the solids alone
# leave open or a close fit hides. A part that rides on another: the way it comes off that one.
SQUARE_TO_BEVEL = (0, -1, 1)           # out of a front bevel, square to it
FITTED_FROM: dict[str, tuple[int, int, int]] = {
    **{f"tray_{q}": (0, 0, -1) for q in PL.QUADS},       # "stand the trays, lower the skeleton"
    **{f"lid_{q}": (0, 0, 1) for q in PL.QUADS},         # a lid ends by being lowered
    "lower_jaw": (0, 0, 1), "upper_jaw": (0, 0, -1),     # "drop the jaw onto it": the upper grip hangs upside down
    "lower_knob": (-1, 0, 0), "upper_knob": (-1, 0, 0),  # "press the knob onto the bolt's hex head"
    "upper_grip": (0, -1, 0),                            # "push the bare frame onto the cell's free end"
    "mgn_carriage": (0, 0, 1),                           # the block slides on and off the rail's end
    "drive_pulley": (-1, 0, 0),                          # onto the motor's shaft, after the motor is on its plate
    "estop": SQUARE_TO_BEVEL, "rocker": SQUARE_TO_BEVEL, "reset_button": SQUARE_TO_BEVEL,
}
# Parts with no single way in, shown in place: the cover strip is pressed in along each slot; the grommet is slipped
# round the motor's leads through its slit; a grip's washers go one under each tie screw's head and one into each
# slit; the 24 V jack is held in the jack block's fin by its own nut; a switch's contact block clips onto the tail of
# its head behind the bevel, along the head's own axis, a few millimetres inside the tray.
APPEARS: tuple[str, ...] = ("slot_covers", "lead_grommet", "lower_washers", "upper_washers", "dc_inlet", "estop_block",
                            "reset_block")
# An extrusion whose slots are all loaded at one step (accesscheck.SLOTS_LOADED) -> that step.
SLOTS_STEP = {"arm": "7.1"}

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


def stages() -> dict[str, dict[str, tuple[str, ...]]]:
    """STAGES by step id and stage name: a bullet's lead-in, or its text's first words for one that has none."""
    out = {}
    for title, named in STAGES.items():
        step = next(s for s in steps() if s.title == title)
        out[step.id] = {stage_name(step.subs[k - 1]) if isinstance(k, int) else k: parts for k, parts in named.items()}
    return out


def stage_name(sub: Sub) -> str:
    """What a sub-step is called where its parts are shown: its number, its lead-in, else its first words."""
    return sub.id or sub.title or " ".join(re.sub(r"[^\w\- ]", "", sub.text).split()[:4])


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
    """A screw (with its nut and washer) goes in on the bench, or with the part that lists it."""
    return BENCH_STEP if fastener.bench else part_steps()[owner]


def tnut_step(owner: str, fastener, extrusion: str | None) -> str:
    """A screw's T-nut goes in with the screw, or earlier where its extrusion's slots are all loaded at one step
    before the part that closes them goes on."""
    if extrusion in AC.SLOTS_LOADED and not AC.on_before(owner, AC.SLOTS_LOADED[extrusion]):
        return SLOTS_STEP[extrusion]
    return fastener_step(owner, fastener)


def root(name: str) -> str:
    """The part a part reaches the machine on: itself, unless it rides on another."""
    while name in RIDES_ON:
        name = RIDES_ON[name]
    return name


def rank(step_id: str) -> int:
    """A step's place in the README's order."""
    return step_ids().index(step_id)
