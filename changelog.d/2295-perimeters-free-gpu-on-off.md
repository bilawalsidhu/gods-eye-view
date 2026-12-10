- Turning Fire Perimeters off now frees its GPU buffers and scene primitives
  instead of only hiding them; with the live WFIGS feed it kept about 16 MB of
  WebGL buffers and 28 primitives after every turn off. Turned on again, the
  layer draws every fire again (German Khokhlov, #2295).
