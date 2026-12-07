"""Requirement 71: every bought part is bought from one seller.

Every bought part the model draws or counts has a record in sourcing.py; every record is defined
by a standard, a maker's part number or a catalogue number with its drawing; it is bought from one
seller, McMaster-Carr, Digi-Key or one of at most three other named shops, never a marketplace,
unless it is one of the named exceptions, which says why and names a second seller of another
company; every check names a parameter that exists and accepts its modelled value, and the printed
parts take the whole band; and the README's buy list, workshop list and fastener table and
docs/where_to_buy.md are what the records and the model's counts generate. The workshop (the
filament, tools and supplies a builder may already own) is optional: priced apart, in no machine
total and in no shop's order list.
"""

import dataclasses
import math
import re

import pytest
from build123d import Location, extrude

import assembly as A
import hardware as HW
import params as P
import sourcing as S
import viewer_export as VE
from parts import console


@pytest.fixture(scope="module")
def counts(L):
    return VE.bought_counts(L)


# --- the rule -------------------------------------------------------------------------------
def test_every_record_has_one_seller_of_the_named_shops_or_is_a_named_exception():
    """Requirement 71 (one seller per part)."""
    bad = {r.id: S.problems(r) for r in S.RECORDS if S.problems(r)}
    assert bad == {}
    assert len(S.BY_ID) == len(S.RECORDS)                                         # ids are unique
    assert {r.id for r in S.RECORDS if r.exception} == set(S.EXCEPTIONS)
    for r in S.RECORDS:
        if r.id in S.EXCEPTIONS:
            assert len(r.sources) == 2 and r.primary.company != r.second_seller.company, r.id
        else:
            assert r.sources == (r.primary,) and r.primary.company in S.PRIMARY + S.OTHER_SHOPS, r.id


def test_the_rule_names_each_way_a_record_can_break_it():
    """Requirement 71 (one seller per part)."""
    ok = S.Record("x", "Wiring", "x", "maker_pn", "x", maker="m", maker_pn="p", primary=S.digikey("1"))
    assert S.problems(ok) == []
    assert all(S.problems(dataclasses.replace(ok, primary=S.shop(name, "1", ""))) == [] for name in S.OTHER_SHOPS)
    shop = S.Source("BelMetric", "named_shop", "BelMetric", "B")
    cases = {
        "seller not McMaster-Carr, Digi-Key or a named shop": dict(primary=shop),
        "Digi-Key: a marketplace sells the part": dict(primary=dataclasses.replace(S.digikey("1"), seller_kind="marketplace")),
        "a second seller for a part that is not a named exception": dict(second_seller=S.mcmaster("2")),
        "no seller": dict(primary=None),
        "an exception without its reason, or a reason on a record that is not a named exception": dict(exception="why"),
        "Digi-Key: a price or stock seen without the date it was read": dict(primary=S.digikey("1", price="$1", read="x")),
        "McMaster-Carr: pack and unit disagree": dict(primary=S.mcmaster("2", pack=4, unit="pack of 5")),
    }
    for why, change in cases.items():
        assert S.problems(dataclasses.replace(ok, **change)) == [why], why
    # a marketplace's name on a storefront is enough, whatever the source calls itself
    amazon = dataclasses.replace(ok, primary=S.amazon_search("x"))
    assert S.problems(amazon) == ["seller not McMaster-Carr, Digi-Key or a named shop", "Amazon: a marketplace sells the part"]
    # a real record breaks the rule the same way
    coupler = S.record("coupler")
    assert S.problems(dataclasses.replace(coupler, primary=dataclasses.replace(coupler.primary, seller="Zoro", company="Zoro"))) == [
        "seller not McMaster-Carr, Digi-Key or a named shop"]
    assert S.problems(dataclasses.replace(coupler, second_seller=S.mcmaster("2463K4"))) == [
        "a second seller for a part that is not a named exception"]
    # a named exception keeps a second seller, of another company
    motor = dataclasses.replace(ok, id="motor", primary=shop, exception="why")
    assert S.problems(motor) == ["an exception without a second seller from another company"]
    assert S.problems(dataclasses.replace(motor, second_seller=S.amazon_search("x"))) == []
    assert S.problems(dataclasses.replace(S.record("motor"), second_seller=None)) == [
        "an exception without a second seller from another company"]


def test_the_buy_plan_keeps_to_mcmaster_digikey_and_at_most_three_other_shops_each_one_used():
    """The buy plan keeps to McMaster-Carr and Digi-Key and, where neither will do, as few other
    shops as will do: three at the most, each with its own storefront and each selling a machine
    line. No source is KB-3D, the 80/20 shop, Belmetric or Zoro: 80/20's parts are bought through
    Digi-Key and its pages are read only for their drawings. The coupler comes from the shop that
    sells the encoder.

    Requirement 71 (one seller per part)."""
    assert len(S.OTHER_SHOPS) == len(set(S.OTHER_SHOPS)) <= S.OTHER_SHOPS_MAX == 3
    assert not set(S.OTHER_SHOPS) & set(S.PRIMARY)
    ordinary = [r for r in S.RECORDS if r.id not in S.EXCEPTIONS]
    companies = {s.company for r in ordinary for s in r.sources}
    assert companies == set(S.PRIMARY) | set(S.OTHER_SHOPS)
    machine = {r.primary.company for r in ordinary if r.group != S.WORKSHOP}
    assert set(S.OTHER_SHOPS) <= machine                                          # no shop named for nothing
    assert S.record("coupler").primary.company == S.record("encoder").primary.company == "RobotShop"
    assert S.record("rail_mgn12").primary.company == "Zyltech"
    assert {S.record(rid).primary.company for rid in ("estop", "reset_button", "estop_legend")} <= set(S.PRIMARY)
    for r in S.RECORDS:
        for s in r.sources:
            assert not any(k in (s.seller + s.url).lower() for k in ("8020.net", "kb-3d", "belmetric", "zoro")), (r.id, s)


def test_no_part_is_bought_from_a_marketplace_but_as_a_named_exceptions_second_seller():
    """No record's seller is a marketplace, by its kind or by a marketplace's name on its
    storefront; an Amazon search is only ever a named exception's second seller, and every part's
    seller is an authorised distributor, a maker's own shop or a named shop.

    Requirement 71 (one seller per part)."""
    for r in S.RECORDS:
        s = r.primary
        assert s.seller_kind != "marketplace", (r.id, s.seller)
        assert not any(m.lower() in (s.seller + s.company + s.url).lower() for m in S.MARKETPLACES), r.id
        if r.second_seller is not None:
            assert r.id in S.EXCEPTIONS, r.id
    amazon = [r.id for r in S.RECORDS for s in r.sources if s.company == "Amazon"]
    assert amazon and set(amazon) <= set(S.EXCEPTIONS)
    assert {r.primary.seller_kind for r in S.RECORDS} <= {"authorised_distributor", "maker_shop", "named_shop"}


