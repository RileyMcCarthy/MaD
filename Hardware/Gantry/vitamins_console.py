"""Bought parts for the console and the electronics bays (stage 2, spec 4 and 10).

Real models where the repo has one (MaD Edge v0.3, TB6600); everything else is an envelope
of its maker's drawing, and where a maker leaves a number open, params gives the range the
printed parts take. A model dropped into models/<name>/ later is picked up by `_placed`,
but its pose must then be checked against the envelope.

The front controls sit on the 45-degree bevel. They are built in a bevel frame:
u = +X, v = up the slant, w = out of the outer bevel face (w = 0 on the outer surface,
w = -WALL_PANEL on the inner face), centred on (x, CTRL_YZ).
"""

import math
from dataclasses import dataclass
from functools import lru_cache

from build123d import Cylinder, Location, Part, Plane, Pos, Rot, Vector

from geom import box, cyl_x, cyl_y
import params as P
from vitamins import _model, _placed

SQ = math.sqrt(0.5)
N_OUT = Vector(0.0, -SQ, SQ)        # out of the bevel face
T_UP = Vector(0.0, SQ, SQ)          # up the slant
WALL = P.WALL_PANEL
FLOOR_TOP = P.FLOOR_Z0 + P.FLOOR_T  # -40


# --- the bevel frame ------------------------------------------------------------------
def bevel_plane(x: float, w: float = 0.0, v: float = 0.0) -> Plane:
    """Plane on the outer bevel face at control x: local X = u, local Y = v (up the slant),
    local Z = w (outward)."""
    o = Vector(x, *P.CTRL_YZ) + N_OUT * w + T_UP * v
    return Plane(origin=o, x_dir=(1, 0, 0), z_dir=N_OUT)


def on_bevel(x: float, shape: Part) -> Part:
    """`shape`, drawn in the bevel frame (u, v, w), placed at control x."""
    return Location(bevel_plane(x)) * shape


def bevel_point(x: float, u: float = 0.0, v: float = 0.0, w: float = 0.0) -> tuple[float, float, float]:
    p = Vector(x + u, *P.CTRL_YZ) + T_UP * v + N_OUT * w
    return (p.X, p.Y, p.Z)


def lcyl(d: float, w0: float, w1: float, u: float = 0.0, v: float = 0.0) -> Part:
    """Cylinder along w (local frame)."""
    return Pos(u, v, (w0 + w1) / 2) * Cylinder(d / 2, abs(w1 - w0))


def lbox(u0: float, u1: float, v0: float, v1: float, w0: float, w1: float) -> Part:
    """Box in the local frame."""
    return box(u0, u1, v0, v1, w0, w1)


# --- FR: E-stop (Schneider XB5AS8445, 1 NO + 1 NC) on its bought yellow legend, NavKey --
def estop_local() -> Part:
    """The red head after Schneider's XB5AS8445 sheet: a dia-40 mushroom, its top 39.5 in front
    of what it is clamped on, here the legend. Its collar's diameter is not published
    (ESTOP_COLLAR_D is drawn); the neck goes through the legend and the panel. Schneider
    XB5AS8445 (1 NO + 1 NC), or an XB5AS8444 (2 NC) with one NC swapped for a ZBE-101 NO
    block: the NC (direct opening) is in K1's coil chain, the NO feeds the firmware's E-stop
    sense on J13, which rests open while the stop is released (an NC there would hold
    FAULT_ESD_SWITCH for good)."""
    hd, top = P.ESTOP_HEAD
    t = P.ESTOP_LEGEND_T
    head = lcyl(P.ESTOP_COLLAR_D, t, top - 15.0) + lcyl(hd, top - 15.0, top)
    neck = lcyl(P.ESTOP_CUT_D - 0.4, -WALL, t)                  # through the panel and the legend
    return head + neck


def estop() -> Part:
    return on_bevel(P.ESTOP_X, estop_local())


def xb5_block_local(behind: float = P.XB5_BEHIND) -> Part:
    """An XB5's fixing collar and contact blocks behind the panel, after Schneider's sheets:
    XB5_BODY across, `behind` deep from the panel's rear face (one row of blocks: 43). The
    E-stop's two blocks stand side by side on the collar, so 1 NO + 1 NC is no deeper than
    the RESET's one."""
    bu, bv = P.XB5_BODY
    return lbox(-bu / 2, bu / 2, -bv / 2, bv / 2, -WALL - behind, -WALL)


