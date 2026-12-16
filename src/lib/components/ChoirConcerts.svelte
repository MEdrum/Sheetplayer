<script lang="ts">
  import { onMount, tick } from "svelte";
  import { dismissOnBackdrop } from "$lib/client/dialog";
  import { concertScoreDuration } from "$lib/client/concert-duration";
  import type { Concert, Score } from "$lib/types";

  export let groups: { id: string; name: string }[];
  export let concerts: Concert[];
  export let scores: Score[];
  export let openScore: (score: Score) => void;
  export let updateCatalog: () => Promise<void>;
  export let title: (score: Score) => string;

  let busy = false;
  let message = "";
  let leaving = "";
  let dialog: HTMLDialogElement;
  let groupId = "";
  let editing = "";
  let mode: "list" | "create" | "edit" | "duplicate" = "list";
  let name = "";
  let date = "";
  let time = "";
  let showPast = false;
  let adding = false;
  let picker: HTMLSelectElement;
  let durations: Record<string, number | null> = {};
  let durationRequest: AbortController | undefined;
  let now = new Date();
  onMount(() => {
    const clock = setInterval(() => now = new Date(), 60000);
    return () => {
      clearInterval(clock);
      durationRequest?.abort();
    };
  });

  function upcoming(concert: Concert, current: Date) {
    if (!concert.date) return true;
    return new Date(concert.date + "T" + (concert.time || "23:59") + ":59") >= current;
  }

  function when(concert: Concert) {
    const day = concert.date ? new Date(concert.date + "T12:00").toLocaleDateString(undefined, { dateStyle: "medium" }) : "Date open";
    return concert.time ? day + " · " + concert.time : day;
  }

  $: choir = groups.find((group) => group.id === groupId);
  $: choirScores = scores.filter((score) => score.groups?.some((group) => group.id === groupId));
  $: byId = new Map(choirScores.map((score) => [score.id, score]));
  $: all = concerts.filter((concert) => concert.groupId === groupId);
  $: visible = all.filter((concert) => showPast || upcoming(concert, now));
  $: current = all.find((concert) => concert.id === editing);
  $: available = choirScores.filter((score) => !current?.scoreIds.includes(score.id));
  $: if (groupId) loadDurations(mode === "list" ? visible : current ? [current] : [], byId);

  function loadDurations(items: Concert[], library: Map<string, Score>) {
    durationRequest?.abort();
    const controller = new AbortController();
    durationRequest = controller;
    const ids = new Set(items.flatMap((concert) => concert.scoreIds));
    // Keep conversion requests sequential even for a long programme.
    void (async () => {
      for (const id of ids) {
        if (controller.signal.aborted) return;
        if (durations[id] != null) continue;
        try {
          const seconds = library.has(id) ? await concertScoreDuration(id, controller.signal) : null;
          if (!controller.signal.aborted) durations[id] = seconds;
        } catch {
          if (!controller.signal.aborted) durations[id] = null;
        }
      }
    })();
  }

  function lengthLabel(ids: string[], lengths: typeof durations) {
    if (ids.some((id) => lengths[id] === undefined)) return "Calculating length…";
    const missing = ids.filter((id) => lengths[id] === null).length;
    if (missing && missing === ids.length) return "Length unavailable";
    const seconds = Math.round(ids.reduce((sum, id) => sum + (lengths[id] ?? 0), 0));
    const total = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
    return "≈ " + total + (missing ? " · " + missing + " missing" : "");
  }

  async function change(change: Record<string, string>) {
    if (busy) return;
    busy = true;
    message = "";
    try {
      const response = await fetch("/api/choirs", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(change)
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? "The choir could not be updated.");
      concerts = result.concerts;
      if (change.action === "leave") {
        groups = groups.filter((group) => group.id !== change.groupId);
        leaving = "";
        await updateCatalog();
      }
      return result;
    } catch (error) {
      message = error instanceof Error ? error.message : "The choir could not be updated.";
    } finally {
      busy = false;
    }
  }

  function manage(id: string) {
    groupId = id;
    showPast = false;
    leaving = message = editing = "";
    mode = "list";
    dialog.showModal();
    dialog.scrollTop = 0;
  }

  function edit(concert?: Concert, duplicate = false) {
    editing = concert?.id ?? "";
    mode = duplicate ? "duplicate" : concert ? "edit" : "create";
    name = concert?.name ?? "";
    date = duplicate ? "" : concert?.date ?? "";
    time = concert?.time ?? "";
    adding = false;
    message = "";
    dialog.scrollTop = 0;
  }

  async function save() {
    const result = await change({ action: mode, groupId, concertId: editing, name, date, time });
    if (!result || !dialog.open) return;
    if (result.createdId) edit(concerts.find((concert) => concert.id === result.createdId));
    else mode = "list";
  }

  async function addScore(scoreId: string) {
    if (!scoreId) return;
    if (await change({ action: "add", concertId: editing, scoreId })) adding = false;
  }
