"""The load train, measured from the built solids: where the load line is, what locates every
joint on it, how hard each printed member works, how much the loop gives, and whether the
carriage holds itself up (requirements 36-47). test_loadtrain.py asserts these numbers and
docs/loadtrain.md prints them (`python loadtrain.py` rewrites its tables).

Every section here is sliced out of the solid the part module builds, never read from a
parameter: change a part and these numbers follow.

The hand models are simple on purpose (beams, a frame corner, springs in series) and lean
to the safe side where they can. Where a number rests on something no drawing gives (the
belt's cord, the guide's ball stiffness, a joint's stiffness, the extrusion's walls as read
from a photo taken about 5 degrees off square), it is a named constant below with its range,
and the budget is carried at both ends of that range.
"""

import math
from contextlib import contextmanager
from dataclasses import dataclass
from functools import lru_cache

from build123d import Box, GeomType, Part, Plane, Pos, Vector
from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.BRepGProp import BRepGProp
from OCP.GProp import GProp_GProps

import hardware as HW
import params as P
import parts
import vitamins as V
import vitamins_plinth as VP
from geom import box
from parts import carriage as C
from parts.common import NX, NY, X, Y
from parts import drive as D
from parts import frame as FR
from parts import grip as G
from parts import top as TOP

AXES = {"x": (1.0, 0.0, 0.0), "y": (0.0, 1.0, 0.0), "z": (0.0, 0.0, 1.0)}

# --- loads (requirements 42-44) -------------------------------------------------------------
N_CLAMP = 400.0                               # N, a firm hand on a grip knob (measured at 250..420)
PULLEY_R = P.PULLEY_PD / 2                    # 6.37 mm
F_STALL = P.NEMA_HOLD_NM / (PULLEY_R / 1000)  # 71 N: the motor's holding torque at rated current, at the belt
F_STALL_SET = F_STALL * P.DRIVER_PEAK_A / P.NEMA_RATED_A   # 29 N at the TB6600 row the design specifies
# The README never lets the TB6600 above its 1.0 A / 1.2 A-peak row: 50.5 N at the belt.
DRIVER_TOP_PEAK_A = 1.2
F_STALL_TOP = F_STALL * DRIVER_TOP_PEAK_A / P.NEMA_RATED_A
F_TEST = 10.0                                 # N, the largest test load, held for hours
DETENT_NM = 0.015                             # N.m, an unpowered 17HS4401-class motor (listings 0.012..0.022)
# The belt's pretension is a setting (README, "Belt tension"): 30 N a span keeps the slack span
# taut up to the stall force at the highest row the driver may be set to (it needs 0.45 x
# F_STALL_TOP, 23 N) and plucks at about 48 Hz over the 647 mm back span.
BELT_PRETENSION = P.BELT_PRETENSION

# --- printed PETG ---------------------------------------------------------------------------
E_PETG = 2000.0                               # MPa, printed, in the layers
G_PETG = 720.0                                # MPa
LIMIT_CLAMP = 10.0                            # MPa at N_CLAMP (requirement 42)
LOOP_BYPASS = "printed U"                     # the clamp rows beside the steel loop: the frame the tie screws bridge
LIMIT_STALL = {"in": 15.0, "across": 7.0}     # MPa at F_STALL: a third of strength, in the layers / across them
LIMIT_CREEP = 1.0                             # MPa under F_TEST (requirement 44)
RHO = {"printed": 1.27e-3, "steel": 7.85e-3, "alu": 2.70e-3}   # g/mm3

# --- bought parts in the loop (requirement 45) -------------------------------------------------
E_STEEL, E_ALU = 200e3, VP.E_ALU              # MPa (aluminium's is the frame's, in vitamins_plinth)
BELT_EA = 25e3                                # N: 6 mm GT2, glass cord (about 0.2 % stretch at 50 N). Rubber-cord
BELT_EA_RANGE = (15e3, 30e3)                  # copies are softer: the budget holds over this range (test_loadtrain)
RAW_LIMIT = 12.0                              # um/N jaw to jaw before calibration (requirements 4 and 45)
CELL_DEFLECTION = 0.3                         # mm at full scale: a 10 kg straight-bar cell, datasheet class value
CELL_FULL_SCALE = 10.0 * 9.80665              # N
CELL_SAFE_OVERLOAD = 1.2                      # of full scale: the TAL220's datasheet safe overload
# MGN12H: no catalogue gives its stiffness, and the block bought states no preload. A size-12
# miniature guide with light preload is about 40 N/um across its ball rows, and its balls carry
# load over about 28 mm of the 32.4 mm steel body; with no preload the rows are softer at these
# small loads, so the budget is held over MGN_K_RANGE. The rock check (P.CAR_ROCK_MAX) bounds the
# block's play, not its stiffness. No printed part is sized by it; calibration measures the whole train.
MGN_K = 40e3                                  # N/mm
MGN_K_RANGE = (20e3, 80e3)
MGN_ROW_L = 28.0                              # mm
MGN_BLOCK_G = VP.MASS_KG["mgn_carriage"] * 1000   # g, an MGN12H block: the tipping model's figure
JOINT_K = 50e6                                # N.mm/rad: one bolted 4040 corner with one extruded bracket, as the arm's
JOINT_K_RANGE = (30e6, 100e6)                 # (30..100 kN.m/rad for such a joint); the column's foot has several, and
                                              # vitamins_plinth.foot_joint builds its stiffness per side from them
BEARING_K = 10e3                              # N/mm, a 625ZZ radially at these loads: an estimate, in the belt path only
MU_JOINT = 0.2                                # friction, a clamped PETG or aluminium face on anodised aluminium
PRELOAD = {"M3": 300.0, "M4": 600.0, "M5": 1000.0}   # N, a screw nipped up by hand on a printed seat
# The extrusion's walls were read from a photo that was not square to the profile's end. After
# the perspective correction (docs/extrusion.md) the small features are good to about +-0.2 mm,
# so the section's stiffness is carried at nominal and with every wall PHOTO_TOL thinner.
PHOTO_TOL = 0.2


# =====================================================================================
# Sections, sliced from the solid
# =====================================================================================
SLAB = 0.02                                   # mm: the slice's thickness (its own t2/12 term is nothing)
WALL_T, INFILL = 4 * 0.45, 0.40               # the README's print setting: 4 walls, 40 % infill


@dataclass(frozen=True)
class Cut:
    """A plane section of a part: area (mm2), centroid, I about the centroidal line along
    `about` (mm4), the farthest fibre from that line (mm), and the printed fill."""
    area: float
    c: tuple[float, float, float]
    inertia: float
    reach: float
    fill: float

    @property
    def modulus(self) -> float:
        return self.inertia / self.reach


def _props(shape) -> GProp_GProps:
    g = GProp_GProps()
    BRepGProp.VolumeProperties_s(shape.wrapped, g)
    return g


def _fill(area: float, perimeter: float) -> float:
    """The share of a printed section that is plastic: walls WALL_T thick round its whole
    outline, INFILL of the rest. Thin members come out solid. Stresses are divided by it.
    Where a window cuts a member off its neighbour that edge counts as outline too, which is a
    few percent generous."""
    return 1.0 if area <= 0 else INFILL + (1 - INFILL) * min(1.0, WALL_T * perimeter / area)


def cut(part: Part, origin: tuple[float, float, float], normal: tuple[float, float, float],
        about: tuple[float, float, float], window: tuple[float, ...] | None = None) -> Cut:
    """The part's section on the plane through `origin` with `normal`, inside `window`
    (x0, x1, y0, y1, z0, z1). An empty section has area 0."""
    n, u = Vector(*normal).normalized(), Vector(*about).normalized()
    v = n.cross(u)
    slab = Plane(origin=origin, x_dir=tuple(u), z_dir=tuple(n)) * Box(4e3, 4e3, SLAB)      # reaches the whole machine
    c = (part & box(*window) if window is not None else part) & slab
    if c is None or c.volume < 1e-9:
        return Cut(0.0, (0.0, 0.0, 0.0), 0.0, 1.0, 1.0)
    g = _props(c)
    m, cm = g.MatrixOfInertia(), g.CentreOfMass()
    ut = tuple(u)
    inertia = sum(ut[i] * m.Value(i + 1, j + 1) * ut[j] for i in range(3) for j in range(3)) / SLAB
    cv = Vector(cm.X(), cm.Y(), cm.Z())
    reach = max(abs((Vector(*p) - cv).dot(v)) for e in c.edges() for p in (tuple(e @ 0), tuple(e @ 0.5), tuple(e @ 1)))
    area = g.Mass() / SLAB
    return Cut(area, tuple(cv), inertia, reach, _fill(area, (c.area - 2 * area) / SLAB))


def axis_cut(part: Part, normal: str, at: float, about: str, window: tuple[float, ...] | None = None) -> Cut:
    """cut() on the axis plane `normal` = `at`; the window's pair along `normal`, and any pair of
    equal bounds, is open."""
    k = "xyz".index(normal)
    w = list(window) if window is not None else [0.0] * 6
    for i in range(3):
        if w[2 * i] == w[2 * i + 1] or i == k:
            w[2 * i], w[2 * i + 1] = -1e3, 1e3
    origin = [0.0, 0.0, 0.0]
    origin[k] = at
    return cut(part, tuple(origin), AXES[normal], AXES[about], tuple(w))


def chord(part: Part, p: tuple[float, float, float], axis: str, reach: float = 60.0, w: float = 0.1) -> float:
    """Length of solid a thin square rod through p along `axis` crosses."""
    k = "xyz".index(axis)
    b = [p[0] - w / 2, p[0] + w / 2, p[1] - w / 2, p[1] + w / 2, p[2] - w / 2, p[2] + w / 2]
    b[2 * k], b[2 * k + 1] = p[k] - reach, p[k] + reach
    cut = part & box(*b)
    return 0.0 if cut is None else cut.volume / (w * w)


def layer(print_up: tuple[int, int, int], stress_dir: str) -> str:
    """'across' when the stress pulls the layers apart (it runs along the print's up axis), 'in'
    when it runs in the layer plane. A shear between layers is given its plane's normal."""
    return "across" if abs(print_up["xyz".index(stress_dir)]) > 0.5 else "in"


# =====================================================================================
# The extrusion's section (column and arm), with the photo's tolerance
# =====================================================================================
@contextmanager
def _profile(**override):
    old = {k: getattr(P, k) for k in override}
    try:
        for k, v in override.items():
            setattr(P, k, v)
        yield V._profile_face.__wrapped__()
    finally:
        for k, v in old.items():
            setattr(P, k, v)


def _face_props(face) -> tuple[float, float]:
    g = GProp_GProps()
    BRepGProp.SurfaceProperties_s(face.wrapped, g)
    return g.Mass(), g.MatrixOfInertia().Value(1, 1)


