- Translating a message no longer builds a Set, an iterator and a result
  object on every call to look up a host's override: about 300 B a call
  before, 0 to 41 B now, which matters for labels translated per item on
  every frame (Sameh Khamis, #2330).
