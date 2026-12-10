<script lang="ts">
  import { shortcutLabel } from "$lib/client/button-shortcuts";
  export let binding: string;
</script>

{#if binding}<kbd class="shortcut-badge" aria-hidden="true">{shortcutLabel(binding)}</kbd>{/if}
