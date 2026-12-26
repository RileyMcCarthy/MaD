# MaD tensile tester: mechanics and control plinth

A parametric [build123d](https://github.com/gumyr/build123d) model of the whole MaD machine.
- **Geometry.** Every part is a real solid (B-rep on OpenCascade, the kernel FreeCAD uses), exported as STEP for CAD and STL for the slicer.
- **Printing.** Everything that isn't bought is 3D printed in PETG, prints without supports on a 220 mm bed, and goes together with T-nuts and nuts in printed traps: no heat-set inserts and no tapping.
- **Wiring.** Every cable is a named run in the model, with its route, its length and what holds it.

**3D viewer:** <https://claude.ai/artifact/JuAAjvaYxZ5cKojSLQPrsd>. It is published from `viewer/` and shows the model as it stands in this folder. You can orbit, run the carriage through its travel, explode the model, click any part for its screws, switch the wiring on, and read the print and buy lists.

This page is in the order a machine is built: [what to buy](#what-to-buy) and its [arrival checks](#arrival-checks), the [printed parts](#printed-parts), the [assembly order](#assembly-order), the [wiring](#wiring), and [setting it up](#setting-it-up). After that come the reasons: the [limit switches](#limit-switches), the [load train](#the-load-train-and-how-it-stays-in-line), the [extrusion](#the-extrusion-as-measured), [tipping](#tipping), the [decisions taken](#decisions-taken-change-any-of-them) and [what the tests prove](#what-the-tests-prove).

![the machine](out/00_hero.png)

## What the machine does

A benchtop single-column tester for soft elastomers and biological samples. The numbered requirements, and how each is checked, are in [docs/requirements.md](docs/requirements.md). In short:

| | |
|---|---|
| Force | 1–10 N on a bar load cell under the top arm |
| Travel | 506 mm between the soft limits; jaw gap 14–520 mm |
| Speed | 0.001–50 mm/s, 1000 samples/s |
| Position | encoder on the belt's idler shaft, 60 counts/mm |
| Size | 350 × 350 mm on the desk, 0.94 m tall, 9.1 kg with its ballast |
| Supply | 24 V from an external 60 W brick; nothing above 24 V inside |

The carriage carries the lower grip and moves down to stretch the sample. The upper grip hangs from the load cell. Nothing on the carriage is wired, so no cable flexes in use.

## How it is built

![overview](out/01_overview.png)

- **Skeleton.** A 40 × 40 slot-8 extrusion with one centred slot per face:
  - an 800 mm column on a 340 mm cross beam, with two 150 mm spokes front and rear and a 140 mm arm on top;
  - four extruded corner brackets (80/20 40-4302), painted black, tie the column's foot to the cross, one on each face. The rear one's upright leg is cut to 26 mm, so the two signal cables leave the back slot over it. A fifth 40-4302 ties the arm to the column's back;
  - two blackened cuts of one 5/8 × 1-1/2 in steel flat on the cross beam are the ballast (2.0 kg). They are not optional;
  - four printed feet, each on a countersunk M5 with a bought rubber pad stuck on underneath.
- **Plinth.** Four printed trays round the cross, one design for all four, with four lids and a drip tray. Each tray takes its place from the aluminium, on three pads round its frame screws, not from its neighbours. A printed closure caps each end of the cross. Every joint you can see is a 1 mm reveal. The two front trays carry a 45° control bevel:
  - **front-left:** power rocker and blue RESET;
  - **front-right:** E-stop.

  The rear trays hold the electronics:
  - **rear-left:** the MaD Edge v0.3 board, a printed block hung over it from the rear wall holding the two host adapters with their own sockets facing −X inside the bay (the CP2102N's USB-C for CTRL above the Prop Plug's Micro-B for PROG), and a small carrier with the drive side's DC-DC module (its second pocket stays empty);
  - **rear-right:** the TB6600, the motor-power relay, two fuses, the inrush resistor, the Wago junction and, on a printed jack block over it, the 24 V jack facing +X inside the bay, behind louvres.
- **Column and drive.** An MGN12 rail runs down the column's front slot. A 6 mm GT2 belt runs from the NEMA17 at the bottom over an idler at the top. The encoder turns with the idler shaft. The motor sits inside a printed **turret** that rises from the plinth deck, and the idler, coupler and encoder inside a **pod**, so no motor, pulley or cable shows. The two covers are a pair: one outline, 109 × 67 mm, with the same front, rear, column-side and outer planes. The idler bracket, the coupler and the encoder set that length, and the turret takes it.
- **Carriage.** The plate, the belt ear, the ramped endstop fin and the lower grip are one print. Every screw on it is driven from the front.
- **Grips.** Both are side-action with 20 mm jaws; one knob closes and opens each.
  - The loose jaw rides two black-oxide hardened 3 mm dowel pins, 26 mm apart, pressed through the back wall into sockets in the fixed jaw. Beside each pin an M3 × 45 tie screw ties the fixed jaw to the back wall, so the clamp force closes through steel, not through a printed U in bending.
  - Each knob bolt turns in a thin square M6 nut (DIN 562) that drops into a square trap in the back wall from the channel. Both grips have the same seat: 6.2 MPa under a 400 N clamp force, against a limit of 10.
  - A threadlocked nut on the knob bolt's tip pulls the jaw open again.
- **Head.** The load cell hangs from a **saddle**, a ring round the arm's front end, closed in front by a wall over the arm's cut end. The saddle's cheeks, the top plate and the cable cover's long wall clad the arm's sides in one plane, and the head cap stands one 1 mm reveal outside them, so no bare aluminium shows from a chair. The DS2 Addon sits on a **carrier** bolted to the arm's top, components up, with the tie points of the cell leads and the force cable on it. The head cap is a cover over the arm, the saddle and the board: nothing is fixed or tied to it, and it lifts off with every plug in. The encoder's cord turns off its rigid gland inside the pod, comes down at the pod's rim and goes round the column's +X rear edge inside the cable cover, which takes it and the force cable into the back slot. Where the cord comes in round the column's edge, the cover's +X wall bulges out round it.
- **Limit switches.** Four Omron SS-01GL2 roller-lever switches, each under a hood on its own bracket in the column's −X slot. Each slides alone on one screw: see [Limit switches](#limit-switches).
- **Cables.** They run in the column's slots under black cover strips, inside the two drive covers and the cable cover, under a small hood at the column's foot, and under the plinth's lids. The motor's leads go through the deck inside the turret in a printed grommet: its kerb stands 3 mm over the deck round them, so they do not show through the 1 mm reveal under the turret's skirt. Every one is tied within 40 mm of each end, with no more than 80 mm of free cable past the tie. Only the 24 V lead and the two USB cables leave, at the rear: each is plugged in inside its bay under the lid, laid along the rear wall, tied on a saddle at its mouth and led out through it. Nothing hangs outside the 350 mm square: see [The harness](#the-harness).

![console](out/04_console.png)

## What to buy

One row per bought part, written by `viewer_export.py --readme` from the records in [sourcing.py](sourcing.py), with the quantity the model uses and, where the seller sells in packs or lengths, how many of them to order. Each part is defined by a standard, a maker's part number or a McMaster-Carr catalogue number with its drawing. **It is bought from one seller: McMaster-Carr or Digi-Key, or, for the coupler and the encoder, RobotShop, and for the rail, Zyltech.** [docs/where_to_buy.md](docs/where_to_buy.md) gives every seller with its part number, link and the date it was read, what to check on arrival, and the look-alikes not to buy.

**The named exceptions**, each with a second seller:
- **The motor**, LDO-42STH40-1684AC: neither sells a NEMA 17 in the drive's torque-per-amp band (McMaster's has a 4.5 mm shaft; Digi-Key's Pololu is outside the band). Filastruder, or West3D.
- **The encoder**, E38S6G5-600B-G24N: the pod and the encoder plate are built round its shaft, gland and cord, which the one Digi-Key carries (DFRobot SEN0230) does not publish. RobotShop, or an Amazon listing.
- **The two project boards**, the MaD Edge v0.3 and the DS2 Addon: a PCB house builds them from this repository's files.
- **The PETG**, charcoal and light grey: neither sells a suitable grey (McMaster's range and Digi-Key's listings had none in stock). Prusa's shop, or an Amazon search.

**Order these first:** the Harwin M20-1060500 housings (back-ordered at Digi-Key), the 80/20 parts (about 4 weeks from the maker), the Mean Well brick (due in at Digi-Key mid-December) and the red 22 AWG spool (four in stock at Digi-Key, 18 weeks after that).

The total, at the prices the sellers' pages showed:

<!-- totals:begin -->
- **The machine, the priced lines:** $1,127.33
- **Workshop, optional, not in it:** $279.55 if every line is bought

That is not the whole cost of a machine. Not in it: shipping and tax, the workshop (the filament, tools and supplies a builder may already own: buy only what you do not already have), and the lines with no price to add (MaD Edge v0.3 board; DS2 Addon board: the project boards are quoted by the PCB house that builds them).
<!-- totals:end -->

**Check sources** before ordering: re-read each seller's page (stock, price, the part number) and update its record's `last_read`. A seller that has gone counts for nothing until another is found and recorded.

<!-- buy:begin -->
| | What | Qty | Defined by | Buy from | Note |
|---|---|---|---|---|---|
| Frame | 40 x 40 slot-8 light profile, one centred slot per face, 80/20 40-4040-LITE | 5; 2 x 1 m bars: cut 800 from one; 340 + 150 + 150 + 140 from the other (four kerfs, under 1000) | 80/20 40-4040-LITE (40 series light, 8 mm slot; 1.78 kg/m) | Digi-Key 4876-40-4040-LITE-1M-ND | The printed parts are drawn for the section measured (docs/extrusion.md); 80/20's light 40 passes its bands. Saw the bars square and deburr the ends. |
|  | T-nut, slot 8, 40 series, M5, drop-in hammer nut, 3 mm boss, serrated | 47; 52 | McMaster-Carr 6000N212 drop-in hammer nut, M5, for 40 mm rail (16 x 7.7 head, 4.5 under the lip, 3.0 boss, 7.5 overall; serrated, zinc-plated steel) | McMaster-Carr 6000N212 | Fit one in the slot before using the rest. |
|  | T-nut, slot 8, M5, short roll-in with spring leaf | 4; 5 | 80/20 13091 (16.0 x 11.8, body 4.8, 9.3 with the leaf) | Digi-Key 4876-13091-ND | Under the four limit-switch brackets: a turned hammer nut there would lie across a switch lead. |
|  | Drop-in T-nut, slot 8, 15 and 40 series, M3, die-cast zinc | 24; 30 | 80/20 13179 (20.0 long, 8.0 neck, 5.7 under the shoulder, 8.7 overall; lies along the slot, its neck in the mouth) | Digi-Key 4876-13179-ND |  |
|  | Inside corner bracket, 40 series, 2 hole | 5 | 80/20 40-4302 (40 x 40 legs, 36 wide, 6.0 thick, 8.3 holes at 20 from the heel) | Digi-Key 4876-40-4302-ND | Four at the column's foot, one under the arm. Degrease all five and spray them matte black with the ballast. Cut one leg of the foot's rear one to 26 mm from the heel (hacksaw, then file the cut square and break its edges) before painting: the force and encoder cables pass over it. |
|  | 1018 cold-finished steel flat 5/8 x 1-1/2 in, 2 ft | 1; 1 bar of 2 ft, cut 330 + 100 | ASTM A108 1018 CF flat 15.875 x 38.1 mm | McMaster-Carr 8910K728 | Drill 5.5 and countersink 10.6 for M5; degrease, matte black paint. |
|  | Bumper pad, 3M Bumpon SJ5744 black, 19.05 x 4.1 mm (on the printed feet) | 4; one sheet of 40 | 3M Bumpon SJ5744 Black (polyurethane, 72 Shore M) | Digi-Key SJ5744-0-ND |  |
|  | T-slot cover strip, black, push-in, for the 40 mm 8 mm slot | 6; 2 x 6 ft, cut into the model's pieces | McMaster-Carr 5537T25 dust cover for 30/40 mm single rail, 8 mm slot, black, 6 ft (its drawing: cap 8.8 wide, 3.8 overall) | McMaster-Carr 5537T25 | Rigid, and stands about 0.5 proud of the face. |
| Motion | MGN12 rail with one MGN12H long block, rail 1000 cut to 600 | 1; 1 rail of 1000 mm with one block | Zyltech HW-MGN12: MGN12 rail and one MGN12H long block built to HIWIN's MGN12 catalogue dimensions (rail 12 x 8, M3 on a 25 pitch, counterbore 6 x 4.5; block 27 wide, 13 high, 4 x M3 on 20 x 20, 45 long as Zyltech states it, within the record's 44.0 to 52.0); Zyltech's page states the pitch, the block's 27 x 45, its 20 x 20 holes and its height to +/- 0.04, and gives no drawing: the arrival checks hold the rest | Zyltech HW-MGN12 | Set the rail's top end 725 mm above the column's foot, whichever length it is. |
|  | NEMA 17 stepper LDO-42STH40-1684AC (1.8 deg, 40 mm, 1.68 A, 0.45 N.m, 5 mm shaft) | 1 | LDO Motors LDO-42STH40-1684AC (drawing Rev A, 8/10/20) | Filastruder / West3D (named exception) | Fit socket down; leads leave one side at the rear. |
|  | GT2 (2GT) open belt, 2 mm pitch, 6 mm wide, fibreglass cord, 2,000 mm | 1; 1 x 2,000 mm length | McMaster-Carr 3682N1 cut-to-length GT belt, trade number LL2MR06 (2MGT, 6 mm, neoprene, fibreglass cord, nylon-faced teeth) | McMaster-Carr 3682N1 |  |
|  | GT2 (2GT) pulley, 20 teeth, 5 mm bore, 6 mm belt, two flanges, hub with set screws | 2 | GT2 20T 5 mm bore 6 mm belt, two flanges | Digi-Key 1188-GT2-5T20-6MM-ND |  |
|  | 625ZZ bearing (5 x 16 x 5, two metal shields) | 2 | ISO 15 625-2Z | Digi-Key 1188-BEARING-625ZZ-ND |  |
|  | 5 mm ground shaft, slip fit in a 625 bearing, 50 mm, cut to 43 mm | 1 | 5 mm round shaft g6..h8 | McMaster-Carr 1327K509 | Oil it: plain carbon steel. |
|  | Flexible clamping shaft coupler 5 x 6 mm, aluminium, 16-26 mm diameter, 20-28 mm long | 1 | ServoCity (goBILDA) 4002-0005-0006 flexible clamping shaft coupler, 5 mm to 6 mm bores, clamp screws and a set screw; its diameter and length are not published and are held by the arrival checks | RobotShop RB-Sct-1161 | Centre it between the shaft ends. |
|  | 38 mm incremental encoder, 6 mm shaft, 600 P/R, A and B, NPN open collector, 5-24 V | 1 | trade model E38S6G5-600B-G24N; catalogue part RobotShop RB-Smh-06 (ShangHai Mujie) | RobotShop RB-Smh-06 / Amazon (named exception) |  |
|  | Omron SS-01GL2 roller-lever microswitch, SPDT, solder terminals | 4 | Omron (Aratas) SS-01GL2 | Digi-Key 39-SS-01GL2-ND |  |
| Force | Bar load cell HT Sensor TAL220, 10 kg, 80 x 12.7 x 12.7 | 1 | HT Sensor TAL220 10 kg (sold as SparkFun SEN-13329) | Digi-Key 1568-13329-ND |  |
| Electronics | MaD Edge v0.3 board | 1 | project board: KiCad files on origin/main (models/mad_edge_v03) | a PCB house / another PCB house (named exception) |  |
|  | DS2 Addon board | 1 | project board: Hardware/DS2Addon | a PCB house / another PCB house (named exception) |  |
|  | Parallax P2 Edge module P2-EC (plain; NOT the P2-EC32MB) | 1 | Parallax P2-EC | Digi-Key 149-P2-EC-ND | One maker: if Parallax stops, the P2 has no second maker and the firmware cannot move. |
|  | TB6600 stepper driver module, DFRobot DRI0043 | 1 | DFRobot DRI0043 (TB67S109AFTG; 96 x 71 x 37 over terminals) | Digi-Key DRI0043-ND | Never set above the 1.0 A row. |
| Power | Mean Well GST60A24-P1J, 24 V 60 W brick, LPS, 5.5 x 2.1 barrel plug | 1 | Mean Well GST60A24-P1J | Digi-Key 1866-2152-ND |  |
|  | Panel DC jack Same Sky PJ-005A, 2.0 mm pin, 5/16-32 bushing, with nut and washer | 1 | Same Sky PJ-005A (rev 1.09 drawing) | Digi-Key CP-5-ND | Hold the lugs while tightening the nut. |
|  | Emergency stop, 22 mm, 40 mm red mushroom, turn to release, 1 NO + 1 NC (McMaster-Carr 8382K265) | 1 | Sprecher + Schuh D7M-MT44MX11, sold as McMaster-Carr 8382K265 (22 mm metal emergency stop, turn to release, 1-9/16 in (39.7 mm) red mushroom, 1 NO + 1 NC contact blocks side by side, terminals 1-2 and 3-4). McMaster-Carr's drawing: fits the 7/8 in (22 mm) cut-out (the bevel's 22.5 cut, 3.2 key notch 24.1 across), panel up to 1/4 in (6.35), body 30.2 x 42.9 behind the panel, 46.05 deep behind the face it bears on (43.05 behind the 3 mm wall), head 44.5 proud. UL Recognized Component, UL file E14840; CSA certified, file 206918; UL 508, EN 418, EN / IEC 60947-5-5; positive-force contacts, the NC positive opening; 6 A at 120 V AC, 2.5 A at 24 V DC (McMaster-Carr's page) | McMaster-Carr 8382K265 |  |
|  | Schneider ZBY9101 yellow 60 mm legend | 1 | Schneider Electric ZBY9101 | Digi-Key 4008-ZBY9101-ND |  |
|  | Push button, 22 mm, blue, flush, momentary, 1 NO (RESET; McMaster-Carr 8382K21) | 1 | McMaster-Carr 8382K21, actuator colour blue (22 mm metal push button, flush, momentary, 1 NO, terminals 3-4). McMaster-Carr's drawing: fits the 7/8 in (22 mm) cut-out, panel up to 1/4 in (6.35), bezel 1.17 in (29.7), head 9.9 proud, body 30.2 x 42.9 behind the panel, 46.05 deep behind the panel face (43.05 behind the 3 mm wall). UL Recognized Component, CSA certified; UL 508, EN 60947-1, EN 60947-5-1, EN 60947-5-5; 6 A at 120 V AC, 2.5 A at 24 V DC (McMaster-Carr's page; it names no maker) | McMaster-Carr 8382K21 |  |
|  | E-Switch RA1113112R rocker switch (power) | 1 | E-Switch RA1113112R | Digi-Key EG5619-ND | 4.8 mm tabs. |
|  | Finder 38.52.7.024.0050 relay (K1) | 1 | Finder 38.52.7.024.0050 | Digi-Key 2066-38.52.7.024.0050-ND |  |
|  | TS35 x 7.5 slotted DIN rail, 45 mm | 1; cut 45 mm from a 250 mm length | IEC / EN 60715 TH 35-7.5, slotted, 1 mm steel | Digi-Key 277-1207639-ND |  |
|  | Fuse terminal 5 x 20 for DIN rail, Phoenix UT 4-HESI (5X20), not LED | 2 | Phoenix Contact 3046032 | Digi-Key 277-2034-ND |  |
|  | Fuse 5 x 20 mm T3.15A 250 V (F1) | 1 | IEC 60127-2/3 time-lag T3.15A | Digi-Key F1754-ND |  |
|  | Fuse 5 x 20 mm T2A 250 V (F2) | 1 | IEC 60127-2/3 time-lag T2A | Digi-Key F1746-ND |  |
|  | Resistor 2.2 ohm 3 W wirewound, non-flammable (inrush) | 1 | Vishay AC03000002208JAC00 | Digi-Key 749-AC03000002208JAC00CT-ND |  |
|  | Resistor 2.2 kohm 0.6 W metal film | 1 | Vishay MRS25000C2201FCT00 | Digi-Key BC4060CT-ND |  |
|  | DC-DC 24 to 5 V isolated regulated, 3 W SIP8 | 1 | Mean Well SPBW03F-05 | Digi-Key 1866-4802-ND | The one module on the drive side: 5 V into J21.1 for the line driver and into J25.1 for the encoder. |
|  | WAGO 221-413 lever connector | 8 | WAGO 221-413 | Digi-Key 2946-221-413-ND |  |
| Host link | Adafruit 5335 CP2102N Friend, USB-C (CTRL) | 1 | Adafruit product 5335 | Digi-Key 1528-5335-ND |  |
|  | Parallax Prop Plug 32201 Rev E (Micro-B) (PROG) | 1 | Parallax 32201 | Digi-Key 32201-ND |  |
|  | Male/male jumper ribbon, 2.54 mm, 28 AWG, 300 mm (W12d: 4 ways) | 1 | Adafruit 1955 | Digi-Key 1528-1965-ND | Any 2.54 mm M/M jumper ribbon 200 mm or longer will do. |
| Wiring | Shielded cable 6 x 28 AWG foil + drain, 3.25 mm (the force cable) | 1.5 m (1.1 m cut); 5 ft, by the foot | Alpha Wire 78106 (EcoCable Mini) | Digi-Key 216-78106SL199-DS-ND |  |
|  | Hook-up wire 24 AWG 7/32 stranded, thin insulation, at most 1.30 mm over the insulation, four colours | 27 m (21.4 m cut); 4 x 25 ft lengths, one each of black, green, red and white | Alpha Wire 6712 (EcoWire: 24 AWG 7/32 tinned copper, mPPE insulation, 0.043 +/- 0.002 in over it, 600 V) | McMaster-Carr 6450T23 | Each run's cores take the colours the harness table gives them, spread so that no colour's 7.6 m runs out. In the 5- and 6-core runs (W10, W11h) two cores share a colour and are told apart by their housing positions. |
|  | Hook-up wire UL1007 22 AWG stranded, red and black | 3.5 m (2.8 m cut); 1 pair of 25 ft spools, one red and one black | Adafruit 3068 (red) and 2976 (black) 22 AWG stranded hook-up wire, 25 ft spools: UL AWM 1007, 300 V, 80 C, 1.6 OD (Adafruit's page) | Digi-Key 1528-3068-ND + 1528-1753-ND |  |
|  | Hook-up wire UL1007 18 AWG stranded, red, black and green/yellow | 3.5 m (2.5 m cut); 3 x 25 ft spools, one red, one black and one green/yellow | UL style 1007 18 AWG | McMaster-Carr 8054T15 | The frame bond (W13) is green/yellow, the protective bonding conductor's colour (IEC 60204-1, NFPA 79). |
|  | Molex Micro-Fit 3.0 receptacle housing, 2 x 2, 43025-0400 | 4 | Molex 43025-0400 | Digi-Key WM1784-ND | Edge J5 to J8. |
|  | Molex Micro-Fit 3.0 receptacle housing, 2 x 3, 43025-0600 | 2 | Molex 43025-0600 | Digi-Key WM1785-ND | Edge J4 and J9. |
|  | Molex Micro-Fit 3.0 receptacle housing, 2 x 5, 43025-1000 | 2 | Molex 43025-1000 | Digi-Key WM1787-ND |  |
|  | Molex Micro-Fit 3.0 receptacle housing, 1 x 3, 43645-0300 | 5 | Molex 43645-0300 | Digi-Key WM1846-ND |  |
|  | Molex Micro-Fit 3.0 female crimp terminal, 20-24 AWG | 29; 40 | Molex 43030-0007 | Digi-Key WM1837-ND | On every hook-up core (24 AWG) in a Micro-Fit housing. |
|  | Molex Micro-Fit 3.0 female crimp terminal, 26-30 AWG | 9; 15 | Molex 43030-0010 | Digi-Key WM1838-ND | On a cable's own cores: the force cable's 28 AWG at J9, the encoder cord's at J20 (its arrival check reads their gauge). |
|  | Molex SL housing 50-57-9402 (Edge J2) | 1 | Molex 50-57-9402 | Digi-Key WM2900-ND |  |
|  | Molex SL crimp contact 16-02-0103 (Edge J2) | 2; 5 | Molex 16-02-0103 | Digi-Key WM2512-ND |  |
|  | 2.54 mm crimp housing 1 x 3 | 1 | Harwin M20-1060300 | Digi-Key 952-2228-ND | Do not mix a kit's contacts with Harwin housings. |
|  | 2.54 mm crimp housing 1 x 4 | 2 | Harwin M20-1060400 | Digi-Key 952-2229-ND | Do not mix a kit's contacts with Harwin housings. |
|  | 2.54 mm crimp housing 1 x 5 | 1 | Harwin M20-1060500 | Digi-Key 952-2230-ND | Do not mix a kit's contacts with Harwin housings. Order it first: back-ordered. |
|  | 2.54 mm crimp contact, female | 15; 25 | Harwin M20-1160042 | Digi-Key 952-M20-1160042CT-ND | Sleeve 28 AWG cores. |
|  | Quick-connect receptacle 0.187 x 0.032 in, fully insulated, 22-18 AWG, red | 2 | TE 2-520193-2 | Digi-Key A27806CT-ND |  |
|  | Butt splice 22-16 AWG, red | 2 | TE 320559 | Digi-Key A1069-ND |  |
|  | Ferrule DIN 46228-4, 0.25 mm2 (24 AWG), yellow | 19 | DIN 46228-4 insulated, 0.25 mm2 | Digi-Key 277-2183-ND | Pull-test every 0.25. |
|  | Ferrule DIN 46228-4, 0.34 mm2 (22 AWG) | 7 | DIN 46228-4 insulated, 0.34 mm2 | Digi-Key 277-2160-ND |  |
|  | Ferrule DIN 46228-4, 0.75 mm2 (18 AWG) | 7 | DIN 46228-4 insulated, 0.75 mm2 | Digi-Key 277-2186-ND |  |
|  | Heat-shrink 2:1 polyolefin, black, 3/64 to 1/4 in, five sizes | 1 | Qualtek Q2-F 2:1 flexible polyolefin, black, five single-size refill packs of 6 in pieces: 3/64 x 40, 1/16 x 36, 3/32 x 32, 3/16 x 24 and 1/4 x 20 (Q2-F-RK1-...-01-6IN): from the sleeve over a 28 AWG core to the one over a butt splice | Digi-Key Q2F2-KIT-ND + Q2F3-KIT-ND + Q2F4-KIT-ND + Q2F6-KIT-ND + Q2F7-KIT-ND |  |
|  | Heat-shrink 2:1 polyolefin, white, 3/16 in (labels) | 1 x 4 ft | SAE AMS-DTL-23053/5 class 1 polyolefin 2:1, 3/16 in, white | McMaster-Carr 7856K142 |  |
|  | Ring terminal #10 / M5, 22-18 AWG, red | 1 | Panduit PV18-10R | Digi-Key 298-10080-ND |  |
|  | Cable tie nylon, 4 in (102 mm) x 0.10 in (2.5 mm), 18 lbf, black | 90 (58 tie points); 1 x pack of 100 | MS3367-4 (SAE AS33671) nylon cable tie, 4 in x 0.10 in x 0.04 in, 18 lbf | McMaster-Carr 7130K52 |  |
|  | Cable tie nylon 6.6, 290 x 3.6 mm | 2 | Panduit PLT3I-C0 | Digi-Key 298-1052-ND | Two strap the TB6600 down through its four arches. |
<!-- buy:end -->

### Workshop and things you may own

The filament, tools and supplies the build needs that a builder may already have: the two colours of PETG, the crimpers for the harness's contacts, terminals and ferrules, the two drills, the threadlocker and the black paint, the mains cord and the two USB data cables. This list is optional: buy only what you do not already have. It is not in the machine's total above and in no shop's order list.

<!-- workshop:begin -->
| What | Qty | Defined by | Buy from | Line | Note |
|---|---|---|---|---|---|
| PETG 1.75 mm, charcoal, one maker and colour | 3 x 1 kg in one order | PETG 1.75 mm filament | Prusa Research shop / Amazon search (named exception) | $71.97 | One order: shades differ between batches. |
| PETG 1.75 mm, light grey | 1 x 1 kg | PETG 1.75 mm filament | Prusa Research shop / Amazon search (named exception) | $23.99 |  |
| Medium threadlocker, Loctite 243, 10 ml | 1 | Henkel Loctite 243, item 1329837 | McMaster-Carr 91458A115 | $18.42 | Steel on steel only: it cracks PETG. |
| Matte black spray enamel | 1 | matte black alkyd enamel, aerosol | McMaster-Carr 7719T11 | $9.50 | Cold blue (Birchwood Casey Perma Blue) in its place works only on bare steel. |
| 3.1 mm HSS jobber drill | 1 | DIN 338 HSS 3.1 mm | McMaster-Carr 2958A62 | $2.87 | Turn by hand in PETG. |
| 3.0 mm HSS jobber drill | 1 | DIN 338 HSS 3.0 mm | McMaster-Carr 2951A129 | $1.76 | Turn by hand in PETG. |
| Hand crimper for open-barrel contacts, 20-32 AWG (Engineer PA-09) | 1 | Engineer PA-09, sold as Adafruit 350 | Digi-Key 1528-350-ND | $62.44 | The Micro-Fit, SL and 2.54 mm contacts: the wire barrel first, then the insulation barrel. |
| Crimper for insulated terminals and butt splices, 22-10 AWG, with wire cutter | 1 | McMaster-Carr 7289K1 terminal and splice crimper, 22-10 AWG insulated and noninsulated, 9-1/2 in | McMaster-Carr 7289K1 | $30.73 | The quick-connects, the butt splices and the frame bond's ring terminal. |
| Crimper for wire ferrules, 24-14 AWG | 1 | McMaster-Carr 5378N11 wire ferrule crimper, 24-14 AWG insulated and noninsulated ferrules on stranded wire, trapezoid crimp, fixed slots, no ratchet, 5-3/4 in | McMaster-Carr 5378N11 | $43.24 | The smallest ferrule is 0.25 mm2 (24 AWG), the bottom of its range: pull-test each. |
| IEC C13 to NEMA 5-15P mains cord, 18 AWG, UL | 1 | IEC 60320 C13 / NEMA 5-15P cord set, 18 AWG | Digi-Key Q102-ND | $7.14 | The brick has a C14 inlet and comes without a cord. |
| USB A to USB-C data cable (CTRL) | 1 | USB 2.0 A to C data cable | Digi-Key 1528-4474-ND | $4.95 |  |
| USB A to Micro-B data cable, not charge-only (PROG) | 1 | USB 2.0 A to Micro-B data cable | McMaster-Carr 4974T171 | $2.54 |  |

Workshop subtotal, every line: $279.55.
<!-- workshop:end -->

### Fasteners

Every screw, nut and washer in the model, counted by `viewer_export.py` from each part's fasteners: 14 kinds of screw. The M6 knob bolts are hex-head bolts pressed into their knobs and take no key.

<!-- fasteners:begin -->
| Part | Defined by | Qty | Where | Buy from |
|---|---|---|---|---|
| M2 x 16 socket head, 12.9 black | ISO 4762 M2 x 16 | 8; 1 x pack of 100 | 8 limit-switch brackets | McMaster-Carr 91290A047 |
| M3 x 6 socket head, 12.9 black | ISO 4762 M3 x 6 | 4; 1 x pack of 100 | 4 trays | McMaster-Carr 91290A111 |
| M3 x 8 socket head, 12.9 black | ISO 4762 M3 x 8 | 16; 1 x pack of 100 | 8 trays, 4 carriage plate + lower grip, 2 DS2 Addon carrier, 2 host-port socket plate | McMaster-Carr 91290A400 |
| M3 x 10 socket head, 12.9 black | ISO 4762 M3 x 10 | 19; 1 x pack of 100 | 6 lids, 4 motor plate, 4 trays, 3 encoder clamp ring, 1 motor turret, 1 encoder pod | McMaster-Carr 91290A115 |
| M3 x 12 socket head, 12.9 black | ISO 4762 M3 x 12 | 29; 1 x pack of 100 | 24 MGN12 rail, 4 encoder plate, 1 cell lead clamp | McMaster-Carr 91290A500 |
| M3 x 16 socket head, 12.9 black | ISO 4762 M3 x 16 | 4; 1 x pack of 100 | 4 carriage plate + lower grip | McMaster-Carr 91290A120 |
| M3 x 25 socket head, 12.9 black | ISO 4762 M3 x 25 | 1; 1 x pack of 100 | 1 motor plate | McMaster-Carr 91290A125 |
| M3 x 45 socket head, 12.9 black | ISO 4762 M3 x 45 | 4; 1 x pack of 25 | 2 upper grip, 2 carriage plate + lower grip | McMaster-Carr 91290A079 |
| Dowel pin 3 m6 x 32, hardened, black | DIN 6325 / ISO 8734 3 m6 x 32, black oxide | 4; 1 x pack of 25 | McMaster lists no black-oxide 3 x 32 (2026-11-29): buy the bright ones and blacken them. | McMaster-Carr 91595A138 |
| M4 x 16 socket head, 12.9 black | ISO 4762 M4 x 16 | 6; 1 x pack of 100 | 4 motor plate, 2 upper grip | McMaster-Carr 91290A154 |
| M5 x 16 flanged button head, black | ISO 7380-2 M5 x 16 | 10; 1 x pack of 25 | 8 corner brackets, 2 arm bracket | McMaster-Carr 92137A420 |
| M5 x 16 socket head, 12.9 black | ISO 4762 M5 x 16 | 29; 1 x pack of 100 | 13 trays, 4 motor bracket, 4 limit-switch brackets, 2 idler bracket, 2 load-cell saddle, 2 head cap, 2 DS2 Addon carrier | McMaster-Carr 91290A232 |
| M5 x 16 countersunk, 10.9 black | ISO 10642 M5 x 16 | 10; 1 x pack of 100 | 5 top plate, 3 cable cover, 2 load-cell saddle | McMaster-Carr 91294A212 |
| M5 x 25 countersunk, 10.9 black | ISO 10642 M5 x 25 | 8; 1 x pack of 100 | 4 ballast, 4 feet | McMaster-Carr 91294A216 |
| M6 x 30 hex head, fully threaded, 8.8 | ISO 4017 M6 x 30 | 2; 1 x pack of 50 | 1 upper grip, 1 carriage plate + lower grip | McMaster-Carr 91280A338 |
| M2 hex nut, black | ISO 4032 / DIN 934 M2 | 8; 1 x pack of 50 | 8 limit-switch brackets | McMaster-Carr 90593A024 |
| M3 hex nut | ISO 4032 M3 | 42; 1 x pack of 100 | 16 trays, 6 lids, 6 carriage plate + lower grip, 4 encoder plate, 2 DS2 Addon carrier, 2 upper grip, 2 host-port socket plate, 1 motor plate, 1 motor turret, 1 encoder pod, 1 cell lead clamp | McMaster-Carr 90591A250 |
| M4 hex nut | ISO 4032 M4 | 4; 1 x pack of 100 | 4 motor plate | McMaster-Carr 90591A255 |
| M5 hex nut (the foot screws) | ISO 4032 / DIN 934 M5 | 4; 1 x pack of 100 | 4 feet | McMaster-Carr 90591A260 |
| M6 hex nut | ISO 4032 / DIN 934 M6 | 2; 1 x pack of 100 | 1 upper grip, 1 carriage plate + lower grip | McMaster-Carr 90591A151 |
| M6 thin square nut 10 x 3.2 | DIN 562 M6 | 2; 1 x pack of 100 | 1 upper grip, 1 carriage plate + lower grip | McMaster-Carr 97259A104 |
| M5 washer 5.3 x 10 x 1.0 | ISO 7089 M5 | 12; 1 x pack of 100 | 12 trays | McMaster-Carr 91166A240 |
| M3 washer 3.2 x 7 x 0.5 | ISO 7089 M3 | 10; 1 x pack of 100 |  | McMaster-Carr 91166A210 |
| M3 washer 9 x 0.8 (DIN rail screws) | ISO 7093-1 M3 | 2; 1 x pack of 100 |  | McMaster-Carr 91116A120 |
| M5 serrated washer | DIN 6797 J M5 | 1; 1 x pack of 100 | 1 frame bond | McMaster-Carr 93925A420 |

Black oxide: every socket head screw (they are drawn so; the tie screws, the belt clamp's and the guide block's show), the four tie-screw nuts and their eight washers, the four M3 nuts in the idler bracket's arms (they show through the slot along the encoder pod's floor), and the eight M2 nuts of the switch brackets (they show from behind). The two square knob nuts are sold zinc-plated: blacken them (cold blue or matte black paint). Zinc for the rest.
<!-- fasteners:end -->