def test_the_e_stop_and_reset_state_their_listing_and_are_proved_after_assembly():
    """The two buttons in the motor-power safety chain state a UL recognition and their standards,
    carry the UL Recognized Component (or Listing) mark as an arrival check, and are proved after
    assembly not to defeat K1's latch. The RESET, whose page names no maker, is traced on arrival
    to its maker's UL file.
    The E-stop's NC is positive opening to IEC 60947-5-5, both take the bevel's cut and key, and
    the E-stop's two blocks must sit in the first tier. Each states the figures the model draws
    from its drawing, and the drawn body holds the drawing's.

    Requirements 35 (bought parts) and 71 (one seller per part)."""
    e, reset = S.record("estop"), S.record("reset_button")
    for r in (e, reset):
        assert "UL Recognized Component" in r.defined_by and re.search(r"\bUL 508\b", r.defined_by), r.id
        assert "60947-5-5" in r.defined_by and "CSA certified" in r.defined_by, r.id
        assert any(c.accepted == frozenset({"UR", "UL"}) and c.when == "on arrival" and "Recognized Component mark" in c.what
                   for c in r.checks), r.id
        assert r.drawing == r.primary.url and r.drawing_read == r.primary.last_read == S.BUTTON_READ, r.id
        assert any(c.what.startswith("its anti-rotation lug") and c.when == "on arrival" for c in r.checks), r.id
        assert "7/8 in (22 mm) cut-out" in r.defined_by and "panel up to 1/4 in (6.35)" in r.defined_by, r.id
        assert f"{P.BUTTON_DEPTH:g} deep" in r.defined_by and f"{P.BUTTON_BEHIND:g}" in r.defined_by, r.id
        assert "body 30.2 x 42.9" in r.defined_by and P.BUTTON_BODY[0] >= 30.2 and P.BUTTON_BODY[1] >= 42.9, r.id
    assert "positive opening" in e.defined_by and "UL file E14840" in e.defined_by and e.maker
    assert not reset.maker and any(c.accepted == frozenset({"traced"}) and "UL Product iQ" in c.what
                                   and c.when == "on arrival" for c in reset.checks)
    assert any("K1's latch" in c.what and c.when == "after assembly" for c in reset.checks)
    assert any("until RESET" in c.what and c.when == "after assembly" for c in e.checks)
    assert any("first tier" in c.what and c.when == "on arrival" for c in e.checks)
    assert (f"{P.ESTOP_KEY_W:g} key notch {P.ESTOP_KEY_FLAT:g} across" in e.defined_by
            and f"{P.ESTOP_CUT_D:g} cut" in e.defined_by and P.BUTTON_PANEL_MAX == 6.35)
    assert f"({P.ESTOP_HEAD[0]:g} mm) red mushroom" in e.defined_by and f"head {P.ESTOP_HEAD[1]:g} proud" in e.defined_by
    assert f"bezel 1.17 in ({P.RESET_BEZEL_D:g})" in reset.defined_by and f"head {P.RESET_HEAD_H:g} proud" in reset.defined_by


def test_the_model_counts_the_hammer_nuts_and_the_four_roll_in_nuts_under_the_switch_brackets(L, counts):
    """Every M5 into a slot takes the hammer nut but the four under the switch brackets, where a
    turned hammer nut would lie across a switch lead (tools/accesscheck.py, check (e)): those take
    the narrow roll-in nut. Each order covers its count, the hammer nut's in whole packs.

    Requirements 20 (reach, in the order it is built) and 71 (one seller per part)."""
    from parts import endstops as E
    assert (counts["tnut_m5_hammer"], counts["tnut_m5_roll_in"]) == (47, 4)
    roll_in = sorted(o for o, f in VE._owners(L) if f.entry is not None and HW.tnut_record_id(f) == "tnut_m5_roll_in")
    assert roll_in == sorted(E.name(k) for k in E.ORDER)
    trays = [f for o, f in VE._owners(L) if o.startswith("tray_") and f.entry is not None]
    assert len(trays) == 13 and {HW.tnut_record_id(f) for f in trays} == {"tnut_m5_hammer"}
    hammer, narrow = S.record("tnut_m5_hammer"), S.record("tnut_m5_roll_in")
    assert int(hammer.qty_buy) >= counts["tnut_m5_hammer"] and int(hammer.qty_buy) % hammer.primary.pack == 0
    assert int(narrow.qty_buy) == counts["tnut_m5_roll_in"] + 1
    assert any("under one tray" in c.what and c.when == "on arrival" for c in hammer.checks)
    assert "switch lead" in narrow.note


def test_the_m3_rail_nut_is_the_80_20_13179_not_mcmasters_20_mm_one():
    """McMaster-Carr's 5278N42 reads 'for 20 mm Rail' (single), its 40 mm being the double 20
    series: it is the 20-series spring-ball nut the record's not-this list names.

    Requirement 71 (one seller per part)."""
    r = S.record("tnut_m3")
    assert r.maker_pn == "13179" and any("5278N42" in n and "20 mm rail" in n for n in r.not_this)


def test_the_heat_shrink_covers_every_size_the_harness_takes():
    """The five Qualtek refills run from 3/64 in (1.2 mm, for the sleeve over a 28 AWG core) to
    1/4 in (over a butt splice, about 5 mm), each priced.

    Requirements 63 (the harness is part of the model) and 71 (one seller per part)."""
    r = S.record("heat_shrink_kit")
    sizes = ("3/64", "1/16", "3/32", "3/16", "1/4")
    assert all(f"{x} x" in r.defined_by for x in sizes) and all(x in r.maker_pn for x in sizes)
    assert len(r.primary.seller_pn.split(" + ")) == len(r.primary.price_seen.split(" + ")) == len(sizes)
    assert 3 / 64 * 25.4 <= 1.3 and 1 / 4 * 25.4 > 5.0
    assert "28 AWG" in S.record("dupont_contact").note


