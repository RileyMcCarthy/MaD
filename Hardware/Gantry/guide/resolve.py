"""What the build's steps mean against the model, without meshes or ways in.

    .venv/bin/python -m guide.resolve                  # the whole build: every step with what it fits and puts in
    .venv/bin/python -m guide.resolve --chapter KEY    # one chapter (the check to run while writing its steps)
    .venv/bin/python -m guide.resolve --table          # every fastener of the model, as a pick would select it

A step (buildorder) names its fasteners by Pick: a kind, the parts they are fitted with, and optionally a record,
an extrusion and a face. Here each fastener solid of the model (one screw's screw, T-nut, nut or washer) is given
the part it is fitted with, its extrusion and its face, and is placed at the one step whose pick selects it.
placed() raises with the whole list when a pick selects nothing, a solid is picked twice, or a solid is picked by
no step.

A step whose T-nuts are set with a ruler (Step.marks) gets their distances from the model: marks().
"""

from __future__ import annotations

import argparse
import sys
from collections import Counter, defaultdict
from dataclasses import dataclass
from functools import lru_cache

from build123d import Cylinder, Pos

import assembly as A
import buildorder as B
import hardware as HW
import sourcing as S
import viewer_export as VE
from tools import accesscheck as AC

SHANK_RING = 0.75              # what a screw holds is felt this many thread diameters out from its axis: inside its head's rim
SHANK_ENDS = 0.3               # ... along its shank but this much at each end
SHANK_OVERLAP = 0.01           # ... where a part has more than this much material, mm3
# The face of an extrusion a screw enters, by the way the screw points (head -> tip). Front is the side the grips
# are on (-Y); left and right are as you face it (left is -X).
FACE = {(0, 0, -1): "top", (0, 0, 1): "bottom", (1, 0, 0): "left", (-1, 0, 0): "right",
        (0, 1, 0): "front", (0, -1, 0): "back"}
EXTRUSION_NAMES = {"xbeam": "Beam", "column": "Column", "arm": "Arm", "spoke_f": "Front spoke", "spoke_r": "Rear spoke"}
MARK_ROUND = 1                # a mark is printed to this many decimals of a millimetre


@dataclass(frozen=True)
class Solid:
    """One bought part of one drawn screw: the screw itself, its T-nut, its nut or its washer."""
    screw: int                      # which of the model's screws it belongs to (its place in viewer_export._owners)
    lister: str                     # the part that lists the screw
    fastener: HW.Fastener
    record: str                     # its sourcing record
    kind: str                       # the hardware node it is drawn in (buildorder.model.KINDS)
    owner: str                      # the part the screw is fitted with: what a Pick names
    host: str | None                # the part the screw's nut lies in, for a screw with a nut in a trap
    into: str                       # the extrusion the screw enters, or ""
    face: str                       # the face of that extrusion it enters, or ""
    answers_to: tuple[str, ...]     # the records a Pick can select it by: its own, and for a screw or the washer
                                    # under its head, the other's (the two go in as one)


@dataclass(frozen=True)
class Mark:
    """Where a T-nut is set along its slot, as a ruler reads it."""
    into: str
    face: str
    datum: str                      # what the ruler sits against, as the card says it
    mm: float


@dataclass(frozen=True)
class Problem:
    steps: tuple[str, ...]          # the steps it is about (none: a solid no step picks)
    text: str


class Unplaced(ValueError):
    """The steps' picks and the model's fasteners do not match one to one."""

    def __init__(self, problems: tuple[Problem, ...]):
        self.problems = problems
        super().__init__("the steps' picks do not place every fastener once:\n" + "\n".join(f"  {p.text}" for p in problems))


class Boxed:
    """The model's parts as their solids, each with its box, worked out the first time a part is asked for: a board
    is hundreds of solids, and only those near a screw pay for a boolean."""

    def __init__(self, parts: dict):
        self.parts = parts
        self._solids: dict[str, list] = {}

    def meets(self, name: str, shape) -> bool:
        """The part's material and `shape` overlap."""
        if name not in self._solids:
            self._solids[name] = [(s, A._bounds(s)) for s in self.parts[name].solids()]
        box = A._bounds(shape)
        return any(not A._apart(b, box) and sum(x.volume for x in s.intersect(shape) or ()) > SHANK_OVERLAP
                   for s, b in self._solids[name])


