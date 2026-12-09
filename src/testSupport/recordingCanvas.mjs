/**
 * A 2D canvas context that draws nothing and records each call: its name,
 * its arguments and whether a line dash was set at the time. Properties
 * (fillStyle, lineWidth, …) are kept as set.
 * @returns {CanvasRenderingContext2D & {calls: Array<{name: string,
 *   args: unknown[], dashed: boolean}>}}
 */
export function recordingContext() {
  const calls = [];
  let dash = [];
  return new Proxy(
    {},
    {
      get(target, name) {
        if (name === 'calls') return calls;
        if (name in target) return target[name];
        if (typeof name !== 'string') return undefined;
        return (...args) => {
          if (name === 'setLineDash') dash = args[0] ?? [];
          calls.push({ name, args, dashed: dash.length > 0 });
        };
      },
      set(target, name, value) {
        target[name] = value;
        return true;
      },
    },
  );
}