def test_the_wire_orders_cover_the_cut_lengths(L, counts):
    """The four 25 ft lengths of 24 AWG the build orders, one of each colour, cover what the harness
    cuts of each colour (harness.colour_lengths, from the colours the table gives each run) with
    the spare the buy list adds. The 22 AWG is a red and a black spool and the 18 AWG a red, a
    black and a green/yellow, and one spool is longer than all the harness cuts of that gauge, so
    no colour runs out; the green/yellow is the frame bond's (harness.BOND). The 22 AWG is a pair:
    one unit is one spool of each part number, at both prices.

    Requirements 63 (the harness is part of the model) and 71 (one seller per part)."""
    import harness as H
    spool = 25 * 0.3048
    signal = S.record("wire_24awg")
    assert "25 ft" in signal.primary.unit and int(signal.qty_buy[0]) == len(H.COLOURS) == 4
    assert all(re.search(rf"\b{colour}\b", signal.qty_buy) for colour in H.COLOURS)
    by_colour = H.colour_lengths(L)
    assert sum(by_colour.values()) == pytest.approx(counts["wire_24awg"], abs=0.03)
    for colour, metres in by_colour.items():
        assert metres * VE.WIRE_SPARE <= spool, colour
    for rid, colours in (("wire_18awg", "one red, one black and one green/yellow"), ("wire_22awg", "one red and one black")):
        r = S.record(rid)
        assert "25 ft" in r.primary.unit and colours in r.qty_buy, rid
        spools = int(r.qty_buy[0]) * len(r.primary.seller_pn.split(" + "))
        assert spools == colours.count("one") and counts[rid] * VE.WIRE_SPARE <= spool, rid
    bond = H.cut_length(L, "W13") / 1000 * VE.WIRE_SPARE                       # the frame bond, alone on its spool
    assert H.BOND in S.record("wire_18awg").note and "W13" in S.record("wire_18awg").note and bond <= spool
    assert {r.id for r in H.RUNS if H.BOND in r.colours} == {"W13"}
    pair = S.record("wire_22awg")
    assert len(pair.maker_pn.split(" + ")) == 2 and VE.line_cost(pair, pair.primary, pair.qty_buy, counts) == pytest.approx(2 * 2.95)


def test_no_record_buys_a_navkey_or_the_parts_only_a_navkey_takes():
    """The controls are the E-stop, RESET and the rocker. No record buys a navigation key, or
    the connectors, M2 screws, washers and coating that only a navkey would take.

    Requirement 71 (one seller per part)."""
    navkey_only = ("navkey", "microfit_1x5", "jst_phr5", "jst_sph", "m2x6", "washer_m2", "conformal_coating")
    assert [rid for rid in navkey_only if rid in S.BY_ID] == []
    assert [r.id for r in S.RECORDS if "navkey" in repr(r).lower()] == []


def test_the_dfrobot_pages_are_the_right_way_round():
    """product-1547 is the TB6600 driver and product-1601 the SEN0230 encoder.

    Requirement 71 (one seller per part)."""
    assert S.record("driver_tb6600").drawing == "https://www.dfrobot.com/product-1547.html"
    assert "product-1601" not in repr(S.record("driver_tb6600"))
    assert "product-1547" not in repr(S.record("encoder"))


def test_each_t_nut_is_drawn_from_its_drawing():
    """The three nuts the model sizes every slot fit by are read off a drawing, not a listing's
    title or a guess: the two 80/20 nuts off 8020.net's specs tables, bought through Digi-Key, and
    the hammer nut off McMaster-Carr's drawing of its own catalogue part.

    Requirements 35 (bought parts) and 71 (one seller per part)."""
    for rid in ("tnut_m5_roll_in", "tnut_m3"):
        r = S.BY_ID[rid]
        assert r.verified == "maker's page" and r.drawing == f"https://8020.net/{r.maker_pn}.html", rid
        assert r.drawing_read == "2026-11-21" and r.primary.company == "Digi-Key" and r.maker_pn in r.primary.seller_pn, rid
    hammer = S.record("tnut_m5_hammer")
    assert hammer.defined_by_kind == "catalogue" and hammer.drawing == hammer.primary.url and hammer.drawing_read
    across, along, under = (float(x) for x in re.search(r"\(([\d.]+) x ([\d.]+) head, ([\d.]+) under the lip", hammer.defined_by).groups())
    assert P.TNUT == (along, across, under) == (7.7, 16.0, 4.5)
    assert tuple(float(x) for x in re.search(r"\(([\d.]+) x ([\d.]+), body ([\d.]+)", S.record("tnut_m5_roll_in").defined_by).groups()) \
        == (P.ROLL_IN_TNUT[0], 11.8, P.ROLL_IN_TNUT[2])


# --- what to order -----------------------------------------------------------------------
def test_an_order_is_the_models_count_in_the_sellers_units(counts):
    """A seller that sells by the pack is ordered by the pack, enough for the model's count.

    Requirement 71 (one seller per part)."""
    four = S.record("tnut_m5_hammer").primary
    assert (four.pack, four.unit) == (4, "pack of 4")
    assert [S.order(four, n) for n in (0, 1, 4, 5, 47)] == ["", "1 x pack of 4", "1 x pack of 4", "2 x pack of 4",
                                                            "12 x pack of 4"]
    for r in S.RECORDS:
        n = counts.get(r.id, 0)
        for s in r.sources:
            if s.pack > 1 and n:
                k = math.ceil(n / s.pack)
                assert S.order(s, n) == f"{k} x {s.unit}" and (k - 1) * s.pack < n <= k * s.pack, (r.id, s.seller)
    assert S.order(S.record("m3x12").primary, counts["m3x12"]) == "1 x pack of 100"
    assert S.order(S.record("foot_pad").primary, counts["foot_pad"]) == "1 x sheet of 40"


def test_the_rail_is_bought_1000_long_and_cut_to_600_and_its_block_is_held_to_the_rock_check():
    """Zyltech's HW-MGN12 is a 1000 mm rail, holes on 25 mm, with one block. Kept to 24 holes and cut
    12.5 past the last hole at each end, it is the model's 600 rail; a cut off its mark is cut again
    10 past the end holes, to 595. Its width is held to the rail jig's channel, and the block to a
    rock of at most CAR_ROCK_MAX on a dial indicator, the play the joint table gives the guide
    (test_loadtrain).

    Requirements 4 (compliance) and 71 (one seller per part)."""
    r = S.record("rail_mgn12")
    assert (r.primary.seller_pn, r.primary.unit) == ("HW-MGN12", "1000 mm rail and one MGN12H block")
    assert (P.RAIL_HOLES - 1) * P.RAIL_PITCH + 2 * P.RAIL_END == P.RAIL_LEN == 600.0 and P.RAIL_END == 12.5
    assert (P.RAIL_HOLES - 1) * P.RAIL_PITCH + 2 * P.RAIL_END_MIN == 595.0 and 1000.0 >= P.RAIL_LEN
    (cut,) = [c for c in r.checks if c.param == "RAIL_LEN"]
    assert "12.5 past the last hole kept" in cut.how and set(cut.accepted) == set(P.RAIL_LENGTHS)
    (width,) = [c for c in r.checks if c.param == "RAIL_W"]
    assert width.accepted == (11.95, 12.05)
    (rock,) = [c for c in r.checks if c.param == "CAR_ROCK_MAX"]
    assert rock.accepted == (None, 0.010) == (None, P.CAR_ROCK_MAX) and rock.outside.startswith("more rock: return it")


