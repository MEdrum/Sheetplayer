import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveBuildMetadata } from "../src/lib/server/build-metadata";
import { deploymentMinutes } from "../src/lib/deployment-age";

describe("build metadata", () => {
  const hash = "0123456789abcdef0123456789abcdef01234567";

  it("uses the current commit and commit count from a full checkout", () => {
    const git = (...args: string[]) => {
      if (args.includes("--is-shallow-repository")) return "false";
      if (args[0] === "rev-list") return "176";
      return hash;
    };
    expect(resolveBuildMetadata(git)).toEqual({ revision: "176", commit: hash });
  });

  it("does not mistake a shallow checkout's commit count for the revision", () => {
    const git = (...args: string[]) => args.includes("--is-shallow-repository") ? "true" : hash;
    expect(resolveBuildMetadata(git)).toEqual({ revision: null, commit: hash });
  });

  it("requires explicit metadata for source archives instead of using a stale file", () => {
    const unavailable = () => { throw new Error("no git"); };
    expect(resolveBuildMetadata(unavailable)).toEqual({ revision: null, commit: null });
    expect(resolveBuildMetadata(unavailable, "176", hash)).toEqual({ revision: "176", commit: hash });
    expect(() => resolveBuildMetadata(unavailable, "nope")).toThrow(/SHEETPLAYER_REVISION/);
    expect(() => resolveBuildMetadata(unavailable, undefined, "invalid")).toThrow(/SHEETPLAYER_COMMIT/);
  });
});

describe("deployment age", () => {
  it("shows elapsed whole minutes only within the first hour", () => {
    const start = 10_000_000;
    expect(deploymentMinutes(start, start)).toBe(0);
    expect(deploymentMinutes(start, start + 59 * 60_000 + 59_999)).toBe(59);
    expect(deploymentMinutes(start, start + 60 * 60_000)).toBeNull();
    expect(deploymentMinutes(start, start - 1)).toBeNull();
    expect(deploymentMinutes(null, start)).toBeNull();
  });

  it("preserves the first container start across restarts and resets for a new container", () => {
    const root = mkdtempSync(join(tmpdir(), "sheetplayer-deploy-"));
    try {
      const stamp = join(root, ".sheetplayer-deployed-at");
      const start = () => execFileSync("sh", ["-c", '. "$1"; printf "%s" "$SHEETPLAYER_DEPLOYED_AT"',
        "sh", join(process.cwd(), "deploy/deployment-time.sh")], {
        encoding: "utf8", env: { ...process.env, HOME: root }
      });
      expect(Date.parse(start())).toBeGreaterThan(0);
      writeFileSync(stamp, "2024-01-01T00:00:00Z\n");
      expect(start()).toBe("2024-01-01T00:00:00Z");
      expect(readFileSync(stamp, "utf8")).toBe("2024-01-01T00:00:00Z\n");
      rmSync(stamp);
      expect(start()).not.toBe("2024-01-01T00:00:00Z");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
