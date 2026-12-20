<script lang="ts">
  import { onMount } from "svelte";
  import { dismissOnBackdrop } from "$lib/client/dialog";
  import { clickSamples, scheduleClick } from "$lib/client/playback-sounds";

  export let name: string;
  export let url: string;
  export let sections: string[];
  export let sectionAt: (index: number) => { start: number; length: number; beats: { time: number; accent: boolean }[] };
  export let scoreAdvance: number;
  export let initialOffset: number;
  export let renderReference: (start: number, end: number, signal: AbortSignal) => Promise<AudioBuffer>;
  export let save: (offset: number) => void;
  export let close: () => void;

  let dialog: HTMLDialogElement;
  let canvas: HTMLCanvasElement;
  let reference: AudioBuffer | undefined;
  let recording: AudioBuffer | undefined;
  let recordingStart = 0;
  let audio: AudioContext;
  let fixed: AudioBufferSourceNode | undefined;
  let clickOutput: GainNode | undefined;
  const takeLevel = .35;
  const fadeSeconds = .035;
  let take: { source: AudioBufferSourceNode; gain: GainNode; startsAt: number } | undefined;
  let takeOutput: GainNode | undefined;
  let pendingAdvance: number | undefined;
  let nextShiftAt = 0;
  let section = 0;
  let { start, length, beats } = sectionAt(section);
  let base = Math.round(initialOffset / 1000) * 1000;
  let rough = Math.round((initialOffset - base) / 100) * 100;
  let fine = initialOffset - base - rough;
  let position = 0;
  let started = 0;
  let animation = 0;
  let playing = false;
  let message = "";
  let controller: AbortController;

  const limit = 120000;
  $: offset = Math.max(-limit, Math.min(limit, base + rough + fine));
  $: if (canvas && (reference || recording)) draw(scoreAdvance + offset - recordingStart * 1000, reference, recording);

  onMount(() => {
    dialog.showModal();
    loadSection();
    return () => {
      controller.abort();
      stop();
      void audio?.close();
    };
  });

  function loadSection() {
    controller?.abort();
    stop();
    message = "";
    reference = recording = undefined;
    ({ start, length, beats } = sectionAt(section));
    controller = new AbortController();
    const signal = controller.signal;
    const decoder = new OfflineAudioContext(1, 1, 22050);
    const fail = () => {
      if (!signal.aborted) message = "Could not load audio for timing preview.";
    };
    void renderReference(start, start + length, signal).then((buffer) => {
      if (!signal.aborted) reference = buffer;
    }).catch(fail);
    const fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
    const previewUrl = new URL(url, window.location.href);
    const center = start + (scoreAdvance + base) / 1000;
    const first = Math.max(0, Math.floor(center - 11));
    const duration = Math.max(1, Math.ceil(center + length + 11 - first));
    previewUrl.searchParams.set("preview", `${first},${duration}`);
    if (new Audio().canPlayType('audio/ogg; codecs="opus"')) previewUrl.searchParams.set("codec", "opus");
    async function loadRecording(preview: boolean): Promise<void> {
      const response = await fetch(preview ? previewUrl : url, { signal: fetchSignal, priority: "high" });
      if (!response.ok) throw new Error("Recording unavailable.");
      const clipStart = response.headers.get("x-sheetplayer-preview-start");
      try {
        const buffer = await decoder.decodeAudioData(await response.arrayBuffer());
        if (!signal.aborted) {
          recordingStart = Number(clipStart ?? 0);
          recording = buffer;
        }
      } catch (error) {
        if (!preview || clipStart === null || fetchSignal.aborted) throw error;
        if (previewUrl.searchParams.has("codec")) {
          previewUrl.searchParams.delete("codec");
          await loadRecording(true);
        } else await loadRecording(false);
      }
    }
    void loadRecording(duration > 0 && duration <= 45 && previewUrl.origin === window.location.origin).catch(fail);
  }

  function draw(advance: number, synthesized?: AudioBuffer, recorded?: AudioBuffer) {
    const context = canvas.getContext("2d");
    if (!context) return;
    const { width, height } = canvas;
    const colors = getComputedStyle(canvas);
    context.clearRect(0, 0, width, height);
    context.strokeStyle = colors.getPropertyValue("--line");
    for (const { time, accent } of beats) {
      const x = (time - start) * width / length;
      context.lineWidth = accent ? 2 : 1;
      context.beginPath();
      context.moveTo(x, 0);
      context.lineTo(x, height);
      context.stroke();
    }
    function waveform(buffer: AudioBuffer, from: number, center: number, color: string, normalize = false) {
      if (!context) return;
      const channels = Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel));
      const samplesPerPixel = length * buffer.sampleRate / width;
      const firstSample = from * buffer.sampleRate;
      const lows = new Float32Array(width);
      const highs = new Float32Array(width);
      let peak = 0;
      for (let x = 0; x < width; x++) {
        const first = Math.max(0, Math.floor(firstSample + x * samplesPerPixel));
        const last = Math.min(buffer.length, Math.ceil(firstSample + (x + 1) * samplesPerPixel));
        let low = 0;
        let high = 0;
        for (const data of channels) {
          for (let sample = first; sample < last; sample++) {
            low = Math.min(low, data[sample]);
            high = Math.max(high, data[sample]);
          }
        }
        lows[x] = low;
        highs[x] = high;
        peak = Math.max(peak, -low, high);
      }

      const scale = height * .23 * (normalize && peak ? .9 / peak : 1);
      context.strokeStyle = color;
      context.lineWidth = 1;
      context.beginPath();
      for (let x = 0; x < width; x++) {
        context.moveTo(x, center + lows[x] * scale - .5);
        context.lineTo(x, center + highs[x] * scale + .5);
      }
      context.stroke();
    }
    if (synthesized) waveform(synthesized, 0, height / 4, colors.getPropertyValue("--accent"));
    if (recorded) waveform(recorded, start + advance / 1000, height * .75, colors.getPropertyValue("--secondary"), true);
  }

  function shift(advance: number) {
    if (!recording) return;
    const now = audio.currentTime;
    const when = Math.max(now + .012, started);
    // Let each crossfade finish before replacing the incoming source.
    nextShiftAt = when + fadeSeconds;
    if (take) {
      const { source, gain, startsAt } = take;
      const level = takeLevel * Math.max(0, Math.min(1, (when - startsAt) / fadeSeconds));
      gain.gain.cancelScheduledValues(when);
      gain.gain.setValueAtTime(level, when);
      gain.gain.linearRampToValueAtTime(0, nextShiftAt);
      source.stop(nextShiftAt);
      take = undefined;
    }
    const cursor = when - started;
    const from = start + cursor + (scoreAdvance + advance) / 1000 - recordingStart;
    if (from >= recording.duration || cursor >= length) return;
    const source = audio.createBufferSource();
    const gain = audio.createGain();
    source.buffer = recording;
    gain.gain.value = 0;
    source.connect(gain).connect(takeOutput!);
    source.onended = () => { source.disconnect(); gain.disconnect(); };
    const startsAt = when + Math.max(0, -from);
    gain.gain.setValueAtTime(0, startsAt);
    gain.gain.linearRampToValueAtTime(takeLevel, startsAt + fadeSeconds);
    source.start(startsAt, Math.max(0, from));
    take = { source, gain, startsAt };
  }

  function stop() {
    cancelAnimationFrame(animation);
    clickOutput?.disconnect();
    clickOutput = undefined;
    takeOutput?.disconnect();
    takeOutput = undefined;
    pendingAdvance = undefined;
    fixed?.stop();
    take?.source.stop();
    fixed = undefined;
    take = undefined;
    playing = false;
    position = 0;
  }

  async function play() {
    if (playing) {
      stop();
      return;
    }
    audio ??= new AudioContext();
    await audio.resume();
    if (controller.signal.aborted || playing) return;
    playCycle();
  }

  function playCycle() {
    if (!reference || !recording || controller.signal.aborted) return;
    started = audio.currentTime + .035;
    fixed = audio.createBufferSource();
    fixed.buffer = reference;
    const guideVolume = audio.createGain();
    guideVolume.gain.value = .45;
    fixed.connect(guideVolume).connect(audio.destination);
    const guide = fixed;
    guide.onended = () => { guide.disconnect(); guideVolume.disconnect(); };
    fixed.start(started);
    playing = true;
    takeOutput = audio.createGain();
    takeOutput.connect(audio.destination);
    shift(offset);
    clickOutput = audio.createGain();
    clickOutput.connect(audio.destination);
    for (const { time, accent } of beats) {
      scheduleClick(audio, clickSamples("wood", accent, audio.sampleRate), .55, started + time - start, clickOutput);
    }
    const frame = () => {
      position = Math.max(0, audio.currentTime - started);
      if (position >= length) {
        stop();
        playCycle();
      }
      else {
        if (pendingAdvance !== undefined && audio.currentTime >= nextShiftAt) {
          shift(pendingAdvance);
          pendingAdvance = undefined;
        }
        animation = requestAnimationFrame(frame);
      }
    };
    animation = requestAnimationFrame(frame);
  }

  function slide(event: Event, coarse: boolean) {
    const value = Number((event.currentTarget as HTMLInputElement).value);
    if (coarse) rough = value;
    else fine = value;
    if (playing) pendingAdvance = Math.max(-limit, Math.min(limit, base + rough + fine));
  }
