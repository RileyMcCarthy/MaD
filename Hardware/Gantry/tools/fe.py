"""A small voxel FE (hex8, matrix-free CG) for the grips' clamp loop.

Grid: rectilinear, uniform in y and z; in x the caller puts a node plane on every face a load
bears on. Occupancy from the real solids. PETG E = 2000 MPa, nu = 0.38. Units mm, N, MPa.
"""
import time

import numpy as np
from OCP.BRepClass3d import BRepClass3d_SolidClassifier
from OCP.gp import gp_Dir, gp_Lin, gp_Pnt
from OCP.IntCurvesFace import IntCurvesFace_ShapeIntersector
from OCP.TopAbs import TopAbs_IN
from scipy.sparse.linalg import LinearOperator, cg

E_PETG, NU = 2000.0, 0.38
E_STEEL = 200000.0
# A cell is solid when the point this far off its centre (y, z) is inside the solid. The grips
# have 45-degree faces that pass exactly through cell centres; a centre on a face is neither
# in nor out, and a ray along X through it would lie in the keel's raked face.
OFF_CENTRE = (1.3e-4, -0.7e-4)


def voxelize(solid, xs, ys, zs):
    """Occupancy of the grid's cells. One ray along X per (y, z) column: the cells between an
    entry and its exit are solid. A column whose ray grazes an edge (an odd count, or two hits
    in one place) is classified cell by cell instead."""
    xc, yc, zc = [(a[1:] + a[:-1]) / 2 for a in (xs, ys, zs)]
    occ = np.zeros((len(xc), len(yc), len(zc)), dtype=bool)
    bb = solid.bounding_box()
    rays = IntCurvesFace_ShapeIntersector()
    rays.Load(solid.wrapped, 1e-7)
    points = None
    x0 = min(xs[0], bb.min.X) - 10.0
    reach = float(max(xs[-1], bb.max.X) + 10.0 - x0)
    for j, y in enumerate(yc):
        if not (bb.min.Y < y < bb.max.Y):
            continue
        for k, z in enumerate(zc):
            if not (bb.min.Z < z < bb.max.Z):
                continue
            yy, zz = float(y + OFF_CENTRE[0]), float(z + OFF_CENTRE[1])
            rays.Perform(gp_Lin(gp_Pnt(float(x0), yy, zz), gp_Dir(1, 0, 0)), 0.0, reach)
            hits = sorted(rays.WParameter(i) + x0 for i in range(1, rays.NbPnt() + 1))
            if len(hits) % 2 == 0 and all(b - a > 1e-6 for a, b in zip(hits, hits[1:])):
                for a, b in zip(hits[0::2], hits[1::2]):
                    occ[(xc > a) & (xc < b), j, k] = True
                continue
            if points is None:
                points = BRepClass3d_SolidClassifier(solid.wrapped)
            for i, x in enumerate(xc):
                points.Perform(gp_Pnt(float(x), yy, zz), 1e-7)
                occ[i, j, k] = points.State() == TopAbs_IN
    return occ


def hex8(E, nu, hx, hy, hz):
    """24x24 stiffness of a hx*hy*hz brick, and the 6x24 B at its centre."""
    lam, mu = E * nu / ((1 + nu) * (1 - 2 * nu)), E / (2 * (1 + nu))
    C = np.zeros((6, 6))
    C[:3, :3] = lam
    C[np.arange(3), np.arange(3)] += 2 * mu
    C[3:, 3:] = np.eye(3) * mu
    loc = np.array([[a, b, c] for a in (0, 1) for b in (0, 1) for c in (0, 1)]) * 2.0 - 1.0   # node order (a,b,c)
    g = 1 / np.sqrt(3)

    def B_at(xi, eta, zeta):
        dN = np.zeros((8, 3))
        for n, (a, b, c) in enumerate(loc):
            dN[n] = [a * (1 + b * eta) * (1 + c * zeta) / 8 * 2 / hx,
                     b * (1 + a * xi) * (1 + c * zeta) / 8 * 2 / hy,
                     c * (1 + a * xi) * (1 + b * eta) / 8 * 2 / hz]
        B = np.zeros((6, 24))
        for n in range(8):
            dx, dy, dz = dN[n]
            B[0, 3 * n], B[1, 3 * n + 1], B[2, 3 * n + 2] = dx, dy, dz
            B[3, 3 * n + 1], B[3, 3 * n + 2] = dz, dy          # yz
            B[4, 3 * n], B[4, 3 * n + 2] = dz, dx              # xz
            B[5, 3 * n], B[5, 3 * n + 1] = dy, dx              # xy
        return B

    K = np.zeros((24, 24))
    for xi in (-g, g):
        for eta in (-g, g):
            for zeta in (-g, g):
                B = B_at(xi, eta, zeta)
                K += B.T @ C @ B * (hx * hy * hz / 8)
    return K, C @ B_at(0, 0, 0)


