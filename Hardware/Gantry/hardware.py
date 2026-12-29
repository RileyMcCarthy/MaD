"""Fasteners, drawn where the parts say they go.

A printed part that screws to something lists its screws in `part.fasteners`.
Each `Fastener` says where its head bears, which way the shank points, how long
it is, and, if it goes into the 4040, where it enters the extrusion and which
way that slot runs. Drawing them shows how every part is held; the fit tests
check that every T-nut lands in a slot cavity and every shank in a slot mouth.
"""

import math
from dataclasses import dataclass, replace

from build123d import Compound, Cone, Cylinder, Part, Plane, Polygon, Pos, Rot, Vector, extrude

from geom import box, hex_x, hex_y, hex_z
import params as P


@dataclass(frozen=True)
class Fastener:
    size: str                                      # "M3" .. "M6"
    head: tuple[float, float, float]               # centre of the head's bearing face
    dir: tuple[int, int, int]                      # head -> tip, an axis direction
    length: float
    entry: tuple[float, float, float] | None = None  # where it enters a 4040 face (then a T-nut)
    slot: str = "z"                                # the way that slot runs
    countersunk: bool = False
    nut_at: float | None = None                    # a nut this far along the shank: a hex one, unless square_nut says so
    bench: bool = False                            # fitted on the bench, before the part is mounted
    before: tuple[str, ...] = ()                   # parts that go on after this screw (they may cover it)
    side_nut: bool = False                         # nut slid into a side slot, flats up (not a corner-up trap)
    square_nut: tuple[float, float] | None = None  # the nut is a thin square one (DIN 562), flats level: (across flats, thickness)
    tnut: tuple[float, float, float] | None = None  # a T-nut other than the size's own (tnut_size): (along the slot, across, thick)
    button_flange: bool = False                    # an ISO 7380-2 flanged button head (params.FLANGE_HEAD), not a socket head


# Lengths BelMetric and McMaster-Carr stock and the M3 kits carry: 14, 18 and 22 are not in most kits.
STOCK_LEN = (5.0, 6.0, 8.0, 10.0, 12.0, 16.0, 20.0, 25.0, 30.0, 35.0, 40.0, 45.0, 50.0)


def tnut_length(head_to_face: float, size: str = "M5") -> float:
    """Shortest stock screw that runs through `head_to_face` of printed part and engages
    params.TNUT_ENGAGE[size] of a T-nut's thread (its near face sits 0.3 under the slot lip),
    without reaching the slot floor. Use this for every screw into the extrusion."""
    need = head_to_face + P.SLOT_LIP + 0.3 + P.TNUT_ENGAGE[size]
    ceiling = head_to_face + P.SLOT_DEPTH - 0.2
    for L in STOCK_LEN:
        if L >= need:
            assert L <= ceiling, f"no stock {size} between {need:.1f} and {ceiling:.1f} mm"
            return L
    raise ValueError(head_to_face)


def moved(f: "Fastener", dz: float = 0.0, flip_about_x: bool = False, origin=(0.0, 0.0, 0.0)) -> "Fastener":
    """The same fastener in another frame: optionally turned over about X, then moved.
    Every field travels (head, dir AND entry), so nothing is silently dropped."""
    def pt(p):
        if p is None:
            return None
        x, y, z = p
        if flip_about_x:
            y, z = -y, -z
        return (origin[0] + x, origin[1] + y, origin[2] + z + dz)
    d = f.dir if not flip_about_x else (f.dir[0], -f.dir[1], -f.dir[2])
    return replace(f, head=pt(f.head), dir=tuple(int(v) for v in d), entry=pt(f.entry))


_ROT = {(0, 0, 1): Rot(0, 0, 0), (0, 0, -1): Rot(180, 0, 0), (1, 0, 0): Rot(0, 90, 0),
        (-1, 0, 0): Rot(0, -90, 0), (0, 1, 0): Rot(-90, 0, 0), (0, -1, 0): Rot(90, 0, 0)}


