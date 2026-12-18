/**
 * Ordering and hiding the right sidebar's panels. The saved order may be stale
 * (panels added or removed since), so unknown ids are dropped and new panels
 * are slotted in at their default position.
 */

/** `saved` reconciled with the current panels: unknown ids dropped, missing ones inserted. */
export function orderPanels(defaults: readonly string[], saved: readonly string[]): string[] {
  const known = new Set(defaults);
  const order = saved.filter((id, i) => known.has(id) && saved.indexOf(id) === i);
  defaults.forEach((id, defaultIdx) => {
    if (order.includes(id)) return;
    // After the nearest panel that comes before it by default, else first.
    let at = 0;
    for (let j = defaultIdx - 1; j >= 0; j--) {
      const idx = order.indexOf(defaults[j]);
      if (idx >= 0) {
        at = idx + 1;
        break;
      }
    }
    order.splice(at, 0, id);
  });
  return order;
}

/**
 * Moves `id` one visible place left (-1) or right (+1): past the next panel
 * that isn't hidden, so hidden panels don't swallow the move.
 */
export function movePanel(
  order: readonly string[],
  hidden: readonly string[],
  id: string,
  delta: -1 | 1,
): string[] {
  const visible = order.filter((p) => !hidden.includes(p));
  const neighbour = visible[visible.indexOf(id) + delta];
  if (!visible.includes(id) || neighbour === undefined) return [...order];
  const next = order.filter((p) => p !== id);
  next.splice(next.indexOf(neighbour) + (delta === 1 ? 1 : 0), 0, id);
  return next;
}

/** Toggles whether `id` is hidden; the last visible panel can't be hidden. */
export function toggleHidden(
  order: readonly string[],
  hidden: readonly string[],
  id: string,
): string[] {
  if (hidden.includes(id)) return hidden.filter((h) => h !== id);
  const visible = order.filter((p) => !hidden.includes(p));
  if (visible.length <= 1) return [...hidden];
  return [...hidden, id];
}
