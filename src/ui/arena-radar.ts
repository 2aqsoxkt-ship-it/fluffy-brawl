import { getArenaLayout } from '../shared/arena-encounters.js';
import type { ArenaItemKind, ArenaPlayerSnapshot, ArenaWorldSnapshot } from '../shared/arena-encounters.js';
import type { StageDefinition, StagePoint } from '../shared/stages.js';
import '../style/arena-radar.css';

const NS='http://www.w3.org/2000/svg';
const WIDTH=132,HEIGHT=84;
const labels: Record<ArenaItemKind,string>={revive:'复生羽',tonic:'补给药',ward:'照明芯'};
const glyphs: Record<ArenaItemKind,string>={revive:'M -3 4 L 3 -4 M -1 1 L -2 -2 L 3 -4 L 3 0 Z',tonic:'M -3 0 H 3 M 0 -3 V 3',ward:'M 0 -4 L 4 -2 L 3 2 L 0 4 L -3 2 L -4 -2 Z'};
const svg=<T extends keyof SVGElementTagNameMap>(tag:T) => document.createElementNS(NS,tag);
function attr(e:Element,key:string,value:string){if(e.getAttribute(key)!==value)e.setAttribute(key,value);}
function visible(e:Element,value:boolean){attr(e,'display',value?'inline':'none');}
function text(e:HTMLElement,value:string){if(e.textContent!==value)e.textContent=value;}
const secs=(n:number) => `${Math.ceil(Math.max(0,n))} 秒`;

type RadarPlayer=StagePoint&{alive?:boolean;arena?:ArenaPlayerSnapshot};
interface Marker { g:SVGGElement; label:SVGTitleElement }

/** Resources and the local player only. Remote player positions never enter this UI. */
export class ArenaRadar {
  readonly element=document.createElement('aside');
  private readonly map=svg('svg');
  private readonly markers=svg('g');
  private readonly danger=svg('g');
  private readonly self=svg('g');
  private readonly headline=document.createElement('b');
  private readonly reason=document.createElement('small');
  private readonly time=document.createElement('span');
  private readonly condition=document.createElement('small');
  private readonly item=new Map<string,Marker>();
  private readonly mob=new Map<string,Marker>();
  private readonly vent=new Map<string,SVGCircleElement>();
  private readonly scale:number;
  private readonly center:StagePoint;

  constructor(host:HTMLElement,stage:StageDefinition){
    const layout=getArenaLayout(stage);
    const xs=stage.boundary.map(p=>p.x),zs=stage.boundary.map(p=>p.z);
    const xmin=Math.min(...xs),xmax=Math.max(...xs),zmin=Math.min(...zs),zmax=Math.max(...zs);
    this.scale=Math.min((WIDTH-12)/(xmax-xmin),(HEIGHT-12)/(zmax-zmin));
    this.center={x:(xmax+xmin)*.5,z:(zmax+zmin)*.5};
    this.element.className='arena-radar';this.element.hidden=true;
    this.element.setAttribute('aria-label','场地战况');
    attr(this.map,'viewBox',`0 0 ${WIDTH} ${HEIGHT}`);attr(this.map,'aria-hidden','true');
    const floor=svg('polygon');attr(floor,'class','arena-radar__floor');
    attr(floor,'points',stage.boundary.map(p=>this.xy(p).join(',')).join(' '));
    const cover=svg('path');attr(cover,'class','arena-radar__barrier');
    attr(cover,'d',stage.barriers.map(b=>`M ${this.xy({x:b.ax,z:b.az}).join(' ')} L ${this.xy({x:b.bx,z:b.bz}).join(' ')}`).join(' '));
    this.map.append(floor,cover,this.danger,this.markers,this.self);
    for(const b of layout.bushes){
      const m=this.mark('bush','草丛',b,'M -3 3 L -4 -1 M 0 3 L -1 -4 M 2 3 L 4 -2');
      attr(m.g,'data-site-id',b.id);
    }
    for(const h of layout.healing)this.mark('heal','回血地',h,'M -3 0 H 3 M 0 -3 V 3');
    for(const c of layout.camps){
      const m=this.mark('mob','野怪营地',c,'M 0 -4 L 4 0 L 0 4 L -4 0 Z');
      attr(m.g,'data-inactive','true');this.mob.set(c.id,m);
    }
    for(const i of layout.items){
      const m=this.mark(i.kind,labels[i.kind],i,glyphs[i.kind]);
      attr(m.g,'data-inactive','true');this.item.set(i.id,m);
    }
    attr(this.self,'class','arena-radar__self');
    const ring=svg('circle');attr(ring,'r','4.4');
    const dot=svg('circle');attr(dot,'r','2.35');this.self.append(ring,dot);visible(this.self,false);
    const info=document.createElement('div'); info.className='arena-radar__info';
    const alert=document.createElement('div');alert.className='arena-radar__headline';
    this.headline.setAttribute('role','status');this.time.setAttribute('aria-hidden','true');alert.append(this.headline,this.time);
    this.reason.className='arena-radar__reason';this.condition.className='arena-radar__condition';
    info.append(alert,this.reason,this.condition);this.element.append(this.map,info);host.append(this.element);
  }

