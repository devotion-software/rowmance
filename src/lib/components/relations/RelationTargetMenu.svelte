<script lang="ts">
  import ContextMenu from '$lib/components/ui/ContextMenu.svelte';
  import CtxItem from '$lib/components/ui/CtxItem.svelte';
  import { useRelationPicker } from '$lib/stores/relationPicker.svelte';
  import { useConnections } from '$lib/stores/connections.svelte';

  const picker = useRelationPicker();
  const connections = useConnections();

  const KIND_LABEL = { fk: 'Foreign key', virtual: 'Virtual', polymorphic: 'Polymorphic' };
</script>

{#if picker.state}
  {@const s = picker.state}
  <ContextMenu x={s.x} y={s.y} open={true} onclose={() => picker.choose(null)} minWidth={220}>
    <div class="relation-menu-title">Follow relation to…</div>
    {#each s.targets as target (`${target.connectionId}:${target.database}:${target.table}:${target.column}`)}
      <CtxItem onclick={() => picker.choose(target)}>
        <span class="relation-menu-item">
          <span class="relation-menu-label">{target.label}</span>
          <span class="relation-menu-kind"
            >{KIND_LABEL[target.kind]}{#if target.kind !== 'fk'}
              · {connections.getById(target.connectionId)?.name ?? ''}{/if}</span
          >
        </span>
      </CtxItem>
    {/each}
  </ContextMenu>
{/if}

<style>
  .relation-menu-title {
    padding: var(--spacing-1) var(--spacing-3);
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }

  .relation-menu-item {
    display: flex;
    justify-content: space-between;
    gap: var(--spacing-3);
  }

  .relation-menu-label {
    font-family: var(--font-family-mono);
  }

  .relation-menu-kind {
    color: var(--color-text-muted);
    font-size: var(--font-size-xs);
  }
</style>
