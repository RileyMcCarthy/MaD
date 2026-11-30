"""Bought parts as envelopes, placed in assembly coordinates.

These exist for the fit checks and the renders, not for manufacture: each is the
outer envelope from its datasheet, so a clash with one is a real clash.
"""

import math
from functools import lru_cache
from pathlib import Path

from build123d import Compound, Location, Part, Polygon, Pos, Rectangle, RectangleRounded, RegularPolygon, Circle, Rot, extrude, import_step

from geom import box, cyl_x, cyl_y
import params as P

H = P.HALF
MODELS = Path(__file__).parent / "models"


# --- downloaded models -------------------------------------------------------------
# Each entry: the file, then how to bring the model's own frame into the machine's.
# The transforms come from the models' geometry (see README, "Bought-part models").
@lru_cache(maxsize=None)
def _model(rel: str) -> Part | None:
    f = MODELS / rel
    if not f.exists():
        return None
    m = import_step(str(f))
    # A STEP of one bare solid is put in a compound: a Part wrapped straight round a solid reads a volume of 0 and
    # cuts nothing, so no clash check would see it.
    return m if isinstance(m, Part) else Part(Compound(children=m.solids()).wrapped)


def _placed(rel: str, rot: Rot, at: tuple[float, float, float], fallback) -> Part:
    m = _model(rel)
    return Pos(*at) * (rot * m) if m is not None else fallback()


# --- frame: Riley's 4040, slot 8 ---------------------------------------------------
@lru_cache(maxsize=1)
def _profile_face():
    """Riley's 4040 slot-8 light section in XY, as measured from his photo (params.py):
    rounded outside, a hooked slot on each face, square corner chambers, diagonal webs to a
    centre hub. The hub and its bore are assumed: the coin hid them."""
    w, lip, hook = P.SLOT_OPEN / 2, P.SLOT_LIP, P.SLOT_HOOK_W
    cav = P.SLOT_CAVITY_W / 2
    k = P.EXT_WEB / 2 * math.sqrt(2)                   # a web's edge crosses the axes this far from the centre
    half = [(w, H + 0.01), (w, H - lip), (w + hook, H - lip), (w + hook, H - P.SLOT_SKIN), (cav, H - P.SLOT_SKIN),
            (cav, cav + k), (0.0, k)]
    slot = Polygon(*half, *[(-x, y) for x, y in reversed(half[:-1])], align=None)
    c = H - P.EXT_WALL - P.CORNER_CAVITY / 2
    f = RectangleRounded(P.EXT, P.EXT, P.EXT_R)
    for a in (0, 90, 180, 270):
        r = Rot(0, 0, a)
        f -= r * slot
        f -= r * Pos(c, c) * Rectangle(P.CORNER_CAVITY, P.CORNER_CAVITY)
    return f + Circle(P.EXT_HUB_D / 2) - Circle(P.CORE_BORE_D / 2)


def section_area() -> float:
    """mm2 of aluminium in the modelled section."""
    return _profile_face().area


def _extrusion(length: float, loc: Location) -> Part:
    return loc * extrude(_profile_face(), amount=length)


def column(height: float) -> Part:
    return _extrusion(height, Location((0, 0, 0)))


def arm(height: float) -> Part:
    """[HEAD + TOP] The top arm on the column's top end: y ARM_FRONT..ARM_REAR, z height..+40."""
    return _extrusion(P.ARM_REAR - P.ARM_FRONT, Location((0, P.ARM_REAR, height + H), (90, 0, 0)))


# --- linear guide ----------------------------------------------------------------
def rail() -> Part:
    x = P.RAIL_X
    r = box(x - P.RAIL_W / 2, x + P.RAIL_W / 2, P.FRONT, P.RAIL_TOP_Y, P.RAIL_Z0, P.RAIL_Z0 + P.RAIL_LEN)
    for z in rail_screw_z():                           # counterbores, so it reads as a rail
        r -= cyl_y(P.RAIL_TOP_Y - 0.1, P.RAIL_TOP_Y + P.RAIL_CBORE[1], x, z, P.RAIL_CBORE[0])
    return r


def rail_screw_z() -> list[float]:
    return [P.RAIL_Z0 + P.RAIL_END + k * P.RAIL_PITCH for k in range(P.RAIL_HOLES)]


