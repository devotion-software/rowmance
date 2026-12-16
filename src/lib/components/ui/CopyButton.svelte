<!-- CopyButton — small icon button that copies `text` to the clipboard. -->
<!-- Position it inside a `position: relative` container; it anchors itself top-right. -->
<!-- With `inline`, it sits in normal flow instead and can show a text label. -->
<script lang="ts">
  import CopyIcon from '$lib/components/icons/CopyIcon.svelte';
  import CheckIcon from '$lib/components/icons/CheckIcon.svelte';

  interface Props {
    text: string;
    /** Render in normal flow rather than absolutely positioned top-right. */
    inline?: boolean;
    /** Text shown next to the icon (inline only) and used as its tooltip. */
    label?: string;
  }

  const { text, inline = false, label }: Props = $props();

  let copied = $state(false);
  let resetTimeout: ReturnType<typeof setTimeout> | undefined;

  function copy() {
    navigator.clipboard.writeText(text).then(() => {
      copied = true;
      clearTimeout(resetTimeout);
      resetTimeout = setTimeout(() => (copied = false), 1500);
    });
  }
</script>

<button
  class="copy-btn"
  class:copy-btn--inline={inline}
  onclick={copy}
  title={copied ? 'Copied' : (label ?? 'Copy to clipboard')}
  aria-label={copied ? 'Copied' : (label ?? 'Copy to clipboard')}
  type="button"
>
  {#if copied}
    <CheckIcon width={12} height={12} strokeWidth={2.5} />
  {:else}
    <CopyIcon width={12} height={12} />
  {/if}
  {#if inline && label}
    <span class="copy-btn-label">{copied ? 'Copied' : label}</span>
  {/if}
</button>

<style>
  .copy-btn {
    position: absolute;
    top: var(--spacing-2);
    right: var(--spacing-2);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 4px;
    color: var(--color-text-muted);
    background: var(--color-bg-secondary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    cursor: pointer;
    opacity: 0.8;
    transition:
      opacity var(--transition-fast),
      background var(--transition-fast);
  }

  .copy-btn--inline {
    position: static;
    gap: 4px;
    padding: 2px 6px;
    font-size: var(--font-size-xs);
    background: none;
    border-color: transparent;
  }

  .copy-btn--inline:hover {
    border-color: var(--color-border);
  }

  .copy-btn:hover {
    opacity: 1;
    background: var(--color-bg-hover);
  }
</style>
