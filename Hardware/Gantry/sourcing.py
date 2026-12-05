"""Bought parts: one record per part, with its definition, where to buy it and the checks a buyer makes.

Requirement 71: every bought part is defined by a published standard, a maker's part number, or a
distributor's own catalogue number with its drawing, never by a marketplace listing. It is bought
from one seller, McMaster-Carr or Digi-Key (`primary`). The named exceptions (EXCEPTIONS) are bought
elsewhere, say why, and keep a second seller (`second_seller`) from another company. The README's
buy table and docs/where_to_buy.md are generated from these records; the quantities in them come
from the model (vitamins, fastener table, harness cut list) by record id, never from here. A source
says what the seller sells in (`pack`, `unit`), so the number of the seller's units to order follows
from the model's count (order()).

The workshop (group WORKSHOP) holds the filament, tools and supplies a builder may already own. It is
optional: a builder buys only what they do not already have. Its records are listed on their own, are
priced apart from both builds and are in no shop's order list; a budget option on one of them is a
cheaper choice within the workshop.

A budget option (Record.budget) is an addition to a record, optional to buy, for a builder who does
not need what the reference part gives: it never replaces the reference part, and says what it
gives up and who should not use it. It is defined like a record (a standard, a maker's part
number, or a catalogue's dimensions), and it is bought from one seller: McMaster-Carr, Digi-Key or
one of at most three other shops for the whole budget list (BUDGET_SHOPS), established shops with
their own storefront, never a marketplace. Paying a little more to stay with a shop already in the
set beats adding a shop; a budget option that would need a fourth shop is not offered. A budget
option with no seller (`primary` None) buys nothing: it makes the part from what another record
buys (`cut_from`, a longer screw from that pack) or does without it, as its definition says. Where
the budget part cannot go everywhere the reference part does, the budget build still orders `keep`
of the reference part. A budget part is held to the record's checks and to its own
(Budget.checks), each with a pass band the printed parts take, as the record's are. A safety-path
part (SAFETY) carries a budget option only if it keeps a stated listing or rating (Budget.listing).

Pure data and small functions: nothing here draws or reads the model. A check names the params.py
value it guards (`param`, or '' when the property is not modelled), so a test can hold the
accepted range against the modelled value. Every check has a pass band and says what the builder
does with a part outside it; none is a measurement a printed part waits for: the printed parts
take the whole band (the tests build both ends), so printing never waits for a delivery.
"""

import math
import re
from dataclasses import dataclass
from urllib.parse import quote_plus

SELLER_KINDS = ("authorised_distributor", "distributor_marketplace", "maker_shop", "named_shop", "marketplace")
DEFINED_BY_KINDS = ("standard", "maker_pn", "catalogue", "project")
WHENS = ("before ordering", "on arrival", "on arrival, before wiring", "on arrival, after the cut", "after assembly")
VERIFIED = ("maker's page", "datasheet", "distributor page", "search result", "measured", "")
WORKSHOP = "Workshop"
GROUPS = ("Frame", "Motion", "Force", "Electronics", "Power", "Controls", "Host link", "Wiring", "Fasteners",
          "Nuts and washers", WORKSHOP)

PRIMARY = ("McMaster-Carr", "Digi-Key")       # the two places the buy plan uses
# The parts bought elsewhere, each with its reason (Record.exception): two the project designs, two whose
# replacement would move a design margin, and the filament.
EXCEPTIONS = ("motor", "encoder", "edge_board", "ds2_addon", "petg_charcoal", "petg_light")
READ = "2026-11-29"                           # the day the McMaster / Digi-Key findings were read
REREAD = "2026-11-30"                         # the day the first budget options and the re-read sources were read
BUDGET_READ = "2026-12-01"                    # the day the budget plan's swaps were read
SIGNAL_READ = "2026-12-04"                    # the day the 24 AWG signal wire, its ferrule and contacts, and the
                                              # ferrule crimper were read
# The shops a budget option may be bought from besides McMaster-Carr and Digi-Key: three at the most
# (BUDGET_SHOPS_MAX), each one used.
BUDGET_SHOPS = ("Zyltech", "AutomationDirect", "RobotShop")
BUDGET_SHOPS_MAX = 3
MARKETPLACES = ("Amazon", "AliExpress", "eBay")
# The parts in the motor-power safety chain and on mains: a budget option keeps a stated listing or rating.
SAFETY = ("estop", "reset_button", "relay_k1", "limit_switch", "rocker", "brick_24v", "mains_cord", "fuse_terminal",
          "fuse_f1", "fuse_f2")
# The roll-in T-nut sites a hammer nut takes (tools/accesscheck.py, check (e); test_access): the trays' twelve
# frame screws and the frame bond. Under each of the four switch brackets a turned hammer nut lies across a switch
# lead in the slot at some setting of the bracket, so they keep the roll-in nut.
HAMMER_AT_ROLL_IN = 13
ROLL_IN_KEPT = ("endstop_esd_lo", "endstop_soft_lo", "endstop_soft_hi", "endstop_esd_hi")


@dataclass(frozen=True)
class Source:
    seller: str
    seller_kind: str              # one of SELLER_KINDS
    company: str                  # who owns the storefront: two storefronts of one company are one source
    seller_pn: str = ""
    url: str = ""
    last_read: str = "not re-read"   # an ISO date, or what was seen in place of the page
    price_seen: str = ""
    stock_seen: str = "not confirmed"
    pack: int = 1                 # parts in one of the seller's units
    unit: str = "each"            # the seller's unit, as it sells it
    search: str = ""              # an Amazon search: the phrase, for a listing that matches the record's definition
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
class Budget:
    """A cheaper part a builder may buy in place of the record's, held to the record's checks and its own."""
    definition: str
    defined_by_kind: str          # one of DEFINED_BY_KINDS
    primary: Source | None        # McMaster-Carr, Digi-Key or one of BUDGET_SHOPS; None: nothing is bought
    gives_up: str                 # what the reference part gives that this does not
    not_for: str = ""             # who should buy the reference part instead
    listing: str = ""             # the listing or rating a safety-path part keeps
    qty_buy: str = ""             # what to order when the model's count is not the seller's unit
    keep: int = 0                 # how many of the reference part the budget build still orders
    cut_from: str = ""            # the record whose pack the part is cut from
    checks: tuple[Check, ...] = ()


@dataclass(frozen=True)
class Record:
    id: str
    group: str
    name: str
    defined_by_kind: str
    defined_by: str
    maker: str = ""
    maker_pn: str = ""
    drawing: str = ""             # the maker's (or catalogue's) page or drawing the modelled figures are read from
    drawing_read: str = ""
    equivalents: tuple[Equivalent, ...] = ()
    qty_buy: str = ""             # what to order when the model's count is not the seller's unit
    used_by: tuple[str, ...] = ()
    primary: Source | None = None
    second_seller: Source | None = None   # a named exception's other seller, another company
    exception: str = ""           # why a named exception is not bought from McMaster or Digi-Key
    checks: tuple[Check, ...] = ()
    not_this: tuple[str, ...] = ()
    verified: str = ""
    note: str = ""
    budget: Budget | None = None

    @property
    def sources(self) -> tuple[Source, ...]:
        return tuple(s for s in (self.primary, self.second_seller) if s is not None)

    @property
    def budget_checks(self) -> tuple[Check, ...]:
        """Every check a budget part is held to: the record's, then its own."""
        return self.checks + (self.budget.checks if self.budget else ())


# --- sellers ---------------------------------------------------------------------------
def mcmaster(pn: str, price: str = "", pack: int = 1, unit: str = "each", stock: str = "not confirmed",
             read: str = READ, notes: str = "") -> Source:
    return Source("McMaster-Carr", "named_shop", "McMaster-Carr", pn, f"https://www.mcmaster.com/{pn}", read, price,
                  stock, pack, unit, notes=notes)


def digikey(pn: str, url: str = "", price: str = "", stock: str = "not confirmed", pack: int = 1, unit: str = "each",
            read: str = READ, marketplace: str = "", notes: str = "") -> Source:
    """A Digi-Key listing; `marketplace` names the third party that ships a Digi-Key Marketplace item."""
    kind = "distributor_marketplace" if marketplace else "authorised_distributor"
    note = "; ".join(x for x in (f"Digi-Key Marketplace, ships from {marketplace}" if marketplace else "", notes) if x)
    return Source("Digi-Key", kind, "Digi-Key", pn, url or f"https://www.digikey.com/en/products/result?keywords={quote_plus(pn)}",
                  read, price, stock, pack, unit, notes=note)


def amazon_search(phrase: str) -> Source:
    """A named exception's second seller where it is an Amazon search: the phrase, for a listing that
    matches the record's definition. Not opened here; the buyer reads the listing against it."""
    return Source("Amazon", "marketplace", "Amazon", "", f"https://www.amazon.com/s?k={quote_plus(phrase)}",
                  "a search, not opened", search=phrase)


def shop(seller: str, pn: str, url: str, price: str = "", stock: str = "not confirmed", pack: int = 1,
         unit: str = "each", read: str = REREAD, kind: str = "named_shop", notes: str = "") -> Source:
    """A shop's own storefront, the company its own name."""
    return Source(seller, kind, seller, pn, url, read, price, stock, pack, unit, notes=notes)


def zyltech(pn: str, url: str, price: str, stock: str = "not confirmed", unit: str = "each", notes: str = "") -> Source:
    """ZYLtech Engineering (Texas): a maker's shop for its own rails, filament and motion parts."""
    return shop("Zyltech", pn, url, price, stock, unit=unit, kind="maker_shop", notes=notes)


def automationdirect(pn: str, url: str, price: str, stock: str = "not confirmed", pack: int = 1, unit: str = "each",
                     read: str = REREAD, notes: str = "") -> Source:
    """AutomationDirect (Georgia): an authorised distributor for the makers it lists (Fuji among them)."""
    return shop("AutomationDirect", pn, url, price, stock, pack, unit, read, kind="authorised_distributor", notes=notes)


def order(source: Source, count: int) -> str:
    """What to order from `source` for `count` parts counted by the piece: how many of its units."""
    if count <= 0:
        return ""
    n = math.ceil(count / source.pack)
    return f"{n} x {source.unit}"


# --- the common makes ------------------------------------------------------------------
def _iso_screw(rid: str, size: str, length: int, pn: str, price: str, pack: int = 100, notes: str = "",
               checks: tuple[Check, ...] = (), note: str = "", budget: Budget | None = None) -> Record:
    """An ISO 4762 socket head cap screw, 12.9 black oxide, from McMaster-Carr."""
    return Record(rid, "Fasteners", f"{size} x {length} socket head, 12.9 black", "standard", f"ISO 4762 {size} x {length}",
                  used_by=("HEAD_D", "HEAD_H", "CLR"),
                  primary=mcmaster(pn, price, pack, f"pack of {pack}", notes=notes),
                  checks=checks, note=note, verified="distributor page", budget=budget)


def _nut(rid: str, size: str, name: str, defined_by: str, pn: str, price: str, pack: int = 100,
         checks: tuple[Check, ...] = (), note: str = "") -> Record:
    """A hex nut, McMaster-Carr's DIN 934 class 8."""
    return Record(rid, "Nuts and washers", name, "standard", defined_by, used_by=("NUT_AF", "NUT_H"),
                  primary=mcmaster(pn, price, pack, f"pack of {pack}"),
                  checks=checks, note=note, verified="distributor page")


