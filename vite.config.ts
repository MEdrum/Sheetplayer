import { build } from "esbuild";
import { alphaTab } from "@coderline/alphatab-vite";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";
import { buildMetadata } from "./src/lib/server/build-metadata";

const metadata = buildMetadata();

export default defineConfig({
  plugins: [sveltekit(), alphaTab(), {
    name: "recording-timing-worker",
    resolveId: (id) => id === "virtual:recording-timing-worker" ? "\0" + id : undefined,
    async load(id) {
      if (id !== "\0virtual:recording-timing-worker") return;
      const result = await build({
        entryPoints: ["src/lib/server/recording-timing-worker.ts"],
        bundle: true, packages: "external", platform: "node", format: "cjs", write: false, metafile: true
      });
      for (const input of Object.keys(result.metafile.inputs)) this.addWatchFile(input);
      return "export default " + JSON.stringify(result.outputFiles[0].text);
    }
  }],
  define: {
    __SHEETPLAYER_REVISION__: JSON.stringify(metadata.revision),
    __SHEETPLAYER_COMMIT__: JSON.stringify(metadata.commit)
  }
});
