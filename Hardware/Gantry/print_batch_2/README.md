# Batch 2: grips and carriage

The two grips' printed parts and the carriage. Every file is already turned to its print orientation. Load the STLs in Bambu Studio and print them as they come. The STEP files are the same parts for CAD. The upper grip and the belt clamp here are replaced by batch 7's; the grip jaws and the carriage plate work as they are (the main README's "Batches" table lists the hand work).

| File | How many | Size (mm) | What it is for |
|---|---|---|---|
| `grip_jaw.stl` | 2 | 12.5 × 34 × 20 | The loose jaw in each grip, the one the knob pushes. |
| `upper_grip.stl` | 1 | 45.5 × 36 × 35 | The upper grip's body, hung from the load cell. |
| `carriage_plate.stl` | 1 | 76 × 97 × 84 | Bolts to the MGN12 carriage block and carries the lower grip. |
| `belt_clamp.stl` | 1 | 20 × 64 × 5.8 | Clamps both belt ends to the carriage plate. |

**Settings:** PETG, charcoal, 0.2 mm layers, 4 walls, 40 % infill, no supports. The strength checks assume these settings (1.8 mm of wall, 40 % infill): use no fewer walls and no less infill, and do not print the carriage plate solid (its weight is what the unpowered motor holds).

**Hardware to have ready:** the black-oxide 3 × 32 dowels (guide pins) and the grips' M6 bolts; see `docs/where_to_buy.md`.
