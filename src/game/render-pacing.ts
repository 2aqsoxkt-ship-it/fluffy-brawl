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

const DISPLAY_RATES = [90, 100, 120, 144, 165, 180, 200, 240] as const;
const LOCK_WINDOW = 36;
const SIXTY_PERIOD = 1000 / 60;
const SLOW_INTERVALS = 6;
const RETURN_INTERVALS = 4;

/** Only an observed, steady high callback rate earns a fixed division of that clock.
 * Never request more than 60 draws per second. Input still follows every callback.
 */
export class BattleRenderPacer {
  private readonly fallback = new RenderPacer();
  private intervals: number[] = [];
  private last = -Infinity;
  private candidate = 0;
  private pending = 0;
  private stableRate = 0;
  private phase = 0;
  private bypass = false;
  private slowIntervals = 0;
  private returningIntervals = 0;

  get targetHz(): number {
    return this.stableRate && !this.bypass ? this.stableRate / Math.ceil(this.stableRate / 60) : 60;
  }

  private resetBypass() {
    this.bypass = false;
    this.slowIntervals = this.returningIntervals = 0;
    this.fallback.reset();
  }

  reset() {
    this.last = -Infinity;
    this.intervals.length = 0;
    this.candidate = this.pending = this.stableRate = this.phase = 0;
    this.resetBypass();
  }

  take(now: number): boolean {
    const delta = now - this.last;
    if (delta > 120) this.reset();
    this.last = now;
    if (delta >= 3 && delta <= 120) this.intervals.push(delta);
    if (this.intervals.length >= LOCK_WINDOW) {
      const samples = this.intervals.sort((a, b) => a - b);
      const median = samples[LOCK_WINDOW / 2];
      const rate = DISPLAY_RATES.find(r => Math.abs(median - 1000 / r) <= (1000 / r) * .045);
      const period = rate ? 1000 / rate : 0;
      const good = !!period && samples.filter(d => Math.abs(d - period) <= period * .12).length >= LOCK_WINDOW * .83;
      const next = good ? rate! : 0;
      this.intervals.length = 0;
      if (next !== this.candidate) { this.candidate = next; this.pending = 0; }
      if (++this.pending >= 2 && this.stableRate !== next) {
        this.stableRate = next;
        this.phase = 0;
        this.resetBypass();
        return this.stableRate ? true : this.fallback.take(now, 60);
      }
    }
    if (!this.stableRate) return this.fallback.take(now, 60);
    const stride = Math.ceil(this.stableRate / 60);
    const period = 1000 / this.stableRate;
    const compatibleWith60 = Math.abs(Math.round(SIXTY_PERIOD / period) * period - SIXTY_PERIOD) <= .5;
    if (!compatibleWith60) {
      if (this.bypass) {
        const draw = this.fallback.take(now, 60);
        this.returningIntervals = Math.abs(delta - period) <= period * .10 ? this.returningIntervals + 1 : 0;
        if (this.returningIntervals >= RETURN_INTERVALS) {
          this.resetBypass();
          this.phase = draw ? 0 : stride - 1;
        }
        return draw;
      }
      this.slowIntervals = Math.abs(delta - SIXTY_PERIOD) <= 1 ? this.slowIntervals + 1 : 0;
      if (this.slowIntervals >= SLOW_INTERVALS) {
        // A short run near 60 Hz is enough to stop skipping 60 Hz callbacks,
        // but not enough to forget a good high-refresh cadence during a burst.
        this.bypass = true;
        return this.fallback.take(now, 60);
      }
    }
    // Account for a missed callback without scheduling several back-to-back draws.
    this.phase += Math.max(1, Math.round(delta / period));
    if (this.phase < stride) return false;
    this.phase %= stride;
    return true;
  }
}