def mgn_carriage(zc: float) -> Part:
    x = P.RAIL_X
    b = box(x - P.CAR_W / 2, x + P.CAR_W / 2, P.FRONT - P.CAR_H1, P.CAR_TOP_Y, zc - P.CAR_L / 2, zc + P.CAR_L / 2)
    b -= box(x - P.RAIL_W / 2, x + P.RAIL_W / 2, P.FRONT, P.RAIL_TOP_Y, zc - P.CAR_L, zc + P.CAR_L)
    # end seals, a little narrower: the MGN12H's look
    return b + box(x - P.CAR_W / 2 + 1.5, x + P.CAR_W / 2 - 1.5, P.FRONT - P.CAR_H1, P.CAR_TOP_Y + 0.5,
                   zc + P.CAR_L / 2, zc + P.CAR_L / 2 + 4.0) \
             - box(x - P.RAIL_W / 2 - 0.5, x + P.RAIL_W / 2 + 0.5, P.FRONT, P.RAIL_TOP_Y - 0.5, zc, zc + P.CAR_L)


# --- drive -----------------------------------------------------------------------
# --- Pulleys, motor, idler shaft, bearings, coupler, encoder positions ---------------
def pulley_span(hub_side: int = +1) -> tuple[float, float, float, float]:
    """(flange0, flange1, hub0, hub1) x of a stock 20T GT2 pulley whose belt is centred on
    BELT_X: two 1 mm flanges round the 7 mm tooth band, then a PULLEY_HUB_L hub."""
    x0, x1 = P.BELT_X - P.BELT_W / 2 - 1.5, P.BELT_X + P.BELT_W / 2 + 1.5
    if hub_side > 0:
        return x0, x1, x1, x1 + P.PULLEY_HUB_L
    return x0, x1, x0 - P.PULLEY_HUB_L, x0


def pulley_grub(z: float, hub_side: int = +1) -> tuple[tuple[float, float, float], tuple[int, int, int]]:
    """(socket centre on the hub's surface, direction into the hub) of the M3 grub screw.
    Both pulleys are fitted with the grub pointing down (-Z)."""
    _, _, h0, h1 = pulley_span(hub_side)
    return ((h0 + h1) / 2, P.PULLEY_Y, z - P.PULLEY_HUB_D / 2), (0, 0, 1)


def pulley(z: float, hub_side: int = +1) -> Part:
    """20T GT2 pulley on an X axis at (PULLEY_Y, z), belt centred on BELT_X, hub toward
    `hub_side`, its M3 grub socket facing down."""
    f0, f1, h0, h1 = pulley_span(hub_side)
    x0, x1 = f0 + 1.0, f1 - 1.0
    p = cyl_x(x0, x1, P.PULLEY_Y, z, P.PULLEY_PD)
    p += cyl_x(f0, x0, P.PULLEY_Y, z, P.PULLEY_FLANGE_D) + cyl_x(x1, f1, P.PULLEY_Y, z, P.PULLEY_FLANGE_D)
    p += cyl_x(h0, h1, P.PULLEY_Y, z, P.PULLEY_HUB_D)
    (gx, gy, gz), _ = pulley_grub(z, hub_side)
    from geom import cyl_z
    return p - cyl_z(gz - 1.0, gz + 1.0, gx, gy, 3.0)          # the grub's socket, 1 mm down in the hub


MOTOR_FACE_X = P.POCKET_X1 + 7.0       # 7 mm plate: the 7 mm hub clears the NEMA boss by 0.5


def motor() -> Part:
    """step.parts NEMA17, 40 mm body (MIT): face at z = 40, shaft along +Z. Shaft -> -X.
    The model has no leads. They leave one side of the body's rear end: fit the motor with that
    side down, so they drop through the plinth deck inside the turret (params.MOTOR_LEAD_WINDOW)."""
    return _placed("nema17/nema17_l0040.step", Rot(0, -90, 0), (MOTOR_FACE_X + 40.0, P.PULLEY_Y, P.MOTOR_Z),
                   motor_envelope) + motor_socket()


