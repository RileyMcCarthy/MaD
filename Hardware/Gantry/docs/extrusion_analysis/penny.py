"""Scale the extrusion end-face photo from the penny (US cent, 19.05 mm)."""
import sys
import numpy as np
from PIL import Image
from scipy import ndimage as ndi

S = sys.argv[1]
im = np.asarray(Image.open(f"{S}/extrusion_0.jpg").convert("RGB")).astype(float)
R, G, B = im[..., 0], im[..., 1], im[..., 2]
mx, mn = im.max(-1), im.min(-1)

# --- the penny: copper = strongly red-over-blue, mid brightness -----------------------
copper = (R - B > 55) & (R > 110) & (G - B > 15) & (R - G > 20)
win = np.zeros_like(copper); win[760:1060, 660:960] = True   # the end face only (orange wires below are copper-coloured too)
copper = ndi.binary_opening(copper & win, iterations=2)
lab, n = ndi.label(copper)
sizes = ndi.sum(copper, lab, range(1, n + 1))
k = 1 + int(np.argmax(sizes))
penny = ndi.binary_fill_holes(lab == k)
penny = ndi.binary_closing(penny, iterations=3)
ys, xs = np.nonzero(penny)
print("penny pixels", penny.sum(), "bbox x", xs.min(), xs.max(), "y", ys.min(), ys.max())

# edge points -> least-squares ellipse (general conic, then to centre/axes)
edge = penny & ~ndi.binary_erosion(penny)
ey, ex = np.nonzero(edge)
x, y = ex.astype(float), ey.astype(float)
x0, y0 = x.mean(), y.mean()
xn, yn = x - x0, y - y0
D = np.column_stack([xn**2, xn * yn, yn**2, xn, yn, np.ones_like(xn)])
_, _, Vt = np.linalg.svd(D, full_matrices=False)
A, Bc, C, Dd, E, F = Vt[-1]
M = np.array([[A, Bc / 2], [Bc / 2, C]])
cen = np.linalg.solve(2 * M, [-Dd, -E])
Fc = F + 0.5 * (Dd * cen[0] + E * cen[1])
w, v = np.linalg.eigh(M)
axes = np.sqrt(-Fc / w)
order = np.argsort(axes)[::-1]
a, b = axes[order]
major = v[:, order[0]]
ang = np.degrees(np.arctan2(major[1], major[0]))
cx, cy = cen + [x0, y0]
# moments cross-check (area + second moments of the filled mask)
area = penny.sum()
print(f"ellipse centre ({cx:.1f}, {cy:.1f}) semi-axes a={a:.2f} b={b:.2f} px  ratio b/a={b/a:.4f}  major axis at {ang:.1f} deg")
print(f"area check: pi*a*b={np.pi*a*b:.0f} vs mask {area}")
res = (D @ Vt[-1])
print(f"px/mm along major {2*a/19.05:.3f}, along minor {2*b/19.05:.3f}; equivalent-circle {2*np.sqrt(area/np.pi)/19.05:.3f}")
np.save(f"{S}/penny.npy", np.array([cx, cy, a, b, ang]))

# overlay for a look
ov = im.copy()
ov[edge] = [0, 255, 0]
alu = (mn > 150) & (mx - mn < 45)
ov[alu & ~penny] = 0.5 * ov[alu & ~penny] + 0.5 * np.array([255, 0, 255])
Image.fromarray(ov[640:1180, 540:1080].astype(np.uint8)).resize((1080, 1080)).save(f"{S}/overlay.png")
