- An application built on the app can add a section of its own under the
  actions of every item's Context card, with the item it is on
  (`addContextCardSection` in `ui/context/card`). Setup opened on the
  selected item lists an item picked a moment ago.
  `workflows.forSelected()` lists the workflows that fit the selected item and
  `workflows.openSetup(id)` opens one's Setup on it.
