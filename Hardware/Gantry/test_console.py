"""Console and electronics bays: the controls on the front bevels and the boards in the rear
bays fit, print, screw together and keep their clearances (spec 4, 7, 10, 15).

    .venv/bin/pytest -q test_console.py

The trays belong to the plinth package. Until parts.plinth has a tray(qx, qy), these tests
use a stand-in: the spec's tray envelope (walls 3, floor z -44..-40, wall top 42, the 45 deg
bevel) with only this package's features merged in.
"""

import math
from functools import lru_cache

import pytest
from build123d import Cylinder, Plane, Polygon, Pos, extrude

import assembly as A
import hardware as HW
import harness as H
import params as P
import parts
import sourcing
import test_fit as TF
import vitamins_console as VC
from geom import bore, box
from parts import console as C, plinth as PL

QUADS = [(-1, -1), (1, -1), (-1, 1), (1, 1)]
NAMES = {(-1, -1): "tray_fl", (1, -1): "tray_fr", (-1, 1): "tray_rl", (1, 1): "tray_rr"}
FLOOR_TOP = P.FLOOR_Z0 + P.FLOOR_T
RL_NEW = ("usb_block", "usb_plate", "ctrl_adapter", "prop_plug", "dcdc_5v", "dcdc_12v", "rl_carrier")
RR_NEW = ("f2_fuse", "r_inrush", "wagos", "wago_holder", "jack_block")
TRAY_OF = {"RL": "tray_rl", "RR": "tray_rr", "FL": "tray_fl", "FR": "tray_fr"}


def _standin(qx: int, qy: int):
    """The spec's tray envelope, without the plinth package's own features."""
    lo, hi = P.SEAM, P.PLINTH_HALF
    w = P.WALL_PANEL
    xa, xb = sorted((qx * lo, qx * hi))
    xi0, xi1 = sorted((qx * (lo + w), qx * (hi - w)))
    if qy > 0:
        outer = box(xa, xb, lo, hi, P.FLOOR_Z0, P.WALL_TOP)
        return outer - box(xi0, xi1, lo + w, hi - w, P.FLOOR_Z0 + P.FLOOR_T, P.WALL_TOP + 1)
    r2 = w * math.sqrt(2)                                               # inner bevel line: z = y + 175 - 3 sqrt 2
    prof = [(-hi, P.FLOOR_Z0), (-lo, P.FLOOR_Z0), (-lo, P.WALL_TOP), (-(hi - 45.0 - r2), P.WALL_TOP),
            (-(hi - 45.0 - r2), P.DECK_Z), (-(hi - 45.0), P.DECK_Z), (-hi, 0.0)]
    cav = [(-(hi - w), P.FLOOR_Z0 + P.FLOOR_T), (-(lo + w), P.FLOOR_Z0 + P.FLOOR_T), (-(lo + w), 50.0),
           (50.0 - hi + r2, 50.0), (-(hi - w), -(hi - w) + hi - r2)]
    o = extrude(Plane.YZ.offset(xa) * Polygon(*prof, align=None), amount=xb - xa)
    c = extrude(Plane.YZ.offset(xi0) * Polygon(*cav, align=None), amount=xi1 - xi0)
    return o - c


@lru_cache(maxsize=None)
def tray(qx: int, qy: int):
    """The real tray if the plinth package provides one, else the stand-in with our features."""
    real = getattr(parts.plinth, "tray", None)
    if real is not None:
        return real(qx, qy)
    t = _standin(qx, qy)
    add, cut, fs = C.tray_features(qx, qy)
    if add is not None:
        t = t + add
    if cut is not None:
        t = t - cut
    t.fasteners = fs
    return t


@pytest.fixture(scope="module")
def trays():
    return {NAMES[q]: tray(*q) for q in QUADS}


@pytest.fixture(scope="module")
def vit():
    return C.vitamin_parts() | {"driver": VC.tb6600()}


@pytest.fixture(scope="module")
def prints():
    """The package's prints where they sit in the machine."""
    return C.placed_prints()


def _fasteners(trays):
    return [f for t in trays.values() for f in getattr(t, "fasteners", [])]


# --- the features themselves ----------------------------------------------------------------
@pytest.mark.parametrize("q", QUADS)
def test_each_quadrants_features_are_valid_solids(q):
    add, cut, fs = C.tray_features(*q)
    assert cut is not None
    for s in (add, cut):
        if s is not None:
            assert all(x.is_valid for x in s.solids())


@pytest.mark.parametrize("q", QUADS)
def test_each_tray_with_its_features_is_one_valid_solid_that_prints_without_support(trays, q):
    t = trays[NAMES[q]]
    assert len(t.solids()) == 1 and t.is_valid
    bed = Pos(0, 0, -P.FLOOR_Z0) * t                                    # tray_* prints floor-down (PRINT_UP Z)
    assert TF._overhangs(bed) == []


@pytest.mark.parametrize("q", QUADS)
def test_the_features_leave_no_sliver_faces(trays, q):
    tiny = [(round(f.center().X, 2), round(f.center().Y, 2), round(f.center().Z, 2))
            for f in trays[NAMES[q]].faces() if f.area < 0.02]
    assert tiny == []


def test_the_added_features_stay_inside_their_quadrant():
    """Everything this package adds to a tray lies within the tray's own plan and height:
    nothing stands out of the rear wall (requirement 64's clips are inside, at the mouths)."""
    for qx, qy in QUADS:
        add, _, _ = C.tray_features(qx, qy)
        xs, ys = sorted((qx * P.SEAM, qx * P.PLINTH_HALF)), sorted((qy * P.SEAM, qy * P.PLINTH_HALF))
        assert (add - box(xs[0], xs[1], ys[0], ys[1], P.FLOOR_Z0, P.DECK_Z)).volume < 1e-3, (qx, qy)


@pytest.mark.parametrize("name", list(C.PRINT_UP))
def test_the_console_prints_are_one_solid_each_and_print_without_support(name):
    p = C.print_parts(None)[name]
    assert len(p.solids()) == 1 and p.is_valid
    bed = A.on_bed(name, p)
    assert TF._overhangs(bed) == []
    bb = bed.bounding_box()
    assert max(bb.size.X, bb.size.Y) <= P.BED_NEW[0] and bb.size.Z <= P.BED_NEW[2]
    assert parts.KIND[name] == "printed" and parts.QTY[name] == 1


# --- fit --------------------------------------------------------------------------------------
def test_the_bought_and_printed_parts_clear_the_trays_and_each_other(trays, vit, prints):
    assert A.clashes(vit | prints, trays) == []
    assert A.clashes(vit | prints, vit | prints) == []


def _near(a, b, gap: float = 0.5) -> bool:
    """Two parts' boxes overlap (a real-model boolean is slow: skip the pairs that cannot touch)."""
    p, q = a.bounding_box(), b.bounding_box()
    return all(lo1 - gap < hi2 and lo2 - gap < hi1 for lo1, hi1, lo2, hi2 in (
        (p.min.X, p.max.X, q.min.X, q.max.X), (p.min.Y, p.max.Y, q.min.Y, q.max.Y), (p.min.Z, p.max.Z, q.min.Z, q.max.Z)))


@pytest.fixture(scope="module")
def plinth_rest():
    """The rest of the plinth package's parts (its trays are `trays`): the four lids, the drip
    tray, the end closures, the skeleton, the ballast, the brackets and the feet."""
    PL = parts.plinth
    out = dict(PL.skeleton_parts())
    for q, (qx, qy) in PL.QUADS.items():
        out[f"lid_{q}"] = PL.lid(qx, qy)
    out["drip_tray"] = PL.drip_tray()
    for name in PL.CLOSURES:
        out[name] = PL.end_closure(name.rsplit("_", 1)[1])
    return out


def test_the_bay_contents_clear_the_lids_and_the_rest_of_the_plinth(vit, prints, plinth_rest):
    """With the lids on: their ribs (z 34..42), bosses and legs, the cross, its brackets, the
    ballast, the drip tray and the end closures all miss everything this package puts in the
    bays and on the bevels."""
    mine = vit | prints
    hits = [(a, b, round((pa & pb).volume, 2)) for a, pa in mine.items() for b, pb in plinth_rest.items()
            if _near(pa, pb) and (pa & pb).volume > 1e-3]
    assert hits == []


def test_the_real_models_are_used_at_the_spec_poses():
    assert all(VC.models_used().values())
    tb = VC.tb6600().bounding_box()
    x0, x1, y0, y1, z0, z1 = P.TB6600_BOX
    assert (tb.min.X, tb.max.X, tb.min.Y, tb.max.Y, tb.min.Z, tb.max.Z) == pytest.approx((x0, x1, y0, y1, z0, z1),
                                                                                          abs=0.01)
    e = VC.edge_board().bounding_box()
    assert (e.min.X, e.max.X, e.min.Y, e.max.Y, e.min.Z) == pytest.approx(
        (-118.85 + P.EDGE_DX, -25.505 + P.EDGE_DX, 26.0, 170.145, P.EDGE_POSE[2]), abs=0.01)


def test_the_edge_bosses_sit_under_the_boards_holes():
    """The STEP's own M3 holes (r 2.0 cylinders) are where the bosses are."""
    from build123d import GeomType
    from OCP.BRepAdaptor import BRepAdaptor_Surface
    board = max(VC.edge_board().solids(), key=lambda s: s.volume)
    holes = set()
    for f in board.faces():
        if f.geom_type == GeomType.CYLINDER:
            cy = BRepAdaptor_Surface(f.wrapped).Cylinder()
            if abs(cy.Radius() - 2.0) < 0.01:
                holes.add((round(cy.Location().X(), 1), round(cy.Location().Y(), 1)))
    assert holes == {(round(x, 1), round(y, 1)) for x, y in VC.edge_holes()}


def _connector_box(ref: str):
    """The plan box and top of the v0.3 model's solids standing over a connector's pin 1."""
    x, y = VC.edge_connector(ref)
    hits = [s.bounding_box() for s in VC.edge_board().solids()
            if (b := s.bounding_box()).min.X - 0.5 <= x <= b.max.X + 0.5 and b.min.Y - 0.5 <= y <= b.max.Y + 0.5
            and b.max.Z > VC.EDGE_TOP + 5.0]
    assert hits, ref
    return (min(b.min.X for b in hits), max(b.max.X for b in hits), min(b.min.Y for b in hits),
            max(b.max.Y for b in hits), max(b.max.Z for b in hits))


def test_the_board_is_the_v03_carrier_with_j4_and_j25():
    """v0.3 (origin/main #309): J4 is a Micro-Fit 2x3 (two rows of three at 3 mm, about
    12 x 16 with its pegs) and J25 a 1x3 2.54 header (7.6 long) between J20 and J21."""
    assert P.EDGE_MODEL == "mad_edge_v03/mad_edge.step"
    x0, x1, y0, y1, _ = _connector_box("J4")
    assert 9.0 < x1 - x0 < 13.0 and 12.0 < y1 - y0 < 18.0
    x0, x1, y0, y1, _ = _connector_box("J25")
    assert x1 - x0 < 3.0 and 7.0 < y1 - y0 < 8.0
    j20, j21, j25 = (VC.edge_connector(r) for r in ("J20", "J21", "J25"))
    assert j21[1] < j25[1] < j20[1]


@pytest.mark.parametrize("ref", ["J4", "J20", "J21", "J25"])
def test_the_connectors_a_builder_plugs_stay_reachable_from_above(trays, vit, prints, ref):
    """With the RL lid off, the column over each connector is empty up to the wall top, so its
    plug goes on and comes off: the CTRL link (J4), the drive and encoder (J20, J21) and the
    encoder supply (J25)."""
    x0, x1, y0, y1, top = _connector_box(ref)
    column = box(x0, x1, y0, y1, top + 0.5, P.WALL_TOP)
    everything = {k: v for k, v in (trays | vit | prints).items() if k != "edge_board"}
    assert [k for k, v in everything.items() if (column & v).volume > 1e-3] == []


def test_the_p2_card_stays_reachable_from_above(trays, vit, prints):
    """The P2's microSD is reached from above with the RL lid off."""
    bb = vit["p2_module"].bounding_box()
    column = box(bb.min.X, bb.max.X, bb.min.Y, bb.max.Y, bb.max.Z + 0.5, P.WALL_TOP)
    others = {k: v for k, v in (trays | vit | prints).items() if k != "p2_module"}
    assert [k for k, v in others.items() if (column & v).volume > 1e-3] == []


def test_the_tb6600_terminals_all_face_the_bay_front_and_the_tie_arches_miss_them(trays):
    """The model has all 12 terminals on one face (not split -Y/+Y as the spec said). The ties
    U-turn under four arches on the floor top (no slot through the floor): each arch's tunnel
    runs along Y and is open, and the floor under it is whole."""
    drv = VC.tb6600()
    x0, x1, y0, y1, z0, z1 = P.TB6600_BOX
    term = drv & box(x0, x1, y0, y0 + 11.5, z0, z1)                    # model x 28.5..40
    tb = term.bounding_box()
    assert tb.min.Y == pytest.approx(y0, abs=0.01)
    assert (drv & box(x0, x1, y1 - 11.5, y1, -14.0, 1.5)).bounding_box().min.X == pytest.approx(x0, abs=0.5)  # plain side
    t = trays["tray_rr"]
    ax, ay, ah = P.TIE_ARCH
    tw, th = P.TIE_TUNNEL
    arches = C.tb6600_arches()
    assert len(arches) == 4
    for x, y in arches:
        assert x + ax / 2 < tb.min.X or x - ax / 2 > tb.max.X
        assert y + ay / 2 <= y0 - P.TIE_ARCH_GAP + 1e-6 or y - ay / 2 >= y1 + P.TIE_ARCH_GAP - 1e-6
        tunnel = box(x - tw / 2 + 0.2, x + tw / 2 - 0.2, y - ay / 2 - 1.0, y + ay / 2 + 1.0, FLOOR_TOP + 0.1,
                     FLOOR_TOP + th - 0.1)
        assert (t & tunnel).volume < 1e-3                                   # the strap passes along Y
        bridge = box(x - tw / 2, x + tw / 2, y - ay / 2, y + ay / 2, FLOOR_TOP + th + 0.1, FLOOR_TOP + ah - 0.1)
        assert (t & bridge).volume == pytest.approx(bridge.volume, rel=1e-3)
        floor = box(x - ax / 2, x + ax / 2, y - ay / 2, y + ay / 2, P.FLOOR_Z0 + 0.1, FLOOR_TOP - 0.1)
        assert (t & floor).volume == pytest.approx(floor.volume, rel=1e-3)


def test_the_tb6600_fin_channels_stay_open_at_both_ends(trays):
    """Only the ribs (along the fins), the sills under the fin tips and two corner posts touch it."""
    x0, x1, y0, y1, z0, z1 = P.TB6600_BOX
    t = trays["tray_rr"]
    for xa, xb in ((P.SEAM + P.WALL_PANEL, x0), (x1, x1 + 3.0)):
        window = box(xa, xb, P.TB6600_RIB_Y[0] + 2.0, P.TB6600_RIB_Y[1] - 4.0, z0, z0 + 11.0)
        assert (t & window).volume < 1e-3

def test_the_tb6600s_bay_takes_a_driver_a_millimetre_longer_and_any_deeper(trays, prints):
    """The tray is not cut to the model's 96.0: the two posts at each end stand TB_FIT off it,
    so a driver up to a millimetre longer lies between them, on the same ribs, and the ties
    hold a shorter one. Nothing printed stands in front of the terminal face or within a
    millimetre over the cover: a deeper driver (DFRobot gives 71 where the model is 70.5)
    lies further forward, a taller one higher."""
    x0, x1, y0, y1, z0, z1 = P.TB6600_BOX
    t, f = trays["tray_rr"], C.TB_FIT
    assert f >= 0.5
    longest = box(x0 - f, x1 + f, y0 - 5.0, y1, z0, z1 + 1.0)
    assert [(k, round((v & longest).volume, 3)) for k, v in ({"tray_rr": t} | prints).items() if (v & longest).volume > 1e-3] == []
    for e0, e1 in ((x0 - f - 1.0, x0 - f - 0.05), (x1 + f + 0.05, x1 + f + 1.0)):     # a post at each end, front and rear
        for py0, py1 in ((P.TB6600_RIB_Y[0] - 3.2, P.TB6600_RIB_Y[0] + 1.7), (y1 - 4.95, y1 - 0.05)):
            post = box(e0, e1, py0, py1, z0 + 0.05, -7.05)
            assert (t & post).volume == pytest.approx(post.volume, rel=1e-3)
    for ry in P.TB6600_RIB_Y:                                                           # the ribs, under its whole length
        rib = box(x0 + 0.05, x1 - 0.05, ry - 1.95, ry + 1.95, z0 - 1.0, z0 - 0.01)
        assert (t & rib).volume == pytest.approx(rib.volume, rel=1e-3)



# --- the RR power bay -------------------------------------------------------------------------
def test_k1_f1_and_f2_sit_on_the_rail_inside_its_length(vit):
    """F2 (T2A, on SW after the rocker) beside F1 (T3.15A, motor branch). The rail is a 45 mm
    cut that stops 1 mm short of the bay's outer wall (a cut rail is not a fit)."""
    x0, x1, _ = P.DIN_RAIL
    assert P.PLINTH_HALF - P.WALL_PANEL - x1 >= 1.0 and x1 - x0 == pytest.approx(45.0)
    spans = sorted((vit[k].bounding_box().min.X, vit[k].bounding_box().max.X) for k in ("k1_relay", "f1_fuse", "f2_fuse"))
    assert spans[0][0] >= x0 and spans[-1][1] <= x1
    assert all(a[1] <= b[0] + 1e-6 for a, b in zip(spans, spans[1:]))
    for k in ("k1_relay", "f1_fuse", "f2_fuse"):
        assert vit[k].bounding_box().min.Z == pytest.approx(VC.RAIL_TOP)


def test_the_din_rail_screws_clamp_the_rail_to_the_floor(trays, vit):
    """Each nut is pressed into a pocket from the floor's underside under a DIN_NUT_SKIN skin, so
    the M3 clamps the rail's web and that skin (a loose nut under the floor would clamp only the
    web). Each screw stands DIN_SLOT_IN into one of the slotted rail's web slots (6.3 x 18 on a
    25 pitch: the two screws are one pitch apart). Its head bears on an ISO 7093-1 washer
    (9 mm), which spans the slot a cap head would drop into, and an ISO 7089 on it: with the
    1 mm web they make up DIN_SCREW_STACK."""
    t = trays["tray_rr"]
    yc = P.DIN_RAIL[2]
    fs = [f for f in C.tray_features(1, 1)[2] if f.head[0] in P.DIN_RAIL_SCREW_X and f.head[1] == yc]
    assert len(fs) == 2
    sw, sl, pitch = P.DIN_RAIL_SLOT
    assert P.DIN_RAIL_SCREW_X[1] - P.DIN_RAIL_SCREW_X[0] == pytest.approx(pitch) and VC.DIN_SLOT_IN == 5.5
    (d1, t1), (d2, t2) = P.DIN_WASHERS
    assert (d1, t1, d2, t2) == (9.0, 0.8, 7.0, 0.5) and P.DIN_SCREW_STACK == pytest.approx(2.3)
    assert d1 >= sw + 2.0 and d2 > P.HEAD_D["M3"] and P.HEAD_D["M3"] < sw + 0.5 < d1      # the big one spans the slot
    rail = vit["din_rail"]
    for sx in P.DIN_RAIL_SCREW_X:                                                 # the slot is open round the shank
        assert (rail & box(sx - 2.0, sx + 2.0, yc - sw / 2 + 0.05, yc + sw / 2 - 0.05, FLOOR_TOP - 0.1, FLOOR_TOP + 1.1)).volume < 1e-3
        assert (rail & box(sx - 2.0, sx + 2.0, yc + sw / 2 + 0.05, yc + sw / 2 + 1.0, FLOOR_TOP, FLOOR_TOP + 1.0)).volume > 1.0
    assert vit["din_washers"].volume == pytest.approx(
        2 * sum(math.pi / 4 * (d * d - (P.CLR["M3"] - 0.2) ** 2) * th for d, th in P.DIN_WASHERS), rel=1e-3)
    assert A.clashes({"din_washers": vit["din_washers"]}, trays | {k: v for k, v in vit.items() if k != "din_washers"}) == []
    for f in fs:
        assert f.head[2] == pytest.approx(vit["din_washers"].bounding_box().max.Z) == pytest.approx(FLOOR_TOP + P.DIN_SCREW_STACK)
        x = f.head[0]
        skin = box(x - 2.6, x + 2.6, yc - 2.6, yc + 2.6, FLOOR_TOP - P.DIN_NUT_SKIN + 0.05, FLOOR_TOP - 0.05)
        ring = skin - Pos(x, yc, FLOOR_TOP - 0.6) * Cylinder(P.CLR["M3"] / 2 + 0.05, 2.0)
        assert (t & ring).volume == pytest.approx(ring.volume, rel=1e-3)        # printed skin between web and nut
        nut_z = f.head[2] - f.nut_at
        assert nut_z == pytest.approx(FLOOR_TOP - P.DIN_NUT_SKIN)
        below = Pos(x, yc, (P.FLOOR_Z0 + nut_z) / 2) * Cylinder(2.5, nut_z - P.FLOOR_Z0 - 0.1)
        assert (t & below).volume < 1e-3                                      # the pocket opens under the floor


def test_no_floor_screw_shows_its_tip_under_the_tray(trays):
    """The DIN rail's and the Wago holder's M3 x 6 go down into nuts pressed in from under the
    floor. Each head bears its stack over the floor top (the rail's web and two washers,
    DIN_SCREW_STACK; the holder's base, FLOOR_SCREW_STACK), so the tip ends inside the floor,
    in its nut's pocket, and has passed right through the nut. An M3 x 8 (the next length
    the machine uses) would stand out under the tray at either, and the rail cannot stand
    higher: K1 on it is 3 mm under the lid already."""
    yc, hy = P.DIN_RAIL[2], P.WAGO_HOLDER_C[1]
    fs = [f for f in C.tray_features(1, 1)[2] if f.dir == (0, 0, -1) and f.size == "M3"]
    assert sorted((f.head[0], f.head[1]) for f in fs) == sorted(
        [(x, yc) for x in P.DIN_RAIL_SCREW_X] + [(x, hy) for x in P.WAGO_SCREW_X])
    for f in fs:
        stack = P.DIN_SCREW_STACK if f.head[1] == yc else P.FLOOR_SCREW_STACK
        tip = f.head[2] - f.length
        assert f.length == P.FLOOR_SCREW_L == 6.0 and f.head[2] == pytest.approx(FLOOR_TOP + stack)
        assert tip >= P.FLOOR_Z0 - 1e-9                                       # nothing stands out under the tray
        nut_far = f.head[2] - f.nut_at - P.NUT_H["M3"]
        assert tip <= nut_far + 1e-9 and nut_far >= P.FLOOR_Z0                # through the whole nut, which is inside too
        assert f.head[2] - 8.0 < P.FLOOR_Z0                                   # why not an M3 x 8
    assert C.WAGO_BASE == pytest.approx(P.FLOOR_SCREW_STACK)                  # the holder's lands are its base
    assert VC.k1_relay().bounding_box().max.Z + 3.0 > P.WALL_TOP - 0.2         # ... nor a raised rail


def test_the_inrush_resistor_sits_on_its_saddles_off_the_floor_with_a_tie_arch_under_it(trays, vit):
    r = vit["r_inrush"].bounding_box()
    x, y, z = P.R_INRUSH_XYZ
    assert r.min.Z - FLOOR_TOP >= 5.0                                          # air under it
    t = trays["tray_rr"]
    l, d, _ = P.R_INRUSH
    for xe in (x - l / 2 + 1.0, x + l / 2 - 1.0):                             # a saddle under each end
        under = box(xe - 0.5, xe + 0.5, y - 1.0, y + 1.0, FLOOR_TOP, z - d / 2 - 0.05)
        assert (t & under).volume > 0.5
    ax, ay, ah = P.TIE_ARCH
    tw, th = P.TIE_TUNNEL
    assert FLOOR_TOP + ah < z - d / 2                                          # the arch's bridge is under the body
    bridge = box(x - tw / 2, x + tw / 2, y - 1.0, y + 1.0, FLOOR_TOP + th + 0.1, FLOOR_TOP + ah - 0.1)
    assert (t & bridge).volume == pytest.approx(bridge.volume, rel=1e-3)
    tunnel = box(x - tw / 2 + 0.2, x + tw / 2 - 0.2, y - ay / 2 - 1.0, y + ay / 2 + 1.0, FLOOR_TOP + 0.1,
                 FLOOR_TOP + th - 0.1)
    assert (t & tunnel).volume < 1e-3
    assert r.min.Y > P.SEAM + P.WALL_PANEL + P.FRAME_PAD[1] + 1.0 + P.HEAD_H["M5"]   # clear of the frame screw's head


def test_the_eight_wagos_of_x1_stand_in_their_holder_with_room_to_open_their_levers(vit, prints):
    """Junction X1 needs eight: SW x 2, 0 V x 3 and the relay chain's joints N1, N2, N3, so that
    every device lead ends in its own lever (requirement 70)."""
    w, h, d = P.WAGO_221
    cells = VC.wago_cells()
    assert len(cells) == 8 and len({round(x, 3) for x, _ in cells}) == 4 and len({round(y, 3) for _, y in cells}) == 2
    assert all(k in VC.wagos.__doc__ for k in ("SW", "0 V", "N1", "N2", "N3"))
    assert vit["wagos"].volume == pytest.approx(8 * w * h * d, rel=1e-6)
    hb = prints["wago_holder"].bounding_box()
    assert (hb.min.X + hb.max.X) / 2 == pytest.approx(P.WAGO_HOLDER_C[0]) and len(prints["wago_holder"].solids()) == 1
    for x, y in cells:
        assert hb.min.X < x - w / 2 and x + w / 2 < hb.max.X and hb.min.Y < y - h / 2 and y + h / 2 < hb.max.Y
    assert all(C.WAGO_POCKET[i] - P.WAGO_221_MOST[i] >= 0.2 - 1e-9 for i in (0, 1))   # the larger of WAGO's two sizes goes in
    lever = P.WAGO_LEVER_MOST                                                   # the longest open lever the bay takes
    assert lever >= P.WAGO_LEVER + 0.5
    ys = sorted({y for _, y in cells})
    _, _, _, y1, _, z1 = P.TB6600_BOX
    assert ys[0] - h / 2 - lever > y1                                           # the -Y row's levers clear the TB6600
    assert ys[1] + h / 2 + lever < P.PLINTH_HALF - P.WALL_PANEL                 # the +Y row's, the rear wall


# --- the RL bay: host ports and drive-side supplies ------------------------------------------------
HOST_PORTS = {"PROG": ("0403:6015", "J1", "prop_plug", "prog"), "CTRL": ("10C4:EA60", "J4", "ctrl_adapter", "ctrl")}
PLUG_SHELL = {"PROG": (6.85, 1.8), "CTRL": (8.25, 2.4)}     # a plug's metal shell: USB Micro-B and Type-C specs


