import { expect, it } from "vitest";
import { recordingHasVoiceName, recordingMatchesVoice } from "../src/lib/client/recording-voices";

it("matches English and German voice names in filenames and respects numbered divisions", () => {
  expect(recordingMatchesVoice("Takes/Lied - Alt 2.mp3", "alto-2", [])).toBe(true);
  expect(recordingMatchesVoice("Takes/Lied - Alt 2.mp3", "alto-1", [])).toBe(false);
  expect(recordingMatchesVoice("Takes/Lied - Alto.mp3", "alto-1", [])).toBe(true);
  expect(recordingMatchesVoice("Alto/Alternate.wav", "alto", [])).toBe(false);
  expect(recordingMatchesVoice("Lied - Mezzosopran.wav", "mezzo", [])).toBe(true);
  expect(recordingMatchesVoice("Lied - Mezzosopran.wav", "soprano", [])).toBe(false);
  expect(recordingMatchesVoice("Lied - Sopran.wav", "soprano", [])).toBe(true);
});

it("only schedules automatic timing for recordings that name a voice in the filename", () => {
  expect(recordingHasVoiceName("Takes/Lied - Alt 2.mp3", [])).toBe(true);
  expect(recordingHasVoiceName("Takes/Lied - Mezzosopran.wav", [])).toBe(true);
  expect(recordingHasVoiceName("Alto/Lied.wav", [])).toBe(false);
  expect(recordingHasVoiceName("Takes/Final Mix.wav", [])).toBe(false);
});
