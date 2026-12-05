# Where to buy the parts

Written by `viewer_export.py --readme` from `sourcing.py`, one record per bought part, with the quantity the model uses (requirement 71). Every part is defined by a published standard, a maker's part number or a McMaster-Carr catalogue number with its drawing, and is bought from one seller: McMaster-Carr or Digi-Key. The named exceptions are bought elsewhere, say why, and name a second seller. **Order** is the seller's units for the model's count. **Last read** is the date a seller's page was read; re-read every source before ordering (README, 'Check sources'). Some parts also have a budget option, optional and per part: 'Budget build', at the end, lists them with what each gives up, the order list per shop and both totals. The workshop group is the filament, tools and supplies a builder may already own. It is optional: buy only what you do not already have. It is priced on its own, in neither total and in no order list.

## Frame

### 40 x 40 slot-8 light profile, one centred slot per face, 80/20 40-4040-LITE

- **Defined by:** 80/20 40-4040-LITE (40 series light, 8 mm slot; 1.78 kg/m) (80/20 40-4040-LITE)
- **Drawing:** https://8020.net/40-4040-lite.html (read 2026-11-29)
- **Quantity:** 5; 2 x 1 m bars: cut 800 from one; 340 + 150 + 150 + 140 from the other (four kerfs, under 1000)
- **Also accepted:** the measured light 4040 (docs/extrusion.md): the section the printed parts are drawn to (1.38 kg/m); it passes every check
- **Note:** The printed parts are drawn for the section measured (docs/extrusion.md); 80/20's light 40 passes its bands. Saw the bars square and deburr the ends.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/detail/80-20-llc/40-4040-LITE-1M/28310830) | 4876-40-4040-LITE-1M-ND | 1 m bar |  | 2026-11-29 | $43.50 each | not stocked; maker lead time 4 weeks |  |

Check:
- slot mouth between the hook tips (8 to 8.3; modelled as SLOT_OPEN): on arrival. Calipers on the cut end, all four faces. Outside it: Narrower: the M3 rail nuts (8.0 neck) do not drop in, file their necks; wider than 8.3: the printed keys (7.6) sit loose, shim them with tape.
- face to the underside of the hooks (80/20 draws 4.06; the measured section is 4.6) (3.9 to 4.8; modelled as SLOT_LIP): on arrival. Depth gauge on the cut end. Outside it: Deeper than 4.8: the shortest screws into a slot lose thread; use the next stock length on each screw that runs into this profile; shallower than 3.9: the printed keys reach the T-nuts, pare each key's tip by the difference.
- cavity behind the hooks, and a test T-nut of each kind turns in it (at least 19.5; modelled as SLOT_CAVITY_W): on arrival. Calipers on the cut end; turn one of each T-nut. Outside it: Narrower: use roll-in nuts in place of the hammer nuts that will not turn.
- an M5 goes this far into the slot (no screw's tip goes deeper) (at least 10.5; modelled as SLOT_DEPTH): on arrival. Run a screw in with a T-nut and measure. Outside it: Shallower: put an M5 washer under each head that bottoms.
- corner chamber outer wall (1.5 to 1.8; modelled as EXT_WALL): on arrival. Calipers on the cut end. Outside it: Thicker: the closures' crush ribs do not enter, pare them; thinner: the closures sit loose, a drop of glue on each peg.
- corner chamber across (at least 6.2; modelled as CORNER_CAVITY): on arrival. Calipers on the cut end. Outside it: Smaller: pare the closures' pegs on their two inward faces until they enter.
- mass per metre (the tipping force is modelled at the light end: a heavier bar tips later) (at least 1.35; modelled as EXT_KG_PER_M): on arrival. Weigh a measured piece. Outside it: Lighter: the tipping margin is smaller than the README's; weigh the built machine and rework the Tipping section's figure.

### T-nut, slot 8, 40 series, M5, hammer-head, 3 mm boss

- **Defined by:** 80/20 13116 (16.0 x 7.9 head, 4.7 under the lip, 3.0 boss, 7.7 overall) (80/20 13116)
- **Drawing:** https://8020.net/13116.html (read 2026-11-21)
- **Quantity:** 34; 40
- **Note:** Fit one in the slot before buying the rest.
- **Budget option** (optional, see 'Budget build'): McMaster-Carr 6000N212 drop-in hammer nut, M5, for 40 mm rail (its drawing: 16 x 7.7 head, 4.5 under it, a 3 mm boss, 7.5 overall; serrated)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/detail/80-20-llc/13116/27389642) | 4876-13116-ND | each |  | 2026-11-29 | $1.28 each | not stocked; maker lead time 4 weeks |  |
| budget | [McMaster-Carr](https://www.mcmaster.com/6000N212) | 6000N212 | pack of 4 |  | 2026-12-01 | $3.43 per pack of 4 | delivers tomorrow | drop-in hammer nut for 1.5 in and 40 mm rail, M5, 0.295 in thick, serrated, zinc-plated steel |

Check:
- boss height 3 mm (not the 30-series 13115, 1.5 mm) (one of 3): before ordering. Read the listing's drawing. Outside it: Buy the part by another listing.
- across the slot, turned (at most 16; modelled as TNUT[1]): on arrival. Fit one in the slot: the head must turn without touching the webs. Outside it: File the head's two long corners until it turns.

Not this: 80/20 13115 (30 series, 1.5 mm boss).

### T-nut, slot 8, M5, short roll-in with spring leaf

- **Defined by:** 80/20 13091 (16.0 x 11.8, body 4.8, 9.3 with the leaf) (80/20 13091)
- **Drawing:** https://8020.net/13091.html (read 2026-11-21)
- **Quantity:** 17; 19
- **Note:** 13 placed blind, 4 under the limit-switch brackets.
- **Budget option** (optional, see 'Budget build'): McMaster-Carr 6000N212 drop-in hammer nut (the hammer nut's budget part) at the thirteen roll-in sites a hammer nut drops into and turns in (tools/accesscheck.py, check (e)): the trays' twelve frame screws and the frame bond. The four switch brackets (lower ESD, lower soft, upper soft, upper ESD) keep the 80/20 13091: turned, a hammer nut there lies across a switch lead in the slot at a height the bracket can be set to

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/detail/80-20-llc/13091/27388968) | 4876-13091-ND | each |  | 2026-12-01 | $2.79 each | not stocked; maker lead time 4 weeks |  |
| budget | [McMaster-Carr](https://www.mcmaster.com/6000N212) | 6000N212 | pack of 4 |  | 2026-12-01 | $3.43 per pack of 4 | delivers tomorrow | drop-in hammer nut for 1.5 in and 40 mm rail, M5, 0.295 in thick, serrated, zinc-plated steel |

Check:
- length along the slot (at most 16; modelled as ROLL_IN_TNUT[0]): on arrival. Calipers. Outside it: Use the 80/20 13091.
- width across the slot (at most 12; modelled as ROLL_IN_TNUT[1]): on arrival. Calipers. Outside it: Use the 80/20 13091.
- thickness under the lip (at most 4.8; modelled as ROLL_IN_TNUT[2]): on arrival. Calipers. Outside it: Use the 80/20 13091.

Not this: tall spring-ball T-nut.

### Drop-in T-nut, slot 8, 15 and 40 series, M3, die-cast zinc

- **Defined by:** 80/20 13179 (20.0 long, 8.0 neck, 5.7 under the shoulder, 8.7 overall; lies along the slot, its neck in the mouth) (80/20 13179)
- **Drawing:** https://8020.net/13179.html (read 2026-11-21)
- **Quantity:** 24; 30

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/detail/80-20-llc/13179/27386817) | 4876-13179-ND | each |  | 2026-11-29 | $1.82 each | not stocked; maker lead time 4 weeks |  |

Check:
- the neck drops into each face's mouth (it is 8.0 against mouths of 8.0 to 8.3) (at most 8; modelled as TNUT_M3_NECK[0]): on arrival. Drop one into each face of the column. Outside it: File the neck's sides until it drops in.

Not this: 20-series M3 T-nut (10 x 6); spring-ball T-nut (McMaster-Carr's M3 one, 5278N42, is sized for 20 mm rail).

### Inside corner bracket, 40 series, 2 hole, black

- **Defined by:** 80/20 40-4302-BLACK (40 x 40 legs, 36 wide, 6.0 thick, 8.3 holes at 20 from the heel) (80/20 40-4302-BLACK)
- **Quantity:** 5
- **Also accepted:** McMaster-Carr 5537T233: black powder coat, 40 legs, 36 wide, hole 20 from the heel; its M8 hole is larger (about 8.5-9), which the flanged M5 head still spans; leg about 6.1
- **Note:** Four at the column's foot, one under the arm. Cut one leg of the foot's rear one to 26 mm from the heel (hacksaw, then file the cut square and break its edges): the force and encoder cables pass over it.
- **Budget option** (optional, see 'Budget build'): 80/20 40-4302, the standard finish: the same drawing as 40-4302-BLACK

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=40-4302-BLACK) | 4876-40-4302-BLACK-ND | each |  | 2026-11-29 | $8.69 each | not stocked; maker lead time 4 weeks |  |
| budget | [Digi-Key](https://www.digikey.com/en/products/detail/80-20-llc/40-4302/27383220) | 4876-40-4302-ND | each |  | 2026-11-30 | $5.73 each | not stocked; maker lead time 4 weeks |  |

Check:
- leg thickness (a 4-5 mm cast bracket needs a washer and another screw length) (6; modelled as BRACKET_T): on arrival. Calipers. Outside it: A thinner leg: an M5 washer under each head, and check the screw still takes 5 mm of thread in its T-nut.

### 1018 cold-finished steel flat 5/8 x 1-1/2 in, 2 ft

- **Defined by:** ASTM A108 1018 CF flat 15.875 x 38.1 mm
- **Quantity:** 1; 1 bar of 2 ft, cut 330 + 100
- **Note:** Drill 5.5 and countersink 10.6 for M5; degrease, matte black paint.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/8910K728) | 8910K728 | 2 ft bar |  | 2026-11-30 | $38.32 each | not confirmed | choose the 2 ft length (1 ft is too short): it is 8910K728-9143K492 once chosen |

Check:
- width (at most 40; modelled as BALLAST[1]): before ordering. The listing's size. Outside it: Buy the part by another listing.
- thickness (at most 16; modelled as BALLAST[2]): before ordering. The listing's size. Outside it: Buy the part by another listing.

### Bumper pad, 3M Bumpon SJ5744 black, 19.05 x 4.1 mm (on the printed feet)

- **Defined by:** 3M Bumpon SJ5744 Black (polyurethane, 72 Shore M) (3M SJ5744)
- **Quantity:** 4; one sheet of 40
- **Also accepted:** Essentra RBS-44BK: same shape, softer

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/detail/3m/SJ-5744-BLACK/3866092) | SJ5744-0-ND | sheet of 40 |  | 2026-11-29 | $14.03 a sheet of 40 | 174,200 |  |

Check:
- pad height (3.6 to 4.6; modelled as FOOT_PAD[1]): on arrival. Calipers. Outside it: A lower pad leaves the trays nearer the bench, a higher one further: either works on a flat bench; use four of one height.
- contact face flat across 19 mm or more (at least 19; modelled as FOOT_PAD[0]): before ordering. 3M's Bumpon molded-shapes drawing. Outside it: Buy the part by another listing.
- sway under 5 N at the upper knob (at most 0.25): after assembly. Dial indicator. Outside it: More sway: press the pads home, tighten the four foot brackets, and check the bench.

### T-slot cover strip, black, push-in, for the 40 mm 8 mm slot

- **Defined by:** McMaster-Carr 5537T25 dust cover for 30/40 mm single rail, 8 mm slot, black, 6 ft (its drawing: cap 8.8 wide, 3.8 overall)
- **Drawing:** https://www.mcmaster.com/5537T25 (read 2026-11-29)
- **Quantity:** 6; 2 x 6 ft, cut into the model's pieces
- **Note:** Rigid, and stands about 0.5 proud of the face.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/5537T25) | 5537T25 | 6 ft strip |  | 2026-11-29 | $3.80 each | not confirmed | the colour listing 5537T319 reads 'same as 5537T25' with black chosen |

