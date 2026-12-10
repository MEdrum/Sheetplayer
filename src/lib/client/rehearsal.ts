const aliases: Record<string, string> = {
  soprano: "soprano", sopran: "soprano",
  mezzo: "mezzo", mezzosopran: "mezzo", mezzosoprano: "mezzo",
  alto: "alto", alt: "alto", tenor: "tenor", bass: "bass"
};

/** Uses a known choir-part alias, retaining labels for distinct numbered parts. */
export function voiceId(name: string, index: number): string {
  const match = /^(mezzo[ -]?sopran(?:o)?|soprano?|alto?|tenor|bass)(?:\s*[- ]?\s*(\d+))?$/i.exec(name.trim());
  if (!match) return `track-${index}`;
  const voice = aliases[match[1].toLowerCase().replace(/[- ]/g, "")];
  return match[2] ? `${voice}-${match[2]}` : voice;
}

export function selectionRange(
  bars: readonly { start: number; end: number }[], first: number, last: number
): { startTick: number; endTick: number } | null {
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || first > last || last > bars.length) return null;
  const startTick = bars[first - 1].start;
  const endTick = bars[last - 1].end;
  return endTick > startTick ? { startTick, endTick } : null;
}

export function transportTime(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}
