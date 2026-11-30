"""Requirement 71: every bought part can be bought again, from two places.

Every bought part the model draws or counts has a record in sourcing.py; every record is defined
by a standard or a maker's part number and has two independent sellers or a single-source mark
with its reason and replacement; every check names a parameter that exists and accepts its
modelled value; and the README's buy list and fastener table and docs/where_to_buy.md are what
the records and the model's counts generate.
"""


import pytest

import assembly as A
import hardware as HW
import params as P
import sourcing as S
import viewer_export as VE


@pytest.fixture(scope="module")
def L():
    return A.layout()


@pytest.fixture(scope="module")
def counts(L):
    return VE.bought_counts(L)


def test_every_record_is_defined_and_sold_by_two_independent_sellers_or_says_why_not():
    bad = {r.id: S.problems(r) for r in S.RECORDS if S.problems(r)}
    assert bad == {}
    assert len(S.BY_ID) == len(S.RECORDS)                                         # ids are unique
    for r in S.RECORDS:
        if r.sourcing == "single_source":
            assert r.single_source_reason and r.single_source_replacement, r.id
        else:
            assert len({s.company for s in r.sources}) >= 2, r.id


def test_two_storefronts_of_one_company_or_two_marketplace_listings_are_not_two_sources():
    a = S.zoro("x")
    grainger = S.Source("Grainger", "named_shop", "Grainger")
    assert not S.independent((a, grainger))
    assert not S.independent((S.amazon("A"), S.Source("eBay", "marketplace", "eBay")))
    assert S.independent((S.amazon("A"), S.belmetric("B")))


def test_a_makers_part_has_two_sellers_that_are_not_marketplaces():
    """Requirement 71: a maker's part needs two authorised distributors, or the maker's own shop and
    one more; a marketplace listing beside one distributor is not enough. A standard part may lean
    on one marketplace listing."""
    dk, mouser = S.digikey("1"), S.mouser("2")
    assert not S.distributed((dk, S.amazon("A"))) and S.distributed((dk, mouser))
    assert not S.distributed((dk, S.digikey("3")))                                 # two storefronts of one company
    maker = S.Record("x", "Wiring", "x", "maker_pn", "x", maker="m", maker_pn="p", sources=(dk, S.amazon("A")))
    assert S.problems(maker) == ["a maker's part without two sellers that are not marketplaces"]
    standard = S.Record("y", "Fasteners", "y", "standard", "ISO 4762 M3 x 8", sources=(S.belmetric("B"), S.amazon("A")))
    assert S.problems(standard) == []
    for r in S.RECORDS:
        if r.defined_by_kind == "maker_pn" and r.sourcing == "dual":
            assert S.distributed(r.sources), r.id


def test_the_model_orders_fifteen_kinds_of_screw_each_from_two_independent_sellers(L):
    """Fifteen kinds of screw, every one a standard part sold by two independent sellers; the guide
    pins beside them are black, as requirement 50 asks of anything that shows."""
    counted = {rid for rid, w in VE.hardware_counts(L).items() if sum(w.values())}
    screws = sorted(rid for rid in counted if S.record(rid).group == "Fasteners")
    assert len(screws) == 15, screws
    for rid in screws:
        r = S.record(rid)
        assert r.defined_by_kind == "standard" and r.sourcing == "dual" and S.independent(r.sources), rid
    pin = S.record("dowel_3x32")
    assert "black" in pin.name and any(c.accepted == frozenset({"black"}) for c in pin.checks)


def test_the_rail_nut_is_drawn_as_the_maker_draws_it_lying_along_the_slot():
    """The 13179 from 80/20's specs table: 20.0 long, its neck 8.0 wide standing 3.0 (A 8.70 less
    C 5.70) up into the mouth, its wings across the hooks, a V bottom. Drawn lying along the
    slot it touches no aluminium; drawn with its shoulder 1 mm higher it would cut the hooks."""
    import vitamins as V
    (f, *_) = A.rail_fasteners()
    assert HW.tnut_size(f) == P.TNUT_M3 == (20.0, 14.3, 5.7) and P.TNUT_M3_NECK == pytest.approx((8.0, 3.0))
    column = V.column(2 * f.entry[2])
    nut = HW.tnut(f)
    assert nut.is_valid and (nut & column).volume < 1e-6
    bb = nut.bounding_box()
    assert sorted(round(x, 3) for x in bb.size) == sorted((20.0, 14.3, 8.7))
    lip = P.SLOT_LIP
    try:
        P.SLOT_LIP = lip - 1.0
        assert (HW.tnut(f) & column).volume > 1e-3
    finally:
        P.SLOT_LIP = lip


def test_every_check_names_a_parameter_that_exists_and_accepts_its_modelled_value():
    outside = []
    for r in S.RECORDS:
        for c in r.checks:
            if c.param:
                v = S.modelled(c.param, P)
                if not S.accepts(c, v):
                    outside.append((r.id, c.param, v, c.accepted))
    assert outside == []


