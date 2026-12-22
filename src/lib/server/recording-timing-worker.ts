import { execFile } from "node:child_process";
import { open, readFile, rm } from "node:fs/promises";
import { promisify } from "node:util";
import { parentPort, workerData } from "node:worker_threads";
import { importer, midi } from "@coderline/alphatab";
import { alignmentNotes } from "../client/alignment-score";
import { alignmentFrameMs, alignmentRate, alignmentSearchSeconds, alignmentSeconds, recordingFeatures, scoreFeatures } from "../client/alignment-features";
import { matchPitchFeatures } from "../client/alignment-match";
import { findRecordingOpening, openingFrameStride } from "../client/alignment-start";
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
  const inputArgs = ["-nostdin", "-protocol_whitelist", "file,pipe", "-format_whitelist", allowedFormats, "-threads", "1"];
  const signal = controller.signal;
  parentPort!.postMessage({ seconds });
  let recordingStart = pins ? Math.max(0, Math.floor(pins[0].recording)) : 0;
  // Query container duration before decoding. Pinned edits already specify their own recording window.
  if (!pins && notes.length) {
    const probe = await execute(ffmpeg, ["-hide_banner", ...inputArgs, "-i", path, "-t", "0", "-f", "null", "-"],
      { signal, timeout: 5000 }).catch(() => undefined);
    signal.throwIfAborted();
    const clock = /Duration: (\d+):(\d+):([\d.]+)/.exec(probe?.stderr ?? "");
    const duration = clock ? Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]) : 0;
    if (duration > end / 1000 + 40) {
      parentPort!.postMessage({ seconds: seconds + duration });
      await execute(ffmpeg, ["-v", "error", ...inputArgs, "-i", path, "-map", "0:a:0", "-ac", "1",
        "-ar", String(alignmentRate), "-f", "f32le", pcmPath], { signal, timeout: 25000 + duration * 200 });
      const observed: Float32Array[][] = [];
      const scan = await open(pcmPath, "r");
      try {
        const block = Buffer.alloc(20 * alignmentRate * 4);
        let position = 0;
        while (true) {
          signal.throwIfAborted();
          let filled = 0;
          while (filled < block.length) {
            const { bytesRead } = await scan.read(block, filled, block.length - filled, position + filled);
            if (!bytesRead) break;
            filled += bytesRead;
          }
          if (!filled) break;
          const samples = new Float32Array(block.buffer, block.byteOffset, Math.floor(filled / 4));
          observed.push(recordingFeatures([samples], Infinity, openingFrameStride).activity);
          position += filled;
        }
      } finally {
        await scan.close();
        await rm(pcmPath);
      }
      const pitches = observed[0]?.map((_, pitch) => Float32Array.from(observed.flatMap((block) => Array.from(block[pitch])))) ?? [];
      const opening = findRecordingOpening(scoreFeatures(notes, 36), pitches);
      if (opening !== undefined && opening > alignmentSearchSeconds) recordingStart = Math.floor(opening - 5);
    }
  }

  // Decode the window that can match this score, with room for a lead-in and a slower performance.
  const decodeSeconds = pins ? Math.ceil(pins.at(-1)!.recording - recordingStart) + 1 : seconds;
  await execute(ffmpeg, [
    "-v", "error", ...inputArgs, "-ss", String(recordingStart), "-i", path, "-map", "0:a:0", "-ac", "2", "-ar", String(alignmentRate),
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
  const offsetMs = timing.offsetMs !== null && Math.abs(timing.offsetMs) <= 10250 ? timing.offsetMs : null;
  const comparison = compareRecordingWarp(expected, observed, true, offsetMs ?? 0);
  for (const map of [comparison.speed, comparison.warp]) {
    for (const point of map ?? []) point.recording += recordingStart;
  }
  return { timing: { ...timing, offsetMs: offsetMs === null ? null : offsetMs + recordingStart * 1000 }, gain, comparison };
}

void analyze().then((result) => parentPort!.postMessage(result));
