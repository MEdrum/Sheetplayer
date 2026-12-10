import { error, json, type RequestHandler } from "@sveltejs/kit";
import { accessStore } from "$lib/server/access-instance";
import { adminStatus, readAdminBody, requireAdmin, setAdminDevice } from "$lib/server/admin";

const headers = { "cache-control": "private, no-store" };

export const POST: RequestHandler = async ({ request, cookies, url }) => {
  await readAdminBody(request, url);
  requireAdmin(cookies);
  return json({ code: accessStore().issueAdminDeviceLink() }, { headers });
};

export const PUT: RequestHandler = async ({ request, cookies, url }) => {
  const { code } = await readAdminBody(request, url);
  if (typeof code !== "string" || !/^[\w-]{43}$/.test(code)) throw error(400, "Enter a valid device linking code.");
  if (!adminStatus(cookies).linked) {
    const device = accessStore().redeemAdminDeviceLink(code);
    if (!device) throw error(400, "The device linking code has expired or was already used.");
    setAdminDevice(cookies, url, device);
  }
  return json(adminStatus(cookies), { headers });
};
