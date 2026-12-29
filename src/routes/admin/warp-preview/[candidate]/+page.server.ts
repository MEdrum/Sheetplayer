import { adminStatus } from "$lib/server/admin";
import { readWarpPreviewGuide } from "$lib/server/warp-preview";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ cookies, params, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store", "x-robots-tag": "noindex" });
  if (!adminStatus(cookies).authenticated) return { guide: null, candidate: params.candidate };
  return { guide: await readWarpPreviewGuide(params.candidate), candidate: params.candidate };
};
