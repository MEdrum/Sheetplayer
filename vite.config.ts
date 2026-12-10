import { alphaTab } from "@coderline/alphatab-vite";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

export default defineConfig({ plugins: [sveltekit(), alphaTab()] });
