<script lang="ts">
  import { onMount } from "svelte";
  import { builtInVoiceGroups, defaultVoiceGroupConfig, type VoiceGroupConfig, type VoiceGroupId } from "$lib/voice-groups";

  type Group = { id: string; name: string };
  type Share = { id: string; name: string; url: string; groups: Group[] };
  type Invitation = {
    id: string; name: string; groups: Group[]; createdAt: number;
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
  let groups: Group[] = [];
  let shares: Share[] = [];
  let invitations: Invitation[] = [];
  let voiceConfig: VoiceGroupConfig = structuredClone(defaultVoiceGroupConfig);
  let customVoiceLabel = "";
  let customVoiceAbbreviation = "";
  let selectedGroups: string[] = [];
  let selectedShareGroups: string[] = [];
  let shareGroups: Record<string, string[]> = {};
  let shareName = "";
  let shareUrl = "";
  let accent = "#7554a4";
  let secondaryAccent = "#d97755";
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
      const [groupResult, invitationResult, shareResult, voiceResult, cacheResult] = await Promise.all([
        api<{ groups: Group[] }>("/api/admin/groups"),
        api<{ invitations: Invitation[] }>("/api/admin/invitations"),
        api<{ shares: Share[] }>("/api/admin/shares"),
        api<{ config: VoiceGroupConfig }>("/api/admin/voice-groups"),
        api<CacheStats>("/api/admin/cache")
      ]);
      groups = groupResult.groups;
      invitations = invitationResult.invitations;
      shares = shareResult.shares;
      voiceConfig = voiceResult.config;
      cacheStats = cacheResult;
      cacheLimit = cacheResult.sizeLimit === null ? undefined : cacheResult.sizeLimit / mebibyte;
      shareGroups = Object.fromEntries(shares.map((share) => [share.id, share.groups.map((group) => group.id)]));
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

  async function saveShareGroups(share: Share) {
    try {
      await api(`/api/admin/shares/${encodeURIComponent(share.id)}`, "PATCH", { groupIds: shareGroups[share.id] });
      await refresh();
    } catch (error) {
      message = error instanceof Error ? error.message : "Could not update share groups.";
    }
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
    busy = true;
    message = "";
    generatedUrl = "";
    try {
      const result = await api<{ url: string }>("/api/admin/invitations", "POST", {
        name: inviteName, groupIds: selectedGroups, accent, secondaryAccent, expiresIn, sessionDays: sessionDays ?? null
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
    <a href="/">Sheetplayer{#if session?.authenticated}<sup class="brand-revision" aria-label={"Revision " + __SHEETPLAYER_REVISION__}>{__SHEETPLAYER_REVISION__}</sup>{/if}</a>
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
          <h3>Largest cached files</h3>
          <ol>
            {#each cacheStats.largest as file}
              <li>{file.name} · {file.kind} · {displaySize(file.size)}</li>
            {/each}
          </ol>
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
        <fieldset>
          <legend>Choirs that can access this share</legend>
          {#each groups as group (group.id)}
            <button type="button" aria-pressed={selectedShareGroups.includes(group.id)} onclick={() => {
              selectedShareGroups = selectedShareGroups.includes(group.id) ? selectedShareGroups.filter((id) => id !== group.id) : [...selectedShareGroups, group.id];
            }}>{group.name}</button>
          {/each}
          {#if !groups.length}<p>Create a group first.</p>{/if}
        </fieldset>
        <button disabled={busy || !groups.length}>Add share</button>
      </form>
      {#if shares.length}
        <ul>
          {#each shares as share (share.id)}
            <li class="share-row">
              <span><strong>{share.name}</strong><small>{share.groups.map((group) => group.name).join(", ") || "No groups assigned"}</small></span>
              <div class="row share-actions">
                <label class="sr-only" for={`share-groups-${share.id}`}>Groups for {share.name}</label>
                <select id={`share-groups-${share.id}`} multiple size={Math.min(groups.length, 4)} bind:value={shareGroups[share.id]} aria-label={`Groups for ${share.name}`}>
                  {#each groups as group (group.id)}<option value={group.id}>{group.name}</option>{/each}
                </select>
                <button type="button" disabled={!shareGroups[share.id]?.length} onclick={() => saveShareGroups(share)}>Save groups</button>
                <button type="button" onclick={() => deleteShare(share)}>Remove</button>
              </div>
            </li>
          {/each}
        </ul>
      {:else}<p>No group shares configured.</p>{/if}
      <small>To restrict a legacy <code>NEXTCLOUD_SHARE_URL</code> to choirs, add it here and assign it to groups.</small>
    </section>

    <section>
      <h2>Create invitation</h2>
      <form onsubmit={createInvitation}>
        <label>Invitation name <input bind:value={inviteName} maxlength="80" required /></label>
        <fieldset>
          <legend>Choirs this invitation can access</legend>
          {#each groups as group (group.id)}
            <button type="button" aria-pressed={selectedGroups.includes(group.id)} onclick={() => {
              selectedGroups = selectedGroups.includes(group.id) ? selectedGroups.filter((id) => id !== group.id) : [...selectedGroups, group.id];
            }}>{group.name}</button>
          {/each}
          {#if !groups.length}<p>Create a group first.</p>{/if}
        </fieldset>
        <div class="row">
          <label>Primary color <input type="color" bind:value={accent} /></label>
          <label>Secondary color <input type="color" bind:value={secondaryAccent} /></label>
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
              <span><strong>{invitation.name}</strong><small>{invitation.groups.map((group) => group.name).join(", ")} · {expiryLabel(invitation)} · {invitation.uses} recorded {invitation.uses === 1 ? "use" : "uses"} · {invitation.sessionDays === null ? "Indefinite access" : invitation.sessionDays + " days per use"}</small></span>
              {#if !invitation.revokedAt}
                <label>Future access days <input type="number" min="1" max="3650" placeholder="Indefinite"
                  value={invitation.sessionDays ?? ""} onchange={(event) => changeInvitationDuration(invitation, event.currentTarget)} /></label>
                <button type="button" onclick={() => revokeInvitation(invitation)}>Disable link</button>
              {/if}
              {#if !invitation.accessRevokedAt}<button type="button" onclick={() => revokeInvitation(invitation, true)}>Revoke access</button>{/if}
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
  input[type="color"] { width: 3rem; height: 2.5rem; }
  button { min-height: 2.5rem; padding: .45rem .75rem; border: 1px solid #b19d82; border-radius: .45rem; background: white; color: inherit; cursor: pointer; }
  button[aria-pressed="true"] { background: #62428f; border-color: #62428f; color: white; }
  button:disabled { opacity: .6; cursor: default; }
  fieldset { display: flex; flex-wrap: wrap; gap: .8rem 1.2rem; border: 1px solid #cbb99f; border-radius: .45rem; }
  .share-row { align-items: flex-start; }
  .share-actions { justify-content: flex-end; flex-wrap: wrap; }
  .share-actions select { min-width: 10rem; }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; }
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
