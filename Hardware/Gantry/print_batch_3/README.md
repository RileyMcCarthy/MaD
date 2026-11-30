# Batch 3: lower limit-switch brackets

These parts are final: their design files haven't changed since round 6, their tests pass, and no open work touches them. Each is checked against the maker's numbers for the nut it uses (80/20 13091 roll-in nut: 16.0 × 11.8 × 4.8, as modelled). Every file is already turned to its print orientation. Load the STLs in Bambu Studio and print them as they come. The STEP files are the same parts for CAD.

| File | How many | Size (mm) | What it is for |
|---|---|---|---|
| `endstop_soft_lo.stl` | 1 | 40 × 44 × 26 | The lower soft-limit switch's bracket (the one the firmware reads). |
| `endstop_esd_lo.stl` | 1 | 40 × 44 × 26 | The lower emergency-stop switch's bracket, 8 mm past the soft one. |

**Settings:** PETG, charcoal, 0.2 mm layers, 4 walls, 40 % infill, no supports.

The two upper brackets (`_hi`) are not in this batch: they sit by the head, which is still changing.

The NavKey mask first released here is gone: the NavKey is off the machine, and a printed mask is spare.
