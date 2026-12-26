"""Access check: can every nut, screw, T-nut and tie be fitted in the assembled machine?

For every fastener of every part (assembly.static_parts + the carriage, and their .fasteners):

(a) NUT CORRIDOR. A nut in a trap (f.nut_at) goes in straight: along the screw's axis from the
    side its trap opens to, or across it from one of four sides, whichever is clearest. A trap that is shut along
    the axis (a slot's roof, a pocket's floor) is no way in. Where no straight way is clear of
    the nut's own part, a way with a turn is looked for: laid in beside the seat along the axis
    and slid across. Along the axis a corridor is the nut's own section grown to across
    corners + CORRIDOR_GROW (a hex in the trap's orientation; a square for a square nut), from
    the trap's mouth CORRIDOR_OUT mm out. Across it the nut slides flats to the slot's walls at
    its own size, from its seat CORRIDOR_OUT mm out: the slot is the nut's own shape all the
    way, and how tight it holds the nut is the part's choice. Reported: the overlap (mm3) of
    the best corridor with the part the trap is in (its host: found, because a screw's nut may
    lie in another part than the one that lists the screw), and with every other part. A nut
    goes in when its host goes on, so what blocks it is the host itself and the parts that are
    already on the machine then (BUILD_ORDER). A part that goes on later may cover the way:
    that is listed, and the README has to say the nut goes in first. Bench nuts go in before
    the part is mounted, so only the host counts for them.
(b) DRIVER. A shaft of the head's diameter (socket/button/countersunk head; the hex head's across
    corners) on the screw's axis, from the head's bearing face DRIVER_L mm out. Overlap with every
    part but the screw's own seat region and the parts fitted after the screw (f.before). Static
    screws: with the carriage at either soft limit (it is moved out of the way), passing if
    either is clear; carriage screws: carriage at mid travel. Bench screws: own part only.
    Where that shaft is blocked, one named rule may still pass the screw: KEY_NOT_HEAD (below).
(c) T-NUT. A T-nut enters its slot through the mouth at f.entry: the box of its plan (along the
    slot x across it) from the face out TNUT_OUT mm must be clear of every part that is on the
    machine when the nut goes in: when its screw's part goes on, or earlier where the README
    loads a whole extrusion's slots at one step (SLOTS_LOADED).
(e) HAMMER NUT, PLACED BLIND OR BESIDE A LEAD. At the trays' M5 screws into the skeleton (the twelve
    frame screws and the frame bond: each nut is set in its slot before the skeleton goes in and is
    not reached again) and at each site drawn with the roll-in nut (params.ROLL_IN_TNUT, the four
    switch brackets), a hammer nut (params.TNUT): dropped into the slot face lengthwise (its plan,
    TNUT[1] along the slot x TNUT[0] across it, from the face out TNUT_OUT mm, clear of every part on
    the machine when it goes in, as (c)) and turned a quarter turn under the lip. Its two turning
    corners are rounded to its width, so it sweeps a disc TNUT[1] across, TNUT[2] deep under the
    lip: that disc must stay inside its extrusion's cavity and length and clear of every part and
    T-nut on the machine then. Turned, it lies TNUT[1] across the slot: that must be clear of every
    other T-nut and of every harness cable of the finished machine (a lead laid beside it). A switch
    bracket slides in its slot, so at a bracket's site the turned nut must also clear every switch
    lead with that bracket at the lowest, the middle and the highest roller height it can be set
    to (parts.endstops.bracket_range, the brackets it pushes moved with it, the leads laid for
    that setting). Each row names the nut its site is drawn with: the trays' sites take the hammer
    nut they are drawn with, and a site that takes none is drawn with the roll-in nut.
(d) TIE. Every tie station (harness.stations: tie saddles, windows, arches) is probed in its own
    frame (a = along the cable, o = toward the cable, b = a x o): the anchor's thickness along o
    and width along b, the free gap behind it along -o, the free length along a in that gap, and
    the room past the anchor's two edges (+-b) for the strap to wrap round to the cable. A 2.5 mm
    tie (TIE_W x TIE_T strap) needs gap >= TIE_T + TIE_PLAY, free length >= TIE_W + TIE_PLAY, and
    the edges clear. A tie arch holds a part, not a cable: its bar is the arch's bridge.

BUILD_ORDER is the README's "Assembly order" as data: every part of the machine under the step
that puts it on, in order. test_access holds it to the README and to every screw's f.before.

Usage (from Hardware/Gantry):
    .venv/bin/python tools/accesscheck.py --out access.json     # the whole machine
    .venv/bin/python tools/accesscheck.py --selftest            # calibration: endstop_soft_lo's z 14.5 M2 trap
    .venv/bin/python tools/accesscheck.py --only nuts,drivers,tnuts,hammer,ties
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
from dataclasses import replace
from pathlib import Path

from build123d import Cylinder, Plane, Polygon, Pos, Rot, Vector, extrude

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))

import assembly as A    # noqa: E402
import geom             # noqa: E402
import hardware as HW   # noqa: E402
import harness as Hn    # noqa: E402
import params as P      # noqa: E402
from parts import endstops as E  # noqa: E402

CORRIDOR_GROW = 0.2     # nut across corners + this
CORRIDOR_OUT = 15.0     # mm past the trap's mouth
BESIDE_STEP = 0.1       # a nut laid in beside its seat is tried this far apart
DRIVER_L = 60.0
TNUT_OUT = 15.0
TIE_W, TIE_T, TIE_PLAY = 2.5, 1.0, 0.3
FLAG_MM3 = 0.05         # an overlap above this is reported as a failure (below: numerical contact)
KEY_SHAFT = 2.0         # a hex key's shaft, over the key's across-flats: a ball driver or a bit, not a handle

# The README's "Assembly order": (step, the parts that step puts on the machine, in order). A part made up on
# the bench (step 1) is listed where it reaches the machine, with the part that carries it.
BUILD_ORDER: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("2", ("xbeam", "ballast", "spoke_f", "spoke_r", "column", "bracket_px", "bracket_nx", "bracket_ny", "bracket_py",
           "arm", "top_plate_nx", "arm_bracket")),
    ("3", ("tray_fl", "foot_fl", "foot_pad_fl", "tray_fr", "foot_fr", "foot_pad_fr", "tray_rl", "foot_rl", "foot_pad_rl",
           "tray_rr", "foot_rr", "foot_pad_rr", "ballast_top", "end_closure_px", "end_closure_py", "end_closure_nx",
           "end_closure_ny")),
    ("4", ("rail", "mgn_carriage", "carriage_plate")),
    ("5.1", ("motor_bracket",)),
    ("5.2", ("idler_bracket", "bearings")),
    ("5.3", ("idler_pulley", "idler_shaft")),
    ("5.4", ("coupler", "encoder_plate", "encoder_ring", "encoder")),
    ("5.5", ("idler_guard",)),
    ("5.8", ("motor_plate", "motor", "drive_pulley", "motor_lead_arm")),
    ("5.9", ("belt_clamp",)),
    ("6", ("lower_pins", "lower_jaw", "lower_washers", "lower_knob")),
    ("7.2", ("cell_plate", "load_cell", "lead_clamp", "upper_grip", "upper_pins", "upper_jaw", "upper_washers", "upper_knob")),
    ("7.3", ("ds2_carrier", "board")),
    ("7.6", ("cable_cover",)),
    ("8", ("endstop_esd_lo", "switch_esd_lo", "endstop_soft_lo", "switch_soft_lo", "endstop_soft_hi", "switch_soft_hi",
           "endstop_esd_hi", "switch_esd_hi")),
    ("9", ("edge_board", "p2_module", "rl_carrier", "dcdc_5v", "usb_block", "usb_plate", "ctrl_adapter",
           "prop_plug", "driver", "din_rail", "din_washers", "k1_relay", "f1_fuse", "f2_fuse", "r_inrush", "wago_holder",
           "wagos", "jack_block", "dc_inlet", "estop", "estop_block",
           "estop_legend", "rocker", "reset_button", "reset_block")),
    ("11.1", ("slot_covers",)),
    ("11.2", ("encoder_cover",)),
    ("11.3", ("head_cap",)),
    ("11.4", ("drip_tray",)),
    ("11.5", ("lid_fr", "lid_fl", "lid_rl", "lid_rr")),
    ("11.6", ("foot_hood",)),
    ("11.7", ("lead_grommet",)),
    ("11.8", ("motor_cover",)),
)
# An extrusion whose slots are all loaded with their T-nuts at one step, before the part named goes on (README
# step 7.1: the saddle's ring closes the arm's front end, so every nut of the arm goes in first).
SLOTS_LOADED = {"arm": "cell_plate"}
TRAYS = "tray_"         # the parts whose M5 T-nuts are placed blind (check (e)): the plinth's four trays, by name


def arrival() -> dict[str, int]:
    """Part name -> its place in BUILD_ORDER."""
    return {n: i for i, n in enumerate(n for _, names in BUILD_ORDER for n in names)}


def step_of(name: str) -> str:
    """The README step that puts `name` on the machine."""
    return next(step for step, names in BUILD_ORDER if name in names)


def on_before(name: str, other: str, order: dict[str, int] | None = None) -> bool:
    """`name` is already on the machine when `other` goes on. A part the order does not know is
    taken as on from the start, so it is never excused."""
    order = order or arrival()
    return order.get(name, -1) < order.get(other, -1)


def _turn(d):
    """The turn that lays +z along d: a tool drawn up z is put on a screw's axis by it."""
    return Plane(origin=(0, 0, 0), z_dir=tuple(d)).location