class Patch:
    """Where a part bears on the print: the nodes on one node plane (x) under a contact shape,
    each weighted by the share of its own cell (one grid step square, centred on the node)
    that the shape covers. A uniform pressure over the shape puts force on the nodes in that
    proportion; the patch's displacement is the mean weighted the same way."""

    def __init__(self, model, x: float, inside, samples: int = 6):
        on = np.nonzero(np.abs(model.xyz[:, 0] - x) < 1e-6)[0]
        hy, hz = model.ys[1] - model.ys[0], model.zs[1] - model.zs[0]
        steps = (np.arange(samples) + 0.5) / samples - 0.5
        w = np.zeros(len(on))
        for dy in steps * hy:
            for dz in steps * hz:
                w += inside(model.xyz[on, 1] + dy, model.xyz[on, 2] + dz)
        self.nodes, self.weights = on[w > 0], w[w > 0] / w.sum()
        self.area = w.sum() / samples ** 2 * hy * hz


class Model:
    def __init__(self, occ, xs, ys, zs):
        self.occ, self.xs, self.ys, self.zs = occ, xs, ys, zs
        nx, ny, nz = occ.shape
        ii, jj, kk = np.nonzero(occ)
        self.el = np.stack([ii, jj, kk], 1)
        nid = lambda i, j, k: (i * (ny + 1) + j) * (nz + 1) + k                       # noqa: E731
        corners = [(a, b, c) for a in (0, 1) for b in (0, 1) for c in (0, 1)]
        en = np.stack([nid(ii + a, jj + b, kk + c) for a, b, c in corners], 1)       # (ne, 8) global node ids
        used, inv = np.unique(en, return_inverse=True)
        en = inv.reshape(en.shape)
        self.nn = len(used)
        self.edof = (en[:, :, None] * 3 + np.arange(3)[None, None, :]).reshape(len(ii), 24)
        gi = used // ((ny + 1) * (nz + 1))
        gj = (used // (nz + 1)) % (ny + 1)
        gk = used % (nz + 1)
        self.xyz = np.stack([xs[gi], ys[gj], zs[gk]], 1)
        hx = np.diff(xs)[ii]
        self.groups = []                       # elements of one x size share a stiffness matrix
        self.S = []
        for h in np.unique(np.round(hx, 6)):
            sel = np.nonzero(np.abs(hx - h) < 1e-6)[0]
            K, S = hex8(E_PETG, NU, float(h), float(ys[1] - ys[0]), float(zs[1] - zs[0]))
            self.groups.append((sel, K))
            self.S.append((sel, S))
        self.ndof = 3 * self.nn
        d = np.zeros(self.ndof)
        for sel, K in self.groups:
            d += np.bincount(self.edof[sel].ravel(), weights=np.tile(np.diag(K), len(sel)), minlength=self.ndof)
        self.diag = d
        self.centres = np.stack([(xs[ii] + xs[ii + 1]) / 2, (ys[jj] + ys[jj + 1]) / 2, (zs[kk] + zs[kk + 1]) / 2], 1)
        self.vol = np.diff(xs)[ii] * np.diff(ys)[jj] * np.diff(zs)[kk]

    def matvec(self, u):
        out = np.zeros(self.ndof)
        for sel, K in self.groups:
            fe = u[self.edof[sel]] @ K
            out += np.bincount(self.edof[sel].ravel(), weights=fe.ravel(), minlength=self.ndof)
        return out

    def solve(self, f, fixed, tol=1e-6, maxiter=20000, log=print):
        free = np.ones(self.ndof, bool)
        free[fixed] = False

        def mv(u):
            v = np.where(free, u, 0.0)
            r = self.matvec(v)
            return np.where(free, r, u)

        A = LinearOperator((self.ndof, self.ndof), matvec=mv)
        Minv = 1.0 / np.where(free, self.diag, 1.0)
        M = LinearOperator((self.ndof, self.ndof), matvec=lambda r: Minv * r)
        b = np.where(free, f, 0.0)
        it = [0]
        t = time.time()
        u, info = cg(A, b, rtol=tol, maxiter=maxiter, M=M, callback=lambda _: it.__setitem__(0, it[0] + 1))
        assert info == 0, f"the solve did not converge in {maxiter} steps"
        log(f"   cg: {it[0]} its, {time.time() - t:.0f} s")
        return u

    def stress(self, u):
        """Element-centre stresses (ne, 6): xx yy zz yz xz xy."""
        s = np.zeros((len(self.el), 6))
        for sel, S in self.S:
            s[sel] = u[self.edof[sel]] @ S.T
        return s

    def nodes_where(self, mask_fn):
        return np.nonzero(mask_fn(self.xyz[:, 0], self.xyz[:, 1], self.xyz[:, 2]))[0]

    def force(self, patch: Patch, newtons: float):
        """`newtons` along X (signed) as a uniform pressure over the patch."""
        f = np.zeros(self.ndof)
        f[patch.nodes * 3] = newtons * patch.weights
        return f

    def disp(self, u, patch: Patch) -> float:
        """The patch's mean displacement along X."""
        return float(u[patch.nodes * 3] @ patch.weights)


def principal_max(s):
    """Largest and smallest principal stress per element."""
    T = np.zeros((len(s), 3, 3))
    T[:, 0, 0], T[:, 1, 1], T[:, 2, 2] = s[:, 0], s[:, 1], s[:, 2]
    T[:, 1, 2] = T[:, 2, 1] = s[:, 3]
    T[:, 0, 2] = T[:, 2, 0] = s[:, 4]
    T[:, 0, 1] = T[:, 1, 0] = s[:, 5]
    w = np.linalg.eigvalsh(T)
    return w[:, 2], w[:, 0]
