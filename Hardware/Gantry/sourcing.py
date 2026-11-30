"""Bought parts: one record per part, with its definition, two sources and the checks a buyer makes.

Requirement 71: every bought part is defined by a published standard or a maker's part number,
never by a marketplace listing, and can be bought from two independent sellers. The README's
buy table and docs/where_to_buy.md are generated from these records; the quantities in them
come from the model (vitamins, fastener table, harness cut list) by record id, never from here.

Pure data and small functions: nothing here draws or reads the model. A check names the params.py
value it guards (`param`, or '' when the property is not modelled), so a test can hold the
accepted range against the modelled value. Every check has a pass band and says what the builder
does with a part outside it; none is a measurement a printed part waits for: the printed parts
take the whole band (the tests build both ends), so printing never waits for a delivery.
"""

import re
from dataclasses import dataclass

SELLER_KINDS = ("authorised_distributor", "maker_shop", "named_shop", "marketplace")
DEFINED_BY_KINDS = ("standard", "maker_pn", "project")
SOURCINGS = ("dual", "single_source")
WHENS = ("before ordering", "on arrival", "on arrival, before wiring", "after assembly")
VERIFIED = ("maker's page", "datasheet", "distributor page", "search result", "measured", "")
GROUPS = ("Frame", "Motion", "Force", "Electronics", "Power", "Controls", "Host link", "Wiring", "Fasteners",
          "Nuts and washers", "Consumables", "Tools")


@dataclass(frozen=True)
class Source:
    seller: str
    seller_kind: str              # one of SELLER_KINDS
    company: str                  # who owns the storefront: two storefronts of one company are one source
    seller_pn: str = ""
    url: str = ""
    last_read: str = "not re-read"   # an ISO date, 'search result' or 'not re-read'
    price_seen: str = ""
    stock_seen: str = "not confirmed"
    notes: str = ""


@dataclass(frozen=True)
class Check:
    what: str
    param: str                    # a params.py name ('NAME', 'NAME[i]' or 'NAME[key]'), or '' when not modelled
    accepted: tuple               # (min, max) with None for an open end, or a frozenset of accepted values
    when: str                     # one of WHENS
    how: str
    outside: str                  # what the builder does with a part outside `accepted`


@dataclass(frozen=True)
class Equivalent:
    pn: str
    differs: str


@dataclass(frozen=True)
class Record:
    id: str
    group: str
    name: str
    defined_by_kind: str
    defined_by: str
    maker: str = ""
    maker_pn: str = ""
    equivalents: tuple[Equivalent, ...] = ()
    qty_buy: str = ""             # what to order when it differs from the model's count
    used_by: tuple[str, ...] = ()
    sources: tuple[Source, ...] = ()
    sourcing: str = "dual"
    single_source_reason: str = ""
    single_source_replacement: str = ""
    checks: tuple[Check, ...] = ()
    not_this: tuple[str, ...] = ()
    verified: str = ""
    note: str = ""


# --- sellers ---------------------------------------------------------------------------
# One constructor per seller that recurs, so its kind and owning company are written once.
def digikey(pn: str, url: str = "", query: str = "", **kw) -> Source:
    return Source("Digi-Key", "authorised_distributor", "Digi-Key", pn,
                  url or f"https://www.digikey.com/en/products/result?keywords={query or pn}", **kw)


def mouser(pn: str, query: str = "", **kw) -> Source:
    return Source("Mouser", "authorised_distributor", "Mouser", pn, f"https://www.mouser.com/c/?q={query or pn}", **kw)


def newark(pn: str, url: str = "", **kw) -> Source:
    return Source("Newark", "authorised_distributor", "Avnet", pn, url, **kw)


def master(pn: str, url: str = "", **kw) -> Source:
    return Source("Master Electronics", "authorised_distributor", "Master Electronics", pn, url, **kw)


def amazon(asin: str, notes: str = "", **kw) -> Source:
    return Source("Amazon", "marketplace", "Amazon", asin, f"https://www.amazon.com/dp/{asin}" if asin else "", notes=notes, **kw)


def belmetric(pn: str, url: str = "", **kw) -> Source:
    return Source("BelMetric", "named_shop", "BelMetric", pn, url or "https://belmetric.com/", **kw)


def mcmaster(pn: str = "", notes: str = "", **kw) -> Source:
    return Source("McMaster-Carr", "named_shop", "McMaster-Carr", pn,
                  f"https://www.mcmaster.com/{pn}" if pn else "https://www.mcmaster.com/", notes=notes, **kw)


def adafruit(pn: str, **kw) -> Source:
    return Source("Adafruit", "maker_shop", "Adafruit", pn, f"https://www.adafruit.com/product/{pn}", **kw)


def shop_8020(pn: str, url: str = "", **kw) -> Source:
    return Source("80/20 shop", "maker_shop", "80/20", pn, url or f"https://8020.net/{pn}.html", **kw)


def zoro(pn: str, **kw) -> Source:
    return Source("Zoro", "named_shop", "Grainger", pn, f"https://www.zoro.com/search?q={pn}", **kw)


def steiner(pn: str, **kw) -> Source:
    return Source("Steiner Electric", "named_shop", "Steiner Electric", pn, "https://www.stei.com/", **kw)


def kb3d(pn: str, url: str, **kw) -> Source:
    return Source("KB-3D", "named_shop", "KB-3D", pn, url, **kw)


def bravo(pn: str, url: str = "", **kw) -> Source:
    return Source("Bravo Electro", "authorised_distributor", "Bravo Electro", pn, url, **kw)


def findchips(seller: str, kind: str, company: str, pn: str, url: str, stock: str, notes: str = "") -> Source:
    """A distributor's listing seen through Findchips (the distributor's own page refused a script):
    its part number and stock as Findchips showed them, the page itself not opened."""
    return Source(seller, kind, company, pn, url, "search result", stock_seen=stock,
                  notes=("Findchips 2026-11-20" + (f"; {notes}" if notes else "")))


def m3_kit() -> Source:
    return amazon("B0C8M4WK8D", notes="DAKUO M3 12.9 black assortment")


def _iso_screw(rid: str, size: str, length: int, belmetric_pn: str, second: Source, note: str = "",
               checks: tuple[Check, ...] = (), used_by: tuple[str, ...] = ()) -> Record:
    """An ISO 4762 socket head cap screw, 12.9 black, from BelMetric and a second seller."""
    url = {"M3": "https://belmetric.com/m3x0-5-socket-head-cap-screw-din-912-class-12-9/",
           "M4": "https://belmetric.com/m4x0-7-socket-head-cap-screw-din-912-class-12-9/",
           "M5": "https://belmetric.com/m5x0-8-socket-head-cap-screw-din-912-class-12-9/"}.get(size, "")
    read = "2026-11-20" if size == "M3" else "not re-read"        # the M3 page lists BSH3X6 .. BSH3X50
    first = belmetric(belmetric_pn, url, last_read=read) if belmetric_pn else mcmaster(notes=f"ISO 4762 {size} x {length} by the catalogue filter; no number read",
                                                                       last_read="search result")
    return Record(rid, "Fasteners", f"{size} x {length} socket head, 12.9 black", "standard", f"ISO 4762 {size} x {length}",
                  used_by=("HEAD_D", "HEAD_H", "CLR") + used_by, sources=(first, second), checks=checks, note=note,
                  verified="datasheet")


