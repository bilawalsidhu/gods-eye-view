- Stop `run_workflow` saying a live run found nothing. A live run (Recent
  imagery) keeps no evidence list, so its answer said `found: 0` beside a
  summary of what it did find. `found` is now left out there; a run that lists
  its evidence still says how many, none included (Denis Groshev, @ZloyS,
  #2661).
- Let voice and typed chat set any input a workflow's Setup has. `run_workflow`
  takes `params`, values by control name ("imaging passes for the next 48
  hours"), and can start Directions from two places. A wrong name or value is
  refused with what the workflow takes, never clamped, and nothing starts. A
  host's own workflows get this from the controls they declare (Denis Groshev,
  @ZloyS, #2661).