def _across(d) -> list[tuple[float, float, float]]:
    """The two ways across the screw's axis d (a machine axis) that a nut can be slid in along:
    the machine's axes that lie square to d."""
    return [e for e in ((1, 0, 0), (0, 1, 0), (0, 0, 1)) if abs(sum(e[i] * d[i] for i in range(3))) < 1e-9]


def _way(u, sign) -> str:
    """A name for the way sign * u along a machine axis: "+x", "-z"."""
    k = next(k for k in range(3) if abs(abs(u[k]) - 1.0) < 1e-9)
    return f"{'+-'[sign * u[k] < 0]}{'xyz'[k]}"


def _prism(poly, s0, s1, origin, d, rot30):
    """A prism of section `poly` (local xy) from s0 to s1 along unit axis d (one of the six),
    placed at origin, the section turned like hardware.nut turns its nut."""
    sec = Polygon(*poly, align=None)
    sol = Pos(0, 0, s0) * extrude(sec, amount=s1 - s0)
    if rot30:
        sol = Rot(0, 0, 30) * sol
    return Pos(*origin) * (HW._ROT[tuple(int(v) for v in d)] * sol)


def trap_mouth(f, part, sign, h, af) -> tuple[float, bool]:
    """(how far along the axis the trap ends, whether it is open that way), from the nut's seat,
    `sign` = +1 toward the tip, -1 toward the head. Two rings of 12 points are stepped out from
    the nut's face: one just outside the trap's flats (radius (af + TRAP)/2 + 0.1, every 30 deg,
    so either hex orientation), one inside them, half-way out from the screw's bore. The mouth
    is the first station where the outer ring is in air: a trap is deeper than the nut on some
    parts (the lids'), so it is found, not assumed. Where the inner ring meets material first,
    the trap is shut that way (the roof of a side slot, the floor of a pocket): the way then
    starts at the nut's own face, through whatever shuts it."""
    axis = Vector(*f.dir)
    e1 = Vector(*_across(f.dir)[0])
    e2 = axis.cross(e1)
    seat = Vector(*f.head) + axis * f.nut_at
    start = h if sign > 0 else 0.0

    def ring(s, r):
        c = seat + axis * (start + sign * s)
        return sum(part.is_inside(c + e1 * (r * math.cos(math.radians(30 * k))) + e2 * (r * math.sin(math.radians(30 * k))))
                   for k in range(12))
    r_out, r_in = (af + 0.3) / 2 + 0.1, (P.CLR[f.size] + af) / 4
    base, s = None, 0.0
    while s <= 20.0:
        solid = ring(s, r_out)
        if base is None:
            base = solid                   # inside the trap: the points off its flats are in the wall
            if base == 0:
                return start, True
        elif solid <= base // 2:           # the wall has ended: the mouth (an obstacle past it may keep a few)
            return start + sign * s, True
        if ring(s, r_in) > 6:
            return start, False
        s += 0.1
    return start + sign * 0.4, True


