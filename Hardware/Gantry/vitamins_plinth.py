"""Bought and cut parts of the Cross Plinth, placed in machine coordinates.

The skeleton is a 4040 cross under the column: one 340 mm X beam and two 150 mm spokes,
butted against the beam's front and back faces. Four 80/20 40-4302 corner brackets, painted black, tie
the column's foot to it, one on each face; the rear one's upright leg is cut down to let the
signal cables out over it. Two cuts of one steel flat, blackened, one under the X beam and
one on its top at the -X end, are the ballast; a 3M Bumpon pad is bonded under each printed
foot (parts/plinth.foot). The four extrusion ends are closed by printed end closures
(parts/plinth.py).

Each part is drawn from its defining part's drawing or listing (sourcing.py); the arrival
checks there hold each delivery to the band the printed parts take.
"""

import math
from functools import lru_cache

from build123d import Cone, Cylinder, Location, Part, Pos, Rot
from OCP.BRepGProp import BRepGProp
from OCP.GProp import GProp_GProps

from geom import bore, box, cyl_x
from hardware import Fastener as F, tnut_length
import params as P
import vitamins as V

H = P.HALF
Z0, Z1 = -P.EXT, 0.0                     # skeleton z range


# --- extrusions (the real slot-8 section, from vitamins._profile_face) ---------------
def xbeam() -> Part:
    """4040 x 340 along X, x -170..170, y +-20, z -40..0. The column stands on its top centre."""
    return V._extrusion(P.XBEAM_LEN, Location((-P.XBEAM_LEN / 2, 0.0, -H), (0, 90, 0)))


def spoke(side: int) -> Part:
    """4040 x 150 along Y, butted against the X beam's front (side -1) or back (+1) face."""
    y0 = -H - P.SPOKE_LEN if side < 0 else H
    return V._extrusion(P.SPOKE_LEN, Location((0.0, y0, -H), (-90, 0, 0)))


def spoke_f() -> Part:
    return spoke(-1)


def spoke_r() -> Part:
    return spoke(+1)


# --- corner brackets at the column's foot ----------------------------------------------
# 80/20 40-4302: an extruded L, 40 x 40 legs, 36 wide, 6 thick, one 8.3 hole per leg 20 from
# the heel, no gussets (the open sides let a key reach both screws). Painted black: the one on
# the column's -X face shows down the left-rear lid's slot cut-out. The one on the back face has
# its upright leg cut to REAR_BRACKET's height: the signal cables leave the back slot over it.
_POSE = {"px": 0, "py": 90, "nx": 180, "ny": 270}     # rotation about Z from the +X pose
BRACKETS = tuple(_POSE)
REAR = "py"


