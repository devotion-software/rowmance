<!--
  GoToColumnModal — type to search the table's columns, then jump to one.
  Opened via the TABLE_GO_TO_COLUMN shortcut. Hidden columns are listed too;
  picking one shows it again before jumping.
-->
<script lang="ts">
  import { onMount, tick } from 'svelte';
  import Modal from '$lib/components/Modal.svelte';
  import SearchIcon from '$lib/components/icons/SearchIcon.svelte';
  import { matchColumns } from '$lib/utils/columnSearch';

  interface ColumnOption {
    name: string;
    dataType: string;
    hidden: boolean;
  }

  interface Props {
    columns: ColumnOption[];
    onclose: () => void;
    onapply: (_columnName: string) => void;
  }

  const { columns, onclose, onapply }: Props = $props();

  let query = $state('');
  let activeIndex = $state(0);
  let inputEl = $state<HTMLInputElement | null>(null);
  let listEl = $state<HTMLUListElement | null>(null);

  const matches = $derived(matchColumns(columns, query));

  $effect(() => {
    // Reset the highlight whenever the result list changes.
    void matches;
    activeIndex = 0;
  });

  onMount(() => {
    inputEl?.focus();
  });

  async function moveActive(delta: number): Promise<void> {
    if (matches.length === 0) return;
    activeIndex = (activeIndex + delta + matches.length) % matches.length;
    await tick();
    listEl
      ?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }

  function choose(index: number): void {
    const col = matches[index];
    if (col) onapply(col.name);
  }

  function handleKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      onclose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      void moveActive(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      void moveActive(-1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(activeIndex);
    }
  }
</script>

<Modal zindex={300} label="Go to Column" onbackdropclick={onclose}>
  <div class="modal">
    <div class="search-row">
      <SearchIcon width={13} height={13} class="search-icon" />
      <input
        class="search-input"
        type="text"
        placeholder="Go to column…"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        role="combobox"
        aria-expanded="true"
        aria-controls="go-to-column-list"
        aria-activedescendant={matches.length > 0 ? `go-to-column-${activeIndex}` : undefined}
        bind:value={query}
        bind:this={inputEl}
        onkeydown={handleKeydown}
      />
    </div>
    {#if matches.length === 0}
      <p class="empty">No columns match "{query}"</p>
    {:else}
      <ul class="results" id="go-to-column-list" role="listbox" bind:this={listEl}>
        {#each matches as col, i (col.name)}
          <li
            id="go-to-column-{i}"
            role="option"
            aria-selected={i === activeIndex}
            class="result"
            class:result--active={i === activeIndex}
            data-index={i}
            onmousemove={() => (activeIndex = i)}
            onmousedown={(e) => {
              e.preventDefault();
              choose(i);
            }}
          >
            <span class="col-name">{col.name}</span>
            {#if col.hidden}
              <span class="col-hidden">hidden</span>
            {/if}
            <span class="col-type">{col.dataType}</span>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</Modal>

<style>
  .modal {
    background: var(--color-bg-overlay);
    -webkit-backdrop-filter: var(--glass-blur);
    backdrop-filter: var(--glass-blur);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-overlay);
    width: 420px;
    max-width: calc(100vw - var(--spacing-8));
    max-height: min(480px, calc(100vh - var(--spacing-8)));
    overflow: clip;
    display: flex;
    flex-direction: column;
  }

  .search-row {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    padding: var(--spacing-3) var(--spacing-4);
    border-bottom: 1px solid var(--color-border);
    color: var(--color-text-muted);
    flex-shrink: 0;
  }

  .search-input {
    flex: 1;
    border: none;
    background: transparent;
    color: var(--color-text-primary);
    font-size: var(--font-size-md);
    font-family: var(--font-family-ui);
    outline: none;
  }

  .results {
    list-style: none;
    margin: 0;
    padding: var(--spacing-1);
    overflow-y: auto;
  }

  .result {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    padding: var(--spacing-2) var(--spacing-3);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-sm);
    color: var(--color-text-primary);
    cursor: pointer;
  }

  .result--active {
    background: var(--color-bg-hover);
  }

  .col-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-family-mono);
  }

  .col-hidden {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
    font-style: italic;
  }

  .col-type {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
    font-family: var(--font-family-mono);
  }

  .empty {
    padding: var(--spacing-4);
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
  }
</style>
