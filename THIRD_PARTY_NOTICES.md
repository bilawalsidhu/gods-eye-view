# Third-party software notices

The project depends on third-party npm packages whose own licenses apply. This
file records the packages added for the browser-local SDR feature, the Street
Level viewer, and the Vite-built web shell (NAV New .apk); the complete resolved
dependency inventory remains in `package-lock.json`.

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

## CesiumJS (3D Globe)

- Package: `cesium` 1.124.0
- Source: <https://cesium.com/>
- License: Cesium Open Source License — BSD-3-Clause. The full license text
  is available at <https://cesium.com/license/>. Cesium is used for the
  3D globe visualization and bundles `.wasm`, `.glb`, `.gltf`, `.bin`, and
  `.gz` assets protected by `androidResources.noCompress` in the Android build.

## Vite Build Tool

- Package: `vite` 6.0.0
- Author: Vite Labs and contributors
- Source: <https://vitejs.dev/>
- License: MIT License

## WebSocket (Real-time Features)

- Package: `ws` 8.21.0
- Author: https://github.com/websockets/ws
- Source: <https://github.com/websockets/ws>
- License: MIT License

## Mapbox Vector Tiles

- Package: `@mapbox/vector-tile` 3.0.0
- Source: <https://github.com/mapbox/vector-tile>
- License: MIT License

## HLS.js (HTTP Live Streaming)

- Package: `hls.js` 1.7.3
- Author: browserspectator and contributors
- Source: <https://github.com/browserspectator/hls.js>
- License: MIT License

## FFmpeg Static

- Package: `ffmpeg-static` 5.3.0
- Source: <https://github.com/ffmpeg/ffmpeg>
- License: MIT License

## Satellite.js

- Package: `satellite.js` 6.0.2
- Author: Mirko Peters and contributors
- Source: <https://github.com/mirko/satellite.js>
- License: BSD-3-Clause License
