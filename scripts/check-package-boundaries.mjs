import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vue from '@vitejs/plugin-vue';
import { VUE_PLUGIN_OPTIONS } from '../build/vueOptions.js';
import { build, normalizePath } from 'vite';

/**
 * Operator-supplied layers are discovered by `import.meta.glob` and are
 * gitignored by design, so they can never appear in a package manifest. A
 * deployment that has any would otherwise fail this gate for doing exactly
 * what `docs/USER-LAYERS.md` tells it to do.
 */
const USER_LAYER_PATTERN = /[/\\]src[/\\]userLayers[/\\][^/\\]+\.layer\.js$/;
const isUserLayer = (id) => USER_LAYER_PATTERN.test(String(id || ''));

/** Build each browser or Node export group and reject imports outside its declared ownership. */
export async function checkPackageBoundaries(root, { local = false } = {}) {
  root = await realpath(root);
  const readJson = async (name) =>
    JSON.parse(await readFile(path.join(root, name), 'utf8'));
  const pkg = await readJson('package.json');
  const groups = await readJson('scripts/package-boundaries.json');
  if (local) {
    // A fork's additions: modules and external dependencies of existing groups.
    const localFile = 'scripts/package-boundaries.local.json';
    const invalid = (detail) =>
      new Error(`Invalid local package boundaries in ${localFile}: ${detail}`);
    const additions = await readJson(localFile).catch((error) => {
      throw error instanceof SyntaxError ? invalid(error.message) : error;
    });
    if (
      !additions ||
      typeof additions !== 'object' ||
      Array.isArray(additions)
    ) {
      throw invalid('expected an object of group names');
    }
    for (const [name, group] of Object.entries(additions)) {
      if (!Object.hasOwn(groups, name)) throw invalid(`unknown group ${name}`);
      if (
        !group ||
        typeof group !== 'object' ||
        Array.isArray(group) ||
        Object.entries(group).some(
          ([key, values]) =>
            !['modules', 'external'].includes(key) || !Array.isArray(values),
        )
      ) {
        throw invalid(name);
      }
      for (const [key, values] of Object.entries(group)) {
        groups[name][key] = [...groups[name][key], ...values];
      }
    }
  }
  const declaredExports = Object.keys(pkg.exports || {}).sort();
  const classifiedExports = Object.values(groups)
    .flatMap((group) => group.exports)
    .sort();
  if (
    !declaredExports.length ||
    JSON.stringify(declaredExports) !== JSON.stringify(classifiedExports)
  ) {
    throw new Error(
      'Every package export must belong to exactly one boundary group',
    );
  }
  const reports = [];
  for (const [name, group] of Object.entries(groups)) {
    const node = group.runtime === 'node';
    if (group.runtime && !['browser', 'node'].includes(group.runtime)) {
      throw new Error(`Invalid boundary runtime: ${name}`);
    }
    if (
      !Array.isArray(group.modules) ||
      !group.modules.length ||
      !Array.isArray(group.external)
    ) {
      throw new Error(`Invalid package boundary: ${name}`);
    }
    const allowed = new Set();
    for (const module of group.modules) {
      if (
        typeof module !== 'string' ||
        path.isAbsolute(module) ||
        module.includes('\\') ||
        module.split('/').includes('..')
      ) {
        throw new Error(`Boundary modules must be repository paths: ${name}`);
      }
      const resolved = await realpath(path.join(root, module)).catch(
        (error) => {
          throw error.code === 'ENOENT'
            ? new Error(`Boundary module does not exist: ${name}: ${module}`)
            : error;
        },
      );
      const relative = path.relative(root, resolved);
      if (
        relative === '..' ||
        relative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relative)
      ) {
        throw new Error(`Boundary module escapes repository: ${name}`);
      }
      allowed.add(normalizePath(resolved));
    }
    for (const external of group.external) {
      if (typeof external !== 'string') {
        throw new Error(`Boundary external must be a dependency name: ${name}`);
      }
      if (
        !Object.hasOwn(pkg.dependencies || {}, external) &&
        !Object.hasOwn(pkg.peerDependencies || {}, external) &&
        !(node && Object.hasOwn(pkg.devDependencies || {}, external))
      ) {
        throw new Error(
          `Boundary external must be a declared dependency for its runtime: ${external}`,
        );
      }
    }
    const input = group.exports.map((key) => {
      const declaration = pkg.exports[key];
      const target = node ? declaration?.node : declaration;
      if (
        node &&
        (typeof declaration !== 'object' ||
          Object.keys(declaration).join() !== 'node')
      ) {
        throw new Error(`Node export must have only a node condition: ${key}`);
      }
      if (
        typeof target !== 'string' ||
        !target.startsWith('./') ||
        !allowed.has(normalizePath(path.resolve(root, target)))
      ) {
        throw new Error(`Export must point to an owned module: ${key}`);
      }
      return path.resolve(root, target);
    });
    const seen = new Set();
    const ownership = (worker) => ({
      name: 'check-package-ownership',
      resolveId: worker && {
        order: 'pre',
        async handler(id, importer) {
          if (
            !importer ||
            importer.includes('/node_modules/') ||
            importer.startsWith('\0') ||
            id.startsWith('.') ||
            id.startsWith('\0') ||
            path.isAbsolute(id)
          )
            return null;
          if (
            !group.external.some(
              (pkg) => id === pkg || id.startsWith(pkg + '/'),
            )
          )
            throw Error(
              'Package boundary ' +
                name +
                ' imports an undeclared dependency: ' +
                id,
            );
          return this.resolve(id, importer, { skipSelf: true });
        },
      },
      moduleParsed(info) {
        // Plugin helpers are virtual; a single-file component's style and
        // template blocks belong to the component file itself. In a worker,
        // __vite-browser-external is Vite's stub for a Node built-in named
        // by a dependency. For files in node_modules, resolveId above
        // already checked the owning package name.
        if (
          info.id.startsWith('\0') ||
          (worker && info.id === '__vite-browser-external')
        )
          return;
        const id = info.id.split('?')[0];
        if (worker && id.includes('/node_modules/')) return;
        if (!allowed.has(id) && !isUserLayer(id)) {
          throw new Error(
            `Package boundary ${name} imports an unowned module: ${path.relative(root, id)}`,
          );
        }
        seen.add(id);
      },
    });
    await build({
      root,
      // Keep this gate out of a running dev server's dependency cache
      // (node_modules/.vite): a build there re-optimizes dependencies and the
      // dev server's workers then fail with 504 "Outdated Optimize Dep".
      cacheDir: path.join(root, 'node_modules/.vite-boundaries'),
      configFile: false,
      envFile: false,
      publicDir: false,
      ssr: node ? { noExternal: true } : undefined,
      logLevel: 'silent',
      plugins: [vue(VUE_PLUGIN_OPTIONS), ownership(false)],
      // As the app build: the COG worker cannot split code in the iife format.
      worker: {
        plugins: () => [ownership(true)],
        rollupOptions: { output: { inlineDynamicImports: true } },
      },
      build: {
        ssr: node,
        lib: { entry: input, formats: ['es'] },
        write: false,
        minify: false,
        assetsInlineLimit: 0,
        rollupOptions: {
          input,
          // A declared dependency also owns its package subpath exports
          // (for example `@jtarrio/webrtlsdr/rtlsdr.js`).
          external: (id) =>
            group.external.some(
              (name) => id === name || id.startsWith(`${name}/`),
            ),
          // Unused imports must still obey ownership; tree shaking is not a boundary.
          treeshake: false,
          preserveEntrySignatures: 'strict',
        },
      },
    });
    reports.push({ name, exports: input.length, modules: seen.size });
  }
  return reports;
}

const invoked = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : '';
if (import.meta.url === invoked) {
  try {
    const reports = await checkPackageBoundaries(
      fileURLToPath(new URL('../', import.meta.url)),
      { local: process.argv.includes('--local') },
    );
    for (const report of reports)
      console.log(
        `Checked ${report.name}: ${report.exports} exports, ${report.modules} owned modules.`,
      );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
