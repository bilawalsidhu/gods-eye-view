- Add Traditional Chinese, Taiwan (`zh-TW`), in the wording people in Taiwan
  use (影片, 伺服器, 載入, 圖示). Taiwan tags select it; Hong Kong and Macau keep
  `zh-Hant`. It is generated like `zh-Hant`: `npm run i18n -- --zh-hant` also
  converts `zh-CN` with OpenCC `s2twp` and applies the whole-entry overrides in
  `src/i18n/zh-TW-overrides.json`, and `npm test` fails when an override was
  written for an older conversion (wlee717727, #2125).
