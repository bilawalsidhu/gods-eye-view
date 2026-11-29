- Live Flights and Military Flights hold or flag an aircraft whose surface
  position was decoded in the wrong 90° longitude window, instead of drawing it
  in mid-ocean as if it were there. A fix that jumps farther and faster than an
  aircraft flies is held at the last position until the next snapshot confirms
  or drops it, and a low contact with fewer low neighbours than busy airport
  traffic 90° or 180° of longitude away at its latitude is flagged. Either way
  the aircraft is drawn faded, its card reads "position unconfirmed", and a
  tracked one reads POSITION UNCONFIRMED instead of STALE (Denis Groshev,
  @ZloyS, #1996).
