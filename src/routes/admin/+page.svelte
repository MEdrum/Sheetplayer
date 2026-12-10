<script lang="ts">
  import { onMount } from "svelte";
  import type { PageData } from "./$types";

  export let data: PageData;

  type Group = { id: string; name: string };
  type Invitation = {
    id: string; name: string; groups: Group[]; createdAt: number;
    expiresAt: number | null; revokedAt: number | null;
  };
  let authenticated = false;
  let token = "";
  let groupName = "";
  let inviteName = "";
  let groups: Group[] = [];
  let invitations: Invitation[] = [];
  let selectedGroups: string[] = [];
  let accent = "#7554a4";
  let secondaryAccent = "#d97755";
  let expiresIn = "week";
  let generatedUrl = "";
  let message = "";
  let busy = false;

  async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    const response = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message ?? `Request failed (${response.status}).`);
    return result;
  }

  async function refresh() {
    const session = await api<{ authenticated: boolean }>("/api/admin/session");
    authenticated = session.authenticated;
    if (authenticated) {
      const [groupResult, invitationResult] = await Promise.all([
        api<{ groups: Group[] }>("/api/admin/groups"),
        api<{ invitations: Invitation[] }>("/api/admin/invitations")
      ]);
      groups = groupResult.groups;
      invitations = invitationResult.invitations;
    }
  }

  async function login(event: SubmitEvent) {
    event.preventDefault();
    busy = true;
    message = "";
    try {
      await api("/api/admin/session", "POST", { token });
      token = "";
      await refresh();
    } catch (error) {
      message = error instanceof Error ? error.message : "Admin sign-in failed.";
    } finally {
      busy = false;
    }
  }

  async function logout() {
    try {
      await api("/api/admin/session", "DELETE");
      authenticated = false;
      groups = [];
      invitations = [];
    } catch (error) {
      message = error instanceof Error ? error.message : "Sign-out failed.";
    }
  }

  async function createGroup(event: SubmitEvent) {
    event.preventDefault();
    busy = true;
    message = "";
    try {
      await api("/api/admin/groups", "POST", { name: groupName });
      groupName = "";
      await refresh();
    } catch (error) {
      message = error instanceof Error ? error.message : "Could not create group.";
    } finally {
      busy = false;
    }
  }

  async function deleteGroup(group: Group) {
    if (!window.confirm(`Delete "${group.name}"?`)) return;
    try {
      await api(`/api/admin/groups?id=${encodeURIComponent(group.id)}`, "DELETE");
      selectedGroups = selectedGroups.filter((id) => id !== group.id);
      await refresh();
    } catch (error) {
      message = error instanceof Error ? error.message : "Could not delete group.";
    }
  }

  async function createInvitation(event: SubmitEvent) {
    event.preventDefault();
    busy = true;
    message = "";
    generatedUrl = "";
    try {
      const result = await api<{ url: string }>("/api/admin/invitations", "POST", {
        name: inviteName, groupIds: selectedGroups, accent, secondaryAccent, expiresIn
      });
      generatedUrl = result.url;
      inviteName = "";
      await refresh();
    } catch (error) {
      message = error instanceof Error ? error.message : "Could not create invitation.";
    } finally {
      busy = false;
    }
  }

  async function revokeInvitation(invitation: Invitation) {
    try {
      await api(`/api/admin/invitations/${encodeURIComponent(invitation.id)}`, "DELETE");
      await refresh();
    } catch (error) {
      message = error instanceof Error ? error.message : "Could not revoke invitation.";
    }
  }

  function expiryLabel(invitation: Invitation) {
    if (invitation.revokedAt) return "Revoked";
    if (invitation.expiresAt === null) return "Never expires";
    return invitation.expiresAt <= Date.now() ? "Expired" : `Expires ${new Date(invitation.expiresAt).toLocaleDateString()}`;
  }

  onMount(() => {
    refresh().catch((error) => { message = error instanceof Error ? error.message : "Could not load admin settings."; });
  });
</script>

<svelte:head>
  <title>Sheetplayer admin</title>
  <meta name="robots" content="noindex, nofollow" />
</svelte:head>