# --- the records -------------------------------------------------------------------------
RECORDS: tuple[Record, ...] = (
    # --- Frame ---------------------------------------------------------------------------
    Record(
        "extrusion_4040", "Frame",
        "40 x 40 slot-8 light profile, one centred slot per face, 80/20 40-4040-LITE",
        "maker_pn", "80/20 40-4040-LITE (40 series light, 8 mm slot; 1.78 kg/m)", maker="80/20", maker_pn="40-4040-LITE",
        drawing="https://8020.net/40-4040-lite.html", drawing_read=READ,
        equivalents=(Equivalent("the measured light 4040 (docs/extrusion.md)",
                                "the section the printed parts are drawn to (1.38 kg/m); it passes every check"),),
        qty_buy="2 x 1 m bars: cut 800 from one; 340 + 150 + 150 + 140 from the other (four kerfs, under 1000)",
        used_by=("EXT", "EXT_R", "SLOT_OPEN", "SLOT_LIP", "SLOT_HOOK_W", "SLOT_SKIN", "SLOT_CAVITY_W", "SLOT_DEPTH",
                 "CORNER_CAVITY", "EXT_WALL", "EXT_KG_PER_M", "vitamins.extrusion_section"),
        primary=digikey("4876-40-4040-LITE-1M-ND", "https://www.digikey.com/en/products/detail/80-20-llc/40-4040-LITE-1M/28310830",
                        "$43.50 each", "not stocked; maker lead time 4 weeks", unit="1 m bar"),
        checks=(Check("slot mouth between the hook tips", "SLOT_OPEN", (8.0, 8.3), "on arrival",
                      "calipers on the cut end, all four faces",
                      "narrower: the M3 rail nuts (8.0 neck) do not drop in, file their necks; wider than 8.3: the"
                      " printed keys (7.6) sit loose, shim them with tape"),
                Check("face to the underside of the hooks (80/20 draws 4.06; the measured section is 4.6)", "SLOT_LIP",
                      (3.9, 4.8), "on arrival", "depth gauge on the cut end",
                      "deeper than 4.8: the shortest screws into a slot lose thread; use the next stock length on each "
                      "screw that runs into this profile; shallower than 3.9: the printed keys reach the T-nuts, pare "
                      "each key's tip by the difference"),
                Check("cavity behind the hooks, and a test T-nut of each kind turns in it", "SLOT_CAVITY_W", (19.5, None),
                      "on arrival", "calipers on the cut end; turn one of each T-nut",
                      "narrower: use roll-in nuts in place of the hammer nuts that will not turn"),
                Check("an M5 goes this far into the slot (no screw's tip goes deeper)", "SLOT_DEPTH", (10.5, None), "on arrival",
                      "run a screw in with a T-nut and measure",
                      "shallower: put an M5 washer under each head that bottoms"),
                Check("corner chamber outer wall", "EXT_WALL", (1.5, 1.8), "on arrival", "calipers on the cut end",
                      "thicker: the closures' crush ribs do not enter, pare them; thinner: the closures sit loose, a "
                      "drop of glue on each peg"),
                Check("corner chamber across", "CORNER_CAVITY", (6.2, None), "on arrival",
                      "calipers on the cut end",
                      "smaller: pare the closures' pegs on their two inward faces until they enter"),
                Check("mass per metre (the tipping force is modelled at the light end: a heavier bar tips later)",
                      "EXT_KG_PER_M", (1.35, None), "on arrival", "weigh a measured piece",
                      "lighter: the tipping margin is smaller than the README's; weigh the built machine and rework the"
                      " Tipping section's figure")),
        verified="maker's page",
        note="The printed parts are drawn for the section measured (docs/extrusion.md); 80/20's light 40 passes its bands. "
             "Saw the bars square and deburr the ends."),
    Record(
        "tnut_m5_hammer", "Frame", "T-nut, slot 8, 40 series, M5, hammer-head, 3 mm boss", "maker_pn",
        "80/20 13116 (16.0 x 7.9 head, 4.7 under the lip, 3.0 boss, 7.7 overall)", maker="80/20", maker_pn="13116",
        drawing="https://8020.net/13116.html", drawing_read="2026-11-21",
        qty_buy="40", used_by=("TNUT", "TNUT_ENGAGE", "hardware.tnut_size"),
        primary=digikey("4876-13116-ND", "https://www.digikey.com/en/products/detail/80-20-llc/13116/27389642", "$1.28 each",
                        "not stocked; maker lead time 4 weeks"),
        checks=(Check("boss height 3 mm (not the 30-series 13115, 1.5 mm)", "", frozenset({3.0}), "before ordering",
                      "read the listing's drawing",
                      "buy the part by another listing"),
                Check("across the slot, turned", "TNUT[1]", (None, 16.0), "on arrival",
                      "fit one in the slot: the head must turn without touching the webs",
                      "file the head's two long corners until it turns")),
        not_this=("80/20 13115 (30 series, 1.5 mm boss)",), verified="maker's page",
        note="Fit one in the slot before buying the rest.",
        budget=Budget(
            "McMaster-Carr 6000N212 drop-in hammer nut, M5, for 40 mm rail (its drawing: 16 x 7.7 head, 4.5 under it, a 3 mm "
            "boss, 7.5 overall; serrated)", "catalogue",
            mcmaster("6000N212", "$3.43 per pack of 4", 4, "pack of 4", "delivers tomorrow", read=BUDGET_READ,
                     notes="drop-in hammer nut for 1.5 in and 40 mm rail, M5, 0.295 in thick, serrated, zinc-plated steel"),
            "80/20's own nut: the serrations bite the slot's lip, and the 0.2 thinner head leaves a little more thread "
            "in the slot than the model counts",
            "a builder who wants every nut the model is drawn round",
            qty_buy="36",
            checks=(Check("one turns under the hooks of a scrap of the profile and pulls up tight on an M5 x 16", "",
                          frozenset({"turns and pulls up"}), "on arrival", "fit one before using the rest",
                          "it will not turn or rides up on a hook: use the 80/20 13116"),))),
    Record(
        "tnut_m5_roll_in", "Frame", "T-nut, slot 8, M5, short roll-in with spring leaf", "maker_pn",
        "80/20 13091 (16.0 x 11.8, body 4.8, 9.3 with the leaf)", maker="80/20", maker_pn="13091",
        drawing="https://8020.net/13091.html", drawing_read="2026-11-21", qty_buy="19",
        used_by=("ROLL_IN_TNUT", "hardware.Fastener.tnut"),
        primary=digikey("4876-13091-ND", "https://www.digikey.com/en/products/detail/80-20-llc/13091/27388968", "$2.79 each",
                        "not stocked; maker lead time 4 weeks", read=BUDGET_READ),
        checks=(Check("length along the slot", "ROLL_IN_TNUT[0]", (None, 16.0), "on arrival", "calipers",
                      "use the 80/20 13091"),
                Check("width across the slot", "ROLL_IN_TNUT[1]", (None, 12.0), "on arrival", "calipers",
                      "use the 80/20 13091"),
                Check("thickness under the lip", "ROLL_IN_TNUT[2]", (None, 4.8), "on arrival", "calipers",
                      "use the 80/20 13091")),
        not_this=("tall spring-ball T-nut",), verified="maker's page",
        note="13 placed blind, 4 under the limit-switch brackets.",
        budget=Budget(
            "McMaster-Carr 6000N212 drop-in hammer nut (the hammer nut's budget part) at the thirteen roll-in sites a "
            "hammer nut drops into and turns in (tools/accesscheck.py, check (e)): the trays' twelve frame screws and the "
            "frame bond. The four switch brackets (lower ESD, lower soft, upper soft, upper ESD) keep the 80/20 13091: "
            "turned, a hammer nut there lies across a switch lead in the slot at a height the bracket can be set to", "catalogue",
            mcmaster("6000N212", "$3.43 per pack of 4", 4, "pack of 4", "delivers tomorrow", read=BUDGET_READ,
                     notes="drop-in hammer nut for 1.5 in and 40 mm rail, M5, 0.295 in thick, serrated, zinc-plated steel"),
            "the spring leaf that holds a roll-in nut where the ruler set it until its screw catches, at the thirteen blind "
            "tray and frame-bond sites",
            "a builder who has not fit-tested one under a tray",
            qty_buy="16", keep=5,
            checks=(Check("under one tray, before the rest: dropped in, turned under the hooks and left at its mark, it is "
                          "still there when the tray goes on and its screw catches", "", frozenset({"stays at its mark"}),
                          "on arrival", "fit-test one at a front tray's beam screw",
                          "it slides off its mark: use the 80/20 13091 at the tray and frame-bond sites"),))),
    Record(
        "tnut_m3", "Frame", "Drop-in T-nut, slot 8, 15 and 40 series, M3, die-cast zinc", "maker_pn",
        "80/20 13179 (20.0 long, 8.0 neck, 5.7 under the shoulder, 8.7 overall; lies along the slot, its neck in the mouth)",
        maker="80/20", maker_pn="13179", drawing="https://8020.net/13179.html", drawing_read="2026-11-21",
        qty_buy="30", used_by=("TNUT_M3", "TNUT_M3_NECK", "TNUT_M3_END", "TNUT_ENGAGE", "hardware.tnut_size"),
        primary=digikey("4876-13179-ND", "https://www.digikey.com/en/products/detail/80-20-llc/13179/27386817", "$1.82 each",
                        "not stocked; maker lead time 4 weeks"),
        checks=(Check("the neck drops into each face's mouth (it is 8.0 against mouths of 8.0 to 8.3)", "TNUT_M3_NECK[0]",
                      (None, 8.0), "on arrival", "drop one into each face of the column",
                      "file the neck's sides until it drops in"),),
        not_this=("20-series M3 T-nut (10 x 6)",
                  "spring-ball T-nut (McMaster-Carr's M3 one, 5278N42, is sized for 20 mm rail)"),
        verified="maker's page"),
    Record(
        "corner_bracket", "Frame", "Inside corner bracket, 40 series, 2 hole, black", "maker_pn",
        "80/20 40-4302-BLACK (40 x 40 legs, 36 wide, 6.0 thick, 8.3 holes at 20 from the heel)", maker="80/20",
        maker_pn="40-4302-BLACK",
        equivalents=(Equivalent("McMaster-Carr 5537T233", "black powder coat, 40 legs, 36 wide, hole 20 from the heel; its "
                                "M8 hole is larger (about 8.5-9), which the flanged M5 head still spans; leg about 6.1"),),
        used_by=("BRACKET_LEG", "BRACKET_W", "BRACKET_T", "BRACKET_HOLE", "REAR_BRACKET", "vitamins_plinth.corner_bracket",
                 "parts.top.arm_bracket"),
        primary=digikey("4876-40-4302-BLACK-ND", "https://www.digikey.com/en/products/result?keywords=40-4302-BLACK",
                        "$8.69 each", "not stocked; maker lead time 4 weeks"),
        checks=(Check("leg thickness (a 4-5 mm cast bracket needs a washer and another screw length)", "BRACKET_T", (6.0, 6.0),
                      "on arrival", "calipers",
                      "a thinner leg: an M5 washer under each head, and check the screw still takes 5 mm of thread in its "
                      "T-nut"),),
        verified="distributor page",
        note="Four at the column's foot, one under the arm. Cut one leg of the foot's rear one to 26 mm from the heel "
             "(hacksaw, then file the cut square and break its edges): the force and encoder cables pass over it.",
        budget=Budget(
            "80/20 40-4302, the standard finish: the same drawing as 40-4302-BLACK", "maker_pn",
            digikey("4876-40-4302-ND", "https://www.digikey.com/en/products/detail/80-20-llc/40-4302/27383220", "$5.73 each",
                    "not stocked; maker lead time 4 weeks", read=REREAD),
            "the black finish on the two brackets that show down the lids' cut-outs",
            "a builder who will not paint the two brackets that show",
            checks=(Check("the two brackets that show down the lids' cut-outs are black", "",
                          frozenset({"black"}), "after assembly", "look down the lids' cut-outs",
                          "a bright one shows: take it off, degrease it and spray it with the matte black enamel "
                          "(paint_black)"),))),
    Record(
        "ballast_bar", "Frame", "1018 cold-finished steel flat 5/8 x 1-1/2 in, 2 ft", "standard",
        "ASTM A108 1018 CF flat 15.875 x 38.1 mm", qty_buy="1 bar of 2 ft, cut 330 + 100",
        used_by=("BALLAST",),
        primary=mcmaster("8910K728", "$38.32 each", unit="2 ft bar", read=REREAD,
                         notes="choose the 2 ft length (1 ft is too short): it is 8910K728-9143K492 once chosen"),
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
        primary=digikey("SJ5744-0-ND", "https://www.digikey.com/en/products/detail/3m/SJ-5744-BLACK/3866092",
                        "$14.03 a sheet of 40", "174,200", 40, "sheet of 40"),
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
        "slot_cover", "Frame", "T-slot cover strip, black, push-in, for the 40 mm 8 mm slot", "catalogue",
        "McMaster-Carr 5537T25 dust cover for 30/40 mm single rail, 8 mm slot, black, 6 ft (its drawing: cap 8.8 wide, "
        "3.8 overall)", drawing="https://www.mcmaster.com/5537T25", drawing_read=READ,
        qty_buy="2 x 6 ft, cut into the model's pieces",
        used_by=("SLOT_COVER", "SLOT_COVER_CAP", "SLOT_COVER_IN_MAX", "SLOT_COVER_IN_CABLE", "SLOT_COVER_GAP",
                 "SLOT_COVER_MIN"),
        primary=mcmaster("5537T25", "$3.80 each", unit="6 ft strip",
                         notes="the colour listing 5537T319 reads 'same as 5537T25' with black chosen"),
        checks=(Check("how deep the strip reaches into the slot mouth: 5537T25's drawing scales to about 3.3",
                      "SLOT_COVER_IN_MAX", (None, 2.9), "on arrival", "calipers on a fitted piece",
                      "deeper: trim both legs of every piece back to 2.9 with a knife along a straightedge"),
                Check("how deep the back piece and the lower -X piece reach into the slot mouth (cables turn out of "
                      "the mouth just under each: the encoder's cord, 7 mm at the most, under the back piece; the "
                      "switch leads under the -X piece): 5537T25's drawing scales to about 3.3",
                      "SLOT_COVER_IN_CABLE", (None, 1.8), "on arrival", "calipers on a fitted piece",
                      "deeper: trim both legs of those two pieces back to 1.8 along their whole length with a knife "
                      "along a straightedge, then press each in and see that it still holds")),
        verified="distributor page",
        note="Rigid, and stands about 0.5 proud of the face."),

    # --- Motion --------------------------------------------------------------------------
    Record(
        "rail_mgn12", "Motion", "MGN12 rail with one MGN12H long block, preload Z1, rail 635 cut to 600",
        "maker_pn", "HIWIN MGN12H block (27 x 13 x 45.4, 4 x M3 on 20 x 20) + MGNR12 rail (M3 on a 25 pitch, "
        "counterbore 6 x 4.5)", maker="HIWIN", maker_pn="MGN-12-H-Z1-HM + MGN-R12-R635-HM",
        qty_buy="1 block, 1 rail of 635 mm",
        used_by=("RAIL_W", "RAIL_H", "RAIL_LEN", "RAIL_LENGTHS", "RAIL_PITCH", "RAIL_CBORE", "RAIL_CBORE_MIN", "CAR_W", "CAR_L",
                 "CAR_H", "vitamins.rail", "vitamins.mgn_carriage"),
        primary=digikey("4433-MGN-12-H-Z1-HM-ND + 4433-MGN-R12-R635-HM-ND",
                        "https://www.digikey.com/en/products/detail/midwest-machine-tool-supply/MGN-12-H-Z1-HM/16622980",
                        "$59.00 block + $265 rail", "block 96; about 20 days", unit="block and 635 mm rail",
                        marketplace="Midwest Machine Tool Supply",
                        notes="read once; a re-read was refused (403). Rail: "
                              "https://www.digikey.com/en/products/detail/midwest-machine-tool-supply/MGN-R12-R635-HM/16623239"),
        checks=(Check("hole pitch (HIWIN's MGNR12: 25)", "RAIL_PITCH", frozenset({25.0}), "on arrival",
                      "tape along ten holes",
                      "another pitch does not meet the rail jig's holes: return it"),
                Check("rail length as cut, its end holes the same distance from each end", "RAIL_LEN",
                      frozenset({595.0, 600.0}), "on arrival, after the cut",
                      "measure the 635 rail's end holes first (HIWIN's MG catalogue, table 2-4-15: MGNR12 pitch 25, "
                      "standard end 10; 635 is not a standard length); keep 24 holes and mark each cut 12.5 past the "
                      "last hole kept at that end (17.5 ends: 5 off one end, 30 off the other; 5 ends: 17.5 off "
                      "each); cut with an abrasive disc, the block off and the rail cooled, and stone the cut ends",
                      "a factory 10 end (the rail cut from longer stock): keep that end and cut the other 10 past its "
                      "24th hole, to 595 with 10 at each end"),
                Check("rail counterbore depth, at least RAIL_CBORE_MIN (else M3 x 14 on the rail)", "RAIL_CBORE[1]", (4.0, None),
                      "on arrival", "depth gauge",
                      "shallower: use M3 x 14 on the rail (the M3 x 12 row's check says the same)"),
                Check("block length over its end seals (HIWIN draws 45.4; generic MGN12H blocks are sold as 45)", "CAR_L",
                      (44.0, 52.0), "on arrival", "calipers; 4 x M3 on 20 x 20",
                      "a shorter block (MGN12C, 34.7) does not carry the plate's lip land: return it"),
                Check("rock on a dial indicator", "", (None, 0.010), "on arrival", "dial indicator on the block",
                      "more rock: return it, or fit the next size of balls; the alignment figures assume this"),
                Check("an M3 x 8 through the plate does not bottom in the block", "", frozenset({"clears"}),
                      "on arrival", "try one",
                      "it bottoms: put an M3 washer under each of the four heads")),
        verified="datasheet",
        note="Set the rail's top end 725 mm above the column's foot, whichever length it is.",
        budget=Budget(
            "MGN12 rail and one MGN12H long block built to HIWIN's MGN12 catalogue dimensions (rail 12 x 8, M3 on a 25 "
            "pitch, counterbore 6 x 4.5; block 27 wide, 13 high, 4 x M3 on 20 x 20, 45 long as Zyltech states it, "
            "within the record's 44.0 to 52.0); no maker's drawing", "catalogue",
            zyltech("HW-MGN12", "https://www.zyltech.com/zyltech-mgn12-h-type-linear-rail-with-single-or-double-carriage-"
                    "block/", "$62.45 for 1000 mm and one block", "7", unit="1000 mm rail and one MGN12H block",
                    notes="'grade C', H and N +/- 40 microns, hole spacing 25, block '27x45mm', M3 on 20 x 20"),
            "the preload and accuracy class, published load and life ratings, a maker's traceable drawing, and blocks "
            "that rock alike: a generic block can fail the 0.010 rock check",
            "a builder who wants the stated alignment and stiffness without sorting parts, or who has no dial indicator",
            qty_buy="1 rail of 1000 mm with one block",
            checks=(Check("rail width (no seller states it; the rail jig's channel is 12.05)", "RAIL_W", (11.95, 12.05),
                          "on arrival", "calipers at three places along the rail",
                          "narrower it rattles in the jig, wider it binds: return it"),
                    Check("rail length as cut from the 1000 mm rail, its end holes the same distance from each end",
                          "RAIL_LEN", frozenset({595.0, 600.0}), "on arrival, after the cut",
                          "keep 24 holes and mark each cut 12.5 past the last hole kept at that end (not the 635 rail's "
                          "marks); cut with an abrasive disc, the block off and the rail cooled, and stone the cut ends",
                          "a cut off its mark: cut again at 10 past the end holes, to 595"),
                    Check("the block's steel body between its plastic end caps (the plate's 30 mm lip land bears on it, "
                          "1 mm in from each end)", "", (32.0, None), "on arrival", "calipers along the block's side",
                          "shorter: the land meets an end cap, not steel: return it"),
                    Check("the block runs the whole rail by hand with no gritty spot, and no ball falls out", "",
                          frozenset({"smooth"}), "on arrival", "slide it end to end; keep it on the rail",
                          "gritty or losing balls: return it")))),
    Record(
        "motor", "Motion", "NEMA 17 stepper LDO-42STH40-1684AC (1.8 deg, 40 mm, 1.68 A, 0.45 N.m, 5 mm shaft)", "maker_pn",
        "LDO Motors LDO-42STH40-1684AC (drawing Rev A, 8/10/20)", maker="LDO Motors", maker_pn="LDO-42STH40-1684AC",
        equivalents=(Equivalent("17HS4401", "1.7 A, 0.40 N.m: fits, stalls the belt at 26 N"),),
        used_by=("NEMA_W", "NEMA_L", "NEMA_SHAFT_D", "NEMA_SHAFT_L", "NEMA_RATED_A", "NEMA_HOLD_NM", "NEMA_R_PHASE",
                 "NEMA_ROTOR_KG_M2", "MOTOR_LEAD_D", "NEMA_KT_RANGE", "NEMA_R_MAX", "NEMA_RATED_MIN", "NEMA_SOCKET"),
        primary=Source("Filastruder", "named_shop", "Filastruder", "LDO stepper motors (NEMA17), model 42STH40-1684AC",
                       "https://www.filastruder.com/products/ldo-stepper-motors-nema-17", "2026-11-20", "$16.99", "in stock"),
        second_seller=Source("West3D", "named_shop", "West3D", "LDO1339",
                           "https://west3d.com/products/ldo-motors-ldo-42sth40-1684ac-nema17-motor", "2026-11-20", "$15.99",
                           "add to cart shown"),
        exception="Neither sells a NEMA 17 inside the drive's torque-per-amp band (NEMA_KT_RANGE 0.235-0.27 N.m/A): "
                  "McMaster's 6627T67 has a 4.5 mm D shaft and 0.50 N.m; Digi-Key's Pololu 2267 (2183-2267-ND) gives "
                  "0.216 N.m/A, 300 mm leads and no published detent torque, so the carriage-holding margin could not be "
                  "checked (2026-11-29). The drive is built round this motor.",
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
                Check("each lead's gauge, printed on its insulation: 24 AWG takes the 0.25 mm2 ferrules at the driver, "
                      "22 AWG the 0.34 (four of each are on the buy list)", "", frozenset({"24 AWG", "22 AWG"}),
                      "on arrival", "read the print on a lead",
                      "another gauge: solder a 22 AWG hook-up tail to each lead under heat-shrink in the rear-right bay "
                      "and put the 0.34 mm2 ferrules on the tails"),
                Check("the leads' length as they come", "", (380.0, None), "on arrival", "tape measure",
                      "shorter: solder a 22 AWG hook-up extension to each lead under heat-shrink in the rear-right bay "
                      "and put the 0.34 mm2 ferrules on the extensions")),
        not_this=("LDO-42STH40-1684AC (RSS9T) pinion version",), verified="datasheet",
        note="Fit socket down; leads leave one side at the rear."),
    Record(
        "belt_gt2", "Motion", "GT2 (2GT) open belt, 2 mm pitch, 6 mm wide, fibreglass cord, 2,000 mm", "catalogue",
        "McMaster-Carr 3682N1 cut-to-length GT belt, trade number LL2MR06 (2MGT, 6 mm, neoprene, fibreglass cord, "
        "nylon-faced teeth)", drawing="https://www.mcmaster.com/3682N1", drawing_read=READ,
        equivalents=(Equivalent("Gates PowerGrip 2GT LL-2GT-6", "the belt the clamp's teeth are drawn to"),),
        used_by=("BELT_W", "BELT_T", "GT2_PITCH", "BELT_KG_PER_M", "BELT_KG_PER_M_MAX"),
        primary=mcmaster("3682N1", "$15.08 for 2,000 mm", unit="2,000 mm length", notes="choose the 2,000 mm length"),
        checks=(Check("pitch", "GT2_PITCH", frozenset({2.0}), "before ordering", "the listing",
                      "buy the part by another listing"),
                Check("width", "BELT_W", frozenset({6.0}), "before ordering", "the listing",
                      "buy the part by another listing"),
                Check("a piece meshes in the carriage clamp's teeth and the clamp closes on it (McMaster gives no "
                      "thickness; the clamp is drawn to Gates' 1.38)", "", frozenset({"closes"}), "on arrival",
                      "lay a 60 mm piece in the clamp and draw its screws down",
                      "it rides on the teeth or the clamp will not close: use the Gates LL-2GT-6")),
        not_this=("steel-cored PU belt", "MXL, T2 or HTD belt"), verified="distributor page"),
    Record(
        "pulley_gt2_20t", "Motion", "GT2 (2GT) pulley, 20 teeth, 5 mm bore, 6 mm belt, two flanges, hub with set screws",
        "standard", "GT2 20T 5 mm bore 6 mm belt, two flanges", maker="Olimex", maker_pn="GT2-5T20-6MM",
        used_by=("PULLEY_TEETH", "PULLEY_PD", "PULLEY_HUB_D", "PULLEY_HUB_L", "PULLEY_HUB_L_MAX", "PULLEY_FLANGE_D",
                 "PULLEY_FLANGE_D_MAX"),
        primary=digikey("1188-GT2-5T20-6MM-ND", "https://www.digikey.com/en/products/detail/olimex-ltd/GT2-5T20-6MM/21662519",
                        "$0.93 each", "10", notes="read once; a re-read was refused (403)"),
        checks=(Check("hub length (16 mm overall)", "PULLEY_HUB_L_MAX", (None, 7.0), "on arrival", "calipers",
                      "a longer hub: turn the pulley hub outward, or shorten the hub with a file"),
                Check("flange diameter", "PULLEY_FLANGE_D_MAX", (None, 18.0), "on arrival", "calipers",
                      "a larger flange rubs the guard: use the listed pulley"),
                Check("grub screws M3 (an M4 grub needs a 2 mm key not in the tool list)", "", frozenset({"M3"}),
                      "on arrival", "try the 1.5 mm key",
                      "M4 grubs: add a 2 mm hex key")),
        verified="distributor page"),
    Record(
        "bearing_625zz", "Motion", "625ZZ bearing (5 x 16 x 5, two metal shields)", "standard", "ISO 15 625-2Z",
        used_by=("BRG_OD", "BRG_W", "SHAFT_D"),
        primary=digikey("1188-BEARING-625ZZ-ND", "https://www.digikey.com/en/products/detail/olimex-ltd/BEARING-625ZZ/21662104",
                        "$0.81 each", "219", notes="Olimex; read once; a re-read was refused (403)"),
        not_this=("F625ZZ (flanged)", "625-2RS (sealed)"), verified="datasheet"),
    Record(
        "idler_shaft", "Motion", "5 mm ground shaft, slip fit in a 625 bearing, 50 mm, cut to 43 mm", "standard",
        "5 mm round shaft g6..h8",
        used_by=("SHAFT_D",),
        primary=mcmaster("1327K509", "$4.72 each", notes="12L14 steel, 5 mm -0.005/0, 50 long"),
        checks=(Check("cut length", "", (43.0, 45.0), "on arrival", "cut and deburr",
                      "cut it again: shorter leaves the coupler too little shaft, longer touches the encoder's spigot"),
                Check("slides into the bearings by hand", "", frozenset({"slides"}), "on arrival", "try it",
                      "polish the shaft with fine paper in a drill until it slides")),
        verified="distributor page", note="Oil it: plain carbon steel."),
    Record(
        "coupler", "Motion", "Aluminium beam coupling 5 x 6 mm, set screws, 16-26 mm diameter, 20-28 mm long", "catalogue",
        "McMaster-Carr 4147N156 spiral-cut beam coupling, 6 x 5 mm, 19.1 x 25.4", drawing="https://www.mcmaster.com/4147N156",
        drawing_read=READ,
        equivalents=(Equivalent("Ruland PSMR19-6-5-A", "four-beam, 19.1 x 22.9: grips 6.4 of the shortest encoder shaft"),
                     Equivalent("McMaster-Carr 2463K4", "clamp-on, 20 x 28")),
        used_by=("COUPLER_D", "COUPLER_L"),
        primary=mcmaster("4147N156", "$61.47 each"),
        checks=(Check("diameter", "COUPLER_D", (None, 26.0), "on arrival", "calipers",
                      "a fatter coupling touches the pod: use the listed one"),
                Check("length", "COUPLER_L", (20.0, 28.0), "on arrival", "calipers",
                      "shorter or longer: it must still grip 6 mm of each shaft between the plate and the bracket; else"
                      " use the listed one")),
        not_this=("jaw coupling", "5 x 6.35 mm coupling"), verified="distributor page",
        note="Centre it between the shaft ends.",
        budget=Budget(
            "ServoCity / goBILDA 4002-0005-0006 flexible clamping shaft coupler, 5 mm to 6 mm bores, clear anodised "
            "aluminium, clamp screws and a set screw (no seller states its diameter or length)", "maker_pn",
            shop("RobotShop", "RB-Sct-1161", "https://www.robotshop.com/products/servocity-flexible-clamping-shaft-coupler-5mm-6mm",
                 "$6.99 each", "in stock", read=BUDGET_READ,
                 notes="ServoCity 4002-0005-0006 (ServoCity's own page: $6.99, in stock); RobotShop sells the encoder too"),
            "a published diameter and length: the record's two arrival checks are the only proof it fits the pod",
            "a builder who cannot return a part that fails its arrival checks",
            checks=(Check("each clamp grips 6 mm or more of its shaft, the shafts' ends clear of each other", "",
                          (6.0, None), "on arrival", "slide it onto both shafts on the bench and look through its slot",
                          "less: use the McMaster-Carr 4147N156"),))),
    Record(
        "encoder", "Motion", "38 mm incremental encoder, 6 mm shaft, 600 P/R, A and B, NPN open collector, 5-24 V", "maker_pn",
        "trade model E38S6G5-600B-G24N; catalogue part RobotShop RB-Smh-06 (ShangHai Mujie)", maker="ShangHai Mujie",
        maker_pn="E38S6G5-600B-G24N",
        used_by=("ENC_D", "ENC_L", "ENC_SHAFT_D", "ENC_SHAFT_L", "ENC_LEAD_D", "ENC_FACE_PCD_RANGE", "ENC_FACE_HOLE_ANGLES",
                 "ENC_BODY_D_MIN", "ENC_BODY_D_MAX", "ENC_BODY_L_MAX", "ENC_SHAFT_L_RANGE", "ENC_PPR", "ENC_LEAD_D_MAX",
                 "ENC_OUTLET_CLOCK", "ENC_OUTLET_H_RANGE", "ENC_OUTLET_IN_RANGE", "ENC_GLAND_AF_MAX", "ENC_FACE_THREAD",
                 "parts.drive.encoder_ring"),
        primary=Source("RobotShop", "named_shop", "RobotShop", "RB-Smh-06",
                       "https://www.robotshop.com/products/rotary-encoder-600p-r-2-channel-6mm-npn", "2026-11-18", "$20.64",
                       "in stock"),
        second_seller=Source("Amazon", "marketplace", "Amazon", "B0FP59FRDJ", "https://www.amazon.com/dp/B0FP59FRDJ",
                           notes="WWZMDiB E38S6G5-600B-G24N; not opened here"),
        exception="McMaster sells none; Digi-Key's nearest, DFRobot SEN0230 (1738-1310-ND, 400 P/R, maker's page "
                  "https://www.dfrobot.com/product-1601.html), is 5 V only and does not publish its shaft datum, gland or "
                  "cord, and the pod and the plate are built round those (2026-11-29).",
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
                Check("each core's gauge: 26 to 30 AWG takes the Molex 43030-0010 contacts at J20", "",
                      frozenset({"26 AWG", "28 AWG", "30 AWG"}), "on arrival",
                      "read the print on the cord's jacket; with none, calipers across a stripped core's twisted "
                      "strands (26 AWG is about 0.5 mm, 24 AWG about 0.6)",
                      "24 to 20 AWG: crimp its four cores at J20 in Molex 43030-0007, of which the order has spares"),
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
                      "buy the part by another listing"),
                Check("counts cleanly on the 5 V rail (rated 5-24 V; it runs from the drive side's 5 V module): with SC_5V "
                      "measured 4.75-5.25 V at J21.1 and the encoder on J25 (VIN from the DC-DC), turn the shaft slowly by "
                      "hand one way, then back. A (J20.1) and B (J20.3) at the Edge input both switch on every count and "
                      "the count returns to where it started", "", frozenset({"counts cleanly"}), "on arrival",
                      "on the bench, before it goes in the pod: the Edge, the 5 V DC-DC and the encoder wired as the "
                      "harness has them, the count read in the app",
                      "buy a Mean Well SPBW03F-12 (24 to 12 V 3 W SIP8, Digi-Key 1866-4803-ND), lay it in the carrier's "
                      "empty front pocket and feed J25.1 and J25.3 from it in place of the 5 V pair")),
        verified="distributor page"),
    Record(
        "limit_switch", "Motion", "Omron SS-01GL2 roller-lever microswitch, SPDT, solder terminals", "maker_pn",
        "Omron (Aratas) SS-01GL2", maker="Omron / Aratas", maker_pn="SS-01GL2",
        equivalents=(Equivalent("SS-5GL2", "same body, 5 A contact"),),
        used_by=("SW_L", "SW_H", "SW_T", "SW_OP", "SW_FP", "SW_HOLE_SPACING", "SW_HOLE_D"),
        primary=digikey("39-SS-01GL2-ND", "https://www.digikey.com/en/products/detail/omron-electronics-inc-emc-div/SS-01GL2/369849",
                        "$4.72 each", "2,053", notes="read once, not re-read"),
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
        primary=digikey("1568-13329-ND", "", "$15.10 each", "about 390", notes="SparkFun 13329; read once, not re-read"),
        checks=(Check("bar length", "CELL_L", (80.0, 80.0), "on arrival", "calipers",
                      "a 75 mm bar's holes miss the plate: return it"),
                Check("an M4 pair and an M5 pair, both threaded, 5 and 20 mm from the ends", "", frozenset({"M4 + M5 threaded"}),
                      "on arrival", "try the screws",
                      "plain holes: return it (nothing here taps a thread)"),
                Check("the four leads' length as they come", "", (180.0, None), "on arrival", "tape measure",
                      "shorter: the DS2 board's header is out of reach; solder 28 AWG tails on and sleeve the joints")),
        not_this=("75 mm bars", "TAL220B"), verified="datasheet"),

    # --- Electronics ---------------------------------------------------------------------
    Record(
        "edge_board", "Electronics", "MaD Edge v0.3 board", "project", "project board: KiCad files on origin/main (models/mad_edge_v03)",
        used_by=("EDGE_MODEL", "EDGE_HOLES", "EDGE_PCB_T", "EDGE_PCB_T_RANGE"),
        checks=(Check("board thickness (it is carried by its underside on four bosses)", "EDGE_PCB_T", (1.6, 4.6),
                      "on arrival", "calipers",
                      "thicker than the file's 4.6: longer M3 screws in its four bosses"),),
        primary=Source("a PCB house", "named_shop", "the builder's PCB house", "",
                       notes="this repository's files, fabricated and assembled; its minimum panel (usually 5) is the order"),
        second_seller=Source("another PCB house", "named_shop", "another PCB house", "", notes="the same files"),
        exception="The project's own board: no distributor sells it; any PCB house builds it from the files."),
    Record(
        "ds2_addon", "Electronics", "DS2 Addon board", "project", "project board: Hardware/DS2Addon",
        primary=Source("a PCB house", "named_shop", "the builder's PCB house", "",
                       notes="this repository's files, fabricated and assembled; its minimum panel (usually 5) is the order"),
        second_seller=Source("another PCB house", "named_shop", "another PCB house", "", notes="the same files"),
        exception="The project's own board: no distributor sells it; any PCB house builds it from the files."),
    Record(
        "p2_edge", "Electronics", "Parallax P2 Edge module P2-EC (plain; NOT the P2-EC32MB)", "maker_pn", "Parallax P2-EC",
        maker="Parallax", maker_pn="P2-EC", used_by=("P2_CARD", "P2_TOP_ABOVE_PCB"),
        primary=digikey("149-P2-EC-ND", "https://www.digikey.com/en/products/detail/parallax-inc/P2-EC/13557324",
                        "$79.16 each", "1"),
        not_this=("P2-EC32MB (its PSRAM takes P40-P57 and cannot carry the P53/P55 control port)",),
        verified="distributor page",
        note="One maker: if Parallax stops, the P2 has no second maker and the firmware cannot move."),
    Record(
        "driver_tb6600", "Electronics", "TB6600 stepper driver module, DFRobot DRI0043", "maker_pn",
        "DFRobot DRI0043 (TB67S109AFTG; 96 x 71 x 37 over terminals)", maker="DFRobot", maker_pn="DRI0043",
        drawing="https://www.dfrobot.com/product-1547.html",
        used_by=("DRIVER_L", "DRIVER_W", "DRIVER_H", "DRIVER_RUN_A", "DRIVER_PEAK_A", "TB6600_BOX", "TB6600_TERMINAL_X",
                 "TB6600_ORDERS"),
        primary=digikey("DRI0043-ND", "https://www.digikey.com/en/products/result?keywords=DRI0043", "$20.00 each", "6"),
        checks=(Check("length, fins the long way (the bay's end posts stand 0.5 off each end)", "DRIVER_L", (None, 97.0),
                      "on arrival", "calipers",
                      "longer: pare the two end posts of the bay until it drops in"),
                Check("height over the fins and the cover", "DRIVER_H", (None, 38.5), "on arrival", "calipers",
                      "taller: it stands nearer the lid; check the lid seats before screwing it down"),
                Check("all terminals on one long face; a 0.5 A row on the case table", "", frozenset({"one face"}),
                      "on arrival", "look",
                      "terminals on two faces: the bay has one terminal lane; use the DFRobot"),
                Check("terminals facing you, fins down: which end of the row the six signal terminals (ENA, DIR, PUL) "
                      "are at, the motor's four and the supply's two beside them", "",
                      frozenset({"signal west", "signal east"}), "on arrival, before wiring",
                      "read the case's legend: signal on the left is the model's 'signal west', on the right 'signal "
                      "east'; tie each run to the driver on that order's saddles (README, 'Laying it')",
                      "the signal block between the other two: the bay's saddles are laid for neither order; use the "
                      "DFRobot")),
        verified="distributor page", note="Never set above the 1.0 A row."),

    # --- Power ---------------------------------------------------------------------------
    Record(
        "brick_24v", "Power", "Mean Well GST60A24-P1J, 24 V 60 W brick, LPS, 5.5 x 2.1 barrel plug", "maker_pn",
        "Mean Well GST60A24-P1J", maker="Mean Well", maker_pn="GST60A24-P1J",
        equivalents=(Equivalent("McMaster-Carr 3824N129", "24 V 2.71 A, IEC C14, 5.5 x 2.1 centre positive, LPS; its lead "
                                "and plug body are not published: hold them to the checks"),),
        used_by=("BRICK_LEAD", "PLUG_24V_L", "PLUG_24V_D", "PLUG_24V_MOST"),
        qty_buy="1", primary=digikey("1866-2152-ND", "https://www.digikey.com/en/products/detail/mean-well-usa-inc/GST60A24-P1J/7703715",
                        "$19.40 each", "0; 40 due 18-Dec-2026, 20 through the Marketplace"),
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
        not_this=("GST60A24-P1JR (right-angled plug)",), verified="datasheet"),
    Record(
        "dc_jack", "Power", "Panel DC jack Same Sky PJ-005A, 2.0 mm pin, 5/16-32 bushing, with nut and washer", "maker_pn",
        "Same Sky PJ-005A (rev 1.09 drawing)", maker="Same Sky", maker_pn="PJ-005A",
        equivalents=(Equivalent("Switchcraft 722A", "second maker; Digi-Key SC1049-ND"),),
        used_by=("DC_JACK_BUSH", "DC_JACK_FLANGE", "DC_JACK_BEHIND", "DC_JACK_NUT", "DC_JACK_WASHER", "DC_JACK_BODY_D",
                 "DC_JACK_Z"),
        primary=digikey("CP-5-ND", "https://www.digikey.com/en/products/detail/same-sky-formerly-cui-devices/PJ-005A/165838",
                        "$3.13 each", "16,048", notes="read once, not re-read"),
        checks=(Check("behind the flange to the lug tips (the rear-right bay's clearance)", "DC_JACK_BEHIND[2]", (15.0, 16.0),
                      "on arrival", "calipers",
                      "longer lugs: bend each tip down 2 mm before soldering"),),
        verified="datasheet", note="Hold the lugs while tightening the nut."),
    Record(
        "estop", "Power", "Schneider XB5AS8445 E-stop, 40 mm red, turn to release, 1 NO + 1 NC", "maker_pn",
        "Schneider Electric XB5AS8445", maker="Schneider Electric", maker_pn="XB5AS8445",
        used_by=("ESTOP_BEHIND", "ESTOP_HEAD", "ESTOP_CUT_D", "ESTOP_KEY_W", "ESTOP_KEY_FLAT", "XB5_BEHIND",
                 "XB5_BEHIND_MAX", "XB5_BODY", "XB5_PANEL"),
        primary=digikey("4008-XB5AS8445-ND", "https://www.digikey.com/en/products/detail/schneider-electric/XB5AS8445/16614258",
                        "$121.28 each", "25", notes="read once, not re-read"),
        checks=(Check("depth behind the panel's rear face, contact blocks on", "XB5_BEHIND", (None, 55.0), "on arrival",
                      "calipers",
                      "deeper (a second contact row is 66.6): it does not fit the bay; use one row of blocks"),),
        verified="datasheet",
        budget=Budget(
            "Fuji Electric AR22V0R-01R (22 mm emergency stop, twist to release, 40 mm red mushroom, 1 NC, plastic base "
            "and bezel) with a Fuji AR9B290 1 NO contact block snapped on beside the NC in the first tier. Fuji's drawing: "
            "fixing hole 22.3 with a 3.2 key notch 24.1 across (the bevel's 22.5 cut, 3.2 key and 24.1 flat), panel 1-6, "
            "body 30 x 44 behind the panel, 40 deep with one tier of blocks (60 with two), head 31 proud of the panel",
            "maker_pn",
            automationdirect("AR22V0R-01R + AR9B290", "https://www.automationdirect.com/pn/AR22V0R-01R",
                             "$26.00 + $7.75", "backordered, earliest 12/11/2026", read=BUDGET_READ,
                             notes="the block: https://www.automationdirect.com/pn/AR9B290; both UL Listed E44592"),
            "Schneider's metal XB5 build and look; the head stands 31 proud of the panel, not 39.5",
            "a builder whose machine must carry the named Schneider device, or who cannot wait for the backorder",
            listing="UL Listed E44592, CSA LR20479; UL 508, CSA C22.2 No 14, EN 60947-5-1; every NC contact positive "
                    "opening; AC-15 24 V 6 A, DC-13 24 V 1 A (AutomationDirect's Fuji 22 mm E-stop sheet)",
            checks=(Check("the NO block sits beside the NC block in the first tier (two tiers stand 60 behind the panel)", "",
                          frozenset({"one tier"}), "on arrival", "snap the AR9B290 on beside the AR22V0R's own NC block",
                          "it only fits behind the NC: return the block; the E-stop's NO is the firmware's sense, so "
                          "order the Schneider XB5AS8445"),
                    Check("body behind the panel, along its terminal row (Fuji's drawing: 44)", "", (None, 44.0),
                          "on arrival", "calipers", "longer: it meets the bay's floor; return it, or use the XB5AS8445"),
                    Check("the yellow ZBY9101 legend lies under the locking nut in front of the panel, clamped all round",
                          "", frozenset({"clamped"}), "on arrival", "fit the E-stop with the legend through the bevel",
                          "the nut does not cover its bore: use Fuji's own legend plate, AutomationDirect AR9P719-5A "
                          "(yellow, 'EMERGENCY STOP', $10.50; its diameter is not published: hold it to the legend's checks)"),
                    Check("the UL mark on the body and on the contact block", "", frozenset({"UL"}), "on arrival", "look",
                          "no mark: return it"),
                    Check("pressed, the motor's power drops and the E-stop sense (J13) reads pressed; released, the motor "
                          "stays unpowered until RESET", "", frozenset({"latches"}), "after assembly",
                          "press the E-stop with the motor holding; read J13 in the app; twist to release; try to jog; "
                          "press RESET; jog again",
                          "the motor runs before RESET, or J13 does not change: switch off at the rocker and check the "
                          "blocks' wiring against the relay chain")))),
    Record(
        "estop_legend", "Power", "Schneider ZBY9101 yellow 60 mm legend", "maker_pn", "Schneider Electric ZBY9101",
        maker="Schneider Electric", maker_pn="ZBY9101",
        used_by=("ESTOP_LEGEND_D", "ESTOP_LEGEND_T", "ESTOP_LEGEND_T_RANGE", "ESTOP_LEGEND_BORE", "ESTOP_LEGEND_BORE_RANGE"),
        primary=digikey("4008-ZBY9101-ND", "", "$3.00 each", "2", notes="listed as a blank yellow legend"),
        checks=(Check("thickness (the E-stop clamps it with the 3 mm wall, 6 in all at the most)", "ESTOP_LEGEND_T", (0.5, 3.0),
                      "on arrival", "calipers",
                      "thicker: the E-stop's nut has no thread left; leave the legend off and print the disc in yellow at 1 mm"),
                Check("bore (it hangs on the E-stop's thread under the collar)", "ESTOP_LEGEND_BORE", (22.0, 26.0), "on arrival",
                      "calipers",
                      "smaller: ream it to 22.5; larger: it still hangs under the collar, centre it by eye")),
        verified="distributor page", note="Without one: print the disc in yellow."),
    Record(
        "reset_button", "Power", "Schneider XB5AA61 blue push button, 1 NO (RESET)", "maker_pn", "Schneider Electric XB5AA61",
        maker="Schneider Electric", maker_pn="XB5AA61",
        used_by=("RESET_BEHIND", "RESET_CUT_D", "RESET_HEAD_H", "XB5_BEZEL_D", "XB5_BEHIND", "XB5_BEHIND_MAX"),
        primary=digikey("4008-XB5AA61-ND", "https://www.digikey.com/en/products/detail/schneider-electric/XB5AA61/16612475",
                        "$28.30 each", "4"),
        checks=(Check("depth behind the panel's rear face, contact block on", "XB5_BEHIND", (None, 55.0), "on arrival",
                      "calipers",
                      "deeper: it does not fit the bay; use one contact block"),
                Check("bezel diameter on the panel (Schneider's sheet: 28.5)", "XB5_BEZEL_D", (27.5, None), "on arrival",
                      "calipers",
                      "smaller: the hole's flat roof corners show; print a trim ring")),
        verified="datasheet",
        budget=Budget(
            "Fuji Electric AR22F0R-10SZA (22 mm flush momentary push button, 1 NO, blue, metal bezel: AutomationDirect "
            "titles it '30mm head' and its drawing reads 32.0; fixing hole 22.3 +0.4/0, panel 1-6 mm)",
            "maker_pn",
            automationdirect("AR22F0R-10SZA", "https://www.automationdirect.com/adc/shopping/catalog/pushbuttons_-z-_"
                             "switches_-z-_indicators/pushbuttons/ar22f0r-10sza", "$12.50 each", "backordered",
                             notes="made in Japan; UL Listed E44592, CSA LR20479"),
            "Schneider's XB5 build and look beside the E-stop; the Fuji's blue is lighter, and its head stands 12 "
            "proud of the panel (the XB5's 9)",
            "a builder wiring RESET into a certified safety-relay reset circuit that names its device",
            listing="UL Listed E44592, CSA LR20479; UL 508, CSA C22.2 No 14, EN 60947-5-1 (AutomationDirect's Fuji sheet)",
            checks=(Check("bezel diameter on the panel (the re-arm label begins 16.25 from the button's axis)", "",
                          (None, 32.0), "on arrival", "calipers",
                          "larger: it covers the debossed re-arm label; return it, or use the XB5AA61"),
                    Check("body behind the panel, across its terminal screws (Fuji's drawing: 32)", "", (None, 32.0),
                          "on arrival", "calipers", "wider: it meets the bay's wall; return it, or use the XB5AA61"),
                    Check("body behind the panel, along its terminal row (Fuji's drawing: 44)", "", (None, 44.0),
                          "on arrival", "calipers", "longer: it meets the bay's floor; return it, or use the XB5AA61"),
                    Check("the UL mark on the body or the contact block", "", frozenset({"UL"}), "on arrival", "look",
                          "no mark: return it"),
                    Check("after the E-stop is pressed and released, the motor stays unpowered until RESET is pressed (a "
                          "RESET stuck closed would defeat K1's latch)", "", frozenset({"stays off"}), "after assembly",
                          "press and release the E-stop; try to jog; press RESET; jog again",
                          "the motor runs before RESET: switch off at the rocker and replace the button")))),
    Record(
        "rocker", "Power", "E-Switch RA1113112R rocker switch (power)", "maker_pn", "E-Switch RA1113112R",
        maker="E-Switch", maker_pn="RA1113112R",
        equivalents=(Equivalent("Wurth 471001264143", "same cut-out"),), used_by=("ROCKER_CUT", "ROCKER_BODY", "ROCKER_BEZEL"),
        primary=digikey("EG5619-ND", "https://www.digikey.com/en/products/detail/e-switch/RA1113112R/3778055",
                        "$0.64 each", "8,136", notes="read once, not re-read"),
        checks=(Check("snap-in cut-out width", "ROCKER_CUT[0]", (19.2, 19.6), "before ordering", "the maker's drawing",
                      "buy the part by another listing"),
                Check("snap-in cut-out height, the maker's 13.0 or more", "ROCKER_CUT[1]", (13.0, None), "before ordering",
                      "the maker's drawing",
                      "buy the part by another listing")),
        verified="datasheet", note="4.8 mm tabs."),
    Record(
        "relay_k1", "Power", "Finder 38.52.7.024.0050 relay (K1)", "maker_pn", "Finder 38.52.7.024.0050", maker="Finder",
        maker_pn="38.52.7.024.0050", used_by=("K1_SIZE",),
        primary=digikey("2066-38.52.7.024.0050-ND",
                        "https://www.digikey.com/en/products/detail/finder-relays-inc/38-52-7-024-0050/10055815",
                        "$24.69 each", "789", notes="read once, not re-read"),
        verified="distributor page"),
    Record(
        "din_rail", "Power", "TS35 x 7.5 slotted DIN rail, 45 mm", "standard", "IEC / EN 60715 TH 35-7.5, slotted, 1 mm steel",
        qty_buy="cut 45 mm from a 250 mm length", used_by=("DIN_RAIL", "DIN_RAIL_SCREW_X", "DIN_RAIL_SLOT"),
        primary=digikey("277-1207639-ND", "", "$4.79 each", "2,190", unit="250 mm length",
                        notes="Phoenix Contact 1207639 NS 35/7,5 PERF"),
        checks=(Check("slots 6.3 x 18 on a 25 mm pitch, else drill two holes 25 apart", "DIN_RAIL_SLOT[2]", frozenset({25.0}),
                      "on arrival", "calipers",
                      "another pitch: drill two 3.4 mm holes 25 apart in the rail's web"),),
        verified="distributor page"),
    Record(
        "fuse_terminal", "Power", "Fuse terminal 5 x 20 for DIN rail, Phoenix UT 4-HESI (5X20), not LED", "maker_pn",
        "Phoenix Contact 3046032", maker="Phoenix Contact", maker_pn="3046032", used_by=("F1_SIZE",),
        primary=digikey("277-2034-ND", "https://www.digikey.com/en/products/detail/phoenix-contact/3046032/2051197",
                        "$5.83 at 1", "12,773", notes="packaging 'Box', box quantity not stated"),
        not_this=("UT 4-HESI LED variants",), verified="distributor page"),
    Record(
        "fuse_f1", "Power", "Fuse 5 x 20 mm T3.15A 250 V (F1)", "standard", "IEC 60127-2/3 time-lag T3.15A",
        maker="Littelfuse", maker_pn="02183.15MXP",
        primary=digikey("F1754-ND", "", "$1.56 each", "12,793", notes="read once, not re-read"),
        checks=(Check("end cap reads T, not F", "", frozenset({"T"}), "on arrival, before wiring", "read the cap",
                      "a fast (F) fuse blows on the driver's inrush: get the T"),),
        verified="distributor page"),
    Record(
        "fuse_f2", "Power", "Fuse 5 x 20 mm T2A 250 V (F2)", "standard", "IEC 60127-2/3 time-lag T2A",
        maker="Littelfuse", maker_pn="0218002.MXP",
        primary=digikey("F1746-ND", "", "$1.56 each", "13,782", notes="read once, not re-read"),
        checks=(Check("end cap reads T, not F", "", frozenset({"T"}), "on arrival, before wiring", "read the cap",
                      "a fast (F) fuse blows on the DC-DC's inrush: get the T"),),
        verified="distributor page"),
    Record(
        "r_inrush", "Power", "Resistor 2.2 ohm 3 W wirewound, non-flammable (inrush)", "maker_pn", "Vishay AC03000002208JAC00",
        maker="Vishay", maker_pn="AC03000002208JAC00",
        equivalents=(Equivalent("Vishay Dale RS02B2R200FE12", "another wirewound body"),), used_by=("R_INRUSH",),
        primary=digikey("749-AC03000002208JAC00CT-ND", "", "$1.02 each", "1,792",
                        notes="read once, not re-read; body 13.0 x 4.8; 23-week maker lead time past the stock"),
        checks=(Check("body length", "R_INRUSH[0]", (None, 16.0), "on arrival, before wiring", "calipers",
                      "longer: it does not lie between its two saddles; use the listed part"),
                Check("body diameter", "R_INRUSH[1]", (None, 6.0), "on arrival, before wiring", "calipers",
                      "fatter: it stands off its saddles; use the listed part")),
        verified="datasheet"),
    Record(
        "r_2k2", "Power", "Resistor 2.2 kohm 0.6 W metal film", "maker_pn", "Vishay MRS25000C2201FCT00", maker="Vishay",
        maker_pn="MRS25000C2201FCT00", equivalents=(Equivalent("TE LR1F2K2", "another maker"),),
        qty_buy="1", primary=digikey("BC4060CT-ND", "", "$0.25 each", "4,085", notes="read once, not re-read"),
        verified="distributor page"),
    Record(
        "dcdc_5v", "Power", "DC-DC 24 to 5 V isolated regulated, 3 W SIP8", "maker_pn", "Mean Well SPBW03F-05",
        maker="Mean Well", maker_pn="SPBW03F-05",
        equivalents=(Equivalent("Traco TMR 3-2411", "same SIP8 pin-out"),
                     Equivalent("RECOM RS3-2405S", "only after the bench check")),
        used_by=("DCDC_5V", "DCDC_PIN_ROW", "DCDC_PIN_L", "DCDC_PINS"),
        primary=digikey("1866-4802-ND", "https://www.digikey.com/en/products/result?keywords=SPBW03F-05",
                        "$8.25 each", "6,772", notes="read once, not re-read"),
        checks=(Check("body length", "DCDC_5V[0]", (21.3, 22.3), "on arrival", "calipers",
                      "use one of the three listed makers' parts: the carrier's fences are cut for this body"),
                Check("body thickness", "DCDC_5V[1]", (None, 9.7), "on arrival", "calipers",
                      "use one of the three listed makers' parts"),
                Check("body height", "DCDC_5V[2]", (None, 11.6), "on arrival", "calipers",
                      "use one of the three listed makers' parts"),
                Check("pin row from the marked face", "DCDC_PIN_ROW", (3.2, 3.5), "on arrival", "calipers",
                      "use one of the three listed makers' parts: the pins would miss their leads' lane"),
                Check("output on the bench", "", (4.75, 5.25), "on arrival, before wiring", "meter at 24 V in",
                      "the line driver and the encoder are at risk: do not wire it in; return it")),
        verified="datasheet",
        note="The one module on the drive side: 5 V into J21.1 for the line driver and into J25.1 for the encoder."),
    Record(
        "wago_221_413", "Power", "WAGO 221-413 lever connector", "maker_pn", "WAGO 221-413", maker="WAGO", maker_pn="221-413",
        equivalents=(Equivalent("McMaster-Carr 8904T12", "three 24-12 AWG, orange lever, made in Germany, maker not named; "
                                "18.8 x 8.4 x 18.6 on its drawing (read once): hold it to the checks"),),
        used_by=("WAGO_221", "WAGO_221_MOST", "WAGO_LEVER", "WAGO_LEVER_MOST"),
        checks=(Check("width across the three entries (WAGO's sheets give 18.7 and 18.8)", "WAGO_221[0]", (18.7, 18.8),
                      "on arrival", "calipers",
                      "a copy of another size does not stand in the holder: use genuine WAGO 221-413"),
                Check("an open lever stands this far out of its face", "WAGO_LEVER", (None, 13.5), "on arrival", "calipers",
                      "further: lift the holder out on its two screws to open that lever")),
        primary=digikey("2946-221-413-ND", "", "$0.76 each", "414,898", notes="read once, not re-read"),
        not_this=("221-413 copies of another size",), verified="datasheet"),

    # --- Host link -----------------------------------------------------------------------
    Record(
        "ctrl_adapter", "Host link", "Adafruit 5335 CP2102N Friend, USB-C (CTRL)", "maker_pn", "Adafruit product 5335",
        maker="Adafruit", maker_pn="5335",
        used_by=("CTRL_ADAPTER", "CTRL_HOLES", "USB_C_AXIS_ABOVE_PCB", "USB_C_SOCKET", "USB_C_MOUTH", "USB_C_OPEN", "HOST_AXIS_BAND"),
        primary=digikey("1528-5335-ND", "", "$5.95 each", "1,436", notes="read once, not re-read"),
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
        primary=digikey("32201-ND", "https://www.digikey.com/en/products/detail/parallax-inc/32201/1774508",
                        "$21.58 each", "41", notes="read once, not re-read; the page does not state Rev E or Micro-B"),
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
        equivalents=(Equivalent("McMaster-Carr 3104N34", "ten loose 24 AWG male/male cords with 0.025 in machine pins, "
                                "30 cm, mixed colours: four of them make the run"),),
        qty_buy="1", primary=digikey("1528-1965-ND", "", "$3.95 each", "1,369", notes="read once, not re-read"),
        verified="distributor page", note="Any 2.54 mm M/M jumper ribbon 200 mm or longer will do."),

    # --- Wiring --------------------------------------------------------------------------
    Record(
        "shielded_6x28", "Wiring", "Shielded cable 6 x 28 AWG foil + drain, 3.25 mm (the force cable)", "maker_pn",
        "Alpha Wire 78106 (EcoCable Mini)", maker="Alpha Wire", maker_pn="78106 SL199", qty_buy="5 ft, by the foot",
        used_by=("SIGNAL_CABLE_D", "SIGNAL_CABLE_BEND"),
        primary=digikey("216-78106SL199-DS-ND", "https://www.digikey.com/en/products/detail/alpha-wire/78106-SL199/4989270",
                        "$7.56/ft at 1, $6.754/ft at 5 ($33.77)", "4,842 ft", unit="foot", read=REREAD),
        checks=(Check("outside diameter", "SIGNAL_CABLE_D", (None, 3.5), "before ordering",
                      "a substitute: 5 or more cores 28-26 AWG, overall shield with drain",
                      "buy the part by another listing"),),
        verified="datasheet"),
    Record(
        "wire_24awg", "Wiring",
        "Hook-up wire 24 AWG 7/32 stranded, thin insulation, at most 1.30 mm over the insulation, four colours",
        "maker_pn", "Alpha Wire 6712 (EcoWire: 24 AWG 7/32 tinned copper, mPPE insulation, 0.043 +/- 0.002 in over it, 600 V)",
        maker="Alpha Wire", maker_pn="6712",
        drawing="https://www.alphawire.com/products/wire/ecogen/ecowire/6712", drawing_read=SIGNAL_READ,
        used_by=("HOOKUP_D",),
        qty_buy="4 x 25 ft lengths, one each of black, green, red and white",
        primary=mcmaster("6450T23", "$9.75 per 25 ft length ($0.39 per ft)", unit="25 ft length", read=SIGNAL_READ,
                         notes="thin-insulation lead wire, Alpha Wire 6712, 7/32, 0.04 in OD; choose the colour and "
                               "the 25 ft length on the page"),
        checks=(Check("insulation diameter", "HOOKUP_D[0.25]", (None, 1.30), "before ordering", "the maker's page",
                      "buy the part by another listing"),),
        not_this=("UL 1007 24 AWG (1.5 mm over the insulation)", "silicone wire"), verified="maker's page",
        note="Each run's cores take the colours the harness table gives them, spread so that no colour's 7.6 m runs "
             "out. In the 5- and 6-core runs (W10, W11h) two cores share a colour and are told apart by their housing "
             "positions."),
    Record(
        "wire_22awg", "Wiring", "Hook-up wire UL1007 22 AWG stranded, red and black", "standard", "UL style 1007 22 AWG",
        used_by=("HOOKUP_D",), qty_buy="2 x 25 ft spools, one red and one black",
        primary=mcmaster("8054T13", "$3.91 per 25 ft spool", unit="25 ft spool", read=REREAD,
                         notes="7/30, AWM 1007/1569, 0.06 in OD; choose the colour on the page"),
        checks=(Check("insulation diameter", "HOOKUP_D[0.34]", (None, 1.6), "before ordering", "the listing",
                      "buy the part by another listing"),),
        verified="distributor page",
        budget=Budget(
            "Adafruit 3068 (red) and 2976 (black) 22 AWG stranded hook-up wire, 25 ft spools: UL AWM 1007, 300 V, 80 C, "
            "1.6 OD (Adafruit's page)", "maker_pn",
            digikey("1528-3068-ND + 1528-1753-ND", "", "$2.95 red + $2.95 black", "red 4, black 47",
                    unit="pair of 25 ft spools, one red and one black",
                    read=BUDGET_READ, notes="red: 18-week lead time past the stock"),
            "McMaster's next-day stock: Digi-Key holds four red spools",
            "a builder who cannot wait 18 weeks if the red is gone",
            qty_buy="1 pair of 25 ft spools, one red and one black")),
    Record(
        "wire_18awg", "Wiring", "Hook-up wire UL1007 18 AWG stranded, red, black, green", "standard", "UL style 1007 18 AWG",
        used_by=("HOOKUP_D",), qty_buy="3 x 25 ft spools, one each of red, black and green",
        primary=mcmaster("8054T15", "$6.24 per 25 ft spool", unit="25 ft spool", read=REREAD,
                         notes="16/30, AWM 1007/1569, 0.08 in OD; choose the colour on the page"),
        checks=(Check("insulation diameter", "HOOKUP_D[0.75]", (None, 2.3), "before ordering", "the listing",
                      "buy the part by another listing"),),
        verified="distributor page", note="Green-yellow is not required.",
        budget=Budget(
            "the same wire in red and black only: the frame bond (W13) in black, marked by its ID flag", "standard",
            mcmaster("8054T15", "$6.24 per 25 ft spool", unit="25 ft spool", read=REREAD,
                     notes="16/30, AWM 1007/1569, 0.08 in OD; choose the colour on the page"),
            "the green that marks the frame bond apart from the 0 V cores",
            "a builder who wants the bond told apart by colour",
            qty_buy="2 x 25 ft spools, one red and one black")),
    Record(
        "microfit_4", "Wiring", "Molex Micro-Fit 3.0 receptacle housing, 2 x 2, 43025-0400", "maker_pn", "Molex 43025-0400",
        maker="Molex", maker_pn="43025-0400",
        primary=digikey("WM1784-ND", "", "$0.42 each", "206,168"),
        verified="distributor page", note="Edge J5 to J8."),
    Record(
        "microfit_6", "Wiring", "Molex Micro-Fit 3.0 receptacle housing, 2 x 3, 43025-0600", "maker_pn", "Molex 43025-0600",
        maker="Molex", maker_pn="43025-0600",
        primary=digikey("WM1785-ND", "", "$0.51 each", "146,671"),
        verified="distributor page", note="Edge J4 and J9."),
    Record(
        "microfit_10", "Wiring", "Molex Micro-Fit 3.0 receptacle housing, 2 x 5, 43025-1000", "maker_pn", "Molex 43025-1000",
        maker="Molex", maker_pn="43025-1000",
        primary=digikey("WM1787-ND", "", "$0.75 each", "61,547"),
        verified="distributor page"),
    Record(
        "microfit_1x3", "Wiring", "Molex Micro-Fit 3.0 receptacle housing, 1 x 3, 43645-0300", "maker_pn", "Molex 43645-0300",
        maker="Molex", maker_pn="43645-0300",
        primary=digikey("WM1846-ND", "", "$0.42 each", "154,532"),
        verified="distributor page"),
    Record(
        "microfit_female_20_24", "Wiring", "Molex Micro-Fit 3.0 female crimp terminal, 20-24 AWG", "maker_pn",
        "Molex 43030-0007", maker="Molex", maker_pn="43030-0007", qty_buy="40",
        primary=digikey("WM1837-ND", "", "$0.20 at 1, $0.171 at 10, $0.1608 at 25, $0.153 at 50, $0.1456 at 100",
                        "983,889", read=SIGNAL_READ),
        not_this=("43030-0010 (26-30 AWG)",), verified="distributor page",
        note="On every hook-up core (24 AWG) in a Micro-Fit housing."),
    Record(
        "microfit_female_26_30", "Wiring", "Molex Micro-Fit 3.0 female crimp terminal, 26-30 AWG", "maker_pn",
        "Molex 43030-0010", maker="Molex", maker_pn="43030-0010", qty_buy="15",
        primary=digikey("WM1838-ND", "", "$0.20 at 1, $0.171 at 10, $0.1608 at 25, $0.153 at 50, $0.1456 at 100",
                        "172,185", read=SIGNAL_READ),
        not_this=("43030-0007 (20-24 AWG)",), verified="distributor page",
        note="On a cable's own cores: the force cable's 28 AWG at J9, the encoder cord's at J20 (its arrival check "
             "reads their gauge)."),
    Record(
        "sl_housing", "Wiring", "Molex SL housing 50-57-9402 (Edge J2)", "maker_pn", "Molex 50-57-9402", maker="Molex",
        maker_pn="50-57-9402",
        primary=digikey("WM2900-ND", "", "$0.32 each", "84,448"),
        verified="distributor page"),
    Record(
        "sl_contact", "Wiring", "Molex SL crimp contact 16-02-0103 (Edge J2)", "maker_pn", "Molex 16-02-0103", maker="Molex",
        maker_pn="16-02-0103", qty_buy="5",
        primary=digikey("WM2512-ND", "", "$0.25 at 1, $0.212 at 10", "225,890", read=BUDGET_READ),
        verified="distributor page"),
    Record(
        "dupont_1x3", "Wiring", "2.54 mm crimp housing 1 x 3", "maker_pn", "Harwin M20-1060300", maker="Harwin",
        maker_pn="M20-1060300",
        primary=digikey("952-2228-ND", "", "$0.15 each", "19,197"),
        verified="distributor page", note="Do not mix a kit's contacts with Harwin housings."),
    Record(
        "dupont_1x4", "Wiring", "2.54 mm crimp housing 1 x 4", "maker_pn", "Harwin M20-1060400", maker="Harwin",
        maker_pn="M20-1060400",
        primary=digikey("952-2229-ND", "", "$0.22 each", "35,795"),
        verified="distributor page", note="Do not mix a kit's contacts with Harwin housings."),
    Record(
        "dupont_1x5", "Wiring", "2.54 mm crimp housing 1 x 5", "maker_pn", "Harwin M20-1060500", maker="Harwin",
        maker_pn="M20-1060500",
        primary=digikey("952-2230-ND", "", "$0.24 each", "0; 1,000 due 02-Feb-2027"),
        verified="distributor page", note="Do not mix a kit's contacts with Harwin housings. Order it first: back-ordered."),
    Record(
        "dupont_contact", "Wiring", "2.54 mm crimp contact, female", "maker_pn", "Harwin M20-1160042", maker="Harwin",
        maker_pn="M20-1160042", qty_buy="25",
        primary=digikey("952-M20-1160042CT-ND", "", "$0.10 at 1, $0.08 at 25", "231,824"),
        verified="distributor page", note="Sleeve 28 AWG cores."),
    Record(
        "quick_connect", "Wiring", "Quick-connect receptacle 0.187 x 0.032 in, fully insulated, 22-18 AWG, red", "maker_pn",
        "TE 2-520193-2", maker="TE Connectivity", maker_pn="2-520193-2",
        primary=digikey("A27806CT-ND", "", "$0.31 at 1", "156,343"),
        not_this=("0.020 in tab quick-connect", "barrel-insulated quick-connect"), verified="distributor page"),
    Record(
        "butt_splice", "Wiring", "Butt splice 22-16 AWG, red", "maker_pn", "TE 320559", maker="TE Connectivity", maker_pn="320559",
        equivalents=(Equivalent("McMaster-Carr 7227K22", "nylon, fully insulated, 22-18 AWG, red"),),
        primary=digikey("A1069-ND", "https://www.digikey.com/en/products/detail/te-connectivity-amp-connectors/320559/20588",
                        "$1.31 at 1, $1.115 at 10", "24,209"),
        verified="distributor page"),
    Record(
        "ferrule_025", "Wiring", "Ferrule DIN 46228-4, 0.25 mm2 (24 AWG), yellow", "standard",
        "DIN 46228-4 insulated, 0.25 mm2", maker="Phoenix Contact", maker_pn="3203037",
        primary=digikey("277-2183-ND", "", "$0.32 each", "77,897", read=SIGNAL_READ),
        verified="distributor page", note="Pull-test every 0.25."),
    Record(
        "ferrule_034", "Wiring", "Ferrule DIN 46228-4, 0.34 mm2 (22 AWG)", "standard", "DIN 46228-4 insulated, 0.34 mm2",
        maker="Phoenix Contact", maker_pn="3203066",
        primary=digikey("277-2160-ND", "", "$0.32 each", "122,706"),
        verified="distributor page"),
    Record(
        "ferrule_075", "Wiring", "Ferrule DIN 46228-4, 0.75 mm2 (18 AWG)", "standard", "DIN 46228-4 insulated, 0.75 mm2",
        maker="Phoenix Contact", maker_pn="3200519",
        primary=digikey("277-2186-ND", "https://www.digikey.com/en/products/detail/phoenix-contact/3200519/349935",
                        "$0.18 each", "74,657"),
        verified="distributor page"),
    Record(
        "heat_shrink_kit", "Wiring", "Heat-shrink 2:1 polyolefin assortment 1.5-6.5 mm", "standard", "UL 224 polyolefin 2:1",
        qty_buy="1", primary=mcmaster("7496K21", "$43.36 each", unit="45-piece assortment", notes="black, 1.3-19 mm before shrinking"),
        verified="distributor page",
        budget=Budget(
            "Qualtek Q2-F 2:1 flexible polyolefin, black, five single-size refill packs of 6 in pieces: 3/64 x 40, "
            "1/16 x 36, 3/32 x 32, 3/16 x 24 and 1/4 x 20 (Q2-F-RK1-...-01-6IN): from the sleeve over a 28 AWG core "
            "to the one over a butt splice", "maker_pn",
            digikey("Q2F2-KIT-ND + Q2F3-KIT-ND + Q2F4-KIT-ND + Q2F6-KIT-ND + Q2F7-KIT-ND",
                    "https://www.digikey.com/en/products/detail/qualtek/Q2-F-RK1-3-64-01-6IN-40/1692266",
                    "$1.80 + $1.73 + $2.06 + $1.98 + $1.61", "181, 164, 71, 66, 134", unit="set of five refill packs",
                    read=BUDGET_READ),
            "the sizes over 1/4 in, which nothing in the harness takes, and a stated UL listing (the pages give none)",
            "a builder who wants the larger sizes for other work",
            qty_buy="1")),
    Record(
        "heat_shrink_white", "Wiring", "Heat-shrink 2:1 polyolefin, white, 3/16 in (labels)", "standard",
        "SAE AMS-DTL-23053/5 class 1 polyolefin 2:1, 3/16 in, white", qty_buy="1 x 4 ft",
        primary=mcmaster("7856K142", "$4.19 each", unit="4 ft length", notes="order by 7856K142: 7856K264 is the colour family"),
        verified="distributor page"),
    Record(
        "ring_terminal", "Wiring", "Ring terminal #10 / M5, 22-18 AWG, red", "maker_pn", "Panduit PV18-10R", maker="Panduit",
        maker_pn="PV18-10R",
        equivalents=(Equivalent("McMaster-Carr 7113K98", "#10, 22-18 AWG, red vinyl"),),
        primary=digikey("298-10080-ND", "", "$0.79 at 1", "15,518", notes="PV18-10R-CY: -CY is the packaging"),
        verified="distributor page"),
    Record(
        "tie_100", "Wiring", "Cable tie nylon, 4 in (102 mm) x 0.10 in (2.5 mm), 18 lbf, black", "standard",
        "MS3367-4 (SAE AS33671) nylon cable tie, 4 in x 0.10 in x 0.04 in, 18 lbf", used_by=("TIE_TUNNEL", "TIE_BRIDGE"),
        equivalents=(Equivalent("Panduit PLT1M-C0", "100 x 2.5, 18 lb, the tie the saddles' slots are drawn round"),),
        primary=mcmaster("7130K52", "$3.59 per pack of 100", 100, "pack of 100", read=REREAD,
                         notes="UV resistant, UL 62275 Type 21"),
        verified="distributor page"),
    Record(
        "tie_290", "Wiring", "Cable tie nylon 6.6, 290 x 3.6 mm", "maker_pn", "Panduit PLT3I-C0", maker="Panduit",
        maker_pn="PLT3I-C0", used_by=("TIE_TUNNEL",),
        equivalents=(Equivalent("McMaster-Carr 7130K727", "356 x 3.56 x 1.27, black, 40 lbf"),),
        primary=digikey("298-1052-ND", "", "$0.66 at 1, $0.568 at 100", "10,336"),
        checks=(Check("tie width 3.5-3.7 mm: the arches' tunnel takes the widest", "TIE_TUNNEL[0]", (3.7, None), "before ordering",
                      "the listing",
                      "buy the part by another listing"),),
        verified="distributor page", note="Two strap the TB6600 down through its four arches."),

    # --- Fasteners -----------------------------------------------------------------------
    _iso_screw("m2x16", "M2", 16, "91290A047", "$14.20 per pack of 100"),
    _iso_screw("m3x6", "M3", 6, "91290A111", "$11.59 per pack of 100",
               budget=Budget(
                   "ISO 4762 M3 x 6 made from an M3 x 8 out of the pack this build buys anyway, cut to 6 (it is "
                   "fully threaded, so the cut leaves thread to the head)", "standard", None,
                   "a factory tip: the cut tip is bright and needs chasing",
                   "a builder without a hacksaw, a file and a spare nut", cut_from="m3x8",
                   checks=(Check("length after the cut, under the head", "", (5.8, 6.0), "on arrival",
                                 "run a nut on past the mark, saw, file the end square, break its edge and run the nut "
                                 "off to chase the thread; calipers",
                                 "shorter: cut another"),))),
    _iso_screw("m3x8", "M3", 8, "91290A400", "$6.48 per pack of 100",
               notes="fully threaded: ISO 4762 M3 runs 18 of thread, more than its length"),
    _iso_screw("m3x10", "M3", 10, "91290A115", "$13.23 per pack of 100"),
    _iso_screw("m3x12", "M3", 12, "91290A500", "$5.87 per pack of 100",
               checks=(Check("rail counterbore under 4.0 deep: use M3 x 14 on the rail", "RAIL_CBORE[1]", (4.0, None),
                             "on arrival", "depth gauge on the rail",
                             "shallower: use M3 x 14 on the rail (McMaster-Carr 91290A600)"),)),
    _iso_screw("m3x16", "M3", 16, "91290A120", "$12.22 per pack of 100"),
    _iso_screw("m3x25", "M3", 25, "91290A125", "$17.78 per pack of 100",
               notes="18 mm of thread: the lug and the floor put 9.35 between head and nut, so it reaches"),
    _iso_screw("m3x45", "M3", 45, "91290A079", "$3.96 per pack of 25", pack=25,
               notes="18 mm of thread: the tie nut sits in its last 3.4", note="Any thread length."),
    Record(
        "dowel_3x32", "Fasteners", "Dowel pin 3 m6 x 32, hardened, black", "standard",
        "DIN 6325 / ISO 8734 3 m6 x 32, black oxide",
        primary=mcmaster("91595A138", "$12.05 per pack of 25", 25, "pack of 25", notes="52100 steel, HRC 52, bright"),
        checks=(Check("black: blacken a bright pin before it is pressed in (degrease, then cold blue: the black paint "
                      "record's named alternative for bare steel)", "",
                      frozenset({"black"}), "on arrival", "look: no bright steel at the jaw faces",
                      "bright: cold-blue it before pressing it in"),),
        not_this=("DIN 7 soft dowel",), verified="distributor page",
        note="McMaster lists no black-oxide 3 x 32 (2026-11-29): buy the bright ones and blacken them."),
    _iso_screw("m4x16", "M4", 16, "91290A154", "$13.72 per pack of 100"),
    Record(
        "m5x16_button_flange", "Fasteners", "M5 x 16 flanged button head, black", "standard", "ISO 7380-2 M5 x 16",
        used_by=("FLANGE_HEAD", "hardware.Fastener.button_flange"),
        primary=mcmaster("92137A420", "$10.24 per pack of 25", 25, "pack of 25", stock="delivers in 1-3 weeks",
                         notes="class 10.9, flange 11.8, head 8.8 x 2.75"),
        checks=(Check("flange diameter over the bracket's 8.3 hole", "FLANGE_HEAD[M5][0]", (11.1, 11.8), "on arrival",
                      "calipers",
                      "a smaller flange sinks into the bracket's hole: add an M5 washer; a larger one: use the ISO 7380-2 screw"),),
        verified="distributor page"),
    _iso_screw("m5x16", "M5", 16, "91290A232", "$17.27 per pack of 100"),
    Record(
        "m5x16_csk", "Fasteners", "M5 x 16 countersunk, 10.9 black", "standard", "ISO 10642 M5 x 16", used_by=("CSK_D",),
        primary=mcmaster("91294A212", "$10.56 per pack of 100", 100, "pack of 100", notes="head 10 x 2.8"),
        verified="distributor page",
        budget=Budget(
            "ISO 10642 M5 x 16 made from an M5 x 25 countersunk out of the pack this build buys anyway, cut to 16 "
            "(it is fully threaded, so the cut leaves thread to the head)", "standard", None,
            "a factory tip: the cut tip is bright and needs chasing",
            "a builder without a hacksaw, a file and a spare nut", cut_from="m5x25_csk",
            checks=(Check("length after the cut, from the top of the head", "", (15.8, 16.0), "on arrival",
                          "run a nut on past the mark, saw, file the end square, break its edge and run the nut "
                          "off to chase the thread; calipers",
                          "shorter: cut another"),))),
    Record(
        "m5x25_csk", "Fasteners", "M5 x 25 countersunk, 10.9 black", "standard", "ISO 10642 M5 x 25", used_by=("CSK_D",),
        primary=mcmaster("91294A216", "$12.47 per pack of 100", 100, "pack of 100", "delivers tomorrow", read=BUDGET_READ,
                         notes="head 10 x 2.8; fully threaded (McMaster's page)"),
        verified="distributor page"),
    Record(
        "m6x30_hex", "Fasteners", "M6 x 30 hex head, fully threaded, 8.8", "standard", "ISO 4017 M6 x 30",
        used_by=("GRIP_SCREW", "KNOB_SCREW_L"),
        primary=mcmaster("91280A338", "$10.87 per pack of 50", 50, "pack of 50", notes="zinc-plated, 10 AF x 4"),
        checks=(Check("fully threaded", "", frozenset({"full thread"}), "before ordering", "the listing",
                      "buy the part by another listing"),),
        verified="distributor page", note="Paint the zinc black."),

    # --- Nuts and washers ----------------------------------------------------------------
    _nut("nut_m2", "M2", "M2 hex nut, black", "ISO 4032 / DIN 934 M2", "90593A024", "$7.35 per pack of 50", pack=50,
         note="Paint the zinc ones black."),
    _nut("nut_m3", "M3", "M3 hex nut", "ISO 4032 M3", "90591A250", "$3.06 per pack of 100",
         checks=(Check("across flats (ISO 4032: 5.32 to 5.5)", "NUT_AF[M3]", (5.32, 5.5), "on arrival", "calipers on three",
                       "larger than 5.5: it does not enter its pockets; use nuts from another batch"),),
         note="Black-oxide 90593A001 for the four tie nuts that show."),
    _nut("nut_m4", "M4", "M4 hex nut", "ISO 4032 M4", "90591A255", "$3.39 per pack of 100"),
    _nut("nut_m5", "M5", "M5 hex nut (the foot screws)", "ISO 4032 / DIN 934 M5", "90591A260", "$3.88 per pack of 100"),
    _nut("nut_m6", "M6", "M6 hex nut", "ISO 4032 / DIN 934 M6", "90591A151", "$3.42 per pack of 100"),
    Record("nut_m6_square_thin", "Nuts and washers", "M6 thin square nut 10 x 3.2", "standard", "DIN 562 M6",
           used_by=("KNOB_NUT_AF", "KNOB_NUT_H"),
           primary=mcmaster("97259A104", "$18.40 per pack of 100", 100, "pack of 100", notes="class 04 steel, zinc"),
           checks=(Check("across flats", "KNOB_NUT_AF", (9.64, 10.0), "on arrival", "calipers",
                         "larger: file two flats; smaller: it turns in its trap, use a DIN 562 nut"),
                   Check("thickness", "KNOB_NUT_H", (2.9, 3.2), "on arrival", "calipers",
                         "thicker: it does not enter the knob's slit; use a DIN 562 nut")),
           not_this=("DIN 557 square nut",), verified="distributor page"),
    Record("washer_m5", "Nuts and washers", "M5 washer 5.3 x 10 x 1.0", "standard", "ISO 7089 M5",
           primary=mcmaster("91166A240", "$3.09 per pack of 100", 100, "pack of 100"),
           verified="distributor page"),
    Record("washer_m3", "Nuts and washers", "M3 washer 3.2 x 7 x 0.5", "standard", "ISO 7089 M3", used_by=("DIN_WASHERS",),
           primary=mcmaster("91166A210", "$2.97 per pack of 100", 100, "pack of 100",
                            notes="zinc; black-oxide 98269A420 for the eight under the tie heads that show"),
           checks=(Check("thickness, as listed (the grip's 0.9 slit takes up to 0.6; a 0.8 does not enter it)", "",
                         (0.4, 0.6), "before ordering", "the listing",
                         "buy the part by another listing"),),
           verified="distributor page"),
    Record("washer_m3_large", "Nuts and washers", "M3 washer 9 x 0.8 (DIN rail screws)", "standard", "ISO 7093-1 M3",
           used_by=("DIN_SCREW_STACK", "DIN_WASHERS"),
           primary=mcmaster("91116A120", "$4.81 per pack of 100", 100, "pack of 100",
                            notes="18-8 stainless, DIN 9021, 3.2 x 9.0, 0.7-0.9 thick"),
           checks=(Check("thickness", "", (0.7, 0.9), "on arrival", "calipers",
                         "thinner: add a second; thicker: the screw's tip is 0.1 short per 0.1 over, still inside its nut up to 1.2"),),
           verified="distributor page"),
    Record("washer_m5_serrated", "Nuts and washers", "M5 serrated washer", "standard", "DIN 6797 J M5",
           primary=mcmaster("93925A420", "$4.38 per pack of 100", 100, "pack of 100",
                            notes="zinc: it bonds the frame better than black oxide"),
           verified="distributor page"),

    # --- Workshop: the filament, tools and supplies a builder may already own; optional, priced apart ---
    Record(
        "petg_charcoal", WORKSHOP, "PETG 1.75 mm, charcoal, one maker and colour", "standard", "PETG 1.75 mm filament",
        maker="Prusa Research", maker_pn="Prusament PETG Anthracite Grey", qty_buy="3 x 1 kg in one order",
        used_by=("COL_PRIMARY",),
        primary=Source("Prusa Research shop", "maker_shop", "Prusa Research", "Prusament PETG Anthracite Grey 1kg",
                       "https://www.prusa3d.com/product/prusament-petg-anthracite-grey-1kg/", REREAD,
                       "$23.99 each (a sale; regular $29.99)", "in stock", unit="1 kg spool",
                       notes="US shipping; preparation 4-7 business days"),
        second_seller=amazon_search("Prusament PETG Anthracite Grey 1kg"),
        exception="McMaster sells no grey PETG (static-dissipative black 3667N11, carbon-filled 3462N1 and clear); "
                  "Digi-Key's Fabru PUREFIL anthracite (4301-100899-ND) shows 0 stock and takes no backorders "
                  "(2026-11-29). The builder prints the parts: any charcoal PETG will do, no model dimension depends on it.",
        note="One order: shades differ between batches.",
        budget=Budget(
            "PETG 1.75 mm, 1 kg spools, grey, all three from one maker, colour and order: Zyltech High Speed High Flow "
            "PETG, Gray", "standard",
            zyltech("FMT-PETG-HF-GRY", "https://www.zyltech.com/high-speed-high-flow-petg-3d-printer-filament-1-75mm-1-kg-"
                    "2-2-lbs/", "$16.95 each, $16.41 each for 3", "in stock", unit="1 kg spool",
                    notes="choose Gray; Zyltech does not say how dark its grey is"),
            "the charcoal of the reference print (Zyltech's grey is not stated as dark) and Prusament's published "
            "tolerances and batch traceability",
            "a builder reprinting single parts to match a frame printed in Prusament Anthracite Grey",
            qty_buy="3 x 1 kg in one order",
            checks=(Check("the rail jig printed first, against its drawn sizes", "", (-0.2, 0.2), "on arrival",
                          "dry the spool, print the rail jig and measure its channel with calipers",
                          "out by more: recalibrate flow and shrinkage for this filament and print the jig again"),))),
    Record(
        "petg_light", WORKSHOP, "PETG 1.75 mm, light grey", "standard", "PETG 1.75 mm filament",
        maker="Prusa Research", maker_pn="Prusament PETG Urban Grey", qty_buy="1 x 1 kg", used_by=("COL_ACCENT",),
        primary=Source("Prusa Research shop", "maker_shop", "Prusa Research", "Prusament PETG Urban Grey 1kg",
                       "https://www.prusa3d.com/product/prusament-petg-urban-grey-1kg/", REREAD,
                       "$23.99 each (a sale; regular $29.99)", "in stock", unit="1 kg spool",
                       notes="US shipping; preparation 4-7 business days"),
        second_seller=amazon_search("Prusament PETG Urban Grey 1kg"),
        exception="McMaster sells no grey PETG; Digi-Key's Fabru PUREFIL light grey (4301-102025-ND) shows 0 stock and "
                  "takes no backorders (2026-11-29). Any light grey PETG will do.",
        budget=Budget(
            "no light grey: the two knobs and the drip tray are printed in charcoal, from the charcoal spools", "standard",
            None,
            "requirement 33's second colour: the knobs and the drip tray no longer stand out from the body",
            "a builder who wants the machine to look as the renders do",
            checks=(Check("the charcoal order covers the light grey parts as well (about 2.4 kg of prints in all)", "",
                          frozenset({"covers"}), "before ordering", "the print list's grams (viewer data) against the spools",
                          "buy one more spool of the charcoal in the same order"),))),

    Record(
        "threadlocker", WORKSHOP, "Medium threadlocker, Loctite 243, 10 ml", "maker_pn", "Henkel Loctite 243, item 1329837",
        maker="Henkel", maker_pn="1329837",
        qty_buy="1", primary=mcmaster("91458A115", "$18.42 each", unit="10 ml bottle"),
        verified="distributor page", note="Steel on steel only: it cracks PETG."),
    Record(
        "paint_black", WORKSHOP, "Matte black spray enamel", "standard", "matte black alkyd enamel, aerosol",
        qty_buy="1", primary=mcmaster("7719T11", "$9.50 each", unit="12 oz can", notes="choose Black (Flat) on the page"),
        note="Cold blue (Birchwood Casey Perma Blue) in its place works only on bare steel."),
    Record(
        "drill_3_1", WORKSHOP, "3.1 mm HSS jobber drill", "standard", "DIN 338 HSS 3.1 mm",
        equivalents=(Equivalent("Hoffmann Group 114150 3,1", "HSS jobber drill 3.10 mm; the listing does not name DIN 338"),),
        qty_buy="1", primary=mcmaster("2958A62", "$2.87 each", notes="black oxide, 65 long"),
        note="Turn by hand in PETG."),
    Record(
        "drill_3_0", WORKSHOP, "3.0 mm HSS jobber drill", "standard", "DIN 338 HSS 3.0 mm",
        equivalents=(Equivalent("Hoffmann Group 114004 3", "HSS jobber drill 3.00 mm; the listing does not name DIN 338"),),
        qty_buy="1", primary=mcmaster("2951A129", "$1.76 each", notes="uncoated, 70 long"),
        note="Turn by hand in PETG."),
    Record(
        "crimper_contacts", WORKSHOP, "Hand crimper for open-barrel contacts, 20-32 AWG (Engineer PA-09)", "maker_pn",
        "Engineer PA-09, sold as Adafruit 350", maker="Engineer", maker_pn="PA-09",
        qty_buy="1", primary=digikey("1528-350-ND", "", "$62.44 each", "201", read=BUDGET_READ,
                                     notes="Adafruit 350: 'TOOL HAND CRIMPER 20-32AWG', no ratchet"),
        verified="distributor page",
        note="The Micro-Fit, SL and 2.54 mm contacts: the wire barrel first, then the insulation barrel."),
    Record(
        "crimper_terminals", WORKSHOP, "Crimper for insulated terminals and butt splices, 22-10 AWG, with wire cutter",
        "catalogue", "McMaster-Carr 7289K1 terminal and splice crimper, 22-10 AWG insulated and noninsulated, 9-1/2 in",
        drawing="https://www.mcmaster.com/7289K1", drawing_read=BUDGET_READ,
        qty_buy="1", primary=mcmaster("7289K1", "$30.73 each", read=BUDGET_READ),
        verified="distributor page", note="The quick-connects, the butt splices and the frame bond's ring terminal."),
    Record(
        "crimper_ferrule", WORKSHOP, "Crimper for wire ferrules, 24-14 AWG", "catalogue",
        "McMaster-Carr 5378N11 wire ferrule crimper, 24-14 AWG insulated and noninsulated ferrules on stranded wire, "
        "trapezoid crimp, fixed slots, no ratchet, 5-3/4 in",
        drawing="https://www.mcmaster.com/5378N11", drawing_read=SIGNAL_READ,
        qty_buy="1", primary=mcmaster("5378N11", "$43.24 each", read=SIGNAL_READ),
        verified="distributor page",
        note="The smallest ferrule is 0.25 mm2 (24 AWG), the bottom of its range: pull-test each."),
    Record(
        "mains_cord", WORKSHOP, "IEC C13 to NEMA 5-15P mains cord, 18 AWG, UL", "standard",
        "IEC 60320 C13 / NEMA 5-15P cord set, 18 AWG", maker="Qualtek", maker_pn="312007-01",
        qty_buy="1", primary=digikey("Q102-ND", "", "$7.14 each", "4,532", notes="Qualtek 312007-01, 2 m"),
        verified="distributor page", note="The brick has a C14 inlet and comes without a cord."),
    Record(
        "usb_c_cable", WORKSHOP, "USB A to USB-C data cable (CTRL)", "standard", "USB 2.0 A to C data cable",
        maker="Adafruit", maker_pn="4474",
        qty_buy="1", primary=digikey("1528-4474-ND", "", "$4.95 each", "846", notes="Adafruit 4474, 3 ft; read once, not re-read"),
        checks=(Check("plug body width", "USB_C_OPEN[0]", (None, 15.0), "before ordering", "the listing or calipers",
                      "buy the part by another listing"),
                Check("plug body thickness", "USB_C_OPEN[1]", (None, 9.0), "before ordering", "the listing or calipers",
                      "buy the part by another listing")),
        verified="distributor page"),
    Record(
        "usb_microb_cable", WORKSHOP, "USB A to Micro-B data cable, not charge-only (PROG)", "standard",
        "USB 2.0 A to Micro-B data cable", maker="Lynn", maker_pn="USB-AMB-MM-03",
        qty_buy="1", primary=mcmaster("4974T171", "$2.54 each", stock="in stock", notes="Lynn USB-AMB-MM-03, 3 ft, data"),
        checks=(Check("plug body width", "USB_MICROB_PLUG[0]", (None, 10.6), "before ordering", "the listing or calipers",
                      "buy the part by another listing"),
                Check("plug body thickness", "USB_MICROB_PLUG[1]", (None, 8.5), "before ordering", "the listing or calipers",
                      "buy the part by another listing")),
        not_this=("charge-only Micro-B cable",), verified="distributor page"),
)

