- Keep API keys in `.env.local` and settings in `.env`. Keys left in `.env`
  still load; `npm run env:init` moves them, printing names only. If
  `.env.local` already holds a different value, that one stays live and the
  run says CHECK. `env:init` and Provider Settings create the keys file
  readable only by your account, on Windows too. Provider Settings saves keys
  to `.env.local`, and the setup doctor names the file each key came from and
  warns about keys left in `.env`. `dev-fresh.sh`, Pinokio and the setup
  doctor now cover every key Provider Settings offers. Under Pinokio, keys
  now come only from `pinokio/ENVIRONMENT`, which Install and Start restrict
  to your account. If you kept keys in the checkout's `.env` or `.env.local`,
  add Gemini, Mapillary, Liveuamap and World News API keys in Provider
  Settings, and TfL, Ontario 511, Ottawa camera and GitHub keys to
  `pinokio/ENVIRONMENT` by hand. The install report names any it finds
  (BeerMan81, kvnloo, #1644).