def test_two_host_ports_face_west_from_the_usb_blocks_plate_with_different_usb_ids(trays, vit, prints):
    """The app connects only through CTRL (J4, the isolated link) and tells ports apart by
    VID:PID alone; opening PROG (the Prop Plug, wired to J1) resets the machine. Each port is
    its board's own socket, its mouth in the plate's window, facing -X along the rear
    wall, CTRL over PROG. Each cable's label is debossed on the rear face beside its mouth,
    level with it, on the flat rear face."""
    assert HOST_PORTS["PROG"][0] != HOST_PORTS["CTRL"][0]
    plate = prints["usb_plate"]
    t = trays["tray_rl"]
    for label, (_, _, part, port) in HOST_PORTS.items():
        x, y, z = VC.host_socket(port)
        b = VC.host_board(part)
        assert b.x[0] == pytest.approx(x + P.WALL_PANEL) == pytest.approx(VC.SOCKET_X)   # its PCB's front edge on the plate,
        assert vit[part].bounding_box().min.X == pytest.approx(VC.SOCKET_X - b.mouth[0])  # its socket's mouth in the window
        assert (y, z) == (P.USB_SOCKET_Y, P.USB_SOCKET_Z[port])
        w, h = PLUG_SHELL[label]                                                # the plug's metal shell passes
        hole = box(x - 0.1, VC.SOCKET_X + 0.1, y - w / 2, y + w / 2, z - h / 2, z + h / 2)
        assert (plate & hole).volume < 1e-3, label
        p = C.ports()[port]
        opening = {"ctrl": P.USB_C_OPEN, "prog": P.USB_MICROB_OPEN}[port]
        zm = z - p.d_max / 2 + opening[1] / 2                                   # the label, level with its mouth
        ext = C.label_extent(label)
        zone = box(C.LABEL_X - ext, C.LABEL_X, P.PLINTH_HALF - C.DEBOSS + 0.05, P.PLINTH_HALF - 0.01,
                   zm - P.LABEL_CAP_H / 2, zm + P.LABEL_CAP_H / 2)
        assert zone.volume - (t & zone).volume > 0.25 * zone.volume, label
        assert C.LABEL_X - ext > p.x + opening[0] / 2 + 1.0                       # beside its mouth, on the viewer's left
    xs = [f.head[0] for f in trays["tray_rl"].fasteners if f.dir == (0, -1, 0) and f.size == "M3"]
    assert C.LABEL_X + P.HEAD_D["M3"] / 2 + 1.0 < min(xs)                            # clear of the arm's screws
    west = min(C.ports()[port].x - o[0] / 2 for port, o in (("ctrl", P.USB_C_OPEN), ("prog", P.USB_MICROB_OPEN)))
    assert -(P.PLINTH_HALF - P.R_L) < west and C.LABEL_X < -P.SEAM - P.R_S      # mouths and labels on the flat rear face
    assert C.ports()["ctrl"].socket[2] > C.ports()["prog"].socket[2]


def test_the_dc_dcs_sit_on_the_carrier_located_and_tied(vit, prints):
    """Each DC-DC lies on the carrier's +X face between four corner stubs, with a tie slot past
    each end along its length (its pins up, clear of the tie). Its marked face looks away
    from the carrier, so its pin row stands DCDC_PIN_ROW in from that face."""
    car = prints["rl_carrier"]
    xb, xf = VC.CARRIER_BACK_X, VC.CARRIER_X
    slots = C.carrier_tie_slots()
    assert set(slots) == {"dcdc_5v", "dcdc_12v"} and all(len(v) == 2 for v in slots.values())
    y0c, y1c, z0c, z1c = P.RL_CARRIER_YZ
    for name in slots:
        bb = vit[name].bounding_box()
        assert bb.min.X == pytest.approx(xf)                                    # on the carrier's face
        y0, y1, z0, z1 = C._module_rects()[name]
        (a0, a1, b0, b1), (c0, c1, d0, d1) = slots[name]
        assert a1 <= y0 and c0 >= y1 and z0 < b0 and b1 < z1                      # past each end, on its body's height
        for sy0, sy1, sz0, sz1 in slots[name]:
            probe = box(xb - 0.1, xf + 0.1, sy0 + 0.1, sy1 - 0.1, sz0 + 0.1, sz1 - 0.1)
            assert (car & probe).volume < 1e-3
            assert min(sy0 - y0c, y1c - sy1, sz0 - z0c, z1c - sz1) >= 1.5        # a whole web to the plate's edge
            for ring in (box(xb, xf, sy0 - 1.4, sy0 - 0.05, sz0, sz1), box(xb, xf, sy1 + 0.05, sy1 + 1.4, sz0, sz1),
                         box(xb, xf, sy0, sy1, sz0 - 1.4, sz0 - 0.05), box(xb, xf, sy0, sy1, sz1 + 0.05, sz1 + 1.4)):
                assert (car & ring).volume == pytest.approx(ring.volume, rel=1e-3)   # ... and to every other cut
        stubs = car & box(xf + 0.1, xf + C.FENCE_H, y0 - 2.0, y1 + 2.0, z0 - 2.0, z1 + 2.0)
        assert len(stubs.solids()) == 4 and stubs.volume > 4 * 0.5             # a stub at each corner
        under = box(xb, xf, y0 + 0.5, y1 - 0.5, z0 + 0.5, z1 - 0.5)              # the plate is whole under it
        assert (car & under).volume == pytest.approx(under.volume, rel=1e-3)
        assert bb.max.Z == pytest.approx(z1 + P.DCDC_PIN_L)                      # pins up, over the body's top edge
        pins = vit[name] & box(xf - 1, xf + 20, y0, y1, z1 + 0.5, z1 + 10)
        pb = pins.bounding_box()
        assert (pb.min.X + pb.max.X) / 2 == pytest.approx(C.dcdc_pin_x(name))
        assert C.dcdc_pin_x(name) == pytest.approx(xf + P.DCDC_5V[1] - P.DCDC_PIN_ROW)
        assert len(pins.solids()) == len(P.DCDC_PINS) == 5
    web = C.carrier_tie_slots()["dcdc_5v"][0][0] - C.carrier_tie_slots()["dcdc_12v"][1][1]
    assert web == pytest.approx(1.5)                                            # between the two modules' slots


def test_the_carrier_takes_a_dc_dc_half_a_millimetre_over_its_drawing(vit, prints):
    """Mean Well, Traco and RECOM draw the one SIP8 body, 21.8 x 9.2 x 11.1, each +-0.5. The
    stubs stand DCDC_FENCE_CLR (0.55) off the drawn body, so the largest body still drops in
    between them; on the pins' side, its thickness grows away from the carrier into free
    air."""
    assert P.DCDC_5V == P.DCDC_12V == (21.8, 9.2, 11.1) and P.DCDC_FENCE_CLR > 0.5
    car = prints["rl_carrier"]
    for name in ("dcdc_5v", "dcdc_12v"):
        y0, y1, z0, z1 = C._module_rects()[name]
        big = box(VC.CARRIER_X + 0.01, VC.CARRIER_X + P.DCDC_5V[1] + 0.5, y0 - 0.5, y1 + 0.5, z0 - 0.5, z1 + 0.5)
        assert (car & big).volume < 1e-3, name
        others = {k: v for k, v in (vit | prints).items() if k not in (name, "rl_carrier")}
        assert [k for k, v in others.items() if (big & v).volume > 1e-3] == [], name


def test_the_carrier_hangs_on_three_wall_pads_in_the_free_strip_clear_of_the_floor(trays, vit, prints):
    """The carrier stands RL_CARRIER_PAD off the outer side wall (a tie closes behind it), on
    pads that carry every screw, beside the Edge board and off the floor. The front pad has
    two screws, one over the other, so the long plate cannot rock on its line of pads."""
    car = prints["rl_carrier"].bounding_box()
    y0, y1, z0, z1 = P.RL_CARRIER_YZ
    assert (car.min.X, car.min.Y, car.max.Y, car.min.Z) == pytest.approx((VC.CARRIER_BACK_X, y0, y1, z0))
    assert car.max.Z == pytest.approx(z1 + P.RL_CARRIER_TAB[1])                 # the tab over its top edge
    assert VC.CARRIER_BACK_X - VC.CARRIER_WALL_X == pytest.approx(P.RL_CARRIER_PAD) and P.RL_CARRIER_PAD >= 5.0
    t = trays["tray_rl"]
    pads = sorted(C.carrier_pads())
    assert len(pads) == 3 and len(P.RL_CARRIER_SCREWS_YZ) == 4
    for py0, py1, pz0, pz1 in pads:
        face = box(VC.CARRIER_WALL_X + 0.1, VC.CARRIER_BACK_X - 0.1, py0 + 1.5, py1 - 1.5, pz1 - 1.0, pz1 - 0.2)
        assert (t & face).volume == pytest.approx(face.volume, rel=1e-3)        # the pad is there, up to the plate
        assert y0 <= py0 and py1 <= y1 and z0 <= pz0 and pz1 <= z1                # its face all behind the plate
        assert pz0 - P.RL_CARRIER_PAD >= z0 - 1.0                                 # ... and its slope's root at the wall
        seat = box(VC.CARRIER_BACK_X, VC.CARRIER_X, py0, py1, pz0, pz1)
        for y, z in P.RL_CARRIER_SCREWS_YZ:
            seat -= Pos(VC.CARRIER_X, y, z) * Cylinder(P.CLR["M3"] / 2 + 0.05, 30.0, rotation=(0, 90, 0))
        assert (prints["rl_carrier"] & seat).volume == pytest.approx(seat.volume, rel=1e-3)   # the plate bears on all of it
    for y, z in P.RL_CARRIER_SCREWS_YZ:
        assert any(py0 + 2.0 <= y <= py1 - 2.0 and pz0 + 4.0 <= z <= pz1 - 4.0 for py0, py1, pz0, pz1 in pads)
    for a, b in zip(pads, pads[1:]):
        gap = box(VC.CARRIER_WALL_X + 0.1, VC.CARRIER_BACK_X - 0.1, a[1] + 0.5, b[0] - 0.5, z0, z1)
        assert (t & gap).volume < 1e-3                                          # open behind the plate between the pads
    assert max(b[0] - a[1] for a, b in zip(pads, pads[1:])) <= 60.0             # no long unsupported stretch
    board_x = VC.edge_board().bounding_box().min.X
    assert max(vit[k].bounding_box().max.X for k in ("dcdc_5v", "dcdc_12v")) < board_x - 15.0   # wiring room to the Edge


STRIP_FREE_H = 12.0             # the RL floor strip beside the Edge stays empty to this height


def test_the_carrier_and_the_usb_block_leave_the_rl_floor_strip_free(vit, prints):
    """The carrier hangs on the wall and the usb_block over the Edge, so the floor strip beside
    the Edge, behind the frame bond, stays empty to STRIP_FREE_H. The only thing printed in
    it is the foot of the J4 post."""
    lo, hi = P.SEAM + P.WALL_PANEL, P.PLINTH_HALF - P.WALL_PANEL
    x1 = VC.edge_board().bounding_box().min.X - 1.0
    strip = box(-hi + 0.1, x1, lo + 10.0, hi - 0.1, FLOOR_TOP + 0.1, FLOOR_TOP + STRIP_FREE_H)
    assert x1 - (-hi) >= 40.0
    add, _, _ = C.tray_features(-1, 1)
    post = C.tie_post(C.saddle_stations()["RL-P2"])
    assert (add & strip).volume == pytest.approx((post & strip).volume, abs=1e-3)
    assert [k for k, v in (vit | prints).items() if (v & strip).volume > 1e-3] == []


def test_the_usb_block_holds_each_board_by_its_component_face_between_its_plate_and_its_bar(trays, vit, prints):
    """Each host board lies component face down on two rails under its long edges, the face
    its maker gives the socket's height from, its front edge on the socket plate and its rear
    edge BOARD_FIT off the bar. A plug pushed in drives the PCB onto the bar; a plug pulled
    out draws its front edge onto the plate beside the window (USB-C does not lock, a Micro-B
    barely). Under the bar the pocket runs on: the Prop Plug's socket and its ribbon lie
    there. Over it the leads leave, out of the block's +X end. Each plug's overmold goes home
    through the plate."""
    blk, plate = prints["usb_block"], prints["usb_plate"]
    x0, x1, y0, y1, z0, z1 = C.usb_block_box()
    assert blk.bounding_box().min.X == pytest.approx(x0) == pytest.approx(VC.SOCKET_X)
    assert plate.bounding_box().max.X == pytest.approx(x0) and plate.bounding_box().min.X == pytest.approx(P.USB_SOCKET_X)
    f = C.BOARD_FIT
    for name in C.HOST_BOARDS:
        b, k = VC.host_board(name), C.host_pocket(name)
        (bx0, bx1), (by0, by1) = b.x, b.y
        cy0, cy1, cz0, cz1 = k.cavity
        assert (blk & vit[name]).volume < 1e-3 and (plate & vit[name]).volume < 1e-3, name
        assert bx0 == pytest.approx(VC.SOCKET_X) and k.rail == pytest.approx(b.face)
        assert k.rail == pytest.approx(P.USB_SOCKET_Z[b.port] + b.axis)             # the socket's axis, from the rails
        for edge, way in ((by0, 1), (by1, -1)):                                     # a rail under each long edge
            rail = box(x0 + 0.05, x1 - 0.05, *sorted((edge + way * 0.05, edge + way * (C.BOARD_RAIL - 0.05))),
                       k.rail - 0.5, k.rail - 0.01)
            assert (blk & rail).volume == pytest.approx(rail.volume, rel=1e-3), (name, way)
            assert C.BOARD_RAIL - f >= 0.3 - 1e-9                                   # ... with the PCB hard against the other
        bar = box(bx1 + f + 0.05, bx1 + f + C.BLOCK_STOP - 0.05, by0, by1, k.bar[0] + 0.01, k.bar[1] - 0.01)
        assert (blk & bar).volume == pytest.approx(bar.volume, rel=1e-3), name      # stops a plug's push
        under = box(bx1 - 1.0, x1 + 0.1, cy0 + 0.05, cy1 - 0.05, cz0 + 0.05, k.bar[0] - 0.01)
        over = box(bx1 - 1.0, x1 + 0.1, cy0 + 0.05, cy1 - 0.05, k.bar[1] + 0.05, cz1 - 0.05)
        assert (blk & under).volume < 1e-3 and (blk & over).volume < 1e-3, name     # the ribbon's way; the leads' way
        assert cz1 - k.bar[1] >= C.BOARD_BACK - 1e-9                                 # ... over the bar, the leads' room
        ww, _ = C.host_window(name)
        for side in (-1, 1):                                                        # the plate the PCB's front edge bears on,
            y = P.USB_SOCKET_Y + side * ww / 2                                      # beside the window, to the thinnest PCB
            rim = box(bx0 - 0.5, bx0 - 0.01, *sorted((y + side * 0.05, (by0 if side < 0 else by1) - side * 0.05)),
                      b.face + 0.05, b.face + b.thick[1] - 0.05)
            assert (plate & rim).volume == pytest.approx(rim.volume, rel=1e-3), (name, side)
            assert abs((by0 if side < 0 else by1) - y) >= 1.0
    hx0, hx1, hy0, hy1, hz0, hz1 = VC.prop_header()                                 # the Prop Plug's J2 goes in first,
    k = C.host_pocket("prop_plug")                                                  # between the rails, and ends under the bar
    assert k.cavity[0] + f < hy0 and hy1 < k.cavity[1] - f and k.cavity[2] < hz0 and hz1 <= k.bar[0]
    for port, (w, th, length) in (("ctrl", P.USB_C_PLUG), ("prog", P.USB_MICROB_PLUG)):
        x, y, z = VC.host_socket(port)
        body = box(x - length, VC.SOCKET_X - C.HOST_LIP - 0.01, y - w / 2, y + w / 2, z - th / 2, z + th / 2)
        assert [k for k, v in (trays | prints).items() if (body & v).volume > 1e-3] == [], port   # it goes home


@pytest.mark.parametrize("name", C.HOST_BOARDS)
def test_the_usb_block_takes_each_board_at_both_ends_of_every_number_its_maker_leaves_open(name, prints):
    """Nothing in the usb_block or its plate waits on a measurement of a board. The PCB may
    be as thin or as thick as its range: it lies on the rails by its component face either
    way, under the grooves' roofs, and the bar still takes its rear edge. What stands on the
    component face may be as tall as its range: the pocket between the rails is cut under
    the tallest. The receptacle's mouth may overhang the front edge by the least or the most:
    it ends in the plate, no more than 0.1 behind the window's lip, the plug's overmold
    stopping on neither. The receptacle's axis may be HOST_AXIS_BAND out, across and up or
    down, with the PCB hard against either groove: its shell stands in the window. A tenth
    past the band, it would not."""
    blk, plate = prints["usb_block"], prints["usb_plate"]
    b, k = VC.host_board(name), C.host_pocket(name)
    band, f = P.HOST_AXIS_BAND, C.BOARD_FIT
    assert band >= 0.3
    for t in b.thick[1:]:
        pcb = b.pcb(t)
        assert (blk & pcb).volume < 1e-3 and (plate & pcb).volume < 1e-3, t
        assert b.face + t + C.BOARD_SLACK <= k.groove[2] + 1e-9                     # under the grooves' roofs
        assert min(b.face + t, k.bar[1]) - k.bar[0] >= 0.5 - 1e-9                   # the bar on its rear edge
    for tall in b.tall[1:]:
        stands = box(*b.x, k.cavity[0] + 0.01, k.cavity[1] - 0.01, b.face - tall, b.face)
        assert (blk & stands).volume < 1e-3, tall
    for m in b.mouth[1:]:
        assert C.HOST_LIP - 0.1 - 1e-9 <= m < P.WALL_PANEL                          # in the plate, at the lip or past it
        for across in (-band - f, band + f):
            for up in (-band, band):
                shell = b.socket(m, (across, up))
                assert (plate & shell).volume < 1e-3 and (blk & shell).volume < 1e-3, (m, across, up)
    step = C.WINDOW_AIR + 0.1
    for off in ((band + f + step, 0.0), (-band - f - step, 0.0), (0.0, band + step), (0.0, -band - step)):
        assert (plate & b.socket(b.mouth[2], off)).volume > 1e-3, off


def test_the_usb_block_hangs_on_its_arm_from_two_screws_through_the_rear_wall(trays, vit, prints, plinth_rest):
    """The block hangs over the Edge on an arm to the RL rear wall: two M3 x 8 go in from the
    rear face through the 3 mm wall into nuts pushed up into the arm from its underside,
    corner first; each passes its whole nut and ends inside the arm. The arm passes over the
    bundle on the rear wall's saddles (and their tie rooms) and under the lid screw's pad.
    The plate's two M3 x 8 go in from its outer face into the block's nuts at the bench,
    with the boards in. The block clears the Edge, its plugs' cores and J14."""
    fs = [f for f in C.tray_features(-1, 1)[2] if f.dir == (0, -1, 0) and f.size == "M3"]
    assert len(fs) == 2 and {(f.size, f.length) for f in fs} == {("M3", 8.0)}
    blk = prints["usb_block"]
    for f in fs:
        assert f.head[1] == pytest.approx(P.PLINTH_HALF) and C.ARM_Z[0] < f.head[2] < C.ARM_Z[1]
        assert C.usb_block_box()[0] < f.head[0] - C.M3_TRAP / 2 and f.head[0] + C.M3_TRAP / 2 < C.ARM_X1
        tip = f.head[1] - f.length
        nut_far = f.head[1] - f.nut_at - P.NUT_H["M3"]
        assert tip <= nut_far - 1.0 and tip > P.USB_SOCKET_Y                        # through its nut, inside the arm
        skin = box(f.head[0] - 2.6, f.head[0] + 2.6, C.ARM_NUT_Y[1] + 0.05, C.REAR_IN - 0.05, f.head[2] + P.CLR["M3"] / 2 + 0.05,
                   f.head[2] + 2.6)                                              # over the bore and its teardrop
        assert (blk & skin).volume == pytest.approx(skin.volume, rel=1e-3)        # the arm's skin in front of its nut
    bench = prints["usb_plate"].fasteners                                        # the plate's own: no tray carries them
    assert [f for f in C.tray_features(-1, 1)[2] if f.bench or f.dir == (1, 0, 0)] == []
    assert len(bench) == 2 and all(f.bench and f.size == "M3" and f.dir == (1, 0, 0) and f.side_nut and f.entry is None
                                   and f.head[0] == pytest.approx(P.USB_SOCKET_X) and f.length == 8.0 for f in bench)
    for f in bench:
        assert f.head[0] + f.length >= f.head[0] + f.nut_at + P.NUT_H["M3"] + 0.4       # through the body's nut
    # over the rear wall's saddles, their bundles and tie rooms; under the lid's pad
    arm = blk & box(-200, 0, C.usb_block_box()[3] + 0.1, C.REAR_IN, -50, 50)
    for name in ("RL-N1", "RL-N2", "RL-N3"):
        a = STATIONS[name]
        assert C.ARM_Z[0] - (a.at[2] + H.ENVELOPE[5] * D14 / 2) >= 0.45            # over the largest bundle there, 5 x 0.14
        assert (arm & parts.plinth.tie_room(a.at, a.off, a.along)).volume < 1e-3, name
    assert [k for k, v in plinth_rest.items() if _near(arm, v) and (arm & v).volume > 1e-3] == []
    assert C.ARM_X1 <= -(P.REAR_LID_SCREW_X[0] + 12.0) - 1.0                     # west of the lid screw's pad
    j14 = VC.edge_plug("J14")
    assert j14[0] - C.usb_block_box()[1] >= 4.0                                       # J14's cores rise clear of its end
    assert blk.bounding_box().min.Z - VC.edge_board().bounding_box().max.Z >= 8.0     # over the Edge's parts


def test_the_carrier_screws_reach_their_side_nuts_and_stop_inside_their_pads(trays):
    fs = [f for f in C.tray_features(-1, 1)[2] if (f.head[1], f.head[2]) in P.RL_CARRIER_SCREWS_YZ and f.dir == (-1, 0, 0)]
    assert len(fs) == 4 and {(f.size, f.length) for f in fs} == {("M3", 8.0)}
    t = trays["tray_rl"]
    for f in fs:
        assert f.head[0] == pytest.approx(VC.CARRIER_X) and f.side_nut
        tip = f.head[0] - f.length
        assert tip > VC.CARRIER_WALL_X + 0.5                                     # never into the 3 mm outer wall
        x0, x1 = VC.CARRIER_BACK_X - C.CARRIER_SKIN + 0.05, VC.CARRIER_BACK_X - 0.05
        skin = box(x0, x1, f.head[1] - 2.6, f.head[1] + 2.6, f.head[2] - 2.6, f.head[2] + 2.6) \
            - bore("x", x0 - 1.0, x1 + 1.0, f.head[1], f.head[2], P.CLR["M3"] + 0.1, (0, 0, 1))
        assert (t & skin).volume == pytest.approx(skin.volume, rel=1e-3)        # printed skin between plate and nut
        # the bore lies on its side as the tray prints, 3.4 across: it has geom.bore's teardrop over it
        assert P.CLR["M3"] > TF.printcheck.HOLE_ROUND_OK
        over = 1.2 * P.CLR["M3"] / 2
        assert not t.is_inside(((x0 + x1) / 2, f.head[1], f.head[2] + over)) and t.is_inside(((x0 + x1) / 2, f.head[1], f.head[2] - over))
        slot_mouth = box(f.head[0] - f.nut_at - P.NUT_H["M3"], f.head[0] - f.nut_at, f.head[1] - 6.0, f.head[1] - 3.5,
                         f.head[2] - 2.5, f.head[2] + 2.5)
        assert (t & slot_mouth).volume < 1e-3                                   # the nut slides in from the pad's -Y side


def test_the_drive_side_supplies_are_isolated_modules_sized_for_their_loads():
    """24 -> 5 V 3 W for SC_5V (~45 mA plus the drive's STEP/DIR inputs) and 24 -> 12 V 3 W for
    the encoder (up to ~100 mA, with margin over a 2 W part), both fed from SW before K1:
    Mean Well SPBW03F-05 / -12, with Traco's and RECOM's of the same body and pin-out."""
    assert "SPBW03F-05" in VC.dcdc_5v.__doc__ and "SPBW03F-12" in VC.dcdc_12v.__doc__
    for f in (VC.dcdc_5v, VC.dcdc_12v):
        assert "SW" in f.__doc__ and "K1" in f.__doc__ and "3 W" in f.__doc__ and "Traco" in f.__doc__
    assert "RS3-2405S only after the bench" in " ".join(VC.dcdc_5v.__doc__.split())


SC_5V_MAX = 5.25                # U24 (AM26LS31C) on SC_5V: recommended supply 4.75..5.25 V
DCDC_5V_WORST = {"Mean Well SPBW03F-05": 5.155, "Traco TMR 3-2411": 5.105}   # the decision's worst-case output, by maker
DCDC_5V_MAX_MA = 600.0          # SPBW03F-05: 3 W at 5 V
U24_ICC_MA = (32.0, 80.0)       # AM26LS31 supply current, typical and maximum (TI SLLS114, outputs disabled)
SC_5V_OTHERS_MAX_MA = 42.0      # the Edge readme's sum of maxima on SC_5V (45 mA), less the 3 mA it counts for U24
DRIVE_INPUTS_MA = 3 * 15.0      # the TB6600's three optocoupler inputs, at the most that is usual (8..15 mA each)


def test_the_5_v_supply_is_regulated_so_sc_5v_stays_within_u24s_rating(vit):
    """SC_5V feeds U24, whose supply may not pass 5.25 V. The regulated module's worst case,
    by maker, stays under that; the README's bench check (4.75..5.25 V at J21.1) stays the
    gate for every maker. SC_5V's load is well inside the module's rating. Its body is the
    makers' one drawing, 21.8 x 9.2 x 11.1, with 4.1 mm pins."""
    assert "REGULATED" in VC.dcdc_5v.__doc__ and "5.25" in VC.dcdc_5v.__doc__
    assert all(v < SC_5V_MAX for v in DCDC_5V_WORST.values())
    assert SC_5V_OTHERS_MAX_MA + U24_ICC_MA[1] + DRIVE_INPUTS_MA <= DCDC_5V_MAX_MA / 2
    assert P.DCDC_5V == (21.8, 9.2, 11.1) and P.DCDC_PIN_L == 4.1
    bb = vit["dcdc_5v"].bounding_box()
    l, t, h = P.DCDC_5V
    assert (bb.size.Y, bb.size.X, bb.size.Z) == pytest.approx((l, t, h + P.DCDC_PIN_L))


