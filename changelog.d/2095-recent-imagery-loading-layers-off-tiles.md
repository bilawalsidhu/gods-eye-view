- The globe no longer stops drawing when an imagery layer loads over Google 3D
  tiles. A layer stays off the 3D tiles until it has loaded; one that fails to
  load never goes on them. The Active Fires heatmap is now ready at once,
  without a loading step (Denis Groshev, @ZloyS, #2095).
