export const recordingFadeSeconds = 0.035;
const driftThreshold = 0.25;
const driftHold = 1.25;
const correctionCooldown = 8;

/** Keep the media clock steady. Resync only after a transport jump or sustained drift. */
export class RecordingSync {
  private phase: "idle" | "fading" | "seeking" = "idle";
  private fadedAt = 0;
  private lastSeek = -Infinity;
  private driftSince: number | null = null;
  private driftDirection = 0;
  private pendingJump = false;

  get quiet() { return this.phase !== "idle"; }

  update(now: number, error: number, mediaReady: boolean, audible: boolean, jump: boolean) {
    this.pendingJump ||= jump;
    if (this.phase === "fading") {
      if (now < this.fadedAt) return;
      return this.seek(now);
    }
    if (this.phase === "seeking") {
      if (!mediaReady) return;
      this.phase = "idle";
    }
    if (this.pendingJump && mediaReady) {
      this.pendingJump = false;
      if (Math.abs(error) > 0.04) return audible ? this.fade(now) : this.seek(now);
    }
    if (!mediaReady || !audible || now - this.lastSeek < correctionCooldown || Math.abs(error) < driftThreshold) {
      this.driftSince = null;
      return;
    }
    const direction = Math.sign(error);
    if (this.driftSince === null || direction !== this.driftDirection) {
      this.driftSince = now;
      this.driftDirection = direction;
    }
    if (now - this.driftSince >= driftHold) return this.fade(now);
  }

  private fade(now: number) {
    this.phase = "fading";
    this.fadedAt = now + recordingFadeSeconds;
    return "fade";
  }

  private seek(now: number) {
    this.phase = "seeking";
    this.lastSeek = now;
    this.pendingJump = false;
    this.driftSince = null;
    return "seek";
  }

  reset() {
    this.phase = "idle";
    this.lastSeek = -Infinity;
    this.driftSince = null;
    this.pendingJump = false;
  }
}
