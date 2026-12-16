/**
 * Turns off text selection across the app until the current pointer is
 * released, so dragging a splitter, column, tab or item doesn't highlight the
 * text it passes over. Call it when a drag starts; it clears itself.
 */
export function suppressTextSelection(): void {
  const root = document.documentElement;
  if (root.classList.contains('no-text-select')) return;
  root.classList.add('no-text-select');
  // A selection the drag already started would otherwise keep extending.
  window.getSelection()?.removeAllRanges();

  const restore = () => {
    root.classList.remove('no-text-select');
    window.removeEventListener('pointerup', restore, true);
    window.removeEventListener('pointercancel', restore, true);
  };
  window.addEventListener('pointerup', restore, true);
  window.addEventListener('pointercancel', restore, true);
}
