<!--
  Reminder to review AI-generated SQL before running it. "Dismiss" hides it
  until the app restarts; "Don't show again" turns it off in settings
  (Settings › AI › Warn to Check AI Queries).
-->
<script module lang="ts">
  let dismissedThisSession = $state(false);
</script>

<script lang="ts">
  import { useSettings } from '$lib/stores/settings.svelte';
  import WarningIcon from '$lib/components/icons/WarningIcon.svelte';

  const settingsStore = useSettings();
</script>

{#if settingsStore.settings.aiWarnCheckQueries && !dismissedThisSession}
  <div class="ai-check-warning" role="note">
    <WarningIcon width={12} height={12} />
    <span class="ai-check-warning-text">
      AI can make mistakes. Check the query before running it, especially if it changes data.
    </span>
    <span class="ai-check-warning-actions">
      <button type="button" onclick={() => (dismissedThisSession = true)}>Dismiss</button>
      <button type="button" onclick={() => settingsStore.set('aiWarnCheckQueries', false)}
        >Don't show again</button
      >
    </span>
  </div>
{/if}

<style>
  .ai-check-warning {
    display: flex;
    align-items: flex-start;
    flex-wrap: wrap;
    gap: var(--spacing-1) var(--spacing-2);
    margin: var(--spacing-2) 0;
    padding: var(--spacing-2) var(--spacing-3);
    background: var(--color-warning-subtle, rgba(234, 179, 8, 0.1));
    border: 1px solid var(--color-warning, rgba(234, 179, 8, 0.4));
    border-radius: var(--radius-sm);
    font-size: var(--font-size-xs);
    color: var(--color-text-secondary);
    line-height: 1.4;
  }

  .ai-check-warning :global(svg) {
    flex-shrink: 0;
    margin-top: 2px;
    color: var(--color-warning, rgb(234, 179, 8));
  }

  .ai-check-warning-text {
    flex: 1 1 200px;
  }

  .ai-check-warning-actions {
    display: flex;
    gap: var(--spacing-3);
    margin-left: auto;
  }

  .ai-check-warning-actions button {
    padding: 0;
    background: none;
    border: none;
    font: inherit;
    color: var(--color-text-muted);
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
  }

  .ai-check-warning-actions button:hover {
    color: var(--color-text-primary);
  }
</style>
