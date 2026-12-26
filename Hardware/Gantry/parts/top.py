"""The head: the arm on the column's top and its corner bracket, the load-cell saddle with the
cell leads' clamp, the DS2 Addon's carrier on the arm, the cable cover behind the column, and
the head cap that closes over them. The -X top plate that locates the arm on the column is
in frame.py.

Requirements 24, 29-31, 38-40, 50, 62, 64-68.
- The arm runs y ARM_FRONT..ARM_REAR; an extruded corner bracket under its rear ties it to the
  column's back face (a metal tension tie 60 mm behind the column's front edge).
- The cell plate is a saddle: a ring round the arm's front end. Its base clamps the cell's
  fixed end under the arm; its strap bears down on the arm's top. The cell's moment therefore
  bears on aluminium in compression (the strap on the arm's top at the front, the base on its
  underside at the rear), not on one screw in tension. It is the machine's one adjustable
  joint: set with the alignment gauge in both grips, clamped by two screws that pull in Z only.
- The DS2 Addon sits components-up on a carrier bolted to the arm's top slot. The carrier
  holds the board, the cell leads' tie beside J2 and the force cable's ties behind J1, so the
  plugs and their strain relief stay on the arm when the cap comes off.
- The arm's sides are clad in one plane: the saddle's cheeks at its front end, then the top
  plate on -X and the cable cover's wall on +X. The head cap is the head: one box from the
  arm's underside up, ceiling-down in print, its walls a reveal outside that cladding and the
  saddle's front wall. It hides the arm, the carrier, the top plate's finger and every screw
  on the arm's sides, and carries nothing.
- The cable cover hides the arm bracket and takes the force cable and the encoder's cord into
  the column's back slot; its tail runs down the column's back until both are in the slot.
- Wiring: the cell's leads are clamped on the saddle (the cell's fixed end), rise behind its
  +X cheek and beside the arm to a tie on the carrier, and turn over into J2 (cell_lead_path);
  the force cable lies on the carrier's fin, over the arm's end on its least bend, down the
  cover's slope past a tie saddle on the top plate's tab, into the slot (force_cable_path);
  the encoder's own cord comes from the drive's pod round the column's rear edge inside the cover
  (enc_lead_path). harness_anchors() lists the tie points, harness_channels() the covered ways.
- The measured profile has R4.5 corners: every face that bears on the arm or the column does
  so on a flat (saddle_bearing, cover_lips, frame.top_plate_datums, frame.rail_jig_bearing).
"""

import math

from build123d import Box, Cone, Location, Part, Plane, Polygon, Pos, Rot, Text, extrude, fillet

from geom import bore, box, cyl_x, cyl_z, hex_corner, prism_x, prism_z, rprism
from hardware import Fastener as F, tnut_length
import params as P
import vitamins as V
from .common import NY, NZ, TRAP, X, Y, Z, _with, nut_slot
from .plinth import tie_window

R_S, R_M = P.R_S, P.R_M                      # design language: the only outer radii the head uses...
C_FOOT = P.C_FOOT                            # ...chamfers: bed edge,
C_EDGE = P.C_EDGE                            # visible horizontal edge,
C_SIG = P.C_SIG                              # plinth-lid / head-cap top perimeter
REVEAL = P.REVEAL
CBORE_EXTRA_D, CBORE_EXTRA_H = P.CBORE_EXTRA_D, P.CBORE_EXTRA_H
WORDMARK_H = P.WORDMARK_H
WORDMARK_DEEP = 0.4                          # the wordmark's deboss: two layers of floor behind every stroke's edge

KEY_H = P.SLOT_LIP - 0.8                     # the saddle's key in the arm's bottom slot mouth
KEY_HALF = P.SLOT_OPEN / 2 - P.SADDLE_CLEAR  # ...as free in it as the cheeks are on the arm's sides
SADDLE_IN = P.HALF + P.SADDLE_CLEAR          # saddle cheeks' inner faces
ARM_IN = P.HALF + 0.2                        # cable cover's side walls' inner faces, 0.2 clear of the arm
ARM_OUT = SADDLE_IN + P.CELL_PLATE_CHEEK_T   # both parts' outer faces, and the top plate's: the cladding on the arm's sides
CSK_D = P.CSK_D["M5"] + 0.2                  # a countersink for an ISO 10642 M5, its head just under flush
CELL_CSK_L = P.HEAD_SCREW_L                  # ISO 10642 M5 x 16: 10 mm into the cell, the tip 2.7 mm inside its body
MOUTH = P.SLOT_OPEN / 2                      # a face is flat (and solid) from here out to FLAT_HALF
SLOT_KEY = (P.SLOT_OPEN - 2 * P.FIT, 3.5)    # a locating key in a slot mouth: width (the house fit), depth (off the T-nuts)
SADDLE = "tie saddle"                        # the kinds harness_anchors reports
CLAMP = "clamp"

# The two cables the head takes into the column's back slot: the force link's shielded cable, and the encoder's
# own cord, used as it comes. The cord's way is sized for the largest cord any source ships and laid on its least
# bend; the nominal cord lies on the same centre line.
SIG_D, SIG_R = P.SIGNAL_CABLE_D, P.SIGNAL_CABLE_BEND
SIG_D_MAX = P.SIGNAL_CABLE_D_MAX             # the force cable lies on the carrier's fin at its largest; the nominal on the same line
ENC_D, ENC_R = P.ENC_LEAD_D_MAX, P.ENC_LEAD_BEND
EDGE_FLAT = 0.8                              # where two faces would meet at 45 degrees in a layer of the print, the edge is cut
                                             # back to a flat this wide: two lines, not a fin
CABLE_AIR = 0.3                              # a cable's surface off a face it runs along
SLOT_CAV_Y = P.HALF - (P.SLOT_LIP + P.SLOT_DEPTH) / 2    # the back slot's cavity, its middle
# The cord passes the mouth with 0.55 a side, so it goes in and down the cavity in the middle: under the hooks the
# cavity is only as deep as the cord if the slot is as deep as modelled. The force cable goes in through the mouth's
# -X side, higher up, and steps aside under the -X hook before the cord comes in beside it.
ENC_X = 0.0
FORCE_X = -(MOUTH - SIG_D / 2 - 0.5)         # the force cable through the mouth, 0.5 off the hooks
FORCE_CAV_X = -(P.SLOT_CAVITY_W / 2 - CABLE_AIR - P.SIGNAL_CABLE_D_MAX / 2)   # ...and down the cavity, under the hook,
FORCE_CAV_Y = P.HALF - P.SLOT_LIP - CABLE_AIR - P.SIGNAL_CABLE_D_MAX / 2      # just under the hooks: clear of the web that
                                                                               # runs in from the corner chamber below it
FORCE_STEP_DEG = 20.0                        # its step aside, off the vertical


def _m5(head_to_face: float) -> float:
    """HEAD_SCREW_L for an M5 into a T-nut through `head_to_face` of part, checked as the fit
    tests check it: through the slot lip and the thread the T-nut needs, short of the slot floor.
    One screw for the whole head, rather than the shortest stock length at each joint."""
    n = P.HEAD_SCREW_L
    past = n - head_to_face
    assert past - (P.SLOT_LIP + 0.3) >= P.TNUT_ENGAGE["M5"] and past < P.SLOT_DEPTH, head_to_face
    return n


def _poly(plane: Plane, pts, round_at: dict[int, float], amount: float) -> Part:
    """A polygon on `plane` with only the corners in `round_at` filleted (2D, exact), extruded
    `amount` along the plane normal. For outlines whose other corners must stay sharp."""
    face = Polygon(*pts, align=None)
    for i, r in sorted(round_at.items(), key=lambda kv: -kv[1]):
        px, py = pts[i]
        vs = [v for v in face.vertices() if abs(v.X - px) < 1e-6 and abs(v.Y - py) < 1e-6]
        face = fillet(vs, r)
    return extrude(plane * face, amount=amount, dir=plane.z_dir)


def bed_chamfer(part: Part, up: tuple[int, int, int], d: float = C_FOOT) -> Part:
    """C_FOOT on every edge of the face the part prints on (the face whose outward normal is
    -up, furthest along -up): the elephant-foot relief. Keeps the part (and its fasteners)
    unchanged if OCCT can't do it."""
    from build123d import Vector, chamfer
    u = Vector(*up)
    flat = [f for f in part.faces() if f.geom_type.name == "PLANE" and f.normal_at(f.center()).dot(u) < -0.999]
    if not flat:
        return part
    lo = min(f.center().dot(u) for f in flat)
    edges = [e for f in flat if abs(f.center().dot(u) - lo) < 1e-6 for e in f.edges()]
    try:
        out = chamfer(edges, d)
    except Exception:
        return part
    if not (out.is_valid and len(out.solids()) == 1):
        return part
    out.fasteners = getattr(part, "fasteners", [])
    return out


def _under(at: tuple[float, float, float], normal: tuple[float, float, float]) -> Part:
    """Everything on the side of the plane through `at` that `normal` points away from."""
    big = 400.0
    return Plane(origin=at, z_dir=normal).location * Pos(0.0, 0.0, -big / 2) * Box(big, big, big)


def _xz(pts, y0: float, y1: float, round_at: dict[int, float] | None = None) -> Part:
    """An XZ outline extruded from y0 to y1."""
    return _poly(Plane.XZ.offset(-max(y0, y1)), pts, round_at or {}, abs(y1 - y0))


# =====================================================================================
# The cell saddle
# =====================================================================================
REAR_WALL = 2.0            # the saddle's wall behind the rear screw's pocket
RIB_FRONT = 6.0            # the strap's rib starts this far in front of its screw
CLAMP_HEAD = P.HEAD_H["M3"] + CBORE_EXTRA_H    # the lead clamp's screw head sits this far up inside the saddle's underside
CLAMP_GROOVE_IN = 3.2      # the clamp's groove, from the strap's near end: the lip left in front of it is two full lines
CLAMP_HEEL_L = 2.0         # its heel, along the strap
BAY_WALL = 1.2             # the wall left between the leads' lane beside the cell and the clamp's bay
BAY_FIT = 0.3              # the bay round the strap, and the leads' ways round the leads
GATE_POST = 0.8            # the post the gate's roof starts on in the print: two lines square, snipped out afterwards
LEAD_START = 4.75          # the leads fold back at the sleeve's end: their run beside it is drawn from this far in front of
                           # that end, clear of the 45-degree face that closes the lane


def pod_front() -> float:
    """y of the front face of the drive's pod, which stands beside the saddle on the column's +X side."""
    from . import drive as D
    return D.encoder_cover_box()[2]


def pod_rim() -> float:
    """x of the pod's rim: its open side, toward the column."""
    from . import drive as D
    return D.encoder_cover_box()[0]


def saddle_front() -> float:
    """y of the saddle's front face: the outside of the wall that closes its ring."""
    return P.CELL_PLATE_FRONT - sum(P.SADDLE_END_WALL)


def lead_rise_y() -> float:
    """y of the line the cell's leads rise on, behind the ring's +X cheek: the middle of the
    carrier's front fin, which stands DS2_EDGE behind the ring."""
    return P.CELL_PLATE_CHEEK_Y1 + P.DS2_EDGE + P.TIE_BRIDGE[1] / 2


def clamp_groove() -> float:
    """Depth of the lead clamp's groove: LEAD_CLAMP_NIP shallower than the smallest bundle, so
    the strap grips it before its face lands on the bay's ceiling."""
    return P.CELL_LEAD[0] - P.LEAD_CLAMP_NIP


