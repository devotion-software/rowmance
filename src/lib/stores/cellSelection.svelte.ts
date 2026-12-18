import type { ColumnMeta } from '$lib/types';

type CellValue = string | number | boolean | null;

/** Lets a panel edit the selected row through the grid that shows it. */
export interface CellSelectionEditor {
  canEdit(): boolean;
  /** The unsaved value of a column, or undefined if it hasn't been changed. */
  pending(columnName: string): CellValue | undefined;
  /** Stages a change; false if it couldn't be applied. */
  set(columnName: string, value: CellValue): boolean;
}

export interface CellSelection {
  connectionId: string;
  database: string;
  table: string;
  columnName?: string;
  cellValue?: CellValue;
  row: CellValue[];
  columns: ColumnMeta[];
  editor?: CellSelectionEditor;
}

let current = $state<CellSelection | null>(null);

export function useCellSelection() {
  return {
    get current() {
      return current;
    },
    set(s: CellSelection | null) {
      current = s;
    },
  };
}
