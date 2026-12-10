import type { InputFrame } from '../../shared/types.js';

const ACTIONS = ['attack', 'charge', 's1', 's2', 's3', 'dodge', 'ult', 'utility', 'swap'] as const;
const RECORD_MS = 15000;
const SAMPLE_LIMIT = 4200;
const EVENT_LIMIT = 1024;
type PointerStep = { button: string; type: string; observed: number; eventTime: number };
type CommandStep = { name: string; sent: number; gesture?: PointerStep; ack?: number; submitted?: number };
type MotionSend = { source: 'start' | 'turn' | 'stop'; gesture?: PointerStep; sent: number };

function distribution(values: number[]) {
  const a = values.filter(x => Number.isFinite(x) && x >= 0).sort((x, y) => x - y);
  const p = (q: number) => a.length ? +a[Math.floor((a.length - 1) * q)].toFixed(1) : null;
  return { count: a.length, p50: p(.50), p95: p(.95), max: p(1) };
}
function gaps(times: number[]) {
  return times.slice(1).map((t, i) => t - times[i]);
}
const boundedPush = <T>(list: T[], item: T, limit: number) => {
  if (list.length < limit) list.push(item);
};
export function normalizePointerTime(time: number, now: number, timeOrigin: number) {
  const relative = time >= 1e11 ? time - timeOrigin : time;
  return Number.isFinite(relative) && relative >= 0 && relative <= now + 2 ? Math.min(relative, now) : now;
}

/** Numeric sample production has no DOM or network dependencies. */
export class MatchPerfSamples {
  readonly start: number;
  private readonly callbacks: number[] = [];
  private readonly draws: number[] = [];
  private readonly pings: number[] = [];
  private readonly gestures: PointerStep[] = [];
  private readonly actions = new Map<number, CommandStep>();
  private readonly movement: MotionSend[] = [];
  private lastSector: number | undefined;
  private lastStick = -Infinity;
  private firstTick: number | undefined;
  private latestTick: number | undefined;
  private acceptedSnapshots = 0;
  private readonly usedGestures = new Set<PointerStep>();

  constructor(start: number) { this.start = start; }

  callback(timestamp: number) { boundedPush(this.callbacks, timestamp, SAMPLE_LIMIT); }
  submit(timestamp: number, seq?: number, at = timestamp) {
    boundedPush(this.draws, timestamp, SAMPLE_LIMIT);
    const action = seq === undefined ? undefined : this.actions.get(seq);
    if (action && at >= action.sent) action.submitted ??= at;
  }
  rtt(ms: number) { boundedPush(this.pings, ms, 64); }

  pointer(step: PointerStep) {
    if (step.button === 'stick' && step.type === 'pointermove') {
      if (step.observed - this.lastStick < 24 || this.gestures.length >= EVENT_LIMIT) return;
      this.lastStick = step.observed;
    }
    boundedPush(this.gestures, step, EVENT_LIMIT);
  }

  private nearest(button: string, at: number, maxAge: number, allowed: string[]) {
    for (let i = this.gestures.length - 1; i >= 0; i--) {
      const step = this.gestures[i];
      if (step.observed < at - maxAge) break;
      if (step.button !== button || !allowed.includes(step.type) || this.usedGestures.has(step) || step.observed > at + 2) continue;
      this.usedGestures.add(step);
      return step;
    }
    return undefined;
  }

  input(frame: InputFrame, at: number) {
    const name = ACTIONS.find(a => frame[a]);
    if (name && this.actions.size < EVENT_LIMIT) {
      const control = name === 'charge' ? 'attack' : name;
      const mode = name === 'attack' ? ['pointerdown'] : name === 'charge' || name === 'dodge'
        ? ['pointerup'] : ['pointerdown', 'pointerup'];
      this.actions.set(frame.seq, { name, sent: at, gesture: this.nearest(control, at, 350, mode) });
    }
    const directional = Math.hypot(frame.mx, frame.mz) > .08;
    const old = this.lastSector;
    const next = directional ? Math.round(Math.atan2(frame.mx, frame.mz) / (Math.PI / 4)) : undefined;
    this.lastSector = next;
    if (old === next || next !== undefined && old !== undefined && Math.abs(next - old) === 8) return;
    const source = next === undefined ? 'stop' : old === undefined ? 'start' : 'turn';
    const allowed = next === undefined ? ['pointerup', 'pointercancel'] : ['pointermove', 'pointerdown'];
    boundedPush(this.movement, { source, gesture: this.nearest('stick', at, 180, allowed), sent: at }, EVENT_LIMIT);
  }