def test_the_tb6600s_signal_wiring_is_recorded_with_jp1_and_the_enable_polarity():
    """The drive side's facts the README prints: U24's pairs to PUL and DIR, the enable
    through Q1 with JP1 on SINK (IC14's own output is specified at 4 mA), EN_GND to no driver
    terminal, and the profile's active-low enable, as on the bench."""
    doc = " ".join(VC.tb6600.__doc__.split())
    for fact in ("PUL+ from J21.2", "PUL- from J21.3", "DIR+ from J21.5", "DIR- from J21.4",
                 "ENA+ from J21.1 (SC_5V)", "ENA- from J21.7", "JP1 on pads 2-3 (SINK)", "pads 1-2 (TTL)",
                 "specified at 4 mA", "EN_GND (J21.8, J21.9) goes to no driver terminal", "'Drive Enable Active Low'",
                 "taken, not read from a drawing"):
        assert fact in doc, fact
    assert set(P.TB6600_TERMINAL_X) == {"signal", "motor", "power"}
    x0, x1, y0, _, z0, z1 = P.TB6600_BOX
    term = (VC.tb6600() & box(x0, x1, y0, y0 + 11.5, z0, z1)).bounding_box()
    spans = sorted(P.TB6600_TERMINAL_X.values())
    assert term.min.X <= spans[0][0] and spans[-1][1] <= term.max.X               # inside the model's terminal row
    assert all(a[1] < b[0] for a, b in zip(spans, spans[1:]))


def test_new_bay_contents_stay_below_the_lid_ribs(vit, prints):
    """The plinth package's lid ribs come down to z 34 everywhere but over K1, F1 and F2, the
    DIN items, the P2 module and the TB6600: everything else here stays under z 33."""
    for k in RL_NEW + tuple(k for k in RR_NEW if k != "f2_fuse") + ("edge_board", "dc_inlet"):
        v = (vit | prints)[k]
        assert v.bounding_box().max.Z <= 33.0, k


# --- fasteners ---------------------------------------------------------------------------------
def test_every_screw_passes_its_holes_and_every_nut_sits_in_its_trap(trays, vit, prints):
    solid = trays | vit | prints
    pierced = 0
    for f in _fasteners(trays):
        sc = HW.screw(f)
        skin = 0.0
        if f.dir == (0, 0, -1) and f.nut_at is not None:                 # driven down into a nut under a bridged roof:
            roof = f.head[2] - f.nut_at                                  # it pierces the one layer left across its bore
            skin = (sc & box(f.head[0] - 3, f.head[0] + 3, f.head[1] - 3, f.head[1] + 3, roof - 0.01, roof + 0.055 + C.BRIDGE_SKIN)).volume
            assert 0.5 < skin <= math.pi / 4 * 3.0 ** 2 * (C.BRIDGE_SKIN + 0.07), f
            pierced += 1
        assert [k for k, v in solid.items() if (sc & v).volume > 0.05 + skin] == [], f
        if f.nut_at is not None:
            n = HW.hexnut(f)
            assert [k for k, v in (trays | prints).items() if (n & v).volume > 0.05] == [], f
    assert pierced == 8                                                  # the Edge's four, the DIN rail's and the Wago holder's


def test_every_screw_is_long_enough_to_pass_its_nut(trays):
    for f in _fasteners(trays):
        if f.nut_at is not None:
            assert f.length >= f.nut_at + P.NUT_H[f.size] - 0.6, f       # at least 3 threads past the nut's face


def test_every_screw_can_be_reached_with_a_driver(trays, vit, prints):
    everything = trays | vit | prints
    blocked = [(f.size, f.head, TF._blockers(f, everything)) for f in _fasteners(trays) if not f.bench]
    assert [b for b in blocked if b[2]] == []


def test_the_console_uses_few_screw_sizes():
    """Sizes already in use: M2 x 6 (NavKey, from its real stack), M3 x 8 / M3 x 10, and the M5
    frame bond. M3 x 6 is the one size only this package uses: the four screws that end
    inside the rear-right floor (test_no_floor_screw_shows_its_tip_under_the_tray says why).
    The 24 V jack needs no screw of its own. They are five of the machine's 15 screw kinds
    (test_fit counts them), and each has its buy record with two sellers of distinct companies."""
    sizes = {(f.size, f.length) for q in QUADS for f in C.tray_features(*q)[2] if f.size != "M5"}
    sizes |= {(s.size, s.length) for s in C.bevel_screws(1, -1)}
    assert sizes == {("M2", 6.0), ("M3", 6.0), ("M3", 8.0), ("M3", 10.0)}
    assert sum(1 for f in C.tray_features(1, 1)[2] if (f.size, f.length) == ("M3", 6.0)) == 4
    records = {r.id: r for r in sourcing.RECORDS}
    for size, length in sizes | {(f.size, f.length) for f in C.tray_features(-1, 1)[2] if f.size == "M5"}:
        r = records[f"{size.lower()}x{length:g}"]
        assert r.defined_by == f"ISO 4762 {size} x {length:g}" and len({src.company for src in r.sources}) == 2, r.id


LIP_MEASURED = (4.5, 4.75)      # docs/extrusion.md: face -> underside of the hooks, on the squared-up photo
SLOT_SEEN_OPEN = 10.5           # the slot is seen open this deep (the coin hides the rest)


def test_the_frame_bond_engages_a_t_nut_in_the_x_beam():
    """The one console screw into the extrusion. Its length comes from hardware.tnut_length, so
    it follows the profile measured from Riley's photo (lip 4.6). The photo was not
    taken square-on: after the perspective correction the lip still reads 4.5..4.75 and the
    slot is seen open only to 10.5 mm. The screw takes the whole T-nut at either end of that
    range, and its tip stays inside the depth the photo shows."""
    bond = [f for f in C.tray_features(-1, 1)[2] if f.size == "M5"]
    assert len(bond) == 1
    f = bond[0]
    reach = f.head[1] - P.HALF                                              # head -> the beam's rear face
    assert f.length == HW.tnut_length(reach) and f.length in HW.STOCK_LEN
    assert f.entry == (P.FRAME_BOND_X, P.HALF, -P.HALF) and f.slot == "x"    # the centre slot of that face
    past = f.length - reach
    assert LIP_MEASURED[0] <= P.SLOT_LIP <= LIP_MEASURED[1]
    for lip in (*LIP_MEASURED, P.SLOT_LIP):
        assert past - (lip + 0.3) >= P.TNUT_ENGAGE["M5"], lip                 # the thread the T-nut needs
    assert past <= SLOT_SEEN_OPEN - 0.5 and past < P.SLOT_DEPTH
    assert set(RL_NEW) <= set(f.before)


def test_nothing_here_bears_on_an_extrusion():
    """The profile's faces are flat only within 15.5 mm of their centre lines (R4.5 corners) and
    its centre bore is unmeasured. Every solid this package adds to a tray stays inside its
    quadrant, at least the 0.5 mm seam gap off the aluminium, so it registers on neither; the
    frame bond is the only contact, through its T-nut in a centre slot."""
    assert P.SEAM - P.HALF >= 0.5
    for qx, qy in QUADS:
        add, _, fs = C.tray_features(qx, qy)
        if add is not None:
            bb = add.bounding_box()
            assert min(abs(bb.min.X), abs(bb.max.X)) >= P.SEAM - 1e-6 and min(abs(bb.min.Y), abs(bb.max.Y)) >= P.SEAM - 1e-6
        assert [f for f in fs if f.entry is not None and f.size != "M5"] == []
    for name, part in C.placed_prints().items():
        bb = part.bounding_box()
        assert min(abs(bb.min.X), abs(bb.max.X)) > P.SEAM + P.WALL_PANEL, name
        assert min(abs(bb.min.Y), abs(bb.max.Y)) > P.SEAM + P.WALL_PANEL, name


def _bevel_tool(s: C.BevelScrew):
    d = P.KEY[s.size] + 2.0
    from build123d import Location, Vector
    back = Vector(*s.dir) * -1
    pl = Plane(origin=Vector(*s.head) + back * (TF.TOOL_L / 2 + 0.3), z_dir=back)
    return Location(pl) * Cylinder(d / 2, TF.TOOL_L)


def test_the_navkey_screws_reach_their_nuts_and_a_driver_reaches_them(trays, vit, prints):
    screws = C.bevel_screws(1, -1)
    assert len(screws) == 4
    fr = trays["tray_fr"]
    others = {k: v for k, v in (trays | vit | prints).items() if k not in ("navkey",)}
    for s in screws:
        assert s.length >= s.nut_at + P.NUT_H[s.size]                    # through the whole nut
        assert s.length < s.nut_at + P.WALL_PANEL                       # the tip stays inside the bevel
        tool = _bevel_tool(s)
        assert [k for k, v in others.items() if (tool & v).volume > 0.5] == []
    assert fr.is_valid


def test_the_navkey_bores_and_nut_slots_leave_a_whole_skin_on_the_bevel_face(trays):
    """At least 1.2 mm of the visible face stays over every M2 bore and nut slot, each screw's
    tip stops inside its bore, and it passes right through its nut. The stack under the head
    is the washer, the board and the mask."""
    fr = trays["tray_fr"]
    w0, w1 = C.navkey_slot_w()
    assert P.NAVKEY_SKIN >= 1.2 and -w1 >= 1.2
    stack = P.NAVKEY_WASHER[2] + P.NAVKEY_PCB[2] + P.NAVKEY_MASK[0] + P.NAVKEY_BOSS[1] + P.WALL_PANEL
    assert C.NAVKEY_HEAD_W == pytest.approx(-stack)
    for s, (hu, hv) in zip(C.bevel_screws(1, -1), VC.navkey_holes()):
        assert s.head == pytest.approx(VC.bevel_point(P.NAVKEY_X, hu, hv, C.NAVKEY_HEAD_W))
        tip_w = C.NAVKEY_HEAD_W + s.length
        assert tip_w <= -P.NAVKEY_SKIN - 0.2                                 # short of the bore's end
        assert tip_w >= w0 + P.NUT_H["M2"]                                   # past the nut's far face
        for dt in (-P.NAVKEY_PCB_T_BAND, P.NAVKEY_PCB_T_BAND):               # ... with the board a tenth thinner or thicker
            assert w0 + P.NUT_H["M2"] <= tip_w - dt <= -P.NAVKEY_SKIN - 1e-9
        skin = VC.on_bevel(P.NAVKEY_X, VC.lcyl(P.CLR["M2"], -P.NAVKEY_SKIN + 0.05, -0.05, hu, hv))
        assert (fr & skin).volume == pytest.approx(skin.volume, rel=1e-3)
        bore = VC.on_bevel(P.NAVKEY_X, VC.lcyl(P.CLR["M2"] - 0.2, -P.NAVKEY_SKIN - 0.6, -P.NAVKEY_SKIN - 0.05, hu, hv))
        assert (fr & bore).volume < 1e-3                                    # the bore reaches that far
        gw = P.NAVKEY_NUT_SLOT[0]
        sgn = 1 if hu > 0 else -1
        reach = sorted((hu - sgn * (gw / math.sqrt(3) + 0.2), sgn * (C.NAVKEY_BOSS_OUT + C.NAVKEY_GROOVE)))
        over = VC.lbox(*reach, hv - gw / 2, hv + gw / 2, w1 + 0.05, -0.05)
        over = VC.on_bevel(P.NAVKEY_X, over - VC.lcyl(P.CLR["M2"] + 0.1, -5.0, 1.0, hu, hv))   # all of it but the bore
        assert (fr & over).volume == pytest.approx(over.volume, rel=1e-3)
        slot = VC.on_bevel(P.NAVKEY_X, VC.lbox(*sorted((hu + sgn * 2.5, sgn * (C.NAVKEY_BOSS_OUT + 4.0))), hv - gw / 2 + 0.1,
                                               hv + gw / 2 - 0.1, w0 + 0.05, w1 - 0.05))
        assert (fr & slot).volume < 1e-3                                    # the slot is there, under that skin


def test_each_navkey_screw_head_bears_on_a_washer_over_the_boards_3_mm_hole(vit):
    """The I2C NavKey's four holes are 3 mm. An M2 cap head (dia 3.8) alone bears on a 0.4 mm
    rim and pulls into the hole once the board is shifted to centre the dial: each head sits
    on an ISO 7089 M2 washer (dia 5), which covers the hole wherever the board ends up in
    its 0.5 mm of play."""
    bore, d, t = P.NAVKEY_WASHER
    play = (VC.NAVKEY_HOLE_D - (P.CLR["M2"] - 0.4)) / 2                    # the board on a 2 mm screw
    assert (bore, d, t) == (2.2, 5.0, 0.3)                                  # ISO 7089, M2
    assert d / 2 - play >= VC.NAVKEY_HOLE_D / 2 + 0.2                       # still a rim round the hole, board shifted
    assert bore < P.HEAD_D["M2"] - 1.0                                      # the head bears on the washer
    washers = vit["navkey_washers"]
    assert len(washers.solids()) == 4 and washers.volume == pytest.approx(
        4 * math.pi / 4 * (d * d - bore * bore) * t, rel=1e-3)
    screws = C.bevel_screws(1, -1)
    assert all(s.washer == C.NAVKEY_WASHER and "ISO 7089" in s.washer for s in screws)
    for s, (hu, hv) in zip(screws, VC.navkey_holes()):
        under = VC.on_bevel(P.NAVKEY_X, VC.lcyl(d - 0.2, C.NAVKEY_HEAD_W + 0.05, C.NAVKEY_PCB_BACK - 0.05, hu, hv)
                            - VC.lcyl(bore + 0.2, -20.0, 0.0, hu, hv))
        assert (washers & under).volume == pytest.approx(under.volume, rel=1e-3)   # between the head and the board
    hole = VC.on_bevel(P.NAVKEY_X, VC.lcyl(VC.NAVKEY_HOLE_D - 0.2, C.NAVKEY_PCB_BACK + 0.05, VC.NAVKEY_PCB_W - 0.05,
                                           *VC.navkey_holes()[0]))
    assert (vit["navkey"] & hole).volume < 1e-3                             # the board's holes are drawn at 3 mm
    assert (A.clashes({"navkey_washers": washers}, vit)) == []


def test_the_dial_boards_holes_pick_the_bosses_and_the_replacement_board_builds():
    """The NavKey's holes are DuPPa's 34 x 34. Its replacement, Adafruit's 6310 (ANO wheel on
    a seesaw board), is a parameter away: NAV_BOARD = 'ano6310' moves the four bosses and
    nut slots to its 30.48 x 35.56 pattern, and that front-right tray builds as one valid
    solid with each boss clear of the dial's cut-out."""
    assert P.NAV_BOARD == "navkey" and P.NAV_HOLES["navkey"] == (34.0, 34.0)
    for board, (pu, pv) in P.NAV_HOLES.items():
        holes = VC.navkey_holes(board)
        assert sorted({round(abs(u) * 2, 3) for u, _ in holes}) == [pu] and sorted({round(abs(v) * 2, 3) for _, v in holes}) == [pv]
        assert min(math.hypot(u, v) for u, v in holes) - P.NAVKEY_BOSS[0] / 2 >= P.NAVKEY_CUT_D / 2 + 1.0, board
    add, cut = C._navkey_features("ano6310")
    t = _standin(1, -1) + add - cut
    assert len(t.solids()) == 1 and t.is_valid
    for u, v in VC.navkey_holes("ano6310"):
        boss = VC.on_bevel(P.NAVKEY_X, VC.lcyl(P.NAVKEY_BOSS[0] - 1.0, -P.WALL_PANEL - P.NAVKEY_BOSS[1] + 0.1,
                                               -P.WALL_PANEL - 0.1, u, v) - VC.lcyl(P.CLR["M2"] + 0.5, -20, 1, u, v))
        assert (t & boss).volume > 0.8 * boss.volume                          # the boss, less its nut slot


def test_no_fastener_head_shows_on_the_top_front_or_bevel_faces(trays):
    for f in _fasteners(trays):
        x, y, z = f.head
        assert z <= P.WALL_TOP - 3.0                                      # not on the deck
        assert y >= -P.PLINTH_HALF + P.WALL_PANEL                         # not on the front
        if y < -100:
            assert z < y + P.PLINTH_HALF - P.WALL_PANEL                   # behind the bevel


# --- the harness: strain relief and retention (requirements 64, 65, 66) -----------------------------
STATIONS = C.saddle_stations()
ANCHORS = C.harness_anchors()
STRAIN_RELIEF = 40.0                    # requirement 64: a tie this close to every end, in a straight line ...
FREE_CORE = 80.0                        # ... and no more than this much free core between the two
TIE_SPAN = 120.0                        # requirement 65: tie points no further apart than this along a cable
QUARTER = 95.0                          # degrees: no bend of a formed end turns further than a quarter turn and the few
                                        # degrees a terminal's unverified height can cost
SOUTH, NORTH, EAST, WEST = (0.0, -1.0, 0.0), (0.0, 1.0, 0.0), (1.0, 0.0, 0.0), (-1.0, 0.0, 0.0)
UP, DOWN = (0.0, 0.0, 1.0), (0.0, 0.0, -1.0)
INTO_BAY = (0.0, math.sqrt(0.5), -math.sqrt(0.5))     # the way cores leave a control: square to the bevel, inward
WALLS = {"RL-E3", "RL-N1", "RL-N2", "RL-N3", "RL-N4", "RL-S1", "RL-S2", "RR-E1", "RR-N2", "RR-N3", "RR-J1",
         "RR-J2", "RR-S1", "RR-S3", "FR-S1", "FL-W1", "FL-W2"}          # the saddles on a wall's inner face
UPRIGHT = {"RR-S1"}                     # ... the one whose bar stands upright: its cable comes down the wall
FLOORS = {"RR-F1", "RR-F2", "RR-F3", "RR-F6", "RR-F8", "FR-F1", "FR-F2", "FR-F3", "FL-F1", "FL-F2"}


def _hold(a, d: float) -> tuple[float, float, float]:
    """The centre of a cable of diameter d held at a station: on the side its Anchor names,
    against the bar's face."""
    return tuple(c + o * (a.reach + d / 2) for c, o in zip(a.at, a.off))


def _saddle_boxes(a):
    """(the bar, the tie's window under it, the room kept clear beyond it) of a tie saddle.
    The room is the plinth helper's: TIE_ROOM beyond the bar, over the bar and both posts."""
    slot, h, gap, t = P.TIE_BRIDGE
    ka, ko = C._axis(a.along), C._axis(a.off)
    kw = 3 - ka - ko
    s = sum(a.off)

    def blk(off0: float, off1: float, roof: float = 0.0):
        lim = [None, None, None]
        lim[ka] = (a.at[ka] - slot / 2 + 0.05, a.at[ka] + slot / 2 - roof - 0.05)
        lim[kw] = (a.at[kw] - h / 2 + 0.05, a.at[kw] + h / 2 - 0.05)
        lim[ko] = tuple(sorted((a.at[ko] + s * off0, a.at[ko] + s * off1)))
        return box(*lim[0], *lim[1], *lim[2])
    roof = gap if ka == 2 else 0.0          # an upright bar's window has a 45-degree roof: full depth below it
    return (blk(-t / 2 + 0.05, t / 2 - 0.05), blk(-t / 2 - gap + 0.05, -t / 2 - 0.05, roof),
            parts.plinth.tie_room(a.at, a.off, a.along))


def test_the_tie_saddles_are_one_saddle_on_a_floor_a_wall_or_a_stand_of_their_own():
    """One saddle everywhere: params.TIE_BRIDGE (a bar 3 x 2.5 standing 4 off its surface, 6
    free between two 2 mm posts), the cable along the bar. Ten stand on a floor, eighteen on
    a wall's inner face (one of them upright, for the motor leads that come down the wall);
    four stand on something of their own (STANDS): a post north of J4, a post north of F2
    and the corbels in the two host cables' mouths. The brick lead's mouth saddle is the
    jack_block's (test_the_jack_block_...)."""
    slot, h, gap, t = P.TIE_BRIDGE
    assert (slot, h, gap, t, P.TIE_POST, P.TIE_ROOM) == (6.0, 3.0, 4.0, 2.5, 2.0, 12.0)
    assert P.TIE_CLEAR == slot / 2 + P.TIE_POST + 0.5 and P.TIE_WINDOW_CLEAR == slot / 2 + 0.5
    assert set(STATIONS) == WALLS | FLOORS | set(C.STANDS) and len(STATIONS) == 31 and UPRIGHT < WALLS
    faces = {P.SEAM + P.WALL_PANEL, P.PLINTH_HALF - P.WALL_PANEL}
    for name, a in STATIONS.items():
        assert a.kind == "tie saddle" and C._axis(a.along) != C._axis(a.off), name
        assert (a.along == (0, 0, 1)) == (name in UPRIGHT), name
        assert a.host == TRAY_OF[name[:2]] and a.reach == pytest.approx(t / 2), name
        stands_on = a.at[C._axis(a.off)] - sum(a.off) * (gap + t / 2)
        if name in FLOORS:
            assert a.off == (0, 0, 1) and stands_on == pytest.approx(FLOOR_TOP), name
        elif name in WALLS:
            assert a.off[2] == 0 and any(abs(stands_on) == pytest.approx(f) for f in faces), name
    assert C.BRIDGE_Z == pytest.approx(18.5)                                        # level with the notch bridges
    for name in ("RR-F1", "RL-N1", "FL-W1", "RR-S1"):                               # floor, rear wall, side wall, upright
        a = STATIONS[name]
        theirs = parts.plinth.tie_saddle(a.at, a.off, a.along)                      # the one helper builds them all
        mine = C.tie_saddle(a)
        assert mine.volume == pytest.approx(theirs.volume) and (mine - theirs).volume < 1e-6, name


@pytest.mark.parametrize("name", sorted(STATIONS))
def test_each_tie_saddle_has_its_bar_its_window_and_room_for_the_bundle(trays, vit, prints, plinth_rest, name):
    """The bar is printed whole with its tray, a tie passes through the 6 x 4 window under it,
    and TIE_ROOM beyond the bar is clear of the tray, everything in the bays and the lids:
    room for the bundle and the tie's head."""
    a = STATIONS[name]
    tray = trays[a.host]
    bar, window, room = _saddle_boxes(a)
    assert (tray & bar).volume == pytest.approx(bar.volume, rel=1e-3)
    assert (tray & window).volume < 1e-3
    everything = trays | vit | prints | plinth_rest
    assert [k for k, v in everything.items() if _near(room, v, 0.0) and (room & v).volume > 1e-3] == []


def test_the_j4_post_stands_beside_the_boards_west_edge_clear_of_it(prints):
    """RL-P2 brings a tie up to J4's plug where no wall is near: a T-section post from the
    floor, its web on the side away from the board. It stands south of J4 and faces it: the
    clear length, a forming bend and TIE_EASE short of J4 along its bar."""
    west = VC.edge_board().bounding_box().min.X
    a = STATIONS["RL-P2"]
    post = C.tie_post(a)
    bb = post.bounding_box()
    assert len(post.solids()) == 1 and bb.min.Z < FLOOR_TOP and bb.max.Z == pytest.approx(P.TIE_POST_Z + P.TIE_BRIDGE[3] / 2)
    assert 2.0 <= west - bb.max.X <= 4.0                                          # beside the board, not on it
    low = post & box(bb.min.X - 1, bb.max.X + 1, bb.min.Y - 1, bb.max.Y + 1, FLOOR_TOP, FLOOR_TOP + 5.0)
    lb = low.bounding_box()
    assert lb.size.X >= 6.0 and lb.size.Y >= 9.5                                  # a T foot: stiff both ways
    assert a.at[1] == pytest.approx(VC.edge_connector("J4")[1] + (P.TIE_CLEAR + P.LEAD_FORM[0.14] + P.TIE_EASE))
    assert [k for k, v in prints.items() if (post & v).volume > 1e-3] == []
    assert math.dist(_hold(a, 2.42 * D14), VC.edge_plug("J4")) <= 20.0


def test_f2s_core_is_tied_north_of_f2_on_a_post_a_quarter_turn_off_n2(trays, vit):
    """RR-N2 on the rear wall is over 40 mm from F2's north terminal at either end of its
    unverified height (the UT 4-HESI is 57.8 long), so F2's core is tied again on RR-P1: a
    post north of F2, which the core reaches from N2 on one quarter turn of its least bend,
    straight past both saddles. Its web stands on the outer wall's side, clear of F1's core,
    which turns south off N2 into F1 west of it."""
    n2, p1 = STATIONS["RR-N2"], STATIONS["RR-P1"]
    a, b = _hold(n2, D75), _hold(p1, D75)
    r = P.LEAD_BEND[0.75]
    assert p1.along == (0, 1, 0) and p1.off == (0, 0, 1) and b[2] == pytest.approx(a[2])
    assert b[0] - a[0] >= P.TIE_CLEAR + r and a[1] - b[1] >= P.TIE_CLEAR + r                 # the quarter turn fits
    assert b[0] == pytest.approx(P.F2_X0 + P.F1_SIZE[0] / 2)                   # on F2's axis
    ends = _harness_ends(vit, trays)
    for tag in ("low", "high"):
        assert math.dist(b, ends[f"f2 north {tag}"]) <= 20.5
        assert math.dist(n2.at, ends[f"f2 north {tag}"]) > STRAIN_RELIEF                # why P1 is there
    post = C.STANDS["RR-P1"](p1)
    bb = post.bounding_box()
    assert len(post.solids()) == 1 and bb.min.Z < FLOOR_TOP and bb.max.X < P.PLINTH_HALF - P.WALL_PANEL
    f1_core = ends["f1 north"][0] + D75 / 2
    assert bb.min.X - f1_core >= 3.0                                                   # F1's core passes west of it
    assert bb.min.Y > vit["f2_fuse"].bounding_box().max.Y
    assert (post & trays["tray_rr"]).volume == pytest.approx(post.volume, rel=1e-3)        # printed with the tray


def _plinth_stations() -> dict[str, tuple[float, float, float]]:
    """The plinth package's own stations: the tie bridges under the cable notches and the
    window where the two signal cables enter the rear-left bay."""
    out = {k: a.at for k, a in parts.plinth.harness_anchors().items()}
    assert all(k.startswith("TB-") or k == "RL-Q" for k in out) and "RL-Q" in out and len(out) >= 10
    return out


