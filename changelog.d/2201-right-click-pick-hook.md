- Added `inspectScreenPoint` to `@gods-eye-view/core/input`, exposing
  side-effect-free screen-point inspection (overlay cards, trail pass-through,
  pick ownership, wider-window hits, and depth-aware ground coordinates) through
  the dispatcher's shared `ClickEvent` path for host interactions such as
  desktop context menus (`HAL-1602`).
