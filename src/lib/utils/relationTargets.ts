/**
 * Every place a cell can link to: real foreign keys, virtual relations and the
 * matching mapping of polymorphic virtual relations. A column can have several
 * (e.g. a real FK plus a VR into another connection); the UI asks which to follow.
 */
import type { ForeignKeyInfo, PolymorphicVirtualRelation, VirtualRelation } from '$lib/types';

type CellValue = string | number | boolean | null;

export interface RelationTarget {
  kind: 'fk' | 'virtual' | 'polymorphic';
  connectionId: string;
  database: string;
  table: string;
  column: string;
  /** Shown when the user has to choose between several targets. */
  label: string;
}

export interface RelationSource {
  connectionId: string;
  database: string;
  table: string;
  column: string;
  /** The whole row, keyed by column name (polymorphic relations read the type column). */
  row: Record<string, CellValue>;
}

export function relationTargets(
  source: RelationSource,
  foreignKeys: ForeignKeyInfo[],
  virtualRelations: VirtualRelation[],
  polymorphicRelations: PolymorphicVirtualRelation[],
): RelationTarget[] {
  const { connectionId, database, table, column, row } = source;
  const targets: RelationTarget[] = [];

  for (const fk of foreignKeys) {
    const idx = fk.columns.indexOf(column);
    if (idx < 0) continue;
    const refCol = fk.referencedColumns[idx];
    if (!refCol) continue;
    targets.push({
      kind: 'fk',
      connectionId,
      database,
      table: fk.referencedTable,
      column: refCol,
      label: `${fk.referencedTable}.${refCol}`,
    });
  }

  for (const vr of virtualRelations) {
    const f = vr.from;
    if (
      f.connectionId !== connectionId ||
      f.database !== database ||
      f.table !== table ||
      f.column !== column
    )
      continue;
    const elsewhere = vr.to.connectionId !== connectionId || vr.to.database !== database;
    targets.push({
      kind: 'virtual',
      ...vr.to,
      label:
        vr.label?.trim() ||
        `${elsewhere ? `${vr.to.database}.` : ''}${vr.to.table}.${vr.to.column}`,
    });
  }

  for (const pvr of polymorphicRelations) {
    if (
      pvr.connectionId !== connectionId ||
      pvr.database !== database ||
      pvr.table !== table ||
      pvr.valueColumn !== column
    )
      continue;
    const typeValue = row[pvr.typeColumn];
    if (typeValue === null || typeValue === undefined) continue;
    const mapping = pvr.mappings.find((m) => m.typeValue === String(typeValue));
    if (!mapping) continue;
    targets.push({
      kind: 'polymorphic',
      ...mapping.to,
      label: `${mapping.to.table}.${mapping.to.column} (${mapping.typeValue})`,
    });
  }

  // The same target reached two ways (e.g. a VR duplicating a real FK) is one choice.
  const seen = new Set<string>();
  return targets.filter((t) => {
    const key = `${t.connectionId}\u0000${t.database}\u0000${t.table}\u0000${t.column}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
