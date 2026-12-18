import type { PanelKind } from '$lib/types';
import { useAiChat } from '$lib/stores/aiChat.svelte';
import { useSavedCharts } from '$lib/stores/savedCharts.svelte';

export function panelLabel(
  content: PanelKind,
  dashboardsById: Map<string, { name: string }>,
  qualifyTable = false,
): string {
  switch (content.kind) {
    case 'query_editor':
      return content.savedQueryName ?? 'Query';
    case 'table_browser':
      return qualifyTable ? `${content.database}.${content.table}` : content.table;
    case 'table_structure':
      return qualifyTable ? `${content.database}.${content.table}` : content.table;
    case 'ddl_viewer':
      return content.objectName;
    case 'erd':
      return 'ERD';
    case 'explain':
      return 'Explain';
    case 'settings':
      return 'Settings';
    case 'user_manager':
      return 'Users';
    case 'server_admin':
      return 'Server';
    case 'speed_analysis':
      return 'Speed Analysis';
    case 'release_notes':
      return `What's New in ${content.version}`;
    case 'releases':
      return 'Releases';
    case 'oracle_client_help':
      return 'Install Oracle Client';
    case 'connections':
      return 'Connections';
    case 'dashboard':
      return dashboardsById.get(content.dashboardId)?.name ?? 'Dashboard';
    case 'ai_chat':
      return useAiChat().getById(content.conversationId)?.title ?? 'AI Chat';
    case 'chart':
      if (content.savedChartId) {
        const saved = useSavedCharts().getById(content.savedChartId);
        if (saved) return saved.name;
      }
      return content.initialConfig?.title ? `${content.initialConfig.title} Chart` : 'Chart';
    case 'empty':
      return 'Empty';
  }
}

/**
 * Table names open from more than one place (another database/schema, or another connection)
 * — these tabs should be qualified with their database/schema name in the UI to disambiguate
 * them. Several tabs of the same table (copies) don't count, since qualifying them wouldn't
 * tell them apart.
 */
export function ambiguousTableKeys(items: { content: PanelKind }[]): Set<string> {
  const locations = new Map<string, Set<string>>();
  for (const { content } of items) {
    if (content.kind !== 'table_browser' && content.kind !== 'table_structure') continue;
    const key = content.table;
    const location = `${content.connectionId}:${content.instanceDb ?? ''}:${content.database}`;
    if (!locations.has(key)) locations.set(key, new Set());
    locations.get(key)!.add(location);
  }
  const result = new Set<string>();
  for (const [key, locs] of locations) {
    if (locs.size > 1) result.add(key);
  }
  return result;
}

export function isTableAmbiguous(content: PanelKind, keys: Set<string>): boolean {
  if (content.kind !== 'table_browser' && content.kind !== 'table_structure') return false;
  return keys.has(content.table);
}
