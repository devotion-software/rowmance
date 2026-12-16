import { describe, it, expect } from 'vitest';
import {
  closeConfirmEnabled,
  closeConfirmSettingKeys,
  dontAskAgainLabel,
  unsavedCloseKind,
} from './closeConfirm';
import type { PanelKind } from '$lib/types';

const query = { kind: 'query_editor', connectionId: 'c' } as PanelKind;
const table = { kind: 'table_browser', connectionId: 'c', database: 'd', table: 't' } as PanelKind;
const structure = {
  kind: 'table_structure',
  connectionId: 'c',
  database: 'd',
  table: 't',
} as PanelKind;

describe('closeConfirm', () => {
  it('groups query editors and table tabs', () => {
    expect(unsavedCloseKind(query)).toBe('query');
    expect(unsavedCloseKind(table)).toBe('table');
    expect(unsavedCloseKind(structure)).toBe('table');
  });

  it('follows the setting for each kind', () => {
    const settings = { confirmCloseUnsavedQuery: false, confirmCloseUnsavedTable: true };
    expect(closeConfirmEnabled(query, settings)).toBe(false);
    expect(closeConfirmEnabled(table, settings)).toBe(true);
  });

  it('turns off only the settings for the tabs involved', () => {
    expect(closeConfirmSettingKeys([query, query])).toEqual(['confirmCloseUnsavedQuery']);
    expect(closeConfirmSettingKeys([table, query]).sort()).toEqual([
      'confirmCloseUnsavedQuery',
      'confirmCloseUnsavedTable',
    ]);
  });

  it('labels the checkbox for the tabs involved', () => {
    expect(dontAskAgainLabel([query])).toBe("Don't ask again for queries");
    expect(dontAskAgainLabel([structure])).toBe("Don't ask again for tables");
    expect(dontAskAgainLabel([query, table])).toBe("Don't ask again for queries or tables");
  });
});