@lru_cache(maxsize=1)
def extrusion_sections() -> dict[str, tuple[float, float]]:
    """{'model': (area mm2, I mm4), 'thin': ...}: the modelled 4040 section (vitamins._profile_face)
    and the same section with every wall, skin and web PHOTO_TOL thinner, the light end of what
    the squared-up photo allows. I is about a centroidal axis parallel to a face."""
    t = PHOTO_TOL
    with _profile() as f:
        model = _face_props(f)
    with _profile(EXT_WALL=P.EXT_WALL - t, CORNER_CAVITY=P.CORNER_CAVITY + 2 * t, SLOT_SKIN=P.SLOT_SKIN - t,
                  EXT_WEB=P.EXT_WEB - t, SLOT_HOOK_W=P.SLOT_HOOK_W - t) as f:
        thin = _face_props(f)
    return {"model": model, "thin": thin}


def gap(part: Part, p: tuple[float, float, float], axis: str, reach: float) -> float:
    """Width of the opening through p along `axis`, looked for within +-reach of p."""
    return 2 * reach - chord(part, p, axis, reach)


# =====================================================================================
# Requirements 36, 37: the load line, measured
# =====================================================================================
def fixed_jaw(part: Part, z0: float) -> dict[str, float]:
    """Of a grip frame whose jaws run z0..z0 + JAW_H: the plane its teeth's tips lie in (x), and
    the centres across the sample (y) of its teeth and of its fixed-jaw block."""
    z1 = z0 + P.JAW_H
    y0, y1 = P.LOAD_Y - 40.0, P.LOAD_Y + 40.0
    teeth = (part & box(P.LOAD_X - 0.3, P.LOAD_X + G.FX0 - 0.02, y0, y1, z0, z1)).bounding_box()
    block = (part & box(P.LOAD_X + G.FX0 + 0.5, P.LOAD_X + 30.0, y0, y1, z0 + 2.0, z1 - 2.0)).bounding_box()
    return {"plane_x": teeth.min.X, "teeth_y": (teeth.min.Y + teeth.max.Y) / 2, "teeth_w": teeth.size.Y,
            "block_y": (block.min.Y + block.max.Y) / 2, "block_w": block.size.Y}


def cell_bores(cell: Part) -> dict[str, list[tuple[float, float]]]:
    """(x, y) of the load cell model's four vertical bores: 'free' the two M4 at the loaded end,
    'fixed' the two M5."""
    out: dict[str, set] = {"free": set(), "fixed": set()}
    for f in cell.faces():
        if f.geom_type != GeomType.CYLINDER:
            continue
        cyl = BRepAdaptor_Surface(f.wrapped).Cylinder()
        ax, loc = cyl.Axis().Direction(), cyl.Axis().Location()
        if abs(ax.Z()) < 0.999 or f.bounding_box().size.Z < P.CELL_W - 0.5:
            continue
        key = "free" if abs(2 * cyl.Radius() - 4.0) < 0.6 else "fixed"
        out[key].add((round(loc.X(), 3), round(loc.Y(), 3)))
    return {k: sorted(v, key=lambda p: p[1]) for k, v in out.items()}


def load_line(L, cz: float) -> dict:
    """Everything requirement 36 and 37 name, measured from the solids with the carriage at cz."""
    upper = fixed_jaw(G.upper_grip(L.upper_jaw_z0), L.upper_jaw_z0)
    lower = fixed_jaw(C.carriage_plate(cz), cz + P.SEAT_TOP)
    loc_u, loc_l = G.place_upper(L.upper_jaw_z0), G.place_lower(cz)
    jaws = {"upper": (loc_u * G.grip_jaw_local(0.0)).bounding_box(), "lower": (loc_l * G.grip_jaw_local(0.0)).bounding_box()}
    m4 = sorted(f.head[1] for f in G.upper_grip(L.upper_jaw_z0).fasteners if f.size == "M4")
    cell = V.load_cell(L.cell_z0)
    body = (cell & box(-50, 50, V.cell_y()[0] + 1.0, V.cell_y()[0] + 3.0, L.cell_z0 + 4.0, L.cell_z0 + 8.0)).bounding_box()
    return {"upper": upper, "lower": lower,
            "jaw_y": {k: (b.min.Y + b.max.Y) / 2 for k, b in jaws.items()},
            "jaw_face_x": {k: b.max.X for k, b in jaws.items()},
            "screws_y": m4, "screws_x": [f.head[0] for f in G.upper_grip(L.upper_jaw_z0).fasteners if f.size == "M4"],
            "cell_x": (body.min.X + body.max.X) / 2, "cell_w": body.size.X, "bores": cell_bores(cell)}


def cell_offset(sample_t: float) -> float:
    """The cell's load axis from the middle of a clamped sample sample_t thick: the fixed jaw's
    face is the sample plane, the loose jaw closes onto it from -X."""
    return abs(P.CELL_X - (P.LOAD_X - sample_t / 2))


# =====================================================================================
# Requirement 38: every joint from the column to each grip, and what locates it
# =====================================================================================
DATUM_MAX = 0.2      # mm a side: the loosest fit that still counts as a datum
TRAVEL_LIMIT = 1.5   # mm: free_travel looks no further


def free_travel(part: Part, against: Part, direction: tuple[int, int, int], limit: float = TRAVEL_LIMIT) -> float:
    """How far `part` can move along `direction` before it cuts into `against`: 0 if they already
    touch there, `limit` if nothing stops it within that."""
    def hits(d: float) -> bool:
        return (Pos(*(d * v for v in direction)) * part & against).volume > 1e-4

    if not hits(limit):
        return limit
    lo, hi = 0.0, limit
    while hi - lo > 0.004:
        mid = (lo + hi) / 2
        lo, hi = (lo, mid) if hits(mid) else (mid, hi)
    return round((lo + hi) * 100) / 200          # to the nearest 0.005


def _near(part: Part, x: tuple[float, float], y: tuple[float, float], z: tuple[float, float]) -> Part:
    """The piece of `part` inside the box x, y, z (each a (lo, hi) pair)."""
    return part & box(x[0], x[1], y[0], y[1], z[0], z[1])


@dataclass(frozen=True)
class Datum:
    """What locates a joint along one axis, and the play it leaves (requirement 38)."""
    feature: str                 # what locates it
    kind: str                    # stop | lip | key | fit | cone | one piece | guide | gauge
    play: float                  # mm a side left by the feature, measured (0: a face it is pushed against, or a cone)
    measured: tuple[float, ...] = ()   # the free travels the play was read from


@dataclass(frozen=True)
class Joint:
    """A joint on the load line, with its X and Y datums."""
    name: str
    chain: str                   # lower | upper | both
    x: Datum | None
    y: Datum | None
    adjustable: bool = False     # the one joint set with the gauge
    how: str = ""                # what the builder does



def saddle_cones(saddle: Part) -> list[tuple[float, float, float]]:
    """(x, y, semi-angle in degrees) of every conical seat in the saddle with a vertical axis."""
    out = set()
    for f in saddle.faces():
        if f.geom_type != GeomType.CONE:
            continue
        cone = BRepAdaptor_Surface(f.wrapped).Cone()
        ax, loc = cone.Axis().Direction(), cone.Axis().Location()
        if abs(ax.Z()) > 0.999:
            out.add((round(loc.X(), 3), round(loc.Y(), 3), round(abs(math.degrees(cone.SemiAngle())), 1)))
    return sorted(out)


def guide_play() -> float:
    """mm a side the lower jaw's middle can move as the guide block rocks on its rail. The rock
    check reads the whole swing at the block's end and at its side; half of it over the shorter
    arm, half the block's width, is the most the block tilts a side, and the jaw is that tilt
    times its distance from the block's middle."""
    tilt = (P.CAR_ROCK_MAX / 2) / (P.CAR_W / 2)
    block = (P.RAIL_X, P.CAR_TOP_Y + (P.CAR_H - P.CAR_H1) / 2, 0.0)
    jaw = (P.LOAD_X, P.LOAD_Y, P.SEAT_TOP + P.JAW_H / 2)
    return tilt * math.dist(block, jaw)


@lru_cache(maxsize=2)
def joints(L) -> tuple[Joint, ...]:
    """The datum chain, each play measured on the built solids by moving one part against the
    other. A joint with x or y None has nothing locating it there."""
    c, cz = L.column_h, G.gauge_cz(L)
    column, arm, rail = V.column(c), V.arm(c), V.rail()
    out = []

    # the rail on the column, through the jig (a tool)
    jig = FR.rail_jig()
    jb = jig.bounding_box()
    zs = (jb.min.Z - 2.0, jb.max.Z + 2.0)
    col_j, rail_j = _near(column, (-30, 30), (-30, 30), zs), _near(rail, (-30, 30), (-40, 0), zs)
    legs = [free_travel(jig, col_j, d) for d in (X, NX)]
    chan = [free_travel(rail_j, jig, d) for d in (X, NX)]
    seat = free_travel(rail_j, col_j, Y)
    out.append(Joint("rail on the column", "lower",
                     Datum("rail jig: legs on the column's side flats, rail in its channel", "fit",
                           max(legs) + max(chan), tuple(legs + chan)),
                     Datum("the rail's back on the column's front face", "stop", seat, (seat,)),
                     how="jig at the top, middle and bottom screw, pressed to the same side each time"))

    # the guide block on its rail: bought, located by its own ball tracks; its rock tilts the lower jaw
    rock = f"MGN12H ball tracks; the block's rock, at most {P.CAR_ROCK_MAX:.3f} mm, carried to the lower jaw"
    out.append(Joint("guide block on the rail", "lower",
                     Datum(rock, "guide", guide_play()), Datum(rock, "guide", guide_play()),
                     how=f"dial indicator on the block: return one that rocks more than {P.CAR_ROCK_MAX:.3f} mm"))

    # the carriage plate on the block
    plate = _near(C.carriage_plate(cz), (-32, 32), (P.PLATE_Y0 - 1, P.FRONT), (cz - 34, cz + 34))
    block = V.mgn_carriage(cz)
    lip = free_travel(plate, block, X)
    back = free_travel(plate, block, Y)
    out.append(Joint("carriage plate on the guide block", "lower",
                     Datum("lip down the block's -X side face", "lip", lip, (lip,)),
                     Datum("the plate's back on the block's top face", "stop", back, (back,)),
                     how="push the plate toward +X against the block, then tighten the four M3"))

    # the lower grip: no joint
    out.append(Joint("lower grip on the carriage plate", "lower",
                     Datum("one print with the plate", "one piece", 0.0),
                     Datum("one print with the plate", "one piece", 0.0)))

    # the arm on the column: the -X top plate
    tp = FR.top_plate(-1, c)
    col_t = _near(column, (-30, 30), (-30, 30), (c - 70, c + 1))
    px = [free_travel(tp, col_t, X), free_travel(arm, tp, NX)]
    py = [free_travel(tp, col_t, NY), free_travel(arm, tp, Y)]
    out.append(Joint("arm on the column", "upper",
                     Datum("top plate flat on the column's and the arm's -X faces", "stop", max(px), tuple(px)),
                     Datum("top plate's tab on the column's back face, its lip on the arm's rear end", "stop",
                           max(py), tuple(py)),
                     how="seat the tab, tighten the column's three; push the arm back on the lip, tighten its two"))

    # the saddle on the arm: the adjustable joint, set by the gauge in both grips
    sad = TOP.cell_plate(L.cell_z0 + P.CELL_W, c)
    sx = [free_travel(sad, arm, d) for d in (X, NX)]
    sy = free_travel(sad, col_t, Y)
    gauge = G.align_gauge(L)
    gz = gauge.bounding_box()
    lower = _near(C.carriage_plate(cz), (-40, 40), (P.LOAD_Y - 40, P.LOAD_Y + 40), (gz.min.Z - 5, gz.max.Z + 5))
    upper = G.upper_grip(L.upper_jaw_z0)
    gx = [free_travel(gauge, lower, X), free_travel(gauge, upper, X)]
    gy = [free_travel(gauge, p, d) for p in (lower, upper) for d in (Y, NY)]
    out.append(Joint("saddle on the arm", "upper",
                     Datum(f"alignment gauge: its face on both fixed jaws' teeth (the saddle has +-{min(sx):.2f})",
                           "gauge", max(gx), tuple(gx + sx)),
                     Datum(f"alignment gauge: its rails past both fixed-jaw blocks (the saddle has {sy:.1f} back)",
                           "gauge", max(gy), tuple(gy + [sy])),
                     adjustable=True,
                     how="gauge in both grips at the top soft limit, then the strap's M5 and the rear M5"))

    # the cell in the saddle
    cones = saddle_cones(sad)
    holes = [(P.CELL_X, y) for y in V.cell_holes("fixed")]
    off = max(min(math.dist(h, cn[:2]) for cn in cones) for h in holes) if cones else TRAVEL_LIMIT
    env = V.load_cell_envelope(L.cell_z0)
    pad = _near(env, (-30, 30), (V.cell_y()[1] - P.CELL_PLATE_PAD + 1.0, V.cell_y()[1] - 1.0), (L.cell_z0, c))
    walls = [free_travel(pad, sad, d) for d in (X, NX)]
    out.append(Joint("load cell in the saddle", "upper",
                     Datum(f"two countersunk M5 seat in cones on the cell's holes (beside the pad the channel is "
                           f"{walls[1]:.1f} off it on -X, {walls[0]:.1f} on +X past the sleeve)", "cone", off,
                           (off,) + tuple(walls)),
                     Datum("two countersunk M5 seat in cones on the cell's holes", "cone", off, (off,)),
                     how="on the bench: both countersunk screws down to their seats"))

    # the upper grip on the cell
    hx = [free_travel(upper, env, d) for d in (X, NX)]
    hy = free_travel(upper, env, Y)
    out.append(Joint("upper grip on the cell", "upper",
                     Datum("two shoulders hug the cell's sides over its free-end block", "fit", max(hx), tuple(hx)),
                     Datum("stop in front of the cell's end face", "stop", hy, (hy,)),
                     how="push the grip back against the cell's end while tightening its two M4"))
    return tuple(out)


