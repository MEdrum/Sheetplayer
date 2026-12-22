<script lang="ts">
  export let name: "eye" | "eyeOff" | "play" | "pause" | "stop" | "loop" | "mixer" | "fullscreen" | "exitFullscreen" | "settings" | "home" | "scores" | "copy" | "edit" | "loading" | "disable" | "restore" | "revoke";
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
  {:else if name === "fullscreen"}
    <path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5" />
  {:else if name === "exitFullscreen"}
    <path d="M3 8V3h5m8 0h5v5M8 21H3v-5m18 0v5h-5" />
  {:else if name === "settings"}
    <path d="M8.94 4.61L9.93 4.27L10.26 2.15L13.74 2.15L14.07 4.27L15.06 4.61L16 5.07L17.74 3.81L20.19 6.26L18.93 8L19.39 8.94L19.73 9.93L21.85 10.26L21.85 13.74L19.73 14.07L19.39 15.06L18.93 16L20.19 17.74L17.74 20.19L16 18.93L15.06 19.39L14.07 19.73L13.74 21.85L10.26 21.85L9.93 19.73L8.94 19.39L8 18.93L6.26 20.19L3.81 17.74L5.07 16L4.61 15.06L4.27 14.07L2.15 13.74L2.15 10.26L4.27 9.93L4.61 8.94L5.07 8L3.81 6.26L6.26 3.81L8 5.07Z" />
    <circle cx="12" cy="12" r="3.3" />
  {:else if name === "home"}
    <path d="m3 10 9-7 9 7M5 9v12h5v-6h4v6h5V9" />
  {:else if name === "eye" || name === "eyeOff"}
    <path d="M2 12Q12 -3 22 12Q12 27 2 12Z" />
    <circle cx="12" cy="12" r="3" />
    {#if name === "eyeOff"}<path d="M3 3l18 18" />{/if}
  {:else if name === "scores"}
    <path d="M9 5h11M9 12h11M9 19h11M4 5h.01M4 12h.01M4 19h.01" />
  {:else if name === "copy"}
    <path d="M8 8V4h12v12h-4M4 8h12v12H4z" />
  {:else if name === "edit"}
    <path d="m15 5 4 4M4 20l5-.9L20 8l-4-4L5 15z" />
  {:else if name === "disable"}
    <circle cx="12" cy="12" r="8" /><path d="m6.4 17.6 11.2-11.2" />
  {:else if name === "restore"}
    <path d="M3 11a9 9 0 1 1 2.6 7.4M3 5v6h6" />
  {:else if name === "revoke"}
    <path d="M12 3 4 6v5c0 5 3.5 8 8 10 4.5-2 8-5 8-10V6zM9 9l6 6m0-6-6 6" />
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
