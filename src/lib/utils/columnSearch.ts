/**
 * Ranks columns against a search query for the Go to Column modal.
 * Exact name matches come first, then prefix matches, then substring
 * matches, then subsequence matches ("crat" → "created_at"). Within a rank
 * the table's own column order is kept.
 */
export function matchColumns<T extends { name: string }>(columns: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return columns;
  const ranked: { col: T; rank: number; index: number }[] = [];
  columns.forEach((col, index) => {
    const rank = matchRank(col.name.toLowerCase(), q);
    if (rank !== null) ranked.push({ col, rank, index });
  });
  ranked.sort((a, b) => a.rank - b.rank || a.index - b.index);
  return ranked.map((r) => r.col);
}

function matchRank(name: string, q: string): number | null {
  if (name === q) return 0;
  if (name.startsWith(q)) return 1;
  if (name.includes(q)) return 2;
  let i = 0;
  for (const ch of name) {
    if (ch === q[i]) i++;
    if (i === q.length) return 3;
  }
  return null;
}
