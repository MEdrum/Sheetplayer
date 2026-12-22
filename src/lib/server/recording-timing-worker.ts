import { execFile } from "node:child_process";
import { open, readFile, rm } from "node:fs/promises";
import { promisify } from "node:util";
import { parentPort, workerData } from "node:worker_threads";
import { importer, midi } from "@coderline/alphatab";
import { alignmentNotes } from "../client/alignment-score";
import { alignmentFrameMs, alignmentRate, alignmentSearchSeconds, alignmentSeconds, recordingFeatures, retuneFeatures, scoreFeatures } from "../client/alignment-features";
import { matchPitchFeatures } from "../client/alignment-match";
import { findRecordingOpening, openingFrameStride } from "../client/alignment-start";
import { compareRecordingWarp, fitConstrainedWarp, measureWarpFit, warpMaxRate, warpSearchSeconds, type WarpPoint } from "../client/alignment-warp";
import { estimateTuning, gentleCorrection, pitchShiftAt } from "../client/alignment-tuning";
import { scoreWithReference } from "../client/alignment-reference";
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
  const { path, pcmPath, ffmpeg, allowedFormats, xml, name, groups, assignments, voices, pins, hints, referencePath, graph, context, measureMap } = workerData as {
    path: string; pcmPath: string; ffmpeg: string; allowedFormats: string; xml: string; name: string;
    groups: VoiceGroup[]; assignments: MidiTrackAssignments | null;
    voices?: number[]; pins?: WarpPoint[]; hints?: WarpHint[]; referencePath?: string;
    graph?: WarpPoint[]; context?: { before: WarpPoint[]; after: WarpPoint[] }; measureMap?: WarpPoint[];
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
  const bounds = measureMap ?? pins;
  let recordingStart = bounds ? Math.max(0, Math.floor(context?.before[0]?.recording ?? bounds[0].recording)) : 0;
  // Query container duration before decoding. Pinned edits already specify their own recording window.
  if (!bounds && notes.length) {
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
  const decodeSeconds = bounds ? Math.ceil((context?.after.at(-1)?.recording ?? bounds.at(-1)!.recording) - recordingStart) + 1 : seconds;
  if (bounds) parentPort!.postMessage({ seconds: decodeSeconds });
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
  const gain = recordingGain({ sampleRate: alignmentRate, numberOfChannels: channels.length, getChannelData: (index) => channels[index] });
  if (!notes.length) return { timing: null, gain, comparison: null };
  const observed = recordingFeatures([mono], decodeSeconds);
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
  let guide = expected;
  if (referencePath && !measureMap) {
    try {
      await execute(ffmpeg, ["-v", "error", ...inputArgs, "-i", referencePath, "-map", "0:a:0", "-ac", "1",
        "-ar", String(alignmentRate), "-t", String(seconds), "-f", "f32le", pcmPath], { signal, timeout: 25000 + seconds * 200 });
      const bytes = await readFile(pcmPath);
      guide = scoreWithReference(expected, recordingFeatures([new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4)], seconds));
    } catch { signal.throwIfAborted(); }
    finally { await rm(pcmPath, { force: true }); }
  }
  const shift = (map: WarpPoint[], start: number) => map.map(({ score, recording }) => ({ score, recording: recording + start }));
  const tuningFor = (map: WarpPoint[]) => estimateTuning(expected, observed, shift(map, -recordingStart));
  const withTuning = (curve: ReturnType<typeof tuningFor>) => curve.length
    ? retuneFeatures(observed, (time) => pitchShiftAt(curve, time)) : observed;
  const metrics = (map: WarpPoint[], anchors = map) => {
    const curve = gentleCorrection(tuningFor(map));
    return {
      fit: measureWarpFit(expected, observed, map, anchors, recordingStart),
      correctedFit: curve.length ? measureWarpFit(expected, withTuning(curve), map, anchors, recordingStart) : undefined,
      pitch: curve.map(({ time, cents }) => ({ time: time + recordingStart, cents }))
    };
  };
  if (measureMap) return { map: measureMap, ...metrics(measureMap, graph) };
  if (pins) {
    const coarse = fitConstrainedWarp(guide, observed, pins, recordingStart, hints, true);
    if (!coarse) return { map: null };
    const initial = context ? [...context.before, ...coarse, ...context.after] : coarse;
    const tuned = withTuning(tuningFor(initial));
    const fitted = tuned === observed ? coarse : fitConstrainedWarp(guide, tuned, pins, recordingStart, hints, true) ?? coarse;
    const map = context ? [...context.before, ...fitted, ...context.after] : fitted;
    return { map, ...metrics(map, graph) };
  }
  // Fixed-offset matching only needs the opening excerpt.
  const excerpt = scoreFeatures(notes);
  const matchOpening = (features: typeof observed) => {
    const frames = Math.min(features.frames, offsetSeconds * 1000 / alignmentFrameMs);
    return matchPitchFeatures(excerpt, {
      frames, activity: features.activity.map((channel) => channel.subarray(0, frames)),
      onsets: features.onsets.map((channel) => channel.subarray(0, frames))
    });
  };
  const usableOffset = (match: ReturnType<typeof matchOpening>) =>
    match.offsetMs !== null && Math.abs(match.offsetMs) <= (recordingStart ? alignmentSearchSeconds * 1000 : 10250) ? match.offsetMs : null;
  let timing = matchOpening(observed);
  const coarse = compareRecordingWarp(guide, observed, true, usableOffset(timing) ?? undefined, true);
  const offset = (usableOffset(timing) ?? coarse.searchOffsetMs ?? 0) / 1000;
  const duration = Math.floor(expected.frames / 10) / 10;
  const straight = [{ score: 0, recording: offset }, { score: duration, recording: duration + offset }];
  const initial = coarse.preferred === "speed" ? coarse.speed! : coarse.warp ?? coarse.speed ?? straight;
  const tuning = tuningFor(shift(initial, recordingStart));
  const tuned = withTuning(tuning);
  if (tuned !== observed) {
    const refined = matchOpening(tuned);
    if (usableOffset(refined) !== null && (usableOffset(timing) === null || refined.reliability > timing.reliability)) timing = refined;
  }
  const offsetMs = usableOffset(timing);
  const comparison = tuned === observed ? coarse : compareRecordingWarp(guide, tuned, true, offsetMs ?? undefined, true);
  const fallbackOffset = (offsetMs ?? comparison.searchOffsetMs ?? offset * 1000) / 1000;
  const fixed = [{ score: 0, recording: fallbackOffset }, { score: duration, recording: duration + fallbackOffset }];
  if (!comparison.warp && tuning.length && duration >= 3) {
    // A pitched rendition can still be useful when the timing only needs an offset.
    const base = comparison.speed ?? fixed;
    const intervals = Math.max(2, Math.ceil(duration / 4));
    comparison.warp = Array.from({ length: intervals + 1 }, (_, i) => {
      const score = i * duration / intervals;
      return { score, recording: base[0].recording + (base[1].recording - base[0].recording) * score / duration };
    });
  }
  if (comparison.speed) comparison.speed = shift(comparison.speed, recordingStart);
  if (comparison.warp) comparison.warp = shift(comparison.warp, recordingStart);
  const originalFit = measureWarpFit(expected, observed, shift(fixed, recordingStart)).overall;
  if (offsetMs !== null) comparison.originalFit = originalFit;
  if (comparison.speed) comparison.speedFit = measureWarpFit(expected, observed, comparison.speed, undefined, recordingStart).overall;
  const measured = comparison.warp ? metrics(comparison.warp) : undefined;
  if (measured) {
    comparison.warpFit = measured.fit.overall;
    comparison.localFits = measured.fit.local;
    if (comparison.preferred === "original" && offsetMs === null &&
        (measureWarpFit(expected, tuned, comparison.warp!, undefined, recordingStart).overall ?? 0) >= .5) {
      comparison.preferred = "warp";
    }
  }
  return { timing: { ...timing, offsetMs: offsetMs === null ? null : offsetMs + recordingStart * 1000 }, gain, comparison, ...measured };
}

void analyze().then((result) => parentPort!.postMessage(result));
