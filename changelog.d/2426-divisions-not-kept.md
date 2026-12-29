### Performance

- `divisionPolygons()` decodes the admin-1 divisions for each caller and no
  longer keeps them for the session (18.5 MiB in an empty app); the compact
  pack they decode from is still kept (Sameh Khamis).
