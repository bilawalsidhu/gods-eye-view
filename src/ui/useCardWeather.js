import { hasInjectionContext, inject, ref, unref, watch } from 'vue';
import {
  CARD_WEATHER_FRESH_MS,
  readPointWeather,
  WEATHER_RETRY_MS,
  weatherPoint,
} from './viewWeather.js';

export function useCardWeather(location, store) {
  const weather = ref(null);
  const zone = ref(null);
  const pending = ref(false);
  const shown = hasInjectionContext() ? inject('contextViewShown', true) : true;
  let nextRead = 0;
  let held = null;
  const fresh = () => held && Date.now() - held.readAt < CARD_WEATHER_FRESH_MS;
  watch(
    [() => weatherPoint(location()), () => unref(shown)],
    ([point, visible], [previousPoint], onCleanup) => {
      if (point !== previousPoint) {
        weather.value = zone.value = null;
        pending.value = Boolean(point);
        nextRead = 0;
        held = null;
      }
      if (!point || !visible) return;
      if (fresh()) store.publishCardWeather?.(point, held);
      else if (Date.now() < nextRead)
        store.publishCardWeather?.(point, { retryAt: nextRead });
      const { lat, lon } = location();
      const controller = new AbortController();
      let reading = false;
      async function read() {
        if (
          reading ||
          Date.now() < nextRead ||
          globalThis.document?.visibilityState === 'hidden'
        )
          return;
        reading = true;
        const asking = readPointWeather(
          (signal) => store.readWeather(lat, lon, { exactPoint: true, signal }),
          point,
          controller.signal,
        );
        if (!fresh()) store.publishCardWeather?.(point, { inFlight: asking });
        const result = await asking;
        if (controller.signal.aborted) return;
        reading = false;
        pending.value = false;
        weather.value = result.reading;
        zone.value = result.zone;
        const readAt = Date.now();
        if (result.reading) {
          held = {
            reading: result.reading,
            freshnessAt: result.freshnessAt,
            readAt,
          };
          nextRead = readAt + CARD_WEATHER_FRESH_MS;
          store.publishCardWeather?.(point, held);
        } else {
          held = null;
          nextRead = readAt + WEATHER_RETRY_MS;
          store.publishCardWeather?.(point, { retryAt: nextRead });
        }
      }
      const stop = watch(() => store.tick, read, { immediate: true });
      onCleanup(() => {
        controller.abort();
        store.publishCardWeather?.(point, null);
        stop();
      });
    },
    { immediate: true },
  );
  return { weather, zone, pending };
}