def nut_host(f, parts: dict, owner: str) -> str:
    """The part f's nut lies in: the one with the most material just outside the nut's corners,
    half-way up it (a screw's nut is often in the part the screw pulls on, not the one that
    lists it). The owner if nothing is found there."""
    axis = Vector(*f.dir)
    e1 = Vector(*((0, 1, 0) if f.dir[1] == 0 else (1, 0, 0)))
    e2 = axis.cross(e1)
    af, h = f.square_nut if f.square_nut is not None else (P.NUT_AF[f.size], P.NUT_H[f.size])
    r = af / (math.sqrt(2) if f.square_nut is not None else math.sqrt(3)) + 0.6
    c = Vector(*f.head) + axis * (f.nut_at + h / 2)
    pts = [c + e1 * (r * math.cos(math.radians(30 * k))) + e2 * (r * math.sin(math.radians(30 * k))) for k in range(12)]
    best, n_best = owner, 0
    for k, p in parts.items():
        b = A._bounds(p)
        n = sum(1 for q in pts if b[0] <= q.X <= b[3] and b[1] <= q.Y <= b[4] and b[2] <= q.Z <= b[5] and p.is_inside(q))
        if n > n_best or (n == n_best and n and k == owner):
            best, n_best = k, n
    return best


def _nut_size(f) -> tuple[float, float, float]:
    """(across flats, height, across corners + CORRIDOR_GROW) of f's nut."""
    if f.square_nut is not None:
        return *f.square_nut, f.square_nut[0] * math.sqrt(2) + CORRIDOR_GROW
    return P.NUT_AF[f.size], P.NUT_H[f.size], 2 * P.NUT_AF[f.size] / math.sqrt(3) + CORRIDOR_GROW


def _slides(f):
    """[(the way's name, the nut's own frame for it: x the way it comes from, z up the screw from
    its seat, how wide it is across that way, how long along it)] for the four ways across the
    screw. The nut slides flats to the slot's walls, and is taken at its own size: a slot is the
    nut's own shape all the way in, and how tight it holds the nut is the part's choice (some are
    a press fit)."""
    af, h, _ = _nut_size(f)
    seat = tuple(Vector(*f.head) + Vector(*f.dir) * f.nut_at)
    wide, long_ = (af, af) if f.square_nut is not None else (af, 2 * af / math.sqrt(3))
    return [(_way(u, sg), Plane(origin=seat, x_dir=tuple(sg * v for v in u), z_dir=tuple(f.dir)).location, wide, long_)
            for u in _across(f.dir) for sg in (-1, 1)]


def nut_corridors(f, part=None):
    """[(label, solid)] the straight ways in for f's nut, in the machine frame. Along the axis: a
    round tube (across corners + CORRIDOR_GROW) from the trap's mouth CORRIDOR_OUT out; inside the
    trap nothing is tested (the trap is the nut's own shape: test_fit checks the nut sits in it).
    Where the trap is shut that way the tube starts at the nut's face, so what shuts it is in it.
    Across the axis: the nut's box on its seat, swept CORRIDOR_OUT out from the screw's axis
    (the half of the nut behind the axis lies in the slot's own end)."""
    seat = tuple(Vector(*f.head) + Vector(*f.dir) * f.nut_at)
    d = tuple(f.dir)
    af, h, ac = _nut_size(f)

    def tube(s0, s1):
        if f.square_nut is not None:
            g = af + CORRIDOR_GROW
            return _prism([(-g / 2, -g / 2), (g / 2, -g / 2), (g / 2, g / 2), (-g / 2, g / 2)], s0, s1, seat, d, False)
        return Pos(*(Vector(*seat) + Vector(*d) * ((s0 + s1) / 2))) * (_turn(d) * Cylinder(ac / 2, s1 - s0))
    out = []
    for sign, label in ((1, "+axis (from the tip side)"), (-1, "-axis (from the head side)")):
        m, is_open = trap_mouth(f, part, sign, h, af) if part is not None else ((h + 0.4 if sign > 0 else -0.4), True)
        s0, s1 = sorted((m, m + sign * CORRIDOR_OUT))
        out.append((f"{label}, {'mouth at' if is_open else 'shut: from the nut at'} {m:.2f}", tube(s0, s1)))
    for way, frame, wide, long_ in _slides(f):
        out.append((f"{way} (slid in sideways)", frame * geom.box(0.0, long_ / 2 + CORRIDOR_OUT, -wide / 2, wide / 2, 0.0, h)))
    return out


