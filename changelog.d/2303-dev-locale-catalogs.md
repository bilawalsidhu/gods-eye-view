- Fix language switching in `npm run dev`. The page imports each translation
  catalog with `with { type: 'json' }`, which a browser accepts only with a
  JSON media type, but the dev server answered with a JavaScript module, so
  every language but English failed to load. A dev-only plugin now serves
  `src/i18n/locales/<code>.json` as `application/json`; a build already emits
  each catalog as a JSON file (djjinzilong, #2303).
