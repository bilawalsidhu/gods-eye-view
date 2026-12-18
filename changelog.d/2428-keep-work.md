- An application can keep what a person made across visits through
  `tools.keep`: drawn shapes, imported files, area groups and ended runs.
  `snapshot()` returns it, `onChange` says when to save, and `restore()` puts
  it back; Core stores nothing itself. A restored run comes back hidden and
  marked kept. Opening one shows its saved result with its time and "Kept from
  your last visit", with no new search, and Run again fetches fresh. A restored
  Recent imagery layer reuses a kept run on the same box instead of starting a
  duplicate. The Runs list reads "From your last visit · hidden until you open
  one", plus an optional note the host sets.
