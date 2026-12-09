/** 极轻量 WebAudio 合成音效：不加载任何音频文件，首帧点击后解锁 */
export class Sfx {
  private ctx: AudioContext | null = null;
  private audioEnabled = true;
  private master: GainNode | null = null;

  get enabled(): boolean { return this.audioEnabled; }
  set enabled(value: boolean) {
    this.audioEnabled = value;
    if (this.master) this.master.gain.value = value ? 0.45 : 0;
  }

  unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.audioEnabled ? 0.45 : 0;
    this.master.connect(this.ctx.destination);
  }

  private tone(freq: number, dur: number, type: OscillatorType, gain = 0.2, slide?: number) {
    if (!this.enabled || !this.ctx || !this.master) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, slide), t + dur);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  private noise(dur: number, gain = 0.25, lp = 1800) {
    if (!this.enabled || !this.ctx || !this.master) return;
    const len = Math.floor(this.ctx.sampleRate * dur);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i += 1) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = lp;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    src.connect(f).connect(g).connect(this.master);
    src.start();
  }

  hit(heavy = false) {
    this.noise(heavy ? 0.16 : 0.08, heavy ? 0.4 : 0.22, heavy ? 900 : 2400);
    this.tone(heavy ? 90 : 160, heavy ? 0.16 : 0.07, 'sine', heavy ? 0.3 : 0.12, heavy ? 50 : 90);
  }

  swing() {
    this.noise(0.07, 0.08, 5200);
  }

  dodge() {
    this.tone(680, 0.12, 'triangle', 0.08, 1500);
    this.noise(0.1, 0.06, 4000);
  }

  cast() {
    this.tone(320, 0.16, 'sawtooth', 0.1, 720);
  }

  ult() {
    this.tone(180, 0.7, 'sawtooth', 0.16, 900);
    this.tone(90, 0.8, 'square', 0.1, 300);
    this.noise(0.5, 0.18, 2600);
  }

  ko() {
    this.tone(220, 0.5, 'square', 0.14, 40);
    this.noise(0.4, 0.3, 700);
  }

  ui() {
    this.tone(520, 0.06, 'triangle', 0.09, 700);
  }

  ready() {
    this.tone(440, 0.1, 'triangle', 0.1);
    setTimeout(() => this.tone(660, 0.14, 'triangle', 0.1), 90);
  }
}
