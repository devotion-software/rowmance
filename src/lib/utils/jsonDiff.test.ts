import { describe, it, expect } from 'vitest';
import { diffJson, hasStructuralChange, hasValueChange, looksLikeJson } from './jsonDiff';

describe('looksLikeJson', () => {
  it('accepts a JSON object', () => {
    expect(looksLikeJson('{"a": 1}')).toBe(true);
  });

  it('accepts a JSON array', () => {
    expect(looksLikeJson('[1, 2, 3]')).toBe(true);
  });

  it('rejects plain text', () => {
    expect(looksLikeJson('hello world')).toBe(false);
  });

  it('rejects a bare JSON scalar', () => {
    expect(looksLikeJson('42')).toBe(false);
  });

  it('rejects invalid JSON', () => {
    expect(looksLikeJson('{a: 1}')).toBe(false);
  });
});

describe('diffJson', () => {
  it('reports identical objects as unchanged with no structural or value change', () => {
    const node = diffJson({ a: 1, b: 2 }, { a: 1, b: 2 });
    expect(node.kind).toBe('unchanged');
    expect(hasStructuralChange(node)).toBe(false);
    expect(hasValueChange(node)).toBe(false);
  });

  it('flags reordered keys as structural, not a value change', () => {
    const node = diffJson({ a: 1, b: 2 }, { b: 2, a: 1 });
    expect(hasStructuralChange(node)).toBe(true);
    expect(hasValueChange(node)).toBe(false);
    const aChild = node.children?.find((c) => c.key === 'a');
    expect(aChild?.kind).toBe('key-reordered');
  });

  it('flags an added key as a value change, not structural', () => {
    const node = diffJson({ a: 1 }, { a: 1, b: 2 });
    expect(hasValueChange(node)).toBe(true);
    expect(hasStructuralChange(node)).toBe(false);
    const bChild = node.children?.find((c) => c.key === 'b');
    expect(bChild?.kind).toBe('key-added');
  });

  it('flags a removed key as a value change, not structural', () => {
    const node = diffJson({ a: 1, b: 2 }, { a: 1 });
    expect(hasValueChange(node)).toBe(true);
    expect(hasStructuralChange(node)).toBe(false);
    const bChild = node.children?.find((c) => c.key === 'b');
    expect(bChild?.kind).toBe('key-removed');
  });

  it('flags a changed scalar value as a value change, not structural', () => {
    const node = diffJson({ a: 1 }, { a: 2 });
    expect(hasValueChange(node)).toBe(true);
    expect(hasStructuralChange(node)).toBe(false);
    const aChild = node.children?.find((c) => c.key === 'a');
    expect(aChild?.kind).toBe('value-changed');
  });

  it('recurses into nested objects', () => {
    const node = diffJson({ a: { x: 1, y: 2 } }, { a: { x: 1, y: 3 } });
    expect(hasValueChange(node)).toBe(true);
    const aChild = node.children?.find((c) => c.key === 'a');
    expect(aChild?.kind).toBe('value-changed');
    const yChild = aChild?.children?.find((c) => c.key === 'y');
    expect(yChild?.kind).toBe('value-changed');
  });

  it('recurses into nested arrays and reports length changes as additions', () => {
    const node = diffJson({ a: [1, 2] }, { a: [1, 2, 3] });
    expect(hasStructuralChange(node)).toBe(false);
    expect(hasValueChange(node)).toBe(true);
    const aChild = node.children?.find((c) => c.key === 'a');
    const thirdItem = aChild?.children?.find((c) => c.key === '2');
    expect(thirdItem?.kind).toBe('key-added');
  });

  it('handles multiple value changes (add, remove, change) together', () => {
    const node = diffJson({ a: 1, b: 2 }, { b: 3, c: 4 });
    expect(hasValueChange(node)).toBe(true);
    expect(hasStructuralChange(node)).toBe(false);
  });

  it('flags both a reorder and a value change when they occur together', () => {
    const node = diffJson({ a: 1, b: 2 }, { b: 3, a: 1 });
    expect(hasValueChange(node)).toBe(true);
    expect(hasStructuralChange(node)).toBe(true);
  });
});
