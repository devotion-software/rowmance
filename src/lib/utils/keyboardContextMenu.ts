/**
 * Open the focused element's right-click menu from the keyboard (the Menu key
 * or Shift+F10), so every context menu in the app is reachable without a mouse.
 */

export function isContextMenuKey(e: Pick<KeyboardEvent, 'key' | 'shiftKey'>): boolean {
  return e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey);
}

/** Fire a `contextmenu` event on `el`, positioned just under its top-left. */
export function openContextMenuFor(el: Element): boolean {
  const r = el.getBoundingClientRect();
  const x = r.left + Math.min(24, r.width / 2);
  const y = r.top + Math.min(r.height, 28);
  return el.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y }),
  );
}

/** Install the app-wide handler; returns a function that removes it. */
export function installKeyboardContextMenu(target: Window = window): () => void {
  const onKeydown = (e: KeyboardEvent) => {
    if (!isContextMenuKey(e) || e.defaultPrevented) return;
    const el = document.activeElement;
    if (!el || el === document.body) return;
    e.preventDefault();
    openContextMenuFor(el);
  };
  target.addEventListener('keydown', onKeydown);
  return () => target.removeEventListener('keydown', onKeydown);
}
