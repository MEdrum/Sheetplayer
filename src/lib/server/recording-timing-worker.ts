import { parentPort, workerData } from "node:worker_threads";
import { importer, midi } from "@coderline/alphatab";
import { alignmentNotes } from "../client/alignment-score";
import { recordingFeatures, scoreFeatures } from "../client/alignment-features";
import { matchPitchFeatures } from "../client/alignment-match";
import { recordingMatchesVoice } from "../client/recording-voices";
import { voiceId } from "../client/rehearsal";
import { importedMidiAssignment, isMidiVocalAssignment, type MidiTrackAssignments } from "../midi-track-assignment";
import type { VoiceGroup } from "../voice-groups";

const { xml, name, channels, groups, assignments } = workerData as {
  xml: string; name: string; channels: Float32Array[]; groups: VoiceGroup[]; assignments: MidiTrackAssignments | null;
};
const score = importer.ScoreLoader.loadScoreFromBytes(new TextEncoder().encode(xml));
const indexes = score.tracks.filter(({ name: label, index }) => {
  const part = assignments && (assignments[index] ?? importedMidiAssignment(label, index, groups));
  const voice = part && isMidiVocalAssignment(part) && part.register
    ? part.register + (part.division ? "-" + part.division : "") : voiceId(label, index, groups);
  return recordingMatchesVoice(name, voice, groups);
}).map(({ index }) => index);
const reference = indexes.length ? indexes : score.tracks.map(({ index }) => index);
const notes = alignmentNotes(midi.MidiFileGenerator, score, reference);
parentPort!.postMessage(notes.length ? matchPitchFeatures(scoreFeatures(notes), recordingFeatures(channels)) : null);