def nut_corridors_beside(f):
    """[(label, solid)] the ways in with a turn: the nut is laid in beside its seat along the
    screw's axis (a groove next to a boss) and slid across under it. The groove may lie any
    distance out, so each way is tried with the nut laid down from one nut's length out to
    CORRIDOR_OUT, BESIDE_STEP apart."""
    _, h, _ = _nut_size(f)
    out = []
    for way, frame, wide, long_ in _slides(f):
        for k in range(int((CORRIDOR_OUT - long_) / BESIDE_STEP) + 1):
            at = long_ + BESIDE_STEP * k
            slide = geom.box(0.0, at + long_ / 2, -wide / 2, wide / 2, 0.0, h)
            for sign, z0, z1 in ((1, h, h + CORRIDOR_OUT), (-1, -CORRIDOR_OUT, 0.0)):
                drop = geom.box(at - long_ / 2, at + long_ / 2, -wide / 2, wide / 2, z0, z1)
                out.append((f"{'+-'[sign < 0]}axis {at:.1f} out to {way}, then slid in", frame * (slide + drop)))
    return out


def key_shaft(f):
    """The hex key's own shaft on the screw's axis, DRIVER_L out from the head: KEY_SHAFT over the key."""
    d = P.KEY[f.size] + KEY_SHAFT
    rot = _turn(tuple(-v for v in f.dir))
    return d, Pos(*f.head) * (rot * Pos(0, 0, DRIVER_L / 2 + 0.3) * Cylinder(d / 2, DRIVER_L))


def head_way(f):
    """The way the screw itself comes in along its axis: its head's diameter, from the head's
    bearing face out by the screw's whole length and a head's height."""
    d, _ = driver(f)
    out = f.length + P.HEAD_H[f.size] + 1.0
    rot = _turn(tuple(-v for v in f.dir))
    return Pos(*f.head) * (rot * Pos(0, 0, out / 2 + 0.05) * Cylinder(d / 2, out))


def key_not_head(f, hits_with) -> tuple[bool, str]:
    """KEY_NOT_HEAD: a socket screw is turned by its key, not by something its head's size. Where
    the head-sized shaft is blocked (a key port in a wall over the screw), the screw still passes
    if the key's shaft (key + KEY_SHAFT, DRIVER_L long) is clear AND the screw itself has room to
    come in along its axis (head_way clear: its whole length and its head, in front of its seat).
    hits_with(solid) -> {part: mm3}."""
    if HW.is_hex_head(f):
        return False, "a hex head takes a socket over its corners, not a key"
    _, key = key_shaft(f)
    k_hits = {k: v for k, v in hits_with(key).items() if v > FLAG_MM3 or v < 0}
    if k_hits:
        return False, f"the key's shaft is blocked too: {k_hits}"
    w_hits = {k: v for k, v in hits_with(head_way(f)).items() if v > FLAG_MM3 or v < 0}
    if w_hits:
        return False, f"the key's shaft is clear, but the screw has no room to come in along its axis: {w_hits}"
    return True, "KEY_NOT_HEAD: the key's shaft is clear and the screw has room to come in along its own axis"


def driver(f):
    if f.button_flange:
        d = P.FLANGE_HEAD[f.size][0]
    elif f.countersunk:
        d = P.CSK_D[f.size]
    elif HW.is_hex_head(f):
        d = 2 * P.KNOB_HEAD_AF / math.sqrt(3)                # a hex head: a socket over its corners
    else:
        d = P.HEAD_D[f.size]
    rot = _turn(tuple(-v for v in f.dir))
    return d, Pos(*f.head) * (rot * Pos(0, 0, DRIVER_L / 2 + 0.05) * Cylinder(d / 2, DRIVER_L))


def tnut_corridor(f):
    along, across, _ = HW.tnut_size(f)
    e = f.entry
    k = [abs(v) for v in f.dir].index(1)
    s = -f.dir[k]                       # out of the slot: against the screw's direction
    lo = [e[i] - across / 2 for i in range(3)]
    hi = [e[i] + across / 2 for i in range(3)]
    j = "xyz".index(f.slot)
    lo[j], hi[j] = e[j] - along / 2, e[j] + along / 2
    if s > 0:
        lo[k], hi[k] = e[k] + 0.05, e[k] + TNUT_OUT
    else:
        lo[k], hi[k] = e[k] - TNUT_OUT, e[k] - 0.05
    return geom.box(lo[0], hi[0], lo[1], hi[1], lo[2], hi[2])


def hammer_drop(f):
    """The way a hammer nut drops into f's slot face: lengthwise, TNUT[1] along the slot by
    TNUT[0] across it, from the face TNUT_OUT out."""
    return tnut_corridor(replace(f, tnut=(P.TNUT[1], P.TNUT[0], P.TNUT[2])))


