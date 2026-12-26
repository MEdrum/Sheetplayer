import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AccessStore } from "../src/lib/server/access-store";
import { SettingsSync } from "../src/lib/server/settings-sync";

const stores: { directory: string; access: AccessStore; settings: SettingsSync }[] = [];

function open() {
  const directory = mkdtempSync(join(tmpdir(), "sheetplayer-access-"));
  const access = new AccessStore(directory);
  const settings = new SettingsSync(directory);
  stores.push({ directory, access, settings });
  return { access, settings, directory };
}

afterEach(() => {
  for (const { directory, access, settings } of stores.splice(0)) {
    access.close();
    settings.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("shared score timing", () => {
  it("uses the shared score advance when saving an estimate and preserves a manual recording offset", () => {
    const { access } = open();
    const recording = "/api/scores/song/audio/file-alto";
    access.saveSharedTiming("song", "", 40);
    expect(access.saveSharedTiming("song", recording, 125, true)).toBe(85);
    expect(access.saveSharedTiming("song", recording, 110, true)).toBe(85);
    access.saveSharedTiming("song", recording, 0);
    expect(access.saveSharedTiming("song", recording, 200, true)).toBe(0);
    expect(access.sharedTiming("song")).toEqual(expect.arrayContaining([
      { recording: "", advance: 40 },
      { recording, advance: 0 }
    ]));
    expect(access.sharedTiming("another-song")).toEqual([]);
  });

  it("discards timing when the associated recording is deleted", () => {
    const { access } = open();
    const recording = "/api/scores/song/recordings?audio=take";
    access.savePersonalAudio("singer", "song", 1, { id: "take", name: "Alto.wav", mime: "audio/wav", shared: true });
    expect(access.saveSharedTiming("song", recording, 10250, true)).toBe(10000);
    expect(access.removePersonalAudio("other-singer", "song", "take")).toBe(false);
    expect(access.sharedTiming("song")).toEqual([{ recording, advance: 10000 }]);
    expect(access.removePersonalAudio("singer", "song", "take")).toBe(true);
    expect(access.sharedTiming("song")).toEqual([]);
  });
});

describe("group invitations", () => {
  it("recovers custom codes after restart and rejects duplicates", () => {
    const { access, directory } = open();
    const choir = access.createGroup("Choir");
    const input = {
      name: "Rehearsal", groupIds: [choir.id], accent: "#111111", secondaryAccent: "#eeeeee",
      expiresAt: null, customToken: "Choir-Rehearsal"
    };
    const { invitation, token } = access.createInvitation(input);
    expect(token).toBe(input.customToken);
    expect(() => access.createInvitation(input)).toThrow("That invite code is already in use.");
    const reopened = new AccessStore(directory);
    try {
      expect(reopened.invitationLink(invitation.id)).toEqual({ exists: true, token });
      expect(reopened.acceptInvitation("visitor", token)).not.toBeNull();
      expect(reopened.groupsForProfile("visitor")).toEqual([choir]);
      const replacement = reopened.replaceInvitationLink(invitation.id);
      expect(replacement).not.toBe(token);
      expect(reopened.invitationLink(invitation.id)).toEqual({ exists: true, token: replacement });
      expect(reopened.acceptInvitation("another-visitor", token)).toBeNull();
    } finally { reopened.close(); }
  });

  it("recovers new invite links after restart and reactivates without restoring revoked grants", () => {
    const { access, directory } = open();
    const choir = access.createGroup("Choir");
    const { invitation, token } = access.createInvitation({
      name: "Rehearsal", groupIds: [choir.id], accent: "#111111", secondaryAccent: "#eeeeee", expiresAt: null
    });
    expect(access.acceptInvitation("former-member", token)).not.toBeNull();
    expect(access.revokeInvitationAccess(invitation.id)).toBe(true);
    const reopened = new AccessStore(directory);
    try {
      expect(reopened.invitationLink(invitation.id)).toEqual({ exists: true, token });
      expect(reopened.reactivateInvitation(invitation.id)).toBe(true);
      expect(reopened.groupsForProfile("former-member")).toEqual([]);
      expect(reopened.acceptInvitation("new-member", token)).not.toBeNull();
      expect(reopened.groupsForProfile("new-member")).toEqual([choir]);
    } finally { reopened.close(); }
  });

  it("saves invitation themes and renames a share without changing its URL or groups", () => {
    const { access } = open();
    const choir = access.createGroup("Choir");
    const share = access.createShare("Before", "https://cloud.example/s/token", [choir.id]);
    expect(access.renameShare(share.id, "After")).toBe(true);
    expect(access.listShares()).toEqual([{ ...share, name: "After" }]);
    const theme = { name: "Spring", accent: "#116644", secondaryAccent: "#ffeeaa" };
    access.saveInvitationTheme(theme);
    expect(access.invitationThemes()).toEqual([theme]);
  });
  it("persists enabled and custom musical voice groups", () => {
    const { access } = open();
    const saved = access.saveVoiceGroupConfig({
      enabled: ["soprano", "custom-children"],
      custom: [{ id: "custom-children", label: "Children", abbreviation: "Ch." }]
    });
    expect(saved).toEqual(access.getVoiceGroupConfig());
    expect(saved.enabled).toEqual(["soprano", "custom-children"]);
    expect(saved.custom).toEqual([{ id: "custom-children", label: "Children", abbreviation: "Ch." }]);
  });

  it("uses reusable expiring invitations and grants groups to a synced profile", () => {
    const { access, settings } = open();
    const choirA = access.createGroup("Choir A", 100);
    const choirB = access.createGroup("Choir B", 101);
    const invitation = access.createInvitation({
      name: "Spring choir", groupIds: [choirA.id], accent: "#123456",
      secondaryAccent: "#abcdef", expiresAt: 200
    }, 110);
    expect(access.acceptInvitation(settings.profile("browser-a"), invitation.token, 199)).toEqual({
      accent: "#123456", secondaryAccent: "#abcdef"
    });
    const pair = settings.issue("browser-a", 120);
    return pair.then(async ({ code }) => {
      await settings.redeem("browser-b", code, 121);
      expect(access.groupsForProfile(settings.profile("browser-b"))).toEqual([choirA]);
      expect(access.acceptInvitation(settings.profile("browser-b"), invitation.token, 199)).toEqual({
        accent: "#123456", secondaryAccent: "#abcdef"
      });
      expect(access.groupsForProfile(settings.profile("browser-b"))).toEqual([choirA]);
      expect(access.acceptInvitation(settings.profile("browser-c"), invitation.token, 200)).toBeNull();
      expect(access.groupsForProfile(settings.profile("browser-c"))).toEqual([]);
      expect(choirB.name).toBe("Choir B");
    });
  });

  it("lets a profile accumulate groups from different reusable links and revokes links", () => {
    const { access, settings } = open();
    const first = access.createGroup("First");
    const second = access.createGroup("Second");
    const profile = settings.profile("shared-browser");
    const make = (groupId: string) => access.createInvitation({
      name: "Members", groupIds: [groupId], accent: "#000000", secondaryAccent: "#ffffff", expiresAt: null
    });
    const inviteA = make(first.id);
    const inviteB = make(second.id);
    expect(access.acceptInvitation(profile, inviteA.token)).not.toBeNull();
    expect(access.acceptInvitation(profile, inviteB.token)).not.toBeNull();
    expect(access.groupsForProfile(profile).map(({ id }) => id)).toEqual([first.id, second.id]);
    expect(access.revokeInvitation(inviteA.invitation.id)).toBe(true);
    expect(access.acceptInvitation(profile, inviteA.token)).toBeNull();
    expect(access.groupsForProfile(profile)).toHaveLength(2);
  });

  it("allows multiple shares per group and multiple groups per share", () => {
    const { access } = open();
    const choirA = access.createGroup("Choir A");
    const choirB = access.createGroup("Choir B");
    const share = access.createShare("Shared repertoire", "https://cloud.example/s/token", [choirA.id, choirB.id]);
    expect(access.listShares()).toMatchObject([{ id: share.id, groups: [choirA, choirB] }]);
    expect(access.createShare("Choir A archive", "https://cloud.example/s/other", [choirA.id]).groups).toEqual([choirA]);
    expect(access.updateShareGroups(share.id, [choirA.id])).toBe(true);
    expect(access.listShares().find(({ id }) => id === share.id)?.groups).toEqual([choirA]);
    expect(access.deleteGroup(choirA.id)).toBe(true);
    expect(access.listShares().find(({ id }) => id === share.id)?.groups).toEqual([]);
  });

  it("keeps ungrouped uploads private and shares grouped uploads only with members", () => {
    const { access, settings } = open();
    const choir = access.createGroup("Choir");
    const invitation = access.createInvitation({
      name: "Choir invite", groupIds: [choir.id], accent: "#000000", secondaryAccent: "#ffffff", expiresAt: null
    });
    const owner = settings.profile("owner");
    const member = settings.profile("member");
    expect(access.acceptInvitation(member, invitation.token)).not.toBeNull();
    const privateUpload: import("../src/lib/server/access-store").UploadRecord = {
      id: "private-file", profile: owner, name: "private.mxml", format: "musicxml",
      extension: ".mxml", size: 12, createdAt: 1, groupIds: []
    };
    const groupUpload = {
      ...privateUpload, id: "group-file", name: "shared.mscz", format: "mscz" as const, extension: ".mscz",
      groupIds: [choir.id]
    };
    access.createUploads([privateUpload, groupUpload]);
    expect(access.listUploadsForProfile(owner).map(({ id }) => id)).toEqual(["private-file"]);
    expect(access.listUploadsForProfile(member).map(({ id }) => id)).toEqual(["group-file"]);
    expect(access.getUploadForProfile(owner, "group-file")).toBeNull();
    expect(access.getUploadForProfile(member, "private-file")).toBeNull();
  });

  it("hashes and expires administrator sessions and never stores invitation secrets", () => {
    const { access } = open();
    access.updateAdminPassword("correct", 0);
    expect(access.createAdminSession("wrong", 0)).toBeNull();
    const adminSession = access.createAdminSession("correct", 0)!;
    expect(access.isAdminSession(adminSession, 1)).toBe(true);
    expect(access.isAdminSession(adminSession, 8 * 60 * 60 * 1000)).toBe(false);
    const group = access.createGroup("Choir");
    const created = access.createInvitation({
      name: "Invite", groupIds: [group.id], accent: "#123456", secondaryAccent: "#654321", expiresAt: null
    });
    expect(access.listInvitations()).toMatchObject([{ id: created.invitation.id, groups: [group] }]);
  });

  it("claims the first admin device once and redeems each device code once before expiry", () => {
    const { access } = open();
    const first = access.bootstrapAdminDevice()!;
    expect(access.isAdminDevice(first)).toBe(true);
    expect(access.bootstrapAdminDevice()).toBeNull();
    const code = access.issueAdminDeviceLink(0);
    const second = access.redeemAdminDeviceLink(code, 1)!;
    expect(access.isAdminDevice(second)).toBe(true);
    expect(access.redeemAdminDeviceLink(code, 2)).toBeNull();
    expect(access.redeemAdminDeviceLink(access.issueAdminDeviceLink(0), 600_000)).toBeNull();
  });

  it("preserves linked devices when password changes invalidate sessions and pending codes", () => {
    const { access } = open();
    const device = access.bootstrapAdminDevice()!;
    const firstSession = access.updateAdminPassword("first")!;
    expect(access.adminPasswordRequired()).toBe(true);
    const code = access.issueAdminDeviceLink();
    const secondSession = access.updateAdminPassword("second")!;
    expect(access.isAdminSession(firstSession)).toBe(false);
    expect(access.createAdminSession("first")).toBeNull();
    expect(access.redeemAdminDeviceLink(code)).toBeNull();
    expect(access.isAdminSession(secondSession)).toBe(true);
    access.updateAdminPassword("");
    expect(access.adminPasswordRequired()).toBe(false);
    expect(access.isAdminSession(secondSession)).toBe(false);
    expect(access.isAdminDevice(device)).toBe(true);
    expect(access.bootstrapAdminDevice()).toBeNull();
  });
});

it("shares multiple concerts and scores only with current choir members", () => {
  const { access } = open();
  const choir = access.createGroup("Concert choir");
  const invite = access.createInvitation({
    name: "Concert invite", groupIds: [choir.id], accent: "#000000", secondaryAccent: "#ffffff", expiresAt: null
  });
  access.acceptInvitation("alice", invite.token);
  access.acceptInvitation("bob", invite.token);
  expect(access.createConcert("outsider", choir.id, "Winter", "")).toBe(false);
  expect(access.createConcert("alice", choir.id, "Winter", "2026-12-20")).toBeTruthy();
  expect(access.createConcert("bob", choir.id, "Spring", "2027-04-04")).toBeTruthy();
  const [winter, spring] = access.concertsForProfile("alice");
  access.updateConcertScore("alice", winter.id, "score-a", false);
  access.updateConcertScore("bob", winter.id, "score-b", false);
  access.updateConcertScore("bob", spring.id, "score-a", false);
  access.updateConcertScore("outsider", winter.id, "score-b", true);
  expect(access.concertsForProfile("bob").map(({ scoreIds }) => scoreIds)).toEqual([["score-a", "score-b"], ["score-a"]]);
  access.leaveGroup("alice", choir.id);
  expect(access.groupsForProfile("alice")).toEqual([]);
  expect(access.concertsForProfile("alice")).toEqual([]);
  expect(access.concertsForProfile("bob")).toHaveLength(2);
  expect(access.editConcert("alice", winter.id, "Changed", "", "")).toBe(false);
  expect(access.editConcert("bob", winter.id, "Winter tour", "2026-12-21", "18:30")).toBe(true);
  const copy = access.createConcert("bob", choir.id, "Encore", "2026-12-22", "19:00", winter.id);
  expect(access.concertsForProfile("bob")).toMatchObject([
    { name: "Winter tour", time: "18:30" },
    { id: copy, time: "19:00", scoreIds: ["score-a", "score-b"] },
    { id: spring.id }
  ]);

  const secondChoir = access.createGroup("Second choir");
  const secondInvite = access.createInvitation({
    name: "Second invite", groupIds: [secondChoir.id], accent: "#000000", secondaryAccent: "#ffffff", expiresAt: null
  });
  access.acceptInvitation("bob", secondInvite.token);
  access.acceptInvitation("carol", secondInvite.token);
  expect(access.editConcert("bob", winter.id, "Joint concert", "2026-12-21", "18:30",
    ["score-c"], ["score-b"], [secondChoir.id])).toBe(true);
  expect(access.concertsForProfile("carol")).toMatchObject([
    { id: winter.id, groupIds: [choir.id, secondChoir.id], scoreIds: ["score-a", "score-c"] }
  ]);
  access.updateChoirVisibility("outsider", [secondChoir.id], "score-c", "", false);
  expect(access.choirVisibility("carol")).toEqual([]);
  access.updateChoirVisibility("bob", [secondChoir.id], "score-c", "", false);
  expect(access.choirVisibility("carol")).toMatchObject([{ groupId: secondChoir.id, scoreId: "score-c", enabled: 0 }]);
  expect(access.choirVisibility("outsider")).toEqual([]);
});

it("keeps recordings isolated by profile and replaces only the selected part", () => {
  const { access } = open();
  const first = { id: "first", name: "Alto.wav", mime: "audio/wav" };
  const second = { id: "second", name: "Tenor.wav", mime: "audio/wav" };
  expect(access.savePersonalAudio("alice", "score", 1, first)).toBeUndefined();
  expect(access.savePersonalAudio("alice", "score", 2, second)).toBeUndefined();
  expect(access.personalAudio("bob", "score")).toEqual([]);
  expect(access.savePersonalAudio("alice", "score", 1, { ...first, id: "updated" })).toBe("first");
  expect(access.personalAudio("alice", "score")).toEqual([{ part: 1, ...first, id: "updated" }, { part: 2, ...second }]);
});

it("exposes only the owner's private recordings and explicitly shared score recordings", () => {
  const { access } = open();
  access.savePersonalAudio("alice", "score", 1, { id: "private", name: "Alto.wav", mime: "audio/wav" });
  access.savePersonalAudio("alice", "score", 2, { id: "shared", name: "Tenor.wav", mime: "audio/wav", shared: true });
  expect(access.accessibleAudio("bob", "score").map(({ id, owned }) => [id, owned])).toEqual([["shared", 0]]);
  expect(access.accessibleAudio("alice", "score").map(({ id }) => id)).toEqual(["private", "shared"]);
  expect(access.accessibleAudio("bob", "other")).toEqual([]);
});

it("retains multiple uploads for one voice and restricts removal to the uploader", () => {
  const { access } = open();
  access.savePersonalAudio("alice", "score", 1, { id: "first", name: "Alto.wav", mime: "audio/wav" }, true);
  access.savePersonalAudio("alice", "score", 1, { id: "second", name: "Alto alternate.wav", mime: "audio/wav", shared: true }, true);
  expect(access.personalAudio("alice", "score")).toHaveLength(2);
  expect(access.removePersonalAudio("bob", "score", "second")).toBe(false);
  expect(access.removePersonalAudio("alice", "score", "second")).toBe(true);
  expect(access.accessibleAudio("bob", "score")).toEqual([]);
});

it("imports PDF page starts only once and keeps edits scoped to the companion PDF", () => {
  const { access } = open();
  expect(access.pdfBoundaries("song", "pdf")).toBeNull();
  expect(access.updatePdfBoundaries("song", "pdf", { initial: { 1: 1, 2: 12 } })).toEqual({ 1: 1, 2: 12 });
  expect(access.updatePdfBoundaries("song", "pdf", { page: 3, measure: 12 })).toEqual({ 1: 1, 3: 12 });
  access.updatePdfBoundaries("song", "pdf", { page: 3, measure: null });
  access.updatePdfBoundaries("song", "pdf", { page: 1, measure: null });
  expect(access.updatePdfBoundaries("song", "pdf", { initial: { 1: 2 } })).toEqual({});
  expect(access.pdfBoundaries("song", "replacement")).toBeNull();
  expect(access.pdfBoundaries("other-song", "pdf")).toBeNull();
});

it("counts reusable invite redemptions, expires grants and revokes only the affected link", async () => {
  const { access, settings } = open();
  const choir = access.createGroup("Access");
  const browser = "same-browser";
  await settings.update(browser, { tempo: 75 });
  const profile = settings.profile(browser);
  const input = {
    name: "Invite", groupIds: [choir.id], accent: "#000000", secondaryAccent: "#ffffff", expiresAt: null
  };
  const expiring = access.createInvitation({ ...input, sessionDays: 1 });
  access.savePersonalAudio(profile, "piece", 0, { id: "take", name: "Mine.wav", mime: "audio/wav", shared: false });
  expect(access.acceptInvitation(profile, expiring.token, Date.now() - 172800000)).not.toBeNull();
  expect(access.groupsForProfile(profile)).toEqual([]);
  expect(access.acceptInvitation(profile, expiring.token)).not.toBeNull();
  const other = access.createInvitation(input);
  access.acceptInvitation(profile, other.token);
  access.acceptInvitation("other-profile", expiring.token);
  expect(access.listInvitations()).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: expiring.invitation.id, uses: 3, sessionDays: 1 })
  ]));
  expect(access.revokeInvitationAccess(expiring.invitation.id)).toBe(true);
  expect(access.groupsForProfile("other-profile")).toEqual([]);
  expect(access.acceptInvitation("new-profile", expiring.token)).toBeNull();
  expect(access.groupsForProfile(profile)).toEqual([choir]);
  expect(access.revokeInvitationAccess(other.invitation.id)).toBe(true);
  expect(access.groupsForProfile(profile)).toEqual([]);
  const replacement = access.createInvitation(input);
  access.acceptInvitation(settings.profile(browser), replacement.token);
  expect(access.groupsForProfile(profile)).toEqual([choir]);
  expect(access.accessibleAudio(profile, "piece").map(({ id }) => id)).toEqual(["take"]);
  expect((await settings.get(browser)).tempo).toBe(75);
});
