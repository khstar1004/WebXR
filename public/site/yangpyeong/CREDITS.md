# 양평 훈련장 terrain package

Baked by `tools/bake-terrain.mjs` (`npm run bake:terrain`) from the digital
twin in the sibling repository `ufs-physical-ai-operations-repo`
(`public/mapled-*`). Nothing here is hand-edited; re-run the bake to change it.

| File | What | Source |
| --- | --- | --- |
| `terrain.json` | metadata, bounds, orthophoto UV fit, props (rocks, footprints, the artist's 22 tree objects, the range marker), site works, scatter, routes (every point, with elevation) | `mapled-heightfield.json`, `mapled-placements.json`, `mapled-routes.json` |
| `heights.bin` | 513² Int16 centimetres, row-major | `mapled-heightfield.json` (sampled off the artist's OBJ; NGII public DEM) |
| `surfaces.bin` | one bit per cell, 1 = road | same |
| `ortho.webp` | 4096² graded orthophoto, 4.7 cm/px | NGII 2025 orthophoto sheets 37706/090, 37706/100 (via the twin's grading) |
| `detail-normal.webp`, `detail-arm.webp` | close-range leaf-litter surface | [Leaves Forest Ground](https://polyhaven.com/a/leaves_forest_ground), Poly Haven, CC0 |
| `models/tree_leafyA/B/C*.glb`, `tree_canopyBroad*.glb` | the planted woodland | supplied by the repo owner (`3d-bundles/etc/tree.glb`), processed by the twin's `prepare-tree-models.mjs` |
| `models/plant_*.glb`, `grass_*.glb`, `stump_*.glb`, `log.glb`, `rock_*.glb` | undergrowth and rocks | [Kenney Nature Kit 2.1](https://kenney.nl/assets/nature-kit), CC0 |
| `models/tentLong.glb`, `tentClosedLong.glb`, `pitsGarage.glb`, `radarEquipment.glb`, `lightPostLarge.glb`, `overhead.glb`, `flagRed.glb`, `pylon.glb`, `fence*.glb`, `barrier*.glb`, `structure-metal-wall.glb` | camp, motor pool, range and relay site works | [Kenney Racing Kit](https://kenney.nl/assets/racing-kit), CC0 |
| `models/barrel.glb`, `box-large.glb`, `container_isoA.glb`, `signpost.glb`, `shelter_militaryA.glb`, `tent_militaryA.glb`, `barrier_jerseyA.glb` | crates, revetments, shelters | [Kenney Survival Kit 2.0](https://kenney.nl/assets/survival-kit), CC0 |

Not shipped, on purpose: the twin's K9, KM900 and target-mannequin models carry
unrecorded provenance in the source repository. The motor pool gets Kenney
shelters and the range targets are built procedurally (`Terrain._buildRangeTargets`).

The georeferencing note from the twin applies here too: the orthophoto sheet
footprint is inferred from sheet ids plus NGII metadata and should be verified
against control points before survey-grade use. Elevations, slopes and surfaces
reported on dataset cards are measurements of this package, in the twin's own
metre frame (`frame: "mapled"`), and match the operations console to the
centimetre (`npm run test:terrain`).
