- Active Fires tells a host the snapshot it ingested
  (`ingestedSnapshot()`), the fires it shows after its filter, held fires and
  Spotlight (`getShownFires()`), and when either changes (`subscribeFires()`),
  so a host drawing the same fires another way stops guessing them. An update
  asked for during a load reads again once that load ends, a read that fails
  after the timeline moved to another time sets no error, a selected or
  revealed fire that Spotlight hides no longer has a marker, and the row's
  "LIVE · updated" age now keeps current (German Khokhlov, #2566).