def estop_block_local() -> Part:
    """The E-stop's collar and contact blocks: a separate dark part, so the bay renders show
    the black blocks, not a red one."""
    return xb5_block_local()


def estop_block() -> Part:
    return on_bevel(P.ESTOP_X, estop_block_local())


def estop_legend_local(t: float = P.ESTOP_LEGEND_T, bore_d: float = P.ESTOP_LEGEND_BORE) -> Part:
    """Schneider ZBY9101, the unmarked yellow dia-60 legend for Harmony XB4/XB5 emergency
    stops (bought): a flat disc on the outer bevel face, clamped under the head's collar. Its
    thickness and its bore are not published: it is drawn ESTOP_LEGEND_T thick with a plain
    bore, and takes any of ESTOP_LEGEND_T_RANGE and ESTOP_LEGEND_BORE_RANGE."""
    return lcyl(P.ESTOP_LEGEND_D, 0.0, t) - lcyl(bore_d, -1.0, t + 1.0)


def estop_legend() -> Part:
    return on_bevel(P.ESTOP_X, estop_legend_local())


NAVKEY_PCB_W = -WALL - P.NAVKEY_BOSS[1] - P.NAVKEY_MASK[0]      # the board's front face: wall, bosses, mask
NAVKEY_HOLE_D = 3.0                                             # the board's own mounting holes (the listings)


def navkey_holes(board: str = P.NAV_BOARD) -> list[tuple[float, float]]:
    """(u, v) of the dial board's four mounting holes, on its NAV_HOLES pitch."""
    hu, hv = (d / 2 for d in P.NAV_HOLES[board])
    return [(su * hu, sv * hv) for su in (-1, 1) for sv in (-1, 1)]


def navkey_local() -> Part:
    """Envelope of the DuPPa I2CNavKey (datasheet fig 1.1 and 1.3): the PCB parallel
    to the bevel behind the bosses and the printed mask (joypad toward the panel), its four
    3 mm holes, the dia-34.4 ring through the cut-out, a JST on the back."""
    a, b, t = P.NAVKEY_PCB
    pcb = lbox(-a / 2, a / 2, -b / 2, b / 2, NAVKEY_PCB_W - t, NAVKEY_PCB_W)
    for hu, hv in navkey_holes():
        pcb -= lcyl(NAVKEY_HOLE_D, NAVKEY_PCB_W - t - 0.1, NAVKEY_PCB_W + 0.1, hu, hv)
    dial = lcyl(P.NAVKEY_DIAL[0], NAVKEY_PCB_W, NAVKEY_PCB_W + P.NAVKEY_DIAL[1])
    jst = lbox(-6.0, 6.0, -12.0, -6.0, NAVKEY_PCB_W - t - 6.0, NAVKEY_PCB_W - t)
    return pcb + dial + jst


def navkey() -> Part:
    return on_bevel(P.NAVKEY_X, navkey_local())


def navkey_washers() -> Part:
    """Four M2 washers, ISO 7089 (5 mm), one under each screw head on the board's back: an M2
    cap head (dia 3.8) alone would bear on a 0.4 mm rim round a 3 mm hole."""
    bore, d, t = P.NAVKEY_WASHER
    back = NAVKEY_PCB_W - P.NAVKEY_PCB[2]
    out = None
    for hu, hv in navkey_holes():
        w = lcyl(d, back - t, back, hu, hv) - lcyl(bore, back - t - 0.1, back + 0.1, hu, hv)
        out = w if out is None else out + w
    return on_bevel(P.NAVKEY_X, out)


# --- FL: RESET (Schneider XB5AA61, blue flush) and the power rocker (E-Switch RA1113112R)
def reset_local() -> Part:
    """The blue flush head after Schneider's XB5AA61 sheet (head ZB5AA6): a dia-28.5 bezel, 9
    in front of the panel, and the neck through the panel."""
    return lcyl(P.XB5_BEZEL_D, 0.0, P.RESET_HEAD_H) + lcyl(P.RESET_CUT_D - 0.4, -WALL, 0.0)


def reset_button() -> Part:
    return on_bevel(P.RESET_X, reset_local())


def reset_block_local() -> Part:
    """The RESET's collar and its one NO contact block: a separate dark part, like the
    E-stop's, so the bay shows a black block and only the head is blue."""
    return xb5_block_local()


