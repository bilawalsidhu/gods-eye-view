- The dev server (`npm run dev`) loads every language, not only English. It
  served a translation catalog as a JavaScript module imported as JSON, which
  the browser refused, so the page stayed in English (ariannamethod, #2590).
