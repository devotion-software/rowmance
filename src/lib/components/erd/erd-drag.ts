/**
 * Helpers for rearranging tables in the ERD by dragging: the connector drawn
 * between two tables once either has moved (ELK's routes no longer fit), the
 * diagram's bounds, and the saved positions per database.
 */

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type NodePositions = Record<string, { x: number; y: number }>;

/** How far a connector leaves a table's side before turning. */
const STUB = 20;

/**
 * An orthogonal path from the side of `from` facing `to` to the side of `to`
 * facing `from`, both at header height (the tables' columns vary in length).
 */
export function connectorPath(from: Box, to: Box, headerHeight: number): string {
  const y1 = from.y + headerHeight / 2;
  const y2 = to.y + headerHeight / 2;
  const fromCentre = from.x + from.width / 2;
  const toCentre = to.x + to.width / 2;

  // Overlapping horizontally: leave and enter on the same side (right) and loop round.
  const overlap = from.x < to.x + to.width && to.x < from.x + from.width;
  if (overlap) {
    const x1 = from.x + from.width;
    const x2 = to.x + to.width;
    const outX = Math.max(x1, x2) + STUB;
    return `M ${x1} ${y1} L ${outX} ${y1} L ${outX} ${y2} L ${x2} ${y2}`;
  }

  const rightward = toCentre >= fromCentre;
  const x1 = rightward ? from.x + from.width : from.x;
  const x2 = rightward ? to.x : to.x + to.width;
  const midX = (x1 + x2) / 2;
  return `M ${x1} ${y1} L ${midX} ${y1} L ${midX} ${y2} L ${x2} ${y2}`;
}

/** The smallest box (from the origin) holding every node, plus a margin. */
export function diagramSize(nodes: Box[], margin = 20): { width: number; height: number } {
  let width = 0;
  let height = 0;
  for (const n of nodes) {
    width = Math.max(width, n.x + n.width);
    height = Math.max(height, n.y + n.height);
  }
  return { width: width + margin, height: height + margin };
}

const STORAGE_PREFIX = 'rowmance:erd-positions:';

export function positionsKey(connectionId: string, database: string, instanceDb?: string): string {
  return `${STORAGE_PREFIX}${connectionId}:${instanceDb ? `${instanceDb}:` : ''}${database}`;
}

export function loadPositions(key: string): NodePositions {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const out: NodePositions = {};
    for (const [id, pos] of Object.entries(parsed as Record<string, unknown>)) {
      const p = pos as { x?: unknown; y?: unknown };
      if (typeof p?.x === 'number' && typeof p?.y === 'number') out[id] = { x: p.x, y: p.y };
    }
    return out;
  } catch {
    return {};
  }
}

export function savePositions(key: string, positions: NodePositions): void {
  try {
    if (Object.keys(positions).length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(positions));
  } catch {
    // Storage full or unavailable: the layout just isn't remembered.
  }
}
