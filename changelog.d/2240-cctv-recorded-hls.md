- CCTV plays recorded HLS sources: a media URL may carry a start time
  (`at=<Unix ms>`) and playback starts at the segment recorded then, goes on
  into the next playlist at the end of one, keeps its place through a failed
  or expired segment, and shows stills where nothing was recorded until video
  starts. A source's media URL is asked again whenever the layer publishes, so
  a new URL (or none) takes effect on the map and the docked camera; the layer
  gains `pauseStreams()`/`resumeStreams()` (Sameh Khamis, @samehkhamis, #2240).
