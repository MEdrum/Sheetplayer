import { execFile } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { promisify } from "node:util";
import { parentPort, workerData } from "node:worker_threads";
import { importer, midi } from "@coderline/alphatab";
import { alignmentNotes } from "../client/alignment-score";
import { alignmentFrameMs, alignmentRate, alignmentSearchSeconds, alignmentSeconds, recordingFeatures, scoreFeatures } from "../client/alignment-features";
import { matchPitchFeatures } from "../client/alignment-match";
import { compareRecordingWarp, fitConstrainedWarp, warpMaxRate, warpSearchSeconds, type WarpPoint } from "../client/alignment-warp";
import type { WarpHint } from "../score-timing";
import { recordingGain } from "../client/recording-gain";
import { recordingMatchesVoice } from "../client/recording-voices";
import { voiceId } from "../client/rehearsal";
import { importedMidiAssignment, isMidiVocalAssignment, type MidiTrackAssignments } from "../midi-track-assignment";
import type { VoiceGroup } from "../voice-groups";

const execute = promisify(execFile);
const controller = new AbortController();
parentPort!.on("message", () => controller.abort());

async function analyze() {
  const { path, pcmPath, ffmpeg, allowedFormats, xml, name, groups, assignments, voices, pins, hints } = workerData as {
    path: string; pcmPath: string; ffmpeg: string; allowedFormats: string; xml: string; name: string;
    groups: VoiceGroup[]; assignments: MidiTrackAssignments | null;
    voices?: number[]; pins?: WarpPoint[]; hints?: WarpHint[];
  };
  const score = importer.ScoreLoader.loadScoreFromBytes(new TextEncoder().encode(xml));
  const indexes = score.tracks.filter(({ name: label, index }) => {
    const part = assignments && (assignments[index] ?? importedMidiAssignment(label, index, groups));
    const voice = part && isMidiVocalAssignment(part) && part.register
      ? part.register + (part.division ? "-" + part.division : "") : voiceId(label, index, groups);
    return recordingMatchesVoice(name, voice, groups);
  }).map(({ index }) => index);
  const allNotes = alignmentNotes(midi.MidiFileGenerator, score, score.tracks.map(({ index }) => index), Infinity);
  const chosen = voices ?? indexes;
  const notes = chosen.length ? alignmentNotes(midi.MidiFileGenerator, score, chosen, Infinity) : allNotes;
  const end = allNotes.reduce((latest, note) => Math.max(latest, note.end), 0);
  const offsetSeconds = alignmentSeconds + alignmentSearchSeconds;
  const seconds = Math.max(offsetSeconds, Math.ceil(end / 1000 * warpMaxRate + warpSearchSeconds));
  parentPort!.postMessage({ seconds });

  // Decode only the window that could match this score, with room for a lead-in and a slower performance.
  const recordingStart = pins ? Math.max(0, Math.floor(pins[0].recording)) : 0;
  const decodeSeconds = pins ? Math.ceil(pins.at(-1)!.recording - recordingStart) + 1 : seconds;
  await execute(ffmpeg, [
    "-v", "error", "-nostdin", "-protocol_whitelist", "file,pipe", "-format_whitelist", allowedFormats,
    "-threads", "1", "-ss", String(recordingStart), "-i", path, "-map", "0:a:0", "-ac", "2", "-ar", String(alignmentRate),
    "-t", String(decodeSeconds), "-f", "f32le", pcmPath
  ], { signal: controller.signal, timeout: 25000 + seconds * 200 });
  const pcm = await readFile(pcmPath);
  await rm(pcmPath);
  const channels = [new Float32Array(pcm.length / 8), new Float32Array(pcm.length / 8)];
  const mono = new Float32Array(channels[0].length);
  for (let i = 0; i < mono.length; i++) {
    channels[0][i] = pcm.readFloatLE(i * 8);
    channels[1][i] = pcm.readFloatLE(i * 8 + 4);
    mono[i] = (channels[0][i] + channels[1][i]) * .5;
  }
  if (pins) return { map: fitConstrainedWarp(scoreFeatures(notes, Infinity), recordingFeatures([mono], decodeSeconds), pins, recordingStart, hints) };
  const gain = recordingGain({ sampleRate: alignmentRate, numberOfChannels: channels.length, getChannelData: (index) => channels[index] });
  if (!notes.length) return { timing: null, gain, comparison: null };
  const observed = recordingFeatures([mono], seconds);
  // Fixed-offset matching only needs the opening excerpt. Keep its FFT size independent of the full warp length.
  const frames = Math.min(observed.frames, offsetSeconds * 1000 / alignmentFrameMs);
  const excerpt = {
    frames,
    activity: observed.activity.map((channel) => channel.subarray(0, frames)),
    onsets: observed.onsets.map((channel) => channel.subarray(0, frames))
  };
  const timing = matchPitchFeatures(scoreFeatures(notes), excerpt);
  const expected = scoreFeatures(notes, Infinity);
  // Include rests after the selected voice's final note so the fit covers the score.
  const scoreFrames = Math.ceil(end / alignmentFrameMs);
  if (expected.frames < scoreFrames) {
    for (const channels of [expected.activity, expected.onsets]) {
      for (let index = 0; index < channels.length; index++) {
        const padded = new Float32Array(scoreFrames);
        padded.set(channels[index]);
        channels[index] = padded;
      }
    }
    expected.frames = scoreFrames;
  }
  const baseline = timing.offsetMs !== null && Math.abs(timing.offsetMs) <= 10250 ? timing.offsetMs : 0;
  return { timing, gain, comparison: compareRecordingWarp(expected, observed, true, baseline) };
}

void analyze().then((result) => parentPort!.postMessage(result));