def is_hex_head(f: Fastener) -> bool:
    """The grip's M6 knob bolts are the machine's only hex heads (ISO 4017: params.KNOB_HEAD_AF,
    KNOB_HEAD_H); every other screw is a socket, button or countersunk head."""
    return f.size == P.GRIP_SCREW


def _hex_head(f: Fastener) -> Part:
    """An ISO 4017 head behind f.head, turned as geom's hex pockets are, so it lies in the knob's socket."""
    k = [abs(v) for v in f.dir].index(1)
    across = [f.head[i] for i in range(3) if i != k]
    return (hex_x, hex_y, hex_z)[k](f.head[k] - f.dir[k] * P.KNOB_HEAD_H, f.head[k], *across, P.KNOB_HEAD_AF)


def screw(f: Fastener) -> Part:
    d = P.CLR[f.size] - 0.5
    shank = Pos(0, 0, f.length / 2) * Cylinder(d / 2, f.length)
    if is_hex_head(f):
        return _hex_head(f) + Pos(*f.head) * (_ROT[f.dir] * shank)
    if f.button_flange:
        dc, k = P.FLANGE_HEAD[f.size]
        head = Pos(0, 0, -k / 2) * Cylinder(dc / 2, k)
        head -= Pos(0, 0, -k + k * 0.3) * Cylinder(P.KEY[f.size] / 2, k * 0.6)       # hex socket (round, close enough)
    elif f.countersunk:
        cd = P.CSK_D[f.size]
        h = (cd - d) / 2                                    # 90-degree head, flush at `head`
        head = Pos(0, 0, h / 2) * Cone(cd / 2, d / 2, h)
    else:
        hd, hh = P.HEAD_D[f.size], P.HEAD_H[f.size]
        head = Pos(0, 0, -hh / 2) * Cylinder(hd / 2, hh)
        head -= Pos(0, 0, -hh + hh * 0.3) * Cylinder(hd * 0.25, hh * 0.6)    # hex socket (round, close enough)
    return Pos(*f.head) * (_ROT[f.dir] * (head + shank))


def tnut_size(f: Fastener) -> tuple[float, float, float]:
    """(along the slot, across it, thick under the lip) of the T-nut f goes into: the size's own
    nut (params.TNUT_M3 for an M3, params.TNUT for an M5) unless f.tnut names another."""
    if f.tnut is not None:
        return f.tnut
    return P.TNUT_M3 if f.size == "M3" else P.TNUT


def _m3_nut() -> Part:
    """The rail's 13179 (params.TNUT_M3) with its shoulder at z 0 and its neck up (+z), its
    length along x: a V-bottomed section run along the slot, cut to the plan's parallelogram."""
    length, wings, under = P.TNUT_M3
    neck, up = P.TNUT_M3_NECK
    flat = wings / 2 - under                                      # the V's flanks at 45 degrees from the shoulder
    section = [(-neck / 2, up), (neck / 2, up), (neck / 2, 0.0), (wings / 2, 0.0), (flat, -under),
               (-flat, -under), (-wings / 2, 0.0), (-neck / 2, 0.0)]
    bar = extrude(Polygon(*section, align=None), amount=length / 2, dir=(0, 0, 1), both=True)
    bar = Rot(0, 90, 0) * Rot(0, 0, 90) * bar                      # section (y, z), run along x
    s = wings / math.tan(math.radians(P.TNUT_M3_END))             # how far each slanted end runs along the nut
    plan = [(length / 2, wings / 2), (length / 2 - s, -wings / 2), (-length / 2, -wings / 2), (-length / 2 + s, wings / 2)]
    return bar & extrude(Polygon(*plan, align=None), amount=up + under + 2.0, dir=(0, 0, 1), both=True)


