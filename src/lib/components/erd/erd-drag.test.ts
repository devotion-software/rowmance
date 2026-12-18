import { describe, it, expect, beforeEach } from 'vitest';
import { connectorPath, diagramSize, loadPositions, positionsKey, savePositions } from './erd-drag';

const box = (x: number, y: number, width = 100, height = 50) => ({ x, y, width, height });

describe('connectorPath', () => {
  it('runs from the right side to the left side of a table further right', () => {
    expect(connectorPath(box(0, 0), box(300, 100), 30)).toBe(
      'M 100 15 L 200 15 L 200 115 L 300 115',
    );
  });

  it('runs from the left side when the target is to the left', () => {
    expect(connectorPath(box(300, 0), box(0, 0), 30)).toBe('M 300 15 L 200 15 L 200 15 L 100 15');
  });

  it('loops round the right when the tables overlap horizontally', () => {
    expect(connectorPath(box(0, 0), box(50, 200), 30)).toBe(
      'M 100 15 L 170 15 L 170 215 L 150 215',
    );
  });
});

describe('diagramSize', () => {
  it('covers every node plus a margin', () => {
    expect(diagramSize([box(0, 0), box(200, 300, 100, 80)], 10)).toEqual({
      width: 310,
      height: 390,
    });
  });
});

describe('positions storage', () => {
  beforeEach(() => localStorage.clear());

  it('round-trips and ignores bad entries', () => {
    const key = positionsKey('c1', 'shop');
    savePositions(key, { users: { x: 1, y: 2 } });
    expect(loadPositions(key)).toEqual({ users: { x: 1, y: 2 } });

    localStorage.setItem(key, JSON.stringify({ a: { x: 'no' }, b: { x: 3, y: 4 } }));
    expect(loadPositions(key)).toEqual({ b: { x: 3, y: 4 } });
  });

  it('removes the entry when there is nothing to keep', () => {
    const key = positionsKey('c1', 'shop', 'inst');
    savePositions(key, { a: { x: 1, y: 1 } });
    savePositions(key, {});
    expect(localStorage.getItem(key)).toBeNull();
  });
});