BY_ID: dict[str, Record] = {r.id: r for r in RECORDS}


# --- reading the records ----------------------------------------------------------------
def record(rid: str) -> Record:
    return BY_ID[rid]


_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def problems(r: Record) -> list[str]:
    """What keeps a record from meeting requirement 71's form (not its quantity, which the model gives)."""
    out = []
    if r.group not in GROUPS:
        out.append(f"group {r.group!r}")
    if r.defined_by_kind not in DEFINED_BY_KINDS or not r.defined_by:
        out.append("definition")
    if r.defined_by_kind == "maker_pn" and not (r.maker and r.maker_pn):
        out.append("maker part without maker or part number")
    if r.defined_by_kind == "catalogue" and not (r.drawing and r.primary and r.primary.seller_pn in r.defined_by):
        out.append("catalogue part without its number and drawing")
    if r.primary is None:
        return out + ["no seller"]
    if (r.id in EXCEPTIONS) != bool(r.exception):
        out.append("an exception without its reason, or a reason on a record that is not a named exception")
    if r.id in EXCEPTIONS:
        if r.second_seller is None or r.second_seller.company == r.primary.company:
            out.append("an exception without a second seller from another company")
    else:
        if r.primary.company not in PRIMARY:
            out.append("seller not McMaster-Carr or Digi-Key")
        if r.second_seller is not None:
            out.append("a second seller for a part McMaster-Carr or Digi-Key sells")
    for s in r.sources:
        out += _source_problems(s)
    out += _check_problems(r.checks)
    if r.verified not in VERIFIED:
        out.append(f"verified {r.verified!r}")
    if r.budget is not None:
        out += budget_problems(r)
    return out


