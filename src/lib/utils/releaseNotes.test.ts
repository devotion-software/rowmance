import { describe, it, expect } from 'vitest';
import { combineReleaseNotes, compareVersions, takeVersionChange } from './releaseNotes';

function memoryStorage(init: Record<string, string> = {}) {
  const data = new Map(Object.entries(init));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
    data,
  };
}

describe('compareVersions', () => {
  it('compares numerically, not as text', () => {
    expect(compareVersions('1.10.0', '1.9.3')).toBe(1);
    expect(compareVersions('v1.2.0', '1.2')).toBe(0);
    expect(compareVersions('0.9.0', '0.10.0')).toBe(-1);
  });
});

describe('combineReleaseNotes', () => {
  const releases = [
    { tag_name: 'v1.4.0', body: 'four' },
    { tag_name: 'v1.3.0-beta', body: 'beta', prerelease: true },
    { tag_name: 'v1.3.0', body: 'three' },
    { tag_name: 'v1.2.0', body: 'two' },
    { tag_name: 'v1.1.0', body: 'one' },
  ];

  it('includes every release after the old version up to the new one', () => {
    const notes = combineReleaseNotes(releases, '1.1.0', '1.3.0');
    expect(notes).toContain('## v1.3.0');
    expect(notes).toContain('## v1.2.0');
    expect(notes).not.toContain('four');
    expect(notes).not.toContain('one');
    expect(notes).not.toContain('beta');
    expect(notes.indexOf('three')).toBeLessThan(notes.indexOf('two'));
  });

  it('shows a single release without a heading', () => {
    expect(combineReleaseNotes(releases, '1.2.0', '1.3.0')).toBe('three');
    expect(combineReleaseNotes(releases, undefined, '1.4.0')).toBe('four');
  });
});

describe('takeVersionChange', () => {
  it('records the version on first launch without showing notes', () => {
    const s = memoryStorage();
    expect(takeVersionChange('1.0.0', s)).toBeNull();
    expect(s.data.get('rowmance:last-seen-version')).toBe('1.0.0');
  });

  it('reports an update however it was installed', () => {
    const s = memoryStorage({ 'rowmance:last-seen-version': '1.0.0' });
    expect(takeVersionChange('1.2.0', s)).toEqual({ fromVersion: '1.0.0', toVersion: '1.2.0' });
    expect(takeVersionChange('1.2.0', s)).toBeNull();
  });

  it('uses the in-app installer marker when there is no last-seen version', () => {
    const s = memoryStorage({
      'rowmance:pending-release-notes': JSON.stringify({
        fromVersion: '0.9.0',
        toVersion: '1.0.0',
      }),
    });
    expect(takeVersionChange('1.1.0', s)).toEqual({ fromVersion: '0.9.0', toVersion: '1.1.0' });
    expect(s.data.has('rowmance:pending-release-notes')).toBe(false);
  });
});
