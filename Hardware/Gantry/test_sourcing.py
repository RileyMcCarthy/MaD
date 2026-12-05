"""Requirement 71: every bought part is bought from one seller, McMaster-Carr or Digi-Key.

Every bought part the model draws or counts has a record in sourcing.py; every record is defined
by a standard, a maker's part number or a catalogue number with its drawing; it is bought from one
seller, McMaster-Carr or Digi-Key, unless it is one of the named exceptions, which says why and
names a second seller of another company; every check names a parameter that exists and accepts
its modelled value, and the printed parts take the whole band; and the README's buy list,
workshop list and fastener table and docs/where_to_buy.md are what the records and the model's
counts generate. A budget option is bought from one seller, McMaster-Carr, Digi-Key or one of at
most three other shops, never a marketplace, or buys nothing; its checks accept the modelled values
as the record's do, and a safety-path part has one only if it keeps a stated listing. The workshop
(the filament, tools and supplies a builder may already own) is optional: priced apart, in neither
build and in no shop's order list.
"""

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
def test_every_record_has_one_seller_mcmaster_or_digikey_or_is_a_named_exception():
    """Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    bad = {r.id: S.problems(r) for r in S.RECORDS if S.problems(r)}
    assert bad == {}
    assert len(S.BY_ID) == len(S.RECORDS)                                         # ids are unique
    assert {r.id for r in S.RECORDS if r.exception} == set(S.EXCEPTIONS)
    for r in S.RECORDS:
        if r.id in S.EXCEPTIONS:
            assert len(r.sources) == 2 and r.primary.company != r.second_seller.company, r.id
        else:
            assert r.sources == (r.primary,) and r.primary.company in S.PRIMARY, r.id


def test_the_rule_names_each_way_a_record_can_break_it():
    """Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    ok = S.Record("x", "Wiring", "x", "maker_pn", "x", maker="m", maker_pn="p", primary=S.digikey("1"))
    assert S.problems(ok) == []
    shop = S.Source("BelMetric", "named_shop", "BelMetric", "B")
    cases = {
        "seller not McMaster-Carr or Digi-Key": dict(primary=shop),
        "a second seller for a part McMaster-Carr or Digi-Key sells": dict(second_seller=S.mcmaster("2")),
        "no seller": dict(primary=None),
        "an exception without its reason, or a reason on a record that is not a named exception": dict(exception="why"),
        "Digi-Key: a price or stock seen without the date it was read": dict(primary=S.digikey("1", price="$1", read="x")),
        "McMaster-Carr: pack and unit disagree": dict(primary=S.mcmaster("2", pack=4, unit="pack of 5")),
    }
    for why, change in cases.items():
        assert S.problems(S.Record(**(ok.__dict__ | change))) == [why], why
    # a named exception keeps a second seller, of another company
    motor = S.Record(**(ok.__dict__ | dict(id="motor", primary=shop, exception="why")))
    assert S.problems(motor) == ["an exception without a second seller from another company"]
    assert S.problems(S.Record(**(motor.__dict__ | dict(second_seller=S.amazon_search("x"))))) == []


