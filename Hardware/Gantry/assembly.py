"""Lay the machine out, check it, export it.

The carriage's travel is measured, not declared: bisection finds the highest and
lowest carriage heights at which nothing clashes. The endstops, the upper grip,
the load cell and the column height all follow from that.

    .venv/bin/python assembly.py          # out/: STL + STEP per printed part, machine.step, renders
"""

from dataclasses import dataclass, replace
from functools import lru_cache
from pathlib import Path

from build123d import Compound, Part, Pos, Rot

import hardware as HW
import params as P
import parts
import vitamins as V

OUT = Path(__file__).parent / "out"

# Touching by design: the shaft runs in its bearings, pulley and coupler; the encoder
# shaft sits in the coupler; the motor shaft in its pulley.
ALLOWED = {frozenset(p) for p in [
    ("idler_shaft", "bearings"), ("idler_shaft", "idler_pulley"), ("idler_shaft", "coupler"),
    ("coupler", "encoder"), ("motor", "drive_pulley"), ("rail", "mgn_carriage"),
]}


def _bounds(p: Part) -> tuple[float, float, float, float, float, float]:
    """The part's bounding box: (x0, y0, z0, x1, y1, z1)."""
    bb = p.bounding_box()
    return (bb.min.X, bb.min.Y, bb.min.Z, bb.max.X, bb.max.Y, bb.max.Z)


BOX_MARGIN = 0.05      # two parts whose boxes stand further apart than this cannot overlap: skip the boolean


def _apart(a, b) -> bool:
    """Two _bounds boxes stand more than BOX_MARGIN apart along some axis."""
    return any(a[i + 3] + BOX_MARGIN < b[i] or b[i + 3] + BOX_MARGIN < a[i] for i in range(3))


def clashes(a: dict[str, Part], b: dict[str, Part], tol: float = 1e-3) -> list[tuple[str, str, float]]:
    """Every pair (one part from a, one from b) that overlaps by more than tol mm3.
    Bounding boxes are compared first, so only neighbours pay for a boolean."""
    box_a = {n: _bounds(p) for n, p in a.items()}
    box_b = box_a if b is a else {n: _bounds(p) for n, p in b.items()}
    out, seen = [], set()
    for na, pa in a.items():
        for nb, pb in b.items():
            key = frozenset((na, nb))
            if na == nb or key in ALLOWED or key in seen:
                continue
            seen.add(key)
            if _apart(box_a[na], box_b[nb]):
                continue
            v = (pa & pb).volume
            if v > tol:
                out.append((na, nb, round(v, 2)))
    return out


@lru_cache(maxsize=1)
def _moving_at_zero() -> dict[str, Part]:
    """The carriage and everything it carries, built at carriage centre z = 0."""
    return parts.MOVING_MODULE.moving_parts_at_zero()


def moving_parts(cz: float) -> dict[str, Part]:
    """Built once at cz = 0 and moved: the carriage parts don't change shape with height."""
    return {k: Pos(0, 0, cz) * v for k, v in _moving_at_zero().items()}


def moving_fasteners(cz: float) -> list[HW.Fastener]:
    """The screws of the moving parts, with the carriage at cz."""
    return [HW.moved(f, dz=cz) for p in _moving_at_zero().values() for f in getattr(p, "fasteners", [])]


@lru_cache(maxsize=1)
def _drive_cached() -> dict[str, Part]:
    """The drive ends as the travel sweep sees them: built once, before the layout exists."""
    return parts.DRIVE_MODULE.assembly_parts()


@dataclass(frozen=True)
class Layout:
    """The heights the machine is laid out at, all found by layout() from the travel sweep."""
    hard_lo: float           # carriage centre where something would first touch
    hard_hi: float           # ... and at the top
    esd_lo: float            # where the ESD switches trip (motor power cut)
    esd_hi: float
    soft_lo: float           # where the soft-limit switches trip (firmware stops)
    soft_hi: float
    upper_jaw_z0: float      # the upper grip's jaws: their bottom
    cell_z0: float           # the load cell's underside
    column_h: float          # the column's length, foot to the arm's underside

    @property
    def soft_travel(self) -> float:
        """Travel between the soft limits (requirement 2)."""
        return self.soft_hi - self.soft_lo

    # Switch roller heights. The flank (x = FIN_X0) ends FIN_HALF_Z - FIN_RAMP
    # from the carriage centre; a roller whose axle is level with that edge has its crown on
    # the flank, i.e. it is fully pushed (LEVER_REACH, past the operating point). So the
    # declared trip heights soft_*/esd_* are where each roller reaches FULL push; the switch
    # itself operates up to ~2 mm before that (at SW_PT of displacement, on the ramp).
    @property
    def reach(self) -> float:
        """Carriage centre -> roller axle at the declared trip: the flank's end."""
        return P.FIN_HALF_Z - P.FIN_RAMP

    def switch_z(self, which: str) -> float:
        """Roller axle height of switch `which` (soft_lo, esd_lo, soft_hi, esd_hi)."""
        r = self.reach
        return {"soft_lo": self.soft_lo - r, "esd_lo": self.esd_lo - r,
                "soft_hi": self.soft_hi + r, "esd_hi": self.esd_hi + r}[which]


