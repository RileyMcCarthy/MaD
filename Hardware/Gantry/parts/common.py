"""Shared helpers for the printed parts: directions, nut traps, side slots."""

from build123d import Part

from geom import box, hex_x, hex_y, hex_z
from hardware import Fastener as F
import math
import params as P

X, Y, Z = (1, 0, 0), (0, 1, 0), (0, 0, 1)
NX, NY, NZ = (-1, 0, 0), (0, -1, 0), (0, 0, -1)
H = P.HALF
TRAP = 0.3                                       # nut trap clearance


def _nut(axis: str, face: float, inward: int, c1: float, c2: float, size: str, depth: float | None = None) -> Part:
    depth = depth or P.NUT_H[size] + 0.4
    af = P.NUT_AF[size] + TRAP
    a0, a1 = sorted((face, face + inward * depth))
    return {"x": hex_x, "y": hex_y, "z": hex_z}[axis](a0, a1, c1, c2, af)


def _side_slot_x(x0: float, y_from: float, y_to: float, z: float, size: str) -> Part:
    """A nut slot for a screw along X, entered from the side (Y): the nut slides in flats
    up and down and can't turn. x0 is the nut's near face."""
    t = P.NUT_H[size] + 0.4
    h = P.NUT_AF[size] + TRAP
    r = (P.NUT_AF[size] + TRAP) / math.sqrt(3)               # the nut's corner, past the screw centre
    inner = y_from - math.copysign(r, y_to - y_from)
    y0, y1 = sorted((inner, y_to))
    return box(x0, x0 + t, y0, y1, z - h / 2, z + h / 2)


def _with(part: Part, fasteners: list[F]) -> Part:
    part.fasteners = fasteners
    return part

