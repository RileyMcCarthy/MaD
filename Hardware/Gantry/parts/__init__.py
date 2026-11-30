"""The printed parts, built where they sit in the machine.

Every part is a B-rep solid (build123d on OpenCascade), exported as STEP for CAD
and as STL for the slicer. Each prints without support in the orientation
`PRINT_UP` gives (the assembly direction that points up on the printer).
Everything that meets the 40x40 extrusion does so with an M5 screw (the rail: M3) into
a slot-8 T-nut in its centre slot: nothing is tapped. Each part lists its screws in
`.fasteners` (hardware.py), so the renders show them, the tests check them and the
buy list counts them.

One module per area, so they can be worked on independently:
grip, carriage, drive, endstops, top, frame, plinth, console, electronics (+ common helpers).
Each gives assembly_parts(L) (what stands in the machine) and print_parts(L) (what is
printed). Two prints are tools and stand in no assembly: the rail jig (frame) and the
alignment gauge (grip).
"""

from .common import *            # noqa: F401,F403
from .common import _nut, _side_slot_x, _with  # noqa: F401
from .grip import *              # noqa: F401,F403
from .grip import _grip_fasteners, _placed_fasteners, _teeth  # noqa: F401
from .carriage import *          # noqa: F401,F403
from .carriage import _fin       # noqa: F401
from .drive import *             # noqa: F401,F403
from .endstops import *          # noqa: F401,F403
from .top import *               # noqa: F401,F403
from .frame import *             # noqa: F401,F403
from .frame import _side_plate   # noqa: F401
from .electronics import *       # noqa: F401,F403

X, Y, Z = (1, 0, 0), (0, 1, 0), (0, 0, 1)
NX, NY, NZ = (-1, 0, 0), (0, -1, 0), (0, 0, -1)

from . import carriage as _carriage, drive as _drive, electronics as _electronics, endstops as _endstops
from . import frame as _frame, grip as _grip, top as _top
from . import console as _console, plinth as _plinth

# Modules that contribute to the machine. Static ones provide assembly_parts(L); all
# provide print_parts(L), PRINT_UP, QTY and KIND (render material per part name).
STATIC_MODULES = [_frame, _endstops, _top, _grip, _electronics, _plinth, _console]
DRIVE_MODULE = _drive
MOVING_MODULE = _carriage
ALL_MODULES = STATIC_MODULES + [_drive, _carriage]

PRINT_UP = {k: v for m in ALL_MODULES for k, v in m.PRINT_UP.items()}
QTY = {k: v for m in ALL_MODULES for k, v in m.QTY.items()}
KIND = {k: v for m in ALL_MODULES for k, v in m.KIND.items()}