def hammer_turn(f):
    """The disc a hammer nut sweeps as it turns under the lip at f: TNUT[1] across, from its
    near face (0.3 under the hooks) TNUT[2] deep."""
    d = Vector(*f.dir)
    near = Vector(*f.entry) + d * (P.SLOT_LIP + 0.3)
    return Pos(*(near + d * (P.TNUT[2] / 2))) * (HW._ROT[f.dir] * Cylinder(P.TNUT[1] / 2, P.TNUT[2]))


def hammer_turned(f):
    """The hammer nut where it ends up at f: turned, TNUT[1] across the slot."""
    return HW.tnut(replace(f, tnut=P.TNUT))


def hammer_over_range(L, which):
    """{setting: {lead: mm3}}: the switch leads a turned hammer nut under bracket `which` lies
    across, with the bracket at the low, middle and high end of its range."""
    lo, hi = E.bracket_range(L, which)
    out = {}
    for label, z in (("low", lo), ("mid", (lo + hi) / 2), ("high", hi)):
        at = E.pushed(L, which, z)
        (f,) = [g for g in E.endstop_bracket(which, at[which]).fasteners if g.size == "M5"]
        turned = hammer_turned(f)
        out[label] = {f"lead of {E.name(k)}": round(v, 3) for k in E.ORDER for c in E.lead_solids(L, k, at)
                      if (v := (turned & c).volume) > FLAG_MM3}
    return out


# ---------------------------------------------------------------------------------------------
class Scene:
    def __init__(self, parts: dict):
        self.parts = parts
        self.box = {k: A._bounds(v) for k, v in parts.items()}

    def overlaps(self, solid, skip=(), tol=0.01):
        bb = A._bounds(solid)
        out = {}
        for k, p in self.parts.items():
            if k in skip or A._apart(bb, self.box[k]):
                continue
            try:
                v = (solid & p).volume
            except Exception:
                v = -1.0
            if v > tol or v < 0:
                out[k] = round(v, 3)
        return out


def _covers(name, before):
    return any(name == b or name.endswith("_" + b) for b in before)


def owner_map(stat, moving):
    """fastener id -> its own part name."""
    own = {}
    for d in (stat, moving):
        for k, p in d.items():
            for f in getattr(p, "fasteners", []) or []:
                own[id(f)] = k
    return own


def check_nuts(stat, mov, stat_fs, mov_fs, own, log):
    rows = []
    allp = stat | mov
    scene = Scene(allp)
    order = arrival()
    for f in stat_fs + mov_fs:
        if f.nut_at is None:
            continue
        o = own.get(id(f), "?")
        host = nut_host(f, allp, o)
        mine = allp.get(host)
        skip = {o, host} | {k for k in allp if _covers(k, f.before)}
        ways = [(label, cor, (cor & mine).volume if mine is not None else 0.0) for label, cor in nut_corridors(f, mine)]
        if all(v > FLAG_MM3 for _, _, v in ways):          # no straight way past its own part: one with a turn
            ways += [(label, cor, (cor & mine).volume) for label, cor in nut_corridors_beside(f)]
        cands = []
        for label, cor, self_v in ways:
            # what else is in a way is looked for only where the nut's own part leaves it open
            oth = {} if f.bench or self_v > FLAG_MM3 else scene.overlaps(cor, skip=skip)
            early = {k: v for k, v in oth.items() if v > FLAG_MM3 and on_before(k, host, order)}
            cands.append((self_v > FLAG_MM3, sum(early.values()), sum(oth.values()), self_v, label, oth, early))
        cands.sort(key=lambda c: c[:4])
        _, _, _, self_v, label, others, early = cands[0]
        alts = {c[4]: {"own": round(c[3], 3), "others": c[5]} for c in cands}
        later = {k: v for k, v in others.items() if v > FLAG_MM3 and k not in early}
        rows.append({"part": o, "host": host, "step": step_of(host) if host in order else None, "size": f.size,
                     "head": [round(v, 2) for v in f.head], "dir": list(f.dir),
                     "nut_at": f.nut_at, "square": f.square_nut is not None, "side_nut": f.side_nut, "bench": f.bench,
                     "best_way": label, "own_overlap_mm3": round(self_v, 3), "on_already_mm3": early,
                     "covered_later_mm3": later, "all_ways": alts,
                     "fail": self_v > FLAG_MM3 or bool(early)})
    print(f"nuts: {len(rows)} checked, {sum(r['fail'] for r in rows)} blocked "
          f"({sum(r['own_overlap_mm3'] > FLAG_MM3 for r in rows)} by the nut's own part)", file=log, flush=True)
    return rows


def check_drivers(L, stat, stat_fs, mov_fs, own, log):
    rows = []
    sc_lo = Scene(stat | A.moving_parts(L.soft_lo))
    sc_hi = Scene(stat | A.moving_parts(L.soft_hi))
    mid = (L.soft_lo + L.soft_hi) / 2
    sc_mid = Scene(stat | A.moving_parts(mid))
    for kind, fs in (("static", stat_fs), ("moving", mov_fs)):
        for f in fs:
            o = own.get(id(f), "?")
            d, tool = driver(f)
            skip = {k for k in sc_lo.parts if _covers(k, f.before)}

            def hits_with(solid, f=f, o=o, kind=kind, skip=skip):
                if f.bench:
                    mine = sc_mid.parts.get(o)
                    return {o: round((solid & mine).volume, 3)} if mine is not None and (solid & mine).volume > 0.01 else {}
                if kind == "moving":
                    return sc_mid.overlaps(solid, skip=skip)
                a, b = sc_lo.overlaps(solid, skip=skip), sc_hi.overlaps(solid, skip=skip)     # the carriage is moved out of the way
                if not a or not b:
                    return {}
                return a if (len(a), sum(a.values())) <= (len(b), sum(b.values())) else b
            hits = hits_with(tool)
            blocked = any(v > FLAG_MM3 or v < 0 for v in hits.values())
            row = {"part": o, "kind": kind, "size": f.size, "length": f.length, "head": [round(v, 2) for v in f.head],
                   "dir": list(f.dir), "bench": f.bench, "driver_d": round(d, 2), "hits_mm3": hits, "rule": "", "fail": blocked}
            if blocked:
                ok, why = key_not_head(f, hits_with)
                row.update({"rule": why, "fail": not ok})
            rows.append(row)
    print(f"drivers: {len(rows)} checked, {sum(r['fail'] for r in rows)} blocked", file=log, flush=True)
    return rows


