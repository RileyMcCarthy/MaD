"""The build's steps (buildorder) as data: every rule a step has to meet before the model is asked anything.

No model is built here. A step is one job: a part, or the parts that go on together, with their fasteners and
T-nuts. The rules about words run per chapter, so `-k drive` checks one chapter's steps; the rules
about the build as a whole (keys, bench work, tools, fields) run once. No rule has an exemption list: where one
fails, the step is fixed.

What the steps mean against the model (every fastener placed once, every name a part, the marks) is held by
guide.resolve and test_guide.py.
"""

from __future__ import annotations

import re
from collections import Counter
from pathlib import Path

import pytest

import buildorder as B
import sourcing as S
from buildorder import model

README = (Path(__file__).resolve().parent / "README.md").read_text()
HEADINGS = set(re.findall(r"^#{2,3} (.+)$", README, re.M))
KEBAB = re.compile(r"[a-z0-9]+(-[a-z0-9]+)*")
MAX_WORDS, MAX_WARN_WORDS, MAX_WARNS = 30, 25, 2
SITTING = (3, 25)                                             # the fewest and the most steps in a chapter
MAX_INTRO_SENTENCES = 3
TYPED_SIZE = re.compile(r"\bM\d")                            # a fastener's size: the card's chip says it
TYPED_COUNT = re.compile(r"\d\s*×")                          # a count: the card's chip says it
MODEL_AXIS = re.compile(r"(?<!\w)[±+−-][XYZ](?!\w)")         # −X, +X, ±Y
MODEL_COORDINATE = re.compile(r"\b[xyz] ?[±+−-] ?\d")        # x −160, y ±160
SENTENCE_END_INSIDE = re.compile(r"[.!?]\s")

CHAPTERS = pytest.mark.parametrize("chapter", B.BUILD, ids=[c.key for c in B.BUILD])


def _words(text: str) -> int:
    return len(text.split())


def _named(steps, wrong) -> list[str]:
    """The keys of the steps `wrong` is true of."""
    return [s.key for s in steps if wrong(s)]


# --- keys -------------------------------------------------------------------------------------------------------
def test_keys_are_kebab_case_and_unique():
    chapters = [c.key for c in B.BUILD]
    steps = [s.key for s in B.steps()]
    assert [k for k in chapters + steps if not KEBAB.fullmatch(k)] == []
    assert [k for k, n in Counter(chapters).items() if n > 1] == []
    assert [k for k, n in Counter(steps).items() if n > 1] == []


# --- words, per chapter -----------------------------------------------------------------------------------------
@CHAPTERS
def test_a_step_is_one_sentence(chapter):
    """It starts with a capital, ends with its one full stop, has no ";" and no " then ", and is 30 words or fewer."""
    assert _named(chapter.steps, lambda s: not s.do[:1].isupper()) == []
    assert _named(chapter.steps, lambda s: not s.do.endswith(".") or s.do.endswith("..")) == []
    assert _named(chapter.steps, lambda s: SENTENCE_END_INSIDE.search(s.do)) == []
    assert _named(chapter.steps, lambda s: ";" in s.do or " then " in s.do) == []
    assert {s.key: _words(s.do) for s in chapter.steps if _words(s.do) > MAX_WORDS} == {}


@CHAPTERS
def test_a_step_has_at_most_two_short_warnings(chapter):
    assert _named(chapter.steps, lambda s: len(s.warn) > MAX_WARNS) == []
    assert {s.key: w for s in chapter.steps for w in s.warn if _words(w) > MAX_WARN_WORDS} == {}


@CHAPTERS
def test_nothing_is_typed_that_the_model_counts(chapter):
    """No fastener size and no count in an action: the card's chips give both, from the model."""
    assert _named(chapter.steps, lambda s: TYPED_SIZE.search(s.do)) == []
    assert _named(chapter.steps, lambda s: TYPED_COUNT.search(s.do)) == []


