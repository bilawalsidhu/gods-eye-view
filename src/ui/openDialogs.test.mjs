import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { dialogOpen, followOpenDialogs, OPEN_DIALOG } from './openDialogs.js';

// A MutationObserver reports in a microtask.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const on = () => document.documentElement.classList.contains('dialog-open');
const add = (markup) => {
  const host = document.body.appendChild(document.createElement('div'));
  host.innerHTML = markup;
  return host.firstElementChild;
};

test('a dialog that opens, closes, comes or goes moves the one signal', async (t) => {
  document.body.replaceChildren();
  const stop = followOpenDialogs(document);
  t.after(stop);
  assert.equal(dialogOpen.value, false);
  assert.equal(on(), false);

  // A sheet with the dialog role, shown by dropping `hidden` (the keys
  // dialog, data attribution, the welcome card).
  const sheet = add('<aside role="dialog" hidden></aside>');
  await settle();
  assert.equal(dialogOpen.value, false, 'hidden is closed');
  sheet.hidden = false;
  await settle();
  assert.equal(dialogOpen.value, true);
  assert.equal(on(), true, 'the root class follows');
  sheet.hidden = true;
  await settle();
  assert.equal(dialogOpen.value, false);
  assert.equal(on(), false);

  // Area and run removal, and Run anyway, share the alertdialog role.
  const alert = add('<div role="alertdialog"></div>');
  await settle();
  assert.equal(on(), true);
  alert.hidden = true;
  await settle();
  assert.equal(on(), false);
  alert.remove();

  // A native dialog (UiDialog), open by its attribute.
  const native = add('<dialog></dialog>');
  await settle();
  assert.equal(dialogOpen.value, false);
  native.setAttribute('open', '');
  await settle();
  assert.equal(dialogOpen.value, true);
  // Two open: closing one leaves the signal on.
  sheet.hidden = false;
  native.removeAttribute('open');
  await settle();
  assert.equal(dialogOpen.value, true);
  // A dialog that leaves the page is closed.
  sheet.parentElement.remove();
  await settle();
  assert.equal(dialogOpen.value, false);

  // A dialog rendered open (a camera's enlarged view, a guide's callout).
  const popup = add('<div><div role="dialog"></div></div>');
  await settle();
  assert.equal(dialogOpen.value, true);
  popup.remove();
  await settle();
  assert.equal(dialogOpen.value, false);
  assert.equal(document.querySelector(OPEN_DIALOG), null);
});

test('followers share the signal; it goes off when the last lets go', async () => {
  document.body.replaceChildren();
  add('<div role="dialog"></div>');
  const first = followOpenDialogs(document);
  const second = followOpenDialogs(document);
  assert.equal(dialogOpen.value, true, 'read at once');
  first();
  first();
  assert.equal(dialogOpen.value, true);
  assert.equal(on(), true);
  second();
  assert.equal(dialogOpen.value, false);
  assert.equal(on(), false);
  document.body.replaceChildren();
});

test('ancestors and sheet changes hide mounted alerts without silencing another dialog', async (t) => {
  document.body.replaceChildren();
  const style = document.head.appendChild(document.createElement('style'));
  style.textContent =
    'body:not([data-mobile-sheet="context"]) .sheet, .folded { display: none }';
  t.after(() => {
    document.documentElement.hidden = false;
    style.remove();
    delete document.body.dataset.mobileSheet;
    document.body.replaceChildren();
  });
  document.body.innerHTML =
    '<section class="sheet"><div role="alertdialog"></div></section>';
  const panel = document.body.firstElementChild;
  const other = add('<dialog></dialog>');
  t.after(followOpenDialogs(document));
  assert.equal(on(), false);
  document.body.setAttribute('data-mobile-sheet', 'context');
  await settle();
  assert.equal(on(), true);
  document.documentElement.hidden = true;
  await settle();
  assert.equal(on(), false);
  document.documentElement.hidden = false;
  await settle();
  assert.equal(on(), true);
  panel.classList.add('folded');
  await settle();
  assert.equal(on(), false);
  panel.classList.remove('folded');
  await settle();
  assert.equal(on(), true);
  panel.hidden = true;
  await settle();
  assert.equal(on(), false);
  panel.hidden = false;
  await settle();
  assert.equal(on(), true);
  panel.style.visibility = 'hidden';
  await settle();
  assert.equal(on(), false);
  panel.style.visibility = '';
  other.setAttribute('open', '');
  await settle();
  document.body.setAttribute('data-mobile-sheet', 'layers');
  await settle();
  assert.equal(on(), true);
  other.remove();
  await settle();
  assert.equal(on(), false);
});

test('a change that holds no dialog leaves the watch as it is', async (t) => {
  document.body.replaceChildren();
  const list = add('<ul></ul>');
  add('<div role="dialog"></div>');
  const stop = followOpenDialogs(document);
  t.after(stop);
  // The root class it just set is a change of its own.
  await settle();
  const scan = t.mock.method(document.body, 'querySelectorAll');
  list.innerHTML = '<li>1</li><li>2</li>';
  await settle();
  list.replaceChildren();
  await settle();
  assert.equal(scan.mock.callCount(), 0);
  list.innerHTML = '<li><dialog></dialog></li>';
  await settle();
  assert.ok(scan.mock.callCount() > 0, 'a dialog that comes is followed');
});