def test_every_check_has_a_pass_band_and_says_what_to_do_outside_it_and_none_waits_on_a_print():
    """No printed part waits for a delivery: a check is made on arrival against a band the printed
    parts already take, and says what the builder does with a part outside it. A check that
    leaves its band open, or says nothing for a part outside it, is a fault in its record."""
    for r in S.RECORDS:
        for c in r.checks:
            assert c.when in S.WHENS and "print" not in c.when, (r.id, c.what)
            assert isinstance(c.accepted, frozenset) or c.accepted != (None, None), (r.id, c.what)
            assert c.outside, (r.id, c.what)
            assert not any(w in (c.what + c.how).lower() for w in ("then print", "before printing", "measure and set")), (r.id, c.what)
    open_band = S.Check("x", "", (None, None), "on arrival", "calipers", "return it")
    silent = S.Check("x", "", (1.0, 2.0), "on arrival", "calipers", "")
    for bad, why in ((open_band, "check without a pass band"), (silent, "check that does not say what to do outside its band")):
        r = S.Record("x", "Frame", "x", "standard", "x", sources=(S.belmetric("a"), S.mcmaster("b")), checks=(bad,))
        assert S.problems(r) == [why]


def _band(rid: str, param: str) -> tuple:
    (c,) = [c for c in S.record(rid).checks if c.param == param]
    return c.accepted


def test_each_arrival_band_is_the_range_the_printed_parts_are_built_for(L):
    """A band in sourcing.py is the range its printed parts take, by name: the tests that build
    both ends of a params range (test_drive, test_top, test_console, test_plinth, test_harness)
    then prove the band, and a range that moves in params cannot leave its check behind."""
    import harness as H
    from parts import console, plinth
    lo_hi = {
        ("encoder", "ENC_OUTLET_H"): P.ENC_OUTLET_H_RANGE,
        ("encoder", "ENC_OUTLET_IN"): P.ENC_OUTLET_IN_RANGE,
        ("encoder", "ENC_GLAND_AF"): (None, P.ENC_GLAND_AF_MAX),
        ("encoder", "ENC_BODY_D_MAX"): (None, P.ENC_BODY_D_MAX),
        ("encoder", "ENC_BODY_L_MAX"): (None, P.ENC_BODY_L_MAX),
        ("encoder", "ENC_SHAFT_L"): P.ENC_SHAFT_L_RANGE,
        ("encoder", "ENC_LEAD_D_MAX"): (None, P.ENC_LEAD_D_MAX),
        ("slot_cover", "SLOT_COVER_IN_MAX"): (None, P.SLOT_COVER_IN_MAX),
        ("motor", "MOTOR_LEAD_D"): (None, P.MOTOR_LEAD_MOST),
        ("estop", "XB5_BEHIND"): (None, P.XB5_BEHIND_MAX),
        ("reset_button", "XB5_BEHIND"): (None, P.XB5_BEHIND_MAX),
        ("estop_legend", "ESTOP_LEGEND_T"): P.ESTOP_LEGEND_T_RANGE,
        ("estop_legend", "ESTOP_LEGEND_BORE"): P.ESTOP_LEGEND_BORE_RANGE,
        ("edge_board", "EDGE_PCB_T"): P.EDGE_PCB_T_RANGE,
        ("navkey", "NAVKEY_PCB[2]"): (P.NAVKEY_PCB[2] - P.NAVKEY_PCB_T_BAND, P.NAVKEY_PCB[2] + P.NAVKEY_PCB_T_BAND),
        ("driver_tb6600", "DRIVER_L"): (None, P.DRIVER_L + 2 * console.TB_FIT),
        ("brick_24v", "PLUG_24V_L"): (None, P.PLUG_24V_MOST[0]),
        ("brick_24v", "PLUG_24V_D"): (None, P.PLUG_24V_MOST[1]),
        ("brick_24v", "BRICK_LEAD[0]"): (4.5, P.BRICK_LEAD[1]),
        ("wago_221_413", "WAGO_221[0]"): (P.WAGO_221[0], P.WAGO_221_MOST[0]),
        ("wago_221_413", "WAGO_LEVER"): (None, P.WAGO_LEVER_MOST),
        ("ctrl_adapter", "CTRL_ADAPTER[2]"): (P.CTRL_ADAPTER[2] - 0.16, P.CTRL_ADAPTER[2] + 0.16),
        ("ctrl_adapter", "USB_C_AXIS_ABOVE_PCB"): (P.USB_C_AXIS_ABOVE_PCB - P.HOST_AXIS_BAND, P.USB_C_AXIS_ABOVE_PCB + P.HOST_AXIS_BAND),
        ("ctrl_adapter", "USB_C_MOUTH[0]"): P.USB_C_MOUTH[1:],
        ("prop_plug", "PROP_PLUG_PCB_T[0]"): P.PROP_PLUG_PCB_T[1:],
        ("prop_plug", "PROP_PLUG_OVER_ALL[0]"): P.PROP_PLUG_OVER_ALL[1:],
        ("prop_plug", "MICROB_AXIS_ABOVE_PCB"): (P.MICROB_AXIS_ABOVE_PCB - P.HOST_AXIS_BAND, P.MICROB_AXIS_ABOVE_PCB + P.HOST_AXIS_BAND),
        ("prop_plug", "MICROB_MOUTH[0]"): P.MICROB_MOUTH[1:],
        ("nut_m3", "NUT_AF[M3]"): plinth.LID_NUT_AF,
        ("r_inrush", "R_INRUSH[0]"): (None, P.R_INRUSH[0]),
        ("r_inrush", "R_INRUSH[1]"): (None, P.R_INRUSH[1]),
    }
    for (rid, param), want in lo_hi.items():
        got = _band(rid, param)
        assert got == pytest.approx(want), (rid, param, got, want)
    # a device's own cable: what must come is the run's cut length and the length to terminate it, and no more than
    # the shortest the device is shipped with
    for rid, run, what in (("motor", "W1", "the leads' length"), ("encoder", "W2", "the cord's length"),
                           ("load_cell", "W3", "the four leads' length")):
        (c,) = [c for c in S.record(rid).checks if c.what.startswith(what)]
        wire = next(r.wire for r in H.RUNS if r.id == run)
        assert H.cut_length(L, run) + H.TERMINATE <= c.accepted[0] <= H.DEVICE_LEAD[wire], rid