# --- the records -------------------------------------------------------------------------
RECORDS: tuple[Record, ...] = (
    # --- Frame ---------------------------------------------------------------------------
    Record(
        "extrusion_4040", "Frame",
        "40 x 40 slot-8 light profile with the item Line 8 groove, one centred slot per face",
        "maker_pn", "item Profile 8 40x40 E natural 7.0.000.09 (5.07 cm2, 1.37 kg/m)",
        maker="item", maker_pn="7.0.000.09",
        equivalents=(Equivalent("80/20 40-4040-LITE", "80/20's light 40 series; must pass the same six checks"),
                     Equivalent("EU 4040 light slot-8 section", "any maker's, if it passes the six checks")),
        qty_buy="cut to the model's lengths (800 + 340 + 150 + 150 + 140 mm)",
        used_by=("EXT", "EXT_R", "SLOT_OPEN", "SLOT_LIP", "SLOT_HOOK_W", "SLOT_SKIN", "SLOT_CAVITY_W", "SLOT_DEPTH",
                 "CORNER_CAVITY", "EXT_WALL", "EXT_KG_PER_M", "vitamins.extrusion_section"),
        sources=(Source("item America web shop", "maker_shop", "item", "7.0.000.09",
                        "https://www.item24.com/en-us/profile-8-40x40-e-natural-7000009", "2026-11-18",
                        notes="cut to length; private checkout not confirmed"),
                 amazon("B0GQ8KWBPR", "generic 4040 slot-8 European profile by the piece"),
                 shop_8020("40-4040-LITE", "https://8020.net/", last_read="not re-read", notes="named fallback")),
        checks=(Check("slot mouth between the hook tips", "SLOT_OPEN", (8.0, 8.3), "on arrival",
                      "calipers on the cut end, all four faces",
                      "narrower: the M3 rail nuts (8.0 neck) do not drop in, file their necks; wider than 8.3: the"
                      " printed keys (7.6) sit loose, shim them with tape"),
                Check("face to the underside of the hooks", "SLOT_LIP", (4.4, 4.8), "on arrival",
                      "depth gauge on the cut end",
                      "set SLOT_LIP and print the parts that screw into a slot again: the screw lengths are worked out from it"),
                Check("cavity behind the hooks, and a test T-nut of each kind turns in it", "SLOT_CAVITY_W", (19.5, None),
                      "on arrival", "calipers on the cut end; turn one of each T-nut",
                      "narrower: use roll-in nuts in place of the hammer nuts that will not turn"),
                Check("an M5 goes this far into the slot (no screw's tip goes deeper)", "SLOT_DEPTH", (10.5, None), "on arrival",
                      "run a screw in with a T-nut and measure",
                      "shallower: put an M5 washer under each head that bottoms"),
                Check("corner chamber outer wall", "EXT_WALL", (1.2, 1.8), "on arrival", "calipers on the cut end",
                      "the closures' pegs seat on these walls: set EXT_WALL and CORNER_CAVITY and print the four end closures again"),
                Check("corner chamber across", "CORNER_CAVITY", (6.3, None), "on arrival",
                      "calipers on the cut end",
                      "smaller: pare the closures' pegs until they enter"),
                Check("mass per metre (the tipping force needs it)", "EXT_KG_PER_M", (1.35, None), "on arrival",
                      "weigh a measured piece",
                      "lighter: the tipping margin is smaller than the README's; weigh the built machine and rework the"
                      " Tipping section's figure")),
        verified="measured",
        note="The printed parts are drawn for the section measured (docs/extrusion.md); another maker's section is held "
             "to these bands on its cut end."),
    Record(
        "tnut_m5_hammer", "Frame", "T-nut, slot 8, 40 series, M5, hammer-head, 3 mm boss", "maker_pn",
        "80/20 13116 (16.0 x 7.9 head, 4.7 under the lip, 3.0 boss, 7.7 overall)", maker="80/20", maker_pn="13116",
        equivalents=(Equivalent("generic EU40-M5 hammer nut", "head about 19.5 x 8: can touch the webs, fit one first"),),
        qty_buy="buy 40", used_by=("TNUT", "TNUT_ENGAGE", "hardware.tnut_size"),
        sources=(zoro("G0814611", last_read="search result", notes="80/20 13116"),
                 steiner("13116", last_read="search result"),
                 amazon("B09HS9V9Z8", "Tyenaza EU40-M5"),
                 shop_8020("13116", last_read="2026-11-21", notes="specs table A 16.00, B 7.90, C 7.90, E 3.00 boss, "
                           "F 4.70 under the lip, G 7.70 overall; steel, zinc")),
        checks=(Check("boss height 3 mm (not the 30-series 13115, 1.5 mm)", "", frozenset({3.0}), "before ordering",
                      "read the listing's drawing",
                      "buy the part by another listing"),
                Check("across the slot, turned", "TNUT[1]", (None, 16.0), "on arrival",
                      "fit one in the slot: the head must turn without touching the webs",
                      "file the head's two long corners until it turns")),
        not_this=("80/20 13115 (30 series, 1.5 mm boss)",), verified="maker's page",
        note="Fit one in the slot before buying fifty."),
    Record(
        "tnut_m5_roll_in", "Frame", "T-nut, slot 8, M5, short roll-in with spring leaf", "maker_pn",
        "80/20 13091 (16.0 x 11.8, body 4.8, 9.3 with the leaf)", maker="80/20", maker_pn="13091", qty_buy="buy 20",
        used_by=("ROLL_IN_TNUT", "hardware.Fastener.tnut"),
        sources=(shop_8020("13091", last_read="2026-11-21", notes="specs table A 16.00, B 11.80, D 9.30 with the leaf, "
                           "E 4.80 body, F 1.00, G 8.00 the boss across; steel, zinc"),
                 zoro("G0814569", last_read="search result"),
                 Source("Neff Power", "named_shop", "Neff Power", "13091", "https://www.neffpower.com/itemdetail/13091"),
                 amazon("B0B3PRZYDQ", "80/20 10-pack")),
        checks=(Check("length along the slot", "ROLL_IN_TNUT[0]", (None, 16.0), "on arrival", "calipers",
                      "use the 80/20 13091"),
                Check("width across the slot", "ROLL_IN_TNUT[1]", (None, 12.0), "on arrival", "calipers",
                      "use the 80/20 13091"),
                Check("thickness under the lip", "ROLL_IN_TNUT[2]", (None, 4.8), "on arrival", "calipers",
                      "use the 80/20 13091")),
        not_this=("tall spring-ball T-nut",), verified="maker's page",
        note="13 placed blind, 4 under the limit-switch brackets."),
    Record(
        "tnut_m3", "Frame", "Drop-in T-nut, slot 8, 15 and 40 series, M3, die-cast zinc", "maker_pn",
        "80/20 13179 (20.0 long, 8.0 neck, 5.7 under the shoulder, 8.7 overall; lies along the slot, its neck in the mouth)",
        maker="80/20", maker_pn="13179",
        equivalents=(Equivalent("generic M3 hammer nut for 40-series slot 8", "about 19.5 x 7.9 x 5.6: turns square, fit one first"),),
        qty_buy="buy 30", used_by=("TNUT_M3", "TNUT_M3_NECK", "TNUT_M3_END", "TNUT_ENGAGE", "hardware.tnut_size"),
        sources=(Source("Global Industrial", "named_shop", "Global Industrial", "13179",
                        "https://www.globalindustrial.com/p/8020-15--40-series-rhombus-nut-m3-slot-8-die-cast-zinc-bright",
                        "search result", notes="price and stock not confirmed"),
                 zoro("G0815162", last_read="search result", notes="80/20 13179 economy drop-in T-nut; M3 x 0.5"),
                 shop_8020("13179", last_read="2026-11-21", notes="specs table A 8.70, B 8.00, C 5.70, D 20.00, E 10.00, "
                           "M3 x 0.5; J and the 45 degree ends scaled from 13179_dimensional.png"),
                 amazon("B07TKJH82K", "Flomore M3 T-nut for 4040 EU, 50 pcs")),
        checks=(Check("the neck drops into each face's mouth (it is 8.0 against mouths of 8.0 to 8.3)", "TNUT_M3_NECK[0]",
                      (None, 8.0), "on arrival", "drop one into each face of the column",
                      "file the neck's sides until it drops in"),),
        not_this=("20-series M3 T-nut (10 x 6)",), verified="maker's page"),
    Record(
        "corner_bracket", "Frame", "Inside corner bracket, 40 series, 2 hole, black", "maker_pn",
        "80/20 40-4302-BLACK (40 x 40 legs, 36 wide, 6.0 thick, 8.3 holes at 20 from the heel)", maker="80/20",
        maker_pn="40-4302-BLACK",
        used_by=("BRACKET_LEG", "BRACKET_W", "BRACKET_T", "BRACKET_HOLE", "REAR_BRACKET", "vitamins_plinth.corner_bracket",
                 "parts.top.arm_bracket"),
        sources=(shop_8020("40-4302", "https://8020.net/40-4302.html"), zoro("G0831387", last_read="search result"),
                 steiner("40-4302", last_read="search result", notes="clear anodised: paint it")),
        checks=(Check("leg thickness (a 4-5 mm cast bracket needs a washer and another screw length)", "BRACKET_T", (6.0, 6.0),
                      "on arrival", "calipers",
                      "a thinner leg: an M5 washer under each head, and check the screw still takes 5 mm of thread in its T-nut"),),
        verified="search result",
        note="Four at the column's foot, one under the arm. Cut one leg of the foot's rear one to 26 mm from the heel "
             "(hacksaw, then file the cut square and break its edges): the force and encoder cables pass over it."),
    Record(
        "ballast_bar", "Frame", "1018 cold-finished steel flat 5/8 x 1-1/2 in, 18 in or longer (EN 40 x 16 also fits)",
        "standard", "ASTM A108 1018 CF flat 15.875 x 38.1 mm", qty_buy="1 bar, cut 330 + 100",
        used_by=("BALLAST",),
        sources=(Source("Speedy Metals", "named_shop", "Speedy Metals", "5/8 x 1-1/2 1018 CF",
                        "https://speedymetals.com/p-495-58-x-1-12-cold-finished-1018.aspx", "2026-11-18", "$17.98 (18 in)"),
                 zoro("G2897553", last_read="search result", notes="3 ft")),
        checks=(Check("width", "BALLAST[1]", (None, 40.0), "before ordering", "the listing's size",
                      "buy the part by another listing"),
                Check("thickness", "BALLAST[2]", (None, 16.0), "before ordering", "the listing's size",
                      "buy the part by another listing")),
        verified="distributor page",
        note="Drill 5.5 and countersink 10.6 for M5; degrease, matte black paint."),
    Record(
        "foot_pad", "Frame", "Bumper pad, 3M Bumpon SJ5744 black, 19.05 x 4.1 mm (on the printed feet)", "maker_pn",
        "3M Bumpon SJ5744 Black (polyurethane, 72 Shore M)", maker="3M", maker_pn="SJ5744",
        equivalents=(Equivalent("Essentra RBS-44BK", "same shape, softer"),), qty_buy="one sheet of 40",
        used_by=("FOOT_PAD", "FOOT_PAD_RANGE_H", "FOOT_H"),
        sources=(digikey("SJ5744-0-ND", "https://www.digikey.com/en/products/detail/3m/SJ-5744-BLACK/3866092",
                         last_read="2026-11-18", price_seen="$14.03 a sheet of 40", stock_seen="177,720"),
                 mouser("517-SJ-5744BK", last_read="search result", notes="price and minimum not confirmed")),
        checks=(Check("pad height", "FOOT_PAD[1]", (3.6, 4.6), "on arrival", "calipers",
                      "a lower pad leaves the trays nearer the bench, a higher one further: either works on a flat "
                      "bench; use four of one height"),
                Check("contact face flat across 19 mm or more", "FOOT_PAD[0]", (19.0, None), "before ordering",
                      "3M's Bumpon molded-shapes drawing",
                      "buy the part by another listing"),
                Check("sway under 5 N at the upper knob", "", (None, 0.25), "after assembly", "dial indicator",
                      "more sway: press the pads home, tighten the four foot brackets, and check the bench")),
        verified="distributor page"),
    Record(
        "slot_cover", "Frame", "T-slot cover strip, black, soft 8 mm", "maker_pn", "80/20 40-2823 economy T-slot cover, black",
        maker="80/20", maker_pn="40-2823", qty_buy="2 stock lengths, cut into the model's pieces",
        used_by=("SLOT_COVER", "SLOT_COVER_IN_MAX", "SLOT_COVER_GAP", "SLOT_COVER_MIN"),
        sources=(steiner("40-2823", last_read="search result"), shop_8020("40-2823"),
                 Source("Neff Power", "named_shop", "Neff Power", "40-2823", "https://www.neffpower.com/", "search result"),
                 amazon("B0DBHWL86B", "generic soft 8 mm slot cover, 10 m")),
        checks=(Check("how deep the strip reaches into the slot mouth (behind it the encoder's cord, 7 mm at the most, "
                      "keeps its air)", "SLOT_COVER_IN_MAX", (None, 2.9), "on arrival", "calipers on a fitted piece",
                      "deeper: leave the strip off the back slot, or slit its legs back to 2.9 where the cord runs"),),
        verified="search result"),

    # --- Motion --------------------------------------------------------------------------
    Record(
        "rail_mgn12", "Motion", "MGN12 rail with one MGN12H long block, 24 holes, 595 or 600 mm, preload Z1 or Z0",
        "maker_pn", "HIWIN MG series MGNR12 rail + MGN12H block (27 x 13 x 45.4, 4 x M3 on 20 x 20; counterbore 6 x 4.5)",
        maker="HIWIN", maker_pn="MGN12H + MGNR12",
        equivalents=(Equivalent("generic MGN12H, 600 mm, Z1", "another maker: check the counterbore depth"),),
        used_by=("RAIL_W", "RAIL_H", "RAIL_LEN", "RAIL_LENGTHS", "RAIL_PITCH", "RAIL_CBORE", "RAIL_CBORE_MIN", "CAR_W", "CAR_L", "CAR_H",
                 "vitamins.rail", "vitamins.mgn_carriage"),
        sources=(kb3d("KB3D MGN12H linear rail",
                      "https://kb-3d.com/store/motion/377-kb3d-mgn12h-linear-rail-guide-with-carriage-multiple-lengths-1646161437836.html",
                      last_read="2026-11-18", notes="600 mm, Z1; 600 mm stock and price not shown"),
                 Source("Motion Constrained", "named_shop", "Motion Constrained", "Hiwin MGN12HZ0C",
                        "https://motionconstrained.com/store/hiwin-linear-guides/hiwin-mg-series-linear-guides/hiwin-"
                        "mgn12hz0c-long-block-linear-guides/",
                        "2026-11-18", notes="595 mm, Z0, class C; not an authorised HIWIN distributor")),
        checks=(Check("rail length", "RAIL_LEN", frozenset({595.0, 600.0}), "before ordering", "the listing",
                      "buy the part by another listing"),
                Check("rail counterbore depth, at least RAIL_CBORE_MIN (else M3 x 14 on the rail)", "RAIL_CBORE[1]", (4.0, None),
                      "on arrival", "depth gauge",
                      "shallower: use M3 x 14 on the rail (the M3 x 12 row's check says the same)"),
                Check("block length", "CAR_L", (45.4, 45.4), "on arrival", "calipers; 4 x M3 on 20 x 20",
                      "a shorter block (MGN12C) does not carry the plate: return it"),
                Check("rock on a dial indicator", "", (None, 0.010), "on arrival", "dial indicator on the block",
                      "more rock: return it, or fit the next size of balls; the alignment figures assume this"),
                Check("an M3 x 8 through the plate does not bottom in the block", "", frozenset({"clears"}),
                      "on arrival", "try one",
                      "it bottoms: put an M3 washer under each of the four heads")),
        verified="datasheet",
        note="Set the rail's top end 725 mm above the column's foot, whichever length it is."),
    Record(
        "motor", "Motion", "NEMA 17 stepper LDO-42STH40-1684AC (1.8 deg, 40 mm, 1.68 A, 0.45 N.m, 5 mm shaft)", "maker_pn",
        "LDO Motors LDO-42STH40-1684AC (drawing Rev A, 8/10/20)", maker="LDO Motors", maker_pn="LDO-42STH40-1684AC",
        equivalents=(Equivalent("17HS4401", "1.7 A, 0.40 N.m: fits, stalls the belt at 26 N"),),
        used_by=("NEMA_W", "NEMA_L", "NEMA_SHAFT_D", "NEMA_SHAFT_L", "NEMA_RATED_A", "NEMA_HOLD_NM", "NEMA_R_PHASE",
                 "NEMA_ROTOR_KG_M2", "MOTOR_LEAD_D", "NEMA_KT_RANGE", "NEMA_R_MAX", "NEMA_RATED_MIN", "NEMA_SOCKET"),
        sources=(kb3d("LDO-42STH40-1684AC",
                      "https://kb-3d.com/store/stepper-motors-servos/1046-ldo-stepper-motor-nema-17-42sth40-1684ac-1639621659575.html",
                      last_read="2026-11-18", price_seen="$16.99", stock_seen="10"),
                 Source("Filastruder", "named_shop", "Filastruder", "LDO stepper motors (NEMA17), model 42STH40-1684AC",
                        "https://www.filastruder.com/products/ldo-stepper-motors-nema-17", "2026-11-20", "$16.99", "in stock"),
                 Source("West3D", "named_shop", "West3D", "LDO1339",
                        "https://west3d.com/products/ldo-motors-ldo-42sth40-1684ac-nema17-motor", "2026-11-20", "$15.99",
                        "add to cart shown")),
        checks=(Check("body length", "NEMA_L", (38.0, 40.0), "before ordering", "the maker's drawing",
                      "buy the part by another listing"),
                Check("single 5 mm shaft length", "NEMA_SHAFT_L", (20.0, 24.0), "before ordering", "the maker's drawing",
                      "buy the part by another listing"),
                Check("holding torque per amp of rated current (NEMA_KT_RANGE)", "", (0.235, 0.27), "before ordering",
                      "the maker's data",
                      "buy the part by another listing"),
                Check("holding torque", "NEMA_HOLD_NM", (None, 0.45), "before ordering", "the maker's data",
                      "buy the part by another listing"),
                Check("rated current (NEMA_RATED_MIN)", "NEMA_RATED_A", (1.6, None), "before ordering", "the maker's data",
                      "buy the part by another listing"),
                Check("phase resistance (NEMA_R_MAX)", "NEMA_R_PHASE", (None, 2.0), "before ordering", "the maker's data",
                      "buy the part by another listing"),
                Check("each lead's diameter over its insulation", "MOTOR_LEAD_D", (None, 1.6), "on arrival", "calipers",
                      "a fatter lead: open the grommet's slit with a knife"),
                Check("the leads' length as they come", "", (360.0, None), "on arrival", "tape measure",
                      "shorter: butt-splice 22 AWG hook-up wire to each lead inside the rear-right bay (the splices are on the buy list)")),
        not_this=("LDO-42STH40-1684AC (RSS9T) pinion version",), verified="datasheet",
        note="Fit socket down; leads leave one side at the rear."),
    Record(
        "belt_gt2", "Motion", "GT2 (2GT) open belt, 2 mm pitch, 6 mm wide, fibreglass cord", "maker_pn",
        "Gates PowerGrip 2GT LL-2GT-6 RF", maker="Gates", maker_pn="LL-2GT-6", qty_buy="2 m",
        used_by=("BELT_W", "BELT_T", "GT2_PITCH", "BELT_KG_PER_M", "BELT_KG_PER_M_MAX"),
        sources=(kb3d("M-BELT-LL-GT2-6", "https://kb-3d.com/store/motion/215-gates-powergrip-2gt-belt-open-6mm-width.html",
                      last_read="2026-11-18", stock_seen="27,565 units", notes="genuine Gates, cut per 100 mm"),
                 amazon("B0CZDYZXQG", "generic GT2 6 mm, 5 m"),
                 Source("West3D", "named_shop", "West3D", "LL-2GT-6",
                        "https://west3d.com/products/gates-gt2-open-belt-ll-2gt-6-6mm-wide-voron-v0-v1-v2-switchwire", "search result")),
        not_this=("steel-cored PU belt", "MXL, T2 or HTD belt"), verified="distributor page"),
    Record(
        "pulley_gt2_20t", "Motion", "GT2 (2GT) pulley, 20 teeth, 5 mm bore, 6 mm belt, two flanges, hub with set screws",
        "standard", "GT2 20T 5 mm bore 6 mm belt", maker="Gates", maker_pn="PowerGrip 2GT 20T-5-6",
        used_by=("PULLEY_TEETH", "PULLEY_PD", "PULLEY_HUB_D", "PULLEY_HUB_L", "PULLEY_HUB_L_MAX", "PULLEY_FLANGE_D",
                 "PULLEY_FLANGE_D_MAX"),
        sources=(kb3d("G2GT-20-5-6", "https://kb-3d.com/store/motion/213-gates-powergrip-2gt-pulley-20-tooth-5mm-6mm-1634481851944.html",
                      last_read="2026-11-18", price_seen="$3.99", stock_seen="3,630", notes="no dimensions shown"),
                 amazon("B014ID115W", "BEMONOC 5-pack"),
                 mcmaster(notes="Gates 2GT 20T 5 mm family; no number read")),
        checks=(Check("hub length (16 mm overall)", "PULLEY_HUB_L_MAX", (None, 7.0), "on arrival", "calipers",
                      "a longer hub: turn the pulley hub outward, or shorten the hub with a file"),
                Check("flange diameter", "PULLEY_FLANGE_D_MAX", (None, 18.0), "on arrival", "calipers",
                      "a larger flange rubs the guard: use the listed pulley"),
                Check("grub screws M3 (an M4 grub needs a 2 mm key not in the tool list)", "", frozenset({"M3"}),
                      "on arrival", "try the 1.5 mm key",
                      "M4 grubs: add a 2 mm hex key")),
        verified="search result"),
    Record(
        "bearing_625zz", "Motion", "625ZZ bearing (5 x 16 x 5, two metal shields)", "standard", "ISO 15 625-2Z",
        used_by=("BRG_OD", "BRG_W", "SHAFT_D"),
        sources=(Source("VXB", "named_shop", "VXB", "625ZZ", "https://vxb.com/products/625zz-bearing-5x16x5-shielded-miniature",
                        "2026-11-18", notes="price shown inconsistently"),
                 amazon("B0D12K2FSN", "XiKe 625ZZ 5-pack"),
                 Source("MISUMI USA", "authorised_distributor", "MISUMI", "625ZZ", "https://us.misumi-ec.com/", "search result")),
        not_this=("F625ZZ (flanged)", "625-2RS (sealed)"), verified="datasheet"),
    Record(
        "idler_shaft", "Motion", "5 mm ground shaft, slip fit in a 625 bearing, cut to 43 mm", "standard",
        "5 mm round shaft g6..h8", maker="goBILDA", maker_pn="2100-0005-0050",
        used_by=("SHAFT_D",),
        sources=(Source("ServoCity", "maker_shop", "goBILDA / ServoCity", "2100-0005-0050",
                        "https://www.servocity.com/5mm-shaft-stainless-steel-50mm-length/", "2026-11-18", "$2.39", "in stock"),
                 amazon("B0FXF4RFMP", "Mssoomm 5 x 100 mm h8 rod")),
        checks=(Check("cut length", "", (43.0, 45.0), "on arrival", "cut and deburr",
                      "cut it again: shorter leaves the coupler too little shaft, longer touches the encoder's spigot"),
                Check("slides into the bearings by hand", "", frozenset({"slides"}), "on arrival", "try it",
                      "polish the shaft with fine paper in a drill until it slides")),
        verified="distributor page"),
    Record(
        "coupler", "Motion", "Aluminium helical (beam) coupling 5 x 6 mm, 16-26 mm diameter, 20-28 mm long", "maker_pn",
        "goBILDA 4002-0005-0006", maker="goBILDA", maker_pn="4002-0005-0006",
        equivalents=(Equivalent("D19 x L25 set-screw beam coupling, 5 x 6", "generic"),),
        used_by=("COUPLER_D", "COUPLER_L"),
        sources=(Source("ServoCity", "maker_shop", "goBILDA / ServoCity", "4002-0005-0006",
                        "https://www.servocity.com/5mm-to-6mm-flexible-clamping-shaft-coupler/", "2026-11-18", "$6.99", "in stock"),
                 Source("RobotShop", "named_shop", "RobotShop", "RB-Sct-1161",
                        "https://www.robotshop.com/products/servocity-flexible-clamping-shaft-coupler-5mm-6mm", "2026-11-18",
                        "$6.99", "in stock"),
                 amazon("B085ZHJRXD", "Xnrtop D19 x L25")),
        checks=(Check("diameter", "COUPLER_D", (None, 26.0), "on arrival", "calipers",
                      "a fatter coupling touches the pod: use the listed one"),
                Check("length", "COUPLER_L", (20.0, 28.0), "on arrival", "calipers",
                      "shorter or longer: it must still grip 6 mm of each shaft between the plate and the bracket; else"
                      " use the listed one")),
        not_this=("jaw coupling", "5 x 6.35 mm coupling"), verified="distributor page",
        note="Centre it between the shaft ends."),
    Record(
        "encoder", "Motion", "38 mm incremental encoder, 6 mm shaft, 600 P/R, A and B, NPN open collector, 5-24 V", "maker_pn",
        "trade model E38S6G5-600B-G24N; catalogue part RobotShop RB-Smh-06 (ShangHai Mujie)", maker="ShangHai Mujie",
        maker_pn="E38S6G5-600B-G24N",
        equivalents=(Equivalent("DFRobot SEN0230", "400 P/R, 39 mm body: set 40 counts/mm, confirm a 12 V supply"),),
        used_by=("ENC_D", "ENC_L", "ENC_SHAFT_D", "ENC_SHAFT_L", "ENC_LEAD_D", "ENC_FACE_PCD_RANGE", "ENC_FACE_HOLE_ANGLES",
                 "ENC_BODY_D_MIN", "ENC_BODY_D_MAX", "ENC_BODY_L_MAX", "ENC_SHAFT_L_RANGE", "ENC_PPR", "ENC_LEAD_D_MAX",
                 "ENC_OUTLET_CLOCK", "ENC_OUTLET_H_RANGE", "ENC_OUTLET_IN_RANGE", "ENC_GLAND_AF_MAX", "ENC_FACE_THREAD",
                 "parts.drive.encoder_ring"),
        sources=(Source("RobotShop", "named_shop", "RobotShop", "RB-Smh-06",
                        "https://www.robotshop.com/products/rotary-encoder-600p-r-2-channel-6mm-npn", "2026-11-18", "$20.64",
                        "in stock"),
                 amazon("B0FP59FRDJ", "WWZMDiB E38S6G5-600B-G24N"),
                 digikey("1738-1310-ND", notes="fallback DFRobot SEN0230 (400 P/R)"),
                 Source("DFRobot shop", "maker_shop", "DFRobot", "SEN0230", "https://www.dfrobot.com/product-1547.html",
                        notes="fallback")),
        checks=(Check("open collector (not voltage or push-pull)", "", frozenset({"NPN open collector"}), "on arrival, before wiring",
                      "measure A and B with the pull-ups off before plugging in",
                      "a push-pull or voltage output: do not plug it in; return it"),
                Check("body diameter", "ENC_BODY_D_MAX", (None, 39.0), "on arrival", "calipers",
                      "a fatter body does not enter the pod: run without the pod, or return it"),
                Check("body length", "ENC_BODY_L_MAX", (None, 36.5), "on arrival", "calipers",
                      "a longer body touches the pod's end: run without the pod, or return it"),
                Check("shaft length", "ENC_SHAFT_L", (12.5, 15.0), "on arrival", "calipers",
                      "shorter: move the coupler toward the encoder until it grips 6 mm; longer than 15: cut the shaft back"),
                Check("pulses per revolution (400 P/R: set 40 counts/mm)", "ENC_PPR", frozenset({400, 600}),
                      "before ordering", "the listing",
                      "buy the part by another listing"),
                Check("cord diameter (the cord runs uncut to the Edge board)", "ENC_LEAD_D_MAX", (None, 7.0),
                      "on arrival", "calipers",
                      "a fatter cord does not lie under the cable cover and the slot strip: return it"),
                Check("the gland's tip above the body's side", "ENC_OUTLET_H", (3.0, 15.0), "on arrival",
                      "calipers from the body's side to the end of the gland",
                      "longer: the cord's turn presses the pod's corner; run without the pod, or set ENC_OUTLET_H_RANGE"
                      " and print the pod and the turret again"),
                Check("the gland's centre from the body's rear end", "ENC_OUTLET_IN", (5.0, 17.0), "on arrival",
                      "calipers from the rear end to the gland's middle",
                      "the cord misses the plate's ladder: tie it to the nearest rung with two ties end to "
                      "end, or set ENC_OUTLET_IN_RANGE and print the plate and the pod again"),
                Check("the gland's hex across flats", "ENC_GLAND_AF", (None, 13.0), "on arrival", "calipers",
                      "a larger hex touches the pod: run without the pod"),
                Check("the mounting face is flat from the plate's 33.4 bore out to this diameter (the clamp ring holds "
                      "the plate's rim against it)", "", (36.0, None), "on arrival", "a straight edge across the face",
                      "a step or a wide chamfer inside it: scrape the plate's bore edge until the body's rim seats flat all round"),
                Check("the cord's length as it comes (it runs uncut to the Edge board)", "", (1060.0, None), "on arrival",
                      "tape measure",
                      "shorter: join it to shielded 6 x 28 in the rear-left bay, drain to drain, and sleeve each joint"),
                Check("lead leaves the side", "", frozenset({"side"}), "before ordering", "the listing's photo",
                      "buy the part by another listing")),
        verified="distributor page"),
    Record(
        "limit_switch", "Motion", "Omron SS-01GL2 roller-lever microswitch, SPDT, solder terminals", "maker_pn",
        "Omron (Aratas) SS-01GL2", maker="Omron / Aratas", maker_pn="SS-01GL2",
        equivalents=(Equivalent("SS-5GL2", "same body, 5 A contact"),),
        used_by=("SW_L", "SW_H", "SW_T", "SW_OP", "SW_FP", "SW_HOLE_SPACING", "SW_HOLE_D"),
        sources=(digikey("39-SS-01GL2-ND", "https://www.digikey.com/en/products/detail/omron-electronics-inc-emc-div/SS-01GL2/369849",
                         last_read="2026-11-18", price_seen="$4.72", stock_seen="2,135"),
                 newark("1829515", last_read="search result"),
                 Source("RS", "authorised_distributor", "RS Group", "686-6831", "", "search result")),
        checks=(Check("operating position, hole centre line to roller crown", "SW_OP", (13.7, 15.3), "on arrival",
                      "press slowly to the click and measure",
                      "a switch that trips outside the window does not stop the axis where the model says: use the Omron"),
                Check("free position, hole centre line to roller crown", "SW_FP", (None, 19.3), "on arrival",
                      "calipers",
                      "a lever that stands further out is pressed at rest: use the Omron")),
        not_this=("KW12-3 clone outside the operating window",), verified="datasheet"),

    # --- Force ---------------------------------------------------------------------------
    Record(
        "load_cell", "Force", "Bar load cell HT Sensor TAL220, 10 kg, 80 x 12.7 x 12.7", "maker_pn",
        "HT Sensor TAL220 10 kg (sold as SparkFun SEN-13329)", maker="HT Sensor", maker_pn="TAL220 10 kg",
        used_by=("CELL_L", "CELL_W", "CELL_HOLE_END", "CELL_HOLE_PITCH", "CELL_BOLT_D_FIXED", "CELL_BOLT_D_FREE", "CELL_LEAD",
                 "CELL_LEAD_D_MAX"),
        sources=(Source("SparkFun", "named_shop", "SparkFun", "SEN-13329", "https://www.sparkfun.com/load-cell-10kg-straight-bar-tal220.html",
                        "2026-11-18", "$12.95", "line ambiguous"),
                 digikey("1568-13329-ND", last_read="2026-11-18", price_seen="$15.10", stock_seen="391")),
        checks=(Check("bar length", "CELL_L", (80.0, 80.0), "on arrival", "calipers",
                      "a 75 mm bar's holes miss the plate: return it"),
                Check("an M4 pair and an M5 pair, both threaded, 5 and 20 mm from the ends", "", frozenset({"M4 + M5 threaded"}),
                      "on arrival", "try the screws",
                      "plain holes: return it (nothing here taps a thread)"),
                Check("the four leads' length as they come", "", (180.0, None), "on arrival", "tape measure",
                      "shorter: the DS2 board's header is out of reach; solder 28 AWG tails on and sleeve the joints")),
        not_this=("75 mm bars", "TAL220B"), verified="datasheet"),
    Record(
        "threadlocker", "Force", "Medium threadlocker, Loctite 243, 10 ml", "maker_pn", "Henkel Loctite 243, item 1329837",
        maker="Henkel", maker_pn="1329837",
        sources=(digikey("2275-1329837-ND", notes="read by the deciding agent"),
                 findchips("Newark", "authorised_distributor", "Avnet", "80R9545", "https://www.newark.com/", "26"),
                 amazon("B004VODM24", "Loctite 1329837")),
        verified="distributor page", note="Steel on steel only: it cracks PETG."),

    # --- Electronics ---------------------------------------------------------------------
    Record(
        "edge_board", "Electronics", "MaD Edge v0.3 board", "project", "project board: KiCad files on origin/main (models/mad_edge_v03)",
        used_by=("EDGE_MODEL", "EDGE_HOLES", "EDGE_PCB_T", "EDGE_PCB_T_RANGE"),
        checks=(Check("board thickness (it is carried by its underside on four bosses)", "EDGE_PCB_T", (1.6, 4.6),
                      "on arrival", "calipers",
                      "thicker than the file's 4.6: longer M3 screws in its four bosses"),),
        sources=(Source("a PCB house", "named_shop", "any PCB house", "", "", notes="this repository's files, fabricated and assembled"),),
        sourcing="single_source",
        single_source_reason="The project's own board: the machine is built round it.",
        single_source_replacement="Any other PCB house fabricates the same files; no model change. Their minimum panel "
                                  "(usually 5 boards) is a minimum order requirement 71 does not allow (not solved)."),
    Record(
        "ds2_addon", "Electronics", "DS2 Addon board", "project", "project board: Hardware/DS2Addon",
        sources=(Source("a PCB house", "named_shop", "any PCB house", "", "", notes="this repository's files, fabricated and assembled"),),
        sourcing="single_source",
        single_source_reason="The project's own board: the force gauge is built round it.",
        single_source_replacement="Any other PCB house fabricates the same files; no model change. Their minimum panel "
                                  "is a minimum order requirement 71 does not allow (not solved)."),
    Record(
        "p2_edge", "Electronics", "Parallax P2 Edge module P2-EC (plain; NOT the P2-EC32MB)", "maker_pn", "Parallax P2-EC",
        maker="Parallax", maker_pn="P2-EC", used_by=("P2_CARD", "P2_TOP_ABOVE_PCB"),
        sources=(digikey("149-P2-EC-ND", "https://www.digikey.com/en/products/detail/parallax-inc/P2-EC/13557324",
                         last_read="2026-11-18", price_seen="$79.16", stock_seen="1, 3-week lead"),
                 Source("Parallax shop", "maker_shop", "Parallax", "P2-EC", "https://www.parallax.com/products/p2-edge-module",
                        price_seen="$79.00", notes="first search; not confirmed today"),
                 mouser("619-P2-EC", notes="snapshot")),
        not_this=("P2-EC32MB (its PSRAM takes P40-P57 and cannot carry the P53/P55 control port)",),
        verified="distributor page",
        note="One maker: if Parallax stops, the P2 has no second maker and the firmware cannot move."),
    Record(
        "driver_tb6600", "Electronics", "TB6600 stepper driver module, DFRobot DRI0043", "maker_pn",
        "DFRobot DRI0043 (TB67S109AFTG; 96 x 71 x 37 over terminals)", maker="DFRobot", maker_pn="DRI0043",
        used_by=("DRIVER_L", "DRIVER_W", "DRIVER_H", "DRIVER_RUN_A", "DRIVER_PEAK_A", "TB6600_BOX", "TB6600_TERMINAL_X"),
        sources=(digikey("DRI0043-ND", "https://www.digikey.com/en/products/result?keywords=DRI0043", last_read="2026-11-18",
                         price_seen="$20.00", stock_seen="66"),
                 Source("DFRobot shop", "maker_shop", "DFRobot", "DRI0043", "https://www.dfrobot.com/product-1601.html",
                        "2026-11-18", "$20.00"),
                 amazon("B0BVVM2QHG", "generic TB6600")),
        checks=(Check("length, fins the long way (the bay's end posts stand 0.5 off each end)", "DRIVER_L", (None, 97.0),
                      "on arrival", "calipers",
                      "longer: pare the two end posts of the bay until it drops in"),
                Check("height over the fins and the cover", "DRIVER_H", (None, 38.5), "on arrival", "calipers",
                      "taller: it stands nearer the lid; check the lid seats before screwing it down"),
                Check("all terminals on one long face; a 0.5 A row on the case table", "", frozenset({"one face"}),
                      "on arrival", "look",
                      "terminals on two faces: the bay has one terminal lane; use the DFRobot"),
                Check("terminals facing you, fins down: the six signal terminals (ENA, DIR, PUL) are the left block, the "
                      "motor's four and the supply's two to their right", "", frozenset({"signal on the left"}),
                      "on arrival, before wiring", "read the case's legend",
                      "signal block on the right: the bay's saddles and cut lengths are laid for the other order (an "
                      "open item in the README); cross the signal and supply runs in front of the driver, keep the "
                      "motor's four in the middle, and say so on the wiring table")),
        verified="distributor page", note="Never set above the 1.0 A row."),
    Record(
        "navkey", "Electronics", "DuPPa I2C NavKey, hardware v1.2, with the 30 cm free-wire lead", "maker_pn",
        "DuPPa I2C NavKey v1.2 (datasheet v1.4)", maker="DuPPa", maker_pn="I2C NavKey v1.2",
        used_by=("NAVKEY_PCB", "NAV_HOLES", "NAV_BOARD", "NAVKEY_DIAL", "NAVKEY_CUT_D"),
        sources=(Source("DuPPa shop", "maker_shop", "DuPPa", "I2C NavKey", "https://www.duppa.net/shop/i2c-navkey/", "2026-11-18",
                        "14.00 EUR"),),
        sourcing="single_source",
        single_source_reason="One small maker (its Tindie page is the same seller); the firmware reads its registers and the "
                             "front-right tray is built round its 34 mm wheel and 34 x 34 holes.",
        single_source_replacement="Adafruit 6310 (ANO wheel on a seesaw board, Adafruit and Digi-Key / Mouser): NAV_BOARD = "
                                  "'ano6310' selects its hole pattern (30.48 x 35.56, to be read off Adafruit's fab "
                                  "print), a STEMMA QT 4-way lead "
                                  "replaces the PH 5-way, and a seesaw driver must be written in firmware.",
        checks=(Check("hardware v1.2 has a JST PH 5-way (v1.1 JST XH, other pin order)", "", frozenset({"v1.2"}),
                      "before ordering", "the listing",
                      "buy the part by another listing"),
                Check("board thickness (its four M2 x 6 reach their nuts through it)", "NAVKEY_PCB[2]", (1.44, 1.76),
                      "on arrival", "calipers",
                      "thicker: M2 x 8 in place of the four M2 x 6")),
        verified="datasheet"),

    # --- Power ---------------------------------------------------------------------------
    Record(
        "brick_24v", "Power", "Mean Well GST60A24-P1J, 24 V 60 W brick, LPS, 5.5 x 2.1 barrel plug", "maker_pn",
        "Mean Well GST60A24-P1J", maker="Mean Well", maker_pn="GST60A24-P1J",
        used_by=("BRICK_LEAD", "PLUG_24V_L", "PLUG_24V_D", "PLUG_24V_MOST"),
        sources=(master("GST60A24-P1J", "https://www.masterelectronics.com/en/mean-well/gst60a24p1j-48236335.html",
                        last_read="2026-11-18", price_seen="$19.40", stock_seen="1,009"),
                 bravo("GST60A24-P1J", "https://www.bravoelectro.com/gst60a24-p1j.html", last_read="2026-11-18",
                       price_seen="$19.40", notes="cart shown, no stock figure")),
        checks=(Check("lead diameter (its mouth saddle's tie grips 4.5 to 6.0)", "BRICK_LEAD[0]", (4.5, 6.0),
                      "on arrival", "calipers",
                      "thinner: a turn of tape under the tie; fatter: use a 3.6 mm tie"),
                Check("plug body length with its strain relief", "PLUG_24V_L", (None, 52.0), "on arrival", "calipers",
                      "longer: the plug still mates but its lead turns tighter than 4 x its diameter; leave the foot "
                      "hood off, or use the listed brick"),
                Check("plug overmold diameter", "PLUG_24V_D", (None, 16.0), "on arrival", "calipers",
                      "fatter: it does not enter the jack's pocket; use the listed brick"),
                Check("24 V, centre positive, LPS / Class 2", "", frozenset({"24 V centre positive"}), "before ordering", "the label",
                      "buy the part by another listing")),
        verified="datasheet"),
    Record(
        "mains_cord", "Power", "IEC C13 to NEMA 5-15P mains cord, 18 AWG, UL", "standard",
        "IEC 60320 C13 / NEMA 5-15P cord set, 18 AWG", maker="Qualtek", maker_pn="312007-01",
        sources=(digikey("", query="Qualtek 312007-01", last_read="search result", notes="Qualtek 2 m SJT; stock not read"),
                 bravo("C13 cord", notes="offered with the brick; part number not read")),
        verified="search result", note="The brick has a C14 inlet and comes without a cord."),
    Record(
        "dc_jack", "Power", "Panel DC jack Same Sky PJ-005A, 2.0 mm pin, 5/16-32 bushing, with nut and washer", "maker_pn",
        "Same Sky PJ-005A (rev 1.09 drawing)", maker="Same Sky", maker_pn="PJ-005A",
        equivalents=(Equivalent("Switchcraft 722A", "second maker; Digi-Key SC1049-ND, 0 in stock, due 08-Dec-2026"),),
        used_by=("DC_JACK_BUSH", "DC_JACK_FLANGE", "DC_JACK_BEHIND", "DC_JACK_NUT", "DC_JACK_WASHER", "DC_JACK_BODY_D",
                 "DC_JACK_Z"),
        sources=(digikey("CP-5-ND", "https://www.digikey.com/en/products/detail/same-sky-formerly-cui-devices/PJ-005A/165838",
                         last_read="2026-11-18", price_seen="$3.13", stock_seen="16,642"),
                 master("PJ-005A", "https://www.masterelectronics.com/en/same-sky%C2%AE/pj005a-52141852.html", notes="sold in 10s")),
        checks=(Check("behind the flange to the lug tips (the rear-right bay's clearance)", "DC_JACK_BEHIND[2]", (15.0, 16.0),
                      "on arrival", "calipers",
                      "longer lugs: bend each tip down 2 mm before soldering"),),
        verified="datasheet", note="Hold the lugs while tightening the nut."),
    Record(
        "estop", "Power", "Schneider XB5AS8445 E-stop, 40 mm red, turn to release, 1 NO + 1 NC", "maker_pn",
        "Schneider Electric XB5AS8445", maker="Schneider Electric", maker_pn="XB5AS8445",
        used_by=("ESTOP_BEHIND", "ESTOP_HEAD", "ESTOP_CUT_D", "ESTOP_KEY_W", "ESTOP_KEY_FLAT", "XB5_BEHIND",
                 "XB5_BEHIND_MAX", "XB5_BODY", "XB5_PANEL"),
        sources=(digikey("4008-XB5AS8445-ND", "https://www.digikey.com/en/products/detail/schneider-electric/XB5AS8445/16614258",
                         price_seen="$121.28", stock_seen="27", notes="earlier read"),
                 newark("66AH7634", last_read="search result"), mouser("996-XB5AS8445", last_read="search result")),
        checks=(Check("depth behind the panel's rear face, contact blocks on", "XB5_BEHIND", (None, 55.0), "on arrival",
                      "calipers",
                      "deeper (a second contact row is 66.6): it does not fit the bay; use one row of blocks"),),
        verified="datasheet"),
    Record(
        "estop_legend", "Power", "Schneider ZBY9101 yellow 60 mm legend", "maker_pn", "Schneider Electric ZBY9101",
        maker="Schneider Electric", maker_pn="ZBY9101",
        used_by=("ESTOP_LEGEND_D", "ESTOP_LEGEND_T", "ESTOP_LEGEND_T_RANGE", "ESTOP_LEGEND_BORE", "ESTOP_LEGEND_BORE_RANGE"),
        sources=(digikey("4008-ZBY9101-ND", stock_seen="2", notes="earlier read"),
                 Source("Galco", "authorised_distributor", "Galco", "ZBY9101", "", "search result"),
                 amazon("B0018L8IYU")),
        checks=(Check("thickness (the E-stop clamps it with the 3 mm wall, 6 in all at the most)", "ESTOP_LEGEND_T", (0.5, 3.0),
                      "on arrival", "calipers",
                      "thicker: the E-stop's nut has no thread left; leave the legend off and print the disc in yellow at 1 mm"),
                Check("bore (it hangs on the E-stop's thread under the collar)", "ESTOP_LEGEND_BORE", (22.0, 26.0), "on arrival",
                      "calipers",
                      "smaller: ream it to 22.5; larger: it still hangs under the collar, centre it by eye")),
        verified="distributor page", note="Fallback: print the disc in yellow."),
    Record(
        "reset_button", "Power", "Schneider XB5AA61 blue push button, 1 NO (RESET)", "maker_pn", "Schneider Electric XB5AA61",
        maker="Schneider Electric", maker_pn="XB5AA61", used_by=("RESET_BEHIND", "RESET_CUT_D", "RESET_HEAD_H", "XB5_BEZEL_D", "XB5_BEHIND", "XB5_BEHIND_MAX"),
        sources=(digikey("4008-XB5AA61-ND", "https://www.digikey.com/en/products/detail/schneider-electric/XB5AA61/16612475",
                         stock_seen="10", notes="earlier read"),
                 mouser("996-XB5AA61", last_read="search result", stock_seen="9"), amazon("B0028YBMYE")),
        checks=(Check("depth behind the panel's rear face, contact block on", "XB5_BEHIND", (None, 55.0), "on arrival",
                      "calipers",
                      "deeper: it does not fit the bay; use one contact block"),
                Check("bezel diameter on the panel (Schneider's sheet: 28.5)", "XB5_BEZEL_D", (27.5, None), "on arrival",
                      "calipers",
                      "smaller: the hole's flat roof corners show; print a trim ring like the NavKey's")),
        verified="datasheet"),
    Record(
        "rocker", "Power", "E-Switch RA1113112R rocker switch (power)", "maker_pn", "E-Switch RA1113112R",
        maker="E-Switch", maker_pn="RA1113112R",
        equivalents=(Equivalent("Wurth 471001264143", "same cut-out"),), used_by=("ROCKER_CUT", "ROCKER_BODY", "ROCKER_BEZEL"),
        sources=(digikey("EG5619-ND", "https://www.digikey.com/en/products/detail/e-switch/RA1113112R/3778055",
                         stock_seen="8,252", notes="proposer's read"),
                 mouser("", "RA1113112R", last_read="search result"),
                 newark("", last_read="search result")),
        checks=(Check("snap-in cut-out width", "ROCKER_CUT[0]", (19.2, 19.6), "before ordering", "the maker's drawing",
                      "buy the part by another listing"),
                Check("snap-in cut-out height, the maker's 13.0 or more", "ROCKER_CUT[1]", (13.0, None), "before ordering",
                      "the maker's drawing",
                      "buy the part by another listing")),
        verified="datasheet", note="4.8 mm tabs."),
    Record(
        "relay_k1", "Power", "Finder 38.52.7.024.0050 relay (K1)", "maker_pn", "Finder 38.52.7.024.0050", maker="Finder",
        maker_pn="38.52.7.024.0050", used_by=("K1_SIZE",),
        sources=(digikey("2066-38.52.7.024.0050-ND", "https://www.digikey.com/en/products/detail/finder-relays-inc/38-52-7-024-0050/10055815",
                         stock_seen="802", notes="earlier read"),
                 newark("08X7079", notes="page not read; Farnell stock in snippets")),
        verified="distributor page"),
    Record(
        "din_rail", "Power", "TS35 x 7.5 slotted DIN rail, 45 mm", "standard", "IEC / EN 60715 TH 35-7.5, slotted, 1 mm steel",
        qty_buy="cut 45 mm from a 1 m length", used_by=("DIN_RAIL", "DIN_RAIL_SCREW_X", "DIN_RAIL_SLOT"),
        sources=(Source("AutomationDirect", "named_shop", "AutomationDirect", "DN-R35S-150-4",
                        "https://www.automationdirect.com/pn/DN-R35S-150-4", price_seen="$8.00 for 4 x 1 m", notes="proposer's read"),
                 amazon("B019Q7153S", "not opened")),
        checks=(Check("slots 6.3 x 18 on a 25 mm pitch, else drill two holes 25 apart", "DIN_RAIL_SLOT[2]", frozenset({25.0}),
                      "on arrival", "calipers",
                      "another pitch: drill two 3.4 mm holes 25 apart in the rail's web"),),
        verified="distributor page"),
    Record(
        "fuse_terminal", "Power", "Fuse terminal 5 x 20 for DIN rail, Phoenix UT 4-HESI (5X20), not LED", "maker_pn",
        "Phoenix Contact 3046032", maker="Phoenix Contact", maker_pn="3046032", used_by=("F1_SIZE",),
        sources=(master("3046032", "https://www.masterelectronics.com/en/phoenix-contact/3046032-12158201.html",
                        last_read="2026-11-18", price_seen="$6.14", stock_seen="25"),
                 digikey("277-2034-ND", "https://www.digikey.com/en/products/detail/phoenix-contact/3046032/2051197",
                         last_read="2026-11-18", stock_seen="0, 50 due 19-Nov-2026")),
        not_this=("UT 4-HESI LED variants",), verified="distributor page"),
    Record(
        "fuse_f1", "Power", "Fuse 5 x 20 mm T3.15A 250 V (F1)", "standard", "IEC 60127-2/3 time-lag T3.15A",
        maker="Littelfuse", maker_pn="02183.15MXP",
        sources=(digikey("F1754-ND", notes="earlier read"), amazon("B07X2K4NTQ", "BOJACK")),
        checks=(Check("end cap reads T, not F", "", frozenset({"T"}), "on arrival, before wiring", "read the cap",
                      "a fast (F) fuse blows on the driver's inrush: get the T"),),
        verified="distributor page"),
    Record(
        "fuse_f2", "Power", "Fuse 5 x 20 mm T2A 250 V (F2)", "standard", "IEC 60127-2/3 time-lag T2A",
        maker="Littelfuse", maker_pn="0218002.MXP",
        sources=(digikey("F1746-ND", notes="earlier read"), amazon("B07X3GFV8K", "BOJACK")),
        checks=(Check("end cap reads T, not F", "", frozenset({"T"}), "on arrival, before wiring", "read the cap",
                      "a fast (F) fuse blows on the DC-DCs' inrush: get the T"),),
        verified="distributor page"),
    Record(
        "r_inrush", "Power", "Resistor 2.2 ohm 3 W wirewound, non-flammable (inrush)", "maker_pn", "Vishay AC03000002208JAC00",
        maker="Vishay", maker_pn="AC03000002208JAC00",
        equivalents=(Equivalent("Vishay Dale RS02B2R200FE12", "another wirewound body"),), used_by=("R_INRUSH",),
        sources=(digikey("749-AC03000002208JAC00CT-ND", stock_seen="1,794", notes="proposer's read"),
                 newark("24R5503", notes="listed; stock not read")),
        checks=(Check("body length", "R_INRUSH[0]", (None, 16.0), "on arrival, before wiring", "calipers",
                      "longer: it does not lie between its two saddles; use the listed part"),
                Check("body diameter", "R_INRUSH[1]", (None, 6.0), "on arrival, before wiring", "calipers",
                      "fatter: it stands off its saddles; use the listed part")),
        verified="datasheet"),
    Record(
        "r_2k2", "Power", "Resistor 2.2 kohm 0.6 W metal film", "maker_pn", "Vishay MRS25000C2201FCT00", maker="Vishay",
        maker_pn="MRS25000C2201FCT00", equivalents=(Equivalent("TE LR1F2K2", "another maker"),),
        sources=(digikey("BC4060CT-ND", notes="proposer's read"),
                 mouser("594-MRS25000C2201FCT", "MRS25000C2201FCT00", last_read="2026-11-20", price_seen="$0.25",
                        stock_seen="24,917", notes="minimum 1"),
                 amazon("B0CZJS93CG")),
        verified="distributor page"),
    Record(
        "dcdc_5v", "Power", "DC-DC 24 to 5 V isolated regulated, 3 W SIP8", "maker_pn", "Mean Well SPBW03F-05",
        maker="Mean Well", maker_pn="SPBW03F-05",
        equivalents=(Equivalent("Traco TMR 3-2411", "same SIP8 pin-out"),
                     Equivalent("RECOM RS3-2405S", "only after the bench check")),
        used_by=("DCDC_5V", "DCDC_PIN_ROW", "DCDC_PIN_L", "DCDC_PINS"),
        sources=(digikey("1866-4802-ND", "https://www.digikey.com/en/products/result?keywords=SPBW03F-05",
                         last_read="2026-11-18", price_seen="$8.25", stock_seen="2,703"),
                 bravo("SPBW03F-05", "https://www.bravoelectro.com/spbw03f-05.html", price_seen="$9.73", notes="proposer's read")),
        checks=(Check("body length", "DCDC_5V[0]", (21.3, 22.3), "on arrival", "calipers",
                      "use one of the three listed makers' parts: the carrier's fences are cut for this body"),
                Check("body thickness", "DCDC_5V[1]", (None, 9.7), "on arrival", "calipers",
                      "use one of the three listed makers' parts"),
                Check("body height", "DCDC_5V[2]", (None, 11.6), "on arrival", "calipers",
                      "use one of the three listed makers' parts"),
                Check("pin row from the marked face", "DCDC_PIN_ROW", (3.2, 3.5), "on arrival", "calipers",
                      "use one of the three listed makers' parts: the pins would miss their leads' lane"),
                Check("output on the bench", "", (4.75, 5.25), "on arrival, before wiring", "meter at 24 V in",
                      "the line driver is at risk: do not wire it in; return it")),
        verified="datasheet"),
    Record(
        "dcdc_12v", "Power", "DC-DC 24 to 12 V isolated, 3 W SIP8", "maker_pn", "Mean Well SPBW03F-12", maker="Mean Well",
        maker_pn="SPBW03F-12",
        equivalents=(Equivalent("Traco TMR 3-2412", "same SIP8 pin-out"), Equivalent("RECOM RS3-2412S", "same SIP8 pin-out")),
        used_by=("DCDC_12V", "DCDC_PIN_ROW", "DCDC_PIN_L", "DCDC_PINS"),
        sources=(digikey("1866-4803-ND", stock_seen="3,959", price_seen="$8.25", notes="proposer's read"),
                 bravo("SPBW03F-12", "https://www.bravoelectro.com/spbw03f-12.html", price_seen="$9.73")),
        checks=(Check("body length", "DCDC_12V[0]", (21.3, 22.3), "on arrival", "calipers",
                      "use one of the three listed makers' parts: the carrier's fences are cut for this body"),
                Check("body thickness", "DCDC_12V[1]", (None, 9.7), "on arrival", "calipers",
                      "use one of the three listed makers' parts"),
                Check("body height", "DCDC_12V[2]", (None, 11.6), "on arrival", "calipers",
                      "use one of the three listed makers' parts"),
                Check("pin row from the marked face", "DCDC_PIN_ROW", (3.2, 3.5), "on arrival", "calipers",
                      "use one of the three listed makers' parts: the pins would miss their leads' lane")),
        verified="datasheet"),
    Record(
        "wago_221_413", "Power", "WAGO 221-413 lever connector", "maker_pn", "WAGO 221-413", maker="WAGO", maker_pn="221-413",
        used_by=("WAGO_221", "WAGO_221_MOST", "WAGO_LEVER", "WAGO_LEVER_MOST"),
        checks=(Check("width across the three entries (WAGO's sheets give 18.7 and 18.8)", "WAGO_221[0]", (18.7, 18.8),
                      "on arrival", "calipers",
                      "a copy of another size does not stand in the holder: use genuine WAGO 221-413"),
                Check("an open lever stands this far out of its face", "WAGO_LEVER", (None, 13.5), "on arrival", "calipers",
                      "further: lift the holder out on its two screws to open that lever")),
        sources=(digikey("2946-221-413-ND", stock_seen="430,038", notes="proposer's read"),
                 Source("Del City", "named_shop", "Del City", "907061", "", "search result"), amazon("B0719LG1TF")),
        not_this=("221-413 copies (sizes differ)",), verified="datasheet", note="Genuine WAGO."),

    # --- Host link -----------------------------------------------------------------------
    Record(
        "ctrl_adapter", "Host link", "Adafruit 5335 CP2102N Friend, USB-C (CTRL)", "maker_pn", "Adafruit product 5335",
        maker="Adafruit", maker_pn="5335",
        used_by=("CTRL_ADAPTER", "CTRL_HOLES", "USB_C_AXIS_ABOVE_PCB", "USB_C_SOCKET", "USB_C_MOUTH", "USB_C_OPEN", "HOST_AXIS_BAND"),
        sources=(adafruit("5335", price_seen="$5.95", notes="deciding agent's read"),
                 digikey("1528-5335-ND", stock_seen="1,466", notes="deciding agent's read")),
        checks=(Check("board thickness (the board lies component face down on two rails, so this only moves its bare "
                      "face)", "CTRL_ADAPTER[2]", (1.44, 1.76), "on arrival", "calipers",
                      "it will not slide into its grooves: pare the grooves' upper lips"),
                Check("the USB-C shell's middle over the component face", "USB_C_AXIS_ABOVE_PCB", (1.43, 2.03), "on arrival",
                      "calipers: half the shell's height from the board",
                      "the plug meets the window's edge: file that edge of the usb_plate's window"),
                Check("the shell's mouth past the board's edge", "USB_C_MOUTH[0]", (0.74, 1.04), "on arrival", "calipers",
                      "shorter: the socket stands further behind its window and the plug still mates; longer: pare the "
                      "bar behind the board by the difference"),
                Check("nothing on the component face within 0.7 mm of either long edge (the rails lie there)", "",
                      frozenset({"clear"}), "on arrival", "look",
                      "a part there: nick the rail under it with a knife")),
        verified="distributor page"),
    Record(
        "prop_plug", "Host link", "Parallax Prop Plug 32201 Rev E (Micro-B) (PROG)", "maker_pn", "Parallax 32201",
        maker="Parallax", maker_pn="32201",
        used_by=("PROP_PLUG", "PROP_PLUG_PCB_T", "PROP_PLUG_OVER_ALL", "MICROB_AXIS_ABOVE_PCB", "MICROB_SOCKET", "MICROB_MOUTH",
                 "PROP_HEADER", "USB_MICROB_OPEN", "HOST_AXIS_BAND"),
        sources=(digikey("32201-ND", "https://www.digikey.com/en/products/detail/parallax-inc/32201/1774508",
                         last_read="2026-11-18", price_seen="$21.58", stock_seen="41"),
                 Source("Parallax shop", "maker_shop", "Parallax", "32201", "https://www.parallax.com/", price_seen="$18.95",
                        notes="first search"),
                 mouser("619-32201")),
        checks=(Check("board thickness", "PROP_PLUG_PCB_T[0]", (0.8, 1.6), "on arrival", "calipers",
                      "thicker: pare the grooves' upper lips until the board slides in"),
                Check("height over all, board and connectors", "PROP_PLUG_OVER_ALL[0]", (3.5, 5.0), "on arrival", "calipers",
                      "taller: pare the pocket's floor under the connectors"),
                Check("the Micro-B shell's middle over the component face", "MICROB_AXIS_ABOVE_PCB", (0.95, 1.55), "on arrival",
                      "calipers: half the shell's height from the board",
                      "the plug meets the window's edge: file that edge of the usb_plate's window"),
                Check("the shell's mouth past the board's edge", "MICROB_MOUTH[0]", (0.7, 1.6), "on arrival", "calipers",
                      "longer: pare the bar behind the board by the difference"),
                Check("nothing on the component face within 0.7 mm of either long edge (the rails lie there)", "",
                      frozenset({"clear"}), "on arrival", "look",
                      "a part there: nick the rail under it with a knife"),
                Check("Rev E, Micro-B; read the 4-way pin order and mark G", "", frozenset({"Rev E"}), "on arrival, before wiring",
                      "look",
                      "an older revision (Mini-B) does not fit the window: get Rev E")),
        verified="distributor page"),
    Record(
        "jumper_ribbon", "Host link", "Male/male jumper ribbon, 2.54 mm, 28 AWG, 300 mm (W12d: 4 ways)", "maker_pn", "Adafruit 1955",
        maker="Adafruit", maker_pn="1955",
        sources=(adafruit("1955", price_seen="$3.95", notes="deciding agent's read"),
                 digikey("", query="Adafruit 1955", notes="named by Adafruit; order number not confirmed")),
        verified="distributor page", note="Any 2.54 mm M/M jumper ribbon 200 mm or longer will do."),
    Record(
        "usb_c_cable", "Host link", "USB A to USB-C data cable (CTRL)", "standard", "USB 2.0 A to C data cable",
        maker="Adafruit", maker_pn="4474",
        sources=(adafruit("4474", last_read="search result", price_seen="$4.95"), amazon("", "generic USB-C data cable")),
        checks=(Check("plug body width", "USB_C_OPEN[0]", (None, 15.0), "before ordering", "the listing or calipers",
                      "buy the part by another listing"),
                Check("plug body thickness", "USB_C_OPEN[1]", (None, 9.0), "before ordering", "the listing or calipers",
                      "buy the part by another listing")),
        verified="search result"),
    Record(
        "usb_microb_cable", "Host link", "USB A to Micro-B data cable, not charge-only (PROG)", "standard",
        "USB 2.0 A to Micro-B data cable", maker="Adafruit", maker_pn="592",
        sources=(adafruit("592", last_read="search result", price_seen="$2.95", stock_seen="shown both ways"),
                 amazon("", "generic Micro-B data cable")),
        checks=(Check("plug body width", "USB_MICROB_PLUG[0]", (None, 10.6), "before ordering", "the listing or calipers",
                      "buy the part by another listing"),
                Check("plug body thickness", "USB_MICROB_PLUG[1]", (None, 8.5), "before ordering", "the listing or calipers",
                      "buy the part by another listing")),
        not_this=("charge-only Micro-B cable",), verified="search result"),

    # --- Wiring --------------------------------------------------------------------------
    Record(
        "shielded_6x28", "Wiring", "Shielded cable 6 x 28 AWG foil + drain, 3.25 mm (the force cable)", "maker_pn",
        "Alpha Wire 78106 (EcoCable Mini)", maker="Alpha Wire", maker_pn="78106 SL199", qty_buy="by the foot (10 ft)",
        used_by=("SIGNAL_CABLE_D", "SIGNAL_CABLE_BEND"),
        sources=(digikey("78106 SL199", "https://www.digikey.com/en/products/detail/alpha-wire/78106-SL199/4989270",
                         last_read="2026-11-18", stock_seen="4,842 ft"),
                 Source("OnlineComponents", "authorised_distributor", "Master Electronics", "78106-SL199",
                        "https://www.onlinecomponents.com/en/productdetail/alpha-wire/78106sl199-48253956.html", "2026-11-18",
                        stock_seen="190 ft", notes="minimum 5 ft; marked discontinued there")),
        checks=(Check("outside diameter", "SIGNAL_CABLE_D", (None, 3.5), "before ordering",
                      "a substitute: 5 or more cores 28-26 AWG, overall shield with drain",
                      "buy the part by another listing"),),
        verified="datasheet"),
    Record(
        "wire_26awg", "Wiring", "Hook-up wire UL1007 26 AWG 7/34 stranded, six colours", "standard", "UL style 1007 26 AWG",
        maker="Remington Industries", maker_pn="26UL1007STRKIT", used_by=("HOOKUP_D",),
        sources=(Source("Remington Industries", "maker_shop", "Remington Industries", "26UL1007STRKIT",
                        "https://www.remingtonindustries.com/hook-up-wire/electronics/ul1007-300-volt/", "search result",
                        notes="the wire maker's own shop (its UL1007 range seen 2026-11-20; the kit's page not opened)"),
                 digikey("A3049B-100-ND", notes="Alpha Wire 3049 spools")),
        checks=(Check("insulation diameter", "HOOKUP_D[0.14]", (None, 1.30), "before ordering", "the datasheet",
                      "buy the part by another listing"),),
        not_this=("silicone wire",), verified="datasheet"),
    Record(
        "wire_22awg", "Wiring", "Hook-up wire UL1007 22 AWG stranded, red and black", "standard", "UL style 1007 22 AWG",
        maker="Remington Industries", maker_pn="22UL1007STRKIT", used_by=("HOOKUP_D",),
        sources=(Source("Remington Industries", "maker_shop", "Remington Industries", "22UL1007STRKIT",
                        "https://www.remingtonindustries.com/hook-up-wire/electronics/ul1007-300-volt/", "search result",
                        notes="the wire maker's own shop (its UL1007 range seen 2026-11-20; the kit's page not opened)"),
                 digikey("", query="Alpha Wire 3051", notes="Alpha Wire 3051 spools")),
        verified="datasheet"),
    Record(
        "wire_18awg", "Wiring", "Hook-up wire UL1007 18 AWG stranded, red, black, green", "standard", "UL style 1007 18 AWG",
        maker="Remington Industries", maker_pn="18UL1007STRKIT", used_by=("HOOKUP_D",),
        sources=(Source("Remington Industries", "maker_shop", "Remington Industries", "18UL1007STRKIT",
                        "https://www.remingtonindustries.com/hook-up-wire/electronics/ul1007-300-volt/", "search result",
                        notes="the wire maker's own shop (its UL1007 range seen 2026-11-20; the kit's page not opened)"),
                 digikey("", query="Alpha Wire 3055", notes="Alpha Wire 3055 spools"), amazon("", "SCHDRA 18 AWG kit")),
        verified="datasheet", note="Green-yellow is not required."),
    Record(
        "microfit_4", "Wiring", "Molex Micro-Fit 3.0 receptacle housing, 2 x 2, 43025-0400", "maker_pn", "Molex 43025-0400",
        maker="Molex", maker_pn="43025-0400",
        sources=(digikey("WM1784-ND", notes="earlier read"), mouser("", "43025-0400", notes="snapshot stock")),
        verified="distributor page", note="Edge field connectors."),
    Record(
        "microfit_6", "Wiring", "Molex Micro-Fit 3.0 receptacle housing, 2 x 3, 43025-0600", "maker_pn", "Molex 43025-0600",
        maker="Molex", maker_pn="43025-0600",
        sources=(digikey("WM1785-ND", notes="earlier read"), mouser("", "43025-0600", notes="snapshot stock")),
        verified="distributor page", note="Edge field connectors, the J4 lead among them."),
    Record(
        "microfit_10", "Wiring", "Molex Micro-Fit 3.0 receptacle housing, 2 x 5, 43025-1000", "maker_pn", "Molex 43025-1000",
        maker="Molex", maker_pn="43025-1000",
        sources=(digikey("WM1787-ND", notes="earlier read"), mouser("", "43025-1000", notes="snapshot stock")),
        verified="distributor page"),
    Record(
        "microfit_1x3", "Wiring", "Molex Micro-Fit 3.0 receptacle housing, 1 x 3, 43645-0300", "maker_pn", "Molex 43645-0300",
        maker="Molex", maker_pn="43645-0300",
        sources=(digikey("WM1846-ND", notes="earlier read"), mouser("", "43645-0300", notes="snapshot stock")),
        verified="distributor page"),
    Record(
        "microfit_1x5", "Wiring", "Molex Micro-Fit 3.0 receptacle housing, 1 x 5, 43645-0500", "maker_pn", "Molex 43645-0500",
        maker="Molex", maker_pn="43645-0500",
        sources=(digikey("WM1848-ND", notes="earlier read"), mouser("", "43645-0500", notes="snapshot stock")),
        verified="distributor page"),
    Record(
        "microfit_female", "Wiring", "Molex Micro-Fit 3.0 female crimp terminal, 26-30 AWG", "maker_pn", "Molex 43030-0010",
        maker="Molex", maker_pn="43030-0010", qty_buy="buy 100",
        sources=(digikey("WM1838-ND", notes="earlier read"), mouser("538-43030-0010", notes="snapshot")),
        not_this=("43030-0001 / 43030-0007 (20-24 AWG)",), verified="distributor page"),
    Record(
        "sl_housing", "Wiring", "Molex SL housing 50-57-9402 (DS2 Addon J2)", "maker_pn", "Molex 50-57-9402", maker="Molex",
        maker_pn="50-57-9402",
        sources=(digikey("WM2900-ND", notes="earlier read"),
                 findchips("Mouser", "authorised_distributor", "Mouser", "538-50-57-9402", "https://www.mouser.com/c/?q=50-57-9402",
                           "156,666"),
                 findchips("Newark", "authorised_distributor", "Avnet", "59M5717", "https://www.newark.com/", "59,305")),
        verified="distributor page"),
    Record(
        "sl_contact", "Wiring", "Molex SL crimp contact 16-02-0103 (DS2 Addon J2)", "maker_pn", "Molex 16-02-0103", maker="Molex",
        maker_pn="16-02-0103", qty_buy="buy 10",
        sources=(digikey("WM2512-ND", notes="earlier read"),
                 findchips("Mouser", "authorised_distributor", "Mouser", "538-16-02-0103", "https://www.mouser.com/c/?q=16-02-0103",
                           "166,607"),
                 findchips("Newark", "authorised_distributor", "Avnet", "01AM6649", "https://www.newark.com/", "38,968")),
        verified="distributor page"),
    Record(
        "jst_phr5", "Wiring", "JST PH 5-way housing PHR-5 (NavKey end of W9)", "maker_pn", "JST PHR-5", maker="JST",
        maker_pn="PHR-5",
        sources=(digikey("455-1163-ND", "https://www.digikey.com/en/products/detail/jst-sales-america-inc/PHR-5/608605",
                         notes="deciding agent's read"),
                 findchips("Newark", "authorised_distributor", "Avnet", "92K8051", "https://www.newark.com/", "389,169"),
                 findchips("Mouser", "authorised_distributor", "Mouser", "306-PHR-5PP", "https://www.mouser.com/c/?q=PHR-5", "90,161")),
        verified="distributor page"),
    Record(
        "jst_sph", "Wiring", "JST PH crimp contact SPH-002T-P0.5S", "maker_pn", "JST SPH-002T-P0.5S", maker="JST",
        maker_pn="SPH-002T-P0.5S", qty_buy="buy 10",
        sources=(digikey("", query="SPH-002T-P0.5S", last_read="search result"),
                 findchips("Newark", "authorised_distributor", "Avnet", "06R6484", "https://www.newark.com/", "7,217,785"),
                 findchips("Mouser", "authorised_distributor", "Mouser", "306-SPH-002T-P0.5S", "https://www.mouser.com/c/?q=SPH-002T-P0.5S",
                           "1,400,261")),
        verified="search result"),
    Record(
        "dupont_1x3", "Wiring", "2.54 mm crimp housing 1 x 3", "maker_pn", "Harwin M20-1060300", maker="Harwin",
        maker_pn="M20-1060300", sources=(digikey("952-2228-ND"), mouser("855-M20-1060300", "M20-1060300", last_read="2026-11-20", price_seen="$0.15",
                                                            stock_seen="24,453", notes="minimum 1")),
        verified="distributor page", note="Do not mix a kit's contacts with Harwin housings."),
    Record(
        "dupont_1x4", "Wiring", "2.54 mm crimp housing 1 x 4", "maker_pn", "Harwin M20-1060400", maker="Harwin",
        maker_pn="M20-1060400", sources=(digikey("952-2229-ND"), mouser("855-M20-1060400", "M20-1060400", last_read="2026-11-20", price_seen="$0.22",
                                                            stock_seen="12,619", notes="minimum 1")),
        verified="distributor page", note="Do not mix a kit's contacts with Harwin housings."),
    Record(
        "dupont_1x5", "Wiring", "2.54 mm crimp housing 1 x 5", "maker_pn", "Harwin M20-1060500", maker="Harwin",
        maker_pn="M20-1060500", equivalents=(Equivalent("Amphenol 65039-032LF", "5-way"),),
        sources=(digikey("952-2230-ND"), mouser("855-M20-1060500", "M20-1060500", last_read="2026-11-20", price_seen="$0.24",
                                                            stock_seen="3,955", notes="minimum 1")),
        verified="distributor page", note="Do not mix a kit's contacts with Harwin housings."),
    Record(
        "dupont_contact", "Wiring", "2.54 mm crimp contact, female", "maker_pn", "Harwin M20-1160042", maker="Harwin",
        maker_pn="M20-1160042", qty_buy="buy 25",
        sources=(digikey("952-M20-1160042CT-ND"),
                 mouser("855-M20-1160042", "M20-1160042", last_read="2026-11-20", price_seen="$0.10", stock_seen="358,326",
                        notes="minimum 1")),
        verified="distributor page", note="Sleeve 28 AWG cores."),
    Record(
        "quick_connect", "Wiring", "Quick-connect receptacle 0.187 x 0.032 in, fully insulated, 22-18 AWG, red", "maker_pn",
        "TE 2-520193-2", maker="TE Connectivity", maker_pn="2-520193-2",
        sources=(digikey("A27806CT-ND", notes="earlier read"),
                 findchips("Newark", "authorised_distributor", "Avnet", "27X7155", "https://www.newark.com/", "13,500",
                           "minimum not seen; Mouser's 571-25201932-CT cut strip is 100 minimum"),
                 amazon("", "NSI IF22-187-3N")),
        not_this=("0.020 in tab quick-connect",), verified="distributor page"),
    Record(
        "butt_splice", "Wiring", "Butt splice 22-16 AWG, red", "maker_pn", "TE 320559", maker="TE Connectivity", maker_pn="320559",
        sources=(digikey("A1069-ND", notes="deciding agent's read"),
                 mouser("571-320559", "320559", last_read="2026-11-20", price_seen="$1.31", stock_seen="76,411", notes="minimum 1"),
                 amazon("B07YGD9C9R", "3M vinyl butt connector 22-18 AWG")),
        verified="distributor page"),
    Record(
        "ferrule_014", "Wiring", "Ferrule DIN 46228-4, 0.14 mm2", "maker_pn", "Phoenix 3203011", maker="Phoenix Contact",
        maker_pn="3203011", sources=(digikey("", query="3203011", notes="earlier read"), mouser("", "3203011", notes="snapshot")),
        verified="distributor page", note="Pull-test every 0.14."),
    Record(
        "ferrule_034", "Wiring", "Ferrule DIN 46228-4, 0.34 mm2", "maker_pn", "Phoenix 3203066", maker="Phoenix Contact",
        maker_pn="3203066", sources=(digikey("", query="3203066", notes="earlier read"), mouser("", "3203066", notes="snapshot")),
        verified="distributor page"),
    Record(
        "ferrule_075", "Wiring", "Ferrule DIN 46228-4, 0.75 mm2", "maker_pn", "Phoenix 3200519", maker="Phoenix Contact",
        maker_pn="3200519", sources=(digikey("", query="3200519", notes="earlier read"), mouser("", "3200519", notes="snapshot")),
        verified="distributor page"),
    Record(
        "ferrule_100", "Wiring", "Ferrule DIN 46228-4, 1.0 mm2 (18 AWG if needed)", "maker_pn", "Phoenix 3200030",
        maker="Phoenix Contact", maker_pn="3200030",
        sources=(digikey("", query="3200030", notes="earlier read"), mouser("", "3200030", notes="snapshot")),
        verified="distributor page"),
    Record(
        "heat_shrink_kit", "Wiring", "Heat-shrink 2:1 polyolefin assortment 1.5-6.5 mm", "standard", "UL 224 polyolefin 2:1",
        sources=(Source("SparkFun", "named_shop", "SparkFun", "PRT-09353", "https://www.sparkfun.com/"),
                 amazon("", "polyolefin 2:1 assortment")),
        verified="distributor page"),
    Record(
        "heat_shrink_white", "Wiring", "Heat-shrink 2:1 polyolefin, white, 3/16 in (labels)", "standard",
        "SAE AMS-DTL-23053/5 class 1 polyolefin 2:1, 3/16 in, white", maker="3M", maker_pn="FP-301-3/16-WHITE", qty_buy="1 ft",
        equivalents=(Equivalent("Alpha Wire F2213/16 WH103", "another maker"), Equivalent("TE RNF-100-3/16-WH", "another maker")),
        sources=(digikey("", query="3M FP-301 3/16 white", last_read="2026-11-18", stock_seen="1,047 ft", notes="3M FP-301 by the foot"),
                 findchips("Master Electronics", "authorised_distributor", "Master Electronics", "F2213/16-WH103",
                           "https://www.onlinecomponents.com/", "596", "Alpha Wire FIT 221 3/16 white, sold as onlinecomponents.com")),
        verified="distributor page"),
    Record(
        "ring_terminal", "Wiring", "Ring terminal #10 / M5, 22-18 AWG, red", "maker_pn", "Panduit PV18-10R", maker="Panduit",
        maker_pn="PV18-10R",
        sources=(digikey("298-10080-ND", notes="deciding agent's read"),
                 mouser("644-PV18-10R-CY", "PV18-10R-CY", last_read="2026-11-20", price_seen="$0.79", stock_seen="8,699",
                        notes="minimum 1; -CY is the packaging suffix"),
                 amazon("B07YCQJ4MS", "3M ring terminal #10")),
        verified="distributor page"),
    Record(
        "tie_100", "Wiring", "Cable tie nylon 6.6, 100 x 2.5 mm", "maker_pn", "Panduit PLT1M-C0", maker="Panduit",
        maker_pn="PLT1M-C0", used_by=("TIE_TUNNEL", "TIE_BRIDGE"),
        sources=(digikey("298-1040-ND", notes="deciding agent's read"),
                 mouser("644-PLT1M-C0", "PLT1M-C0", last_read="2026-11-20", price_seen="$0.267 each", stock_seen="79,800",
                        notes="sold by the bag of 100"),
                 amazon("", "GTSE 4 in x 2.5 mm pack")),
        verified="distributor page"),
    Record(
        "tie_290", "Wiring", "Cable tie nylon 6.6, 290 x 3.6 mm", "maker_pn", "Panduit PLT3I-C0", maker="Panduit",
        maker_pn="PLT3I-C0", used_by=("TIE_TUNNEL",),
        sources=(digikey("298-1052-ND", notes="deciding agent's read"),
                 mouser("644-PLT3I-C0", "PLT3I-C0", last_read="2026-11-20", stock_seen="24,200", notes="sold by the bag of 100"),
                 amazon("", "GTSE 12 in x 3.6 mm pack")),
        checks=(Check("tie width 3.5-3.7 mm: the arches' tunnel takes the widest", "TIE_TUNNEL[0]", (3.7, None), "before ordering",
                      "the listing",
                      "buy the part by another listing"),),
        verified="distributor page"),
    Record(
        "conformal_coating", "Wiring", "Acrylic conformal coating, brush, 55 ml", "maker_pn", "MG Chemicals 419D-55ML",
        maker="MG Chemicals", maker_pn="419D-55ML",
        sources=(digikey("473-1388-ND", notes="earlier read"),
                 findchips("Mouser", "authorised_distributor", "Mouser", "590-419D-55ML", "https://www.mouser.com/c/?q=419D-55ML", "127"),
                 amazon("B0FJX5LPR7", "MG Chemicals 419D-55ML")),
        verified="distributor page"),

    # --- Fasteners -----------------------------------------------------------------------
    _iso_screw("m2x6", "M2", 6, "", Source("Zoro", "named_shop", "Grainger", "G2851274",
                                           "https://www.zoro.com/zoro-select-m2-040-socket-head-cap-screw-black-oxide-"
                                           "steel-6-mm-length-100-pk-m070000200006/i/G2851274",
                                           "search result", notes="Zoro Select M07000.020.0006, DIN 912 black oxide, 100 pk")),
    _iso_screw("m2x16", "M2", 16, "", Source("Zoro", "named_shop", "Grainger", "G9485113",
                                             "https://www.zoro.com/zoro-select-m2-040-socket-head-cap-screw-socket-"
                                             "black-oxide-steel-16-mm-length-100-pk-m070000200016/i/G9485113",
                                             "search result", "$4.99 per 100",
                                             notes="Zoro Select M07000.020.0016, DIN 912 class 12.9 black oxide")),
    _iso_screw("m3x6", "M3", 6, "BSH3X6", m3_kit()),
    _iso_screw("m3x8", "M3", 8, "BSH3X8", m3_kit()),
    _iso_screw("m3x10", "M3", 10, "BSH3X10", m3_kit()),
    _iso_screw("m3x12", "M3", 12, "BSH3X12", m3_kit(),
               checks=(Check("rail counterbore under 4.0 deep: use M3 x 14 on the rail", "RAIL_CBORE[1]", (4.0, None),
                             "on arrival", "depth gauge on the rail",
                             "shallower: use M3 x 14 on the rail"),)),
    _iso_screw("m3x16", "M3", 16, "BSH3X16", m3_kit()),
    _iso_screw("m3x25", "M3", 25, "BSH3X25", amazon("B074SX7B94", "HH Fasteners")),
    _iso_screw("m3x45", "M3", 45, "BSH3X45", amazon("B015A3FLWI", "uxcell M3 x 45"), note="Any thread length."),
    Record(
        "dowel_3x32", "Fasteners", "Dowel pin 3 m6 x 32, hardened, black", "standard",
        "DIN 6325 / ISO 8734 3 m6 x 32, black oxide", maker="JW Winco", maker_pn="6325-3M6-32-ST", qty_buy="a pack of 25 from McMaster",
        equivalents=(Equivalent("Holo-Krome standard dowel, black lustre (ASME B18.8.5M and DIN 6325)",
                                "black as sold, but listed only at 3 x 16, 20 and 25 (02007, 02009, 02011): no 3 x 32 was found"),),
        sources=(mcmaster("91595A138", last_read="search result", notes="pack of 25; bright"),
                 Source("JW Winco", "maker_shop", "JW Winco", "6325-3M6-32-ST", "https://www.jwwinco.com/", "2026-11-18",
                        notes="delivery 'call'; bright")),
        checks=(Check("black: blacken a bright pin before it is pressed in (degrease, then cold blue: the black paint "
                      "record's named alternative for bare steel)", "",
                      frozenset({"black"}), "on arrival", "look: no bright steel at the jaw faces",
                      "bright: cold-blue it before pressing it in"),),
        not_this=("DIN 7 soft dowel",), verified="search result",
        note="No black-oxide 3 x 32 hardened dowel was found at a US seller (2026-11-20): buy the bright ones and blacken them."),
    _iso_screw("m4x16", "M4", 16, "BSH4X16", amazon("B015A34ZMK", "uxcell")),
    Record(
        "m5x16_button_flange", "Fasteners", "M5 x 16 flanged button head, black", "standard", "ISO 7380-2 M5 x 16",
        used_by=("FLANGE_HEAD", "hardware.Fastener.button_flange"),
        sources=(belmetric("SBFA5X16BLKSS", "https://belmetric.com/m5x0-8-allen-button-flange-a2-stainless-black-iso-7380-2/",
                           notes="16 mm stock not confirmed"),
                 mcmaster(notes="ISO 7380-2 M5; number not read")),
        checks=(Check("flange diameter over the bracket's 8.3 hole", "FLANGE_HEAD[M5][0]", (11.1, 11.8), "on arrival",
                      "calipers",
                      "a smaller flange sinks into the bracket's hole: add an M5 washer; a larger one: use the ISO 7380-2 screw"),),
        verified="datasheet"),
    _iso_screw("m5x16", "M5", 16, "BSH5X16", amazon("B0BLNLH7YY", "MewuDecor")),
    Record(
        "m5x16_csk", "Fasteners", "M5 x 16 countersunk, 10.9 black", "standard", "ISO 10642 M5 x 16", used_by=("CSK_D",),
        sources=(belmetric("SF5X16", "https://belmetric.com/m5x0-8-flat-head-cap-screw-steel-10-9-din-7991/"),
                 amazon("B07CPJP7NN", "Newport Fasteners")),
        verified="datasheet"),
    Record(
        "m5x25_csk", "Fasteners", "M5 x 25 countersunk, 10.9 black", "standard", "ISO 10642 M5 x 25", used_by=("CSK_D",),
        sources=(belmetric("SF5X25", "https://belmetric.com/m5x0-8-flat-head-cap-screw-steel-10-9-din-7991/"),
                 amazon("B0BYT2D2H3", "flat head kit")),
        verified="datasheet"),
    Record(
        "m6x30_hex", "Fasteners", "M6 x 30 hex head, fully threaded, 8.8", "standard", "ISO 4017 M6 x 30",
        used_by=("GRIP_SCREW", "KNOB_SCREW_L"),
        sources=(amazon("B0FY3P9XMP", "MetricFasteners M6 x 30 full thread"),
                 belmetric("DIN 933 M6", "https://belmetric.com/m6x1-0-hex-bolt-steel-8-8-din-931-933/",
                           notes="30 mm full thread not confirmed"),
                 mcmaster(notes="ISO 4017 M6 x 30")),
        checks=(Check("fully threaded", "", frozenset({"full thread"}), "before ordering", "the listing",
                      "buy the part by another listing"),),
        verified="datasheet"),

    # --- Nuts and washers ----------------------------------------------------------------
    Record("nut_m2", "Nuts and washers", "M2 hex nut", "standard", "ISO 4032 M2", used_by=("NUT_AF", "NUT_H"),
           sources=(belmetric("NR2CLZ", "https://belmetric.com/hex-nut-class-8-steel-din-934/"),
                    amazon("B01F5NGH8K", "HH Fasteners black nut assortment")),
           verified="datasheet", note="Paint the black ones if zinc."),
    Record("nut_m3", "Nuts and washers", "M3 hex nut", "standard", "ISO 4032 M3", used_by=("NUT_AF", "NUT_H"),
           sources=(belmetric("NR3CLZ", "https://belmetric.com/hex-nut-class-8-steel-din-934/"), m3_kit()),
           checks=(Check("across flats (ISO 4032: 5.32 to 5.5)", "NUT_AF[M3]", (5.32, 5.5), "on arrival", "calipers on three",
                         "larger than 5.5: it does not enter its pockets; use nuts from another batch"),),
           verified="datasheet"),
    Record("nut_m4", "Nuts and washers", "M4 hex nut", "standard", "ISO 4032 M4", used_by=("NUT_AF", "NUT_H"),
           sources=(belmetric("NR4CLZ", "https://belmetric.com/hex-nut-class-8-steel-din-934/"), amazon("B01F5NGH8K", "nut kit")),
           verified="datasheet"),
    Record("nut_m5", "Nuts and washers", "M5 hex nut (the foot screws)", "standard", "ISO 4032 / DIN 934 M5",
           used_by=("NUT_AF", "NUT_H"),
           sources=(belmetric("NR5CLZ", "https://belmetric.com/hex-nut-class-8-steel-din-934/"), amazon("B01F5NGH8K", "nut kit")),
           verified="datasheet"),
    Record("nut_m6", "Nuts and washers", "M6 hex nut", "standard", "ISO 4032 M6", used_by=("NUT_AF", "NUT_H"),
           sources=(belmetric("NR6CLZ", "https://belmetric.com/hex-nut-class-8-steel-din-934/"), amazon("B01F5NGH8K", "nut kit")),
           verified="datasheet"),
    Record("nut_m6_square_thin", "Nuts and washers", "M6 thin square nut 10 x 3.2", "standard", "DIN 562 M6",
           used_by=("KNOB_NUT_AF", "KNOB_NUT_H"),
           sources=(belmetric("NSQ6JAMCLZ", "https://belmetric.com/square-nut-thin-class-4-steel-zinc-din-562"),
                    amazon("B073S9G1RT", "Bolt Base DIN 562 M6")),
           checks=(Check("across flats", "KNOB_NUT_AF", (9.64, 10.0), "on arrival", "calipers",
                         "larger: file two flats; smaller: it turns in its trap, use a DIN 562 nut"),
                   Check("thickness", "KNOB_NUT_H", (2.9, 3.2), "on arrival", "calipers",
                         "thicker: it does not enter the knob's slit; use a DIN 562 nut")),
           not_this=("DIN 557 square nut",), verified="datasheet"),
    Record("washer_m5", "Nuts and washers", "M5 washer 5.3 x 10 x 1.0", "standard", "ISO 7089 M5",
           sources=(belmetric("WF5CLZ", "https://belmetric.com/flat-washer-din-125a-hv-140-steel/"),
                    amazon("B01FGVH3BG", "washer assortment")),
           verified="datasheet"),
    Record("washer_m3", "Nuts and washers", "M3 washer 3.2 x 7 x 0.5", "standard", "ISO 7089 M3", used_by=("DIN_WASHERS",),
           sources=(amazon("B00DHV9DL6", "Small Parts black DIN 125 M3"),
                    belmetric("WF3CLZ", "https://belmetric.com/flat-washer-din-125a-hv-140-steel/", notes="zinc")),
           checks=(Check("thickness (0.8 does not enter the slit)", "", (None, 0.5), "before ordering", "the listing",
                         "buy the part by another listing"),),
           verified="datasheet"),
    Record("washer_m3_large", "Nuts and washers", "M3 washer 9 x 0.8 (DIN rail screws)", "standard", "ISO 7093-1 M3",
           used_by=("DIN_SCREW_STACK", "DIN_WASHERS"),
           sources=(mcmaster("91116A120", last_read="search result", notes="18-8 stainless, 3.2 x 9.0, 0.7-0.9 thick, pack of 100"),
                    Source("Zoro", "named_shop", "Grainger", "G2722501",
                           "https://www.zoro.com/zoro-select-fender-washer-for-screw-size-m3-steel-zinc-plated-"
                           "finish-100-pk-m382100300001/i/G2722501",
                           "search result", "$3.19 per 100", notes="Zoro Select M38210.030.0001, zinc, 3.2 x 9 x 0.8 min")),
           checks=(Check("thickness", "", (0.7, 0.9), "on arrival", "calipers",
                         "thinner: add a second; thicker: the screw's tip is 0.1 short per 0.1 over, still inside its nut up to 1.2"),),
           verified="search result"),
    Record("washer_m2", "Nuts and washers", "M2 washer 2.2 x 5 x 0.3", "standard", "ISO 7089 M2",
           sources=(belmetric("WF2CLZ", "https://belmetric.com/flat-washer-din-125a-hv-140-steel/"),
                    amazon("B01FGVH3BG", "washer assortment; M2 series not stated")),
           verified="datasheet"),
    Record("washer_m5_serrated", "Nuts and washers", "M5 serrated washer", "standard", "DIN 6797 J M5",
           sources=(belmetric("WSI5CLZ", "https://belmetric.com/toothed-internal-star-lock-washer-6797-j-zinc-plated/"),
                    amazon("B00VVR66OK", "Bolt Base DIN 6797J M5")),
           verified="datasheet"),

    # --- Consumables ---------------------------------------------------------------------
    Record(
        "petg_charcoal", "Consumables", "PETG 1.75 mm, charcoal, one maker and colour", "standard", "PETG 1.75 mm filament",
        maker="Prusa Research", maker_pn="Prusament PETG Anthracite Grey", qty_buy="3 x 1 kg in one order",
        used_by=("COL_PRIMARY",),
        sources=(Source("Prusa Research shop", "maker_shop", "Prusa Research", "Prusament PETG Anthracite Grey",
                        "https://www.prusa3d.com/", price_seen="$23.99", notes="deciding agent's read"),
                 amazon("B0CB8DRBL2", "Polymaker PolyLite PETG Dark Grey")),
        note="One order: shades differ between batches."),
    Record(
        "petg_light", "Consumables", "PETG 1.75 mm, light grey", "standard", "PETG 1.75 mm filament",
        maker="Prusa Research", maker_pn="Prusament PETG Urban Grey", qty_buy="1 x 1 kg", used_by=("COL_ACCENT",),
        sources=(Source("Prusa Research shop", "maker_shop", "Prusa Research", "Prusament PETG Urban Grey",
                        "https://www.prusa3d.com/", price_seen="$23.99", notes="deciding agent's read"),
                 amazon("", "eSUN light grey PETG"))),
    Record(
        "paint_black", "Consumables", "Matte black spray enamel", "standard", "matte black enamel spray",
        sources=(Source("any hardware store", "named_shop", "any", "", "", notes="e.g. Rust-Oleum Stops Rust flat black"),),
        sourcing="single_source", single_source_reason="A consumable sold everywhere; no listing was named.",
        single_source_replacement="Any matte black enamel; cold blue (Birchwood Casey Perma Blue) works only on bare steel."),

    # --- Tools ---------------------------------------------------------------------------
    Record(
        "drill_3_1", "Tools", "3.1 mm HSS jobber drill", "standard", "DIN 338 HSS 3.1 mm",
        sources=(amazon("B00KC3TTMA", "3.1 mm metric jobber"), mcmaster(notes="metric jobber drills; number not read")),
        note="Turn by hand in PETG."),
    Record(
        "drill_3_0", "Tools", "3.0 mm HSS jobber drill", "standard", "DIN 338 HSS 3.0 mm",
        sources=(mcmaster(notes="metric jobber drills; number not read"), amazon("", "3.0 mm metric jobber")),
        note="Turn by hand in PETG."),
)

