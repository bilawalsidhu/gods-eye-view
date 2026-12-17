- Every route comes from the FOSSGIS Valhalla server instead of OSRM:
  Directions, the search box's routes and the AI's route tool. Routes,
  distances and times may differ slightly from before; turns read the same,
  in every language.
- Directions' Setup has Avoid (Drive): Motorways (interstates), Toll roads
  and Ferries, shown while Travel is Drive. A ticked kind is avoided where
  there is a reasonable way round. Run again keeps the ticks.
- Hosts that configured `routing.endpoints {foot, car, bike}` for OSRM now
  give one Valhalla base URL as `routing.endpoint`.
