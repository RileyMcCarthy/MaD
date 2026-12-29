"""The way each node of the guide's 3D model goes on: which way it is drawn back from its place, and how far.

add(facts, meshes, hardware) gives every node of facts["nodes"] a "fit": {"dir": the unit direction it is drawn
back along, "dist": how far in mm (0: it is shown in its place), "by": the rule that chose it}. A step's 3D view
starts each of its nodes dir * dist from its place and moves it in.

A way is never assumed: it is tried against the model's meshes. Rays from points all over a body, cast along a
direction past everything already there, score that direction by the share that strike something (blocked). A
direction is open when no more than CLEAR of them do.

What is already there is read from the build's steps (facts["build"]): a part is on the machine from the step
that mounts its body, and on its bench from the step that fits it.

- A part, with everything that rides on it (facts["build"]["rides_on"]), is one body. What stands in its way is
  every part that reaches the machine before it, less the parts it is pressed into (PRESSED_INTO). The first body
  has nothing in its way and stands where it is ("base"). Of the open machine axes it takes the one most along
  the exploded render's offset for it (render.EXPLODE, "explode"), else the way it lies furthest out from what
  is in its way ("outward"), else the clearest ("lowest"); where no axis is open, the clearest diagonal across
  two axes, if that is open ("diagonal"). Where the README gives the way (FITTED_FROM) that is the way, and may
  be blocked up to PAST: a close fit the meshes cannot tell from a clash ("declared"). A body with no open way
  is shown in its place ("appear"), as are the parts with no single way in (APPEARS), the belt and the cables.
- A part that rides on another has its body's fit, and a "bench_fit": its own way onto what it rides on, tried
  against the parts fixed together with that one when it joins them (fitted_before) and chosen outward from the
  part it rides on (or as FITTED_FROM gives it).
- Screws come out along their axis, head first, as far as their length and SCREW_OUT more, or as far as the
  first thing behind their heads allows (behind_the_head); with less than SCREW_MIN of room they are shown in
  place.
- T-nuts come out through their slot's mouth: accesscheck.TNUT_OUT clear of the face.
- A nut is tried along the six machine axes against what is there when it goes in (round_the_nut): on a bench
  step the parts fixed together with the one its trap is in, on a machine step the parts on the machine. It
  takes the open way nearest the screw's tip side.

add() also gives every step of facts["build"]["steps"] what its 3D view needs beside the ways:

- "laid": where each node lies when the step is bench work on several loose bodies (the five brackets to
  paint, the four lids that take their nuts): {node: the offset from its place in the machine} that sets the
  bodies side by side on one plane, GAP apart, in the grid that takes the least room. Empty where the bench holds
  one body, and on the machine.
- "view": the unit direction from the work to the camera. It is tried like a way: of the sides a camera can
  stand on (VIEW_TURNS round the machine at VIEW_ABOVE, and at VIEW_BELOW where a builder can look up at it), the
  one from which most of the step's own nodes are seen past what is there, that looks most along the way they go
  on and stands on the side of the machine they are on; between sides alike in these, the one the step before
  looked from, else the first page's (VIEW_HOME).
"""

from __future__ import annotations

from itertools import product
from typing import Callable

import numpy as np

import hardware as HW
import render
from buildorder import BELT
from parts import plinth as PL
from tools import accesscheck as AC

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
    "wago_holder": (0, 0, 1),                            # set down, then slid 4 mm back under the lid screws' pads
}
# Parts with no single way in, shown in place: the cover strip is pressed in along each slot; the grommet is slipped
# round the motor's leads through its slit; a grip's washers go one under each tie screw's head and one into each
# slit; the 24 V jack is held in the jack block's fin by its own nut; a switch's contact block clips onto the tail of
# its head behind the bevel, along the head's own axis, a few millimetres inside the tray.
APPEARS: tuple[str, ...] = ("slot_covers", "lead_grommet", "lower_washers", "upper_washers", "dc_inlet", "estop_block",
                            "reset_block")

