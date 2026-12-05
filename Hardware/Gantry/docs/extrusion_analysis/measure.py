"""Measure the profile's features on the rectified end face (20 px/mm, origin at the centre, y down)."""
import sys, json
import numpy as np
from PIL import Image
from scipy import ndimage as ndi

S = sys.argv[1]
out = np.load(f"{S}/rect.npy")
K, MARG = 20.0, 6.0
g = ndi.gaussian_filter(out.min(-1), 1.5)
sat = ndi.gaussian_filter(out.max(-1) - out.min(-1), 1.5)
T = 150.0

def px(v):                       # mm (centre origin) -> pixel index
    return (v + 20 + MARG) * K

def val(x, y):
    return float(ndi.map_coordinates(g, [[px(y)], [px(x)]], order=1)[0])

def run(p0, p1, n=None):
    """Sample g along p0->p1 (mm). Return (s_mm, values)."""
    p0, p1 = np.array(p0, float), np.array(p1, float)
    L = np.linalg.norm(p1 - p0)
    n = n or int(L * K * 2)
    t = np.linspace(0, 1, n)
    xs, ys = p0[0] + t * (p1[0] - p0[0]), p0[1] + t * (p1[1] - p0[1])
    return t * L, ndi.map_coordinates(g, [px(ys), px(xs)], order=1)

def edges(p0, p1, T=T):
    """Sub-pixel positions (mm from p0) where g crosses T, with direction (+1 dark->bright)."""
    s, v = run(p0, p1)
    out = []
    for i in range(len(v) - 1):
        if (v[i] - T) * (v[i + 1] - T) < 0:
            out.append((round(float(s[i] + (T - v[i]) / (v[i + 1] - v[i]) * (s[i + 1] - s[i])), 2), +1 if v[i + 1] > v[i] else -1))
    return out

R = {}
print("== slot mouths (scan 1.0 mm inside each face, across the mouth)")
for name, p0, p1 in (("top", (-9.5, -19.0), (9.5, -19.0)), ("bottom", (-9.5, 19.0), (9.5, 19.0)),
                     ("left", (-19.0, -9.5), (-19.0, 9.5)), ("right", (19.0, -9.5), (19.0, 9.5))):
    e = edges(p0, p1)
    fall = [s for s, d in e if d < 0]; rise = [s for s, d in e if d > 0]
    if fall and rise:
        w = rise[-1] - fall[0]
        R[f"mouth_{name}"] = round(w, 2)
        print(f"  {name}: lip ends at {fall[0]-9.5:+.2f}, next lip starts at {rise[-1]-9.5:+.2f} -> mouth {w:.2f} mm   (all edges {e})")
    else:
        print(f"  {name}: edges {e}")

print("== lip hook depth (scan from outside the face inward through each hook, at 5.6 mm from the slot centre)")
for name, p0, p1 in (("top-left", (-5.6, -22), (-5.6, -10)), ("top-right", (5.6, -22), (5.6, -10)),
                     ("bottom-left", (-5.6, 22), (-5.6, 10)), ("bottom-right", (5.6, 22), (5.6, 10)),
                     ("left-top", (-22, -5.6), (-10, -5.6)), ("left-bottom", (-22, 5.6), (-10, 5.6)),
                     ("right-top", (22, -5.6), (10, -5.6)), ("right-bottom", (22, 5.6), (10, 5.6))):
    e = edges(p0, p1)
    print(f"  {name}: {e}")

print("== outer wall, chamber, inner wall (scan through each chamber centre from outside)")
for name, p0, p1 in (("TL horiz", (-22, -15), (-8, -15)), ("TL vert", (-15, -22), (-15, -8)),
                     ("TR horiz", (22, -15), (8, -15)), ("TR vert", (15, -22), (15, -8)),
                     ("BL horiz", (-22, 15), (-8, 15)), ("BL vert", (-15, 22), (-15, 8)),
                     ("BR horiz", (22, 15), (8, 15)), ("BR vert", (15, 22), (15, 8))):
    e = edges(p0, p1)
    print(f"  {name}: {[(round(s-2,2),d) for s,d in e]}   (mm inward from the face)")

print("== wall behind the lip (scan from outside, 8.5 mm from the slot centre: between hook and chamber)")
for name, p0, p1 in (("top-left", (-8.5, -22), (-8.5, -12)), ("top-right", (8.5, -22), (8.5, -12)),
                     ("bottom-left", (-8.5, 22), (-8.5, 12)), ("bottom-right", (8.5, 22), (8.5, 12)),
                     ("left-top", (-22, -8.5), (-12, -8.5)), ("right-top", (22, -8.5), (12, -8.5))):
    print(f"  {name}: {[(round(s-2,2),d) for s,d in edges(p0, p1)]}")

print("== diagonal webs (scan across each web, perpendicular, at 8.3 mm x 8.3 mm from the centre)")
for name, c, dirv in (("TL", (-8.3, -8.3), (1, -1)), ("TR", (8.3, -8.3), (1, 1)), ("BL", (-8.3, 8.3), (1, 1)), ("BR", (8.3, 8.3), (1, -1))):
    d = np.array(dirv) / np.sqrt(2)
    p0, p1 = np.array(c) - 3.0 * d, np.array(c) + 3.0 * d
    e = edges(p0, p1)
    rise = [s for s, dd in e if dd > 0]; fall = [s for s, dd in e if dd < 0]
    print(f"  {name}: {e}" + (f" -> web {fall[-1]-rise[0]:.2f} mm" if rise and fall and fall[-1] > rise[0] else ""))

print("== cavity half-width behind the lips (scan along the slot centre-line depth 8 mm, sideways)")
for name, p0, p1 in (("top", (0, -12.0), (-14, -12.0)), ("top+", (0, -12.0), (14, -12.0)), ("bottom", (0, 12.0), (-14, 12.0)), ("bottom+", (0, 12.0), (14, 12.0))):
    print(f"  {name}: {edges(p0, p1)}")

# --- area: bright, unsaturated pixels inside the square, outside the penny -----------------
N = g.shape[0]
yy, xx = np.mgrid[0:N, 0:N]
X, Y = xx / K - 20 - MARG, yy / K - 20 - MARG
inside = (abs(X) <= 20.3) & (abs(Y) <= 20.3)
rr = np.hypot(X - 0.0, Y - 0.0)
for Tm in (140.0, 150.0, 160.0):
    alu = (g > Tm) & (sat < 70) & inside
    pen = np.hypot(X + 0.05, Y - 0.15) < 9.9      # penny (centre read off the grid) + blur
    a_vis = (alu & ~pen).sum() / K**2
    print(f"T={Tm:.0f}: visible aluminium outside the penny {a_vis:.0f} mm2")
alu = (g > T) & (sat < 70) & inside
Image.fromarray((alu * 255).astype(np.uint8)).save(f"{S}/alu_mask.png")
json.dump(R, open(f"{S}/measure.json", "w"))
