import {
  getPracticeChallenge, parsePracticeRecords, PRACTICE_CHALLENGES, PRACTICE_MEDALS, PRACTICE_RECORDS_KEY,
  PracticeAttempt, withPracticeResult,
} from '../shared/practice-challenges.js';
import type {
  PracticeChallenge, PracticeChallengeId, PracticeProgress, PracticeRecord, PracticeRecords, PracticeResult,
} from '../shared/practice-challenges.js';
import { getChar } from '../shared/characters.js';
import { getStage } from '../shared/stages.js';
import type { InputFrame, Snapshot } from '../shared/types.js';
import { TECHNIQUE_DRILLS } from '../shared/technique-drills.js';
import type { PracticeScenario, TechniqueDrill, TechniqueGrader } from '../shared/technique-drills.js';

interface PracticeHubOptions {
  readonly onStart: (challenge: PracticeScenario) => void;
  readonly onBack: () => void;
  readonly host?: HTMLElement;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'>;
}

const seconds = (time: number) => time.toFixed(1) + ' 秒';
const goalText = (goal: number, def: PracticeChallenge) => goal + ' ' + def.unit;

function bestText(record: PracticeRecord | undefined) {
  return record ? `${PRACTICE_MEDALS[record.medal]} · ${seconds(record.elapsedSec)}` : '暂无记录';
}

const ICONS: Record<PracticeChallengeId, string> = {
  damage: '<path d="M19 2 4 14h7l-2 8L20 9h-7l6-7Z"/>',
  'chip-route': '<path d="m12 2 8 5v10l-8 5-8-5V7l8-5Z"/><path d="m12 7 4 2.5v5L12 17l-4-2.5v-5L12 7Z"/>',
  defense: '<path d="m12 2 8 3.5v6c0 5-3 8.5-8 10.5-5-2-8-5.5-8-10.5v-6L12 2Z"/><path d="m8.5 12 2.2 2.2 4.8-5"/>',
};

