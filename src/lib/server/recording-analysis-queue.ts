type Job = {
  key: string;
  foreground: boolean;
  signal: AbortSignal;
  run: (signal: AbortSignal) => Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
};

/** Serialize analysis while allowing open scores to interrupt cache warming. */
export class RecordingAnalysisQueue {
  private pending: Job[] = [];
  private active?: { job: Job; pause: AbortController };
  private scheduled = false;

  enqueue(key: string, foreground: boolean, signal: AbortSignal, run: Job["run"]): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.pending.push({ key, foreground, signal, run, resolve, reject });
      this.schedule();
    });
  }

  prioritize(key: string) {
    const job = this.active?.job.key === key ? this.active.job : this.pending.find((item) => item.key === key);
    if (!job) return;
    job.foreground = true;
    this.schedule();
  }

  private schedule() {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.pump();
    });
  }

  private pump() {
    const nextForeground = this.pending.findIndex((job) => job.foreground && !job.signal.aborted);
    if (this.active) {
      if (nextForeground >= 0 && !this.active.job.foreground) this.active.pause.abort();
      return;
    }
    const [job] = this.pending.splice(nextForeground < 0 ? 0 : nextForeground, 1);
    if (!job) return;
    if (job.signal.aborted) {
      job.reject(job.signal.reason);
      this.schedule();
      return;
    }

    const pause = new AbortController();
    this.active = { job, pause };
    const signal = AbortSignal.any([job.signal, pause.signal]);
    void Promise.resolve().then(() => job.run(signal)).then(
      () => job.resolve(),
      (error: unknown) => {
        if (pause.signal.aborted && !job.signal.aborted) this.pending.unshift(job);
        else job.reject(error);
      }
    ).finally(() => {
      this.active = undefined;
      this.schedule();
    });
  }
}