def lead_way(cell_z0: float) -> dict[str, float]:
    """Where the cell's leads run on the saddle, and the clamp that holds them (requirement
    68: anchored on the cell's FIXED end). They fold back at the end of the cell's potted
    sleeve, run forward beside it in a lane (x_rel), turn into a bay under the base and cross
    the clamp's strap on the line y = yc, then turn up at x = xs, behind the ring's +X cheek,
    and rise beside the arm. The lane, the bay and the turn are inside the saddle, and the
    rise is behind a skin that carries the cheek's outer face on to a reveal in front of the
    pod (CELL_LEAD_CHASE): nothing shows from the front or the sides.

    x_boss  the sleeve's face                      x_lane  the lane's +X wall
    x_rel   the leads' line in the lane: the largest bundle along its +X wall (folded back at the
            sleeve's end, they spring away from the sleeve), where the channel's wall in front hides
            all but a hairline
    xa..xb  the bay (its -X wall, its +X wall)
    x0..x1  the strap (the turn up starts just     ya..yb  the bay, front to rear
            inside x1: lead_turn_x)
    xm, ys  the clamp's M3                         y_door  the roof of the bay's door to the lane, at the ceiling
    y_end   the lane's rear end                    y_skin  the rear end of the cheek's skin
    z       the leads' centre in the strap's groove; seat: the bay's ceiling, which the heel
            bears on; z_nut: the floor of the nut's trap; z_riser: the top of their turn up, from
            where they rise plumb"""
    d, bend = P.CELL_LEAD_D_MAX, P.CELL_LEAD[1]
    sw, skin = P.CELL_LEAD_CHASE
    ln, wd, th = P.LEAD_CLAMP
    _, fixed = V.cell_y()
    xs = ARM_OUT - skin - sw / 2
    yc = lead_rise_y()
    x1 = xs - bend
    x_boss = P.CELL_X + P.CELL_W / 2 + P.CELL_LEAD_SLEEVE
    x_lane = P.CELL_X + P.CELL_W / 2 + P.CELL_LEAD_BOSS[0]
    assert x_lane - x_boss >= d + 2 * BAY_FIT - 1e-9                  # the leads fit beside the sleeve
    seat = cell_z0 + CLAMP_HEAD + th + P.LEAD_CLAMP_HEEL
    z = seat - P.LEAD_CLAMP_HEEL - clamp_groove() + d / 2             # the largest bundle, in the groove of the strap lying flat
    y_far = yc - CLAMP_GROOVE_IN + ln                                 # the strap's heel end
    return {"xs": xs, "yc": yc, "x0": x1 - wd, "x1": x1, "x_boss": x_boss, "x_lane": x_lane, "x_rel": x_lane - d / 2,
            "xa": x_lane + BAY_WALL, "xb": x1 + BAY_FIT, "ya": yc - CLAMP_GROOVE_IN - BAY_FIT, "yb": y_far + BAY_FIT,
            "y_far": y_far, "y_door": yc + bend + BAY_FIT, "y_end": fixed - P.CELL_LEAD_BOSS[1],
            "y_skin": pod_front() - REVEAL, "xm": x1 - wd / 2, "ys": (yc + y_far - CLAMP_HEEL_L / 2) / 2,
            "seat": seat, "z": z, "z_nut": seat + P.LEAD_CLAMP_SKIN, "z_riser": z + P.CELL_LEAD_BEND}


def cell_plate(cell_z1: float, top: float) -> Part:
    """The load cell's fixed end hangs under the arm (top = the arm's underside) on this.

    Load path: the test pull hangs ~70 mm in front of the cell's fixed end. The base clamps
    only the 25 mm next to the fixed end (CELL_PLATE_PAD) and bears up on the arm's underside
    from there back; at the arm's front end two cheeks run up its sides to a strap across its
    top, so the front reaction is the strap pressing DOWN on the arm's top. Both reactions are
    compression on aluminium, on the faces' flats either side of the slot mouths. Walls beside
    the cell (as deep as the cell) keep the base stiff and hide the rear screw's head.

    A wall closes the ring's front, SADDLE_END_WALL off the arm's cut end, so no bare end shows
    under the head cap (requirement 50). Its foot is level with the ceiling of the cell's
    channel, so the cell comes out under it, and from there the saddle's front falls back at
    45 degrees to its underside: a chin that keeps the upper grip's distance (the grip hangs
    on the cell's free end and may touch nothing) and lets the saddle print standing on the
    wall. Behind the ring the base stands a reveal inside its neighbours on the column's
    faces (the top plate on -X, the idler bracket's apron on +X). Where no neighbour is
    beside it, its sides run out to those faces' planes, so the arm's rounded lower edges do
    not show past it: on -X a flange up to a reveal under the top plate's lower edge; on +X a
    rib between the apron's top and the cable cover's wall, a reveal off each and off the
    pod's rim.

    The one adjustable joint (req 39): the cheeks and the key stand SADDLE_CLEAR off the arm
    and both screws clamp in Z (one down through the strap's rib into the top slot, one up
    behind the cell into the bottom slot), so the saddle can be set +-0.5 mm in X and Y and
    +-1 degree in yaw with the alignment gauge in both grips, and tightening does not move it.
    Y's stop is its rear end on the column's front face; nominal is SADDLE_Y_STOP in front of
    that, where the front wall is its gap off the arm's end. The ring is SADDLE_Z_CLEAR taller
    inside than the arm (relieved under the arm, in front of the clamp pad), so it slides on
    whatever the profile's tolerance.

    Fitting: on the bench, drop the lead clamp's M3 nut into its trap in the top face and screw
    the cell on with two countersunk M5 x 16 from above (the key is relieved round each head,
    so the heads go straight down to seat; they centre the cell, and the channel hugs it within
    CELL_PAD_CLEAR beside the pad). Put the T-nuts in the arm's top slot and one in its bottom
    slot, slide the saddle on from the arm's open front end until its rear meets the column,
    draw it forward a little, and start both M5.

    Cell leads (requirements 64, 68): lead_way. They never touch the cell's free block or the
    upper grip (a lead resting on either is a tare that shifts when touched). The bay under the
    base takes the clamp's strap and its screw head whole, so nothing hangs under the saddle;
    the bay's rear wall is one bridge between its side walls, and every other face of the
    leads' way is vertical or at 45 degrees in the print (Y up, standing on the front wall).
    Behind the ring the +X cheek's outer skin runs on, the cheek's full height, to a reveal in
    front of the pod: the leads rise behind it, and it closes the arm's side between the ring
    and the cable cover's wall. Before the leads go in, snip out the print post that stands
    across the foot of the gate (GATE_POST)."""
    c = top
    t = c - cell_z1                                              # 6 mm base under the arm
    zb = cell_z1 - P.CELL_W                                      # walls' bottoms level with the cell's bottom
    zl = c + P.EXT                                               # the arm's top face
    st, rib_h, rib_w = P.CELL_PLATE_STRAP
    xi, xo = SADDLE_IN, ARM_OUT
    y0, yk, y1 = P.CELL_PLATE_FRONT, P.CELL_PLATE_CHEEK_Y1, P.FRONT - P.SADDLE_Y_STOP
    yw = y0 - P.SADDLE_END_WALL[1]                               # the front wall's inner face
    yf = saddle_front()                                          # ...and its outer one: the print's bed
    z_chin = cell_z1 + P.CELL_GAP                                # the wall's foot: the ceiling of the cell's channel
    ha, hb = V.cell_holes("fixed")
    _, fixed = V.cell_y()
    y_pad = fixed - P.CELL_PLATE_PAD                             # the clamp pad's front edge
    xc = P.CELL_X
    w0 = P.HALF - REVEAL                                         # the base behind the ring: a reveal inside its neighbours
    cd, d = CSK_D, P.CELL_BOLT_D_FIXED

    # front: a ring round the arm (base, cheeks, strap), one XZ outline, closed in front of the arm's end
    ring = [(-xo, zb), (xo, zb), (xo, zl + st), (-xo, zl + st)]
    rounds = {0: R_S, 1: R_S, 2: R_S, 3: R_S}
    part = _xz(ring, yf, yk, rounds) - box(-xi, xi, yw, yk + 1.0, c, zl)
    # the ring's Z clearance. In the print (Y up) its rear end is a ceiling only a layer and a half across, so it runs
    # out to the arm's face over four times its depth instead: a wall leaning 14 degrees
    y_rel, cl = ha - cd / 2 - 0.2, P.SADDLE_Z_CLEAR
    part -= prism_x([(yw, c - cl), (y_rel - 4 * cl, c - cl), (y_rel, c), (y_rel, c + 0.1), (yw, c + 0.1)], -xi, xi)
    # the strap's rib under its M5's head, ramped at 45 degrees at its front end (the print's underside)
    ys = P.CELL_PLATE_SCREW_Y
    yr = ys - RIB_FRONT
    rib = [(yk, zl + st - 0.5), (yk, zl + rib_h), (yr, zl + rib_h), (yr - (rib_h - st) - 0.5, zl + st - 0.5)]
    part += _poly(Plane.YZ.offset(-rib_w), rib, {}, 2 * rib_w)
    # rear: the base, full depth, overlapping the ring by 0.5. Out to the column's face planes where no neighbour
    # stands beside it: on +X a rib over the idler bracket's apron, a reveal off the pod's rim and under the cable
    # cover's wall; on -X a flange a reveal under the top plate's lower edge
    from . import drive as D
    from .frame import top_plate_chin
    (y_edge, z_edge), (y_nose, z_nose) = top_plate_chin(c)
    fall = (z_nose - z_edge) / (y_nose - y_edge)                       # that edge's slope
    under = REVEAL * math.hypot(1.0, fall)                                 # a reveal off it, measured square to it
    ye = y_nose - R_M                                                      # short of the fillet in the gusset's inside corner
    part += box(-w0, w0, yk - 0.5, y1, zb, c)
    part += box(w0 - 0.1, pod_rim() - REVEAL, yk - 0.5, y1, D.pod_apron_top() + REVEAL, c - REVEAL)
    part += prism_x([(yk - 0.5, zb), (ye, zb), (ye, z_edge + fall * (ye - y_edge) - under), (y_edge, z_edge - under),
                 (yk - 0.5, z_edge - under)], -P.HALF, -w0 + 0.1)
    # the cell's channel: CELL_SIDE_CLEAR and CELL_GAP over its flexure (and off its potting), CELL_PAD_CLEAR
    # beside the clamp pad on -X, each narrowing a 45-degree face (the print's underside). On +X the channel
    # stays wide beside the pad for the potted sleeve, and beside that a lane takes the leads folded back: the
    # lane is only as deep as the bay's ceiling, so the base over it is half as thick again and what the base
    # spans under the front screw is the channel alone (base_span). One 45-degree face closes the lane and the
    # sleeve's room, from the lane's wall onto the cell's rear corner (CELL_PAD_CLEAR off it): any wall that
    # hugged the cell's +X side behind the sleeve would start as a ledge. Then a pocket behind the cell for
    # the rear M5's head (the walls hide it from the front and sides)
    w = lead_way(zb)
    hw, hp = P.CELL_W / 2 + P.CELL_SIDE_CLEAR, P.CELL_W / 2 + P.CELL_PAD_CLEAR
    x_flex, x_lane, y_end = w["x_boss"] + P.CELL_SIDE_CLEAR, w["x_lane"], w["y_end"]
    yb = y1 - REAR_WALL - P.HEAD_D["M5"] / 2 - 0.3                           # behind the cell: reached from below
    part -= box(xc - hw, x_flex, yf - 1.0, y_pad, zb - 1.0, cell_z1 + P.CELL_GAP)
    close = lambda x: fixed - (x - xc - hp)                                  # noqa: E731  the one 45-degree face that closes
    part -= prism_z([(xc - hw, y_pad - 0.1), (x_flex, y_pad - 0.1), (x_flex, close(x_flex)), (xc + hp, fixed),   # both, onto the cell's
                 (xc - hp, fixed), (xc - hp, y_pad + hw - hp), (xc - hw, y_pad)], zb - 1.0, cell_z1)       # rear corner
    part -= prism_z([(x_flex - 0.1, y_pad), (x_lane, y_pad), (x_lane, close(x_lane)), (x_flex - 0.1, close(x_flex - 0.1))],
                zb - 1.0, w["seat"])
    part -= box(xc - hp, xc + hp, y_end - 0.1, fixed + P.CELL_SIDE_CLEAR, zb - 1.0, cell_z1)
    part -= box(xc - hp, P.HEAD_D["M5"] / 2 + 0.6, fixed + P.CELL_SIDE_CLEAR - 0.1, y1 - REAR_WALL, zb - 1.0, cell_z1)
    assert yb - P.HEAD_D["M5"] / 2 > fixed + 0.5                             # the head clears the cell's end
    # key in the arm's bottom slot mouth, full length
    part += box(-KEY_HALF, KEY_HALF, yw - 0.1, y1 - 1.0, c - 0.5, c + KEY_H)

    # the cell leads' way. The bay under the base: its rear wall bridges from the lane's wall to the +X wall.
    # Its door to the lane and the gate through the +X wall are open underneath, so the leads lie in from
    # below, and a roof over either (in the print) has only its closed end to start from. The door's roof
    # starts there, on the ceiling, and climbs at 45 degrees to the underside. It is not down on the lane's
    # wall until past the lane's closed end and the bay's rear wall, so the lower edge of both is cut to the
    # same plane: the rear wall bridges only where both its ends stand, and the lane's end grows only from
    # wall that is there. The gate's roof may not climb: the wall over it is what a look through the reveal
    # between the cheek's skin and the pod ends on. It is at 45 degrees in plan, and its first line bridges
    # from the gate's closed end to a post left standing across the open one (GATE_POST), which is snipped
    # out before the leads go in. The gate's top rises from the bay's ceiling to what the leads' turn up needs
    # at the base's face: at that height all the way in, it would come up beside the nut's trap with half a
    # millimetre between them.
    # Behind the ring, the cheek's outer skin runs on to cover the leads' rise.
    d_lead, bend = P.CELL_LEAD_D_MAX, P.CELL_LEAD[1]
    sw, skin = P.CELL_LEAD_CHASE
    yd0, yd1 = w["yc"] - sw / 2, w["yc"] + sw / 2
    assert w["xb"] < w0 - BAY_WALL and w["yb"] < close(x_lane) and w["y_door"] < w["yb"] - 4.0
    turn = P.CELL_LEAD_BEND                                                # the turn up, between the clamp and the carrier's tie
    assert (w["x_rel"] + bend - w["x0"]) ** 2 / (2 * bend) < BAY_FIT       # the leads are straight where the strap grips them,
    assert (w["x1"] - lead_turn_x(zb)) ** 2 / (2 * turn) < BAY_FIT         # at its -X end and at its +X end
    over = lambda x: w["z"] + turn - math.sqrt((turn - d_lead / 2) ** 2 - (x - lead_turn_x(zb)) ** 2) + BAY_FIT  # noqa: E731
    gate_in, gate_top = w["seat"], over(w0)                                # the gate's roof: from the bay's ceiling, which the turn's
    assert over(w["xb"] - 0.1) - BAY_FIT < gate_in                         # upper side is still under there, to over it at the base's
                                                                           # +X face
    assert gate_top < c - 3.0
    assert w["yc"] - d_lead / 2 > yk + BAY_FIT and w["z_riser"] < c - 3.0 and w["z_nut"] + P.NUT_H["M3"] < c - 3.0
    climb = (0.0, 1.0, 1.0)
    part -= box(w["xa"], w["xb"], w["ya"], w["yb"], zb - 1.0, w["seat"])
    part -= box(x_flex, w["xb"], w["ya"], w["y_door"] + w["seat"] - zb + 2.0, zb - 1.0, w["seat"]) \
        & _under((0.0, w["y_door"], w["seat"]), climb)
    gate = prism_z([(w["xb"] - 0.1, yd0), (w0 + 0.5, yd0), (w0 + 0.5, yd1), (w0, yd1), (w["xb"] - 0.1, yd1 + w0 - w["xb"] + 0.1)],
               zb - 1.0, gate_top)
    part -= gate & _xz([(w["xb"] - 0.1, zb - 1.0), (w0 + 0.5, zb - 1.0), (w0 + 0.5, gate_top), (w0, gate_top),
                        (w["xb"] - 0.1, gate_in)], yd0 - 1.0, w["yb"])
    part += box(w0 - GATE_POST, w0, yd0 - 0.1, yd1 + GATE_POST, zb, zb + GATE_POST)
    part += _xz([(xo - skin, zb), (xo, zb), (xo, zl + st), (xo - skin, zl + st)], yk - 0.5, w["y_skin"], {1: R_S, 2: R_S})
    # the clamp's M3 nut drops into a trap in the top face (the arm closes it): a hexagon with a teardrop roof
    af = P.NUT_AF["M3"] + TRAP
    r = hex_corner(af)
    xn, yn = w["xm"], w["ys"]
    gx, gz = w0 - (w["xb"] - 0.1), gate_top - gate_in                      # a whole wall between the trap's corner and the gate's roof
    assert ((w["z_nut"] - gate_in) * gx - (xn + af / 2 - (w["xb"] - 0.1)) * gz) / math.hypot(gx, gz) >= BAY_WALL
    part -= prism_z([(xn - af / 2, yn - r / 2), (xn, yn - r), (xn + af / 2, yn - r / 2), (xn + af / 2, yn + r / 2),
                 (xn, yn + r / 2 + af / 2), (xn - af / 2, yn + r / 2)], w["z_nut"], c + 0.1)
    part -= bore("z", w["seat"] - 0.1, w["z_nut"] + 0.1, xn, yn, P.CLR["M3"], Y)

    fs = []
    hh = (cd - d) / 2
    assert c - CELL_CSK_L > cell_z1 - P.CELL_W + 1.0                       # the tip stays inside the cell's body
    for y in (ha, hb):
        part -= bore("z", cell_z1 - 0.1, c + 0.1, xc, y, d, Y)
        part -= Pos(xc, y, c - hh / 2) * Cone(d / 2, cd / 2, hh)          # flush, top exactly at the face
        part -= bore("z", c, c + KEY_H + 0.1, xc, y, cd, Y)                # the head's way down through the key
        fs.append(F("M5", (xc, y, c), NZ, CELL_CSK_L, countersunk=True, bench=True))
    part -= bore("z", cell_z1 - 0.1, c + KEY_H + 0.1, 0.0, yb, P.CLR["M5"], Y)
    fs.append(F("M5", (0.0, yb, cell_z1), Z, _m5(t), entry=(0.0, yb, c), slot="y"))
    part -= bore("z", zl - 0.1, zl + rib_h + 0.1, 0.0, ys, P.CLR["M5"], Y)
    fs.append(F("M5", (0.0, ys, zl + rib_h), NZ, _m5(rib_h), entry=(0.0, ys, zl), slot="y",
                before=("head_cap",)))                                      # under the cap: in before it
    # the chin, cut after the bed's chamfer: at the wall's foot its own 45 degrees is the bed edge's relief
    part = bed_chamfer(part, PRINT_UP["cell_plate"])
    drop = z_chin - zb
    assert yf + drop < yk - 5.0                                             # it ends well inside the ring
    part -= prism_x([(yf - 1.0, zb - 1.0), (yf + drop + 1.0, zb - 1.0), (yf - 1.0, z_chin + 1.0)], -xo - 1.0, xo + 1.0)
    return _with(part, fs)


