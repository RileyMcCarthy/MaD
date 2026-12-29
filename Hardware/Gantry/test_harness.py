"""The harness (requirements 63-68, 70): every cable as a named run, built from the parts'
own connector and anchor positions, held near both ends and along its way, bent no tighter
than its wire allows, clear of what moves, of every part and fastener and of every other
cable, and written up in docs/harness.md from the same records.

    .venv/bin/pytest -q test_harness.py
"""

import math
import re
from collections import Counter
from dataclasses import replace
from pathlib import Path

import pytest
from build123d import Plane, Vector, Vertex

import assembly as A
import hardware as HW
import harness as H
import params as P
import parts
import sourcing as S
import vitamins as V
import vitamins_console as VC
import vitamins_plinth as VP
from geom import box
from parts import console as C, drive as D, endstops as E, frame as FR, plinth as PL, top as T
from conftest import END_FREE, END_REACH, KEEP_OFF, TIE_SPAN

QUIET = 30.0                  # requirement 67: signal runs keep this far from the motor run and the motor branch
OVERLAP = 0.1                 # mm3: two solids that share less than this only touch
TANGENT = 1.0                 # degrees: two pieces of one cable meet this straight (requirement 66)
TIE_100_GIRTH = math.pi * 22.0 - 5.0    # the loop a 100 x 2.5 mm tie closes (a 22 mm bundle, Panduit PLT1M), 5 mm in hand

REQUIRED = ("motor", "encoder", "load cell", "force", "switch", "e-stop", "reset", "rocker", "step",
            "24 v", "usb", "frame bond")
SWITCH_RUNS = dict(zip(("W5a", "W5b", "W5c", "W5d"), E.ORDER))
# What to cut for each run, mm: its longest core (each piece's, for a run of several pieces) and its stowed slack,
# up to the next 10.
CUT = {"W1": 330, "W2": 1010, "W3": 130, "W4": 1150, "W5a": 1420, "W5b": 1300, "W5c": 1310, "W5d": 1420,
       "W6a": 530, "W6b": 620, "W7": 690, "W8": 640, "W10": 470, "W11a": 580, "W11b": 250, "W11c": 1040,
       "W11d": 410, "W11e": 550, "W11f": 390, "W11g": 320, "W11h": 200, "W12b": 240, "W12d": 280,
       "W13": 430, "W14a": 140, "W14b": 110, "W14c": 110}


@pytest.fixture(scope="module")
def chains(L):
    return H.chains(L)


@pytest.fixture(scope="module", params=[False, True], ids=["nominal", "largest"])
def sized(request, L):
    """The runs with each device's own cable at its nominal diameter, then at the largest
    any of its sources ships."""
    return H.chains(L, request.param)


@pytest.fixture(scope="module")
def machine(L, statics):
    """(the drawn screws, nuts, washers and T-nuts by fastener; every solid a cable could pass
    through, by name): each static part, the belt and the carriage at both hard stops and
    mid-travel, and each piece of hardware."""
    others = dict(statics)
    others["edge_board"] = VC.edge_board_envelope()                    # the board's 20 000 faces add nothing here
    mid = (L.hard_lo + L.hard_hi) / 2
    for tag, cz in (("lo", L.hard_lo), ("mid", mid), ("hi", L.hard_hi)):
        others |= {f"{n}@{tag}": p for n, p in A.moving_parts(cz).items()}
    others["belt"] = V.belt(mid)
    hardware = A.drawn_hardware(A.static_fasteners(statics))
    for name, comp in hardware.items():
        others |= {f"{name} {q}": solid for q, solid in enumerate(comp.solids())}
    return hardware, others


def _overlaps(sections, others) -> dict[tuple[str, str], float]:
    """(run, solid's name) -> mm3 shared, for every section of `sections` (as _sections gives
    them) that passes through one of `others`."""
    boxes = {n: _box(p) for n, p in others.items()}
    found: dict[tuple[str, str], float] = {}
    for r, i, j, sec in sections:
        pts, m = [p for segs, _ in sec.lines() for p in H._points(segs, 2.0)], sec.d / 2 + 1.0
        near = [n for n, b in boxes.items() if any(b[0] - m <= p[0] <= b[3] + m and b[1] - m <= p[1] <= b[4] + m
                                                  and b[2] - m <= p[2] <= b[5] + m for p in pts)]
        for solid in sec.solids() if near else ():
            for n in near:
                v = (solid & others[n]).volume
                if v > OVERLAP:
                    found[(r.id, n)] = round(found.get((r.id, n), 0.0) + v, 1)
    return found


@pytest.fixture(scope="module")
def stations(L):
    return H.stations(L)


@pytest.fixture(scope="module")
def reliefs(L):
    return {r.id: H.relief(L, r.id) for r in H.RUNS}


def _box(part) -> tuple[float, ...]:
    bb = part.bounding_box()
    return (bb.min.X, bb.min.Y, bb.min.Z, bb.max.X, bb.max.Y, bb.max.Z)


def _box_dist(p, b) -> float:
    return math.sqrt(sum(max(b[i] - p[i], 0.0, p[i] - b[i + 3]) ** 2 for i in range(3)))


def _angle(u, v) -> float:
    return math.degrees(math.acos(max(-1.0, min(1.0, H._dot(u, v)))))


def _least_bend(segs) -> float:
    return min([math.inf] + [g.r for g in segs if isinstance(g, H.Arc)])


def _kinks(segs) -> float:
    return max([0.0] + [_angle(H._heading(a, 1), H._heading(b, 0)) for a, b in zip(segs, segs[1:])])


def _sections(chains):
    for r in H.RUNS:
        for i, chain in enumerate(chains[r.id]):
            for j, sec in enumerate(chain):
                yield r, i, j, sec


# --- the centre-line kernel ---------------------------------------------------------------
def test_a_corner_is_rounded_tangent_to_both_legs_at_the_radius_asked():
    """Requirement 66's ground: rounded() puts an arc of the given radius in each corner,
    tangent to both legs, also where the legs are not in a principal plane."""
    segs = H.rounded([(0, 0, 0), (40, 0, 0), (40, 30, 30), (0, 30, 30)], 8.0)
    sec = H.Section("2x0.25", tuple(segs))
    arcs = [s for s in segs if isinstance(s, H.Arc)]
    assert len(arcs) == 2 and all(a.r == 8.0 for a in arcs) and sec.least_bend() == 8.0
    assert sec.kinks() < 1e-3
    for a in arcs:
        assert math.dist(a.a, a.c) == pytest.approx(8.0) and math.dist(a.b, a.c) == pytest.approx(8.0)
    assert sec.length == pytest.approx(40 + math.hypot(30, 30) + 40 - 2 * (2 * 8.0 - 8.0 * math.pi / 2), abs=1e-6)
    assert sec.start == (0, 0, 0) and sec.end == (0, 30, 30)


def test_a_route_whose_legs_are_too_short_for_its_bends_does_not_build():
    """A bend cannot hide in a leg that has no room for it: the route is refused, so no run
    in the model has a bend tighter than it was asked for.

    Requirement 66 (bends)."""
    with pytest.raises(H.RouteError):
        H.rounded([(0, 0, 0), (10, 0, 0), (10, 10, 0), (20, 10, 0)], 8.0)
    exact = H.rounded([(0, 0, 0), (16, 0, 0), (16, 16, 0), (32, 16, 0)], 8.0)
    assert [type(s).__name__ for s in exact] == ["Line", "Arc", "Arc", "Line"]              # the two bends just meet


def test_a_part_modules_own_path_is_taken_as_its_lines_and_arcs(L, chains):
    """The pod's centre line comes as the drive's corners, rounded here at the cord's least
    bend: off the gland's axis with no straight before the bend (the gland is rigid, the cord
    bends from its tip), through the lane in the pod's corner, along under its roof and down to
    the hand-over, three arcs with a straight after each; it is the line the drive samples for
    its own parts. The brackets' centre lines come
    as points; fitted() recovers the lines and arcs they were sampled from, so their bend is
    read from the arc, not guessed; a switch lead's two cores are read one by one.

    Requirement 66 (bends)."""
    pod = chains["W2"][0][0].segs[:6]
    assert [type(s).__name__ for s in pod] == ["Arc", "Line", "Arc", "Line", "Arc", "Line"]
    assert all(a.r == P.ENC_LEAD_BEND for a in pod if isinstance(a, H.Arc)) and _kinks(pod) < TANGENT
    assert pod[0].a == pytest.approx(D.gland_tip()) and pod[-1].b == pytest.approx(D.encoder_hand_over()[0])
    turns = [math.degrees(a.angle) for a in pod[::2]]                          # off the gland toward the lane, round to
    assert turns == pytest.approx([77.7, 45.6, 35.1], abs=0.5)                 # along the pod, and down beside the column
    dense = H.Section("encoder", tuple(pod)).points(0.25)
    assert max(min(math.dist(p, q) for q in dense) for p in D.encoder_cable_path(240)[::8]) < 0.15
    for core in E.lead_cores(L, "soft_lo"):
        segs = H.fitted(list(core))
        assert _kinks(segs) < TANGENT and sum(g.length for g in segs) > 800.0
        assert _least_bend(segs) >= H.FORM * E.LEAD_D - 1e-6


def test_a_formed_end_leaves_its_tie_along_the_bar_and_comes_into_its_terminal_along_its_axis():
    """Requirements 64 and 66, the rule every end is laid by. A formed end runs straight past
    the saddle's post, then over two bends, none past a quarter turn where the tie faces the
    terminal, into the terminal against the way its cores leave it. Unsleeved cores open out
    side by side, each on its own line at 3 x its own diameter. Where the tie does not face
    the terminal the end goes over an arch (three bends), or back under."""
    tie, end = (0.0, 0.0, 0.0), (20.0, 12.0, -15.0)
    faced = H._formed("4x0.25", tie, H.X, end, H.Z)
    assert faced.free and faced.start == tie and faced.end == end and len(faced.cores) == 4
    assert _angle(faced.heading(0), H.X) < 1e-6 and _angle(faced.heading(1), H.NZ) < 1e-6
    first = faced.segs[0]
    assert isinstance(first, H.Line) and first.length >= H.CLEAR - 1e-6                     # straight past the post
    arcs = [g for g in faced.segs if isinstance(g, H.Arc)]
    assert len(arcs) == 2 and all(math.degrees(g.angle) <= H.QUARTER + 1e-6 for g in arcs)
    r = H.FORM * H.STOCK["4x0.25"].core
    assert all(g.r == pytest.approx(r) for core in faced.cores for g in core if isinstance(g, H.Arc)) and r == 3 * 1.3
    assert faced.length <= 1.3 * math.dist(tie, end)
    ends = sorted(core[-1].b[1] for core in faced.cores)                                    # side by side across the terminal
    assert [b - a for a, b in zip(ends, ends[1:])] == pytest.approx([1.3] * 3)
    behind = H._formed("1x0.34", tie, H.NX, (20.0, 3.0, -18.0), H.Z)                        # the terminal is behind the tie
    assert len([g for g in behind.segs if isinstance(g, H.Arc)]) == 3 and behind.least_bend() == pytest.approx(3 * 1.6)
    assert _angle(behind.heading(0), H.NX) < 1e-6 and _angle(behind.heading(1), H.NZ) < 1e-6
    assert min(p[2] for p in behind.points(0.5)) > end[2] - 4.0 and max(p[2] for p in behind.points(0.5)) < 1e-6   # under
    jacketed = H._formed("usb", tie, H.X, (60.0, 0.0, -40.0), H.Z)                          # a cable keeps its 6 x
    assert not jacketed.cores and jacketed.least_bend() == pytest.approx(6 * 4.0)