Check:
- how deep the strip reaches into the slot mouth: 5537T25's drawing scales to about 3.3 (at most 2.9; modelled as SLOT_COVER_IN_MAX): on arrival. Calipers on a fitted piece. Outside it: Deeper: trim both legs of every piece back to 2.9 with a knife along a straightedge.
- how deep the back piece and the lower -X piece reach into the slot mouth (cables turn out of the mouth just under each: the encoder's cord, 7 mm at the most, under the back piece; the switch leads under the -X piece): 5537T25's drawing scales to about 3.3 (at most 1.8; modelled as SLOT_COVER_IN_CABLE): on arrival. Calipers on a fitted piece. Outside it: Deeper: trim both legs of those two pieces back to 1.8 along their whole length with a knife along a straightedge, then press each in and see that it still holds.

## Motion

### MGN12 rail with one MGN12H long block, preload Z1, rail 635 cut to 600

- **Defined by:** HIWIN MGN12H block (27 x 13 x 45.4, 4 x M3 on 20 x 20) + MGNR12 rail (M3 on a 25 pitch, counterbore 6 x 4.5) (HIWIN MGN-12-H-Z1-HM + MGN-R12-R635-HM)
- **Quantity:** 1; 1 block, 1 rail of 635 mm
- **Note:** Set the rail's top end 725 mm above the column's foot, whichever length it is.
- **Budget option** (optional, see 'Budget build'): MGN12 rail and one MGN12H long block built to HIWIN's MGN12 catalogue dimensions (rail 12 x 8, M3 on a 25 pitch, counterbore 6 x 4.5; block 27 wide, 13 high, 4 x M3 on 20 x 20, 45 long as Zyltech states it, within the record's 44.0 to 52.0); no maker's drawing

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/detail/midwest-machine-tool-supply/MGN-12-H-Z1-HM/16622980) | 4433-MGN-12-H-Z1-HM-ND + 4433-MGN-R12-R635-HM-ND | block and 635 mm rail |  | 2026-11-29 | $59.00 block + $265 rail | block 96; about 20 days | Digi-Key Marketplace, ships from Midwest Machine Tool Supply; read once; a re-read was refused (403). Rail: https://www.digikey.com/en/products/detail/midwest-machine-tool-supply/MGN-R12-R635-HM/16623239 |
| budget | [Zyltech](https://www.zyltech.com/zyltech-mgn12-h-type-linear-rail-with-single-or-double-carriage-block/) | HW-MGN12 | 1000 mm rail and one MGN12H block |  | 2026-11-30 | $62.45 for 1000 mm and one block | 7 | 'grade C', H and N +/- 40 microns, hole spacing 25, block '27x45mm', M3 on 20 x 20 |

Check:
- hole pitch (HIWIN's MGNR12: 25) (one of 25): on arrival. Tape along ten holes. Outside it: Another pitch does not meet the rail jig's holes: return it.
- rail length as cut, its end holes the same distance from each end (one of 595, 600): on arrival, after the cut. Measure the 635 rail's end holes first (HIWIN's MG catalogue, table 2-4-15: MGNR12 pitch 25, standard end 10; 635 is not a standard length); keep 24 holes and mark each cut 12.5 past the last hole kept at that end (17.5 ends: 5 off one end, 30 off the other; 5 ends: 17.5 off each); cut with an abrasive disc, the block off and the rail cooled, and stone the cut ends. Outside it: A factory 10 end (the rail cut from longer stock): keep that end and cut the other 10 past its 24th hole, to 595 with 10 at each end.
- rail counterbore depth, at least RAIL_CBORE_MIN (else M3 x 14 on the rail) (at least 4; modelled as RAIL_CBORE[1]): on arrival. Depth gauge. Outside it: Shallower: use M3 x 14 on the rail (the M3 x 12 row's check says the same).
- block length over its end seals (HIWIN draws 45.4; generic MGN12H blocks are sold as 45) (44 to 52; modelled as CAR_L): on arrival. Calipers; 4 x M3 on 20 x 20. Outside it: A shorter block (MGN12C, 34.7) does not carry the plate's lip land: return it.
- rock on a dial indicator (at most 0.01): on arrival. Dial indicator on the block. Outside it: More rock: return it, or fit the next size of balls; the alignment figures assume this.
- an M3 x 8 through the plate does not bottom in the block (one of clears): on arrival. Try one. Outside it: It bottoms: put an M3 washer under each of the four heads.

### NEMA 17 stepper LDO-42STH40-1684AC (1.8 deg, 40 mm, 1.68 A, 0.45 N.m, 5 mm shaft)

- **Defined by:** LDO Motors LDO-42STH40-1684AC (drawing Rev A, 8/10/20) (LDO Motors LDO-42STH40-1684AC)
- **Quantity:** 1
- **Also accepted:** 17HS4401: 1.7 A, 0.40 N.m: fits, stalls the belt at 26 N
- **Bought elsewhere.** Neither sells a NEMA 17 inside the drive's torque-per-amp band (NEMA_KT_RANGE 0.235-0.27 N.m/A): McMaster's 6627T67 has a 4.5 mm D shaft and 0.50 N.m; Digi-Key's Pololu 2267 (2183-2267-ND) gives 0.216 N.m/A, 300 mm leads and no published detent torque, so the carriage-holding margin could not be checked (2026-11-29). The drive is built round this motor.
- **Note:** Fit socket down; leads leave one side at the rear.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Filastruder](https://www.filastruder.com/products/ldo-stepper-motors-nema-17) | LDO stepper motors (NEMA17), model 42STH40-1684AC | each |  | 2026-11-20 | $16.99 | in stock |  |
| second seller | [West3D](https://west3d.com/products/ldo-motors-ldo-42sth40-1684ac-nema17-motor) | LDO1339 | each |  | 2026-11-20 | $15.99 | add to cart shown |  |

Check:
- body length (38 to 40; modelled as NEMA_L): before ordering. The maker's drawing. Outside it: Buy the part by another listing.
- single 5 mm shaft length (20 to 24; modelled as NEMA_SHAFT_L): before ordering. The maker's drawing. Outside it: Buy the part by another listing.
- holding torque per amp of rated current (NEMA_KT_RANGE) (0.235 to 0.27): before ordering. The maker's data. Outside it: Buy the part by another listing.
- holding torque (at most 0.45; modelled as NEMA_HOLD_NM): before ordering. The maker's data. Outside it: Buy the part by another listing.
- rated current (NEMA_RATED_MIN) (at least 1.6; modelled as NEMA_RATED_A): before ordering. The maker's data. Outside it: Buy the part by another listing.
- phase resistance (NEMA_R_MAX) (at most 2; modelled as NEMA_R_PHASE): before ordering. The maker's data. Outside it: Buy the part by another listing.
- each lead's diameter over its insulation (at most 1.6; modelled as MOTOR_LEAD_D): on arrival. Calipers. Outside it: A fatter lead: open the grommet's slit with a knife.
- each lead's gauge, printed on its insulation: 24 AWG takes the 0.25 mm2 ferrules at the driver, 22 AWG the 0.34 (four of each are on the buy list) (one of 22 AWG, 24 AWG): on arrival. Read the print on a lead. Outside it: Another gauge: solder a 22 AWG hook-up tail to each lead under heat-shrink in the rear-right bay and put the 0.34 mm2 ferrules on the tails.
- the leads' length as they come (at least 380): on arrival. Tape measure. Outside it: Shorter: solder a 22 AWG hook-up extension to each lead under heat-shrink in the rear-right bay and put the 0.34 mm2 ferrules on the extensions.

Not this: LDO-42STH40-1684AC (RSS9T) pinion version.

### GT2 (2GT) open belt, 2 mm pitch, 6 mm wide, fibreglass cord, 2,000 mm

- **Defined by:** McMaster-Carr 3682N1 cut-to-length GT belt, trade number LL2MR06 (2MGT, 6 mm, neoprene, fibreglass cord, nylon-faced teeth)
- **Drawing:** https://www.mcmaster.com/3682N1 (read 2026-11-29)
- **Quantity:** 1; 1 x 2,000 mm length
- **Also accepted:** Gates PowerGrip 2GT LL-2GT-6: the belt the clamp's teeth are drawn to

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/3682N1) | 3682N1 | 2,000 mm length | 1 x 2,000 mm length | 2026-11-29 | $15.08 for 2,000 mm | not confirmed | choose the 2,000 mm length |

Check:
- pitch (one of 2): before ordering. The listing. Outside it: Buy the part by another listing.
- width (one of 6): before ordering. The listing. Outside it: Buy the part by another listing.
- a piece meshes in the carriage clamp's teeth and the clamp closes on it (McMaster gives no thickness; the clamp is drawn to Gates' 1.38) (one of closes): on arrival. Lay a 60 mm piece in the clamp and draw its screws down. Outside it: It rides on the teeth or the clamp will not close: use the Gates LL-2GT-6.

Not this: steel-cored PU belt; MXL, T2 or HTD belt.

### GT2 (2GT) pulley, 20 teeth, 5 mm bore, 6 mm belt, two flanges, hub with set screws

- **Defined by:** GT2 20T 5 mm bore 6 mm belt, two flanges (Olimex GT2-5T20-6MM)
- **Quantity:** 2

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/detail/olimex-ltd/GT2-5T20-6MM/21662519) | 1188-GT2-5T20-6MM-ND | each |  | 2026-11-29 | $0.93 each | 10 | read once; a re-read was refused (403) |

Check:
- hub length (16 mm overall) (at most 7; modelled as PULLEY_HUB_L_MAX): on arrival. Calipers. Outside it: A longer hub: turn the pulley hub outward, or shorten the hub with a file.
- flange diameter (at most 18; modelled as PULLEY_FLANGE_D_MAX): on arrival. Calipers. Outside it: A larger flange rubs the guard: use the listed pulley.
- grub screws M3 (an M4 grub needs a 2 mm key not in the tool list) (one of M3): on arrival. Try the 1.5 mm key. Outside it: M4 grubs: add a 2 mm hex key.

### 625ZZ bearing (5 x 16 x 5, two metal shields)

- **Defined by:** ISO 15 625-2Z
- **Quantity:** 2

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/detail/olimex-ltd/BEARING-625ZZ/21662104) | 1188-BEARING-625ZZ-ND | each |  | 2026-11-29 | $0.81 each | 219 | Olimex; read once; a re-read was refused (403) |

Not this: F625ZZ (flanged); 625-2RS (sealed).

### 5 mm ground shaft, slip fit in a 625 bearing, 50 mm, cut to 43 mm

- **Defined by:** 5 mm round shaft g6..h8
- **Quantity:** 1
- **Note:** Oil it: plain carbon steel.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/1327K509) | 1327K509 | each |  | 2026-11-29 | $4.72 each | not confirmed | 12L14 steel, 5 mm -0.005/0, 50 long |

Check:
- cut length (43 to 45): on arrival. Cut and deburr. Outside it: Cut it again: shorter leaves the coupler too little shaft, longer touches the encoder's spigot.
- slides into the bearings by hand (one of slides): on arrival. Try it. Outside it: Polish the shaft with fine paper in a drill until it slides.

### Aluminium beam coupling 5 x 6 mm, set screws, 16-26 mm diameter, 20-28 mm long

- **Defined by:** McMaster-Carr 4147N156 spiral-cut beam coupling, 6 x 5 mm, 19.1 x 25.4
- **Drawing:** https://www.mcmaster.com/4147N156 (read 2026-11-29)
- **Quantity:** 1
- **Also accepted:** Ruland PSMR19-6-5-A: four-beam, 19.1 x 22.9: grips 6.4 of the shortest encoder shaft
- **Also accepted:** McMaster-Carr 2463K4: clamp-on, 20 x 28
- **Note:** Centre it between the shaft ends.
- **Budget option** (optional, see 'Budget build'): ServoCity / goBILDA 4002-0005-0006 flexible clamping shaft coupler, 5 mm to 6 mm bores, clear anodised aluminium, clamp screws and a set screw (no seller states its diameter or length)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/4147N156) | 4147N156 | each |  | 2026-11-29 | $61.47 each | not confirmed |  |
| budget | [RobotShop](https://www.robotshop.com/products/servocity-flexible-clamping-shaft-coupler-5mm-6mm) | RB-Sct-1161 | each |  | 2026-12-01 | $6.99 each | in stock | ServoCity 4002-0005-0006 (ServoCity's own page: $6.99, in stock); RobotShop sells the encoder too |

Check:
- diameter (at most 26; modelled as COUPLER_D): on arrival. Calipers. Outside it: A fatter coupling touches the pod: use the listed one.
- length (20 to 28; modelled as COUPLER_L): on arrival. Calipers. Outside it: Shorter or longer: it must still grip 6 mm of each shaft between the plate and the bracket; else use the listed one.

Not this: jaw coupling; 5 x 6.35 mm coupling.

### 38 mm incremental encoder, 6 mm shaft, 600 P/R, A and B, NPN open collector, 5-24 V

- **Defined by:** trade model E38S6G5-600B-G24N; catalogue part RobotShop RB-Smh-06 (ShangHai Mujie) (ShangHai Mujie E38S6G5-600B-G24N)
- **Quantity:** 1
- **Bought elsewhere.** McMaster sells none; Digi-Key's nearest, DFRobot SEN0230 (1738-1310-ND, 400 P/R, maker's page https://www.dfrobot.com/product-1601.html), is 5 V only and does not publish its shaft datum, gland or cord, and the pod and the plate are built round those (2026-11-29).

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [RobotShop](https://www.robotshop.com/products/rotary-encoder-600p-r-2-channel-6mm-npn) | RB-Smh-06 | each |  | 2026-11-18 | $20.64 | in stock |  |
| second seller | [Amazon](https://www.amazon.com/dp/B0FP59FRDJ) | B0FP59FRDJ | each |  | not re-read |  | not confirmed | WWZMDiB E38S6G5-600B-G24N; not opened here |

Check:
- open collector (not voltage or push-pull) (one of NPN open collector): on arrival, before wiring. Measure A and B with the pull-ups off before plugging in. Outside it: A push-pull or voltage output: do not plug it in; return it.
- body diameter (at most 39; modelled as ENC_BODY_D_MAX): on arrival. Calipers. Outside it: A fatter body does not enter the pod: run without the pod, or return it.
- body length (at most 36.5; modelled as ENC_BODY_L_MAX): on arrival. Calipers. Outside it: A longer body touches the pod's end: run without the pod, or return it.
- shaft length (12.5 to 15; modelled as ENC_SHAFT_L): on arrival. Calipers. Outside it: Shorter: move the coupler toward the encoder until it grips 6 mm; longer than 15: cut the shaft back.
- pulses per revolution (400 P/R: set 40 counts/mm) (one of 400, 600): before ordering. The listing. Outside it: Buy the part by another listing.
- cord diameter (the cord runs uncut to the Edge board) (at most 7; modelled as ENC_LEAD_D_MAX): on arrival. Calipers. Outside it: A fatter cord does not lie under the cable cover and the slot strip: return it.
- each core's gauge: 26 to 30 AWG takes the Molex 43030-0010 contacts at J20 (one of 26 AWG, 28 AWG, 30 AWG): on arrival. Read the print on the cord's jacket; with none, calipers across a stripped core's twisted strands (26 AWG is about 0.5 mm, 24 AWG about 0.6). Outside it: 24 to 20 AWG: crimp its four cores at J20 in Molex 43030-0007, of which the order has spares.
- the gland's tip above the body's side (3 to 15; modelled as ENC_OUTLET_H): on arrival. Calipers from the body's side to the end of the gland. Outside it: Longer: the cord's turn presses the pod's corner; run without the pod, or set ENC_OUTLET_H_RANGE and print the pod and the turret again.
- the gland's centre from the body's rear end (5 to 17; modelled as ENC_OUTLET_IN): on arrival. Calipers from the rear end to the gland's middle. Outside it: The cord misses the plate's ladder: tie it to the nearest rung with two ties end to end, or set ENC_OUTLET_IN_RANGE and print the plate and the pod again.
- the gland's hex across flats (at most 13; modelled as ENC_GLAND_AF): on arrival. Calipers. Outside it: A larger hex touches the pod: run without the pod.
- the mounting face is flat from the plate's 33.4 bore out to this diameter (the clamp ring holds the plate's rim against it) (at least 36): on arrival. A straight edge across the face. Outside it: A step or a wide chamfer inside it: scrape the plate's bore edge until the body's rim seats flat all round.
- the cord's length as it comes (it runs uncut to the Edge board) (at least 1060): on arrival. Tape measure. Outside it: Shorter: join it to shielded 6 x 28 in the rear-left bay, drain to drain, and sleeve each joint.
- lead leaves the side (one of side): before ordering. The listing's photo. Outside it: Buy the part by another listing.
- counts cleanly on the 5 V rail (rated 5-24 V; it runs from the drive side's 5 V module): with SC_5V measured 4.75-5.25 V at J21.1 and the encoder on J25 (VIN from the DC-DC), turn the shaft slowly by hand one way, then back. A (J20.1) and B (J20.3) at the Edge input both switch on every count and the count returns to where it started (one of counts cleanly): on arrival. On the bench, before it goes in the pod: the Edge, the 5 V DC-DC and the encoder wired as the harness has them, the count read in the app. Outside it: Buy a Mean Well SPBW03F-12 (24 to 12 V 3 W SIP8, Digi-Key 1866-4803-ND), lay it in the carrier's empty front pocket and feed J25.1 and J25.3 from it in place of the 5 V pair.

### Omron SS-01GL2 roller-lever microswitch, SPDT, solder terminals

- **Defined by:** Omron (Aratas) SS-01GL2 (Omron / Aratas SS-01GL2)
- **Quantity:** 4
- **Also accepted:** SS-5GL2: same body, 5 A contact

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/detail/omron-electronics-inc-emc-div/SS-01GL2/369849) | 39-SS-01GL2-ND | each |  | 2026-11-29 | $4.72 each | 2,053 | read once, not re-read |

Check:
- operating position, hole centre line to roller crown (13.7 to 15.3; modelled as SW_OP): on arrival. Press slowly to the click and measure. Outside it: A switch that trips outside the window does not stop the axis where the model says: use the Omron.
- free position, hole centre line to roller crown (at most 19.3; modelled as SW_FP): on arrival. Calipers. Outside it: A lever that stands further out is pressed at rest: use the Omron.

Not this: KW12-3 clone outside the operating window.

## Force

### Bar load cell HT Sensor TAL220, 10 kg, 80 x 12.7 x 12.7

- **Defined by:** HT Sensor TAL220 10 kg (sold as SparkFun SEN-13329) (HT Sensor TAL220 10 kg)
- **Quantity:** 1

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=1568-13329-ND) | 1568-13329-ND | each |  | 2026-11-29 | $15.10 each | about 390 | SparkFun 13329; read once, not re-read |

Check:
- bar length (80; modelled as CELL_L): on arrival. Calipers. Outside it: A 75 mm bar's holes miss the plate: return it.
- an M4 pair and an M5 pair, both threaded, 5 and 20 mm from the ends (one of M4 + M5 threaded): on arrival. Try the screws. Outside it: Plain holes: return it (nothing here taps a thread).
- the four leads' length as they come (at least 180): on arrival. Tape measure. Outside it: Shorter: the DS2 board's header is out of reach; solder 28 AWG tails on and sleeve the joints.

Not this: 75 mm bars; TAL220B.

## Electronics

### MaD Edge v0.3 board

- **Defined by:** project board: KiCad files on origin/main (models/mad_edge_v03)
- **Quantity:** 1
- **Bought elsewhere.** The project's own board: no distributor sells it; any PCB house builds it from the files.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | a PCB house |  | each |  | not re-read |  | not confirmed | this repository's files, fabricated and assembled; its minimum panel (usually 5) is the order |
| second seller | another PCB house |  | each |  | not re-read |  | not confirmed | the same files |

Check:
- board thickness (it is carried by its underside on four bosses) (1.6 to 4.6; modelled as EDGE_PCB_T): on arrival. Calipers. Outside it: Thicker than the file's 4.6: longer M3 screws in its four bosses.

### DS2 Addon board

- **Defined by:** project board: Hardware/DS2Addon
- **Quantity:** 1
- **Bought elsewhere.** The project's own board: no distributor sells it; any PCB house builds it from the files.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | a PCB house |  | each |  | not re-read |  | not confirmed | this repository's files, fabricated and assembled; its minimum panel (usually 5) is the order |
| second seller | another PCB house |  | each |  | not re-read |  | not confirmed | the same files |

### Parallax P2 Edge module P2-EC (plain; NOT the P2-EC32MB)

- **Defined by:** Parallax P2-EC (Parallax P2-EC)
- **Quantity:** 1
- **Note:** One maker: if Parallax stops, the P2 has no second maker and the firmware cannot move.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/detail/parallax-inc/P2-EC/13557324) | 149-P2-EC-ND | each |  | 2026-11-29 | $79.16 each | 1 |  |

