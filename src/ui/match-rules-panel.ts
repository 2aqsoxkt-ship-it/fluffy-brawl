import { DEFAULT_MATCH_RULES, HEALTH_MULTIPLIERS, MATCH_DURATIONS, MATCH_LIVES, normalizeMatchRules } from '../shared/rules.js';
import type { MatchRules } from '../shared/rules.js';

export function ruleSummary(rules: MatchRules) {
  return `血量 ${Math.round(rules.healthMultiplier * 100)}% · ${rules.lives} 命 · ${rules.durationSec} 秒`;
}

export class MatchRulesPanel {
  private layer: HTMLDivElement | null = null;
  private background: HTMLElement | null = null;
  private scope: string | null = null;

  constructor(private readonly host: HTMLElement) {}

  syncRoom(code: string, el: HTMLElement) {
    if (!this.layer || (this.scope === 'solo' || this.scope === 'prepare')) return;
    if (this.scope !== code) { this.close(false); return; }
    this.setBackground(el);
  }

  close(restoreFocus = true) {
    if (!this.layer) return;
    this.layer.remove();
    this.layer = null;
    this.scope = null;
    const target = this.background;
    this.setBackground(null);
    if (restoreFocus && target?.isConnected) {
      target.querySelector<HTMLElement>('[data-a="rules"]')?.focus({ preventScroll: true });
    }
  }

  open(rules: MatchRules, background: HTMLElement, scope: string, apply: (next: MatchRules) => void) {
    this.close(false);
    const layer = document.createElement('div');
    layer.className = 'skill-guide-overlay match-rules-overlay';
    layer.innerHTML = `
      <form class="skill-guide-card match-rules-card" role="dialog" aria-modal="true" aria-labelledby="match-rules-title">
        <header><div><p>${scope === 'solo' ? '单机练习' : scope === 'prepare' ? '好友开房' : '好友房 · 房主设置'}</p><h2 id="match-rules-title">对局规则</h2></div>
          <button type="button" data-rules="close" aria-label="关闭规则">×</button>
        </header>
        <p class="rule-hint">开局后锁定规则。好友房里的所有玩家使用同一套数值。</p>
        <label><span><b>血量倍率</b><small>按所选角色的基础血量调整</small></span><select name="healthMultiplier"></select></label>
        <label><span><b>每人命数</b><small>命用完就出局，最后存活方获胜</small></span><select name="lives"></select></label>
        <label><span><b>对局时限</b><small>到时按比赛成绩结算</small></span><select name="durationSec"></select></label>
        <footer><button type="button" data-rules="default">恢复默认</button><button class="rule-apply" type="submit">应用规则</button></footer>
      </form>
    `;
    const form = layer.querySelector('form')!;
    function select(key: keyof MatchRules) { return form.elements.namedItem(key) as HTMLSelectElement; }
    function setOptions(key: keyof MatchRules, choices: readonly number[], format: (v: number) => string) {
      select(key).append(...choices.map(value => new Option(format(value), String(value))));
    }
    setOptions('healthMultiplier', HEALTH_MULTIPLIERS, n => `${Math.round(n * 100)}%`);
    setOptions('lives', MATCH_LIVES, n => `${n} 命`);
    setOptions('durationSec', MATCH_DURATIONS, n => `${n} 秒`);
    const fill = (value: MatchRules) => {
      select('healthMultiplier').value = String(value.healthMultiplier);
      select('lives').value = String(value.lives);
      select('durationSec').value = String(value.durationSec);
    };
    fill(normalizeMatchRules(rules));
    const close = form.querySelector<HTMLButtonElement>('[data-rules="close"]')!;
    form.querySelector<HTMLButtonElement>('[data-rules="default"]')!.onclick = () => fill(DEFAULT_MATCH_RULES);
    close.onclick = () => this.close();
    form.onsubmit = e => {
      e.preventDefault();
      const next = normalizeMatchRules({
        healthMultiplier: Number(select('healthMultiplier').value),
        lives: Number(select('lives').value),
        durationSec: Number(select('durationSec').value),
      });
      this.close();
      apply(next);
    };
    layer.addEventListener('click', e => { if (layer === e.target) this.close(); });
    layer.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); this.close(); return; }
      if (e.key !== 'Tab') return;
      const focusable = [...form.querySelectorAll<HTMLElement>('button, select')];
      const first = focusable[0], last = focusable.at(-1);
      if (document.activeElement !== (e.shiftKey ? first : last)) return;
      e.preventDefault();
      (e.shiftKey ? last : first)?.focus();
    });
    this.scope = scope;
    this.layer = layer;
    this.host.append(layer);
    this.setBackground(background);
    close.focus({ preventScroll: true });
  }

  private setBackground(el: HTMLElement | null) {
    if (this.background) this.background.inert = false;
    this.background = el;
    if (el) el.inert = true;
  }
}
