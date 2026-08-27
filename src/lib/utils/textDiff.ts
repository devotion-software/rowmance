import { diffWordsWithSpace, diffLines } from 'diff';

export interface TextDiffPart {
  value: string;
  added?: boolean;
  removed?: boolean;
}

/** Word-level diff for short values, falling back to line-level diff for long ones. */
export function diffText(a: string, b: string): TextDiffPart[] {
  const useLines = a.length > 2000 || b.length > 2000;
  const parts = useLines ? diffLines(a, b) : diffWordsWithSpace(a, b);
  return parts.map((p) => ({ value: p.value, added: p.added, removed: p.removed }));
}