def reset_block() -> Part:
    return on_bevel(P.RESET_X, reset_block_local())


def rocker_local() -> Part:
    """E-Switch RA1113112R after its drawing: bezel on the outer face, body behind."""
    bu, bv, bt = P.ROCKER_BEZEL
    cu, cv, cd = P.ROCKER_BODY
    return lbox(-bu / 2, bu / 2, -bv / 2, bv / 2, 0.0, bt) + lbox(-cu / 2, cu / 2, -cv / 2, cv / 2, -cd, 0.0)


def rocker() -> Part:
    return on_bevel(P.ROCKER_X, rocker_local())


# --- RL: the MaD Edge board (v0.3 carrier) -----------------------------------------------
def edge_xy(x: float, y: float) -> tuple[float, float]:
    """A point given in the spec's Edge pose, moved to where the board actually sits."""
    return x + P.EDGE_DX, y


def edge_kicad(kx: float, ky: float) -> tuple[float, float]:
    """KiCad board coordinates -> machine (x, y)."""
    return edge_xy(ky + P.EDGE_POSE[0], kx + P.EDGE_POSE[1])


EDGE_Z0 = P.EDGE_POSE[2]                         # board underside
EDGE_TOP = EDGE_Z0 + P.EDGE_PCB_T                # board top in the model

# The connectors a builder plugs with the RL lid off, KiCad position -> machine (x, y).
EDGE_CONNECTORS = {ref: getattr(P, f"{ref}_KICAD") for ref in (
    "J1", "J2", "J4", "J5", "J6", "J7", "J8", "J9", "J13", "J14", "J15", "J16", "J17", "J19", "J20", "J21", "J25")}
EDGE_PLUG_Z = EDGE_TOP + P.EDGE_PLUG_H           # where the cores leave a mated housing


def edge_connector(ref: str) -> tuple[float, float]:
    return edge_kicad(*EDGE_CONNECTORS[ref])


def edge_plug(ref: str) -> tuple[float, float, float]:
    """The point the harness's strain relief is measured from at connector `ref`."""
    return (*edge_connector(ref), EDGE_PLUG_Z)


def edge_board_envelope() -> Part:
    x0, y0 = edge_xy(-118.85, 26.0)
    x1, y1 = edge_xy(-25.5, 170.14)
    return box(x0, x1, y0, y1, EDGE_Z0, EDGE_TOP)


@lru_cache(maxsize=1)
def edge_board() -> Part:
    """models/mad_edge_v03/mad_edge.step: kicad-cli (KiCad 9.0.6) `pcb export step --subst-models`
    of origin/main's Hardware/EdgeBoard/KiCad/MaD_Edge.kicad_pcb (v0.3, #309). J4, J14 and SW1
    name 3D models the stock KiCad library lacks; the export used the project's own Micro-Fit
    STEPs (with J9's and J15's transforms) and KiCad 9's PTS645 SMT model for them. It includes
    the J3 card-edge socket, not the P2."""
    x, y, z, a = P.EDGE_POSE
    return _placed(P.EDGE_MODEL, Rot(0, 0, a), (x + P.EDGE_DX, y, z), edge_board_envelope)


def edge_holes() -> list[tuple[float, float]]:
    return [edge_xy(x, y) for x, y in P.EDGE_HOLES]


def p2_module() -> Part:
    """P2-EC (1.45 x 2.04 in per Parallax) in the J3 socket, its thickness and its seat's
    height drawn: no printed part stands within P2_ROOM of it. Its microSD edge is reached
    from above with the RL lid off: nothing is built over the card."""
    cx, cy = edge_kicad(*P.J3_KICAD)
    t, l, _ = P.P2_CARD
    z0 = EDGE_Z0 + 20.17                         # the J3 socket's top in the STEP: the card below is in the socket
    return box(cx - t / 2, cx + t / 2, cy - l / 2, cy + l / 2, z0, p2_top())


def p2_top() -> float:
    """The card's top, on a board of the usual thickness."""
    return EDGE_Z0 + P.EDGE_PCB_T_RANGE[0] + P.P2_TOP_ABOVE_PCB


# --- RL: the host ports' boards, held by the usb_block over the Edge ----------------------------
SOCKET_X = P.USB_SOCKET_X + WALL                     # the socket plate's inner face: each board's front edge bears on it
HOST_PORT = {"ctrl_adapter": "ctrl", "prop_plug": "prog"}


