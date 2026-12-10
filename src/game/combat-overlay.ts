import type { CharId } from '../shared/types.js';
import '../style/combat-overlay.css';

export type CombatParty = 'self' | 'ally' | 'opponent';
export type CombatOutcomeKind = 'hit' | 'whiff' | 'damage' | 'block' | 'counter';
export type CombatOutcomeLane = 'incoming' | 'outgoing';

export interface CombatOutcome {
  kind: CombatOutcomeKind;
  party: CombatParty;
  /** Optional detail after the base outcome, such as the confirmed damage. */
  label?: string;
  /** Separate the local player's own hit confirmations from their hurt feedback. */
  lane?: CombatOutcomeLane;
  rank?: number;
}

export interface CombatCinematic {
  party: CombatParty;
  charId: CharId;
  skill: string;
  /** Authoritative freeze progress in 0…1. */
  progress: number;
  actor?: string;
}

const PARTY_LABEL: Record<CombatParty, string> = { self: '我方', ally: '队友', opponent: '对手' };
const ROLE_LABEL: Record<CombatOutcomeLane, string> = { outgoing: '出招', incoming: '自身' };
type Readout = 'self-outgoing' | 'self-incoming' | 'ally' | 'opponent';
const READOUTS = ['self-outgoing', 'self-incoming', 'ally', 'opponent'] as const;
const OTHER_READOUTS = ['ally', 'opponent'] as const;

const readoutMarkup = (note: Readout, party: CombatParty, lane?: CombatOutcomeLane) => `
  <div class="co-outcome" data-party="${party}" data-note="${note}"${lane ? ` data-lane="${lane}"` : ''} hidden>
    <span class="co-glyph"></span>
    <div class="co-outcome-text"><small></small><strong></strong><em></em></div>
  </div>`;
const OUTCOMES: Record<CombatOutcomeKind, { title: string; glyph: string; seconds: number }> = {
  hit: { title: '命中', glyph: '◆', seconds: .71 },
  whiff: { title: '落空', glyph: '⊘', seconds: .69 },
  damage: { title: '受击', glyph: '!', seconds: .83 },
  block: { title: '格挡', glyph: '⬡', seconds: .75 },
  counter: { title: '反击', glyph: '✦', seconds: .84 },
};
const STYLES: Record<CharId, { ordinal: string; name: string; stamp: string; mark: string }> = {
  duo: { ordinal: '01 / TANDEM', name: '白团 & 阿黄', stamp: '双拍起势', mark: '双' },
  office: { ordinal: '02 / OVERDRIVE', name: '摸鱼橘总', stamp: '工位超载', mark: '超' },
  girl: { ordinal: '03 / GALE', name: '青岚', stamp: '疾风出鞘', mark: '岚' },
};

const ART = `
  <svg class="co-art" viewBox="0 0 1200 600" preserveAspectRatio="xMidYMid slice" fill="none" focusable="false" xmlns="http://www.w3.org/2000/svg">
    <g class="co-art-duo" vector-effect="non-scaling-stroke">
      <path class="co-art-tail" d="M-35 462C266 436 471 595 825 480c225-73 249-241 94-321-148-77-406-29-598 71-155 81-232 55-322 66"/>
      <path class="co-art-main" d="M-40 490C250 475 440 612 811 488c255-86 211-265 54-332-149-64-400-20-554 57-119 59-215 65-347 52"/>
      <path class="co-art-soft" d="M-35 514c310-14 514 103 859-7 207-66 281-207 178-306-100-96-347-127-584-49"/>
      <path class="co-art-pair" d="M1235 92C943 81 752-51 429 51 113 151 126 342 258 437c165 118 393 50 564-47 159-89 252-124 421-128"/>
      <path class="co-art-soft" d="M1207 73C959 66 733-71 415 44 122 149 118 337 279 446c147 99 305 63 428 16"/>
      <g class="co-art-emblems">
        <g transform="translate(1035 148) rotate(23)"><ellipse cx="0" cy="19" rx="28" ry="21"/><circle cx="-24" cy="-8" r="10"/><circle cx="-7" cy="-17" r="11"/><circle cx="12" cy="-17" r="11"/><circle cx="29" cy="-7" r="10"/></g>
        <g transform="translate(183 450) rotate(-23) scale(.85)"><ellipse cx="0" cy="19" rx="28" ry="21"/><circle cx="-24" cy="-8" r="10"/><circle cx="-7" cy="-17" r="11"/><circle cx="12" cy="-17" r="11"/><circle cx="29" cy="-7" r="10"/></g>
      </g>
    </g>
    <g class="co-art-office">
      <path class="co-grid" d="M0 62h1200M0 110h1200M0 157h1200M0 204h1200M0 246h1200M0 355h1200M0 397h1200M0 444h1200M0 490h1200M0 537h1200 M72 0v600M151 0v600M230 0v600M309 0v600M388 0v600M467 0v600M546 0v600M625 0v600M704 0v600M783 0v600M862 0v600M941 0v600M1020 0v600M1099 0v600M1178 0v600"/>
      <path class="co-alarm-panels" d="M-30 72H338l-78 85H-30Zm900 380h364v84H793ZM-10 480h192l-51 47H-10Zm1027-368h199v47H966Z"/>
      <path class="co-art-tail" d="M0 232h217l72-72h173M1200 379H982l-74 72H736"/>
      <path class="co-art-main" d="M0 244h221l75-75h137M1200 367H990l-79 78H761"/>
      <path class="co-art-pair" d="m1004 212 39 41-39 41h24l39-41-39-41Zm-859 113 39 41-39 41h24l39-41-39-41Z"/>
      <path class="co-art-soft" d="M63 40v126h151m923 394V434H984"/>
    </g>
    <g class="co-art-girl">
      <path class="co-blade-body" d="M-60 450C218 460 749 196 1252 20c-126 52-293 124-505 223C496 360 250 484 56 500Zm441 159c174-128 476-242 878-324-227 63-403 126-538 197-101 53-169 105-191 127Z"/>
      <path class="co-art-tail" d="M-45 520c223-56 419-176 639-289C829 110 1020 45 1245 2m-26 240c-213 91-380 140-566 263"/>
      <path class="co-art-main" d="M-34 491c275-34 465-158 679-270C842 118 1003 62 1246 4"/>
      <path class="co-art-pair" d="M-45 531c283-48 485-198 745-324 171-83 327-137 521-187M397 610c213-157 466-250 841-333"/>
      <path class="co-art-soft" d="M-13 478c219-46 407-144 566-215m-522 267c116-24 226-82 278-109 M913 215l107-61m-35 132 118-62 M551 540l149-88m-90 88 89-45"/>
    </g>
  </svg>`;

