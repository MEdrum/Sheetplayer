import { env } from "$env/dynamic/private";
import { AccessStore } from "./access-store";

let store: AccessStore | undefined;

export function accessStore(): AccessStore {
  return store ??= new AccessStore(env.DATA_DIR ?? "./data", env.ADMIN_TOKEN);
}
