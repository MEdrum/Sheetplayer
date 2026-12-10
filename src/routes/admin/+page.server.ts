import { env } from "$env/dynamic/private";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = ({ setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  return { adminEnabled: Boolean(env.ADMIN_TOKEN) };
};