Not this: P2-EC32MB (its PSRAM takes P40-P57 and cannot carry the P53/P55 control port).

### TB6600 stepper driver module, DFRobot DRI0043

- **Defined by:** DFRobot DRI0043 (TB67S109AFTG; 96 x 71 x 37 over terminals) (DFRobot DRI0043)
- **Drawing:** https://www.dfrobot.com/product-1547.html
- **Quantity:** 1
- **Note:** Never set above the 1.0 A row.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=DRI0043) | DRI0043-ND | each |  | 2026-11-29 | $20.00 each | 6 |  |

Check:
- length, fins the long way (the bay's end posts stand 0.5 off each end) (at most 97; modelled as DRIVER_L): on arrival. Calipers. Outside it: Longer: pare the two end posts of the bay until it drops in.
- height over the fins and the cover (at most 38.5; modelled as DRIVER_H): on arrival. Calipers. Outside it: Taller: it stands nearer the lid; check the lid seats before screwing it down.
- all terminals on one long face; a 0.5 A row on the case table (one of one face): on arrival. Look. Outside it: Terminals on two faces: the bay has one terminal lane; use the DFRobot.
- terminals facing you, fins down: which end of the row the six signal terminals (ENA, DIR, PUL) are at, the motor's four and the supply's two beside them (one of signal east, signal west): on arrival, before wiring. Read the case's legend: signal on the left is the model's 'signal west', on the right 'signal east'; tie each run to the driver on that order's saddles (README, 'Laying it'). Outside it: The signal block between the other two: the bay's saddles are laid for neither order; use the DFRobot.

## Power

### Mean Well GST60A24-P1J, 24 V 60 W brick, LPS, 5.5 x 2.1 barrel plug

- **Defined by:** Mean Well GST60A24-P1J (Mean Well GST60A24-P1J)
- **Quantity:** 1
- **Also accepted:** McMaster-Carr 3824N129: 24 V 2.71 A, IEC C14, 5.5 x 2.1 centre positive, LPS; its lead and plug body are not published: hold them to the checks

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/detail/mean-well-usa-inc/GST60A24-P1J/7703715) | 1866-2152-ND | each |  | 2026-11-29 | $19.40 each | 0; 40 due 18-Dec-2026, 20 through the Marketplace |  |

Check:
- lead diameter (its mouth saddle's tie grips 4.5 to 6.0) (4.5 to 6; modelled as BRICK_LEAD[0]): on arrival. Calipers. Outside it: Thinner: a turn of tape under the tie; fatter: use a 3.6 mm tie.
- plug body length with its strain relief (at most 52; modelled as PLUG_24V_L): on arrival. Calipers. Outside it: Longer: the plug still mates but its lead turns tighter than 4 x its diameter; leave the foot hood off, or use the listed brick.
- plug overmold diameter (at most 16; modelled as PLUG_24V_D): on arrival. Calipers. Outside it: Fatter: it does not enter the jack's pocket; use the listed brick.
- 24 V, centre positive, LPS / Class 2 (one of 24 V centre positive): before ordering. The label. Outside it: Buy the part by another listing.

Not this: GST60A24-P1JR (right-angled plug).

### Panel DC jack Same Sky PJ-005A, 2.0 mm pin, 5/16-32 bushing, with nut and washer

- **Defined by:** Same Sky PJ-005A (rev 1.09 drawing) (Same Sky PJ-005A)
- **Quantity:** 1
- **Also accepted:** Switchcraft 722A: second maker; Digi-Key SC1049-ND
- **Note:** Hold the lugs while tightening the nut.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/detail/same-sky-formerly-cui-devices/PJ-005A/165838) | CP-5-ND | each |  | 2026-11-29 | $3.13 each | 16,048 | read once, not re-read |

Check:
- behind the flange to the lug tips (the rear-right bay's clearance) (15 to 16; modelled as DC_JACK_BEHIND[2]): on arrival. Calipers. Outside it: Longer lugs: bend each tip down 2 mm before soldering.

### Schneider XB5AS8445 E-stop, 40 mm red, turn to release, 1 NO + 1 NC

- **Defined by:** Schneider Electric XB5AS8445 (Schneider Electric XB5AS8445)
- **Quantity:** 1
- **Budget option** (optional, see 'Budget build'): Fuji Electric AR22V0R-01R (22 mm emergency stop, twist to release, 40 mm red mushroom, 1 NC, plastic base and bezel) with a Fuji AR9B290 1 NO contact block snapped on beside the NC in the first tier. Fuji's drawing: fixing hole 22.3 with a 3.2 key notch 24.1 across (the bevel's 22.5 cut, 3.2 key and 24.1 flat), panel 1-6, body 30 x 44 behind the panel, 40 deep with one tier of blocks (60 with two), head 31 proud of the panel

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/detail/schneider-electric/XB5AS8445/16614258) | 4008-XB5AS8445-ND | each |  | 2026-11-29 | $121.28 each | 25 | read once, not re-read |
| budget | [AutomationDirect](https://www.automationdirect.com/pn/AR22V0R-01R) | AR22V0R-01R + AR9B290 | each |  | 2026-12-01 | $26.00 + $7.75 | backordered, earliest 12/11/2026 | the block: https://www.automationdirect.com/pn/AR9B290; both UL Listed E44592 |

Check:
- depth behind the panel's rear face, contact blocks on (at most 55; modelled as XB5_BEHIND): on arrival. Calipers. Outside it: Deeper (a second contact row is 66.6): it does not fit the bay; use one row of blocks.

### Schneider ZBY9101 yellow 60 mm legend

- **Defined by:** Schneider Electric ZBY9101 (Schneider Electric ZBY9101)
- **Quantity:** 1
- **Note:** Without one: print the disc in yellow.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=4008-ZBY9101-ND) | 4008-ZBY9101-ND | each |  | 2026-11-29 | $3.00 each | 2 | listed as a blank yellow legend |

Check:
- thickness (the E-stop clamps it with the 3 mm wall, 6 in all at the most) (0.5 to 3; modelled as ESTOP_LEGEND_T): on arrival. Calipers. Outside it: Thicker: the E-stop's nut has no thread left; leave the legend off and print the disc in yellow at 1 mm.
- bore (it hangs on the E-stop's thread under the collar) (22 to 26; modelled as ESTOP_LEGEND_BORE): on arrival. Calipers. Outside it: Smaller: ream it to 22.5; larger: it still hangs under the collar, centre it by eye.

### Schneider XB5AA61 blue push button, 1 NO (RESET)

- **Defined by:** Schneider Electric XB5AA61 (Schneider Electric XB5AA61)
- **Quantity:** 1
- **Budget option** (optional, see 'Budget build'): Fuji Electric AR22F0R-10SZA (22 mm flush momentary push button, 1 NO, blue, metal bezel: AutomationDirect titles it '30mm head' and its drawing reads 32.0; fixing hole 22.3 +0.4/0, panel 1-6 mm)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/detail/schneider-electric/XB5AA61/16612475) | 4008-XB5AA61-ND | each |  | 2026-11-29 | $28.30 each | 4 |  |
| budget | [AutomationDirect](https://www.automationdirect.com/adc/shopping/catalog/pushbuttons_-z-_switches_-z-_indicators/pushbuttons/ar22f0r-10sza) | AR22F0R-10SZA | each |  | 2026-11-30 | $12.50 each | backordered | made in Japan; UL Listed E44592, CSA LR20479 |

Check:
- depth behind the panel's rear face, contact block on (at most 55; modelled as XB5_BEHIND): on arrival. Calipers. Outside it: Deeper: it does not fit the bay; use one contact block.
- bezel diameter on the panel (Schneider's sheet: 28.5) (at least 27.5; modelled as XB5_BEZEL_D): on arrival. Calipers. Outside it: Smaller: the hole's flat roof corners show; print a trim ring.

### E-Switch RA1113112R rocker switch (power)

- **Defined by:** E-Switch RA1113112R (E-Switch RA1113112R)
- **Quantity:** 1
- **Also accepted:** Wurth 471001264143: same cut-out
- **Note:** 4.8 mm tabs.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/detail/e-switch/RA1113112R/3778055) | EG5619-ND | each |  | 2026-11-29 | $0.64 each | 8,136 | read once, not re-read |

Check:
- snap-in cut-out width (19.2 to 19.6; modelled as ROCKER_CUT[0]): before ordering. The maker's drawing. Outside it: Buy the part by another listing.
- snap-in cut-out height, the maker's 13.0 or more (at least 13; modelled as ROCKER_CUT[1]): before ordering. The maker's drawing. Outside it: Buy the part by another listing.

### Finder 38.52.7.024.0050 relay (K1)

- **Defined by:** Finder 38.52.7.024.0050 (Finder 38.52.7.024.0050)
- **Quantity:** 1

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/detail/finder-relays-inc/38-52-7-024-0050/10055815) | 2066-38.52.7.024.0050-ND | each |  | 2026-11-29 | $24.69 each | 789 | read once, not re-read |

### TS35 x 7.5 slotted DIN rail, 45 mm

- **Defined by:** IEC / EN 60715 TH 35-7.5, slotted, 1 mm steel
- **Quantity:** 1; cut 45 mm from a 250 mm length

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=277-1207639-ND) | 277-1207639-ND | 250 mm length |  | 2026-11-29 | $4.79 each | 2,190 | Phoenix Contact 1207639 NS 35/7,5 PERF |

Check:
- slots 6.3 x 18 on a 25 mm pitch, else drill two holes 25 apart (one of 25): on arrival. Calipers. Outside it: Another pitch: drill two 3.4 mm holes 25 apart in the rail's web.

### Fuse terminal 5 x 20 for DIN rail, Phoenix UT 4-HESI (5X20), not LED

- **Defined by:** Phoenix Contact 3046032 (Phoenix Contact 3046032)
- **Quantity:** 2

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/detail/phoenix-contact/3046032/2051197) | 277-2034-ND | each |  | 2026-11-29 | $5.83 at 1 | 12,773 | packaging 'Box', box quantity not stated |

