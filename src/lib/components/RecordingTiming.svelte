<script lang="ts">
  import { onMount, tick } from "svelte";
  import { dismissOnBackdrop } from "$lib/client/dialog";
  import { clickSamples, scheduleClick } from "$lib/client/playback-sounds";
  import { maxRecordingAdvanceMs, minRecordingAdvanceMs, scoreTimeAt, sourceTimeAt, warpPreviewDelta, type LocalTimingPreview, type TapHints, type WarpAnchor, type WarpPoint } from "$lib/score-timing";
  import { alignBeatTaps, calibrateBeatTaps, combineBeatTapRuns, tapRunCountIn, tapScoreTime, type BeatTapRun, type TapCalibration, type TapPlaybackRange } from "$lib/client/beat-taps";
  import { auditionBuffer, auditionTime } from "$lib/client/timing-audition";

  export let name: string;
  export let url: string;
  export let originalUrl: string;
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
  let previewFits: Record<number, number> = {};
  let bufferMap: WarpPoint[] | undefined;
  let submitted = false;
  let openingPanel = local?.openingDraft !== undefined;
  let openingDraft = local?.openingDraft;
  let markerCenter = (openingDraft ?? local?.opening)?.recording ?? 0;
  let originalPlayer: HTMLAudioElement | undefined;
  let originalDuration = 0;
  let openingAudition = false;
  let openingRequest: AbortController | undefined;
  let tapping = false;
  let tapPanel = false;
  let tapRanges: TapPlaybackRange[] = [];
  let tapCountOutput: GainNode | undefined;
  let tapCountingIn = false;
  let tapStarted = 0;
  let tapFrom = 0;
  let tapEnd = 0;
  let tapButton: HTMLButtonElement;
  let captured: number[] = [];
  let runs: BeatTapRun[] = [];
  let activeRun = 0;
  let replaying = false;
  let runHints: TapHints = {};
  let tapRunsApplied = false;
  type TapReplay = { times: number[]; end: number };
  let legacyTapOffsets: Record<number, number> = {};
  let tapHints: TapHints = { ...local?.tapHints };
  let calibration: TapCalibration | undefined;
  let calibrating = false;
  let calibrationTimer: ReturnType<typeof setTimeout> | undefined;
  let calibrationOutput: GainNode | undefined;
  let calibrationBeats: number[] = [];
  let calibrationTaps: number[] = [];
  const calibrationKey = "sheetplayer-tap-calibration";
  let tapSummary = "";
  let continuous = false;
  let continuousRequest: AbortController | undefined;
  let resumeAt: number | undefined;
  let continuousOutput: GainNode | undefined;
  const continuousSources = new Set<AudioBufferSourceNode>();
  type ListeningChunk = { start: number; length: number; reference?: AudioBuffer; recording: AudioBuffer; recordingStart: number };

  let controller: AbortController;

  $: offset = Math.max(minRecordingAdvanceMs, Math.min(maxRecordingAdvanceMs, base + rough + fine));
  $: anchor = local?.beats[section]?.anchor;
  $: review = runs[activeRun];
  $: shownTaps = !tapPanel ? [] : tapping ? captured : review ? replayTimes(review) : [];
  $: selectedBeat = local?.beats[section];
  $: opening = openingDraft === undefined ? local?.opening : openingDraft;
  $: openingBeat = opening && local?.beats[nearestBeat(opening.score)];
  $: beforeOpening = Boolean(opening && selectedBeat && selectedBeat.time <= opening.score);
  $: maxMeasure = local?.beats.reduce((maximum, point) => Math.max(maximum, point.measure), 1) ?? 1;
  $: displayedTime = continuous || playing || tapping
    ? Math.max(0, Math.min(tapping && local?.renderedMap ? scoreTimeAt(local.renderedMap, start + position) : start + position,
        local?.duration ?? Infinity)) : selectedBeat?.time ?? start;
  $: confidence = local?.confidence.map((point) => ({ ...point, fit: previewFits[point.index] ?? point.fit })) ?? [];
  $: certainty = confidence.reduce<WarpAnchor | undefined>((best, point) =>
    !best || Math.abs(point.score - displayedTime) < Math.abs(best.score - displayedTime) ? point : best, undefined)?.fit;
  $: corrected = local?.marks.filter(({ key }) => Boolean(drafts[key])) ?? [];
  $: confidenceParts = confidence.map((point, index, points) => ({
    ...point, from: index ? (points[index - 1].score + point.score) / 2 : 0,
    to: index + 1 < points.length ? (points[index + 1].score + point.score) / 2 : local?.duration ?? point.score
  })) ?? [];

  $: if (canvas && (reference || recording)) draw(continuous || tapping || openingAudition ? 0 : previewDelta(offset, anchor, bufferMap, previewedOffset),
    recordingStart, openingAudition ? 0 : scoreAdvance / 1000, reference, recording, continuous || tapping || openingAudition ? undefined : anchor);

  onMount(() => {
    dialog.showModal();
    if (local?.tapKey) {
      try {
        const cached = JSON.parse(localStorage.getItem(local.tapKey) ?? "{}");
        runs = Array.isArray(cached.runs) ? cached.runs.map((run: BeatTapRun) => ({ ...run, reviewed: true })) : [];
        runHints = cached.runHints ?? {};
        legacyTapOffsets = cached.suggestions ?? {};
        calibration = JSON.parse(localStorage.getItem(calibrationKey) ?? "null") ?? undefined;
        activeRun = Math.max(0, runs.length - 1);
        for (const [key, advance] of Object.entries(legacyTapOffsets)) {
          if (!advance || drafts[Number(key)] !== advance) continue;
          drafts = { ...drafts, [key]: 0 };
          tapHints = { ...tapHints, [key]: { advance, tolerance: 150 } };
        }
      } catch { /* Start a fresh tap history if storage is unreadable. */ }
    }
    restoreSliders();
    loadSection();
    return () => {
      if (tapping) finishTapRun(false);
      finishCalibration(false);
      submitLocalDraft();
      openingRequest?.abort();
      continuousRequest?.abort();
      cancelLocalPreview();
      controller.abort();
      stop();
      void audio?.close();
    };
  });

  function loadSection() {
    openingRequest?.abort();
    openingRequest = undefined;
    openingAudition = false;
    cancelLocalPreview();
    controller?.abort();
    stop();
    message = "";
    reference = recording = undefined;
    bufferMap = local?.renderedMap;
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
    if (point && (!local?.opening || point.score > local.opening.score) &&
        ((drafts[point.index] ?? 0) !== previewedOffset || hintsChanged() || tapRunsApplied)) void loadLocalPreview();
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
      const { bytes, map, fit } = await local.preview(drafts, tapHints, point.index, start, start + length, signal);
      const buffer = await new OfflineAudioContext(1, 1, 22050).decodeAudioData(bytes);
      if (signal.aborted) return;
      recordingStart = start;
      recording = buffer;
      bufferMap = map;
      if (fit) previewFits = Object.fromEntries(fit.map(([index, value]) => [index, value / 100]));
      previewedOffset = advance;
      if (playing) pendingAdvance = advance;
    } catch (error) {
      if (!request.signal.aborted) message = error instanceof Error ? error.message : "Could not warp this preview.";
    } finally {
      if (previewRequest === request) previewPending = false;
    }
  }

  function previewDelta(advance: number, point: WarpAnchor | undefined, rendered: WarpPoint[] | undefined, previous: number) {
    if (!local || !point) return advance / 1000;
    if (!advance && !(local.offsets[point.index] ?? 0)) return 0;
    if (!local.automaticMap || !rendered) return (advance - previous) / 1000;
    return warpPreviewDelta(local.automaticMap, rendered, point.score, advance);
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
    const from = time + (openingAudition ? 0 : scoreAdvance / 1000) - recordingStart + (local ? 0 : advance / 1000);
    if (from >= recording.duration || cursor >= length) return;
    const source = audio.createBufferSource();
    const gain = audio.createGain();
    source.buffer = anchor && !continuous && !openingAudition ? auditionBuffer(audio, recording, recordingStart, anchor,
      previewDelta(advance, anchor, bufferMap, previewedOffset)) : recording;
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
        if (!openingAudition) playCycle();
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
    if (tapping) finishTapRun(false);
    finishCalibration(false);
    continuous = false;
    replaying = false;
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

  async function fetchListeningChunk(from: number, signal: AbortSignal, through: number, original: boolean): Promise<ListeningChunk | undefined> {
    if (!local) return;
    const end = Math.min(original ? tapEnd : local.duration, through);
    if (from >= end - .001) return;
    const clip = new URL(original ? originalUrl : url, window.location.href);
    const first = Math.floor(from);
    clip.searchParams.set("preview", first + "," + Math.ceil(end - first));
    if (new Audio().canPlayType('audio/ogg; codecs="opus"')) clip.searchParams.set("codec", "opus");
    const reference = original ? undefined : renderReference(from, end, signal);
    const recording = (async () => {
      const response = await fetch(clip, { signal });
      if (!response.ok) throw new Error("Could not load this part of the recording.");
      return { buffer: await new OfflineAudioContext(1, 1, 22050).decodeAudioData(await response.arrayBuffer()),
        start: Number(response.headers.get("x-sheetplayer-preview-start") ?? 0) };
    })();
    const [guide, take] = await Promise.all([reference, recording]);
    const length = original ? Math.min(end, take.start + take.buffer.duration) - from : end - from;
    if (length <= .001) return;
    return { start: from, length, reference: guide, recording: take.buffer, recordingStart: take.start };
  }

  function scheduleChunk(chunk: ListeningChunk, when: number, tapRun: boolean, replay?: TapReplay) {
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
    playBuffer(chunk.recording, tapRun || replay ? 1 : takeLevel, Math.max(0, chunk.start - chunk.recordingStart));
    if (tapRun) {
      tapRanges.push({ when, score: chunk.start, length: chunk.length });
      return;
    }
    if (replay) {
      for (const time of replay.times) {
        if (time >= chunk.start && time < chunk.start + chunk.length) {
          scheduleClick(audio, clickSamples("wood", true, audio.sampleRate), .55, when + time - chunk.start, continuousOutput);
        }
      }
      return;
    }
    if (chunk.reference) playBuffer(chunk.reference, .45);
    for (const { time, accent } of local.beatsIn(chunk.start, chunk.start + chunk.length)) {
      scheduleClick(audio, clickSamples("wood", accent, audio.sampleRate), .55, when + time - chunk.start, continuousOutput);
    }
  }

  async function playThroughChunk(from: number, signal: AbortSignal, tapRun = false, replay?: TapReplay) {
    const fetchNext = (position: number) =>
      fetchListeningChunk(position, signal, Math.min(position + 16, replay?.end ?? Infinity), tapRun);
    if (!tapRun) resumeAt = from;
    const fail = (error: unknown) => {
      if (signal.aborted) return;
      if (tapRun) finishTapRun();
      else goToBeat(nearestBeat(start + position));
      message = error instanceof Error ? error.message : "Could not continue playback.";
    };
    const activate = (chunk: ListeningChunk, when: number) => {
      ({ start, length, reference, recording, recordingStart } = chunk);
      beats = tapRun ? [] : local!.beatsIn(start, start + length);
      playing = true;
      const boundary = when + length;
      const end = start + length;
      let next: { chunk: ListeningChunk; when: number } | undefined;
      let finished = false;
      const exhausted = tapRun && end < Math.min(start + 16, tapEnd) - .001;
      void (exhausted ? Promise.resolve(undefined) : fetchNext(end)).then((upcoming) => {
        if (signal.aborted) return;
        if (!upcoming) {
          finished = true;
          return;
        }
        // Preloaded chunks share the same audio clock and meet at the scheduled boundary.
        const nextStart = Math.max(boundary, audio.currentTime + .025);
        scheduleChunk(upcoming, nextStart, tapRun, replay);
        next = { chunk: upcoming, when: nextStart };
      }).catch(fail);
      const frame = () => {
        if (signal.aborted) return;
        position = Math.max(0, Math.min(length, audio.currentTime - when));
        if (tapRun) tapCountingIn = audio.currentTime < tapStarted;
        if (next && audio.currentTime >= next.when) {
          activate(next.chunk, next.when);
          return;
        }
        if (audio.currentTime >= boundary) {
          if (finished) {
            if (tapRun) finishTapRun();
            else goToBeat(nearestBeat(end));
            return;
          }
          playing = false;
          if (!tapRun) resumeAt = end;
        }
        animation = requestAnimationFrame(frame);
      };
      animation = requestAnimationFrame(frame);
    };

    try {
      const chunk = await fetchNext(from);
      if (signal.aborted) return;
      if (!chunk) {
        if (tapRun) finishTapRun();
        else goToBeat(nearestBeat(from));
        return;
      }
      continuousOutput = audio.createGain();
      continuousOutput.connect(audio.destination);
      let when = audio.currentTime + .035;
      if (tapRun && local) {
        const map = local.renderedMap;
        const scoreFrom = map ? scoreTimeAt(map, from) : from;
        const [first, second] = local.beatsIn(scoreFrom - .001, local.duration);
        const { clicks, recordingDelay } = tapRunCountIn(from,
          first && map ? sourceTimeAt(map, first.time) : first?.time,
          second && map ? sourceTimeAt(map, second.time) : second?.time);
        tapStarted = when + recordingDelay;
        tapCountOutput = audio.createGain();
        tapCountOutput.connect(audio.destination);
        tapCountingIn = true;
        for (const [beat, delay] of clicks.entries()) {
          scheduleClick(audio, clickSamples("wood", beat === 0, audio.sampleRate), .55, when + delay, tapCountOutput);
        }
        when = tapStarted;
        void tick().then(() => { if (!signal.aborted) tapButton?.focus(); });
      }
      scheduleChunk(chunk, when, tapRun, replay);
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

  function storeTapRuns() {
    if (local?.tapKey) localStorage.setItem(local.tapKey, JSON.stringify({ runs, suggestions: legacyTapOffsets, runHints }));
  }

  async function startTapRun() {
    if (!local || tapping || continuous) return;
    cancelLocalPreview();
    controller.abort();
    stop();
    controller = new AbortController();
    const signal = controller.signal;
    tapping = true;
    tapStarted = Infinity;
    captured = [];
    tapSummary = "";
    tapRanges = [];
    const map = local.renderedMap;
    const selectedTime = selectedBeat?.time ?? start;
    tapFrom = Math.max(0, map ? sourceTimeAt(map, selectedTime) : selectedTime);
    tapEnd = map ? sourceTimeAt(map, local.duration) : local.duration;
    audio ??= new AudioContext();
    try {
      await audio.resume();
      if (!signal.aborted) void playThroughChunk(tapFrom, signal, true);
    } catch (error) {
      if (!signal.aborted) {
        finishTapRun();
        message = error instanceof Error ? error.message : "Could not start a tap run.";
      }
    }
  }

  function outputTime(event: Event) {
    const clock = audio.getOutputTimestamp?.();
    return clock?.performanceTime && clock.contextTime !== undefined
      ? clock.contextTime + (event.timeStamp - clock.performanceTime) / 1000 : audio.currentTime;
  }

  async function startCalibration() {
    stop();
    calibrating = true;
    calibrationBeats = [];
    calibrationTaps = [];
    tapSummary = "";
    audio ??= new AudioContext();
    try {
      await audio.resume();
      if (!calibrating) return;
      const start = audio.currentTime + .45;
      calibrationOutput = audio.createGain();
      calibrationOutput.connect(audio.destination);
      calibrationBeats = Array.from({ length: 8 }, (_, i) => start + (i + 2) * .6);
      for (let i = 0; i < 10; i++) {
        const when = start + i * .6;
        scheduleClick(audio, clickSamples("wood", i < 2, audio.sampleRate), .55, when, calibrationOutput);
      }
      void tick().then(() => { if (calibrating) tapButton?.focus(); });
      calibrationTimer = setTimeout(() => finishCalibration(), 6500);
    } catch {
      finishCalibration(false);
      tapSummary = "Could not start the calibration metronome.";
    }
  }

  function finishCalibration(save = true) {
    if (!calibrating) return;
    calibrating = false;
    clearTimeout(calibrationTimer);
    calibrationOutput?.disconnect();
    calibrationOutput = undefined;
    if (!save) return;
    const result = calibrateBeatTaps(calibrationBeats, calibrationTaps);
    if (!result) {
      tapSummary = "Tap at least four beats after the two count-in clicks.";
      return;
    }
    calibration = result;
    localStorage.setItem(calibrationKey, JSON.stringify(result));
    tapSummary = "Calibration saved.";
  }

  function recordTap(event: Event) {
    if (calibrating) {
      if (!calibrationBeats.length || calibrationTaps.length >= 24) return;
      const time = outputTime(event);
      if (time >= calibrationBeats[0] - .35) calibrationTaps = [...calibrationTaps, time];
      return;
    }
    if (!tapping) return;
    const time = tapScoreTime(tapRanges, outputTime(event));
    if (time !== undefined) captured = [...captured, time];
  }

  function finishTapRun(reload = true) {
    if (!tapping || !local) return;
    tapping = false;
    tapCountingIn = false;
    tapCountOutput?.disconnect();
    tapCountOutput = undefined;
    const last = Math.min(tapEnd, tapScoreTime(tapRanges, audio?.currentTime ?? 0, true) ?? tapFrom);
    tapRanges = [];
    stop();
    if (captured.length) {
      const rendered = local.renderedMap, automatic = local.automaticMap;
      const from = rendered ? scoreTimeAt(rendered, tapFrom) : tapFrom;
      const until = rendered ? scoreTimeAt(rendered, last) : last;
      const expected = local.beats.filter(({ time }) => time >= from - .001 && time < until)
        .map(({ time, measure, beat, anchor }) => ({ time, key: anchor.index, label: measure + "." + beat }));
      const adjusted = captured.map((time) => time - (calibration?.bias ?? 0) / 1000);
      const baselineTaps = automatic ? adjusted.map((time) => scoreTimeAt(automatic, time)) : adjusted;
      const matchingTaps = rendered ? adjusted.map((time) => scoreTimeAt(rendered, time)) : adjusted;
      const taps = rendered ? captured.map((time) => scoreTimeAt(rendered, time)) : captured;
      runs = [...runs, { beats: expected, taps, baselineTaps, sourceTaps: captured, from, until,
        matches: alignBeatTaps(expected, matchingTaps), added: {}, reviewed: true, tolerance: calibration?.tolerance }];
      activeRun = runs.length - 1;
      storeTapRuns();
    }
    if (reload) loadSection();
  }

  function replayTimes(run: BeatTapRun) {
    const rendered = local?.renderedMap;
    return rendered && run.sourceTaps ? run.sourceTaps.map((time) => scoreTimeAt(rendered, time)) : run.taps;
  }

  async function replayTapRun() {
    if (!local || !review) return;
    if (replaying) {
      goToBeat(nearestBeat(start + position));
      return;
    }
    const times = replayTimes(review);
    const from = Math.max(0, Math.min(review.from ?? review.beats[0]?.time ?? times[0], times[0]));
    const end = Math.min(local.duration, Math.max(review.until ?? from, times.at(-1)! + .25));
    if (!(end > from)) return;
    stop();
    cancelLocalPreview();
    controller.abort();
    controller = new AbortController();
    continuousRequest = controller;
    const signal = controller.signal;
    continuous = replaying = true;
    audio ??= new AudioContext();
    try {
      await audio.resume();
      if (!signal.aborted) void playThroughChunk(from, signal, false, { times, end });
    } catch {
      if (!signal.aborted) {
        goToBeat(nearestBeat(from));
        message = "Could not replay this tap run.";
      }
    }
  }

  function deleteTapRun() {
    runs = runs.filter((_, index) => index !== activeRun);
    activeRun = Math.max(0, Math.min(activeRun, runs.length - 1));
    if (Object.keys(runHints).length) useTapRuns();
    storeTapRuns();
  }

  function useTapRuns() {
    const combined = combineBeatTapRuns(runs);
    const manual = local?.marks.filter(({ key }) => Boolean(drafts[key]) && drafts[key] !== legacyTapOffsets[key]) ?? [];
    const selected: typeof combined = [];
    for (const point of combined.sort((a, b) => b.count - a.count || Math.abs(b.advance) - Math.abs(a.advance))) {
      const current = local?.renderedMap && local.automaticMap
        ? (scoreTimeAt(local.automaticMap, sourceTimeAt(local.renderedMap, point.time)) - point.time) * 1000 : 0;
      if ((Math.abs(point.advance - current) < 50 && !tapHints[point.key] && !legacyTapOffsets[point.key]) ||
          point.disagreement > 200 ||
          manual.some((mark) => Math.abs(point.time - mark.time) < 1.5) ||
          selected.some((mark) => Math.abs(point.time - mark.time) < 1.5)) continue;
      selected.push(point);
    }
    const kept = { ...tapHints };
    for (const [key, hint] of Object.entries(runHints)) {
      if (kept[Number(key)]?.advance === hint.advance && kept[Number(key)]?.tolerance === hint.tolerance) delete kept[Number(key)];
    }
    runHints = Object.fromEntries(selected.map(({ key, advance, tolerance }) => [key, { advance, tolerance }]));
    tapHints = { ...kept, ...runHints };
    tapRunsApplied ||= selected.length > 0;
    storeTapRuns();
    for (const { key } of selected) {
      if (drafts[key] && drafts[key] === legacyTapOffsets[key]) drafts = { ...drafts, [key]: 0 };
    }
    local?.remember(drafts);
    tapSummary = selected.length ? "Previewing tap guidance. Done applies it to the full recording." : "No new suggestions above 50 ms.";
    if (selected.length) goToBeat(nearestBeat(selected[0].time));
    else loadSection();
  }

  function slide(event: Event, coarse: boolean) {
    const value = Number((event.currentTarget as HTMLInputElement).value);
    if (coarse) rough = value;
    else fine = value;
    if (local) rememberPoint();
    else if (playing) pendingAdvance = Math.max(minRecordingAdvanceMs, Math.min(maxRecordingAdvanceMs, base + rough + fine));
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

  function hintsChanged() {
    return JSON.stringify(tapHints) !== JSON.stringify(local?.tapHints ?? {});
  }

  function setOpening(score: number, recording: number, recenter = true) {
    if (!Number.isFinite(recording) || recording < 0 || recording >= originalDuration) return;
    openingRequest?.abort();
    openingRequest = undefined;
    stop();
    openingDraft = { score, recording };
    if (recenter) markerCenter = recording;
    local?.rememberOpening(openingDraft);
    message = "";
  }

  function toggleOpeningPanel() {
    originalPlayer?.pause();
    openingPanel = !openingPanel;
    loadSection();
  }

  function formatRecordingPoint(seconds: number) {
    const tenth = Math.round(seconds * 10);
    return Math.floor(tenth / 600) + ":" + ((tenth % 600) / 10).toFixed(1).padStart(4, "0");
  }

  async function auditionOpening() {
    if (!local) return;
    if (openingRequest || (openingAudition && playing)) {
      loadSection();
      return;
    }
    originalPlayer?.pause();
    controller.abort();
    cancelLocalPreview();
    stop();
    const request = new AbortController();
    openingRequest = request;
    message = "";
    const from = opening && opening.score > 28 ? Math.max(0, opening.score - 4) : 0;
    const end = Math.min(local.duration, Math.max(from + 12, (opening?.score ?? 0) + 8));
    try {
      audio ??= new AudioContext();
      await audio.resume();
      request.signal.throwIfAborted();
      const [guide, bytes] = await Promise.all([
        renderReference(from, end, request.signal),
        local.previewOpening(drafts, tapHints, opening ?? null, from, end, request.signal)
      ]);
      const buffer = await new OfflineAudioContext(1, 1, 22050).decodeAudioData(bytes);
      if (request.signal.aborted) return;
      controller = request;
      start = from;
      length = end - from;
      beats = local.beatsIn(from, end);
      reference = guide;
      recording = buffer;
      recordingStart = from;
      openingAudition = true;
      playCycle();
    } catch (error) {
      if (!request.signal.aborted) message = error instanceof Error ? error.message : "Could not preview the recording start.";
    } finally {
      if (openingRequest === request) openingRequest = undefined;
    }
  }

  function submitLocalDraft() {
    if (!submitted && local && (openingDraft !== undefined || tapRunsApplied || hintsChanged() ||
        Object.entries(drafts).some(([index, value]) => value !== (local?.offsets[Number(index)] ?? 0)))) {
      submitted = true;
      local.save(drafts, tapHints, openingDraft);
    }
  }

  function dismiss() {
    openingRequest?.abort();
    originalPlayer?.pause();
    if (tapping) finishTapRun(false);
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
      <p class="muted">Bar height shows the fit of the current timing. Diamonds mark manual corrections.</p>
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
  {#if local && selectedBeat}
    <button type="button" aria-expanded={openingPanel} disabled={tapping || calibrating || continuous}
      on:click={toggleOpeningPanel}>{opening ? "Adjust recording start" : "Fix where the recording starts"}</button>
    {#if openingPanel}
      <section class="opening-panel" aria-label="Recording start">
        <p>Choose the measure and beat above, then find the matching sound in the original recording.</p>
        <audio bind:this={originalPlayer} src={originalUrl} controls preload="metadata" aria-label="Original recording"
          on:loadedmetadata={(event) => {
            originalDuration = event.currentTarget.duration;
            if (opening && opening.recording < originalDuration) event.currentTarget.currentTime = opening.recording;
          }}
          on:play={() => { openingRequest?.abort(); openingRequest = undefined; stop(); }}></audio>
        <button type="button" disabled={!Number.isFinite(originalDuration) || !originalDuration}
          on:click={() => setOpening(selectedBeat!.time, originalPlayer?.currentTime ?? 0)}>Use this point</button>
        {#if opening && openingBeat}
          <p>Play from <strong>{formatRecordingPoint(opening.recording)}</strong> at <strong>measure {openingBeat.measure}, beat {openingBeat.beat}</strong>.</p>
          {#if Number.isFinite(originalDuration) && originalDuration > 0}
            <label>Fine-tune recording start
              <input type="range" min={Math.max(0, markerCenter - 1)}
                max={Math.min(originalDuration, markerCenter + 1)} step=".01" value={opening.recording}
                on:change={(event) => {
                  originalPlayer?.pause();
                  const time = event.currentTarget.valueAsNumber;
                  if (originalPlayer) originalPlayer.currentTime = time;
                  setOpening(opening!.score, time, false);
                }} />
            </label>
          {/if}
        {/if}
        <div class="toolbar">
          <button type="button" disabled={!opening && openingDraft !== null}
            on:click={auditionOpening}>{openingRequest ? "Cancel preview" : openingAudition && playing ? "Stop preview"
              : opening && opening.score > 28 ? "Preview around the start" : "Preview from the beginning"}</button>
          {#if opening}
            <button type="button" on:click={() => { originalPlayer?.pause(); openingDraft = null; local?.rememberOpening(null); loadSection(); }}>Use automatic start</button>
          {/if}
        </div>
        {#if openingRequest}<p role="status">Preparing start preview…</p>{/if}
      </section>
    {/if}
  {/if}
  <p class="muted">
    {local ? "Preview " + Math.round(start) + "–" + Math.round(start + length) + " s" : "Preview from " + Math.round(start) + " s"}
    · Synthesized guide above · Recording below
  </p>
  <div class="waveforms">
    <canvas bind:this={canvas} width="1000" height="180" aria-label="Score and recording waveforms with metronome beat lines"></canvas>
    {#if anchor && !continuous && !tapping && !openingAudition}
      <span class="affected-passage" aria-hidden="true"
        style:left={100 * (Math.max(anchor.affectedFrom, start) - start) / length + "%"}
        style:width={100 * (Math.min(anchor.affectedTo, start + length) - Math.max(anchor.affectedFrom, start)) / length + "%"}></span>
    {/if}
    {#each corrected.filter(({ time }) => time >= start && time < start + length) as mark (mark.key)}
      <span class="timing-mark" title={"Edited timing at " + mark.time.toFixed(2) + " seconds"}
        style:left={100 * (mark.time - start) / length + "%"} aria-hidden="true"></span>
    {/each}
    {#each shownTaps.filter((time) => time >= start && time < start + length) as time}
      <span class="tap-line" style:left={100 * (time - start) / length + "%"} aria-hidden="true"></span>
    {/each}
    <span class="cursor" style:left={100 * position / length + "%"} aria-hidden="true"></span>
  </div>
  {#if message}
    <p role="alert">{message}</p>
  {/if}
  {#if previewPending}<p role="status">Warping preview…</p>{/if}
  {#if !openingPanel && continuous && !playing}<p role="status">Buffering playback…</p>
  {:else if (!reference || !recording) && !message && !previewPending}
    <p role="status">{recording ? "Preparing synthesized guide…" : "Loading recording waveform…"}</p>
  {:else if !openingPanel && reference && recording}
    <button type="button" disabled={continuous || tapping || calibrating} on:click={play}>{playing && !continuous ? "Stop preview" : "Play preview"}</button>
  {/if}
  {#if local && !openingPanel}
    <button type="button" disabled={tapping || calibrating} on:click={toggleContinuous}>{continuous ? "Pause playback" : "Play through"}</button>
    <button type="button" disabled={tapping || continuous || calibrating} aria-pressed={tapPanel} on:click={() => { tapPanel = !tapPanel; }}>Beat taps</button>
    {#if tapPanel}
      <section class="tap-review" aria-label="Beat tap runs">
        <p class="muted">Tap along to the original recording from the selected beat to the end of the piece, or press Finish run to stop early. If a passage needs work, record another run there. Calibrate to the metronome to account for consistent early or late taps.</p>
        {#if tapping || calibrating}
          <button type="button" class="primary tap-beat" disabled={calibrating ? !calibrationBeats.length : !Number.isFinite(tapStarted)} bind:this={tapButton}
            on:pointerdown={(event) => { if (event.isPrimary && event.button === 0) recordTap(event); }}
            on:keydown={(event) => {
              if (event.key !== " " && event.key !== "Enter") return;
              event.preventDefault();
              if (!event.repeat) recordTap(event);
            }}
            on:click={(event) => { if (event.detail === 0) recordTap(event); }}>
            Tap beat
            <span aria-hidden="true">Space or Enter</span>
          </button>
        {/if}
        <div class="toolbar">
          {#if tapping || calibrating}
            {#if calibrating}
              <button type="button" on:click={() => finishCalibration(false)}>Cancel calibration</button>
              <span>{calibrationTaps.length} taps · Tap after two count-in clicks</span>
            {:else}
              <button type="button" on:click={() => finishTapRun()}>Finish run</button>
              <span>{!Number.isFinite(tapStarted) ? "Preparing recording…" : tapCountingIn ? "Count-in…" : !playing ? "Buffering recording…" : captured.length + (captured.length === 1 ? " tap" : " taps")}</span>
            {/if}
          {:else}
            <button type="button" disabled={continuous} on:click={startCalibration}>{calibration ? "Recalibrate taps" : "Calibrate taps"}</button>
            <button type="button" disabled={continuous} on:click={startTapRun}>Record tap run</button>
            <button type="button" disabled={continuous || !runs.some(({ reviewed }) => reviewed)} on:click={useTapRuns}>Use tap runs</button>
            {#if Object.keys(tapHints).length}
              <button type="button" disabled={continuous} on:click={() => { tapHints = {}; runHints = {}; storeTapRuns(); loadSection(); }}>Clear tap guidance</button>
            {/if}
          {/if}
        </div>
        {#if tapSummary}<p role="status">{tapSummary}</p>{/if}
        {#if calibration && !calibrating}<p class="muted">Calibration: {calibration.bias} ms bias · ±{calibration.tolerance} ms tolerance.</p>{/if}
        {#if review && !tapping && !calibrating}
          <label>Tap run
            <select bind:value={activeRun} disabled={continuous} on:change={(event) => {
              const run = runs[Number(event.currentTarget.value)];
              if (run?.taps.length) goToBeat(nearestBeat(replayTimes(run)[0]));
            }}>
              {#each runs as run, index}<option value={index}>Run {index + 1} · {run.beats[0]?.label ?? "—"} to {run.beats.at(-1)?.label ?? "—"}</option>{/each}
            </select>
          </label>
          <div class="toolbar">
            <button type="button" disabled={continuous && !replaying} on:click={replayTapRun}>{replaying ? "Stop replay" : "Play taps over recording"}</button>
            <button type="button" disabled={continuous} on:click={deleteTapRun}>Delete run</button>
          </div>
        {/if}
      </section>
    {/if}
  {/if}
  {#if !local}<label>Base advance (seconds)
    <input type="number" min={minRecordingAdvanceMs / 1000} max={maxRecordingAdvanceMs / 1000} step=".1" value={base / 1000}
      on:change={(event) => {
        if (!Number.isFinite(event.currentTarget.valueAsNumber)) return;
        base = Math.max(minRecordingAdvanceMs, Math.min(maxRecordingAdvanceMs, Math.round(event.currentTarget.valueAsNumber * 1000)));
        rough = fine = 0;
        loadSection();
      }} />
  </label>{/if}
  {#if !openingPanel}
    <label>{local ? "Adjust passage (ms)" : "Coarse adjustment relative to base"}
      <input type="range" disabled={beforeOpening || continuous || tapping || calibrating} min={local ? -1500 : -10000} max={local ? 1500 : 10000} step={local ? 20 : 100} value={rough} on:input={(event) => slide(event, true)} />
    </label>
    <label>Fine advance <input type="range" disabled={beforeOpening || continuous || tapping || calibrating} min="-100" max="100" step="1" value={fine} on:input={(event) => slide(event, false)} /></label>
    <p>{offset} ms</p>
  {/if}
  <div class="toolbar">
    {#if local}
      <button type="button" class="primary" on:click={dismiss}>Done</button>
      {#if !openingPanel}<button type="button" disabled={!offset || beforeOpening || continuous || tapping || calibrating} on:click={() => { rough = fine = 0; rememberPoint(); }}>Reset to 0 ms</button>{/if}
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
  .opening-panel { border-block: 1px solid var(--line); margin-block: .6rem; padding-block: .5rem; }
  .opening-panel audio { display: block; width: 100%; margin-block: .5rem; }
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
  .tap-review { border-block: 1px solid var(--line); padding-block: .5rem; margin-block: .5rem; }
  .tap-beat { display: block; width: 100%; min-height: 6.875rem; margin-block: .65rem; font-size: 1.55rem; font-weight: 650; touch-action: manipulation; }
  .tap-beat span { display: none; font-size: .95rem; font-weight: 400; }
  @media (hover: hover) and (pointer: fine) {
    .tap-beat span { display: block; }
  }
  .tap-line { position: absolute; inset-block: 0; width: 2px; background: var(--secondary); pointer-events: none; }
  label { display: grid; margin-block: .6rem; gap: .3rem; }
</style>
