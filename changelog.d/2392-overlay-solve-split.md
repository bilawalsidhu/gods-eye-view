- `_drawOverlay`'s solve is moved whole into its own function,
  `_solveOverlay`. Together they were too big for V8 to optimize, so the
  label pass ran in the interpreter, boxing every number (about 3 MB/s). Each
  is now about 29 KB of bytecode, under the 61 KB limit. Run side by side
  over 240 frames in six scenarios, old and new draw the same, frame for
  frame (Sameh Khamis, #2392).