def datum_stack(js: tuple[Joint, ...], axis: str) -> float:
    """The plays of every joint but the adjustable one, added up along both chains: what the
    saddle's adjustment has to take up in `axis`."""
    return sum(getattr(j, axis).play for j in js if not j.adjustable and getattr(j, axis) is not None)


def saddle_range(js: tuple[Joint, ...]) -> tuple[float, float]:
    """(x, y) the saddle can be moved each way from its nominal place: the measured travels the
    adjustable joint recorded (its last two in x; in y the travel back to the column)."""
    (j,) = [j for j in js if j.adjustable]
    return min(j.x.measured[-2:]), j.y.measured[-1]


# =====================================================================================
# Requirement 41: the loose jaw on its two guide pins
# =====================================================================================
def jaw_play() -> dict[str, float]:
    """The loose jaw's fits, measured on its solid, and the tilt they allow (degrees). Roll is a
    turn about the knob bolt, held by the bore and the slot a pin spacing apart. Yaw and pitch
    tilt the gripping face; only the bore's own length on its pin holds them."""
    jaw = G.grip_jaw_local(0.0)
    xm = (G.MX0 + G.MX1) / 2
    near = G.GUIDE_Z - (G.ZM + G.TIE_JAW_CLEAR / 2 * math.sqrt(2))   # looked for no further than the tie hole's teardrop tip
    bore = gap(jaw, (xm, P.PIN_Y, G.GUIDE_Z), "z", near)
    slot_h = gap(jaw, (xm, -P.PIN_Y, G.GUIDE_Z), "z", near)
    slot_l = gap(jaw, (xm, -P.PIN_Y, G.GUIDE_Z), "y", 3.0)
    length = chord(jaw, (xm, P.PIN_Y, G.GUIDE_Z + bore / 2 + 0.3), "x", 30.0)
    pins = sorted(s.center().Y for s in G.guide_pins_local().solids())
    spacing = pins[-1] - pins[0]
    fit = bore - G.GUIDE_D
    return {"bore": bore, "slot_h": slot_h, "slot_l": slot_l, "length": length, "spacing": spacing, "fit": fit,
            "roll": math.degrees(math.atan(max(fit, slot_h - G.GUIDE_D) / spacing)),
            "tilt": math.degrees(math.atan(fit / length))}


# =====================================================================================
# Requirements 42-44: how hard each printed member works
# =====================================================================================
NUT_FACE = {"M6": 8.9}                        # ISO 4032 washer-face diameter: what a chamfered nut bears on
# The grips' frames are short, thick blocks: a beam model of the clamp loop puts two to three times
# too much into the back wall, because the floor under it shares the bending. So the split between
# the tie screws and the printed U, and the moment left in the back wall's section, are taken from a
# voxel FE of both built frames with their knob nuts (tools/clamp_loop.py: 1 mm elements, PETG
# 2 GPa, the tie screws as springs), per newton of clamp force. FE_WALL_SECTION is the section those
# were read on; clamp_rows() checks the solid still has it, and test_grips' slow test runs the FE
# again and compares.
FE_ROD_SHARE = {"upper": 0.893, "lower": 0.914}
FE_WALL_M = {"upper": 1.953, "lower": 2.278}             # N.mm in the back wall at y = 0
FE_WALL_F = {"upper": 0.053, "lower": 0.117}             # N of tension across it
FE_WALL_SECTION = {"upper": (118.9, 950.2), "lower": (103.1, 781.4)}   # area, I
FE_SECTION_TOL = 0.10
SIDE_LOAD = 0.05                              # of the pull, sideways on a locating shoulder: 3 degrees off line


@dataclass(frozen=True)
class Row:
    """One printed member: where it is cut, what the section is, and its stress in each load
    case (MPa; None where the case does not load it)."""
    member: str
    part: str                    # the print it belongs to
    how: str                     # bending | tension | shear | bearing
    layers: str                  # in | across
    section: str                 # the section's numbers, as measured
    clamp: float | None = None   # at N_CLAMP
    stall: float | None = None   # at F_STALL
    creep: float | None = None   # at F_TEST (drive rows: with the belt's pretension)
    note: str = ""
    alone: float | None = None   # the same stress if nothing shared the load with this member (see note)

    def over(self) -> list[str]:
        """The load cases in which this member is over its limit."""
        out = []
        if self.clamp is not None and self.clamp > LIMIT_CLAMP:
            out.append("clamp")
        if self.stall is not None and self.stall > LIMIT_STALL[self.layers]:
            out.append("stall")
        if self.creep is not None and self.creep > LIMIT_CREEP:
            out.append("creep")
        return out


def _layers(part: str, stress_dir: str, local_up: tuple[int, int, int] | None = None) -> str:
    return layer(local_up or parts.PRINT_UP[part], stress_dir)


def _txt(c: Cut, z: bool = True) -> str:
    return f"A {c.area:.0f} mm2" + (f", Z {c.modulus:.0f} mm3" if z else "") + (f", fill {c.fill:.2f}" if c.fill < 0.995 else "")


@lru_cache(maxsize=1)
def grip_frames() -> dict[str, Part]:
    """Both grip frames in the grip's own coordinates (sample plane x = 0, load line y = 0, jaws
    z 0..JAW_H): the upper grip as built, the lower one cut out of the carriage plate."""
    return {"upper": G.upper_grip_local()[0], "lower": G.place_lower(0.0).inverse() * C.carriage_plate(0.0)}


GRIP_PART = {"upper": "upper_grip", "lower": "carriage_plate"}
GRIP_UP = (0, 0, 1)                           # both frames print jaws-up in the grip's coordinates


def wall_section(which: str) -> Cut:
    """The back wall's section half way between the tie screws, where the knob bolt goes through."""
    return axis_cut(grip_frames()[which], "y", 0.0, "z", (G.BACK0 - 0.5, G.BACK1, 0, 0, 0.0, P.JAW_H))


def u_section(which: str) -> tuple[Cut, float, float]:
    """The section of the printed U round the channel that works hardest, and the knob bolt's
    lever on it (mm) and the share of the bolt's force that crosses it as tension. Lower grip:
    the neck between the root fill and the carriage's 45-degree foot, on its first layer above
    the channel's floor: the joint between layers the bolt has its longest lever on (the U's
    force crosses it as shear). Upper grip: the floor through the cell screws' counterbores."""
    fr = grip_frames()[which]
    if which == "lower":
        c = axis_cut(fr, "z", SLAB, "y", (G.BACK0 - 1.0, G.BACK1 + G.ROOT_CH + 0.5, 0, 0, 0, 0))
        return c, G.ZM - c.c[2], 0.0
    cx = P.CELL_X - P.LOAD_X
    c = axis_cut(fr, "x", cx, "y", (0, 0, -G.GW, G.GW, G.CELL_SHOULDER_Z - 1.0, 0.0))
    return c, G.ZM - c.c[2], 1.0


