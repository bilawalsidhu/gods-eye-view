- Nominatim requests no longer hold up the server while they wait for a held
  request lock: the gate waits with short timers and lets other work run, and a
  request that is cancelled or past its deadline while it waits does not start
  when the lock comes free (James, @jamesohanlon2017-byte, #2323).
