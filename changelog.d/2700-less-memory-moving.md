- Moving the map makes less garbage in the browser's own memory: the canvas's
  size is read once a frame, not some 7,000 times a second, the contact
  brackets save the canvas's state once a layer, not once a path, and the hole
  a satellite cuts in a label under it reuses its gradient. Nothing drawn
  changes (samehkhamis, #2700).
- Moving over the globe no longer fills the browser's memory with a record of
  every contact it ever showed: detection keeps those read in the last 120
  frames and lets go of the rest, made again when next in view. Nothing drawn
  changes (samehkhamis, #2700).
- Detection takes less memory for a layer of many contacts: room for a turning
  course and for a place worked out on the CPU is made only in a layer that
  gives one. Nothing drawn changes (samehkhamis, #2700).
- Lines drawn over the surface, such as borders, no longer keep a second copy
  of a long line's positions to tell whether it moved, only a 64-bit print of
  them; and detection lets go of the records of contacts no longer in view when
  the view stays still too. A border line in several runs that moved can be
  sent again: it threw (samehkhamis, #2700).