interface Note {
  el: HTMLElement;
  glyph: HTMLElement;
  title: HTMLElement;
  detail: HTMLElement;
  party: HTMLElement;
  kind?: CombatOutcomeKind;
  t: number;
  dur: number;
  rank: number;
}

/** Screen-space polish only: displays outcomes supplied by the match, never infers a hit. */
export class CombatOverlay {
  readonly root: HTMLDivElement;
  private readonly cine: HTMLElement;
  private readonly cineStamp: HTMLElement;
  private readonly cineOrdinal: HTMLElement;
  private readonly cineParty: HTMLElement;
  private readonly cineSkill: HTMLElement;
  private readonly cineActor: HTMLElement;
  private readonly cineMark: HTMLElement;
  private readonly injury: HTMLElement;
  private readonly notes = new Map<Readout, Note>();
  private cineKey = '';
  private lastBeat = -1;
  private releaseClock = 0;
  private dead = false;
  private forcedReduced = false;
  private readonly query = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  private readonly onMotion = () => this.syncMotion();

  constructor(host: HTMLElement) {
    const root = document.createElement('div');
    root.className = 'combat-overlay';
    root.setAttribute('aria-hidden', 'true');
    root.innerHTML = `
      <div class="co-injury" hidden></div>
      <div class="co-cinematic" hidden>
        <div class="co-veil"></div>
        ${ART}
        <div class="co-film-frame"></div>
        <div class="co-caption">
          <div class="co-micro"><span class="co-cine-party"></span><span class="co-cine-ordinal"></span></div>
          <div class="co-skill"></div>
          <div class="co-credit"><span class="co-actor"></span><span class="co-stamp"></span></div>
          <div class="co-track"><i></i></div>
        </div>
        <div class="co-seal"><span></span></div>
      </div>
      <div class="co-readouts">
        <div class="co-self-readouts">
          ${readoutMarkup('self-outgoing', 'self', 'outgoing')}
          ${readoutMarkup('self-incoming', 'self', 'incoming')}
        </div>
        ${OTHER_READOUTS.map(p => readoutMarkup(p, p)).join('')}
      </div>`;
    this.root = root;
    this.cine = root.querySelector('.co-cinematic')!;
    this.cineStamp = root.querySelector('.co-stamp')!;
    this.cineOrdinal = root.querySelector('.co-cine-ordinal')!;
    this.cineParty = root.querySelector('.co-cine-party')!;
    this.cineSkill = root.querySelector('.co-skill')!;
    this.cineActor = root.querySelector('.co-actor')!;
    this.cineMark = root.querySelector('.co-seal span')!;
    this.injury = root.querySelector('.co-injury')!;

    for (const key of READOUTS) {
      const el = root.querySelector<HTMLElement>(`.co-outcome[data-note="${key}"]`)!;
      this.notes.set(key, { el, glyph: el.querySelector('.co-glyph')!, title: el.querySelector('strong')!,
        party: el.querySelector('small')!, detail: el.querySelector('em')!, t: 0, dur: 0, rank: 0 });
    }
    host.append(root);
    this.query?.addEventListener?.('change', this.onMotion);
    this.syncMotion();
  }