def test_every_parameter_a_record_names_exists():
    missing = [(r.id, u) for r in S.RECORDS for u in r.used_by
               if u.split("[")[0].isupper() and not hasattr(P, u.split("[")[0])]
    assert missing == []


def test_every_bought_part_the_model_draws_has_a_record(L):
    drawn = VE.drawn_bought(L)
    assert [n for n in drawn if n not in VE.VITAMIN_RECORDS] == []
    assert [n for n in VE.VITAMIN_RECORDS if n not in drawn] == []                # nothing stale
    assert sorted({rid for recs in VE.VITAMIN_RECORDS.values() for rid, _ in recs} - set(S.BY_ID)) == []


def test_every_screw_t_nut_nut_and_washer_the_model_counts_has_a_record(L):
    counted = VE.hardware_counts(L)
    assert sorted(set(counted) - set(S.BY_ID)) == []
    for owner, f in VE._owners(L):
        assert HW.record_id(f) in S.BY_ID, (owner, f.size, f.length)
        assert f.entry is None or HW.tnut_record_id(f) in S.BY_ID, owner


def test_every_record_is_counted_by_the_model_or_says_what_to_buy(counts):
    """A record the model draws or counts takes its quantity from the model; the rest (what
    goes outside the machine, connectors and contacts on the Edge board's BOM, consumables and
    tools) carry their own, and are named in VE.NOT_DRAWN so a record cannot drop out unseen."""
    for r in S.RECORDS:
        if r.id in VE.NOT_DRAWN:
            assert counts.get(r.id, 0) == 0, r.id
        else:
            assert counts.get(r.id, 0) > 0, r.id
    assert sorted(set(VE.NOT_DRAWN) - set(S.BY_ID)) == []


def test_the_counts_are_the_models(L, counts):
    """Spot checks that the counts come from the drawn parts and the fasteners, by record."""
    fs = [f for _, f in VE._owners(L)]
    assert counts["tnut_m3"] == len(A.rail_fasteners()) == 24
    assert counts["m3x12"] >= len(A.rail_fasteners())
    assert counts["tnut_m5_hammer"] + counts["tnut_m5_roll_in"] == sum(f.entry is not None and f.size == "M5" for f in fs)
    assert counts["limit_switch"] == 4 and counts["bearing_625zz"] == 2 and counts["wago_221_413"] == 8
    assert counts["dowel_3x32"] == 4 and counts["m3x45"] == 4 and counts["foot_pad"] == 4
    assert counts["corner_bracket"] == 5 and counts["m5x16_button_flange"] == 2 * counts["corner_bracket"]   # four at the column's foot, one behind the arm
    assert counts["extrusion_4040"] == 5 and counts["pulley_gt2_20t"] == 2
    assert counts["nut_m6"] == counts["nut_m6_square_thin"] == counts["m6x30_hex"] == 2


def test_the_readme_and_where_to_buy_are_what_the_records_generate(L, counts):
    readme = (A.OUT.parent / "README.md").read_text()

    def between(tag):
        a, b = f"<!-- {tag}:begin -->", f"<!-- {tag}:end -->"
        assert a in readme and b in readme, tag
        return readme.split(a)[1].split(b)[0].strip()
    assert between("buy") == VE.buy_markdown(counts)
    assert between("fasteners") == VE.bom_markdown(L, counts)
    assert between("checks") == VE.checks_markdown()
    assert VE.WHERE_TO_BUY.read_text() == VE.where_to_buy(counts)


def test_each_t_nut_is_drawn_from_its_makers_page():
    """The three 80/20 nuts the model sizes every slot fit by are read off 8020.net's specs
    tables, not a distributor's listing or a guess."""
    for rid in ("tnut_m5_hammer", "tnut_m5_roll_in", "tnut_m3"):
        r = S.BY_ID[rid]
        assert r.verified == "maker's page" and "UNVERIFIED" not in r.defined_by + r.note, rid
        assert any(src.seller_kind == "maker_shop" and src.last_read == "2026-11-21" for src in r.sources), rid
