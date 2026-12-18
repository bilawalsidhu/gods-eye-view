/**
 * @module render/cesium/failedBuilds
 * @description A Cesium Primitive whose worker build failed throws its error
 * every frame and stops the loop. This drops such errors (see
 * docs/CURRENT-STATE.md). A pick between the worker rejection and the next
 * check can still throw. A worker whose terrain heights failed keeps failing
 * ground lines until reload.
 */
import * as Cesium from 'cesium';
import { describeErrorForLog } from '../../app/errors.js';
import {
  dropFailedBuildError,
  failedBuildIn,
  onEngineTask,
  orderedGroundLayers,
} from './internals.js';

/**
 * Drop and log the error of every primitive in `scene` whose build failed.
 * Skips items with `handlesWorkerBuildFailure`, which handle their own failure.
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
  for (const error of dropped)
    console.warn(
      '[Render] A shape failed to build and is left out:',
      describeErrorForLog(error),
    );
  return dropped;
}

/**
 * After any failed worker task (in any scene), set aside every failed build
 * in `scene` at the next `preUpdate` or timer turn, whichever comes first.
 * @param {object} scene Cesium Scene.
 * @returns {() => void} Stops guarding.
 */
export function guardFailedBuilds(scene) {
  let timer = null;
  const check = () => {
    clearTimeout(timer);
    timer = null;
    setAsideFailedBuilds(scene);
  };
  const offTask = onEngineTask(Cesium, (error) => {
    if (error === undefined) return;
    // The task's promise settles after this event: check a turn later.
    timer ??= setTimeout(check, 0);
  });
  const offFrame = scene.preUpdate?.addEventListener(() => {
    if (timer !== null) check();
  });
  return () => {
    offTask();
    offFrame?.();
    clearTimeout(timer);
    timer = null;
  };
}
