<script lang="ts">
  import Modal from '$lib/components/Modal.svelte';
  import SqlHighlight from '$lib/components/ui/SqlHighlight.svelte';
  import Checkbox from '$lib/components/ui/Checkbox.svelte';

  interface Props {
    title: string;
    message: string;
    confirmText?: string;
    cancelText?: string;
    danger?: boolean;
    /** When set, the confirm action is disabled until the user types this text exactly. */
    requireTypedText?: string;
    /** When set, shown below the message in a scrollable monospace code block. */
    code?: string;
    zindex?: number;
    /** When set, shows a checkbox with this label; its value is passed to onconfirm. */
    dontAskAgainLabel?: string;
    onconfirm: (_dontAskAgain: boolean) => void;
    oncancel: () => void;
  }

  const {
    title,
    message,
    confirmText = 'Confirm',
    cancelText = 'Cancel',
    danger = false,
    requireTypedText,
    code,
    zindex,
    dontAskAgainLabel,
    onconfirm,
    oncancel,
  }: Props = $props();

  let typedValue = $state('');
  let dontAskAgain = $state(false);
  const canConfirm = $derived(!requireTypedText || typedValue === requireTypedText);

  function handleKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      oncancel();
    } else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) {
      // Enter on a focused button already triggers its native click; only
      // treat Enter as "confirm" when focus isn't on one of the buttons.
      e.preventDefault();
      if (canConfirm) onconfirm(dontAskAgain);
    }
  }
</script>

<svelte:window onkeydown={handleKeydown} />

<Modal {zindex} label={title} onbackdropclick={oncancel}>
  <div class="modal-card" class:modal-card--wide={!!code}>
    <div class="modal-title">{title}</div>
    <div class="modal-body">
      <p class="modal-message">{message}</p>
      {#if code}
        <pre class="modal-code"><SqlHighlight sql={code} /></pre>
      {/if}
      {#if requireTypedText}
        <p class="type-confirm-hint">
          Type <strong>{requireTypedText}</strong> to confirm:
        </p>
        <!-- svelte-ignore a11y_autofocus -->
        <input
          class="type-confirm-input"
          type="text"
          autocomplete="off"
          spellcheck="false"
          autofocus
          bind:value={typedValue}
          placeholder={requireTypedText}
        />
      {/if}
      {#if dontAskAgainLabel}
        <div class="dont-ask-row">
          <Checkbox id="confirm-dont-ask-again" size="sm" bind:checked={dontAskAgain} />
          <label for="confirm-dont-ask-again">{dontAskAgainLabel}</label>
        </div>
      {/if}
    </div>
    <div class="modal-footer">
      <button class="btn" onclick={oncancel}>{cancelText}</button>
      <button
        class="btn"
        class:btn--danger={danger}
        class:btn--primary={!danger}
        onclick={() => onconfirm(dontAskAgain)}
        disabled={!canConfirm}
      >
        {confirmText}
      </button>
    </div>
  </div>
</Modal>

<style>
  .modal-card {
    background: var(--color-bg-overlay);
    border: 1px solid var(--color-border-strong);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-overlay);
    width: 360px;
    max-width: 92vw;
    overflow: hidden;
    animation: modal-in 140ms ease both;
  }

  .dont-ask-row {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    margin-top: var(--spacing-3);
    font-size: var(--font-size-sm);
    color: var(--color-text-secondary);
  }

  .dont-ask-row label {
    cursor: pointer;
  }

  .modal-card--wide {
    width: 560px;
  }

  .modal-code {
    margin: var(--spacing-3) 0 0;
    padding: var(--spacing-2) var(--spacing-3);
    border-radius: var(--radius-md);
    border: 1px solid var(--color-border);
    background: var(--color-bg-secondary);
    color: var(--color-text-primary);
    font-family: var(--font-family-mono);
    font-size: var(--font-size-xs);
    line-height: var(--line-height-normal);
    max-height: 220px;
    overflow: auto;
    white-space: pre-wrap;
    word-break: break-word;
  }

  @keyframes modal-in {
    from {
      opacity: 0;
      transform: scale(0.96) translateY(-6px);
    }
    to {
      opacity: 1;
      transform: scale(1) translateY(0);
    }
  }

  .modal-title {
    padding: var(--spacing-4) var(--spacing-4) var(--spacing-3);
    font-size: var(--font-size-md);
    font-weight: var(--font-weight-semibold);
    color: var(--color-text-primary);
    border-bottom: 1px solid var(--color-border);
  }

  .modal-body {
    padding: var(--spacing-4);
  }

  .modal-message {
    margin: 0;
    font-size: var(--font-size-sm);
    color: var(--color-text-secondary);
    line-height: var(--line-height-normal);
  }

  .type-confirm-hint {
    margin: var(--spacing-3) 0 var(--spacing-2);
    font-size: var(--font-size-sm);
    color: var(--color-text-secondary);
  }

  .type-confirm-input {
    width: 100%;
    height: 28px;
    padding: 0 var(--spacing-2);
    border-radius: var(--radius-md);
    border: 1px solid var(--color-border-strong);
    background: var(--color-bg-primary);
    color: var(--color-text-primary);
    font-size: var(--font-size-sm);
    font-family: var(--font-family-ui);
    box-sizing: border-box;
  }

  .type-confirm-input:focus {
    outline: none;
    border-color: var(--color-accent);
  }

  .modal-footer {
    padding: var(--spacing-3) var(--spacing-4);
    border-top: 1px solid var(--color-border);
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    justify-content: flex-end;
  }

  .btn {
    height: 28px;
    padding: 0 14px;
    border-radius: var(--radius-md);
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-medium);
    cursor: pointer;
    border: 1px solid var(--color-border);
    background: var(--color-bg-secondary);
    color: var(--color-text-secondary);
    transition: all var(--transition-fast);
    white-space: nowrap;
    font-family: var(--font-family-ui);
  }

  .btn:hover {
    border-color: var(--color-border-strong);
    color: var(--color-text-primary);
    background: var(--color-bg-hover);
  }

  .btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .btn:disabled:hover {
    background: var(--color-bg-secondary);
    border-color: var(--color-border);
    color: var(--color-text-secondary);
  }

  .btn--primary {
    background: var(--color-accent);
    border-color: var(--color-accent);
    color: white;
  }

  .btn--primary:hover {
    opacity: 0.88;
    border-color: var(--color-accent);
    background: var(--color-accent);
    color: white;
  }

  .btn--danger {
    background: var(--color-danger, #ef4444);
    border-color: var(--color-danger, #ef4444);
    color: white;
  }

  .btn--danger:hover {
    opacity: 0.88;
    border-color: var(--color-danger, #ef4444);
    background: var(--color-danger, #ef4444);
    color: white;
  }
</style>