def key(f: Fastener) -> float | None:
    """The hex key a screw takes, across flats in mm: the size's own (params.KEY) for a socket head; the smaller
    one a countersunk (ISO 10642) or flanged button (ISO 7380-2) head takes; None for a hex-head knob bolt, which
    is pressed into its knob."""
    if is_hex_head(f):
        return None
    if f.countersunk or f.button_flange:
        return {"M5": 3.0}[f.size]
    return P.KEY[f.size]


def record_id(f: Fastener) -> str:
    """The sourcing record (sourcing.BY_ID) of the screw f is: size, length and head kind."""
    stem = f"{f.size.lower()}x{f.length:g}"
    if f.button_flange:
        return stem + "_button_flange"
    if f.countersunk:
        return stem + "_csk"
    return stem + "_hex" if is_hex_head(f) else stem


def tnut_record_id(f: Fastener) -> str | None:
    """The sourcing record of the T-nut f goes into, or None when it enters no extrusion."""
    if f.entry is None:
        return None
    ids = {(None, "M3"): "tnut_m3", (None, "M5"): "tnut_m5_hammer", (P.ROLL_IN_TNUT, "M5"): "tnut_m5_roll_in"}
    return ids[(f.tnut, f.size)]


def tnut(f: Fastener) -> Part | None:
    """The T-nut under the slot lip, centred on the shank and lying along its slot: the rail's
    13179 as the maker draws it, its neck in the mouth; the others as their envelope."""
    if f.entry is None:
        return None
    along, across, t = tnut_size(f)
    near = Vector(*f.entry) + Vector(*f.dir) * (P.SLOT_LIP + 0.3)  # the nut's near face (its shoulder)
    hole = Pos(*(near + Vector(*f.dir) * (t / 2))) * (_ROT[f.dir] * Cylinder(P.CLR[f.size] / 2 - 0.3, 20))
    if f.size == "M3" and f.tnut is None:
        e_slot = Vector(*[1.0 if a == f.slot else 0.0 for a in "xyz"])
        plane = Plane(origin=near, x_dir=e_slot, z_dir=Vector(*f.dir) * -1)
        return plane.location * _m3_nut() - hole
    c = near + Vector(*f.dir) * (t / 2)
    k = [abs(v) for v in f.dir].index(1)
    dims = [across, across, across]
    dims["xyz".index(f.slot)] = along
    dims[k] = t
    return box(c.X - dims[0] / 2, c.X + dims[0] / 2, c.Y - dims[1] / 2, c.Y + dims[1] / 2,
               c.Z - dims[2] / 2, c.Z + dims[2] / 2) - hole


def nut(f: Fastener) -> Part | None:
    """The nut at f.nut_at: a hex nut, or the square nut f.square_nut describes."""
    if f.nut_at is None:
        return None
    hole = Cylinder(P.CLR[f.size] / 2 - 0.3, 40)
    if f.square_nut is not None:
        af, h = f.square_nut
        n = box(-af / 2, af / 2, -af / 2, af / 2, 0.0, h) - hole
    else:
        af = P.NUT_AF[f.size]
        r = af / math.sqrt(3)
        pts = [(r * math.cos(math.radians(30 + 60 * k)), r * math.sin(math.radians(30 + 60 * k))) for k in range(6)]
        n = extrude(Polygon(*pts, align=None), amount=P.NUT_H[f.size]) - hole
        if f.dir[0] != 0 and not f.side_nut:
            n = Rot(0, 0, 30) * n          # match the traps, which stand a corner up
    return Pos(*(Vector(*f.head) + Vector(*f.dir) * f.nut_at)) * (_ROT[f.dir] * n)


def parts_for(fs: list[Fastener]) -> dict[str, Part]:
    """Screws, T-nuts and nuts, one combined solid per kind (cheap to render)."""
    out = {"screws": [], "tnuts": [], "nuts": []}
    for f in fs:
        out["screws"].append(screw(f))
        if (t := tnut(f)) is not None:
            out["tnuts"].append(t)
        if (n := nut(f)) is not None:
            out["nuts"].append(n)
    return {k: Compound(children=v) for k, v in out.items() if v}
