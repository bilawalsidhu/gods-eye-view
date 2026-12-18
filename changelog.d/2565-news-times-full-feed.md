- News: the feed view's `timesFrom` no longer claims the whole window once the
  Conflicts feed is full. The feed keeps at most 600 reports, so on a longer
  day the oldest are dropped; `timesFrom` is then the time of the oldest report
  kept, and a chart drawn from `times` can show the hours before it as unread
  instead of empty (gekh, #2565).
