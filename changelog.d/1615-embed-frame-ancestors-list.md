- `GEV_EMBED_FRAME_ANCESTORS` now accepts comma-separated lists as well as
  space-separated ones. A comma list used to be pasted into the CSP header
  verbatim, which browsers reject as an invalid source, so every embedding page
  was silently refused. Bare `self`/`none` gain their quotes; sources with a
  path, a `*` host after a scheme and `*` inside a list are kept as written.
  Anything that is not a CSP source (another quoted word, a query or fragment)
  is dropped with a startup warning instead of being written into the header,
  and a `;` makes the whole value ignored (@SimonSaysGiveMeSmile, #1615).
