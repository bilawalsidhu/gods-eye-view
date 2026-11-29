- Live Flights and Military Flights hold or flag an aircraft whose surface
  position was decoded in the wrong 90° longitude window, instead of drawing it
  in mid-ocean as if it were there. A fix that jumps farther and faster than an
  aircraft flies is held back until a newer fix confirms or drops it (the same
  fix re-sent confirms it only after two minutes). Meanwhile the aircraft keeps
  its last course and speed and stops: where it is drawn, or at its last
  position if it has not reached it yet, never moving back. A low contact with
  fewer low neighbours than busy airport traffic 90° or 180° of longitude away
  at its latitude is flagged. Either way the aircraft is drawn faded, its card
  reads "position unconfirmed", and a tracked one reads POSITION UNCONFIRMED
  instead of STALE. Played back on the timeline, positions are taken as
  reported (Denis Groshev, @ZloyS, #1996).
