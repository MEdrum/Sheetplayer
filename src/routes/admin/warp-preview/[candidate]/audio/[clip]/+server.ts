import { requireAdmin } from "$lib/server/admin";
import { readWarpPreviewAudio } from "$lib/server/warp-preview";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ cookies, params }) => {
  requireAdmin(cookies);
  const bytes = await readWarpPreviewAudio(params.candidate, params.clip);
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "audio/mp4",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff"
    }
  });
};
