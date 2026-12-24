- Stop `run_workflow` saying a live run found nothing. A live run (Recent
  imagery) keeps no evidence list, so its answer said `found: 0` beside a
  summary of what it did find. `found` is now left out there; a run that lists
  its evidence still says how many, none included (Denis Groshev, @ZloyS,
  #2660).
