import { getChar } from '../shared/characters.js';
import { getSkillMechanic, getSkillTargeting } from '../shared/skill-mechanics.js';
import {
  DEFAULT_SKILL_LOADOUT, normalizeSkillLoadout, resolveLoadout, SKILL_SLOTS, skillPicks,
  sparingSkillLoadout,
} from '../shared/loadouts.js';
import type { SkillLoadout, SkillSlot, SkillVariant } from '../shared/loadouts.js';
import type { CharId, SkillDef } from '../shared/types.js';
import { closeSkillVideos, mountSkillVideo } from './skill-demo.js';
import '../style/loadout.css';

export interface LoadoutPanelOptions {
  charId: CharId;
  loadout?: SkillLoadout;
  trigger?: HTMLElement | null;
  host?: HTMLElement;
  onConfirm: (loadout: SkillLoadout) => void;
  onClose?: () => void;
}

const SLOT_NAMES = ['技能 ①', '技能 ②', '技能 ③'] as const;
const round = (value: number) => String(Number(value.toFixed(2)));

export function openLoadoutPanel(options: LoadoutPanelOptions): () => void {
  const host = options.host ?? document.getElementById('app') ?? document.body;
  const char = getChar(options.charId);
  const prevFocus = options.trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const previousInert = new Map<HTMLElement, boolean>();
  let draft = normalizeSkillLoadout(options.loadout, char.id);
  let slot: SkillSlot = 0;
  let isOpen = true;

  const overlay = document.createElement('div');
  overlay.className = 'loadout-overlay';
  overlay.innerHTML = `
    <section class="loadout-panel" role="dialog" aria-modal="true" aria-labelledby="loadout-title" aria-describedby="loadout-intro">
      <header class="loadout-head">
        <div><p class="loadout-kicker">个人配招</p><h2 id="loadout-title"></h2>
          <p id="loadout-intro">每个槽位任选一招。技能消耗蓝量，大招还要攒满能量。</p></div>
        <button type="button" class="loadout-close" data-loadout-action="close" aria-label="关闭配招">×</button>
      </header>
      <div class="loadout-slots" role="group" aria-label="技能槽位"></div>
      <div class="loadout-choices" role="group" aria-label="招式方案"></div>
      <footer class="loadout-footer">
        <div class="loadout-presets">
          <button type="button" data-loadout-action="default">恢复默认</button>
          <button type="button" data-loadout-action="sparing">省蓝预设</button>
        </div>
        <p class="loadout-summary" role="status" aria-live="polite"></p>
        <button type="button" class="loadout-apply" data-loadout-action="apply">应用配招</button>
      </footer>
    </section>
  `;
  overlay.querySelector('#loadout-title')!.textContent = char.name;
  const slots = overlay.querySelector('.loadout-slots')!;
  const choices = overlay.querySelector('.loadout-choices')!;
  const summary = overlay.querySelector('.loadout-summary')!;
  const closeButton = overlay.querySelector<HTMLButtonElement>('[data-loadout-action="close"]')!;
  const buttons = SKILL_SLOTS.map((i) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.loadoutSlot = String(i + 1);
    const title = document.createElement('span');
    title.textContent = SLOT_NAMES[i];
    const name = document.createElement('strong');
    button.append(title, name);
    button.addEventListener('click', () => {
      if (slot === i) return;
      slot = i;
      renderSlotsAndSummary();
      renderChoices();
    });
    slots.append(button);
    return { button, name };
  });

  const renderSlotsAndSummary = () => {
    const { skills, ult } = resolveLoadout(char.id, draft);
    for (const i of SKILL_SLOTS) {
      buttons[i].name.textContent = skills[i].name;
      buttons[i].button.setAttribute('aria-pressed', String(i === slot));
    }
    summary.textContent = `蓝量：${skills.map((s) => s.manaCost).join(' / ')} · 大招 ${ult.manaCost}`;
  };

  const renderChoices = () => {
    choices.setAttribute('aria-label', `${SLOT_NAMES[slot]}方案`);
    closeSkillVideos(overlay);
    choices.replaceChildren();
    choices.scrollTop = 0;
    const defs = skillPicks(char.id, slot);
    choices.classList.toggle('has-support', defs.some(p => p.variant === 'support'));
    for (const { variant: pick, skill } of defs) {
      const card = optionCard(skill, pick, draft[slot] === pick);
      card.querySelector('input')!.addEventListener('change', () => {
        const next: [SkillVariant, SkillVariant, SkillVariant] = [...draft];
        next[slot] = pick;
        draft = next;
        renderSlotsAndSummary();
      });
      const wrapper = document.createElement('div');
      wrapper.className = 'loadout-option-wrap';
      wrapper.append(card);
      mountSkillVideo(wrapper, { charId: char.id, slot, variant: pick, label: skill.name });
      choices.append(wrapper);
    }
  };

  const applyDraft = (next: SkillLoadout) => {
    draft = next;
    renderSlotsAndSummary();
    renderChoices();
  };
  const close = (restoreFocus: boolean, notify = true) => {
    if (!isOpen) return;
    isOpen = false;
    closeSkillVideos(overlay);
    overlay.remove();
    for (const [element, inert] of previousInert) element.inert = inert;
    if (restoreFocus && prevFocus?.isConnected) prevFocus.focus({ preventScroll: true });
    if (notify) options.onClose?.();
  };
  closeButton.addEventListener('click', () => close(true));
  overlay.querySelector('[data-loadout-action="default"]')!.addEventListener('click', () => applyDraft(DEFAULT_SKILL_LOADOUT));
  overlay.querySelector('[data-loadout-action="sparing"]')!.addEventListener('click', () => applyDraft(sparingSkillLoadout(char.id)));
  overlay.querySelector('[data-loadout-action="apply"]')!.addEventListener('click', () => {
    const selected = normalizeSkillLoadout(draft, char.id);
    close(true, false);
    try { options.onConfirm(selected); } finally { options.onClose?.(); }
  });
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close(true);
  });
  overlay.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key !== 'Tab') return;
    // A named radio group advances as a single focus stop.
    const focusable = overlay.querySelectorAll<HTMLElement>('button:not([disabled]), input:checked');
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (!first || !last || document.activeElement !== (event.shiftKey ? first : last)) return;
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  });

  for (const child of Array.from(host.children)) {
    if (!(child instanceof HTMLElement)) continue;
    previousInert.set(child, child.inert);
    child.inert = true;
  }
  host.append(overlay);
  renderSlotsAndSummary();
  renderChoices();
  closeButton.focus({ preventScroll: true });
  return () => close(false);
}

