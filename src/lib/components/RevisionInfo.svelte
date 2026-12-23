<script lang="ts">
  import { onMount } from "svelte";
  import { deploymentMinutes } from "$lib/deployment-age";

  export let deployedAt: number | null;
  export let compact = false;

  let now: number | null = null;
  $: minutes = now === null ? null : deploymentMinutes(deployedAt, now);
  $: revision = __SHEETPLAYER_REVISION__ ?? "unknown";
  $: commit = __SHEETPLAYER_COMMIT__?.slice(0, 8) ?? "unknown";
  $: label = `Revision ${revision}, commit ${commit}` +
    (minutes === null ? "" : `, deployed ${minutes} minutes ago`);

  onMount(() => {
    now = Date.now();
    const timer = setInterval(() => { now = Date.now(); }, 10000);
    return () => clearInterval(timer);
  });
</script>

<span aria-label={label} title={label}>
  {#if !compact}Revision {/if}{revision} · {commit}{#if minutes !== null} · {minutes}{compact ? "m" : " min since deploy"}{/if}
</span>
