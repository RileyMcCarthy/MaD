"""The order files a release attaches, from facts.json: one per seller and plan, and the harness cut list.

    python -m guide.orders --facts DIR --out OUT

OUT/
    digikey-<plan>.csv      Digi-Key's cart upload (the Buy page's Digi-Key step)
    mcmaster-<plan>.txt     McMaster-Carr's order pad paste (the Buy page's McMaster-Carr step)
    other-<plan>.csv        every other line: seller, part, part number, order, link
    workshop.csv            the filament, tools and supplies a builder may already own: optional, in neither
                            plan; a line's budget option follows it
    harness-cut-list.md     the harness runs

<plan> is reference or budget, as on the Buy page. The lines are the Buy page's own (guide/build.py).
"""

from __future__ import annotations

import argparse
import csv
import io
import json
from pathlib import Path

from guide.build import DIGIKEY, MCMASTER, digikey_csv, order_lines, mcmaster_paste, plan, source_link

PLANS = {"reference": False, "budget": True}


def other_csv(shops: dict[str, list]) -> str:
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(["Seller", "Part", "Part number", "Order", "Link"])
    for shop, lines in shops.items():
        if shop in (DIGIKEY, MCMASTER):
            continue
        for r, x in lines:
            s = x["source"]
            seller, url = source_link(s, r)
            w.writerow([seller, x["what"], s["seller_pn"] or s["search"], s["order"], url])
    return buf.getvalue()


def workshop_csv(facts: dict) -> str:
    records = {r["id"]: r for r in facts["records"]}
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(["Seller", "Part", "Part number", "Order", "Link"])
    for rid in facts["workshop"]:
        r = records[rid]
        lines = [(r["name"], r["primary"])]
        if r["budget"] and r["budget"]["primary"]:
            lines.append((f"Budget option for: {r['name']}", r["budget"]["primary"]))
        for what, s in lines:
            seller, url = source_link(s, r)
            w.writerow([seller, what, s["seller_pn"], s["order"], url])
    return buf.getvalue()


def write(facts: dict, out: Path) -> list[Path]:
    out.mkdir(parents=True, exist_ok=True)
    files = {}
    for name, budget in PLANS.items():
        shops = plan(facts, budget)
        files[f"digikey-{name}.csv"] = digikey_csv(order_lines(shops.get(DIGIKEY, [])))
        files[f"mcmaster-{name}.txt"] = mcmaster_paste(shops.get(MCMASTER, [])) + "\n"
        files[f"other-{name}.csv"] = other_csv(shops)
    files["workshop.csv"] = workshop_csv(facts)
    files["harness-cut-list.md"] = "# Harness cut list\n\n" + facts["harness"].rstrip() + "\n"
    for name, text in files.items():
        (out / name).write_text(text)
    return [out / name for name in files]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--facts", type=Path, required=True, help="the folder holding facts.json (guide/facts.py)")
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()
    for f in write(json.loads((args.facts / "facts.json").read_text()), args.out):
        print(f)


if __name__ == "__main__":
    main()
