- News: the feed view's `timesFrom` no longer claims the whole window once the
  Conflicts feed is full. The feed keeps at most 600 reports, so on a day with
  more than 600 the oldest are dropped; `timesFrom` is then the later of the
  window's start and just after the oldest report kept, and a chart drawn from
  `times` can show the hours before it as unread instead of empty (gekh,
  #2565).
