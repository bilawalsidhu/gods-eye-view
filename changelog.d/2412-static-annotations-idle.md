### Performance

- Static annotations (pins, rings, boxes, zones, measurements, manual paths,
  and reduced-motion routes) no longer hold a continuous 30 FPS render loop
  while the camera is stationary: continuous 30 FPS rendering is held only
  while an unhidden animated directional route is active, zero-speed flow
  primitives stop requesting frames, and board updates, fades, callout sizing,
  and loading-surface height retries render on demand (Bilawal Sidhu, #2412).
