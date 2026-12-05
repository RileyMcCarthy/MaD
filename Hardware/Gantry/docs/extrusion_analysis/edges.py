"""Outer edges of the extrusion end face: fit a line to each, get rotation/keystone and size in px."""
import sys
import numpy as np
from PIL import Image
from scipy import ndimage as ndi

S = sys.argv[1]
im = np.asarray(Image.open(f"{S}/extrusion_0.jpg").convert("RGB")).astype(float)
g = ndi.gaussian_filter(im.min(-1), 1.0)            # "aluminium-ness": bright and unsaturated
cx, cy, a, b, ang = np.load(f"{S}/penny.npy")

# pick the threshold from the two populations inside the profile's bounding region
roi = g[690:1125, 590:1025]
hist, bins = np.histogram(roi, bins=32, range=(0, 256))
print("hist", hist.tolist())
T = 128.0

def cross(profile, start, step, T=T):
    """First index (sub-pixel) walking from start in step direction where profile rises above T."""
    i = start
    while 0 <= i + step < len(profile):
        p0, p1 = profile[i], profile[i + step]
        if p0 < T <= p1:
            return i + step * (T - p0) / (p1 - p0)
        i += step
    return np.nan

rows_top = list(range(730, 800, 4))          # through the upper chambers
rows_bot = list(range(1040, 1100, 4))        # through the lower chambers
cols_l = list(range(615, 680, 4))
cols_r = list(range(940, 1000, 4))
L = [(y, cross(g[y], 560, +1)) for y in rows_top + rows_bot]
Rr = [(y, cross(g[y], 1060, -1)) for y in rows_top + rows_bot]
Tt = [(x, cross(g[:, x], 660, +1)) for x in cols_l + cols_r]
for name, pts in (("left", L), ("right", Rr), ("top", Tt)):
    p = np.array(pts)
    m, c = np.polyfit(p[:, 0], p[:, 1], 1)
    print(f"{name}: slope {m:+.4f} ({np.degrees(np.arctan(m)):+.2f} deg) resid {np.std(p[:,1]-(m*p[:,0]+c)):.2f} px;",
          "samples", np.round(p[::4, 1], 1).tolist())
# bottom edge: look at the column profile below the lower chambers
for x in (640, 660, 960, 980):
    col = g[1080:1150, x]
    print("bottom col", x, np.round(col[::3]).astype(int).tolist())
