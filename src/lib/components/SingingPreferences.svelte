<script lang="ts">
  import { createEventDispatcher, onMount } from "svelte";
  import type { SingingVoice } from "$lib/client/rehearsal";
  import type { VoiceGroup } from "$lib/voice-groups";
  import {
    allChoirsScope, parseSingingPreferences, selectedSingingTracks, singingScopeForScore,
    singingVoiceForScope, type SingingPreferences as Preferences, type SingingTrack
  } from "$lib/client/singing-preferences";

  export let configured = false;
  export let groups: { id: string; name: string }[] = [];
  export let scoreId: string | null = null;
  export let scoreGroups: { id: string; name: string }[] = [];
  export let tracks: (SingingTrack & { name: string })[] = [];
  export let voiceGroups: VoiceGroup[] = [];

  const dispatch = createEventDispatcher<{ selectionchange: number[] }>();
  const storageKey = "sheetplayer-singing-preferences";
  let preferences: Preferences = { defaults: {}, scores: {} };
  let scope = allChoirsScope;
  let hydrated = false;

  $: configured = Object.keys(preferences.defaults).length > 0 || Object.keys(preferences.scores).length > 0;
  $: scopeVoice = singingVoiceForScope(preferences, scope);
  $: inherited = scope !== allChoirsScope && !Object.hasOwn(preferences.defaults, scope);
  $: scoreGroupIds = scoreGroups.map((group) => group.id);
  $: scoreDefaultScope = singingScopeForScore(scoreGroupIds, scope);
  $: selectedTracks = selectedSingingTracks(preferences, scoreId, scoreGroupIds, scope, tracks);
  $: hasScoreOverride = scoreId !== null && Object.hasOwn(preferences.scores, scoreId);
  $: if (hydrated) dispatch("selectionchange", [...selectedTracks]);

  function persist() {
    localStorage.setItem(storageKey, JSON.stringify(preferences));
  }

  function setDefault(voice: SingingVoice | null) {
    preferences = {
      ...preferences,
      defaults: { ...preferences.defaults, [scope]: voice }
    };
    persist();
  }

  function useAllChoirsDefault() {
    const defaults = { ...preferences.defaults };
    delete defaults[scope];
    preferences = { ...preferences, defaults };
    persist();
  }

  function toggleTrack(index: number) {
    if (!scoreId) return;
    const selected = new Set(selectedTracks);
    if (selected.has(index)) selected.delete(index);
    else selected.add(index);
    preferences = {
      ...preferences,
      scores: { ...preferences.scores, [scoreId]: [...selected].sort((a, b) => a - b) }
    };
    persist();
  }

  function resetScore() {
    if (!scoreId) return;
    const scores = { ...preferences.scores };
    delete scores[scoreId];
    preferences = { ...preferences, scores };
    persist();
  }

  onMount(() => {
    preferences = parseSingingPreferences(
      localStorage.getItem(storageKey),
      localStorage.getItem("sheetplayer-singing-part")
    );
    if (!localStorage.getItem(storageKey) && Object.keys(preferences.defaults).length) persist();
    hydrated = true;
  });
</script>

<div class="singing-preferences">
  <label>Voice default for
    <select aria-label="Voice default choir" bind:value={scope}>
      <option value={allChoirsScope}>All choirs</option>
      {#each groups as group (group.id)}
        <option value={group.id}>{group.name}</option>
      {/each}
    </select>
  </label>
  <div class="singing-choice-buttons" role="group" aria-label="Default singing voice">
    <button type="button" aria-pressed={scopeVoice === null} on:click={() => setDefault(null)}>No default</button>
    {#each voiceGroups as voice (voice.id)}
      <button type="button" aria-pressed={scopeVoice === voice.id} on:click={() => setDefault(voice.id)}>{voice.label}</button>
    {/each}
  </div>
  {#if scope !== allChoirsScope}
    <p class="muted">{inherited ? "This choir is using the All choirs default." : "This choir has its own voice default."}</p>
    {#if !inherited}<button type="button" on:click={useAllChoirsDefault}>Use All choirs default</button>{/if}
  {/if}
  {#if scoreId && tracks.length}
    <fieldset class="singing-score-selection">
      <legend>Tracks for this score</legend>
      <p class="muted">Choose which parts you sing. These choices apply only to this score.</p>
      <div class="singing-choice-buttons" role="group" aria-label="Tracks to sing">
        {#each tracks as track (track.index)}
          <button type="button" aria-pressed={selectedTracks.has(track.index)} on:click={() => toggleTrack(track.index)}>{track.name}</button>
        {/each}
      </div>
      {#if hasScoreOverride}
        <button type="button" on:click={resetScore}>Use {scoreDefaultScope === allChoirsScope ? "All choirs" : (groups.find((group) => group.id === scoreDefaultScope)?.name ?? "choir")} default</button>
      {:else}
        <p class="muted">Following the {scoreDefaultScope === allChoirsScope ? "All choirs" : (groups.find((group) => group.id === scoreDefaultScope)?.name ?? "choir")} default.</p>
      {/if}
    </fieldset>
  {/if}
</div>

<style>
  .singing-preferences { display: grid; gap: .45rem; }
  .singing-preferences > label { display: flex; align-items: center; flex-wrap: wrap; gap: .4rem; }
  .singing-preferences select { max-width: 100%; }
  .singing-choice-buttons { display: flex; flex-wrap: wrap; gap: .3rem; }
  .singing-score-selection { display: grid; gap: .35rem; min-width: 0; margin: .25rem 0 0; padding: .5rem; border: 1px solid var(--line); border-radius: .45rem; }
  .singing-score-selection legend { padding-inline: .25rem; font-weight: 650; }
</style>