  private xy(p:StagePoint):[number,number]{return [WIDTH*.5+(p.x-this.center.x)*this.scale,HEIGHT*.5+(p.z-this.center.z)*this.scale];}
  private place(e:SVGElement,p:StagePoint){
    const [x,y]=this.xy(p);attr(e,'transform',`translate(${Math.round(4*x)/4} ${Math.round(4*y)/4})`);
  }

  private mark(kind:string,title:string,point:StagePoint,path:string):Marker {
    const g=svg('g'), bg=svg('circle'), icon=svg('path'), label=svg('title');
    attr(g,'class','arena-radar__mark');attr(g,'data-kind',kind);this.place(g,point);
    attr(bg,'r','5.3');attr(icon,'d',path);label.textContent=title;
    g.append(label,bg,icon);this.markers.append(g);return {g,label};
  }

  update(world?:ArenaWorldSnapshot,local?:RadarPlayer){
    this.element.hidden=!world;
    if(!world)return;
    const e=world.event,a=local?.arena;
    attr(this.element,'data-event',e?.kind??'idle');
    attr(this.element,'data-phase',e?.phase??'idle');
    text(this.headline,e?.kind==='fog'?(e.phase==='warning'?'浓雾将至':'浓雾')
      :e?.kind==='lava'?(e.phase==='warning'?'岩浆预警':'岩浆喷发'):'场地轮换');
    text(this.time,secs(e?.remainingSec??world.nextEventSec));
    text(this.reason,e?.kind==='fog'?'远处对手不可见':e?.kind==='lava'?'避开标记区域':'野怪·草丛·回血');
    const status:string[]=[];
    if(a?.bushId)status.push(a.revealed?'草丛：已暴露':'草丛：隐蔽');
    if(a?.healing)status.push('正在回血');
    if(a?.buffSec)status.push(`体力回复 +38% · ${secs(a.buffSec)}`);
    if(a?.wardSec)status.push(`照明 ${secs(a.wardSec)}`);
    if(a?.revive)status.push('持有复生羽');
    this.condition.hidden=!status.length;
    text(this.condition,status.join(' · '));
    visible(this.self,Boolean(local&&local.alive!==false));
    if(local&&local.alive!==false)this.place(this.self,local);

    for(const b of world.monsters){
      let m=this.mob.get(b.id);
      if(!m){m=this.mark('mob','哨兵',b,'M 0 -4 L 4 0 L 0 4 L -4 0 Z');this.mob.set(b.id,m);}
      this.place(m.g,b);attr(m.g,'data-inactive',String(!b.active));attr(m.g,'data-attack',String((b.attackIn??0)>0));
      const title=b.active?`哨兵 ${Math.ceil(b.hp)} / ${b.maxHp}`:'野怪营地';
      if(m.label.textContent!==title)m.label.textContent=title;
    }
    for(const b of world.items){
      let m=this.item.get(b.id);
      if(!m){m=this.mark(b.kind,labels[b.kind],b,glyphs[b.kind]);this.item.set(b.id,m);}
      this.place(m.g,b);attr(m.g,'data-inactive',String(!b.active));
    }
    const areas=e?.kind==='lava'?e.areas:[];
    for(const [id,zone] of this.vent)visible(zone,areas.some(p=>p.id===id));
    for(const zone of areas){
      let circle=this.vent.get(zone.id);
      if(!circle){circle=svg('circle');attr(circle,'class','arena-radar__lava');this.danger.append(circle);this.vent.set(zone.id,circle);}
      this.place(circle,zone);attr(circle,'r',(zone.r*this.scale).toFixed(2));visible(circle,true);
    }
  }

  dispose(){this.element.remove();this.item.clear();this.mob.clear();this.vent.clear();}
}