<main>
  <header>
    <a href="/">Sheetplayer</a>
    <h1>Choir access</h1>
    {#if authenticated}<button type="button" onclick={logout}>Sign out</button>{/if}
  </header>

  {#if message}<p class="message" role="alert">{message}</p>{/if}
  {#if !data.adminEnabled}
    <p class="message">Admin access is disabled. Set <code>ADMIN_TOKEN</code> on the server to enable it.</p>
  {:else if !authenticated}
    <form onsubmit={login}>
      <h2>Admin sign-in</h2>
      <label>Admin token <input type="password" bind:value={token} autocomplete="current-password" required /></label>
      <button disabled={busy}>Sign in</button>
    </form>
  {:else}
    <section>
      <h2>Groups</h2>
      <form class="row" onsubmit={createGroup}>
        <label>New choir <input bind:value={groupName} maxlength="80" required /></label>
        <button disabled={busy}>Create group</button>
      </form>
      {#if groups.length}
        <ul>
          {#each groups as group (group.id)}
            <li><span>{group.name}</span><button type="button" aria-label={`Delete ${group.name}`} onclick={() => deleteGroup(group)}>Delete</button></li>
          {/each}
        </ul>
      {:else}<p>No groups have been created.</p>{/if}
    </section>

    <section>
      <h2>Create invitation</h2>
      <form onsubmit={createInvitation}>
        <label>Invitation name <input bind:value={inviteName} maxlength="80" required /></label>
        <fieldset>
          <legend>Choirs this invitation can access</legend>
          {#each groups as group (group.id)}
            <label class="check"><input type="checkbox" value={group.id} bind:group={selectedGroups} />{group.name}</label>
          {/each}
          {#if !groups.length}<p>Create a group first.</p>{/if}
        </fieldset>
        <div class="row">
          <label>Primary color <input type="color" bind:value={accent} /></label>
          <label>Secondary color <input type="color" bind:value={secondaryAccent} /></label>
          <label>Link expires
            <select bind:value={expiresIn}>
              <option value="day">In 1 day</option>
              <option value="week">In 7 days</option>
              <option value="month">In 30 days</option>
              <option value="never">Never</option>
            </select>
          </label>
        </div>
        <button disabled={busy || !groups.length}>Create reusable invite link</button>
      </form>
      {#if generatedUrl}
        <p class="generated">Invitation link (copy and share once; it is not shown again): <a href={generatedUrl}>{generatedUrl}</a></p>
      {/if}
    </section>

    <section>
      <h2>Invitations</h2>
      {#if invitations.length}
        <ul>
          {#each invitations as invitation (invitation.id)}
            <li>
              <span><strong>{invitation.name}</strong><small>{invitation.groups.map((group) => group.name).join(", ")} · {expiryLabel(invitation)}</small></span>
              {#if !invitation.revokedAt}<button type="button" onclick={() => revokeInvitation(invitation)}>Revoke</button>{/if}
            </li>
          {/each}
        </ul>
      {:else}<p>No invitations created yet.</p>{/if}
    </section>
  {/if}
</main>

<style>
  :global(body) { min-height: 100vh; background: #f5ecda; color: #36281e; }
  main { width: min(100% - 2rem, 52rem); margin: 0 auto; padding: 1.5rem 0 4rem; }
  header, .row, li { display: flex; align-items: center; justify-content: space-between; gap: .75rem; }
  header { flex-wrap: wrap; border-bottom: 1px solid #cbb99f; padding-bottom: 1rem; }
  header a { color: inherit; }
  h1 { margin-right: auto; font: 600 1.6rem Georgia, serif; }
  section, form { display: grid; gap: 1rem; }
  section { margin-top: 1.5rem; padding: 1rem; border: 1px solid #cbb99f; border-radius: .75rem; background: #fff8eb; }
  h2 { margin: 0; font-size: 1.2rem; }
  label { display: grid; gap: .35rem; }
  input:not([type="checkbox"]):not([type="color"]), select {
    min-height: 2.5rem; border: 1px solid #cbb99f; border-radius: .45rem; padding: .5rem; background: white; color: inherit;
  }
  input[type="password"] { width: 100%; }
  input[type="color"] { width: 3rem; height: 2.5rem; }
  button { min-height: 2.5rem; padding: .45rem .75rem; border: 1px solid #b19d82; border-radius: .45rem; background: white; color: inherit; cursor: pointer; }
  button:disabled { opacity: .6; cursor: default; }
  fieldset { display: flex; flex-wrap: wrap; gap: .8rem 1.2rem; border: 1px solid #cbb99f; border-radius: .45rem; }
  .check { display: flex; align-items: center; gap: .4rem; }
  ul { display: grid; gap: .5rem; margin: 0; padding: 0; list-style: none; }
  li { border-top: 1px solid #e5d8c5; padding-top: .5rem; }
  li span { display: grid; gap: .2rem; }
  small, p { color: #685443; }
  .message { margin-top: 1rem; color: #963b2b; }
  .generated { overflow-wrap: anywhere; }
  .generated a { color: #62428f; }
  code { font-size: .95em; }
  @media (max-width: 36rem) { .row { align-items: stretch; flex-direction: column; } }
</style>
