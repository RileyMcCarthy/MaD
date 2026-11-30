"""Session-wide caching for the Gantry tests.

assembly.layout() is already lru_cached, so every test file in one pytest run shares it.
assembly.static_parts(L) is not: each test file's `statics` fixture rebuilt every static
part (frame, endstops, head, grips, electronics, plinth, console). Here it is built once per
Layout for the whole session. Callers get a fresh dict each time (the Parts inside are
shared; build123d operations return new shapes, so nothing is mutated in place).

assembly.printed_parts() is deliberately NOT cached: test_fit.py records the rprism radii
while it builds them.
"""

import assembly as A

_real_static_parts = A.static_parts
_cache: dict = {}


def _static_parts(L=None):
    L = L or A.layout()
    if L not in _cache:
        _cache[L] = _real_static_parts(L)
    return dict(_cache[L])


A.static_parts = _static_parts


def pytest_configure(config):
    config.addinivalue_line("markers", "slow: re-runs an analysis that takes minutes (deselect with -m 'not slow')")
