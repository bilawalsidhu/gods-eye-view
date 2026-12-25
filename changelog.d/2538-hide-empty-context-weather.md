- Context hides the point Weather tile and reading card when a local reading
  is unavailable, including during retries; rows for enabled weather layers
  stay visible. `set_panel_open` for Weather refuses a failed spot until a
  retry is due and waits when a retry is due or already running
  (manjunath22466, #2538).
