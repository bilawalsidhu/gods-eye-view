- Aircraft and transit no longer hold a frame to read the ground under them.
  On the photoreal stack, each poll read the 3D-tiles ground height under up
  to forty nearby vehicles in one frame, each a render read back from the GPU,
  so the frame after a poll took 100–500 ms at an airport; the reads now go
  one a frame, a poll's forty within a second (samehkhamis, #2025).
