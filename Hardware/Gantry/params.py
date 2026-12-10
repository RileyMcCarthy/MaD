"""Every dimension the machine is built from, in one place.

The machine is a vertical 4040 column on a 4040 base, with a 4040 arm across
the top. An MGN12H rail and carriage on the column's front face carry the
carriage plate. A 6 mm GT2 belt from a NEMA17 at the bottom pulls it; the belt
also turns the idler at the top, which drives the encoder through a coupler.
The lower grip rides the carriage; the upper grip hangs from the load cell
under the arm. The carriage moves DOWN to stretch the sample.

Frame: Z is up, the column's centre is on the Z axis, its foot at z = 0.
-Y is the front (the operator side, where the sample hangs). +X carries the
belt, motor and encoder; -X the endstops.

A bought part's number comes from its maker's drawing, named beside it. A number no maker publishes is carried as a
range (NAME_RANGE, NAME_MAX, NAME_MOST) that the printed parts take whole and a test builds at both ends, so no print
waits for a part to arrive; sourcing.py's arrival checks hold each delivery to the same bands.
"""

# --- Riley's 40x40 extrusion: slot 8, "light" type, ONE slot centred on each face --------
# MEASURED from his end-on photo with a US cent (19.05 mm) for scale: the penny's ellipse
# gives the scale; the camera was ~5 deg off square-on, removed with a homography from the four outer edges (docs/extrusion_perspective.png;
# the method, checks and numbers are in docs/extrusion.md). Accuracy is about +-0.2 mm on small features and
# +-0.5 mm on the outside. The centre (r < 9.5) is hidden by the coin: the hub and bore are assumed.
EXT = 40.0                  # 39.5..40.4 by the coin (40 series, not 45); smaller features are scaled from this
EXT_R = 4.5                 # outer corner radius, measured 4.4..4.6
SLOT_OPEN = 8.1             # between the hook tips, measured 8.0..8.3 on the four faces (slot 8, not 10)
SLOT_LIP = 4.6              # face -> underside of the hooks, measured 4.5..4.75
SLOT_HOOK_W = 2.65          # each hook, across: the only ledge a T-nut bears on
SLOT_SKIN = 2.1             # the face wall between a hook and its corner chamber
SLOT_CAVITY_W = 20.2        # behind the hooks, chamber wall to chamber wall, measured 20.1..20.3
SLOT_DEPTH = 12.2           # the cavity's floor as drawn. The photo shows it open to 10.5 (the coin's edge hides the
                            # rest), and no screw's tip goes deeper than that (test_fit)
CORNER_CAVITY = 6.5         # square corner chambers, measured 6.5
EXT_WALL = 1.7              # chamber walls, measured 1.6..1.8
EXT_WEB = 2.05              # diagonal webs, chamber corner to hub, measured 2.0..2.1
EXT_HUB_D = 12.0            # the hub and its bore are hidden by the coin and drawn only: no printed part touches or
CORE_BORE_D = 6.8           # locates on either (test_plinth: the closures keep off them)
EXT_KG_PER_M = 1.38         # 2.70 g/cm3 x the modelled 509 mm2 section (test_fit pins the two together); the photo's pixel count
                            # gives 500..530 mm2. Catalogue light 4040s run 1.25..1.65. Weigh a cut length to confirm.
SLOT_OFFSET = 0.0           # slot centre from face centre: this profile has one, centred
ARM_FRONT = -80.0           # the top arm runs from y = ARM_REAR to here

