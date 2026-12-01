import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compileStyle, parse } from 'vue/compiler-sfc';

/** Return the compiled selectors and declarations from a Vue component. */
export function sfcStyleRules(url, id = 'data-v-test') {
  const filename = fileURLToPath(url);
  const { descriptor } = parse(readFileSync(url, 'utf8'), { filename });
  return descriptor.styles.flatMap((style) => {
    const { code } = compileStyle({
      source: style.content,
      id,
      scoped: style.scoped,
      filename,
    });
    const css = code.replace(/\/\*[\s\S]*?\*\//g, '');
    return Array.from(
      css.matchAll(/([^{}]+)\{([^{}]*)\}/g),
      ([, selector, body]) => ({
        selector: selector.trim(),
        body,
      }),
    );
  });
}
