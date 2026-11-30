"""Deskew the end face, put it on a mm grid (origin = profile centre), save for measuring."""
import sys
import numpy as np
from PIL import Image
from scipy import ndimage as ndi

S = sys.argv[1]
im = np.asarray(Image.open(f"{S}/extrusion_0.jpg").convert("RGB")).astype(float)
cx, cy, a, b, ang = np.load(f"{S}/penny.npy")
# corners of the outer square from the fitted edges (edges.py): left/right x at two rows, top/bottom y at two cols
# left x(y) = 583.6 @760, 596.9 @1065 ; right 1008.6 @760, 1023.0 @1065 ; top y(x) 704.2 @640, 691.0 @970 ; bottom 1131 @640, 1116 @960
def line(p0, p1):
    (u0, v0), (u1, v1) = p0, p1
    m = (v1 - v0) / (u1 - u0)
    return m, v0 - m * u0
ml, cl = line((760, 583.6), (1065, 596.9))      # x = ml*y + cl
mr, cr = line((760, 1008.6), (1065, 1023.0))
mt, ct = line((640, 704.2), (970, 691.0))       # y = mt*x + ct
mb, cb = line((640, 1131.0), (960, 1116.0))
def corner(mv, cv, mh, ch):                     # x = mv*y + cv ; y = mh*x + ch
    y = (mh * cv + ch) / (1 - mh * mv)
    return np.array([mv * y + cv, y])
TL, TR, BL, BR = corner(ml, cl, mt, ct), corner(mr, cr, mt, ct), corner(ml, cl, mb, cb), corner(mr, cr, mb, cb)
print("corners TL TR BL BR", np.round([TL, TR, BL, BR], 1).tolist())
print("side lengths px: top %.1f bottom %.1f left %.1f right %.1f" % (np.linalg.norm(TR - TL), np.linalg.norm(BR - BL),
      np.linalg.norm(BL - TL), np.linalg.norm(BR - TR)))
d1, d2 = np.linalg.norm(BR - TL), np.linalg.norm(BL - TR)
print("diagonals px %.1f %.1f" % (d1, d2))
kp = 2 * np.sqrt(a * b) / 19.05
print("penny scale %.3f px/mm (geometric mean of the axes); thickness-corrected (1.52 mm proud at ~140 mm) %.3f" % (kp, kp * (1 - 1.52 / 140)))
for nm, v in (("top", np.linalg.norm(TR - TL)), ("bottom", np.linalg.norm(BR - BL)), ("left", np.linalg.norm(BL - TL)), ("right", np.linalg.norm(BR - TR))):
    print(f"  {nm}: {v / kp:.2f} mm by the penny, {v / (kp * (1 - 1.52 / 140)):.2f} mm thickness-corrected")

# homography: the four corners -> a 40 x 40 square, 20 px/mm, with a 6 mm margin
K, MARG = 20.0, 6.0
N = int((40 + 2 * MARG) * K)
dst = np.array([[MARG, MARG], [MARG + 40, MARG], [MARG, MARG + 40], [MARG + 40, MARG + 40]]) * K
src = np.array([TL, TR, BL, BR])
A = []
for (X, Y), (u, v) in zip(dst, src):            # map OUTPUT (X,Y) -> INPUT (u,v)
    A.append([X, Y, 1, 0, 0, 0, -u * X, -u * Y, -u])
    A.append([0, 0, 0, X, Y, 1, -v * X, -v * Y, -v])
_, _, Vt = np.linalg.svd(np.array(A))
Hm = Vt[-1].reshape(3, 3)
yy, xx = np.mgrid[0:N, 0:N]
den = Hm[2, 0] * xx + Hm[2, 1] * yy + Hm[2, 2]
u = (Hm[0, 0] * xx + Hm[0, 1] * yy + Hm[0, 2]) / den
v = (Hm[1, 0] * xx + Hm[1, 1] * yy + Hm[1, 2]) / den
out = np.stack([ndi.map_coordinates(im[..., c], [v, u], order=1) for c in range(3)], -1)
Image.fromarray(out.astype(np.uint8)).save(f"{S}/rect.png")
np.save(f"{S}/rect.npy", out)
# where the penny lands in the rectified frame: check it is round and 19.05 mm
