"""Print check: every face and every layer of a printed part, in its print orientation.

For each part (assembly.printed_parts(), turned with assembly.on_bed) it reports:

(a) LAYERS. The part is sliced at the middle of every 0.2 mm layer (z = 0.1, 0.3, ...) into a
    0.1 mm raster. A pixel of layer n is SUPPORTED when its centre lies within a 45 degree step of
    layer n-1's outline, measured to the outline itself: a 45 degree face moves 0.2 per 0.2 layer,
    and the corner where two such faces meet square moves by the diagonal of that (CORNER_STEP). An
    unsupported pixel is BRIDGED when a straight run of unsupported pixels through it (along x, y or a diagonal) ends on
    supported material of the same layer at both ends and is <= BRIDGE_MAX long, measured along
    the run between the two points of layer n-1 nearest its ends. What is left is
    reported, layer features merged across consecutive layers:
      island       a piece of layer n with no support at all and no bridge: it starts in mid-air
      long_bridge  held at both ends, but longer than BRIDGE_MAX
      overhang     held on one side only: per-layer depth (mm past layer n-1), total reach, angle
    each with its z range, xy box (bed frame AND part frame), area, the B-rep faces that bound it
    from below (index, type, feature), the normals of those faces where they bound it, and a
    severity with the rule that set it. Every overhang warns at the least, however small: what
    it is, is for a named rule to say. First-layer islands are listed with their area (under
    FIRST_ISLAND_MIN mm2 is suspect).
(b) FACES. Every face, no size cut-off: type, area, mean width (2 x area / perimeter), z range,
    normals (min / max / mean nz and three sampled triangle normals), and a class:
      bed, wall, up, overhang<=45, overhang>45, ceiling (bridge / overhang / supported), hole
      (horizontal, diameter, round roof: a concave cylinder on its side whose surface runs on
      both sides of its crown), hole_flank (a concave round that stops by 45 degrees, as a
      teardrop's), round_under (a convex round's underside), plus the tags sliver_width (< SLIVER_W), sliver_height
      (a non-horizontal face under one layer tall) and step_under_layer. Every down-facing face
      also carries what the slicer found under it (areas supported / bridged / unsupported, the
      longest bridge) and a verdict with the named rule that decided it. A face is judged by its
      steepest normal, read off its surface: flat or curved, one that leans past 45 degrees over
      a layer or more warns, whatever the layers read.
(c) THIN: walls thinner than THIN_WALL in a layer: what a 0.8 mm disc cannot fill of the slice,
    wherever a pixel of it stands clear of what the disc does fill (a piece one pixel deep is
    the raster's own step on an edge that runs across it). A wall is followed up through the
    layers by the pixels it stands on, and carries: the angle of the outline's outside corner
    at its tip where it has one; its sides (the faces its outline is cut from, with their
    normals) and how far it lies from a side that slopes at 45 degrees or flatter; and what
    its first layer lies on (material, a bridge, air). And horizontal sheets (floors/roofs) fewer than THIN_WALL/0.2 layers thick, each with
    its taper: how fast its thickness grows across it, from the surfaces over and under it.
(d) FEATURES: every face is traced to the construction step that made it. While the part is
    built, every boolean (+, -, &), move, fillet and chamfer is recorded with the line of code
    in parts/*.py that did it; a face is mapped to the operand(s) whose surface it lies on
    (latest first). A face lying on a fastener's nut or shank is also named after that fastener.

What a result still has to answer for (a layer feature that warns or fails, a face that does, a
face narrower than a line or lower than a layer, a thin wall, a thin sheet) is listed by
tools/printrules.py, which also holds the named rules that may accept one. test_printability.py
runs both over every printed part.

Usage (from Hardware/Gantry):
    .venv/bin/python tools/printcheck.py                       # every printed part -> JSON on stdout
    .venv/bin/python tools/printcheck.py --parts foot,belt_clamp --out x.json
    .venv/bin/python tools/printcheck.py --selftest            # the calibration cases
    .venv/bin/python tools/printcheck.py --summary x.json      # a short per-part table from a JSON run
Options: --res 0.1 (raster mm), --no-provenance (skip (d), faster).

    .venv/bin/python tools/printcheck.py --bambu endstop_soft_lo --workdir /tmp/x   # Bambu Studio second opinion
Second opinion (Bambu Studio CLI): bambu_slice() gives the exact headless command and what it can report.
"""

from __future__ import annotations

import argparse
import json
import linecache
import math
import os
import sys
import time
import weakref
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
from scipy import ndimage as ndi

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))

# ---------------------------------------------------------------------------------------------
# The printer (Bambu, 0.4 nozzle, 0.2 layers, PETG, no supports) and the rules, each named.
LAYER = 0.2
LINE_W = 0.4
LEAN_MAX = 45.5                # degrees from upright: a 45 degree face, and what a modelled 45 lies off it
OVERHANG_STEP = LAYER * math.tan(math.radians(LEAN_MAX))   # how far such a face moves out in a layer
BRIDGE_MAX = 25.0              # a bridge held at both ends, at most this long
HOLE_ROUND_OK = 3.0            # the house rule: a horizontal hole over 3 mm gets a teardrop
THIN_WALL = 0.8                # two lines
SLIVER_W = 0.4                 # a face narrower than one line
FIRST_ISLAND_MIN = 2.0         # mm2: a first-layer island smaller than this may not stick
# Overhang severity (per merged feature): depth = how far a layer reaches past the one below.
OVH_FAIL_DEPTH = 1.0           # a layer stepping out over 1 mm (2.5 lines) of air: a shelf, it falls
OVH_FAIL_REACH = 3.0           # a steep overhang sustained over 3 mm of reach: visible sag/curl ("messy hole")
CORNER_STEP = math.sqrt(2.0)   # where two 45 degree faces meet square in plan, the corner of each layer lies the diagonal of the
                               # two faces' steps past the corner below, with a face's own line on either side of it: that is
                               # the furthest a point of a layer may lie from the layer below. A sharper corner steps further
                               # and hangs. The layers cannot tell that corner from a face that steps as far, so a face's own
                               # angle is read off its surface (LEAN_MAX)
FACET = 0.15                   # rad: mesh() lets a facet's normal lie this far off the surface it is cut from
UPRIGHT = 0.02                 # a face whose normal's z is within this of 0 is upright (a cylinder's facets are, to 1e-3)
SLOPE_45 = math.sqrt(0.5) - 0.02  # the z of a 45 degree face's normal, less what a cone's facets lie off it
VERTEX_TURN = 0.2              # rad: the outline turns at least this much at a corner; mesh() rounds a curve in steps of 0.15
EPS_Z = 1e-4


# =============================================================================================
# (d) provenance: record how every part is built
# =============================================================================================
@dataclass(eq=False)
class Node:
    kind: str                       # leaf | add | sub | and | move | derived
    children: list = field(default_factory=list)
    shape: object = None            # leaf: the operand
    loc: object = None              # move: the Location applied
    site: str = ""                  # the code that did it
    seq: int = 0


class Prov:
    """Records booleans/moves/fillets while active; maps a shape to its Node."""

    def __init__(self):
        self.nodes: dict[int, Node] = {}
        self.seq = 0
        self.active = False
        self._orig = {}

    # -- recording ---------------------------------------------------------------------------
    def _site(self) -> str:
        f = sys._getframe(2)
        out = []
        while f is not None and len(out) < 3:
            fn = f.f_code.co_filename
            if fn.startswith(str(HERE)) and "/tools/" not in fn and "/.venv/" not in fn:
                rel = os.path.relpath(fn, HERE)
                src = linecache.getline(fn, f.f_lineno).strip()
                if not out:
                    out.append(f"{rel}:{f.f_lineno} {f.f_code.co_name}: {src[:110]}")
                else:
                    out.append(f"{rel}:{f.f_lineno} {f.f_code.co_name}")
            f = f.f_back
        return " < ".join(out) if out else "?"

    def node(self, s) -> Node:
        n = self.nodes.get(id(s))
        if n is None:
            self.seq += 1
            n = Node("leaf", shape=s, site=self._site(), seq=self.seq)
            self._set(s, n)
        return n

    def _set(self, s, n: Node):
        k = id(s)
        if k not in self.nodes:
            try:
                weakref.finalize(s, self.nodes.pop, k, None)
            except TypeError:
                pass
        self.nodes[k] = n

    def install(self):
        from build123d import Shape
        import build123d.operations_generic as og
        P = self
        o_add, o_sub, o_and, o_moved = Shape.__add__, Shape.__sub__, Shape.__and__, Shape.moved
        self._orig = {"add": o_add, "sub": o_sub, "and": o_and, "moved": o_moved}

        def mk(kind, orig):
            def op(self_, other):
                res = orig(self_, other)
                if P.active and res is not None:
                    others = [other] if not isinstance(other, (list, tuple)) else list(other)
                    kids = [P.node(self_)] + [P.node(o) for o in others if o is not None]
                    if res is self_ or any(res is o for o in others):
                        return res
                    P.seq += 1
                    P._set(res, Node(kind, kids, site=P._site(), seq=P.seq))
                return res
            return op

        def moved(self_, loc):
            res = o_moved(self_, loc)
            if P.active and id(self_) in P.nodes:
                from build123d import Plane
                l = loc.location if isinstance(loc, Plane) else loc
                P.seq += 1
                P._set(res, Node("move", [P.nodes[id(self_)]], loc=l, site="", seq=P.seq))
            return res

        Shape.__add__, Shape.__sub__, Shape.__and__, Shape.moved = mk("add", o_add), mk("sub", o_sub), mk("and", o_and), moved
        from build123d import Compound
        for nm, kind in (("__add__", "add"), ("__sub__", "sub"), ("__and__", "and")):
            if nm in Compound.__dict__:
                setattr(Compound, nm, mk(kind, Compound.__dict__[nm]))

        def derived(fn, kind):
            def w(*a, **k):
                res = fn(*a, **k)
                if P.active:
                    objs = a[0] if a else None
                    try:
                        objs = list(objs) if not hasattr(objs, "wrapped") else [objs]
                        parent = getattr(objs[0], "topo_parent", None)
                    except Exception:
                        parent = None
                    if parent is not None and id(parent) in P.nodes:
                        P.seq += 1
                        P._set(res, Node("derived", [P.nodes[id(parent)]], site=f"{kind}: " + P._site(), seq=P.seq))
                return res
            w.__wrapped_pc__ = fn
            return w

        # patch fillet/chamfer wherever a Gantry module imported them
        for mname, mod in list(sys.modules.items()):
            if mod is None:
                continue
            fn_path = getattr(mod, "__file__", "") or ""
            if not fn_path.startswith(str(HERE)) or "/.venv/" in fn_path or "/tools/" in fn_path:
                continue
            for nm, ref in (("fillet", og.fillet), ("chamfer", og.chamfer)):
                if getattr(mod, nm, None) is ref:
                    setattr(mod, nm, derived(ref, nm))

    # -- resolving -----------------------------------------------------------------------------
    def leaves(self, s):
        """Every leaf operand of shape s, moved into s's frame: (shape, path of sites, role, seq)."""
        from build123d import Location
        root = self.nodes.get(id(s))
        if root is None:
            return []
        was, self.active = self.active, False
        out, stack = [], [(root, None, (), "base")]
        try:
            while stack:
                n, loc, path, role = stack.pop()
                if n.kind == "leaf":
                    if getattr(n.shape, "_wrapped", 1) is None:
                        continue                      # an empty Part() a sum starts from
                    sh = n.shape if loc is None else self._orig["moved"](n.shape, loc)
                    out.append((sh, path + (n.site,), role, n.seq))
                elif n.kind == "move":
                    l2 = n.loc if loc is None else Location(loc.wrapped * n.loc.wrapped)
                    stack.append((n.children[0], l2, path, role))
                elif n.kind == "derived":
                    stack.append((n.children[0], loc, path + (n.site,), role))
                else:
                    for i, c in enumerate(n.children):
                        r = role if i == 0 else {"add": "added", "sub": "cut", "and": "clip"}[n.kind]
                        p = path if i == 0 else path + (n.site,)
                        stack.append((c, loc, p, r))
        finally:
            self.active = was
        return out


PROV = Prov()