@dataclass(frozen=True)
class HostBoard:
    """A host port's board as its maker draws it, lying component face down along X with its
    front edge on the socket plate's inner face: the PCB (wide, long, thick), the receptacle
    (shell wide, high, deep; its axis over the component face; its mouth past the front edge)
    and the tallest thing on the component face. Each of `thick`, `mouth` and `tall` is
    (drawn, least, most): what the usb_block is drawn with and the range it takes."""
    port: str
    wide: float
    long: float
    thick: tuple[float, float, float]
    shell: tuple[float, float, float]
    axis: float
    mouth: tuple[float, float, float]
    tall: tuple[float, float, float]

    @property
    def y(self) -> tuple[float, float]:
        return P.USB_SOCKET_Y - self.wide / 2, P.USB_SOCKET_Y + self.wide / 2

    @property
    def x(self) -> tuple[float, float]:
        """The PCB's front and rear edges."""
        return SOCKET_X, SOCKET_X + self.long

    @property
    def face(self) -> float:
        """z of the component face, which looks down: the board's datum, the socket's axis
        below it."""
        return P.USB_SOCKET_Z[self.port] + self.axis

    def pcb(self, thick: float | None = None) -> Part:
        t = self.thick[0] if thick is None else thick
        return box(*self.x, *self.y, self.face, self.face + t)

    def socket(self, mouth: float | None = None, off: tuple[float, float] = (0.0, 0.0)) -> Part:
        """The receptacle's shell, its mouth `mouth` past the front edge and its axis `off`
        (across, up) from where the maker's drawing puts it."""
        m = self.mouth[0] if mouth is None else mouth
        w, h, d = self.shell
        y, z = P.USB_SOCKET_Y + off[0], P.USB_SOCKET_Z[self.port] + off[1]
        return box(SOCKET_X - m, SOCKET_X - m + d, y - w / 2, y + w / 2, z - h / 2, z + h / 2)


def host_board(name: str) -> HostBoard:
    """'ctrl_adapter': the Adafruit 5335, its 1.6 PCB known to +-0.16 and its receptacle the
    tallest part. 'prop_plug': the Parallax 32201, whose PCB thickness and height over all
    are ranges; what stands on its component face is the height over all less the PCB."""
    if name == "ctrl_adapter":
        w, length, t = P.CTRL_ADAPTER
        top = P.USB_C_AXIS_ABOVE_PCB + P.USB_C_SOCKET[1] / 2
        return HostBoard("ctrl", w, length, (t, t - 0.16, t + 0.16), P.USB_C_SOCKET, P.USB_C_AXIS_ABOVE_PCB, P.USB_C_MOUTH,
                         (top, top - 0.15, top + 0.15))
    w, length, _ = P.PROP_PLUG
    (t, t0, t1), (h, h0, h1) = P.PROP_PLUG_PCB_T, P.PROP_PLUG_OVER_ALL
    return HostBoard("prog", w, length, P.PROP_PLUG_PCB_T, P.MICROB_SOCKET, P.MICROB_AXIS_ABOVE_PCB, P.MICROB_MOUTH,
                     (h - t, h0 - t1, h1 - t0))


def host_socket(port: str) -> tuple[float, float, float]:
    """Where a host cable's plug meets its socket ('ctrl' or 'prog'): on the socket plate's
    outer face, on the socket's axis. The plug's overmold lies from there toward -X."""
    return P.USB_SOCKET_X, P.USB_SOCKET_Y, P.USB_SOCKET_Z[port]


def prop_header() -> tuple[float, float, float, float, float, float]:
    """(x0, x1, y0, y1, z0, z1) of the Prop Plug's 4-way socket J2: on the component face at
    the end away from the USB, hanging past the PCB's edge by what Parallax's length over
    the connectors leaves it."""
    b = host_board("prop_plug")
    w, h, length, _ = P.PROP_HEADER
    x1 = SOCKET_X + P.PROP_PLUG[2] - b.mouth[0]
    return x1 - length, x1, P.USB_SOCKET_Y - w / 2, P.USB_SOCKET_Y + w / 2, b.face - h, b.face


