import { env } from "$env/dynamic/private";
import { SettingsSync } from "./settings-sync";

let store: SettingsSync | undefined;

export function settingsStore(): SettingsSync {
  return store ??= new SettingsSync(env.DATA_DIR ?? "./data");
}
