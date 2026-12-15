import { nextTick } from 'vue';
import { useLiveTvStore } from './stores/liveTv.js';
import { applicationPinia } from './vueRuntime.js';
import { createLiveTvVideoPlayer } from './liveTvPlayer.js';

const MIN_WIDTH = 320;
const MIN_HEIGHT = 360;
const EDGE_PADDING = 12;

function bounds(windowRef) {
  return {
    width: Math.max(1, windowRef.innerWidth - EDGE_PADDING * 2),
    height: Math.max(1, windowRef.innerHeight - EDGE_PADDING * 2),
  };
}

export class LiveTvControls {
  constructor({
    layer,
    dataManager,
    document: documentRef = globalThis.document,
    window: windowRef = globalThis.window,
    store = useLiveTvStore(applicationPinia()),
  }) {
    if (!layer) throw new TypeError('Live TV layer is required');
    this.layer = layer;
    this.dataManager = dataManager;
    this.document = documentRef;
    this.window = windowRef;
    this.store = store;
    this.destroyed = false;
    this.layout = { x: null, y: 80, width: 440, height: 640 };
    this.open = false;
    this.collapsed = false;
    this.muted = false;
    this.volume = 0.8;
    this.panelError = '';
    this.drag = null;
    this.resize = null;
    this.previousEnabled = false;
    this.video = null;
    this.player = null;
    this.storeOwner = this.store.connect({
      'set-country': (code) => this.layer.selectCountry(code),
      search: (value) => this.layer.setSearch(value),
      category: (value) => this.layer.setCategory(value),
      'play-channel': (id) => this.run(() => this.layer.playChannel(id)),
      'play-pause': () => this.playPause(),
      mute: () => this.setMuted(!this.muted),
      volume: (value) => this.setVolume(value),
      previous: () => this.run(() => this.layer.nextChannel({ direction: -1 })),
      next: () => this.run(() => this.layer.nextChannel({ direction: 1 })),
      'next-working': () =>
        this.run(() => this.layer.nextChannel({ direction: 1 })),
      pip: () => this.run(() => this.player?.pictureInPicture()),
      fullscreen: () => this.fullscreen(),
      minimize: () => {
        this.collapsed = !this.collapsed;
        this.publish();
      },
      dock: () => this.dock(),
      close: () => this.close(),
      'move-start': (point) => this.beginMove(point),
      'resize-start': (edge, point) => this.beginResize(edge, point),
      pointermove: (point) => this.pointerMove(point),
      pointerend: () => this.endPointer(),
    });
    this.unsubscribe = this.layer.subscribe?.((state) =>
      this.onLayerState(state),
    );
    void this.ensurePlayer();
    this.onResize = () => this.clampLayout();
    this.window?.addEventListener('resize', this.onResize);
  }

  run(operation) {
    this.panelError = '';
    try {
      return Promise.resolve(operation()).catch((error) => {
        this.panelError =
          error instanceof Error ? error.message : String(error);
        this.publish();
      });
    } catch (error) {
      this.panelError = error instanceof Error ? error.message : String(error);
      this.publish();
      return Promise.resolve();
    }
  }

  async ensurePlayer() {
    await nextTick();
    if (this.destroyed || this.player) return;
    this.video = this.document?.getElementById('gev-live-tv-video');
    if (!this.video) return;
    this.player = createLiveTvVideoPlayer(this.video);
    this.player.setMuted(this.muted);
    this.player.setVolume(this.volume);
    this.layer.setPlayer?.(this.player);
  }

  onLayerState(state) {
    if (this.destroyed) return;
    this.muted = state.muted;
    this.volume = state.volume;
    if (state.enabled && !this.previousEnabled) {
      this.open = true;
      this.dock();
    } else if (!state.enabled && this.previousEnabled) {
      this.open = false;
      this.collapsed = false;
    }
    this.previousEnabled = state.enabled;
    this.publish(state);
    void this.ensurePlayer();
  }

  defaultLayout() {
    const size = bounds(this.window);
    const width = Math.min(440, size.width);
    const height = Math.min(640, size.height);
    return {
      x: Math.max(EDGE_PADDING, this.window.innerWidth - width - EDGE_PADDING),
      y: Math.max(EDGE_PADDING, Math.min(80, this.window.innerHeight - height)),
      width,
      height,
    };
  }