  private syncMotion() {
    this.root.toggleAttribute('data-reduced', this.forcedReduced || !!this.query?.matches);
  }

  setReducedMotion(value: boolean) {
    if (this.forcedReduced === value) return;
    this.forcedReduced = value;
    this.syncMotion();
    if (value && this.releaseClock > 0) this.hideCinematic(false);
  }

  showOutcome(outcome: CombatOutcome) {
    if (this.dead) return;
    const lane = outcome.lane ?? (outcome.kind === 'damage' ? 'incoming' : 'outgoing');
    const note = this.notes.get(outcome.party === 'self' ? `self-${lane}` : outcome.party)!;
    const spec = OUTCOMES[outcome.kind];
    const rank = outcome.rank ?? 0;
    if (!note.el.hidden && rank < note.rank && note.t < (note.rank >= 3 ? .32 : .15)) return;
    note.kind = outcome.kind;
    note.t = 0;
    note.dur = spec.seconds;
    note.rank = rank;
    note.el.hidden = false;
    note.el.dataset.kind = outcome.kind;
    note.glyph.textContent = spec.glyph;
    note.title.textContent = spec.title;
    note.party.textContent = outcome.party === 'self' ? ROLE_LABEL[lane] : PARTY_LABEL[outcome.party];
    const detail = outcome.label?.trim() ?? '';
    note.detail.textContent = detail === spec.title ? '' : detail;
    note.el.style.setProperty('--co-note-opacity', '1');
    note.el.style.setProperty('--co-note-rise', '0');
    this.refreshInjury();
  }

  clearOutcomes() {
    for (const n of this.notes.values()) { n.dur = 0; n.kind = undefined; n.rank = 0; n.el.hidden = true; }
    this.injury.hidden = true;
  }

  showCinematic(message: CombatCinematic) {
    if (this.dead) return;
    const signature = [message.charId, message.party, message.skill, message.actor ?? ''].join('|');
    if (signature !== this.cineKey) {
      this.cineKey = signature;
      const style = STYLES[message.charId];
      this.cine.dataset.char = message.charId;
      this.cine.dataset.party = message.party;
      this.cineStamp.textContent = style.stamp;
      this.cineOrdinal.textContent = style.ordinal;
      this.cineParty.textContent = PARTY_LABEL[message.party] + '大招';
      this.cineSkill.textContent = message.skill;
      this.cineActor.textContent = message.actor || style.name;
      this.cineMark.textContent = style.mark;
    }
    if (this.cine.hidden || this.releaseClock > 0) {
      this.cine.hidden = false;
      this.releaseClock = 0;
      this.cine.classList.remove('co-release');
      this.cine.style.setProperty('--co-cine-opacity', '1');
      this.lastBeat = -1;
    }
    const beat = Number.isFinite(message.progress) ? Math.max(0, Math.min(1, message.progress)) : 0;
    const next = Math.round(beat * 1000);
    if (next !== this.lastBeat) {
      this.lastBeat = next;
      this.cine.style.setProperty('--co-beat', String(next / 1000));
    }
  }

  hideCinematic(release = false) {
    if (this.cine.hidden) return;
    if (release && !this.root.hasAttribute('data-reduced')) {
      if (!this.releaseClock) {
        this.releaseClock = .19;
        this.cine.classList.add('co-release');
      }
      return;
    }
    this.releaseClock = 0;
    this.cine.hidden = true;
    this.cine.classList.remove('co-release');
    this.cineKey = '';
  }

  update(dtSeconds: number) {
    if (this.dead || !Number.isFinite(dtSeconds) || dtSeconds <= 0) return;
    for (const n of this.notes.values()) {
      if (n.el.hidden) continue;
      n.t += dtSeconds;
      if (n.t >= n.dur) {
        n.el.hidden = true;
        n.kind = undefined;
        continue;
      }
      const fade = Math.min(1, (n.dur - n.t) / .18);
      n.el.style.setProperty('--co-note-opacity', fade.toFixed(3));
      n.el.style.setProperty('--co-note-rise', String(Math.min(1, n.t / .11)));
    }
    this.refreshInjury();
    if (this.releaseClock > 0) {
      this.releaseClock -= dtSeconds;
      if (this.releaseClock <= 0) {
        this.hideCinematic(false);
      } else {
        this.cine.style.setProperty('--co-cine-opacity', (this.releaseClock / .19).toFixed(3));
      }
    }
  }

  private refreshInjury() {
    const self = this.notes.get('self-incoming');
    const hurt = self?.kind === 'damage' && !self.el.hidden;
    if (!hurt || this.root.hasAttribute('data-reduced')) {
      if (!this.injury.hidden) this.injury.hidden = true;
    } else {
      this.injury.hidden = false;
      this.injury.style.opacity = Math.min(1, (self.dur - self.t) / .29).toFixed(3);
    }
  }

  dispose() {
    if (this.dead) return;
    this.dead = true;
    this.query?.removeEventListener?.('change', this.onMotion);
    this.root.remove();
  }
}