def clamp_rows() -> list[Row]:
    """The clamp loop of each grip at N_CLAMP (requirement 42)."""
    rows = []
    n = N_CLAMP
    jaw = G.grip_jaw_local(0.0)
    for which, fr in grip_frames().items():
        part = GRIP_PART[which]
        w = wall_section(which)
        a0, i0 = FE_WALL_SECTION[which]
        assert abs(w.area / a0 - 1) <= FE_SECTION_TOL and abs(w.inertia / i0 - 1) <= FE_SECTION_TOL, \
            f"the {which} back wall is no longer the section the FE was run on: redo the FE"
        m_fe = n * (FE_WALL_M[which] / w.modulus + FE_WALL_F[which] / w.area) / w.fill
        bound = n / 2 * (P.PIN_Y - P.KNOB_NUT_AF / 4) / w.modulus / w.fill
        rows.append(Row(f"{which} grip: back wall, from the knob nut to each tie screw", part, "bending",
                        _layers(part, "y", GRIP_UP), _txt(w), clamp=m_fe, alone=bound,
                        note=f"{bound:.1f} if the wall carried it alone (no help from the floor)"))
        bore = gap(fr, (G.BACK0 + 2.0, 0.0, G.ZM), "y", 5.0)
        seat = G.knob_seat_area()
        rows.append(Row(f"{which} grip: knob nut on its seat in the back wall", part, "bearing",
                        _layers(part, "x", GRIP_UP), f"A {seat:.0f} mm2 (square nut {P.KNOB_NUT_AF:.0f}, bore {bore:.1f})",
                        clamp=n / seat))
        hole = gap(fr, (G.BACK0 + 2.0, P.PIN_Y, G.ZM), "y", 3.0)
        washer = math.pi / 4 * (G.TIE_WASHER_D ** 2 - hole ** 2)
        rows.append(Row(f"{which} grip: tie screw washers on the back wall and in the fixed jaw", part, "bearing",
                        _layers(part, "x", GRIP_UP), f"A {washer:.0f} mm2 each (washer {G.TIE_WASHER_D:.0f}, hole {hole:.1f})",
                        clamp=n / 2 / washer))
        fj = axis_cut(fr, "y", 0.0, "z", (G.FX0, G.FX1, 0, 0, 0.0, P.JAW_H))
        rows.append(Row(f"{which} grip: fixed jaw, from each tie screw's nut to a narrow sample", part, "bending",
                        _layers(part, "y", GRIP_UP), _txt(fj), clamp=n / 2 * P.PIN_Y / fj.modulus / fj.fill))
        u, lever, axial = u_section(which)
        nu = (1 - FE_ROD_SHARE[which]) * n
        alone = n * (lever / u.modulus + axial / u.area) / u.fill
        where = "neck at the back wall's root" if which == "lower" else "floor through the cell screws' counterbores"
        rows.append(Row(f"{which} grip: printed U, {where}", part, "bending",
                        "across" if which == "lower" else _layers(part, "x", GRIP_UP), _txt(u),
                        clamp=nu * (lever / u.modulus + axial / u.area) / u.fill, alone=alone,
                        note=f"the U takes {100 * (1 - FE_ROD_SHARE[which]):.0f} %; {alone:.0f} MPa without the tie screws"))
    j = axis_cut(jaw, "y", 0.0, "z")
    rows.append(Row("loose jaw: across a full-width sample, under the bolt", "grip_jaw", "bending", _layers("grip_jaw", "y"),
                    _txt(j), clamp=n / 2 * (P.SAMPLE_W_MAX - NUT_FACE["M6"]) / 4 / j.modulus / j.fill))
    front = chord(jaw, (G.MX1 - 1.0, 0.0, G.ZM), "x", 2.5)
    tip = math.pi / 4 * NUT_FACE["M6"] ** 2
    rows.append(Row("loose jaw: the bolt's tip and its nut on the pocket's front wall", "grip_jaw", "bearing",
                    _layers("grip_jaw", "x"), f"A {tip:.0f} mm2 (nut face and bolt end), wall {front:.1f} mm", clamp=n / tip,
                    note="the nut must be locked flush with the bolt's tip"))
    return rows


@lru_cache(maxsize=2)
def saddle_statics(L) -> dict[str, float]:
    """Per newton of pull, how the saddle hangs the cell from the arm: the strap presses down on
    the arm's top at the strap's middle (strap = N on it per N of pull), the base presses up on
    the arm's underside at the rear screw. Also the frame the strap and each cheek make: the
    cheek's tension, the strap's bending moment where it leaves the arm's flat, and the moment
    the cheek's top takes off it."""
    c = L.column_h
    sad = TOP.cell_plate(L.cell_z0 + P.CELL_W, c)
    zs = (c + P.EXT - 0.1, c + P.EXT + 20.0)
    out = {}
    worst = None
    for s in (-1, 1):
        x = s * (P.FLAT_HALF + 0.1)
        strap = axis_cut(sad, "x", x, "y", (0, 0, P.CELL_PLATE_FRONT - 1, P.CELL_PLATE_CHEEK_Y1 + 1, zs[0], zs[1]))
        xw = (0.0, 40.0) if s > 0 else (-40.0, 0.0)
        cheek = axis_cut(sad, "z", c + P.EXT / 2, "y", (xw[0], xw[1], P.CELL_PLATE_FRONT - 1, P.CELL_PLATE_CHEEK_Y1 + 1, 0, 0))
        a = abs(cheek.c[0]) - P.FLAT_HALF                    # cheek's centre line to the edge of the arm's flat
        r = (4 * cheek.inertia * cheek.fill / P.EXT) * a / (strap.inertia * strap.fill)   # cheek's end stiffness over the strap's
        root = a * (1 - r / (2 * (1 + r)))                   # strap's moment at the flat's edge, per N in the cheek
        top = a * r / (2 * (1 + r))                          # moment the cheek's top takes
        give = a ** 3 / (E_PETG * strap.inertia * strap.fill) * (1 / 3 - r / (4 * (1 + r)))   # strap end, mm per N in the cheek
        if worst is None or root / strap.modulus > worst[0]:
            worst = (root / strap.modulus, strap, cheek, a, root, top, give, cheek.c[1])
    _, strap, cheek, a, root, top, give, y_strap = worst
    (y_rear,) = [f.head[1] for f in sad.fasteners if f.entry is not None and f.dir == (0, 0, 1)]   # the rear M5
    k = (y_rear - P.LOAD_Y) / (y_rear - y_strap)
    out.update(strap=k, base=k - 1, lever=y_rear - y_strap, y_strap=y_strap, y_rear=y_rear, a=a, root=root, top=top,
               give=give)
    out["sections"] = (strap, cheek)
    return out


