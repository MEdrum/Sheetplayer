import type { Actions, PageServerLoad } from "./$types";
import { invitationTokenFromInput, redeemInvitation } from "$lib/server/redeem-invitation";
import { settingsStore } from "$lib/server/settings-instance";
import { accessStore } from "$lib/server/access-instance";
import { voiceGroupOptions } from "$lib/voice-groups";
import { adminStatus } from "$lib/server/admin";

export const load: PageServerLoad = async ({ locals, cookies, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  let invitationTheme: { accent: string; secondaryAccent: string } | null = null;
  let invitationError = false;
  const inviteResult = cookies.get("sheetplayer_invite_result");
  if (inviteResult) {
    cookies.delete("sheetplayer_invite_result", { path: "/" });
    try {
      const parsed: unknown = JSON.parse(inviteResult);
      if (parsed && typeof parsed === "object" && "accent" in parsed && "secondaryAccent" in parsed &&
          typeof parsed.accent === "string" && /^#[\da-f]{6}$/i.test(parsed.accent) &&
          typeof parsed.secondaryAccent === "string" && /^#[\da-f]{6}$/i.test(parsed.secondaryAccent)) {
        invitationTheme = { accent: parsed.accent, secondaryAccent: parsed.secondaryAccent };
      } else {
        invitationError = true;
      }
    } catch {
      invitationError = true;
    }
  }
  return {
    hasChoirAccess: accessStore().groupsForProfile(settingsStore().profile(locals.sessionId)).length > 0,
    initialSettings: await settingsStore().get(locals.sessionId),
    invitationTheme,
    invitationError,
    canAdmin: adminStatus(cookies).authenticated,
    voiceGroups: voiceGroupOptions(accessStore().getVoiceGroupConfig())
  };
};

export const actions: Actions = {
  invite: async (event) => {
    event.setHeaders({ "cache-control": "no-store" });
    const input = (await event.request.formData()).get("code");
    redeemInvitation(event, typeof input === "string" ? invitationTokenFromInput(input) : "");
  }
};