def base_span() -> float:
    """What the saddle's base spans under the cell's front screw: the cell's channel at its full depth beside
    the clamp pad, from the wall that hugs the pad on -X to the far side of the potted sleeve's room on +X.
    (The leads' lane beyond that is shallower, under a thicker base.)"""
    return P.CELL_W + P.CELL_PAD_CLEAR + P.CELL_LEAD_SLEEVE + P.CELL_SIDE_CLEAR


def lead_clamp(cell_z0: float) -> Part:
    """The cable clamp's strap, in its bay under the saddle: the leads lie in the groove across
    one end, a heel at the other end bears on the bay's ceiling, and the M3 x 10 between them
    (up into the nut trapped in the saddle's top face) tips the strap onto the leads. The
    groove is as wide as the largest bundle and LEAD_CLAMP_NIP shallower than the smallest, and
    the heel is tall enough that the strap still tips up onto the largest before it grips: one
    strap holds every bundle from CELL_LEAD[0] to CELL_LEAD_D_MAX. Undo the screw and the leads
    lift out uncut. The lip in front of the groove is two lines wide. Prints heel up."""
    w = lead_way(cell_z0)
    ln, wd, th = P.LEAD_CLAMP
    d = P.CELL_LEAD_D_MAX
    z0 = cell_z0 + CLAMP_HEAD
    y_near = w["yc"] - CLAMP_GROOVE_IN
    part = box(w["x0"], w["x1"], y_near, w["y_far"], z0, z0 + th)
    part += box(w["x0"], w["x1"], w["y_far"] - CLAMP_HEEL_L, w["y_far"], z0 + th - 0.1, w["seat"])
    part -= box(w["x0"] - 1.0, w["x1"] + 1.0, w["yc"] - d / 2 - BAY_FIT, w["yc"] + d / 2 + BAY_FIT,
                z0 + th - clamp_groove(), z0 + th + 1.0)
    part -= bore("z", z0 - 0.1, z0 + th + 0.1, w["xm"], w["ys"], P.CLR["M3"])
    nut_at = w["z_nut"] + 0.1 - z0
    assert P.LEAD_CLAMP_SCREW_L >= nut_at + P.NUT_H["M3"] + 0.5
    return _with(part, [F("M3", (w["xm"], w["ys"], z0), Z, P.LEAD_CLAMP_SCREW_L, nut_at=nut_at, bench=True)])


def saddle_bearing(top: float) -> dict[str, tuple[tuple[float, ...], tuple[int, int, int], float]]:
    """The saddle's four bearing faces on the arm, each as (a 0.2-thick box (x0, x1, y0, y1, z0,
    z1) just inside the arm's face, the face's outward normal, the gap to the saddle: 0, they
    touch): the strap on the arm's top and the base on its underside, on the flats each side
    of the slot mouth. For the tests."""
    c, g = top, 0.2
    ha, _ = V.cell_holes("fixed")
    y_base = ha - (P.CSK_D["M5"] + 0.2) / 2 - 0.2 + 0.5                  # behind the ring's Z relief
    w = lead_way(0.0)
    y_trap = w["ys"] + (P.NUT_AF["M3"] + TRAP) * (0.5 + 0.5 / math.sqrt(3)) + 0.3   # behind the clamp nut's trap and its roof
    out = {}
    x_csk = P.CELL_X - (P.CSK_D["M5"] + 0.2) / 2 - 0.2                   # the cell screws' heads sit flush in the -X half
    for s, n in ((-1, "nx"), (1, "px")):
        x0, x1 = sorted((s * (MOUTH + 0.2), s * P.FLAT_HALF))
        out[f"strap_{n}"] = ((x0, x1, P.CELL_PLATE_FRONT + 1.0, P.CELL_PLATE_CHEEK_Y1, c + P.EXT - g, c + P.EXT), Z, 0.0)
        out[f"base_{n}"] = ((x0, min(x1, x_csk) if s < 0 else x1, y_base if s < 0 else y_trap,
                             P.FRONT - P.SADDLE_Y_STOP - 0.5, c, c + g), NZ, 0.0)
    return out


def cell_head_paths(cell_z1: float, top: float) -> list[Part]:
    """Where each countersunk head travels as it goes in: straight down from KEY_H + 10 above
    the face to its seat. Nothing of the saddle may stand in it."""
    return [cyl_z(top + 0.05, top + KEY_H + 10.0, P.CELL_X, y, P.CSK_D["M5"]) for y in V.cell_holes("fixed")]


def lead_turn_x(cell_z0: float) -> float:
    """x at which the cell's leads start their turn up, on the clamp's line: CELL_LEAD_BEND
    before the line they rise on."""
    return lead_way(cell_z0)["xs"] - P.CELL_LEAD_BEND


def cell_lead_bends() -> tuple[float, float, float, float]:
    """The radius at each corner of cell_lead_path. The turn up lies between the clamp and the
    tie on the carrier, where the bundle is held at both ends: CELL_LEAD_BEND (requirement 66).
    The others belong to its two formed ends, cell to clamp and tie to plug: CELL_LEAD's."""
    form = P.CELL_LEAD[1]
    return form, P.CELL_LEAD_BEND, form, form


def cell_lead_path(cell_z0: float, column_h: float) -> list[tuple[float, float, float]]:
    """Waypoints of the cell leads' centre line (corners to be rounded at cell_lead_bends):
    forward beside the potted sleeve, across the clamp, up behind the +X cheek and beside the
    arm past the tie on the carrier's fin, over, and down into the plug on J2."""
    w = lead_way(cell_z0)
    (px, py), top = lead_plug(column_h)
    zt = top + P.CELL_LEAD[1]
    return [(w["x_rel"], w["y_end"] - LEAD_START, w["z"]), (w["x_rel"], w["yc"], w["z"]), (w["xs"], w["yc"], w["z"]),
            (w["xs"], w["yc"], zt), (px, py, zt), (px, py, top)]


