"""The coin's rim by the steepest radial change in copper colour (no threshold), in the rectified frame,
and the squareness of features the rectification never used."""
import sys
import numpy as np
from scipy import ndimage as ndi
S = sys.argv[1]
rect = np.load(f"{S}/rect.npy")
K, MARG = 20.0, 6.0
cop = ndi.gaussian_filter(rect[..., 0] - rect[..., 2], 2.0)        # R - B: high on copper
c0 = np.array([(20 + MARG - 0.05) * K, (20 + MARG + 0.15) * K])      # x, y of the coin centre (px), from the grid
for it in range(3):
    pts = []
    for th in np.radians(np.arange(0, 360, 2)):
        r = np.arange(150.0, 235.0, 0.25)
        xs, ys = c0[0] + r * np.cos(th), c0[1] + r * np.sin(th)
        v = ndi.map_coordinates(cop, [ys, xs], order=1)
        g = np.gradient(v, r)
        i = int(np.argmin(g))                                           # steepest fall = the rim
        if 2 < i < len(r) - 3:                                          # parabolic sub-sample refinement
            d = (g[i - 1] - g[i + 1]) / (2 * (g[i - 1] - 2 * g[i] + g[i + 1]))
            pts.append((th, r[i] + d * 0.25, -g[i]))
    pts = np.array(pts)
    good = pts[:, 2] > 0.5 * np.median(pts[:, 2])                       # drop rays where the rim is washed out
    x, y = c0[0] + pts[good, 1] * np.cos(pts[good, 0]), c0[1] + pts[good, 1] * np.sin(pts[good, 0])
    x0, y0 = x.mean(), y.mean(); xn, yn = x - x0, y - y0
    D = np.column_stack([xn**2, xn * yn, yn**2, xn, yn, np.ones_like(xn)])
    A, B, C, Dd, E, F = np.linalg.svd(D, full_matrices=False)[2][-1]
    M = np.array([[A, B / 2], [B / 2, C]])
    cen = np.linalg.solve(2 * M, [-Dd, -E]); Fc = F + 0.5 * (Dd * cen[0] + E * cen[1])
    w, v = np.linalg.eigh(M); ax = np.sqrt(-Fc / w); o = np.argsort(ax)[::-1]
    c0 = cen + [x0, y0]
a, b = ax[o[0]], ax[o[1]]
th = np.degrees(np.arctan2(v[1, o[0]], v[0, o[0]]))
print(f"coin rim (gradient, {good.sum()} of {len(pts)} rays): {2*a/K:.2f} x {2*b/K:.2f} 'mm' at 20 px/mm, ratio {b/a:.4f}, long axis {th:.0f} deg, centre ({c0[0]/K-26:+.2f}, {c0[1]/K-26:+.2f}) mm")
rr = pts[good, 1] / K
print(f"  radius by direction: right {rr[(np.degrees(pts[good,0])<20)|(np.degrees(pts[good,0])>340)].mean():.2f}, down {rr[(np.degrees(pts[good,0])>70)&(np.degrees(pts[good,0])<110)].mean():.2f}, "
      f"left {rr[(np.degrees(pts[good,0])>160)&(np.degrees(pts[good,0])<200)].mean():.2f}, up {rr[(np.degrees(pts[good,0])>250)&(np.degrees(pts[good,0])<290)].mean():.2f}")
for label, d in (("long axis (coin tilted on the face)", 2 * a / K), ("short axis", 2 * b / K), ("mean", 2 * np.sqrt(a * b) / K)):
    side = 40.0 * 19.05 / d
    print(f"  side of the profile by the coin's {label}: {side:.2f} mm; with the coin's face 1.5 mm proud at 140..280 mm: {side*(1+1.52/140):.2f}..{side*(1+1.52/280):.2f} mm")
