"""Clamp-loop stresses in both grips, from the built solids: the voxel FE behind loadtrain.py's
FE_ROD_SHARE, FE_WALL_M, FE_WALL_F and FE_WALL_SECTION. Run it again whenever a grip's back
wall, its root or its knob nut's seat changes (loadtrain.clamp_rows says so when the wall's
section has moved; test_grips.py's slow test re-runs the lower grip and compares).

    cd Hardware/Gantry
    .venv/bin/python tools/clamp_loop.py upper|lower [out_dir]

With an out_dir the result is written there as clamp_loop_<which>.json.

Load case A: the knob bolt's reaction, 1 N: -X on the knob nut's seat in the back wall, +X on
the fixed jaw's face over a narrow sample. Load case B: 1 N of tension in each tie rod: +X
under each head's washer, -X under each nut's. The rods' tension T follows from compatibility:
    N * dA + T * dB = T / k_rod      (d = nut seat minus head seat, mean u_x)
Everything is then A * N + B * T. Printed PETG only; the rods (the tie screws) are springs.
The guide pins are left out: they only locate the loose jaw, and their bores are holes in
the voxelised print, so leaving out what a pressed pin adds to the back wall errs safe.
"""
import json
import sys
from pathlib import Path

import numpy as np

sys.path[:0] = [str(Path(__file__).parent), str(Path(__file__).parent.parent)]
import fe  # noqa: E402

import params as P  # noqa: E402
import vitamins as V  # noqa: E402
from parts import carriage as C  # noqa: E402
from parts import grip as G  # noqa: E402

CELL = 1.0                            # mm: the grid
SAMPLE_W = 10.0                       # the sample's width for the fixed jaw's patch: narrow, the jaw's worst case
ROD_AS = 5.03                         # mm2: an M3's stress area
CLAMPED_R = 4.6                       # the upper grip is held on its pad within this of each cell screw's axis
N_SHOWN = 400.0                       # the clamp force the printed stresses are quoted at


def solid(which: str):
    """The grip's frame in its own coordinates: the upper grip, or the carriage plate (whose
    seat carries the lower grip)."""
    return G.upper_grip_local()[0] if which == "upper" else G.place_lower(0.0).inverse() * C.carriage_plate(0.0)


def _steps(a: float, b: float) -> list[float]:
    n = max(1, round((b - a) / CELL))
    return list(np.linspace(a, b, n + 1)[:-1])


def grid(which: str, part):
    """Node planes: in x on both faces of both walls and on the seats the nuts bear on; in y
    across the grip (the lower grip's seat runs on to the plate's front face, where the model
    is held); in z from the part's bottom to the jaw tops."""
    planes = [G.BACK0, G.KNOB_NUT_X0, G.BACK1, 0.0, G.FX0, G.TIE_SEAT_X, G.FX1]
    xs = np.array([x for a, b in zip(planes, planes[1:]) for x in _steps(a, b)] + [G.FX1])
    y1 = G.GW if which == "upper" else P.PLATE_Y0 - P.LOAD_Y
    ys = np.arange(-G.GW, y1 + 1e-9, CELL)
    zs = np.arange(np.floor(part.bounding_box().min.Z + 1e-6), P.JAW_H + 1e-9, CELL)
    return xs, ys, zs


def _ring(yc: float, r0: float, r1: float):
    return lambda y, z: (np.hypot(y - yc, z - G.ZM) >= r0) & (np.hypot(y - yc, z - G.ZM) <= r1)


def _knob_nut(y, z):
    a = P.KNOB_NUT_AF / 2
    return (np.abs(y) <= a) & (np.abs(z - G.ZM) <= a) & (np.hypot(y, z - G.ZM) >= P.CLR[P.GRIP_SCREW] / 2)


def _sample(y, z):
    return (np.abs(y) <= SAMPLE_W / 2) & (z >= 1.0) & (z <= P.JAW_H - 1.0)


def section(m, s, axis, lo, hi, comp, other, region):
    """Resultants of stress component `comp` on the slab lo..hi along `axis`, over elements
    passing `region(c)`. Bending is taken about the section's centroid along `other`.
    Returns area, force, moment, I, the two extreme-fibre nominal stresses, and the peak
    element stress."""
    c = m.centres
    sel = (c[:, axis] > lo) & (c[:, axis] < hi) & region(c)
    if not sel.any():
        return None
    a = m.vol[sel] / (hi - lo)
    sig = s[sel, comp]
    o = c[sel, other]
    area = a.sum()
    force = (sig * a).sum()
    ob = (o * a).sum() / area
    moment = (sig * (o - ob) * a).sum()
    widths = {0: np.diff(m.xs), 1: np.diff(m.ys), 2: np.diff(m.zs)}[other]
    w = widths[m.el[sel, other]]
    inertia = (a * (o - ob) ** 2).sum() + (a * w ** 2 / 12).sum()                # each element's own term too
    lo_f, hi_f = (o - w / 2).min(), (o + w / 2).max()
    return dict(A=area, F=force, M=moment, I=inertia, lo=lo_f, hi=hi_f,
                fibre_lo=force / area + moment * (lo_f - ob) / inertia, fibre_hi=force / area + moment * (hi_f - ob) / inertia,
                peak=float(sig.max()), trough=float(sig.min()))


