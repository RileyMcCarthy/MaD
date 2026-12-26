"""The order files a release attaches, from facts.json: one per seller, and the harness cut list.

    python -m guide.orders --facts DIR --out OUT

OUT/
    digikey.csv             Digi-Key's cart upload (the Buy page's Digi-Key step)
    mcmaster.txt            McMaster-Carr's order pad paste (the Buy page's McMaster-Carr step)
    other.csv               every other line: seller, part, part number, order, link
    workshop.csv            the filament, tools and supplies a builder may already own: optional, in no
                            machine total
    harness-cut-list.md     the harness runs

The lines are the Buy page's own (guide/build.py).
"""

from __future__ import annotations

import argparse
import csv
import io
import json
from pathlib import Path

from guide.build import DIGIKEY, MCMASTER, digikey_csv, order_lines, mcmaster_paste, orders, source_link


def other_csv(shops: dict[str, list]) -> str:
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(["Seller", "Part", "Part number", "Order", "Link"])
    for shop, lines in shops.items():
        if shop in (DIGIKEY, MCMASTER):
            continue
        for r in lines:
            s = r["primary"]
            seller, url = source_link(s, r)
            w.writerow([seller, r["name"], s["seller_pn"] or s["search"], s["order"], url])
    return buf.getvalue()


def workshop_csv(facts: dict) -> str:
    records = {r["id"]: r for r in facts["records"]}
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(["Seller", "Part", "Part number", "Order", "Link"])
    for rid in facts["workshop"]:
        r = records[rid]
        s = r["primary"]
        seller, url = source_link(s, r)
        w.writerow([seller, r["name"], s["seller_pn"], s["order"], url])
    return buf.getvalue()


def write(facts: dict, out: Path) -> list[Path]:
    out.mkdir(parents=True, exist_ok=True)
    shops = orders(facts)
    files = {"digikey.csv": digikey_csv(order_lines(shops.get(DIGIKEY, []))),
             "mcmaster.txt": mcmaster_paste(shops.get(MCMASTER, [])) + "\n",
             "other.csv": other_csv(shops),
             "workshop.csv": workshop_csv(facts)}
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
