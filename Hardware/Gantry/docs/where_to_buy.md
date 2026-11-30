# Where to buy the parts

Written by `viewer_export.py --readme` from `sourcing.py`, one record per bought part, with the quantity the model uses (requirement 71). Every part is defined by a published standard, a maker's part number or a McMaster-Carr catalogue number with its drawing. It is bought from McMaster-Carr or Digi-Key, and has one alternative: the other of the two where it sells the part, else an Amazon search for the part as defined (a search phrase: read the listing against the definition). The named exceptions are bought elsewhere, each from two sellers, and say why. **Order** is the seller's units for the model's count. **Last read** is the date a seller's page was read; re-read every source before ordering (README, 'Check sources'). Some parts also have a budget option, optional and per part: 'Budget build', at the end, lists them with what each gives up, the order list per shop and both totals.

## Frame

### 40 x 40 slot-8 light profile, one centred slot per face, 80/20 40-4040-LITE

- **Defined by:** 80/20 40-4040-LITE (40 series light, 8 mm slot; 1.78 kg/m) (80/20 40-4040-LITE)
- **Drawing:** https://8020.net/40-4040-lite.html (read 2026-11-29)
- **Quantity:** 5; 2 x 1 m bars: cut 800 from one; 340 + 150 + 150 + 140 from the other (four kerfs, under 1000)
- **Also accepted:** the measured light 4040 (docs/extrusion.md): the section the printed parts are drawn to, Riley's; it passes every check
- **The other seller:** McMaster-Carr: 6575N406 is another section: its corner chambers (about 5.7) are smaller than the end closures' pegs take (2026-11-29)
- **Note:** The printed parts are drawn for the section measured (docs/extrusion.md); 80/20's light 40 passes its bands. Saw the bars square and deburr the ends.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/detail/80-20-llc/40-4040-LITE-1M/28310830) | 4876-40-4040-LITE-1M-ND | 1 m bar |  | 2026-11-29 | $43.50 each | not stocked; maker lead time 4 weeks |  |
| alternative | [Amazon](https://www.amazon.com/s?k=80%2F20+40-4040-LITE+1000+mm) | search "80/20 40-4040-LITE 1000 mm" | each |  | a search, not opened |  | not confirmed |  |

Check:
- slot mouth between the hook tips (8 to 8.3; modelled as SLOT_OPEN): on arrival. Calipers on the cut end, all four faces. Outside it: Narrower: the M3 rail nuts (8.0 neck) do not drop in, file their necks; wider than 8.3: the printed keys (7.6) sit loose, shim them with tape.
- face to the underside of the hooks (80/20 draws 4.06; the measured section is 4.6) (3.9 to 4.8; modelled as SLOT_LIP): on arrival. Depth gauge on the cut end. Outside it: Deeper than 4.8: the shortest screws into a slot lose thread; use the next stock length on each screw that runs into this profile; shallower than 3.9: the printed keys reach the T-nuts, pare each key's tip by the difference.
- cavity behind the hooks, and a test T-nut of each kind turns in it (at least 19.5; modelled as SLOT_CAVITY_W): on arrival. Calipers on the cut end; turn one of each T-nut. Outside it: Narrower: use roll-in nuts in place of the hammer nuts that will not turn.
- an M5 goes this far into the slot (no screw's tip goes deeper) (at least 10.5; modelled as SLOT_DEPTH): on arrival. Run a screw in with a T-nut and measure. Outside it: Shallower: put an M5 washer under each head that bottoms.
- corner chamber outer wall (1.5 to 1.8; modelled as EXT_WALL): on arrival. Calipers on the cut end. Outside it: Thicker: the closures' crush ribs do not enter, pare them; thinner: the closures sit loose, a drop of glue on each peg.
- corner chamber across (at least 6.2; modelled as CORNER_CAVITY): on arrival. Calipers on the cut end. Outside it: Smaller: pare the closures' pegs on their two inward faces until they enter.
- mass per metre (the tipping force needs it) (at least 1.35; modelled as EXT_KG_PER_M): on arrival. Weigh a measured piece. Outside it: Lighter: the tipping margin is smaller than the README's; weigh the built machine and rework the Tipping section's figure.

### T-nut, slot 8, 40 series, M5, hammer-head, 3 mm boss

- **Defined by:** 80/20 13116 (16.0 x 7.9 head, 4.7 under the lip, 3.0 boss, 7.7 overall) (80/20 13116)
- **Drawing:** https://8020.net/13116.html (read 2026-11-21)
- **Quantity:** 34; 40
- **Also accepted:** McMaster-Carr 6000N212: serrated, 16 x 7.7 head, 4.5 under it, 3 mm boss: fit one first
- **Note:** Fit one in the slot before buying the rest.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/detail/80-20-llc/13116/27389642) | 4876-13116-ND | each |  | 2026-11-29 | $1.28 each | not stocked; maker lead time 4 weeks |  |
| alternative | [McMaster-Carr](https://www.mcmaster.com/6000N212) | 6000N212 | pack of 4 |  | 2026-11-29 | $3.43 per pack of 4 | not confirmed |  |

Check:
- boss height 3 mm (not the 30-series 13115, 1.5 mm) (one of 3): before ordering. Read the listing's drawing. Outside it: Buy the part by another listing.
- across the slot, turned (at most 16; modelled as TNUT[1]): on arrival. Fit one in the slot: the head must turn without touching the webs. Outside it: File the head's two long corners until it turns.

Not this: 80/20 13115 (30 series, 1.5 mm boss).

### T-nut, slot 8, M5, short roll-in with spring leaf

- **Defined by:** 80/20 13091 (16.0 x 11.8, body 4.8, 9.3 with the leaf) (80/20 13091)
- **Drawing:** https://8020.net/13091.html (read 2026-11-21)
- **Quantity:** 17; 20
- **The other seller:** McMaster-Carr: its nearest, 5508N14, is 12.7 wide and 5.1-6.0 thick, outside the checks (2026-11-29)
- **Note:** 13 placed blind, 4 under the limit-switch brackets.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/detail/80-20-llc/13091/27388968) | 4876-13091-ND | each |  | 2026-11-29 | $2.79 each | not stocked; maker lead time 4 weeks |  |
| alternative | [Amazon](https://www.amazon.com/s?k=80%2F20+13091+roll-in+T-nut+M5+spring+leaf) | search "80/20 13091 roll-in T-nut M5 spring leaf" | each |  | a search, not opened |  | not confirmed |  |

Check:
- length along the slot (at most 16; modelled as ROLL_IN_TNUT[0]): on arrival. Calipers. Outside it: Use the 80/20 13091.
- width across the slot (at most 12; modelled as ROLL_IN_TNUT[1]): on arrival. Calipers. Outside it: Use the 80/20 13091.
- thickness under the lip (at most 4.8; modelled as ROLL_IN_TNUT[2]): on arrival. Calipers. Outside it: Use the 80/20 13091.

Not this: tall spring-ball T-nut.

### Drop-in T-nut, slot 8, 15 and 40 series, M3, die-cast zinc

- **Defined by:** 80/20 13179 (20.0 long, 8.0 neck, 5.7 under the shoulder, 8.7 overall; lies along the slot, its neck in the mouth) (80/20 13179)
- **Drawing:** https://8020.net/13179.html (read 2026-11-21)
- **Quantity:** 24; 30
- **The other seller:** McMaster-Carr: its one M3 nut for 40 mm rail, 5278N42, is the spring-ball kind sized for 20 mm rail (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/detail/80-20-llc/13179/27386817) | 4876-13179-ND | each |  | 2026-11-29 | $1.82 each | not stocked; maker lead time 4 weeks |  |
| alternative | [Amazon](https://www.amazon.com/s?k=80%2F20+13179+M3+rhombus+drop-in+T-nut+40+series+slot+8) | search "80/20 13179 M3 rhombus drop-in T-nut 40 series slot 8" | each |  | a search, not opened |  | not confirmed |  |

Check:
- the neck drops into each face's mouth (it is 8.0 against mouths of 8.0 to 8.3) (at most 8; modelled as TNUT_M3_NECK[0]): on arrival. Drop one into each face of the column. Outside it: File the neck's sides until it drops in.

Not this: 20-series M3 T-nut (10 x 6); spring-ball T-nut.

### Inside corner bracket, 40 series, 2 hole, black

- **Defined by:** 80/20 40-4302-BLACK (40 x 40 legs, 36 wide, 6.0 thick, 8.3 holes at 20 from the heel) (80/20 40-4302-BLACK)
- **Quantity:** 5
- **Also accepted:** McMaster-Carr 5537T233: black powder coat, 40 legs, 36 wide, hole 20 from the heel; its M8 hole is larger (about 8.5-9), which the flanged M5 head still spans; leg about 6.1
- **Note:** Four at the column's foot, one under the arm. Cut one leg of the foot's rear one to 26 mm from the heel (hacksaw, then file the cut square and break its edges): the force and encoder cables pass over it.
- **Budget option** (optional, see 'Budget build'): 80/20 40-4302, the standard finish: the same drawing as 40-4302-BLACK

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=40-4302-BLACK) | 4876-40-4302-BLACK-ND | each |  | 2026-11-29 | $8.69 each | not stocked; maker lead time 4 weeks |  |
| alternative | [McMaster-Carr](https://www.mcmaster.com/5537T233) | 5537T233 | each |  | 2026-11-29 | $9.36 each | not confirmed | comes with two M8 screw sets: use the model's M5 |
| budget | [Digi-Key](https://www.digikey.com/en/products/detail/80-20-llc/40-4302/27383220) | 4876-40-4302-ND | each |  | 2026-11-30 | $5.73 each | not stocked; maker lead time 4 weeks |  |
| budget backup | [Air Inc](https://airinc.net/product/2-hole-inside-corner-bracket-40-4302/) | 40-4302 | each |  | 2026-11-30 | $5.14 each | in stock | an 80/20 distributor; finish not stated, the part number has no -BLACK |

Check:
- leg thickness (a 4-5 mm cast bracket needs a washer and another screw length) (6; modelled as BRACKET_T): on arrival. Calipers. Outside it: A thinner leg: an M5 washer under each head, and check the screw still takes 5 mm of thread in its T-nut.

### 1018 cold-finished steel flat 5/8 x 1-1/2 in, 2 ft

- **Defined by:** ASTM A108 1018 CF flat 15.875 x 38.1 mm
- **Quantity:** 1; 1 bar of 2 ft, cut 330 + 100
- **The other seller:** Digi-Key: not sold (2026-11-29)
- **Note:** Drill 5.5 and countersink 10.6 for M5; degrease, matte black paint.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/8910K728) | 8910K728 | 2 ft bar |  | 2026-11-30 | $38.32 each | not confirmed | choose the 2 ft length (1 ft is too short): it is 8910K728-9143K492 once chosen |
| alternative | [Amazon](https://www.amazon.com/s?k=1018+cold+finished+steel+flat+bar+5%2F8+x+1-1%2F2+x+24) | search "1018 cold finished steel flat bar 5/8 x 1-1/2 x 24" | each |  | a search, not opened |  | not confirmed |  |

Check:
- width (at most 40; modelled as BALLAST[1]): before ordering. The listing's size. Outside it: Buy the part by another listing.
- thickness (at most 16; modelled as BALLAST[2]): before ordering. The listing's size. Outside it: Buy the part by another listing.

### Bumper pad, 3M Bumpon SJ5744 black, 19.05 x 4.1 mm (on the printed feet)

- **Defined by:** 3M Bumpon SJ5744 Black (polyurethane, 72 Shore M) (3M SJ5744)
- **Quantity:** 4; one sheet of 40
- **Also accepted:** Essentra RBS-44BK: same shape, softer
- **The other seller:** McMaster-Carr: no 3/4 in polyurethane bumper about 0.16 in high (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/detail/3m/SJ-5744-BLACK/3866092) | SJ5744-0-ND | sheet of 40 |  | 2026-11-29 | $14.03 a sheet of 40 | 174,200 |  |
| alternative | [Amazon](https://www.amazon.com/s?k=3M+Bumpon+SJ5744+black) | search "3M Bumpon SJ5744 black" | each |  | a search, not opened |  | not confirmed |  |

Check:
- pad height (3.6 to 4.6; modelled as FOOT_PAD[1]): on arrival. Calipers. Outside it: A lower pad leaves the trays nearer the bench, a higher one further: either works on a flat bench; use four of one height.
- contact face flat across 19 mm or more (at least 19; modelled as FOOT_PAD[0]): before ordering. 3M's Bumpon molded-shapes drawing. Outside it: Buy the part by another listing.
- sway under 5 N at the upper knob (at most 0.25): after assembly. Dial indicator. Outside it: More sway: press the pads home, tighten the four foot brackets, and check the bench.

### T-slot cover strip, black, push-in, for the 40 mm 8 mm slot

- **Defined by:** McMaster-Carr 5537T25 dust cover for 30/40 mm single rail, 8 mm slot, black, 6 ft (its drawing: cap 8.8 wide, 3.8 overall)
- **Drawing:** https://www.mcmaster.com/5537T25 (read 2026-11-29)
- **Quantity:** 6; 2 x 6 ft, cut into the model's pieces
- **The other seller:** Digi-Key: 80/20 40-2823 is not listed; its one 40-series cover, 80/20 40-2877, is a $168.58 box of unstated length, not stocked (2026-11-29)
- **Note:** Rigid, and stands about 0.5 proud of the face.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/5537T25) | 5537T25 | 6 ft strip |  | 2026-11-29 | $3.80 each | not confirmed | the colour listing 5537T319 reads 'same as 5537T25' with black chosen |
| alternative | [Amazon](https://www.amazon.com/s?k=8+mm+slot+cover+strip+40+series+black) | search "8 mm slot cover strip 40 series black" | each |  | a search, not opened |  | not confirmed |  |

Check:
- how deep the strip reaches into the slot mouth (behind it the encoder's cord, 7 mm at the most, keeps its air): 5537T25's drawing scales to about 3.3 (at most 2.9; modelled as SLOT_COVER_IN_MAX): on arrival. Calipers on a fitted piece. Outside it: Deeper: on the back slot's pieces, where the cord runs, trim both legs back to 2.9 with a knife along a straightedge.

## Motion

### MGN12 rail with one MGN12H long block, preload Z1, rail 635 cut to 600

- **Defined by:** HIWIN MGN12H block (27 x 13 x 45.4, 4 x M3 on 20 x 20) + MGNR12 rail (M3 on a 25 pitch, counterbore 6 x 4.5) (HIWIN MGN-12-H-Z1-HM + MGN-R12-R635-HM)
- **Quantity:** 1; 1 block, 1 rail of 635 mm
- **The other seller:** McMaster-Carr: 6725K603 + 6725K94 is a 44 mm clean-room block that runs only on its own rail, $674.60 (2026-11-29)
- **Note:** Set the rail's top end 725 mm above the column's foot, whichever length it is.
- **Budget option** (optional, see 'Budget build'): MGN12 rail and one MGN12H long block built to HIWIN's MGN12 catalogue dimensions (rail 12 x 8, M3 on a 25 pitch, counterbore 6 x 4.5; block 27 wide, 13 high, 4 x M3 on 20 x 20, 45 long as Zyltech states it, within the record's 44.0 to 52.0); no maker's drawing

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/detail/midwest-machine-tool-supply/MGN-12-H-Z1-HM/16622980) | 4433-MGN-12-H-Z1-HM-ND + 4433-MGN-R12-R635-HM-ND | block and 635 mm rail |  | 2026-11-29 | $59.00 block + $265 rail | block 96; about 20 days | Digi-Key Marketplace, ships from Midwest Machine Tool Supply; the proposer's read; the verifier's re-read was refused (403). Rail: https://www.digikey.com/en/products/detail/midwest-machine-tool-supply/MGN-R12-R635-HM/16623239 |
| alternative | [Amazon](https://www.amazon.com/s?k=HIWIN+MGN12H+block+MGNR12+rail) | search "HIWIN MGN12H block MGNR12 rail" | each |  | a search, not opened |  | not confirmed |  |
| budget | [Zyltech](https://www.zyltech.com/zyltech-mgn12-h-type-linear-rail-with-single-or-double-carriage-block/) | HW-MGN12 | 1000 mm rail and one MGN12H block |  | 2026-11-30 | $62.45 for 1000 mm and one block | 7 | 'grade C', H and N +/- 40 microns, hole spacing 25, block '27x45mm', M3 on 20 x 20 |
| budget backup | [RobotDigg](https://www.robotdigg.com/product/766/Quality-440C-SUS-MGN12-linear-rail-with-carriage) | 766 | each |  | 2026-11-30 | $32 for a 600 mm rail and carriage | not confirmed | 440C; '1 piece long body MGN12 carriage'; no dimensions stated; ships from China |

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
| primary | [Filastruder](https://www.filastruder.com/products/ldo-stepper-motors-nema-17) | LDO stepper motors (NEMA17), model 42STH40-1684AC | each |  | 2026-11-20 | $16.99 | in stock |  |
| alternative | [West3D](https://west3d.com/products/ldo-motors-ldo-42sth40-1684ac-nema17-motor) | LDO1339 | each |  | 2026-11-20 | $15.99 | add to cart shown |  |

Check:
- body length (38 to 40; modelled as NEMA_L): before ordering. The maker's drawing. Outside it: Buy the part by another listing.
- single 5 mm shaft length (20 to 24; modelled as NEMA_SHAFT_L): before ordering. The maker's drawing. Outside it: Buy the part by another listing.
- holding torque per amp of rated current (NEMA_KT_RANGE) (0.235 to 0.27): before ordering. The maker's data. Outside it: Buy the part by another listing.
- holding torque (at most 0.45; modelled as NEMA_HOLD_NM): before ordering. The maker's data. Outside it: Buy the part by another listing.
- rated current (NEMA_RATED_MIN) (at least 1.6; modelled as NEMA_RATED_A): before ordering. The maker's data. Outside it: Buy the part by another listing.
- phase resistance (NEMA_R_MAX) (at most 2; modelled as NEMA_R_PHASE): before ordering. The maker's data. Outside it: Buy the part by another listing.
- each lead's diameter over its insulation (at most 1.6; modelled as MOTOR_LEAD_D): on arrival. Calipers. Outside it: A fatter lead: open the grommet's slit with a knife.
- the leads' length as they come (at least 380): on arrival. Tape measure. Outside it: Shorter: butt-splice 22 AWG hook-up wire to each lead inside the rear-right bay (the splices are on the buy list).

Not this: LDO-42STH40-1684AC (RSS9T) pinion version.

### GT2 (2GT) open belt, 2 mm pitch, 6 mm wide, fibreglass cord, 2,000 mm

- **Defined by:** McMaster-Carr 3682N1 cut-to-length GT belt, trade number LL2MR06 (2MGT, 6 mm, neoprene, fibreglass cord, nylon-faced teeth)
- **Drawing:** https://www.mcmaster.com/3682N1 (read 2026-11-29)
- **Quantity:** 1; 1 x 2,000 mm length
- **Also accepted:** Gates PowerGrip 2GT LL-2GT-6: the belt the clamp's teeth are drawn to
- **The other seller:** Digi-Key: only Olimex 1 m pieces; the belt is one open length of about 1.4 m (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/3682N1) | 3682N1 | 2,000 mm length | 1 x 2,000 mm length | 2026-11-29 | $15.08 for 2,000 mm | not confirmed | choose the 2,000 mm length |
| alternative | [Amazon](https://www.amazon.com/s?k=Gates+LL-2GT-6+2GT+belt+6mm+fiberglass+open+length) | search "Gates LL-2GT-6 2GT belt 6mm fiberglass open length" | each |  | a search, not opened |  | not confirmed |  |

Check:
- pitch (one of 2): before ordering. The listing. Outside it: Buy the part by another listing.
- width (one of 6): before ordering. The listing. Outside it: Buy the part by another listing.
- a piece meshes in the carriage clamp's teeth and the clamp closes on it (McMaster gives no thickness; the clamp is drawn to Gates' 1.38) (one of closes): on arrival. Lay a 60 mm piece in the clamp and draw its screws down. Outside it: It rides on the teeth or the clamp will not close: use the Gates LL-2GT-6.

Not this: steel-cored PU belt; MXL, T2 or HTD belt.

### GT2 (2GT) pulley, 20 teeth, 5 mm bore, 6 mm belt, two flanges, hub with set screws

- **Defined by:** GT2 20T 5 mm bore 6 mm belt, two flanges (Olimex GT2-5T20-6MM)
- **Quantity:** 2
- **The other seller:** McMaster-Carr: 3684N12 has one flange and a 7.8 hub (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/detail/olimex-ltd/GT2-5T20-6MM/21662519) | 1188-GT2-5T20-6MM-ND | each |  | 2026-11-29 | $0.93 each | 10 | the proposer's read; the verifier's re-read was refused (403) |
| alternative | [Amazon](https://www.amazon.com/s?k=GT2+20+tooth+5mm+bore+6mm+belt+pulley+two+flanges) | search "GT2 20 tooth 5mm bore 6mm belt pulley two flanges" | each |  | a search, not opened |  | not confirmed |  |

Check:
- hub length (16 mm overall) (at most 7; modelled as PULLEY_HUB_L_MAX): on arrival. Calipers. Outside it: A longer hub: turn the pulley hub outward, or shorten the hub with a file.
- flange diameter (at most 18; modelled as PULLEY_FLANGE_D_MAX): on arrival. Calipers. Outside it: A larger flange rubs the guard: use the listed pulley.
- grub screws M3 (an M4 grub needs a 2 mm key not in the tool list) (one of M3): on arrival. Try the 1.5 mm key. Outside it: M4 grubs: add a 2 mm hex key.

### 625ZZ bearing (5 x 16 x 5, two metal shields)

- **Defined by:** ISO 15 625-2Z
- **Quantity:** 2

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/detail/olimex-ltd/BEARING-625ZZ/21662104) | 1188-BEARING-625ZZ-ND | each |  | 2026-11-29 | $0.81 each | 219 | Olimex; the proposer's read; the verifier's re-read was refused (403) |
| alternative | [McMaster-Carr](https://www.mcmaster.com/4481N33) | 4481N33 | each |  | 2026-11-29 | $32.43 each | not confirmed | trade number 625-2Z, ABEC 3 |

Not this: F625ZZ (flanged); 625-2RS (sealed).

### 5 mm ground shaft, slip fit in a 625 bearing, 50 mm, cut to 43 mm

- **Defined by:** 5 mm round shaft g6..h8
- **Quantity:** 1
- **The other seller:** Digi-Key: none found (2026-11-29)
- **Note:** Oil it: plain carbon steel.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/1327K509) | 1327K509 | each |  | 2026-11-29 | $4.72 each | not confirmed | 12L14 steel, 5 mm -0.005/0, 50 long |
| alternative | [Amazon](https://www.amazon.com/s?k=5mm+x+100mm+h8+hardened+linear+shaft+rod) | search "5mm x 100mm h8 hardened linear shaft rod" | each |  | a search, not opened |  | not confirmed |  |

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

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/4147N156) | 4147N156 | each |  | 2026-11-29 | $61.47 each | not confirmed |  |
| alternative | [Digi-Key](https://www.digikey.com/en/products/result?keywords=3188-PSMR19-6-5-A-ND) | 3188-PSMR19-6-5-A-ND | each |  | 2026-11-29 | $55.53 each | not confirmed | Digi-Key Marketplace, ships from a third party, not named; Ruland PSMR19-6-5-A; the proposer's read; the verifier's re-read was refused (403) |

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
| primary | [RobotShop](https://www.robotshop.com/products/rotary-encoder-600p-r-2-channel-6mm-npn) | RB-Smh-06 | each |  | 2026-11-18 | $20.64 | in stock |  |
| alternative | [Amazon](https://www.amazon.com/dp/B0FP59FRDJ) | B0FP59FRDJ | each |  | not re-read |  | not confirmed | WWZMDiB E38S6G5-600B-G24N; not opened here |

Check:
- open collector (not voltage or push-pull) (one of NPN open collector): on arrival, before wiring. Measure A and B with the pull-ups off before plugging in. Outside it: A push-pull or voltage output: do not plug it in; return it.
- body diameter (at most 39; modelled as ENC_BODY_D_MAX): on arrival. Calipers. Outside it: A fatter body does not enter the pod: run without the pod, or return it.
- body length (at most 36.5; modelled as ENC_BODY_L_MAX): on arrival. Calipers. Outside it: A longer body touches the pod's end: run without the pod, or return it.
- shaft length (12.5 to 15; modelled as ENC_SHAFT_L): on arrival. Calipers. Outside it: Shorter: move the coupler toward the encoder until it grips 6 mm; longer than 15: cut the shaft back.
- pulses per revolution (400 P/R: set 40 counts/mm) (one of 400, 600): before ordering. The listing. Outside it: Buy the part by another listing.
- cord diameter (the cord runs uncut to the Edge board) (at most 7; modelled as ENC_LEAD_D_MAX): on arrival. Calipers. Outside it: A fatter cord does not lie under the cable cover and the slot strip: return it.
- the gland's tip above the body's side (3 to 15; modelled as ENC_OUTLET_H): on arrival. Calipers from the body's side to the end of the gland. Outside it: Longer: the cord's turn presses the pod's corner; run without the pod, or set ENC_OUTLET_H_RANGE and print the pod and the turret again.
- the gland's centre from the body's rear end (5 to 17; modelled as ENC_OUTLET_IN): on arrival. Calipers from the rear end to the gland's middle. Outside it: The cord misses the plate's ladder: tie it to the nearest rung with two ties end to end, or set ENC_OUTLET_IN_RANGE and print the plate and the pod again.
- the gland's hex across flats (at most 13; modelled as ENC_GLAND_AF): on arrival. Calipers. Outside it: A larger hex touches the pod: run without the pod.
- the mounting face is flat from the plate's 33.4 bore out to this diameter (the clamp ring holds the plate's rim against it) (at least 36): on arrival. A straight edge across the face. Outside it: A step or a wide chamfer inside it: scrape the plate's bore edge until the body's rim seats flat all round.
- the cord's length as it comes (it runs uncut to the Edge board) (at least 1060): on arrival. Tape measure. Outside it: Shorter: join it to shielded 6 x 28 in the rear-left bay, drain to drain, and sleeve each joint.
- lead leaves the side (one of side): before ordering. The listing's photo. Outside it: Buy the part by another listing.

### Omron SS-01GL2 roller-lever microswitch, SPDT, solder terminals

- **Defined by:** Omron (Aratas) SS-01GL2 (Omron / Aratas SS-01GL2)
- **Quantity:** 4
- **Also accepted:** SS-5GL2: same body, 5 A contact
- **The other seller:** McMaster-Carr: its nearest, 7658K223 (Omron D2S-01L2D), is a smaller body with PCB pins (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/detail/omron-electronics-inc-emc-div/SS-01GL2/369849) | 39-SS-01GL2-ND | each |  | 2026-11-29 | $4.72 each | 2,053 | the proposer's read |
| alternative | [Amazon](https://www.amazon.com/s?k=Omron+SS-01GL2+roller+lever+micro+switch) | search "Omron SS-01GL2 roller lever micro switch" | each |  | a search, not opened |  | not confirmed |  |

Check:
- operating position, hole centre line to roller crown (13.7 to 15.3; modelled as SW_OP): on arrival. Press slowly to the click and measure. Outside it: A switch that trips outside the window does not stop the axis where the model says: use the Omron.
- free position, hole centre line to roller crown (at most 19.3; modelled as SW_FP): on arrival. Calipers. Outside it: A lever that stands further out is pressed at rest: use the Omron.

Not this: KW12-3 clone outside the operating window.

## Force

### Bar load cell HT Sensor TAL220, 10 kg, 80 x 12.7 x 12.7

- **Defined by:** HT Sensor TAL220 10 kg (sold as SparkFun SEN-13329) (HT Sensor TAL220 10 kg)
- **Quantity:** 1
- **The other seller:** McMaster-Carr: none (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=1568-13329-ND) | 1568-13329-ND | each |  | 2026-11-29 | $15.10 each | about 390 | SparkFun 13329; the proposer's read |
| alternative | [Amazon](https://www.amazon.com/s?k=SparkFun+SEN-13329+TAL220+10kg+straight+bar+load+cell) | search "SparkFun SEN-13329 TAL220 10kg straight bar load cell" | each |  | a search, not opened |  | not confirmed |  |

Check:
- bar length (80; modelled as CELL_L): on arrival. Calipers. Outside it: A 75 mm bar's holes miss the plate: return it.
- an M4 pair and an M5 pair, both threaded, 5 and 20 mm from the ends (one of M4 + M5 threaded): on arrival. Try the screws. Outside it: Plain holes: return it (nothing here taps a thread).
- the four leads' length as they come (at least 180): on arrival. Tape measure. Outside it: Shorter: the DS2 board's header is out of reach; solder 28 AWG tails on and sleeve the joints.

Not this: 75 mm bars; TAL220B.

### Medium threadlocker, Loctite 243, 10 ml

- **Defined by:** Henkel Loctite 243, item 1329837 (Henkel 1329837)
- **Quantity:** 1
- **Note:** Steel on steel only: it cracks PETG.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/91458A115) | 91458A115 | 10 ml bottle |  | 2026-11-29 | $18.42 each | not confirmed |  |
| alternative | [Digi-Key](https://www.digikey.com/en/products/result?keywords=2275-1329837-ND) | 2275-1329837-ND | each |  | 2026-11-29 | $25.85 each, minimum 5 | not confirmed | Digi-Key Marketplace, ships from Ellsworth; the proposer's read |

## Electronics

### MaD Edge v0.3 board

- **Defined by:** project board: KiCad files on origin/main (models/mad_edge_v03)
- **Quantity:** 1
- **Bought elsewhere.** The project's own board: no distributor sells it; any PCB house builds it from the files.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | a PCB house |  | each |  | not re-read |  | not confirmed | this repository's files, fabricated and assembled; its minimum panel (usually 5) is the order |
| alternative | another PCB house |  | each |  | not re-read |  | not confirmed | the same files |

Check:
- board thickness (it is carried by its underside on four bosses) (1.6 to 4.6; modelled as EDGE_PCB_T): on arrival. Calipers. Outside it: Thicker than the file's 4.6: longer M3 screws in its four bosses.

### DS2 Addon board

- **Defined by:** project board: Hardware/DS2Addon
- **Quantity:** 1
- **Bought elsewhere.** The project's own board: no distributor sells it; any PCB house builds it from the files.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | a PCB house |  | each |  | not re-read |  | not confirmed | this repository's files, fabricated and assembled; its minimum panel (usually 5) is the order |
| alternative | another PCB house |  | each |  | not re-read |  | not confirmed | the same files |

### Parallax P2 Edge module P2-EC (plain; NOT the P2-EC32MB)

- **Defined by:** Parallax P2-EC (Parallax P2-EC)
- **Quantity:** 1
- **The other seller:** McMaster-Carr: not sold (2026-11-29)
- **Note:** One maker: if Parallax stops, the P2 has no second maker and the firmware cannot move.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/detail/parallax-inc/P2-EC/13557324) | 149-P2-EC-ND | each |  | 2026-11-29 | $79.16 each | 1 |  |
| alternative | [Amazon](https://www.amazon.com/s?k=Parallax+P2-EC+P2+Edge+module) | search "Parallax P2-EC P2 Edge module" | each |  | a search, not opened |  | not confirmed |  |

Not this: P2-EC32MB (its PSRAM takes P40-P57 and cannot carry the P53/P55 control port).

### TB6600 stepper driver module, DFRobot DRI0043

- **Defined by:** DFRobot DRI0043 (TB67S109AFTG; 96 x 71 x 37 over terminals) (DFRobot DRI0043)
- **Drawing:** https://www.dfrobot.com/product-1547.html
- **Quantity:** 1
- **The other seller:** McMaster-Carr: its 6627T911 is 66 x 94 x 20 with another terminal layout (2026-11-29)
- **Note:** Never set above the 1.0 A row.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=DRI0043) | DRI0043-ND | each |  | 2026-11-29 | $20.00 each | 6 |  |
| alternative | [Amazon](https://www.amazon.com/s?k=DFRobot+DRI0043+TB6600+stepper+driver) | search "DFRobot DRI0043 TB6600 stepper driver" | each |  | a search, not opened |  | not confirmed |  |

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
| primary | [Digi-Key](https://www.digikey.com/en/products/detail/mean-well-usa-inc/GST60A24-P1J/7703715) | 1866-2152-ND | each |  | 2026-11-29 | $19.40 each | 0; 40 due 18-Dec-2026, 20 through the Marketplace |  |
| alternative | [McMaster-Carr](https://www.mcmaster.com/3824N129) | 3824N129 | each |  | 2026-11-29 | $32.46 each | not confirmed |  |

Check:
- lead diameter (its mouth saddle's tie grips 4.5 to 6.0) (4.5 to 6; modelled as BRICK_LEAD[0]): on arrival. Calipers. Outside it: Thinner: a turn of tape under the tie; fatter: use a 3.6 mm tie.
- plug body length with its strain relief (at most 52; modelled as PLUG_24V_L): on arrival. Calipers. Outside it: Longer: the plug still mates but its lead turns tighter than 4 x its diameter; leave the foot hood off, or use the listed brick.
- plug overmold diameter (at most 16; modelled as PLUG_24V_D): on arrival. Calipers. Outside it: Fatter: it does not enter the jack's pocket; use the listed brick.
- 24 V, centre positive, LPS / Class 2 (one of 24 V centre positive): before ordering. The label. Outside it: Buy the part by another listing.

Not this: GST60A24-P1JR (right-angled plug).

### IEC C13 to NEMA 5-15P mains cord, 18 AWG, UL

- **Defined by:** IEC 60320 C13 / NEMA 5-15P cord set, 18 AWG (Qualtek 312007-01)
- **Quantity:** 1
- **Note:** The brick has a C14 inlet and comes without a cord.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=Q102-ND) | Q102-ND | each |  | 2026-11-29 | $7.14 each | 4,532 | Qualtek 312007-01, 2 m |
| alternative | [McMaster-Carr](https://www.mcmaster.com/71535K54) | 71535K54 | each |  | 2026-11-29 | $11.26 each | not confirmed | 18 AWG SJT, about 6 ft |

### Panel DC jack Same Sky PJ-005A, 2.0 mm pin, 5/16-32 bushing, with nut and washer

- **Defined by:** Same Sky PJ-005A (rev 1.09 drawing) (Same Sky PJ-005A)
- **Quantity:** 1
- **Also accepted:** Switchcraft 722A: second maker; Digi-Key SC1049-ND
- **The other seller:** McMaster-Carr: not sold (2026-11-29)
- **Note:** Hold the lugs while tightening the nut.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/detail/same-sky-formerly-cui-devices/PJ-005A/165838) | CP-5-ND | each |  | 2026-11-29 | $3.13 each | 16,048 | the proposer's read |
| alternative | [Amazon](https://www.amazon.com/s?k=Same+Sky+CUI+PJ-005A+panel+mount+DC+jack) | search "Same Sky CUI PJ-005A panel mount DC jack" | each |  | a search, not opened |  | not confirmed |  |

Check:
- behind the flange to the lug tips (the rear-right bay's clearance) (15 to 16; modelled as DC_JACK_BEHIND[2]): on arrival. Calipers. Outside it: Longer lugs: bend each tip down 2 mm before soldering.

### Schneider XB5AS8445 E-stop, 40 mm red, turn to release, 1 NO + 1 NC

- **Defined by:** Schneider Electric XB5AS8445 (Schneider Electric XB5AS8445)
- **Quantity:** 1
- **The other seller:** McMaster-Carr: no Schneider; its IDEC HW1B-V4F11-R (7480T122) does not publish the body behind the panel or the anti-rotation key the console is cut for (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/detail/schneider-electric/XB5AS8445/16614258) | 4008-XB5AS8445-ND | each |  | 2026-11-29 | $121.28 each | 25 | the proposer's read |
| alternative | [Amazon](https://www.amazon.com/s?k=Schneider+XB5AS8445) | search "Schneider XB5AS8445" | each |  | a search, not opened |  | not confirmed |  |

Check:
- depth behind the panel's rear face, contact blocks on (at most 55; modelled as XB5_BEHIND): on arrival. Calipers. Outside it: Deeper (a second contact row is 66.6): it does not fit the bay; use one row of blocks.

### Schneider ZBY9101 yellow 60 mm legend

- **Defined by:** Schneider Electric ZBY9101 (Schneider Electric ZBY9101)
- **Quantity:** 1
- **The other seller:** McMaster-Carr: no Schneider; its 7480T211 has a keyway tab the console has no notch for (2026-11-29)
- **Note:** Without one: print the disc in yellow.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=4008-ZBY9101-ND) | 4008-ZBY9101-ND | each |  | 2026-11-29 | $3.00 each | 2 | listed as a blank yellow legend |
| alternative | [Amazon](https://www.amazon.com/s?k=Schneider+ZBY9101+yellow+60mm+emergency+stop+legend) | search "Schneider ZBY9101 yellow 60mm emergency stop legend" | each |  | a search, not opened |  | not confirmed |  |

Check:
- thickness (the E-stop clamps it with the 3 mm wall, 6 in all at the most) (0.5 to 3; modelled as ESTOP_LEGEND_T): on arrival. Calipers. Outside it: Thicker: the E-stop's nut has no thread left; leave the legend off and print the disc in yellow at 1 mm.
- bore (it hangs on the E-stop's thread under the collar) (22 to 26; modelled as ESTOP_LEGEND_BORE): on arrival. Calipers. Outside it: Smaller: ream it to 22.5; larger: it still hangs under the collar, centre it by eye.

### Schneider XB5AA61 blue push button, 1 NO (RESET)

- **Defined by:** Schneider Electric XB5AA61 (Schneider Electric XB5AA61)
- **Quantity:** 1
- **The other seller:** McMaster-Carr: no Schneider; its one flush 1 NO metal 22 mm button, 8382K21 ($28.20, blue among its colours, 1-3/16 in bezel), names no maker and does not publish its depth behind the panel (2026-11-30)
- **Budget option** (optional, see 'Budget build'): Fuji Electric AR22F0R-10SZA (22 mm flush momentary push button, 1 NO, blue, metal bezel: AutomationDirect titles it '30mm head' and its drawing reads 32.0; fixing hole 22.3 +0.4/0, panel 1-6 mm)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/detail/schneider-electric/XB5AA61/16612475) | 4008-XB5AA61-ND | each |  | 2026-11-29 | $28.30 each | 4 |  |
| alternative | [Amazon](https://www.amazon.com/s?k=Schneider+XB5AA61) | search "Schneider XB5AA61" | each |  | a search, not opened |  | not confirmed |  |
| budget | [AutomationDirect](https://www.automationdirect.com/adc/shopping/catalog/pushbuttons_-z-_switches_-z-_indicators/pushbuttons/ar22f0r-10sza) | AR22F0R-10SZA | each |  | 2026-11-30 | $12.50 each | backordered | made in Japan; UL Listed E44592, CSA LR20479 |
| budget backup | [Twittlebit](https://www.twittlebit.com/22mm-momentary-flush-round-head-pushbuttons) | AR22F0R-10S | each |  | 2026-11-30 | $9.00 each | 8 | 'Sky-Blue'; the page names no maker or certification, and no seller of the UL Listed AR22F0R-10SZA besides AutomationDirect was found (2026-11-30): read the UL mark on the body |

Check:
- depth behind the panel's rear face, contact block on (at most 55; modelled as XB5_BEHIND): on arrival. Calipers. Outside it: Deeper: it does not fit the bay; use one contact block.
- bezel diameter on the panel (Schneider's sheet: 28.5) (at least 27.5; modelled as XB5_BEZEL_D): on arrival. Calipers. Outside it: Smaller: the hole's flat roof corners show; print a trim ring.

### E-Switch RA1113112R rocker switch (power)

- **Defined by:** E-Switch RA1113112R (E-Switch RA1113112R)
- **Quantity:** 1
- **Also accepted:** Wurth 471001264143: same cut-out
- **The other seller:** McMaster-Carr: its 7395K28 takes a 19.05 x 12.7 cut-out and is loose in the console's 19.4 x 13.1 (2026-11-29)
- **Note:** 4.8 mm tabs.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/detail/e-switch/RA1113112R/3778055) | EG5619-ND | each |  | 2026-11-29 | $0.64 each | 8,136 | the proposer's read |
| alternative | [Amazon](https://www.amazon.com/s?k=E-Switch+RA1113112R+rocker+switch) | search "E-Switch RA1113112R rocker switch" | each |  | a search, not opened |  | not confirmed |  |

Check:
- snap-in cut-out width (19.2 to 19.6; modelled as ROCKER_CUT[0]): before ordering. The maker's drawing. Outside it: Buy the part by another listing.
- snap-in cut-out height, the maker's 13.0 or more (at least 13; modelled as ROCKER_CUT[1]): before ordering. The maker's drawing. Outside it: Buy the part by another listing.

### Finder 38.52.7.024.0050 relay (K1)

- **Defined by:** Finder 38.52.7.024.0050 (Finder 38.52.7.024.0050)
- **Quantity:** 1
- **The other seller:** McMaster-Carr: names no Finder; of its DIN-rail interface relays the one 8-terminal one has a 24 V AC coil (7098K44), and the 24 V DC ones are 5-terminal or 11-terminal and 1.1 in wide (4144N115), against K1's 2 CO in 14 mm (2026-11-30)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/detail/finder-relays-inc/38-52-7-024-0050/10055815) | 2066-38.52.7.024.0050-ND | each |  | 2026-11-29 | $24.69 each | 789 | the proposer's read |
| alternative | [Amazon](https://www.amazon.com/s?k=Finder+38.52.7.024.0050+relay) | search "Finder 38.52.7.024.0050 relay" | each |  | a search, not opened |  | not confirmed |  |

### TS35 x 7.5 slotted DIN rail, 45 mm

- **Defined by:** IEC / EN 60715 TH 35-7.5, slotted, 1 mm steel
- **Quantity:** 1; cut 45 mm from a 250 mm length

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=277-1207639-ND) | 277-1207639-ND | 250 mm length |  | 2026-11-29 | $4.79 each | 2,190 | Phoenix Contact 1207639 NS 35/7,5 PERF |
| alternative | [McMaster-Carr](https://www.mcmaster.com/8961K84) | 8961K84 | 2 in length |  | 2026-11-29 | $4.47 each | not confirmed | round 6.3 holes on 25 centres; trim the 50.8 piece to 45 about its holes |

Check:
- slots 6.3 x 18 on a 25 mm pitch, else drill two holes 25 apart (one of 25): on arrival. Calipers. Outside it: Another pitch: drill two 3.4 mm holes 25 apart in the rail's web.

### Fuse terminal 5 x 20 for DIN rail, Phoenix UT 4-HESI (5X20), not LED

- **Defined by:** Phoenix Contact 3046032 (Phoenix Contact 3046032)
- **Quantity:** 2
- **The other seller:** McMaster-Carr: its 7641K55 is 8 mm wide against the 6.2 the DIN rail's layout has room for (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/detail/phoenix-contact/3046032/2051197) | 277-2034-ND | each |  | 2026-11-29 | $5.83 at 1 | 12,773 | packaging 'Box', box quantity not stated |
| alternative | [Amazon](https://www.amazon.com/s?k=Phoenix+Contact+3046032+UT+4-HESI+5x20+fuse+terminal) | search "Phoenix Contact 3046032 UT 4-HESI 5x20 fuse terminal" | each |  | a search, not opened |  | not confirmed |  |

Not this: UT 4-HESI LED variants.

### Fuse 5 x 20 mm T3.15A 250 V (F1)

- **Defined by:** IEC 60127-2/3 time-lag T3.15A (Littelfuse 02183.15MXP)
- **Quantity:** 1

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=F1754-ND) | F1754-ND | each |  | 2026-11-29 | $1.56 each | 12,793 | the proposer's read |
| alternative | [McMaster-Carr](https://www.mcmaster.com/6978K757) | 6978K757 | pack of 5 | 1 x pack of 5 | 2026-11-29 | $11.60 per pack of 5 | not confirmed |  |

Check:
- end cap reads T, not F (one of T): on arrival, before wiring. Read the cap. Outside it: A fast (F) fuse blows on the driver's inrush: get the T.

### Fuse 5 x 20 mm T2A 250 V (F2)

- **Defined by:** IEC 60127-2/3 time-lag T2A (Littelfuse 0218002.MXP)
- **Quantity:** 1

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=F1746-ND) | F1746-ND | each |  | 2026-11-29 | $1.56 each | 13,782 | the proposer's read |
| alternative | [McMaster-Carr](https://www.mcmaster.com/6978K749) | 6978K749 | pack of 5 | 1 x pack of 5 | 2026-11-29 | $11.60 per pack of 5 | not confirmed |  |

Check:
- end cap reads T, not F (one of T): on arrival, before wiring. Read the cap. Outside it: A fast (F) fuse blows on the DC-DCs' inrush: get the T.

### Resistor 2.2 ohm 3 W wirewound, non-flammable (inrush)

- **Defined by:** Vishay AC03000002208JAC00 (Vishay AC03000002208JAC00)
- **Quantity:** 1
- **Also accepted:** Vishay Dale RS02B2R200FE12: another wirewound body
- **The other seller:** McMaster-Carr: not sold (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=749-AC03000002208JAC00CT-ND) | 749-AC03000002208JAC00CT-ND | each |  | 2026-11-29 | $1.02 each | 1,792 | the proposer's read; body 13.0 x 4.8; 23-week maker lead time past the stock |
| alternative | [Amazon](https://www.amazon.com/s?k=Vishay+AC03+2.2+ohm+3W+wirewound+resistor) | search "Vishay AC03 2.2 ohm 3W wirewound resistor" | each |  | a search, not opened |  | not confirmed |  |

Check:
- body length (at most 16; modelled as R_INRUSH[0]): on arrival, before wiring. Calipers. Outside it: Longer: it does not lie between its two saddles; use the listed part.
- body diameter (at most 6; modelled as R_INRUSH[1]): on arrival, before wiring. Calipers. Outside it: Fatter: it stands off its saddles; use the listed part.

### Resistor 2.2 kohm 0.6 W metal film

- **Defined by:** Vishay MRS25000C2201FCT00 (Vishay MRS25000C2201FCT00)
- **Quantity:** 1
- **Also accepted:** TE LR1F2K2: another maker
- **The other seller:** McMaster-Carr: not sold (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=BC4060CT-ND) | BC4060CT-ND | each |  | 2026-11-29 | $0.25 each | 4,085 | the proposer's read |
| alternative | [Amazon](https://www.amazon.com/s?k=Vishay+MRS25+2.2k+0.6W+metal+film+resistor) | search "Vishay MRS25 2.2k 0.6W metal film resistor" | each |  | a search, not opened |  | not confirmed |  |

### DC-DC 24 to 5 V isolated regulated, 3 W SIP8

- **Defined by:** Mean Well SPBW03F-05 (Mean Well SPBW03F-05)
- **Quantity:** 1
- **Also accepted:** Traco TMR 3-2411: same SIP8 pin-out
- **Also accepted:** RECOM RS3-2405S: only after the bench check
- **The other seller:** McMaster-Carr: not sold (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=SPBW03F-05) | 1866-4802-ND | each |  | 2026-11-29 | $8.25 each | 6,772 | the proposer's read |
| alternative | [Amazon](https://www.amazon.com/s?k=Mean+Well+SPBW03F-05) | search "Mean Well SPBW03F-05" | each |  | a search, not opened |  | not confirmed |  |

Check:
- body length (21.3 to 22.3; modelled as DCDC_5V[0]): on arrival. Calipers. Outside it: Use one of the three listed makers' parts: the carrier's fences are cut for this body.
- body thickness (at most 9.7; modelled as DCDC_5V[1]): on arrival. Calipers. Outside it: Use one of the three listed makers' parts.
- body height (at most 11.6; modelled as DCDC_5V[2]): on arrival. Calipers. Outside it: Use one of the three listed makers' parts.
- pin row from the marked face (3.2 to 3.5; modelled as DCDC_PIN_ROW): on arrival. Calipers. Outside it: Use one of the three listed makers' parts: the pins would miss their leads' lane.
- output on the bench (4.75 to 5.25): on arrival, before wiring. Meter at 24 V in. Outside it: The line driver is at risk: do not wire it in; return it.

### DC-DC 24 to 12 V isolated, 3 W SIP8

- **Defined by:** Mean Well SPBW03F-12 (Mean Well SPBW03F-12)
- **Quantity:** 1
- **Also accepted:** Traco TMR 3-2412: same SIP8 pin-out
- **Also accepted:** RECOM RS3-2412S: same SIP8 pin-out
- **The other seller:** McMaster-Carr: not sold (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=1866-4803-ND) | 1866-4803-ND | each |  | 2026-11-29 | $8.25 each | 3,977 | the proposer's read |
| alternative | [Amazon](https://www.amazon.com/s?k=Mean+Well+SPBW03F-12) | search "Mean Well SPBW03F-12" | each |  | a search, not opened |  | not confirmed |  |

Check:
- body length (21.3 to 22.3; modelled as DCDC_12V[0]): on arrival. Calipers. Outside it: Use one of the three listed makers' parts: the carrier's fences are cut for this body.
- body thickness (at most 9.7; modelled as DCDC_12V[1]): on arrival. Calipers. Outside it: Use one of the three listed makers' parts.
- body height (at most 11.6; modelled as DCDC_12V[2]): on arrival. Calipers. Outside it: Use one of the three listed makers' parts.
- pin row from the marked face (3.2 to 3.5; modelled as DCDC_PIN_ROW): on arrival. Calipers. Outside it: Use one of the three listed makers' parts: the pins would miss their leads' lane.

### WAGO 221-413 lever connector

- **Defined by:** WAGO 221-413 (WAGO 221-413)
- **Quantity:** 8
- **Also accepted:** McMaster-Carr 8904T12: three 24-12 AWG, orange lever, made in Germany, maker not named; 18.8 x 8.4 x 18.6 on its drawing (the proposer's read): hold it to the checks

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=2946-221-413-ND) | 2946-221-413-ND | each |  | 2026-11-29 | $0.76 each | 414,898 | the proposer's read |
| alternative | [McMaster-Carr](https://www.mcmaster.com/8904T12) | 8904T12 | pack of 10 | 1 x pack of 10 | 2026-11-29 | $7.26 per pack of 10 | not confirmed |  |

Check:
- width across the three entries (WAGO's sheets give 18.7 and 18.8) (18.7 to 18.8; modelled as WAGO_221[0]): on arrival. Calipers. Outside it: A copy of another size does not stand in the holder: use genuine WAGO 221-413.
- an open lever stands this far out of its face (at most 13.5; modelled as WAGO_LEVER): on arrival. Calipers. Outside it: Further: lift the holder out on its two screws to open that lever.

Not this: 221-413 copies of another size.

## Host link

### Adafruit 5335 CP2102N Friend, USB-C (CTRL)

- **Defined by:** Adafruit product 5335 (Adafruit 5335)
- **Quantity:** 1
- **The other seller:** McMaster-Carr: not sold (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=1528-5335-ND) | 1528-5335-ND | each |  | 2026-11-29 | $5.95 each | 1,436 | the proposer's read |
| alternative | [Amazon](https://www.amazon.com/s?k=Adafruit+5335+CP2102N+Friend+USB-C) | search "Adafruit 5335 CP2102N Friend USB-C" | each |  | a search, not opened |  | not confirmed |  |

Check:
- board thickness (the board lies component face down on two rails, so this only moves its bare face) (1.44 to 1.76; modelled as CTRL_ADAPTER[2]): on arrival. Calipers. Outside it: It will not slide into its grooves: pare the grooves' upper lips.
- the USB-C shell's middle over the component face (1.43 to 2.03; modelled as USB_C_AXIS_ABOVE_PCB): on arrival. Calipers: half the shell's height from the board. Outside it: The plug meets the window's edge: file that edge of the usb_plate's window.
- the shell's mouth past the board's edge (0.74 to 1.04; modelled as USB_C_MOUTH[0]): on arrival. Calipers. Outside it: Shorter: the socket stands further behind its window and the plug still mates; longer: pare the bar behind the board by the difference.
- nothing on the component face within 0.7 mm of either long edge (the rails lie there) (one of clear): on arrival. Look. Outside it: A part there: nick the rail under it with a knife.

### Parallax Prop Plug 32201 Rev E (Micro-B) (PROG)

- **Defined by:** Parallax 32201 (Parallax 32201)
- **Quantity:** 1
- **The other seller:** McMaster-Carr: not sold (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/detail/parallax-inc/32201/1774508) | 32201-ND | each |  | 2026-11-29 | $21.58 each | 41 | the proposer's read; the page does not state Rev E or Micro-B |
| alternative | [Amazon](https://www.amazon.com/s?k=Parallax+Prop+Plug+32201) | search "Parallax Prop Plug 32201" | each |  | a search, not opened |  | not confirmed |  |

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
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=1528-1965-ND) | 1528-1965-ND | each |  | 2026-11-29 | $3.95 each | 1,369 | the proposer's read |
| alternative | [McMaster-Carr](https://www.mcmaster.com/3104N34) | 3104N34 | pack of 10 |  | 2026-11-30 | $11.04 per pack of 10 | not confirmed |  |

### USB A to USB-C data cable (CTRL)

- **Defined by:** USB 2.0 A to C data cable (Adafruit 4474)
- **Quantity:** 1

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=1528-4474-ND) | 1528-4474-ND | each |  | 2026-11-29 | $4.95 each | 846 | Adafruit 4474, 3 ft; the proposer's read |
| alternative | [McMaster-Carr](https://www.mcmaster.com/4974T45) | 4974T45 | each |  | 2026-11-29 | $12.22 each | not confirmed | Eaton U038-003, 3 ft, double shielded |

Check:
- plug body width (at most 15; modelled as USB_C_OPEN[0]): before ordering. The listing or calipers. Outside it: Buy the part by another listing.
- plug body thickness (at most 9; modelled as USB_C_OPEN[1]): before ordering. The listing or calipers. Outside it: Buy the part by another listing.

### USB A to Micro-B data cable, not charge-only (PROG)

- **Defined by:** USB 2.0 A to Micro-B data cable (Lynn USB-AMB-MM-03)
- **Quantity:** 1

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/4974T171) | 4974T171 | each |  | 2026-11-29 | $2.54 each | in stock | Lynn USB-AMB-MM-03, 3 ft, data |
| alternative | [Digi-Key](https://www.digikey.com/en/products/result?keywords=1528-592-ND) | 1528-592-ND | each |  | 2026-11-29 | $2.95 each | not stocked; maker lead time 4 weeks | Adafruit 592 |

Check:
- plug body width (at most 10.6; modelled as USB_MICROB_PLUG[0]): before ordering. The listing or calipers. Outside it: Buy the part by another listing.
- plug body thickness (at most 8.5; modelled as USB_MICROB_PLUG[1]): before ordering. The listing or calipers. Outside it: Buy the part by another listing.

Not this: charge-only Micro-B cable.

## Wiring

### Shielded cable 6 x 28 AWG foil + drain, 3.25 mm (the force cable)

- **Defined by:** Alpha Wire 78106 (EcoCable Mini) (Alpha Wire 78106 SL199)
- **Quantity:** 1.5 m (1.1 m cut); 5 ft, by the foot
- **The other seller:** McMaster-Carr: its 3890N25 (5 x 28 AWG) has a braid and no drain wire (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/detail/alpha-wire/78106-SL199/4989270) | 216-78106SL199-DS-ND | foot |  | 2026-11-30 | $7.56/ft at 1, $6.754/ft at 5 ($33.77) | 4,842 ft |  |
| alternative | [Amazon](https://www.amazon.com/s?k=Alpha+Wire+78106+SL199+shielded+cable) | search "Alpha Wire 78106 SL199 shielded cable" | each |  | a search, not opened |  | not confirmed |  |

Check:
- outside diameter (at most 3.5; modelled as SIGNAL_CABLE_D): before ordering. A substitute: 5 or more cores 28-26 AWG, overall shield with drain. Outside it: Buy the part by another listing.

### Hook-up wire UL1007 26 AWG 7/34 stranded, six colours or more

- **Defined by:** UL style 1007 26 AWG
- **Quantity:** 27 m (21.5 m cut); 6 x 25 ft spools, one of each of six colours (7.6 m of a colour at the most)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/8054T11) | 8054T11 | 25 ft spool |  | 2026-11-30 | $3.22 per 25 ft spool | not confirmed | 7/34, AWM 1007/1569, 0.05 in OD; choose the colour on the page |
| alternative | [Digi-Key](https://www.digikey.com/en/products/result?keywords=A3049B-100-ND) | A3049B-100-ND | 100 ft spool |  | 2026-11-29 | $73.19 per 100 ft | 324 | Alpha Wire 3049 BK005; one spool per colour |

Check:
- insulation diameter (at most 1.3; modelled as HOOKUP_D[0.14]): before ordering. The datasheet. Outside it: Buy the part by another listing.

Not this: silicone wire.

### Hook-up wire UL1007 22 AWG stranded, red and black

- **Defined by:** UL style 1007 22 AWG
- **Quantity:** 4 m (2.8 m cut); 2 x 25 ft spools, one red and one black

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/8054T13) | 8054T13 | 25 ft spool |  | 2026-11-30 | $3.91 per 25 ft spool | not confirmed | 7/30, AWM 1007/1569, 0.06 in OD; choose the colour on the page |
| alternative | [Digi-Key](https://www.digikey.com/en/products/result?keywords=1528-3068-ND+%2B+1528-1753-ND) | 1528-3068-ND + 1528-1753-ND | 25 ft spool |  | 2026-11-30 | $2.95 each | red 6, black 48 | Adafruit 3068 red and 2976 black: UL AWM 1007, 300 V, 80 C, 1.6 OD (Adafruit's page) |

Check:
- insulation diameter (at most 1.6; modelled as HOOKUP_D[0.34]): before ordering. The listing. Outside it: Buy the part by another listing.

### Hook-up wire UL1007 18 AWG stranded, red, black, green

- **Defined by:** UL style 1007 18 AWG
- **Quantity:** 3.5 m (2.5 m cut); 3 x 25 ft spools, one each of red, black and green
- **Note:** Green-yellow is not required.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/8054T15) | 8054T15 | 25 ft spool |  | 2026-11-30 | $6.24 per 25 ft spool | not confirmed | 16/30, AWM 1007/1569, 0.08 in OD; choose the colour on the page |
| alternative | [Digi-Key](https://www.digikey.com/en/products/detail/alpha-wire/3055-BK005/204410) | A2064B-100-ND | 100 ft spool |  | 2026-11-29 | $116.74 per 100 ft | 275 | Alpha Wire 3055 BK005 |

Check:
- insulation diameter (at most 2.3; modelled as HOOKUP_D[0.75]): before ordering. The listing. Outside it: Buy the part by another listing.

### Molex Micro-Fit 3.0 receptacle housing, 2 x 2, 43025-0400

- **Defined by:** Molex 43025-0400 (Molex 43025-0400)
- **Quantity:** see note
- **The other seller:** McMaster-Carr: not sold (2026-11-29)
- **Note:** Edge field connectors.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=WM1784-ND) | WM1784-ND | each |  | 2026-11-29 | $0.42 each | 206,168 |  |
| alternative | [Amazon](https://www.amazon.com/s?k=Molex+Micro-Fit+3.0+43025-0400+receptacle+housing) | search "Molex Micro-Fit 3.0 43025-0400 receptacle housing" | each |  | a search, not opened |  | not confirmed |  |

### Molex Micro-Fit 3.0 receptacle housing, 2 x 3, 43025-0600

- **Defined by:** Molex 43025-0600 (Molex 43025-0600)
- **Quantity:** see note
- **The other seller:** McMaster-Carr: not sold (2026-11-29)
- **Note:** Edge field connectors, the J4 lead among them.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=WM1785-ND) | WM1785-ND | each |  | 2026-11-29 | $0.51 each | 146,671 |  |
| alternative | [Amazon](https://www.amazon.com/s?k=Molex+43025-0600+Micro-Fit+3.0+housing) | search "Molex 43025-0600 Micro-Fit 3.0 housing" | each |  | a search, not opened |  | not confirmed |  |

### Molex Micro-Fit 3.0 receptacle housing, 2 x 5, 43025-1000

- **Defined by:** Molex 43025-1000 (Molex 43025-1000)
- **Quantity:** see note
- **The other seller:** McMaster-Carr: not sold (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=WM1787-ND) | WM1787-ND | each |  | 2026-11-29 | $0.75 each | 61,547 |  |
| alternative | [Amazon](https://www.amazon.com/s?k=Molex+43025-1000+Micro-Fit+3.0+housing) | search "Molex 43025-1000 Micro-Fit 3.0 housing" | each |  | a search, not opened |  | not confirmed |  |

### Molex Micro-Fit 3.0 receptacle housing, 1 x 3, 43645-0300

- **Defined by:** Molex 43645-0300 (Molex 43645-0300)
- **Quantity:** see note
- **The other seller:** McMaster-Carr: not sold (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=WM1846-ND) | WM1846-ND | each |  | 2026-11-29 | $0.42 each | 154,532 |  |
| alternative | [Amazon](https://www.amazon.com/s?k=Molex+43645-0300+Micro-Fit+1x3+housing) | search "Molex 43645-0300 Micro-Fit 1x3 housing" | each |  | a search, not opened |  | not confirmed |  |

### Molex Micro-Fit 3.0 female crimp terminal, 26-30 AWG

- **Defined by:** Molex 43030-0010 (Molex 43030-0010)
- **Quantity:** 100
- **The other seller:** McMaster-Carr: not sold (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=WM1838-ND) | WM1838-ND | each |  | 2026-11-29 | $0.20 at 1, $0.1456 at 100 | 174,282 |  |
| alternative | [Amazon](https://www.amazon.com/s?k=Molex+43030-0010+Micro-Fit+crimp+terminal+26-30+AWG) | search "Molex 43030-0010 Micro-Fit crimp terminal 26-30 AWG" | each |  | a search, not opened |  | not confirmed |  |

Not this: 43030-0001 / 43030-0007 (20-24 AWG).

### Molex SL housing 50-57-9402 (DS2 Addon J2)

- **Defined by:** Molex 50-57-9402 (Molex 50-57-9402)
- **Quantity:** see note
- **The other seller:** McMaster-Carr: not sold (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=WM2900-ND) | WM2900-ND | each |  | 2026-11-29 | $0.32 each | 84,448 |  |
| alternative | [Amazon](https://www.amazon.com/s?k=Molex+50-57-9402+SL+2+position+housing) | search "Molex 50-57-9402 SL 2 position housing" | each |  | a search, not opened |  | not confirmed |  |

### Molex SL crimp contact 16-02-0103 (DS2 Addon J2)

- **Defined by:** Molex 16-02-0103 (Molex 16-02-0103)
- **Quantity:** 10
- **The other seller:** McMaster-Carr: not sold (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=WM2512-ND) | WM2512-ND | each |  | 2026-11-29 | $0.25 at 1, $0.212 at 10 | 222,262 |  |
| alternative | [Amazon](https://www.amazon.com/s?k=Molex+16-02-0103+SL+crimp+contact) | search "Molex 16-02-0103 SL crimp contact" | each |  | a search, not opened |  | not confirmed |  |

### 2.54 mm crimp housing 1 x 3

- **Defined by:** Harwin M20-1060300 (Harwin M20-1060300)
- **Quantity:** see note
- **The other seller:** McMaster-Carr: not sold (2026-11-29)
- **Note:** Do not mix a kit's contacts with Harwin housings.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=952-2228-ND) | 952-2228-ND | each |  | 2026-11-29 | $0.15 each | 19,197 |  |
| alternative | [Amazon](https://www.amazon.com/s?k=Harwin+M20-1060300+crimp+housing) | search "Harwin M20-1060300 crimp housing" | each |  | a search, not opened |  | not confirmed |  |

### 2.54 mm crimp housing 1 x 4

- **Defined by:** Harwin M20-1060400 (Harwin M20-1060400)
- **Quantity:** see note
- **The other seller:** McMaster-Carr: not sold (2026-11-29)
- **Note:** Do not mix a kit's contacts with Harwin housings.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=952-2229-ND) | 952-2229-ND | each |  | 2026-11-29 | $0.22 each | 35,795 |  |
| alternative | [Amazon](https://www.amazon.com/s?k=Harwin+M20-1060400+crimp+housing) | search "Harwin M20-1060400 crimp housing" | each |  | a search, not opened |  | not confirmed |  |

### 2.54 mm crimp housing 1 x 5

- **Defined by:** Harwin M20-1060500 (Harwin M20-1060500)
- **Quantity:** see note
- **The other seller:** McMaster-Carr: not sold (2026-11-29)
- **Note:** Do not mix a kit's contacts with Harwin housings. Order it first: back-ordered.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=952-2230-ND) | 952-2230-ND | each |  | 2026-11-29 | $0.24 each | 0; 1,000 due 02-Feb-2027 |  |
| alternative | [Amazon](https://www.amazon.com/s?k=Harwin+M20-1060500+crimp+housing) | search "Harwin M20-1060500 crimp housing" | each |  | a search, not opened |  | not confirmed |  |

### 2.54 mm crimp contact, female

- **Defined by:** Harwin M20-1160042 (Harwin M20-1160042)
- **Quantity:** 25
- **The other seller:** McMaster-Carr: not sold (2026-11-29)
- **Note:** Sleeve 28 AWG cores.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=952-M20-1160042CT-ND) | 952-M20-1160042CT-ND | each |  | 2026-11-29 | $0.10 at 1, $0.08 at 25 | 231,824 |  |
| alternative | [Amazon](https://www.amazon.com/s?k=Harwin+M20-1160042+crimp+contact) | search "Harwin M20-1160042 crimp contact" | each |  | a search, not opened |  | not confirmed |  |

### Quick-connect receptacle 0.187 x 0.032 in, fully insulated, 22-18 AWG, red

- **Defined by:** TE 2-520193-2 (TE Connectivity 2-520193-2)
- **Quantity:** see note
- **The other seller:** McMaster-Carr: its 0.187 x 0.032 female, 7060K302, is insulated on the barrel only (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=A27806CT-ND) | A27806CT-ND | each |  | 2026-11-29 | $0.31 at 1 | 156,343 |  |
| alternative | [Amazon](https://www.amazon.com/s?k=TE+2-520193-2+fully+insulated+0.187+x+0.032+female+quick+disconnect) | search "TE 2-520193-2 fully insulated 0.187 x 0.032 female quick disconnect" | each |  | a search, not opened |  | not confirmed |  |

Not this: 0.020 in tab quick-connect; barrel-insulated quick-connect.

### Butt splice 22-16 AWG, red

- **Defined by:** TE 320559 (TE Connectivity 320559)
- **Quantity:** see note
- **Also accepted:** McMaster-Carr 7227K22: nylon, fully insulated, 22-18 AWG, red

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/detail/te-connectivity-amp-connectors/320559/20588) | A1069-ND | each |  | 2026-11-29 | $1.31 at 1, $1.115 at 10 | 24,209 |  |
| alternative | [McMaster-Carr](https://www.mcmaster.com/7227K22) | 7227K22 | pack of 50 |  | 2026-11-29 | $17.09 per pack of 50 | not confirmed |  |

### Ferrule DIN 46228-4, 0.14 mm2, grey

- **Defined by:** DIN 46228-4 insulated, 0.14 mm2 (Phoenix Contact 3203011)
- **Quantity:** see note
- **Note:** Pull-test every 0.14.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/detail/phoenix-contact/3203011/3596771) | 277-7433-ND | each |  | 2026-11-29 | $0.38 each | 26,459 |  |
| alternative | [McMaster-Carr](https://www.mcmaster.com/7950K151) | 7950K151 | pack of 100 |  | 2026-11-29 | $14.03 per pack of 100 | not confirmed | 28-26 AWG, grey |

### Ferrule DIN 46228-4, 0.34 mm2

- **Defined by:** DIN 46228-4 insulated, 0.34 mm2 (Phoenix Contact 3203066)
- **Quantity:** see note

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=277-2160-ND) | 277-2160-ND | each |  | 2026-11-29 | $0.32 each | 122,706 |  |
| alternative | [McMaster-Carr](https://www.mcmaster.com/7950K15) | 7950K15 | pack of 100 |  | 2026-11-29 | $7.08 per pack of 100 | not confirmed | 22-20 AWG, grey |

### Ferrule DIN 46228-4, 0.75 mm2 (18 AWG)

- **Defined by:** DIN 46228-4 insulated, 0.75 mm2 (Phoenix Contact 3200519)
- **Quantity:** see note
- **The other seller:** McMaster-Carr: sizes its DIN 46228-4 ferrules by AWG and names no mm2; its 18 AWG ones (7950K71-74 red, 7950K154-155 yellow) are what the 1.0 mm2 record buys; none is offered as 0.75 mm2 (2026-11-30)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/detail/phoenix-contact/3200519/349935) | 277-2186-ND | each |  | 2026-11-29 | $0.18 each | 74,657 |  |
| alternative | [Amazon](https://www.amazon.com/s?k=DIN+46228-4+insulated+wire+ferrule+0.75+mm2) | search "DIN 46228-4 insulated wire ferrule 0.75 mm2" | each |  | a search, not opened |  | not confirmed |  |

### Ferrule DIN 46228-4, 1.0 mm2 (18 AWG if needed)

- **Defined by:** DIN 46228-4 insulated, 1.0 mm2 (Phoenix Contact 3200030)
- **Quantity:** see note

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/detail/phoenix-contact/3200030/349907) | 277-2188-ND | each |  | 2026-11-29 | $0.18 each | 328,850 |  |
| alternative | [McMaster-Carr](https://www.mcmaster.com/7950K72) | 7950K72 | pack of 100 |  | 2026-11-30 | $7.52 per pack of 100 | not confirmed | for one 18 AWG wire, red, 0.31 in pin, UL Listed |

### Heat-shrink 2:1 polyolefin assortment 1.5-6.5 mm

- **Defined by:** UL 224 polyolefin 2:1
- **Quantity:** 1

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/7496K21) | 7496K21 | 45-piece assortment |  | 2026-11-29 | $43.36 each | not confirmed | black, 1.3-19 mm before shrinking |
| alternative | [Digi-Key](https://www.digikey.com/en/products/detail/qualtek/Q2-F-QK4-11-6IN-141/1210359) | Q2F15-KIT-ND | 141-piece kit |  | 2026-11-29 | $31.47 each | 386 | Qualtek Q2-F-QK4-11-6IN-141 |

### Heat-shrink 2:1 polyolefin, white, 3/16 in (labels)

- **Defined by:** SAE AMS-DTL-23053/5 class 1 polyolefin 2:1, 3/16 in, white
- **Quantity:** 1 x 4 ft

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/7856K142) | 7856K142 | 4 ft length |  | 2026-11-29 | $4.19 each | not confirmed | order by 7856K142: 7856K264 is the colour family |
| alternative | [Digi-Key](https://www.digikey.com/en/products/detail/alpha-wire/F2213-16-WH103/3718376) | F2213/16WH103-ND | 4 ft length |  | 2026-11-29 | $6.89 each | 444; 28-week lead time past it | Alpha Wire FIT-221 3/16 white |

### Ring terminal #10 / M5, 22-18 AWG, red

- **Defined by:** Panduit PV18-10R (Panduit PV18-10R)
- **Quantity:** see note
- **Also accepted:** McMaster-Carr 7113K98: #10, 22-18 AWG, red vinyl

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=298-10080-ND) | 298-10080-ND | each |  | 2026-11-29 | $0.79 at 1 | 15,518 | PV18-10R-CY: -CY is the packaging |
| alternative | [McMaster-Carr](https://www.mcmaster.com/7113K98) | 7113K98 | pack of 100 |  | 2026-11-29 | $29.94 per pack of 100 | not confirmed |  |

### Cable tie nylon, 4 in (102 mm) x 0.10 in (2.5 mm), 18 lbf, black

- **Defined by:** MS3367-4 (SAE AS33671) nylon cable tie, 4 in x 0.10 in x 0.04 in, 18 lbf
- **Quantity:** 90 (59 tie points); 1 x pack of 100
- **Also accepted:** Panduit PLT1M-C0: 100 x 2.5, 18 lb, the tie the saddles' slots are drawn round

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/7130K52) | 7130K52 | pack of 100 | 1 x pack of 100 | 2026-11-30 | $3.59 per pack of 100 | not confirmed | UV resistant, UL 62275 Type 21 |
| alternative | [Digi-Key](https://www.digikey.com/en/products/result?keywords=298-1040-ND) | 298-1040-ND | each |  | 2026-11-29 | $0.31 at 1, $0.2677 at 100 | 90,407 |  |

### Cable tie nylon 6.6, 290 x 3.6 mm

- **Defined by:** Panduit PLT3I-C0 (Panduit PLT3I-C0)
- **Quantity:** see note
- **Also accepted:** McMaster-Carr 7130K727: 356 x 3.56 x 1.27, black, 40 lbf

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Digi-Key](https://www.digikey.com/en/products/result?keywords=298-1052-ND) | 298-1052-ND | each |  | 2026-11-29 | $0.66 at 1, $0.568 at 100 | 10,336 |  |
| alternative | [McMaster-Carr](https://www.mcmaster.com/7130K727) | 7130K727 | pack of 100 |  | 2026-11-29 | $14.00 per pack of 100 | not confirmed |  |

Check:
- tie width 3.5-3.7 mm: the arches' tunnel takes the widest (at least 3.7; modelled as TIE_TUNNEL[0]): before ordering. The listing. Outside it: Buy the part by another listing.

## Fasteners

### M2 x 16 socket head, 12.9 black

- **Defined by:** ISO 4762 M2 x 16
- **Quantity:** 8; 1 x pack of 100
- **The other seller:** Digi-Key: its socket head screws are Essentra PEEK, no steel to this standard (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/91290A047) | 91290A047 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $14.20 per pack of 100 | not confirmed |  |
| alternative | [Amazon](https://www.amazon.com/s?k=M2+x+16mm+socket+head+cap+screw+12.9+black+oxide+ISO+4762) | search "M2 x 16mm socket head cap screw 12.9 black oxide ISO 4762" | each |  | a search, not opened |  | not confirmed |  |

### M3 x 6 socket head, 12.9 black

- **Defined by:** ISO 4762 M3 x 6
- **Quantity:** 4; 1 x pack of 100
- **The other seller:** Digi-Key: its socket head screws are Essentra PEEK, no steel to this standard (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/91290A111) | 91290A111 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $11.59 per pack of 100 | not confirmed |  |
| alternative | [Amazon](https://www.amazon.com/s?k=M3+x+6mm+socket+head+cap+screw+12.9+black+oxide+ISO+4762) | search "M3 x 6mm socket head cap screw 12.9 black oxide ISO 4762" | each |  | a search, not opened |  | not confirmed |  |

### M3 x 8 socket head, 12.9 black

- **Defined by:** ISO 4762 M3 x 8
- **Quantity:** 16; 1 x pack of 100
- **The other seller:** Digi-Key: its socket head screws are Essentra PEEK, no steel to this standard (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/91290A400) | 91290A400 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $6.48 per pack of 100 | not confirmed |  |
| alternative | [Amazon](https://www.amazon.com/s?k=M3+x+8mm+socket+head+cap+screw+12.9+black+oxide+ISO+4762) | search "M3 x 8mm socket head cap screw 12.9 black oxide ISO 4762" | each |  | a search, not opened |  | not confirmed |  |

### M3 x 10 socket head, 12.9 black

- **Defined by:** ISO 4762 M3 x 10
- **Quantity:** 19; 1 x pack of 100
- **The other seller:** Digi-Key: its socket head screws are Essentra PEEK, no steel to this standard (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/91290A115) | 91290A115 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $13.23 per pack of 100 | not confirmed |  |
| alternative | [Amazon](https://www.amazon.com/s?k=M3+x+10mm+socket+head+cap+screw+12.9+black+oxide+ISO+4762) | search "M3 x 10mm socket head cap screw 12.9 black oxide ISO 4762" | each |  | a search, not opened |  | not confirmed |  |

### M3 x 12 socket head, 12.9 black

- **Defined by:** ISO 4762 M3 x 12
- **Quantity:** 29; 1 x pack of 100
- **The other seller:** Digi-Key: its socket head screws are Essentra PEEK, no steel to this standard (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/91290A500) | 91290A500 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $5.87 per pack of 100 | not confirmed |  |
| alternative | [Amazon](https://www.amazon.com/s?k=M3+x+12mm+socket+head+cap+screw+12.9+black+oxide+ISO+4762) | search "M3 x 12mm socket head cap screw 12.9 black oxide ISO 4762" | each |  | a search, not opened |  | not confirmed |  |

Check:
- rail counterbore under 4.0 deep: use M3 x 14 on the rail (at least 4; modelled as RAIL_CBORE[1]): on arrival. Depth gauge on the rail. Outside it: Shallower: use M3 x 14 on the rail (McMaster-Carr 91290A600).

### M3 x 16 socket head, 12.9 black

- **Defined by:** ISO 4762 M3 x 16
- **Quantity:** 4; 1 x pack of 100
- **The other seller:** Digi-Key: its socket head screws are Essentra PEEK, no steel to this standard (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/91290A120) | 91290A120 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $12.22 per pack of 100 | not confirmed |  |
| alternative | [Amazon](https://www.amazon.com/s?k=M3+x+16mm+socket+head+cap+screw+12.9+black+oxide+ISO+4762) | search "M3 x 16mm socket head cap screw 12.9 black oxide ISO 4762" | each |  | a search, not opened |  | not confirmed |  |

### M3 x 25 socket head, 12.9 black

- **Defined by:** ISO 4762 M3 x 25
- **Quantity:** 1; 1 x pack of 100
- **The other seller:** Digi-Key: its socket head screws are Essentra PEEK, no steel to this standard (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/91290A125) | 91290A125 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $17.78 per pack of 100 | not confirmed | 18 mm of thread: the lug and the floor put 9.35 between head and nut, so it reaches |
| alternative | [Amazon](https://www.amazon.com/s?k=M3+x+25mm+socket+head+cap+screw+12.9+black+oxide+ISO+4762) | search "M3 x 25mm socket head cap screw 12.9 black oxide ISO 4762" | each |  | a search, not opened |  | not confirmed |  |

### M3 x 45 socket head, 12.9 black

- **Defined by:** ISO 4762 M3 x 45
- **Quantity:** 4; 1 x pack of 25
- **The other seller:** Digi-Key: its socket head screws are Essentra PEEK, no steel to this standard (2026-11-29)
- **Note:** Any thread length.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/91290A079) | 91290A079 | pack of 25 | 1 x pack of 25 | 2026-11-29 | $3.96 per pack of 25 | not confirmed | 18 mm of thread: the tie nut sits in its last 3.4 |
| alternative | [Amazon](https://www.amazon.com/s?k=M3+x+45mm+socket+head+cap+screw+12.9+black+oxide+ISO+4762) | search "M3 x 45mm socket head cap screw 12.9 black oxide ISO 4762" | each |  | a search, not opened |  | not confirmed |  |

### Dowel pin 3 m6 x 32, hardened, black

- **Defined by:** DIN 6325 / ISO 8734 3 m6 x 32, black oxide
- **Quantity:** 4; 1 x pack of 25
- **The other seller:** Digi-Key: none found (2026-11-29)
- **Note:** McMaster lists no black-oxide 3 x 32 (2026-11-29): buy the bright ones and blacken them.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/91595A138) | 91595A138 | pack of 25 | 1 x pack of 25 | 2026-11-29 | $12.05 per pack of 25 | not confirmed | 52100 steel, HRC 52, bright |
| alternative | [Amazon](https://www.amazon.com/s?k=3mm+x+32mm+dowel+pin+m6+hardened) | search "3mm x 32mm dowel pin m6 hardened" | each |  | a search, not opened |  | not confirmed |  |

Check:
- black: blacken a bright pin before it is pressed in (degrease, then cold blue: the black paint record's named alternative for bare steel) (one of black): on arrival. Look: no bright steel at the jaw faces. Outside it: Bright: cold-blue it before pressing it in.

Not this: DIN 7 soft dowel.

### M4 x 16 socket head, 12.9 black

- **Defined by:** ISO 4762 M4 x 16
- **Quantity:** 6; 1 x pack of 100
- **The other seller:** Digi-Key: its socket head screws are Essentra PEEK, no steel to this standard (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/91290A154) | 91290A154 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $13.72 per pack of 100 | not confirmed |  |
| alternative | [Amazon](https://www.amazon.com/s?k=M4+x+16mm+socket+head+cap+screw+12.9+black+oxide+ISO+4762) | search "M4 x 16mm socket head cap screw 12.9 black oxide ISO 4762" | each |  | a search, not opened |  | not confirmed |  |

### M5 x 16 flanged button head, black

- **Defined by:** ISO 7380-2 M5 x 16
- **Quantity:** 10; 1 x pack of 25
- **The other seller:** Digi-Key: its socket head screws are Essentra PEEK, no steel to this standard (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/92137A420) | 92137A420 | pack of 25 | 1 x pack of 25 | 2026-11-29 | $10.24 per pack of 25 | delivers in 1-3 weeks | class 10.9, flange 11.8, head 8.8 x 2.75 |
| alternative | [Amazon](https://www.amazon.com/s?k=M5+x+16mm+flanged+button+head+socket+screw+ISO+7380-2+black) | search "M5 x 16mm flanged button head socket screw ISO 7380-2 black" | each |  | a search, not opened |  | not confirmed |  |

Check:
- flange diameter over the bracket's 8.3 hole (11.1 to 11.8; modelled as FLANGE_HEAD[M5][0]): on arrival. Calipers. Outside it: A smaller flange sinks into the bracket's hole: add an M5 washer; a larger one: use the ISO 7380-2 screw.

### M5 x 16 socket head, 12.9 black

- **Defined by:** ISO 4762 M5 x 16
- **Quantity:** 29; 1 x pack of 100
- **The other seller:** Digi-Key: its socket head screws are Essentra PEEK, no steel to this standard (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/91290A232) | 91290A232 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $17.27 per pack of 100 | not confirmed |  |
| alternative | [Amazon](https://www.amazon.com/s?k=M5+x+16mm+socket+head+cap+screw+12.9+black+oxide+ISO+4762) | search "M5 x 16mm socket head cap screw 12.9 black oxide ISO 4762" | each |  | a search, not opened |  | not confirmed |  |

### M5 x 16 countersunk, 10.9 black

- **Defined by:** ISO 10642 M5 x 16
- **Quantity:** 10; 1 x pack of 100
- **The other seller:** Digi-Key: its socket head screws are Essentra PEEK, no steel to this standard (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/91294A212) | 91294A212 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $10.56 per pack of 100 | not confirmed | head 10 x 2.8 |
| alternative | [Amazon](https://www.amazon.com/s?k=M5+x+16mm+flat+head+socket+cap+screw+10.9+black+ISO+10642) | search "M5 x 16mm flat head socket cap screw 10.9 black ISO 10642" | each |  | a search, not opened |  | not confirmed |  |

### M5 x 25 countersunk, 10.9 black

- **Defined by:** ISO 10642 M5 x 25
- **Quantity:** 8; 1 x pack of 100
- **The other seller:** Digi-Key: its socket head screws are Essentra PEEK, no steel to this standard (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/91294A216) | 91294A216 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $12.47 per pack of 100 | not confirmed | head 10 x 2.8 |
| alternative | [Amazon](https://www.amazon.com/s?k=M5+x+25mm+flat+head+socket+cap+screw+10.9+black+ISO+10642) | search "M5 x 25mm flat head socket cap screw 10.9 black ISO 10642" | each |  | a search, not opened |  | not confirmed |  |

### M6 x 30 hex head, fully threaded, 8.8

- **Defined by:** ISO 4017 M6 x 30
- **Quantity:** 2; 1 x pack of 50
- **The other seller:** Digi-Key: its one M6 x 30 hex is a Marketplace item sold by the 1,000 (2026-11-29)
- **Note:** Paint the zinc black.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/91280A338) | 91280A338 | pack of 50 | 1 x pack of 50 | 2026-11-29 | $10.87 per pack of 50 | not confirmed | zinc-plated, 10 AF x 4 |
| alternative | [Amazon](https://www.amazon.com/s?k=M6+x+30mm+hex+head+bolt+fully+threaded+8.8+DIN+933) | search "M6 x 30mm hex head bolt fully threaded 8.8 DIN 933" | each |  | a search, not opened |  | not confirmed |  |

Check:
- fully threaded (one of full thread): before ordering. The listing. Outside it: Buy the part by another listing.

## Nuts and washers

### M2 hex nut, black

- **Defined by:** ISO 4032 / DIN 934 M2
- **Quantity:** 8; 1 x pack of 50
- **Note:** Paint the zinc ones black.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/90593A024) | 90593A024 | pack of 50 | 1 x pack of 50 | 2026-11-29 | $7.35 per pack of 50 | not confirmed |  |
| alternative | [Digi-Key](https://www.digikey.com/en/products/result?keywords=H761-ND) | H761-ND | each |  | 2026-11-29 |  | not confirmed | B&F MHNZ 002, zinc, 100 minimum; thickness not listed |

### M3 hex nut

- **Defined by:** ISO 4032 M3
- **Quantity:** 42; 1 x pack of 100
- **Note:** Black-oxide 90593A001 for the four tie nuts that show.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/90591A250) | 90591A250 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $3.06 per pack of 100 | not confirmed |  |
| alternative | [Digi-Key](https://www.digikey.com/en/products/result?keywords=36-4708-ND) | 36-4708-ND | each |  | 2026-11-29 |  | not confirmed | Keystone 4708, zinc; listed 5.51 across flats: check three |

Check:
- across flats (ISO 4032: 5.32 to 5.5) (5.32 to 5.5; modelled as NUT_AF[M3]): on arrival. Calipers on three. Outside it: Larger than 5.5: it does not enter its pockets; use nuts from another batch.

### M4 hex nut

- **Defined by:** ISO 4032 M4
- **Quantity:** 4; 1 x pack of 100

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/90591A255) | 90591A255 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $3.39 per pack of 100 | not confirmed |  |
| alternative | [Digi-Key](https://www.digikey.com/en/products/result?keywords=H763-ND) | H763-ND | each |  | 2026-11-29 |  | not confirmed | B&F MHNZ 004, zinc; thickness not listed |

### M5 hex nut (the foot screws)

- **Defined by:** ISO 4032 / DIN 934 M5
- **Quantity:** 4; 1 x pack of 100

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/90591A260) | 90591A260 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $3.88 per pack of 100 | not confirmed |  |
| alternative | [Digi-Key](https://www.digikey.com/en/products/result?keywords=H764-ND) | H764-ND | each |  | 2026-11-29 |  | not confirmed | B&F MHNZ 005, zinc; thickness not listed |

### M6 hex nut

- **Defined by:** ISO 4032 / DIN 934 M6
- **Quantity:** 2; 1 x pack of 100

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/90591A151) | 90591A151 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $3.42 per pack of 100 | not confirmed |  |
| alternative | [Digi-Key](https://www.digikey.com/en/products/result?keywords=H765-ND) | H765-ND | each |  | 2026-11-29 |  | not confirmed | B&F MHNZ 006, zinc; thickness not listed |

### M6 thin square nut 10 x 3.2

- **Defined by:** DIN 562 M6
- **Quantity:** 2; 1 x pack of 100
- **The other seller:** Digi-Key: none found (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/97259A104) | 97259A104 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $18.40 per pack of 100 | not confirmed | class 04 steel, zinc |
| alternative | [Amazon](https://www.amazon.com/s?k=M6+thin+square+nut+DIN+562) | search "M6 thin square nut DIN 562" | each |  | a search, not opened |  | not confirmed |  |

Check:
- across flats (9.64 to 10; modelled as KNOB_NUT_AF): on arrival. Calipers. Outside it: Larger: file two flats; smaller: it turns in its trap, use a DIN 562 nut.
- thickness (2.9 to 3.2; modelled as KNOB_NUT_H): on arrival. Calipers. Outside it: Thicker: it does not enter the knob's slit; use a DIN 562 nut.

Not this: DIN 557 square nut.

### M5 washer 5.3 x 10 x 1.0

- **Defined by:** ISO 7089 M5
- **Quantity:** 12; 1 x pack of 100

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/91166A240) | 91166A240 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $3.09 per pack of 100 | not confirmed |  |
| alternative | [Digi-Key](https://www.digikey.com/en/products/result?keywords=H769-ND) | H769-ND | each |  | 2026-11-29 |  | not confirmed | B&F MFWZ 005, zinc; thickness not listed |

### M3 washer 3.2 x 7 x 0.5

- **Defined by:** ISO 7089 M3
- **Quantity:** 10; 1 x pack of 100

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/91166A210) | 91166A210 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $2.97 per pack of 100 | not confirmed | zinc; black-oxide 98269A420 for the eight under the tie heads that show |
| alternative | [Digi-Key](https://www.digikey.com/en/products/result?keywords=H767-ND) | H767-ND | each |  | 2026-11-29 | $0.0194 at 100 | 42,833 | B&F MFWZ 003, zinc, listed 0.53 thick |

Check:
- nominal thickness 0.5 (a 0.8 does not enter the slit) (at most 0.5): before ordering. The listing. Outside it: Buy the part by another listing.

### M3 washer 9 x 0.8 (DIN rail screws)

- **Defined by:** ISO 7093-1 M3
- **Quantity:** 2; 1 x pack of 100
- **The other seller:** Digi-Key: none found (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/91116A120) | 91116A120 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $4.81 per pack of 100 | not confirmed | 18-8 stainless, DIN 9021, 3.2 x 9.0, 0.7-0.9 thick |
| alternative | [Amazon](https://www.amazon.com/s?k=M3+x+9mm+flat+washer+0.8+DIN+9021) | search "M3 x 9mm flat washer 0.8 DIN 9021" | each |  | a search, not opened |  | not confirmed |  |

Check:
- thickness (0.7 to 0.9): on arrival. Calipers. Outside it: Thinner: add a second; thicker: the screw's tip is 0.1 short per 0.1 over, still inside its nut up to 1.2.

### M5 serrated washer

- **Defined by:** DIN 6797 J M5
- **Quantity:** 1; 1 x pack of 100
- **The other seller:** Digi-Key: none found (2026-11-29)

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/93925A420) | 93925A420 | pack of 100 | 1 x pack of 100 | 2026-11-29 | $4.38 per pack of 100 | not confirmed | zinc: it bonds the frame better than black oxide |
| alternative | [Amazon](https://www.amazon.com/s?k=M5+internal+tooth+lock+washer+DIN+6797) | search "M5 internal tooth lock washer DIN 6797" | each |  | a search, not opened |  | not confirmed |  |

## Consumables

### PETG 1.75 mm, charcoal, one maker and colour

- **Defined by:** PETG 1.75 mm filament (Prusa Research Prusament PETG Anthracite Grey)
- **Quantity:** 3 x 1 kg in one order
- **Bought elsewhere.** McMaster sells no grey PETG (static-dissipative black 3667N11, carbon-filled 3462N1 and clear); Digi-Key's Fabru PUREFIL anthracite (4301-100899-ND) shows 0 stock and takes no backorders (2026-11-29). The builder prints the parts: any charcoal PETG will do, no model dimension depends on it.
- **Note:** One order: shades differ between batches.
- **Budget option** (optional, see 'Budget build'): PETG 1.75 mm, 1 kg spools, grey, all three from one maker, colour and order: Zyltech High Speed High Flow PETG, Gray

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Prusa Research shop](https://www.prusa3d.com/product/prusament-petg-anthracite-grey-1kg/) | Prusament PETG Anthracite Grey 1kg | 1 kg spool |  | 2026-11-30 | $23.99 each (a sale; regular $29.99) | in stock | US shipping; preparation 4-7 business days |
| alternative | [Amazon](https://www.amazon.com/s?k=Prusament+PETG+Anthracite+Grey+1kg) | search "Prusament PETG Anthracite Grey 1kg" | each |  | a search, not opened |  | not confirmed |  |
| budget | [Zyltech](https://www.zyltech.com/high-speed-high-flow-petg-3d-printer-filament-1-75mm-1-kg-2-2-lbs/) | FMT-PETG-HF-GRY | 1 kg spool |  | 2026-11-30 | $16.95 each, $16.41 each for 3 | in stock | choose Gray; Zyltech does not say how dark its grey is |
| budget backup | [SUNLU](https://store.sunlu.com/products/petg-v2-3d-printer-filament-1kg) | PETG 2.0 Grey | 1 kg spool |  | 2026-11-30 | $13.99 each (a sale), shipped to the USA | available | 1.75 +/- 0.02; free shipping over $40 |

### PETG 1.75 mm, light grey

- **Defined by:** PETG 1.75 mm filament (Prusa Research Prusament PETG Urban Grey)
- **Quantity:** 1 x 1 kg
- **Bought elsewhere.** McMaster sells no grey PETG; Digi-Key's Fabru PUREFIL light grey (4301-102025-ND) shows 0 stock and takes no backorders (2026-11-29). Any light grey PETG will do.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [Prusa Research shop](https://www.prusa3d.com/product/prusament-petg-urban-grey-1kg/) | Prusament PETG Urban Grey 1kg | 1 kg spool |  | 2026-11-30 | $23.99 each (a sale; regular $29.99) | in stock | US shipping; preparation 4-7 business days |
| alternative | [Amazon](https://www.amazon.com/s?k=Prusament+PETG+Urban+Grey+1kg) | search "Prusament PETG Urban Grey 1kg" | each |  | a search, not opened |  | not confirmed |  |

### Matte black spray enamel

- **Defined by:** matte black alkyd enamel, aerosol
- **Quantity:** 1
- **The other seller:** Digi-Key: a search for flat black spray paint returns nothing, and its Paint Supplies are tack cloths, markers and edge trim (2026-11-30)
- **Note:** Cold blue (Birchwood Casey Perma Blue) in its place works only on bare steel.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/7719T11) | 7719T11 | 12 oz can |  | 2026-11-29 | $9.50 each | not confirmed | choose Black (Flat) on the page |
| alternative | [Amazon](https://www.amazon.com/s?k=Rust-Oleum+Stops+Rust+flat+black+spray+enamel) | search "Rust-Oleum Stops Rust flat black spray enamel" | each |  | a search, not opened |  | not confirmed |  |

## Tools

### 3.1 mm HSS jobber drill

- **Defined by:** DIN 338 HSS 3.1 mm
- **Quantity:** 1
- **Also accepted:** Hoffmann Group 114150 3,1: HSS jobber drill 3.10 mm; the listing does not name DIN 338
- **Note:** Turn by hand in PETG.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/2958A62) | 2958A62 | each |  | 2026-11-29 | $2.87 each | not confirmed | black oxide, 65 long |
| alternative | [Digi-Key](https://www.digikey.com/en/products/result?keywords=5308-1141503%2C1-ND) | 5308-1141503,1-ND | each |  | 2026-11-30 | $2.93 each | 1,122 | Digi-Key Marketplace, ships from Hoffmann Group; about 20 days, a separate $6.99 shipping fee |

### 3.0 mm HSS jobber drill

- **Defined by:** DIN 338 HSS 3.0 mm
- **Quantity:** 1
- **Also accepted:** Hoffmann Group 114004 3: HSS jobber drill 3.00 mm; the listing does not name DIN 338
- **Note:** Turn by hand in PETG.

| | Seller | Part number | Unit | Order | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|---|---|
| primary | [McMaster-Carr](https://www.mcmaster.com/2951A129) | 2951A129 | each |  | 2026-11-29 | $1.76 each | not confirmed | uncoated, 70 long |
| alternative | [Digi-Key](https://www.digikey.com/en/products/detail/hoffmann-group/114004-3/22484702) | 5308-1140043-ND | each |  | 2026-11-30 | $3.29 each | 179 | Digi-Key Marketplace, ships from Hoffmann Group; about 20 days, a separate $6.99 shipping fee |

## Budget build

Optional, part by part. The reference part above is what the model is drawn and checked against; a budget option is a cheaper part for a builder who does not need what the reference part gives, held to the reference part's checks and its own. Take any of them, all or none. Each is bought from McMaster-Carr, Digi-Key or one of the other shops in the budget list (Zyltech, AutomationDirect), with a backup seller from another company; the safety-path parts keep their listing.

| Part | Reference | Budget | Saves | Backup |
|---|---|---|---|---|
| Inside corner bracket, 40 series, 2 hole, black | Digi-Key 4876-40-4302-BLACK-ND $43.45 | Digi-Key 4876-40-4302-ND $28.65 | $14.80 | Air Inc |
| MGN12 rail with one MGN12H long block, preload Z1, rail 635 cut to 600 | Digi-Key 4433-MGN-12-H-Z1-HM-ND + 4433-MGN-R12-R635-HM-ND $324.00 | Zyltech HW-MGN12 $62.45 | $261.55 | RobotDigg |
| Schneider XB5AA61 blue push button, 1 NO (RESET) | Digi-Key 4008-XB5AA61-ND $28.30 | AutomationDirect AR22F0R-10SZA $12.50 | $15.80 | Twittlebit |
| PETG 1.75 mm, charcoal, one maker and colour | Prusa Research shop $71.97 | Zyltech FMT-PETG-HF-GRY $49.23 | $22.74 | SUNLU |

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

### PETG 1.75 mm, charcoal, one maker and colour

- **Budget part:** PETG 1.75 mm, 1 kg spools, grey, all three from one maker, colour and order: Zyltech High Speed High Flow PETG, Gray
- **Gives up:** The charcoal of the reference print (Zyltech's grey is not stated as dark) and Prusament's published tolerances and batch traceability.
- **Not for:** A builder reprinting single parts to match a frame printed in Prusament Anthracite Grey.

Its own checks, besides the reference part's:
- the rail jig printed first, against its drawn sizes (-0.2 to 0.2): on arrival. Dry the spool, print the rail jig and measure its channel with calipers. Outside it: Out by more: recalibrate flow and shrinkage for this filament and print the jig again.

### Order lists, every budget option taken

Grouped by shop; a budget part is marked. Without a budget option its line moves back to the reference part's seller.

#### McMaster-Carr: 41 lines, $486.54 priced

| What | Seller | Part number | Order | Line |
|---|---|---|---|---|
| 1018 cold-finished steel flat 5/8 x 1-1/2 in, 2 ft | McMaster-Carr | 8910K728 | 1 x 2 ft bar | $38.32 |
| T-slot cover strip, black, push-in, for the 40 mm 8 mm slot | McMaster-Carr | 5537T25 | 2 x 6 ft strip | $7.60 |
| GT2 (2GT) open belt, 2 mm pitch, 6 mm wide, fibreglass cord, 2,000 mm | McMaster-Carr | 3682N1 | 1 x 2,000 mm length | $15.08 |
| 5 mm ground shaft, slip fit in a 625 bearing, 50 mm, cut to 43 mm | McMaster-Carr | 1327K509 | 1 | $4.72 |
| Aluminium beam coupling 5 x 6 mm, set screws, 16-26 mm diameter, 20-28 mm long | McMaster-Carr | 4147N156 | 1 | $61.47 |
| Medium threadlocker, Loctite 243, 10 ml | McMaster-Carr | 91458A115 | 1 x 10 ml bottle | $18.42 |
| USB A to Micro-B data cable, not charge-only (PROG) | McMaster-Carr | 4974T171 | 1 | $2.54 |
| Hook-up wire UL1007 26 AWG 7/34 stranded, six colours or more | McMaster-Carr | 8054T11 | 6 x 25 ft spool | $19.32 |
| Hook-up wire UL1007 22 AWG stranded, red and black | McMaster-Carr | 8054T13 | 2 x 25 ft spool | $7.82 |
| Hook-up wire UL1007 18 AWG stranded, red, black, green | McMaster-Carr | 8054T15 | 3 x 25 ft spool | $18.72 |
| Heat-shrink 2:1 polyolefin assortment 1.5-6.5 mm | McMaster-Carr | 7496K21 | 1 x 45-piece assortment | $43.36 |
| Heat-shrink 2:1 polyolefin, white, 3/16 in (labels) | McMaster-Carr | 7856K142 | 1 x 4 ft length | $4.19 |
| Cable tie nylon, 4 in (102 mm) x 0.10 in (2.5 mm), 18 lbf, black | McMaster-Carr | 7130K52 | 1 x pack of 100 | $3.59 |
| M2 x 16 socket head, 12.9 black | McMaster-Carr | 91290A047 | 1 x pack of 100 | $14.20 |
| M3 x 6 socket head, 12.9 black | McMaster-Carr | 91290A111 | 1 x pack of 100 | $11.59 |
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
| M5 x 16 countersunk, 10.9 black | McMaster-Carr | 91294A212 | 1 x pack of 100 | $10.56 |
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
| Matte black spray enamel | McMaster-Carr | 7719T11 | 1 x 12 oz can | $9.50 |
| 3.1 mm HSS jobber drill | McMaster-Carr | 2958A62 | 1 | $2.87 |
| 3.0 mm HSS jobber drill | McMaster-Carr | 2951A129 | 1 | $1.76 |

#### Digi-Key: 52 lines, $746.64 priced

| What | Seller | Part number | Order | Line |
|---|---|---|---|---|
| 40 x 40 slot-8 light profile, one centred slot per face, 80/20 40-4040-LITE | Digi-Key | 4876-40-4040-LITE-1M-ND | 2 x 1 m bar | $87.00 |
| T-nut, slot 8, 40 series, M5, hammer-head, 3 mm boss | Digi-Key | 4876-13116-ND | 40 | $51.20 |
| T-nut, slot 8, M5, short roll-in with spring leaf | Digi-Key | 4876-13091-ND | 20 | $55.80 |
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
| IEC C13 to NEMA 5-15P mains cord, 18 AWG, UL | Digi-Key | Q102-ND | 1 | $7.14 |
| Panel DC jack Same Sky PJ-005A, 2.0 mm pin, 5/16-32 bushing, with nut and washer | Digi-Key | CP-5-ND | 1 | $3.13 |
| Schneider XB5AS8445 E-stop, 40 mm red, turn to release, 1 NO + 1 NC | Digi-Key | 4008-XB5AS8445-ND | 1 | $121.28 |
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
| DC-DC 24 to 12 V isolated, 3 W SIP8 | Digi-Key | 1866-4803-ND | 1 | $8.25 |
| WAGO 221-413 lever connector | Digi-Key | 2946-221-413-ND | 8 | $6.08 |
| Adafruit 5335 CP2102N Friend, USB-C (CTRL) | Digi-Key | 1528-5335-ND | 1 | $5.95 |
| Parallax Prop Plug 32201 Rev E (Micro-B) (PROG) | Digi-Key | 32201-ND | 1 | $21.58 |
| Male/male jumper ribbon, 2.54 mm, 28 AWG, 300 mm (W12d: 4 ways) | Digi-Key | 1528-1965-ND | 1 | $3.95 |
| USB A to USB-C data cable (CTRL) | Digi-Key | 1528-4474-ND | 1 | $4.95 |
| Shielded cable 6 x 28 AWG foil + drain, 3.25 mm (the force cable) | Digi-Key | 216-78106SL199-DS-ND | 5 x foot | $33.77 |
| Molex Micro-Fit 3.0 receptacle housing, 2 x 2, 43025-0400 | Digi-Key | WM1784-ND | 1 | $0.42 |
| Molex Micro-Fit 3.0 receptacle housing, 2 x 3, 43025-0600 | Digi-Key | WM1785-ND | 1 | $0.51 |
| Molex Micro-Fit 3.0 receptacle housing, 2 x 5, 43025-1000 | Digi-Key | WM1787-ND | 1 | $0.75 |
| Molex Micro-Fit 3.0 receptacle housing, 1 x 3, 43645-0300 | Digi-Key | WM1846-ND | 1 | $0.42 |
| Molex Micro-Fit 3.0 female crimp terminal, 26-30 AWG | Digi-Key | WM1838-ND | 100 | $14.56 |
| Molex SL housing 50-57-9402 (DS2 Addon J2) | Digi-Key | WM2900-ND | 1 | $0.32 |
| Molex SL crimp contact 16-02-0103 (DS2 Addon J2) | Digi-Key | WM2512-ND | 10 | $2.12 |
| 2.54 mm crimp housing 1 x 3 | Digi-Key | 952-2228-ND | 1 | $0.15 |
| 2.54 mm crimp housing 1 x 4 | Digi-Key | 952-2229-ND | 1 | $0.22 |
| 2.54 mm crimp housing 1 x 5 | Digi-Key | 952-2230-ND | 1 | $0.24 |
| 2.54 mm crimp contact, female | Digi-Key | 952-M20-1160042CT-ND | 25 | $2.00 |
| Quick-connect receptacle 0.187 x 0.032 in, fully insulated, 22-18 AWG, red | Digi-Key | A27806CT-ND | 1 | $0.31 |
| Butt splice 22-16 AWG, red | Digi-Key | A1069-ND | 1 | $1.31 |
| Ferrule DIN 46228-4, 0.14 mm2, grey | Digi-Key | 277-7433-ND | 1 | $0.38 |
| Ferrule DIN 46228-4, 0.34 mm2 | Digi-Key | 277-2160-ND | 1 | $0.32 |
| Ferrule DIN 46228-4, 0.75 mm2 (18 AWG) | Digi-Key | 277-2186-ND | 1 | $0.18 |
| Ferrule DIN 46228-4, 1.0 mm2 (18 AWG if needed) | Digi-Key | 277-2188-ND | 1 | $0.18 |
| Ring terminal #10 / M5, 22-18 AWG, red | Digi-Key | 298-10080-ND | 1 | $0.79 |
| Cable tie nylon 6.6, 290 x 3.6 mm | Digi-Key | 298-1052-ND | 1 | $0.66 |

#### Zyltech: 2 lines, $111.68 priced

| What | Seller | Part number | Order | Line |
|---|---|---|---|---|
| Budget option for: MGN12 rail with one MGN12H long block, preload Z1, rail 635 cut to 600 | Zyltech | HW-MGN12 | 1 x 1000 mm rail and one MGN12H block | $62.45 |
| Budget option for: PETG 1.75 mm, charcoal, one maker and colour | Zyltech | FMT-PETG-HF-GRY | 3 x 1 kg spool | $49.23 |

#### AutomationDirect: 1 line, $12.50 priced

| What | Seller | Part number | Order | Line |
|---|---|---|---|---|
| Budget option for: Schneider XB5AA61 blue push button, 1 NO (RESET) | AutomationDirect | AR22F0R-10SZA | 1 | $12.50 |

#### Bought elsewhere: 5 lines, $61.62 priced

| What | Seller | Part number | Order | Line |
|---|---|---|---|---|
| NEMA 17 stepper LDO-42STH40-1684AC (1.8 deg, 40 mm, 1.68 A, 0.45 N.m, 5 mm shaft) | Filastruder | LDO stepper motors (NEMA17), model 42STH40-1684AC | 1 | $16.99 |
| 38 mm incremental encoder, 6 mm shaft, 600 P/R, A and B, NPN open collector, 5-24 V | RobotShop | RB-Smh-06 | 1 | $20.64 |
| MaD Edge v0.3 board | a PCB house |  | 1 |  |
| DS2 Addon board | a PCB house |  | 1 |  |
| PETG 1.75 mm, light grey | Prusa Research shop | Prusament PETG Urban Grey 1kg | 1 x 1 kg spool | $23.99 |

### Totals

- **Reference build, the priced lines:** $1,733.87
- **Budget build, the priced lines with every budget option taken:** $1,418.98 ($314.89 less)

Neither is the whole cost of a machine. Not in either: shipping and tax, and the lines with no price to add (MaD Edge v0.3 board; DS2 Addon board: the project boards are quoted by the PCB house that builds them). Priced at one of the seller's units, because the model does not count them and the record names no quantity (the harness's terminations: order what the wiring takes): Molex Micro-Fit 3.0 receptacle housing, 2 x 2, 43025-0400; Molex Micro-Fit 3.0 receptacle housing, 2 x 3, 43025-0600; Molex Micro-Fit 3.0 receptacle housing, 2 x 5, 43025-1000; Molex Micro-Fit 3.0 receptacle housing, 1 x 3, 43645-0300; Molex SL housing 50-57-9402 (DS2 Addon J2); 2.54 mm crimp housing 1 x 3; 2.54 mm crimp housing 1 x 4; 2.54 mm crimp housing 1 x 5; Quick-connect receptacle 0.187 x 0.032 in, fully insulated, 22-18 AWG, red; Butt splice 22-16 AWG, red; Ferrule DIN 46228-4, 0.14 mm2, grey; Ferrule DIN 46228-4, 0.34 mm2; Ferrule DIN 46228-4, 0.75 mm2 (18 AWG); Ferrule DIN 46228-4, 1.0 mm2 (18 AWG if needed); Ring terminal #10 / M5, 22-18 AWG, red; Cable tie nylon 6.6, 290 x 3.6 mm.

Each line is its order (the record's, else the model's count in the seller's units, else one of a part the model does not count) at the price its primary seller's page showed, at the price break the order reaches.
