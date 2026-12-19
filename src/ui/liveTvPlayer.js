const PLAY_TIMEOUT_MS = 15_000;

function playbackError(message) {
  return new Error(
    `${message}. The broadcast may be offline, CORS-blocked, or geo-restricted.`,
  );
}

/** A single HLS lease for the floating Live TV player's video element. */
export function createLiveTvVideoPlayer(
  video,
  { loadHls = () => import('hls.js'), timeoutMs = PLAY_TIMEOUT_MS } = {},
) {
  if (!video) throw new TypeError('Live TV video element is required');
  let generation = 0;
  let hls = null;
  let timer = null;
  let rejectPending = null;
  let detachListeners = null;

  function releaseMedia() {
    if (timer) clearTimeout(timer);
    timer = null;
    detachListeners?.();
    detachListeners = null;
    rejectPending = null;
    hls?.destroy();
    hls = null;
    video.pause();
    video.removeAttribute('src');
    video.load();
  }

  function stop() {
    generation += 1;
    const reject = rejectPending;
    releaseMedia();
    reject?.(new Error('Live TV playback stopped'));
    return Promise.resolve();
  }

  async function play(_channel, stream) {
    await stop();
    const currentGeneration = generation;
    video.crossOrigin = 'anonymous';
    video.playsInline = true;
    video.preload = 'none';

    return new Promise(async (resolve, reject) => {
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        if (currentGeneration !== generation) {
          reject(error || new Error('Live TV playback stopped'));
          return;
        }
        if (timer) clearTimeout(timer);
        timer = null;
        detachListeners?.();
        detachListeners = null;
        rejectPending = null;
        if (error) {
          hls?.destroy();
          hls = null;
          video.pause();
          video.removeAttribute('src');
          video.load();
          reject(error);
        } else resolve(true);
      };
      rejectPending = (error) => finish(error);
      const onPlaying = () => finish();
      const onError = () =>
        finish(playbackError('The video element could not play this stream'));
      video.addEventListener('playing', onPlaying);
      video.addEventListener('error', onError);
      detachListeners = () => {
        video.removeEventListener('playing', onPlaying);
        video.removeEventListener('error', onError);
      };
      timer = setTimeout(
        () => finish(playbackError('The broadcast did not start in time')),
        timeoutMs,
      );

      try {
        const module = await loadHls();
        if (currentGeneration !== generation) return;
        const Hls = module.default;
        if (Hls?.isSupported?.()) {
          hls = new Hls({ enableWorker: true, lowLatencyMode: true });
          hls.on(Hls.Events.ERROR, (_event, data) => {
            if (data?.fatal)
              finish(
                playbackError('The HLS player reported a fatal stream error'),
              );
          });
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            video
              .play()
              .catch(() =>
                finish(playbackError('Playback was blocked by the browser')),
              );
          });
          hls.loadSource(stream.url);
          hls.attachMedia(video);
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = stream.url;
          video.load();
          video
            .play()
            .catch(() =>
              finish(playbackError('Playback was blocked by the browser')),
            );
        } else {
          finish(new Error('HLS playback is not supported by this browser'));
        }
      } catch (error) {
        finish(
          error instanceof Error
            ? playbackError(error.message)
            : playbackError('The HLS player could not be loaded'),
        );
      }
    });
  }

  async function pause() {
    video.pause();
  }

  async function resume() {
    await video.play();
  }

  return {
    play,
    stop,
    pause,
    resume,
    setMuted(value) {
      video.muted = Boolean(value);
    },
    setVolume(value) {
      video.volume = Math.max(0, Math.min(1, Number(value)));
    },
    get muted() {
      return video.muted;
    },
    get volume() {
      return video.volume;
    },
    pictureInPicture() {
      if (typeof video.requestPictureInPicture !== 'function')
        throw new Error('Picture-in-Picture is not supported by this browser');
      return video.requestPictureInPicture();
    },
    destroy() {
      return stop();
    },
  };
}