def _harness_ends(vit, trays) -> dict[str, tuple[float, float, float]]:
    """Every connector, terminal row and solder joint in the bays and behind the bevels that
    a harness run ends at, as a point. Unverified terminal heights are given at mid-range
    (the plain name) and at both ends of their possible range."""
    out = {f"edge {ref}": VC.edge_plug(ref) for ref in VC.EDGE_CONNECTORS}
    out["prop plug"] = VC.prop_plug_socket()
    out["ctrl pads"] = VC.ctrl_pads()
    x0, x1, y0, _, z0, z1 = P.TB6600_BOX
    term = (VC.tb6600() & box(x0, x1, y0, y0 + 11.5, z0, z1)).bounding_box()      # the terminal blocks in the model
    for block, span in P.TB6600_TERMINAL_X.items():
        out[f"tb6600 {block}"] = ((span[0] + span[1]) / 2, y0, (term.min.Z + term.max.Z) / 2)
        for k, x in enumerate(span):
            for level, z in (("bottom", term.min.Z), ("top", term.max.Z)):
                out[f"tb6600 {block} {k} {level}"] = (x, y0, z)
    yc = P.DIN_RAIL[2]
    for name, part, length, zs in (("k1", "k1_relay", P.K1_SIZE[1], P.DIN_TERMINAL_Z), ("f1", "f1_fuse", P.F1_SIZE[1], P.FUSE_TERMINAL_Z),
                                   ("f2", "f2_fuse", P.F1_SIZE[1], P.FUSE_TERMINAL_Z)):
        bb = vit[part].bounding_box()
        for end, y in (("south", yc - length / 2), ("north", yc + length / 2)):
            out[f"{name} {end}"] = ((bb.min.X + bb.max.X) / 2, y, sum(zs) / 2)
            for tag, z in zip(("low", "high"), zs):
                out[f"{name} {end} {tag}"] = ((bb.min.X + bb.max.X) / 2, y, z)
    out["inlet cups"] = VC.jack_cups()
    for k, (x, y) in enumerate(VC.wago_cells()):
        out[f"wago {k}"] = (x, y, VC.WAGO_Z0 + P.WAGO_221[2])
    for name in ("dcdc_5v", "dcdc_12v"):
        bb = vit[name].bounding_box()
        out[f"{name} pins"] = ((bb.min.X + bb.max.X) / 2, (bb.min.Y + bb.max.Y) / 2, bb.max.Z)
        for end, y in (("front", bb.min.Y), ("rear", bb.max.Y)):
            out[f"{name} pins {end}"] = ((bb.min.X + bb.max.X) / 2, y, bb.max.Z)
    out["estop blocks"] = VC.bevel_point(P.ESTOP_X, 0.0, 0.0, -P.ESTOP_BEHIND)
    out["reset block"] = VC.bevel_point(P.RESET_X, 0.0, 0.0, -P.RESET_BEHIND)
    out["rocker tabs"] = VC.bevel_point(P.ROCKER_X, 0.0, 0.0, -P.ROCKER_LEADS)
    out["navkey plug"] = VC.bevel_point(P.NAVKEY_X, 0.0, -9.0, C.NAVKEY_PCB_BACK - 6.0)
    rl, _, lead = P.R_INRUSH
    rx, ry, rz = P.R_INRUSH_XYZ
    for tag, s in (("west", -1), ("east", 1)):
        out[f"resistor {tag}"] = (rx + s * (rl / 2 + lead), ry, rz)
    bond = [f for f in trays["tray_rl"].fasteners if f.entry is not None and f.head[0] == P.FRAME_BOND_X]
    assert len(bond) == 1
    out["frame bond lug"] = bond[0].head
    return out


def test_every_connector_terminal_and_joint_has_a_strain_relief_within_40_mm(trays, vit):
    """Requirement 64, for everything this package holds: each Edge connector the harness
    plugs, the Prop Plug's socket and the CP2102N Friend's pads, the TB6600's three terminal
    blocks (top and bottom), both ends of K1, F1 and F2 over their whole possible height, the
    jack's lugs, every Wago, the DC-DCs' pins, the back of each of the four controls, the
    resistor's leads and the bond lug has a tie saddle or a tie window within 40 mm, in a
    straight line. No exception. The stations are this package's and the plinth's (its notch
    bridges and the signal cables' window RL-Q)."""
    theirs = _plinth_stations()
    anchors = {k: a.at for k, a in ANCHORS.items()} | theirs
    for name, pt in theirs.items():
        quad = next(q for q in name.split("-") if q in TRAY_OF)
        assert trays[TRAY_OF[quad]].is_inside(pt), name                         # printed where the plinth says
    ends = _harness_ends(vit, trays)
    assert len(ends) >= 74
    far = {}
    for name, pt in ends.items():
        d = min(math.dist(pt, at) for at in anchors.values())
        if d > STRAIN_RELIEF:
            far[name] = round(d, 1)
    assert far == {}


# --- from one station to the next (requirements 65, 66) ---------------------------------------------
def _s_fits(run: float, offset: float, bend: float) -> bool:
    """A cable that leaves one saddle and reaches the next heading the same way moves
    `offset` sideways in `run` of length over one S of two bends of radius `bend`: any
    offset if the run is two radii long (a straight between two quarter turns), else no
    further than the two arcs alone reach."""
    return run >= 2 * bend or offset <= 2 * bend - math.sqrt(4 * bend * bend - run * run)


def test_an_s_between_two_saddles_is_measured_as_it_is_laid():
    r = 10.0
    assert _s_fits(20.0, 500.0, r) and _s_fits(25.0, 0.1, r)                  # two quarter turns and a straight
    assert _s_fits(12.0, 2 * r - 16.0, r) and not _s_fits(12.0, 2 * r - 16.0 + 0.01, r)     # 12-16-20: two arcs of 36.9 deg
    assert not _s_fits(5.0, 5.0, r) and _s_fits(5.0, 0.6, r)


PAIR34_BEND = 6 * P.HOOKUP_D[0.34] + P.HOOKUP_D[0.34]      # two 0.34 mm2 cores side by side: 6 x a core and half the pair


def test_the_rear_left_walls_saddles_stand_level_with_the_bridges_clear_of_the_edges_screw(trays, vit, prints):
    """The saddles on the rear wall beside J5..J8 stand at the notch bridges' height: a
    bundle that comes in over bridge TB-RL-E6 runs level round the bay's corner onto RL-N1
    (lower, it would have 3 mm after the corner to come down in). N1 stands west of the
    Edge's corner mounting screw, clear of its driver; N2 and N3 each stand a forming bend
    east of their plug. The widest bundle's turn round the corner (the pair of 0.34 mm2 to
    the DC-DCs) is finished a clear length before N1's middle."""
    e6 = parts.plinth.harness_anchors()["TB-RL-E6"]
    n1, n2, n3 = (STATIONS[k] for k in ("RL-N1", "RL-N2", "RL-N3"))
    assert n1.at[2] == n2.at[2] == n3.at[2] == pytest.approx(e6.at[2]) and e6.at[2] == pytest.approx(C.BRIDGE_Z)
    half = P.TIE_BRIDGE[0] / 2 + P.TIE_POST
    sx, sy = max(VC.edge_holes(), key=lambda xy: xy[0] + xy[1])
    driver = (P.KEY["M3"] + 2.0) / 2                                              # the reach test's tool
    assert driver == pytest.approx(P.KEY["M3"] / 2 + C.DRIVER_ROOM)
    assert sy + driver > n1.at[1] - P.TIE_BRIDGE[3] / 2                           # the driver reaches into the bars' line
    assert sx - driver - (n1.at[0] + half) == pytest.approx(P.TIE_EASE)           # ... and N1's post stands west of it
    screw = next(f for f in trays["tray_rl"].fasteners if f.size == "M3" and math.dist(f.head[:2], (sx, sy)) < 0.1)
    assert TF._blockers(screw, trays | vit | prints) == []
    short = P.TIE_CLEAR + F14 + P.TIE_EASE
    assert n2.at[0] - VC.edge_connector("J6")[0] == pytest.approx(short)
    assert n3.at[0] - VC.edge_connector("J5")[0] == pytest.approx(short)
    assert n1.at[0] - VC.edge_connector("J7")[0] >= short and n1.at[0] - VC.edge_connector("J8")[0] < short
    assert n2.at[0] + half <= n1.at[0] - half and n3.at[0] + half <= n2.at[0] - half      # three saddles, post beside post
    wall_line = _hold(e6, 2 * D34)[0]                                             # the pair's line along the spoke-side wall
    assert (wall_line - PAIR34_BEND) - (n1.at[0] + P.TIE_CLEAR) >= 1.0            # the turn ends before N1's straight
    assert abs(P.TIE_EDGE_Z - e6.at[2]) / (wall_line - n1.at[0] - P.TIE_CLEAR - PAIR34_BEND) > 2.0     # why not lower


def test_the_dc_dcs_wires_turn_off_the_rear_wall_onto_the_carriers_top_edge(vit):
    """The DC-DCs' wires come along the rear wall and turn south along the carrier's top
    edge. RL-N4 stands on the rear wall level with the carrier's tab, a forming bend east
    of the 5 V module's pins, which lie under that turn. The turn is finished before the
    tab's window CAR-1, a forming bend behind the 12 V module's last pin."""
    n4, car = STATIONS["RL-N4"], ANCHORS["CAR-1"]
    r = C._module_rects()
    pins = vit["dcdc_5v"].bounding_box()
    assert n4.at[2] == pytest.approx(car.at[2]) and n4.off == (0, -1, 0)
    assert pins.max.X - P.DCDC_PIN_ROW == pytest.approx(C.dcdc_pin_x("dcdc_5v"))   # the pin row, off the marked face
    assert n4.at[0] - C.dcdc_pin_x("dcdc_5v") == pytest.approx(P.TIE_CLEAR + F34 + P.TIE_EASE)
    last_pin = max(VC.dcdc_pin_y(P.RL_DCDC_12V_YZ[0]).values())
    assert car.at[1] - last_pin == pytest.approx(P.TIE_WINDOW_CLEAR + F34 + P.TIE_EASE)
    rear_line = _hold(n4, 2 * D34)[1]
    assert rear_line - PAIR34_BEND >= car.at[1] + P.TIE_WINDOW_CLEAR + 1.0        # straight again before the window
    assert r["dcdc_5v"][0] < rear_line - PAIR34_BEND < r["dcdc_5v"][1]            # the 5 V module lies under the turn
    assert "CAR-4" not in ANCHORS


def test_the_motor_leads_turn_down_off_their_bridge_onto_an_upright_saddle():
    """The motor's four leads come in over notch bridge TB-RR-Sa, heading -X, 18 mm from
    their terminals' block: no room to come down to a floor saddle that faces it. RR-S1 is
    an upright saddle on the same wall: the bundle is straight over the bridge's post, turns
    down on its least bend (6 x a lead and half the bundle) and is straight again a clear
    length above S1's middle. Below S1 each lead turns in to its terminal at the terminals'
    height (FACES)."""
    sa, a = parts.plinth.harness_anchors()["TB-RR-Sa"], STATIONS["RR-S1"]
    d, bend = P.MOTOR_BUNDLE
    assert d == pytest.approx(2.42 * P.MOTOR_LEAD_D) and bend == pytest.approx(6 * P.MOTOR_LEAD_D + d / 2)
    assert P.MOTOR_LEAD_FORM == pytest.approx(3 * P.MOTOR_LEAD_D)
    assert (a.along, a.off, sa.along, sa.off) == ((0, 0, 1), (0, 1, 0), (1, 0, 0), (0, 1, 0))
    top, tie = _hold(sa, d), _hold(a, d)
    assert tie[1] == pytest.approx(top[1])                                         # one line down the wall
    assert top[0] - tie[0] == pytest.approx(P.TIE_CLEAR + bend + P.TIE_EASE)       # over the post, then the quarter turn
    assert top[2] - bend - tie[2] == pytest.approx(P.TIE_CLEAR)                    # straight again above S1
    half = P.TIE_BRIDGE[0] / 2 + P.TIE_POST
    assert (sa.at[0] - half) - (a.at[0] + P.TIE_BRIDGE[1] / 2) >= 5.0             # S1 stands beside the bridge, not under it
    block = P.TB6600_TERMINAL_X["motor"]
    assert block[1] < tie[0] and tie[0] - sum(block) / 2 < 15.0                    # just east of its block
    gap_to_block = sa.at[0] - sum(block) / 2
    assert gap_to_block < 2 * (P.TIE_CLEAR + bend)                                 # why no floor saddle can face it


def test_the_drivers_power_block_has_a_saddle_each_side_and_its_signal_block_one(trays):
    """The TB6600's supply comes from the east (the inrush resistor), its 0 V and the sense
    pair from the west: RR-F2 and RR-F3 stand a forming bend either side of the power
    block, on the far lane; RR-F1 a forming bend west of the middle of the signal block, on
    the near lane. All three stand clear of the driver's own tie arches."""
    f1, f2, f3 = (STATIONS[k] for k in ("RR-F1", "RR-F2", "RR-F3"))
    _, _, y0, _, _, _ = P.TB6600_BOX
    near, far = (y0 - v for v in P.TB6600_LANE)
    mid = {k: sum(v) / 2 for k, v in P.TB6600_TERMINAL_X.items()}
    s75, s14 = P.TIE_CLEAR + F75 + P.TIE_EASE, P.TIE_CLEAR + F14 + P.TIE_EASE
    assert (f1.at[0], f1.at[1]) == pytest.approx((mid["signal"] - s14, near))
    assert (f2.at[0], f2.at[1]) == pytest.approx((mid["power"] - s75, far))
    assert (f3.at[0], f3.at[1]) == pytest.approx((mid["power"] + s75, far))
    assert near - far >= P.TIE_BRIDGE[1] + 1.0                                     # two lanes: a bar's width and air apart
    ax, ay, _ = P.TIE_ARCH
    half = P.TIE_BRIDGE[0] / 2 + P.TIE_POST
    for a in (f1, f2, f3):
        for x, y in C.tb6600_arches():
            apart_x = abs(a.at[0] - x) - half - ax / 2
            apart_y = abs(a.at[1] - y) - P.TIE_BRIDGE[1] / 2 - ay / 2
            assert max(apart_x, apart_y) >= 1.0


def test_k1s_front_terminals_and_the_resistor_have_their_own_floor_saddles(vit, trays):
    """Three wires leave K1's front terminals. The one from F1 is tied at RR-E1. The one to
    the inrush resistor is tied at RR-F6, on the floor under E1's line, a quarter turn of
    its forming bend from the resistor's east lead. The one to X1 is tied at RR-F8 in the
    aisle, which faces K1's front terminals too (FACES). E1 is the saddle at mid-height:
    it reaches those terminals wherever they are (their height is unverified)."""
    e1, f6, f8 = (STATIONS[k] for k in ("RR-E1", "RR-F6", "RR-F8"))
    ends = _harness_ends(vit, trays)
    line = _hold(e1, D75)[0]
    rx, ry, _ = P.R_INRUSH_XYZ
    assert f6.along == (0, 1, 0) and f6.at[0] == pytest.approx(line)
    assert f6.at[1] - ry == pytest.approx(P.TIE_CLEAR + F75 + P.TIE_EASE)
    assert 0.0 <= line - F75 - ends["resistor east"][0] <= 0.5                     # the lead ends a forming bend inside the line
    half = P.TIE_BRIDGE[0] / 2 + P.TIE_POST
    assert f6.at[1] + half <= e1.at[1] + half and e1.at[2] - f6.at[2] >= 25.0      # under E1, on the floor
    assert f8.along == (0, 1, 0) and P.TB6600_BOX[1] + C.TB_SILL < f8.at[0] - 1.5 and f8.at[0] + 1.5 < P.K1_X0


def _unit(v):
    n = math.sqrt(sum(c * c for c in v))
    return tuple(c / n for c in v)


def _turn(u, v) -> float:
    return math.acos(max(-1.0, min(1.0, sum(a * b for a, b in zip(_unit(u), _unit(v))))))


def _formed_end(tie, way, end, out, bend: float, clear: float, step: float = 0.25):
    """The shortest formed end from a tie to a terminal: the core leaves the tie along its
    bar (`way`), is straight for `clear`, and reaches the terminal along the terminal's own
    axis (it leaves the terminal along `out`) over at most two bends of radius `bend`, neither
    turning further than a quarter turn. Returns (length, first turn, second turn) with the
    turns in degrees, or None where no such end exists."""
    best = None
    into = tuple(-c for c in out)
    for i in range(int(50.0 / step) + 1):
        s = clear + i * step
        c = tuple(p + w * s for p, w in zip(tie, way))
        for k in range(int(50.0 / step) + 1):
            t = k * step
            p = tuple(e + o * t for e, o in zip(end, out))
            leg = tuple(b - a for a, b in zip(c, p))
            length = math.sqrt(sum(v * v for v in leg))
            first, second = (_turn(way, into), 0.0) if length < 1e-6 else (_turn(way, leg), _turn(leg, into))
            if max(first, second) > math.radians(QUARTER):
                continue
            t1, t2 = bend * math.tan(first / 2), bend * math.tan(second / 2)
            if s < clear + t1 - 1e-6 or t < t2 - 1e-6 or length < t1 + t2 - 1e-6:
                continue                                                        # a leg too short for its bends
            total = s + length + t - 2 * (t1 + t2) + bend * (first + second)
            if best is None or total < best[0]:
                best = (total, math.degrees(first), math.degrees(second))
    return best


def test_a_formed_end_is_measured_as_it_is_laid():
    """The check itself: a quarter turn costs its two tangents and gives its arc; a tie that
    stands abeam of its terminal, or behind it, has no formed end; nor has one too close for
    the bend."""
    r = 7.0
    quarter = _formed_end((0.0, 0.0, 0.0), EAST, (5.5 + r, r, 0.0), SOUTH, r, 5.5)      # room for exactly one quarter turn
    assert quarter[0] == pytest.approx(5.5 + r * math.pi / 2, abs=1e-6) and sorted(quarter[1:]) == pytest.approx([0.0, 90.0])
    eased = _formed_end((0.0, 0.0, 0.0), EAST, (20.0, 15.0, 0.0), SOUTH, r, 5.5)        # with room: two gentler bends
    assert eased[0] < 20.0 + 15.0 - 2 * r + r * math.pi / 2 and max(eased[1:]) < 90.0
    assert eased[0] > math.hypot(20.0, 15.0)
    assert _formed_end((0.0, 0.0, 0.0), EAST, (0.0, 15.0, 0.0), SOUTH, r, 5.5) is None        # abeam
    assert _formed_end((0.0, 0.0, 0.0), EAST, (-20.0, 15.0, 0.0), SOUTH, r, 5.5) is None      # behind
    assert _formed_end((0.0, 0.0, 0.0), EAST, (5.5 + r - 1.0, r, 0.0), SOUTH, r, 5.5) is None     # too near for the bend
    assert _formed_end((0.0, 0.0, 0.0), EAST, (20.0, 15.0, 0.0), NORTH, r, 5.5) is None           # the terminal faces away
    straight = _formed_end((0.0, 0.0, 0.0), EAST, (30.0, 0.0, 0.0), WEST, r, 5.5)
    assert straight[0] == pytest.approx(30.0, abs=1e-6) and straight[1:] == (0.0, 0.0)


F14, F34, F75 = (P.LEAD_FORM[k] for k in (0.14, 0.34, 0.75))
D14, D34, D75 = (P.HOOKUP_D[k] for k in (0.14, 0.34, 0.75))
# station, the way the core leaves it, the end it reaches, the core's diameter, its forming bend, the way it leaves the end
FACES = [
    ("RL-E3", NORTH, "edge J16", D14, F14, UP), ("RL-E3", NORTH, "edge J15", D14, F14, UP),
    ("RL-N1", WEST, "edge J7", D14, F14, UP), ("RL-N2", WEST, "edge J6", D14, F14, UP), ("RL-N3", WEST, "edge J5", D14, F14, UP),
    ("RL-N4", WEST, "dcdc_5v pins", D34, F34, UP), ("CAR-1", SOUTH, "dcdc_12v pins", D34, F34, UP),
    ("RL-S1", WEST, "edge J19", D14, F14, UP), ("RL-S1", WEST, "edge J2", D34, F34, UP),
    ("RL-S2", WEST, "frame bond lug", D75, F75, UP),
    ("RL-P2", SOUTH, "edge J4", D14, F14, UP),
    ("RR-F1", EAST, "tb6600 signal", D14, F14, SOUTH), ("RR-S1", DOWN, "tb6600 motor", P.MOTOR_LEAD_D, P.MOTOR_LEAD_FORM, SOUTH),
    ("RR-F2", EAST, "tb6600 power", D75, F75, SOUTH), ("RR-F3", WEST, "tb6600 power", D75, F75, SOUTH),
    ("RR-E1", NORTH, "f1 south", D75, F75, SOUTH), ("RR-E1", NORTH, "f2 south", D34, F34, SOUTH),
    ("RR-E1", SOUTH, "k1 south", D75, F75, SOUTH), ("RR-F8", SOUTH, "k1 south", D34, F34, SOUTH),
    ("RR-F6", SOUTH, "resistor east", D75, F75, EAST),
    ("RR-N2", EAST, "f1 north", D75, F75, NORTH), ("RR-P1", SOUTH, "f2 north", D75, F75, NORTH),
    ("RR-N3", EAST, "k1 north", D34, F34, NORTH),
    ("RR-J1", SOUTH, "inlet cups", D75, F75, WEST), ("RR-J2", NORTH, "inlet cups", D75, F75, WEST),
    ("FL-W1", SOUTH, "rocker tabs", D75, F75, INTO_BAY), ("FL-F1", SOUTH, "reset block", D14, F14, INTO_BAY),
    ("FR-F1", SOUTH, "estop blocks", D14, F14, INTO_BAY),
]
FACES += [(f"WAG-{col + 1}", EAST, f"wago {2 * (col + 1) + row}", D75, F75, UP) for col in range(3) for row in range(2)]
FACES += [(f"WAG-{col + 1}", WEST, f"wago {2 * col + row}", D75, F75, UP) for col in range(3) for row in range(2)]
# Ends whose tie cannot face them. They are within 40 mm and are reached over an arch, as the harness lays them:
ARCHED = {"edge J8": "the Edge's mounting screw stands 12.6 mm east of J8 and its driver comes straight down: no saddle can "
                     "stand east of J8 on the rear wall. RL-N1 is the first saddle west of the driver, 4.8 mm east of J8",
          "navkey plug": "FR-S1 is on the front wall under the bevel, behind the NavKey's connector, which points into the bay",
          "edge J9": "RL-S1 is west of J9: the force cable's 33 mm bend cannot bring it onto the wall east of J9"}


def test_every_last_tie_faces_its_terminal(trays, vit):
    """Requirements 64 and 66, for every end in the two rear bays and behind the controls
    that one of this package's stations relieves. The core leaves the tie along its bar, runs
    straight past the post (TIE_CLEAR; TIE_WINDOW_CLEAR at a window) and reaches the terminal
    along the terminal's axis over at most two bends, none sharper than a quarter turn (and
    the five degrees a terminal's unverified height can cost) and none tighter than 3 x its
    diameter. The tie is within 40 mm of the terminal in a straight line and the free core
    is no longer than 80 mm. The three ends in ARCHED are the ones whose tie cannot face
    them."""
    ends = _harness_ends(vit, trays)
    assert all(LEAD == pytest.approx(3.0 * d) for LEAD, d in ((F14, D14), (F34, D34), (F75, D75)))
    worst = {}
    for name, way, end, d, bend, out in FACES:
        a = ANCHORS[name]
        assert abs(sum(w * v for w, v in zip(way, a.along))) == pytest.approx(1.0), name      # along the bar
        tie = _hold(a, d)
        clear = P.TIE_CLEAR if name in STATIONS else P.TIE_WINDOW_CLEAR
        found = _formed_end(tie, way, ends[end], out, bend, clear)
        assert found is not None, (name, end)
        straight = math.dist(tie, ends[end])
        assert straight <= STRAIN_RELIEF and found[0] <= FREE_CORE, (name, end, straight, found)
        worst[(name, end)] = (round(straight, 1), round(found[0], 1))
    faced = {end for _, _, end, _, _, _ in FACES}
    print("farthest:", max(worst.items(), key=lambda kv: kv[1][0]), "longest:", max(worst.items(), key=lambda kv: kv[1][1]))
    assert max(v[0] for v in worst.values()) <= 38.5 and max(v[1] for v in worst.values()) <= 55.0
    # every end of the bays and the bevels is in one list or the other, but those another tie holds:
    held_elsewhere = {"prop plug": "the plinth's bridge TB-RL-E5, east of the usb_block's end",
                      "ctrl pads": "TB-RL-E5, east of the usb_block's end",
                      "edge J1": "RL-S1, 38 mm away (the ribbon from the Prop Plug)",
                      "resistor west": "the resistor's own tie arch",
                      "edge J13": "the plinth's bridge TB-RL-E5", "edge J14": "TB-RL-E5", "edge J17": "TB-RL-E5",
                      "edge J21": "the plinth's bridge TB-RL-E2", "edge J25": "TB-RL-E2 or RL-Q", "edge J20": "RL-Q"}
    plain = {k for k in ends if not any(k.endswith(tag) for tag in (" low", " high", " top", " bottom", " front", " rear"))}
    assert plain == faced | set(ARCHED) | set(held_elsewhere)
    for end, why in ARCHED.items():
        assert len(why) > 40


def test_the_named_stations_relieve_the_ends_over_their_whole_unverified_range(vit, trays):
    """Where a terminal's height or place along its part is unverified, the cable at its
    station is within 40 mm of the whole range: both ends of each of the TB6600's blocks,
    K1's terminals from z -30 to +25 and the fuse holders' over their lower two thirds, the
    first and last pin of each DC-DC. So are the three ends that are reached over an arch,
    and K1's front terminal from the floor saddle its wire to the resistor is tied at."""
    ends = _harness_ends(vit, trays)
    x0, x1, y0, _, z0, z1 = P.TB6600_BOX
    mouth = ends["tb6600 signal"][2]                                           # the terminals' mouths: mid-block
    for block, span in P.TB6600_TERMINAL_X.items():
        for k, x in enumerate(span):
            ends[f"tb6600 {block} end {k}"] = (x, y0, mouth)
    pairs = [(st, f"tb6600 {block} end {k}", d) for st, block, d in (
        ("RR-F1", "signal", D14), ("RR-S1", "motor", P.MOTOR_LEAD_D), ("RR-F2", "power", D75), ("RR-F3", "power", D75))
        for k in (0, 1)]
    pairs += [(st, f"{dev} {end} {tag}", d) for st, dev, end, d in (
        ("RR-E1", "f1", "south", D75), ("RR-E1", "f2", "south", D34), ("RR-E1", "k1", "south", D75),
        ("RR-N2", "f1", "north", D75), ("RR-P1", "f2", "north", D75), ("RR-N3", "k1", "north", D34)) for tag in ("low", "high")]
    pairs += [("RR-R", "resistor west", D75), ("RR-R", "resistor east", D75), ("RR-F6", "k1 south", D75),
              ("RL-N4", "dcdc_5v pins rear", D34), ("RL-N4", "dcdc_5v pins front", D34), ("CAR-1", "dcdc_12v pins front", D34),
              ("CAR-1", "dcdc_12v pins rear", D34), ("RL-S1", "edge J1", D14), ("RL-N1", "edge J8", D14), ("RL-S1", "edge J9", D14), ("FR-S1", "navkey plug", D14)]
    far = [(st, end, round(math.dist(_hold(ANCHORS[st], d), ends[end]), 1)) for st, end, d in pairs
           if math.dist(_hold(ANCHORS[st], d), ends[end]) > STRAIN_RELIEF]
    assert far == []
    assert math.dist(_plinth_stations()["RL-Q"], ends["edge J20"]) <= STRAIN_RELIEF
    for end in ("prop plug", "ctrl pads"):                                     # the host boards' leads, at TB-RL-E5
        assert math.dist(_plinth_stations()["TB-RL-E5"], ends[end]) <= STRAIN_RELIEF - 1.0, end
    lo, hi = P.FUSE_TERMINAL_Z
    assert lo == pytest.approx(VC.RAIL_TOP + 5.0) and hi <= VC.RAIL_TOP + 2 / 3 * P.F1_SIZE[2]     # under the fuse carrier
    assert STATIONS["RR-N2"].at[2] == pytest.approx((lo + hi) / 2)
    assert STATIONS["RR-E1"].at[2] == STATIONS["RR-N3"].at[2] == pytest.approx(sum(P.DIN_TERMINAL_Z) / 2)


