# EGM96 geoid grid

The geoid undulation N (metres from the WGS84 ellipsoid up to mean sea level)
that `src/data/geoid.js` reads to turn mean-sea-level heights into the
ellipsoidal heights the globe draws.

| File | Content | Size |
| ---- | ------- | ---- |
| `egm96_15.bin` | 721 rows (90° N to 90° S) × 1,440 columns (0° E eastward), a node each 15'; big-endian int16 centimetres, row-major | 2,076,480 bytes |

**Source:** the NGA EGM96 15' grid, as carried by
[`egm96-universal`](https://github.com/nicolas-van/egm96-universal) 1.1.1
(base64 in `dist/egm96-universal.esm.js`).

**License:** EGM96 is a US Government (NGA/NASA) work in the public domain;
`egm96-universal` is MIT.

**Build:** `node scripts/build-egm96-grid.mjs` writes the bytes the package
decodes, unchanged. `src/data/geoid.egm96.test.mjs` checks the file against the
package and `geoidHeight` against its `meanSeaLevel`, bit for bit.