def train_rows(L) -> list[Row]:
    """The load train under the pull: at the motor's stall force and at the sustained test load
    (requirements 43, 44). Drive rows carry the belt's pretension as well."""
    rows = []
    f, t = F_STALL, F_TEST
    c = L.column_h

    def both(per_newton: float) -> dict[str, float]:
        return {"stall": per_newton * f, "creep": per_newton * t}

    # --- the lower grip and the carriage -----------------------------------------------
    cp, bc = C.carriage_plate(0.0), C.belt_clamp(0.0)
    fr = grip_frames()
    pj = jaw_play()
    rows.append(Row("loose jaws: the pins' bores under half the pull", "grip_jaw", "bearing", _layers("grip_jaw", "z"),
                    f"A {G.GUIDE_D * pj['length']:.0f} mm2 a pin (3 x {pj['length']:.0f})",
                    **both(0.25 / (G.GUIDE_D * pj["length"]))))
    u, _, _ = u_section("lower")
    arm_x = u.c[0] - (G.BACK0 + G.BACK1) / 2                              # the wall's middle to the neck's
    rows.append(Row("lower grip: neck at the back wall's root, a quarter of the pull on the wall", "carriage_plate",
                    "bending", "across", _txt(u), **both(0.25 * arm_x / u.modulus / u.fill)))
    seat = axis_cut(cp, "y", P.PLATE_Y0 - 0.1, "x")
    rows.append(Row("carriage: the seat where it leaves the plate", "carriage_plate", "bending", _layers("carriage_plate", "y"),
                    _txt(seat), **both((P.PLATE_Y0 - P.LOAD_Y) / seat.modulus / seat.fill)))
    # the seat's moment on the guide block: it pivots on the block's upper end, the lower pair of M3 holds it
    m = P.CAR_TOP_Y - P.LOAD_Y
    d_lo, d_up = P.CAR_L / 2 + P.CAR_HOLE_C / 2, P.CAR_L / 2 - P.CAR_HOLE_C / 2
    screw = m * d_lo / (d_lo ** 2 + d_up ** 2) / 2                       # N in each lower M3 per N of pull
    web = axis_cut(cp, "x", C.SEAT_WEB + 0.1, "z", (0, 0, P.PLATE_Y0, P.CAR_TOP_Y, -P.CAR_HOLE_C, 0.0))
    rows.append(Row("carriage: the plate between the seat's web and the lower guide screws", "carriage_plate", "bending",
                    _layers("carriage_plate", "x"), _txt(web),
                    **both(screw * (P.CAR_HOLE_B / 2 - C.SEAT_WEB) / web.modulus / web.fill),
                    note=f"{screw:.2f} N in each lower M3 per N of pull"))
    x_mid = (P.CAR_W / 2 + P.EAR_X0) / 2
    pl = axis_cut(cp, "x", x_mid, "y")
    rows.append(Row("carriage: the plate between the guide block and the belt ear", "carriage_plate", "bending",
                    _layers("carriage_plate", "x"), _txt(pl), **both((P.BELT_X - x_mid) / pl.modulus / pl.fill)))
    ear = axis_cut(cp, "y", P.CAR_TOP_Y + 0.1, "x", (P.EAR_X0, P.EAR_X1, 0, 0, 0, 0))
    rows.append(Row("carriage: the belt ear where it stands off the plate", "carriage_plate", "bending",
                    _layers("carriage_plate", "y"), _txt(ear), **both((C.EAR_FACE_Y - P.CAR_TOP_Y) / ear.modulus / ear.fill)))
    ridges = axis_cut(bc, "y", C.CLAMP_Y0 - 0.05, "x").area / 2         # per belt end
    rows.append(Row("belt clamp: the ridges in one belt end's teeth", "belt_clamp", "shear", _layers("belt_clamp", "y"),
                    f"A {ridges:.0f} mm2 a belt end", stall=(BELT_PRETENSION + f) / ridges,
                    creep=(BELT_PRETENSION + t) / ridges, note="span tension: the pretension and the whole pull"))

    # --- the upper grip -----------------------------------------------------------------
    up = fr["upper"]
    cx = P.CELL_X - P.LOAD_X
    fl, _, _ = u_section("upper")
    rows.append(Row("upper grip: floor through the cell screws' counterbores, a quarter of the pull on the back wall",
                    "upper_grip", "bending", _layers("upper_grip", "x", GRIP_UP), _txt(fl),
                    **both(0.25 * (cx - (G.BACK0 + G.BACK1) / 2) / fl.modulus / fl.fill)))
    y_scr = max(-(y - P.LOAD_Y) for y in V.cell_holes("free"))
    under = chord(up, (cx + (P.HEAD_D["M4"] + 0.3) / 2, y_scr, (G.PAD_Z - G.CB_DEPTH) / 2), "z", 4.0)
    punch = math.pi * P.HEAD_D["M4"] * under
    rows.append(Row("upper grip: floor under each cell screw's head", "upper_grip", "shear", "across",
                    f"A {punch:.0f} mm2 a screw ({under:.1f} mm under the head)", **both(0.5 / punch)))
    free_end = G.CELL_END_Y
    pad = axis_cut(up, "z", G.PAD_Z + SLAB, "x", (cx - P.CELL_W / 2, cx + P.CELL_W / 2, free_end - 40.0, free_end, 0, 0))
    rows.append(Row("upper grip: the pad the cell sits on, the twist of the 4 mm offset", "upper_grip", "bearing",
                    "across", f"A {pad.area:.0f} mm2, Z {pad.modulus:.0f} mm3", **both(cell_offset(0.0) / pad.modulus)))
    sh = axis_cut(up, "z", G.PAD_Z - 0.05, "y", (cx + P.CELL_W / 2, G.FX1, free_end - G.CELL_SHOULDER_L, free_end, 0, 0))
    rows.append(Row(f"upper grip: a shoulder's root, {100 * SIDE_LOAD:.0f} % of the pull sideways at its tip", "upper_grip",
                    "bending", "across", _txt(sh), **both(SIDE_LOAD * G.CELL_SHOULDER_H / sh.modulus / sh.fill)))

    # --- the saddle and the arm's joint ---------------------------------------------------
    sad = TOP.cell_plate(L.cell_z0 + P.CELL_W, c)
    st = saddle_statics(L)
    strap, cheek = st["sections"]
    free, fixed = V.cell_y()
    ha, hb = V.cell_holes("fixed")
    xw = (P.CELL_X - P.CELL_W / 2, P.CELL_X + P.CELL_W / 2)
    pad = axis_cut(sad, "z", L.cell_z0 + P.CELL_W + SLAB, "x", (xw[0], xw[1], fixed - P.CELL_PLATE_PAD, fixed, 0, 0))
    rows.append(Row("saddle: the pad the cell's fixed end is clamped to, the cell's moment", "cell_plate", "bearing",
                    _layers("cell_plate", "z"), f"A {pad.area:.0f} mm2, Z {pad.modulus:.0f} mm3",
                    **both((pad.c[1] - P.LOAD_Y) / pad.modulus)))
    hh = (P.CSK_D["M5"] + 0.2 - P.CELL_BOLT_D_FIXED) / 2
    t_base = chord(sad, (P.CELL_X - P.CSK_D["M5"] / 2 - 0.4, ha, c - 3.0), "z", 3.5)     # beside the cone, clear of the key
    pull = (fixed - P.LOAD_Y) / (fixed - ha)                             # the front screw, if the pad opened
    under = math.pi * P.CSK_D["M5"] * (t_base - hh)
    rows.append(Row("saddle: the base under the cell's front screw", "cell_plate", "shear", "across",
                    f"A {under:.0f} mm2 ({t_base - hh:.1f} mm under the cone)", **both(pull / under),
                    note=f"{pull:.1f} N in the screw per N of pull, the pad's preload ignored"))
    base = axis_cut(sad, "y", ha, "x", (-40, 40, 0, 0, c - 30.0, c + 10.0))
    rows.append(Row("saddle: the base at the cell's front screw, hung from the ring", "cell_plate", "bending",
                    _layers("cell_plate", "y"), _txt(base), **both(st["strap"] * (ha - st["y_strap"]) / base.modulus / base.fill),
                    note=f"the strap presses the arm with {st['strap']:.2f} N per N of pull"))
    tension = st["strap"] / 2
    rows.append(Row("saddle: a cheek, between the base and the strap", "cell_plate", "tension", _layers("cell_plate", "z"),
                    _txt(cheek), **both(tension * (1 / cheek.area + st["top"] / cheek.modulus) / cheek.fill)))
    rows.append(Row("saddle: the strap where it leaves the arm's flat", "cell_plate", "bending", _layers("cell_plate", "x"),
                    _txt(strap), **both(tension * st["root"] / strap.modulus / strap.fill),
                    alone=tension * st["a"] / strap.modulus / strap.fill * t,
                    note=f"{tension * st['a'] / strap.modulus * t:.2f} MPa held as a bare cantilever, without the cheek's help"))
    tp = FR.top_plate(-1, c)
    tpc = axis_cut(tp, "z", c, "x", (-P.HALF - P.TOP_PLATE_T - 1, -P.HALF + 0.1, 0, 0, 0, 0))
    rows.append(Row("top plate: across the column's top, if it held the arm with no bracket", "top_plate_nx", "bending",
                    _layers("top_plate_nx", "z"), _txt(tpc), **both((-P.LOAD_Y - P.HALF) / tpc.modulus / tpc.fill),
                    note="the corner bracket is the tie; this is the plate alone"))

    # --- the drive ------------------------------------------------------------------------
    w_stall, w_creep = 2 * BELT_PRETENSION + f, 2 * BELT_PRETENSION + t   # on the motor's pulley
    w_idler = 2 * BELT_PRETENSION                                         # on the idler: the pull only lowers it
    mp, mb, ib = D.motor_plate(), D.motor_bracket(), D.idler_bracket()
    y_nema = P.PULLEY_Y - P.NEMA_HOLE_SPACING / 2
    strip = axis_cut(mp, "y", (D.EAR_Y[0] + y_nema) / 2, "z", (0, 0, 0, 0, P.MOTOR_Z, P.MOTOR_Z + D.PLATE_HALF + 1))
    per_screw = ((P.POCKET_X1 + D.PLATE_X1) / 2 - P.BELT_X) / P.NEMA_HOLE_SPACING / 2    # N along X per N on the pulley
    k = per_screw * (y_nema - D.EAR_Y[0]) / strip.modulus / strip.fill
    rows.append(Row("motor plate: between the motor's screws and its own", "motor_plate", "bending", _layers("motor_plate", "y"),
                    _txt(strip), stall=k * w_stall, creep=k * w_creep, note="the pulley overhangs the plate by 10.5 mm"))
    cheek_m = axis_cut(mb, "x", P.POCKET_X0 + 0.1, "y", (0, 0, D.MB_Y0 - 1, D.MB_Y0 + D.CHEEK, 0, 0))
    k = 0.5 * (P.POCKET_X1 - P.POCKET_X0) / cheek_m.modulus / cheek_m.fill
    rows.append(Row("motor bracket: a cheek where it leaves the wall on the column", "motor_bracket", "bending",
                    _layers("motor_bracket", "x"), _txt(cheek_m), stall=k * w_stall, creep=k * w_creep))
    x_in, x_out = idler_bearings_x()
    share = (x_out - P.BELT_X) / (x_out - x_in)
    bore = gap(ib, (x_in, P.PULLEY_Y, P.IDLER_Z), "y", 10.0)
    behind = chord(ib, (P.POCKET_X0 - P.BRG_W - 1.0, P.PULLEY_Y, P.IDLER_Z), "x", 3.5)
    seat_a = P.BRG_OD * P.BRG_W
    rows.append(Row("idler bracket: the inner bearing's seat", "idler_bracket", "bearing", _layers("idler_bracket", "z"),
                    f"A {seat_a:.0f} mm2 (pocket {bore:.1f}, {behind:.1f} mm of wall behind)",
                    stall=share * w_idler / seat_a, creep=share * w_idler / seat_a,
                    note=f"{100 * share:.0f} % of the idler's load"))
    roof = axis_cut(ib, "z", P.IDLER_Z + D.IDLER_ROOF_UP + 0.5, "y",
                    (P.HALF - 1, V.OUTER_WALL_X1 + 0.5, D.ARM_Y[0][0] - 1, D.ARM_Y[1][1] + 1, 0, 0))
    rows.append(Row("idler bracket: across the block above the pulley pocket", "idler_bracket", "tension",
                    _layers("idler_bracket", "z"), _txt(roof, z=False), stall=w_idler / roof.area / roof.fill,
                    creep=w_idler / roof.area / roof.fill))
    return rows


@lru_cache(maxsize=2)
def structure(L) -> tuple[Row, ...]:
    """Every printed member of the clamp loops, the load train and the drive."""
    return tuple(clamp_rows() + train_rows(L))


# =====================================================================================
# Requirement 45: the stiffness budget, jaw to jaw
# =====================================================================================
@dataclass(frozen=True)
class Term:
    """One spring in the jaw-to-jaw stiffness budget (requirement 45)."""
    name: str
    um: float                    # um per N, at the named values
    basis: str
    lo: float | None = None      # ... and at each end of the named range, where there is one
    hi: float | None = None


def belt_spans(cz: float) -> tuple[float, float, float]:
    """(carriage down to the motor pulley, carriage up to the idler, the rest of the loop: half
    round the idler and down the back run), with the carriage centre at cz. The clamp grips the
    plate's whole height, so the free spans start at its ends."""
    below = cz - P.PLATE_HALF_Z - P.MOTOR_Z
    above = P.IDLER_Z - (cz + P.PLATE_HALF_Z)
    return below, above, math.pi * PULLEY_R + P.IDLER_Z - P.MOTOR_Z


def belt_give(cz: float, ea: float = BELT_EA, seen_from: str = "idler") -> float:
    """mm per N the lower jaw moves without the position reading it. Both belt ends are clamped
    on the carriage and the motor's pulley holds, so the pull is shared by the span below (to
    the motor) and the path above (over the idler and down the back): only below / loop of it
    goes through the idler. The encoder is on the idler, so it misses just the stretch of the
    span above under that share. Counting motor steps instead misses the whole loop's give."""
    below, above, rest = belt_spans(cz)
    loop = below + above + rest
    if seen_from == "idler":
        return below * above / (ea * loop)
    return below * (above + rest) / (ea * loop)


def idler_bearings_x() -> tuple[float, float]:
    """x of the idler's two 625ZZ centres, inner (in the pocket's column-side wall) and outer."""
    return P.POCKET_X0 - P.BRG_W / 2, P.IDLER_POCKET_X1 + P.BRG_W / 2


def idler_give() -> float:
    """mm the idler's pulley sinks per N on it: its 5 mm shaft between two 625ZZ."""
    x_in, x_out = idler_bearings_x()
    a, b, s = P.BELT_X - x_in, x_out - P.BELT_X, x_out - x_in
    shaft = a ** 2 * b ** 2 / (3 * E_STEEL * math.pi * P.SHAFT_D ** 4 / 64 * s)
    return shaft + ((b / s) ** 2 + (a / s) ** 2) / BEARING_K


