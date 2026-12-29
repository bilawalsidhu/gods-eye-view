- A workflow can add a panel of its own under Setup's controls with
  `setupPanel: { component, params }`, such as a list of satellite passes to
  pick from. The panel sets only the params it names, and Run passes them on
  (Denis Groshev, @ZloyS, #2431).
