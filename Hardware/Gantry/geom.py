"""Small constructors in assembly coordinates (mm), so parts read like the layout."""

import math

from build123d import Align, Axis, Box, Cylinder, Part, Plane, Polygon, Pos, Rot, extrude, fillet

MIN3 = (Align.MIN, Align.MIN, Align.MIN)


def box(x0: float, x1: float, y0: float, y1: float, z0: float, z1: float) -> Part:
    """Axis-aligned box between two corners."""
    return Pos(min(x0, x1), min(y0, y1), min(z0, z1)) * Box(
        abs(x1 - x0), abs(y1 - y0), abs(z1 - z0), align=MIN3
    )


def cyl_x(x0: float, x1: float, y: float, z: float, d: float) -> Part:
    """Cylinder along X from x0 to x1, axis through (y, z)."""
    return Pos((x0 + x1) / 2, y, z) * Rot(0, 90, 0) * Cylinder(d / 2, abs(x1 - x0))


def cyl_y(y0: float, y1: float, x: float, z: float, d: float) -> Part:
    """Cylinder along Y from y0 to y1, axis through (x, z)."""
    return Pos(x, (y0 + y1) / 2, z) * Rot(90, 0, 0) * Cylinder(d / 2, abs(y1 - y0))


def cyl_z(z0: float, z1: float, x: float, y: float, d: float) -> Part:
    """Cylinder along Z from z0 to z1, axis through (x, y)."""
    return Pos(x, y, (z0 + z1) / 2) * Cylinder(d / 2, abs(z1 - z0))


def slot_x(x0: float, x1: float, y: float, z0: float, z1: float, d: float) -> Part:
    """A through slot along X (bolt axis), elongated in Z from z0 to z1."""
    s = cyl_x(x0, x1, y, z0, d) + cyl_x(x0, x1, y, z1, d)
    if z1 > z0:
        s += box(x0, x1, y - d / 2, y + d / 2, z0, z1)
    return s


def hex_x(x0: float, x1: float, y: float, z: float, af: float) -> Part:
    """Hex nut pocket along X, a vertex up (prints without support with X vertical)."""
    face = Plane.YZ.offset(min(x0, x1)) * Polygon(*_hex(af), align=None)
    solid = extrude(face, amount=abs(x1 - x0))
    return Pos(0, y, z) * solid


def hex_y(y0: float, y1: float, x: float, z: float, af: float) -> Part:
    """Hex nut pocket along Y, a vertex up."""
    face = Plane.XZ.offset(-min(y0, y1)) * Polygon(*_hex(af), align=None)
    solid = extrude(face, amount=-abs(y1 - y0))
    return Pos(x, 0, z) * solid


def soften(part: Part, r: float, axis: str = "Z") -> Part:
    """Round the outer corner edges that run along `axis` (the print's vertical
    edges), the ones you see and hold. Inner corners stay sharp: filleting them
    leaves OCCT unable to cut holes through the result."""
    ax = {"X": Axis.X, "Y": Axis.Y, "Z": Axis.Z}[axis]
    i = "XYZ".index(axis)
    bb = part.bounding_box()
    lo, hi = tuple(bb.min), tuple(bb.max)
    others = [k for k in range(3) if k != i]

    def on_corner(e) -> bool:
        c = tuple(e.center())
        return all(abs(c[k] - lo[k]) < 1e-6 or abs(c[k] - hi[k]) < 1e-6 for k in others)

    edges = [e for e in part.edges().filter_by(ax) if e.length > 3 * r and on_corner(e)]
    if not edges:
        return part
    try:
        out = fillet(edges, r)
        return out if out.is_valid else part
    except Exception:
        return part


def _hex(af: float) -> list[tuple[float, float]]:
    r = af / math.sqrt(3)
    return [(r * math.cos(math.radians(30 + 60 * k)), r * math.sin(math.radians(30 + 60 * k))) for k in range(6)]


def bore(axis: str, a0: float, a1: float, c1: float, c2: float, d: float,
         up: tuple[float, float, float] | None = None) -> Part:
    """A hole along `axis` ('x', 'y' or 'z') from a0 to a1, through (c1, c2) in the
    other two axes (in x, y, z order). If the part prints with `up` across the hole,
    the hole gets a 45-degree teardrop roof toward `up`, so it needs no support."""
    r = d / 2
    if axis == "x":
        hole = cyl_x(a0, a1, c1, c2, d)
        lo, hi = (min(a0, a1), max(a0, a1))
        square = Pos((lo + hi) / 2, c1, c2) * Rot(45, 0, 0) * Box(hi - lo, d, d)
        centre = (None, c1, c2)
    elif axis == "y":
        hole = cyl_y(a0, a1, c1, c2, d)
        lo, hi = (min(a0, a1), max(a0, a1))
        square = Pos(c1, (lo + hi) / 2, c2) * Rot(0, 45, 0) * Box(d, hi - lo, d)
        centre = (c1, None, c2)
    else:
        hole = cyl_z(a0, a1, c1, c2, d)
        lo, hi = (min(a0, a1), max(a0, a1))
        square = Pos(c1, c2, (lo + hi) / 2) * Rot(0, 0, 45) * Box(d, d, hi - lo)
        centre = (c1, c2, None)
    if up is None or abs(up["xyz".index(axis)]) > 0.5:
        return hole
    k = [i for i in range(3) if abs(up[i]) > 0.5][0]
    s = 1 if up[k] > 0 else -1
    span = []
    for i in range(3):
        if i == "xyz".index(axis):
            span += [lo, hi]
        elif i == k:
            c = centre[i]
            span += sorted((c + s * r / math.sqrt(2), c + s * d))   # roof above the tangent points
        else:
            c = centre[i]
            span += [c - d, c + d]
    return hole + (square & box(*span))


def rprism(plane: Plane, pts: list[tuple[float, float]], r: float, amount: float) -> Part:
    """A rounded-corner profile drawn on `plane` and extruded `amount` along its normal.
    Rounding in 2D is exact and never trips OCCT the way 3D fillets can."""
    face = Polygon(*pts, align=None)
    if r > 0:
        face = fillet(face.vertices(), r)
    return extrude(plane * face, amount=amount, dir=plane.z_dir)    # direction fixed, whatever the winding


def hex_z(z0: float, z1: float, x: float, y: float, af: float) -> Part:
    """Hex nut pocket along Z, flats parallel to X."""
    face = Plane.XY.offset(min(z0, z1)) * Polygon(*_hex(af), align=None)
    return Pos(x, y, 0) * extrude(face, amount=abs(z1 - z0))