# --- MGN12 rail + MGN12H carriage (MGN12 catalogue dimensions) -----------------
RAIL_X = 0.0                # on the front face's (centred) slot
RAIL_W = 12.0               # rail width
RAIL_H = 8.0                # rail height off the column's face
RAIL_PITCH = 25.0           # M3 holes
# The rail is bought 1000 long and cut (pitch 25): 24 holes kept and each end cut 12.5 past its last hole, it is 600
# with 12.5 ends; a cut off its mark is cut again 10 past the end holes, to 595 with 10 ends. It is placed by its TOP
# end, so either length fits: its holes stand symmetric about its middle, at least RAIL_END_MIN from each end.
RAIL_TOP_Z = 725.0
RAIL_LEN = 600.0            # the length drawn: cut at both ends
RAIL_LENGTHS = (595.0, 600.0)   # the two cuts the parts take
RAIL_END_MIN = 10.0         # least hole-to-end distance (the MGN12 catalogue's standard end)
RAIL_HOLES = int((RAIL_LEN - 2 * RAIL_END_MIN) // RAIL_PITCH) + 1   # holes that fit at RAIL_PITCH inside the ends
RAIL_Z0 = RAIL_TOP_Z - RAIL_LEN   # the rail's bottom end
RAIL_END = (RAIL_LEN - (RAIL_HOLES - 1) * RAIL_PITCH) / 2   # first hole from each end
RAIL_CBORE = (6.0, 4.5)     # the M3 counterbore: diameter, depth (MGN12 catalogue)
RAIL_CBORE_MIN = 4.0        # the shallowest that still takes the M3 x 12: check on arrival
CAR_W = 27.0                # block width across the rail
CAR_L = 45.0                # block length, as Zyltech states it
# The block lengths the printed parts take (Zyltech states 45): the carriage plate's 30 mm lip land ends 7 or more
# inside the block's ends from 44.0, and up to 52.0 the block stays on the rail at the upper hard stop. No printed
# part is drawn from it (test_sourcing builds both ends).
CAR_L_RANGE = (44.0, 52.0)
CAR_H = 13.0                # rail bottom to carriage top
CAR_H1 = 3.0                # rail bottom to carriage underside
CAR_HOLE_B = 20.0           # 4x M3, across
CAR_HOLE_C = 20.0           # along
CAR_ROCK_MAX = 0.010        # the most rock a block may show on a dial indicator: its play a side on the rail

# --- GT2 6 mm belt, 20T pulleys ---------------------------------------------
BELT_W = 6.0
BELT_T = 1.38               # over the teeth
BELT_BODY_T = 0.63          # the back, under the teeth
GT2_PITCH = 2.0             # tooth pitch
PULLEY_TEETH = 20           # drive and idler pulleys alike
PULLEY_PD = PULLEY_TEETH * GT2_PITCH / 3.141592653589793   # 12.73
PULLEY_FLANGE_D = 16.0      # the stock pulley's flanges
PULLEY_HUB_D = 13.0         # ... and its hub
PULLEY_HUB_L = 7.0          # stock 20T/5 mm-bore/6 mm-belt pulley: 1+7+1 flanges+teeth, 7 hub = 16 long
PULLEY_HUB_L_MAX = 7.0      # the longest hub either pocket takes (0.5 off the motor's pilot): the buy list's limit
PULLEY_FLANGE_D_MAX = 18.0  # the largest flange the idler pocket takes with 1 mm round it
# Belt tension, set with the tension screw down through the motor bracket's roof (parts/drive.motor_plate). 30 N a
# span keeps the slack span taut up to the motor's stall force. Check it by plucking the back span, which is free
# from pulley to pulley whatever the carriage's height: f = sqrt(T / m) / (2 x span), about 48 Hz.
BELT_PRETENSION = 30.0      # N in each span, carriage unloaded
BELT_KG_PER_M = 0.0078      # 6 mm GT2, glass cord: 1.3 g a metre for each mm of width, the figure the pluck pitch is
                            # worked from. No maker prints one and no printed part depends on it
BELT_KG_PER_M_MAX = 0.010   # the heaviest a seller lists (50 g for a 5 m length). Plucked to the same pitch a heavier belt
                            # is tighter, never slacker: the brackets hold five times its pull too (test_drive)

# --- NEMA 17: LDO-42STH40-1684AC ----------------------------------------------
NEMA_W = 42.3
NEMA_L = 40.0               # body length (LDO's drawing; a substitute's may run 38..40)
NEMA_HOLE_SPACING = 31.0    # M3 face holes, square
NEMA_BOSS_D = 22.0          # pilot boss
NEMA_BOSS_H = 2.0
NEMA_SHAFT_D = 5.0
NEMA_SHAFT_L = 24.0         # out of the face
# Electrical, for the TB6600 setting (no geometry), from LDO's drawing. Run it at the TB6600's
# 0.5 A / 0.7 A-peak switch row (the table printed on the driver's own case says which switches).
# The motor sits inside the turret, where the 1.0 / 1.2 A row puts the case near 60 C; at 0.7 A peak
# the copper loss stays under 1 W and the case under 50 C (test_drive works both out). The belt then
# stalls at about 29 N, against a worst-case 15 N to drive a 10 N test. A substitute (a 17HS4401, say)
# fits if its torque per amp, phase resistance and rated current lie inside the three limits below.
NEMA_RATED_A = 1.68         # per phase
NEMA_HOLD_NM = 0.45         # holding torque at NEMA_RATED_A
NEMA_R_PHASE = 1.65         # ohm per phase
NEMA_ROTOR_KG_M2 = 5.3e-6   # rotor inertia
NEMA_KT_RANGE = (0.235, 0.27)   # N.m per A (holding torque / rated current) a substitute must have
NEMA_R_MAX = 2.0            # ohm per phase, the most a substitute may have
NEMA_RATED_MIN = 1.6        # A per phase, the least a substitute may be rated for
DRIVER_RUN_A, DRIVER_PEAK_A = 0.5, 0.7   # TB6600 current switch row
# The motor's lead plugs into a JST PH 6-way socket on the body's rear end, on the side fitted down: wide (Y), proud of
# the body (Z), along the body (X). Where it stands along the body is on no drawing: it is drawn at the rear end, and
# nothing printed comes within 10 mm of it wherever it stands in the body's rear half (test_drive); the lead is loose
# from there to its tie on the lead arm.
NEMA_SOCKET = (16.0, 5.0, 6.0)
# The motor's four leads leave the body downward and drop through the plinth deck inside
# the turret (parts/drive.motor_cover). The plinth keeps its deck slot inside this window: x0, x1, y0, y1.
MOTOR_LEAD_WINDOW = (55.0, 90.0, -30.0, 5.0)

# --- Idler shaft: 5 mm on two 625ZZ ------------------------------------------
SHAFT_D = 5.0
BRG_OD = 16.0               # 625ZZ
BRG_W = 5.0
BRG_FIT = 0.1               # printed pocket over the bearing OD

# --- E38S6-class 600 P/R encoder ---------------------------------------------
ENC_D = 38.0
ENC_L = 35.0                # E38S6 model + datasheet
ENC_BODY_D_MAX = 39.0       # the largest body the sources ship (DFRobot SEN0230): the pod takes it
ENC_BODY_D_MIN = 37.0       # ...and the smallest (38 +-1 on the sellers' drawings): the plate's seat is inside its edge
ENC_BODY_L_MAX = 36.5       # the longest body the sources ship: the pod takes it
ENC_BOSS_D = 20.0           # pilot boss on the face
ENC_BOSS_H = 5.0
ENC_SHAFT_D = 6.0
ENC_SHAFT_L = 13.0          # model 13, datasheet 12.5
ENC_SHAFT_L_RANGE = (12.5, 15.0)   # the shafts the sources ship: the plate stands for the longest
ENC_PPR = 600               # pulses per revolution: 4 x 600 / 40 mm a turn = 60 counts/mm
ENC_FACE_PCD_RANGE = (28.0, 30.0)   # 3x M3 at 120 degrees on Ø28 or on Ø30 (the sellers' drawings show both circles): the
                            # clamp ring's radial slots run from one to the other
ENC_FACE_PCD = ENC_FACE_PCD_RANGE[1]   # ...the circle drawn
ENC_FACE_HOLE_D = 3.4       # M3 clearance: the slots' width
ENC_FACE_THREAD = 2.5       # thread each face screw takes in the body: the holes' depth is on no drawing, so the screw
                            # goes in no further than a stock length must
# The encoder's cord leaves the body's side through a rigid brass cable gland, radially. The gland does not bend, so the
# cord's first bend starts at its tip. Two kinds are sold under this model number: the gland near the body's rear end and
# short, or mid-body and long (the one drawn, read off docs/encoder_photo_side.jpg to about 2 mm). The printed parts take
# every gland inside the three ranges below at once, so nothing is measured before printing. Where the gland stands round
# the body from the face holes differs between makers and may be mirrored: the encoder is clamped at ANY angle (the clamp
# ring, parts/drive.encoder_ring), and the builder turns it until the gland points at ENC_OUTLET_CLOCK: toward the pod's
# rear-top corner, which is sized for the cord's turn toward the column from there (parts/drive.pod_corner). The cord is
# used as it comes: nominal ENC_LEAD_D, the largest any source ships ENC_LEAD_D_MAX. It is fixed to the frame from the
# gland to the Edge board and never flexes in use, so its bends are at least ENC_LEAD_BEND, 4 x the largest: the
# static-cord exception to the 6 x rule every other device cable keeps.
ENC_LEAD_D = 5.0            # the cord's sheath
ENC_LEAD_D_MAX = 7.0        # the largest cord a source ships
ENC_LEAD_BEND = 4 * ENC_LEAD_D_MAX   # a static cord's least bend: 4 x the largest
ENC_OUTLET_H = 14.0         # the gland's tip above the body's side: the one drawn
ENC_OUTLET_IN = 15.0        # the gland's axis, from the body's rear end: the one drawn
ENC_GLAND_AF = 10.0         # its hexes, across flats: the one drawn
ENC_OUTLET_H_RANGE = (3.0, 15.0)     # what the sources ship (3.7 to 8 scaled off three sellers' drawings, 14 +-2 off the
ENC_OUTLET_IN_RANGE = (5.0, 17.0)    # photo; 7 to 8 stated on one drawing, 15 +-2 off the photo), with a margin each end
ENC_GLAND_AF_MAX = 13.0              # the largest hex (7 to 13 scaled off the drawings)
ENC_OUTLET_CLOCK = 56.0     # degrees: the gland's axis above the rear (+Y) horizontal
ENC_GLAND_TO_HOLE = 15.0    # degrees from the gland's axis round to the nearest face hole, as drawn (the photo's reading;
                            # the sellers' drawings give 30): no printed part depends on it
ENC_FACE_HOLE_ANGLES = tuple(ENC_OUTLET_CLOCK + ENC_GLAND_TO_HOLE + 120.0 * k for k in range(3))   # (71, 191, 311)
COUPLER_D = 19.0            # 5 -> 6 mm flexible coupler, as drawn: its maker publishes neither figure, so the buy
COUPLER_L = 25.0            # list's arrival checks hold the part to the bands the pod takes (sourcing.py)

# --- Wishiot 10 kg bar load cell (B0C3QJ8J59) --------------------------------
CELL_L = 80.0               # SparkFun TAL220 datasheet + model
CELL_W = 12.7               # square section
CELL_HOLE_END = 5.0         # first hole 5 mm from each end, second at 20
CELL_HOLE_PITCH = 15.0      # between the two holes at each end
CELL_BOLT_D_FREE = 4.5      # M4 at the loaded (front) end
CELL_BOLT_D_FIXED = 5.5     # M5 at the fixed end
CELL_GAP = 3.0              # pads so only each end touches its mount
CELL_PLATE_T = 6.0          # printed plate between the arm's underside and the cell's fixed end
CELL_PAD = 3.0              # upper grip touches the cell only under its free-end block

# --- Fasteners -----------------------------------------------------------------
CLR = {"M2": 2.4, "M3": 3.4, "M4": 4.5, "M5": 5.5, "M6": 6.6}
HEAD_D = {"M2": 3.8, "M3": 5.5, "M4": 7.0, "M5": 8.5, "M6": 10.0}      # ISO 4762 socket head
HEAD_H = {"M2": 2.0, "M3": 3.0, "M4": 4.0, "M5": 5.0, "M6": 6.0}   # ISO 4762 head height
NUT_AF = {"M2": 4.0, "M3": 5.5, "M4": 7.0, "M5": 8.0, "M6": 10.0}      # hex across flats; traps get +0.3
NUT_H = {"M2": 1.6, "M3": 2.4, "M4": 3.2, "M5": 4.0, "M6": 5.0}   # ISO 4032 nut thickness
CSK_D = {"M5": 10.4}                                                 # ISO 10642 countersunk head
KEY = {"M2": 1.5, "M3": 2.5, "M4": 3.0, "M5": 4.0, "M6": 5.0}     # hex key across flats
FLANGE_HEAD = {"M5": (11.8, 2.75)}   # ISO 7380-2 flanged button head: flange diameter, head height (the largest the standard allows)

# The T-nuts (sourcing.py): each size is (along the slot, across it, under the lip) as the nut sits in the cavity.
# Every screw into the extrusion needs TNUT_ENGAGE of thread past the nut's near face, which sits 0.3 under the hooks;
# the nuts are thicker than that, and a boss or neck in the mouth adds thread above it, so the figure is a floor.
TNUT = (7.7, 16.0, 4.5)          # M5 drop-in hammer nut, McMaster-Carr 6000N212, from its drawing: a 16.0 x 7.7 head,
                                 # 4.5 under the lip, a 3.0 boss, 7.5 overall
# The rail's M3 nut, 80/20 13179, from the maker's specs table (8020.net/13179.html): D 20.00 long, C 5.70 from its bottom
# to the shoulder, A 8.70 overall, B 8.00 the neck's width. Its neck runs its whole length and, pulled up, sits in the
# slot's mouth, so the nut lies along the slot with its wings on the hooks. The wings' width across (J) and the plan's
# slanted ends are scaled from the maker's drawing (13179_dimensional.png); its bottom is a V, the flanks at 45 degrees
# from the shoulder to a narrow flat (hardware.tnut).
TNUT_M3 = (20.0, 14.3, 5.7)      # D along the slot, J across the wings, C under the shoulder
TNUT_M3_NECK = (8.0, 8.7 - 5.7)  # B the neck's width; A - C, how far it stands up into the mouth
TNUT_M3_END = 45.0               # each slanted end of the plan to the long sides
TNUT_ENGAGE = {"M3": 3.0, "M5": 4.0}   # least thread past the nut's near face
# The roll-in nut with a spring leaf (M5, 80/20 13091; the maker's specs table, 8020.net/13091.html: A 16.0 long, B 11.8
# wide, E 4.8 the body, 9.3 with the leaf) goes where a lead lies in the slot beside it, so its size matters: at most
# this long, wide and thick under the lip. A hammer nut turns to span the cavity and closes both lanes beside it.
ROLL_IN_TNUT = (16.0, 12.0, 4.8)  # the 13091 with 0.2 to spare across, for an equivalent

# --- Microswitches -----------------------------------------------------------------------
# Omron SS-01GL2 roller lever (SS-5GL2 is the same body), from Omron's SS datasheet: FP/OP are
# measured from the mounting-hole centre line to the roller's crown. A clone fits if it trips
# inside SW_OP +- SW_OP_TOL.
# Four switches: at each end a SOFT limit (firmware stops the axis) and, SW_STACK further
# on, an ESD switch (in K1's coil chain). The fin's flank pushes each roller aside and the
# carriage rides on past; the switches' swing plane contains Z (length along Z, push along X,
# thickness and M2 along Y, roller axle along Y).
SW_L, SW_H, SW_T = 19.8, 10.2, 6.4     # length (Z), height (X: terminal face to top), thickness (Y)
SW_H_ROLLER_END = 9.5       # the body steps down to this at the roller end
SW_HOLE_D = 2.35            # the switch's own holes (M2 screws)
SW_HOLE_SPACING = 9.5       # between the two M2 holes
SW_HOLE_END = 5.1           # first hole from the pivot end (the second is 5.2 from the roller end)
SW_HOLE_BASE = 2.9          # hole centre above the terminal face
SW_TERM_L = 3.5             # solder tabs stand out of the terminal face: Omron's sheet puts their tips 6.4 from the
                            # hole centre line, SW_HOLE_BASE of that inside the case
SW_ROLLER_U = SW_HOLE_END + 14.5   # roller axle from the pivot end
ROLLER_D, ROLLER_W = 4.8, 3.2   # the lever's roller
SW_FP = 19.3                # free position (max): hole centre -> roller crown
SW_OP = 14.5                # operating position
SW_OP_TOL = 0.8             # +- on SW_OP
SW_OT = 1.2                 # over-travel past OP (min)
SW_FULL = SW_OP - SW_OP_TOL - 0.2   # 13.5: the fin's flank holds the crown here (full push), past the earliest trip
SW_PT = SW_FP - SW_OP       # 4.8: roller displacement from free to the operating point
LEVER_REACH = SW_FP - SW_FULL   # 5.8: the free roller pokes this far into the fin's path
SW_STACK = 8.0              # soft -> ESD trip spacing (rollers 8 apart in Z, bodies end to end)
SW_COAST = 4.8              # ESD full-push -> first contact; >= 6 mm from a real (OP) trip for any switch in tolerance
FIN_RAMP = 6.5              # 45-degree lead-in on each end of the fin: > LEVER_REACH, so the
                            # free roller meets the ramp, never the fin's flat end (the fin's root allows 7.0)

# --- Grips: side-action, one knob, a loose jaw on two guide pins -----------------------
# The guide pins and the tie screws under them sit outside the widest sample, the loose jaw is
# wide enough to keep wall round them, and the upper grip's cell screws go up through the
# channel, not the fixed jaw.
SAMPLE_W_MAX = 20.0
JAW_W = 34.0                # moving jaw across the sample (Y): wall round pins at +-PIN_Y
JAW_H = 20.0                # along the pull (Z)
FIXED_T = 14.0              # fixed jaw (X), from the sample plane: the tie screws' nuts sit in traps in its outer face,
                            # with 8.7 mm of jaw left in front of the washers they bear on
FIXED_W = 36.0              # fixed jaw block across (Y)
MOVE_T = 12.0               # moving jaw (X): back wall 3, the retract nut's pocket, a 3.4 face
JAW_TRAVEL = 8.5            # opening: takes samples up to ~8 mm thick
BACK_T = 10.0               # back wall: the knob bolt's square nut; the tie screws' heads bear on its outer face and
                            # the guide pins are pressed into it
BASE_T = 6.0                # the floor the jaws stand on (the carriage seat, or the upper grip's top)
PIN_Y = 13.0                # tie screws (M3 x 45, back wall to fixed jaw) at +-PIN_Y, mid-height, and a guide pin
                            # over each: their surface clears a SAMPLE_W_MAX sample by 1.5 mm, and the upper grip's
                            # two M4 heads (7 mm, at +-7.5) pass the pins with 0.5 mm to spare
GUIDE_PIN = (3.0, 32.0)     # the loose jaw's guide pins: hardened dowels, DIN 6325 / ISO 8734 3 m6 x 32, black-oxide (a
                            # standard part from two sources, where a 3 mm ground shank on a screw is not)
GUIDE_PIN_DZ = 5.5          # each pin this far over its tie screw, toward the jaw tips (below it the loose jaw's back
                            # chamfer and the root fill leave no wall round a bore)
GUIDE_SOCKET = 4.5          # depth of the pin's socket in the fixed jaw: the rest of its length is in the back wall
SERRATION_PITCH = 1.2       # jaw teeth across the pull
SERRATION_H = 0.5           # their height
GRIP_SCREW = "M6"           # knob screw: M6 x 30 hex bolt, head pressed into the knob, a
                            # threadlocked M6 nut on its tip turns in the loose jaw and pulls it open
KNOB_HEAD_AF, KNOB_HEAD_H = 10.0, 4.0   # its head, ISO 4017 M6: across flats 9.78..10.0, height 3.85..4.15
KNOB_NUT_AF, KNOB_NUT_H = 10.0, 3.2   # the nut it turns in, in the back wall: a thin square nut, DIN 562 M6
                            # (across flats 9.64..10.0, thickness 2.9..3.2)
KNOB_D = 19.0              # stays inside the jaw height, so the knobs clear even at the hard stop
KNOB_T = 12.0               # the knob's thickness along its screw
KNOB_SCREW_L = 30.0         # M6 x 30

# --- Layout ------------------------------------------------------------------------
HALF = EXT / 2
FRONT = -HALF               # the column's front face (y)
RAIL_TOP_Y = FRONT - RAIL_H  # the rail's top face
CAR_TOP_Y = FRONT - CAR_H   # the block's top face
PLATE_T = 8.0               # carriage plate thickness
PLATE_Y0 = CAR_TOP_Y - PLATE_T            # carriage plate's front face
PLATE_HALF_Z = 32.0         # carriage plate: half its height
PLATE_X0 = -HALF - 4.0      # ... its -X edge, 4 past the column's face (the fin hangs off it)
PLATE_X1 = HALF + 25.0      # ... its +X edge, out to the belt clamp

WALL = 8.0                                # bracket wall on the column's +X face
POCKET_X0 = HALF + WALL                   # 28
POCKET_X1 = POCKET_X0 + 14.0              # 42
BELT_X = 35.0                             # belt plane: the pulleys' teeth centred in it
IDLER_POCKET_X1 = 47.5                    # idler pocket only: room for the pulley's 7 mm hub toward +X
PULLEY_Y = -14.0                          # pulley axes run along X
BELT_FRONT_Y = PULLEY_Y - PULLEY_PD / 2   # the carriage clamps this run
BELT_BACK_Y = PULLEY_Y + PULLEY_PD / 2   # the return run
POCKET_Y0, POCKET_Y1 = -28.0, 0.0   # the pulley pockets across Y
EAR_X0, EAR_X1 = 25.0, POCKET_X1 + 3.0     # the carriage plate's belt-clamp ear, across X
CLAMP_T = 5.0               # the belt clamp's thickness (Y)
CLAMP_GAP_Z = 4.0                         # half-gap between the two belt ends

MOTOR_Z = 105.0                           # drive pulley axis
IDLER_Z = 752.0                           # idler / encoder axis

LOAD_X = 0.0                              # the pull runs up this line (the sample plane)
LOAD_Y = -100.0                           # ... at this y, in front of the column
SEAT_TOP = 32.0                           # grip seat on the carriage, above carriage centre

FIN_X0 = PLATE_X0 - 6.0                   # the endstop fin's flank, which pushes the switch rollers
FIN_HALF_Z = PLATE_HALF_Z                 # the fin runs the plate's full height

JAW_CLEAR = 1.0                           # jaw to jaw at the top HARD stop: they never touch
TRAVEL_REQUIRED = 500.0     # least travel between the soft limits (requirement 2)

# --- TB6600 driver, fins down in the plinth's RR bay (TB6600_BOX) --------------------
DRIVER_L, DRIVER_W, DRIVER_H = 96.0, 70.5, 37.5    # its model: length, depth incl. terminals, height incl. fins

# The upper grip's two M4 go up through its floor INSIDE the channel (heads flush in
# counterbores, reached with the jaw open), so the cell's axis sits over the sample:
# |offset| = |CELL_X + t/2| <= 4 mm for t = 0..8.5.
# The counterbore (x -7.8..-0.2) stays clear of the fixed jaw's tooth tips at x = 0.
CELL_X = LOAD_X - 4.0

# --- DS2 Addon (the force piggyback board), on the arm right above the cell -------
BOARD_L, BOARD_W, BOARD_T = 46.99, 25.4, 1.6       # from DS2_Addon.kicad_pcb
BOARD_HOLES = ((3.683, 20.955), (43.283, 20.955))  # (along, across) from the board corner, M3
BOARD_Y0 = -78.0            # board's front edge on the arm

# --- PLINTH ----------------------------------------------------------------------------
# The Cross Plinth: a 4040 cross (X beam + two spokes) under the column, wrapped in four
# printed trays and four lids, with a drip tray in the front channel.
# Bench plane z -59; tray floors z -44..-40; skeleton z -40..0; walls to z 42; lids z 42..45.
# design language
R_S, R_M, R_L = 1.0, 4.0, 12.0          # the only outer radii
C_FOOT, C_EDGE, C_SIG = 0.6, 1.0, 3.0   # 45 deg chamfers: bed edge, visible horizontal edge, plinth/head top perimeter
WALL_PANEL, WALL_SHELL = 3.0, 2.4   # wall of a panel that carries a control; of a cover shell
REVEAL, FIT = 1.0, 0.25               # the shown gap at every visible seam; the house sliding fit
CBORE_EXTRA_D, CBORE_EXTRA_H = 0.6, 0.5   # a counterbore over its screw head: diameter, depth
LABEL_CAP_H, WORDMARK_H = 3.5, 12.0   # least cap height of a label's letters; the MaD wordmark's
BED = (220.0, 220.0, 200.0)   # the printer's build volume: X, Y, Z
COL_PRIMARY, COL_ACCENT = '#2E3234', '#CBD0CC'   # ~RAL 7021 / 7035: the prints' two colours
# skeleton, z -40..0
XBEAM_LEN = 340.0                 # x -170..170, y +-20: each end 5 inside the plinth's side (PLINTH_HALF), for its closure
SPOKE_LEN = 150.0                 # y -170..-20 and +20..+170: from the X beam's faces to the same 170 as its ends
BRACKET_LEG, BRACKET_W, BRACKET_T, BRACKET_HOLE = 40.0, 36.0, 6.0, 20.0   # 80/20 40-4302 extruded L (its drawing): legs,
                                  # width, leg thickness, hole from the heel. Painted black: they show down the lids' cut-outs
BRACKET_HOLE_D = 8.3              # its holes: the M5's flanged button head spans them
# The column's back face takes a fourth 40-4302 with its upright leg cut down (hacksaw, file): the two signal cables
# leave the back slot's mouth just above the deck and slope down over the rear spoke, and the bundle to X1 crosses
# that spoke at the y 40 notches (floor z 28), where a 40 mm leg stands in their way. The cut is a flange's radius
# above the leg's hole, so the screw's flange still bears all round.
REAR_BRACKET = (BRACKET_W, BRACKET_LEG, 26.0, BRACKET_T)   # as cut: width, base leg (on the spoke), upright leg, thickness
# Ballast (requirement 13: it is not optional). Two cuts of one 5/8 x 1-1/2 in cold-finished 1018 flat (an EN 40 x 16
# flat also fits and still passes), both bolted to the X beam with countersunk M5 x 25 into T-nuts: 2.04 kg in all. The
# top bar sits on the -X half because the motor, driver and relay put the bare machine's centre of mass toward +X.
BALLAST = (330.0, 38.1, 15.875)   # under the X beam, x -165..165 (1.57 kg): 3.1 mm above the bench on the 15 mm feet
BALLAST_X = 0.0                   # its centre
BALLAST_SCREW_X = 100.0           # +-x from its centre, into the beam's bottom slot
BALLAST_TOP_X = (-165.0, -65.0)   # the top bar (0.47 kg), on the beam's top between the FL and RL trays' seam walls:
                                  # from 5 mm inside the beam end to 5 mm short of the -X corner bracket
BALLAST_TOP_SCREW_X = (-135.0, -95.0)   # into the beam's top slot
# Printed end closures close the extrusion's open ends (requirement 50): a plate the cross's own width, flush with the
# plinth faces, from the trays' bottom line up, located by four pegs in the profile's corner chambers (CORNER_CAVITY;
# the centre bore is unverified). At the beam ends and the rear spoke end a riser closes the opening above the extrusion.
# The photo gives small features to +-0.2 mm (docs/extrusion.md), so the pegs seat on the chambers' OUTWARD walls
# (the 40 mm outside less EXT_WALL: the best-known lines in the section) and keep twice that off the inward walls.
CLOSURE_PEG = (5.8, 8.0, 1.0)     # peg: square (it clears the inward walls of an 80/20 LITE's 1.5 wall and 6.2
                                  # chamber), length into the chamber, lead-in chamfer at its tip
CLOSURE_RIB = (0.8, 3.0, 0.2)     # crush rib on each peg's two outward faces: width, start behind the peg's tip,
                                  # height (the plain peg's gap to those walls). It is drawn to the nominal wall and
                                  # crushes on a wall up to its own height thicker
CLOSURE_PRY = (10.0, 1.5, 2.0)    # screwdriver slot up the foot's inner face: wide, deep (into the plate), how far it
                                  # runs on above the extrusion's bottom edge
# plinth
PLINTH_HALF, SEAM = 175.0, 20.5
# Seams (requirement 62). Every joint that shows is a REVEAL wide, on one set of lines: the aluminium's own outline
# (the column, the closures and the drip tray are all 40 wide) and a REVEAL outside it (every lid edge, and the
# trays' seam faces wherever they show). Hidden, a seam face stands SEAM - HALF off the cross, on a register pad
# round each frame screw: the trays take their place from the cross, not from each other.
SEAM_SHOWN = HALF + REVEAL        # a tray's seam face beside a closure and beside the drip tray's bevel and land
REVEAL_DEPTH = 1.5                # how far in the reveal under the lids runs before the lid's seat closes it
FLOOR_Z0, FLOOR_T, WALL_TOP, DECK_Z, BENCH_Z = -44.0, 4.0, 42.0, 45.0, -59.0   # bench: 15 mm feet
LIP = (8.5, 20.5)                 # |x| range of the floor lip under each spoke, z -44..-40, |y| 24..168
# Each foot is a printed PETG puck with a bought pad bonded under it: the pad is what touches the bench, the puck
# carries the height and the screw. One countersunk M5 x 25 goes up through the puck and the floor boss into a nut.
FOOT_D, FOOT_H, FOOT_XY = 25.0, 15.0, 160.0      # puck diameter, puck + pad height (room for the ballast), centres
FOOT_PAD = (19.05, 4.1)           # 3M Bumpon SJ5744: face diameter, height
FOOT_PAD_RANGE_H = (3.6, 4.6)     # the pad heights its buy row accepts
FOOT_SHORE_A = 70.0               # the pad's polyurethane (3M gives 72 Shore M); the buy row allows down to 65
FOOT_SCREW_L = 25.0               # ISO 10642 M5: through the 10.9 puck and the 10 mm floor boss, 4.1 past the boss top
FOOT_BOSS = (20.0, 6.0)           # floor boss under each foot: dia x height
FOOT_NUT_DEPTH = 5.0              # hex pocket from the boss top: the nut sits 1 mm under the boss top
BEVEL_P0, BEVEL_P1 = (-175.0, 0.0), (-130.0, 45.0)   # (y, z) of the outer bevel line
CTRL_YZ = (-152.5, 22.5)    # the controls' centre on the bevel: (y, z)
FRAME_PAD = (16.0, 2.0)           # dia x extra thickness round each M5 frame screw: 2.0 keeps it an M5 x 16 with its
                                  # washer (hardware.tnut_length)
TRAY_SCREW_XBEAM_X = (30.0, 140.0)   # |x|, z -20, into the X-beam front/rear slot, clear of RL's Edge connectors
TRAY_SCREW_SPOKE_Y = 160.0           # |y|, z -20, into the spoke side slot, beyond RR's TB6600 and RL's Edge
NOTCH = (32.0, 14.0)                 # cable notch width x depth, open at the wall top (z 28..42). The width lets the
                                     # motor lead's largest bundle (4.89) climb off its quarter-point saddle and still
                                     # cross the wall inside the notch
NOTCH_XBEAM_X = 120.0                # |x| on every tray's X-beam-side wall
NOTCH_SPOKE_Y = (40.0, 140.0)        # rear trays' spoke-side wall
# lids
REAR_LID_TONGUE_X = (40.0, 160.0)    # into windows in the front trays' X-beam-side wall, z 34..40
REAR_LID_SCREW_X = (60.0, 120.0)     # M3 through the rear wall, z 35, clear of RR's K1
FRONT_LID_REST_X = (35.0, 105.0)     # pairs of rests under the bevel land that the front lid's edge lies on
FRONT_LID_SCREW_Y = -60.0            # M3 through the outer side wall, z 35
# How each lid goes on (requirement 22; test_plinth sweeps it). A front lid can move back only until its strip
# meets the column, and the right-hand lids pass under the motor bracket (z 75), so nothing hangs deep or hooks far.
REAR_LID_FIT = (4.0, 5.0, 10.0)      # rear edge raised this many degrees; set down this far back; carried in this high
FRONT_LID_FIT = (10.0, 1.75, 8.0)    # the same for a front lid (it comes in from the side)
LID_APRON = (23.5, -47.0, 19.0)      # the right-hand lids' edge beside the column's +X face stands back to this x
                                     # between these y, for the motor bracket's apron (x 20..22.4, y -45..17, 1 mm
                                     # above the deck): a lid under it could not lift. The motor turret covers the gap.
LID_STRIP_X = HALF                   # FL's strip in front of the column runs across to the column's +X face: its edge,
                                     # the drip tray's side and the column's face are one line, a REVEAL off FR and the turret
LID_LAP = 1.6                        # the drip lip under the seam between the front lids: a wedge on FR's edge, this
                                     # tall there (its top a whole layer under the deck's), falling at 45 degrees across
                                     # the reveal and on under FL's strip: the seam has a floor and the strip's free
                                     # end a seat. FR goes on before FL.
COLUMN_SLOT_CUT = SLOT_OPEN + 1.0    # the left-rear lid's cut-out at the column's -X slot is the slot's own width
COLUMN_SLOT_CUT_NX = 10.0            # ... and this deep from the column's face: eight switch cores turn down over
                                     # the bracket's 6 mm leg, a 4 mm throat
CABLE_ROOM = 1.0                     # what a cable keeps from an edge it passes but does not lie on
# The hood at the column's foot (requirement 24). The two signal cables leave the back slot's mouth on their bend,
# above the deck: between it and the foot of the back slot's cover strip they would stand in the open. A printed hood
# covers them and the cut-out they go down through: the covers' shell (WALL_SHELL, R_M on the two edges away from
# the column), its outer REVEAL_DEPTH a REVEAL over the deck and off the column's face, its inner part a liner that
# bears on the column's face and goes down into the cut-out, so neither joint gives a view of a cable. No fastener:
# the liner carries the end closures' crush rib (CLOSURE_RIB) against the cut-out's sides and end, in both rear lids.
# It goes on after both rear lids and comes off before either.
FOOT_HOOD_IN = SLOT_OPEN + 2 * CABLE_ROOM   # the hood's inside width: the mouth and CABLE_ROOM each side (a cable can lie
                                     # anywhere in the mouth)
FOOT_HOOD_RIM = (2.7, 0.45)          # its liner below the deck's top: how far down into the 3 mm deck, the lead-in chamfer
                                     # round its foot (half the liner's wall: the chamfer and the land left are both a line wide)
SIGNAL_CUT = (FOOT_HOOD_IN + 2 * (WALL_SHELL - REVEAL_DEPTH + CLOSURE_RIB[2]), 16.0)   # the rear lids' shared cut-out
                                     # behind the column's back slot: wide (the hood's inside, its liner and a crush
                                     # rib each side), deep from the column's face (the liner's rear wall keeps
                                     # CABLE_ROOM off the largest cord where it passes under the liner's foot)
LID_SCREW_Z = 35.0
LID_PAD_T = 4.0                      # inner pad on the tray wall at each lid screw / pin: wall + pad = 7
LID_RIB = (2.0, 8.0)                 # crossing ribs under each deck: width, depth (z 34..42; contents stay below 33)
LID_RIB_REAR = (98.0, 98.0)          # |x| of the rear lids' Y rib, y of their X rib: the bay's centre
LID_RIB_REAR_RL_X = 111.0            # RL's Y rib: |x|, beside the P2 module and the usb_block, P2_ROOM off the card
LID_RIB_FRONT = (98.0, -88.0)        # |x| of the front lids' Y rib (between the two controls), y of their X rib
LID_RIB_HEADROOM = 3.0               # a rib is cut back where anything in the bay comes this close under it (K1: req 25)
LID_RIB_GAP = 2.0                    # ... to this far outside that part's footprint
LID_RIB_MIN = 15.0                   # a shorter leftover piece is dropped
LID_CHANNEL_RIB_Y = (-19.0, 14.5)    # a rib at |x| LID_RIB_REAR[0] under each rear lid's strip over the X beam: it
                                     # stops REAR_LID_FIT's slide short of the rear tray's seam wall
LID_STRIP_RIB = (-30.0, -20.0, 19.0)   # FL's strip: a rib along X at this y, from x to x (clear of the corner bracket)
MOTOR_CABLE_SLOT = (60.0, 68.0, 5.0)   # RR lid: x0, x1, rear end (y); open at the lid's front edge (y -20). Inside
                                     # MOTOR_LEAD_WINDOW (x 55..90, y -30..5), under the motor turret (req 48)
# The grommet in that slot (requirement 24). The motor's leads go plumb through the deck inside the turret, whose
# skirt stands a REVEAL over the deck: square-on from the front and from +X they would show through that reveal. A
# printed grommet is pressed into the slot's closed end the way the hood is into its cut-out: the hood's liner and
# crush ribs in the deck's thickness (FOOT_HOOD_RIM, CLOSURE_RIB), and a kerb on the deck round the leads, higher
# than the reveal. A slit down its side toward the column lets the leads in sideways, one at a time; the column
# stands in that view. It goes in after the right-rear lid and before the turret.
LEAD_KERB = (3.0, 2.0)               # the kerb: its height over the deck, its seat on the deck beyond the slot's edges
TIE_BRIDGE = (6.0, 3.0, 4.0, 2.5)    # harness anchor beside each notch: tie slot length, bar height, gap, bar thickness
TIE_BRIDGE_DROP = 8.0                # bar top this far under the notch floor
TIE_WEB = 2.0                        # where the anchor is a window through a wall, a fin or a plate: what is left
                                     # between the window and the edge the cable lies on
SIGNAL_CABLE_BEND = 33.0             # the shielded force cable's least bend: 10 x its 3.25 mm (req 66); the encoder's cord
                                     # bends at ENC_LEAD_BEND
NOTCH_RLQ = (60.0, 90.0, 13.0)       # RL's spoke-side wall, where those two cables come in on their second bend:
                                     # y0, y1, floor z (deeper than NOTCH: they arrive low, under the lid's ribs). The
                                     # fin they are tied on stands CABLE_ROOM above this floor: they bear on its web only
# drip tray
DRIP_HALF_W, DRIP_Y1, DRIP_WALL = HALF, -61.0, 2.4      # 40 wide, like the cross under it

# The head. The arm runs y ARM_FRONT..ARM_REAR with a corner bracket (BRACKET_*) under its
# rear (arm_bracket). The cell hangs from a saddle: a ring round the arm's front end whose strap
# bears DOWN on the arm's top, so the cell's moment bears on aluminium in compression, not on one
# screw. The DS2 Addon sits components-up on a carrier bolted to the arm's top slot, which also
# carries the tie points of the cell leads and the force cable; the head cap closes over it all
# and holds nothing, so it lifts off without unplugging a lead (requirement 65).
# The measured profile (docs/extrusion.md) is flat only within FLAT_HALF of each face's centre
# line and open within SLOT_OPEN / 2 of it: every face that bears on the arm or the column lies
# between the two (test_top checks each one).
FLAT_HALF = HALF - EXT_R           # 15.5
ARM_REAR = 60.0                    # the arm's rear end
ARM_BRACKET_SCREW_Y = 40.0         # arm-bracket M5 into the arm's bottom slot (and at z c-20 into the back slot)
CELL_PLATE_FRONT = ARM_FRONT       # the ring's cheeks and strap bear on the arm from its cut end back
SADDLE_END_WALL = (2.0, 1.0)       # the wall that closes the ring's front over the arm's cut end: its thickness, and how far
                                   # it stands off that end (the arm's cut tolerance, and the saddle's way back to its Y stop)
CELL_PLATE_CHEEK_Y1 = -56.0        # the ring (cheeks + strap) runs y CELL_PLATE_FRONT..this: it stops short of the cell's
                                   # front countersunk screw, so a straight key reaches that screw past the strap
# The saddle on the arm is the machine's ONE adjustable joint (req 39): it is clamped in Z only (one M5 down
# through the strap, one up behind the cell), so tightening never drags it sideways. Its cheeks and its key
# stand SADDLE_CLEAR off the arm: X +-0.55, yaw +-1.1 degrees (the 58 mm key), Y free forward and
# SADDLE_Y_STOP back (its rear end then meets the column's front face).
SADDLE_CLEAR = 0.55
SADDLE_Y_STOP = 0.8
SADDLE_Z_CLEAR = 0.3               # the ring's inner height over the arm's: relieved under the arm in front of the clamp pad
CELL_PLATE_CHEEK_T = 5.45          # cheek wall (|x| 20.55..26)
CELL_PLATE_STRAP = (5.0, 6.9, 7.0) # strap over the arm's top: thickness (5: under 1 MPa at 10 N even as a bare cantilever,
                                   # requirement 44); its centre rib's height (the M5's head-to-face, as at the cap tubes)
                                   # and half-width
CELL_PLATE_SCREW_Y = -66.0         # the strap's M5 x 16 into the arm's top slot
CELL_PLATE_PAD = 25.0              # the plate clamps the cell only this far from its fixed end
CELL_SIDE_CLEAR = 1.0              # cell channel clearance each side over the flexure
CELL_PAD_CLEAR = 0.2               # ...and beside the clamp pad only (req 38: the countersunk screws centre the cell,
                                   # these walls bound its yaw)
CELL_LEAD_SLEEVE = 1.0             # the cell's leads lie along its +X side in a potted sleeve that ends 5 mm from the
                                   # fixed end: how far it stands off the cell (0.98 in the model). Its room beside the
                                   # cell is CELL_SIDE_CLEAR wider than this at the channel's full depth, so a sleeve
                                   # up to 1.7 proud goes in, and the lane still takes a 3.3 bundle beside it (test_top)
CELL_LEAD_BOSS = (5.6, 1.5)        # the channel's +X wall stands this far off the cell beside the clamp pad (a lane for the
                                   # sleeve and the largest bundle folded back beside it, 0.3 each side), and hugs the
                                   # cell only for this length next to the fixed end
# The cell's own leads (requirements 64, 68). They fold back at the sleeve's end, run forward beside it and turn
# into a bay under the saddle, where a clamp holds them: on the cell's FIXED end, two quarter turns of slack after
# the sleeve. From the clamp they turn up behind the ring's +X cheek and rise beside the arm, inside the cap's
# skirt, to a tie on the carrier and over into J2.
CELL_LEAD = (2.5, 6.0)             # the four leads as one bundle: its diameter (four 1 mm leads lie 2.4 across), the radius
                                   # its two formed ends are laid at (6 x a 1 mm lead). The size is on no drawing, so
                                   # nothing printed is sized by it alone: see CELL_LEAD_D_MAX
CELL_LEAD_D_MAX = 4.0              # the largest that bundle is taken to be (harness.largest): every way it lies in is
                                   # sized for this, and the clamp grips anything from CELL_LEAD[0] to this
CELL_LEAD_BEND = CELL_LEAD[1] + CELL_LEAD_D_MAX / 2   # 8: its least bend where it is held at both ends, the turn up
                                   # between the clamp and the tie on the carrier: the inside lead keeps its own 6 x, so
                                   # the largest bundle's centre line has half the bundle more (requirement 66)
CELL_LEAD_CHASE = (4.6, 1.2)       # where they rise behind the +X cheek: the chase's width (X), and the skin that carries the
                                   # cheek's outer face on behind the ring, to a reveal in front of the pod, to cover it
# The one cable clamp, where a tie has no room: a printed strap with a groove across one end, a heel at the other
# and an M3 between them. The screw tips the strap onto the cable; undo it and the cable lifts out uncut.
LEAD_CLAMP = (16.0, 6.3, 4.0)      # strap: length, width (the leads are straight across it), thickness
LEAD_CLAMP_NIP = 0.5               # its groove is this much shallower than the smallest bundle
LEAD_CLAMP_HEEL = CELL_LEAD_D_MAX - (CELL_LEAD[0] - LEAD_CLAMP_NIP) + LEAD_CLAMP_NIP   # 2.5: the heel stands this far
                                   # off the strap's face, so the strap tips up NIP onto the largest bundle before it
                                   # grips, and no further than the heel onto the smallest
LEAD_CLAMP_SCREW_L = 12.0          # M3 x 12 (the encoder plate's screw): through the heel and the skin into its nut
LEAD_CLAMP_SKIN = 1.6              # saddle left between the clamp's seat and its nut
# The DS2 Addon's carrier, on the arm's top behind the saddle: the board across the arm, components up, J2 (the
# cell) toward +X and J1 (the force link) toward the rear; a spine back along the arm with a fin the force cable
# lies on, over the arm's rear end on its least bend.
DS2_Y0 = CELL_PLATE_CHEEK_Y1 + 6.0 # the board's front edge
DS2_CARRIER_T = 3.0                # the plate under the board
DS2_STANDOFF = 4.0                 # plate -> board: the headers' 3 mm tails stand under the board
DS2_BOSS = 10.0                    # the two board bosses (square), each with a side-entry M3 nut slot
DS2_SCREW_L = 8.0                  # M3 x 8 down through the board into the boss's nut
DS2_EDGE = 1.5                     # the carrier starts this far behind the saddle's ring (the saddle's adjustment plus a margin)
DS2_LEAD_TIE = 13.0                # the cell leads' tie window in the carrier's front wall: its middle above the arm's top
DS2_FRONT_WALL = 27.0              # that wall's height over the arm's top. The carrier prints standing on it: with the key
                                   # under it, its face is over a quarter as wide as the carrier is long
DS2_SPINE = (-10.0, 12.5, 6.9, 58.0)   # the spine: x0, x1, thickness (its M5s' head-to-face, as at the cap tubes), rear end y
DS2_SCREW_Y = (10.0, 52.5)         # its two M5 x 16 into the arm's top slot: between the cap's tubes, and behind the rear one
DS2_KEY_Y = (18.0, 30.0)           # the spine's key in the top slot's mouth (the plate's runs under the board), between T-nuts
DS2_FIN_X = 10.0                   # the force cable's line along the arm: clear of the cap's tubes and of the top plate's lip
DS2_TIE_Y = (-3.5, 15.0, 50.0)     # the fin's three tie windows: at the jacket's end behind J1, midway, and on the bend
DS2_PLUG_H = 14.0                  # a 2.54 mm crimp housing on a header, above the header's plastic: the common housing is
                                   # 14 long. The cap takes one up to 14.4 with the largest leads' turn over it (test_top)
SIGNAL_CABLE_D = 3.25              # the shielded force cable, Alpha Wire 78106: 0.128 in nominal (SIGNAL_CABLE_BEND is 10 x
SIGNAL_CABLE_D_MAX = 3.48          # this, rounded up); 0.137 in, the most the maker allows and the substitute rule's bound
HEAD_CAP_H, HEAD_WALL = 37.5, 3.0  # the cap's top stands HEAD_CAP_H over the arm: the board, a crimp housing on its headers
                                   # and the largest leads' turn over it (test_top adds them up)
HEAD_HALF_X = HALF + SADDLE_CLEAR + CELL_PLATE_CHEEK_T + REVEAL + HEAD_WALL   # 30: the saddle's cheeks, the top plate and the
                                   # cable cover's walls clad the arm's sides in one plane (|x| 26); the skirts drop to the
                                   # arm's underside a REVEAL outside it, so the cap's underside is closed but for that reveal
HEAD_END_GAP = 8.0                 # the arm's rear end -> the rear wall's inner face: the force cable drops here into the
                                   # cable cover, 2.4 mm clear of the arm's end and of the cap's wall
HEAD_Y0 = ARM_FRONT - sum(SADDLE_END_WALL) - REVEAL - HEAD_WALL   # -87: the front wall stands a REVEAL off the saddle's
HEAD_Y1 = ARM_REAR + HEAD_END_GAP + HEAD_WALL       # 71
HEAD_TUBE_Y, HEAD_TUBE_D = (-10.0, 40.0), 14.0      # the cap's M5 x 16 down into the arm's top slot (the counterbore needs 14)
HEAD_SCREW_L = 16.0                # every M5 in the head is x 16 (cap tubes, saddle, carrier, the arm bracket's flanged button
                                   # heads; countersunk in the cell, the top plate and the cable cover)
SEAT_SKIN = 0.2                    # one layer left across a screw's hole where its seat prints as a ceiling: the seat is then
                                   # one bridge, and the screw pushes through the skin
HEAD_CAP_SCREW_HF = 6.9            # cap tube: head bearing face this far above the arm's top (M5 x 16 by tnut_length).
                                   # 6.9, not 7.0, at all three: an M5 x 16 then keeps TNUT_ENGAGE of thread at the deepest
                                   # lip measured (16 - 6.9 - 4.75 - 0.3 = 4.05)
# top_plate_nx locates the arm on the column (req 38): X by lying flat on both -X faces, Y by two stops.
TOP_PLATE_T = 6.0
TOP_PLATE_REACH = 56.0             # it comes this far down the column's -X face: three screws' worth. The switch brackets'
                                   # slot ends under it
COLUMN_STOP = (6.0, 6.0)           # its tab on the column's back face, where it passes the cable cover's wall just under the
                                   # arm bracket's foot: thickness (Y), height (Z). Inside the cover it grows into a pillar
                                   # that ends in the force cable's tie saddle (frame.tab_saddle): the thicker the tab, the
                                   # further back the pillar reaches, and both of the saddle's posts stand behind that
                                   # bracket's leg
ARM_STOP = (3.5, 10.0)             # its lip on the arm's rear end face, at the end of a finger along the arm's -X side
                                   # above the cable cover's wall: thickness (Y), reach past the -X face
COVER_Y0 = HALF + REVEAL           # cable cover: its -X wall starts 1 mm behind the column's back face (top_plate_nx ends at 20)
COVER_TOP = 28.0                   # its side walls run up the arm's sides to column_h + this, inside the cap's skirts;
                                   # the top plate's finger runs above the -X one
COVER_SCREW_Y = 40.0               # one countersunk M5 x 16 per side wall into the arm's side slots, flush: the skirts pass them
COVER_FRONT_SCREW_Y = -30.0        # ...and one more toward the front end of the +X wall, which runs on along the arm's side
                                   # over the pod, to the pod's front plane (the top plate clads the -X side)
COVER_WALL = WALL_SHELL            # the cover's rear wall and slope
COVER_CABLE_GAP = 9.0              # the slope's inner face clears the arm bracket's corners by this: the force cable runs
                                   # down inside it, on the top plate's tie saddle; and the tail then leaves the slope more
                                   # than 2 mm under the top of the blind behind the -X reveal
COVER_TAIL = (6.0, ENC_LEAD_D_MAX + 0.6)   # the tail down the column's back face, over the encoder's cord until it is in
                                   # the slot: its inside half-width at the foot, its inside depth (the largest cord, 0.3
                                   # each side): it stands off the face where the cord crosses it
COVER_KEY = (SLOT_OPEN - 2 * FIT, 2.5, 5.0)   # key into the back-slot mouth inside the tail, between the cord's way in and
                                   # the force cable's: width (the house fit in the narrowest mouth measured), depth, least
                                   # height at its tip
RAIL_JIG = (50.0, 40.2, 12.05, 5.0, 15.0)   # rail jig: length, inner width (column), rail channel, wall, leg reach
                                   # (the legs bear on the side faces' flats, y -15.5..-5): the inner width is the
                                   # column across its flats, 40.0 as measured, + 0.2
# 8 mm slot cover strip (req 51): McMaster 5537T25, rigid, a cap on the face over legs in the slot mouth. How deep its
# legs reach is on no drawing, so nothing printed is sized by it: the cable cover's tail is as long as the deepest strip
# needs (SLOT_COVER_IN_MAX), and a shallower one only leaves the cord more room.
SLOT_COVER = (8.0, 1.5)            # its legs: width, how far they reach into the slot mouth: the strip drawn
SLOT_COVER_CAP = (8.8, 0.5)        # its cap: width (5537T25's drawing), how far it stands proud of the face (sourcing)
SLOT_COVER_IN_MAX = 2.9            # the deepest a strip may reach in: behind it the largest cord still has its air to the
                                   # floor the slot is seen to have. Every piece but those a cable turns out of the mouth
                                   # under (SLOT_COVER_IN_CABLE) keeps each cable its air at this depth (test_top)
SLOT_COVER_IN_CABLE = 1.8          # the deepest a piece a cable turns out of the mouth under may reach in
                                   # (frame.cable_pieces: the back piece, over the encoder's cord, and the lower -X piece,
                                   # over the switch leads); deeper legs leave the largest cord less than its air (test_top).
                                   # Trim those pieces' legs to this
SLOT_COVER_GAP = 1.0               # strip end to whatever sits on that slot
SLOT_COVER_MIN = 20.0              # shorter runs are left open
FOOT_STRIP_STOP = DECK_Z + 7.6     # the back strip's foot: the foot hood's roof stands a shell over it, 9 mm over the deck.
                                   # The cord comes down the cavity's middle and starts its bend out of the mouth where that
                                   # bend brings its largest size to the strip's inner face here (frame.back_slot_exit). Nothing
                                   # stands behind the mouth above the rear bracket's cut leg (z 26), so the bend can start this low

# --- CONSOLE ---------------------------------------------------------------------------
# Controls on the front bevels and the electronics in the rear bays. Bevel frame: u = +X, v = up the slant, w = out of the outer
# bevel face (w 0 outer surface, w -WALL_PANEL inner face), centred at (x, CTRL_YZ).
# The two 22 mm buttons, from McMaster-Carr's drawings: 8382K265, the E-stop (Sprecher + Schuh D7M-MT44MX11), and 8382K21
# in blue, the RESET. Each fits the 7/8 in (22 mm) panel cut-out: a fixing hole of 22.3 +0.4 and an anti-rotation key
# notch 3.2 wide, cut right THROUGH the panel, its bottom 24.1 from the far side of the hole. Neither page shows a lug,
# and with a through notch a unit fits with the standard lug or with none. Each reaches 1.813 in (46.05) behind the
# face its bezel bears on, its body 1.188 x 1.688 in (30.2 x 42.9) seen from behind, and clamps a panel up to 1/4 in.
ESTOP_X, ESTOP_CUT_D, ESTOP_KEY_W, ESTOP_KEY_FLAT = 140.0, 22.5, 3.2, 24.1
RESET_X, RESET_CUT_D = -70.0, 22.5   # the RESET button: x on the bevel, its cut-out
BUTTON_DEPTH = 46.05                 # the contact blocks' end behind the face a button's bezel bears on
BUTTON_BEHIND = BUTTON_DEPTH - WALL_PANEL   # ... behind the panel's rear face (the E-stop, on its legend, stands 1 less
                                     # deep; it is drawn as deep as the RESET)
BUTTON_BEHIND_MAX = 55.0             # ... and the deepest 22 mm unit each front bay takes there (test_console builds it)
BUTTON_BODY = (32.0, 44.0)           # each button's body behind the panel, u x v: the envelope round the drawings' 30.2 x 42.9
BUTTON_PANEL_MAX = 6.35              # the thickest panel a unit clamps (1/4 in): the bevel's wall, and under the E-stop the
                                     # legend with it
ESTOP_BEHIND = RESET_BEHIND = WALL_PANEL + BUTTON_BEHIND   # the contact blocks' end behind the OUTER panel face
BUTTON_LEADS = (21.5, 46.0)          # where the first floor saddle of each front bay stands from: v up the slant from
                                     # the button's axis (0.5 inside the end of the body), depth behind the outer panel
                                     # face, 0.05 short of the blocks' end. The saddle stands TIE_BESIDE behind it, 7.95
                                     # past the blocks' end: the room the button runs' cores (W6a, W6b, W7) are formed
                                     # in from the blocks to it, held to requirement 66 by test_harness
RESET_BEZEL_D = 29.7                 # the RESET's bezel on the panel face (1.17 in)
RESET_HEAD_H = 9.9                   # its flush head in front of the panel face (0.39 in)
RESET_LABEL_R = 16.25                # the re-arm label's near edge from the button's axis, 0.25 outside the largest bezel
                                     # the RESET's arrival check passes (32)
# The E-stop's collar on the panel is not dimensioned on its drawing. Nothing printed waits for it: Schneider's ZBY9101,
# the bought yellow dia-60 legend, is clamped under that collar, so the collar covers the legend's bore and the legend
# covers the panel out to 60. Its thickness and its bore are not published either: it is drawn 1 thick with a plain
# bore, and the model holds for the whole of the two ranges below.
ESTOP_LEGEND_D, ESTOP_LEGEND_T, ESTOP_LEGEND_BORE = 60.0, 1.0, 22.6
ESTOP_LEGEND_T_RANGE = (0.5, 3.0)    # ... with the 3 mm wall, inside what the E-stop clamps
ESTOP_LEGEND_BORE_RANGE = (22.0, 26.0)                    # from the head's own thread to well past any 22 mm cut-out
ESTOP_COLLAR_D = 30.0                # drawn only
ESTOP_HEAD = (39.7, 44.5)            # mushroom dia (1-9/16 in), its top in front of the face it bears on, the legend's (1-3/4 in)
ROCKER_X, ROCKER_CUT, ROCKER_WALL = -140.0, (19.4, 13.1), 1.6   # the power rocker: x, its cut-out u x v, the wall it clips in
ROCKER_POCKET = (25.0, 19.0)         # u x v, thinning the bevel to ROCKER_WALL from inside
ROCKER_BEZEL, ROCKER_BODY = (21.0, 15.0, 2.0), (18.5, 12.9, 19.5)   # E-Switch RA1113112R drawing (Wurth 471001264143
                                     # the second maker): bezel u x v x height, body u x v x depth behind the face
ROCKER_LEADS = 30.0                  # its 4.8 mm tabs with their receptacles crimped on reach this far behind the face
# MaD Edge v0.3 in RL (models/mad_edge_v03). EDGE_POSE places its STEP: Pos(x, y, z) * Rot(0, 0, angle), its
# connectors and the tools for its mounting screws clear of the RL frame-screw heads at |x| 30.
EDGE_MODEL = "mad_edge_v03/mad_edge.step"
EDGE_POSE = (-246.96, 27.905, -34.0, 90.0)
EDGE_PCB_T = 4.6                     # as its STEP is exported (the board file's stack-up adds up to 4.69) ...
EDGE_PCB_T_RANGE = (1.6, 4.6)        # ... and what a board house may build: its usual 1.6, to the file's. The board is
                                     # carried by its underside; what stands on it is drawn at the higher end
EDGE_HOLES = ((-41.86, 32.73), (-121.23, 45.05), (-41.85, 163.79), (-122.50, 163.79))   # at EDGE_POSE, from the STEP
EDGE_BOSS_D = 9.2                    # an M3 side-nut slot needs 2 x (3.35 + 1.2) of boss round it
EDGE_SCREW_L = 10.0                  # M3 x 10: through the 4.6 board an x 8 barely reaches the nut
J3_KICAD = (64.135, 153.035)         # P2 socket, KiCad coordinates
J1_KICAD = (32.385, 156.845)         # Prop Plug header (1x4, rot 180), KiCad coordinates: PROG
J4_KICAD = (121.285, 125.095)        # v0.3 control link (Micro-Fit 2x3: 3V3 TX RX GPO GPI GND): CTRL
J20_KICAD, J21_KICAD = (52.578, 202.565), (24.765, 202.565)   # encoder in (2x5), drive (2x5: J21.1 = SC_5V)
J25_KICAD = (36.06, 208.3)           # v0.3 encoder supply pass-through (1x3 2.54: VIN +V 0V)
# The other connectors the harness plugs (footprint origins in the v0.3 board file), for the strain-relief check.
J2_KICAD = (27.432, 132.4045)        # Main_Power (Molex SL 2-way)
J5_KICAD, J6_KICAD = (135.001, 152.6995), (135.001, 165.977)    # 5V_IO / GND_IO taps for the loops (Micro-Fit 2x2)
J7_KICAD, J8_KICAD = (135.001, 179.2545), (135.001, 192.532)   # the second 5V_IO / GND_IO pair
J9_KICAD = (6.985, 161.925)          # Force (Micro-Fit 2x3)
J13_KICAD, J16_KICAD = (87.545333, 206.196), (87.545333, 195.801)   # E-stop sense; upper soft limit (silk 'Door')
J14_KICAD, J15_KICAD = (102.87, 195.801), (102.87, 206.248)         # door link (silk 'ENDUpper'); lower soft limit
J17_KICAD = (118.364, 206.196)       # motor-power sense
J19_KICAD = (6.51, 131.445)          # a Micro-Fit 1x5 header the machine leaves unplugged: RL-S1 stands beside it
EDGE_PLUG_H = 15.4                   # a mated housing's top above the board's top, where its cores leave: drawn. It
                                     # gives the harness its lengths; no printed part is cut from it
P2_CARD = (7.0, 51.8, 36.8)          # P2-EC: Parallax gives the card 2.04 x 1.45 in (Y x Z). Its thickness over the
                                     # parts on both faces is drawn ...
P2_TOP_ABOVE_PCB = 41.8              # ... and so is its top over a 1.6 board: the card and 5 of its socket under it
P2_ROOM = (3.0, 15.0)                # no printed part is nearer the drawn card than this: on either face, over its top
# Rear slack (requirement 64). The 24 V jack and both host sockets face along X, each on the side wall of a port
# pocket inside its rear bay, under the lid: a plug lies along the rear wall, its cable turns its least bend toward the
# rear face, is tied on a saddle and leaves through a mouth in the rear wall. A tug stops at the tie, and nothing
# hangs behind the machine.
BRICK_LEAD = (5.5, 6.0)              # the brick's own lead: drawn, and the largest its buy row accepts
USB_CABLE_D = 4.0                    # a USB 2.0 cable, drawn
# Two host ports in RL, each a board's own socket, held in its opening by the printed usb_block. The app opens only
# CTRL and tells ports apart by USB VID:PID alone; opening PROG (the Prop Plug, FT231X 0403:6015) resets the P2. Each
# board lies flat along X, component face DOWN on two rails, its socket in a window of the block's plate, which faces
# -X over the Edge: the plugs lie along the rear wall and their cables turn into the strip beside the Edge, where the
# mouths are.
USB_SOCKET_X = -96.0                 # the socket plate's outer face (the pocket's side): the block stops short of
                                     # J14, the boards' leads within 40 mm of the bridge TB-RL-E5, and PROG's mouth
                                     # saddle's tie room clear of the 5 V DC-DC
USB_SOCKET_Y = 130.0                 # both sockets' axis: the plugs and the turns clear the P2 module and J4
USB_SOCKET_Z = {"prog": 0.0, "ctrl": 12.0}   # one over the other
HOST_AXIS_BAND = 0.3                 # a socket's axis may stand this far from where its maker's drawing puts it over
                                     # its board, across and up: the plate's windows take it
# CTRL: Adafruit 5335 CP2102N Friend (10C4:EA60, 3.3 V), from its board file (Adafruit-CP2102N-Friend-PCB) and the fab
# print in its guide. The receptacle's footprint is GCT's USB4105.
CTRL_ADAPTER = (17.78, 27.94, 1.6)   # the PCB: width, length, thickness (+-0.16); nothing on its bare face
CTRL_HOLES = (2.2, 2.032, 2.032)     # its two holes at the USB end: drill, in from each long edge, in from that end
USB_C_AXIS_ABOVE_PCB = 1.73          # the receptacle's axis over the component face (+-0.15)
USB_C_SOCKET = (8.94, 3.16, 7.35)    # its shell: wide, high (its top 3.31 over the face), deep
USB_C_MOUTH = (0.89, 0.74, 1.04)     # its mouth past the PCB's edge: drawn, least, most
# PROG: Parallax Prop Plug 32201 Rev E, from its guide and the two connectors' drawings (J1 Amphenol 10118194-0001LF,
# J2 Harwin M20-7910442R). Parallax gives the PCB's outline only: its thickness and the height over all are taken
# as ranges.
PROP_PLUG = (12.1, 23.5, 33.0)       # the PCB: width, length; the length over its two connectors (Parallax: about)
PROP_PLUG_PCB_T = (1.6, 0.8, 1.6)    # its thickness: drawn, least and most the block takes
PROP_PLUG_OVER_ALL = (4.6, 3.5, 5.0) # ... and its height over all: the same
MICROB_AXIS_ABOVE_PCB = 1.25         # the Micro-B's axis over the component face (+-0.2)
MICROB_SOCKET = (8.05, 3.0, 5.0)     # its shell: wide at the flared mouth, high, deep
MICROB_MOUTH = (0.7, 0.7, 1.6)       # its mouth past the PCB's edge: drawn (J1's drawing), least, most (a photo: 1.2 +-0.4)
PROP_HEADER = (10.41, 2.5, 8.5, 1.25)   # J2, the 4-way socket at the other end: wide, high, long, its axis over the face
# What plugs in from outside: the largest overmold each standard allows (USB Type-C 2.x, 3.2.2: 12.35 x 6.5; Micro-USB
# 1.01: 10.6 x 8.5), and the longest the buy rows accept. Each cable's device plug is threaded in through its mouth in
# the rear wall, on the cable's own line, so a mouth passes the overmold. The plate's opening takes the overmold wherever
# the board's socket stands: HOST_AXIS_BAND across and up, and across also the PCB's play in its grooves. Its corners
# are square, so at every corner of that band the overmold's corner has the room.
USB_C_PLUG = (12.35, 6.5, 26.0)      # wide, thick, long with its strain relief
USB_MICROB_PLUG = (10.6, 8.5, 28.0)
USB_C_OPEN = (15.0, 9.0)             # CTRL's opening: the overmold with the band and a millimetre round it
USB_MICROB_OPEN = (12.0, 9.2)        # PROG's: the overmold with the band and the groove play, and no more (the block's
                                     # foot is over the Edge)
HOST_MOUTH = {"ctrl": USB_C_OPEN, "prog": (11.6, 9.2)}   # each cable's mouth in the rear wall: PROG's passes the
                                     # overmold with 0.5 across and 0.35 up
# The brick's barrel plug (Mean Well GST60A24-P1J: 5.5 x 2.1 x 11, its overmold not dimensioned), drawn. The jack's
# pocket takes any overmold up to PLUG_24V_MOST: a longer one leaves its lead a tighter turn to the same mouth, 4 x
# the lead at the longest.
PLUG_24V_L = 40.0                    # with its strain relief, from the jack's mouth
PLUG_24V_D = 12.0                    # its overmold's diameter
PLUG_24V_MOST = (52.0, 16.0)         # the longest and the fattest
# Drive-side supply: one isolated SIP8 DC-DC fed from SW (after the rocker, before K1, never TB6600 V+), Mean Well
# SPBW03F-05; Traco TMR 3-2411 and RECOM RS3-2405S are the same body and pin-out. It is REGULATED: SC_5V feeds U24, an
# AM26LS31C, whose supply may not pass 5.25 V. It also feeds the encoder (J25.1 VIN; rated 5-24 V). One body for all
# three makers: length, thickness, height, each +-0.5 by their drawings.
DCDC_5V = (21.8, 9.2, 11.1)          # SPBW03F-05, 3 W -> J21.1 SC_5V and J25.1 VIN
DCDC_PIN_L = 4.1                     # pin length out of the long edge
DCDC_PIN_ROW = 3.5                   # the pin row from the marked face (the face away from the carrier)
DCDC_PINS = {1: "-Vin", 2: "+Vin", 3: "remote", 6: "+Vout", 7: "-Vout"}   # SIP8 on 2.54, pin 1 at the body's -Y end;
                                     # pins 5 and 8 are not connected
DCDC_FENCE_CLR = 0.55                # the carrier's stubs round a module: its +0.5 tolerance still fits
# The RL carrier (one print) with the DC-DC hangs on the bay's outer side wall, in the free strip beside the Edge but
# off its floor. A plate in the wall's plane, RL_CARRIER_PAD off it on three wall pads (the ties close behind it), four
# M3 x 8 in from the bay into side-entry nuts. Its +X face has two SIP8 pockets: the DC-DC lies in one, pins up; the
# other stays empty.
RL_CARRIER_YZ = (98.0, 169.5, -10.0, 25.0)            # y0, y1, z0, z1
RL_CARRIER_T, RL_CARRIER_PAD = 3.0, 6.0               # plate thickness; wall pad: skin 1.6, nut slot 2.8, 1.6 behind
RL_CARRIER_SCREWS_YZ = ((104.0, 0.0), (104.0, 12.0), (138.5, 0.0), (159.0, 1.2))   # clear of the modules and their
                                                      # ties; the front pad's two, one over the other, stop the plate
                                                      # rocking on its line of pads
RL_EMPTY_POCKET_YZ, RL_DCDC_5V_YZ = (124.3, 11.0), (152.7, 11.0)   # the pockets' middles: a 1.5 mm web between
                                     # their tie slots
RL_CARRIER_TAB = (14.0, 6.0)         # the tab on the carrier's top edge behind the empty pocket: wide, high. Its tie
                                     # window stands over where a module's pins' tips would be
# RR power bay
TB6600_BOX = (26.0, 122.0, 48.0, 118.5, -32.0, 5.5)   # fins down; ALL terminals on the -Y face (one face in the model)
TB6600_RIB_Y = (59.25, 117.0)        # ribs under the outer fin and the heatsink side plate, never between fins
TB6600_TIE_X = (36.0, 112.0)         # zip ties clear of the terminal span x 44..104
TIE_ARCH = (10.0, 8.0, 6.0)          # printed tie arch on a floor: x, y, height; the tie U-turns under its bridge
TIE_TUNNEL = (4.5, 2.5)              # the arch's tunnel (runs along Y): width x height, for a 3.5-3.7 mm tie
TIE_ARCH_GAP = 1.5                   # arch to the TB6600's face: room for the strap's two layers
DIN_RAIL = (126.0, 171.0, 107.5)     # x0, x1, y centre: a 45 mm cut, 1 mm off the outer wall; K1's rear end stands
                                     # clear of the bundle on the fuses' saddle behind it
DIN_RAIL_SCREW_X = (135.0, 160.0)    # each 5.5 mm into one of the rail's slots
DIN_RAIL_SLOT = (6.3, 18.0, 25.0)    # a slotted TS35's web slots: width, length, pitch (the din_rail record's arrival check)
DIN_NUT_SKIN = FLOOR_T - NUT_H["M3"] - CLOSURE_RIB[0]   # 0.8: the floor skin over a floor nut's pocket (entered from
                                     # the floor's underside), with the keeper ridges' width under the seated nut
FLOOR_SCREW_L = 6.0                  # M3 x 6 for the DIN rail and the Wago holder: with its head DIN_SCREW_STACK or
FLOOR_SCREW_STACK = 2.0              # FLOOR_SCREW_STACK (the holder's base) over the floor top it runs through the nut and
                                     # ends inside the floor
DIN_WASHERS = ((9.0, 0.8), (7.0, 0.5))   # under each rail screw's head, from the web up: an ISO 7093-1 M3 (9 mm, it spans
                                     # the rail's 6.3 slot), then an ISO 7089 M3: dia, thickness
DIN_SCREW_STACK = 1.0 + sum(t for _, t in DIN_WASHERS)   # 2.3: the rail's web and the two washers
K1_SIZE = (14.0, 91.1, 71.4)         # Finder 38.52 on the rail, after the 38 Series outline drawing
K1_X0 = 140.0               # K1's -X face on the rail
F1_SIZE = (6.2, 57.8, 68.1)          # Phoenix UT 4-HESI (5X20) 3046032, its drawing: F1 T3.15A motor, F2 T2A SW
F1_X0 = 156.0               # F1's -X face on the rail
F2_X0 = 162.2                        # F2 beside F1, 3.6 clear of the outer wall's inner face
# Inrush: 2.2 ohm 3 W wirewound in series with TB6600 V+ after K1 11-14, on two floor saddles + a tie arch.
R_INRUSH = (16.0, 6.0, 4.0)          # body length and dia: the largest its buy row accepts (a Vishay AC03 is 13 x 4.8
                                     # at most; a tie draws a smaller body down onto the arch); lead stub drawn
R_INRUSH_XYZ = (145.2, 35.0, -30.5)  # body centre (axis along X), in front of K1: its east lead ends a forming bend
                                     # inside the outer wall's saddle line, its west lead looks along the driver's lane
WAGO_221 = (18.7, 8.3, 18.6)         # 221-413: width, height, depth; stood entries-up in the holder. WAGO's sheets
WAGO_221_MOST = (18.8, 8.4)          # give 18.7 x 8.3 and 18.8 x 8.4: drawn at the first, the holder takes both
WAGO_GRID = (4, 2)                   # junction X1, eight 221-413: SW x 2, 0 V x 3 and the relay chain's joints N1..N3
WAGO_GAP = (3.0, 1.2)                # between neighbours in a row (half the pitch is then a tie slot's clear length and
                                     # a 0.75 mm2 core's forming bend, with 0.6 over), between the two rows
WAGO_LEVER = 13.0                    # an open 221 lever stands this far out of its face: read off WAGO's photo (it
                                     # gives no figure). The bay is clear for WAGO_LEVER_MOST
WAGO_LEVER_MOST = 13.5
WAGO_HOLDER_C = (88.0, 143.1)        # holder centre, behind the TB6600, levers facing +-Y
WAGO_SCREW_X = (40.5, 135.5)         # two M3 x 6 down into floor nut pockets, in lands at the holder's ends
WAGO_SHELF = (6.5, 3.0, 2.5, 1.0)    # the tie shelf behind the rear row: its top above the Wagos' tops (a 0.75 mm2 core
                                     # turns down into an entry on its forming bend), its thickness, the fence that
                                     # carries it, the fence off the bay's rear wall
# 24 V in: a Same Sky PJ-005A panel jack (its rev 1.09 drawing; Switchcraft 722A takes the same hole) for the brick's
# 5.5 x 2.1 mm barrel plug, in the fin of the printed jack_block over the Wago holder, facing +X: the plug lies along
# the RR rear wall. The fin's panel is clamped between its flange and its nut; the cores leave the lugs toward -X.
DC_JACK_BUSH = (7.94, 5.7)           # its 5/16-32 bushing: dia, length out of the flange
DC_JACK_FLANGE = 10.8                # the flange's dia, located by a pocket in the fin
DC_JACK_BEHIND = (8.0, 10.0, 15.5, 8.3)   # behind the flange: the solder lugs' width (Y), height (Z) and their tips'
                                     # depth, and the round body's length (the lugs stand on beyond it); the cores
                                     # leave at the tips, by their holes (one that left nearer would lie through a lug)
DC_JACK_BODY_D = 10.8                # the round body's dia
DC_JACK_NUT, DC_JACK_WASHER = (10.8, 2.0), (10.9, 0.5)   # its nut: across corners, thick; its washer: dia, thick
DC_JACK_PANEL = 2.0                  # the fin's panel it clamps
DC_JACK_Z = 14.0                     # its axis: the pocket's floor stays over the Wago shelf's ties and K1's rear cores,
                                     # the plug over the TB6600
LOUVRE = (60.0, 126.0, -30.0, -2.0, 3.0, 6.0)        # RR rear wall: x0, x1 (first..last slot start), z0, z1, width, pitch:
                                                     # twelve slots behind the Wagos, under the jack_block (the bay
                                                     # holds about 2 W); the wall east of them is whole for the
                                                     # relay's and the fuses' tie saddles
FRAME_BOND_X = -160.0                # RL frame bond, clear of the Edge's front connectors
# Harness (requirements 64, 65, 66). Every tie saddle is one TIE_BRIDGE bar, on a floor or a wall, with the cable
# along the bar. Each station that is a cable's last tie faces the terminal it relieves: the cores leave it along
# the bar, run TIE_CLEAR straight past its post and reach the terminal in one or two bends, none sharper than a
# quarter turn and none tighter than LEAD_FORM, within 40 mm in a straight line and 80 mm along the core.
TIE_POST, TIE_ROOM = 2.0, 12.0       # each of a saddle's two posts, along the bar; kept clear over the bar for the
                                     # bundle and the tie's head
TIE_CLEAR = TIE_BRIDGE[0] / 2 + TIE_POST + 0.5   # a cable is straight this far either side of a saddle's middle ...
TIE_WINDOW_CLEAR = TIE_BRIDGE[0] / 2 + 0.5       # ... and of a tie window's (no posts)
TIE_EASE = 0.5                       # a station stands this much further from its terminal than the clear length and
                                     # the forming bend ask: an end is formed by hand
HOOKUP_D = {0.25: 1.3, 0.34: 1.6, 0.75: 2.3}     # hook-up wire over its insulation, by copper mm2: the thin-insulation
                                     # 24 AWG signal wire, laid at its check's bound; UL 1007's 22 AWG; and an
                                     # H05V-K 0.75 (an 18 AWG UL 1007 is 2.1). A tie takes what is less
LEAD_FORM = {mm2: 3.0 * d for mm2, d in HOOKUP_D.items()}   # the bend a single core is formed at between its last tie
                                     # and its terminal: 3 x its diameter (requirement 66)
LEAD_BEND = {mm2: 6.0 * d for mm2, d in HOOKUP_D.items()}   # ... and the least bend of a core between two ties: 6 x
ROCKER_PAIR = (2.0 * HOOKUP_D[0.75], LEAD_BEND[0.75] + HOOKUP_D[0.75])   # the rocker's two 0.75 mm2 cores side by side:
                                     # the pair's width, and the least bend of its centre line (6 x a core plus half
                                     # the width, so the inside core keeps its own 6 x)
TB6600_LANE = (10.5, 15.0)           # the driver's floor saddles stand on two lanes this far in front of its terminal
                                     # face (signal on the near one, power on the far one), clear of its own tie
                                     # arches; a core rises from its lane and turns in to its terminal
MOTOR_LEAD_D = 1.4                   # one of the motor's own four leads, drawn: a NEMA 17's are UL 1007, 24 to 22 AWG
                                     # (up to 1.6). The grommet's slit takes each of them, one at a time
MOTOR_LEAD_MOST = 1.6
MOTOR_LEAD_FORM = 3.0 * MOTOR_LEAD_D # its forming bend
MOTOR_BUNDLE = (2.42 * MOTOR_LEAD_D, (6.0 + 1.21) * MOTOR_LEAD_D)   # the four laid together: the bundle's diameter, and
                                     # the least bend of its centre line (6 x a lead plus half the bundle)
ROCKER_W2_Y = -78.0                  # the rocker pair's second wall saddle, under the front lid screw's pad: the pair
                                     # then runs 37 mm from the first and 67 mm on to the notch (requirement 65's 120)
TIE_BESIDE = 8.0                     # a floor saddle beside a control's contact block
TIE_EDGE_Z, TIE_EDGE_Z_FRONT = 12.0, 4.5   # bar centres of the wall saddles beside the Edge's rows: on the spoke-side
                                     # wall; on the X-beam-side wall (lower: the notch bridges stand above). Those on
                                     # the rear wall stand level with the notch bridges, so a bundle runs level from a
                                     # bridge round the bay's corner onto them
TIE_POST_Z = -8.0                    # bar centre of the saddle on a post in front of J4, beside the Edge's west edge
TIE_POST_OFF = 4.15                  # ... and its bar's centre line west of that edge
TB6600_TERMINAL_X = {"signal": (46.0, 72.0), "motor": (77.0, 92.0), "power": (97.0, 102.0)}   # spans along its
                                     # -Y face with the signal block at the -X end: the model's terminal row. DFRobot's
                                     # DRI0043 page gives the case, 96 x 71 x 37, and neither the terminals' pitch nor
                                     # their order
TB6600_ORDERS = ("signal west", "signal east")   # so a driver may come with its signal block at either end of the row:
                                     # the bay is laid for both, the second the first mirrored about the case's middle
DIN_TERMINAL_Z = (-30.0, 25.0)       # where K1's terminals may be, at its two ends: anywhere up its body. Its saddles sit
                                     # at mid-height, within reach of this whole range
FUSE_TERMINAL_Z = (-27.5, 9.0)       # ... and a fuse holder's two: in the lower two thirds of its height (the hinged
                                     # fuse carrier takes the top), from 5 mm over the rail: the whole of it in reach
