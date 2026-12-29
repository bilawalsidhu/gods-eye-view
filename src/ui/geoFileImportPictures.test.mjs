// Pictures without a place, taken by an application's `importPictures`: which
// files reach it, by which way in, and what a reload gives back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { installKeepHost } from '../app/keepHost.js';
import { initGeoFileImport } from './geoFileImport.js';
import { useAreasStore } from './stores/areas.js';
import { useDisplayStore } from './stores/display.js';
import { useRunsStore } from './stores/runs.js';

/** A PNG's signature and header, for a picture this many pixels a side. */
function png(name = 'post.png', width = 40, height = 30) {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return new File([bytes], name, { type: 'image/png' });
}

function setup(t, { offered = true, hook = true } = {}) {
  const heard = {};
  const target = {
    addEventListener: (type, listener) => (heard[type] = listener),
    removeEventListener() {},
  };
  const opened = [];
  const pages = [];
  const loads = [];
  let isOffered = offered;
  let offeredChanged = null;
  const pictures = {
    offered: () => isOffered,
    subscribe: (listener) => {
      offeredChanged = listener;
      return () => {};
    },
    async open(options) {
      const picture = {
        options,
        points: options.state?.points ?? [],
        destroyed: 0,
        drawing: {
          show: options.visible,
          points: () => picture.points,
          destroy: () => (picture.destroyed += 1),
        },
        row: () => ({
          note: `${picture.points.length} points`,
          warning: null,
          thumbnail: null,
        }),
        state: () => ({ points: picture.points }),
      };
      opened.push(picture);
      return picture;
    },
  };
  const pinia = createPinia();
  const display = useDisplayStore(pinia);
  const flights = [];
  const tool = initGeoFileImport({
    viewer: { container: target, scene: { requestRender() {} } },
    document: { ...target, body: null, getElementById: () => target },
    load: async (file) => {
      loads.push(file.name);
      throw new Error('not geodata');
    },
    flyToSource: (_viewer, drawing) => flights.push(drawing),
    publish: (view) => display.publishGeoImport(view),
    ...(hook ? { pictures } : {}),
    openPicture: (id) => pages.push(id),
  });
  const keep = installKeepHost({
    annotations: null,
    geoImport: tool,
    areas: useAreasStore(pinia),
    display,
    runsStore: useRunsStore(pinia),
  });
  t.after(() => {
    keep.destroy();
    tool.destroy();
  });
  return {
    tool,
    keep: keep.api,
    display,
    heard,
    opened,
    pages,
    loads,
    flights,
    offer(on) {
      isOffered = on;
      offeredChanged();
    },
  };
}

test('a picture goes to the application, opens its page and moves no camera', async (t) => {
  const s = setup(t);
  const [out] = await s.tool.importFiles([png()]);
  assert.equal(out.ok, true);
  assert.equal(s.opened.length, 1);
  assert.deepEqual(s.loads, [], 'never read as geodata');
  assert.deepEqual(s.pages, [out.id]);
  assert.deepEqual(s.flights, []);
  const [file] = s.display.geoImport.files;
  assert.equal(file.picture, s.opened[0]);
  assert.equal(file.row.note, '0 points');
});

test('a picture’s name is shortened for the list as any file’s', async (t) => {
  const s = setup(t);
  await s.tool.importFiles([png(`${'a'.repeat(80)}.png`), png('')]);
  assert.deepEqual(
    s.display.geoImport.files.map((file) => file.name),
    [`${'a'.repeat(57)}…`, 'Imported file'],
  );
});

test('without the hook, or while it takes none, a picture is read as any file', async (t) => {
  for (const options of [{ hook: false }, { offered: false }]) {
    const s = setup(t, options);
    const [out] = await s.tool.importFiles([png()]);
    assert.equal(out.ok, false);
    assert.deepEqual(s.loads, ['post.png']);
    assert.ok(!s.display.geoImport.takesPictures);
  }
});

test('an unsupported or oversized picture is refused before anything decodes it', async (t) => {
  const s = setup(t);
  const [heic, wide, many] = await s.tool.importFiles([
    new File([new Uint8Array(40)], 'phone.heic'),
    png('wide.png', 9000, 100),
    png('many.png', 8000, 6000),
  ]);
  assert.match(heic.error, /Only PNG, JPEG and WebP/);
  assert.match(wide.error, /too large/);
  assert.match(many.error, /too large/);
  assert.equal(s.opened.length, 0);
});

test('a pasted picture is imported, but not one pasted into a field', async (t) => {
  const s = setup(t);
  const paste = (target, defaultPrevented = false) => {
    let prevented = false;
    s.heard.paste({
      target,
      defaultPrevented,
      clipboardData: { files: [png('image.png')] },
      preventDefault: () => (prevented = true),
    });
    return prevented;
  };
  assert.equal(paste({ closest: () => ({}) }), false);
  assert.equal(paste({ closest: () => null }, true), false);
  s.offer(false);
  assert.equal(paste({ closest: () => null }), false);
  s.offer(true);
  assert.equal(paste({ closest: () => null }), true);
  await s.tool.importFiles([png('second.png')]);
  assert.deepEqual(
    s.display.geoImport.files.map((file) => file.name),
    ['image.png', 'second.png'],
  );
});

test('the offer opening or closing is published, for the pickers', (t) => {
  const s = setup(t, { offered: false });
  s.offer(true);
  assert.equal(s.display.geoImport.takesPictures, true);
});

test('where a picture was put is kept and comes back, also while no new ones are taken', async (t) => {
  const a = setup(t);
  const [out] = await a.tool.importFiles([png()]);
  await Promise.resolve();
  let changes = 0;
  a.keep.onChange(() => (changes += 1));
  a.opened[0].points = [[1, 2, 0]];
  a.opened[0].options.changed();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(changes, 1, 'a point placed is a change to keep');
  const snapshot = JSON.parse(JSON.stringify(a.keep.snapshot()));
  assert.deepEqual(snapshot.files[0].state, { points: [[1, 2, 0]] });

  const b = setup(t, { offered: false });
  const result = await b.keep.restore(snapshot, {
    fileBytes: (id) => a.keep.fileBytes(id),
  });
  assert.equal(result.files, 1);
  assert.equal(b.display.geoImport.files[0].id, out.id);
  assert.deepEqual(b.opened[0].options.state, { points: [[1, 2, 0]] });
  assert.deepEqual(b.pages, [], 'a restored picture opens no page');
});

test('removing a picture destroys its drawing; a late change says nothing', async (t) => {
  const s = setup(t);
  const [out] = await s.tool.importFiles([png()]);
  s.tool.setVisible(out.id, false);
  assert.equal(s.opened[0].drawing.show, false);
  s.tool.remove(out.id);
  assert.ok(s.opened[0].destroyed > 0);
  const before = s.display.geoImport;
  s.opened[0].options.changed();
  assert.equal(s.display.geoImport, before);
});
