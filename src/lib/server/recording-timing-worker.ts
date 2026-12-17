import { parentPort, workerData } from "node:worker_threads";
import { importer, midi } from "@coderline/alphatab";
import { alignmentNotes } from "../client/alignment-score";
import { alignmentFrameMs, alignmentRate, recordingFeatures, scoreFeatures } from "../client/alignment-features";
import { matchPitchFeatures } from "../client/alignment-match";
import { compareRecordingWarp, warpScoreSeconds, warpSearchSeconds } from "../client/alignment-warp";
import { recordingGain } from "../client/recording-gain";
import { recordingMatchesVoice } from "../client/recording-voices";
import { voiceId } from "../client/rehearsal";
import { importedMidiAssignment, isMidiVocalAssignment, type MidiTrackAssignments } from "../midi-track-assignment";
import type { VoiceGroup } from "../voice-groups";

const { xml, name, channels, groups, assignments } = workerData as {
  xml: string; name: string; channels: Float32Array<ArrayBuffer>[]; groups: VoiceGroup[]; assignments: MidiTrackAssignments | null;
};
const score = importer.ScoreLoader.loadScoreFromBytes(new TextEncoder().encode(xml));
const indexes = score.tracks.filter(({ name: label, index }) => {
  const part = assignments && (assignments[index] ?? importedMidiAssignment(label, index, groups));
  const voice = part && isMidiVocalAssignment(part) && part.register
    ? part.register + (part.division ? "-" + part.division : "") : voiceId(label, index, groups);
  return recordingMatchesVoice(name, voice, groups);
}).map(({ index }) => index);
const reference = indexes.length ? indexes : score.tracks.map(({ index }) => index);
const maxRecordingSeconds = warpScoreSeconds + warpSearchSeconds;
const notes = alignmentNotes(midi.MidiFileGenerator, score, reference, warpScoreSeconds + 1);
const allNotes = alignmentNotes(midi.MidiFileGenerator, score, score.tracks.map(({ index }) => index), warpScoreSeconds + 1);
const end = allNotes.reduce((latest, note) => Math.max(latest, note.end), 0);
const mono = Float32Array.from(channels[0], (sample, index) => (sample + (channels[1]?.[index] ?? sample)) * .5);
const observed = recordingFeatures([mono], maxRecordingSeconds);
const ordinaryNotes = alignmentNotes(midi.MidiFileGenerator, score, reference);
const timing = ordinaryNotes.length ? matchPitchFeatures(scoreFeatures(ordinaryNotes), observed) : null;
const gain = recordingGain({ sampleRate: alignmentRate, numberOfChannels: channels.length, getChannelData: (index) => channels[index] });
if (!notes.length || end > warpScoreSeconds * 1000) {
  parentPort!.postMessage({ timing, gain, comparison: compareRecordingWarp(scoreFeatures(ordinaryNotes), observed, false) });
} else {
  const expected = scoreFeatures(notes, warpScoreSeconds);
  // Include rests after the selected voice's final note so the fit covers the score.
  const frames = Math.max(expected.frames, Math.ceil(end / alignmentFrameMs));
  for (const channels of [expected.activity, expected.onsets]) {
    for (let index = 0; index < channels.length; index++) {
      const padded = new Float32Array(frames);
      padded.set(channels[index]);
      channels[index] = padded;
    }
  }
  expected.frames = frames;
  parentPort!.postMessage({ timing, gain, comparison: compareRecordingWarp(expected, observed) });
}