function optionCard(skill: SkillDef, variant: SkillVariant, checked: boolean): HTMLLabelElement {
  const label = document.createElement('label');
  label.className = 'loadout-option';
  const radio = document.createElement('input');
  radio.type = 'radio';
  radio.name = 'current-skill-variant';
  radio.value = variant;
  radio.checked = checked;
  const copy = document.createElement('div');
  copy.className = 'loadout-option-copy';
  const version = document.createElement('span');
  version.className = 'loadout-version';
  version.textContent = variant === 'base' ? '原版' : variant === 'alt' ? '变招' : '增益 · 无伤害';
  label.classList.toggle('loadout-support', variant === 'support');
  const title = document.createElement('strong');
  title.textContent = `${skill.icon} ${skill.name}`;
  const target = getSkillTargeting(skill.id);
  const metrics = document.createElement('div');
  metrics.className = 'loadout-metrics';
  for (const stat of [
    target.label,
    `蓝量 ${skill.manaCost}`,
    ...(variant === 'support' ? [] : [`基础伤害 ${skill.dmg}${skill.hits > 1 ? '×' + skill.hits : ''}`]),
    `冷却 ${round(skill.cd)} 秒`,
    `起手 ${round(skill.windup)} 秒`,
    ...(variant === 'support' ? [] : [`招距 ${round(skill.range)} 米`]),
  ]) {
    const spec = document.createElement('span');
    spec.textContent = stat;
    metrics.append(spec);
  }
  const desc = document.createElement('p');
  const mechanic = getSkillMechanic(skill.id, variant);
  desc.textContent = mechanic ? mechanic.label + '：' + mechanic.description : skill.desc;
  const control = document.createElement('p');
  control.textContent = '操作：' + target.controls;
  copy.append(version, title, metrics, desc, control);
  if (mechanic) {
    const counter = document.createElement('p');
    counter.className = 'skill-counter-copy';
    counter.textContent = '反制：' + mechanic.counterplay;
    copy.append(counter);
  }
  label.append(radio, copy);
  return label;
}
