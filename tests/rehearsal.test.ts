import { describe, expect, it } from "vitest";
import { loopBoundaryX, midiVoiceLabel, selectionRange, singingTrackIndexes, transportTime, voiceId } from "../src/lib/client/rehearsal";
import { importedMidiAssignment, midiTrackLabel, parseMidiTrackAssignment } from "../src/lib/midi-track-assignment";
import { defaultVoiceGroupConfig, parseVoiceGroupConfig, voiceGroupOptions } from "../src/lib/voice-groups";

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

  it("supports configured custom voice groups and exact custom divisions", () => {
    const config = parseVoiceGroupConfig({
      enabled: ["soprano", "custom-children"],
      custom: [{ id: "custom-children", label: "Children", abbreviation: "Ch." }]
    });
    const groups = voiceGroupOptions(config);
    expect(voiceId("Children 2", 0, groups)).toBe("custom-children-2");
    expect(importedMidiAssignment("Piano, Children 2", 0, groups)).toEqual({
      kind: "choir", register: "custom-children", division: 2
    });
    expect([...singingTrackIndexes(["Children", "Children 2"], "custom-children-2", groups)]).toEqual([1]);
    expect(parseVoiceGroupConfig(null)).toEqual(defaultVoiceGroupConfig);
    expect(defaultVoiceGroupConfig.enabled).toEqual(["soprano", "mezzo", "alto", "tenor", "bass"]);
    expect(defaultVoiceGroupConfig.enabled).not.toContain("countertenor");
    expect(defaultVoiceGroupConfig.enabled).not.toContain("baritone");
    expect(defaultVoiceGroupConfig.enabled).not.toContain("contralto");
  });
});

describe("MIDI track classifications", () => {
  it("keeps earlier assignments and separates choir divisions from solo parts", () => {
    expect(parseMidiTrackAssignment("alto")).toEqual({ kind: "choir", register: "alto" });
    expect(parseMidiTrackAssignment("")).toEqual({ kind: "other" });
    expect(importedMidiAssignment("Piano, Bariton 2", 1)).toEqual({ kind: "choir", register: "baritone", division: 2 });
    expect(midiTrackLabel({ kind: "solo", register: "countertenor", division: 2 })).toBe("Countertenor 2 (solo)");
    expect(midiTrackLabel({ kind: "solo" })).toBe("Solo");
    expect([...singingTrackIndexes(["Baritone 2", "Baritone"], "baritone-2")]).toEqual([0]);
  });

  it("keeps non-singing roles separate and rejects invalid register and division values", () => {
    expect(parseMidiTrackAssignment({ kind: "percussion" })).toEqual({ kind: "percussion" });
    expect(midiTrackLabel({ kind: "instrument" }, "Piano")).toBe("Instrument · Piano");
    expect(parseMidiTrackAssignment({ kind: "spoken", register: "alto" })).toBeUndefined();
    expect(parseMidiTrackAssignment({ kind: "choir", register: "guitar" })).toBeUndefined();
    expect(parseMidiTrackAssignment({ kind: "solo", division: 0 })).toBeUndefined();
  });

  it("renders custom voice labels and abbreviations", () => {
    const groups = [{ id: "custom-children" as const, label: "Children", abbreviation: "Ch." }];
    const assignment = { kind: "choir" as const, register: "custom-children", division: 2 };
    expect(midiTrackLabel(assignment, undefined, groups)).toBe("Children 2");
  });
});