Not this: UT 4-HESI LED variants.

### Fuse 5 x 20 mm T3.15A 250 V (F1)

- **Defined by:** IEC 60127-2/3 time-lag T3.15A (Littelfuse 02183.15MXP)
- **Quantity:** 1

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=F1754-ND) | F1754-ND | each |  | 2026-11-29 | $1.56 each | 12,793 | read once, not re-read |

Check:
- end cap reads T, not F (one of T): on arrival, before wiring. Read the cap. Outside it: A fast (F) fuse blows on the driver's inrush: get the T.

### Fuse 5 x 20 mm T2A 250 V (F2)

- **Defined by:** IEC 60127-2/3 time-lag T2A (Littelfuse 0218002.MXP)
- **Quantity:** 1

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=F1746-ND) | F1746-ND | each |  | 2026-11-29 | $1.56 each | 13,782 | read once, not re-read |

Check:
- end cap reads T, not F (one of T): on arrival, before wiring. Read the cap. Outside it: A fast (F) fuse blows on the DC-DC's inrush: get the T.

### Resistor 2.2 ohm 3 W wirewound, non-flammable (inrush)

- **Defined by:** Vishay AC03000002208JAC00 (Vishay AC03000002208JAC00)
- **Quantity:** 1
- **Also accepted:** Vishay Dale RS02B2R200FE12: another wirewound body

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=749-AC03000002208JAC00CT-ND) | 749-AC03000002208JAC00CT-ND | each |  | 2026-11-29 | $1.02 each | 1,792 | read once, not re-read; body 13.0 x 4.8; 23-week maker lead time past the stock |

Check:
- body length (at most 16; modelled as R_INRUSH[0]): on arrival, before wiring. Calipers. Outside it: Longer: it does not lie between its two saddles; use the listed part.
- body diameter (at most 6; modelled as R_INRUSH[1]): on arrival, before wiring. Calipers. Outside it: Fatter: it stands off its saddles; use the listed part.

### Resistor 2.2 kohm 0.6 W metal film

- **Defined by:** Vishay MRS25000C2201FCT00 (Vishay MRS25000C2201FCT00)
- **Quantity:** 1
- **Also accepted:** TE LR1F2K2: another maker

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=BC4060CT-ND) | BC4060CT-ND | each |  | 2026-11-29 | $0.25 each | 4,085 | read once, not re-read |

### DC-DC 24 to 5 V isolated regulated, 3 W SIP8

- **Defined by:** Mean Well SPBW03F-05 (Mean Well SPBW03F-05)
- **Quantity:** 1
- **Also accepted:** Traco TMR 3-2411: same SIP8 pin-out
- **Also accepted:** RECOM RS3-2405S: only after the bench check
- **Note:** The one module on the drive side: 5 V into J21.1 for the line driver and into J25.1 for the encoder.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=SPBW03F-05) | 1866-4802-ND | each |  | 2026-11-29 | $8.25 each | 6,772 | read once, not re-read |

Check:
- body length (21.3 to 22.3; modelled as DCDC_5V[0]): on arrival. Calipers. Outside it: Use one of the three listed makers' parts: the carrier's fences are cut for this body.
- body thickness (at most 9.7; modelled as DCDC_5V[1]): on arrival. Calipers. Outside it: Use one of the three listed makers' parts.
- body height (at most 11.6; modelled as DCDC_5V[2]): on arrival. Calipers. Outside it: Use one of the three listed makers' parts.
- pin row from the marked face (3.2 to 3.5; modelled as DCDC_PIN_ROW): on arrival. Calipers. Outside it: Use one of the three listed makers' parts: the pins would miss their leads' lane.
- output on the bench (4.75 to 5.25): on arrival, before wiring. Meter at 24 V in. Outside it: The line driver and the encoder are at risk: do not wire it in; return it.

### WAGO 221-413 lever connector

- **Defined by:** WAGO 221-413 (WAGO 221-413)
- **Quantity:** 8
- **Also accepted:** McMaster-Carr 8904T12: three 24-12 AWG, orange lever, made in Germany, maker not named; 18.8 x 8.4 x 18.6 on its drawing (read once): hold it to the checks

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=2946-221-413-ND) | 2946-221-413-ND | each |  | 2026-11-29 | $0.76 each | 414,898 | read once, not re-read |

Check:
- width across the three entries (WAGO's sheets give 18.7 and 18.8) (18.7 to 18.8; modelled as WAGO_221[0]): on arrival. Calipers. Outside it: A copy of another size does not stand in the holder: use genuine WAGO 221-413.
- an open lever stands this far out of its face (at most 13.5; modelled as WAGO_LEVER): on arrival. Calipers. Outside it: Further: lift the holder out on its two screws to open that lever.

Not this: 221-413 copies of another size.

## Host link

### Adafruit 5335 CP2102N Friend, USB-C (CTRL)

- **Defined by:** Adafruit product 5335 (Adafruit 5335)
- **Quantity:** 1

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=1528-5335-ND) | 1528-5335-ND | each |  | 2026-11-29 | $5.95 each | 1,436 | read once, not re-read |

Check:
- board thickness (the board lies component face down on two rails, so this only moves its bare face) (1.44 to 1.76; modelled as CTRL_ADAPTER[2]): on arrival. Calipers. Outside it: It will not slide into its grooves: pare the grooves' upper lips.
- the USB-C shell's middle over the component face (1.43 to 2.03; modelled as USB_C_AXIS_ABOVE_PCB): on arrival. Calipers: half the shell's height from the board. Outside it: The plug meets the window's edge: file that edge of the usb_plate's window.
- the shell's mouth past the board's edge (0.74 to 1.04; modelled as USB_C_MOUTH[0]): on arrival. Calipers. Outside it: Shorter: the socket stands further behind its window and the plug still mates; longer: pare the bar behind the board by the difference.
- nothing on the component face within 0.7 mm of either long edge (the rails lie there) (one of clear): on arrival. Look. Outside it: A part there: nick the rail under it with a knife.

### Parallax Prop Plug 32201 Rev E (Micro-B) (PROG)

- **Defined by:** Parallax 32201 (Parallax 32201)
- **Quantity:** 1

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/detail/parallax-inc/32201/1774508) | 32201-ND | each |  | 2026-11-29 | $21.58 each | 41 | read once, not re-read; the page does not state Rev E or Micro-B |

Check:
- board thickness (0.8 to 1.6; modelled as PROP_PLUG_PCB_T[0]): on arrival. Calipers. Outside it: Thicker: pare the grooves' upper lips until the board slides in.
- height over all, board and connectors (3.5 to 5; modelled as PROP_PLUG_OVER_ALL[0]): on arrival. Calipers. Outside it: Taller: pare the pocket's floor under the connectors.
- the Micro-B shell's middle over the component face (0.95 to 1.55; modelled as MICROB_AXIS_ABOVE_PCB): on arrival. Calipers: half the shell's height from the board. Outside it: The plug meets the window's edge: file that edge of the usb_plate's window.
- the shell's mouth past the board's edge (0.7 to 1.6; modelled as MICROB_MOUTH[0]): on arrival. Calipers. Outside it: Longer: pare the bar behind the board by the difference.
- nothing on the component face within 0.7 mm of either long edge (the rails lie there) (one of clear): on arrival. Look. Outside it: A part there: nick the rail under it with a knife.
- Rev E, Micro-B; read the 4-way pin order and mark G (one of Rev E): on arrival, before wiring. Look. Outside it: An older revision (Mini-B) does not fit the window: get Rev E.

### Male/male jumper ribbon, 2.54 mm, 28 AWG, 300 mm (W12d: 4 ways)

- **Defined by:** Adafruit 1955 (Adafruit 1955)
- **Quantity:** 1
- **Also accepted:** McMaster-Carr 3104N34: ten loose 24 AWG male/male cords with 0.025 in machine pins, 30 cm, mixed colours: four of them make the run
- **Note:** Any 2.54 mm M/M jumper ribbon 200 mm or longer will do.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=1528-1965-ND) | 1528-1965-ND | each |  | 2026-11-29 | $3.95 each | 1,369 | read once, not re-read |

## Wiring

### Shielded cable 6 x 28 AWG foil + drain, 3.25 mm (the force cable)

- **Defined by:** Alpha Wire 78106 (EcoCable Mini) (Alpha Wire 78106 SL199)
- **Quantity:** 1.5 m (1.1 m cut); 5 ft, by the foot

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/detail/alpha-wire/78106-SL199/4989270) | 216-78106SL199-DS-ND | foot |  | 2026-11-30 | $7.56/ft at 1, $6.754/ft at 5 ($33.77) | 4,842 ft |  |

Check:
- outside diameter (at most 3.5; modelled as SIGNAL_CABLE_D): before ordering. A substitute: 5 or more cores 28-26 AWG, overall shield with drain. Outside it: Buy the part by another listing.

### Hook-up wire 24 AWG 7/32 stranded, thin insulation, at most 1.30 mm over the insulation, four colours

- **Defined by:** Alpha Wire 6712 (EcoWire: 24 AWG 7/32 tinned copper, mPPE insulation, 0.043 +/- 0.002 in over it, 600 V) (Alpha Wire 6712)
- **Drawing:** https://www.alphawire.com/products/wire/ecogen/ecowire/6712 (read 2026-12-04)
- **Quantity:** 27 m (21.4 m cut); 4 x 25 ft lengths, one each of black, green, red and white
- **Note:** Each run's cores take the colours the harness table gives them, spread so that no colour's 7.6 m runs out. In the 5- and 6-core runs (W10, W11h) two cores share a colour and are told apart by their housing positions.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/6450T23) | 6450T23 | 25 ft length |  | 2026-12-04 | $9.75 per 25 ft length ($0.39 per ft) | not confirmed | thin-insulation lead wire, Alpha Wire 6712, 7/32, 0.04 in OD; choose the colour and the 25 ft length on the page |

Check:
- insulation diameter (at most 1.3; modelled as HOOKUP_D[0.25]): before ordering. The maker's page. Outside it: Buy the part by another listing.

Not this: UL 1007 24 AWG (1.5 mm over the insulation); silicone wire.

### Hook-up wire UL1007 22 AWG stranded, red and black

- **Defined by:** UL style 1007 22 AWG
- **Quantity:** 3.5 m (2.8 m cut); 2 x 25 ft spools, one red and one black
- **Budget option** (optional, see 'Budget build'): Adafruit 3068 (red) and 2976 (black) 22 AWG stranded hook-up wire, 25 ft spools: UL AWM 1007, 300 V, 80 C, 1.6 OD (Adafruit's page)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/8054T13) | 8054T13 | 25 ft spool |  | 2026-11-30 | $3.91 per 25 ft spool | not confirmed | 7/30, AWM 1007/1569, 0.06 in OD; choose the colour on the page |
| budget | [Digi-Key](https://www.digikey.com/en/products/result?keywords=1528-3068-ND+%2B+1528-1753-ND) | 1528-3068-ND + 1528-1753-ND | pair of 25 ft spools, one red and one black |  | 2026-12-01 | $2.95 red + $2.95 black | red 4, black 47 | red: 18-week lead time past the stock |

Check:
- insulation diameter (at most 1.6; modelled as HOOKUP_D[0.34]): before ordering. The listing. Outside it: Buy the part by another listing.

### Hook-up wire UL1007 18 AWG stranded, red, black, green

- **Defined by:** UL style 1007 18 AWG
- **Quantity:** 3.5 m (2.5 m cut); 3 x 25 ft spools, one each of red, black and green
- **Note:** Green-yellow is not required.
- **Budget option** (optional, see 'Budget build'): the same wire in red and black only: the frame bond (W13) in black, marked by its ID flag

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/8054T15) | 8054T15 | 25 ft spool |  | 2026-11-30 | $6.24 per 25 ft spool | not confirmed | 16/30, AWM 1007/1569, 0.08 in OD; choose the colour on the page |
| budget | [McMaster-Carr](https://www.mcmaster.com/8054T15) | 8054T15 | 25 ft spool |  | 2026-11-30 | $6.24 per 25 ft spool | not confirmed | 16/30, AWM 1007/1569, 0.08 in OD; choose the colour on the page |

Check:
- insulation diameter (at most 2.3; modelled as HOOKUP_D[0.75]): before ordering. The listing. Outside it: Buy the part by another listing.

### Molex Micro-Fit 3.0 receptacle housing, 2 x 2, 43025-0400

- **Defined by:** Molex 43025-0400 (Molex 43025-0400)
- **Quantity:** 4
- **Note:** Edge J5 to J8.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=WM1784-ND) | WM1784-ND | each |  | 2026-11-29 | $0.42 each | 206,168 |  |

### Molex Micro-Fit 3.0 receptacle housing, 2 x 3, 43025-0600

- **Defined by:** Molex 43025-0600 (Molex 43025-0600)
- **Quantity:** 2
- **Note:** Edge J4 and J9.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=WM1785-ND) | WM1785-ND | each |  | 2026-11-29 | $0.51 each | 146,671 |  |

### Molex Micro-Fit 3.0 receptacle housing, 2 x 5, 43025-1000

- **Defined by:** Molex 43025-1000 (Molex 43025-1000)
- **Quantity:** 2

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=WM1787-ND) | WM1787-ND | each |  | 2026-11-29 | $0.75 each | 61,547 |  |

### Molex Micro-Fit 3.0 receptacle housing, 1 x 3, 43645-0300

- **Defined by:** Molex 43645-0300 (Molex 43645-0300)
- **Quantity:** 5

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=WM1846-ND) | WM1846-ND | each |  | 2026-11-29 | $0.42 each | 154,532 |  |

### Molex Micro-Fit 3.0 female crimp terminal, 20-24 AWG

- **Defined by:** Molex 43030-0007 (Molex 43030-0007)
- **Quantity:** 29; 40
- **Note:** On every hook-up core (24 AWG) in a Micro-Fit housing.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=WM1837-ND) | WM1837-ND | each |  | 2026-12-04 | $0.20 at 1, $0.171 at 10, $0.1608 at 25, $0.153 at 50, $0.1456 at 100 | 983,889 |  |

Not this: 43030-0010 (26-30 AWG).

### Molex Micro-Fit 3.0 female crimp terminal, 26-30 AWG

