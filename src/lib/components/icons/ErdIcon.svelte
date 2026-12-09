<script lang="ts">
  interface Props {
    size?: number;
    class?: string;
  }
  let { size = 14, class: className = '' }: Props = $props();
</script>

<!-- Two entities (header + body) joined by a relationship line. -->
<svg
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.7"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
  class={className}
>
  <rect x="2" y="3" width="9" height="8" rx="1.5" />
  <line x1="2" y1="6" x2="11" y2="6" />
  <rect x="13" y="13" width="9" height="8" rx="1.5" />
  <line x1="13" y1="16" x2="22" y2="16" />
  <path d="M11 8h3.5a1.5 1.5 0 0 1 1.5 1.5V13" />
</svg>