# =====================================================================================
# The arm's bracket (bought: 80/20 40-4302, the plinth's corner bracket)
# =====================================================================================
def arm_bracket(column_h: float) -> Part:
    """An 80/20 40-4302 extruded L in the corner between the column's back face and the arm's
    underside: vertical leg z c-40..c, horizontal leg y 20..60, BRACKET_T thick, no gussets
    (the plinth's corner brackets are the same part). One flanged button-head M5 per leg into
    a T-nut, its flange spanning the leg's BRACKET_HOLE_D hole; the length is
    hardware.tnut_length's through the leg, as for every screw into a slot. The cable cover
    goes on over it, so its screws go in first."""
    c = column_h
    leg, w, t, hole = P.BRACKET_LEG, P.BRACKET_W / 2, P.BRACKET_T, P.BRACKET_HOLE
    y0 = P.HALF
    b = box(-w, w, y0, y0 + t, c - leg, c) + box(-w, w, y0, y0 + leg, c - t, c)
    b -= bore("y", y0 - 0.1, y0 + t + 0.1, 0.0, c - hole, P.BRACKET_HOLE_D)
    b -= bore("z", c - t - 0.1, c + 0.1, 0.0, y0 + hole, P.BRACKET_HOLE_D)
    assert abs(y0 + hole - P.ARM_BRACKET_SCREW_Y) < 1e-6
    n = tnut_length(t)
    fs = [F("M5", (0.0, y0 + t, c - hole), NY, n, entry=(0.0, y0, c - hole), slot="z", before=("cable_cover",),
            button_flange=True),
          F("M5", (0.0, y0 + hole, c - t), Z, n, entry=(0.0, y0 + hole, c), slot="y", before=("cable_cover",),
            button_flange=True)]
    return _with(b, fs)


def bracket_corners(column_h: float) -> tuple[tuple[float, float], tuple[float, float]]:
    """(y, z) of the arm bracket's two outer corners in its side view: the horizontal leg's
    rear end under the arm, and the vertical leg's foot on the column's back face."""
    leg, t = P.BRACKET_LEG, P.BRACKET_T
    return (P.HALF + leg, column_h - t), (P.HALF + t, column_h - leg)


# =====================================================================================
# The DS2 Addon's carrier
# =====================================================================================
M3_NUT_GAP = 1.2           # board's underside -> the roof of its boss's nut slot
BOSS_FRONT = 3.2           # a board boss reaches this far in front of its screw: its ramp stays clear of the headers' tails
RELIEF = 0.5               # the plate stands this far over the top plate's edge beside the arm
TUBE_ROOF = 1.2            # spine left between a cap tube's hole and the M5 behind it


def ds2_dims(column_h: float) -> dict[str, float]:
    """Heights on the carrier: the plate's top, the board's two faces, the top of a crimp
    housing plugged onto a header, and the top of the cell leads' turn over into theirs."""
    plate = column_h + P.EXT + P.DS2_CARRIER_T
    z0 = plate + P.DS2_STANDOFF
    top = z0 + P.BOARD_T
    plug = top + V._HEADER_BODY_H + P.DS2_PLUG_H
    d, bend = P.CELL_LEAD_D_MAX, P.CELL_LEAD[1]
    return {"plate": plate, "board_z0": z0, "board_top": top, "plug_top": plug, "lead_top": plug + bend + d / 2}


def ds2_xy(x: float, y: float) -> tuple[float, float]:
    """A point of the board as vitamins draws it (components down, along the arm), where it
    is on the carrier: components up, across the arm, J2 toward +X and J1 toward the rear.
    The same turn-over as ds2_board's."""
    return P.BOARD_L / 2 + P.BOARD_Y0 - y, P.DS2_Y0 + P.BOARD_W / 2 - x


def ds2_holes() -> list[tuple[float, float]]:
    """(x, y) of the board's two M3 holes on the carrier."""
    return sorted(ds2_xy(*h) for h in V.board_holes())


def ds2_headers() -> dict[str, list[tuple[float, float]]]:
    """Pin centres of every header on the carrier, machine (x, y)."""
    return {ref: [ds2_xy(*p) for p in pins] for ref, pins in V.board_headers().items()}


def ds2_board(column_h: float) -> Part:
    """The DS2 Addon on its carrier: vitamins.board turned over about the board's diagonal
    (components up, long axis across the arm) and set on the bosses."""
    dm = ds2_dims(column_h)
    at = Location((P.BOARD_L / 2 + P.BOARD_Y0, P.DS2_Y0 + P.BOARD_W / 2, dm["board_top"]))
    return at * Rot(0, 0, -90) * Rot(180, 0, 0) * V.board(0.0)


def arm_end_bend(column_h: float) -> tuple[float, float, float]:
    """(y where it starts, z of the crest, y of the drop) of the force cable's bend over the
    arm's rear end: a quarter turn at the cable's least bend from level above the arm to
    straight down the middle of the cap's end gap, CABLE_AIR over the arm's top rear edge.
    That sets how high the cable runs along the arm."""
    y_drop = P.ARM_REAR + P.HEAD_END_GAP / 2
    y0 = y_drop - SIG_R
    reach = SIG_R - SIG_D / 2 - CABLE_AIR
    dz = math.sqrt(reach ** 2 - (P.ARM_REAR - y0) ** 2)
    return y0, column_h + P.EXT - dz + SIG_R, y_drop


def lead_plug(column_h: float) -> tuple[tuple[float, float], float]:
    """((x, y), z) of the cell leads' plug on J2: the middle of its pins, and the top of its
    housing, where the leads come out upward."""
    pins = ds2_headers()["J2"]
    return (sum(p[0] for p in pins) / len(pins), sum(p[1] for p in pins) / len(pins)), ds2_dims(column_h)["plug_top"]


def ds2_lead_tie(column_h: float) -> tuple[tuple[float, float, float], tuple[int, int, int]]:
    """(web centre, cable direction) of the cell leads' tie on the carrier: a window through
    the wall across its front edge, TIE_WEB in from the wall's +X end, which the leads rise
    along on their way from behind the saddle's cheek to J2."""
    edge = lead_way(0.0)["xs"] - P.CELL_LEAD_D_MAX / 2
    return (edge - P.TIE_WEB / 2, lead_rise_y(), column_h + P.EXT + P.DS2_LEAD_TIE), Z


def ds2_fin_ties(column_h: float) -> list[tuple[tuple[float, float, float], tuple[float, float, float], float]]:
    """(web centre, cable direction, tilt in degrees) of the three tie windows in the carrier's
    fin: two where the force cable lies level, one on its bend over the arm's end."""
    y0, zc, _ = arm_end_bend(column_h)
    r = SIG_R - SIG_D_MAX / 2                                         # the fin's top edge on the bend
    out = []
    for y in P.DS2_TIE_Y:
        if y <= y0:
            out.append(((P.DS2_FIN_X, y, zc - SIG_D_MAX / 2 - P.TIE_WEB / 2), (0.0, 1.0, 0.0), 0.0))
        else:
            a = math.asin((y - y0) / r)
            rw = r - P.TIE_WEB / 2
            out.append(((P.DS2_FIN_X, y0 + rw * math.sin(a), zc - SIG_R + rw * math.cos(a)),
                        (0.0, math.cos(a), -math.sin(a)), math.degrees(a)))
    return out