function icon(id: PracticeChallengeId) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[id]}</svg>`;
}

interface ProgressNodes {
  readonly value: HTMLElement;
  readonly goal: HTMLElement;
  readonly bar: HTMLProgressElement;
  readonly medal: HTMLElement;
}

/** Offline-only challenge selector, in-fight objective strip and result dialog. */
export class PracticeHub {
  private readonly host: HTMLElement;
  private records: PracticeRecords;
  private attempt: PracticeAttempt | null = null;
  private technique: { def: TechniqueDrill; grader: TechniqueGrader; finished: boolean } | null = null;
  private techniqueNodes: { state: HTMLElement; steps: HTMLElement[]; hint: HTMLElement } | null = null;
  private lastTechniqueStage = -1;
  private layer: HTMLElement | null = null;
  private progressNodes: ProgressNodes | null = null;
  private priorFocus: HTMLElement | null = null;
  private inertRestore = new Map<HTMLElement, boolean>();
  private rendered: { score?: number; medal?: number; goal?: number | null; status?: string } = {};

  constructor(private readonly options: PracticeHubOptions) {
    this.host = options.host ?? document.querySelector<HTMLElement>('#app') ?? document.body;
    try {
      const stored = (options.storage ?? localStorage).getItem(PRACTICE_RECORDS_KEY);
      this.records = stored ? parsePracticeRecords(JSON.parse(stored)) : {};
    } catch {
      this.records = {};
    }
  }

  open() {
    this.close(false);
    const shell = this.modal('practice-select', `
      <header class="practice-header">
        <div><p class="practice-kicker">单机 · 挑战练习</p><h2 id="practice-title">试炼场</h2></div>
        <button class="practice-secondary" data-practice="back" type="button">返回大厅</button>
      </header>
      <section class="practice-technique-menu" aria-label="实操教学">
        <p class="practice-intro"><b>实操教学</b> · 每项都可反复练，不影响好友房。</p>
        <div class="practice-technique-buttons">${TECHNIQUE_DRILLS.map(def => `
          <button type="button" data-technique="${def.id}"><b>${def.name}</b><small>${def.short}</small></button>
        `).join('')}</div>
      </section>
      <p class="practice-intro">奖牌挑战 · 最佳成绩保存在本机</p>
      <div class="practice-grid">
        ${PRACTICE_CHALLENGES.map((def: PracticeChallenge, index) => `
          <article class="practice-card" data-trial="${def.id}">
            <div class="practice-card-meta"><span class="practice-symbol">${icon(def.id)}</span>
              <span>${String(index + 1).padStart(2, '0')} · ${def.category}</span>
              <span class="practice-limit">${def.rules.durationSec} 秒</span>
            </div>
            <h3>${def.name}</h3>
            <p class="practice-map">${getStage(def.stageId).name} · ${def.botMode === 'active' ? '实战人机' : '站桩人机'}${def.opponentCharId ? ' · ' + getChar(def.opponentCharId).name : ''}</p>
            <p class="practice-objective">${def.objective}</p>
            <div class="practice-thresholds" aria-label="奖牌目标">
              ${def.thresholds.map((target, index) => `<span data-medal="${index + 1}" title="${PRACTICE_MEDALS[index + 1]}"><i aria-hidden="true"></i>${['铜', '银', '金'][index]} ${target}</span>`).join('')}
              <small>${def.unit}</small>
            </div>
            <p class="practice-record" data-medal="${this.records[def.id]?.medal ?? 0}"><span>本机最佳</span><strong>${bestText(this.records[def.id])}</strong></p>
            <button type="button" class="practice-primary" data-challenge="${def.id}" aria-label="挑战：${def.name}">开始挑战</button>
          </article>
        `).join('')}
      </div>
    `);
    shell.querySelector<HTMLButtonElement>('[data-practice="back"]')!.onclick = () => this.back();
    for (const def of TECHNIQUE_DRILLS) {
      shell.querySelector<HTMLButtonElement>('[data-technique="' + def.id + '"]')!.onclick = () => this.start(def);
    }
    for (const def of PRACTICE_CHALLENGES) {
      shell.querySelector<HTMLButtonElement>('[data-challenge="' + def.id + '"]')!.onclick = () => this.start(def);
    }
    shell.focus({ preventScroll: true });
  }

  begin(id: PracticeChallengeId, localId: string) {
    this.close(false);
    const def = getPracticeChallenge(id);
    this.attempt = new PracticeAttempt(def, localId);
    const strip = document.createElement('aside');
    strip.className = 'practice-live';
    strip.dataset.trial = def.id;
    strip.setAttribute('aria-label', '挑战进度');
    strip.innerHTML = `
      <div class="practice-live-head"><span>${icon(def.id)}<b>${def.name}</b></span><strong data-v="medal"></strong></div>
      <div class="practice-live-score"><span><b data-v="value">0</b> <span data-v="unit">${def.unit}</span></span><span data-v="goal"></span></div>
      <progress max="${def.thresholds[2]}" value="0" aria-label="${def.name}：金牌目标"></progress>
      <small title="${def.hint}">${def.hint}</small>
    `;
    this.progressNodes = {
      value: strip.querySelector('[data-v="value"]')!,
      goal: strip.querySelector('[data-v="goal"]')!, bar: strip.querySelector('progress')!, medal: strip.querySelector('[data-v="medal"]')!,
    };
    this.layer = strip;
    this.host.append(strip);
    this.renderProgress(this.attempt.progress);
  }

  beginTechnique(def: TechniqueDrill, grader: TechniqueGrader) {
    this.close(false);
    this.technique = { def, grader, finished: false };
    const strip = document.createElement('aside');
    strip.className = 'practice-live technique-live';
    strip.dataset.technique = def.id;
    strip.setAttribute('aria-label', '实操教学进度');
    strip.innerHTML = `
      <div class="practice-live-head"><b>${def.name}</b><strong data-v="lesson-state">准备</strong></div>
      <ol>${def.steps.map((step, index) => `<li><span>${index + 1}</span>${step}</li>`).join('')}</ol>
      <p data-v="lesson-hint" aria-live="polite"></p>
    `;
    this.techniqueNodes = {
      state: strip.querySelector('[data-v="lesson-state"]')!,
      steps: Array.from(strip.querySelectorAll('li')),
      hint: strip.querySelector('[data-v="lesson-hint"]')!,
    };
    this.layer = strip;
    this.host.append(strip);
    this.renderTechnique('countdown');
  }

  observeInput(frame: InputFrame) { this.technique?.grader.observeInput(frame); }
  resetTechniqueInput() { this.technique?.grader.resetInput?.(); }

  /** Feed every local snapshot. Returns non-null once, after showing the result. */
  update(snap: Snapshot): PracticeResult | { completed: boolean } | null {
    const lesson = this.technique;
    if (lesson && !lesson.finished) {
      lesson.grader.update(snap);
      const completed = lesson.grader.stage >= lesson.def.steps.length;
      if (completed || snap.phase === 'ended') {
        lesson.finished = true;
        this.showTechniqueResult(lesson.def, completed, lesson.grader.hint);
        return { completed };
      }
      this.renderTechnique(snap.phase);
      return null;
    }
    if (!this.attempt) return null;
    const result = this.attempt.update(snap);
    if (!result) {
      this.renderProgress(this.attempt.progress);
      return null;
    }
    const updated = withPracticeResult(this.records, result);
    if (updated.improved) {
      this.records = updated.records;
      try {
        (this.options.storage ?? localStorage).setItem(PRACTICE_RECORDS_KEY, JSON.stringify(this.records));
      } catch { /* challenge and session records still work without storage */ }
    }
    this.showResult(result, updated.improved);
    return result;
  }

  close(restoreFocus = false) {
    this.attempt = null;
    this.technique = null;
    this.removeLayer(restoreFocus);
  }

  private start(def: PracticeScenario) {
    this.close(false);
    this.options.onStart(def);
  }

  private back() {
    this.close(true);
    this.options.onBack();
  }

  private renderProgress(progress: PracticeProgress) {
    const nodes = this.progressNodes;
    if (!nodes) return;
    if (this.rendered.score !== progress.score) {
      this.rendered.score = progress.score;
      nodes.value.textContent = String(progress.score);
      nodes.bar.value = Math.min(progress.score, progress.challenge.thresholds[2]);
    }
    if (this.rendered.medal !== progress.medal) {
      this.rendered.medal = progress.medal;
      nodes.medal.textContent = progress.medal === 0 ? '挑战' : PRACTICE_MEDALS[progress.medal];
      nodes.medal.dataset.medal = String(progress.medal);
    }
    if (this.rendered.goal !== progress.nextGoal || this.rendered.status !== progress.status) {
      this.rendered.goal = progress.nextGoal;
      this.rendered.status = progress.status;
      const next = Math.min(progress.medal + 1, 3);
      nodes.goal.textContent = progress.nextGoal === null ? '已达成' :
        `${PRACTICE_MEDALS[next]}目标 ${progress.nextGoal}`;
    }
  }

  private showResult(result: PracticeResult, improved: boolean) {
    const { challenge: def, medal } = result;
    const nextGoal = medal === 3 ? '最高奖牌已达成' :
      `离${PRACTICE_MEDALS[medal + 1]}还差 ${goalText(def.thresholds[medal] - result.score, def)}`;
    const shell = this.modal('practice-finish', `
      <header class="practice-result-head" data-trial="${def.id}">
        <div class="practice-symbol">${icon(def.id)}</div>
        <div><p class="practice-kicker">试炼结算 · ${def.name}</p>
          <h2 id="practice-title" data-medal="${medal}">${medal === 0 ? '未达铜牌' : PRACTICE_MEDALS[medal]}</h2></div>
        ${improved ? '<span class="practice-new">本机新纪录</span>' : ''}
      </header>
      <p class="practice-result-next">${nextGoal}</p>
      <dl class="practice-stats">
        <div><dt>成绩</dt><dd>${goalText(result.score, def)}</dd></div>
        <div><dt>${medal === 0 ? '本次用时' : '达成用时'}</dt><dd>${seconds(result.elapsedSec)}</dd></div>
        <div><dt>本机最佳</dt><dd>${bestText(this.records[def.id])}</dd></div>
      </dl>
      <p class="practice-result-tip">${def.hint}</p>
      <footer class="practice-actions">
        <button type="button" class="practice-secondary" data-practice="back">返回试炼场</button>
        <button type="button" class="practice-primary" data-practice="retry">再试一次</button>
      </footer>
    `);
    shell.querySelector<HTMLButtonElement>('[data-practice="back"]')!.onclick = () => this.back();
    const retry = shell.querySelector<HTMLButtonElement>('[data-practice="retry"]')!;
    retry.onclick = () => this.start(def);
    shell.focus({ preventScroll: true });
  }

  private renderTechnique(phase: Snapshot['phase']) {
    const lesson = this.technique, nodes = this.techniqueNodes;
    if (!lesson || !nodes) return;
    const step = lesson.grader.stage;
    if (step !== this.lastTechniqueStage) {
      this.lastTechniqueStage = step;
      nodes.steps.forEach((node, i) => {
        node.dataset.step = i < step ? 'done' : i === step ? 'current' : 'later';
        if (i === step) node.setAttribute('aria-current', 'step');
        else node.removeAttribute('aria-current');
      });
    }
    const label = phase === 'countdown' ? '准备' : `${Math.min(step + 1, nodes.steps.length)}/${nodes.steps.length}`;
    if (label !== nodes.state.textContent) nodes.state.textContent = label;
    const hint = phase === 'countdown' ? lesson.def.intro : lesson.grader.hint;
    if (hint !== nodes.hint.textContent) nodes.hint.textContent = hint;
  }

  private showTechniqueResult(def: TechniqueDrill, completed: boolean, hint: string) {
    const shell = this.modal('practice-finish', `
      <header class="practice-result-head">
        <div><p class="practice-kicker">实操教学 · ${def.name}</p>
          <h2 id="practice-title">${completed ? '练习完成' : '这次还没完成'}</h2></div>
      </header>
      <p class="practice-result-tip" data-v="result-hint"></p>
      <footer class="practice-actions">
        <button type="button" class="practice-secondary" data-practice="back">返回试炼场</button>
        <button type="button" class="practice-primary" data-practice="retry">再练一次</button>
      </footer>
    `);
    shell.querySelector('[data-v="result-hint"]')!.textContent = hint;
    shell.querySelector<HTMLButtonElement>('[data-practice="back"]')!.onclick = () => this.back();
    shell.querySelector<HTMLButtonElement>('[data-practice="retry"]')!.onclick = () => this.start(def);
    shell.focus({ preventScroll: true });
  }

  private modal(variant: string, content: string) {
    this.removeLayer(false);
    this.priorFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const layer = document.createElement('div');
    layer.className = 'practice-overlay ' + variant;
    const shell = document.createElement('section');
    shell.className = 'practice-shell';
    shell.tabIndex = -1;
    shell.setAttribute('role', 'dialog');
    shell.setAttribute('aria-modal', 'true');
    shell.setAttribute('aria-labelledby', 'practice-title');
    shell.innerHTML = content;
    layer.append(shell);
    this.host.append(layer);
    for (const background of this.host.querySelectorAll<HTMLElement>('#screens, #hud-root, #controls-root')) {
      if (background.contains(layer)) continue;
      this.inertRestore.set(background, background.inert);
      background.inert = true;
    }
    layer.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.back();
        return;
      }
      if (event.key !== 'Tab') return;
      const buttons = shell.querySelectorAll<HTMLButtonElement>('button:not([disabled])');
      const first = buttons.item(0), last = buttons.item(buttons.length - 1);
      if (event.shiftKey && (document.activeElement === first || document.activeElement === shell)) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    });
    this.layer = layer;
    return shell;
  }

  private removeLayer(restoreFocus: boolean) {
    this.layer?.remove();
    this.layer = null;
    this.progressNodes = null;
    this.techniqueNodes = null;
    this.lastTechniqueStage = -1;
    this.rendered = {};
    for (const [el, inert] of this.inertRestore) el.inert = inert;
    this.inertRestore.clear();
    if (restoreFocus && this.priorFocus?.isConnected) this.priorFocus.focus({ preventScroll: true });
    this.priorFocus = null;
  }
}
