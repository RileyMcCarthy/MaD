"""The rectified end face with the measured dimensions drawn on it."""
import sys
import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Circle

S, OUT = sys.argv[1], sys.argv[2]
img = np.clip(np.load(f"{S}/rect.npy") / 255.0, 0, 1)
M = 6.0
fig, ax = plt.subplots(figsize=(9.6, 9.6), dpi=110)
ax.imshow(img, extent=[-20 - M, 20 + M, 20 + M, -20 - M])
C, C2 = "#00e5ff", "#ffe14d"

def dim(p0, p1, text, off=(0, 0), color=C, ha="center", va="center"):
    ax.annotate("", xy=p1, xytext=p0, arrowprops=dict(arrowstyle="<->", color=color, lw=1.6, shrinkA=0, shrinkB=0))
    mx, my = (p0[0] + p1[0]) / 2 + off[0], (p0[1] + p1[1]) / 2 + off[1]
    ax.text(mx, my, text, color="black", fontsize=10.5, ha=ha, va=va, weight="bold",
            bbox=dict(boxstyle="round,pad=0.22", fc=color, ec="none", alpha=0.95))

ax.add_patch(Circle((-0.05, 0.15), 9.525, fill=False, ec=C2, lw=1.8, ls="--"))
ax.text(0, 0.2, "US cent\n19.05 mm\n(the scale)", color="black", fontsize=10, ha="center", va="center", weight="bold",
        bbox=dict(boxstyle="round,pad=0.25", fc=C2, ec="none", alpha=0.9))
dim((-20, -23.3), (20, -23.3), "40 mm  (39.5–40.4 by the penny)")
dim((23.3, -20), (23.3, 20), "40", off=(0.2, 0), ha="center")
ax.texts[-1].set_rotation(90)
dim((-4.05, -17.2), (4.05, -17.2), "slot 8.1 ± 0.2", off=(0, 1.6))
dim((-5.5, -20), (-5.5, -15.4), "lip 4.6", off=(-3.3, 0.4))
dim((-18.3, -15), (-11.8, -15), "6.5", off=(0, 1.5))
dim((-20, 12.3), (-18.3, 12.3), "wall 1.7", off=(4.2, -1.6))
dim((-10.1, 13.6), (10.1, 13.6), "cavity 20.2 behind the lips", off=(0, -1.5))
dim((7.25, -9.4), (8.7, -7.95), "web 2.05", off=(4.3, -2.2))
dim((17.3, 17.3), (20, 20), "corner R ≈ 4.5", off=(-4.9, 3.8))
ax.set_xlim(-26, 26); ax.set_ylim(26, -26)
ax.set_xticks(range(-20, 21, 5)); ax.set_yticks(range(-20, 21, 5))
ax.tick_params(labelsize=8, colors="#444")
ax.grid(True, color="white", lw=0.3, alpha=0.35)
ax.set_title("Riley's extrusion, end face rectified to a mm grid and scaled from the penny\n"
             "40 × 40, slot 8, light type: hollow corner chambers, 2 mm diagonal webs (centre hidden by the coin)", fontsize=11)
fig.tight_layout()
fig.savefig(OUT)
