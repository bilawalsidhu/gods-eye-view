- Show or hide Flights by category: the layer row has a chip each for
  Airliners, Regional, Business, Light, Helicopters, Ground and Other
  (gliders and balloons among them), with live counts, kept in share links.
  Ground transmitters (`TXLU` callsigns, feed types `TWR` and
  `GND`, readsb `C0` non-transponder emitters on the ground) now read as
  ground stations, and test callsigns on
  the ground (`ADSTEST`, `TEST`) as test transmitters, even when a feed or a
  lookup types them `ZVEH`; Local ADS-B and Military Flights class them so
  too while they report on the ground, and draw their 3D model as the
  mast. A contact a lookup finds to be a ground station moves onto the drawn
  ground as soon as the ground under it is known, without waiting for its
  next report. The selected or followed
  flight stays drawn while its category is hidden. An aircraft type the
  classifier does not know takes the feed's emitter category (a light
  `KODI` is Light, a rotorcraft one a helicopter), unless that category
  only gives an airliner's weight or is missing; then it reads as Aircraft
  in Other instead of Airliner. A contact with no type and no category
  still reads as an Airliner; more light, turboprop,
  business-jet and balloon types are known. Voice and Cockpit filters take a
  category word too: "next regional" takes regional jets and turboprops,
  while a class word such as "turboprop", "glider" or "unknown" takes that
  class only, whatever the type name says. A live Flights poll that started
  before one already applied is dropped, answer or failure, so polls never
  apply out of order (Denis Groshev, @ZloyS, #1984).
