# Batch 6: the two soft-limit brackets, a top plate and the DC-DC carrier

All four pass the print check with nothing standing, and every nut, screw and tie on them has a clear way in. Every file is already turned to its print orientation. Load the STLs in Bambu Studio and print them as they come. The STEP files are the same parts for CAD.

| File | How many | Size (mm) | What it is for |
|---|---|---|---|
| `endstop_soft_lo.stl` | 1 | 40 × 44 × 26 | The lower soft-limit switch's bracket, its tie saddle between the two nut traps. It replaces the batch 3 copy: throw that one away. |
| `endstop_soft_hi.stl` | 1 | 40 × 44 × 26 | The upper soft-limit switch's bracket. |
| `top_plate_nx.stl` | 1 | 96 × 118 × 22 | The top plate on the column's left side, joining the column to the arm. |
| `rl_carrier.stl` | 1 | 41 × 72 × 5 | Thin plate that carries the two DC-DC converters in the rear-left bay. Drawn from the makers' drawings (body 21.3–22.3 long, at most 9.7 thick): if you have the converters, check one against those numbers first. |

**Settings:** PETG, charcoal, 0.2 mm layers, 4 walls, 40 % infill, no supports.

`print_batch_4/ds2_carrier` and `print_batch_5/cell_plate` were refreshed on the day this batch was released; a copy printed from either version works (each folder's README says what changed).
