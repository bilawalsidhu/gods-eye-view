- A host that draws its own world-time controls over the world timeline's bar
  can switch Core's off: `createApplication` takes `viewProps`, a view's props
  by name (`mountApplicationViews` takes them as `props`), and the world
  timeline takes `controls` (Scene chrome's `worldTimelineControls`). Off, the
  bar keeps its place and size and its controls no longer redraw at each tick
  of the clock; on again, they show the clock's time at once. Core's own page
  is unchanged (samehkhamis, #2585).