- **Defined by:** Molex 43030-0010 (Molex 43030-0010)
- **Quantity:** 9; 15
- **Note:** On a cable's own cores: the force cable's 28 AWG at J9, the encoder cord's at J20 (its arrival check reads their gauge).

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=WM1838-ND) | WM1838-ND | each |  | 2026-12-04 | $0.20 at 1, $0.171 at 10, $0.1608 at 25, $0.153 at 50, $0.1456 at 100 | 172,185 |  |

Not this: 43030-0007 (20-24 AWG).

### Molex SL housing 50-57-9402 (Edge J2)

- **Defined by:** Molex 50-57-9402 (Molex 50-57-9402)
- **Quantity:** 1

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=WM2900-ND) | WM2900-ND | each |  | 2026-11-29 | $0.32 each | 84,448 |  |

### Molex SL crimp contact 16-02-0103 (Edge J2)

- **Defined by:** Molex 16-02-0103 (Molex 16-02-0103)
- **Quantity:** 2; 5

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=WM2512-ND) | WM2512-ND | each |  | 2026-12-01 | $0.25 at 1, $0.212 at 10 | 225,890 |  |

### 2.54 mm crimp housing 1 x 3

- **Defined by:** Harwin M20-1060300 (Harwin M20-1060300)
- **Quantity:** 1
- **Note:** Do not mix a kit's contacts with Harwin housings.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=952-2228-ND) | 952-2228-ND | each |  | 2026-11-29 | $0.15 each | 19,197 |  |

### 2.54 mm crimp housing 1 x 4

- **Defined by:** Harwin M20-1060400 (Harwin M20-1060400)
- **Quantity:** 2
- **Note:** Do not mix a kit's contacts with Harwin housings.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=952-2229-ND) | 952-2229-ND | each |  | 2026-11-29 | $0.22 each | 35,795 |  |

### 2.54 mm crimp housing 1 x 5

- **Defined by:** Harwin M20-1060500 (Harwin M20-1060500)
- **Quantity:** 1
- **Note:** Do not mix a kit's contacts with Harwin housings. Order it first: back-ordered.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=952-2230-ND) | 952-2230-ND | each |  | 2026-11-29 | $0.24 each | 0; 1,000 due 02-Feb-2027 |  |

### 2.54 mm crimp contact, female

- **Defined by:** Harwin M20-1160042 (Harwin M20-1160042)
- **Quantity:** 15; 25
- **Note:** Sleeve 28 AWG cores.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=952-M20-1160042CT-ND) | 952-M20-1160042CT-ND | each |  | 2026-11-29 | $0.10 at 1, $0.08 at 25 | 231,824 |  |

### Quick-connect receptacle 0.187 x 0.032 in, fully insulated, 22-18 AWG, red

- **Defined by:** TE 2-520193-2 (TE Connectivity 2-520193-2)
- **Quantity:** 2

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=A27806CT-ND) | A27806CT-ND | each |  | 2026-11-29 | $0.31 at 1 | 156,343 |  |

Not this: 0.020 in tab quick-connect; barrel-insulated quick-connect.

### Butt splice 22-16 AWG, red

- **Defined by:** TE 320559 (TE Connectivity 320559)
- **Quantity:** 2
- **Also accepted:** McMaster-Carr 7227K22: nylon, fully insulated, 22-18 AWG, red

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/detail/te-connectivity-amp-connectors/320559/20588) | A1069-ND | each |  | 2026-11-29 | $1.31 at 1, $1.115 at 10 | 24,209 |  |

### Ferrule DIN 46228-4, 0.25 mm2 (24 AWG), yellow

- **Defined by:** DIN 46228-4 insulated, 0.25 mm2 (Phoenix Contact 3203037)
- **Quantity:** 19
- **Note:** Pull-test every 0.25.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=277-2183-ND) | 277-2183-ND | each |  | 2026-12-04 | $0.32 each | 77,897 |  |

### Ferrule DIN 46228-4, 0.34 mm2 (22 AWG)

- **Defined by:** DIN 46228-4 insulated, 0.34 mm2 (Phoenix Contact 3203066)
- **Quantity:** 7

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=277-2160-ND) | 277-2160-ND | each |  | 2026-11-29 | $0.32 each | 122,706 |  |

### Ferrule DIN 46228-4, 0.75 mm2 (18 AWG)

- **Defined by:** DIN 46228-4 insulated, 0.75 mm2 (Phoenix Contact 3200519)
- **Quantity:** 7

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/detail/phoenix-contact/3200519/349935) | 277-2186-ND | each |  | 2026-11-29 | $0.18 each | 74,657 |  |

### Heat-shrink 2:1 polyolefin assortment 1.5-6.5 mm

- **Defined by:** UL 224 polyolefin 2:1
- **Quantity:** 1
- **Budget option** (optional, see 'Budget build'): Qualtek Q2-F 2:1 flexible polyolefin, black, five single-size refill packs of 6 in pieces: 3/64 x 40, 1/16 x 36, 3/32 x 32, 3/16 x 24 and 1/4 x 20 (Q2-F-RK1-...-01-6IN): from the sleeve over a 28 AWG core to the one over a butt splice

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/7496K21) | 7496K21 | 45-piece assortment |  | 2026-11-29 | $43.36 each | not confirmed | black, 1.3-19 mm before shrinking |
| budget | [Digi-Key](https://www.digikey.com/en/products/detail/qualtek/Q2-F-RK1-3-64-01-6IN-40/1692266) | Q2F2-KIT-ND + Q2F3-KIT-ND + Q2F4-KIT-ND + Q2F6-KIT-ND + Q2F7-KIT-ND | set of five refill packs |  | 2026-12-01 | $1.80 + $1.73 + $2.06 + $1.98 + $1.61 | 181, 164, 71, 66, 134 |  |

### Heat-shrink 2:1 polyolefin, white, 3/16 in (labels)

- **Defined by:** SAE AMS-DTL-23053/5 class 1 polyolefin 2:1, 3/16 in, white
- **Quantity:** 1 x 4 ft

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/7856K142) | 7856K142 | 4 ft length |  | 2026-11-29 | $4.19 each | not confirmed | order by 7856K142: 7856K264 is the colour family |

### Ring terminal #10 / M5, 22-18 AWG, red

- **Defined by:** Panduit PV18-10R (Panduit PV18-10R)
- **Quantity:** 1
- **Also accepted:** McMaster-Carr 7113K98: #10, 22-18 AWG, red vinyl

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=298-10080-ND) | 298-10080-ND | each |  | 2026-11-29 | $0.79 at 1 | 15,518 | PV18-10R-CY: -CY is the packaging |

### Cable tie nylon, 4 in (102 mm) x 0.10 in (2.5 mm), 18 lbf, black

- **Defined by:** MS3367-4 (SAE AS33671) nylon cable tie, 4 in x 0.10 in x 0.04 in, 18 lbf
- **Quantity:** 90 (58 tie points); 1 x pack of 100
- **Also accepted:** Panduit PLT1M-C0: 100 x 2.5, 18 lb, the tie the saddles' slots are drawn round

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/7130K52) | 7130K52 | pack of 100 | 1 x pack of 100 | 2026-11-30 | $3.59 per pack of 100 | not confirmed | UV resistant, UL 62275 Type 21 |

### Cable tie nylon 6.6, 290 x 3.6 mm

- **Defined by:** Panduit PLT3I-C0 (Panduit PLT3I-C0)
- **Quantity:** 2
- **Also accepted:** McMaster-Carr 7130K727: 356 x 3.56 x 1.27, black, 40 lbf
- **Note:** Two strap the TB6600 down through its four arches.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=298-1052-ND) | 298-1052-ND | each |  | 2026-11-29 | $0.66 at 1, $0.568 at 100 | 10,336 |  |

Check:
- tie width 3.5-3.7 mm: the arches' tunnel takes the widest (at least 3.7; modelled as TIE_TUNNEL[0]): before ordering. The listing. Outside it: Buy the part by another listing.

## Fasteners

### M2 x 16 socket head, 12.9 black

- **Defined by:** ISO 4762 M2 x 16
- **Quantity:** 8; 1 x pack of 100

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/91290A047) | 91290A047 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $14.20 per pack of 100 | not confirmed |  |

### M3 x 6 socket head, 12.9 black

- **Defined by:** ISO 4762 M3 x 6
- **Quantity:** 4; 1 x pack of 100
- **Budget option** (optional, see 'Budget build'): ISO 4762 M3 x 6 made from an M3 x 8 out of the pack this build buys anyway, cut to 6 (it is fully threaded, so the cut leaves thread to the head)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/91290A111) | 91290A111 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $11.59 per pack of 100 | not confirmed |  |

### M3 x 8 socket head, 12.9 black

- **Defined by:** ISO 4762 M3 x 8
- **Quantity:** 16; 1 x pack of 100

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/91290A400) | 91290A400 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $6.48 per pack of 100 | not confirmed | fully threaded: ISO 4762 M3 runs 18 of thread, more than its length |

### M3 x 10 socket head, 12.9 black

- **Defined by:** ISO 4762 M3 x 10
- **Quantity:** 19; 1 x pack of 100

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/91290A115) | 91290A115 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $13.23 per pack of 100 | not confirmed |  |

### M3 x 12 socket head, 12.9 black

- **Defined by:** ISO 4762 M3 x 12
- **Quantity:** 29; 1 x pack of 100

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/91290A500) | 91290A500 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $5.87 per pack of 100 | not confirmed |  |

Check:
- rail counterbore under 4.0 deep: use M3 x 14 on the rail (at least 4; modelled as RAIL_CBORE[1]): on arrival. Depth gauge on the rail. Outside it: Shallower: use M3 x 14 on the rail (McMaster-Carr 91290A600).

### M3 x 16 socket head, 12.9 black

- **Defined by:** ISO 4762 M3 x 16
- **Quantity:** 4; 1 x pack of 100

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/91290A120) | 91290A120 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $12.22 per pack of 100 | not confirmed |  |

### M3 x 25 socket head, 12.9 black

- **Defined by:** ISO 4762 M3 x 25
- **Quantity:** 1; 1 x pack of 100

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/91290A125) | 91290A125 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $17.78 per pack of 100 | not confirmed | 18 mm of thread: the lug and the floor put 9.35 between head and nut, so it reaches |

### M3 x 45 socket head, 12.9 black

- **Defined by:** ISO 4762 M3 x 45
- **Quantity:** 4; 1 x pack of 25
- **Note:** Any thread length.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/91290A079) | 91290A079 | pack of 25 | 1 x pack of 25 | 2026-11-29 | $3.96 per pack of 25 | not confirmed | 18 mm of thread: the tie nut sits in its last 3.4 |

### Dowel pin 3 m6 x 32, hardened, black

- **Defined by:** DIN 6325 / ISO 8734 3 m6 x 32, black oxide
- **Quantity:** 4; 1 x pack of 25
- **Note:** McMaster lists no black-oxide 3 x 32 (2026-11-29): buy the bright ones and blacken them.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/91595A138) | 91595A138 | pack of 25 | 1 x pack of 25 | 2026-11-29 | $12.05 per pack of 25 | not confirmed | 52100 steel, HRC 52, bright |

Check:
- black: blacken a bright pin before it is pressed in (degrease, then cold blue: the black paint record's named alternative for bare steel) (one of black): on arrival. Look: no bright steel at the jaw faces. Outside it: Bright: cold-blue it before pressing it in.

Not this: DIN 7 soft dowel.

### M4 x 16 socket head, 12.9 black

- **Defined by:** ISO 4762 M4 x 16
- **Quantity:** 6; 1 x pack of 100

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/91290A154) | 91290A154 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $13.72 per pack of 100 | not confirmed |  |

### M5 x 16 flanged button head, black

- **Defined by:** ISO 7380-2 M5 x 16
- **Quantity:** 10; 1 x pack of 25

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/92137A420) | 92137A420 | pack of 25 | 1 x pack of 25 | 2026-11-29 | $10.24 per pack of 25 | delivers in 1-3 weeks | class 10.9, flange 11.8, head 8.8 x 2.75 |

Check:
- flange diameter over the bracket's 8.3 hole (11.1 to 11.8; modelled as FLANGE_HEAD[M5][0]): on arrival. Calipers. Outside it: A smaller flange sinks into the bracket's hole: add an M5 washer; a larger one: use the ISO 7380-2 screw.

### M5 x 16 socket head, 12.9 black

- **Defined by:** ISO 4762 M5 x 16
- **Quantity:** 29; 1 x pack of 100

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/91290A232) | 91290A232 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $17.27 per pack of 100 | not confirmed |  |

### M5 x 16 countersunk, 10.9 black

- **Defined by:** ISO 10642 M5 x 16
- **Quantity:** 10; 1 x pack of 100
- **Budget option** (optional, see 'Budget build'): ISO 10642 M5 x 16 made from an M5 x 25 countersunk out of the pack this build buys anyway, cut to 16 (it is fully threaded, so the cut leaves thread to the head)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/91294A212) | 91294A212 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $10.56 per pack of 100 | not confirmed | head 10 x 2.8 |

### M5 x 25 countersunk, 10.9 black

- **Defined by:** ISO 10642 M5 x 25
- **Quantity:** 8; 1 x pack of 100

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/91294A216) | 91294A216 | pack of 100 | 1 x pack of 100 | 2026-12-01 | $12.47 per pack of 100 | delivers tomorrow | head 10 x 2.8; fully threaded (McMaster's page) |

### M6 x 30 hex head, fully threaded, 8.8

- **Defined by:** ISO 4017 M6 x 30
- **Quantity:** 2; 1 x pack of 50
- **Note:** Paint the zinc black.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/91280A338) | 91280A338 | pack of 50 | 1 x pack of 50 | 2026-11-29 | $10.87 per pack of 50 | not confirmed | zinc-plated, 10 AF x 4 |

Check:
- fully threaded (one of full thread): before ordering. The listing. Outside it: Buy the part by another listing.

## Nuts and washers

### M2 hex nut, black

- **Defined by:** ISO 4032 / DIN 934 M2
- **Quantity:** 8; 1 x pack of 50
- **Note:** Paint the zinc ones black.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/90593A024) | 90593A024 | pack of 50 | 1 x pack of 50 | 2026-11-29 | $7.35 per pack of 50 | not confirmed |  |

### M3 hex nut

- **Defined by:** ISO 4032 M3
- **Quantity:** 42; 1 x pack of 100
- **Note:** Black-oxide 90593A001 for the four tie nuts that show.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/90591A250) | 90591A250 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $3.06 per pack of 100 | not confirmed |  |

