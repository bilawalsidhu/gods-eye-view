- A host can say that its server's transit catalog is the complete list of feeds
  (`createTransitSource({ catalogComplete: true })`): Transit then marks and
  requests only the feeds that catalog lists, and none before it answers. Off by
  default, so the standalone app does not change (asturksever, #2620).