def test_only_mcmaster_and_digikey_sell_anything_but_the_named_exceptions_and_the_budget_options():
    """The buy plan keeps to McMaster-Carr and Digi-Key, and no source is KB-3D, the 80/20 shop,
    Belmetric or Zoro. 80/20's parts are bought through Digi-Key; its pages are read only for
    their drawings. An Amazon search is only ever a named exception's second seller.

    Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    companies = {s.company for r in S.RECORDS if r.id not in S.EXCEPTIONS for s in r.sources}
    assert companies == {"McMaster-Carr", "Digi-Key"}
    for r in S.RECORDS:
        for s in r.sources + ((r.budget.primary,) if r.budget and r.budget.primary else ()):
            assert not any(k in (s.seller + s.url).lower() for k in ("8020.net", "kb-3d", "belmetric", "zoro")), (r.id, s)
            if s.company == "Amazon":
                assert r.id in S.EXCEPTIONS and s is r.second_seller, r.id


# --- budget options -------------------------------------------------------------------------
BUDGETED = {"rail_mgn12", "petg_charcoal", "petg_light", "reset_button", "estop", "corner_bracket", "tnut_m5_hammer",
            "tnut_m5_roll_in", "coupler", "wire_22awg", "wire_18awg", "heat_shrink_kit", "m3x6",
            "m5x16_csk"}


def test_budget_options_are_bought_from_mcmaster_digikey_or_at_most_three_other_shops():
    """A budget option is an addition to the record, from as few shops as
    will do: McMaster-Carr or Digi-Key first, else one of at most three shops for the whole list,
    each of them used.

    Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    assert {r.id for r in S.RECORDS if r.budget} == BUDGETED
    assert len(S.BUDGET_SHOPS) == len(set(S.BUDGET_SHOPS)) <= S.BUDGET_SHOPS_MAX == 3
    primaries = {r.budget.primary.company for r in S.RECORDS if r.budget and r.budget.primary}
    assert primaries <= set(S.PRIMARY) | set(S.BUDGET_SHOPS)
    assert set(S.BUDGET_SHOPS) <= primaries                                       # no shop named for nothing
    assert S.BUDGET_SHOPS == ("Zyltech", "AutomationDirect", "RobotShop")
    assert S.record("corner_bracket").budget.primary.company == "Digi-Key"
    assert S.record("coupler").budget.primary.company == S.record("encoder").primary.company == "RobotShop"


def test_no_budget_option_is_bought_from_a_marketplace():
    """Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    for r in S.RECORDS:
        if r.budget and r.budget.primary:
            s = r.budget.primary
            assert s.seller_kind != "marketplace", (r.id, s.seller)
            assert not any(m in (s.seller + s.company + s.url).lower() for m in ("amazon", "aliexpress", "ebay")), r.id


def test_every_budget_option_has_one_seller_or_buys_nothing_and_says_what_it_gives_up():
    """One that buys nothing says what stands in: a screw cut from another record's pack, or the
    light grey parts printed in charcoal.

    Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    for r in S.RECORDS:
        if r.budget:
            assert r.budget.gives_up and r.budget.definition, r.id
    nothing = {r.id: r.budget.cut_from for r in S.RECORDS if r.budget and r.budget.primary is None}
    assert nothing == {"m3x6": "m3x8", "m5x16_csk": "m5x25_csk", "petg_light": ""}


def test_a_cut_screw_comes_from_a_fully_threaded_pack_with_room_for_both(counts):
    """M3 x 6 is cut from the M3 x 8 pack, M5 x 16 countersunk from the M5 x 25 countersunk pack: the
    longer screw is fully threaded, so the cut one keeps thread to its head, and one pack holds both
    counts. The M3 x 16 in the grip's load path is not cut from the M3 x 25 (18 of thread).

    Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    for rid in ("m3x6", "m5x16_csk"):
        b = S.record(rid).budget
        donor = S.record(b.cut_from)
        assert "fully threaded" in donor.primary.notes and "fully threaded" in b.definition, rid
        assert counts[rid] + counts[b.cut_from] <= donor.primary.pack, rid
        assert VE.budget_cost(S.record(rid), counts) == 0.0
        length = int(re.search(r"x (\d+)", S.record(rid).defined_by).group(1))
        (cut,) = b.checks
        assert cut.accepted[1] == length and cut.when == "on arrival", rid
    assert S.record("m3x16").budget is None and "18 mm of thread" in S.record("m3x25").primary.notes


def test_the_rule_names_each_way_a_budget_option_can_break_it():
    """Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    dk = S.digikey("1")
    ok = S.Budget("x", "maker_pn", dk, "y")
    rec = S.Record("x", "Wiring", "x", "maker_pn", "x", maker="m", maker_pn="p", primary=dk, budget=ok)
    assert S.problems(rec) == []
    cases = {
        "budget seller not McMaster-Carr, Digi-Key or a budget shop": dict(primary=S.shop("BelMetric", "b", "")),
        "a budget option that does not say what it gives up": dict(gives_up=""),
        "a part cut from another record's pack that is bought, or from no record": dict(cut_from="m3x8"),
        "check without a pass band": dict(checks=(S.Check("x", "", (None, None), "on arrival", "calipers", "return it"),)),
    }
    for why, change in cases.items():
        bad = S.Record(**(rec.__dict__ | dict(budget=S.Budget(**(ok.__dict__ | change)))))
        assert S.problems(bad) == [why], why
    amazon = S.Record(**(rec.__dict__ | dict(budget=S.Budget(**(ok.__dict__ | dict(primary=S.amazon_search("x")))))))
    assert S.problems(amazon) == ["budget seller not McMaster-Carr, Digi-Key or a budget shop",
                                  "Amazon: a marketplace sells a budget option"]
    cut = S.Record(**(rec.__dict__ | dict(budget=S.Budget(**(ok.__dict__ | dict(primary=None, cut_from="m3x8"))))))
    assert S.problems(cut) == []
    estop = S.Record(**(rec.__dict__ | dict(id="estop")))
    assert S.problems(estop) == ["a safety part's budget option without the listing it keeps"]
    listed = S.Record(**(estop.__dict__ | dict(budget=S.Budget(**(ok.__dict__ | dict(listing="UL 508"))))))
    assert S.problems(listed) == []