@lru_cache(maxsize=2)
def _fixed_terms(L) -> tuple[Term, ...]:
    """The budget's terms that do not change with the carriage's height."""
    c = L.column_h
    um = 1000.0
    out = []
    lo_hi = lambda f, rng: tuple(sorted((f(rng[0]), f(rng[1]))))     # noqa: E731
    out.append(Term("load cell", um * CELL_DEFLECTION / CELL_FULL_SCALE,
                    f"{CELL_DEFLECTION} mm at {CELL_FULL_SCALE:.0f} N"))
    dy, dx = P.BELT_FRONT_Y - P.LOAD_Y, P.BELT_X - P.LOAD_X
    f = lambda k: um * (dy ** 2 + dx ** 2) / (k * MGN_ROW_L ** 2 / 12)   # noqa: E731
    out.append(Term("guide block, tilting", f(MGN_K),
                    f"pull {dy:.0f} mm in front of the belt and {dx:.0f} beside it, "
                    f"{MGN_K / 1000:.0f} N/um over {MGN_ROW_L:.0f} mm of balls",
                    *lo_hi(f, MGN_K_RANGE)))
    a = -P.LOAD_Y
    secs = extrusion_sections()
    f = lambda k: um * a ** 2 / k                                    # noqa: E731
    out.append(Term("arm on the column, the joint", f(JOINT_K), f"{JOINT_K / 1e6:.0f} kN.m/rad", *lo_hi(f, JOINT_K_RANGE)))
    st = saddle_statics(L)
    reach = -P.HALF - st["y_strap"]                                  # the column's front face to the strap
    arm = (st["strap"] * reach ** 3 / 3) / (E_ALU * secs["thin"][1]) * st["strap"]
    out.append(Term("arm, bending", um * arm, f"{st['strap']:.2f} N per N on a {reach:.0f} mm cantilever"))

    # the saddle: a rigid lever on two springs, the ring in front and the base's rear behind
    strap, cheek = st["sections"]
    ring = P.EXT / (2 * E_PETG * cheek.area * cheek.fill) + st["give"] / 2
    t_base = c - (L.cell_z0 + P.CELL_W)
    span = TOP.base_span()
    cone = span ** 3 / (48 * E_PETG * (P.CELL_PLATE_PAD / 2) * t_base ** 3 / 12)
    rear = t_base / (E_PETG * P.CELL_W * P.CELL_PLATE_PAD / 2)
    saddle = st["strap"] ** 2 * (ring + cone) + st["base"] ** 2 * rear
    out.append(Term("saddle on the arm", um * saddle,
                    f"ring {um * ring:.2f} + base under the front screw {um * cone:.2f} um/N, x {st['strap']:.2f} squared",
                    um * saddle * 0.5, um * saddle * 1.5))

    # the carriage
    cp = C.carriage_plate(0.0)
    seat = axis_cut(cp, "y", P.PLATE_Y0 - 0.1, "x")
    ls = P.PLATE_Y0 - P.LOAD_Y
    seat_give = ls ** 3 / (3 * E_PETG * seat.inertia * seat.fill) + ls / (G_PETG * 0.5 * seat.area * seat.fill)
    out.append(Term("carriage seat, cantilever", um * seat_give,
                    f"{ls:.0f} mm, I {seat.inertia / 1e4:.1f} cm4, fill {seat.fill:.2f}"))
    m = P.CAR_TOP_Y - P.LOAD_Y
    d_lo, d_up = P.CAR_L / 2 + P.CAR_HOLE_C / 2, P.CAR_L / 2 - P.CAR_HOLE_C / 2
    screw = m * d_lo / (d_lo ** 2 + d_up ** 2) / 2
    web = axis_cut(cp, "x", C.SEAT_WEB + 0.1, "z", (0, 0, P.PLATE_Y0, P.CAR_TOP_Y, -P.CAR_HOLE_C, 0.0))
    lever = P.CAR_HOLE_B / 2 - C.SEAT_WEB
    head = math.pi / 4 * (P.HEAD_D["M3"] ** 2 - P.CLR["M3"] ** 2)
    under = P.PLATE_T - P.HEAD_H["M3"] - 0.3
    at_screw = screw * (lever ** 3 / (3 * E_PETG * web.inertia * web.fill) + under / (4 * E_PETG * head))
    out.append(Term("carriage plate on the guide block", um * at_screw / d_lo * m,
                    f"{screw:.2f} N per N in each lower M3, plate {under:.1f} mm under its head"))

    # the upper grip on the cell
    fl, _, _ = u_section("upper")
    cx = P.CELL_X - P.LOAD_X
    a_w = cx - (G.BACK0 + G.BACK1) / 2
    seat_a = math.pi / 4 * (P.HEAD_D["M4"] ** 2 - P.CELL_BOLT_D_FREE ** 2)
    grip = 0.25 ** 2 * a_w ** 3 / (3 * E_PETG * fl.inertia * fl.fill) + 0.5 * (-G.PAD_Z - G.CB_DEPTH) / (4 * E_PETG * seat_a)
    out.append(Term("upper grip floor and its screw seats", um * grip, "a quarter of the pull on the back wall; two M4 seats"))
    return tuple(out)


def compliance(L, cz: float) -> list[Term]:
    """Every member between the two jaws with what it gives per newton of pull, the carriage
    centre at cz: what a steel dummy clamped in both grips would show as machine compliance.
    The belt, the column and the idler change with height; the rest do not."""
    c = L.column_h
    um = 1000.0
    lo_hi = lambda f, rng: tuple(sorted((f(rng[0]), f(rng[1]))))     # noqa: E731
    f = lambda ea: um * belt_give(cz, ea)                            # noqa: E731
    below, above, rest = belt_spans(cz)
    loop = below + above + rest
    out = [Term("belt, idler to carriage", f(BELT_EA), f"{below:.0f} below x {above:.0f} above / (EA x {loop:.0f} loop)",
                *lo_hi(f, BELT_EA_RANGE))]
    a, h = -P.LOAD_Y, c + P.HALF - cz
    secs = extrusion_sections()
    f = lambda i: um * a ** 2 * h / (E_ALU * i)                      # noqa: E731
    out.append(Term("column, bending between the carriage and the arm", f(secs["model"][1]),
                    f"{h:.0f} mm at {a:.0f} mm lever, I {secs['model'][1] / 1e4:.1f} cm4",
                    *lo_hi(f, (secs["model"][1], secs["thin"][1]))))
    out.append(Term("idler shaft and bearings", um * 2 * below / loop * idler_give(),
                    f"the idler carries 2 x {below / loop:.2f} of the pull"))
    return out[:1] + list(_fixed_terms(L)[:2]) + out[1:2] + list(_fixed_terms(L)[2:]) + out[2:]


def budget(L, cz: float) -> tuple[float, float, float]:
    """(sum, low, high) um/N at carriage height cz: the named values, then every ranged term at
    its stiff end and at its soft end."""
    ts = compliance(L, cz)
    return (sum(t.um for t in ts), sum(t.um if t.lo is None else t.lo for t in ts),
            sum(t.um if t.hi is None else t.hi for t in ts))


def worst_height(L, n: int = 41) -> float:
    """The carriage height between the soft limits where the budget's sum is largest."""
    zs = [L.soft_lo + i * (L.soft_hi - L.soft_lo) / (n - 1) for i in range(n)]
    # only the belt and the column change with height: no need to rebuild the sections
    c = L.column_h
    i_col = extrusion_sections()["model"][1]
    return max(zs, key=lambda z: belt_give(z) + (-P.LOAD_Y) ** 2 * (c + P.HALF - z) / (E_ALU * i_col))


# =====================================================================================
# Requirement 46: does the carriage hold itself up with the motor off
# =====================================================================================
def print_fill(part: Part) -> float:
    """Share of a printed part's volume that is plastic at the README's setting: a WALL_T shell
    over its whole surface, INFILL inside."""
    return INFILL + (1 - INFILL) * min(1.0, WALL_T * part.area / part.volume)


def carriage_weight() -> dict:
    """Grams of everything that rides the rail, from the solids' volumes (prints as sliced, and
    solid), the weight in N, and the motor's detent force at the belt."""
    mov = parts.MOVING_MODULE.moving_parts_at_zero()
    grams, solid = {}, {}
    for k, v in mov.items():
        if k == "mgn_carriage":
            grams[k] = solid[k] = MGN_BLOCK_G                         # catalogue: the envelope is a solid block
        elif parts.KIND.get(k) in ("printed", "accent") or k in parts.PRINT_UP:
            solid[k] = v.volume * RHO["printed"]
            grams[k] = solid[k] * print_fill(v)
        else:
            grams[k] = solid[k] = v.volume * RHO["steel"]
    fs = [f for p in mov.values() for f in getattr(p, "fasteners", [])]
    steel = sum(HW.screw(f).volume for f in fs) + sum(HW.nut(f).volume for f in fs if f.nut_at is not None) \
        + G.retract_nut_local(G.GRIP_OPEN).volume
    grams["screws and nuts"] = solid["screws and nuts"] = steel * RHO["steel"]
    g = 9.80665e-3
    printed = sum(v for k, v in solid.items() if k in parts.PRINT_UP or parts.KIND.get(k) in ("printed", "accent"))
    other = sum(solid.values()) - printed
    detent = DETENT_NM / (PULLEY_R / 1000)
    return {"grams": grams, "total_g": sum(grams.values()), "weight": sum(grams.values()) * g,
            "solid_weight": sum(solid.values()) * g, "detent": detent,
            "fill_limit": (detent / g - other) / printed, "printed_solid_g": printed}


# =====================================================================================
# Requirement 47: what every screw in the load train ends in
# =====================================================================================
TAPPED = {"mgn_carriage": "the guide block's own thread (steel)", "load_cell": "the cell's own thread (aluminium)",
          "motor": "the motor's own thread (aluminium flange)", "encoder": "the encoder's own thread"}
TRAIN_STATIC = ("upper_grip", "cell_plate", "top_plate_nx", "arm_bracket", "motor_bracket", "motor_plate",
                "idler_bracket", "encoder_plate", "encoder_ring")
TRAIN_MOVING = ("carriage_plate",)


def anchors(owners: dict[str, Part], bought: dict[str, Part], lists: dict[str, list] | None = None) -> list[tuple]:
    """(owner, size, length, what it ends in, mm of thread in it) for every screw of the parts
    in `owners` that `lists` names (default: each part's own .fasteners). 'T-nut' if it enters a
    slot, 'steel nut' if it carries one, else the bought part its tip stands in, with the length
    of screw in that part's metal as the thread in it; None if it ends in nothing of the kind."""
    out = []
    lists = lists or {k: list(getattr(p, "fasteners", [])) for k, p in owners.items()}
    for owner, fs in lists.items():
        for f in fs:
            tip = tuple(h + d * f.length for h, d in zip(f.head, f.dir))
            if f.entry is not None:
                past = f.length - math.dist(f.head, f.entry)
                out.append((owner, f.size, f.length, "T-nut", min(past - (P.SLOT_LIP + 0.3), P.TNUT_ENGAGE[f.size])))
                continue
            if f.nut_at is not None:
                nut_h = f.square_nut[1] if f.square_nut is not None else P.NUT_H[f.size]
                out.append((owner, f.size, f.length, "steel nut", min(f.length - f.nut_at, nut_h)))
                continue
            hit = None
            for k, v in bought.items():
                bb = v.bounding_box()
                lo, hi = (bb.min.X, bb.min.Y, bb.min.Z), (bb.max.X, bb.max.Y, bb.max.Z)
                if all(lo[i] - 1e-6 <= tip[i] <= hi[i] + 1e-6 for i in range(3)):
                    hit = k
            if hit is None:
                out.append((owner, f.size, f.length, None, 0.0))
                continue
            # The thread is what of the screw lies in the bought part's metal, read on four lines beside
            # the hole (the hole itself may be drawn): whatever stands between head and part, plastic or
            # air, takes none of it.
            i = [abs(d) for d in f.dir].index(1)
            r = (P.CSK_D[f.size] if f.countersunk else P.HEAD_D[f.size]) / 2 + 0.7
            in_metal = 0.0
            for j, sgn in (((i + 1) % 3, 1), ((i + 1) % 3, -1), ((i + 2) % 3, 1), ((i + 2) % 3, -1)):
                a, b = list(f.head), list(tip)
                a[j] += sgn * r
                b[j] += sgn * r
                w = [v for k in range(3) for v in (min(a[k], b[k]) - 0.05, max(a[k], b[k]) + 0.05)]
                in_metal = max(in_metal, (bought[hit] & box(*w)).volume / 0.01)
            out.append((owner, f.size, f.length, TAPPED[hit], max(in_metal - 0.05, 0.0)))   # less the line's pad past the tip
    return out


