"""Before / after: the raw photo with the fitted outline, and the same face squared up."""
import sys
import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from PIL import Image
sys.path.insert(0, ".")
import vitamins as V
S, OUT = sys.argv[1], sys.argv[2]
raw = np.asarray(Image.open(f"{S}/extrusion_0.jpg").convert("RGB"))
rect = np.clip(np.load(f"{S}/rect.npy") / 255.0, 0, 1)
TL, TR, BL, BR = np.array([[581.3, 706.5], [1005.3, 689.6], [599.9, 1132.9], [1025.3, 1112.9]])
fig, (a0, a1) = plt.subplots(1, 2, figsize=(15.5, 8.2), dpi=100)
a0.imshow(raw)
q = np.array([TL, TR, BR, BL, TL])
a0.plot(q[:, 0], q[:, 1], color="#ff3df2", lw=1.6)
cx, cy = q[:4].mean(0)
a0.plot([cx - 300, cx + 300], [cy, cy], color="white", lw=0.8, ls=":"); a0.plot([cx, cx], [cy - 300, cy + 300], color="white", lw=0.8, ls=":")
for (x, y), t in zip((TL, TR, BL, BR), ("89.8°", "90.4°", "89.8°", "90.0°")):
    a0.text(x, y, t, color="black", fontsize=9, ha="center", va="center", bbox=dict(boxstyle="round,pad=0.2", fc="#ff3df2", ec="none"))
a0.set_xlim(500, 1110); a0.set_ylim(1210, 620)
a0.set_title("As photographed: the profile is rotated 2.3° and the camera is about 5° off square-on.\n"
             "Fitted outline in magenta: sides 424.3 / 425.9 / 426.8 / 423.8 px (they should be equal)", fontsize=10.5)
a0.set_xticks([]); a0.set_yticks([])
M = 6.0
a1.imshow(rect, extent=[-20 - M, 20 + M, 20 + M, -20 - M])
for e in V._profile_face().edges():
    pts = [e.position_at(t) for t in np.linspace(0, 1, 24)]
    a1.plot([p.X for p in pts], [-p.Y for p in pts], color="#00e5ff", lw=1.2)
a1.set_xlim(-25, 25); a1.set_ylim(25, -25); a1.set_xticks(range(-20, 21, 5)); a1.set_yticks(range(-20, 21, 5)); a1.tick_params(labelsize=8)
a1.grid(True, color="white", lw=0.3, alpha=0.35)
a1.set_title("Squared up (projective transform from the four fitted edges), on a mm grid.\n"
             "Cyan: the section now in the CAD model. Every dimension was measured on this image.", fontsize=10.5)
fig.tight_layout(); fig.savefig(OUT)