def test_the_jacks_cores_have_a_saddle_each_way(trays, vit):
    """The jack faces +X in the jack_block's fin; its cores leave it at its solder lugs' tips,
    21.2 mm behind the bushing's tip (a core that left nearer would lie through a lug), toward
    the spoke-side wall. RR-J1 north of the jack and RR-J2 south of it stand on that wall,
    level with the jack's axis, each a forming bend (and TIE_EASE) from the tips across and
    the clear length and a forming bend along: a core leaves its saddle along the wall, turns
    a quarter on its forming bend and goes straight into its lug. J1 stands north of the y 140
    notch's bridge post, so its window is its own."""
    cups = VC.jack_cups()
    fl, ya, za = VC.jack_axis()
    assert cups == pytest.approx((fl - P.DC_JACK_BEHIND[2], ya, za))
    assert VC.jack_mouth()[0] - cups[0] == pytest.approx(P.DC_JACK_BUSH[1] + P.DC_JACK_BEHIND[2]) == pytest.approx(21.2)
    leaving = Pos(cups[0] - 10.0, ya, za) * Cylinder(P.DC_JACK_BEHIND[1] / 2, 20.0 - 0.1, rotation=(0, 90, 0))
    assert (leaving & vit["dc_inlet"]).volume < 1e-3                               # nothing of the jack beyond them
    j1, j2 = STATIONS["RR-J1"], STATIONS["RR-J2"]
    w5 = parts.plinth.harness_anchors()["TB-RR-W5"].at
    half = P.TIE_BRIDGE[0] / 2 + P.TIE_POST
    for a, way in ((j1, 1), (j2, -1)):
        tie = _hold(a, D75)
        assert a.off == (1, 0, 0) and a.along == (0, 1, 0) and a.at[2] == pytest.approx(za)
        assert cups[0] - tie[0] == pytest.approx(F75 + P.TIE_EASE)                # a forming bend across, then the lug
        assert way * (tie[1] - cups[1]) >= P.TIE_CLEAR + F75 + P.TIE_EASE - 1e-9   # the straight and the bend along
        assert math.dist(tie, cups) <= 20.0
    assert j2.at[1] == pytest.approx(cups[1] - (P.TIE_CLEAR + F75 + P.TIE_EASE))
    assert j1.at[1] - P.TIE_BRIDGE[0] / 2 >= w5[1] + half + C.TIE_ROOM_CLR - 1e-9   # J1's window north of W5's post


def test_the_runs_for_x1_are_tied_on_the_jacks_two_saddles_and_the_wall_under_them_is_bare(trays, vit):
    """The runs that come north along the spoke-side wall for junction X1 pass over the TB6600,
    whose end plate stands 2.5 mm off that wall up to its top: no saddle below the driver's top
    can be reached along the wall. They are tied on RR-J2 and RR-J1, the saddles either side
    of the jack and level with it, both over the driver's top, and the wall has no saddle of
    its own for them: from the driver's +Y face to the notch bridge it is bare up to those two.
    The TB6600's sill and end posts stop at the driver's +Y face."""
    t = trays["tray_rr"]
    assert not [n for n in STATIONS if n.startswith("RR-W")]
    j1, j2 = STATIONS["RR-J1"], STATIONS["RR-J2"]
    x0, _, _, y1, _, top = P.TB6600_BOX
    wall = P.SEAM + P.WALL_PANEL                                                   # the spoke-side wall's face
    drv = vit["driver"]
    plate = drv & box(x0 - 0.1, x0 + 1.0, y1 - 3.0, y1 + 0.1, top - 1.0, top + 0.1)
    assert plate.volume > 1.0 and x0 - wall == pytest.approx(2.5)                  # the end plate, by the wall, to the top
    for a in (j1, j2):
        assert a.at[2] - P.TIE_BRIDGE[1] / 2 - D75 / 2 >= top                      # a cable on either lies over the driver
    under = min(j1.at[2], j2.at[2]) - P.TIE_BRIDGE[1] / 2 - (P.TIE_BRIDGE[2] + P.TIE_BRIDGE[3])   # the posts' undersides
    w5 = parts.plinth.harness_anchors()["TB-RR-W5"].at                             # ... as far as the notch bridge's post
    bare = box(wall + 0.05, x0 - 0.05, y1 + 0.45, w5[1] - P.TIE_BRIDGE[0] / 2 - P.TIE_POST, FLOOR_TOP + 0.05, under - 0.05)
    assert (t & bare).volume < 1e-3
    post = box(wall + 0.05, x0 - 0.05, y1 + 0.05, y1 + 0.45, -8.0, -7.05)
    assert (t & post).volume < 1e-3                                                # the end post stops at the driver's face


JB = "jack_block"


def test_the_jack_block_holds_the_jack_facing_x_on_a_fin_over_the_wago_holder(trays, vit, prints):
    """Same Sky PJ-005A in the jack_block's fin: its 5/16 bushing passes an 8.3 hole in the
    fin's 2 mm panel, its flange located in a 1 mm pocket on the fin's -X face; the washer
    and the nut sit on the +X face in the open pocket, where a nut driver reaches them along
    the axis. Its floor stands over the Wago holder's tie shelf and its ties, over K1's rear
    cores at RR-N3, and the fin's foot 1 mm over the TB6600; its plate goes on the rear wall
    with two M3 x 8 from outside into nuts pushed up from underneath, corner first. With the
    lid off it lifts out (the jack and its cores with it) before the Wago holder below it."""
    jb, jack = prints[JB], vit["dc_inlet"]
    fl, ya, za = VC.jack_axis()
    x0, x1, y0, y1, z0, z1 = C.jack_block_box()
    panel = Pos(fl + P.DC_JACK_PANEL / 2, ya, za) * (Cylinder(C.JACK_POCKET_D / 2 + 1.0, P.DC_JACK_PANEL - 0.1, rotation=(0, 90, 0))
                                                    - Cylinder(C.JACK_HOLE_D / 2 * math.sqrt(2.0) + 0.1, 5.0, rotation=(0, 90, 0)))
    assert (jb & panel).volume == pytest.approx(panel.volume, rel=1e-3)               # the panel it clamps, whole
    assert C.JACK_HOLE_D > P.DC_JACK_BUSH[0] and C.JACK_POCKET_D > P.DC_JACK_FLANGE
    assert x0 == pytest.approx(fl - C.JACK_POCKET) and (jb & jack).volume < 1e-3
    nut, washer = P.DC_JACK_NUT, P.DC_JACK_WASHER
    driver = Pos(fl + P.DC_JACK_PANEL + 30.0, ya, za) * Cylinder(nut[0] / 2 + 3.0, 60.0, rotation=(0, 90, 0))
    assert [k for k, v in (trays | prints).items() if (driver & v).volume > 1e-3] == []   # a nut driver reaches the nut
    # under the floor: the shelf's tie rooms, K1's rear cores at N3, the Wagos' levers
    for k in range(1, 4):
        a = ANCHORS[f"WAG-{k}"]
        assert z0 - (a.at[2] + a.reach + P.TIE_ROOM) >= 0.5
    n3 = STATIONS["RR-N3"]
    assert z0 - (n3.at[2] + P.TIE_BRIDGE[1] / 2) >= 3.0 and z0 - (n3.at[2] + H.ENVELOPE[4] * D34 / 2) >= P.CABLE_ROOM
    assert z0 - (VC.WAGO_Z0 + P.WAGO_221[2] + P.WAGO_LEVER) >= 5.0
    _, _, _, ty1, _, tz1 = P.TB6600_BOX
    over = box(x0 - 1, x1 + 1, ty1 - 10.0, ty1, P.FLOOR_Z0, tz1 + 1.0)             # 1 mm over the driver
    assert (jb & over).volume < 1e-3
    assert y0 - ty1 >= 1.5                                                         # its floor behind the driver's tie
    assert x1 < P.K1_X0 - 1.0
    # its screws from outside
    fs = [f for f in C.tray_features(1, 1)[2] if f.dir == (0, -1, 0) and f.size == "M3"]
    assert len(fs) == 2 and {(f.size, f.length) for f in fs} == {("M3", 8.0)}
    for f in fs:
        assert f.head[1] == pytest.approx(P.PLINTH_HALF) and f.side_nut
        tip = f.head[1] - f.length
        assert tip <= f.head[1] - f.nut_at - P.NUT_H["M3"] - 1.0 and tip > y1 - C.JB_PLATE_T   # through its nut, in the plate
        lx0, lx1, lz0, lz1, lw, _ = P.LOUVRE
        assert f.head[2] - P.CLR["M3"] / 2 > lz1 + 1.0                              # over the louvres
    # it lifts straight out: nothing over it but the lid
    up = Pos(0, 0, 60.0) * jb
    assert [k for k, v in (trays | vit).items() if k != "dc_inlet" and _near(up, v, 0.0) and (up & v).volume > 1e-3] == []
    hb = A.on_bed(JB, jb).bounding_box()
    assert hb.size.Z <= 4 * min(hb.size.X, hb.size.Y)


def test_nothing_in_the_rear_right_bay_comes_within_1_mm_of_the_jack(trays, vit, prints):
    """The PJ-005A's body and lugs reach 15.5 mm behind its flange, toward the spoke-side wall.
    Everything else in the bay (the tray's saddles and walls, the Wago holder, the TB6600)
    stands at least 1 mm clear of them; the jack_block holds it only by its flange and panel."""
    fl = VC.jack_axis()[0]
    body = vit["dc_inlet"] & box(-500, fl - 0.05, -500, 500, -500, 500)
    bb = body.bounding_box()
    assert bb.min.X == pytest.approx(VC.jack_cups()[0])
    grown = box(bb.min.X - 1.0, bb.max.X, bb.min.Y - 1.0, bb.max.Y + 1.0, bb.min.Z - 1.0, bb.max.Z + 1.0)
    others = {k: v for k, v in (trays | vit | prints).items() if k not in ("dc_inlet", JB)}
    assert [k for k, v in others.items() if (grown & v).volume > 1e-3] == []
    assert (prints[JB] & box(bb.min.X - 1.0, fl - C.JACK_POCKET - 0.05, bb.min.Y - 1.0, bb.max.Y + 1.0,
                             bb.min.Z - 1.0, bb.max.Z + 1.0)).volume < 1e-3


def test_the_feed_to_j2_is_tied_on_the_wall_and_never_passes_the_frame_screw():
    """J2's feed comes west along the X-beam-side wall and is tied at RL-S1, which faces J2:
    it leaves the saddle westward and turns in over the board to J2's plug (FACES). It does
    not go down to the floor strip, so it never passes the head of the rear-left tray's
    frame screw: its turn in is finished 29 mm east of that screw. It needs no floor
    saddle."""
    a = STATIONS["RL-S1"]
    sx = -P.TRAY_SCREW_XBEAM_X[1]
    j2 = VC.edge_plug("J2")
    assert (a.along, a.off) == ((1, 0, 0), (0, 1, 0))
    assert a.at[0] == pytest.approx((VC.edge_connector("J9")[0] + VC.edge_connector("J19")[0]) / 2)
    turn_in = a.at[0] - P.TIE_CLEAR - F34                                          # where a core has turned north
    assert j2[0] < turn_in and turn_in - sx >= 25.0 + P.HEAD_D["M5"] / 2
    assert math.dist(_hold(a, 2 * D34), j2) <= 35.0
    assert "RL-F1" not in ANCHORS


def test_the_rocker_pair_is_tied_twice_on_its_way_to_the_notch():
    """Requirement 65 for the rocker's two 0.75 mm2 cores, which are too stiff for a bridge
    under the notch: side by side they bend at 16.1 mm. FL-W1 takes them where they reach
    the outer wall; FL-W2 holds them again under the lid screw's pad, as high as one S of
    the pair between the two saddles can take it. A second S takes the pair up and across
    to the notch's outer end. Neither stretch is over 70 mm; without W2 the pair would hang
    free for over 100 mm. W2 at the notch's own level could not be reached from W1."""
    w1, w2 = STATIONS["FL-W1"], STATIONS["FL-W2"]
    pair, bend = P.ROCKER_PAIR
    assert pair == pytest.approx(2 * D75) and bend == pytest.approx(6 * D75 + pair / 2)
    notch_floor = P.WALL_TOP - P.NOTCH[1]
    assert w2.off == w1.off == (1, 0, 0) and w2.along == w1.along == (0, 1, 0)
    pad_under = P.WALL_TOP - PL.LID_PAD_H - P.LID_PAD_T - 0.5                   # the pad's underside at the wall
    assert w2.at[2] + P.TIE_BRIDGE[1] / 2 + P.TIE_ROOM < pad_under                # the tie's room stays under it
    a, b = _hold(w1, pair), _hold(w2, pair)
    run = b[1] - a[1] - 2 * P.TIE_CLEAR
    assert _s_fits(run, b[2] - a[2], bend) and not _s_fits(run, b[2] - a[2] + 1.1, bend)      # as high as that S reaches
    assert not _s_fits(run, notch_floor + pair / 2 - a[2], bend)                   # not the notch's level
    cross = (-P.NOTCH_XBEAM_X - (P.NOTCH[0] - pair) / 2 + 1.0, -(P.SEAM + P.WALL_PANEL), notch_floor + pair / 2)
    assert _s_fits(cross[1] - b[1] - P.TIE_CLEAR, math.hypot(cross[0] - b[0], cross[2] - b[2]), bend)
    first, second = math.dist(a, b), math.dist(b, cross)
    print("rocker pair: W1 to W2", round(first, 1), "W2 to the wall", round(second, 1), "without W2", round(math.dist(a, cross), 1))
    assert 35.0 <= first <= 60.0 and second <= 70.0 and math.dist(a, cross) > 100.0


def test_j20s_strain_relief_is_the_plinths_notch_window():
    """The encoder cable enters RL through the plinth package's notch and is tied at its
    window (RL-Q), within 40 mm of J20, nearer than any of this package's stations."""
    j20 = VC.edge_plug("J20")
    rlq = math.dist(j20, _plinth_stations()["RL-Q"])
    assert rlq <= STRAIN_RELIEF and rlq < min(math.dist(j20, a.at) for a in STATIONS.values()) - 3.0


# --- junction X1: the Wago holder's tie shelf ----------------------------------------------------------
def test_the_wago_holder_carries_a_tie_shelf_above_its_levers(trays, vit, prints):
    """X1's cores are tied on the holder itself, above the Wagos: a shelf behind the rear row
    on a fence, with three tie slots midway between the columns. A tie goes down through a
    slot, under the 2 mm web in front of it and over the cores that lie on the web. The fence
    stands beyond the reach of an open lever and the shelf above the levers, so every lever
    still opens. The holder comes out up, forward from under the lid screws' pads, and up,
    once the jack_block over it (with the jack in it) is out."""
    holder = prints["wago_holder"]
    (y0, y1, y2, y3), (zb, zt), (sx0, sx1) = C.wago_shelf()
    slot, _, gap, _ = P.TIE_BRIDGE
    up, thick, fence, off = P.WAGO_SHELF
    w, h, d = P.WAGO_221
    top = VC.WAGO_Z0 + d
    ties = C.wago_tie_x()
    cols = sorted({x for x, _ in VC.wago_cells()})
    rear = max(y for _, y in VC.wago_cells())
    assert ties == pytest.approx([(a + b) / 2 for a, b in zip(cols, cols[1:])]) and len(ties) == 3
    assert (cols[1] - cols[0]) / 2 >= P.TIE_WINDOW_CLEAR + F75                    # a slot serves the column either side
    assert zt == pytest.approx(top + up) and zt - zb == pytest.approx(thick)
    assert (y1 - y0, y2 - y1, y3 - y2) == pytest.approx((P.TIE_WEB, gap, fence))
    assert y3 == pytest.approx(P.PLINTH_HALF - P.WALL_PANEL - off) and off >= 1.0
    assert (y0 + y1) / 2 - rear >= 2 * F75                                        # across the strip, then down: two bends
    assert zt + D75 / 2 - top >= F75                                              # ... the second one above the entry
    for k, x in enumerate(ties, start=1):
        a = ANCHORS[f"WAG-{k}"]
        assert a.at == pytest.approx((x, (y0 + y1) / 2, (zb + zt) / 2)) and a.along == (1, 0, 0) and a.off == (0, 0, 1)
        assert a.host == "wago_holder" and a.kind == "tie saddle" and a.reach == pytest.approx(thick / 2)
        web = box(x - slot / 2 + 0.05, x + slot / 2 - 0.05, y0 + 0.05, y1 - 0.05, zb + 0.05, zt - 0.05)
        assert (holder & web).volume == pytest.approx(web.volume, rel=1e-3)        # the web is whole
        through = box(x - slot / 2 + 0.05, x + slot / 2 - 0.05, y1 + 0.05, y2 - 0.05, zb - 8.0, zt + 1.0)
        assert (holder & through).volume < 1e-3                                    # the slot goes right through
        under = box(x - slot / 2 + 0.05, x + slot / 2 - 0.05, y0 - 3.0, y1 - 0.05, zb - 6.0, zb - 2.2)
        assert (holder & under).volume < 1e-3                                      # the tie comes back up under the web
        room = box(x - slot / 2, x + slot / 2, y0 - 1.0, y2, zt + 0.05, zt + P.TIE_ROOM)
        assert [n for n, v in (trays | vit | prints).items() if (room & v).volume > 1e-3] == [], k
    # every lever opens: it swings out about its Wago's top edge, WAGO_LEVER_MOST long (a quarter disc over the Wago's
    # width), and that sweep is clear of the holder's shelf, of the tray and of everything in the bay
    assert y2 - (rear + h / 2) >= P.WAGO_LEVER_MOST
    for x, y in VC.wago_cells():
        s = 1 if y == rear else -1
        face = y + s * h / 2
        disc = Pos(x, face, top) * Cylinder(P.WAGO_LEVER_MOST, w, rotation=(0, 90, 0))
        sweep = disc & box(x - w / 2, x + w / 2, *sorted((face + s * 0.05, face + s * P.WAGO_LEVER_MOST)),
                           VC.WAGO_Z0 + C.WAGO_LIP_H + 0.1, top)
        assert sweep.volume == pytest.approx(math.pi / 4 * P.WAGO_LEVER_MOST ** 2 * w, rel=0.1)
        assert [n for n, v in (trays | vit | prints).items() if (sweep & v).volume > 1e-3] == [], (x, y)
    assert (sx0, sx1) == pytest.approx((ties[0] - slot / 2 - C.SHELF_END, ties[-1] + slot / 2 + C.SHELF_END))
    # the holder's way out: up, forward from under the lid screws' pads and the inlet saddle's pad, and up (so it
    # goes in the other way)
    way = [(0.0, 5.0), (0.0, 10.0), (-4.0, 10.0), (-8.5, 10.0), (-8.5, 30.0), (-8.5, 50.0), (-8.5, 80.0)]
    others = trays | {k: v for k, v in vit.items() if k not in ("wagos", "dc_inlet")}
    for dy, dz in way:
        moved = Pos(0.0, dy, dz) * holder
        assert [n for n, v in others.items() if _near(moved, v, 0.0) and (moved & v).volume > 1e-3] == [], (dy, dz)
    assert (Pos(0.0, 0.0, 50.0) * holder & trays["tray_rr"]).volume > 1.0         # straight up it would meet a pad
    hb = A.on_bed("wago_holder", holder).bounding_box()
    assert hb.size.Z <= 4 * min(hb.size.X, hb.size.Y)                             # it stands safely on the bed


# --- the outside cables' port pockets (requirement 64) -----------------------------------------
def _port_solids(p, largest: bool = True):
    """(its plug's overmold, its cable) of a port, the cable at its largest (or nominal) on the
    centre line ports() gives, its turn on the port's bend."""
    length, w, th = p.plug
    sx, sy, sz = p.socket
    stop = 0.0                                                            # the jack's mouth; a host plug's overmold enters
    if p.way < 0:                                                         # the plate up to its lip, or to the receptacle's
        board = next(b for b in map(VC.host_board, C.HOST_BOARDS) if VC.host_socket(b.port) == p.socket)   # mouth before it
        stop = P.WALL_PANEL - max(C.HOST_LIP, board.mouth[0])
    a, b = sorted((sx - p.way * stop, sx + p.way * length))
    plug = (Pos((a + b) / 2, sy, sz) * Cylinder(w / 2, b - a, rotation=(0, 90, 0)) if w == th
            else box(a, b, sy - w / 2, sy + w / 2, sz - th / 2, sz + th / 2))
    stock = ("brick" + H.LARGEST * largest) if p.clip == "RR-M1" else "usb"
    assert H.STOCK[stock].d == pytest.approx(p.d_max if largest else p.d)
    return plug, H.Section(stock, tuple(H.rounded(p.corners(), p.bend))).solid()


@pytest.mark.parametrize("name", ["24v", "ctrl", "prog"])
def test_each_outside_cable_lies_in_its_port_pocket_under_the_lid_at_its_real_length_and_6x(trays, vit, prints, plinth_rest,
                                                                                             name):
    """Requirement 64: the brick's lead and both host cables plug in inside the rear bays. The
    socket faces along X, so the plug (its overmold at its listed length) lies along the rear
    wall; the cable turns toward the rear wall on 6 x its largest diameter or wider, runs
    straight through its mouth saddle and leaves through its mouth. Plug and cable, at the
    largest and at nominal, miss the trays, everything in the bays, the prints, the lids and
    the rest of the plinth; nothing of them stands over the lids' ribs or outside the plinth
    but the cable leaving its mouth."""
    p = C.ports()[name]
    assert p.bend >= 6.0 * p.d_max - 1e-9 and p.d_max >= p.d
    assert p.plug[0] == {"24v": P.PLUG_24V_L, "ctrl": P.USB_C_PLUG[2], "prog": P.USB_MICROB_PLUG[2]}[name]
    sx, sy, sz = p.socket
    assert p.corners()[1] == pytest.approx((sx + p.way * (p.plug[0] + p.bend), sy, sz))
    assert sy + p.bend <= C.PORT_LINE + 1e-9                                       # straight from PORT_LINE out
    everything = trays | vit | prints | plinth_rest
    for largest in (True, False):
        plug, cable = _port_solids(p, largest)
        for what, solid in (("plug", plug), ("cable", cable)):
            hit = [k for k, v in everything.items() if _near(solid, v, 0.0) and (solid & v).volume > 1e-3]
            assert hit == [], (name, what, largest, hit)
        inside = cable & box(-P.PLINTH_HALF, P.PLINTH_HALF, -P.PLINTH_HALF, P.PLINTH_HALF, -100, 100)
        assert inside.bounding_box().max.Z < P.WALL_TOP - P.LID_RIB[1] - 1.0 and plug.bounding_box().max.Z < 33.0
    assert (VC.jack_mouth() if name == "24v" else VC.host_socket(name)) == pytest.approx(p.socket)


@pytest.mark.parametrize("name", ["24v", "ctrl", "prog"])
def test_each_outside_cable_is_tied_at_its_mouth_and_leaves_through_it(trays, prints, name):
    """A tug on the brick's lead or a host cable stops at a tie, not at its plug (USB-C does
    not lock). Its mouth saddle stands just inside the rear wall, its bar along Y and its far
    post on the wall, so the cable is straight through it and out; the cable at its largest
    lies on the bar level with its plug's axis. The brick lead's saddle is on the jack_block's
    floor, the host cables' on corbels off the rear wall. The brick lead's mouth is a notch
    open to the wall's top, which its lead drops into before the lid goes on; each host
    cable's is a window that its device plug threads through, its sill level with the bar:
    PROG's stands MOUTH_APART west of CTRL's, so neither's cable meets the other's corbel."""
    p = C.ports()[name]
    a = ANCHORS[p.clip]
    slot, h, gap, t = P.TIE_BRIDGE
    assert a.along == (0, 1, 0) and a.off == (0, 0, 1) and a.kind == "tie saddle"
    assert a.at[1] + slot / 2 + P.TIE_POST == pytest.approx(P.PLINTH_HALF - P.WALL_PANEL)   # its far post on the wall
    assert _hold(a, p.d_max) == pytest.approx((p.x, C.MOUTH_Y, p.socket[2]))
    assert C.MOUTH_Y - C.PORT_LINE == pytest.approx(P.TIE_CLEAR)
    host = prints[JB] if name == "24v" else trays["tray_rl"]
    assert a.host == (JB if name == "24v" else "tray_rl")
    bar, window, room = _saddle_boxes(a)
    assert (host & bar).volume == pytest.approx(bar.volume, rel=1e-3) and (host & window).volume < 1e-3
    assert (host & room).volume < 1e-3
    sill = p.socket[2] - p.d_max / 2
    assert sill == pytest.approx(a.at[2] + t / 2)                                 # the bar's top
    t_ = trays[p.tray]
    yw = (P.PLINTH_HALF - P.WALL_PANEL - 0.05, P.PLINTH_HALF + 0.05)                # through the wall ...
    yi = (P.PLINTH_HALF - P.WALL_PANEL + 0.05, P.PLINTH_HALF - 0.05)                # ... and inside it
    if name == "24v":
        w = p.d_max + 1.0
        notch = box(p.x - w / 2 + 0.05, p.x + w / 2 - 0.05, *yw, sill + 0.05, P.WALL_TOP + 1.0)
        assert (t_ & notch).volume < 1e-3                                          # open to the top: the lead drops in
        under = box(p.x - w / 2 + 0.05, p.x + w / 2 - 0.05, *yi, sill - 2.0, sill - 0.05)
        assert (t_ & under).volume == pytest.approx(under.volume, rel=1e-3)
    else:
        ow, oh = {"ctrl": P.USB_C_OPEN, "prog": P.USB_MICROB_OPEN}[name]
        plug_w, plug_t = {"ctrl": P.USB_C_PLUG[:2], "prog": P.USB_MICROB_PLUG[:2]}[name]
        assert ow > plug_w and oh > plug_t                                         # its device plug threads through
        win = box(p.x - ow / 2 + P.R_S, p.x + ow / 2 - P.R_S, *yw, sill + 0.05, sill + oh - 0.05)
        assert (t_ & win).volume < 1e-3
        above = box(p.x - ow / 2, p.x + ow / 2, *yi, sill + oh + 0.2, sill + oh + 0.6)
        assert (t_ & above).volume == pytest.approx(above.volume, rel=1e-3)          # closed above: a window
        assert p.x + ow / 2 < -(P.SEAM + P.WALL_PANEL) and p.x - ow / 2 > -(P.PLINTH_HALF - P.R_L)
    ctrl, prog = C.ports()["ctrl"], C.ports()["prog"]
    assert ctrl.x - prog.x == pytest.approx(C.MOUTH_APART) and C.MOUTH_APART >= h / 2 + 1.0 + prog.d_max / 2


