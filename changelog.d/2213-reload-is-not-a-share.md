- A reload no longer reads the app's own address as a share link it did not
  make. The address bar follows the live view, so a reload of that address
  brings first launch back and keeps Smart Layers turning its feeds on, instead
  of landing with every layer off while the counts said the feeds were live. A
  tab-history replay still restores the tab's own view, a pasted address still
  counts as the link it is, and switching language or saving a first Google key
  no longer clears the history entry's state (@bilawalsidhu, #2213).
- A reload after choosing Explore comes back to the live globe with its feeds
  on. The choice is remembered for the tab and its globe pull-out is replayed on
  load, which settles Smart Layers into the same automatic set; the feeds stay
  at the non-explicit origin, so your saved layers are still only the ones you
  switched on yourself (@bilawalsidhu, #2213).
