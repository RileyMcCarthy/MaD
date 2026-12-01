# The extrusion, measured from a photo

![measured](extrusion_photo_measured.png)

The photo ([extrusion_photo.jpg](extrusion_photo.jpg)) looks down the end of the profile with a US cent on the end face. The cent is 19.05 mm across, so it gives the scale. The camera was about 5° off square-on; that is removed before anything is measured (see below).

## Result

It is a **40 × 40 mm, slot 8, light-type** profile with one slot centred on each face. The corners are hollow square chambers and the middle is four thin diagonal webs. That is the common "EU 4040 light" section, not the heavier Misumi HFS8-4040 the model assumed.

| Feature | Measured | Model before | Model now |
|---|---|---|---|
| Outside | 39.5–40.4 mm by the coin: the 40 series | 40.0 | 40.0 |
| Squareness | sides agree within 0.7%, diagonals within 0.2% | — | — |
| Outer corner radius | 4.4–4.6 mm | sharp | 4.5 |
| Slot opening, between the hook tips | 8.0, 8.0, 8.1, 8.3 mm on the four faces | 8.2 | 8.1 |
| Lip: face to the underside of the hooks | 4.5–4.75 mm | 4.3 | 4.6 |
| Hook width | 2.6–2.9 mm | a full ledge | 2.65 |
| Cavity behind the hooks | 20.1–20.3 mm wide | 16.5 | 20.2 |
| Corner chambers | 6.5 mm square, walls 1.6–1.8 mm | 6.0, walls 2.2 | 6.5, walls 1.7 |
| Diagonal webs | 2.0–2.1 mm | none (solid) | 2.05 |
| Cavity across, by depth | 20.2 mm from 4.75 to 8.5 deep, then 37.10 − 2.00 × depth (19.1 at 9.0, 17.0 at 10.0, 16.1 at 10.5) | — | the webs at 45° |
| Aluminium area | 500–530 mm² | 757 mm² | 509 mm² |
| Weight | about 1.4 kg/m | 2.05 kg/m | 1.38 kg/m |

![model over photo](extrusion_model_overlay.png)

## What changed in the design because of it

- **Screw lengths.** The lip is 0.3 mm deeper, so a screw needs 0.3 mm more reach to fully engage its T-nut. `hardware.tnut_length` picks stock lengths from the new value.
- **T-nuts.** The nut bears only on two hooks, each about 2.6 mm wide. Buy 40-series slot-8 nuts (drop-in or hammer-head, at least 11 mm across). A 2020 or slot-6 nut would pull through. The four limit-switch brackets are the exception: they take a narrow roll-in nut with a spring leaf, no wider than 12 mm, because their leads lie in the slot beside it.
- **The rail's M3 nuts.** The 80/20 13179 is drawn from the maker's table: it lies along the slot, its 8.0 mm neck in the mouth, its 14.3 mm wings on the hooks, and its V bottom (45° flanks) runs down between the webs. Pulled up, its bottom is 10.3 mm deep on the centre line, where the cavity is still 16.5 wide; at 8.5 deep the nut is about 6.5 wide against 20.2. `test_fit` checks every T-nut against the cavity's width at each depth it reaches.
- **Weight.** The column and cross are about a third lighter than the model assumed, so the tipping model needs more ballast than it showed.
- **End closures.** The centre bore can't be seen, so printed end closures locate in the four corner chambers, which are measured.
- **Looks.** The renders now show the real rounded corners and hooked slots.

## What the photo can't tell

- **The centre.** The coin hides everything within 9.5 mm of the middle. The model assumes a 12 mm hub with a 6.8 mm bore. Nothing in the design depends on it.
- **Slot depth on the centre line.** It is open to at least 10.5 mm (the coin's edge) and drawn open to 12.2. No screw's tip goes deeper than 10.5 mm (`test_fit`), so nothing depends on the rest. Check with an M5 and a T-nut: it should go in at least 10.5 mm, the extrusion's arrival check.
- **Weight.** Weigh a cut length. The model weighs this section, 1.38 kg/m, near the light end of the extrusion's arrival check (1.35 and up): a heavier bar tips later but weighs the machine more (80/20's 40-4040-LITE, listed at 1.78 kg/m, takes it to about 9.8 kg against requirement 16's 9.5; see the README's Tipping section).

