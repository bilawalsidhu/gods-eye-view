import { onMounted, ref, watch } from 'vue';

/** Keep a component's clock current while it is mounted and active. */
export function useNow(intervalMs, active = () => true) {
  const now = ref(Date.now());
  onMounted(() => {
    watch(
      active,
      (running, _, onCleanup) => {
        if (!running) return;
        const isHidden = () =>
          Boolean(
            globalThis.document?.hidden ||
            globalThis.document?.visibilityState === 'hidden',
          );
        const refresh = () => {
          now.value = Date.now();
        };
        const onTick = () => {
          if (!isHidden()) refresh();
        };
        const onVisibilityChange = () => {
          if (!isHidden()) refresh();
        };
        refresh();
        const timer = setInterval(onTick, intervalMs);
        globalThis.document?.addEventListener?.(
          'visibilitychange',
          onVisibilityChange,
        );
        onCleanup(() => {
          clearInterval(timer);
          globalThis.document?.removeEventListener?.(
            'visibilitychange',
            onVisibilityChange,
          );
        });
      },
      { immediate: true },
    );
  });
  return now;
}