# --- the checks -----------------------------------------------------------------------------
def test_every_check_names_a_parameter_that_exists_and_accepts_its_modelled_value():
    """Requirements 35 (bought parts) and 71 (one seller per part)."""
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
    leaves its band open, or says nothing for a part outside it, is a fault in its record.

    Requirements 35 (bought parts) and 71 (one seller per part)."""
    for r in S.RECORDS:
        for c in r.checks:
            assert c.when in S.WHENS and "print" not in c.when, (r.id, c.what)
            assert isinstance(c.accepted, frozenset) or c.accepted != (None, None), (r.id, c.what)
            assert c.outside, (r.id, c.what)
            assert not any(w in (c.what + c.how).lower() for w in ("then print", "before printing", "measure and set")), (r.id, c.what)
    open_band = S.Check("x", "", (None, None), "on arrival", "calipers", "return it")
    silent = S.Check("x", "", (1.0, 2.0), "on arrival", "calipers", "")
    for bad, why in ((open_band, "check without a pass band"), (silent, "check that does not say what to do outside its band")):
        r = S.Record("x", "Frame", "x", "standard", "x", primary=S.mcmaster("a"), checks=(bad,))
        assert S.problems(r) == [why]


def _band(rid: str, param: str) -> tuple:
    (c,) = [c for c in S.record(rid).checks if c.param == param]
    return c.accepted


def test_each_arrival_band_is_the_range_the_printed_parts_are_built_for(L):
    """A band in sourcing.py is the range its printed parts take, by name: the tests that build
    both ends of a params range (test_drive, test_top, test_console, test_plinth, test_harness)
    then prove the band, and a range that moves in params cannot leave its check behind.

    Requirements 35 (bought parts) and 71 (one seller per part)."""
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
        ("slot_cover", "SLOT_COVER_IN_CABLE"): (None, P.SLOT_COVER_IN_CABLE),
        ("motor", "MOTOR_LEAD_D"): (None, P.MOTOR_LEAD_MOST),
        ("estop", "BUTTON_BEHIND"): (None, P.BUTTON_BEHIND_MAX),
        ("reset_button", "BUTTON_BEHIND"): (None, P.BUTTON_BEHIND_MAX),
        ("estop", "BUTTON_BODY[0]"): (None, P.BUTTON_BODY[0]),
        ("estop", "BUTTON_BODY[1]"): (None, P.BUTTON_BODY[1]),
        ("reset_button", "BUTTON_BODY[0]"): (None, P.BUTTON_BODY[0]),
        ("reset_button", "BUTTON_BODY[1]"): (None, P.BUTTON_BODY[1]),
        ("estop_legend", "ESTOP_LEGEND_T"): P.ESTOP_LEGEND_T_RANGE,
        ("estop_legend", "ESTOP_LEGEND_BORE"): P.ESTOP_LEGEND_BORE_RANGE,
        ("edge_board", "EDGE_PCB_T"): P.EDGE_PCB_T_RANGE,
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
        ("extrusion_4040", "SLOT_LIP"): SLOT_LIP_TAKEN,
        ("extrusion_4040", "EXT_WALL"): EXT_WALL_TAKEN,
        ("extrusion_4040", "CORNER_CAVITY"): (CORNER_CAVITY_TAKEN, None),
        ("rail_mgn12", "CAR_L"): P.CAR_L_RANGE,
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


# --- the extrusion: 80/20's light 40 and the measured section both pass -----------------------
SLOT_LIP_TAKEN = (3.9, 4.8)       # 80/20 draws 4.06 (3.9 at the hook's tip); the measured section is 4.5..4.75
EXT_WALL_TAKEN = (1.5, 1.8)       # 80/20 1.5..1.7, the measured section 1.6..1.8
CORNER_CAVITY_TAKEN = 6.2         # 80/20 6.2 clear; the measured section 6.5


def _into_slots(L) -> list[tuple[str, HW.Fastener]]:
    return [(o, f) for o, f in VE._owners(L) + [("carriage", f) for f in A.moving_fasteners(L.soft_hi)]
            if f.entry is not None]


def _spare_thread(f: HW.Fastener, lip: float) -> float:
    """Thread past what the T-nut needs, its near face 0.3 under hooks `lip` below the face."""
    return f.length - math.dist(f.head, f.entry) - (lip + 0.3) - P.TNUT_ENGAGE[f.size]


def test_every_screw_into_a_slot_holds_at_both_ends_of_the_lip_band_and_the_band_has_no_more_room(L):
    """Over the extrusion's SLOT_LIP band (80/20's 4.06 to the measured 4.75), every screw into
    a T-nut takes the thread its nut needs and stops short of the slot's floor; at the deep end
    the shortest has nothing to spare, so a deeper lip would leave it short.

    Requirements 19 (no inserts, no tapping), 35 (bought parts) and 47 (nothing loosens)."""
    lo, hi = _band("extrusion_4040", "SLOT_LIP")
    assert (lo, hi) == SLOT_LIP_TAKEN and lo <= 4.06 and hi >= 4.75 and lo <= P.SLOT_LIP <= hi
    into = _into_slots(L)
    assert len(into) > 50
    for lip in (lo, P.SLOT_LIP, hi):
        short = [(o, f.size, f.length, round(_spare_thread(f, lip), 2)) for o, f in into if _spare_thread(f, lip) < -1e-9]
        assert short == [], lip
        assert all(f.length - math.dist(f.head, f.entry) < P.SLOT_DEPTH for _, f in into)
    assert min(_spare_thread(f, hi) for _, f in into) == pytest.approx(0.0, abs=1e-6)
    assert min(_spare_thread(f, hi + 0.1) for _, f in into) < 0.0


def test_no_screw_tip_reaches_the_shallowest_slot_the_extrusion_check_accepts(L):
    """The SLOT_DEPTH check accepts a profile an M5 goes 10.5 into: every screw's tip past the face
    stops short of that, so a profile at the shallow end of the band bottoms no screw.

    Requirements 19 (no inserts, no tapping) and 35 (bought parts)."""
    lo, hi = _band("extrusion_4040", "SLOT_DEPTH")
    assert hi is None and lo <= P.SLOT_DEPTH
    deepest = max(f.length - math.dist(f.head, f.entry) for _, f in _into_slots(L))
    assert deepest < lo, deepest


def test_the_force_cable_is_ordered_in_the_fewest_feet_that_cover_the_models_length(counts):
    """Digi-Key cuts the Alpha Wire 78106 by the foot: the order is the fewest whole feet that
    cover what the model says to buy, at that break's price.

    Requirement 71 (one seller per part)."""
    r = S.record("shielded_6x28")
    buy = math.ceil(counts["shielded_6x28"] * VE.WIRE_SPARE / VE.WIRE_STEP) * VE.WIRE_STEP
    feet = int(re.match(r"(\d+) ft", r.qty_buy).group(1))
    assert feet == math.ceil(buy / 0.3048) and feet * 0.3048 >= buy, (feet, buy)
    assert f"at {feet} (" in r.primary.price_seen


def test_the_printed_keys_and_the_t_nuts_necks_fit_the_shallowest_lip():
    """At the shallow end of the band each printed key still ends inside the mouth, above the
    T-nut drawn up under the hooks, and each nut's neck or boss still stands inside the mouth.

    Requirements 35 (bought parts) and 38 (every joint located)."""
    from parts import drive as D, top as T
    lo, _ = _band("extrusion_4040", "SLOT_LIP")
    keys = {"idler bracket and switch brackets": D.KEY_D, "DS2 carrier saddle": T.KEY_H, "cable cover": P.COVER_KEY[1]}
    assert {k: d for k, d in keys.items() if not d < lo} == {}
    assert P.TNUT_M3_NECK[1] <= lo + 0.3 and 3.0 <= lo + 0.3                       # the 13179's neck, the hammer nut's boss


def _closure_room(wall: float, chamber: float) -> tuple[float, float]:
    """(room between each peg and the chamber's inward wall, how far the crush rib's crest stands
    into the outward wall) for a closure drawn to the measured section, on a section with these."""
    from parts import plinth as PL
    a, rh = P.CLOSURE_PEG[0], P.CLOSURE_RIB[2]
    wall_out, _ = PL.chamber()                       # where the pegs are drawn from: the measured section's
    crest = P.HALF - (wall_out - 0.01)                # rib crest, from the outside face
    inner = P.HALF - (wall_out - rh - a)              # the peg's inward face, from the outside face
    return wall + chamber - inner, wall - crest


@pytest.mark.parametrize("wall", EXT_WALL_TAKEN)
def test_the_end_closures_go_on_every_section_the_extrusion_check_accepts(wall):
    """The four end closures are drawn to the measured section. On any section the extrusion's
    checks accept, from 80/20's 1.5 walls and 6.2 chambers up, each peg clears the chamber's
    inward walls and its crush ribs stand no further into the outward wall than they crush.

    Requirements 35 (bought parts) and 50 (no raw ends)."""
    from parts import plinth as PL
    chamber = _band("extrusion_4040", "CORNER_CAVITY")[0]
    assert chamber == CORNER_CAVITY_TAKEN and _band("extrusion_4040", "EXT_WALL") == EXT_WALL_TAKEN
    room, crush = _closure_room(wall, chamber)
    assert room >= -1e-9 and crush <= P.CLOSURE_RIB[2] + 1e-9, (wall, chamber, room, crush)
    if crush <= 0.0:                                 # no crush: the drawn closure must not meet the aluminium at all
        saved = P.EXT_WALL, P.CORNER_CAVITY
        try:
            P.EXT_WALL, P.CORNER_CAVITY = wall, chamber
            import vitamins as V
            face = V._profile_face.__wrapped__()
        finally:
            P.EXT_WALL, P.CORNER_CAVITY = saved
        stub = Location((PL.END - 20.0, 0.0, -P.HALF), (0, 90, 0)) * extrude(face, amount=20.0)
        assert max((PL._closure(riser) & stub).volume for riser in (True, False)) < 1e-6


# --- the model's parts all have records -------------------------------------------------------
def test_the_model_orders_fourteen_kinds_of_screw_each_from_mcmaster(L):
    """Fourteen kinds of screw, every one a standard part from McMaster-Carr (Digi-Key sells
    no steel ones); the guide pins beside them are black, as requirement 50 asks of anything that
    shows.

    Requirement 71 (one seller per part)."""
    counted = {rid for rid, w in VE.hardware_counts(L).items() if sum(w.values())}
    screws = sorted(rid for rid in counted if S.record(rid).group == "Fasteners")
    assert len(screws) == 14, screws
    for rid in screws:
        r = S.record(rid)
        assert r.defined_by_kind == "standard" and r.primary.company == "McMaster-Carr", rid
        assert r.second_seller is None, rid
    pin = S.record("dowel_3x32")
    assert "black" in pin.name and any(c.accepted == frozenset({"black"}) for c in pin.checks)


def test_the_rail_nut_is_drawn_as_the_maker_draws_it_lying_along_the_slot():
    """The 13179 from 80/20's specs table: 20.0 long, its neck 8.0 wide standing 3.0 (A 8.70 less
    C 5.70) up into the mouth, its wings across the hooks, a V bottom. Drawn lying along the
    slot it touches no aluminium; drawn with its shoulder 1 mm higher it would cut the hooks.

    Requirements 35 (bought parts) and 71 (one seller per part)."""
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


def test_every_parameter_a_record_names_exists():
    """Requirement 71 (one seller per part)."""
    missing = [(r.id, u) for r in S.RECORDS for u in r.used_by
               if u.split("[")[0].isupper() and not hasattr(P, u.split("[")[0])]
    assert missing == []


def test_every_bought_part_the_model_draws_has_a_record(L):
    """Requirement 71 (one seller per part)."""
    drawn = VE.drawn_bought(L)
    assert [n for n in drawn if n not in VE.VITAMIN_RECORDS] == []
    assert [n for n in VE.VITAMIN_RECORDS if n not in drawn] == []                # nothing stale
    assert sorted({rid for recs in VE.VITAMIN_RECORDS.values() for rid, _ in recs} - set(S.BY_ID)) == []


def test_every_screw_t_nut_nut_and_washer_the_model_counts_has_a_record(L):
    """Requirement 71 (one seller per part)."""
    counted = VE.hardware_counts(L)
    assert sorted(set(counted) - set(S.BY_ID)) == []
    for owner, f in VE._owners(L):
        assert HW.record_id(f) in S.BY_ID, (owner, f.size, f.length)
        assert f.entry is None or HW.tnut_record_id(f) in S.BY_ID, owner


def test_every_record_is_counted_by_the_model_or_says_what_to_buy(counts):
    """A record the model draws or counts takes its quantity from the model (the harness's
    terminations among them); the rest (what goes outside the machine, consumables and tools)
    carry their own, and are named in VE.NOT_DRAWN so a record cannot drop out unseen.

    Requirement 71 (one seller per part)."""
    for r in S.RECORDS:
        if r.id in VE.NOT_DRAWN:
            assert counts.get(r.id, 0) == 0, r.id
        else:
            assert counts.get(r.id, 0) > 0, r.id
    assert sorted(set(VE.NOT_DRAWN) - set(S.BY_ID)) == []


def test_the_counts_are_the_models(L, counts):
    """Spot checks that the counts come from the drawn parts and the fasteners, by record.

    Requirement 71 (one seller per part)."""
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
    """Requirements 55 (one description per part) and 71 (one seller per part)."""
    readme = (A.OUT.parent / "README.md").read_text()

    def between(tag):
        a, b = f"<!-- {tag}:begin -->", f"<!-- {tag}:end -->"
        assert a in readme and b in readme, tag
        return readme.split(a)[1].split(b)[0].strip()
    assert between("buy") == VE.buy_markdown(counts)
    assert between("fasteners") == VE.bom_markdown(L, counts)
    assert between("checks") == VE.checks_markdown()
    assert between("totals") == VE.totals_markdown(counts)
    assert between("workshop") == VE.workshop_markdown(counts)
    assert VE.WHERE_TO_BUY.read_text() == VE.where_to_buy(counts)


def test_the_workshop_is_listed_apart_and_priced_in_no_machine_total(counts):
    """The filament, tools and supplies a builder may already own (the two colours of PETG, the
    crimpers, drills, threadlocker, paint, mains cord and USB data cables) are the workshop: their
    own README list and subtotal, out of the main buy list and out of the machine's total.

    Requirement 71 (one seller per part)."""
    ids = {r.id for r in VE.workshop()}
    assert ids == {"petg_charcoal", "petg_light", "threadlocker", "paint_black", "drill_3_1", "drill_3_0",
                   "crimper_contacts", "crimper_terminals", "crimper_ferrule", "mains_cord", "usb_c_cable",
                   "usb_microb_cable"}
    assert not any(S.record(i).name in VE.buy_markdown(counts) for i in ids)
    assert all(S.record(i).name in VE.workshop_markdown(counts) for i in ids)
    lines = {i: VE.line_cost(S.record(i), S.record(i).primary, S.record(i).qty_buy, counts) for i in ids}
    assert None not in lines.values() and VE.workshop_cost(counts) == pytest.approx(sum(lines.values())) == pytest.approx(279.55)
    total, _ = VE.build_costs(counts)
    every = sum(VE.line_cost(r, r.primary, r.qty_buy, counts) or 0.0 for r in S.RECORDS)
    assert every - total == pytest.approx(VE.workshop_cost(counts))
    assert VE._money(VE.workshop_cost(counts)) in VE.totals_markdown(counts)
    assert VE._money(VE.workshop_cost(counts)) in VE.workshop_markdown(counts).splitlines()[-1]


def test_no_workshop_line_is_in_any_shops_order_list(counts):
    """The workshop is optional, so the machine's order does not hold it: no workshop record, the
    filament among them, is a line of any shop's list, and every other record is a line of one.

    Requirement 71 (one seller per part)."""
    workshop = {r.id for r in VE.workshop()}
    assert {"petg_charcoal", "petg_light"} <= workshop
    lists = VE.shop_lists()
    ordered = [r.id for rows in lists.values() for r in rows]
    assert sorted(ordered) == sorted({r.id for r in S.RECORDS} - workshop)
    assert set(lists) == set(VE.shop_totals(counts)) == set(S.PRIMARY + S.OTHER_SHOPS + (VE.ELSEWHERE,))
    for shop, rows in lists.items():
        assert all(VE.shop_of(r.primary) == shop for r in rows), shop


def _awg(text: str) -> tuple[int, int]:
    lo, hi = sorted(int(x) for x in re.search(r"(\d+)-(\d+) AWG", text).groups())
    return lo, hi


def test_the_workshops_crimpers_close_every_crimped_end_the_harness_takes():
    """A crimper for each kind of crimped end (harness.terminations): the contacts (Micro-Fit, SL and
    2.54 mm, down to the force cable's 28 AWG cores), the insulated terminals and splices, and the
    ferrules from 0.25 mm2 (24 AWG) to 0.75 mm2 (18 AWG); each crimper's range takes every gauge
    its ends are crimped on.

    Requirements 63 (the harness is part of the model) and 70 (wiring service)."""
    import harness as H
    gauge = {0.25: 24, 0.34: 22, 0.75: 18}
    kinds = {"crimper_contacts": ({"microfit_female_20_24", "microfit_female_26_30", "sl_contact", "dupont_contact"},
                                  {24, 22, 28}),
             "crimper_terminals": ({"quick_connect", "butt_splice", "ring_terminal"}, set(range(18, 23))),
             "crimper_ferrule": ({H.FERRULE[mm2] for mm2 in gauge}, set(gauge.values()))}
    ends = set(H.terminations()) - set(H.HOUSING.values())
    assert ends <= set().union(*(k for k, _ in kinds.values())), ends
    for tool, (ends, awgs) in kinds.items():
        lo, hi = _awg(S.record(tool).name)
        assert all(lo <= a <= hi for a in awgs), tool


def test_every_ferrule_the_harness_uses_is_inside_the_ferrule_crimpers_stated_range():
    """Each ferrule the runs' ends take (harness.terminations) names the gauge of its cross-section,
    the one its core's copper maps to, and that gauge lies inside the range the ferrule crimper's
    record states: a smaller ferrule on a run, or a crimper with a shorter range, fails here.

    Requirements 70 (wiring service) and 71 (one seller per part)."""
    import harness as H
    lo, hi = _awg(S.record("crimper_ferrule").name)
    used = {rid for rid in H.terminations() if rid in H.FERRULE.values()}
    assert used == set(H.FERRULE.values()) == {H.FERRULE[mm2] for r in H.RUNS if any(f.kind == "ferrule" for f in r.fits)
                                               for mm2 in H.STOCK[r.wire].copper}
    for mm2, rid in H.FERRULE.items():
        name = S.record(rid).name
        assert f"{mm2:g} mm2" in name, rid
        (awg,) = re.findall(r"\((\d+) AWG\)", name)
        assert lo <= int(awg) <= hi, (rid, awg, lo, hi)
    smallest = max(int(re.search(r"\((\d+) AWG\)", S.record(rid).name).group(1)) for rid in used)
    assert f"({smallest} AWG)" in S.record("crimper_ferrule").note and "pull-test" in S.record("crimper_ferrule").note


def test_each_micro_fit_contact_takes_the_gauge_of_the_cores_crimped_into_it():
    """A Micro-Fit contact is chosen by its core: the hook-up wire's gauge (its record's) lies inside
    the range of the contact its cores take, the force cable's inside the other's, and each
    contact's record warns off the other. The harness table names each by its maker's number.
    The encoder's cord comes with the encoder: its arrival check accepts the gauges of the contact
    its cores take and no other, and sends a heavier cord to the other contact, of which the order
    has enough over the harness's count for J20's ways.

    Requirements 70 (wiring service) and 71 (one seller per part)."""
    import harness as H
    cores = {"microfit_female_20_24": S.record("wire_24awg").name, "microfit_female_26_30": S.record("shielded_6x28").name}
    assert set(H.MICROFIT_CONTACT.values()) == set(cores) == set(H.MICROFIT_NAMED)
    for rid, wire in cores.items():
        r = S.record(rid)
        lo, hi = _awg(r.name)
        assert lo <= int(re.search(r"(\d+) AWG", wire).group(1)) <= hi, rid
        assert H.MICROFIT_NAMED[rid] == f"{r.maker} {r.maker_pn} ({lo}-{hi} AWG)"
        (other,) = set(cores) - {rid}
        assert any(S.record(other).maker_pn in n for n in r.not_this), rid
    assert S.record(H.MICROFIT_CONTACT["2x0.25"]).id == "microfit_female_20_24"
    assert {H.MICROFIT_CONTACT[k] for k in ("signal", "encoder")} == {"microfit_female_26_30"}
    (gauge,) = [c for c in S.record("encoder").checks if c.what.startswith("each core's gauge")]
    lo, hi = _awg(S.record(H.MICROFIT_CONTACT["encoder"]).name)
    assert gauge.when == "on arrival" and S.record(H.MICROFIT_CONTACT["encoder"]).maker_pn in gauge.what
    assert gauge.accepted == frozenset(f"{awg} AWG" for awg in range(lo, hi + 1, 2))
    other = S.record("microfit_female_20_24")
    lo, hi = _awg(other.name)
    assert f"{hi} to {lo} AWG" in gauge.outside and other.maker_pn in gauge.outside
    j20 = [way for r in H.RUNS if r.wire == "encoder" for c in r.crimps if H.HOUSING[c.ref] not in H.CONTACT for way in c.ways]
    assert int(other.qty_buy) - H.terminations()[other.id] >= len(j20) == 4
    assert VE.WIRE_RECORDS[H.BUY["2x0.25"]] == "wire_24awg" and VE.WIRE_RECORDS[H.BUY["signal"]] == "shielded_6x28"


def test_the_lines_are_priced_at_the_price_break_and_parts_sold_together(counts):
    """where_to_buy.md's totals price each line at the price break its order reaches (the force
    cable's 5 ft at the 5-ft price, the hook-up contacts' 40 at the 25 price) and add parts sold
    together (the rail and its block); the machine's total is its
    priced lines together, shop by shop.

    Requirement 71 (one seller per part)."""
    def line(rid):
        r = S.record(rid)
        return VE.line_cost(r, r.primary, r.qty_buy, counts)
    assert VE.line_cost(S.record("shielded_6x28"), S.record("shielded_6x28").primary, "5 ft, by the foot", counts) == 33.77
    contacts = S.record("microfit_female_20_24")
    assert VE.line_cost(contacts, contacts.primary, "100", counts) == 14.56
    assert line("microfit_female_20_24") == pytest.approx(40 * 0.1608, abs=0.005)
    assert line("microfit_female_26_30") == pytest.approx(15 * 0.171, abs=0.005)
    assert line("estop") == 53.15 and line("reset_button") == 28.20
    assert line("tnut_m5_hammer") == pytest.approx(13 * 3.43) and line("tnut_m5_roll_in") == pytest.approx(5 * 2.79)
    assert line("rail_mgn12") == 62.45
    wires = {"wire_24awg": 4 * 25 * 0.39, "wire_22awg": 2 * 2.95, "wire_18awg": 3 * 6.24}
    for rid, cost in wires.items():
        assert line(rid) == pytest.approx(cost), rid
    assert line("petg_charcoal") == pytest.approx(3 * 23.99)
    total, unpriced = VE.build_costs(counts)
    assert unpriced == [S.record("edge_board").name, S.record("ds2_addon").name]   # the project boards only
    priced = [r for r in S.RECORDS if r.group != S.WORKSHOP and r.name not in unpriced]
    assert total == pytest.approx(sum(line(r.id) for r in priced))
    assert total == pytest.approx(sum(VE.shop_totals(counts).values())) == pytest.approx(1127.33)
    assert VE._money(total) in VE.totals_markdown(counts)


def test_the_block_length_band_is_what_the_carriage_takes_and_no_more(L):
    """The rail's CAR_L check accepts Zyltech's 45 and any MGN12H from 44 to 52. At both ends of the
    band the block runs the travel clear of everything, stays on either rail length at both hard
    stops, and the carriage plate's 30 mm lip land ends 7 or more inside its ends (test_grips);
    a block shorter than the band leaves the land that near its end caps, and a longer one runs
    off the rail's top at the upper hard stop.

    Requirements 35 (bought parts) and 71 (one seller per part)."""
    from parts import carriage as C
    import vitamins as V
    lo, hi = _band("rail_mgn12", "CAR_L")
    assert (lo, hi) == P.CAR_L_RANGE and lo <= P.CAR_L == 45.0 <= hi

    def land_margin(car_l):
        return car_l / 2 - C.LIP_LAND / 2

    def rail_top_margin(car_l):
        return P.RAIL_TOP_Z - (L.hard_hi + car_l / 2)

    assert land_margin(lo) >= 7.0 > land_margin(lo - 0.1)
    assert rail_top_margin(hi) >= 0.0 > rail_top_margin(hi + 0.25)
    others = A.static_parts(L)
    stops = (L.hard_lo, L.soft_lo, (L.hard_lo + L.hard_hi) / 2, L.soft_hi, L.hard_hi)
    saved = P.CAR_L
    try:
        for car_l in (lo, hi):
            P.CAR_L = car_l
            for length in P.RAIL_LENGTHS:
                assert L.hard_lo - car_l / 2 >= P.RAIL_TOP_Z - length, (car_l, length)
            for cz in stops:
                moving = {k: v for k, v in A.moving_parts(cz).items() if k != "mgn_carriage"}
                world = moving | {k: v for k, v in others.items() if k != "rail"}
                assert A.clashes({"mgn_carriage": V.mgn_carriage(cz)}, world) == [], (car_l, cz)
    finally:
        P.CAR_L = saved


def test_the_m3_washer_band_fits_the_grips_slit_and_the_din_rail_stack_at_both_ends(L):
    """McMaster lists its ISO 7089 M3 at 0.4 to 0.6 thick and Digi-Key's B&F at 0.53; the band takes
    both. The thickness counts in two places. The grip's ties: the nut's washer slides into the
    TIE_SLIT slit and the head's sets the head off the back wall. At 0.6 the slit, printed PRINT_BAND
    tight, still leaves a lid nut's fit round it (a 0.8 does not enter), the tie has two pitches past
    its nut, the knob's face stays 2 mm off the head washers and the knob turns clear of the heads;
    at 0.4 the tie's tip is still under the fixed jaw's face. The DIN rail's screws, on the
    ISO 7093-1 under it: at both thin ends the tip stays inside the floor, and at 0.6 the screw still
    runs through its nut with the large washer at the 1.2 its record allows.

    Requirements 35 (bought parts) and 71 (one seller per part)."""
    from parts import console as C, grip as G, plinth as PL
    lo, hi = _band("washer_m3", "")
    assert lo <= 0.4 and 0.6 <= hi
    room = G.TIE_SLIT - PL.PRINT_BAND
    assert room - hi >= PL.LID_NUT_FIT - 1e-9 and room - 0.8 < PL.LID_NUT_FIT
    for t in (lo, hi):
        head = G.BACK0 - t
        tip, nut_far = head + G.TIE_L, G.TIE_SEAT_X + t + P.NUT_H["M3"]
        assert tip - nut_far >= G.TIE_THREAD_PAST - 1e-9 and tip <= G.FX1 - 0.5, t
        assert head - (G.knob_head_x(0.0) + G.KNOB_HEAD_SINK) >= 2.0 - 1e-9, t
    out = hi - G.TIE_WASHER_T
    for opening in (0.0, P.JAW_TRAVEL):
        knob = G.grip_knob_local(opening)
        for f in G._grip_fasteners(opening):
            if f.size == "M3":
                moved = dataclasses.replace(f, head=(f.head[0] - out, f.head[1], f.head[2]))
                assert (knob & HW.screw(moved)).volume < 1e-6, opening
    big_lo, _ = _band("washer_m3_large", "")
    yc = P.DIN_RAIL[2]
    web = P.DIN_SCREW_STACK - sum(t for _, t in P.DIN_WASHERS)
    for f in [f for f in C.tray_features(1, 1)[2] if f.head[0] in P.DIN_RAIL_SCREW_X and f.head[1] == yc]:
        floor_top, nut_top = f.head[2] - P.DIN_SCREW_STACK, f.head[2] - f.nut_at
        assert floor_top + web + big_lo + lo - f.length >= P.FLOOR_Z0 - 1e-9
        assert floor_top + web + 1.2 + hi - f.length <= nut_top - P.NUT_H["M3"] + 1e-9


def test_the_harness_terminations_are_on_the_buy_list_at_the_harness_count(counts):
    """The housings, contacts, ferrules and fittings the harness's ends take (harness.terminations,
    from each run's crimps and fits) are on the buy list at that count, inside the order a record
    names. The motor's leads come 24 or 22 AWG: four ferrules of each size are bought, and the
    motor's arrival check reads which to use. Every record has a number to order: the model's
    count, or its own.

    Requirements 63 (the harness is part of the model), 70 (wiring service) and 71 (one
    seller per part)."""
    import harness as H
    t = H.terminations()
    for rid, n in t.items():
        assert counts[rid] == n, rid
        if S.record(rid).qty_buy:
            assert int(S.record(rid).qty_buy) >= n, rid
    assert t["microfit_10"] == 2 and t["microfit_4"] == 4 and t["microfit_1x3"] == 5
    assert t["microfit_female_20_24"] == 29 and t["microfit_female_26_30"] == 9
    assert t["ferrule_025"] == 19 and t["ferrule_034"] == 7 and t["butt_splice"] == 2
    awg = {0.25: "24 AWG", 0.34: "22 AWG"}
    (gauge,) = [c for c in S.record("motor").checks if c.what.startswith("each lead's gauge")]
    assert gauge.accepted == frozenset(awg[mm2] for mm2 in H.MOTOR_COPPER) and gauge.when == "on arrival"
    for mm2 in H.MOTOR_COPPER:
        assert re.search(rf"{awg[mm2]}( takes)? the {mm2:g}\b", gauge.what), mm2
    assert counts["tie_290"] == len(console.tb6600_arches()) // 2 == 2
    assert [r.id for r in S.RECORDS if not re.match(r"\d+\b", r.qty_buy) and VE._pieces(r.id, counts) is None
            and r.id not in VE.WIRE_RECORDS.values()] == []


def test_the_extrusion_is_weighed_near_the_light_end_and_the_readme_quotes_80_20s_bar(L):
    """The tipping force is modelled at the measured 1.38 kg/m, inside the extrusion's mass check:
    a lighter bar tips sooner, a heavier one later, so the check's light end is the case it
    guards. 80/20 lists its 40-4040-LITE at 1.78 kg/m; the README quotes what that bar gives.

    Requirements 13 (tipping) and 35 (bought parts)."""
    import test_plinth as TP
    import vitamins_plinth as VP
    r = S.record("extrusion_4040")
    listed = float(re.search(r"([\d.]+) kg/m", r.defined_by).group(1))
    (c,) = [c for c in r.checks if c.param == "EXT_KG_PER_M"]
    assert c.accepted[0] <= P.EXT_KG_PER_M < listed and "Riley" not in str(r.equivalents)
    masses = TP.mass_table(A.static_parts(L) | A.moving_parts(L.soft_hi))

    def tip(kg):
        return VP.tip_report(masses, alu=kg / P.EXT_KG_PER_M)["with"]
    light, model, heavy = tip(c.accepted[0]), tip(P.EXT_KG_PER_M), tip(listed)
    assert min(light["forces"].values()) < min(model["forces"].values()) < min(heavy["forces"].values())
    readme = (A.OUT.parent / "README.md").read_text()
    f, a, kg = min(heavy["forces"].values()), heavy["angle"], heavy["total"]
    assert f"minimum is {f:.1f} N at {a:.1f}°" in readme and f"weighs about {kg:.1f} kg" in readme
    assert f"tipping force is {f:.1f} N" in readme


def _slug(heading: str) -> str:
    """A heading's anchor as GitHub writes it."""
    return re.sub(r"[^\w\- ]", "", heading.strip().lower()).replace(" ", "-")


