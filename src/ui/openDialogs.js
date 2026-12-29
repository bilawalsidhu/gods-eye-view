import { inject, nextTick, readonly, shallowRef, watch } from 'vue';
import { followRootClass } from './rail/rootClass.js';

/**
 * A dialog that is open on the page: a native `<dialog>` that is open (the
 * kit's UiDialog), or a rendered dialog or alertdialog
 * (the keys dialog, the data attribution sheet, the welcome card, a camera's
 * enlarged view, a guide's callout). An ancestor can hide a mounted dialog,
 * for instance when a phone sheet closes.
 */
export const OPEN_DIALOG =
  'dialog[open], [role="dialog"]:not([hidden]), [role="alertdialog"]:not([hidden])';
// Every dialog, open or not: what `OPEN_DIALOG` can come to match.
const ANY_DIALOG = 'dialog, [role="dialog"], [role="alertdialog"]';

function rendered(dialog) {
  if (dialog.closest('[hidden]')) return false;
  if (dialog.checkVisibility)
    return dialog.checkVisibility({ visibilityProperty: true });
  // Older engines and DOMs without layout can still report hidden ancestors.
  const win = dialog.ownerDocument.defaultView;
  for (let node = dialog; node; node = node.parentElement) {
    const style = win?.getComputedStyle(node);
    if (style?.display === 'none' || style?.visibility === 'hidden')
      return false;
  }
  return true;
}

const holdsDialog = (node) =>
  node.nodeType === 1 &&
  (node.matches(ANY_DIALOG) || node.querySelector(ANY_DIALOG) !== null);
// A readout or a list row that comes or goes holds no dialog: the page's
// steady changes neither rebuild the watch nor read layout.
const concernsDialog = (records) =>
  records.some(
    ({ type, addedNodes, removedNodes }) =>
      type === 'attributes' ||
      Array.prototype.some.call(addedNodes, holdsDialog) ||
      Array.prototype.some.call(removedNodes, holdsDialog),
  );

const open = shallowRef(false);
/**
 * Whether a dialog is open: the one signal for whatever must give way to a
 * dialog (the Stories announcement). It is false until something follows the
 * page with `followOpenDialogs`. While it is true the page's root element
 * also carries the class `dialog-open`, for a stylesheet.
 */
export const dialogOpen = readonly(open);

let followers = 0;
let stop = null;

/**
 * Keep `dialogOpen` (and the root class `dialog-open`) in step with `doc`:
 * a dialog coming, going, opening or closing anywhere in its body. Several
 * callers share one observer; it stops when the last lets go.
 * @param {Document} [doc]
 * @returns {() => void} Lets go; later calls do nothing.
 */
export function followOpenDialogs(doc = globalThis.document) {
  if (!doc) return () => {};
  followers += 1;
  stop ??= followRootClass(
    doc,
    'dialog-open',
    () =>
      (open.value = Array.from(
        doc.body?.querySelectorAll(OPEN_DIALOG) ?? [],
      ).some(rendered)),
    (observer) => {
      const body = doc.body;
      if (!body) return;
      // Watch presentation only along dialog paths. Observing class/style on
      // the entire globe subtree would wake this on every animation frame.
      const attributes = {
        attributes: true,
        attributeFilter: [
          'open',
          'hidden',
          'role',
          'class',
          'style',
          'data-mobile-sheet',
        ],
      };
      // Use distinct targets so observing body's own sheet attributes
      // does not replace the child-list subscription.
      observer.observe(doc, { childList: true, subtree: true });
      const seen = new Set();
      for (const dialog of body.querySelectorAll(ANY_DIALOG)) {
        for (
          let node = dialog;
          node && !seen.has(node);
          node = node.parentElement
        ) {
          seen.add(node);
          observer.observe(node, attributes);
        }
      }
    },
    concernsDialog,
  );
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    followers -= 1;
    if (followers > 0) return;
    stop?.();
    stop = null;
    open.value = false;
  };
}

// A Context confirmation replaces or disables its trigger. Focus the safe
// action on mount and the current trigger only on an explicit cancellation.
// Leaving Context instead lets the new sheet or tab take focus.
export function useContextConfirmation(dismiss) {
  const visible = inject('contextVisible', shallowRef(true));
  const confirmTrigger = shallowRef(null);
  const cancelButton = shallowRef(null);
  watch(visible, (shown) => {
    if (!shown) dismiss();
  });
  watch(
    cancelButton,
    (button) => {
      if (visible.value) button?.$el.focus();
    },
    { flush: 'post' },
  );
  async function cancelConfirm() {
    dismiss();
    await nextTick();
    if (visible.value) confirmTrigger.value?.$el.focus();
  }
  return { confirmTrigger, cancelButton, cancelConfirm };
}
