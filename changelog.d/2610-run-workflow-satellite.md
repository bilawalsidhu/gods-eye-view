- Ask for a pass by satellite: run_workflow takes an optional `satellite`, so
  "next pass of Landsat 9 over Kyiv" runs Satellite pass for Landsat 9. It is
  the run's satellite on a workflow whose Setup has a satellite field
  (Satellite pass, Imaging passes), over a phrase's own; any other workflow
  refuses it with `NO_SATELLITE` (Denis Groshev, @ZloyS, #2610).
