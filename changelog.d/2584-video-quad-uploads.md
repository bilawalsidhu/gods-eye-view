- A video quad, such as a CCTV projection plane, uploads its video to the GPU
  only when the video reports a new frame, and only on a render pass that
  draws the plane. Before, it uploaded on every render pass, on screen or not.
  Pause, seek and re-show still upload once. If frame reports stop for 1.5 s
  while the video plays, the plane falls back to the video's clock, at most
  every 250 ms. In a Chrome test with a camera video on screen, uploads fell
  from one per render (145–169 ms a second) to the video's own rate (43–52 ms
  a second); with the plane off screen they fell from 102–126 ms a second to 0
  (samehkhamis, #2584).
