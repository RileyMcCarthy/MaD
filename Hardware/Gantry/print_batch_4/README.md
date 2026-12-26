# Batch 4: five small parts for the head, the drive and the plinth

Each one passes the layer-by-layer print check with nothing accepted for being small, and every nut, screw and zip tie on it has a clear way in. None waits on a measurement. Every file is already turned to its print orientation. Load the STLs in Bambu Studio and print them as they come. The STEP files are the same parts for CAD.

| File | How many | Size (mm) | What it is for |
|---|---|---|---|
| `ds2_carrier.stl` | 1 | 50 × 31 × 113 | Carries the DS2 add-on board on top of the arm, behind the load cell's saddle, with tie points for its two leads. |
| `wago_holder.stl` | 1 | 102 × 39 × 27 | Holds the Wago 221 connectors of junction X1 in two rows inside the plinth. |
| `motor_lead_arm.stl` | 1 | 39 × 18 × 10 | Strain relief for the motor's leads: sits under one motor plate screw, with a tie window at its end. |
| `lead_clamp.stl` | 1 | 6 × 16 × 7 | The small strap that clamps the load cell's leads under the saddle. |
| `lead_grommet.stl` | 1 | 12 × 12 × 6 | Grommet where the motor's leads pass down through the deck. |

**Settings:** PETG, charcoal, 0.2 mm layers, 4 walls, 40 % infill, no supports. The clamp and grommet are tiny: print them together with a larger part so each layer has time to cool.

`ds2_carrier.stl` was refreshed on 2026-11-27 (its two board-boss ramps lean 45° in place of 45.7°); a copy printed from either works.