def ctrl_adapter() -> Part:
    """Adafruit 5335 CP2102N Friend (Silicon Labs 10C4:EA60, 3.3 V logic), the CTRL port: a
    different VID:PID from the Prop Plug's, so the app tells the two apart. After its board
    file: the PCB with its two holes and round corners at the USB end, and the USB-C
    receptacle, in the usb_block component face down, its receptacle in the plate's upper
    window (any USB-C data cable plugs in from outside). Wired by its pads at the far end to
    J4 by a Micro-Fit 2x3 lead: 3V -> J4.1 RPI_3V3, RX <- J4.2 RPI_TX, TX -> J4.3 RPI_RX,
    GND -> J4.6. J4.1 takes the board's 3V pad (its 3.3 V regulator), never a 5 V pin: at
    5 V the isolator's input threshold (0.7 x VCC) is above the adapter's 3.3 V high."""
    b = host_board("ctrl_adapter")
    d, in_y, in_x = P.CTRL_HOLES
    board = b.pcb()
    for y in (b.y[0] + in_y, b.y[1] - in_y):
        board -= Pos(SOCKET_X + in_x, y, b.face + b.thick[0] / 2) * Cylinder(d / 2, b.thick[0] + 0.2)
    return board + b.socket()


def prop_plug() -> Part:
    """Parallax Prop Plug 32201 Rev E (FT231X, 0403:6015), the PROG port: in the usb_block
    component face down, its Micro-B in the plate's lower window (any Micro-B data cable
    plugs in from outside, the other way up). Its 4-way socket J2 at the far end takes a
    jumper ribbon to the Edge's J1; its pins are labelled on both faces. After Parallax's
    guide and the two connectors' drawings."""
    b = host_board("prop_plug")
    return b.pcb() + b.socket() + box(*prop_header())


def prop_plug_socket() -> tuple[float, float, float]:
    """Where the ribbon to J1 enters the Prop Plug's 4-way socket: the middle of its +X end,
    on its axis."""
    _, x1, y0, y1, _, z1 = prop_header()
    return (x1, (y0 + y1) / 2, z1 - P.PROP_HEADER[3])


def ctrl_pads() -> tuple[float, float, float]:
    """Where the lead to J4 leaves the CP2102N Friend: the middle of its +X end, on the PCB's
    bare face, which looks up. Its four cores are soldered in from that face."""
    b = host_board("ctrl_adapter")
    return (b.x[1], P.USB_SOCKET_Y, b.face + b.thick[0])


# --- RL: the carrier's bought parts (the drive-side DC-DCs) ------------------------------------
CARRIER_WALL_X = -(P.PLINTH_HALF - WALL)                    # -172: the outer side wall's inner face
CARRIER_BACK_X = CARRIER_WALL_X + P.RL_CARRIER_PAD          # -166: the carrier's back, on the wall pads
CARRIER_X = CARRIER_BACK_X + P.RL_CARRIER_T                 # -163: its module face (the modules stand out to +X)


def _sip(c: tuple[float, float], size: tuple[float, float, float]) -> Part:
    """A SIP8 module lying on its broad face on the carrier, its marked face away from it
    (length along Y, height along Z), its pins (params.DCDC_PINS, on 2.54, pin 1 at the -Y
    end) up out of the top edge in a row DCDC_PIN_ROW in from the marked face."""
    cy, cz = c
    l, t, h = size
    body = box(CARRIER_X, CARRIER_X + t, cy - l / 2, cy + l / 2, cz - h / 2, cz + h / 2)
    px = CARRIER_X + t - P.DCDC_PIN_ROW
    for y in dcdc_pin_y(cy).values():
        body += box(px - 0.3, px + 0.3, y - 0.3, y + 0.3, cz + h / 2 - 0.1, cz + h / 2 + P.DCDC_PIN_L)
    return body


SIP_PITCH = 2.54


def dcdc_pin_y(cy: float) -> dict[int, float]:
    """y of each of a SIP8 module's pins, the eight positions centred on its length."""
    return {k: cy + (k - 4.5) * SIP_PITCH for k in P.DCDC_PINS}


def dcdc_5v() -> Part:
    """Mean Well SPBW03F-05 (Traco TMR 3-2411 the same; RECOM RS3-2405S only after the bench
    check, it wants 10 % load): 24 -> 5 V 3 W, isolated and REGULATED, fed from SW (after the
    rocker and F2, before K1) so an E-stop never blinds the drive side. Output to J21.1
    (SC_5V), 0 V to J21's EN_GND. SC_5V supplies U24, an AM26LS31C, whose supply may not pass
    5.25 V."""
    return _sip(P.RL_DCDC_5V_YZ, P.DCDC_5V)


