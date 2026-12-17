- Camera feeds spend less time on the main thread. The active still camera
  refreshes on its own events instead of a frame loop, the coverage cohort is
  ranked in one pass, and ADJUST mode holds continuous drawing only while a
  handle is dragged. Live video keeps its own frame rate and real-time
  playback (mazy1998, #2379).