# =============================================================================================
# mesh
# =============================================================================================
def mesh(part, defl: float = 0.01, ang: float = 0.15):
    """(V (n,3), T (m,3), face index per triangle (m,), faces list). Triangles wound outward."""
    from OCP.BRep import BRep_Tool
    from OCP.BRepMesh import BRepMesh_IncrementalMesh
    from OCP.TopAbs import TopAbs_REVERSED
    from OCP.TopLoc import TopLoc_Location
    BRepMesh_IncrementalMesh(part.wrapped, defl, False, ang, True)
    faces = list(part.faces())
    Vs, Ts, Fi, off = [], [], [], 0
    for i, f in enumerate(faces):
        loc = TopLoc_Location()
        tri = BRep_Tool.Triangulation_s(f.wrapped, loc)
        if tri is None:
            continue
        tr = loc.Transformation()
        nv = tri.NbNodes()
        v = np.empty((nv, 3))
        for k in range(nv):
            p = tri.Node(k + 1).Transformed(tr)
            v[k] = (p.X(), p.Y(), p.Z())
        t = np.empty((tri.NbTriangles(), 3), dtype=np.int64)
        for k in range(tri.NbTriangles()):
            a, b, c = tri.Triangle(k + 1).Get()
            t[k] = (a - 1, b - 1, c - 1)
        if f.wrapped.Orientation() == TopAbs_REVERSED:
            t = t[:, [0, 2, 1]]
        Vs.append(v)
        Ts.append(t + off)
        Fi.append(np.full(len(t), i))
        off += nv
    return np.vstack(Vs), np.vstack(Ts), np.concatenate(Fi), faces


# =============================================================================================
# slicing
# =============================================================================================
class Slicer:
    def __init__(self, V, T, res):
        self.V, self.T, self.res = V, T, res
        tz = V[T][:, :, 2]
        self.zmin, self.zmax = tz.min(1), tz.max(1)
        lo, hi = V[:, :2].min(0) - 1.0, V[:, :2].max(0) + 1.0
        self.x0, self.y0 = lo
        self.W = int(math.ceil((hi[0] - lo[0]) / res)) + 1
        self.H = int(math.ceil((hi[1] - lo[1]) / res)) + 1
        self.seg = (np.zeros((0, 2)), np.zeros((0, 2)))   # the last layer's outline: each piece's two ends ...
        self.seg_tri = np.zeros(0, np.int64)              # ... and the triangle it is cut from

    def layer(self, z):
        idx = np.nonzero((self.zmin < z) & (self.zmax > z))[0]
        mask = np.zeros((self.H, self.W), dtype=bool)
        self.seg, self.seg_tri = (np.zeros((0, 2)), np.zeros((0, 2))), np.zeros(0, np.int64)
        if len(idx) == 0:
            return mask, 0
        P = self.V[self.T[idx]]                         # (m,3,3)
        s = P[:, :, 2] - z
        pts = []
        for a, b in ((0, 1), (1, 2), (2, 0)):
            cross = (s[:, a] > 0) != (s[:, b] > 0)
            t = np.where(cross, s[:, a] / np.where(cross, s[:, a] - s[:, b], 1.0), 0.0)
            q = P[:, a, :2] + t[:, None] * (P[:, b, :2] - P[:, a, :2])
            pts.append((cross, q))
        c = np.stack([p[0] for p in pts], 1)           # (m,3)
        q = np.stack([p[1] for p in pts], 1)           # (m,3,2)
        ok = c.sum(1) == 2
        c, q = c[ok], q[ok]
        first = np.argmax(c, 1)
        c2 = c.copy()
        c2[np.arange(len(c2)), first] = False
        second = np.argmax(c2, 1)
        A = q[np.arange(len(q)), first]
        B = q[np.arange(len(q)), second]
        self.seg, self.seg_tri = (A, B), idx[ok]
        # scanline fill (even-odd)
        r = self.res
        ya, yb = (A[:, 1] - self.y0) / r - 0.5, (B[:, 1] - self.y0) / r - 0.5
        lo, hi = np.minimum(ya, yb), np.maximum(ya, yb)
        r0 = np.ceil(lo).astype(np.int64)
        r1 = np.ceil(hi).astype(np.int64) - 1            # rows with lo <= row < hi
        n = np.maximum(r1 - r0 + 1, 0)
        if n.sum() == 0:
            return mask, 0
        seg = np.repeat(np.arange(len(n)), n)
        rows = r0[seg] + (np.arange(n.sum()) - np.repeat(np.cumsum(n) - n, n))
        yy = rows + 0.5
        den = (yb - ya)[seg]
        t = (yy - 0.5 - ya[seg]) / np.where(den == 0, 1, den)
        xs = ((A[seg, 0] + t * (B[seg, 0] - A[seg, 0])) - self.x0) / r - 0.5
        order = np.lexsort((xs, rows))
        rows, xs = rows[order], xs[order]
        # pair consecutive crossings within a row
        start = np.r_[True, rows[1:] != rows[:-1]]
        grp_start = np.maximum.accumulate(np.where(start, np.arange(len(rows)), 0))
        k = np.arange(len(rows)) - grp_start
        odd_rows = 0
        cnt = np.bincount(rows - rows.min(), minlength=1)
        if (cnt % 2).any():
            odd_rows = int((cnt % 2).sum())
            bad = np.isin(rows - rows.min(), np.nonzero(cnt % 2)[0])
            rows, xs, k = rows[~bad], xs[~bad], k[~bad]
        a_i = np.nonzero(k % 2 == 0)[0]
        rr = rows[a_i]
        ca = np.ceil(xs[a_i]).astype(np.int64)
        cb = np.floor(xs[a_i + 1]).astype(np.int64)
        good = (cb >= ca) & (rr >= 0) & (rr < self.H)
        rr, ca, cb = rr[good], np.clip(ca[good], 0, self.W - 1), np.clip(cb[good], 0, self.W - 1)
        diff = np.zeros((self.H, self.W + 1), dtype=np.int32)
        np.add.at(diff, (rr, ca), 1)
        np.add.at(diff, (rr, cb + 1), -1)
        mask = np.cumsum(diff[:, :-1], 1) > 0
        return mask, odd_rows


def _runs(U, S, E, step):
    """Along axis 1: for every U pixel, the length (mm) of the gap its run of U spans and whether
    the run is held by S at both ends. Pixels lie `step` apart, and the gap's two edges lie as
    far beyond the run's first and last pixels as E says the layer below lies from those, along
    the run."""
    H, W = U.shape
    Up = np.zeros((H, W + 2), bool)
    Sp = np.zeros((H, W + 2), bool)
    Ep = np.zeros((H, W + 2))
    Up[:, 1:-1], Sp[:, 1:-1], Ep[:, 1:-1] = U, S, E
    f, s, e = Up.ravel(), Sp.ravel(), Ep.ravel()
    st = f & ~np.r_[False, f[:-1]]
    en = f & ~np.r_[f[1:], False]
    si, ei = np.nonzero(st)[0], np.nonzero(en)[0]
    length = (ei - si) * step + e[si] + e[ei]
    both = s[si - 1] & s[ei + 1]
    rid = np.cumsum(st) - 1
    L = np.zeros(f.shape)
    B = np.zeros(f.shape, bool)
    L[f] = length[rid[f]]
    B[f] = both[rid[f]]
    return L.reshape(H, W + 2)[:, 1:-1], B.reshape(H, W + 2)[:, 1:-1]


def _diag(a, anti):
    H, W = a.shape
    i, j = np.indices((H, W))
    d = (i + j) if anti else (j - i + H - 1)
    G = np.zeros((H + W - 1, H), a.dtype)
    G[d, i] = a
    return G, d, i


def bridges(U, S, res, V, limit):
    """Per U pixel: the held-both-ends run length (mm) through it along ONE direction per
    connected unsupported region (inf where that direction's run is not held at both ends).
    V is, per pixel of U, the way (x, y) from the nearest point of the layer below to the
    pixel's centre. A bridge is measured along its lines between the two points of the layer
    below nearest its ends, so one across a gap reads as the gap is wide, wherever the gap's
    edges fall between pixels.
    A slicer lays a bridge region's lines in one direction; the direction kept here is the one
    that holds the most of the region within `limit` (then the shortest longest run)."""
    per = []
    for kind in ("x", "y", "d", "a"):
        if kind == "x":
            L, B = _runs(U, S, np.abs(V[0]), res)
        elif kind == "y":
            L, B = _runs(U.T, S.T, np.abs(V[1]).T, res)
            L, B = L.T, B.T
        else:
            GU, d, i = _diag(U, kind == "a")
            GS, _, _ = _diag(S, kind == "a")
            GE, _, _ = _diag(np.abs(V[0] - V[1] if kind == "a" else V[0] + V[1]) * math.sqrt(0.5), kind == "a")
            Lg, Bg = _runs(GU, GS, GE, res * math.sqrt(2))
            L, B = Lg[d, i], Bg[d, i]
        per.append(np.where(U & B, L, np.inf))
    lab, k = ndi.label(U, structure=np.ones((3, 3)))
    best = np.full(U.shape, np.inf)
    for i, sl in enumerate(ndi.find_objects(lab)):
        cm = lab[sl] == i + 1
        score = []
        for d, mm in enumerate(per):
            v = mm[sl][cm]
            fin = v[np.isfinite(v)]
            score.append(((v <= limit).sum(), np.isfinite(v).sum(), -(fin.max() if len(fin) else 0), d))
        d = max(score)[3]
        sub = best[sl]
        sub[cm] = per[d][sl][cm]
    return best


def disk(d_px):
    """A disc d_px pixels across (its centre on a pixel corner when d_px is even)."""
    c = (d_px - 1) / 2
    y, x = np.ogrid[0:d_px, 0:d_px]
    return (x - c) ** 2 + (y - c) ** 2 <= (d_px / 2) ** 2 + 1e-9


# =============================================================================================
# the per-part check
# =============================================================================================
CAT_NONE, CAT_SUP, CAT_BRIDGE, CAT_LONG, CAT_OVH, CAT_ISLAND = range(6)
CAT_NAME = {CAT_SUP: "supported", CAT_BRIDGE: "bridged", CAT_LONG: "long_bridge", CAT_OVH: "unsupported",
            CAT_ISLAND: "island"}


def _normals(V, T):
    """(each triangle's corners, its unit normal, its area)."""
    P = V[T]
    n = np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0])
    a = np.linalg.norm(n, axis=1)
    return P, n / np.where(a > 0, a, 1)[:, None], a / 2


