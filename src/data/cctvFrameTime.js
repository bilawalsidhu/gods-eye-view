/**
 * The response header in which a camera source that sets `framesCarryTime`
 * gives each frame's capture time, in milliseconds since the epoch.
 */
export const CCTV_FRAME_TIME_HEADER = 'X-CCTV-Frame-Time';

/** The latest time a Date can hold. */
export const MAX_TIME_MS = 8.64e15;

/** A frame-time header's value as epoch ms, or null when absent or malformed. */
export function cctvFrameTimeMs(value) {
  const text = String(value ?? '').trim();
  if (!/^\d{1,16}$/.test(text)) return null;
  const ms = Number(text);
  return ms > 0 && ms <= MAX_TIME_MS ? ms : null;
}
