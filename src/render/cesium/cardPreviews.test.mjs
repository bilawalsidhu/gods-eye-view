import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cesiumCardPreviews,
  cockpitEyeHeightM,
  snapshotPreviews,
} from './cardPreviews.js';

test('the cockpit preview looks out from the reported altitude, else the height the craft is drawn at', () => {
  assert.equal(
    cockpitEyeHeightM({ altitudeM: null, renderAltitudeM: 10_000 }),
    10_000,
  );
  assert.equal(
    cockpitEyeHeightM({ altitudeM: 3_000, renderAltitudeM: 10_000 }),
    3_000,
  );
  assert.equal(
    cockpitEyeHeightM({ altitudeM: null, renderAltitudeM: null }),
    60,
  );
});

/**
 * A preview widget over a canvas that keeps no drawing buffer: its pixels
 * read as the frame only between a draw and the end of the task.
 */
function restingPreview(
  steps,
  {
    connected = true,
    width = 320,
    visibility = 'visible',
    layerOpacity = '1',
  } = {},
) {
  // The card's view layer the canvas sits in, as the page styles it.
  const layer = {
    style: { visibility, opacity: layerOpacity },
    parentElement: null,
  };
  const canvas = {
    isConnected: connected,
    clientWidth: width,
    clientHeight: 180,
    width: width * 2,
    height: 360,
    buffer: 'cleared',
    style: { visibility, opacity: '1' },
    parentElement: layer,
    ownerDocument: { defaultView: { getComputedStyle: (node) => node.style } },
  };
  return {
    canvas,
    isDestroyed: () => false,
    resize: () => steps.push('resize'),
    scene: { requestRender: () => steps.push('request') },
    render() {
      steps.push('render');
      canvas.buffer = 'frame';
    },
  };
}

/** A document whose 2D canvases record what each copy read from its source. */
function copyingDocument() {
  return {
    createElement: () => {
      const copy = { read: null };
      copy.getContext = () => ({
        drawImage(source) {
          copy.read = source.buffer;
        },
      });
      return copy;
    },
  };
}

// A preview at rest has no drawing buffer left to read: a page screenshot
// asks for each shown preview drawn and copied at once, and paints the copy
// in place of its canvas.
test('a screenshot takes each shown preview drawn and copied at once, with no kept buffer', () => {
  const steps = [];
  const shown = restingPreview(steps);
  const unseen = [];
  const away = restingPreview(unseen, { connected: false });
  const folded = restingPreview(unseen, { width: 0 });
  // Another view of the card, made and kept hidden under the one shown.
  const hidden = restingPreview(unseen, { visibility: 'hidden' });
  // One waiting to fade in, wholly see-through yet.
  const waiting = restingPreview(unseen, { layerOpacity: '0' });
  // One fading in over the shown one: both show.
  const fading = restingPreview([], { layerOpacity: '0.4' });
  const shots = snapshotPreviews({
    widgets: [shown, away, folded, hidden, waiting, fading],
    documentRef: copyingDocument(),
  });
  assert.deepEqual(steps, ['resize', 'request', 'render']);
  assert.deepEqual(unseen, [], 'what is not shown is not drawn');
  assert.deepEqual(
    shots.map((shot) => shot.element),
    [shown.canvas, fading.canvas],
  );
  assert.equal(shots[0].element, shown.canvas);
  assert.equal(shots[0].image.read, 'frame', 'read right after its draw');
  assert.equal(shots[0].image.width, 640);
  assert.equal(shots[0].image.height, 360);
  assert.equal(cesiumCardPreviews.snapshot, snapshotPreviews);
  // A preview that fails to draw is left out; the others still come.
  const broken = restingPreview([]);
  broken.render = () => {
    throw new Error('context lost');
  };
  assert.equal(
    snapshotPreviews({
      widgets: [broken, restingPreview([])],
      documentRef: copyingDocument(),
    }).length,
    1,
  );
});
