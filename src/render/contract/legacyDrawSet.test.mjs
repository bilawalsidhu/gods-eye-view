// A DrawSet adapter written against the events before `drawn` still type-checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function compile(contractDir) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-drawset-'));
  const file = path.join(dir, 'adapter.ts');
  const rel = path
    .relative(dir, path.join(contractDir, 'index'))
    .split(path.sep)
    .join('/');
  fs.writeFileSync(
    file,
    `import type { DrawSet, IconItem, ShapeItem, PointItem } from '${rel}';
function legacy<T extends { id: string }>(): DrawSet<T> {
  const nothing = () => {};
  const set: DrawSet<T> = {
    id: 'x', set: nothing, upsert: nothing, remove: nothing, clear: nothing,
    setOptions: nothing, size: () => 0, get show() { return true; }, set show(_v) {},
    on(event: 'ready' | 'loadFailed', cb: (...args: never[]) => void) { void event; void cb; return nothing; },
    dispose: nothing,
  };
  return set;
}
export const a = legacy<IconItem>(); export const b = legacy<ShapeItem>(); export const c = legacy<PointItem>();
`,
  );
  const program = ts.createProgram([file], {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
    types: [],
    skipLibCheck: true,
  });
  const out = ts
    .getPreEmitDiagnostics(program)
    .filter((d) => d.file?.fileName === file)
    .map(
      (d) =>
        ts.flattenDiagnosticMessageText(d.messageText, '\n').split('\n')[0],
    );
  fs.rmSync(dir, { recursive: true, force: true });
  return out;
}

test(
  'control: the merge-base contract accepts the legacy adapter',
  { skip: !process.env.BASE_CONTRACT },
  () => {
    assert.deepEqual(compile(process.env.BASE_CONTRACT), []);
  },
);
test('the current contract accepts the legacy adapter', () => {
  const diags = compile(HERE);
  assert.deepEqual(diags, []);
});
