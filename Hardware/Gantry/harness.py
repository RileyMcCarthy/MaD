"""The harness: every cable of the machine as a named run (requirements 63-68, 70).

A run is one record: its ID (the label on both ends of the real cable), what it joins, its
connectors, its wire, and its route. The route is not a list of numbers: each run asks the
part modules where its connectors and its anchors are (their harness_anchors(), their own
path helpers) and joins them with straight legs and bends of the wire's least radius. From
that one centre line come

    cable_parts(L)   each run as a swept solid of the cable's real diameter, named cable_<id>,
                     kind 'dark': the assembly shows them and the tests clash them;
    table(L)         the harness table (docs/harness.md and the README carry it);
    held(L, id)      where the run is tied, for the strain-relief and spacing tests;
    crossings(L)     where two runs that are not one bundle there would touch;
    wire_lengths(L)  what to buy of each wire, summed from the runs' cut lengths;
    terminations()   the housings, contacts, ferrules and fittings its ends take, counted.

    .venv/bin/python harness.py          # rewrites docs/harness.md

Conventions
- A cable is tied ALONG a saddle's bar, on the bar's far side from the surface it stands on.
- Bends (requirement 66). A jacketed cable bends no tighter than 6 x its diameter, the
  shielded signal cable 10 x. Unsleeved cores laid together bend, on the group's centre line,
  no tighter than 6 x one core plus half the group's width, so the inside core still has 6 x
  its own diameter. Between a run's last tie and its terminal the cores are formed by hand,
  once: there the figure is 3 x a core (plus half the group). Every corner of a route is
  rounded at least that much, a route whose legs are too short for its bends does not build,
  and two pieces of one cable always meet tangent.
- A run is held by ties, clamps, hooks and panel flanges (anchors), and lies without a tie in
  the covered ways the part modules name (channels) and on the floor of a wall notch it
  crosses (requirement 65).
- A formed end leaves its tie along the bar, runs straight past the saddle's post, and comes
  into its terminal along the terminal's own axis (requirement 64: the tie within 40 mm of
  the terminal in a straight line, and no more than 80 mm of cable between them).
- Runs that are tied together are one bundle: they are drawn on one line, from where they
  come together to where they part, and that line passes through a tie both runs name. A
  bundle's cables overlap each other in the model; everywhere else two runs keep clear of each
  other, and where their ways cross one is lifted over the other (requirement 63).
"""

import math
from collections import Counter
from dataclasses import dataclass, field, replace
from functools import lru_cache
from pathlib import Path as FilePath

import numpy as np
from build123d import Circle, Compound, Edge, Part, Plane, Wire, sweep

from geom import box
import params as P
import vitamins as V
import vitamins_console as VC
import vitamins_plinth as VP
from parts import console as CON, drive as D, endstops as E, plinth as PL, top as T

DOC = FilePath(__file__).parent / "docs" / "harness.md"
Vec = tuple[float, float, float]
X, Y, Z = (1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0)
NX, NY, NZ = (-1.0, 0.0, 0.0), (0.0, -1.0, 0.0), (0.0, 0.0, -1.0)


# =====================================================================================
# Vectors
# =====================================================================================
def _add(a: Vec, b: Vec) -> Vec:
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def _sub(a: Vec, b: Vec) -> Vec:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _mul(a: Vec, k: float) -> Vec:
    return (a[0] * k, a[1] * k, a[2] * k)


def _dot(a: Vec, b: Vec) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _len(a: Vec) -> float:
    return math.sqrt(_dot(a, a))


def _unit(a: Vec) -> Vec:
    return _mul(a, 1.0 / _len(a))


def _neg(a: Vec) -> Vec:
    return (-a[0], -a[1], -a[2])


def _cross(u: Vec, v: Vec) -> Vec:
    return (u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0])


# =====================================================================================
# A centre line: straight legs, bends, and curves a part module gives ready made
# =====================================================================================
class RouteError(ValueError):
    """A route that cannot be laid: a leg too short for the bends at its ends."""


@dataclass(frozen=True)
class Line:
    a: Vec
    b: Vec

    @property
    def length(self) -> float:
        return math.dist(self.a, self.b)

    def points(self, step: float) -> list[Vec]:
        n = max(1, math.ceil(self.length / step))
        return [_add(self.a, _mul(_sub(self.b, self.a), i / n)) for i in range(n + 1)]


@dataclass(frozen=True)
class Arc:
    a: Vec
    b: Vec
    c: Vec                  # centre
    r: float

    @property
    def angle(self) -> float:
        u, v = _sub(self.a, self.c), _sub(self.b, self.c)
        return math.acos(max(-1.0, min(1.0, _dot(u, v) / (self.r * self.r))))

    @property
    def length(self) -> float:
        return self.r * self.angle

    def at(self, phi: float) -> Vec:
        """The point phi radians round from a (the arc is under half a turn)."""
        u = _unit(_sub(self.a, self.c))
        w = _sub(self.b, self.c)
        v = _unit(_sub(w, _mul(u, _dot(w, u))))
        return _add(self.c, _add(_mul(u, self.r * math.cos(phi)), _mul(v, self.r * math.sin(phi))))

    def tangent(self, phi: float) -> Vec:
        """The way the arc runs phi radians round from a."""
        u = _unit(_sub(self.a, self.c))
        w = _sub(self.b, self.c)
        v = _unit(_sub(w, _mul(u, _dot(w, u))))
        return _add(_mul(u, -math.sin(phi)), _mul(v, math.cos(phi)))

    def points(self, step: float) -> list[Vec]:
        n = max(2, math.ceil(self.length / step))
        return [self.a] + [self.at(self.angle * i / n) for i in range(1, n)] + [self.b]


Seg = Line | Arc
BEND_SLACK = 1e-6            # a leg may be exactly as long as its two bends need


def rounded(corners: list[Vec], r: float | list[float]) -> list[Seg]:
    """Straight legs through `corners`, each corner rounded with an arc of radius r (or of its
    own radius, r given corner by corner, the ends included) that is tangent to both legs.
    Raises RouteError if a leg is shorter than its bends."""
    radii = list(r) if isinstance(r, (list, tuple)) else [r] * len(corners)
    pts, rs = [corners[0]], [radii[0]]
    for p, q in zip(corners[1:], radii[1:]):
        if math.dist(p, pts[-1]) > 1e-9:
            pts.append(p)
            rs.append(q)
    k = 1
    while k < len(pts) - 1:                                   # a point on a straight leg is no corner
        u, v = _unit(_sub(pts[k], pts[k - 1])), _unit(_sub(pts[k + 1], pts[k]))
        if _dot(u, v) > 1.0 - 1e-12:
            del pts[k], rs[k]
        else:
            k += 1
    if len(pts) < 2:
        raise RouteError("a route needs two points")
    out: list[Seg] = []
    cur, used = pts[0], 0.0
    for i in range(1, len(pts) - 1):
        u, v = _unit(_sub(pts[i], pts[i - 1])), _unit(_sub(pts[i + 1], pts[i]))
        turn = math.acos(max(-1.0, min(1.0, _dot(u, v))))
        if turn > math.pi - 1e-3:
            raise RouteError(f"the route doubles back at {pts[i]}")
        ri = rs[i]
        t = ri * math.tan(turn / 2)
        leg = math.dist(pts[i], pts[i - 1])
        if used + t > leg + BEND_SLACK:
            raise RouteError(f"leg {pts[i - 1]} -> {pts[i]} is {leg:.2f} long; its bends at R{ri:g} need {used + t:.2f}")
        a, b = _sub(pts[i], _mul(u, t)), _add(pts[i], _mul(v, t))
        c = _add(pts[i], _mul(_unit(_sub(v, u)), ri / math.cos(turn / 2)))
        if math.dist(cur, a) > 1e-6:
            out.append(Line(cur, a))
        out.append(Arc(a, b, c, ri))
        cur, used = b, t
    leg = math.dist(pts[-1], pts[-2])
    if used > leg + BEND_SLACK:
        raise RouteError(f"leg {pts[-2]} -> {pts[-1]} is {leg:.2f} long; its bend needs {used:.2f}")
    if math.dist(cur, pts[-1]) > 1e-6:
        out.append(Line(cur, pts[-1]))
    return out


def _circle(a: Vec, b: Vec, c: Vec) -> tuple[Vec, float] | None:
    """(centre, radius) of the circle through three points; None if they lie in a line."""
    u, v = _sub(b, a), _sub(c, a)
    n = (u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0])
    nn = _dot(n, n)
    if nn < 1e-12 * _dot(u, u) * _dot(v, v) or nn < 1e-18:
        return None
    def cross(p: Vec, q: Vec) -> Vec:
        return (p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0])
    w = _add(_mul(cross(n, u), _dot(v, v)), _mul(cross(v, n), _dot(u, u)))
    centre = _add(a, _mul(w, 1.0 / (2 * nn)))
    return centre, math.dist(centre, a)


FIT_TOL = 0.002              # a part module's points lie this close to the lines and arcs fitted through them
FIT_TURN = math.radians(100.0)    # one fitted arc turns no more than this