@lru_cache(maxsize=1)
def layout(step: float = 0.25) -> Layout:
    """Bisect, to `step`, for the lowest and highest carriage heights at which nothing clashes
    with the drive ends (the hard stops); the switches trip SW_COAST and SW_STACK inside them,
    and the upper grip, the cell and the column stand on the top hard stop."""
    stat = _drive_cached()

    def free(cz: float) -> bool:
        return not clashes(moving_parts(cz), stat)

    def search(good: float, bad: float) -> float:
        while abs(bad - good) > step:
            m = (good + bad) / 2
            good, bad = (m, bad) if free(m) else (good, m)
        return good

    mid = (P.MOTOR_Z + P.IDLER_Z) / 2
    assert free(mid), "the carriage clashes at mid-travel"
    lo, hi = search(mid, P.MOTOR_Z), search(mid, P.IDLER_Z)
    esd_lo, esd_hi = lo + P.SW_COAST, hi - P.SW_COAST
    soft_lo, soft_hi = esd_lo + P.SW_STACK, esd_hi - P.SW_STACK
    upper = hi + P.SEAT_TOP + P.JAW_H + P.JAW_CLEAR      # jaws clear even at the hard stop
    cell_z0 = upper + P.JAW_H + P.BASE_T + P.CELL_PAD
    column_h = cell_z0 + P.CELL_W + P.CELL_PLATE_T
    return Layout(lo, hi, esd_lo, esd_hi, soft_lo, soft_hi, upper, cell_z0, column_h)


def _static_module_parts(L: Layout) -> dict[str, Part]:
    """What every static part module stands in the machine for layout L."""
    out: dict[str, Part] = {}
    for m in parts.STATIC_MODULES:
        out |= m.assembly_parts(L)
    return out


def static_parts(L: Layout | None = None) -> dict[str, Part]:
    """Everything that stands still. The travel sweep runs against the drive parts before the
    layout exists; the ones whose size follows the layout (the pod, a reveal under the head
    cap) are rebuilt for it here."""
    L = L or layout()
    return _drive_cached() | parts.DRIVE_MODULE.fitted_parts(L) | _static_module_parts(L)


def harness_parts(L: Layout | None = None) -> dict[str, Part]:
    """The cables, one solid a run, named cable_<run> (harness.py). They are not static parts:
    nothing bolts to them, they lie on their ties and in their channels by design, and
    test_harness checks them against the machine. The renders and the viewer draw them."""
    import harness
    return harness.cable_parts(L or layout())


def rail_fasteners() -> list[HW.Fastener]:
    """The rail's M3s, down its counterbores into T-nuts in the column's front slot."""
    y = P.RAIL_TOP_Y + P.RAIL_CBORE[1]          # heads on the counterbore's floor
    n = HW.tnut_length(P.FRONT - y, "M3")
    return [HW.Fastener("M3", (P.RAIL_X, y, z), (0, 1, 0), n, entry=(P.RAIL_X, P.FRONT, z))
            for z in V.rail_screw_z()]


def static_fasteners(statics: dict[str, Part]) -> list[HW.Fastener]:
    """Every screw of the static parts given, and the rail's."""
    return [f for p in statics.values() for f in getattr(p, "fasteners", [])] + rail_fasteners()


