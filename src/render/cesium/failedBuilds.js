/**
 * @module render/cesium/failedBuilds
 * @description Keep a shape whose build failed in a web worker from stopping
 * the globe.
 *
 * Cesium builds most shapes in workers. When a worker fails, the shape's
 * `Primitive` keeps the worker's error and throws it on every frame after, so
 * the render loop stops and Retry stops it again. A worker that fetches
 * something itself (the ground-line worker loads Cesium's
 * `approximateTerrainHeights.json`) fails when the network or the server
 * goes away, and its error arrives as a copy without its class: a failed
 * request is a bare `{statusCode, response, responseHeaders}`.
 *
 * After a worker task fails, every primitive holding such an error drops it
 * at the start of the next frame, or a timer turn later if no frame comes:
 * that shape draws nothing, and the rest of the globe draws on. A pick in
 * that short gap can still throw it. Retry sets aside a failed build no task
 * announced. A worker whose terrain heights failed to load keeps that failure
 * until the page reloads, so a ground line it builds later fails too and is
 * left out the same way.
 */
import * as Cesium from 'cesium';
import { describeErrorForLog } from '../../app/errors.js';
import {
  dropFailedBuildError,
  failedBuildIn,
  onEngineTaskFailed,
  orderedGroundLayers,
} from './internals.js';

/**
 * Drop the error of every primitive in `scene` whose build failed.
 * @param {object} scene Cesium Scene.
 * @returns {unknown[]} The errors dropped.
 */
export function setAsideFailedBuilds(scene) {
  const dropped = [];
  const stack = [scene?.primitives, scene?.groundPrimitives].filter(Boolean);
  while (stack.length > 0) {
    const item = stack.pop();
    if (item instanceof Cesium.PrimitiveCollection) {
      for (let i = 0; i < item.length; i += 1) stack.push(item.get(i));
      continue;
    }
    if (item instanceof Cesium.OrderedGroundPrimitiveCollection) {
      stack.push(...orderedGroundLayers(item));
      continue;
    }
    if (item?.handlesWorkerBuildFailure) continue;
    const failed = failedBuildIn(item, Cesium);
    if (failed) dropped.push(dropFailedBuildError(failed, item));
  }
  return dropped;
}

/** Warn about a shape that was left out without logging raw worker data. */
export function warnFailedBuild(error) {
  console.warn(
    '[Render] A shape failed to build and is left out:',
    describeErrorForLog(error),
  );
}

/**
 * After each failed worker task, set aside the builds it failed in `scene`:
 * once the rejection has reached them, at the next `preUpdate` or timer
 * turn, whichever comes first.
 * @param {object} scene Cesium Scene.
 * @param {object} [options]
 * @param {(cb: () => void) => () => void} [options.onTaskFailed]
 * @param {(fn: () => void) => () => void} [options.defer]
 * @param {(error: unknown) => void} [options.logSetAside]
 * @returns {() => void} Stops guarding.
 */
export function guardFailedBuilds(
  scene,
  {
    onTaskFailed = (cb) => onEngineTaskFailed(Cesium, cb),
    defer = (fn) => {
      const timer = setTimeout(fn, 0);
      return () => clearTimeout(timer);
    },
    logSetAside = warnFailedBuild,
  } = {},
) {
  let cancelCheck = null;
  const check = () => {
    cancelCheck?.();
    cancelCheck = null;
    for (const error of setAsideFailedBuilds(scene)) logSetAside(error);
  };
  const offFailed = onTaskFailed(() => {
    // The task's promise settles after this event: check a turn later.
    cancelCheck ??= defer(check);
  });
  const offFrame = scene.preUpdate?.addEventListener(() => {
    if (cancelCheck) check();
  });
  return () => {
    offFailed();
    offFrame?.();
    cancelCheck?.();
    cancelCheck = null;
  };
}