  snapshot(tick: number, seq: number | undefined, at: number) {
    if (!Number.isFinite(tick) || this.latestTick !== undefined && tick <= this.latestTick) return;
    this.firstTick ??= tick;
    this.latestTick = tick;
    this.acceptedSnapshots++;
    const action = seq === undefined ? undefined : this.actions.get(seq);
    if (action && at >= action.sent) action.ack ??= at;
  }

  report(end: number) {
    const actions = [...this.actions.values()];
    const submissions = gaps(this.draws), callbacks = gaps(this.callbacks);
    const move = this.movement.filter(m => !!m.gesture);
    const diff = (after?: number, before?: number) =>
      after === undefined || before === undefined ? NaN : Math.max(0, after - before);
    return {
      schema: 1,
      durationMs: Math.round(end - this.start),
      callbackIntervalsMs: distribution(callbacks),
      renderSubmissionIntervalsMs: distribution(submissions),
      submissionsOver33ms: submissions.filter(t => t > 33.5).length,
      submissionsOver50ms: submissions.filter(t => t > 50.2).length,
      rttMs: distribution(this.pings),
      pointerDispatchToListenerMs: distribution(this.gestures.map(e => e.observed - e.eventTime)),
      movement: {
        gestureMatchedCommands: move.length,
        touchToSendMs: distribution(move.map(m => diff(m.sent, m.gesture?.observed))),
      },
      action: {
        sent: actions.length,
        acked: actions.filter(a => a.ack !== undefined).length,
        touchMatched: actions.filter(a => a.gesture).length,
        touchToSendMs: distribution(actions.map(a => diff(a.sent, a.gesture?.observed))),
        sendToAuthorityReceiptMs: distribution(actions.map(a => diff(a.ack, a.sent))),
        touchToAuthorityReceiptMs: distribution(actions.map(a => diff(a.ack, a.gesture?.observed))),
        touchToFirstActionSubmissionMs: distribution(actions.map(a => diff(a.submitted, a.gesture?.observed))),
      },
      snapshots: this.acceptedSnapshots,
      simulationTicks: this.latestTick === undefined ? 0 : this.latestTick - (this.firstTick ?? this.latestTick),
    };
  }
}

const TEXT_STYLE = 'background:#122337;color:#e8f9ff;border:1px solid #6e97b0;border-radius:7px;padding:6px 9px;font:12px/1.3 system-ui,sans-serif';
const pointerKinds = ['pointerdown', 'pointerup', 'pointermove', 'pointercancel'] as const;

/** Only a visited ?perf=1 page offers this opt-in, in-memory diagnostic. */
export class MatchPerfCapture {
  static attach(search: string, host: HTMLElement) {
    return new URLSearchParams(search).get('perf') === '1' ? new MatchPerfCapture(host) : null;
  }

  private readonly root = document.createElement('div');
  private readonly button = document.createElement('button');
  private readonly dialog = document.createElement('div');
  private readonly output = document.createElement('textarea');
  private sample: MatchPerfSamples | null = null;
  private timer = 0;
  private inFight = false;
  private disposed = false;
  private result: string | null = null;
  private countdown = -1;

  private constructor(host: HTMLElement) {
    this.root.style.cssText = 'position:absolute;z-index:70;bottom:max(5px,env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);pointer-events:none;width:max-content;max-width:88%;';
    this.root.setAttribute('data-match-perf', '');
    this.root.hidden = true;
    this.button.type = 'button';
    this.button.style.cssText = TEXT_STYLE + ';display:block;margin:auto;pointer-events:none';
    this.button.textContent = '性能测试 · 等待对局';
    this.button.disabled = true;
    this.button.addEventListener('click', () => {
      if (this.sample) return;
      if (this.result) this.openResult();
      else if (this.inFight) this.start();
    });
    this.dialog.hidden = true;
    this.dialog.style.cssText = TEXT_STYLE + ';pointer-events:auto;width:min(340px,82vw);box-sizing:border-box;font-size:12px';
    const message = document.createElement('p');
    message.textContent = '只在本机生成，不上传。渲染提交不是手机屏幕帧。可以复制报告。';
    this.output.readOnly = true;
    this.output.setAttribute('aria-label', '本机性能报告');
    this.output.style.cssText = 'width:100%;height:96px;box-sizing:border-box;background:#081421;color:#e8f9ff;user-select:text;-webkit-user-select:text;';
    const action = (label: string, work: () => void) => {
      const element = document.createElement('button');
      element.textContent = label;
      element.type = 'button';
      element.style.cssText = TEXT_STYLE;
      element.addEventListener('click', work);
      return element;
    };
    this.dialog.append(message, this.output,
      action('复制', () => {
        this.output.focus(); this.output.select();
        if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(this.output.value).catch(() => {});
      }),
      action('再测', () => {
        this.dialog.hidden = true;
        this.result = null;
        if (this.inFight) this.start(); else this.updateButton();
      }),
      action('关闭报告', () => { this.dialog.hidden = true; }),
      action('退出测试', () => this.dispose()));
    this.root.append(this.button, this.dialog);
    host.append(this.root);
    for (const k of pointerKinds) window.addEventListener(k, this.onPointer, { capture: true, passive: true });
    document.addEventListener('visibilitychange', this.onHidden);
  }

