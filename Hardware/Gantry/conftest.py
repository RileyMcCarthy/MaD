"""What the Gantry test files share: the layout and the static parts, built once per session,
and the numbers more than one file checks the model against.

assembly.layout() is lru_cached, so every test file in one pytest run shares it.
assembly.static_parts(L) builds every static part (frame, endstops, head, grips, electronics,
plinth, console); here it is built once per Layout for the whole session. Callers get a fresh
dict each time (the Parts inside are shared; build123d operations return new shapes, so
nothing is mutated in place).

assembly.printed_parts() is not cached: test_fit.py records the rprism radii while it builds
them.
"""

import pytest

import assembly as A

# --- numbers more than one test file checks against ------------------------------------------
END_REACH = 40.0              # requirement 64: a tie this close to each end of a cable, in a straight line ...
END_FREE = 80.0               # ... and no more cable than this between that tie and the end
TIE_SPAN = 120.0              # requirement 65: ties no further apart than this along the way
KEEP_OFF = 5.0                # requirement 68: cables keep this far from everything that moves
STANCE = 4.0                  # requirement 17: a print stands no taller than this x its footprint's shorter side
FIRST_LAYER = 0.2             # what touches the bed: a part's first layer
# requirement 50 from a chair (render.seated_eye): straight ahead and this many degrees round the column to either side
SEATED = {"straight ahead": 0.0, "front-left": -30.0, "front-right": 30.0}
# docs/extrusion.md, on the squared-up photo of the profile's end
LIP_MEASURED = (4.5, 4.75)    # face -> underside of the hooks
SLOT_SEEN_OPEN = 10.5         # the coin hides the slot floor: the cavity is seen open this deep on its centre line


def apart(a, b) -> bool:
    """Two bounding boxes share no point."""
    return (a.min.X > b.max.X or b.min.X > a.max.X or a.min.Y > b.max.Y or b.min.Y > a.max.Y
            or a.min.Z > b.max.Z or b.min.Z > a.max.Z)


# --- the layout and its static parts ------------------------------------------------------------
_real_static_parts = A.static_parts
_cache: dict = {}


def _static_parts(L=None):
    L = L or A.layout()
    if L not in _cache:
        _cache[L] = _real_static_parts(L)
    return dict(_cache[L])


A.static_parts = _static_parts


@pytest.fixture(scope="module")
def L():
    return A.layout()


@pytest.fixture(scope="module")
def statics(L):
    return A.static_parts(L)


def pytest_configure(config):
    config.addinivalue_line("markers", "slow: re-runs an analysis that takes minutes (deselect with -m 'not slow')")
