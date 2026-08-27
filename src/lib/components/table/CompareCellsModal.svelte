<!--
  CompareCellsModal — compare 2+ selected table cells: side by side or diffed
  against a baseline, with JSON-aware structural vs. value diffing.
-->
<script lang="ts">
  import Modal from '$lib/components/Modal.svelte';
  import Select from '$lib/components/ui/Select.svelte';
  import { looksLikeJson, diffJson, type JsonDiffNode } from '$lib/utils/jsonDiff';
  import { diffText } from '$lib/utils/textDiff';

  type CellValue = string | number | boolean | null;

  interface CompareCell {
    label: string;
    colName: string;
    dataType: string;
    value: CellValue;
  }

  interface Props {
    cells: CompareCell[];
    onClose: () => void;
  }

  let { cells, onClose }: Props = $props();

  const COMPARE_MODE_KEY = 'compareCellsModal.mode';
  const FORMAT_JSON_KEY = 'compareCellsModal.formatJson';

  function loadLastMode(): 'side-by-side' | 'diff' {
    return localStorage.getItem(COMPARE_MODE_KEY) === 'diff' ? 'diff' : 'side-by-side';
  }

  let mode = $state<'side-by-side' | 'diff'>(loadLastMode());
  let formatJson = $state(localStorage.getItem(FORMAT_JSON_KEY) === 'true');
  let baselineIndex = $state(0);

  $effect(() => {
    localStorage.setItem(COMPARE_MODE_KEY, mode);
  });

  $effect(() => {
    localStorage.setItem(FORMAT_JSON_KEY, String(formatJson));
  });

  function rawText(v: CellValue): string {
    return v === null ? '' : String(v);
  }

  function isJsonType(dataType: string): boolean {
    const t = dataType.toLowerCase();
    return t === 'json' || t === 'jsonb';
  }

  function cellIsJsonish(cell: CompareCell): boolean {
    return cell.value !== null && (isJsonType(cell.dataType) || looksLikeJson(rawText(cell.value)));
  }

  const anyJsonish = $derived(cells.some((c) => cellIsJsonish(c)));

  function cellsEqual(a: CompareCell, b: CompareCell): boolean {
    return rawText(a.value) === rawText(b.value);
  }

  const allIdentical = $derived(cells.every((c) => cellsEqual(c, cells[0])));

  function displayText(cell: CompareCell): string {
    const raw = rawText(cell.value);
    if (!formatJson || !cellIsJsonish(cell)) return raw;
    try {
      return JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
      return raw;
    }
  }

  function handleKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  }

  interface DiffEntry {
    cell: CompareCell;
    kind: 'json' | 'text';
    jsonDiff?: JsonDiffNode;
    textParts?: ReturnType<typeof diffText>;
  }

  const baselineOptions = $derived(
    cells.map((cell, i) => ({ value: String(i), label: cell.label })),
  );

  const diffEntries = $derived.by<DiffEntry[]>(() => {
    const baseline = cells[baselineIndex];
    if (!baseline) return [];
    return cells
      .map((cell, i) => ({ cell, i }))
      .filter(({ i }) => i !== baselineIndex)
      .map(({ cell }) => {
        const bothJson = cellIsJsonish(baseline) && cellIsJsonish(cell);
        if (bothJson) {
          try {
            const a = JSON.parse(rawText(baseline.value));
            const b = JSON.parse(rawText(cell.value));
            return { cell, kind: 'json' as const, jsonDiff: diffJson(a, b) };
          } catch {
            // fall through to text diff
          }
        }
        return { cell, kind: 'text' as const, textParts: diffText(rawText(baseline.value), rawText(cell.value)) };
      });
  });

  function sideBySideParts(cell: CompareCell): ReturnType<typeof diffText> {
    const baseline = cells[baselineIndex];
    if (!baseline || cell === baseline) return [];
    return diffText(displayText(baseline), displayText(cell));
  }
</script>