def motor_socket() -> Part:
    """The JST PH 6-way socket the motor's lead plugs into (params.NEMA_SOCKET): on the body's
    underside, at its rear end. The STEP model has none."""
    w, proud, along = P.NEMA_SOCKET
    x1, zb = MOTOR_FACE_X + P.NEMA_L, P.MOTOR_Z - P.NEMA_W / 2
    return box(x1 - along, x1, P.PULLEY_Y - w / 2, P.PULLEY_Y + w / 2, zb - proud, zb + 0.5)


def motor_envelope() -> Part:
    y, z = P.PULLEY_Y, P.MOTOR_Z
    w = P.NEMA_W / 2
    body = box(MOTOR_FACE_X, MOTOR_FACE_X + P.NEMA_L, y - w, y + w, z - w, z + w)
    return body + cyl_x(MOTOR_FACE_X - P.NEMA_BOSS_H, MOTOR_FACE_X, y, z, P.NEMA_BOSS_D) + \
        cyl_x(MOTOR_FACE_X - P.NEMA_SHAFT_L, MOTOR_FACE_X, y, z, P.NEMA_SHAFT_D) + motor_socket()


OUTER_WALL_X1 = P.IDLER_POCKET_X1 + P.BRG_W + 3.0    # outer bearing seat, then a 3 mm wall
SHAFT_X0 = P.POCKET_X0 - P.BRG_W + 0.5                # 4.5 mm into the inner bearing, clear of its seat floor
SHAFT_X1 = OUTER_WALL_X1 + 11.0
COUPLER_X0 = OUTER_WALL_X1 + 1.0
COUPLER_X1 = COUPLER_X0 + P.COUPLER_L
# The plate stands for the longest shaft sold, so its tip reaches no deeper than COUPLER_X1 - 11;
# a shorter one stops short of that, still well inside the coupler's 6 mm half.
ENC_BOSS_FACE = COUPLER_X1 - 11.0 + P.ENC_SHAFT_L_RANGE[1]
ENC_SHAFT_TIP = ENC_BOSS_FACE - P.ENC_SHAFT_L
ENC_BODY_FACE = ENC_BOSS_FACE + P.ENC_BOSS_H


def idler_shaft() -> Part:
    return cyl_x(SHAFT_X0, SHAFT_X1, P.PULLEY_Y, P.IDLER_Z, P.SHAFT_D)


def bearings() -> Part:
    y, z = P.PULLEY_Y, P.IDLER_Z
    ring = lambda x0, x1: cyl_x(x0, x1, y, z, P.BRG_OD) - cyl_x(x0, x1, y, z, P.SHAFT_D)  # noqa: E731
    return ring(P.POCKET_X0 - P.BRG_W, P.POCKET_X0) + ring(P.IDLER_POCKET_X1, P.IDLER_POCKET_X1 + P.BRG_W)


def coupler() -> Part:
    return cyl_x(COUPLER_X0, COUPLER_X1, P.PULLEY_Y, P.IDLER_Z, P.COUPLER_D)


GLAND = (P.ENC_OUTLET_H, P.ENC_L - P.ENC_OUTLET_IN)   # the gland drawn: its tip above the body's side, its axis from the body's face
# Every gland the sources ship lies between these, both measured as GLAND is, from the body DRAWN: the tip above its side
# (the longest gland on the largest body stands further out by the bodies' difference), and the axis from the body's face,
# the plate's datum (from the gland furthest in on the body drawn to the one nearest the rear end of the longest body).
GLAND_OUT_RANGE = (P.ENC_OUTLET_H_RANGE[0], P.ENC_OUTLET_H_RANGE[1] + (P.ENC_BODY_D_MAX - P.ENC_D) / 2)
GLAND_ALONG_RANGE = (P.ENC_L - P.ENC_OUTLET_IN_RANGE[1], P.ENC_BODY_L_MAX - P.ENC_OUTLET_IN_RANGE[0])
GLAND_ENDS = tuple((out, along) for out in GLAND_OUT_RANGE for along in GLAND_ALONG_RANGE)


def encoder(clock: float = P.ENC_OUTLET_CLOCK) -> Part:
    """E38S6G5 model: shaft along +Y from y = 0 (the boss face). Shaft -> -X. The model has no
    cable gland: encoder_gland adds the one drawn, clocked `clock` degrees above the rear horizontal."""
    return _placed("encoder/e38s6g5_600b_g24n.step", Rot(0, 0, 90), (ENC_BOSS_FACE, P.PULLEY_Y, P.IDLER_Z),
                   encoder_envelope) + encoder_gland(clock)


