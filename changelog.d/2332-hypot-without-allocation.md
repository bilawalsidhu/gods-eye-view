- Per-frame distances no longer allocate: `Math.hypot`, which V8 does not
  optimize and which boxed about 48 B a call, is replaced by `hypot2` and
  `hypot3` (`geo/vector.js`), equal to V8's result bit for bit, and the
  detection pass pools aircraft screen rects of their own shape. 400
  aircraft through the detection pass make 91 KB of garbage a frame instead
  of 112 KB (Sameh Khamis, #2332).
