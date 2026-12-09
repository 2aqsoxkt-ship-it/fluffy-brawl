import { getUtility, isUtilityId, UTILITY_IDS } from '../shared/utility.js';
import type { UtilityId } from '../shared/utility.js';
import '../style/combat-utility.css';

export const UTILITY_ICONS: Record<UtilityId, string> = { blink: '↗', cleanse: '◇', heal: '✚' };

export class CombatUtilityPanel {
  private overlay: HTMLElement | null = null;
  private trigger: HTMLButtonElement | null = null;
  private room: string | null = null;
  private readonly inert = new Map<HTMLElement, boolean>();

  constructor(private readonly host: HTMLElement) {}

  open(trigger: HTMLButtonElement, value: UtilityId | undefined, onPick: (id: UtilityId) => void, room: string | null = null) {
    this.close(false);
    const current = getUtility(value);
    const overlay = document.createElement('div');
    overlay.className = 'combat-utility-overlay';
    overlay.innerHTML = '<section role="dialog" aria-modal="true" aria-labelledby="combat-utility-title" aria-describedby="combat-utility-intro" class="combat-utility-panel">' +
      '<header><div><h2 id="combat-utility-title">选一个战术技</h2><p id="combat-utility-intro">不占技能槽，使用独立冷却。对局中按 F 或点战术键。</p></div>' +
      '<button type="button" class="combat-utility-close" aria-label="关闭战术技选择">×</button></header><div class="combat-utility-choices"></div></section>';
    const choices = overlay.querySelector('.combat-utility-choices')!;
    const close = overlay.querySelector<HTMLButtonElement>('.combat-utility-close')!;
    for (const id of UTILITY_IDS) {
      const def = getUtility(id);
      const pick = document.createElement('button');
      pick.type = 'button';
      pick.dataset.utilityChoice = id;
      pick.setAttribute('aria-pressed', String(id === current.id));
      pick.innerHTML = '<span class="combat-utility-glyph" aria-hidden="true"></span><span class="combat-utility-copy"><strong></strong><small></small></span><span class="combat-utility-cd"></span>';
      pick.querySelector('.combat-utility-glyph')!.textContent = UTILITY_ICONS[id];
      pick.querySelector('strong')!.textContent = def.name;
      pick.querySelector('small')!.textContent = def.description;
      pick.querySelector('.combat-utility-cd')!.textContent = id === current.id ? '当前 · ' + def.cooldownSec + '秒' : def.cooldownSec + '秒';
      pick.onclick = () => {
        this.close();
        if (id !== current.id) onPick(id);
      };
      choices.append(pick);
    }
    close.onclick = () => this.close();
    overlay.addEventListener('click', e => { if (e.target === overlay) this.close(); });
    overlay.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(); return; }
      const all = Array.from(overlay.querySelectorAll<HTMLButtonElement>('button'));
      if (e.key === 'Tab' && document.activeElement === (e.shiftKey ? all[0] : all.at(-1))) {
        e.preventDefault();
        (e.shiftKey ? all.at(-1) : all[0])?.focus();
      }
    });
    this.room = room;
    this.trigger = trigger;
    this.overlay = overlay;
    trigger.setAttribute('aria-expanded', 'true');
    this.host.append(overlay);
    this.lockBackground();
    overlay.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
  }

  syncRoom(code: string, trigger: HTMLButtonElement | null) {
    if (!this.overlay) return;
    if (this.room !== code || !trigger) { this.close(false); return; }
    this.trigger = trigger;
    trigger.setAttribute('aria-expanded', 'true');
    this.lockBackground();
  }

  close(restoreFocus = true) {
    if (!this.overlay) return;
    this.overlay.remove();
    this.overlay = null;
    for (const [el, old] of this.inert) el.inert = old;
    this.inert.clear();
    this.trigger?.setAttribute('aria-expanded', 'false');
    if (restoreFocus && this.trigger?.isConnected) this.trigger.focus({ preventScroll: true });
    this.trigger = null;
    this.room = null;
  }

  private lockBackground() {
    for (const el of this.inert.keys()) if (!el.isConnected) this.inert.delete(el);
    for (const child of this.host.children) {
      if (!(child instanceof HTMLElement) || child === this.overlay || this.inert.has(child)) continue;
      this.inert.set(child, child.inert);
      child.inert = true;
    }
  }
}

const PREF_KEY = 'fb_combat_utility';

export function readCombatUtility(storage: Pick<Storage, 'getItem'>): UtilityId {
  try { return getUtility(storage.getItem(PREF_KEY)).id; }
  catch { return getUtility().id; }
}

export function saveCombatUtility(storage: Pick<Storage, 'setItem'>, utilityId: UtilityId) {
  if (!isUtilityId(utilityId)) return;
  try { storage.setItem(PREF_KEY, utilityId); } catch { /* 隐私模式仅本次生效 */ }
}