def test_the_louvres_leave_the_rear_wall_whole_for_the_relays_and_the_fuses_saddles(trays):
    """Twelve slots, 3 x 28, low on the rear-right wall behind the Wagos, under the jack_block's
    plate and its screws (the bay holds about 2 W: the same open area as before). They stop
    short of RR-N3 and RR-N2, which stand on whole wall beside K1's rear end and west of the
    fuses, and of the brick lead's mouth. The bundle on each has its room: N3 stands west of
    K1, and K1's end stops short of N2's room."""
    lx0, lx1, lz0, lz1, lw, lp = P.LOUVRE
    n = round((lx1 - lx0) / lp) + 1
    assert n == 12 and n * lw * (lz1 - lz0) >= 1000.0
    assert lz1 < C.jack_block_box()[4] - 3.0                                       # under the jack_block's plate
    p = C.ports()["24v"]
    assert lx1 + lw < p.x - p.d_max / 2 - 1.0
    hi = P.PLINTH_HALF - P.WALL_PANEL
    half = P.TIE_BRIDGE[0] / 2 + P.TIE_POST
    assert STATIONS["RR-N3"].at[0] + half < P.K1_X0
    k1_end = P.DIN_RAIL[2] + P.K1_SIZE[1] / 2
    assert STATIONS["RR-N2"].at[1] - P.TIE_BRIDGE[3] / 2 - P.TIE_ROOM >= k1_end
    for name in ("RR-N3", "RR-N2"):
        a = STATIONS[name]
        assert a.at[0] - half >= lx1 + lw
        behind = box(a.at[0] - half, a.at[0] + half, hi + 0.1, P.PLINTH_HALF - 0.1, a.at[2] - 8.0, a.at[2] + 1.5)
        assert (trays["tray_rr"] & behind).volume == pytest.approx(behind.volume, rel=1e-3)
    for k in range(n):
        slot = box(lx0 + k * lp + 0.1, lx0 + k * lp + lw - 0.1, hi + 0.1, P.PLINTH_HALF - 0.1, lz0 + 0.5, lz1 - 0.5)
        assert (trays["tray_rr"] & slot).volume < 1e-3


def test_the_carriers_tie_windows_hold_its_leads_along_an_edge(trays, vit, prints):
    """A cable lying on a plate is tied through the same 6 x 4 window, cut TIE_WEB in from the
    edge it lies along: the web is the bar. CAR-1 stands in a tab over the top edge, behind
    the 12 V module's last pin and a forming bend above the pins' tips, so a wire along the
    edge turns down onto its pin. Behind it the plate stands free of the wall, so a tie
    closes."""
    car = prints["rl_carrier"]
    slot, _, gap, _ = P.TIE_BRIDGE
    xb, xf = VC.CARRIER_BACK_X, VC.CARRIER_X
    win = C.carrier_windows()
    assert set(win) == {"CAR-1"}
    for name, (y0, y1, z0, z1) in win.items():
        a = ANCHORS[name]
        at, along = a.at, a.along
        assert a.kind == "tie saddle" and sorted((round(y1 - y0, 6), round(z1 - z0, 6))) == [gap, slot]
        assert a.host == "rl_carrier" and a.off == (1, 0, 0) and a.reach == pytest.approx(P.RL_CARRIER_T / 2)
        assert (car & box(xb - 0.1, xf + 0.1, y0 + 0.05, y1 - 0.05, z0 + 0.05, z1 - 0.05)).volume < 1e-3
        k = C._axis(along)                                                        # 1: cable along Y; 2: along Z
        half = {1: (slot / 2, P.TIE_WEB / 2), 2: (P.TIE_WEB / 2, slot / 2)}[k]
        web = box(xb, xf, at[1] - half[0] + 0.05, at[1] + half[0] - 0.05, at[2] - half[1] + 0.05, at[2] + half[1] - 0.05)
        assert (car & web).volume == pytest.approx(web.volume, rel=1e-3)          # the web is whole ...
        for side in (-1, 1):                                                      # ... between the window and free air
            dy, dz = ((0.0, side * (P.TIE_WEB + 1.0) / 2) if k == 1 else (side * (P.TIE_WEB + 1.0) / 2, 0.0))
            beside = box(xb - 0.1, xf + 0.1, at[1] + dy - (half[0] if k == 1 else 0.4), at[1] + dy + (half[0] if k == 1 else 0.4),
                         at[2] + dz - (0.4 if k == 1 else half[1]), at[2] + dz + (0.4 if k == 1 else half[1]))
            assert (car & beside).volume < 1e-3, (name, side)
        lo_y, hi_y = min(y0, at[1] - half[0]) - 1.0, max(y1, at[1] + half[0]) + 1.0
        lo_z, hi_z = min(z0, at[2] - half[1]) - 1.0, max(z1, at[2] + half[1]) + 1.0
        behind = box(VC.CARRIER_WALL_X + 0.1, xb - 0.1, lo_y, hi_y, lo_z, hi_z)
        assert (trays["tray_rl"] & behind).volume < 1e-3                          # the tie passes behind the plate
        room = box(xf + 0.05, xf + P.TIE_ROOM, at[1] - half[0], at[1] + half[0], at[2] - half[1], at[2] + half[1])
        assert [n for n, v in (trays | vit | prints).items() if (room & v).volume > 1e-3] == [], name
    r = C._module_rects()
    ty0, ty1, tz0, tz1 = C.carrier_tab()
    tips = max(v.bounding_box().max.Z for k, v in vit.items() if k.startswith("dcdc"))
    last_pin = max(VC.dcdc_pin_y(P.RL_DCDC_12V_YZ[0]).values())
    assert win["CAR-1"][0] > last_pin + F34 and (ty0 + ty1) / 2 == pytest.approx(ANCHORS["CAR-1"].at[1])
    assert tz0 == pytest.approx(P.RL_CARRIER_YZ[3]) and tz1 - tz0 == pytest.approx(P.RL_CARRIER_TAB[1])
    assert ty1 - ty0 == pytest.approx(P.RL_CARRIER_TAB[0]) and ty1 <= P.RL_CARRIER_YZ[1] - P.R_M
    assert ANCHORS["CAR-1"].at[2] - tips >= F34 + D34 / 2                         # a forming bend above the pins' tips
    assert ty0 <= win["CAR-1"][0] - P.TIE_WEB and ty1 >= win["CAR-1"][1] + P.TIE_WEB
    tab = box(xb, xf, ty0 + 1.1, ty1 - 1.1, tz0, tz1 - 1.1) - box(xb - 1, xf + 1, *win["CAR-1"])
    assert (car & tab).volume == pytest.approx(tab.volume, rel=1e-3)


def test_harness_anchors_gives_every_station_its_place_its_bar_and_the_side_the_cable_lies_on():
    """The interface the harness runs and their tests read: name -> Anchor(at, along, off,
    reach, host, kind): where the bar or web is, the way the cable runs through it, the side
    it lies on and how far the bar's face is, the part it is on and what holds it. A cable
    of diameter d lies with its centre at at + off * (reach + d / 2); where reach is 0 (the
    resistor's arch) the held thing's surface touches `at`. None is on a lid or a cover
    (requirement 65): the saddles are part of the trays and of the jack_block, the windows
    part of the carrier and of the Wago holder. No station is left that no cable needs: the
    hooks outside and the inlet's pad are gone."""
    h = C.harness_anchors()
    windows = {"CAR-1", "WAG-1", "WAG-2", "WAG-3"}
    assert set(h) == set(STATIONS) | windows | {"RR-M1", "RR-R"}
    assert not {"HK-24", "HK-CTRL", "HK-PROG", "RR-N1"} & set(h)
    assert not {"RL-F1", "RL-F2", "RL-F3", "RL-P1", "RR-F4", "RR-F5", "RR-F7", "CAR-2", "CAR-3", "CAR-4"} & set(h)
    kinds = {}
    for name, a in h.items():
        assert len(a.at) == 3, name
        assert sorted(abs(c) for c in a.along) == [0, 0, 1] and sorted(abs(c) for c in a.off) == [0, 0, 1], name
        assert sum(x * y for x, y in zip(a.along, a.off)) == 0, name                # the cable lies beside the bar
        kinds.setdefault(a.kind, set()).add(name)
        assert a.host in set(TRAY_OF.values()) | {"rl_carrier", "wago_holder", JB}, name
        assert a.reach >= 0.0 and (a.reach > 0.0) == (a.kind == "tie saddle"), name      # a bar's or a web's half thickness
    assert set(kinds) == {"tie arch", "tie saddle"}
    assert kinds["tie arch"] == {"RR-R"} and kinds["tie saddle"] == set(STATIONS) | windows | {"RR-M1"}
    assert h["RR-M1"].host == JB
    assert h == C.harness_anchors(None)
    assert _hold(h["RR-R"], P.R_INRUSH[1]) == pytest.approx(P.R_INRUSH_XYZ)        # the resistor, lying over its arch
    assert h["RR-R"].at[2] > FLOOR_TOP + P.TIE_ARCH[2]
    assert isinstance(h["RR-F1"], type(parts.plinth.harness_anchors()["RL-Q"]))    # one record for every tray station
    assert {a.host for n, a in h.items() if n.startswith("CAR-")} == {"rl_carrier"}
    assert not [n for n in C.PRINT_UP if n.startswith("lid")] and {"rl_carrier", "wago_holder", JB} <= set(C.PRINT_UP)


# --- controls (spec 7, 15) ---------------------------------------------------------------------
def test_the_estop_legend_is_20_mm_from_the_navkey_cut_out_and_the_estop_100_mm_from_the_load_line():
    gap = abs(P.ESTOP_X - P.NAVKEY_X) - P.ESTOP_LEGEND_D / 2 - P.NAVKEY_CUT_D / 2
    assert gap >= 20.0
    assert abs(P.ESTOP_X - P.LOAD_X) >= 100.0


def test_nothing_but_the_plinth_edge_lies_within_20_mm_of_the_legend(vit):
    zone = VC.on_bevel(P.ESTOP_X, VC.lcyl(P.ESTOP_LEGEND_D + 40.0, 0.0, 60.0))   # the zone in front of the panel
    near = [k for k, v in vit.items() if k not in ("estop", "estop_legend", "estop_block") and (zone & v).volume > 1e-3]
    assert near == []
    assert P.PLINTH_HALF - (P.ESTOP_X + P.ESTOP_LEGEND_D / 2) < 20.0     # the plinth edge is the only thing that near


def test_the_estop_legend_fits_its_slant_clear_of_the_edges_whatever_its_thickness_and_bore():
    """Schneider gives the ZBY9101's 60 mm and neither its thickness nor its bore. Nothing
    waits on either: at both ends of ESTOP_LEGEND_T_RANGE the wall and the legend together are
    inside the XB5's clamping range, and at both ends of ESTOP_LEGEND_BORE_RANGE the legend
    passes the head's neck or lies wholly on the bevel face round the hole."""
    r = P.ESTOP_LEGEND_D / 2
    slant = math.hypot(P.BEVEL_P1[0] - P.BEVEL_P0[0], P.BEVEL_P1[1] - P.BEVEL_P0[1])
    assert slant / 2 - r >= P.C_EDGE                                      # clear of the bevel's edges and chamfers
    assert P.ESTOP_X + r <= P.PLINTH_HALF - 1.0
    t0, t1 = P.ESTOP_LEGEND_T_RANGE
    b0, b1 = P.ESTOP_LEGEND_BORE_RANGE
    assert t0 <= P.ESTOP_LEGEND_T <= t1 and b0 <= P.ESTOP_LEGEND_BORE <= b1
    lo, hi = P.XB5_PANEL
    for t in (t0, P.ESTOP_LEGEND_T, t1):
        assert lo <= P.WALL_PANEL + t <= hi, t                           # Schneider's 1 to 6
        for bore_d in (b0, P.ESTOP_LEGEND_BORE, b1):
            legend = VC.estop_legend_local(t, bore_d)
            assert legend.volume == pytest.approx(math.pi / 4 * (P.ESTOP_LEGEND_D ** 2 - bore_d ** 2) * t, rel=1e-3)
    assert b0 >= 22.0 and b1 < P.ESTOP_LEGEND_D - 20.0


def test_the_yellow_legend_is_bought_and_the_only_yellow_part():
    """Schneider ZBY9101: no printed ring, so no yellow spool and no special print."""
    assert parts.KIND["estop_legend"] == "yellow"
    assert [k for k, v in parts.KIND.items() if v == "yellow"] == ["estop_legend"]
    assert "estop_legend" not in parts.PRINT_UP and "estop_ring" not in parts.PRINT_UP
    assert "estop_legend" not in C.print_parts(None)
    assert "ZBY9101" in VC.estop_legend_local.__doc__


def test_the_estop_is_1_no_1_nc_and_only_its_head_is_red():
    """The NC is in K1's coil chain; the NO is the firmware's E-stop sense (it rests open, as
    J13's input expects). The red part is the head; the contact blocks behind the panel are dark."""
    assert "XB5AS8445" in VC.estop_local.__doc__ and "1 NO + 1 NC" in VC.estop_local.__doc__
    assert C.KIND["estop"] == "red" and C.KIND["estop_block"] == "dark"
    assert [k for k, v in parts.KIND.items() if v == "red" and k in C.KIND] == ["estop"]
    behind = VC.on_bevel(P.ESTOP_X, VC.lbox(-60, 60, -60, 60, -80.0, -P.WALL_PANEL - 0.01))
    assert (VC.estop() & behind).volume < 1e-3
    assert (VC.estop_block() & behind).volume == pytest.approx(VC.estop_block().volume, rel=1e-3)


def test_only_the_resets_head_is_blue_and_the_navkey_is_dark():
    """Like the E-stop: the blue part is the head on the panel; the fixing base and its contact
    block behind the panel are a separate dark part, so the bay shows a black block."""
    assert C.KIND["reset_button"] == "blue" and C.KIND["reset_block"] == "dark" and C.KIND["navkey"] == "dark"
    assert [k for k, v in parts.KIND.items() if v == "blue"] == ["reset_button"]
    behind = VC.on_bevel(P.RESET_X, VC.lbox(-60, 60, -60, 60, -80.0, -P.WALL_PANEL - 0.01))
    assert (VC.reset_button() & behind).volume < 1e-3
    assert (VC.reset_block() & behind).volume == pytest.approx(VC.reset_block().volume, rel=1e-3)
    assert (VC.reset_button() & VC.reset_block()).volume < 1e-6
    assert VC.reset_button().bounding_box().max.Z > P.CTRL_YZ[1]             # the head stands out of the bevel
    assert P.RESET_BEHIND == P.ESTOP_BEHIND                                 # the E-stop's two blocks stand side by side


def test_the_controls_are_drawn_from_their_makers_sheets_and_their_saddles_follow():
    """Schneider XB5AS8445 / XB5AA61 (Schneider's sheets): 46 mm behind
    the panel face, the base 30 x 43, the mushroom 39.5 over the legend. E-Switch RA1113112R
    (Wurth 471001264143 the second maker): bezel 21 x 15 x 2 over the 19.4 x 13.1 cut-out, body
    18.5 x 12.9 x 19.5, its cores leaving the receptacles on its tabs ROCKER_LEADS behind the
    face. The contact blocks' floor saddles stand TIE_BESIDE behind the blocks' ends."""
    assert P.ESTOP_BEHIND == P.RESET_BEHIND == 46.0 and P.XB5_BODY == (30.0, 43.0)
    assert P.ESTOP_HEAD == (40.0, 39.5 + P.ESTOP_LEGEND_T)
    assert (P.ROCKER_BEZEL, P.ROCKER_BODY, P.ROCKER_LEADS) == ((21.0, 15.0, 2.0), (18.5, 12.9, 19.5), 30.0)
    assert P.ROCKER_BEZEL[0] > P.ROCKER_CUT[0] and P.ROCKER_BEZEL[1] > P.ROCKER_CUT[1] > P.ROCKER_BODY[1]
    for name in ("FR-F1", "FL-F1"):
        assert STATIONS[name].at[1] == pytest.approx(-96.77, abs=0.01)
    turn = P.LEAD_FORM[0.75] + 0.1
    tabs = VC.bevel_point(P.ROCKER_X, 0.0, 0.0, -P.ROCKER_LEADS - turn)
    assert STATIONS["FL-W1"].at[2] == pytest.approx(tabs[2])


def test_a_37_mm_tie_passes_every_tie_arch(trays):
    """The arches' tunnels take a Panduit PLT3I (3.5 to 3.7 mm wide, about 1.3 thick) with
    0.4 mm a side: the four under the TB6600 and the one under the inrush resistor."""
    tw, th = P.TIE_TUNNEL
    assert tw - 3.7 >= 0.8 - 1e-9 and th >= 1.3 + 1.0
    t = trays["tray_rr"]
    ay = P.TIE_ARCH[1]
    for x, y in C.tb6600_arches() + [P.R_INRUSH_XYZ[:2]]:
        strap = box(x - 1.85, x + 1.85, y - ay / 2 - 1.0, y + ay / 2 + 1.0, FLOOR_TOP + 0.3, FLOOR_TOP + 1.6)
        assert (t & strap).volume < 1e-3, (x, y)


BEVEL_BORES = [("tray_fl", P.RESET_X, 0.0, 0.0, P.RESET_CUT_D, -P.WALL_PANEL), ("tray_fr", P.ESTOP_X, 0.0, 0.0, P.ESTOP_CUT_D, -P.WALL_PANEL),
               ("tray_fr", P.NAVKEY_X, 0.0, 0.0, P.NAVKEY_CUT_D, -P.WALL_PANEL)] + \
              [("tray_fr", P.NAVKEY_X, hu, hv, P.CLR["M2"], -P.WALL_PANEL - P.NAVKEY_BOSS[1]) for hu, hv in VC.navkey_holes()]


def _at(tray, x: float, u: float, v: float, w: float) -> bool:
    """Is the tray solid at this point of the bevel frame at control x?"""
    return tray.is_inside(VC.bevel_point(x, u, v, w))


def test_a_bore_through_the_bevel_has_flanks_and_a_flat_roof(trays):
    """bevel_bore. The bevel's inner face and a bore's crown both lean 45 degrees, so the lip
    between them starts on air: a round lip closes like an arch, each layer reaching further
    than the last. Roofed, each flank's lip steps sqrt(2 tan2 + 1) layers a layer, under the
    sqrt 2 of a square corner of two 45 degree slopes, and the roof's lip is one straight
    bridge inside the printer's 25 mm. The bore still passes its whole circle, and the roof's
    corners stay under what covers them: the RESET's bezel, the E-stop's legend, the trim ring."""
    lean = math.radians(C.BEVEL_ROOF)
    assert math.sqrt(2 * math.tan(lean) ** 2 + 1) <= math.sqrt(2.0) - 0.1
    assert P.NAVKEY_CUT_D / 2 + C.BEVEL_EASE <= P.NAVKEY_PCB[1] / 2 - 2.0       # the roof's corners are no higher than its flat
    for name, x, cu, cv, d, w_in in BEVEL_BORES:
        t, r, half = trays[name], d / 2, C.roof_half(d)
        assert 2 * half <= TF.BRIDGE_MAX and half == pytest.approx(r / math.sqrt(3.0))
        w = w_in + 0.1                                                           # just inside the lip
        for k in range(24):                                                      # the circle is clear ...
            a = 2 * math.pi * k / 24
            assert not _at(t, x, cu + (r - 0.05) * math.cos(a), cv + (r - 0.05) * math.sin(a), w), (name, x, cu, cv, k)
        for u in (-half + 0.05, 0.0, half - 0.05):                               # ... and so is all under the flat roof
            assert not _at(t, x, cu + u, cv + r - 0.05, w) and _at(t, x, cu + u, cv + r + 0.05, w), (name, x, cu, cv, u)
        tu, tv = r * math.cos(lean), r * math.sin(lean)                         # each flank: the tangent where the circle leans BEVEL_ROOF
        for sgn in (-1, 1):
            mu, mv = sgn * (tu + half) / 2, (tv + r) / 2                         # the flank's middle
            nu, nv = sgn * math.cos(lean), math.sin(lean)
            assert not _at(t, x, cu + mu - 0.05 * nu, cv + mv - 0.05 * nv, w), (name, x, cu, cv, sgn)
            assert _at(t, x, cu + mu + 0.05 * nu, cv + mv + 0.05 * nv, w), (name, x, cu, cv, sgn)


def _bevel_coupon(x: float, cut):
    """A strip of the front-left tray's envelope round control x, with `cut` through its bevel, on the bed."""
    strip = _standin(-1, -1) & box(x - 20.0, x + 20.0, -P.PLINTH_HALF, -P.PLINTH_HALF + 60.0, P.FLOOR_Z0, P.DECK_Z)
    return Pos(-x, P.PLINTH_HALF - 30.0, -P.FLOOR_Z0) * (strip - cut)


def test_the_print_check_passes_a_roofed_bore_in_the_bevel_and_fails_a_round_one():
    """The XB5 hole as it is cut (roofed, its mouth eased, its notch through the wall and down
    the slant) leaves the print check nothing to answer for. The same hole round and with its
    notch up the slant hangs at the inner lip, which stands. Its lower lip on the bevel face
    is a crescent under two lines wide over many layers: the check lists it, and names it the
    end of the bevel's own slope (two faces that both look up, each layer lying on a wider
    one)."""
    x = P.RESET_X
    assert TF.printrules.standing(_bevel_coupon(x, C._xb5_hole(x))) == []
    key_r = P.ESTOP_KEY_FLAT - P.ESTOP_CUT_D / 2
    round_ = VC.on_bevel(x, VC.lcyl(P.RESET_CUT_D, -P.WALL_PANEL - 0.5, 0.5)
                         + VC.lbox(-P.ESTOP_KEY_W / 2, P.ESTOP_KEY_W / 2, 0.0, key_r, -P.WALL_PANEL - 0.5, 0.5))
    stands, named = TF.printrules.judge("coupon", TF.printrules.check_shape(_bevel_coupon(x, round_)))
    assert [f for f in stands if f["kind"] == "layer" and f["severity"] == "fail"] != []
    assert {rule for f, rule in named if f["kind"] == "thin_wall" and f["layers"] > 3} == {"SLOPE_FEATHER"}


def test_a_roofed_xb5_hole_with_its_notch_up_the_slant_would_hang():
    """Why the notch points down. Through the wall and up the slant it parts the roof's lip
    in two, each half a line held at one end: the print check fails it. Down the slant the
    same notch opens the bore's floor."""
    x = P.RESET_X
    key_r = P.ESTOP_KEY_FLAT - P.ESTOP_CUT_D / 2
    up = VC.on_bevel(x, C.bevel_bore(P.RESET_CUT_D, -P.WALL_PANEL - 0.5, 0.5, ease=C.BEVEL_EASE)
                     + VC.lbox(-P.ESTOP_KEY_W / 2, P.ESTOP_KEY_W / 2, 0.0, key_r, -P.WALL_PANEL - 0.5, 0.5))
    stands = TF.printrules.standing(_bevel_coupon(x, up))
    assert [f for f in stands if f["kind"] == "layer" and f["severity"] == "fail"] != []


def test_each_xb5_hole_is_schneiders_cut_out_with_its_notch_through_the_wall_down_the_slant(trays):
    """Schneider's panel cut-out: a 22.5 hole and an anti-rotation notch 3.2 wide, right
    through the panel, its bottom 24.1 from the hole's far side. The lug's own length is not
    published and no longer matters: the notch is open from the bevel face to the bay. It
    points down the slant (the head goes in lug down), where its sides are upright and its
    end looks up as printed. Its lip on the bevel face is eased to a level land."""
    assert (P.ESTOP_CUT_D, P.RESET_CUT_D, P.ESTOP_KEY_W, P.ESTOP_KEY_FLAT) == (22.5, 22.5, 3.2, 24.1)
    assert 22.3 <= P.ESTOP_CUT_D <= 22.7 and 3.2 <= P.ESTOP_KEY_W <= 3.4 and 24.1 <= P.ESTOP_KEY_FLAT <= 24.5
    key_r = P.ESTOP_KEY_FLAT - P.ESTOP_CUT_D / 2
    hw = P.ESTOP_KEY_W / 2
    for name, x in (("tray_fl", P.RESET_X), ("tray_fr", P.ESTOP_X)):
        t = trays[name]
        notch = VC.on_bevel(x, VC.lbox(-hw + 0.02, hw - 0.02, -key_r + 0.02, -P.ESTOP_CUT_D / 2 + 0.5, -P.WALL_PANEL - 0.3, 0.3))
        assert (t & notch).volume < 1e-6, name                                   # open all the way through
        for w in (-P.WALL_PANEL + 0.05, -P.WALL_PANEL / 2, -C.BEVEL_EASE - 0.05):
            assert _at(t, x, 0.0, -key_r - 0.05, w), (name, w)                   # its end, Schneider's 24.1
            for su in (-1, 1):                                                   # ... and its sides, 3.2 apart
                assert _at(t, x, su * (hw + 0.05), -key_r + 0.3, w) and not _at(t, x, su * (hw - 0.05), -key_r + 0.3, w), (name, w)
        assert not _at(t, x, 0.0, -key_r - C.BEVEL_EASE + 0.1, -0.05) and _at(t, x, 0.0, -key_r - C.BEVEL_EASE - 0.1, -0.05), name
        for u in (-hw + 0.3, 0.0, hw - 0.3):                                     # nothing of a notch up the slant
            assert _at(t, x, u, P.ESTOP_CUT_D / 2 + 0.05, -P.WALL_PANEL / 2), (name, u)


