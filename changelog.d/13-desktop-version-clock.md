- The **desktop version is stamped from the build clock** — `1.<days since
  2026-01-01 UTC>.<minutes into that day>` — instead of `1.0.<run_number>` with
  a free-form `GEV_DESKTOP_VERSION` override. A local `1.0.200` used to outrank
  every published build until run 200, so `electron-updater` answered "up to
  date" against a feed the install was newer than. Both components grow with
  time and stay inside the 16 bits Windows `VERSIONINFO` stores, so the built
  executable reports the version untruncated. The build writes the value to
  `desktop/release/version.txt` and the release notes read that file, keeping
  one version across the feed, the notes and the installer (Neo690, #13).
