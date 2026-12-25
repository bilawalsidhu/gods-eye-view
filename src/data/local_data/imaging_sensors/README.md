# Imaging sensor pack

Swath widths and ground resolutions for 62 Earth-observation platforms and
constellations, matched to satellites by NORAD catalog number or by their
CelesTrak name. The orbital view draws a satellite's sensor swath to scale and
lets it zoom past 8x only as far as that swath (`src/layers/satellites/sensors.js`,
`src/data/imagingSensors.js`, `orbitalMaxZoom` in `src/cockpitOrbital.js`).

| File | Content | Entries |
|------|---------|---------|
| `imaging_sensors.json` | Platform, match rule, operator, instruments, altitude, imaging modes (swath km, best ground resolution m), narrowest standard swath, sources, unverified fields | 62 |

**Compiled:** 2026-11-04, by hand from the pages cited per entry (`sources`).
Each match pattern was checked against CelesTrak's active list that day.
**Added 2026-12-07:** MetOp, FengYun-3, StriX, QPS-SAR, PAZ, RADARSAT-2,
SAOCOM, Gaofen-6, -7 and -14, and the geostationary GEO-KOMPSAT-2A,
FengYun-4B, INSAT-3DR/3DS and Elektro-L, their match patterns checked against
CelesTrak's active list the same day. Several cite the CEOS MIM Database
(https://database.eohandbook.com, CC BY 4.0).
Altitude is the nominal value from a cited source; where none was found it is
the median altitude of the matching satellites from CelesTrak GP data, noted in
`unverified`. The app zooms on the live altitude, not this one.

**Narrowest standard swath** is the narrowest continuous standard imaging swath
or scene width (cross-track); for a geostationary imager, the narrower side of
its smallest standard scan area. Some listed modes are left out of it:

- Sampling modes: SAR wave vignettes, and Himawari's Landmark Area scans
  (1000 × 500 km), so Himawari's narrowest is the 1000 km Target Area.
- Generations the operator has retired: PlanetScope's Dove Classic and Dove-R
  (about 25 km scenes, imagery until April 2022 per Planet) stay in `modes`,
  while its narrowest is the SuperDove's 32.5 km. The `^FLOCK ` name rule
  would also match those older Doves.

**How each sensor images.** The orbital view draws the ridden satellite's
Swath (what its sensor sees in its standard mode) and Reach (where it can
point) on the ground along its track (`src/cockpitSwath.js`). Each entry says
how its sensor images:

| Field | Meaning |
|-------|---------|
| `imagingMode` | `continuous_pushbroom` (scans along the track on a standing plan), `tasked_agile` (points where it is tasked), `side_looking_sar` (radar looking to one side) or `geostationary` |
| `maxOffNadirDeg` | The furthest it points from straight down **in routine collection**, degrees: the operator's collection or accessible-area limit, not the most the platform can slew |
| `lookSide` | Radar: the sides it can look to, `right`, `left` or `both`, relative to the direction of flight |
| `usualLookSide` | Radar that can look both ways: the side it usually looks to, `right` or `left` |
| `incidenceDeg` | Radar: `[near, far]`, the incidence range it uses, degrees |
| `standardMode` | The index in `modes` of the mode drawn as the Swath. A radar's Swath is drawn from its standard mode's own `incidenceDeg` |
| `tasked` | `true` when it images only where it is tasked, `false` when it images on a standing plan |
| `needsDaylight` | `true` when its standard mode is reflective optical (visible to shortwave infrared); `false` for thermal, night-band and radar |
| `usualOffNadirDeg` | Agile optical: the furthest it points in ordinary orders (the operator's default or standard limit), degrees; left out where it equals `maxOffNadirDeg` |
| `usualIncidenceDeg` | Radar: `[near, far]`, the incidence range of its full-performance or nominal beams, degrees; left out where it equals `incidenceDeg` |
| `constellation` | The satellite's family name (`Sentinel-2`, `WorldView`, `COSMO-SkyMed`), given with each of its passes |

Imaging passes counts a pass as in reach only inside the usual limits; a
pass between them and the maximum is listed as at the edge of reach.

A radar's `maxOffNadirDeg` is derived, not published: the off-nadir angle η
of the far end of `incidenceDeg` at the entry's `altitudeKm`, from
sin η = (R / (R + h)) · sin θ on a sphere of radius R = 6371.0088 km, rounded
to 0.1°. Its `unverified` list says so (`maxOffNadirDeg derived from
incidenceDeg`). A
missing or invalid value is null: with no `imagingMode`, a radar draws nothing
and anything else is drawn as `continuous_pushbroom`; with no
`maxOffNadirDeg`, no Reach; a radar with no `lookSide` or incidence draws
nothing. A value no source publishes is left out rather than guessed, and
named in `unverified` as `<field> (not published: ...)`: a radar that looks
both ways with no published usual side (ICEYE, Capella, Umbra, Gaofen-3)
draws only its Reach, and an agile satellite with no published pointing limit
(Jilin-1, SuperView) only its Swath. A radar draws its Swath only where its
standard mode has its own `incidenceDeg` and the ground between its near and
far incidence is at most 1.5× the mode's `swathKm`; a mode that can be placed
anywhere in a wider range (TerraSAR-X, COSMO-SkyMed, CSG, ALOS-2, KOMPSAT-5)
draws only the Reach, while the HUD still reads the mode's `swathKm`. NISAR
images its whole 33–47° range in one SweepSAR swath, so its one mode carries
that range. A value converted from another
published quantity (Capella's look angles, Umbra's grazing angles) is named
in `unverified` too.

The imaging fields were compiled on 2026-11-28 from the operators' and
agencies' mission pages, product specifications and tasking guides (ESA
SentiWiki and Earth Online, NASA and ASF, CSA, DLR, ASI, JAXA, the Vantor
WorldView tasking guide, Planet's tasking guide, ICEYE, Capella) and eoPortal,
cited per entry. The usual limits were added on 2026-12-07 from the same
kinds of source (the Vantor tasking default, DLR's full-performance ranges,
JAXA's nominal beam, ICEYE's performant range, the Disasters Charter's
KOMPSAT-5 page, Umbra's suggested grazing angles); RCM's is inferred and
named in `unverified`. COSMO-SkyMed's and CSG's 20–50° were added on
2026-12-08 from ASI's CSG System and Products Description, where Stripmap
keeps its full 40 km swath only up to 50°; the first generation's document
gives no such range, so its entry names the value in `unverified`.

Resurs-P No. 4 (`resurs-p4`, its Geoton-L1 imager: a 38 km swath from the
475 km reference altitude, pointed up to ±45° in roll and pitch for route
imaging) was added on 2026-12-05 from RKTs Progress's Resurs-P sheet, eoPortal,
the operator's (JSC Russian Space Systems) published abstract and WMO OSCAR;
its catalog number and CelesTrak name (`RESURS-P 4`, NORAD 59371) were checked
against CelesTrak's `resource` group as archived on 2026-12-04.

**Unverified values.** A value not confirmed on an opened page is named in the
entry's `unverified` list. `swathConfirmed` is false when the narrowest swath is
missing or unverified; such a platform keeps the base 1–8x zoom steps:

- Landsat 9 (swath inferred from Landsat 8), ResourceSat-2 (LISS-3 swath),
  SuperView Neo-1 (12 km from search snippets only), BlackSky and Meteosat
  MTG FCI (no swath found).

## Sources and licences

The values are individual specification facts, each cited from the
operator's or agency's official pages listed per entry in `sources`. No text or
images are copied. The main sources:

- **Operator and agency pages and spec sheets** (NASA, USGS, NOAA/NESDIS,
  ESA SentiWiki and Earth Online, EUMETSAT, JAXA, ISRO/NRSC, INPE, CSA, DLR,
  JMA, ASI, KARI, China's Ministry of Natural Resources (LASAC), Planet,
  Vantor (formerly Maxar) datasheet pages, L3Harris, China Siwei, BlackSky,
  Airbus and KOMPSAT-5 via the Disasters Charter, ICEYE, Capella, Umbra,
  Satellogic, Chang Guang).
- **Academic papers and proceedings** (Sensors papers on Gaofen-3, KARI's
  ACRS 2012 paper on KOMPSAT-3, CAST's IAC-16 abstract on Gaofen-2).
- **eoPortal** (ESA's mission directory, an institutional source): a swath
  read there counts as confirmed. It is cited beside the operator's and
  agency's pages, and alone for values they do not give (the wider modes of
  Gaofen-3 and COSMO-SkyMed Second Generation, and a few other entries).
  Gaofen-1 takes eoPortal's 69 km PMS and 830 km WFV swaths by maintainer
  choice; a 2019 Chinese lecture and a Sensors paper give 60 and 800 km.
  NISAR looks left, as NASA and ASF give it; eoPortal's page, also cited,
  calls it primarily right-looking.
- **CEOS MIM Database** (https://database.eohandbook.com): CC BY 4.0 since
  7 September 2026, with the credit "CEOS MIM Database,
  https://database.eohandbook.com". No entry relies on it yet; credit it if
  values are taken from it later.

Listed in DATA_SOURCES.md and in the app's Data attribution popover.