def test_each_xb5_hole_reads_round_under_what_is_clamped_on_it():
    """A hole's flat roof and its notch reach xb5_outline_r from its centre on the bevel face.
    The RESET's bezel is Schneider's 28.5: it covers that with a seat to spare. The E-stop's
    collar is not published and nothing rests on it: the dia-60 legend is clamped under the
    collar, so the collar covers the legend's bore whatever that is, and the legend covers
    the hole's corners and its notch from that bore out."""
    reach = C.xb5_outline_r()
    assert reach == pytest.approx(13.57, abs=0.01)
    assert P.XB5_BEZEL_D == 28.5 and P.XB5_BEZEL_D / 2 - reach >= 0.6
    assert P.ESTOP_LEGEND_D / 2 - reach >= 15.0
    grow = (P.ESTOP_CUT_D / 2 + C.BEVEL_EASE) / (P.ESTOP_CUT_D / 2)
    mouth = extrude(Plane.XY.offset(0.0) * Polygon(*[(grow * u, grow * v) for u, v in _roof_outline(P.ESTOP_CUT_D)], align=None),
                    amount=0.05)
    mouth = mouth + VC.lbox(-P.ESTOP_KEY_W / 2, P.ESTOP_KEY_W / 2, -(P.ESTOP_KEY_FLAT - P.ESTOP_CUT_D / 2) - C.BEVEL_EASE, 0.0, 0.0, 0.05)
    assert (mouth - VC.lcyl(P.XB5_BEZEL_D, -1.0, 1.0)).volume < 1e-9             # all of it under the RESET's bezel
    for bore_d in P.ESTOP_LEGEND_BORE_RANGE:                                     # ... and under the legend and what clamps it
        cover = VC.estop_legend_local(1.0, bore_d) + VC.lcyl(bore_d, 0.0, 1.0)   # the collar is at least the bore it clamps
        assert (mouth - Pos(0.0, 0.0, -0.5) * cover).volume < 1e-9, bore_d


def test_each_front_bay_takes_an_xb5_from_one_row_of_blocks_to_the_deepest_22_mm_unit(trays, vit):
    """Schneider's sheets: 43 behind the panel's rear face with one row of contact blocks,
    the collar 30 wide and 43 high at most. The bays take any 22 mm unit of that body up to
    XB5_BEHIND_MAX deep: built at both ends against the tray, its lid and everything else in
    the bay. (A second row of Schneider blocks, 23.6 more, does not fit.)"""
    assert (P.XB5_BEHIND, P.XB5_BODY) == (43.0, (30.0, 43.0)) and P.XB5_BEHIND_MAX >= P.XB5_BEHIND + 10.0
    assert P.ESTOP_BEHIND == P.RESET_BEHIND == P.WALL_PANEL + P.XB5_BEHIND
    assert P.XB5_BEHIND + 23.6 > P.XB5_BEHIND_MAX
    for q, x, own in (("fl", P.RESET_X, ("reset_block", "reset_button")), ("fr", P.ESTOP_X, ("estop_block", "estop", "estop_legend"))):
        world = {f"tray_{q}": trays[f"tray_{q}"], f"lid_{q}": PL.lid(*PL.QUADS[q])} | {k: v for k, v in vit.items() if k not in own}
        for behind in (P.XB5_BEHIND, P.XB5_BEHIND_MAX):
            body = VC.on_bevel(x, VC.xb5_block_local(behind))
            assert body.bounding_box().min.Z >= FLOOR_TOP + 5.0, (q, behind)     # its cores turn off its end above the floor
            assert A.clashes({"xb5": body}, world) == [], (q, behind)
        assert A.clashes({"xb5": VC.on_bevel(x, VC.xb5_block_local(P.XB5_BEHIND + 23.6))}, world) != [], q


def test_the_reset_arrows_head_is_cut_into_the_bevel_face(trays):
    """The arrowhead is a mark like the ring it ends: open to the face and DEBOSS deep, with
    whole wall behind it. Its inner barb stops at the stroke's inner edge, so the face inside
    the ring runs on under the head: a barb inside the ring would leave that face a land that
    narrows to nothing under the ring's top."""
    v = P.XB5_BEZEL_D / 2 + 2.0 + P.LABEL_CAP_H / 2 + (P.LABEL_CAP_H - C.STROKE) / 2    # the head's middle line
    t = trays["tray_fl"]
    for u in (0.2, 0.7):
        assert not _at(t, P.RESET_X, u, v, -0.05) and not _at(t, P.RESET_X, u, v, -C.DEBOSS + 0.05)
        assert _at(t, P.RESET_X, u, v, -C.DEBOSS - 0.05) and _at(t, P.RESET_X, u, v, -P.WALL_PANEL + 0.05)
    inner = v - C.STROKE / 2                                                            # the ring's inner edge, at its top
    assert not _at(t, P.RESET_X, 0.1, inner + 0.1, -0.05) and not _at(t, P.RESET_X, 0.1, v + 0.8, -0.05)
    for u in (-0.3, 0.1, 0.5):
        assert _at(t, P.RESET_X, u, inner - 0.1, -0.05), u                              # the face, from inside the ring to under the head


def test_the_reset_arrows_head_ends_square_so_its_two_sides_share_no_layer(trays):
    """The head's upper side faces down; its lower side's lip on the bevel face is the last
    layers of a slope. At a sharp point the two meet in one layer, and the lip there is a thin
    wall with a hanging side. Cut square one line wide, the end stands over a layer tall up the
    45 degree bevel, so each layer of it has one side or the other."""
    assert C.ARROW_END * math.sqrt(0.5) > TF.printrules.PC.LAYER and C.ARROW_END >= TF.printrules.PC.LINE_W
    v = P.XB5_BEZEL_D / 2 + 2.0 + P.LABEL_CAP_H / 2 + (P.LABEL_CAP_H - C.STROKE) / 2    # the head's middle line
    t = trays["tray_fl"]
    for dv in (-C.ARROW_END / 2 + 0.05, C.ARROW_END / 2 - 0.05):                        # the end's two corners are cut ...
        assert not _at(t, P.RESET_X, C.ARROW_LEN - 0.05, v + dv, -0.05), dv
        assert _at(t, P.RESET_X, C.ARROW_LEN + 0.05, v + dv, -0.05), dv                 # ... and the face goes on past it
    for dv in (-C.ARROW_END / 2 - 0.05, C.ARROW_END / 2 + 0.05):
        assert _at(t, P.RESET_X, C.ARROW_LEN - 0.02, v + dv, -0.05), dv                 # no wider than that


# --- clearances (spec 15) ---------------------------------------------------------------------------
def test_the_p2_module_stays_15_mm_under_the_lid_and_k1_3_mm():
    assert VC.p2_top() + 15.0 <= P.WALL_TOP
    assert VC.k1_relay().bounding_box().max.Z + 3.0 <= P.WALL_TOP + 1e-6


def test_the_jacks_pocket_takes_the_bricks_plug_up_to_the_longest_and_the_fattest(trays, vit, prints):
    """Mean Well dimensions the brick's plug, not its overmold. One PLUG_24V_MOST long and
    thick lies from the jack along the rear wall clear of everything in the bay, and its lead
    still turns to the same mouth on 4 x its largest diameter. A shorter one leaves the lead
    a longer straight."""
    p = C.ports()["24v"]
    length, d = P.PLUG_24V_MOST
    assert length >= p.plug[0] + 10.0 and d >= p.plug[1] + 4.0
    mx, my, mz = p.socket
    plug = Pos((mx + (mx + length)) / 2, my, mz) * Cylinder(d / 2, length, rotation=(0, 90, 0))
    world = trays | vit | prints | {"lid_rr": PL.lid(1, 1)}
    assert [k for k, v in world.items() if (plug & v).volume > 1e-3] == []
    assert p.x - (mx + length) >= 4.0 * p.d_max - 1e-9                           # the turn it leaves


def test_the_edge_and_its_p2_card_are_held_whatever_the_boards_thickness_and_the_cards(trays, vit, prints):
    """A board house builds the Edge 1.6 thick unless its file's stack-up is ordered (4.6). It
    lies on its bosses by its underside either way, and each M3 x 10 from its top face runs
    right through its nut and ends inside the floor at both. Parallax draws the P2 card's
    outline, not its thickness or its seat's height: no printed part stands within P2_ROOM
    of the drawn card's faces, or over it, with the board at either thickness."""
    lo, hi = P.EDGE_PCB_T_RANGE
    assert hi == P.EDGE_PCB_T and VC.EDGE_TOP == pytest.approx(VC.EDGE_Z0 + hi)
    bosses = [f for f in trays["tray_rl"].fasteners if f.length == P.EDGE_SCREW_L and f.dir == (0, 0, -1)]
    assert len(bosses) == 4 and all(f.head[2] == pytest.approx(VC.EDGE_TOP) for f in bosses)
    for t in (lo, hi):
        tip = VC.EDGE_Z0 + t - P.EDGE_SCREW_L
        assert P.FLOOR_Z0 + 1.0 <= tip <= C.SIDE_SLOT_Z[1] - P.NUT_H["M3"], t
    side, over = P.P2_ROOM
    bb = vit["p2_module"].bounding_box()
    assert (bb.size.X, bb.size.Y) == pytest.approx((P.P2_CARD[0], P.P2_CARD[1]))
    room = box(bb.min.X - side, bb.max.X + side, bb.min.Y, bb.max.Y, bb.min.Z + 0.05, bb.max.Z + (hi - lo) + over)
    assert [k for k, v in (trays | prints).items() if (room & v).volume > 1e-3] == []
    assert bb.max.Z + (hi - lo) + over <= P.WALL_TOP
    assert P.LID_RIB_REAR_RL_X - abs(bb.min.X) >= side


FRONT = ("estop", "estop_block", "estop_legend", "reset_button", "reset_block", "rocker", "navkey", "navkey_washers",
         "navkey_mask", "navkey_ring")


def test_no_bare_board_shows_from_outside(trays, vit, prints):
    """Requirement 50. Every part drawn as a bare board (kind 'pcb') lies wholly inside the
    rear-left bay, under its lid, and that bay's only openings are the two host cables' mouths
    (no board in sight through either) and its cable notches (under the lid). Each board's
    window in the usb_block's plate shows its socket and, over it, a slit of the PCB's edge
    no higher than the band the socket's axis is allowed. The NavKey's board is
    behind the bevel wall, and the clearance round its dial in the cut-out shows the printed
    mask that lies on the board's face, not the board."""
    lo, hi = P.SEAM + P.WALL_PANEL, P.PLINTH_HALF - P.WALL_PANEL
    boards = [k for k, kind in C.KIND.items() if kind == "pcb"]
    assert set(boards) == {"edge_board", "p2_module", "prop_plug", "ctrl_adapter"}
    for k in boards:
        bb = vit[k].bounding_box()
        assert lo <= bb.min.Y and bb.max.Y <= hi and -hi <= bb.min.X and bb.max.X <= -lo and bb.max.Z < P.WALL_TOP, k
    # the RL tray's outer walls are whole but for the two mouths
    rl = trays["tray_rl"]
    z0, z1 = FLOOR_TOP + 2.0, P.WALL_TOP - P.NOTCH[1] - 1.0                     # under the notches and the chamfer
    rear = box(-(hi - P.R_L), -lo - 1.0, hi + 0.5, P.PLINTH_HALF - 0.8, z0, z1)
    side = box(-(P.PLINTH_HALF - 0.8), -(hi + 0.5), lo + 1.0, hi - P.R_L, z0, z1)
    opened = (rear - rl).volume + (side - rl).volume
    mouths = sum(ow * oh * 1.7 for ow, oh in (P.USB_MICROB_OPEN, P.USB_C_OPEN))
    screws = 2 * math.pi / 4 * P.CLR["M3"] ** 2 * 1.7
    assert opened <= mouths + screws + 2.0                                      # (the lid screws' bores are above z1)
    for port, (ow, oh) in (("ctrl", P.USB_C_OPEN), ("prog", P.USB_MICROB_OPEN)):  # straight in through a mouth: no board
        p = C.ports()[port]
        sill = p.socket[2] - p.d_max / 2
        ray = box(p.x - ow / 2, p.x + ow / 2, lo, P.PLINTH_HALF, sill, sill + oh)
        assert [k for k in boards if (ray & vit[k]).volume > 1e-3] == [], port
    # through each socket's window in the plate: the receptacle's shell, and over it a slit of the PCB's edge no
    # higher than the band the window allows the shell; a plug's metal shell passes with room
    plate = prints["usb_plate"]
    xi = VC.SOCKET_X
    for label, (_, _, name, port) in HOST_PORTS.items():
        _, y, z = VC.host_socket(port)
        b, (ww, wh) = VC.host_board(name), C.host_window(name)
        window = box(xi - 1.0, xi + 0.5, y - ww / 2, y + ww / 2, z - wh / 2, z + wh / 2)
        seen = (b.pcb(b.thick[2]) & window).bounding_box()
        assert seen.size.Z <= b.shell[1] / 2 - b.axis + P.HOST_AXIS_BAND + C.WINDOW_AIR + 1e-6 <= 0.7, name
        lip = box(xi - C.HOST_LIP + 0.05, xi - 0.05, y - ww / 2 - 0.5, y + ww / 2 + 0.5, z - wh / 2 - 0.5, z + wh / 2 + 0.5)
        lip -= box(xi - C.HOST_LIP, xi, y - ww / 2, y + ww / 2, z - wh / 2, z + wh / 2)
        assert (plate & lip).volume == pytest.approx(lip.volume, rel=1e-3), name    # the lip round the window, whole
        w, h = PLUG_SHELL[label]
        assert ww - w >= 0.5 and wh - h >= 0.5
    # the NavKey: only the dial passes the cut-out; the mask covers the board's face everywhere else
    t, bore_d = P.NAVKEY_MASK
    assert P.NAVKEY_DIAL[0] < bore_d < P.NAVKEY_CUT_D < P.NAVKEY_PCB[0]
    assert (bore_d - P.NAVKEY_DIAL[0]) / 2 <= 0.3 + 1e-9                        # a running clearance, no more
    mask = prints["navkey_mask"]
    assert VC.NAVKEY_PCB_W + t == pytest.approx(-P.WALL_PANEL - P.NAVKEY_BOSS[1])   # clamped: bosses, mask, board
    seen = VC.on_bevel(P.NAVKEY_X, VC.lcyl(P.NAVKEY_CUT_D + 6.0, VC.NAVKEY_PCB_W + 0.05, VC.NAVKEY_PCB_W + t - 0.05)
                       - VC.lcyl(bore_d + 0.1, -20.0, 0.0))                    # the board's face seen through the cut-out
    assert (mask & seen).volume == pytest.approx(seen.volume, rel=1e-3)         # ... at any angle up to 45 degrees
    assert A.clashes({"navkey_mask": mask}, trays | vit) == []
    a, b, _ = P.NAVKEY_PCB
    mb = C.navkey_mask_local().bounding_box()
    assert (mb.size.X, mb.size.Y, mb.size.Z) == pytest.approx((a, b, t)) and parts.KIND["navkey_mask"] == "printed"


def _roof_outline(d: float) -> list[tuple[float, float]]:
    """A roofed bore's (u, v) outline as a polygon: its circle in 3 degree steps up to the flanks, then the roof."""
    lean = C.BEVEL_ROOF
    arc = [(d / 2 * math.cos(math.radians(a)), d / 2 * math.sin(math.radians(a))) for a in range(180 - int(lean), 361 + int(lean), 3)]
    return arc + [(C.roof_half(d), d / 2), (-C.roof_half(d), d / 2)]


def _ring_at(ring, u: float, v: float, w: float) -> bool:
    return ring.is_inside(VC.bevel_point(P.NAVKEY_X, u, v, w))


def test_the_navkeys_trim_ring_makes_its_roofed_cut_out_a_round_opening(trays, vit, prints):
    """The dial's cut-out is roofed so it prints in the 45 degree bevel: a flat top with two
    corners beyond its circle. The trim ring lies on the bevel face and covers them, and the
    key notch under the circle, with a seat beyond the furthest corner, as an XB5's bezel
    covers its hole's. Its own bore is the cut-out's circle, so what shows is a round
    opening with the dial in it and a round ring about it: a third round control beside the
    RESET and the E-stop. It is charcoal like the bevel, lies wholly on the bevel's flat, and
    stands off the E-stop's legend."""
    od, t = P.NAVKEY_RING
    r, ro = P.NAVKEY_CUT_D / 2, od / 2
    ring, fr = prints["navkey_ring"], trays["tray_fr"]
    grow = (r + C.BEVEL_EASE) / r                                                # the mouth, eased on the face
    corner = grow * math.hypot(C.roof_half(P.NAVKEY_CUT_D), r)
    u0, u1, v0, _ = C.navkey_key()
    assert ro - corner >= 1.5 and ro - math.hypot(u1, v0 - C.BEVEL_EASE) >= 1.5  # a seat past the roof's corners and the notch's
    mouth = extrude(Plane.XY.offset(0.05) * Polygon(*[(grow * u, grow * v) for u, v in _roof_outline(P.NAVKEY_CUT_D)],
                                                    align=None), amount=0.1)
    mouth = mouth + VC.lbox(u0, u1, v0 - C.BEVEL_EASE - 0.2, 0.0, 0.05, 0.15) - VC.lcyl(2 * r + 0.02, 0.0, 0.2)
    mouth = VC.on_bevel(P.NAVKEY_X, mouth)                                       # all of the opening that is not its circle
    assert mouth.volume > 5.0 and (ring & mouth).volume == pytest.approx(mouth.volume, rel=1e-3)
    for k in range(36):                                                          # round inside and out, flat on the face
        a = math.radians(10.0 * k)
        ca, sa = math.cos(a), math.sin(a)
        assert not _ring_at(ring, (r - 0.05) * ca, (r - 0.05) * sa, t / 2), k
        assert _ring_at(ring, (r + 0.05) * ca, (r + 0.05) * sa, 0.05) and _ring_at(ring, (ro - 0.05) * ca, (ro - 0.05) * sa, 0.05), k
        assert not _ring_at(ring, (ro + 0.05) * ca, (ro + 0.05) * sa, t / 2), k
        assert _ring_at(ring, (r + ro) / 2 * ca, (r + ro) / 2 * sa, t - 0.05), k
        assert not _ring_at(ring, (r + ro) / 2 * ca, (r + ro) / 2 * sa, t + 0.05), k
        assert _at(fr, P.NAVKEY_X, (ro + 1.0) * ca, (ro + 1.0) * sa, -0.05), k   # bevel face under all of it, and beyond
    assert (r - P.NAVKEY_DIAL[0] / 2) >= 0.8 - 1e-9                              # the dial turns clear of it
    assert t - (VC.NAVKEY_PCB_W + P.NAVKEY_DIAL[1]) <= 1.5                       # ... and is no deeper in it than a fingertip's pad
    assert VC.bevel_point(P.NAVKEY_X, 0.0, ro)[2] <= PL.Z_REVEAL - 1.0           # under the lid's reveal
    assert P.ESTOP_X - P.ESTOP_LEGEND_D / 2 - (P.NAVKEY_X + ro) >= 10.0          # off the E-stop's legend
    assert parts.KIND["navkey_ring"] == "printed" == parts.KIND["tray_fr"]       # one colour with the bevel
    assert A.clashes({"navkey_ring": ring}, trays | vit | {k: v for k, v in prints.items() if k != "navkey_ring"}) == []


def test_the_trim_ring_is_pressed_in_on_three_prongs_and_held_without_glue(trays, prints):
    """Three prongs on the ring's back go into the cut-out: one in each corner the flat roof
    leaves beyond the circle, one in the key notch under it. A rib on each corner prong bears
    up the slant on the roof and one on the lower prong bears down it on the notch's end, so
    the press is taken between them and nothing but the ring's back touches the bevel face.
    As printed each rib's crest stands RING_NIP into the face it meets; pressed home it is
    flat on that face. Every face without a rib stands a rib's height off the tray. The
    notch is blind (the wall is shut behind it), the prongs stop short of its floor, and none
    is thinner than two lines. Without the lower prong the two in the corners would bear one
    way only, and the ring would hang on the dial."""
    rw, _, rh = P.CLOSURE_RIB
    r = P.NAVKEY_CUT_D / 2
    ring, fr = prints["navkey_ring"], trays["tray_fr"]
    as_printed = VC.on_bevel(P.NAVKEY_X, C.navkey_ring_local())
    prongs = C.ring_prongs()
    gap = rh - C.RING_NIP
    assert sorted(sv for _, (_, _, sv) in prongs.values()) == [-1, 1, 1]
    assert C.RING_PRONG <= P.WALL_PANEL - C.RING_SILL - 0.2 + 1e-9 and C.RING_PRONG - C.RING_RIB_LEAD >= 1.0
    assert C.RING_PRONG_MIN >= 0.8 and P.NAVKEY_RING_KEY[1] - rh >= 0.8 and P.NAVKEY_RING_KEY[0] - 2 * rh >= 0.8
    u0, u1, v0, v1 = C.navkey_key()
    w_in = -C.RING_PRONG + C.RING_RIB_LEAD + 0.2                                 # where the ribs bite: past the mouth's ease
    assert w_in <= -C.BEVEL_EASE - 0.2
    for name, (pts, (ur, vr, sv)) in prongs.items():
        assert _ring_at(ring, ur, vr - sv * 0.3, w_in) and not _ring_at(ring, ur, vr - sv * 0.3, -C.RING_PRONG - 0.05), name
        assert _ring_at(ring, ur, vr + sv * (gap - 0.03), w_in), name            # the seated rib's crest, on the tray's face
        assert not _ring_at(ring, ur, vr + sv * (gap + 0.02), w_in) and _at(fr, P.NAVKEY_X, ur, vr + sv * (gap + 0.02), w_in), name
        assert not _at(fr, P.NAVKEY_X, ur, vr + sv * (gap - 0.02), w_in), name
        assert _ring_at(as_printed, ur, vr + sv * (rh - 0.03), w_in), name       # as printed it stands RING_NIP into that face
        assert not _ring_at(as_printed, ur, vr + sv * (rh + 0.02), w_in), name
        assert not _ring_at(ring, ur + rw / 2 + 0.05, vr + sv * 0.05, w_in), name   # ... and is a rib, not the prong's face
        assert not _ring_at(ring, ur, vr + sv * 0.05, -C.RING_PRONG + C.RING_RIB_LEAD - 0.1), name   # the prong enters first
        cu, cv = (sum(p[k] for p in pts[1:]) / (len(pts) - 1) for k in (0, 1)) if name != "lower" else (0.0, v0 + 1.0)
        assert math.hypot(cu, cv) >= r + 0.3 and _ring_at(ring, cu, cv, w_in), name          # beyond the dial's circle
    for su in (-1, 1):                                                           # the lower prong's sides stand off the notch's
        assert not _ring_at(ring, su * (u1 - rh + 0.03), v0 + 1.0, w_in) and _ring_at(ring, su * (u1 - rh - 0.03), v0 + 1.0, w_in)
        assert _at(fr, P.NAVKEY_X, su * (u1 + 0.05), v0 + 1.0, w_in) and not _at(fr, P.NAVKEY_X, su * (u1 - 0.05), v0 + 1.0, w_in)
    notch = VC.on_bevel(P.NAVKEY_X, VC.lbox(u0 + 0.05, u1 - 0.05, v0 + 0.05, v1, -P.WALL_PANEL + C.RING_SILL + 0.05, -0.05))
    assert (fr & notch).volume < 1e-6
    sill = VC.on_bevel(P.NAVKEY_X, VC.lbox(u0, u1, v0 + 0.05, -r - 0.3, -P.WALL_PANEL + 0.05, -P.WALL_PANEL + C.RING_SILL - 0.05))
    assert (fr & sill).volume == pytest.approx(sill.volume, rel=1e-6)
    assert C.RING_SILL * math.sqrt(2.0) >= 0.8 + 0.3                             # the sill's width in a layer
    for u in (u0 + 0.3, 0.0, u1 - 0.3):                                          # the notch's lip on the face is eased to a land
        assert not _at(fr, P.NAVKEY_X, u, v0 - C.BEVEL_EASE + 0.1, -0.05) and _at(fr, P.NAVKEY_X, u, v0 - 0.05, -C.BEVEL_EASE - 0.1), u
        assert _at(fr, P.NAVKEY_X, u, v0 - C.BEVEL_EASE - 0.1, -0.05), u
    assert A.clashes({"navkey_ring": ring}, {"tray_fr": fr}) == []
    assert (as_printed & fr).volume > 0.02                                       # the three crests' nip
    back = VC.on_bevel(P.NAVKEY_X, VC.lcyl(P.NAVKEY_RING[0] + 2.0, -5.0, -1e-3) - VC.lcyl(2 * r + 2 * P.NAVKEY_RING_KEY[1] + 2.0, -6.0, 1.0))
    assert (ring & back).volume < 1e-6                                           # nothing behind its back but the prongs


def _edge_along_v(solid_at, v_in: float, v_out: float) -> float:
    """v of a solid's face between v_in (inside it) and v_out (outside it), to a micron."""
    assert solid_at(v_in) and not solid_at(v_out)
    while abs(v_out - v_in) > 1e-3:
        mid = (v_in + v_out) / 2
        v_in, v_out = (mid, v_out) if solid_at(mid) else (v_in, mid)
    return (v_in + v_out) / 2


def test_the_trim_rings_ribs_hold_it_with_the_cut_out_and_the_ring_each_a_tenth_out_either_way(trays):
    """The band the ring's press takes, measured on the two parts. Up the slant the cut-out
    spans from its notch's end to its roof, and the printed ring from its lower rib's crest
    to its upper ribs' crests, RING_NIP more at each end. With the cut-out a tenth wide and
    the ring a tenth small (RING_FIT_BAND looser) the crests still reach both faces; with
    the cut-out a tenth narrow and the ring a tenth large the ribs are crushed by their
    whole height and no more, and the prongs' own faces have just arrived. Nowhere in the
    band does the ring wait on a trial print."""
    rw, _, rh = P.CLOSURE_RIB
    fr = trays["tray_fr"]
    ring = VC.on_bevel(P.NAVKEY_X, C.navkey_ring_local())                        # as printed
    prongs = C.ring_prongs()
    w = -C.RING_PRONG + C.RING_RIB_LEAD + 0.3
    faces, crests, bodies = {}, {}, {}
    for name, (_, (ur, vr, sv)) in prongs.items():
        faces[name] = _edge_along_v(lambda v: not _at(fr, P.NAVKEY_X, ur, v, w), vr, vr + sv * 1.0)      # the tray's face
        crests[name] = _edge_along_v(lambda v: _ring_at(ring, ur, v, w), vr - sv * 0.3, vr + sv * 1.0)   # the rib's crest
        bodies[name] = _edge_along_v(lambda v: _ring_at(ring, ur + rw, v, w), vr - sv * 0.3, vr + sv * 1.0)   # the prong's face
        assert sv * (crests[name] - faces[name]) == pytest.approx(C.RING_NIP, abs=2e-3), name
        assert sv * (faces[name] - bodies[name]) == pytest.approx(rh - C.RING_NIP, abs=2e-3), name
    assert faces["left"] == pytest.approx(faces["right"], abs=2e-3)
    span = faces["left"] - faces["lower"]                                        # the cut-out, notch end to roof
    over_ribs = crests["left"] - crests["lower"]                                 # the printed ring, crest to crest
    over_body = bodies["left"] - bodies["lower"]
    assert C.RING_FIT_BAND == pytest.approx(0.2) and over_ribs - span == pytest.approx(2 * C.RING_NIP, abs=5e-3)
    for out in (-C.RING_FIT_BAND, 0.0, C.RING_FIT_BAND):                         # how much looser than drawn the pair came out
        nip = (over_ribs - span - out) / 2                                       # per rib
        assert -5e-3 <= nip <= rh + 5e-3, out                                    # still bearing; no more than a rib to crush
        assert span + out - over_body >= -5e-3, out                              # the prongs themselves never jam