</script>

{#if groups.length}
  <section class="settings-group choir-settings" aria-labelledby="settings-choirs">
    <h3 id="settings-choirs">Choirs and concerts</h3>
    <div class="cards">
      {#each groups as group (group.id)}
        {@const next = concerts.find((concert) => concert.groupId === group.id && upcoming(concert, now))}
        <section class="card">
          <h4>{group.name}</h4>
          {#if next}
            <div class="next-concert">
              <span class="next-label">Next concert</span>
              <span>{next.name}</span>
              <span class="next-date">{when(next)}</span>
            </div>
          {:else}
            <span class="muted">No upcoming concerts</span>
          {/if}
          <button type="button" disabled={busy} on:click={() => manage(group.id)}>Manage concerts</button>
          {#if leaving === group.id}
            <p>Leave {group.name} and lose access to its shared scores and concerts?</p>
            <button class="danger" type="button" disabled={busy} on:click={() => change({ action: "leave", groupId: group.id })}>Confirm leave</button>
            <button type="button" on:click={() => leaving = ""}>Cancel</button>
          {:else}
            <button class="danger" type="button" on:click={() => leaving = group.id}>Leave choir</button>
          {/if}
        </section>
      {/each}
    </div>
    {#if message && !groupId}<p role="alert">{message}</p>{/if}
  </section>
{/if}

<dialog bind:this={dialog} use:dismissOnBackdrop aria-labelledby="concert-heading"
  on:close={() => { durationRequest?.abort(); groupId = message = ""; }}>
  <div class="toolbar">
    <h2 id="concert-heading">{choir?.name} · Concerts</h2>
    <button type="button" on:click={() => dialog.close()}>Done</button>
  </div>
  {#if message}<p role="alert">{message}</p>{/if}
  {#if mode === "list"}
    <div class="toolbar">
      <button class="primary" type="button" disabled={busy} on:click={() => edit()}>Add concert</button>
      {#if all.some((concert) => !upcoming(concert, now))}
        <button type="button" aria-pressed={showPast} on:click={() => showPast = !showPast}>Show past concerts</button>
      {/if}
    </div>
    <div class="cards">
      {#each visible as concert (concert.id)}
        <section class="card">
          <button class="concert-title" type="button" on:click={() => edit(concert)}>
            <strong>{concert.name}</strong>
            <span>{when(concert)}</span>
            <span>{lengthLabel(concert.scoreIds, durations)}</span>
          </button>
          {#each concert.scoreIds as id (id)}
            {@const score = byId.get(id)}
            {#if score}
              <button class="song" type="button" on:click={() => { dialog.close(); openScore(score); }}>{title(score)}</button>
            {:else}<span>Unavailable score</span>{/if}
          {/each}
          <button type="button" on:click={() => edit(concert, true)}>Duplicate</button>
        </section>
      {:else}<p>No upcoming concerts</p>{/each}
    </div>
  {:else}
    <form on:submit|preventDefault={save}>
      <h3>{mode === "edit" ? "Edit concert" : mode === "duplicate" ? "Duplicate concert" : "Add concert"}</h3>
      <label>Concert name <input required maxlength="120" bind:value={name} /></label>
      <div class="toolbar">
        <label>Date <input type="date" bind:value={date} /></label>
        <label>Start time <input type="time" bind:value={time} /></label>
      </div>
      <div class="toolbar">
        <button class="primary" type="submit" disabled={busy || !name.trim()}>{mode === "edit" ? "Save changes" : "Create concert"}</button>
        <button type="button" disabled={busy} on:click={() => mode = "list"}>Back to concerts</button>
      </div>
    </form>
    {#if current}
      <h3>Scores · {lengthLabel(current.scoreIds, durations)}</h3>
      {#each current.scoreIds as id (id)}
        {@const score = byId.get(id)}
        {@const label = score ? title(score) : "Unavailable score"}
        <div class="row">
          <span>{label}</span>
          {#if mode === "edit"}
            <button type="button" aria-label={"Remove " + label} disabled={busy}
              on:click={() => change({ action: "remove", concertId: editing, scoreId: id })}>×</button>
          {/if}
        </div>
      {/each}
      {#if mode === "edit" && available.length}
        {#if adding}
          <select bind:this={picker} aria-label="Add score" disabled={busy} on:change={(event) => addScore(event.currentTarget.value)}>
            <option value="">Choose a score</option>
            {#each available as score (score.id)}<option value={score.id}>{title(score)}</option>{/each}
          </select>
        {:else}
          <button type="button" disabled={busy} on:click={async () => { adding = true; await tick(); picker?.focus(); }}>Add score</button>
        {/if}
      {/if}
    {/if}
  {/if}
</dialog>

<style>
  .choir-settings { grid-template-columns: minmax(0, 1fr); }
  .cards { display: flex; width: 100%; gap: .7rem; overflow-x: auto; overscroll-behavior-inline: contain; padding-bottom: .4rem; }
  .card { display: flex; flex-direction: column; gap: .45rem; flex: 0 0 min(100%, 17rem); min-width: 0;
    padding: .6rem; border: 1px solid var(--line); border-radius: .6rem; overflow-wrap: anywhere; }
  .card h4 { margin: 0; }
  .next-concert {
    display: grid;
    grid-template-columns: minmax(0, 1fr) fit-content(52%);
    align-items: baseline;
    gap: .2rem .65rem;
    border-top: 1px solid var(--line);
    padding-block: .45rem .2rem;
    font-size: .92rem;
  }
  .next-label { grid-column: 1 / -1; color: var(--muted); font-size: .8rem; font-weight: 600; }
  .next-date { color: var(--muted); font-size: .85rem; text-align: right; }
  .card button { white-space: normal; overflow-wrap: anywhere; }
  .choir-settings .card:only-child { flex-basis: 100%; }
  dialog { width: min(58rem, calc(100vw - 1.5rem)); max-height: 88dvh; overflow: auto; overscroll-behavior: contain;
    padding: 1rem; color: var(--text); background: var(--surface); border: 1px solid var(--line); border-radius: .8rem; }
  dialog::backdrop { background: #0008; }
  dialog h2 { flex: 1; font-size: 1.5rem; overflow-wrap: anywhere; }
  dialog .toolbar, form, dialog h3 { margin-bottom: .75rem; }
  form { max-width: 32rem; }
  form label { display: grid; gap: .3rem; margin-bottom: .5rem; }
  input, select { min-width: 0; max-width: 100%; }
  .concert-title { display: grid; gap: .35rem; padding: .65rem; }
  .concert-title strong { font-size: 1.1rem; }
  .song { text-align: left; }
  .row { display: flex; align-items: center; justify-content: space-between; gap: .5rem; padding: .3rem 0; border-top: 1px solid var(--line); overflow-wrap: anywhere; }
</style>