def train_fasteners(L, cz: float) -> tuple[dict[str, Part], dict[str, Part], dict[str, list]]:
    """(owners, bought parts with their own threads, each owner's screws) of the load train and
    the drive, the carriage at cz: the inputs of anchors()."""
    import assembly as A
    c = L.column_h
    owners = {"upper_grip": G.upper_grip(L.upper_jaw_z0), "cell_plate": TOP.cell_plate(L.cell_z0 + P.CELL_W, c),
              "top_plate_nx": FR.top_plate(-1, c), "arm_bracket": TOP.arm_bracket(c), "motor_bracket": D.motor_bracket(),
              "motor_plate": D.motor_plate(), "idler_bracket": D.idler_bracket(), "encoder_plate": D.encoder_plate(),
              "encoder_ring": D.encoder_ring(), "carriage_plate": C.carriage_plate(cz)}
    assert set(owners) == set(TRAIN_STATIC + TRAIN_MOVING)
    bought = {"mgn_carriage": V.mgn_carriage(cz), "load_cell": V.load_cell(L.cell_z0), "motor": V.motor(),
              "encoder": V.encoder()}
    lists = {k: list(p.fasteners) for k, p in owners.items()} | {"rail": A.rail_fasteners()}
    return owners, bought, lists


# =====================================================================================
# Joints that hold a load by friction alone
# =====================================================================================
def friction_joints(L) -> list[tuple[str, float, float]]:
    """(joint, N it must hold at the motor's stall, N it holds at PRELOAD and MU_JOINT): the
    screws that clamp a part where it could slide along a slot. A slip here is not elastic give
    and no dummy calibration sees it. The motor plate is the one of them that does not rest on
    friction: the belt pulls its lug up against the tension screw's head, and the screw ends in a
    steel nut under the motor bracket's floor."""
    w_motor, w_idler = 2 * BELT_PRETENSION + F_STALL, 2 * BELT_PRETENSION
    c = L.column_h
    br = TOP.arm_bracket(c)
    (y_tie,) = [f.head[1] for f in br.fasteners if f.dir == (0, 0, 1)]
    tie = F_STALL * (-P.LOAD_Y - P.HALF) / (y_tie + P.HALF)       # the arm rocks on the column's front edge
    hold = lambda n, size: n * MU_JOINT * PRELOAD[size]            # noqa: E731
    n_ear = len([f for f in D.motor_plate().fasteners if f.size == "M4"])
    n_col = len([f for f in D.motor_bracket().fasteners if f.entry is not None])
    n_idl = len([f for f in D.idler_bracket().fasteners if f.entry is not None])
    n_car = len([f for f in C.carriage_plate(0.0).fasteners if f.size == "M3" and f.nut_at is None])
    return [
        (f"motor plate on its bracket ({n_ear} M4 in the tension slots; the tension screw stops it as well)", w_motor,
         hold(n_ear, "M4")),
        (f"motor bracket on the column ({n_col} M5 along the +X slot)", w_motor, hold(n_col, "M5")),
        (f"idler bracket on the column ({n_idl} M5 along the +X slot)", w_idler, hold(n_idl, "M5")),
        ("arm bracket on the column's back slot (1 M5), the arm's tie", tie, hold(1, "M5")),
        (f"carriage plate on the guide block ({n_car} M3)", F_STALL, hold(n_car, "M3")),
    ]


# =====================================================================================
# The metal in the loops (for the record: nothing here is near a limit)
# =====================================================================================
STRESS_AREA = {"M3": 5.03, "M6": 20.1}        # mm2, ISO 898
YIELD = {"8.8 screw": 640.0, "extruded 6105-T5 / 6005A-T61 bracket": 240.0, "6063-T5 extrusion": 145.0}   # MPa


def metal_rows(L) -> list[tuple[str, float, float, str]]:
    """(member, MPa, its yield MPa, at what) for the steel and aluminium that close the loops."""
    c = L.column_h
    br = TOP.arm_bracket(c)
    (y_tie,) = [f.head[1] for f in br.fasteners if f.dir == (0, 0, 1)]
    tie = F_STALL * (-P.LOAD_Y - P.HALF) / (y_tie + P.HALF)
    leg = P.BRACKET_W * P.BRACKET_T ** 2 / 6
    # a T-nut bears on the slot's two hooks only (docs/extrusion.md): its overlap on each, with the slot at the
    # wide end of what the photo gives, and no more than the hook is wide
    overlap = min((P.TNUT[1] - (P.SLOT_OPEN + PHOTO_TOL)) / 2, P.SLOT_HOOK_W)
    hooks = 2 * overlap * P.TNUT[0]
    return [
        ("grip tie screw (M3)", N_CLAMP / 2 / STRESS_AREA["M3"], YIELD["8.8 screw"],
         f"{N_CLAMP / 2:.0f} N each at the clamp force"),
        ("knob bolt (M6)", N_CLAMP / STRESS_AREA["M6"], YIELD["8.8 screw"], f"{N_CLAMP:.0f} N"),
        (f"arm bracket's leg, as a bare {P.BRACKET_T:g} mm plate", tie * (y_tie - P.HALF) / leg,
         YIELD["extruded 6105-T5 / 6005A-T61 bracket"],
         f"the arm's tie, {tie:.0f} N at stall"),
        ("slot hooks under an M5 T-nut", (PRELOAD["M5"] + tie) / hooks, YIELD["6063-T5 extrusion"],
         f"preload and tie on {hooks:.0f} mm2 ({overlap:.2f} mm of each hook)"),
    ]


# =====================================================================================
# The tables, as text (docs/loadtrain.md carries them; `python loadtrain.py` rewrites them)
# =====================================================================================
BEGIN, END = "<!-- generated by loadtrain.py: do not edit between these lines -->", "<!-- end generated -->"
BEGIN_STANDING, END_STANDING = "<!-- generated by loadtrain.py: where it stands -->", "<!-- end where it stands -->"


def _table(head: list[str], rows: list[list[str]]) -> str:
    out = ["| " + " | ".join(head) + " |", "|" + "|".join("---" for _ in head) + "|"]
    return "\n".join(out + ["| " + " | ".join(r) + " |" for r in rows])


def _mpa(v: float | None, limit: float) -> str:
    return "" if v is None else (f"**{v:.2f}**" if v > limit else f"{v:.2f}")