def _extrusion_of(f, allp) -> str | None:
    """The extrusion whose slot f's T-nut is in: the one its entry point lies on."""
    for k in ("column", "arm", "xbeam", "spoke_f", "spoke_r"):
        b = A._bounds(allp[k])
        if all(b[i] - 0.05 <= f.entry[i] <= b[i + 3] + 0.05 for i in range(3)):
            return k
    return None


def check_tnuts(stat, mov, stat_fs, mov_fs, own, log):
    rows = []
    allp = stat | mov
    sc = Scene(allp)
    order = arrival()
    for f in stat_fs + mov_fs:
        if f.entry is None:
            continue
        o = own.get(id(f), "rail" if f.size == "M3" else "?")
        cor = tnut_corridor(f)
        ext = _extrusion_of(f, allp)
        when = o                                              # the nut goes in when its screw's part goes on ...
        if ext in SLOTS_LOADED and on_before(SLOTS_LOADED[ext], o, order):
            when = SLOTS_LOADED[ext]                          # ... or with all of its extrusion's, before the part that shuts them in
        hits = sc.overlaps(cor, skip={o})
        early = {k: v for k, v in hits.items() if on_before(k, when, order) and k != when}
        rows.append({"part": o, "size": f.size, "entry": [round(v, 2) for v in f.entry], "dir": list(f.dir), "slot": f.slot,
                     "tnut": list(f.tnut) if f.tnut else None, "extrusion": ext, "goes_in_before": when,
                     "covered_by_mm3": early, "covered_later_mm3": {k: v for k, v in hits.items() if k not in early},
                     "fail": any(v > FLAG_MM3 or v < 0 for v in early.values())})
    print(f"tnuts: {len(rows)} checked, {sum(r['fail'] for r in rows)} mouths covered", file=log, flush=True)
    return rows


def check_hammer(L, stat, mov, stat_fs, mov_fs, own, log):
    """(e): a hammer nut at the trays' M5 screws into the skeleton and at every site drawn with the roll-in nut."""
    rows = []
    allp = stat | mov
    sc = Scene(allp)
    order = arrival()
    fs = [f for f in stat_fs + mov_fs if f.entry is not None]
    cables = Scene(dict(Hn.cable_parts(L)))
    for f in fs:
        o = own.get(id(f), "?")
        if not (f.size == "M5" and o.startswith(TRAYS)) and f.tnut != P.ROLL_IN_TNUT:
            continue
        ext = _extrusion_of(f, allp)
        when = o
        if ext in SLOTS_LOADED and on_before(SLOTS_LOADED[ext], o, order):
            when = SLOTS_LOADED[ext]
        on = {k for k in allp if on_before(k, when, order) and k not in (o, when)}
        drop = {k: v for k, v in sc.overlaps(hammer_drop(f), skip={o}).items() if k in on}
        disc = hammer_turn(f)
        in_ext = A._bounds(disc)
        e = A._bounds(allp[ext])
        out_of_ext = [round(max(e[i] - in_ext[i], in_ext[i + 3] - e[i + 3]), 3) for i in range(3)
                      if in_ext[i] < e[i] - 1e-6 or in_ext[i + 3] > e[i + 3] + 1e-6]
        turn = {k: v for k, v in sc.overlaps(disc, skip={o}).items() if k in on or k == ext}
        turned = hammer_turned(f)
        others = [g for g in fs if g is not f]
        nuts_on = {f"tnut of {own.get(id(g), 'rail')} at {[round(v, 1) for v in g.entry]}": round(v, 3)
                   for g in others if (v := (HW.tnut(g) & (disc if on_before(own.get(id(g), "rail"), when, order)
                                                            else turned)).volume) > FLAG_MM3}
        leads = cables.overlaps(turned)
        switch = {E.name(k): k for k in E.ORDER}.get(o)
        ranged = {s: hit for s, hit in hammer_over_range(L, switch).items() if hit} if switch else {}
        rows.append({"part": o, "entry": [round(v, 2) for v in f.entry], "dir": list(f.dir), "slot": f.slot,
                     "drawn": HW.tnut_record_id(f), "extrusion": ext, "goes_in_before": when, "drop_covered_by_mm3": drop, "turn_hits_mm3": turn,
                     "turn_past_extrusion_mm": out_of_ext, "tnuts_hit_mm3": nuts_on, "cables_hit_mm3": leads,
                     "range_leads_hit_mm3": ranged,
                     "fail": bool(out_of_ext) or bool(ranged) or any(v > FLAG_MM3 or v < 0
                                                                     for v in (drop | turn | nuts_on | leads).values())})
    print(f"hammer: {len(rows)} sites, {sum(r['fail'] for r in rows)} take no hammer nut", file=log, flush=True)
    return rows