# --- requirement 63: the harness is part of the model ----------------------------------------
def test_every_cable_requirement_63_lists_is_a_named_run_with_its_ends_wire_and_route():
    """Requirement 63. Every run the requirement names is there, each with both ends, its
    connectors, its wire (cores and gauge) and its route in words, under an ID of its own."""
    names = " | ".join(f"{r.id} {r.name} {r.src} {r.dst}".lower() for r in H.RUNS)
    assert [w for w in REQUIRED if w not in names] == []
    assert len({r.id for r in H.RUNS}) == len(H.RUNS) == 27 and len({r.part for r in H.RUNS}) == 27
    for r in H.RUNS:
        assert r.src and r.dst and r.connectors and r.way and r.ties, r.id
        assert r.wire in H.STOCK and r.kind in ("signal", "motor", "logic", "outside"), r.id
        assert r.part == f"cable_{r.id.lower()}" and H.KIND[r.part] == "dark"
    assert [r.id for r in H.RUNS if r.name.lower().startswith("e-stop")] == ["W6a", "W6b"]          # two circuits
    assert len([r for r in H.RUNS if "switch" in r.name.lower()]) == 4
    assert [r.id for r in H.RUNS if "usb" in r.name.lower()] == ["W14b", "W14c"]     # the host cables, outside
    assert H.RUN["W12b"].src.startswith("CP2102N") and "J4" in H.RUN["W12b"].dst                  # the host link inside:
    assert H.RUN["W12d"].src.startswith("Prop Plug") and "J1" in H.RUN["W12d"].dst                # no panel leads


def test_each_run_starts_and_ends_on_a_terminal_the_parts_place(L, chains, reliefs):
    """Requirement 63: the ends are read from the built parts, not written into the runs.
    Every chain is one unbroken line. Each of its ends is at a point ends(L) gives (a
    connector, terminal, tab, pin or lead exit), or is where a core parts from its own run
    or joins it. Only the three cables that leave the machine end in free air."""
    for r in H.RUNS:
        at_terminal = {(e.chain, e.terminal) for e in reliefs[r.id]}
        joints = H.joints(L, r.id)
        for i, chain in enumerate(chains[r.id]):
            for a, b in zip(chain, chain[1:]):
                assert math.dist(a.end, b.start) < 1e-6, (r.id, i)                 # one unbroken line
        ends = 2 * len(chains[r.id])
        if r.kind == "outside":
            assert len(at_terminal) == 1 and not joints and ends == 2, r.id        # its plug; the far end is not ours
        else:
            assert len(reliefs[r.id]) + len(joints) == ends, (r.id, reliefs[r.id], joints)
    assert {e.terminal for es in reliefs.values() for e in es} <= set(H.ends(L))
    assert sum(len(es) for es in reliefs.values()) >= 88


def test_each_run_is_modelled_at_its_wires_real_diameter(L, chains):
    """Requirement 63: each run is modelled as a path of the cable's real diameter. Every
    section sweeps to valid solids, one for its round envelope or one for each core that is
    laid out by itself, each its length times its wire's section; cable_parts gives one part
    a run, named cable_<id>."""
    for r, i, j, sec in _sections(chains):
        solids = sec.solids()
        assert len(solids) == max(1, len(sec.cores)) and all(s.is_valid and len(s.solids()) == 1 for s in solids), (r.id, i, j)
        assert sum(s.volume for s in solids) == pytest.approx(sec.volume, rel=2e-3), (r.id, i, j)
        for segs, d in sec.lines():
            assert d == (H.STOCK[sec.stock].core if sec.cores else H.STOCK[sec.stock].d)
    cables = H.cable_parts(L)
    assert set(cables) == {r.part for r in H.RUNS} == set(H.KIND)
    for r in H.RUNS:
        assert cables[r.part].volume == pytest.approx(sum(s.volume for c in chains[r.id] for s in c), rel=2e-3), r.id


def test_a_switch_lead_is_its_two_cores_as_endstops_lays_them_until_it_leaves_the_slot(L, chains):
    """Requirement 63, decision 3: a switch lead is not a round envelope on the pair's centre
    line. From the tab to the tie, and from the tie down its lane, it is the two 1.3 mm
    cores endstops lays out, side by side; the harness takes them on FOOT_ROOM above the
    slot's foot, where nothing of endstops' turns or crosses, brings them out through the
    mouth as a flat pair and only twists them once they lie on the ballast."""
    take = P.DECK_Z + E.FOOT_ROOM
    for rid, which in SWITCH_RUNS.items():
        tab, slot, foot, pair = chains[rid][0][:4]
        assert tab.free and not slot.free and len(tab.cores) == len(slot.cores) == len(foot.cores) == 2 and not pair.cores
        theirs = E.lead_cores(L, which)
        for mine, core in zip(zip(tab.cores, slot.cores), theirs):
            assert mine[0][0].a == pytest.approx(core[0]) and mine[1][-1].b[2] == pytest.approx(take)
            line = H.Section("1x0.25", mine[0] + mine[1]).points(0.5)
            above = [p for p in core if p[2] >= take + 1.0 or abs(p[0]) > P.HALF]
            assert max(min(math.dist(p, q) for q in line) for p in above[::25]) < 0.3      # the same line, point for point
        assert slot.end[2] == pytest.approx(take) and slot.end[:2] == pytest.approx(E.lead_in_slot(L, which)[-1][:2])
        assert foot.end == pytest.approx(pair.start) and pair.stock == H.SWITCH_LEAD
        # out through the mouth: behind the hooks, in the mouth's width, over the bracket's leg and under the strip's foot
        over_leg = [p for core in foot.cores for p in H._points(core, 0.5) if E.XF - 4.0 <= p[0] <= E.XF]
        assert over_leg and all(abs(p[1]) + E.LEAD_D / 2 <= P.SLOT_OPEN / 2 - 0.3 for p in over_leg)
        assert min(p[2] for p in over_leg) - E.LEAD_D / 2 >= P.BRACKET_LEG
        top = max(p[2] for p in over_leg if p[0] <= E.XF + P.SLOT_COVER[1]) + E.LEAD_D / 2
        assert top + E.LEAD_D <= FR.side_slot_exit()                                        # the second layer of the four too


def test_each_runs_length_is_what_the_table_tells_the_builder_to_cut(L, chains):
    """Requirement 63: every run's length. A run is cut as long as its longest core, terminal
    to terminal (the sum of its pieces, where it is several), with its stowed slack. Pinned,
    so a route that changes shows; no run is shorter than the straight line between its ends."""
    assert {r.id: H.cut_length(L, r.id) for r in H.RUNS} == CUT
    for r in H.RUNS:
        trunk = chains[r.id][0]
        assert sum(s.length for s in trunk) >= math.dist(trunk[0].start, trunk[-1].end) - 1e-6
        pieces = H._pieces(L, r.id)
        assert H.cut_length(L, r.id) >= sum(pieces) + r.spare - 1e-6 and H.cut_length(L, r.id) % 10 == 0
        assert max(pieces) >= sum(s.length for s in trunk) - 1e-6 or len(pieces) > 1, r.id
        assert sum(pieces) <= H.length(L, r.id) + 1e-6
    assert len(H._pieces(L, "W11c")) == 6 and len(H._pieces(L, "W11b")) == 3 and len(H._pieces(L, "W11a")) == 3


def test_a_devices_own_cable_is_used_as_it_comes_and_laid_for_the_largest_any_source_ships(L):
    """Requirement 63, the device-cable rule. The motor's lead, the encoder's cord, the load
    cell's leads and the brick's lead are each one run from the device to its terminal: never
    cut at the device end, spliced or joined inline (the encoder's cord is one run, W2, with no
    plug pair). Each has a largest diameter at least 30 % and 1.5 mm over its nominal (the
    brick's is bounded by its buy row's arrival check, and the encoder's by Riley's cord, under
    7 mm), both are laid on the largest's bends, and a run takes no more than the shortest lead
    shipped, less 50 mm to terminate. The encoder's cord is fixed to the frame all its way and
    never flexes in use: it bends at 4 x its largest diameter, every other device cable at 6 x."""
    device = {r.wire: r.id for r in H.RUNS if r.wire in H.DEVICE}
    assert device == {"motor": "W1", "encoder": "W2", "cell": "W3", "brick": "W14a"}
    assert not any(r.id.startswith("W2") and r.id != "W2" for r in H.RUNS)
    assert len(H.chains(L)["W2"]) == 2 and "uncut" in H.STOCK["encoder"].text                # the cord, and its cores' branch
    for k in H.DEVICE:
        w, big = H.STOCK[k], H.STOCK[k + H.LARGEST]
        assert big.n == w.n and big.core == (big.d if w.n == 1 else w.core), k
        assert (w.bend, w.form) == (big.bend, big.form), k
        bound = {"brick": P.BRICK_LEAD[1], "encoder": P.ENC_LEAD_D_MAX}.get(k, H.largest(w.d))
        assert big.d == pytest.approx(bound) and (k in ("brick", "encoder") or big.d >= max(1.3 * w.d, w.d + 1.5)), k
        if w.n == 1:
            assert w.bend >= (4.0 if k == "encoder" else H.BEND) * big.d - 1e-9, k
    assert H.STOCK["encoder largest"].d == 7.0 and H.STOCK["encoder"].bend == P.ENC_LEAD_BEND == 4 * 7.0
    for k, rid in device.items():
        if k in H.DEVICE_LEAD:
            assert H.cut_length(L, rid) <= H.DEVICE_LEAD[k] - H.TERMINATE, rid


def test_the_wire_to_buy_is_summed_from_the_cut_lengths(L):
    """Requirement 63, the buy list's wire: each run's cut length times its cores, summed by
    the wire it is cut from. The devices' own leads, the bought panel leads and the cables
    outside are not cut and not in it."""
    wire = H.wire_lengths(L)
    assert set(wire) == {"0.25 mm2 hook-up wire", "0.34 mm2 hook-up wire", "0.75 mm2 hook-up wire",
                         "6 x 28 AWG foil-shielded mini cable"}
    for mm2 in (0.25, 0.34, 0.75):
        runs = [r for r in H.RUNS if r.wire.endswith(f"x{mm2:g}")]
        assert wire[f"{mm2:g} mm2 hook-up wire"] == pytest.approx(sum(CUT[r.id] * int(r.wire[0]) for r in runs) / 1000.0, abs=0.006)
    assert wire["6 x 28 AWG foil-shielded mini cable"] == pytest.approx(CUT["W4"] / 1000.0)
    assert 20.0 < wire["0.25 mm2 hook-up wire"] < 26.0 and 2.0 < wire["0.75 mm2 hook-up wire"] < 3.0


