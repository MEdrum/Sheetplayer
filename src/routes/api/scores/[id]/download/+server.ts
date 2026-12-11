import { error, type RequestHandler } from "@sveltejs/kit";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import { accessibleScore } from "$lib/server/score-access";
import { downloadSource } from "$lib/server/score-cache";
import { validateUploadBytes } from "$lib/server/upload-validation";

export const GET: RequestHandler = async ({ params, locals, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  if (!getCatalogSnapshot().refreshedAt) await refreshCatalog();
  const score = accessibleScore(locals.sessionId, params.id ?? "");
  if (!score || score.format !== "midi") throw error(404, "MIDI file not found.");
  let contents: Buffer;
  try {
    contents = await downloadSource(score);
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") throw error(404, "MIDI file not found.");
    if (!score.localPath) throw error(502, "Could not download the MIDI file from its share.");
    throw cause;
  }
  if (!score.localPath && validateUploadBytes("midi", contents)) throw error(502, "The share did not return a valid MIDI file.");
  const safeName = score.name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return new Response(Uint8Array.from(contents), {
    headers: {
      "content-type": "audio/midi",
      "cache-control": "private, no-store",
      "content-length": String(contents.length),
      "content-disposition": `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(score.name)}`
    }
  });
};
