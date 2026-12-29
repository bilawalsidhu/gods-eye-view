import * as Cesium from 'cesium';

// As Cesium leaves a Primitive whose geometry worker failed.
export function failBuild(primitive, error = new Error('worker build failed')) {
  primitive._state = Cesium.PrimitiveState.FAILED;
  primitive._error = error;
  return error;
}

export function failInnerBuild(primitive, error) {
  return failBuild((primitive._primitive = new Cesium.Primitive()), error);
}
