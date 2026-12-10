interface FollowPosition {
  system: number;
  pendingUntil: number | null;
}

/** Turns whole systems while keeping the reader's scroll offset within the system. */
export class SystemFollow {
  private last: FollowPosition | null = null;
  private previousTick = -1;

  reset(): void {
    this.last = null;
    this.previousTick = -1;
  }

  move(current: number, upcoming: number | null, tick: number, endTick: number, seek: boolean, scrollTop: number, visibleSystem: number, tempo: number): number | null {
    if (seek || tick < this.previousTick) {
      if (this.last) this.last.pendingUntil = null;
    }
    this.previousTick = tick;
    this.last ??= { system: seek ? visibleSystem : current, pendingUntil: null };
    if (this.last.pendingUntil !== null && tick < this.last.pendingUntil) return null;
    const leadTicks = 75 * 960 * tempo / 60000;
    const anticipate = !seek && upcoming !== null && upcoming > current && tick >= endTick - leadTicks;
    const target = anticipate ? upcoming : current;
    if (target === this.last.system) return null;
    const nextTop = Math.max(0, scrollTop + target - this.last.system);
    this.last = { system: target, pendingUntil: anticipate ? endTick : null };
    return nextTop;
  }
}