Check:
- across flats (ISO 4032: 5.32 to 5.5) (5.32 to 5.5; modelled as NUT_AF[M3]): on arrival. Calipers on three. Outside it: Larger than 5.5: it does not enter its pockets; use nuts from another batch.

### M4 hex nut

- **Defined by:** ISO 4032 M4
- **Quantity:** 4; 1 x pack of 100

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/90591A255) | 90591A255 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $3.39 per pack of 100 | not confirmed |  |

### M5 hex nut (the foot screws)

- **Defined by:** ISO 4032 / DIN 934 M5
- **Quantity:** 4; 1 x pack of 100

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/90591A260) | 90591A260 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $3.88 per pack of 100 | not confirmed |  |

### M6 hex nut

- **Defined by:** ISO 4032 / DIN 934 M6
- **Quantity:** 2; 1 x pack of 100

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/90591A151) | 90591A151 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $3.42 per pack of 100 | not confirmed |  |

### M6 thin square nut 10 x 3.2

- **Defined by:** DIN 562 M6
- **Quantity:** 2; 1 x pack of 100

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/97259A104) | 97259A104 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $18.40 per pack of 100 | not confirmed | class 04 steel, zinc |

Check:
- across flats (9.64 to 10; modelled as KNOB_NUT_AF): on arrival. Calipers. Outside it: Larger: file two flats; smaller: it turns in its trap, use a DIN 562 nut.
- thickness (2.9 to 3.2; modelled as KNOB_NUT_H): on arrival. Calipers. Outside it: Thicker: it does not enter the knob's slit; use a DIN 562 nut.

Not this: DIN 557 square nut.

### M5 washer 5.3 x 10 x 1.0

- **Defined by:** ISO 7089 M5
- **Quantity:** 12; 1 x pack of 100

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/91166A240) | 91166A240 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $3.09 per pack of 100 | not confirmed |  |

### M3 washer 3.2 x 7 x 0.5

- **Defined by:** ISO 7089 M3
- **Quantity:** 10; 1 x pack of 100

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/91166A210) | 91166A210 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $2.97 per pack of 100 | not confirmed | zinc; black-oxide 98269A420 for the eight under the tie heads that show |

Check:
- thickness, as listed (the grip's 0.9 slit takes up to 0.6; a 0.8 does not enter it) (0.4 to 0.6): before ordering. The listing. Outside it: Buy the part by another listing.

### M3 washer 9 x 0.8 (DIN rail screws)

- **Defined by:** ISO 7093-1 M3
- **Quantity:** 2; 1 x pack of 100

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/91116A120) | 91116A120 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $4.81 per pack of 100 | not confirmed | 18-8 stainless, DIN 9021, 3.2 x 9.0, 0.7-0.9 thick |

Check:
- thickness (0.7 to 0.9): on arrival. Calipers. Outside it: Thinner: add a second; thicker: the screw's tip is 0.1 short per 0.1 over, still inside its nut up to 1.2.

### M5 serrated washer

- **Defined by:** DIN 6797 J M5
- **Quantity:** 1; 1 x pack of 100

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/93925A420) | 93925A420 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $4.38 per pack of 100 | not confirmed | zinc: it bonds the frame better than black oxide |

## Workshop

### PETG 1.75 mm, charcoal, one maker and colour

- **Defined by:** PETG 1.75 mm filament (Prusa Research Prusament PETG Anthracite Grey)
- **Quantity:** 3 x 1 kg in one order
- **Bought elsewhere.** McMaster sells no grey PETG (static-dissipative black 3667N11, carbon-filled 3462N1 and clear); Digi-Key's Fabru PUREFIL anthracite (4301-100899-ND) shows 0 stock and takes no backorders (2026-11-29). The builder prints the parts: any charcoal PETG will do, no model dimension depends on it.
- **Note:** One order: shades differ between batches.
- **Budget option** (optional, see 'Budget build'): PETG 1.75 mm, 1 kg spools, grey, all three from one maker, colour and order: Zyltech High Speed High Flow PETG, Gray

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Prusa Research shop](https://www.prusa3d.com/product/prusament-petg-anthracite-grey-1kg/) | Prusament PETG Anthracite Grey 1kg | 1 kg spool |  | 2026-11-30 | $23.99 each (a sale; regular $29.99) | in stock | US shipping; preparation 4-7 business days |
| second seller | [Amazon](https://www.amazon.com/s?k=Prusament+PETG+Anthracite+Grey+1kg) | search "Prusament PETG Anthracite Grey 1kg" | each |  | a search, not opened |  | not confirmed |  |
| budget | [Zyltech](https://www.zyltech.com/high-speed-high-flow-petg-3d-printer-filament-1-75mm-1-kg-2-2-lbs/) | FMT-PETG-HF-GRY | 1 kg spool |  | 2026-11-30 | $16.95 each, $16.41 each for 3 | in stock | choose Gray; Zyltech does not say how dark its grey is |

### PETG 1.75 mm, light grey

- **Defined by:** PETG 1.75 mm filament (Prusa Research Prusament PETG Urban Grey)
- **Quantity:** 1 x 1 kg
- **Bought elsewhere.** McMaster sells no grey PETG; Digi-Key's Fabru PUREFIL light grey (4301-102025-ND) shows 0 stock and takes no backorders (2026-11-29). Any light grey PETG will do.
- **Budget option** (optional, see 'Budget build'): no light grey: the two knobs and the drip tray are printed in charcoal, from the charcoal spools

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Prusa Research shop](https://www.prusa3d.com/product/prusament-petg-urban-grey-1kg/) | Prusament PETG Urban Grey 1kg | 1 kg spool |  | 2026-11-30 | $23.99 each (a sale; regular $29.99) | in stock | US shipping; preparation 4-7 business days |
| second seller | [Amazon](https://www.amazon.com/s?k=Prusament+PETG+Urban+Grey+1kg) | search "Prusament PETG Urban Grey 1kg" | each |  | a search, not opened |  | not confirmed |  |

### Medium threadlocker, Loctite 243, 10 ml

- **Defined by:** Henkel Loctite 243, item 1329837 (Henkel 1329837)
- **Quantity:** 1
- **Note:** Steel on steel only: it cracks PETG.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/91458A115) | 91458A115 | 10 ml bottle |  | 2026-11-29 | $18.42 each | not confirmed |  |

### Matte black spray enamel

- **Defined by:** matte black alkyd enamel, aerosol
- **Quantity:** 1
- **Note:** Cold blue (Birchwood Casey Perma Blue) in its place works only on bare steel.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/7719T11) | 7719T11 | 12 oz can |  | 2026-11-29 | $9.50 each | not confirmed | choose Black (Flat) on the page |

### 3.1 mm HSS jobber drill

- **Defined by:** DIN 338 HSS 3.1 mm
- **Quantity:** 1
- **Also accepted:** Hoffmann Group 114150 3,1: HSS jobber drill 3.10 mm; the listing does not name DIN 338
- **Note:** Turn by hand in PETG.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/2958A62) | 2958A62 | each |  | 2026-11-29 | $2.87 each | not confirmed | black oxide, 65 long |

### 3.0 mm HSS jobber drill

- **Defined by:** DIN 338 HSS 3.0 mm
- **Quantity:** 1
- **Also accepted:** Hoffmann Group 114004 3: HSS jobber drill 3.00 mm; the listing does not name DIN 338
- **Note:** Turn by hand in PETG.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/2951A129) | 2951A129 | each |  | 2026-11-29 | $1.76 each | not confirmed | uncoated, 70 long |

### Hand crimper for open-barrel contacts, 20-32 AWG (Engineer PA-09)

- **Defined by:** Engineer PA-09, sold as Adafruit 350 (Engineer PA-09)
- **Quantity:** 1
- **Note:** The Micro-Fit, SL and 2.54 mm contacts: the wire barrel first, then the insulation barrel.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=1528-350-ND) | 1528-350-ND | each |  | 2026-12-01 | $62.44 each | 201 | Adafruit 350: 'TOOL HAND CRIMPER 20-32AWG', no ratchet |

### Crimper for insulated terminals and butt splices, 22-10 AWG, with wire cutter

- **Defined by:** McMaster-Carr 7289K1 terminal and splice crimper, 22-10 AWG insulated and noninsulated, 9-1/2 in
- **Drawing:** https://www.mcmaster.com/7289K1 (read 2026-12-01)
- **Quantity:** 1
- **Note:** The quick-connects, the butt splices and the frame bond's ring terminal.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/7289K1) | 7289K1 | each |  | 2026-12-01 | $30.73 each | not confirmed |  |

### Crimper for wire ferrules, 24-14 AWG

- **Defined by:** McMaster-Carr 5378N11 wire ferrule crimper, 24-14 AWG insulated and noninsulated ferrules on stranded wire, trapezoid crimp, fixed slots, no ratchet, 5-3/4 in
- **Drawing:** https://www.mcmaster.com/5378N11 (read 2026-12-04)
- **Quantity:** 1
- **Note:** The smallest ferrule is 0.25 mm2 (24 AWG), the bottom of its range: pull-test each.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/5378N11) | 5378N11 | each |  | 2026-12-04 | $43.24 each | not confirmed |  |

### IEC C13 to NEMA 5-15P mains cord, 18 AWG, UL

- **Defined by:** IEC 60320 C13 / NEMA 5-15P cord set, 18 AWG (Qualtek 312007-01)
- **Quantity:** 1
- **Note:** The brick has a C14 inlet and comes without a cord.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=Q102-ND) | Q102-ND | each |  | 2026-11-29 | $7.14 each | 4,532 | Qualtek 312007-01, 2 m |

### USB A to USB-C data cable (CTRL)