def ds2_carrier(column_h: float) -> Part:
    """Carries the DS2 Addon on the arm's top, behind the saddle, with the tie points of the
    two leads that plug into it (requirements 64, 65: the head cap over it is a cover and
    holds nothing).

    A plate under the board (the arm's aluminium stays 4 mm under the board's solder side),
    two bosses with side-entry M3 nut slots open to the rear, and a wall across its front edge
    (DS2_FRONT_WALL high) whose +X end the cell leads rise along, tied through a window in it,
    before they turn over into J2. Behind the board a spine runs back along the arm's top, round
    both of the cap's tubes, to two M5 x 16 into the top slot; keys under the plate and the
    spine sit in the slot's mouth. On the spine stands a fin the force cable lies on: level at
    the height its bend over the arm's rear end needs (arm_end_bend), then down that bend.
    Three windows through the fin, TIE_WEB under its edge, are the cable's ties.

    Fitting: board onto the bosses on the bench (nuts in first), then the carrier onto the
    arm, before the cap. Prints standing on its front wall (Y up), which is tall enough for
    the carrier's length to stand safely on it: the bosses, the spine, the cable's fin and the
    rear key all start with a 45-degree ramp."""
    c = column_h
    zl = c + P.EXT
    dm = ds2_dims(c)
    pt = P.DS2_CARRIER_T
    sx0, sx1, s_t, s_y1 = P.DS2_SPINE
    y0 = P.CELL_PLATE_CHEEK_Y1 + P.DS2_EDGE                              # the bed in print
    holes = ds2_holes()
    y_p1 = holes[0][1] + P.DS2_BOSS / 2                                   # the plate's rear edge: the bosses' rear faces
    xp = max(abs(bx) for bx, _ in holes) + P.DS2_BOSS / 2                 # the plate is as wide as its bosses stand
    L, h, g, t = P.TIE_BRIDGE
    assert y_p1 >= P.DS2_Y0 + P.BOARD_W and y_p1 < P.HEAD_TUBE_Y[0] - P.HEAD_TUBE_D / 2 - 2.0

    part = box(-xp, xp, y0, y_p1, zl, zl + pt)
    # the front wall: the cell leads rise along its +X end, past the plate's corner (cut back for them). From the
    # height at which they begin their turn over into the plug, that end falls back at 45 degrees, out of the turn's way
    (wx, wy, wz), _ = ds2_lead_tie(c)
    edge = wx + P.TIE_WEB / 2
    z_wall = zl + P.DS2_FRONT_WALL
    z_turn = lead_plug(c)[1]
    assert abs(wy - (y0 + h / 2)) < 1e-9 and y0 + h < P.DS2_Y0 - 1.0
    assert wz + L / 2 + P.TIE_WEB <= z_turn <= z_wall < head_cap_dims(c)["ceil"] - 1.0
    part += _xz([(-xp, zl), (edge, zl), (edge, z_turn), (edge - (z_wall - z_turn), z_wall), (-xp, z_wall)], y0, y0 + h)
    part -= tie_window((edge - P.TIE_WEB - g / 2, wy, wz), "y", "z", h + 1.0)
    y_cut = wy + max(h, P.CELL_LEAD_D_MAX) / 2 + BAY_FIT                  # ...its top at 45 degrees: the plate grows back
    part -= prism_z([(edge, y0 - 1.0), (xp + 1.0, y0 - 1.0), (xp + 1.0, y_cut + xp + 1.0 - edge), (edge, y_cut)],   # out from there
                zl - 1.0, zl + pt + 1.0)
    # the spine, its front a ramp up from the plate
    part += prism_x([(y_p1 - 0.1, zl), (s_y1, zl), (s_y1, zl + s_t), (y_p1 + s_t - pt, zl + s_t), (y_p1, zl + pt),
                 (y_p1 - 0.1, zl + pt)], sx0, sx1)
    # the fin: the same ramp carried on up to the cable's height, level to the bend, then down it
    yb, zc, _ = arm_end_bend(c)
    z_top = zc - SIG_D_MAX / 2
    fx0, fx1 = P.DS2_FIN_X - h / 2, P.DS2_FIN_X + h / 2
    r = SIG_R - SIG_D_MAX / 2
    y_end = yb + math.sqrt(r ** 2 - (zl + s_t - (zc - SIG_R)) ** 2)        # where the bend comes down onto the spine
    assert fx0 > P.HEAD_TUBE_D / 2 + 1.0 and fx1 <= sx1 and y_end < s_y1
    fin = prism_x([(y_p1, zl + pt - 0.1), (y_p1 + z_top - zl - pt, z_top), (y_end, z_top), (y_end, zl + pt - 0.1)], fx0, fx1)
    part += fin & (box(fx0, fx1, y_p1 - 1.0, yb, zl, z_top + 1.0) + cyl_x(fx0, fx1, yb, zc - SIG_R, 2 * r))
    # behind the fin's end the cable goes on down its bend: the spine's rear corner is cut to that curve under it
    # (from the cable's -X side out through the spine's +X edge: no wall is left beside it there)
    cx0, cx1 = P.DS2_FIN_X - SIG_D_MAX / 2 - CABLE_AIR, sx1 + 1.0
    assert cx0 > P.HEAD_D["M5"] / 2 + 1.0
    part -= box(cx0, cx1, y_end - 0.1, s_y1 + 1.0, zl - 1.0, zl + s_t + 1.0) - cyl_x(cx0 - 1.0, cx1 + 1.0, yb, zc - SIG_R, 2 * r)
    for at, _, tilt in ds2_fin_ties(c):
        if tilt == 0.0:
            part -= tie_window((at[0], at[1], at[2] - P.TIE_WEB / 2 - g / 2), "x", "y", h + 1.0)
        else:
            # a window square to the cable; its upper end (the print's roof) is steepened to 45 degrees
            a = math.radians(tilt)
            rw = r - P.TIE_WEB - g / 2
            along, across = (math.cos(a), -math.sin(a)), (math.sin(a), math.cos(a))
            more = max(0.0, g * (math.cos(a) - math.sin(a)) / (math.cos(a) + math.sin(a)))
            yw, zw = yb + rw * math.sin(a), zc - SIG_R + rw * math.cos(a)
            part -= prism_x([(yw + u * along[0] + v * across[0], zw + u * along[1] + v * across[1])
                         for u, v in ((-L / 2, -g / 2), (L / 2, -g / 2), (L / 2 + more, g / 2), (-L / 2, g / 2))],
                        at[0] - h / 2 - 0.5, at[0] + h / 2 + 0.5)
    # the board's bosses: ramped in front, nut slots open to the rear
    af = P.NUT_AF["M3"] + TRAP
    zn1 = dm["board_z0"] - M3_NUT_GAP
    zn0 = zn1 - nut_slot("M3")
    assert zn0 >= dm["plate"] - 1e-9 and dm["board_top"] - P.DS2_SCREW_L > zl
    fs = []
    for bx, by in holes:
        x0, x1 = max(bx - P.DS2_BOSS / 2, -xp), min(bx + P.DS2_BOSS / 2, xp)
        yf = by - BOSS_FRONT
        sunk = dm["board_z0"] - dm["plate"] + 0.1                             # the ramp's foot is as far in front as it is
        part += prism_x([(yf - sunk, dm["plate"] - 0.1), (yf, dm["board_z0"]), (y_p1, dm["board_z0"]),   # under the top: 45 degrees
                     (y_p1, dm["plate"] - 0.1)], x0, x1)
        part -= bore("z", zl - 0.1, dm["board_z0"] + 0.1, bx, by, P.CLR["M3"], Y)
        part -= box(bx - af / 2, bx + af / 2, by - hex_corner(af), y_p1 + 0.1, zn0, zn1)
        fs.append(F("M3", (bx, by, dm["board_top"]), NZ, P.DS2_SCREW_L, nut_at=dm["board_top"] - zn1 + 0.2,
                    bench=True, side_nut=True))
    # keys in the top slot's mouth: under the plate, and under the spine between the T-nuts
    kw, kd = SLOT_KEY
    part += box(-kw / 2, kw / 2, y0, y_p1, zl - kd, zl + 0.1)
    ka, kb = P.DS2_KEY_Y
    part += prism_x([(ka, zl + 0.1), (ka, zl), (ka + kd, zl - kd), (kb, zl - kd), (kb, zl + 0.1)], -kw / 2, kw / 2)
    # over the top plate's edge, and in as far as the far side of the board screw's hole that stands on that line
    # (a relief that ended inside the hole would cut its teardrop roof in half)
    x_relief = holes[0][0] + P.CLR["M3"] / 2
    assert holes[0][0] - P.CLR["M3"] / 2 < -P.HALF < x_relief < -P.FLAT_HALF       # that hole is on the line; the flat is not
    part -= box(-xp - 1.0, x_relief, y0 - 1.0, y_p1 + 1.0, zl - 1.0, zl + RELIEF)
    # the cap's tubes pass through the spine; its own two M5 stand between and behind them
    # (holes across the print: teardrops, the tubes' cut flat TUBE_ROOF under the rear M5, a short bridge)
    flat = P.DS2_SCREW_Y[1] - P.CLR["M5"] / 2 - TUBE_ROOF - P.HEAD_TUBE_Y[1]
    assert (P.HEAD_TUBE_D + 1.0) / 2 < flat < (P.HEAD_TUBE_D + 1.0) / math.sqrt(2)
    for ty_ in P.HEAD_TUBE_Y:
        part -= bore("z", zl - kd - 1.0, zl + s_t + 0.1, 0.0, ty_, P.HEAD_TUBE_D + 1.0, Y) \
            & box(-P.HEAD_TUBE_D, P.HEAD_TUBE_D, ty_ - P.HEAD_TUBE_D, ty_ + flat, zl - kd - 2.0, zl + s_t + 1.0)
    for y in P.DS2_SCREW_Y:
        part -= bore("z", zl - kd - 1.0, zl + s_t + 0.1, 0.0, y, P.CLR["M5"], Y)
        fs.append(F("M5", (0.0, y, zl + s_t), NZ, _m5(s_t), entry=(0.0, y, zl), slot="y", before=("head_cap",)))
    return bed_chamfer(_with(part, fs), PRINT_UP["ds2_carrier"])


# =====================================================================================
# The two signal cables' way from the head into the column's back slot
# =====================================================================================
TIE_STANDOFF = 3.0          # the force cable's centre line inside the cover's slope where it passes the tab's saddle:
                            # the tie goes round between the two
ENC_CROSS_DEG = 55.0        # it crosses the back face to the slot's mouth this far below level: any shallower and its bend
                            # round the column's edge would cut the corner
ENC_DIVE_DEG = 30.0         # ...and goes in through the mouth this far off the vertical
BEND_SPARE = 0.5            # straight cable left between two of its bends


def cover_slopes(column_h: float) -> tuple[float, float]:
    """(k_in, k_out): the cable cover's slope faces are the planes z - column_h = y - k. The
    inner one clears both of the bracket's outer corners by COVER_CABLE_GAP."""
    (yr, zr), (yv, zv) = bracket_corners(column_h)
    assert abs((yr - (zr - column_h)) - (yv - (zv - column_h))) < 1e-6        # the bracket's corners lie on a 45-degree line
    k_in = yr - (zr - column_h) + P.COVER_CABLE_GAP * math.sqrt(2)
    return k_in, k_in + P.COVER_WALL * math.sqrt(2)


def force_line(column_h: float) -> tuple[float, float]:
    """(x, k) of the force cable where it runs down inside the cover's slope into the slot's
    mouth: on the -X side of the mouth, on the line z - column_h = y - k."""
    return FORCE_X, cover_slopes(column_h)[0] - TIE_STANDOFF * math.sqrt(2)


def tab_top(column_h: float) -> float:
    """z of the top of the top plate's tab on the column's back face: 1 mm under the arm
    bracket's foot."""
    return column_h - P.BRACKET_LEG - 1.0


TAB_LAP = 1.0              # the tab's crown stands this far above the arm bracket's foot


def tab_crown(column_h: float) -> float:
    """z of the tab's top where it passes the cover's -X wall, outside the arm bracket's width: it laps the
    bracket's foot, so a look along the column's back face cannot pass between the tab and the foot (tab_top
    leaves them a tolerance apart under the bracket)."""
    return column_h - P.BRACKET_LEG + TAB_LAP


def force_cable_path(column_h: float) -> list[tuple[float, float, float]]:
    """Waypoints of the force cable's centre line (corners to be rounded at SIG_R) from its
    first tie on the carrier's fin to the back slot's cavity: along the fin, over the arm's
    rear end, down the cap's end gap, down inside the cover's slope past the tab's tie saddle,
    into the slot's mouth on its -X side, down the cavity, a step aside under the -X hook
    (FORCE_STEP_DEG off the vertical, on two bends) and on down there."""
    c = column_h
    _, zc, yd = arm_end_bend(c)
    xf, (xm, k) = P.DS2_FIN_X, force_line(c)
    y_tab = k + tab_top(c) - c + 0.5                                  # where its line comes level with the tab's top
    z_cav = c + FORCE_CAV_Y - k                                       # where it comes down the cavity
    down = (0.0, 0.0, -1.0)
    a = math.radians(FORCE_STEP_DEG)
    step = (-math.sin(a), 0.0, -math.cos(a))
    into = (0.0, -math.sqrt(0.5), -math.sqrt(0.5))
    z1 = z_cav - _bend(into, down, SIG_R) - BEND_SPARE - _bend(down, step, SIG_R)
    z2 = z1 - (xm - FORCE_CAV_X) / math.tan(a)
    return [(xf, P.DS2_TIE_Y[0] - P.TIE_BRIDGE[0], zc), (xf, yd, zc), (xf, yd, c + P.EXT - 15.0),
            ((xf + xm) / 2, yd, c + yd - k), (xm, y_tab, c + y_tab - k), (xm, FORCE_CAV_Y, z_cav),
            (xm, FORCE_CAV_Y, z1), (FORCE_CAV_X, FORCE_CAV_Y, z2), (FORCE_CAV_X, FORCE_CAV_Y, z2 - 40.0)]


def _heading(turn: float, fall: float) -> tuple[float, float, float]:
    """The unit vector that heads `turn` degrees round from -X toward +Y and falls `fall`
    degrees below level."""
    t, f = math.radians(turn), math.radians(fall)
    return -math.cos(f) * math.cos(t), math.cos(f) * math.sin(t), -math.sin(f)


def _bend(u: tuple[float, float, float], v: tuple[float, float, float], r: float) -> float:
    """How much of each of two straight runs (unit vectors u, v) a bend at radius r between
    them takes up."""
    cos = max(-1.0, min(1.0, sum(a * b for a, b in zip(u, v))))
    return r * math.tan(math.acos(cos) / 2)


def _along(p: tuple[float, float, float], d: tuple[float, float, float], s: float) -> tuple[float, float, float]:
    return p[0] + d[0] * s, p[1] + d[1] * s, p[2] + d[2] * s


def enc_hand_over() -> tuple[tuple[float, float, float], tuple[float, float, float]]:
    """(point, unit tangent) at which the drive's pod hands the encoder's cord over: inside the
    pod, beside the column's rear +X corner, heading for the column and steeply down."""
    from . import drive as D
    return D.encoder_hand_over()


def enc_lead_corners(column_h: float) -> dict[str, tuple[float, float, float]]:
    """The corners of the cord's centre line from the drive's hand-over to the back
    slot's cavity (each to be rounded at ENC_R), by name:

    hand    the hand-over. The cable leaves it on its tangent, so the two modules' halves meet
            without a kink.
    turn    where it turns away from the column's side, out through the notch in the pod's
            rear wall.
    edge    on the line along the column's back face (CABLE_AIR off it), where it turns to
            cross the face. The two bends are the wrap round the column's edge: an S in plan,
            which the cable's least bend allows only because it is falling steeply all the
            way. The run between them keeps the hand-over's fall, and its heading is the one
            that lands the second bend on that line.
    mouth   at the +X side of the slot's mouth, where it turns straight down.
    dive    where it turns in through the mouth.
    cavity  in the slot's cavity, where it turns down it beside the force cable.
    end     40 mm down the cavity."""
    p0, t0 = enc_hand_over()
    off = P.HALF + ENC_D / 2 + CABLE_AIR                              # its centre line along a face
    fall = math.degrees(math.asin(-t0[2]))
    cross, down = _heading(0.0, ENC_CROSS_DEG), (0.0, 0.0, -1.0)
    b = math.radians(ENC_DIVE_DEG)
    dive = (0.0, -math.sin(b), -math.cos(b))

    def wrap(turn: float):
        run = _heading(turn, fall)
        c1 = _along(p0, t0, _bend(t0, run, ENC_R))                    # it turns as it leaves the hand-over
        return c1, _along(c1, run, _bend(t0, run, ENC_R) + BEND_SPARE + _bend(run, cross, ENC_R))

    lo, hi = 0.0, 90.0
    for _ in range(50):                                               # the further round it heads, the further back it lands
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if wrap(mid)[1][1] < off else (lo, mid)
    c1, c2 = wrap(hi)
    z3 = c2[2] - (c2[0] - ENC_X) * math.tan(math.radians(ENC_CROSS_DEG))
    z4 = z3 - _bend(cross, down, ENC_R) - BEND_SPARE - _bend(down, dive, ENC_R)
    z5 = z4 - (off - SLOT_CAV_Y) / math.tan(b)
    return {"hand": p0, "turn": c1, "edge": c2, "mouth": (ENC_X, off, z3), "dive": (ENC_X, off, z4),
            "cavity": (ENC_X, SLOT_CAV_Y, z5), "end": (ENC_X, SLOT_CAV_Y, z5 - 40.0)}