CLEAR = 0.05                   # the share of a body's rays that may strike something along an open way
PAST = 0.30                    # ... along a way the README gives
SAMPLES = 300                  # rays per body and direction
INSET = 0.2                    # a ray starts this far under the body's skin, so a face it only touches does not block it
MARGIN = 40.0                  # a body is drawn back its own length along the way and this much more ...
NEAR, FAR = 60.0, 260.0        # ... but no less and no more than these
SCREW_OUT = 25.0               # a screw is drawn back its length and this much more ...
SCREW_ROOM = 1.0               # ... stopping this short of whatever is behind its head
SCREW_MIN = 10.0               # with less travel than this it is shown in place
AXES = ((0, 0, 1), (0, -1, 0), (1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, 0, -1))
DIAGONALS = tuple(d for d in product((1, 0, -1), repeat=3) if sum(map(abs, d)) == 2)      # across two axes
GAP = 15.0                     # loose bodies on a bench lie this far apart
VIEW_HOME = (-45, 25)          # the first page's view: degrees round from the machine's right (toward the back), and up
VIEW_TURNS = tuple(range(-165, 180, 30))     # the sides a step's view may look from: never square on to a face
VIEW_ABOVE = (25, 50)          # ... looking down this steeply
VIEW_BELOW = (-35,)            # ... or up: at a body on the bench, which a builder can turn over, and at work on the
BELOW_ROOM = 150.0             # machine that stands this far above the lowest part there (a view from under the bench
                               # the machine stands on shows nothing a builder can see)
SIGHTS = 48                    # lines of sight tried per node of a step ...
SIGHTS_MOST = 480              # ... and per step at most
SIGHT = 2500.0                 # a line of sight is this long: out of the machine from anywhere in it
CANCEL = 1e-6                  # a step's ways cancel where their mean is shorter than this: it goes on from all round
# What a side scores: the share of the work seen from it, of the most any side sees (a screw's shank is seen from
# none, so its head counts for the whole of it); how far it looks along the way the work goes on (the sides that
# look from behind it are not tried at all where a builder can look from in front); how far
# it stands on the side of the machine (or of the body on the bench) the work is on; staying where the step before
# looked from; and the first page's side. A side that looks up from below scores BELOW less: the machine is shown
# the right way up unless the other way shows clearly more.
SEEN, ALONG, OUT, STAY, HOME, BELOW = 1.0, 0.6, 0.3, 0.1, 0.05, 0.15


def unit(d) -> np.ndarray:
    v = np.asarray(d, float)
    return v / np.linalg.norm(v)


