<script lang="ts">
  export let name: "play" | "pause" | "stop" | "loop" | "mixer" | "dynamics" | "fullscreen" | "exitFullscreen" | "settings" | "home" | "scores" | "copy" | "edit" | "loading";
</script>

<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
  {#if name === "play"}
    <path d="M7 4.8v14.4L19 12 7 4.8Z" fill="currentColor" />
  {:else if name === "pause"}
    <path d="M7 5h4v14H7zM15 5h4v14h-4z" fill="currentColor" />
  {:else if name === "stop"}
    <path d="M5 5h14v14H5z" fill="currentColor" />
  {:else if name === "loop"}
    <path d="M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-1v2a3 3 0 0 1-3 3H3" />
  {:else if name === "mixer"}
    <path d="M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-5 2v4" />
    <circle cx="8" cy="6" r="1.5" fill="var(--surface)" />
    <circle cx="16" cy="12" r="1.5" fill="var(--surface)" />
    <circle cx="11" cy="18" r="1.5" fill="var(--surface)" />
  {:else if name === "dynamics"}
    <path d="M3 19h18M5 17l5-7 4 2 5-7M15 5h4v4" />
  {:else if name === "fullscreen"}
    <path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5" />
  {:else if name === "exitFullscreen"}
    <path d="M3 8V3h5m8 0h5v5M8 21H3v-5m18 0v5h-5" />
  {:else if name === "settings"}
    <path d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z" />
    <path d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.7-.7a8.3 8.3 0 0 1-1.8 1l-.3 1.8h-2.8l-.3-1.8a8.3 8.3 0 0 1-1.8-1l-1.7.7-1.4-2.4 1.4-1.1a7.6 7.6 0 0 1 0-2l-1.4-1.1 1.4-2.4 1.7.7a8.3 8.3 0 0 1 1.8-1l.3-1.8h2.8l.3 1.8a8.3 8.3 0 0 1 1.8 1l1.7-.7 1.4 2.4-1.4 1.1a7.6 7.6 0 0 1 0 2Z" />
  {:else if name === "home"}
    <path d="m3 10 9-7 9 7M5 9v12h5v-6h4v6h5V9" />
  {:else if name === "scores"}
    <path d="M9 5h11M9 12h11M9 19h11M4 5h.01M4 12h.01M4 19h.01" />
  {:else if name === "copy"}
    <path d="M8 8V4h12v12h-4M4 8h12v12H4z" />
  {:else if name === "edit"}
    <path d="m15 5 4 4M4 20l5-.9L20 8l-4-4L5 15z" />
  {:else}
    <path d="M12 3v3m0 12v3M3 12h3m12 0h3m-2.6-6.4-2.1 2.1m-8.6 8.6-2.1 2.1m0-12.8 2.1 2.1m8.6 8.6 2.1 2.1" />
    <circle cx="12" cy="12" r="4" />
  {/if}
</svg>

<style>
  svg { width: 1.15em; height: 1.15em; display: block; fill: none; }
  svg :global(path), svg :global(circle) { stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  svg :global(path[fill="currentColor"]) { stroke: none; }
</style>
