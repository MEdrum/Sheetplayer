import { readFile } from "node:fs/promises";
import { error, type RequestHandler } from "@sveltejs/kit";
import { getCatalogSnapshot, refreshCatalog } from "$lib/server/catalog-state";
import { accessibleScore } from "$lib/server/score-access";

export const GET: RequestHandler = async ({ params, locals, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  if (!getCatalogSnapshot().refreshedAt) await refreshCatalog();
  const score = accessibleScore(locals.sessionId, params.id ?? "");
  if (!score || score.format !== "midi" || !score.localPath) throw error(404, "MIDI file not found.");
  let contents: Buffer;
  try {
    contents = await readFile(score.localPath);
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") throw error(404, "MIDI file not found.");
    throw cause;
  }
  const safeName = score.name.replace(/["\\\r\n]/g, "_");
  return new Response(Uint8Array.from(contents), {
    headers: {
      "content-type": "audio/midi",
      "cache-control": "private, no-store",
      "content-length": String(contents.length),
      "content-disposition": `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(score.name)}`
    }
  });
};