class Check:
    def __init__(self, bed, res=0.1, to_part=None):
        self.bed, self.res = bed, res
        self.V, self.T, self.Fi, self.faces = mesh(bed)
        self.P, self.tn, self.tarea = _normals(self.V, self.T)
        self.tnz = self.tn[:, 2]
        self.lean = {}                   # face -> (the most it leans, degrees; the height over which it leans past LEAN_MAX)
        self.steep = np.zeros(len(self.T), bool)     # per triangle: the face leans past LEAN_MAX somewhere on it
        order = np.argsort(self.Fi, kind="stable")
        for i, (a, b) in enumerate(zip(np.searchsorted(self.Fi[order], np.arange(len(self.faces))),
                                       np.searchsorted(self.Fi[order], np.arange(len(self.faces)), side="right"))):
            if b > a:
                tris = order[a:b]
                deg, tall, steep = lean(self.faces[i], self.tnz[tris], self.P[tris][:, :, 2])
                self.lean[i] = (deg, tall)
                self.steep[tris[steep]] = True
        self.txy0, self.txy1 = self.P[:, :, :2].min(1), self.P[:, :, :2].max(1)
        self.sl = Slicer(self.V, self.T, res)
        self.to_part = to_part           # bed -> part frame (callable on (x,y,z))
        self.tol = OVERHANG_STEP * CORNER_STEP + 1e-6
        # The outline is followed in pieces half a pixel long. Where a strip narrower than the raster joins the layer
        # below, the last piece of that layer may go with the strip, and a bridge's end is known to that.
        self.bridge_max = BRIDGE_MAX + res / 2
        zmax = self.V[:, 2].max()
        self.nl = int(math.floor((zmax - 0.1) / LAYER)) + 1
        self.face_slice = {}             # face -> category pixel counts, max bridge
        self.features = []
        self.thin = []
        self.thin_at = (-1, None)        # (a layer, that layer's thin pieces: each pixel its wall's place in self.thin + 1)
        self.sheets = []
        self.first = []
        self.odd_rows = 0

    def xy(self, c, r):
        return (self.sl.x0 + (c + 0.5) * self.res, self.sl.y0 + (r + 0.5) * self.res)

    def _under(self, n, comp_bbox):
        """The down-facing triangles in layer n's band under comp_bbox."""
        z1 = 0.1 + LAYER * n + EPS_Z
        z0 = z1 - LAYER
        (r0, r1, c0, c1) = comp_bbox
        xa, ya = self.xy(c0 - 2, r0 - 2)
        xb, yb = self.xy(c1 + 2, r1 + 2)
        sel = (self.tnz < -1e-3) & (self.sl.zmax > z0 - 0.05) & (self.sl.zmin < z1 + 0.05)
        sel &= (self.txy1[:, 0] >= xa) & (self.txy0[:, 0] <= xb) & (self.txy1[:, 1] >= ya) & (self.txy0[:, 1] <= yb)
        return np.nonzero(sel)[0]

    def _accumulate_faces(self, n, cat, blen):
        """For every down-facing triangle that has surface in layer n's band, sample the category
        raster at the pixels under it whose surface height lies in the band."""
        z1 = 0.1 + LAYER * n + EPS_Z
        z0 = z1 - LAYER
        sel = np.nonzero((self.tnz < -1e-3) & (self.sl.zmax > z0) & (self.sl.zmin < z1))[0]
        steep = self.steep
        r = self.res
        for t in sel:
            tri = self.P[t]
            fi = int(self.Fi[t])
            xs, ys = tri[:, 0], tri[:, 1]
            c0 = int(math.floor((xs.min() - self.sl.x0) / r - 0.5)); c1 = int(math.ceil((xs.max() - self.sl.x0) / r - 0.5))
            r0 = int(math.floor((ys.min() - self.sl.y0) / r - 0.5)); r1 = int(math.ceil((ys.max() - self.sl.y0) / r - 0.5))
            c0, r0 = max(c0, 0), max(r0, 0)
            c1, r1 = min(c1, self.sl.W - 1), min(r1, self.sl.H - 1)
            if c1 < c0 or r1 < r0:
                continue
            cc, rr = np.meshgrid(np.arange(c0, c1 + 1), np.arange(r0, r1 + 1))
            px = self.sl.x0 + (cc + 0.5) * r
            py = self.sl.y0 + (rr + 0.5) * r
            (x1, y1, zA), (x2, y2, zB), (x3, y3, zC) = tri
            det = (y2 - y3) * (x1 - x3) + (x3 - x2) * (y1 - y3)
            if abs(det) < 1e-12:
                # a vertical-ish sliver: sample its xy centroid
                cx, cy = xs.mean(), ys.mean()
                ci, ri = int(round((cx - self.sl.x0) / r - 0.5)), int(round((cy - self.sl.y0) / r - 0.5))
                if 0 <= ri < self.sl.H and 0 <= ci < self.sl.W:
                    self._add_face(fi, steep[t], cat[ri:ri + 1, ci:ci + 1], blen[ri:ri + 1, ci:ci + 1])
                continue
            l1 = ((y2 - y3) * (px - x3) + (x3 - x2) * (py - y3)) / det
            l2 = ((y3 - y1) * (px - x3) + (x1 - x3) * (py - y3)) / det
            l3 = 1 - l1 - l2
            inside = (l1 >= -1e-9) & (l2 >= -1e-9) & (l3 >= -1e-9)
            zz = l1 * zA + l2 * zB + l3 * zC
            inside &= (zz > z0) & (zz <= z1)
            if not inside.any():
                # tiny triangle: take its nearest pixel
                ci, ri = int(round((xs.mean() - self.sl.x0) / r - 0.5)), int(round((ys.mean() - self.sl.y0) / r - 0.5))
                zc = tri[:, 2].mean()
                if z0 < zc <= z1 and 0 <= ri < self.sl.H and 0 <= ci < self.sl.W:
                    self._add_face(fi, steep[t], cat[ri:ri + 1, ci:ci + 1], blen[ri:ri + 1, ci:ci + 1])
                continue
            sub = cat[r0:r1 + 1, c0:c1 + 1][inside]
            bl = blen[r0:r1 + 1, c0:c1 + 1][inside]
            self._add_face(fi, steep[t], sub, bl)

    def _add_face(self, fi, steep, sub, bl):
        """`steep`: the pixels lie under a piece of the face that leans past LEAN_MAX."""
        d = self.face_slice.setdefault(fi, {"px": np.zeros(6, np.int64), "steep_px": np.zeros(6, np.int64), "bridge_max": 0.0})
        sub = np.asarray(sub).ravel()
        d["px"] += np.bincount(sub, minlength=6)[:6]
        if steep:
            d["steep_px"] += np.bincount(sub, minlength=6)[:6]
        bl = np.asarray(bl).ravel()
        b = bl[np.isfinite(bl) & (bl > 0)]
        if len(b):
            d["bridge_max"] = max(d["bridge_max"], float(b.max()))

    def run(self):
        r = self.res
        prev = None
        run = np.zeros((self.sl.H, self.sl.W), np.int32)
        start = np.zeros((self.sl.H, self.sl.W), np.int32)
        open_feats = []
        k_open = disk(int(round(THIN_WALL / r)))    # what a wall of two lines just holds: a wall of exactly THIN_WALL is not thin
        empty = np.zeros((self.sl.H, self.sl.W), np.float64)
        for n in range(self.nl):
            z = 0.1 + LAYER * n + EPS_Z
            under = (self.sl.seg, self.sl.seg_tri)  # the outline of the layer below
            A, odd = self.sl.layer(z)
            self.odd_rows += odd
            if n == 0:
                lab, k = ndi.label(A, structure=np.ones((3, 3)))
                for i, sl in enumerate(ndi.find_objects(lab)):
                    area = float((lab[sl] == i + 1).sum() * r * r)
                    x0, y0 = self.xy(sl[1].start, sl[0].start)
                    x1, y1 = self.xy(sl[1].stop - 1, sl[0].stop - 1)
                    self.first.append({"area_mm2": round(area, 3), "bed_xy": [round(x0, 2), round(y0, 2), round(x1, 2), round(y1, 2)],
                                       "suspect": area < FIRST_ISLAND_MIN})
            # vertical sheets: material ending at this layer after a short run
            if prev is not None:
                ends = prev & ~A
                if ends.any():
                    thinv = ends & (run < int(round(THIN_WALL / LAYER)))
                    if thinv.any():
                        self._sheet(n, thinv, run, start, prev & ~thinv)
            same = prev is not None and np.array_equal(A, prev)
            newrun = np.where(A, (run + 1) if prev is not None else 1, 0)
            start = np.where(A & ((prev if prev is not None else np.zeros_like(A)) == False), n, start)  # noqa: E712
            run = newrun
            if same:
                for f in self.thin:                 # a wall that is thin in a layer is thin in the same layer again
                    if f["n1"] == n - 1:
                        f["n1"], f["layers"] = n, f["layers"] + 1
                if self.thin_at[0] == n - 1:
                    self.thin_at = (n, self.thin_at[1])
                prev = A
                continue
            hung = n > 0 and A.any()                # a layer with one under it: what of it is held, and how
            cat = np.where(A, CAT_SUP, CAT_NONE).astype(np.int64)
            blen = empty
            if hung:
                D, V = self._steps(A, prev, under)
                U = A & (D > self.tol)
                if U.any():
                    S = A & ~U
                    best = bridges(U, S, r, V, self.bridge_max)
                    ok = U & (best <= self.bridge_max)
                    longb = U & ~ok & np.isfinite(best)
                    rest = U & ~ok & ~longb
                    cat[ok] = CAT_BRIDGE
                    cat[longb] = CAT_LONG
                    # islands: a piece of layer n with no supported or bridged pixel
                    labA, _ = ndi.label(A, structure=np.ones((3, 3)))
                    held = np.unique(labA[S | ok | longb])
                    isl = rest & ~np.isin(labA, held)
                    cat[rest] = CAT_OVH
                    cat[isl] = CAT_ISLAND
                    blen = np.where(np.isfinite(best), best, 0.0)
                    for m, kind in ((isl, "island"), (rest & ~isl, "overhang"), (longb, "long_bridge"), (ok, "bridge")):
                        if not m.any():
                            continue
                        lab, k = ndi.label(m, structure=np.ones((3, 3)))
                        for i, sl in enumerate(ndi.find_objects(lab)):
                            cm = lab[sl] == i + 1
                            area = float(cm.sum() * r * r)
                            depth = float(D[sl][cm].max())
                            bmax = float(best[sl][cm][np.isfinite(best[sl][cm])].max()) if kind in ("bridge", "long_bridge") else 0.0
                            bbox = (sl[0].start, sl[0].stop - 1, sl[1].start, sl[1].stop - 1)
                            self._merge(open_feats, n, kind, bbox, area, depth, bmax)
            # (c) thin walls in this layer
            if A.any():
                op = ndi.binary_opening(A, structure=k_open)
                thin = A & ~op
                if thin.any():
                    self._thin(n, thin, op, A, cat, blen)
            if hung:
                self._accumulate_faces(n, cat, blen)
            prev = A
        if prev is not None:                        # what the last layer leaves thin has nothing above it either
            thinv = prev & (run < int(round(THIN_WALL / LAYER)))
            if thinv.any():
                self._sheet(self.nl, thinv, run, start, prev & ~thinv)
        # close everything
        self.features = [f for f in open_feats]
        return self

    def _steps(self, A, prev, under):
        """(per pixel, how far layer A steps out there past the layer below; per pixel past the
        limit, the way (x, y) to its centre from the nearest point of the layer below), both
        measured to that layer's outline itself (`prev` is the layer below, `under` its outline).
        Between pixel centres a step reads up to a pixel long or short, which on a 45 degree face
        that runs across the raster is the difference between held and hanging, and a corner's
        tip is narrower than any pixel. So a pixel whose centre reads as past the limit is
        measured again from its centre, and every point of A's own outline that lies past the
        limit gives its step to the pixel of A nearest it."""
        from scipy.spatial import cKDTree
        D = ndi.distance_transform_edt(~prev) * self.res if prev.any() else np.full(A.shape, np.inf)
        V = np.zeros((2, *A.shape))
        a, b = self._pieces(*under)
        if len(a) == 0:
            return D, V
        q = np.unique(np.vstack(self._pieces(self.sl.seg, self.sl.seg_tri)), axis=0)
        far = D[self._pixel(q)] > self.tol - self.res * math.sqrt(0.5)     # no pixel of the layer below within the limit of it
        rr, cc = np.nonzero(A & (D > self.tol))
        if len(rr) + far.sum() == 0:
            return D, V
        ends = cKDTree(np.vstack([a, b]))

        def past(pts):
            """The way to each point from the nearest point of the layer below's outline, and how far that is."""
            near = ends.query(pts, k=2)[1] % len(a)        # the two pieces that meet at the nearest end
            v = np.stack([pts - _nearest_on(pts, a[near[:, k]], b[near[:, k]]) for k in (0, 1)])
            v = v[np.linalg.norm(v, axis=2).argmin(0), np.arange(len(pts))]
            d = np.linalg.norm(v, axis=1)
            # One of those is the nearest piece, or where the outline turns one a hair nearer lies beside them (by
            # sqrt(tol^2 + (res / 4)^2) - tol at the most). Only at the limit does that decide anything: there, every piece.
            for i in np.nonzero((d > self.tol) & (d <= math.hypot(self.tol, self.res / 4)))[0]:
                every = pts[i] - _nearest_on(pts[i], a, b)
                v[i] = every[np.linalg.norm(every, axis=1).argmin()]
            return v, np.linalg.norm(v, axis=1)
        v, d = past(np.vstack([np.column_stack(self.xy(cc, rr)), q[far]]))
        D[rr, cc], V[:, rr, cc] = d[:len(rr)], v[:len(rr)].T
        q, step = q[far][d[len(rr):] > self.tol], d[len(rr):][d[len(rr):] > self.tol]
        if len(q):
            r_at, c_at, reach = self._nearest(A, q)
            r_at, c_at, step = r_at[np.isfinite(reach)], c_at[np.isfinite(reach)], step[np.isfinite(reach)]
            v, d = past(np.column_stack(self.xy(c_at, r_at)))
            D[r_at, c_at], V[:, r_at, c_at] = d, v.T
            np.maximum.at(D, (r_at, c_at), step)
        return D, V

    def _pieces(self, outline, tri):
        """A layer's outline (the two ends of each straight piece it is cut in, and the triangle
        each is cut from) as pieces no longer than half a pixel, less those with under a pixel
        of material behind them.

        A strip narrower than the raster has an outline and no pixel: the first of a slope that
        starts within the layer, the last of one that closes. It is no line a nozzle lays, it
        holds nothing up and nothing of it hangs. A piece bounds material where a line a pixel
        long, drawn in from its middle square to it, crosses no outline. A corner sharper than
        square loses the first piece or two of its tip by that, in this layer as in the next,
        and the step between two corners so cut is the step between their tips."""
        from scipy.spatial import cKDTree
        a, b = outline
        pts, seg = _along(a, b, self.res / 2)
        one = (seg[:-1] == seg[1:]) & (pts[:-1] != pts[1:]).any(1)
        a, b, n = pts[:-1][one], pts[1:][one], self.tn[tri[seg[:-1][one]], :2]
        if len(a) == 0:
            return a, b
        mid = (a + b) / 2
        probe = mid - self.res * n / np.linalg.norm(n, axis=1)[:, None]
        # a piece that crosses a probe has its middle within half a probe and half a piece of the probe's middle
        near = cKDTree((mid + probe) / 2).sparse_distance_matrix(cKDTree(mid), 0.75 * self.res + 1e-9, output_type="ndarray")
        i, j = near["i"], near["j"]
        thin = np.zeros(len(a), bool)
        thin[i[_cross(mid[i], probe[i], a[j], b[j])]] = True
        return a[~thin], b[~thin]

    def _nearest(self, layer, q):
        """(row, column, distance) of the pixel of `layer` whose centre is nearest each point of
        q, looked for as far as a 45 degree step reaches; the distance is inf where there is none."""
        h = int(math.ceil(self.tol / self.res)) + 1
        rows, cols = self._pixel(q)
        dr, dc = np.mgrid[-h:h + 1, -h:h + 1]
        r, c = rows[:, None, None] + dr, cols[:, None, None] + dc
        x, y = self.xy(c, r)
        d = np.where(np.pad(layer, h)[r + h, c + h], np.hypot(x - q[:, 0, None, None], y - q[:, 1, None, None]), np.inf)
        k = (np.arange(len(q)), d.reshape(len(q), -1).argmin(1))
        return r.reshape(len(q), -1)[k], c.reshape(len(q), -1)[k], d.reshape(len(q), -1)[k]

    def _pixel(self, q):
        """(row, column) of the pixel each point of q lies in."""
        return (np.clip(np.floor((q[:, 1] - self.sl.y0) / self.res).astype(np.int64), 0, self.sl.H - 1),
                np.clip(np.floor((q[:, 0] - self.sl.x0) / self.res).astype(np.int64), 0, self.sl.W - 1))

    # -- merging per-layer pieces into features ------------------------------------------------
    def _merge(self, feats, n, kind, bbox, area, depth, bmax):
        r0, r1, c0, c1 = bbox
        for f in feats:
            if f["kind"] != kind or f["n1"] < n - 1:
                continue
            R0, R1, C0, C1 = f["bbox"]
            if r0 <= R1 + 3 and R0 <= r1 + 3 and c0 <= C1 + 3 and C0 <= c1 + 3 and f["n1"] >= n - 1:
                f["bbox"] = (min(r0, R0), max(r1, R1), min(c0, C0), max(c1, C1))
                if f["n1"] != n:
                    f["layers"] += 1
                    f["reach"] += f["_ld"]
                    f["_ld"] = depth
                else:
                    f["_ld"] = max(f["_ld"], depth)
                f["n1"] = n
                f["area"] += area
                f["depth"] = max(f["depth"], depth)
                f["bridge"] = max(f["bridge"], bmax)
                f["_pieces"].append((n, bbox))
                return f
        feats.append({"kind": kind, "n0": n, "n1": n, "bbox": bbox, "area": area, "depth": depth, "layers": 1,
                      "reach": 0.0, "_ld": depth, "bridge": bmax, "_pieces": [(n, bbox)]})
        return feats[-1]

    def _corner(self, A, tip):
        """The outside corner of layer A's outline at `tip` (the xy of a thin piece's furthest
        pixel), in degrees: the arc of a circle two lines in radius about the corner's vertex
        that lies in material. None where the outline has no vertex there (it runs straight or
        round past the tip) or the vertex is an inside corner."""
        SA, SB = self.sl.seg
        reach = THIN_WALL + 3 * self.res
        tip = np.array(tip)
        near = np.minimum(np.linalg.norm(SA - tip, axis=1), np.linalg.norm(SB - tip, axis=1)) <= reach
        SA, SB = SA[near], SB[near]
        # The outline's vertices are told apart to a tenth of a pixel: a face a few microns wide puts two or three of
        # its own at a corner, and the corner is the one they make together.
        ends: dict[tuple, list] = {}
        for a, b in zip(SA, SB):
            ka, kb = tuple(np.round(a, 2)), tuple(np.round(b, 2))
            if ka != kb:
                ends.setdefault(ka, []).append(b - a)
                ends.setdefault(kb, []).append(a - b)
        best = None
        for v, legs in ends.items():
            if len(legs) != 2 or np.linalg.norm(np.array(v) - tip) > 2.5 * self.res:
                continue
            u1, u2 = (g / np.linalg.norm(g) for g in legs)
            turn = math.pi - math.acos(float(np.clip(u1 @ u2, -1.0, 1.0)))
            into = u1 + u2
            if turn < VERTEX_TURN or np.linalg.norm(into) < 1e-9 or (best is not None and turn <= best[0]):
                continue
            into = into / np.linalg.norm(into)
            if self._solid(A, np.array(v) + 1.5 * self.res * into):
                best = (turn, np.array(v), math.atan2(into[1], into[0]))
        if best is None:
            return None
        _, v, into = best
        # where the outline crosses the circle about v
        d, f = SB - SA, SA - v
        a, b, c = (d * d).sum(1), 2 * (f * d).sum(1), (f * f).sum(1) - THIN_WALL ** 2
        disc = b * b - 4 * a * c
        angles = []
        for sgn in (-1.0, 1.0):
            t = (-b + sgn * np.sqrt(np.where(disc > 0, disc, 0.0))) / (2 * a)
            q = (f + t[:, None] * d)[(disc > 0) & (t >= 0) & (t < 1)]
            angles += [math.atan2(y, x) for x, y in q]
        if len(angles) < 2:
            return None
        rel = sorted((g - into) % (2 * math.pi) for g in angles)        # measured round from the way into the corner
        arc = rel[0] + 2 * math.pi - rel[-1]                             # the arc that way lies in
        mid = into + (rel[0] - (2 * math.pi - rel[-1])) / 2
        if not self._solid(A, v + THIN_WALL * np.array([math.cos(mid), math.sin(mid)])):
            return None
        return math.degrees(arc)

    def _solid(self, A, q) -> bool:
        c, r = int(math.floor((q[0] - self.sl.x0) / self.res)), int(math.floor((q[1] - self.sl.y0) / self.res))
        return 0 <= r < self.sl.H and 0 <= c < self.sl.W and bool(A[r, c])

    def _thin(self, n, thin, op, A, cat, blen):
        """The pieces of layer A that a disc two lines across cannot fill, each added to the wall
        it continues: the one whose piece in the layer below it lies on, within the three pixels
        a 45 degree face moves in a layer and the raster's one. `cat` and `blen` say how the
        layer is held (run()): a wall keeps what lies under its first layer. Each piece also
        keeps its sides: the faces the layer's outline is cut from where it runs along the
        piece, with their normals there."""
        lab, k = ndi.label(thin, structure=np.ones((3, 3)))
        r = self.res
        out = ndi.distance_transform_edt(~op) * r if op.any() else np.full(op.shape, np.inf)
        below = self.thin_at[1] if self.thin_at[0] == n - 1 else None
        here = np.zeros(thin.shape, np.int32)
        outline = None
        for i, sl in enumerate(ndi.find_objects(lab)):
            cm = lab[sl] == i + 1
            reach = float(out[sl][cm].max())
            if reach <= r * math.sqrt(2) + 1e-6:    # no pixel of it but touches what the disc fills: the raster's own
                continue                            # step on an edge that runs across it, and no piece of the part
            bbox = (sl[0].start, sl[0].stop - 1, sl[1].start, sl[1].stop - 1)
            f = None
            if below is not None:
                wide = (slice(max(sl[0].start - 3, 0), sl[0].stop + 3), slice(max(sl[1].start - 3, 0), sl[1].stop + 3))
                grown = np.zeros(below[wide].shape, bool)
                grown[sl[0].start - wide[0].start:sl[0].stop - wide[0].start, sl[1].start - wide[1].start:sl[1].stop - wide[1].start] = cm
                under = below[wide][ndi.binary_dilation(grown, iterations=3)]
                if under.any():
                    f = self.thin[np.bincount(under[under > 0]).argmax() - 1]
            if f is None:
                f = {"n0": n, "n1": n, "bbox": bbox, "area": 0.0, "depth": 0.0, "layers": 1, "_corners": [], "_sides": set(),
                     "_under": np.zeros(6, np.int64), "_bridge": 0.0, "_off": {"rising": 0.0, "falling": 0.0}}
                self.thin.append(f)
            R0, R1, C0, C1 = f["bbox"]
            f["bbox"] = (min(bbox[0], R0), max(bbox[1], R1), min(bbox[2], C0), max(bbox[3], C1))
            f["layers"] += f["n1"] != n
            f["n1"] = n
            f["area"] += float(cm.sum() * r * r)
            f["depth"] = max(f["depth"], reach)
            here[sl][cm] = next(k for k, g in enumerate(self.thin) if g is f) + 1
            tip = np.unravel_index(np.argmax(np.where(cm, out[sl], -1.0)), cm.shape)
            f["_corners"].append(self._corner(A, self.xy(sl[1].start + tip[1], sl[0].start + tip[0])))
            if f["n0"] == n:
                f["_under"] += np.bincount(cat[sl][cm], minlength=6)[:6]
                f["_bridge"] = max(f["_bridge"], float(blen[sl][cm].max()))
            if outline is None:
                outline = self._outline()
            sides, off = self._sides(sl, cm, outline)
            f["_sides"].update((n, *side) for side in sides)
            f["_off"] = {k: max(f["_off"][k], off[k]) for k in off}
        self.thin_at = (n, here)

    def _outline(self):
        """Points along the layer's outline, half a pixel apart at the most: (row, column, the
        triangle the outline is cut from there), in order of row, and where each row starts."""
        q, seg = _along(*self.sl.seg, self.res / 2)
        rows, cols = self._pixel(q)
        order = np.argsort(rows, kind="stable")
        rows, cols, tri = rows[order], cols[order], self.sl.seg_tri[seg][order]
        return rows, cols, tri, np.searchsorted(rows, np.arange(self.sl.H + 1))

    def _sides(self, sl, cm, outline):
        """(the sides of one thin piece (cm, within the slice sl of the raster): every (face, its
        normal) the outline is cut from in a pixel of the piece or one beside it; how far the
        piece's furthest pixel lies from a side that gains a line's width in two layers or
        faster, "rising" for one that leans out as it goes up and "falling" for one that leans
        in, inf where it has none)."""
        rows, cols, tri, row_at = outline
        r0, c0 = max(sl[0].start - 1, 0), max(sl[1].start - 1, 0)
        r1, c1 = min(sl[0].stop + 1, self.sl.H), min(sl[1].stop + 1, self.sl.W)
        near = np.zeros((r1 - r0, c1 - c0), bool)
        near[sl[0].start - r0:sl[0].stop - r0, sl[1].start - c0:sl[1].stop - c0] = cm
        near = ndi.binary_dilation(near, structure=np.ones((3, 3)))
        a, b = row_at[r0], row_at[r1]
        rr, cc, tt = rows[a:b], cols[a:b], tri[a:b]
        inside = (cc >= c0) & (cc < c1)
        rr, cc, tt = rr[inside] - r0, cc[inside] - c0, tt[inside]
        at = near[rr, cc]
        rr, cc, hit = rr[at], cc[at], tt[at]
        off = {"rising": math.inf, "falling": math.inf}
        if len(hit) == 0:
            return [], off
        rows_ = np.unique(np.column_stack([self.Fi[hit], self.tn[hit].round(3)]), axis=0)
        mine = np.zeros(near.shape, bool)
        mine[sl[0].start - r0:sl[0].stop - r0, sl[1].start - c0:sl[1].stop - c0] = cm
        for way, slopes in (("rising", self.tnz[hit] <= -SLOPE_45), ("falling", self.tnz[hit] >= SLOPE_45)):
            if slopes.any():
                air = np.ones(near.shape, bool)
                air[rr[slopes], cc[slopes]] = False
                off[way] = float(ndi.distance_transform_edt(air)[mine].max() * self.res)
        return [(int(u[0]), float(u[1]), float(u[2]), float(u[3])) for u in rows_], off

    def _sheet(self, n, m, run, start, beside):
        """`beside` is the rest of the layer the sheet ends in: material that goes on up, or has
        come up further. A column of the raster is part of a sheet only where a surface ends it
        and a surface starts it. One that no surface crosses is a pixel of the outline on an
        upright wall, which the raster puts inside in one layer and outside in the next."""
        lab, k = ndi.label(m, structure=np.ones((3, 3)))
        r = self.res
        out = ndi.distance_transform_edt(~beside) * r if beside.any() else np.full(m.shape, np.inf)
        for i, sl in enumerate(ndi.find_objects(lab)):
            rr, cc = np.nonzero(lab[sl] == i + 1)
            rr, cc = rr + sl[0].start, cc + sl[1].start
            rate = self._taper(n, rr, cc, start)
            real = np.isfinite(rate)
            if not real.any():
                continue
            rr, cc, rate = rr[real], cc[real], rate[real]
            reach = float(out[rr, cc].max())
            self.sheets.append({"z_top": round(LAYER * n, 2), "thickness": round(float(run[rr, cc].min() * LAYER), 2),
                                "from_bed": int(start[rr, cc].min()) == 0, "area_mm2": round(float(len(rr) * r * r), 3),
                                "bbox_bed": self._bb((rr.min(), rr.max(), cc.min(), cc.max())),
                                "out_mm": round(reach, 2) if math.isfinite(reach) else None,
                                "taper": round(min(float(rate.min()), 99.0), 2)})

    def _taper(self, n, rr, cc, start):
        """Per column, the rate at which a sheet's thickness grows across it there, mm per mm.
        The sheet's material ends under layer n at pixels (rr, cc). A column's thickness is the
        surface over it less the surface under it, so it grows at the difference of their two
        slopes: 0 for a skin between two level faces, 1 where a 45 degree slope runs out onto a
        level face. nan where no surface ends the column, or none starts it."""
        xs, ys = self.sl.x0 + (cc + 0.5) * self.res, self.sl.y0 + (rr + 0.5) * self.res
        top = self._slope(xs, ys, 0.1 + LAYER * (n - 1), 0.1 + LAYER * n, True)
        bot = np.full((len(xs), 2), np.nan)
        st = start[rr, cc]
        for s in np.unique(st):
            m = st == s
            bot[m] = self._slope(xs[m], ys[m], 0.1 + LAYER * (s - 1), 0.1 + LAYER * s, False)
        return np.linalg.norm(top - bot, axis=1)

    def _slope(self, xs, ys, z0, z1, up):
        """Per point (xs, ys): the slope (dz/dx, dz/dy) of the surface that faces up (or down) and
        crosses the vertical through the point between z0 and z1; nan where there is none."""
        out = np.full((len(xs), 2), np.nan)
        facing = (self.tnz > 1e-6) if up else (self.tnz < -1e-6)
        sel = np.nonzero(facing & (self.sl.zmax >= z0 - EPS_Z) & (self.sl.zmin <= z1 + 2 * EPS_Z)
                         & (self.txy1[:, 0] >= xs.min()) & (self.txy0[:, 0] <= xs.max())
                         & (self.txy1[:, 1] >= ys.min()) & (self.txy0[:, 1] <= ys.max()))[0]
        if len(sel) == 0:
            return out
        T = self.P[sel]
        (x1, y1, za), (x2, y2, zb), (x3, y3, zc) = (T[:, k].T for k in range(3))
        det = (y2 - y3) * (x1 - x3) + (x3 - x2) * (y1 - y3)
        det = np.where(np.abs(det) < 1e-12, np.nan, det)
        grad = -self.tn[sel, :2] / self.tn[sel, 2:3]
        step = max(1, 2_000_000 // len(sel))
        for i in range(0, len(xs), step):
            px, py = xs[i:i + step, None], ys[i:i + step, None]
            l1 = ((y2 - y3) * (px - x3) + (x3 - x2) * (py - y3)) / det
            l2 = ((y3 - y1) * (px - x3) + (x1 - x3) * (py - y3)) / det
            l3 = 1 - l1 - l2
            zz = l1 * za + l2 * zb + l3 * zc
            hit = (l1 >= -1e-9) & (l2 >= -1e-9) & (l3 >= -1e-9) & (zz >= z0 - EPS_Z) & (zz <= z1 + 2 * EPS_Z)
            got = hit.any(1)
            out[i:i + step][got] = grad[np.argmax(hit, 1)[got]]
        return out

    def _bb(self, bbox):
        r0, r1, c0, c1 = bbox
        x0, y0 = self.xy(c0, r0)
        x1, y1 = self.xy(c1, r1)
        return [round(x0 - self.res / 2, 2), round(y0 - self.res / 2, 2), round(x1 + self.res / 2, 2), round(y1 + self.res / 2, 2)]

    def feature_report(self, labels):
        out = []
        for f in self.features:
            if f["kind"] == "bridge":
                continue
            tris = np.unique(np.concatenate([self._under(n, bb) for n, bb in f["_pieces"]]))
            faces = {int(i) for i in self.Fi[tris]}
            under = np.unique(np.column_stack([self.Fi[tris], self.tn[tris].round(3)]), axis=0) if len(tris) else []
            reach = f["reach"] + f["_ld"]
            sev, rule = severity(f["kind"], f["depth"], reach, f["bridge"])
            bb = self._bb(f["bbox"])
            z0, z1 = round(LAYER * f["n0"], 2), round(LAYER * (f["n1"] + 1), 2)
            ent = {"kind": f["kind"], "severity": sev, "rule": rule, "z": [z0, z1], "layers": f["layers"],
                   "bbox_bed": bb, "area_mm2": round(f["area"], 3), "max_layer_depth": round(f["depth"], 2),
                   "reach": round(reach, 2),
                   "angle_deg": round(math.degrees(math.atan2(reach, max(z1 - z0, LAYER))), 1) if f["kind"] == "overhang" else None,
                   "bridge_mm": round(f["bridge"], 2) if f["kind"] == "long_bridge" else None,
                   "faces": sorted(faces),
                   "normals": [[int(u[0]), float(u[1]), float(u[2]), float(u[3])] for u in under],
                   "features": sorted({labels.get(i, "?") for i in faces})[:6]}
            if self.to_part:
                a = self.to_part((bb[0], bb[1], z0)); b = self.to_part((bb[2], bb[3], z1))
                ent["bbox_part"] = [round(min(a[i], b[i]), 2) for i in range(3)] + [round(max(a[i], b[i]), 2) for i in range(3)]
            out.append(ent)
        return out

    def thin_report(self):
        out = []
        for f in self.thin:
            out.append({"z": [round(LAYER * f["n0"], 2), round(LAYER * (f["n1"] + 1), 2)], "bbox_bed": self._bb(f["bbox"]),
                        "area_mm2_sum": round(f["area"], 3), "layers": f["layers"],
                        "out_mm": round(f["depth"], 2) if math.isfinite(f["depth"]) else None,
                        # the sharpest corner it has in any layer; None when some layer of it is no corner at all
                        "corner_deg": None if None in f["_corners"] else round(min(f["_corners"]), 1),
                        # what lies under its first layer, mm2 by how the layer check found it held, and the longest bridge there
                        "under": {CAT_NAME[c]: round(float(f["_under"][c] * self.res ** 2), 3) for c in range(1, 6) if f["_under"][c]},
                        "under_bridge_mm": round(f["_bridge"], 2),
                        # its sides: [the layer's bed z, the face, that face's normal there], every layer it was measured in
                        "sides": [[round(LAYER * n, 2), i, *nrm] for n, i, *nrm in sorted(f["_sides"])],
                        # how far its furthest pixel, in any layer, lies from a side that leans out as it rises at 45 degrees
                        # or flatter ("rising"), or leans in ("falling"); None where some layer of it has no such side
                        "off_slope_mm": {k: round(v, 2) if math.isfinite(v) else None for k, v in f["_off"].items()}})
        return out


def _along(a, b, step):
    """(points along the straight pieces a-b, both ends of each and no two further apart than
    `step`; the piece each lies on)."""
    k = np.maximum(np.ceil(np.linalg.norm(b - a, axis=1) / step).astype(np.int64), 1) + 1
    seg = np.repeat(np.arange(len(k)), k)
    t = (np.arange(k.sum()) - np.repeat(np.cumsum(k) - k, k)) / np.repeat(k - 1, k)
    return a[seg] + t[:, None] * (b - a)[seg], seg


def _cross(p, c, a, b):
    """The straight line from p to c crosses the straight piece a-b, other than at p itself."""
    r, s, w = c - p, b - a, a - p
    den = r[..., 0] * s[..., 1] - r[..., 1] * s[..., 0]
    den = np.where(np.abs(den) < 1e-15, np.nan, den)                 # parallel: no crossing
    t = (w[..., 0] * s[..., 1] - w[..., 1] * s[..., 0]) / den
    u = (w[..., 0] * r[..., 1] - w[..., 1] * r[..., 0]) / den
    return (t > 1e-6) & (t <= 1.0) & (u >= 0.0) & (u <= 1.0)


def _nearest_on(q, a, b):
    """The point of the straight piece(s) a-b nearest point(s) q."""
    d = b - a
    t = np.clip(((q - a) * d).sum(-1) / np.where((d * d).sum(-1) > 0, (d * d).sum(-1), 1.0), 0.0, 1.0)
    return a + t[..., None] * d


def severity(kind, depth, reach, bridge):
    if kind == "island":
        return "fail", "ISLAND: a piece of the layer with nothing under it and no bridge: it is printed in mid-air"
    if kind == "long_bridge":
        return "fail", f"BRIDGE_MAX: held at both ends but {bridge:.1f} > {BRIDGE_MAX} mm"
    if depth > OVH_FAIL_DEPTH or reach > OVH_FAIL_REACH:
        return "fail", f"OVH_FAIL: a layer steps {depth:.2f} mm out (> {OVH_FAIL_DEPTH}) or reaches {reach:.2f} mm in all (> {OVH_FAIL_REACH})"
    return "warn", f"OVH_WARN: steeper than 45 deg, {depth:.2f} mm past the layer below at most, {reach:.2f} mm reach"


# =============================================================================================
# (b) faces
# =============================================================================================
def _surface(f):
    from OCP.BRepAdaptor import BRepAdaptor_Surface
    from OCP.GeomAbs import GeomAbs_Cylinder, GeomAbs_Cone, GeomAbs_Torus
    s = BRepAdaptor_Surface(f.wrapped)
    t = s.GetType()
    if t == GeomAbs_Cylinder:
        c = s.Cylinder()
        d = c.Axis().Direction(); l = c.Axis().Location()
        return {"radius": c.Radius(), "axis": (d.X(), d.Y(), d.Z()), "loc": (l.X(), l.Y(), l.Z())}
    if t == GeomAbs_Cone:
        c = s.Cone()
        d = c.Axis().Direction()
        return {"half_angle_deg": math.degrees(c.SemiAngle()), "ref_radius": c.RefRadius(), "axis": (d.X(), d.Y(), d.Z())}
    if t == GeomAbs_Torus:
        c = s.Torus()
        d = c.Axis().Direction()
        return {"major": c.MajorRadius(), "minor": c.MinorRadius(), "axis": (d.X(), d.Y(), d.Z())}
    return {}


def lean(f, nz, z):
    """(the most face f leans from upright where it faces down, degrees; the height over which
    it leans past LEAN_MAX, mm; which of its facets it leans past LEAN_MAX on). `nz` and `z`
    are its facets' normals and corners' heights.

    A flat face's facets are the face. A curved face's lie up to FACET off it, a cone's all to
    one side, so where a facet comes within FACET of the limit the surface itself is read: its
    normal at the facet's corners and the middles of its sides, and between two of those, one
    past the limit and one not, the height at which it crosses."""
    from OCP.BRep import BRep_Tool
    from OCP.BRepAdaptor import BRepAdaptor_Surface
    from OCP.gp import gp_Pnt, gp_Vec
    from OCP.TopAbs import TopAbs_REVERSED
    from OCP.TopLoc import TopLoc_Location
    limit = -math.sin(math.radians(LEAN_MAX))
    facets = math.degrees(math.asin(min(1.0, max(0.0, -float(nz.min())))))
    if f.geom_type.name == "PLANE":
        return facets, (float(z.max() - z.min()) if facets > LEAN_MAX else 0.0), np.full(len(nz), facets > LEAN_MAX)
    steep = np.zeros(len(nz), bool)
    close = np.nonzero(nz < -math.sin(math.radians(LEAN_MAX) - FACET))[0]
    tri = BRep_Tool.Triangulation_s(f.wrapped, TopLoc_Location())
    if len(close) == 0:
        return facets, 0.0, steep
    surf, flip = BRepAdaptor_Surface(f.wrapped), -1.0 if f.wrapped.Orientation() == TopAbs_REVERSED else 1.0
    seen: dict[tuple, tuple | None] = {}

    def at(uv):
        """(the surface normal's z, the height) at uv; None where the surface has no normal (a cone's tip)."""
        if uv not in seen:
            pt, du, dv = gp_Pnt(), gp_Vec(), gp_Vec()
            surf.D1(uv[0], uv[1], pt, du, dv)
            n = du.Crossed(dv)
            seen[uv] = (flip * n.Z() / n.Magnitude(), pt.Z()) if n.Magnitude() > 1e-12 else None
        return seen[uv]

    steepest, heights = 0.0, []
    for k in close:
        c = [tri.UVNode(i) for i in tri.Triangle(int(k) + 1).Get()]
        c = [(q.X(), q.Y()) for q in c]
        m = [((c[i][0] + c[j][0]) / 2, (c[i][1] + c[j][1]) / 2) for i, j in ((0, 1), (1, 2), (2, 0))]
        for a, b in ((c[0], m[0]), (m[0], c[1]), (c[1], m[1]), (m[1], c[2]), (c[2], m[2]), (m[2], c[0]),
                     (m[0], m[1]), (m[1], m[2]), (m[2], m[0])):
            pa, pb = at(a), at(b)
            if pa is None or pb is None:
                continue
            (na, za), (nb, zb) = pa, pb
            steepest = min(steepest, na, nb)
            steep[k] |= na < limit or nb < limit
            heights += [h for nrm, h in (pa, pb) if nrm < limit]
            if (na < limit) != (nb < limit):
                heights.append(za + (limit - na) / (nb - na) * (zb - za))
    return math.degrees(math.asin(min(1.0, -steepest))), (max(heights) - min(heights) if heights else 0.0), steep


def face_rows(chk: Check, labels: dict[int, str], fastener_of: dict[int, str]):
    V, T, Fi = chk.V, chk.T, chk.Fi
    P = V[T]
    nrm = np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0])
    a2 = np.linalg.norm(nrm, axis=1)
    nrm = nrm / np.where(a2 > 0, a2, 1)[:, None]
    rows = []
    bores = closed_bores(chk.faces)
    for i, f in enumerate(chk.faces):
        sel = Fi == i
        tri_n = nrm[sel]
        tri_a = a2[sel] / 2
        pts = P[sel].reshape(-1, 3) if sel.any() else np.zeros((1, 3))
        area = float(f.area)
        perim = sum(e.length for e in f.edges())
        # the narrow side of the rectangle with this area and perimeter: a strip's own width, however long it is
        width = (perim - math.sqrt(max(perim * perim - 16 * area, 0.0))) / 4 if perim > 0 else 0.0
        zmin, zmax = float(pts[:, 2].min()), float(pts[:, 2].max())
        nz = tri_n[:, 2] if len(tri_n) else np.zeros(1)
        w = tri_a if len(tri_a) and tri_a.sum() > 0 else np.ones(len(nz))
        mean_n = (tri_n * w[:, None]).sum(0) / w.sum() if len(tri_n) else np.zeros(3)
        samp = [tri_n[k].round(3).tolist() for k in sorted({0, len(tri_n) // 2, len(tri_n) - 1})] if len(tri_n) else []
        gt = f.geom_type.name if hasattr(f.geom_type, "name") else str(f.geom_type)
        surf = _surface(f)
        lean_deg, steep_mm = chk.lean.get(i, (0.0, 0.0))
        row = {"i": i, "type": gt, "area": round(area, 4), "width": round(width, 3),
               "bbox": [round(v, 2) for v in (pts[:, 0].min(), pts[:, 1].min(), zmin, pts[:, 0].max(), pts[:, 1].max(), zmax)],
               "span": round(float(max(np.ptp(pts[:, 0]), np.ptp(pts[:, 1]))), 2),
               "z_centre": round(float(f.center().Z), 3), "nz_min": round(float(nz.min()), 3), "nz_max": round(float(nz.max()), 3),
               "n_mean": [round(float(v), 3) for v in mean_n], "n_samples": samp,
               "lean_deg": round(lean_deg, 2), "steep_mm": round(steep_mm, 4),
               "feature": labels.get(i, "?"), "fastener": fastener_of.get(i)}
        if gt == "PLANE" and len(pts):
            row["d"] = round(float(mean_n @ pts.mean(0)), 3)       # the plane is n_mean . p = d
        if surf:
            row["surface"] = {k: (round(v, 3) if isinstance(v, float) else [round(x, 3) for x in v]) for k, v in surf.items()}
        if i in bores:
            row["bore"] = True
        cls, tags, verdict, rule = classify(f, row, surf, chk.face_slice.get(i), chk.res)
        row.update({"class": cls, "tags": tags, "verdict": verdict, "rule": rule})
        row["verts"] = [[round(float(c), 3) for c in (v.X, v.Y, v.Z)] for v in f.vertices()]   # where the face lies, for a rule
        fs = chk.face_slice.get(i)
        if fs:
            px = fs["px"]
            row["slice_mm2"] = {CAT_NAME[c]: round(float(px[c] * chk.res ** 2), 3) for c in range(1, 6) if px[c]}
            if fs["bridge_max"] > 0:
                row["slice_bridge_max"] = round(fs["bridge_max"], 2)
        rows.append(row)
    return rows


def classify(f, row, surf, fs, res):
    """(class, tags, verdict ok/warn/fail, rule) for one face in print orientation."""
    tags = []
    nzmin, nzmax = row["nz_min"], row["nz_max"]
    zmin, zmax = row["bbox"][2], row["bbox"][5]
    if row["width"] < SLIVER_W - 1e-3:
        tags.append("sliver_width")
    horizontal = nzmin < -0.999 or nzmax > 0.999 or (abs(nzmin) > 0.999 and abs(nzmax) > 0.999)
    if not horizontal and (zmax - zmin) < LAYER and zmin > 1e-3:
        tags.append("sliver_height")
    if (zmax - zmin) < LAYER and horizontal is False and zmin > 1e-3:
        tags.append("step_under_layer")
    if row["area"] < 0.01:
        tags.append("tiny_area")
    if nzmax < -0.999 and zmax < 1e-3:
        return "bed", tags, "ok", "BED: on the build plate"
    is_cyl = row["type"] == "CYLINDER"
    if is_cyl:
        ax = surf["axis"]
        horiz_axis = abs(ax[2]) < 0.1
        concave = _concave(f, surf)
        d = 2 * surf["radius"]
        if horiz_axis and concave and row["lean_deg"] <= LEAN_MAX:
            row["hole"] = {"d": round(d, 3), "teardrop_or_flank": True}
            return "hole_flank", tags, *_slice_verdict(fs, "TEARDROP: this round stops below 45 deg; its roof is another face")
        if horiz_axis and concave and row.get("bore"):
            row["hole"] = {"d": round(d, 3), "teardrop_or_flank": False}
            if d <= HOLE_ROUND_OK + 1e-6:
                return "hole", tags, *_slice_verdict(fs, f"HOLE_ROUND_OK: round roof d {d:.2f} <= {HOLE_ROUND_OK}: sags ~0.1", ok_override=True)
            return "hole", tags, "fail", f"HOLE_ROUND: round roof d {d:.2f} > {HOLE_ROUND_OK} without teardrop"
        if horiz_axis and not concave and row["lean_deg"] > LEAN_MAX:
            return "round_under", tags, *_lean_verdict(row, fs, f"ROUND_UNDER: convex round r {surf['radius']:.2f} facing down past 45 deg")
    if nzmin >= -0.02:
        if nzmax <= 0.02:
            return "wall", tags, "ok", "WALL: vertical"
        return "up", tags, "ok", "UP: faces up, printed on what is below"
    if row["type"] == "PLANE" and nzmax < -0.999:
        return "ceiling", tags, *_slice_verdict(fs, "CEILING: flat, facing down")
    if row["lean_deg"] <= LEAN_MAX:
        return "overhang<=45", tags, "ok", f"OVERHANG_45: {row['lean_deg']:.1f} deg from vertical"
    return "overhang>45", tags, *_lean_verdict(row, fs, f"OVERHANG_GT45: {row['lean_deg']:.1f} deg from vertical")


CROWN_SIDE = 1e-3              # rad: either side of a bore's crown, where its surface is looked for


def closed_bores(faces) -> set[int]:
    """The faces of concave cylinders lying on their side whose surface runs on both sides of
    the crown (the top of the circle) at one place along the axis: the round roof of a hole. The
    surface may be one face or two meeting at a seam on the crown. A concave round that stops
    short of the crown, or ends at it with nothing beyond (a cove under a ledge), has no roof of
    its own: it is a face like any other, judged by its steepest normal."""
    groups: dict[tuple, list[tuple[int, list, list]]] = {}
    for i, f in enumerate(faces):
        surf = _surface(f)
        if "radius" not in surf or abs(surf["axis"][2]) >= 0.1 or not _concave(f, surf):
            continue
        a = np.array(surf["axis"], float)
        a = a / np.linalg.norm(a)
        a = a if next(c for c in a if abs(c) > 1e-9) > 0 else -a
        loc = np.array(surf["loc"], float)
        foot = loc - (loc @ a) * a                                      # the axis line's point nearest the origin
        key = (round(surf["radius"], 4), *np.round(a, 4).tolist(), *np.round(foot, 3).tolist())
        up = np.array([0.0, 0.0, 1.0]) - a[2] * a
        up = up / np.linalg.norm(up)
        groups.setdefault(key, []).append((i, *(_crown_side(f, foot, a, up, side) for side in (-1.0, 1.0))))
    out = set()
    for members in groups.values():
        left = [t for _, l, _ in members for t in l]
        right = [t for _, _, r in members for t in r]
        if any(l0 <= r1 + 1e-6 and r0 <= l1 + 1e-6 for l0, l1 in left for r0, r1 in right):
            out |= {i for i, _, _ in members}
    return out


def _crown_side(f, foot, a, up, side):
    """Where along the axis face f lies on the line of its cylinder just to one side of the crown:
    the face cut by the plane through the axis and that line, the cut kept on the crown's side."""
    from OCP.BRepAlgoAPI import BRepAlgoAPI_Section
    from OCP.gp import gp_Dir, gp_Pln, gp_Pnt
    from build123d import Shape
    ray = math.cos(CROWN_SIDE) * up + side * math.sin(CROWN_SIDE) * np.cross(a, up)
    n = np.cross(a, ray)
    cut = BRepAlgoAPI_Section(f.wrapped, gp_Pln(gp_Pnt(*foot), gp_Dir(*n)), True)
    out = []
    for e in Shape(cut.Shape()).edges():
        ts = [(np.array(tuple(e.position_at(k))) @ a) for k in (0.0, 1.0)]
        if (np.array(tuple(e.position_at(0.5))) - foot) @ ray > 0:
            out.append((min(ts), max(ts)))
    return out


def _concave(f, surf):
    p = f.position_at(0.5, 0.5)
    n = f.normal_at(p)
    ax, lo = surf["axis"], surf["loc"]
    rel = (p.X - lo[0], p.Y - lo[1], p.Z - lo[2])
    along = sum(rel[i] * ax[i] for i in range(3))
    radial = [rel[i] - along * ax[i] for i in range(3)]
    return radial[0] * n.X + radial[1] * n.Y + radial[2] * n.Z < 0


def _lean_verdict(row, fs, base):
    """The layers hold a step up to CORNER_STEP, so a face that leans a little past 45 degrees
    reads as held. Its surface says how far it leans: where the layers held the steep of it, and
    it is steep over a layer or more, it warns."""
    verdict, why = _slice_verdict(fs, base)
    if verdict == "ok" and row["steep_mm"] >= LAYER - 1e-6 and fs and fs["steep_px"][CAT_SUP]:
        return "warn", why + f"; but it leans up to {row['lean_deg']:.1f} deg, past {LEAN_MAX} over {row['steep_mm']:.2f} mm of height"
    return verdict, why


def _slice_verdict(fs, base, ok_override=False):
    if not fs:
        return "ok", base + "; the slicer sampled none of it (under one pixel or on a layer boundary)"
    px = fs["px"]
    bad = px[CAT_ISLAND] + px[CAT_LONG]
    ovh = px[CAT_OVH]
    tot = px[1:].sum()
    if bad:
        return "fail", base + f"; slicer: {int(bad)} px island/long bridge of {int(tot)}"
    if ovh:
        v = "warn" if not ok_override else "ok"
        return v, base + f"; slicer: {int(ovh)} of {int(tot)} px unsupported (see layer features for depth)"
    if px[CAT_BRIDGE]:
        return "ok", base + f"; slicer: bridged (longest {fs['bridge_max']:.1f} mm, held both ends) or supported"
    return "ok", base + "; slicer: every pixel under it within 45 deg of the layer below"


# =============================================================================================
# (d) mapping faces to construction steps and fasteners
# =============================================================================================
def map_faces(bed, faces, V, T, Fi):
    from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeVertex
    from OCP.BRepExtrema import BRepExtrema_DistShapeShape
    from OCP.gp import gp_Pnt
    from build123d import Compound
    leaves = PROV.leaves(bed)
    if not leaves:
        return {}, 0
    info = []
    for sh, path, role, seq in leaves:
        try:
            bb = sh.bounding_box()
            info.append((sh, path, role, seq, (bb.min.X, bb.min.Y, bb.min.Z, bb.max.X, bb.max.Y, bb.max.Z), None))
        except Exception:
            pass
    P = V[T]
    a = np.linalg.norm(np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0]), axis=1)
    labels = {}
    for i in range(len(faces)):
        sel = np.nonzero(Fi == i)[0]
        if len(sel) == 0:
            continue
        t = sel[np.argmax(a[sel])]
        c = P[t].mean(0)
        dd = BRepExtrema_DistShapeShape(BRepBuilderAPI_MakeVertex(gp_Pnt(*c)).Vertex(), faces[i].wrapped)
        if dd.IsDone() and dd.NbSolution():
            q = dd.PointOnShape2(1)
            c = np.array([q.X(), q.Y(), q.Z()])           # on the exact surface, not the mesh
        hits = []
        for k, (sh, path, role, seq, bb, _) in enumerate(info):
            if not (bb[0] - 0.01 <= c[0] <= bb[3] + 0.01 and bb[1] - 0.01 <= c[1] <= bb[4] + 0.01 and bb[2] - 0.01 <= c[2] <= bb[5] + 0.01):
                continue
            shell = info[k][5]
            if shell is None:
                shell = Compound(children=list(sh.faces())).wrapped
                info[k] = info[k][:5] + (shell,)
            d = BRepExtrema_DistShapeShape(BRepBuilderAPI_MakeVertex(gp_Pnt(*c)).Vertex(), shell)
            if d.IsDone() and d.Value() < 2e-3:
                hits.append((seq, role, path))
        if hits:
            hits.sort(key=lambda h: -h[0])
            seq, role, path = hits[0]
            short = [p.split(" < ")[0] for p in path if p]
            seen = []
            for p in short:
                if p not in seen:
                    seen.append(p)
            labels[i] = f"[{role}] " + " <- ".join(reversed(seen[-2:]))
    return labels, len(leaves)


def fastener_faces(part, bed_loc, faces, V, T, Fi):
    """Face -> 'M2 nut trap (fastener k)' / 'M5 shank (k)' when the face lies in a fastener's
    nut or shank envelope."""
    import params as P
    fs = getattr(part, "fasteners", []) or []
    out = {}
    if not fs:
        return out
    Pt = V[T]
    for k, f in enumerate(fs):
        h = np.array(bed_loc(f.head))
        tip = np.array(bed_loc(tuple(np.array(f.head) + np.array(f.dir) * f.length)))
        ax = tip - h
        L = np.linalg.norm(ax)
        if L == 0:
            continue
        ax = ax / L
        nut = None
        if f.nut_at is not None:
            nut = (f.nut_at, f.nut_at + P.NUT_H.get(f.size, 3) + 0.6, (P.NUT_AF.get(f.size, 5) + 0.3) / math.sqrt(3) + 0.3)
        shank_r = P.CLR.get(f.size, 3.4) / 2 + 0.3
        head_r = P.HEAD_D.get(f.size, 6) / 2 + 0.6
        for i in range(len(faces)):
            sel = Fi == i
            if not sel.any():
                continue
            c = Pt[sel].reshape(-1, 3).mean(0)
            rel = c - h
            al = float(rel @ ax)
            rad = float(np.linalg.norm(rel - al * ax))
            lab = None
            if nut and nut[0] - 0.3 <= al <= nut[1] + 15 and rad <= nut[2]:
                lab = f"{f.size} nut trap (fastener {k}, nut_at {f.nut_at})"
            elif -0.5 <= al <= L + 0.5 and rad <= shank_r:
                lab = f"{f.size} shank hole (fastener {k})"
            elif -15 <= al <= 0.5 and rad <= head_r:
                lab = f"{f.size} head seat/counterbore (fastener {k})"
            if lab and i not in out:
                out[i] = lab
    return out


# =============================================================================================
# driver
# =============================================================================================
def bed_transform(name, part):
    """(on_bed part, point function part -> bed, point function bed -> part)."""
    import parts
    from build123d import Pos, Rot
    up = parts.PRINT_UP[name]
    rot = {(1, 0, 0): Rot(0, -90, 0), (-1, 0, 0): Rot(0, 90, 0), (0, 1, 0): Rot(90, 0, 0),
           (0, -1, 0): Rot(-90, 0, 0), (0, 0, 1): Rot(0, 0, 0), (0, 0, -1): Rot(180, 0, 0)}[up]
    p = rot * part
    bb = p.bounding_box()
    pos = Pos(-bb.center().X, -bb.center().Y, -bb.min.Z)
    bed = pos * p
    tr = (pos * rot).wrapped.Transformation()
    inv = tr.Inverted()
    from OCP.gp import gp_Pnt

    def fwd(q):
        g = gp_Pnt(*map(float, q)).Transformed(tr)
        return (g.X(), g.Y(), g.Z())

    def back(q):
        g = gp_Pnt(*map(float, q)).Transformed(inv)
        return (g.X(), g.Y(), g.Z())
    return bed, fwd, back


def check_part(name, part, res=0.1, prov=True, bed=None, fwd=None, back=None):
    t0 = time.time()
    if bed is None:
        bed, fwd, back = bed_transform(name, part)
    chk = Check(bed, res, to_part=back)
    t_mesh = time.time() - t0
    chk.run()
    t_slice = time.time() - t0 - t_mesh
    labels, nleaves = map_faces(bed, chk.faces, chk.V, chk.T, chk.Fi) if prov else ({}, 0)
    fl = fastener_faces(part, fwd, chk.faces, chk.V, chk.T, chk.Fi) if fwd else {}
    rows = face_rows(chk, labels, fl)
    feats = chk.feature_report({i: (fl.get(i) or labels.get(i, "?")) for i in range(len(chk.faces))})
    rank = {"ok": 0, "warn": 1, "fail": 2}
    for r in rows:
        r["own_verdict"] = r["verdict"]        # what the face earns by itself, before any layer feature under it
    for k, f in enumerate(feats):              # a face under a warn/fail layer feature takes its verdict
        for i in f["faces"]:
            r = rows[i]
            r.setdefault("layer_features", []).append(k)
            if rank[f["severity"]] > rank[r["verdict"]]:
                r["verdict"] = f["severity"]
                r["rule"] += f"; layer feature {k}: {f['rule']}"
    bb = bed.bounding_box()
    out = {
        "name": name, "bed_size": [round(bb.size.X, 2), round(bb.size.Y, 2), round(bb.size.Z, 2)],
        "layers": chk.nl, "triangles": int(len(chk.T)), "faces_n": len(rows), "leaves": nleaves,
        "mapped_faces": sum(1 for r in rows if r["feature"] != "?"),
        "raster_odd_rows": chk.odd_rows,
        "layer_features": feats,
        "first_layer_islands": chk.first,
        "thin_walls": chk.thin_report(),
        "thin_sheets": chk.sheets,
        "faces": rows,
        "fasteners": bed_fasteners(part, fwd) if fwd else [],
        "time_s": {"mesh": round(t_mesh, 2), "slice": round(t_slice, 2), "total": round(time.time() - t0, 2)},
    }
    out["counts"] = summarize(out)
    return out


def bed_fasteners(part, fwd) -> list[dict]:
    """The part's screws in the bed's frame: where each head bears, which way it points, its
    size and length and where its nut sits. The rules that accept a skin a screw pierces, or a
    nut's seat, read these."""
    out = []
    for f in getattr(part, "fasteners", []) or []:
        h = np.array(fwd(f.head))
        tip = np.array(fwd(tuple(np.array(f.head) + np.array(f.dir) * f.length)))
        out.append({"size": f.size, "head": [round(float(v), 4) for v in h],
                    "dir": [round(float(v), 4) for v in (tip - h) / f.length], "length": f.length, "nut_at": f.nut_at,
                    "countersunk": f.countersunk})
    return out


def summarize(o):
    c = {}
    for f in o["layer_features"]:
        c[f"layer_{f['kind']}_{f['severity']}"] = c.get(f"layer_{f['kind']}_{f['severity']}", 0) + 1
    for r in o["faces"]:
        c[f"face_{r['verdict']}"] = c.get(f"face_{r['verdict']}", 0) + 1
        for t in r["tags"]:
            c[f"tag_{t}"] = c.get(f"tag_{t}", 0) + 1
    c["thin_walls"] = len(o["thin_walls"])
    c["thin_sheets"] = len(o["thin_sheets"])
    c["first_layer_suspect"] = sum(1 for f in o["first_layer_islands"] if f["suspect"])
    return c


def build_printed(prov=True):
    """assembly.printed_parts(), built with provenance recording on (caches cleared first so every
    step is recorded)."""
    import assembly as A
    import parts
    L = A.layout()                    # untracked: the clash sweep is not part of any printed part
    if prov:
        PROV.install()
        for mname, mod in list(sys.modules.items()):
            if mname.startswith("parts") and mod is not None:
                for v in list(vars(mod).values()):
                    if hasattr(v, "cache_clear"):
                        v.cache_clear()
        PROV.active = True
    out = {}
    try:
        for m in parts.ALL_MODULES:
            out |= m.print_parts(L)
    finally:
        pass
    return out


def printed_already() -> set[str]:
    """The parts print_log.md says have been printed."""
    rows = [ln.split("|") for ln in (HERE / "print_log.md").read_text().splitlines() if ln.startswith("| 20")]
    return {r[2].strip() for r in rows}


def run_all(names=None, res=0.1, prov=True, log=sys.stderr):
    import assembly as A
    t0 = time.time()
    pp = build_printed(prov)
    t_build = time.time() - t0
    done = printed_already()
    out = {"res": res, "build_s": round(t_build, 1), "rules": rules(), "parts": {}}
    for n, p in pp.items():
        if names and n not in names:
            continue
        try:
            bed, fwd, back = bed_transform(n, p)
            r = check_part(n, p, res, prov, bed, fwd, back)
            r["printed"] = n in done
            r["qty"] = A.QTY.get(n)
            r["print_up"] = list(A.parts.PRINT_UP[n])
        except Exception as e:     # one part failing does not stop the run
            import traceback
            r = {"name": n, "error": repr(e), "trace": traceback.format_exc()[-2000:]}
        out["parts"][n] = r
        print(f"{n:22s} {r.get('time_s', {}).get('total', '-'):>7}s  {r.get('counts', r.get('error'))}", file=log, flush=True)
    PROV.active = False
    return out


def rules():
    return {k: v for k, v in globals().items() if k.isupper() and isinstance(v, (int, float))}


# =============================================================================================
# calibration
# =============================================================================================
def selftest(res=0.1):
    import geom
    from build123d import Pos
    box, cyl_x = geom.box, geom.cyl_x
    cases = {
        "bridge_20": (box(0, 10, 0, 40, 0, 40) + box(30, 40, 0, 40, 0, 40) + box(10, 30, 0, 40, 30, 40), "pass"),
        "bridge_30": (box(0, 10, 0, 40, 0, 40) + box(40, 50, 0, 40, 0, 40) + box(10, 40, 0, 40, 30, 40), "long_bridge"),
        "hole_20_round": (box(0, 30, 0, 40, 0, 40) - cyl_x(-1, 31, 20, 20, 20), "overhang_fail"),
        "hole_20_teardrop": (box(0, 30, 0, 40, 0, 40) - geom.bore("x", -1, 31, 20, 20, 20.0, up=(0, 0, 1)), "pass"),
        "hole_3_round": (box(0, 30, 0, 20, 0, 20) - cyl_x(-1, 31, 10, 10, 3.0), "pass"),
        "hole_3p4_round": (box(0, 30, 0, 20, 0, 20) - cyl_x(-1, 31, 10, 10, 3.4), "overhang_fail"),
        "mid_air_island": (box(0, 20, 0, 20, 0, 10) + box(0, 20, 30, 40, 0, 10) + box(30, 34, 10, 14, 8, 10)
                           + box(0, 3, 0, 40, 0, 3), "island"),
        "shelf_10": (box(0, 10, 0, 40, 0, 40) + box(10, 20, 0, 40, 30, 40), "overhang_fail"),
        "chamfer_45": (box(0, 20, 0, 20, 0, 20) + _wedge45(), "pass"),
        "thin_wall_0p6": (box(0, 20, 0, 20, 0, 2) + box(5, 5.6, 0, 20, 0, 10), "thin"),
        "counterbore_down": (box(0, 20, 0, 20, 0, 10) - geom.cyl_z(-1, 4, 10, 10, 9.0) - geom.cyl_z(-1, 11, 10, 10, 5.5), "overhang_fail"),
    }
    out = {}
    for name, (p, expect) in cases.items():
        bb = p.bounding_box()
        bed = Pos(-bb.center().X, -bb.center().Y, -bb.min.Z) * p
        chk = Check(bed, res).run()
        feats = chk.feature_report({})
        rows = face_rows(chk, {}, {})
        fails = [f for f in feats if f["severity"] == "fail"]
        face_fail = [r for r in rows if r["verdict"] == "fail"]
        if expect == "pass":
            ok = not fails and not face_fail
        elif expect == "long_bridge":
            ok = any(f["kind"] == "long_bridge" for f in fails)
        elif expect == "island":
            ok = any(f["kind"] == "island" for f in fails)
        elif expect == "overhang_fail":
            ok = any(f["kind"] == "overhang" for f in fails) or any(r["class"] in ("hole",) for r in face_fail)
        elif expect == "thin":
            ok = len(chk.thin) > 0
        out[name] = {"expect": expect, "ok": ok, "layer_features": [(f["kind"], f["severity"], f["z"], f["area_mm2"],
                                                                     f["max_layer_depth"], f["reach"], f["bridge_mm"]) for f in feats],
                     "face_fail": [(r["i"], r["class"], r["rule"]) for r in face_fail],
                     "thin": chk.thin_report()[:3]}
    return out


def _wedge45():
    from build123d import Plane, Polygon, extrude
    # a 45-degree overhang standing out 10 mm from the box's +x side, from z 10 to 20
    sec = Polygon((20, 10), (20, 20), (30, 20), align=None)
    return extrude(Plane.XZ * sec, amount=20)


# =============================================================================================
# second opinion: Bambu Studio
# =============================================================================================
BAMBU = "/Applications/BambuStudio.app/Contents/MacOS/BambuStudio"
BAMBU_PROFILES = "/Applications/BambuStudio.app/Contents/Resources/profiles/BBL"
BAMBU_PRESETS = ("Bambu Lab A1 0.4 nozzle", "0.20mm Standard @BBL A1", "Bambu PETG Basic @BBL A1")


def bambu_profiles(workdir: str) -> tuple[str, str, str]:
    """Flatten the three system presets (the CLI does NOT follow their `inherits` chains: given the
    raw files it slices with PLA defaults) into workdir/{machine,process,filament}.json, set to
    the house settings: 4 walls, 40% infill, no supports, textured PEI (a Cool Plate refuses PETG)."""
    import glob
    idx = {}
    for sub in ("machine", "process", "filament"):
        for f in glob.glob(f"{BAMBU_PROFILES}/{sub}/**/*.json", recursive=True):
            try:
                d = json.load(open(f))
            except Exception:
                continue
            if isinstance(d, dict) and "name" in d:
                idx[(sub, d["name"])] = d

    def flat(sub, name):
        d = idx[(sub, name)]
        out = flat(sub, d["inherits"]) if d.get("inherits") else {}
        out = dict(out)
        out.update(d)
        out.pop("inherits", None)
        return out
    paths = []
    for sub, name, upd in (("machine", BAMBU_PRESETS[0], {"curr_bed_type": "Textured PEI Plate"}),
                           ("process", BAMBU_PRESETS[1], {"wall_loops": "4", "sparse_infill_density": "40%", "enable_support": "0"}),
                           ("filament", BAMBU_PRESETS[2], {})):
        d = flat(sub, name)
        d.update(upd)
        d["from"] = "system"
        pth = os.path.join(workdir, f"{sub}.json")
        json.dump(d, open(pth, "w"), indent=1)
        paths.append(pth)
    return tuple(paths)


def bambu_slice(stl: str, workdir: str) -> dict:
    """Bambu Studio 02.09 as a second opinion: slice `stl` headless with PETG / 0.4 / 0.2 and list,
    per feature kind, the layers (z) the slicer printed it on. 'Overhang wall' (a perimeter it
    slows down for over air), 'Bridge' and 'Floating vertical shell' (a wall with nothing under
    it) are the ones to compare with this tool's layer features. The CLI has no support-area or
    overhang-warning report; result.json has times per feature kind. The exact command, ~1-10 s:

        BambuStudio --debug 1 --curr-bed-type "Textured PEI Plate" --slice 0 --outputdir <dir> \
            --load-settings "<dir>/machine.json;<dir>/process.json" --load-filaments "<dir>/filament.json" \
            --export-3mf part.3mf part.stl

    with the three json files written by bambu_profiles() (flattened system presets: Bambu Lab A1
    0.4 nozzle, 0.20mm Standard @BBL A1, Bambu PETG Basic @BBL A1; any Bambu machine works the same)."""
    import subprocess
    m, p, f = bambu_profiles(workdir)
    for old in ("plate_1.gcode", "result.json"):
        if os.path.exists(os.path.join(workdir, old)):
            os.remove(os.path.join(workdir, old))
    cmd = [BAMBU, "--debug", "1", "--curr-bed-type", "Textured PEI Plate", "--slice", "0", "--outputdir", workdir,
           "--load-settings", f"{m};{p}", "--load-filaments", f, "--export-3mf", "part.3mf", stl]
    rc = subprocess.call(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=600)
    g = os.path.join(workdir, "plate_1.gcode")
    out = {"cmd": cmd, "rc": rc, "features": {}}
    if not os.path.exists(g):
        return out
    z, feat, ext = 0.0, None, {}
    for line in open(g, errors="ignore"):
        if line.startswith("; Z_HEIGHT:"):
            z = float(line.split(":")[1])
        elif line.startswith("; FEATURE:"):
            feat = line.split(":", 1)[1].strip()
        elif feat in ("Overhang wall", "Bridge", "Floating vertical shell") and line.startswith("G1 ") and " E" in line:
            e = float(line.split(" E")[1].split()[0])
            if e > 0:
                ext.setdefault(feat, {}).setdefault(round(z, 2), 0.0)
                ext[feat][round(z, 2)] += e
    out["features"] = {k: {"layers": len(v), "z": sorted(v)[:200], "filament_mm": round(sum(v.values()), 2)} for k, v in ext.items()}
    os.remove(os.path.join(workdir, "part.3mf")) if os.path.exists(os.path.join(workdir, "part.3mf")) else None
    return out


def bambu_part(name: str, workdir: str) -> dict:
    """Export one printed part on its bed and slice it with Bambu Studio."""
    import assembly as A
    from build123d import export_stl
    pp = A.printed_parts()
    os.makedirs(workdir, exist_ok=True)
    stl = os.path.join(workdir, f"{name}.stl")
    export_stl(A.on_bed(name, pp[name]), stl)
    r = bambu_slice(stl, workdir)
    os.remove(stl)
    return r


# =============================================================================================
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--parts", default="")
    ap.add_argument("--res", type=float, default=0.1)
    ap.add_argument("--out", default="")
    ap.add_argument("--no-provenance", action="store_true")
    ap.add_argument("--selftest", action="store_true")
    ap.add_argument("--summary", default="")
    ap.add_argument("--bambu", default="", help="part[,part]: Bambu Studio second opinion (needs --workdir)")
    ap.add_argument("--workdir", default="")
    a = ap.parse_args()
    os.chdir(HERE)
    if a.summary:
        print_summary(json.load(open(a.summary)))
        return
    if a.bambu:
        print(json.dumps({n: bambu_part(n, a.workdir) for n in a.bambu.split(",")}, indent=1))
        return
    if a.selftest:
        r = selftest(a.res)
        Path(a.out or "/dev/null").write_text(json.dumps(r, indent=1, default=str)) if a.out else None
        for k, v in r.items():
            print(f"{k:18s} expect={v['expect']:14s} ok={v['ok']}  layer={v['layer_features'][:4]}  face_fail={v['face_fail'][:3]}  thin={len(v['thin'])}")
        print("ALL OK" if all(v["ok"] for v in r.values()) else "SELFTEST FAILED", file=sys.stderr)
        return
    names = set(a.parts.split(",")) if a.parts else None
    out = run_all(names, a.res, not a.no_provenance)
    s = json.dumps(out, indent=1, default=str)
    if a.out:
        Path(a.out).write_text(s)
    else:
        print(s)


def print_summary(o):
    """One line a part: what the check found, and what of it no named rule (tools/printrules.py) accepts."""
    import printrules
    for n, r in o["parts"].items():
        if "error" in r:
            print(f"{n:22s} ERROR {r['error']}")
            continue
        open_, named = printrules.judge(n, r)
        by = {}
        for _, rule in named:
            by[rule] = by.get(rule, 0) + 1
        print(f"{n:22s} printed={r.get('printed')} t={r['time_s']['total']}s open={len(open_)} "
              f"accepted={dict(sorted(by.items()))}")
        for f in open_:
            print(f"    {printrules.describe(f)}")


if __name__ == "__main__":
    main()