def enc_lead_path(column_h: float) -> list[tuple[float, float, float]]:
    """Waypoints of the encoder cord's centre line (corners to be rounded at ENC_R) from the
    drive's hand-over to the back slot's cavity: on along the hand-over's tangent, out through
    the notch in the pod's rear wall, round the column's rear edge inside the cover's +X wall,
    across the back face under the arm bracket's foot to the +X side of the slot's mouth,
    straight down, in through the mouth and down the cavity beside the force cable."""
    return list(enc_lead_corners(column_h).values())


# =====================================================================================
# The cable cover
# =====================================================================================


def cover_front_px() -> float:
    """y of the front face of the cover's +X wall: a reveal behind the rear face of the drive's
    pod, so the two meet at a designed seam."""
    from . import drive as D
    return D.COVER_REAR_Y + REVEAL


def cord_edge_z(column_h: float, x: float, side: int = +1) -> float:
    """z of the cord's upper edge (side +1) or lower edge (side -1), CABLE_AIR beyond it, at x
    where it crosses the column's back face toward the mouth (the line parallel to that leg;
    the rounded bends lie inside it)."""
    at = enc_lead_corners(column_h)
    t = math.radians(ENC_CROSS_DEG)
    return at["edge"][2] - (at["edge"][0] - x) * math.tan(t) + side * (ENC_D / 2 + CABLE_AIR) / math.cos(t)


def _on_way_into_cavity(column_h: float, y: float) -> float:
    """z at which the cord's centre line, going in through the mouth (straight on its dive, then
    on its last bend into the cavity's line), is at y."""
    at = enc_lead_corners(column_h)
    b = math.radians(ENC_DIVE_DEG)
    sag = ENC_R * (1 - math.cos(b))                                   # how far across the mouth each of its bends takes it
    assert SLOT_CAV_Y <= y <= at["dive"][1] - sag
    if y > SLOT_CAV_Y + sag:
        return at["dive"][2] - (at["dive"][1] - y) / math.tan(b)
    y_c, z_c = SLOT_CAV_Y + ENC_R, at["cavity"][2] - ENC_R * math.tan(b / 2)
    return z_c + math.sqrt(ENC_R ** 2 - (y_c - y) ** 2)


def cover_tail(column_h: float) -> dict[str, float]:
    """The cover's tail down the column's back face: z of its top (where it leaves the slope), of
    its neck (from there down it is COVER_TAIL wide; above it the +X wall follows the cord's
    lower edge up to the cover's +X wall, so the cord lies inside the funnel; the -X wall runs
    straight from the neck to the top at the cover's wall), of its foot; y of its inner and
    outer faces. 'blind': z below which its +X wall stands in the line of sight through the
    reveal beside the column's back face (above it the cord crosses that line and the lip on
    the drive's pod has to stand over it). The foot is as low as the largest cord, on its bend
    down into the cavity, lets the deepest strip (params.SLOT_COVER_IN_MAX) close the mouth over it
    a gap below (CABLE_AIR inside the strip's inner face) and the foot plate, rising at 45 degrees from an EDGE_FLAT toe on the
    face, clear it by CABLE_AIR."""
    c = column_h
    _, k_out = cover_slopes(c)
    a = P.COVER_TAIL[0]
    yi = P.HALF + P.COVER_TAIL[1]
    yo = yi + P.COVER_WALL
    top = c + yo - k_out
    neck = _cord_low_at(c, a)
    strip = _on_way_into_cavity(c, P.HALF - P.SLOT_COVER_IN_MAX - CABLE_AIR - ENC_D / 2) + P.SLOT_COVER_GAP
    plate = _on_way_into_cavity(c, P.HALF - (CABLE_AIR + ENC_D / 2) / math.cos(math.radians(ENC_DIVE_DEG))) \
        - P.COVER_WALL * math.sqrt(2)                                 # (the diving cord's section is that much longer in y)
    foot = min(strip, plate + EDGE_FLAT)
    out = {"top": top, "neck": neck, "foot": foot, "yi": yi, "yo": yo}
    assert funnel_z(out, ARM_IN + P.COVER_WALL) < top - P.COVER_WALL      # the +X funnel meets the cover's wall under the top
    out["blind"] = funnel_z(out, P.HALF - REVEAL)
    return out


def _cord_low_at(column_h: float, x: float) -> float:
    """The lowest z at which the largest cord, CABLE_AIR round it, reaches x on its way across the
    column's back face and down into the slot: on the crossing's lower edge, or lower where its
    bend down through the mouth sags under that line."""
    from . import drive as D
    r = ENC_D / 2 + CABLE_AIR
    pts = [p for p in D.rounded(enc_lead_path(column_h), ENC_R, 1.0) if p[1] > P.HALF and abs(p[0] - x) < r]
    return min(cord_edge_z(column_h, x, -1), *(pz - math.sqrt(r ** 2 - (px - x) ** 2) for px, _, pz in pts))


def funnel_z(tl: dict[str, float], x: float) -> float:
    """z of the tail's funnel line (cover_tail) at x: up the channel's walls to the neck; on +X
    along the cord's lower edge to the cover's +X wall; on -X straight to the top at the wall."""
    a = P.COVER_TAIL[0]
    if abs(x) <= a:
        return tl["neck"]
    if x < 0:
        return tl["neck"] + (-x - a) / (ARM_IN - a) * (tl["top"] - tl["neck"])
    return tl["neck"] + (x - a) * math.tan(math.radians(ENC_CROSS_DEG))


def blind_top(column_h: float) -> tuple[float, float, float]:
    """(x, y, z) of a point of the plane that is the floor of the notch in the cover's -X wall and the top of
    the blind behind it: on the wall's inner face, at the column's back face, a reveal under the sloping
    underside of the top plate's tab. The plane rises at 45 degrees with y and falls at 45 degrees with x."""
    return -ARM_IN, P.HALF, tab_top(column_h) - P.COLUMN_STOP[1] - REVEAL * math.sqrt(2)


def cover_key(column_h: float) -> tuple[float, float, float]:
    """(z of the key's underside, z of its top at its tip, k of its top face: the plane
    z - column_h = y - k). The key stands in the back slot's mouth where neither cable is: over
    the cord's upper edge where it crosses the back face, and CABLE_AIR under the force cable
    at its largest where it comes down the slope into the mouth and bends down the cavity.
    Its top is parallel to that slope (the print's underside, at 45 degrees)."""
    c = column_h
    kw, kd, _ = P.COVER_KEY
    z0 = cord_edge_z(c, kw / 2)
    _, k = force_line(c)
    path = force_cable_path(c)
    corner = next(p for p in path if p[1] == FORCE_CAV_Y)
    into, down = (0.0, -math.sqrt(0.5), -math.sqrt(0.5)), (0.0, 0.0, -1.0)
    tb = _bend(into, down, SIG_R)
    yc, zc = FORCE_CAV_Y + SIG_R, corner[2] - tb                    # the centre of its bend down the cavity
    clear = P.SIGNAL_CABLE_D_MAX / 2 + CABLE_AIR
    yk = P.HALF - kd

    def clear_of_force(k_top: float) -> bool:
        # each point of the key's top edge, from its tip back to the tail's inner face, keeps `clear` off the line
        for i in range(41):
            y = yk + (P.HALF + P.COVER_TAIL[1] - yk) * i / 40
            z = c + y - k_top
            if y >= corner[1] + tb * math.sqrt(0.5):                 # beside the straight run down the slope
                gap = ((z - c) - y + k) / -math.sqrt(2)
            else:                                                    # beside its bend
                gap = SIG_R - math.hypot(y - yc, z - zc)
            if gap < clear:
                return False
        return True

    lo, hi = k, k + 40.0
    for _ in range(50):
        mid = (lo + hi) / 2
        lo, hi = (lo, mid) if clear_of_force(mid) else (mid, hi)
    k_top = hi
    return z0, c + yk - k_top, k_top


def web_skin(column_h: float) -> float:
    """How thick the cable cover is behind the force cable where it drops down the cap's end gap: from
    CABLE_AIR behind the cable at its largest to a reveal inside the cap's rear wall."""
    return P.HEAD_Y1 - P.HEAD_WALL - REVEAL - (arm_end_bend(column_h)[2] + SIG_D_MAX / 2 + CABLE_AIR)


def web_lane(column_h: float) -> tuple[float, float]:
    """(x0, x1) of the lane the force cable has down through the cable cover's web: where the cable at its
    largest, CABLE_AIR round it, is on its way from the walls' tops down to where the web's skin ends."""
    from . import drive as D
    r = SIG_D_MAX / 2 + CABLE_AIR
    z0 = column_h - REVEAL * (math.sqrt(2) - 1) - (P.COVER_WALL * math.sqrt(2) - web_skin(column_h))
    xs = [x for x, y, z in D.rounded(force_cable_path(column_h), SIG_R, 1.0)
          if y > P.ARM_REAR and z0 - r <= z <= column_h + P.COVER_TOP + r]
    return min(xs) - r, max(xs) + r


