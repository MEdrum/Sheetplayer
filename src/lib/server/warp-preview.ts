import { error } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AlignmentNote } from "$lib/client/alignment-features";

export type WarpPreviewSection = {
  id: "opening" | "change" | "ending";
  from: number;
  to: number;
  notes: AlignmentNote[];
};

export type WarpPreviewGuide = {
  title: string;
  recordingDate: string;
  sections: WarpPreviewSection[];
};

function candidateDirectory(candidate: string) {
  if (!/^[a-z0-9][a-z0-9-]{0,95}$/.test(candidate)) throw error(404, "Preview not found.");
  return join(env.DATA_DIR ?? "./data", "warp-candidates", candidate);
}

async function previewFile(path: string) {
  try {
    return await readFile(path);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") throw error(404, "Preview not found.");
    throw cause;
  }
}

export async function readWarpPreviewGuide(candidate: string): Promise<WarpPreviewGuide> {
  const guide = await previewFile(join(candidateDirectory(candidate), "preview-guide.json"));
  return JSON.parse(guide.toString("utf8")) as WarpPreviewGuide;
}

export async function readWarpPreviewAudio(candidate: string, clip: string) {
  if (!/^(opening|change|ending)-[AB]\.m4a$/.test(clip)) throw error(404, "Preview clip not found.");
  return previewFile(join(candidateDirectory(candidate), clip));
}
