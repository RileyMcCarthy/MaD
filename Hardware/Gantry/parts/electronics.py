"""Electronics: the TB6600 driver. It lies fins-down in the plinth's RR bay
(params.TB6600_BOX), on ribs and end blocks that the console module adds to that tray, held
by two zip ties through four printed arches on the floor, so no tie passes under the plinth.
Its pose is vitamins_console.tb6600() (the maker's models/tb6600 STEP). Nothing here is
printed."""

from build123d import Part

import vitamins_console as VC

PRINT_UP: dict = {}
QTY: dict = {}
KIND = {"driver": "dark"}


def assembly_parts(L) -> dict[str, Part]:
    """The TB6600 in its bay."""
    return {"driver": VC.tb6600()}


def print_parts(L) -> dict[str, Part]:
    """None: the driver's mounts are part of the RR tray (console.tray_features)."""
    return {}
