<script lang="ts">
  import { onMount } from "svelte";
  import { dismissOnBackdrop } from "$lib/client/dialog";
  import { clickSamples, scheduleClick } from "$lib/client/playback-sounds";
  import type { LocalTimingPreview, WarpAnchor } from "$lib/score-timing";
  import { auditionBuffer, auditionTime } from "$lib/client/timing-audition";

  export let name: string;
  export let url: string;
  export let sections: string[];
  export let sectionAt: (index: number) => { start: number; length: number; beats: { time: number; accent: boolean }[] };
  export let scoreAdvance: number;
  export let initialOffset: number;
  export let renderReference: (start: number, end: number, signal: AbortSignal) => Promise<AudioBuffer>;
  export let save: (offset: number) => void;
  export let close: () => void;
  export let local: LocalTimingPreview | undefined = undefined;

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
  let section = local?.initialBeat ?? 0;
  let { start, length, beats } = sectionAt(section);
  let base = Math.round(initialOffset / 1000) * 1000;
  let rough = Math.round((initialOffset - base) / 100) * 100;
  let fine = initialOffset - base - rough;
  let position = 0;
  let started = 0;
  let animation = 0;
  let playing = false;
  let message = "";
  let drafts = { ...(local?.draft ?? local?.offsets) };
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  let previewRequest: AbortController | undefined;
  let previewPending = false;
  let previewedOffset = 0;
  let submitted = false;
  let continuous = false;
  let continuousRequest: AbortController | undefined;
  let resumeAt: number | undefined;
  let continuousOutput: GainNode | undefined;
  const continuousSources = new Set<AudioBufferSourceNode>();
  type ListeningChunk = { start: number; length: number; reference: AudioBuffer; recording: AudioBuffer; recordingStart: number };

  let controller: AbortController;

  const limit = 120000;
  $: offset = Math.max(-limit, Math.min(limit, base + rough + fine));
  $: anchor = local?.beats[section]?.anchor;
  $: selectedBeat = local?.beats[section];
  $: maxMeasure = local?.beats.reduce((maximum, point) => Math.max(maximum, point.measure), 1) ?? 1;
  $: displayedTime = continuous || playing ? Math.min(start + position, local?.duration ?? Infinity) : selectedBeat?.time ?? start;
  $: certainty = local ? local.confidence.reduce<WarpAnchor | undefined>((best, point) =>
    !best || Math.abs(point.score - displayedTime) < Math.abs(best.score - displayedTime) ? point : best, undefined)?.fit : null;
  $: corrected = local?.marks.filter(({ key }) => Boolean(drafts[key])) ?? [];
  $: confidenceParts = local?.confidence.map((point, index, points) => ({
    ...point, from: index ? (points[index - 1].score + point.score) / 2 : 0,
    to: index + 1 < points.length ? (points[index + 1].score + point.score) / 2 : local?.duration ?? point.score
  })) ?? [];

  $: if (canvas && (reference || recording)) draw(continuous ? 0 : (offset - (local ? previewedOffset : 0)) / 1000,
    recordingStart, scoreAdvance / 1000, reference, recording, continuous ? undefined : anchor);

  onMount(() => {
    dialog.showModal();
    restoreSliders();
    loadSection();
    return () => {
      submitLocalDraft();
      continuousRequest?.abort();
      cancelLocalPreview();
      controller.abort();
      stop();
      void audio?.close();
    };
  });

  function loadSection() {
    cancelLocalPreview();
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
    const padding = local ? 2 : 11;
    const first = Math.max(0, Math.floor(center - padding));
    const duration = Math.max(1, Math.ceil(center + length + padding - first));
    previewUrl.searchParams.set("preview", `${first},${duration}`);
    if (new Audio().canPlayType('audio/ogg; codecs="opus"')) previewUrl.searchParams.set("codec", "opus");
    async function loadRecording(preview: boolean): Promise<void> {
      const initial = previewedOffset;
      const response = await fetch(preview ? previewUrl : url, { signal: fetchSignal, priority: "high" });
      if (!response.ok) throw new Error("Recording unavailable.");
      const clipStart = response.headers.get("x-sheetplayer-preview-start");
      try {
        const buffer = await decoder.decodeAudioData(await response.arrayBuffer());
        if (!signal.aborted && (!local || (!recording && previewedOffset === initial))) {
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
    const point = local?.beats[section]?.anchor;
    previewedOffset = point ? local?.offsets[point.index] ?? 0 : 0;
    void loadRecording(duration > 0 && duration <= 45 && previewUrl.origin === window.location.origin).catch(fail);
    if (point && (drafts[point.index] ?? 0) !== previewedOffset) void loadLocalPreview();
  }

  function cancelLocalPreview() {
    clearTimeout(previewTimer);
    previewRequest?.abort();
    previewPending = false;
  }

  async function loadLocalPreview() {
    const point = local?.beats[section]?.anchor;
    if (!local || !point) return;
    cancelLocalPreview();
    const request = new AbortController();
    previewRequest = request;
    previewPending = true;
    message = "";
    try {
      const advance = drafts[point.index] ?? 0;
      const signal = AbortSignal.any([request.signal, controller.signal]);
      const bytes = await local.preview(drafts, point.index, start, start + length, signal);
      const buffer = await new OfflineAudioContext(1, 1, 22050).decodeAudioData(bytes);
      if (signal.aborted) return;
      recordingStart = start;
      recording = buffer;
      previewedOffset = advance;
      if (playing) pendingAdvance = advance;
    } catch (error) {
      if (!request.signal.aborted) message = error instanceof Error ? error.message : "Could not warp this preview.";
    } finally {
      if (previewRequest === request) previewPending = false;
    }
  }

  function draw(advance: number, origin: number, baseShift: number, synthesized?: AudioBuffer, recorded?: AudioBuffer, point?: WarpAnchor) {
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
    function waveform(buffer: AudioBuffer, sampleTime: (time: number) => number, center: number, color: string, normalize = false) {
      if (!context) return;
      const channels = Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel));
      const secondsPerPixel = length / width;
      const lows = new Float32Array(width);
      const highs = new Float32Array(width);
      let peak = 0;
      for (let x = 0; x < width; x++) {
        const first = Math.max(0, Math.floor(sampleTime(x * secondsPerPixel) * buffer.sampleRate));
        const last = Math.min(buffer.length, Math.ceil(sampleTime((x + 1) * secondsPerPixel) * buffer.sampleRate));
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
    if (synthesized) waveform(synthesized, (time) => time, height / 4, colors.getPropertyValue("--accent"));
    if (recorded) waveform(recorded, (time) => (point
      ? auditionTime(start + time, point, advance) : start + time + baseShift + advance) - origin,
      height * .75, colors.getPropertyValue("--secondary"), true);
    if (point && !continuous) {
      const x = (point.score - start) * width / length;
      context.strokeStyle = colors.color;
      context.setLineDash([6, 4]);
      context.beginPath();
      context.moveTo(x, 0);
      context.lineTo(x, height);
      context.stroke();
      context.setLineDash([]);
    }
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
    const time = start + cursor;
    const from = time + scoreAdvance / 1000 - recordingStart + (local ? 0 : advance / 1000);
    if (from >= recording.duration || cursor >= length) return;
    const source = audio.createBufferSource();
    const gain = audio.createGain();
    source.buffer = anchor && !continuous ? auditionBuffer(audio, recording, recordingStart, anchor, (advance - previewedOffset) / 1000) : recording;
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
    continuousOutput?.disconnect();
    continuousOutput = undefined;
    for (const source of continuousSources) source.stop();
    continuousSources.clear();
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

  function nearestBeat(time: number) {
    return local?.beats.reduce((best, beat, index, all) =>
      Math.abs(beat.time - time) < Math.abs(all[best].time - time) ? index : best, 0) ?? 0;
  }

  function goToBeat(index: number) {
    if (!local) return;
    continuous = false;
    continuousRequest?.abort();
    resumeAt = undefined;
    section = Math.max(0, Math.min(local.beats.length - 1, index));
    changeSection();
  }

  function goToMeasure(measure: number) {
    if (!local || !Number.isInteger(measure)) return;
    const matches = local.beats.flatMap((point, index) => point.measure === measure && point.beat === 1 ? [index] : []);
    if (matches.length) goToBeat(matches.reduce((best, index) => Math.abs(index - section) < Math.abs(best - section) ? index : best));
  }

  function goToBeatInMeasure(beat: number) {
    if (!local || !Number.isInteger(beat)) return;
    const indexes = local.beats.flatMap((point, index) => point.occurrence === selectedBeat?.occurrence ? [index] : []);
    if (indexes.length) goToBeat(indexes[Math.max(0, Math.min(indexes.length - 1, beat - 1))]);
  }

  function stepMeasure(step: number) {
    if (!local || !selectedBeat) return;
    const index = local.beats.findIndex((point) => point.occurrence === selectedBeat!.occurrence + step);
    if (index >= 0) goToBeat(index);
  }

  async function fetchListeningChunk(from: number, signal: AbortSignal): Promise<ListeningChunk | undefined> {
    if (!local || from >= local.duration - .001) return;
    const end = Math.min(local.duration, from + 16);
    const clip = new URL(url, window.location.href);
    const first = Math.floor(from);
    clip.searchParams.set("preview", first + "," + Math.ceil(end - first));
    if (new Audio().canPlayType('audio/ogg; codecs="opus"')) clip.searchParams.set("codec", "opus");
    const reference = renderReference(from, end, signal);
    const recording = (async () => {
      const response = await fetch(clip, { signal });
      if (!response.ok) throw new Error("Could not load this part of the recording.");
      return { buffer: await new OfflineAudioContext(1, 1, 22050).decodeAudioData(await response.arrayBuffer()),
        start: Number(response.headers.get("x-sheetplayer-preview-start") ?? 0) };
    })();
    const [guide, take] = await Promise.all([reference, recording]);
    return { start: from, length: end - from, reference: guide, recording: take.buffer, recordingStart: take.start };
  }

  function scheduleChunk(chunk: ListeningChunk, when: number) {
    if (!continuousOutput || !local) return;
    const playBuffer = (buffer: AudioBuffer, gain: number, offset = 0) => {
      if (offset >= buffer.duration) return;
      const source = audio.createBufferSource();
      const level = audio.createGain();
      level.gain.value = gain;
      source.buffer = buffer;
      source.connect(level).connect(continuousOutput!);
      continuousSources.add(source);
      source.onended = () => {
        source.disconnect();
        level.disconnect();
        continuousSources.delete(source);
      };
      source.start(when, offset, Math.min(chunk.length, buffer.duration - offset));
    };
    playBuffer(chunk.reference, .45);
    playBuffer(chunk.recording, takeLevel, Math.max(0, chunk.start - chunk.recordingStart));
    for (const { time, accent } of local.beatsIn(chunk.start, chunk.start + chunk.length)) {
      scheduleClick(audio, clickSamples("wood", accent, audio.sampleRate), .55, when + time - chunk.start, continuousOutput);
    }
  }

  async function playThroughChunk(from: number, signal: AbortSignal) {
    resumeAt = from;
    const fail = (error: unknown) => {
      if (signal.aborted) return;
      goToBeat(nearestBeat(start + position));
      message = error instanceof Error ? error.message : "Could not continue playback.";
    };
    const activate = (chunk: ListeningChunk, when: number) => {
      ({ start, length, reference, recording, recordingStart } = chunk);
      beats = local!.beatsIn(start, start + length);
      playing = true;
      const boundary = when + length;
      const end = start + length;
      let next: { chunk: ListeningChunk; when: number } | undefined;
      let finished = false;
      void fetchListeningChunk(end, signal).then((upcoming) => {
        if (signal.aborted) return;
        if (!upcoming) {
          finished = true;
          return;
        }
        // Preloaded chunks share the same audio clock and meet at the scheduled boundary.
        const nextStart = Math.max(boundary, audio.currentTime + .025);
        scheduleChunk(upcoming, nextStart);
        next = { chunk: upcoming, when: nextStart };
      }).catch(fail);
      const frame = () => {
        if (signal.aborted) return;
        position = Math.max(0, Math.min(length, audio.currentTime - when));
        if (next && audio.currentTime >= next.when) {
          activate(next.chunk, next.when);
          return;
        }
        if (audio.currentTime >= boundary) {
          if (finished) {
            goToBeat(nearestBeat(end));
            return;
          }
          playing = false;
          resumeAt = end;
        }
        animation = requestAnimationFrame(frame);
      };
      animation = requestAnimationFrame(frame);
    };

    try {
      const chunk = await fetchListeningChunk(from, signal);
      if (signal.aborted) return;
      if (!chunk) {
        goToBeat(nearestBeat(from));
        return;
      }
      continuousOutput = audio.createGain();
      continuousOutput.connect(audio.destination);
      const when = audio.currentTime + .035;
      scheduleChunk(chunk, when);
      activate(chunk, when);
    } catch (error) {
      fail(error);
    }
  }

  async function toggleContinuous() {
    if (!local) return;
    if (continuous) {
      const time = playing ? start + position : resumeAt ?? start;
      goToBeat(nearestBeat(time));
      resumeAt = time;
      return;
    }
    const from = resumeAt ?? selectedBeat?.time ?? start;
    continuous = true;
    cancelLocalPreview();
    controller.abort();
    stop();
    controller = new AbortController();
    continuousRequest = controller;
    const signal = controller.signal;
    audio ??= new AudioContext();
    await audio.resume();
    if (!signal.aborted) void playThroughChunk(from, signal);
  }

  function slide(event: Event, coarse: boolean) {
    const value = Number((event.currentTarget as HTMLInputElement).value);
    if (coarse) rough = value;
    else fine = value;
    if (local) rememberPoint();
    else if (playing) pendingAdvance = Math.max(-limit, Math.min(limit, base + rough + fine));
  }

  function rememberPoint() {
    if (!anchor) return;
    const value = rough + fine;
    if (playing) pendingAdvance = value;
    drafts = { ...drafts, [anchor.index]: value };
    local?.remember(drafts);
    cancelLocalPreview();
    message = "";
    if (value !== previewedOffset || !recording) {
      previewPending = true;
      previewTimer = setTimeout(loadLocalPreview, 350);
    }
  }

  function restoreSliders() {
    const point = local?.beats[section]?.anchor;
    if (!point) return;
    const value = drafts[point.index] ?? 0;
    rough = Math.max(-1500, Math.min(1500, Math.round(value / 20) * 20));
    fine = value - rough;
  }

  function changeSection() {
    restoreSliders();
    loadSection();
  }

  function submitLocalDraft() {
    if (!submitted && local && Object.entries(drafts).some(([index, value]) => value !== (local?.offsets[Number(index)] ?? 0))) {
      submitted = true;
      local.save(drafts);
    }
  }

  function dismiss() {
    submitLocalDraft();
    close();
  }

  function saveTiming() {
    stop();
    save(offset);
    close();
  }
</script>

<dialog bind:this={dialog} class="score-audio-dialog timing-dialog" aria-labelledby="recording-timing-title" use:dismissOnBackdrop={dismiss}
  on:cancel|preventDefault={dismiss}>
  <h2 id="recording-timing-title">{local ? "Adjust local timing" : "Adjust recording timing"}</h2>
  <p>{name}</p>
  {#if local && selectedBeat}
    <p class="timing-certainty">Alignment confidence <strong>{certainty == null ? "Unavailable" : Math.round(certainty * 100) + " / 100"}</strong></p>
    <div class="timing-overview">
      <div class="timing-map" role="group" aria-label="Score alignment overview">
        {#each confidenceParts as point (point.index)}
          <button type="button" class="confidence-segment" class:low={point.fit != null && point.fit < .4}
            style:flex-grow={point.to - point.from} style:--confidence={point.fit ?? 0}
            title={point.score.toFixed(1) + " s · " + (point.fit == null ? "Fit unavailable" : Math.round(point.fit * 100) + " / 100")}
            aria-label={"Jump to " + point.score.toFixed(1) + " seconds, fit " + (point.fit == null ? "unavailable" : Math.round(point.fit * 100))}
            on:click={() => goToBeat(nearestBeat(point.score))}></button>
        {/each}
        {#each corrected as mark (mark.key)}
          <span class="timing-mark" style:left={100 * mark.time / local.duration + "%"} aria-hidden="true"></span>
        {/each}
        <span class="cursor" style:left={100 * displayedTime / local.duration + "%"} aria-hidden="true"></span>
      </div>
      <p class="muted">Bar height shows automatic fit. Diamonds mark manual corrections.</p>
    </div>
    <div class="timing-navigation">
      <button type="button" aria-label="Previous measure" disabled={selectedBeat.occurrence === local.beats[0].occurrence} on:click={() => stepMeasure(-1)}>‹</button>
      <label>Measure <input type="number" min="1" max={maxMeasure} value={selectedBeat.measure}
        on:change={(event) => {
          goToMeasure(event.currentTarget.valueAsNumber);
          event.currentTarget.value = String(local!.beats[section].measure);
        }} /></label>
      <button type="button" aria-label="Next measure" disabled={selectedBeat.occurrence === local.beats.at(-1)?.occurrence} on:click={() => stepMeasure(1)}>›</button>
      <button type="button" aria-label="Previous beat" disabled={section === 0} on:click={() => goToBeat(section - 1)}>‹</button>
      <label>Beat <input type="number" min="1" max={local.beats.filter(({ occurrence }) => occurrence === selectedBeat?.occurrence).length} value={selectedBeat.beat}
        on:change={(event) => {
          goToBeatInMeasure(event.currentTarget.valueAsNumber);
          event.currentTarget.value = String(local!.beats[section].beat);
        }} /></label>
      <button type="button" aria-label="Next beat" disabled={section >= local.beats.length - 1} on:click={() => goToBeat(section + 1)}>›</button>
    </div>
  {:else}
    <label>Preview section
      <select bind:value={section} on:change={changeSection}>
        {#each sections as label, index}<option value={index}>{label}</option>{/each}
      </select>
    </label>
  {/if}
  <p class="muted">
    {local ? "Preview " + Math.round(start) + "–" + Math.round(start + length) + " s" : "Preview from " + Math.round(start) + " s"}
    · Synthesized guide above · Recording below
  </p>
  <div class="waveforms">
    <canvas bind:this={canvas} width="1000" height="180" aria-label="Score and recording waveforms with metronome beat lines"></canvas>
    {#if anchor && !continuous}
      <span class="affected-passage" aria-hidden="true"
        style:left={100 * (Math.max(anchor.affectedFrom, start) - start) / length + "%"}
        style:width={100 * (Math.min(anchor.affectedTo, start + length) - Math.max(anchor.affectedFrom, start)) / length + "%"}></span>
    {/if}
    {#each corrected.filter(({ time }) => time >= start && time < start + length) as mark (mark.key)}
      <span class="timing-mark" title={"Edited timing at " + mark.time.toFixed(2) + " seconds"}
        style:left={100 * (mark.time - start) / length + "%"} aria-hidden="true"></span>
    {/each}
    <span class="cursor" style:left={100 * position / length + "%"} aria-hidden="true"></span>
  </div>
  {#if message}
    <p role="alert">{message}</p>
  {/if}
  {#if previewPending}<p role="status">Warping preview…</p>{/if}
  {#if continuous && !playing}<p role="status">Buffering playback…</p>
  {:else if (!reference || !recording) && !message && !previewPending}
    <p role="status">{recording ? "Preparing synthesized guide…" : "Loading recording waveform…"}</p>
  {:else if reference && recording}
    <button type="button" disabled={continuous} on:click={play}>{playing && !continuous ? "Stop preview" : "Play preview"}</button>
  {/if}
  {#if local}
    <button type="button" on:click={toggleContinuous}>{continuous ? "Pause playback" : "Play through"}</button>
  {/if}
  {#if !local}<label>Base advance (seconds)
    <input type="number" min="-120" max="120" step=".1" value={base / 1000}
      on:change={(event) => {
        if (!Number.isFinite(event.currentTarget.valueAsNumber)) return;
        base = Math.round(Math.max(-120, Math.min(120, event.currentTarget.valueAsNumber)) * 1000);
        rough = fine = 0;
        loadSection();
      }} />
  </label>{/if}
  <label>{local ? "Adjust passage (ms)" : "Coarse adjustment relative to base"}
    <input type="range" disabled={continuous} min={local ? -1500 : -10000} max={local ? 1500 : 10000} step={local ? 20 : 100} value={rough} on:input={(event) => slide(event, true)} />
  </label>
  <label>Fine advance <input type="range" disabled={continuous} min="-100" max="100" step="1" value={fine} on:input={(event) => slide(event, false)} /></label>
  <p>{offset} ms</p>
  <div class="toolbar">
    {#if local}
      <button type="button" class="primary" on:click={dismiss}>Done</button>
      <button type="button" disabled={!offset || continuous} on:click={() => { rough = fine = 0; rememberPoint(); }}>Reset to 0 ms</button>
      {#if local.shared}<span class="muted">Changes apply for everyone when you close the editor.</span>{/if}
    {:else}
      <button type="button" class="primary" on:click={saveTiming}>Save timing</button>
      <button type="button" on:click={dismiss}>Cancel</button>
    {/if}
  </div>
</dialog>

<style>
  .timing-dialog { margin: auto auto .6rem; max-height: 65dvh; }
  .timing-dialog::backdrop { background: #0004; }
  .waveforms { position: relative; margin-block: .6rem; }
  canvas { display: block; width: 100%; height: clamp(5rem, 14vh, 11rem); border: 1px solid var(--line); }
  .cursor { position: absolute; inset-block: 0; width: 1px; background: currentColor; pointer-events: none; }
  .affected-passage { position: absolute; inset-block: 1px; background: color-mix(in srgb, var(--accent) 15%, transparent); pointer-events: none; }
  .timing-navigation { display: flex; flex-wrap: wrap; align-items: end; gap: .35rem; }
  .timing-navigation label { margin: 0; }
  .timing-navigation input { width: 5rem; }
  .timing-certainty { position: sticky; top: 0; background: var(--surface); z-index: 1; }
  .timing-map { position: relative; display: flex; height: 2rem; }
  .confidence-segment { flex-basis: 0; min-width: 0; border-radius: 0; padding: 0; position: relative; }
  .confidence-segment::before { content: ""; position: absolute; inset: auto 0 0; height: calc(var(--confidence) * 100%); background: var(--accent); pointer-events: none; }
  .confidence-segment.low::before { background: var(--secondary); }
  .timing-mark { position: absolute; top: .25rem; width: .5rem; height: .5rem; transform: translateX(-50%) rotate(45deg); background: var(--secondary); outline: 1px solid currentColor; pointer-events: none; }
  label { display: grid; margin-block: .6rem; gap: .3rem; }
</style>
