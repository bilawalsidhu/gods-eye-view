import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import {
  CAPABILITIES,
  PORTS,
  QUALITY_KEYS,
  checkPortShape,
  checkRendererShape,
} from './index.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const INDEX = path.join(DIR, 'index.d.ts');

const program = ts.createProgram([INDEX], {
  strict: true,
  noEmit: true,
  target: ts.ScriptTarget.ES2022,
  lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
  skipLibCheck: false,
  types: [],
});
const checker = program.getTypeChecker();
const contractFiles = program
  .getSourceFiles()
  .filter(
    (file) => path.resolve(path.dirname(file.fileName)) === path.resolve(DIR),
  );

/** The named interface or type alias declared in the contract files. */
function declared(name) {
  for (const file of contractFiles)
    for (const statement of file.statements)
      if (
        (ts.isInterfaceDeclaration(statement) ||
          ts.isTypeAliasDeclaration(statement)) &&
        statement.name.text === name
      )
        return statement;
  throw new Error(`${name} is not declared in the contract`);
}

const PORT_INTERFACES = {
  renderer: 'Renderer',
  frame: 'FramePort',
  globe: 'GlobePort',
  draw: 'DrawPort',
  camera: 'CameraPort',
  query: 'QueryPort',
  input: 'InputPort',
  effects: 'EffectsPort',
  credits: 'CreditsPort',
  quality: 'QualityPort',
  drawSet: 'DrawSet',
  imageryLayer: 'ImageryLayer',
  flight: 'Flight',
  lease: 'Lease',
};
const PORT_NAMES = new Set(Object.values(PORT_INTERFACES));

/** Whether a property's type is one of the contract's own object shapes to list member by member. */
function nestedShape(type) {
  if (type.isUnion() || type.getCallSignatures().length) return null;
  const symbol = type.aliasSymbol ?? type.getSymbol();
  const declaration = symbol?.declarations?.[0];
  if (!declaration) return null;
  const inContract =
    path.resolve(path.dirname(declaration.getSourceFile().fileName)) ===
    path.resolve(DIR);
  if (!inContract) return null;
  if (ts.isTypeLiteralNode(declaration)) return type;
  if (ts.isInterfaceDeclaration(declaration))
    return PORT_NAMES.has(declaration.name.text) ? null : type;
  return null;
}

/**
 * `[member, optional]` for every member, nested shapes dotted; a member of
 * an optional shape is as optional as the shape.
 */
function members(type, prefix = '', inOptional = false) {
  const out = [];
  for (const property of checker.getPropertiesOfType(type)) {
    const name = `${prefix}${property.name}`;
    const optional =
      inOptional || Boolean(property.flags & ts.SymbolFlags.Optional);
    out.push([name, optional]);
    const declaration = property.valueDeclaration ?? property.declarations?.[0];
    const declared = checker.getTypeOfSymbolAtLocation(property, declaration);
    // An optional member's shape, without the `undefined` its `?` adds.
    const propertyType =
      property.flags & ts.SymbolFlags.Optional
        ? checker.getNonNullableType(declared)
        : declared;
    const nested = nestedShape(propertyType);
    if (nested) out.push(...members(nested, `${name}.`, optional));
  }
  return out;
}

function unionLiterals(name) {
  const type = checker.getTypeAtLocation(declared(name).name);
  return (type.isUnion() ? type.types : [type]).map((t) => t.value).sort();
}

test('the contract type-checks under strict TypeScript', () => {
  const diagnostics = ts.getPreEmitDiagnostics(program).map((d) => {
    const where = d.file
      ? `${path.relative(DIR, d.file.fileName)}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1}`
      : '';
    return `${where} ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`;
  });
  assert.deepEqual(diagnostics, []);
});

test('PORTS lists every member of every port, required exactly when the type requires it', () => {
  for (const [port, interfaceName] of Object.entries(PORT_INTERFACES)) {
    const type = checker.getTypeAtLocation(declared(interfaceName).name);
    const typed = Object.fromEntries(members(type));
    const described = PORTS[port];
    assert.deepEqual(
      Object.keys(described).sort(),
      Object.keys(typed).sort(),
      `${port} members`,
    );
    for (const [member, capability] of Object.entries(described))
      assert.equal(
        capability !== null,
        typed[member],
        `${port}.${member}: optional in the type exactly when a capability adds it`,
      );
  }
});

