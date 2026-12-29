# Small country outlines

`small_countries.json` holds the outlines of 13 countries and territories that
Natural Earth draws at the wrong size: at its 1:10m scale Monaco (2 km²) is
17 km², mostly France, and the Vatican a few metres across. `src/data/adminBoundaries.js`
uses them in place of Natural Earth's; names and codes still come from
Natural Earth.

**Source:** [geoBoundaries](https://www.geoboundaries.org) gbOpen ADM0 (Runfola
et al. 2020, https://doi.org/10.1371/journal.pone.0231866), commit `9469f09`. The
SHA-256 of each file is in the pack's `meta`.

| Code | Name | Area here | Natural Earth pack | Made from | Licence |
|------|------|-----------|--------------------|-----------|---------|
| ASM | American Samoa | 193 km² | 173 km² | Sentinel-2 land cover | CC BY 4.0 |
| BMU | Bermuda | 52 km² | 65 km² | Sentinel-2 land cover | CC BY 4.0 |
| COK | Cook Islands | 218 km² | 116 km² | Sentinel-2 land cover | CC BY 4.0 |
| GIB | Gibraltar | 6.3 km² | 3.8 km² | Sentinel-2 land cover | CC BY 4.0 |
| LIE | Liechtenstein | 160 km² | 137 km² | OpenStreetMap | ODbL 1.0 |
| MCO | Monaco | 2.0 km² | 17 km² | OpenStreetMap | ODbL 1.0 |
| MDV | Maldives | 184 km² | 31 km² | Sentinel-2 land cover | CC BY 4.0 |
| MHL | Marshall Islands | 126 km² | 100 km² | OpenStreetMap | ODbL 1.0 |
| NRU | Nauru | 22 km² | 28 km² | OpenStreetMap | ODbL 1.0 |
| SGP | Singapore | 726 km² | 514 km² | Urban Redevelopment Authority | ODbL 1.0 |
| SYC | Seychelles | 483 km² | 379 km² | Simple Maps | CC BY 4.0 |
| TUV | Tuvalu | 22 km² | 7 km² | OpenStreetMap | ODbL 1.0 |
| VAT | Vatican City | 0.51 km² | 0.01 km² | Wikimedia Commons | Public domain |

The ODbL outlines are a derivative of OpenStreetMap, © OpenStreetMap
contributors (https://www.openstreetmap.org/copyright), and are offered under the
[Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/).

**Changes:** Douglas-Peucker with a tolerance scaled to the area (3 m for the
Vatican, up to 110 m), five decimals, parts under 0.02 km² dropped, rings stored
open as integer deltas.

**Not here**, as geoBoundaries has no better outline: Macao, Sint Maarten,
Saint Martin, Norfolk Island, the Pitcairn Islands, Palau, Anguilla, Guernsey and
Saint Barthélemy keep Natural Earth's.

**Rebuild:** `node scripts/build-small-countries.mjs`
