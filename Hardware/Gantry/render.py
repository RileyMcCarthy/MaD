"""Shaded renders of the machine (PyVista / VTK, off-screen).

Every part is drawn in the colour it will be (requirement 52): printed parts charcoal, the
two grip knobs and the drip tray light grey, aluminium silver, steel darker, bought plastic
near-black, the E-stop's head red on its bought yellow legend, the RESET blue. A part's
colour comes from its module's KIND table through kind(); nothing here names a printed part.

The numbered views (01..09) draw feature edges and labels, so they read like a CAD
screenshot. The two hero views (00_hero, 00_hero_back) and the seated view (10) show the
machine as it will stand on a desk: a soft floor with a contact shadow, three lights, no
edges, no labels. 08 is a wiring diagram, not a likeness: the covers are glass and each cable
takes the colour of its class. 09 is two close-ups of the joints between housing parts.
"""

import math
from pathlib import Path

import numpy as np
import pyvista as pv

pv.OFF_SCREEN = True

STYLE = {
    "printed": dict(color="#3a3f44", metallic=0.0, roughness=0.6),     # charcoal PETG (~RAL 7021)
    "accent": dict(color="#c5c7c4", metallic=0.0, roughness=0.55),     # light grey (RAL 7035): the two knobs, the drip tray
    "yellow": dict(color="#f2c100", metallic=0.0, roughness=0.5),      # the bought E-stop legend only: a plain yellow
    "red": dict(color="#d23c3c", metallic=0.0, roughness=0.5),         # the E-stop's head only
    "blue": dict(color="#1f5fae", metallic=0.0, roughness=0.5),        # the RESET button only
    "rubber": dict(color="#151618", metallic=0.0, roughness=0.9),
    "alu": dict(color="#c9ced6", metallic=0.6, roughness=0.35),
    "steel": dict(color="#7b828c", metallic=0.8, roughness=0.3),
    "dark": dict(color="#202227", metallic=0.2, roughness=0.5),        # bought black parts: blacker than the prints
    "brass": dict(color="#c8a24a", metallic=0.8, roughness=0.3),
    "cell": dict(color="#b9c2cc", metallic=0.7, roughness=0.35),
    "bolt": dict(color="#3b3f46", metallic=0.8, roughness=0.3),
    "pcb": dict(color="#1f6b45", metallic=0.1, roughness=0.6),
    "zinc": dict(color="#c7c3a8", metallic=0.8, roughness=0.3),
}
# Names no part module owns: the belt and the drawn fasteners. The nuts that show (assembly.nut_shows:
# the grips' and the switch brackets') are black; the rest are zinc, in traps out of sight.
KIND = {
    "belt": "dark",
    "hw_screws": "bolt", "hw_moving_screws": "bolt", "hw_tnuts": "zinc", "hw_moving_tnuts": "zinc",
    "hw_nuts": "zinc", "hw_moving_nuts": "zinc", "hw_black_nuts": "bolt", "hw_moving_black_nuts": "bolt",
}


LABELS = {
    "load_cell": "Load cell", "head_cap": "Head cap", "upper_grip": "Upper grip",
    "carriage_plate": "Carriage + lower grip", "lower_knob": "Grip knob", "rail": "MGN12 rail",
    "encoder_cover": "Encoder pod", "motor_cover": "Motor turret", "cable_cover": "Cable cover",
    "endstop_soft_lo": "Lower soft limit", "endstop_esd_lo": "Lower ESD switch",
    "endstop_soft_hi": "Upper soft limit", "endstop_esd_hi": "Upper ESD switch", "ds2_carrier": "DS2 Addon on its carrier",
    "estop": "E-stop", "reset_button": "RESET", "rocker": "Power",
    "drip_tray": "Drip tray", "edge_board": "MaD Edge v0.3", "driver": "TB6600", "k1_relay": "Relay K1",
    "f1_fuse": "Fuses F1, F2", "dc_inlet": "24 V jack", "jack_block": "Jack block", "usb_block": "Host ports (CTRL over PROG)",
    "rl_carrier": "DC-DCs on their carrier", "wagos": "Wagos", "r_inrush": "Inrush resistor",
    "ballast_top": "Ballast", "end_closure_px": "End closure", "belt_clamp": "Belt clamp",
}


def _runs():
    """harness.py, loaded when a cable is first asked about: it lays the machine out to route them."""
    import harness
    return harness


def _is_cable(name: str) -> bool:
    """A run of the harness (harness.py names them cable_<run id>, as assembly.harness_parts gives them)."""
    return name in _runs().KIND


def kind(name: str) -> str:
    """A part's render material (a STYLE key): its module's KIND entry, "printed" for any other
    printed part, then this file's KIND, a cable's class, and aluminium for anything else."""
    import parts
    if name in parts.KIND:
        return parts.KIND[name]
    if name in parts.PRINT_UP:
        return "printed"
    if name in KIND:
        return KIND[name]
    return _runs().KIND[name] if _is_cable(name) else "alu"


ANGULAR = 0.25             # radians between a curved face's facets


def _tessellate(part, tol: float, angular: float = ANGULAR):
    """OCCT occasionally leaves one face of an imported model untriangulated at a given
    tolerance; try a finer and a coarser one, then fall back to face by face, dropping
    only the face that will not mesh."""
    for t in (tol, tol * 0.5, tol * 2.0):
        try:
            return part.tessellate(t, angular)
        except AttributeError:
            continue
    verts, tris = [], []
    for face in part.faces():
        try:
            fv, ft = face.tessellate(tol, angular)
        except AttributeError:
            continue
        n = len(verts)
        verts += fv
        tris += [tuple(i + n for i in t) for t in ft]
    return verts, tris


def mesh(part, tol: float = 0.08, angular: float = ANGULAR) -> pv.PolyData:
    """The part as a triangle mesh for PyVista."""
    verts, tris = _tessellate(part, tol, angular)
    v = np.array([[p.X, p.Y, p.Z] for p in verts], dtype=float)
    f = np.hstack([np.full((len(tris), 1), 3), np.array(tris)]).astype(np.int64).ravel()
    return pv.PolyData(v, f).clean()


def _plotter(size=(1600, 1200)) -> pv.Plotter:
    p = pv.Plotter(off_screen=True, window_size=size, lighting="light kit")
    p.set_background("#e9ebee", top="#fbfbfc")
    p.enable_anti_aliasing("ssaa")
    return p


DARK = {"printed", "dark", "bolt", "rubber", "pcb", "blue"}