def full(cz: float | None = None, hardware: bool = True, cables: bool = True) -> dict[str, Part]:
    """The whole machine with the carriage at cz (default: the top soft limit): the static
    and moving parts, the belt and, if asked, the cables and the drawn screws and nuts."""
    L = layout()
    cz = L.soft_hi if cz is None else cz
    stat = static_parts(L)
    d = stat | moving_parts(cz)
    d["belt"] = V.belt(cz)
    if cables:
        d |= harness_parts(L)
    if hardware:
        for k, v in drawn_hardware(static_fasteners(stat)).items():
            d[f"hw_{k}"] = v
        for k, v in drawn_hardware(moving_fasteners(cz)).items():
            d[f"hw_moving_{k}"] = v
    return d


def is_tie_rod(f: HW.Fastener) -> bool:
    """A grip's tie screw: its nut lies in the fixed jaw's outer face and shows from the side."""
    return f.size == "M3" and f.length == parts.TIE_L and f.nut_at is not None


def is_knob_bolt(f: HW.Fastener) -> bool:
    """A grip's knob bolt: its square nut lies in the channel's wall, and a seated eye looks
    into the open channel of the upper grip."""
    return f.square_nut is not None


def nut_shows(f: HW.Fastener) -> bool:
    """A screw whose nut can be seen on the finished machine, so the nut is black: a grip's tie
    rod, a grip's knob bolt, a switch bracket's clamp screw (its nut lies in the bracket's back
    face) and the encoder plate's four screws (their nuts face the coupler bay, open under the
    pod's floor slot). Every other nut is zinc, in a trap out of sight."""
    return is_tie_rod(f) or is_knob_bolt(f) or parts.is_switch_screw(f) or parts.is_plate_screw(f)


def drawn_hardware(fs: list[HW.Fastener]) -> dict[str, Part]:
    """hardware.parts_for, with the nuts that show as their own solid (black_nuts): the renders
    draw those black and the rest zinc."""
    shown = [f for f in fs if nut_shows(f)]
    out = HW.parts_for([replace(f, nut_at=None) if nut_shows(f) else f for f in fs])
    if shown:
        out["black_nuts"] = Compound(children=[HW.hexnut(f) for f in shown])
    return out


def printed_parts() -> dict[str, Part]:
    """One of each printed part, where it sits in the machine: for the STL/STEP files and the
    print-plate render."""
    L = layout()
    out: dict[str, Part] = {}
    for m in parts.ALL_MODULES:
        out |= m.print_parts(L)
    return out


QTY = parts.QTY             # how many of each printed part one machine takes


def on_bed(name: str, part: Part) -> Part:
    """The part turned to its print orientation, resting on z = 0."""
    up = parts.PRINT_UP[name]
    rot = {(1, 0, 0): Rot(0, -90, 0), (-1, 0, 0): Rot(0, 90, 0), (0, 1, 0): Rot(90, 0, 0),
           (0, -1, 0): Rot(-90, 0, 0), (0, 0, 1): Rot(0, 0, 0), (0, 0, -1): Rot(180, 0, 0)}[up]
    p = rot * part
    bb = p.bounding_box()
    return Pos(-bb.center().X, -bb.center().Y, -bb.min.Z) * p


def main() -> None:
    """Write out/: an STL and a STEP per printed part, machine.step and the renders."""
    from build123d import export_step, export_stl
    (OUT / "step").mkdir(parents=True, exist_ok=True)
    for f in [*OUT.glob("*"), *(OUT / "step").glob("*")]:       # nothing stale: a part that is gone leaves no file to print
        if f.is_file():
            f.unlink()
    L = layout()
    print(f"carriage centre: hard {L.hard_lo:.1f}..{L.hard_hi:.1f}, soft {L.soft_lo:.1f}..{L.soft_hi:.1f} "
          f"({L.soft_travel:.1f} mm)")
    gmin = L.upper_jaw_z0 - (L.soft_hi + P.SEAT_TOP + P.JAW_H)
    print(f"column {L.column_h:.1f} mm; jaws {gmin:.0f} -> {gmin + L.soft_travel:.0f} mm apart at the soft limits")
    print(f"encoder {V.counts_per_mm():.0f} counts/mm")
    for name, part in printed_parts().items():
        export_stl(on_bed(name, part), str(OUT / f"{name}.stl"))
        export_step(on_bed(name, part), str(OUT / "step" / f"{name}.step"))     # the real B-rep, for CAD
    asm = full()
    export_step(Compound(children=list(asm.values())), str(OUT / "machine.step"))
    import render
    render.all_views(asm, printed_parts(), L, OUT)


if __name__ == "__main__":
    main()
