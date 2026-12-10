import { describe, expect, it } from "vitest";
import { SystemFollow } from "../src/lib/client/system-follow";
import { synchronizedRate } from "../src/lib/client/audio-engine";

const bounds = (y: number) => ({ y, h: 350 });

function move(follow: SystemFollow, current: number, upcoming: number | null, tick: number, endTick: number, seek: boolean, scrollTop: number, visibleSystem: number, tempo: number) {
  return follow.move(bounds(current), upcoming === null ? null : bounds(upcoming), tick, endTick, seek, { top: scrollTop, height: 250 }, bounds(visibleSystem), tempo);
}

describe("regular system following", () => {
  it("keeps the manually chosen staff offset when advancing early", () => {
    const follow = new SystemFollow();
    expect(move(follow, 40, 440, 0, 3840, false, 40, 40, 120)).toBeNull();
    expect(move(follow, 40, 440, 2900, 3840, false, 225, 40, 120)).toBeNull();
    expect(move(follow, 40, 440, 3700, 3840, false, 225, 40, 120)).toBe(625);
    expect(move(follow, 40, 440, 3780, 3840, false, 625, 40, 120)).toBeNull();
    expect(move(follow, 440, 880, 3840, 7680, false, 625, 440, 120)).toBeNull();
    expect(move(follow, 440, 880, 7560, 7680, false, 650, 440, 120)).toBe(1090);
  });

  it("returns to the playing system after scrolling far ahead or behind", () => {
    const follow = new SystemFollow();
    expect(move(follow, 440, 880, 4000, 7680, false, 600, 440, 120)).toBeNull();
    expect(move(follow, 440, 880, 4100, 7680, false, 2400, 440, 120)).toBe(440);
    expect(move(follow, 440, 880, 4200, 7680, false, 0, 440, 120)).toBe(440);
  });

  it("reanchors if a carried offset would miss a shorter system", () => {
    const follow = new SystemFollow();
    expect(move(follow, 40, 440, 0, 3840, false, 240, 40, 120)).toBeNull();
    expect(follow.move(bounds(40), { y: 440, h: 125 }, 3700, 3840, false, { top: 240, height: 250 }, bounds(40), 120)).toBe(440);
  });

  it("uses the same wall-clock lead at a slower tempo", () => {
    const follow = new SystemFollow();
    expect(move(follow, 40, 440, 3700, 3840, false, 225, 40, 60)).toBeNull();
    expect(move(follow, 40, 440, 3770, 3840, false, 225, 40, 60)).toBe(625);
  });

  it("seeks by whole-system distance and releases an anticipated turn on a loop wrap", () => {
    const follow = new SystemFollow();
    expect(move(follow, 440, null, 3840, 7680, true, 225, 40, 120)).toBe(625);
    expect(move(follow, 440, 880, 7560, 7680, false, 625, 440, 120)).toBe(1065);
    expect(move(follow, 40, 440, 100, 3840, false, 1065, 880, 120)).toBe(225);
  });
});

describe("TeachMe clock alignment", () => {
  it("leaves small errors alone and bounds pitch-preserving rate corrections", () => {
    expect(synchronizedRate(0.75, 0.004)).toBe(0.75);
    expect(synchronizedRate(1, 0.025)).toBe(1.02);
    expect(synchronizedRate(0.75, -0.5)).toBe(0.72);
    expect(synchronizedRate(1.25, 0.5)).toBe(1.3);
  });
});
