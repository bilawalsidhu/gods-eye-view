- Explore mode now defaults to north-locked camera orientation through the
  `northLock` renderer capability (`controls.northLocked`), with a one-click
  lock/unlock toggle on the compass button (`#north-up-view`) that unlocks free
  rotation when locked and eases back to North and re-locks when unlocked, while
  automatically yielding during Follow, Cockpit/Orbital View, Scene playback,
  polar crossings, and share links carrying an explicit non-zero heading
  (bilawalsidhu, #2205).
