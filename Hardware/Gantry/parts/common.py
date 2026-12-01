"""Shared helpers for the printed parts: directions, nut slot sizes, side-entry nut slots."""

import math

from build123d import Part

from geom import box, hex_corner
from hardware import Fastener as F
import params as P

X, Y, Z = (1, 0, 0), (0, 1, 0), (0, 0, 1)
NX, NY, NZ = (-1, 0, 0), (0, -1, 0), (0, 0, -1)
H = P.HALF
TRAP = 0.3                                       # a nut trap's clearance over the nut's size across flats


def nut_slot(size: str) -> float:
    """How deep a nut's trap or slot is along its screw: the nut, and 0.4 to slide it in."""
    return P.NUT_H[size] + 0.4


def _side_slot_x(x0: float, y_from: float, y_to: float, z: float, size: str) -> Part:
    """A nut slot for a screw along X, entered from the side (Y): the nut slides in flats
    up and down and can't turn. x0 is the nut's near face."""
    t = nut_slot(size)
    h = P.NUT_AF[size] + TRAP
    r = hex_corner(h)                                        # the nut's corner, past the screw centre
    inner = y_from - math.copysign(r, y_to - y_from)
    y0, y1 = sorted((inner, y_to))
    return box(x0, x0 + t, y0, y1, z - h / 2, z + h / 2)


def _with(part: Part, fasteners: list[F]) -> Part:
    """`part` carrying its screws in `.fasteners` (hardware.Fastener), for the renders, the tests and the buy list."""
    part.fasteners = fasteners
    return part

