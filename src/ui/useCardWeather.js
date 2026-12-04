import { hasInjectionContext, inject, ref, unref, watch } from 'vue';
import { sharedPointWeather, weatherPoint } from './viewWeather.js';

export function useCardWeather(location, store) {
  const weather = ref(null);
  const zone = ref(null);
  const pending = ref(false);
  const shown = hasInjectionContext() ? inject('contextViewShown', true) : true;
  watch(
    [() => weatherPoint(location()), () => unref(shown)],
    ([point, visible], [previousPoint], onCleanup) => {
      if (point !== previousPoint) {
        weather.value = zone.value = null;
        pending.value = Boolean(point);
      }
      if (!point || !visible) return;
      const { lat, lon } = location();
      const controller = new AbortController();
      let reading = false;
      async function read() {
        if (reading || globalThis.document?.visibilityState === 'hidden')
          return;
        reading = true;
        const result = await sharedPointWeather(
          store,
          point,
          (signal) => store.readWeather(lat, lon, { exactPoint: true, signal }),
          controller.signal,
        );
        if (controller.signal.aborted) return;
        reading = false;
        pending.value = false;
        weather.value = result.reading;
        zone.value = result.zone;
      }
      const stop = watch(() => store.tick, read, { immediate: true });
      onCleanup(() => {
        controller.abort();
        stop();
      });
    },
    { immediate: true },
  );
  return { weather, zone, pending };
}
