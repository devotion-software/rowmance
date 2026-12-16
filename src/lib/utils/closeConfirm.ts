/**
 * Settings-driven rules for asking before closing a tab with unsaved changes.
 * Query editors and table tabs (data, structure, DDL) each have their own
 * "don't ask again" setting.
 */
import type { AppSettings, PanelKind } from '$lib/types';

export type UnsavedCloseKind = 'query' | 'table';

type CloseConfirmSettings = Pick<
  AppSettings,
  'confirmCloseUnsavedQuery' | 'confirmCloseUnsavedTable'
>;

const SETTING_FOR_KIND = {
  query: 'confirmCloseUnsavedQuery',
  table: 'confirmCloseUnsavedTable',
} as const satisfies Record<UnsavedCloseKind, keyof CloseConfirmSettings>;

export function unsavedCloseKind(content: PanelKind): UnsavedCloseKind | null {
  if (content.kind === 'query_editor') return 'query';
  if (
    content.kind === 'table_browser' ||
    content.kind === 'table_structure' ||
    content.kind === 'ddl_viewer'
  )
    return 'table';
  return null;
}

/** Whether closing this (dirty) tab should ask first. */
export function closeConfirmEnabled(content: PanelKind, settings: CloseConfirmSettings): boolean {
  const kind = unsavedCloseKind(content);
  return kind ? settings[SETTING_FOR_KIND[kind]] : true;
}

/** The setting keys to turn off when the user ticks "Don't ask again" for these tabs. */
export function closeConfirmSettingKeys(contents: PanelKind[]): (keyof CloseConfirmSettings)[] {
  const keys = new Set<keyof CloseConfirmSettings>();
  for (const c of contents) {
    const kind = unsavedCloseKind(c);
    if (kind) keys.add(SETTING_FOR_KIND[kind]);
  }
  return [...keys];
}

/** Label for the dialog's checkbox, or undefined when the tabs have no such setting. */
export function dontAskAgainLabel(contents: PanelKind[]): string | undefined {
  const kinds = new Set(contents.map(unsavedCloseKind).filter((k) => k !== null));
  if (kinds.size === 0) return undefined;
  if (kinds.size > 1) return "Don't ask again for queries or tables";
  return kinds.has('query') ? "Don't ask again for queries" : "Don't ask again for tables";
}
