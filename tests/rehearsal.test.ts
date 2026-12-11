import { describe, expect, it } from "vitest";
import { loopBoundaryX, midiVoiceLabel, selectionRange, singingTrackIndexes, transportTime, voiceId } from "../src/lib/client/rehearsal";

describe("rehearsal controls", () => {
  it("maps localized names without merging divided voices", () => {
    expect(voiceId("Alt", 2)).toBe("alto");
    expect(voiceId("Mezzo-Sopran", 1)).toBe("mezzo");
    expect(voiceId("Sopran 2", 1)).toBe("soprano-2");
    expect(voiceId("Trombone", 0)).toBe("track-0");
  });

  it("includes the full last measure and rejects inverted and invalid ranges", () => {
    const bars = [{ start: 0, end: 480 }, { start: 480, end: 2400 }, { start: 2400, end: 4320 }];
    expect(selectionRange(bars, 2, 3)).toEqual({ startTick: 480, endTick: 4320 });
    expect(selectionRange(bars, 3, 2)).toBeNull();
    expect(selectionRange(bars, 0, 3)).toBeNull();
    expect(selectionRange(bars, 1, 4)).toBeNull();
    expect(transportTime(64.9)).toBe("1:04");
  });

  it("places loop markers at bar edges, beat positions and between beats", () => {
    const bar = { start: 100, end: 500 };
    const beats = [{ tick: 100, x: 30 }, { tick: 300, x: 110 }];
    expect(loopBoundaryX(100, bar, 10, 170, beats)).toBe(10);
    expect(loopBoundaryX(300, bar, 10, 170, beats)).toBe(110);
    expect(loopBoundaryX(400, bar, 10, 170, beats)).toBe(140);
    expect(loopBoundaryX(500, bar, 10, 170, beats)).toBe(170);
  });
});

describe("singing part preferences", () => {
  const names = ["Sopran", "Soprano 2", "Mezzosopran", "Alt", "Tenor", "Bass", "Klavier", "Stimme"];

  it("uses explicit parts and numbered divisions without inferring an unlabeled register", () => {
    expect([...singingTrackIndexes(names, "soprano")]).toEqual([0, 1]);
    expect([...singingTrackIndexes(names, "soprano-2")]).toEqual([1]);
    expect([...singingTrackIndexes(names, "soprano-1")]).toEqual([0]);
    expect([...singingTrackIndexes(names, "mezzo")]).toEqual([2]);
    expect([...singingTrackIndexes(["Stimme", "Klavier"], "alto")]).toEqual([]);
  });

  it("uses the imported MIDI track label rather than the playback instrument", () => {
    const labels = ["Piano, Sopran", "Piano, Mezzosopran", "Piano, Alt 2", "Alto, Stimme",
      "Classical Guitar, Klassische Gitarre", "Tenor"].map(midiVoiceLabel);
    expect([...singingTrackIndexes(labels, "soprano")]).toEqual([0]);
    expect([...singingTrackIndexes(labels, "mezzo")]).toEqual([1]);
    expect([...singingTrackIndexes(labels, "alto")]).toEqual([2]);
    expect([...singingTrackIndexes(labels, "alto-2")]).toEqual([2]);
    expect([...singingTrackIndexes(labels, "tenor")]).toEqual([5]);
  });
});
