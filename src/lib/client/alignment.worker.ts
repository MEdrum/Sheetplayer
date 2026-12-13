import { alignmentRate, recordingFeatures, scoreFeatures, type AlignmentNote } from "./alignment-features";
import { matchPitchFeatures } from "./alignment-match";
import { recordingGain } from "./recording-gain";

self.onmessage = ({ data }: MessageEvent<{ channels: Float32Array<ArrayBuffer>[]; notes: AlignmentNote[] }>) => {
  try {
    const { channels, notes } = data;
    const gain = recordingGain({
      sampleRate: alignmentRate, numberOfChannels: channels.length, getChannelData: (index) => channels[index]
    });
    const timing = notes.length ? matchPitchFeatures(scoreFeatures(notes), recordingFeatures(channels)) : null;
    self.postMessage({ gain, timing });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : "Recording analysis failed." });
  }
};
