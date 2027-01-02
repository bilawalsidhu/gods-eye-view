# Sky background

Catalogue stars over a dim Milky Way, exported Cesium-free by `src/sky/index.js`
(`gods-eye-view/sky`) and drawn on Cesium by `src/render/cesium/starrySky.js` in
place of Cesium's blocky Tycho-2 sky box.

| File | Content | Size |
| ---- | ------- | ---- |
| `bright_stars.json` | 61,816 stars to V 8.5: J2000 RA/Dec, V magnitude, B−V | 1.6 MB |
| `milkyway_{px,nx,py,ny,pz,nz}.webp` | Milky Way glow, six 2048² cube faces, no stars | 680 KB |
| `earth_at_night.jpg` | NASA Black Marble 2016 city lights, 8192×4096 equirectangular | 2.0 MB |

## Stars — HYG database

**Source:** HYG database v4.1 (David Nash, astronexus; the Hipparcos, Yale
Bright Star and Gliese catalogues combined),
[astronexus/HYG-Database](https://github.com/astronexus/HYG-Database), file
`hyg/CURRENT/hygdata_v41.csv` (sha256
`d9f69fd86bbf90a4e4d52b4c5c53eacfa6dfc0bfdef85bfd94f095e0bebe4ebd`, fetched
2026-12-23).

**License:** [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
**Credit: HYG database (astronexus).** The "Data attribution" popover carries
it. This file is an adaptation (a subset, rounded) and is shared under the
same licence.

**Build:** `node scripts/build-hyg-stars.mjs [hygdata_v41.csv]`. Keeps every
star to V 8.5 except the Sun, about the faint end a camera in orbit records
over the naked eye's 6.5; rounds RA/Dec to 0.001° and magnitudes to 0.01;
missing B−V is null.

The Yale Bright Star Catalogue (public domain, CDS V/50) shipped here before;
`scripts/build-bright-stars.mjs` still builds that 9,096-star pack.

## Milky Way — ESO/S. Brunier

**Source:** ESO image [eso0932a](https://www.eso.org/public/images/eso0932a/),
`https://cdn.eso.org/images/original/eso0932a.tif` (6000×3000 sRGB TIFF, sha256
`10f209ab83e1fd89e7fa1ed70277ffc6ed19c43549f04ec637c6806d98aff035`, fetched
2026-10-19).

**License:** [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
**Credit: ESO/S. Brunier.**

**Changes made** (CC BY 4.0 asks for them): kept at 6000×3000; stars
removed; two images of Jupiter painted over; blurred by 0.06° to round off the
star removal; reprojected to 2048² ICRF cube faces; black level at the median
sky; saved as WebP. Build: `node scripts/build-milky-way.mjs <eso0932a.tif>`.

The panorama's stars sit up to ~2° off; the opening removes them, and every
sharp star comes from the catalogue.

NASA SVS "Deep Star Maps 2020" was not used: it derives from Gaia DR2, which
ESA licenses CC BY-NC 3.0 IGO.

## Earth at night — NASA Black Marble 2016

**Source:** VIIRS Black Marble 2016 through NASA GIBS, geographic WMS
`https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi`, layer
`VIIRS_Black_Marble`, time `2016-01-01`, fetched 2026-12-23 as 8×4 GetMap
requests of 1024² (45° each) and joined into one 8192×4096 JPEG (quality 88).
Longitude −180° is the left edge and +90° the top.

**License:** NASA data, U.S. public domain; no endorsement implied. Credit:
NASA Earth Observatory / GIBS.

**Used by** `src/render/cesium/dayNight.js` for the photorealistic 3D tiles'
night side (the globe reads the same layer live from GIBS).

## Frame

Both layers are in ICRF/J2000. The cube faces use the WebGL face layout, +X
to the March equinox and +Z to the north celestial pole, uploaded without
`flipY`.
