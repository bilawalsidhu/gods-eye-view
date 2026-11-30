- Add category toggles to the Live AIS Vessels row: Tankers, Cargo,
  Passenger, Fishing, Service (tugs, offshore and work vessels, government and
  safety), Leisure and Other (untyped ships, stations, platforms and
  navigation aids), all on by default. A shown chip carries its category's
  live count and a representative colour dot (each vessel keeps its own
  kind's colour), and Context splits vessels by these categories before ship
  type. A vessel is classed by its detailed type, then its broad type, then
  its AIS code, so every tanker subtype is a tanker; the toggles are kept in
  share links. The selected or followed vessel stays drawn and selected when
  its category is hidden, as a tracked flight does. Vessel traffic service and
  coast stations, platforms and navigation aids are no longer drawn as ships:
  they get no ship model, are left out of vessel counts, and draw as the
  existing ground-station mast or buoy. A coast station stands on the
  ground, is lifted onto the 3D tiles on the photoreal stack once they are
  read under it, has no trail, and is not drawn, nor restored from a share
  link, until its ground is known. MMSIs
  that AISStream sends as a number get their leading zeros back, so a `00`
  station is known; a `111` search-and-rescue aircraft draws as the turboprop
  glyph at its reported altitude, with its trail at that altitude, and a
  `970`/`972`/`974` distress beacon as a red buoy. The server keeps at most
  5,000 stations, a tenth of its cache (Denis Groshev, @ZloyS, #1985).
- Draw offshore platforms, rigs and fixed offshore structures as fixed marks
  under Other: the aids' buoy, with no model except the special-mark buoy for
  the aid types that also mark wind farms. Lightships, light vessels and
  LANBYs are navigation aids. A distress beacon is the red can under 3D (Denis
  Groshev, @ZloyS, #1985).