@CHAPTERS
def test_the_words_are_ones_a_builder_can_use(chapter):
    """Left, right, front and back: no model axis and no signed model coordinate."""
    assert {s.key: w for s in chapter.steps for w in s.words if MODEL_AXIS.search(w) or MODEL_COORDINATE.search(w)} == {}


@CHAPTERS
def test_a_chapter_is_one_sitting(chapter):
    lo, hi = SITTING
    assert lo <= len(chapter.steps) <= hi
    assert chapter.title and len(re.findall(r"[.!?](?:\s|$)", chapter.intro)) <= MAX_INTRO_SENTENCES


@CHAPTERS
def test_every_step_shows_something(chapter):
    assert _named(chapter.steps, lambda s: not (s.fits or s.hw or s.lay or s.make or s.shows)) == []


@CHAPTERS
def test_a_step_on_the_machine_that_the_view_cannot_show_says_when_it_is_done(chapter):
    """A step on the machine that fits no part, puts no fastener in and lays no cable is a test or a setting: it has
    a done line, with the value that passes. Bench work says what it makes in its sentence."""
    assert _named(chapter.steps, lambda s: not (s.fits or s.hw or s.lay or s.bench) and not s.done) == []


# --- what the words and fields refer to ---------------------------------------------------------------------------
def test_every_tool_a_step_names_exists_and_every_tool_is_used():
    used = {t for s in B.steps() for t in s.tools}
    assert sorted(used - set(B.TOOLS)) == []
    assert sorted(set(B.TOOLS) - used) == []
    assert sorted(set(B.HEX_KEYS.values()) - set(B.TOOLS)) == []
    assert [t for t, tool in B.TOOLS.items() if tool.record and tool.record not in S.BY_ID] == []


@CHAPTERS
def test_every_reference_is_to_something_that_exists(chapter):
    """A `see` is a README heading; a `checks` entry is one sourcing check of its record; a `uses` is a sourcing
    record; a pick's kind, extrusion and face are ones the model has."""
    assert {s.key: s.see for s in chapter.steps if s.see and s.see not in HEADINGS} == {}

    def one_check(ref: str) -> bool:
        rid, sep, what = ref.partition(": ")
        return bool(sep and what) and rid in S.BY_ID and sum(c.what.startswith(what) for c in S.record(rid).checks) == 1
    assert {s.key: ref for s in chapter.steps for ref in s.checks if not one_check(ref)} == {}
    assert {s.key: rid for s in chapter.steps for rid in s.uses if rid not in S.BY_ID} == {}
    assert {s.key: p for s in chapter.steps for p in s.hw
            if p.kind not in model.KINDS or not p.owners or p.into not in ("", *model.EXTRUSIONS)
            or p.face not in ("", *model.FACES) or (p.face and not p.into) or (p.record and p.record not in S.BY_ID)} == {}


def test_every_field_in_the_words_exists_and_every_field_is_used():
    used = {f for s in B.steps() for w in s.words for f in model.fields(w)}
    assert sorted(used - set(B.FIELDS)) == []
    assert sorted(set(B.FIELDS) - used) == []


def test_what_is_used_before_the_first_chapter_is_a_record_no_step_uses():
    assert [rid for rid in B.BEFORE if rid not in S.BY_ID] == []
    assert sorted(set(B.BEFORE) & {rid for s in B.steps() for rid in s.uses}) == []


# --- bench work ---------------------------------------------------------------------------------------------------
def _records(name: str) -> set[str]:
    """The sourcing records a bought part of the model is (none for a printed part), from viewer_export's table."""
    import viewer_export as VE
    return {rid for rid, _ in VE.VITAMIN_RECORDS.get(name, ())}


def _one_kind(names) -> bool:
    """The parts are the same part in several places (one name but for its place), or copies of one sourcing record."""
    names = list(names)
    return len({model.kind(n) for n in names}) <= 1 or bool(set.intersection(*(_records(n) for n in names)))


def test_a_bench_step_fits_each_part_onto_one_part():
    """`on` has one name, or as many as `fits`."""
    assert _named(B.steps(), lambda s: s.bench and s.fits and len(s.on) not in (1, len(s.fits))) == []


