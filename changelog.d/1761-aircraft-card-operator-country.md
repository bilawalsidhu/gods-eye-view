- The selected-aircraft type card now names the aircraft's operator and its
  country of registry, with the country's flag. Both are read from the data the
  Context card already shows (the record's airline or the feed's own operator,
  and `aircraftCountryCode`), so the two cards agree and nothing new is
  bundled or fetched. The military tracked descriptor now publishes the
  operator its feed lists, and the civil one the reported origin country
  (daikaginza, #1761).