</script>

<dialog bind:this={dialog} class="score-audio-dialog timing-dialog" aria-labelledby="recording-timing-title" use:dismissOnBackdrop={close}
  on:cancel|preventDefault={close}>
  <h2 id="recording-timing-title">Adjust recording timing</h2>
  <p>{name}</p>
  <label>Preview section
    <select bind:value={section} on:change={loadSection}>
      {#each sections as label, index}<option value={index}>{label}</option>{/each}
    </select>
  </label>
  <p class="muted">Preview from {Math.round(start)} s · Synthesized guide above · Recording below</p>
  <div class="waveforms">
    <canvas bind:this={canvas} width="1000" height="180" aria-label="Score and recording waveforms with metronome beat lines"></canvas>
    <span class="cursor" style:left={100 * position / length + "%"} aria-hidden="true"></span>
  </div>
  {#if message}
    <p role="alert">{message}</p>
  {:else if !reference || !recording}
    <p role="status">{recording ? "Preparing synthesized guide…" : "Loading recording waveform…"}</p>
  {:else}
    <button type="button" on:click={play}>{playing ? "Stop preview" : "Play preview"}</button>
  {/if}
  <label>Base advance (seconds)
    <input type="number" min="-120" max="120" step=".1" value={base / 1000}
      on:change={(event) => {
        if (!Number.isFinite(event.currentTarget.valueAsNumber)) return;
        base = Math.round(Math.max(-120, Math.min(120, event.currentTarget.valueAsNumber)) * 1000);
        rough = fine = 0;
        loadSection();
      }} />
  </label>
  <label>Coarse adjustment relative to base <input type="range" min="-10000" max="10000" step="100" value={rough} on:input={(event) => slide(event, true)} /></label>
  <label>Fine advance <input type="range" min="-100" max="100" step="1" value={fine} on:input={(event) => slide(event, false)} /></label>
  <p>{offset} ms</p>
  <div class="toolbar">
    <button type="button" class="primary" on:click={() => { stop(); save(offset); close(); }}>Save timing</button>
    <button type="button" on:click={close}>Cancel</button>
  </div>
</dialog>

<style>
  .timing-dialog { margin: auto auto .6rem; max-height: 65dvh; }
  .timing-dialog::backdrop { background: #0004; }
  .waveforms { position: relative; margin-block: .6rem; }
  canvas { display: block; width: 100%; height: clamp(5rem, 14vh, 11rem); border: 1px solid var(--line); }
  .cursor { position: absolute; inset-block: 0; width: 1px; background: currentColor; pointer-events: none; }
  label { display: grid; margin-block: .6rem; gap: .3rem; }
</style>
