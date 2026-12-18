<!--
  AiAmendModal — ask the AI to change a query (the selection or the statement
  under the cursor) and replace it with the result.
-->
<script lang="ts">
  import Modal from '$lib/components/Modal.svelte';
  import AiQueryCheckWarning from '$lib/components/ai/AiQueryCheckWarning.svelte';
  import SqlHighlight from '$lib/components/ui/SqlHighlight.svelte';
  import Spinner from '$lib/components/ui/Spinner.svelte';
  import { amendQuery, type AiConfig } from '$lib/ai/service';
  import { effectiveAiContextLevel } from '$lib/ai/contextLevel';
  import { useSettings } from '$lib/stores/settings.svelte';
  import { useConnections } from '$lib/stores/connections.svelte';
  import { defaultDialectInfo } from '$lib/utils/dialect';
  import { errorMessage } from '$lib/utils/errors';

  interface Props {
    sql: string;
    /** "selection" or "query", for the wording. */
    target: 'selection' | 'query';
    connectionId: string;
    database: string;
    onreplace: (_sql: string) => void;
    onclose: () => void;
  }

  let { sql, target, connectionId, database, onreplace, onclose }: Props = $props();

  const settingsStore = useSettings();
  const connections = useConnections();

  const config = $derived<AiConfig>({
    provider: settingsStore.settings.aiProvider,
    model: settingsStore.settings.aiModel,
    apiKey: settingsStore.settings.aiApiKey,
    baseUrl: settingsStore.settings.aiBaseUrl,
    contextLevel: effectiveAiContextLevel(settingsStore.settings, connectionId),
    dataSampleRows: settingsStore.settings.aiDataSampleRows,
  });

  let instruction = $state('');
  let result = $state('');
  let loading = $state(false);
  let error = $state<string | null>(null);
  /** Ignore answers to a request that has since been replaced or cancelled. */
  let requestId = 0;

  async function run(): Promise<void> {
    if (!instruction.trim() || loading) return;
    const id = ++requestId;
    loading = true;
    error = null;
    result = '';
    try {
      const amended = await amendQuery(
        config,
        sql,
        instruction,
        connectionId,
        database,
        connections.getById(connectionId)?.dialectInfo ?? defaultDialectInfo,
      );
      if (id === requestId) result = amended;
    } catch (err) {
      if (id === requestId) error = errorMessage(err);
    } finally {
      if (id === requestId) loading = false;
    }
  }

  function close(): void {
    requestId++;
    onclose();
  }

  function focusOnMount(el: HTMLTextAreaElement): void {
    el.focus();
  }
</script>

<Modal label="Amend {target} with AI" onbackdropclick={close}>
  <div class="dialog">
    <header class="header">
      <span class="title">Amend {target === 'selection' ? 'Selection' : 'Query'} with AI</span>
    </header>

    <div class="body">
      <div class="section-label">Current {target}</div>
      <pre class="sql"><SqlHighlight {sql} /></pre>

      <div class="section-label">What should change?</div>
      <textarea
        class="prompt"
        bind:value={instruction}
        placeholder="e.g. only include active users, and order by newest first"
        rows="3"
        use:focusOnMount
        onkeydown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void run();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            close();
          }
        }}
      ></textarea>

      {#if error}<div class="error">{error}</div>{/if}

      {#if loading}
        <div class="loading"><Spinner size={12} label="Amending" /> Amending…</div>
      {:else if result}
        <div class="section-label">Amended {target}</div>
        <AiQueryCheckWarning />
        <pre class="sql sql--result"><SqlHighlight sql={result} /></pre>
      {/if}
    </div>

    <footer class="footer">
      <span class="hint">⌘↵ to amend · Esc to close</span>
      <div class="actions">
        <button class="btn" onclick={close}>Cancel</button>
        {#if result && !loading}
          <button class="btn" onclick={run}>Try again</button>
          <button class="btn btn--primary" onclick={() => onreplace(result)}
            >Replace {target}</button
          >
        {:else}
          <button class="btn btn--primary" onclick={run} disabled={loading || !instruction.trim()}
            >Amend</button
          >
        {/if}
      </div>
    </footer>
  </div>
</Modal>

<style>
  .dialog {
    display: flex;
    flex-direction: column;
    width: min(680px, calc(100vw - 48px));
    max-height: 85vh;
    background: var(--color-bg-overlay);
    border: 1px solid var(--color-border-strong);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-overlay);
    overflow: hidden;
  }

  .header {
    padding: var(--spacing-3) var(--spacing-4);
    border-bottom: 1px solid var(--color-border);
  }

  .title {
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-semibold);
    color: var(--color-text-primary);
  }

  .body {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-2);
    padding: var(--spacing-3) var(--spacing-4);
    overflow-y: auto;
    min-height: 0;
  }

  .section-label {
    font-size: var(--font-size-xs);
    font-weight: var(--font-weight-medium);
    color: var(--color-text-muted);
  }

  .sql {
    margin: 0;
    padding: var(--spacing-2) var(--spacing-3);
    max-height: 200px;
    overflow: auto;
    font-family: var(--font-family-mono);
    font-size: var(--font-size-xs);
    background: var(--color-bg-primary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    white-space: pre-wrap;
  }

  .sql--result {
    border-color: var(--color-accent);
  }

  .prompt {
    padding: var(--spacing-2);
    font-family: var(--font-family-ui);
    font-size: var(--font-size-sm);
    color: var(--color-text-primary);
    background: var(--color-bg-primary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    resize: vertical;
    outline: none;
  }

  .prompt:focus {
    border-color: var(--color-accent);
  }

  .error {
    font-size: var(--font-size-xs);
    color: var(--color-danger);
  }

  .loading {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }

  .footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--spacing-3);
    padding: var(--spacing-3) var(--spacing-4);
    border-top: 1px solid var(--color-border);
  }

  .hint {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }

  .actions {
    display: flex;
    gap: var(--spacing-2);
  }

  .btn {
    padding: var(--spacing-1) var(--spacing-3);
    font-size: var(--font-size-sm);
    font-family: var(--font-family-ui);
    color: var(--color-text-primary);
    background: transparent;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    cursor: pointer;
  }

  .btn:hover:not(:disabled) {
    background: var(--color-bg-hover);
  }

  .btn--primary {
    color: var(--color-accent-fg, #fff);
    background: var(--color-accent);
    border-color: var(--color-accent);
  }

  .btn--primary:hover:not(:disabled) {
    background: var(--color-accent);
    opacity: 0.9;
  }

  .btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
</style>
