"""The way each node of the guide's 3D model goes on: which way it is drawn back from its place, and how far.

add(facts, meshes, hardware) gives every node of facts["nodes"] a "fit": {"dir": the unit direction it is drawn
back along, "dist": how far in mm (0: it is shown in its place), "by": the rule that chose it}. A step's 3D view
starts each of its nodes dir * dist from its place and moves it in.

A way is never assumed: it is tried against the model's meshes. Rays from points all over a body, cast along a
direction past everything already on the machine, score that direction by the share that strike something
(blocked). A direction is open when no more than CLEAR of them do.

- A part, with everything that rides on it (buildsteps.RIDES_ON), is one body. What stands in its way is every
  part that reaches the machine before it (accesscheck.BUILD_ORDER), less the parts it is pressed into
  (buildsteps.PRESSED_INTO). The first body has nothing in its way and stands where it is ("base"). Of the open
  machine axes it takes the one most along the exploded render's offset for it (render.EXPLODE, "explode"), else
  the way it lies furthest out from what is in its way ("outward"), else the clearest
  ("lowest"); where no axis is open, the clearest diagonal across two axes, if that is open ("diagonal"). Where
  the README gives the way (buildsteps.FITTED_FROM) that is the way, and may be blocked up to PAST: a close fit
  the meshes cannot tell from a clash ("declared"). A body with no open way is shown in its place ("appear"),
  as are the parts with no single way in (buildsteps.APPEARS), the belt and the cables.
- A part that rides on another has its body's fit, and a "bench_fit": its own way onto what it rides on, tried
  against the parts of its body fitted before it and chosen outward from the part it rides on (or as
  FITTED_FROM gives it).
- Screws come out along their axis, head first, as far as their length and SCREW_OUT more, or as far as the
  first thing behind their heads allows (behind_the_head); with less than SCREW_MIN of room they are shown in
  place.
- T-nuts come out through their slot's mouth: accesscheck.TNUT_OUT clear of the face.
- A nut is tried along the six machine axes against what is there when it goes in: the parts of its own body
  where its trap is in one of them (it goes in before the body reaches the machine), else the parts on the
  machine before its body. It takes the open way nearest the screw's tip side.
"""

from __future__ import annotations

from collections import defaultdict
from itertools import product

import numpy as np

import hardware as HW
import render
from tools import accesscheck as AC

from guide import buildsteps as B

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


def unit(d) -> np.ndarray:
    v = np.asarray(d, float)
    return v / np.linalg.norm(v)


class Solids:
    """The model's meshes by node name, with a ray tree built for each the first time it stands in a way."""

    def __init__(self, meshes: dict):
        self.meshes = meshes
        self._trees: dict = {}
        self._kept: list = []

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

    def bounds(self, names) -> tuple[np.ndarray, np.ndarray]:
        b = np.array([self.meshes[n].bounds for n in names])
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


def way(solids: Solids, names, obstacles, toward=None, hint: str = "outward", declared=None, diagonals: bool = True,
        margin: float = MARGIN, limits: tuple[float, float] = (NEAR, FAR)) -> dict:
    """The fit of the body `names` against `obstacles`: one tried direction, or shown in place. `toward` is the
    vector the choice among open axes leans along (named by `hint`); without one, outward from the obstacles."""
    def travel(d) -> float:
        return float(np.clip(solids.extent(names, d) + margin, *limits))

    if not obstacles:
        return _fit((0, 0, 0), 0.0, "base")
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


def bodies(facts: dict) -> dict[str, list[str]]:
    """{root: the parts that reach the machine as one with it, in the order they go on}."""
    order = AC.arrival()
    out = defaultdict(list)
    for n in sorted((n for n in facts["nodes"] if n["name"] in order), key=lambda n: order[n["name"]]):
        out[n["body"]].append(n["name"])
    return dict(out)


def in_the_way(facts: dict, root: str) -> list[str]:
    """The parts on the machine when the body of `root` goes on, less those it is pressed into."""
    order = AC.arrival()
    first = min(order[n] for n in bodies(facts)[root])
    return [n for n, k in order.items() if k < first and n not in B.PRESSED_INTO.get(root, ())]


def fitted_before(facts: dict, name: str) -> list[str]:
    """The parts of its body a riding part meets when it joins them: those its bench sub-step names before it, or
    (where no bench sub-step fits it) those that go on before it."""
    mine = bodies(facts)[next(n["body"] for n in facts["nodes"] if n["name"] == name)]
    for names in B.BENCH.values():
        if name in names and B.RIDES_ON[name] in names:
            return [n for n in names[:names.index(name)] if n in mine]
    return mine[:mine.index(name)]


def behind_the_head(facts: dict, name: str) -> list[str]:
    """The parts that are there when a fastener node's screws go in. A screw that is in before its body reaches the
    machine: its part and what that was fitted to, or (a screw of the part the others ride on) the body as the
    bench leaves it. Any other: everything on the machine once its body is, less the carriage's parts for a
    screw of a part that stands still (the carriage is run out of the way, as accesscheck's driver check has
    it)."""
    nodes = {n["name"]: n for n in facts["nodes"]}
    n = nodes[name]
    mine = bodies(facts)[n["body"]]
    if n["early"]:
        if n["owner"] != n["body"]:
            return [*fitted_before(facts, n["owner"]), n["owner"]]
        return [p for p in mine if p == n["body"] or nodes[p]["benched"]]
    order = AC.arrival()
    return [p for p, k in order.items() if k <= order[mine[-1]] and (nodes[n["owner"]]["moving"] or not nodes[p]["moving"])]


def add(facts: dict, meshes: dict, hardware: dict) -> None:
    """Give every node its fit, and every riding part its bench_fit."""
    solids = Solids(meshes)
    nodes = {n["name"]: n for n in facts["nodes"]}
    members = bodies(facts)
    for root, names in members.items():
        if root in B.APPEARS:
            fit = dict(APPEAR)
        else:
            fit = way(solids, names, in_the_way(facts, root), render.EXPLODE.get(root), "explode", B.FITTED_FROM.get(root))
        for name in names:
            nodes[name]["fit"] = dict(fit)
            if name != root and name in B.APPEARS:
                nodes[name]["bench_fit"] = dict(APPEAR)
            elif name != root:
                nodes[name]["bench_fit"] = way(solids, [name], fitted_before(facts, name),
                                               solids.outward([name], [B.RIDES_ON[name]]), declared=B.FITTED_FROM.get(name))
    for name, h in hardware.items():
        n = nodes[name]
        mine = members[n["body"]]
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
            there = mine if h.host in mine else in_the_way(facts, n["body"])
            n["fit"] = way(solids, [name], there, f.dir, "tip", diagonals=False, margin=AC.CORRIDOR_OUT,
                           limits=(0.0, float("inf")))
    for n in facts["nodes"]:
        n.setdefault("fit", dict(APPEAR))
