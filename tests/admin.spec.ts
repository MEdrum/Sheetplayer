import { expect, test } from "@playwright/test";

test("copies admin links, reactivates invitations and edits share cards and themes", async ({ page }) => {
  test.setTimeout(60_000);
  const groups = [{ id: "a", name: "Choir A" }, { id: "b", name: "Choir B" }];
  const share = { id: "share", name: "Repertoire", url: "https://cloud.example/s/abcd", groups: [groups[0]] };
  const invitation = { id: "invite", name: "Rehearsal", groups: [groups[0]], accent: "#32605a",
    secondaryAccent: "#eeaa88", revokedAt: 1 as number | null, expiresAt: null, accessRevokedAt: null, uses: 2, sessionDays: null };
  const themes = [{ name: "Summer", accent: "#32605a", secondaryAccent: "#eeaa88" }];
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async (value: string) => { document.body.dataset.copied = value; }
    } });
  });
  await page.route("**/api/admin/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    switch (path) {
      case "/api/admin/session": return route.fulfill({ json: { authenticated: true, linked: true, passwordRequired: false } });
      case "/api/admin/groups": return route.fulfill({ json: { groups } });
      case "/api/admin/invitations": return route.fulfill({ json: { invitations: [invitation] } });
      case "/api/admin/invitations/invite":
        if (method === "GET") return route.fulfill({ json: { url: "https://sheetplayer.example/invite/copied" } });
        invitation.revokedAt = null;
        return route.fulfill({ json: { updated: true } });
      case "/api/admin/shares": return route.fulfill({ json: { shares: [share] } });
      case "/api/admin/shares/share": {
        const change = route.request().postDataJSON();
        if (change.name) share.name = change.name;
        if (change.groupIds) share.groups = groups.filter(({ id }) => change.groupIds.includes(id));
        return route.fulfill({ json: { updated: true } });
      }
      case "/api/admin/voice-groups": return route.fulfill({ json: { config: { enabled: [], custom: [] } } });
      case "/api/admin/cache": return route.fulfill({ json: { bytes: 42, olderBytes: 0, count: 1, sizeLimit: null,
        largest: [{ name: "Warmup.mxl", kind: "score", size: 42 }] } });
      case "/api/admin/invitation-themes":
        if (method === "POST") themes.push(route.request().postDataJSON());
        return route.fulfill({ json: { themes } });
      default: return route.fulfill({ status: 404, json: {} });
    }
  });
  await page.goto("/admin");
  await expect(page.getByText("Warmup.mxl", { exact: false })).toBeHidden();
  await page.getByText("Largest cached files", { exact: true }).click();
  await expect(page.getByText("Warmup.mxl", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Copy share URL for Repertoire" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-copied", share.url);
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  const edit = page.getByRole("dialog");
  await edit.getByLabel("Share name").fill("Winter repertoire");
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Winter repertoire", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Edit access" }).click();
  await edit.getByLabel("Add a choir").selectOption("b");
  await edit.getByRole("button", { name: "Remove Choir A", exact: true }).click();
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("list", { name: "Score shares" })).toContainText("Choir B");
  await page.getByRole("button", { name: "Copy invitation link for Rehearsal" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-copied", /invite\/copied$/);
  await page.getByRole("button", { name: "Reactivate link for Rehearsal" }).click();
  await expect(page.getByRole("button", { name: "Disable link for Rehearsal" })).toBeVisible();
  await page.getByRole("button", { name: "Summer", exact: true }).click();
  const primaryHex = page.getByLabel("Primary color hex");
  await expect(primaryHex).toHaveValue("#32605a");
  await page.getByLabel("Theme name").fill("Winter");
  await primaryHex.fill("invalid");
  await expect(page.getByRole("button", { name: "Save theme" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Create reusable invite link" })).toBeDisabled();
  await page.getByRole("button", { name: "Summer", exact: true }).click();
  await expect(primaryHex).toHaveValue("#32605a");
  await primaryHex.fill("123AbC");
  await expect(page.getByLabel("Primary color picker")).toHaveValue("#123abc");
  await page.getByLabel("Secondary color hex").fill("#789def");
  await page.getByRole("button", { name: "Save theme" }).click();
  await expect(page.getByRole("button", { name: "Winter", exact: true })).toBeVisible();
  expect(themes.at(-1)).toEqual({ name: "Winter", accent: "#123abc", secondaryAccent: "#789def" });
});
