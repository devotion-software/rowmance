import { describe, expect, it } from 'vitest';
import { relativeLineLabel } from './relativeLineNumbers';

describe('relativeLineLabel', () => {
  it('shows the absolute number on the cursor line', () => {
    expect(relativeLineLabel(7, 7)).toBe('7');
  });

  it('shows the distance from the cursor on other lines', () => {
    expect(relativeLineLabel(4, 7)).toBe('3');
    expect(relativeLineLabel(10, 7)).toBe('3');
    expect(relativeLineLabel(1, 2)).toBe('1');
  });
});
