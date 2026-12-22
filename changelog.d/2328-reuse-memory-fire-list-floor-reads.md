- Fires, the detection pass and ground-floor reads keep their per-frame work
  in reused memory: lists are refilled in place, the terrain height cache
  keeps its recency in a linked list instead of moving a key on every read,
  and a floor read works out its cell once. With 400 fires the fire list and
  its floor reads made 19 KB of garbage a frame instead of 64 KB
  (Sameh Khamis, #2328).
