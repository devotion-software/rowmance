/**
 * Copying a connection's virtual relations (normal and polymorphic) onto
 * another connection, e.g. from staging to production.
 *
 * Every reference to the source connection is moved to the target, with its
 * database renamed through `dbMap` (missing entries keep their name).
 * References to any other connection (cross-connection relations) are kept.
 */
import type { ColumnRef, PolymorphicVirtualRelation, VirtualRelation } from '$lib/types';

export type DatabaseMap = Record<string, string>;

export interface PolymorphicCopy {
  label?: string;
  connectionId: string;
  database: string;
  table: string;
  typeColumn: string;
  valueColumn: string;
  mappings: { typeValue: string; to: ColumnRef }[];
}

/** Relations that have the source connection on either side. */
export function relationsForConnection(
  connectionId: string,
  relations: VirtualRelation[],
  polymorphic: PolymorphicVirtualRelation[],
): { relations: VirtualRelation[]; polymorphic: PolymorphicVirtualRelation[] } {
  return {
    relations: relations.filter(
      (r) => r.from.connectionId === connectionId || r.to.connectionId === connectionId,
    ),
    polymorphic: polymorphic.filter((p) => p.connectionId === connectionId),
  };
}

/** The source connection's databases the given relations use, sorted. */
export function databasesUsed(
  connectionId: string,
  relations: VirtualRelation[],
  polymorphic: PolymorphicVirtualRelation[],
): string[] {
  const dbs = new Set<string>();
  for (const r of relations) {
    for (const ref of [r.from, r.to]) if (ref.connectionId === connectionId) dbs.add(ref.database);
  }
  for (const p of polymorphic) {
    dbs.add(p.database);
    for (const m of p.mappings) if (m.to.connectionId === connectionId) dbs.add(m.to.database);
  }
  return [...dbs].sort();
}

function moveRef(ref: ColumnRef, from: string, to: string, dbMap: DatabaseMap): ColumnRef {
  if (ref.connectionId !== from) return { ...ref };
  return { ...ref, connectionId: to, database: dbMap[ref.database] || ref.database };
}

export function copyRelation(
  r: VirtualRelation,
  from: string,
  to: string,
  dbMap: DatabaseMap,
): { from: ColumnRef; to: ColumnRef; label?: string } {
  return {
    from: moveRef(r.from, from, to, dbMap),
    to: moveRef(r.to, from, to, dbMap),
    label: r.label,
  };
}

export function copyPolymorphic(
  p: PolymorphicVirtualRelation,
  from: string,
  to: string,
  dbMap: DatabaseMap,
): PolymorphicCopy {
  return {
    label: p.label,
    connectionId: to,
    database: dbMap[p.database] || p.database,
    table: p.table,
    typeColumn: p.typeColumn,
    valueColumn: p.valueColumn,
    mappings: p.mappings.map((m) => ({
      typeValue: m.typeValue,
      to: moveRef(m.to, from, to, dbMap),
    })),
  };
}

const sameRef = (a: ColumnRef, b: ColumnRef) =>
  a.connectionId === b.connectionId &&
  a.database === b.database &&
  a.table === b.table &&
  a.column === b.column;

/** Whether an equivalent relation already exists. */
export function relationExists(
  copy: { from: ColumnRef; to: ColumnRef },
  existing: VirtualRelation[],
): boolean {
  return existing.some((r) => sameRef(r.from, copy.from) && sameRef(r.to, copy.to));
}

/** Whether the target already has a polymorphic relation on the same type/value columns. */
export function polymorphicExists(
  copy: PolymorphicCopy,
  existing: PolymorphicVirtualRelation[],
): boolean {
  return existing.some(
    (p) =>
      p.connectionId === copy.connectionId &&
      p.database === copy.database &&
      p.table === copy.table &&
      p.typeColumn === copy.typeColumn &&
      p.valueColumn === copy.valueColumn,
  );
}
