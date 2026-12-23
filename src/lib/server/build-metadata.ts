import { execFileSync } from "node:child_process";

type Git = (...args: string[]) => string;

export function resolveBuildMetadata(git: Git, revisionOverride?: string, commitOverride?: string) {
  if (revisionOverride && !/^[1-9]\d*$/.test(revisionOverride)) {
    throw new Error("SHEETPLAYER_REVISION must be a positive integer.");
  }
  if (commitOverride && !/^[a-f\d]{7,64}$/i.test(commitOverride)) {
    throw new Error("SHEETPLAYER_COMMIT must be a hexadecimal commit hash.");
  }

  let revision = revisionOverride ?? null;
  let commit = commitOverride?.toLowerCase() ?? null;
  try {
    if (!commit) {
      const hash = git("rev-parse", "--verify", "HEAD");
      if (/^[a-f\d]{7,64}$/i.test(hash)) commit = hash.toLowerCase();
    }
    if (!revision && git("rev-parse", "--is-shallow-repository") === "false") {
      const count = git("rev-list", "--count", "HEAD");
      if (/^[1-9]\d*$/.test(count)) revision = count;
    }
  } catch {
    // Archive and shallow builds can supply metadata explicitly.
  }
  return { revision, commit };
}

export function buildMetadata() {
  const root = process.env.SHEETPLAYER_GIT_ROOT ?? process.cwd();
  const git: Git = (...args) => execFileSync("git", ["-c", `safe.directory=${root}`, "-C", root, ...args], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"]
  }).trim();
  return resolveBuildMetadata(git, process.env.SHEETPLAYER_REVISION, process.env.SHEETPLAYER_COMMIT);
}
