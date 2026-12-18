<!--
  SavedChartsList — the user's saved charts, under the chart sidebar.
  Clicking one opens it in a tab with the latest data.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import { useSavedCharts, type SavedChart } from '$lib/stores/savedCharts.svelte';
  import { useConnections } from '$lib/stores/connections.svelte';
  import { useToast } from '$lib/stores/toast.svelte';
  import { openSavedChart } from '$lib/charts/openChart';
  import { errorMessage } from '$lib/utils/errors';
  import ConfirmDialog from '$lib/components/ui/ConfirmDialog.svelte';
  import CloseIcon from '$lib/components/icons/CloseIcon.svelte';
  import ChevronIcon from '$lib/components/icons/ChevronIcon.svelte';

  const savedStore = useSavedCharts();
  const connections = useConnections();
  const toast = useToast();

  let expanded = $state(true);
  let confirmDelete = $state<SavedChart | null>(null);

  onMount(() => {
    savedStore.load().catch((err) => toast.addToast(errorMessage(err), 'error', 4000));
  });

  async function remove(chart: SavedChart) {
    confirmDelete = null;
    try {
      await savedStore.remove(chart.id);
    } catch (err) {
      toast.addToast(`Couldn't delete the chart: ${errorMessage(err)}`, 'error', 4000);
    }
  }
</script>

<section class="saved-charts" aria-label="Saved charts">
  <button class="header" aria-expanded={expanded} onclick={() => (expanded = !expanded)}>
    <span class="chevron" class:open={expanded}><ChevronIcon width={10} height={10} /></span>
    Saved Charts
    {#if savedStore.charts.length > 0}<span class="count">{savedStore.charts.length}</span>{/if}
  </button>
  {#if expanded}
    {#if savedStore.loaded && savedStore.charts.length === 0}
      <p class="empty">Save a chart with the save button above to open it again later.</p>
    {:else}
      <ul class="list">
        {#each savedStore.charts as chart (chart.id)}
          <li class="row">
            <button
              class="open"
              title="Open “{chart.name}” with the latest data"
              onclick={() => openSavedChart(chart)}
            >
              <span class="name">{chart.name}</span>
              <span class="conn">{connections.getById(chart.connectionId)?.name ?? ''}</span>
            </button>
            <button
              class="delete"
              title="Delete saved chart"
              aria-label="Delete saved chart {chart.name}"
              onclick={() => (confirmDelete = chart)}
            >
              <CloseIcon width={10} height={10} />
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</section>

{#if confirmDelete}
  {@const chart = confirmDelete}
  <ConfirmDialog
    title="Delete saved chart"
    message="Delete “{chart.name}”? This can’t be undone."
    confirmText="Delete"
    danger
    onconfirm={() => remove(chart)}
    oncancel={() => (confirmDelete = null)}
  />
{/if}

<style>
  .saved-charts {
    flex-shrink: 0;
    max-height: 40%;
    display: flex;
    flex-direction: column;
    border-top: 1px solid var(--color-border);
  }

  .header {
    display: flex;
    align-items: center;
    gap: var(--spacing-1);
    padding: var(--spacing-2) var(--spacing-3);
    font-size: var(--font-size-xs);
    font-weight: var(--font-weight-semibold);
    color: var(--color-text-secondary);
    background: none;
    border: none;
    cursor: pointer;
    text-align: left;
  }

  .chevron {
    display: inline-flex;
    transform: rotate(-90deg);
    transition: transform 0.1s;
  }

  .chevron.open {
    transform: rotate(0deg);
  }

  .count {
    margin-left: auto;
    font-weight: normal;
    color: var(--color-text-muted);
  }

  .empty {
    margin: 0;
    padding: 0 var(--spacing-3) var(--spacing-2);
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }

  .list {
    list-style: none;
    margin: 0;
    padding: 0 0 var(--spacing-2);
    overflow-y: auto;
    min-height: 0;
  }

  .row {
    display: flex;
    align-items: center;
  }

  .row:hover {
    background: var(--color-bg-hover);
  }

  .open {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: baseline;
    gap: var(--spacing-2);
    padding: 3px var(--spacing-3);
    background: none;
    border: none;
    cursor: pointer;
    text-align: left;
  }

  .name {
    font-size: var(--font-size-xs);
    color: var(--color-text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .conn {
    font-size: 10px;
    color: var(--color-text-muted);
    white-space: nowrap;
  }

  .delete {
    display: inline-flex;
    padding: 4px var(--spacing-2);
    color: var(--color-text-muted);
    background: none;
    border: none;
    cursor: pointer;
    opacity: 0;
  }

  .row:hover .delete,
  .delete:focus-visible {
    opacity: 1;
  }

  .delete:hover {
    color: var(--color-danger);
  }
</style>