def test_every_core_of_the_four_colour_wire_has_its_colour_and_a_runs_pairs_are_told_apart(L):
    """Requirement 63, the colour plan: every run cut from the 0.25 mm2 hook-up wire names one of
    the wire's four colours for each of its cores, the frame bond (W13) its one core's
    green/yellow, no other run a colour, and the table carries them. A pair has two colours, and
    the pairs twisted into one run each have a pairing of their own. The colours' lengths are the
    four-colour wire's whole cut."""
    for r in H.RUNS:
        n = H.STOCK[r.wire].n if H.BUY.get(r.wire) == H.COLOURED else 0
        if r.id == "W13":
            assert r.colours == (H.BOND,) == ("green/yellow",) and H.STOCK[r.wire].n == 1 and n == 0
            n = 1
        else:
            assert len(r.colours) == n and set(r.colours) <= set(H.COLOURS), r.id
        pairs = [frozenset(r.colours[i:i + 2]) for i in range(0, n - n % 2, 2)]
        assert all(len(p) == 2 for p in pairs) and len(set(pairs)) == len(pairs), r.id
        (wire,) = [row[5] for row in H.rows(L) if row[0] == r.id]
        assert wire.endswith("colours, in the To column's order: " + ", ".join(r.colours)) == bool(n), r.id
    by_colour = H.colour_lengths(L)
    assert set(by_colour) == set(H.COLOURS) and all(m > 0 for m in by_colour.values())
    assert sum(by_colour.values()) == pytest.approx(H.wire_lengths(L)[H.COLOURED], abs=0.03)
    assert by_colour == {c: pytest.approx(sum(CUT[r.id] * r.colours.count(c) for r in H.RUNS) / 1000.0, abs=0.006)
                         for c in H.COLOURS}
    (row,) = [row for row in H.rows(L) if row[0] == "W13"]
    assert row[5].endswith("colours, in the To column's order: green/yellow") and "0.75 mm2" in row[5]


def test_docs_harness_md_is_the_table_the_model_writes(L):
    """Requirement 63: the README carries the same table. docs/harness.md is written by
    harness.document() from the runs; this fails if it is stale (.venv/bin/python harness.py).
    It states the three bend rules and the source the 3 x figure was checked against."""
    assert H.DOC.read_text() == H.document(L)
    text = H.table(L)
    for r in H.RUNS:
        assert f"| {r.id} | {r.name} |" in text
    assert len(H.rows(L)) == 27 and all(len(row) == len(H.HEAD) for row in H.rows(L))
    doc = H.document(L)
    assert "H07V-K" in doc and "4 x the diameter in intended use and 2 x" in doc and H.FORM == 3.0


# --- requirement 64: strain relief at every end --------------------------------------------
def test_every_end_has_a_tie_within_40_mm_and_no_more_than_80_mm_of_cable_from_it(L, chains, stations, reliefs):
    """Requirement 64, with no exception. At every end of every run inside the machine (each
    connector, terminal, solder joint and captive lead exit) the tie that holds its cable is
    within 40 mm in a straight line, and there is no more than 80 mm of cable between that
    tie and the end. The encoder's cord is held by the encoder's own gland, on its jacket. The inrush resistor's two splices are relieved by the strap that holds
    the resistor itself. Each cable from outside is plugged in along the rear wall inside its
    bay (its port pocket), turns toward the wall and is tied on its mouth's saddle, so a tug
    outside never reaches the plug, and leaves through the mouth."""
    worst_reach, worst_free = ("", 0.0), ("", 0.0)
    for r in H.RUNS:
        if r.kind == "outside":
            continue
        for e in reliefs[r.id]:
            assert e.tie in r.ties and stations[e.tie].kind in H.TIES, (r.id, e)
            assert e.straight <= END_REACH and e.free <= END_FREE, (r.id, e)
            worst_reach = max(worst_reach, (f"{r.id} {e.terminal}", e.straight), key=lambda v: v[1])
            worst_free = max(worst_free, (f"{r.id} {e.terminal}", e.free), key=lambda v: v[1])
    print("farthest end:", worst_reach, "longest free end:", worst_free)
    assert worst_reach[1] > 35.0                                               # the check bites: some ends are near it
    for name, tie in H.OWN_ANCHOR.items():
        assert stations[tie].kind == "tie arch" and math.dist(stations[tie].at, H.ends(L)[name]) <= sum(P.R_INRUSH)
        assert [e.tie for e in reliefs["W11b"] if e.terminal == name] == [tie]
    for rid, port in (("W14a", "24v"), ("W14b", "ctrl"), ("W14c", "prog")):
        (e,) = reliefs[rid]
        p = C.ports()[port]
        assert (e.tie,) == H.RUN[rid].ties == (p.clip,) and stations[e.tie].kind == "tie saddle", rid
        (cable,) = chains[rid][0]
        assert cable.start == pytest.approx(p.socket) and cable.end[1] > P.PLINTH_HALF       # plug to past the rear face
        assert H._along([cable], stations[e.tie].hold(H.STOCK[H.RUN[rid].wire].d))[0] < 0.2   # on the mouth's saddle
        assert cable.least_bend() >= p.bend - 1e-6 and p.bend >= 6 * p.d_max - 1e-6


def test_every_tie_a_run_names_holds_that_run(L, stations):
    """Requirements 64, 65. The ties in the table are the ties on the path: each one a run
    names lies within NEAR of where the station holds a cable of that diameter. One holds
    the thing the wire ends in, not the wire: the motor branch's tie arch holds the inrush
    resistor itself."""
    for r in H.RUNS:
        on = set().union(*(h.ties for h in H.held(L, r.id)))
        missing = [n for n in r.ties if n not in on]
        assert missing == [n for n in r.ties if n in H.OWN_ANCHOR.values()], r.id
        for n in r.ties:
            assert stations[n].kind in H.TIES, (r.id, n)


def test_a_cable_is_tied_where_it_comes_into_the_plinth_and_where_it_leaves_a_part(L, chains, stations):
    """Requirement 64: wherever a cable leaves a printed part or the plinth. The motor lead,
    the four switch leads and the two signal cables come down into the plinth: each is tied
    within 40 mm of the wall it crosses into its bay. Each lead that leaves a part on the
    column is tied on that part within 40 mm of where it leaves."""
    boxes = H.channels(L)

    def along(rid: str, point) -> float:
        off, at = H._along(chains[rid][0], point)
        assert off < 2.0, (rid, point)
        return at

    def wall_crossing(rid: str, name: str) -> float:
        pts = [p for s in chains[rid][0] for p in s.points(1.0)]
        inside = [p for p in pts if H._inside(p, boxes[name])]
        assert inside, (rid, name)
        return along(rid, inside[-1])

    held = {r.id: H.held(L, r.id)[0].ties for r in H.RUNS}
    into = {"W1": ("notch RR beam", "TB-RR-Sa"), "W2": ("notch RL signal", "RL-Q"), "W4": ("notch RL signal", "RL-Q"),
            **{rid: ("notch RL beam", "TB-RL-Sa") for rid in SWITCH_RUNS}}
    for rid, (notch, tie) in into.items():
        assert 0.0 <= held[rid][tie] - wall_crossing(rid, notch) <= END_REACH, rid
    en = H.ends(L)
    leaves = {"W1": ("MOTOR-ARM", en["motor socket"]), "W2": (H.ENC_GLAND, en["encoder gland"]),
              "W3": ("SAD-C", en["cell leads"]),
              "W4": ("TP-T", next(p for p in T.force_cable_path(L.column_h) if abs(p[1] - T.FORCE_CAV_Y) < 1e-6))}   # into the slot
    leaves |= {rid: (f"ES-{k.upper().replace('_', '-')}", stations[f"EP-{k.upper().replace('_', '-')}"].at)
               for rid, k in SWITCH_RUNS.items()}
    for rid, (tie, point) in leaves.items():
        pts = [p for s in chains[rid][0] for p in s.points(1.0)]
        near = min(pts, key=lambda p: math.dist(p, point))
        assert abs(held[rid][tie] - along(rid, near)) <= END_REACH, rid


# --- requirement 65: held along the way ------------------------------------------------------
def test_no_cable_inside_the_machine_runs_120_mm_without_a_tie_or_a_channel(L):
    """Requirement 65. Between its ties a cable lies in a channel (a column slot under its
    strip, the saddle, the cable cover's tail, the channels over the X beam and the rear
    spoke under the lids, a wall's cable notch), and no stretch outside both is longer than
    120 mm. The three cables outside make their loose loop to the hook: they are not held to
    this."""
    worst = {}
    for r in H.RUNS:
        if r.kind == "outside":
            continue
        for i, h in enumerate(H.held(L, r.id)):
            gap = max([b - a for a, b in h.gaps()] or [0.0])
            worst[(r.id, i)] = round(gap, 1)
    print("longest unsupported stretch:", max(worst.items(), key=lambda kv: kv[1]))
    assert {k: v for k, v in worst.items() if v > TIE_SPAN} == {}
    assert max(worst.values()) > 100.0                                    # the check bites: some runs are near it
    nw, nd = P.NOTCH
    for name, b in H.channels(L).items():
        if name.startswith("notch") and "signal" not in name:
            assert b[5] - b[4] == pytest.approx(nd) and b[5] == P.WALL_TOP, name   # the notch, floor to lid


def test_every_anchor_is_on_a_fixed_part_never_on_a_lid_or_a_cover(L, statics, stations):
    """Requirement 65. Every station a run is held at belongs to a tray, the carrier, the Wago
    holder, a bracket, a plate or the saddle, and its bar or web is that part's own material;
    none is on a lid, the drip tray, the turret, the pod, the head cap, the cable cover, the
    hood at the column's foot, a strip or an end closure, so each of those comes off without
    cutting a tie."""
    used = {n for r in H.RUNS for row in H.ROWS for n in r.tied(row)}
    assert len(used) >= 55 and "foot_hood" in H.COVERS
    # the cord's tie past its gland goes through the windows either side of a rung of the ladder in the encoder
    # plate's finger and round the rung, which stands upright in front of the cord: the cord runs along it, and the
    # station is the rung the drive says that encoder's cord passes nearest, holding the cord where it passes
    rungs = set()
    for enc in (H.DRAWN, *H.ENCODERS):
        web = H.stations(L, enc)["ENC-FINGER"]
        plate = statics[web.host]
        cord, rung = D.cord_rung(enc.clock, enc.gland)
        assert web.host == "encoder_plate" and web.at[0] == rung and rung in D.finger_rungs()
        for dx in (-P.TIE_WEB / 2 + 0.1, P.TIE_WEB / 2 - 0.1):
            assert plate.is_inside(Vector(web.at[0] + dx, web.at[1], web.at[2]))
        for dx in (-P.TIE_WEB / 2 - 0.2, P.TIE_WEB / 2 + 0.2):                # a window, or the finger's free end
            assert not plate.is_inside(Vector(web.at[0] + dx, web.at[1], web.at[2]))
        assert web.along == H.Z and web.hold(P.ENC_LEAD_D_MAX) == pytest.approx(cord, abs=1e-6)
        rungs.add(rung)
    assert rungs == set(D.finger_rungs()) and len(rungs) == 3                 # every rung is some encoder's
    assert stations["ENC-FINGER"].hold(P.ENC_LEAD_D_MAX) == pytest.approx(D.cord_tie(), abs=0.01)
    # the encoder's own gland is a holder on the cord's jacket: the station is its tip, on the encoder as it is drawn
    gland = stations[H.ENC_GLAND]
    assert gland.kind == H.GLAND and gland.host == "encoder" and gland.at == pytest.approx(D.gland_tip())
    assert statics["encoder"].distance_to(Vector(*gland.at)) < 0.01
    assert [n for n in used if stations[n].kind == H.GLAND] == [H.ENC_GLAND]
    for n in sorted(used):
        s = stations[n]
        assert s.host in statics and s.host not in H.COVERS, n
        if s.kind == "tie saddle":
            assert statics[s.host].is_inside(Vector(*s.at)), n
    assert set(H.COVERS) <= set(statics)


