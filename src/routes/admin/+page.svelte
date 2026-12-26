<script lang="ts">
  import { onMount } from "svelte";
  import AccentColor from "$lib/components/AccentColor.svelte";
  import Icon from "$lib/components/Icon.svelte";
  import RevisionInfo from "$lib/components/RevisionInfo.svelte";
  import type { PageData } from "./$types";
  import { dismissOnBackdrop } from "$lib/client/dialog";
  import { builtInVoiceGroups, defaultVoiceGroupConfig, type VoiceGroupConfig, type VoiceGroupId } from "$lib/voice-groups";

  export let data: PageData;

  type Group = { id: string; name: string };
  type Share = { id: string; name: string; url: string; groups: Group[] };
  type Invitation = {
    id: string; name: string; groups: Group[]; createdAt: number; accent: string; secondaryAccent: string;
    expiresAt: number | null; revokedAt: number | null; accessRevokedAt: number | null; uses: number; sessionDays: number | null;
  };
  type AdminStatus = { authenticated: boolean; linked: boolean; passwordRequired: boolean };
  type CacheStats = {
    bytes: number; olderBytes: number; count: number; sizeLimit: number | null;
    largest: { name: string; kind: string; size: number }[];
  };
  const mebibyte = 1024 * 1024;
  let cacheStats: CacheStats | undefined;
  let cacheLimit: number | undefined;
  let session: AdminStatus | undefined;
  let password = "";
  let newPassword = "";
  let deviceCode = "";
  let issuedCode = "";
  let groupName = "";
  let inviteName = "";
  let customToken = "";
  let groups: Group[] = [];
  let shares: Share[] = [];
  let invitations: Invitation[] = [];
  type Theme = { name: string; accent: string; secondaryAccent: string };
  let themes: Theme[] = [];
  let themeName = "";
  let voiceConfig: VoiceGroupConfig = structuredClone(defaultVoiceGroupConfig);
  let customVoiceLabel = "";
  let customVoiceAbbreviation = "";
  let selectedGroups: string[] = [];
  let selectedShareGroups: string[] = [];
  let shareDialog: HTMLDialogElement;
  let editingShare: Share | undefined;
  let shareEditMode: "rename" | "access" = "rename";
  let editedName = "";
  let editedGroups: string[] = [];
  let shareEditError = "";
  let shareName = "";
  let shareUrl = "";
  let accent = "#7554a4";
  let secondaryAccent = "#d97755";
  let primaryInvalid = false;
  let secondaryInvalid = false;
  let themeSelection = 0;
  $: invalidColors = primaryInvalid || secondaryInvalid;
  let expiresIn = "week";
  let sessionDays: number | undefined;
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
    session = await api<AdminStatus>("/api/admin/session");
    if (session.authenticated) {
      const [groupResult, invitationResult, shareResult, voiceResult, cacheResult, themeResult] = await Promise.all([
        api<{ groups: Group[] }>("/api/admin/groups"),
        api<{ invitations: Invitation[] }>("/api/admin/invitations"),
        api<{ shares: Share[] }>("/api/admin/shares"),
        api<{ config: VoiceGroupConfig }>("/api/admin/voice-groups"),
        api<CacheStats>("/api/admin/cache"),
        api<{ themes: Theme[] }>("/api/admin/invitation-themes")
      ]);
      groups = groupResult.groups;
      invitations = invitationResult.invitations;
      shares = shareResult.shares;
      voiceConfig = voiceResult.config;
      cacheStats = cacheResult;
      cacheLimit = cacheResult.sizeLimit === null ? undefined : cacheResult.sizeLimit / mebibyte;
      themes = themeResult.themes;
    }
  }

  function displaySize(bytes: number) {
    return bytes < mebibyte ? (bytes / 1024).toFixed(1) + " KiB" : (bytes / mebibyte).toFixed(1) + " MiB";
  }

  function saveCacheLimit() {
    void manageAccess(async () => {
      await api("/api/admin/cache", "PATCH", { sizeLimit: cacheLimit === undefined ? null : cacheLimit * mebibyte });
      message = "Cache limit saved.";
    });
  }

  async function manageAccess(action: () => Promise<void>) {
    busy = true;
    message = "";
    try {
      await action();
      await refresh();
    } catch (error) {
      message = error instanceof Error ? error.message : "Could not update admin access.";
    } finally {
      busy = false;
    }
  }

  function login(event: SubmitEvent) {
    event.preventDefault();
    void manageAccess(async () => {
      await api("/api/admin/session", "POST", { password });
      password = "";
    });
  }

  function logout() {
    void manageAccess(async () => {
      await api("/api/admin/session", "DELETE");
      issuedCode = "";
      groups = [];
      shares = [];
      invitations = [];
      generatedUrl = "";
    });
  }

  function setPassword(value: string) {
    void manageAccess(async () => {
      await api("/api/admin/session", "PATCH", { password: value });
      newPassword = "";
      issuedCode = "";
      message = value ? "Admin password saved." : "Admin password removed.";
    });
  }

  function createDeviceCode() {
    void manageAccess(async () => {
      const result = await api<{ code: string }>("/api/admin/devices", "POST", {});
      issuedCode = result.code;
    });
  }

  function linkDevice(event: SubmitEvent) {
    event.preventDefault();
    void manageAccess(async () => {
      await api("/api/admin/devices", "PUT", { code: deviceCode.trim() });
      deviceCode = "";
      message = "This device is linked.";
    });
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

  async function saveVoiceConfig(config: VoiceGroupConfig): Promise<boolean> {
    if (busy) return false;
    busy = true;
    message = "";
    try {
      const result = await api<{ config: VoiceGroupConfig }>("/api/admin/voice-groups", "PUT", { config });
      voiceConfig = result.config;
      message = "Voice groups saved.";
      return true;
    } catch (error) {
      message = error instanceof Error ? error.message : "Could not save voice groups.";
      return false;
    } finally {
      busy = false;
    }
  }

  function toggleVoiceGroup(id: VoiceGroupId) {
    const enabled = new Set(voiceConfig.enabled);
    if (enabled.has(id)) enabled.delete(id);
    else enabled.add(id);
    voiceConfig = { ...voiceConfig, enabled: [...enabled] };
  }

  async function addCustomVoiceGroup(event: SubmitEvent) {
    event.preventDefault();
    const id = ("custom-" + customVoiceLabel.normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
      .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")) as VoiceGroupId;
    if (id === "custom-" || !customVoiceLabel.trim() || !customVoiceAbbreviation.trim() ||
        voiceConfig.custom.some((group) => group.id === id || group.label.toLocaleLowerCase() === customVoiceLabel.trim().toLocaleLowerCase())) {
      message = "Choose a unique voice-group name using at least one letter or number.";
      return;
    }
    const saved = await saveVoiceConfig({
      enabled: [...voiceConfig.enabled, id],
      custom: [...voiceConfig.custom, { id, label: customVoiceLabel.trim(), abbreviation: customVoiceAbbreviation.trim() }]
    });
    if (saved) {
      customVoiceLabel = "";
      customVoiceAbbreviation = "";
    }
  }

  async function removeCustomVoiceGroup(id: VoiceGroupId) {
    await saveVoiceConfig({
      enabled: voiceConfig.enabled.filter((voiceId) => voiceId !== id),
      custom: voiceConfig.custom.filter((group) => group.id !== id)
    });
  }

  async function createShare(event: SubmitEvent) {
    event.preventDefault();
    busy = true;
    message = "";
    try {
      await api("/api/admin/shares", "POST", {
        name: shareName, url: shareUrl, groupIds: selectedShareGroups
      });
      shareName = "";
      shareUrl = "";
      selectedShareGroups = [];
      await refresh();
    } catch (error) {
      message = error instanceof Error ? error.message : "Could not add share.";
    } finally {
      busy = false;
    }
  }

  function editShare(share: Share, mode: "rename" | "access") {
    editingShare = share;
    shareEditMode = mode;
    editedName = share.name;
    editedGroups = share.groups.map(({ id }) => id);
    shareEditError = "";
    shareDialog.showModal();
  }

  async function saveShareEdit(event: SubmitEvent) {
    event.preventDefault();
    if (!editingShare || busy) return;
    busy = true;
    try {
      await api(`/api/admin/shares/${encodeURIComponent(editingShare.id)}`, "PATCH",
        shareEditMode === "rename" ? { name: editedName } : { groupIds: editedGroups });
      shareDialog.close();
      await refresh();
    } catch (error) {
      shareEditError = error instanceof Error ? error.message : "Could not update share.";
    } finally {
      busy = false;
    }
  }

  async function copyLink(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      message = "Link copied.";
    } catch { window.prompt("Copy this link", link); }
  }

  async function copyInvitation(invitation: Invitation) {
    const path = "/api/admin/invitations/" + encodeURIComponent(invitation.id);
    try {
      const response = await fetch(path);
      if (response.status === 409) {
        if (!confirm("This older link cannot be recovered. Replace it with a new link? The old URL will stop working.")) return;
        const { url } = await api<{ url: string }>(path, "PATCH", { replaceLink: true });
        await copyLink(url);
      } else {
        if (!response.ok) throw new Error("Could not retrieve the invitation link.");
        await copyLink((await response.json()).url);
      }
    } catch (error) { message = error instanceof Error ? error.message : "Could not copy the invitation link."; }
  }

  function reactivateInvitation(invitation: Invitation) {
    if (invitation.expiresAt !== null && invitation.expiresAt <= Date.now() &&
        !confirm("Reactivate this expired link for seven days?")) return;
    void manageAccess(async () => {
      await api("/api/admin/invitations/" + encodeURIComponent(invitation.id), "PATCH", { reactivate: true });
    });
  }

  function saveTheme() {
    if (!themeName.trim() || invalidColors) return;
    void manageAccess(async () => {
      await api("/api/admin/invitation-themes", "POST", { name: themeName, accent, secondaryAccent });
      themeName = "";
    });
  }

  async function deleteShare(share: Share) {
    if (!window.confirm(`Remove "${share.name}" and stop publishing its scores?`)) return;
    try {
      await api(`/api/admin/shares/${encodeURIComponent(share.id)}`, "DELETE");
      await refresh();
    } catch (error) {
      message = error instanceof Error ? error.message : "Could not remove share.";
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
    if (invalidColors) return;
    busy = true;
    message = "";
    generatedUrl = "";
    try {
      const result = await api<{ url: string }>("/api/admin/invitations", "POST", {
        name: inviteName, groupIds: selectedGroups, accent, secondaryAccent, expiresIn, sessionDays: sessionDays ?? null,
        customToken: customToken.trim() || undefined
      });
      generatedUrl = result.url;
      inviteName = "";
      customToken = "";
      await refresh();
    } catch (error) {
      message = error instanceof Error ? error.message : "Could not create invitation.";
    } finally {
      busy = false;
    }
  }

  async function revokeInvitation(invitation: Invitation, revokeAccess = false) {
    if (revokeAccess && !confirm("Disable this link and revoke all choir access granted through it?")) return;
    try {
      await api(`/api/admin/invitations/${encodeURIComponent(invitation.id)}`, revokeAccess ? "POST" : "DELETE");
      await refresh();
    } catch (error) {
      message = error instanceof Error ? error.message : "Could not revoke invitation.";
    }
  }

  async function changeInvitationDuration(invitation: Invitation, input: HTMLInputElement) {
    if (!input.reportValidity()) return;
    const sessionDays = input.value ? input.valueAsNumber : null;
    try {
      await api(`/api/admin/invitations/${encodeURIComponent(invitation.id)}`, "PATCH", { sessionDays });
      invitations = invitations.map((item) => item.id === invitation.id ? { ...item, sessionDays } : item);
    } catch (error) {
      input.value = invitation.sessionDays?.toString() ?? "";
      message = error instanceof Error ? error.message : "Could not update access duration.";
    }
  }

  function expiryLabel(invitation: Invitation) {
    if (invitation.accessRevokedAt) return "Access revoked";
    if (invitation.revokedAt) return "Link disabled";
    if (invitation.expiresAt === null) return "Never expires";
    return invitation.expiresAt <= Date.now() ? "Expired" : `Expires ${new Date(invitation.expiresAt).toLocaleDateString()}`;
  }

  onMount(() => {
    void manageAccess(async () => { session = await api<AdminStatus>("/api/admin/session", "POST", {}); });
  });
</script>

<svelte:head>
  <title>Sheetplayer admin</title>
  <meta name="robots" content="noindex, nofollow" />
</svelte:head>

<main>
  <header>
    <a href="/">Sheetplayer{#if session?.authenticated}<sup class="brand-revision"><RevisionInfo deployedAt={data.deployedAt} compact /></sup>{/if}</a>
    <h1>Choir access</h1>
    {#if session?.authenticated && session.passwordRequired}<button type="button" disabled={busy} onclick={logout}>Sign out</button>{/if}
  </header>

  {#if message}<p class="message" role="status">{message}</p>{/if}
  {#if session && !session.authenticated}
    {#if session.passwordRequired}
      <form onsubmit={login}>
        <h2>Admin sign-in</h2>
        <label>Admin password <input type="password" bind:value={password} autocomplete="current-password" maxlength="1024" required /></label>
        <button disabled={busy}>Sign in</button>
      </form>
    {:else}
      <p>Link this device using a code from an administrator.</p>
    {/if}
  {/if}

  {#if session && !session.linked}
    <form onsubmit={linkDevice}>
      <label>Device linking code <input bind:value={deviceCode} autocomplete="off" spellcheck="false" maxlength="64" required /></label>
      <button disabled={busy}>Link this device</button>
    </form>
  {/if}

  {#if session?.authenticated}
    {#if cacheStats}
      <section>
        <h2>Share cache</h2>
        <p>{displaySize(cacheStats.bytes)} used by {cacheStats.count} files · {cacheStats.sizeLimit === null ? "No size limit" : displaySize(cacheStats.sizeLimit) + " limit"}</p>
        {#if cacheStats.olderBytes}
          <p>Separate caches use {displaySize(cacheStats.olderBytes)} for older Drive copies and score conversions.</p>
        {/if}
        <form onsubmit={(event) => { event.preventDefault(); saveCacheLimit(); }}>
          <label>Size limit (MiB) <input type="number" min="1" step="1" bind:value={cacheLimit} placeholder="Unlimited" /></label>
          <button type="submit" disabled={busy}>Save cache limit</button>
        </form>
        <p>Leave blank for unlimited storage. If a limit is set, PDFs are removed first, then recordings, then scores.</p>
        <button type="button" disabled={busy} onclick={() => manageAccess(async () => {})}>Refresh cache usage</button>
        {#if cacheStats.largest.length}
          <details>
            <summary>Largest cached files</summary>
            <ol>
              {#each cacheStats.largest as file}
                <li>{file.name} · {file.kind} · {displaySize(file.size)}</li>
              {/each}
            </ol>
          </details>
        {/if}
      </section>
    {/if}
    <section>
      <h2>Admin access</h2>
      <form class="row" onsubmit={(event) => { event.preventDefault(); setPassword(newPassword); }}>
        <label>{session.passwordRequired ? "New admin password" : "Set an admin password"}
          <input type="password" bind:value={newPassword} autocomplete="new-password" maxlength="1024" required />
        </label>
        <button disabled={busy}>{session.passwordRequired ? "Change password" : "Set password"}</button>
      </form>
      {#if session.passwordRequired}
        <p>Removing the password limits access to linked devices.</p>
        <button type="button" disabled={busy} onclick={() => setPassword("")}>Remove password</button>
      {/if}
      <p>Generate a code, then enter it at <code>/admin</code> on the other device.</p>
      <button type="button" disabled={busy} onclick={createDeviceCode}>Generate device linking code</button>
      {#if issuedCode}
        <label>Single-use linking code (expires in 10 minutes) <input readonly value={issuedCode} /></label>
      {/if}
    </section>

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
      <h2>Musical voice groups</h2>
      <p>Choose the voice groups available in MIDI track labels and My singing voice.</p>
      <fieldset class="voice-groups">
        <legend>Visible voice groups</legend>
        {#each builtInVoiceGroups as voice (voice.id)}
          <button type="button" aria-pressed={voiceConfig.enabled.includes(voice.id)}
            onclick={() => toggleVoiceGroup(voice.id)}>{voice.label}</button>
        {/each}
        {#each voiceConfig.custom as voice (voice.id)}
          <button type="button" aria-pressed={voiceConfig.enabled.includes(voice.id)}
            onclick={() => toggleVoiceGroup(voice.id)}>{voice.label}</button>
        {/each}
      </fieldset>
      <button type="button" disabled={busy} onclick={() => saveVoiceConfig(voiceConfig)}>Save voice groups</button>
      {#if voiceConfig.custom.length}
        <ul>
          {#each voiceConfig.custom as voice (voice.id)}
            <li><span>{voice.label} <small>{voice.abbreviation}</small></span>
              <button type="button" disabled={busy} onclick={() => removeCustomVoiceGroup(voice.id)}>Remove</button></li>
          {/each}
        </ul>
      {/if}
      <form class="row" onsubmit={addCustomVoiceGroup}>
        <label>Custom voice name <input bind:value={customVoiceLabel} maxlength="40" required /></label>
        <label>Button abbreviation <input bind:value={customVoiceAbbreviation} maxlength="12" required /></label>
        <button disabled={busy}>Add voice group</button>
      </form>
    </section>

    <section>
      <h2>Score shares</h2>
      <form onsubmit={createShare}>
        <label>Share name <input bind:value={shareName} maxlength="80" required /></label>
        <label>Nextcloud or Google Drive share URL <input type="url" bind:value={shareUrl} required /></label>
        <label>Choirs with access
          <select value="" onchange={(event) => {
            if (event.currentTarget.value) selectedShareGroups = [...selectedShareGroups, event.currentTarget.value];
            event.currentTarget.value = "";
          }}>
            <option value="">{groups.length ? "Add a choir…" : "Create a group first"}</option>
            {#each groups.filter(({ id }) => !selectedShareGroups.includes(id)) as group (group.id)}
              <option value={group.id}>{group.name}</option>
            {/each}
          </select>
        </label>
        {#if selectedShareGroups.length}
          <div class="group-tags">
            {#each groups.filter(({ id }) => selectedShareGroups.includes(id)) as group (group.id)}
              <button type="button" aria-label={"Remove " + group.name} onclick={() => selectedShareGroups = selectedShareGroups.filter((id) => id !== group.id)}>{group.name} ×</button>
            {/each}
          </div>
        {/if}
        <button disabled={busy || !selectedShareGroups.length}>Add share</button>
      </form>
      {#if shares.length}
        <ul class="share-cards" aria-label="Score shares">
          {#each shares as share (share.id)}
            <li class="share-card">
              <div class="share-card-heading">
                <strong title={share.name}>{share.name}</strong>
                <button type="button" class="icon-action" aria-label={"Copy share URL for " + share.name} title="Copy share URL" onclick={() => copyLink(share.url)}><Icon name="copy" /></button>
              </div>
              <small>{share.groups.map((group) => group.name).join(", ") || "No groups assigned"}</small>
              <div class="card-actions">
                <button type="button" onclick={() => editShare(share, "rename")}>Rename</button>
                <button type="button" onclick={() => editShare(share, "access")}>Edit access</button>
              </div>
              <button type="button" class="danger" onclick={() => deleteShare(share)}>Remove</button>
            </li>
          {/each}
        </ul>
      {:else}<p>No group shares configured.</p>{/if}
      <small>To restrict a legacy <code>NEXTCLOUD_SHARE_URL</code> to choirs, add it here and assign it to groups.</small>
    </section>

    <dialog bind:this={shareDialog} use:dismissOnBackdrop aria-labelledby="share-dialog-title">
      {#if editingShare}
        <h2 id="share-dialog-title">{shareEditMode === "rename" ? "Rename share" : "Edit access"}</h2>
        <form onsubmit={saveShareEdit}>
          {#if shareEditMode === "rename"}
            <label>Share name <input bind:value={editedName} maxlength="80" required /></label>
          {:else}
            <p>{editingShare.name}</p>
            <label>Add a choir
              <select value="" onchange={(event) => {
                if (event.currentTarget.value) editedGroups = [...editedGroups, event.currentTarget.value];
                event.currentTarget.value = "";
              }}>
                <option value="">Select a choir…</option>
                {#each groups.filter(({ id }) => !editedGroups.includes(id)) as group (group.id)}
                  <option value={group.id}>{group.name}</option>
                {/each}
              </select>
            </label>
            <div class="group-tags">
              {#each groups.filter(({ id }) => editedGroups.includes(id)) as group (group.id)}
                <button type="button" aria-label={"Remove " + group.name} onclick={() => editedGroups = editedGroups.filter((id) => id !== group.id)}>{group.name} ×</button>
              {/each}
            </div>
          {/if}
          <div class="card-actions">
            <button type="button" onclick={() => shareDialog.close()}>Cancel</button>
            <button type="submit" disabled={busy || (shareEditMode === "access" && !editedGroups.length)}>Save</button>
          </div>
          {#if shareEditError}<p role="alert">{shareEditError}</p>{/if}
        </form>
      {/if}
    </dialog>

    <section>
      <h2>Create invitation</h2>
      <form onsubmit={createInvitation}>
        <label>Invitation name <input bind:value={inviteName} maxlength="80" required /></label>
        <label>Custom invite code (optional)
          <input bind:value={customToken} maxlength="128" pattern="[A-Za-z0-9_\-]+" autocomplete="off"
            autocapitalize="off" spellcheck="false" placeholder="Generate automatically" aria-describedby="invite-code-help" />
        </label>
        <small id="invite-code-help">Use letters, numbers, hyphens, or underscores.</small>
        <fieldset>
          <legend>Choirs this invitation can access</legend>
          {#each groups as group (group.id)}
            <button type="button" aria-pressed={selectedGroups.includes(group.id)} onclick={() => {
              selectedGroups = selectedGroups.includes(group.id) ? selectedGroups.filter((id) => id !== group.id) : [...selectedGroups, group.id];
            }}>{group.name}</button>
          {/each}
          {#if !groups.length}<p>Create a group first.</p>{/if}
        </fieldset>
        <fieldset>
          <legend>Invitation theme</legend>
          {#each themes as theme (theme.name)}
            <button class="theme-choice" type="button" aria-pressed={accent === theme.accent && secondaryAccent === theme.secondaryAccent}
              onclick={() => { accent = theme.accent; secondaryAccent = theme.secondaryAccent; themeSelection += 1; }}>
              <span class="swatch" aria-hidden="true" style:--primary={theme.accent} style:--secondary-color={theme.secondaryAccent}></span>{theme.name}
            </button>
          {/each}
          {#key themeSelection}
            <AccentColor label="Primary color" value={accent} bind:invalid={primaryInvalid} onColor={(color) => accent = color} />
            <AccentColor label="Secondary color" value={secondaryAccent} bind:invalid={secondaryInvalid} onColor={(color) => secondaryAccent = color} />
          {/key}
          <label>Theme name <input bind:value={themeName} maxlength="80" /></label>
          <button type="button" disabled={busy || invalidColors || !themeName.trim()} onclick={saveTheme}>Save theme</button>
          {#if invalidColors}<small role="status">Enter six hex digits, with or without #.</small>{/if}
        </fieldset>
        <div class="row">
          <label>Access duration in days <input type="number" min="1" max="3650" placeholder="Indefinite" bind:value={sessionDays} /></label>
          <label>Link expires
            <select bind:value={expiresIn}>
              <option value="day">In 1 day</option>
              <option value="week">In 7 days</option>
              <option value="month">In 30 days</option>
              <option value="never">Never</option>
            </select>
          </label>
        </div>
        <button disabled={busy || invalidColors || !groups.length}>Create reusable invite link</button>
      </form>
      {#if generatedUrl}
        <p class="generated"><a href={generatedUrl}>{generatedUrl}</a> <button type="button" onclick={() => copyLink(generatedUrl)}>Copy invitation link</button></p>
      {/if}
    </section>

    <section>
      <h2>Invitations</h2>
      {#if invitations.length}
        <ul>
          {#each invitations as invitation (invitation.id)}
            {@const inactive = invitation.revokedAt !== null || (invitation.expiresAt !== null && invitation.expiresAt <= Date.now())}
            <li class="invitation-row">
              <span class="swatch" title="Invitation theme" aria-hidden="true" style:--primary={invitation.accent} style:--secondary-color={invitation.secondaryAccent}></span>
              <span class="invitation-info"><strong>{invitation.name}</strong><small>{invitation.groups.map((group) => group.name).join(", ")} · {expiryLabel(invitation)} · {invitation.uses} recorded {invitation.uses === 1 ? "use" : "uses"} · {invitation.sessionDays === null ? "Indefinite access" : invitation.sessionDays + " days per use"}</small></span>
              {#if !inactive}
                <label>Future access days <input type="number" min="1" max="3650" placeholder="Indefinite"
                  value={invitation.sessionDays ?? ""} onchange={(event) => changeInvitationDuration(invitation, event.currentTarget)} /></label>
              {/if}
              <div class="card-actions">
                <button type="button" class="icon-action" title="Copy invitation link" aria-label={"Copy invitation link for " + invitation.name} onclick={() => copyInvitation(invitation)}><Icon name="copy" /></button>
                {#if inactive}
                  <button type="button" class="icon-action" title="Reactivate link" aria-label={"Reactivate link for " + invitation.name} onclick={() => reactivateInvitation(invitation)}><Icon name="restore" /></button>
                {:else}
                  <button type="button" class="icon-action" title="Disable link" aria-label={"Disable link for " + invitation.name} onclick={() => revokeInvitation(invitation)}><Icon name="disable" /></button>
                {/if}
                {#if !invitation.accessRevokedAt}<button type="button" class="icon-action danger" title="Revoke access" aria-label={"Revoke access for " + invitation.name} onclick={() => revokeInvitation(invitation, true)}><Icon name="revoke" /></button>{/if}
              </div>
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
  input:not([type="color"]), select {
    min-height: 2.5rem; border: 1px solid #cbb99f; border-radius: .45rem; padding: .5rem; background: white; color: inherit;
  }
  input[type="password"] { width: 100%; }
  fieldset :global(.accent-color input[type="color"]) { width: 3rem; height: 2.5rem; }
  button { min-height: 2.5rem; padding: .45rem .75rem; border: 1px solid #b19d82; border-radius: .45rem; background: white; color: inherit; cursor: pointer; }
  button[aria-pressed="true"] { background: #62428f; border-color: #62428f; color: white; }
  button:disabled { opacity: .6; cursor: default; }
  fieldset { display: flex; flex-wrap: wrap; gap: .8rem 1.2rem; border: 1px solid #cbb99f; border-radius: .45rem; }
  summary { cursor: pointer; font-weight: 600; }
  .share-cards { display: flex; gap: .75rem; min-width: 0; overflow-x: auto; padding: .15rem .15rem .65rem; }
  .share-card { display: grid; flex: 0 0 min(20rem, 100%); box-sizing: border-box; height: 14rem; min-width: 0;
    grid-template-rows: 2rem minmax(0, 1fr) auto auto; align-items: start; gap: .45rem; padding: .8rem;
    border: 1px solid #cbb99f; border-radius: .55rem; background: #fffdf8; }
  .share-card small { overflow: auto; }
  .share-card-heading { display: flex; align-items: center; gap: .5rem; min-width: 0; justify-content: space-between; }
  .share-card-heading strong { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .card-actions, .group-tags { display: flex; gap: .4rem; flex-wrap: wrap; }
  .share-card > .danger { justify-self: start; }
  .danger { background: #fff3f1; color: #962e2b; border-color: #bf7771; }
  .icon-action { display: inline-grid; place-items: center; width: 2rem; min-height: 2rem; padding: .2rem; flex: none; }
  .swatch { display: inline-block; flex: 0 0 auto; width: 1.65rem; height: 1.1rem; border-radius: .3rem;
    border: 1px solid #69584d; background: linear-gradient(110deg, var(--primary) 55%, var(--secondary-color) 56%); }
  .theme-choice { display: inline-flex; gap: .4rem; align-items: center; align-self: center; }
  .invitation-row { justify-content: flex-start; flex-wrap: wrap; gap: .45rem .7rem; }
  .invitation-info { flex: 1 1 10rem; min-width: 0; overflow-wrap: anywhere; }
  .invitation-row input[type="number"] { width: 8rem; }
  dialog { width: min(25rem, calc(100vw - 2rem)); max-height: 85dvh; padding: 1rem; border: 1px solid #cbb99f;
    border-radius: .75rem; background: #fff8eb; color: #36281e; }
  dialog h2 { margin-bottom: .85rem; }
  dialog::backdrop { background: #0008; }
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
