<script lang="ts">
  import { onDestroy } from "svelte";
  import { renderTimingGuide } from "$lib/client/timing-guide";
  import type { PageData } from "./$types";

  export let data: PageData;

  type Variant = "A" | "B";
  type Playback = {
    context: AudioContext;
    request: AbortController;
    gains: [GainNode, GainNode, GainNode];
  };

  const labels = { opening: "Opening", change: "Edited passage", ending: "Ending" };
  let sectionId = "change";
  let recordingBlend = 0;
  let blend = 50;
  let playback: Playback | undefined;
  let loading = false;
  let playing = false;
  let playError = "";

  $: section = data.guide?.sections.find((item) => item.id === sectionId) ?? data.guide?.sections[0];

  onDestroy(stop);

  function clock(seconds: number) {
    const whole = Math.floor(seconds);
    return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
  }

  function stop() {
    const active = playback;
    playback = undefined;
    active?.request.abort();
    if (active) void active.context.close();
    playing = loading = false;
  }

  function chooseSection(id: string) {
    stop();
    playError = "";
    sectionId = id;
  }

  function mixLevels() {
    const reference = blend / 100;
    const candidate = recordingBlend / 100;
    return [
      (1 - reference) * (1 - candidate),
      (1 - reference) * candidate,
      reference
    ];
  }

  function updateMix() {
    if (!playback || !playing) return;
    const { gains, context } = playback;
    const values = mixLevels();
    const now = context.currentTime;
    for (const [i, gain] of gains.entries()) {
      gain.gain.setTargetAtTime(values[i], now, .02);
    }
  }

  function chooseRecordingBlend(value: number) {
    recordingBlend = value;
    updateMix();
  }

  function chooseBlend(value: number) {
    blend = value;
    updateMix();
  }

  async function play() {
    const passage = section;
    if (!passage) return;
    stop();
    playError = "";
    loading = true;
    const request = new AbortController();
    try {
      const context = new AudioContext();
      const active: Playback = {
        context, request, gains: [context.createGain(), context.createGain(), context.createGain()]
      };
      playback = active;
      const loadRecording = async (version: Variant) => {
        const response = await fetch(
          `/admin/warp-preview/${data.candidate}/audio/${passage.id}-${version}.m4a`,
          { signal: request.signal }
        );
        if (!response.ok) throw new Error(response.status === 401 ? "Admin session expired. Sign in again." : "Could not load the recording.");
        return context.decodeAudioData(await response.arrayBuffer());
      };
      const [, a, b] = await Promise.all([context.resume(), loadRecording("A"), loadRecording("B")]);
      if (playback !== active) return;
      const guide = renderTimingGuide(passage.notes, passage.from, passage.to, 0);
      const when = context.currentTime + .05;
      const end = when + passage.to - passage.from;
      const values = mixLevels();
      for (const [index, buffer] of [a, b, guide].entries()) {
        const source = context.createBufferSource();
        const gain = active.gains[index];
        source.buffer = buffer;
        gain.gain.value = values[index];
        source.connect(gain).connect(context.destination);
        source.start(when);
        if (index === 2) {
          source.stop(end);
          source.onended = () => { if (playback === active) stop(); };
        }
      }
      loading = false;
      playing = true;
    } catch (cause) {
      if (request.signal.aborted) return;
      stop();
      playError = cause instanceof Error ? cause.message : "Could not start playback.";
    }
  }
</script>

<svelte:head>
  <title>Warp audition · Sheetplayer</title>
</svelte:head>

<main class="preview">
  <header>
    <div>
      <p class="label">Sheetplayer warp audition</p>
      <h1>{data.guide?.title ?? "Warp audition"}</h1>
      {#if data.guide}<p class="meta">{data.guide.recordingDate} rehearsal recording</p>{/if}
    </div>
    <a href="/admin">Sheetplayer admin</a>
  </header>

  {#if data.guide && section}
    <section class="panel" aria-labelledby="passage-heading">
      <h2 id="passage-heading">Compare with the score</h2>
      <p class="meta">Blend the recordings with the score, then move between A and B while the passage plays.</p>

      <div class="controls">
        <label class="section">
          <span>Passage</span>
          <select value={section.id} on:change={(event) => chooseSection(event.currentTarget.value)}>
            {#each data.guide.sections as item (item.id)}
              <option value={item.id}>{labels[item.id]} · {clock(item.from)}–{clock(item.to)}</option>
            {/each}
          </select>
        </label>
        <label class="blend">
          <span>
            <span>Recording {100 - blend}%</span>
            <span>Synthesized score {blend}%</span>
          </span>
          <input type="range" min="0" max="100" value={blend} aria-label="Synthesized score blend"
            aria-valuetext={`Recording ${100 - blend}%, synthesized score ${blend}%`}
            on:input={(event) => chooseBlend(event.currentTarget.valueAsNumber)} />
        </label>
        <label class="blend">
          <span>
            <span>A · Current warp {100 - recordingBlend}%</span>
            <span>B · Candidate {recordingBlend}%</span>
          </span>
          <input type="range" min="0" max="100" value={recordingBlend} aria-label="A/B recording blend"
            aria-valuetext={`Current warp ${100 - recordingBlend}%, candidate ${recordingBlend}%`}
            on:input={(event) => chooseRecordingBlend(event.currentTarget.valueAsNumber)} />
        </label>
        <div class="transport">
          <button type="button" class="primary" on:click={play} disabled={loading}>{playing ? "Replay passage" : "Play passage"}</button>
          <button type="button" on:click={stop} disabled={!playing && !loading}>Stop</button>
          {#if loading}<p class="meta" role="status">Loading both recordings…</p>{/if}
        </div>
        {#if playError}<p class="error" role="alert">{playError}</p>{/if}
      </div>
    </section>
  {:else}
    <section class="panel">
      <h2>Admin sign-in required</h2>
      <p>Sign in on the <a href="/admin">Sheetplayer admin page</a>, then reopen this audition.</p>
    </section>
  {/if}
</main>

<style>
  .preview { max-width: 46rem; margin: 0 auto; padding: clamp(1rem, 3vw, 2.5rem); }
  header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: .75rem; margin-bottom: 1.25rem; }
  h1, h2, p { margin: 0; }
  h1 { font-family: Georgia, serif; font-size: clamp(1.7rem, 4vw, 2.5rem); }
  h2 { font-size: 1.2rem; }
  a { color: var(--accent); }
  .label { font-size: .78rem; font-weight: 700; text-transform: uppercase; letter-spacing: .08em; color: var(--muted); }
  .meta { color: var(--muted); font-size: .9rem; }
  .panel { display: grid; gap: .65rem; border: 1px solid var(--line); border-radius: .8rem; background: var(--surface); padding: clamp(1rem, 3vw, 1.75rem); }
  .controls { display: grid; gap: 1.15rem; margin-top: .5rem; }
  .section, .blend { display: grid; gap: .4rem; font-size: .9rem; }
  .section select { width: 100%; }
  .blend > span { display: flex; flex-wrap: wrap; justify-content: space-between; gap: .3rem .75rem; }
  .transport { display: flex; align-items: center; flex-wrap: wrap; gap: .55rem; }
  .primary { background: var(--text); color: var(--surface); }
  .primary:hover:not(:disabled) { background: var(--text); color: var(--surface); opacity: .84; }
  .error { color: #b42332; }
</style>