def test_every_part_is_fitted_by_one_step():
    fitted = Counter(name for s in B.steps() for name in s.fits)
    assert {name: n for name, n in fitted.items() if n > 1} == {}


def test_no_part_rides_on_itself():
    riding = B.rides_on()
    for name in riding:
        seen, at = [name], riding[name]
        while at in riding:
            assert at not in seen, seen
            seen.append(at)
            at = riding[at]
        assert at != name, seen


def test_every_body_worked_on_at_the_bench_reaches_the_machine_afterwards():
    """A root is mounted, by a machine step, after the last bench step on its body."""
    fitted = {name for s in B.steps() for name in s.fits}
    bodies = {name for s in B.steps() if s.bench for name in (*s.on, *s.fits)}
    assert sorted(B.root(n) for n in bodies if B.root(n) not in fitted) == []
    assert sorted(n for n in bodies if B.mounted_at(n).bench) == []
    late = {s.key: name for s in B.steps() if s.bench for name in (*s.on, *s.fits)
            if B.rank(s.key) > B.rank(B.mounted_at(name).key)}
    assert late == {}


def test_a_bench_step_works_on_bodies_of_one_kind():
    """The bodies a bench step comes to are of one kind; a part it fits may carry the next it fits (the feet go on
    the trays and the pads on the feet)."""
    assert _named(B.steps(), lambda s: s.bench and not _one_kind(n for n in s.on if n not in s.fits)) == []


@CHAPTERS
def test_a_step_with_marks_sets_tnuts(chapter):
    assert _named((s for s in chapter.steps if s.marks), lambda s: not any(p.kind == "tnuts" for p in s.hw)) == []


@CHAPTERS
def test_a_tnut_is_set_no_later_than_the_step_that_fits_its_part(chapter):
    """A step sets a part's T-nuts on its own, or sets them and fits the part: never after it."""
    late = {s.key: owner for s in chapter.steps for p in s.hw if p.kind == "tnuts" for owner in p.owners
            if B.rank(s.key) > B.rank(B.fitted_at(owner).key)}
    assert late == {}


# --- the functions over the build --------------------------------------------------------------------------------
def test_the_order_and_the_riders_follow_from_the_steps():
    P, St, Ch = model.Pick, model.Step, model.Chapter
    build = (
        Ch("bench", "Bench", "", (
            St("b-on-a", "Fix b to a.", fits=("b",), on=("a",)),
            St("c-on-b", "Fix c to b.", fits=("c",), on=("b",)),
            St("nuts", "Push the nuts in.", on=("d_fl", "d_fr"), hw=(P("nuts", ("d_fl",)),)))),
        Ch("machine", "Machine", "", (
            St("belt", "Thread the belt.", fits=(model.BELT,)),
            St("d", "Fit both.", fits=("d_fl", "d_fr")),
            St("a", "Fit a.", fits=("a",)),
            St("e-on-d", "Fix e to d.", fits=("e",), on=("d_fr",)))),
    )
    assert model.rides_on(build) == {"b": "a", "c": "b", "e": "d_fr"}
    assert model.root(build, "c") == "a" and model.root(build, "a") == "a"
    assert model.machine_order(build) == ("d_fl", "d_fr", "e", "a", "b", "c")
    assert model.fitted_at(build, "c").key == "c-on-b" and model.mounted_at(build, "c").key == "a"
    assert (model.number(build, "c-on-b"), model.number(build, "d"), model.rank(build, "d")) == ("1.2", "2.2", 4)
    assert [model.kind(n) for n in ("tray_fl", "endstop_esd_lo", "upper_jaw", "top_plate_nx", "ballast_top")] == \
        ["tray", "endstop", "jaw", "top_plate", "ballast_top"]


def test_the_machines_order_is_its_parts_once_each_without_the_belt():
    order = B.machine_order()
    assert [n for n, k in Counter(order).items() if k > 1] == []
    assert sorted(set(order) ^ ({name for s in B.steps() for name in s.fits} - {B.BELT})) == []
