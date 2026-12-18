- A long flight over photorealistic 3D tiles no longer grows memory without
  end: past 50,000 tiles in the tree, cached tile content nothing has reached
  for a minute (less while the tree stays over) is unloaded and its nested
  tileset pruned, where before the desktop cache kept hundreds of thousands of
  tile headers and over a gigabyte of heap (samehkhamis, #2561).