test('the capability list is the type’s own', () => {
  assert.deepEqual([...CAPABILITIES].sort(), unionLiterals('Capability'));
  for (const port of Object.values(PORTS))
    for (const capability of Object.values(port))
      if (capability !== null) assert.ok(CAPABILITIES.includes(capability));
  const settings = checker.getTypeAtLocation(declared('QualitySettings').name);
  assert.deepEqual(
    [...QUALITY_KEYS].sort(),
    checker
      .getPropertiesOfType(settings)
      .map((p) => p.name)
      .sort(),
  );
});

/** A set interface's events, each with its listener's parameter types. */
function eventsOf(name) {
  const on = checker.getTypeAtLocation(declared(name).name).getProperty('on');
  const signatures = checker
    .getTypeOfSymbolAtLocation(on, declared(name))
    .getCallSignatures();
  return Object.fromEntries(
    signatures.map((signature) => {
      const [event, cb] = signature.getParameters();
      const callback = checker
        .getTypeOfSymbolAtLocation(cb, cb.valueDeclaration)
        .getCallSignatures()[0];
      return [
        checker.getTypeOfSymbolAtLocation(event, event.valueDeclaration).value,
        callback
          .getParameters()
          .map((p) =>
            checker.typeToString(
              checker.getTypeOfSymbolAtLocation(p, p.valueDeclaration),
            ),
          ),
      ];
    }),
  );
}

test('a draw set’s events: ready with the id, loadFailed with the id and why; drawn only on a DrawnSet', () => {
  assert.deepEqual(eventsOf('DrawSet'), {
    ready: ['string'],
    loadFailed: ['string', 'string'],
  });
  assert.deepEqual(eventsOf('DrawnSet'), {
    ready: ['string'],
    loadFailed: ['string', 'string'],
    drawn: [],
  });
});

test('members added to version 0 later are optional, each behind its capability', () => {
  // A renderer conforms without them.
  assert.equal(PORTS.globe.isGlobeVisible, 'globeVisibility');
  assert.equal(PORTS.camera.followFrame, 'followFrame');
  // Item fields added later are optional too.
  const optional = (shape, field) =>
    Object.fromEntries(
      members(checker.getTypeAtLocation(declared(shape).name)),
    )[field];
  assert.equal(optional('LineItem', 'depthFail'), true);
  // And on one kind of a union: the rectangle's rotation.
  const rectangle = checker
    .getTypeAtLocation(declared('ShapeGeometry').name)
    .types.find((kind) => checker.getPropertyOfType(kind, 'rect'));
  assert.equal(Object.fromEntries(members(rectangle)).rotation, true);
});

test('the shape check names what is missing and what a capability does not allow', () => {
  assert.deepEqual(checkRendererShape(null), ['renderer is not an object']);
  assert.deepEqual(checkRendererShape({}), [
    'renderer.capabilities is not a Set',
  ]);
  const problems = checkRendererShape({
    capabilities: new Set(['warp']),
    contractVersion: '0',
  });
  assert.ok(problems.includes('unknown capability warp'));
  assert.ok(problems.includes('renderer.frame is missing'));
  const set = Object.fromEntries(
    Object.keys(PORTS.drawSet).map((member) => [member, () => {}]),
  );
  assert.deepEqual(checkPortShape(set, 'drawSet', new Set()), [
    'drawSet.setColumns is present without columns',
    'drawSet.moveIcons is present without iconMoves',
    'drawSet.flooredHeight is present without flooredItems',
    'drawSet.ready is present without backgroundLines',
  ]);
  delete set.moveIcons;
  delete set.setColumns;
  delete set.flooredHeight;
  delete set.ready;
  assert.deepEqual(checkPortShape(set, 'drawSet', new Set(['columns'])), [
    'drawSet.setColumns is missing with columns',
  ]);
  assert.deepEqual(checkPortShape(set, 'drawSet', new Set()), []);
});

test('a sheet in colour, an upright fallback and a looping model animation are optional, as typed', () => {
  const member = (owner, name) => {
    const type = checker.getTypeAtLocation(declared(owner).name);
    const symbol = type.getProperty(name);
    assert.ok(symbol, `${owner}.${name} is declared`);
    assert.ok(
      symbol.flags & ts.SymbolFlags.Optional,
      `${owner}.${name} is optional`,
    );
    return checker.typeToString(
      checker.getNonNullableType(checker.getTypeOfSymbol(symbol)),
    );
  };
  assert.equal(member('ViewSheet', 'colour'), 'boolean');
  assert.equal(member('ViewRef', 'upright'), 'boolean');
  assert.equal(member('ModelItem', 'animation'), 'string');
});
