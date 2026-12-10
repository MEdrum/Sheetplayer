<script lang="ts">
  import { replaceState } from "$app/navigation";
  import { onMount, tick } from "svelte";
  import type { AlphaTabApi, model } from "@coderline/alphatab";
  import type { PageData } from "./$types";
  import type { AudioSource, Score, Settings } from "$lib/types";
  import { BrowserSettings } from "$lib/client/settings-sync";
  import { RecordedVoiceEngine } from "$lib/client/audio-engine";
  import { selectionRange, transportTime, voiceId } from "$lib/client/rehearsal";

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
  let seekFrame = 0;
  let seekTarget = 0;
  let mixer: HTMLElement;
  let current = 0;
  let duration = 0;
  let speed = settings.tempo / 100;
  let zoom = 100;
  let follow = true;
  let metronome = false;
  let countIn = false;
  let loop = false;
  let loopOpen = false;
  let loopStart = 1;
  let loopEnd = 1;
  let measureCount = 0;
  let loopError = "";
  let notationPart = "all";
  let soloPart: number | null = null;
  let fullscreen = false;
  let sync: BrowserSettings | undefined;
  let pairingBusy = false;
  let pairingCode = "";
  let enteredCode = "";
  let pairingMessage = "";
  let devices: { id: string; added: number; current: boolean }[] = [];
  let theme = "system";
  let accent = "#227965";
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

  function audibleLevel(track: model.Track): number {
    const emphasized = tracks.some((part) => flagEnabled(part, "emphasizedVoices", settings));
    if ((soloPart !== null && soloPart !== track.index) || flagEnabled(track, "mutedVoices", settings)) return 0;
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
    engine?.mix(recordedLevels);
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
    cancelAnimationFrame(seekFrame);
    seekFrame = 0;
    playAttempt++;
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
      if (matchMedia("(max-width: 720px)").matches) player.scrollIntoView({ block: "start" });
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
        display: { scale: zoom / 100, layoutMode: horizontal ? "horizontal" : "page" },
        player: {
          playerMode: "enabledsynthesizer", soundFont: "/soundfont/sonivox.sf2",
          scrollElement: scoreHost, scrollMode: follow ? "offscreen" : "off",
          enableCursor: true
        }
      });
      renderer = api;
      api.error.on((error) => {
        if (controller.signal.aborted) return;
        scoreLoading = false;
        scoreError = error.message || "The notation could not be rendered.";
      });
      api.renderFinished.on(() => { if (!controller.signal.aborted) scoreLoading = false; });
      api.playerReady.on(() => {
        if (controller.signal.aborted) return;
        ready = true;
        synthLevels.clear();
        api.playbackSpeed = speed;
        api.metronomeVolume = metronome ? 1 : 0;
        api.countInVolume = countIn ? 1 : 0;
        applyMix();
      });
      api.playerStateChanged.on((event) => {
        if (controller.signal.aborted) return;
        playing = event.state === 1;
        if (!playing) nextEngine.stop();
      });
      let lastTick = -1;
      api.playerPositionChanged.on((event) => {
        if (controller.signal.aborted) return;
        const seconds = event.currentTime * speed / 1000;
        const whole = Math.floor(seconds * 10) / 10;
        if (current !== whole) current = whole;
        const total = Math.round(event.endTime * speed / 100) / 10;
        if (duration !== total) duration = total;
        // Count-in and stationary position events should not start the TeachMe track.
        if (playing && (event.isSeek || event.currentTick !== lastTick) && (event.currentTick > 0 || lastTick > 0)) {
          nextEngine.synchronize(seconds, event.currentTick, speed, recordedLevels, event.isSeek);
        }
        lastTick = event.currentTick;
      });
      api.playbackRangeChanged.on(({ playbackRange }) => {
        if (!playbackRange) {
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

  async function prepareStems() {
    await engine?.prepare(selectedStems(), true);
  }

  async function togglePlayback() {
    const api = renderer;
    if (!api || !ready || preparing) return;
    if (playing) {
      api.pause();
      return;
    }
    audioError = "";
    preparing = true;
    const attempt = ++playAttempt;
    try {
      await prepareStems();
      if (attempt === playAttempt && api === renderer) {
        applyMix();
        if (!api.play()) audioError = "Playback could not start. Try again.";
      }
    } catch (error) {
      if (attempt === playAttempt && api === renderer) audioError = error instanceof Error ? error.message : "A TeachMe track could not start.";
    } finally {
      if (attempt === playAttempt && api === renderer) preparing = false;
    }
  }

  function stop() {
    playAttempt++;
    preparing = false;
    renderer?.stop();
    engine?.stop();
  }

  function restart() {
    if (renderer) renderer.tickPosition = renderer.playbackRange?.startTick ?? 0;
  }

  function setSpeed(value: number) {
    if (!Number.isFinite(value) || value < 0.2 || value > 3) return;
    speed = value;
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
      if (renderer) renderer.timePosition = seekTarget * 1000 / speed;
    });
  }

  function updateDisplay() {
    if (!renderer) return;
    renderer.settings.display.scale = zoom / 100;
    renderer.settings.display.layoutMode = horizontal ? 1 : 0;
    renderer.settings.player.scrollMode = follow ? 2 : 0;
    renderer.settings.notation.displayTranspositionPitches = tracks.map(() => transpose);
    renderer.updateSettings();
    renderer.render();
  }

  function transposeScore() {
    renderer?.changeTrackTranspositionPitch(tracks, transpose);
    updateDisplay();
    void updateSource(false);
  }

  function toggleFollow() {
    follow = !follow;
    if (renderer) renderer.settings.player.scrollMode = follow ? 2 : 0;
  }

  function showPart(part: string) {
    if (!renderer) return;
    notationPart = part;
    renderer.renderTracks(part === "all" ? tracks : tracks.filter((track) => String(track.index) === part));
  }

  function applyLoop() {
    const api = renderer;
    const score = api?.score;
    const cache = api?.tickCache;
    if (!api || !score || !cache) return;
    const bars = score.masterBars.map((bar) => cache.getMasterBar(bar));
    const range = selectionRange(bars, loopStart, loopEnd);
    if (!range) {
      loopError = "Choose a start and end measure in order.";
      return;
    }
    loopError = "";
    api.playbackRange = range;
    api.isLooping = true;
    loop = true;
    api.tickPosition = range.startTick;
  }

  function clearLoop() {
    if (renderer) {
      renderer.isLooping = false;
      renderer.playbackRange = null;
    }
    loop = false;
    loopError = "";
  }

  function jumpToMeasure() {
    const api = renderer;
    const measure = api?.score?.masterBars[jumpMeasure - 1];
    if (!api?.tickCache || !measure) return;
    const target = api.tickCache.getMasterBarStart(measure);
    const range = api.playbackRange;
    if (range && (target < range.startTick || target >= range.endTick)) clearLoop();
    api.tickPosition = target;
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
    settings.voiceVolumes[preference(track)] = level;
    applyMix();
    saveSettings();
  }

  async function updateSource(persist = true) {
    const active = engine;
    audioError = "";
    if (persist) saveSettings();
    if (active) {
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
    localStorage.removeItem("sheetplayer-theme");
    localStorage.removeItem("sheetplayer-accent");
    location.reload();
  }

  function saveAppearance() {
    localStorage.setItem("sheetplayer-theme", theme);
    localStorage.setItem("sheetplayer-accent", accent);
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await player.requestFullscreen();
    } catch {
      scoreError = "Fullscreen is unavailable in this browser.";
    }
  }

  function keyboard(event: KeyboardEvent) {
    if ((event.target as HTMLElement)?.closest("input, select, textarea, button, [contenteditable]") || event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
    if (event.key === "/") {
      event.preventDefault();
      filter.focus();
    } else if (selected && event.code === "Space") {
      event.preventDefault();
      void togglePlayback();
    } else if (selected && event.key.toLowerCase() === "l") {
      loopOpen = !loopOpen;
    }
  }

  onMount(() => {
    theme = localStorage.getItem("sheetplayer-theme") ?? "system";
    accent = localStorage.getItem("sheetplayer-accent") ?? "#227965";
    startSync();
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    const warm = !connection?.saveData && typeof window.requestIdleCallback === "function"
      ? window.requestIdleCallback(prepareNotation) : undefined;
    void loadCatalog(true);
    if ("serviceWorker" in navigator) void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    return () => {
      request?.abort();
      if (warm !== undefined) window.cancelIdleCallback(warm);
      cancelAnimationFrame(seekFrame);
      renderer?.destroy();
      engine?.destroy();
      void sync?.dispose();
    };
  });
</script>

<svelte:head>
  <title>Sheetplayer</title>
  <meta name="theme-color" content="#172725" />
</svelte:head>

<svelte:window on:keydown={keyboard} />
<svelte:document on:fullscreenchange={() => fullscreen = Boolean(document.fullscreenElement)} />

<div class="app" data-theme={theme} style:--chosen-accent={accent}>
  <header class="topbar">
    <strong>Sheetplayer</strong>
    <button type="button" aria-expanded={settingsOpen} on:click={toggleSettings}>Settings</button>
  </header>

  {#if settingsOpen}
    <section class="preferences" aria-label="Settings">
      <label>Appearance <select bind:value={theme} on:change={saveAppearance}><option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option></select></label>
      <label>Accent <input type="color" bind:value={accent} on:change={saveAppearance} /></label>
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

  <main class="layout">
    <aside class="catalog" aria-label="Score catalog">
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

    <section class="player" aria-label="Score player" bind:this={player}>
      <div class="player-head">
        <h2 tabindex="-1" bind:this={playerHeading}>{selected ? title(selected) : "Choose a score"}</h2>
        <div class="toolbar">
          {#if selected}<button type="button" on:click={copyScoreLink}>Copy link</button>{/if}
          <button type="button" disabled={!selected} on:click={toggleFullscreen}>{fullscreen ? "Exit fullscreen" : "Fullscreen"}</button>
        </div>
      </div>

      {#if openNotice}<p class="muted" role="status">{openNotice}</p>{/if}

      <div class="transport">
        <div class="transport-buttons">
          <button type="button" aria-label="Return to start" title="Return to start" disabled={!ready} on:click={restart}>↤</button>
          <button class="primary" type="button" disabled={!ready || preparing} on:click={togglePlayback}>{preparing ? "Preparing audio…" : playing ? "Pause" : "Play"} <kbd aria-hidden="true">Space</kbd></button>
          <button type="button" disabled={!ready} on:click={stop}>Stop</button>
        </div>
        <label class="seek"><span class="sr-only">Playback position</span><input type="range" min="0" max={Math.max(1, duration)} step="0.1" value={current} disabled={!ready} on:input={(event) => seek(Number(event.currentTarget.value))} /></label>
        <span class="position">{transportTime(current)} / {transportTime(duration)}</span>
      </div>

      {#if audioError}<p class="feedback" role="alert">{audioError}</p>{/if}

      <div class="toolbar">
        <label>Speed <select value={String(speed)} on:change={(event) => setSpeed(Number(event.currentTarget.selectedOptions[0]?.dataset.rate))} disabled={!ready}>
          {#each [...new Set([0.5, 0.65, 0.75, 0.85, 0.95, 1, 1.05, 1.15, 1.25, 1.5, 2, speed])].sort((a, b) => a - b) as rate}
            <option value={String(rate)} data-rate={rate}>{Math.round(rate * 100)}%</option>
          {/each}
        </select></label>
        <button type="button" disabled={!ready} aria-expanded={loopOpen} aria-pressed={loop} on:click={() => loopOpen = !loopOpen}>Loop <kbd aria-hidden="true">L</kbd></button>
        <button type="button" disabled={!ready} aria-pressed={metronome} on:click={() => { metronome = !metronome; if (renderer) renderer.metronomeVolume = metronome ? 1 : 0; }}>Metronome</button>
        <button type="button" disabled={!ready} aria-pressed={countIn} on:click={() => { countIn = !countIn; if (renderer) renderer.countInVolume = countIn ? 1 : 0; }}>Count-in</button>
      </div>

      {#if loopOpen && ready}
        <form class="loop-fields" on:submit|preventDefault={applyLoop}>
          <label>From measure <input type="number" min="1" max={measureCount} required bind:value={loopStart} /></label>
          <label>Through measure <input type="number" min="1" max={measureCount} required bind:value={loopEnd} /></label>
          <button class="primary" type="submit">{loop ? "Update loop" : "Set loop"}</button>
          {#if loop}<button type="button" on:click={clearLoop}>Clear loop</button>{/if}
          {#if loopError}<span role="alert">{loopError}</span>{/if}
        </form>
      {/if}

      {#if selected}
        <div class="toolbar score-tools">
          <label>Show <select value={notationPart} disabled={!tracks.length} on:change={(event) => showPart(event.currentTarget.value)}>
            <option value="all">All parts</option>
            {#each tracks as track}<option value={String(track.index)}>{track.name || `Part ${track.index + 1}`}</option>{/each}
          </select></label>
          <label>Zoom <select bind:value={zoom} on:change={updateDisplay}><option value={75}>75%</option><option value={100}>100%</option><option value={125}>125%</option><option value={150}>150%</option></select></label>
          <form class="measure-jump" on:submit|preventDefault={jumpToMeasure}>
            <label>Measure <input type="number" min="1" max={measureCount || 1} required disabled={!ready} bind:value={jumpMeasure} /></label>
            <button type="submit" disabled={!ready}>Go</button>
          </form>
          <button type="button" disabled={!tracks.length} on:click={() => mixer?.scrollIntoView({ block: "nearest" })}>Voices</button>
          <button type="button" aria-pressed={follow} on:click={toggleFollow}>Follow</button>
          <button type="button" aria-pressed={horizontal} on:click={() => { horizontal = !horizontal; updateDisplay(); }}>Continuous staff</button>
          <label>Transpose <select bind:value={transpose} disabled={!ready} on:change={transposeScore}>
            {#each [-6,-5,-4,-3,-2,-1,0,1,2,3,4,5,6] as step}<option value={step}>{step > 0 ? "+" : ""}{step}</option>{/each}
          </select></label>
        </div>
        {#if scoreLoading}<p class="feedback" role="status">Opening score…</p>{/if}
        {#if scoreError}
          <div class="feedback"><p role="alert">{scoreError}</p><button type="button" on:click={() => selected && loadScore(selected)}>Retry score</button></div>
        {/if}
        <div class="notation" bind:this={scoreHost} aria-label="Sheet music" aria-busy={scoreLoading}></div>
        {#if !scoreLoading && !ready && !scoreError}<p class="muted" role="status">Preparing the playback instrument…</p>{/if}
      {:else}
        <div class="empty">Select a score from the catalog to begin.</div>
      {/if}

      {#if tracks.length}
        <section class="mixer" aria-label="Voice mixer" bind:this={mixer}>
          <div class="mixer-head">
            <h3>Voice mixer</h3>
            {#if hasStems}
              <label>Default sound <select bind:value={settings.globalAudioSource} on:change={() => updateSource()}><option value="virtual">Synthesized</option><option value="recorded">TeachMe</option></select></label>
            {/if}
          </div>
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
        </section>
      {/if}
    </section>
  </main>
</div>
