/**
 * @module render/cesium/drawQuads
 * @description The Cesium draw port's `quads` sets: each item a unit plane
 * primitive scaled to its `size`, posed by its `center` and `orientation`
 * (the plane lies in the orientation's local x–y plane, width along x,
 * height along y, its face toward local +z), textured with its image,
 * video or canvas, and its outline beside it, as a Cesium plane entity
 * draws them. An update moves, turns, resizes, shows or retextures the
 * plane where it is; only a change of pickability or of outline rebuilds
 * it.
 *
 * Choices the contract leaves open, taken conservatively:
 * - `orientation` turns the plane in the Earth-fixed frame.
 * - A canvas is read when an item first names it, as a Cesium material
 *   reads one: to show new pixels, name another canvas (two canvases in
 *   turn, say). The material takes a new image on the frame after it is
 *   named, so the two drawn frames after a change are asked for (asked
 *   for again once a hidden quad shows).
 * - A video is read into its texture once for each new frame it has, on a
 *   frame that draws its quad: Cesium's material would copy it every time the
 *   quad's primitive updates (each drawn frame, pick passes and off screen
 *   too). Its material's first update with a current frame makes the texture
 *   and always runs, on whatever pass comes first, a pick pass or a quad out
 *   of view included, so the quad never draws or picks without one. After
 *   that, its update runs only on a render pass that draws the quad (not a
 *   pick pass; the quad shown, in the view and not behind the globe), and only
 *   when the video reported a frame since the last read
 *   (`requestVideoFrameCallback`'s `presentedFrames`, or its `mediaTime` for a
 *   loop), or its `currentTime` moved where no frame is reported, or a read is
 *   due: after the video plays, pauses, seeks, has data again or gets a new
 *   source, when a seek's frame is presented, and when its quad shows again.
 *   As a safety net for frame reports that go quiet while the video plays and
 *   its quad shows: once none has come for 1.5 s (longer than a 1 fps camera's
 *   gap), it is read whenever its `currentTime` moved since the last read, at
 *   most once each 250 ms, and one timer of its own (its callback made once,
 *   allocating nothing) asks for a frame each 250 ms meanwhile while its quad
 *   was drawn on the last render pass and its clock moved, so a scene drawn
 *   only on request is read too (a quad out of view asks for nothing: the
 *   camera move that brings it back draws a frame, which reads it); a report
 *   of another frame brings back the rule above, and a callback naming the
 *   frame reported already neither ends the quiet spell nor asks for a frame.
 *   The timer runs only while the video is followed (playing, its quad shown)
 *   and stops as it pauses, ends, waits for data, hides, changes source or
 *   goes (its set disposed, even after its scene; its quad or host destroyed)
 *   (a tick that finds it paused, ended or waiting lets its frames go itself,
 *   with no frame drawn). A quad that does not draw takes the newest frame
 *   once it draws again. A video keeps frames coming while it plays and its
 *   quad shows (starting again as it plays, seeks or has data again); a video
 *   whose size changes is read at its new size. A change between a video and
 *   another source makes a new material, so neither reads into the other's
 *   texture.
 * - Quads are lit by the scene's light and always draw translucent, their
 *   image's own alpha read, as a plane entity's transparent image material
 *   does.
 */
import * as Cesium from 'cesium';
import { toCartesian, toCartesianInto } from './common.js';

const scratchQuaternion = new Cesium.Quaternion();

/**
 * How long a followed, playing video's frame reports may go quiet before
 * its clock alone tells a new frame, in ms: longer than a 1 fps camera's
 * gap between frames (`readsVideo`).
 */
const QUIET_MS = 1500;

/**
 * While its reports are quiet: the shortest wait between reads, and how
 * often a frame is asked for, in ms (`readsVideo`, `safetyNetTickOf`).
 */
const SAFETY_NET_MS = 250;
const scratchScale = new Cesium.Cartesian3();

/**
 * Whether the frame being made draws the entry's quad: a render pass (not a
 * pick) in which its bounding sphere is in the view and, in 3D, not behind
 * the globe, as the scene culls its commands.
 */
function drawsQuad(entry, frameState) {
  const passes = frameState.passes;
  if (!passes?.render || passes.pick) return false;
  if (frameState.mode !== Cesium.SceneMode.SCENE3D) return true;
  const sphere = entry.sphere;
  if (
    frameState.cullingVolume?.computeVisibility(sphere) ===
    Cesium.Intersect.OUTSIDE
  )
    return false;
  const occluder = frameState.occluder;
  return !occluder || !sphere.isOccluded(occluder);
}