def _add(p: pv.Plotter, name: str, m: pv.PolyData, edges: bool = True) -> None:
    k = kind(name)
    st = STYLE.get(k, STYLE["alu"])
    shiny = st["metallic"] > 0.5
    p.add_mesh(m, color=st["color"], ambient=0.32, diffuse=0.72, specular=0.45 if shiny else 0.18,
               specular_power=30 if shiny else 12, smooth_shading=True, split_sharp_edges=True)
    if edges:
        e = m.extract_feature_edges(feature_angle=35, boundary_edges=False, non_manifold_edges=False,
                                    manifold_edges=False)
        if e.n_points:
            p.add_mesh(e, color="#9aa1a8" if k in DARK else "#1d1f23", line_width=1.1, opacity=0.6)


def _bounds(meshes: list[pv.PolyData]) -> np.ndarray:
    b = np.array([m.bounds for m in meshes]).reshape(-1, 3, 2)
    return np.stack([b[:, :, 0].min(axis=0), b[:, :, 1].max(axis=0)], axis=1)


def _camera(p: pv.Plotter, meshes: list[pv.PolyData], direction, zoom: float = 1.0, up=(0, 0, 1)) -> None:
    b = _bounds(meshes)
    c = b.mean(axis=1)
    r = np.linalg.norm(b[:, 1] - b[:, 0]) / 2
    d = np.array(direction, float)
    d /= np.linalg.norm(d)
    p.camera_position = [tuple(c + d * r * 3.2), tuple(c), up]
    p.camera.view_angle = 30
    p.camera.zoom(zoom)


def _window(meshes: dict, lo, hi) -> dict:
    """The meshes that reach into a box, cut to it."""
    lo, hi = np.array(lo, float), np.array(hi, float)
    out = {}
    for k, m in meshes.items():
        b = np.array(m.bounds).reshape(3, 2)
        if not (np.all(b[:, 1] >= lo) and np.all(b[:, 0] <= hi)):
            continue
        inside = np.all(b[:, 0] >= lo) and np.all(b[:, 1] <= hi)
        c = m if inside else m.clip_box(bounds=(lo[0], hi[0], lo[1], hi[1], lo[2], hi[2]), invert=False)
        if c.n_points:
            out[k] = c.extract_surface(algorithm="dataset_surface")
    return out


LEADER = "#ff7a1a"         # a label's leader line and its foot: a colour that shows on charcoal and on the pale background


def _labels(p: pv.Plotter, meshes: dict, names: list, font_size: int = 20) -> None:
    """A label at each named part's centre. An entry may be (name, (dx, dy, dz)): the label
    then stands that far from the part, on a leader line, so two neighbours' labels don't
    land on each other. A third element (fx, fy, fz) puts the leader's foot at that fraction
    of the part's bounding box instead of its centre, for a part whose centre is hidden."""
    pts, txt = [], []
    for n in names:
        n, off, at = (n, None, None) if not isinstance(n, tuple) else (n + (None,))[:3]
        if n not in meshes:
            continue
        b = np.array(meshes[n].bounds).reshape(3, 2)
        c = b.mean(axis=1) if at is None else b[:, 0] + np.array(at, float) * (b[:, 1] - b[:, 0])
        if off is not None:
            p.add_mesh(pv.Line(c, c + np.array(off, float)), color=LEADER, line_width=2.2, lighting=False)
            p.add_mesh(pv.Sphere(radius=1.8, center=c), color=LEADER, lighting=False)
            c = c + np.array(off, float)
        pts.append(c)
        txt.append(LABELS.get(n, n))
    if pts:
        p.add_point_labels(np.array(pts), txt, font_size=font_size, point_size=9, point_color="#1d1f23",
                           shape_color="#ffffff", shape_opacity=0.92, margin=5, always_visible=True,
                           text_color="#1d1f23", render_points_as_spheres=True)


def _shot(p: pv.Plotter, path: Path, title: str | None = None) -> None:
    if title:
        p.add_text(title, position="upper_left", font_size=13, color="#1d1f23")
    p.screenshot(str(path))
    p.close()


def all_views(asm: dict, printed: dict, L, out: Path) -> None:
    """Every render, from the assembly at the top soft limit and the print set."""
    from assembly import on_bed
    views({k: mesh(v) for k, v in asm.items()}, {n: mesh(on_bed(n, p)) for n, p in printed.items()}, L, out)


ON_LIDS = ("foot_hood", "lead_grommet")     # the two prints pressed into the lids' cut-outs: they come off before the lids


def _is_lid(k: str) -> bool:
    """A lid, or a print that stands in a lid's cut-out: where the lids are off, so is it."""
    return k.startswith("lid_") or k in ON_LIDS


def views(meshes: dict, laid: dict, L, out: Path, only: tuple[str, ...] = ()) -> None:
    """`meshes`: the assembly, one mesh per part, carriage at the top soft limit. `laid`: the
    printed parts, each in its print orientation on z = 0. `only` names the views to draw
    (by their file's number, '00'..'11'); empty draws them all."""
    want = lambda n: not only or n in only  # noqa: E731

    if want("00"):
        hero = _posed(meshes, L, MID_TRAVEL)
        _hero(hero, out / "00_hero.png", HERO_FRONT)
        _hero(hero, out / "00_hero_back.png", HERO_BACK)
    if want("01"):
        _overview(_posed(meshes, L, MID_TRAVEL), out / "01_overview.png")
    if want("02"):
        _head(meshes, L, out / "02_top.png")
    if want("03"):
        _carriage(meshes, L, out / "03_carriage.png")
    if want("04"):
        _console(meshes, out / "04_console.png")
    if want("05"):
        _bays(meshes, out / "05_bays.png")
    if want("06"):
        _exploded(meshes, out / "06_exploded.png")
    if want("07"):
        _print_plates(laid, out / "07_print_plates.png")
    if want("08"):
        _harness(meshes, L, out / "08_harness.png")
    if want("09"):
        _seams(_posed(meshes, L, MID_TRAVEL), L, out / "09_seams.png")
    if want("10"):
        _seated(_posed(meshes, L, MID_TRAVEL), L, out / "10_seated.png")
    if want("11"):
        _head_cord(_posed(meshes, L, MID_TRAVEL), L, out / "11_head_cord.png")


def _overview(meshes: dict, path: Path) -> None:
    p = _plotter((1500, 1800))
    for k, m in meshes.items():
        _add(p, k, m)
    _labels(p, meshes, [("head_cap", (-90, 0, 30)), ("encoder_cover", (60, 0, 40)), ("upper_grip", (-150, 0, 5)),
                        ("reset_button", (0, 0, 55)),
                        ("carriage_plate", (110, 0, -70)), ("rail", (-90, 0, 0), (0.5, 0.5, 0.3)),
                        ("endstop_esd_hi", (-110, 0, 55)), ("endstop_soft_hi", (-120, 0, -45)),
                        ("endstop_soft_lo", (-110, 0, 40)),
                        ("endstop_esd_lo", (-90, 0, -10)),
                        ("motor_cover", (90, 0, 60)), ("estop", (60, 0, 60)),
                        ("drip_tray", (-30, -90, -10)), ("rocker", (-60, 0, 50))])
    _camera(p, list(meshes.values()), (0.75, -1.0, 0.42), zoom=0.85)
    _shot(p, path, "MaD tensile tester: column on a 40x40 cross inside a printed plinth")


