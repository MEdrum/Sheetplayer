import { expect, it } from "vitest";
import { serveRecording } from "../src/lib/server/recording-cache";

it("serves byte ranges and validates cached recording responses", async () => {
  const url = "https://sheetplayer.example/audio";
  const recording = { bytes: Buffer.from("abcdefgh"), type: "audio/mpeg", tag: '"recording"' };
  const ranged = serveRecording(recording, new Request(url, { headers: { range: "bytes=2-4" } }));
  expect(ranged.status).toBe(206);
  expect(ranged.headers.get("content-range")).toBe("bytes 2-4/8");
  expect(await ranged.text()).toBe("cde");

  const validated = serveRecording(recording, new Request(url, { headers: { "if-none-match": recording.tag } }));
  expect(validated.status).toBe(304);
  const staleRange = serveRecording(recording, new Request(url, { headers: { range: "bytes=2-4", "if-range": '"old"' } }));
  expect(staleRange.status).toBe(200);
  expect(await staleRange.text()).toBe("abcdefgh");
});
