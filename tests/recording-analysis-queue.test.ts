import { expect, it } from "vitest";
import { RecordingAnalysisQueue } from "../src/lib/server/recording-analysis-queue";

it("interrupts unrelated background work and resumes it after all open-score recordings", async () => {
  const queue = new RecordingAnalysisQueue();
  const signal = new AbortController().signal;
  const events: string[] = [];
  let started!: () => void;
  const active = new Promise<void>((resolve) => { started = resolve; });
  let attempts = 0;
  const background = queue.enqueue("background", false, signal, async (runSignal) => {
    events.push(++attempts === 1 ? "background started" : "background resumed");
    if (attempts > 1) return;
    started();
    await new Promise<void>((_, reject) => {
      runSignal.addEventListener("abort", () => {
        events.push("background interrupted");
        reject(runSignal.reason);
      }, { once: true });
    });
  });
  const queued = queue.enqueue("waiting", false, signal, async () => { events.push("waiting"); });

  await active;
  const first = queue.enqueue("first", true, signal, async () => { events.push("first"); });
  const second = queue.enqueue("second", true, signal, async () => { events.push("second"); });
  await Promise.all([background, queued, first, second]);

  expect(events).toEqual(["background started", "background interrupted", "first", "second", "background resumed", "waiting"]);
});

it("promotes a recording already being analyzed without starting it again", async () => {
  const queue = new RecordingAnalysisQueue();
  const signal = new AbortController().signal;
  const events: string[] = [];
  let started!: () => void;
  const active = new Promise<void>((resolve) => { started = resolve; });
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const background = queue.enqueue("open-score", false, signal, async (runSignal) => {
    started();
    await held;
    expect(runSignal.aborted).toBe(false);
    events.push("open-score");
  });
  await active;
  const foreground = queue.enqueue("another recording", true, signal, async () => { events.push("another recording"); });
  queue.prioritize("open-score");
  release();
  await Promise.all([background, foreground]);
  expect(events).toEqual(["open-score", "another recording"]);
});
