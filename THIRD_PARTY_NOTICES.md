# Third-party software notices

The project depends on third-party npm packages whose own licenses apply. This
file records the packages added for the browser-local SDR feature, the
Street Level viewer, the Data Library's GeoParquet reader, the GNSS Integrity
layer's hexagon grid, Recent Imagery's Sentinel-2 reader, workflow buffers and browser-local AI; the complete resolved dependency inventory remains in
`package-lock.json`.

## Browser local AI

- `@huggingface/transformers` 4.3.0: Apache License 2.0.
  Source and license: <https://github.com/huggingface/transformers.js>.
- `onnxruntime-web` 1.31.0-dev.20260914-8d85527a0: MIT.
  Source and license: <https://github.com/microsoft/onnxruntime>.
- `@diffusionstudio/piper-wasm` 1.0.0: npm package metadata declares MIT.
  Its phonemizer build includes eSpeak NG, which retains GPL v3 terms.
  The npm package's MIT metadata does not relicense that component.
  Source, build instructions and generated assets:
  <https://github.com/diffusionstudio/piper-wasm>;
  phonemizer sources: <https://github.com/wide-video/piper-phonemize>;
  eSpeak NG sources and license: <https://github.com/rhasspy/espeak-ng>.
  The shipped license and source directions are in `public/licenses/`.

Model weights are downloaded by the user from their pinned Hugging Face
repositories, rather than redistributed in this repository. Bonsai, Whisper
and individual Piper voices keep their own model-card licenses and attribution;
the exact sources are recorded in `src/voice/localModels.json`.

## Web RTL-SDR

- Package: `@jtarrio/webrtlsdr` 3.0.6
- Author: Jacobo Tarrio Barreiro; portions copyright Google Inc.
- Source: <https://github.com/jtarrio/webrtlsdr>
- License: Apache License 2.0
- License text: <https://www.apache.org/licenses/LICENSE-2.0>

## Signals

- Package: `@jtarrio/signals` 0.10.1
- Author: Jacobo Tarrio Barreiro
- Source: <https://github.com/jtarrio/signals>
- License: Apache License 2.0
- License text: <https://www.apache.org/licenses/LICENSE-2.0>

## MapillaryJS

- Package: `mapillary-js` 4.1.2 (loaded on demand by the Street Level viewer,
  with its stylesheet `dist/mapillary.css`)
- Author: Copyright (c) Facebook, Inc. and its affiliates
- Source: <https://github.com/mapillary/mapillary-js>
- License: MIT
- License text: <https://github.com/mapillary/mapillary-js/blob/main/LICENSE>

## RxJS (MapillaryJS dependency)

- Package: `rxjs` 7.8.2
- Author: Google, Inc., Netflix, Inc., Microsoft Corp. and contributors
- Source: <https://github.com/ReactiveX/rxjs>
- License: Apache License 2.0
- License text: <https://www.apache.org/licenses/LICENSE-2.0>

## three.js (MapillaryJS dependency)

- Package: `three` 0.134.0
- Author: Copyright © 2010-2021 three.js authors
- Source: <https://github.com/mrdoob/three.js>
- License: MIT
- License text: <https://github.com/mrdoob/three.js/blob/dev/LICENSE>

## hyparquet

- Package: `hyparquet` 1.31.2 (loaded on demand when a Data Library
  GeoParquet entry is switched on)
- Author: Hyperparam
- Source: <https://github.com/hyparam/hyparquet>
- License: MIT

## fzstd (hyparquet ZSTD decompressor)

- Package: `fzstd` 0.1.1
- Author: Copyright (c) 2020 Arjun Barrett
- Source: <https://github.com/101arrowz/fzstd>
- License: MIT

## kdbush

- Package: `kdbush` 4.0.2 (the screen index that groups points drawn too
  close together into clusters)
- Author: Copyright (c) 2018, Vladimir Agafonkin
- Source: <https://github.com/mourner/kdbush>
- License: ISC

## H3 (h3-js)

- Package: `h3-js` 4.4.0 (the GNSS Integrity layer's H3 hexagon cells)
- Author: Copyright 2017-2021 Uber Technologies, Inc. (includes the H3 C
  library 4.4.1, compiled to JavaScript)
- Source: <https://github.com/uber/h3-js>
- License: Apache License 2.0
- License text: <https://www.apache.org/licenses/LICENSE-2.0>

## geotiff

- Package: `geotiff` 2.1.3, bundled in the Recent Imagery COG worker
- Author: EOX IT Services GmbH and contributors
- Source: <https://github.com/geotiffjs/geotiff.js>
- License: MIT
- Dependencies: lerc 3.0.0 and web-worker 1.5.0 ([Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0)), pako 2.1.0 (MIT AND Zlib), zstddec 0.1.0 (MIT AND BSD-3-Clause), quick-lru 6.1.2, parse-headers 2.0.6 and @petamoriken/float16 3.9.3 (MIT), xml-utils 1.10.2 (CC0-1.0).

## Clipper2 (clipper2-ts)

- Package: `clipper2-ts` 3.0.0, loaded only when a workflow run has a buffer
- Author: Angus Johnson (Clipper2); TypeScript port by Jeremy Tribby
- Source: <https://github.com/countertype/clipper2-ts>
- License: Boost Software License 1.0
- License text: <https://www.boost.org/LICENSE_1_0.txt>
