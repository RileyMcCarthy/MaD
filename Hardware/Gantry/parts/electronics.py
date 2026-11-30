"""Electronics. Stage 2: the driver cradle on the column's back is gone. The TB6600 lies
fins-down in the plinth's RR bay (params.TB6600_BOX), on ribs and end blocks that the
console module adds to that tray, held by two zip ties through four printed arches on the
floor (no tie passes under the plinth). Its pose is vitamins_console.tb6600() (the real
models/tb6600 STEP)."""

from build123d import Part

import vitamins_console as VC

PRINT_UP: dict = {}
QTY: dict = {}
KIND = {"driver": "dark"}


def assembly_parts(L) -> dict[str, Part]:
    return {"driver": VC.tb6600()}


def print_parts(L) -> dict[str, Part]:
    return {}
