import { describe, expect, it } from "vitest";
import {
  allChoirsScope, parseSingingPreferences, selectedSingingTracks, singingScopeForScore,
  singingVoiceForScope
} from "../src/lib/client/singing-preferences";

describe("singing preferences", () => {
  it("migrates a legacy voice preference without retaining its subregister", () => {
    const preferences = parseSingingPreferences(null, "alto-2");
    expect(preferences.defaults[allChoirsScope]).toBe("alto");
  });

  it("inherits choir defaults unless a choir has an explicit override", () => {
    const preferences = parseSingingPreferences(JSON.stringify({
      defaults: { all: "alto", choir: "bass" },
      scores: {}
    }), null);
    expect(singingVoiceForScope(preferences, "choir")).toBe("bass");
    expect(singingVoiceForScope(preferences, "another-choir")).toBe("alto");
    preferences.defaults["another-choir"] = null;
    expect(singingVoiceForScope(preferences, "another-choir")).toBeNull();
  });

  it("uses a sole choir's default or the chosen choir for a shared score", () => {
    expect(singingScopeForScore(["choir"], allChoirsScope)).toBe("choir");
    expect(singingScopeForScore(["choir", "ensemble"], "ensemble")).toBe("ensemble");
    expect(singingScopeForScore(["choir", "ensemble"], allChoirsScope)).toBe(allChoirsScope);
  });

  it("allows score-specific track choices to override inherited voice matching", () => {
    const tracks = [{ index: 0, family: "soprano" }, { index: 1, family: "alto" }];
    const preferences = parseSingingPreferences(JSON.stringify({
      defaults: { all: "alto" },
      scores: { score: [0] }
    }), null);
    expect([...selectedSingingTracks(preferences, "score", [], allChoirsScope, tracks)]).toEqual([0]);
    expect([...selectedSingingTracks(preferences, "other", [], allChoirsScope, tracks)]).toEqual([1]);
  });
});
