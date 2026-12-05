- Recent Imagery no longer reads 10 m Sentinel-2 tiles for a box that is only
  a few pixels across on screen. Each such tile cost a full read in the worker
  and drew a speck; the day now appears from the zoom where the box is 64
  pixels wide (Denis Groshev, @ZloyS).
