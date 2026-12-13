import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { alphaTab } from "@coderline/alphatab-vite";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

function buildRevision(): string {
  const override = process.env.SHEETPLAYER_REVISION;
  if (override && /^[1-9]\d*$/.test(override)) return override;

  const sourceRevision = readFileSync(new URL("./REVISION", import.meta.url), "utf8").trim();
  if (!/^[1-9]\d*$/.test(sourceRevision)) throw new Error("REVISION must contain a positive integer.");

  const root = process.env.SHEETPLAYER_GIT_ROOT ?? process.cwd();
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", `safe.directory=${root}`, "-C", root, ...args], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"]
    }).trim();
    if (git("rev-parse", "--is-shallow-repository") === "false") {
      const count = git("rev-list", "--count", "HEAD");
      if (/^\d+$/.test(count) && Number(count) >= Number(sourceRevision)) return count;
    }
  } catch {
    // Source archives can build without Git metadata.
  }
  return sourceRevision;
}

export default defineConfig({
  plugins: [sveltekit(), alphaTab()],
  define: { __SHEETPLAYER_REVISION__: JSON.stringify(buildRevision()) }
});