def test_the_trim_ring_prints_on_its_visible_face_with_its_prongs_up():
    """The ring's visible face is the one on the bed (the plate's own finish), with the bed
    chamfer round both its edges; the prongs and their ribs stand straight up off its back,
    so every face of them is upright or level and a rib is a ridge up a wall. The print
    check has nothing to answer for but the ribs, the prongs' corners and the chamfers' run-out."""
    od, t = P.NAVKEY_RING
    p = C.print_parts(None)["navkey_ring"]
    bb = p.bounding_box()
    assert (bb.size.X, bb.size.Y, bb.size.Z) == pytest.approx((od, od, t + C.RING_PRONG)) and bb.min.Z == pytest.approx(0.0)
    r, ro, c = P.NAVKEY_CUT_D / 2, od / 2, P.C_FOOT
    for rad, inside in ((r + c + 0.05, True), (r + c - 0.1, False), (ro - c - 0.05, True), (ro - c + 0.1, False)):
        assert p.is_inside((rad, 0.0, 0.02)) is inside, rad                      # the bed chamfer, inside and out
    assert p.is_inside((r + 0.05, 0.0, c + 0.05)) and p.is_inside((ro - 0.05, 0.0, c + 0.05))
    assert max(bb.size.X, bb.size.Y) <= P.BED_NEW[0] and bb.size.Z <= 4 * min(bb.size.X, bb.size.Y)
    stands = TF.printrules.standing(A.on_bed("navkey_ring", p))
    assert stands == [], [TF.printrules.describe(f) for f in stands]


def test_every_bought_part_inside_the_plinth_stays_under_the_lid(vit):
    inside = {k: v for k, v in vit.items() if k not in FRONT}
    for k, v in inside.items():
        assert v.bounding_box().max.Z <= P.WALL_TOP - 3.0, k


# Requirement 28, amended: electronics only in the rear bays, >= 120 mm behind the load line,
# except the bevel HMI. Named exemptions, each with its reason.
SPLASH_EXEMPT = {
    "navkey": "bevel HMI (req 28 amended): a bare board behind a 0.8 mm annulus; conformal-coat it",
    "rocker": "bevel HMI (req 28 amended): the power switch must be at the operator's hand",
    "estop": "sealed Harmony XB5 operator (IP66 head), a switch, not electronics",
    "estop_block": "the E-stop's contact blocks, behind its sealed head",
    "estop_legend": "a plastic legend",
    "reset_button": "sealed Harmony XB5 operator (IP66 head), a switch, not electronics",
    "reset_block": "the RESET's contact block, behind its sealed head",
    "navkey_washers": "four steel washers on the NavKey's screws",
    "navkey_mask": "a printed plate on the NavKey's face: it also closes the cut-out's clearance against splashes",
    "navkey_ring": "a printed ring on the bevel face round the dial",
}


def test_the_electronics_sit_in_the_rear_bays_120_mm_behind_the_load_line_but_the_named_exemptions(vit):
    assert set(SPLASH_EXEMPT) == set(FRONT)
    assert set(FRONT) <= set(vit) | set(C.PRINT_UP)
    for k, v in vit.items():
        if k in SPLASH_EXEMPT:
            continue
        assert v.bounding_box().min.Y >= P.LOAD_Y + 120.0, k


def test_the_plinth_frame_screws_clear_the_electronics_and_their_screwdrivers(trays, vit, prints):
    """The plinth package's frame screws (TRAY_SCREW_*), drawn here from params: their heads
    must clear the boards in RL and RR, and not block the M3 drivers that go straight down."""
    pad = P.FRAME_PAD[1]
    heads = []
    for qx, qy in ((-1, 1), (1, 1)):
        for x in P.TRAY_SCREW_XBEAM_X:
            heads.append(HW.Fastener("M5", (qx * x, qy * (P.SEAM + P.WALL_PANEL + pad + 1.0), -20.0), (0, -qy, 0), 16.0))
        heads.append(HW.Fastener("M5", (qx * (P.SEAM + P.WALL_PANEL + pad + 1.0), qy * P.TRAY_SCREW_SPOKE_Y, -20.0),
                                 (-qx, 0, 0), 16.0))
    elec = {k: v for k, v in (vit | prints).items() if k not in FRONT}
    for h in heads:
        sc = HW.screw(h)
        assert [k for k, v in elec.items() if (sc & v).volume > 1e-3] == [], h.head
    tools = {f"tool{i}": TF._tool(f) for i, f in enumerate(_fasteners(trays)) if f.size == "M3" and f.dir == (0, 0, -1)}
    for h in heads:
        sc = HW.screw(h)
        assert [k for k, v in tools.items() if (sc & v).volume > 0.5] == [], h.head


# --- every nut goes into its trap, and every trap, pad and boss prints -------------------------
def _m2_nut(u0: float, u1: float, v: float, w0: float, w1: float):
    """An M2 hex nut in the bevel frame, flats along u (as its slot holds it), w0..w1 thick,
    swept from u0 to u1."""
    r = P.NUT_AF["M2"] / math.sqrt(3.0)
    hexagon = [(r * math.cos(math.radians(60 * k)), r * math.sin(math.radians(60 * k))) for k in range(6)]
    lo, hi = sorted((u0, u1))
    pts = [(u + (hi if u > 0 else lo), v + dv) for u, dv in hexagon]
    return VC.on_bevel(P.NAVKEY_X, extrude(Plane.XY.offset(w0) * Polygon(*pts, align=None), amount=w1 - w0))


def _navkey_nut_way(hu: float, hv: float, groove: float):
    """The three places an M2 nut passes on its way into the NavKey boss at (hu, hv): down into
    the groove beside the boss from the bay, flat in the groove, and slid under the boss."""
    s = 1 if hu > 0 else -1
    w0, w1 = C.navkey_slot_w()
    lie = (w1 - 0.02 - P.NUT_H["M2"], w1 - 0.02)                               # against the groove's floor in the wall
    uc = s * (C.NAVKEY_BOSS_OUT + groove / 2)
    return {"into the groove": _m2_nut(uc, uc, hv, lie[0] - 8.0, lie[1]), "in the groove": _m2_nut(uc, uc, hv, *lie),
            "under the boss": _m2_nut(uc, hu, hv, *lie)}


def test_each_navkey_nut_is_laid_in_its_groove_and_slid_under_its_boss(trays, monkeypatch):
    """The NavKey's four M2 nuts are side-entry: each is laid flat in the groove beside its
    boss, which is longer than the nut is corner to corner, and slid along it under the boss,
    where the slot's flats hold it and the boss is under it. Nothing of the tray is in its
    way: not the boss, the groove's end or the lid's rests beside it. With a groove shorter
    than the nut it cannot be laid in."""
    fr = trays["tray_fr"]
    af, h = P.NUT_AF["M2"], P.NUT_H["M2"]
    corner = af / math.sqrt(3.0)
    assert C.NAVKEY_GROOVE >= 2 * corner + 0.15 and P.NAVKEY_NUT_SLOT[0] >= af + 0.2 and P.NAVKEY_NUT_SLOT[1] >= h + 0.15
    w0, _ = C.navkey_slot_w()
    for hu, hv in VC.navkey_holes():
        s = 1 if hu > 0 else -1
        for step, sweep in _navkey_nut_way(hu, hv, C.NAVKEY_GROOVE).items():
            assert (fr & sweep).volume < 1e-6, (hu, hv, step)
        assert C.NAVKEY_BOSS_OUT - abs(hu) >= corner + 0.5                       # the seated nut is all under the boss
        under = VC.on_bevel(P.NAVKEY_X, VC.lbox(*sorted((hu + s * 1.4, hu + s * (corner - 0.1))), hv - af / 2 + 0.2,
                                               hv + af / 2 - 0.2, w0 - 0.4, w0 - 0.05))
        assert (fr & under).volume == pytest.approx(under.volume, rel=1e-6)      # the boss the screw draws it onto
    monkeypatch.setattr(C, "NAVKEY_GROOVE", 2 * corner - 0.6)
    add, cut = C._navkey_features()
    short = _standin(1, -1) + add - cut
    hu, hv = VC.navkey_holes()[-1]
    assert (short & _navkey_nut_way(hu, hv, 2 * corner - 0.6)["in the groove"]).volume > 0.05


@pytest.mark.parametrize("board", list(P.NAV_HOLES))
def test_the_navkey_bosses_stand_on_a_rail_from_the_front_wall_and_clear_the_cut_out(board):
    """The bevel leans over the bay at 45 degrees, so nothing can start on its underside: each
    side's two bosses are one piece with a rail that starts in the front wall. Walking the
    rail's outline (navkey_boss), the only edge that faces down the slant is that foot. The
    upper boss widens from the rail over a plane that leans 45 degrees toward the dial as
    printed and is level front to back (navkey_upper): square to the boss's face in plan,
    where a plane through the bevel's normal met it at an acute corner on every layer. The
    fitted board's bosses stay NAVKEY_CLEAR off the dial's cut-out, a nut's slot has
    NAVKEY_NUT_WALL of boss beyond it on every side, each hole has its boss round it, and
    the outboard face stands short of the lid's rests by the nut's groove and more."""
    hu, hv = (d / 2 for d in P.NAV_HOLES[board])
    bh, gw, sq = P.NAVKEY_BOSS[1], P.NAVKEY_NUT_SLOT[0], math.sqrt(0.5)
    w_face, w_root = -P.WALL_PANEL - bh, -P.WALL_PANEL
    add, cut = C._navkey_features(board)
    t = _standin(1, -1) + add - cut
    assert len(t.solids()) == 1 and t.is_valid
    assert (add - box(-500, 500, -(P.PLINTH_HALF - P.WALL_PANEL) - C.NAVKEY_FOOT - 1e-6, 0, -500, 500)).volume < 1e-6
    for s in (-1, 1):
        pts = C.navkey_boss(s, board)
        area = sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(pts, pts[1:] + pts[:1])) / 2
        feet = []
        for a, b in zip(pts, pts[1:] + pts[:1]):
            du, dv = b[0] - a[0], b[1] - a[1]
            if -du * math.copysign(1.0, area) < -1e-9:                           # the outward normal's v: facing down the slant
                assert abs(dv) < 1e-9, (s, a, b)
                feet.append((a, b))
            if board == P.NAV_BOARD:
                for k in range(11):
                    u, v = a[0] + du * k / 10, a[1] + dv * k / 10
                    assert math.hypot(u, v) >= P.NAVKEY_CUT_D / 2 + C.NAVKEY_CLEAR - 1e-9, (s, u, v)
        assert len(feet) == 1
        y = VC.bevel_point(P.NAVKEY_X, 0.0, feet[0][0][1], w_face)[1]
        assert y == pytest.approx(-(P.PLINTH_HALF - P.WALL_PANEL) - C.NAVKEY_FOOT)   # the foot is in the front wall
        assert max(abs(u) for u, _ in pts) == pytest.approx(C.NAVKEY_BOSS_OUT)
        assert C.NAVKEY_BOSS_OUT + C.NAVKEY_GROOVE <= 25.5 - 0.5                 # the rest beside it (plinth: |u| 25.5)
        block, k = C.navkey_upper(s, board)
        assert min(abs(u) for u, _ in block) == pytest.approx(hu - P.NAVKEY_BOSS[0] / 2)
        # the plane as built: solid just over it and air just under, at the boss's face and at its root
        # The cut-out's roof corner (bevel_bore) stands outside its circle. The fitted board's plane clears it;
        # the other board's holes are nearer the dial, and the cut-out takes that corner off its bosses' roots.
        ear = (k + P.WALL_PANEL * sq - C.roof_half(P.NAVKEY_CUT_D) - P.NAVKEY_CUT_D / 2 * sq) / math.sqrt(1.5)
        assert (ear > 0.0) == (board == P.NAV_BOARD), (board, ear)
        for w in (w_face + 0.1, w_root - 0.1):
            for v in (hv - 6.0, hv - 3.0):
                u = k - (v + w) * sq
                if abs(u) < C.NAVKEY_BOSS_OUT - C.NAVKEY_RAIL - 0.2 and (ear > 0.0 or w == w_face + 0.1):
                    assert t.is_inside(VC.bevel_point(P.NAVKEY_X, s * (u + 0.1), v, w)), (s, v, w)
                    assert not t.is_inside(VC.bevel_point(P.NAVKEY_X, s * (u - 0.1), v, w)), (s, v, w)
        off_cut = (k + P.WALL_PANEL * sq) / math.sqrt(1.5) - P.NAVKEY_CUT_D / 2  # the plane off the cut-out's circle, at the root
        slot_u, slot_v, slot_w = hu - gw / math.sqrt(3) - 0.2, hv - gw / 2, C.navkey_slot_w()[0]
        wall = (slot_u + (slot_v + slot_w) * sq - k) / math.sqrt(2.0)            # ... and off the upper slot's nearest corner
        assert wall >= C.NAVKEY_NUT_WALL - 1e-9 and off_cut > 0.0, (board, wall, off_cut)
        if board == P.NAV_BOARD:
            assert off_cut == pytest.approx(C.NAVKEY_CLEAR)
        for sv in (-1, 1):
            for a in (0.0, 1.57, 3.14, 4.71):                                    # each hole has its boss round it, at its face
                q = VC.bevel_point(P.NAVKEY_X, s * hu + 2.0 * math.cos(a), sv * hv + 2.0 * math.sin(a), w_face + 0.1)
                assert t.is_inside(q), (s, sv, a)
            # NAVKEY_NUT_WALL of boss over and under the slot, from its inboard end to the boss's outboard face
            for edge in (sv * hv + gw / 2, sv * hv - gw / 2 - C.NAVKEY_NUT_WALL):
                cover = VC.on_bevel(P.NAVKEY_X, VC.lbox(*sorted((s * slot_u, s * (C.NAVKEY_BOSS_OUT - 0.05))), edge + 0.05,
                                                        edge + C.NAVKEY_NUT_WALL - 0.05, slot_w + 0.05, w_root))
                assert (t & cover).volume == pytest.approx(cover.volume, rel=1e-6), (s, sv, edge)


def test_a_wall_pads_underside_slopes_back_to_the_wall_at_45_degrees(trays):
    """The carrier's three pads and the frame bond's pad stand on a wall's inner face. Under its
    flat each falls back to the wall at 45 degrees along its whole width, so every layer of it
    starts on the wall (a V in the wall's plane starts as a finger held at one end). The bond's
    bore has pad under it."""
    t = trays["tray_rl"]
    d = P.RL_CARRIER_PAD
    xw = VC.CARRIER_WALL_X
    for y0, y1, zflat, _ in C.carrier_pads():
        root = box(xw + 0.05, xw + 0.5, y0 + 0.05, y1 - 0.05, zflat - d + 0.6, zflat)
        assert (t & root).volume == pytest.approx(root.volume, rel=1e-6)          # full width at the wall, down the slope
        for n in (1.0, 3.0, 5.0):                                                 # ... and nothing under the slope
            under = box(xw + n, xw + n + 0.5, y0 - 0.5, y1 + 0.5, zflat - d - 2.0, zflat - d + n - 0.05)
            assert (t & under).volume < 1e-6, (y0, n)
    bx, pad, face = P.FRAME_BOND_X, P.FRAME_PAD[1], P.SEAM + P.WALL_PANEL
    bottom = -20.0 - P.CLR["M5"] / 2
    web = box(bx - 7.9, bx + 7.9, face + 0.05, face + pad - 0.05, bottom - 3.0, bottom - 0.05)
    assert (t & web).volume == pytest.approx(web.volume, rel=1e-6)                # 3 mm of pad under the bore
    root = box(bx - 7.9, bx + 7.9, face + 0.02, face + 0.2, bottom - 3.0 - pad + 0.3, bottom - 3.0)
    assert (t & root).volume == pytest.approx(root.volume, rel=1e-6)
    assert (t & box(bx - 9.0, bx + 9.0, face + 1.0, face + 1.5, bottom - 12.0, bottom - 3.0 - pad + 0.9)).volume < 1e-6


def test_a_bores_rim_at_a_nut_slots_ceiling_is_closed_by_one_layer(trays, prints):
    """Where a screw's bore meets the ceiling of a nut slot or pocket as printed, one layer
    (BRIDGE_SKIN) is left across the bore: the ceiling bridges whole from wall to wall instead
    of ending on a rim in mid-air, and the screw pierces the skin. The Edge's four bosses, the
    four floor pockets and the usb_block's two plate slots."""
    skin = C.BRIDGE_SKIN
    assert skin == pytest.approx(0.2)
    d = P.CLR["M3"] - 0.2
    rl, rr, blk = trays["tray_rl"], trays["tray_rr"], prints["usb_block"]
    spots = [(rl, "z", x, y, C.SIDE_SLOT_Z[1]) for x, y in VC.edge_holes()]
    roof = FLOOR_TOP - P.DIN_NUT_SKIN
    spots += [(rr, "z", x, P.DIN_RAIL[2], roof) for x in P.DIN_RAIL_SCREW_X]
    spots += [(rr, "z", x, P.WAGO_HOLDER_C[1], roof) for x in P.WAGO_SCREW_X]
    spots += [(blk, "x", P.USB_SOCKET_Y + s * C.BLOCK_SCREW_DY, C.usb_plate_screw_z(), C.PLATE_NUT_X[1]) for s in (-1, 1)]
    assert len(spots) == 10
    for part, axis, a, b, c in spots:
        rot = (0, 0, 0) if axis == "z" else (0, 90, 0)

        def plug(lo: float, hi: float):
            mid = (lo + hi) / 2
            return Pos(*((a, b, mid) if axis == "z" else (mid, a, b))) * Cylinder(d / 2, hi - lo, rotation=rot)

        layer = plug(c + 0.02, c + skin - 0.02)
        assert (part & layer).volume == pytest.approx(layer.volume, rel=1e-6), (axis, a, b)     # the skin, whole
        assert (part & plug(c + skin + 0.05, c + skin + 0.8)).volume < 1e-6, (axis, a, b)       # the bore beyond it
        assert (part & plug(c - 0.8, c - 0.05)).volume < 1e-6, (axis, a, b)                     # the slot under it


def test_each_edge_boss_is_one_piece_round_its_nut_slot(trays):
    """An Edge boss's side slot ends in the nut's own corner, so the boss is whole behind the
    nut: at the slot's height it is one piece, with a printable wall all round the slot but
    its mouth."""
    t = trays["tray_rl"]
    z0, z1 = C.SIDE_SLOT_Z
    assert P.EDGE_BOSS_D / 2 - C.M3_TRAP / math.sqrt(3.0) >= 1.2 and P.EDGE_BOSS_D / 2 - C.M3_TRAP / 2 >= 1.6
    for x, y in VC.edge_holes():
        ring = t & (Pos(x, y, (z0 + z1) / 2) * Cylinder(P.EDGE_BOSS_D / 2 - 0.02, z1 - z0 - 0.2))
        assert len(ring.solids()) == 1, (x, y)
        s = 1 if y < 100 else -1                                                  # the slot opens toward s
        mouth = y + s * (C.M3_TRAP / math.sqrt(3.0) + 0.3)                        # past the whole nut
        for side in (-1, 1):                                                      # a cheek each side, right to the mouth:
            cheek = box(*sorted((x + side * (C.M3_TRAP / 2 + 0.05), x + side * (P.EDGE_BOSS_D / 2 - 0.05))),
                        *sorted((y, mouth - s * 0.05)), z0, z1 + 1.0)             # the roof bridges between them
            assert (t & cheek).volume == pytest.approx(cheek.volume, rel=1e-6), (x, y, side)
        lip = box(x - C.M3_TRAP / 2, x + C.M3_TRAP / 2, *sorted((mouth + s * 0.15, mouth + s * 3.0)), z1 + 0.05, z1 + 1.0)
        assert (t & lip).volume < 1e-6, (x, y)                                    # no roof hangs past the cheeks
        back = Pos(x, y - s * (P.EDGE_BOSS_D / 2 - 0.5), (z0 + z1) / 2) * Cylinder(0.4, z1 - z0 - 0.2)
        assert (t & back).volume == pytest.approx(back.volume, rel=1e-6), (x, y)


def test_the_blocks_nuts_pushed_up_from_underneath_are_pressed_in_and_their_slots_have_floors(prints):
    """The usb_block's two arm nuts and the jack_block's two plate nuts go up into slots that
    open downward, and the block is then lowered into its bay: the slots are M3_PRESS wide
    (the floor pockets' fit), not a sliding fit, so the nuts stay put. The arm's west slot
    stands a printable wall inside the block's -X face (its bed), and the jack_block's bores
    end a printable wall short of its plate's inner face."""
    assert C.M3_PRESS == pytest.approx(P.NUT_AF["M3"] + 0.1) and C.M3_PRESS < C.M3_TRAP
    blk, jb = prints["usb_block"], prints[JB]
    slots = [(blk, x, C.ARM_NUT_Y, C.ARM_Z[0]) for x in C.ARM_SCREW_X]
    slots += [(jb, x, C.JB_NUT_Y, C.jack_block_box()[4]) for x in C.JB_SCREW_X]
    for part, x, (y0, y1), z in slots:
        gap = box(x - C.M3_PRESS / 2 + 0.02, x + C.M3_PRESS / 2 - 0.02, y0 + 0.02, y1 - 0.02, z - 0.05, z + 3.0)
        assert (part & gap).volume < 1e-6, x                                      # the slot, open underneath
        for s in (-1, 1):
            cheek = box(*sorted((x + s * (C.M3_PRESS / 2 + 0.01), x + s * (C.M3_TRAP / 2 + 0.3))), y0 + 0.02, y1 - 0.02,
                        z + 0.05, z + 3.0)
            assert (part & cheek).volume == pytest.approx(cheek.volume, rel=1e-6), (x, s)
    assert min(C.ARM_SCREW_X) - C.M3_PRESS / 2 - C.usb_block_box()[0] >= 0.8
    y1 = C.jack_block_box()[3]
    z = C.jack_block_screw_z()
    for x in C.JB_SCREW_X:
        end = y1 - C.BLOCK_SCREW_L + P.WALL_PANEL - 0.5                            # the bore's blind end
        wall = box(x - 2.5, x + 2.5, y1 - C.JB_PLATE_T + 0.02, end - 0.02, z - 1.5, z + 2.0)
        assert end - (y1 - C.JB_PLATE_T) >= 0.8 and (jb & wall).volume == pytest.approx(wall.volume, rel=1e-6)
        assert y1 - end >= C.BLOCK_SCREW_L - P.WALL_PANEL + 0.4                     # the screw's tip has room


def test_the_socket_plate_prints_lips_down_with_a_printable_rim_round_every_opening(prints):
    """The usb_plate prints on its inner face: each opening's 0.8 mm lip is then its first
    layers and the wider overmold opening stands over it (lips up, they would hang 3 mm into
    the openings). PLATE_RIM of plate is left under the lower opening and between the upper
    one and each screw's head, so no wall of it is thinner than the printer lays and no head
    hangs over an opening."""
    plate = prints["usb_plate"]
    assert C.PRINT_UP["usb_plate"] == (-1, 0, 0) and C.PLATE_RIM >= 0.8
    bed = A.on_bed("usb_plate", plate)
    bb = bed.bounding_box()
    t = P.WALL_PANEL
    assert bb.size.Z == pytest.approx(t)
    lips = [f for f in bed.faces() if abs(f.normal_at(f.center()).Z) > 0.99 and bb.min.Z + 0.1 < f.center().Z < bb.max.Z - 0.1]
    assert len(lips) == 2 and all(f.center().Z - bb.min.Z == pytest.approx(C.HOST_LIP) and f.normal_at(f.center()).Z > 0
                                  for f in lips)                                  # each lip's top faces up
    _, _, _, _, z0, _ = C.usb_block_box()
    lows = [VC.host_socket(port)[2] - size[1] / 2 for port, size, _ in C.HOST_OPENINGS]
    highs = [VC.host_socket(port)[2] + size[1] / 2 for port, size, _ in C.HOST_OPENINGS]
    assert min(lows) - z0 >= C.PLATE_RIM - 1e-9
    for f in plate.fasteners:
        assert f.head[2] - P.HEAD_D["M3"] / 2 - max(highs) >= C.PLATE_RIM - 1e-9
        assert abs(f.head[1] - P.USB_SOCKET_Y) + P.HEAD_D["M3"] / 2 <= (C.usb_block_box()[3] - C.usb_block_box()[2]) / 2 - 0.8


def test_the_jacks_lugs_stand_clear_of_the_notch_bridges_tie_room(vit, prints):
    """The spoke-side wall's bridge under the y 140 notch (TB-RR-W5) keeps TIE_ROOM clear
    beyond its bar for its bundle and the tie's head. The PJ-005A's lugs reach toward that
    wall at the bridge's height, so the jack stands south of that room by JACK_ROOM_CLEAR;
    the fin still has a printable wall under the flange's pocket, over its 45-degree foot."""
    a = PL.harness_anchors()["TB-RR-W5"]
    room = PL.tie_room(a.at, a.off, a.along)
    assert (room & vit["dc_inlet"]).volume < 1e-9 and (room & prints[JB]).volume < 1e-9
    fl, ya, za = VC.jack_axis()
    lugs = vit["dc_inlet"] & box(-500, fl - P.DC_JACK_BEHIND[3] - 0.05, -500, 500, -500, 500)
    assert room.bounding_box().min.Y - lugs.bounding_box().max.Y == pytest.approx(VC.JACK_ROOM_CLEAR)
    assert lugs.bounding_box().min.X < room.bounding_box().max.X and lugs.bounding_box().max.Z > room.bounding_box().min.Z
    _, _, y0, _, z0, _ = C.jack_block_box()
    assert (ya + za - (y0 + z0)) / math.sqrt(2.0) - C.JACK_POCKET_D / 2 >= 0.8


def test_the_debossed_labels_are_two_lines_wide_and_two_layers_deep(trays):
    """Every debossed mark here (the port labels on the rear wall, the IEC symbols on the
    bevel) has strokes two nozzle lines wide and is two layers deep: narrower prints faint,
    and deeper leaves a level stroke's ceiling hanging further than a perimeter carries."""
    assert C.STROKE >= 0.8 and C.DEBOSS == pytest.approx(0.4)
    y = P.PLINTH_HALF
    for name, text in (("tray_rl", "CTRL"), ("tray_rr", "24V")):
        deep = [f for f in trays[name].faces() if abs(f.normal_at(f.center()).Y) > 0.99
                and y - 1.0 < f.center().Y < y - 0.05 and f.area < 12.0]
        assert deep and all(f.center().Y == pytest.approx(y - C.DEBOSS) for f in deep), name   # every glyph's floor
