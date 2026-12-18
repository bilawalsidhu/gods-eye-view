### Performance

- GNSS cells' Context area and outline are made when read and held weakly,
  and Context reads a record's outline and area only where it needs them,
  keeping the bounds of static records: a 17,000-cell window holds about half
  the memory for Context, and refreshes and index rebuilds make less garbage
  (Sameh Khamis).
