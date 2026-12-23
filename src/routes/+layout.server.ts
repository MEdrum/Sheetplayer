import { env } from "$env/dynamic/private";
import type { LayoutServerLoad } from "./$types";

export const load: LayoutServerLoad = () => {
  const timestamp = Date.parse(env.SHEETPLAYER_DEPLOYED_AT ?? "");
  return { deployedAt: Number.isFinite(timestamp) ? timestamp : null };
};
