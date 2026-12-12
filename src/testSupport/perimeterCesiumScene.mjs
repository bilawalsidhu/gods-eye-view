// A Cesium scene double for Fire Perimeters tests, with primitive collections,
// preRender and postRender events, and rings to draw.
import * as Cesium from 'cesium';

Cesium.ContextLimits._minimumAliasedLineWidth = 1;
Cesium.ContextLimits._maximumAliasedLineWidth = 10;

export function fakeScene() {
  const added = [];
  return {
    added,
    postRender: new Cesium.Event(),
    preRender: new Cesium.Event(),
    camera: { positionWC: new Cesium.Cartesian3(2e7, 0, 0) },
    frameState: { mode: Cesium.SceneMode.SCENE3D },
    updateHeight: () => () => {},
    getHeight: () => undefined,
    primitives: {
      add: (p) => (added.push(p), p),
      remove: (p) => {
        const at = added.indexOf(p);
        if (at >= 0) added.splice(at, 1);
        return at >= 0;
      },
      length: 0,
    },
    requestRender() {},
    isDestroyed: () => false,
  };
}
export const all = (host, out = []) => {
  out.push(host);
  if (host instanceof Cesium.PrimitiveCollection)
    for (let i = 0; i < host.length; i++) all(host.get(i), out);
  return out;
};
export const circle = (lon, lat, r, n) => {
  const ring = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    ring.push([lon + r * Math.cos(a), lat + r * Math.sin(a)]);
  }
  ring.push(ring[0]);
  return ring;
};
export const square = (lon, lat) => [
  [lon, lat],
  [lon + 0.01, lat],
  [lon + 0.01, lat + 0.01],
  [lon, lat + 0.01],
  [lon, lat],
];
