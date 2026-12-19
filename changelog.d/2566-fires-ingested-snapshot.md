- Active Fires tells an application the snapshot it ingested
  (`ingestedSnapshot()`), the fires it shows after its filter, held fires and
  Spotlight (`getShownFires()`), and when either changes (`subscribeFires()`),
  so a host drawing the same fires another way stops guessing them. An update
  asked for during a load reads again once that load ends, a read whose time the
  timeline left before it failed sets no error, and the row's "LIVE · updated"
  age now ticks each minute (German Khokhlov, #2566).