def _head(meshes: dict, L, path: Path) -> None:
    top = _window(meshes, (-80, -140, L.upper_jaw_z0 - 110), (140, 80, L.column_h + 110))
    p = _plotter()
    for k, m in top.items():
        _add(p, k, m)
    _labels(p, top, [("head_cap", (-70, 0, 40)), ("load_cell", (-80, 0, 10)), ("upper_grip", (-80, 0, -10)),
                     ("lower_knob", (-60, 0, -30)), ("encoder_cover", (50, 0, 45))])   # the cable cover is behind the pod here
    _camera(p, list(top.values()), (0.75, -1.0, 0.4), zoom=1.0)
    _shot(p, path, "Head: the cap closes the arm, the saddle and the DS2 Addon; the cell hangs under it; the encoder sits in its pod")


def _carriage(meshes: dict, L, path: Path) -> None:
    mid = _posed(meshes, L, MID_TRAVEL)                      # clear of the idler bracket, so the window cuts only the column
    cz = np.array(mid["carriage_plate"].bounds).reshape(3, 2).mean(axis=1)[2]
    car = _window(mid, (-55, -125, cz - 45), (60, 30, cz + 75))
    p = _plotter()
    for k, m in car.items():
        _add(p, k, m)
    _labels(p, car, [("carriage_plate", (30, -45, 5)), ("belt_clamp", (40, 0, 30)), ("lower_knob", (-30, -20, 30)),
                     ("rail", (-40, 0, 40))])
    _camera(p, list(car.values()), (0.9, -0.8, 0.5), zoom=1.1)
    _shot(p, path, "Carriage: MGN12H, belt ear + clamp, lower grip printed in one, endstop fin")


def _console(meshes: dict, path: Path) -> None:
    con = _window(meshes, (-180, -200, -60), (180, 0, 150))
    p = _plotter()
    for k, m in con.items():
        _add(p, k, m)
    _labels(p, con, [("estop", (0, 0, 75)), ("reset_button", (0, 0, 60)),
                     ("rocker", (0, 0, 60)), ("drip_tray", (0, -30, 60)), ("motor_cover", (70, 0, 60))])
    _camera(p, list(con.values()), (0.35, -1.0, 0.55), zoom=1.15)
    _shot(p, path, "Front bevels: power + RESET (left), E-stop (right), drip tray between, motor turret behind")


def _bays(meshes: dict, path: Path) -> None:
    """Inside the plinth with the lids off, the cables in place."""
    bay = {k: m for k, m in _window(meshes, (-180, -180, -65), (180, 200, 60)).items() if not _is_lid(k)}
    p = _plotter()
    for k, m in bay.items():
        _add(p, k, m)
    rear = (0.5, 1.0, 0.5)                                   # a socket's rear face: its body is behind the tray's wall here
    _labels(p, bay, [("edge_board", (30, -10, 90)), ("rl_carrier", (-70, -40, 60), (0.5, 0.5, 1.0)),   # its top edge: the wall hides the rest
                     ("usb_block", (-45, 50, 35), rear), ("driver", (0, -20, 90)), ("k1_relay", (60, 0, 70)),
                     ("f1_fuse", (60, 40, 50)), ("wagos", (20, 50, 70)), ("dc_inlet", (-20, 60, 30)),
                     ("ballast_top", (-30, -60, 60))])
    _camera(p, list(bay.values()), (-0.55, 0.9, 1.25), zoom=0.78)
    _shot(p, path, "Inside the plinth, lids off, wired: MaD Edge, the host-port block and the DC-DCs (rear left); TB6600, relay, fuses, 24 V jack (rear right)")


# --- what shows ----------------------------------------------------------------------------
SEEN_PX = 0.25             # mm a pixel
SEEN_TILE = 300.0          # mm of height a picture (the machine is taken in bands, each a window that fits any screen)
EYE_PX = 0.2               # mm a pixel at the middle of the scene, in a picture taken from a point
EYE_BAND = 20.0            # degrees of elevation one such picture takes in