def dcdc_12v() -> Part:
    """Mean Well SPBW03F-12 (Traco TMR 3-2412, RECOM RS3-2412S the same): 24 -> 12 V 3 W
    (250 mA), isolated, fed from SW (after the rocker and F2, before K1). Output to J25.1
    (VIN, the encoder's supply through the board's 0.2 A PTC), 0 V to J25.3 (EN_GND). 3 W:
    the Taiss draws up to ~100 mA."""
    return _sip(P.RL_DCDC_12V_YZ, P.DCDC_12V)


# --- RR: TB6600, DIN rail, K1, F1, F2, inrush resistor, Wagos, the 24 V jack ----------------
def tb6600_envelope() -> Part:
    x0, x1, y0, y1, z0, z1 = P.TB6600_BOX
    return box(x0, x1, y0, y1, z0, z1)


@lru_cache(maxsize=1)
def tb6600() -> Part:
    """models/tb6600 (length along model Y +-48, depth model X -30.5..40 with every terminal
    on +X, fins model z -12..-1, cover to 25.5). Rot(0, 0, -90) takes model (x, y, z) to
    (y, -x, z): length along X, terminals toward -Y, fins down.

    Its six signal terminals, from the Edge's isolated drive side (J21):
    PUL+ from J21.2 and PUL- from J21.3, DIR+ from J21.5 and DIR- from J21.4: U24's line
    driver pairs, no common wire. ENA+ from J21.1 (SC_5V) and ENA- from J21.7, with the Edge's
    JP1 on pads 2-3 (SINK): Q1's open collector then sinks the enable optocoupler's current
    (about 10 mA through the driver's own resistor; no printed part depends on it).
    On pads 1-2 (TTL) IC14's own output would have to source it, and that output is specified
    at 4 mA (15 mA absolute maximum: the Edge's readme). EN_GND (J21.8, J21.9) goes to no
    driver terminal: it is the 5 V module's 0 V.
    A TB6600 is OFF while its enable input carries current (the bench drive held off with the
    firmware's enable pin high and moved with it low), so the machine profile needs
    'Drive Enable Active Low'. Which terminal block is where along the face is taken, not read
    from a drawing (params.TB6600_TERMINAL_X): the driver's arrival check reads it off the case."""
    x0, x1, y0, y1, z0, z1 = P.TB6600_BOX
    return _placed("tb6600/tb6600.step", Rot(0, 0, -90), ((x0 + x1) / 2, y0 + 40.0, z0 + 12.0), tb6600_envelope)


DIN_SLOT_IN = 5.5                                   # each rail screw this far into its slot from the slot's -X end


def din_rail() -> Part:
    """TS35 x 7.5 top-hat rail, 1 mm steel, standing on the RR floor."""
    x0, x1, yc = P.DIN_RAIL
    z0 = FLOOR_TOP
    r = box(x0, x1, yc - 13.5, yc + 13.5, z0, z0 + 1.0)
    for s in (-1, 1):
        r += box(x0, x1, yc + s * 12.5, yc + s * 13.5, z0, z0 + 7.5)
        r += box(x0, x1, yc + s * 13.5, yc + s * 17.5, z0 + 6.5, z0 + 7.5)
    sw, sl, _ = P.DIN_RAIL_SLOT
    for sx in P.DIN_RAIL_SCREW_X:                       # one web slot per screw, the screw DIN_SLOT_IN into it
        r -= box(sx - DIN_SLOT_IN, sx - DIN_SLOT_IN + sl, yc - sw / 2, yc + sw / 2, z0 - 0.1, z0 + 1.1)
    return r


RAIL_TOP = FLOOR_TOP + 7.5


def din_washers() -> Part:
    """The two washers under each DIN rail screw's head (params.DIN_WASHERS): an ISO 7093-1 M3
    on the web spans the rail's 6.3 mm slot, which a cap head (dia 5.5) would drop into, and
    an ISO 7089 M3 on it makes up the stack that keeps the screw's tip inside the floor."""
    out = None
    for sx in P.DIN_RAIL_SCREW_X:
        z = FLOOR_TOP + 1.0                             # on the rail's web
        for d, t in P.DIN_WASHERS:
            w = Pos(sx, P.DIN_RAIL[2], z + t / 2) * Cylinder(d / 2, t)
            w -= Pos(sx, P.DIN_RAIL[2], z + t / 2) * Cylinder(P.CLR["M3"] / 2 - 0.1, t + 0.2)
            out = w if out is None else out + w
            z += t
    return out


