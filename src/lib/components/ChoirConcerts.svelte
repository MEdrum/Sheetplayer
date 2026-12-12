<script lang="ts">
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
  let scoreChoices: Record<string, string> = {};

  async function change(change: Record<string, string>) {
    if (busy) return false;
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
      return true;
    } catch (error) {
      message = error instanceof Error ? error.message : "The choir could not be updated.";
      return false;
    } finally {
      busy = false;
    }
  }

  async function addConcert(event: SubmitEvent, groupId: string) {
    const form = event.currentTarget as HTMLFormElement;
    const values = new FormData(form);
    if (await change({ action: "create", groupId, name: String(values.get("name")), date: String(values.get("date")) })) form.reset();
  }

  async function addScore(concertId: string) {
    if (await change({ action: "add", concertId, scoreId: scoreChoices[concertId] })) scoreChoices[concertId] = "";
  }
</script>

{#if groups.length}
  <details class="score-group">
    <summary>Choirs and concerts</summary>
    {#each groups as group (group.id)}
      {@const choirScores = scores.filter((score) => score.groups?.some(({ id }) => id === group.id))}
      <section class="score-group">
        <h2>{group.name}</h2>
        {#each concerts.filter((concert) => concert.groupId === group.id) as concert (concert.id)}
          <details>
            <summary>{concert.name}{concert.date ? " · " + concert.date : ""}</summary>
            {#each concert.scoreIds as scoreId (scoreId)}
              {@const score = choirScores.find(({ id }) => id === scoreId)}
              <div class="toolbar">
                {#if score}<button type="button" on:click={() => openScore(score)}>{title(score)}</button>
                {:else}<span>Unavailable score</span>{/if}
                <button type="button" disabled={busy} on:click={() => change({ action: "remove", concertId: concert.id, scoreId })}>Remove</button>
              </div>
            {/each}
            <label>Add score <select bind:value={scoreChoices[concert.id]}>
              <option value="">Choose a score</option>
              {#each choirScores.filter((score) => !concert.scoreIds.includes(score.id)) as score (score.id)}
                <option value={score.id}>{title(score)}</option>
              {/each}
            </select></label>
            <button type="button" disabled={busy || !scoreChoices[concert.id]} on:click={() => addScore(concert.id)}>Add to concert</button>
          </details>
        {/each}
        <form class="upload-form" on:submit|preventDefault={(event) => addConcert(event, group.id)}>
          <label>Concert name <input name="name" required maxlength="120" /></label>
          <label>Date (optional) <input name="date" type="date" /></label>
          <button type="submit" disabled={busy}>Add concert</button>
        </form>
        {#if leaving === group.id}
          <p>Leave {group.name} and lose access to its shared scores and concerts?</p>
          <button type="button" disabled={busy} on:click={() => change({ action: "leave", groupId: group.id })}>Confirm leave</button>
          <button type="button" on:click={() => leaving = ""}>Cancel</button>
        {:else}
          <button type="button" on:click={() => leaving = group.id}>Leave choir</button>
        {/if}
      </section>
    {/each}
  </details>
{/if}
{#if message}<p role="alert">{message}</p>{/if}