def _id_colour(i: int) -> tuple[int, int, int]:
    """A colour that stands for part number i: steps of 18 in red and green, 60 in blue, so the
    number survives whatever rounding the graphics driver does."""
    return (40 + (i % 12) * 18, 40 + ((i // 12) % 12) * 18, 60 + (i // 144) * 60)


def _ids(img: np.ndarray, n: int) -> np.ndarray:
    """The part number at each pixel; -1 where the colour is no part's (the background)."""
    r, g, b = (img[..., k].astype(int) for k in range(3))
    kr, kg, kb = np.rint((r - 40) / 18), np.rint((g - 40) / 18), np.rint((b - 60) / 60)
    i = (kr + 12 * kg + 144 * kb).astype(int)
    exact = (abs(r - 40 - 18 * kr) <= 3) & (abs(g - 40 - 18 * kg) <= 3) & (abs(b - 60 - 60 * kb) <= 3)
    return np.where(exact & (kr >= 0) & (kr < 12) & (kg >= 0) & (kg < 12) & (kb >= 0) & (i < n), i, -1)


def _flat(meshes: dict, size: tuple[int, int]) -> pv.Plotter:
    """Every mesh drawn flat in a colour of its own, without lights."""
    p = pv.Plotter(off_screen=True, window_size=size, lighting="none")
    p.disable_anti_aliasing()                                # a blended edge pixel would be no part's colour, or another's
    p.set_background("black")
    for i, m in enumerate(meshes.values()):
        p.add_mesh(m, color=[v / 255 for v in _id_colour(i)], lighting=False)
    return p


def _tally(found: dict, names: list, ids: np.ndarray, area, us: np.ndarray, ws: np.ndarray) -> None:
    """Add one picture's pixels to `found`: {name: [mm2, u0, u1, w0, w1]}. `area` is one pixel's
    mm2 (a number, or an array like ids); us and ws are each pixel's place across and up."""
    for i in np.unique(ids[ids >= 0]):
        at = ids == i
        f = found.setdefault(names[i], [0.0, 1e9, -1e9, 1e9, -1e9])
        mm2 = float(area[at].sum()) if isinstance(area, np.ndarray) else float(at.sum()) * area
        f[:] = [f[0] + mm2, min(f[1], us[at].min()), max(f[2], us[at].max()), min(f[3], ws[at].min()), max(f[4], ws[at].max())]


def _found(found: dict) -> dict[str, tuple[float, tuple[float, float, float, float]]]:
    return {n: (f[0], tuple(round(float(v), 1) for v in f[1:])) for n, f in found.items()}


def _extent(meshes: dict) -> tuple[np.ndarray, np.ndarray]:
    b = np.array([m.bounds for m in meshes.values()]).reshape(-1, 3, 2)
    return b[:, :, 0].min(axis=0), b[:, :, 1].max(axis=0)


def seen(meshes: dict, eye: tuple[float, float, float],
         elevation: float = 0.0) -> dict[str, tuple[float, tuple[float, float, float, float]]]:
    """What can be seen of each mesh looking square-on (no perspective) from the direction `eye`
    (level), raised `elevation` degrees above the level (negative: from below, looking up), with
    every other mesh in the way: {name: (mm2 showing, (u0, u1, w0, w1) of it)}, u across the
    picture and w up it (w is z when the look is level), for the parts of which anything shows.
    Each part is drawn flat in a colour of its own, without lights, and the pixels are counted."""
    names = list(meshes)
    lo, hi = _extent(meshes)
    c = (lo + hi) / 2
    level = np.array([eye[0], eye[1], 0.0]) / math.hypot(eye[0], eye[1])
    el = math.radians(elevation)
    out = level * math.cos(el) + np.array([0.0, 0.0, math.sin(el)])      # from the scene toward the eye
    across = np.cross((0.0, 0.0, 1.0), level)                            # the picture's right
    up = np.cross(out, across)                                           # ... and its up
    half_w = float(np.abs(across) @ (hi - lo)) / 2 + 2.0
    corners = np.array([[x, y, z] for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2])])
    w, w_top = float((corners @ up).min()), float((corners @ up).max())
    size = (int(round(2 * half_w / SEEN_PX)), int(round(SEEN_TILE / SEEN_PX)))
    found: dict[str, list[float]] = {}
    while w < w_top:
        p = _flat(meshes, size)
        focus = c + up * (w + SEEN_TILE / 2 - c @ up)
        p.camera_position = [tuple(focus + out * 3000.0), tuple(focus), tuple(up)]
        p.camera.parallel_projection = True
        p.camera.parallel_scale = SEEN_TILE / 2
        p.camera.clipping_range = (100.0, 6000.0)
        ids = _ids(np.asarray(p.screenshot(return_img=True)), len(names))
        p.close()
        rows, cols = np.indices(ids.shape)
        _tally(found, names, ids, SEEN_PX ** 2, (cols + 0.5) * SEEN_PX - half_w, w + SEEN_TILE - (rows + 0.5) * SEEN_PX)
        w += SEEN_TILE
    return _found(found)


def seen_from(meshes: dict, point: tuple[float, float, float]) -> dict[str, tuple[float, tuple[float, float, float, float]]]:
    """What an eye at `point` can see of each mesh, with every other mesh in the way, in
    perspective: {name: (mm2 showing, (u0, u1, z0, z1) of it)} as seen() gives it, u across the
    eye's level line to the middle of the scene. The eye looks up at what is above it and down
    at what is below, so the scene is taken in bands of elevation, one picture each with the
    camera pitched to its band; a pixel belongs to the band its own line of sight lies in, and
    counts as the area it covers at the depth of what it shows."""
    names = list(meshes)
    lo, hi = _extent(meshes)
    c = (lo + hi) / 2
    e = np.array(point, float)
    ahead = np.array([c[0] - e[0], c[1] - e[1], 0.0])
    ahead /= np.linalg.norm(ahead)
    across = np.cross(ahead, (0.0, 0.0, 1.0))                            # the eye's right
    rel = np.array([[x, y, z] for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2])]) - e
    az = np.arctan2(rel @ across, rel @ ahead)
    near = math.hypot(max(lo[0] - e[0], 0.0, e[0] - hi[0]), max(lo[1] - e[1], 0.0, e[1] - hi[1]))
    far = float(np.hypot(rel[:, 0], rel[:, 1]).max())
    assert near > 0.0, "the eye is inside the scene's footprint"
    pad = math.radians(1.0)
    el0 = math.atan2(lo[2] - e[2], near if lo[2] < e[2] else far) - pad
    el1 = math.atan2(hi[2] - e[2], near if hi[2] > e[2] else far) + pad
    n = math.ceil((el1 - el0) / math.radians(EYE_BAND))
    step = EYE_PX / float(np.linalg.norm(c - e))                         # radians a pixel
    found: dict[str, list[float]] = {}
    for k in range(n):
        b0, b1 = el0 + (el1 - el0) * k / n, el0 + (el1 - el0) * (k + 1) / n
        pitch = (b0 + b1) / 2
        fwd = ahead * math.cos(pitch) + np.array([0.0, 0.0, math.sin(pitch)])
        cam_up = np.cross(across, fwd)
        # the picture has to hold every line of sight of this band: across the scene's width, b0 to b1 up
        ga, ge = np.meshgrid(np.linspace(az.min() - pad, az.max() + pad, 25), np.linspace(b0, b1, 9))
        rays = (np.cos(ge) * np.cos(ga))[..., None] * ahead + (np.cos(ge) * np.sin(ga))[..., None] * across \
            + np.sin(ge)[..., None] * np.array([0.0, 0.0, 1.0])
        depth = rays @ fwd
        tx, ty = float(np.abs(rays @ across / depth).max()), float(np.abs(rays @ cam_up / depth).max()) + math.tan(pad)
        size = (int(math.ceil(2 * tx / step)), int(math.ceil(2 * ty / step)))
        p = _flat(meshes, size)
        p.camera_position = [tuple(e), tuple(e + fwd * 100.0), (0.0, 0.0, 1.0)]
        p.camera.view_angle = math.degrees(2 * math.atan(size[1] * step / 2))
        p.camera.clipping_range = (50.0, 6000.0)
        ids = _ids(np.asarray(p.screenshot(return_img=True)), len(names))
        deep = -np.asarray(p.get_image_depth(reset_camera_clipping_range=False))      # mm along the camera's axis
        p.close()
        rows, cols = np.indices(ids.shape)
        xn, yn = (cols + 0.5 - size[0] / 2) * step, (size[1] / 2 - rows - 0.5) * step
        ray = fwd + xn[..., None] * across + yn[..., None] * cam_up
        rise = np.arctan2(ray[..., 2], np.hypot(ray @ ahead, ray @ across))
        ids = np.where((rise >= b0) & (rise < b1) & np.isfinite(deep), ids, -1)
        deep = np.where(np.isfinite(deep), deep, 0.0)
        at = e + deep[..., None] * ray
        _tally(found, names, ids, (deep * step) ** 2, (at - c) @ across, at[..., 2])
    return _found(found)


