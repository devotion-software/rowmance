import { describe, it, expect } from 'vitest';
import { effectiveAiContextLevel } from './contextLevel';

describe('effectiveAiContextLevel', () => {
  const settings = {
    aiContextLevel: 'structure' as const,
    aiContextLevelOverrides: { prod: 'none' as const, dev: 'structure_and_data' as const },
  };

  it('uses the override for that connection', () => {
    expect(effectiveAiContextLevel(settings, 'prod')).toBe('none');
    expect(effectiveAiContextLevel(settings, 'dev')).toBe('structure_and_data');
  });

  it('falls back to the global level', () => {
    expect(effectiveAiContextLevel(settings, 'other')).toBe('structure');
    expect(effectiveAiContextLevel(settings, null)).toBe('structure');
  });
});