  dock() {
    this.layout = this.defaultLayout();
    this.publish();
  }

  clampLayout() {
    const size = bounds(this.window);
    this.layout.width = Math.max(
      Math.min(MIN_WIDTH, size.width),
      Math.min(this.layout.width, size.width),
    );
    this.layout.height = Math.max(
      Math.min(MIN_HEIGHT, size.height),
      Math.min(this.layout.height, size.height),
    );
    this.layout.x = Math.max(
      EDGE_PADDING,
      Math.min(
        this.layout.x ??
          this.window.innerWidth - this.layout.width - EDGE_PADDING,
        this.window.innerWidth - this.layout.width - EDGE_PADDING,
      ),
    );
    this.layout.y = Math.max(
      EDGE_PADDING,
      Math.min(
        this.layout.y,
        this.window.innerHeight - this.layout.height - EDGE_PADDING,
      ),
    );
    this.publish();
  }

  beginMove(point) {
    if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return;
    if (this.layout.x === null) this.layout = this.defaultLayout();
    this.drag = {
      x: point.x,
      y: point.y,
      left: this.layout.x,
      top: this.layout.y,
    };
  }

  beginResize(edge, point) {
    if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return;
    if (this.layout.x === null) this.layout = this.defaultLayout();
    this.resize = {
      edge,
      x: point.x,
      y: point.y,
      ...this.layout,
    };
  }

  pointerMove(point) {
    if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return;
    if (this.drag) {
      this.layout.x = this.drag.left + point.x - this.drag.x;
      this.layout.y = this.drag.top + point.y - this.drag.y;
      this.clampLayout();
    } else if (this.resize) {
      const { edge, x, y, ...start } = this.resize;
      const dx = point.x - x;
      const dy = point.y - y;
      if (edge.includes('e')) this.layout.width = start.width + dx;
      if (edge.includes('s')) this.layout.height = start.height + dy;
      if (edge.includes('w')) {
        this.layout.width = start.width - dx;
        this.layout.x = start.x + dx;
      }
      if (edge.includes('n')) {
        this.layout.height = start.height - dy;
        this.layout.y = start.y + dy;
      }
      this.clampLayout();
    }
  }

  endPointer() {
    this.drag = null;
    this.resize = null;
  }

  async playPause() {
    this.panelError = '';
    if (this.layer.getUIState().playbackState === 'playing')
      return this.run(() => this.layer.pausePlayback());
    if (this.layer.getUIState().playbackState === 'paused')
      return this.run(() => this.layer.resumePlayback());
    const channel = this.layer.getUIState().currentChannel;
    if (channel) return this.run(() => this.layer.playChannel(channel.id));
  }

  setMuted(value) {
    this.muted = Boolean(value);
    this.player?.setMuted(this.muted);
    this.publish();
  }

  setVolume(value) {
    this.volume = Math.max(0, Math.min(1, Number(value)));
    this.player?.setVolume(this.volume);
    this.publish();
  }

  fullscreen() {
    const element = this.document?.getElementById('gev-live-tv-panel');
    this.run(() => {
      if (!element?.requestFullscreen)
        throw new Error('Fullscreen is not supported by this browser');
      return element.requestFullscreen();
    });
  }

  close() {
    this.panelError = '';
    if (this.dataManager?.isEnabled?.('live-tv'))
      this.run(() =>
        this.dataManager.setEnabled('live-tv', false, { origin: 'user' }),
      );
    else {
      this.open = false;
      this.run(() => this.layer.stopPlayback());
      this.publish();
    }
  }

  publish(state = this.layer.getUIState()) {
    const layout = this.layout.x === null ? this.defaultLayout() : this.layout;
    this.store.publish({
      ...state,
      open: this.open,
      collapsed: this.collapsed,
      muted: this.muted,
      volume: this.volume,
      panelError: this.panelError,
      style: {
        left: `${layout.x}px`,
        top: `${layout.y}px`,
        width: `${layout.width}px`,
        height: `${layout.height}px`,
      },
      resizing: Boolean(this.resize),
    });
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.window?.removeEventListener('resize', this.onResize);
    this.layer.setPlayer?.(null);
    void this.player?.destroy();
    this.player = null;
    this.endPointer();
    this.store.detach(this.storeOwner);
    this.store.publish(null);
  }
}