def cable_cover(column_h: float) -> Part:
    """Hides the arm bracket and carries the two signal cables from the head into the
    column's back slot (requirement 24). Fitted after the arm bracket and the cables, before
    the head cap. It is a cover: it holds no cable (requirement 65).

    Two side walls (|x| ARM_IN..ARM_OUT, the saddle's outer faces) run up the arm's sides
    under the cap's skirts, a reveal inside them; below the arm they close the bracket's
    sides. The -X wall starts a reveal behind the top plate and is notched, a reveal all round,
    for the top plate's tab on the column's back face. The +X wall runs on forward along the arm's side,
    over the pod's roof, to the pod's front plane: with the saddle's cheek and skin in front
    of it, it clads the arm's +X side as the top plate does the -X one. Three countersunk
    M5 x 16 into the arm's side slots, flush, so the cap's skirts pass them. A 45-degree plate
    joins the walls under the bracket; its rear face is flush with the cap's. Above the arm's
    underside the walls end inside the cap, a reveal off its rear wall, and a web a wall thick
    joins them there, behind the force cable where it drops; over the cable's lane (web_lane)
    the web thins to a skin (web_skin), which bridges the lane in the print. From just under the cap's foot plane the web and
    the walls fall back at 45 degrees to the rear face, so the cover's top passes a reveal
    under the inner edge of the cap's rear wall and every layer of it stands on the web (the
    cover prints top-down, and as one piece from the bed).

    The force cable drops inside the cap through the HEAD_END_GAP behind the arm's rear end,
    passes the bracket's horizontal leg and runs down inside the slope, tied to the saddle on
    the top plate's tab, into the back-slot mouth under the bracket's foot. The encoder's cord
    comes from the drive's pod round the column's rounded +X/back edge through a rebate inside
    the +X wall (enc_entry: open to the front only, a reveal behind the pod's rear face, so
    nothing shows from the side) and down across the back face. Under the slope a tail covers
    it there: as wide as the cover inside at the top, narrowing with the cable's line to a
    channel over the slot's mouth, whose two walls stand on the back face's flats (cover_lips).
    At its foot, where both cables are behind the slot's hooks, a key sits in the mouth and
    squares it, and the slot's cover strip takes over. Behind the reveal between the top plate
    and the -X wall the tail's wall runs on up as a blind, to a reveal under the tab's pillar:
    between them they fill that reveal's line of sight across the column's back face.

    Prints standing on the side walls' tops and the web's (-Z up): every other face is
    vertical or at 45 degrees or steeper."""
    c = column_h
    xi, xo = ARM_IN, ARM_OUT
    yf, yr = P.COVER_Y0, P.HEAD_Y1
    yfp = cover_front_px()
    yt = P.HEAD_Y1 - P.HEAD_WALL - REVEAL                              # above the arm's underside: inside the cap's rear wall
    w = P.COVER_WALL
    k_in, k_out = cover_slopes(c)
    zt = c + P.COVER_TOP
    # the top under the cap's rear wall falls back at 45 degrees from the walls' rear faces to the rear face, a
    # reveal (square to it) under the wall's inner edge: every layer of it grows from the web
    fall = yr - yt
    crest = c - REVEAL * (math.sqrt(2) - 1)
    assert crest - fall > c + yr - k_out + 1.0                        # ...and meets the rear face above the slope

    def side(y0: float):
        return [(y0, zt), (yt, zt), (yt, crest), (yr, crest - fall), (yr, c + yr - k_out), (y0, c + y0 - k_out)]

    # the +X wall: above the pod's roof it runs on forward, its underside in the cap's foot plane
    px = side(yfp) + [(yfp, c), (pod_front(), c), (pod_front(), zt)]
    part = _poly(Plane.YZ.offset(xi), px[1:], {}, xo - xi) + _poly(Plane.YZ.offset(-xo), side(yf), {}, xo - xi)
    # the web between the walls, a wall thick, and the plate: one outline, a shell thick where it falls back from
    # the web to the rear wall. It stands on the bed with the walls, so the plate starts on it
    zw = crest - w * (math.sqrt(2) - 1)                               # where the web's front face turns back
    zi = zw - (yr - yt)                                               # ...and comes to the rear wall's inner face
    assert zi > c + yr - w - k_in
    plate = [(yt - w, zt), (yt, zt), (yt, crest), (yr, crest - fall), (yr, c + yr - k_out), (yf, c + yf - k_out),
             (yf, c + yf - k_in), (yr - w, c + yr - w - k_in), (yr - w, zi), (yt - w, zw)]
    part += _poly(Plane.YZ.offset(-xo), plate, {}, 2 * xo)
    # the force cable's lane down through the web: open to the bed, and under the cap's foot plane a skin left
    # behind the cable, which bridges the lane between the web's two halves
    x0, x1 = web_lane(c)
    skin = web_skin(c)
    assert skin >= 0.8 and -xi + 2 * w < x0 and x1 < xi - 2 * w and x1 - x0 <= 25.0
    part -= box(x0, x1, yt - w - 0.1, yt - skin, crest - (w * math.sqrt(2) - skin), zt + 0.1)
    part -= box(x0, x1, yt - skin - 0.1, yt + 0.1, crest, zt + 0.1)

    # the tail: a funnel from the cover's inside width down to a channel over the slot's mouth
    tl = cover_tail(c)
    a, depth = P.COVER_TAIL
    yi, yo, z_a, z_b, z_f = tl["yi"], tl["yo"], tl["top"], tl["neck"], tl["foot"]
    assert z_f < z_b < z_a - 10.0 and a + w <= P.FLAT_HALF

    def knees(grow: float) -> tuple[float, float]:
        # z at which the funnel's upright +X wall meets its slanted one, and the slanted one the cover's +X wall,
        # each moved `grow` out from the way through
        t = math.radians(ENC_CROSS_DEG)
        sn, cs, tn = math.sin(t), math.cos(t), math.tan(t)
        z_vs = z_b - grow * cs + grow * (1 - sn) * tn
        return z_vs, z_vs + (xi - a) * tn

    def outline(grow: float, z_lo: float, z_hi: float):
        # the funnel's line (funnel_z), each piece moved `grow` out from the way through
        z_vs, z_xw = knees(grow)
        return [(-a - grow, z_lo), (a + grow, z_lo), (a + grow, z_vs), (xi + grow, z_xw), (xi + grow, z_hi),
                (-xi - grow, z_hi), (-xi - grow, z_a), (-a - grow, z_b)]

    tail = _xz(outline(w, z_f, z_a + 0.01), P.HALF, yo)
    toe = EDGE_FLAT                                                            # its foot, cut back at 45 degrees from a flat toe
    z_v = z_f - toe                                                            # (where that plane meets the column's face)
    tail -= prism_x([(P.HALF - 1.0, z_f), (P.HALF + toe, z_f), (yo + 1.0, z_v + yo + 1.0 - P.HALF), (yo + 1.0, z_v - 1.0),
                 (P.HALF - 1.0, z_v - 1.0)], -a - w - 1.0, a + w + 1.0)
    inside = P.HALF - REVEAL                                                   # in front of the cover's side walls it stays a reveal
    tail -= box(inside, xo, P.HALF - 1.0, yfp, z_f - 1.0, z_a + 10.0)          # inside the column's side faces: nothing in the
    tail -= box(-xo, -inside, P.HALF - 1.0, yf, z_f - 1.0, z_a + 1.0)          # reveals there, and clear of the top plate's edge
    # where the funnel's +X wall comes inside that line it starts (in the print) from the cover wall's front face
    # and grows forward to the column at 45 degrees, not from the line's cut face in mid-air
    # ...and only from where the wall is EDGE_FLAT inside the line, so what grows forward is never narrower than that
    z_in = funnel_z(tl, inside - EDGE_FLAT)
    tail -= prism_x([(P.HALF - 1.0, z_in - (yfp - P.HALF + 1.0)), (yfp, z_in), (yfp, tl["blind"] + 1.0), (P.HALF - 1.0, tl["blind"] + 1.0)],
                0.0, inside + 0.1)
    part += tail
    part -= _xz(outline(0.0, z_f - 20.0, c + yi - k_in + 2.0), P.HALF - 1.0, yi)        # the way through, slope and all
    # a blind behind the reveal between the top plate and the -X wall, so a look through that reveal ends on the
    # cover and not on a cable: the tail's wall carried on up along the line a reveal inside the column's side
    # face, joined to the -X wall behind the reveal. Its top is the floor of the wall's notch (below) carried on
    # inward and falling at 45 degrees toward the column's middle: parallel to the underside of the tab's pillar,
    # which stands in the reveal from there up, and a reveal under it. Every layer of it (the print's underside)
    # grows from the wall
    x_t, _, z_t = blind_top(c)
    over = _under((x_t, P.HALF, z_t), (1.0, -1.0, 1.0))
    z_lo = funnel_z(tl, -(inside - w)) - w - 1.0                               # the funnel's wall is whole on that line below here
    xb0, xb1 = -inside, -inside + w
    assert z_lo < z_t - (xb1 - x_t) - 2.0 and yf < yi - 1.0
    # (that plane meets the first piece's rear face and the second's outer face at 45 degrees in every layer: each
    # edge is cut back to a flat, on a plane that is itself at 45 degrees in the print)
    rear = yi + 0.1
    part += box(-xi - 0.1, xb1, yf, rear, z_lo, z_t + yi) & over & _under((x_t + rear - P.HALF - EDGE_FLAT, P.HALF, z_t), (1.0, 0.0, 1.0))
    part += box(xb0, xb1, P.HALF, yf + 0.1, z_lo, z_t + yi) & over \
        & _under((0.0, P.HALF + EDGE_FLAT + xb0 - x_t, z_t), (0.0, -1.0, 1.0))
    lift = w * math.sqrt(2)
    assert lift > toe
    part += prism_x([(P.HALF, z_f), (P.HALF + toe, z_f), (yo, z_v + yo - P.HALF), (yo, z_v + yo - P.HALF + lift), (P.HALF, z_v + lift)],
                -a - w, a + w)                                                          # the foot's closing plate
    # key in the back-slot mouth between the two cables (cover_key), from the tail's inner face; its top at 45 degrees
    kw, kd, kh = P.COVER_KEY
    k0, k1, k_top = cover_key(c)
    assert k1 - k0 >= kh
    yk = P.HALF - kd
    key = [(yk, k0), (yi + 0.1, k0), (yi + 0.1, c + yi + 0.1 - k_top), (yk, c + yk - k_top)]
    part += _poly(Plane.YZ.offset(-kw / 2), key, {}, kw)
    # the cord's way in: a rebate inside the +X wall, as far back as the tail's inner face; its lower end
    # (the print's roof) at 45 degrees. The cord turns in toward the column as it goes back, and the rebate's
    # outer wall follows it in at 45 degrees in plan (enc_taper)
    x0, x1, _, z0, z1 = enc_entry(c)
    keep = enc_taper(c)
    # a shell round the whole rebate. Under the ramp it is a slab from the tail's wall out, so the ramp (a roof
    # in the print) grows from the rebate's outer wall inward. Where the rebate reaches past the wall's shell
    # the wall swells out round it: the swell's lower face is that slab's, its upper one runs at 45 degrees
    # back into the wall (the print's underside), and in plan it runs back into the wall's face with the
    # rebate, to end on the tail's rear corner. Its two outer corners and the start of its run-out are rounded at R_M:
    # it reads as part of the wall
    xb = x1 + P.WALL_SHELL
    assert xb > xo
    low = knees(w)[1] - (xi + w)                                      # the lower face, z = low + x: it leaves the tail's side at
    assert low <= z0 - xi - P.WALL_SHELL * math.sqrt(2)               # the knee of its funnel, a shell or more under the ramp
    # (in front of the plate's own front face the +X wall's foot would hang under that face as a wedge: it ends on it)
    part -= box(xi + w, xo + 0.1, yfp - 0.1, yr, low + xi - 1.0, low + xo + 1.0) & _under((xi, 0.0, low + xi), (-1.0, 0.0, 1.0))
    more = keep + P.WALL_SHELL * (math.sqrt(2) - 1)                   # a shell outside the rebate's slanted wall, square to it
    y_end = yi + P.WALL_SHELL                                         # the tail's rear face
    run = y_end - (xb - xi - w)                                       # the run-out starts here, to end on the tail's rear corner
    assert yfp + more <= run
    swell = [(xi, low + xi), (xb, low + xb), (xb, z1 + P.WALL_SHELL), (xo - 0.1, z1 + P.WALL_SHELL + xb - xo + 0.1),
             (xi, z1 + P.WALL_SHELL + xb - xo + 0.1)]
    part += _xz(swell, yfp, y_end, {1: R_M, 2: R_M}) \
        & _poly(Plane.XY.offset(low + xi - 1.0), [(xi, yfp), (xb, yfp), (xb, run), (xi + w, y_end), (xi, y_end)],
                {2: R_M}, z1 - low + 20.0)
    part -= _poly(Plane.XZ.offset(-yi), [(xi - 0.1, z0 - 0.1), (x1, z0 + x1 - xi), (x1, z1), (xi - 0.1, z1)], {}, yi - yfp + 0.1) \
        & prism_z([(xi - 0.2, yfp - 0.2), (x1 + 0.1, yfp - 0.2), (x1 + 0.1, yfp + keep - 0.1), (xi - 0.2, yfp + keep + x1 - xi + 0.2)],
              z0 - 1.0, z1 + 1.0)
    # the -X wall's notch round the top plate's tab, a reveal off it all round (the tab's end shows in the wall's
    # face); its floor (the print's roof) follows the tab's underside at 45 degrees
    ty, _ = P.COLUMN_STOP
    g = REVEAL
    zn, yn = tab_crown(c) + g, P.HALF + ty + g
    zs = blind_top(c)[2] + yn - P.HALF                                  # under the tab's sloping underside, at the notch's rear
    notch = [(yf - 0.1, zn), (yn, zn), (yn, zs), (yf - 0.1, zs - (yn - yf + 0.1))]
    part -= _poly(Plane.YZ.offset(-xo - 0.1), notch, {}, xo - xi + 0.2)

    fs = []
    zs = c + P.EXT / 2
    cd, d = CSK_D, P.CLR["M5"]
    hh = (cd - d) / 2
    for s, ys in ((+1, P.COVER_SCREW_Y), (-1, P.COVER_SCREW_Y), (+1, P.COVER_FRONT_SCREW_Y)):   # under the cap's skirts: in before the cap
        part -= bore("x", s * (xi - 0.1), s * (xo + 0.1), ys, zs, d, NZ)
        part -= Pos(s * (xo - hh / 2), ys, zs) * Rot(0, -90 * s, 0) * Cone(cd / 2, d / 2, hh)   # flush
        fs.append(F("M5", (s * xo, ys, zs), (-s, 0, 0), _m5(xo - P.HALF), entry=(s * P.HALF, ys, zs),
                    slot="y", countersunk=True, before=("head_cap",)))
    return bed_chamfer(_with(part.clean(), fs), PRINT_UP["cable_cover"])


