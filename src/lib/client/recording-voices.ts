import { voiceId } from "./rehearsal";
import type { VoiceGroup } from "../voice-groups";

const voiceNames = /(?<![\p{L}\p{N}])(mezzo(?:[ _-]?soprano?)?|soprano?|countertenor|kontertenor|contralto|kontraalt|alto?|tenor|baritone?|bass)(?:[ _-]*([1-9]\d?)(?![\p{L}\p{N}]))?(?![\p{L}\p{N}])/giu;
const basename = (filename: string) => filename.split("/").at(-1)?.replace(/\.[^.]+$/, "") ?? "";

function customVoiceMatches(name: string, group: VoiceGroup) {
  const label = group.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp("(?<![\\p{L}\\p{N}])" + label + "(?![\\p{L}\\p{N}])", "iu").test(name);
}

export function recordingHasVoiceName(filename: string, groups: readonly VoiceGroup[]) {
  const name = basename(filename);
  return !name.matchAll(voiceNames).next().done ||
    groups.some((group) => group.id.startsWith("custom-") && customVoiceMatches(name, group));
}

/** Match named parts in the filename, excluding folder names and other numbered divisions. */
export function recordingMatchesVoice(filename: string, voice: string, groups: readonly VoiceGroup[]) {
  const name = basename(filename);
  const matches = name.matchAll(voiceNames);
  const family = voice.replace(/-\d+$/, "");
  for (const [, alias, division] of matches) {
    const normalized = alias.toLowerCase().replace("kontertenor", "countertenor").replace("kontraalt", "contralto").replace("_", " ");
    if (voiceId(normalized, 0) === family && (!division || family === voice || voice === family + "-" + division)) return true;
  }
  const custom = groups.find(({ id }) => id === family && id.startsWith("custom-"));
  return custom ? customVoiceMatches(name, custom) : false;
}
