- Open the AIS live feed and ISS telemetry WebSockets through `HTTPS_PROXY` /
  `HTTP_PROXY` (and `NO_PROXY`) when set; `ws` ignored them, so behind a proxy
  the ships layer stayed empty (noslzzp, #2060).
