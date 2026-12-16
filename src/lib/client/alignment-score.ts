import type { midi, model } from "@coderline/alphatab";
import { alignmentSeconds, type AlignmentNote } from "./alignment-features";

/** Extract the note and tempo events used by playback, including repeats and ties. */
export function alignmentNotes(
  Generator: typeof midi.MidiFileGenerator, score: model.Score, trackIndexes: readonly number[],
  throughSeconds = alignmentSeconds
): AlignmentNote[] {
  const selected = new Set(trackIndexes);
  const rows: { pitch: number; tick: number; length: number }[] = [];
  const tempos = new Map<number, number>([[0, score.tempo || 120]]);
  const handler: midi.IMidiFileHandler = {
    addNote(track, tick, length, pitch, velocity, channel) {
      if (selected.has(track) && channel !== 9 && velocity > 0) rows.push({ pitch, tick, length });
    },
    addTempo(tick, bpm) { if (bpm > 0) tempos.set(Math.max(0, tick), bpm); },
    addTimeSignature() {}, addRest() {}, addControlChange() {}, addProgramChange() {},
    addNoteBend() {}, addBend() {}, finishTrack() {}, addTickShift() {}, addMetronome() {}
  };
  new Generator(score, null, handler).generate();
  let time = 0, lastTick = 0, bpm = score.tempo || 120;
  const timeline = [...tempos].sort(([a], [b]) => a - b).map(([tick, nextTempo]) => {
    time += (tick - lastTick) * 62.5 / bpm;
    lastTick = tick;
    bpm = nextTempo;
    return { tick, time, bpm };
  });
  const milliseconds = (tick: number) => {
    let left = 0, right = timeline.length;
    while (left + 1 < right) {
      const middle = (left + right) >> 1;
      if (timeline[middle].tick <= tick) left = middle;
      else right = middle;
    }
    const change = timeline[left];
    return change.time + (tick - change.tick) * 62.5 / change.bpm;
  };
  return rows.flatMap(({ pitch, tick, length }) => {
    const start = Math.max(0, milliseconds(tick));
    const end = Math.min(throughSeconds * 1000, milliseconds(tick + length));
    return end > start ? [{ pitch, start, end }] : [];
  });
}
