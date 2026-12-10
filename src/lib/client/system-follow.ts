interface SystemBounds {
  y: number;
  h: number;
}

interface FollowPosition {
  system: SystemBounds;
  pendingUntil: number | null;
}

function hasVisibleStaffSpace(system: SystemBounds, top: number, height: number): boolean {
  const overlap = Math.min(top + height, system.y + system.h) - Math.max(top, system.y);
  return overlap >= Math.min(24, system.h, height);
}

/** Turns whole systems while keeping the reader's scroll offset within the system. */
export class SystemFollow {
  private last: FollowPosition | null = null;
  private previousTick = -1;

  reset(): void {
    this.last = null;
    this.previousTick = -1;
  }

  move(current: SystemBounds, upcoming: SystemBounds | null, tick: number, endTick: number, seek: boolean, viewport: { top: number; height: number }, visibleSystem: SystemBounds, tempo: number): number | null {
    if (seek || tick < this.previousTick) {
      if (this.last) this.last.pendingUntil = null;
    }
    this.previousTick = tick;
    this.last ??= { system: seek ? visibleSystem : current, pendingUntil: null };

    if (this.last.pendingUntil !== null && tick < this.last.pendingUntil) {
      return hasVisibleStaffSpace(this.last.system, viewport.top, viewport.height) ? null : this.last.system.y;
    }

    const leadTicks = 75 * 960 * tempo / 60000;
    const anticipate = !seek && upcoming !== null && upcoming.y > current.y && tick >= endTick - leadTicks;
    const target = anticipate ? upcoming : current;
    const previous = this.last.system;
    this.last = { system: target, pendingUntil: anticipate ? endTick : null };

    const nextTop = hasVisibleStaffSpace(previous, viewport.top, viewport.height)
      ? Math.max(0, viewport.top + target.y - previous.y)
      : target.y;
    const top = hasVisibleStaffSpace(target, nextTop, viewport.height) ? nextTop : target.y;
    return top === viewport.top ? null : top;
  }
}