def check_ties(L, allp, log):
    rows = []
    st = Hn.stations(L)
    sc = Scene(allp)

    def solid_at(p, skip=None):
        q = Vector(*p)
        for k, part in allp.items():
            if k == skip:
                continue
            b = sc.box[k]
            if not (b[0] - 1e-6 <= q.X <= b[3] + 1e-6 and b[1] - 1e-6 <= q.Y <= b[4] + 1e-6 and b[2] - 1e-6 <= q.Z <= b[5] + 1e-6):
                continue
            try:
                if part.is_inside(q):
                    return k
            except Exception:
                pass
        return None

    def march(p0, u, lim, want_solid, step=0.1):
        """Distance along u from p0 until the solid/air state differs from want_solid (lim if never)."""
        s = 0.0
        while s <= lim:
            p = tuple(p0[i] + u[i] * s for i in range(3))
            if (solid_at(p, held) is not None) != want_solid:
                return s
            s += step
        return lim

    for name, s in st.items():
        if not any(w in s.kind for w in ("tie", "saddle", "window", "arch")):
            continue
        a = Hn._unit(s.along)
        o = Hn._unit(s.off)
        b = Hn._unit(Hn._cross(a, o))
        at = s.at
        held = None
        if s.kind == "tie arch":
            # A tie arch holds a part, not a cable: the station is where the part lies over the arch. The tie goes
            # through the tunnel under the arch's bridge and closes round bridge and part together, so the bar is
            # the host's bridge under the station and the part it holds is not in the strap's way.
            held = next((k for k in allp if k != s.host and solid_at(tuple(at[i] + o[i] * 0.1 for i in range(3))) == k), None)
            down = next((e for e in (0.1 * n for n in range(1, 51))
                         if solid_at(tuple(at[i] - o[i] * e for i in range(3)), held) == s.host), None)
            if down is not None:
                at = tuple(at[i] - o[i] * (down + 0.05) for i in range(3))
        host_here = solid_at(at, held)
        r = {"station": name, "kind": s.kind, "host": s.host, "at": [round(v, 2) for v in at], "along": list(map(lambda v: round(v, 3), a)),
             "off": list(map(lambda v: round(v, 3), o)), "anchor_solid_at": host_here}
        if host_here is None:
            # the anchor point is on a face (a web's middle may sit on the surface): step a little back into it
            for e in (0.05, 0.2, 0.5):
                p = tuple(at[i] - o[i] * e for i in range(3))
                if solid_at(p, held) is not None:
                    at = p
                    host_here = solid_at(p, held)
                    break
        if host_here is None:
            r.update({"fail": True, "why": "no material at the anchor point"})
            rows.append(r)
            continue
        t_front = march(at, o, 10, True)
        t_back = march(at, [-v for v in o], 10, True)
        w_pos = march(at, b, 20, True)
        w_neg = march(at, [-v for v in b], 20, True)
        behind = tuple(at[i] - o[i] * (t_back + 0.05) for i in range(3))
        gap = march(behind, [-v for v in o], 10, False) + 0.05
        mid = tuple(behind[i] - o[i] * min(gap / 2, TIE_T / 2 + 0.1) for i in range(3))
        free_a = march(mid, a, 10, False) + march(mid, [-v for v in a], 10, False)
        # room round the anchor's two edges: from behind it to past its front, at b = edge + half a strap
        edges = {}
        for sgn, w in ((1, w_pos), (-1, w_neg)):
            base = tuple(at[i] + b[i] * sgn * (w + TIE_T / 2 + 0.05) for i in range(3))
            span = t_back + t_front + TIE_T
            start = tuple(base[i] - o[i] * (t_back + TIE_T / 2) for i in range(3))
            clear = march(start, o, span, False)
            edges["+b" if sgn > 0 else "-b"] = round(clear, 2)
        need_span = round(t_back + t_front + TIE_T, 2)
        edge_ok = any(v >= need_span - 0.11 for v in edges.values()) and all(v >= need_span - 0.11 for v in edges.values())
        ok = gap >= TIE_T + TIE_PLAY and free_a >= TIE_W + TIE_PLAY and edge_ok
        r.update({"anchor_thick_o": round(t_front + t_back, 2), "anchor_width_b": round(w_pos + w_neg, 2),
                  "gap_behind": round(gap, 2), "free_along": round(free_a, 2), "edge_room": edges, "edge_need": need_span,
                  "fail": not ok})
        if not ok:
            why = []
            if gap < TIE_T + TIE_PLAY:
                why.append(f"gap behind the anchor {gap:.2f} < {TIE_T + TIE_PLAY}")
            if free_a < TIE_W + TIE_PLAY:
                why.append(f"free length along the cable {free_a:.2f} < {TIE_W + TIE_PLAY}")
            if not edge_ok:
                why.append(f"strap cannot pass an edge of the anchor: {edges} < {need_span}")
            r["why"] = "; ".join(why)
        rows.append(r)
    print(f"ties: {len(rows)} checked, {sum(r['fail'] for r in rows)} failed", file=log, flush=True)
    return rows


