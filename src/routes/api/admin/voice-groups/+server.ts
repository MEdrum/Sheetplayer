import { json, type RequestHandler } from "@sveltejs/kit";
import { accessStore } from "$lib/server/access-instance";
import { readAdminBody, requireAdmin } from "$lib/server/admin";
import { parseVoiceGroupConfig, voiceGroupOptions } from "$lib/voice-groups";

export const GET: RequestHandler = ({ cookies, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  requireAdmin(cookies);
  return json({ config: accessStore().getVoiceGroupConfig() });
};

export const PUT: RequestHandler = async ({ cookies, request, url, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  requireAdmin(cookies);
  const { config } = await readAdminBody(request, url);
  const saved = accessStore().saveVoiceGroupConfig(config);
  return json({ config: saved, voiceGroups: voiceGroupOptions(saved) });
};