/** Place an entry's bounding sphere around its quad (a unit plane, scaled). */
function placeSphere(entry, item) {
  const sphere = (entry.sphere ??= new Cesium.BoundingSphere());
  toCartesianInto(item.center, sphere.center);
  sphere.radius = 0.5 * Math.hypot(item.size[0], item.size[1]);
}

/** What a quad's material shows: an element, or an image's URL. */
function sourceOf(source, toImage) {
  if (source?.video) return source.video;
  if (source?.canvas) return source.canvas;
  if (source && 'image' in source) return toImage(source.image);
  throw new Error('a quad takes an image, a video or a canvas');
}

/** Whether an image may be drawn from a blob: one, or an atlas slot's. */
const mayHoldBlob = (image) =>
  Boolean(image && (image.blob || typeof image.atlas === 'string'));

/** An outline as a key; '' for none. */
const outlineKey = (outline) =>
  outline
    ? `${typeof outline.color === 'string' ? outline.color : outline.color.join(',')}|${outline.widthPx}`
    : '';

/**
 * The quads part of a Cesium draw port.
 * @param {{toColor: Function, toImage: Function, holdImage?: Function,
 *   pickId: Function, replaceHost: Function, lineWidth: (px: number) => number,
 *   requestRender: () => void}} options From the draw port.
 */
