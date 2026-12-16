import { error, json } from "@sveltejs/kit";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { env } from "$env/dynamic/private";
import { readAdminBody, requireAdmin } from "$lib/server/admin";
import { shareCache } from "$lib/server/share-source";
import type { RequestHandler } from "./$types";

const headers = { "cache-control": "private, no-store" };
async function olderCacheBytes() {
  const root = env.DATA_DIR ?? "./data";
  let bytes = 0;
  for (const [folder, pattern] of [
    ["google-drive", /^file-[a-zA-Z0-9_-]+$/],
    ["scores", /^v2-[a-f0-9]{64}\.musicxml$/]
  ] as const) {
    const directory = join(root, folder);
    const files = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const file of files) {
      if (!file.isFile() || !pattern.test(file.name)) continue;
      bytes += (await stat(join(directory, file.name)).catch(() => undefined))?.size ?? 0;
    }
  }
  return bytes;
}

export const GET: RequestHandler = async ({ cookies }) => {
  requireAdmin(cookies);
  return json({ ...shareCache().stats(), olderBytes: await olderCacheBytes() }, { headers });
};

export const PATCH: RequestHandler = async ({ cookies, request, url }) => {
  requireAdmin(cookies);
  const { sizeLimit } = await readAdminBody(request, url);
  if (sizeLimit !== null && (typeof sizeLimit !== "number" || !Number.isSafeInteger(sizeLimit) || sizeLimit <= 0)) {
    throw error(400, "Enter a positive cache size or leave the limit blank.");
  }
  return json(await shareCache().setLimit(sizeLimit), { headers });
};