def encoder_gland(clock: float = P.ENC_OUTLET_CLOCK, gland: tuple[float, float] = GLAND, af: float = P.ENC_GLAND_AF) -> Part:
    """The rigid brass gland the cord leaves through: a hex `af` across flats (its lock nut and its
    dome nut, drawn as one) standing gland[0] out of the body's side, its axis gland[1] from the
    body's face. It starts just under the body's surface, so the two are one solid."""
    out, along = gland
    sink = 1.0
    hexagon = extrude(Pos(0, 0, P.ENC_D / 2 - sink) * RegularPolygon(af / 2, 6, major_radius=False), amount=out + sink)
    return Pos(ENC_BODY_FACE + along, P.PULLEY_Y, P.IDLER_Z) * (Rot(clock - 90.0, 0, 0) * hexagon)


def gland_largest(clock: float, gland: tuple[float, float]) -> Part:
    """`gland` with the largest hex the sources ship, as a round across the hex's CORNERS (how its
    flats stand round its axis is not known), from the encoder's axis to its tip. For the room
    checks."""
    out, along = gland
    across = extrude(Circle(P.ENC_GLAND_AF_MAX / math.sqrt(3)), amount=P.ENC_D / 2 + out)
    return Pos(ENC_BODY_FACE + along, P.PULLEY_Y, P.IDLER_Z) * (Rot(clock - 90.0, 0, 0) * across)


def body_largest() -> Part:
    """The largest encoder body the sources ship, on the plate's face. For the room checks."""
    return cyl_x(ENC_BODY_FACE, ENC_BODY_FACE + P.ENC_BODY_L_MAX, P.PULLEY_Y, P.IDLER_Z, P.ENC_BODY_D_MAX)


def encoder_envelope() -> Part:
    y, z = P.PULLEY_Y, P.IDLER_Z
    return cyl_x(ENC_BODY_FACE, ENC_BODY_FACE + P.ENC_L, y, z, P.ENC_D) + \
        cyl_x(ENC_BOSS_FACE, ENC_BODY_FACE, y, z, P.ENC_BOSS_D) + \
        cyl_x(ENC_SHAFT_TIP, ENC_BOSS_FACE, y, z, P.ENC_SHAFT_D)


def enc_hole_points(pcd: float = P.ENC_FACE_PCD):
    r = pcd / 2
    for a in P.ENC_FACE_HOLE_ANGLES:
        t = math.radians(a)
        yield P.PULLEY_Y + r * math.cos(t), P.IDLER_Z + r * math.sin(t)


def belt(cz: float) -> Part:
    """Front run (both ends clamped on the carriage) and back run, as straight strips."""
    x0, x1 = P.BELT_X - P.BELT_W / 2, P.BELT_X + P.BELT_W / 2
    t = P.BELT_T / 2
    yf, yb = P.BELT_FRONT_Y, P.BELT_BACK_Y
    return box(x0, x1, yf - t, yf + t, cz + P.CLAMP_GAP_Z, P.IDLER_Z) + \
        box(x0, x1, yf - t, yf + t, P.MOTOR_Z, cz - P.CLAMP_GAP_Z) + \
        box(x0, x1, yb - t, yb + t, P.MOTOR_Z, P.IDLER_Z)


# --- sensing -----------------------------------------------------------------------
def cell_y() -> tuple[float, float]:
    """(free end, fixed end) y: the load hangs midway between the free-end bolts."""
    free = P.LOAD_Y - P.CELL_HOLE_END - P.CELL_HOLE_PITCH / 2
    return free, free + P.CELL_L


def cell_holes(end: str) -> tuple[float, float]:
    free, fixed = cell_y()
    if end == "free":
        a = free + P.CELL_HOLE_END
        return a, a + P.CELL_HOLE_PITCH
    a = fixed - P.CELL_HOLE_END
    return a - P.CELL_HOLE_PITCH, a


# Bar body in the model: x 437.8..450.5, y -29.7..-17.0, z -49.7..30.3 (M4 end at +z).
_CELL_MID = (444.15, -23.35, -9.7)


