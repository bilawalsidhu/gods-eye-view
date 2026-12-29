- Two per-frame loops no longer allocate an object for every item they visit:
  - **Aircraft icon pace:** reads the kept id list (`idList`) instead of copying every id each reading (`ids()` is `[...items.keys()]`).
  - **Satellite dots:** `_reckonPoints` walks its `Map` with `forEach` instead of a keys iterator, whose results Chrome keeps as garbage, one a satellite a frame.
  (Sameh Khamis, #2342).