export function createQuadSets({
  toColor,
  toImage,
  holdImage = () => {},
  pickId,
  replaceHost,
  lineWidth,
  requestRender,
}) {
  /** Materials replaced this frame, destroyed once it has drawn. */
  const retired = [];

  /**
   * Media events after which a video draws again, with no frame asked. A
   * pause is one: the video may have moved on past its last reported frame,
   * and once paused its frames are no longer followed.
   */
  const VIDEO_EVENTS = [
    'play',
    'playing',
    'canplay',
    'loadeddata',
    'seeked',
    'pause',
  ];

  /** Ask for frames on the entry's video's events, while it shows one. */
  function watchVideo(entry) {
    unwatchVideo(entry);
    const video = entry.source;
    if (!isVideo(video)) return;
    // The video's image may have changed: its next drawn frame reads it.
    const wake = () => {
      entry.readDue = true;
      requestRender();
    };
    // A new source on the same element: its frames are followed afresh, and
    // the quad redraws every frame until the first one is reported.
    const reloaded = () => {
      unfollowFrames(entry);
      entry.readDue = true;
      requestRender();
    };
    // A seek, paused or not, waits for the frame it lands on: that frame
    // may become readable only after `seeked`, and a paused video's frames
    // are not followed. One callback waits, for the newest seek.
    let seekFrame = null;
    const landed = () => {
      seekFrame = null;
      entry.readDue = true;
      requestRender();
    };
    const unarm = () => {
      if (seekFrame != null) video.cancelVideoFrameCallback?.(seekFrame);
      seekFrame = null;
    };
    const seeking = () => {
      unarm();
      if (typeof video.requestVideoFrameCallback === 'function')
        seekFrame = video.requestVideoFrameCallback(landed);
    };
    for (const name of VIDEO_EVENTS) video.addEventListener?.(name, wake);
    video.addEventListener?.('emptied', reloaded);
    video.addEventListener?.('seeking', seeking);
    entry.unwatch = () => {
      for (const name of VIDEO_EVENTS) video.removeEventListener?.(name, wake);
      video.removeEventListener?.('emptied', reloaded);
      video.removeEventListener?.('seeking', seeking);
      unarm();
    };
  }

  function unwatchVideo(entry) {
    entry.unwatch?.();
    entry.unwatch = null;
  }

  /** The set's host, made once: its quads are changed where they are. */
  function hostOf(record) {
    if (record.host && !record.host.isDestroyed?.()) return record.host;
    const host = new Cesium.PrimitiveCollection();
    const quads = new Map();
    const activeQuads = new Set();
    // Materials hold their textures, which primitives leave alone: the
    // host destroys them as it goes.
    const destroyHost = host.destroy.bind(host);
    host.destroy = () => {
      for (const entry of quads.values()) {
        freeMaterial(entry.material);
        unwatchVideo(entry);
        unfollowFrames(entry);
        entry.source = entry.item = entry.image = null;
      }
      quads.clear();
      activeQuads.clear();
      return destroyHost();
    };
    record.quads = quads;
    record.activeQuads = activeQuads;
    replaceHost(record, host);
    return host;
  }

  function freeMaterial(material) {
    if (material && !material.isDestroyed()) material.destroy();
  }

  function imageMaterial(source, alpha) {
    return Cesium.Material.fromType('Image', {
      image: source,
      color: Cesium.Color.WHITE.withAlpha(alpha),
    });
  }

  /**
   * The entry's material for its source; a video's reads it into its
   * texture only for a new frame, on a frame that draws the quad
   * (`readsVideo`).
   */
  function materialOf(entry) {
    const material = imageMaterial(entry.source, entry.alpha);
    if (isVideo(entry.source)) readsVideo(entry, material, entry.source);
    return material;
  }

  /**
   * Hold back a video material's update (Cesium's copy of the video into its
   * texture) unless it brings a new frame to a drawn quad (`newFrame`) or a
   * read is due (the video's events, a seek's frame, the quad showing
   * again). Until the texture is made, every update runs, on any pass and
   * whether or not the quad is in view: one on a video with no current
   * frame copies nothing, and the first with a current frame makes the
   * texture (a pick pass or a quad out of view included), so the quad never
   * draws or picks without one.
   */
  function readsVideo(entry, material, video) {
    const update = material.update;
    // What the texture holds: none yet, then the frame last read, the
    // video's clock then, and when it was read.
    let made = false;
    let readFrame = -1;
    let readMediaTime = NaN;
    let readTime = NaN;
    let readAt = 0;
    /**
     * Whether the video has a frame the texture lacks. Followed and
     * reporting: a frame reported since the last read (its
     * `presentedFrames`, or its `mediaTime` for a loop); or, while it plays
     * and its reports have been quiet `QUIET_MS`, a moved clock, at most
     * once each `SAFETY_NET_MS` (`safetyNetTickOf` asks for those frames).
     * Not followed, or no frame reported yet: a moved clock.
     */
    const newFrame = () => {
      const time = video.currentTime;
      if (!entry.framePresented || entry.framesOf !== video)
        return time !== readTime;
      if (entry.frames !== readFrame || entry.frameMediaTime !== readMediaTime)
        return true;
      if (video.paused || video.ended || time === readTime) return false;
      const now = performance.now();
      return (
        now - entry.lastReportAt >= QUIET_MS && now - readAt >= SAFETY_NET_MS
      );
    };
    material.update = function (context) {
      if (made && (!entry.drawing || (!entry.readDue && !newFrame()))) return;
      if (video.readyState >= 2) {
        // Cesium makes the texture from the video now, or copies it in.
        made = true;
        entry.readDue = false;
        readFrame = entry.frames;
        readMediaTime = entry.frameMediaTime;
        readTime = video.currentTime;
        readAt = performance.now();
        entry.readTime = readTime;
      }
      return update.call(this, context);
    };
  }

  /**
   * The entry's safety-net tick, made once for the entry (the first time
   * its video is followed): run each
   * `SAFETY_NET_MS` while its video is followed (`followFrames` starts it,
   * `unfollowFrames` stops it), it asks for a frame while the video's
   * reports are quiet `QUIET_MS`, its quad was drawn on the last render pass
   * and its clock moved since the last read, so a scene drawn only on
   * request still reads it (`readsVideo`). A quad out of view asks for
   * nothing: the camera move that brings it back draws a frame of its own,
   * which reads it. A tick that finds the video paused, ended or waiting
   * for data, or its quad or host destroyed, lets its frames go
   * (`unfollowFrames`), drawn frame or not. It
   * compares numbers only: it allocates nothing.
   */
  function safetyNetTickOf(entry) {
    return function safetyNetTick() {
      const video = entry.framesOf;
      if (!video) return;
      // Its quad or host destroyed (its scene gone, say): nothing to draw.
      if (
        !entry.fill ||
        entry.fill.isDestroyed?.() ||
        entry.host?.isDestroyed?.()
      ) {
        unfollowFrames(entry);
        return;
      }
      // Paused, ended or waiting for data: nothing to follow until it plays
      // again (its play, playing and canplay wake it), and maybe no frame
      // drawn meanwhile to let it go.
      if (video.paused || video.ended || video.readyState < 2) {
        unfollowFrames(entry);
        return;
      }
      if (
        entry.drawnLast &&
        video.currentTime !== entry.readTime &&
        performance.now() - entry.lastReportAt >= QUIET_MS
      )
        requestRender();
    };
  }

  /**
   * Note on each update of the entry's fill whether the frame draws it, for
   * its video material (`readsVideo`).
   */
  function watchDraws(entry, primitive) {
    const update = primitive.update;
    primitive.update = function (frameState) {
      entry.drawing = isVideo(entry.source) && drawsQuad(entry, frameState);
      // Whether the last render pass drew it (a pick pass leaves that be).
      const passes = frameState.passes;
      if (passes?.render && !passes.pick)
        entry.drawnLast = this.show !== false && entry.drawing;
      return update.call(this, frameState);
    };
  }

  /** Each live entry's pick id, for height queries to see through. */
  function notePickIds(record) {
    record.pickIds = [];
    for (const entry of record.quads.values())
      record.pickIds.push(entry.pickId);
  }

  function matrixOf(item, result) {
    const q = item.orientation;
    scratchQuaternion.x = q.x;
    scratchQuaternion.y = q.y;
    scratchQuaternion.z = q.z;
    scratchQuaternion.w = q.w;
    scratchScale.x = item.size[0];
    scratchScale.y = item.size[1];
    scratchScale.z = 1;
    return Cesium.Matrix4.fromTranslationQuaternionRotationScale(
      toCartesian(item.center),
      scratchQuaternion,
      scratchScale,
      result,
    );
  }

  const pickableOf = (record, item) =>
    record.spec.pickable !== false && item.pickable !== false;

  /** Build an entry's primitives anew (it is new, or picks or outline changed). */
  function build(record, entry) {
    const host = record.host;
    const item = entry.item;
    const allowPicking = pickableOf(record, item);
    const modelMatrix = matrixOf(item, new Cesium.Matrix4());
    entry.source = sourceOf(item.source, toImage);
    entry.alpha = item.alpha ?? 1;
    entry.frames ??= 0;
    entry.readDue = true;
    entry.drawing = false;
    placeSphere(entry, item);
    entry.material = materialOf(entry);
    // A blob it draws stays alive while its material does: the material
    // loads the image on its first draw.
    entry.image = item.source?.image;
    holdImage(entry.material, entry.image);
    entry.videoWidth = entry.videoHeight = null;
    entry.fill = host.add(
      new Cesium.Primitive({
        geometryInstances: new Cesium.GeometryInstance({
          geometry: new Cesium.PlaneGeometry({
            vertexFormat:
              Cesium.MaterialAppearance.MaterialSupport.TEXTURED.vertexFormat,
          }),
          id: entry.pickId,
        }),
        appearance: new Cesium.MaterialAppearance({
          material: entry.material,
          translucent: true,
          closed: false,
        }),
        modelMatrix,
        allowPicking,
        asynchronous: false,
        show: item.show !== false,
      }),
    );
    watchDraws(entry, entry.fill);
    entry.host = host;
    entry.outline = null;
    if (item.outline) {
      const color = toColor(item.outline.color);
      entry.outline = host.add(
        new Cesium.Primitive({
          geometryInstances: new Cesium.GeometryInstance({
            geometry: new Cesium.PlaneOutlineGeometry(),
            attributes: {
              color: Cesium.ColorGeometryInstanceAttribute.fromColor(color),
            },
            id: entry.pickId,
          }),
          appearance: new Cesium.PerInstanceColorAppearance({
            flat: true,
            translucent: color.alpha < 1,
            renderState: { lineWidth: lineWidth(item.outline.widthPx ?? 1) },
          }),
          modelMatrix: Cesium.Matrix4.clone(modelMatrix),
          allowPicking,
          asynchronous: false,
          show: item.show !== false,
        }),
      );
    }
    entry.pickable = allowPicking;
    entry.outlineKey = outlineKey(item.outline);
    entry.uploadFrames = 2;
    if (entry.fill.show) record.activeQuads?.add(entry);
    else record.activeQuads?.delete(entry);
    watchVideo(entry);
  }

  function drop(record, id) {
    const entry = record.quads.get(id);
    if (!entry) return;
    record.quads.delete(id);
    unbuild(record, entry);
    entry.item = null;
  }

  function unbuild(record, entry) {
    unfollowFrames(entry);
    record.activeQuads?.delete(entry);
    const host = record.host;
    for (const primitive of [entry.fill, entry.outline])
      if (primitive && host && !host.isDestroyed()) host.remove(primitive);
    freeMaterial(entry.material);
    unwatchVideo(entry);
    entry.fill = entry.outline = entry.material = null;
    entry.source = entry.image = entry.host = null;
  }

  /** A new material for an entry, the old one freed once the frame drew. */
  function rebind(entry) {
    const old = entry.material;
    entry.material = materialOf(entry);
    entry.image = entry.item.source?.image;
    holdImage(entry.material, entry.image);
    entry.fill.appearance.material = entry.material;
    entry.videoWidth = entry.videoHeight = null;
    entry.uploadFrames = 2;
    if (old) retired.push(old);
  }

  function put(record, item) {
    let entry = record.quads.get(item.id);
    if (!entry) {
      entry = { item, pickId: pickId(record, item) };
      record.quads.set(item.id, entry);
      build(record, entry);
      return;
    }
    entry.item = item;
    // The pick id is the primitives' own object: changed where it is.
    entry.pickId.meta = item.meta;
    if (
      entry.pickable !== pickableOf(record, item) ||
      entry.outlineKey !== outlineKey(item.outline)
    ) {
      unbuild(record, entry);
      build(record, entry);
      return;
    }
    const show = item.show !== false;
    matrixOf(item, entry.fill.modelMatrix);
    placeSphere(entry, item);
    // Shown again: its video's frames went unfollowed meanwhile.
    if (show && !entry.fill.show) entry.readDue = true;
    entry.fill.show = show;
    if (show) {
      record.activeQuads?.add(entry);
    } else {
      unfollowFrames(entry);
      record.activeQuads?.delete(entry);
    }
    if (entry.outline) {
      Cesium.Matrix4.clone(entry.fill.modelMatrix, entry.outline.modelMatrix);
      entry.outline.show = show;
    }
    const alpha = item.alpha ?? 1;
    if (alpha !== entry.alpha) {
      entry.alpha = alpha;
      entry.material.uniforms.color = Cesium.Color.WHITE.withAlpha(alpha);
    }
    const source = sourceOf(item.source, toImage);
    if (source !== entry.source) {
      const video = isVideo(source) || isVideo(entry.source);
      entry.source = source;
      if (video) {
        // To or from a video: a material of its own, so the video's frames
        // are not copied into another source's texture, or the other way;
        // the old video's frames are no longer followed.
        unfollowFrames(entry);
        rebind(entry);
        watchVideo(entry);
      } else if (mayHoldBlob(entry.image) || mayHoldBlob(item.source?.image)) {
        // To or from an image a blob may back: a material of its own,
        // holding the new blob, while the old material (and the old blob it
        // holds) goes once this frame has drawn.
        rebind(entry);
      } else {
        // Another canvas or URL: the material reads it anew.
        entry.image = item.source?.image;
        entry.material.uniforms.image = source;
        entry.uploadFrames = 2;
      }
    }
  }

  /** Add or change items, by id; true once handled (always, for quads). */
  function upsert(record, list) {
    hostOf(record);
    for (const item of list) put(record, item);
    notePickIds(record);
    requestRender();
    return true;
  }

  /** The set's items as they are now: quads gone dropped, the rest kept. */
  function rebuild(record) {
    hostOf(record);
    for (const id of [...record.quads.keys()])
      if (!record.items.has(id)) drop(record, id);
    for (const item of record.items.values()) put(record, item);
    notePickIds(record);
  }

  const isVideo = (source) =>
    typeof globalThis.HTMLVideoElement === 'function' &&
    source instanceof globalThis.HTMLVideoElement;

  /**
   * Each frame, before it draws: a shown video whose size changed since its
   * texture was made is read at its new size.
   */
  function beforeRender(sets) {
    for (const record of sets) {
      if (record.kind !== 'quads' || !record.quads) continue;
      if (record.spec?.show === false || record.host?.show === false) continue;
      const entries = record.activeQuads ?? record.quads.values();
      for (const entry of entries) {
        const video = entry.source;
        if (!entry.fill?.show || !isVideo(video) || video.readyState < 2)
          continue;
        // The size its texture was made at, kept as numbers: nothing is
        // made each frame to compare it.
        const { videoWidth, videoHeight } = video;
        if (entry.videoWidth == null) {
          entry.videoWidth = videoWidth;
          entry.videoHeight = videoHeight;
        } else if (
          entry.videoWidth !== videoWidth ||
          entry.videoHeight !== videoHeight
        )
          rebind(entry);
      }
    }
  }

  /**
   * Each frame the entry's playing video presents asks for one redraw, so the
   * scene redraws at the video's own rate and draws each of its frames, and
   * is kept (`entry.frames`, `entry.frameMediaTime`), so its texture reads
   * each once. Until
   * its first frame is reported (and for a video that cannot report them),
   * its quad redraws every frame, as before, so the plane never waits on a
   * callback that does not come.
   * @returns {boolean} Whether it follows its frames (else: redraw each frame).
   */
  function followFrames(entry, video) {
    if (entry.framesOf !== video) {
      unfollowFrames(entry);
      if (typeof video.requestVideoFrameCallback !== 'function') return false;
      entry.framesOf = video;
      entry.framePresented = false;
      const presented = (now, metadata) => {
        if (entry.framesOf !== video) return;
        entry.framePresented = true;
        // The frame as the video names it: its count and media time. Only a
        // report that names another frame ends a quiet spell: a callback
        // that comes again for the frame shown already does not.
        const frames = metadata?.presentedFrames ?? (entry.frames ?? 0) + 1;
        const mediaTime = metadata?.mediaTime;
        const another =
          frames !== entry.frames || mediaTime !== entry.frameMediaTime;
        if (another) entry.lastReportAt = performance.now();
        entry.frames = frames;
        entry.frameMediaTime = mediaTime;
        entry.frameCallback = video.requestVideoFrameCallback(presented);
        // A frame to draw: none for a callback naming the one drawn already.
        if (another) requestRender();
      };
      entry.frameCallback = video.requestVideoFrameCallback(presented);
      // Its reports are quiet from here until the first.
      entry.lastReportAt = performance.now();
      entry.safetyNetTick ??= safetyNetTickOf(entry);
      entry.safetyNet = setInterval(entry.safetyNetTick, SAFETY_NET_MS);
    }
    return entry.framePresented;
  }

  function unfollowFrames(entry) {
    if (entry.frameCallback != null)
      entry.framesOf?.cancelVideoFrameCallback?.(entry.frameCallback);
    entry.framesOf = null;
    entry.frameCallback = null;
    if (entry.safetyNet != null) clearInterval(entry.safetyNet);
    entry.safetyNet = null;
    // Frames unfollowed are not counted: `currentTime` tells until they are.
    entry.framePresented = false;
  }

  /**
   * After a frame drew: the materials it replaced go, an image a material is
   * still to take asks for the next frame, and a playing video on a shown
   * quad asks for one per frame it presents (`followFrames`). True when the
   * next frame is wanted now.
   */
  function afterRender(sets) {
    if (retired.length) {
      for (const material of retired) freeMaterial(material);
      retired.length = 0;
    }
    let playing = false;
    for (const record of sets) {
      if (record.kind !== 'quads' || !record.quads) continue;
      const setShown =
        record.spec.show !== false && record.host?.show !== false;
      const entries = record.activeQuads ?? record.quads.values();
      for (const entry of entries) {
        if (!setShown || !entry.fill?.show) {
          unfollowFrames(entry);
          continue;
        }
        // Only a frame that drew the quad counts toward taking its image.
        if (entry.uploadFrames > 0) {
          entry.uploadFrames -= 1;
          playing = true;
        }
        const video = entry.source;
        if (
          isVideo(video) &&
          !video.paused &&
          !video.ended &&
          video.readyState >= 2
        ) {
          if (!followFrames(entry, video)) playing = true;
        } else unfollowFrames(entry);
      }
    }
    return playing;
  }

  /**
   * Let a set's videos go, its GPU objects left alone: each entry's frame
   * callback, safety-net timer and media listeners. For a set disposed
   * after its scene, whose host is not destroyed (draw port's `dispose`).
   */
  function release(record) {
    for (const entry of record.quads?.values() ?? []) {
      unfollowFrames(entry);
      unwatchVideo(entry);
    }
  }

  return { build: rebuild, upsert, beforeRender, afterRender, release };
}