def load_cell(z0: float) -> Part:
    """10/20 kg straight-bar model. Long axis Z -> -Y (M4 end forward), holes Y -> Z."""
    free, fixed = cell_y()
    mx, my, mz = _CELL_MID
    # Rot(90,0,0) takes (x, y, z) to (x, -z, y); put the bar's middle on the cell's middle.
    at = (P.CELL_X - mx, (free + fixed) / 2 + mz, z0 + P.CELL_W / 2 - my)
    return _placed("load_cell/loadcell_bar_10kg.stp", Rot(90, 0, 0), at, lambda: load_cell_envelope(z0))


def load_cell_envelope(z0: float) -> Part:
    free, fixed = cell_y()
    w = P.CELL_W / 2
    return box(P.CELL_X - w, P.CELL_X + w, free, fixed, z0, z0 + P.CELL_W)


# --- Microswitches ------------------------------------------------------------------------
# An Omron SS-01GL2 stands beside the fin's path with its swing plane in XZ: length along Z, the
# lever's push along X (the roller toward +X, the fin), thickness and M2 holes along Y, the
# roller axle along Y. Placed from its ROLLER: z_roller is the axle height and `body` (+1/-1)
# says which way along Z the body lies from it. In the drawing's own frame u runs along the
# body from the pivot end (0) to the roller end (SW_L), v from the hole centre line toward
# the roller; the machine has x = SW_HX + v.
SW_HX = P.FIN_X0 - P.SW_FULL                       # hole centre line: the flank holds the crown at SW_FULL
SW_X0 = SW_HX - P.SW_HOLE_BASE                     # terminal face
SW_X1 = SW_X0 + P.SW_H                             # body top (pivot end)
SW_Y1 = P.FRONT - 1.4                              # body's +Y face, on the bracket wall (fin ends at FRONT - 1)
SW_Y = SW_Y1 - P.SW_T / 2                          # body centre = roller centre
_SW_PIVOT = (2.0, P.SW_H - P.SW_HOLE_BASE - 0.2)   # (u, v) of the lever's hinge, in the case top
SW_TAB_U = (1.6, 10.4, 17.7)                      # the C, NO and NC solder tabs, from the pivot end


def _sw_z(z_roller: float, body: int, u: float) -> float:
    """Machine z of drawing coordinate u for a switch whose roller is at z_roller."""
    return z_roller + body * (P.SW_ROLLER_U - u)


def switch_holes(z_roller: float, body: int) -> list[tuple[float, float]]:
    """(x, z) of the switch's two M2 holes (axes along Y)."""
    return [(SW_HX, _sw_z(z_roller, body, u)) for u in (P.SW_HOLE_END, P.SW_HOLE_END + P.SW_HOLE_SPACING)]


def switch_body(z_roller: float, body: int) -> Part:
    """The case and its solder tabs, with the two M2 holes."""
    from build123d import Plane as _Pl, Polygon as _Poly
    hx = SW_HX
    step_u = 9.5
    pts = [(0.0, -P.SW_HOLE_BASE), (P.SW_L, -P.SW_HOLE_BASE), (P.SW_L, P.SW_H_ROLLER_END - P.SW_HOLE_BASE),
           (step_u + 0.8, P.SW_H_ROLLER_END - P.SW_HOLE_BASE), (step_u, P.SW_H - P.SW_HOLE_BASE),
           (0.0, P.SW_H - P.SW_HOLE_BASE)]
    xz = [(hx + v, _sw_z(z_roller, body, u)) for u, v in pts]
    face = _Pl.XZ.offset(-(SW_Y - P.SW_T / 2)) * _Poly(*xz, align=None)
    b = extrude(face, amount=P.SW_T, dir=(0, 1, 0))
    for x, z in switch_holes(z_roller, body):
        b -= cyl_y(SW_Y - P.SW_T, SW_Y + P.SW_T, x, z, P.SW_HOLE_D)
    for u in SW_TAB_U:
        z = _sw_z(z_roller, body, u)
        b += box(SW_X0 - P.SW_TERM_L, SW_X0 + 0.5, SW_Y - 1.6, SW_Y + 1.6, z - 0.25, z + 0.25)
    return b