def test_the_bundle_at_each_saddle_fits_the_room_the_parts_keep_for_it(L):
    """Requirement 65. Runs that share a tie are one bundle there. Laid as a round bundle
    (1.1 x the root of the sum of their diameters squared) the largest is at the bridge beside
    J13..J16, where the host leads, the drive's signal bundle and the runs along the spoke-side
    wall meet, and is inside the TIE_ROOM the trays keep clear beyond every bar, with the
    driver's terminal row either way round."""
    size: dict[str, float] = {}
    for row in H.ROWS:
        share: dict[str, list[str]] = {}
        for r in H.RUNS:
            for n in r.tied(row):
                share.setdefault(n, []).append(r.wire)
        for n, ws in share.items():
            size[n] = max(size.get(n, 0.0), 1.1 * math.sqrt(sum(H.STOCK[w].d ** 2 for w in ws)))
    worst = max(size, key=size.get)
    print("largest bundle:", worst, round(size[worst], 1))
    assert worst == "TB-RL-E5" and size[worst] <= P.TIE_ROOM


# --- requirement 66: bends -------------------------------------------------------------------
def test_no_bend_is_tighter_than_the_three_rules_of_requirement_66(L, chains):
    """Requirement 66, its three rules. (1) A jacketed cable bends at 6 x its outside diameter
    or more, the shielded signal cable at 10 x; the encoder's cord, fixed to the frame and never
    flexed in use, at 4 x its largest. (2) Unsleeved cores laid together bend, on
    the group's centre line, at 6 x one core plus half the group's width; where the cores
    are laid out one by one (a switch lead in its slot) each bends at 6 x its own diameter.
    (3) The formed end between a run's last tie and its terminal bends at 3 x a core: every
    core of it, side by side, or the round group at 3 x plus half its width. No section of
    any run is tighter, with no exception."""
    for k, s in H.STOCK.items():
        big = H.STOCK.get(k + H.LARGEST, s)                                    # a device's cable bends as its largest
        if s.n == 1 and k[0] not in "1":
            times = 4.0 if k.startswith("encoder") else 10.15 if k == "signal" else 6.0
            assert s.core == s.d and s.form == s.bend == pytest.approx(times * big.d, rel=0.01), k
        else:
            half = big.d / 2 if s.n > 1 else 0.0
            assert s.bend == pytest.approx(6 * s.core + half) and s.form == pytest.approx(3 * s.core + half), k
    assert H.STOCK["signal"].shielded and H.STOCK["signal"].bend >= 10 * H.STOCK["signal"].d
    assert H.STOCK["2x0.75"].bend == pytest.approx(P.ROCKER_PAIR[1])
    assert H.STOCK["motor"].bend == pytest.approx(6 * P.MOTOR_LEAD_D + H.largest(P.MOTOR_BUNDLE[0]) / 2)
    assert {mm2: H.STOCK[f"1x{mm2:g}"].form for mm2 in P.LEAD_FORM} == pytest.approx(P.LEAD_FORM)
    tight = {}
    for r, i, j, sec in _sections(chains):
        k = H.STOCK[sec.stock]
        if sec.cores:
            need = (H.FORM if sec.free else H.BEND) * k.core
            got = min(_least_bend(core) for core in sec.cores)
        else:
            need, got = (k.form if sec.free else k.bend), sec.least_bend()
        if got < need - 1e-6:
            tight[(r.id, i, j)] = (round(got, 2), round(need, 2))
    assert tight == {}
    assert min(s.least_bend() for s in chains["W4"][0] if s.stock == "signal") >= P.SIGNAL_CABLE_BEND - 0.05
    assert min(s.least_bend() for s in chains["W2"][0] if s.stock == "encoder") >= P.ENC_LEAD_BEND - 0.05
    free = [sec for _, _, _, sec in _sections(chains) if sec.free]
    assert len(free) >= 83 and sum(1 for sec in free if sec.cores) >= 28       # the rule has ends to bite on


def test_two_pieces_of_one_cable_always_meet_tangent(L, chains):
    """Requirement 66: no kinks. A change of direction with no arc is a bend of no radius.
    Within a section the pieces meet within 1 degree, and so do the cores that are laid out
    one by one; two sections of one cable meet within 1 degree, the formed ends at their ties
    included; a core that parts from its run, or joins it, does so along the run's own line."""
    for r, i, j, sec in _sections(chains):
        assert sec.kinks() <= TANGENT, (r.id, i, j, sec.kinks())
        for core in sec.cores:
            assert _kinks(core) <= TANGENT, (r.id, i, j)
    for r in H.RUNS:
        for i, chain in enumerate(chains[r.id]):
            for j, (a, b) in enumerate(zip(chain, chain[1:])):
                assert _angle(a.heading(1), b.heading(0)) <= TANGENT, (r.id, i, j)
        for (i, e), (j, at) in H.joints(L, r.id).items():
            mine = chains[r.id][i][-1].heading(1) if e else chains[r.id][i][0].heading(0)
            here, ahead = H._point_at(chains[r.id][j], max(at - 0.5, 0.0)), H._point_at(chains[r.id][j], at + 0.5)
            theirs = H._unit(H._sub(ahead, here)) if math.dist(here, ahead) > 1e-6 else mine
            assert min(_angle(mine, theirs), _angle(mine, H._neg(theirs))) <= TANGENT, (r.id, i, e)
    assert sum(len(H.joints(L, r.id)) for r in H.RUNS) >= 15


def test_the_hand_overs_between_modules_are_tangent(L, chains):
    """Requirement 66, decisions 3 and 5: where one module's path hands a cable over to the
    next, the two are tangent within 1 degree. The encoder's extension: drive's path ends at
    encoder_hand_over() and the head's starts there along drive's tangent. A switch lead:
    its piece on the bracket ends at hand_over() heading square into the slot, where its
    piece in the slot starts."""
    point, tangent = D.encoder_hand_over()
    pod = H.rounded(D.cord_corners(), P.ENC_LEAD_BEND)
    head = T.enc_lead_path(L.column_h)
    assert pod[-1].b == pytest.approx(point) and head[0] == pytest.approx(point)
    assert point[0] - P.ENC_LEAD_D_MAX / 2 > P.HALF                                    # beside the column, clear of its face
    assert _angle(H._heading(pod[-1], 1), tangent) <= TANGENT
    assert _angle(H._unit(H._sub(head[1], head[0])), tangent) <= TANGENT
    cable = chains["W2"][0][0]
    assert cable.stock == "encoder" and cable.kinks() <= TANGENT and H._along([cable], point)[0] < 0.05
    tip = H.ends(L)["encoder gland"]                                           # the cord leaves its gland along the gland's
    a = math.radians(P.ENC_OUTLET_CLOCK)                                       # axis, clocked up and back toward the pod's
    assert H.DRAWN.axis == pytest.approx((0.0, math.cos(a), math.sin(a))) and H.DRAWN.tip == pytest.approx(tip)
    assert cable.start == pytest.approx(tip) and _angle(cable.heading(0), H.DRAWN.axis) <= TANGENT
    assert P.ENC_OUTLET_CLOCK == 56.0                                          # rear-top corner
    for rid, which in SWITCH_RUNS.items():
        z = L.switch_z(which)
        on, slot = E.lead_on_bracket(which, z), E.lead_in_slot(L, which)
        assert on[-1] == pytest.approx(E.hand_over(which, z)) and slot[0] == pytest.approx(on[-1])
        assert _angle(H._unit(H._sub(on[-1], on[-2])), H.X) <= TANGENT
        assert _angle(H._unit(H._sub(slot[1], slot[0])), H.X) <= TANGENT
        off, _ = H._along(chains[rid][0][:2], on[-1])
        assert off < 0.05


# --- requirement 67: quiet signals -----------------------------------------------------------
def test_the_signal_runs_keep_30_mm_from_the_motor_run_and_the_motor_branch(L, chains):
    """Requirement 67. The load-cell, force and encoder runs against the motor run, the
    24 V inlet's cores and the motor branch: centre lines at least 30 mm apart everywhere,
    so no crossing has to be square."""
    signal = [r.id for r in H.RUNS if r.kind == "signal"]
    motor = [r.id for r in H.RUNS if r.kind == "motor"]
    assert signal == ["W2", "W3", "W4"] and motor == ["W1", "W11a", "W11b"]
    pts = {rid: [p for c in chains[rid] for s in c for p in s.points(2.0)] for rid in signal + motor}
    near = {(a, b): min(math.dist(p, q) for p in pts[a] for q in pts[b]) for a in signal for b in motor}
    print("nearest signal to motor:", min(near.items(), key=lambda kv: kv[1]))
    assert min(near.values()) >= QUIET


def test_each_shielded_cables_drain_is_terminated_at_the_edge_only():
    """Requirement 67: the shield is terminated at one end, as the Edge board's readme says."""
    for rid, pin in (("W2", "J20.6"), ("W4", "J9.6")):
        r = H.RUN[rid]
        assert H.STOCK[r.wire].shielded and pin in r.shield and "only" in r.shield and "cut back" in r.shield