def test_every_budget_check_accepts_its_modelled_value_and_the_records_checks_still_apply():
    """Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    outside = []
    for r in S.RECORDS:
        if r.budget:
            assert r.budget_checks[:len(r.checks)] == r.checks, r.id
            for c in r.budget.checks:
                assert c.when in S.WHENS and c.outside, (r.id, c.what)
                assert not any(w in (c.what + c.how).lower() for w in ("then print", "before printing")), (r.id, c.what)
                if c.param and not S.accepts(c, S.modelled(c.param, P)):
                    outside.append((r.id, c.param))
    assert outside == []
    rail = S.record("rail_mgn12").budget
    (width,) = [c for c in rail.checks if c.param == "RAIL_W"]
    assert width.accepted == (11.95, 12.05)
    (cut,) = [c for c in rail.checks if c.param == "RAIL_LEN"]
    assert "12.5 past the last hole kept" in cut.how and set(cut.accepted) == set(P.RAIL_LENGTHS)


def test_a_safety_part_carries_a_budget_option_only_with_the_listing_it_keeps():
    """The E-stop's and RESET's budget options keep a UL listing and are proved after assembly not
    to defeat K1's latch. The Fuji E-stop's NC is positive opening, it takes the bevel's cut and
    key as Fuji draws them, and its NO block must sit in the first tier. No other safety part has a
    budget option.

    Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    for rid in S.SAFETY:
        b = S.record(rid).budget
        if b is not None:
            assert re.search(r"\b(UL|CSA|IEC)\b", b.listing), rid
    assert [rid for rid in S.SAFETY if S.record(rid).budget] == ["estop", "reset_button"]
    assert "UL Listed" in S.record("reset_button").budget.listing
    assert any("K1's latch" in c.what and c.when == "after assembly" for c in S.record("reset_button").budget.checks)
    e = S.record("estop").budget
    assert "UL Listed E44592" in e.listing and "positive opening" in e.listing
    assert any("until RESET" in c.what and c.when == "after assembly" for c in e.checks)
    assert any("first tier" in c.what for c in e.checks)
    assert (f"{P.ESTOP_KEY_W:g} key notch {P.ESTOP_KEY_FLAT:g} across" in e.definition
            and f"{P.ESTOP_CUT_D:g} cut" in e.definition and f"panel {P.XB5_PANEL[0]:g}-{P.XB5_PANEL[1]:g}" in e.definition)
    assert f"{P.ESTOP_HEAD[0]:g} mm red mushroom" in e.definition


