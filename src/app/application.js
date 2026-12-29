import { APPLICATION_VIEWS } from '../ui/views/index.js';
import { createApplicationCore } from './applicationCore.js';

/**
 * Own application startup and teardown without importing an application entry,
 * rendering `APPLICATION_VIEWS` (including the default Omnibar) into the page.
 * Optional `views` overrides or extends individual view components.
 * @param {{createScene:Function,createControls:Function,createData:Function,createTools:Function,omitViews?:string[],viewProps?:Object<string, object>,views?:Object<string, object>}} constructors
 * @returns {{start:Function,destroy:Function,subscribe:Function,getState:Function,getComponents:Function}}
 */
export function createApplication({ views = null, ...options }) {
  return createApplicationCore({
    ...options,
    views: views ? { ...APPLICATION_VIEWS, ...views } : APPLICATION_VIEWS,
  });
}
