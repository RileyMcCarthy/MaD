"""The build guide: the build's steps, the model's parts and the sourcing records as a static site.

    resolve.py      what the steps (buildorder) mean against the model: the step that places each fastener, the
                    ruler marks, the keys a step's screws take
    fit.py          the way each part, screw and nut goes on, tried against the model's meshes
    facts.py        everything the guide takes from the model, written once per frame release (facts.json, guide.glb)
    build.py        facts + a machine manifest -> a GitBuilding project -> the static site
    orders.py       the order files a release attaches, from facts.json
"""
