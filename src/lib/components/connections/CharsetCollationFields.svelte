<!--
  CharsetCollationFields — character set and collation pickers for creating or
  altering a database. Loads the server's choices and its defaults on mount.
  An empty value means "the default" (the server's, or the charset's).
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import Select from '$lib/components/ui/Select.svelte';
  import { executeQuery } from '$lib/tauri/query';
  import { errorMessage } from '$lib/utils/errors';
  import {
    charsetsSql,
    charsetSupport,
    collationsFor,
    collationsSql,
    currentSettingsSql,
    parseCharsets,
    parseCollations,
    parseSettings,
    type Charset,
    type Collation,
    type CharsetSettings,
  } from '$lib/utils/dbCharset';
  import type { ObjectFamily } from '$lib/utils/dbObjects';

  interface Props {
    connectionId: string;
    family: ObjectFamily;
    charset: string;
    collation: string;
    /** Label for the empty choice, e.g. "Server default" or "Keep current". */
    defaultLabel?: string;
    idPrefix?: string;
  }

  let {
    connectionId,
    family,
    charset = $bindable(''),
    collation = $bindable(''),
    defaultLabel = 'Server default',
    idPrefix = 'charset',
  }: Props = $props();

  const support = $derived(charsetSupport(family));
  let charsets = $state<Charset[]>([]);
  let collations = $state<Collation[]>([]);
  let server = $state<CharsetSettings>({ charset: null, collation: null });
  let loadError = $state<string | null>(null);

  async function rows(sql: string | null) {
    if (!sql) return { rows: [] };
    const res = await executeQuery(connectionId, sql, 1, 10000, null);
    if (res.error) throw new Error(res.error);
    return res;
  }

  onMount(async () => {
    try {
      const [cs, co, sv] = await Promise.all([
        rows(charsetsSql(family)),
        rows(collationsSql(family)),
        rows(currentSettingsSql(family, null)),
      ]);
      charsets = parseCharsets(cs);
      collations = parseCollations(co);
      server = parseSettings(sv);
    } catch (err) {
      loadError = errorMessage(err);
    }
  });

  const charsetOptions = $derived([
    { value: '', label: `${defaultLabel}${server.charset ? ` (${server.charset})` : ''}` },
    ...charsets.map((c) => ({ value: c.name, label: `${c.name} — ${c.description}` })),
  ]);

  const defaultCollation = $derived(
    charset
      ? (charsets.find((c) => c.name === charset)?.defaultCollation ?? null)
      : server.collation,
  );

  const collationOptions = $derived([
    {
      value: '',
      label: `${charset ? 'Default for the character set' : defaultLabel}${defaultCollation ? ` (${defaultCollation})` : ''}`,
    },
    ...collationsFor(collations, charset || null).map((c) => ({
      value: c.name,
      label: c.description ? `${c.name} — ${c.description}` : c.name,
    })),
  ]);

  function setCharset(value: string): void {
    charset = value;
    if (collation && !collationsFor(collations, value || null).some((c) => c.name === collation)) {
      collation = '';
    }
  }
</script>

{#if support}
  {#if support.charset}
    <label class="field-label" for="{idPrefix}-charset">Character Set</label>
    <Select
      id="{idPrefix}-charset"
      value={charset}
      options={charsetOptions}
      onchange={setCharset}
      searchable
      size="sm"
    />
  {/if}
  {#if support.collation}
    <label class="field-label" for="{idPrefix}-collation">Collation</label>
    <Select
      id="{idPrefix}-collation"
      value={collation}
      options={collationOptions}
      onchange={(v) => (collation = v)}
      searchable
      size="sm"
    />
  {/if}
  {#if loadError}
    <div class="load-error">Couldn't load the choices: {loadError}</div>
  {/if}
{/if}

<style>
  .field-label {
    display: block;
    margin-top: var(--spacing-2);
    margin-bottom: var(--spacing-1);
    font-size: var(--font-size-xs);
    font-weight: var(--font-weight-medium);
    color: var(--color-text-secondary);
  }

  .load-error {
    margin-top: var(--spacing-1);
    font-size: var(--font-size-xs);
    color: var(--color-danger);
  }
</style>
