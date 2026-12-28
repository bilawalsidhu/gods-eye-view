- Camera feeds spend less time on the main thread. The active still camera is
  served on one animation frame that its own events and deadlines ask for,
  instead of a frame loop; the coverage cohort is ranked in one pass; and
  ADJUST mode holds continuous drawing only while a handle is dragged, so the
  map no longer redraws every frame while ADJUST is on and nothing moves. Live
  video keeps its own frame rate and real-time playback. Renderers may offer
  the `eyeHeight` capability (`camera.eyeHeight()`), the eye's height read
  without copying a pose (mazy1998, #2556).