- **Defined by:** USB 2.0 A to C data cable (Adafruit 4474)
- **Quantity:** 1

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [Digi-Key](https://www.digikey.com/en/products/result?keywords=1528-4474-ND) | 1528-4474-ND | each |  | 2026-11-29 | $4.95 each | 846 | Adafruit 4474, 3 ft; read once, not re-read |

Check:
- plug body width (at most 15; modelled as USB_C_OPEN[0]): before ordering. The listing or calipers. Outside it: Buy the part by another listing.
- plug body thickness (at most 9; modelled as USB_C_OPEN[1]): before ordering. The listing or calipers. Outside it: Buy the part by another listing.

### USB A to Micro-B data cable, not charge-only (PROG)

- **Defined by:** USB 2.0 A to Micro-B data cable (Lynn USB-AMB-MM-03)
- **Quantity:** 1

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| seller | [McMaster-Carr](https://www.mcmaster.com/4974T171) | 4974T171 | each |  | 2026-11-29 | $2.54 each | in stock | Lynn USB-AMB-MM-03, 3 ft, data |

Check:
- plug body width (at most 10.6; modelled as USB_MICROB_PLUG[0]): before ordering. The listing or calipers. Outside it: Buy the part by another listing.
- plug body thickness (at most 8.5; modelled as USB_MICROB_PLUG[1]): before ordering. The listing or calipers. Outside it: Buy the part by another listing.

Not this: charge-only Micro-B cable.

## Budget build

Optional, part by part. The reference part above is what the model is drawn and checked against; a budget option is a cheaper part for a builder who does not need what the reference part gives, held to the reference part's checks and its own. Take any of them, all or none. Each is bought from one seller: McMaster-Carr, Digi-Key or one of the other shops in the budget list (Zyltech, AutomationDirect, RobotShop); some buy nothing, a screw cut from a longer one or a part printed in the other colour; the safety-path parts keep their listing. The build's options come first: their savings add to the difference between the two builds' totals. The workshop's follow: a cheaper choice within the workshop, like it optional, in neither build's total and in no order list.

### The build's budget options

| Part | Reference | Budget | Saves |
|---|---|---|---|
| T-nut, slot 8, 40 series, M5, hammer-head, 3 mm boss | Digi-Key 4876-13116-ND $51.20 | McMaster-Carr 6000N212 $30.87 | $20.33 |
| T-nut, slot 8, M5, short roll-in with spring leaf | Digi-Key 4876-13091-ND $53.01 | McMaster-Carr 6000N212, and 5 of the reference part $27.67 | $25.34 |
| Inside corner bracket, 40 series, 2 hole, black | Digi-Key 4876-40-4302-BLACK-ND $43.45 | Digi-Key 4876-40-4302-ND $28.65 | $14.80 |
| MGN12 rail with one MGN12H long block, preload Z1, rail 635 cut to 600 | Digi-Key 4433-MGN-12-H-Z1-HM-ND + 4433-MGN-R12-R635-HM-ND $324.00 | Zyltech HW-MGN12 $62.45 | $261.55 |
| Aluminium beam coupling 5 x 6 mm, set screws, 16-26 mm diameter, 20-28 mm long | McMaster-Carr 4147N156 $61.47 | RobotShop RB-Sct-1161 $6.99 | $54.48 |
| Schneider XB5AS8445 E-stop, 40 mm red, turn to release, 1 NO + 1 NC | Digi-Key 4008-XB5AS8445-ND $121.28 | AutomationDirect AR22V0R-01R + AR9B290 $33.75 | $87.53 |
| Schneider XB5AA61 blue push button, 1 NO (RESET) | Digi-Key 4008-XB5AA61-ND $28.30 | AutomationDirect AR22F0R-10SZA $12.50 | $15.80 |
| Hook-up wire UL1007 22 AWG stranded, red and black | McMaster-Carr 8054T13 $7.82 | Digi-Key 1528-3068-ND + 1528-1753-ND $5.90 | $1.92 |
| Hook-up wire UL1007 18 AWG stranded, red, black, green | McMaster-Carr 8054T15 $18.72 | McMaster-Carr 8054T15 $12.48 | $6.24 |
| Heat-shrink 2:1 polyolefin assortment 1.5-6.5 mm | McMaster-Carr 7496K21 $43.36 | Digi-Key Q2F2-KIT-ND + Q2F3-KIT-ND + Q2F4-KIT-ND + Q2F6-KIT-ND + Q2F7-KIT-ND $9.18 | $34.18 |
| M3 x 6 socket head, 12.9 black | McMaster-Carr 91290A111 $11.59 | cut from the ISO 4762 M3 x 8 $0.00 | $11.59 |
| M5 x 16 countersunk, 10.9 black | McMaster-Carr 91294A212 $10.56 | cut from the ISO 10642 M5 x 25 $0.00 | $10.56 |
| **Every one taken** | | | **$544.32** |

### The workshop's budget options

| Part | Reference | Budget | Saves |
|---|---|---|---|
| PETG 1.75 mm, charcoal, one maker and colour | Prusa Research shop $71.97 | Zyltech FMT-PETG-HF-GRY $49.23 | $22.74 |
| PETG 1.75 mm, light grey | Prusa Research shop $23.99 | nothing bought $0.00 | $23.99 |
| **Every one taken** | | | **$46.73** |

### T-nut, slot 8, 40 series, M5, hammer-head, 3 mm boss

- **Budget part:** McMaster-Carr 6000N212 drop-in hammer nut, M5, for 40 mm rail (its drawing: 16 x 7.7 head, 4.5 under it, a 3 mm boss, 7.5 overall; serrated)
- **Gives up:** 80/20's own nut: the serrations bite the slot's lip, and the 0.2 thinner head leaves a little more thread in the slot than the model counts.
- **Not for:** A builder who wants every nut the model is drawn round.

Its own checks, besides the reference part's:
- one turns under the hooks of a scrap of the profile and pulls up tight on an M5 x 16 (one of turns and pulls up): on arrival. Fit one before using the rest. Outside it: It will not turn or rides up on a hook: use the 80/20 13116.

### T-nut, slot 8, M5, short roll-in with spring leaf

- **Budget part:** McMaster-Carr 6000N212 drop-in hammer nut (the hammer nut's budget part) at the thirteen roll-in sites a hammer nut drops into and turns in (tools/accesscheck.py, check (e)): the trays' twelve frame screws and the frame bond. The four switch brackets (lower ESD, lower soft, upper soft, upper ESD) keep the 80/20 13091: turned, a hammer nut there lies across a switch lead in the slot at a height the bracket can be set to
- **Gives up:** The spring leaf that holds a roll-in nut where the ruler set it until its screw catches, at the thirteen blind tray and frame-bond sites.
- **Not for:** A builder who has not fit-tested one under a tray.

Its own checks, besides the reference part's:
- under one tray, before the rest: dropped in, turned under the hooks and left at its mark, it is still there when the tray goes on and its screw catches (one of stays at its mark): on arrival. Fit-test one at a front tray's beam screw. Outside it: It slides off its mark: use the 80/20 13091 at the tray and frame-bond sites.

### Inside corner bracket, 40 series, 2 hole, black

- **Budget part:** 80/20 40-4302, the standard finish: the same drawing as 40-4302-BLACK
- **Gives up:** The black finish on the two brackets that show down the lids' cut-outs.
- **Not for:** A builder who will not paint the two brackets that show.

Its own checks, besides the reference part's:
- the two brackets that show down the lids' cut-outs are black (one of black): after assembly. Look down the lids' cut-outs. Outside it: A bright one shows: take it off, degrease it and spray it with the matte black enamel (paint_black).

### MGN12 rail with one MGN12H long block, preload Z1, rail 635 cut to 600

- **Budget part:** MGN12 rail and one MGN12H long block built to HIWIN's MGN12 catalogue dimensions (rail 12 x 8, M3 on a 25 pitch, counterbore 6 x 4.5; block 27 wide, 13 high, 4 x M3 on 20 x 20, 45 long as Zyltech states it, within the record's 44.0 to 52.0); no maker's drawing
- **Gives up:** The preload and accuracy class, published load and life ratings, a maker's traceable drawing, and blocks that rock alike: a generic block can fail the 0.010 rock check.
- **Not for:** A builder who wants the stated alignment and stiffness without sorting parts, or who has no dial indicator.

Its own checks, besides the reference part's:
- rail width (no seller states it; the rail jig's channel is 12.05) (11.95 to 12.05; modelled as RAIL_W): on arrival. Calipers at three places along the rail. Outside it: Narrower it rattles in the jig, wider it binds: return it.
- rail length as cut from the 1000 mm rail, its end holes the same distance from each end (one of 595, 600): on arrival, after the cut. Keep 24 holes and mark each cut 12.5 past the last hole kept at that end (not the 635 rail's marks); cut with an abrasive disc, the block off and the rail cooled, and stone the cut ends. Outside it: A cut off its mark: cut again at 10 past the end holes, to 595.
- the block's steel body between its plastic end caps (the plate's 30 mm lip land bears on it, 1 mm in from each end) (at least 32): on arrival. Calipers along the block's side. Outside it: Shorter: the land meets an end cap, not steel: return it.
- the block runs the whole rail by hand with no gritty spot, and no ball falls out (one of smooth): on arrival. Slide it end to end; keep it on the rail. Outside it: Gritty or losing balls: return it.

### Aluminium beam coupling 5 x 6 mm, set screws, 16-26 mm diameter, 20-28 mm long

- **Budget part:** ServoCity / goBILDA 4002-0005-0006 flexible clamping shaft coupler, 5 mm to 6 mm bores, clear anodised aluminium, clamp screws and a set screw (no seller states its diameter or length)
- **Gives up:** A published diameter and length: the record's two arrival checks are the only proof it fits the pod.
- **Not for:** A builder who cannot return a part that fails its arrival checks.

Its own checks, besides the reference part's:
- each clamp grips 6 mm or more of its shaft, the shafts' ends clear of each other (at least 6): on arrival. Slide it onto both shafts on the bench and look through its slot. Outside it: Less: use the McMaster-Carr 4147N156.

### Schneider XB5AS8445 E-stop, 40 mm red, turn to release, 1 NO + 1 NC

- **Budget part:** Fuji Electric AR22V0R-01R (22 mm emergency stop, twist to release, 40 mm red mushroom, 1 NC, plastic base and bezel) with a Fuji AR9B290 1 NO contact block snapped on beside the NC in the first tier. Fuji's drawing: fixing hole 22.3 with a 3.2 key notch 24.1 across (the bevel's 22.5 cut, 3.2 key and 24.1 flat), panel 1-6, body 30 x 44 behind the panel, 40 deep with one tier of blocks (60 with two), head 31 proud of the panel
- **Gives up:** Schneider's metal XB5 build and look; the head stands 31 proud of the panel, not 39.5.
- **Not for:** A builder whose machine must carry the named Schneider device, or who cannot wait for the backorder.
- **Listing it keeps:** UL Listed E44592, CSA LR20479; UL 508, CSA C22.2 No 14, EN 60947-5-1; every NC contact positive opening; AC-15 24 V 6 A, DC-13 24 V 1 A (AutomationDirect's Fuji 22 mm E-stop sheet)

Its own checks, besides the reference part's:
- the NO block sits beside the NC block in the first tier (two tiers stand 60 behind the panel) (one of one tier): on arrival. Snap the AR9B290 on beside the AR22V0R's own NC block. Outside it: It only fits behind the NC: return the block; the E-stop's NO is the firmware's sense, so order the Schneider XB5AS8445.
- body behind the panel, along its terminal row (Fuji's drawing: 44) (at most 44): on arrival. Calipers. Outside it: Longer: it meets the bay's floor; return it, or use the XB5AS8445.
- the yellow ZBY9101 legend lies under the locking nut in front of the panel, clamped all round (one of clamped): on arrival. Fit the E-stop with the legend through the bevel. Outside it: The nut does not cover its bore: use Fuji's own legend plate, AutomationDirect AR9P719-5A (yellow, 'EMERGENCY STOP', $10.50; its diameter is not published: hold it to the legend's checks).
- the UL mark on the body and on the contact block (one of UL): on arrival. Look. Outside it: No mark: return it.
- pressed, the motor's power drops and the E-stop sense (J13) reads pressed; released, the motor stays unpowered until RESET (one of latches): after assembly. Press the E-stop with the motor holding; read J13 in the app; twist to release; try to jog; press RESET; jog again. Outside it: The motor runs before RESET, or J13 does not change: switch off at the rocker and check the blocks' wiring against the relay chain.

### Schneider XB5AA61 blue push button, 1 NO (RESET)

- **Budget part:** Fuji Electric AR22F0R-10SZA (22 mm flush momentary push button, 1 NO, blue, metal bezel: AutomationDirect titles it '30mm head' and its drawing reads 32.0; fixing hole 22.3 +0.4/0, panel 1-6 mm)
- **Gives up:** Schneider's XB5 build and look beside the E-stop; the Fuji's blue is lighter, and its head stands 12 proud of the panel (the XB5's 9).
- **Not for:** A builder wiring RESET into a certified safety-relay reset circuit that names its device.
- **Listing it keeps:** UL Listed E44592, CSA LR20479; UL 508, CSA C22.2 No 14, EN 60947-5-1 (AutomationDirect's Fuji sheet)

Its own checks, besides the reference part's:
- bezel diameter on the panel (the re-arm label begins 16.25 from the button's axis) (at most 32): on arrival. Calipers. Outside it: Larger: it covers the debossed re-arm label; return it, or use the XB5AA61.
- body behind the panel, across its terminal screws (Fuji's drawing: 32) (at most 32): on arrival. Calipers. Outside it: Wider: it meets the bay's wall; return it, or use the XB5AA61.
- body behind the panel, along its terminal row (Fuji's drawing: 44) (at most 44): on arrival. Calipers. Outside it: Longer: it meets the bay's floor; return it, or use the XB5AA61.
- the UL mark on the body or the contact block (one of UL): on arrival. Look. Outside it: No mark: return it.
- after the E-stop is pressed and released, the motor stays unpowered until RESET is pressed (a RESET stuck closed would defeat K1's latch) (one of stays off): after assembly. Press and release the E-stop; try to jog; press RESET; jog again. Outside it: The motor runs before RESET: switch off at the rocker and replace the button.

### Hook-up wire UL1007 22 AWG stranded, red and black

- **Budget part:** Adafruit 3068 (red) and 2976 (black) 22 AWG stranded hook-up wire, 25 ft spools: UL AWM 1007, 300 V, 80 C, 1.6 OD (Adafruit's page)
- **Gives up:** McMaster's next-day stock: Digi-Key holds four red spools.
- **Not for:** A builder who cannot wait 18 weeks if the red is gone.

Its own checks, besides the reference part's:

### Hook-up wire UL1007 18 AWG stranded, red, black, green

- **Budget part:** the same wire in red and black only: the frame bond (W13) in black, marked by its ID flag
- **Gives up:** The green that marks the frame bond apart from the 0 V cores.
- **Not for:** A builder who wants the bond told apart by colour.

Its own checks, besides the reference part's:

### Heat-shrink 2:1 polyolefin assortment 1.5-6.5 mm

- **Budget part:** Qualtek Q2-F 2:1 flexible polyolefin, black, five single-size refill packs of 6 in pieces: 3/64 x 40, 1/16 x 36, 3/32 x 32, 3/16 x 24 and 1/4 x 20 (Q2-F-RK1-...-01-6IN): from the sleeve over a 28 AWG core to the one over a butt splice
- **Gives up:** The sizes over 1/4 in, which nothing in the harness takes, and a stated UL listing (the pages give none).
- **Not for:** A builder who wants the larger sizes for other work.

Its own checks, besides the reference part's:

### M3 x 6 socket head, 12.9 black

- **Budget part:** ISO 4762 M3 x 6 made from an M3 x 8 out of the pack this build buys anyway, cut to 6 (it is fully threaded, so the cut leaves thread to the head)
- **Gives up:** A factory tip: the cut tip is bright and needs chasing.
- **Not for:** A builder without a hacksaw, a file and a spare nut.

Its own checks, besides the reference part's:
- length after the cut, under the head (5.8 to 6): on arrival. Run a nut on past the mark, saw, file the end square, break its edge and run the nut off to chase the thread; calipers. Outside it: Shorter: cut another.

### M5 x 16 countersunk, 10.9 black

- **Budget part:** ISO 10642 M5 x 16 made from an M5 x 25 countersunk out of the pack this build buys anyway, cut to 16 (it is fully threaded, so the cut leaves thread to the head)
- **Gives up:** A factory tip: the cut tip is bright and needs chasing.
- **Not for:** A builder without a hacksaw, a file and a spare nut.

Its own checks, besides the reference part's:
- length after the cut, from the top of the head (15.8 to 16): on arrival. Run a nut on past the mark, saw, file the end square, break its edge and run the nut off to chase the thread; calipers. Outside it: Shorter: cut another.

### PETG 1.75 mm, charcoal, one maker and colour

- **Budget part:** PETG 1.75 mm, 1 kg spools, grey, all three from one maker, colour and order: Zyltech High Speed High Flow PETG, Gray
- **Gives up:** The charcoal of the reference print (Zyltech's grey is not stated as dark) and Prusament's published tolerances and batch traceability.
- **Not for:** A builder reprinting single parts to match a frame printed in Prusament Anthracite Grey.

Its own checks, besides the reference part's:
- the rail jig printed first, against its drawn sizes (-0.2 to 0.2): on arrival. Dry the spool, print the rail jig and measure its channel with calipers. Outside it: Out by more: recalibrate flow and shrinkage for this filament and print the jig again.

### PETG 1.75 mm, light grey

- **Budget part:** no light grey: the two knobs and the drip tray are printed in charcoal, from the charcoal spools
- **Gives up:** Requirement 33's second colour: the knobs and the drip tray no longer stand out from the body.
- **Not for:** A builder who wants the machine to look as the renders do.

Its own checks, besides the reference part's:
- the charcoal order covers the light grey parts as well (about 2.4 kg of prints in all) (one of covers): before ordering. The print list's grams (viewer data) against the spools. Outside it: Buy one more spool of the charcoal in the same order.

### Order lists, every budget option taken

Grouped by shop; a budget part is marked. Without a budget option its line moves back to the reference part's seller. A budget option that buys nothing has no line, and the workshop is in none of the lists.

#### McMaster-Carr: 33 lines, $374.68 priced

| What | Seller | Part number | Order | Line |
|---|---|---|---|---|
| Budget option for: T-nut, slot 8, 40 series, M5, hammer-head, 3 mm boss | McMaster-Carr | 6000N212 | 9 x pack of 4 | $30.87 |
| Budget option for: T-nut, slot 8, M5, short roll-in with spring leaf | McMaster-Carr | 6000N212 | 4 x pack of 4 | $13.72 |
| 1018 cold-finished steel flat 5/8 x 1-1/2 in, 2 ft | McMaster-Carr | 8910K728 | 1 x 2 ft bar | $38.32 |
| T-slot cover strip, black, push-in, for the 40 mm 8 mm slot | McMaster-Carr | 5537T25 | 2 x 6 ft strip | $7.60 |
| GT2 (2GT) open belt, 2 mm pitch, 6 mm wide, fibreglass cord, 2,000 mm | McMaster-Carr | 3682N1 | 1 x 2,000 mm length | $15.08 |
| 5 mm ground shaft, slip fit in a 625 bearing, 50 mm, cut to 43 mm | McMaster-Carr | 1327K509 | 1 | $4.72 |
| Hook-up wire 24 AWG 7/32 stranded, thin insulation, at most 1.30 mm over the insulation, four colours | McMaster-Carr | 6450T23 | 4 x 25 ft length | $39.00 |
| Budget option for: Hook-up wire UL1007 18 AWG stranded, red, black, green | McMaster-Carr | 8054T15 | 2 x 25 ft spool | $12.48 |
| Heat-shrink 2:1 polyolefin, white, 3/16 in (labels) | McMaster-Carr | 7856K142 | 1 x 4 ft length | $4.19 |
| Cable tie nylon, 4 in (102 mm) x 0.10 in (2.5 mm), 18 lbf, black | McMaster-Carr | 7130K52 | 1 x pack of 100 | $3.59 |
| M2 x 16 socket head, 12.9 black | McMaster-Carr | 91290A047 | 1 x pack of 100 | $14.20 |
| M3 x 8 socket head, 12.9 black | McMaster-Carr | 91290A400 | 1 x pack of 100 | $6.48 |
| M3 x 10 socket head, 12.9 black | McMaster-Carr | 91290A115 | 1 x pack of 100 | $13.23 |
| M3 x 12 socket head, 12.9 black | McMaster-Carr | 91290A500 | 1 x pack of 100 | $5.87 |
| M3 x 16 socket head, 12.9 black | McMaster-Carr | 91290A120 | 1 x pack of 100 | $12.22 |
| M3 x 25 socket head, 12.9 black | McMaster-Carr | 91290A125 | 1 x pack of 100 | $17.78 |
| M3 x 45 socket head, 12.9 black | McMaster-Carr | 91290A079 | 1 x pack of 25 | $3.96 |
| Dowel pin 3 m6 x 32, hardened, black | McMaster-Carr | 91595A138 | 1 x pack of 25 | $12.05 |
| M4 x 16 socket head, 12.9 black | McMaster-Carr | 91290A154 | 1 x pack of 100 | $13.72 |
| M5 x 16 flanged button head, black | McMaster-Carr | 92137A420 | 1 x pack of 25 | $10.24 |
| M5 x 16 socket head, 12.9 black | McMaster-Carr | 91290A232 | 1 x pack of 100 | $17.27 |
| M5 x 25 countersunk, 10.9 black | McMaster-Carr | 91294A216 | 1 x pack of 100 | $12.47 |
| M6 x 30 hex head, fully threaded, 8.8 | McMaster-Carr | 91280A338 | 1 x pack of 50 | $10.87 |
| M2 hex nut, black | McMaster-Carr | 90593A024 | 1 x pack of 50 | $7.35 |
| M3 hex nut | McMaster-Carr | 90591A250 | 1 x pack of 100 | $3.06 |
| M4 hex nut | McMaster-Carr | 90591A255 | 1 x pack of 100 | $3.39 |
| M5 hex nut (the foot screws) | McMaster-Carr | 90591A260 | 1 x pack of 100 | $3.88 |
| M6 hex nut | McMaster-Carr | 90591A151 | 1 x pack of 100 | $3.42 |
| M6 thin square nut 10 x 3.2 | McMaster-Carr | 97259A104 | 1 x pack of 100 | $18.40 |
| M5 washer 5.3 x 10 x 1.0 | McMaster-Carr | 91166A240 | 1 x pack of 100 | $3.09 |
| M3 washer 3.2 x 7 x 0.5 | McMaster-Carr | 91166A210 | 1 x pack of 100 | $2.97 |
| M3 washer 9 x 0.8 (DIN rail screws) | McMaster-Carr | 91116A120 | 1 x pack of 100 | $4.81 |
| M5 serrated washer | McMaster-Carr | 93925A420 | 1 x pack of 100 | $4.38 |

#### Digi-Key: 49 lines, $535.84 priced

| What | Seller | Part number | Order | Line |
|---|---|---|---|---|
| 40 x 40 slot-8 light profile, one centred slot per face, 80/20 40-4040-LITE | Digi-Key | 4876-40-4040-LITE-1M-ND | 2 x 1 m bar | $87.00 |
| T-nut, slot 8, M5, short roll-in with spring leaf, the reference part where the budget one cannot go | Digi-Key | 4876-13091-ND | 5 | $13.95 |
| Drop-in T-nut, slot 8, 15 and 40 series, M3, die-cast zinc | Digi-Key | 4876-13179-ND | 30 | $54.60 |
| Budget option for: Inside corner bracket, 40 series, 2 hole, black | Digi-Key | 4876-40-4302-ND | 5 | $28.65 |
| Bumper pad, 3M Bumpon SJ5744 black, 19.05 x 4.1 mm (on the printed feet) | Digi-Key | SJ5744-0-ND | 1 x sheet of 40 | $14.03 |
| GT2 (2GT) pulley, 20 teeth, 5 mm bore, 6 mm belt, two flanges, hub with set screws | Digi-Key | 1188-GT2-5T20-6MM-ND | 2 | $1.86 |
| 625ZZ bearing (5 x 16 x 5, two metal shields) | Digi-Key | 1188-BEARING-625ZZ-ND | 2 | $1.62 |
| Omron SS-01GL2 roller-lever microswitch, SPDT, solder terminals | Digi-Key | 39-SS-01GL2-ND | 4 | $18.88 |
| Bar load cell HT Sensor TAL220, 10 kg, 80 x 12.7 x 12.7 | Digi-Key | 1568-13329-ND | 1 | $15.10 |
| Parallax P2 Edge module P2-EC (plain; NOT the P2-EC32MB) | Digi-Key | 149-P2-EC-ND | 1 | $79.16 |
| TB6600 stepper driver module, DFRobot DRI0043 | Digi-Key | DRI0043-ND | 1 | $20.00 |
| Mean Well GST60A24-P1J, 24 V 60 W brick, LPS, 5.5 x 2.1 barrel plug | Digi-Key | 1866-2152-ND | 1 | $19.40 |
| Panel DC jack Same Sky PJ-005A, 2.0 mm pin, 5/16-32 bushing, with nut and washer | Digi-Key | CP-5-ND | 1 | $3.13 |
| Schneider ZBY9101 yellow 60 mm legend | Digi-Key | 4008-ZBY9101-ND | 1 | $3.00 |
| E-Switch RA1113112R rocker switch (power) | Digi-Key | EG5619-ND | 1 | $0.64 |
| Finder 38.52.7.024.0050 relay (K1) | Digi-Key | 2066-38.52.7.024.0050-ND | 1 | $24.69 |
| TS35 x 7.5 slotted DIN rail, 45 mm | Digi-Key | 277-1207639-ND | 1 x 250 mm length | $4.79 |
| Fuse terminal 5 x 20 for DIN rail, Phoenix UT 4-HESI (5X20), not LED | Digi-Key | 277-2034-ND | 2 | $11.66 |
| Fuse 5 x 20 mm T3.15A 250 V (F1) | Digi-Key | F1754-ND | 1 | $1.56 |
| Fuse 5 x 20 mm T2A 250 V (F2) | Digi-Key | F1746-ND | 1 | $1.56 |
| Resistor 2.2 ohm 3 W wirewound, non-flammable (inrush) | Digi-Key | 749-AC03000002208JAC00CT-ND | 1 | $1.02 |
| Resistor 2.2 kohm 0.6 W metal film | Digi-Key | BC4060CT-ND | 1 | $0.25 |
| DC-DC 24 to 5 V isolated regulated, 3 W SIP8 | Digi-Key | 1866-4802-ND | 1 | $8.25 |
| WAGO 221-413 lever connector | Digi-Key | 2946-221-413-ND | 8 | $6.08 |
| Adafruit 5335 CP2102N Friend, USB-C (CTRL) | Digi-Key | 1528-5335-ND | 1 | $5.95 |
| Parallax Prop Plug 32201 Rev E (Micro-B) (PROG) | Digi-Key | 32201-ND | 1 | $21.58 |
| Male/male jumper ribbon, 2.54 mm, 28 AWG, 300 mm (W12d: 4 ways) | Digi-Key | 1528-1965-ND | 1 | $3.95 |
| Shielded cable 6 x 28 AWG foil + drain, 3.25 mm (the force cable) | Digi-Key | 216-78106SL199-DS-ND | 5 x foot | $33.77 |
| Budget option for: Hook-up wire UL1007 22 AWG stranded, red and black | Digi-Key | 1528-3068-ND + 1528-1753-ND | 1 x pair of 25 ft spools, one red and one black | $5.90 |
| Molex Micro-Fit 3.0 receptacle housing, 2 x 2, 43025-0400 | Digi-Key | WM1784-ND | 4 | $1.68 |
| Molex Micro-Fit 3.0 receptacle housing, 2 x 3, 43025-0600 | Digi-Key | WM1785-ND | 2 | $1.02 |
| Molex Micro-Fit 3.0 receptacle housing, 2 x 5, 43025-1000 | Digi-Key | WM1787-ND | 2 | $1.50 |
| Molex Micro-Fit 3.0 receptacle housing, 1 x 3, 43645-0300 | Digi-Key | WM1846-ND | 5 | $2.10 |
| Molex Micro-Fit 3.0 female crimp terminal, 20-24 AWG | Digi-Key | WM1837-ND | 40 | $6.43 |
| Molex Micro-Fit 3.0 female crimp terminal, 26-30 AWG | Digi-Key | WM1838-ND | 15 | $2.57 |
| Molex SL housing 50-57-9402 (Edge J2) | Digi-Key | WM2900-ND | 1 | $0.32 |
| Molex SL crimp contact 16-02-0103 (Edge J2) | Digi-Key | WM2512-ND | 5 | $1.25 |
| 2.54 mm crimp housing 1 x 3 | Digi-Key | 952-2228-ND | 1 | $0.15 |
| 2.54 mm crimp housing 1 x 4 | Digi-Key | 952-2229-ND | 2 | $0.44 |
| 2.54 mm crimp housing 1 x 5 | Digi-Key | 952-2230-ND | 1 | $0.24 |
| 2.54 mm crimp contact, female | Digi-Key | 952-M20-1160042CT-ND | 25 | $2.00 |
| Quick-connect receptacle 0.187 x 0.032 in, fully insulated, 22-18 AWG, red | Digi-Key | A27806CT-ND | 2 | $0.62 |
| Butt splice 22-16 AWG, red | Digi-Key | A1069-ND | 2 | $2.62 |
| Ferrule DIN 46228-4, 0.25 mm2 (24 AWG), yellow | Digi-Key | 277-2183-ND | 19 | $6.08 |
| Ferrule DIN 46228-4, 0.34 mm2 (22 AWG) | Digi-Key | 277-2160-ND | 7 | $2.24 |
| Ferrule DIN 46228-4, 0.75 mm2 (18 AWG) | Digi-Key | 277-2186-ND | 7 | $1.26 |
| Budget option for: Heat-shrink 2:1 polyolefin assortment 1.5-6.5 mm | Digi-Key | Q2F2-KIT-ND + Q2F3-KIT-ND + Q2F4-KIT-ND + Q2F6-KIT-ND + Q2F7-KIT-ND | 1 x set of five refill packs | $9.18 |
| Ring terminal #10 / M5, 22-18 AWG, red | Digi-Key | 298-10080-ND | 1 | $0.79 |
| Cable tie nylon 6.6, 290 x 3.6 mm | Digi-Key | 298-1052-ND | 2 | $1.32 |

#### Zyltech: 1 line, $62.45 priced

| What | Seller | Part number | Order | Line |
|---|---|---|---|---|
| Budget option for: MGN12 rail with one MGN12H long block, preload Z1, rail 635 cut to 600 | Zyltech | HW-MGN12 | 1 x 1000 mm rail and one MGN12H block | $62.45 |

#### AutomationDirect: 2 lines, $46.25 priced

| What | Seller | Part number | Order | Line |
|---|---|---|---|---|
| Budget option for: Schneider XB5AS8445 E-stop, 40 mm red, turn to release, 1 NO + 1 NC | AutomationDirect | AR22V0R-01R + AR9B290 | 1 | $33.75 |
| Budget option for: Schneider XB5AA61 blue push button, 1 NO (RESET) | AutomationDirect | AR22F0R-10SZA | 1 | $12.50 |

#### RobotShop: 2 lines, $27.63 priced

| What | Seller | Part number | Order | Line |
|---|---|---|---|---|
| Budget option for: Aluminium beam coupling 5 x 6 mm, set screws, 16-26 mm diameter, 20-28 mm long | RobotShop | RB-Sct-1161 | 1 | $6.99 |
| 38 mm incremental encoder, 6 mm shaft, 600 P/R, A and B, NPN open collector, 5-24 V | RobotShop | RB-Smh-06 | 1 | $20.64 |

#### Bought elsewhere: 3 lines, $16.99 priced

| What | Seller | Part number | Order | Line |
|---|---|---|---|---|
| NEMA 17 stepper LDO-42STH40-1684AC (1.8 deg, 40 mm, 1.68 A, 0.45 N.m, 5 mm shaft) | Filastruder | LDO stepper motors (NEMA17), model 42STH40-1684AC | 1 | $16.99 |
| MaD Edge v0.3 board | a PCB house |  | 1 |  |
| DS2 Addon board | a PCB house |  | 1 |  |

### Totals

- **Reference build, the priced lines:** $1,608.16
- **Budget build, the priced lines with every budget option taken:** $1,063.84 ($544.32 less)
- **Workshop, optional, in neither:** $279.55 if every line is bought, $232.82 with its budget options taken

Neither is the whole cost of a machine. Not in either: shipping and tax, the workshop (the filament, tools and supplies a builder may already own: buy only what you do not already have), and the lines with no price to add (MaD Edge v0.3 board; DS2 Addon board: the project boards are quoted by the PCB house that builds them).

Each line is its order (the record's, else the model's count in the seller's units) at the price its seller's page showed, at the price break the order reaches.