## The photo isn't square-on, and how that is handled

![before and after](extrusion_perspective.png)

The camera was not parallel to the end face, so nothing is measured on the raw photo.

- **How far off.** The profile is rotated 2.3° in the frame. The four outer edges put the camera about 5° off square-on (5.0–5.5° between the end face's normal and the line of sight). That makes opposite sides differ by up to 0.7% and the corners read 89.8–90.4°.
- **The correction.** A line is fitted to each of the four outer edges. Their four intersections are mapped onto a square with a projective transform (a homography), which removes rotation, tilt and keystone together. Every dimension is measured on that squared-up image.
- **The check.** The transform uses only the outline, so features inside it test it:
  - the corner chambers' centres are 30.17 mm apart across and 30.18 mm apart down;
  - the four chambers are square within 0.1 mm;
  - the four slot openings are 8.0, 8.0, 8.1 and 8.3 mm;
  - the model's section (cyan above) lands on the webs, hooks and chambers all round.
  
  A leftover tilt of even 3° would stretch one direction by 0.15% and show as keystone; the residual here is under 0.5%.
- **The slot openings' spread.** The 8.0 to 8.3 mm across the four mouths is most likely depth parallax, not the profile: the squaring-up is exact only in the plane of the end face, and with the line of sight 5° off the profile's axis the hooks' inner walls, which run back from that face, are seen slightly side-on (0.09 mm of sideways shift for each millimetre of depth), so a mouth whose walls lie across the tilt reads a few tenths wide or narrow and one whose walls lie along it does not.
- **The coin.** After squaring up, the coin still reads 19.07 mm across and 19.37 mm down: 1.6% out of round. The face it sits on is square to within 0.3%, so the coin is not lying perfectly flat on it (about 10°, as if one edge rests on the printed part in the right-hand slot), or its rim and shadow blur the edge. That limits the absolute scale, not the proportions.

So the coin fixes the absolute size to about ±1.2%: the outside is 39.5–40.4 mm. That is a 40-series profile, not 45 or 30, and the slot is 8, not 10. The smaller features are then scaled from the 40 mm outside and are good to about ±0.2 mm.

## Method, step by step

1. **Coin.** Its rim is found two ways: by copper colour at three thresholds, and by the steepest colour change along 180 rays from its centre. An ellipse is fitted to the rim.
2. **Outline.** A line is fitted to each outer edge at half brightness, with sub-pixel interpolation. The four corners give sides of 424–427 px.
3. **Squaring up.** The four corners are mapped to a square at 20 px/mm.
4. **Scale.** The coin's size in the squared-up image gives the side: 39.3–40.0 mm before allowing for the coin's face standing 1.5 mm nearer the lens, and 39.5–40.4 mm after (the lens is 140–280 mm away, depending on zoom).
5. **Features.** Each one is measured across its half-brightness edges on the squared-up image.
6. **Cavity by depth.** On the squared-up penny photo ([extrusion_photo_measured.png](extrusion_photo_measured.png), 18.3 px/mm) the cavity's width was read across its half-brightness edges at each depth from the face: 20.2 mm from 4.75 to 8.5 deep between the chamber walls, then narrowing at 1.0 mm a side per mm where the diagonal webs close it: width = 37.10 − 2.00 × depth. The coin hides only the centre line, so the webs' run is seen; only the floor on the centre line is not.
7. **Area.** Bright unsaturated pixels inside the square are counted: 370–404 mm² outside the coin, plus 110–145 mm² assumed under it.

The scripts are short numpy and scipy programs; the numbers above are their output.