def _through(pts: list[Vec], i: int, j: int) -> Seg | None:
    """The line, else the arc, that points i..j all lie on within FIT_TOL; None if neither."""
    a, b, between = pts[i], pts[j], pts[i + 1:j]
    d, span = _unit(_sub(b, a)), math.dist(a, b)
    along = [_dot(_sub(q, a), d) for q in between]
    if all(0 < t < span and math.dist(_sub(q, a), _mul(d, t)) <= FIT_TOL for q, t in zip(between, along)):
        return Line(a, b)
    circ = _circle(a, pts[(i + j) // 2], b)
    if circ is None:
        return None
    c, r = circ
    arc = Arc(a, b, c, r)
    u, v = _sub(a, c), _sub(pts[(i + j) // 2], c)
    normal = _unit((u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]))
    on = all(abs(math.dist(q, c) - r) <= FIT_TOL and abs(_dot(_sub(q, c), normal)) <= FIT_TOL for q in between)
    return arc if on and arc.angle <= FIT_TURN else None


def fitted(pts: list[Vec]) -> list[Seg]:
    """Lines and arcs through a smooth centre line that a part module gives as closely spaced
    points (its own straights and arcs, sampled): each piece runs on as far as the points
    stay within FIT_TOL of it. An arc is taken only through four points or more. A point
    given twice is taken once."""
    pts = [p for k, p in enumerate(pts) if k == 0 or math.dist(p, pts[k - 1]) > 1e-9]
    out: list[Seg] = []
    i, n = 0, len(pts)
    while i < n - 1:
        best_j, best = i + 1, Line(pts[i], pts[i + 1])
        for j in range(i + 2, n):
            cand = _through(pts, i, j)
            if cand is None:
                break
            if isinstance(cand, Line) or j - i >= 3:
                best_j, best = j, cand
        out.append(best)
        i = best_j
    return out


@dataclass(frozen=True)
class Section:
    """One piece of a run: a wire of one kind along one centre line. `free` marks the formed
    end between a run's last tie and its terminal. `cores`, where given, are the centre lines
    of the wire's cores as they lie (a flat pair in a slot): the solid is then those cores,
    not a round envelope on `segs`."""
    stock: str
    segs: tuple[Seg, ...]
    free: bool = False
    cores: tuple[tuple[Seg, ...], ...] = ()

    @property
    def d(self) -> float:
        return STOCK[self.stock].d

    @property
    def length(self) -> float:
        return sum(s.length for s in self.segs)

    @property
    def start(self) -> Vec:
        return self.segs[0].a

    @property
    def end(self) -> Vec:
        return self.segs[-1].b

    def points(self, step: float = 1.0) -> list[Vec]:
        """The centre line as points no further apart than step, in order."""
        return _points(self.segs, step)

    def lines(self) -> list[tuple[tuple[Seg, ...], float]]:
        """(centre line, diameter) of each solid the section is made of: its round envelope,
        or each of its cores where they are laid out one by one."""
        if self.cores:
            return [(c, STOCK[self.stock].core) for c in self.cores]
        return [(self.segs, self.d)]

    @property
    def volume(self) -> float:
        """What its solid should hold: each line's length times its wire's section."""
        return sum(sum(g.length for g in segs) * math.pi * d * d / 4 for segs, d in self.lines())

    def least_bend(self) -> float:
        """The tightest radius anywhere on the centre line."""
        return min([math.inf] + [s.r for s in self.segs if isinstance(s, Arc)])

    def kinks(self) -> float:
        """The largest change of direction, in degrees, where two pieces of the line meet
        (0 for a line that is tangent all the way)."""
        worst = 0.0
        for s, t in zip(self.segs, self.segs[1:]):
            worst = max(worst, math.degrees(math.acos(max(-1.0, min(1.0, _dot(_heading(s, 1), _heading(t, 0)))))))
        return worst

    def heading(self, end: int) -> Vec:
        """The way the line runs at its start (0) or its end (1)."""
        return _heading(self.segs[-1 if end else 0], end)

    def solids(self) -> list[Part]:
        """The wire as solids: a disc of its diameter swept along each of its lines."""
        out = []
        for segs, d in self.lines():
            edges = [Edge.make_line(s.a, s.b) if isinstance(s, Line) else Edge.make_three_point_arc(s.a, s.at(s.angle / 2), s.b)
                     for s in segs]
            wire = Wire(edges)
            out.append(sweep(Plane(origin=wire.position_at(0), z_dir=wire.tangent_at(0)) * Circle(d / 2), path=wire))
        return out

    def solid(self) -> Part:
        """The wire as one shape: its solid, or its cores' solids side by side."""
        solids = self.solids()
        return solids[0] if len(solids) == 1 else Compound(children=solids)


def _points(segs: tuple[Seg, ...], step: float) -> list[Vec]:
    out = [segs[0].a]
    for s in segs:
        out += s.points(step)[1:]
    return out


def _heading(s: Seg, end: int) -> Vec:
    """Unit tangent of a piece at its start (0) or its end (1)."""
    if isinstance(s, Line):
        return _unit(_sub(s.b, s.a))
    return s.tangent(s.angle if end else 0.0)


# =====================================================================================
# Wire
# =====================================================================================
@dataclass(frozen=True)
class Stock:
    """A kind of wire: what the table says of it, the diameter a run of it is modelled at (the
    bundle's envelope, for unsleeved cores), how many cores are laid together and one core's
    diameter (1 and its own, for a jacketed cable), its least bend radius between ties and
    that of its formed end while the cores are still together (requirement 66). `copper` is
    each copper cross-section (mm2) a core may come in, for the stock a ferrule is put on."""
    text: str
    d: float
    n: int
    core: float
    bend: float
    form: float
    shielded: bool = False
    copper: tuple[float, ...] = ()


BEND, BEND_SHIELDED, FORM = 6.0, 10.0, 3.0            # x the diameter (requirement 66): tied, shielded, a formed end
ENVELOPE = {1: 1.0, 2: 2.0, 3: 2.16, 4: 2.42, 5: 2.7, 6: 3.0}     # n round cores bundled: envelope / core diameter
MOTOR_COPPER = (0.25, 0.34)                           # the motor's leads: UL 1007, 24 or 22 AWG (the motor's record
                                                      # checks which on arrival)
# A stripped cable's cores, over their insulation, as drawn: a 26 to 28 AWG core is 0.9 to 1.3. They fan from the jacket's
# end to a connector inside a bay; no printed part is sized by them.
ENC_CORE_D = 1.0                                      # one core of the encoder's own cord
SIGNAL_CORE_D = 0.9                                   # one 28 AWG core of the shielded cable
CELL_CORE_D = 1.0                                     # one of the load cell's four leads
RIBBON_CORE_D = 1.0                                   # one way of the 28 AWG jumper ribbon
DEVICE_LEAD = {"motor": 500.0, "encoder": 1500.0, "cell": 200.0}   # the shortest each device's own cable is shipped:
                                                      # the LDO's lead, a 1.5 m E38S6 cord, the TAL220's leads. Each device's
                                                      # arrival check (sourcing.py) holds what came to its run's cut length
TERMINATE = 50.0                                      # what a device's cable keeps beyond its run, to terminate
# A cable that comes fixed to a bought device is used as it comes and laid for the largest any source ships: at least
# 30 % over its nominal diameter and never less than 1.5 mm over, where the part's own record bounds it no tighter.
DEVICE_MARGIN = (1.3, 1.5)
LARGEST = " largest"                                  # the stock key suffix of a device cable at its largest


def largest(d: float) -> float:
    """The largest a device's cable of nominal diameter d is taken to be."""
    return max(DEVICE_MARGIN[0] * d, d + DEVICE_MARGIN[1])


def _group(text: str, n: int, core: float, d: float | None = None) -> Stock:
    """n unsleeved cores laid together: the centre line bends at 6 x a core plus half the
    group's width, and its formed end at 3 x a core plus the same."""
    d = ENVELOPE[n] * core if d is None else d
    half = d / 2 if n > 1 else 0.0
    return Stock(text, d, n, core, BEND * core + half, FORM * core + half)


def _hookup(n: int, mm2: float) -> Stock:
    core = P.HOOKUP_D[mm2]
    lay = {1: "", 2: ", twisted"}.get(n, ", twisted in pairs" if n % 2 == 0 else ", twisted")
    return replace(_group(f"{n} x {mm2:g} mm2 hook-up wire ({core:g} mm){lay}", n, core), copper=(mm2,))


def _jacketed(text: str, d: float, bend: float, shielded: bool = False) -> Stock:
    return Stock(text, d, 1, d, bend, bend, shielded)


def _device(key: str, k: Stock, d_max: float) -> dict[str, Stock]:
    """A device's own cable as its defining part ships it (key) and at its largest (key +
    LARGEST). Both are laid on the largest's bends, so either source's cable takes the route.
    Loose cores keep their gauge: a larger group is the same cores, more loosely laid, so its
    bend is still 6 x a core plus half the (larger) group."""
    if k.n == 1:
        big = replace(k, d=d_max, core=d_max)
    else:
        big = replace(k, d=d_max, bend=BEND * k.core + d_max / 2, form=FORM * k.core + d_max / 2)
    return {key: replace(k, bend=big.bend, form=big.form), key + LARGEST: big}


STOCK = {
    **_device("motor", replace(_group(f"the motor's own 4 leads ({P.MOTOR_LEAD_D:g} mm), twisted as two pairs", 4,
                                      P.MOTOR_LEAD_D), copper=MOTOR_COPPER), largest(ENVELOPE[4] * P.MOTOR_LEAD_D)),
    **_device("encoder", _jacketed(f"the encoder's own shielded cord, {P.ENC_LEAD_D:g} mm ({P.ENC_LEAD_D_MAX:g} mm at the "
                                   "largest), uncut", P.ENC_LEAD_D, P.ENC_LEAD_BEND, shielded=True), P.ENC_LEAD_D_MAX),
    "enc_cores": _group(f"the encoder cord's cores ({ENC_CORE_D:g} mm): A, B, +V, 0 V and the drain, jacket stripped", 5,
                        ENC_CORE_D),
    "signal": _jacketed(f"6 x 28 AWG foil-shielded mini cable, {P.SIGNAL_CABLE_D:g} mm", P.SIGNAL_CABLE_D,
                        P.SIGNAL_CABLE_BEND, shielded=True),
    "cores": _group(f"the shielded cable's cores ({SIGNAL_CORE_D:g} mm), jacket and foil stripped", 6, SIGNAL_CORE_D),
    **_device("cell", _group(f"the load cell's own 4 leads ({CELL_CORE_D:g} mm), {P.CELL_LEAD[0]:g} mm together", 4,
                             CELL_CORE_D, P.CELL_LEAD[0]), largest(P.CELL_LEAD[0])),
    "1x0.25": _hookup(1, 0.25), "2x0.25": _hookup(2, 0.25), "4x0.25": _hookup(4, 0.25), "5x0.25": _hookup(5, 0.25),
    "6x0.25": _hookup(6, 0.25),
    "1x0.34": _hookup(1, 0.34), "2x0.34": _hookup(2, 0.34),
    "1x0.75": _hookup(1, 0.75), "2x0.75": _hookup(2, 0.75),
    "ribbon": _group(f"4 ways of 28 AWG male/male jumper ribbon ({RIBBON_CORE_D:g} mm)", 4, RIBBON_CORE_D),
    **_device("brick", _jacketed(f"the 24 V brick's own lead, {P.BRICK_LEAD[0]:g} mm", P.BRICK_LEAD[0],
                                 BEND * P.BRICK_LEAD[1]), P.BRICK_LEAD[1]),
    "usb": _jacketed(f"a USB cable, {P.USB_CABLE_D:g} mm", P.USB_CABLE_D, BEND * P.USB_CABLE_D, shielded=True),
}
DEVICE = {k for k in STOCK if k + LARGEST in STOCK}   # the kinds that come fixed to a device
# What each kind is cut from (wire_lengths). The devices' own cables and the cables outside come with their devices.
BUY = {"signal": "6 x 28 AWG foil-shielded mini cable"}
BUY |= {f"{n}x{mm2:g}": f"{mm2:g} mm2 hook-up wire" for n in ENVELOPE for mm2 in P.HOOKUP_D if f"{n}x{mm2:g}" in STOCK}
assert STOCK["signal"].bend >= BEND_SHIELDED * STOCK["signal"].d


# =====================================================================================
# Stations: where a cable is held, read from the parts
# =====================================================================================
BAR = P.TIE_BRIDGE[3] / 2            # a tie saddle's bar, centre to the face the cable lies on
WEB = P.TIE_WEB / 2                  # the same for a tie window's web
AIR = 0.3                            # a cable's surface off a face it runs along or over
LAY = 0.1                            # ... and off the bar or web it is tied to (the model's contact gap)
CLEAR = P.TIE_CLEAR                  # a cable is straight this far either side of a saddle's middle: past its posts
CLEAR_WINDOW = P.TIE_WINDOW_CLEAR    # ... and of a tie window's, which has none
GLAND = "gland"                      # a bought device's own cable gland, gripping its cable's jacket
TIES = ("tie saddle", "clamp", "clip", "panel flange", "tie arch", GLAND)     # the kinds that hold a cable (requirement 64)
# Lids and covers: they come off without cutting a tie, so they carry no anchor (requirement 65).
COVERS = ("lid_fl", "lid_fr", "lid_rl", "lid_rr", "drip_tray", "motor_cover", "encoder_cover", "head_cap", "cable_cover",
          "foot_hood", "slot_covers", "end_closure_px", "end_closure_py", "end_closure_nx", "end_closure_ny")


@dataclass(frozen=True)
class Station:
    """One place a cable is held or handed over: `at` is the middle of the bar or web (the
    point the held thing's surface touches, in a hook or a flange; the cable's own middle in a
    clamp), `along` the way the cable runs there, `host` the part it belongs to. A cable lies
    `reach` + half its diameter from `at`, toward `off` (reach None: at `at`)."""
    name: str
    at: Vec
    along: Vec
    kind: str
    host: str
    off: Vec = Z
    reach: float | None = None

    def hold(self, d: float) -> Vec:
        """The centre of a cable of diameter d held here."""
        if self.reach is None:
            return self.at
        return _add(self.at, _mul(self.off, self.reach + d / 2 + (LAY if self.reach else 0.0)))

    @property
    def clear(self) -> float:
        """How far either side of its middle a cable is straight here: past the posts of a
        saddle's bar; a web, an edge or a shelf has none."""
        return CLEAR if self.reach == BAR else CLEAR_WINDOW


ENC_GLAND = "ENC-GLAND"              # the encoder's gland, as a station: its tip, where the cord comes out of it
ENC_CLOCKS = (P.ENC_OUTLET_CLOCK - D.ENC_CLOCK_TOL, P.ENC_OUTLET_CLOCK + D.ENC_CLOCK_TOL)   # the two ends of the
                                     # tolerance the builder sets the gland's clock to


@dataclass(frozen=True)
class Encoder:
    """The encoder as it was bought and fitted: where its maker put the gland (its tip above
    the body's side, its axis from the body's face, as vitamins.GLAND) and the clock the builder
    left it at. The one drawn, at its nominal clock, if not given."""
    clock: float = P.ENC_OUTLET_CLOCK
    gland: tuple[float, float] = V.GLAND

    @property
    def tip(self) -> Vec:
        """Where the cord leaves the gland: it is straight up to here."""
        return D.gland_tip(self.clock, self.gland)

    @property
    def axis(self) -> Vec:
        """The way the cord comes out of the gland: radially, square to the shaft."""
        a = math.radians(self.clock)
        return (0.0, math.cos(a), math.sin(a))


DRAWN = Encoder()
# Every encoder the prints take, at its worst: the gland drawn and the four corners of the range the sources ship
# (short and near the rear end to long and at mid-body), each left at either end of the builder's tolerance.
ENCODERS = tuple(Encoder(clock, gland) for gland in (V.GLAND, *V.GLAND_ENDS) for clock in ENC_CLOCKS)
# The TB6600 may come with its signal block at either end of its terminal row (no drawing gives the order): the runs
# to it are laid for both rows, on each row's own saddles (console.TB6600_STATIONS). The model draws the first.
ROWS = P.TB6600_ORDERS
DRAWN_ROW = ROWS[0]


def _driver(row: str, role: str) -> str:
    """The station that holds the run to the driver's `role` ('signal', 'power east', 'motor')
    with its terminal row `row`."""
    return CON.TB6600_STATIONS[row][role]


def _perp_up(along: Vec) -> Vec:
    """The unit vector square to `along` in its own vertical plane, pointing up."""
    side = (along[1], -along[0], 0.0) if abs(along[2]) < 0.999 else X
    n = _unit(_cross(along, side))
    return n if n[2] >= 0 else _neg(n)


@lru_cache(maxsize=None)
def stations(L, enc: Encoder = DRAWN) -> dict[str, Station]:
    """Every harness station of the machine, by the name its part module gives it; the gland and
    the finger's tie where encoder `enc` puts them."""
    out: dict[str, Station] = {}

    def put(name, at, along, kind, host, off=Z, reach=None):
        assert name not in out, name
        out[name] = Station(name, tuple(map(float, at)), tuple(map(float, along)), kind, host,
                            tuple(map(float, off)), reach)

    # The trays: the plinth's notch bridges and RL-Q; the console's saddles, carrier and shelf windows, hooks,
    # the resistor's arch and the panel flanges. Each module says where the cable lies on its station.
    for name, a in (PL.harness_anchors(L) | CON.harness_anchors(L)).items():
        put(name, a.at, a.along, a.kind, a.host, a.off, a.reach)
    # The drive: the motor leads lie under the arm's beam. The encoder's cord is gripped by the encoder's own rigid
    # gland, which is what relieves that end. The plate's finger stands in front of every gland; the cord rises past
    # it and is tied to the rung of its ladder it passes nearest (drive.cord_rung): the station is that rung, and it
    # holds the cord where it passes, beside the rung and behind the finger.
    put(ENC_GLAND, enc.tip, enc.axis, GLAND, "encoder")
    for name, (at, along, kind) in D.harness_anchors(L).items():
        host = {"MOTOR-ARM": "motor_lead_arm", "ENC-FINGER": "encoder_plate"}.get(name, "")
        if name == "MOTOR-ARM":
            put(name, at, along, kind, host, NZ, WEB)
        elif name == "ENC-FINGER":
            cord, rung = D.cord_rung(enc.clock, enc.gland)
            web = (rung, at[1], at[2])
            put(name, web, along, kind, host, _unit(_sub(cord, web)), math.dist(cord, web) - P.ENC_LEAD_D_MAX / 2 - LAY)
        elif kind in TIES:
            put(name, at, along, kind, host, Z, WEB)
        else:
            put(name, at, along, kind, host)
    # The head: the clamp, the carrier's webs, the saddle on the top plate's tab.
    for name, (at, along, kind) in T.harness_anchors(L).items():
        if name == "SAD-C":
            put(name, at, along, kind, "cell_plate")
        elif name == "DS2-J2":
            put(name, at, along, kind, "ds2_carrier", X, WEB)
        elif name == "TP-T":
            put(name, at, along, kind, "top_plate_nx", X, BAR)
        else:
            put(name, at, along, kind, "ds2_carrier", _perp_up(along), WEB)
    # The four switch brackets: each lead's saddle behind the wall, and its port into the slot.
    for name, (at, along, kind) in E.harness_anchors(L).items():
        which = name[3:].lower().replace("-", "_")
        if kind in TIES:
            put(name, at, along, kind, E.name(which), Y, BAR)
        else:
            put(name, at, along, kind, E.name(which))
    return out


# =====================================================================================
# Ends: every connector, terminal and joint a run ends at, read from the parts
# =====================================================================================
X1_PORT = P.WAGO_221[0] / 3          # a 221-413's three entries, side by side along its width: a third of it each
LUG_L = 11.0                         # an M5 ring lug for 0.75 mm2, from the screw's axis to its barrel's mouth, as drawn:
                                     # it stands free over the frame bond's screw


@lru_cache(maxsize=None)
def ends(L, enc: Encoder = DRAWN, row: str = DRAWN_ROW) -> dict[str, Vec]:
    """Name -> the point a run's cores reach: where they leave a mated housing, a terminal's
    mouth, a solder tab or pin; the gland's tip where encoder `enc` puts it; the driver's
    terminals where its terminal row `row` has them.
    A terminal whose height its part gives as a range is taken mid-range."""
    out: dict[str, Vec] = {ref: VC.edge_plug(ref) for ref in VC.EDGE_CONNECTORS}
    out["prop plug"] = VC.prop_plug_socket()
    out["ctrl pads"] = VC.ctrl_pads()
    # TB6600: the middle of each terminal block's span, on the terminal face
    x0, x1, y0, _, z0, z1 = P.TB6600_BOX
    term = (VC.tb6600() & box(x0, x1, y0, y0 + 11.5, z0, z1)).bounding_box()
    for block, (a, b) in VC.tb6600_terminal_x(row).items():
        out[f"tb6600 {block}"] = ((a + b) / 2, y0, (term.min.Z + term.max.Z) / 2)
    # the DIN rail's three devices: terminals at both ends, at mid-height of where they may be
    yc = P.DIN_RAIL[2]
    for name, part, length, zs in (("k1", VC.k1_relay(), P.K1_SIZE[1], P.DIN_TERMINAL_Z),
                                   ("f1", VC.f1_fuse(), P.F1_SIZE[1], P.FUSE_TERMINAL_Z),
                                   ("f2", VC.f2_fuse(), P.F1_SIZE[1], P.FUSE_TERMINAL_Z)):
        bb = part.bounding_box()
        for end, y in (("south", yc - length / 2), ("north", yc + length / 2)):
            out[f"{name} {end}"] = ((bb.min.X + bb.max.X) / 2, y, sum(zs) / 2)
    out["inlet cups"] = VC.jack_cups()                                 # the jack's solder lugs' tips: cores leave toward -X
    out["inlet socket"] = VC.jack_mouth()                              # the bushing's tip, where the brick's plug butts
    for k, (x, y) in enumerate(VC.wago_cells()):                       # junction X1: each Wago's three entries, from -X
        for port in range(3):
            out[f"wago {k}.{port}"] = (x + (port - 1) * X1_PORT, y, VC.WAGO_Z0 + P.WAGO_221[2])
    bb = VC.dcdc_5v().bounding_box()                                   # the middle of the DC-DC's pin row
    out["dcdc 5v pins"] = (CON.dcdc_pin_x(), (bb.min.Y + bb.max.Y) / 2, bb.max.Z)
    for port in ("ctrl", "prog"):
        out[f"usb {port} socket"] = VC.host_socket(port)                # the plug's overmold stands on the plate's face
    out["estop blocks"] = VC.bevel_point(P.ESTOP_X, 0.0, 0.0, -P.ESTOP_BEHIND)
    out["reset block"] = VC.bevel_point(P.RESET_X, 0.0, 0.0, -P.RESET_BEHIND)
    out["rocker tabs"] = VC.bevel_point(P.ROCKER_X, 0.0, 0.0, -P.ROCKER_LEADS)
    rl, _, lead = P.R_INRUSH
    rx, ry, rz = P.R_INRUSH_XYZ
    for tag, s in (("west", -1), ("east", 1)):
        out[f"resistor {tag}"] = (rx + s * (rl / 2 + lead), ry, rz)
    bond = [f for f in CON.tray_features(-1, 1)[2] if f.entry is not None and f.head[0] == P.FRAME_BOND_X]
    out["bond lug"] = _add(bond[0].head, (0.0, 0.0, LUG_L))             # the mouth of the ring lug's barrel, turned upward
    # the column and the head
    sock = V.motor_socket().bounding_box()                             # the lead's plug, in the socket on the underside
    out["motor socket"] = ((sock.min.X + sock.max.X) / 2, (sock.min.Y + sock.max.Y) / 2, sock.min.Z)
    out["encoder gland"] = enc.tip
    out["cell leads"] = T.cell_lead_path(L.cell_z0, L.column_h)[0]
    (px, py), top = T.lead_plug(L.column_h)
    out["ds2 J2"] = (px, py, top)
    pins = T.ds2_headers()["J1"]
    out["ds2 J1"] = (sum(p[0] for p in pins) / len(pins), sum(p[1] for p in pins) / len(pins), top)
    for k in E.ORDER:
        out[f"switch {k}"] = E.lead_on_bracket(k, L.switch_z(k))[0]
    return {k: tuple(map(float, v)) for k, v in out.items()}


# =====================================================================================
# Route helpers
# =====================================================================================
BAR_END = P.TIE_BRIDGE[0] / 2 + P.TIE_POST            # a saddle's middle to the outside of a post, along the cable
NOTCH_FLOOR = P.WALL_TOP - P.NOTCH[1]                 # the floor of the cable notches in the trays' inner walls
STEEPEST = 60                                         # degrees: a cable climbs between two level runs no steeper
GIVEN = "as given"


def _angle(u: Vec, v: Vec) -> float:
    """Degrees between two directions."""
    return math.degrees(math.acos(max(-1.0, min(1.0, _dot(u, v) / (_len(u) * _len(v))))))


def _sec(stock: str, *pieces) -> Section:
    """A section of `stock` from pieces laid end to end: a list of corners (rounded at the
    wire's least bend), a (corners, radius) pair, or ("as given", points) for a centre line a
    part module has already laid out."""
    segs: list[Seg] = []
    for p in pieces:
        if isinstance(p, tuple) and p[0] == GIVEN:
            segs += fitted(list(p[1]))
        elif isinstance(p, tuple):
            segs += rounded(p[0], p[1])
        else:
            segs += rounded(p, STOCK[stock].bend)
    return Section(stock, tuple(segs))


def _free(stock: str, corners: list[Vec], r: float | None = None) -> Section:
    """A formed end laid out corner by corner, rounded at the wire's forming bend (or r)."""
    return Section(stock, tuple(rounded(corners, STOCK[stock].form if r is None else r)), free=True)


def _bay(p: Vec) -> tuple[float, float, float, float, float, float] | None:
    """(x0, x1, y0, y1, z0, z1) of the plinth bay a point is in, inside its walls, floor and
    lid; None for a point that is in no bay."""
    lo, hi = PL.IN_SEAM, PL.IN_OUT
    if not (lo <= abs(p[0]) <= hi and lo <= abs(p[1]) <= hi and PL.ZF <= p[2] <= P.WALL_TOP):
        return None
    xs, ys = sorted((math.copysign(lo, p[0]), math.copysign(hi, p[0]))), sorted((math.copysign(lo, p[1]), math.copysign(hi, p[1])))
    return (*xs, *ys, PL.ZF, P.WALL_TOP)


QUARTER = 95.0                        # degrees: a formed end that faces its terminal bends no further than a quarter turn
                                      # and the little a terminal's height range can cost
HOOK = 150.0                          # ... and one that does not, no further than this
FORM_STEP, FORM_REACH = 0.25, (48.0, 36.0)    # how finely, and how far past the tie and off the terminal, a formed end is sought


def _fan(stock: str, corners: list[Vec], across: Vec, r: float) -> Section:
    """A formed end whose cores lie side by side along `across`, each on its own line, the
    same shape as the centre line: every core bends at r."""
    k = STOCK[stock]
    if k.n == 1:
        return _free(stock, corners, r)
    cores = tuple(tuple(rounded([_add(p, _mul(across, (i - (k.n - 1) / 2) * k.core)) for p in corners], r))
                  for i in range(k.n))
    return Section(stock, tuple(rounded(corners, r)), True, cores)


def _formed(stock: str, tie: Vec, way: Vec, end: Vec, out: Vec, clear: float = CLEAR, off: Vec | None = None,
            arch: bool = False, out_clear: float = 0.0) -> Section:
    """The formed end between a run's last tie and the terminal it ends at: the shortest way
    that leaves the tie along `way` (the way the run passes it), runs straight for `clear`,
    and comes into the terminal against `out` (the way its cores leave the terminal), over two
    bends; over three (an arch: on past the tie, out along the terminal's axis, across, and
    into it) where the tie does not face the terminal. Unsleeved cores open out on the way and
    come into the terminal side by side, across its face (and flat on the tie's bar: `off` is
    the side of the bar they lie on); each is formed at 3 x its own diameter. A jacketed
    cable keeps its least bend. In a plinth bay the end stays inside the bay's walls. With `arch`
    it goes over the arch even where two bends would reach: back under, clear of an end that
    leaves the same tie the same way and turns the other. The cores leave the terminal straight
    for `out_clear` before they may bend (out of a pocket the terminal stands in)."""
    k = STOCK[stock]
    r = FORM * k.core if k.n > 1 else k.form
    side = _cross(off, out) if off is not None else (0.0, 0.0, 0.0)  # across the terminal's face, flat on the bar
    if _len(side) < 1e-6:
        side = _cross(way, out)
    if _len(side) < 1e-6:                                              # the tie points along the terminal's axis
        side = (out[1], -out[0], 0.0) if abs(out[2]) < 0.9 else X
    side = _unit(side)
    bay, m = _bay(tie), k.d / 2
    t3, w3, e3, o3 = (np.array(v, dtype=float) for v in (tie, way, end, out))
    s = clear + FORM_STEP * np.arange(int(FORM_REACH[0] / FORM_STEP) + 1)
    t = FORM_STEP * np.arange(int(FORM_REACH[1] / FORM_STEP) + 1)
    c = t3 + s[:, None, None] * w3                                     # (S, 1, 3)
    p = e3 + t[None, :, None] * o3                                     # (1, T, 3)

    def inside(q):
        if bay is None:
            return np.ones(q.shape[:-1], dtype=bool)
        lo, hi = np.array(bay[0::2]) + m, np.array(bay[1::2]) - m
        return np.all((q >= lo) & (q <= hi), axis=-1)

    def turn(u, v):
        n = np.linalg.norm(u, axis=-1) * np.linalg.norm(v, axis=-1)
        return np.arccos(np.clip(np.sum(u * v, axis=-1) / np.where(n > 1e-12, n, 1.0), -1.0, 1.0))

    # two bends: tie -> c -> p -> terminal
    leg = p - c
    ll = np.linalg.norm(leg, axis=-1)
    a1, a2 = turn(np.broadcast_to(w3, leg.shape), leg), turn(leg, np.broadcast_to(-o3, leg.shape))
    t1, t2 = r * np.tan(a1 / 2), r * np.tan(a2 / 2)
    total = s[:, None] + ll + t[None, :] - 2 * (t1 + t2) + r * (a1 + a2)
    ok = ((s[:, None] >= clear + t1 - 1e-9) & (t[None, :] >= t2 + out_clear - 1e-9) & (ll >= t1 + t2 + 1e-6)
          & inside(c) & inside(p))
    for limit in () if arch else (QUARTER, HOOK):
        fits = ok & (np.maximum(a1, a2) <= math.radians(limit))
        if fits.any():
            i, j = np.unravel_index(np.argmin(np.where(fits, total, np.inf)), total.shape)
            return _fan(stock, [tie, tuple(map(float, c[i, 0])), tuple(map(float, p[0, j])), end], side, r)
    # three bends, an arch: tie -> c -> along the terminal's axis (out, or back) -> across -> p -> terminal
    u = np.sum((p - c) * o3, axis=-1)                                  # how far c stands behind p, along the axis
    c2 = c + u[..., None] * o3
    across = np.linalg.norm(p - c2, axis=-1)
    total = s[:, None] + np.abs(u) + across + t[None, :]
    best = None
    for sign in (1.0, -1.0):
        a1 = math.radians(_angle(way, _mul(out, sign)))
        if a1 > math.radians(HOOK):
            continue
        t1 = r * math.tan(a1 / 2)
        fits = ((s[:, None] >= clear + t1 - 1e-9) & (sign * u >= t1 + r + 1e-6) & (across >= 2 * r + 1e-6)
                & (t[None, :] >= r + out_clear - 1e-9) & inside(c) & inside(c2) & inside(p))
        if fits.any():
            i, j = np.unravel_index(np.argmin(np.where(fits, total, np.inf)), total.shape)
            if best is None or total[i, j] < best[0]:
                best = (total[i, j], [tie, *(tuple(map(float, q)) for q in (c[i, 0], c2[i, j], p[0, j])), end])
    if best is None:
        raise RouteError(f"no formed end of {stock} from {tie} along {way} to {end}")
    return _fan(stock, best[1], side, r)


TIE_NEAR = 9.0                        # a point this near a station's bar is at that station


def _form(L, stock: str, tie: Vec, way: Vec, end: Vec, out: Vec, clear: float | None = None,
          arch: bool = False) -> Section:
    """_formed, from a tie the stations name: straight for that station's clear length, the
    cores flat on its bar."""
    near = min(stations(L).values(), key=lambda s: math.dist(s.at, tie))
    if near.reach is None or math.dist(near.at, tie) > TIE_NEAR:
        return _formed(stock, tie, way, end, out, CLEAR if clear is None else clear, arch=arch)
    return _formed(stock, tie, way, end, out, near.clear if clear is None else clear, off=near.off, arch=arch)


def _from(L, sec: Section, end: Vec, out: Vec, stock: str | None = None, clear: float | None = None,
          arch: bool = False) -> Section:
    """The formed end that goes on from where section `sec` ends (at its last tie) to a terminal."""
    return _form(L, stock or sec.stock, sec.end, sec.heading(1), end, out, clear, arch)


def _into(L, sec: Section, end: Vec, out: Vec, stock: str | None = None, clear: float | None = None) -> Section:
    """The formed end that comes from a terminal to where section `sec` starts (at its first tie)."""
    return _rev(_form(L, stock or sec.stock, sec.start, _neg(sec.heading(0)), end, out, clear))


def _rev(s: Section) -> Section:
    """The same section, walked the other way."""
    def back(segs):
        return tuple(Line(g.b, g.a) if isinstance(g, Line) else Arc(g.b, g.a, g.c, g.r) for g in reversed(segs))
    return Section(s.stock, back(s.segs), s.free, tuple(back(c) for c in s.cores))


def _slope(rise: float, r: float, top_turn: float | None = None) -> float:
    """The steepest slope (radians) at which a wire of bend r climbs `rise` from a level run
    to a bend of top_turn degrees at the top (None: level again, the same way on)."""
    for deg in range(STEEPEST, 4, -1):
        phi = math.radians(deg)
        top = phi if top_turn is None else math.radians(top_turn)
        if abs(rise) / math.sin(phi) >= r * (math.tan(phi / 2) + math.tan(top / 2)) + 0.1:
            return phi
    raise RouteError(f"no slope climbs {rise:.1f} at R{r:g}")


def _notch_level(d: float) -> float:
    """z of a cable's centre where it crosses a tray wall through a cable notch, lying on its floor."""
    return NOTCH_FLOOR + d / 2 + AIR


def _notch_centre(s: Station) -> Vec:
    """The middle of the notch a notch bridge stands under, on the bridge's own line."""
    if abs(s.along[0]) > 0.5:
        return (math.copysign(P.NOTCH_XBEAM_X, s.at[0]), s.at[1], s.at[2])
    return (s.at[0], min(P.NOTCH_SPOKE_Y, key=lambda y: abs(y - s.at[1])), s.at[2])


def _over_bridge(L, name: str, stock: str, level: float | None = None) -> tuple[Vec, Vec]:
    """(A, B) for a cable that lies along notch bridge `name` and leaves its bay through the
    notch above: A, on the bridge's line, where it starts to climb toward the notch's far
    half, and B, where it turns square across the wall, level with the notch's floor (or at
    `level`, over other cables that lie in the notch). The cable is level over the whole bar.
    Walked the other way it comes in through the notch, turns along the wall and settles
    onto the bar."""
    s = stations(L)[name]
    d, r = STOCK[stock].d, STOCK[stock].bend
    h = s.hold(d)
    c = _notch_centre(s)
    u = _unit((c[0] - s.at[0], c[1] - s.at[1], 0.0))               # along the bar, toward the notch's middle
    rise = (_notch_level(d) if level is None else level) - h[2]
    phi = _slope(rise, r, 90.0)
    a = _add(h, _mul(u, BAR_END + r * math.tan(phi / 2)))
    b = _add(a, _add(_mul(u, rise / math.tan(phi)), (0.0, 0.0, rise)))
    k = 0 if abs(u[0]) > 0.5 else 1
    if abs(b[k] - c[k]) > P.NOTCH[0] / 2 - d / 2 - AIR:
        raise RouteError(f"{stock} over {name} leaves the notch's width")
    return a, b


def _across(b: Vec, y: float) -> Vec:
    """The point square across a wall from B (see _over_bridge), in the channel beyond it."""
    return (b[0], y, b[2])


LID_UNDER = PL.lid_boss_foot()        # the lids' screw bosses come down to here


def _climb(a: Vec, u: Vec, rise: float, r: float, steepest: int = 30) -> list[Vec]:
    """Two corners: a, on a level run along u, and where the run is level again `rise` higher
    (or lower), on the gentlest slope up to `steepest` degrees that its bends allow. No
    corners for no rise."""
    if abs(rise) < 1e-9:
        return []
    for deg in range(min(steepest, STEEPEST), 4, -1):
        phi = math.radians(deg)
        if abs(rise) / math.sin(phi) >= 2 * r * math.tan(phi / 2) + 0.1:
            return [a, _add(a, _add(_mul(u, abs(rise) / math.tan(phi)), (0.0, 0.0, rise)))]
    raise RouteError(f"no climb of {rise:.1f} at R{r:g}")


def _link(p: Vec, u1: Vec, q: Vec, u2: Vec, r: float, clear1: float = CLEAR, clear2: float = CLEAR) -> list[Vec]:
    """Two corners that take a cable from one straight line (through p, along u1) to another
    (through q, along u2) with bends of radius r: it stays on the first until clear1 past p
    and is on the second from clear2 before q."""
    t1 = t2 = 0.0
    for _ in range(200):
        a, b = _add(p, _mul(u1, clear1 + t1)), _sub(q, _mul(u2, clear2 + t2))
        d = _unit(_sub(b, a))
        turns = [math.acos(max(-1.0, min(1.0, _dot(u, v)))) for u, v in ((u1, d), (d, u2))]
        if max(turns) > math.radians(150.0):
            raise RouteError(f"no link from {p} to {q}: it would double back")
        n1, n2 = (r * math.tan(t / 2) for t in turns)
        if abs(n1 - t1) + abs(n2 - t2) < 1e-7:
            return [a, b]
        t1, t2 = (t1 + n1) / 2, (t2 + n2) / 2
    raise RouteError(f"no link from {p} to {q}")


def _hold(L, name: str, k: str) -> Vec:
    return stations(L)[name].hold(STOCK[k].d)


def _size(k: str, largest: bool) -> str:
    """The stock key of a device's cable at its nominal or its largest diameter."""
    return k + LARGEST if largest else k


# The foot of the column: the two signal cables leave the back slot's mouth one over the other, the force cable
# under the cord, and dive under the runs that cross the rear spoke behind the column before they turn onto RL-Q.
FOOT_DIVE = 30.0                      # degrees below level: their slope down from the mouth. Steeper, the largest cord
                                      # cannot turn under the back strip's foot while the force cable under it clears the
                                      # rear bracket's screw; gentler, the two bends do not fit before RL-Q
FOOT_DROP = 30.0                      # mm: each leg, top to bottom, of the steps they take in the cavity above
FOOT_ABOVE = 150.0                    # mm: how far over their bend out of the mouth the force cable is behind the cord
FOOT_STRAIGHT = 0.1                   # mm: the least straight between the dive's second bend and the turn onto the web


def _stack(cord: str) -> float:
    """Centre to centre of the cord of stock `cord` lying on the force cable."""
    return (STOCK[cord].d + STOCK["signal"].d) / 2 + LAY


FOOT_R = max(STOCK["signal"].bend, P.ENC_LEAD_BEND + _stack("encoder" + LARGEST))   # their bends, centre of the force
                                      # cable: the cord rides inside the two in the slot's plane at FOOT_R less the stack


def _left(a: tuple[float, float], b: tuple[float, float]) -> tuple[float, float]:
    """The unit normal on the left of a leg from a to b in the y-z plane (up for a leg toward +Y)."""
    dy, dz = b[0] - a[0], b[1] - a[1]
    n = math.hypot(dy, dz)
    return -dz / n, dy / n


def _offset(pts: list[tuple[float, float]], s: float) -> list[tuple[float, float]]:
    """A polyline in the y-z plane moved s to its left: each leg on its own line, the corners
    where those lines meet."""
    lines = []
    for a, b in zip(pts, pts[1:]):
        n = _left(a, b)
        lines.append(((a[0] + s * n[0], a[1] + s * n[1]), (b[0] - a[0], b[1] - a[1])))
    out = [lines[0][0]]
    for (p, d), (q, e) in zip(lines, lines[1:]):
        t = ((q[0] - p[0]) * e[1] - (q[1] - p[1]) * e[0]) / (d[0] * e[1] - d[1] * e[0])
        out.append((p[0] + t * d[0], p[1] + t * d[1]))
    n = _left(pts[-2], pts[-1])
    return [*out, (pts[-1][0] + s * n[0], pts[-1][1] + s * n[1])]


def _plane(pts: list[tuple[float, float]]) -> list[Vec]:
    return [(0.0, y, z) for y, z in pts]


def _rear_bracket_edges() -> list[tuple[float, float]]:
    """(y, z) of the edges, in the back slot's plane, that a cable out of the mouth passes over:
    the top of the rear bracket's cut leg at its back, and the top of the head of the screw that
    holds that leg to the column, which stands proud of it."""
    bracket = VP.corner_bracket(VP.REAR)
    (screw,) = (f for f in bracket.fasteners if f.dir == (0, -1, 0))
    flange, tall = P.FLANGE_HEAD[screw.size]
    return [(P.HALF + P.REAR_BRACKET[3], P.REAR_BRACKET[2]), (screw.head[1] + tall, screw.head[2] + flange / 2)]


@lru_cache(maxsize=4)
def _force_foot(L) -> tuple[list[Vec], list[float]]:
    """The force cable's corners from under the -X hook in the back slot's cavity to RL-Q's web,
    and the radius at each. It goes round behind where the cord lies at its largest, on legs
    FOOT_DROP tall whose corners stand outside that cord by its stack (a polygon about it), to
    the back of the cavity at its middle, against the hub; plumb down that; out through the
    mouth on a bend of FOOT_R and down at FOOT_DIVE, as low over the rear bracket's leg and its
    screw as CABLE_ROOM lets it; on a second bend of FOOT_R to a gentler slope that reaches the web's
    middle, as late as that bend and the quarter turn onto the web there leave room for; and the
    quarter turn, in the plane of that slope and the web, onto the web."""
    sig = STOCK["signal"]
    web = stations(L)[PL.RLQ].hold(sig.d)
    big = _stack("encoder" + LARGEST)
    y_f = P.EXT_HUB_D / 2 + sig.d / 2 + AIR                       # against the hub, at the cavity's middle
    y_c = y_f + big                                                # the cord at its largest, in front of it
    rho = big / math.cos(math.radians(15.0))                       # corners of a polygon whose sides touch the stack's
    ring = [(-rho * math.cos(math.radians(a)), y_c - rho * math.sin(math.radians(a))) for a in (15.0, 45.0, 75.0)]
    # circle every 30 degrees, the last at its foot: the force cable is never nearer the cord, at either size
    dive = math.radians(FOOT_DIVE)
    fin = (web[1], web[2])
    edges = _rear_bracket_edges()

    def planar(z_a: float) -> list[tuple[float, float]]:
        """The bend corner at z_a, the corner of the dive and the gentler slope (as late on the
        dive as the room to the web's middle allows), and the web's middle."""
        def room(y_b: float) -> float:
            z_b = z_a - (y_b - y_f) * math.tan(dive)
            g = math.atan2(z_b - fin[1], fin[0] - y_b)
            return math.hypot(fin[0] - y_b, z_b - fin[1]) - FOOT_R * (math.tan((dive - g) / 2) + 1.0) - FOOT_STRAIGHT
        lo, hi = y_f, fin[0]
        if room(lo) < 0.0:
            raise RouteError("the signal cables' dive has no room before RL-Q")
        for _ in range(60):
            mid = (lo + hi) / 2
            lo, hi = (mid, hi) if room(mid) > 0.0 else (lo, mid)
        return [(y_f, z_a + FOOT_ABOVE), (y_f, z_a), (lo, z_a - (lo - y_f) * math.tan(dive)), fin]

    def over_bracket(z_a: float) -> float:
        """How far the force cable's surface passes from the bracket's edges (negative: through one)."""
        pts = planar(z_a)
        segs = rounded(_plane(pts) + [(-FOOT_R, fin[0], fin[1])], [FOOT_R] * 5)
        return min(math.hypot(p[1] - y, p[2] - z) for p in _points(tuple(segs), 0.25) for y, z in edges) - sig.d / 2

    top = max(z for _, z in edges)
    lo, hi = top, top + 60.0
    for _ in range(60):                                            # as low as the bracket lets it
        mid = (lo + hi) / 2
        lo, hi = (lo, mid) if over_bracket(mid) >= P.CABLE_ROOM else (mid, hi)
    flat = planar(hi)
    z_top = flat[0][1]
    ring3 = [(x, y, z_top + FOOT_DROP * (3 - i)) for i, (x, y) in enumerate(ring)]
    corners = [(T.FORCE_CAV_X, T.FORCE_CAV_Y, z_top + 4 * FOOT_DROP), *ring3, *_plane(flat)]
    return corners, [sig.bend] * 5 + [FOOT_R] * 3


def _feet(L, cord: str) -> dict[str, tuple[list[Vec], list[float]]]:
    """The two signal cables' corners from the head's last ones in the back slot's cavity to
    RL-Q's web, by run, with the encoder's cord of stock `cord`, and the radius at each. The
    force cable as _force_foot lays it. The cord steps forward in the cavity, high above, to
    lie on it once it is behind; from there down it is the force cable's way in the slot's
    plane moved its stack to the left (in front, then over it), on the same two bends less the
    stack, and its quarter turn onto the web is the force cable's moved the same: so it lies on
    the force cable all the way and comes onto the fin on it, within the bar's width of its
    line."""
    force, radii = _force_foot(L)
    s = _stack(cord)
    flat = [(p[1], p[2]) for p in force[-4:]]
    on = _offset(flat, s)
    if abs(on[-1][0] - flat[-1][0]) > P.TIE_BRIDGE[1] / 2 - 0.1:
        raise RouteError("the cord comes onto RL-Q's fin off the bar")
    z_step = force[0][2] + FOOT_DROP
    step = [(0.0, T.SLOT_CAV_Y, z_step + FOOT_DROP), (0.0, on[0][0], z_step)]
    r = STOCK[cord].bend
    return {"W2": ([*step, *_plane(on[1:])], [r, r, FOOT_R - s, FOOT_R - s, FOOT_R]), "W4": (force, radii)}


def _jacket_x(web: Station) -> float:
    """x at which the encoder cord's jacket ends: just past RL-Q's fin."""
    return web.at[0] - web.clear - 2.0


def _on_rlq(L) -> tuple[float, float, float]:
    """(south edge, north edge, top) of the two signal cables on RL-Q's fin: the cord, at its
    largest, on the force cable."""
    feet = _feet(L, "encoder" + LARGEST)
    (_, yc, zc), (_, yf, _) = feet["W2"][0][-1], feet["W4"][0][-1]
    half = P.ENC_LEAD_D_MAX / 2
    return min(yc - half, yf - STOCK["signal"].d / 2), yc + half, zc + half


RLQ_PAST = 2.0                                              # a run over the fin comes level this far beyond their sides


# =====================================================================================
# The runs on the column and the head
# =====================================================================================
def _w1(L, largest: bool = False, row: str = DRAWN_ROW) -> list[list[Section]]:
    """Motor: the motor's own lead, out of its plug in the socket under the motor's rear end,
    to the lead arm, down through the grommet in the lid's slot under the turret, east on the X
    beam, in through the rear-right notch onto its bridge, west along the wall at the bridge's
    height to over the upright saddle beside the driver's motor block (for either row of its
    terminals), down through that saddle, and each lead across to its terminal."""
    st, en = stations(L), ends(L, row=row)
    k = _size("motor", largest)
    d, r = STOCK[k].d, STOCK[k].bend
    arm, sa, s1 = (st[n].hold(d) for n in ("MOTOR-ARM", "TB-RR-Sa", _driver(row, "motor")))
    xs, ys, _ = PL.lead_bore()                                                 # down through the grommet in the lid's slot
    z_beam = d / 2 + AIR                                                       # lying on the X beam under the lid
    a, b = _over_bridge(L, "TB-RR-Sa", k)
    drop = _link(arm, NX, (xs, ys, PL.lead_grommet_box()[5]), NZ, r, st["MOTOR-ARM"].clear, 0.0)   # plumb from its kerb's top
    trunk = _sec(k, [arm, *drop, (xs, ys, z_beam), (b[0], ys, z_beam), _across(b, ys), b, a, sa,
                     (s1[0], sa[1], sa[2]), s1])
    return [[_into(L, trunk, en["motor socket"], NZ), trunk, _from(L, trunk, en["tb6600 motor"], NY)]]


def _w2(L, largest: bool = False, enc: Encoder = DRAWN) -> list[list[Section]]:
    """The encoder's own cord, uncut, from encoder `enc`: drive's corners from the gland's tip,
    where its bend starts (the gland is rigid), past the finger's ladder, through the lane in
    the pod's corner, along under its roof and down beside the column to the hand-over; the
    head's way round the column's edge and down the back slot, out at the foot onto RL-Q over
    the force cable, where the jacket ends; the cores go on over the force cable and straight
    down into J20 and J25."""
    st, en = stations(L), ends(L)
    k = _size("encoder", largest)
    head = T.enc_lead_path(L.column_h)[:-1]
    foot, radii = _feet(L, k)["W2"]
    jacket = (_jacket_x(st[PL.RLQ]), foot[-1][1], foot[-1][2])
    r = STOCK[k].bend
    cable = _sec(k, (D.cord_corners(enc.clock, enc.gland), r), ([*head, *foot, jacket], [r] * len(head) + radii + [r]))
    # The cores go on level, over the force cable that lies under them on the web, to above their
    # connectors (J20 just north of that cable's line, J25 south of it) and straight down into them.
    c = "enc_cores"
    r = FORM * STOCK[c].core
    j20, j25 = en["J20"], en["J25"]
    aside = abs(j20[1] - jacket[1])
    a = next(float(a) for a in np.radians(np.arange(45.0, 1.0, -0.5))          # over to J20's line: 45 degrees, or
             if aside / math.sin(a) >= 2 * r * math.tan(a / 2) + BEND_SLACK)  # gentler over a short step
    lead = 0.5 + r * math.tan(a / 2)                                           # a straight and half a bend
    north = _fan(c, [jacket, _add(jacket, _mul(NX, lead)), (jacket[0] - lead - aside / math.tan(a), j20[1], jacket[2]),
                     (j20[0], j20[1], jacket[2]), j20], X, r)
    south = _fan(c, [jacket, _add(jacket, _mul(NX, r)), (j25[0], j25[1], jacket[2]), j25], X, r)
    return [[cable, north], [south]]


def _w3(L, largest: bool = False) -> list[list[Section]]:
    """The load cell's leads, on the head's own waypoints: a formed end from the cell to the
    clamp, tied from the clamp to the carrier's front wall, a formed end over into J2."""
    st = stations(L)
    k = _size("cell", largest)
    way = T.cell_lead_path(L.cell_z0, L.column_h)
    form, turn, _, _ = T.cell_lead_bends()                                      # the radii the head lays them at
    clamp = (st["SAD-C"].at[0], way[1][1], way[1][2])
    tie = (way[2][0], way[2][1], st["DS2-J2"].at[2])
    return [[_free(k, [way[0], way[1], clamp], form), _sec(k, ([clamp, way[2], tie], turn)), _free(k, [tie, *way[3:]], form)]]


def _w4(L) -> list[list[Section]]:
    """The force link: the head's path from the DS2 Addon down the back slot, out at the foot
    onto RL-Q, and an S across the rear-left bay onto the saddle between J9 and J19."""
    st, en = stations(L), ends(L)
    k = STOCK["signal"]
    head = T.force_cable_path(L.column_h)[:-1]
    foot, foot_r = _feet(L, "encoder")["W4"]
    turn = foot_r[-1]
    s1 = st["RL-S1"].hold(k.d)
    # from the fin, an S across the bay over the board's front corner onto RL-S1's line
    y0, z0 = foot[-1][1], foot[-1][2]
    lateral = math.hypot(y0 - s1[1], z0 - s1[2])
    for deg in range(80, 20, -1):
        phi = math.radians(deg)
        t = k.bend * math.tan(phi / 2)
        xb = s1[0] + t                                                         # the S ends at the bar's middle
        xa = xb + lateral / math.tan(phi)
        if lateral / math.sin(phi) >= 2 * t + 0.1 and (foot[-1][0] - xa) >= turn + t + 0.1:
            break
    else:
        raise RouteError("the force cable's S to RL-S1 does not fit")
    end = (s1[0] - BAR_END, s1[1], s1[2])
    corners = [*head, *foot, (xa, y0, z0), (xb, s1[1], s1[2]), end]
    trunk = _sec("signal", (corners, [k.bend] * len(head) + foot_r + [k.bend] * 3))
    return [[_into(L, trunk, en["ds2 J1"], Z, "cores", 0.5), trunk, _from(L, trunk, en["J9"], Z, "cores", 0.5)]]


# --- the four switch leads -------------------------------------------------------------
SWITCH_LEAD = "2x0.25"


def _split(segs: list[Seg], at: Vec) -> tuple[list[Seg], list[Seg]]:
    """A centre line cut in two at the point of one of its straight pieces nearest `at`."""
    def foot(g: Line) -> tuple[float, Vec]:
        u, n = _unit(_sub(g.b, g.a)), g.length
        t = max(0.0, min(n, _dot(_sub(at, g.a), u)))
        q = _add(g.a, _mul(u, t))
        return math.dist(q, at), q
    i = min((i for i, g in enumerate(segs) if isinstance(g, Line)), key=lambda i: foot(segs[i])[0])
    q = foot(segs[i])[1]
    head = [Line(segs[i].a, q)] if math.dist(segs[i].a, q) > 1e-9 else []      # no piece of no length either side
    tail = [Line(q, segs[i].b)] if math.dist(q, segs[i].b) > 1e-9 else []
    return [*segs[:i], *head], [*tail, *segs[i + 1:]]


def _switch_on_column(L, which: str) -> tuple[Section, Section]:
    """A switch lead as endstops lays it, its two cores side by side: the formed end from the
    solder tabs to the bracket's tie saddle, and the tied piece from there into the slot,
    behind the hooks and down its lane to FOOT_ROOM above the slot's foot, where the leads
    turn out of the column."""
    k = SWITCH_LEAD
    z_take = P.DECK_Z + E.FOOT_ROOM
    tie = stations(L)[f"ES-{which.upper().replace('_', '-')}"].hold(STOCK[k].core)

    def cut(segs: list[Seg]) -> list[Seg]:
        last = segs[-1]
        assert isinstance(last, Line) and last.a[2] > z_take > last.b[2] and math.dist(last.a[:2], last.b[:2]) < 1e-6
        return [*segs[:-1], Line(last.a, (last.b[0], last.b[1], z_take))]

    centre = fitted(E.lead_on_bracket(which, L.switch_z(which))) + rounded(list(E.lead_in_slot(L, which)), E.LANE_Y)
    lines = [_split(cut(segs), tie) for segs in (centre, *(fitted(list(c)) for c in E.lead_cores(L, which)))]
    (tab, slot), cores = lines[0], lines[1:]
    return (Section(k, tuple(tab), True, tuple(tuple(c[0]) for c in cores)),
            Section(k, tuple(slot), False, tuple(tuple(c[1]) for c in cores)))


def _pair(stock: str, corners: list[Vec], across: Vec, r: float) -> Section:
    """A flat pair: its two cores side by side along `across`, each on its own line."""
    half = _mul(across, STOCK[stock].core / 2)
    cores = tuple(tuple(rounded([_add(p, _mul(half, s)) for p in corners], r)) for s in (1.0, -1.0))
    return Section(stock, tuple(rounded(corners, r)), False, cores)


FOOT_SLANT = 44                       # degrees off plumb: the leads' last leg behind the hooks, down and across to the mouth


def _slot_foot(L, lane: Vec) -> tuple[list[Vec], Vec]:
    """Corners that bring a switch lead from its place in the -X slot's rear lane (`lane`,
    FOOT_ROOM above the foot) out of the column and onto the top ballast, and where on the
    ballast it is taken on as a twisted pair. The four leads come together behind the hooks,
    two layers of four cores, and are drawn on that bundle's centre line: in to the bundle's
    depth while still in the lane, a slanting leg down and across to the middle of the mouth,
    one quarter turn out over the top of the corner bracket's leg, under the strip's foot, a
    quarter turn down the lid's cut-out outside the leg, and a quarter turn west onto the top
    ballast in the X-beam channel."""
    core, r = STOCK[SWITCH_LEAD].core, E.LANE_Y
    x_in = E.XF + P.SLOT_LIP + AIR + core                              # behind the hooks: the middle of two layers
    z_out = P.BRACKET_LEG + AIR + core                                 # ... and of the same two over the leg's top
    phi = math.radians(FOOT_SLANT)
    z_slant = z_out + lane[1] / math.tan(phi)                          # where the slanting leg leaves the lane
    z_in = z_slant + r * math.tan(phi / 2) + 0.1                       # at the bundle's depth from here down
    deeper = abs(x_in - lane[0])
    way_in = []
    if deeper > 1e-6:
        psi = _slope(deeper, r)
        z_in += r * math.tan(psi / 2)
        way_in = [(lane[0], lane[1], z_in + deeper / math.tan(psi)), (x_in, lane[1], z_in)]
        if way_in[0][2] + r * math.tan(psi / 2) > lane[2]:
            raise RouteError("the switch leads' way to the mouth does not fit in the slot's foot room")
    x_down = x_in - 2 * r - 0.1                                        # two quarter turns: out, and down
    z_bal = P.BALLAST[2] + STOCK[SWITCH_LEAD].d / 2 + AIR              # the twisted pair lying on the top ballast
    x_on = x_down - r - 2.0
    return [lane, *way_in, (x_in, lane[1], z_slant), (x_in, 0.0, z_out), (x_down, 0.0, z_out),
            (x_down, 0.0, z_bal), (x_on, 0.0, z_bal)], (x_on, 0.0, z_bal)


def _switch_into_rl(L, which: str) -> tuple[list[Section], list[Vec]]:
    """A switch lead from its tabs to the rear-left bay: its pieces on the column and out at
    the foot, and the corners of the twisted pair from the top ballast along the X-beam
    channel and in through the bay's notch onto bridge TB-RL-Sa, heading east."""
    k = SWITCH_LEAD
    tab, slot = _switch_on_column(L, which)
    foot, on = _slot_foot(L, slot.end)
    a, b = _over_bridge(L, "TB-RL-Sa", k)
    rise = b[2] - on[2]
    y_up = on[1] + rise / math.tan(_slope(rise, STOCK[k].bend, 90.0))  # climbing to the notch as it turns in
    return [tab, slot, _pair(k, foot, Y, E.LANE_Y)], [on, (b[0], on[1], on[2]), (b[0], y_up, b[2]), b, a]


# =====================================================================================
# The runs in the plinth
# =====================================================================================
INTO_BAY = (0.0, math.sqrt(0.5), -math.sqrt(0.5))      # the way wires leave a control on a front bevel: square to it, inward
# Junction X1, by holder cell (from the -X end, front row first). A joint's wires come along the holder's shelf from
# the side its tie is on, so the joints fed only from the east (K1, the fuses) are in the west column, and the
# relay chain's N2 and the 0 V the two feeds leave from in the east one.
WAGO = {"SW a": 0, "0V a": 1, "SW b": 2, "N1": 3, "0V c": 4, "N3": 5, "N2": 6, "0V b": 7}
TRUNK = "2x0.75"                          # the runs to and from X1 are one bundle from the spoke to RR-J2: drawn on one
                                          # line, which bends as its stiffest member does
# y at which that bundle crosses the rear spoke through the y 40 notches: at their back, where the two signal cables
# have dived from the column's mouth under it on their way to RL-Q
SPOKE_LANE = P.NOTCH_SPOKE_Y[0] + P.NOTCH[0] / 2 - STOCK[TRUNK].d / 2 - AIR
OUT = STOCK["6x0.25"].d + AIR             # it comes north along the rear-right bay's wall this far off the saddles' line,
                                          # so that it passes in front of the runs that lie at the bridges' height (the
                                          # drive's signal bundle the thickest)
SLANT_IN = 15.0                           # degrees off the wall's line: it comes in onto the saddles' line no steeper, so the
                                          # bend that ends its fall carries it sideways less than AIR at the bridges' height
LANE_IN = 2.0                             # it is level on the lane this far into the rear-right bay: it lies against the
                                          # notch's back, so its turn toward that side starts clear of the wall
RISE = 50.0                               # Its members leave the rear-left bay's wall line this far before the notch.


def _toward(L, bridge: str) -> Vec:
    """The way a cable runs over a notch bridge on its way out through the notch."""
    s = stations(L)[bridge]
    c = _notch_centre(s)
    return _unit((c[0] - s.at[0], c[1] - s.at[1], 0.0))


def _through_notches(L, k: str, near: str, far: str) -> list[Vec]:
    """Corners from notch bridge `near` over the beam or the spoke to bridge `far` in the next
    bay, through the two notches above them."""
    a, b = _over_bridge(L, near, k)
    a2, b2 = _over_bridge(L, far, k)
    return [a, b, b2, a2]


# Where the bundle to X1 comes out of the rear-left bay's y 40 notch: on SPOKE_LANE, as high as the lid lets it
# (CABLE_ROOM under it): as far over the signal cables as the notch has room for.
LANE = (-PL.IN_SEAM, SPOKE_LANE, P.WALL_TOP - P.CABLE_ROOM - STOCK[TRUNK].d / 2)


def _lane_to_wall(L, k: str, tie: str = "RR-J2") -> tuple[list[Vec], float]:
    """(corners, the radius to round them at) for a cable on its way to X1, from the rear-left
    bay's side of the y 40 notches on: straight through both notches on the lane, over the
    two signal cables, then north along the rear-right bay's spoke-side
    wall OUT off the saddles' line, falling from that one turn to the height of wall saddle
    `tie`: in front of the runs at the bridges' height, to under them and over the driver.
    Level there it slants in onto the saddles' line and ends on the saddle, heading north.
    Every run of the bundle is on the one line, at the bundle's radius, until it comes in onto
    its own place on its saddle's bar."""
    r = max(STOCK[k].bend, STOCK[TRUNK].bend)
    to, lane = _hold(L, tie, k), LANE
    xo = _hold(L, tie, TRUNK)[0] + OUT
    turn = (max(xo, PL.IN_SEAM + LANE_IN + r), SPOKE_LANE, lane[2])
    for deg in range(5, STEEPEST + 1):                                       # the gentlest fall the wall has room for
        level = (xo, SPOKE_LANE + (lane[2] - to[2]) / math.tan(math.radians(deg)), to[2])
        run = to[1] - CLEAR - level[1]
        if run <= 0.0 or math.degrees(math.atan2(xo - to[0], run)) > SLANT_IN:
            continue
        on = (to[0], to[1] - CLEAR - r * math.tan(math.atan2(xo - to[0], run) / 2), to[2])
        corners = [lane, turn, level, on, to]
        try:
            rounded(corners, r)
        except RouteError:
            continue
        return corners, r
    raise RouteError(f"{k} does not come down onto {tie} from the lane")


def _wall_to_lane(L, k: str, frm: Vec) -> list[Vec]:
    """Corners from a point on the rear-left bay's X-beam-side wall line, heading east, up and
    across to the lane by the y 40 notch."""
    start = (-PL.IN_SEAM - RISE, frm[1], frm[2])
    return [frm, *_link(start, X, LANE, X, STOCK[k].bend, 0.0, 0.0), LANE]


def _lane_to_s1(L, k: str) -> list[Vec]:
    """Corners from the lane at the rear-left bay's side of the y 40 notches down across the
    bay's corner onto RL-S1, heading west."""
    s1 = _hold(L, "RL-S1", k)
    return [LANE, *_link(LANE, NX, s1, NX, STOCK[k].bend, 0.5), s1]


def _shelf(L, k: str, frm: int, to: int, like: str | None = None) -> list[Vec]:
    """The points at which a cable of stock k lies on the Wago holder's shelf ties frm..to
    (1..3, either way), on the line a cable of stock `like` is held on."""
    step = 1 if to >= frm else -1
    return [_hold(L, f"WAG-{i}", like or k) for i in range(frm, to + step, step)]


def _wall_to_shelf(L, k: str, like: str | None = None) -> list[Vec]:
    """Corners from RR-J2, heading north: past the jack to RR-J1, and from it on one slant east
    and down past the Wago holder's end, under the jack_block, onto the holder's shelf, ending
    on its first tie."""
    j2, j1, g1 = (_hold(L, n, like or k) for n in ("RR-J2", "RR-J1", "WAG-1"))
    return [j2, j1, *_link(j1, Y, g1, X, STOCK[k].bend, CLEAR, CLEAR_WINDOW), g1]


def _port(L, joint: str, port: int) -> Vec:
    return ends(L)[f"wago {WAGO[joint]}.{port}"]


def _x1(L, k: str, at: Vec, way: Vec, joint: str, port: int) -> Section:
    """The formed end of one core from a shelf tie (it passes `at` heading `way`) into a port of junction X1."""
    return _form(L, k, at, way, _port(L, joint, port), Z)


def _column(joint: str) -> int:
    """Which of the holder's four columns a joint's Wago stands in, from the -X end."""
    return WAGO[joint] // 2


def _from_west(L, k: str, joint: str, port: int, like: str) -> list[Section]:
    """One core that came onto the shelf from the west with its run (on the line of stock
    `like`, from the first tie): along the shelf to the tie before its joint's column, and
    its formed end into the joint."""
    last = _column(joint)                                  # columns 1..3 are east of ties 1..3
    pts = _shelf(L, k, 1, last, like)
    along = [_sec(k, pts)] if len(pts) > 1 else []
    return [*along, _x1(L, k, pts[-1], X, joint, port)]


def _from_east(L, k: str, joint: str, port: int, like: str) -> list[Section]:
    """The same for a core that came onto the shelf from the east, from the third tie."""
    first = _column(joint) + 1                             # columns 0..2 are west of ties 1..3
    pts = _shelf(L, k, 3, first, like)
    along = [_sec(k, pts)] if len(pts) > 1 else []
    return [*along, _x1(L, k, pts[-1], NX, joint, port)]


def _e_wall(L, k: str, frm: str, to: str, like: str | None = None) -> list[Vec]:
    """Corners along the rear-left bay's spoke-side wall between two of its stations (TB-RL-E2,
    RL-E3, TB-RL-E5, TB-RL-E6), either way, from the first's hold to the second's: level
    with the bridges, down to RL-E3 where the run is tied there, and up over the two signal
    cables on RL-Q's fin between TB-RL-E2 and the rest."""
    st = stations(L)
    order = ["TB-RL-E2", "RL-E3", "TB-RL-E5", "TB-RL-E6"]
    i, j = order.index(frm), order.index(to)
    d, r = STOCK[like or k].d, STOCK[k].bend
    x = st["TB-RL-E2"].hold(d)[0]
    hold = {n: (x, st[n].at[1], st[n].hold(d)[2]) for n in order}
    south, north, top = _on_rlq(L)
    over = top + d / 2 + AIR                                                          # over both signal cables, level at
    y_s, y_n = south - d / 2 - RLQ_PAST, north + d / 2 + RLQ_PAST                     # that height between these
    lo, hi = min(i, j), max(i, j)
    pts = [hold[order[lo]]]
    for a, b in zip(order[lo:hi], order[lo + 1:hi + 1]):
        pa, pb = hold[a], hold[b]
        if a == "TB-RL-E2":                                # over the fin, then down to the next station's height
            pts += _climb((x, pa[1] + CLEAR, pa[2]), Y, over - pa[2], r)
            pts += [(x, y_s, over)]
            pts += _climb((x, y_n, over), Y, pb[2] - over, r, STEEPEST)
        else:
            pts += _climb((x, pa[1] + CLEAR, pa[2]), Y, pb[2] - pa[2], r)
        pts.append(pb)
    return pts if j > i else pts[::-1]


def _rear_wall(L, k: str, frm: str, to: str, like: str | None = None) -> list[Vec]:
    """Corners between two stations of the rear-left bay's north-east corner and rear wall, either
    way: TB-RL-E6 on the spoke-side wall, round the corner, RL-N1, RL-N2, RL-N3 along the rear wall,
    up to RL-N4 beside the carrier."""
    order = ["TB-RL-E6", "RL-N1", "RL-N2", "RL-N3", "RL-N4"]
    i, j = order.index(frm), order.index(to)
    r = STOCK[k].bend
    h = {n: _hold(L, n, like or k) for n in order}
    lo, hi = min(i, j), max(i, j)
    pts = [h[order[lo]]]
    for a, b in zip(order[lo:hi], order[lo + 1:hi + 1]):
        if a == "TB-RL-E6":
            pts.append((h[a][0], h[b][1], h[a][2]))
        elif b == "RL-N4":                                 # up beside the carrier: under the lid's screw boss on the way
            d = STOCK[like or k].d
            up = _climb((h[a][0] - CLEAR, h[a][1], h[a][2]), NX, h[b][2] - h[a][2], r)
            boss = -(P.REAR_LID_SCREW_X[1] + PL.LID_BOSS_D / 2)
            late = boss - max(0.0, h[b][2] - (LID_UNDER - d / 2 - AIR)) * (up[0][0] - up[1][0]) / (h[b][2] - h[a][2])
            pts += [_add(q, (min(0.0, late - up[1][0]), 0.0, 0.0)) for q in up]
        pts.append(h[b])
    return pts if j > i else pts[::-1]


# --- the four switch leads, from the rear-left bay on -------------------------------------
def _w5(which: str):
    def route(L) -> list[list[Section]]:
        st, en = stations(L), ends(L)
        k, k1 = SWITCH_LEAD, "1x0.25"
        on_column, into = _switch_into_rl(L, which)
        sa = st["TB-RL-Sa"].hold(STOCK[k].d)
        if which.startswith("esd"):                            # on to the relay chain's joints in X1
            trunk = _sec(k, [*into, *_wall_to_lane(L, k, sa)], _lane_to_wall(L, k), _wall_to_shelf(L, k))
            a, b = {"esd_lo": (("N3", 0), ("N2", 0)), "esd_hi": (("N1", 1), ("N2", 1))}[which]       # joint, port
            return [[*on_column, trunk, *_from_west(L, k1, *a, k)], _from_west(L, k1, *b, k)]
        # a soft limit: round the bay's corner, north along the spoke-side wall over the two signal
        # cables on RL-Q's fin, to RL-E3 beside the Edge's sense connectors; its 5V_IO core on round
        # the next corner to the saddle behind its connector on the rear wall
        e2 = st["TB-RL-E2"].hold(STOCK[k].d)
        trunk = _sec(k, [*into, sa, (e2[0], sa[1], sa[2]), *_e_wall(L, k, "TB-RL-E2", "RL-E3")])
        sense, tap, last = {"soft_lo": ("J15", "J7", "RL-N1"), "soft_hi": ("J16", "J6", "RL-N2")}[which]
        on = _sec(k1, [*_e_wall(L, k1, "RL-E3", "TB-RL-E6", k), *_rear_wall(L, k1, "TB-RL-E6", last, k)[1:]])
        # J15 stands north of J13 in one column: its core keeps to the wall until it is level with
        # J15, clear of the cores that come south to J13 from the bridge above
        abeam = en[sense][1] - trunk.end[1] - FORM * STOCK[k1].core if sense == "J15" else None
        return [[*on_column, trunk, _from(L, trunk, en[sense], Z, k1, abeam)], [on, _from(L, on, en[tap], Z)]]
    return route


# --- the controls ----------------------------------------------------------------------------
def _fr_to_w2(L, k: str) -> list[Vec]:
    """Corners for the E-stop's pairs from the floor saddle behind it: the floor saddle by the
    notch, over the X beam (a to a), west along the rear-right bay's wall, and north onto
    bridge TB-RR-W2, ending on it."""
    r = STOCK[k].bend
    f1, f2, fa, sa, s3, w2 = (_hold(L, n, k) for n in ("FR-F1", "FR-F2", "TB-FR-a", "TB-RR-Sa", "RR-S3", "TB-RR-W2"))
    return [f1, *_link(f1, Y, f2, Y, r), f2, *_link(f2, Y, fa, _toward(L, "TB-FR-a"), r),
            *_through_notches(L, k, "TB-FR-a", "TB-RR-Sa"), sa, s3, *_link(s3, NX, w2, Y, r), w2]


def _w2_to_wall(L, k: str) -> list[Vec]:
    """Corners north along the rear-right bay's spoke-side wall from bridge TB-RR-W2, at the
    bridges' height over the driver, and down onto RR-J2 as the driver's 0 V comes up off it."""
    w2, j2 = _hold(L, "TB-RR-W2", k), _hold(L, "RR-J2", k)
    return [w2, *_climb((j2[0], j2[1] - CLEAR, j2[2]), NY, w2[2] - j2[2], STOCK[k].bend)[::-1], j2]


def _w6(circuit: str):
    def route(L) -> list[list[Section]]:
        en = ends(L)
        k, k1 = "2x0.25", "1x0.25"
        if circuit == "nc":                                    # into the relay chain: X1's SW and N1
            j1 = _hold(L, "RR-J1", k)
            trunk = _sec(k, [*_fr_to_w2(L, k), *_w2_to_wall(L, k)[1:], j1])
            sw = _form(L, k1, trunk.end, Y, _port(L, "SW a", 0), Z)
            on = _sec(k1, _wall_to_shelf(L, k1, k)[1:])
            return [[_into(L, trunk, en["estop blocks"], INTO_BAY), trunk, sw], [on, *_from_west(L, k1, "N1", 0, k)]]
        # the firmware's sense: on north, over the spoke at y 140 to the bridge beside J13; the 5V_IO
        # core parts from it as it comes out of the notch and goes on to the rear wall's saddles
        w5, e5 = _hold(L, "TB-RR-W5", k), _hold(L, "TB-RL-E5", k)
        a, b = _over_bridge(L, "TB-RL-E5", k)
        part = (-P.SEAM, b[1], b[2])                           # the two cores part where they come to the bay's wall
        trunk = _sec(k, [*_fr_to_w2(L, k), w5, *_through_notches(L, k, "TB-RR-W5", "TB-RL-E5")[:2], part])
        sense = _sec(k1, [part, b, a, e5])
        n1 = _hold(L, "RL-N1", k1)
        tap = _sec(k1, [part, *_link(part, NX, n1, NX, STOCK[k1].bend, 0.0), n1, *_rear_wall(L, k1, "RL-N1", "RL-N3")[1:]])
        return [[_into(L, trunk, en["estop blocks"], INTO_BAY), trunk, sense, _from(L, sense, en["J13"], Z)],
                [tap, _from(L, tap, en["J5"], Z)]]
    return route


def _w7(L) -> list[list[Section]]:
    en = ends(L)
    k, k1 = "2x0.25", "1x0.25"
    r = STOCK[k].bend
    f1, f2, fa, sa = (_hold(L, n, k) for n in ("FL-F1", "FL-F2", "TB-FL-a", "TB-RL-Sa"))
    trunk = _sec(k, [f1, *_link(f1, Y, f2, Y, r), f2, *_link(f2, Y, fa, _toward(L, "TB-FL-a"), r),
                     *_through_notches(L, k, "TB-FL-a", "TB-RL-Sa"), *_wall_to_lane(L, k, sa)],
                 _lane_to_wall(L, k), _wall_to_shelf(L, k))
    # the A1 core: on along the shelf, up to the rear wall's saddle behind K1, and into its rear terminal
    g3, n3 = _hold(L, "WAG-3", k), _hold(L, "RR-N3", k1)
    a1 = _sec(k1, [*_shelf(L, k1, 1, 3, k), *_link(g3, X, n3, X, STOCK[k1].bend, CLEAR_WINDOW), n3])
    return [[_into(L, trunk, en["reset block"], INTO_BAY), trunk, *_from_west(L, k1, "N3", 1, k)],
            [a1, _from(L, a1, en["k1 north"], Y)]]


W8_BEAM_X = -P.NOTCH_XBEAM_X - 5.9    # where the rocker pair crosses the X beam: beside the line bridge TB-RL-Sa's runs take
W8_ON = 10.0                          # ... and how far before the front-left bay's wall it is on that line


def _w8(L) -> list[list[Section]]:
    """The rocker's pair: with the runs for X1 to the rear-right bay's wall, but down only to the
    saddle south of the jack, level with its lugs. Its two cores part on the slant in onto
    that saddle: the jack's on one forming bend into its lug, as the inlet's own cores leave
    theirs; F2's on past the jack to the saddle north of it and down onto the shelf with them."""
    en = ends(L)
    k, k1 = "2x0.75", "1x0.75"
    d, r = STOCK[k].d, STOCK[k].bend
    w1, w2 = _hold(L, "FL-W1", k), _hold(L, "FL-W2", k)
    zn = _notch_level(d)
    y_wall = PL.IN_SEAM + AIR + d / 2                          # against the rear-left bay's wall, above its saddles
    south = (W8_BEAM_X, -PL.IN_SEAM - 1.0, zn)                 # on the crossing's line before it passes TB-FL-a's runs
    (*fall, level, on, j2), bundle = _lane_to_wall(L, k1, "RR-J2")           # on a single core's line: each has its own
    part = _mul(_add(level, on), 0.5)                                         # place on the bar
    trunk = _sec(k, [w1, *_link(w1, Y, w2, Y, r), w2, *_link(w2, Y, south, Y, r, CLEAR, W8_ON), (W8_BEAM_X, y_wall, zn),
                     *_link((W8_BEAM_X + r, y_wall, zn), X, LANE, X, r, 0.5, 0.0), LANE], ([*fall, level, part], bundle))
    plus = _sec(k1, ([part, on, j2], bundle))
    on_shelf = _sec(k1, ([part, on, j2], bundle), [*_wall_to_shelf(L, k1), *_shelf(L, k1, 2, 3)])
    n2, p1 = _hold(L, "RR-N2", k1), _hold(L, "RR-P1", k1)
    to_f2 = _sec(k1, [on_shelf.end, *_link(on_shelf.end, X, n2, X, STOCK[k1].bend, CLEAR_WINDOW), n2,
                      (p1[0], n2[1], n2[2]), p1])                     # a quarter turn south onto P1
    return [[_into(L, trunk, en["rocker tabs"], INTO_BAY, k1), trunk, plus, _from(L, plus, en["inlet cups"], NX)],
            [_into(L, trunk, en["rocker tabs"], INTO_BAY, k1)],
            [on_shelf, to_f2, _from(L, to_f2, en["f2 north"], Y)]]


def _signal_lane(L, row: str) -> list[str]:
    """The floor saddles of the lane nearer the driver, west to east, as far as the one in front
    of its signal terminals with its terminal row `row`: the lane's first, or, with the signal
    block at the east end, that and the next."""
    lane = sorted({_driver(r, "signal") for r in ROWS}, key=lambda n: stations(L)[n].at[0])
    return lane[:lane.index(_driver(row, "signal")) + 1]


def _power_lane(L, row: str) -> list[str]:
    """The floor saddles of the lane further from the driver, east to west, from the first the
    supply from the inrush resistor comes onto to the one east of the power block with its
    terminal row `row`."""
    lane = sorted({n for r in ROWS for side, n in CON.TB6600_STATIONS[r].items() if side.startswith("power")},
                  key=lambda n: -stations(L)[n].at[0])
    lane = lane[lane.index(_driver(DRAWN_ROW, "power east")):]
    return lane[:lane.index(_driver(row, "power east")) + 1]


# The driver's 0 V and the sense pair come down the bay's corner off bridge TB-RR-W2. With the signal block west they
# come onto the floor by the signal block's saddle and go on to the saddle west of the power block. With it east the
# power block stands nearer that corner than a cable coming down it can come onto a saddle west of the block along
# the saddle's bar, on its least bend; and it is within a formed end of the bridge: they are formed off it.
ZERO_V_ON_FLOOR = {"signal west": True, "signal east": False}


def _w10(L, row: str = DRAWN_ROW) -> list[list[Section]]:
    """The drive's step, direction and enable: from the bridge beside J21 north along the
    rear-left bay's spoke-side wall over the two signal cables on RL-Q's fin, over the spoke at
    y 140 with the motor-power sense pair, south along the rear-right bay's spoke-side wall at
    the bridges' height, down the bay's corner onto the lane of floor saddles nearer the driver
    and east along it to the saddle in front of the driver's signal terminals."""
    en = ends(L, row=row)
    k = "6x0.25"
    lane = [_hold(L, n, k) for n in _signal_lane(L, row)]
    w5, w2 = _hold(L, "TB-RR-W5", k), _hold(L, "TB-RR-W2", k)
    trunk = _sec(k, [*_e_wall(L, k, "TB-RL-E2", "TB-RL-E5"), *_through_notches(L, k, "TB-RL-E5", "TB-RR-W5"), w5, w2,
                     *_link(w2, NY, lane[0], X, STOCK[k].bend), *lane])
    return [[_into(L, trunk, en["J21"], Z), trunk, _from(L, trunk, en["tb6600 signal"], NY)]]


# --- 24 V ------------------------------------------------------------------------------------
def _to_power_west(L, k: str, row: str) -> list[Vec]:
    """Corners from bridge TB-RR-W2, heading south, to where the driver's 0 V and the sense pair
    end their tied way: on the saddle west of the power block, by the signal block's, or on the
    bridge itself (ZERO_V_ON_FLOOR)."""
    w2 = _hold(L, "TB-RR-W2", k)
    if not ZERO_V_ON_FLOOR[row]:
        return [w2]
    r = STOCK[k].bend
    f1, f2 = (_hold(L, _driver(row, n), k) for n in ("signal", "power west"))
    return [w2, *_link(w2, NY, f1, X, r), f1, *_link(f1, X, f2, X, r), f2]


def _w11a(L, row: str = DRAWN_ROW) -> list[list[Section]]:
    """24 V in: three cores from the jack's lugs, each on one forming bend onto a saddle on the
    spoke-side wall beside it. The + core and X1's 0 V north through RR-J1, down past the Wago
    holder's end onto its shelf and east: the + core on to the rear wall's saddle by the fuses
    and into F1, the 0 V into its Wago. The driver's 0 V south through RR-J2, up to the bridge
    by the y 40 notch, and down the bay's corner to the driver's power block (_to_power_west)."""
    en = ends(L, row=row)
    k = "1x0.75"
    r = STOCK[k].bend
    cups = en["inlet cups"]
    j1, j2, g1, n2, w2 = (_hold(L, n, k) for n in ("RR-J1", "RR-J2", "WAG-1", "RR-N2", "TB-RR-W2"))
    down = [j1, *_link(j1, Y, g1, X, r, CLEAR, CLEAR_WINDOW), g1]
    shelf = _shelf(L, k, 1, 3)
    plus = _sec(k, [*down, *shelf[1:], *_link(shelf[-1], X, n2, X, r, CLEAR_WINDOW), n2])
    gnd = _sec(k, [j2, *_climb((j2[0], j2[1] - CLEAR, j2[2]), NY, w2[2] - j2[2], r), *_to_power_west(L, k, row)])
    zero = _sec(k, down)
    return [[_into(L, plus, cups, NX), plus, _from(L, plus, en["f1 north"], Y)],
            [_into(L, zero, cups, NX), zero, *_from_west(L, k, "0V c", 1, k)],
            [_into(L, gnd, cups, NX), gnd, _from(L, gnd, en["tb6600 power"], NY)]]


def _w11b(L, row: str = DRAWN_ROW) -> list[list[Section]]:
    """The motor branch: F1 to K1 by the outer wall's saddle, K1 to the resistor by the floor
    saddle under it, and from the resistor west along the lane of floor saddles further from the
    driver to the one east of its power block (_power_lane)."""
    en = ends(L, row=row)
    k = "1x0.75"
    r = STOCK[k].bend
    e1, f6 = (_hold(L, n, k) for n in ("RR-E1", "RR-F6"))
    lane = [_hold(L, n, k) for n in _power_lane(L, row)]
    west = en["resistor west"]
    on = _sec(k, [west, *_link(west, NX, lane[0], NX, r, 1.0), *lane])
    return [[_rev(_form(L, k, e1, Y, en["f1 south"], NY)), _form(L, k, e1, NY, en["k1 south"], NY)],
            [_rev(_form(L, k, f6, Y, en["k1 south"], NY)), _form(L, k, f6, NY, en["resistor east"], X)],
            [on, _from(L, on, en["tb6600 power"], NY)]]


def _over_rail(L, k: str, x: float) -> list[Vec]:
    """Corners along the aisle between the TB6600 and K1, south to north at x: from the floor
    saddles' height up onto the DIN rail, over the head of its screw, to the rail's far edge."""
    d, r = STOCK[k].d, STOCK[k].bend
    bb = VC.din_rail().bounding_box()
    zf = _hold(L, "RR-F8", k)[2]
    z1 = VC.RAIL_TOP + d / 2 + AIR
    z2 = z1 + P.HEAD_H["M3"] + P.DIN_SCREW_STACK
    up1 = _climb((0.0, 0.0, zf), Y, z1 - zf, r)
    up2 = _climb((0.0, 0.0, z1), Y, z2 - z1, r)
    run1, run2 = up1[1][1], up2[1][1]
    y1, flat = bb.min.Y - 0.5, 0.6 * r
    return [(x, y1 - run1, zf), (x, y1, z1), (x, y1 + flat, z1), (x, y1 + flat + run2, z2), (x, bb.max.Y + 1.0, z2)]


def _aisle_to_shelf(L, k: str) -> list[Vec]:
    """Corners from floor saddle RR-F8 north along the aisle, over the DIN rail, up past the end
    of the Wago holder and west onto its shelf, ending on its third tie."""
    r = STOCK[k].bend
    f8, g3 = _hold(L, "RR-F8", k), _hold(L, "WAG-3", k)
    rail = _over_rail(L, k, f8[0])
    x, y, z = rail[-1]
    up = _climb((x, y + 0.6 * r, z), Y, g3[2] - z, r, 45)      # past the Wagos' ends, up to the shelf's height
    return [f8, *rail, *up, (x, g3[1], g3[2]), g3]


def _w11c(L) -> list[list[Section]]:
    """Single cores in the rear-right bay: F2 to X1's SW, K1 21 to N3, K1 A2 to 0 V, and the
    three links between X1's Wagos, tied along the holder's shelf."""
    en = ends(L)
    k = "1x0.34"
    r = STOCK[k].bend
    e1, f8, n3, g3 = (_hold(L, n, k) for n in ("RR-E1", "RR-F8", "RR-N3", "WAG-3"))
    aisle = _aisle_to_shelf(L, k)
    sw = _sec(k, [e1, *_link(e1, NY, f8, Y, r), *aisle])
    hold = _sec(k, aisle)
    g2 = _hold(L, "WAG-2", k)                                  # the drop from RR-N3 is too long for the third tie
    a2 = _sec(k, [n3, *_link(n3, NX, g2, NX, r, CLEAR, CLEAR_WINDOW), *_shelf(L, k, 2, 1)])
    out = [[_into(L, sw, en["f2 south"], NY), sw, *_from_east(L, k, "SW a", 2, k)],
           [_into(L, hold, en["k1 south"], NY), hold, *_from_east(L, k, "N3", 2, k)],
           [_into(L, a2, en["k1 north"], Y), a2, _x1(L, k, a2.end, NX, "0V a", 2)]]
    for a, pa, b, pb in (("SW a", 1, "SW b", 0), ("0V a", 1, "0V c", 0), ("0V a", 0, "0V b", 0)):   # the links, west to east
        pts = _shelf(L, k, _column(a) + 1, _column(b))
        along = [_sec(k, pts)] if len(pts) > 1 else []
        out.append([_rev(_x1(L, k, pts[0], NX, a, pa)), *along, _x1(L, k, pts[-1], X, b, pb)])
    return out


def _x1_to_lane(L, k: str) -> tuple[list[Vec], tuple[list[Vec], float]]:
    """The pieces of a feed that leaves X1 for the rear-left bay: from the shelf's first tie
    west and up past the holder's end to RR-J1 and past the jack to RR-J2, and south along the
    wall and west through the y 40 notches on the lane (with the radius that piece is rounded
    at)."""
    corners, r = _lane_to_wall(L, k)
    return _wall_to_shelf(L, k)[::-1], (corners[::-1], r)


def _feed_cores(L, k1: str, like: str, port: int) -> tuple[list[Section], list[Section]]:
    """The two cores of a feed from X1 (SW b and 0 V b, each from `port`) to the shelf's first
    tie: the SW core from its Wago beside that tie, the 0 V core from the far column along
    the shelf."""
    g1 = _hold(L, "WAG-1", like)
    sw = [_rev(_x1(L, k1, g1, X, "SW b", port))]
    pts = _shelf(L, k1, 3, 1, like)
    gnd = [_rev(_x1(L, k1, pts[0], X, "0V b", port)), _sec(k1, pts)]
    return gnd, sw


def _w11d(L) -> list[list[Section]]:
    en = ends(L)
    k, k1 = "2x0.34", "1x0.34"
    gnd, sw = _feed_cores(L, k1, k, 1)
    trunk = _sec(k, *_x1_to_lane(L, k), _lane_to_s1(L, k))
    return [[*gnd, trunk, _from(L, trunk, en["J2"], Z)], sw]


def _w11e(L) -> list[list[Section]]:
    en = ends(L)
    k, k1 = "2x0.34", "1x0.34"
    d, r = STOCK[k].d, STOCK[k].bend
    gnd, sw = _feed_cores(L, k1, k, 2)
    lane = LANE
    e3 = _e_wall(L, k, "RL-E3", "TB-RL-E6")
    x = e3[0][0]
    _, edge, top = _on_rlq(L)
    over = top + d / 2 + AIR                                                   # over the cord at its largest on the fin
    y_n = edge + d / 2 + RLQ_PAST
    shelf, (bundle, radius) = _x1_to_lane(L, k)
    parts = (0.0, lane[1], lane[2])                            # it is on the bundle's line as far as the middle of the spoke
    y_a = SPOKE_LANE + r                                                       # down to the fin's far side, still
    for _ in range(8):                                                         # over the cables on it
        y_a = SPOKE_LANE + r + r * math.tan(math.atan2(lane[2] - over, y_n - y_a) / 2) + 0.1
    north = [parts, (x, SPOKE_LANE, lane[2]), (x, y_a, lane[2]), *_climb((x, y_n, over), Y, e3[0][2] - over, r, STEEPEST)]
    trunk = _sec(k, shelf, ([*bundle[:-1], parts], radius), [*north, *e3, *_rear_wall(L, k, "TB-RL-E6", "RL-N4")[1:]])
    return [[*gnd, trunk, _from(L, trunk, en["dcdc 5v pins"], Z)], sw]


def _w11f(L, row: str = DRAWN_ROW) -> list[list[Section]]:
    """The motor-power sense pair: from the driver's power block as its 0 V comes to it
    (_to_power_west, walked back), north along the rear-right bay's spoke-side wall and over the
    spoke at y 140 to the bridge beside J17."""
    en = ends(L, row=row)
    k = "2x0.25"
    w5, e5 = _hold(L, "TB-RR-W5", k), _hold(L, "TB-RL-E5", k)
    trunk = _sec(k, [*_to_power_west(L, k, row)[::-1], w5, *_through_notches(L, k, "TB-RR-W5", "TB-RL-E5"), e5])
    return [[_into(L, trunk, en["tb6600 power"], NY), trunk, _from(L, trunk, en["J17"], Z)]]


def _w11g(L) -> list[list[Section]]:
    en = ends(L)
    k, k2 = "4x0.25", "2x0.25"
    trunk = _sec(k, [*_rear_wall(L, k, "RL-N4", "TB-RL-E6"), *_e_wall(L, k, "TB-RL-E6", "TB-RL-E5")[1:],
                     *_e_wall(L, k, "TB-RL-E5", "TB-RL-E2")[1:]])
    return [[_into(L, trunk, en["dcdc 5v pins"], Z), trunk, _from(L, trunk, en["J25"], Z, k2)],
            [_from(L, trunk, en["J21"], Z, k2)]]


def _w11h(L) -> list[list[Section]]:
    """The loop links on the Edge: a core from each of J5, J6 and J7 and two from J8 join along
    the rear wall and go round the corner to the bridge beside J13..J16."""
    en = ends(L)
    k, k1 = "5x0.25", "1x0.25"
    first = _sec(k1, _rear_wall(L, k1, "RL-N3", "RL-N1", k))
    trunk = _sec(k, [*_rear_wall(L, k, "RL-N1", "TB-RL-E6"), *_e_wall(L, k, "TB-RL-E6", "TB-RL-E5")[1:]])
    n2, n1 = _hold(L, "RL-N2", k), _hold(L, "RL-N1", k)
    on = _sec(k1, _e_wall(L, k1, "TB-RL-E5", "RL-E3", k))       # J16 is nearer the next saddle south
    return [[_into(L, first, en["J5"], Z), first, trunk, _from(L, trunk, en["J13"], Z, k1)],
            [_rev(_form(L, k1, n2, NX, en["J6"], Z))], [_rev(_form(L, k1, n1, NX, en["J7"], Z))],
            [_rev(_form(L, "2x0.25", n1, NX, en["J8"], Z))],
            [on, _from(L, on, en["J16"], Z)], [_from(L, trunk, en["J15"], Z, k1)], [_from(L, trunk, en["J14"], Z, "2x0.25")]]


def _w12b(L) -> list[list[Section]]:
    """CTRL: from the CP2102N Friend's pads at the usb_block's +X end, a formed end onto the
    bridge beside J13..J16 on the spoke-side wall, north round the bay's corner onto the rear
    wall's first saddle, then across the bay past the block's north face and under its arm,
    down onto the post north of J4 heading north, and back under into J4."""
    en = ends(L)
    k = "4x0.25"
    n1, p2 = _hold(L, "RL-N1", k), _hold(L, "RL-P2", k)
    wall = [*_e_wall(L, k, "TB-RL-E5", "TB-RL-E6"), *_rear_wall(L, k, "TB-RL-E6", "RL-N1")[1:]]
    trunk = _sec(k, [*wall, *_link(n1, NX, p2, Y, STOCK[k].bend, CLEAR, CLEAR), p2])
    pads = _add(en["ctrl pads"], (0.0, 0.0, STOCK[k].core / 2 + LAY))            # the cores lie on the pads
    out_of_block = CON.usb_block_box()[1] - pads[0]
    return [[_rev(_formed(k, trunk.start, _neg(trunk.heading(0)), pads, X, CLEAR, off=Z, out_clear=out_of_block)), trunk,
             _from(L, trunk, en["J4"], Z, arch=True)]]


def _w12d(L) -> list[list[Section]]:
    """PROG: the jumper ribbon from the Prop Plug's socket at the usb_block's +X end, a formed
    end onto the bridge beside J13..J16, south along the spoke-side wall over the two signal
    cables on RL-Q's fin to the bridge beside J21, down across the bay's corner onto the saddle
    between J9 and J19, and back under it into J1."""
    en = ends(L)
    k = "ribbon"
    r = STOCK[k].bend
    s1 = _hold(L, "RL-S1", k)
    wall = _e_wall(L, k, "TB-RL-E5", "TB-RL-E2")
    trunk = _sec(k, [*wall, *_link(wall[-1], NY, s1, NX, r, CLEAR), s1])
    plug = en["prop plug"]
    socket = _rev(_formed(k, trunk.start, _neg(trunk.heading(0)), plug, X, CLEAR, off=Z,
                          out_clear=CON.usb_block_box()[1] - plug[0]))
    # J1 is behind the saddle: back under it, as the force cable's cores go to J9, clear of the feed's
    # cores that turn the other way into J2
    return [[socket, trunk, _from(L, trunk, en["J1"], Z, arch=True)]]


def _w13(L) -> list[list[Section]]:
    """Frame bond: from the saddle beside the lug east along the rear-left bay's wall, low, through
    the saddle between J9 and J19, up across the bay's corner to the lane, and on to X1 as the
    switch leads go."""
    en = ends(L)
    k = "1x0.75"
    s2 = _hold(L, "RL-S2", k)
    trunk = _sec(k, [s2, *_lane_to_s1(L, k)[::-1]], _lane_to_wall(L, k), [*_wall_to_shelf(L, k), *_shelf(L, k, 2, 2)])
    return [[_into(L, trunk, en["bond lug"], Z), trunk, _x1(L, k, trunk.end, X, "0V c", 2)]]


def _w14(port: str, k: str):
    def route(L, largest: bool = False) -> list[list[Section]]:
        """Plugged in along the rear wall inside its bay, one turn toward the wall, tied on the
        mouth saddle and out through its mouth: drawn a little past the rear face (the console's
        port lay)."""
        p = CON.ports()[port]
        return [[_sec(_size(k, largest), (p.corners(), p.bend))]]
    return route


# =====================================================================================
# Terminations
# =====================================================================================
# The housing on each board connector a run is crimped into, by its sourcing record. The Edge v0.3 board's headers
# (MaD_Edge.kicad_pcb): J4 and J9 Micro-Fit 2 x 3, J5..J8 2 x 2 (43045-0415), J13..J17 1 x 3 (43650-0321), J20 and J21
# 2 x 5, J2 a Molex SL 70553, J1 and J25 2.54 mm pin headers; the DS2 Addon's J1 and J2 2.54 mm pin headers.
HOUSING = {"Edge J1": "dupont_1x4", "Edge J2": "sl_housing", "Edge J4": "microfit_6", "Edge J9": "microfit_6",
           **{f"Edge J{n}": "microfit_4" for n in (5, 6, 7, 8)}, **{f"Edge J{n}": "microfit_1x3" for n in range(13, 18)},
           "Edge J20": "microfit_10", "Edge J21": "microfit_10", "Edge J25": "dupont_1x3",
           "DS2 Addon J1": "dupont_1x5", "DS2 Addon J2": "dupont_1x4"}
WAYS = {"microfit_4": 4, "microfit_6": 6, "microfit_10": 10, "microfit_1x3": 3, "sl_housing": 2, "dupont_1x3": 3,
        "dupont_1x4": 4, "dupont_1x5": 5}                       # each housing's ways
CONTACT = {"sl_housing": "sl_contact", "dupont_1x3": "dupont_contact", "dupont_1x4": "dupont_contact",
           "dupont_1x5": "dupont_contact"}     # the crimp contact an SL or a 2.54 mm housing takes
# A Micro-Fit housing's contact goes by the core crimped into it: the 24 AWG hook-up wire, or a cable's own thinner
# cores (the force cable's 28 AWG, the encoder cord's). Each by its sourcing record, and as the harness table names it.
MICROFIT_CONTACT = {**{k: "microfit_female_20_24" for k, w in STOCK.items() if w.copper == (0.25,)},
                    "signal": "microfit_female_26_30", "encoder": "microfit_female_26_30"}
MICROFIT_NAMED = {"microfit_female_20_24": "Molex 43030-0007 (20-24 AWG)",
                  "microfit_female_26_30": "Molex 43030-0010 (26-30 AWG)"}
# The four colours the 0.25 mm2 hook-up wire is bought in, one 25 ft length of each. A run's cores are told apart by
# them: white is a sense line and red its 5 V on the limit and E-stop pairs, green and black are the relay chain's
# pairs; a pair twisted in a run of several has a colour pairing no other pair in the run has. The runs spread their
# cores over the four so that no colour's length runs out (colour_lengths).
COLOURS = ("black", "green", "red", "white")
COLOURED = "0.25 mm2 hook-up wire"
BOND = "green/yellow"            # the frame bond's core: the protective bonding conductor's colour (IEC 60204-1, NFPA 79)
FERRULE = {0.25: "ferrule_025", 0.34: "ferrule_034", 0.75: "ferrule_075"}    # DIN 46228-4, by the core's copper (mm2)
FITTINGS = ("ferrule", "quick_connect", "butt_splice", "ring_terminal")      # what a core end is fitted with


@dataclass(frozen=True)
class Crimp:
    """A run's cores crimped into the housing on board connector `ref` ('Edge J21', 'DS2 Addon
    J2'), one contact in each of `ways` ('.n' for an Edge pin; the DS2 Addon's and Edge J1's by
    signal or way)."""
    ref: str
    ways: tuple[str, ...]


@dataclass(frozen=True)
class Fit:
    """`n` of a run's core ends fitted with `kind` (FITTINGS): a ferrule on each core end in a
    screw terminal, sized by the core's copper (every size its stock may come in); a 4.8 mm
    quick-connect receptacle, a butt splice or a ring lug, each its own sourcing record."""
    kind: str
    n: int


# =====================================================================================
# The runs
# =====================================================================================
@dataclass(frozen=True)
class Run:
    """One cable of the harness. `ties` are the stations that hold it, in order from `src`;
    `route(L)` gives its chains of sections: the first runs from src to dst, any others are
    cores that leave it at a tie for a second terminal. `kind` sorts it for requirement 67:
    'signal' (load cell, force, encoder), 'motor' (the motor run and the 24 V motor branch),
    'logic' or 'outside'. `spare` is cut length beyond the modelled centre line (a piece that
    is not drawn). A run to the driver is laid for each row of its terminals (ROWS):
    `rows` gives its ties for each row but the drawn one, and its route takes the row.
    `crimps` and `fits` are its ends' terminations, as `connectors` names them: the board
    housings its cores are crimped into, and what the rest of its core ends are fitted with. A
    soldered end, a Wago lever and a device's own plug take neither. `colours` is each core's
    colour, in the order `dst` names the cores' terminals, for a run cut from the four-colour
    hook-up wire, and the frame bond's BOND."""
    id: str
    name: str
    src: str
    dst: str
    connectors: str
    wire: str
    ties: tuple[str, ...]
    route: object
    kind: str = "logic"
    way: str = ""
    spare: float = 0.0
    shield: str = ""
    rows: dict[str, tuple[str, ...]] = field(default_factory=dict)
    crimps: tuple[Crimp, ...] = ()
    fits: tuple[Fit, ...] = ()
    colours: tuple[str, ...] = ()

    @property
    def part(self) -> str:
        return f"cable_{self.id.lower()}"

    def tied(self, row: str = DRAWN_ROW) -> tuple[str, ...]:
        """The stations that hold it with the driver's terminal row `row`."""
        return self.rows.get(row, self.ties)


_X1 = "junction X1 (Wago 221-413)"
K1_STRIP = 10.0               # Finder 38 series datasheet, terminals of the 38.52: "Wire strip length mm 10"
# The link from K1's contact 24 to its coil's A1, which holds K1 in: along the relay's side from the terminals at one
# end to those at the other, as long as the highest terminal at each end needs, a formed half turn into each.
K1_LINK = (P.K1_SIZE[1] + P.DIN_TERMINAL_Z[1] - P.DIN_TERMINAL_Z[0] + 2 * math.pi * FORM * P.HOOKUP_D[0.34]
           + 2 * K1_STRIP)
_MOTOR_SHIFT = abs(sum(VC.tb6600_terminal_x(ROWS[0])["motor"]) - sum(VC.tb6600_terminal_x(ROWS[1])["motor"])) / 2
_TO_J2 = ("up across the rear-left bay's corner to the y 40 notches, over the spoke at their back just under the lid, "
          "over the two signal cables, north along the rear-right bay's wall over the driver, "
          "down to the jack's height and in onto the saddle south of the jack")
_TO_X1 = _TO_J2 + (", past the jack through the saddle north of it, east and down past the Wago holder's end onto its "
                   "shelf")
RUNS: tuple[Run, ...] = (
    Run("W1", "Motor phases", "the motor's own lead, in the JST PH 6-way socket under its rear end", "TB6600 A+ (black), A- (green), B+ (red), B- (blue)",
        "the lead's JST PH 6-way plug at the motor (its far-end plug cut off); ferrules at the driver. The colours are the "
        "maker's drawing's: each coil's pair reads about 1.65 ohm on a meter, and nothing from one pair to the other", "motor",
        ("MOTOR-ARM", "TB-RR-Sa", "RR-S1"), _w1, "motor",
        "the motor's own 500 mm lead, used as it comes and trimmed at the driver: out of its plug under the motor's rear "
        "end, back to the lead arm, down through the grommet in the right-rear lid's slot "
        "under the turret, east on the X beam under the lid, in through the rear-right notch onto its bridge, west along the "
        "wall at its height to over the upright saddle just east of the driver's motor block, down through it, and each "
        "lead across to its terminal. With the driver's signal block at the east end its motor block is "
        f"{_MOTOR_SHIFT:g} mm further west: the lead goes on along the wall over the first upright saddle to the second",
        rows={"signal east": ("MOTOR-ARM", "TB-RR-Sa", "RR-S2")}, fits=(Fit("ferrule", 4),)),
    Run("W2", "Encoder", "encoder's cable gland", "Edge J20 (A .1, B .3, 0 V .5), J25.2 (+V)",
        "the encoder's own cord, uncut; Micro-Fit 2x5 receptacle at J20, 2.54 mm 1x3 housing at J25", "encoder",
        (ENC_GLAND, "ENC-FINGER", PL.RLQ), _w2, "signal",
        "the encoder's own cord, used as it comes and trimmed at the Edge: held by the encoder's own rigid gland, which "
        f"is set {P.ENC_OUTLET_CLOCK:g} degrees up toward the pod's rear-top corner (the cord's lay is sized for the gland "
        f"set within {D.ENC_CLOCK_TOL:g} degrees of that, {ENC_CLOCKS[0]:g} to {ENC_CLOCKS[1]:g}, wherever along the "
        "body its maker put the gland), bending from the gland's tip, kept there by a tie round the rung it passes of the "
        "ladder in the encoder plate's finger, through that corner, along under the pod's roof, down at 62 degrees "
        "beside the column and out through the pod's rear notch, round the column's rear "
        "edge inside the cable cover, down the back slot under its strip, forward in the cavity to lie in front of the "
        "force cable, out of the mouth on it under the hood, diving with it under the rear lids, over the rear bracket's "
        "cut leg and its screw and under the runs that cross the spoke, through the rear-left wall's low notch onto the fin RL-Q on the force cable, where the "
        "jacket ends; the cores go on over the force cable and straight down into J20 and J25",
        shield="drain to J20.6 only; cut back and sleeved at the encoder's gland",
        crimps=(Crimp("Edge J20", (".1", ".3", ".5", ".6")), Crimp("Edge J25", (".2",)))),
    Run("W3", "Load cell leads", "load cell's potted lead exit, at its fixed end", "DS2 Addon J2 (VDDA .1 red, VSS .2 black, A0 .3 green, A1 .4 white)",
        "the cell's own leads, trimmed at J2; 2.54 mm 1x4 crimp housing", "cell",
        ("SAD-C", "DS2-J2"), _w3, "signal",
        "forward beside the cell's sleeve inside the saddle, across the lead clamp, up behind the saddle's +X cheek to the "
        "tie on the carrier's front wall, over and down into J2",
        crimps=(Crimp("DS2 Addon J2", ("VDDA", "VSS", "A0", "A1")),)),
    Run("W4", "Force link", "DS2 Addon J1 (3V3 .1, GND .2, RX .3, TX .4)",
        "Edge J9 (IFG_5V .1 from 3V3, RX .2 from TX, TX .4 from RX, GND .5)",
        "2.54 mm 1x5 crimp housing; Micro-Fit 2x3 receptacle 43025-0600. RX and TX cross. Cores: red J1.1 to J9.1, black "
        "J1.2 to J9.5, yellow J1.3 to J9.4, green J1.4 to J9.2; brown and orange cut back. J9.1 carries 5 V, inside the "
        "ADS122U04's 2.3 to 5.5 V digital supply", "signal",
        ("DS2-J1", "DS2-S", "DS2-R", "TP-T", PL.RLQ, "RL-S1"), _w4, "signal",
        "along the carrier's fin, over the arm's rear end, down inside the cable cover past the tie on the top plate's tab, "
        "down the back slot under its -X hook, round behind the encoder's cord and down the back of the cavity, out of the "
        "mouth under the cord, diving with it under the rear lids onto RL-Q, then an S across the rear-left bay to the "
        "saddle between J9 and J19; the cores turn back under that saddle into J9",
        shield="drain to J9.6 only; cut back and sleeved at the DS2 Addon",
        crimps=(Crimp("DS2 Addon J1", ("3V3", "GND", "RX", "TX")), Crimp("Edge J9", (".1", ".2", ".4", ".5", ".6")))),
    Run("W5a", "Lower ESD switch", "Omron SS-01GL2 C and NC tabs", f"{_X1}: N3, N2",
        "soldered and heat-shrunk; Wago levers", SWITCH_LEAD,
        ("ES-ESD-LO", "TB-RL-Sa", "RR-J2", "RR-J1", "WAG-1", "WAG-2", "WAG-3"), _w5("esd_lo"), "logic",
        "round the hood onto the bracket's saddle, straight in behind the slot's hooks inside the bracket, up the front "
        "lane, one turn, down the rear lane, out through the mouth over the corner bracket's leg and down the left-rear "
        "lid's cut-out, west on the top ballast, in through the rear-left notch onto its bridge, east along the wall, "
        + _TO_X1, colours=("green", "black")),
    Run("W5b", "Lower soft limit switch", "Omron SS-01GL2 C and NC tabs", "Edge J15.2 (sense), J7.1 (5V_IO)",
        "soldered and heat-shrunk; Micro-Fit 1x3 receptacle 43645-0300 at J15 (pin 3 empty), 2x2 receptacle 43025-0400 "
        "at J7 (W11h's housing)", SWITCH_LEAD,
        ("ES-SOFT-LO", "TB-RL-Sa", "TB-RL-E2", "RL-E3", "TB-RL-E5", "TB-RL-E6", "RL-N1"), _w5("soft_lo"), "logic",
        "as W5a to the rear-left bay, round its corner, north along the spoke-side wall over the two signal cables to the "
        "saddle beside J13..J16; the 5V_IO core on round the next corner to the saddle beside J7 on the rear wall",
        crimps=(Crimp("Edge J15", (".2",)), Crimp("Edge J7", (".1",))), colours=("white", "red")),
    Run("W5c", "Upper soft limit switch", "Omron SS-01GL2 C and NC tabs", "Edge J16.2 (sense), J6.1 (5V_IO)",
        "soldered and heat-shrunk; Micro-Fit 1x3 receptacle 43645-0300 at J16 (pin 3 empty), 2x2 receptacle 43025-0400 "
        "at J6 (W11h's housing)", SWITCH_LEAD,
        ("ES-SOFT-HI", "TB-RL-Sa", "TB-RL-E2", "RL-E3", "TB-RL-E5", "TB-RL-E6", "RL-N1", "RL-N2"), _w5("soft_hi"), "logic",
        "down the slot's rear lane with a fold under the upper brackets, then as W5b; its 5V_IO core to the saddle beside J6",
        crimps=(Crimp("Edge J16", (".2",)), Crimp("Edge J6", (".1",))), colours=("white", "red")),
    Run("W5d", "Upper ESD switch", "Omron SS-01GL2 C and NC tabs", f"{_X1}: N1, N2",
        "soldered and heat-shrunk; Wago levers", SWITCH_LEAD,
        ("ES-ESD-HI", "TB-RL-Sa", "RR-J2", "RR-J1", "WAG-1", "WAG-2", "WAG-3"), _w5("esd_hi"), "logic",
        "down the slot with a fold under the upper brackets and a crossing to the rear lane, then as W5a",
        colours=("green", "black")),
    Run("W6a", "E-stop NC (relay chain)", "E-stop's NC contact block", f"{_X1}: SW, N1",
        "screw terminals with ferrules; Wago levers", "2x0.25",
        ("FR-F1", "FR-F2", "TB-FR-a", "TB-RR-Sa", "RR-S3", "TB-RR-W2", "RR-J2", "RR-J1", "WAG-1"), _w6("nc"), "logic",
        "floor saddles behind the E-stop and by the notch, over the X beam, west along the rear-right bay's wall, north "
        "along its spoke-side wall at the bridges' height over the driver, down onto the saddle south of the jack and "
        "past the jack through the saddle north of it; the SW core from there into X1, the N1 core on east and down "
        "past the Wago holder's end onto its shelf",
        fits=(Fit("ferrule", 2),), colours=("green", "black")),
    Run("W6b", "E-stop NO (firmware sense)", "E-stop's NO contact block", "Edge J13.2 (sense), J5.1 (5V_IO)",
        "screw terminals with ferrules; Micro-Fit 1x3 receptacle 43645-0300 at J13 (pin 3 empty), 2x2 receptacle "
        "43025-0400 at J5 (W11h's housing)", "2x0.25",
        ("FR-F1", "FR-F2", "TB-FR-a", "TB-RR-Sa", "RR-S3", "TB-RR-W2", "TB-RR-W5", "TB-RL-E5", "RL-N1", "RL-N2", "RL-N3"),
        _w6("no"), "logic",
        "with W6a to the rear-right bay's spoke-side wall, on north at the bridges' height, over the spoke at y 140; the "
        "sense core down to the bridge beside J13, the 5V_IO core on from the notch along the rear wall to the saddle "
        "beside J5",
        crimps=(Crimp("Edge J13", (".2",)), Crimp("Edge J5", (".1",))), fits=(Fit("ferrule", 2),),
        colours=("white", "red")),
    Run("W7", "RESET (NO)", "RESET's contact block", f"{_X1}: N3; K1 A1",
        "screw terminals with ferrules; a Wago lever, and K1's screw terminal with a ferrule", "2x0.25",
        ("FL-F1", "FL-F2", "TB-FL-a", "TB-RL-Sa", "RR-J2", "RR-J1", "WAG-1", "WAG-2", "WAG-3", "RR-N3"), _w7, "logic",
        "floor saddles behind RESET and by the notch, over the X beam onto the rear-left bay's bridge, east along the "
        "wall, " + _TO_X1 + "; the A1 core on along the shelf and up to the rear wall's saddle behind K1",
        fits=(Fit("ferrule", 3),), colours=("green", "black")),
    Run("W8", "Power rocker (ahead of F2)", "rocker's two 4.8 mm tabs", "the 24 V jack's + lug; F2 (rear terminal)",
        "4.8 mm receptacles; a solder lug and a ferrule", "2x0.75",
        ("FL-W1", "FL-W2", "RR-J2", "RR-J1", "WAG-1", "WAG-2", "WAG-3", "RR-N2", "RR-P1"), _w8, "logic",
        "the two saddles on the front-left bay's outer wall, across the bay up to the notch's level, over the X beam, "
        "east along the rear-left bay's wall above its saddles (too stiff to dip to the bridges under the notches), "
        + _TO_J2 + "; one core from there on one forming bend into the jack's + lug, the other on past the jack "
        "through the saddle north of it, down onto the Wago holder's shelf and along it to the rear wall's saddle by "
        "the fuses, east along the rear wall, a quarter turn south onto the post north of F2, and into F2",
        fits=(Fit("quick_connect", 2), Fit("ferrule", 1))),
    Run("W10", "Step, direction, enable", "Edge J21 (PUL+ .2, PUL- .3, DIR- .4, DIR+ .5, ENA .7, SC_5V .1)",
        "TB6600 PUL+ PUL- DIR+ DIR- ENA+ ENA-",
        "Micro-Fit 2x5 receptacle, its SC_5V core taking W11g's 5 V in a soldered splice under heat-shrink short of J21; "
        "ferrules", "6x0.25",
        ("TB-RL-E2", "RL-E3", "TB-RL-E5", "TB-RR-W5", "TB-RR-W2", "RR-F1"), _w10, "logic",
        "north along the rear-left bay's spoke-side wall over the two signal cables to the bridge beside J13..J16, over "
        "the spoke at y 140 with the motor-power sense pair, south along the rear-right bay's wall at the bridges' height "
        "and down the bay's corner onto the floor saddle in front of the driver's signal terminals. With the driver's "
        "signal block at the east end, on east along that lane through the first saddle to the second",
        rows={"signal east": ("TB-RL-E2", "RL-E3", "TB-RL-E5", "TB-RR-W5", "TB-RR-W2", "RR-F1", "RR-G1")},
        crimps=(Crimp("Edge J21", (".1", ".2", ".3", ".4", ".5", ".7")),), fits=(Fit("ferrule", 6),),
        colours=("red", "black", "green", "white", "red", "white")),
    Run("W11a", "24 V in", "the 24 V jack's lugs (pin 1 +, pin 2 0 V)", f"F1 (rear terminal); {_X1}: 0 V; TB6600 GND",
        "solder lugs under heat-shrink; ferrules; a Wago lever", "1x0.75",
        ("RR-J1", "RR-J2", "WAG-1", "WAG-2", "WAG-3", "RR-N2", "TB-RR-W2", "RR-F1", "RR-F2"), _w11a, "motor",
        "three cores, each off the jack's lugs on one forming bend onto a saddle on the spoke-side wall beside it. The + "
        "core and X1's 0 V north through the saddle north of the jack, down past the Wago holder's end onto its shelf and "
        "east: the + core on to the rear wall's saddle by the fuses and into F1, the 0 V into its Wago. The driver's 0 V "
        "south through the saddle south of the jack, up to the bridge by the y 40 notch, down the bay's corner and east "
        "along the floor saddles in front of the driver to the one west of its power block. With the driver's signal "
        "block at the east end its power block is by that corner: the 0 V is formed off the bridge into it",
        rows={"signal east": ("RR-J1", "RR-J2", "WAG-1", "WAG-2", "WAG-3", "RR-N2", "TB-RR-W2")},
        fits=(Fit("ferrule", 2),)),
    Run("W11b", "Motor branch", "F1 (front terminal)", "K1 11; K1 14 to the inrush resistor; resistor to TB6600 VCC",
        "ferrules; the resistor's leads in butt splices under heat-shrink", "1x0.75",
        ("RR-E1", "RR-F6", "RR-R", "RR-F3"), _w11b, "motor",
        "three short pieces: F1 to K1 by the saddle on the outer wall in front of the fuses; K1 to the resistor by the "
        "floor saddle under it; from the resistor (held by its own tie arch) west to the floor saddle east of the "
        "driver's power block. With the driver's signal block at the east end, on west along that lane through two "
        "more saddles to the one east of the power block there",
        rows={"signal east": ("RR-E1", "RR-F6", "RR-R", "RR-F3", "RR-F2", "RR-G3")},
        fits=(Fit("ferrule", 4), Fit("butt_splice", 2))),
    Run("W11c", "Logic wiring in the rear-right bay", "F2 (front terminal); K1 21; K1 A2", f"{_X1}: SW, N3, 0 V; X1's three links; and the link K1 24 to K1 A1",
        "ferrules; Wago levers", "1x0.34",
        ("RR-E1", "RR-F8", "RR-N3", "WAG-3", "WAG-2", "WAG-1"), _w11c, "logic",
        "seven single cores. F2 and K1 21 by the outer wall's saddle and the floor saddle in the aisle between the "
        "TB6600 and K1, north over the DIN rail, up past the end of the Wago holder and west along its shelf; K1 A2 from "
        "the rear wall's saddle behind K1 down onto the shelf; and the links SW a to SW b, 0 V a to 0 V c and 0 V a "
        "to 0 V b, each tied on the shelf between its two Wagos; "
        f"and the link from K1 24 to K1 A1, {K1_LINK:.0f} mm with a ferrule on each end, along K1's side from one end's "
        "terminals to the other's (not drawn: it is cut to reach the highest terminal and trimmed at A1, which it "
        "shares with W7's core)",
        spare=K1_LINK, fits=(Fit("ferrule", 5),)),
    Run("W11d", "24 V logic feed to the Edge", f"{_X1}: SW, 0 V", "Edge J2 (.1 SW, .2 0 V)",
        "Wago levers; Molex SL 2-way housing", "2x0.34",
        ("WAG-3", "WAG-2", "WAG-1", "RR-J1", "RR-J2", "RL-S1"), _w11d, "logic",
        "along the shelf, west and up past the Wago holder's end, south through the two saddles either side of the "
        "jack and along the spoke-side wall over the driver with the runs that come to X1, through the y 40 notches "
        "over the signal cables, down across the rear-left bay's "
        "corner to the saddle between J9 and J19",
        crimps=(Crimp("Edge J2", (".1", ".2")),)),
    Run("W11e", "24 V logic feed to the DC-DC", f"{_X1}: SW, 0 V", "the DC-DC's input pins (2 +Vin, 1 -Vin)",
        "Wago levers; soldered under heat-shrink", "2x0.34",
        ("WAG-3", "WAG-2", "WAG-1", "RR-J1", "RR-J2", "RL-E3", "TB-RL-E5", "TB-RL-E6", "RL-N1", "RL-N2", "RL-N3", "RL-N4"),
        _w11e, "logic",
        "with W11d to the y 40 notches, north along the rear-left bay's spoke-side wall over the signal cables on the fin, round "
        "the corner and west along the rear wall, up under the lid's screw boss to the saddle beside the carrier, and "
        "down onto the DC-DC's pins"),
    Run("W11f", "Motor-power sense", "TB6600 VCC (through 2.2 kohm in heat-shrink, between the ferrule and the first saddle) and GND", "Edge J17 (.2, .1)",
        "ferrules; Micro-Fit 1x3 receptacle 43645-0300 (pin 3 empty)", "2x0.25",
        ("RR-F2", "RR-F1", "TB-RR-W2", "TB-RR-W5", "TB-RL-E5"), _w11f, "logic",
        "west along the floor saddles in front of the driver, up the bay's corner to the spoke-side wall, north, over the "
        "spoke at y 140 to the bridge beside J17. With the driver's signal block at the east end, formed off the bridge "
        "in the bay's corner into the power block there, as the driver's 0 V is",
        rows={"signal east": ("TB-RR-W2", "TB-RR-W5", "TB-RL-E5")},
        crimps=(Crimp("Edge J17", (".1", ".2")),), fits=(Fit("ferrule", 2),), colours=("red", "black")),
    Run("W11g", "Drive-side 5 V and the encoder's 5 V", "the DC-DC's output pins (6 +Vout, 7 -Vout), two cores on each",
        "Edge J21.1 (through W10's SC_5V core) and .8; J25.1 and .3",
        "soldered under heat-shrink at the module; the J21 5 V core in a soldered splice under heat-shrink onto W10's "
        "SC_5V core short of J21; crimped into the J21 and J25 housings", "4x0.25",
        ("RL-N4", "RL-N3", "RL-N2", "RL-N1", "TB-RL-E6", "TB-RL-E5", "RL-E3", "TB-RL-E2"), _w11g, "logic",
        "four cores off the DC-DC's pins onto the saddle beside the carrier; east along the rear wall, round the corner, "
        "south along the spoke-side wall over the two signal cables to the bridge beside J21, where one pair goes into J21 "
        "and the other into J25",
        crimps=(Crimp("Edge J21", (".8",)), Crimp("Edge J25", (".1", ".3"))),
        colours=("red", "black", "green", "white")),
    Run("W11h", "Loop links on the Edge", "Edge J5.3, J6.3, J7.3 (GND_IO); J8.1 and .3", "Edge J13.1, J16.1, J15.1; J14.2 and .1 (door link)",
        "Micro-Fit 2x2 receptacles 43025-0400 at J5, J6, J7 (shared with W6b, W5c, W5b) and J8; 1x3 receptacles "
        "43645-0300 at J13, J16, J15 (shared with W6b, W5c, W5b) and J14 (pin 3 empty)", "5x0.25",
        ("RL-N3", "RL-N2", "RL-N1", "TB-RL-E6", "TB-RL-E5", "RL-E3"), _w11h, "logic",
        "a core from each of J5, J6 and J7 and two from J8 join along the rear wall's saddles, go round the corner to "
        "the bridge beside J13..J16; J16's core on to the next saddle south",
        crimps=(Crimp("Edge J5", (".3",)), Crimp("Edge J6", (".3",)), Crimp("Edge J7", (".3",)),
                Crimp("Edge J8", (".1", ".3")), Crimp("Edge J13", (".1",)), Crimp("Edge J15", (".1",)),
                Crimp("Edge J16", (".1",)), Crimp("Edge J14", (".1", ".2"))),
        colours=("black", "green", "white", "red", "white")),
    Run("W12b", "CTRL adapter to the Edge", "CP2102N Friend's pads (3V, RX, TX, GND)", "Edge J4 (.1 3V3, .2 TX, .3 RX, .6 GND)",
        "soldered to the pads under heat-shrink; Micro-Fit 2x3 receptacle 43025-0600", "4x0.25",
        ("TB-RL-E5", "TB-RL-E6", "RL-N1", "RL-P2"), _w12b, "logic",
        "out of the usb_block's +X end onto the bridge beside J13..J16, north round the bay's corner onto the rear wall's "
        "first saddle, across the bay past the block's north face and under its arm, onto the post north of J4 heading "
        "north, and back under into J4",
        crimps=(Crimp("Edge J4", (".1", ".2", ".3", ".6")),), colours=("red", "green", "white", "black")),
    Run("W12d", "PROG ribbon to the Edge", "Prop Plug's 4-way socket (VSS, RES, TX, RX)",
        "Edge J1 (GND .4 from VSS, RESn .3 from RES, P63 .2 from TX, P62 .1 from RX)",
        "the ribbon's male pins in the Prop Plug's socket; Harwin M20-1060400 housing with M20-1160042 contacts at J1",
        "ribbon", ("TB-RL-E5", "RL-E3", "TB-RL-E2", "RL-S1"), _w12d, "logic",
        "out of the usb_block's +X end onto the bridge beside J13..J16, south along the spoke-side wall over the two "
        "signal cables on the fin to the bridge beside J21, down across the bay's corner onto the saddle between J9 and "
        "J19, and back under it into J1",
        crimps=(Crimp("Edge J1", ("1", "2", "3", "4")),)),
    Run("W13", "Frame bond", "M5 ring lug on the X beam's rear slot", f"{_X1}: 0 V",
        "ring lug under a serrated washer; a Wago lever", "1x0.75",
        ("RL-S2", "RL-S1", "RR-J2", "RR-J1", "WAG-1", "WAG-2"), _w13, "logic",
        "from the saddle beside the lug east along the rear-left bay's wall, low, through the saddle between J9 and "
        "J19, " + _TO_X1,
        fits=(Fit("ring_terminal", 1),), colours=(BOND,)),
    Run("W14a", "24 V lead (outside)", "the 24 V jack, in the jack_block's fin in the rear-right bay", "the brick",
        "the brick's 5.5 x 2.1 mm barrel plug", "brick", ("RR-M1",), _w14("24v", "brick"), "outside",
        "the brick's own lead, as it comes: plugged in along the rear wall inside the rear-right bay, a turn toward the "
        "wall, tied on the mouth saddle and down into the notch in the rear wall, and away"),
    Run("W14b", "CTRL USB cable (outside)", "CTRL socket, in the usb_block's plate", "the PC",
        "USB-C plug", "usb", ("RL-M1",), _w14("ctrl", "usb"), "outside",
        "threaded in through its window in the rear wall, plugged in along the wall inside the rear-left bay, a turn "
        "toward the wall, tied on the mouth saddle and out through the window, and away"),
    Run("W14c", "PROG USB cable (outside)", "PROG socket, in the usb_block's plate", "the PC",
        "Micro-B plug", "usb", ("RL-M2",), _w14("prog", "usb"), "outside",
        "as W14b, under it, through the window west of it"),
)
RUN = {r.id: r for r in RUNS}
KIND = {r.part: "dark" for r in RUNS}          # render material per part name, as the part modules give it


def filled() -> dict[str, set[str]]:
    """Board connector -> the ways the runs' cores are crimped into: a connector two runs share
    is one housing, and a way both fill would be one contact."""
    out: dict[str, set[str]] = {}
    for r in RUNS:
        for c in r.crimps:
            out.setdefault(c.ref, set()).update(c.ways)
    return out


def contact(ref: str, wire: str) -> str:
    """The crimp contact (its sourcing record) a core of stock `wire` takes in the housing on
    board connector `ref`."""
    return CONTACT[HOUSING[ref]] if HOUSING[ref] in CONTACT else MICROFIT_CONTACT[wire]


def contacts() -> dict[tuple[str, str], str]:
    """(board connector, way) -> the contact crimped into it, for every way the runs fill."""
    return {(c.ref, way): contact(c.ref, r.wire) for r in RUNS for c in r.crimps for way in c.ways}


def terminations() -> Counter:
    """{sourcing record: how many} the runs' ends take: a housing on each connector they crimp
    into and a contact in each way filled, and each fitted core end, a ferrule in every size
    its stock's copper may come in."""
    out: Counter = Counter(HOUSING[ref] for ref in filled())
    out.update(contacts().values())
    for r in RUNS:
        for f in r.fits:
            for rid in [FERRULE[mm2] for mm2 in STOCK[r.wire].copper] if f.kind == "ferrule" else [f.kind]:
                out[rid] += f.n
    return out


@lru_cache(maxsize=None)
def _route(L, rid: str, largest: bool, enc: Encoder, row: str) -> list[list[Section]]:
    r = RUN[rid]
    if r.wire == "encoder":
        return r.route(L, largest, enc)
    extra = {"row": row} if r.rows else {}
    return r.route(L, largest, **extra) if r.wire in DEVICE else r.route(L, **extra)


def chains(L, largest: bool = False, enc: Encoder = DRAWN, row: str = DRAWN_ROW) -> dict[str, list[list[Section]]]:
    """Run ID -> its chains of sections for this layout; with `largest`, each device's own
    cable at the largest any source ships; the cord from encoder `enc`; the runs to the driver
    to its terminal row `row`. A run is laid once for each size, encoder and row it depends on."""
    return {r.id: _route(L, r.id, largest and r.wire in DEVICE, enc if r.wire == "encoder" else DRAWN,
                         row if r.rows else DRAWN_ROW) for r in RUNS}


def length(L, rid: str) -> float:
    """Modelled centre-line length of a run, all its cores' ways together."""
    return sum(s.length for chain in chains(L)[rid] for s in chain)


JOINT = 0.2                   # a chain that ends this near another chain of its run parts from it, or joins it, there


def _pieces(L, rid: str, enc: Encoder = DRAWN, row: str = DRAWN_ROW) -> list[float]:
    """The length of each separate piece of a run: the longest way through it from one of its
    ends to another. Cores that part from a run, or join it, are part of its piece: the whole
    piece is cut as long as its longest core and the others are trimmed."""
    cs, joint = chains(L, enc=enc, row=row)[rid], joints(L, rid, enc, row)
    total = [sum(s.length for s in c) for c in cs]
    marks = {i: {0.0, total[i]} for i in range(len(cs))}
    for (i, e), (j, at) in joint.items():
        marks[j].add(at)
    links: dict[tuple[int, float], list[tuple[tuple[int, float], float]]] = {}

    def link(a, b, n):
        links.setdefault(a, []).append((b, n))
        links.setdefault(b, []).append((a, n))

    for i, ms in marks.items():
        ms = sorted(ms)
        for a, b in zip(ms, ms[1:]):
            link((i, a), (i, b), b - a)
    for (i, e), (j, at) in joint.items():
        link((i, total[i] * e), (j, at), 0.0)

    def reach(start) -> dict:
        far, todo = {start: 0.0}, [start]
        while todo:
            a = todo.pop()
            for b, n in links[a]:
                if b not in far:
                    far[b] = far[a] + n
                    todo.append(b)
        return far

    out, seen = [], set()
    for a in links:
        if a not in seen:
            part = reach(a)
            seen |= set(part)
            out.append(max(max(reach(b).values()) for b in part if len(links[b]) == 1))
    return out


def cut_length(L, rid: str) -> int:
    """What to cut for the run: each of its pieces as long as its longest core, and its stowed
    slack, up to the next 10 mm. The encoder's cord is as long as the encoder that makes it
    longest: whichever gland it has, at whichever clock; a run to the driver as long as the row
    of its terminals that makes it longest."""
    encs = (DRAWN, *ENCODERS) if RUN[rid].wire == "encoder" else (DRAWN,)
    rows = ROWS if RUN[rid].rows else (DRAWN_ROW,)
    return 10 * math.ceil((max(sum(_pieces(L, rid, e, w)) for e in encs for w in rows) + RUN[rid].spare) / 10.0)


def wire_lengths(L) -> dict[str, float]:
    """What to buy -> metres, summed from the runs' cut lengths: each run's cut length times
    the cores it is made of, by the wire it is cut from. Hook-up wire is counted as single
    core of each size, the shielded cable as cable and the jumper ribbon by its ways. The
    devices' own cables and the three cables outside the machine come with their devices and
    are not here."""
    out: dict[str, float] = {}
    for r in RUNS:
        if r.wire in BUY:
            out[BUY[r.wire]] = out.get(BUY[r.wire], 0.0) + cut_length(L, r.id) * STOCK[r.wire].n / 1000.0
    return {k: round(v, 2) for k, v in sorted(out.items())}


def colour_lengths(L) -> dict[str, float]:
    """Colour -> metres the runs cut of the four-colour hook-up wire: each run's cut length for
    every core it has in that colour."""
    out = dict.fromkeys(COLOURS, 0.0)
    for r in RUNS:
        for colour in r.colours if BUY.get(r.wire) == COLOURED else ():
            out[colour] += cut_length(L, r.id) / 1000.0
    return {k: round(v, 2) for k, v in out.items()}


@lru_cache(maxsize=4)
def cable_parts(L, largest: bool = False) -> dict[str, Compound]:
    """Every run as the solids of its wire, named cable_<id> (kind 'dark'): for the assembly,
    the viewer and the clash tests (with `largest`, the devices' own cables at their largest).
    A run is its pieces side by side, not fused: cores that lie together overlap in the model."""
    return {r.part: Compound(children=[solid for chain in chains(L, largest)[r.id] for s in chain for solid in s.solids()])
            for r in RUNS}


# =====================================================================================
# Where a run is held (requirements 64, 65)
# =====================================================================================
NEAR = 3.5                    # a cable is held by a station when its centre line passes this close to where the
                              # station holds it (a tie closes the rest)


def channels(L) -> dict[str, tuple[float, float, float, float, float, float]]:
    """Name -> (x0, x1, y0, y1, z0, z1) of every covered way in which a cable needs no tie
    (requirement 65): the head's and the column's (parts.top.harness_channels), the duct on the
    pod's rear-top corner, the channels over the X beam and the rear spoke between two trays'
    walls under the lids, and the cable notches in those walls, from their floors to the lids."""
    s, w, h = P.SEAM, P.WALL_PANEL, P.HALF
    end, top = P.XBEAM_LEN / 2, P.WALL_TOP
    out = dict(T.harness_channels(L))
    # the pod's rear-top corner is one space with the pod: the duct the cord turns in off its gland, closed all round
    corner = D.pod_corner(out["pod"][5])
    out["pod corner"] = (corner["x0"], out["pod"][1], corner["ya"], corner["y"], corner["zf"], corner["z"])
    out["beam -X"] = (-end, -h, -s, s, 0.0, top)
    out["beam +X"] = (h, end, -s, s, 0.0, top)
    out["spoke rear"] = (-s, s, h, end, 0.0, top)
    nw, _ = P.NOTCH
    for qx in (-1, 1):
        x0, x1 = sorted((qx * (P.NOTCH_XBEAM_X - nw / 2), qx * (P.NOTCH_XBEAM_X + nw / 2)))
        for qy in (-1, 1):
            y0, y1 = sorted((qy * s, qy * (s + w)))
            out[f"notch {'F' if qy < 0 else 'R'}{'L' if qx < 0 else 'R'} beam"] = (x0, x1, y0, y1, NOTCH_FLOOR, top)
        x0, x1 = sorted((qx * s, qx * (s + w)))
        for y in P.NOTCH_SPOKE_Y:
            out[f"notch R{'L' if qx < 0 else 'R'} y{y:g}"] = (x0, x1, y - nw / 2, y + nw / 2, NOTCH_FLOOR, top)
    y0, y1, floor = P.NOTCH_RLQ
    out["notch RL signal"] = (-s - w, -s, y0, y1, floor, top)
    return out


def _inside(p: Vec, b: tuple[float, float, float, float, float, float]) -> bool:
    return b[0] <= p[0] <= b[1] and b[2] <= p[1] <= b[3] and b[4] <= p[2] <= b[5]


@dataclass(frozen=True)
class Held:
    """How one chain of a run is supported: its length, where along it each tie holds it
    (name -> mm from its start), and the stretches that lie in a channel."""
    length: float
    ties: dict[str, float]
    covered: tuple[tuple[float, float], ...]

    def gaps(self) -> list[tuple[float, float]]:
        """(from, to) of every stretch with neither a tie nor a channel, ends included."""
        marks = sorted([(s, s) for s in self.ties.values()] + list(self.covered))
        out, at = [], 0.0
        for a, b in marks:
            if a > at + 1e-6:
                out.append((at, a))
            at = max(at, b)
        if at < self.length - 1e-6:
            out.append((at, self.length))
        return out


def held(L, rid: str, enc: Encoder = DRAWN, row: str = DRAWN_ROW) -> list[Held]:
    """How each chain of run `rid` is supported, from the run's own ties and the channels, with
    the cord from encoder `enc` and the driver's terminal row `row`."""
    st, boxes = stations(L, enc), list(channels(L).values())
    out = []
    for chain in chains(L, enc=enc, row=row)[rid]:
        pts, d_at = [], []
        for sec in chain:
            new = sec.points(1.0)
            pts += new if not pts else new[1:]
            d_at += [sec.d] * (len(new) if not d_at else len(new) - 1)
        along = [0.0]
        for p, q in zip(pts, pts[1:]):
            along.append(along[-1] + math.dist(p, q))
        ties = {}
        for name in RUN[rid].tied(row):
            best = min(range(len(pts)), key=lambda i: math.dist(pts[i], st[name].hold(d_at[i])))
            if math.dist(pts[best], st[name].hold(d_at[best])) <= NEAR:
                ties[name] = along[best]
        covered, start = [], None
        for i, p in enumerate(pts):
            inside = any(_inside(p, b) for b in boxes)
            if inside and start is None:
                start = along[i]
            if not inside and start is not None:
                covered.append((start, along[i - 1]))
                start = None
        if start is not None:
            covered.append((start, along[-1]))
        out.append(Held(along[-1], ties, tuple(covered)))
    return out


# =====================================================================================
# Strain relief at every end (requirement 64)
# =====================================================================================
REACH, FREE = 40.0, 80.0      # a tie within REACH of every end in a straight line, and no more than FREE of cable between
AT_END = 4.0                  # a chain that ends this near a terminal's middle ends in that terminal
OWN_ANCHOR = {"resistor west": "RR-R", "resistor east": "RR-R"}     # ends that are a strapped part's own stiff leads:
                                                                    # the strap is what relieves the splice


@dataclass(frozen=True)
class Relief:
    """One end of a run and what relieves it: the terminal it is at, the tie that holds its
    cable (the nearest along the cable), the straight line from that tie to the terminal and
    the length of cable between them."""
    run: str
    chain: int
    terminal: str
    tie: str
    straight: float
    free: float


def _along(chain: list[Section], p: Vec) -> tuple[float, float]:
    """(how far point p is from the chain's centre line, mm along the chain at the nearest point)."""
    best, at = (math.inf, 0.0), 0.0
    for sec in chain:
        for g in sec.segs:
            pts = g.points(0.5)                                # an arc as chords: under 0.01 mm off it at any bend here
            for i, (a, b) in enumerate(zip(pts, pts[1:])):
                ab = _sub(b, a)
                t = max(0.0, min(1.0, _dot(_sub(p, a), ab) / _dot(ab, ab)))
                best = min(best, (math.dist(_add(a, _mul(ab, t)), p), at + g.length * (i + t) / (len(pts) - 1)))
            at += g.length
    return best


def _point_at(chain: list[Section], along: float) -> Vec:
    """The point `along` mm from the chain's start, on its centre line."""
    for sec in chain:
        if along <= sec.length + 1e-6:
            pts = sec.points(0.5)
            return pts[min(len(pts) - 1, round(along / sec.length * (len(pts) - 1)))]
        along -= sec.length
    return chain[-1].end


def joints(L, rid: str, enc: Encoder = DRAWN, row: str = DRAWN_ROW) -> dict[tuple[int, int], tuple[int, float]]:
    """(chain, end: 0 start / 1 end) -> (the chain of the same run it lies on, mm along that
    chain), for every chain end of run `rid` that is not at a terminal: a core that parts
    from its run or joins it there."""
    terminals = list(ends(L, enc, row).values())
    cs = chains(L, enc=enc, row=row)[rid]
    out = {}
    for i, chain in enumerate(cs):
        for e, p in ((0, chain[0].start), (1, chain[-1].end)):
            if min(math.dist(p, t) for t in terminals) <= AT_END:
                continue
            near = [(j, *_along(c, p)) for j, c in enumerate(cs) if j != i]
            on = [(j, at) for j, off, at in near if off <= JOINT]
            if on:
                out[(i, e)] = on[0]                            # the first chain it lies on: the run's own before a core's
    return out


def relief(L, rid: str, enc: Encoder = DRAWN, row: str = DRAWN_ROW) -> list[Relief]:
    """What relieves each end of run `rid` that is at a terminal: the nearest tie along its
    cable, on its own chain or, for a core that parts from the run, on the chain it parts
    from; with the cord from encoder `enc` and the driver's terminal row `row`."""
    st, en = stations(L, enc), ends(L, enc, row)
    cs, hd, joint = chains(L, enc=enc, row=row)[rid], held(L, rid, enc, row), joints(L, rid, enc, row)
    out = []
    for i, chain in enumerate(cs):
        for e, p in ((0, chain[0].start), (1, chain[-1].end)):
            name = min(en, key=lambda n: math.dist(en[n], p))
            if math.dist(en[name], p) > AT_END:
                continue
            if name in OWN_ANCHOR:
                reach = math.dist(st[OWN_ANCHOR[name]].at, p)
                out.append(Relief(rid, i, name, OWN_ANCHOR[name], round(reach, 1), round(reach, 1)))
                continue
            here = hd[i].length * e
            ways = [(abs(at - here), n, _point_at(chain, at)) for n, at in hd[i].ties.items()]
            other = joint.get((i, 1 - e))
            if other is not None:                              # ... or back along the chain it parts from
                j, at_j = other
                ways += [(hd[i].length + abs(at - at_j), n, _point_at(cs[j], at)) for n, at in hd[j].ties.items()]
            if not ways:
                out.append(Relief(rid, i, name, "", math.inf, math.inf))
                continue
            free, tie, at = min(ways)
            out.append(Relief(rid, i, name, tie, round(math.dist(at, p), 1), round(free, 1)))
    return out


# =====================================================================================
# Cable against cable (requirement 63)
# =====================================================================================
TOUCH = 0.05                  # two cables whose surfaces overlap by more than this are through each other
SAME_END = 6.0                # two runs' ends this near each other are in one housing or one terminal block
APART = 2.5                   # touching stretches of one pair nearer than this along the cable are one stretch
CELL = 6.0                    # the search grid: more than the two thickest cables' radii together


@dataclass(frozen=True)
class Crossing:
    """Where run `a` touches run `b` outside a bundle: on chain `chain` of a, `from`..`to` mm
    along it, deepest at `at` (their surfaces overlap by `depth` there)."""
    a: str
    b: str
    chain: int
    frm: float
    to: float
    at: Vec
    depth: float


def _samples(L, rid: str, largest: bool = False, row: str = DRAWN_ROW) -> list[tuple[int, float, Vec, Vec, float]]:
    """(chain, mm along it, a, b, diameter) for short straight pieces of every line of a run."""
    out = []
    for i, chain in enumerate(chains(L, largest, row=row)[rid]):
        at = 0.0
        for sec in chain:
            for segs, d in sec.lines():
                pts = _points(segs, 1.0)
                n = sum(g.length for g in segs) or 1.0
                run = 0.0
                for p, q in zip(pts, pts[1:]):
                    out.append((i, at + sec.length * run / n, p, q, d))
                    run += math.dist(p, q)
            at += sec.length
    return out


def _seg_dist(p: Vec, a: Vec, b: Vec) -> float:
    ab = _sub(b, a)
    n = _dot(ab, ab)
    t = 0.0 if n < 1e-12 else max(0.0, min(1.0, _dot(_sub(p, a), ab) / n))
    return math.dist(p, _add(a, _mul(ab, t)))


@lru_cache(maxsize=8)
def crossings(L, largest: bool = False, row: str = DRAWN_ROW) -> tuple[Crossing, ...]:
    """Every place two runs pass through each other where they are not one bundle (with
    `largest`, the devices' own cables at their largest; the runs to the driver to its
    terminal row `row`). Two runs are one bundle from where
    they come together to where they part, if on that stretch they pass a tie both are held
    at, or reach a terminal both end at (one housing, one terminal block); a core that parts
    from its run inside a bundle is still of the bundle until it is clear of it. Cores of one
    run are never tested against each other."""
    ids = [r.id for r in RUNS]
    cs = chains(L, largest, row=row)
    samples = {rid: _samples(L, rid, largest, row) for rid in ids}
    grid: dict[tuple[int, int, int], list[tuple[str, Vec, Vec, float]]] = {}
    for rid in ids:
        for _, _, a, b, d in samples[rid]:
            m = _mul(_add(a, b), 0.5)
            grid.setdefault(tuple(int(math.floor(c / CELL)) for c in m), []).append((rid, a, b, d))
    hold = {rid: held(L, rid, row=row) for rid in ids}
    tied_at = {rid: set().union(*(h.ties for h in hold[rid])) for rid in ids}
    tips = {rid: [p for chain in cs[rid] for p in (chain[0].start, chain[-1].end)] for rid in ids}
    groups: dict[tuple[str, int, str], list[list[tuple[float, float, Vec]]]] = {}
    for rid in ids:
        touch: dict[tuple[int, str], list[tuple[float, float, Vec]]] = {}
        for i, s, a, b, d in samples[rid]:
            p = _mul(_add(a, b), 0.5)
            key = tuple(int(math.floor(c / CELL)) for c in p)
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    for dz in (-1, 0, 1):
                        for other, a2, b2, d2 in grid.get((key[0] + dx, key[1] + dy, key[2] + dz), ()):
                            if other == rid:
                                continue
                            depth = (d + d2) / 2 - _seg_dist(p, a2, b2)
                            if depth > TOUCH:
                                touch.setdefault((i, other), []).append((s, depth, p))
        for (i, other), hits in touch.items():
            hits.sort()
            cur = [hits[0]]
            for h in hits[1:]:
                if h[0] - cur[-1][0] <= APART:
                    cur.append(h)
                else:
                    groups.setdefault((rid, i, other), []).append(cur)
                    cur = [h]
            groups.setdefault((rid, i, other), []).append(cur)

    def bundled(rid: str, i: int, other: str, g: list) -> bool:
        lo, hi = g[0][0] - APART, g[-1][0] + APART
        if any(lo <= at <= hi for n, at in hold[rid][i].ties.items() if n in tied_at[other]):
            return True                                        # they pass a tie both are held at
        chain = cs[rid][i]
        for at, tip in ((0.0, chain[0].start), (hold[rid][i].length, chain[-1].end)):
            if lo <= at <= hi and any(math.dist(tip, q) <= SAME_END for q in tips[other]):
                return True                                    # they end in one housing
        return False

    free = {key: [g for g in gs if not bundled(*key, g)] for key, gs in groups.items()}
    changed = True
    while changed:                                             # a core that parts from its run inside a bundle
        changed = False
        for (rid, i, other), gs in free.items():
            chain = cs[rid][i]
            for g in list(gs):
                lo, hi = g[0][0] - APART, g[-1][0] + APART
                for at, tip in ((0.0, chain[0].start), (hold[rid][i].length, chain[-1].end)):
                    if not lo <= at <= hi:
                        continue
                    for j, parent in enumerate(cs[rid]):
                        if j == i:
                            continue
                        along = 0.0
                        for sec in parent:
                            pts = sec.points(0.5)
                            m = min(range(len(pts)), key=lambda q: math.dist(pts[q], tip))
                            if math.dist(pts[m], tip) <= JOINT:
                                here = along + sec.length * m / (len(pts) - 1)
                                mine = groups.get((rid, j, other), [])
                                still = free.get((rid, j, other), [])
                                if any(h[0][0] - APART <= here <= h[-1][0] + APART and h not in still for h in mine) and g in gs:
                                    gs.remove(g)
                                    changed = True
                            along += sec.length
    out = []
    for (rid, i, other), gs in sorted(free.items()):
        for g in gs:
            worst = max(g, key=lambda h: h[1])
            out.append(Crossing(rid, other, i, round(g[0][0], 1), round(g[-1][0], 1), tuple(round(float(v), 2) for v in worst[2]),
                                round(worst[1], 2)))
    return tuple(out)


# =====================================================================================
# The table (docs/harness.md)
# =====================================================================================
HEAD = ("Run", "What", "From", "To", "Connectors", "Wire", "Cut (mm)", "Route", "Held at")
FORM_SOURCE = ("Lapp data sheet DB4520001DE for H07V-K (PVC single-core wire to EN 50525-2-31, version 14 of 28.09.2021), "
               "\"Mindestbiegeradius\": up to 8 mm outside diameter, 4 x the diameter in intended use and 2 x \"bei "
               "vorsichtiger Biegung\" (bent with care)")


def rows(L) -> list[tuple[str, ...]]:
    """The harness table: one row a run, in RUNS' order."""
    out = []
    for r in RUNS:
        wire = (STOCK[r.wire].text + (f"; shield: {r.shield}" if r.shield else "")
                + ("; colours, in the To column's order: " + ", ".join(r.colours) if r.colours else ""))
        at = "; ".join(f"{row}: " * bool(r.rows) + ", ".join(r.tied(row)) for row in (ROWS if r.rows else (DRAWN_ROW,)))
        micro = sorted({MICROFIT_NAMED[k] for c in r.crimps if (k := contact(c.ref, r.wire)) in MICROFIT_NAMED})
        ends = r.connectors + "".join(f"; Micro-Fit contacts {name}" for name in micro)
        out.append((r.id, r.name, r.src, r.dst, ends, wire, str(cut_length(L, r.id)), r.way, at))
    return out


def table(L) -> str:
    """The harness table as Markdown."""
    lines = ["| " + " | ".join(HEAD) + " |", "|" + "---|" * len(HEAD)]
    lines += ["| " + " | ".join(c.replace("|", "/") for c in row) + " |" for row in rows(L)]
    return "\n".join(lines)


def x1(L) -> dict[str, list[tuple[int, str]]]:
    """Junction X1 as wired: joint -> [(port, run)] for every core that ends in one of its
    Wago's three entries (ports count from the -X end)."""
    out: dict[str, list[tuple[int, str]]] = {joint: [] for joint in sorted(WAGO, key=WAGO.get)}
    cell = {v: k for k, v in WAGO.items()}
    for r in RUNS:
        for e in relief(L, r.id):
            if e.terminal.startswith("wago "):
                k, port = e.terminal[5:].split(".")
                out[cell[int(k)]].append((int(port), r.id))
    return {joint: sorted(cores) for joint, cores in out.items()}


def document(L) -> str:
    """docs/harness.md, whole."""
    used = sorted({r.wire for r in RUNS} | {s.stock for cs in chains(L).values() for c in cs for s in c},
                  key=list(STOCK).index)
    device = ["| Device's cable | Run | Nominal (mm) | Largest (mm) | Least bend (mm) | Run uses (mm) | Shortest shipped (mm) |",
              "|---|---|---|---|---|---|---|"]
    for r in RUNS:
        if r.wire in DEVICE and r.kind != "outside":
            w, big = STOCK[r.wire], STOCK[r.wire + LARGEST]
            device.append(f"| {w.text} | {r.id} | {w.d:.2f} | {big.d:.2f} | {w.bend:.1f} | {cut_length(L, r.id)} | "
                          f"{DEVICE_LEAD[r.wire]:g} |")
    stock = ["| Wire | Modelled diameter (mm) | Least bend between ties (mm) | Formed end (mm) |", "|---|---|---|---|"]
    for k in used:
        w = STOCK[k]
        form = f"{FORM * w.core:.1f} a core" if w.n > 1 else f"{w.form:.1f}"
        stock.append(f"| {w.text} | {w.d:.2f} | {w.bend:.1f} | {form} |")
    buy = ["| Wire | Cut in all (m) |", "|---|---|"] + [f"| {k} | {v:.2f} |" for k, v in wire_lengths(L).items()]
    by_colour = ["| Colour | Cut in all (m) |", "|---|---|"] + [f"| {k} | {v:.2f} |" for k, v in colour_lengths(L).items()]
    joints_ = ["| Cell | Joint | Port 0 | Port 1 | Port 2 |", "|---|---|---|---|---|"]
    for joint, cores in x1(L).items():
        ports = {p: run for p, run in cores}
        joints_.append(f"| {WAGO[joint]} | {joint} | " + " | ".join(ports.get(p, "") for p in range(3)) + " |")
    return "\n".join([
        "# MaD harness",
        "",
        "Generated by `harness.py` from the same records the model and `test_harness.py` use: do not edit by hand "
        "(`.venv/bin/python harness.py` rewrites it; a test fails if it is stale).",
        "",
        "Every cable is a run with an ID. Mark both ends of the real cable with that ID (a heat-shrink flag 20 mm "
        "from its last tie). The stations in the last column are the tie saddles, clamps, hooks and panel flanges "
        "the printed parts carry; their names are the part modules' (`harness_anchors()`). A length is the run's "
        "longest core from terminal to terminal, plus stowed slack, rounded up to 10 mm; a run of several pieces is "
        "their sum. Add what your terminations need.",
        "",
        "The TB6600 may come with its signal block (PUL, DIR, ENA) at either end of its terminal row; no drawing "
        "gives the order. The rear-right tray carries saddles for both, and the five runs to the driver are laid "
        f"both ways: read which end the block is at, and tie each run on its row's stations ({ROWS[0]}, as the "
        f"model draws it, or {ROWS[1]}: the last column gives both). Their lengths are for the longer way.",
        "",
        table(L),
        "",
        "## Wire and bends",
        "",
        "A run is modelled at the diameter given here. Between two ties no bend is tighter than the radius in the "
        "third column: 6 x the diameter of a jacketed cable (10 x for the shielded signal cable); for unsleeved cores "
        "laid together, 6 x one core plus half the group's width, measured on the group's centre line, so the inside "
        "core still has 6 x its own diameter. Between a run's last tie and its terminal the cores are formed by hand, "
        "once: there they open out side by side and each bends no tighter than 3 x its own diameter (a jacketed "
        "cable keeps its 6 x). Every end has a tie within 40 mm in a straight line and no more than 80 mm of cable "
        "between that tie and the terminal.",
        "",
        f"The 3 x figure against a source: {FORM_SOURCE}. A formed end is that careful bend, made once at the "
        "termination: the maker allows 2 x there and the harness keeps 3 x. Between ties the maker allows 4 x and "
        "the harness keeps 6 x.",
        "",
        *stock,
        "",
        "## Cables that come with their devices",
        "",
        "A cable fixed to a bought device is used as it comes, from the device to its terminal: never cut at the "
        "device end, never spliced or joined by an inline connector, only trimmed at the far end. Every way it "
        "passes is laid for the largest any of the part's sources ships (at least 30 % over the nominal and never "
        "less than 1.5 mm over, unless the part's buy row bounds it), every bend is that largest's, and the model "
        "is built and clash-tested at both sizes. A run uses no more than the shortest lead shipped, less 50 mm to "
        "terminate.",
        "",
        *device,
        "",
        "## What to cut",
        "",
        "Summed from the table: each run's cut length times its cores. The motor's, the encoder's and the load "
        "cell's own cables and the three cables outside the machine come with their devices.",
        "",
        *buy,
        "",
        f"The {COLOURED} is bought as one 25 ft (7.62 m) length of each colour. The table gives each run's "
        "colours, spread so that no colour runs out; keep to them:",
        "",
        *by_colour,
        "",
        "## Junction X1",
        "",
        "Eight Wago 221-413 in the holder in the rear-right bay. Cells count from the left end, front row first; a "
        "Wago's three entries (ports) count from the left end too. A core comes along the holder's shelf, is tied in "
        "the slot beside its Wago's column and goes down into its port. Three links (run W11c) join SW a to SW b and "
        "0 V a to 0 V b and 0 V c.",
        "",
        *joints_,
        "",
    ])


def write_doc() -> None:
    import assembly
    DOC.write_text(document(assembly.layout()))


if __name__ == "__main__":
    write_doc()
