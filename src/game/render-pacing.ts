/** Draw scheduling only. The input/simulation callback must run regardless of the result. */
export class RenderPacer {
  private next = -Infinity;
  private period = 0;

  reset() {
    this.next = -Infinity;
  }

  take(now: number, hz: number): boolean {
    const period = 1000 / hz;
    if (period !== this.period) {
      this.period = period;
      this.next = now;
    }
    // rAF timestamps and actual display refresh vary slightly around the ideal grid.
    if (now < this.next - .65) return false;
    this.next = now - this.next >= period ? now + period : this.next + period;
    return true; // no catch-up draws after losing a frame or switching tabs
  }
}
