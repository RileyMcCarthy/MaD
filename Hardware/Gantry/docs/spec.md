# MaD mechanics: stage-2 spec (Cross Plinth)

This is the spec the Cross Plinth was built to (2026-11-07). It was chosen from three concepts by a judge step.
Later rounds amend it: see `requirements.md` for the current numbered requirements and `review_2026-11-08_findings.json` for the verified review.
Where they differ, `requirements.md` and the README win. Three sections here are superseded: 5 (the lids' drops, legs, tongues and motions), 11 (the wiring: wrong for the Edge v0.3 board) and 12 (the BOM). The NavKey it names is not on the machine: the front-right bevel carries the E-stop alone, and nothing replaces the NavKey's status light.

## Why this concept

Base concept B (Quad-tray plinth), rebuilt as the "Cross Plinth". B is the only concept that gets about 15 N of tip force in every direction while keeping all electronics behind the column, out of the drip zone. It does this with a 4040 cross that puts side moments into bending instead of base-extrusion torsion.

**Grafted from A**
- The 45 deg front bevel becomes the control face. It is printed into the two front trays, so B's separate pod and its 30 deg overhang problem go away.
- The 41 mm channel over the front spoke, with a slide-out light-grey drip tray directly under the load line.
- Controls fixed to the trays, not the lids, so no wires run through a lid.
- Ballast, the NavKey RGB as the status light, and one mirrored parametric function per part.

**Grafted from C**
- Pulley nip guards on motor_bracket and idler_bracket.
- Rear-only external connections, and one cable entry per slot at the column foot.

**Grafted from the structure research**
- The arm grows 40 mm to the rear and gets a cast tension bracket; top_plate_px is deleted.
- cell_plate gets a second screw in front of the cell.

**Deleted from B**
- console_pod and the two collar halves: the deck is raised to z 45 so it hides the brackets.
- The G2RL carrier PCB: the Finder 38.52 now fits.
- The 8 visible lid screws on the ±X faces.

**Net effect**
- Prints go from 22 to 26 and part designs from 19 to 18.
- A complete control box with E-stop, latching relay, RESET, NavKey, power entry, USB and a drip tray.
- About 2.7x today's tip force.

## Requirements (as numbered at stage 2)

```text
MACHINE
1. Force range is 1-10 N. Target ±1 % of reading from 2-10 N and ±10 mN from 1-2 N; this needs a cell of about 20 N full scale, and the 10 kg cell stays in this CAD stage. Zero drift ≤ 5 mN over 30 min.
2. Soft travel ≥ 500 mm (504 today). Jaw gap is 15-519 mm. Change the README minimum gauge to 15 mm, or recover 10 mm in a later stage.
3. Crosshead speed is 0.001-50 mm/s; replace the README's 0-2 m/s. Homing ≤ 5 mm/s. Sampling 1000 S/s (unchanged).
4. Jaw-to-jaw machine compliance:
   - ≤ 10 µm/N raw after the cell_plate and arm-bracket fixes;
   - ≤ 2 µm/N after a C(z) calibration with a steel dummy at bottom, mid and top of travel;
   - MGN12H must be Z0 or Z1 preload, and play at the lower jaw under ±5 N must be < 10 µm.
5. Upper and lower grip centrelines within 0.2 mm across the full travel. Position accuracy ±0.05 mm over 100 mm (dial indicator).

SAFETY
6. Only SELV 24 V DC inside any printed part. Supply is an external certified Class I brick, 24 V and at least 90 W (GST120A24-R7B), with its -V earthed.
7. E-stop:
   - red Ø40 mushroom, self-latching, twist to release, two NC direct-opening contacts;
   - on a yellow Ø55 ring with no text, the only yellow part on the machine;
   - centre ≥ 100 mm from the load line in X (140 here);
   - head 600-1700 mm above the floor;
   - nothing but the plinth edge within 20 mm of the ring.
8. E-stop NC1, the upper ESD switch and the lower ESD switch are in series with K1's coil. K1's contact (DC1 ≥ 8 A at 24 V) switches TB6600 V+. No switch contact ever carries motor current.
9. K1 self-holds. Only the blue RESET re-arms it. Releasing the E-stop, or an ESD switch re-closing, never re-powers the motor. Rocker OFF drops K1.
10. Firmware sense inputs:
    - J17 (ESD_POWER) from TB6600 V+ through 1 kΩ 0.5 W;
    - J13 (ESD_A) from E-stop NC2 through 1 kΩ 0.5 W;
    - DOOR input shorted;
    - J11/J12 as Riley decides (open question 4).
11. Drive-pulley and idler nips guarded: no opening larger than 8 x 3 mm within 10 mm of a pulley. The straight belt runs may stay open in this stage.
12. The power rocker is reachable from the operator position (front bevel), because every latched fault currently needs a reboot.

STURDINESS
13. Horizontal push at the upper-knob height (about 814 mm above the bench) needed to tip the machine:
    - with ballast: ≥ 15 N in +X, -X, +Y and -Y;
    - without ballast: ≥ 13.5 N;
    - static tip angle ≥ 30 deg.
14. No base load path through extrusion torsion. The column foot is tied by cast brackets to an X member (±X faces) and to Y members (front and back faces).
15. First side-sway mode ≥ 22 Hz (tap test at the upper knob). Sway ≤ 0.25 mm under 5 N at the upper knob. The base stays outside the force loop.
16. Mass ≤ 9 kg without the brick. Footprint 350 x 350 mm. Height ≤ 0.95 m above the bench. Four rubber feet of at least 70 Shore A.

PRINTING AND ASSEMBLY
17. Every printed part prints without supports:
    - overhangs ≤ 45 deg (the bevel is exactly 45 deg; allow +0.5 deg tolerance);
    - bridges ≤ 25 mm;
    - horizontal holes over 6 mm get a teardrop or truncated-teardrop roof;
    - PETG, 4 walls, 40 % infill;
    - every part is one valid solid.
18. Every NEW part fits 220 x 220 x 200 mm. No part exceeds the 250 mm bed.
19. No heat-set inserts and no tapped or self-tapping holes. M5 goes into drop-in slot-8 T-nuts; M3 and M2 go into nut traps or side-entry slots.
20. Every screw is reachable with a 45 mm straight driver in assembly order (extend the test_fit "before" lists to the electronics).
21. Hex keys stay at 1.5 / 2.5 / 3 / 4 mm (5 mm only if an M6 socket screw is used). No new screw sizes.
22. Each tray and lid fits only one way: per-quadrant cutouts, tongues and pins.
23. SD card, fuse, Edge board and relay can be reached in ≤ 2 min with one 2.5 mm key.
24. No cable is visible on the frame. Frame cables run under slot-8 cover strips and enter the plinth at two column-foot notches plus one motor slot. Only DC-in and USB-C leave, both on the rear face.
25. Clearances:
    - P2 module top (estimated 42 mm above the PCB) ≥ 15 mm below the lid underside;
    - K1 top ≥ 3 mm below the lid underside;
    - deck ≥ 25 mm below the motor bracket;
    - lower jaw ≥ 150 mm above the drip-tray rim at the bottom hard stop;
    - carriage clears everything across its travel.
26. Thermal rise inside RR ≤ 15 K after 1 h at full motor current (measure).

SPLASH
27. No deck opening within 60 mm of the load line except the drip tray. The tray holds ≥ 100 ml, sits under (0, -100) with ≥ 15 mm margin, and is removable forward.
28. Electronics only in the rear bays, ≥ 120 mm behind the load line. The only openings above electronics are the column notches and the motor slot, all behind the column.
29. The DS2 Addon is enclosed under the head cap.

LOOK
30. Three masses: the plinth, the bare silver column and the head cap. The aluminium cross shows only as recessed end-cap windows centred on each plinth face.
31. Outer radii only {0, R_S 1, R_M 4, R_L 12}. Fillet edges that are vertical in print; chamfer horizontal edges: C_FOOT 0.6 on bed edges, C_EDGE 1 on visible horizontal edges, C_SIG 3 only on the plinth-lid and head-cap top perimeters.
32. A 1.0 mm reveal at every seam, including one continuous V-reveal at z 42 round the plinth. Seams lie only on aluminium faces or x = 0.
33. Colour:
    - charcoal (about RAL 7021) for ≥ 80 % of printed mass;
    - light-grey accent (about RAL 7035) for ≤ 20 %, used only on the grip knobs and the drip tray;
    - estop_ring is the only yellow part;
    - no other red, yellow, orange or green prints.
34. Fasteners:
    - none on the top, front or bevel faces of the plinth;
    - visible heads only ISO 4762, counterbored 0.5 mm, on the rear and side faces, on the 20 mm grid;
    - labels are IEC symbols, 3.5 mm cap height, debossed 0.4;
    - one 12 mm MaD wordmark, on the head cap.
35. Bought parts use the real downloaded models where one exists. Otherwise use an envelope of the datasheet size, marked UNVERIFIED in code.
```

## Build spec

```text
CROSS PLINTH: stage-2 build spec (base and control box, head cap, guards, two stiffness fixes)

0. SUMMARY
The 300 mm Y base, foot x2, base_plate_px/nx and driver_cradle are replaced by a 350 x 350 x 99 mm plinth.
- Structure: four printed trays bolted round a 4040 cross (one X beam plus two spokes). The column stands on the cross through four cast corner brackets.
- Lids: four lids, printed deck-down.
- Front trays: each carries a 45 deg bevel with the controls.
  - FL: power rocker and blue RESET.
  - FR: NavKey and E-stop on a yellow ring.
- Rear trays hold the electronics.
  - RL: MaD Edge board.
  - RR: TB6600, latching relay K1, fuse and DC inlet.
- Drip tray: a light-grey tray slides in the 41 mm channel over the front spoke, under the load line.
- Head cap: closes the arm and the DS2 Addon.

Everything above z = 0 is unchanged (column, rail, drive, carriage, grips, endstops, encoder, layout() and its travel bisection), except these edits:
- arm +40 mm to the rear, with a cast bracket;
- top_plate_px deleted;
- cell_plate gets a second screw;
- motor_bracket and idler_bracket get pulley guards;
- board_plate is replaced by head_cap.

1. FRAME AND DATUMS
All mm. Machine frame unchanged: Z up, column foot z 0, -Y is the operator side, +X is the drive side, load line (0, -100).
- Bench plane z -54 (was -48). Tray floors z -44..-40. Skeleton z -40..0. Tray walls rise to z 42. Lids z 42..45. The deck is 99 above the bench.
- Quadrant signs qx = sign(x), qy = sign(y): FL (-,-), FR (+,-), RL (-,+), RR (+,+).
- Tray inner faces: |x| = 20.5 (spoke sides) and |y| = 20.5 (X-beam faces). Outer faces: |x| = 175 and |y| = 175.
- Front bevel (front trays and drip tray):
  - outer surface plane through (y -175, z 0) and (y -130, z 45), 45 deg, wall 3.0 thick measured normal to the face;
  - a horizontal land at z 45 from y -130 to -125.76;
  - control axes lie along n_out = (0, -0.7071, +0.7071) through (x_c, -152.5, 22.5), the slant midpoint; the slant is 63.6 long.
- Top reveals:
  - y -20.5, between the front lids (rear edge y -21) and the rear lids (front edge y -20);
  - x 0, between the rear lids and between the front-lid tabs;
  - |x| 21 and |y| 21 round the column;
  - the drip-tray edges.
  Every seam lies over an aluminium face.

2. PARAMETERS (add to params.py; BASE_LEN and DRIVER_Z/DRIVER_GAP retire)
```python
# design language
R_S, R_M, R_L = 1.0, 4.0, 12.0          # the only outer radii
C_FOOT, C_EDGE, C_SIG = 0.6, 1.0, 3.0   # 45 deg chamfers: bed edge, horizontal visible edge, plinth/head top perimeter
WALL_PANEL, WALL_SHELL = 3.0, 2.4
REVEAL, FIT, GRID = 1.0, 0.25, 20.0
CBORE_EXTRA_D, CBORE_EXTRA_H = 0.6, 0.5
LABEL_CAP_H, WORDMARK_H, DEBOSS = 3.5, 12.0, 0.4
BED_NEW = (220.0, 220.0, 200.0)
COL_PRIMARY, COL_ACCENT, COL_YELLOW = '#2E3234', '#CBD0CC', '#F9A900'   # ~RAL 7021 / 7035 / 1003
# skeleton, z -40..0
XBEAM_LEN = 340.0                 # x -170..170, y +-20 (new 4040 cut)
SPOKE_LEN = 150.0                 # y -170..-20 and +20..+170, both cut from the old 300 base
BRACKET_LEG, BRACKET_W, BRACKET_T, BRACKET_HOLE = 40.0, 36.0, 4.0, 20.0   # cast 40-series corner bracket envelope, VERIFY
BALLAST = (300.0, 40.0, 10.0)     # steel flat under the X beam, x +-150, y +-20, z -50..-40, 0.94 kg
BALLAST_SCREW_X = 100.0           # +-x, M5 x 20 ISO 10642 into X-beam bottom-slot T-nuts
ENDCAP_T = 4.0                    # bought 40x40 caps on X-beam and spoke ends
# plinth
PLINTH_HALF, SEAM = 175.0, 20.5
FLOOR_Z0, FLOOR_T, WALL_TOP, DECK_Z, BENCH_Z = -44.0, 4.0, 42.0, 45.0, -54.0
LIP = (8.5, 20.5)                 # |x| range of the floor lip under each spoke, z -44..-40, |y| 24..168
FOOT_D, FOOT_H, FOOT_XY = 25.0, 10.0, 160.0
BEVEL_P0, BEVEL_P1 = (-175.0, 0.0), (-130.0, 45.0)   # (y, z) of the outer bevel line
CTRL_YZ = (-152.5, 22.5)
FRAME_PAD = (16.0, 3.0)           # dia x extra thickness round each M5 frame screw (wall + pad = 6)
TRAY_SCREW_XBEAM_X = (60.0, 140.0)   # |x|, z -20, into the X-beam front/rear slot
TRAY_SCREW_SPOKE_Y = 100.0           # |y|, z -20, into the spoke side slot
NOTCH = (30.0, 14.0)                 # cable notch width x depth, open at the wall top (z 28..42)
NOTCH_XBEAM_X = 120.0                # |x| on every tray's X-beam-side wall
NOTCH_SPOKE_Y = (40.0, 140.0)        # rear trays' spoke-side wall
# lids
REAR_LID_TONGUE_X = (40.0, 160.0)    # into windows in the front trays' X-beam-side wall, z 37..40
REAR_LID_LEG_X = (80.0, 160.0)       # 10 x 12 legs standing on the X-beam top, y -6..6
REAR_LID_SCREW_X = (60.0, 140.0)     # M3 through the rear wall, z 35
FRONT_LID_TONGUE_X = (60.0, 140.0)   # into pockets under the bevel land
FRONT_LID_SCREW_Y = -60.0            # M3 through the outer side wall, z 35
# controls (x on the bevel at CTRL_YZ)
NAVKEY_X, NAVKEY_CUT_D, NAVKEY_SQ, NAVKEY_BOSS = 70.0, 36.0, 34.0, (8.0, 2.0)
ESTOP_X, ESTOP_CUT_D, ESTOP_KEY_W, ESTOP_KEY_FLAT = 140.0, 22.5, 3.2, 24.1
ESTOP_RING_D, ESTOP_RING_T, ESTOP_BEHIND = 55.0, 2.0, 43.0
RESET_X, RESET_CUT_D = -70.0, 22.5
ROCKER_X, ROCKER_CUT, ROCKER_WALL = -140.0, (19.4, 13.1), 1.6
# drip tray
DRIP_HALF_W, DRIP_Y1, DRIP_WALL = 19.75, -61.0, 2.4
# electronics
EDGE_POSE = (-236.96, 27.905, -34.0, 90.0)   # Pos(x,y,z)*Rot(0,0,90) applied to models/mad_edge/mad_edge.step (STEP z0 = board underside)
P2_ROOM = (3.0, 15.0)                         # no printed part nearer the drawn P2 card than this, either face / over its top
TB6600_BOX = (26.0, 122.0, 48.0, 118.5, -32.0, 5.5)   # RR, fins down on ribs at y 59.25 / 117; all terminals on the -Y face
DIN_RAIL = (126.0, 172.0, 125.0)             # x0, x1, y centre; TS35 x 7.5 on the RR floor
K1_BOX = (140.0, 154.0, 79.45, 170.55, -32.5, 38.9)   # Finder 38.52 envelope 14 x 91.1 x 71.4 on the rail
F1_BOX = (156.0, 162.2, 90.0, 160.0, -32.5, 30.0)     # 5x20 DIN fuse terminal envelope
DC_INLET_XZ, USB_XZ = (45.0, 0.0), (-140.0, 0.0)     # RR and RL rear walls
LOUVRE = (90.0, 156.0, -30.0, 20.0, 3.0, 6.0)        # RR rear wall: x0, x1, z0, z1, slot width, pitch
# head and fixes
ARM_REAR = 60.0                    # arm now y -80..+60
HEAD_HALF_X, HEAD_Y0, HEAD_Y1, HEAD_H = 30.0, -84.0, 64.0, 22.0   # cap top at column_h + EXT + 22
CELL_PLATE_FRONT, CELL_SCREW2_Y = -70.0, -64.0
GUARD_T, BELT_SLOT = 2.0, (8.0, 3.0)
```

3. SKELETON (bought or cut parts; new vitamins xbeam(), spoke(s), corner_bracket(pose), ballast(), endcap(pose))
- XBEAM: 4040 x 340, axis along X, x -170..170, y -20..20, z -40..0. The column foot stands on its top centre.
- SPOKE_F: 4040 x 150, y -170..-20, x ±20, z -40..0, butted against the XBEAM front face.
- SPOKE_R: 4040 x 150, y 20..170. Both spokes are cut from today's 300 base extrusion, with no waste.
- Four cast 40-series slot-8 corner brackets at the column foot, one M5 per leg into a drop-in T-nut. Each leg's hole is 20 from the inner corner.
  - B_PX / B_NX: vertical leg on the column ±X face (z 0..40), horizontal leg on the XBEAM top (|x| 20..60), centred y 0. Screws at (±20, 0, 20) along X and (±40, 0, 0) along Z.
  - B_NY: column front face to SPOKE_F top (y -20..-60), x 0. Screws at (0, -20, 20) and (0, -40, 0).
  - B_PY: column back face to SPOKE_R top (y 20..60).
  - Screws: M5 x 12 ISO 4762 (check ≥ 3.5 mm engagement against the real leg thickness); add ISO 7093 Ø15 washers if the bracket holes are Ø8.5.
- BALLAST: steel flat 40 x 10 x 300, 0.94 kg, x ±150, y ±20, z -50..-40. Two countersunk Ø5.5 holes at x ±100. M5 x 20 ISO 10642 from below into XBEAM bottom-slot T-nuts. The bar is 4 mm above the bench.
- End caps: four bought 40x40 slot-8 caps, black, 4 thick, on the XBEAM ends (x ±170..±174) and the spoke ends (y ±170..±174). Each reads as a recessed window in the middle of a plinth face.
- Load path: side moments go from the column through B_PX/B_NX into XBEAM bending. Fore-aft moments go from the column through B_NY/B_PY into spoke bending, with each spoke's butt end bearing on the XBEAM face. The trays tie the spoke ends to the beam and carry the feet.

4. TRAY: tray(qx, qy), 4 prints, one function
Envelope:
- x between qx*20.5 and qx*175, y between qy*20.5 and qy*175, so 154.5 x 154.5.
- z -44..42; the front trays reach z 45 at the bevel land.

Walls and floor:
- Walls are WALL_PANEL 3.0:
  - outer side |x| 172..175;
  - outer end |y| 172..175;
  - spoke side |x| 20.5..23.5;
  - X-beam side |y| 20.5..23.5.
- Floor z -44..-40 with C0.6 on its bed edges.
- Floor lip under the adjacent spoke: |x| 8.5..20.5, |y| 24..168, z -44..-40. The spoke rests on it.
- Plan corners: R12 at the outer corner (qx*175, qy*175); R1 at the other three corners, where seams meet.
- C1 on the wall top outer edges, so together with the lid's C1 a 1 mm V-reveal runs at z 42.

Front trays (qy = -1):
- The outer end is a vertical front wall at y -175..-172, z -44..0, followed by the bevel wall.
- The bevel wall is 3 thick normal to its face, outer line (y -175, z 0) to (y -130, z 45).
- Its top is cut flat at z 45: the land, y -130..-125.76.
- The side walls follow the bevel line in front and step down to z 42 behind y -125.76.
- The spoke-side wall (|x| 20.5..23.5) is the drip-channel cheek. It runs y -175..-20.5 and follows the bevel at its front.
- The bevel prints as a 45 deg inward-leaning wall.

Frame screws (heads inside, driven from inside before any electronics, so add them to the test_fit "before" lists):
- Each screw is M5 x 16 ISO 4762 with an ISO 7089 washer into a drop-in T-nut.
- Each sits in a Ø16 x 3 pad inside the wall, so wall plus pad is 6 thick.
- Holes are Ø5.5 with a teardrop roof (+Z).
- X-beam-side wall: two screws at x = qx*60 and qx*140, z -20, into the XBEAM front or rear slot.
- Spoke-side wall: one screw at y = qy*100, z -20, into the spoke side slot.

Feet:
- A Ø20 x 6 boss at (qx*160, qy*160) on the floor, with Ø5.5 through the floor and an M5 hex pocket 8.3 AF x 4.5 deep, open upward.
- Rubber foot Ø25 x 10 (≥ 70 Shore A, recessed screw hole), held by M5 x 20 ISO 10642 from below. Done on the bench, before the skeleton goes in.

Cable notches: 30 wide, z 28..42, open at the top:
- on every X-beam-side wall at x = qx*120;
- on the rear trays' spoke-side walls at y = 40 and 140.

Lid features in the tray:
- Rear trays: two M3 clearance holes (Ø3.4, teardrop) through the rear wall at z 35, x = qx*60 and qx*140, with Ø6.2 x 3.5 counterbores outside.
- Front trays:
  - one M3 hole, as above, through the outer side wall at (qx*175, -60, 35);
  - two 11 x 4 x 4 pockets in the bevel's inner face just under the land, at x = qx*60 and qx*140, for the front-lid tongues;
  - two 11 x 4 windows through the X-beam-side wall at z 37..40, x = qx*40 and qx*160, for the rear-lid tongues;
  - four Ø4.4 x 4 locating-pin holes in the wall tops.

Per quadrant:

FL:
- Rocker E-Switch RA1113112R: 19.4 (along X) x 13.1 (along the slant) cut-out at x -140 on the bevel axis. The bevel is thinned to 1.6 in a 25 x 19 x 1.4 pocket from inside so the snap latches grip.
- RESET Schneider XB5AA61: Schneider's cut-out, Ø22.5 plus a 3.2 wide notch to 24.1 across the flat, cut right through the wall and pointing down the slant, at x -70; any lug fits it. The bay takes a unit from 43 (one row of blocks) to 55 behind the panel.
- IEC labels debossed 0.4 above each: power I/O on the rocker side, a reset glyph at RESET.

FR:
- NavKey: Ø36 cut-out at x 70, C0.5 outside.
  - Four bosses Ø8 x 2 on the inner face, on a 34 x 34 square centred on the axis.
  - Each boss has an M2 side-entry nut slot, 4.3 AF x 1.8, centred 1.2 into the wall, opening outboard.
  - DuPPa I2C NavKey held with M2 x 6 from the PCB side. Dial sits 1 mm proud (6 dial − 3 wall − 2 boss).
- E-stop: the same through-notch cut-out at x 140, under the Ø60 ZBY9101 legend (taken 0.5 to 3.0 thick, bore 22 to 26); panel plus legend inside Schneider's 1-6 mm range. The bay takes a body from 43 to 55 behind the panel.
- NavKey cut-out edge to ring edge is 24.5 mm. E-stop to load line is 140 mm. The mushroom top sits at about (140, -180, 50), proud of the front face for an easy palm strike.

RL (MaD Edge):
- Board placement: Pos(-236.96, 27.905, -34) * Rot(0, 0, 90) applied to models/mad_edge/mad_edge.step. Equivalently, from KiCad coordinates measured from the board's min corner: X = -118.85 + ky, Y = 26 + kx, components up.
  - Board spans X -118.85..-25.5, Y 26..170.14, underside z -34.
  - The field-connector row (KiCad bottom edge: J11-J18, J20, J21) lies along the spoke-side wall, where the frame cables arrive.
  - J19 (NavKey), J9 (force) and J23 face the front wall; J2 and J1 sit at the front-outer corner; GPO/GPI, J10 and J4 face the rear.
- Bosses Ø8 x 6 (tops at z -34) at (-31.86, 32.73), (-111.23, 45.05), (-31.86, 163.80) and (-112.50, 163.80), each with an M3 side-entry nut slot. Board held with M3 x 8 ISO 4762.
- P2-EC32MB envelope (until measured): card 51.8 along Y x 7 thick along X x 36.8 tall, in the J3 socket at (-83.9, 92.1). Bottom at the PCB top +5 (z -27.4), top at about z +9.4, so 32 mm under the lid.
- USB-C, Adafruit 4056:
  - rear-wall opening 12.5 x 7 with R1 at (-140, 175, 0), checked against the STEP nose;
  - two M3 x 8 at x -130 and -150 into nut traps;
  - 30 cm lead along the free strip X -172..-119 to the Prop Plug on J1.
- Frame bond: one extra M5 x 16, with a serrated washer and a ring lug inside, through the X-beam-side wall at (-100, 22, -20) into the XBEAM rear slot. Wire it to the 0 V star point and to one SHIELD hole (H5, H7 or H8; H6 is unconnected).

RR (power):
- TB6600 at TB6600_BOX, fins down.
  - Two ribs, 4 wide x 8 tall, along X at y 60 and 110 (z -40..-32).
  - End blocks at x 23.5..26 (merged into the spoke-side wall) and x 122..125, z -32..-7.
  - Two zip-tie slot pairs (3 x 6) at x 50 and 98, y 46 and 124.5.
  - Eight floor vent slots, 3 x 50 along Y, at x 34..112, y 60..110.
- DIN rail: TS35 x 7.5 x 46 along X, x 126..172, centred y 125, with two M3 x 8 into floor bosses with side nuts. On the rail:
  - K1 Finder 38.52.7.024.0050 at x 140..154;
  - F1, a 5x20 DIN fuse terminal with a T5A fuse, at x 156..162;
  - x 127..139 left free for a charge-pump relay.
- Kycon KPJX-PM-4S on the rear wall at (45, 175, 0):
  - Ø13 hole, a truncated teardrop flattened at +6.9 so the 25.2 x 14.2 flange hides it;
  - two Ø2.4 holes at x 35.5 and 54.5 for M2 x 10 with nuts in traps.
- Louvres: 12 vertical slots, 3 x 50, at 6 mm pitch, x 90..156, z -30..20 in the rear wall.

5. LIDS: lid(qx, qy), 4 prints, one function with front and rear variants
Common:
- 3 mm deck, z 42..45, printed deck-down on a textured sheet.
- Outer top perimeter edge is C3 (the 45 deg first layers); seam edges C1; R12 at the outer plan corner, R1 elsewhere.
- No full skirt. Instead: 2 x 2 locating ribs, 2 thick x 6 deep x 20 long, inset 3.5 from the outer faces, plus Ø4 x 4 pins into the tray wall tops.

Front lid (qy = -1):
- x qx*21..qx*175, y -124.76..-21.
- Plus a channel tab: x qx*0.5..qx*21, y -60..-21. The tabs meet at x 0 over B_NY.
- The front edge is cut at 45 deg, parallel to the bevel's inner face, with a 1 mm gap.
- Two 10 x 3 x 3 tongues on that edge at x = qx*60 and qx*140 slide into the bevel pockets.
- One boss Ø9 x 7 at (qx*168, -60) with an M3 side-nut slot. Held by M3 x 10 ISO 4762 through the outer side wall: the only screw on each side face.

Rear lid (qy = +1):
- x qx*0.5..qx*175, y -20..175 (195 long).
- Column notch: x 0.5..21 for y -20..21 (1 mm reveal).
- Cable notches:
  - 5 x 10 at the column back slot (|x| < 5, y 21..31; the RL and RR notches together make 10 x 10);
  - RL only: 10 x 10 at the -X slot (x -31..-21, y -5..5);
  - RR only: motor slot 8 wide at x 60..68 from y 10 to the front edge (open there so the lid lifts off round the cable), C1.
- Drops printed with the lid:
  - side drop at x qx*172..qx*175, y -20..20, z 0..42, closing the space above the XBEAM end cap;
  - rear drop at y 172..175, x qx*0.5..qx*20.5, z 0..42, above the SPOKE_R end cap.
- Two legs 10 x 12, at x = qx*80 and qx*160, y -6..6, standing on the XBEAM top (z 0..42).
- Two tongues 10 x 3 x 4, pointing -Y, at x = qx*40 and qx*160, z 37..40, with a 45 deg underside in print. They go into the front-tray windows.
- Two bosses at (qx*60, 168) and (qx*140, 168), z 30..42, with M3 side-nut slots facing +Y. Held by M3 x 10 through the rear wall.
- To open: undo two screws on the rear face, lift the rear edge, slide back.

6. DRIP_TRAY: 1 print, accent light grey, printed floor-down
- x ±19.75, from the bevel line back to y -61.
- Floor z 0..2.4, resting on the SPOKE_F top (and over the end cap at the front).
- Walls 2.4. The front face is the 45 deg bevel: outer line (y -175, z 0) to (y -130, z 45), so it continues the trays' bevels across the channel.
- Rim at z 45, flush with the lids. Open top over y -130..-61, so the sample's drip footprint (y -110..-90, |x| ≤ 10) has ≥ 20 mm margin.
- Capacity about 120 ml. A 45 deg finger pull, 20 wide x 6 deep, at the front base. It slides out forward.
- 0.75 mm side clearance to the cheeks; 1 mm reveal to the lids; its rear wall is 1 mm clear of B_NY (whose leg ends at y -60).

7. ESTOP_RING: 1 print, yellow (the only yellow part)
- Ø55 x 2, centre Ø22.6 with the same 3.2 key notch as the panel. Clamped under the E-stop head.
- Print flat from estop_ring_local(); its in-machine pose is tilted 45 deg, so PRINT_UP cannot express it.

8. HEAD AND MEASUREMENT-LOOP FIXES
a) Arm (vitamin): y -80..+60 (length 140). Add ARM_REAR and change V.arm() accordingly.
b) arm_bracket: a fifth cast corner bracket.
   - Vertical leg on the column back face, z c-40..c, M5 into the back slot at z c-20.
   - Horizontal leg under the arm, y 20..60, M5 into the arm bottom slot at y 40.
   - M5 x 12, two T-nuts.
   - This gives a metal tension tie 60 mm behind the pivot (estimated < 3 µm at 10 N).
c) top_plate_px: delete. top_plate_nx: unchanged.
d) cell_plate:
   - extend the front edge from y -60.5 to -70;
   - add a second M5 x 16 ISO 10642, countersunk flush in the 6 mm plate, into an arm bottom-slot T-nut at y -64, in front of the cell (the head stays clear of the cell through the existing 3 mm CELL_GAP);
   - keep the clamping pad only within 25 mm of the cell's fixed end;
   - Ø10 steel washers under both screws.
   The estimated plate rotation falls from about 70 µm to 2-5 µm at the load line.
e) head_cap: replaces board_plate. 1 print, charcoal, printed ceiling-down.
   - Outer x ±30, y -84..64; ceiling z c+59..c+62.
   - End walls (3 thick, at y -84..-81 and 61..64) drop to z c and cover both arm ends, so the arm needs no end caps.
   - Side skirts at |x| 27..30, z c+34..c+62. They clear top_plate_nx, whose outer face is at x -26.
   - Two tubes Ø10 from the ceiling to the arm top at (0, -10) and (0, 40), with Ø5.5 bores. M5 x 25 ISO 4762, counterbored 0.5 in the cap top, into the existing arm top-slot T-nuts. The top is at about 1.75 m on a 0.9 m bench, so out of sight.
   - DS2 Addon hangs components-down on two Ø7 bosses (M3 side-nut slots) from the ceiling. Board along Y from y -78 to -31.01, across X ±12.7. Holes at (8.255, -74.317) and (8.255, -34.717). Board plane z c+51.4..c+53.
   - Cable notches 12 x 8 at the bottom of each end wall: cell wires at the front, force cable at the rear.
   - Vertical edges R4; top perimeter C3; C1 elsewhere.
   - MaD wordmark, 12 mm cap height, debossed 0.4 on the front face (y -84) at z c+31.
f) motor_bracket (printed Z-up):
   - close the drive-pulley pocket (x 28..42, y -28..0) with a 2 mm floor at z 75..77 and a 2 mm roof at z 133..135;
   - two 8 x 3 belt slots in the roof, centred x 35, y -20.4 and -7.6;
   - check the floor clears the pulley flange at full tension travel (flange bottom about 92).
g) idler_bracket (printed -Z-up): the same guard round the idler pocket. Closed above, with the two 8 x 3 belt slots on the lower face.
h) Grip knobs: accent colour only; no geometry change.

9. DELETED AND CHANGED CODE
- Delete parts: foot, base_plate (both sides), driver_cradle, top_plate(+1), board_plate.
- Delete vitamins: V.base(); the BASE_LEN and DRIVER_Z/DRIVER_GAP parameters.
- Move V.driver() to TB6600_BOX, fins down.
- frame_and_top() gains: xbeam, spoke_f, spoke_r, the four foot brackets, arm_bracket, ballast, end caps, the four trays, four lids, drip_tray, estop_ring, head_cap and every electrical vitamin in section 10.
- PRINT_UP: tray_* Z, lid_* NZ, drip_tray Z, head_cap NZ. estop_ring is printed from its local frame.
- QTY: unchanged except that foot is removed.
- Render and viewer palette: printed parts COL_PRIMARY, knobs and drip tray COL_ACCENT, estop_ring COL_YELLOW. E-stop head red (bought). Extrusion silver; end caps and rubber black.

10. BOUGHT PARTS, POSES AND MODELS
Download into models/<name>/; vitamins fall back to envelopes.

Real models:
- MaD Edge: models/mad_edge/mad_edge.step (in the repo; it includes the card-edge socket but not the P2 module). Pose as in RL.
- TB6600: models/tb6600/tb6600.step, at TB6600_BOX.
- NEMA17 and the other existing parts: unchanged.
- DuPPa I2C NavKey: https://raw.githubusercontent.com/DuPPadotnet/I2CNavKey/master/Hardware/STEP/I2CNavKey.step. Panel side up, on the FR bevel axis at x 70; PCB 5 mm behind the outer bevel surface.
- Schneider XB5AS8444 E-stop (Ø40, 2 NC): https://download.se.com/files?p_Doc_Ref=XB5AS8444_3D-CAD (zip). FR bevel at x 140.
- Schneider XB5AA61 blue flush momentary (1 NO): https://download.se.com/files?p_Doc_Ref=XB5AA61_3D-CAD (same URL pattern; not yet checked). FL bevel at x -70.
- Adafruit 4056 panel USB-C to micro-B: https://raw.githubusercontent.com/adafruit/Adafruit_CAD_Parts/main/4056%20USBC-to-microB-cable/4056-USB-C-to-micro-B.step
- Mean Well GST120A24-R7B (outside the machine, renders only): https://www.meanwell.com/upload/pdf/GST120A/GST120A-3D.zip

Envelopes:
- E-Switch RA1113112R rocker: bezel 21 x 14.3 x 2.5, body 19 x 13 x 22 (https://www.e-switch.com/wp-content/uploads/2022/06/RA1.pdf).
- Finder 38.52.7.024.0050: 14 x 91.1 x 71.4 on a 7.5 rail (https://cdn.findernet.com/app/uploads/S38EN.pdf).
- 5x20 DIN fuse terminal (for example Phoenix UT 4-HESI): 6.2 x 70 x 62.
- Kycon KPJX-PM-4S: flange 25.2 x 14.2 x 2, body Ø12.6 x 9.9 (https://www.kycon.com/Pub_Eng_Draw/KPJX-PM-4S.pdf).
- Prop Plug: 33 x 12.1 x 5 on J1.
- P2-EC32MB: see RL.
- Cast corner bracket: L 40 x 40 legs, 36 wide, 4 thick, 45 deg gusset. Use the vendor STEP once bought.
- Rubber foot: Ø25 x 10.
- End cap: 40 x 40 x 4.
- Ballast: box.
- Slot cover strip: 8 wide, flush.

11. ELECTRICAL CHAIN (for the harness drawing; the CAD shows only the parts and connectors)
- Supply: brick +24 V into the inlet, then F1 (T5A), giving node P.
- Motor branch: P to K1 pole-1 COM (11), NO (14), to TB6600 V+.
- Logic branch: P to rocker S1, giving SW. SW goes to Edge J2 pin 1; 0 V goes to J2 pin 2.
- Coil chain: SW, E-stop NC1, upper ESD (KW12 NC), lower ESD (NC), then [RESET NO in parallel with K1 pole-2 21-24], then K1 A1. A2 goes to 0 V.
- Sense:
  - J17 (ESD_POWER) from TB6600 V+ through 1 kΩ 0.5 W;
  - J13 (ESD_A) from SW through E-stop NC2 and 1 kΩ 0.5 W;
  - J14 and J15 are the soft limits;
  - DOOR gets a shorting plug (on v0.1 it is at pad J14, because the silkscreen is swapped);
  - J11/J12 per open question 4.
- 0 V and earth: star point in RR, made of brick -V (earthed), Edge GND, TB6600 GND and the frame bond in RL.
- Cable routes:
  - Encoder (J20), force (J9) and the upper switches run in the column back slot, enter the 10 x 10 notch, cross the trough over SPOKE_R and go into RL through the spoke-side notches.
  - The lower switches run in the -X slot, enter the RL notch, cross the XBEAM top and go into RL through the front-wall notch.
  - Motor: down through the RR lid slot, along the XBEAM top, into RR through the notch at x 120.
  - FR and FL control leads: through their X-beam-side notches, across the XBEAM top, into RR and RL.
  - J21 (step/dir/enable): from RL across the trough to RR.
  - NavKey: JST-PH5 to Micro-Fit lead, 0.5 m.
  - Shielded encoder and force cables, with each shield on pin 3 at the board end only.
  - Slot-8 cover strips: back slot from z 42 to c-42; -X slot from z 42 to below endstop_lower, and between the endstop brackets.

12. FASTENERS (all heads ISO 4762 unless noted)
M5:
- M5 x 16 with washer: 12 (trays) + 1 (bond).
- M5 x 12: 8 (foot brackets) + 2 (arm bracket).
- M5 x 25: 2 (head cap, reusing board_plate's T-nuts).
- M5 x 20 ISO 10642: 2 (ballast) + 4 (feet), with 4 M5 nuts for the feet.
- M5 x 16 ISO 10642: 1 (cell_plate).
- About 26 new drop-in T-nuts, replacing about 25 removed (base_plate 14, foot 4, cradle 4, top_plate_px 3).
M3:
- M3 x 10: 6 (lids).
- M3 x 8: 4 (Edge) + 2 (USB) + 2 (rail) + 2 (DS2 Addon).
- M3 nuts in side slots.
M2:
- M2 x 6: 4 (NavKey). M2 x 10: 2 (inlet). M2 nuts.
Visible heads on the plinth:
- 4 on the rear face (rear lids);
- 1 on each side face (front lids);
- none on the top, front or bevel faces.
Keys: 1.5, 2.5, 3, 4 (unchanged).

13. PRINT TABLE (PETG, 4 walls, 40 %, no supports; every new part fits 220 x 220 x 200)
| Part | Qty | Orientation | Size |
|---|---|---|---|
| tray_fl / fr | 2 | floor-down | 154.5 x 154.5 x 89 |
| tray_rl / rr | 2 | floor-down | 154.5 x 154.5 x 86 |
| lid_fl / fr | 2 | deck-down | 174.5 x 104 x 11 |
| lid_rl / rr | 2 | deck-down | 174.5 x 195 x 45 (drops and legs rise) |
| drip_tray | 1 | floor-down | 39.5 x 114 x 45 |
| estop_ring | 1 | flat | Ø55 x 2 |
| head_cap | 1 | ceiling-down | 60 x 148 x 62 |

- About 1.7 kg of PETG and about 50 h of printing.
- Horizontal holes over 6 mm: teardrop roofs toward print-up, hidden under bezels or flanges.
- Bevel cut-outs: axes at 45 deg, so their roofs are at 45 deg.
- Nut slots use the existing _side_slot_x / _nut pattern.

14. ASSEMBLY ORDER (test_fit reach order)
1. On the bench: rubber feet onto the four trays; ballast onto the XBEAM bottom; the guard edits on the motor and idler brackets.
2. Skeleton:
   - stand the column on the XBEAM;
   - fit B_PX and B_NX;
   - butt the spokes against the beam and fit B_NY and B_PY;
   - square the column, then tighten.
3. Stand the four trays on their feet in a square. Lower the skeleton so the spokes land on the floor lips. Drive the 12 frame screws from inside each tray, then the frame bond.
4. Then, unchanged: rail, carriage, motor, idler, encoder, belt, endstops.
5. Head:
   - extend the arm and fit arm_bracket;
   - fit cell_plate with both screws;
   - fit the cell and the upper grip;
   - fit the DS2 Addon into the head cap on the bench, then bolt the cap down.
6. Electronics:
   - Edge board into RL;
   - TB6600, rail, K1 and F1 into RR;
   - inlet and USB onto the rear walls.
7. Controls into the FR and FL bevels (ring nuts finger-tight, or with a printed ring-nut key).
8. Harness, then the slot cover strips.
9. Drip tray, then lids: front lids first (tongues in, then one side screw); then rear lids (tongues into the windows, lower, two rear screws).

15. TESTS TO ADD OR CHANGE IN test_fit.py
- Fit and geometry:
  - new parts are clash-free with the skeleton, column, brackets, motor_bracket, endstop_lower and the carriage at both hard stops;
  - every new part passes the existing printability checks and fits BED_NEW;
  - every new screw is reachable with the before-lists above;
  - every rprism radius in new parts is in {0, 1, 4, 12}.
- Controls:
  - the E-stop ring edge is ≥ 20 from the NavKey cut-out edge, and the E-stop axis is ≥ 100 from the load line;
  - no fastener head lies on a plinth top, front or bevel face.
- Clearances:
  - P2 envelope top + 15 ≤ 42;
  - K1 top ≤ 39;
  - motor bracket underside − deck ≥ 25;
  - lower jaw lowest − 45 ≥ 150;
  - drip opening covers (|x| ≤ 10, y -110..-90).
- Tipping: COM from part volumes and densities (PETG 1.27, Al 2.7, steel 7.85) plus a mass table for bought parts. Push at the upper-knob height ≥ 15 N in all four directions with ballast, using foot centres (±160, ±160).

16. SIMPLIFICATIONS
- No pod, collar, carrier PCB, drawers, service loops, tower or door.
- One tray function and one lid function for all four bays.
- Controls live on the trays, so the lids are passive covers.
- The fuse is inside on the DIN rail, so there is no panel fuse holder.
- The status light is the NavKey's RGB, so there is no extra part.
- The SD card is reached by lifting the RL lid.
- The old base extrusion is reused as both spokes.
- top_plate_px and board_plate are gone; the head cap absorbs board_plate and the arm end caps.
- No inserts, tapping, new screw sizes or new keys.
- Only three cable entries into the plinth.
- Net: prints 22 to 26, part designs 19 to 18.

17. MEASURE BEFORE PRINTING
- P2-EC32MB standing height and microSD edge on the real board.
- Cast bracket leg length (DECK_Z must be ≥ BRACKET_LEG + 5).
- Finder 38.52 height on the rail.
- TB6600 terminal sides.
- KW12 contact count.
- Kycon body depth.

18. ESTIMATES
Lumped-mass hand model, not CAD.
- Mass 8.5 kg with ballast (7.5 kg without). COM about (8, -5), 226 mm above the bench.
- Tip force at the upper knob, with ballast: +X 15.5 N, -X 17.2 N, back 16.8 N, front 15.8 N.
- Without ballast: 13.7 / 15.3 / 15.0 / 14.0 N.
- Static tip angle 31-34 deg.
- Side mode about 22-26 Hz (same skeleton as B).
- Machine height about 916 mm. H/W about 2.6.
```

## BOM changes

```text
**Removed prints (7):** foot x2, base_plate_px, base_plate_nx, driver_cradle, top_plate_px, board_plate.

**Added prints (11):**
- tray x4: tray_fl, tray_fr, tray_rl, tray_rr (one function)
- lid x4: lid_fl, lid_fr, lid_rl, lid_rr (one function)
- drip_tray (accent light grey)
- estop_ring (yellow)
- head_cap

Net prints go from 22 to 26, and part designs from 19 to 18.

**Changed prints**
- cell_plate: front edge to y -70, plus a second countersunk M5 at y -64.
- motor_bracket: pulley guard.
- idler_bracket: pulley guard.
- grip_knob: accent colour only.

**Extrusion**
- The 300 mm base is recut into 2 x 150 mm spokes.
- New 4040 x 340 mm X beam.
- Arm cut from 100 to 140 mm (y -80..+60).

**Added bought mechanical parts**
- 5 x die-cast 40-series slot-8 corner bracket, one hole per leg (4 at the column foot, 1 under the arm).
- 1 x steel flat 40 x 10 x 300 mm ballast bar, 0.94 kg, with two drilled countersunk Ø5.5 holes.
- 4 x rubber foot Ø25 x 10 mm, ≥ 70 Shore A, recessed screw hole.
- 4 x black 40x40 slot-8 end cap.
- About 1.6 m of slot-8 cover strip.
- About 26 drop-in M5 T-nuts, replacing about 25 removed.

**Fasteners**
- M5 x 16 ISO 4762 x13, with ISO 7089 washers
- M5 x 12 ISO 4762 x10
- M5 x 25 ISO 4762 x2
- M5 x 20 ISO 10642 x6
- M5 x 16 ISO 10642 x1
- M5 nut x4
- Optional: ISO 7093 M5 washers x10 if the bracket holes are Ø8.5
- M3 x 10 x6, M3 x 8 x10, M3 nuts x16
- M2 x 6 x4, M2 x 10 x2, M2 nuts x6

**Removed fasteners:** 25 M5 and their T-nuts (base plates 14, feet 4, cradle 4, top_plate_px 3).

**Added electrical parts**
- Schneider XB5AS8444 E-stop (Ø40, 2 NC)
- Schneider XB5AA61 blue flush RESET (1 NO)
- DuPPa I2C NavKey, plus a JST-PH5 to Micro-Fit 5 lead, 0.5 m
- E-Switch RA1113112R rocker
- Finder 38.52.7.024.0050 relay (2 CO, 24 VDC coil, DC1 8 A at 24 V)
- TS35 x 7.5 DIN rail, 46 mm
- 5x20 DIN fuse terminal with a T5A fuse
- Kycon KPJX-PM-4S 4-pin DIN power inlet
- Mean Well GST120A24-R7B 24 V 5 A external brick, with an IEC C13 mains lead
- Adafruit 4056 panel USB-C to micro-B lead
- Parallax Prop Plug (if not already owned)
- Wago 221 lever connectors x6
- 1 kΩ 0.5 W resistors x2
- Shorting plug for the DOOR input
- Shielded 4- and 6-core cable for the encoder and force runs
- Factory-crimped Micro-Fit 3.0 harness set
- Ring lug and serrated washer for the frame bond
- Zip ties x2 for the TB6600

**Unchanged and reused:** TB6600 (moved into the RR bay), MaD Edge board, DS2 Addon (moved under the head cap), KW12 switches, NEMA17, encoder, rail, belt, load cell.

**Models to download into models/**
- navkey: DuPPa STEP
- estop: XB5AS8444 zip
- reset: XB5AA61 zip
- usb_panel: Adafruit 4056 STEP
- psu: GST120A 3D zip, for renders only

Rocker, relay, fuse terminal, inlet, brackets, feet and end caps stay as datasheet envelopes until vendor STEPs are fetched.
```

## Open questions at the time

1. **Ballast bar.** Fit the 0.94 kg steel flat (40 x 10 x 300, two drilled countersunk holes) under the X beam? It raises tip force from 13.7–15.3 N to 15.5–17.2 N, and the machine weighs 8.5 kg instead of 7.5 kg. *Default: yes.*
2. **Power entry.** Use the external Mean Well GST120A24-R7B with a locking 4-pin Kycon DIN inlet, so only 24 V is inside the box? The alternative is the P1M barrel-plug version, which is cheaper but can pull out mid-test. An internal mains PSU is ruled out for a PETG box. *Default: R7B with the DIN inlet.*
3. **Motor-power latch.** Use a 2-pole Finder 38.52 that holds itself on, plus a blue RESET, so releasing the E-stop never restarts the motor? The alternative is a simpler relay with no latch, where power returns as soon as the E-stop is released; I don't recommend it. *Default: latching with RESET.*
4. **ESD limit switches.** The KW12 switches have only one contact each, so each can feed the relay coil chain or a board input, not both. *Default: wire the upper and lower ESD switches into the coil chain only. Firmware sees the whole chain through J17 (ESD_POWER), and J11/J12 are tied to their "healthy" level (check the polarity first).* The alternative is two-circuit switches, so the firmware can tell which end tripped.
5. **Door or guard.** *Default: no door in v1, with a shorting plug on DOOR (pad J14 on v0.1, because the silkscreen is swapped).* A clear PC shield hinged on the -X slot with a reed switch can come later, once the firmware actually acts on DOOR.
6. **Power rocker position.** *Default: front-left bevel, next to RESET.* Every latched fault currently needs a reboot. The alternative is the rear face, which gives a cleaner front.
7. **Plinth size.** *Default: 350 x 350 x 99 mm.* Going to 320 x 320 saves about 0.3 kg of PETG and some print time, but tip force falls to about 12–13 N without ballast, and the Edge board no longer fits a quadrant (it needs a 148.5 mm interior).
8. **Load cell range.** *Default: keep the 10 kg cell in this CAD stage, and buy a 2 kg (about 20 N) cell in the same 80 x 12.7 x 12.7 TAL220 body so no geometry changes.* It gives about 5x the signal and about ±10 mN non-linearity. Confirm the body size before buying.
9. **MGN12H preload class.** *Default: buy a Z0 or Z1 block from a known source, not ZF.* A ZF block can add up to 46 µm of play that flips at about 1.2 N, which puts a step into the start of every test.
10. **Colours.** *Default: charcoal PETG (about RAL 7021) for the body; light grey (about RAL 7035) only on the grip knobs and drip tray; yellow only on the E-stop ring.* A blue knob is the one allowed brand-colour alternative.
11. **Head-cap fixing.** *Default: two counterbored M5 screws down through the cap top.* At about 1.75 m on a 0.9 m bench they can't be seen. The alternative is side screws, which would need M3 T-nuts, a new part type.
12. **Belt guarding.** *Default: guard only the motor and idler pulley nips in this stage.* A full-length belt cover on the +X side of the column would add three 200 mm prints; defer it to the next simplification and looks pass.
13. **Corner brackets.** *Default: 40 x 40 die-cast slot-8 brackets with one hole per leg, fixed with M5 screws (add ISO 7093 Ø15 washers if the holes are Ø8.5), legs ≤ 40 mm.* If the bought legs are longer, the deck height goes up by the same amount (DECK_Z = BRACKET_LEG + 5).