def k1_relay() -> Part:
    """Finder 38.52.7.024.0050 on the rail, after the 38 Series outline drawing."""
    w, l, h = P.K1_SIZE
    yc = P.DIN_RAIL[2]
    return box(P.K1_X0, P.K1_X0 + w, yc - l / 2, yc + l / 2, RAIL_TOP, RAIL_TOP + h)


def _fuse_terminal(x0: float) -> Part:
    """Phoenix UT 4-HESI (5X20) 3046032 after its drawing."""
    w, l, h = P.F1_SIZE
    yc = P.DIN_RAIL[2]
    return box(x0, x0 + w, yc - l / 2, yc + l / 2, RAIL_TOP, RAIL_TOP + h)


def f1_fuse() -> Part:
    """F1, T3.15A 5x20 in a Phoenix UT 4-HESI (5X20) fuse terminal on the motor branch
    (node P -> K1 11)."""
    return _fuse_terminal(P.F1_X0)


def f2_fuse() -> Part:
    """F2, T2A 5x20 in a second DIN fuse terminal, on SW right after the rocker: it feeds J2,
    the K1 coil chain, the two DC-DCs and the sense loops (wire behind it may be 0.25 mm2).
    A T1A would fatigue-blow on the Edge's input-capacitor inrush."""
    return _fuse_terminal(P.F2_X0)


def r_inrush() -> Part:
    """2.2 ohm 3 W wirewound (a Vishay AC03-class axial, drawn at the largest body) in series
    with TB6600 V+ after K1 11-14: it holds K1's closing peak into the driver's bulk capacitor
    to ~11 A (from 66-145 A) for ~1 V and ~0.5 W while running. Lead stubs only; the rest is
    harness."""
    l, d, lead = P.R_INRUSH
    x, y, z = P.R_INRUSH_XYZ
    r = cyl_x(x - l / 2, x + l / 2, y, z, d)
    return r + cyl_x(x - l / 2 - lead, x + l / 2 + lead, y, z, 0.8)


WAGO_FIT = 0.3                                     # a Wago's pocket is this much larger than the Wago


def wago_cells() -> list[tuple[float, float]]:
    """(x, y) centres of the Wago 221 in their holder: WAGO_GRID along X and Y, WAGO_GAP of
    holder between neighbours."""
    w, h, _ = P.WAGO_221
    cx, cy = P.WAGO_HOLDER_C
    nx, ny = P.WAGO_GRID
    px, py = w + WAGO_FIT + P.WAGO_GAP[0], h + WAGO_FIT + P.WAGO_GAP[1]
    return [(cx + (i - (nx - 1) / 2) * px, cy + (j - (ny - 1) / 2) * py) for i in range(nx) for j in range(ny)]


WAGO_Z0 = FLOOR_TOP + 2.0                          # on the holder's 2 mm base


def wagos() -> Part:
    """Junction X1: eight WAGO 221-413 (18.7 x 8.3 x 18.6, WAGO data) standing wire-entries up
    in the holder. Two carry SW (after F2), three 0 V, and three the relay chain's joints
    (N1: E-stop NC to the upper ESD switch; N2: upper to lower ESD switch; N3: lower ESD
    switch to RESET and K1 21), so every device lead ends in a lever and lifts out alone.
    Levers face +-Y."""
    w, h, d = P.WAGO_221
    out = None
    for x, y in wago_cells():
        b = box(x - w / 2, x + w / 2, y - h / 2, y + h / 2, WAGO_Z0, WAGO_Z0 + d)
        out = b if out is None else out + b
    return out