def switch_roller(z_roller: float, push: float = 0.0) -> Part:
    """The roller, its crown SW_FP - push from the hole centre line (free: push = 0)."""
    xc = SW_HX + P.SW_FP - push - P.ROLLER_D / 2
    return cyl_y(SW_Y - P.ROLLER_W / 2, SW_Y + P.ROLLER_W / 2, xc, z_roller, P.ROLLER_D)


def switch_lever(z_roller: float, body: int, push: float = 0.0) -> Part:
    """The hinged strip from the pivot to the roller axle, and its fork either side of the roller."""
    from build123d import Plane as _Pl, Polygon as _Poly
    pu, pv = _SW_PIVOT
    av = P.SW_FP - push - P.ROLLER_D / 2                      # axle, in v
    a = (SW_HX + av, z_roller)
    p = (SW_HX + pv, _sw_z(z_roller, body, pu))
    dx, dz = a[0] - p[0], a[1] - p[1]
    n = math.hypot(dx, dz)
    ox, oz = -dz / n * 0.3, dx / n * 0.3                      # 0.6 thick strip
    strip = [(p[0] - ox, p[1] - oz), (a[0] - ox, a[1] - oz), (a[0] + ox, a[1] + oz), (p[0] + ox, p[1] + oz)]
    w = P.ROLLER_W / 2 + 0.6
    lever = extrude(_Pl.XZ.offset(-(SW_Y - w)) * _Poly(*strip, align=None), amount=2 * w, dir=(0, 1, 0))
    for s in (-1, 1):                                          # fork cheeks round the axle
        y0 = SW_Y + s * (P.ROLLER_W / 2 + 0.1)
        lever += cyl_y(y0, y0 + s * 0.5, a[0], a[1], 2.6)
    return lever


def switch(z_roller: float, body: int, push: float = 0.0) -> Part:
    """Omron SS-01GL2 roller-lever microswitch; push = how far the roller is pushed from free."""
    return switch_body(z_roller, body) + switch_lever(z_roller, body, push) + switch_roller(z_roller, push)


# --- DS2 Addon board (KiCad export of DS2_Addon.kicad_pcb) ------------------------------
# This module builds the board COMPONENTS-DOWN, long axis along Y; in the machine it stands on
# its carrier under the head cap, components up (parts.top.ds2_board turns this solid over).
# KiCad frame: long axis X (113.03..160.02), short axis Y (70.485..95.885, down the
# screen); the STEP export has y = -ky, laminate z 0..1.51, components toward +z.
_BOARD_CORNER = (113.03, -95.885)
_BOARD_PCB = Path(__file__).parent.parent / "DS2Addon" / "KICAD" / "DS2_Addon.kicad_pcb"
_HEADER_H, _HEADER_BODY_H, _HEADER_TAIL = 8.5, 2.5, 3.0     # 2.54 mm pin header: above the board, plastic, tail


def _board_xy(kx: float, ky: float) -> tuple[float, float]:
    """A KiCad point (mm, y down the screen) in the machine frame, board components-down.
    Turned over about the board's long axis, so KiCad +y (the board's J1/J3 edge) is -X."""
    return (-_BOARD_CORNER[1] - P.BOARD_W / 2) - ky, P.BOARD_Y0 + (kx - _BOARD_CORNER[0])


