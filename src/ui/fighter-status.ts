import { STATUS_EFFECTS } from '../shared/status-effects.js';
import type { PlayerSnapshot } from '../shared/types.js';
import '../style/fighter-status.css';

export const STATUS_WORLD_CUES = {
  campHit: {label:'野怪',color:0xffae67,radius:.42,danger:false},
  buff: {label:'击败野怪 · 体力回复加快',color:0xffd48b,radius:1,danger:false},
  tonic: {label:'补给 · 回复生命和体力',color:0x69ebaa,radius:.85,danger:false},
  ward: {label:'照明芯 · 识破草丛和雾',color:0x90ccff,radius:.92,danger:false},
  revive: {label:'获得复生羽',color:0xfcd68a,radius:.95,danger:false},
  lava: {label:'岩浆',color:0xff7251,radius:.64,danger:true},
  campSlam: {label:'野怪震击',color:0xffad72,radius:.82,danger:true},
} as const;

const seconds = (s: number) => s < 1 ? Math.max(.1,Math.ceil(s*10)/10).toFixed(1) : String(Math.ceil(s));

export class FighterStatusStrip {
  private root = document.createElement('div');
  private last = '';

  constructor(host: HTMLElement) {
    this.root.className = 'fighter-status-strip';
    this.root.setAttribute('aria-label','当前战斗状态');
    this.root.hidden = true;
    (host.querySelector('.center-col') ?? host).append(this.root);
  }

  update(p: PlayerSnapshot | undefined, show: boolean) {
    type Chip = { label: string; kind: string; time?: number };
    const chips: Chip[] = [];
    if (show && p?.alive) {
      for (const s of p.statuses ?? []) {
        const def = STATUS_EFFECTS[s.id];
        if (def) chips.push({ label:def.name, kind:def.harmful ? s.id : 'good', time:s.remainingSec });
      }
      const a = p.arena;
      if (a?.healing) chips.push({label:'回血中',kind:'good'});
      if (a?.bushId && !a.revealed) chips.push({label:'草丛隐蔽',kind:'good'});
      if (a?.buffSec) chips.push({label:'体力回复+',kind:'good',time:a.buffSec});
      if (a?.wardSec) chips.push({label:'照明',kind:'good',time:a.wardSec});
      if (a?.revive) chips.push({label:'复生羽',kind:'good'});
    }
    const data = chips.map(c=>({ ...c, time:c.time===undefined ? '' : seconds(c.time)+'秒' }));
    const key = JSON.stringify(data);
    if (key===this.last) return;
    this.last=key;
    this.root.hidden=!data.length;
    this.root.replaceChildren(...data.map(c=>{
      const el = document.createElement('span');
      el.dataset.kind=c.kind;
      el.textContent=c.label+(c.time ? ' '+c.time : '');
      return el;
    }));
  }

  dispose() { this.root.remove(); }
}