def budget_problems(r: Record) -> list[str]:
    """What keeps a record's budget option from the rules for one (the module's docstring)."""
    b, out = r.budget, []
    if b.defined_by_kind not in DEFINED_BY_KINDS or not b.definition:
        out.append("budget definition")
    if not b.gives_up:
        out.append("a budget option that does not say what it gives up")
    if b.cut_from and (b.primary is not None or b.cut_from not in BY_ID):
        out.append("a part cut from another record's pack that is bought, or from no record")
    if b.primary is not None:
        s = b.primary
        if s.company not in PRIMARY + BUDGET_SHOPS:
            out.append("budget seller not McMaster-Carr, Digi-Key or a budget shop")
        if s.seller_kind == "marketplace" or any(m.lower() in (s.seller + s.company + s.url).lower() for m in MARKETPLACES):
            out.append(f"{s.seller}: a marketplace sells a budget option")
        out += _source_problems(s)
    if r.id in SAFETY and not b.listing:
        out.append("a safety part's budget option without the listing it keeps")
    return out + _check_problems(b.checks)


def _source_problems(s: Source) -> list[str]:
    out = []
    if s.seller_kind not in SELLER_KINDS:
        out.append("seller kind")
    if (s.price_seen or s.stock_seen != "not confirmed") and not _DATE.match(s.last_read):
        out.append(f"{s.seller}: a price or stock seen without the date it was read")
    if s.pack < 1 or (s.pack > 1 and str(s.pack) not in s.unit):
        out.append(f"{s.seller}: pack and unit disagree")
    return out


def _check_problems(checks: tuple[Check, ...]) -> list[str]:
    out = []
    if any(c.when not in WHENS for c in checks):
        out.append("check timing")
    if any(not isinstance(c.accepted, frozenset) and c.accepted == (None, None) for c in checks):
        out.append("check without a pass band")
    if any(not c.outside for c in checks):
        out.append("check that does not say what to do outside its band")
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