# --- hero ------------------------------------------------------------------------------
MID_TRAVEL = None          # _posed: the carriage half way between the soft limits (the heroes and the carriage close-up)
HERO_FRONT, HERO_BACK = (0.62, -1.0, 0.30), (-0.70, 1.0, 0.34)   # front three-quarter, and from behind
HERO_SIZE = (1800, 2400)   # portrait; the long side is over 2000 px
HERO_ZOOM = 0.80           # the whole machine and its shadow inside the frame
FLOOR_RGB, SHADOW_RGB = (226, 229, 233), (38, 41, 46)


def _posed(meshes: dict, L, gap: float | None) -> dict:
    """The assembly's meshes with the carriage moved down until the jaws are `gap` apart
    (None: to mid-travel), and the belt redrawn for that height."""
    import assembly as A
    import params as P
    import vitamins as V
    cz = (L.soft_lo + L.soft_hi) / 2 if gap is None else L.upper_jaw_z0 - gap - P.SEAT_TOP - P.JAW_H
    cz = min(max(cz, L.soft_lo), L.soft_hi)
    dz = cz - L.soft_hi
    moving = set(A._moving_at_zero()) | {k for k in meshes if k.startswith("hw_moving_")}
    out = {k: (m.translate((0, 0, dz), inplace=False) if k in moving else m) for k, m in meshes.items()}
    if "belt" in out:
        out["belt"] = mesh(V.belt(cz))
    return out


def _erf(x: np.ndarray) -> np.ndarray:
    return np.vectorize(math.erf)(x)


def _floor(p: pv.Plotter, z: float, half: float, away=(0.0, 0.0)) -> None:
    """A floor that fades into the background, with the plinth's shadow in it: three blurred
    squares, one dark and sharp under the plinth, one soft round it, one wide and faint and
    pushed `away` from the key light. It is plain geometry with a colour and an alpha per
    vertex, so it renders the same on every machine (no shadow mapping)."""
    span, n = 2400.0, 600
    g = pv.Plane(center=(0.0, 0.0, z), direction=(0, 0, 1), i_size=span, j_size=span, i_resolution=n, j_resolution=n)
    x, y = g.points[:, 0], g.points[:, 1]

    def blob(sigma: float, grow: float, shift: float) -> np.ndarray:
        h, u, v = half + grow, x - away[0] * shift, y - away[1] * shift
        fx = 0.5 * (_erf((h - u) / sigma) + _erf((h + u) / sigma))
        fy = 0.5 * (_erf((h - v) / sigma) + _erf((h + v) / sigma))
        return fx * fy

    shade = 0.80 * blob(8.0, 0.0, 0.0) + 0.50 * blob(42.0, 12.0, 0.15) + 0.26 * blob(110.0, 30.0, 1.0)
    shade = np.clip(shade, 0.0, 1.0)[:, None]
    fade = np.clip((span / 2 - np.hypot(x, y)) / (span / 2 - 450.0), 0.0, 1.0) ** 1.5
    rgba = np.zeros((g.n_points, 4), np.uint8)
    rgba[:, :3] = (1 - shade) * np.array(FLOOR_RGB) + shade * np.array(SHADOW_RGB)
    rgba[:, 3] = (255 * fade).astype(np.uint8)
    p.add_mesh(g, scalars=rgba, rgba=True, lighting=False, show_scalar_bar=False)


KEY_TURN, KEY_ELEV = -38.0, 48.0      # the key light: this far round from the camera (degrees, to its left) and up
SHADOW_THROW = 110.0                  # how far the wide shadow is pushed away from it, mm
# Key, fill, rim: (turn from the camera, elevation, intensity). With the surface terms below a face
# square to the key comes out at about 0.9 of its own colour, so light grey reads as grey, not white.
HERO_LIGHTS = ((KEY_TURN, KEY_ELEV, 0.62), (55.0, 14.0, 0.36), (165.0, 35.0, 0.40))
HERO_AMBIENT, HERO_DIFFUSE = 0.36, 0.74


def _shadow_away(view) -> tuple[float, float]:
    """The floor direction pointing away from the key light, scaled to SHADOW_THROW."""
    a = math.atan2(view[1], view[0]) + math.radians(KEY_TURN)
    return (-math.cos(a) * SHADOW_THROW, -math.sin(a) * SHADOW_THROW)


def _three_lights(p: pv.Plotter, centre: np.ndarray, radius: float, view) -> None:
    """Key, fill and rim, placed relative to the camera's direction: the key high on the
    camera's left, the fill low on its right, the rim behind the machine."""
    d = np.array(view, float)
    az = math.atan2(d[1], d[0])

    def at(turn_deg: float, elev_deg: float) -> tuple:
        a, e = az + math.radians(turn_deg), math.radians(elev_deg)
        v = np.array([math.cos(a) * math.cos(e), math.sin(a) * math.cos(e), math.sin(e)])
        return tuple(centre + v * radius * 5.0)

    for turn, elev, intensity in HERO_LIGHTS:
        light = pv.Light(position=at(turn, elev), focal_point=tuple(centre), light_type="scene light",
                         intensity=intensity)
        light.positional = False
        p.add_light(light)


def _hero_shot(meshes: dict, path: Path, view, size, ssao: bool) -> np.ndarray:
    import params as P
    p = pv.Plotter(off_screen=True, window_size=size, lighting="none")
    p.set_background("#dfe2e6", top="#f7f8f9")
    solid = list(meshes.values())
    b = _bounds(solid)
    _three_lights(p, b.mean(axis=1), np.linalg.norm(b[:, 1] - b[:, 0]) / 2, view)
    for k, m in meshes.items():
        st = STYLE.get(kind(k), STYLE["alu"])
        shiny = st["metallic"] > 0.5
        p.add_mesh(m, color=st["color"], ambient=HERO_AMBIENT, diffuse=HERO_DIFFUSE, specular=0.45 if shiny else 0.10,
                   specular_power=40 if shiny else 10, smooth_shading=True, split_sharp_edges=True)
    _floor(p, P.BENCH_Z, P.PLINTH_HALF, _shadow_away(view))
    _camera(p, solid, view, zoom=HERO_ZOOM)
    if ssao:
        p.enable_ssao(radius=14.0, bias=0.6, kernel_size=160, blur=True)
    p.enable_anti_aliasing("ssaa")
    img = p.screenshot(str(path), return_img=True)
    p.close()
    return np.asarray(img)


