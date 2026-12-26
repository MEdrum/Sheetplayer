<script lang="ts">
  import { afterNavigate, goto, pushState, replaceState } from "$app/navigation";
  import { onMount, tick } from "svelte";
  import type { AlphaTabApi, model, synth } from "@coderline/alphatab";
  import type { PageData } from "./$types";
  import type { AudioSource, Concert, Score, Settings } from "$lib/types";
  import { sortScores } from "$lib/sort-scores";
  import { dismissOnBackdrop } from "$lib/client/dialog";
  import { BrowserSettings } from "$lib/client/settings-sync";
  import { clickSamples, metronomeSounds, scheduleClick, synthSounds, type MetronomeSound } from "$lib/client/playback-sounds";
  import { playCountIn } from "$lib/client/count-in";
  import { beatTimingKey, beatTimingSeconds, emptyScoreTiming, maxRecordingAdvanceMs, minRecordingAdvanceMs, type LocalTimingPreview, type RecordingAlignment, type RecordingVersion, type SharedScoreTiming, type TapHints, type WarpAnchor, type WarpPoint } from "$lib/score-timing";
  import { renderTimingGuide } from "$lib/client/timing-guide";
  import { alignmentNotes } from "$lib/client/alignment-score";
  import { attachPlaybackMix, type PlaybackMix } from "$lib/client/dynamics";
  import { RecordedVoiceEngine } from "$lib/client/audio-engine";
  import { silentTrack } from "$lib/client/silent-transport";
  import { maxListeningSeconds, midiPrerollSeconds, renderListeningMix, scoreSecondsAtTick } from "$lib/client/background-listening";
  import { SystemFollow } from "$lib/client/system-follow";
  import { PitchPreview } from "$lib/client/pitch-preview";
  import ScorePdf from "$lib/components/ScorePdf.svelte";
  import SingingPreferences from "$lib/components/SingingPreferences.svelte";
  import { invertNotation } from "$lib/client/invert-notation";
  import { shortcutGroups, shortcuts, shortcutFor, shortcutFromEvent, shortcutLabel, type Command, type ShortcutOverrides } from "$lib/client/button-shortcuts";
  import Icon from "$lib/components/Icon.svelte";
  import ShortcutBadge from "$lib/components/ShortcutBadge.svelte";
  import { recordingHasVoiceName, recordingMatchesVoice } from "$lib/client/recording-voices";
  import { cleanMidiLyric } from "$lib/client/midi-lyrics";
  import RecordingTiming from "$lib/components/RecordingTiming.svelte";
  import RevisionInfo from "$lib/components/RevisionInfo.svelte";
  import ChoirConcerts from "$lib/components/ChoirConcerts.svelte";
  import AccentColor from "$lib/components/AccentColor.svelte";
  import { isSingingVoice, loopBoundaryX, selectionRange, transportTime, voiceId } from "$lib/client/rehearsal";
  import type { VoiceGroup } from "$lib/voice-groups";
  import {
    compactMidiTrackLabel, importedMidiAssignment, isMidiTrackKind, isMidiVocalAssignment, midiTrackLabel,
    midiVoiceDivisions, parseMidiTrackAssignment, type MidiTrackAssignment, type MidiTrackAssignments,
    type MidiVocalAssignment, type PersonalMidiTrackAssignments
  } from "$lib/midi-track-assignment";

  export let data: PageData;

  const voiceGroups: VoiceGroup[] = data.voiceGroups;
  const voiceName = (id: string) => voiceGroups.find(({ id: voiceId }) => voiceId === id)?.label ??
    (id ? id[0].toUpperCase() + id.slice(1) : id);
  let settings: Settings = data.initialSettings;
  let scores: Score[] = [];
  let groups: { id: string; name: string; shared?: boolean; owned?: boolean }[] = [];
  let selected: Score | null = null;
  let concerts: Concert[] = [];
  let query = "";
  let catalogLoading = true;
  let sharesRefreshing = false;
  let shareRefreshMessage = "";
  let catalogError = "";
  let uploadOpen = false;
  let uploadInput: HTMLInputElement;
  let uploadGroups: string[] = [];
  let uploadBusy = false;
  let uploadMessage = "";
  let scoreLoading = false;
  let scoreError = "";
  let openNotice = "";
  let jumpMeasure = 1;
  let audioError = "";
  let settingsError = "";
  let settingsOpen = false;
  let selectedSingingTracks = new Set<number>();
  let catalogOpen = false;
  let mixerOpen = false;
  let mixerScrollClosedY = 0;
  let mixerScrollOpenY = 0;
  let mixerHasOpenPosition = false;
  let mixerPanel: HTMLElement;
  type VoiceAction = "mute" | "solo" | "focus";
  let voiceAction: VoiceAction | null = null;
  let voiceSelection = new Set<number>();
  let voiceDialog: HTMLDialogElement;
  let voiceReturnFocus: HTMLElement | null = null;
  const voiceActionLabels = { mute: "Mute voices", solo: "Solo parts", focus: "Focus voices" };
  const voiceKeys: Record<string, string> = { soprano: "s", mezzo: "m", alto: "a", tenor: "t", bass: "b" };
  let voiceNumberBuffer = "";
  let voiceNumberTimer: ReturnType<typeof setTimeout> | undefined;
  let outputVolume = 0.75;
  let faderDrag: {
    pointerId: number;
    startX: number;
    startY: number;
    startValue: number;
    axis: "x" | "y" | null;
    input: HTMLInputElement;
    scrollArea: HTMLElement;
    startScrollLeft: number;
    onValue: (value: number) => void;
  } | null = null;
  let teachMeAdvance = 0;
  let scorePreroll = 0;
  let scorePrerollTicks = 0;
  let localScoreAdvance = 0;
  let sharedTiming = emptyScoreTiming();
  let pendingSharedTiming: SharedScoreTiming | null = null;
  let timingGeneration = 0;
  let timingWrites = new Map<string, Promise<void>>();
  let unavailableRecordings = new Set<string>();
  let audioChoices: Record<number, string> = {};
  let audioOffsets: Record<string, number> = {};
  let showHidden = false;
  type ChoirVisibility = { groupId: string; scoreId: string; recording: string; enabled: number };
  let choirVisibility: ChoirVisibility[] = [];
  let visibilityBusy = false;
  let visibilityMessage = "";
  let visibilityRequest = 0;
  let preview: HTMLAudioElement | undefined;
  type InstallPrompt = Event & { prompt: () => Promise<unknown>; userChoice: Promise<{ outcome: string }> };
  let installPrompt: InstallPrompt | undefined;
  let installed = false;
  let showInstallHelp = false;

  async function installApp() {
    const prompt = installPrompt;
    if (!prompt) {
      showInstallHelp = !showInstallHelp;
      return;
    }
    installPrompt = undefined;
    try {
      await prompt.prompt();
      if ((await prompt.userChoice).outcome === "accepted") installed = true;
    } catch { showInstallHelp = true; }
  }

  let timingPreview: {
    url: string; originalUrl: string; name: string; initialOffset: number; sections: string[]; local?: LocalTimingPreview;
    sectionAt: (index: number) => { start: number; length: number; beats: { time: number; accent: boolean }[] };
    renderReference: (start: number, end: number, signal: AbortSignal) => Promise<AudioBuffer>;
  } | null = null;
  let uploads: { part: number; id: string; name: string; shared: boolean; owned: boolean }[] = [];
  let audioWorking = false;
  let alignmentMessage = "";
  let concertFilter = "";
  let audioDialog: HTMLDialogElement;
  let recordingPart = 0;
  let recordingAssignments: Record<string, number[]> = {};
  let pieceReference = "";
  let sliceReferenceDialog: HTMLDialogElement;
  let referenceStripId = "";
  let sliceDialogMode: "source" | "reference" = "reference";
  $: referenceStrip = mixerRecordings.find(({ id }) => id === referenceStripId);
  let pitchPreferences: Record<string, boolean> = {};
  let applyingWarps = new Set<string>();
  let recordingVersions: Partial<Record<string, RecordingVersion>> = {};
  const recordingVersionLabels = { original: "Original", speed: "Speed corrected", warp: "Time warped" };
  const recordingVersionCommands = { automaticVersion: undefined, originalRecording: "original", speedRecording: "speed", warpRecording: "warp" } as const;
  type MixerRecording = { id: string; url: string; volume: number; muted: boolean; solo: boolean; focused: boolean; reference?: string };
  let mixerRecordings: MixerRecording[] = [];
  let shareRecording = false;
  let scoreHost: HTMLDivElement;
  let player: HTMLElement;
  let playerHeading: HTMLHeadingElement;
  let filter: HTMLInputElement;
  let renderer: AlphaTabApi | null = null;
  let engine: RecordedVoiceEngine | null = null;
  let request: AbortController | null = null;
  let timingFetch: AbortController | undefined;
  let tracks: model.Track[] = [];
  let ready = false;
  let playing = false;
  let preparing = false;
  let playAttempt = 0;
  let backgroundListening = false;
  let listeningAbort: AbortController | undefined;
  let listening: { audio: HTMLAudioElement; key: string; url: string; start: number } | undefined;
  let liveMediaApi: AlphaTabApi | undefined;
  let liveKeeper: { audio: HTMLAudioElement; url: string } | undefined;
  let livePositionPublishedAt = -Infinity;
  let livePausedAt: number | undefined;
  let modeSwitch: { enabled: boolean; controller: AbortController } | undefined;
  let liveSwitchMuted = false;
  let cachedListeningMix: { key: string; wave: Blob } | undefined;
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
  let smoothZoom = 100;
  let pdfView = false;
  let smoothFit = true;
  let smoothContentHeight = 0;
  let measureSmoothContent: ((api: AlphaTabApi, parts: model.Track[]) => number) | undefined;
  const smoothVerticalPadding = 8;
  let levelVolume = false;
  let playbackMix: PlaybackMix | undefined;
  const importedClefs = new WeakMap<model.Staff, { clef: model.Clef; ottava: model.Ottavia }>();
  let pinchStartDistance = 0;
  let pinchStartZoom = 100;
  let followMode: "off" | "regular" | "smooth" = "smooth";
  let shortcutsOpen = false;
  let showShortcutSymbols = true;
  let overrides: ShortcutOverrides = {};
  let capturing: Command | null = null;
  let shortcutError = "";
  let heldKey = "";
  let captureKey = "";
  let viewOpen = false;
  let scoreViewToggle: HTMLButtonElement;
  let measureInput: HTMLInputElement;
  let selectMeasureOnClick = false;
  let practiceOpen = false;
  let loopToggle: HTMLButtonElement;
  let mixerToggle: HTMLButtonElement;
  let metronome = false;
  let metronomeSolo = false;
  let metronomeMuted = false;
  let metronomeFocused = false;
  let metronomeVolume = 1;
  let effectiveMetronomeVolume = 0;
  let metronomeSound: MetronomeSound = "default";
  let synthProgram = -1;
  let trackInstruments: Record<number, number> = {};
  let liveInstruments = "";
  const instrumentKey = () => JSON.stringify([synthProgram, trackInstruments]);
  let instrumentChanges: { track: number; automation: model.Automation; original: number; bank: boolean }[] = [];
  let originalInstruments = new Map<number, { program: number; bank: number }>();
  let clickContext: AudioContext | undefined;
  let metronomeTicks: { tick: number; accent: boolean }[] = [];
  let countIn = false;
  let countInPitch = false;
  let countInAbort: AbortController | null = null;
  let countInPending = false;
  let restoreEnd = false;
  let reachedEnd = false;
  let inviteNotice = Boolean(data.invitationTheme);
  let loop = false;
  let loopOpen = false;
  let loopStart = 1;
  let loopEnd = 1;
  let loopStartTick: number | null = null;
  let loopEndTick: number | null = null;
  let loopLeadIn: synth.PlaybackRange | null = null;
  let visibleLoopRange: synth.PlaybackRange | null = null;
  let manualLoopPlayback = false;
  let manualLoopFirstPassEndTick: number | null = null;
  let manualLoopSeekPending = false;
  let measureCount = 0;
  let loopError = "";
  let pickLoop: "start" | "end" | null = null;
  let pickedStart = 1;
  let currentMeasure = 1;
  let notationPart = "all";
  let soloParts = new Set<number>();
  const pitchPreview = new PitchPreview();
  let fullscreen = false;
  let sync: BrowserSettings | undefined;
  let pairingBusy = false;
  let pairingCode = "";
  let enteredCode = "";
  let pairingMessage = "";
  let setupDismissed = true;
  let singingConfigured = false;
  let deviceLinked = false;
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
  const themeColors = { light: "#efe9ee", dark: "#0d0a0f", amoled: "#000000" };
  let activeTheme: keyof typeof themeColors;
  $: activeTheme = theme === "amoled" ? "amoled" : theme === "dark" || (theme === "system" && systemDark) ? "dark" : "light";
  let transpose = 0;
  let horizontal = false;

  $: activeConcert = concerts.find((concert) => concert.id === concertFilter);
  $: concertScoreIds = activeConcert ? new Set(activeConcert.scoreIds) : null;
  $: personalHidden = new Set(settings.hiddenScores);
  $: choirHidden = new Set(choirVisibility.filter(({ recording, enabled }) => !recording && !enabled)
    .map(({ groupId, scoreId }) => groupId + ":" + scoreId));
  $: hiddenScores = new Set([...personalHidden, ...scores.filter((score) =>
    score.groups?.length && score.groups.every(({ id }) => choirHidden.has(id + ":" + score.id))).map(({ id }) => id)]);
  $: sharedRecordingUsage = Object.fromEntries(choirVisibility.filter(({ recording }) => recording)
    .sort((a, b) => a.enabled - b.enabled).map(({ recording, enabled }) => [recording, Boolean(enabled)]));
  $: visibleScores = scores.filter((score) => (showHidden || !hiddenScores.has(score.id)) && (!concertScoreIds || concertScoreIds.has(score.id)) &&
    score.name.toLowerCase().includes(query.trim().toLowerCase()));
  $: visibleScoreGroups = (() => {
    const groups = new Map<string, { id: string; name: string; scores: Score[] }>();
    for (const score of visibleScores) {
      const scoreGroups = score.visibility === "private" ? [{ id: "private", name: "My uploads" }]
        : score.groups?.length ? score.groups : [{ id: "public", name: "Shared with everyone" }];
      for (const group of scoreGroups) {
        if (!showHidden && choirHidden.has(group.id + ":" + score.id)) continue;
        const section = groups.get(group.id) ?? { ...group, scores: [] };
        section.scores.push(score);
        groups.set(group.id, section);
      }
    }
    return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
  })();
  $: managedRecordings = scoreRecordings(selected, uploads);
  $: usableRecordings = new Set(managedRecordings.filter(({ url }) =>
    canUseRecording(url, { ...sharedRecordingUsage, ...settings.recordingUsage }, audioOffsets, sharedTiming, recordingVersions, teachMeAdvance)).map(({ url }) => url));
  $: mixerRecordingOptions = managedRecordings.filter(({ url }) => usableRecordings.has(url) ||
    (url === pieceReference && (settings.recordingUsage[url] ?? sharedRecordingUsage[url]) !== false));
  $: hasStems = tracks.some((track) => sourceRecordingOptions(
    track, selected, uploads, midiVoiceAssignments, recordingAssignments, usableRecordings
  ).length > 0);

  const title = (score: Score) => score.name.replace(/\.[^.]+$/, "");
  const trackKey = (track: model.Track) => voiceId(track.name, track.index, voiceGroups);
  let personalMidiVoices: PersonalMidiTrackAssignments = {};
  let sharedMidiVoices: MidiTrackAssignments = {};
  let midiVoiceAssignments: MidiTrackAssignments = {};
  let canPublishMidiVoices = false;
  let publishingMidiVoices = false;
  let midiVoiceMessage = "";
  let midiTrackDialog: HTMLDialogElement;
  let editingMidiTrack: model.Track | null = null;
  const midiTrackAssignment = (track: model.Track, assignments: MidiTrackAssignments) =>
    assignments[track.index] ?? importedMidiAssignment(track.name, track.index, voiceGroups);
  const singingLabel = (track: model.Track) => {
    if (selected?.format !== "midi") return track.name;
    const assignment = midiTrackAssignment(track, midiVoiceAssignments);
    if (assignment?.kind !== "choir" || !assignment.register) return "";
    return assignment.division ? `${assignment.register}-${assignment.division}` : assignment.register;
  };
  const singingFamily = (track: model.Track) => {
    if (selected?.format === "midi") {
      const assignment = midiTrackAssignment(track, midiVoiceAssignments);
      if (assignment?.kind === "solo") return "solo";
      if (isMidiVocalAssignment(assignment)) return assignment.register ?? "choir";
    }
    const id = voiceId(singingLabel(track), track.index, voiceGroups);
    return voiceGroups.find(({ id: voiceId }) => id === voiceId || id.startsWith(voiceId + "-"))?.id ?? id.split("-")[0];
  };
  const voiceLabel = (voice: string) => voiceName(voice);
  function displayTrackName(track: model.Track, assignments: MidiTrackAssignments) {
    const name = track.name || `Part ${track.index + 1}`;
    const assignment = selected?.format === "midi" ? midiTrackAssignment(track, assignments) : undefined;
    return assignment ? midiTrackLabel(assignment, name, voiceGroups) : name;
  }
  const preference = (track: model.Track) => `${selected?.id}:${track.index}:${trackKey(track)}`;

  function sourceFor(track: model.Track): AudioSource {
    const source = settings.voiceMixes[preference(track)] ?? settings.voiceMixes[trackKey(track)] ?? settings.globalAudioSource;
    const url = source === "recorded" ? recordedUrl(track) : undefined;
    return source === "recorded" && (transpose !== 0 || !url || !hasRecordingAnalysis(url) ||
      unavailableRecordings.has(track.index + ":" + url)) ? "virtual" : source;
  }

  async function uploadScores(event: SubmitEvent) {
    event.preventDefault();
    const files = uploadInput.files ? Array.from(uploadInput.files) : [];
    if (!files.length) {
      uploadMessage = "Choose one or more files to upload.";
      return;
    }
    uploadBusy = true;
    uploadMessage = "";
    const form = new FormData();
    form.append("groupIds", JSON.stringify(uploadGroups));
    for (const file of files) form.append("files", file, file.name);
    try {
      const response = await fetch("/api/uploads", { method: "POST", body: form });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? "The upload failed.");
      uploadInput.value = "";
      uploadMessage = `${result.uploaded.length} file${result.uploaded.length === 1 ? "" : "s"} uploaded.`;
      await loadCatalog();
    } catch (error) {
      uploadMessage = error instanceof Error ? error.message : "The upload failed.";
    } finally {
      uploadBusy = false;
    }
  }

  function flagEnabled(track: model.Track, flag: "mutedVoices" | "emphasizedVoices", preferences: Settings): boolean {
    const key = preference(track);
    const alias = trackKey(track);
    return preferences[flag].includes(key) || preferences[flag].includes(alias)
      || (flag === "mutedVoices" && (preferences.voiceMixes[key] ?? preferences.voiceMixes[alias]) === "muted");
  }

  function isSilenced(track: model.Track) {
    return (anySolo() && !soloParts.has(track.index)) || flagEnabled(track, "mutedVoices", settings);
  }

  function anySolo() {
    return metronomeSolo || soloParts.size > 0 || mixerRecordings.some((strip) => strip.solo && mixerRecordingUrl(strip));
  }

  function audibleLevel(track: model.Track): number {
    if (isSilenced(track)) return 0;
    return settings.voiceVolumes[preference(track)] ?? settings.voiceVolumes[trackKey(track)] ?? 1;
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
    const levels = tracks.map((track) => ({
      track, mode: sourceFor(track), level: audibleLevel(track),
      focused: flagEnabled(track, "emphasizedVoices", settings)
    }));
    const soloing = anySolo();
    const extraLevels = mixerRecordings.flatMap((strip) => mixerRecordingUrl(strip) && !strip.muted && (!soloing || strip.solo)
      ? [{ id: strip.id, level: strip.volume, focused: strip.focused }] : []);
    const clickLevel = (metronome || metronomeSolo) && !metronomeMuted && (!soloing || metronomeSolo)
      ? metronomeVolume : 0;
    const focusing = (clickLevel > 0 && metronomeFocused)
      || levels.some(({ mode, level, focused }) => mode !== "muted" && level > 0 && focused)
      || extraLevels.some(({ level, focused }) => level > 0 && focused);
    const focusedClickLevel = focusing && !metronomeFocused ? clickLevel * 0.25 : clickLevel;
    // The short clicks contribute less average power than sustained parts.
    let originalPower = 0.25 * clickLevel ** 2;
    let focusedPower = 0.25 * focusedClickLevel ** 2;
    for (const entry of levels) {
      if (entry.mode === "muted") continue;
      originalPower += entry.level ** 2;
      if (focusing && !entry.focused) entry.level *= 0.25;
      focusedPower += entry.level ** 2;
    }
    for (const entry of extraLevels) {
      originalPower += entry.level ** 2;
      if (focusing && !entry.focused) entry.level *= 0.25;
      focusedPower += entry.level ** 2;
    }
    const balance = focusedPower > 0 ? Math.sqrt(originalPower / focusedPower) : 1;
    effectiveMetronomeVolume = focusedClickLevel * balance;
    applyMetronome();
    for (const { track, mode, level } of levels) {
      const volume = level * balance;
      const synth = mode === "virtual" ? volume : 0;
      if (synthLevels.get(track.index) !== synth) {
        renderer?.changeTrackVolume([track], synth);
        synthLevels.set(track.index, synth);
      }
      if (mode === "recorded") recordedLevels[track.index] = volume;
    }
    for (const entry of extraLevels) recordedLevels[entry.id] = entry.level * balance;
    applyLiveOutput();
    engine?.setGains(Object.fromEntries([
      ...Object.entries(sharedTiming.alignments ?? {}).map(([url, analysis]) => [playbackRecordingUrl(url), analysis.gain]),
      ...mixerRecordings.flatMap((strip) => {
        const timing = mixerRecordingTiming(strip);
        const gain = timing.alignments?.[strip.url]?.gain;
        return gain === undefined ? [] : [[playbackRecordingUrl(strip.url, recordingVersions, timing), gain]];
      })
    ]));
    engine?.setOffsets(Object.fromEntries([...tracks.map((track) => {
      const url = recordedUrl(track);
      return [track.index, trackOffset(track, url)];
    }), ...mixerRecordings.map((strip) => [strip.id, mixerRecordingOffset(strip)])]));
    engine?.mix(recordedLevels, playbackMix ? 1 : liveSwitchMuted ? 0 : outputVolume);
    if (playing && liveMediaApi && !backgroundListening) updateLiveKeeper(liveMediaApi);
    if (renderer) paintStaffHighlights(renderer);
  }

  function applyLiveOutput() {
    if (renderer && ready) renderer.masterVolume = (liveSwitchMuted ? 0 : playbackMix ? 1 : outputVolume) * 0.45;
    playbackMix?.update(liveSwitchMuted ? 0 : outputVolume, levelVolume);
  }

  async function loadCatalog(restoreSelection = false) {
    catalogLoading = true;
    try {
      const response = await fetch("/api/catalog");
      if (!response.ok) throw new Error("The catalog is unavailable. Try again.");
      const result = await response.json();
      scores = sortScores(result.scores);
      groups = result.groups ?? [];
      concerts = result.concerts ?? [];
      if (groups.length) void refreshChoirVisibility();
      else choirVisibility = [];
      if (!concerts.some(({ id }) => id === concertFilter)) concertFilter = "";
      catalogError = result.error ?? "";
      if (restoreSelection) {
        const updated = scores.find((score) => score.id === selected?.id);
        if (selected && updated) {
          selected.groups = updated.groups;
          selected.audioOptions = updated.audioOptions;
          selected.audioTracks = updated.audioTracks;
          if (!updated.pdfUrl) pdfView = false;
          selected.pdfUrl = updated.pdfUrl;
          selected = selected;
        }
        restoreScore(true);
      }
    } catch (error) {
      catalogError = error instanceof Error ? error.message : "The catalog is unavailable.";
    } finally {
      catalogLoading = false;
    }
  }

  async function refreshSharedFiles() {
    sharesRefreshing = true;
    shareRefreshMessage = "";
    try {
      const response = await fetch("/api/catalog/refresh", { method: "POST" });
      if (!response.ok) throw new Error("Could not refresh shared files. Try again.");
      const result = await response.json();
      await loadCatalog(true);
      shareRefreshMessage = result.error ?? (result.started
        ? "Share lists refreshed. Files are updated in the background."
        : "The shares were refreshed recently. Try again in a minute.");
    } catch (error) {
      shareRefreshMessage = error instanceof Error ? error.message : "Could not refresh shared files.";
    } finally {
      sharesRefreshing = false;
    }
  }

  function restoreScore(initial = false) {
    const url = new URL(location.href);
    const id = url.searchParams.get("score");
    if (id === selected?.id && scores.some((score) => score.id === id)) return;
    const match = scores.find((score) => score.id === id);
    if (match) {
      if (initial && !scoreHistoryState().scoreHistory) {
        const state = scoreHistoryState();
        replaceState(url, { ...state, scoreHistory: "base" });
        pushState(url, { ...state, scoreHistory: "guard" });
      }
      void loadScore(match, true);
    } else {
      if (selected) {
        releaseScore();
        selected = null;
        ready = playing = preparing = loop = false;
        loopLeadIn = null;
        visibleLoopRange = null;
        manualLoopPlayback = false;
        manualLoopFirstPassEndTick = null;
        manualLoopSeekPending = false;
        tracks = [];
        closeScorePanels();
      }
      if (id && (initial || !catalogLoading) && !catalogError) catalogError = "This score is no longer in the catalog.";
    }
  }

  afterNavigate(({ type }) => {
    if (type !== "enter") restoreScore();
  });

  async function openScore(score: Score) {
    settingsOpen = shortcutsOpen = false;
    if (selected?.id === score.id) {
      void loadScore(score, true);
      return;
    }
    const url = new URL(location.href);
    url.searchParams.set("score", score.id);
    await goto(url, { state: { scoreHistory: "base" } });
    if (location.href === url.href) pushState(url, { scoreHistory: "guard" });
  }

  function closeScorePanels() {
    timingPreview = null;
    document.querySelectorAll<HTMLDialogElement>("dialog[open]").forEach((dialog) => dialog.close());
    editingMidiTrack = null;
    voiceAction = null;
    capturing = null;
    pickLoop = null;
    settingsOpen = shortcutsOpen = catalogOpen = mixerOpen = loopOpen = viewOpen = practiceOpen = false;
    mixerScrollClosedY = mixerScrollOpenY = 0;
    mixerHasOpenPosition = false;
    scoreHost?.style.removeProperty("--mixer-scroll-start");
    scoreHost?.style.removeProperty("--mixer-scroll-space");
    if (renderer) renderer.settings.player.enableSeekToClick = true;
  }

  function scoreHistoryState(): App.PageState {
    // Read the persisted SvelteKit state because hydration resets page.state.
    return history.state?.["sveltekit:states"] ?? {};
  }

  function scoreBackStep() {
    if (scoreHistoryState().scoreHistory !== "base" || !selected ||
        new URL(location.href).searchParams.get("score") !== selected.id) return;
    closeScorePanels();
    playerHeading?.focus({ preventScroll: true });
  }

  function closePlayerOverlays() {
    if (loopOpen) toggleLoopControls();
    if (mixerOpen) void setMixerOpen(false);
  }

  function togglePlayerTools(panel: "view" | "practice") {
    viewOpen = panel === "view" && !viewOpen;
    practiceOpen = panel === "practice" && !practiceOpen;
    if (viewOpen || practiceOpen) closePlayerOverlays();
  }

  function dismissPanels(event: PointerEvent) {
    const target = event.target;
    if (!(target instanceof Element) || target.closest("dialog")) return;
    if (!target.closest(".catalog-menu, [aria-label='Scores']")) catalogOpen = false;
    if (selected && !target.closest(".preferences, button[aria-label='Settings']")) settingsOpen = false;
    if (shortcutsOpen && !target.closest(".shortcut-settings, .shortcut-toggle")) toggleShortcutSettings();
  }

  function rearmScoreBackStep(event: PointerEvent | KeyboardEvent) {
    const state = scoreHistoryState();
    if (!selected || state.scoreHistory !== "base" ||
        (event instanceof KeyboardEvent && (event.altKey || event.metaKey || event.ctrlKey ||
          ["Alt", "Control", "Meta", "Shift", "BrowserBack", "BrowserForward"].includes(event.key)))) return;
    pushState(location.href, { ...state, scoreHistory: "guard" });
  }

  function releaseScore() {
    sliceReferenceDialog?.close();
    scorePreroll = scorePrerollTicks = 0;
    timingPreview = null;
    midiTrackDialog?.close();
    audioDialog?.close();
    editingMidiTrack = null;
    request?.abort();
    cancelCountIn();
    restoreEnd = reachedEnd = false;
    followObserver?.disconnect();
    smoothContentHeight = 0;
    cancelAnimationFrame(seekFrame);
    finishScoreZoom();
    pinchStartDistance = 0;
    seekFrame = 0;
    revealScrub = false;
    playAttempt++;
    cancelModeSwitch();
    liveSwitchMuted = false;
    cachedListeningMix = undefined;
    clearLiveMedia();
    clearListening();
    renderer?.destroy();
    engine?.destroy();
    renderer = null;
    instrumentChanges = [];
    engine = null;
    playbackMix = undefined;
    pitchPreview.stop();
  }

  async function loadScore(score: Score, reveal = false) {
    releaseScore();
    unavailableRecordings = new Set();
    const nextEngine = new RecordedVoiceEngine((voice, url, reason) => {
      if (engine !== nextEngine) return;
      const strip = mixerRecordings.find(({ id }) => id === voice);
      if (strip && playbackRecordingUrl(strip.url, recordingVersions, mixerRecordingTiming(strip)) === url) {
        unavailableRecordings = new Set([...unavailableRecordings, voice + ":" + strip.url]);
        const recording = scoreRecordings().find((item) => item.url === strip.url);
        audioError = `${recording?.name ?? "The added recording"} could not play. ${reason}`;
        applyMix();
        return;
      }
      const track = tracks.find(({ index }) => String(index) === voice);
      const original = track && recordedUrl(track);
      if (!track || !original || playbackRecordingUrl(original) !== url) return;
      unavailableRecordings = new Set([...unavailableRecordings, voice + ":" + original]);
      const name = displayTrackName(track, midiVoiceAssignments);
      const recording = recordingOptions(track).find((option) => option.url === original);
      audioError = `Using synthesized audio for ${name}. ${recording?.name ?? "The recording"} could not play. ${recordingVersion(original) !== "original" ? "Try the original in Score audio. " + reason : reason}`;
      applyMix();
    });
    engine = nextEngine;
    const controller = new AbortController();
    request = controller;
    selected = score;
    showHidden = false;
    pdfView = false;
    trackInstruments = readScoreSettings("track-instruments", score.id);
    audioChoices = readScoreSettings("recordings", score.id);
    audioOffsets = readScoreSettings("recording-offsets", score.id);
    recordingVersions = readScoreSettings("recording-versions", score.id);
    const savedMixerRecordings = readScoreSettings("mixer-recordings", score.id);
    mixerRecordings = Array.isArray(savedMixerRecordings) ? savedMixerRecordings.filter((strip): strip is MixerRecording =>
      typeof strip?.id === "string" && strip.id.startsWith("extra-") &&
      typeof strip.url === "string" && Number.isFinite(strip.volume)
    ).map((strip) => ({ ...strip, volume: Math.max(0, Math.min(1, strip.volume)), solo: false })) : [];
    const legacyUsage = readScoreSettings("recording-usage", score.id);
    const migrated = Object.entries(legacyUsage).filter((entry): entry is [string, boolean] =>
      entry[0].startsWith("/api/scores/" + score.id + "/") && typeof entry[1] === "boolean");
    if (migrated.length) {
      settings.recordingUsage = { ...Object.fromEntries(migrated), ...settings.recordingUsage };
      saveSettings();
      localStorage.removeItem("sheetplayer-recording-usage:" + score.id);
    }
    uploads = [];
    audioWorking = false;
    alignmentMessage = "";
    recordingPart = 0;
    recordingAssignments = readScoreSettings("recording-assignments", score.id);
    const savedReference = readScoreSettings("piece-reference", score.id);
    const previousReferences = [...new Set(Object.values(readScoreSettings("recording-references", score.id)).filter(Boolean))];
    pieceReference = typeof savedReference === "string" ? savedReference
      : previousReferences.length === 1 && typeof previousReferences[0] === "string" ? previousReferences[0] : "";
    sliceReferenceDialog?.close();
    pitchPreferences = readScoreSettings("recording-pitch", score.id);
    shareRecording = false;
    void loadRecordings(score, controller.signal);
    personalMidiVoices = sharedMidiVoices = midiVoiceAssignments = {};
    canPublishMidiVoices = publishingMidiVoices = false;
    midiVoiceMessage = "";
    if (score.format === "midi") {
      try {
        const saved = JSON.parse(localStorage.getItem("sheetplayer-midi-voices:" + score.id) ?? "{}");
        personalMidiVoices = Object.fromEntries(Object.entries(saved).flatMap(([index, value]) => {
          const assignment = value === "auto" ? value : parseMidiTrackAssignment(value);
          return assignment ? [[index, assignment]] : [];
        }));
      } catch { /* Use the imported track labels if saved assignments are unreadable. */ }
      updateMidiVoiceAssignments();
    }
    localScoreAdvance = Number(localStorage.getItem("sheetplayer-teachme-timing:" + score.id)) || 0;
    teachMeAdvance = localScoreAdvance;
    sharedTiming = emptyScoreTiming();
    pendingSharedTiming = null;
    timingWrites = new Map();
    void loadSharedTiming(score, controller.signal);
    voiceAction = null;
    catalogOpen = mixerOpen = loopOpen = viewOpen = practiceOpen = false;
    mixerScrollClosedY = mixerScrollOpenY = 0;
    mixerHasOpenPosition = false;
    scoreHost?.style.removeProperty("--mixer-scroll-start");
    scoreHost?.style.removeProperty("--mixer-scroll-space");
    currentMeasure = 1;
    lastFollowMeasure = -1;
    systemFollow.reset();
    pickLoop = null;
    loopStartTick = loopEndTick = null;
    loopLeadIn = null;
    visibleLoopRange = null;
    manualLoopPlayback = false;
    manualLoopFirstPassEndTick = null;
    manualLoopSeekPending = false;
    scoreLoading = true;
    scoreError = audioError = loopError = openNotice = "";
    ready = playing = preparing = loop = false;
    current = duration = measureCount = 0;
    tracks = [];
    notationPart = "all";
    soloParts = new Set();
    metronomeSolo = false;
    synthLevels.clear();
    transpose = 0;
    if (reveal) {
      await tick();
      if (controller.signal.aborted) return;
      playerHeading.focus({ preventScroll: true });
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
        core: { fontDirectory: "/font/", enableLazyLoading: true, includeNoteBounds: true },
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
      measureSmoothContent = (target, parts) => {
        if (!parts.length) return 0;
        const settings = new alphaTab.Settings();
        Object.assign(settings.display, target.settings.display, {
          scale: 1, layoutMode: alphaTab.LayoutMode.Horizontal, padding: [0, 0, 0, 0]
        });
        Object.assign(settings.notation, target.settings.notation);
        settings.core.enableLazyLoading = true;
        const layout = new alphaTab.rendering.ScoreRenderer(settings);
        layout.width = Math.max(1, scoreHost.offsetWidth);
        let height = 0;
        layout.renderFinished.on((result) => { height = result.totalHeight; });
        try {
          layout.renderTracks(parts);
          return height;
        } finally {
          layout.destroy();
        }
      };
      const cursor = new alphaTab.ToNextBeatAnimatingCursorHandler();
      cursor.placeBarCursor = (element, beat) => {
        const { x, y, w, h } = beat.barBounds.masterBarBounds.lineAlignedBounds;
        element.setBounds(x, y, w, h);
      };
      cursor.placeBeatCursor = (element, beat, x) => {
        const { y, h } = beat.barBounds.masterBarBounds.lineAlignedBounds;
        element.transitionToX(0, x);
        element.setBounds(x, y, 1, h);
        if (listening && playing && !document.hidden && followMode === "smooth" && !zoomRendering) {
          scoreHost.scrollLeft = Math.max(0, x + api.settings.player.scrollOffsetX);
        }
      };
      api.customCursorHandler = cursor;
      followObserver = new ResizeObserver(() => {
        if (controller.signal.aborted) return;
        alignScoreCursors();
        if (followMode === "smooth" && api.score) {
          const offsetChanged = updateFollowOffset();
          const scaleChanged = applySmoothScale(api, api.tracks);
          if (offsetChanged || scaleChanged) {
            api.updateSettings();
            api.render();
          }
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
          if (note) playPitchReferences([note.realValue + transpose], 0, 0.58);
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
          applyLoop(!playing && !preparing);
        }
      }, { signal: controller.signal });
      api.error.on((error) => {
        if (controller.signal.aborted) return;
        finishScoreZoom();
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
          alignScoreCursors();
          paintStaffHighlights(api);
          paintLoop(api, visibleLoopRange, loopStart, loopEnd, pickLoop === "end" ? pickedStart : null);
          if (zoomRendering) revealRenderedZoom(api);
        }
      });
      const metronomeEvent = alphaTab.midi.MidiEventType.AlphaTabMetronome;
      api.midiEventsPlayedFilter = [metronomeEvent];
      api.midiLoad.on((file) => {
        scorePrerollTicks = file.tickShift;
        scorePreroll = midiPrerollSeconds(file.tickShift, file.division);
        metronomeTicks = file.events.flatMap((event) => event.type === metronomeEvent
          ? [{ tick: event.tick - file.tickShift, accent: (event as import("@coderline/alphatab").midi.AlphaTabMetronomeEvent).metronomeNumerator === 0 }]
          : []);
      });
      api.midiEventsPlayed.on(({ events }) => {
        if (controller.signal.aborted || backgroundListening || !playing ||
            metronomeSound === "default" || !outputVolume || !effectiveMetronomeVolume) return;
        const context = playbackMix?.context ?? clickContext;
        if (context?.state !== "running") return;
        const event = events.find((event) => event.type === metronomeEvent) as import("@coderline/alphatab").midi.AlphaTabMetronomeEvent | undefined;
        if (event) scheduleClick(context, clickSamples(metronomeSound, event.metronomeNumerator === 0, context.sampleRate),
          effectiveMetronomeVolume * (playbackMix ? 1 : outputVolume), context.currentTime, playbackMix?.input);
      });
      api.playerReady.on(() => {
        if (controller.signal.aborted) return;
        playbackMix ??= attachPlaybackMix(api, controller.signal);
        nextEngine.setOutput(playbackMix);
        ready = true;
        chooseDefaultTutti();
        synthLevels.clear();
        api.playbackSpeed = speed;
        nextEngine.preload(selectedStems());
        applyMix();
      });
      api.beatMouseUp.on((beat) => {
        if (livePausedAt !== undefined && beat && !pickLoop && api.tickCache) {
          current = livePausedAt = secondsAtTick(api, api.tickCache.getBeatStart(beat));
        }
        if (listening && beat && !pickLoop && api.tickCache) {
          seekListening(secondsAtTick(api, api.tickCache.getBeatStart(beat)));
        }
      });
      api.playerStateChanged.on((event) => {
        if (controller.signal.aborted || backgroundListening) return;
        playing = event.state === 1;
        if (!playing) {
          liveKeeper?.audio.pause();
          nextEngine.stop();
          if (pendingSharedTiming) applySharedTiming(pendingSharedTiming);
        }
        if (!playing && restoreEnd) {
          restoreEnd = false;
          reachedEnd = true;
          api.tickPosition = Math.max(0, api.endTick - 1);
          current = duration;
        }
        publishLivePosition(api, true);
      });
      let lastTick = -1;
      api.playerPositionChanged.on((event) => {
        if (controller.signal.aborted || (listening && document.hidden) || restoreEnd) return;
        if (!playing && livePausedAt !== undefined) return;
        if (reachedEnd && event.currentTick < api.endTick - 1) reachedEnd = false;
        if (manualLoopPlayback && loop && !backgroundListening && !manualLoopSeekPending) {
          const range = visibleLoopRange;
          const endTick = manualLoopFirstPassEndTick ?? range?.endTick;
          if (range && endTick !== undefined && event.currentTick >= endTick) {
            manualLoopFirstPassEndTick = null;
            manualLoopSeekPending = true;
            api.tickPosition = range.startTick;
          }
        } else if (manualLoopSeekPending && event.isSeek) {
          manualLoopSeekPending = false;
        }
        const bar = barAtTick(api, event.currentTick);
        if (bar) {
          currentMeasure = bar.masterBar.index + 1;
          if (document.activeElement !== measureInput) jumpMeasure = currentMeasure;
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
        const seconds = playbackToScoreTime(event.currentTime);
        const whole = reachedEnd ? duration : Math.max(0, Math.floor(seconds * 10) / 10);
        if (current !== whole) current = whole;
        const total = Math.round(playbackToScoreTime(event.endTime) * 10) / 10;
        if (duration !== total) duration = total;
        // Count-in and stationary position events should not start the TeachMe track.
        if (!backgroundListening && playing && (event.isSeek || event.currentTick !== lastTick) && (event.currentTick > 0 || lastTick > 0)) {
          nextEngine.synchronize(seconds, event.currentTick, speed, recordedLevels, playbackMix ? 1 : outputVolume, event.isSeek, teachMeAdvance);
        }
        publishLivePosition(api, event.isSeek, Math.max(0, seconds));
        lastTick = event.currentTick;
      });
      api.playbackRangeChanged.on(({ playbackRange }) => {
        if (!controller.signal.aborted && !playbackRange && !manualLoopPlayback) {
          loop = false;
          loopLeadIn = null;
          visibleLoopRange = null;
          api.isLooping = false;
        }
      });
      api.playerFinished.on(() => {
        if (controller.signal.aborted || backgroundListening) return;
        if (manualLoopPlayback && loop && visibleLoopRange) {
          manualLoopFirstPassEndTick = null;
          manualLoopSeekPending = false;
          api.tickPosition = visibleLoopRange.startTick;
          void togglePlayback();
        } else {
          finishLoopLeadIn(api);
          if (!loop) restoreEnd = true;
        }
      });
      tracks = parsed.tracks;
      originalInstruments = new Map(tracks.map(({ index, playbackInfo }) =>
        [index, { program: playbackInfo.program, bank: playbackInfo.bank }]));
      instrumentChanges = [];
      const { Instrument, Bank } = alphaTab.model.AutomationType;
      for (const track of tracks) {
        if (track.playbackInfo.primaryChannel === 9 || track.isPercussion) continue;
        for (const staff of track.staves) for (const bar of staff.bars) {
          for (const voice of bar.voices) for (const beat of voice.beats) {
            for (const automation of beat.automations) {
              if (automation.type === Instrument || automation.type === Bank) {
                instrumentChanges.push({ track: track.index, automation, original: automation.value, bank: automation.type === Bank });
              }
            }
          }
        }
      }
      setScoreInstruments();
      liveInstruments = instrumentKey();
      if (score.format === "midi") {
        const fitOnOpen = followMode === "smooth" && smoothFit;
        if (fitOnOpen) {
          await loadSharedMidiVoices(score, parsed.tracks, AbortSignal.any([
            controller.signal, AbortSignal.timeout(3000)
          ]), false);
          if (controller.signal.aborted) return;
        }
        normalizeMidiClefs(alphaTab.model);
        for (const track of tracks) for (const staff of track.staves) for (const bar of staff.bars) {
          for (const voice of bar.voices) for (const beat of voice.beats) {
            if (beat.lyrics) beat.lyrics = beat.lyrics.map((line) => typeof line === "string" ? cleanMidiLyric(line) : line);
          }
        }
        if (!fitOnOpen) void loadSharedMidiVoices(score, parsed.tracks, controller.signal);
      }
      measureCount = parsed.masterBars.length;
      loopStart = jumpMeasure = 1;
      loopEnd = Math.min(4, measureCount);
      updateFollowOffset();
      applySmoothScale(api, tracks);
      api.updateSettings();
      api.renderScore(parsed, tracks.map((track) => track.index));
    } catch (error) {
      if (controller.signal.aborted) return;
      scoreLoading = false;
      scoreError = error instanceof Error ? error.message : "The score could not be opened.";
    }
  }

  function selectedStems() {
    return Object.fromEntries([...tracks.flatMap((track) => {
      const url = recordedUrl(track);
      return url && sourceFor(track) === "recorded" ? [[String(track.index), playbackRecordingUrl(url)]] : [];
    }), ...mixerRecordings.flatMap((strip) => {
      const url = mixerRecordingUrl(strip);
      return url ? [[strip.id, playbackRecordingUrl(url, recordingVersions, mixerRecordingTiming(strip))]] : [];
    })]);
  }

  function secondsAtTick(api: AlphaTabApi, position: number) {
    return scoreSecondsAtTick(api.tickCache?.masterBars ?? [], position, api.score?.tempo ?? 120);
  }

  function playbackToScoreTime(milliseconds: number) {
    return milliseconds * speed / 1000 - scorePreroll;
  }

  function scoreToPlaybackTime(seconds: number) {
    return (seconds + scorePreroll) * 1000 / speed;
  }

  function scorePosition(api: AlphaTabApi) {
    if (listening) return listening.start + listening.audio.currentTime;
    if (livePausedAt !== undefined) return livePausedAt;
    return Math.max(0, playbackToScoreTime(api.timePosition));
  }

  function syncListeningPosition() {
    if (!listening || !renderer || document.hidden) return;
    if (listening.audio.ended && !loop) {
      reachedEnd = true;
      renderer.tickPosition = Math.max(0, renderer.endTick - 1);
      current = duration;
    } else {
      reachedEnd = false;
      const position = scorePosition(renderer);
      if (liveSwitchMuted) current = position;
      else renderer.timePosition = scoreToPlaybackTime(position);
    }
  }

  function watchListeningPosition() {
    cancelAnimationFrame(listeningFrame);
    if (document.hidden || !listening) return;
    syncListeningPosition();
    if (listening.audio.paused) return;
    const update = (now: number) => {
      if (!listening || listening.audio.paused || document.hidden) return;
      if (now - listeningFrameTime >= 50) {
        if (renderer) enforceBackgroundLoop(renderer, listening.audio);
        syncListeningPosition();
        listeningFrameTime = now;
      }
      listeningFrame = requestAnimationFrame(update);
    };
    listeningFrame = requestAnimationFrame(update);
  }

  function enforceBackgroundLoop(api: AlphaTabApi, audio: HTMLAudioElement) {
    if (listening?.audio !== audio || !manualLoopPlayback || !loop || !visibleLoopRange) return;
    const endTick = manualLoopFirstPassEndTick ?? visibleLoopRange.endTick;
    if (listening.start + audio.currentTime >= secondsAtTick(api, endTick)) {
      manualLoopFirstPassEndTick = null;
      seekListening(secondsAtTick(api, visibleLoopRange.startTick));
    }
  }

  function seekListening(seconds: number): boolean {
    if (!listening) return false;
    const { audio, start } = listening;
    const end = Number.isFinite(audio.duration) ? audio.duration : Infinity;
    const offset = Math.max(0, Math.min(end, seconds - start));
    if (Math.abs(audio.currentTime - offset) > 0.001) audio.currentTime = offset;
    lastFollowMeasure = -1;
    syncListeningPosition();
    publishListeningPosition();
    return true;
  }

  const nativeMediaActions = ["play", "pause", "stop", "seekto", "seekbackward", "seekforward"] as const;

  function setNativeMediaAction(action: MediaSessionAction, handler: MediaSessionActionHandler | null) {
    try { navigator.mediaSession?.setActionHandler(action, handler); } catch { /* Optional browser action. */ }
  }

  function publishLivePosition(api: AlphaTabApi, force = false, position = reachedEnd ? duration : scorePosition(api)) {
    const session = navigator.mediaSession;
    if (!session || liveMediaApi !== api || backgroundListening) return;
    const now = performance.now();
    if (!force && now - livePositionPublishedAt < 1000) return;
    livePositionPublishedAt = now;
    session.playbackState = playing ? "playing" : "paused";
    const end = secondsAtTick(api, api.endTick);
    if (Number.isFinite(end) && end > 0) session.setPositionState?.({
      duration: end, playbackRate: speed, position: Math.max(0, Math.min(end, position))
    });
  }

  function startLiveMedia(api: AlphaTabApi) {
    if (liveMediaApi !== api) {
      liveMediaApi = api;
      if (navigator.mediaSession && typeof MediaMetadata !== "undefined" && selected) {
        navigator.mediaSession.metadata = new MediaMetadata({ title: title(selected) });
      }
      const active = () => liveMediaApi === api && api === renderer && !backgroundListening;
      setNativeMediaAction("play", () => {
        if (!active() || preparing || playing) return;
        api.player?.output.activate();
        void togglePlayback(true);
      });
      setNativeMediaAction("pause", () => {
        if (!active()) return;
        cancelModeSwitch();
        livePausedAt = reachedEnd ? duration : Math.max(current, scorePosition(api));
        playAttempt++;
        cancelCountIn();
        preparing = playing = false;
        api.pause();
        engine?.stop();
        liveKeeper?.audio.pause();
        current = livePausedAt;
        publishLivePosition(api, true);
      });
      setNativeMediaAction("stop", () => { if (active()) stop(); });
      setNativeMediaAction("seekto", ({ seekTime }) => {
        if (active() && seekTime !== undefined) seekScorePosition(api, seekTime);
      });
      setNativeMediaAction("seekbackward", ({ seekOffset }) => {
        if (active()) seekScorePosition(api, scorePosition(api) - (seekOffset ?? 10));
      });
      setNativeMediaAction("seekforward", ({ seekOffset }) => {
        if (active()) seekScorePosition(api, scorePosition(api) + (seekOffset ?? 10));
      });
    }
    publishLivePosition(api, true);
    updateLiveKeeper(api);
  }

  function updateLiveKeeper(api: AlphaTabApi) {
    if (Object.values(recordedLevels).some((level) => level > 0)) {
      liveKeeper?.audio.pause();
      return;
    }
    // A native media element can keep the tab active. Its position never drives the live engine.
    try {
      if (!liveKeeper) {
        const seconds = secondsAtTick(api, api.endTick);
        if (!Number.isFinite(seconds) || seconds <= 0) return;
        const url = URL.createObjectURL(silentTrack(seconds));
        const audio = new Audio(url);
        audio.dataset.sheetplayerKeepalive = "";
        audio.title = selected ? title(selected) : "Sheetplayer";
        audio.loop = true;
        liveKeeper = { audio, url };
      }
      if (liveKeeper.audio.paused) void liveKeeper.audio.play().catch(() => undefined);
    } catch { /* The live player can run independently of the keepalive. */ }
  }

  function clearLiveMedia() {
    if (!liveMediaApi) return;
    liveMediaApi = undefined;
    livePausedAt = undefined;
    if (liveKeeper) {
      const { audio, url } = liveKeeper;
      liveKeeper = undefined;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      URL.revokeObjectURL(url);
    }
    for (const action of nativeMediaActions) setNativeMediaAction(action, null);
    if (navigator.mediaSession) {
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = "none";
      navigator.mediaSession.setPositionState?.();
    }
  }

  function publishListeningPosition() {
    const session = navigator.mediaSession;
    if (!session || !listening) return;
    const { audio } = listening;
    session.playbackState = audio.paused ? "paused" : "playing";
    if (Number.isFinite(audio.duration) && audio.duration > 0) session.setPositionState?.({
      duration: audio.duration, position: Math.min(audio.currentTime, audio.duration), playbackRate: audio.playbackRate
    });
  }

  function clearListening(keepPlaying = false) {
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
    if (!keepPlaying) playing = false;
    if (navigator.mediaSession) {
      for (const action of nativeMediaActions) setNativeMediaAction(action, null);
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = "none";
      navigator.mediaSession.setPositionState?.();
    }
  }

  function setAudioSessionType(type: "auto" | "playback") {
    const audioSession = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (audioSession) audioSession.type = type;
  }

  function cancelModeSwitch() {
    const pending = modeSwitch;
    modeSwitch = undefined;
    pending?.controller.abort();
  }

  function storeBackgroundMode(enabled: boolean) {
    backgroundListening = enabled;
    localStorage.setItem("sheetplayer-background-listening", enabled ? "on" : "off");
  }

  async function setBackgroundListening(enabled: boolean) {
    cancelModeSwitch();
    if (enabled === backgroundListening) return;
    const api = renderer;
    const position = api ? scorePosition(api) : 0;
    if (!api || !ready || !playing) {
      playAttempt++;
      preparing = false;
      clearListening();
      clearLiveMedia();
      api?.pause();
      engine?.stop();
      cancelCountIn();
      storeBackgroundMode(enabled);
      if (!enabled) setAudioSessionType("auto");
      if (api && ready) api.timePosition = scoreToPlaybackTime(position);
      return;
    }

    const controller = new AbortController();
    modeSwitch = { enabled, controller };
    try {
      if (enabled) await playListening(api, position, controller.signal);
      else await switchToLive(api, controller.signal);
    } finally {
      if (modeSwitch?.controller === controller) modeSwitch = undefined;
    }
  }

  async function switchToLive(api: AlphaTabApi, signal: AbortSignal) {
    const previous = listening;
    const active = engine;
    if (!previous) return;
    const position = () => previous.start + previous.audio.currentTime;
    const stillCurrent = () => !signal.aborted && renderer === api && listening === previous && !previous.audio.paused;
    let starting = false;
    try {
      api.player?.output.activate();
      await prepareSynthSound(api);
      await active?.prepare(selectedStems(), true);
      if (!stillCurrent()) return;
      await active?.cue(position(), speed, teachMeAdvance);
      if (!stillCurrent()) return;

      liveSwitchMuted = true;
      applyLiveOutput();
      api.timePosition = scoreToPlaybackTime(position());
      starting = true;
      if (!await startLiveForSwitch(api, signal)) {
        if (stillCurrent()) audioError = "Live audio did not start. Background listening is still playing.";
        return;
      }
      if (!stillCurrent()) return;
      const at = position();
      api.timePosition = scoreToPlaybackTime(at);
      clearListening(true);
      storeBackgroundMode(false);
      setAudioSessionType("auto");
      liveSwitchMuted = false;
      applyLiveOutput();
      active?.synchronize(at, api.tickPosition, speed, recordedLevels, playbackMix ? 1 : outputVolume, true, teachMeAdvance);
      startLiveMedia(api);
      activateClick();
    } catch (error) {
      if (!signal.aborted && renderer === api) audioError = error instanceof Error ? error.message : "Live playback could not start.";
    } finally {
      if (starting && renderer === api && backgroundListening) {
        api.pause();
        active?.stop();
        liveSwitchMuted = false;
        applyLiveOutput();
      }
    }
  }

  function startLiveForSwitch(api: AlphaTabApi, signal: AbortSignal) {
    return new Promise<boolean>((resolve) => {
      const canceled = () => finish(false);
      const changed = ({ state }: { state: number }) => { if (state === 1) finish(true); };
      const timer = setTimeout(canceled, 3000);
      function finish(started: boolean) {
        clearTimeout(timer);
        api.playerStateChanged.off(changed);
        signal.removeEventListener("abort", canceled);
        resolve(started);
      }
      api.playerStateChanged.on(changed);
      signal.addEventListener("abort", canceled, { once: true });
      if (signal.aborted || !api.play()) finish(false);
    });
  }

  async function playListening(api: AlphaTabApi, position: number, handoff?: AbortSignal) {
    const attempt = ++playAttempt;
    if (!handoff) preparing = true;
    audioError = "";
    if (attempt !== playAttempt || api !== renderer) return;
    if (!handoff && pendingSharedTiming) applySharedTiming(pendingSharedTiming);
    else applyMix();
    const range = api.playbackRange ?? undefined;
    const scoreEnd = playbackToScoreTime(api.endTime);
    const fullScoreMix = Boolean(range) && scoreEnd <= maxListeningSeconds;
    const exportRange = fullScoreMix ? undefined : range;
    const start = exportRange ? secondsAtTick(api, exportRange.startTick) : 0;
    const end = exportRange ? secondsAtTick(api, exportRange.endTick) : scoreEnd;
    setScoreInstruments();
    const mix = {
      start, end, advance: teachMeAdvance, output: outputVolume, metronome: effectiveMetronomeVolume > 0,
      metronomeVolume: effectiveMetronomeVolume, metronomeSound, synthProgram, trackInstruments, levelVolume,
      clicks: effectiveMetronomeVolume > 0 && metronomeSound !== "default"
        ? metronomeTicks.map(({ tick, accent }) => ({ time: secondsAtTick(api, tick), accent })) : [],
      tracks: new Map(synthLevels), transpose, playbackRange: exportRange,
      prerollTicks: scorePrerollTicks, prerollSeconds: scorePreroll,
      stems: [...tracks.flatMap((track) => {
        const url = recordedUrl(track);
        const level = recordedLevels[track.index];
        return url && level > 0 ? [{ url: playbackRecordingUrl(url), level, advance: trackOffset(track) }] : [];
      }), ...mixerRecordings.flatMap((strip) => {
        const url = mixerRecordingUrl(strip);
        const level = recordedLevels[strip.id];
        return url && level > 0 ? [{ url: playbackRecordingUrl(url, recordingVersions, mixerRecordingTiming(strip)),
          level, advance: mixerRecordingOffset(strip) }] : [];
      })]
    };
    const leadIn = Boolean(loopLeadIn);
    const renderKey = JSON.stringify({
      ...mix,
      tracks: [...mix.tracks],
      recordingRevisions: mix.stems.map(({ url }) => sharedTiming.alignments?.[url]?.revision)
    });
    const key = JSON.stringify([renderKey, leadIn]);
    let candidate: typeof listening;
    audioError = "";
    try {
      if (listening?.key !== key) {
        if (!handoff) clearListening();
        if (!handoff && fullScoreMix) {
          manualLoopPlayback = true;
          manualLoopFirstPassEndTick = null;
          manualLoopSeekPending = false;
          if (api.playbackRange) api.playbackRange = null;
        }
        const controller = new AbortController();
        listeningAbort = controller;
        const signal = handoff ? AbortSignal.any([controller.signal, handoff]) : controller.signal;
        let wave = cachedListeningMix?.key === renderKey ? cachedListeningMix.wave : undefined;
        if (!wave) {
          const alphaTab = await loadNotationEngine();
          signal.throwIfAborted();
          try {
            wave = await renderListeningMix(api, new alphaTab.synth.AudioExportOptions(), mix, signal);
          } catch (error) {
            controller.abort();
            throw error;
          }
          if (attempt !== playAttempt || api !== renderer || signal.aborted) return;
          cachedListeningMix = { key: renderKey, wave };
        }
        if (attempt !== playAttempt || signal.aborted || (handoff && !playing)) return;
        const url = URL.createObjectURL(wave);
        const audio = new Audio(url);
        audio.loop = Boolean(exportRange) && !leadIn;
        audio.preservesPitch = true;
        candidate = { audio, key, url, start };
        if (!handoff) listening = candidate;
        const updateState = () => {
          if (listening?.audio !== audio) return;
          playing = !audio.paused && !audio.ended;
          publishListeningPosition();
          watchListeningPosition();
        };
        audio.addEventListener("play", updateState);
        audio.addEventListener("pause", updateState);
        audio.addEventListener("ended", () => {
          if (listening?.audio !== audio) return;
          if (manualLoopPlayback && loop && visibleLoopRange) {
            manualLoopFirstPassEndTick = null;
            seekListening(secondsAtTick(api, visibleLoopRange.startTick));
            void audio.play();
            return;
          }
          const nextRange = finishLoopLeadIn(api);
          if (nextRange) void playListening(api, secondsAtTick(api, nextRange.startTick));
          else updateState();
        });
        audio.addEventListener("timeupdate", () => {
          if (listening?.audio !== audio) return;
          enforceBackgroundLoop(api, audio);
          publishListeningPosition();
        });
        audio.addEventListener("seeked", () => {
          if (listening?.audio === audio) syncListeningPosition();
        });
        audio.addEventListener("error", () => {
          if (listening?.audio !== audio) return;
          clearListening();
          audioError = "Background audio could not play. Try again or turn off background listening in Settings.";
        });
      }
      if (handoff) {
        if (!candidate) return;
        const { audio } = candidate;
        audio.playbackRate = speed;
        audio.muted = true;
        const at = scorePosition(api);
        audio.currentTime = Math.max(0, Math.min(end - start, at - start));
        if (!await startListeningForSwitch(audio, handoff)) {
          if (!handoff.aborted && attempt === playAttempt) audioError = "The background mix did not start. Live playback is still playing.";
          return;
        }
        if (attempt !== playAttempt || handoff.aborted || !playing) return;
        const aligned = scorePosition(api);
        if (aligned >= end) return;
        if (Math.abs(audio.currentTime - (aligned - start)) > .08) {
          audio.currentTime = Math.max(0, aligned - start);
          if (!await waitForSwitchSeek(audio, handoff) || attempt !== playAttempt || handoff.aborted || !playing) return;
        }
        storeBackgroundMode(true);
        api.pause();
        engine?.stop();
        clearLiveMedia();
        if (fullScoreMix) {
          manualLoopPlayback = true;
          manualLoopFirstPassEndTick = null;
          manualLoopSeekPending = false;
          if (api.playbackRange) api.playbackRange = null;
        }
        listening = candidate;
        audio.muted = false;
      }
      if (candidate && listening === candidate) {
        const { audio } = candidate;
        setAudioSessionType("playback");
        const session = navigator.mediaSession;
        if (session) {
          const scoreTitle = selected ? title(selected) : "Sheetplayer";
          audio.title = scoreTitle;
          if (typeof MediaMetadata !== "undefined") session.metadata = new MediaMetadata({ title: scoreTitle });
          setNativeMediaAction("play", () => {
            if (listening?.audio !== audio || !audio.paused) return;
            void audio.play().catch(() => {
              if (listening?.audio === audio) audioError = "Use Play in Sheetplayer to resume background audio.";
            });
          });
          setNativeMediaAction("pause", () => { cancelModeSwitch(); audio.pause(); });
          setNativeMediaAction("stop", stop);
          setNativeMediaAction("seekto", ({ seekTime }) => {
            if (seekTime !== undefined) seekListening(start + seekTime);
          });
          setNativeMediaAction("seekbackward", ({ seekOffset }) => seekListening(start + audio.currentTime - (seekOffset ?? 10)));
          setNativeMediaAction("seekforward", ({ seekOffset }) => seekListening(start + audio.currentTime + (seekOffset ?? 10)));
        }
      }
      if (handoff) {
        publishListeningPosition();
        watchListeningPosition();
        return;
      }
      if (!listening) return;
      listening.audio.playbackRate = speed;
      seekListening(position >= end ? start : position);
      await listening.audio.play();
    } catch (error) {
      if (attempt !== playAttempt || handoff?.aborted) return;
      audioError = error instanceof DOMException && error.name === "NotAllowedError"
        ? "The mix is ready. Press Play again to start."
        : error instanceof Error ? error.message : "Background audio could not start.";
    } finally {
      if (candidate && candidate !== listening) {
        candidate.audio.pause();
        candidate.audio.removeAttribute("src");
        candidate.audio.load();
        URL.revokeObjectURL(candidate.url);
      }
      if (attempt === playAttempt) {
        if (!handoff) preparing = false;
        listeningAbort = undefined;
      }
    }
  }

  function waitForSwitchSeek(audio: HTMLAudioElement, signal: AbortSignal) {
    if (!audio.seeking) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      const canceled = () => finish(false);
      const ready = () => finish(true);
      const timer = setTimeout(canceled, 1500);
      function finish(ok: boolean) {
        clearTimeout(timer);
        audio.removeEventListener("seeked", ready);
        signal.removeEventListener("abort", canceled);
        resolve(ok);
      }
      audio.addEventListener("seeked", ready);
      signal.addEventListener("abort", canceled, { once: true });
      if (signal.aborted) finish(false);
    });
  }

  function startListeningForSwitch(audio: HTMLAudioElement, signal: AbortSignal) {
    return new Promise<boolean>((resolve) => {
      const canceled = () => finish(false);
      const started = () => finish(true);
      const timer = setTimeout(canceled, 6000);
      function finish(ok: boolean) {
        clearTimeout(timer);
        audio.removeEventListener("playing", started);
        signal.removeEventListener("abort", canceled);
        resolve(ok);
      }
      audio.addEventListener("playing", started);
      signal.addEventListener("abort", canceled, { once: true });
      if (signal.aborted) finish(false);
      else void audio.play().then(started, canceled);
    });
  }

  function refreshListeningRange(api: AlphaTabApi, position = scorePosition(api)) {
    if (!backgroundListening || (!listening && !listeningAbort)) return;
    const resume = playing || preparing;
    clearListening();
    if (resume) void playListening(api, position);
  }

  function cancelCountIn() {
    countInAbort?.abort();
    countInAbort = null;
    countInPending = false;
  }

  function applyMetronome() {
    const volume = metronomeSound === "default" ? effectiveMetronomeVolume : 0;
    if (renderer && renderer.metronomeVolume !== volume) renderer.metronomeVolume = volume;
  }

  function activateClick() {
    if (!(metronome || metronomeSolo) || metronomeSound === "default" || backgroundListening || playbackMix) return;
    clickContext ??= new AudioContext();
    if (clickContext.state !== "running") void clickContext.resume().catch(() => undefined);
  }

  function toggleMetronome() {
    metronome = !metronome;
    applyMix();
    activateClick();
  }

  function setMetronomeSound(sound: MetronomeSound) {
    metronomeSound = sound;
    localStorage.setItem("sheetplayer-metronome-sound", sound);
    applyMetronome();
    activateClick();
  }

  function changeInstrument(program: number, track?: number) {
    if (track === undefined) {
      synthProgram = program;
      localStorage.setItem("sheetplayer-synth-program", String(program));
    } else if (selected) {
      const next = { ...trackInstruments };
      if (program === -2) delete next[track];
      else next[track] = program;
      trackInstruments = next;
      localStorage.setItem("sheetplayer-track-instruments:" + selected.id, JSON.stringify(next));
    }
    if (!renderer || !ready || !playing || preparing) return;
    if (backgroundListening) {
      refreshListeningRange(renderer);
      return;
    }
    renderer.pause();
    playing = false;
    void togglePlayback(true);
  }

  function setScoreInstruments() {
    // AlphaTab also emits the score's original instrument on the first beat.
    for (const { track, automation, original, bank } of instrumentChanges) {
      const program = trackInstruments[track] ?? synthProgram;
      automation.value = program < 0 ? original : bank ? 0 : program;
    }
    for (const track of tracks) {
      const original = originalInstruments.get(track.index);
      if (!original || track.playbackInfo.primaryChannel === 9 || track.isPercussion) continue;
      const program = trackInstruments[track.index] ?? synthProgram;
      track.playbackInfo.program = program < 0 ? original.program : program;
      track.playbackInfo.bank = program < 0 ? original.bank : 0;
    }
  }

  async function prepareSynthSound(api: AlphaTabApi) {
    const instruments = instrumentKey();
    if (liveInstruments === instruments) return;
    const position = api.tickPosition;
    const range = api.playbackRange;
    const signal = AbortSignal.any([request!.signal, AbortSignal.timeout(8000)]);
    setScoreInstruments();
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        api.midiLoaded.off(loaded);
        signal.removeEventListener("abort", aborted);
      };
      // Registration synchronously replays the last load, before the new request.
      let requested = false;
      const loaded = () => {
        if (!requested) return;
        cleanup();
        resolve();
      };
      const aborted = () => { cleanup(); reject(signal.reason); };
      api.midiLoaded.on(loaded);
      signal.addEventListener("abort", aborted, { once: true });
      requested = true;
      api.loadMidiForScore();
    });
    if (api !== renderer) return;
    liveInstruments = instruments;
    api.playbackRange = range;
    api.tickPosition = position;
    api.playbackSpeed = speed;
    api.changeTrackTranspositionPitch(tracks, transpose);
    synthLevels.clear();
    applyMix();
  }

  function toggleCountIn() {
    if (!backgroundListening) countIn = !countIn;
  }

  async function togglePlayback(resuming = false) {
    const api = renderer;
    if (!api || !ready) return;
    cancelModeSwitch();
    if (countInPending) {
      cancelCountIn();
      playAttempt++;
      preparing = false;
      engine?.stop();
      return;
    }
    if (preparing) return;
    if (backgroundListening) {
      if (playing && listening) listening.audio.pause();
      else await playListening(api, scorePosition(api));
      return;
    }
    if (playing) {
      api.pause();
      return;
    }
    if (!unavailableRecordings.size) audioError = "";
    preparing = true;
    const attempt = ++playAttempt;
    const active = engine;
    if (reachedEnd) {
      reachedEnd = false;
      api.timePosition = api.playbackRange ? scoreToPlaybackTime(secondsAtTick(api, api.playbackRange.startTick)) : 0;
    }
    const count = countIn && !resuming ? new AbortController() : null;
    countInAbort = count;
    countInPending = Boolean(count);
    try {
      activateClick();
      if (count || liveInstruments !== instrumentKey()) api.player?.output.activate();
      await prepareSynthSound(api);
      if (attempt !== playAttempt || api !== renderer) return;
      if (livePausedAt !== undefined) {
        api.timePosition = scoreToPlaybackTime(livePausedAt);
        livePausedAt = undefined;
      }
      if (pendingSharedTiming) applySharedTiming(pendingSharedTiming);
      const prepare = active?.prepare(selectedStems(), true);
      const bar = barAtTick(api, api.tickPosition)?.masterBar;
      const beatTicks = 960 * 4 / (bar?.timeSignatureDenominator || 4);
      const position = api.tickPosition;
      const interval = (secondsAtTick(api, position + beatTicks) - secondsAtTick(api, position)) / speed;
      const pitches = count && countInPitch
        ? [...new Set(tracks.filter(({ index }) => selectedSingingTracks.has(index))
          .flatMap((track) => firstVoicePitches([track], api, true)))]
        : [];
      await Promise.all([
        prepare,
        count && playCountIn(bar?.timeSignatureNumerator || 4, Math.max(0.08, interval), outputVolume, count.signal,
          pitches, metronomeSound, metronomeMuted ? 0 : metronomeVolume)
      ]);
      if (attempt !== playAttempt || api !== renderer) return;
      if (pendingSharedTiming) {
        applySharedTiming(pendingSharedTiming);
        await active?.prepare(selectedStems(), true);
      } else applyMix();
      if (attempt !== playAttempt || api !== renderer) return;
      await active?.cue(playbackToScoreTime(api.timePosition), speed, teachMeAdvance);
      if (attempt === playAttempt && api === renderer) {
        if (!api.play()) audioError = "Playback could not start. Try again.";
        else {
          // Start the recordings on the first rendered score position. The synth starts asynchronously.
          startLiveMedia(api);
        }
      }
    } catch (error) {
      if (attempt === playAttempt && api === renderer) audioError = error instanceof Error ? error.message : "Playback could not start.";
    } finally {
      if (attempt === playAttempt && api === renderer) {
        cancelCountIn();
        preparing = false;
      }
    }
  }

  function stop() {
    cancelModeSwitch();
    livePausedAt = undefined;
    cancelCountIn();
    reachedEnd = restoreEnd = false;
    playAttempt++;
    pitchPreview.stop();
    preparing = false;
    listeningAbort?.abort();
    if (renderer && finishLoopLeadIn(renderer)) clearListening();
    if (listening) {
      listening.audio.pause();
      seekListening(listening.start);
    }
    liveKeeper?.audio.pause();
    renderer?.stop();
    engine?.stop();
  }

  function restart() {
    livePausedAt = undefined;
    const api = renderer;
    if (!api) return;
    const range = finishLoopLeadIn(api);
    if (range) refreshListeningRange(api, secondsAtTick(api, range.startTick));
    else if (listening) seekListening(visibleLoopRange
      ? secondsAtTick(api, visibleLoopRange.startTick) : listening.start);
    else api.tickPosition = visibleLoopRange?.startTick ?? api.playbackRange?.startTick ?? 0;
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
      const api = renderer;
      if (!api) return;
      seekScorePosition(api, seekTarget);
    });
  }

  // Media-session actions must work while requestAnimationFrame is suspended.
  function seekScorePosition(api: AlphaTabApi, seconds: number) {
    if (!Number.isFinite(seconds)) return;
    const target = Math.max(0, Math.min(secondsAtTick(api, api.endTick), seconds));
    if (livePausedAt !== undefined) livePausedAt = target;
    current = target;
    revealScrub = true;
    const range = finishLoopLeadIn(api);
    if (range) {
      const start = secondsAtTick(api, range.startTick);
      const end = secondsAtTick(api, range.endTick);
      const position = Math.max(start, Math.min(end, target));
      api.timePosition = scoreToPlaybackTime(position);
      refreshListeningRange(api, position);
    } else if (!seekListening(target)) api.timePosition = scoreToPlaybackTime(target);
  }

  let zoomTimer: ReturnType<typeof setTimeout> | undefined;
  let zoomLayers: HTMLElement[] = [];
  let zoomFeedback: number | null = null;
  let zoomRendering = false;
  let zoomPoint = { x: 0, y: 0 };
  let zoomAnchor: { x: number; y: number; scale: number; bar?: number; fractionX: number; offsetY: number };
  let zoomSnapshot: HTMLDivElement | undefined;
  let zoomPaintFrame = 0;

  function queueScoreZoom(pointer?: { clientX: number; clientY: number }) {
    if (!renderer || !scoreHost || pdfView) return;
    if (zoomFeedback === null && !zoomRendering) {
      const bounds = scoreHost.getBoundingClientRect();
      zoomPoint = pointer
        ? { x: pointer.clientX - bounds.left - scoreHost.clientLeft, y: pointer.clientY - bounds.top - scoreHost.clientTop }
        : { x: scoreHost.clientWidth / 2, y: scoreHost.clientHeight / 2 };
      const x = scoreHost.scrollLeft + zoomPoint.x;
      const y = scoreHost.scrollTop + zoomPoint.y;
      zoomLayers = Array.from(scoreHost.querySelectorAll<HTMLElement>(":scope > .at-surface, :scope > .at-cursors"));
      for (const layer of zoomLayers) {
        layer.style.transformOrigin = `${x - layer.offsetLeft}px ${y - layer.offsetTop}px`;
        layer.classList.add("notation-zoom-preview");
      }
    }
    const scale = zoom / 100 / renderer.settings.display.scale;
    for (const layer of zoomLayers) layer.style.setProperty("--notation-zoom-preview", String(scale));
    zoomFeedback = Math.round(zoom);
    clearTimeout(zoomTimer);
    zoomTimer = pinchStartDistance ? undefined : setTimeout(() => {
      zoomTimer = undefined;
      if (!zoomRendering) commitScoreZoom();
    }, 140);
  }

  function commitScoreZoom() {
    if (!renderer || pdfView || renderer.settings.display.scale === zoom / 100) {
      finishScoreZoom();
      return;
    }
    const surface = scoreHost.querySelector<HTMLElement>(":scope > .at-surface");
    if (!surface) {
      updateDisplay();
      return;
    }
    const x = scoreHost.scrollLeft + zoomPoint.x - surface.offsetLeft;
    const y = scoreHost.scrollTop + zoomPoint.y - surface.offsetTop;
    const system = renderer.boundsLookup?.staffSystems.find(({ realBounds: box }) =>
      y >= box.y && y <= box.y + box.h);
    const bar = system?.bars.find(({ realBounds: box }) => x <= box.x + box.w) ?? system?.bars.at(-1);
    const box = bar?.realBounds;
    zoomAnchor = { x, y, scale: renderer.settings.display.scale, bar: bar?.index,
      fractionX: box ? (x - box.x) / Math.max(1, box.w) : 0, offsetY: box ? y - box.y : 0 };

    // AlphaTab clears its lazy tiles as soon as it starts laying out the new score.
    const viewport = scoreHost.getBoundingClientRect();
    zoomSnapshot = document.createElement("div");
    zoomSnapshot.className = "score-zoom-snapshot";
    zoomSnapshot.setAttribute("aria-hidden", "true");
    for (const layer of zoomLayers) {
      const clone = layer.cloneNode(layer !== surface) as HTMLElement;
      if (layer === surface) {
        for (const tile of surface.children) {
          if (!tile.childElementCount) continue;
          const rect = tile.getBoundingClientRect();
          if (rect.left < viewport.right && rect.right > viewport.left &&
              rect.top < viewport.bottom && rect.bottom > viewport.top) clone.append(tile.cloneNode(true));
        }
      }
      Object.assign(clone.style, {
        position: "absolute",
        left: layer.offsetLeft - scoreHost.scrollLeft + "px",
        top: layer.offsetTop - scoreHost.scrollTop + "px"
      });
      zoomSnapshot.append(clone);
    }
    scoreHost.after(zoomSnapshot);
    zoomRendering = true;
    updateDisplay(true);
  }

  function revealRenderedZoom(api: AlphaTabApi) {
    const surface = scoreHost.querySelector<HTMLElement>(":scope > .at-surface");
    if (!surface) return;
    const ratio = api.settings.display.scale / zoomAnchor.scale;
    const box = zoomAnchor.bar === undefined ? undefined : api.boundsLookup?.findMasterBarByIndex(zoomAnchor.bar)?.realBounds;
    const left = surface.offsetLeft + (box ? box.x + box.w * zoomAnchor.fractionX : zoomAnchor.x * ratio) - zoomPoint.x;
    const top = surface.offsetTop + (box ? box.y + zoomAnchor.offsetY * ratio : zoomAnchor.y * ratio) - zoomPoint.y;
    scoreHost.scrollTo({ left, top, behavior: "instant" });
    cancelAnimationFrame(zoomPaintFrame);
    const deadline = performance.now() + 2000;
    const revealWhenPainted = () => {
      const visibleLeft = scoreHost.scrollLeft - surface.offsetLeft;
      const visibleTop = scoreHost.scrollTop - surface.offsetTop;
      // The unclassed direct children are AlphaTab's lazy notation tiles.
      const waiting = Array.from(surface.querySelectorAll<HTMLElement>(":scope > div:not([class])")).some((tile) =>
        !tile.childElementCount && tile.offsetWidth > 0 && tile.offsetHeight > 0 &&
        tile.offsetLeft < visibleLeft + scoreHost.clientWidth && tile.offsetLeft + tile.offsetWidth > visibleLeft &&
        tile.offsetTop < visibleTop + scoreHost.clientHeight && tile.offsetTop + tile.offsetHeight > visibleTop);
      if (waiting && performance.now() < deadline) {
        zoomPaintFrame = requestAnimationFrame(revealWhenPainted);
        return;
      }
      const queued = zoomFeedback !== null;
      clearZoomSnapshot();
      if (queued) {
        zoomFeedback = null;
        const bounds = scoreHost.getBoundingClientRect();
        queueScoreZoom({ clientX: bounds.left + scoreHost.clientLeft + zoomPoint.x,
          clientY: bounds.top + scoreHost.clientTop + zoomPoint.y });
      }
    };
    zoomPaintFrame = requestAnimationFrame(revealWhenPainted);
  }

  function clearZoomSnapshot() {
    cancelAnimationFrame(zoomPaintFrame);
    zoomSnapshot?.remove();
    zoomSnapshot = undefined;
    const wasRendering = zoomRendering;
    zoomRendering = false;
    if (wasRendering && renderer) {
      updateFollowOffset();
      renderer.updateSettings();
    }
  }

  function finishScoreZoom(keepSnapshot = false) {
    if (!keepSnapshot) clearZoomSnapshot();
    clearTimeout(zoomTimer);
    zoomTimer = undefined;
    for (const layer of zoomLayers) {
      layer.classList.remove("notation-zoom-preview");
      layer.style.removeProperty("--notation-zoom-preview");
      layer.style.removeProperty("transform-origin");
    }
    zoomLayers = [];
    zoomFeedback = null;
  }

  function updateDisplay(keepSnapshot = false) {
    finishScoreZoom(keepSnapshot);
    if (!renderer) return;
    renderer.settings.display.scale = zoom / 100;
    renderer.settings.display.layoutMode = horizontal || followMode === "smooth" ? 1 : 0;
    updateFollowOffset();
    lastFollowMeasure = -1;
    renderer.settings.notation.displayTranspositionPitches = tracks.map(() => transpose);
    renderer.updateSettings();
    if (applySmoothScale(renderer, renderer.tracks)) renderer.updateSettings();
    renderer.render();
  }

  function applySmoothScale(api: AlphaTabApi, parts: model.Track[]): boolean {
    if (followMode !== "smooth" || !smoothFit || !measureSmoothContent) return false;
    const available = scoreHost.offsetHeight - 20 - 2 * smoothVerticalPadding;
    if (available <= 0) return false;
    smoothContentHeight ||= measureSmoothContent(api, parts);
    if (!smoothContentHeight) return false;
    smoothZoom = Math.max(10, Math.min(600, Math.floor(available * 100 / smoothContentHeight)));
    const scale = smoothZoom / 100;
    if (scale === api.settings.display.scale) return false;
    api.settings.display.scale = scale;
    return true;
  }

  function changeScoreZoom(direction: number) {
    if (!renderer || pdfView) return;
    if (followMode === "smooth" && smoothFit) zoom = smoothZoom;
    smoothFit = false;
    zoom = Math.max(10, Math.min(followMode === "smooth" ? Math.max(300, smoothZoom + 100) : 300, zoom + direction * 10));
    queueScoreZoom();
  }

  function zoomScoreWithWheel(event: WheelEvent) {
    if (!renderer || pdfView || scoreLoading) return;
    if (!(event.target instanceof Element) || !event.target.closest(".score-frame")) return;
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 120 : 1);
    const previous = followMode === "smooth" && smoothFit ? smoothZoom : zoom;
    smoothFit = false;
    zoom = Math.max(10, Math.min(followMode === "smooth" ? Math.max(300, smoothZoom + 100) : 300,
      previous * Math.exp(-Math.max(-120, Math.min(120, delta)) / 1200)));
    queueScoreZoom(event);
  }

  function touchDistance(touches: TouchList) {
    return Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
  }

  function startScorePinch(event: TouchEvent) {
    if (event.touches.length !== 2 || !renderer || scoreLoading) return;
    pinchStartDistance = touchDistance(event.touches);
    pinchStartZoom = followMode === "smooth" && smoothFit ? smoothZoom : zoom;
  }

  function zoomScoreWithPinch(event: TouchEvent) {
    if (event.touches.length !== 2 || !pinchStartDistance) return;
    event.preventDefault();
    const scaledZoom = pinchStartZoom * touchDistance(event.touches) / pinchStartDistance;
    const nextZoom = Math.max(10, Math.min(followMode === "smooth" ? Math.max(300, smoothZoom + 100) : 300, Math.round(scaledZoom)));
    if (nextZoom === (smoothFit && followMode === "smooth" ? smoothZoom : zoom)) return;
    smoothFit = false;
    zoom = nextZoom;
    queueScoreZoom({
      clientX: (event.touches[0].clientX + event.touches[1].clientX) / 2,
      clientY: (event.touches[0].clientY + event.touches[1].clientY) / 2
    });
  }

  function endScorePinch(event: TouchEvent) {
    if (event.touches.length >= 2 || !pinchStartDistance) return;
    pinchStartDistance = 0;
    if (!zoomRendering && zoomFeedback !== null) commitScoreZoom();
  }

  function zoomScoreWithKeyboard(event: KeyboardEvent) {
    if (!renderer || pdfView || scoreLoading || !(event.ctrlKey || event.metaKey) || event.altKey) return;
    const target = event.target as HTMLElement | null;
    const editingText = target?.closest('textarea, [contenteditable]:not([contenteditable=false]), input:not([type]), input:is([type=text], [type=search], [type=email], [type=password], [type=url], [type=tel])');
    if (editingText) return;

    const increase = event.key === "+" || event.key === "=" || event.code === "NumpadAdd";
    const decrease = event.key === "-" || event.key === "_" || event.code === "NumpadSubtract";
    const reset = event.key === "0" || event.code === "Numpad0";
    if (!increase && !decrease && !reset) return;

    event.preventDefault();
    if (reset) {
      smoothFit = true;
      zoom = 100;
      updateDisplay();
    } else {
      changeScoreZoom(increase ? 1 : -1);
    }
  }

  function transposeScore() {
    renderer?.changeTrackTranspositionPitch(tracks, transpose);
    smoothContentHeight = 0;
    updateDisplay();
    void updateSource(false);
  }

  function updateFollowOffset() {
    if (!renderer) return false;
    const anchor = followMode === "smooth" ? (scoreHost.offsetWidth - 2) / 3 : 0;
    const changed = renderer.settings.player.scrollOffsetX !== -anchor;
    renderer.settings.player.scrollMode = followMode === "smooth" && !zoomRendering ? 3 : 0;
    renderer.settings.player.scrollOffsetX = -anchor;
    renderer.settings.display.padding = anchor
      ? [Math.ceil(anchor), smoothVerticalPadding, Math.ceil(anchor * 2), smoothVerticalPadding]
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
    if (followMode !== "regular" || zoomRendering) return;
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
    const matching = selectedSingingTracks;
    const focused = new Set(tracks.filter((track) => flagEnabled(track, "emphasizedVoices", settings)).map(({ index }) => index));
    const dimmed = new Set(tracks.filter(isSilenced).map((track) => track.index));
    if ((!matching.size && !focused.size && !dimmed.size) || !api.boundsLookup) return;

    const layer = document.createElement("div");
    layer.className = "singing-part-highlights";
    layer.setAttribute("aria-hidden", "true");
    for (const system of api.boundsLookup.staffSystems) {
      const firstBar = system.bars[0];
      if (!firstBar) continue;
      const staffLines = firstBar.lineAlignedBounds;
      for (const staff of firstBar.bars) {
        const index = staff.bar.staff.track.index;
        if (!matching.has(index) && !focused.has(index) && !dimmed.has(index)) continue;
        const inactive = dimmed.has(index);
        const y = inactive ? staff.visualBounds.y : Math.max(staff.visualBounds.y, staffLines.y);
        const h = inactive ? staff.visualBounds.h
          : Math.min(staff.visualBounds.y + staff.visualBounds.h, staffLines.y + staffLines.h) - y;
        if (h <= 0) continue;
        const { x, w } = system.realBounds;
        const highlight = document.createElement("div");
        highlight.className = inactive ? "dimmed-staff" : [
          matching.has(index) && "singing-part-highlight", focused.has(index) && "focused-part-highlight"
        ].filter(Boolean).join(" ");
        Object.assign(highlight.style, {
          left: x + "px", top: y + "px", width: w + "px", height: h + "px"
        });
        layer.append(highlight);
      }
    }
    if (layer.childElementCount) surface.append(layer);
  }

  function alignScoreCursors() {
    const surface = scoreHost?.querySelector<HTMLElement>(".at-surface");
    const cursors = scoreHost?.querySelector<HTMLElement>(".at-cursors");
    if (!surface || !cursors) return;
    // The absolute cursor layer and the in-flow score use different flex
    // alignment when the score is taller than the viewport.
    cursors.style.top = surface.offsetTop + "px";
    cursors.style.left = surface.offsetLeft + "px";
  }

  $: if (renderer) paintLoop(renderer, visibleLoopRange, loopStart, loopEnd, pickLoop === "end" ? pickedStart : null);

  function paintLoop(api: AlphaTabApi, range: synth.PlaybackRange | null, start: number, end: number, picked: number | null) {
    const surface = scoreHost.querySelector(".at-surface");
    if (!surface) return;
    surface.querySelector(".score-loop-overlay")?.remove();
    const cache = api.tickCache;
    const score = api.score;
    if (!api.boundsLookup || !score || !cache || (!range && picked === null)) return;
    const layer = document.createElement("div");
    layer.className = "score-loop-overlay";
    layer.setAttribute("aria-hidden", "true");
    function mark(kind: string, left: number, y: number, width: number, h: number, label?: string) {
      const element = document.createElement("div");
      element.className = kind;
      Object.assign(element.style, { left: left + "px", top: y + "px", width: width + "px", height: h + "px" });
      if (label) {
        const caption = document.createElement("span");
        caption.textContent = label;
        element.append(caption);
      }
      layer.append(element);
    }
    for (const system of api.boundsLookup.staffSystems) {
      for (const bar of system.bars) {
        const measure = bar.index + 1;
        const { x, y, w, h } = bar.lineAlignedBounds;
        if (range) {
          if (measure < start || measure > end) {
            mark("outside-loop", x, y, w, h);
          } else {
            const playback = cache.getMasterBar(score.masterBars[bar.index]);
            const beats = bar.bars[0]?.beats ?? [];
            const anchors = beats.map((beat) => ({
              tick: playback.start + (cache.getRelativeBeatPlaybackRange(beat.beat)?.startTick ?? beat.beat.playbackStart),
              x: beat.onNotesX
            }));
            const left = measure === start ? loopBoundaryX(range.startTick, playback, x, x + w, anchors) : x;
            const right = measure === end ? loopBoundaryX(range.endTick, playback, x, x + w, anchors) : x + w;
            if (left > x) mark("outside-loop", x, y, left - x, h);
            if (right < x + w) mark("outside-loop", right, y, x + w - right, h);
            if (right > left) mark("inside-loop", left, y, right - left, h);
            if (measure === start) mark("loop-marker loop-marker-start", left, y, 0, h, "Loop start");
            if (measure === end) mark("loop-marker loop-marker-end", right, y, 0, h, "Loop end");
          }
        }
        if (measure === picked) mark("picked-measure", x, y, w, h);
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

  function firstVoicePitches(tracks: readonly model.Track[], api: AlphaTabApi, nextOnsetOnly = false) {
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
              // AlphaTab can report a seek one MIDI tick past the note onset.
              if (measure.start + end <= position || absoluteOnset > firstOnset || (nextOnsetOnly && absoluteOnset < position - 1)) continue;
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
    const audible = tracks.filter((track) => !isSilenced(track));
    const choir = [...voiceGroups].reverse().map(({ id }) => audible.filter((track) => singingFamily(track) === id));
    const otherSingers = selected?.format === "midi" ? audible.filter((track) => {
      const assignment = midiTrackAssignment(track, midiVoiceAssignments);
      return isMidiVocalAssignment(assignment) && (assignment.kind === "solo" || !assignment.register);
    }).map((track) => [track]) : [];
    const parts = [...choir, ...otherSingers].filter((group) => group.length > 0);
    const voices = parts.flat();
    const groups = parts.map((group) => firstVoicePitches(group, api)).filter((pitches) => pitches.length > 0);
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

  function updateSingingSelection(event: CustomEvent<number[]>) {
    selectedSingingTracks = new Set(event.detail);
    if (renderer) paintStaffHighlights(renderer);
  }

  function assignMidiVoice(track: model.Track, voice: MidiTrackAssignment | "default" | "auto") {
    if (selected?.format !== "midi") return;
    const assignments = { ...personalMidiVoices };
    if (voice === "default") delete assignments[track.index];
    else assignments[track.index] = voice;
    personalMidiVoices = assignments;
    localStorage.setItem("sheetplayer-midi-voices:" + selected.id, JSON.stringify(assignments));
    updateMidiVoiceAssignments();
  }

  function setMidiTrackKind(track: model.Track, kind: string) {
    if (kind === "auto" || kind === "default") return assignMidiVoice(track, kind);
    if (!isMidiTrackKind(kind)) return;
    const current = midiTrackAssignment(track, midiVoiceAssignments);
    const assignment = kind === "choir" || kind === "solo"
      ? { ...(isMidiVocalAssignment(current) ? current : {}), kind }
      : { kind };
    assignMidiVoice(track, assignment);
  }

  function chooseMidiVoice(track: model.Track, register: string) {
    if (!isSingingVoice(register)) return;
    const current = midiTrackAssignment(track, midiVoiceAssignments);
    assignMidiVoice(track, {
      kind: isMidiVocalAssignment(current) && current.kind === "solo" ? "solo" : "choir",
      register,
      ...(isMidiVocalAssignment(current) && current.register === register && current.division
        ? { division: current.division } : {})
    });
  }

  function setMidiSolo(track: model.Track, assignment: MidiVocalAssignment, solo: boolean) {
    assignMidiVoice(track, { ...assignment, kind: solo ? "solo" : "choir" });
  }

  function setMidiDivision(track: model.Track, assignment: MidiVocalAssignment, division: string) {
    assignMidiVoice(track, { ...assignment, division: division ? Number(division) : undefined });
  }

  function normalizeMidiClefs(notation: typeof import("@coderline/alphatab").model) {
    for (const track of tracks) {
      const assignment = midiTrackAssignment(track, midiVoiceAssignments);
      const register = isMidiVocalAssignment(assignment) ? assignment.register : undefined;
      for (const staff of track.staves) {
        if (staff.isPercussion || !staff.bars.length) continue;
        const first = staff.bars[0];
        let original = importedClefs.get(staff);
        if (!original) {
          original = { clef: first.clef, ottava: first.clefOttava };
          importedClefs.set(staff, original);
        }
        const treble = register === "soprano" || register === "mezzo" || register === "alto" || register === "tenor";
        const clef = treble ? notation.Clef.G2 : register === "bass" ? notation.Clef.F4 : original.clef;
        const ottava = register === "tenor" ? notation.Ottavia._8vb
          : treble || register === "bass" ? notation.Ottavia.Regular : original.ottava;
        for (const bar of staff.bars) {
          bar.clef = clef;
          bar.clefOttava = ottava;
        }
      }
    }
  }

  function updateMidiVoiceAssignments(redraw = true) {
    midiVoiceAssignments = Object.fromEntries(Object.entries({ ...sharedMidiVoices, ...personalMidiVoices })
      .filter((entry): entry is [string, MidiTrackAssignment] => entry[1] !== "auto"));
    const api = renderer;
    if (redraw && api && selected?.format === "midi") {
      void loadNotationEngine().then(({ model }) => {
        if (api !== renderer) return;
        normalizeMidiClefs(model);
        smoothContentHeight = 0;
        updateDisplay();
      }).catch(() => undefined);
    }
  }

  async function loadSharedMidiVoices(score: Score, scoreTracks: readonly model.Track[], signal: AbortSignal, redraw = true) {
    try {
      const response = await fetch(`/api/scores/${score.id}/midi-voices`, { signal });
      if (!response.ok) return;
      const { shared, canPublish } = await response.json();
      if (signal.aborted) return;
      canPublishMidiVoices = canPublish;
      if (shared && JSON.stringify(shared.trackNames) === JSON.stringify(scoreTracks.map((track) => track.name))) {
        sharedMidiVoices = shared.assignments;
        updateMidiVoiceAssignments(redraw);
      }
    } catch { /* Personal MIDI assignments are still available. */ }
  }

  async function publishMidiVoices() {
    const score = selected;
    const signal = request?.signal;
    if (!score || !signal || !canPublishMidiVoices || publishingMidiVoices) return;
    const assignments = Object.fromEntries(tracks.flatMap(({ index }) =>
      midiVoiceAssignments[index] === undefined ? [] : [[index, midiVoiceAssignments[index]]]));
    publishingMidiVoices = true;
    midiVoiceMessage = "";
    try {
      const response = await fetch(`/api/scores/${score.id}/midi-voices`, {
        method: "PUT", signal, headers: { "content-type": "application/json" },
        body: JSON.stringify({ trackNames: tracks.map((track) => track.name), assignments })
      });
      if (!response.ok) throw new Error("Could not publish the voice assignments.");
      if (signal.aborted) return;
      sharedMidiVoices = assignments;
      midiVoiceMessage = "Voice assignments published for everyone who can open this score.";
    } catch (error) {
      if (!signal.aborted) midiVoiceMessage = error instanceof Error ? error.message : "Could not publish the voice assignments.";
    } finally {
      if (!signal.aborted) publishingMidiVoices = false;
    }
  }

  function previewMidiTrack(track: model.Track) {
    if (renderer) playPitchReferences(firstVoicePitches([track], renderer));
  }

  async function editMidiTrack(track: model.Track) {
    editingMidiTrack = track;
    await tick();
    if (editingMidiTrack === track && !midiTrackDialog.open) midiTrackDialog.showModal();
  }

  function showPart(part: string) {
    if (!renderer) return;
    notationPart = part;
    const parts = part === "all" ? tracks : tracks.filter((track) => String(track.index) === part);
    smoothContentHeight = 0;
    if (applySmoothScale(renderer, parts)) renderer.updateSettings();
    renderer.renderTracks(parts);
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
    const previous = loopLeadIn ?? api.playbackRange;
    if (!reposition && previous?.startTick === range.startTick && previous.endTick === range.endTick) return;
    const position = scorePosition(api);
    const playhead = api.tickPosition;
    const keepPosition = !reposition && playhead < api.endTick;
    let firstPass = range;
    if (keepPosition && playhead !== range.startTick &&
        (!backgroundListening || playhead < range.startTick || playhead >= range.endTick)) {
      firstPass = { startTick: playhead, endTick: playhead < range.endTick ? range.endTick : api.endTick };
    }
    const backgroundAudioEnd = listening && listening.start + listening.audio.duration;
    const backgroundCoversScore = backgroundListening && backgroundAudioEnd !== undefined && Number.isFinite(backgroundAudioEnd)
      && listening && listening.start <= 0.01
      && backgroundAudioEnd >= secondsAtTick(api, api.endTick) - 0.05;
    const backgroundCoversRange = backgroundListening && backgroundAudioEnd !== undefined
      && Number.isFinite(backgroundAudioEnd) && listening
      && secondsAtTick(api, range.startTick) >= listening.start - 0.05
      && secondsAtTick(api, range.endTick) <= backgroundAudioEnd + 0.05;
    if (playing && (!backgroundListening || backgroundCoversScore || backgroundCoversRange)) {
      manualLoopPlayback = true;
      manualLoopFirstPassEndTick = playhead >= range.endTick ? api.endTick : null;
      manualLoopSeekPending = false;
      loopLeadIn = null;
      api.isLooping = false;
      if (api.playbackRange) api.playbackRange = null;
      if (backgroundListening && listening) listening.audio.loop = false;
      visibleLoopRange = range;
      loop = true;
      return;
    }
    manualLoopPlayback = false;
    manualLoopFirstPassEndTick = null;
    manualLoopSeekPending = false;
    // AlphaTab seeks to the range start on assignment. A one-time range lets
    // the first pass start at the playhead before adopting the edited in point.
    loopLeadIn = firstPass === range ? null : range;
    visibleLoopRange = range;
    api.playbackRange = firstPass;
    api.isLooping = true;
    loop = true;
    if (keepPosition && playhead > firstPass.startTick) api.tickPosition = playhead;
    refreshListeningRange(api, keepPosition ? position : secondsAtTick(api, range.startTick));
  }

  function finishLoopLeadIn(api: AlphaTabApi) {
    const range = loopLeadIn;
    if (range) {
      loopLeadIn = null;
      api.playbackRange = range;
    }
    return range;
  }

  function setPicking(value: typeof pickLoop) {
    pickLoop = value;
    if (renderer) renderer.settings.player.enableSeekToClick = value === null;
  }

  function pickMeasures() {
    setPicking("start");
  }

  function loopCurrentMeasure() {
    if (!renderer) return;
    const bar = barAtTick(renderer, renderer.tickPosition);
    if (!bar) return;
    loopStart = loopEnd = bar.masterBar.index + 1;
    loopStartTick = bar.start;
    loopEndTick = bar.end;
    setPicking(null);
    applyLoop(!playing && !preparing);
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
    manualLoopPlayback = false;
    manualLoopFirstPassEndTick = null;
    manualLoopSeekPending = false;
    loopLeadIn = null;
    visibleLoopRange = null;
    if (renderer) {
      renderer.isLooping = false;
      renderer.playbackRange = null;
    }
    loop = false;
    loopError = "";
    if (renderer) refreshListeningRange(renderer);
  }

  async function submitMeasureJump() {
    if (!renderer?.score?.masterBars[jumpMeasure - 1]) return;
    viewOpen = false;
    await tick();
    scoreViewToggle?.focus({ preventScroll: true });
    jumpToMeasure();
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
    if (livePausedAt !== undefined) current = livePausedAt = secondsAtTick(api, target);
    revealMeasure(api, measure, beat);
    const range = loopLeadIn ?? api.playbackRange;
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
    if (finishLoopLeadIn(api)) {
      api.tickPosition = target;
      refreshListeningRange(api, seconds);
    } else if (!seekListening(seconds)) api.tickPosition = target;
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
    setVoiceFlag(track, flag, !flagEnabled(track, flag, settings));
    applyMix();
    saveSettings();
  }

  function setVoiceFlag(track: model.Track, flag: "mutedVoices" | "emphasizedVoices", enabled: boolean) {
    if (flagEnabled(track, flag, settings) === enabled) return;
    const key = preference(track);
    if (!enabled) {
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
  }

  function volumeFor(track: model.Track, level: number) {
    settings = { ...settings, voiceVolumes: { ...settings.voiceVolumes, [preference(track)]: level } };
    applyMix();
    saveSettings();
  }

  function setMetronomeVolume(level: number) {
    metronomeVolume = level;
    localStorage.setItem("sheetplayer-metronome-volume", String(level));
    applyMix();
    activateClick();
  }

  function setOutputVolume(level: number) {
    outputVolume = level;
    localStorage.setItem("sheetplayer-output-volume", String(level));
    applyMix();
  }

  function mixerRecordingUrl(strip: MixerRecording) {
    const timing = mixerRecordingTiming(strip);
    const allowed = settings.recordingUsage[strip.url] ?? sharedRecordingUsage[strip.url];
    const pieceSource = strip.url === pieceReference && allowed !== false;
    return transpose === 0 && strip.url && !unavailableRecordings.has(strip.id + ":" + strip.url) &&
      (strip.reference === undefined || timing !== sharedTiming) && hasRecordingAnalysis(strip.url, timing) &&
      (pieceSource || canUseRecording(strip.url, settings.recordingUsage, audioOffsets, timing)) &&
      scoreRecordings().some(({ url }) => url === strip.url)
      ? strip.url : undefined;
  }

  function mixerRecordingTiming(strip: MixerRecording, timing = sharedTiming) {
    const variant = timing.sliceAlignments?.[strip.id];
    if (strip.reference === undefined || variant?.recording !== strip.url ||
        (variant.alignment.referenceUrl ?? "") !== strip.reference) return timing;
    return { ...timing, alignments: { [strip.url]: variant.alignment } };
  }

  function mixerRecordingOffset(strip: MixerRecording) {
    const timing = mixerRecordingTiming(strip);
    return recordingVersion(strip.url, recordingVersions, timing) === "original"
      ? knownRecordingOffset(strip.url, audioOffsets, timing) ?? 0 : -teachMeAdvance;
  }

  function storeMixerRecordings() {
    if (selected) localStorage.setItem("sheetplayer-mixer-recordings:" + selected.id, JSON.stringify(mixerRecordings));
  }

  function chooseDefaultTutti() {
    if (!selected || !tracks.length) return;
    const automatic = mixerRecordings.find((strip) => strip.id === "extra-automatic-tutti");
    if (!automatic && localStorage.getItem("sheetplayer-mixer-recordings:" + selected.id) !== null) return;
    const vocalTracks = tuttiReference();
    if (!vocalTracks.length) return;
    let best: { url: string; fit: number } | undefined;
    for (const { name, url } of scoreRecordings()) {
      if (/teach[\s_.-]*me/i.test(name) || !canUseRecording(url)) continue;
      const parts = recordingParts(url);
      const fullChoir = vocalTracks.every((index) => parts.includes(index));
      if (!fullChoir) continue;
      const alignment = sharedTiming.alignments?.[url];
      const fit = alignment?.fits[recordingVersion(url)];
      if (fit == null || fit <= .4 || (best && fit <= best.fit)) continue;
      if (mixerRecordings.some((strip) => strip !== automatic && strip.url === url)) continue;
      best = { url, fit };
    }
    if (!best || automatic?.url === best.url) return;
    if (automatic) {
      clearMixerRecordingError(automatic.id);
      mixerRecordings = mixerRecordings.map((strip) => strip === automatic ? { ...strip, url: best!.url } : strip);
    } else {
      mixerRecordings = [...mixerRecordings, {
        id: "extra-automatic-tutti", url: best.url, volume: .7, muted: false, solo: false, focused: false
      }];
    }
    storeMixerRecordings();
  }

  async function addMixerRecording() {
    if (!selected) return;
    const id = "extra-" + Array.from(crypto.getRandomValues(new Uint32Array(2))).join("-");
    mixerRecordings = [...mixerRecordings, { id, url: "", volume: .7, muted: false, solo: false, focused: false }];
    storeMixerRecordings();
    await tick();
    const picker = document.getElementById(id);
    picker?.scrollIntoView({ block: "nearest", inline: "nearest" });
    picker?.focus({ preventScroll: true });
  }

  function openMixerRecording(id: string, mode: "source" | "reference") {
    referenceStripId = id;
    sliceDialogMode = mode;
    if (!sliceReferenceDialog.open) sliceReferenceDialog.showModal();
  }

  function changeMixerRecording(id: string, patch: Partial<MixerRecording>) {
    const referenceChanged = Object.hasOwn(patch, "reference");
    const needsAlignment = referenceChanged || (patch.url !== undefined &&
      mixerRecordings.some((strip) => strip.id === id && strip.reference !== undefined));
    const manualId = id === "extra-automatic-tutti" && (patch.url !== undefined || referenceChanged) ? "extra-selected-tutti" : id;
    mixerRecordings = mixerRecordings.map((strip) => {
      if (strip.id !== id) return strip;
      const url = patch.url ?? strip.url;
      const reference = referenceChanged ? patch.reference : strip.reference;
      return { ...strip, ...patch, id: manualId, reference: reference === url ? undefined : reference };
    });
    if (manualId !== id && referenceStripId === id) referenceStripId = manualId;
    storeMixerRecordings();
    if (patch.url !== undefined || referenceChanged) {
      clearMixerRecordingError(id);
    }
    if (needsAlignment) {
      timingGeneration++;
      void loadSharedTiming();
    }
    applyMix();
    if (patch.url !== undefined || referenceChanged) void updateSource(false);
  }

  function clearMixerRecordingError(id: string) {
    unavailableRecordings = new Set([...unavailableRecordings].filter((key) => !key.startsWith(id + ":")));
  }

  function removeMixerRecording(id: string) {
    mixerRecordings = mixerRecordings.filter((strip) => strip.id !== id);
    clearMixerRecordingError(id);
    storeMixerRecordings();
    applyMix();
    void updateSource(false);
  }

  function startFaderDrag(event: PointerEvent, onValue: (value: number) => void) {
    if (event.button !== 0 || !event.isPrimary) return;
    const handle = event.currentTarget as HTMLElement;
    const input = handle.querySelector<HTMLInputElement>('input[type="range"]');
    const scrollArea = handle.closest<HTMLElement>(".voice-strips");
    if (!input || !scrollArea) return;
    faderDrag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startValue: Number(input.value),
      axis: null,
      input,
      scrollArea,
      startScrollLeft: scrollArea.scrollLeft,
      onValue
    };
    handle.setPointerCapture(event.pointerId);
  }

  function moveFaderDrag(event: PointerEvent) {
    const drag = faderDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaX = event.clientX - drag.startX;
    const deltaY = event.clientY - drag.startY;
    if (!drag.axis) {
      if (Math.max(Math.abs(deltaX), Math.abs(deltaY)) < 5) return;
      drag.axis = Math.abs(deltaX) > Math.abs(deltaY) ? "x" : "y";
    }
    if (drag.axis === "x") {
      if (event.pointerType !== "touch") drag.scrollArea.scrollLeft = drag.startScrollLeft - deltaX;
      return;
    }
    const bounds = drag.input.getBoundingClientRect();
    const step = Number(drag.input.step) || 0.05;
    const min = Number(drag.input.min) || 0;
    const max = Number(drag.input.max) || 1;
    const value = drag.startValue - deltaY / bounds.height;
    drag.onValue(Math.max(min, Math.min(max, Math.round(value / step) * step)));
  }

  function stopFaderDrag(event: PointerEvent) {
    if (faderDrag?.pointerId === event.pointerId) faderDrag = null;
  }

  function scoreRecordings(score = selected, personal = uploads) {
    if (!score) return [];
    const folder = score.audioOptions ?? Object.values(score.audioTracks ?? {}).map((url) => ({ name: "TeachMe", url }));
    const uploaded = personal.map(({ name, id, shared, owned, part }) => ({
      name: name + (shared ? " (shared)" : " (private)"), url: recordingUrl(score.id, id), part,
      ownedId: owned ? id : undefined, shared
    }));
    return [...new Map([...folder.map((option) => ({ ...option, part: undefined, ownedId: undefined, shared: true })), ...uploaded]
      .map((option) => [option.url, option])).values()];
  }

  function recordingVoice(track: model.Track, assignments: MidiTrackAssignments, score = selected) {
    const assignment = score?.format === "midi" ? midiTrackAssignment(track, assignments) : undefined;
    return isMidiVocalAssignment(assignment) && assignment.register
      ? assignment.register + (assignment.division ? "-" + assignment.division : "") : trackKey(track);
  }

  function recordingOptions(track: model.Track, score = selected, personal = uploads, assignments = midiVoiceAssignments, overrides = recordingAssignments) {
    if (!score) return [];
    const voice = recordingVoice(track, assignments, score);
    return scoreRecordings(score, personal).filter(({ name, url, part }) => {
      if (Object.hasOwn(overrides, url)) return overrides[url].includes(track.index);
      if (part !== undefined) return part === track.index;
      return recordingMatchesVoice(name, voice, voiceGroups) || (!score.audioOptions && score.audioTracks?.[voice] === url);
    });
  }

  function recordingUrl(scoreId: string, id: string) {
    return "/api/scores/" + scoreId + "/recordings?audio=" + id;
  }

  function manualRecordingOffset(url: string, offsets = audioOffsets, timing = sharedTiming, track?: number) {
    return timing.recordings[url] ?? offsets[url] ??
      (track === undefined ? Object.entries(offsets).find(([key]) => key.endsWith(":" + url))?.[1] : offsets[track + ":" + url]);
  }

  function knownRecordingOffset(url: string, offsets = audioOffsets, timing = sharedTiming, scoreAdvance = teachMeAdvance, track?: number) {
    const detected = timing.alignments?.[url]?.offsetMs;
    return manualRecordingOffset(url, offsets, timing, track) ?? (detected == null ? undefined : detected - scoreAdvance);
  }

  function recordingVersion(url: string, choices = recordingVersions, timing = sharedTiming, offsets = audioOffsets): RecordingVersion {
    const fit = timing.alignments?.[url];
    const choice = choices[url] ?? (manualRecordingOffset(url, offsets, timing) === undefined ? fit?.preferred : "original");
    return choice && choice !== "original" && fit?.available[choice] ? choice : "original";
  }

  function canUseRecording(url: string, usage = settings.recordingUsage, offsets = audioOffsets, timing = sharedTiming,
      versions = recordingVersions, scoreAdvance = teachMeAdvance) {
    return usage[url] ?? sharedRecordingUsage[url] ?? (recordingVersion(url, versions, timing, offsets) !== "original" ||
      Number.isFinite(knownRecordingOffset(url, offsets, timing, scoreAdvance)));
  }

  function hasRecordingAnalysis(url: string, timing = sharedTiming) {
    const analysis = timing.alignments?.[url];
    return Boolean(analysis && !analysis.preparing);
  }

  function playbackRecordingUrl(url: string, choices = recordingVersions, timing = sharedTiming, offsets = audioOffsets, pitch = pitchPreferences) {
    const version = recordingVersion(url, choices, timing, offsets);
    const analysis = timing.alignments?.[url];
    const revision = analysis?.revision;
    const voices = analysis?.voices;
    return version === "original" ? url : url + (url.includes("?") ? "&" : "?") + "processed=" + version +
      (revision ? "&analysis=" + encodeURIComponent(revision) : "") + (voices ? "&voices=" + voices.join(",") : "") +
      (analysis?.referenceUrl ? "&reference=" + encodeURIComponent(analysis.referenceUrl) : "") +
      (version === "warp" && analysis?.pitchAvailable && pitch[url] ? "&pitch=1" : "");
  }

  function toggleRecordingPitch(url: string) {
    if (!selected || !sharedTiming.alignments?.[url]?.pitchAvailable) return;
    pitchPreferences = { ...pitchPreferences, [url]: !(pitchPreferences[url] && recordingVersion(url) === "warp") };
    localStorage.setItem("sheetplayer-recording-pitch:" + selected.id, JSON.stringify(pitchPreferences));
    void chooseRecordingVersion(url, "warp");
  }

  function selectPieceReference(reference: string) {
    if (!selected) return;
    pieceReference = reference;
    localStorage.setItem("sheetplayer-piece-reference:" + selected.id, JSON.stringify(reference));
    pendingSharedTiming = null;
    timingGeneration++;
    void loadSharedTiming();
  }

  async function chooseRecordingVersion(url: string, version?: RecordingVersion) {
    if (!selected || (version && version !== "original" && !sharedTiming.alignments?.[url]?.available[version])) return;
    if (version) recordingVersions = { ...recordingVersions, [url]: version };
    else {
      const updated = { ...recordingVersions };
      delete updated[url];
      recordingVersions = updated;
    }
    localStorage.setItem("sheetplayer-recording-versions:" + selected.id, JSON.stringify(recordingVersions));
    unavailableRecordings = new Set([...unavailableRecordings].filter((key) => !key.endsWith(":" + url)));
    await tick();
    void updateSource(false);
  }

  function sourceRecordingOptions(track: model.Track, score = selected, personal = uploads,
      assignments = midiVoiceAssignments, overrides = recordingAssignments, allowed?: Set<string>) {
    return recordingOptions(track, score, personal, assignments, overrides)
      .filter(({ url }) => allowed?.has(url) ?? canUseRecording(url));
  }

  function setRecordingUsage(url: string, enabled: boolean) {
    if (!selected) return;
    settings.recordingUsage = { ...settings.recordingUsage, [url]: enabled };
    saveSettings();
    void updateSource(false);
  }

  function recordedUrl(track: model.Track, choices = audioChoices, score = selected, personal = uploads,
      assignments = midiVoiceAssignments, overrides = recordingAssignments, allowed?: Set<string>) {
    const options = sourceRecordingOptions(track, score, personal, assignments, overrides, allowed);
    const chosen = choices[track.index];
    if (chosen) return options.find(({ url }) => url === chosen)?.url;
    const preferred = score?.audioTracks?.[trackKey(track)];
    return options.find(({ url }) => url === preferred)?.url ?? (options.length === 1 ? options[0].url : undefined);
  }

  async function changeTrackSource(track: model.Track, value: string) {
    if (value === "upload") {
      openAudioManager(track.index);
    } else if (value.startsWith("/")) {
      await chooseRecording(track, value);
    } else {
      const key = preference(track);
      if (value === "default") delete settings.voiceMixes[key];
      else if (value === "virtual" || value === "muted") settings.voiceMixes[key] = value;
      settings = { ...settings };
      await updateSource();
    }
  }

  function readScoreSettings(kind: string, id: string) {
    try {
      return JSON.parse(localStorage.getItem("sheetplayer-" + kind + ":" + id) ?? "{}") ?? {};
    } catch { return {}; }
  }

  async function loadRecordings(score: Score, signal: AbortSignal) {
    try {
      const response = await fetch("/api/scores/" + score.id + "/recordings", { signal });
      if (!response.ok) return;
      const result = await response.json();
      if (selected === score && !signal.aborted) {
        uploads = result;
        if (tracks.length) void updateSource(false);
      }
    } catch { /* Folder audio remains available if personal recordings cannot be fetched. */ }
  }

  function applySharedTiming(timing: SharedScoreTiming) {
    const previous = selectedStems();
    sharedTiming = timing;
    pendingSharedTiming = null;
    teachMeAdvance = timing.scoreAdvance ?? localScoreAdvance;
    chooseDefaultTutti();
    updateRecordingSources(previous);
  }

  function receiveSharedTiming(timing: SharedScoreTiming) {
    if (playing || preparing) pendingSharedTiming = timing;
    else applySharedTiming(timing);
  }

  async function loadSharedTiming(score = selected, signal = request?.signal) {
    if (!score || !signal || timingWrites.size) return;
    timingFetch?.abort();
    timingFetch = new AbortController();
    const fetchSignal = AbortSignal.any([signal, timingFetch.signal]);
    const generation = timingGeneration;
    try {
      const query = new URLSearchParams();
      for (const [url, voices] of Object.entries(recordingAssignments)) query.append("voices", JSON.stringify([url, voices]));
      if (pieceReference) {
        const choir = tuttiReference();
        const individualTracks = new Set(Object.values(score.audioTracks ?? {}));
        for (const { url, part, name } of scoreRecordings(score)) {
          if (url === pieceReference) continue;
          const assigned = recordingAssignments[url];
          const tutti = assigned ? choir.length > 0 && choir.every((voice) => assigned.includes(voice))
            : part === undefined && !individualTracks.has(url) && !recordingHasVoiceName(name, voiceGroups);
          if (tutti) query.append("reference", JSON.stringify([url, pieceReference]));
        }
      }
      for (const { id, url, reference } of mixerRecordings) {
        if (url && reference !== undefined && reference !== url) query.append("sliceReference", JSON.stringify([id, url, reference]));
      }
      const response = await fetch("/api/scores/" + score.id + "/timing" + (query.size ? "?" + query : ""), { signal: fetchSignal });
      if (!response.ok) return;
      const timing: SharedScoreTiming = await response.json();
      if (!fetchSignal.aborted && selected === score && generation === timingGeneration && !timingWrites.size) receiveSharedTiming(timing);
    } catch { /* Saved local timing remains available while offline. */ }
  }

  function saveSharedTiming(recording: string, advance: number | null) {
    const score = selected;
    const signal = request?.signal;
    if (!score || !signal) return;
    const writes = timingWrites;
    const previous = writes.get(recording);
    timingGeneration++;
    const save = async () => {
      try {
        const response = await fetch("/api/scores/" + score.id + "/timing", {
          method: "PATCH", headers: { "content-type": "application/json" },
          body: JSON.stringify({ recording, advance })
        });
        if (!response.ok) throw new Error("Could not save shared timing. Try again.");
        const saved = await response.json();
        if (signal.aborted || selected !== score) return;
        const timing = pendingSharedTiming ?? sharedTiming;
        const recordings = { ...timing.recordings };
        if (recording) {
          if (saved.advance === null) delete recordings[recording];
          else recordings[recording] = saved.advance;
        }
        receiveSharedTiming(recording ? { ...timing, recordings } : { ...timing, scoreAdvance: saved.advance });
      } catch {
        if (!signal.aborted) alignmentMessage = "Could not save shared timing. Try again.";
      } finally {
        if (writes.get(recording) === job) writes.delete(recording);
      }
    };
    const job = Promise.resolve(previous).then(save);
    writes.set(recording, job);
  }

  function openAudioManager(part?: number) {
    if (!selected || !tracks.length) return;
    recordingPart = part ?? tracks[0].index;
    shareRecording = false;
    alignmentMessage = "";
    if (!audioDialog.open) audioDialog.showModal();
    void loadSharedTiming();
  }

  function recordingParts(url: string, all = tracks, overrides = recordingAssignments, score = selected, personal = uploads,
      assignments = midiVoiceAssignments, groups = voiceGroups) {
    if (Object.hasOwn(overrides, url)) return overrides[url];
    const matched = all.filter((track) => recordingOptions(track, score, personal, assignments, {}).some((option) => option.url === url))
      .map(({ index }) => index);
    if (matched.length) return matched;
    const recording = scoreRecordings(score, personal).find((option) => option.url === url);
    return recording && recording.part === undefined && !recordingHasVoiceName(recording.name, groups)
      ? tuttiReference(all) : matched;
  }

  function assignRecording(url: string, track: model.Track, enabled: boolean) {
    if (!selected) return;
    const parts = new Set(recordingParts(url));
    if (enabled) parts.add(track.index);
    else parts.delete(track.index);
    const updated = { ...recordingAssignments };
    const defaults = recordingParts(url, tracks, {});
    if (!url.includes("/recordings?") && parts.size === defaults.length && defaults.every((index) => parts.has(index))) delete updated[url];
    else updated[url] = [...parts].sort((a, b) => a - b);
    recordingAssignments = updated;
    localStorage.setItem("sheetplayer-recording-assignments:" + selected.id, JSON.stringify(recordingAssignments));
    const alignments = { ...sharedTiming.alignments };
    delete alignments[url];
    sharedTiming = { ...sharedTiming, alignments };
    pendingSharedTiming = null;
    timingGeneration++;
    void loadSharedTiming();
    void updateSource(false);
  }

  function trackOffset(track: model.Track, url = recordedUrl(track)) {
    if (!url) return 0;
    return recordingVersion(url) === "original" ? knownRecordingOffset(url, audioOffsets, sharedTiming, teachMeAdvance, track.index) ?? 0 : -teachMeAdvance;
  }

  function setRecordingOffset(url: string, value: number | null) {
    if (!selected || (value !== null && !Number.isFinite(value))) return;
    const advance = value === null ? null : Math.round(Math.max(minRecordingAdvanceMs, Math.min(maxRecordingAdvanceMs, value)));
    const previous = selectedStems();
    if (advance === null) {
      audioOffsets = Object.fromEntries(Object.entries(audioOffsets).filter(([key]) => key !== url && !key.endsWith(":" + url)));
    }
    if (scoreRecordings().some((recording) => recording.url === url && recording.shared)) {
      saveSharedTiming(url, advance);
    } else if (advance !== null) {
      audioOffsets = { ...audioOffsets, [url]: advance };
    }
    localStorage.setItem("sheetplayer-recording-offsets:" + selected.id, JSON.stringify(audioOffsets));
    if (advance !== null && recordingVersions[url] !== undefined) void chooseRecordingVersion(url);
    updateRecordingSources(previous);
  }

  async function chooseRecording(track: model.Track, url: string) {
    if (!selected) return;
    unavailableRecordings = new Set([...unavailableRecordings].filter((key) => !key.startsWith(track.index + ":")));
    audioChoices = { ...audioChoices, [track.index]: url };
    localStorage.setItem("sheetplayer-recordings:" + selected.id, JSON.stringify(audioChoices));
    settings.voiceMixes[preference(track)] = "recorded";
    settings = { ...settings };
    await updateSource();
  }

  async function uploadRecording(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    const score = selected;
    const track = tracks.find(({ index }) => index === recordingPart);
    if (!score || !file || !track || audioWorking) return;
    audioWorking = true;
    alignmentMessage = "";
    try {
      const params = new URLSearchParams({ name: file.name, part: String(track.index), shared: String(shareRecording), append: "true" });
      const response = await fetch("/api/scores/" + score.id + "/recordings?" + params, {
        method: "PUT", headers: { accept: "application/json" }, body: file
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result) throw new Error(result?.message ?? (response.status === 413
        ? "The recording exceeds the upload size limit." : "The recording could not be uploaded."));
      if (selected === score) {
        uploads = [...uploads, result];
        void loadSharedTiming();
      }
    } catch (error) {
      if (selected === score) alignmentMessage = error instanceof Error ? error.message : "The recording could not be uploaded.";
    } finally {
      input.value = "";
      if (selected === score) audioWorking = false;
    }
  }

  async function removeRecording(id: string) {
    const score = selected;
    if (!score || audioWorking) return;
    audioWorking = true;
    alignmentMessage = "";
    try {
      const response = await fetch(recordingUrl(score.id, id), { method: "DELETE" });
      if (!response.ok) throw new Error("The recording could not be removed.");
      if (selected === score) {
        uploads = uploads.filter((recording) => recording.id !== id);
        await updateSource(false);
      }
    } catch (error) {
      if (selected === score) alignmentMessage = error instanceof Error ? error.message : "The recording could not be removed.";
    } finally {
      if (selected === score) audioWorking = false;
    }
  }

  function openTimingPreview(url: string, name: string, localAdjustment = false, strip?: MixerRecording) {
    const api = renderer;
    const bars = api?.tickCache?.masterBars;
    const score = api?.score;
    const activeScore = selected;
    if (!api || !score || !bars?.length || !activeScore) return;
    const timing = strip ? mixerRecordingTiming(strip) : sharedTiming;
    const sliceOverride = strip && timing !== sharedTiming;
    const analysis = timing.alignments?.[url];
    const reference = analysis?.referenceUrl;
    const referenceSelection = pieceReference;
    const correctPitch = Boolean(analysis?.pitchAvailable && pitchPreferences[url] && recordingVersion(url, recordingVersions, timing) === "warp");
    const anchors = localAdjustment && analysis?.available.warp
      ? (analysis.anchors ?? []).map((point) => correctPitch
        ? { ...point, fit: analysis.correctedFit?.local[point.index] ?? null } : point).sort((a, b) => a.score - b.score)
      : [];
    if (localAdjustment && (!anchors.length || !analysis?.revision)) return;
    const revision = analysis?.revision;
    if (playing || countInPending) void togglePlayback();
    preview?.pause();
    const indexes = recordingReference(url);
    const duration = Math.min(secondsAtTick(api, bars.at(-1)!.end), analysis?.warpDuration ?? Infinity);
    const ticks = new Map(metronomeTicks.map(({ tick, accent }) => [tick, accent]));
    for (const bar of bars) ticks.set(bar.start, ticks.get(bar.start) ?? true);
    const pulse = [...ticks].sort(([a], [b]) => a - b).map(([tick, accent]) =>
      ({ tick, accent, time: secondsAtTick(api, tick) }));
    const navigation = localAdjustment ? bars.flatMap((bar, measureIndex) => pulse
      .filter(({ tick, time }) => tick >= bar.start && tick < bar.end && time < duration)
      .map(({ time }, beatIndex) => {
        const existing = anchors.find((point) => Math.abs(point.score - time) < .001);
        const left = anchors.findLast((point) => point.score < time);
        const right = anchors.find((point) => point.score > time);
        const nearest = !left || right && right.score - time < time - left.score ? right : left;
        const affectedFrom = anchors.findLast((point) => point.score <= time - 2)?.score ?? 0;
        const affectedTo = anchors.find((point) => point.score >= time + 2)?.score ?? duration;
        return { measure: bar.masterBar.index + 1, occurrence: measureIndex, beat: beatIndex + 1, time,
          anchor: { ...(existing ?? { index: beatTimingKey(time), score: time, recording: time, automatic: time,
            fit: nearest?.fit ?? null, min: 0, max: duration }), affectedFrom, affectedTo } };
      })) : [];
    if (localAdjustment && !navigation.length) return;
    const weakest = anchors.reduce<WarpAnchor | undefined>((best, point) =>
      point.fit != null && (!best || point.fit < (best.fit ?? Infinity)) ? point : best, undefined);
    const initialBeat = weakest ? navigation.reduce((best, point, index) =>
      Math.abs(point.time - weakest.score) < Math.abs(navigation[best].time - weakest.score) ? index : best, 0) : 0;
    const beatsIn = (start: number, end: number) => pulse.filter(({ time }) => time >= start && time < end);
    const sectionAt = (index: number) => {
      if (localAdjustment) {
        const center = navigation[index].time;
        const start = Math.max(0, center - 10);
        const end = Math.min(duration, center + 10);
        return { start, length: end - start, beats: beatsIn(start, end) };
      }
      const startTick = bars[index].start;
      const start = secondsAtTick(api, startTick);
      const endTick = bars.slice(index).find((bar) => secondsAtTick(api, bar.end) >= start + 12)?.end
        ?? bars[bars.length - 1].end;
      return {
        start, length: secondsAtTick(api, endTick) - start,
        beats: metronomeTicks.filter(({ tick }) => tick >= startTick && tick < endTick)
          .map(({ tick, accent }) => ({ time: secondsAtTick(api, tick), accent }))
      };
    };
    audioDialog.close();
    sliceReferenceDialog.close();
    const draftKey = "sheetplayer-warp-draft:" + url + ":" + revision;
    const openingDraftKey = "sheetplayer-warp-opening:" + url + ":" + revision;
    const storedOpening = localStorage.getItem(openingDraftKey);
    const offsets = analysis?.offsets ?? {};
    const voices = analysis?.voices;
    const endpoint = "/api/scores/" + activeScore.id + "/timing";
    const shared = Boolean(scoreRecordings().find((recording) => recording.url === url)?.shared);
    async function editWarp(changes: Record<number, number>, tapHints: TapHints, signal?: AbortSignal,
        clip?: { index?: number; start: number; end: number; opening?: boolean }, opening?: WarpPoint | null) {
      const response = await fetch(endpoint, {
        method: "PATCH", headers: { "content-type": "application/json" }, signal,
        body: JSON.stringify({ recording: url, offsets: changes, tapHints, revision, voices, preview: clip, reference, correctPitch, opening })
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.message ?? "Could not rebuild the time-warped recording.");
      }
      return response;
    }
    const local: LocalTimingPreview | undefined = localAdjustment ? {
      beats: navigation, confidence: anchors, duration, beatsIn, initialBeat, shared, offsets,
      automaticMap: analysis?.automaticMap, renderedMap: analysis?.renderedMap ?? analysis?.automaticMap,
      tapHints: analysis?.tapHints,
      opening: analysis?.opening,
      openingDraft: storedOpening === null ? undefined : JSON.parse(storedOpening),
      rememberOpening: (opening) => localStorage.setItem(openingDraftKey, JSON.stringify(opening)),
      tapKey: "sheetplayer-beat-taps:" + url + ":" + (analysis?.baselineRevision ?? revision),
      marks: [...anchors.map(({ index, score }) => ({ key: index, time: score })),
        ...navigation.filter(({ anchor }) => anchor.index < 0).map(({ anchor }) => ({ key: anchor.index, time: beatTimingSeconds(anchor.index) }))],
      draft: JSON.parse(localStorage.getItem(draftKey) ?? "null") ?? undefined,
      remember: (changes) => localStorage.setItem(draftKey, JSON.stringify(changes)),
      async preview(changes, hints, index, start, end, signal, opening) {
        const response = await editWarp(changes, hints, signal, { index, start, end }, opening);
        const map = response.headers.get("x-sheetplayer-preview-map");
        const fit = response.headers.get("x-sheetplayer-preview-fit");
        return { bytes: await response.arrayBuffer(), map: map ? JSON.parse(map) : undefined, fit: fit ? JSON.parse(fit) : undefined };
      },
      async previewOpening(changes, hints, opening, start, end, signal) {
        const response = await editWarp(changes, hints, signal, { start, end, opening: true }, opening);
        return response.arrayBuffer();
      },
      save(changes, hints, opening) {
        applyingWarps = new Set([...applyingWarps, url]);
        alignmentMessage = "";
        const selection = recordingAssignments[url];
        void editWarp(changes, hints, undefined, undefined, opening).then(async (response) => {
          const alignment: RecordingAlignment = await response.json();
          localStorage.removeItem(draftKey);
          localStorage.removeItem(openingDraftKey);
          if (selected !== activeScore || recordingAssignments[url] !== selection || pieceReference !== referenceSelection) return;
          timingGeneration++;
          if (sliceOverride && strip) {
            if (!mixerRecordings.some((item) => item.id === strip.id && item.url === url && item.reference === strip.reference)) return;
            sharedTiming = { ...sharedTiming, sliceAlignments: { ...sharedTiming.sliceAlignments, [strip.id]: { recording: url, alignment } } };
          } else sharedTiming = { ...sharedTiming, alignments: { ...sharedTiming.alignments, [url]: alignment } };
          pendingSharedTiming = null;
          await chooseRecordingVersion(url, "warp");
        }).catch((error) => {
          if (selected === activeScore) alignmentMessage = error.message;
        }).finally(() => {
          applyingWarps = new Set([...applyingWarps].filter((recording) => recording !== url));
        });
      }
    } : undefined;
    timingPreview = {
      url: local ? playbackRecordingUrl(url, { [url]: "warp" }, timing, audioOffsets, { [url]: correctPitch }) : url,
      originalUrl: url,
      name, initialOffset: local ? 0 : knownRecordingOffset(url, audioOffsets, timing) ?? 0, sectionAt, local,
      sections: bars.map(({ masterBar }) => "Measure " + (masterBar.index + 1)),
      async renderReference(start, end, signal) {
        const alphaTab = await loadNotationEngine();
        signal.throwIfAborted();
        const notes = alignmentNotes(alphaTab.midi.MidiFileGenerator, score, indexes, end);
        return renderTimingGuide(notes, start, end, transpose);
      }
    };
  }

  async function closeTimingPreview() {
    const score = selected;
    timingPreview = null;
    await tick();
    if (selected === score && score && !audioDialog.open) {
      audioDialog.showModal();
    }
  }

  function tuttiReference(all = tracks) {
    return all.filter((track) => !track.isPercussion && track.playbackInfo.primaryChannel !== 9).map(({ index }) => index);
  }

  function recordingReference(url: string) {
    const parts = recordingParts(url);
    return parts.length ? parts : tuttiReference();
  }

  function setTeachMeTiming(milliseconds: number) {
    if (!selected || !Number.isFinite(milliseconds)) return;
    saveSharedTiming("", Math.round(Math.max(-250, Math.min(250, milliseconds))));
  }

  function updateRecordingSources(previous: Record<string, string>) {
    const next = selectedStems();
    if (Object.keys(next).length !== Object.keys(previous).length ||
        Object.entries(next).some(([track, url]) => previous[track] !== url)) void updateSource(false);
    else applyMix();
  }

  async function updateSource(persist = true) {
    const active = engine;
    if (!unavailableRecordings.size) audioError = "";
    if (persist) saveSettings();
    if (active && ready && !backgroundListening) {
      try {
        await active.prepare(selectedStems(), playing);
      } catch {
        if (engine === active) audioError = "The audio engine could not start. Try playing again.";
        return;
      }
    }
    if (engine === active) applyMix();
  }

  async function refreshChoirVisibility() {
    if (visibilityBusy || !groups.length) return;
    const generation = ++visibilityRequest;
    try {
      const response = await fetch("/api/choirs/visibility");
      if (!response.ok) return;
      const next = await response.json();
      if (generation !== visibilityRequest || JSON.stringify(next) === JSON.stringify(choirVisibility)) return;
      const before = selectedStems();
      choirVisibility = next;
      await tick();
      updateRecordingSources(before);
    } catch { /* Retry on the next catalog refresh or poll. */ }
  }

  async function updateChoirVisibility(scoreId: string, recording: string, enabled: boolean, groupId?: string) {
    if (visibilityBusy) return;
    visibilityBusy = true;
    visibilityRequest++;
    visibilityMessage = "";
    try {
      const response = await fetch("/api/choirs/visibility", {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ scoreId, recording, enabled, groupId })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "Choir visibility could not be updated.");
      const before = selectedStems();
      choirVisibility = result;
      await tick();
      updateRecordingSources(before);
    } catch (error) {
      visibilityMessage = error instanceof Error ? error.message : "Choir visibility could not be updated.";
    } finally {
      visibilityBusy = false;
    }
  }

  function toggleHidden(id: string) {
    settings.hiddenScores = personalHidden.has(id) ? settings.hiddenScores.filter((key) => key !== id)
      : [...settings.hiddenScores, id];
    saveSettings();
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
    if (playing && Object.entries(selectedStems()).some(([voice, url]) => priorStems[voice] !== url)) void updateSource(false);
    else applyMix();
  }

  function startSync() {
    sync = new BrowserSettings(settings, receiveSettings, (message) => { settingsError = message; });
  }

  async function loadDevices() {
    try {
      const response = await fetch("/api/settings/pairing");
      if (response.ok) {
        devices = (await response.json()).devices;
        if (devices.some((device) => !device.current)) {
          deviceLinked = true;
          localStorage.setItem("sheetplayer-setup-linked", "on");
        }
      }
    } catch {
      pairingMessage = "Linked devices are unavailable.";
    }
  }

  async function openSetup(section: "singing" | "sync") {
    if (!settingsOpen) void toggleSettings();
    await tick();
    const heading = document.getElementById("settings-" + section);
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: "nearest" });
  }

  async function toggleSettings() {
    settingsOpen = !settingsOpen;
    if (!settingsOpen) return;
    catalogOpen = shortcutsOpen = false;
    closePlayerOverlays();
    capturing = null;
    await loadDevices();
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
      if (devices.some((device) => !device.current)) {
        deviceLinked = true;
        localStorage.setItem("sheetplayer-setup-linked", "on");
      }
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
    localStorage.removeItem("sheetplayer-singing-preferences");
    localStorage.removeItem("sheetplayer-theme");
    localStorage.removeItem("sheetplayer-shortcuts");
    localStorage.removeItem("sheetplayer-shortcut-symbols");
    sessionStorage.removeItem("sheetplayer-follow");
    localStorage.removeItem("sheetplayer-invert-score");
    localStorage.removeItem("sheetplayer-accent");
    localStorage.removeItem("sheetplayer-secondary-accent");
    localStorage.removeItem("sheetplayer-output-volume");
    localStorage.removeItem("sheetplayer-background-listening");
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

  async function showCatalog(selectSearch = false) {
    settingsOpen = shortcutsOpen = false;
    capturing = null;
    catalogOpen = !catalogOpen;
    if (catalogOpen) closePlayerOverlays();
    if (!selected || catalogOpen) {
      await tick();
      filter?.focus();
      if (selectSearch) filter?.select();
    }
  }

  function setFollow() {
    smoothFit = true;
    sessionStorage.setItem("sheetplayer-follow", followMode);
    updateDisplay();
  }

  function toggleLoopControls() {
    loopOpen = !loopOpen;
    if (loopOpen) void setMixerOpen(false);
    if (!loopOpen) {
      setPicking(null);
      if (document.activeElement?.closest(".loop-fields")) loopToggle?.focus();
    }
  }

  async function setMixerOpen(open: boolean) {
    if (mixerOpen === open) return;
    if (!scoreHost) {
      mixerOpen = open;
      return;
    }
    if (open) {
      mixerScrollClosedY = scoreHost.scrollTop;
      mixerOpen = true;
      loopOpen = false;
      setPicking(null);
      await tick();
      const panelHeight = mixerPanel?.getBoundingClientRect().height ?? 0;
      scoreHost.style.setProperty("--mixer-scroll-start", `${scoreHost.scrollHeight}px`);
      scoreHost.style.setProperty("--mixer-scroll-space", `${Math.ceil(panelHeight + 16)}px`);
      scoreHost.scrollTop = mixerHasOpenPosition ? mixerScrollOpenY : mixerScrollClosedY;
      mixerHasOpenPosition = true;
      return;
    }
    mixerScrollOpenY = scoreHost.scrollTop;
    mixerOpen = false;
    await tick();
    scoreHost.style.removeProperty("--mixer-scroll-start");
    scoreHost.style.removeProperty("--mixer-scroll-space");
    scoreHost.scrollTop = mixerScrollClosedY;
  }

  function toggleMixerControls() {
    void setMixerOpen(!mixerOpen);
  }

  function saveShortcut(binding: string) {
    if (!capturing) return;
    if (binding === "Space" && capturing !== "play") {
      shortcutError = "Space is reserved for playback.";
      return;
    }
    const conflict = binding && shortcuts.find(([id]) => id !== capturing && shortcutFor(id, overrides) === binding);
    const chordConflict = binding && shortcuts.find(([id]) => {
      const current = shortcutFor(id, overrides);
      return id !== capturing && (current.startsWith(binding + "+Arrow") || binding.startsWith(current + "+Arrow"));
    });
    if (conflict || chordConflict) {
      shortcutError = "That key conflicts with " + (conflict || chordConflict)![1] + ".";
      return;
    }
    overrides = { ...overrides, [capturing]: binding };
    localStorage.setItem("sheetplayer-shortcuts", JSON.stringify(overrides));
    capturing = null;
    shortcutError = "";
  }

  function toggleShortcutSettings() {
    shortcutsOpen = !shortcutsOpen;
    capturing = null;
    captureKey = shortcutError = "";
    if (shortcutsOpen) {
      settingsOpen = catalogOpen = false;
      closePlayerOverlays();
      void tick().then(() => document.getElementById("shortcut-title")?.focus({ preventScroll: true }));
    }
  }

  function shiftLoopPoint(point: "start" | "end", difference: number) {
    const measure = (point === "start" ? loopStart : loopEnd) + difference;
    if (measure >= 1 && measure <= measureCount) setLoopPoint(point, measure);
  }

  function runShortcut(command: Command) {
    const click = (id: string) => [...document.querySelectorAll<HTMLButtonElement>('[data-command="' + id + '"]')]
      .find((button) => button.getClientRects().length)?.click();
    switch (command) {
      case "help": toggleShortcutSettings(); return;
      case "symbols": toggleShortcutSymbols(); return;
      case "settings": void toggleSettings(); return;
      case "admin": if (data.canAdmin) void goto("/admin"); return;
      case "refreshShares": if (!sharesRefreshing) void refreshSharedFiles(); return;
      case "home": void goto("/"); return;
      case "retry": click(scoreError ? "retry-score" : "retry-catalog"); return;
      case "pair": if (settingsOpen) click(command); return;
      case "link": if (settingsOpen) document.querySelector<HTMLElement>('[data-field="link"]')?.focus(); return;
      case "scores":
        if (selected && !catalogOpen) void showCatalog(true);
        else { settingsOpen = false; filter?.focus(); filter?.select(); }
        return;
    }
    if (!selected) return;
    if (["view", "practice", "follow", "mixer", "loop", "pick", "mute", "solo", "focus"].includes(command)) {
      catalogOpen = settingsOpen = false;
    }
    switch (command) {
      case "view": case "practice": case "fullscreen": click(command); return;
      case "copy": void copyScoreLink(); return;
      case "mixer": toggleMixerControls(); return;
      case "pdf": if (selected.pdfUrl) pdfView = !pdfView; return;
      case "scoreAudio": openAudioManager(); return;
      case "addRecording":
        if (mixerRecordingOptions.length) void setMixerOpen(true).then(addMixerRecording);
        return;
      case "removeRecording":
        document.activeElement?.closest(".added-recording-strip")?.querySelector<HTMLButtonElement>("[data-remove-recording]")?.click();
        return;
      case "follow":
        closePlayerOverlays();
        viewOpen = true;
        practiceOpen = false;
        void tick().then(() => document.querySelector<HTMLElement>('[data-field="follow"]')?.focus());
        return;
      case "speed": document.querySelector<HTMLElement>('[data-field="speed"]')?.focus(); return;
      case "layout":
        if (followMode !== "smooth") {
          horizontal = !horizontal;
          updateDisplay();
        }
        return;
    }
    if (!ready) return;
    switch (command) {
      case "play": void togglePlayback(); break;
      case "entryNotes": playVoiceEntryNotes(); break;
      case "stop": stop(); break;
      case "restart": restart(); break;
      case "loop": toggleLoopControls(); break;
      case "repeat": if (loop) clearLoop(); else applyLoop(!playing && !preparing); break;
      case "current": loopCurrentMeasure(); break;
      case "pick": if (!loopOpen) toggleLoopControls(); pickMeasures(); break;
      case "loopStart": setPointAtPlayhead("start"); break;
      case "loopEnd": setPointAtPlayhead("end"); break;
      case "startBack": shiftLoopPoint("start", -1); break;
      case "startForward": shiftLoopPoint("start", 1); break;
      case "endBack": shiftLoopPoint("end", -1); break;
      case "endForward": shiftLoopPoint("end", 1); break;
      case "metronome": toggleMetronome(); break;
      case "countIn": toggleCountIn(); break;
      case "jump":
        measureInput?.focus();
        break;
      case "previous":
      case "next":
        jumpMeasure = Math.min(measureCount, Math.max(1, currentMeasure + (command === "next" ? 1 : -1)));
        jumpToMeasure();
        break;
      case "previousNote": stepNote(-1); break;
      case "nextNote": stepNote(1); break;
      case "mute":
      case "solo":
      case "focus":
        void chooseVoices(command);
        break;
    }
  }

  async function chooseVoices(action: VoiceAction) {
    if (!tracks.length) return;
    if (voiceAction === action) {
      closeVoiceChooser();
      return;
    }
    if (voiceAction) {
      voiceAction = action;
      voiceSelection = new Set(tracks.filter((track) => action === "solo" ? soloParts.has(track.index)
        : flagEnabled(track, action === "mute" ? "mutedVoices" : "emphasizedVoices", settings)).map((track) => track.index));
      clearVoiceNumberBuffer();
      await tick();
      voiceDialog.querySelector<HTMLElement>("h2")?.focus();
      return;
    }
    voiceReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    voiceSelection = new Set(tracks.filter((track) => action === "solo" ? soloParts.has(track.index)
      : flagEnabled(track, action === "mute" ? "mutedVoices" : "emphasizedVoices", settings)).map((track) => track.index));
    clearVoiceNumberBuffer();
    voiceAction = action;
    await tick();
    if (voiceAction === action) {
      voiceDialog.showModal();
      voiceDialog.querySelector<HTMLElement>("h2")?.focus();
    }
  }

  function toggleVoiceSelection(indexes: number[]) {
    if (!voiceAction) return;
    const remove = indexes.every((index) => voiceSelection.has(index));
    const nextSelection = new Set(voiceSelection);
    for (const index of indexes) {
      if (remove) nextSelection.delete(index);
      else nextSelection.add(index);
    }
    if (voiceAction === "solo") {
      const next = new Set(soloParts);
      for (const index of indexes) {
        if (remove) next.delete(index);
        else next.add(index);
      }
      soloParts = next;
    } else {
      const flag = voiceAction === "mute" ? "mutedVoices" : "emphasizedVoices";
      for (const index of indexes) {
        const track = tracks.find((part) => part.index === index);
        if (track) setVoiceFlag(track, flag, !remove);
      }
      settings = { ...settings };
      saveSettings();
    }
    voiceSelection = nextSelection;
    applyMix();
  }

  function toggleSolo(index: number) {
    const next = new Set(soloParts);
    if (!next.delete(index)) next.add(index);
    soloParts = next;
    applyMix();
  }

  function clearVoiceNumberBuffer() {
    if (voiceNumberTimer) clearTimeout(voiceNumberTimer);
    voiceNumberTimer = undefined;
    voiceNumberBuffer = "";
  }

  function selectVoiceNumber(number: string) {
    const track = tracks[Number(number) - 1];
    if (track) toggleVoiceSelection([track.index]);
  }

  function queueVoiceNumber(digit: string) {
    const next = voiceNumberBuffer + digit;
    const hasMatchingTrack = tracks.some((_, index) => String(index + 1).startsWith(next));
    if (!hasMatchingTrack && voiceNumberBuffer) {
      selectVoiceNumber(voiceNumberBuffer);
      voiceNumberBuffer = digit;
    } else {
      voiceNumberBuffer = next;
    }
    if (voiceNumberTimer) clearTimeout(voiceNumberTimer);
    voiceNumberTimer = setTimeout(() => {
      selectVoiceNumber(voiceNumberBuffer);
      clearVoiceNumberBuffer();
    }, 450);
  }

  function closeVoiceChooser() {
    clearVoiceNumberBuffer();
    if (voiceDialog?.open) voiceDialog.close();
    voiceAction = null;
    voiceReturnFocus?.focus({ preventScroll: true });
    voiceReturnFocus = null;
  }

  function previewRecording(audio: HTMLAudioElement) {
    if (preview !== audio) preview?.pause();
    preview = audio;
    if (playing || countInPending) void togglePlayback();
  }

  function voiceChoiceKey(event: KeyboardEvent) {
    const binding = shortcutFromEvent(event, heldKey);
    const action = binding && (["mute", "solo", "focus"] as const).find((command) =>
      shortcutFor(command, overrides) === binding);
    if (action) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) void chooseVoices(action);
      return;
    }
    if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeVoiceChooser();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (voiceNumberBuffer) selectVoiceNumber(voiceNumberBuffer);
      closeVoiceChooser();
      return;
    }
    const key = event.key.toLowerCase();
    if (/^\d$/.test(key)) {
      event.preventDefault();
      if (!event.repeat) queueVoiceNumber(key);
      return;
    }
    const indexes = tracks.filter((track) => voiceKeys[singingFamily(track)] === key).map((track) => track.index);
    if (indexes.length) {
      event.preventDefault();
      if (!event.repeat) toggleVoiceSelection(indexes);
    }
  }

  function releaseKey(event: KeyboardEvent) {
    const key = event.key.toLowerCase();
    if (heldKey === key) heldKey = "";
    if (captureKey === key && capturing) {
      captureKey = "";
      saveShortcut(key);
    }
  }

  function toggleShortcutSymbols() {
    showShortcutSymbols = !showShortcutSymbols;
    localStorage.setItem("sheetplayer-shortcut-symbols", showShortcutSymbols ? "on" : "off");
  }

  function keyboard(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing) return;
    const activeDialog = document.querySelector("dialog[open]");
    if (activeDialog) {
      if (activeDialog !== audioDialog) return;
      const binding = shortcutFromEvent(event, heldKey);
      if (!binding) return;
      if (binding === shortcutFor("scoreAudio", overrides)) {
        event.preventDefault();
        if (!event.repeat) audioDialog.close();
        return;
      }
      const scoped = (event.target as HTMLElement | null)?.closest(".score-recording") ?? audioDialog.querySelector(".score-recording");
      const command = (["adjustTiming", "clearOffset", "warpRecording", "speedRecording", "originalRecording", "automaticVersion"] as const)
        .find((action) => shortcutFor(action, overrides) === binding);
      if (command) {
        event.preventDefault();
        if (!event.repeat && command in recordingVersionCommands) {
          const menu = scoped?.querySelector<HTMLSelectElement>("[data-recording-version]");
          if (menu) {
            const version = recordingVersionCommands[command as keyof typeof recordingVersionCommands];
            const value = version && version !== "original" && menu.dataset.activeVersion === version ? "original" : version ?? "auto";
            if (Array.from(menu.options).some((option) => option.value === value && !option.disabled)) {
              menu.value = value;
              menu.dispatchEvent(new Event("change"));
            }
          }
        } else if (!event.repeat) scoped?.querySelector<HTMLButtonElement>('[data-recording-command="' + command + '"]')?.click();
      }
      return;
    }
    if (event.key === "Escape") {
      if (capturing) { capturing = null; captureKey = shortcutError = ""; }
      else if (shortcutsOpen) toggleShortcutSettings();
      else if (pickLoop) setPicking(null);
      else if (loopOpen) toggleLoopControls();
      else if (mixerOpen) { void setMixerOpen(false); mixerToggle?.focus({ preventScroll: true }); }
      else if (catalogOpen) catalogOpen = false;
      else if (settingsOpen) settingsOpen = false;
      else if (viewOpen || practiceOpen) viewOpen = practiceOpen = false;
      return;
    }
    if (capturing) {
      const binding = shortcutFromEvent(event, captureKey);
      if (!binding) return;
      event.preventDefault();
      if (event.repeat) return;
      if (/^[a-z]$/.test(binding)) captureKey = binding;
      else {
        captureKey = "";
        saveShortcut(binding);
      }
      return;
    }
    const target = event.target as HTMLElement | null;
    const editingText = target?.closest('textarea, [contenteditable]:not([contenteditable=false]), input:not([type]), input:is([type=text], [type=search], [type=email], [type=password], [type=url], [type=tel])');
    const binding = shortcutFromEvent(event, heldKey);
    if (!binding) return;
    if (binding === shortcutFor("removeRecording", overrides) && target?.closest(".added-recording-strip")) {
      event.preventDefault();
      if (!event.repeat) runShortcut("removeRecording");
      return;
    }
    if (target === filter && binding === shortcutFor("scores", overrides)) {
      event.preventDefault();
      filter.select();
      return;
    }
    if (editingText || (binding !== "Space" && target?.closest("input, select"))) return;
    if (binding === "Space") {
      event.preventDefault();
      if (!event.repeat) runShortcut("play");
      return;
    }
    if (shortcutsOpen && binding !== shortcutFor("help", overrides) && binding !== shortcutFor("symbols", overrides)) return;
    if (event.repeat) return;
    if (/^[a-z]$/.test(binding) && shortcuts.some(([id]) => shortcutFor(id, overrides).startsWith(binding + "+Arrow"))) {
      heldKey = binding;
      event.preventDefault();
      return;
    }
    const match = shortcuts.find(([id]) => shortcutFor(id, overrides) === binding);
    if (!match) return;
    event.preventDefault();
    runShortcut(match[0]);
  }

  onMount(() => {
    const standalone = matchMedia("(display-mode: standalone)");
    const updateInstalled = () => { installed = standalone.matches || Boolean((navigator as Navigator & { standalone?: boolean }).standalone); };
    const captureInstall = (event: Event) => { event.preventDefault(); installPrompt = event as InstallPrompt; };
    const appInstalled = () => { installed = true; installPrompt = undefined; };
    updateInstalled();
    standalone.addEventListener("change", updateInstalled);
    window.addEventListener("beforeinstallprompt", captureInstall);
    window.addEventListener("appinstalled", appInstalled);
    setupDismissed = localStorage.getItem("sheetplayer-setup-dismissed") === "on";
    deviceLinked = localStorage.getItem("sheetplayer-setup-linked") === "on";
    if (!setupDismissed && !deviceLinked) void loadDevices();
    levelVolume = localStorage.getItem("sheetplayer-compress-recordings") === "on";
    const savedMetronomeVolume = localStorage.getItem("sheetplayer-metronome-volume");
    if (savedMetronomeVolume !== null && Number.isFinite(Number(savedMetronomeVolume))) {
      metronomeVolume = Math.max(0, Math.min(1, Number(savedMetronomeVolume)));
    }
    const savedClick = localStorage.getItem("sheetplayer-metronome-sound");
    metronomeSound = metronomeSounds.find(({ id }) => id === savedClick)?.id ?? "default";
    const savedProgram = localStorage.getItem("sheetplayer-synth-program");
    synthProgram = synthSounds.find(({ program }) => String(program) === savedProgram)?.program ?? -1;
    countInPitch = localStorage.getItem("sheetplayer-count-in-pitch") === "on";
    showShortcutSymbols = localStorage.getItem("sheetplayer-shortcut-symbols") !== "off";
    try {
      const saved = JSON.parse(localStorage.getItem("sheetplayer-shortcuts") ?? "{}");
      overrides = Object.fromEntries(shortcuts.flatMap(([id]) => typeof saved?.[id] === "string" ? [[id, saved[id]]] : []));
    } catch { /* Start with defaults if the saved shortcuts are unreadable. */ }
    const follow = sessionStorage.getItem("sheetplayer-follow");
    if (follow === "off" || follow === "regular" || follow === "smooth") followMode = follow;
    backgroundListening = localStorage.getItem("sheetplayer-background-listening") === "on";
    const volume = localStorage.getItem("sheetplayer-output-volume");
    if (volume !== null && Number.isFinite(Number(volume))) outputVolume = Math.max(0, Math.min(1, Number(volume)));
    theme = localStorage.getItem("sheetplayer-theme") ?? "system";
    invertScore = localStorage.getItem("sheetplayer-invert-score") === "on";
    const primary = localStorage.getItem("sheetplayer-accent");
    const secondary = localStorage.getItem("sheetplayer-secondary-accent");
    if (primary && /^#[\da-f]{6}$/i.test(primary)) accent = primary;
    if (secondary && /^#[\da-f]{6}$/i.test(secondary)) secondaryAccent = secondary;
    const inviteTimer = setTimeout(() => { inviteNotice = false; }, 5000);
    if (data.invitationTheme) {
      if (!primary) accent = data.invitationTheme.accent;
      if (!secondary) secondaryAccent = data.invitationTheme.secondaryAccent;
      localStorage.setItem("sheetplayer-accent", accent);
      localStorage.setItem("sheetplayer-secondary-accent", secondaryAccent);
    }
    const systemPalette = matchMedia("(prefers-color-scheme: dark)");
    const updateSystemPalette = () => { systemDark = systemPalette.matches; };
    updateSystemPalette();
    systemPalette.addEventListener("change", updateSystemPalette);
    startSync();
    const timingPoll = setInterval(() => {
      if (!document.hidden) {
        void loadSharedTiming();
        void refreshChoirVisibility();
        if (!selected && !setupDismissed && !deviceLinked && !pairingBusy) void loadDevices();
      }
    }, 15_000);
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    const warm = !connection?.saveData && typeof window.requestIdleCallback === "function"
      ? window.requestIdleCallback(prepareNotation) : undefined;
    void loadCatalog(true);
    if ("serviceWorker" in navigator) void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    return () => {
      request?.abort();
      standalone.removeEventListener("change", updateInstalled);
      window.removeEventListener("beforeinstallprompt", captureInstall);
      window.removeEventListener("appinstalled", appInstalled);
      clearTimeout(inviteTimer);
      clearInterval(timingPoll);
      cancelCountIn();
      systemPalette.removeEventListener("change", updateSystemPalette);
      if (warm !== undefined) window.cancelIdleCallback(warm);
      cancelAnimationFrame(seekFrame);
      finishScoreZoom();
      cancelModeSwitch();
      clearLiveMedia();
      clearListening();
      if (backgroundListening) setAudioSessionType("auto");
      followObserver?.disconnect();
      renderer?.destroy();
      engine?.destroy();
      void pitchPreview.destroy();
      void clickContext?.close();
      void sync?.dispose();
    };
  });
</script>

<svelte:head>
  <title>{selected ? title(selected) : "Sheetplayer"}</title>
  <link rel="apple-touch-icon" href="/icons/icon-192.png" />
  <meta name="theme-color" content={themeColors[activeTheme]} />
</svelte:head>

<svelte:window on:popstate={scoreBackStep} on:pointerdown={rearmScoreBackStep} on:pointerdown={dismissPanels} on:wheel|capture|nonpassive={zoomScoreWithWheel}
  on:keydown|capture={zoomScoreWithKeyboard} on:keydown={rearmScoreBackStep} on:keydown={keyboard} on:keyup={releaseKey} on:blur={() => { heldKey = captureKey = ""; }} />
<svelte:document on:visibilitychange={watchListeningPosition} on:fullscreenchange={() => fullscreen = Boolean(document.fullscreenElement)} />

<div class="app" class:score-view={selected} class:hide-shortcut-symbols={!showShortcutSymbols} data-theme={activeTheme} style:--chosen-accent={accent} style:--chosen-secondary={secondaryAccent} style:--chosen-accent-ink={accentInk}>
  <div class="app-header">
    <header class="topbar">
      <a class="brand" href="/">Sheetplayer{#if data.canAdmin}<sup class="brand-revision"><RevisionInfo deployedAt={data.deployedAt} compact /></sup>{/if}</a>
      <nav aria-label="Player menu">
        {#if selected}<button class="icon-button" type="button" aria-label="Home" title="Home" on:click={() => goto("/")}><Icon name="home" /><ShortcutBadge binding={shortcutFor("home", overrides)} /></button>{/if}
        <button class="shortcut-toggle" type="button" aria-expanded={shortcutsOpen} on:click={toggleShortcutSettings}>Keyboard shortcuts <ShortcutBadge binding={shortcutFor("help", overrides)} /></button>
        {#if selected}<button class="icon-button" type="button" aria-label="Scores" title="Scores" aria-expanded={catalogOpen} on:click={() => showCatalog()}><Icon name="scores" /><ShortcutBadge binding={shortcutFor("scores", overrides)} /></button>{/if}
        <button class="icon-button" type="button" aria-label="Settings" title="Settings" aria-expanded={settingsOpen} on:click={toggleSettings}><Icon name="settings" /><ShortcutBadge binding={shortcutFor("settings", overrides)} /></button>
      </nav>
    </header>

    {#if inviteNotice}
      <p class="invite-notice" role="status">Welcome! You now have access to the choirs on your invitation.</p>
    {:else if data.invitationError}
      <p class="invite-notice" role="alert">That invitation is invalid, expired, or revoked.</p>
    {/if}

    {#if !data.hasChoirAccess}
      <section class="invite-entry" aria-labelledby="invite-heading">
        <h2 id="invite-heading">Join your choir</h2>
        <p>Open the invite link you received, or enter your invite code here.</p>
        <form method="POST" action="/?/invite">
          <label>Invite code <input name="code" required autocomplete="off" autocapitalize="off" spellcheck="false" /></label>
          <button type="submit">Join choir</button>
        </form>
      </section>
    {/if}

      <section class="preferences" aria-label="Settings" hidden={!settingsOpen}>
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
          <button type="button" aria-pressed={invertScore} on:click={() => {
            invertScore = !invertScore;
            localStorage.setItem("sheetplayer-invert-score", invertScore ? "on" : "off");
          }}>Invert sheet music colors</button>
          <AccentColor label="Accent" value={accent} onColor={(color) => { accent = color; localStorage.setItem("sheetplayer-accent", color); }} />
          <AccentColor label="Secondary accent" value={secondaryAccent} onColor={(color) => { secondaryAccent = color; localStorage.setItem("sheetplayer-secondary-accent", color); }} />
        </section>
        <section class="settings-group" aria-labelledby="settings-rehearsal">
          <h3 id="settings-rehearsal">Rehearsal</h3>
          <h4 id="settings-singing" tabindex="-1">My singing voice</h4>
          <p class="muted">Highlights your part in the score and can play your starting pitch during count-in.</p>
          <SingingPreferences bind:configured={singingConfigured} {groups} {voiceGroups} scoreId={selected?.id ?? null} scoreGroups={selected?.groups ?? []}
            tracks={tracks.map((track) => ({ index: track.index, name: displayTrackName(track, midiVoiceAssignments), family: singingFamily(track) }))}
            on:selectionchange={updateSingingSelection} />
          <button type="button" aria-pressed={modeSwitch?.enabled ?? backgroundListening} on:click={() => setBackgroundListening(!(modeSwitch?.enabled ?? backgroundListening))}>Background listening</button>
          {#if backgroundListening}<p class="muted">Uses a prepared mix for screen lock and background playback. Pause and play to apply mixer, click, and transposition changes.</p>{/if}
        </section>
        <ChoirConcerts bind:groups bind:concerts {scores} {hiddenScores} {openScore} {title} updateCatalog={async () => {
          uploadGroups = uploadGroups.filter((id) => groups.some((group) => group.id === id));
          await loadCatalog(true);
        }} />
        <section class="settings-group" aria-labelledby="settings-shared-files">
          <h3 id="settings-shared-files">Shared files</h3>
          <button type="button" disabled={sharesRefreshing} on:click={refreshSharedFiles}>
            {sharesRefreshing ? "Refreshing shares…" : "Refresh shared files"} <ShortcutBadge binding={shortcutFor("refreshShares", overrides)} />
          </button>
          {#if shareRefreshMessage}<p role="status">{shareRefreshMessage}</p>{/if}
        </section>
        <section class="settings-group pairing" aria-labelledby="settings-sync">
          <h3 id="settings-sync" tabindex="-1">Sync settings</h3>
          <button type="button" data-command="pair" disabled={pairingBusy} on:click={() => pair("issue")}>Generate pairing code <ShortcutBadge binding={shortcutFor("pair", overrides)} /></button>
          {#if pairingCode}
            <label>One-time code <input readonly value={pairingCode} on:focus={(event) => event.currentTarget.select()} /></label>
          {/if}
          <form on:submit|preventDefault={() => pair("redeem", { code: enteredCode.trim() })}>
            <label>Pairing code <input data-field="link" type="text" bind:value={enteredCode} required autocomplete="off" spellcheck="false" maxlength="24" /></label> <ShortcutBadge binding={shortcutFor("link", overrides)} />
            <button type="submit" disabled={pairingBusy}>Link this device</button>
          </form>
          {#each devices as device}
            <div class="linked-device">
              <span>{device.current ? "This device" : `Device linked ${new Date(device.added).toLocaleDateString()} · ${device.id.slice(-4)}`}</span>
              {#if !device.current}<button type="button" disabled={pairingBusy} on:click={() => pair("revoke", { id: device.id })}>Unlink</button>{/if}
            </div>
          {/each}
          {#if pairingMessage}<p role="status">{pairingMessage}</p>{/if}
        </section>
        <section class="settings-group" aria-labelledby="settings-data">
          <h3 id="settings-data">Browser data</h3>
          <button type="button" on:click={clearData}>Clear data</button>
        </section>
        {#if data.canAdmin}<button type="button" on:click={() => goto("/admin")}>Admin panel <ShortcutBadge binding={shortcutFor("admin", overrides)} /></button>{/if}
        {#if settingsError}<p class="feedback" role="alert">{settingsError}</p>{/if}
        <p class="muted"><a href="https://github.com/MEdrum/Sheetplayer" target="_blank" rel="noopener noreferrer">Star Sheetplayer on GitHub</a></p>
        <p class="muted">Sheetplayer by MEdrum and contributors · <a href="https://github.com/MEdrum/Sheetplayer#testing-and-licenses" target="_blank" rel="noopener noreferrer">Credits and licenses</a></p>
        {#if !installed}
          <button type="button" on:click={installApp}>Install Sheetplayer</button>
          {#if showInstallHelp}<p class="muted">Open your browser menu and choose Install app or Add to Home Screen. In Safari on iPhone or iPad, use Share, then Add to Home Screen.</p>{/if}
        {/if}
        <p class="muted settings-revision"><RevisionInfo deployedAt={data.deployedAt} /></p>
      </section>
    {#if !settingsOpen && settingsError}
      <p class="feedback" role="alert">{settingsError}</p>
    {/if}
  </div>

  <dialog use:dismissOnBackdrop on:close={() => { preview?.pause(); preview = undefined; }} class="score-audio-dialog" bind:this={audioDialog} aria-labelledby="score-audio-title">
    <div class="toolbar score-audio-heading">
      <h2 id="score-audio-title">Score audio</h2>
      <button type="button" class="primary" on:click={() => audioDialog.close()}>Done</button>
    </div>
    {#if visibilityMessage}<p role="alert">{visibilityMessage}</p>{/if}
    {#if selected}
      <fieldset class="recording-upload">
        <legend>Upload recording</legend>
        <label>Voice <select bind:value={recordingPart} disabled={audioWorking}>
          {#each tracks as track (track.index)}
            <option value={track.index}>{displayTrackName(track, midiVoiceAssignments)}</option>
          {/each}
        </select></label>
        <button type="button" aria-pressed={shareRecording} disabled={audioWorking} on:click={() => { shareRecording = !shareRecording; }}>
          Share with everyone who can access this score
        </button>
        <label>Audio file <input type="file" accept=".mp3,.wav,.ogg,.opus,.m4a,.flac" disabled={audioWorking}
          on:change={uploadRecording} /></label>
      </fieldset>
      {#if alignmentMessage}<p role="status">{alignmentMessage}</p>{/if}
      {#if managedRecordings.length}
        <h3>Recordings</h3>
        <p class="muted">Volume is balanced automatically. Positive advance plays a recording earlier. Score timing and timing for shared recordings are shared. Recordings without a known offset stay out of the mixer unless you enable them here. Mixer visibility syncs across linked devices. Voice assignments and fixed offsets for private recordings are saved on this device. Shared changes take effect on the next play if a score is already playing.</p>
        <label class="score-audio-advance">Score advance (ms)
          <input type="number" min="-250" max="250" step="5" value={teachMeAdvance}
            on:change={(event) => setTeachMeTiming(event.currentTarget.valueAsNumber)} />
        </label>
        <label class="piece-reference">Alignment reference
          <select value={pieceReference} on:change={(event) => selectPieceReference(event.currentTarget.value)}>
            <option value="">Score</option>
            {#each managedRecordings as reference (reference.url)}
              <option value={reference.url}>{reference.name}</option>
            {/each}
          </select>
        </label>
        <p class="muted">The piece reference guides full-choir recordings. Individual voice recordings use the score.</p>
        <div class="score-recordings">
          {#each managedRecordings as recording (recording.url)}
            {@const parts = recordingParts(recording.url, tracks, recordingAssignments, selected, uploads, midiVoiceAssignments, voiceGroups)}
            {@const recordingOffset = knownRecordingOffset(recording.url, audioOffsets, sharedTiming, teachMeAdvance)}
            {@const usable = usableRecordings.has(recording.url)}
            {@const analysis = sharedTiming.alignments?.[recording.url]}
            {@const manual = manualRecordingOffset(recording.url, audioOffsets, sharedTiming)}
            {@const version = recordingVersion(recording.url, recordingVersions, sharedTiming, audioOffsets)}
            {@const pitchEnabled = version === "warp" && analysis?.pitchAvailable && Boolean(pitchPreferences[recording.url])}
            <section class="score-recording" aria-label={recording.name}>
              <h4>{recording.name}</h4>
              <audio controls preload="none" src={playbackRecordingUrl(recording.url, recordingVersions, sharedTiming, audioOffsets, pitchPreferences)} aria-label={"Preview " + recording.name}
                on:play={(event) => previewRecording(event.currentTarget)}></audio>
              <fieldset>
                <legend>Voices</legend>
                <div class="score-recording-voices">
                  {#each tracks as track (track.index)}
                    <button type="button" aria-pressed={parts.includes(track.index)}
                      on:click={() => assignRecording(recording.url, track, !parts.includes(track.index))}>
                      {displayTrackName(track, midiVoiceAssignments)}
                    </button>
                  {/each}
                </div>
              </fieldset>
              <div class="toolbar">
                <label>Advance (ms) <input type="number" min={minRecordingAdvanceMs} max={maxRecordingAdvanceMs} step="5" placeholder="Unknown" value={recordingOffset ?? ""}
                  on:change={(event) => setRecordingOffset(recording.url, event.currentTarget.value === "" ? null : event.currentTarget.valueAsNumber)} /></label>
                <button type="button" data-recording-command="clearOffset" disabled={manual === undefined}
                  on:click={() => setRecordingOffset(recording.url, null)}>Use detected offset <ShortcutBadge binding={shortcutFor("clearOffset", overrides)} /></button>
                <button type="button" data-recording-command="adjustTiming" disabled={!ready || preparing} on:click={() => openTimingPreview(recording.url, recording.name)}>
                  {version !== "original" ? "Adjust original timing" : "Adjust timing"} <ShortcutBadge binding={shortcutFor("adjustTiming", overrides)} />
                </button>
                <button type="button" aria-pressed={usable} on:click={() => setRecordingUsage(recording.url, !usable)}>Show in mixer</button>
                {#if recording.shared && selected.groups?.length}
                  {@const visibleForChoir = sharedRecordingUsage[recording.url] ?? (recordingOffset !== undefined)}
                  <button type="button" disabled={visibilityBusy}
                    on:click={() => updateChoirVisibility(selected!.id, recording.url, !visibleForChoir)}>
                    {visibleForChoir ? "Hide in mixer for everyone" : "Show in mixer for everyone"}
                  </button>
                {/if}
                {#if recording.ownedId}
                  <button type="button" disabled={audioWorking}
                    on:click={() => { if (recording.ownedId && confirm("Remove " + recording.name + "?")) void removeRecording(recording.ownedId); }}>Remove upload</button>
                {/if}
              </div>
              <div class="toolbar">
                <label>Recording version
                  <select data-recording-version data-active-version={version} value={recordingVersions[recording.url] === version ? version : "auto"}
                    on:change={(event) => {
                      const choice = event.currentTarget.value;
                      void chooseRecordingVersion(recording.url, choice === "auto" ? undefined : choice as RecordingVersion);
                    }}>
                    <option value="auto">Automatic ({recordingVersionLabels[manual === undefined ? analysis?.preferred ?? "original" : "original"]})</option>
                    {#each ["original", "speed", "warp"] as candidate}
                      {@const key = candidate as RecordingVersion}
                      {@const fit = key === "warp" && pitchEnabled ? analysis?.correctedFit?.overall : analysis?.fits[key]}
                      <option value={key} disabled={key !== "original" && !analysis?.available[key]}>
                        {recordingVersionLabels[key]}{fit != null
                          ? " · " + (key !== "original" && !analysis?.available[key] ? "Candidate fit " : "Pitch fit ") + Math.round(fit * 100) + " / 100"
                          : key === "warp" && analysis?.anchors?.some((anchor) => anchor.recording !== anchor.automatic) ? " · Edited" : ""}
                      </option>
                    {/each}
                  </select>
                </label>
                {#if analysis?.pitchAvailable}
                  <button type="button" aria-pressed={Boolean(pitchEnabled)} on:click={() => toggleRecordingPitch(recording.url)}>Gentle pitch correction</button>
                {/if}
                {#if analysis?.available.warp && analysis.anchors?.length}
                  <button type="button" disabled={!ready || preparing || applyingWarps.has(recording.url)} on:click={() => openTimingPreview(recording.url, recording.name, true)}>
                    {applyingWarps.has(recording.url) ? "Applying timing…" : "Adjust local timing"}
                  </button>
                {/if}
              </div>
              {#if usable && !parts.length}<p class="muted">Add this recording with + in the mixer, or assign it to a voice here.</p>{/if}
              {#if analysis}
                <p class="muted">
                  {manual === undefined ? "Automatic timing." : "Manual offset for the original."}
                  {#if analysis.offsetMs !== null} Detected offset {analysis.offsetMs} ms.{:else} No reliable fixed offset.{/if}
                  Pitch fit measures how well the pitches in the recording line up with the score.
                  Volume adjusted {Math.round(20 * Math.log10(analysis.gain))} dB.
                  {#if analysis.preparing}Preparing improved versions…{/if}
                </p>
              {:else}<p class="muted" role="status">Automatic analysis pending…</p>{/if}
            </section>
          {/each}
        </div>
      {/if}
    {/if}
  </dialog>

  <dialog use:dismissOnBackdrop class="score-audio-dialog" bind:this={sliceReferenceDialog} aria-labelledby="slice-reference-title">
    <div class="toolbar score-audio-heading">
      <h2 id="slice-reference-title">{sliceDialogMode === "source" ? "Choose recording" : "Recording alignment reference"}</h2>
      <button type="button" on:click={() => sliceReferenceDialog.close()}>Done</button>
    </div>
    {#if referenceStrip && sliceDialogMode === "source"}
      <div class="slice-source-options">
        <button type="button" aria-pressed={!referenceStrip.url} on:click={() => {
          if (referenceStrip) changeMixerRecording(referenceStrip.id, { url: "" });
          sliceReferenceDialog.close();
        }}>No recording</button>
        {#each mixerRecordingOptions as option (option.url)}
          {@const active = option.url === referenceStrip.url}
          <button type="button" aria-pressed={active}
            disabled={mixerRecordings.some((other) => other.id !== referenceStrip?.id && other.url === option.url)}
            on:click={() => {
              if (referenceStrip && !active) changeMixerRecording(referenceStrip.id, { url: option.url });
              sliceReferenceDialog.close();
            }}>{option.name}</button>
        {/each}
      </div>
    {:else if referenceStrip}
      {@const take = managedRecordings.find(({ url }) => url === referenceStrip?.url)}
      {@const timing = mixerRecordingTiming(referenceStrip, sharedTiming)}
      {@const version = recordingVersion(referenceStrip.url, recordingVersions, timing, audioOffsets)}
      {@const analysis = timing.alignments?.[referenceStrip.url]}
      <label class="piece-reference">Alignment reference
        <select value={referenceStrip.reference ?? "piece"} on:change={(event) => {
          const value = event.currentTarget.value;
          if (referenceStrip) changeMixerRecording(referenceStrip.id, { reference: value === "piece" ? undefined : value });
        }}>
          <option value="piece">Follow piece setting</option>
          <option value="">Score</option>
          {#each managedRecordings.filter(({ url }) => url !== referenceStrip?.url) as reference (reference.url)}
            <option value={reference.url}>{reference.name}</option>
          {/each}
        </select>
      </label>
      {#if referenceStrip.reference !== undefined && mixerRecordingTiming(referenceStrip, sharedTiming) === sharedTiming}
        <p role="status">Preparing alignment…</p>
      {:else if take && ready && !preparing && (version === "original" || (version === "warp" && analysis?.anchors?.length))}
        <button type="button" on:click={() => openTimingPreview(take.url, take.name, version === "warp", referenceStrip)}>
          {version === "warp" ? "Adjust local timing" : "Adjust recording timing"}
        </button>
      {/if}
    {/if}
  </dialog>

  {#if timingPreview}
    <RecordingTiming {...timingPreview} scoreAdvance={timingPreview.local ? 0 : teachMeAdvance}
      save={(offset) => timingPreview && setRecordingOffset(timingPreview.url, offset)} close={closeTimingPreview} />
  {/if}

  <dialog use:dismissOnBackdrop class="midi-track-editor" bind:this={midiTrackDialog} aria-labelledby="midi-track-title"
    on:close={() => { if (!midiTrackDialog.open) editingMidiTrack = null; }}>
    <h2 id="midi-track-title">Edit MIDI track</h2>
    {#if editingMidiTrack}
      {@const track = editingMidiTrack}
      {@const shared = sharedMidiVoices[track.index]}
      {@const personal = personalMidiVoices[track.index]}
      {@const classification = midiTrackAssignment(track, midiVoiceAssignments)}
      <p class="muted">Track {track.index + 1}{track.name ? " · " + track.name : ""}</p>
      {@const selectedVoice = isMidiVocalAssignment(classification) ? classification.register : undefined}
      {@const availableVoices = selectedVoice && !voiceGroups.some(({ id }) => id === selectedVoice)
        ? [...voiceGroups, { id: selectedVoice, label: voiceName(selectedVoice), abbreviation: voiceName(selectedVoice) }]
        : voiceGroups}
      <div class="midi-track-fields">
        <div class="midi-choice-section">
          <strong>Voice</strong>
          <div class="midi-choice-row" role="group" aria-label="Voice">
            {#each availableVoices as voice (voice.id)}
              <button type="button" aria-pressed={selectedVoice === voice.id} on:click={() => chooseMidiVoice(track, voice.id)}>{voice.label}</button>
            {/each}
            {#each [["instrument", "Instrument"], ["percussion", "Percussion"], ["spoken", "Spoken voice"], ["other", "Other"]] as [kind, label]}
              <button type="button" aria-pressed={classification?.kind === kind} on:click={() => setMidiTrackKind(track, kind)}>{label}</button>
            {/each}
          </div>
          <div class="midi-choice-row midi-automatic">
            <button type="button" aria-pressed={!personal || personal === "auto"} on:click={() => setMidiTrackKind(track, "default")}>
              {shared ? `Shared: ${midiTrackLabel(shared, undefined, voiceGroups)}` : "Automatic"}
            </button>
            {#if shared || personal === "auto"}
              <button type="button" on:click={() => setMidiTrackKind(track, "auto")}>Use imported name</button>
            {/if}
          </div>
        </div>
        {#if isMidiVocalAssignment(classification)}
          <button type="button" class="midi-solo-toggle" aria-pressed={classification.kind === "solo"}
            on:click={() => setMidiSolo(track, classification, classification.kind !== "solo")}>Solo voice</button>
          <div class="midi-choice-section">
            <strong>Division</strong>
            <div class="midi-division-row" role="group" aria-label="Voice division">
              <button type="button" aria-pressed={!classification.division}
                on:click={() => setMidiDivision(track, classification, "")}>
                {availableVoices.find(({ id }) => id === classification.register)?.abbreviation ?? voiceName(classification.register ?? "")}
              </button>
              {#each midiVoiceDivisions as division}
                <button type="button" aria-pressed={classification.division === division}
                  on:click={() => setMidiDivision(track, classification, String(division))}>
                  {(availableVoices.find(({ id }) => id === classification.register)?.abbreviation ?? voiceName(classification.register ?? "")) + " " + division}
                </button>
              {/each}
            </div>
          </div>
        {/if}
      </div>
      <div class="toolbar midi-track-actions">
        <button type="button" on:click={() => previewMidiTrack(track)}>Preview pitch</button>
        <button type="button" class="primary" on:click={() => midiTrackDialog.close()}>Done</button>
      </div>
      {#if canPublishMidiVoices}
        <div class="midi-track-publish">
          <button type="button" disabled={publishingMidiVoices} on:click={publishMidiVoices}>Publish shared voice names</button>
          {#if midiVoiceMessage}<p role="status">{midiVoiceMessage}</p>{/if}
        </div>
      {/if}
    {/if}
  </dialog>

  {#if voiceAction}
    <dialog class="voice-chooser" bind:this={voiceDialog} aria-labelledby="voice-chooser-title"
      on:keydown={voiceChoiceKey} use:dismissOnBackdrop={closeVoiceChooser} on:cancel|preventDefault={() => closeVoiceChooser()}>
      <h2 id="voice-chooser-title" tabindex="-1">{voiceActionLabels[voiceAction]}</h2>
      <p class="muted keyboard-hint">Changes apply immediately. Use S, M, A, T, or B for a voice group, or enter a track number to toggle an individual part.</p>
      <div class="toolbar" role="group" aria-label="Individual parts">
        {#each tracks as track, index (track.index)}
          <button type="button" aria-pressed={voiceSelection.has(track.index)} on:click={() => toggleVoiceSelection([track.index])}>
            {displayTrackName(track, midiVoiceAssignments)}
            <ShortcutBadge binding={voiceKeys[singingFamily(track)] ?? ""} />
            <ShortcutBadge binding={String(index + 1)} />
          </button>
        {/each}
      </div>
    </dialog>
  {/if}

  {#if shortcutsOpen}
    <section class="shortcut-settings" aria-labelledby="shortcut-title">
      <div class="toolbar">
        <h2 id="shortcut-title" tabindex="-1">Keyboard shortcuts</h2>
        <button type="button" on:click={() => { overrides = {}; capturing = null; shortcutError = ""; localStorage.removeItem("sheetplayer-shortcuts"); }}>Reset defaults</button>
        <button type="button" on:click={toggleShortcutSettings}>Done <ShortcutBadge binding="Escape" /></button>
      </div>
      <p class="muted">Select a binding, then press the new key or combination. Press Esc to cancel.</p>
      <button type="button" class="shortcut-symbols-toggle" aria-pressed={showShortcutSymbols}
        on:click={toggleShortcutSymbols}>Show shortcut symbols <ShortcutBadge binding={shortcutFor("symbols", overrides)} /></button>
      <p class="muted">⇧ means Shift. ⌥ means Alt (Option on Mac).</p>
      <p class="muted">By default, Shift marks secondary actions, including voice mixer actions. Alt opens panels, moves focus to fields, and runs app utilities.</p>
      {#if shortcutError}<p class="feedback" role="alert">{shortcutError}</p>{/if}
      <div class="shortcut-list">
        {#each shortcutGroups as [group, entries], index}
          <section class="shortcut-group" aria-labelledby={"shortcut-group-" + index}>
            <h3 id={"shortcut-group-" + index}>{group}</h3>
            {#if group === "Loop"}<p class="muted">For a letter and arrow shortcut, hold the letter while pressing the arrow.</p>{/if}
            {#each entries as [id, label]}
              <div class="shortcut-row">
                <span>{label}</span>
                <button type="button" aria-label={"Change shortcut for " + label} on:click={() => { capturing = id; captureKey = shortcutError = ""; }}>
                  {capturing === id ? "Press keys…" : shortcutLabel(shortcutFor(id, overrides)) || "Unassigned"}
                </button>
                {#if capturing === id && id !== "play"}<button type="button" on:click={() => saveShortcut("")}>Unassign</button>{/if}
              </div>
            {/each}
          </section>
        {/each}
      </div>
    </section>
  {/if}

  <main class="layout" class:score-open={selected}>
    {#if !selected || catalogOpen}
    <aside class="catalog" class:catalog-menu={selected} aria-label="Score catalog">
      <h1>Scores</h1>
      {#if !selected && !setupDismissed && (!singingConfigured || !deviceLinked)}
        <section class="settings-group home-setup" aria-label="Set up Sheetplayer">
          <div class="toolbar">
            <h2>Set up Sheetplayer</h2>
            <button type="button" on:click={() => {
              setupDismissed = true;
              localStorage.setItem("sheetplayer-setup-dismissed", "on");
            }}>Dismiss setup</button>
          </div>
          <div class="toolbar">
            {#if !singingConfigured}<button type="button" on:click={() => openSetup("singing")}>Choose my singing voice</button>{/if}
            {#if !deviceLinked}<button type="button" on:click={() => openSetup("sync")}>Link devices</button>{/if}
          </div>
        </section>
      {/if}
      <div class="search">
        <label class="sr-only" for="filter">Filter scores</label>
        <input id="filter" type="search" bind:this={filter} bind:value={query} placeholder="Filter scores" />
        <ShortcutBadge binding={shortcutFor("scores", overrides)} />
        <button type="button" class="icon-button" aria-label="Show hidden scores" title="Show hidden scores"
          aria-pressed={showHidden} on:click={() => showHidden = !showHidden}><Icon name="eye" /></button>
      </div>
      {#if concerts.length}
        <label>Concert
          <select bind:value={concertFilter}>
            <option value="">All concerts</option>
            {#each concerts as concert (concert.id)}
              <option value={concert.id}>{concert.name}{concert.date ? " · " + concert.date : ""}{concert.time ? " · " + concert.time : ""} · {groups.find(({ id }) => id === concert.groupId)?.name ?? ""}</option>
            {/each}
          </select>
        </label>
      {/if}
      <button type="button" aria-expanded={uploadOpen} on:click={() => { uploadOpen = !uploadOpen; uploadMessage = ""; }}>
        {uploadOpen ? "Close upload" : "Upload scores"}
      </button>
      {#if uploadOpen}
        <form class="upload-form" on:submit={uploadScores}>
          <label>MusicXML, MuseScore, or MIDI files
            <input bind:this={uploadInput} type="file" accept=".mxml,.xml,.musicxml,.mscz,.mid,.midi" multiple />
          </label>
          <fieldset>
            <legend>Share with your choirs (optional)</legend>
            {#each groups as group (group.id)}
              <button type="button" aria-pressed={uploadGroups.includes(group.id)} on:click={() => {
                uploadGroups = uploadGroups.includes(group.id) ? uploadGroups.filter((id) => id !== group.id) : [...uploadGroups, group.id];
              }}>{group.name}</button>
            {/each}
            {#if !groups.length}<p class="muted">You are not a member of any groups.</p>{/if}
          </fieldset>
          <p class="muted">If no choir is selected, files stay private to this synced session.</p>
          <button type="submit" disabled={uploadBusy}>{uploadBusy ? "Uploading…" : "Upload"}</button>
          {#if uploadMessage}<p class="muted" role="status">{uploadMessage}</p>{/if}
        </form>
      {/if}
      {#if visibilityMessage}<p role="alert">{visibilityMessage}</p>{/if}
      {#if catalogError}
        <p class="feedback" role="alert">{catalogError}</p>
        <button type="button" data-command="retry-catalog" on:click={() => loadCatalog()}>Retry catalog <ShortcutBadge binding={shortcutFor("retry", overrides)} /></button>
      {/if}
      {#if catalogLoading && !scores.length}
        <p class="muted" role="status">Loading scores…</p>
      {:else if !visibleScores.length && !catalogError}
        <p class="muted">{scores.length ? "No matching scores." : "No scores are available."}</p>
      {:else}
        {#each visibleScoreGroups as group (group.id)}
          <section class="score-group" aria-labelledby={`group-${group.id}`}>
            <h2 id={`group-${group.id}`}>{group.name}</h2>
            {#each group.scores as score (score.id)}
              {@const hiddenForChoir = choirHidden.has(group.id + ":" + score.id)}
              {@const hidden = personalHidden.has(score.id) || hiddenForChoir}
              <div class="score-row" class:dimmed={hidden}>
                <button type="button" class="score-item" class:selected={selected?.id === score.id} aria-current={selected?.id === score.id ? "true" : undefined} on:pointerenter={prepareNotation} on:focus={prepareNotation} on:click={() => openScore(score)}>
                  <span>{title(score)}</span>
                  <small>{score.format.toUpperCase()}{score.path.includes("/") ? ` · ${score.path.split("/").slice(0, -1).join(" / ")}` : ""}</small>
                </button>
                {#if showHidden}
                  <button type="button" class="icon-button" aria-label={(personalHidden.has(score.id) ? "Show " : "Hide ") + title(score)}
                    title={personalHidden.has(score.id) ? "Show score for me" : "Hide score for me"} on:click={() => toggleHidden(score.id)}>
                    <Icon name={hidden ? "eyeOff" : "eye"} />
                  </button>
                  {#if groups.some(({ id }) => id === group.id)}
                    <button type="button" disabled={visibilityBusy}
                      aria-label={title(score) + " · " + (hiddenForChoir ? "Show for everyone" : "Hide for everyone")}
                      on:click={() => updateChoirVisibility(score.id, "", hiddenForChoir, group.id)}>
                      {hiddenForChoir ? "Show for everyone" : "Hide for everyone"}
                    </button>
                  {/if}
                {/if}
              </div>
            {/each}
          </section>
        {/each}
      {/if}
    </aside>
    {/if}

    {#if selected}
    <section class="player" aria-label="Score player" bind:this={player}>
      {#if fullscreen}
        <div class="fullscreen-controls fullscreen-controls-left toolbar" role="group" aria-label="Fullscreen view controls">
          <button type="button" aria-expanded={viewOpen} aria-controls="score-view-options" data-command="view" on:click={() => togglePlayerTools("view")}>Score view</button>
          <button type="button" aria-expanded={practiceOpen} aria-controls="practice-options" data-command="practice" on:click={() => togglePlayerTools("practice")}>Practice tools</button>
        </div>
        <div class="fullscreen-controls fullscreen-controls-right" role="group" aria-label="Fullscreen controls">
          <button class="icon-button" type="button" aria-label="Exit fullscreen" title="Exit fullscreen" data-command="fullscreen" on:click={toggleFullscreen}><Icon name="exitFullscreen" /></button>
        </div>
      {/if}
      <div class="player-head">
        <h2 tabindex="-1" bind:this={playerHeading}>{title(selected)}</h2>
        <div class="toolbar">
          <button type="button" aria-haspopup="dialog" disabled={!tracks.length} on:click={() => openAudioManager()}>Score audio <ShortcutBadge binding={shortcutFor("scoreAudio", overrides)} /></button>
          <button class="icon-button" type="button" aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen"} title={fullscreen ? "Exit fullscreen" : "Fullscreen"} data-command="fullscreen" on:click={toggleFullscreen}><Icon name={fullscreen ? "exitFullscreen" : "fullscreen"} /><ShortcutBadge binding={shortcutFor("fullscreen", overrides)} /></button>
        </div>
      </div>

      {#if openNotice}<p class="muted" role="status">{openNotice}</p>{/if}

      {#if audioError}<p class="feedback" role="alert">{audioError}</p>{/if}


      <div class="toolbar score-tools">
        <button type="button" bind:this={scoreViewToggle} aria-expanded={viewOpen} aria-controls="score-view-options" data-command="view" on:click={() => togglePlayerTools("view")}>Score view <ShortcutBadge binding={shortcutFor("view", overrides)} /></button>
        <button type="button" aria-expanded={practiceOpen} aria-controls="practice-options" data-command="practice" on:click={() => togglePlayerTools("practice")}>Practice tools <ShortcutBadge binding={shortcutFor("practice", overrides)} /></button>
        <form class="measure-jump" on:submit|preventDefault={submitMeasureJump}>
          <label>Measure <input type="number" min="1" max={measureCount || 1} required disabled={!ready}
            bind:this={measureInput} bind:value={jumpMeasure}
            on:focus={(event) => event.currentTarget.select()}
            on:pointerdown={(event) => { selectMeasureOnClick = document.activeElement !== event.currentTarget; }}
            on:click={(event) => {
              if (selectMeasureOnClick) event.currentTarget.select();
              selectMeasureOnClick = false;
            }} /></label> <ShortcutBadge binding={shortcutFor("jump", overrides)} />
          <button type="submit" disabled={!ready}>Go</button>
        </form>
      </div>
      <section class="tool-panel toolbar" id="score-view-options" aria-label="Score view" hidden={!viewOpen}>
        {#if selected.pdfUrl}<button type="button" aria-pressed={pdfView} on:click={() => { pdfView = !pdfView; }}>PDF score <ShortcutBadge binding={shortcutFor("pdf", overrides)} /></button>{/if}
        <label>Show <select value={notationPart} disabled={!tracks.length} on:change={(event) => showPart(event.currentTarget.value)}>
          <option value="all">All parts</option>
          {#each tracks as track}<option value={String(track.index)}>{displayTrackName(track, midiVoiceAssignments)}</option>{/each}
        </select></label>
        <label>Follow <select data-field="follow" bind:value={followMode} on:change={setFollow}><option value="regular">Regular</option><option value="smooth">Smooth</option><option value="off">Off</option></select></label> <ShortcutBadge binding={shortcutFor("follow", overrides)} />
        {#if followMode !== "smooth"}
          <button type="button" aria-pressed={horizontal} on:click={() => { horizontal = !horizontal; updateDisplay(); }}>Continuous staff <ShortcutBadge binding={shortcutFor("layout", overrides)} /></button>
        {/if}
        <span class="measure-shortcuts muted">Step notes <ShortcutBadge binding={shortcutFor("previousNote", overrides)} /><ShortcutBadge binding={shortcutFor("nextNote", overrides)} /> · Step measures <ShortcutBadge binding={shortcutFor("previous", overrides)} /><ShortcutBadge binding={shortcutFor("next", overrides)} /></span>
      </section>
      <section class="tool-panel toolbar" id="practice-options" aria-label="Practice tools" hidden={!practiceOpen}>
        <button type="button" title="Play the first pitch for each singing part" disabled={!ready} on:click={playVoiceEntryNotes}>Play starting notes <ShortcutBadge binding={shortcutFor("entryNotes", overrides)} /></button>
          <button type="button" disabled={!ready} aria-pressed={metronome} data-command="metronome" on:click={toggleMetronome}>Metronome <ShortcutBadge binding={shortcutFor("metronome", overrides)} /></button>
          <button type="button" disabled={!ready || backgroundListening} title={backgroundListening ? "Count-in is available in live playback" : undefined} aria-pressed={countIn && !backgroundListening} data-command="countIn" on:click={toggleCountIn}>Count-in <ShortcutBadge binding={shortcutFor("countIn", overrides)} /></button>
        <button type="button" aria-pressed={countInPitch} on:click={() => {
          countInPitch = !countInPitch;
          if (countInPitch) countIn = true;
          localStorage.setItem("sheetplayer-count-in-pitch", countInPitch ? "on" : "off");
        }}>Play my starting pitch during count-in</button>
        {#if backgroundListening}<span class="muted">Turn off Background listening to hear count-in and starting pitch.</span>{/if}
        <label>Transpose <select bind:value={transpose} disabled={!ready} on:change={transposeScore}>
          {#each [-6,-5,-4,-3,-2,-1,0,1,2,3,4,5,6] as step}<option value={step}>{step > 0 ? "+" : ""}{step}</option>{/each}
        </select></label>
      </section>
      {#if scoreError}
        <div class="feedback"><p role="alert">{scoreError}</p><button type="button" data-command="retry-score" on:click={() => selected && loadScore(selected)}>Retry score <ShortcutBadge binding={shortcutFor("retry", overrides)} /></button></div>
      {/if}
      <div class="score-frame" class:pdf-view={pdfView} class:inverted-score={invertScore} class:smooth-follow={followMode === "smooth" && playing}>
        <div class="notation" class:horizontal-notation={horizontal || followMode === "smooth"}
          on:touchstart={startScorePinch} on:touchmove|nonpassive={zoomScoreWithPinch}
          on:touchend={endScorePinch} on:touchcancel={endScorePinch}
          use:invertNotation={invertScore} bind:this={scoreHost} role="region" aria-label="Sheet music" aria-hidden={pdfView} aria-busy={scoreLoading}></div>
        {#if scoreLoading || (!ready && !scoreError)}
          <p class="score-progress muted" role="status">{scoreLoading ? "Opening score…" : "Preparing the playback instrument…"}</p>
        {/if}
        {#if pdfView && selected.pdfUrl}
          {#key selected.id}<ScorePdf url={selected.pdfUrl} measure={currentMeasure} follow={followMode !== "off"} />{/key}
        {/if}
        {#if !pdfView && followMode === "smooth" && playing}<span class="fixed-cursor" aria-hidden="true"></span>{/if}
        {#if !pdfView && (zoomFeedback !== null || zoomRendering)}
          <span class="score-zoom-preview-label" aria-hidden="true">{zoomFeedback ?? Math.round(zoom)}%</span>
        {/if}
      </div>
      <div class="transport-dock">
        <div class="transport">
          <div class="transport-buttons">
            <button type="button" aria-label="Return to start" title={loop ? "Jump to the loop start without changing playback" : "Jump to the score start without changing playback"} disabled={!ready} on:click={restart}>↤ <ShortcutBadge binding={shortcutFor("restart", overrides)} /></button>
            <button class="icon-button primary" type="button" aria-label={countInPending ? "Pause" : preparing ? "Preparing audio" : playing ? "Pause" : "Play"} title={countInPending ? "Pause" : preparing ? "Preparing audio" : playing ? "Pause" : "Play"} disabled={!ready || (preparing && !countInPending)} aria-keyshortcuts={overrides.play && overrides.play !== "Space" ? "Space " + overrides.play : "Space"} on:click={() => togglePlayback()}><Icon name={countInPending ? "pause" : preparing ? "loading" : playing ? "pause" : "play"} /><ShortcutBadge binding="Space" />{#if overrides.play && overrides.play !== "Space"}<ShortcutBadge binding={overrides.play} />{/if}</button>
            <button class="icon-button" type="button" aria-label="Stop" title={loop ? "Stop playback and return to the loop start" : "Stop playback and return to the score start"} disabled={!ready} on:click={stop}><Icon name="stop" /><ShortcutBadge binding={shortcutFor("stop", overrides)} /></button>
            <button class="icon-button" type="button" bind:this={loopToggle} aria-label="Loop" title="Loop controls" disabled={!ready} aria-expanded={loopOpen} aria-pressed={loop} aria-keyshortcuts={shortcutFor("loop", overrides)} on:click={toggleLoopControls}><Icon name="loop" /><ShortcutBadge binding={shortcutFor("loop", overrides)} /></button>
            {#if tracks.length}<button class="icon-button" type="button" bind:this={mixerToggle} aria-label="Voice mixer" title="Voice mixer" aria-controls="voice-mixer-controls" aria-expanded={mixerOpen} aria-keyshortcuts={shortcutFor("mixer", overrides)} on:click={toggleMixerControls}><Icon name="mixer" /><ShortcutBadge binding={shortcutFor("mixer", overrides)} /></button>{/if}
          <label class="transport-speed"><span class="sr-only">Speed</span><select data-field="speed" title="Playback speed" value={String(speed)} on:change={(event) => setSpeed(Number(event.currentTarget.selectedOptions[0]?.dataset.rate))} disabled={!ready}>
            {#each [...new Set([0.5, 0.65, 0.75, 0.85, 0.95, 1, 1.05, 1.15, 1.25, 1.5, 2, speed])].sort((a, b) => a - b) as rate}
              <option value={String(rate)} data-rate={rate}>{Math.round(rate * 100)}%</option>
            {/each}
          </select></label> <ShortcutBadge binding={shortcutFor("speed", overrides)} />
          </div>
          <label class="seek"><span class="sr-only">Playback position</span><input type="range" min="0" max={Math.max(1, duration)} step="0.1" value={current} disabled={!ready} on:input={(event) => seek(Number(event.currentTarget.value))} /></label>
          <span class="position">{transportTime(current)} / {transportTime(duration)}</span>
        </div>

        {#if loopOpen && ready}
          <section class="loop-fields" aria-label="Loop controls">
            <div class="loop-heading">
              <h3>Repeat a passage</h3>
              <span class="muted" aria-live="polite">{loop ? "Loop on" : "Loop off"}</span>
            </div>
            {#if pickLoop}
              <div class="toolbar">
                <p role="status">{pickLoop === "start" ? "Click a measure to set the loop start." : `Measure ${pickedStart} selected as the start. Click a measure to set the loop end.`}</p>
                <button type="button" on:click={() => setPicking(null)}>Cancel <ShortcutBadge binding="Escape" /></button>
              </div>
            {:else}
              <div class="toolbar">
                <button type="button" on:click={loopCurrentMeasure}>Loop current measure <ShortcutBadge binding={shortcutFor("current", overrides)} /></button>
                <button type="button" on:click={pickMeasures}>Pick measures on score <ShortcutBadge binding={shortcutFor("pick", overrides)} /></button>
              </div>
              <div class="loop-points">
                {#each [{ point: "start", measure: loopStart, name: "Start" }, { point: "end", measure: loopEnd, name: "End" }] as boundary}
                  <div class="loop-point" role="group" aria-label={boundary.name + " of loop"}>
                    <span aria-live="polite"><strong>{boundary.name}</strong> · Measure {boundary.measure}</span>
                    <div class="loop-adjust">
                      <button type="button" aria-label={"Move loop " + boundary.point + " to previous measure"} title="Previous measure" disabled={boundary.measure <= 1} on:click={() => setLoopPoint(boundary.point as "start" | "end", boundary.measure - 1)}>‹ Previous <ShortcutBadge binding={shortcutFor(boundary.point === "start" ? "startBack" : "endBack", overrides)} /></button>
                      <button type="button" aria-label={"Move loop " + boundary.point + " to next measure"} title="Next measure" disabled={boundary.measure >= measureCount} on:click={() => setLoopPoint(boundary.point as "start" | "end", boundary.measure + 1)}>Next › <ShortcutBadge binding={shortcutFor(boundary.point === "start" ? "startForward" : "endForward", overrides)} /></button>
                      <button type="button" aria-label={"Set loop " + boundary.point + " to playhead"} title={"Use exact playback position in measure " + currentMeasure} on:click={() => setPointAtPlayhead(boundary.point as "start" | "end")}>Use playhead <ShortcutBadge binding={shortcutFor(boundary.point === "start" ? "loopStart" : "loopEnd", overrides)} /></button>
                    </div>
                  </div>
                {/each}
              </div>
              <div class="toolbar">
                {#if loop}<button type="button" on:click={clearLoop}>Turn loop off <ShortcutBadge binding={shortcutFor("repeat", overrides)} /></button>
                {:else}<button type="button" class="primary" on:click={() => applyLoop(!playing && !preparing)}>Turn loop on <ShortcutBadge binding={shortcutFor("repeat", overrides)} /></button>{/if}
                <button type="button" on:click={toggleLoopControls}>Done <ShortcutBadge binding="Escape" /></button>
              </div>
            {/if}
            {#if loopError}<span role="alert">{loopError}</span>{/if}
          </section>
        {/if}

        {#if tracks.length}
          <section class="mixer" id="voice-mixer-controls" aria-label="Voice mixer" bind:this={mixerPanel} hidden={!mixerOpen}>
            <div class="toolbar voice-shortcut-actions">
              {#each Object.keys(voiceActionLabels) as action}
                <button type="button" aria-haspopup="dialog" aria-label={voiceActionLabels[action as VoiceAction]} on:click={() => chooseVoices(action as VoiceAction)}>
                  {voiceLabel(action)}… <ShortcutBadge binding={shortcutFor(action as VoiceAction, overrides)} />
                </button>
              {/each}
            </div>
            <div class="mixer-head">
              {#if hasStems}
                <label>Default sound <select bind:value={settings.globalAudioSource} on:change={() => updateSource()}><option value="virtual">Synthesized</option><option value="recorded">TeachMe</option></select></label>
              {/if}
              <label>Default instrument
                <select aria-label="Default instrument" value={synthProgram} disabled={preparing} on:change={(event) => changeInstrument(Number(event.currentTarget.value))}>
                  {#each synthSounds as { program, label }}<option value={program}>{label}</option>{/each}
                </select>
              </label>
            </div>
            <div class="voice-strips" role="group" aria-label="Track controls">
              {#each tracks as track (track.index)}
                {@const name = displayTrackName(track, midiVoiceAssignments)}
                {@const key = preference(track)}
                {@const options = sourceRecordingOptions(track, selected, uploads, midiVoiceAssignments, recordingAssignments, usableRecordings)}
                {@const url = recordedUrl(track, audioChoices, selected, uploads, midiVoiceAssignments, recordingAssignments, usableRecordings)}
                {@const sourceChoice = settings.voiceMixes[key] === "recorded"
                  ? (url && transpose === 0 && !unavailableRecordings.has(track.index + ":" + url) ? url : "virtual") : settings.voiceMixes[key] ?? "default"}
                <div class="voice-strip">
                  {#if selected.format === "midi"}
                    {@const classification = midiTrackAssignment(track, midiVoiceAssignments)}
                    <button type="button" class="midi-track-label" aria-haspopup="dialog"
                      aria-label={`Edit track ${track.index + 1}: ${name}`} title={name} on:click={() => editMidiTrack(track)}>
                      <span>{classification ? compactMidiTrackLabel(classification, voiceGroups) : name}</span>
                    </button>
                  {:else}
                    <strong>{name}</strong>
                  {/if}
                  <div class="voice-volume" role="group" aria-label={`${name} volume control`} on:pointerdown={(event) => startFaderDrag(event, (level) => volumeFor(track, level))} on:pointermove={moveFaderDrag} on:pointerup={stopFaderDrag} on:pointercancel={stopFaderDrag}>
                    <input type="range" aria-label={`${name} volume`} aria-orientation="vertical" min="0" max="1" step="0.05" value={settings.voiceVolumes[key] ?? settings.voiceVolumes[trackKey(track)] ?? 1} on:input={(event) => volumeFor(track, Number(event.currentTarget.value))} />
                  </div>
                  <div class="voice-strip-actions">
                    <button type="button" aria-label={`Solo ${name}`} title={`Solo ${name}`} aria-pressed={soloParts.has(track.index)} on:click={() => toggleSolo(track.index)}>S</button>
                    <button type="button" aria-label={`Mute ${name}`} title={`Mute ${name}`} aria-pressed={flagEnabled(track, "mutedVoices", settings)} on:click={() => toggleFlag(track, "mutedVoices")}>M</button>
                    <button type="button" aria-label={`Focus ${name}`} title={`Focus ${name}`} aria-pressed={flagEnabled(track, "emphasizedVoices", settings)} on:click={() => toggleFlag(track, "emphasizedVoices")}>F</button>
                  </div>
                  <label class="voice-source"><span class="sr-only">{name} audio source</span>
                    <select value={sourceChoice}
                      disabled={audioWorking} on:change={(event) => {
                        const value = event.currentTarget.value;
                        if (value === "upload") event.currentTarget.value = sourceChoice;
                        void changeTrackSource(track, value);
                      }}>
                      <option value="default">Default</option>
                      <option value="virtual">Synthesized</option>
                      {#if settings.voiceMixes[key] === "muted"}<option value="muted">Muted</option>{/if}
                      {#if transpose === 0}
                        {#each options as option (option.url)}
                          <option value={option.url}>{option.name}{recordingVersion(option.url, recordingVersions, sharedTiming, audioOffsets) === "warp" ? " (time warped)" : recordingVersion(option.url, recordingVersions, sharedTiming, audioOffsets) === "speed" ? " (speed corrected)" : ""}</option>
                        {/each}
                      {/if}
                      <option value="upload">Upload audio…</option>
                    </select>
                  </label>
                  {#if !track.isPercussion && track.playbackInfo.primaryChannel !== 9}
                    <label class="voice-source"><span class="sr-only">{name} instrument</span>
                      <select value={trackInstruments[track.index] ?? -2} disabled={preparing}
                        on:change={(event) => changeInstrument(Number(event.currentTarget.value), track.index)}>
                        <option value={-2}>Default instrument</option>
                        {#each synthSounds as { program, label }}<option value={program}>{label}</option>{/each}
                      </select>
                    </label>
                  {/if}
                </div>
              {/each}
              {#each mixerRecordings as strip, index (strip.id)}
                {@const name = "Added recording " + (index + 1)}
                {@const choice = mixerRecordingOptions.find(({ url }) => url === strip.url)}
                {@const version = recordingVersion(strip.url, recordingVersions, mixerRecordingTiming(strip, sharedTiming), audioOffsets)}
                <div class="voice-strip added-recording-strip" role="group" aria-label={name}>
                  <div class="added-recording-heading">
                    <strong>Recording {index + 1}</strong>
                    <button class="slice-reference-button" type="button" disabled={!strip.url}
                      aria-label={"Alignment reference for " + name} title="Alignment reference"
                      on:click={() => openMixerRecording(strip.id, "reference")}>Ref</button>
                    <button type="button" aria-label={"Remove " + name} data-remove-recording title="Remove recording" on:click={() => removeMixerRecording(strip.id)}>×</button>
                  </div>
                  <div class="voice-volume" role="group" aria-label={name + " volume control"}
                    on:pointerdown={(event) => startFaderDrag(event, (volume) => changeMixerRecording(strip.id, { volume }))}
                    on:pointermove={moveFaderDrag} on:pointerup={stopFaderDrag} on:pointercancel={stopFaderDrag}>
                    <input type="range" aria-label={name + " volume"} aria-orientation="vertical" min="0" max="1" step="0.05"
                      value={strip.volume} on:input={(event) => changeMixerRecording(strip.id, { volume: Number(event.currentTarget.value) })} />
                  </div>
                  <div class="voice-strip-actions">
                    <button type="button" aria-label={"Solo " + name} aria-pressed={strip.solo} on:click={() => changeMixerRecording(strip.id, { solo: !strip.solo })}>S</button>
                    <button type="button" aria-label={"Mute " + name} aria-pressed={strip.muted} on:click={() => changeMixerRecording(strip.id, { muted: !strip.muted })}>M</button>
                    <button type="button" aria-label={"Focus " + name} aria-pressed={strip.focused} on:click={() => changeMixerRecording(strip.id, { focused: !strip.focused })}>F</button>
                  </div>
                  <button class="slice-source-button" type="button" id={strip.id} aria-haspopup="dialog" aria-label={name + " source"}
                    title={transpose !== 0 ? "Added recordings are silent while the score is transposed" : choice?.name}
                    on:click={() => openMixerRecording(strip.id, "source")}>
                    {choice ? choice.name + (version === "warp" ? " (time warped)" : version === "speed" ? " (speed corrected)" : "")
                      : strip.url ? "Recording unavailable" : "Choose audio…"}
                  </button>
                </div>
              {/each}
              {#if managedRecordings.length}
                <button type="button" class="add-recording-strip" aria-label="Add recording to mixer" disabled={!mixerRecordingOptions.length}
                  title={mixerRecordingOptions.length ? "Add recording to mixer" : "Enable a recording in Score audio first"}
                  on:click={addMixerRecording}>+ <ShortcutBadge binding={shortcutFor("addRecording", overrides)} /></button>
              {/if}
              <div class="voice-strip metronome-strip">
                <strong>Metronome</strong>
                <div class="voice-volume" role="group" aria-label="Metronome volume control" on:pointerdown={(event) => startFaderDrag(event, setMetronomeVolume)} on:pointermove={moveFaderDrag} on:pointerup={stopFaderDrag} on:pointercancel={stopFaderDrag}>
                  <input type="range" aria-label="Metronome volume" aria-orientation="vertical" min="0" max="1" step="0.05" value={metronomeVolume} on:input={(event) => setMetronomeVolume(event.currentTarget.valueAsNumber)} />
                </div>
                <div class="voice-strip-actions">
                  <button type="button" aria-label="Solo Metronome" title="Solo Metronome" aria-pressed={metronomeSolo} on:click={() => {
                    metronomeSolo = !metronomeSolo;
                    applyMix();
                    activateClick();
                  }}>S</button>
                  <button type="button" aria-label="Mute Metronome" title="Mute Metronome" aria-pressed={metronomeMuted} on:click={() => {
                    metronomeMuted = !metronomeMuted;
                    applyMix();
                  }}>M</button>
                  <button type="button" aria-label="Focus Metronome" title="Focus Metronome" aria-pressed={metronomeFocused} on:click={() => {
                    metronomeFocused = !metronomeFocused;
                    applyMix();
                  }}>F</button>
                </div>
                <label class="voice-source"><span class="sr-only">Metronome sound</span>
                  <select value={metronomeSound} on:change={(event) => setMetronomeSound(event.currentTarget.value as MetronomeSound)}>
                    {#each metronomeSounds as { id, label }}<option value={id}>{label}</option>{/each}
                  </select>
                </label>
              </div>
              <div class="voice-strip output-strip">
                <strong>Output</strong>
                <div class="voice-volume" role="group" aria-label="Output volume control" on:pointerdown={(event) => startFaderDrag(event, setOutputVolume)} on:pointermove={moveFaderDrag} on:pointerup={stopFaderDrag} on:pointercancel={stopFaderDrag}>
                  <input type="range" aria-label="Output volume" aria-orientation="vertical" min="0" max="1" step="0.05" value={outputVolume} on:input={(event) => setOutputVolume(event.currentTarget.valueAsNumber)} />
                </div>
                <button type="button" class="output-leveling" aria-pressed={levelVolume} on:click={() => {
                  levelVolume = !levelVolume;
                  localStorage.setItem("sheetplayer-compress-recordings", levelVolume ? "on" : "off");
                  applyMix();
                }}>Even out volume</button>
              </div>
            </div>
          </section>
        {/if}
      </div>
    </section>
    {/if}
  </main>
</div>