# --- requirement 68: clear of the mechanism --------------------------------------------------
def test_no_run_comes_within_5_mm_of_the_belt_a_pulley_the_carriage_or_the_fin(L, chains):
    """Requirement 68. The carriage's swept volume is taken from each moving part's own
    bounding box over the whole travel between the hard stops (the lower knob reaches
    x -47); the fin's likewise; the belt and both pulleys as they stand. The nearest cable
    is a switch lead."""
    moving = {n: _box(p) for n, p in A._moving_at_zero().items()} | {"fin": _box(parts._fin(0.0))}
    boxes = {n: (b[0], b[1], b[2] + L.hard_lo, b[3], b[4], b[5] + L.hard_hi) for n, b in moving.items()}
    boxes["belt"] = _box(V.belt((L.hard_lo + L.hard_hi) / 2))
    boxes |= {n: _box(A._drive_cached()[n]) for n in ("drive_pulley", "idler_pulley")}
    assert boxes["lower_knob"][0] < -45.0 and boxes["fin"][0] == pytest.approx(P.FIN_X0)
    nearest = {}
    for r in H.RUNS:
        nearest[r.id] = min(_box_dist(p, b) - d / 2 for c in chains[r.id] for s in c for segs, d in s.lines()
                            for p in H._points(segs, 1.0) for b in boxes.values())
    worst = min(nearest, key=nearest.get)
    print("nearest to the mechanism:", worst, round(nearest[worst], 1))
    assert nearest[worst] >= KEEP_OFF and worst.startswith("W5")


def test_the_load_cells_leads_are_clamped_on_its_fixed_end_with_slack(L, chains, stations):
    """Requirement 68. The cell's own leads are held by the clamp on the saddle, beside the
    cell's fixed end, within 40 mm of where they leave the cell, with more wire between than
    the straight line (slack), and they never come forward toward the measuring end."""
    lead = chains["W3"][0]
    clamp = stations["SAD-C"]
    assert clamp.kind == "clamp" and clamp.host == "cell_plate"
    at = H.held(L, "W3")[0].ties["SAD-C"]
    straight = math.dist(lead[0].start, clamp.at)
    assert straight < at <= END_REACH and at - straight >= 3.0
    free_end, fixed_end = V.cell_y()
    assert min(p[1] for s in lead for p in s.points(1.0)) >= clamp.at[1] - P.LEAD_CLAMP[0]
    assert clamp.at[1] > (free_end + fixed_end) / 2


# --- the encoder: any gland the sources ship, anywhere in the builder's tolerance -----------------
def _enc_id(enc) -> str:
    return f"tip {enc.gland[0]:g} at {enc.gland[1]:g}, clock {enc.clock:g}"


@pytest.mark.parametrize("enc", H.ENCODERS, ids=_enc_id)
def test_the_cord_keeps_every_rule_from_any_gland_the_sources_ship_at_either_end_of_its_clock(L, machine, chains, enc):
    """Requirements 63 to 68 for whichever encoder is bought and wherever the builder leaves it.
    Where a maker puts the gland is a range (its tip 3 to 15.5 above the body's side, its axis 18
    to 31.5 from the body's face), and the builder sets its clock within 5 degrees. The cord is
    laid from the gland drawn and from all four corners of that range (short and near the rear
    end, long and at mid-body, and the other two), each at both ends of the clock, at its
    nominal diameter and its largest: its bend starts at the tip (the gland is rigid) and is
    never tighter than its least; it joins the nominal lay at the hand-over and is that lay
    from there on; it passes through nothing, the largest body and that gland with the largest
    hex included; the gland itself holds its end, and the tie on the finger's nearest rung keeps
    the cord by it, a 100 mm tie closing round the rung and the largest cord; the pod and its
    corner cover it until the cable cover does; it keeps 30 mm from the motor's runs and 5 mm off
    the belt and the pulleys; and the table's cut length covers it."""
    assert H.ENC_CLOCKS == (51.0, 61.0) and P.ENC_OUTLET_CLOCK == sum(H.ENC_CLOCKS) / 2
    assert {e.gland for e in H.ENCODERS} == {V.GLAND, *V.GLAND_ENDS} and len(H.ENCODERS) == 10
    assert V.GLAND_OUT_RANGE == (3.0, 15.5) and V.GLAND_ALONG_RANGE == (18.0, 31.5) and len(set(V.GLAND_ENDS)) == 4
    hardware, others = machine
    body = {"encoder": V.body_largest(), "gland": V.gland_largest(enc.clock, enc.gland)}
    if enc.gland == V.GLAND:
        body["encoder drawn"] = V.encoder(enc.clock)
    others = {n: p for n, p in others.items() if n != "encoder"} | body
    tip, axis, (point, tangent) = D.gland_tip(enc.clock, enc.gland), enc.axis, D.encoder_hand_over()
    assert enc.tip == tip and body["gland"].distance_to(Vector(*tip)) < 0.01             # the gland ends where the cord starts
    for big in (False, True):
        cs, same = H.chains(L, big, enc), H.chains(L, big)
        cable, nominal = cs["W2"][0][0], same["W2"][0][0]
        assert cable.stock == H._size("encoder", big) and cable.d == (P.ENC_LEAD_D_MAX if big else P.ENC_LEAD_D)
        first = cable.segs[0]
        assert isinstance(first, H.Arc) and first.r == P.ENC_LEAD_BEND and first.a == pytest.approx(tip)
        assert _angle(cable.heading(0), axis) <= TANGENT
        assert cable.least_bend() >= P.ENC_LEAD_BEND - 0.05 and cable.kinks() <= TANGENT
        assert cable.segs[5].b == pytest.approx(point) and _angle(H._heading(cable.segs[5], 1), tangent) <= TANGENT
        assert cable.segs[6:] == nominal.segs[6:] and cs["W2"][0][1:] == same["W2"][0][1:] and cs["W2"][1] == same["W2"][1]
        assert {rid: c for rid, c in cs.items() if rid != "W2"} == {rid: c for rid, c in same.items() if rid != "W2"}
        assert _overlaps(((H.RUN["W2"], 0, 0, cable),), others) == {}
    end = H.relief(L, "W2", enc)[0]
    assert (end.terminal, end.tie, end.straight, end.free) == ("encoder gland", H.ENC_GLAND, 0.0, 0.0)
    hold = H.held(L, "W2", enc)[0]
    web = H.stations(L, enc)["ENC-FINGER"]
    cord, rung = D.cord_rung(enc.clock, enc.gland)
    assert hold.ties["ENC-FINGER"] <= END_REACH and math.dist(cord, tip) <= END_REACH   # the keeper tie, by the gland
    assert abs(cord[0] - rung) <= D.FINGER_PITCH / 2 + 0.5                     # beside a rung, or just past the last one
    reach = math.dist(cord, web.at) + P.ENC_LEAD_D_MAX / 2 + D.FINGER_T / 2    # from the rung's front to the cord's far side
    loop = 2 * reach + D.TIE_WEB + P.ENC_LEAD_D_MAX
    assert loop <= TIE_100_GIRTH, loop                                         # out and back, round the rung and the cord
    assert hold.covered[0][0] == 0.0 and max(b - a for a, b in hold.gaps()) <= TIE_SPAN
    assert hold.gaps()[0][0] > math.dist(tip, point)          # covered from the gland to past the hand-over
    pod = [p for g in cable.segs[:6] for p in g.points(1.0)]
    motor = [p for rid in ("W1", "W11a", "W11b") for c in chains[rid] for s in c for p in s.points(2.0)]
    assert min(math.dist(p, q) for p in pod for q in motor) >= QUIET
    mech = [_box(V.belt((L.hard_lo + L.hard_hi) / 2))] + [_box(A._drive_cached()[n]) for n in ("drive_pulley", "idler_pulley")]
    assert min(_box_dist(p, b) for p in pod for b in mech) - P.ENC_LEAD_D_MAX / 2 >= KEEP_OFF
    assert sum(H._pieces(L, "W2", enc)) + H.RUN["W2"].spare <= H.cut_length(L, "W2") == CUT["W2"]


def test_the_cut_cord_is_as_long_as_the_gland_furthest_from_the_plate_needs(L):
    """Requirement 63's length for the cord: a gland at the rear end of the longest body stands
    13.5 mm further from the hand-over than one at mid-body, and the table's length is the
    longest of them all with its slack; the shortest cord shipped still covers it."""
    need = {enc: sum(H._pieces(L, "W2", enc)) for enc in (H.DRAWN, *H.ENCODERS)}
    longest = max(need, key=need.get)
    assert longest.gland[1] == V.GLAND_ALONG_RANGE[1] and need[longest] - min(need.values()) > 10.0
    assert H.cut_length(L, "W2") == 10 * math.ceil((need[longest] + H.RUN["W2"].spare) / 10.0)
    assert H.cut_length(L, "W2") > 10 * math.ceil((need[H.DRAWN] + H.RUN["W2"].spare) / 10.0)   # the nominal alone falls short
    assert H.cut_length(L, "W2") <= H.DEVICE_LEAD["encoder"] - H.TERMINATE


# --- requirement 63: clashes, like any other part ----------------------------------------------
def test_no_cable_passes_through_any_part_or_any_fastener_of_the_machine(L, machine, sized):
    """Requirement 63: clashes are tested like any other part. Every solid of every run
    against every static part, the belt and the carriage at both hard stops and mid-travel,
    and against every drawn screw, nut, washer and T-nut, with each device's own cable at its
    nominal and at its largest diameter. Nothing overlaps."""
    hardware, others = machine
    assert sum(len(comp.solids()) for comp in hardware.values()) > 250
    assert _overlaps(_sections(sized), others) == {}
    # the check bites: the frame bond's last 3 mm, drawn on into its own screw, is found
    lug = H.ends(L)["bond lug"]
    stray = H.Section("1x0.75", (H.Line(lug, H._add(lug, (0.0, 0.0, -H.LUG_L))),)).solid()
    assert max((stray & solid).volume for comp in hardware.values() for solid in comp.solids()) > OVERLAP


def test_two_runs_touch_only_where_they_are_one_bundle(L, chains):
    """Requirement 63: cable against cable. Two runs are one bundle from where they come
    together to where they part, if on that stretch they pass a tie both are held at or reach
    a terminal both end in; there they are drawn together and may overlap. Everywhere else no
    two runs pass through each other: where their ways cross, one is lifted over the other.
    Cores of one run are not tested against each other. Each device's own cable is tested at
    its nominal and at its largest diameter."""
    assert H.crossings(L) == () and H.crossings(L, True) == ()


