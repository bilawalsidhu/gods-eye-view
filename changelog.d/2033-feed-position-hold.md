- A flight feed that judges positions itself can say which fix it is holding
  back as an implausible jump (`heldByIcao` beside state vectors, `held` on a
  readsb-style row) and which jumps it confirmed (`jumpedByIcao`, `jumped`).
  Live Flights and Military Flights take its word: a held fix is held with the
  usual faded look and "position unconfirmed" card, never marked stale, also on
  a page opened mid-hold, and a confirmed jump is taken at once with the trail
  broken there instead of being held a second time.
