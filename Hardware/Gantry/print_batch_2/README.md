# Batch 2: grips and carriage

These parts are final: their design hasn't changed since round 7, their tests pass, and no open work touches them. Every file is already turned to its print orientation. Load the STLs in Bambu Studio and print them as they come. The STEP files are the same parts for CAD.

| File | How many | Size (mm) | What it is for |
|---|---|---|---|
| `grip_jaw.stl` | 2 | 12.5 × 34 × 20 | The loose jaw in each grip, the one the knob pushes. |
| `upper_grip.stl` | 1 | 45.5 × 36 × 35 | The upper grip's body, hung from the load cell. |
| `carriage_plate.stl` | 1 | 76 × 97 × 84 | Bolts to the MGN12 carriage block and carries the lower grip. |
| `belt_clamp.stl` | 1 | 20 × 64 × 5.8 | Clamps both belt ends to the carriage plate. |

**Settings:** PETG, charcoal, 0.2 mm layers, 4 walls, 40 % infill, no supports. The strength checks assume these settings (1.8 mm of wall, 40 % infill), so don't use fewer walls or less infill.

**Hardware to have ready:** the black-oxide 3 × 32 dowels (guide pins) and the grips' M6 bolts; see `docs/where_to_buy.md`.
