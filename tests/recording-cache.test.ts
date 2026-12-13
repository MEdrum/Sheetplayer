import { expect, it } from "vitest";
import { cachedRecording, cacheCompleteStream, rememberRecording, serveRecording } from "../src/lib/server/recording-cache";
import { correctedRecordingRate } from "../src/lib/client/audio-engine";

it("reuses complete upstream audio and serves authenticated callers byte ranges and validators", async () => {
  const request = new Request("https://sheetplayer.example/audio");
  const source = new Response("abcdefgh", {
    status: 206, headers: { "content-length": "8", "content-range": "bytes 0-7/8" }
  });
  const stream = cacheCompleteStream("full", source, "audio/mpeg");
  expect(await new Response(stream).text()).toBe("abcdefgh");
  await expect.poll(() => cachedRecording("full")?.bytes.toString()).toBe("abcdefgh");
  const recording = cachedRecording("full")!;
  const partial = serveRecording(recording, new Request(request, { headers: { range: "bytes=3-5" } }));
  expect(partial.status).toBe(206);
  expect(partial.headers.get("content-range")).toBe("bytes 3-5/8");
  expect(await partial.text()).toBe("def");
  const unchanged = serveRecording(recording, new Request(request, { headers: { "if-none-match": recording.tag } }));
  expect(unchanged.status).toBe(304);
  expect(unchanged.headers.get("cache-control")).toBe("private, no-cache");
  const replaced = rememberRecording("full", Buffer.from("ijklmnop"), "audio/mpeg");
  const outdated = serveRecording(replaced, new Request(request, {
    headers: { range: "bytes=3-5", "if-range": recording.tag }
  }));
  expect(outdated.status).toBe(200);
  expect(await outdated.text()).toBe("ijklmnop");
});

it("does not mistake a partial upstream range for a whole recording", async () => {
  const source = new Response("abc", {
    status: 206, headers: { "content-length": "3", "content-range": "bytes 0-2/8" }
  });
  expect(await new Response(cacheCompleteStream("partial", source, "audio/mpeg")).text()).toBe("abc");
  expect(cachedRecording("partial")).toBeUndefined();
});

it("gently corrects drift in either direction and ignores small clock jitter", () => {
  expect(correctedRecordingRate(1, 0.025)).toBe(1);
  expect(correctedRecordingRate(1, 0.06)).toBeCloseTo(1.009);
  expect(correctedRecordingRate(1, -0.06)).toBeCloseTo(0.991);
  expect(correctedRecordingRate(0.75, 0.5)).toBeCloseTo(0.765);
});
