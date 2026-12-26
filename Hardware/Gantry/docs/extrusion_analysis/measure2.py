import sys, json
import numpy as np
from scipy import ndimage as ndi
S = sys.argv[1]
exec(open(f"{S}/measure.py").read().split('R = {}')[0])     # helpers
res = {}
print("== mouth between the hooks, by depth below the face; several thresholds")
for name, mk in (("top", lambda d, s: ((s, -20 + d))), ("bottom", lambda d, s: ((s, 20 - d))),
                 ("left", lambda d, s: ((-20 + d, s))), ("right", lambda d, s: ((20 - d, s)))):
    rows = []
    for d in (2.0, 2.5, 3.0, 3.5, 4.0):
        for T in (130.0, 150.0, 170.0):
            e = edges(mk(d, -8.0), mk(d, 8.0), T)
            fall = [s - 8.0 for s, dd in e if dd < 0 and s < 8.0]
            rise = [s - 8.0 for s, dd in e if dd > 0 and s > 8.0]
            if fall and rise:
                rows.append((d, T, fall[-1], rise[0], rise[0] - fall[-1]))
    w = np.array([r[4] for r in rows])
    res[name] = (float(np.median(w)), float(w.min()), float(w.max()))
    print(f"  {name}: median {np.median(w):.2f}  range {w.min():.2f}..{w.max():.2f}  (n={len(w)});  at T=150: " +
          ", ".join(f"d{r[0]:.1f}: {r[2]:+.2f}..{r[3]:+.2f}={r[4]:.2f}" for r in rows if r[1] == 150.0))
print("== hook width (x extent of each hook) at depth 3.5")
for name, p0, p1 in (("top-left", (-10, -16.5), (0, -16.5)), ("top-right", (10, -16.5), (0, -16.5)),
                     ("bottom-left", (-10, 16.5), (0, 16.5)), ("bottom-right", (10, 16.5), (0, 16.5)),
                     ("left-top", (-16.5, -10), (-16.5, 0)), ("left-bottom", (-16.5, 10), (-16.5, 0)),
                     ("right-top", (16.5, -10), (16.5, 0)), ("right-bottom", (16.5, 10), (16.5, 0))):
    print(f"  {name}: {edges(p0, p1)}   (mm from 10 mm off-centre toward the centre)")
print("== outer corner radius: where the outline leaves the bounding square along the diagonal")
for name, sx, sy in (("TL", -1, -1), ("TR", 1, -1), ("BL", -1, 1), ("BR", 1, 1)):
    e = edges((sx * 22.0, sy * 22.0), (sx * 14.0, sy * 14.0))
    first = [s for s, d in e if d > 0]
    if first:
        gap = first[0] - 2 * np.sqrt(2)              # distance from the square's corner to the metal, along the diagonal
        print(f"  {name}: metal starts {gap:.2f} mm in from the square corner along the diagonal -> radius {gap / (np.sqrt(2) - 1):.1f} mm")
print("== how deep is the cavity on the slot centre-line (visible up to the penny)")
for name, p0, p1 in (("top", (0, -20), (0, -8)), ("bottom", (0, 20), (0, 8)), ("left", (-20, 0), (-8, 0)), ("right", (20, 0), (8, 0))):
    s, v = run(p0, p1)
    print(f"  {name}: g along the centre-line every 1 mm: {np.round(v[::40]).astype(int).tolist()}")
json.dump(res, open(f"{S}/mouth.json", "w"))