**Tools.** Every tool a step of the [assembly order](#assembly-order) names or a screw's head calls for, with the steps that use it. The 4 mm key with a long arm (30 mm) is for the idler bracket; the long 2.5 mm driver is for the guide block's four screws, 80 mm down the lower grip's channel, and for the belt's tension screw (a long-arm key works, in half turns).

<!-- tools:begin -->
| Tool | Steps | Where to get it |
|---|---|---|
| 1.5 mm hex key | 5.11, 6.2, 11.3 |  |
| 2.5 mm hex key | 4.3, 4.4, 4.5, 4.6, 4.7, 4.10, 5.15, 5.17, 5.20, 6.1, 6.9, 6.11, 7.7, 8.5, 8.15, 9.2, 12.10, 12.16, 12.19, 12.20, 13.5, 13.10, 13.19, 19.9, 19.12, 19.13, 19.16, 19.19, 19.24 |  |
| 3 mm hex key | 2.1, 2.5, 2.6, 2.7, 2.8, 2.10, 2.13, 2.14, 2.15, 3.2, 3.14, 6.8, 6.14, 8.3, 8.8, 10.11 |  |
| 4 mm hex key | 3.5, 3.10, 3.12, 5.2, 5.8, 9.8, 9.9, 9.13, 11.1, 11.8, 11.9, 11.10, 11.11, 18.24, 19.10 |  |
| 4 mm hex key, long arm (30 mm) | 5.8 |  |
| 2.5 mm hex driver, straight, with a blade of 80 mm or more | 4.10, 6.9, 6.13 |  |
| Steel ruler, 300 mm | 1.2, 2.1, 2.12, 3.5, 3.6, 3.7, 3.8, 3.13, 4.2, 5.1, 5.7, 9.3, 9.4, 9.5, 9.6 |  |
| Engineer's square | 2.9 |  |
| Calipers | 1.10, 1.12, 19.1 |  |
| Dial indicator on a stand | 4.8, 20.3, 20.5 |  |
| Hacksaw | 1.6, 1.10, 1.12 |  |
| Flat file | 1.11, 1.12, 1.13, 1.19, 1.20, 1.21, 1.22 |  |
| Sharpening stone | 1.4 |  |
| Rotary tool with an abrasive cut-off disc | 1.3 |  |
| Drill with a 5.5 mm bit | 1.7, 1.8 |  |
| 90° countersink | 1.9 |  |
| 3.1 mm drill bit, turned by hand | 1.18 | [Workshop](#workshop-and-things-you-may-own): 3.1 mm HSS jobber drill |
| Side cutters | 8.1, 16.15 |  |
| Small adjustable spanner | 7.3, 8.11, 13.14 |  |
| Craft knife | 19.2, 19.3 |  |
| Masking tape | 1.1, 2.12, 3.5, 4.2, 5.1, 5.7 |  |
| Wire strippers | 3.11, 10.2, 10.3, 11.4, 12.2, 12.6, 13.12, 13.16, 13.17, 14.1, 14.2, 14.3, 14.4, 14.6, 14.7, 14.8, 14.9, 15.4, 15.5, 16.15, 17.21 |  |
| Small screwdriver, for screw terminals | 16.4, 17.1, 17.3, 17.4, 17.5, 17.6, 17.8, 17.10, 17.12, 17.21, 18.4 |  |
| Soldering iron and solder | 11.5, 12.3, 12.4, 12.6, 13.16, 13.18, 14.4, 15.10 |  |
| Heat gun, for heat-shrink | 10.4, 11.4, 11.5, 12.2, 12.3, 12.4, 12.6, 13.16, 13.18, 14.1, 14.2, 14.3, 14.5, 14.6, 14.7, 14.8, 14.9, 15.10, 17.2 |  |
| Crimper for open-barrel contacts | 10.2, 10.5, 14.9, 15.4, 15.6, 15.8, 15.11, 15.13, 16.7, 16.8, 16.9, 16.10, 16.13, 16.15 | [Workshop](#workshop-and-things-you-may-own): Hand crimper for open-barrel contacts |
| Crimper for insulated terminals and butt splices | 3.11, 13.17, 17.2 | [Workshop](#workshop-and-things-you-may-own): Crimper for insulated terminals and butt splices |
| Crimper for wire ferrules | 13.12, 13.16, 13.17, 14.1, 14.2, 14.3, 14.7, 14.8, 17.21 | [Workshop](#workshop-and-things-you-may-own): Crimper for wire ferrules |
| Multimeter | 12.1, 18.3 |  |
| Phone with a tuner app | 6.13 |  |
| Thermometer, contact or infrared | 20.1 |  |
| Spring scale or force gauge that reads 5 N | 20.3 |  |
| Rail jig | 4.4, 4.5, 4.6 | [Printed](#printed-parts): Rail jig |
| Alignment gauge | 1.19, 9.10, 9.11, 9.12, 9.14 | [Printed](#printed-parts): Alignment gauge |
<!-- tools:end -->

## Arrival checks

Each bought part's checks on arrival, from its record in [sourcing.py](sourcing.py): the band the printed parts already take, how to check it, and what to do with a part outside it. None of them holds up a print.

<!-- checks:begin -->
- **40 x 40 slot-8 light profile, one centred slot per face, 80/20 40-4040-LITE**: slot mouth between the hook tips (8 to 8.3; modelled as SLOT_OPEN). Calipers on the cut end, all four faces. Outside it: Narrower: the M3 rail nuts (8.0 neck) do not drop in, file their necks; wider than 8.3: the printed keys (7.6) sit loose, shim them with tape.
- **40 x 40 slot-8 light profile, one centred slot per face, 80/20 40-4040-LITE**: face to the underside of the hooks (80/20 draws 4.06; the measured section is 4.6) (3.9 to 4.8; modelled as SLOT_LIP). Depth gauge on the cut end. Outside it: Deeper than 4.8: the shortest screws into a slot lose thread; use the next stock length on each screw that runs into this profile; shallower than 3.9: the printed keys reach the T-nuts, pare each key's tip by the difference.
- **40 x 40 slot-8 light profile, one centred slot per face, 80/20 40-4040-LITE**: cavity behind the hooks, and a test T-nut of each kind turns in it (at least 19.5; modelled as SLOT_CAVITY_W). Calipers on the cut end; turn one of each T-nut. Outside it: Narrower: use roll-in nuts in place of the hammer nuts that will not turn.
- **40 x 40 slot-8 light profile, one centred slot per face, 80/20 40-4040-LITE**: an M5 goes this far into the slot (no screw's tip goes deeper) (at least 10.5; modelled as SLOT_DEPTH). Run a screw in with a T-nut and measure. Outside it: Shallower: put an M5 washer under each head that bottoms.
- **40 x 40 slot-8 light profile, one centred slot per face, 80/20 40-4040-LITE**: corner chamber outer wall (1.5 to 1.8; modelled as EXT_WALL). Calipers on the cut end. Outside it: Thicker: the closures' crush ribs do not enter, pare them; thinner: the closures sit loose, a drop of glue on each peg.
- **40 x 40 slot-8 light profile, one centred slot per face, 80/20 40-4040-LITE**: corner chamber across (at least 6.2; modelled as CORNER_CAVITY). Calipers on the cut end. Outside it: Smaller: pare the closures' pegs on their two inward faces until they enter.
- **40 x 40 slot-8 light profile, one centred slot per face, 80/20 40-4040-LITE**: mass per metre (the tipping force is modelled at the light end: a heavier bar tips later) (at least 1.35; modelled as EXT_KG_PER_M). Weigh a measured piece. Outside it: Lighter: the tipping margin is smaller than the README's; weigh the built machine and rework the Tipping section's figure.
- **T-nut, slot 8, 40 series, M5, drop-in hammer nut, 3 mm boss, serrated**: across the slot, turned (at most 16; modelled as TNUT[1]). Fit one in the slot: the head must turn without touching the webs. Outside it: File the head's two long corners until it turns.
- **T-nut, slot 8, 40 series, M5, drop-in hammer nut, 3 mm boss, serrated**: one turns under the hooks of a scrap of the profile and pulls up tight on an M5 x 16 (turns and pulls up). Fit one before using the rest. Outside it: It will not turn: file the head's two long corners; it rides up on a hook: return the pack.
- **T-nut, slot 8, 40 series, M5, drop-in hammer nut, 3 mm boss, serrated**: under one tray, before the rest: dropped in, turned under the hooks and left at its mark, it is still there when the tray goes on and its screw catches (stays at its mark). Fit-test one at a front tray's beam screw. Outside it: It slides off its mark: hold each at its mark with a strip of masking tape across the slot mouth until its screw catches.
- **T-nut, slot 8, M5, short roll-in with spring leaf**: length along the slot (at most 16; modelled as ROLL_IN_TNUT[0]). Calipers. Outside it: Return it.
- **T-nut, slot 8, M5, short roll-in with spring leaf**: width across the slot (at most 12; modelled as ROLL_IN_TNUT[1]). Calipers. Outside it: Return it.
- **T-nut, slot 8, M5, short roll-in with spring leaf**: thickness under the lip (at most 4.8; modelled as ROLL_IN_TNUT[2]). Calipers. Outside it: Return it.
- **Drop-in T-nut, slot 8, 15 and 40 series, M3, die-cast zinc**: the neck drops into each face's mouth (it is 8.0 against mouths of 8.0 to 8.3) (at most 8; modelled as TNUT_M3_NECK[0]). Drop one into each face of the column. Outside it: File the neck's sides until it drops in.
- **Inside corner bracket, 40 series, 2 hole**: leg thickness (a 4-5 mm cast bracket needs a washer and another screw length) (6; modelled as BRACKET_T). Calipers. Outside it: A thinner leg: an M5 washer under each head, and check the screw still takes 5 mm of thread in its T-nut.
- **Bumper pad, 3M Bumpon SJ5744 black, 19.05 x 4.1 mm (on the printed feet)**: pad height (3.6 to 4.6; modelled as FOOT_PAD[1]). Calipers. Outside it: A lower pad leaves the trays nearer the bench, a higher one further: either works on a flat bench; use four of one height.
- **T-slot cover strip, black, push-in, for the 40 mm 8 mm slot**: how deep the strip reaches into the slot mouth: 5537T25's drawing scales to about 3.3 (at most 2.9; modelled as SLOT_COVER_IN_MAX). Calipers on a fitted piece. Outside it: Deeper: trim both legs of every piece back to 2.9 with a knife along a straightedge.
- **T-slot cover strip, black, push-in, for the 40 mm 8 mm slot**: how deep the back piece and the lower -X piece reach into the slot mouth (cables turn out of the mouth just under each: the encoder's cord, 7 mm at the most, under the back piece; the switch leads under the -X piece): 5537T25's drawing scales to about 3.3 (at most 1.8; modelled as SLOT_COVER_IN_CABLE). Calipers on a fitted piece. Outside it: Deeper: trim both legs of those two pieces back to 1.8 along their whole length with a knife along a straightedge, then press each in and see that it still holds.
- **MGN12 rail with one MGN12H long block, rail 1000 cut to 600**: hole pitch (Zyltech states 25) (25). Tape along ten holes. Outside it: Another pitch does not meet the rail jig's holes: return it.
- **MGN12 rail with one MGN12H long block, rail 1000 cut to 600**: rail width (no seller states it; the rail jig's channel is 12.05) (11.95 to 12.05; modelled as RAIL_W). Calipers at three places along the rail. Outside it: Narrower it rattles in the jig, wider it binds: return it.
- **MGN12 rail with one MGN12H long block, rail 1000 cut to 600**: rail height (no seller states it; the rail jig's channel is 8.5 deep) (at most 8.5; modelled as RAIL_H). Calipers from the rail's back to its top. Outside it: Taller: the jig does not seat over it: return it.
- **MGN12 rail with one MGN12H long block, rail 1000 cut to 600**: block height, the rail's back to the block's top face (Zyltech states 13 +/- 0.04) (12.96 to 13.04; modelled as CAR_H). Calipers, the block on the rail. Outside it: Outside: the block is not to its seller's figure: return it.
- **MGN12 rail with one MGN12H long block, rail 1000 cut to 600**: rail length as cut from the 1000 mm rail, its end holes the same distance from each end (595 or 600). Keep 24 holes and mark each cut 12.5 past the last hole kept at that end; cut with an abrasive disc, the block off and the rail cooled, and stone the cut ends. Outside it: A cut off its mark: cut again at 10 past the end holes, to 595.
- **MGN12 rail with one MGN12H long block, rail 1000 cut to 600**: rail counterbore depth, at least RAIL_CBORE_MIN (else M3 x 14 on the rail) (at least 4; modelled as RAIL_CBORE[1]). Depth gauge. Outside it: Shallower: use M3 x 14 on the rail (the M3 x 12 row's check says the same).
- **MGN12 rail with one MGN12H long block, rail 1000 cut to 600**: block length over its end seals (Zyltech states 45) (44 to 52; modelled as CAR_L). Calipers; 4 x M3 on 20 x 20. Outside it: A shorter block (MGN12C, 34.7) does not carry the plate's lip land: return it.
- **MGN12 rail with one MGN12H long block, rail 1000 cut to 600**: the block's steel body between its plastic end caps (the plate's 30 mm lip land bears on it, 1 mm in from each end) (at least 32). Calipers along the block's side. Outside it: Shorter: the land meets an end cap, not steel: return it.
- **MGN12 rail with one MGN12H long block, rail 1000 cut to 600**: block rock on a dial indicator (at most 0.01; modelled as CAR_ROCK_MAX). The block on the rail, the indicator on its top face near one end, then near one side, then on its side face near one end; at each, rock the block by hand both ways and read the whole swing. Outside it: More rock: return it; the joint table and the alignment figures assume this.
- **MGN12 rail with one MGN12H long block, rail 1000 cut to 600**: an M3 x 8 through the plate does not bottom in the block (clears). Try one. Outside it: It bottoms: put an M3 washer under each of the four heads.
- **MGN12 rail with one MGN12H long block, rail 1000 cut to 600**: the block runs the whole rail by hand with no gritty spot, and no ball falls out (smooth). Slide it end to end; keep it on the rail. Outside it: Gritty or losing balls: return it.
- **NEMA 17 stepper LDO-42STH40-1684AC (1.8 deg, 40 mm, 1.68 A, 0.45 N.m, 5 mm shaft)**: each lead's diameter over its insulation (at most 1.6; modelled as MOTOR_LEAD_D). Calipers. Outside it: A fatter lead: open the grommet's slit with a knife.
- **NEMA 17 stepper LDO-42STH40-1684AC (1.8 deg, 40 mm, 1.68 A, 0.45 N.m, 5 mm shaft)**: each lead's gauge, printed on its insulation: 24 AWG takes the 0.25 mm2 ferrules at the driver, 22 AWG the 0.34 (four of each are on the buy list) (22 AWG or 24 AWG). Read the print on a lead. Outside it: Another gauge: solder a 22 AWG hook-up tail to each lead under heat-shrink in the rear-right bay and put the 0.34 mm2 ferrules on the tails.
- **NEMA 17 stepper LDO-42STH40-1684AC (1.8 deg, 40 mm, 1.68 A, 0.45 N.m, 5 mm shaft)**: the leads' length as they come (at least 380). Tape measure. Outside it: Shorter: solder a 22 AWG hook-up extension to each lead under heat-shrink in the rear-right bay and put the 0.34 mm2 ferrules on the extensions.
- **GT2 (2GT) open belt, 2 mm pitch, 6 mm wide, fibreglass cord, 2,000 mm**: a piece meshes in the carriage clamp's teeth and the clamp closes on it (McMaster gives no thickness; the clamp is drawn to Gates' 1.38) (closes). Lay a 60 mm piece in the clamp and draw its screws down. Outside it: It rides on the teeth or the clamp will not close: use the Gates LL-2GT-6.
- **GT2 (2GT) pulley, 20 teeth, 5 mm bore, 6 mm belt, two flanges, hub with set screws**: hub length (16 mm overall) (at most 7; modelled as PULLEY_HUB_L_MAX). Calipers. Outside it: A longer hub: turn the pulley hub outward, or shorten the hub with a file.
- **GT2 (2GT) pulley, 20 teeth, 5 mm bore, 6 mm belt, two flanges, hub with set screws**: flange diameter (at most 18; modelled as PULLEY_FLANGE_D_MAX). Calipers. Outside it: A larger flange rubs the guard: use the listed pulley.
- **GT2 (2GT) pulley, 20 teeth, 5 mm bore, 6 mm belt, two flanges, hub with set screws**: grub screws M3 (an M4 grub needs a 2 mm key not in the tool list) (M3). Try the 1.5 mm key. Outside it: M4 grubs: add a 2 mm hex key.
- **5 mm ground shaft, slip fit in a 625 bearing, 50 mm, cut to 43 mm**: cut length (43 to 45). Cut and deburr. Outside it: Cut it again: shorter leaves the coupler too little shaft, longer touches the encoder's spigot.
- **5 mm ground shaft, slip fit in a 625 bearing, 50 mm, cut to 43 mm**: slides into the bearings by hand (slides). Try it. Outside it: Polish the shaft with fine paper in a drill until it slides.
- **Flexible clamping shaft coupler 5 x 6 mm, aluminium, 16-26 mm diameter, 20-28 mm long**: diameter (at most 26; modelled as COUPLER_D). Calipers. Outside it: A fatter coupling touches the pod: return it.
- **Flexible clamping shaft coupler 5 x 6 mm, aluminium, 16-26 mm diameter, 20-28 mm long**: length (20 to 28; modelled as COUPLER_L). Calipers. Outside it: Shorter or longer: it must still grip 6 mm of each shaft between the plate and the bracket; else return it.
- **Flexible clamping shaft coupler 5 x 6 mm, aluminium, 16-26 mm diameter, 20-28 mm long**: each clamp grips 6 mm or more of its shaft, the shafts' ends clear of each other (at least 6). Slide it onto both shafts on the bench and look through its slot. Outside it: Less: return it.
- **38 mm incremental encoder, 6 mm shaft, 600 P/R, A and B, NPN open collector, 5-24 V**: open collector (not voltage or push-pull) (NPN open collector). Measure A and B with the pull-ups off before plugging in. Outside it: A push-pull or voltage output: do not plug it in; return it.
- **38 mm incremental encoder, 6 mm shaft, 600 P/R, A and B, NPN open collector, 5-24 V**: body diameter (at most 39; modelled as ENC_BODY_D_MAX). Calipers. Outside it: A fatter body does not enter the pod: run without the pod, or return it.
- **38 mm incremental encoder, 6 mm shaft, 600 P/R, A and B, NPN open collector, 5-24 V**: body length (at most 36.5; modelled as ENC_BODY_L_MAX). Calipers. Outside it: A longer body touches the pod's end: run without the pod, or return it.
- **38 mm incremental encoder, 6 mm shaft, 600 P/R, A and B, NPN open collector, 5-24 V**: shaft length (12.5 to 15; modelled as ENC_SHAFT_L). Calipers. Outside it: Shorter: move the coupler toward the encoder until it grips 6 mm; longer than 15: cut the shaft back.
- **38 mm incremental encoder, 6 mm shaft, 600 P/R, A and B, NPN open collector, 5-24 V**: cord diameter (the cord runs uncut to the Edge board) (at most 7; modelled as ENC_LEAD_D_MAX). Calipers. Outside it: A fatter cord does not lie under the cable cover and the slot strip: return it.
- **38 mm incremental encoder, 6 mm shaft, 600 P/R, A and B, NPN open collector, 5-24 V**: each core's gauge: 26 to 30 AWG takes the Molex 43030-0010 contacts at J20 (26 AWG, 28 AWG or 30 AWG). Read the print on the cord's jacket; with none, calipers across a stripped core's twisted strands (26 AWG is about 0.5 mm, 24 AWG about 0.6). Outside it: 24 to 20 AWG: crimp its four cores at J20 in Molex 43030-0007, of which the order has spares.
- **38 mm incremental encoder, 6 mm shaft, 600 P/R, A and B, NPN open collector, 5-24 V**: the gland's tip above the body's side (3 to 15; modelled as ENC_OUTLET_H). Calipers from the body's side to the end of the gland. Outside it: Longer: the cord's turn presses the pod's corner; run without the pod, or set ENC_OUTLET_H_RANGE and print the pod and the turret again.
- **38 mm incremental encoder, 6 mm shaft, 600 P/R, A and B, NPN open collector, 5-24 V**: the gland's centre from the body's rear end (5 to 17; modelled as ENC_OUTLET_IN). Calipers from the rear end to the gland's middle. Outside it: The cord misses the plate's ladder: tie it to the nearest rung with two ties end to end, or set ENC_OUTLET_IN_RANGE and print the plate and the pod again.
- **38 mm incremental encoder, 6 mm shaft, 600 P/R, A and B, NPN open collector, 5-24 V**: the gland's hex across flats (at most 13; modelled as ENC_GLAND_AF). Calipers. Outside it: A larger hex touches the pod: run without the pod.
- **38 mm incremental encoder, 6 mm shaft, 600 P/R, A and B, NPN open collector, 5-24 V**: the mounting face is flat from the plate's 33.4 bore out to this diameter (the clamp ring holds the plate's rim against it) (at least 36). A straight edge across the face. Outside it: A step or a wide chamfer inside it: scrape the plate's bore edge until the body's rim seats flat all round.
- **38 mm incremental encoder, 6 mm shaft, 600 P/R, A and B, NPN open collector, 5-24 V**: the cord's length as it comes (it runs uncut to the Edge board) (at least 1060). Tape measure. Outside it: Shorter: join it to shielded 6 x 28 in the rear-left bay, drain to drain, and sleeve each joint.
- **38 mm incremental encoder, 6 mm shaft, 600 P/R, A and B, NPN open collector, 5-24 V**: counts cleanly on the 5 V rail (rated 5-24 V; it runs from the drive side's 5 V module): with SC_5V measured 4.75-5.25 V at J21.1 and the encoder on J25 (VIN from the DC-DC), turn the shaft slowly by hand one way, then back. A (J20.1) and B (J20.3) at the Edge input both switch on every count and the count returns to where it started (counts cleanly). On the bench, before it goes in the pod: the Edge, the 5 V DC-DC and the encoder wired as the harness has them, the count read in the app. Outside it: Buy a Mean Well SPBW03F-12 (24 to 12 V 3 W SIP8, Digi-Key 1866-4803-ND), lay it in the carrier's empty front pocket and feed J25.1 and J25.3 from it in place of the 5 V pair.
- **Omron SS-01GL2 roller-lever microswitch, SPDT, solder terminals**: operating position, hole centre line to roller crown (13.7 to 15.3; modelled as SW_OP). Press slowly to the click and measure. Outside it: A switch that trips outside the window does not stop the axis where the model says: use the Omron.
- **Omron SS-01GL2 roller-lever microswitch, SPDT, solder terminals**: free position, hole centre line to roller crown (at most 19.3; modelled as SW_FP). Calipers. Outside it: A lever that stands further out is pressed at rest: use the Omron.
- **Bar load cell HT Sensor TAL220, 10 kg, 80 x 12.7 x 12.7**: bar length (80; modelled as CELL_L). Calipers. Outside it: A 75 mm bar's holes miss the plate: return it.
- **Bar load cell HT Sensor TAL220, 10 kg, 80 x 12.7 x 12.7**: an M4 pair and an M5 pair, both threaded, 5 and 20 mm from the ends (M4 + M5 threaded). Try the screws. Outside it: Plain holes: return it (nothing here taps a thread).
- **Bar load cell HT Sensor TAL220, 10 kg, 80 x 12.7 x 12.7**: the four leads' length as they come (at least 180). Tape measure. Outside it: Shorter: the DS2 board's header is out of reach; solder 28 AWG tails on and sleeve the joints.
- **MaD Edge v0.3 board**: board thickness (it is carried by its underside on four bosses) (1.6 to 4.6; modelled as EDGE_PCB_T). Calipers. Outside it: Thicker than the file's 4.6: longer M3 screws in its four bosses.
- **TB6600 stepper driver module, DFRobot DRI0043**: length, fins the long way (the bay's end posts stand 0.5 off each end) (at most 97; modelled as DRIVER_L). Calipers. Outside it: Longer: pare the two end posts of the bay until it drops in.
- **TB6600 stepper driver module, DFRobot DRI0043**: height over the fins and the cover (at most 38.5; modelled as DRIVER_H). Calipers. Outside it: Taller: it stands nearer the lid; check the lid seats before screwing it down.
- **TB6600 stepper driver module, DFRobot DRI0043**: all terminals on one long face; a 0.5 A row on the case table (one face). Look. Outside it: Terminals on two faces: the bay has one terminal lane; use the DFRobot.
- **TB6600 stepper driver module, DFRobot DRI0043**: terminals facing you, fins down: which end of the row the six signal terminals (ENA, DIR, PUL) are at, the motor's four and the supply's two beside them (signal east or signal west). Read the case's legend: signal on the left is the model's 'signal west', on the right 'signal east'; tie each run to the driver on that order's saddles (README, 'Laying it'). Outside it: The signal block between the other two: the bay's saddles are laid for neither order; use the DFRobot.
- **Mean Well GST60A24-P1J, 24 V 60 W brick, LPS, 5.5 x 2.1 barrel plug**: lead diameter (its mouth saddle's tie grips 4.5 to 6.0) (4.5 to 6; modelled as BRICK_LEAD[0]). Calipers. Outside it: Thinner: a turn of tape under the tie; fatter: use a 3.6 mm tie.
- **Mean Well GST60A24-P1J, 24 V 60 W brick, LPS, 5.5 x 2.1 barrel plug**: plug body length with its strain relief (at most 52; modelled as PLUG_24V_L). Calipers. Outside it: Longer: the plug still mates but its lead turns tighter than 4 x its diameter; leave the foot hood off, or use the listed brick.
- **Mean Well GST60A24-P1J, 24 V 60 W brick, LPS, 5.5 x 2.1 barrel plug**: plug overmold diameter (at most 16; modelled as PLUG_24V_D). Calipers. Outside it: Fatter: it does not enter the jack's pocket; use the listed brick.
- **Panel DC jack Same Sky PJ-005A, 2.0 mm pin, 5/16-32 bushing, with nut and washer**: behind the flange to the lug tips (the rear-right bay's clearance) (15 to 16; modelled as DC_JACK_BEHIND[2]). Calipers. Outside it: Longer lugs: bend each tip down 2 mm before soldering.
- **Emergency stop, 22 mm, 40 mm red mushroom, turn to release, 1 NO + 1 NC (McMaster-Carr 8382K265)**: depth behind the panel's rear face, contact blocks on (at most 55; modelled as BUTTON_BEHIND). Calipers. Outside it: Deeper: it does not fit the bay; return it.
- **Emergency stop, 22 mm, 40 mm red mushroom, turn to release, 1 NO + 1 NC (McMaster-Carr 8382K265)**: the NC block (1-2) and the NO block (3-4) sit side by side in the first tier (one tier). Look behind the base. Outside it: One block behind the other: move it beside the first, or return the unit.
- **Emergency stop, 22 mm, 40 mm red mushroom, turn to release, 1 NO + 1 NC (McMaster-Carr 8382K265)**: body behind the panel, across its terminal screws (McMaster-Carr's drawing: 30.2) (at most 32; modelled as BUTTON_BODY[0]). Calipers. Outside it: Wider: it meets the bay's wall; return it.
- **Emergency stop, 22 mm, 40 mm red mushroom, turn to release, 1 NO + 1 NC (McMaster-Carr 8382K265)**: body behind the panel, along its terminal row (McMaster-Carr's drawing: 42.9) (at most 44; modelled as BUTTON_BODY[1]). Calipers. Outside it: Longer: it meets the bay's floor; return it.
- **Emergency stop, 22 mm, 40 mm red mushroom, turn to release, 1 NO + 1 NC (McMaster-Carr 8382K265)**: its anti-rotation lug, if it has one, enters the bevel's notch (3.2 wide, 24.1 across) (enters). Offer the unit to the hole, lug down the slant. Outside it: It does not enter: return it.
- **Emergency stop, 22 mm, 40 mm red mushroom, turn to release, 1 NO + 1 NC (McMaster-Carr 8382K265)**: the yellow ZBY9101 legend lies under the head's collar in front of the panel, clamped all round (clamped). Fit the E-stop with the legend through the bevel. Outside it: The collar does not cover its bore: use McMaster-Carr's 6741K72 yellow 'Emergency Stop' label (2-3/8 in, adhesive backed) round the collar in its place.
- **Emergency stop, 22 mm, 40 mm red mushroom, turn to release, 1 NO + 1 NC (McMaster-Carr 8382K265)**: the UL Recognized Component mark (a backward 'RU') or the UL Listing mark on the body or on the contact blocks (UL or UR). Look. Outside it: No mark: return it.
- **Schneider ZBY9101 yellow 60 mm legend**: thickness (the E-stop clamps it with the 3 mm wall, 1/4 in in all at the most) (0.5 to 3; modelled as ESTOP_LEGEND_T). Calipers. Outside it: Thicker: the E-stop's collar has no thread left; use McMaster-Carr's 6741K72 yellow 'Emergency Stop' label (2-3/8 in, adhesive backed) round the collar in its place.
- **Schneider ZBY9101 yellow 60 mm legend**: bore (it hangs on the E-stop's thread under the collar) (22 to 26; modelled as ESTOP_LEGEND_BORE). Calipers. Outside it: Smaller: ream it to 22.5; larger: it still hangs under the collar, centre it by eye.
- **Push button, 22 mm, blue, flush, momentary, 1 NO (RESET; McMaster-Carr 8382K21)**: depth behind the panel's rear face, contact block on (at most 55; modelled as BUTTON_BEHIND). Calipers. Outside it: Deeper: it does not fit the bay; return it.
- **Push button, 22 mm, blue, flush, momentary, 1 NO (RESET; McMaster-Carr 8382K21)**: bezel diameter on the panel (the re-arm label begins 16.25 from the button's axis) (27.5 to 32; modelled as RESET_BEZEL_D). Calipers. Outside it: Smaller: the hole's flat roof corners show, print a trim ring; larger: it covers the debossed re-arm label, return it.
- **Push button, 22 mm, blue, flush, momentary, 1 NO (RESET; McMaster-Carr 8382K21)**: body behind the panel, across its terminal screws (McMaster-Carr's drawing: 30.2) (at most 32; modelled as BUTTON_BODY[0]). Calipers. Outside it: Wider: it meets the bay's wall; return it.
- **Push button, 22 mm, blue, flush, momentary, 1 NO (RESET; McMaster-Carr 8382K21)**: body behind the panel, along its terminal row (McMaster-Carr's drawing: 42.9) (at most 44; modelled as BUTTON_BODY[1]). Calipers. Outside it: Longer: it meets the bay's floor; return it.
- **Push button, 22 mm, blue, flush, momentary, 1 NO (RESET; McMaster-Carr 8382K21)**: its anti-rotation lug, if it has one, enters the bevel's notch (3.2 wide, 24.1 across) (enters). Offer the unit to the hole, lug down the slant. Outside it: It does not enter: return it.
- **Push button, 22 mm, blue, flush, momentary, 1 NO (RESET; McMaster-Carr 8382K21)**: the UL Recognized Component mark (a backward 'RU') or the UL Listing mark on the body or the contact block (UL or UR). Look. Outside it: No mark: return it.
- **Push button, 22 mm, blue, flush, momentary, 1 NO (RESET; McMaster-Carr 8382K21)**: the maker's name on the body or the contact block, and a UL file under that maker for the unit on UL Product iQ (McMaster-Carr's page names neither) (traced). Read the name; search UL Product iQ for the maker and the series. Outside it: No maker's name or no UL file found: return it.
- **TS35 x 7.5 slotted DIN rail, 45 mm**: slots 6.3 x 18 on a 25 mm pitch, else drill two holes 25 apart (25). Calipers. Outside it: Another pitch: drill two 3.4 mm holes 25 apart in the rail's web.
- **Fuse 5 x 20 mm T3.15A 250 V (F1)**: end cap reads T, not F (T). Read the cap. Outside it: A fast (F) fuse blows on the driver's inrush: get the T.
- **Fuse 5 x 20 mm T2A 250 V (F2)**: end cap reads T, not F (T). Read the cap. Outside it: A fast (F) fuse blows on the DC-DC's inrush: get the T.
- **Resistor 2.2 ohm 3 W wirewound, non-flammable (inrush)**: body length (at most 16; modelled as R_INRUSH[0]). Calipers. Outside it: Longer: it does not lie between its two saddles; use the listed part.
- **Resistor 2.2 ohm 3 W wirewound, non-flammable (inrush)**: body diameter (at most 6; modelled as R_INRUSH[1]). Calipers. Outside it: Fatter: it stands off its saddles; use the listed part.
- **DC-DC 24 to 5 V isolated regulated, 3 W SIP8**: body length (21.3 to 22.3; modelled as DCDC_5V[0]). Calipers. Outside it: Use one of the three listed makers' parts: the carrier's fences are cut for this body.
- **DC-DC 24 to 5 V isolated regulated, 3 W SIP8**: body thickness (at most 9.7; modelled as DCDC_5V[1]). Calipers. Outside it: Use one of the three listed makers' parts.
- **DC-DC 24 to 5 V isolated regulated, 3 W SIP8**: body height (at most 11.6; modelled as DCDC_5V[2]). Calipers. Outside it: Use one of the three listed makers' parts.
- **DC-DC 24 to 5 V isolated regulated, 3 W SIP8**: pin row from the marked face (3.2 to 3.5; modelled as DCDC_PIN_ROW). Calipers. Outside it: Use one of the three listed makers' parts: the pins would miss their leads' lane.
- **DC-DC 24 to 5 V isolated regulated, 3 W SIP8**: output on the bench (4.75 to 5.25). Meter at 24 V in. Outside it: The line driver and the encoder are at risk: do not wire it in; return it.
- **WAGO 221-413 lever connector**: width across the three entries (WAGO's sheets give 18.7 and 18.8) (18.7 to 18.8; modelled as WAGO_221[0]). Calipers. Outside it: A copy of another size does not stand in the holder: use genuine WAGO 221-413.
- **WAGO 221-413 lever connector**: an open lever stands this far out of its face (at most 13.5; modelled as WAGO_LEVER). Calipers. Outside it: Further: lift the holder out on its two screws to open that lever.
- **Adafruit 5335 CP2102N Friend, USB-C (CTRL)**: board thickness (the board lies component face down on two rails, so this only moves its bare face) (1.44 to 1.76; modelled as CTRL_ADAPTER[2]). Calipers. Outside it: It will not slide into its grooves: pare the grooves' upper lips.
- **Adafruit 5335 CP2102N Friend, USB-C (CTRL)**: the USB-C shell's middle over the component face (1.43 to 2.03; modelled as USB_C_AXIS_ABOVE_PCB). Calipers: half the shell's height from the board. Outside it: The plug meets the window's edge: file that edge of the usb_plate's window.
- **Adafruit 5335 CP2102N Friend, USB-C (CTRL)**: the shell's mouth past the board's edge (0.74 to 1.04; modelled as USB_C_MOUTH[0]). Calipers. Outside it: Shorter: the socket stands further behind its window and the plug still mates; longer: pare the bar behind the board by the difference.
- **Adafruit 5335 CP2102N Friend, USB-C (CTRL)**: nothing on the component face within 0.7 mm of either long edge (the rails lie there) (clear). Look. Outside it: A part there: nick the rail under it with a knife.
- **Parallax Prop Plug 32201 Rev E (Micro-B) (PROG)**: board thickness (0.8 to 1.6; modelled as PROP_PLUG_PCB_T[0]). Calipers. Outside it: Thicker: pare the grooves' upper lips until the board slides in.
- **Parallax Prop Plug 32201 Rev E (Micro-B) (PROG)**: height over all, board and connectors (3.5 to 5; modelled as PROP_PLUG_OVER_ALL[0]). Calipers. Outside it: Taller: pare the pocket's floor under the connectors.
- **Parallax Prop Plug 32201 Rev E (Micro-B) (PROG)**: the Micro-B shell's middle over the component face (0.95 to 1.55; modelled as MICROB_AXIS_ABOVE_PCB). Calipers: half the shell's height from the board. Outside it: The plug meets the window's edge: file that edge of the usb_plate's window.
- **Parallax Prop Plug 32201 Rev E (Micro-B) (PROG)**: the shell's mouth past the board's edge (0.7 to 1.6; modelled as MICROB_MOUTH[0]). Calipers. Outside it: Longer: pare the bar behind the board by the difference.
- **Parallax Prop Plug 32201 Rev E (Micro-B) (PROG)**: nothing on the component face within 0.7 mm of either long edge (the rails lie there) (clear). Look. Outside it: A part there: nick the rail under it with a knife.
- **Parallax Prop Plug 32201 Rev E (Micro-B) (PROG)**: Rev E, Micro-B; read the 4-way pin order and mark G (Rev E). Look. Outside it: An older revision (Mini-B) does not fit the window: get Rev E.
- **M3 x 12 socket head, 12.9 black**: rail counterbore under 4.0 deep: use M3 x 14 on the rail (at least 4; modelled as RAIL_CBORE[1]). Depth gauge on the rail. Outside it: Shallower: use M3 x 14 on the rail (McMaster-Carr 91290A600).
- **Dowel pin 3 m6 x 32, hardened, black**: black: blacken a bright pin before it is pressed in (degrease, then cold blue: the black paint record's named alternative for bare steel) (black). Look: no bright steel at the jaw faces. Outside it: Bright: cold-blue it before pressing it in.
- **M5 x 16 flanged button head, black**: flange diameter over the bracket's 8.3 hole (11.1 to 11.8; modelled as FLANGE_HEAD[M5][0]). Calipers. Outside it: A smaller flange sinks into the bracket's hole: add an M5 washer; a larger one: use the ISO 7380-2 screw.
- **M3 hex nut**: across flats (ISO 4032: 5.32 to 5.5) (5.32 to 5.5; modelled as NUT_AF[M3]). Calipers on three. Outside it: Larger than 5.5: it does not enter its pockets; use nuts from another batch.
- **M6 thin square nut 10 x 3.2**: across flats (9.64 to 10; modelled as KNOB_NUT_AF). Calipers. Outside it: Larger: file two flats; smaller: it turns in its trap, use a DIN 562 nut.
- **M6 thin square nut 10 x 3.2**: thickness (2.9 to 3.2; modelled as KNOB_NUT_H). Calipers. Outside it: Thicker: it does not enter the knob's slit; use a DIN 562 nut.
- **M3 washer 9 x 0.8 (DIN rail screws)**: thickness (0.7 to 0.9). Calipers. Outside it: Thinner: add a second; thicker: the screw's tip is 0.1 short per 0.1 over, still inside its nut up to 1.2.
<!-- checks:end -->

What no record holds, because it is an assumption about a part rather than a check on it:
- **Load cell:** its potted lead sleeve is drawn 1.0 mm proud of its +X side, ending 5 mm from the fixed end (`params.CELL_LEAD_SLEEVE`, `CELL_LEAD_BOSS`); the saddle has room for one 1.7 mm proud.
- **Rear-right bay:** the TB6600's enable input's current (about 10 mA taken).
- **Front-left bay:** the rocker's tab thickness (0.5 or 0.8 mm), for its receptacles.
- **Cables:** the motor's leads: at least 330 mm; the encoder's cord: at least 1010 mm, as it comes.
- **Motor:** its detent torque (15 mN·m assumed: it is what holds the carriage up with the power off).
- **Friction:** pull the carriage along the rail with a spring scale, belt on and motor unplugged: about 1.5 N assumed.

## Printed parts

![print plates](out/07_print_plates.png)

PETG, 52 parts on 14 beds of 220 mm, each part at least 5 mm inside its bed's edges. `out/*.stl` and `out/step/*.step` are already in print orientation. All of it is charcoal except the two knobs and the drip tray, which are light grey. Nothing is printed in red, yellow or blue. The viewer's Print list tab has sizes and grams for each part.

| Area | Prints |
|---|---|
| Plinth | 4 trays, 4 lids, drip tray (grey), 4 end closures (3 with a riser, 1 without for the front), 4 feet, the hood at the column's foot, the motor leads' grommet, module carrier, host-port block and its socket plate, jack block, Wago holder |
| Column and drive | carriage plate (with the lower grip), belt clamp, motor bracket, motor plate, motor lead arm, motor turret, idler bracket, idler guard, encoder plate, encoder clamp ring, encoder pod, 4 limit-switch brackets |
| Grips | upper grip, 2 loose jaws, 2 knobs (grey) |
| Head | saddle, cell lead clamp, DS2 Addon carrier, head cap, top plate, cable cover |
| Tools | rail jig, alignment gauge |

**Settings.**
- **0.4 mm nozzle, 0.2 mm layers, PETG, no supports**, as on a Bambu P1S: [The print check](#the-print-check) holds every part to it.
- **4 walls and 40% infill, for every part.** The trays', lids', drip tray's and end closures' 3 mm walls then print solid, which the tipping margin assumes.
- **Exactly that for the carriage plate: not solid, and not fewer walls.** Its weight is what the unpowered motor has to hold, and its walls are what the lower grip's neck is made of.
- **No brim, on any part.** Every part stands on the bed no taller than 4 × the shorter side of its footprint. The tallest for their feet are the DS2 carrier (112 mm on 45 × 30) and the cable cover (146 mm on 51 × 114).
- **Two perimeters, printed solid, for the hood's and the grommet's liners:** they are 0.9 mm thick.

The hand work on the prints is in chapter [1. Prepare the parts](#1-prepare-the-parts). Each loose jaw's pin bore and slot is reamed to 3.1 mm there because, left as printed, the jaw's tilt more than doubles; the crush ribs on the end closures' pegs and on the hood's and the grommet's liners (0.2 mm high) are there to be filed to a fit; and the two square M6 nuts are blackened because they are sold zinc-plated and show in the grips' channels.

### Batches

The parts were released in batches, each folder with its own README; [print_log.md](print_log.md) keeps the record of what has been printed:

| Batch | Folder | Parts | Status |
|---|---|---|---|
| 1 | `print_now/` | end closure (3), end closure front, rail jig, alignment gauge, foot (4), grip knob (2, grey) | printed |
| 2 | `print_batch_2/` | grip jaw (2), upper grip, carriage plate, belt clamp | printed |
| 3 | `print_batch_3/` | lower soft-limit bracket, lower ESD bracket, NavKey mask (spare: the machine has no NavKey) | printed |
| 4 | `print_batch_4/` | DS2 Addon carrier, Wago holder, motor lead arm, cell lead clamp, motor lead grommet | printed |
| 5 | `print_batch_5/` | rear-left lid, motor bracket, motor plate, saddle, upper ESD bracket, jack block, hood at the column's foot, drip tray (grey) | printed |
| 6 | `print_batch_6/` | lower soft-limit bracket (replaces batch 3's), upper soft-limit bracket, top plate, module carrier | printed |
| 7 | `print_batch_7/` | upper grip, belt clamp, grip knob (2, grey), each replacing its first copy | printed |
| 8 | `print_batch_8/` | head cap, cable cover, idler bracket, idler guard, encoder plate, encoder clamp ring, front-left tray, rear-left tray, front-left lid, host-port block | released |
| 9 | `print_batch_9/` | front-right tray, front-right lid, rear-right tray, rear-right lid, USB plate | released |
| 10 | `print_batch_10/` | encoder pod, motor turret | released |
| 11 | `print_batch_11/` | hood at the column's foot (replaces batch 5's) | released |

**Copies printed from an earlier file.** Thirteen parts differ from the file a copy was printed from, and one is spare. Where a copy has to be printed again, the reprint is in a later batch; the rest work as they are or with the hand work given.

| Part | What changed | The printed copy | Hand work |
|---|---|---|---|
| Hood at the column's foot | Brow over the back slot cut back to clear the bought cover strip, which stands 0.5 proud | **Print again** (batch 11) | No hand work saves it: the batch 5 copy's brow hits the back strip on the way on and off |
| Lower soft-limit bracket | Tie saddle between the two M2 nuts; peaked trap roofs; mark redrawn | Reprinted (batch 6) | None: the batch 3 copy's upper nut cannot go straight in |
| Lower ESD bracket | Saddle posts either side of the screw line; peaked trap roofs; mark redrawn | Usable as it is | Tilt the lower nut in past the post and pull it home with the screw. The mark may read faint |
| Upper grip | The cell's pad is one flat bridge with a skin over the two M4 holes; peaked tie-nut traps; lead-ins mitred | Reprinted (batch 7) | None. The batch 2 copy works if its two lands are scraped flat and level, a 4.5 mm drill run through the two M4 holes, the four whiskers at the stop corners nicked off, and a tie trap's roof pared if an M3 nut will not enter |
| Belt clamp | Nut traps a press fit, their ceilings a skin | Reprinted (batch 7) | None. The batch 2 copy works if each hole is drilled 3.4 mm from the trap side, each nut seat pared flat and the nuts held with a dab of glue while fitting |
| Carriage plate | A notch and a pocket in the seat's shoulders; peaked tie-nut traps; a foot on the fin; the belt ear's rear −X corner is square | Usable as it is | Trim loose strands under the window rails and the hips; pare a tie trap's roof if tight; if the thin fin along the two −X clamp-screw holes at the ear's rear face is loose, slice it off flush |
| Grip jaw (2) | The pin bore's and slot's roofs are 45° flanks under a flat at the crown | Usable as it is | None beyond reaming with the 3.1 mm drill, as for any jaw |
| Grip knob (2) | Socket 10.0 across flats, 4.2 deep, for the ISO 4017 M6 head | Reprinted (batch 7) | None. The batch 1 copies work with the bolt's head glued into the socket, its bearing face seated |
| Saddle | The gate's top rises with the leads' turn, leaving a whole wall under the lead clamp's nut trap | Usable as it is | Pick out the hair beside the nut trap if one prints |
| DS2 Addon carrier | The two board-boss ramps lean 45.0° (the copy's lean 45.7°) | Usable as it is | None |
| Rear-left lid | Two keeper ridges, 0.2 mm high, at the mouth of each nut pocket | Usable as it is | If a nut is loose in its pocket, a drop of glue |
| Rear-left tray | The two cable windows in the rear wall have square corners (the copy's 1 mm rounds lean past 45° under the window's top) | Usable as it is | None |
| End closure (4) | Each peg 5.8 mm square (the copy's are 5.9), so it clears the corner chambers of an 80/20 40-4040-LITE | Usable as it is on the measured extrusion | On an 80/20 LITE, file 0.1 mm off each peg's two inward faces (the two away from the profile's corner) if a closure will not go on |
| NavKey mask | The machine has no NavKey | Spare: nothing uses it | None |

### The print check

Bambu P1S, 0.4 mm nozzle, 0.2 mm layers, PETG, no supports. `test_printability.py` holds every printed part to this, as it lies on the bed:

- **Overhangs:** no layer steps out further than 45° from vertical. A curved underside is judged where it is steepest, by its surface's own normal: 45.5° at the most, over a layer or more of height.
- **Bridges:** 25 mm at most, measured edge to edge, held at both ends. Nothing starts in mid-air.
- **Holes on their side:** over 3 mm they have a teardrop roof (`geom.bore`); a nut trap on a horizontal axis has a 45° peaked roof. Where a point would spoil the fit, the roof is two flanks under a flat that bridges: the loose jaw's pin bore and slot (flat at the crown, so the pin still stops the jaw turning), and the two Ø22.5 button holes through the front bevels (flat tops 13.0 mm wide, behind the buttons' bezels).
- **Ceilings that open downward** (a counterbore's, a trap's): one 0.2 mm layer is left across the screw's hole, so the ceiling is a bridge. The screw pierces it the first time.
- **Walls** two lines (0.8 mm) or more; **floors and roofs** four layers (0.8 mm) or more.
- **No size is too small to count.** Every layer that steps out, every face narrower than one line, every wall under two lines and every floor under four layers is listed, and each must be one of the named features below. The check has no level below a finding: an overhang of half a line is listed like any other, and a round hole on its side fails over 3.0 mm. Anything that is not a named feature is a sliver: it is removed where the model makes it.

| Named rule | What it is | Why it prints |
|---|---|---|
| `BED_CHAMFER` | A short piece of the 0.6 mm chamfer round the face on the bed | It is the outline's own first lines, drawn in so the first layers' spread stays inside the outline |
| `DEBOSS` | A stroke of a debossed mark, 0.4 mm deep: its floor, side or ceiling, the layers that hang under it, the land between two strokes, or the island a closed stroke leaves | A ceiling hangs one line at most; a land has the mark's floor behind it. Marks are read, not loaded |
| `SCREW_SKIN` | The one layer left across a screw's hole under its seat or over its nut | It makes the ceiling round it a bridge; the screw pierces it |
| `FEATHER_EDGE` | The thin edge where a slope of 45° or steeper runs out onto another face | Its thickness grows at least as fast as the distance in, so within two lines it is four layers thick |
| `SLOPE_FEATHER` | The thin layers where a 45° slope, chamfer or lead-in ends, or where it starts lying on material, read off the wall's own two sides | A 45° face gains a line's width every two layers; it lies on or under the full width |
| `BRIDGE_START` | The first line of a 45° slope that starts across a gap, such as a bore's peaked roof | It is a bridge between the gap's two sides, and the slope grows from it. A bar with upright sides across a gap is refused |
| `ACUTE_EDGE` | The tip of an outside corner of 60° or more, read off the layer's outline, and nothing but that tip | The nozzle rounds it within its own line. A sharper corner is a fin, and is refused |
| `SERRATION` | The triangular end of a jaw tooth, one of a row at 1.2 mm pitch | Each tooth is a 45° ridge on the jaw's face; its end is the wall's own line |
| `CRUSH_RIB` | A crush rib, 0.8 wide and 0.2 high, on a peg or a liner: its faces, and its crest where the slicing reads it as a thin wall between the rib's two flanks | A bump on the wall's own line, there to be squeezed or filed to a fit |
| `ROUND_HOLE` | The roof of a round hole lying on its side, 3 mm across or less | Its last layers step out half a line each side and the crown bridges; a hole over 3 mm gets a teardrop |

The rules are a table in `tools/printrules.py`; each is tested on one shape it accepts and a near one it refuses. `tools/printcheck.py` does the slicing.

All 45 printed parts pass the check as they stand in `out/`, with nothing accepted that is not a named rule. **No print waits for a bought part.** Where a maker does not publish a dimension, the printed part takes the whole range the part is sold in, and a test builds both ends of it: the encoder's gland and face holes, the two panel buttons and the legend, both USB boards, the TB6600, the brick's plug, the M3 nuts in the lids. [Arrival checks](#arrival-checks) lists each band and what to do with a part outside it. The rear-right bay takes the TB6600 with its signal block at either end of the terminal row.

## Assembly order

The build, in the order to do it, as the [build guide](https://rileymccarthy.github.io/MaD/build/) shows it one step at a time beside a 3D view: a chapter is one sitting, a numbered step is one action, and the brackets after a step list what it takes ("step 3.6" is step 6 of chapter 3). Front is the side the grips are on; left and right are as you face it. The harness goes in before any lid or cover, and the screw-reach tests try every screw, nut and T-nut in this same order. `viewer_export.py --readme` writes the chapters below from the steps in [buildorder/](buildorder/__init__.py), with the model's counts.

<!-- assembly:begin -->
### 1. Prepare the parts

This is the work that needs a saw, a drill, a file or paint. Start a day early: the paint has to dry.

Tools: Masking tape; Steel ruler, 300 mm; Rotary tool with an abrasive cut-off disc; Sharpening stone; Hacksaw; Drill with a 5.5 mm bit; 90° countersink; Calipers; Flat file; 3.1 mm drill bit, turned by hand; Alignment gauge.

1. Slide the guide block off the rail's end, straight onto a strip of masking tape.
    - Take care: Never let the block run off a bare rail end: its balls fall out.
    - Done: The block sits on the tape with no ball lost, and the rail is bare.
2. Mark the rail to keep 24 holes, each cut 12.5 mm past the last hole kept.
    - Done: 600 mm between the marks.
3. Cut the rail at both marks with an abrasive disc, keeping it cool.
    - Take care: A cut that lands off its mark: cut again 10 mm past the end holes (595 mm).
    - Done: The rail is 600 mm long, or 595 mm after a second cut.
4. Stone both cut ends.
    - Done: Both cut ends are stoned.
5. Slide the block back onto the rail.
    - Done: It runs from end to end by hand.
6. Cut the steel flat into a 330 mm and a 100 mm piece.
    - Done: One piece 330 mm long and one 100 mm long.
7. Drill a 5.5 mm hole through the long piece 65 mm from each end, on its centre line.
    - Done: The long piece has a hole 65 mm from each end.
8. Drill a 5.5 mm hole through the short piece 30 mm and 70 mm from one end, on its centre line.
    - Done: The short piece has holes 30 and 70 mm from one end.
9. Countersink all four holes 90° on one face.
    - Done: A countersunk M5 head sits flush.
10. Cut one leg of one corner bracket to 26 mm from its heel, the outside corner.
    - Done: The cut passes just above the edge of that leg's hole.
11. File the cut square and break its edges.
    - Done: The cut is square and its edges are not sharp.
12. Cut the idler shaft to 43 mm and deburr it.
    - Done: It slides into a bearing by hand.
13. File a flat on the motor's shaft for the pulley's grub, centred 6 mm from the face the shaft comes out of.
    - Done: The shaft has a flat for the grub to bear on.
14. Degrease the five brackets and both steel pieces.
    - Done: Every face of the seven pieces is degreased.
15. Spray the brackets and the steel pieces matte black all over and leave them to dry. (1 × Matte black spray enamel)
    - Done: No bright metal shows.
16. Blacken the two square nuts of the grips' knobs, and any tie-screw nut or washer or idler-bracket nut that came bright, with the paint or with cold blue. (Matte black spray enamel)
    - Done: No bright steel shows on a nut or a washer.
17. Degrease the four dowel pins and blacken them with cold blue, not paint.
    - Take care: Paint would fill the jaws' reamed bores: a pin has to slide through them.
    - Done: No bright steel shows on a pin.
18. Ream each loose jaw's pin bore and slot with the 3.1 mm drill, turned by hand.
    - Done: A dowel pin slides through both.
    - Why: [Printed parts](#printed-parts)
19. File the alignment gauge's rails until it slides on both jaw blocks.
    - Done: It slides with no play you can feel.
    - Why: [The load train, and how it stays in line](#the-load-train-and-how-it-stays-in-line)
20. Push each end closure onto a profile end by hand, and file a crush rib on any that is tight.
    - Done: All four go on by hand.
21. Hold the two rear lids edge to edge and try the hood in the cut-out between them.
    - Take care: Tight: file the four ribs on its liner.
    - Take care: Loose: one turn of tape on the liner.
    - Done: The hood goes into the cut-out by hand.
22. Try the grommet in the closed end of the slot in the rear-right lid.
    - Take care: Tight: file the four ribs on its liner.
    - Take care: Loose: one turn of tape on the liner.
    - Done: The grommet goes into the slot's end by hand.

### 2. Skeleton

Front is the side the grips will be on, and left and right are as you face it. Leave every bracket finger-tight until the column is square.

Tools: 3 mm hex key; Steel ruler, 300 mm; Engineer's square; Masking tape.

1. Bolt the long steel piece under the cross beam, countersinks away from the beam. (1 × 1018 cold-finished steel flat 5/8 x 1-1/2 in; 2 × M5 x 25 countersunk; 2 × T-nut, slot 8, 40 series)
    - Done: Each end of the steel is 5 mm inside the beam's end.
2. Lay the cross beam on the bench, steel piece down. (1 × 40 x 40 slot-8 light profile)
3. Butt a spoke against each side of the beam at its middle, packed up level with the beam's top. (2 × 40 x 40 slot-8 light profile)
    - Take care: The beam stands 16 mm off the bench on its steel: pack each spoke up by as much.
4. Stand the column on the beam's middle, where the spokes meet it. (1 × 40 x 40 slot-8 light profile)
5. Fit a corner bracket on the column's right face, its other leg on the beam, finger-tight. (1 × Inside corner bracket; 2 × M5 x 16 flanged button head; 2 × T-nut, slot 8, 40 series)
6. Fit a corner bracket on the column's left face the same way, its other leg on the beam. (1 × Inside corner bracket; 2 × M5 x 16 flanged button head; 2 × T-nut, slot 8, 40 series)
7. Fit a corner bracket on the column's front face, onto the front spoke. (1 × Inside corner bracket; 2 × M5 x 16 flanged button head; 2 × T-nut, slot 8, 40 series)
8. Fit the cut bracket on the column's back face, its cut leg up the column and its whole leg on the rear spoke. (1 × Inside corner bracket; 2 × M5 x 16 flanged button head; 2 × T-nut, slot 8, 40 series)
9. Square the column to the beam and to the spokes.
    - Done: Square both ways.
10. Tighten all eight bracket screws hard.
    - Done: The column does not rock.
    - Why: [Strong enough, stiff enough](#strong-enough-stiff-enough)
11. Set the arm on the column's top, pointing front to back. (1 × 40 x 40 slot-8 light profile)
12. Put three T-nuts in the column's left slot at its top and two in the arm's left slot. (5 × T-nut, slot 8, 40 series; marks: Column, left slot: 12, 30 and 48 mm below the column's top; Arm, left slot: 35 and 70 mm from the arm's front end)
    - Take care: A nut that will not stay at its mark in the upright slot: hold it with masking tape across the mouth until its screw catches.
13. Lay the top plate on the left faces of the column and the arm, seat its tab on the column's back face and tighten its three screws into the column. (3 × M5 x 16 countersunk; 1 × Top plate)
14. Push the arm back against the plate's lip and tighten the plate's two screws into the arm. (2 × M5 x 16 countersunk)
15. Fit the arm bracket behind the column, under the arm. (1 × Inside corner bracket; 2 × M5 x 16 flanged button head; 2 × T-nut, slot 8, 40 series)

### 3. Plinth

Every T-nut of the trays goes in before the skeleton is lowered into them.

Tools: 3 mm hex key; Steel ruler, 300 mm; 4 mm hex key; Masking tape; Wire strippers; Crimper for insulated terminals and butt splices.

1. Drop a nut into the boss in each tray's floor, from above. (4 × M5 hex nut)
2. Hold a foot under each boss and drive a screw up through it into the nut. (4 × M5 x 25 countersunk; 4 × Foot)
3. Stick a pad over each foot screw's head. (4 × Bumper pad)
4. Turn the rear-right tray over and push a nut into each of the four pockets under its floor. (4 × M3 hex nut)
    - Take care: Push each past the two ridges at the pocket's mouth; no glue.
    - Done: Each stays in when the tray is turned back.
5. Test one hammer nut: put it in the beam's front slot at one of the next step's marks, set a front tray on and catch it with a tray screw. (T-nut, slot 8, 40 series; M5 x 16 socket head; M5 washer 5.3 x 10 x 1.0)
    - Take care: It slid off its mark: hold every nut of the next three steps with masking tape across the slot's mouth.
    - Take care: Take the screw, its washer and the tray off again before the next step.
    - Done: The nut is still at its mark when the screw catches.
    - Why: [The extrusion, as measured](#the-extrusion-as-measured)
6. Put a T-nut in the beam's front slot at each mark, turned a quarter turn under the hooks. (4 × T-nut, slot 8, 40 series; marks: 10 and 120 mm from the column's face, on each side)
    - Take care: Leave each at its mark: these faces cannot be reached once the trays are on.
    - Why: [The extrusion, as measured](#the-extrusion-as-measured)
7. Put a T-nut in the beam's rear slot at each mark, the one nearest the beam's left end for the frame bond. (5 × T-nut, slot 8, 40 series; marks: 10, 120 and 140 mm from the column's left face; 10 and 120 mm from the column's right face)
8. Put a T-nut in each side slot of each spoke at its mark. (4 × T-nut, slot 8, 40 series; marks: Front spoke, left and right slots: 140 mm from the column's front face; Rear spoke, left and right slots: 140 mm from the column's back face)
    - Done: Thirteen nuts, each turned under the hooks.
9. Stand the four trays in their square, feet down, and lower the skeleton into them. (1 × Plinth tray, front-left; 1 × Plinth tray, front-right; 1 × Plinth tray, rear-left; 1 × Plinth tray, rear-right)
    - Take care: Do not knock a T-nut off its mark.
10. Drive each tray's three screws from inside it, a washer under each head. (12 × M5 x 16 socket head; 12 × M5 washer 5.3 x 10 x 1.0)
    - Done: Each tray is pulled up onto the cross on its three pads.
11. Cut W13 and crimp its ring lug on. (0.43 m of Hook-up wire UL1007 18 AWG stranded; 1 × Ring terminal #10 / M5)
    - Done: W13 has its ring lug on one end.
12. Bolt the lug to the fifth nut, in the rear-left tray, under a serrated washer. (1 × M5 x 16 socket head; 1 × M5 serrated washer)
13. Put two T-nuts in the beam's top slot, left of the column, at their marks. (2 × T-nut, slot 8, 40 series; marks: 75 and 115 mm from the column's left face)
14. Bolt the short steel piece on flat, countersinks up. (2 × M5 x 25 countersunk)
15. Push an end closure with a riser onto the right, back and left ends of the cross. (3 × End closure)
    - Take care: To take one off, push a flat screwdriver up into the slot behind its foot.
16. Push the closure without a riser onto the front end. (1 × End closure, front)

### 4. Rail and carriage

The rail is set straight with the printed rail jig.

Tools: Steel ruler, 300 mm; Masking tape; 2.5 mm hex key; Rail jig; Dial indicator on a stand; 2.5 mm hex driver, straight, with a blade of 80 mm or more.

1. Drop the rail's T-nuts into the column's front slot. (24 × Drop-in T-nut)
2. Hold the rail on the column's front face with its top end 74.6 mm below the column's top. (1 × MGN12 rail with one MGN12H long block)
    - Take care: Keep tape across the rail's lower end until the belt is clamped to the carriage: the block must not run off it.
    - Done: 725 mm from the column's foot to the rail's top end.
3. Start every rail screw, finger-tight. (24 × M3 x 12 socket head)
4. Sit the rail jig over the top screw with its back on the column's front face, press it to one side, and tighten that screw through the jig's hole.
    - Take care: Press the jig toward the same side at all three screws.
    - Done: The top screw is tight.
    - Why: [The load train, and how it stays in line](#the-load-train-and-how-it-stays-in-line)
5. Tighten the middle screw through the jig the same way.
    - Done: The middle screw is tight.
6. Tighten the bottom screw through the jig the same way.
    - Done: The bottom screw is tight.
7. Tighten the rest of the rail's screws from the middle outward.
    - Done: Every rail screw is tight.
8. Run a dial indicator on the block against the column's side face over the whole travel.
    - Done: 0.1 mm or less.
    - Why: [The load train, and how it stays in line](#the-load-train-and-how-it-stays-in-line)
9. Push the carriage plate onto the guide block, to the right until its lip meets the block's side. (1 × Carriage plate + lower grip)
10. Drive the carriage plate's four screws from the front, down the grip's channel. (4 × M3 x 8 socket head)
    - Take care: Do this before any part of the lower grip goes on: the screws sit 80 mm down the channel.

### 5. Drive

Every nut of a bracket goes in before the part that closes its way in.

Tools: Steel ruler, 300 mm; Masking tape; 4 mm hex key; 4 mm hex key, long arm (30 mm); 1.5 mm hex key; 2.5 mm hex key.

1. Put four T-nuts in the column's right slot near its foot. (4 × T-nut, slot 8, 40 series; marks: 67.5, 89, 105 and 121 mm above the column's foot)
    - Take care: A nut that will not stay at its mark in the upright slot: hold it with masking tape across the mouth until its screw catches.
2. Bolt the motor bracket on with three screws in the pocket and one in the boss underneath. (4 × M5 x 16 socket head; 1 × Motor bracket)
    - Done: The pocket's three heads sit in their spotfaces.
3. Push a nut into the slot in the bracket's front face, level with the pocket's floor, until it stops. (1 × M3 hex nut)
    - Take care: This nut and the next two kinds go in now: the motor plate closes their ways in.
4. Put a nut into the pocket in the rear cheek's outer face. (1 × M3 hex nut)
5. Slide two nuts into the side slot of each cheek. (4 × M4 hex nut)
6. Press both bearings into the idler bracket. (2 × 625ZZ bearing)
7. Put two T-nuts in the column's right slot at its top. (2 × T-nut, slot 8, 40 series; marks: 15.1 and 31.6 mm below the column's top)
    - Take care: A nut that will not stay at its mark in the upright slot: hold it with masking tape across the mouth until its screw catches.
8. Set the idler bracket's key in the slot and drive one screw down the long counterbore, with the long-arm key, and one in the tower. (2 × M5 x 16 socket head; 1 × Idler bracket)
    - Take care: The lower screw's head goes in along the relief beside the rear arm.
9. Put the idler pulley in from below, hub outward and grub down. (1 × GT2 pulley)
10. Push the shaft in from outside, through both bearings and the pulley. (1 × 5 mm ground shaft)
    - Done: About 11 mm of shaft stands out of the bracket's outer wall.
11. Tighten the pulley's grub from below.
    - Done: The pulley turns with the shaft.
12. Push four black nuts into the arms from inside the coupler bay. (4 × M3 hex nut)
13. Push one nut into the pocket in the rear arm's end. (1 × M3 hex nut)
14. Lay the clamp ring on the encoder plate's face away from the finger, its three lugs in the plate's bore. (1 × Encoder clamp ring)
15. Hold the encoder against the other face, its spigot in the ring, and start three screws through the ring's slots, finger-tight. (1 × 38 mm incremental encoder; 3 × M3 x 10 socket head)
    - Take care: Never cut the encoder's cord.
16. Turn the encoder until its cord's gland points at the notch in the plate's top edge.
    - Done: Within 5° by eye.
    - Why: [The harness](#the-harness)
17. Tighten the three screws.
    - Done: The plate's rim is clamped between the ring and the encoder's body.
18. Pass a 100 mm tie through the finger's windows either side of the rung the cord passes, round the rung and the cord. (1 × Cable tie nylon)
    - Done: A pull on the cord stops at the plate.
    - Why: [The harness](#the-harness)
19. Slide the coupler's 5 mm bore onto the idler shaft, leaving its 6 mm bore open for the encoder's shaft. (1 × Flexible clamping shaft coupler 5 x 6 mm)
    - Done: 6 mm or more of the idler shaft is inside its clamp.
20. Fit the encoder plate, the encoder's shaft into the coupler. (4 × M3 x 12 socket head; 1 × Encoder plate)
21. Tighten the coupler's clamp screw on each shaft, reaching in between the arms.
    - Done: Each clamp grips 6 mm or more of its shaft, and the shafts' ends are clear of each other.
22. Slide the idler guard in from the front. (1 × Idler guard)

### 6. Belt

The belt is threaded before the motor plate goes in.

Tools: 2.5 mm hex key; 1.5 mm hex key; 3 mm hex key; 2.5 mm hex driver, straight, with a blade of 80 mm or more; Phone with a tuner app.

1. Screw the motor to the motor plate, its lead socket on the lower side. (1 × NEMA 17 stepper LDO-42STH40-1684AC; 4 × M3 x 10 socket head)
2. Push the pulley onto the shaft, hub toward the motor, and tighten its grub on the flat. (1 × GT2 pulley)
    - Done: The hub's end is 0.5 mm clear of the boss round the shaft.
3. Plug the motor's lead into its socket.
    - Done: The plug sits fully in the socket.
4. Press a nut into each of the four traps in the belt clamp's rear face, pulling each home with a screw. (4 × M3 hex nut)
    - Take care: One that is loose: a dab of glue.
5. Feed one belt end up through the idler guard's front slot and turn the coupler to draw it round and out of the back slot. (1 × GT2 open belt)
6. Take that run down through the motor bracket's back slot, round, and up through the front slot.
    - Done: Both ends hang at the carriage's ear.
7. Slide the motor plate in with the belt's loop over its pulley. (1 × Motor plate)
8. Start the plate's four screws into the cheeks' nuts, the lead arm under the rear lower one, and leave them slack. (4 × M4 x 16 socket head; 1 × Motor lead arm)
    - Take care: The first time, each screw pierces a one-layer skin in its nut slot's roof.
9. Drop the tension screw down through the hole in the bracket's roof and the plate's lug, and start it in the nut in the floor. (1 × M3 x 25 socket head)
10. Hold the belt clamp behind the two belt ends on the carriage's ear, its ridges in the teeth. (1 × Belt clamp)
11. Drive its four screws from the front, a pair across each belt end, nipped up evenly. (4 × M3 x 16 socket head)
    - Take care: The first time, each screw pierces a one-layer skin over its nut.
    - Done: The ridges sit in the teeth of both ends.
12. Slide the carriage up to the middle of the rail.
    - Take care: Within 30 mm of the bottom of its travel it stands in the key's way.
    - Done: The carriage stands at the middle of the rail.
13. Turn the tension screw clockwise from above, with a straight 2.5 mm key through the hole in the bracket's roof, until the back span plucks at 48 Hz.
    - Take care: 10 % in pitch is 20 % in tension.
    - Done: The back span plucks at 48 Hz.
    - Why: [Belt tension](#belt-tension)
14. Tighten the motor plate's four screws.
    - Done: The carriage moves by hand from end to end.

### 7. Lower grip

The lower grip is built on the carriage.

Tools: Small adjustable spanner; 2.5 mm hex key.

1. Drop a blackened square nut into the square trap in the back wall, from the channel. (1 × M6 thin square nut 10 x 3.2)
2. Thread the knob bolt through the square nut from outside. (1 × M6 x 30 hex head)
    - Take care: No washer under it.
3. Threadlock a second nut on the bolt's tip. (1 × M6 hex nut; 1 × Medium threadlocker)
    - Take care: Threadlocker on steel only: it cracks PETG.
4. Drop the loose jaw onto the bolt's tip. (1 × Loose jaw)
5. Press the two dowel pins in from the back wall's outer face, through the jaw, until each bottoms. (2 × Dowel pin 3 m6 x 32)
    - Done: Each ends 4 mm under the face.
6. Slide a black washer into each slit in the fixed jaw, push a black nut into each trap, and keep two washers for the tie screws' heads. (4 × M3 washer 3.2 x 7 x 0.5; 2 × M3 hex nut)
7. Push the two tie screws through, a black washer under each head, and snug them with threadlocker. (2 × M3 x 45 socket head; Medium threadlocker)
    - Take care: Snug only: torque bends the frame shut.
8. Press the knob onto the bolt's hex head. (1 × Knob)

### 8. Load cell and upper grip

All of this is bench work, on the saddle. The upper grip is built the way the lower one was.

Tools: Side cutters; 3 mm hex key; 2.5 mm hex key; Small adjustable spanner.

1. Snip the thin post out of the saddle's gate.
    - Done: The gate is open.
2. Drop a nut into the trap in the saddle's top face. (1 × M3 hex nut)
3. Screw the load cell to the saddle from above. (1 × Bar load cell HT Sensor TAL220; 2 × M5 x 16 countersunk)
    - Why: [The load train, and how it stays in line](#the-load-train-and-how-it-stays-in-line)
4. Fold the cell's leads back at the end of their sleeve and lay them beside the sleeve, across the bay under the saddle and out through the gate.
    - Take care: Do not shorten the leads here: they are trimmed at J2 later, and 125 mm must stay free from the end of the sleeve.
    - Done: The leads leave through the gate with no kink.
5. Fit the lead clamp with the leads in its groove. (1 × M3 x 12 socket head; 1 × Cell lead clamp)
6. Check that the pad the cell sits on in the upper grip is flat.
    - Done: Nothing stands proud of it.
7. Push the bare upper grip onto the cell's free end, back against the cell's end face. (1 × Upper grip)
    - Why: [The load train, and how it stays in line](#the-load-train-and-how-it-stays-in-line)
8. Drive two screws up through the grip's floor into the cell. (2 × M4 x 16 socket head)
    - Take care: The first time, each screw pierces a one-layer skin under the pad the cell sits on.
9. Drop a blackened square nut into the square trap in the back wall, from the channel. (1 × M6 thin square nut 10 x 3.2)
10. Thread the knob bolt through the square nut from outside. (1 × M6 x 30 hex head)
    - Take care: No washer under it.
11. Threadlock a second nut on the bolt's tip. (1 × M6 hex nut; Medium threadlocker)
    - Take care: Threadlocker on steel only: it cracks PETG.
12. Hold the saddle upside down and drop the loose jaw onto the bolt's tip. (1 × Loose jaw)
13. Press the two dowel pins in from the back wall's outer face, through the jaw, until each bottoms. (2 × Dowel pin 3 m6 x 32)
    - Done: Each ends 4 mm under the face.
14. Slide a black washer into each slit in the fixed jaw, push a black nut into each trap, and keep two washers for the tie screws' heads. (4 × M3 washer 3.2 x 7 x 0.5; 2 × M3 hex nut)
15. Push the two tie screws through, a black washer under each head, and snug them with threadlocker. (2 × M3 x 45 socket head; Medium threadlocker)
    - Take care: Snug only: torque bends the frame shut.
16. Press the knob onto the bolt's hex head. (1 × Knob)

### 9. Head

The saddle on the arm is the one joint of the load train set by hand: its two screws stay snug, not tight, until the alignment gauge has lined the grips up.

Tools: 2.5 mm hex key; Steel ruler, 300 mm; 4 mm hex key; Alignment gauge.

1. Slide a nut into each of the DS2 carrier's two boss slots. (2 × M3 hex nut)
2. Screw the DS2 Addon on, components up. (1 × DS2 Addon board; 2 × M3 x 8 socket head)
3. Put five T-nuts in the arm's top slot at their marks, each turned a quarter turn under the hooks. (5 × T-nut, slot 8, 40 series; marks: 14, 70, 90, 120 and 132.5 mm from the arm's front end)
    - Take care: Every T-nut of the arm goes in now: the saddle closes the arm's front end.
4. Put one T-nut in the arm's bottom slot at its mark. (1 × T-nut, slot 8, 40 series; marks: 52.7 mm from the arm's front end)
5. Put one T-nut in the arm's left slot at its mark. (1 × T-nut, slot 8, 40 series; marks: 120 mm from the arm's front end)
6. Put two T-nuts in the arm's right slot at their marks. (2 × T-nut, slot 8, 40 series; marks: 50 and 120 mm from the arm's front end)
    - Done: Nine went in.
7. Slide the saddle, with the cell and the upper grip, onto the arm from the front until it meets the column. (1 × Load-cell saddle)
8. Bring the saddle forward 0.8 mm and start its two screws, one down through its strap and one up behind the cell, snug, not tight. (2 × M5 x 16 socket head)
9. Set the carrier on the arm's top, its keys in the slot's mouth, and drive its two screws. (2 × M5 x 16 socket head; 1 × DS2 Addon carrier)
10. Drop the alignment gauge into the open lower grip and close that knob.
    - Done: The lower grip holds the gauge.
    - Why: [The load train, and how it stays in line](#the-load-train-and-how-it-stays-in-line)
11. Raise the carriage slowly by hand until the gauge's top slides into the open upper grip.
    - Done: The gauge's top is in the upper grip.
12. Close the upper knob.
    - Done: The gauge sits on both fixed jaws and between both jaw blocks.
13. Tighten the saddle's two screws.
    - Done: Both are tight with the gauge still closed in both grips.
14. Open both knobs and take the gauge out.
    - Done: It comes out freely.

### 10. Cables in the head

A cable that comes on a device is never cut at the device: trim it at its far end only.

Tools: Wire strippers; Crimper for open-barrel contacts; Heat gun, for heat-shrink; 3 mm hex key.

1. Lead the cell's leads (W3) up behind the saddle's right cheek and tie them to the carrier's front wall. (1 × Cable tie nylon)
2. Trim the cell's leads to reach J2, crimp the 4-way housing on and plug it into J2. (4 × 2.54 mm crimp contact; 1 × 2.54 mm crimp housing 1 x 4)
3. Cut the force cable (W4) and strip 35 mm of its jacket at one end. (1.15 m of Shielded cable 6 x 28 AWG foil + drain)
    - Done: 35 mm of its cores are free of the jacket at one end.
4. Cut the force cable's drain wire back at that end and sleeve it. (1 × Heat-shrink 2:1 polyolefin, black)
    - Done: No bare drain wire shows at that end.
5. Crimp the 5-way housing on and plug it into J1 on the DS2 Addon. (4 × 2.54 mm crimp contact; 1 × 2.54 mm crimp housing 1 x 5)
    - Done: You have written down which colour is on 3V3, GND, RX and TX: the Edge end follows it.
6. Tie the force cable at the three windows of the carrier's long fin. (3 × Cable tie nylon)
7. Take the force cable over the arm's rear end, down the gap, and tie it at the tie saddle on the top plate's tab. (1 × Cable tie nylon)
8. Lay the force cable into the back slot's mouth on the left side and down the slot to the column's foot, at the back of the slot.
9. Lead the encoder's cord (W2) out of its gland toward where the pod's rear-top corner will be, and down behind the idler bracket's tower.
    - Take care: No bend tighter than a 28 mm radius.
10. Take the cord round the column's rear right edge into the middle of the back slot's mouth and down to the foot, in front of the force cable.
11. Fit the cable cover from behind, its key in the back slot's mouth under both cables. (3 × M5 x 16 countersunk; 1 × Cable cover)

### 11. Limit switches

From the bottom up the brackets are lower ESD (E), lower soft (S), upper soft (S) and upper ESD (E). Each is made up on the bench with its switch and its lead. Tighten a fitted bracket's screw with the key through the hole in the hood's side.

Tools: 4 mm hex key; 1.5 mm hex key; Wire strippers; Heat gun, for heat-shrink; Soldering iron and solder.

1. Put each bracket's screw into its hole in the plate, from inside the hood. (4 × M5 x 16 socket head)
    - Take care: Do this first: once the switch is on, only the key reaches the screw.
2. Push two black nuts straight into the traps in the back of each bracket's wall. (8 × M2 hex nut)
3. Slide each switch between the hood's lip and the wall and drive two screws through the lip into the nuts. (4 × Omron SS-01GL2 roller-lever microswitch; 8 × M2 x 16 socket head)
4. Cut the four switch leads and flag both ends of each. (10.90 m of Hook-up wire 24 AWG 7/32 stranded; 1 × Heat-shrink 2:1 polyolefin, white)
    - Take care: The lengths and colours differ: take each bracket's own.
    - Done: Each lead carries its run's name at both ends.
5. Solder each lead's two cores to its switch's C and NC tabs and heat-shrink both. (Heat-shrink 2:1 polyolefin, black)
    - Done: No bare joint shows on any switch.
6. Take each lead through the hood's corner and tie it on the tie saddle behind the bracket's wall. (4 × Cable tie nylon)
    - Done: A pull on the lead does not reach the tabs.
7. Put four roll-in T-nuts in the column's left slot. (4 × T-nut, slot 8, M5)
    - Take care: Roll-in nuts only: a hammer nut here would lie across a switch lead.
    - Why: [The extrusion, as measured](#the-extrusion-as-measured)
8. Fit the lower ESD bracket (E) lowest, its key in the slot's mouth, its lead in through the mouth inside its end, and nip its screw into a T-nut. (1 × Lower ESD bracket)
    - Take care: Nip the screw only, with the key through the hole in the hood's side: the switches are set later, under power.
    - Done: Its roller is 146.4 mm above the column's foot.
    - Why: [Limit switches](#limit-switches)
9. Fit the lower soft bracket (S) above it the same way, their pads meeting. (1 × Lower soft-limit bracket)
    - Done: Its roller is 154.4 mm above the column's foot.
10. Fit the upper soft bracket (S) the same way, its roller 711.6 mm above the column's foot. (1 × Upper soft-limit bracket)
    - Done: Its roller is 711.6 mm above the column's foot.
11. Fit the upper ESD bracket (E) above it the same way, their pads meeting. (1 × Upper ESD bracket)
    - Done: Its roller is 719.6 mm above the column's foot.
12. Lay the lower pair's leads up the front lane, round one turn, and down the rear lane.
    - Take care: To slide a bracket past another lead's turn, lift the turn out through the mouth and tuck it back.
13. Fold the upper soft lead down the rear lane.
14. Fold the upper ESD lead down the front lane and cross it to the rear lane under the lowest bracket.
15. Bring the four leads together behind the hooks 70 mm above the column's foot and out through the mouth, as two layers of four cores, over the corner bracket's leg.
    - Done: No lead lies across a T-nut.

### 12. Electronics: the rear-left bay

The DC-DC on its carrier and the two host adapters in their block are made up on the bench first. In the bay, the carrier goes in before the host-port block, which stands in the driver's way.

Tools: Multimeter; Wire strippers; Heat gun, for heat-shrink; Soldering iron and solder; 2.5 mm hex key.

1. Meter the DC-DC's output on the bench before it is wired.
    - Take care: Outside that: do not wire it in.
    - Done: It reads 4.75 to 5.25 V with 24 V in.
    - Why: [The drive side](#the-drive-side)
2. Cut W11e and W11g and flag them. (1.10 m of Hook-up wire UL1007 22 AWG stranded; 1.28 m of Hook-up wire 24 AWG 7/32 stranded; Heat-shrink 2:1 polyolefin, white)
    - Done: Each is its length and flagged at both ends.
3. Solder W11e's pair to the DC-DC's pins 1 (−Vin) and 2 (+Vin), heat-shrink them and mark the core on pin 2 at its far end. (Heat-shrink 2:1 polyolefin, black)
    - Done: Both joints are under heat-shrink, and the core for SW is marked.
4. Solder W11g's red and green cores to pin 6 (+Vout) and its black and white to pin 7 (−Vout), and heat-shrink them. (Heat-shrink 2:1 polyolefin, black)
    - Done: Two cores are on each pin, under heat-shrink.
5. Lay the DC-DC between the corner stubs of the carrier's rear pocket, marked face outward, and close one tie round it. (1 × DC-DC 24 to 5 V isolated regulated; Cable tie nylon)
    - Take care: The front pocket stays empty.
    - Why: [The drive side](#the-drive-side)
6. Cut W12b and solder it to the CP2102N adapter's pads from its bare face: red to 3V, green to RX, white to TX, black to GND. (0.96 m of Hook-up wire 24 AWG 7/32 stranded; Heat-shrink 2:1 polyolefin, black)
    - Take care: Not the 5 V pad.
    - Done: Four cores are on their pads under heat-shrink, and the 5 V pad is bare.
    - Why: [The two USB ports](#the-two-usb-ports)
7. Slide the CTRL adapter into its pocket in the host-port block from the end the socket plate will close, component face down, its long edges in the two grooves. (1 × Adafruit 5335 CP2102N Friend)
    - Take care: The end away from its USB socket goes in first.
8. Slide the Prop Plug into its pocket the same way. (1 × Parallax Prop Plug 32201 Rev E)
9. Drop a nut into each of the two slots in the top of the host-port block. (2 × M3 hex nut)
10. Close the adapters in with the socket plate. (2 × M3 x 8 socket head; 1 × Host-port socket plate)
    - Take care: The first time, each screw pierces a one-layer skin in the block.
11. Plug the jumper ribbon (W12d) into the Prop Plug's 4-way socket. (1 × Male/male jumper ribbon)
    - Done: Its four pins are in the socket, the way on the pin marked G is marked, and the ribbon leaves the block at the end away from the socket plate.
12. Push two nuts up into the underside of the block's arm. (2 × M3 hex nut)
    - Take care: One that is loose: a drop of glue.
13. Push a nut into each of the four Edge bosses in the rear-left tray. (4 × M3 hex nut)
14. Push a nut into each of the four wall pads. (4 × M3 hex nut)
15. Set the Edge board down on its bosses 11 mm toward the spoke and slide it home under the PROG post's arm. (1 × MaD Edge v0.3 board)
16. Drive its four screws. (4 × M3 x 10 socket head)
    - Take care: The first time, each screw pierces a one-layer skin in its boss.
17. Plug the P2 module into the Edge. (1 × Parallax P2 Edge module P2-EC)
18. Fit JP1's shunt on pads 2–3 and shunts on JP2, JP3 and JP6.
    - Done: JP1 is on the SINK side.
    - Why: [The drive side](#the-drive-side)
19. Screw the carrier to its wall pads, driving across the bay over the board. (4 × M3 x 8 socket head; 1 × Module carrier)
    - Take care: Before the host-port block: it stands in the driver's way.
20. Hang the host-port block on the rear wall by its arm and drive two screws from the rear face. (2 × M3 x 8 socket head; 1 × Host-port block)
    - Why: [The two USB ports](#the-two-usb-ports)

### 13. Electronics: the rear-right bay and the controls

The Wago holder goes in before the jack block, which sits over it, and comes out only after it.

Tools: 2.5 mm hex key; Wire strippers; Crimper for wire ferrules; Small adjustable spanner; Soldering iron and solder; Heat gun, for heat-shrink; Crimper for insulated terminals and butt splices.

1. Read which end of the TB6600's terminal row its signal block (PUL, DIR, ENA) is at, terminals facing you and fins down, and note it.
    - Done: Left or right is written down.
    - Why: [The harness](#the-harness)
2. Set the TB6600's switches S4, S5 and S6 on: the 0.5 A row of the table on its own case.
    - Take care: Read the table printed on your own driver.
    - Take care: Never above the 1.0 A row.
    - Done: The switches match the 0.5 A row of the case's table.
    - Why: [TB6600 current](#tb6600-current)
3. Set the TB6600 on its ribs. (1 × TB6600 stepper driver module)
4. Strap it down with two 290 mm ties, each under two floor arches and closed on top. (2 × Cable tie nylon 6.6)
    - Done: Both ties are closed on top of the driver.
5. Screw the DIN rail down through its slots, a large washer and a plain one on it under each head. (1 × TS35 x 7.5 slotted DIN rail; 2 × M3 washer 9 x 0.8; 2 × M3 washer 3.2 x 7 x 0.5; 2 × M3 x 6 socket head)
    - Take care: The first time, each screw pierces a one-layer skin over its nut.
6. Clip K1 onto the rail. (1 × Finder 38.52.7.024.0050 relay)
    - Take care: K1 is drawn with its coil terminals at the rear and its contacts at the front: check yours.
    - Why: [The harness](#the-harness)
7. Clip the two fuse holders on to the right of K1 and fit their fuses, F1 next to K1 and F2 beside the tray's outer wall. (2 × Fuse terminal 5 x 20 for DIN rail; 1 × Fuse 5 x 20 mm T3.15A 250 V; 1 × Fuse 5 x 20 mm T2A 250 V)
    - Done: F1 is T3.15 A and F2 is T2 A.
    - Why: [Power](#power)
8. Lay the resistor in its saddles and close one tie round it. (1 × Resistor 2.2 ohm 3 W wirewound; Cable tie nylon)
9. Lower the Wago holder in front of its place, slide it back 4 mm under the rear lid screws' pads, and down. (1 × Wago holder)
10. Drive its two screws. (2 × M3 x 6 socket head)
    - Take care: The short ones only: an M3 × 8 would stand 2 mm out under the tray.
    - Take care: The first time, each screw pierces a one-layer skin over its nut.
11. Press the eight Wagos into the holder. (8 × WAGO 221-413 lever connector)
12. Cut W11c's three cores and three links, and fit a ferrule on each core's fuse or relay end. (0.85 m of Hook-up wire UL1007 22 AWG stranded; 3 × Ferrule DIN 46228-4, 0.34 mm2)
    - Done: Three cores and three links are cut, each to its length on this card.
13. Fit X1's three links along the shelf, joining the two SW cells and the three 0 V cells, each lying in the shelf slot between its two Wagos.
    - Take care: X1's cells count from the left end, front row first: SW, 0 V, SW, N1, 0 V, N3, N2, 0 V.
    - Why: [The harness](#the-harness)
14. Fit the 24 V jack in the jack block's fin, holding its lugs while its nut is tightened. (1 × Panel DC jack Same Sky PJ-005A)
15. Push two nuts up into the jack block's underside. (2 × M3 hex nut)
    - Take care: One that is loose: a drop of glue.
16. Cut W11a's three cores, fit a ferrule on the + core and on the longest 0 V core, and solder both 0 V cores to the jack's 0 V lug. (0.58 m of Hook-up wire UL1007 18 AWG stranded; 2 × Ferrule DIN 46228-4, 0.75 mm2; Heat-shrink 2:1 polyolefin, black)
    - Take care: The centre pin's lug is +, the sleeve's is 0 V, and the break lug stays unwired.
    - Done: The two 0 V cores are on their lug under heat-shrink, and the + lug waits for W8's core.
    - Why: [Power](#power)
17. Cut W8 and crimp receptacles on its rocker end and a ferrule on one core's other end. (1.28 m of Hook-up wire UL1007 18 AWG stranded; 2 × Quick-connect receptacle 0.187 x 0.032 in; 1 × Ferrule DIN 46228-4, 0.75 mm2)
    - Done: Both cores carry a receptacle at the rocker end, and one a ferrule for F2.
18. Solder W11a's + core and W8's bare core end to the jack's + lug and heat-shrink the lug. (Heat-shrink 2:1 polyolefin, black)
    - Done: Both cores are on the + lug under heat-shrink.
19. Set the jack block over the Wago holder, the jack facing right, and drive two screws from the rear face. (2 × M3 x 8 socket head; 1 × Jack block)
20. Slip the yellow legend under the E-stop's collar. (1 × Schneider ZBY9101 yellow 60 mm legend)
21. Fit the E-stop through the front-right bevel, its lug, if it has one, down the slant in the notch at the bottom of the hole. (1 × Emergency stop)
22. Clip the two contact blocks that came with it on from inside the tray.
23. Press the rocker into the front-left bevel. (1 × E-Switch RA1113112R rocker switch)
24. Fit RESET beside it, its lug down the slant. (1 × Push button)
25. Clip the contact block that came with it on from inside the tray.

### 14. Harness: cut the leads

Every lead cut for the plinth is cut, flagged and given its bench-fitted ends here. Each card gives its lead's wire, its length and its colours. Pull-test every 0.25 mm² ferrule.

Tools: Wire strippers; Heat gun, for heat-shrink; Crimper for wire ferrules; Soldering iron and solder; Crimper for open-barrel contacts.

1. Cut W6a and W6b and fit ferrules at their E-stop ends. (2.30 m of Hook-up wire 24 AWG 7/32 stranded; 4 × Ferrule DIN 46228-4, 0.25 mm2; Heat-shrink 2:1 polyolefin, white)
    - Done: Each pair is its length and flagged at both ends.
    - Why: [The harness](#the-harness)
2. Cut W10's three pairs and fit ferrules at their driver ends. (2.82 m of Hook-up wire 24 AWG 7/32 stranded; 6 × Ferrule DIN 46228-4, 0.25 mm2; Heat-shrink 2:1 polyolefin, white)
    - Done: Each pair is its length, and the run is flagged at both ends.
3. Cut W11f and fit ferrules at its driver end. (0.78 m of Hook-up wire 24 AWG 7/32 stranded; 2 × Ferrule DIN 46228-4, 0.25 mm2; Heat-shrink 2:1 polyolefin, white)
    - Done: The pair is its length and flagged at both ends.
4. Cut W11f's red core and solder the 2.2 kΩ resistor in between the two cut ends. (1 × Resistor 2.2 kohm 0.6 W metal film)
    - Done: The resistor is in line in the red core, the one for the driver's VCC.
    - Why: [What the firmware senses](#what-the-firmware-senses)
5. Heat-shrink the resistor and both of its joints. (Heat-shrink 2:1 polyolefin, black)
    - Done: The resistor is covered from end to end.
6. Cut W11h's five cores. (1.00 m of Hook-up wire 24 AWG 7/32 stranded; Heat-shrink 2:1 polyolefin, white)
    - Done: Each core is its length.
7. Cut W7 and fit ferrules at RESET's end and on the black core's other end, for K1. (1.38 m of Hook-up wire 24 AWG 7/32 stranded; 3 × Ferrule DIN 46228-4, 0.25 mm2; Heat-shrink 2:1 polyolefin, white)
    - Done: The pair is its length and flagged at both ends.
    - Why: [The relay chain](#the-relay-chain)
8. Cut W11b's three pieces and fit their ferrules. (0.25 m of Hook-up wire UL1007 18 AWG stranded; 4 × Ferrule DIN 46228-4, 0.75 mm2; Heat-shrink 2:1 polyolefin, white)
    - Done: Each piece is its length.
    - Why: [Power](#power)
9. Cut W11d, crimp the SL two-way housing on and mark the core in its way 1. (0.82 m of Hook-up wire UL1007 22 AWG stranded; 2 × Molex SL crimp contact 16-02-0103; 1 × Molex SL housing 50-57-9402; Heat-shrink 2:1 polyolefin, white)
    - Done: The pair is its length and flagged at both ends, and the core for SW is marked.

### 15. Harness: the drive side

A lead lies in every saddle it passes, and a saddle's tie is closed only at the step whose chip counts it. A cable that comes on a device is trimmed at its far end only. Flag both ends of every lead 20 mm from its last tie.

Tools: Wire strippers; Crimper for open-barrel contacts; Soldering iron and solder; Heat gun, for heat-shrink.

1. Lead the force cable and the encoder's cord out of the back slot on one bend, over the rear bracket's cut leg and onto the fin in the rear-left tray.
    - Take care: These two go lowest: every run that crosses the rear spoke goes over them.
    - Take care: The cord bends no tighter than a 28 mm radius, the force cable no tighter than 33 mm.
    - Done: They make one quarter turn onto the fin, which stands in the tray's low notch.
    - Why: [The harness](#the-harness)
2. Close one tie round both on the fin, the force cable on the fin and the cord on top of it. (1 × Cable tie nylon)
3. Take the force cable in an S across the bay into the saddle between J9 and J19.
4. Crimp the force cable's six-way housing on, the drain in pin 6, and plug it into J9. (5 × Molex Micro-Fit 3.0 female crimp terminal, 26-30 AWG; 1 × Molex Micro-Fit 3.0 receptacle housing, 2 x 3)
    - Take care: Go by the colours you wrote down at J1.
    - Take care: J19 stays unplugged.
    - Why: [The drive side](#the-drive-side)
5. Strip the cord's jacket 7 mm past the fin and take its cores over the force cable, level, to above J20 and J25.
    - Take care: Trim the cord at this end only.
6. Crimp the cord's A, B and 0 V cores and its drain into ways 1, 3, 5 and 6 of the J20 housing, and plug it in. (4 × Molex Micro-Fit 3.0 female crimp terminal, 26-30 AWG; 1 × Molex Micro-Fit 3.0 receptacle housing, 2 x 5)
    - Why: [The drive side](#the-drive-side)
7. Lay W11g from the carrier's saddle right along the rear wall and forward along the spoke-side wall to the bridge beside J21.
8. Crimp the cord's +V core into way 2 of the J25 housing, W11g's green into way 1 and its white into way 3, and plug it in. (3 × 2.54 mm crimp contact; 1 × 2.54 mm crimp housing 1 x 3)
9. Lay W10 from J21 back along the spoke-side wall, over the rear spoke at the back notches and forward to the floor saddles in front of the driver. (1 × Cable tie nylon)
    - Take care: Signal block on the left: W10 stops at the first floor saddle from the left. On the right: on to the third.
    - Take care: Leave its six ferrules free: they are landed after the 5 V is measured.
    - Why: [The harness](#the-harness)
10. Solder W11g's red core onto the red of W10's red and white pair under heat-shrink, short of the J21 housing. (Heat-shrink 2:1 polyolefin, black)
    - Done: The spliced red is W10's SC_5V core, for J21 way 1 and the driver's ENA+.
    - Why: [The drive side](#the-drive-side)
11. Crimp W10's six cores and W11g's black core into the J21 housing and plug it in. (7 × Molex Micro-Fit 3.0 female crimp terminal, 20-24 AWG; 1 × Molex Micro-Fit 3.0 receptacle housing, 2 x 5)
    - Take care: Ways 2 and 3: the black pair's red and black. Ways 5 and 4: the green pair's green and white.
    - Take care: Way 1: the spliced red. Way 7: that pair's white. Way 8: W11g's black.
    - Why: [The drive side](#the-drive-side)
12. Lay W11f from the driver with W10 over the spoke to the bridge beside J17.
    - Take care: Signal block on the left: from the fourth floor saddle and the first. On the right: straight off the bridge in the bay's front corner.
13. Crimp W11f into its three-way housing, black in way 1 and red in way 2, and plug it into J17. (2 × Molex Micro-Fit 3.0 female crimp terminal, 20-24 AWG; 1 × Molex Micro-Fit 3.0 receptacle housing, 1 x 3)

### 16. Harness: the loops and the host ports

A lead lies in every saddle it passes, and a saddle's tie is closed only at the step whose chip counts it. Each loop on the Edge is two housings that share a core of W11h. J14's silkscreen reads ENDUpper and J16's reads Door: go by the reference, not the name.

Tools: Small screwdriver, for screw terminals; Crimper for open-barrel contacts; Side cutters; Wire strippers.

1. Lay W11h's cores from J5, J6, J7 and J8 along the rear wall's saddles and round the corner to the bridge beside J13 to J16.
2. Lay W5b and W5c from the column's foot left on the top steel piece, in through the rear-left notch, and along the walls to the bridge beside J13 to J16.
    - Take care: Twist each pair from the steel piece on.
3. Take each lead's red core on round the next corner to the rear wall's saddle beside its connector, J7 for W5b and J6 for W5c.
4. Land W6a's ferrules in the E-stop's NC contact block and W6b's in its NO block.
    - Why: [The relay chain](#the-relay-chain)
5. Lay W6a and W6b together from the E-stop over the cross beam and along the rear-right bay's wall to the bridge by the front notch. (4 × Cable tie nylon)
6. Take W6b on over the spoke at the back notches: its white core to the bridge beside J13, its red core along the rear wall to the saddle beside J5. (1 × Cable tie nylon)
7. Crimp the E-stop's loop: J5 takes W6b's red in way 1 and W11h's black in way 3, J13 the black in way 1 and W6b's white in way 2. (4 × Molex Micro-Fit 3.0 female crimp terminal, 20-24 AWG; 1 × Molex Micro-Fit 3.0 receptacle housing, 1 x 3; 1 × Molex Micro-Fit 3.0 receptacle housing, 2 x 2)
    - Why: [What the firmware senses](#what-the-firmware-senses)
8. Crimp the upper soft loop: J6 takes W5c's red in way 1 and W11h's green in way 3, J16 the green in way 1 and W5c's white in way 2. (4 × Molex Micro-Fit 3.0 female crimp terminal, 20-24 AWG; 1 × Molex Micro-Fit 3.0 receptacle housing, 1 x 3; 1 × Molex Micro-Fit 3.0 receptacle housing, 2 x 2)
9. Crimp the lower soft loop: J7 takes W5b's red in way 1 and W11h's white in way 3, J15 that white in way 1 and W5b's white in way 2. (4 × Molex Micro-Fit 3.0 female crimp terminal, 20-24 AWG; 1 × Molex Micro-Fit 3.0 receptacle housing, 1 x 3; 1 × Molex Micro-Fit 3.0 receptacle housing, 2 x 2)
10. Crimp the door link: J8 takes W11h's red in way 1 and its last white in way 3, J14 the red in way 2 and the white in way 1. (4 × Molex Micro-Fit 3.0 female crimp terminal, 20-24 AWG; 1 × Molex Micro-Fit 3.0 receptacle housing, 2 x 2; 1 × Molex Micro-Fit 3.0 receptacle housing, 1 x 3)
11. Plug the eight housings in.
    - Take care: J14's silkscreen reads ENDUpper and J16's reads Door: go by the reference, not the name.
    - Done: The door link is in J14.
12. Lay W12b from the block's right end round the bay's corner and under the block's arm to the post behind J4. (1 × Cable tie nylon)
    - Why: [The two USB ports](#the-two-usb-ports)
13. Crimp W12b into the J4 housing, red in way 1, green in way 2, white in way 3 and black in way 6, and plug it into J4. (4 × Molex Micro-Fit 3.0 female crimp terminal, 20-24 AWG; 1 × Molex Micro-Fit 3.0 receptacle housing, 2 x 3)
14. Lay W12d forward along the spoke-side wall to the saddle between J9 and J19. (1 × Cable tie nylon)
    - Why: [The two USB ports](#the-two-usb-ports)
15. Trim W12d at J1, crimp its four ways into the J1 housing and plug it into J1. (4 × 2.54 mm crimp contact; 1 × 2.54 mm crimp housing 1 x 4)

### 17. Harness: power and the relay chain

Every core into junction X1 goes in a lever of its own, tied in the shelf slot beside its Wago. The runs bound for X1 from the left-hand bays go as one bundle through the front notches over the rear spoke, back along the rear-right bay's spoke-side wall over the driver, and down only at the jack: nothing goes down the wall beside the driver. A lead lies in every saddle it passes, and a saddle's tie is closed only at the step whose chip counts it.

Tools: Small screwdriver, for screw terminals; Crimper for insulated terminals and butt splices; Heat gun, for heat-shrink; Wire strippers; Crimper for wire ferrules.

1. Lay W11b: F1 to K1 11, K1 14 to the resistor, the resistor to the driver's VCC. (4 × Cable tie nylon)
    - Take care: Signal block on the left: its last piece stops at the fifth floor saddle. On the right: on through the fourth to the second.
    - Why: [Power](#power)
2. Butt-splice the resistor's two leads to W11b under heat-shrink. (2 × Butt splice 22-16 AWG; Heat-shrink 2:1 polyolefin, black)
3. Lay W11c's cores: F2 and K1 21 over the DIN rail and left along the shelf into X1's SW and N3, K1 A2 down onto the shelf into 0 V. (2 × Cable tie nylon)
    - Take care: K1 is drawn with its coil terminals, A1 and A2, at the rear and its contacts at the front: go by the numbers on yours.
    - Why: [The relay chain](#the-relay-chain)
4. Fit the link from K1 24 to A1 along K1's side.
    - Take care: Leave room in A1: RESET's black core lands there too.
    - Why: [The relay chain](#the-relay-chain)
5. Lay W11a's cores from the jack: + to F1, one 0 V into X1, the other 0 V forward and along the floor saddles to the driver's GND. (3 × Cable tie nylon)
    - Take care: Signal block on the left: by the first and fourth floor saddles. On the right: straight off the bridge in the bay's front corner.
    - Why: [Power](#power)
6. Land W11f's red core on the driver's VCC and its black core on GND.
    - Why: [What the firmware senses](#what-the-firmware-senses)
7. Take W6a back over the driver at the bridges' height, down onto the saddle in front of the jack, and into X1: green in SW and black in N1.
    - Why: [The relay chain](#the-relay-chain)
8. Land the two ferrules at W7's RESET end in RESET's contact block.
    - Why: [The relay chain](#the-relay-chain)
9. Lay W7 from RESET over the cross beam, along the rear-left bay's wall and through the front notches to the shelf behind the Wagos. (3 × Cable tie nylon)
10. Put W7's green core into X1's N3 and land its black core in K1's A1, beside the link. (1 × Cable tie nylon)
    - Why: [The relay chain](#the-relay-chain)
11. Lay W8 from the jack through the front notches and along the rear-left bay's wall to the rocker, and push its receptacles on. (3 × Cable tie nylon)
    - Take care: It is too stiff to dip to a bridge: tie it twice on the front-left bay's outer wall and let it lie above the saddles.
    - Why: [The harness](#the-harness)
12. Land W8's other core in F2. (1 × Cable tie nylon)
    - Why: [Power](#power)
13. Lay W5a and W5d from the column's foot left on the top steel piece, in through the rear-left notch, and with the bundle to X1.
    - Take care: Twist each pair from the steel piece on.
    - Done: W5a's green is in N3 and its black in N2, W5d's green in N1 and its black in N2.
    - Why: [The relay chain](#the-relay-chain)
14. Lay W13 from the frame bond's lug with the bundle to X1 0 V. (1 × Cable tie nylon)
    - Why: [Power](#power)
15. Plug W11d into J2 and lay it by the saddle between J9 and J19 with the bundle to X1, its marked core into SW and the other into 0 V.
    - Take care: It shares the force cable's saddle and never goes down to the floor strip.
16. Lay W11e from the DC-DC along the rear-left bay's walls and with the bundle to X1, its marked core into SW and the other into 0 V. (7 × Cable tie nylon)
    - Take care: Keep it under the lid's screw boss until it is past it.
17. Close the bundle's ties: either side of the rear spoke, on the two saddles over the driver and in the Wago holder's three shelf slots. (7 × Cable tie nylon)
    - Done: It crosses the rear spoke just under the lid, above the two signal cables, and does not rest on the notch's floor.
    - Why: [The harness](#the-harness)
18. Check X1 from the left end, front row first: SW, 0 V, SW, N1, 0 V, N3, N2, 0 V.
    - Done: One core in each lever.
19. Tie the motor's leads to the lead arm. (1 × Cable tie nylon)
    - Take care: Tie them before they drop: the arm moves with the motor when the belt is tensioned.
20. Take the motor's leads down to the cross beam, right along it, in over the notch bridge and down the upright saddle beside the driver's motor terminals. (3 × Cable tie nylon)
    - Take care: They do not go down to the floor.
    - Take care: Signal block on the left: down the first upright saddle. On the right: on along the wall to the second.
21. Trim the motor's leads at the driver, fit ferrules and land A+, A−, B+ and B−. (4 × Ferrule DIN 46228-4, 0.25 mm2; 4 × Ferrule DIN 46228-4, 0.34 mm2)
    - Take care: 24 AWG leads take the 0.25 mm² ferrules, 22 AWG the 0.34.
22. Walk every lead.
    - Done: Each is tied beside its terminal and at every saddle it passes, and flagged at both ends.

### 18. First power

Lids and covers stay off until the bench check has passed. Each row of the bench check has to pass before the next.

Tools: Multimeter; Small screwdriver, for screw terminals; 4 mm hex key.

1. Put the carriage at mid-travel.
    - Done: The carriage stands about halfway up the rail.
    - Why: [Bench check, before the first powered move](#bench-check-before-the-first-powered-move)
2. Plug the brick's lead into the jack along the rear-right bay's rear wall, tie it on the jack block's saddle and drop it into the notch. (1 × Cable tie nylon; 1 × Mean Well GST60A24-P1J; 1 × IEC C13 to NEMA 5-15P mains cord)
3. Switch on at the rocker and measure J21.1 against J21.8.
    - Take care: Higher: switch off and do not connect the TB6600.
    - Take care: W10's six ferrules are still free and one carries the 5 V: keep them apart and off the driver's case.
    - Done: 4.75 to 5.25 V.
    - Why: [Bench check, before the first powered move](#bench-check-before-the-first-powered-move)
4. Switch off and land W10 on the TB6600: red on PUL+, black on PUL−, green on DIR+, white on DIR−, the spliced red on ENA+, its white on ENA−.
    - Done: Each of the six signal terminals holds its own core.
5. Thread the USB-C cable's plug in through its window in the rear wall of the rear-left bay, plug it into CTRL and tie it on its saddle. (1 × Cable tie nylon; 1 × USB A to USB-C data cable)
6. Thread the Micro-B cable in under it, plug it into PROG and tie it on its saddle. (1 × Cable tie nylon; 1 × USB A to Micro-B data cable)
    - Take care: The sockets are upside down in their windows: the Micro-B plug goes in the other way up.
7. Flash the firmware through PROG.
    - Done: The firmware is on the P2 module.
    - Why: [The two USB ports](#the-two-usb-ports)
8. Connect MaD Control through CTRL.
    - Done: MaD Control shows the machine connected.
9. With the motor's power still off, move the carriage slowly by hand a little way up and back, and watch the encoder's count in the app.
    - Done: The count changes all the way and returns to where it started.
10. Set Drive Enable Active Low in the machine profile.
    - Done: The machine profile reads Drive Enable Active Low.
    - Why: [The drive side](#the-drive-side)
11. With the power on, the E-stop released and the door link fitted, press RESET.
    - Done: K1 pulls in, and the app shows no fault and no restriction.
    - Why: [Bench check, before the first powered move](#bench-check-before-the-first-powered-move)
12. Press the E-stop.
    - Done: K1 drops, the app shows the faults E-stop (J13) and motor power off (J17), and the machine is DISABLED.
13. Release the E-stop and do not press RESET.
    - Done: K1 stays out: the E-stop fault clears and motor power off stays.
14. Press RESET.
    - Done: K1 pulls in, with no fault.
15. Push the upper soft switch's roller.
    - Done: The app shows the restriction upper endstop and the machine is RESTRICTED, and it clears when you let go.
16. Push the lower soft switch's roller.
    - Done: The app shows the restriction lower endstop, and it clears when you let go.
17. Push the upper ESD switch's roller.
    - Done: K1 drops and motor power goes off, and it comes back when you let go and press RESET.
18. Push the lower ESD switch's roller.
    - Done: K1 drops and motor power goes off, and it comes back when you let go and press RESET.
19. Pull the door link out of J14.
    - Take care: J14's silkscreen reads ENDUpper: go by the reference.
    - Done: The app shows the restriction door and the machine is RESTRICTED, and it clears when the link is refitted.
20. Unplug J16.
    - Take care: J16's silkscreen reads Door: go by the reference.
    - Take care: Plug J16 back in before homing: if the upper limit reads active when homing starts, the firmware sets its zero where the carriage stands.
    - Done: The app reads the carriage as at the upper limit: a broken wire is a limit.
21. Only now, home the machine.
    - Done: The carriage runs up and stops on the upper soft switch.
22. With the motor holding, press the E-stop, read J13 in the app, twist to release and try to jog.
    - Done: The motor's power dropped, J13 read pressed, and the carriage does not jog.
23. Press RESET and jog again.
    - Done: The motor stayed unpowered until RESET was pressed, and now it jogs.
24. Move a limit switch only if your travel needs it: loosen its screw through the hood's side hole, slide its arrowhead to the trip point and tighten.
    - Take care: Pads meeting is the closest the two brackets of an end go: the soft limit then trips 8 mm before the ESD switch.
    - Take care: To slide a bracket past another lead's turn, lift the turn out through the mouth and tuck it back.
    - Done: Each switch trips where your travel needs it, and moving one moved no other.
    - Why: [Limit switches](#limit-switches)

### 19. Close it up

The front-right lid goes on before the front-left one, and the motor turret goes on last.

Tools: Calipers; Craft knife; 2.5 mm hex key; 4 mm hex key.

1. Press a short piece of cover strip into a slot and measure how deep its legs reach. (T-slot cover strip)
    - Done: You know how deep the legs reach: 1.8 mm or less needs no trimming.
2. Cut the strip into six pieces: front 82 and 73 mm (below and above the rail), back 627, left 79 and 512, right 594. (T-slot cover strip)
    - Take care: On a 595 mm rail the front pieces are 87 and 73 mm.
    - Take care: If you moved a switch, cut each left piece to stop 1 mm short of a bracket.
    - Done: Six pieces, each of its own length.
3. Trim the legs of the back piece and the lower left piece to 1.8 mm, and of the other pieces to 2.9 mm, wherever they reach deeper.
    - Take care: Trim along the whole length: the cables turn out of the slot's mouth just under those two pieces.
    - Done: No leg reaches deeper than its limit.
4. Press in the two front pieces, below and above the rail. (6 × T-slot cover strip)
5. Press in the back piece, starting 53 mm above the column's foot.
    - Done: The force cable and the encoder's cord leave the slot's mouth below it.
6. Press in the two left pieces, the lower one starting 44 mm up.
    - Done: Each stops 1 mm short of a switch bracket, the upper one starts 1 mm past the lower pair, and the four switch leads leave the mouth below the lower one.
7. Press in the right piece.
    - Done: It lies between the motor bracket and the idler bracket.
8. Slide the encoder pod on from the right, its rear notch over the cord. (1 × Encoder pod)
9. Drive its one screw from the rear. (1 × M3 x 10 socket head)
10. Fit the head cap. (2 × M5 x 16 socket head; 1 × Head cap)
    - Take care: The first time, each screw pierces a one-layer skin under its seat.
11. Slide the drip tray in from the front. (1 × Drip tray)
12. Set a nut in the mouth of each lid boss's pocket, from the boss's inner face, and draw it home with a lid screw. (6 × M3 hex nut; M3 x 10 socket head)
    - Done: Each snaps past two ridges.
13. Take the screws out again.
    - Take care: A nut that is loose in its pocket: a drop of glue.
    - Done: Each nut lies free in its pocket behind the ridges.
14. Fit the front-right lid: rear edge up about 19 mm, in from the side, down, forward, lower. (1 × Lid, front-right)
    - Take care: Front-right before front-left.
15. Fit the front-left lid the same way. (1 × Lid, front-left)
16. Drive each front lid's screw from the side. (2 × M3 x 10 socket head)
17. Fit the rear-left lid: rear edge up about 14 mm, in from behind, down, forward until the tongues stop, lower. (1 × Lid, rear-left)
18. Fit the rear-right lid the same way, the motor's leads up through its slot. (1 × Lid, rear-right)
19. Drive each rear lid's two screws from the rear. (4 × M3 x 10 socket head)
20. Press the hood straight down behind the column's foot, over the two signal cables. (1 × Hood at the column's foot)
    - Done: Its skirt stands 1 mm over the deck.
21. Slip the motor's leads into the grommet one at a time through the slit in its side, the slit toward the column. (1 × Motor lead grommet)
22. Press the grommet down into the closed end of the slot.
    - Done: Its kerb sits on the deck.
23. Slide the motor turret on from the right, over the leads and the grommet, until its roof sits on the bracket's shoulders. (1 × Motor turret)
    - Take care: It comes off again before either right-hand lid does.
24. Drive its one screw from the rear. (1 × M3 x 10 socket head)

### 20. Calibrate

Each of these is a check with a result to meet or to write down.

Tools: Thermometer, contact or infrared; Spring scale or force gauge that reads 5 N; Dial indicator on a stand.

1. Hold the motor energised for 30 minutes with the turret on and measure its case.
    - Done: 50 °C or less.
    - Why: [TB6600 current](#tb6600-current)
2. Switch off at the rocker and move the carriage by hand.
    - Done: It stays where it is put.
3. Push 5 N sideways at the upper knob against a dial indicator.
    - Done: 0.25 mm or less.
    - Why: [Strong enough, stiff enough](#strong-enough-stiff-enough)
4. Tap-test the first side mode.
    - Done: 20 Hz or more.
    - Why: [Strong enough, stiff enough](#strong-enough-stiff-enough)
5. Calibrate the encoder's counts per mm with a dial indicator on the carriage.
    - Take care: Again after every belt re-tension.
    - Done: The counts per mm are saved in the machine profile.
    - Why: [Belt tension](#belt-tension)
6. Clamp a steel dummy in both grips at three heights and pull to 10 N at 0.05 mm/s or slower.
    - Take care: The whole pull to 10 N is only about 0.12 mm of travel.
    - Done: The compliance at each height is written down.
7. Look down the lids' cut-outs at the column's foot and along the cable cover.
    - Done: Every bracket that shows is black.
<!-- assembly:end -->

**Service.** The SD card, the Edge board and both host adapters are under the rear-left lid: lift the hood off behind the column (no tool), then two M3, a 2.5 mm key. The fuses, relay and driver are under the rear-right lid: take the turret off first (one screw, same key), pull the grommet up off the motor's leads, then lift the hood off. The Edge board, the TB6600, the relay and each control unplug and lift out on their own: every lead ends in a plug or a Wago lever, and its ties stay on the tray.

Taking it apart again:
- **An end closure:** push a flat screwdriver up into the slot behind its foot.
- **A grip's dowel pin:** drive it out from the fixed jaw's outer face, through the 2 mm hole.
- **The head cap** holds nothing: to reach the DS2 Addon, undo its two M5 and lift it off.
- **The Wago holder** comes out only after the jack block.
- **The motor turret** comes off before either right-hand lid does.

## Wiring

This is for the **MaD Edge v0.3** board. The connector names below are the board's own: the reference, then the silkscreen text in brackets. Two of the silkscreen names are swapped on the board (J14 and J16), so wire by reference.

### Power

```
brick 24 V ── jack ───┬── F1 (T3.15A) ── K1 11─14 ── 2.2 Ω 3 W ── TB6600 V+      motor branch
                      │
                      └── rocker ── F2 (T2A) ──┬── Edge J2 (Main_Power)            logic branch, node SW
                                               ├── K1 coil chain
                                               └── 5 V DC-DC  ──┬── J21.1 (SC_5V)
                                                                └── J25.1 (VIN, the encoder)
```

- **Brick:** Mean Well GST60A24-P1J, 60 W, its 5.5 × 2.1 mm barrel plug into a Same Sky PJ-005A jack in the jack block inside the rear-right bay: centre pin +24 V, sleeve 0 V, the break lug unwired. Hold the lugs while tightening its nut. The machine draws about 15 W. A 60 W limited-power brick means a chafed wire cannot draw 8 A.
- **F1** protects the motor branch. **F2** protects everything thin: the Edge, the coil chain, the DC-DC.
- **The 2.2 Ω resistor** limits the charge current into the TB6600's capacitor each time K1 closes. Without it the relay sees 70–150 A on every RESET and its contacts can weld.
- **Wire:** 0.75 mm² on the motor branch and on the rocker's two leads (they are ahead of F2); 0.34 mm² on the logic feeds behind F2; 0.25 mm² (24 AWG, thin insulation) on every signal.
- **Junction X1** is eight Wago 221-413 in the holder in the rear-right bay: two carry SW (F2, the Edge feed, the DC-DC feed, the E-stop's NC), three carry 0 V (jack, K1 A2, Edge, DC-DC, frame bond) and three are the relay chain's joints N1, N2 and N3. Every core has a lever of its own, and every device lead ends in a lever or a plug, so each device lifts out alone.
- **Frame bond:** one M5 with a serrated washer and a ring lug into the cross beam, in the rear-left tray, to 0 V. It is the only connection between the frame and 0 V.

### The relay chain

This is the machine's real protection. It does not depend on the firmware.

```
SW ── E-stop NC ──N1── upper ESD switch (C─NC) ──N2── lower ESD switch (C─NC) ──N3──┬── RESET (NO) ──┬── K1 A1      A2 ── 0 V
                                                                                   └── K1 21─24 ────┘
```

- K1's first contact (11–14) switches the TB6600's V+. No switch carries motor current.
- K1's second contact (21–24) holds it in. Only the blue RESET re-arms it, so releasing the E-stop never re-powers the motor.
- N1, N2 and N3 are Wagos in X1. RESET's other core and the 24–A1 link land on K1 A1.

### What the firmware senses

Every input on J11–J18 is a current loop into an optocoupler: pin 2 is +, pin 1 is −, pin 3 is the shield. **The board does not power these loops.** A shorting plug passes no current and reads as open. Each loop takes the board's isolated 5 V from pin 1 of J5–J8 (`5V_IO`) and returns to pin 3 of J5–J8 (`GND_IO`). 24 V straight into a loop overheats its regulator.

| Function | Connector | P2 pin | Wire it like this | Current flows when | The firmware reads no current as |
|---|---|---|---|---|---|
| E-stop pressed | J13 (`ESDActive`) | P18 | J5.1 → E-stop **NO** contact → J13.2; J13.1 → J5.3 | the E-stop is pressed | healthy |
| Upper soft limit | J16 (silk says `Door`) | P19 | 5V_IO → upper soft switch C–NC → J16.2; J16.1 → GND_IO | the carriage is off the switch | at the upper limit |
| Lower soft limit | J15 (`ENDLower`) | P20 | 5V_IO → lower soft switch C–NC → J15.2; J15.1 → GND_IO | the carriage is off the switch | at the lower limit |
| Door | J14 (silk says `ENDUpper`) | P21 | a two-wire link: 5V_IO → J14.2; J14.1 → GND_IO | the link is fitted | door open |
| Motor power present | J17 (`GPI_3`) | P22 | TB6600 V+ → 2.2 kΩ 0.5 W → J17.2; J17.1 → 0 V | K1 is closed | motor power off |
| — | J11, J12 (`ESDUpper`, `ESDLower`) | P16, P17 | leave unwired | | healthy |

- The E-stop needs **1 NO + 1 NC** (McMaster-Carr 8382K265 comes with both). The NC contact is in the relay chain. The NO contact is the sense.
- A broken wire on a soft limit or the door reads as "at the limit" or "open". That is the safe way round.
- J17 is the one loop fed from 24 V, which is why it has the 2.2 kΩ resistor.
- Shields go to pin 3 of J11–J18 and pin 6 of J9 and J20. Terminate the force cable's shield at one end only: at J9.6. At the DS2 Addon, cut its drain wire back and sleeve it.

### The drive side

The Edge's step, direction and encoder circuits are isolated from the rest of the board, and nothing on the board powers them. One small isolated DC-DC module on the carrier in the rear-left bay does, in the carrier's rear pocket; the front pocket stays empty. It is fed from SW (after the rocker and F2, before K1), never from the TB6600's V+: an E-stop must not blind the encoder.

| Module | To | For |
|---|---|---|
| Mean Well SPBW03F-05, 24 → 5 V, isolated, regulated | J21.1 (`SC_5V`), through a soldered splice onto the TB6600's ENA+ core short of the housing (one contact takes one core), 0 V to J21.8 or J21.9 (`EN_GND`) | the step and direction line drivers and the encoder receiver |
| the same module, two more cores off its output pins | J25.1 (`VIN`), 0 V to J25.3 | the encoder's supply; the encoder's V+ comes from J25.2 |

- **SC_5V must be 4.75 to 5.25 V.** It feeds U24, an AM26LS31C, which is rated for no more. That is why the 5 V module is a regulated one: an unregulated module sits above 5.25 V at this light load. The SPBW03F-05's own worst case is 5.25 V, so it is measured twice: on the bench before it is wired (chapter [12. Electronics: the rear-left bay](#12-electronics-the-rear-left-bay)) and at J21 before the TB6600 is connected (chapter [18. First power](#18-first-power)).
- **The encoder runs on 5 V.** It is rated 5–24 V, so the module's 4.75–5.25 V is at the bottom of its range: its arrival check is that it counts cleanly on this rail. Its draw shares the module with SC_5V's; together they take under half its 3 W.
- **JP1** is the 3-pin header marked `TTL-SINK` beside J21. It always carries one shunt, and it picks what drives the enable line J21.7. **Fit it on pads 2–3 (SINK)** for the TB6600: J21.7 is then Q1's open collector. On pads 1–2 (TTL) J21.7 is IC14's own 5 V output, which is specified at 4 mA (15 mA absolute maximum); a TB6600's enable input is an optocoupler that usually takes about 10 mA (measure yours).
- **TB6600 signal terminals:**

  | Terminal | From |
  |---|---|
  | PUL+ / PUL− | J21.2 / J21.3 |
  | DIR+ / DIR− | J21.5 / J21.4 |
  | ENA+ | J21.1 (`SC_5V`), the 5 V module's feed spliced onto it |
  | ENA− | J21.7 |

  `EN_GND` (J21.8, J21.9) goes to no TB6600 terminal: it is the 5 V module's 0 V. If you keep JP1 on pads 1–2 instead, wire ENA+ from J21.7 and ENA− from J21.8.
- **Enable polarity:** a TB6600 is off while its enable input carries current. On the bench the drive held off with the firmware's enable pin high and moved with it low. Set **Drive Enable Active Low** in the machine profile, as the bench card has it. This is the same for either JP1 position.
- **Encoder (E38S6G5-600B-G24N, open collector, A and B only):** A to J20.1, B to J20.3, its 0 V to J20.5. Fit shunts on JP2, JP3 and JP6. Its outputs must not swing above 5 V.
- **Force:** the DS2 Addon to J9 (`Force`). **J19** stays unplugged: nothing on the machine uses it.

### The two USB ports

| Socket | Inside | What it is for |
|---|---|---|
| **CTRL** (upper, USB-C) | the Adafruit 5335 CP2102N adapter's own socket → its pads → J4 | The control app. Opening it does not reset the machine |
| **PROG** (lower, Micro-B) | the Parallax Prop Plug's own socket → its 4-way socket → J1 (`Debug`) | Flashing. Opening it resets the P2 |

Both adapters lie flat in a printed block inside the rear-left bay, each in its own pocket with its socket in the block's plate, facing −X, so no panel lead is needed. Each USB cable comes in through a window in the rear wall the size of its device plug, is plugged in, lies along the wall and is tied on a saddle at its mouth. J4 lead: the adapter's **3V** pad to J4.1, the adapter's RX from J4.2, its TX to J4.3, GND to J4.6. Do not use the adapter's 5 V pad for J4.1. The two adapters have different USB ids (10C4:EA60 and 0403:6015), which is how the app tells the ports apart.

### The harness

![the harness](out/08_harness.png)

In this picture the lids (with the hood and the grommet that stand in them) and the cover strips are off, and the covers are glass. Signal runs are blue, the motor's are red, logic green, and the three cables outside violet. In every other render the cables are black, as they will be.

Every cable is a named run: its two ends, its connectors, its wire, its route and its length. The model builds each one as a solid of the cable's real diameter along that route, so `test_harness.py` checks it for clashes, bends and strain relief like any other part. The full table, with every tie point a run passes, is in [docs/harness.md](docs/harness.md); `harness.py` writes it.

<!-- harness:begin -->
| Run | What | From | To | Connectors | Wire | Cut (mm) | Route | Held at |
|---|---|---|---|---|---|---|---|---|
| W1 | Motor phases | the motor's own lead, in the JST PH 6-way socket under its rear end | TB6600 A+ A- B+ B- | the lead's JST PH 6-way plug at the motor (its far-end plug cut off); ferrules at the driver | the motor's own 4 leads (1.4 mm), twisted as two pairs | 330 | the motor's own 500 mm lead, used as it comes and trimmed at the driver: out of its plug under the motor's rear end, back to the lead arm, down through the grommet in the right-rear lid's slot under the turret, east on the X beam under the lid, in through the rear-right notch onto its bridge, west along the wall at its height to over the upright saddle just east of the driver's motor block, down through it, and each lead across to its terminal. With the driver's signal block at the east end its motor block is 21 mm further west: the lead goes on along the wall over the first upright saddle to the second | signal west: MOTOR-ARM, TB-RR-Sa, RR-S1; signal east: MOTOR-ARM, TB-RR-Sa, RR-S2 |
| W2 | Encoder | encoder's cable gland | Edge J20 (A .1, B .3, 0 V .5), J25.2 (+V) | the encoder's own cord, uncut; Micro-Fit 2x5 receptacle at J20, 2.54 mm 1x3 housing at J25; Micro-Fit contacts Molex 43030-0010 (26-30 AWG) | the encoder's own shielded cord, 5 mm (7 mm at the largest), uncut; shield: drain to J20.6 only; cut back and sleeved at the encoder's gland | 1010 | the encoder's own cord, used as it comes and trimmed at the Edge: held by the encoder's own rigid gland, which is set 56 degrees up toward the pod's rear-top corner (the cord's lay is sized for the gland set within 5 degrees of that, 51 to 61, wherever along the body its maker put the gland), bending from the gland's tip, kept there by a tie round the rung it passes of the ladder in the encoder plate's finger, through that corner, along under the pod's roof, down at 62 degrees beside the column and out through the pod's rear notch, round the column's rear edge inside the cable cover, down the back slot under its strip, forward in the cavity to lie in front of the force cable, out of the mouth on it under the hood, diving with it under the rear lids, over the rear bracket's cut leg and its screw and under the runs that cross the spoke, through the rear-left wall's low notch onto the fin RL-Q on the force cable, where the jacket ends; the cores go on over the force cable and straight down into J20 and J25 | ENC-GLAND, ENC-FINGER, RL-Q |
| W3 | Load cell leads | load cell's potted lead exit, at its fixed end | DS2 Addon J2 (VDDA, VSS, A0, A1) | the cell's own leads, trimmed at J2; 2.54 mm 1x4 crimp housing | the load cell's own 4 leads (1 mm), 2.5 mm together | 130 | forward beside the cell's sleeve inside the saddle, across the lead clamp, up behind the saddle's +X cheek to the tie on the carrier's front wall, over and down into J2 | SAD-C, DS2-J2 |
| W4 | Force link | DS2 Addon J1 (3V3, GND, RX, TX) | Edge J9 (IFG_5V .1, RX .2, TX .4, GND .5) | 2.54 mm 1x5 crimp housing; Micro-Fit 2x3 receptacle 43025-0600; Micro-Fit contacts Molex 43030-0010 (26-30 AWG) | 6 x 28 AWG foil-shielded mini cable, 3.25 mm; shield: drain to J9.6 only; cut back and sleeved at the DS2 Addon | 1150 | along the carrier's fin, over the arm's rear end, down inside the cable cover past the tie on the top plate's tab, down the back slot under its -X hook, round behind the encoder's cord and down the back of the cavity, out of the mouth under the cord, diving with it under the rear lids onto RL-Q, then an S across the rear-left bay to the saddle between J9 and J19; the cores turn back under that saddle into J9 | DS2-J1, DS2-S, DS2-R, TP-T, RL-Q, RL-S1 |
| W5a | Lower ESD switch | Omron SS-01GL2 C and NC tabs | junction X1 (Wago 221-413): N3, N2 | soldered and heat-shrunk; Wago levers | 2 x 0.25 mm2 hook-up wire (1.3 mm), twisted; colours, in the To column's order: green, black | 1420 | round the hood onto the bracket's saddle, straight in behind the slot's hooks inside the bracket, up the front lane, one turn, down the rear lane, out through the mouth over the corner bracket's leg and down the left-rear lid's cut-out, west on the top ballast, in through the rear-left notch onto its bridge, east along the wall, up across the rear-left bay's corner to the y 40 notches, over the spoke at their back just under the lid, over the two signal cables, north along the rear-right bay's wall over the driver, down to the jack's height and in onto the saddle south of the jack, past the jack through the saddle north of it, east and down past the Wago holder's end onto its shelf | ES-ESD-LO, TB-RL-Sa, RR-J2, RR-J1, WAG-1, WAG-2, WAG-3 |
| W5b | Lower soft limit switch | Omron SS-01GL2 C and NC tabs | Edge J15.2 (sense), J7.1 (5V_IO) | soldered and heat-shrunk; Micro-Fit 1x3 receptacle 43645-0300 at J15 (pin 3 empty), 2x2 receptacle 43025-0400 at J7 (W11h's housing); Micro-Fit contacts Molex 43030-0007 (20-24 AWG) | 2 x 0.25 mm2 hook-up wire (1.3 mm), twisted; colours, in the To column's order: white, red | 1300 | as W5a to the rear-left bay, round its corner, north along the spoke-side wall over the two signal cables to the saddle beside J13..J16; the 5V_IO core on round the next corner to the saddle beside J7 on the rear wall | ES-SOFT-LO, TB-RL-Sa, TB-RL-E2, RL-E3, TB-RL-E5, TB-RL-E6, RL-N1 |
| W5c | Upper soft limit switch | Omron SS-01GL2 C and NC tabs | Edge J16.2 (sense), J6.1 (5V_IO) | soldered and heat-shrunk; Micro-Fit 1x3 receptacle 43645-0300 at J16 (pin 3 empty), 2x2 receptacle 43025-0400 at J6 (W11h's housing); Micro-Fit contacts Molex 43030-0007 (20-24 AWG) | 2 x 0.25 mm2 hook-up wire (1.3 mm), twisted; colours, in the To column's order: white, red | 1310 | down the slot's rear lane with a fold under the upper brackets, then as W5b; its 5V_IO core to the saddle beside J6 | ES-SOFT-HI, TB-RL-Sa, TB-RL-E2, RL-E3, TB-RL-E5, TB-RL-E6, RL-N1, RL-N2 |
| W5d | Upper ESD switch | Omron SS-01GL2 C and NC tabs | junction X1 (Wago 221-413): N1, N2 | soldered and heat-shrunk; Wago levers | 2 x 0.25 mm2 hook-up wire (1.3 mm), twisted; colours, in the To column's order: green, black | 1420 | down the slot with a fold under the upper brackets and a crossing to the rear lane, then as W5a | ES-ESD-HI, TB-RL-Sa, RR-J2, RR-J1, WAG-1, WAG-2, WAG-3 |
| W6a | E-stop NC (relay chain) | E-stop's NC contact block | junction X1 (Wago 221-413): SW, N1 | screw terminals with ferrules; Wago levers | 2 x 0.25 mm2 hook-up wire (1.3 mm), twisted; colours, in the To column's order: green, black | 530 | floor saddles behind the E-stop and by the notch, over the X beam, west along the rear-right bay's wall, north along its spoke-side wall at the bridges' height over the driver, down onto the saddle south of the jack and past the jack through the saddle north of it; the SW core from there into X1, the N1 core on east and down past the Wago holder's end onto its shelf | FR-F1, FR-F2, TB-FR-a, TB-RR-Sa, RR-S3, TB-RR-W2, RR-J2, RR-J1, WAG-1 |
| W6b | E-stop NO (firmware sense) | E-stop's NO contact block | Edge J13.2 (sense), J5.1 (5V_IO) | screw terminals with ferrules; Micro-Fit 1x3 receptacle 43645-0300 at J13 (pin 3 empty), 2x2 receptacle 43025-0400 at J5 (W11h's housing); Micro-Fit contacts Molex 43030-0007 (20-24 AWG) | 2 x 0.25 mm2 hook-up wire (1.3 mm), twisted; colours, in the To column's order: white, red | 620 | with W6a to the rear-right bay's spoke-side wall, on north at the bridges' height, over the spoke at y 140; the sense core down to the bridge beside J13, the 5V_IO core on from the notch along the rear wall to the saddle beside J5 | FR-F1, FR-F2, TB-FR-a, TB-RR-Sa, RR-S3, TB-RR-W2, TB-RR-W5, TB-RL-E5, RL-N1, RL-N2, RL-N3 |
| W7 | RESET (NO) | RESET's contact block | junction X1 (Wago 221-413): N3; K1 A1 | screw terminals with ferrules; a Wago lever, and K1's screw terminal with a ferrule | 2 x 0.25 mm2 hook-up wire (1.3 mm), twisted; colours, in the To column's order: green, black | 690 | floor saddles behind RESET and by the notch, over the X beam onto the rear-left bay's bridge, east along the wall, up across the rear-left bay's corner to the y 40 notches, over the spoke at their back just under the lid, over the two signal cables, north along the rear-right bay's wall over the driver, down to the jack's height and in onto the saddle south of the jack, past the jack through the saddle north of it, east and down past the Wago holder's end onto its shelf; the A1 core on along the shelf and up to the rear wall's saddle behind K1 | FL-F1, FL-F2, TB-FL-a, TB-RL-Sa, RR-J2, RR-J1, WAG-1, WAG-2, WAG-3, RR-N3 |
| W8 | Power rocker (ahead of F2) | rocker's two 4.8 mm tabs | the 24 V jack's + lug; F2 (rear terminal) | 4.8 mm receptacles; a solder lug and a ferrule | 2 x 0.75 mm2 hook-up wire (2.3 mm), twisted | 640 | the two saddles on the front-left bay's outer wall, across the bay up to the notch's level, over the X beam, east along the rear-left bay's wall above its saddles (too stiff to dip to the bridges under the notches), up across the rear-left bay's corner to the y 40 notches, over the spoke at their back just under the lid, over the two signal cables, north along the rear-right bay's wall over the driver, down to the jack's height and in onto the saddle south of the jack; one core from there on one forming bend into the jack's + lug, the other on past the jack through the saddle north of it, down onto the Wago holder's shelf and along it to the rear wall's saddle by the fuses, east along the rear wall, a quarter turn south onto the post north of F2, and into F2 | FL-W1, FL-W2, RR-J2, RR-J1, WAG-1, WAG-2, WAG-3, RR-N2, RR-P1 |
| W10 | Step, direction, enable | Edge J21 (PUL+ .2, PUL- .3, DIR- .4, DIR+ .5, ENA .7, SC_5V .1) | TB6600 PUL+ PUL- DIR+ DIR- ENA+ ENA- | Micro-Fit 2x5 receptacle, its SC_5V core taking W11g's 5 V in a soldered splice under heat-shrink short of J21; ferrules; Micro-Fit contacts Molex 43030-0007 (20-24 AWG) | 6 x 0.25 mm2 hook-up wire (1.3 mm), twisted in pairs; colours, in the To column's order: red, black, green, white, red, white | 470 | north along the rear-left bay's spoke-side wall over the two signal cables to the bridge beside J13..J16, over the spoke at y 140 with the motor-power sense pair, south along the rear-right bay's wall at the bridges' height and down the bay's corner onto the floor saddle in front of the driver's signal terminals. With the driver's signal block at the east end, on east along that lane through the first saddle to the second | signal west: TB-RL-E2, RL-E3, TB-RL-E5, TB-RR-W5, TB-RR-W2, RR-F1; signal east: TB-RL-E2, RL-E3, TB-RL-E5, TB-RR-W5, TB-RR-W2, RR-F1, RR-G1 |
| W11a | 24 V in | the 24 V jack's lugs (pin 1 +, pin 2 0 V) | F1 (rear terminal); junction X1 (Wago 221-413): 0 V; TB6600 GND | solder lugs under heat-shrink; ferrules; a Wago lever | 1 x 0.75 mm2 hook-up wire (2.3 mm) | 580 | three cores, each off the jack's lugs on one forming bend onto a saddle on the spoke-side wall beside it. The + core and X1's 0 V north through the saddle north of the jack, down past the Wago holder's end onto its shelf and east: the + core on to the rear wall's saddle by the fuses and into F1, the 0 V into its Wago. The driver's 0 V south through the saddle south of the jack, up to the bridge by the y 40 notch, down the bay's corner and east along the floor saddles in front of the driver to the one west of its power block. With the driver's signal block at the east end its power block is by that corner: the 0 V is formed off the bridge into it | signal west: RR-J1, RR-J2, WAG-1, WAG-2, WAG-3, RR-N2, TB-RR-W2, RR-F1, RR-F2; signal east: RR-J1, RR-J2, WAG-1, WAG-2, WAG-3, RR-N2, TB-RR-W2 |
| W11b | Motor branch | F1 (front terminal) | K1 11; K1 14 to the inrush resistor; resistor to TB6600 VCC | ferrules; the resistor's leads in butt splices under heat-shrink | 1 x 0.75 mm2 hook-up wire (2.3 mm) | 250 | three short pieces: F1 to K1 by the saddle on the outer wall in front of the fuses; K1 to the resistor by the floor saddle under it; from the resistor (held by its own tie arch) west to the floor saddle east of the driver's power block. With the driver's signal block at the east end, on west along that lane through two more saddles to the one east of the power block there | signal west: RR-E1, RR-F6, RR-R, RR-F3; signal east: RR-E1, RR-F6, RR-R, RR-F3, RR-F2, RR-G3 |
| W11c | Logic wiring in the rear-right bay | F2 (front terminal); K1 21; K1 A2 | junction X1 (Wago 221-413): SW, N3, 0 V; and X1's three links | ferrules; Wago levers | 1 x 0.34 mm2 hook-up wire (1.6 mm) | 850 | six single cores. F2 and K1 21 by the outer wall's saddle and the floor saddle in the aisle between the TB6600 and K1, north over the DIN rail, up past the end of the Wago holder and west along its shelf; K1 A2 from the rear wall's saddle behind K1 down onto the shelf; and the links SW a to SW b, 0 V a to 0 V c and 0 V a to 0 V b, each tied on the shelf between its two Wagos (the link from K1 24 to A1 lies along K1's side: it is not drawn) | RR-E1, RR-F8, RR-N3, WAG-3, WAG-2, WAG-1 |
| W11d | 24 V logic feed to the Edge | junction X1 (Wago 221-413): SW, 0 V | Edge J2 (.1 SW, .2 0 V) | Wago levers; Molex SL 2-way housing | 2 x 0.34 mm2 hook-up wire (1.6 mm), twisted | 410 | along the shelf, west and up past the Wago holder's end, south through the two saddles either side of the jack and along the spoke-side wall over the driver with the runs that come to X1, through the y 40 notches over the signal cables, down across the rear-left bay's corner to the saddle between J9 and J19 | WAG-3, WAG-2, WAG-1, RR-J1, RR-J2, RL-S1 |
| W11e | 24 V logic feed to the DC-DC | junction X1 (Wago 221-413): SW, 0 V | the DC-DC's input pins (2 +Vin, 1 -Vin) | Wago levers; soldered under heat-shrink | 2 x 0.34 mm2 hook-up wire (1.6 mm), twisted | 550 | with W11d to the y 40 notches, north along the rear-left bay's spoke-side wall over the signal cables on the fin, round the corner and west along the rear wall, up under the lid's screw boss to the saddle beside the carrier, and down onto the DC-DC's pins | WAG-3, WAG-2, WAG-1, RR-J1, RR-J2, RL-E3, TB-RL-E5, TB-RL-E6, RL-N1, RL-N2, RL-N3, RL-N4 |
| W11f | Motor-power sense | TB6600 VCC (through 2.2 kohm in heat-shrink) and GND | Edge J17 (.2, .1) | ferrules; Micro-Fit 1x3 receptacle 43645-0300 (pin 3 empty); Micro-Fit contacts Molex 43030-0007 (20-24 AWG) | 2 x 0.25 mm2 hook-up wire (1.3 mm), twisted; colours, in the To column's order: red, black | 390 | west along the floor saddles in front of the driver, up the bay's corner to the spoke-side wall, north, over the spoke at y 140 to the bridge beside J17. With the driver's signal block at the east end, formed off the bridge in the bay's corner into the power block there, as the driver's 0 V is | signal west: RR-F2, RR-F1, TB-RR-W2, TB-RR-W5, TB-RL-E5; signal east: TB-RR-W2, TB-RR-W5, TB-RL-E5 |
| W11g | Drive-side 5 V and the encoder's 5 V | the DC-DC's output pins (6 +Vout, 7 -Vout), two cores on each | Edge J21.1 (through W10's SC_5V core) and .8; J25.1 and .3 | soldered under heat-shrink at the module; the J21 5 V core in a soldered splice under heat-shrink onto W10's SC_5V core short of J21; crimped into the J21 and J25 housings; Micro-Fit contacts Molex 43030-0007 (20-24 AWG) | 4 x 0.25 mm2 hook-up wire (1.3 mm), twisted in pairs; colours, in the To column's order: red, black, green, white | 320 | four cores off the DC-DC's pins onto the saddle beside the carrier; east along the rear wall, round the corner, south along the spoke-side wall over the two signal cables to the bridge beside J21, where one pair goes into J21 and the other into J25 | RL-N4, RL-N3, RL-N2, RL-N1, TB-RL-E6, TB-RL-E5, RL-E3, TB-RL-E2 |
| W11h | Loop links on the Edge | Edge J5.3, J6.3, J7.3 (GND_IO); J8.1 and .3 | Edge J13.1, J16.1, J15.1; J14.2 and .1 (door link) | Micro-Fit 2x2 receptacles 43025-0400 at J5, J6, J7 (shared with W6b, W5c, W5b) and J8; 1x3 receptacles 43645-0300 at J13, J16, J15 (shared with W6b, W5c, W5b) and J14 (pin 3 empty); Micro-Fit contacts Molex 43030-0007 (20-24 AWG) | 5 x 0.25 mm2 hook-up wire (1.3 mm), twisted; colours, in the To column's order: black, green, white, red, white | 200 | a core from each of J5, J6 and J7 and two from J8 join along the rear wall's saddles, go round the corner to the bridge beside J13..J16; J16's core on to the next saddle south | RL-N3, RL-N2, RL-N1, TB-RL-E6, TB-RL-E5, RL-E3 |
| W12b | CTRL adapter to the Edge | CP2102N Friend's pads (3V, RX, TX, GND) | Edge J4 (.1 3V3, .2 TX, .3 RX, .6 GND) | soldered to the pads under heat-shrink; Micro-Fit 2x3 receptacle 43025-0600; Micro-Fit contacts Molex 43030-0007 (20-24 AWG) | 4 x 0.25 mm2 hook-up wire (1.3 mm), twisted in pairs; colours, in the To column's order: red, green, white, black | 240 | out of the usb_block's +X end onto the bridge beside J13..J16, north round the bay's corner onto the rear wall's first saddle, across the bay past the block's north face and under its arm, onto the post north of J4 heading north, and back under into J4 | TB-RL-E5, TB-RL-E6, RL-N1, RL-P2 |
| W12d | PROG ribbon to the Edge | Prop Plug's 4-way socket | Edge J1 (the Prop Plug's four ways) | the ribbon's male pins in the Prop Plug's socket; Harwin M20-1060400 housing with M20-1160042 contacts at J1 | 4 ways of 28 AWG male/male jumper ribbon (1 mm) | 280 | out of the usb_block's +X end onto the bridge beside J13..J16, south along the spoke-side wall over the two signal cables on the fin to the bridge beside J21, down across the bay's corner onto the saddle between J9 and J19, and back under it into J1 | TB-RL-E5, RL-E3, TB-RL-E2, RL-S1 |
| W13 | Frame bond | M5 ring lug on the X beam's rear slot | junction X1 (Wago 221-413): 0 V | ring lug under a serrated washer; a Wago lever | 1 x 0.75 mm2 hook-up wire (2.3 mm); colours, in the To column's order: green/yellow | 430 | from the saddle beside the lug east along the rear-left bay's wall, low, through the saddle between J9 and J19, up across the rear-left bay's corner to the y 40 notches, over the spoke at their back just under the lid, over the two signal cables, north along the rear-right bay's wall over the driver, down to the jack's height and in onto the saddle south of the jack, past the jack through the saddle north of it, east and down past the Wago holder's end onto its shelf | RL-S2, RL-S1, RR-J2, RR-J1, WAG-1, WAG-2 |
| W14a | 24 V lead (outside) | the 24 V jack, in the jack_block's fin in the rear-right bay | the brick | the brick's 5.5 x 2.1 mm barrel plug | the 24 V brick's own lead, 5.5 mm | 140 | the brick's own lead, as it comes: plugged in along the rear wall inside the rear-right bay, a turn toward the wall, tied on the mouth saddle and down into the notch in the rear wall, and away | RR-M1 |
| W14b | CTRL USB cable (outside) | CTRL socket, in the usb_block's plate | the PC | USB-C plug | a USB cable, 4 mm | 110 | threaded in through its window in the rear wall, plugged in along the wall inside the rear-left bay, a turn toward the wall, tied on the mouth saddle and out through the window, and away | RL-M1 |
| W14c | PROG USB cable (outside) | PROG socket, in the usb_block's plate | the PC | Micro-B plug | a USB cable, 4 mm | 110 | as W14b, under it, through the window west of it | RL-M2 |
<!-- harness:end -->

**The rules the routes follow.** They are requirements 63 to 70. `test_harness.py` holds the model to them, with no list of exceptions.

- **Strain relief at every end.** Every connector, terminal and solder joint has a tie saddle, a tie window, a printed clamp or a panel flange within 40 mm in a straight line, and no more than 80 mm of cable between that tie and the end. In the model the farthest tie is 38.2 mm away (the encoder's cord at J25) and the longest free end is 57.5 mm (the Prop Plug's ribbon at J1). A pull loads that anchor, never a plug, a switch tab, the load cell's leads or a board.
- **Held along the way.** Between its ends a cable lies in a column slot under its strip, in the cross's channel under a lid, in a printed groove, or in ties no more than 120 mm apart. Nothing hangs loose in a bay.
- **Nothing on a lid or cover.** Every anchor is on a tray, a bracket, a plate, the Wago holder or the saddle. Every lid and cover comes off without cutting a tie or pulling a plug.
- **One tie saddle.** A bar 3 mm wide with a 6 × 4 mm window under it, printed with the part: a 2.5 mm tie goes through the window and round bar and cable. The cable always runs along the bar, and the bar of a run's last saddle points at its terminal. Where a cable crosses a wall or lies on a plate, the same window is cut 2 mm in from the edge.
- **Bends.** A jacketed cable bends no tighter than 6 × its diameter; the shielded force cable 10 × (33 mm); a device's own cable 6 × its largest diameter, except the encoder's cord: it is fixed to the frame from end to end and never flexes in use, so it bends at 4 × its largest diameter (28 mm). A group of unsleeved cores laid together bends, on its centre line, at 6 × one core's diameter plus half the group's width, so the inside core still has 6 × its own. Between its last tie and its terminal a core is formed by hand, once, at 3 × its diameter or more ([docs/harness.md](docs/harness.md) gives the source and every wire's radii). No kinks: every piece of a cable meets the next tangent.
- **No cable through another.** Runs that share a tie lie together as one bundle between their shared ties. Everywhere else one run is lifted over the other where they cross, and no cable touches a screw, a nut or a T-nut.
- **Quiet signals.** The load-cell, force and encoder runs keep 30 mm from the motor run and the motor's 24 V branch, or cross them at right angles. They own the head, the column's back slot and the rear-left bay; the motor run owns the turret and the rear-right bay.
- **Clear of the mechanism.** No run comes within 5 mm of the belt, a pulley, the carriage's swept volume or the fin. The load cell's own leads are clamped on its fixed end, beside the saddle's pad, with a slack turn before the clamp.
- **Leaving the machine.** The 24 V lead and both USB cables are plugged in inside the rear bays, lie along the rear wall, turn at 6 × their largest diameter or wider and are tied on a saddle at their mouth in the rear wall before they leave. Cutting that one tie frees a cable.
- **Marking.** Put a white heat-shrink flag with the run's ID on each end, 20 mm from its last tie.

**A device's own cable is used as it comes.** The encoder's cord, the motor's lead, the load cell's leads and the brick's lead run from the device to their terminal uncut, never spliced, and are trimmed at the far end only. Each is modelled at its nominal and its largest diameter (the encoder's cord 5 and 7 mm), and every way it passes takes the largest. The encoder's cord runs uncut from the encoder down the back slot to J20 and J25: buy an encoder whose cord is at least as long as its cut length in the table.

**Laying it.**
- **Bridges under the wall notches.** A bridge stands 8 mm under a notch, at the quarter point a run comes to: nine of the sixteen have one. A cable lies along the bar and leaves through the notch's far half, so each bridge serves the cables that come along the wall from its own side of the notch.
- **The bundle to junction X1.** Everything bound for X1 from the left-hand bays (the two ESD switch leads, RESET, the rocker pair, the frame bond, and the two logic feeds coming back) is one bundle from the y 40 notches on. It crosses the rear spoke at the back of the y 40 notches just under the lid, above the two signal cables, and runs north along the rear-right bay's spoke-side wall over the driver. It comes down only to the jack's height: onto the saddle south of the 24 V jack, past the jack through the saddle north of it, then east and down past the Wago holder's end onto its shelf. Nothing goes down the wall beside the driver: its end stands 2.5 mm off that wall.
- **Junction X1.** Cells count from the −X end, front row first: SW, 0 V, SW, N1, 0 V, N3, N2, 0 V. Each core is tied in the shelf slot beside its Wago's column and goes down into a lever of its own; three short links along the shelf join the two SW cells and the three 0 V cells. [docs/harness.md](docs/harness.md) lists every port.
- **The E-stop's two pairs** go together over the X beam and along the rear-right bay's wall to the bridge by the y 40 notch. There the relay-chain pair goes north over the driver at the bridges' height and down onto the saddle south of the jack, and the sense pair on to the y 140 notch; its 5V_IO core leaves the pair as it comes out of that notch and goes straight to the rear wall's saddles.
- **The rocker's 0.75 mm² pair** is too stiff to dip to a bridge. It is tied twice on the front-left bay's outer wall: the second saddle stands at z 15, as high as the pair's bend lets it rise from the first, not at the notch's level. From there to the notch it has 78 mm without a tie, and it lies above the saddles on to the rear-right bay.
- **Motor leads.** From the lead arm plumb down through the grommet in the deck, east on the cross beam under the lid, in over the notch bridge, straight down the wall through the upright saddle, then each lead across to its terminal. They do not go down to the floor.
- **Encoder cord in the head.** The cord leaves the encoder through a rigid brass gland and cannot bend before the gland's tip. Two kinds of this encoder are sold: the gland short and near the body's rear end, or long and mid-body; the face holes stand anywhere round from it. One set of prints takes both. The encoder is clamped to its plate at any angle (the clamp ring) and turned until the gland points at the notch in the plate's top edge: up and back, 56° above level, at the pod's rear-top corner, within 5° either side by eye. From the gland's tip the cord turns on R28 into the duct along the pod's rear-top corner, and comes down at 62° behind the idler bracket, through the notch in the pod's rear rim, round the column's rear +X edge inside the cable cover, where the cover's +X wall bulges out round it, and into the middle of the back slot. The gland holds the cord's end; the pod, its corner duct and the cable cover close round the rest: that stretch is a covered way, not a tie. The plate's finger is a ladder of three rungs beside the cord: one 100 mm tie round the rung the cord passes and round the cord is a keeper, so a pull stops at the plate. The cord is cut for the gland furthest from the plate.
- **Force cable and encoder cord at the foot.** The force cable comes down under the −X hook, goes round behind the cord high in the back slot's cavity and down the back of it against the hub; the cord steps forward to lie on it. They leave the mouth one over the other on one bend (the cord inside, at R28), dive at 30° under the rear lids over the rear bracket's cut leg and its screw's head and under the runs that cross the spoke, and make one quarter turn onto the fin in the rear-left tray's low notch: the force cable on the fin, the cord on top of it, one tie round both. The hood goes over them last. The back strip stops 7.6 mm over the deck, so the hood is about 15 × 16 × 9 mm.
- **Feed to J2 and force cable** share the saddle on the rear-left bay's X-beam-side wall, between J9 and J19. The feed never goes down to the floor strip.
- **DC-DC.** All six of the module's wires are tied at the saddle on the rear wall beside the carrier and formed down onto its pins; the window in the carrier's tab holds nothing. Its 24 V feed goes with the Edge's feed to the y 40 notches, then north along the rear-left bay's spoke-side wall and west along the rear wall: keep it under the lid's screw boss until it is past it, then up to the saddle beside the carrier.
- **Switch leads at the column's foot.** Bring the four leads together behind the hooks 25 mm above the deck, lay them as two layers of four cores out through the mouth over the corner bracket's leg and down the lid's cut-out, and twist each pair from the ballast on.
- **Encoder cord at the fin.** Strip its jacket 7 mm past the fin; take the cores over the force cable, level, to above J20 and J25, and straight down. The force cable's cores turn back under their saddle into J9.
- **K1** is drawn with its coil terminals at the rear and its contacts at the front. Check yours: RESET's core and the logic cores follow that.
- **Host adapters.** W12b (soldered to the CP2102N's pads) and W12d (the jumper ribbon from the Prop Plug's socket) leave the host-port block at its +X end onto the bridge beside J13 to J16. W12b goes north onto the rear wall's first saddle, across the bay under the block's arm, onto the post north of J4 heading north and back under into J4; W12d goes south along the spoke-side wall to the saddle between J9 and J19 and back under it into J1.
- **The TB6600 either way round.** Its signal block (PUL, DIR, ENA) may be at either end of its terminal row. Look at the case's legend with the terminals facing you and the fins down, and tie the five runs to the driver on that order's saddles, as the harness table's last column gives them. **Signal on the left** (as drawn): W10 on RR-F1, the driver's 0 V and the sense pair on RR-F1 and RR-F2, the supply on RR-F3, the motor's leads down RR-S1. **Signal on the right:** W10 on through RR-F1 to RR-G1; the supply on west along its lane through RR-F3 and RR-F2 to RR-G3; the motor's leads on along the wall over RR-S1 and down RR-S2; the 0 V and the sense pair formed straight off the bridge in the bay's corner (TB-RR-W2) into the power block, which stands beside it. Each run is cut for the longer way.
- **The drive's signal bundle (W10)** goes north along the rear-left bay's spoke-side wall over the two signal cables, over the spoke at y 140 with the motor-power sense pair, and south along the rear-right bay's wall to the driver.
- **Outside.** With the rear lids off: the brick's plug goes into the jack along the rear-right bay's rear wall, its lead is tied on the jack block's saddle and drops into the notch; each USB cable's device plug threads in through its window in the rear-left wall, is plugged in and tied on its saddle. The lids close the notch and windows over them.

**What the model leaves to the bench.** These rest on parts that are envelopes, not measured models; each has a band in [Arrival checks](#arrival-checks), and no print waits for one.
- Two ends cannot be faced by their saddle and are reached over an arch, each within 40 mm of its tie: J8 (the Edge's corner screw needs its driver where the saddle would stand) and J9.
- K1's and the fuse holders' terminal heights are ranges their saddles reach whole; the hook-up wires are drawn at their standards' diameters and the brick's plug at up to 52 × 16 mm; the device cables are drawn at their largest as well as their nominal. No drawing gives the TB6600's terminal order, so the rear-right bay is laid for either (above).

## Setting it up

Once the machine is assembled and wired: the driver's current, the bench check, the belt's tension, and what the firmware leaves to the relay chain.

### TB6600 current

Set the driver to its **0.5 A (0.7 A peak)** row: S4, S5 and S6 all on, on the common case label. Read the table printed on your own driver.

- That stalls the belt at about 29 N. A 10 N test needs about 15 N at the belt (the test load, 2.3 N of carriage weight, about 1.5 N of friction, 0.4 N to accelerate): 2.0 times in hand at holding torque, 1.43 times if a microstepped motor pulls only 0.7 of that at speed. Never set it above the 1.0 A row.
- The motor sits inside the turret on a printed plate, so a cool motor matters more than spare torque. The estimate is a 42 °C case in a 25 °C room at this row, and over 50 °C at the 1.0 A row. After the first assembly hold the motor energised for 30 minutes with the turret on and measure its case: 50 °C or less.
- If it ever loses steps, go up one row and measure the case again.

### Bench check, before the first powered move

Chapter [18. First power](#18-first-power) is this check, one step for each thing to do and what to expect of it: it is run with the carriage at mid-travel and the lids and covers off, and each step has to pass before the next. The 5 V at J21.1 is measured before the TB6600's signal cores are landed: if it reads over 5.25 V the 5 V module is out of tolerance, and the driver must not be connected to it.

If the upper soft limit reads active when homing starts, the firmware sets its zero where the carriage stands. That is why J16 is unplugged and plugged back in before homing, not after.

### Belt tension

30 N in each span, which the back span shows as a pluck of about 48 Hz.

Chapter [6. Belt](#6-belt) sets it, with the motor plate's four M4 slack: the M3 tension screw's head sits on the motor plate's lug and its nut in the bracket's floor, so turning it clockwise pulls the plate down and tightens the belt, and 10% in pitch is 20% in tension. The carriage has to stand at least 30 mm above its lower limit, because lower than that it stands in the key's way. To tension the belt again on a finished machine, slide the turret off toward +X first (one M3 × 10 from the rear; no lid comes off), and slide it back on after the four M4 are tight.

The pitch rests on the belt's mass: 7.8 g/m drawn. The heaviest belt listed (10 g/m) plucked to the same 48 Hz pulls 38.5 N, which both brackets and the drive still take, so no belt has to be weighed. **Recalibrate the encoder's counts per mm with a dial indicator after every re-tension.**

### What the firmware does not do yet

Firmware PR [#376](https://github.com/RileyMcCarthy/MaD/pull/376) (travel limits, load-cell overload, latched emergency stops) is open. Until a firmware with it is flashed, **the relay chain is the protection**, and the list below is how to live with it.

- **It never stops on a soft limit**, in a jog or in a test. Every overrun ends at an ESD switch, which cuts motor power. To recover, push the carriage off the switch by hand and press RESET. No reboot is needed.
- **Its servo is tuned for 8192 counts/mm; this encoder gives 60.** A parked axis can sit 0.13 mm from its target, stall detection never trips, the scale is stored in whole counts/mm (steps of 1.7%), and below about 0.1 mm/s the crosshead moves in steps. A higher-resolution encoder in the same body would help; the firmware has to change too.
- **It does not stop on over-force.** The motor can push about 29 N at the specified 0.5 A row and 71 N at its rated current. A 2 kg cell is past its full scale at 29 N, so fit one only when the firmware faults on over-force.
- **It cannot tell that K1 has welded.** The inrush resistor makes that unlikely. If the E-stop is pressed and the motor still holds, stop and replace K1.

## Limit switches

Four switches, four brackets, one slot. From the bottom up: **lower ESD (E)**, **lower soft limit (S)**, **upper soft limit (S)**, **upper ESD (E)**. Each bracket has a key in the slot mouth and one M5 × 16 into a narrow roll-in T-nut. Its hood covers the switch's terminals and its lead; only the lever end shows.

- **What they do.** The carriage's fin trips the soft limit first (the firmware stops), then 8 mm later the ESD switch (the relay cuts motor power), then there are 4.8 mm of coast before anything touches. The fin pushes each roller aside and slides past, so an overrun cannot break a switch at any setting.
- **To move one:**
  1. Take off the cover-strip piece beside it.
  2. Loosen its one M5 through the hole in the hood's side (4 mm key).
  3. Slide it. The debossed arrowhead is where the roller trips.
  4. Tighten, and re-cut the strip piece.

  Moving one never moves another.
- **How close.** Push the two brackets of an end together until their pads meet: the soft limit then trips 8 mm before the ESD switch. That is the closest they go, and it is how they stand in the model. They cannot pass each other in the slot, so the ESD switch stays outboard of its soft limit.
- **How far.** Each slides over 562 mm of the slot; the two pairs keep 32 mm between them, room for a lead of each to turn round. Roller heights above the column's foot: lower ESD 67.6–629.8 mm, lower soft 75.6–637.8, upper soft 150.8–713.0, upper ESD 158.8–721.0. As drawn they stand at 146.4, 154.4, 711.6 and 719.6.
- **Leads.** Two 0.25 mm² cores each, soldered to C and NC and heat-shrunk, through the hood's corner, tied on the saddle behind the bracket's wall, then straight in through the slot's mouth inside the bracket's own end, 6 mm from the end that faces mid-travel. The lead is behind the slot's hooks before it leaves the bracket, and from there it lies in a lane beside the T-nuts. Between 823 and 848 mm of each lead lies between the solder tabs and the slot's foot (the soft limits' leads 823 to 833, the ESD switches' 838 to 848: their tie saddles stand at different places on the wall), so any bracket reaches anywhere. In the slot the lower pair goes up the front lane, turns once and comes down the rear lane; the upper soft lead folds in the rear lane; the upper ESD lead folds in the front lane and crosses to the rear lane under the lowest bracket. Each strip piece stops 1 mm short of a bracket and starts 1 mm past one, so none lies over a lead where it goes into the slot inside its bracket. To slide a bracket past another lead's turn, lift the turn out through the mouth and tuck it back.

## The load train, and how it stays in line

The sample, both grips and the load cell have to sit on one line. Each joint from the column to each grip is located by a feature, not by eye. One joint is adjustable and is set with a gauge. The full account, with every section's stress and the stiffness budget, is in [docs/loadtrain.md](docs/loadtrain.md); `test_loadtrain.py` checks it.

| Joint | What locates it |
|---|---|
| Rail on the column | The printed rail jig centres it, within ±0.13 mm |
| Carriage plate on the guide block | A lip down the block's −X side: push the plate against it. The lip bears only on the block's steel body |
| Arm on the column | The top plate: flat on both −X faces (X); its tab on the column's back face and its lip on the arm's rear end (Y) |
| Load cell in the saddle | Its two countersunk screws centre it |
| **Saddle on the arm** | **The one adjustable joint**: ±0.5 mm in X and Y, ±1° in yaw. Set with the alignment gauge |
| Upper grip on the cell | Shoulders that hug the cell's sides (12.9 on 12.7) and a stop on its end face |
| Lower grip on the carriage | Printed in one piece with the carriage plate |
| Loose jaws | Two steel rods 26 mm apart: a reamed bore on one, a slot on the other |

**Rail jig.** Chapter [4. Rail and carriage](#4-rail-and-carriage) sets the rail with it: the jig sits over the top, the middle and the bottom screw in turn with its back on the column's front face, pressed toward the same side each time, so the rail takes its line from the column, and a dial indicator on the carriage against the column's side face then reads 0.1 mm or less over the travel.

**Alignment gauge.** Chapter [9. Head](#9-head) sets the saddle with it, the saddle's two M5 snug, not tight, and the head cap not yet on: closed in both grips, the gauge sits on both fixed jaws and between both jaw blocks, and the saddle's screws are tightened while it does (the DS2 Addon and its carrier stay on). Its rails are filed to a sliding fit on the printed jaw blocks first, because its 0.1 mm a side is the whole of the 0.2 mm the grips may be out by.

The gauge is short enough that a carriage that runs past the soft limit to the hard stop crushes nothing.

### Strong enough, stiff enough

From [docs/loadtrain.md](docs/loadtrain.md), which slices every section out of the built solids. Requirements 36 to 47 are met in the model; 40 is checked by measurement. The margins that are thin are in bold.

| Question | Result |
|---|---|
| Clamp force 400 N: where does it go? | The two tie screws carry 89% (upper grip) and 91% (lower). The back wall between the knob nut and a tie screw sees 4.7 and 6.9 MPa, in its layers. Without the tie screws the printed U would see 23 MPa (upper) and, across the layers of the lower grip's neck, 11 MPa; with them it sees 2.5 and 0.96 |
| Clamp force 400 N: anything over 10 MPa? | No. Each knob bolt's square nut bears with its whole face on the floor of its trap: 6.2 MPa in both grips. The highest section is the lower grip's back wall, at 69% of the limit. **The lower grip's neck is near the 1 MPa it may see across its layers** (0.96 as printed, 0.72 by the FE on the solid section): print the carriage plate with at least 4 walls |
| Motor stall | 71 N at the belt at rated current, 29 N at the specified 0.5 A row (LDO-42STH40-1684AC) |
| A held 10 N (creep) | 0.77 MPa at most; the limit is 1 |
| Stiffness, jaw to jaw | **9.0–11.5 µm/N raw by height; the limit is 12.** The load cell is 3.1 of it, the guide block's tilt 2.9, the belt up to 2.7: bought parts. Calibration with a steel dummy at three heights takes it out, and the 2 µm/N after calibration is what results rest on |
| Does the carriage hold with power off? | Yes: 2.09 N against 2.36 N of motor detent, **11.5% in hand**, against an aim of 15%. Do not print the carriage plate solid. Measure your motor's detent if you can |
| Loose jaw | Its face can tilt 0.48° and turn 0.22° about the bolt; the limit is 0.5°. That holds only with the bore reamed to 3.1 mm on the 3 mm dowel pins |
| Joints that hold along a slot | The motor bracket (four M5) and the idler bracket (two M5) hold over six times the stall load; the arm's tie holds 2.1 times. The motor plate rests against its tension screw |
| Screws in plastic | None. Every screw ends in a T-nut, a steel nut or a bought part's own metal thread |

## The extrusion, as measured

The profile was measured from a photo of its end with a coin for scale: [docs/extrusion.md](docs/extrusion.md). It is a **light 4040**: hooked slot lips, hollow corner chambers, R4.5 outer corners, 1.38 kg/m. The model uses that section, so the renders, the weights and the screw lengths follow it.

**The photo was not taken square-on.** The camera was about 5° off, so nothing was measured on the raw image. It is squared up first from its four outer edges, and checked on features the correction did not use. What is left is a band for each dimension, not a number:

| Feature | Band | Model |
|---|---|---|
| Outside | 39.5–40.4 mm | 40.0 |
| Slot opening | 8.0–8.3 mm | 8.1 |
| Lip, face to the underside of the hooks | 4.5–4.75 mm | 4.6 |
| Cavity behind the hooks | 20.1–20.3 mm | 20.2 |
| Corner radius | 4.4–4.6 mm | 4.5 |

`test_fit.py` holds the model inside every band and checks the design at both ends of them: every screw takes its whole T-nut with the lip at 4.5 and at 4.75, a T-nut bears on both hooks with the widest opening, and every printed key (7.6 mm) has 0.2 mm a side in the narrowest. What follows for a builder:

- **Buy 40-series slot-8 hammer nuts** (McMaster-Carr 6000N212, 16 mm across once turned). The nut bears only on two hooks, each about 2.6 mm wide. A 2020 or slot-6 nut pulls through. The four limit-switch brackets are the exception: each takes a narrow roll-in nut with a spring leaf, 12 mm wide at most, because the switch leads lie in the slot beside it. A hammer-head nut turns to span the cavity and closes their way: under the lower three brackets as they are drawn, and under the upper ESD bracket once it is set lower than drawn. Every other M5 nut is a hammer nut. The rail's M3 nuts are 80/20 13179 drop-in nuts, drawn from the maker's table: each lies along the slot with its 8.0 mm neck in the mouth, its wings on the hooks and its V bottom clear of the webs. The neck is 8.0 against mouths of 8.0 to 8.3: if one binds in a face, that face's mouth is the narrow one.
- **The profile on the buy list is 80/20's 40-4040-LITE**, from Digi-Key. Its drawing gives a lip of 4.06 mm, corner chambers of 6.2 to 6.4 mm and walls of 1.5 to 1.7 mm: inside the extrusion's [arrival checks](#arrival-checks), whose bands the tests build at both ends (every screw into a slot at a lip of 3.9 and 4.8, the end closures' pegs in the smallest chamber and the thinnest wall). The printed parts stay drawn to the measured section.
- **A face is flat only within 15.5 mm of its centre line.** Everything that bears on or registers against an extrusion does so on that flat.
- **The middle of the profile was hidden by the coin.** Nothing locates on the centre bore. The end closures plug the four corner chambers instead.
- **The slot's depth.** The slot is seen open to 10.5 mm and assumed open to 12.2. No screw counts on the difference: every tip stays inside 10.5 mm (the corner brackets' 6 mm legs take M5 × 16). The arrival check holds another maker's section to 10.5 mm or more: see [Arrival checks](#arrival-checks).
- **Weigh a cut length.** The model weighs the measured section, 1.38 kg/m, near the light end of the extrusion's [arrival check](#arrival-checks) (1.35 and up): a lighter frame tips sooner, a heavier one later. 80/20 lists its 40-4040-LITE at 1.78 kg/m: with it the least tipping force is 17.1 N, and the machine weighs about 9.8 kg, over requirement 16's 9.5 kg (see [Tipping](#tipping)).

## Tipping

Force at the upper knob that tips the machine, from the model's masses (extrusion at the measured 1.38 kg/m):

| | +X | −X | +Y | −Y | Tip angle |
|---|---|---|---|---|---|
| With the ballast | 15.9 N | 16.3 N | 16.2 N | 16.0 N | 35.2° |
| Without it | 11.4 N | 13.1 N | 12.4 N | 12.1 N | 27.4° |

The requirement is 15.5 N and 30°. Each 0.1 kg/m of extrusion weight moves the minimum by about 0.3 N, so weigh the profile: below 1.35 kg/m it falls under 15.7 N. A heavier profile only raises it: at 80/20's listed 1.78 kg/m the minimum is 17.1 N at 34.3°, but the machine then weighs about 9.8 kg against requirement 16's 9.5.

## Bought-part models

These are real models. The rest are envelopes drawn from their makers' drawings; a dimension no maker gives is a range in `params.py` that the printed parts take whole.

| Part | Source |
|---|---|
| Encoder, E38S6G5 600 P/R | [E38S6G5 model](https://github.com/kaidenAshvini/DIY-Sim-Racing-Setup) |
| 10 kg load cell | [straight-bar model](https://github.com/meierjoel-engineer/BackeBackeKuchen) |
| NEMA17, 40 mm | [step.parts](https://www.step.parts/parts/stepper_motor_nema17_l0040_single_shaft) (MIT) |
| TB6600 | [cjohst/orobot](https://github.com/cjohst/orobot) |
| MaD Edge v0.3 | `kicad-cli pcb export step` of the v0.3 board on `origin/main` (`models/mad_edge_v03`) |
| DS2 Addon | outline, holes and headers from `../DS2Addon/KICAD/DS2_Addon.kicad_pcb` |
| Extrusion | the section measured from the photo ([docs/extrusion.md](docs/extrusion.md)) |

The E-stop, RESET, the host adapters and the power brick are envelopes from their makers' drawings; their makers publish models online, and none is needed to build or check the machine.

## Decisions taken (change any of them)

1. **Power:** an external 24 V 60 W limited-power brick through a barrel jack inside the rear-right bay. No mains voltage inside a PETG box. Two fuses.
2. **Motor power:** a self-holding relay with a blue RESET. Releasing the E-stop never re-powers the motor.
3. **ESD switches:** in the relay coil chain only. The firmware sees the chain through J17. J11 and J12 stay unwired.
4. **Ballast:** two cuts of one steel flat on the cross beam, 2.0 kg, blackened. Not optional: without it the machine tips at 11 N.
5. **Door:** none yet. A two-wire link on J14 stands in for it.
6. **Covers:** the motor and the encoder each sit inside a printed cover, the two in one outline. Both slide off sideways with one screw. The head cap, the cable cover, the lids and the cover strips carry no cable tie and no plug.
7. **Colours:** charcoal body; light grey on the two knobs and the drip tray; the yellow E-stop legend is bought. Every fastener that shows is black, and so are the corner brackets and the ballast.
8. **Two host ports:** CTRL for the app (USB-C), PROG for flashing (Micro-B), each the adapter's own socket, with different USB ids.
9. **End closures:** square panels the cross's own width, flush with the plinth's faces from its bottom line up, in two heights. The front one sits under the drip tray and has no riser. They hold by friction in the profile's corner chambers.
10. **Lids:** a 3 mm deck keeps the 1 mm chamfer (not the head cap's 3 mm). The front lids have no tongues and the rear lids no legs, so every lid lifts out under the motor bracket. Front-right goes on before front-left: it carries the lip that floors the seam between them.
11. **The module carrier** hangs on the rear-left tray's outer wall, not on its floor.
12. **Weight:** 9.1 kg with ballast, screws and cables, the extrusion at the measured 1.38 kg/m. Requirement 16 allows 9.5 kg.
13. **Motor current:** the TB6600's 0.5 A row. The belt stalls at 29 N, the motor stays cool inside its turret.
14. **Limit switches:** four brackets, one switch each, so each limit is set alone.
15. **Encoder cord:** used as it comes, uncut from the encoder to the Edge board, with every way it passes sized for a 7 mm cord. It is fixed to the frame and never flexes, so it bends at 4 × its largest diameter (R28), not 6 ×. It turns off its gland's tip into the duct on the pod's rear-top corner (11.5 mm back, 13.75 up, with 1 mm of air round every gland sold and the largest cord at 56° ± 5°; the motor turret carries the same corner, so the two covers are a pair) and comes down inside the cable cover, whose +X wall bulges out round it where it wraps the column's edge.
16. **Raw stiffness:** 12 µm/N jaw to jaw before calibration. Bought parts make most of it, and the calibration takes it out: the 2 µm/N after calibration is what results rest on.
17. **Rear slack:** the 24 V lead's and both USB leads' slack is stowed inside the bays under the rear lids: the jack faces +X in the jack block and the two sockets −X in the host-port block, each lead lies along the rear wall at its plug's real length and a 6 × bend, and is held by a zip-tie saddle at its mouth (a tie grips the lead's whole diameter range; a snap clip cannot). There are no hooks outside.
18. **Bought parts:** each from one seller: McMaster-Carr or Digi-Key, the coupler from RobotShop and the rail from Zyltech; the motor, the encoder, the two project boards and the PETG are the named exceptions (requirement 71). The buy list and docs/where_to_buy.md are generated from `sourcing.py`.
19. **Rear bracket at the column's foot:** aluminium, cut to fit: a fourth 80/20 40-4302 with its upright leg cut to 26 mm (hacksaw, file). The column's side faces are taken by the side brackets, so the back's bracket stays on the back face, and the cut lets the two signal cables leave the back slot just over the deck, under a hood 9 mm tall. Its cut is above its screw's flange, so it ties the column as the other three do: the foot's stiffness is 1.5 brackets' worth toward every side.

## Open items

- **Encoder face.** The clamp ring holds the plate's rim against the encoder's face between Ø33.4 and the body's edge (Ø37 at the least): the face must be flat there. An arrival check, not a proof.
- **13179 nut.** Drawn from 80/20's table. Watch: its neck is 8.0 against mouths of 8.0 to 8.3; drop one into each face on arrival. Its 20 mm is taken tip to tip; check that on the first nut.
- **Carriage weight.** The carriage holds with 11.5% in hand against an aim of 15%. Lightening it further, or measuring the motor's detent, would close the gap.

## Running the model

```bash
uv venv .venv && uv pip install --python .venv/bin/python -r requirements.txt
.venv/bin/python assembly.py              # out/: STL + STEP per printed part (print orientation), machine.step, renders
.venv/bin/python viewer_export.py         # viewer/: the model and data for the 3D viewer
.venv/bin/python viewer_export.py --readme  # write the model's buy list, fastener table, tools, arrival checks, assembly order and harness table into this file, and docs/where_to_buy.md
.venv/bin/python loadtrain.py             # rewrite the tables of docs/loadtrain.md
.venv/bin/python harness.py               # rewrite docs/harness.md
.venv/bin/python -m buildorder            # the assembly order as an outline: chapter, step number, key, action
.venv/bin/python tools/release.py         # dist/: every printed part, and Bambu Studio projects of the kit and each batch
.venv/bin/pytest -q                       # every check below (add -m "not slow" to leave out the FE re-run)
```

The code is one module per area under `parts/`: grip, carriage, drive, endstops, top, frame, plinth, console and electronics, with the helpers they share in `common.py`. Each module contributes its own parts, print orientations, quantities and colours, and `assembly.py` merges them. `harness.py` routes the cables between the anchors those modules name. `buildorder/` holds the order the machine is built in, one action a step, and `guide/` makes the build guide from it and the model. Dimensions live in [params.py](params.py). `tools/clamp_loop.py` is the voxel FE behind the grips' clamp-loop numbers.

## What the tests prove

`test_fit.py` checks the whole machine:
- **Fit:** no overlaps, the carriage runs its full travel clear of everything, and the jaws never touch even at the hard stop.
- **The extrusion:** the modelled section lies inside every band the photo gives, and weighs what `params.EXT_KG_PER_M` says.
- **Fasteners:**
  - every T-nut sits in a slot cavity and keeps clear of its walls and webs at every depth it reaches, every screw takes its whole T-nut at both ends of the measured lip and stops inside the depth the photo shows open, and every nut sits in its trap;
  - every screw can be reached with a hex-key-sized shaft 45 mm long, in assembly order;
  - the fastener table and the buy list in this README are the model's, read from `sourcing.py`.
- **Printing:** every part is one valid solid on a 220 mm bed. What prints and what does not is `test_printability.py`'s (below).
- **Colour:** each part is drawn in the colour it will be; grey, red, yellow and blue each mean one thing.
- **Stance:** every print stands on the bed no taller than 4 × the shorter side of its footprint.
- **No raw ends:** looking square-on from the front and from each side, no bare aluminium, steel, zinc or circuit board shows except the column, the rail and its guide block, and the load cell. The same from three seated eyes, in perspective: 450 mm above the desk and 700 mm from the column, straight in front and 30° to either side.
- **No cable in view:** with the harness in the scene, no cable inside the machine shows from the front or from either side.

Each area also has its own file:

| File | What it checks |
|---|---|
| `test_printability.py` | Every printed part, sliced as it lies on the bed: no layer further out than 45°, no island, no bridge over 25 mm, no ceiling without a bridge, and no narrow face, thin wall or thin floor that a named rule does not accept ([The print check](#the-print-check)). Each rule is shown on one case it accepts and a near case it refuses. A part is sliced again only when its shape or the checker changes (`.printcheck/`) |
| `test_access.py` | The assembly order as data (`buildorder/`, which this README's [Assembly order](#assembly-order) is written from); in that order every nut reaches its trap, every screw's driver its head, every T-nut an open slot mouth and every tie its saddle |
| `test_plinth.py` | Skeleton and trays, the seam audit (every visible joint a 1.0 mm reveal with flush faces), end closures, each lid's fitting motion, the hood at the column's foot, the grommet in the motor leads' slot, ballast, tipping, the 9.5 kg limit, feet, sway estimate, tie saddles |
| `test_console.py` | Control spacing, the v0.3 board and its connectors, both host ports, the carrier, fuses, clearances under the lids, the Wago holder's shelf, every last tie facing its terminal within 40 mm |
| `test_grips.py` | Tie screws, guide pins and washers, jaw travel and play, the square knob nuts and their seats, the upper grip on the cell, the belt clamp's screws, the plate's window, the alignment gauge, the carriage's weight; one slow test (`-m slow`, about 3 minutes) runs the clamp loop's FE again |
| `test_endstops.py` | Four brackets: each slides alone over its range, the closest spacing, the trip order, overrun without hitting bodies, each lead straight in behind the hooks, its lay in the slot at 13 set and 200 random settings, the narrow T-nut |
| `test_drive.py` | Pulleys and grub access, guards, belt through the slots, the tension screw and its reach from above, the motor's force and heat budget, the turret and the pod as a pair, the encoder cable's hand-over |
| `test_top.py` | Saddle load path and adjustment, top plate datums, the DS2 carrier, the lead clamp, cable cover, cap, rail jig, slot covers, the head's eleven seams (each 1.0 mm), the head from three seated eyes, the three cables at the head |
| `test_loadtrain.py` | The load line, every joint's datum, clamp-loop stress, overload, creep, the stiffness budget |
| `test_sourcing.py` | Every bought part has a record with a definition and one seller, McMaster-Carr, Digi-Key or one of the two other named shops (or is a named exception with its reason and a second seller); no marketplace sells a part; the workshop is not in the machine's total and in no shop's order list, with its subtotal computed from its records; an order is the model's count in the seller's units; every arrival check holds the modelled value, and the extrusion's bands are built at both ends; the buy list, fastener table and docs/where_to_buy.md are what the records generate |
| `test_release.py` | Each batch folder's README lists its parts and each file exists; the release tool's plates hold one colour each within their share of the bed, refuse a part too big for it, and use only Bambu's own presets with the house settings |
| `test_harness.py` | Every run: its ends on the parts' terminals, a tie within 40 mm of each end and no more than 80 mm of cable past it, ties no more than 120 mm apart, no anchor on a lid or cover, the three bend rules, every piece tangent to the next, 30 mm from the motor run, clear of the mechanism, no clash with any part, screw, nut or T-nut, no cable through another, cut lengths and the wire to buy. No list of exceptions |