def through(f: HW.Fastener, boxed: Boxed, names: list[str]) -> list[str]:
    """Those of `names` a screw passes through or ends in: the parts with material round its shank, inside the rim
    of its head, anywhere along it."""
    reach = f.length - 2 * SHANK_ENDS
    sleeve = Pos(*f.head) * (AC._turn(f.dir) * Pos(0, 0, SHANK_ENDS + reach / 2) * Cylinder(SHANK_RING * float(f.size[1:]), reach))
    return [n for n in names if boxed.meets(n, sleeve)]


def fitted_with(lister: str, f: HW.Fastener, frame: dict, boxed: Boxed) -> tuple[str, str | None]:
    """(the part a screw is fitted with, the part its nut's trap is in), among the parts of the lister's `frame`
    (the machine's still parts, or the carriage's). A screw goes in with the last part to reach the machine of
    the one that lists it, the one its nut lies in and those it passes through: the trays list the screws that
    hold the Edge board down and hang the host-port block on a wall; they go in when the board and the block do."""
    order = AC.arrival()
    host = AC.nut_host(f, frame, lister) if f.nut_at is not None else None
    owner = host if host is not None and AC.on_before(lister, host) else lister
    later = through(f, boxed, [n for n in frame if AC.on_before(owner, n, order)])
    return max(later, key=order.get, default=owner), host


@lru_cache(maxsize=1)
def _parts(L) -> tuple[dict, dict]:
    """(the machine's still parts, the carriage's at zero)."""
    return A.static_parts(L), A._moving_at_zero()


def fasteners(L=None) -> tuple[Solid, ...]:
    """Every fastener solid of the model, with the part it is fitted with, its extrusion and its face."""
    return _fasteners(L or A.layout())


@lru_cache(maxsize=1)
def _fasteners(L) -> tuple[Solid, ...]:
    static, at_zero = _parts(L)
    boxed = Boxed(static | at_zero)
    out = []
    for k, (lister, f) in enumerate(VE._owners(L)):
        owner, host = fitted_with(lister, f, at_zero if lister in at_zero else static, boxed)
        into = (AC._extrusion_of(f, static) or "") if f.entry is not None else ""
        solids = VE.fastener_parts(lister, f)
        under_head = tuple(rid for rid, kind in solids if kind == "screws")
        out += [Solid(k, lister, f, rid, kind, owner, host, into, FACE[f.dir] if into else "",
                      under_head if kind == "screws" else (rid,)) for rid, kind in solids]
    return tuple(out)


def selects(pick: B.Pick, s: Solid) -> bool:
    """A pick selects a solid."""
    return (s.kind == pick.kind and s.owner in pick.owners and (not pick.record or pick.record in s.answers_to)
            and (not pick.into or pick.into == s.into) and (not pick.face or pick.face == s.face))


def _name(s: Solid) -> str:
    where = f" into {s.into} {s.face}" if s.into else ""
    return f"{s.owner} {s.kind} {s.record}{where} (listed by {s.lister})"


def problems(L=None) -> tuple[dict[Solid, B.Step], tuple[Problem, ...]]:
    """(each solid -> the first step that picks it, what is wrong): a pick that selects nothing, a solid picked
    twice, a solid no step picks."""
    return _problems(L or A.layout())


@lru_cache(maxsize=1)
def _problems(L) -> tuple[dict[Solid, B.Step], tuple[Problem, ...]]:
    solids = fasteners(L)
    picked: dict[Solid, list[B.Step]] = defaultdict(list)
    wrong = []
    for step in B.steps():
        for pick in step.hw:
            mine = [s for s in solids if selects(pick, s)]
            if not mine:
                wrong.append(Problem((step.key,), f"{B.number(step.key)} {step.key}: {pick} selects nothing"))
            for s in mine:
                picked[s].append(step)
    twice = Counter((_name(s), tuple(step.key for step in at)) for s, at in picked.items() if len(at) > 1)
    wrong += [Problem(keys, f"{n} x {name}: picked by {' and '.join(keys)}") for (name, keys), n in twice.items()]
    never = Counter(_name(s) for s in solids if s not in picked)
    wrong += [Problem((), f"{n} x {name}: picked by no step") for name, n in never.items()]
    return {s: at[0] for s, at in picked.items()}, tuple(wrong)


