# Where to buy the parts

Written by `viewer_export.py --readme` from `sourcing.py`, one record per bought part, with the quantity the model uses (requirement 71). Every part is defined by a published standard or a maker's part number and has two independent sellers, or is marked single-source with the reason and what replaces it. **Last read** is the date a seller's page was read; re-read every source before ordering (README, 'Check sources').

## Frame

### 40 x 40 slot-8 light profile with the item Line 8 groove, one centred slot per face

- **Defined by:** item Profile 8 40x40 E natural 7.0.000.09 (5.07 cm2, 1.37 kg/m) (item 7.0.000.09)
- **Quantity:** 5; cut to the model's lengths (800 + 340 + 150 + 150 + 140 mm)
- **Also accepted:** 80/20 40-4040-LITE: 80/20's light 40 series; must pass the same six checks
- **Also accepted:** EU 4040 light slot-8 section: any maker's, if it passes the six checks
- **Note:** The printed parts are drawn for the section measured (docs/extrusion.md); another maker's section is held to these bands on its cut end.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [item America web shop](https://www.item24.com/en-us/profile-8-40x40-e-natural-7000009) | maker shop | 7.0.000.09 | 2026-11-18 |  | not confirmed | cut to length; private checkout not confirmed |
| [Amazon](https://www.amazon.com/dp/B0GQ8KWBPR) | marketplace | B0GQ8KWBPR | not re-read |  | not confirmed | generic 4040 slot-8 European profile by the piece |
| [80/20 shop](https://8020.net/) | maker shop | 40-4040-LITE | not re-read |  | not confirmed | named fallback |

Check:
- slot mouth between the hook tips (8 to 8.3; modelled as SLOT_OPEN): on arrival. Calipers on the cut end, all four faces. Outside it: Narrower: the M3 rail nuts (8.0 neck) do not drop in, file their necks; wider than 8.3: the printed keys (7.6) sit loose, shim them with tape.
- face to the underside of the hooks (4.4 to 4.8; modelled as SLOT_LIP): on arrival. Depth gauge on the cut end. Outside it: Set SLOT_LIP and print the parts that screw into a slot again: the screw lengths are worked out from it.
- cavity behind the hooks, and a test T-nut of each kind turns in it (at least 19.5; modelled as SLOT_CAVITY_W): on arrival. Calipers on the cut end; turn one of each T-nut. Outside it: Narrower: use roll-in nuts in place of the hammer nuts that will not turn.
- an M5 goes this far into the slot (no screw's tip goes deeper) (at least 10.5; modelled as SLOT_DEPTH): on arrival. Run a screw in with a T-nut and measure. Outside it: Shallower: put an M5 washer under each head that bottoms.
- corner chamber outer wall (1.2 to 1.8; modelled as EXT_WALL): on arrival. Calipers on the cut end. Outside it: The closures' pegs seat on these walls: set EXT_WALL and CORNER_CAVITY and print the four end closures again.
- corner chamber across (at least 6.3; modelled as CORNER_CAVITY): on arrival. Calipers on the cut end. Outside it: Smaller: pare the closures' pegs until they enter.
- mass per metre (the tipping force needs it) (at least 1.35; modelled as EXT_KG_PER_M): on arrival. Weigh a measured piece. Outside it: Lighter: the tipping margin is smaller than the README's; weigh the built machine and rework the Tipping section's figure.

### T-nut, slot 8, 40 series, M5, hammer-head, 3 mm boss

- **Defined by:** 80/20 13116 (16.0 x 7.9 head, 4.7 under the lip, 3.0 boss, 7.7 overall) (80/20 13116)
- **Quantity:** 34; buy 40
- **Also accepted:** generic EU40-M5 hammer nut: head about 19.5 x 8: can touch the webs, fit one first
- **Note:** Fit one in the slot before buying fifty.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Zoro](https://www.zoro.com/search?q=G0814611) | named shop | G0814611 | search result |  | not confirmed | 80/20 13116 |
| [Steiner Electric](https://www.stei.com/) | named shop | 13116 | search result |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B09HS9V9Z8) | marketplace | B09HS9V9Z8 | not re-read |  | not confirmed | Tyenaza EU40-M5 |
| [80/20 shop](https://8020.net/13116.html) | maker shop | 13116 | 2026-11-21 |  | not confirmed | specs table A 16.00, B 7.90, C 7.90, E 3.00 boss, F 4.70 under the lip, G 7.70 overall; steel, zinc |

Check:
- boss height 3 mm (not the 30-series 13115, 1.5 mm) (one of 3): before ordering. Read the listing's drawing. Outside it: Buy the part by another listing.
- across the slot, turned (at most 16; modelled as TNUT[1]): on arrival. Fit one in the slot: the head must turn without touching the webs. Outside it: File the head's two long corners until it turns.

Not this: 80/20 13115 (30 series, 1.5 mm boss).

### T-nut, slot 8, M5, short roll-in with spring leaf

- **Defined by:** 80/20 13091 (16.0 x 11.8, body 4.8, 9.3 with the leaf) (80/20 13091)
- **Quantity:** 17; buy 20
- **Note:** 13 placed blind, 4 under the limit-switch brackets.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [80/20 shop](https://8020.net/13091.html) | maker shop | 13091 | 2026-11-21 |  | not confirmed | specs table A 16.00, B 11.80, D 9.30 with the leaf, E 4.80 body, F 1.00, G 8.00 the boss across; steel, zinc |
| [Zoro](https://www.zoro.com/search?q=G0814569) | named shop | G0814569 | search result |  | not confirmed |  |
| [Neff Power](https://www.neffpower.com/itemdetail/13091) | named shop | 13091 | not re-read |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B0B3PRZYDQ) | marketplace | B0B3PRZYDQ | not re-read |  | not confirmed | 80/20 10-pack |

Check:
- length along the slot (at most 16; modelled as ROLL_IN_TNUT[0]): on arrival. Calipers. Outside it: Use the 80/20 13091.
- width across the slot (at most 12; modelled as ROLL_IN_TNUT[1]): on arrival. Calipers. Outside it: Use the 80/20 13091.
- thickness under the lip (at most 4.8; modelled as ROLL_IN_TNUT[2]): on arrival. Calipers. Outside it: Use the 80/20 13091.

Not this: tall spring-ball T-nut.

### Drop-in T-nut, slot 8, 15 and 40 series, M3, die-cast zinc

- **Defined by:** 80/20 13179 (20.0 long, 8.0 neck, 5.7 under the shoulder, 8.7 overall; lies along the slot, its neck in the mouth) (80/20 13179)
- **Quantity:** 24; buy 30
- **Also accepted:** generic M3 hammer nut for 40-series slot 8: about 19.5 x 7.9 x 5.6: turns square, fit one first

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Global Industrial](https://www.globalindustrial.com/p/8020-15--40-series-rhombus-nut-m3-slot-8-die-cast-zinc-bright) | named shop | 13179 | search result |  | not confirmed | price and stock not confirmed |
| [Zoro](https://www.zoro.com/search?q=G0815162) | named shop | G0815162 | search result |  | not confirmed | 80/20 13179 economy drop-in T-nut; M3 x 0.5 |
| [80/20 shop](https://8020.net/13179.html) | maker shop | 13179 | 2026-11-21 |  | not confirmed | specs table A 8.70, B 8.00, C 5.70, D 20.00, E 10.00, M3 x 0.5; J and the 45 degree ends scaled from 13179_dimensional.png |
| [Amazon](https://www.amazon.com/dp/B07TKJH82K) | marketplace | B07TKJH82K | not re-read |  | not confirmed | Flomore M3 T-nut for 4040 EU, 50 pcs |

Check:
- the neck drops into each face's mouth (it is 8.0 against mouths of 8.0 to 8.3) (at most 8; modelled as TNUT_M3_NECK[0]): on arrival. Drop one into each face of the column. Outside it: File the neck's sides until it drops in.

Not this: 20-series M3 T-nut (10 x 6).

### Inside corner bracket, 40 series, 2 hole, black

- **Defined by:** 80/20 40-4302-BLACK (40 x 40 legs, 36 wide, 6.0 thick, 8.3 holes at 20 from the heel) (80/20 40-4302-BLACK)
- **Quantity:** 5
- **Note:** Four at the column's foot, one under the arm. Cut one leg of the foot's rear one to 26 mm from the heel (hacksaw, then file the cut square and break its edges): the force and encoder cables pass over it.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [80/20 shop](https://8020.net/40-4302.html) | maker shop | 40-4302 | not re-read |  | not confirmed |  |
| [Zoro](https://www.zoro.com/search?q=G0831387) | named shop | G0831387 | search result |  | not confirmed |  |
| [Steiner Electric](https://www.stei.com/) | named shop | 40-4302 | search result |  | not confirmed | clear anodised: paint it |

Check:
- leg thickness (a 4-5 mm cast bracket needs a washer and another screw length) (6; modelled as BRACKET_T): on arrival. Calipers. Outside it: A thinner leg: an M5 washer under each head, and check the screw still takes 5 mm of thread in its T-nut.

### 1018 cold-finished steel flat 5/8 x 1-1/2 in, 18 in or longer (EN 40 x 16 also fits)

- **Defined by:** ASTM A108 1018 CF flat 15.875 x 38.1 mm
- **Quantity:** 1; 1 bar, cut 330 + 100
- **Note:** Drill 5.5 and countersink 10.6 for M5; degrease, matte black paint.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Speedy Metals](https://speedymetals.com/p-495-58-x-1-12-cold-finished-1018.aspx) | named shop | 5/8 x 1-1/2 1018 CF | 2026-11-18 | $17.98 (18 in) | not confirmed |  |
| [Zoro](https://www.zoro.com/search?q=G2897553) | named shop | G2897553 | search result |  | not confirmed | 3 ft |

Check:
- width (at most 40; modelled as BALLAST[1]): before ordering. The listing's size. Outside it: Buy the part by another listing.
- thickness (at most 16; modelled as BALLAST[2]): before ordering. The listing's size. Outside it: Buy the part by another listing.

### Bumper pad, 3M Bumpon SJ5744 black, 19.05 x 4.1 mm (on the printed feet)

- **Defined by:** 3M Bumpon SJ5744 Black (polyurethane, 72 Shore M) (3M SJ5744)
- **Quantity:** 4; one sheet of 40
- **Also accepted:** Essentra RBS-44BK: same shape, softer

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/detail/3m/SJ-5744-BLACK/3866092) | authorised distributor | SJ5744-0-ND | 2026-11-18 | $14.03 a sheet of 40 | 177,720 |  |
| [Mouser](https://www.mouser.com/c/?q=517-SJ-5744BK) | authorised distributor | 517-SJ-5744BK | search result |  | not confirmed | price and minimum not confirmed |

Check:
- pad height (3.6 to 4.6; modelled as FOOT_PAD[1]): on arrival. Calipers. Outside it: A lower pad leaves the trays nearer the bench, a higher one further: either works on a flat bench; use four of one height.
- contact face flat across 19 mm or more (at least 19; modelled as FOOT_PAD[0]): before ordering. 3M's Bumpon molded-shapes drawing. Outside it: Buy the part by another listing.
- sway under 5 N at the upper knob (at most 0.25): after assembly. Dial indicator. Outside it: More sway: press the pads home, tighten the four foot brackets, and check the bench.

### T-slot cover strip, black, soft 8 mm

- **Defined by:** 80/20 40-2823 economy T-slot cover, black (80/20 40-2823)
- **Quantity:** 6; 2 stock lengths, cut into the model's pieces

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Steiner Electric](https://www.stei.com/) | named shop | 40-2823 | search result |  | not confirmed |  |
| [80/20 shop](https://8020.net/40-2823.html) | maker shop | 40-2823 | not re-read |  | not confirmed |  |
| [Neff Power](https://www.neffpower.com/) | named shop | 40-2823 | search result |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B0DBHWL86B) | marketplace | B0DBHWL86B | not re-read |  | not confirmed | generic soft 8 mm slot cover, 10 m |

Check:
- how deep the strip reaches into the slot mouth (behind it the encoder's cord, 7 mm at the most, keeps its air) (at most 2.9; modelled as SLOT_COVER_IN_MAX): on arrival. Calipers on a fitted piece. Outside it: Deeper: leave the strip off the back slot, or slit its legs back to 2.9 where the cord runs.

## Motion

### MGN12 rail with one MGN12H long block, 24 holes, 595 or 600 mm, preload Z1 or Z0

- **Defined by:** HIWIN MG series MGNR12 rail + MGN12H block (27 x 13 x 45.4, 4 x M3 on 20 x 20; counterbore 6 x 4.5) (HIWIN MGN12H + MGNR12)
- **Quantity:** 1
- **Also accepted:** generic MGN12H, 600 mm, Z1: another maker: check the counterbore depth
- **Note:** Set the rail's top end 725 mm above the column's foot, whichever length it is.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [KB-3D](https://kb-3d.com/store/motion/377-kb3d-mgn12h-linear-rail-guide-with-carriage-multiple-lengths-1646161437836.html) | named shop | KB3D MGN12H linear rail | 2026-11-18 |  | not confirmed | 600 mm, Z1; 600 mm stock and price not shown |
| [Motion Constrained](https://motionconstrained.com/store/hiwin-linear-guides/hiwin-mg-series-linear-guides/hiwin-mgn12hz0c-long-block-linear-guides/) | named shop | Hiwin MGN12HZ0C | 2026-11-18 |  | not confirmed | 595 mm, Z0, class C; not an authorised HIWIN distributor |

Check:
- rail length (one of 595, 600): before ordering. The listing. Outside it: Buy the part by another listing.
- rail counterbore depth, at least RAIL_CBORE_MIN (else M3 x 14 on the rail) (at least 4; modelled as RAIL_CBORE[1]): on arrival. Depth gauge. Outside it: Shallower: use M3 x 14 on the rail (the M3 x 12 row's check says the same).
- block length (45.4; modelled as CAR_L): on arrival. Calipers; 4 x M3 on 20 x 20. Outside it: A shorter block (MGN12C) does not carry the plate: return it.
- rock on a dial indicator (at most 0.01): on arrival. Dial indicator on the block. Outside it: More rock: return it, or fit the next size of balls; the alignment figures assume this.
- an M3 x 8 through the plate does not bottom in the block (one of clears): on arrival. Try one. Outside it: It bottoms: put an M3 washer under each of the four heads.

### NEMA 17 stepper LDO-42STH40-1684AC (1.8 deg, 40 mm, 1.68 A, 0.45 N.m, 5 mm shaft)

- **Defined by:** LDO Motors LDO-42STH40-1684AC (drawing Rev A, 8/10/20) (LDO Motors LDO-42STH40-1684AC)
- **Quantity:** 1
- **Also accepted:** 17HS4401: 1.7 A, 0.40 N.m: fits, stalls the belt at 26 N
- **Note:** Fit socket down; leads leave one side at the rear.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [KB-3D](https://kb-3d.com/store/stepper-motors-servos/1046-ldo-stepper-motor-nema-17-42sth40-1684ac-1639621659575.html) | named shop | LDO-42STH40-1684AC | 2026-11-18 | $16.99 | 10 |  |
| [Filastruder](https://www.filastruder.com/products/ldo-stepper-motors-nema-17) | named shop | LDO stepper motors (NEMA17), model 42STH40-1684AC | 2026-11-20 | $16.99 | in stock |  |
| [West3D](https://west3d.com/products/ldo-motors-ldo-42sth40-1684ac-nema17-motor) | named shop | LDO1339 | 2026-11-20 | $15.99 | add to cart shown |  |

Check:
- body length (38 to 40; modelled as NEMA_L): before ordering. The maker's drawing. Outside it: Buy the part by another listing.
- single 5 mm shaft length (20 to 24; modelled as NEMA_SHAFT_L): before ordering. The maker's drawing. Outside it: Buy the part by another listing.
- holding torque per amp of rated current (NEMA_KT_RANGE) (0.235 to 0.27): before ordering. The maker's data. Outside it: Buy the part by another listing.
- holding torque (at most 0.45; modelled as NEMA_HOLD_NM): before ordering. The maker's data. Outside it: Buy the part by another listing.
- rated current (NEMA_RATED_MIN) (at least 1.6; modelled as NEMA_RATED_A): before ordering. The maker's data. Outside it: Buy the part by another listing.
- phase resistance (NEMA_R_MAX) (at most 2; modelled as NEMA_R_PHASE): before ordering. The maker's data. Outside it: Buy the part by another listing.
- each lead's diameter over its insulation (at most 1.6; modelled as MOTOR_LEAD_D): on arrival. Calipers. Outside it: A fatter lead: open the grommet's slit with a knife.
- the leads' length as they come (at least 360): on arrival. Tape measure. Outside it: Shorter: butt-splice 22 AWG hook-up wire to each lead inside the rear-right bay (the splices are on the buy list).

Not this: LDO-42STH40-1684AC (RSS9T) pinion version.

### GT2 (2GT) open belt, 2 mm pitch, 6 mm wide, fibreglass cord

- **Defined by:** Gates PowerGrip 2GT LL-2GT-6 RF (Gates LL-2GT-6)
- **Quantity:** 1; 2 m

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [KB-3D](https://kb-3d.com/store/motion/215-gates-powergrip-2gt-belt-open-6mm-width.html) | named shop | M-BELT-LL-GT2-6 | 2026-11-18 |  | 27,565 units | genuine Gates, cut per 100 mm |
| [Amazon](https://www.amazon.com/dp/B0CZDYZXQG) | marketplace | B0CZDYZXQG | not re-read |  | not confirmed | generic GT2 6 mm, 5 m |
| [West3D](https://west3d.com/products/gates-gt2-open-belt-ll-2gt-6-6mm-wide-voron-v0-v1-v2-switchwire) | named shop | LL-2GT-6 | search result |  | not confirmed |  |

Not this: steel-cored PU belt; MXL, T2 or HTD belt.

### GT2 (2GT) pulley, 20 teeth, 5 mm bore, 6 mm belt, two flanges, hub with set screws

- **Defined by:** GT2 20T 5 mm bore 6 mm belt (Gates PowerGrip 2GT 20T-5-6)
- **Quantity:** 2

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [KB-3D](https://kb-3d.com/store/motion/213-gates-powergrip-2gt-pulley-20-tooth-5mm-6mm-1634481851944.html) | named shop | G2GT-20-5-6 | 2026-11-18 | $3.99 | 3,630 | no dimensions shown |
| [Amazon](https://www.amazon.com/dp/B014ID115W) | marketplace | B014ID115W | not re-read |  | not confirmed | BEMONOC 5-pack |
| [McMaster-Carr](https://www.mcmaster.com/) | named shop |  | not re-read |  | not confirmed | Gates 2GT 20T 5 mm family; no number read |

Check:
- hub length (16 mm overall) (at most 7; modelled as PULLEY_HUB_L_MAX): on arrival. Calipers. Outside it: A longer hub: turn the pulley hub outward, or shorten the hub with a file.
- flange diameter (at most 18; modelled as PULLEY_FLANGE_D_MAX): on arrival. Calipers. Outside it: A larger flange rubs the guard: use the listed pulley.
- grub screws M3 (an M4 grub needs a 2 mm key not in the tool list) (one of M3): on arrival. Try the 1.5 mm key. Outside it: M4 grubs: add a 2 mm hex key.

### 625ZZ bearing (5 x 16 x 5, two metal shields)

- **Defined by:** ISO 15 625-2Z
- **Quantity:** 2

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [VXB](https://vxb.com/products/625zz-bearing-5x16x5-shielded-miniature) | named shop | 625ZZ | 2026-11-18 |  | not confirmed | price shown inconsistently |
| [Amazon](https://www.amazon.com/dp/B0D12K2FSN) | marketplace | B0D12K2FSN | not re-read |  | not confirmed | XiKe 625ZZ 5-pack |
| [MISUMI USA](https://us.misumi-ec.com/) | authorised distributor | 625ZZ | search result |  | not confirmed |  |

Not this: F625ZZ (flanged); 625-2RS (sealed).

### 5 mm ground shaft, slip fit in a 625 bearing, cut to 43 mm

- **Defined by:** 5 mm round shaft g6..h8 (goBILDA 2100-0005-0050)
- **Quantity:** 1

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [ServoCity](https://www.servocity.com/5mm-shaft-stainless-steel-50mm-length/) | maker shop | 2100-0005-0050 | 2026-11-18 | $2.39 | in stock |  |
| [Amazon](https://www.amazon.com/dp/B0FXF4RFMP) | marketplace | B0FXF4RFMP | not re-read |  | not confirmed | Mssoomm 5 x 100 mm h8 rod |

Check:
- cut length (43 to 45): on arrival. Cut and deburr. Outside it: Cut it again: shorter leaves the coupler too little shaft, longer touches the encoder's spigot.
- slides into the bearings by hand (one of slides): on arrival. Try it. Outside it: Polish the shaft with fine paper in a drill until it slides.

### Aluminium helical (beam) coupling 5 x 6 mm, 16-26 mm diameter, 20-28 mm long

- **Defined by:** goBILDA 4002-0005-0006 (goBILDA 4002-0005-0006)
- **Quantity:** 1
- **Also accepted:** D19 x L25 set-screw beam coupling, 5 x 6: generic
- **Note:** Centre it between the shaft ends.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [ServoCity](https://www.servocity.com/5mm-to-6mm-flexible-clamping-shaft-coupler/) | maker shop | 4002-0005-0006 | 2026-11-18 | $6.99 | in stock |  |
| [RobotShop](https://www.robotshop.com/products/servocity-flexible-clamping-shaft-coupler-5mm-6mm) | named shop | RB-Sct-1161 | 2026-11-18 | $6.99 | in stock |  |
| [Amazon](https://www.amazon.com/dp/B085ZHJRXD) | marketplace | B085ZHJRXD | not re-read |  | not confirmed | Xnrtop D19 x L25 |

Check:
- diameter (at most 26; modelled as COUPLER_D): on arrival. Calipers. Outside it: A fatter coupling touches the pod: use the listed one.
- length (20 to 28; modelled as COUPLER_L): on arrival. Calipers. Outside it: Shorter or longer: it must still grip 6 mm of each shaft between the plate and the bracket; else use the listed one.

Not this: jaw coupling; 5 x 6.35 mm coupling.

### 38 mm incremental encoder, 6 mm shaft, 600 P/R, A and B, NPN open collector, 5-24 V

- **Defined by:** trade model E38S6G5-600B-G24N; catalogue part RobotShop RB-Smh-06 (ShangHai Mujie) (ShangHai Mujie E38S6G5-600B-G24N)
- **Quantity:** 1
- **Also accepted:** DFRobot SEN0230: 400 P/R, 39 mm body: set 40 counts/mm, confirm a 12 V supply

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [RobotShop](https://www.robotshop.com/products/rotary-encoder-600p-r-2-channel-6mm-npn) | named shop | RB-Smh-06 | 2026-11-18 | $20.64 | in stock |  |
| [Amazon](https://www.amazon.com/dp/B0FP59FRDJ) | marketplace | B0FP59FRDJ | not re-read |  | not confirmed | WWZMDiB E38S6G5-600B-G24N |
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=1738-1310-ND) | authorised distributor | 1738-1310-ND | not re-read |  | not confirmed | fallback DFRobot SEN0230 (400 P/R) |
| [DFRobot shop](https://www.dfrobot.com/product-1547.html) | maker shop | SEN0230 | not re-read |  | not confirmed | fallback |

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

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/detail/omron-electronics-inc-emc-div/SS-01GL2/369849) | authorised distributor | 39-SS-01GL2-ND | 2026-11-18 | $4.72 | 2,135 |  |
| Newark | authorised distributor | 1829515 | search result |  | not confirmed |  |
| RS | authorised distributor | 686-6831 | search result |  | not confirmed |  |

Check:
- operating position, hole centre line to roller crown (13.7 to 15.3; modelled as SW_OP): on arrival. Press slowly to the click and measure. Outside it: A switch that trips outside the window does not stop the axis where the model says: use the Omron.
- free position, hole centre line to roller crown (at most 19.3; modelled as SW_FP): on arrival. Calipers. Outside it: A lever that stands further out is pressed at rest: use the Omron.

Not this: KW12-3 clone outside the operating window.

## Force

### Bar load cell HT Sensor TAL220, 10 kg, 80 x 12.7 x 12.7

- **Defined by:** HT Sensor TAL220 10 kg (sold as SparkFun SEN-13329) (HT Sensor TAL220 10 kg)
- **Quantity:** 1

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [SparkFun](https://www.sparkfun.com/load-cell-10kg-straight-bar-tal220.html) | named shop | SEN-13329 | 2026-11-18 | $12.95 | line ambiguous |  |
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=1568-13329-ND) | authorised distributor | 1568-13329-ND | 2026-11-18 | $15.10 | 391 |  |

Check:
- bar length (80; modelled as CELL_L): on arrival. Calipers. Outside it: A 75 mm bar's holes miss the plate: return it.
- an M4 pair and an M5 pair, both threaded, 5 and 20 mm from the ends (one of M4 + M5 threaded): on arrival. Try the screws. Outside it: Plain holes: return it (nothing here taps a thread).
- the four leads' length as they come (at least 180): on arrival. Tape measure. Outside it: Shorter: the DS2 board's header is out of reach; solder 28 AWG tails on and sleeve the joints.

Not this: 75 mm bars; TAL220B.

### Medium threadlocker, Loctite 243, 10 ml

- **Defined by:** Henkel Loctite 243, item 1329837 (Henkel 1329837)
- **Quantity:** see note
- **Note:** Steel on steel only: it cracks PETG.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=2275-1329837-ND) | authorised distributor | 2275-1329837-ND | not re-read |  | not confirmed | read by the deciding agent |
| [Newark](https://www.newark.com/) | authorised distributor | 80R9545 | search result |  | 26 | Findchips 2026-11-20 |
| [Amazon](https://www.amazon.com/dp/B004VODM24) | marketplace | B004VODM24 | not re-read |  | not confirmed | Loctite 1329837 |

## Electronics

### MaD Edge v0.3 board

- **Defined by:** project board: KiCad files on origin/main (models/mad_edge_v03)
- **Quantity:** 1
- **Single source.** The project's own board: the machine is built round it. Replacement: Any other PCB house fabricates the same files; no model change. Their minimum panel (usually 5 boards) is a minimum order requirement 71 does not allow (not solved).

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| a PCB house | named shop |  | not re-read |  | not confirmed | this repository's files, fabricated and assembled |

Check:
- board thickness (it is carried by its underside on four bosses) (1.6 to 4.6; modelled as EDGE_PCB_T): on arrival. Calipers. Outside it: Thicker than the file's 4.6: longer M3 screws in its four bosses.

### DS2 Addon board

- **Defined by:** project board: Hardware/DS2Addon
- **Quantity:** 1
- **Single source.** The project's own board: the force gauge is built round it. Replacement: Any other PCB house fabricates the same files; no model change. Their minimum panel is a minimum order requirement 71 does not allow (not solved).

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| a PCB house | named shop |  | not re-read |  | not confirmed | this repository's files, fabricated and assembled |

### Parallax P2 Edge module P2-EC (plain; NOT the P2-EC32MB)

- **Defined by:** Parallax P2-EC (Parallax P2-EC)
- **Quantity:** 1
- **Note:** One maker: if Parallax stops, the P2 has no second maker and the firmware cannot move.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/detail/parallax-inc/P2-EC/13557324) | authorised distributor | 149-P2-EC-ND | 2026-11-18 | $79.16 | 1, 3-week lead |  |
| [Parallax shop](https://www.parallax.com/products/p2-edge-module) | maker shop | P2-EC | not re-read | $79.00 | not confirmed | first search; not confirmed today |
| [Mouser](https://www.mouser.com/c/?q=619-P2-EC) | authorised distributor | 619-P2-EC | not re-read |  | not confirmed | snapshot |

Not this: P2-EC32MB (its PSRAM takes P40-P57 and cannot carry the P53/P55 control port).

### TB6600 stepper driver module, DFRobot DRI0043

- **Defined by:** DFRobot DRI0043 (TB67S109AFTG; 96 x 71 x 37 over terminals) (DFRobot DRI0043)
- **Quantity:** 1
- **Note:** Never set above the 1.0 A row.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=DRI0043) | authorised distributor | DRI0043-ND | 2026-11-18 | $20.00 | 66 |  |
| [DFRobot shop](https://www.dfrobot.com/product-1601.html) | maker shop | DRI0043 | 2026-11-18 | $20.00 | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B0BVVM2QHG) | marketplace | B0BVVM2QHG | not re-read |  | not confirmed | generic TB6600 |

Check:
- length, fins the long way (the bay's end posts stand 0.5 off each end) (at most 97; modelled as DRIVER_L): on arrival. Calipers. Outside it: Longer: pare the two end posts of the bay until it drops in.
- height over the fins and the cover (at most 38.5; modelled as DRIVER_H): on arrival. Calipers. Outside it: Taller: it stands nearer the lid; check the lid seats before screwing it down.
- all terminals on one long face; a 0.5 A row on the case table (one of one face): on arrival. Look. Outside it: Terminals on two faces: the bay has one terminal lane; use the DFRobot.
- terminals facing you, fins down: the six signal terminals (ENA, DIR, PUL) are the left block, the motor's four and the supply's two to their right (one of signal on the left): on arrival, before wiring. Read the case's legend. Outside it: Signal block on the right: the bay's saddles and cut lengths are laid for the other order (an open item in the README); cross the signal and supply runs in front of the driver, keep the motor's four in the middle, and say so on the wiring table.

### DuPPa I2C NavKey, hardware v1.2, with the 30 cm free-wire lead

- **Defined by:** DuPPa I2C NavKey v1.2 (datasheet v1.4) (DuPPa I2C NavKey v1.2)
- **Quantity:** 1
- **Single source.** One small maker (its Tindie page is the same seller); the firmware reads its registers and the front-right tray is built round its 34 mm wheel and 34 x 34 holes. Replacement: Adafruit 6310 (ANO wheel on a seesaw board, Adafruit and Digi-Key / Mouser): NAV_BOARD = 'ano6310' selects its hole pattern (30.48 x 35.56, to be read off Adafruit's fab print), a STEMMA QT 4-way lead replaces the PH 5-way, and a seesaw driver must be written in firmware.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [DuPPa shop](https://www.duppa.net/shop/i2c-navkey/) | maker shop | I2C NavKey | 2026-11-18 | 14.00 EUR | not confirmed |  |

Check:
- hardware v1.2 has a JST PH 5-way (v1.1 JST XH, other pin order) (one of v1.2): before ordering. The listing. Outside it: Buy the part by another listing.
- board thickness (its four M2 x 6 reach their nuts through it) (1.44 to 1.76; modelled as NAVKEY_PCB[2]): on arrival. Calipers. Outside it: Thicker: M2 x 8 in place of the four M2 x 6.

## Power

### Mean Well GST60A24-P1J, 24 V 60 W brick, LPS, 5.5 x 2.1 barrel plug

- **Defined by:** Mean Well GST60A24-P1J (Mean Well GST60A24-P1J)
- **Quantity:** see note

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Master Electronics](https://www.masterelectronics.com/en/mean-well/gst60a24p1j-48236335.html) | authorised distributor | GST60A24-P1J | 2026-11-18 | $19.40 | 1,009 |  |
| [Bravo Electro](https://www.bravoelectro.com/gst60a24-p1j.html) | authorised distributor | GST60A24-P1J | 2026-11-18 | $19.40 | not confirmed | cart shown, no stock figure |

Check:
- lead diameter (its mouth saddle's tie grips 4.5 to 6.0) (4.5 to 6; modelled as BRICK_LEAD[0]): on arrival. Calipers. Outside it: Thinner: a turn of tape under the tie; fatter: use a 3.6 mm tie.
- plug body length with its strain relief (at most 52; modelled as PLUG_24V_L): on arrival. Calipers. Outside it: Longer: the plug still mates but its lead turns tighter than 4 x its diameter; leave the foot hood off, or use the listed brick.
- plug overmold diameter (at most 16; modelled as PLUG_24V_D): on arrival. Calipers. Outside it: Fatter: it does not enter the jack's pocket; use the listed brick.
- 24 V, centre positive, LPS / Class 2 (one of 24 V centre positive): before ordering. The label. Outside it: Buy the part by another listing.

### IEC C13 to NEMA 5-15P mains cord, 18 AWG, UL

- **Defined by:** IEC 60320 C13 / NEMA 5-15P cord set, 18 AWG (Qualtek 312007-01)
- **Quantity:** see note
- **Note:** The brick has a C14 inlet and comes without a cord.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=Qualtek 312007-01) | authorised distributor |  | search result |  | not confirmed | Qualtek 2 m SJT; stock not read |
| Bravo Electro | authorised distributor | C13 cord | not re-read |  | not confirmed | offered with the brick; part number not read |

### Panel DC jack Same Sky PJ-005A, 2.0 mm pin, 5/16-32 bushing, with nut and washer

- **Defined by:** Same Sky PJ-005A (rev 1.09 drawing) (Same Sky PJ-005A)
- **Quantity:** 1
- **Also accepted:** Switchcraft 722A: second maker; Digi-Key SC1049-ND, 0 in stock, due 08-Dec-2026
- **Note:** Hold the lugs while tightening the nut.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/detail/same-sky-formerly-cui-devices/PJ-005A/165838) | authorised distributor | CP-5-ND | 2026-11-18 | $3.13 | 16,642 |  |
| [Master Electronics](https://www.masterelectronics.com/en/same-sky%C2%AE/pj005a-52141852.html) | authorised distributor | PJ-005A | not re-read |  | not confirmed | sold in 10s |

Check:
- behind the flange to the lug tips (the rear-right bay's clearance) (15 to 16; modelled as DC_JACK_BEHIND[2]): on arrival. Calipers. Outside it: Longer lugs: bend each tip down 2 mm before soldering.

### Schneider XB5AS8445 E-stop, 40 mm red, turn to release, 1 NO + 1 NC

- **Defined by:** Schneider Electric XB5AS8445 (Schneider Electric XB5AS8445)
- **Quantity:** 1

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/detail/schneider-electric/XB5AS8445/16614258) | authorised distributor | 4008-XB5AS8445-ND | not re-read | $121.28 | 27 | earlier read |
| Newark | authorised distributor | 66AH7634 | search result |  | not confirmed |  |
| [Mouser](https://www.mouser.com/c/?q=996-XB5AS8445) | authorised distributor | 996-XB5AS8445 | search result |  | not confirmed |  |

Check:
- depth behind the panel's rear face, contact blocks on (at most 55; modelled as XB5_BEHIND): on arrival. Calipers. Outside it: Deeper (a second contact row is 66.6): it does not fit the bay; use one row of blocks.

### Schneider ZBY9101 yellow 60 mm legend

- **Defined by:** Schneider Electric ZBY9101 (Schneider Electric ZBY9101)
- **Quantity:** 1
- **Note:** Fallback: print the disc in yellow.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=4008-ZBY9101-ND) | authorised distributor | 4008-ZBY9101-ND | not re-read |  | 2 | earlier read |
| Galco | authorised distributor | ZBY9101 | search result |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B0018L8IYU) | marketplace | B0018L8IYU | not re-read |  | not confirmed |  |

Check:
- thickness (the E-stop clamps it with the 3 mm wall, 6 in all at the most) (0.5 to 3; modelled as ESTOP_LEGEND_T): on arrival. Calipers. Outside it: Thicker: the E-stop's nut has no thread left; leave the legend off and print the disc in yellow at 1 mm.
- bore (it hangs on the E-stop's thread under the collar) (22 to 26; modelled as ESTOP_LEGEND_BORE): on arrival. Calipers. Outside it: Smaller: ream it to 22.5; larger: it still hangs under the collar, centre it by eye.

### Schneider XB5AA61 blue push button, 1 NO (RESET)

- **Defined by:** Schneider Electric XB5AA61 (Schneider Electric XB5AA61)
- **Quantity:** 1

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/detail/schneider-electric/XB5AA61/16612475) | authorised distributor | 4008-XB5AA61-ND | not re-read |  | 10 | earlier read |
| [Mouser](https://www.mouser.com/c/?q=996-XB5AA61) | authorised distributor | 996-XB5AA61 | search result |  | 9 |  |
| [Amazon](https://www.amazon.com/dp/B0028YBMYE) | marketplace | B0028YBMYE | not re-read |  | not confirmed |  |

Check:
- depth behind the panel's rear face, contact block on (at most 55; modelled as XB5_BEHIND): on arrival. Calipers. Outside it: Deeper: it does not fit the bay; use one contact block.
- bezel diameter on the panel (Schneider's sheet: 28.5) (at least 27.5; modelled as XB5_BEZEL_D): on arrival. Calipers. Outside it: Smaller: the hole's flat roof corners show; print a trim ring like the NavKey's.

### E-Switch RA1113112R rocker switch (power)

- **Defined by:** E-Switch RA1113112R (E-Switch RA1113112R)
- **Quantity:** 1
- **Also accepted:** Wurth 471001264143: same cut-out
- **Note:** 4.8 mm tabs.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/detail/e-switch/RA1113112R/3778055) | authorised distributor | EG5619-ND | not re-read |  | 8,252 | proposer's read |
| [Mouser](https://www.mouser.com/c/?q=RA1113112R) | authorised distributor |  | search result |  | not confirmed |  |
| Newark | authorised distributor |  | search result |  | not confirmed |  |

Check:
- snap-in cut-out width (19.2 to 19.6; modelled as ROCKER_CUT[0]): before ordering. The maker's drawing. Outside it: Buy the part by another listing.
- snap-in cut-out height, the maker's 13.0 or more (at least 13; modelled as ROCKER_CUT[1]): before ordering. The maker's drawing. Outside it: Buy the part by another listing.

### Finder 38.52.7.024.0050 relay (K1)

- **Defined by:** Finder 38.52.7.024.0050 (Finder 38.52.7.024.0050)
- **Quantity:** 1

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/detail/finder-relays-inc/38-52-7-024-0050/10055815) | authorised distributor | 2066-38.52.7.024.0050-ND | not re-read |  | 802 | earlier read |
| Newark | authorised distributor | 08X7079 | not re-read |  | not confirmed | page not read; Farnell stock in snippets |

### TS35 x 7.5 slotted DIN rail, 45 mm

- **Defined by:** IEC / EN 60715 TH 35-7.5, slotted, 1 mm steel
- **Quantity:** 1; cut 45 mm from a 1 m length

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [AutomationDirect](https://www.automationdirect.com/pn/DN-R35S-150-4) | named shop | DN-R35S-150-4 | not re-read | $8.00 for 4 x 1 m | not confirmed | proposer's read |
| [Amazon](https://www.amazon.com/dp/B019Q7153S) | marketplace | B019Q7153S | not re-read |  | not confirmed | not opened |

Check:
- slots 6.3 x 18 on a 25 mm pitch, else drill two holes 25 apart (one of 25): on arrival. Calipers. Outside it: Another pitch: drill two 3.4 mm holes 25 apart in the rail's web.

### Fuse terminal 5 x 20 for DIN rail, Phoenix UT 4-HESI (5X20), not LED

- **Defined by:** Phoenix Contact 3046032 (Phoenix Contact 3046032)
- **Quantity:** 2

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Master Electronics](https://www.masterelectronics.com/en/phoenix-contact/3046032-12158201.html) | authorised distributor | 3046032 | 2026-11-18 | $6.14 | 25 |  |
| [Digi-Key](https://www.digikey.com/en/products/detail/phoenix-contact/3046032/2051197) | authorised distributor | 277-2034-ND | 2026-11-18 |  | 0, 50 due 19-Nov-2026 |  |

Not this: UT 4-HESI LED variants.

### Fuse 5 x 20 mm T3.15A 250 V (F1)

- **Defined by:** IEC 60127-2/3 time-lag T3.15A (Littelfuse 02183.15MXP)
- **Quantity:** 1

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=F1754-ND) | authorised distributor | F1754-ND | not re-read |  | not confirmed | earlier read |
| [Amazon](https://www.amazon.com/dp/B07X2K4NTQ) | marketplace | B07X2K4NTQ | not re-read |  | not confirmed | BOJACK |

Check:
- end cap reads T, not F (one of T): on arrival, before wiring. Read the cap. Outside it: A fast (F) fuse blows on the driver's inrush: get the T.

### Fuse 5 x 20 mm T2A 250 V (F2)

- **Defined by:** IEC 60127-2/3 time-lag T2A (Littelfuse 0218002.MXP)
- **Quantity:** 1

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=F1746-ND) | authorised distributor | F1746-ND | not re-read |  | not confirmed | earlier read |
| [Amazon](https://www.amazon.com/dp/B07X3GFV8K) | marketplace | B07X3GFV8K | not re-read |  | not confirmed | BOJACK |

Check:
- end cap reads T, not F (one of T): on arrival, before wiring. Read the cap. Outside it: A fast (F) fuse blows on the DC-DCs' inrush: get the T.

### Resistor 2.2 ohm 3 W wirewound, non-flammable (inrush)

- **Defined by:** Vishay AC03000002208JAC00 (Vishay AC03000002208JAC00)
- **Quantity:** 1
- **Also accepted:** Vishay Dale RS02B2R200FE12: another wirewound body

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=749-AC03000002208JAC00CT-ND) | authorised distributor | 749-AC03000002208JAC00CT-ND | not re-read |  | 1,794 | proposer's read |
| Newark | authorised distributor | 24R5503 | not re-read |  | not confirmed | listed; stock not read |

Check:
- body length (at most 16; modelled as R_INRUSH[0]): on arrival, before wiring. Calipers. Outside it: Longer: it does not lie between its two saddles; use the listed part.
- body diameter (at most 6; modelled as R_INRUSH[1]): on arrival, before wiring. Calipers. Outside it: Fatter: it stands off its saddles; use the listed part.

### Resistor 2.2 kohm 0.6 W metal film

- **Defined by:** Vishay MRS25000C2201FCT00 (Vishay MRS25000C2201FCT00)
- **Quantity:** see note
- **Also accepted:** TE LR1F2K2: another maker

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=BC4060CT-ND) | authorised distributor | BC4060CT-ND | not re-read |  | not confirmed | proposer's read |
| [Mouser](https://www.mouser.com/c/?q=MRS25000C2201FCT00) | authorised distributor | 594-MRS25000C2201FCT | 2026-11-20 | $0.25 | 24,917 | minimum 1 |
| [Amazon](https://www.amazon.com/dp/B0CZJS93CG) | marketplace | B0CZJS93CG | not re-read |  | not confirmed |  |

### DC-DC 24 to 5 V isolated regulated, 3 W SIP8

- **Defined by:** Mean Well SPBW03F-05 (Mean Well SPBW03F-05)
- **Quantity:** 1
- **Also accepted:** Traco TMR 3-2411: same SIP8 pin-out
- **Also accepted:** RECOM RS3-2405S: only after the bench check

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=SPBW03F-05) | authorised distributor | 1866-4802-ND | 2026-11-18 | $8.25 | 2,703 |  |
| [Bravo Electro](https://www.bravoelectro.com/spbw03f-05.html) | authorised distributor | SPBW03F-05 | not re-read | $9.73 | not confirmed | proposer's read |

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

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=1866-4803-ND) | authorised distributor | 1866-4803-ND | not re-read | $8.25 | 3,959 | proposer's read |
| [Bravo Electro](https://www.bravoelectro.com/spbw03f-12.html) | authorised distributor | SPBW03F-12 | not re-read | $9.73 | not confirmed |  |

Check:
- body length (21.3 to 22.3; modelled as DCDC_12V[0]): on arrival. Calipers. Outside it: Use one of the three listed makers' parts: the carrier's fences are cut for this body.
- body thickness (at most 9.7; modelled as DCDC_12V[1]): on arrival. Calipers. Outside it: Use one of the three listed makers' parts.
- body height (at most 11.6; modelled as DCDC_12V[2]): on arrival. Calipers. Outside it: Use one of the three listed makers' parts.
- pin row from the marked face (3.2 to 3.5; modelled as DCDC_PIN_ROW): on arrival. Calipers. Outside it: Use one of the three listed makers' parts: the pins would miss their leads' lane.

### WAGO 221-413 lever connector

- **Defined by:** WAGO 221-413 (WAGO 221-413)
- **Quantity:** 8
- **Note:** Genuine WAGO.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=2946-221-413-ND) | authorised distributor | 2946-221-413-ND | not re-read |  | 430,038 | proposer's read |
| Del City | named shop | 907061 | search result |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B0719LG1TF) | marketplace | B0719LG1TF | not re-read |  | not confirmed |  |

Check:
- width across the three entries (WAGO's sheets give 18.7 and 18.8) (18.7 to 18.8; modelled as WAGO_221[0]): on arrival. Calipers. Outside it: A copy of another size does not stand in the holder: use genuine WAGO 221-413.
- an open lever stands this far out of its face (at most 13.5; modelled as WAGO_LEVER): on arrival. Calipers. Outside it: Further: lift the holder out on its two screws to open that lever.

Not this: 221-413 copies (sizes differ).

## Host link

### Adafruit 5335 CP2102N Friend, USB-C (CTRL)

- **Defined by:** Adafruit product 5335 (Adafruit 5335)
- **Quantity:** 1

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Adafruit](https://www.adafruit.com/product/5335) | maker shop | 5335 | not re-read | $5.95 | not confirmed | deciding agent's read |
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=1528-5335-ND) | authorised distributor | 1528-5335-ND | not re-read |  | 1,466 | deciding agent's read |

Check:
- board thickness (the board lies component face down on two rails, so this only moves its bare face) (1.44 to 1.76; modelled as CTRL_ADAPTER[2]): on arrival. Calipers. Outside it: It will not slide into its grooves: pare the grooves' upper lips.
- the USB-C shell's middle over the component face (1.43 to 2.03; modelled as USB_C_AXIS_ABOVE_PCB): on arrival. Calipers: half the shell's height from the board. Outside it: The plug meets the window's edge: file that edge of the usb_plate's window.
- the shell's mouth past the board's edge (0.74 to 1.04; modelled as USB_C_MOUTH[0]): on arrival. Calipers. Outside it: Shorter: the socket stands further behind its window and the plug still mates; longer: pare the bar behind the board by the difference.
- nothing on the component face within 0.7 mm of either long edge (the rails lie there) (one of clear): on arrival. Look. Outside it: A part there: nick the rail under it with a knife.

### Parallax Prop Plug 32201 Rev E (Micro-B) (PROG)

- **Defined by:** Parallax 32201 (Parallax 32201)
- **Quantity:** 1

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/detail/parallax-inc/32201/1774508) | authorised distributor | 32201-ND | 2026-11-18 | $21.58 | 41 |  |
| [Parallax shop](https://www.parallax.com/) | maker shop | 32201 | not re-read | $18.95 | not confirmed | first search |
| [Mouser](https://www.mouser.com/c/?q=619-32201) | authorised distributor | 619-32201 | not re-read |  | not confirmed |  |

Check:
- board thickness (0.8 to 1.6; modelled as PROP_PLUG_PCB_T[0]): on arrival. Calipers. Outside it: Thicker: pare the grooves' upper lips until the board slides in.
- height over all, board and connectors (3.5 to 5; modelled as PROP_PLUG_OVER_ALL[0]): on arrival. Calipers. Outside it: Taller: pare the pocket's floor under the connectors.
- the Micro-B shell's middle over the component face (0.95 to 1.55; modelled as MICROB_AXIS_ABOVE_PCB): on arrival. Calipers: half the shell's height from the board. Outside it: The plug meets the window's edge: file that edge of the usb_plate's window.
- the shell's mouth past the board's edge (0.7 to 1.6; modelled as MICROB_MOUTH[0]): on arrival. Calipers. Outside it: Longer: pare the bar behind the board by the difference.
- nothing on the component face within 0.7 mm of either long edge (the rails lie there) (one of clear): on arrival. Look. Outside it: A part there: nick the rail under it with a knife.
- Rev E, Micro-B; read the 4-way pin order and mark G (one of Rev E): on arrival, before wiring. Look. Outside it: An older revision (Mini-B) does not fit the window: get Rev E.

### Male/male jumper ribbon, 2.54 mm, 28 AWG, 300 mm (W12d: 4 ways)

- **Defined by:** Adafruit 1955 (Adafruit 1955)
- **Quantity:** see note
- **Note:** Any 2.54 mm M/M jumper ribbon 200 mm or longer will do.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Adafruit](https://www.adafruit.com/product/1955) | maker shop | 1955 | not re-read | $3.95 | not confirmed | deciding agent's read |
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=Adafruit 1955) | authorised distributor |  | not re-read |  | not confirmed | named by Adafruit; order number not confirmed |

### USB A to USB-C data cable (CTRL)

- **Defined by:** USB 2.0 A to C data cable (Adafruit 4474)
- **Quantity:** see note

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Adafruit](https://www.adafruit.com/product/4474) | maker shop | 4474 | search result | $4.95 | not confirmed |  |
| Amazon | marketplace |  | not re-read |  | not confirmed | generic USB-C data cable |

Check:
- plug body width (at most 15; modelled as USB_C_OPEN[0]): before ordering. The listing or calipers. Outside it: Buy the part by another listing.
- plug body thickness (at most 9; modelled as USB_C_OPEN[1]): before ordering. The listing or calipers. Outside it: Buy the part by another listing.

### USB A to Micro-B data cable, not charge-only (PROG)

- **Defined by:** USB 2.0 A to Micro-B data cable (Adafruit 592)
- **Quantity:** see note

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Adafruit](https://www.adafruit.com/product/592) | maker shop | 592 | search result | $2.95 | shown both ways |  |
| Amazon | marketplace |  | not re-read |  | not confirmed | generic Micro-B data cable |

Check:
- plug body width (at most 10.6; modelled as USB_MICROB_PLUG[0]): before ordering. The listing or calipers. Outside it: Buy the part by another listing.
- plug body thickness (at most 8.5; modelled as USB_MICROB_PLUG[1]): before ordering. The listing or calipers. Outside it: Buy the part by another listing.

Not this: charge-only Micro-B cable.

## Wiring

### Shielded cable 6 x 28 AWG foil + drain, 3.25 mm (the force cable)

- **Defined by:** Alpha Wire 78106 (EcoCable Mini) (Alpha Wire 78106 SL199)
- **Quantity:** 1.5 m (1.1 m cut); by the foot (10 ft)

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/detail/alpha-wire/78106-SL199/4989270) | authorised distributor | 78106 SL199 | 2026-11-18 |  | 4,842 ft |  |
| [OnlineComponents](https://www.onlinecomponents.com/en/productdetail/alpha-wire/78106sl199-48253956.html) | authorised distributor | 78106-SL199 | 2026-11-18 |  | 190 ft | minimum 5 ft; marked discontinued there |

Check:
- outside diameter (at most 3.5; modelled as SIGNAL_CABLE_D): before ordering. A substitute: 5 or more cores 28-26 AWG, overall shield with drain. Outside it: Buy the part by another listing.

### Hook-up wire UL1007 26 AWG 7/34 stranded, six colours

- **Defined by:** UL style 1007 26 AWG (Remington Industries 26UL1007STRKIT)
- **Quantity:** 30.5 m (24.3 m cut)

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Remington Industries](https://www.remingtonindustries.com/hook-up-wire/electronics/ul1007-300-volt/) | maker shop | 26UL1007STRKIT | search result |  | not confirmed | the wire maker's own shop (its UL1007 range seen 2026-11-20; the kit's page not opened) |
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=A3049B-100-ND) | authorised distributor | A3049B-100-ND | not re-read |  | not confirmed | Alpha Wire 3049 spools |

Check:
- insulation diameter (at most 1.3; modelled as HOOKUP_D[0.14]): before ordering. The datasheet. Outside it: Buy the part by another listing.

Not this: silicone wire.

### Hook-up wire UL1007 22 AWG stranded, red and black

- **Defined by:** UL style 1007 22 AWG (Remington Industries 22UL1007STRKIT)
- **Quantity:** 4 m (2.8 m cut)

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Remington Industries](https://www.remingtonindustries.com/hook-up-wire/electronics/ul1007-300-volt/) | maker shop | 22UL1007STRKIT | search result |  | not confirmed | the wire maker's own shop (its UL1007 range seen 2026-11-20; the kit's page not opened) |
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=Alpha Wire 3051) | authorised distributor |  | not re-read |  | not confirmed | Alpha Wire 3051 spools |

### Hook-up wire UL1007 18 AWG stranded, red, black, green

- **Defined by:** UL style 1007 18 AWG (Remington Industries 18UL1007STRKIT)
- **Quantity:** 3.5 m (2.5 m cut)
- **Note:** Green-yellow is not required.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Remington Industries](https://www.remingtonindustries.com/hook-up-wire/electronics/ul1007-300-volt/) | maker shop | 18UL1007STRKIT | search result |  | not confirmed | the wire maker's own shop (its UL1007 range seen 2026-11-20; the kit's page not opened) |
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=Alpha Wire 3055) | authorised distributor |  | not re-read |  | not confirmed | Alpha Wire 3055 spools |
| Amazon | marketplace |  | not re-read |  | not confirmed | SCHDRA 18 AWG kit |

### Molex Micro-Fit 3.0 receptacle housing, 2 x 2, 43025-0400

- **Defined by:** Molex 43025-0400 (Molex 43025-0400)
- **Quantity:** see note
- **Note:** Edge field connectors.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=WM1784-ND) | authorised distributor | WM1784-ND | not re-read |  | not confirmed | earlier read |
| [Mouser](https://www.mouser.com/c/?q=43025-0400) | authorised distributor |  | not re-read |  | not confirmed | snapshot stock |

### Molex Micro-Fit 3.0 receptacle housing, 2 x 3, 43025-0600

- **Defined by:** Molex 43025-0600 (Molex 43025-0600)
- **Quantity:** see note
- **Note:** Edge field connectors, the J4 lead among them.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=WM1785-ND) | authorised distributor | WM1785-ND | not re-read |  | not confirmed | earlier read |
| [Mouser](https://www.mouser.com/c/?q=43025-0600) | authorised distributor |  | not re-read |  | not confirmed | snapshot stock |

### Molex Micro-Fit 3.0 receptacle housing, 2 x 5, 43025-1000

- **Defined by:** Molex 43025-1000 (Molex 43025-1000)
- **Quantity:** see note

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=WM1787-ND) | authorised distributor | WM1787-ND | not re-read |  | not confirmed | earlier read |
| [Mouser](https://www.mouser.com/c/?q=43025-1000) | authorised distributor |  | not re-read |  | not confirmed | snapshot stock |

### Molex Micro-Fit 3.0 receptacle housing, 1 x 3, 43645-0300

- **Defined by:** Molex 43645-0300 (Molex 43645-0300)
- **Quantity:** see note

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=WM1846-ND) | authorised distributor | WM1846-ND | not re-read |  | not confirmed | earlier read |
| [Mouser](https://www.mouser.com/c/?q=43645-0300) | authorised distributor |  | not re-read |  | not confirmed | snapshot stock |

### Molex Micro-Fit 3.0 receptacle housing, 1 x 5, 43645-0500

- **Defined by:** Molex 43645-0500 (Molex 43645-0500)
- **Quantity:** see note

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=WM1848-ND) | authorised distributor | WM1848-ND | not re-read |  | not confirmed | earlier read |
| [Mouser](https://www.mouser.com/c/?q=43645-0500) | authorised distributor |  | not re-read |  | not confirmed | snapshot stock |

### Molex Micro-Fit 3.0 female crimp terminal, 26-30 AWG

- **Defined by:** Molex 43030-0010 (Molex 43030-0010)
- **Quantity:** buy 100

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=WM1838-ND) | authorised distributor | WM1838-ND | not re-read |  | not confirmed | earlier read |
| [Mouser](https://www.mouser.com/c/?q=538-43030-0010) | authorised distributor | 538-43030-0010 | not re-read |  | not confirmed | snapshot |

Not this: 43030-0001 / 43030-0007 (20-24 AWG).

### Molex SL housing 50-57-9402 (DS2 Addon J2)

- **Defined by:** Molex 50-57-9402 (Molex 50-57-9402)
- **Quantity:** see note

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=WM2900-ND) | authorised distributor | WM2900-ND | not re-read |  | not confirmed | earlier read |
| [Mouser](https://www.mouser.com/c/?q=50-57-9402) | authorised distributor | 538-50-57-9402 | search result |  | 156,666 | Findchips 2026-11-20 |
| [Newark](https://www.newark.com/) | authorised distributor | 59M5717 | search result |  | 59,305 | Findchips 2026-11-20 |

### Molex SL crimp contact 16-02-0103 (DS2 Addon J2)

- **Defined by:** Molex 16-02-0103 (Molex 16-02-0103)
- **Quantity:** buy 10

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=WM2512-ND) | authorised distributor | WM2512-ND | not re-read |  | not confirmed | earlier read |
| [Mouser](https://www.mouser.com/c/?q=16-02-0103) | authorised distributor | 538-16-02-0103 | search result |  | 166,607 | Findchips 2026-11-20 |
| [Newark](https://www.newark.com/) | authorised distributor | 01AM6649 | search result |  | 38,968 | Findchips 2026-11-20 |

### JST PH 5-way housing PHR-5 (NavKey end of W9)

- **Defined by:** JST PHR-5 (JST PHR-5)
- **Quantity:** see note

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/detail/jst-sales-america-inc/PHR-5/608605) | authorised distributor | 455-1163-ND | not re-read |  | not confirmed | deciding agent's read |
| [Newark](https://www.newark.com/) | authorised distributor | 92K8051 | search result |  | 389,169 | Findchips 2026-11-20 |
| [Mouser](https://www.mouser.com/c/?q=PHR-5) | authorised distributor | 306-PHR-5PP | search result |  | 90,161 | Findchips 2026-11-20 |

### JST PH crimp contact SPH-002T-P0.5S

- **Defined by:** JST SPH-002T-P0.5S (JST SPH-002T-P0.5S)
- **Quantity:** buy 10

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=SPH-002T-P0.5S) | authorised distributor |  | search result |  | not confirmed |  |
| [Newark](https://www.newark.com/) | authorised distributor | 06R6484 | search result |  | 7,217,785 | Findchips 2026-11-20 |
| [Mouser](https://www.mouser.com/c/?q=SPH-002T-P0.5S) | authorised distributor | 306-SPH-002T-P0.5S | search result |  | 1,400,261 | Findchips 2026-11-20 |

### 2.54 mm crimp housing 1 x 3

- **Defined by:** Harwin M20-1060300 (Harwin M20-1060300)
- **Quantity:** see note
- **Note:** Do not mix a kit's contacts with Harwin housings.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=952-2228-ND) | authorised distributor | 952-2228-ND | not re-read |  | not confirmed |  |
| [Mouser](https://www.mouser.com/c/?q=M20-1060300) | authorised distributor | 855-M20-1060300 | 2026-11-20 | $0.15 | 24,453 | minimum 1 |

### 2.54 mm crimp housing 1 x 4

- **Defined by:** Harwin M20-1060400 (Harwin M20-1060400)
- **Quantity:** see note
- **Note:** Do not mix a kit's contacts with Harwin housings.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=952-2229-ND) | authorised distributor | 952-2229-ND | not re-read |  | not confirmed |  |
| [Mouser](https://www.mouser.com/c/?q=M20-1060400) | authorised distributor | 855-M20-1060400 | 2026-11-20 | $0.22 | 12,619 | minimum 1 |

### 2.54 mm crimp housing 1 x 5

- **Defined by:** Harwin M20-1060500 (Harwin M20-1060500)
- **Quantity:** see note
- **Also accepted:** Amphenol 65039-032LF: 5-way
- **Note:** Do not mix a kit's contacts with Harwin housings.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=952-2230-ND) | authorised distributor | 952-2230-ND | not re-read |  | not confirmed |  |
| [Mouser](https://www.mouser.com/c/?q=M20-1060500) | authorised distributor | 855-M20-1060500 | 2026-11-20 | $0.24 | 3,955 | minimum 1 |

### 2.54 mm crimp contact, female

- **Defined by:** Harwin M20-1160042 (Harwin M20-1160042)
- **Quantity:** buy 25
- **Note:** Sleeve 28 AWG cores.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=952-M20-1160042CT-ND) | authorised distributor | 952-M20-1160042CT-ND | not re-read |  | not confirmed |  |
| [Mouser](https://www.mouser.com/c/?q=M20-1160042) | authorised distributor | 855-M20-1160042 | 2026-11-20 | $0.10 | 358,326 | minimum 1 |

### Quick-connect receptacle 0.187 x 0.032 in, fully insulated, 22-18 AWG, red

- **Defined by:** TE 2-520193-2 (TE Connectivity 2-520193-2)
- **Quantity:** see note

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=A27806CT-ND) | authorised distributor | A27806CT-ND | not re-read |  | not confirmed | earlier read |
| [Newark](https://www.newark.com/) | authorised distributor | 27X7155 | search result |  | 13,500 | Findchips 2026-11-20; minimum not seen; Mouser's 571-25201932-CT cut strip is 100 minimum |
| Amazon | marketplace |  | not re-read |  | not confirmed | NSI IF22-187-3N |

Not this: 0.020 in tab quick-connect.

### Butt splice 22-16 AWG, red

- **Defined by:** TE 320559 (TE Connectivity 320559)
- **Quantity:** see note

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=A1069-ND) | authorised distributor | A1069-ND | not re-read |  | not confirmed | deciding agent's read |
| [Mouser](https://www.mouser.com/c/?q=320559) | authorised distributor | 571-320559 | 2026-11-20 | $1.31 | 76,411 | minimum 1 |
| [Amazon](https://www.amazon.com/dp/B07YGD9C9R) | marketplace | B07YGD9C9R | not re-read |  | not confirmed | 3M vinyl butt connector 22-18 AWG |

### Ferrule DIN 46228-4, 0.14 mm2

- **Defined by:** Phoenix 3203011 (Phoenix Contact 3203011)
- **Quantity:** see note
- **Note:** Pull-test every 0.14.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=3203011) | authorised distributor |  | not re-read |  | not confirmed | earlier read |
| [Mouser](https://www.mouser.com/c/?q=3203011) | authorised distributor |  | not re-read |  | not confirmed | snapshot |

### Ferrule DIN 46228-4, 0.34 mm2

- **Defined by:** Phoenix 3203066 (Phoenix Contact 3203066)
- **Quantity:** see note

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=3203066) | authorised distributor |  | not re-read |  | not confirmed | earlier read |
| [Mouser](https://www.mouser.com/c/?q=3203066) | authorised distributor |  | not re-read |  | not confirmed | snapshot |

### Ferrule DIN 46228-4, 0.75 mm2

- **Defined by:** Phoenix 3200519 (Phoenix Contact 3200519)
- **Quantity:** see note

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=3200519) | authorised distributor |  | not re-read |  | not confirmed | earlier read |
| [Mouser](https://www.mouser.com/c/?q=3200519) | authorised distributor |  | not re-read |  | not confirmed | snapshot |

### Ferrule DIN 46228-4, 1.0 mm2 (18 AWG if needed)

- **Defined by:** Phoenix 3200030 (Phoenix Contact 3200030)
- **Quantity:** see note

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=3200030) | authorised distributor |  | not re-read |  | not confirmed | earlier read |
| [Mouser](https://www.mouser.com/c/?q=3200030) | authorised distributor |  | not re-read |  | not confirmed | snapshot |

### Heat-shrink 2:1 polyolefin assortment 1.5-6.5 mm

- **Defined by:** UL 224 polyolefin 2:1
- **Quantity:** see note

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [SparkFun](https://www.sparkfun.com/) | named shop | PRT-09353 | not re-read |  | not confirmed |  |
| Amazon | marketplace |  | not re-read |  | not confirmed | polyolefin 2:1 assortment |

### Heat-shrink 2:1 polyolefin, white, 3/16 in (labels)

- **Defined by:** SAE AMS-DTL-23053/5 class 1 polyolefin 2:1, 3/16 in, white (3M FP-301-3/16-WHITE)
- **Quantity:** 1 ft
- **Also accepted:** Alpha Wire F2213/16 WH103: another maker
- **Also accepted:** TE RNF-100-3/16-WH: another maker

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=3M FP-301 3/16 white) | authorised distributor |  | 2026-11-18 |  | 1,047 ft | 3M FP-301 by the foot |
| [Master Electronics](https://www.onlinecomponents.com/) | authorised distributor | F2213/16-WH103 | search result |  | 596 | Findchips 2026-11-20; Alpha Wire FIT 221 3/16 white, sold as onlinecomponents.com |

### Ring terminal #10 / M5, 22-18 AWG, red

- **Defined by:** Panduit PV18-10R (Panduit PV18-10R)
- **Quantity:** see note

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=298-10080-ND) | authorised distributor | 298-10080-ND | not re-read |  | not confirmed | deciding agent's read |
| [Mouser](https://www.mouser.com/c/?q=PV18-10R-CY) | authorised distributor | 644-PV18-10R-CY | 2026-11-20 | $0.79 | 8,699 | minimum 1; -CY is the packaging suffix |
| [Amazon](https://www.amazon.com/dp/B07YCQJ4MS) | marketplace | B07YCQJ4MS | not re-read |  | not confirmed | 3M ring terminal #10 |

### Cable tie nylon 6.6, 100 x 2.5 mm

- **Defined by:** Panduit PLT1M-C0 (Panduit PLT1M-C0)
- **Quantity:** 90 (58 tie points)

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=298-1040-ND) | authorised distributor | 298-1040-ND | not re-read |  | not confirmed | deciding agent's read |
| [Mouser](https://www.mouser.com/c/?q=PLT1M-C0) | authorised distributor | 644-PLT1M-C0 | 2026-11-20 | $0.267 each | 79,800 | sold by the bag of 100 |
| Amazon | marketplace |  | not re-read |  | not confirmed | GTSE 4 in x 2.5 mm pack |

### Cable tie nylon 6.6, 290 x 3.6 mm

- **Defined by:** Panduit PLT3I-C0 (Panduit PLT3I-C0)
- **Quantity:** see note

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=298-1052-ND) | authorised distributor | 298-1052-ND | not re-read |  | not confirmed | deciding agent's read |
| [Mouser](https://www.mouser.com/c/?q=PLT3I-C0) | authorised distributor | 644-PLT3I-C0 | 2026-11-20 |  | 24,200 | sold by the bag of 100 |
| Amazon | marketplace |  | not re-read |  | not confirmed | GTSE 12 in x 3.6 mm pack |

Check:
- tie width 3.5-3.7 mm: the arches' tunnel takes the widest (at least 3.7; modelled as TIE_TUNNEL[0]): before ordering. The listing. Outside it: Buy the part by another listing.

### Acrylic conformal coating, brush, 55 ml

- **Defined by:** MG Chemicals 419D-55ML (MG Chemicals 419D-55ML)
- **Quantity:** see note

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Digi-Key](https://www.digikey.com/en/products/result?keywords=473-1388-ND) | authorised distributor | 473-1388-ND | not re-read |  | not confirmed | earlier read |
| [Mouser](https://www.mouser.com/c/?q=419D-55ML) | authorised distributor | 590-419D-55ML | search result |  | 127 | Findchips 2026-11-20 |
| [Amazon](https://www.amazon.com/dp/B0FJX5LPR7) | marketplace | B0FJX5LPR7 | not re-read |  | not confirmed | MG Chemicals 419D-55ML |

## Fasteners

### M2 x 6 socket head, 12.9 black

- **Defined by:** ISO 4762 M2 x 6
- **Quantity:** 4

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [McMaster-Carr](https://www.mcmaster.com/) | named shop |  | search result |  | not confirmed | ISO 4762 M2 x 6 by the catalogue filter; no number read |
| [Zoro](https://www.zoro.com/zoro-select-m2-040-socket-head-cap-screw-black-oxide-steel-6-mm-length-100-pk-m070000200006/i/G2851274) | named shop | G2851274 | search result |  | not confirmed | Zoro Select M07000.020.0006, DIN 912 black oxide, 100 pk |

### M2 x 16 socket head, 12.9 black

- **Defined by:** ISO 4762 M2 x 16
- **Quantity:** 8

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [McMaster-Carr](https://www.mcmaster.com/) | named shop |  | search result |  | not confirmed | ISO 4762 M2 x 16 by the catalogue filter; no number read |
| [Zoro](https://www.zoro.com/zoro-select-m2-040-socket-head-cap-screw-socket-black-oxide-steel-16-mm-length-100-pk-m070000200016/i/G9485113) | named shop | G9485113 | search result | $4.99 per 100 | not confirmed | Zoro Select M07000.020.0016, DIN 912 class 12.9 black oxide |

### M3 x 6 socket head, 12.9 black

- **Defined by:** ISO 4762 M3 x 6
- **Quantity:** 4

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [BelMetric](https://belmetric.com/m3x0-5-socket-head-cap-screw-din-912-class-12-9/) | named shop | BSH3X6 | 2026-11-20 |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B0C8M4WK8D) | marketplace | B0C8M4WK8D | not re-read |  | not confirmed | DAKUO M3 12.9 black assortment |

### M3 x 8 socket head, 12.9 black

- **Defined by:** ISO 4762 M3 x 8
- **Quantity:** 16

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [BelMetric](https://belmetric.com/m3x0-5-socket-head-cap-screw-din-912-class-12-9/) | named shop | BSH3X8 | 2026-11-20 |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B0C8M4WK8D) | marketplace | B0C8M4WK8D | not re-read |  | not confirmed | DAKUO M3 12.9 black assortment |

### M3 x 10 socket head, 12.9 black

- **Defined by:** ISO 4762 M3 x 10
- **Quantity:** 19

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [BelMetric](https://belmetric.com/m3x0-5-socket-head-cap-screw-din-912-class-12-9/) | named shop | BSH3X10 | 2026-11-20 |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B0C8M4WK8D) | marketplace | B0C8M4WK8D | not re-read |  | not confirmed | DAKUO M3 12.9 black assortment |

### M3 x 12 socket head, 12.9 black

- **Defined by:** ISO 4762 M3 x 12
- **Quantity:** 29

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [BelMetric](https://belmetric.com/m3x0-5-socket-head-cap-screw-din-912-class-12-9/) | named shop | BSH3X12 | 2026-11-20 |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B0C8M4WK8D) | marketplace | B0C8M4WK8D | not re-read |  | not confirmed | DAKUO M3 12.9 black assortment |

Check:
- rail counterbore under 4.0 deep: use M3 x 14 on the rail (at least 4; modelled as RAIL_CBORE[1]): on arrival. Depth gauge on the rail. Outside it: Shallower: use M3 x 14 on the rail.

### M3 x 16 socket head, 12.9 black

- **Defined by:** ISO 4762 M3 x 16
- **Quantity:** 4

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [BelMetric](https://belmetric.com/m3x0-5-socket-head-cap-screw-din-912-class-12-9/) | named shop | BSH3X16 | 2026-11-20 |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B0C8M4WK8D) | marketplace | B0C8M4WK8D | not re-read |  | not confirmed | DAKUO M3 12.9 black assortment |

### M3 x 25 socket head, 12.9 black

- **Defined by:** ISO 4762 M3 x 25
- **Quantity:** 1

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [BelMetric](https://belmetric.com/m3x0-5-socket-head-cap-screw-din-912-class-12-9/) | named shop | BSH3X25 | 2026-11-20 |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B074SX7B94) | marketplace | B074SX7B94 | not re-read |  | not confirmed | HH Fasteners |

### M3 x 45 socket head, 12.9 black

- **Defined by:** ISO 4762 M3 x 45
- **Quantity:** 4
- **Note:** Any thread length.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [BelMetric](https://belmetric.com/m3x0-5-socket-head-cap-screw-din-912-class-12-9/) | named shop | BSH3X45 | 2026-11-20 |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B015A3FLWI) | marketplace | B015A3FLWI | not re-read |  | not confirmed | uxcell M3 x 45 |

### Dowel pin 3 m6 x 32, hardened, black

- **Defined by:** DIN 6325 / ISO 8734 3 m6 x 32, black oxide (JW Winco 6325-3M6-32-ST)
- **Quantity:** 4; a pack of 25 from McMaster
- **Also accepted:** Holo-Krome standard dowel, black lustre (ASME B18.8.5M and DIN 6325): black as sold, but listed only at 3 x 16, 20 and 25 (02007, 02009, 02011): no 3 x 32 was found
- **Note:** No black-oxide 3 x 32 hardened dowel was found at a US seller (2026-11-20): buy the bright ones and blacken them.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [McMaster-Carr](https://www.mcmaster.com/91595A138) | named shop | 91595A138 | search result |  | not confirmed | pack of 25; bright |
| [JW Winco](https://www.jwwinco.com/) | maker shop | 6325-3M6-32-ST | 2026-11-18 |  | not confirmed | delivery 'call'; bright |

Check:
- black: blacken a bright pin before it is pressed in (degrease, then cold blue: the black paint record's named alternative for bare steel) (one of black): on arrival. Look: no bright steel at the jaw faces. Outside it: Bright: cold-blue it before pressing it in.

Not this: DIN 7 soft dowel.

### M4 x 16 socket head, 12.9 black

- **Defined by:** ISO 4762 M4 x 16
- **Quantity:** 6

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [BelMetric](https://belmetric.com/m4x0-7-socket-head-cap-screw-din-912-class-12-9/) | named shop | BSH4X16 | not re-read |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B015A34ZMK) | marketplace | B015A34ZMK | not re-read |  | not confirmed | uxcell |

### M5 x 16 flanged button head, black

- **Defined by:** ISO 7380-2 M5 x 16
- **Quantity:** 10

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [BelMetric](https://belmetric.com/m5x0-8-allen-button-flange-a2-stainless-black-iso-7380-2/) | named shop | SBFA5X16BLKSS | not re-read |  | not confirmed | 16 mm stock not confirmed |
| [McMaster-Carr](https://www.mcmaster.com/) | named shop |  | not re-read |  | not confirmed | ISO 7380-2 M5; number not read |

Check:
- flange diameter over the bracket's 8.3 hole (11.1 to 11.8; modelled as FLANGE_HEAD[M5][0]): on arrival. Calipers. Outside it: A smaller flange sinks into the bracket's hole: add an M5 washer; a larger one: use the ISO 7380-2 screw.

### M5 x 16 socket head, 12.9 black

- **Defined by:** ISO 4762 M5 x 16
- **Quantity:** 29

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [BelMetric](https://belmetric.com/m5x0-8-socket-head-cap-screw-din-912-class-12-9/) | named shop | BSH5X16 | not re-read |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B0BLNLH7YY) | marketplace | B0BLNLH7YY | not re-read |  | not confirmed | MewuDecor |

### M5 x 16 countersunk, 10.9 black

- **Defined by:** ISO 10642 M5 x 16
- **Quantity:** 10

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [BelMetric](https://belmetric.com/m5x0-8-flat-head-cap-screw-steel-10-9-din-7991/) | named shop | SF5X16 | not re-read |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B07CPJP7NN) | marketplace | B07CPJP7NN | not re-read |  | not confirmed | Newport Fasteners |

### M5 x 25 countersunk, 10.9 black

- **Defined by:** ISO 10642 M5 x 25
- **Quantity:** 8

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [BelMetric](https://belmetric.com/m5x0-8-flat-head-cap-screw-steel-10-9-din-7991/) | named shop | SF5X25 | not re-read |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B0BYT2D2H3) | marketplace | B0BYT2D2H3 | not re-read |  | not confirmed | flat head kit |

### M6 x 30 hex head, fully threaded, 8.8

- **Defined by:** ISO 4017 M6 x 30
- **Quantity:** 2

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Amazon](https://www.amazon.com/dp/B0FY3P9XMP) | marketplace | B0FY3P9XMP | not re-read |  | not confirmed | MetricFasteners M6 x 30 full thread |
| [BelMetric](https://belmetric.com/m6x1-0-hex-bolt-steel-8-8-din-931-933/) | named shop | DIN 933 M6 | not re-read |  | not confirmed | 30 mm full thread not confirmed |
| [McMaster-Carr](https://www.mcmaster.com/) | named shop |  | not re-read |  | not confirmed | ISO 4017 M6 x 30 |

Check:
- fully threaded (one of full thread): before ordering. The listing. Outside it: Buy the part by another listing.

## Nuts and washers

### M2 hex nut

- **Defined by:** ISO 4032 M2
- **Quantity:** 12
- **Note:** Paint the black ones if zinc.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [BelMetric](https://belmetric.com/hex-nut-class-8-steel-din-934/) | named shop | NR2CLZ | not re-read |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B01F5NGH8K) | marketplace | B01F5NGH8K | not re-read |  | not confirmed | HH Fasteners black nut assortment |

### M3 hex nut

- **Defined by:** ISO 4032 M3
- **Quantity:** 42

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [BelMetric](https://belmetric.com/hex-nut-class-8-steel-din-934/) | named shop | NR3CLZ | not re-read |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B0C8M4WK8D) | marketplace | B0C8M4WK8D | not re-read |  | not confirmed | DAKUO M3 12.9 black assortment |

Check:
- across flats (ISO 4032: 5.32 to 5.5) (5.32 to 5.5; modelled as NUT_AF[M3]): on arrival. Calipers on three. Outside it: Larger than 5.5: it does not enter its pockets; use nuts from another batch.

### M4 hex nut

- **Defined by:** ISO 4032 M4
- **Quantity:** 4

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [BelMetric](https://belmetric.com/hex-nut-class-8-steel-din-934/) | named shop | NR4CLZ | not re-read |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B01F5NGH8K) | marketplace | B01F5NGH8K | not re-read |  | not confirmed | nut kit |

### M5 hex nut (the foot screws)

- **Defined by:** ISO 4032 / DIN 934 M5
- **Quantity:** 4

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [BelMetric](https://belmetric.com/hex-nut-class-8-steel-din-934/) | named shop | NR5CLZ | not re-read |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B01F5NGH8K) | marketplace | B01F5NGH8K | not re-read |  | not confirmed | nut kit |

### M6 hex nut

- **Defined by:** ISO 4032 M6
- **Quantity:** 2

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [BelMetric](https://belmetric.com/hex-nut-class-8-steel-din-934/) | named shop | NR6CLZ | not re-read |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B01F5NGH8K) | marketplace | B01F5NGH8K | not re-read |  | not confirmed | nut kit |

### M6 thin square nut 10 x 3.2

- **Defined by:** DIN 562 M6
- **Quantity:** 2

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [BelMetric](https://belmetric.com/square-nut-thin-class-4-steel-zinc-din-562) | named shop | NSQ6JAMCLZ | not re-read |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B073S9G1RT) | marketplace | B073S9G1RT | not re-read |  | not confirmed | Bolt Base DIN 562 M6 |

Check:
- across flats (9.64 to 10; modelled as KNOB_NUT_AF): on arrival. Calipers. Outside it: Larger: file two flats; smaller: it turns in its trap, use a DIN 562 nut.
- thickness (2.9 to 3.2; modelled as KNOB_NUT_H): on arrival. Calipers. Outside it: Thicker: it does not enter the knob's slit; use a DIN 562 nut.

Not this: DIN 557 square nut.

### M5 washer 5.3 x 10 x 1.0

- **Defined by:** ISO 7089 M5
- **Quantity:** 12

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [BelMetric](https://belmetric.com/flat-washer-din-125a-hv-140-steel/) | named shop | WF5CLZ | not re-read |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B01FGVH3BG) | marketplace | B01FGVH3BG | not re-read |  | not confirmed | washer assortment |

### M3 washer 3.2 x 7 x 0.5

- **Defined by:** ISO 7089 M3
- **Quantity:** 10

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Amazon](https://www.amazon.com/dp/B00DHV9DL6) | marketplace | B00DHV9DL6 | not re-read |  | not confirmed | Small Parts black DIN 125 M3 |
| [BelMetric](https://belmetric.com/flat-washer-din-125a-hv-140-steel/) | named shop | WF3CLZ | not re-read |  | not confirmed | zinc |

Check:
- thickness (0.8 does not enter the slit) (at most 0.5): before ordering. The listing. Outside it: Buy the part by another listing.

### M3 washer 9 x 0.8 (DIN rail screws)

- **Defined by:** ISO 7093-1 M3
- **Quantity:** 2

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [McMaster-Carr](https://www.mcmaster.com/91116A120) | named shop | 91116A120 | search result |  | not confirmed | 18-8 stainless, 3.2 x 9.0, 0.7-0.9 thick, pack of 100 |
| [Zoro](https://www.zoro.com/zoro-select-fender-washer-for-screw-size-m3-steel-zinc-plated-finish-100-pk-m382100300001/i/G2722501) | named shop | G2722501 | search result | $3.19 per 100 | not confirmed | Zoro Select M38210.030.0001, zinc, 3.2 x 9 x 0.8 min |

Check:
- thickness (0.7 to 0.9): on arrival. Calipers. Outside it: Thinner: add a second; thicker: the screw's tip is 0.1 short per 0.1 over, still inside its nut up to 1.2.

### M2 washer 2.2 x 5 x 0.3

- **Defined by:** ISO 7089 M2
- **Quantity:** 4

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [BelMetric](https://belmetric.com/flat-washer-din-125a-hv-140-steel/) | named shop | WF2CLZ | not re-read |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B01FGVH3BG) | marketplace | B01FGVH3BG | not re-read |  | not confirmed | washer assortment; M2 series not stated |

### M5 serrated washer

- **Defined by:** DIN 6797 J M5
- **Quantity:** 1

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [BelMetric](https://belmetric.com/toothed-internal-star-lock-washer-6797-j-zinc-plated/) | named shop | WSI5CLZ | not re-read |  | not confirmed |  |
| [Amazon](https://www.amazon.com/dp/B00VVR66OK) | marketplace | B00VVR66OK | not re-read |  | not confirmed | Bolt Base DIN 6797J M5 |

## Consumables

### PETG 1.75 mm, charcoal, one maker and colour

- **Defined by:** PETG 1.75 mm filament (Prusa Research Prusament PETG Anthracite Grey)
- **Quantity:** 3 x 1 kg in one order
- **Note:** One order: shades differ between batches.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Prusa Research shop](https://www.prusa3d.com/) | maker shop | Prusament PETG Anthracite Grey | not re-read | $23.99 | not confirmed | deciding agent's read |
| [Amazon](https://www.amazon.com/dp/B0CB8DRBL2) | marketplace | B0CB8DRBL2 | not re-read |  | not confirmed | Polymaker PolyLite PETG Dark Grey |

### PETG 1.75 mm, light grey

- **Defined by:** PETG 1.75 mm filament (Prusa Research Prusament PETG Urban Grey)
- **Quantity:** 1 x 1 kg

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Prusa Research shop](https://www.prusa3d.com/) | maker shop | Prusament PETG Urban Grey | not re-read | $23.99 | not confirmed | deciding agent's read |
| Amazon | marketplace |  | not re-read |  | not confirmed | eSUN light grey PETG |

### Matte black spray enamel

- **Defined by:** matte black enamel spray
- **Quantity:** see note
- **Single source.** A consumable sold everywhere; no listing was named. Replacement: Any matte black enamel; cold blue (Birchwood Casey Perma Blue) works only on bare steel.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| any hardware store | named shop |  | not re-read |  | not confirmed | e.g. Rust-Oleum Stops Rust flat black |

## Tools

### 3.1 mm HSS jobber drill

- **Defined by:** DIN 338 HSS 3.1 mm
- **Quantity:** see note
- **Note:** Turn by hand in PETG.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [Amazon](https://www.amazon.com/dp/B00KC3TTMA) | marketplace | B00KC3TTMA | not re-read |  | not confirmed | 3.1 mm metric jobber |
| [McMaster-Carr](https://www.mcmaster.com/) | named shop |  | not re-read |  | not confirmed | metric jobber drills; number not read |

### 3.0 mm HSS jobber drill

- **Defined by:** DIN 338 HSS 3.0 mm
- **Quantity:** see note
- **Note:** Turn by hand in PETG.

| Seller | Kind | Part number | Last read | Price seen | Stock seen | Notes |
|---|---|---|---|---|---|---|
| [McMaster-Carr](https://www.mcmaster.com/) | named shop |  | not re-read |  | not confirmed | metric jobber drills; number not read |
| Amazon | marketplace |  | not re-read |  | not confirmed | 3.0 mm metric jobber |
