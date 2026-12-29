import { readFileSync } from 'node:fs';
import postcss from 'postcss';

const palette = new Map();
const source = readFileSync(
  new URL('../ui/styles/tokens.css', import.meta.url),
  'utf8',
);
// The palette's own block: a theme's overrides are not the default.
postcss.parse(source).walkDecls((decl) => {
  if (decl.parent.selector === ':root') palette.set(decl.prop, decl.value);
});

const reference = /var\((--color-[\w-]+)\)/g;

function substitute(value) {
  return value.replace(reference, (match, role) =>
    palette.has(role) ? substitute(palette.get(role)) : match,
  );
}

// Normalize the palette's sRGB variants for tests that compare hues or
// alpha. Feature-scoped custom properties remain as written.
export function resolvePaletteColors(value) {
  return substitute(value).replace(
    /rgb\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+%?))?\s*\)/g,
    (_, r, g, b, alpha) =>
      alpha
        ? `rgba(${r}, ${g}, ${b}, ${alpha})`
        : '#' +
          [r, g, b]
            .map((channel) => Number(channel).toString(16).padStart(2, '0'))
            .join(''),
  );
}