@lru_cache(maxsize=1)
def board_pcb() -> dict:
    """Footprints read from the KiCad board: {'holes': [(kx, ky)], 'headers': {ref: [(kx, ky), ...]}}
    (through-hole pin centres). Falls back to the values measured from it on 2026-11-07."""
    try:
        import re
        tok = re.findall(r'\(|\)|"(?:[^"\\]|\\.)*"|[^\s()]+', _BOARD_PCB.read_text())

        def parse(i):
            out = []
            while i < len(tok):
                t = tok[i]
                if t == "(":
                    sub, i = parse(i + 1)
                    out.append(sub)
                elif t == ")":
                    return out, i + 1
                else:
                    out.append(t.strip('"'))
                    i += 1
            return out, i

        tree = parse(0)[0][0]
        kids = lambda n, k: [c for c in n if isinstance(c, list) and c and c[0] == k]  # noqa: E731
        holes, headers = [], {}
        for fp in kids(tree, "footprint"):
            at = kids(fp, "at")[0]
            x, y, r = float(at[1]), float(at[2]), (float(at[3]) if len(at) > 3 else 0.0)
            c, s = math.cos(math.radians(r)), math.sin(math.radians(r))
            pads = []
            for p in kids(fp, "pad"):
                if p[2] != "thru_hole":
                    continue
                pa = kids(p, "at")[0]
                px, py = float(pa[1]), float(pa[2])
                pads.append((round(x + c * px + s * py, 3), round(y - s * px + c * py, 3)))   # KiCad: y down, CW
            if "MountingHole" in fp[1]:
                holes += pads
            elif "PinHeader" in fp[1]:
                ref = [q[2] for q in kids(fp, "property") if q[1] == "Reference"][0]
                headers[ref] = pads
        assert len(holes) == 2 and headers
        return {"holes": sorted(holes), "headers": headers}
    except Exception:            # the KiCad project isn't next to us: what it said on 2026-11-07
        row = lambda x0, y0, dx, dy, n: [(round(x0 + k * dx, 3), round(y0 + k * dy, 3)) for k in range(n)]  # noqa: E731
        return {"holes": [(116.713, 91.44), (156.313, 91.44)],
                "headers": {"J1": row(133.35, 93.98, -2.54, 0, 5), "J3": row(147.32, 93.98, -2.54, 0, 3),
                            "J2": row(115.57, 83.82, 0, -2.54, 4), "J5": row(157.48, 78.74, 0, 2.54, 2),
                            "J4": row(138.43, 72.39, -2.54, 0, 2)}}


def board_headers() -> dict[str, list[tuple[float, float]]]:
    """Pin centres of every pin header, machine (x, y)."""
    return {ref: [_board_xy(*p) for p in pins] for ref, pins in board_pcb()["headers"].items()}


def board(z0: float) -> Part:
    """The DS2 Addon, components down (parts.top.ds2_board turns it over onto its carrier): z0
    is the laminate's lower (component-side) face, the solder side is at z0 + BOARD_T. Pin headers (2.54 mm, vertical) are drawn from
    the KiCad footprints: 2.5 plastic + pins to 8.5 below the board, 3 mm tails above."""
    x_hi = P.BOARD_W / 2

    def env():
        return box(-x_hi, x_hi, P.BOARD_Y0, P.BOARD_Y0 + P.BOARD_L, z0, z0 + P.BOARD_T)

    at = (-_BOARD_CORNER[1] - x_hi, P.BOARD_Y0 - _BOARD_CORNER[0], z0 + P.BOARD_T)
    b = _placed("ds2_addon/ds2_addon.step", Rot(0, 180, 0) * Rot(0, 0, 90), at, env)
    # The project links no 3D models for its parts: header stand-ins at the real footprints.
    for pins in board_headers().values():
        xs, ys = [p[0] for p in pins], [p[1] for p in pins]
        x0, x1, y0, y1 = min(xs) - 1.27, max(xs) + 1.27, min(ys) - 1.27, max(ys) + 1.27
        b += box(x0, x1, y0, y1, z0 - _HEADER_BODY_H, z0)                                    # plastic
        b += box(x0 + 0.95, x1 - 0.95, y0 + 0.95, y1 - 0.95, z0 - _HEADER_H, z0 - _HEADER_BODY_H)   # pins
        b += box(x0 + 0.95, x1 - 0.95, y0 + 0.95, y1 - 0.95, z0 + P.BOARD_T, z0 + P.BOARD_T + _HEADER_TAIL)
    return b


def board_holes() -> list[tuple[float, float]]:
    """(x, y) of the board's two M3 holes, in the machine frame (from the KiCad footprints)."""
    return sorted((_board_xy(*h) for h in board_pcb()["holes"]), key=lambda p: p[1])


def counts_per_mm() -> float:
    return 4 * P.ENC_PPR / (P.PULLEY_TEETH * P.GT2_PITCH)




# --- TB6600 driver (CONSOLE + ELECTRONICS package) ---------------------------------------
# Stage 2: the TB6600 lies fins-down in the plinth's RR bay at params.TB6600_BOX; its pose
# lives in vitamins_console.tb6600(). This name stays for older callers.
def driver() -> Part:
    from vitamins_console import tb6600
    return tb6600()
