/**
 * A drawn shape's name typed in place, in Draw's rows and on the shape's
 * card. Enter saves and keeps focus in the field; leaving it saves; Escape
 * drops the draft and goes no further, so the card or Draw stays open. A
 * name is sent once until the draw tool publishes it, so Enter and the blur
 * after it save once; a rename made elsewhere in the meantime never blocks
 * the same name being sent again.
 * @param {{act: (name: string, ...args: unknown[]) => unknown}} display The display store.
 * @param {(id: string) => {name?: string}|undefined} rowOf The shape's current row.
 */
export function drawMarkNaming(display, rowOf) {
  // The name last sent for each shape and the saved name it replaced.
  const sent = new Map();

  /** Save a typed name; an unchanged one costs nothing. */
  function commit(row, input) {
    const next = input.value.trim();
    input.value = next;
    const saved = rowOf(row.id)?.name ?? row.name;
    if (next === saved) return;
    // A cleared name: the board numbers the shape again ("Line 2") as it
    // takes the rename, and the field shows that name, so the blur after
    // Enter finds nothing to send.
    if (!next) {
      sent.delete(row.id);
      display.act('renameDrawMark', row.id, '');
      input.value = rowOf(row.id)?.name ?? saved ?? '';
      return;
    }
    const pending = sent.get(row.id);
    if (pending?.name === next && pending.before === saved) return;
    sent.set(row.id, { name: next, before: saved });
    display.act('renameDrawMark', row.id, next);
  }

  function onKey(row, event) {
    const input = event.currentTarget;
    if (event.key === 'Enter') {
      event.preventDefault();
      // Saved, and focus stays here: blurring would drop it to the page.
      commit(row, input);
      input.select();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      input.value = rowOf(row.id)?.name ?? row.name;
      input.select();
    }
  }

  return { commit, onKey };
}