def _hero(meshes: dict, path: Path, view, size=HERO_SIZE) -> None:
    """The machine on a desk. Ambient occlusion (SSAO) is used where the graphics driver
    gives a picture with it; if that pass fails or comes out blank, the shot is taken again
    without it."""
    try:
        img = _hero_shot(meshes, path, view, size, ssao=True)
        ok = img.size > 0 and float(img.std()) > 4.0
    except Exception:                             # noqa: BLE001
        ok = False
    if not ok:
        _hero_shot(meshes, path, view, size, ssao=False)


# --- exploded ----------------------------------------------------------------------------
# Each tray goes out along its own diagonal and down; what is fixed in it goes with it, and its
# lid goes out the same way and up, so every bay opens like a box with its contents inside. The
# rear-right bay goes further back than out, to leave the +X side to the motor and its turret.
_OUT, _DROP, _LIFT = 150, -70, 110
_FL, _FR, _RL, _RR = (-_OUT, -_OUT, _DROP), (_OUT, -_OUT, _DROP), (-_OUT, _OUT, _DROP), (90, 220, _DROP)
_SWITCH, _BRACKET = (-130, 0, 0), (-75, 0, 0)
EXPLODE = {
    "belt_clamp": (0, 35, 0), "lower_jaw": (0, -50, 30), "lower_knob": (-40, -50, 30), "lower_washers": (0, -40, 0), "lower_pins": (-30, -50, 30),
    "upper_grip": (0, -60, -25), "upper_jaw": (0, -60, -45), "upper_knob": (-40, -60, -45), "upper_washers": (0, -60, -25), "upper_pins": (-30, -60, -45),
    "carriage_plate": (0, -40, 0), "mgn_carriage": (0, -15, 0), "rail": (0, -25, 0),
    "motor_bracket": (70, -30, 30), "motor_plate": (120, -30, 30), "motor": (170, -30, 30), "drive_pulley": (40, -30, 30),
    "motor_lead_arm": (170, 10, 30), "motor_cover": (300, -30, 30),
    "idler_bracket": (70, 0, 0), "idler_guard": (70, 0, -30), "encoder_ring": (118, 0, 0), "encoder_plate": (130, 0, 0), "encoder": (170, 0, 0),
    "idler_pulley": (40, 0, 0), "idler_shaft": (110, 0, 0), "bearings": (70, 0, 0), "coupler": (130, 0, 0),
    "encoder_cover": (300, 0, 0),
    "endstop_esd_lo": _BRACKET, "endstop_soft_lo": _BRACKET, "endstop_soft_hi": _BRACKET, "endstop_esd_hi": _BRACKET,
    "switch_soft_lo": _SWITCH, "switch_esd_lo": _SWITCH, "switch_soft_hi": _SWITCH, "switch_esd_hi": _SWITCH,
    "top_plate_nx": (-60, 0, 0), "arm": (0, 0, 60), "arm_bracket": (0, 40, 40), "cable_cover": (0, 110, 40),
    "cell_plate": (0, -30, 60), "lead_clamp": (0, -30, 30), "load_cell": (0, -30, 40),
    "ds2_carrier": (0, 0, 115), "board": (0, 0, 135), "head_cap": (0, 0, 210),
    "lid_fl": (-_OUT, -_OUT, _LIFT), "lid_fr": (_OUT, -_OUT, _LIFT), "lid_rl": (-_OUT, _OUT, _LIFT),
    "lid_rr": (_RR[0], _RR[1], _LIFT), "lead_grommet": (_RR[0], _RR[1], _LIFT + 40),      # over its slot in that lid
    "tray_fl": _FL, "tray_fr": _FR, "tray_rl": _RL, "tray_rr": _RR,
    "drip_tray": (0, -330, _DROP), "ballast": (0, 0, -150), "ballast_top": (0, 0, 60), "foot_hood": (0, 120, 60),
    "end_closure_px": (330, 60, _DROP), "end_closure_nx": (-330, 0, _DROP), "end_closure_py": (0, 330, _DROP),
    "end_closure_ny": (0, -250, _DROP),
    # bay contents travel with their trays
    "edge_board": _RL, "p2_module": _RL, "usb_block": _RL, "usb_plate": _RL, "prop_plug": _RL, "rl_carrier": _RL,
    "ctrl_adapter": _RL, "dcdc_5v": _RL, "dcdc_12v": _RL,
    "driver": _RR, "k1_relay": _RR, "f1_fuse": _RR, "f2_fuse": _RR, "din_rail": _RR, "din_washers": _RR, "dc_inlet": _RR,
    "jack_block": _RR, "r_inrush": _RR,
    "wagos": _RR, "wago_holder": _RR,
    "estop": _FR, "estop_block": _FR, "estop_legend": _FR,
    "reset_button": _FL, "reset_block": _FL, "rocker": _FL,
    "foot_fl": (-_OUT, -_OUT, _DROP - 30), "foot_fr": (_OUT, -_OUT, _DROP - 30),
    "foot_rl": (-_OUT, _OUT, _DROP - 30), "foot_rr": (_RR[0], _RR[1], _DROP - 30),
    "foot_pad_fl": (-_OUT, -_OUT, _DROP - 55), "foot_pad_fr": (_OUT, -_OUT, _DROP - 55),
    "foot_pad_rl": (-_OUT, _OUT, _DROP - 55), "foot_pad_rr": (_RR[0], _RR[1], _DROP - 55),
}


def _exploded(meshes: dict, path: Path) -> None:
    p = _plotter((1800, 1800))
    moved = {}
    for k, m in meshes.items():
        if k == "belt" or k.startswith("hw_") or _is_cable(k):
            continue
        moved[k] = m.translate(EXPLODE.get(k, (0, 0, 0)), inplace=False)
        _add(p, k, moved[k])
    _camera(p, list(moved.values()), (0.6, -1.0, 0.95), zoom=1.08)      # from above, so the rear-left bay is not behind the column
    _shot(p, path, "Exploded: charcoal and light-grey parts are printed; silver, black and coloured parts are bought")


# --- print plates ------------------------------------------------------------------------
BED = 220.0                # requirement 18
BED_MARGIN = 5.0           # between a part and the bed's edge
BED_GAP = 8.0              # between parts on a bed
BED_COLOUR = "#d9dde2"     # light, so the charcoal parts stand out