def test_the_signal_cables_leave_the_column_one_over_the_other_and_dive_under_the_lids(L):
    """Decision 3, requirement 63 at the column's foot. In the back slot's cavity the force
    cable comes round behind where the cord lies, never nearer it than their stack (both
    sizes), and down the back of the cavity against the hub; the cord steps forward and from
    the bend out of the mouth to RL-Q it lies on the force cable, its centre the stack off
    the force cable's. Both leave the mouth under the strip's foot (AIR, as frame.back_slot_exit
    keeps the cord) and over the rear bracket (CABLE_ROOM from its cut leg and from the head of
    the screw through that leg, which stands proud of it and is what the force cable comes
    nearest), dive at FOOT_DIVE and come onto the fin in the bar's width, the cord on the force
    cable. Neither crosses the other."""
    stop, face = P.FOOT_STRIP_STOP, P.HALF - P.SLOT_COVER[1]
    leg = (P.HALF + P.REAR_BRACKET[3], P.REAR_BRACKET[2])
    bracket = VP.corner_bracket(VP.REAR)
    (screw,) = (HW.screw(f) for f in bracket.fasteners if f.dir == (0, -1, 0))
    rooms = {}
    force = [p for s in H.chains(L)["W4"][0] if s.stock == "signal" for p in s.points(0.25) if p[2] < 500.0]
    fd = H.STOCK["signal"].d
    for big in (False, True):
        k = H._size("encoder", big)
        cd, stack = H.STOCK[k].d, H._stack(k)
        cord = [p for s in H.chains(L, big)["W2"][0] if s.stock == k for p in s.points(0.25) if 0.0 < p[2] < 500.0]
        near = [min(math.dist(p, q) for q in force[::2]) for p in cord[::4]]
        assert min(near) >= stack - 0.05, (big, min(near))                              # never nearer than lying on it
        bend = H._force_foot(L)[0][4][2]                       # from the top of the force cable's plumb leg down
        on = [d for p, d in zip(cord[::4], near) if p[2] < bend and p[0] > -1.0]
        assert on and max(on) <= stack + 0.05, (big, max(on))                            # ... and lying on it there
        for pts, d in ((cord, cd), (force, fd)):
            out = [p for p in pts if p[1] > face - d / 2 and p[2] < stop + 20.0]
            assert all(p[2] + d / 2 + H.AIR <= stop or p[1] - d / 2 - H.AIR >= P.HALF
                       or math.hypot(p[1] - face, p[2] - stop) >= d / 2 + H.AIR for p in out), big   # under the strip
            over = [p for p in pts if P.HALF - d <= p[1] <= P.HALF + P.BRACKET_LEG and p[2] < stop]
            room = {n: min(Vertex(*p).distance_to(part) for p in over[::2]) - d / 2
                    for n, part in (("leg", bracket), ("screw", screw))}
            assert min(room.values()) >= P.CABLE_ROOM - 0.05, (big, room)                  # over the bracket and its screw
            assert all(p[2] - d / 2 >= leg[1] + P.CABLE_ROOM - 0.05 for p in pts if P.HALF - d / 2 < p[1] < leg[0])
            rooms[(big, d)] = room
    for big in (False, True):                                    # as low over the screw's head as CABLE_ROOM lets it
        assert rooms[(big, fd)]["screw"] == pytest.approx(P.CABLE_ROOM, abs=0.02) and rooms[(big, fd)]["leg"] > 1.5
    hub = [math.hypot(p[0], p[1]) for p in force if abs(p[1]) < P.HALF and p[2] > 50.0]
    assert min(hub) == pytest.approx(P.EXT_HUB_D / 2 + fd / 2 + H.AIR, abs=0.01)         # down the back against the hub
    dive = H._force_foot(L)[0][-3:-1]
    assert math.degrees(math.atan2(dive[0][2] - dive[1][2], dive[1][1] - dive[0][1])) == pytest.approx(H.FOOT_DIVE)
    assert H.FOOT_DIVE == 30.0 and H.FOOT_R == pytest.approx(P.ENC_LEAD_BEND + H._stack("encoder" + H.LARGEST))


def test_the_runs_to_x1_cross_the_spoke_over_the_signal_cables(L, chains):
    """Requirement 63, where the runs cross the rear spoke behind the column. The two signal
    cables dive from the column's mouth under the lids; the runs to X1 cross on one line at
    the back of the y 40 notches, CABLE_ROOM under the lid, and clear the signal cables by
    2 AIR at both sizes. Nothing else crosses the spoke there, between the two. The drive's signal bundle
    crosses at y 140 with the motor-power sense pair. On RL-Q's fin both signal cables lie
    within half the bar's width of its line."""
    lane, trunk = H.LANE, H.STOCK[H.TRUNK].d
    x1 = [p for s in chains["W5a"][0] if s.stock == H.SWITCH_LEAD for p in s.points(0.5) if abs(p[0]) < P.SEAM]
    assert x1 and all(p[1:] == pytest.approx(lane[1:]) for p in x1 if abs(p[0]) < 4.0)
    assert lane[1] + trunk / 2 + H.AIR == pytest.approx(P.NOTCH_SPOKE_Y[0] + P.NOTCH[0] / 2)   # at the notch's back
    assert lane[2] + trunk / 2 == pytest.approx(P.WALL_TOP - P.CABLE_ROOM)                      # under the lid
    y0, y1 = P.NOTCH_SPOKE_Y[0] - P.NOTCH[0] / 2, P.NOTCH_SPOKE_Y[0] + P.NOTCH[0] / 2
    there = {r.id for r in H.RUNS for c in chains[r.id] for s in c for p in s.points(0.5) if abs(p[0]) < P.SEAM and y0 < p[1] < y1}
    assert there == {"W5a", "W5d", "W7", "W8", "W11d", "W11e", "W13", "W2", "W4"}        # the bundle over the signal cables
    for big in (False, True):
        sig = [(p, s.d) for rid in ("W2", "W4") for s in H.chains(L, big)[rid][0]
               if s.stock in ("signal", H._size("encoder", big)) for p in s.points(0.25) if abs(p[0]) < P.SEAM]
        gap = min(math.hypot(p[1] - lane[1], p[2] - lane[2]) - (trunk + ds) / 2 for p, ds in sig)
        assert gap >= 2 * H.AIR, (big, gap)
    held = H.held(L, "W10")[0].ties
    assert {"TB-RL-E5", "TB-RR-W5"} <= set(held) and {"TB-RL-E5", "TB-RR-W5"} <= set(H.RUN["W11f"].ties)
    a = H.stations(L)[PL.RLQ]
    for rid in ("W2", "W4"):
        on = [p for s in chains[rid][0] for p in s.points(0.25) if abs(p[0] - a.at[0]) <= P.TIE_BRIDGE[0] / 2]
        assert on and max(abs(p[1] - a.at[1]) for p in on) <= P.TIE_BRIDGE[1] / 2, rid


def test_a_crossing_is_found_where_one_run_is_not_lifted_clear_of_another(L, monkeypatch):
    """Requirement 63, the check itself. The bundle to X1 falls along the rear-right bay's
    spoke-side wall OUT off the saddles' line, clear of the drive's signal bundle (W10), the
    thickest run that lies there at the bridges' height. They share no tie: 2 mm nearer the
    wall, the rocker's pair, the thickest of the bundle, is found in W10."""
    assert H.OUT == pytest.approx(H.STOCK["6x0.25"].d + H.AIR)
    monkeypatch.setattr(H, "OUT", H.OUT - 2.0)
    for cached in (H._route, H.crossings):
        cached.cache_clear()
    try:
        found = H.crossings(L)
    finally:
        monkeypatch.undo()
        for cached in (H._route, H.crossings):
            cached.cache_clear()
    assert found and {frozenset((c.a, c.b)) for c in found} == {frozenset(("W8", "W10"))}
    assert all(c.depth > H.TOUCH and c.at[0] > PL.IN_SEAM for c in found)                     # on the rear-right bay's wall
    assert H.crossings(L) == ()


def test_the_bundle_to_x1_passes_in_front_of_the_runs_at_the_bridges_height_and_over_the_driver(L, chains, reliefs):
    """Requirement 63, on the rear-right bay's spoke-side wall. The TB6600 lies along that wall,
    its end plate 2.5 mm off it up to the driver's top: nothing runs between them. The runs
    bound for X1 fall from the notch only to the height of the jack's lugs, over the driver,
    and are tied on RR-J2 south of the jack and RR-J1 north of it before they slant down onto
    the Wago shelf. The E-stop's sense pair, the motor sense pair, the drive's signal bundle
    and the driver's 0 V lie on the same wall at the bridges' height: the bundle falls no
    nearer the wall than OUT off the saddles' line until it is under them, all its runs on one
    line, so they pass in front of those runs and not through them: AIR in front of the
    thickest, the drive's signal bundle, at the fall's foot. No run is nearer the driver's top
    than AIR with a driver a millimetre taller and half a millimetre longer at each end (what
    its bay takes). The rocker's pair parts on the slant in onto RR-J2: its + core turns into
    the jack's lug from that saddle, as the inlet's own cores leave theirs."""
    level, thick = H._hold(L, "TB-RR-W5", "6x0.25"), H.STOCK["6x0.25"].d
    xo = H._hold(L, "RR-J2", H.TRUNK)[0] + H.OUT
    x0, x1, y0, y1, _, top = P.TB6600_BOX
    j2, j1 = H.stations(L)["RR-J2"], H.stations(L)["RR-J1"]
    assert j2.at[1] < y1 < j1.at[1] and j2.at[2] == j1.at[2] == pytest.approx(VC.jack_cups()[2])
    bridged = [(p, H.STOCK[r.wire].d) for r in H.RUNS if "RR-J2" not in r.ties and any(t.startswith("TB-RR-W") for t in r.ties)
               for s in chains[r.id][0] if not s.cores for p in s.points(0.5)
               if p[0] > PL.IN_SEAM and H.SPOKE_LANE + 1.0 < p[1] < j1.at[1]]
    assert bridged
    for rid in ("W5a", "W5d", "W7", "W8", "W13", "W11d", "W11e"):
        d = H.STOCK[H.RUN[rid].wire].d
        wall = [p for s in chains[rid][0] if not s.cores for p in s.points(0.5)
                if p[0] > PL.IN_SEAM and H.SPOKE_LANE + 1.0 < p[1] < j1.at[1]]
        assert wall and min(math.dist(p, q) - (d + e) / 2 for p in wall for q, e in bridged) > 0.2, rid   # the rocker's pair, thickest, under W10
        on = [(p, e) for s in chains[rid][0] if not s.cores for segs, e in s.lines() for p in H._points(segs, 0.5)
              if p[0] > PL.IN_SEAM and abs(p[1] - j2.at[1]) <= H.CLEAR]                # level onto the saddle, laid on it
        assert on and all(p[2] == pytest.approx(j2.at[2]) and p[0] == pytest.approx(j2.hold(e)[0], abs=1.2) for p, e in on), rid
        assert {"RR-J2", "RR-J1"} <= set(H.RUN[rid].ties) and "RR-W7" not in H.stations(L)
    assert xo - H.STOCK[H.TRUNK].d / 2 - (level[0] + thick / 2) == pytest.approx(H.AIR)
    w10 = [p for s in chains["W10"][0] for p in s.points(0.5) if p[0] > PL.IN_SEAM and 70.0 < p[1] < 120.0]
    assert w10 and all(p[0] == pytest.approx(level[0], abs=0.05) for p in w10)
    fit = 0.5
    over = {r.id: min([math.inf] + [p[2] - d / 2 for c in chains[r.id] for s in c for segs, d in s.lines()
                                    for p in H._points(segs, 1.0) if x0 - fit <= p[0] <= x1 + fit and y0 < p[1] <= y1])
            for r in H.RUNS}
    assert sum(v < math.inf for v in over.values()) >= 12 and min(over.values()) >= top + 1.0 + H.AIR, over
    plus = {(e.terminal, e.tie) for e in reliefs["W8"]}
    assert ("inlet cups", "RR-J2") in plus and ("f2 north", "RR-P1") in plus
    gnd = [e for e in reliefs["W11a"] if e.tie == "RR-J2"]
    mine = [e for e in reliefs["W8"] if e.tie == "RR-J2"]
    assert len(gnd) == len(mine) == 1 and mine[0].straight == pytest.approx(gnd[0].straight) and mine[0].straight <= END_REACH / 2


