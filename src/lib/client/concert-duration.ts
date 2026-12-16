import { scoreSecondsAtTick } from "./background-listening";

export async function concertScoreDuration(id: string, signal: AbortSignal) {
  const [response, { importer, midi }] = await Promise.all([
    fetch("/api/scores/" + id + "/musicxml", { signal }),
    import("@coderline/alphatab")
  ]);
  if (!response.ok) throw new Error("Score unavailable");
  const score = importer.ScoreLoader.loadScoreFromBytes(new Uint8Array(await response.arrayBuffer()));
  const generator = new midi.MidiFileGenerator(score, null, new midi.AlphaSynthMidiFileHandler(new midi.MidiFile()));
  generator.generate();
  const bars = generator.tickLookup.masterBars;
  const seconds = scoreSecondsAtTick(bars, bars.at(-1)?.end ?? 0, score.tempo || 120);
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error("Unknown duration");
  return seconds;
}
