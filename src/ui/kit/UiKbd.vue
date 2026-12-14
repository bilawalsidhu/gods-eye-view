<script setup>
// The kit's key box: the one way a keyboard shortcut is hinted at. A `<kbd>`
// drawn as a small key (kbd.css), holding the key as the keyboard names it
// ("Esc", "⌘K", "/", "1"): one box for a key or a chord, a box each for
// keys that do the same thing ("+" "−").
// No stylesheet outside the kit restyles it, and no template writes a
// shortcut as plain text (src/ui/kit/keys.test.mjs); a feature class only
// places the box. Where the control it sits by already names the key
// (`aria-keyshortcuts`, an accessible name), pass `aria-hidden="true"`.
// Attributes and classes pass through to the `<kbd>`.
</script>

<template>
  <kbd class="ui-kbd"><slot /></kbd>
</template>