def placed(L=None) -> dict[Solid, B.Step]:
    """Each fastener solid -> the one step whose pick selects it."""
    at, wrong = problems(L)
    if wrong:
        raise Unplaced(wrong)
    return at


def put_in(step: B.Step, at: dict[Solid, B.Step]) -> list[Solid]:
    """The solids a step puts in."""
    return [s for s, where in at.items() if where.key == step.key]


def hex_keys(step: B.Step, at: dict[Solid, B.Step]) -> tuple[str, ...]:
    """The hex keys a step's screws take (buildorder.TOOLS ids), smallest first."""
    sizes = {HW.key(s.fastener) for s in put_in(step, at) if s.record == HW.record_id(s.fastener)} - {None}
    return tuple(B.HEX_KEYS[mm] for mm in sorted(sizes))


def keys(step: B.Step, at: dict[Solid, B.Step]) -> tuple[str, ...]:
    """A step's tools (buildorder.TOOLS ids): the hex keys its screws take, then those it names."""
    return tuple(dict.fromkeys([*hex_keys(step, at), *step.tools]))


def check(ref: str) -> tuple[S.Record, S.Check]:
    """The sourcing check a step's `checks` entry names: "record_id: the words its `what` starts with"."""
    rid, _, what = ref.partition(": ")
    record = S.record(rid)
    (found,) = [c for c in record.checks if c.what.startswith(what)]
    return record, found


def mark_rows(step: B.Step, L=None) -> list[Mark]:
    """Where each T-nut of a step goes along its slot, from its extrusion's datum: the cross beam's from the
    column's nearer side face, a spoke's from the column's front or back face, the arm's from its front end, the
    column's from its foot below mid-height and from its top above."""
    L = L or A.layout()
    column, arm = (_parts(L)[0][n].bounding_box() for n in ("column", "arm"))
    out = []
    for s in put_in(step, problems(L)[0]):
        if s.kind != "tnuts":
            continue
        x, y, z = s.fastener.entry
        if s.into == "xbeam":
            datum, mm = ("from the column's left face", column.min.X - x) if x < 0 else ("from the column's right face", x - column.max.X)
        elif s.into == "spoke_f":
            datum, mm = "from the column's front face", column.min.Y - y
        elif s.into == "spoke_r":
            datum, mm = "from the column's back face", y - column.max.Y
        elif s.into == "arm":
            datum, mm = "from the arm's front end", y - arm.min.Y
        elif z < (column.min.Z + column.max.Z) / 2:
            datum, mm = "above the column's foot", z - column.min.Z
        else:
            datum, mm = "below the column's top", column.max.Z - z
        out.append(Mark(s.into, s.face, datum, round(mm, MARK_ROUND)))
    return out


def _listed(words: list[str]) -> str:
    return words[0] if len(words) == 1 else f"{', '.join(words[:-1])} and {words[-1]}"


def _distances(rows: list[Mark]) -> str:
    """One slot's marks as words: its distances, smallest first, from each datum."""
    by_datum: dict[str, list[float]] = defaultdict(list)
    for m in rows:
        by_datum[m.datum].append(m.mm)
    told = {datum: _listed([f"{mm:g}" for mm in sorted(mms)]) + " mm" for datum, mms in by_datum.items()}
    sides = ("from the column's left face", "from the column's right face")
    if set(told) == set(sides) and told[sides[0]] == told[sides[1]]:
        return f"{told[sides[0]]} from the column's face, on each side"
    return "; ".join(f"{mms} {datum}" for datum, mms in told.items())


