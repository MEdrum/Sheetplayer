export const shortcutGroups = [
  ["Playback", [
    ["play", "Play / pause", "Space"], ["stop", "Stop", "s"], ["restart", "Return to start", "r"],
    ["speed", "Tempo (Speed field)", "Shift+t"], ["practice", "Practice tools", "p"],
    ["metronome", "Metronome", "m"], ["countIn", "Count-in", "c"], ["entryNotes", "Play starting notes", "Shift+e"]
  ]],
  ["Loop", [
    ["loop", "Loop controls", "l"], ["repeat", "Loop on / off", "Shift+l"],
    ["current", "Repeat current measure", "Shift+r"], ["pick", "Pick loop measures", "Shift+p"],
    ["loopStart", "Set loop in point to playhead", "("], ["loopEnd", "Set loop out point to playhead", ")"],
    ["startBack", "Move loop in point back", "i+ArrowLeft"], ["startForward", "Move loop in point forward", "i+ArrowRight"],
    ["endBack", "Move loop out point back", "o+ArrowLeft"], ["endForward", "Move loop out point forward", "o+ArrowRight"]
  ]],
  ["Score navigation and view", [
    ["scores", "Find scores", "/"], ["jump", "Go to measure field", "g"],
    ["previousNote", "Previous note", "ArrowLeft"], ["nextNote", "Next note", "ArrowRight"],
    ["previous", "Previous measure", "Shift+ArrowLeft"], ["next", "Next measure", "Shift+ArrowRight"],
    ["view", "View score options", "v"], ["layout", "Continuous staff", "Shift+c"],
    ["follow", "Follow mode field", "Shift+v"], ["fullscreen", "Fullscreen", "f"],
    ["copy", "Copy score link", "Alt+c"], ["retry", "Retry score or catalog", "Alt+r"], ["home", "Home", "Alt+h"],
    ["pdf", "Toggle PDF score", "Alt+p"]
  ]],
  ["Voice mixer", [
    ["mixer", "Mixer", "Alt+m"], ["mute", "Mute voices", "Shift+m"],
    ["solo", "Solo parts", "Shift+s"], ["focus", "Focus voices", "Shift+f"],
    ["addRecording", "Add a mixer recording", "Shift+a"], ["removeRecording", "Remove the focused recording strip", "Alt+x"]
  ]],
  ["Score audio", [
    ["scoreAudio", "Open or close Score audio", "Alt+a"], ["adjustTiming", "Adjust original timing", "Alt+d"],
    ["clearOffset", "Use detected offset", "Alt+o"], ["warpRecording", "Time warp", "Alt+w"],
    ["speedRecording", "Use speed corrected audio", "Alt+Shift+s"], ["originalRecording", "Use original recording", "Alt+Shift+o"],
    ["automaticVersion", "Use automatic recording version", "Alt+Shift+w"]
  ]],
  ["Settings and help", [
    ["settings", "Settings", "Alt+s"], ["help", "Keyboard shortcuts", "?"],
    ["symbols", "Show or hide shortcut symbols", "Shift+k"],
    ["pair", "Generate pairing code in Settings", "Alt+g"], ["link", "Link device in Settings", "Alt+l"],
    ["refreshShares", "Refresh shared files", "Alt+u"], ["admin", "Open admin panel", "Alt+Shift+a"]
  ]]
] as const;

export const shortcuts = shortcutGroups.flatMap(([, entries]) => [...entries]);

export type Command = typeof shortcuts[number][0];
export type ShortcutOverrides = Partial<Record<Command, string>>;

export function shortcutFor(command: Command, overrides: ShortcutOverrides): string {
  const custom = overrides[command];
  if (custom !== undefined) return custom;
  const binding = shortcuts.find(([id]) => id === command)![2];
  return Object.values(overrides).includes(binding) ? "" : binding;
}

export function shortcutFromEvent(event: KeyboardEvent, held: string): string {
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (["Alt", "Control", "Meta", "Shift", "Escape", "Tab", "Enter", "Dead"].includes(key)) return "";
  const parts: string[] = [];
  if (event.ctrlKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  if (event.metaKey) parts.push("Meta");
  if (event.shiftKey && (/^[a-z]$/.test(key) || key.length > 1 || key === " ")) parts.push("Shift");
  if (!parts.length && held && key.startsWith("Arrow")) parts.push(held);
  parts.push(key === " " ? "Space" : key);
  return parts.join("+");
}

export function shortcutLabel(key: string) {
  return key.replaceAll("ArrowLeft", "←").replaceAll("ArrowRight", "→").replaceAll("ArrowUp", "↑")
    .replaceAll("ArrowDown", "↓").replace("Space", "␣").replace("Enter", "↵")
    .replace("Escape", "Esc").replace("Shift+", "⇧+").replace("Alt+", "⌥+")
    .replace(/\b[a-z]\b/g, (letter) => letter.toUpperCase());
}
