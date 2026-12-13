import { execFileSync } from "node:child_process";
import { alphaTab } from "@coderline/alphatab-vite";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

function buildRevision(): string {
  const override = process.env.SHEETPLAYER_REVISION;
  if (override && /^\d+$/.test(override)) return override;

  const root = process.env.SHEETPLAYER_GIT_ROOT ?? process.cwd();
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", `safe.directory=${root}`, "-C", root, ...args], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"]
    }).trim();
    if (git("rev-parse", "--is-shallow-repository") === "false") {
      const count = git("rev-list", "--count", "HEAD");
      if (/^\d+$/.test(count)) return count;
    }
  } catch {
    // Source archives can build without Git metadata.
  }
  return "0";
}

export default defineConfig({
  plugins: [sveltekit(), alphaTab()],
  define: { __SHEETPLAYER_REVISION__: JSON.stringify(buildRevision()) }
});