def test_the_hammer_nut_stands_in_at_the_roll_in_sites_the_access_check_proves(counts):
    """At the roll-in sites the budget build drops in McMaster-Carr's hammer nut where
    tools/accesscheck.py (check (e)) proves one goes in and turns: the trays' twelve frame screws
    and the frame bond, in the fewest packs that cover them. The four switch brackets beside the
    leads keep the 80/20 roll-in nut, so the budget build still orders those, with one spare. The
    hammer nut is the hammer nut record's own budget part, and fits the roll-in record's checks.

    Requirements 20 (reach, in the order it is built) and 71 (bought from McMaster-Carr or Digi-Key)."""
    r = S.record("tnut_m5_roll_in")
    b = r.budget
    assert b.primary == S.record("tnut_m5_hammer").budget.primary and b.primary.seller_pn == "6000N212"
    assert S.HAMMER_AT_ROLL_IN + len(S.ROLL_IN_KEPT) == counts["tnut_m5_roll_in"] == 17
    assert S.ROLL_IN_KEPT == tuple(f"endstop_{k}" for k in ("esd_lo", "soft_lo", "soft_hi", "esd_hi"))
    assert all(site in b.definition for site in ("lower ESD", "lower soft", "upper soft", "upper ESD"))
    assert b.keep == len(S.ROLL_IN_KEPT) + 1
    assert int(b.qty_buy) == -(-S.HAMMER_AT_ROLL_IN // b.primary.pack) * b.primary.pack
    assert int(r.qty_buy) == counts["tnut_m5_roll_in"] + 2
    hammer = (16.0, 7.7, 4.5)          # 6000N212 by its drawing: along, across, under the head
    assert [S.accepts(c, v) for c, v in zip(r.checks, hammer)] == [True, True, True]


def test_the_m3_rail_nut_has_no_budget_option_because_mcmasters_is_for_20_mm_rail():
    """The budget plan's McMaster-Carr 5278N42 reads 'for 20 mm Rail' (single), its 40 mm being the
    double 20 series: it is the 20-series spring-ball nut the record's not-this list names.

    Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    r = S.record("tnut_m3")
    assert r.budget is None and any("5278N42" in n and "20 mm rail" in n for n in r.not_this)


def test_the_budget_heat_shrink_covers_every_size_the_harness_takes():
    """The five Qualtek refills run from 3/64 in (the reference kit's smallest, 1.2 mm, for the
    sleeve over a 28 AWG core) to 1/4 in (over a butt splice, about 5 mm), each priced.

    Requirements 63 (the harness is part of the model) and 71 (bought from McMaster-Carr or Digi-Key)."""
    b = S.record("heat_shrink_kit").budget
    sizes = ("3/64", "1/16", "3/32", "3/16", "1/4")
    assert all(f"{x} x" in b.definition for x in sizes)
    assert len(b.primary.seller_pn.split(" + ")) == len(b.primary.price_seen.split(" + ")) == len(sizes)
    assert 3 / 64 * 25.4 <= 1.3 and 1 / 4 * 25.4 > 5.0
    assert "28 AWG" in S.record("dupont_contact").note


def test_the_one_colour_filament_option_prints_from_the_charcoal_order():
    """The light grey parts printed in charcoal: the three charcoal spools still cover every print.

    Requirements 33 (two colours) and 71 (bought from McMaster-Carr or Digi-Key)."""
    grams = sum(VE.print_grams(n, p) * A.QTY.get(n, 1) for n, p in A.printed_parts().items())
    spools = int(S.record("petg_charcoal").budget.qty_buy[0])
    assert grams <= spools * 1000.0 * 0.9, grams
    assert S.record("petg_light").budget.primary is None


def test_the_wire_budgets_still_cover_the_cut_lengths(L, counts):
    """The four 25 ft lengths of 24 AWG the build orders, one of each colour, cover what the harness
    cuts of each colour (harness.colour_lengths, from the colours the table gives each run) with
    the spare the buy list adds; the budget's two spools each of 22 and 18 AWG cover theirs.

    Requirements 63 (the harness is part of the model) and 71 (bought from McMaster-Carr or Digi-Key)."""
    import harness as H
    spool = 25 * 0.3048
    signal = S.record("wire_24awg")
    assert signal.budget is None and "25 ft" in signal.primary.unit and int(signal.qty_buy[0]) == len(H.COLOURS) == 4
    assert all(re.search(rf"\b{colour}\b", signal.qty_buy) for colour in H.COLOURS)
    by_colour = H.colour_lengths(L)
    assert sum(by_colour.values()) == pytest.approx(counts["wire_24awg"], abs=0.03)
    for colour, metres in by_colour.items():
        assert metres * VE.WIRE_SPARE <= spool, colour
    for rid, n in (("wire_18awg", 2), ("wire_22awg", 2)):
        b = S.record(rid).budget
        spools = int(b.qty_buy[0]) * len(b.primary.seller_pn.split(" + "))
        assert spools == n and counts[rid] * VE.WIRE_SPARE <= n * spool, rid


def test_the_22_awg_budget_orders_one_red_and_one_black_spool(counts):
    """The budget 22 AWG is a pair: one unit is one spool of each part number, at both prices.

    Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    r = S.record("wire_22awg")
    b = r.budget
    assert len(b.primary.seller_pn.split(" + ")) == 2 and int(b.qty_buy[0]) == 1
    assert VE.line_cost(r, b.primary, b.qty_buy, counts) == pytest.approx(2 * 2.95)


def test_no_record_buys_a_navkey_or_the_parts_only_a_navkey_takes():
    """The controls are the E-stop, RESET and the rocker. No record buys a navigation key, or
    the connectors, M2 screws, washers and coating that only a navkey would take.

    Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    navkey_only = ("navkey", "microfit_1x5", "jst_phr5", "jst_sph", "m2x6", "washer_m2", "conformal_coating")
    assert [rid for rid in navkey_only if rid in S.BY_ID] == []
    assert [r.id for r in S.RECORDS if "navkey" in repr(r).lower()] == []


def test_the_dfrobot_pages_are_the_right_way_round():
    """product-1547 is the TB6600 driver and product-1601 the SEN0230 encoder.

    Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    assert S.record("driver_tb6600").drawing == "https://www.dfrobot.com/product-1547.html"
    assert "product-1601" not in repr(S.record("driver_tb6600"))
    assert "product-1547" not in repr(S.record("encoder"))


def test_each_t_nut_is_drawn_from_its_makers_page():
    """The three 80/20 nuts the model sizes every slot fit by are read off 8020.net's specs
    tables, not a distributor's listing or a guess, and bought through Digi-Key.

    Requirements 35 (bought parts) and 71 (bought from McMaster-Carr or Digi-Key)."""
    for rid in ("tnut_m5_hammer", "tnut_m5_roll_in", "tnut_m3"):
        r = S.BY_ID[rid]
        assert r.verified == "maker's page" and r.drawing == f"https://8020.net/{r.maker_pn}.html", rid
        assert r.drawing_read == "2026-11-21" and r.primary.company == "Digi-Key" and r.maker_pn in r.primary.seller_pn, rid


# --- what to order -----------------------------------------------------------------------
def test_an_order_is_the_models_count_in_the_sellers_units(counts):
    """A seller that sells by the pack is ordered by the pack, enough for the model's count.

    Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    four = S.record("tnut_m5_hammer").budget.primary
    assert (four.pack, four.unit) == (4, "pack of 4")
    assert [S.order(four, n) for n in (0, 1, 4, 5, 34)] == ["", "1 x pack of 4", "1 x pack of 4", "2 x pack of 4",
                                                            "9 x pack of 4"]
    for r in S.RECORDS:
        n = counts.get(r.id, 0)
        for s in r.sources:
            if s.pack > 1 and n:
                k = math.ceil(n / s.pack)
                assert S.order(s, n) == f"{k} x {s.unit}" and (k - 1) * s.pack < n <= k * s.pack, (r.id, s.seller)
    assert S.order(S.record("m3x12").primary, counts["m3x12"]) == "1 x pack of 100"
    assert S.order(S.record("foot_pad").primary, counts["foot_pad"]) == "1 x sheet of 40"


def test_the_rail_is_bought_635_long_and_cut_to_600_with_its_ends_as_the_model_has_them():
    """HIWIN's MGNR12 holes are on 25 mm with equal ends. A 635 rail has 25 holes and 17.5 ends;
    cut 5 off one end and 30 (a hole and 5) off the other, it is the model's 600 rail: 24 holes,
    12.5 at each end.

    Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    r = S.record("rail_mgn12")
    assert "635" in r.maker_pn and "R635" in r.primary.notes
    holes = int((635.0 - 2 * P.RAIL_END_MIN) // P.RAIL_PITCH) + 1
    end = (635.0 - (holes - 1) * P.RAIL_PITCH) / 2
    assert (holes, end) == (25, 17.5)
    one, other = end - 5.0, end + P.RAIL_PITCH - 30.0
    assert one == other == P.RAIL_END == 12.5 and holes - 1 == P.RAIL_HOLES and 635.0 - 35.0 == P.RAIL_LEN
    (cut,) = [c for c in r.checks if c.param == "RAIL_LEN"]
    assert "5 off one end, 30 off the other" in cut.how and set(cut.accepted) == set(P.RAIL_LENGTHS)


# --- the checks -----------------------------------------------------------------------------
def test_every_check_names_a_parameter_that_exists_and_accepts_its_modelled_value():
    """Requirements 35 (bought parts) and 71 (bought from McMaster-Carr or Digi-Key)."""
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

    Requirements 35 (bought parts) and 71 (bought from McMaster-Carr or Digi-Key)."""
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

    Requirements 35 (bought parts) and 71 (bought from McMaster-Carr or Digi-Key)."""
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
        ("estop", "XB5_BEHIND"): (None, P.XB5_BEHIND_MAX),
        ("reset_button", "XB5_BEHIND"): (None, P.XB5_BEHIND_MAX),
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

    Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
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
    assert P.TNUT_M3_NECK[1] <= lo + 0.3 and 3.0 <= lo + 0.3                       # the 13179's neck, the 13116's boss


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
    """Fourteen kinds of screw, every one a standard part from McMaster-Carr alone (Digi-Key sells
    no steel ones); the guide pins beside them are black, as requirement 50 asks of anything that
    shows.

    Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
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

    Requirements 35 (bought parts) and 71 (bought from McMaster-Carr or Digi-Key)."""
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
    """Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    missing = [(r.id, u) for r in S.RECORDS for u in r.used_by
               if u.split("[")[0].isupper() and not hasattr(P, u.split("[")[0])]
    assert missing == []


def test_every_bought_part_the_model_draws_has_a_record(L):
    """Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    drawn = VE.drawn_bought(L)
    assert [n for n in drawn if n not in VE.VITAMIN_RECORDS] == []
    assert [n for n in VE.VITAMIN_RECORDS if n not in drawn] == []                # nothing stale
    assert sorted({rid for recs in VE.VITAMIN_RECORDS.values() for rid, _ in recs} - set(S.BY_ID)) == []


def test_every_screw_t_nut_nut_and_washer_the_model_counts_has_a_record(L):
    """Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    counted = VE.hardware_counts(L)
    assert sorted(set(counted) - set(S.BY_ID)) == []
    for owner, f in VE._owners(L):
        assert HW.record_id(f) in S.BY_ID, (owner, f.size, f.length)
        assert f.entry is None or HW.tnut_record_id(f) in S.BY_ID, owner


def test_every_record_is_counted_by_the_model_or_says_what_to_buy(counts):
    """A record the model draws or counts takes its quantity from the model (the harness's
    terminations among them); the rest (what goes outside the machine, consumables and tools)
    carry their own, and are named in VE.NOT_DRAWN so a record cannot drop out unseen.

    Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    for r in S.RECORDS:
        if r.id in VE.NOT_DRAWN:
            assert counts.get(r.id, 0) == 0, r.id
        else:
            assert counts.get(r.id, 0) > 0, r.id
    assert sorted(set(VE.NOT_DRAWN) - set(S.BY_ID)) == []


def test_the_counts_are_the_models(L, counts):
    """Spot checks that the counts come from the drawn parts and the fasteners, by record.

    Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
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
    """Requirements 55 (one description per part) and 71 (bought from McMaster-Carr or Digi-Key)."""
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


def test_the_workshop_is_listed_apart_and_priced_in_neither_build(counts):
    """The filament, tools and supplies a builder may already own (the two colours of PETG, the
    crimpers, drills, threadlocker, paint, mains cord and USB data cables) are the workshop: their
    own README list and subtotals, out of the main buy list and out of both totals.

    Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    ids = {r.id for r in VE.workshop()}
    assert ids == {"petg_charcoal", "petg_light", "threadlocker", "paint_black", "drill_3_1", "drill_3_0",
                   "crimper_contacts", "crimper_terminals", "crimper_ferrule", "mains_cord", "usb_c_cable",
                   "usb_microb_cable"}
    assert not any(S.record(i).name in VE.buy_markdown(counts) for i in ids)
    assert all(S.record(i).name in VE.workshop_markdown(counts) for i in ids)
    lines = {i: VE.line_cost(S.record(i), S.record(i).primary, S.record(i).qty_buy, counts) for i in ids}
    assert None not in lines.values() and VE.workshop_cost(counts) == pytest.approx(sum(lines.values()))
    reference, budget, _ = VE.build_costs(counts)
    every = sum(VE.line_cost(r, r.primary, r.qty_buy, counts) or 0.0 for r in S.RECORDS)
    assert every - reference == pytest.approx(VE.workshop_cost(counts))
    assert VE._money(VE.workshop_cost(counts)) in VE.totals_markdown(counts)


def test_the_workshops_budget_options_are_a_second_workshop_figure_in_neither_build(counts):
    """A workshop line's budget option (the cheaper charcoal filament; no light grey filament at all)
    is a cheaper choice within the workshop: the list shows it, the workshop's second subtotal takes
    it, and neither build's total moves with it.

    Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    options = {r.id: VE.budget_cost(r, counts) for r in VE.workshop() if r.budget}
    assert set(options) == {"petg_charcoal", "petg_light"} and options["petg_light"] == 0.0
    saved = sum(VE.line_cost(S.record(i), S.record(i).primary, S.record(i).qty_buy, counts) - c for i, c in options.items())
    assert saved > 0 and VE.workshop_cost(counts) - VE.workshop_cost(counts, budget=True) == pytest.approx(saved)
    text = VE.workshop_markdown(counts)
    assert all(f"{VE.budget_seller(S.record(i))} {VE._money(c)}" in text for i, c in options.items())
    for figure in (VE.workshop_cost(counts), VE.workshop_cost(counts, budget=True)):
        assert VE._money(figure) in text.splitlines()[-1] and VE._money(figure) in VE.totals_markdown(counts)
    reference, budget, unpriced = VE.build_costs(counts)
    build = [r for r in S.RECORDS if r.group != S.WORKSHOP and r.name not in unpriced]
    assert reference == pytest.approx(sum(VE.line_cost(r, r.primary, r.qty_buy, counts) for r in build))
    assert budget == pytest.approx(sum(VE.budget_cost(r, counts) if r.budget else VE.line_cost(r, r.primary, r.qty_buy, counts)
                                       for r in build))


def test_no_workshop_line_is_in_any_shops_order_list(counts):
    """The workshop is optional, so neither build orders it: no workshop record, the filament
    among them, and no budget option of one is a line of any shop's list, reference or budget.

    Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    workshop = {r.id for r in VE.workshop()}
    assert {"petg_charcoal", "petg_light"} <= workshop
    for budget in (False, True):
        lists = VE.shop_lists(counts, budget)
        ordered = {r.id for rows in lists.values() for r, *_ in rows}
        assert ordered == {r.id for r in S.RECORDS} - workshop - (
            {r.id for r in S.RECORDS if r.budget and not VE.budget_lines(r)} if budget else set())
        assert set(VE.shop_totals(counts, budget)) == set(lists)
    # every budget shop is one the budget build orders from
    assert set(S.BUDGET_SHOPS) <= set(VE.shop_lists(counts, True))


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

    Requirements 70 (wiring service) and 71 (bought from McMaster-Carr or Digi-Key)."""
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

    Requirements 70 (wiring service) and 71 (bought from McMaster-Carr or Digi-Key)."""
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


def test_the_budget_builds_lines_are_priced_at_the_price_break_and_parts_sold_together(counts):
    """where_to_buy.md's totals price each line at the price break its order reaches (the force
    cable's 5 ft at the 5-ft price, the hook-up contacts' 40 at the 25 price) and add parts sold
    together (the rail and its block), and the budget build is the reference build less the saving
    of each option outside the workshop.

    Requirement 71 (bought from McMaster-Carr or Digi-Key)."""
    assert VE.line_cost(S.record("shielded_6x28"), S.record("shielded_6x28").primary, "5 ft, by the foot", counts) == 33.77
    contacts = S.record("microfit_female_20_24")
    assert VE.line_cost(contacts, contacts.primary, "100", counts) == 14.56
    assert VE.line_cost(contacts, contacts.primary, contacts.qty_buy, counts) == pytest.approx(40 * 0.1608, abs=0.005)
    cable = S.record("microfit_female_26_30")
    assert VE.line_cost(cable, cable.primary, cable.qty_buy, counts) == pytest.approx(15 * 0.171, abs=0.005)
    estop = S.record("estop")
    assert VE.budget_cost(estop, counts) == 33.75                                 # the button and its NO block
    roll_in = S.record("tnut_m5_roll_in")
    assert VE.budget_cost(roll_in, counts) == pytest.approx(4 * 3.43 + roll_in.budget.keep * 2.79)
    rail = S.record("rail_mgn12")
    assert VE.line_cost(rail, rail.primary, rail.qty_buy, counts) == 324.0
    wires = {"wire_24awg": 4 * 25 * 0.39, "wire_22awg": 2 * 3.91, "wire_18awg": 3 * 6.24}
    for rid, cost in wires.items():
        r = S.record(rid)
        assert VE.line_cost(r, r.primary, r.qty_buy, counts) == pytest.approx(cost), rid
    petg = S.record("petg_charcoal")
    assert VE.line_cost(petg, petg.primary, petg.qty_buy, counts) == pytest.approx(3 * 23.99)
    assert VE.line_cost(petg, petg.budget.primary, petg.budget.qty_buy, counts) == pytest.approx(3 * 16.41)
    reference, budget, unpriced = VE.build_costs(counts)
    assert unpriced == [S.record("edge_board").name, S.record("ds2_addon").name]   # the project boards only
    saved = sum(VE.line_cost(r, r.primary, r.qty_buy, counts) - VE.budget_cost(r, counts)
                for r in S.RECORDS if r.budget and r.group != S.WORKSHOP and r.name not in unpriced)
    assert reference - budget == pytest.approx(saved) and saved > 0
    # the budget build's two tables each add their Saves column: the build's to that difference
    sums = [line for line in VE.budget_build(counts) if line.startswith("| **Every one taken**")]
    workshop = VE.workshop_cost(counts) - VE.workshop_cost(counts, budget=True)
    assert sums == [f"| **Every one taken** | | | **{VE._money(x)}** |" for x in (saved, workshop)]


def test_the_block_length_band_is_what_the_carriage_takes_and_no_more(L):
    """The rail's CAR_L check accepts HIWIN's 45.4 and a generic MGN12H's 45. At both ends of the
    band the block runs the travel clear of everything, stays on either rail length at both hard
    stops, and the carriage plate's 30 mm lip land ends 7 or more inside its ends (test_grips);
    a block shorter than the band leaves the land that near its end caps, and a longer one runs
    off the rail's top at the upper hard stop.

    Requirements 35 (bought parts) and 71 (bought from McMaster-Carr or Digi-Key)."""
    from parts import carriage as C
    import vitamins as V
    lo, hi = _band("rail_mgn12", "CAR_L")
    assert (lo, hi) == P.CAR_L_RANGE and lo <= 45.0 and 45.4 <= hi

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

    Requirements 35 (bought parts) and 71 (bought from McMaster-Carr or Digi-Key)."""
    import dataclasses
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

    Requirements 63 (the harness is part of the model), 70 (wiring service) and 71 (bought from
    McMaster-Carr or Digi-Key)."""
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
