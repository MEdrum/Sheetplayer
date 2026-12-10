import type { PageServerLoad } from "./$types";
import { settingsStore } from "$lib/server/settings-instance";

export const load: PageServerLoad = async ({ locals, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  return { initialSettings: await settingsStore().get(locals.sessionId) };
};