class Solids:
    """The model's meshes by node name, with a ray tree built for each the first time it stands in a way."""

    def __init__(self, meshes: dict):
        self.meshes = meshes
        self._trees: dict = {}
        self._kept: list = []
        self._boxes: dict = {}

    def _tree(self, name: str):
        if name not in self._trees:
            import vtk
            from vtk.util.numpy_support import numpy_to_vtk, numpy_to_vtkIdTypeArray
            m = self.meshes[name]
            data, points, cells = vtk.vtkPolyData(), vtk.vtkPoints(), vtk.vtkCellArray()
            points.SetData(numpy_to_vtk(np.asarray(m.vertices, float), deep=True))
            ids = np.hstack([np.full((len(m.faces), 1), 3), m.faces]).astype(np.int64).ravel()
            cells.ImportLegacyFormat(numpy_to_vtkIdTypeArray(ids, deep=True))
            data.SetPoints(points)
            data.SetPolys(cells)
            tree = vtk.vtkOBBTree()
            tree.SetDataSet(data)
            tree.BuildLocator()
            self._kept.append(data)
            self._trees[name] = tree
        return self._trees[name]

    def _box(self, name: str) -> np.ndarray:
        if name not in self._boxes:
            self._boxes[name] = np.asarray(self.meshes[name].bounds, float)
        return self._boxes[name]

    def bounds(self, names) -> tuple[np.ndarray, np.ndarray]:
        b = np.array([self._box(n) for n in names])
        return b[:, 0].min(0), b[:, 1].max(0)

    def centre(self, names) -> np.ndarray:
        lo, hi = self.bounds(names)
        return (lo + hi) / 2

    def outward(self, names, others) -> np.ndarray:
        """Which way `names` lie from `others`, per axis: 0 at the middle of the others' box, 1 at its face."""
        lo, hi = self.bounds(others)
        return (self.centre(names) - (lo + hi) / 2) / np.maximum((hi - lo) / 2, 1.0)

    def extent(self, names, d) -> float:
        lo, hi = self.bounds(names)
        return float(np.abs(unit(d)) @ (hi - lo))

    def _samples(self, names) -> np.ndarray:
        """Points all over the bodies' skins, as many per area everywhere, each INSET under its face."""
        centres = np.vstack([self.meshes[n].triangles_center - INSET * self.meshes[n].face_normals for n in names])
        area = np.hstack([self.meshes[n].area_faces for n in names])
        pick = np.random.default_rng(0).choice(len(centres), min(SAMPLES, len(centres)), replace=False, p=area / area.sum())
        return centres[pick]

    def _near(self, lo, hi, obstacles) -> list:
        return [self._tree(o) for o in obstacles
                if np.all(self.meshes[o].bounds[0] < hi) and np.all(self.meshes[o].bounds[1] > lo)]

    def blocked(self, names, obstacles, d, margin: float = MARGIN) -> float:
        """The share of rays from `names`, cast along d past their own length and `margin` more, that strike one of
        `obstacles`."""
        u = unit(d)
        lo, hi = self.bounds(names)
        reach = u * (self.extent(names, d) + margin)
        near = self._near(np.minimum(lo, lo + reach), np.maximum(hi, hi + reach), obstacles)
        if not near:
            return 0.0
        points = self._samples(names)
        hits = sum(1 for p in points if any(t.IntersectWithLine(p.tolist(), (p + reach).tolist(), None, None) for t in near))
        return hits / len(points)

    def skin(self, names) -> np.ndarray:
        """Points on the skins of `names`, each INSET under its face: SIGHTS per node, as many per area over a
        node, and no more than SIGHTS_MOST in all."""
        each = max(1, min(SIGHTS, SIGHTS_MOST // len(names)))
        rng = np.random.default_rng(0)
        out = []
        for n in names:
            m = self.meshes[n]
            area = m.area_faces
            pick = rng.choice(len(area), min(each, len(area)), replace=False, p=area / area.sum())
            out.append(m.triangles_center[pick] - INSET * m.face_normals[pick])
        return np.vstack(out)

    def hidden(self, points: np.ndarray, d, obstacles) -> float:
        """The share of `points` from which a line of sight along d strikes one of `obstacles`. A line is tried
        against a body only where it crosses the body's box."""
        if not len(obstacles):
            return 0.0
        u = unit(d)
        boxes = np.array([self._box(o) for o in obstacles])
        lo, hi = boxes[:, 0], boxes[:, 1]
        along = 1.0 / np.where(np.abs(u) < 1e-9, 1e-9, u)
        near, far = (lo[None] - points[:, None]) * along, (hi[None] - points[:, None]) * along
        enters, leaves = np.minimum(near, far).max(2), np.maximum(near, far).min(2)
        crosses = (leaves >= np.maximum(enters, 0.0)) & (enters < SIGHT)
        struck = 0
        for p, row in zip(points, crosses):
            q = (p + u * SIGHT).tolist()
            struck += any(self._tree(obstacles[j]).IntersectWithLine(p.tolist(), q, None, None) for j in np.flatnonzero(row))
        return struck / len(points)

    def free(self, point, d, length: float, obstacles) -> float:
        """How far a ray from `point` along d runs before it strikes one of `obstacles`: `length` if nothing does."""
        import vtk
        p, u = np.asarray(point, float), unit(d)
        q = p + u * length
        out = length
        for tree in self._near(np.minimum(p, q) - 1.0, np.maximum(p, q) + 1.0, obstacles):
            found = vtk.vtkPoints()
            if tree.IntersectWithLine(p.tolist(), q.tolist(), found, None):
                out = min(out, float(np.linalg.norm(np.asarray(found.GetPoint(0)) - p)))
        return out


def _fit(d, dist: float, by: str) -> dict:
    return {"dir": [round(float(v), 4) for v in (unit(d) if dist else (0, 0, 0))], "dist": round(float(dist), 1), "by": by}


APPEAR = _fit((0, 0, 0), 0.0, "appear")
BASE = _fit((0, 0, 0), 0.0, "base")


def way(solids: Solids, names, obstacles, toward=None, hint: str = "outward", declared=None, diagonals: bool = True,
        margin: float = MARGIN, limits: tuple[float, float] = (NEAR, FAR)) -> dict:
    """The fit of the body `names` against `obstacles`: one tried direction, or shown in place. `toward` is the
    vector the choice among open axes leans along (named by `hint`); without one, outward from the obstacles."""
    def travel(d) -> float:
        return float(np.clip(solids.extent(names, d) + margin, *limits))

    if declared is not None:
        return _fit(declared, travel(declared), "declared")
    lean = np.asarray(toward, float) if toward is not None else solids.outward(names, obstacles)
    score = {d: solids.blocked(names, obstacles, d, margin) for d in AXES}
    open_ = [d for d in AXES if score[d] <= CLEAR]
    if not open_:
        across = {d: solids.blocked(names, obstacles, d, margin) for d in DIAGONALS} if diagonals else {}
        d = min(across, key=across.get, default=None)
        return _fit(d, travel(d), "diagonal") if d is not None and across[d] <= CLEAR else dict(APPEAR)
    along = {d: float(np.asarray(d, float) @ lean) for d in open_}
    if max(along.values()) > 1e-6:
        top = max(along.values())
        d = min((d for d in open_ if along[d] >= top - 1e-6), key=travel)
        return _fit(d, travel(d), hint)
    d = min(open_, key=lambda k: score[k])
    return _fit(d, travel(d), "lowest")


def joined(rides_on: dict[str, str], start, fixed: Callable[[str], bool]) -> set[str]:
    """The parts fixed together with those of `start`: what each rides on and what rides on each, for every riding
    part that `fixed` says is on by then."""
    out = set(start)
    grew = True
    while grew:
        grew = False
        for rider, carrier in rides_on.items():
            if fixed(rider) and (rider in out) != (carrier in out):
                out |= {rider, carrier}
                grew = True
    return out


def ranks(facts: dict) -> dict[str, int]:
    """{step key: its place in the build}."""
    return {key: k for k, key in enumerate(key for c in facts["build"]["chapters"] for key in c["steps"])}


def parts(facts: dict) -> list[dict]:
    """The nodes that are parts of the machine, in the order they reach it: not a fastener, a cable or the belt."""
    return [n for n in facts["nodes"] if "hw" not in n and not n["run"] and n["name"] != BELT]


def bodies(facts: dict) -> dict[str, list[str]]:
    """{root: the parts that reach the machine as one with it, in the order they go on}."""
    out: dict[str, list[str]] = {}
    for n in parts(facts):
        out.setdefault(n["body"], []).append(n["name"])
    return out


def in_the_way(facts: dict, root: str) -> list[str]:
    """The parts on the machine when the body of `root` goes on, less those it is pressed into."""
    order = [n["name"] for n in parts(facts)]
    first = min(order.index(n) for n in bodies(facts)[root])
    return [n for n in order[:first] if n not in PRESSED_INTO.get(root, ())]


def fitted_before(facts: dict, name: str) -> list[str]:
    """The parts a riding part meets when it joins them: the one it rides on and everything fixed together with
    that one by an earlier step (or earlier in its own step's `fits`), less those it is pressed into."""
    nodes = {n["name"]: n for n in facts["nodes"]}
    rank = ranks(facts)
    fits = facts["build"]["steps"][nodes[name]["step"]]["fits"]
    mine = rank[nodes[name]["step"]]

    def fixed(rider: str) -> bool:
        at = rank[nodes[rider]["step"]]
        return at < mine or (at == mine and fits.index(rider) < fits.index(name))

    rides_on = facts["build"]["rides_on"]
    there = joined(rides_on, [rides_on[name]], fixed) - {name, *PRESSED_INTO.get(name, ())}
    return [n["name"] for n in parts(facts) if n["name"] in there]


def _there(facts: dict, name: str, with_its_step: bool) -> list[str]:
    """The parts that are there when a fastener node goes in. On a bench step: the part it is put into and
    everything fixed together with that one. On a machine step: the parts on the machine, and the part it is put
    into. `with_its_step` counts what its own step fits: a screw goes in after the part, a nut before it."""
    nodes = {n["name"]: n for n in facts["nodes"]}
    rank = ranks(facts)
    n = nodes[name]
    mine = rank[n["step"]]

    def by_then(step: str) -> bool:
        return rank[step] < mine or (with_its_step and rank[step] == mine)

    if facts["build"]["steps"][n["step"]]["on"]:
        there = joined(facts["build"]["rides_on"], [n["seat"]], lambda rider: by_then(nodes[rider]["step"]))
    else:
        there = {p["name"] for p in parts(facts) if by_then(p["mount"])} | {n["seat"]}
    return [p["name"] for p in parts(facts) if p["name"] in there]


def behind_the_head(facts: dict, name: str) -> list[str]:
    """The parts that are there when a fastener node's screws go in, its own step's among them: on a bench step
    its body as fitted so far; on a machine step everything on the machine, less the carriage's parts for a screw
    of a part that stands still (the carriage is run out of the way, as accesscheck's driver check has it)."""
    nodes = {n["name"]: n for n in facts["nodes"]}
    n = nodes[name]
    there = _there(facts, name, with_its_step=True)
    if facts["build"]["steps"][n["step"]]["on"]:
        return there
    return [p for p in there if nodes[n["owner"]]["moving"] or not nodes[p]["moving"]]


def round_the_nut(facts: dict, name: str) -> list[str]:
    """The parts that are there when a nut node goes in, before what its own step fits."""
    return _there(facts, name, with_its_step=False)


def toward(turn: float, up: float) -> np.ndarray:
    """The unit direction a view looks from: `turn` degrees round from the machine's right, `up` degrees above level."""
    t, e = np.radians(turn), np.radians(up)
    return np.array([np.cos(e) * np.cos(t), np.cos(e) * np.sin(t), np.sin(e)])


def loose(facts: dict, key: str) -> list[list[str]]:
    """The bodies a bench step's view holds, in the order the step shows them: each the nodes fixed together by
    then (a riding part with the part it rides on, a screw or nut with the part it is put into, and whatever was
    fitted to a part before it came to this bench). A cable the step cuts or terminates lies with the first body."""
    nodes = {n["name"]: n for n in facts["nodes"]}
    rank = ranks(facts)
    step = facts["build"]["steps"][key]
    shown = list(dict.fromkeys([*step["bench"], *step["nodes"], *step["lit"]]))
    rides_on = facts["build"]["rides_on"]

    def held_by(name: str) -> str | None:
        n = nodes[name]
        if "hw" in n:
            return n["seat"]
        if n["run"]:
            return shown[0]
        return rides_on.get(name) if rank[n["step"]] <= rank[key] else None

    def body(name: str) -> str:
        while (carrier := held_by(name)) in shown and carrier != name:
            name = carrier
        return name

    brought = True
    while brought:
        brought = [n["name"] for n in facts["nodes"] if n["name"] not in shown and not n["run"]
                   and rank[n["step"]] <= rank[key] and held_by(n["name"]) in shown]
        shown += brought

    out: dict[str, list[str]] = {}
    for name in shown:
        out.setdefault(body(name), []).append(name)
    return list(out.values())


def laid(solids: Solids, bodies: list[list[str]]) -> dict[str, list[float]]:
    """{node: its offset} that lays loose bodies side by side on one plane: in rows along x, GAP apart, each in a
    cell as large as the largest, with the number of rows that makes the whole least across. One body lies where
    it is."""
    if len(bodies) < 2:
        return {}
    boxes = [solids.bounds(names) for names in bodies]
    cell = np.max([hi - lo for lo, hi in boxes], axis=0) + GAP

    def across(columns: int) -> float:
        return float(np.hypot(columns * cell[0], -(-len(bodies) // columns) * cell[1]))

    columns = min(range(1, len(bodies) + 1), key=across)
    floor = min(lo[2] for lo, _ in boxes)
    out = {}
    for k, (names, (lo, hi)) in enumerate(zip(bodies, boxes)):
        place = np.array([(k % columns) * cell[0], -(k // columns) * cell[1], floor])
        offset = place - np.array([(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, lo[2]])
        out |= {name: [round(float(v), 1) for v in offset] for name in names}
    return out


def way_on(facts: dict, key: str) -> np.ndarray | None:
    """The way a step's own nodes go on, as one unit direction (the way they are drawn back): None where they go
    on from all round, or the step moves nothing."""
    nodes = {n["name"]: n for n in facts["nodes"]}
    step = facts["build"]["steps"][key]
    ways = [f["dir"] for name in step["nodes"]
            for f in [nodes[name].get("bench_fit") if step["on"] and "hw" not in nodes[name] else nodes[name]["fit"]]
            if f and f["dist"]]
    if not ways:
        return None
    mean = np.mean(ways, axis=0)
    return unit(mean) if np.linalg.norm(mean) > CANCEL else None


def views(facts: dict, solids: Solids) -> None:
    """Give every step its "laid" and its "view"."""
    nodes = {n["name"]: n for n in facts["nodes"]}
    rank = ranks(facts)
    on_machine = [n["name"] for n in parts(facts)]
    home = toward(*VIEW_HOME)
    facts["view"] = [round(float(v), 4) for v in home]
    before: tuple | None = None                     # (what the step before worked on, the side it was seen from)
    for chapter in facts["build"]["chapters"]:
        for key in chapter["steps"]:
            step = facts["build"]["steps"][key]
            bodies = loose(facts, key) if step["on"] else []
            step["laid"] = laid(solids, bodies)
            about = list(dict.fromkeys([*step["nodes"], *step["lit"]]))
            there = [n for n in on_machine if rank[nodes[n]["mount"]] <= rank[key] and n not in about]
            # What stands in a line of sight: on a bench the rest of the same body, on the machine every part there.
            if step["on"]:
                sights = [([n for n in names if n in about], [n for n in names if n not in about and "hw" not in nodes[n]])
                          for names in bodies]
            else:
                sights = [(about, there)]
            sights = [(mine, others) for mine, others in sights if mine]
            along = way_on(facts, key)
            # The side of what is there that the work is on: nowhere for loose bodies, each seen on its own.
            out = np.zeros(3)
            if len(sights) == 1 and sights[0][1]:
                out[:2] = solids.outward(*sights[0])[:2]
                out /= max(1.0, float(np.linalg.norm(out)))
            sides = [toward(turn, up) for up in VIEW_ABOVE for turn in VIEW_TURNS]
            if step["on"] or (about and there and solids.bounds(about)[0][2] - solids.bounds(there)[0][2] >= BELOW_ROOM):
                sides += [toward(turn, up) for up in VIEW_BELOW for turn in VIEW_TURNS]
            if along is not None and any(float(along @ d) > 0 for d in sides):
                sides = [d for d in sides if float(along @ d) > 0]       # never from behind the work
            skins = [(solids.skin(mine), others) for mine, others in sights]
            total = sum(len(points) for points, _ in skins)
            where = (chapter["key"], tuple(step["on"]))

            def seen(d: np.ndarray) -> float:
                return 1.0 - sum(solids.hidden(points, d, others) * len(points) for points, others in skins) / total if total else 1.0

            shares = [seen(d) for d in sides]
            most = max(shares) or 1.0

            def score(share: float, d: np.ndarray) -> float:
                return (SEEN * share / most + (ALONG * float(along @ d) if along is not None else 0.0) + OUT * float(out @ d)
                        + (STAY if before is not None and before[0] == where and np.allclose(before[1], d) else 0.0)
                        + HOME * float(home @ d) - (BELOW if d[2] < 0 else 0.0))

            best = max(zip(shares, sides, strict=True), key=lambda pair: score(*pair))[1]
            step["view"] = [round(float(v), 4) for v in best]
            before = (where, best)


def add(facts: dict, meshes: dict, hardware: dict) -> None:
    """Give every node its fit, every riding part its bench_fit, and every step its "laid" and its "view"."""
    solids = Solids(meshes)
    nodes = {n["name"]: n for n in facts["nodes"]}
    rides_on = facts["build"]["rides_on"]
    for root, names in bodies(facts).items():
        obstacles = in_the_way(facts, root)
        if root in APPEARS:
            fit = dict(APPEAR)
        elif not obstacles:
            fit = dict(BASE)
        else:
            fit = way(solids, names, obstacles, render.EXPLODE.get(root), "explode", FITTED_FROM.get(root))
        for name in names:
            nodes[name]["fit"] = dict(fit)
            if name != root and name in APPEARS:
                nodes[name]["bench_fit"] = dict(APPEAR)
            elif name != root:
                nodes[name]["bench_fit"] = way(solids, [name], fitted_before(facts, name),
                                               solids.outward([name], [rides_on[name]]), declared=FITTED_FROM.get(name))
    for name, h in hardware.items():
        n = nodes[name]
        f = h.fasteners[0]
        out = tuple(-v for v in f.dir)
        if h.kind == "tnuts":
            n["fit"] = _fit(out, AC.TNUT_OUT + max(HW.tnut_size(x)[2] for x in h.fasteners), "axis")
        elif h.kind == "screws":
            there = behind_the_head(facts, name)
            reach = max(x.length for x in h.fasteners) + SCREW_OUT
            room = min(solids.free(np.asarray(x.head, float) + 0.1 * np.asarray(out, float), out, reach, there)
                       for x in h.fasteners) - SCREW_ROOM
            n["fit"] = _fit(out, room, "axis") if room >= SCREW_MIN else dict(APPEAR)
        else:
            n["fit"] = way(solids, [name], round_the_nut(facts, name), f.dir, "tip", diagonals=False,
                           margin=AC.CORRIDOR_OUT, limits=(0.0, float("inf")))
    for n in facts["nodes"]:
        n.setdefault("fit", dict(APPEAR))
    views(facts, solids)