def pack_beds(sizes: dict[str, tuple[float, float]], qty: dict[str, int]) -> list[list[tuple[str, float, float]]]:
    """Lay QTY of each part (name -> its footprint's width and depth on the bed) onto beds,
    largest footprint first, in rows, BED_MARGIN inside each bed's edges and BED_GAP apart:
    for each bed, (name, x, y) of each part's near corner."""
    lo, hi = BED_MARGIN, BED - BED_MARGIN
    beds, bed, x, y, row_h = [], [], lo, lo, 0.0
    for name in sorted(sizes, key=lambda n: -sizes[n][0] * sizes[n][1]):
        w, d = sizes[name]
        assert max(w, d) <= hi - lo, f"{name} leaves no margin on the bed"
        for _ in range(qty.get(name, 1)):
            if x + w > hi:
                x, y, row_h = lo, y + row_h + BED_GAP, 0.0
            if y + d > hi:
                beds.append(bed)
                bed, x, y, row_h = [], lo, lo, 0.0
            bed.append((name, x, y))
            x += w + BED_GAP
            row_h = max(row_h, d)
    beds.append(bed)
    return beds


def _print_plates(laid: dict, path: Path) -> None:
    """One of each printed part (QTY of each) on 220 mm beds as pack_beds lays them, the beds
    in a grid, looked at straight down: a part's outline is its footprint on the bed. Each
    part is drawn in its own colour, so the two grey prints show as grey."""
    from assembly import QTY
    bounds = {n: np.array(m.bounds).reshape(3, 2) for n, m in laid.items()}
    beds = pack_beds({n: (b[0, 1] - b[0, 0], b[1, 1] - b[1, 0]) for n, b in bounds.items()}, QTY)
    cols = math.ceil(math.sqrt(len(beds)))
    rows = math.ceil(len(beds) / cols)
    pitch = BED + 24.0
    view_w, view_h = cols * pitch + 24.0, rows * pitch + 70.0            # what the camera sees, mm
    p = _plotter((2000, int(2000 * view_h / view_w)))
    allm = []
    for i, bed in enumerate(beds):
        ox, oy = (i % cols) * pitch, -(i // cols) * pitch
        plate = pv.Box(bounds=(ox, ox + BED, oy, oy + BED, -2, 0))
        p.add_mesh(plate, color=BED_COLOUR, ambient=0.5, diffuse=0.5)
        p.add_mesh(plate.extract_feature_edges(feature_angle=35), color="#9aa1a8", line_width=1.0)
        allm.append(plate)
        for name, x, y in bed:
            b = bounds[name]
            mm = laid[name].translate((ox + x - b[0, 0], oy + y - b[1, 0], 0), inplace=False)
            _add(p, name, mm)
            allm.append(mm)
    _camera(p, allm, (0.0, 0.0, 1.0), up=(0, 1, 0))
    p.camera.parallel_projection = True                      # a square grid, not a keystone
    p.camera.parallel_scale = view_h / 2
    n = sum(len(b) for b in beds)
    _shot(p, path, f"Print plates: {n} parts on {len(beds)} beds of {BED:.0f} mm, as they print, no supports, "
                   f"{BED_MARGIN:.0f} mm inside each bed's edges")


# --- wiring diagram ------------------------------------------------------------------------
GHOSTED = ("motor_cover", "encoder_cover", "head_cap", "cable_cover")   # covers the cables run under: drawn as glass
UNDRAWN = ("slot_covers", "belt")                                        # ...and what would only hide them
# A run's class (harness.Run.kind) is what requirement 67 keeps apart: the quiet signals from the motor's current.
CABLE_COLOURS = {"signal": "#1f77b4", "motor": "#e4572e", "logic": "#2ca25f", "outside": "#8e6bbf"}
CABLE_LEGEND = {"signal": "load cell, force, encoder", "motor": "motor phases, 24 V motor branch",
                "logic": "switches, controls, logic feeds", "outside": "24 V lead, USB cables"}
GHOST = dict(color="#aab2bb", opacity=0.16)
BODY = dict(color="#c9ced4", ambient=0.45, diffuse=0.6, specular=0.05)   # the machine behind the cables: pale, flat


def cable_run(name: str):
    """The harness.Run a cable part stands for."""
    return next(r for r in _runs().RUNS if r.part == name)


def cable_colour(name: str) -> str:
    """The wiring view's colour for a cable part: its run's class."""
    return CABLE_COLOURS[cable_run(name).kind]


def _harness_scene(p: pv.Plotter, shown: dict) -> list:
    drawn = []
    for k, m in shown.items():
        if _is_cable(k):
            p.add_mesh(m, color=cable_colour(k), ambient=0.5, diffuse=0.7, specular=0.1, smooth_shading=True)
        elif k in GHOSTED:
            p.add_mesh(m, **GHOST)
        else:
            p.add_mesh(m, smooth_shading=True, split_sharp_edges=True, **BODY)
            e = m.extract_feature_edges(feature_angle=35, boundary_edges=False, non_manifold_edges=False,
                                        manifold_edges=False)
            if e.n_points:
                p.add_mesh(e, color="#7d858e", line_width=0.8, opacity=0.5)
        drawn.append(m)
    return drawn


def _harness(meshes: dict, L, path: Path) -> None:
    """The harness (requirement 63): every cable in its class's colour on a pale machine, the
    lids and cover strips off and the covers as glass. Left: the whole machine from behind.
    Right: the bays from above, each run labelled with its ID."""
    cables = sorted(k for k in meshes if _is_cable(k))
    shown = {k: m for k, m in meshes.items()
             if not _is_lid(k) and k not in UNDRAWN and not k.startswith("hw_")}
    p = pv.Plotter(off_screen=True, window_size=(2800, 1700), shape=(1, 2), lighting="light kit", border=False)
    p.enable_anti_aliasing("ssaa")
    p.subplot(0, 0)
    p.set_background("#f4f5f7")
    _camera(p, _harness_scene(p, shown), (-0.75, 1.0, 0.45), zoom=0.82)
    p.add_text("Wiring: lids and cover strips off, covers as glass", position="upper_left", font_size=12, color="#1d1f23")
    p.add_legend([[f"{k}: {CABLE_LEGEND[k]}", c] for k, c in CABLE_COLOURS.items()], bcolor="#ffffff", border=False,
                 size=(0.42, 0.11), loc="center left", face="rectangle")
    p.subplot(0, 1)
    p.set_background("#f4f5f7")
    bays = _window(shown, (-180, -180, -65), (180, 200, 70))
    _camera(p, _harness_scene(p, bays), (-0.12, 0.35, 1.0), zoom=0.86)
    pts = [bays[k].points[len(bays[k].points) // 2] for k in cables if k in bays]
    txt = [cable_run(k).id for k in cables if k in bays]
    if pts:
        p.add_point_labels(np.array(pts), txt, font_size=16, point_size=1, shape_color="#ffffff", shape_opacity=0.85,
                           margin=3, always_visible=True, text_color="#1d1f23")
    p.screenshot(str(path))
    p.close()


# --- close-ups of the joints (requirement 62) ----------------------------------------------
def _seams(meshes: dict, L, path: Path) -> None:
    """Two close-ups where the reveals between housing parts show, the carriage at mid-travel
    and out of both. Left: the deck round the column's foot (lid to lid, lid to column, the
    turret on the deck and beside the column, the drip tray). Right: the head from below and
    in front, as a seated eye has it (cap, pod, saddle, top plate and cable cover). Nothing is
    cut away: each picture is the whole machine, framed on a box round its subject."""
    c = L.column_h
    p = pv.Plotter(off_screen=True, window_size=(2800, 1500), shape=(1, 2), lighting="light kit", border=False)
    p.enable_anti_aliasing("ssaa")
    takes = (((-95, 150, -110, 60, 20, 150), (-0.55, -1.0, 0.95), 1.25, "lower_left", "#f4f5f7",     # on the dark deck
              "Deck at the column's foot: 1 mm reveals, flush faces"),
             ((-75, 150, -140, 85, c - 95, c + 85), (0.62, -1.0, -0.52), 1.2, "upper_left", "#1d1f23",
              "Head from below: cap, pod, saddle, top plate and cable cover stand 1 mm apart"))
    for i, (frame, view, zoom, corner, ink, title) in enumerate(takes):
        p.subplot(0, i)
        p.set_background("#e9ebee", top="#fbfbfc")
        for k, m in meshes.items():
            _add(p, k, m)
        _camera(p, [pv.Box(bounds=frame)], view, zoom=zoom)
        p.add_text(title, position=corner, font_size=12, color=ink)
    p.screenshot(str(path))
    p.close()


def _head_cord(meshes: dict, L, path: Path) -> None:
    """The head close up, where the encoder's cord turns off its gland in the pod, comes down at
    the pod's rim and goes round the column's edge inside the cable cover, into its +X wall
    through a rebate that the wall bulges out round, to the back slot.
    Left: front three-quarter. Middle: from behind. Right: from behind again with the covers as
    glass, the cord in its colour."""
    c = L.column_h
    frame = (-95, 150, -110, 75, c - 130, c + 85)
    near = {k: m for k, m in meshes.items() if k not in UNDRAWN}
    p = pv.Plotter(off_screen=True, window_size=(3300, 1400), shape=(1, 3), lighting="light kit", border=False)
    p.enable_anti_aliasing("ssaa")
    takes = ((0.85, -1.0, 0.45), "Head, front three-quarter"), ((-0.7, 1.0, 0.35), "Head from behind")
    for i, (view, title) in enumerate(takes):
        p.subplot(0, i)
        p.set_background("#e9ebee", top="#fbfbfc")
        for k, m in near.items():
            if not _is_cable(k):
                _add(p, k, m)
        _camera(p, [pv.Box(bounds=frame)], view, zoom=1.25)
        p.add_text(title, position="upper_left", font_size=12, color="#1d1f23")
    p.subplot(0, 2)
    p.set_background("#f4f5f7")
    _harness_scene(p, {k: m for k, m in _window(near, frame[::2], frame[1::2]).items() if not k.startswith("hw_")})
    _camera(p, [pv.Box(bounds=frame)], takes[1][0], zoom=1.25)
    p.add_text("Behind, covers as glass: the encoder's cord", position="upper_left", font_size=12, color="#1d1f23")
    p.screenshot(str(path))
    p.close()


# --- from a chair --------------------------------------------------------------------------
SEATED_UP, SEATED_OUT = 450.0, 700.0   # a seated eye: this far above the desk, this far from the column's axis
SEATED_VIEW = 30.0                     # degrees round from straight in front, to the right: the picture's eye


def seated_eye(turn: float) -> tuple[float, float, float]:
    """Where a seated eye is, `turn` degrees round the column from straight in front of it
    (positive: to the machine's right)."""
    import params as P
    a = math.radians(turn)
    return (SEATED_OUT * math.sin(a), -SEATED_OUT * math.cos(a), P.BENCH_Z + SEATED_UP)


def _seated(meshes: dict, L, path: Path) -> None:
    """The machine as its owner has it from a chair, front-right: the whole of it (left), and
    the head he looks up into (right), both in perspective from the one eye point."""
    import params as P
    eye = np.array(seated_eye(SEATED_VIEW))
    solid = list(meshes.values())
    b = _bounds(solid)
    mid = b.mean(axis=1)
    c = L.column_h
    # the whole machine: the camera is pitched half way between its highest and its lowest corner as the eye has them
    rel = np.array([[x, y, z] for m in solid for x in m.bounds[0:2] for y in m.bounds[2:4] for z in m.bounds[4:6]]) - eye
    rise = np.arctan2(rel[:, 2], np.hypot(rel[:, 0], rel[:, 1]))
    pitch, reach = (rise.max() + rise.min()) / 2, np.hypot(mid[0] - eye[0], mid[1] - eye[1])
    whole = np.array([mid[0], mid[1], eye[2] + reach * math.tan(pitch)])
    p = pv.Plotter(off_screen=True, window_size=(2600, 1800), shape=(1, 2), lighting="none", border=False)
    takes = ((whole, math.degrees(rise.max() - rise.min()) + 4.0,
              f"From a chair: the eye {SEATED_UP:.0f} mm above the desk, {SEATED_OUT:.0f} mm from the column, "
              f"{SEATED_VIEW:.0f} degrees to the right"),
             (np.array([15.0, -25.0, c + 5.0]), 24.0, "The same eye, looking up into the head"))
    for i, (aim, angle, title) in enumerate(takes):
        p.subplot(0, i)
        p.set_background("#dfe2e6", top="#f7f8f9")
        view = eye - aim
        _three_lights(p, mid, np.linalg.norm(b[:, 1] - b[:, 0]) / 2, view)
        for k, m in meshes.items():
            st = STYLE.get(kind(k), STYLE["alu"])
            shiny = st["metallic"] > 0.5
            p.add_mesh(m, color=st["color"], ambient=HERO_AMBIENT, diffuse=HERO_DIFFUSE, specular=0.45 if shiny else 0.10,
                       specular_power=40 if shiny else 10, smooth_shading=True, split_sharp_edges=True)
        _floor(p, P.BENCH_Z, P.PLINTH_HALF, _shadow_away(view))
        p.camera_position = [tuple(eye), tuple(aim), (0.0, 0.0, 1.0)]
        p.camera.view_angle = angle
        p.camera.clipping_range = (50.0, 6000.0)
        p.add_text(title, position="upper_left", font_size=12, color="#1d1f23")
    p.enable_anti_aliasing("ssaa")
    p.screenshot(str(path))
    p.close()
