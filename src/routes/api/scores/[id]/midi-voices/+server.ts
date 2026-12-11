import { error, json, type RequestHandler } from "@sveltejs/kit";
import { parseMidiTrackAssignment, type MidiTrackAssignments } from "$lib/midi-track-assignment";
import { accessStore } from "$lib/server/access-instance";
import { adminStatus, readAdminBody, requireAdmin } from "$lib/server/admin";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import { accessibleScore } from "$lib/server/score-access";

async function requireMidiScore(sessionId: string, id: string) {
  if (!getCatalogSnapshot().refreshedAt) await refreshCatalog();
  if (accessibleScore(sessionId, id)?.format !== "midi") throw error(404, "MIDI score not found.");
}

const headers = { "cache-control": "private, no-store" };

export const GET: RequestHandler = async ({ params, locals, cookies }) => {
  const id = params.id ?? "";
  await requireMidiScore(locals.sessionId, id);
  return json({ shared: accessStore().getMidiVoices(id), canPublish: adminStatus(cookies).authenticated }, { headers });
};

export const PUT: RequestHandler = async ({ params, locals, cookies, request, url }) => {
  requireAdmin(cookies);
  const { trackNames, assignments } = await readAdminBody(request, url);
  if (!Array.isArray(trackNames) || !trackNames.length || trackNames.length > 256 ||
      !trackNames.every((name) => typeof name === "string" && name.length <= 512) ||
      !assignments || typeof assignments !== "object" || Array.isArray(assignments)) {
    throw error(400, "Invalid MIDI track assignments.");
  }
  const parsed: MidiTrackAssignments = {};
  for (const [index, voice] of Object.entries(assignments)) {
    const assignment = parseMidiTrackAssignment(voice);
    if (!/^(?:0|[1-9]\d*)$/.test(index) || Number(index) >= trackNames.length || !assignment) {
      throw error(400, "Invalid MIDI track or voice.");
    }
    parsed[Number(index)] = assignment;
  }
  const id = params.id ?? "";
  await requireMidiScore(locals.sessionId, id);
  requireAdmin(cookies);
  accessStore().saveMidiVoices(id, trackNames, parsed);
  return json({ saved: true }, { headers });
};