DRIVER_RUNS = ("W1", "W10", "W11a", "W11b", "W11f")


@pytest.mark.parametrize("row", H.ROWS)
def test_either_way_round_the_drivers_runs_keep_every_rule(L, machine, row):
    """Requirements 63 to 68 for the TB6600 with its signal block at either end of its terminal
    row: no drawing gives the order, and Riley has no driver yet. The runs to it are laid for
    each row on that row's own saddles; every other run is the same either way. Each ends at
    that row's terminals; at every end a tie it names is within 40 mm in a straight line with no
    more than 80 mm of cable; every tie it names holds it; no stretch of it is unheld for over
    120 mm; no bend is tighter than its rule and its pieces meet tangent; it passes through no
    part, the driver drawn with that row, and no fastener, at nominal and at largest; no two
    runs touch outside a bundle at either size; the motor's runs keep 30 mm from the signal
    runs; and the table's cut length covers it."""
    hardware, others = machine
    assert tuple(r.id for r in H.RUNS if r.rows) == DRIVER_RUNS and H.ROWS == P.TB6600_ORDERS
    if row != H.DRAWN_ROW:                                    # the driver drawn with its row mirrored
        x0, x1 = P.TB6600_BOX[:2]
        others = others | {"driver": others["driver"].mirror(Plane(origin=((x0 + x1) / 2, 0.0, 0.0), z_dir=(1, 0, 0)))}
    span = VC.tb6600_terminal_x(row)
    en = H.ends(L, row=row)
    for block, (a, b) in span.items():
        assert en[f"tb6600 {block}"][0] == pytest.approx((a + b) / 2)
    for big in (False, True):
        cs, drawn = H.chains(L, big, row=row), H.chains(L, big)
        assert {rid: c for rid, c in cs.items() if rid not in DRIVER_RUNS} == \
               {rid: c for rid, c in drawn.items() if rid not in DRIVER_RUNS}
        sections = [(H.RUN[rid], i, j, sec) for rid in DRIVER_RUNS for i, c in enumerate(cs[rid]) for j, sec in enumerate(c)]
        assert _overlaps(sections, others) == {}, (row, big)
        assert H.crossings(L, big, row) == (), (row, big)
        for r, i, j, sec in sections:
            k = H.STOCK[sec.stock]
            if sec.cores:
                assert min(_least_bend(c) for c in sec.cores) >= (H.FORM if sec.free else H.BEND) * k.core - 1e-6, (r.id, i, j)
            else:
                assert sec.least_bend() >= (k.form if sec.free else k.bend) - 1e-6, (r.id, i, j)
            assert sec.kinks() <= TANGENT, (r.id, i, j)
        for rid in DRIVER_RUNS:
            for chain in cs[rid]:
                assert all(_angle(a.heading(1), b.heading(0)) <= TANGENT for a, b in zip(chain, chain[1:])), rid
    for rid in DRIVER_RUNS:
        r, es = H.RUN[rid], H.relief(L, rid, row=row)
        assert any(e.terminal.startswith("tb6600") for e in es), rid
        for e in es:
            assert e.tie in r.tied(row) and e.straight <= END_REACH and e.free <= END_FREE, (rid, e)
        hd = H.held(L, rid, row=row)
        on = set().union(*(h.ties for h in hd))
        assert [n for n in r.tied(row) if n not in on] == [n for n in r.tied(row) if n in H.OWN_ANCHOR.values()], rid
        assert max(b - a for h in hd for a, b in h.gaps()) <= TIE_SPAN, rid
        assert sum(H._pieces(L, rid, row=row)) + r.spare <= CUT[rid], rid
    cs = H.chains(L, row=row)
    pts = {rid: [p for c in cs[rid] for s in c for p in s.points(2.0)] for rid in ("W1", "W11a", "W11b", "W2", "W3", "W4")}
    assert min(math.dist(p, q) for a in ("W2", "W3", "W4") for b in ("W1", "W11a", "W11b")
               for p in pts[a][::2] for q in pts[b]) >= QUIET


def test_each_rows_driver_runs_are_tied_on_that_rows_saddles_and_cut_for_the_longer(L):
    """Saddles, routes and slack for both rows. With the signal block west, the drive's
    signal bundle ends on RR-F1, the 0 V and the sense pair go on to RR-F2 west of the power
    block and the supply comes onto RR-F3 east of it, the motor leads down RR-S1. With it east
    the bundle goes on along its lane through F1 to RR-G1, the supply on west along its lane
    through F3 and F2 to RR-G3, and the motor leads on along the wall over S1 to RR-S2. There
    the power block stands by the bay's corner: a cable coming down it off TB-RR-W2 cannot lie
    along the bar of a saddle west of the block (it needs its least bend clear of the corner and
    a clear length before the bar's middle), and the block is within a formed end of that
    bridge, so the 0 V and the sense pair are formed off it. Each run is cut for the row that
    needs more.

    Requirements 63 (the harness is part of the model), 64 (strain relief at every end) and 65 (held
    along the way)."""
    names = {row: C.TB6600_STATIONS[row] for row in H.ROWS}
    west, east = H.ROWS
    assert H.RUN["W1"].tied(west)[-1] == names[west]["motor"] and H.RUN["W1"].tied(east)[-1] == names[east]["motor"]
    assert H.RUN["W10"].tied(west)[-1:] == (names[west]["signal"],)
    assert H.RUN["W10"].tied(east)[-2:] == (names[west]["signal"], names[east]["signal"])
    assert H.RUN["W11a"].tied(west)[-3:] == ("TB-RR-W2", names[west]["signal"], names[west]["power west"])
    assert H.RUN["W11a"].tied(east)[-1] == "TB-RR-W2"
    assert H.RUN["W11b"].tied(west)[-1] == names[west]["power east"]
    assert H.RUN["W11b"].tied(east)[-3:] == (names[west]["power east"], names[west]["power west"], names[east]["power east"])
    assert H.RUN["W11f"].tied(east)[0] == "TB-RR-W2"
    assert H.ZERO_V_ON_FLOOR == {west: True, east: False}
    # where the west row's rule would put a saddle west of the east row's power block
    short, far = P.TIE_CLEAR + P.LEAD_FORM[0.75] + P.TIE_EASE, P.TB6600_BOX[2] - P.TB6600_LANE[1]
    west_of = C._on_floor("RR", sum(VC.tb6600_terminal_x(east)["power"]) / 2 - short, far, H.X)
    for k, rid in (("1x0.75", "W11a"), ("2x0.25", "W11f")):
        w2, r, d = H._hold(L, "TB-RR-W2", k), H.STOCK[k].bend, H.STOCK[k].d
        at = tuple(c + o * (west_of.reach + d / 2) for c, o in zip(west_of.at, west_of.off))
        assert H._link(w2, H.NY, H._hold(L, names[west]["signal"], k), H.X, r)[1][0] > PL.IN_SEAM + d / 2   # onto F1 in the bay
        assert H._link(w2, H.NY, at, H.X, r)[1][0] < PL.IN_SEAM                    # onto that one only through the wall
        (gnd,) = [e for e in H.relief(L, rid, row=east) if e.terminal == "tb6600 power"]
        assert gnd.tie == "TB-RR-W2"
    assert "power west" not in names[east]                                         # so no saddle stands there
    for rid in DRIVER_RUNS:
        need = {row: sum(H._pieces(L, rid, row=row)) + H.RUN[rid].spare for row in H.ROWS}
        assert H.cut_length(L, rid) == 10 * math.ceil(max(need.values()) / 10.0), rid
    assert sum(H._pieces(L, "W10", row=east)) > sum(H._pieces(L, "W10", row=west)) + 20.0      # the east row is longer
    assert sum(H._pieces(L, "W11b", row=east)) > sum(H._pieces(L, "W11b", row=west)) + 40.0


@pytest.mark.parametrize("which", [1, 2], ids=["least", "most"])
def test_the_host_leads_keep_every_rule_at_both_ends_of_what_the_boards_makers_leave_open(L, statics, monkeypatch, which):
    """Requirements 63 to 66 for the two leads from the host boards, whichever boards arrive.
    The CP2102N Friend's PCB is 1.6 +-0.16 thick and lies component face down, so the bare face
    its lead is soldered to stands 1.44 to 1.76 over the rails; the Prop Plug's socket stands
    0.7 to 1.6 nearer the plate, by what its USB end overhangs. Each lead is laid to both ends
    of its range: it starts on the pads or in the socket, is tied within 40 mm and 80 mm of
    cable, bends no tighter than its forming bend, meets its run tangent, passes through
    neither the block, the plate nor the board at that size, and the table's length covers it."""
    ctrl, prog = VC.host_board("ctrl_adapter"), VC.host_board("prop_plug")
    assert ctrl.thick[1:] == pytest.approx((1.44, 1.76)) and prog.mouth[1:] == (0.7, 1.6)
    pads, sock = VC.ctrl_pads(), VC.prop_plug_socket()
    shift = prog.mouth[0] - prog.mouth[which]
    pads, sock = (pads[0], pads[1], ctrl.face + ctrl.thick[which]), (sock[0] + shift, sock[1], sock[2])
    hx0, hx1, *rest = VC.prop_header()
    boards = {"ctrl_adapter": ctrl.pcb(ctrl.thick[which]) + ctrl.socket(),
              "prop_plug": prog.pcb() + prog.socket(prog.mouth[which]) + box(hx0 + shift, hx1 + shift, *rest)}
    others = {n: statics[n] for n in ("usb_block", "usb_plate", "tray_rl", "lid_rl")} | boards
    others["edge_board"] = VC.edge_board_envelope()
    monkeypatch.setattr(VC, "ctrl_pads", lambda: pads)
    monkeypatch.setattr(VC, "prop_plug_socket", lambda: sock)
    cached = (H.ends, H._route)
    for c in cached:
        c.cache_clear()
    try:
        cs = H.chains(L)
        for rid, name, at in (("W12b", "ctrl pads", H._add(pads, (0.0, 0.0, H.STOCK["4x0.25"].core / 2 + H.LAY))),
                              ("W12d", "prop plug", sock)):
            (chain,) = cs[rid]
            assert chain[0].start == pytest.approx(at), rid
            (e,) = [e for e in H.relief(L, rid) if e.terminal == name]
            assert e.tie == "TB-RL-E5" and e.straight <= END_REACH and e.free <= END_FREE, (rid, e)
            k = H.STOCK[chain[0].stock]
            assert chain[0].free and min(_least_bend(core) for core in chain[0].cores) >= H.FORM * k.core - 1e-6, rid
            assert chain[0].kinks() <= TANGENT and _angle(chain[0].heading(1), chain[1].heading(0)) <= TANGENT, rid
            assert _overlaps(((H.RUN[rid], 0, j, sec) for j, sec in enumerate(chain)), others) == {}, rid
            assert sum(H._pieces(L, rid)) + H.RUN[rid].spare <= CUT[rid], rid
    finally:
        monkeypatch.undo()
        for c in cached:
            c.cache_clear()


