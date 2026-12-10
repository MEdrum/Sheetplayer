import { applySettingsPatch, diffSettings, mergeSettingsPatches, type SettingsPatch } from "../settings-patch";
import type { Settings } from "../types";

const key = "sheetplayer-pending-settings";

/** Persists local edits immediately and reconciles only changed fields with the server. */
export class BrowserSettings {
  private snapshot: Settings;
  private pending: SettingsPatch = {};
  private sending: SettingsPatch = {};
  private timer: ReturnType<typeof setTimeout> | undefined;
  private active: Promise<void> | undefined;
  private poll: ReturnType<typeof setInterval> | undefined;
  private disposed = false;

  constructor(initial: Settings, private receive: (settings: Settings) => void, private error: (message: string) => void) {
    this.snapshot = structuredClone(initial);
    try {
      this.pending = JSON.parse(localStorage.getItem(key) ?? "{}");
      this.snapshot = applySettingsPatch(this.snapshot, this.pending);
    } catch {
      this.pending = {};
    }
    this.receive(structuredClone(this.snapshot));
    this.poll = setInterval(this.syncVisible, 10000);
    window.addEventListener("online", this.syncVisible);
    document.addEventListener("visibilitychange", this.syncVisible);
    if (Object.keys(this.pending).length) void this.flush();
  }

  private syncVisible = () => {
    if (document.visibilityState === "visible") void this.flush();
  };

  change(settings: Settings): void {
    this.pending = mergeSettingsPatches(this.pending, diffSettings(this.snapshot, settings));
    this.snapshot = structuredClone(settings);
    this.persist();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), 220);
  }

  private persist(): void {
    try {
      const pending = Object.keys(this.sending).length ? mergeSettingsPatches(this.sending, this.pending) : this.pending;
      if (Object.keys(pending).length) localStorage.setItem(key, JSON.stringify(pending));
      else localStorage.removeItem(key);
    } catch {
      // The current tab can still retry if persistent browser storage is unavailable.
    }
  }

  private publish(settings: Settings): void {
    this.snapshot = applySettingsPatch(settings, this.pending);
    this.receive(structuredClone(this.snapshot));
  }

  flush(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.active) return this.active;
    clearTimeout(this.timer);
    const sent = this.pending;
    this.pending = {};
    this.sending = sent;
    this.active = (async () => {
      let failed = false;
      try {
        const response = await fetch("/api/settings", Object.keys(sent).length ? {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(sent)
        } : undefined);
        if (!response.ok) throw new Error();
        this.publish(await response.json());
        this.error("");
      } catch {
        failed = true;
        this.pending = mergeSettingsPatches(sent, this.pending);
        if (Object.keys(sent).length) this.error("Settings will sync when the connection returns.");
      } finally {
        this.active = undefined;
        this.sending = {};
        this.persist();
        if (!failed && Object.keys(this.pending).length && !this.disposed) {
          this.timer = setTimeout(() => void this.flush(), 0);
        }
      }
    })();
    return this.active;
  }

  async reset(settings: Settings): Promise<void> {
    await this.active;
    clearTimeout(this.timer);
    this.pending = {};
    this.persist();
    this.publish(settings);
  }

  async dispose(clear = false): Promise<void> {
    this.disposed = true;
    clearTimeout(this.timer);
    clearInterval(this.poll);
    window.removeEventListener("online", this.syncVisible);
    document.removeEventListener("visibilitychange", this.syncVisible);
    await this.active;
    if (clear) {
      this.pending = {};
      this.persist();
    }
  }
}
