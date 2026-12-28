/**
 * @module render/cesium/plugin
 * @description The Cesium renderer plugin made with options:
 * `cameraController`, a camera controller's factory, which then drives
 * Cesium's camera and takes the user's input in place of Cesium's own controls
 * (`controlledCamera.js`), plus optional `createGpuIcons` and
 * `createPointSets` factories overriding the Cesium draw port's GPU icon set
 * and point set hosts. Without options it is the default plugin the
 * application scene loads (`application.js`).
 */
export { createCesiumRendererPlugin } from './appRenderer.js';