def test_one_dc_dc_feeds_the_drive_side_and_the_encoder(L, chains):
    """The drive side's 5 V DC-DC is the only one: W11e feeds its input pins and W11g takes
    four cores off its output pins, two on each, to J21 (SC_5V through W10's splice, and
    EN_GND) and to J25 (VIN and EN_GND, the encoder's supply).

    Requirement 70 (every lead ends in a plug, a lever or a terminal)."""
    en = H.ends(L)
    assert [k for k in en if k.startswith("dcdc")] == ["dcdc 5v pins"]
    pins = en["dcdc 5v pins"]
    assert math.dist(chains["W11e"][0][-1].end, pins) < 1e-6
    feed = chains["W11g"]
    assert math.dist(feed[0][0].start, pins) < 1e-6 and feed[0][0].stock == H.RUN["W11g"].wire == "4x0.25"
    assert [c.ref for c in H.RUN["W11g"].crimps] == ["Edge J21", "Edge J25"]
    assert H.RUN["W11g"].crimps[1].ways == (".1", ".3")
    assert "+Vout" in H.RUN["W11g"].src and "two cores on each" in H.RUN["W11g"].src


def test_the_feeds_to_the_dc_dc_pass_under_the_lids_screw_boss(L, statics, chains):
    """Requirement 63, on the rear-left bay's rear wall: the lid's screw boss comes down over
    the saddles' line between RL-N3 and RL-N4. The two runs that climb to RL-N4 beside the
    carrier are still under it there."""
    assert H.LID_UNDER == pytest.approx(statics["lid_rl"].bounding_box().min.Z)
    x0, x1 = -P.REAR_LID_SCREW_X[1] - PL.LID_BOSS_D / 2, -P.REAR_LID_SCREW_X[1] + PL.LID_BOSS_D / 2
    for rid in ("W11e", "W11g"):
        d = H.STOCK[H.RUN[rid].wire].d
        under = [p for s in chains[rid][0] for p in s.points(0.5) if x0 <= p[0] <= x1 and p[1] > 150.0]
        assert under and max(p[2] for p in under) + d / 2 <= H.LID_UNDER - H.AIR + 0.05, rid
        n4 = H._hold(L, "RL-N4", H.RUN[rid].wire)
        assert n4[2] + d / 2 > H.LID_UNDER                                 # the saddle itself is above the boss's foot


# --- requirement 70 ---------------------------------------------------------------------------
def test_every_device_lead_ends_in_a_plug_a_lever_or_a_screw_terminal(L, reliefs):
    """Requirement 70. Each run names the connector at both ends, and junction X1's eight
    Wagos take the relay chain's three joints and the two buses, so the Edge board, the
    TB6600, the relay and each control lift out without cutting or disturbing another run.
    Every core that ends in X1 has a port of its own, no Wago takes more than its three, and
    the split buses are linked. (That each run is marked with its ID at both ends is the
    README's instruction.)"""
    assert sorted(H.WAGO.values()) == list(range(len(VC.wago_cells()))) == list(range(P.WAGO_GRID[0] * P.WAGO_GRID[1]))
    assert {"N1", "N2", "N3"} <= set(H.WAGO) and sum(k.startswith("0V") for k in H.WAGO) == 3
    for r in H.RUNS:
        assert ";" in r.connectors or r.kind == "outside" or "bought" in r.connectors or "housings" in r.connectors, r.id
    x1 = H.x1(L)
    ports = [(joint, port) for joint, cores in x1.items() for port, _ in cores]
    assert len(ports) == len(set(ports)) == 22 and all(len(cores) <= 3 for cores in x1.values())
    runs = {joint: sorted(run for _, run in cores) for joint, cores in x1.items()}
    assert runs["N1"] == ["W5d", "W6a"] and runs["N2"] == ["W5a", "W5d"] and runs["N3"] == ["W11c", "W5a", "W7"]
    assert runs["SW a"] == ["W11c", "W11c", "W6a"] and runs["SW b"] == ["W11c", "W11d", "W11e"]
    assert runs["0V a"] == ["W11c"] * 3 and runs["0V b"] == ["W11c", "W11d", "W11e"] and runs["0V c"] == ["W11a", "W11c", "W13"]
    doc = H.document(L)
    assert "Mark both ends" in doc and all(f"| {cell} | {name} |" in doc for name, cell in H.WAGO.items())


EDGE_PCB = Path(__file__).parent.parent / "EdgeBoard" / "KiCad" / "MaD_Edge.kicad_pcb"
FITTED = {"ferrule": "ferrule", "quick_connect": "4.8 mm receptacles", "butt_splice": "butt splices",
          "ring_terminal": "ring lug"}     # how a run's connectors name each fitting


def _edge_headers() -> dict[str, dict[str, str]]:
    """The Edge v0.3 board's connectors: ref -> {pad: net}, its numbered pads only."""
    out = {}
    for fp in EDGE_PCB.read_text().split("\n\t(footprint ")[1:]:
        ref = re.search(r'\(property "Reference" "([^"]+)"', fp).group(1)
        pads = {}
        for pad in fp.split("\n\t\t(pad ")[1:]:
            name, net = re.match(r'"([^"]*)"', pad).group(1), re.search(r'\(net (?:\d+ )?"([^"]*)"', pad)
            if name.isdigit():
                pads[name] = net.group(1) if net else ""
        out[ref] = pads
    return out


def test_each_runs_crimps_and_fittings_are_what_its_connectors_name_on_the_boards_headers():
    """Requirement 70, the terminations. Each housing a run is crimped into is named at its ends
    with the ways it fills, an Edge housing has the ways its header on the Edge v0.3 board has
    pads (J5..J8 are 2 x 2, J13..J17 1 x 3), and a Micro-Fit part number a run names is its
    housing's at that header. No way takes two runs' cores: a 26-30 AWG contact takes one core,
    so two feeds to one way (W10's and W11g's 5 V at J21.1) meet in a splice before it. Each
    fitting is the kind the run's ends name, every screw terminal they name takes a ferrule, and
    a ferrule's stock says its copper."""
    headers = _edge_headers()
    owner: dict[tuple[str, str], list[str]] = {}
    for r in H.RUNS:
        text = " ".join((r.src, r.dst, r.connectors, r.shield))
        crimped = any(w in r.connectors for w in ("Micro-Fit", "crimp", "SL ", "housing"))
        assert crimped == bool(r.crimps), r.id
        for c in r.crimps:
            board, ref = c.ref.rsplit(" ", 1)
            assert board in text and re.search(rf"\b{ref}\b", text), (r.id, c.ref)
            assert all(w in text for w in c.ways if not w.isdigit()), (r.id, c.ref)      # Edge J1's ways go unnamed
            ways = H.WAYS[H.HOUSING[c.ref]]
            numbered = [w.lstrip(".") for w in c.ways if re.fullmatch(r"\.?\d+", w)]
            assert len(c.ways) <= ways and all(1 <= int(w) <= ways for w in numbered), (r.id, c.ref)
            if board == "Edge":
                assert len(headers[ref]) == ways and set(numbered) <= set(headers[ref]), (r.id, c.ref)
            for w in c.ways:
                owner.setdefault((c.ref, w), []).append(r.id)
        named = set(re.findall(r"\b43\d{3}-\d{4}\b", r.connectors))
        if named:
            assert named == {S.record(H.HOUSING[c.ref]).maker_pn for c in r.crimps
                             if H.HOUSING[c.ref].startswith("microfit")}, r.id
        for f in r.fits:
            assert f.kind in H.FITTINGS and f.n > 0 and FITTED[f.kind] in r.connectors, (r.id, f.kind)
            copper = H.STOCK[r.wire].copper
            assert f.kind != "ferrule" or (copper and set(copper) <= set(H.FERRULE)), r.id
        assert ("ferrule" in r.connectors) == any(f.kind == "ferrule" for f in r.fits), r.id
        assert all("ferrule" in end for end in r.connectors.split(";") if "terminal" in end), r.id   # each screw terminal
    assert {k: v for k, v in owner.items() if len(v) > 1} == {}
    assert headers["J21"]["1"].endswith("SC_5V") and [w for w, n in headers["J21"].items() if n.endswith("SC_5V")] == ["1"]
    assert "splice" in H.RUN["W10"].connectors and "splice" in H.RUN["W11g"].connectors
    assert sorted(H.HOUSING) == sorted(H.filled())


def test_the_terminations_are_counted_from_the_runs_ends(L, monkeypatch):
    """A housing a connector, a contact a way filled (a Micro-Fit's by the core crimped into it: the
    hook-up wire's, or a cable's own), and each fitting on its record, a ferrule sized by its
    stock's copper: the motor's leads take four of each size they may come in. Adding a ferrule
    end to a run adds one to the buy list's count.

    Requirements 70 (wiring service) and 71 (bought from McMaster-Carr or Digi-Key)."""
    t = H.terminations()
    assert t["microfit_10"] == 2
    micro = {ref: ways for ref, ways in H.filled().items() if H.HOUSING[ref].startswith("microfit")}
    cable = {ref: ways for ref, ways in micro.items() if ref in ("Edge J9", "Edge J20")}       # W4's and W2's cores
    assert t["microfit_female_26_30"] == sum(len(w) for w in cable.values()) == 9
    assert t["microfit_female_20_24"] == sum(len(w) for ref, w in micro.items() if ref not in cable) == 29
    assert len(H.contacts()) == sum(len(w) for w in H.filled().values())
    for r in H.RUNS:
        for c in r.crimps:
            if H.HOUSING[c.ref].startswith("microfit"):
                hookup = H.STOCK[r.wire].copper == (0.25,)
                assert hookup or r.wire in ("signal", "encoder"), r.id
                assert H.contact(c.ref, r.wire) == ("microfit_female_20_24" if hookup else "microfit_female_26_30"), r.id
                assert f"Micro-Fit contacts {H.MICROFIT_NAMED[H.contact(c.ref, r.wire)]}" in dict(
                    (row[0], row[4]) for row in H.rows(L))[r.id], r.id
            else:
                assert H.contact(c.ref, r.wire) == H.CONTACT[H.HOUSING[c.ref]], r.id
    assert set(H.STOCK["motor"].copper) == set(H.MOTOR_COPPER) == {0.25, 0.34}
    w1 = Counter({H.FERRULE[mm2]: 4 for mm2 in H.MOTOR_COPPER})
    monkeypatch.setattr(H, "RUNS", tuple(r for r in H.RUNS if r.id != "W1"))
    assert t - H.terminations() == w1
    monkeypatch.setattr(H, "RUNS", tuple(replace(r, fits=r.fits + (H.Fit("ferrule", 1),)) if r.id == "W13" else r
                                         for r in H.RUN.values()))
    assert H.terminations() - t == Counter({"ferrule_075": 1})
