import { parentPort, workerData } from "node:worker_threads";
import { importer, midi } from "@coderline/alphatab";
import { alignmentNotes } from "../client/alignment-score";
import { recordingFeatures, scoreFeatures } from "../client/alignment-features";
import { matchPitchFeatures } from "../client/alignment-match";
import { fitRecordingWarp, warpScoreSeconds, warpSearchSeconds } from "../client/alignment-warp";
import { recordingMatchesVoice } from "../client/recording-voices";
import { voiceId } from "../client/rehearsal";
import { importedMidiAssignment, isMidiVocalAssignment, type MidiTrackAssignments } from "../midi-track-assignment";
import type { VoiceGroup } from "../voice-groups";

const { xml, name, channels, groups, assignments, warp } = workerData as {
  xml: string; name: string; channels: Float32Array[]; groups: VoiceGroup[]; assignments: MidiTrackAssignments | null;
  warp?: boolean;
};
const score = importer.ScoreLoader.loadScoreFromBytes(new TextEncoder().encode(xml));
const indexes = score.tracks.filter(({ name: label, index }) => {
  const part = assignments && (assignments[index] ?? importedMidiAssignment(label, index, groups));
  const voice = part && isMidiVocalAssignment(part) && part.register
    ? part.register + (part.division ? "-" + part.division : "") : voiceId(label, index, groups);
  return recordingMatchesVoice(name, voice, groups);
}).map(({ index }) => index);
const reference = indexes.length ? indexes : score.tracks.map(({ index }) => index);
if (warp) {
  const maxRecordingSeconds = warpScoreSeconds + warpSearchSeconds;
  const notes = alignmentNotes(midi.MidiFileGenerator, score, reference, warpScoreSeconds + 1);
  const allNotes = alignmentNotes(midi.MidiFileGenerator, score, score.tracks.map(({ index }) => index), warpScoreSeconds + 1);
  const end = allNotes.reduce((latest, note) => Math.max(latest, note.end), 0);
  if (end > warpScoreSeconds * 1000) parentPort!.postMessage({ tooLong: true });
  else {
    const expected = scoreFeatures(notes, warpScoreSeconds);
    // Include rests after the selected voice's final note so the fit covers the score.
    const frames = Math.max(expected.frames, Math.ceil(end / 10));
    for (const channels of [expected.activity, expected.onsets]) {
      for (let index = 0; index < channels.length; index++) {
        const padded = new Float32Array(frames);
        padded.set(channels[index]);
        channels[index] = padded;
      }
    }
    expected.frames = frames;
    parentPort!.postMessage(notes.length ? fitRecordingWarp(expected, recordingFeatures(channels, maxRecordingSeconds)) : null);
  }
} else {
  const notes = alignmentNotes(midi.MidiFileGenerator, score, reference);
  parentPort!.postMessage(notes.length ? matchPitchFeatures(scoreFeatures(notes), recordingFeatures(channels)) : null);
}
