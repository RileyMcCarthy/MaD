# Build your own

The build guide walks through building a MaD machine: every printed part and
how it goes in, step by step with a 3D view, the full bill of materials, and an
order page with one step per seller, for the reference build and the cheaper
budget build. The filament, tools and supplies you may already own (PETG,
crimpers, drills, threadlocker, cables) are on a workshop page of their own:
optional, outside both totals.

[Open the build guide](https://rileymccarthy.github.io/MaD/build/){ .md-button .md-button--primary }

## Machine versions

The machine is made of four parts, and each has its own releases:

| Part | What it releases | Its releases |
|---|---|---|
| Boards | The Edge board and the DS2 Addon: Gerbers, BOM, placement files, an interactive BOM | [`boards-v*`](https://github.com/RileyMcCarthy/MaD/releases?q=boards-v&expanded=true) (older: [`hardware-v*`](https://github.com/RileyMcCarthy/MaD/releases?q=hardware-v&expanded=true)) |
| Frame | Every printed part (STL, STEP, Bambu Studio projects), the frame's buy list and the harness cut list | [`frame-v*`](https://github.com/RileyMcCarthy/MaD/releases?q=frame-v&expanded=true) |
| Firmware | The controller's firmware | [`firmware-v*`](https://github.com/RileyMcCarthy/MaD/releases?q=firmware-v&expanded=true) |
| MaD Control | The browser app | [`madcontrol-v*`](https://github.com/RileyMcCarthy/MaD/releases?q=madcontrol-v&expanded=true) |

A **machine release** (`machine-vX.Y`) picks one release of each to build
together, and the build guide is built from exactly those. Build to a
machine release, not to the newest release of each part.

- [build/](https://rileymccarthy.github.io/MaD/build/) opens the guide for the
  latest machine release.
- Every machine release keeps its own guide, as it was released, at
  `build/vX.Y/`. If you built an earlier version, its guide stays there: the
  version menu at the top of each page lists them all and opens the same page
  in the version you pick. An older guide says which version is the latest and
  links the notes of every release since yours (what changed).
- The [machine releases](https://github.com/RileyMcCarthy/MaD/releases?q=machine-v&expanded=true)
  list what changed in each part since the release before, and carry the guide
  as a zip, the order files and the list of releases it pins.
- [build/preview/](https://rileymccarthy.github.io/MaD/build/preview/) is the
  guide as the design stands today. It is not a release: parts in it may change
  before the next one.