def test_every_link_in_the_readmes_and_docs_reaches_a_file_and_a_heading_that_exist():
    """Every Markdown link reaches its file and its #anchor, and a section named in quotes ('under
    "Name"', 'see "Name"') is a heading of the main README.

    Requirement 55 (one description per part)."""
    root = A.OUT.parent
    files = [root / "README.md", root / "print_now" / "README.md", *sorted(root.glob("print_batch_*/README.md")),
             *sorted((root / "docs").glob("*.md"))]
    heads = {}
    for f in files:
        text = re.sub(r"```.*?```", "", f.read_text(), flags=re.S)
        heads[f.resolve()] = {_slug(h) for h in re.findall(r"^#+\s+(.*)$", text, re.M)}
    bad = []
    for f in files:
        for path, anchor in re.findall(r"\]\(([^)\s#]*)(?:#([^)\s]+))?\)", f.read_text()):
            if path.startswith(("http:", "https:", "mailto:")):
                continue
            target = (f.parent / path).resolve() if path else f.resolve()
            if not target.exists() or (anchor and anchor not in heads.get(target, set())):
                bad.append((f.name, path, anchor))
        for name in re.findall(r'(?:under|see) "([^"]+)"', f.read_text()):
            if _slug(name) not in heads[(root / "README.md").resolve()]:
                bad.append((f.name, name, ""))
    assert bad == []
