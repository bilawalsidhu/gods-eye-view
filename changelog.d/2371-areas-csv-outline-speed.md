- Large Areas, Library CSV datasets and capped place outlines no longer stall
  the page or server for seconds. A MultiPolygon with many parts indexes them
  in a grid, so a point is tested only against the parts near it, unless the
  grid would hold over a million entries. CSV fields are sliced out whole
  instead of built a character at a time. Library dataset bodies are read as
  bytes and counted against `maxBytes` as received, not re-encoded, so a byte
  that is not UTF-8 counts once rather than as a three-byte replacement. The
  outline topology check skips edge pairs whose boxes are apart. Areas, CSV
  rows and outlines come out the same as before (mazy1998, #2371).
