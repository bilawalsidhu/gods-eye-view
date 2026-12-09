- A reload no longer reads the app's own address as a share link it did not
  make. The address bar follows the live view, so a reload of that address
  brings first launch back and keeps Smart Layers turning its feeds on, instead
  of landing with every layer off while the counts said the feeds were live. A
  tab-history replay still restores the tab's own view, a pasted address still
  counts as the link it is, and switching language or saving a first Google key
  no longer clears the history entry's state (@bilawalsidhu, #2222).
- A reload after choosing Explore asks Smart Layers to settle the view again,
  so its feeds come back with your camera left exactly where it was, and the
  layer you switched off stays off. The switch is remembered for the tab
  (`sessionStorage`), not inferred from the address's layer payload, so the
  reload's passive restore no longer freezes every layer it merely omits: only
  the feeds you switched off stay off, and the rest come back at their zoom.
  Feeds the reload's own layer state never had still come back, the feeds stay
  at the non-explicit origin, so your saved layers are still only the ones you
  switched on yourself, a Full Reset clears the tab's switch, and an authored
  share opened later in the tab owns the layer state instead of the stored
  switch (@bilawalsidhu, #2222).