def _sections(m, s) -> dict:
    """The back wall half way between the rods (bending about Z, fibres along x), the fixed
    jaw there, each wall's root on the layers just above the channel's floor (bending across
    the layers) and the floor under the channel."""
    out = {}
    for name, (lo, hi) in {"back_wall_y0-": (-CELL, 0.0), "back_wall_y0+": (0.0, CELL)}.items():
        out[name] = section(m, s, 1, lo, hi, 1, 0, lambda c: (c[:, 0] < G.BACK1) & (c[:, 2] > 0.0))
    for name, (lo, hi) in {"fixed_jaw_y0-": (-CELL, 0.0), "fixed_jaw_y0+": (0.0, CELL)}.items():
        out[name] = section(m, s, 1, lo, hi, 1, 0, lambda c: (c[:, 0] > G.FX0) & (c[:, 2] > 0.0))
    for z0 in (0.0, 1.0, 2.0, 3.0, 4.0):
        out[f"back_root_z{z0:.0f}"] = section(m, s, 2, z0, z0 + CELL, 2, 0, lambda c: c[:, 0] < G.BACK1 + G.ROOT_CH + 0.1)
        out[f"fixed_root_z{z0:.0f}"] = section(m, s, 2, z0, z0 + CELL, 2, 0, lambda c: c[:, 0] > G.FX0)
    for x0 in (-15.0, -10.0, -5.0, -1.0):
        out[f"floor_x{x0:.0f}"] = section(m, s, 0, x0, x0 + CELL, 0, 2, lambda c: c[:, 2] < 0.0)
    return out


def _extremes(m, s) -> dict:
    """Element-centre extremes by region: where the print works hardest."""
    c = m.centres
    p1, p3 = fe.principal_max(s)
    regions = {
        "back wall": (c[:, 0] < G.BACK1) & (c[:, 2] > G.ROOT_CH),
        "back root / neck": (c[:, 0] < G.BACK1 + G.ROOT_CH + 1.0) & (c[:, 2] <= G.ROOT_CH) & (c[:, 2] > -8.0),
        "floor under channel": (c[:, 0] > G.BACK1 + G.ROOT_CH + 1.0) & (c[:, 0] < G.FX0) & (c[:, 2] < 0.0) & (c[:, 2] > -12.0),
        "fixed jaw": (c[:, 0] > G.FX0) & (c[:, 2] > 0.0),
    }
    out = {}
    for name, sel in regions.items():
        i = np.argmax(p1[sel])
        out[name] = dict(p1_max=float(p1[sel].max()), p1_p99=float(np.percentile(p1[sel], 99)), p3_min=float(p3[sel].min()),
                         szz_max=float(s[sel, 2].max()), syy_max=float(s[sel, 1].max()), sxx_max=float(s[sel, 0].max()),
                         at=[float(v) for v in c[sel][i]])
    return out


