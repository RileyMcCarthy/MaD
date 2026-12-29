"""What a build is made of: chapters of steps, each step one job, and what follows from their order.

A step names the parts it fits, the fasteners it puts in (its picks), the cables it makes and lays, the core ends
it terminates and the ties it closes, and the words a builder reads. Everything here is plain data and pure
functions over a build (a tuple of chapters): the package (buildorder/__init__.py) holds the machine's own build
and gives the same functions over it.

Standard library only: tools/accesscheck.py and the guide both read this, and it must not read them.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

KINDS = ("screws", "tnuts", "nuts", "black_nuts")                     # assembly.drawn_hardware
EXTRUSIONS = ("column", "arm", "xbeam", "spoke_f", "spoke_r")
FACES = ("top", "bottom", "left", "right", "front", "back")           # front: the side the grips are on; left: as you face it
BELT = "belt"                 # it lies round parts and has no reach check: fitted by a step, not in machine_order()
# The words in a part's name that say where it is, for a part the machine has in several places. At the end: a quarter
# of the plinth, a side of the column, the front or rear spoke, a limit switch's place. At the start: which grip.
PLACES_LAST = frozenset({"fl", "fr", "rl", "rr", "px", "nx", "py", "ny", "f", "r", "esd", "soft", "lo", "hi"})
PLACES_FIRST = frozenset({"lower", "upper"})
FIELD = re.compile(r"\{(\w+)\}")


@dataclass(frozen=True)
class Pick:
    """Fasteners a step puts in: those of `kind` that are fitted with a part in `owners`."""
    kind: str                       # screws, tnuts, nuts or black_nuts (KINDS)
    owners: tuple[str, ...]         # the part each is fitted with (guide.resolve.fasteners)
    record: str = ""                # only those that are this sourcing record (m4x16, nut_m3); a screw and the washer
                                    # under its head are one, so either's record selects both (washer_m5_serrated)
    into: str = ""                  # only those that enter this extrusion (EXTRUSIONS)
    face: str = ""                  # only those that enter this face of it (FACES)


@dataclass(frozen=True)
class Step:
    key: str                        # kebab-case, unique in the build: its anchor, its saved tick, what tests name
    do: str                         # one imperative sentence; {field} is filled from the model
    fits: tuple[str, ...] = ()      # the parts this step fits (each part of the machine in exactly one step)
    on: tuple[str, ...] = ()        # bench work: the part each of `fits` goes onto (one for all, or one each);
                                    # with no `fits`, the body the work is done on. Empty: on the machine.
    hw: tuple[Pick, ...] = ()
    make: tuple[str, ...] = ()      # harness runs cut and terminated here
    lay: tuple[str, ...] = ()       # harness runs routed and tied here (a run may be laid in several steps)
    ends: tuple[str, ...] = ()      # what is fitted to core ends here, of runs this step makes or lays: "W2" (every
                                    # housing, contact and fitting of the run), "W4: Edge J9" (its cores in that
                                    # connector's housing) or "W10: ferrule" (its fittings of that kind)
    ties: tuple[str, ...] = ()      # the harness stations whose zip tie is closed here (each by exactly one step)
    uses: tuple[str, ...] = ()      # sourcing records the step takes that nothing it fits counts: paint, threadlocker,
                                    # the brick, a tie round a part, a nut and screw tried and taken out again
    tools: tuple[str, ...] = ()     # TOOLS ids beyond the hex keys its screws imply
    shows: tuple[str, ...] = ()     # parts lit in place, for a step that fits nothing or works on something
    marks: bool = False             # its T-nuts are set with a ruler: the card prints their distances
    checks: tuple[str, ...] = ()    # "record_id: what" of a sourcing.Check done at this step
    warn: tuple[str, ...] = ()      # at most two, each what prevents a mistake
    done: str = ""                  # how to tell it is done, where the view cannot show it
    see: str = ""                   # a README heading, for the reason

    @property
    def bench(self) -> bool:
        """The step is bench work: done on a body before that body reaches the machine."""
        return bool(self.on)

    @property
    def words(self) -> tuple[str, ...]:
        """Everything of the step a builder reads."""
        return (self.do, *self.warn, *((self.done,) if self.done else ()))


@dataclass(frozen=True)
class Chapter:
    key: str
    title: str
    intro: str                      # at most three sentences: the rules that hold for the whole chapter
    steps: tuple[Step, ...]


@dataclass(frozen=True)
class Tool:
    name: str                       # "4 mm hex key, long arm (60 mm or more)"
    record: str = ""                # a Workshop sourcing record, where it is one
    printed: str = ""               # a printed tool (rail_jig, align_gauge)


Build = tuple[Chapter, ...]


def steps(build: Build) -> tuple[Step, ...]:
    """Every step, in order."""
    return tuple(s for c in build for s in c.steps)


def step(build: Build, key: str) -> Step:
    return next(s for s in steps(build) if s.key == key)


def chapter_of(build: Build, key: str) -> Chapter:
    """The chapter a step is in."""
    return next(c for c in build if any(s.key == key for s in c.steps))


def rank(build: Build, key: str) -> int:
    """A step's place in the whole build, from 0."""
    return [s.key for s in steps(build)].index(key)


def number(build: Build, key: str) -> str:
    """A step's place as a builder reads it: "5.14", the chapter and the step in it, each from 1."""
    chapter = chapter_of(build, key)
    return f"{build.index(chapter) + 1}.{[s.key for s in chapter.steps].index(key) + 1}"


def carriers(s: Step) -> tuple[str, ...]:
    """The part each of a bench step's `fits` goes onto, one each."""
    return s.on * len(s.fits) if len(s.on) == 1 else s.on


def rides_on(build: Build) -> dict[str, str]:
    """{part: the part it is fixed to before that one reaches the machine}, in the order the bench steps fit them."""
    return {name: onto for s in steps(build) if s.bench and s.fits
            for name, onto in zip(s.fits, carriers(s), strict=True)}


def root(build: Build, name: str) -> str:
    """The part a part reaches the machine on: itself, unless it rides on another."""
    riding = rides_on(build)
    while name in riding:
        name = riding[name]
    return name


def fitted_at(build: Build, name: str) -> Step:
    """The step that fits a part."""
    return next(s for s in steps(build) if name in s.fits)


def mounted_at(build: Build, name: str) -> Step:
    """The step that puts a part's root on the machine."""
    return fitted_at(build, root(build, name))


def machine_order(build: Build) -> tuple[str, ...]:
    """The parts in the order they reach the machine: each machine step's `fits` in turn, each followed by its riders
    in the order the bench steps fitted them. The belt is not in it."""
    riders: dict[str, list[str]] = {}
    for name in rides_on(build):
        riders.setdefault(root(build, name), []).append(name)
    return tuple(n for s in steps(build) if not s.bench for name in s.fits if name != BELT
                 for n in (name, *riders.get(name, ())))


def kind(name: str) -> str:
    """A part's name less its place: tray_fl and tray_rr are both a tray, endstop_esd_lo an endstop, upper_jaw a jaw."""
    words = name.split("_")
    while len(words) > 1 and words[-1] in PLACES_LAST:
        words.pop()
    while len(words) > 1 and words[0] in PLACES_FIRST:
        words.pop(0)
    return "_".join(words)


def fields(text: str) -> tuple[str, ...]:
    """The {field} names in a step's words."""
    return tuple(FIELD.findall(text))
