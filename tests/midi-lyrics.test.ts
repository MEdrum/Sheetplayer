import { expect, it } from "vitest";
import { cleanMidiLyric } from "../src/lib/client/midi-lyrics";

it("recovers common encoding damage while preserving correctly decoded lyrics", () => {
  expect(cleanMidiLyric("schÃ¶n â€™")).toBe("schön ’");
  expect(cleanMidiLyric("schön — Noël")).toBe("schön — Noël");
});