  onFrame(rafTimestampMs: number, inFight: boolean) {
    if (this.disposed) return;
    if (this.inFight !== inFight) {
      this.inFight = inFight;
      if (!inFight && this.sample) this.finish('round-ended');
      this.updateButton();
    }
    if (!this.sample) return;
    this.sample.callback(rafTimestampMs);
    const seconds = Math.max(0, Math.ceil((this.sample.start + RECORD_MS - rafTimestampMs) / 1000));
    if (seconds !== this.countdown) {
      this.countdown = seconds;
      this.button.textContent = '测量中 · ' + seconds + '秒';
    }
  }

  onSubmit(rafTimestampMs: number, localPoseSequence?: number) {
    this.sample?.submit(rafTimestampMs, localPoseSequence, performance.now());
  }

  onInput(frame: InputFrame, at?: number) { this.sample?.input(frame, at ?? performance.now()); }
  onSnapshot(tick: number, localActionSequence: number | undefined, at?: number) {
    this.sample?.snapshot(tick, localActionSequence, at ?? performance.now());
  }
  onRtt(milliseconds: number) { this.sample?.rtt(milliseconds); }

  dispose() {
    this.disposed = true;
    window.clearTimeout(this.timer);
    for (const k of pointerKinds) window.removeEventListener(k, this.onPointer, true);
    document.removeEventListener('visibilitychange', this.onHidden);
    this.root.remove();
    this.sample = null;
    this.result = null;
  }

  private readonly onPointer = (event: PointerEvent) => {
    if (!this.sample || !event.isTrusted || !(event.target instanceof Element)) return;
    const id = event.target.closest('#controls-root [data-a]')?.getAttribute('data-a')
      ?? (event.target.closest('.stick-zone') ? 'stick' : null);
    if (!id || id !== 'stick' && event.type === 'pointermove') return;
    const observed = performance.now();
    this.sample.pointer({button:id, type:event.type, observed,
      eventTime:normalizePointerTime(event.timeStamp, observed, performance.timeOrigin)});
  };

  private readonly onHidden = () => { if (document.hidden && this.sample) this.finish('page-hidden'); };

  private start() {
    this.sample = new MatchPerfSamples(performance.now());
    this.countdown = -1;
    this.dialog.hidden = true;
    this.updateButton();
    this.timer = window.setTimeout(() => this.finish('finished'), RECORD_MS);
  }

  private finish(reason: string) {
    if (!this.sample) return;
    window.clearTimeout(this.timer);
    const measured = this.sample.report(performance.now());
    this.sample = null;
    const viewport = {width:window.innerWidth,height:window.innerHeight,dpr:window.devicePixelRatio};
    this.result = JSON.stringify({ ...measured, reason, viewport, weChatUserAgent:/MicroMessenger/i.test(navigator.userAgent),
      caveat:'Render submissions are not physical screen presentation. An unacknowledged action can be locked/cancelled by game rules.' }, null, 2);
    this.updateButton();
  }

  private updateButton() {
    this.root.hidden = !this.inFight && !this.result && !this.sample;
    const reportOutsideBattle = !this.inFight && !!this.result;
    this.root.style.top = reportOutsideBattle ? 'max(5px,env(safe-area-inset-top))' : '';
    this.root.style.bottom = reportOutsideBattle ? 'auto' : 'max(5px,env(safe-area-inset-bottom))';
    this.button.disabled = this.sample !== null || !this.result && !this.inFight;
    this.button.style.pointerEvents = this.button.disabled ? 'none' : 'auto';
    this.button.textContent = this.result ? '查看本机报告' : this.inFight ? '测 15 秒' : '性能测试 · 等待对局';
  }

  private openResult() {
    this.output.value = this.result ?? '';
    this.dialog.hidden = false;
  }
}