def report(L) -> str:
    """Every table of docs/loadtrain.md, from the model."""
    heights = {"bottom soft limit": L.soft_lo, "mid travel": (L.soft_lo + L.soft_hi) / 2, "top soft limit": L.soft_hi}
    out = []

    out.append("### Load line (requirements 36, 37)\n")
    rows = []
    for name, cz in heights.items():
        m = load_line(L, cz)
        rows.append([name, f"{cz:.1f}", f"{m['lower']['plane_x']:+.3f}", f"{m['upper']['plane_x']:+.3f}",
                     f"{m['lower']['block_y']:.3f}", f"{m['upper']['block_y']:.3f}", f"{m['jaw_y']['lower']:.3f}",
                     f"{m['jaw_y']['upper']:.3f}"])
    out.append(_table(["carriage at", "z", "lower fixed-jaw plane x", "upper fixed-jaw plane x", "lower block y",
                       "upper block y", "lower loose jaw y", "upper loose jaw y"], rows))
    m = load_line(L, L.soft_hi)
    out.append(f"\nLoad line: x {P.LOAD_X:+.1f}, y {P.LOAD_Y:.1f}. "
               f"The cell's two load screws are at y {m['screws_y'][0]:.1f} and "
               f"{m['screws_y'][1]:.1f}, x {m['screws_x'][0]:.1f}: {abs(m['screws_x'][0] - P.LOAD_X):.1f} mm from the sample "
               f"plane. The cell model's own bores are at y {m['bores']['free'][0][1]:.3f} and {m['bores']['free'][1][1]:.3f}, "
               f"x {m['bores']['free'][0][0]:.3f} (the bought model's placement is rounded). Twist on the cell: "
               f"{cell_offset(0.0) * F_TEST:.0f} N.mm at {F_TEST:.0f} N with a thin sample, "
               f"{cell_offset(P.JAW_TRAVEL) * F_TEST:.1f} with the thickest.\n")

    out.append("### Datum chain (requirement 38)\n")
    js = joints(L)
    fmt = lambda d: "**none**" if d is None else f"{d.feature}; {d.play:.3f} mm"      # noqa: E731
    out.append(_table(["joint", "chain", "X datum; play a side", "Y datum; play a side", "at assembly"],
                      [[("**" + j.name + "** (adjustable)") if j.adjustable else j.name, j.chain, fmt(j.x), fmt(j.y), j.how]
                       for j in js]))
    rx, ry = saddle_range(js)
    out.append(f"\nPlays the saddle has to take up: {datum_stack(js, 'x'):.3f} mm in X, {datum_stack(js, 'y'):.3f} in Y. "
               f"It can move {rx:.2f} each way in X and {ry:.1f} back in Y (forward freely).")
    jp = jaw_play()
    out.append(f"\nLoose jaws (requirement 41): guide pins {jp['spacing']:.1f} mm apart, a {jp['bore']:.2f} bore on one and a "
               f"{jp['slot_h']:.2f} x {jp['slot_l']:.2f} slot on the other, guided over {jp['length']:.1f} mm. "
               f"Turn about the bolt {jp['roll']:.2f} degrees; tilt of the gripping face {jp['tilt']:.2f} degrees.\n")

    out.append("### Structure (requirements 42-44)\n")
    out.append(f"Stress in MPa. Clamp: {N_CLAMP:.0f} N on the knob bolt, limit {LIMIT_CLAMP:.0f}. "
               f"Stall: {F_STALL:.0f} N at the belt "
               f"(rated current; {F_STALL_SET:.0f} N at the specified {P.DRIVER_PEAK_A} A peak, so multiply by "
               f"{F_STALL_SET / F_STALL:.2f}), limit {LIMIT_STALL['in']:.0f} in the layers and {LIMIT_STALL['across']:.0f} "
               f"across them. Held: {F_TEST:.0f} N, limit {LIMIT_CREEP:.0f}; drive rows also carry the belt's "
               f"{BELT_PRETENSION:.0f} N a span. Bold is over its limit. Sections are sliced from the solids; fill is the "
               f"share of a section that is plastic at {WALL_T:.1f} mm of wall and {100 * INFILL:.0f} % infill.\n")
    rows = structure(L)
    out.append(_table(["member", "print", "how", "layers", "section", "clamp", "stall", "held", "note"],
                      [[r.member, r.part, r.how, r.layers, r.section, _mpa(r.clamp, LIMIT_CLAMP),
                        _mpa(r.stall, LIMIT_STALL[r.layers]), _mpa(r.creep, LIMIT_CREEP), r.note] for r in rows]))
    out.append("")

    out.append("Metal in the same loops:\n")
    out.append(_table(["member", "MPa", "yield, MPa", "at"],
                      [[n, f"{v:.0f}", f"{y:.0f}", w_] for n, v, y, w_ in metal_rows(L)]))
    out.append("")

    out.append("### Stiffness budget, jaw to jaw (requirement 45)\n")
    names = [t.name for t in compliance(L, L.soft_lo)]
    per = {k: compliance(L, cz) for k, cz in heights.items()}
    body = []
    for i, n in enumerate(names):
        t = per["mid travel"][i]
        rng = "" if t.lo is None else f"{t.lo:.2f} to {t.hi:.2f}"
        body.append([n] + [f"{per[k][i].um:.2f}" for k in heights] + [rng, t.basis])
    sums = {k: budget(L, cz) for k, cz in heights.items()}
    body.append(["**sum**"] + [f"**{sums[k][0]:.1f}**" for k in heights]
                + [f"{sums['mid travel'][1]:.1f} to {sums['mid travel'][2]:.1f}", f"requirement 4: {RAW_LIMIT:.0f} um/N raw"])
    out.append(_table(["member (um per N)"] + list(heights) + ["range at mid travel", "from (at mid travel)"], body))
    zw = worst_height(L)
    secs = extrusion_sections()
    out.append(f"\nLargest sum: {budget(L, zw)[0]:.1f} um/N with the carriage centre at z {zw:.0f}. If the position were "
               f"counted in motor steps instead of read on the idler, the belt alone would give "
               f"{1000 * belt_give(L.soft_lo, seen_from='motor'):.1f}, "
               f"{1000 * belt_give(heights['mid travel'], seen_from='motor'):.1f} "
               f"and {1000 * belt_give(L.soft_hi, seen_from='motor'):.1f} um/N at the three heights. Extrusion section: "
               f"{secs['model'][0]:.0f} mm2 and I {secs['model'][1] / 1e4:.2f} cm4 as modelled, {secs['thin'][0]:.0f} mm2 and "
               f"{secs['thin'][1] / 1e4:.2f} cm4 with every wall {PHOTO_TOL} mm thinner.\n")

    out.append("### Carriage weight against the motor's detent (requirement 46)\n")
    w = carriage_weight()
    out.append(_table(["item", "g"], [[k.replace("_", " "), f"{v:.0f}" if v >= 10 else f"{v:.1f}"] for k, v in w["grams"].items()]
                      + [["**total**", f"**{w['total_g']:.0f}**"]]))
    out.append(f"\nWeight {w['weight']:.2f} N against {w['detent']:.2f} N of detent force at the belt "
               f"({1000 * DETENT_NM:.0f} mN.m on a {PULLEY_R:.2f} mm pulley): {100 * (1 - w['weight'] / w['detent']):.1f} % "
               f"in hand. Printed solid the carriage would weigh {w['solid_weight']:.2f} N. It holds while its prints "
               f"weigh under {w['fill_limit'] * w['printed_solid_g']:.0f} g in all ({100 * w['fill_limit']:.0f} % of solid).\n")

    out.append("### Screws (requirement 47)\n")
    owners, bought, lists = train_fasteners(L, L.soft_hi)
    count: dict[tuple, list[float]] = {}
    for owner, size, length, what, thread in anchors(owners, bought, lists):
        count.setdefault((owner, f"{size} x {length:.0f}", what or "**NOTHING**"), []).append(thread)
    out.append(_table(["part", "screw", "qty", "ends in", "thread in it, mm"],
                      [[o.replace("_", " "), s, str(len(v)), w_, f"{min(v):.1f}"] for (o, s, w_), v in count.items()]))
    out.append("")

    out.append("### Joints that hold by friction\n")
    out.append(_table(["joint", "must hold at stall, N", "holds, N", "times"],
                      [[n, f"{need:.0f}", f"{has:.0f}", f"{has / need:.1f}"] for n, need, has in friction_joints(L)]))
    out.append(f"\nAt {MU_JOINT} friction and {PRELOAD['M3']:.0f} / {PRELOAD['M4']:.0f} / {PRELOAD['M5']:.0f} N of preload in an "
               f"M3 / M4 / M5 nipped up on a printed seat.")
    return "\n".join(out) + "\n"


def standing(L) -> list[tuple[str, str, str]]:
    """(requirement, 'met' | 'not met' | 'measure', the numbers behind it) for 36-47, decided
    from the model."""
    heights = (L.soft_lo, (L.soft_lo + L.soft_hi) / 2, L.soft_hi)
    out = []
    ms = [load_line(L, cz) for cz in heights]
    off = max(max(abs(m[g]["plane_x"] - P.LOAD_X), abs(m[g]["block_y"] - P.LOAD_Y), abs(m["jaw_y"][g] - P.LOAD_Y))
              for m in ms for g in ("upper", "lower"))
    sym = abs((ms[0]["screws_y"][0] + ms[0]["screws_y"][1]) / 2 - P.LOAD_Y)
    out.append(("36", "met" if max(off, sym) < 1e-6 else "not met",
                f"both fixed-jaw planes at x {P.LOAD_X:+.1f} and both jaws centred on y {P.LOAD_Y:.0f} at three heights; "
                f"the cell's screws {P.CELL_HOLE_PITCH / 2:.1f} mm either side of it"))
    d = abs(ms[0]["screws_x"][0] - P.LOAD_X)
    out.append(("37", "met" if d == 4.0 and cell_offset(0.0) * F_TEST <= 40.0 else "not met",
                f"{d:.1f} mm from the sample plane; {cell_offset(0.0) * F_TEST:.0f} N.mm of twist at {F_TEST:.0f} N at most"))
    js = joints(L)
    loose = [j.name for j in js for a in "xy" if getattr(j, a) is None or getattr(j, a).play > DATUM_MAX + 1e-9]
    worst = max(getattr(j, a).play for j in js for a in "xy" if getattr(j, a) is not None)
    out.append(("38", "met" if not loose else "not met",
                f"{len(js)} joints, each with an X and a Y datum; the loosest leaves {worst:.3f} mm a side"
                if not loose else "no datum: " + ", ".join(loose)))
    rx, ry = saddle_range(js)
    sx, sy = datum_stack(js, "x"), datum_stack(js, "y")
    one = len([j for j in js if j.adjustable]) == 1
    out.append(("39", "met" if one and sx <= rx and sy <= ry else "not met",
                f"the saddle moves {rx:.2f} mm each way; the other joints' plays add up to {sx:.3f}; "
                "the gauge sits on both fixed jaws and both screws take a straight key (test_loadtrain)"))
    out.append(("40", "measure", "dial indicator on the carriage against the column's side face"))
    jp = jaw_play()
    out.append(("41", "met" if max(jp["roll"], jp["tilt"]) <= 0.5 else "not met",
                f"{jp['roll']:.2f} degrees about the bolt; the gripping face can tilt {jp['tilt']:.2f} degrees"))
    rows = structure(L)
    clamp = [r for r in rows if r.clamp is not None]
    over = [r for r in clamp if "clamp" in r.over()]
    pulled = [r for r in clamp if r.layers == "across" and r.how in ("bending", "tension")]
    in_loop = [r for r in pulled if LOOP_BYPASS not in r.member]
    top = max(clamp, key=lambda r: r.clamp)
    out.append(("42", "met" if not over and not in_loop else "not met",
                ("; ".join(f"{r.member} {r.clamp:.1f} MPa" for r in over) if over
                 else f"every section inside {LIMIT_CLAMP:.0f} MPa (highest: {top.member}, {top.clamp:.2f})")
                + ("; pulled across its layers: " + ", ".join(r.member for r in in_loop) if in_loop
                   else "; no member the steel bears on is pulled across its layers")
                + "".join(f"; beside the tie screws the {r.member.split(':')[0]}'s printed U carries {r.clamp:.2f} MPa across its layers"
                          for r in pulled if r not in in_loop)))
    top = max((r for r in rows if r.stall is not None), key=lambda r: r.stall / LIMIT_STALL[r.layers])
    out.append(("43", "met" if not [r for r in rows if "stall" in r.over()] else "not met",
                f"highest: {top.member}, {top.stall:.1f} of {LIMIT_STALL[top.layers]:.0f} MPa at {F_STALL:.0f} N "
                f"(rated current; the specified row stalls at {F_STALL_SET:.0f} N)"))
    held = sorted((r for r in rows if r.creep is not None), key=lambda r: -r.creep)[:2]
    out.append(("44", "met" if not [r for r in rows if "creep" in r.over()] else "not met",
                "highest: " + "; ".join(f"{r.member} {r.creep:.2f} MPa" for r in held)))
    zw = worst_height(L)
    out.append(("45", "met" if budget(L, zw)[0] <= RAW_LIMIT else "not met",
                f"{budget(L, zw)[0]:.1f} um/N at the worst height (z {zw:.0f}), "
                f"{budget(L, L.soft_hi)[0]:.1f} at the top soft limit; the limit is {RAW_LIMIT:.0f}"))
    w = carriage_weight()
    out.append(("46", "met" if w["weight"] < w["detent"] else "not met",
                f"{w['weight']:.2f} N against {w['detent']:.2f} N: {100 * (1 - w['weight'] / w['detent']):.1f} % in hand"))
    found = anchors(*train_fasteners(L, L.soft_hi))
    kinds = {k: len([a for a in found if (a[3] == k if k in ("T-nut", "steel nut") else a[3] in TAPPED.values())])
             for k in ("T-nut", "steel nut", "own")}
    out.append(("47", "met" if all(a[3] is not None for a in found) else "not met",
                f"{len(found)} screws: {kinds['T-nut']} into T-nuts, {kinds['steel nut']} into steel nuts, {kinds['own']} into a "
                "bought part's own thread; none in plastic"))
    return out


def standing_table(L) -> str:
    """How each requirement stands by the model, as docs/loadtrain.md's first generated block."""
    rows = [[r, f"**{v}**" if v == "not met" else v, why] for r, v, why in standing(L)]
    return _table(["Req", "", "From the model"], rows) + "\n"


def write_doc(L, path=None) -> None:
    """Replace the two generated blocks of docs/loadtrain.md with standing_table(L) and report(L)."""
    from pathlib import Path
    path = Path(path or Path(__file__).parent / "docs" / "loadtrain.md")
    text = path.read_text()
    for begin, end, body in ((BEGIN_STANDING, END_STANDING, standing_table(L)), (BEGIN, END, report(L))):
        a, b = text.index(begin), text.index(end)
        text = text[:a] + begin + "\n\n" + body + "\n" + text[b:]
    path.write_text(text)


if __name__ == "__main__":
    import assembly
    write_doc(assembly.layout())
