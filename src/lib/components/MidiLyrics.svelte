<script lang="ts">
  export let parts: { index: number; name: string; text: string; count: number }[];
  export let visible: boolean;
  export let toggle: () => void;
  export let save: (part: number, lines: string[] | null) => void;

  let editing: number | null = null;
  let draft = "";
  let feedback = "";
</script>

<details class="teachme-timing midi-lyrics">
  <summary>MIDI lyrics</summary>
  <label><input type="checkbox" checked={visible} on:change={toggle} /> Show lyrics</label>
  {#each parts as part (part.index)}
    <div class="toolbar">
      <button type="button" aria-expanded={editing === part.index} on:click={() => {
        editing = editing === part.index ? null : part.index;
        draft = part.text;
        feedback = "";
      }}>Edit {part.name} lyrics</button>
    </div>
    {#if editing === part.index}
      <p class="muted">Enter one syllable per note, one per line. Leave a line blank for a note without lyrics. This part has {part.count} editable note positions.</p>
      <label>{part.name} lyric lines <textarea bind:value={draft} rows="8"></textarea></label>
      <div class="toolbar">
        <button type="button" on:click={() => {
          const lines = draft.split(/\r?\n/);
          if (lines.length > part.count) {
            feedback = "There are more lines than note positions.";
            return;
          }
          save(part.index, lines);
          editing = null;
        }}>Save lyrics</button>
        <button type="button" on:click={() => { save(part.index, null); editing = null; }}>Restore imported lyrics</button>
      </div>
      {#if feedback}<p role="alert">{feedback}</p>{/if}
    {/if}
  {/each}
</details>
