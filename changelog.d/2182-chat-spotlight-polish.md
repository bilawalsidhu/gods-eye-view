- Voice, AI chat, and satellite spotlight polish: voice and typed-chat map
  actions enforce a 40s per-action timeout and propagate abort signals through
  camera arrival and area-outline waits so a hung tool never stalls the composer;
  typed chat automatically minimizes to its compact strip once per turn after
  view-changing map actions so framed destinations stay unobstructed; and
  satellite catalog loads and unloads immediately re-sync active Semantic
  Spotlight styling and match counts when dense constellation data arrives
  (Bilawal Sidhu, @bilawalsidhu, #2182).