def marks(step: B.Step, L=None) -> tuple[str, ...]:
    """The ruler distances a step's card prints, one line per slot (slots of one extrusion that read the same
    share a line); a step that loads one slot names no slot."""
    if not step.marks:
        return ()
    slots: dict[tuple[str, str], list[Mark]] = defaultdict(list)
    for m in mark_rows(step, L):
        slots[m.into, m.face].append(m)
    if len(slots) == 1:
        return tuple(_distances(rows) for rows in slots.values())
    lines: dict[tuple[str, str], list[str]] = defaultdict(list)
    for (into, face), rows in slots.items():
        lines[into, _distances(rows)].append(face)
    return tuple(f"{EXTRUSION_NAMES[into]}, {_listed(faces)} slot{'s' * (len(faces) > 1)}: {text}"
                 for (into, text), faces in lines.items())


def chips(step: B.Step, at: dict[Solid, B.Step]) -> Counter:
    """{record: how many} of the fasteners a step puts in."""
    return Counter(s.record for s in put_in(step, at))


def describe(step: B.Step, at: dict[Solid, B.Step], L=None) -> list[str]:
    """A step as the authoring check prints it: its number, key and action, then what it fits, puts in and needs."""
    where = f" [on {', '.join(step.on)}]" if step.bench else ""
    out = [f"{B.number(step.key):>6}  {step.key}{where}", f"        {step.do}"]
    rows = [("fits", ", ".join(step.fits)),
            ("puts in", ", ".join(f"{n} x {rid}" for rid, n in chips(step, at).items())),
            ("marks", " | ".join(marks(step, L))),
            ("tools", ", ".join(B.TOOLS[t].name for t in keys(step, at))),
            ("makes", ", ".join(step.make)), ("lays", ", ".join(step.lay)), ("uses", ", ".join(step.uses)),
            ("shows", ", ".join(step.shows)),
            ("checks", " | ".join(f"{r.id}: {c.what}" for r, c in map(check, step.checks)))]
    return out + [f"        {label + ':':<9}{text}" for label, text in rows if text]


def table(L=None) -> list[str]:
    """Every fastener of the model as a pick would select it, as a Markdown table: how many, and the step that
    puts them in now."""
    at, _ = problems(L)
    rows = Counter((s.owner, s.kind, s.record, s.into, s.face, s.lister,
                    f"{B.number(at[s].key)} {at[s].key}" if s in at else "") for s in fasteners(L))
    head = ["owner", "kind", "record", "into", "face", "count", "listed by", "step"]
    out = ["| " + " | ".join(head) + " |", "|" + "---|" * len(head)]
    for (owner, kind, record, into, face, lister, step), n in sorted(rows.items()):
        out.append(f"| {owner} | {kind} | {record} | {into} | {face} | {n} | {lister} | {step} |")
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--chapter", metavar="KEY", help="print and check only this chapter")
    ap.add_argument("--table", action="store_true", help="print every fastener of the model as a pick selects it")
    args = ap.parse_args()
    L = A.layout()
    if args.table:
        print("\n".join(table(L)))
        return
    chapters = [c for c in B.BUILD if args.chapter in (None, c.key)]
    if not chapters:
        sys.exit(f"no chapter {args.chapter!r}: one of {', '.join(c.key for c in B.BUILD)}")
    at, wrong = problems(L)
    mine = {s.key for c in chapters for s in c.steps}
    blocking = [p for p in wrong if not args.chapter or mine & set(p.steps)]
    unpicked = [p for p in wrong if not p.steps]
    for chapter in chapters:
        print(f"\n{B.BUILD.index(chapter) + 1}. {chapter.title}  [{chapter.key}]")
        for step in chapter.steps:
            print("\n".join(describe(step, at, L)))
    if args.chapter and unpicked:
        print(f"\nPicked by no step yet, in this chapter or another ({len(unpicked)}):")
        print("\n".join(f"  {p.text}" for p in unpicked))
    if blocking:
        sys.exit("\nWRONG:\n" + "\n".join(f"  {p.text}" for p in blocking))
    print("\nEvery pick selects something and no fastener is picked twice." if args.chapter
          else "\nEvery fastener is placed by exactly one step.")


if __name__ == "__main__":
    main()
