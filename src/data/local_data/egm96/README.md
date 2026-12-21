# EGM96 geoid grid

The geoid undulation N (metres from the WGS84 ellipsoid up to mean sea level)
that `src/data/geoid.js` reads to turn mean-sea-level heights into the
ellipsoidal heights the globe draws.

| File | Content | Size |
| ---- | ------- | ---- |
| `egm96_15.bin.gz` | 721 rows (90° N to 90° S) × 1,440 columns (0° E eastward), a node each 15', int16 centimetres; stored as prediction residuals, gzipped | 530,583 bytes (2,076,480 decoded) |

**Source:** the NGA EGM96 15' grid, as carried by
[`egm96-universal`](https://github.com/nicolas-van/egm96-universal) 1.1.1
(base64 in `dist/egm96-universal.esm.js`).

**License:** EGM96 is a US Government (NGA/NASA) work in the public domain;
`egm96-universal` is MIT.

**Build:** `node scripts/build-egm96-grid.mjs`, which describes the encoding.
Hosts send the file as it is (an `octet-stream` is not compressed on the way),
so it is stored small: each node as what is left after predicting it from its
neighbours, then gzip. `decodeGeoidGrid` in `geoid.js` undoes it, at the first
`ensureGeoidReady()`, into exactly the big-endian bytes the package decodes.
`src/data/geoid.egm96.test.mjs` checks that, and `geoidHeight` against the
package's `meanSeaLevel`, bit for bit.
