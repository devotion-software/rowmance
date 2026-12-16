/**
 * What's New after an update: which releases to show, and their notes combined.
 * Works from the last version the app ran as, so it also covers updates that
 * weren't installed through the in-app button and several updates at once.
 */

export interface GithubRelease {
  tag_name: string;
  body?: string | null;
  draft?: boolean;
  prerelease?: boolean;
}

function parts(version: string): number[] {
  return version
    .replace(/^v/i, '')
    .split(/[.-]/)
    .map((p) => parseInt(p, 10))
    .map((n) => (Number.isNaN(n) ? 0 : n));
}

/** Compare dotted versions ("1.10.0" > "1.9.3"); a leading "v" is ignored. */
export function compareVersions(a: string, b: string): number {
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * Notes for every published release after `fromVersion` up to and including
 * `toVersion`, newest first, each under its own version heading. With no
 * `fromVersion`, just `toVersion`'s notes.
 */
export function combineReleaseNotes(
  releases: GithubRelease[],
  fromVersion: string | undefined,
  toVersion: string,
): string {
  const inRange = releases
    .filter((r) => !r.draft && !r.prerelease)
    .filter((r) =>
      fromVersion
        ? compareVersions(r.tag_name, fromVersion) > 0 &&
          compareVersions(r.tag_name, toVersion) <= 0
        : compareVersions(r.tag_name, toVersion) === 0,
    )
    .sort((a, b) => compareVersions(b.tag_name, a.tag_name));

  if (inRange.length === 1) return inRange[0].body?.trim() ?? '';
  return inRange
    .map((r) => `## ${r.tag_name}\n\n${r.body?.trim() || '_No notes for this release._'}`)
    .join('\n\n---\n\n');
}

const LAST_SEEN_KEY = 'rowmance:last-seen-version';
const PENDING_KEY = 'rowmance:pending-release-notes';

/**
 * Call once at startup with the running version. Returns the version range to
 * show notes for when the app has been updated since it last ran, else null.
 * The first launch ever just records the version.
 */
export function takeVersionChange(
  currentVersion: string,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = localStorage,
): { fromVersion: string; toVersion: string } | null {
  let fromVersion = storage.getItem(LAST_SEEN_KEY) ?? undefined;
  // Written by the in-app Install button; still honoured for the first update
  // after this change, when no last-seen version has been stored yet.
  const pending = storage.getItem(PENDING_KEY);
  if (pending) {
    storage.removeItem(PENDING_KEY);
    try {
      const parsed = JSON.parse(pending) as { fromVersion?: string };
      if (!fromVersion && parsed.fromVersion) fromVersion = parsed.fromVersion;
    } catch {
      /* ignore malformed entry */
    }
  }
  storage.setItem(LAST_SEEN_KEY, currentVersion);
  if (!fromVersion || compareVersions(currentVersion, fromVersion) <= 0) return null;
  return { fromVersion, toVersion: currentVersion };
}
