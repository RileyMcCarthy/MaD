"""The outline of the build, for review: each chapter, then each step's number, key and action."""

from __future__ import annotations

import buildorder as B


def main() -> None:
    for k, chapter in enumerate(B.BUILD, start=1):
        print(f"\n{k}. {chapter.title}  [{chapter.key}]")
        for s in chapter.steps:
            print(f"  {B.number(s.key):>5}  {s.key:<24} {'[bench] ' if s.bench else ''}{s.do}")


if __name__ == "__main__":
    main()