def enc_entry(column_h: float) -> tuple[float, float, float, float, float]:
    """(x0, x1, y, z0, z1): the cord's window into the cable cover, in the front plane y of the
    cover's +X wall, from the column's rounded back edge out to the rebate's wall at x1. The
    rebate takes the largest cord, CABLE_AIR round it, wherever that is behind the front face
    and outside the wall's inner face: x1 is how far out it reaches, z1 how high, and z0 is the
    foot of the 45-degree ramp (the print's roof) that stays under it all the way."""
    from . import drive as D
    y = cover_front_px()
    r = ENC_D / 2 + CABLE_AIR
    reach, top, foot = ARM_IN, -math.inf, math.inf
    for px, py, pz in D.rounded(enc_lead_path(column_h), ENC_R, 1.0):
        if py + r <= y:
            continue
        re = math.sqrt(r ** 2 - max(0.0, y - py) ** 2)                # the cord's section behind the face, round this point
        if px + re <= ARM_IN:
            continue
        reach, top = max(reach, px + re), max(top, pz + re)
        foot = min(foot, pz - (px - ARM_IN) - re * math.sqrt(2))       # the ramp's foot that passes under this round
    return P.FLAT_HALF, reach, y, foot, top


def enc_taper(column_h: float) -> float:
    """How far behind the cover's front face the cord's rebate keeps its full reach (enc_entry's
    x1) before its outer wall turns in at 45 degrees in plan: the least that leaves the largest
    cord, CABLE_AIR round it, inside that slanted wall all the way back."""
    from . import drive as D
    _, x1, y, _, _ = enc_entry(column_h)
    r = ENC_D / 2 + CABLE_AIR
    far = max(px + py for px, py, _ in D.rounded(enc_lead_path(column_h), ENC_R, 1.0) if py + r > y and px + r > ARM_IN)
    return max(0.0, far + r * math.sqrt(2) - y - x1)


def cover_lips(column_h: float) -> dict[str, tuple[tuple[float, ...], tuple[int, int, int], float]]:
    """The tail's two walls on the column's back face, as saddle_bearing gives the saddle's:
    each as (a 0.2-thick box just inside the face, the face's outward normal, the gap: 0).
    They stand on the flats either side of the slot's mouth. For the tests."""
    tl = cover_tail(column_h)
    a, g = P.COVER_TAIL[0], 0.2
    z0, z1 = tl["foot"] + P.COVER_WALL * math.sqrt(2) + 1.0, tl["neck"] - 1.0
    return {f"lip_{n}": (tuple(sorted((s * (a + 0.1), s * (a + P.COVER_WALL - 0.1)))) + (P.HALF - g, P.HALF, z0, z1), Y, 0.0)
            for s, n in ((-1, "nx"), (1, "px"))}


# =====================================================================================
# The head cap
# =====================================================================================
def head_cap_dims(column_h: float) -> dict[str, float]:
    """The head cap's top face and its ceiling (the top's underside), for a column column_h long."""
    c = column_h
    top = c + P.EXT + P.HEAD_CAP_H
    return {"top": top, "ceil": top - P.HEAD_WALL}


def head_cap(column_h: float) -> Part:
    """Closes the arm, the saddle's ring and the DS2 Addon on its carrier. Printed
    ceiling-down. It owns the head: one box from the arm's underside up, with nothing of the
    arm, the saddle's ring or any screw showing at its front or sides (requirements 29, 30,
    50). It is a cover: nothing is fixed to it and no lead is tied to it, so it lifts off
    with every plug still in (requirement 65).

    Shell: x +-HEAD_HALF_X, y HEAD_Y0..HEAD_Y1, R4 on its four vertical edges, ceiling 3 thick
    at the top, a C3 round the top and a C1 round the foot (requirement 31). All four walls
    drop to the arm's underside, and what they close over leaves only a reveal open under the
    cap (requirement 62): the front wall stands a reveal off the saddle's front wall; the side
    skirts a reveal off the saddle's cheeks, the top plate and the cable cover's walls, whose
    screws are flush; the rear wall stands HEAD_END_GAP behind the arm's end (the force cable
    drops there into the cable cover, whose top closes it a reveal under the wall's foot).
    Two tubes stand on the arm's top through the carrier's spine: M5 x 16
    down through them into top-slot T-nuts, heads counterbored deep (they show from above
    only). Each seat is the counterbore's ceiling in the print, so one layer (SEAT_SKIN) is left
    across the screw's hole there and the seat prints as a bridge; the screw pushes through it.
    It goes on last, after the saddle is set with the alignment gauge and the cables are in."""
    c = column_h
    dm = head_cap_dims(c)
    top, ceil = dm["top"], dm["ceil"]
    x, t = P.HEAD_HALF_X, P.HEAD_WALL
    y0, y1 = P.HEAD_Y0, P.HEAD_Y1
    zl = c + P.EXT
    plan = [(-x, y0), (x, y0), (x, y1), (-x, y1)]
    part = rprism(Plane.XY.offset(c + C_EDGE), plan, R_M, top - C_SIG - c - C_EDGE)
    lid = fillet(Polygon(*plan, align=None).vertices(), R_M)
    part += extrude(Plane.XY.offset(top - C_SIG) * lid, amount=C_SIG, taper=45)                    # C3 top perimeter
    part += extrude(Plane.XY.offset(c + C_EDGE) * lid, amount=C_EDGE, dir=(0, 0, -1), taper=45)     # C1 round the foot
    part = part.clean()
    part -= box(-x + t, x - t, y0 + t, y1 - t, c - 1.0, ceil)                    # inside

    fs = []
    # tubes + counterbored M5 x 16 into the top slot: the counterbore reaches down the tube
    head_to_face = P.HEAD_CAP_SCREW_HF
    zf = zl + head_to_face
    assert top - zf >= P.HEAD_H["M5"] + CBORE_EXTRA_H - 1e-9 and tnut_length(head_to_face) == _m5(head_to_face)
    for ty in P.HEAD_TUBE_Y:
        part += cyl_z(zl, ceil + 0.5, 0.0, ty, P.HEAD_TUBE_D)
        part -= bore("z", zl - 0.1, zf - P.SEAT_SKIN, 0.0, ty, P.CLR["M5"])      # a skin across the hole under the seat:
        part -= bore("z", zf, top + 0.1, 0.0, ty, P.HEAD_D["M5"] + CBORE_EXTRA_D)   # the seat prints as one bridge
        fs.append(F("M5", (0.0, ty, zf), NZ, _m5(head_to_face), entry=(0.0, ty, zl), slot="y"))
    # MaD wordmark, debossed on the front face
    part -= _wordmark(y0, c + 31.0)
    return _with(part, fs)


def _wordmark(y_face: float, z_mid: float) -> Part:
    """'MaD', WORDMARK_H cap height, debossed WORDMARK_DEEP into the face at y = y_face (facing -Y).
    The cap prints ceiling-down, so the lower side of every stroke is a roof in the print: each
    is chamfered at 45 degrees from the deboss's floor out to the face (the letters cut straight
    in, and cut again on a 45-degree slant down and out)."""
    m = Text("M", font_size=10.0).bounding_box()
    size = 10.0 * WORDMARK_H / (m.max.Y - m.min.Y)
    txt = Text("MaD", font_size=size)
    bb = txt.bounding_box()
    face = Pos(-bb.center().X, -(bb.min.Y + (bb.max.Y - bb.min.Y) / 2), 0) * txt
    pl = Plane(origin=(0.0, y_face + WORDMARK_DEEP, z_mid), x_dir=(1, 0, 0), z_dir=(0, -1, 0))
    return extrude(pl * face, amount=WORDMARK_DEEP + 0.5) + \
        extrude(pl * face, amount=(WORDMARK_DEEP + 0.5) * math.sqrt(2), dir=(0.0, -1.0, -1.0))


# =====================================================================================
# The harness's tie points on the head
# =====================================================================================
def harness_anchors(L) -> dict[str, tuple[tuple[float, float, float], tuple[float, float, float], str]]:
    """Station -> (position of the bar or web the cable is held on, the way the cable runs
    there, kind) of every anchor the head carries: the cell leads' clamp under the saddle
    (SAD-C) and their tie on the carrier's front fin (DS2-J2); the force cable's three tie
    windows in the carrier's long fin (DS2-J1 at the jacket's end behind J1, DS2-S midway,
    DS2-R on the bend over the arm's end) and its tie saddle on the top plate's tab inside
    the cable cover (TP-T). The cap, the cable cover and the slot strips carry none."""
    from .frame import tab_saddle
    c = L.column_h
    w = lead_way(L.cell_z0)
    at, along = ds2_lead_tie(c)
    out = {"SAD-C": ((w["xm"], w["yc"], w["z"]), X, CLAMP), "DS2-J2": (at, along, SADDLE)}
    for name, (at, along, _) in zip(("DS2-J1", "DS2-S", "DS2-R"), ds2_fin_ties(c)):
        out[name] = (at, along, SADDLE)
    at, along = tab_saddle(c)
    out["TP-T"] = (at, along, SADDLE)
    return out


def harness_channels(L) -> dict[str, tuple[float, float, float, float, float, float]]:
    """Name -> (x0, x1, y0, y1, z0, z1) of the covered ways in which a cable needs no tie
    (requirement 65): the leads' lane and bay in the saddle; the drive's pod, closed all round,
    where the encoder's cord runs from its gland to the column's rear corner; the channel the
    cable cover's tail makes with the column's back face, with the rebate in its +X wall, where
    the cord lies from the column's edge until it is in the slot; and the column's slots under
    their strips."""
    from . import drive as D
    from .frame import slot_channels
    c = L.column_h
    w = lead_way(L.cell_z0)
    tl = cover_tail(c)
    return {"saddle": (w["x_boss"], ARM_OUT, w["ya"], w["y_end"], L.cell_z0, c),
            "pod": D.encoder_cover_box(c - REVEAL),
            "cover-tail": (-ARM_IN, enc_entry(c)[1], P.HALF, tl["yi"], tl["foot"], tl["top"])} | slot_channels(L)


# --- this module's contribution to the machine --------------------------------------
PRINT_UP = {"cell_plate": Y, "head_cap": NZ, "top_plate_nx": X, "cable_cover": NZ, "ds2_carrier": Y, "lead_clamp": Z}
QTY = {}
KIND = {"load_cell": "cell", "board": "pcb", "arm": "alu", "arm_bracket": "dark",     # painted black: its edge shows in the reveal beside the cable cover
        "cell_plate": "printed", "head_cap": "printed", "top_plate_nx": "printed", "cable_cover": "printed",
        "ds2_carrier": "printed", "lead_clamp": "printed"}


def print_parts(L) -> dict[str, Part]:
    """Every printed head part where it sits for layout L."""
    c = L.column_h
    from .frame import top_plate
    return {"cell_plate": cell_plate(L.cell_z0 + P.CELL_W, c), "head_cap": head_cap(c),
            "top_plate_nx": top_plate(-1, c), "cable_cover": cable_cover(c), "ds2_carrier": ds2_carrier(c),
            "lead_clamp": lead_clamp(L.cell_z0)}


def assembly_parts(L) -> dict[str, Part]:
    """The arm, its bracket, the load cell and the DS2 Addon, and the printed head parts."""
    c = L.column_h
    return {"arm": V.arm(c), "arm_bracket": arm_bracket(c), "load_cell": V.load_cell(L.cell_z0),
            "board": ds2_board(c)} | print_parts(L)
