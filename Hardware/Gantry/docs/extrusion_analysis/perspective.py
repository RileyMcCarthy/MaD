"""How far from square-on was the camera, and does the correction hold up?

Three independent cues:
  1. the outline's four corners (a homography to a square: rotation, tilt and keystone);
  2. the penny's ellipse in the RAW photo (a circle seen at a tilt is an ellipse);
  3. after rectifying with (1) only: is the penny round, are the four corner chambers square
     and equal, are the four slots equal? None of those were used to compute (1).
"""
import sys
import numpy as np
from PIL import Image
from scipy import ndimage as ndi

S = sys.argv[1]
im = np.asarray(Image.open(f"{S}/extrusion_0.jpg").convert("RGB")).astype(float)
TL, TR, BL, BR = np.array([[581.3, 706.5], [1005.3, 689.6], [599.9, 1132.9], [1025.3, 1112.9]])   # edges.py / rectify.py

def fit_ellipse(mask):
    edge = mask & ~ndi.binary_erosion(mask)
    ey, ex = np.nonzero(edge)
    x, y = ex.astype(float), ey.astype(float)
    x0, y0 = x.mean(), y.mean(); xn, yn = x - x0, y - y0
    D = np.column_stack([xn**2, xn * yn, yn**2, xn, yn, np.ones_like(xn)])
    _, _, Vt = np.linalg.svd(D, full_matrices=False)
    A, B, C, Dd, E, F = Vt[-1]
    M = np.array([[A, B / 2], [B / 2, C]])
    cen = np.linalg.solve(2 * M, [-Dd, -E])
    Fc = F + 0.5 * (Dd * cen[0] + E * cen[1])
    w, v = np.linalg.eigh(M)
    ax = np.sqrt(-Fc / w)
    o = np.argsort(ax)[::-1]
    return cen + [x0, y0], ax[o[0]], ax[o[1]], np.degrees(np.arctan2(v[1, o[0]], v[0, o[0]]))

def penny_mask(img, win):
    R, G, B = img[..., 0], img[..., 1], img[..., 2]
    out = []
    for dthr in (45, 55, 65):                                  # three thresholds: is the shape robust?
        m = (R - B > dthr) & (R > 110) & (G - B > 10) & (R - G > 15)
        w = np.zeros_like(m); w[win[0]:win[1], win[2]:win[3]] = True
        m = ndi.binary_opening(m & w, iterations=2)
        lab, n = ndi.label(m)
        k = 1 + int(np.argmax(ndi.sum(m, lab, range(1, n + 1))))
        out.append(ndi.binary_closing(ndi.binary_fill_holes(lab == k), iterations=3))
    return out

print("== 1. the outline")
print("  in-plane rotation of the profile in the photo: %.2f deg" % np.degrees(np.arctan2(TR[1] - TL[1], TR[0] - TL[0])))
top, bot, lef, rig = np.linalg.norm(TR - TL), np.linalg.norm(BR - BL), np.linalg.norm(BL - TL), np.linalg.norm(BR - TR)
print("  sides px: top %.1f bottom %.1f left %.1f right %.1f" % (top, bot, lef, rig))
print("  keystone: bottom/top %.4f, right/left %.4f ; mean width/mean height %.4f" % (bot / top, rig / lef, (top + bot) / (lef + rig)))
ang = lambda a, b: np.degrees(np.arccos(np.dot(a, b) / np.linalg.norm(a) / np.linalg.norm(b)))
print("  corner angles deg: TL %.2f TR %.2f BL %.2f BR %.2f" % (ang(TR - TL, BL - TL), ang(TL - TR, BR - TR), ang(TL - BL, BR - BL), ang(TR - BR, BL - BR)))

# homography plane(mm, square of side 1 centred at 0) -> image
src = np.array([[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]])
dst = np.array([TL, TR, BL, BR])
A = []
for (X, Y), (u, v) in zip(src, dst):
    A.append([X, Y, 1, 0, 0, 0, -u * X, -u * Y, -u]); A.append([0, 0, 0, X, Y, 1, -v * X, -v * Y, -v])
H = np.linalg.svd(np.array(A))[2][-1].reshape(3, 3); H /= H[2, 2]
print("  projective terms of the homography (0 = no keystone): %.5f %.5f per side-length" % (H[2, 0], H[2, 1]))
for f in (1450.0, 2900.0):                                   # iPhone 1x and 2x at this image size
    K = np.array([[f, 0, 750.0], [0, f, 1000.0], [0, 0, 1]])
    B = np.linalg.inv(K) @ H
    s = 2.0 / (np.linalg.norm(B[:, 0]) + np.linalg.norm(B[:, 1]))
    r1, r2, t = B[:, 0] * s, B[:, 1] * s, B[:, 2] * s
    n = np.cross(r1, r2); n /= np.linalg.norm(n)
    los = t / np.linalg.norm(t)
    print("  assuming focal %4.0f px: plane normal vs line of sight %.1f deg, vs optical axis %.1f deg; r1.r2 = %.3f |r1|/|r2| = %.4f"
          % (f, np.degrees(np.arccos(abs(n @ los))), np.degrees(np.arccos(abs(n[2]))), r1 @ r2 / np.linalg.norm(r1) / np.linalg.norm(r2), np.linalg.norm(r1) / np.linalg.norm(r2)))

print("== 2. the penny in the raw photo (three colour thresholds)")
for m in penny_mask(im, (760, 1060, 660, 960)):
    c, a, b, th = fit_ellipse(m)
    print("  axes %.2f x %.2f px, ratio %.4f (a tilt of %.1f deg if the coin lies flat), long axis at %.0f deg" % (2 * a, 2 * b, b / a, np.degrees(np.arccos(b / a)), th))

print("== 3. after rectifying with the outline only")
rect = np.load(f"{S}/rect.npy")                              # 20 px/mm if the side is 40.0
for m in penny_mask(rect, (300, 740, 300, 740)):
    c, a, b, th = fit_ellipse(m)
    print("  penny: %.2f x %.2f px, ratio %.4f, long axis at %.0f deg -> side of the profile = %.2f mm (long axis), %.2f mm (mean)"
          % (2 * a, 2 * b, b / a, th, 40.0 * 19.05 * 20 / (2 * a), 40.0 * 19.05 * 20 / (2 * np.sqrt(a * b))))