# The jack's pose follows from the harness's rules, so it lives with the jack. Each core leaves a lug's tip toward -X
# and turns on its forming bend (LEAD_FORM) onto a level saddle on the spoke-side wall beside it (RR-J1 north of the
# jack, RR-J2 south): the tips stand that saddle's cable line, the forming bend and TIE_EASE east of the wall. The
# brick's plug lies on the axis toward +X; its lead turns its least bend (6 x the largest lead) toward the rear wall
# and runs TIE_CLEAR straight into the middle of RR-M1, whose far post stands on the rear wall's inner face.
JACK_CORE_X = P.SEAM + WALL + P.TIE_BRIDGE[2] + P.TIE_BRIDGE[3] + P.HOOKUP_D[0.75] / 2   # a core's centre on RR-J1/J2
BRICK_BEND = 6.0 * P.BRICK_LEAD[1]
# The spoke-side wall's notch bridge north of the jack (the plinth's TB-RR-W5, at the y 140 notch's south quarter
# point) keeps TIE_ROOM clear beyond its bar, over the bar and both posts; the jack's lugs reach under it, so they
# stand south of that room.
JACK_ROOM_CLEAR = 0.3                          # the room is itself an allowance; more would thin the fin under the flange
JACK_Y_MAX = (P.NOTCH_SPOKE_Y[1] - P.NOTCH[0] / 4 - P.TIE_BRIDGE[0] / 2 - P.TIE_POST - JACK_ROOM_CLEAR
              - P.DC_JACK_BEHIND[0] / 2)


def jack_axis() -> tuple[float, float, float]:
    """(x of the PJ-005A's flange face, y and z of its axis), in the jack_block's fin."""
    tips = JACK_CORE_X + P.LEAD_FORM[0.75] + P.TIE_EASE
    m1 = P.PLINTH_HALF - WALL - P.TIE_BRIDGE[0] / 2 - P.TIE_POST
    return tips + P.DC_JACK_BEHIND[2], min(m1 - P.TIE_CLEAR - BRICK_BEND, JACK_Y_MAX), P.DC_JACK_Z


def jack_cups() -> tuple[float, float, float]:
    """Where the cores leave the jack: its solder lugs' tips, on its axis."""
    x, y, z = jack_axis()
    return x - P.DC_JACK_BEHIND[2], y, z


def jack_mouth() -> tuple[float, float, float]:
    """The bushing's tip, on its axis: where the brick's plug butts."""
    x, y, z = jack_axis()
    return x + P.DC_JACK_BUSH[1], y, z


def dc_inlet() -> Part:
    """Same Sky PJ-005A panel jack after its rev 1.09 drawing, in the jack_block's fin facing
    +X: the bushing through the fin's panel, the washer and the nut on it on the plug's side;
    the body and its three solder lugs on the other side (1 centre pin +24 V, 2 sleeve 0 V,
    3 break, not connected). The brick is a Mean Well GST60A24-P1J (60 W, LPS, a 5.5 x 2.1 mm
    barrel plug): about 15 W is drawn, and a source under 100 VA keeps the PETG box an LPS
    enclosure."""
    fl, y, z = jack_axis()
    tip = fl + P.DC_JACK_BUSH[1]
    panel_out = fl + P.DC_JACK_PANEL
    lw, lh, ld, body = P.DC_JACK_BEHIND
    lugs_x = fl - body
    (wd, wt), (nd, nt) = P.DC_JACK_WASHER, P.DC_JACK_NUT
    jack = cyl_x(fl, tip, y, z, P.DC_JACK_BUSH[0]) + cyl_x(lugs_x, fl, y, z, P.DC_JACK_BODY_D)
    jack += box(fl - ld, lugs_x + 0.1, y - lw / 2, y + lw / 2, z - lh / 2, z + lh / 2)
    jack += cyl_x(panel_out, panel_out + wt, y, z, wd) + cyl_x(panel_out + wt, panel_out + wt + nt, y, z, nd)
    return jack


def models_used() -> dict[str, bool]:
    """Which parts here come from a real downloaded model."""
    return {"mad_edge": _model(P.EDGE_MODEL) is not None,
            "tb6600": _model("tb6600/tb6600.step") is not None}


__all__ = ["bevel_plane", "on_bevel", "bevel_point", "estop", "estop_block", "estop_legend", "estop_legend_local",
           "navkey", "navkey_holes", "navkey_washers", "reset_button", "reset_block", "rocker", "edge_board",
           "edge_holes", "edge_connector", "edge_plug",
           "p2_module", "p2_top", "prop_plug", "prop_plug_socket", "prop_header", "ctrl_pads", "HostBoard", "host_board",
           "host_socket", "ctrl_adapter", "xb5_block_local", "dcdc_5v",
           "dcdc_12v", "tb6600", "din_rail", "din_washers", "k1_relay", "f1_fuse", "f2_fuse", "r_inrush", "wagos",
           "wago_cells", "dc_inlet"]
