- `motionPositionAt` works out the maths of its helpers (`lerpFraction`,
  `arcSeconds`, `arcOmega`, `sinc`, `equalsEpsilon`) in place, in their order
  of operations. In a browser the helpers were not inlined, and a number
  passed to or returned from such a call is boxed into a new heap number. The
  point is bit for bit the same; with inlining off, a pace reading of 20,000
  icons allocates 0.3 KB, down from 1.9 MB (Sameh Khamis, #2384).