BY_ID: dict[str, Record] = {r.id: r for r in RECORDS}


# --- reading the records ----------------------------------------------------------------
def record(rid: str) -> Record:
    return BY_ID[rid]


def independent(sources: tuple[Source, ...]) -> bool:
    """Two of the sources are sold by different companies and are not both marketplace listings."""
    return any(a.company != b.company and not a.seller_kind == b.seller_kind == "marketplace"
               for i, a in enumerate(sources) for b in sources[i + 1:])


def distributed(sources: tuple[Source, ...]) -> bool:
    """A maker's part is sold by two companies that are not marketplaces: two authorised distributors,
    or the maker's own shop and one more (requirement 71)."""
    return len({s.company for s in sources if s.seller_kind != "marketplace"}) >= 2


def problems(r: Record) -> list[str]:
    """What keeps a record from meeting requirement 71's form (not its quantity, which the model gives)."""
    out = []
    if r.group not in GROUPS:
        out.append(f"group {r.group!r}")
    if r.defined_by_kind not in DEFINED_BY_KINDS or not r.defined_by:
        out.append("definition")
    if r.defined_by_kind == "maker_pn" and not (r.maker and r.maker_pn):
        out.append("maker part without maker or part number")
    if r.sourcing not in SOURCINGS:
        out.append(f"sourcing {r.sourcing!r}")
    if r.sourcing == "dual" and not independent(r.sources):
        out.append("no two independent sources")
    if r.sourcing == "dual" and r.defined_by_kind == "maker_pn" and not distributed(r.sources):
        out.append("a maker's part without two sellers that are not marketplaces")
    if r.sourcing == "single_source" and not (r.single_source_reason and r.single_source_replacement and r.sources):
        out.append("single source without a reason, a replacement or a seller")
    if any(s.seller_kind not in SELLER_KINDS for s in r.sources):
        out.append("seller kind")
    if any(c.when not in WHENS for c in r.checks):
        out.append("check timing")
    if any(not isinstance(c.accepted, frozenset) and c.accepted == (None, None) for c in r.checks):
        out.append("check without a pass band")
    if any(not c.outside for c in r.checks):
        out.append("check that does not say what to do outside its band")
    if r.verified not in VERIFIED:
        out.append(f"verified {r.verified!r}")
    return out


_PARAM = re.compile(r"^([A-Z][A-Z0-9_]*)((?:\[[^\]]+\])*)$")


def modelled(param: str, params) -> object:
    """The modelled value a check names: 'NAME', 'NAME[i]' or 'NAME[key]', indices chained."""
    m = _PARAM.match(param)
    if m is None:
        raise ValueError(param)
    value = getattr(params, m.group(1))
    for key in re.findall(r"\[([^\]]+)\]", m.group(2)):
        if isinstance(value, dict):
            value = value[next(k for k in value if str(k) == key)]
        else:
            value = value[int(key)]
    return value


def accepts(check: Check, value) -> bool:
    """Whether the accepted range (or set) of a check contains `value`."""
    if isinstance(check.accepted, frozenset):
        return value in check.accepted
    lo, hi = check.accepted
    return (lo is None or value >= lo - 1e-9) and (hi is None or value <= hi + 1e-9)
