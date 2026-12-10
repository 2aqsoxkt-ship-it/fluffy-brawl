/** Draw scheduling only. The input/simulation callback must run regardless of the result. */
export class RenderPacer {
  private next = -Infinity;
  private period = 0;
  private lastDraw = -Infinity;
  private lastFrame = -Infinity;

  reset() {
    this.next = this.lastDraw = this.lastFrame = -Infinity;
  }

  take(now: number, hz: number): boolean {
    const period = 1000 / hz;
    if (period !== this.period) {
      this.period = period;
      this.next = now;
    }
    const frameInterval = now - this.lastFrame;
    this.lastFrame = now;
    if (now < this.next - .65) {
      // A native 60 Hz callback can be a little early, especially after a missed vsync.
      // Do not turn one late frame into a second missed frame.
      if (frameInterval < period * .87 || now - this.lastDraw < period * .87) return false;
      this.next = now;
    }
    this.lastDraw = now;
    this.next = now - this.next >= period ? now + period : this.next + period;
    return true; // no catch-up draws after losing a frame or switching tabs
  }
}