def run(only=("nuts", "drivers", "tnuts", "hammer", "ties"), log=sys.stderr):
    t0 = time.time()
    L = A.layout()
    stat = A.static_parts(L)
    mid = (L.soft_lo + L.soft_hi) / 2
    mov = A.moving_parts(mid)
    stat_fs = A.static_fasteners(stat)
    mov_fs = A.moving_fasteners(mid)
    own = owner_map(stat, {})
    # carriage fasteners: moving_fasteners re-creates them, so own them by their part at cz 0
    for k, p in A._moving_at_zero().items():
        for f0 in getattr(p, "fasteners", []) or []:
            for f in mov_fs:
                if f.size == f0.size and f.dir == f0.dir and all(abs(f.head[i] - f0.head[i] - (mid if i == 2 else 0)) < 1e-6 for i in range(3)):
                    own[id(f)] = k
    rail_ids = {(f.size, tuple(round(v, 4) for v in f.head)) for f in A.rail_fasteners()}
    for f in stat_fs:
        if id(f) not in own and (f.size, tuple(round(v, 4) for v in f.head)) in rail_ids:
            own[id(f)] = "rail"
    t_build = time.time() - t0
    print(f"built in {t_build:.1f}s: {len(stat)} static + {len(mov)} moving parts, {len(stat_fs)} + {len(mov_fs)} fasteners",
          file=log, flush=True)
    out = {"build_s": round(t_build, 1), "rules": {k: v for k, v in globals().items() if k.isupper() and isinstance(v, (int, float))}}
    timing = {}
    if "nuts" in only:
        t = time.time(); out["nuts"] = check_nuts(stat, mov, stat_fs, mov_fs, own, log); timing["nuts"] = round(time.time() - t, 1)
    if "drivers" in only:
        t = time.time(); out["drivers"] = check_drivers(L, stat, stat_fs, mov_fs, own, log); timing["drivers"] = round(time.time() - t, 1)
    if "tnuts" in only:
        t = time.time(); out["tnuts"] = check_tnuts(stat, mov, stat_fs, mov_fs, own, log); timing["tnuts"] = round(time.time() - t, 1)
    if "hammer" in only:
        t = time.time(); out["hammer"] = check_hammer(L, stat, mov, stat_fs, mov_fs, own, log); timing["hammer"] = round(time.time() - t, 1)
    if "ties" in only:
        t = time.time(); out["ties"] = check_ties(L, stat | mov, log); timing["ties"] = round(time.time() - t, 1)
    out["time_s"] = timing
    out["summary"] = {k: {"checked": len(v), "failed": sum(1 for r in v if r["fail"])}
                      for k, v in out.items() if isinstance(v, list)}
    return out


def selftest(log=sys.stderr):
    """Calibration on made-up parts: a corner-up M2 trap whose way out is clear passes and the same
    trap with a tie saddle's bar across it is flagged (the fault a print showed on a switch
    bracket: 18 mm3 of bar in the nut's way); a screw behind a key port is blocked for a
    head-sized driver and passed by KEY_NOT_HEAD only when the screw can also reach its seat."""
    wall = geom.box(-10, 10, 0, 6, -10, 10)
    f = HW.Fastener("M2", (0.0, -6.0, 0.0), (0, 1, 0), 16.0, nut_at=6.0 + 6.0 - P.NUT_H["M2"])
    trap = geom.hex_y(6.0 - P.NUT_H["M2"], 6.1, 0.0, 0.0, P.NUT_AF["M2"] + 0.3)
    clear = wall - geom.cyl_y(-1, 7, 0, 0, P.CLR["M2"]) - trap
    barred = clear + geom.box(-5, 5, 10, 13, 0.6, 3.6) + geom.box(-5, -3, 6, 10, 0.6, 3.6) + geom.box(3, 5, 6, 10, 0.6, 3.6)
    out = {}
    for name, part in (("clear", clear), ("barred", barred)):
        out[f"nut_{name}"] = round(min((c & part).volume for _, c in nut_corridors(f, part)[:1]), 2)
    s5 = HW.Fastener("M5", (0.0, 0.0, 5.0), (0, 0, -1), 16.0)
    seat = geom.box(-10, 10, -10, 10, 0, 5) - geom.cyl_z(-1, 6, 0, 0, P.CLR["M5"])
    port = seat + (geom.box(-10, 10, -10, 10, 30, 33) - geom.cyl_z(29, 34, 0, 0, 6.5)) + geom.box(-10, -8, -10, 10, 5, 30)
    low = seat + (geom.box(-10, 10, -10, 10, 12, 15) - geom.cyl_z(11, 16, 0, 0, 6.5)) + geom.box(-10, -8, -10, 10, 5, 12)
    for name, part in (("open", seat), ("port", port), ("low_port", low)):
        def hits_with(solid, part=part):
            v = (solid & part).volume
            return {"p": round(v, 3)} if v > 0.01 else {}
        head = hits_with(driver(s5)[1])
        out[f"driver_{name}"] = {"head_blocked": bool(head), "key_rule": key_not_head(s5, hits_with)[0] if head else None}
    out["ok"] = (out["nut_clear"] <= FLAG_MM3 < out["nut_barred"]
                 and out["driver_open"] == {"head_blocked": False, "key_rule": None}
                 and out["driver_port"] == {"head_blocked": True, "key_rule": True}
                 and out["driver_low_port"] == {"head_blocked": True, "key_rule": False})
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="")
    ap.add_argument("--only", default="nuts,drivers,tnuts,hammer,ties")
    ap.add_argument("--selftest", action="store_true")
    a = ap.parse_args()
    os.chdir(HERE)
    if a.selftest:
        print(json.dumps(selftest(), indent=1))
        return
    out = run(tuple(a.only.split(",")))
    s = json.dumps(out, indent=1, default=str)
    if a.out:
        Path(a.out).write_text(s)
    else:
        print(s)


if __name__ == "__main__":
    main()
