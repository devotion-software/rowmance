/**
 * The AI context level for a connection: its per-connection override from
 * Settings › AI, or the global "Context Level" setting.
 */
import type { AiContextLevel, AppSettings } from '$lib/types';

export function effectiveAiContextLevel(
  settings: Pick<AppSettings, 'aiContextLevel' | 'aiContextLevelOverrides'>,
  connectionId: string | null | undefined,
): AiContextLevel {
  if (connectionId) {
    const override = settings.aiContextLevelOverrides?.[connectionId];
    if (override) return override;
  }
  return settings.aiContextLevel;
}
