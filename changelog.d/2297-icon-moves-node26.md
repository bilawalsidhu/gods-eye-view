- Moving icons no longer allocate on every update under Node 26.14: the
  icon fast path clears its two kept lookup lists with a loop instead of
  `fill`, which gave each list a new backing store there and failed the
  allocation test (Denis Groshev, @ZloyS, #2297).
