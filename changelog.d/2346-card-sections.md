- An application can add its own section under the actions of an item's
  Context card, with the item it is on (`addContextCardSection` in
  `ui/context/card`). `workflows.forSelected()` lists the workflows that fit
  the selected item and `workflows.openSetup(id)` opens one's Setup on it.
  A "Run anyway" prompt now goes when Setup moves to another place.