def run(which: str, log=print) -> dict:
    """The FE of one grip, per newton of clamp force: what loadtrain.py reads (rod_share,
    wall_m, wall_f, wall_section), the moment in the back wall's root and its nominal stress
    across the layers there, and every section and regional extreme with the rods in and
    without them."""
    part = solid(which)
    xs, ys, zs = grid(which, part)
    m = fe.Model(fe.voxelize(part, xs, ys, zs), xs, ys, zs)
    log(f"{which}: {len(m.el)} elements, {m.ndof} dofs")
    r_hole, r_washer = P.CLR["M3"] / 2, G.TIE_WASHER_D / 2
    nut = fe.Patch(m, G.KNOB_NUT_X0, _knob_nut)
    face = fe.Patch(m, G.FX0, _sample)
    heads = [fe.Patch(m, G.BACK0, _ring(s * P.PIN_Y, r_hole, r_washer)) for s in (-1, 1)]
    nuts = [fe.Patch(m, G.TIE_SEAT_X, _ring(s * P.PIN_Y, r_hole, r_washer)) for s in (-1, 1)]
    log(f"  patches, mm2: knob nut {nut.area:.1f} | sample {face.area:.1f} | rod heads {[round(p.area, 1) for p in heads]}"
        f" | rod nuts {[round(p.area, 1) for p in nuts]}")
    if which == "upper":
        cx = P.CELL_X - P.LOAD_X
        screws = [-(y - P.LOAD_Y) for y in V.cell_holes("free")]
        held = m.nodes_where(lambda X, Y, Z: (np.abs(Z - G.PAD_Z) < 1e-6)
                             & (np.min([np.hypot(X - cx, Y - y) for y in screws], axis=0) <= CLAMPED_R))
    else:
        held = m.nodes_where(lambda X, Y, Z: np.abs(Y - ys[-1]) < 1e-6)
    fixed = (held[:, None] * 3 + np.arange(3)).ravel()

    ua = m.solve(m.force(nut, -1.0) + m.force(face, +1.0), fixed, log=log)
    ub = m.solve(sum(m.force(h, +1.0) for h in heads) + sum(m.force(n, -1.0) for n in nuts), fixed, log=log)
    d_a = np.mean([m.disp(ua, n) - m.disp(ua, h) for n, h in zip(nuts, heads)])
    d_b = np.mean([m.disp(ub, n) - m.disp(ub, h) for n, h in zip(nuts, heads)])
    k_rod = ROD_AS * fe.E_STEEL / (G.TIE_NUT_X0 - G.TIE_HEAD_X)
    t = d_a / (1.0 / k_rod - d_b)                                        # T in each rod per N of clamp force
    out = dict(which=which, elements=int(len(m.el)), rod_share=2 * t, k_rod=k_rod, dA_um_per_N=d_a * 1000, dB_um_per_N=d_b * 1000,
               no_rods_opening_um_per_N=(m.disp(ua, face) - m.disp(ua, nut)) * 1000, cases={})
    for label, tt in (("no rods", 0.0), ("rods", t)):
        s = m.stress(ua + tt * ub)
        out["cases"][label] = dict(sections=_sections(m, s), extremes=_extremes(m, s))
    sec = out["cases"]["rods"]["sections"]
    wall = [sec["back_wall_y0-"], sec["back_wall_y0+"]]
    out["wall_m"] = float(np.mean([abs(w["M"]) for w in wall]))         # N.mm in the back wall at y = 0
    out["wall_f"] = float(np.mean([w["F"] for w in wall]))              # N of tension across it
    out["wall_section"] = (float(wall[0]["A"]), float(wall[0]["I"]))
    root = sec["back_root_z0"]
    out["root_m"] = float(abs(root["M"]))                               # N.mm the U leaves in the back wall's root
    out["root_across"] = float(max(abs(root["fibre_lo"]), abs(root["fibre_hi"])))   # MPa per N, across the layers
    return out


def show(out: dict, log=print) -> None:
    n = N_SHOWN
    log(f"\n=== {out['which']}: per N of clamp force, stresses at {n:.0f} N ===")
    log(f"the rods carry {100 * out['rod_share']:.1f} % (dA {out['dA_um_per_N']:.3f} um/N, dB {out['dB_um_per_N']:.3f} um/N, "
        f"k_rod {out['k_rod'] / 1000:.1f} kN/mm); without them the walls open {out['no_rods_opening_um_per_N']:.3f} um/N")
    log(f"back wall at y = 0: M {out['wall_m']:.3f} N.mm/N, F {out['wall_f']:+.3f} N/N on A {out['wall_section'][0]:.1f} mm2, "
        f"I {out['wall_section'][1]:.1f} mm4; root: M {out['root_m']:.3f} N.mm/N, across the layers {n * out['root_across']:.2f} MPa")
    for label, case in out["cases"].items():
        log(f"--- {label}")
        for name, r in case["sections"].items():
            if r is not None:
                log(f"  {name:16s} A {r['A']:6.1f} I {r['I']:8.1f} fibres {r['lo']:6.1f}..{r['hi']:6.1f}  F {r['F']:+.3f} M {r['M']:+.3f}"
                    f" | nominal {r['fibre_lo'] * n:+6.2f}/{r['fibre_hi'] * n:+6.2f} | peak element {r['peak'] * n:+.2f} {r['trough'] * n:+.2f}")
        for name, e in case["extremes"].items():
            log(f"  [{name:20s}] p1 max {e['p1_max'] * n:6.2f} (p99 {e['p1_p99'] * n:5.2f}) at {tuple(round(v, 1) for v in e['at'])}; "
                f"szz {e['szz_max'] * n:5.2f} syy {e['syy_max'] * n:5.2f} sxx {e['sxx_max'] * n:5.2f}; p3 min {e['p3_min'] * n:6.2f}")


def constants(which: str, out_dir=None, log=print) -> dict:
    """run(which), written to out_dir/clamp_loop_<which>.json when out_dir is given."""
    out = run(which, log=log)
    if out_dir is not None:
        Path(out_dir).mkdir(parents=True, exist_ok=True)
        (Path(out_dir) / f"clamp_loop_{which}.json").write_text(json.dumps(out, indent=1, default=float))
    return out


if __name__ == "__main__":
    show(constants(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else None))
