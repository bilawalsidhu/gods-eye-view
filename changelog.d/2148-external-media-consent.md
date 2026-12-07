- A host application can now hold YouTube, Facebook, X and Google Street View
  until the viewer allows them. With a policy given to
  `configureExternalMedia`, each embed shows a cookie notice with Load and
  Always allow, and nothing is fetched from the provider before that. Without
  a policy everything loads as before (German Khokhlov, #2148).
