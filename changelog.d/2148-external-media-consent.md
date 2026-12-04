- A host application can hold YouTube, Facebook, X and Google Street View
  until the viewer allows them: with a policy given to
  `configureExternalMedia`, each embed shows where it is from and that
  loading it lets the provider set cookies, with Load and Always allow, and
  nothing from the provider is fetched before that. Without a policy
  everything loads as before (German Khokhlov, #2148).
