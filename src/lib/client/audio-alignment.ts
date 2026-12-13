import { alignmentRate, type AlignmentNote } from "./alignment-features";
import type { AlignmentResult } from "./alignment-match";

export async function inspectRecording(
  recording: ArrayBuffer, notes: readonly AlignmentNote[], signal: AbortSignal
): Promise<{ gain: number; timing: AlignmentResult | null }> {
  signal.throwIfAborted();
  const audio = await new OfflineAudioContext(1, 1, alignmentRate).decodeAudioData(recording);
  signal.throwIfAborted();
  const channels = Array.from({ length: Math.min(audio.numberOfChannels, 2) }, (_, index) => audio.getChannelData(index).slice());
  const worker = new Worker(new URL("./alignment.worker.ts", import.meta.url), { type: "module" });
  try {
    return await new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      worker.onmessage = ({ data }) => {
        signal.removeEventListener("abort", abort);
        if (typeof data.error === "string") reject(new Error(data.error));
        else resolve(data);
      };
      worker.onerror = (error) => {
        signal.removeEventListener("abort", abort);
        reject(new Error(error.message || "Recording analysis failed."));
      };
      try {
        worker.postMessage({ channels, notes }, channels.map(({ buffer }) => buffer));
      } catch (error) {
        signal.removeEventListener("abort", abort);
        reject(error);
      }
    });
  } finally {
    worker.terminate();
  }
}
