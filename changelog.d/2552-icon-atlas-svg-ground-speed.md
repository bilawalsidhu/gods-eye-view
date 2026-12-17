- GPU icon layers spend less time on the main thread. The icon atlas places an
  arriving image after the last one instead of redrawing every image, and
  draws a burst of arrivals once, when the renderer next reads it. SVG sizes
  and data URLs are kept for the 512 most recently used, rather than all
  dropped at 128. Clamped icons out of surface samples for the frame no
  longer walk every queued row. Icons, their sizes and the heights they stand
  at are the same as before, frame for frame (mazy1998, #2552).
