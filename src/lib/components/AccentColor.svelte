<script lang="ts">
  export let label: string;
  export let value: string;
  export let onColor: (color: string) => void;
  export let invalid = false;

  let hex = value;
  $: hex = value;
  $: invalid = !/^#?[\da-f]{6}$/i.test(hex.trim());

  function enterHex(text: string) {
    hex = text;
    const match = /^#?([\da-f]{6})$/i.exec(text.trim());
    if (match) onColor("#" + match[1].toLowerCase());
  }

  function pickColor(color: string) {
    hex = color;
    onColor(color);
  }
</script>

<div class="accent-color">
  <input type="color" aria-label={label + " picker"} {value} on:input={(event) => pickColor(event.currentTarget.value)} />
  <label>
    {label}
    <input type="text" aria-label={label + " hex"} aria-invalid={invalid} value={hex}
      placeholder="#RRGGBB" title="Enter six hex digits, with or without #"
      autocomplete="off" autocapitalize="off" spellcheck={false}
      on:input={(event) => enterHex(event.currentTarget.value)} />
  </label>
</div>
