# Batch 5: eight parts, all clean under the stricter print check

Every printed part in the machine now passes the layer-by-layer print check, and every nut, screw, T-nut and tie has a clear way in. These eight are final and wait on nothing you still have to measure. Every file is already turned to its print orientation. Load the STLs in Bambu Studio and print them as they come. The STEP files are the same parts for CAD.

| File | How many | Size (mm) | Colour | What it is for |
|---|---|---|---|---|
| `lid_rl.stl` | 1 | 174 × 199 × 15 | charcoal | Lid of the rear-left bay. **Trial part:** press an M3 nut into one of its pockets (5.6 mm across for a 5.5 nut). Tell me if it is too tight or falls out; the other three lids wait on that. |
| `motor_bracket.stl` | 1 | 89 × 62 × 22 | charcoal | Holds the motor at the column's foot. |
| `motor_plate.stl` | 1 | 48 × 62 × 19 | charcoal | The sliding plate the motor bolts to; the tension screw moves it. |
| `cell_plate.stl` | 1 | 52 × 66 × 62 | charcoal | Hangs the load cell's fixed end under the top arm. |
| `endstop_esd_hi.stl` | 1 | 40 × 44 × 26 | charcoal | The upper emergency-stop switch's bracket. |
| `jack_block.stl` | 1 | 85 × 57 × 20 | charcoal | Port pocket for the 24 V jack in the rear-right bay. |
| `foot_hood.stl` | 1 | 15 × 17 × 13 | charcoal | Small hood over the two signal cables where they go down through the deck. |
| `drip_tray.stl` | 1 | 42 × 114 × 45 | **light grey** | Slide-out tray in the front channel. |

**Settings:** PETG, 0.2 mm layers, 4 walls, 40 % infill, no supports. The lid is the largest part so far (174 × 199): check it fits your plate. Print the hood with another part so its layers have time to cool.

**Not in this batch, and why:**
- `encoder_plate`, `encoder_cover`, `motor_cover`, `idler_bracket`: wait on a caliper measurement of the encoder's cable gland.
- `tray_fl`, `tray_fr`: wait on a caliper measurement of one XB5 button (key and bezel).
- `usb_block`, `usb_plate`, `rl_carrier`: wait on caliper measurements of the bought boards they hold.
- `endstop_soft_lo` (reprint), `endstop_soft_hi`, `top_plate_nx`: wait on a yes/no from you.
