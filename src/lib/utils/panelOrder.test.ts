import { describe, it, expect } from 'vitest';
import { movePanel, orderPanels, toggleHidden } from './panelOrder';

const defaults = ['a', 'b', 'c', 'd'];

describe('orderPanels', () => {
  it('uses the defaults when nothing is saved', () => {
    expect(orderPanels(defaults, [])).toEqual(defaults);
  });

  it('keeps a saved order', () => {
    expect(orderPanels(defaults, ['d', 'c', 'b', 'a'])).toEqual(['d', 'c', 'b', 'a']);
  });

  it('drops unknown and duplicate ids', () => {
    expect(orderPanels(defaults, ['x', 'b', 'b', 'a', 'c', 'd'])).toEqual(['b', 'a', 'c', 'd']);
  });

  it('inserts new panels after their default predecessor', () => {
    expect(orderPanels(defaults, ['c', 'b', 'a'])).toEqual(['c', 'd', 'b', 'a']);
    expect(orderPanels(defaults, ['d', 'b'])).toEqual(['a', 'd', 'b', 'c']);
  });
});

describe('movePanel', () => {
  it('swaps with the neighbour', () => {
    expect(movePanel(defaults, [], 'b', -1)).toEqual(['b', 'a', 'c', 'd']);
    expect(movePanel(defaults, [], 'b', 1)).toEqual(['a', 'c', 'b', 'd']);
  });

  it('does nothing at the ends', () => {
    expect(movePanel(defaults, [], 'a', -1)).toEqual(defaults);
    expect(movePanel(defaults, [], 'd', 1)).toEqual(defaults);
  });

  it('moves past hidden panels', () => {
    expect(movePanel(defaults, ['b', 'c'], 'a', 1)).toEqual(['b', 'c', 'd', 'a']);
    expect(movePanel(defaults, ['b', 'c'], 'd', -1)).toEqual(['d', 'a', 'b', 'c']);
  });
});

describe('toggleHidden', () => {
  it('hides and shows', () => {
    expect(toggleHidden(defaults, [], 'b')).toEqual(['b']);
    expect(toggleHidden(defaults, ['b'], 'b')).toEqual([]);
  });

  it('keeps at least one panel visible', () => {
    expect(toggleHidden(defaults, ['a', 'b', 'c'], 'd')).toEqual(['a', 'b', 'c']);
  });
});
