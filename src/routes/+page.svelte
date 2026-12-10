<script lang="ts">
  import { replaceState } from "$app/navigation";
  import { onMount, tick } from "svelte";
  import type { AlphaTabApi, model } from "@coderline/alphatab";
  import type { PageData } from "./$types";
  import type { AudioSource, Score, Settings } from "$lib/types";
  import { BrowserSettings } from "$lib/client/settings-sync";
  import { RecordedVoiceEngine } from "$lib/client/audio-engine";
  import { renderListeningMix, scoreSecondsAtTick } from "$lib/client/background-listening";
  import { SystemFollow } from "$lib/client/system-follow";
  import { PitchPreview } from "$lib/client/pitch-preview";
  import { invertNotation } from "$lib/client/invert-notation";
  import AccentColor from "$lib/components/AccentColor.svelte";
  import { selectionRange, singingTrackIndexes, singingVoices, transportTime, voiceId } from "$lib/client/rehearsal";

  export let data: PageData;

  let settings: Settings = data.initialSettings;
  let scores: Score[] = [];
  let selected: Score | null = null;
  let query = "";
  let catalogLoading = true;
  let catalogError = "";
  let scoreLoading = false;
  let scoreError = "";
  let openNotice = "";
  let jumpMeasure = 1;
  let audioError = "";
  let settingsError = "";
  let settingsOpen = false;
  let singingPart = "";
  let catalogOpen = false;
  let mixerOpen = false;
  let outputVolume = 0.75;
  let teachMeAdvance = 0;
  let scoreHost: HTMLDivElement;
  let player: HTMLElement;
  let playerHeading: HTMLHeadingElement;
  let filter: HTMLInputElement;
  let renderer: AlphaTabApi | null = null;
  let engine: RecordedVoiceEngine | null = null;
  let request: AbortController | null = null;
  let tracks: model.Track[] = [];
  let ready = false;
  let playing = false;
  let preparing = false;
  let playAttempt = 0;
  let backgroundListening = false;
  let listeningAbort: AbortController | undefined;
  let listening: { audio: HTMLAudioElement; key: string; url: string; start: number } | undefined;
  let listeningFrame = 0;
  let listeningFrameTime = 0;
  let seekFrame = 0;
  let revealScrub = false;
  let seekTarget = 0;
  let followObserver: ResizeObserver | undefined;
  let lastFollowMeasure = -1;
  const systemFollow = new SystemFollow();
  let current = 0;
  let duration = 0;
  let speed = settings.tempo / 100;
  let zoom = 100;
  let followMode: "off" | "regular" | "smooth" = "regular";
  let metronome = false;
  let countIn = false;
  let loop = false;
  let loopOpen = false;
  let loopStart = 1;
  let loopEnd = 1;
  let loopStartTick: number | null = null;
  let loopEndTick: number | null = null;
  let measureCount = 0;
  let loopError = "";
  let pickLoop: "start" | "end" | null = null;
  let pickedStart = 1;
  let currentMeasure = 1;
  let notationPart = "all";
  const pitchPreview = new PitchPreview();
  let fullscreen = false;
  let sync: BrowserSettings | undefined;
  let pairingBusy = false;
  let pairingCode = "";
  let enteredCode = "";
  let pairingMessage = "";
  let devices: { id: string; added: number; current: boolean }[] = [];
  let theme = "system";
  let systemDark = false;
  let invertScore = false;
  const notationColors = {
    mainGlyphColor: "#000000",
    secondaryGlyphColor: "#534537",
    scoreInfoColor: "#000000",
    barSeparatorColor: "#36281e",
    staffLineColor: "#76685b",
    barNumberColor: "#873f29"
  };
  const defaultAccent = "#5c2483";
  const defaultSecondary = "#ef7e01";
  let accent = defaultAccent;
  let secondaryAccent = defaultSecondary;
  $: accentInk = contrastingInk(accent);
  $: if (typeof document !== "undefined") document.documentElement.style.setProperty("--theme-accent", accent);

  function contrastingInk(hex: string): string {
    const linear = [1, 3, 5].map((offset) => {
      const channel = parseInt(hex.slice(offset, offset + 2), 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    const luminance = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
    return luminance > Math.sqrt(0.05 * 1.05) - 0.05 ? "#000" : "#fff";
  }
  const themeColors = { light: "#f5ecda", dark: "#13081c", amoled: "#000000" };
  let activeTheme: keyof typeof themeColors;
  $: activeTheme = theme === "amoled" ? "amoled" : theme === "dark" || (theme === "system" && systemDark) ? "dark" : "light";
  let transpose = 0;
  let horizontal = false;

  $: visibleScores = scores.filter((score) => score.name.toLowerCase().includes(query.trim().toLowerCase()));
  $: hasStems = Boolean(selected && Object.keys(selected.audioTracks ?? {}).length);

  const title = (score: Score) => score.name.replace(/\.[^.]+$/, "");
  const trackKey = (track: model.Track) => voiceId(track.name, track.index);
  const preference = (track: model.Track) => `${selected?.id}:${track.index}:${trackKey(track)}`;

  function sourceFor(track: model.Track): AudioSource {
    const source = settings.voiceMixes[preference(track)] ?? settings.voiceMixes[trackKey(track)] ?? settings.globalAudioSource;
    return source === "recorded" && (transpose !== 0 || !selected?.audioTracks?.[trackKey(track)]) ? "virtual" : source;
  }

  function flagEnabled(track: model.Track, flag: "mutedVoices" | "emphasizedVoices", preferences: Settings): boolean {
    const key = preference(track);
    const alias = trackKey(track);
    return preferences[flag].includes(key) || preferences[flag].includes(alias)
      || (flag === "mutedVoices" && (preferences.voiceMixes[key] ?? preferences.voiceMixes[alias]) === "muted");
  }

  function isSilenced(track: model.Track) {
    return (soloPart !== null && soloPart !== track.index) || flagEnabled(track, "mutedVoices", settings);
  }

  function audibleLevel(track: model.Track): number {
    const emphasized = tracks.some((part) => flagEnabled(part, "emphasizedVoices", settings));
    if (isSilenced(track)) return 0;
    const volume = settings.voiceVolumes[preference(track)] ?? settings.voiceVolumes[trackKey(track)] ?? 1;
    return emphasized && !flagEnabled(track, "emphasizedVoices", settings) ? volume * 0.18 : volume;
  }

  let recordedLevels: Record<string, number> = {};
  const synthLevels = new Map<number, number>();
  let alphaTabModule: Promise<typeof import("@coderline/alphatab")> | undefined;

  function loadNotationEngine() {
    return alphaTabModule ??= import("@coderline/alphatab").catch((error) => {
      alphaTabModule = undefined;
      throw error;
    });
  }

  function prepareNotation() {
    void loadNotationEngine().catch(() => undefined);
  }

  function applyMix() {
    recordedLevels = {};
    for (const track of tracks) {
      const mode = sourceFor(track);
      const volume = audibleLevel(track);
      const synth = mode === "virtual" ? volume : 0;
      if (synthLevels.get(track.index) !== synth) {
        renderer?.changeTrackVolume([track], synth);
        synthLevels.set(track.index, synth);
      }
      if (mode === "recorded") recordedLevels[trackKey(track)] = volume;
    }
    if (renderer && ready) renderer.masterVolume = outputVolume * 0.45;
    engine?.mix(recordedLevels, outputVolume);
    if (renderer) paintStaffHighlights(renderer);
  }

  async function loadCatalog(restoreSelection = false) {
    catalogLoading = true;
    try {
      const response = await fetch("/api/catalog");
      if (!response.ok) throw new Error("The catalog is unavailable. Try again.");
      const result = await response.json();
      scores = result.scores;
      catalogError = result.error ?? "";
      if (restoreSelection) {
        const id = new URL(location.href).searchParams.get("score");
        const match = scores.find((score) => score.id === id);
        if (match) void loadScore(match, true);
        else if (id && !catalogError) catalogError = "This score is no longer in the catalog.";
      }
    } catch (error) {
      catalogError = error instanceof Error ? error.message : "The catalog is unavailable.";
    } finally {
      catalogLoading = false;
    }
  }

  async function loadScore(score: Score, reveal = false) {
    request?.abort();
    followObserver?.disconnect();
    cancelAnimationFrame(seekFrame);
    seekFrame = 0;
    revealScrub = false;
    playAttempt++;
    clearListening();
    renderer?.destroy();
    engine?.destroy();
    renderer = null;
    const nextEngine = new RecordedVoiceEngine((message) => {
      if (engine === nextEngine) audioError = message;
    });
    engine = nextEngine;
    const controller = new AbortController();
    request = controller;
    selected = score;
    teachMeAdvance = Number(localStorage.getItem("sheetplayer-teachme-timing:" + score.id)) || 0;
    catalogOpen = mixerOpen = loopOpen = false;
    pitchPreview.stop();
    currentMeasure = 1;
    lastFollowMeasure = -1;
    systemFollow.reset();
    pickLoop = null;
    loopStartTick = loopEndTick = null;
    scoreLoading = true;
    scoreError = audioError = loopError = openNotice = "";
    ready = playing = preparing = loop = false;
    current = duration = measureCount = 0;
    tracks = [];
    notationPart = "all";
    soloPart = null;
    synthLevels.clear();
    transpose = 0;
    const url = new URL(location.href);
    url.searchParams.set("score", score.id);
    replaceState(url, {});
    if (reveal) {
      await tick();
      if (controller.signal.aborted) return;
      playerHeading.focus({ preventScroll: true });
      if (matchMedia("(max-width: 720px)").matches) window.scrollTo(0, 0);
    }

    try {
      const [alphaTab, response] = await Promise.all([
        loadNotationEngine(),
        fetch(`/api/scores/${score.id}/musicxml`, { signal: controller.signal }),
        tick()
      ]);
      if (!response.ok) {
        const body = await response.json().catch(() => undefined);
        throw new Error(body?.message ?? "The score could not be opened.");
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (controller.signal.aborted) return;
      const parsed = alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes);
      const api = new alphaTab.AlphaTabApi(scoreHost, {
        core: { fontDirectory: "/font/", enableLazyLoading: true },
        display: {
          scale: zoom / 100,
          layoutMode: horizontal || followMode === "smooth" ? "horizontal" : "page",
          resources: notationColors
        },
        player: {
          playerMode: "enabledsynthesizer", soundFont: "/soundfont/sonivox.sf2",
          scrollElement: scoreHost, scrollMode: "off",
          enablePlaybackRangeSelection: false, resetPlaybackRangeOnClick: false,
          nativeBrowserSmoothScroll: false, enableCursor: true
        }
      });
      renderer = api;
      followObserver = new ResizeObserver(() => {
        if (followMode === "smooth" && updateFollowOffset() && api.score) {
          api.updateSettings();
          api.render();
        }
      });
      followObserver.observe(scoreHost);
      updateFollowOffset();
      scoreHost.addEventListener("click", (event) => {
        if (event.button !== 0) return;
        const surface = scoreHost.querySelector(".at-surface");
        if (!surface) return;
        const bounds = surface.getBoundingClientRect();
        const x = event.clientX - bounds.left;
        const y = event.clientY - bounds.top;
        if (!pickLoop) {
          const note = noteAtPoint(api, x, y);
          if (note) playPitchReferences([note.realValue + transpose]);
          return;
        }
        const bar = api.boundsLookup?.staffSystems.flatMap((system) => system.bars).find(({ realBounds: box }) =>
          x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h);
        if (!bar) return;
        const measure = bar.index + 1;
        if (pickLoop === "start") {
          pickedStart = measure;
          pickLoop = "end";
        } else {
          loopStart = Math.min(pickedStart, measure);
          loopEnd = Math.max(pickedStart, measure);
          loopStartTick = loopEndTick = null;
          setPicking(null);
          applyLoop(true);
        }
      }, { signal: controller.signal });
      api.error.on((error) => {
        if (controller.signal.aborted) return;
        scoreLoading = false;
        scoreError = error.message || "The notation could not be rendered.";
      });
      api.renderFinished.on(() => {
        if (controller.signal.aborted) return;
        scoreLoading = false;
        systemFollow.reset();
      });
      api.postRenderFinished.on(() => {
        if (!controller.signal.aborted) {
          paintStaffHighlights(api);
          paintLoop(api, loop, loopStart, loopEnd, pickLoop === "end" ? pickedStart : null);
        }
      });
      api.playerReady.on(() => {
        if (controller.signal.aborted) return;
        ready = true;
        synthLevels.clear();
        api.playbackSpeed = speed;
        api.metronomeVolume = metronome ? 1 : 0;
        api.countInVolume = countIn ? 1 : 0;
        applyMix();
      });
      api.beatMouseUp.on((beat) => {
        if (listening && beat && !pickLoop && api.tickCache) {
          seekListening(secondsAtTick(api, api.tickCache.getBeatStart(beat)));
        }
      });
      api.playerStateChanged.on((event) => {
        if (controller.signal.aborted || backgroundListening) return;
        playing = event.state === 1;
        if (!playing) nextEngine.stop();
      });
      let lastTick = -1;
      api.playerPositionChanged.on((event) => {
        if (controller.signal.aborted || (listening && document.hidden)) return;
        const bar = barAtTick(api, event.currentTick);
        if (bar) {
          currentMeasure = bar.masterBar.index + 1;
          const directSeek = event.isSeek && !listening;
          if (directSeek) lastFollowMeasure = -1;
          if (event.isSeek && revealScrub) {
            revealScrub = false;
            systemFollow.reset();
            const visibleTracks = new Set(notationPart === "all" ? tracks.map((track) => track.index) : [Number(notationPart)]);
            const beat = api.tickCache?.findBeat(visibleTracks, event.currentTick)?.beat;
            revealMeasure(api, bar.masterBar.index, beat);
          } else if (playing || event.isSeek) {
            followAhead(api, currentMeasure - 1, event.currentTick, bar.end, directSeek, event.modifiedTempo);
          }
        }
        const seconds = event.currentTime * speed / 1000;
        const whole = Math.floor(seconds * 10) / 10;
        if (current !== whole) current = whole;
        const total = Math.round(event.endTime * speed / 100) / 10;
        if (duration !== total) duration = total;
        // Count-in and stationary position events should not start the TeachMe track.
        if (!backgroundListening && playing && (event.isSeek || event.currentTick !== lastTick) && (event.currentTick > 0 || lastTick > 0)) {
          nextEngine.synchronize(seconds, event.currentTick, speed, recordedLevels, outputVolume, event.isSeek, teachMeAdvance);
        }
        lastTick = event.currentTick;
      });
      api.playbackRangeChanged.on(({ playbackRange }) => {
        if (!controller.signal.aborted && !playbackRange) {
          loop = false;
          api.isLooping = false;
        }
      });
      tracks = parsed.tracks;
      measureCount = parsed.masterBars.length;
      loopStart = jumpMeasure = 1;
      loopEnd = Math.min(4, measureCount);
      api.renderScore(parsed, tracks.map((track) => track.index));
    } catch (error) {
      if (controller.signal.aborted) return;
      scoreLoading = false;
      scoreError = error instanceof Error ? error.message : "The score could not be opened.";
    }
  }

  function selectedStems() {
    const available = selected?.audioTracks ?? {};
    return Object.fromEntries(tracks
      .filter((track) => sourceFor(track) === "recorded")
      .map((track) => [trackKey(track), available[trackKey(track)]]));
  }

  function secondsAtTick(api: AlphaTabApi, position: number) {
    return scoreSecondsAtTick(api.tickCache?.masterBars ?? [], position, api.score?.tempo ?? 120);
  }

  function scorePosition(api: AlphaTabApi) {
    if (listening) return listening.start + listening.audio.currentTime;
    return api.timePosition * speed / 1000;
  }

  function syncListeningPosition() {
    if (!listening || !renderer || document.hidden) return;
    renderer.timePosition = scorePosition(renderer) * 1000 / speed;
  }

  function watchListeningPosition() {
    cancelAnimationFrame(listeningFrame);
    if (document.hidden || !listening) return;
    syncListeningPosition();
    if (listening.audio.paused) return;
    const update = (now: number) => {
      if (!listening || listening.audio.paused || document.hidden) return;
      if (now - listeningFrameTime >= 50) {
        syncListeningPosition();
        listeningFrameTime = now;
      }
      listeningFrame = requestAnimationFrame(update);
    };
    listeningFrame = requestAnimationFrame(update);
  }

  function seekListening(seconds: number): boolean {
    if (!listening) return false;
    const { audio, start } = listening;
    const end = Number.isFinite(audio.duration) ? audio.duration : Infinity;
    const offset = Math.max(0, Math.min(end, seconds - start));
    if (Math.abs(audio.currentTime - offset) > 0.001) audio.currentTime = offset;
    lastFollowMeasure = -1;
    syncListeningPosition();
    return true;
  }

  function clearListening() {
    listeningAbort?.abort();
    listeningAbort = undefined;
    if (!listening) return;
    const { audio, url } = listening;
    listening = undefined;
    cancelAnimationFrame(listeningFrame);
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    URL.revokeObjectURL(url);
    playing = false;
    if (navigator.mediaSession) {
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = "none";
    }
  }

  function setAudioSessionType(type: "auto" | "playback") {
    const audioSession = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (audioSession) audioSession.type = type;
  }

  function setBackgroundListening(enabled: boolean) {
    const api = renderer;
    const position = api ? scorePosition(api) : 0;
    const resume = playing;
    playAttempt++;
    preparing = playing = false;
    clearListening();
    api?.pause();
    engine?.stop();
    backgroundListening = enabled;
    if (!enabled) setAudioSessionType("auto");
    localStorage.setItem("sheetplayer-background-listening", enabled ? "on" : "off");
    if (!api || !ready) return;
    api.timePosition = position * 1000 / speed;
    if (resume) {
      if (enabled) void playListening(api, position);
      else void togglePlayback();
    }
  }

  async function playListening(api: AlphaTabApi, position: number) {
    applyMix();
    const range = api.playbackRange ?? undefined;
    const start = range ? secondsAtTick(api, range.startTick) : 0;
    const end = range ? secondsAtTick(api, range.endTick) : Math.round(api.endTime * speed) / 1000;
    const mix = {
      start, end, speed, advance: teachMeAdvance, output: outputVolume, metronome,
      tracks: new Map(synthLevels), transpose, playbackRange: range,
      stems: Object.entries(selectedStems())
        .filter(([voice, url]) => Boolean(url) && recordedLevels[voice] > 0)
        .map(([voice, url]) => ({ url, level: recordedLevels[voice] }))
    };
    const key = JSON.stringify({ ...mix, speed: mix.advance ? speed : 1, tracks: [...mix.tracks] });
    const attempt = ++playAttempt;
    audioError = "";
    preparing = true;
    try {
      if (listening?.key !== key) {
        clearListening();
        const controller = new AbortController();
        listeningAbort = controller;
        const alphaTab = await loadNotationEngine();
        controller.signal.throwIfAborted();
        const wave = await renderListeningMix(api, new alphaTab.synth.AudioExportOptions(), mix, controller.signal);
        if (attempt !== playAttempt) return;
        const url = URL.createObjectURL(wave);
        const audio = new Audio(url);
        audio.loop = Boolean(range);
        audio.preservesPitch = true;
        listening = { audio, key, url, start };
        const updateState = () => {
          if (listening?.audio !== audio) return;
          playing = !audio.paused && !audio.ended;
          if (navigator.mediaSession) navigator.mediaSession.playbackState = playing ? "playing" : "paused";
          watchListeningPosition();
        };
        audio.addEventListener("play", updateState);
        audio.addEventListener("pause", updateState);
        audio.addEventListener("ended", updateState);
        audio.addEventListener("seeked", () => {
          if (listening?.audio === audio) syncListeningPosition();
        });
        audio.addEventListener("error", () => {
          if (listening?.audio !== audio) return;
          clearListening();
          audioError = "Background audio could not play. Try again or turn off background listening in Settings.";
        });
        setAudioSessionType("playback");
        const session = navigator.mediaSession;
        if (session) {
          session.metadata = new MediaMetadata({ title: selected ? title(selected) : "Sheetplayer", artist: "Sheetplayer" });
        }
      }
      listening.audio.playbackRate = speed;
      seekListening(position >= end ? start : position);
      await listening.audio.play();
    } catch (error) {
      if (attempt !== playAttempt) return;
      audioError = error instanceof DOMException && error.name === "NotAllowedError"
        ? "The mix is ready. Press Play again to start."
        : error instanceof Error ? error.message : "Background audio could not start.";
    } finally {
      if (attempt === playAttempt) {
        preparing = false;
        listeningAbort = undefined;
      }
    }
  }

  function refreshListeningRange(api: AlphaTabApi, position = scorePosition(api)) {
    if (!backgroundListening || (!listening && !listeningAbort)) return;
    const resume = playing || preparing;
    clearListening();
    if (resume) void playListening(api, position);
  }

  async function togglePlayback() {
    const api = renderer;
    if (!api || !ready || preparing) return;
    if (backgroundListening) {
      if (playing && listening) listening.audio.pause();
      else await playListening(api, scorePosition(api));
      return;
    }
    if (playing) {
      api.pause();
      return;
    }
    audioError = "";
    preparing = true;
    const attempt = ++playAttempt;
    const active = engine;
    try {
      await active?.prepare(selectedStems(), true);
      if (attempt !== playAttempt || api !== renderer) return;
      await active?.cue(api.timePosition * speed / 1000, speed, teachMeAdvance);
      if (attempt === playAttempt && api === renderer) {
        applyMix();
        if (!api.play()) audioError = "Playback could not start. Try again.";
        else if (!countIn) active?.synchronize(api.timePosition * speed / 1000, api.tickPosition, speed, recordedLevels, outputVolume, true, teachMeAdvance);
      }
    } catch (error) {
      if (attempt === playAttempt && api === renderer) audioError = error instanceof Error ? error.message : "A TeachMe track could not start.";
    } finally {
      if (attempt === playAttempt && api === renderer) preparing = false;
    }
  }

  function stop() {
    playAttempt++;
    pitchPreview.stop();
    preparing = false;
    listeningAbort?.abort();
    if (listening) {
      listening.audio.pause();
      seekListening(listening.start);
    }
    renderer?.stop();
    engine?.stop();
  }

  function restart() {
    if (listening) seekListening(listening.start);
    else if (renderer) renderer.tickPosition = renderer.playbackRange?.startTick ?? 0;
  }

  function setSpeed(value: number) {
    if (!Number.isFinite(value) || value < 0.2 || value > 3) return;
    speed = value;
    if (listening) listening.audio.playbackRate = speed;
    settings = { ...settings, tempo: Math.round(value * 100) };
    if (renderer && ready) renderer.playbackSpeed = speed;
    saveSettings();
  }

  function seek(seconds: number) {
    if (!renderer || !ready) return;
    seekTarget = seconds;
    current = seconds;
    if (seekFrame) return;
    seekFrame = requestAnimationFrame(() => {
      seekFrame = 0;
      if (!renderer) return;
      revealScrub = true;
      if (!seekListening(seekTarget)) renderer.timePosition = seekTarget * 1000 / speed;
    });
  }

  function updateDisplay() {
    if (!renderer) return;
    renderer.settings.display.scale = zoom / 100;
    renderer.settings.display.layoutMode = horizontal || followMode === "smooth" ? 1 : 0;
    updateFollowOffset();
    lastFollowMeasure = -1;
    renderer.settings.notation.displayTranspositionPitches = tracks.map(() => transpose);
    renderer.updateSettings();
    renderer.render();
  }

  function transposeScore() {
    renderer?.changeTrackTranspositionPitch(tracks, transpose);
    updateDisplay();
    void updateSource(false);
  }

  function updateFollowOffset() {
    if (!renderer) return false;
    const anchor = followMode === "smooth" ? scoreHost.clientWidth / 3 : 0;
    const changed = renderer.settings.player.scrollOffsetX !== -anchor;
    renderer.settings.player.scrollMode = followMode === "smooth" ? 3 : 0;
    renderer.settings.player.scrollOffsetX = -anchor;
    renderer.settings.display.padding = anchor
      ? [Math.ceil(anchor), 35, Math.ceil(anchor * 2), 35]
      : scoreHost.clientWidth < 600 ? [14, 20] : [35, 35];
    return changed;
  }

  function barAtTick(api: AlphaTabApi, position: number) {
    const bars = api.tickCache?.masterBars ?? [];
    let left = 0;
    let right = bars.length;
    while (left < right) {
      const middle = Math.floor((left + right) / 2);
      if (bars[middle].start <= position) left = middle + 1;
      else right = middle;
    }
    return bars[Math.max(0, left - 1)];
  }

  function followAhead(api: AlphaTabApi, index: number, position: number, endTick: number, seek: boolean, tempo: number) {
    if (followMode !== "regular") return;
    const lookup = api.boundsLookup;
    const bar = lookup?.findMasterBarByIndex(index);
    if (!bar) return;
    const next = api.boundsLookup?.findMasterBarByIndex(index + 1);
    const { realBounds: bounds } = bar;
    if (horizontal) {
      if (lastFollowMeasure === index) return;
      lastFollowMeasure = index;
      if (bounds.x < scoreHost.scrollLeft || (next?.realBounds.x ?? bounds.x + bounds.w) > scoreHost.scrollLeft + scoreHost.clientWidth * 0.75) {
        scoreHost.scrollTo({ left: Math.max(0, bounds.x - scoreHost.clientWidth * 0.15), behavior: "smooth" });
      }
      return;
    }
    const currentSystem = bar.staffSystemBounds?.visualBounds ?? bounds;
    const range = api.playbackRange;
    const nextBar = api.isLooping && range && endTick >= range.endTick ? undefined : barAtTick(api, endTick);
    const nextSystem = nextBar?.start === endTick
      ? lookup?.findMasterBarByIndex(nextBar.masterBar.index)?.staffSystemBounds
      : undefined;
    const scrollTop = scoreHost.scrollTop;
    const visibleSystem = seek
      ? lookup?.staffSystems.findLast((system) => system.realBounds.y <= scrollTop)
      : undefined;
    const top = systemFollow.move(
      currentSystem, nextSystem?.visualBounds ?? null, position, endTick, seek,
      { top: scrollTop, height: scoreHost.clientHeight }, visibleSystem?.visualBounds ?? currentSystem, tempo
    );
    if (top !== null) scoreHost.scrollTop = top;
  }

  function paintStaffHighlights(api: AlphaTabApi) {
    const surface = scoreHost.querySelector(".at-surface");
    if (!surface) return;
    surface.querySelector(".singing-part-highlights")?.remove();
    const matching = singingTrackIndexes(tracks.map((track) => track.name), singingPart);
    const dimmed = new Set(tracks.filter(isSilenced).map((track) => track.index));
    if ((!matching.size && !dimmed.size) || !api.boundsLookup) return;

    const layer = document.createElement("div");
    layer.className = "singing-part-highlights";
    layer.setAttribute("aria-hidden", "true");
    for (const system of api.boundsLookup.staffSystems) {
      const firstBar = system.bars[0];
      if (!firstBar) continue;
      const staffLines = firstBar.lineAlignedBounds;
      for (const staff of firstBar.bars) {
        const index = staff.bar.staff.track.index;
        if (!matching.has(index) && !dimmed.has(index)) continue;
        const y = Math.max(staff.visualBounds.y, staffLines.y);
        const h = Math.min(staff.visualBounds.y + staff.visualBounds.h, staffLines.y + staffLines.h) - y;
        if (h <= 0) continue;
        const { x, w } = system.realBounds;
        const highlight = document.createElement("div");
        highlight.className = dimmed.has(index) ? "dimmed-staff" : "singing-part-highlight";
        Object.assign(highlight.style, {
          left: x + "px", top: y + "px", width: w + "px", height: h + "px"
        });
        layer.append(highlight);
      }
    }
    if (layer.childElementCount) surface.append(layer);
  }

  $: if (renderer) paintLoop(renderer, loop, loopStart, loopEnd, pickLoop === "end" ? pickedStart : null);

  function paintLoop(api: AlphaTabApi, active: boolean, start: number, end: number, picked: number | null) {
    const surface = scoreHost.querySelector(".at-surface");
    if (!surface) return;
    surface.querySelector(".score-loop-overlay")?.remove();
    if (!api.boundsLookup || (!active && picked === null)) return;
    const layer = document.createElement("div");
    layer.className = "score-loop-overlay";
    layer.setAttribute("aria-hidden", "true");
    for (const system of api.boundsLookup.staffSystems) {
      for (const bar of system.bars) {
        const measure = bar.index + 1;
        const selected = measure === picked;
        if (!selected && (!active || (measure >= start && measure <= end))) continue;
        const mark = document.createElement("div");
        mark.className = selected ? "picked-measure" : "outside-loop";
        const { x, y, w, h } = bar.lineAlignedBounds;
        Object.assign(mark.style, { left: x + "px", top: y + "px", width: w + "px", height: h + "px" });
        layer.append(mark);
      }
    }
    surface.append(layer);
  }

  function playPitchReferences(pitches: number[], spacing?: number, duration?: number, endingChord?: number[]) {
    void pitchPreview.play(pitches, outputVolume, spacing, duration, endingChord).catch(() => {
      audioError = "Could not play the pitch reference. Try again.";
    });
  }

  function playPitchReferenceGroups(groups: number[][], spacing: number, duration: number, endingChord: number[]) {
    void pitchPreview.playGroups(groups, outputVolume, spacing, duration, endingChord).catch(() => {
      audioError = "Could not play the pitch reference. Try again.";
    });
  }

  function noteAtPoint(api: AlphaTabApi, x: number, y: number) {
    let closest: model.Note | undefined;
    let distance = Infinity;
    const tolerance = 4;
    for (const system of api.boundsLookup?.staffSystems ?? []) {
      for (const bar of system.bars) {
        const bounds = bar.realBounds;
        if (x < bounds.x - tolerance || x > bounds.x + bounds.w + tolerance) continue;
        for (const staff of bar.bars) {
          for (const beat of staff.beats) {
            for (const { note, noteHeadBounds: head } of beat.notes ?? []) {
              const centerX = head.x + head.w / 2;
              const centerY = head.y + head.h / 2;
              if (Math.abs(x - centerX) > head.w / 2 + tolerance || Math.abs(y - centerY) > head.h / 2 + tolerance) continue;
              const offset = (centerX - x) ** 2 + (centerY - y) ** 2;
              if (offset >= distance) continue;
              closest = note;
              distance = offset;
            }
          }
        }
      }
    }
    return closest;
  }

  function firstVoicePitches(tracks: readonly model.Track[], api: AlphaTabApi) {
    const position = api.tickPosition;
    const cache = api.tickCache;
    if (!cache) return [];
    for (const measure of cache.masterBars) {
      if (measure.end <= position) continue;
      let firstOnset = Infinity;
      const pitches = new Set<number>();
      for (const track of tracks) {
        for (const staff of track.staves) {
          for (const voice of staff.bars[measure.masterBar.index]?.voices ?? []) {
            for (const beat of voice.beats) {
              const range = cache.getRelativeBeatPlaybackRange(beat);
              const onset = range?.startTick ?? beat.playbackStart;
              const end = range?.endTick ?? onset + beat.playbackDuration;
              const absoluteOnset = measure.start + onset;
              if (measure.start + end <= position || absoluteOnset > firstOnset) continue;
              const notes = beat.notes.filter((candidate) => !candidate.isPercussion);
              if (!notes.length) continue;
              if (absoluteOnset < firstOnset) {
                firstOnset = absoluteOnset;
                pitches.clear();
              }
              for (const note of notes) pitches.add(note.realValue + transpose);
            }
          }
        }
      }
      if (pitches.size) return [...pitches].sort((a, b) => a - b);
    }
    return [];
  }

  function playVoiceEntryNotes() {
    const api = renderer;
    if (!api?.tickCache) return;
    const families = ["bass", "tenor", "alto", "mezzo", "soprano"];
    const voices = tracks.filter((track) => !isSilenced(track) && families.includes(trackKey(track).split("-")[0]));
    const groups = families.map((family) =>
      firstVoicePitches(voices.filter((track) => trackKey(track).split("-")[0] === family), api)
    ).filter((pitches) => pitches.length > 0);
    audioError = groups.length ? "" : "No starting notes for the audible singing parts from this position.";
    playPitchReferenceGroups(groups, 0.98, 0.8, pitchesAtPlayhead(api, voices));
  }

  function pitchesAtPlayhead(api: AlphaTabApi, voices: readonly model.Track[]): number[] {
    const cache = api.tickCache;
    const measure = barAtTick(api, api.tickPosition);
    if (!cache || !measure || api.tickPosition >= measure.end) return [];
    const position = api.tickPosition - measure.start;
    const pitches = new Set<number>();
    for (const track of voices) {
      for (const staff of track.staves) {
        for (const voice of staff.bars[measure.masterBar.index]?.voices ?? []) {
          for (const beat of voice.beats) {
            const range = cache.getRelativeBeatPlaybackRange(beat);
            const onset = range?.startTick ?? beat.playbackStart;
            const end = range?.endTick ?? onset + beat.playbackDuration;
            if (position < onset || position >= end) continue;
            for (const note of beat.notes) if (!note.isPercussion) pitches.add(note.realValue + transpose);
          }
        }
      }
    }
    return [...pitches].sort((a, b) => a - b);
  }

  function saveSingingPart() {
    localStorage.setItem("sheetplayer-singing-part", singingPart);
    if (renderer) paintStaffHighlights(renderer);
  }

  function showPart(part: string) {
    if (!renderer) return;
    notationPart = part;
    renderer.renderTracks(part === "all" ? tracks : tracks.filter((track) => String(track.index) === part));
  }

  function applyLoop(reposition = false) {
    const api = renderer;
    const score = api?.score;
    const cache = api?.tickCache;
    if (!api || !score || !cache) return;
    const bars = score.masterBars.map((bar) => cache.getMasterBar(bar));
    const measures = selectionRange(bars, loopStart, loopEnd);
    if (!measures) {
      loopError = "Choose a start and end measure in order.";
      return;
    }
    const range = { startTick: loopStartTick ?? measures.startTick, endTick: loopEndTick ?? measures.endTick };
    if (range.startTick >= range.endTick) {
      loopError = "The out point must come after the in point.";
      return;
    }
    loopError = "";
    const previous = api.playbackRange;
    api.playbackRange = range;
    api.isLooping = true;
    loop = true;
    const shouldReposition = reposition || api.tickPosition < range.startTick || api.tickPosition >= range.endTick;
    const target = shouldReposition ? secondsAtTick(api, range.startTick) : scorePosition(api);
    if (shouldReposition) api.tickPosition = range.startTick;
    if (previous?.startTick !== range.startTick || previous.endTick !== range.endTick) refreshListeningRange(api, target);
    else if (shouldReposition) seekListening(target);
  }

  function setPicking(value: typeof pickLoop) {
    pickLoop = value;
    if (renderer) renderer.settings.player.enableSeekToClick = value === null;
  }

  function pickMeasures() {
    setPicking("start");
    scoreHost.scrollIntoView({ block: "nearest" });
  }

  function loopCurrentMeasure() {
    if (!renderer) return;
    const bar = barAtTick(renderer, renderer.tickPosition);
    if (!bar) return;
    loopStart = loopEnd = bar.masterBar.index + 1;
    loopStartTick = bar.start;
    loopEndTick = bar.end;
    setPicking(null);
    applyLoop(!playing);
    if (!playing && loop) void togglePlayback();
  }

  function setLoopPoint(point: "start" | "end", measure: number) {
    setPicking(null);
    if (point === "start") {
      loopStartTick = null;
      loopStart = measure;
      if (loopEnd < measure) {
        loopEnd = measure;
        loopEndTick = null;
      }
    } else {
      loopEndTick = null;
      loopEnd = measure;
      if (loopStart > measure) {
        loopStart = measure;
        loopStartTick = null;
      }
    }
    if (loop) applyLoop();
  }

  function setPointAtPlayhead(point: "start" | "end") {
    const api = renderer;
    if (!api) return;
    const position = api.tickPosition;
    const bar = barAtTick(api, position);
    if (!bar) return;
    const measure = bar.masterBar.index + 1;
    const bars = api.score?.masterBars;
    const cache = api.tickCache;
    setPicking(null);
    if (point === "start") {
      const endBar = bars?.[loopEnd - 1];
      const end = loopEndTick ?? (endBar && cache?.getMasterBar(endBar).end) ?? bar.end;
      loopStart = measure;
      loopStartTick = position;
      if (end <= position) {
        loopEnd = measure;
        loopEndTick = bar.end;
      }
    } else {
      const startBar = bars?.[loopStart - 1];
      const start = loopStartTick ?? (startBar && cache?.getMasterBar(startBar).start) ?? bar.start;
      loopEnd = measure;
      loopEndTick = position;
      if (start >= position) {
        loopStart = measure;
        loopStartTick = bar.start;
        if (position === bar.start) loopEndTick = bar.end;
      }
    }
    if (loop) applyLoop();
  }

  function clearLoop() {
    setPicking(null);
    if (renderer) {
      renderer.isLooping = false;
      renderer.playbackRange = null;
    }
    loop = false;
    loopError = "";
    if (renderer) refreshListeningRange(renderer);
  }

  function jumpToMeasure() {
    const api = renderer;
    const measure = api?.score?.masterBars[jumpMeasure - 1];
    if (!api?.tickCache || !measure) return;
    seekToScoreTick(api, api.tickCache.getMasterBarStart(measure), measure.index);
  }

  function stepNote(direction: -1 | 1) {
    const api = renderer;
    const cache = api?.tickCache;
    if (!api || !cache) return;
    const position = api.tickPosition;
    const parts = tracks.filter((track) => notationPart === "all" ? !isSilenced(track) : String(track.index) === notationPart);
    const measures = cache.masterBars;
    const first = direction === 1 ? 0 : measures.length - 1;
    for (let i = first; i >= 0 && i < measures.length; i += direction) {
      const measure = measures[i];
      if (direction === 1 ? measure.end <= position : measure.start >= position) continue;
      let target = direction === 1 ? Infinity : -Infinity;
      let targetBeat: model.Beat | undefined;
      const pitches = new Set<number>();
      for (const track of parts) {
        for (const staff of track.staves) {
          for (const voice of staff.bars[measure.masterBar.index]?.voices ?? []) {
            for (const beat of voice.beats) {
              const onset = measure.start + (cache.getRelativeBeatPlaybackRange(beat)?.startTick ?? beat.playbackStart);
              // AlphaTab can round a seek's reported position by one MIDI tick.
              if (direction * (onset - position) <= 1 || direction * (onset - target) > 0) continue;
              const notes = beat.notes.filter((note) => !note.isPercussion);
              if (!notes.length) continue;
              if (onset !== target) {
                target = onset;
                targetBeat = beat;
                pitches.clear();
              }
              for (const note of notes) pitches.add(note.realValue + transpose);
            }
          }
        }
      }
      if (targetBeat) {
        seekToScoreTick(api, target, measure.masterBar.index, targetBeat);
        playPitchReferences([...pitches], 0);
        return;
      }
    }
  }

  function seekToScoreTick(api: AlphaTabApi, target: number, measure: number, beat?: model.Beat) {
    revealMeasure(api, measure, beat);
    const range = api.playbackRange;
    const seconds = secondsAtTick(api, target);
    if (range && (target < range.startTick || target >= range.endTick)) {
      if (listening) {
        const resume = playing;
        clearListening();
        clearLoop();
        api.tickPosition = target;
        if (resume) void playListening(api, seconds);
        return;
      }
      clearLoop();
    }
    if (!seekListening(seconds)) api.tickPosition = target;
  }

  function revealMeasure(api: AlphaTabApi, index: number, beat?: model.Beat) {
    const bar = api.boundsLookup?.findMasterBarByIndex(index);
    if (!bar) return;
    const { realBounds: bounds } = bar;
    const beatBounds = beat ? api.boundsLookup?.findBeat(beat)?.realBounds : undefined;
    const horizontalBounds = beatBounds ?? bounds;
    const system = bar.staffSystemBounds?.visualBounds ?? bounds;
    const { scrollLeft, scrollTop, clientWidth, clientHeight } = scoreHost;
    const anchor = followMode === "smooth" ? clientWidth / 3 : 16;
    const across = followMode === "smooth" || horizontalBounds.x < scrollLeft || horizontalBounds.x + horizontalBounds.w > scrollLeft + clientWidth;
    const down = bounds.y < scrollTop || bounds.y + Math.min(bounds.h, clientHeight) > scrollTop + clientHeight;
    scoreHost.scrollTo({
      left: across ? Math.max(0, horizontalBounds.x - anchor) : scrollLeft,
      top: down ? Math.max(0, system.y - 12) : scrollTop
    });
    scoreHost.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  async function copyScoreLink() {
    try {
      await navigator.clipboard.writeText(location.href);
      openNotice = "Score link copied.";
    } catch {
      openNotice = "Copy the score link from your address bar.";
    }
  }

  function toggleFlag(track: model.Track, flag: "mutedVoices" | "emphasizedVoices") {
    const key = preference(track);
    if (flagEnabled(track, flag, settings)) {
      const alias = trackKey(track);
      settings[flag] = settings[flag].filter((value) => value !== key && value !== alias);
      if (flag === "mutedVoices") {
        for (const id of [key, alias]) {
          if (settings.voiceMixes[id] === "muted") delete settings.voiceMixes[id];
        }
        settings = { ...settings };
      }
    } else {
      settings[flag] = [...settings[flag], key];
    }
    applyMix();
    saveSettings();
  }

  function volumeFor(track: model.Track, level: number) {
    settings = { ...settings, voiceVolumes: { ...settings.voiceVolumes, [preference(track)]: level } };
    applyMix();
    saveSettings();
  }

  function setOutputVolume(level: number) {
    outputVolume = level;
    localStorage.setItem("sheetplayer-output-volume", String(level));
    applyMix();
  }

  function setTeachMeTiming(milliseconds: number) {
    if (!selected || !Number.isFinite(milliseconds)) return;
    teachMeAdvance = Math.max(-250, Math.min(250, milliseconds));
    localStorage.setItem("sheetplayer-teachme-timing:" + selected.id, String(teachMeAdvance));
  }

  async function updateSource(persist = true) {
    const active = engine;
    audioError = "";
    if (persist) saveSettings();
    if (active && !backgroundListening) {
      try {
        await active.prepare(selectedStems(), playing);
      } catch {
        if (engine === active) audioError = "A TeachMe track could not be loaded. Select Synthesized or try again.";
        return;
      }
    }
    if (engine === active) applyMix();
  }

  function saveSettings() {
    sync?.change(settings);
  }

  function receiveSettings(next: Settings) {
    const priorStems = selectedStems();
    settings = next;
    const updatedSpeed = next.tempo / 100;
    if (updatedSpeed !== speed) {
      speed = updatedSpeed;
      if (listening) listening.audio.playbackRate = speed;
      if (renderer && ready) renderer.playbackSpeed = speed;
    }
    if (playing && Object.keys(selectedStems()).some((voice) => !Object.hasOwn(priorStems, voice))) void updateSource(false);
    else applyMix();
  }

  function startSync() {
    sync = new BrowserSettings(settings, receiveSettings, (message) => { settingsError = message; });
  }

  async function toggleSettings() {
    settingsOpen = !settingsOpen;
    if (!settingsOpen) return;
    try {
      const response = await fetch("/api/settings/pairing");
      if (response.ok) devices = (await response.json()).devices;
    } catch {
      pairingMessage = "Linked devices are unavailable.";
    }
  }

  async function pair(action: string, value: Record<string, string> = {}) {
    pairingBusy = true;
    pairingMessage = "";
    try {
      await sync?.flush();
      const response = await fetch("/api/settings/pairing", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, ...value })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "Pairing could not be completed.");
      if (result.code) {
        pairingCode = result.code;
        pairingMessage = "This code is valid for 10 minutes and can be used once.";
      }
      if (result.settings) {
        await sync?.reset(result.settings);
        enteredCode = "";
        pairingCode = "";
        pairingMessage = "Settings are now linked.";
      }
      if (result.devices) devices = result.devices;
    } catch (error) {
      pairingMessage = error instanceof Error ? error.message : "Pairing could not be completed.";
    } finally {
      pairingBusy = false;
    }
  }

  async function clearData() {
    await sync?.dispose();
    const response = await fetch("/api/settings", { method: "DELETE" }).catch(() => undefined);
    if (!response?.ok) {
      startSync();
      settingsError = "Could not clear your settings. Try again.";
      return;
    }
    await sync?.dispose(true);
    localStorage.removeItem("sheetplayer-singing-part");
    localStorage.removeItem("sheetplayer-theme");
    localStorage.removeItem("sheetplayer-invert-score");
    localStorage.removeItem("sheetplayer-accent");
    localStorage.removeItem("sheetplayer-secondary-accent");
    localStorage.removeItem("sheetplayer-output-volume");
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith("sheetplayer-teachme-timing:")) localStorage.removeItem(key);
    }
    location.reload();
  }

  function saveAppearance() {
    localStorage.setItem("sheetplayer-theme", theme);
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await player.requestFullscreen();
    } catch {
      scoreError = "Fullscreen is unavailable in this browser.";
    }
  }

  async function showCatalog() {
    catalogOpen = !catalogOpen;
    if (!selected || catalogOpen) {
      await tick();
      filter?.focus();
    }
  }

  function keyboard(event: KeyboardEvent) {
    if (event.key === "Escape") {
      if (pickLoop) setPicking(null);
      else if (catalogOpen) catalogOpen = false;
      else if (loopOpen) loopOpen = false;
      return;
    }
    if ((event.target as HTMLElement)?.closest("input, select, textarea, button, [contenteditable]") || event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
    if (event.key === "/") {
      event.preventDefault();
      if (selected && !catalogOpen) void showCatalog();
      else filter?.focus();
    } else if (selected && event.code === "Space") {
      event.preventDefault();
      void togglePlayback();
    } else if (selected && event.key.toLowerCase() === "l") {
      loopOpen = !loopOpen;
      if (!loopOpen) setPicking(null);
    }
  }

  onMount(() => {
    singingPart = localStorage.getItem("sheetplayer-singing-part") ?? "";
    theme = localStorage.getItem("sheetplayer-theme") ?? "system";
    invertScore = localStorage.getItem("sheetplayer-invert-score") === "on";
    const primary = localStorage.getItem("sheetplayer-accent");
    const secondary = localStorage.getItem("sheetplayer-secondary-accent");
    if (primary && /^#[\da-f]{6}$/i.test(primary)) accent = primary;
    if (secondary && /^#[\da-f]{6}$/i.test(secondary)) secondaryAccent = secondary;
    const systemPalette = matchMedia("(prefers-color-scheme: dark)");
    const updateSystemPalette = () => { systemDark = systemPalette.matches; };
    updateSystemPalette();
    systemPalette.addEventListener("change", updateSystemPalette);
    startSync();
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    const warm = !connection?.saveData && typeof window.requestIdleCallback === "function"
      ? window.requestIdleCallback(prepareNotation) : undefined;
    void loadCatalog(true);
    if ("serviceWorker" in navigator) void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    return () => {
      request?.abort();
      systemPalette.removeEventListener("change", updateSystemPalette);
      if (warm !== undefined) window.cancelIdleCallback(warm);
      cancelAnimationFrame(seekFrame);
      followObserver?.disconnect();
      renderer?.destroy();
      engine?.destroy();
      void sync?.dispose();
    };
  });
</script>

<svelte:head>
  <title>Sheetplayer</title>
  <meta name="theme-color" content={themeColors[activeTheme]} />
</svelte:head>

<svelte:window on:keydown={keyboard} />
<svelte:document on:fullscreenchange={() => fullscreen = Boolean(document.fullscreenElement)} />

<div class="app" data-theme={activeTheme} style:--chosen-accent={accent} style:--chosen-secondary={secondaryAccent} style:--accent-ink={accentInk}>
  <header class="topbar">
    <strong>Sheetplayer</strong>
    <nav aria-label="Player menu">
      {#if selected}<button type="button" aria-expanded={catalogOpen} on:click={showCatalog}>Scores</button>{/if}
      <button type="button" aria-expanded={settingsOpen} on:click={toggleSettings}>Settings</button>
    </nav>
  </header>

  {#if settingsOpen}
    <section class="preferences" aria-label="Settings">
      <section class="settings-group" aria-labelledby="settings-appearance">
        <h3 id="settings-appearance">Appearance</h3>
        <label>Theme
          <select bind:value={theme} on:change={saveAppearance}>
            <option value="system">System</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
            <option value="amoled">AMOLED</option>
          </select>
        </label>
        <label><input type="checkbox" checked={invertScore} on:change={(event) => {
          invertScore = event.currentTarget.checked;
          localStorage.setItem("sheetplayer-invert-score", invertScore ? "on" : "off");
        }} /> Invert sheet music colors</label>
        <AccentColor label="Accent" value={accent} onColor={(color) => { accent = color; localStorage.setItem("sheetplayer-accent", color); }} />
        <AccentColor label="Secondary accent" value={secondaryAccent} onColor={(color) => { secondaryAccent = color; localStorage.setItem("sheetplayer-secondary-accent", color); }} />
      </section>
      <label>I sing
        <select bind:value={singingPart} on:change={saveSingingPart}>
          <option value="">No staff highlight</option>
          {#each singingVoices as voice}
            <optgroup label={voice[0].toUpperCase() + voice.slice(1)}>
              <option value={voice}>{voice[0].toUpperCase() + voice.slice(1)} (all)</option>
              {#each [1, 2, 3] as division}
                <option value={voice + "-" + division}>{voice[0].toUpperCase() + voice.slice(1)} {division}</option>
              {/each}
            </optgroup>
          {/each}
        </select>
      </label>
      <button type="button" on:click={clearData}>Clear data</button>
      <div class="pairing">
        <h3>Sync settings</h3>
        <button type="button" disabled={pairingBusy} on:click={() => pair("issue")}>Generate pairing code</button>
        {#if pairingCode}
          <label>One-time code <input readonly value={pairingCode} on:focus={(event) => event.currentTarget.select()} /></label>
        {/if}
        <form on:submit|preventDefault={() => pair("redeem", { code: enteredCode.trim() })}>
          <label>Pairing code <input type="text" bind:value={enteredCode} required autocomplete="off" spellcheck="false" maxlength="24" /></label>
          <button type="submit" disabled={pairingBusy}>Link this device</button>
        </form>
        {#each devices as device}
          <div class="linked-device">
            <span>{device.current ? "This device" : `Device linked ${new Date(device.added).toLocaleDateString()} · ${device.id.slice(-4)}`}</span>
            {#if !device.current}<button type="button" disabled={pairingBusy} on:click={() => pair("revoke", { id: device.id })}>Unlink</button>{/if}
          </div>
        {/each}
        {#if pairingMessage}<p role="status">{pairingMessage}</p>{/if}
      </div>
    </section>
  {/if}
  {#if settingsError}<p class="feedback" role="alert">{settingsError}</p>{/if}

  <main class="layout" class:score-open={selected}>
    {#if !selected || catalogOpen}
    <aside class="catalog" class:catalog-menu={selected} aria-label="Score catalog">
      <h1>Scores</h1>
      <div class="search">
        <label class="sr-only" for="filter">Filter scores</label>
        <input id="filter" type="search" bind:this={filter} bind:value={query} placeholder="Filter scores" />
        <kbd aria-hidden="true">/</kbd>
      </div>
      {#if catalogError}
        <p class="feedback" role="alert">{catalogError}</p>
        <button type="button" on:click={() => loadCatalog()}>Retry catalog</button>
      {/if}
      {#if catalogLoading && !scores.length}
        <p class="muted" role="status">Loading scores…</p>
      {:else if !visibleScores.length && !catalogError}
        <p class="muted">{scores.length ? "No matching scores." : "No scores are available."}</p>
      {:else}
        {#each visibleScores as score (score.id)}
          <button type="button" class="score-item" class:selected={selected?.id === score.id} aria-current={selected?.id === score.id ? "true" : undefined} on:pointerenter={prepareNotation} on:focus={prepareNotation} on:click={() => loadScore(score, true)}>
            <span>{title(score)}</span>
            <small>{score.format.toUpperCase()}{score.path.includes("/") ? ` · ${score.path.split("/").slice(0, -1).join(" / ")}` : ""}</small>
          </button>
        {/each}
      {/if}
    </aside>
    {/if}

    <section class="player" aria-label="Score player" bind:this={player}>
      <div class="player-head">
        <h2 tabindex="-1" bind:this={playerHeading}>{selected ? title(selected) : "Choose a score"}</h2>
        <div class="toolbar">
          {#if selected}<button type="button" on:click={copyScoreLink}>Copy link</button>{/if}
          <button type="button" disabled={!selected} on:click={toggleFullscreen}>{fullscreen ? "Exit fullscreen" : "Fullscreen"}</button>
        </div>
      </div>

      {#if openNotice}<p class="muted" role="status">{openNotice}</p>{/if}

      {#if selected}<div class="transport">
        <div class="transport-buttons">
          <button type="button" aria-label="Return to start" title="Return to start" disabled={!ready} on:click={restart}>↤</button>
          <button class="primary" type="button" disabled={!ready || preparing} on:click={togglePlayback}>{preparing ? "Preparing audio…" : playing ? "Pause" : "Play"} <kbd aria-hidden="true">Space</kbd></button>
          <button type="button" disabled={!ready} on:click={stop}>Stop</button>
          <button type="button" disabled={!ready} aria-expanded={loopOpen} aria-pressed={loop} on:click={() => { loopOpen = !loopOpen; if (!loopOpen) setPicking(null); }}>Loop <kbd aria-hidden="true">L</kbd></button>
        <label class="transport-speed"><span class="sr-only">Speed</span><select title="Playback speed" value={String(speed)} on:change={(event) => setSpeed(Number(event.currentTarget.selectedOptions[0]?.dataset.rate))} disabled={!ready}>
          {#each [...new Set([0.5, 0.65, 0.75, 0.85, 0.95, 1, 1.05, 1.15, 1.25, 1.5, 2, speed])].sort((a, b) => a - b) as rate}
            <option value={String(rate)} data-rate={rate}>{Math.round(rate * 100)}%</option>
          {/each}
        </select></label>
        </div>
        <label class="seek"><span class="sr-only">Playback position</span><input type="range" min="0" max={Math.max(1, duration)} step="0.1" value={current} disabled={!ready} on:input={(event) => seek(Number(event.currentTarget.value))} /></label>
        <span class="position">{transportTime(current)} / {transportTime(duration)}</span>
      </div>{/if}

      {#if audioError}<p class="feedback" role="alert">{audioError}</p>{/if}


      {#if loopOpen && ready}
        <section class="loop-fields" aria-label="Loop controls">
          <div class="toolbar">
            <button type="button" class="primary" on:click={loopCurrentMeasure}>Loop current measure</button>
            <button type="button" aria-pressed={pickLoop !== null} on:click={() => setPicking(pickLoop ? null : "start")}>Pick on score</button>
            {#if loop}<button type="button" on:click={clearLoop}>Clear loop</button>{:else}
              <button type="button" on:click={() => applyLoop(true)}>Set loop</button>
            {/if}
          </div>
          {#if pickLoop}<p role="status">Tap a note in the {pickLoop === "start" ? "first" : "last"} measure to loop.</p>{/if}
          <div class="loop-points">
            {#each [{ point: "start", measure: loopStart, name: "In" }, { point: "end", measure: loopEnd, name: "Out" }] as boundary}
              <div class="loop-point" role="group" aria-label={boundary.name + ' point'}>
                <button type="button" aria-label={'Move ' + boundary.name.toLowerCase() + ' point back one measure'} disabled={boundary.measure <= 1} on:click={() => setLoopPoint(boundary.point as "start" | "end", boundary.measure - 1)}>‹</button>
                <span aria-live="polite">{boundary.name} {boundary.measure}</span>
                <button type="button" aria-label={'Move ' + boundary.name.toLowerCase() + ' point forward one measure'} disabled={boundary.measure >= measureCount} on:click={() => setLoopPoint(boundary.point as "start" | "end", boundary.measure + 1)}>›</button>
                <button type="button" aria-label={'Set ' + boundary.name.toLowerCase() + ' point to playhead'} title={'Set to playhead in measure ' + currentMeasure} on:click={() => setPointAtPlayhead(boundary.point as "start" | "end")}>Use playhead</button>
              </div>
            {/each}
          </div>
          {#if loopError}<span role="alert">{loopError}</span>{/if}
        </section>
      {/if}

      {#if selected}
        <div class="toolbar score-tools">
          <label>Show <select value={notationPart} disabled={!tracks.length} on:change={(event) => showPart(event.currentTarget.value)}>
            <option value="all">All parts</option>
            {#each tracks as track}<option value={String(track.index)}>{track.name || `Part ${track.index + 1}`}</option>{/each}
          </select></label>
          <label>Follow <select bind:value={followMode} on:change={updateDisplay}><option value="regular">Regular</option><option value="smooth">Smooth</option><option value="off">Off</option></select></label>
          <details class="score-options"><summary>More</summary><div class="toolbar">
          <label>Zoom <select bind:value={zoom} on:change={updateDisplay}><option value={75}>75%</option><option value={100}>100%</option><option value={125}>125%</option><option value={150}>150%</option></select></label>
        <button type="button" disabled={!ready} aria-pressed={metronome} on:click={() => { metronome = !metronome; if (renderer) renderer.metronomeVolume = metronome ? 1 : 0; }}>Metronome</button>
        <button type="button" disabled={!ready} aria-pressed={countIn} on:click={() => { countIn = !countIn; if (renderer) renderer.countInVolume = countIn ? 1 : 0; }}>Count-in</button>
          <form class="measure-jump" on:submit|preventDefault={jumpToMeasure}>
            <label>Measure <input type="number" min="1" max={measureCount || 1} required disabled={!ready} bind:value={jumpMeasure} /></label>
            <button type="submit" disabled={!ready}>Go</button>
          </form>

          <button type="button" disabled={followMode === "smooth"} aria-pressed={horizontal} on:click={() => { horizontal = !horizontal; updateDisplay(); }}>Continuous staff</button>
          <label>Transpose <select bind:value={transpose} disabled={!ready} on:change={transposeScore}>
            {#each [-6,-5,-4,-3,-2,-1,0,1,2,3,4,5,6] as step}<option value={step}>{step > 0 ? "+" : ""}{step}</option>{/each}
          </select></label>
          </div></details>
        </div>
        {#if scoreLoading}<p class="feedback" role="status">Opening score…</p>{/if}
        {#if scoreError}
          <div class="feedback"><p role="alert">{scoreError}</p><button type="button" on:click={() => selected && loadScore(selected)}>Retry score</button></div>
        {/if}
        <div class="score-frame" class:inverted-score={invertScore} class:smooth-follow={followMode === "smooth" && playing}>
          <div class="notation" use:invertNotation={invertScore} bind:this={scoreHost} aria-label="Sheet music" aria-busy={scoreLoading}></div>
          {#if followMode === "smooth" && playing}<span class="fixed-cursor" aria-hidden="true"></span>{/if}
        </div>
        {#if !scoreLoading && !ready && !scoreError}<p class="muted" role="status">Preparing the playback instrument…</p>{/if}
      {:else}
        <div class="empty">Select a score from the catalog to begin.</div>
      {/if}

      {#if tracks.length}
        <details class="mixer" bind:open={mixerOpen}>
          <summary>Voice mixer</summary>
          {#if mixerOpen}
          <div class="mixer-head">
            <label>Output volume <input type="range" min="0" max="1" step="0.05" value={outputVolume} on:input={(event) => setOutputVolume(event.currentTarget.valueAsNumber)} /></label>
            {#if hasStems}
              <label>Default sound <select bind:value={settings.globalAudioSource} on:change={() => updateSource()}><option value="virtual">Synthesized</option><option value="recorded">TeachMe</option></select></label>
            {/if}
          </div>
          {#if hasStems}
            <details class="teachme-timing">
              <summary>TeachMe timing</summary>
              <label>Advance (ms) <input type="number" min="-250" max="250" step="5" value={teachMeAdvance} on:change={(event) => setTeachMeTiming(event.currentTarget.valueAsNumber)} /></label>
              <p class="muted">Positive values play TeachMe earlier. This setting applies to this score on this device.</p>
            </details>
          {/if}
          {#if transpose !== 0 && hasStems}<p class="muted">Transposing switches TeachMe parts to synthesized sound.</p>{/if}
          {#each tracks as track (track.index)}
            {@const name = track.name || `Part ${track.index + 1}`}
            {@const key = preference(track)}
            <div class="voice-row">
              <strong>{name}</strong>
              <label class="voice-volume"><span class="sr-only">{name} volume</span><input type="range" min="0" max="1" step="0.05" value={settings.voiceVolumes[key] ?? settings.voiceVolumes[trackKey(track)] ?? 1} on:input={(event) => volumeFor(track, Number(event.currentTarget.value))} /></label>
              <button type="button" aria-label={`Mute ${name}`} aria-pressed={flagEnabled(track, "mutedVoices", settings)} on:click={() => toggleFlag(track, "mutedVoices")}>Mute</button>
              <button type="button" aria-label={`Solo ${name}`} aria-pressed={soloPart === track.index} on:click={() => { soloPart = soloPart === track.index ? null : track.index; applyMix(); }}>Solo</button>
              <button type="button" aria-label={`Focus ${name}`} aria-pressed={flagEnabled(track, "emphasizedVoices", settings)} on:click={() => toggleFlag(track, "emphasizedVoices")}>Focus</button>
              <label><span class="sr-only">{name} audio source</span><select bind:value={settings.voiceMixes[key]} on:change={() => updateSource()}>
                <option value={undefined}>Default</option>
                <option value="virtual">Synthesized</option>
                {#if selected?.audioTracks?.[trackKey(track)] && transpose === 0}<option value="recorded">TeachMe</option>{/if}
              </select></label>
            </div>
          {/each}
          {/if}
        </details>
      {/if}
    </section>
  </main>
</div>