{#snippet jsonNode(node: JsonDiffNode, keyLabel: string | null)}
  <div class="json-node json-node-{node.kind}">
    <div class="json-node-line">
      {#if keyLabel !== null}
        <span
          class="json-node-key"
          class:added={node.kind === 'key-added'}
          class:removed={node.kind === 'key-removed'}>{keyLabel}:</span
        >
      {/if}
      {#if node.kind === 'unchanged'}
        <span class="json-node-value">{JSON.stringify(node.oldValue)}</span>
      {:else if node.kind === 'value-changed' && !node.children}
        <span class="json-node-value removed">{JSON.stringify(node.oldValue)}</span>
        <span class="json-node-arrow">→</span>
        <span class="json-node-value added">{JSON.stringify(node.newValue)}</span>
      {:else if node.kind === 'key-added'}
        <span class="json-node-badge">added</span>
        <span class="json-node-value added">{JSON.stringify(node.newValue)}</span>
      {:else if node.kind === 'key-removed'}
        <span class="json-node-badge">removed</span>
        <span class="json-node-value removed">{JSON.stringify(node.oldValue)}</span>
      {:else if node.kind === 'key-reordered'}
        <span class="json-node-badge">reordered</span>
        <span class="json-node-value">{JSON.stringify(node.newValue)}</span>
      {:else if node.children}
        <span class="json-node-badge">changed</span>
      {/if}
    </div>
    {#if node.children && node.children.length > 0}
      <div class="json-node-children">
        {#each node.children as child (child.key)}
          {@render jsonNode(child, child.key)}
        {/each}
      </div>
    {/if}
  </div>
{/snippet}

<Modal zindex={500} label="Compare selected cells" onbackdropclick={onClose}>
  <div class="modal-dialog" role="presentation" onkeydown={handleKeydown}>
    <header class="modal-header">
      <span class="modal-title">Compare {cells.length} cells</span>
      <div class="mode-tabs">
        <button
          class="mode-tab"
          class:active={mode === 'side-by-side'}
          onclick={() => (mode = 'side-by-side')}
        >
          Side by side
        </button>
        <button class="mode-tab" class:active={mode === 'diff'} onclick={() => (mode = 'diff')}>
          Diff
        </button>
      </div>
      <div class="header-spacer"></div>
      {#if anyJsonish}
        <button class="format-json-btn" class:active={formatJson} onclick={() => (formatJson = !formatJson)}>
          Format JSON
        </button>
      {/if}
    </header>

    {#if allIdentical}
      <div class="identical-banner">All {cells.length} selected cells are identical</div>
    {/if}

    {#if cells.length > 1}
      <div class="baseline-picker">
        <span class="baseline-label">Baseline:</span>
        <Select
          value={String(baselineIndex)}
          options={baselineOptions}
          size="xs"
          mono
          onchange={(v) => (baselineIndex = Number(v))}
        />
      </div>
    {/if}

    <div class="modal-body">
      {#if mode === 'side-by-side'}
        <div class="side-by-side">
          {#each cells as cell, i (i)}
            <div class="cell-panel">
              <div class="cell-panel-header">
                {cell.label}
                {#if i === baselineIndex}
                  <span class="baseline-badge">Baseline</span>
                {:else if cellsEqual(cell, cells[baselineIndex])}
                  <span class="identical-badge">Identical</span>
                {/if}
              </div>
              {#if cell.value === null}
                <div class="null-display">NULL</div>
              {:else if i === baselineIndex}
                <pre class="cell-pre">{displayText(cell)}</pre>
              {:else}
                <pre class="cell-pre">{#each sideBySideParts(cell) as part, pi (pi)}<span
                      class="diff-part"
                      class:added={part.added}
                      class:removed={part.removed}>{part.value}</span
                    >{/each}</pre>
              {/if}
            </div>
          {/each}
        </div>
      {:else}
        <div class="diff-view">
          {#each diffEntries as entry (entry.cell.label)}
            <div class="diff-entry">
              <div class="diff-entry-header">
                {entry.cell.label}
                {#if cellsEqual(entry.cell, cells[baselineIndex])}
                  <span class="identical-badge">Identical</span>
                {/if}
              </div>
              {#if !cellsEqual(entry.cell, cells[baselineIndex])}
                {#if entry.kind === 'json' && entry.jsonDiff}
                  <div class="json-diff">
                    {@render jsonNode(entry.jsonDiff, null)}
                  </div>
                {:else if entry.textParts}
                  <pre class="cell-pre text-diff">{#each entry.textParts as part, pi (pi)}<span
                        class="diff-part"
                        class:added={part.added}
                        class:removed={part.removed}>{part.value}</span
                      >{/each}</pre>
                {/if}
              {/if}
            </div>
          {/each}
        </div>
      {/if}
    </div>

    <footer class="modal-footer">
      <span class="modal-hint">Escape to close</span>
      <button class="modal-btn btn-close" onclick={onClose}>Close</button>
    </footer>
  </div>
</Modal>

<style>
  .modal-dialog {
    background: var(--color-bg-overlay);
    border: 1px solid var(--color-border-strong);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-overlay);
    width: min(1000px, calc(100vw - 48px));
    max-height: 90vh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .modal-header {
    display: flex;
    align-items: center;
    gap: var(--spacing-3);
    padding: var(--spacing-3) var(--spacing-4);
    border-bottom: 1px solid var(--color-border);
    flex-shrink: 0;
  }

  .modal-title {
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-semibold);
    color: var(--color-text-primary);
  }

  .mode-tabs {
    display: flex;
    gap: var(--spacing-1);
  }

  .mode-tab {
    padding: var(--spacing-1) var(--spacing-3);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-xs);
    font-family: var(--font-family-ui);
    cursor: pointer;
    border: 1px solid var(--color-border);
    background: transparent;
    color: var(--color-text-secondary);
  }

  .mode-tab:hover {
    background: var(--color-bg-hover);
  }

  .mode-tab.active {
    background: var(--color-accent-subtle);
    border-color: var(--color-accent);
    color: var(--color-accent);
  }

  .header-spacer {
    flex: 1;
  }

  .format-json-btn {
    padding: var(--spacing-1) var(--spacing-3);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-xs);
    font-family: var(--font-family-mono);
    cursor: pointer;
    border: 1px solid var(--color-border);
    background: transparent;
    color: var(--color-text-primary);
  }

  .format-json-btn:hover {
    background: var(--color-bg-hover);
  }

  .format-json-btn.active {
    background: var(--color-accent-subtle);
    border-color: var(--color-accent);
    color: var(--color-accent);
  }

  .baseline-picker {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    padding: var(--spacing-2) var(--spacing-4);
    border-bottom: 1px solid var(--color-border);
    flex-shrink: 0;
  }

  .baseline-label {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }

  .identical-banner {
    padding: var(--spacing-2) var(--spacing-4);
    font-size: var(--font-size-xs);
    font-weight: var(--font-weight-semibold);
    color: var(--color-success);
    background: var(--color-success-subtle);
    border-bottom: 1px solid var(--color-border);
    flex-shrink: 0;
  }

  .modal-body {
    padding: var(--spacing-3) var(--spacing-4);
    overflow: auto;
    min-height: 0;
    flex: 1;
  }

  .side-by-side {
    display: flex;
    gap: var(--spacing-3);
    overflow-x: auto;
    min-height: 0;
  }

  .cell-panel {
    flex: 1 0 260px;
    min-width: 260px;
    display: flex;
    flex-direction: column;
  }

  .cell-panel-header {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    font-size: var(--font-size-xs);
    font-family: var(--font-family-mono);
    color: var(--color-text-muted);
    margin-bottom: var(--spacing-1);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .baseline-badge,
  .identical-badge {
    font-size: var(--font-size-xs);
    text-transform: uppercase;
    letter-spacing: 0.03em;
    padding: 0 var(--spacing-1);
    border-radius: var(--radius-sm);
    flex-shrink: 0;
  }

  .baseline-badge {
    color: var(--color-accent);
    background: var(--color-accent-subtle);
  }

  .identical-badge {
    color: var(--color-success);
    background: var(--color-success-subtle);
  }

  .null-display {
    min-height: 64px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-family: var(--font-family-mono);
    font-size: var(--font-size-sm);
    color: var(--color-null);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    background: var(--color-bg-primary);
  }

  .cell-pre {
    margin: 0;
    padding: var(--spacing-2) var(--spacing-3);
    background: var(--color-bg-primary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    font-family: var(--font-family-mono);
    font-size: var(--font-size-sm);
    color: var(--color-text-primary);
    line-height: 1.5;
    white-space: pre-wrap;
    word-break: break-all;
    -webkit-user-select: text;
    user-select: text;
  }

  .diff-view {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-4);
  }

  .diff-entry-header {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    font-size: var(--font-size-xs);
    font-family: var(--font-family-mono);
    color: var(--color-text-muted);
    margin-bottom: var(--spacing-1);
  }

  .diff-part.added {
    background: var(--color-success-subtle);
    color: var(--color-success);
  }

  .diff-part.removed {
    background: var(--color-danger-subtle);
    color: var(--color-danger);
    text-decoration: line-through;
  }

  .json-diff {
    padding: var(--spacing-2) var(--spacing-3);
    background: var(--color-bg-primary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    font-family: var(--font-family-mono);
    font-size: var(--font-size-sm);
    -webkit-user-select: text;
    user-select: text;
  }

  .json-node-children {
    padding-left: var(--spacing-4);
    border-left: 1px solid var(--color-border);
    margin-left: var(--spacing-1);
  }

  .json-node-line {
    display: flex;
    align-items: baseline;
    gap: var(--spacing-2);
    flex-wrap: wrap;
    padding: 1px 0;
  }

  .json-node-key {
    color: var(--color-text-secondary);
  }

  .json-node-key.added {
    color: var(--color-success);
  }

  .json-node-key.removed {
    color: var(--color-danger);
    text-decoration: line-through;
  }

  .json-node-value {
    color: var(--color-text-primary);
    word-break: break-all;
  }

  .json-node-value.added {
    color: var(--color-success);
  }

  .json-node-value.removed {
    color: var(--color-danger);
    text-decoration: line-through;
  }

  .json-node-arrow {
    color: var(--color-text-muted);
  }

  .json-node-badge {
    font-size: var(--font-size-xs);
    text-transform: uppercase;
    letter-spacing: 0.03em;
    padding: 0 var(--spacing-1);
    border-radius: var(--radius-sm);
    color: var(--color-text-muted);
  }

  .json-node-value-changed > .json-node-line .json-node-badge {
    color: var(--color-warning);
    background: var(--color-warning-subtle);
  }

  .json-node-key-added > .json-node-line .json-node-badge {
    color: var(--color-success);
    background: var(--color-success-subtle);
  }

  .json-node-key-removed > .json-node-line .json-node-badge {
    color: var(--color-danger);
    background: var(--color-danger-subtle);
  }

  .json-node-key-reordered > .json-node-line .json-node-badge {
    color: var(--color-accent);
    background: var(--color-accent-subtle);
  }

  .json-node-unchanged {
    opacity: 0.55;
  }

  .modal-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--spacing-3);
    padding: var(--spacing-3) var(--spacing-4);
    border-top: 1px solid var(--color-border);
    flex-shrink: 0;
  }

  .modal-hint {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }

  .modal-btn {
    padding: var(--spacing-1) var(--spacing-3);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-sm);
    font-family: var(--font-family-ui);
    cursor: pointer;
    border: 1px solid var(--color-border);
    background: transparent;
    color: var(--color-text-primary);
  }

  .btn-close:hover {
    background: var(--color-bg-hover);
  }
</style>
