- "Next pass of a satellite" is now "Satellite overhead pass", and Imaging
  passes' name box is "Satellite (optional)"; the old name still finds the
  workflow. A host can put its own version of a Core workflow in its place
  (`registry.replace`), and a workflow's `toolFor(params)` can pick its tool
  per run (Denis Groshev, @ZloyS, #2595).