def _rot_pt(p, deg):
    x, y, z = p
    k = (deg // 90) % 4
    for _ in range(k):
        x, y = -y, x
    return (x, y, z)


def _rot_dir(d, deg):
    x, y, z = _rot_pt(d, deg)
    return (int(round(x)), int(round(y)), int(round(z)))


def _rot_slot(slot: str, deg: int) -> str:
    if slot == "z" or (deg // 90) % 2 == 0:
        return slot
    return {"x": "y", "y": "x"}[slot]


# The length tnut_length picks for the leg, like every other screw into a slot: its tip stays
# inside the depth the photo shows the slot open to. The coin hid the slot's floor, so a screw
# one stock size longer could bottom on it and leave the column's foot loose while feeling tight.
# The head is a flanged button (ISO 7380-2): its 11.8 flange spans the leg's 8.3 hole, no washer.
BRACKET_SCREW_L = tnut_length(P.BRACKET_T)


def _bracket(up: float) -> Part:
    """A 40-4302 in the +X pose with its upright leg `up` tall."""
    L, W, T, hole = P.BRACKET_LEG, P.BRACKET_W / 2, P.BRACKET_T, P.BRACKET_HOLE
    b = box(H, H + T, -W, W, 0.0, up) + box(H, H + L, -W, W, 0.0, T)
    b -= bore("x", H - 0.1, H + T + 0.1, 0.0, hole, P.BRACKET_HOLE_D)
    return b - bore("z", -0.1, T + 0.1, H + hole, 0.0, P.BRACKET_HOLE_D)


def upright(pose: str) -> float:
    """How tall the bracket on the column face `pose` stands: the rear one is cut."""
    return P.REAR_BRACKET[2] if pose == REAR else P.BRACKET_LEG


def corner_bracket(pose: str, before: tuple[str, ...] = ()) -> Part:
    """Bracket on the column face `pose`: vertical leg on the column face (z 0..40, the rear
    one's cut to REAR_BRACKET's height), horizontal leg on the X beam (px/nx) or a spoke's
    top (ny/py). One flanged button-head M5 per leg into a T-nut."""
    T, hole = P.BRACKET_T, P.BRACKET_HOLE
    n = BRACKET_SCREW_L
    fs = [F("M5", (H + T, 0.0, hole), (-1, 0, 0), n, entry=(H, 0.0, hole), slot="z", before=before, button_flange=True),
          F("M5", (H + hole, 0.0, T), (0, 0, -1), n, entry=(H + hole, 0.0, 0.0), slot="x", before=before,
            button_flange=True)]
    deg = _POSE[pose]
    part = Rot(0, 0, deg) * _bracket(upright(pose))
    part.fasteners = [F(f.size, _rot_pt(f.head, deg), _rot_dir(f.dir, deg), f.length, entry=_rot_pt(f.entry, deg),
                        slot=_rot_slot(f.slot, deg), before=f.before, button_flange=f.button_flange) for f in fs]
    return part


SLAB = 0.02                              # mm: the thickness of a slice a section is measured on


@lru_cache(maxsize=None)
def upright_section(up: float) -> tuple[float, float]:
    """What a 40-4302's upright leg, `up` tall, has to carry the column with: (the least section
    of the leg between the base leg and its screw, mm2; how much of the ring under the screw's
    flange lies on the leg, 0..1). Both measured on the solid. The column's pull goes in under
    the flange and down that length of leg to the base; the leg above the flange carries
    nothing."""
    T, W, hole = P.BRACKET_T, P.BRACKET_W / 2, P.BRACKET_HOLE
    b = _bracket(up)
    heights = [T + (hole - T) * k / 8 for k in range(9)]
    least = min((b & box(H, H + T, -W, W, z - SLAB / 2, z + SLAB / 2)).volume / SLAB for z in heights)
    flange = P.FLANGE_HEAD["M5"][0]
    ring = cyl_x(H + T - SLAB, H + T, 0.0, hole, flange) - cyl_x(H + T - 2 * SLAB, H + T + SLAB, 0.0, hole, P.BRACKET_HOLE_D)
    return least, (b & ring).volume / ring.volume


def bracket_share(pose: str) -> float:
    """The bracket on the column face `pose` as a fraction of an uncut 40-4302, to the foot
    joint: its upright leg's carrying section and its screw's seat, against the uncut leg's."""
    (a, seat), (a0, seat0) = upright_section(upright(pose)), upright_section(P.BRACKET_LEG)
    return a * seat / (a0 * seat0)


def foot_joint() -> dict[str, float]:
    """The column's foot joint tipping toward each side ('+X', '-X', '+Y', '-Y'), as a multiple
    of one bolted 4040 corner with one extruded bracket (loadtrain.JOINT_K: the bracket on the
    face that lifts, its screw the column's whole width from the edge it turns on). Every
    bracket here is that bracket, so each counts by the square of its column screw's distance
    from the edge the column turns on (one on the face that lifts for one, one on a side face
    for a quarter, one on the face that goes down for nothing) times bracket_share: the cut
    one counts for what is left of it."""
    at = {p: _rot_pt((H, 0.0, 0.0), deg) for p, deg in _POSE.items()}
    return {name: sum(bracket_share(p) * ((H - (x * ux + y * uy)) / P.EXT) ** 2 for p, (x, y, _) in at.items())
            for name, (ux, uy) in {"+X": (1, 0), "-X": (-1, 0), "+Y": (0, 1), "-Y": (0, -1)}.items()}


# --- ballast --------------------------------------------------------------------------
STEEL = 7.85e-6                          # kg/mm3


def _csk(x: float, z_head: float, up: int) -> Part:
    """An ISO 10642 M5 countersink and clearance hole through a bar at (x, 0), the head's
    face at z_head, the shank toward `up` (+1 / -1)."""
    cd, d = P.CSK_D["M5"] + 0.2, P.CLR["M5"]
    h = (cd - d) / 2
    t = P.BALLAST[2]
    hole = bore("z", z_head - up * 0.1, z_head + up * (t + 0.1), x, 0.0, d)
    cone = Cone(cd / 2 + 0.05, d / 2, h + 0.1) if up > 0 else Cone(d / 2, cd / 2 + 0.05, h + 0.1)
    return hole + Pos(x, 0.0, z_head + up * (h / 2 - 0.05)) * cone


def ballast(bench: bool = True) -> Part:
    """Steel flat 5/8 x 1-1/2 in x 330 under the X beam (1.57 kg), 5 mm inside each beam end,
    two countersunk M5 x 25 ISO 10642 up into T-nuts in the beam's bottom slot. Fitted on the
    bench, before the trays. It hangs under the trays' bottom line, its ends 10 mm
    inside the plinth's side faces behind the end closures' feet: blacken the whole flat
    (cold blue or matte black paint), so what shows under the plinth is as dark as the feet."""
    lx, ly, t = P.BALLAST
    zb = Z0 - t
    xc = P.BALLAST_X
    b = box(xc - lx / 2, xc + lx / 2, -ly / 2, ly / 2, zb, Z0)
    fs = []
    n = tnut_length(t)
    for s in (-1, 1):
        x = xc + s * P.BALLAST_SCREW_X
        b -= _csk(x, zb, +1)
        fs.append(F("M5", (x, 0.0, zb), (0, 0, 1), n, entry=(x, 0.0, Z0), slot="x", countersunk=True, bench=bench))
    b.fasteners = fs
    return b


def ballast_top(before: tuple[str, ...] = ()) -> Part:
    """The second cut of the same flat, 100 long (0.47 kg), on the X beam's top at the -X
    end: it lies in the channel between the FL and RL trays' seam walls, under the RL lid.
    Two countersunk M5 x 25 down into T-nuts in
    the beam's top slot. Fitted after the trays, before the harness: the -X leads cross
    over it (26 mm of channel is left above it). Blackened like the long flat."""
    x0, x1 = P.BALLAST_TOP_X
    _, ly, t = P.BALLAST
    b = box(x0, x1, -ly / 2, ly / 2, Z1, Z1 + t)
    fs = []
    n = tnut_length(t)
    for x in P.BALLAST_TOP_SCREW_X:
        b -= _csk(x, Z1 + t, -1)
        fs.append(F("M5", (x, 0.0, Z1 + t), (0, 0, -1), n, entry=(x, 0.0, Z1), slot="x", countersunk=True,
                    before=before))
    b.fasteners = fs
    return b


def ballast_kg() -> float:
    """Both cuts, as modelled (5/8 x 1-1/2 in; an EN 40 x 16 flat is 5.8 % heavier)."""
    lx, ly, t = P.BALLAST
    x0, x1 = P.BALLAST_TOP_X
    return (lx + (x1 - x0)) * ly * t * STEEL


# --- foot pads ----------------------------------------------------------------------------
def foot_pad(x: float, y: float) -> Part:
    """A 3M Bumpon SJ5744 (FOOT_PAD: face diameter x height), self-adhesive, on the pad face
    of the printed foot at (x, y), standing on the bench. It covers the foot screw's head."""
    d, h = P.FOOT_PAD
    return Pos(x, y, P.BENCH_Z + h / 2) * Cylinder(d / 2, h)


def shore_a_modulus(shore_a: float) -> float:
    """Young's modulus (MPa) of a rubber of this Shore A hardness: Gent's relation."""
    return 0.0981 * (56.0 + 7.62336 * shore_a) / (0.137505 * (254.0 - 2.54 * shore_a))


def foot_stiffness(shore_a: float = P.FOOT_SHORE_A, h: float = P.FOOT_PAD[1]) -> float:
    """Axial stiffness (N/mm) of one pad: a bonded solid cylinder FOOT_PAD[0] across, compression
    modulus E (1 + 2 S^2) with shape factor S = loaded area / free area = d / 4h. The printed
    foot above it is PETG, some 200 times stiffer: it does not count."""
    d = P.FOOT_PAD[0]
    s = d / (4.0 * h)
    return shore_a_modulus(shore_a) * (1.0 + 2.0 * s * s) * math.pi * d * d / 4.0 / h


# --- masses for the tip estimate (kg) ------------------------------------------------------
# Bought parts that are not simple solids (or whose model is not their weight: the MaD Edge
# STEP is a 4.6 mm slab). Keys are the assembly's part names. Everything else is weighed by
# its solid, the extrusions included: the modelled section is the measured one, so 2.70
# g/cm3 times it is params.EXT_KG_PER_M.
MASS_KG = {
    "motor": 0.28, "driver": 0.20, "encoder": 0.12, "load_cell": 0.03,
    "mgn_carriage": 0.054,               # MGN12H block, HIWIN's catalogue weight (Zyltech states none): the one
                                         # weight for it (loadtrain's carriage weight too)
    "edge_board": 0.08, "board": 0.01, "k1_relay": 0.04, "f1_fuse": 0.015, "f2_fuse": 0.015, "p2_module": 0.01,
    "estop": 0.03, "estop_block": 0.06,                      # the E-stop is two solids: its head, and its base and blocks
}
UNMODELLED_KG = 0.7                      # screws, nuts, T-nuts, belt, cables, connectors: not in any solid
# Parts drawn in a colour that is not their material's (g/cm3): the blackened flats are steel and
# the black brackets aluminium.
DENSITY = {"ballast": STEEL * 1e6, "ballast_top": STEEL * 1e6, **{f"bracket_{p}": 2.70 for p in _POSE}, "arm_bracket": 2.70}


# --- tipping and sway (requirements 13, 15, 16) ----------------------------------------------
# Estimates on a mass table: part name -> (kg, centre of mass). The acceptance is by
# measurement (a spring balance at the upper knob, a dial indicator after assembly).
BALLAST = ("ballast", "ballast_top")
EXTRUSIONS = ("column", "arm", "xbeam", "spoke_f", "spoke_r")
E_ALU = 69e3                             # MPa
SWAY_FORCE = 5.0                         # N at the upper knob: requirement 15's push
SWAY_MAX = 0.25                          # mm there under it


def tip_report(masses: dict, steel: float = 1.0, alu: float = 1.0) -> dict:
    """Push force at the upper knob that tips the machine over each pair of feet, with and
    without the ballast, the tip angle, and the weight with the unmodelled hardware.
    `steel` scales the ballast (1.058 is an EN 40 x 16 flat in place of the 5/8 x 1-1/2 in one) and
    `alu` the extrusions (the photo's section area is good to a few per cent)."""
    h = masses["upper_knob"][1][2] - P.BENCH_Z
    scale = {**{k: steel for k in BALLAST}, **{k: alu for k in EXTRUSIONS}}
    out = {}
    for label, drop in (("with", ()), ("without", BALLAST)):
        ms = {k: (m * scale.get(k, 1.0), c) for k, (m, c) in masses.items() if k not in drop}
        m = sum(v for v, _ in ms.values())
        x, y, z = (sum(v * c[i] for v, c in ms.values()) / m for i in range(3))
        g, e = 9.81, P.FOOT_XY
        forces = {"+X": m * g * (e - x) / h, "-X": m * g * (e + x) / h, "+Y": m * g * (e - y) / h,
                  "-Y": m * g * (e + y) / h}
        angle = math.degrees(math.atan(min(e - abs(x), e - abs(y)) / (z - P.BENCH_Z)))
        out[label] = dict(mass=round(m, 3), total=round(m + UNMODELLED_KG, 3),
                          com=tuple(round(v, 1) for v in (x, y, z - P.BENCH_Z)), push_h=round(h, 1),
                          forces={k: round(v, 2) for k, v in forces.items()}, angle=round(angle, 1))
    return out


def section_i() -> float:
    """Second moment of area (mm4) of the modelled extrusion section about a centre line."""
    props = GProp_GProps()
    BRepGProp.SurfaceProperties_s(V._profile_face().wrapped, props)
    return props.MatrixOfInertia().Value(1, 1)


def sway_report(masses: dict, k_joint: float | None, k_foot: float | None = None) -> dict:
    """Estimates for requirement 15: sway at the upper knob under SWAY_FORCE (the feet's
    rocking, the column turning in its bolted foot joint, and the column bending as a
    cantilever from the X beam), and the first side mode (the three combined by Dunkerley's
    rule). k_joint is the foot joint's stiffness, N.mm/rad (None: rigid): foot_joint's multiple
    of loadtrain.JOINT_K. k_foot is one foot's, N/mm (None: foot_stiffness())."""
    k = foot_stiffness() if k_foot is None else k_foot
    rock = 4.0 * k * P.FOOT_XY ** 2                                             # N mm / rad
    zk = masses["upper_knob"][1][2]
    h = zk - P.BENCH_Z
    ei = E_ALU * section_i()
    feet, column = SWAY_FORCE * h * h / rock, SWAY_FORCE * zk ** 3 / (3.0 * ei)
    joint = SWAY_FORCE * zk * zk / k_joint if k_joint else 0.0
    j = sum(m * ((c[2] - P.BENCH_Z) / 1000.0) ** 2 for m, c in masses.values())   # kg m2 about the bench
    j_foot = sum(m * (c[2] / 1000.0) ** 2 for m, c in masses.values() if c[2] > P.DECK_Z)   # what the column carries, about its foot

    def shape(z):                                                               # a cantilever's static shape
        u = min(max(z / zk, 0.0), 1.0)
        return u * u * (3.0 - u) / 2.0

    m_eff = sum(m * shape(c[2]) ** 2 for m, c in masses.values())
    f_rock = math.sqrt(rock * 1e-3 / j) / (2 * math.pi)
    f_col = math.sqrt(3.0 * ei / zk ** 3 * 1000.0 / m_eff) / (2 * math.pi)
    f_joint = math.sqrt(k_joint * 1e-3 / j_foot) / (2 * math.pi) if k_joint else math.inf
    return dict(k_foot=round(k), sway_feet=round(feet, 3), sway_joint=round(joint, 3), sway_column=round(column, 3),
                sway=round(feet + joint + column, 3), f_rock=round(f_rock, 1), f_joint=round(f_joint, 1),
                f_column=round(f_col, 1),
                f=round(1.0 / math.sqrt(1.0 / f_rock ** 2 + 1.0 / f_joint ** 2 + 1.0 / f_col ** 2), 1))


def joint_needed(masses: dict, sway: float = SWAY_MAX) -> float:
    """The softest column-foot joint (N.mm/rad) that still keeps the sway estimate at `sway`."""
    rigid = sway_report(masses, k_joint=None)
    zk = masses["upper_knob"][1][2]
    return SWAY_FORCE * zk * zk / (sway - rigid["sway"])
