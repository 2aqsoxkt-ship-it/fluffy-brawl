import type { ActionKind } from '../shared/types.js';

const TAU = Math.PI * 2;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export interface ActionTime {
  action: ActionKind;
  actionSeq?: number;
  actionCastId?: number;
  skill: string;
  actT: number;
  actDur: number;
}

export function sameAction(a: ActionTime, b: ActionTime) {
  return a.action === b.action && a.skill === b.skill
    && (a.actionSeq === undefined || b.actionSeq === undefined || a.actionSeq === b.actionSeq)
    && (a.actionCastId === undefined || b.actionCastId === undefined || a.actionCastId === b.actionCastId);
}

/** The role that started a cast owns its whole pose, even if a confirmed strike swaps the next lead. */
export function visualCastLead(previous: ActionTime | null, previousLead: number, current: ActionTime, currentLead: number) {
  const strike = current.action === 'attack' || current.action === 'skill1' || current.action === 'skill2' ||
    current.action === 'skill3' || current.action === 'ult';
  return strike && previous && sameAction(previous, current) ? previousLead : currentLead;
}

export function roleSwitchArc(elapsed: number, duration: number) {
  const progress = transitionWeight(elapsed, duration);
  return { progress, lane: .48 * 4 * progress * (1 - progress) };
}

export function sampleAction<T extends ActionTime>(a: T, b: T, alpha: number): T {
  if (alpha >= 1) return b;
  if (alpha <= 0 || !sameAction(a, b) || b.actT <= a.actT) return a;
  return { ...a, actT: a.actT + (b.actT - a.actT) * alpha };
}

// On a delayed link, a valid swing can still be in transit after 240 ms.
// Allow four simulation ticks for scheduling and jitter, with a hard expiry
// if the command is rejected. Dodges don't have a pre-contact pose to hold.
export function previewTimeoutSeconds(action: ActionKind, durationTicks: number, latencyMs = 0): number {
  const ordinary = Math.min(.24, durationTicks / 30);
  if (action === 'dodge' || !Number.isFinite(latencyMs) || latencyMs <= 0) return ordinary;
  return Math.min(.48, Math.max(ordinary, latencyMs / 1000 + 4 / 30));
}

// Start immediately, then ease through the last part of an unconfirmed windup.
// Only the authoritative clock can advance through a strike. Dodges stay free.
export function previewActionTime(elapsedTicks: number, contact: number | null): number {
  const t = Math.max(0, elapsedTicks);
  if (contact === null || t <= contact * .6) return t;
  const tail = contact * .4;
  return contact - tail / (1 + (t - contact * .6) / tail);
}

// Preserve a displayed windup across acknowledgement; never replay it from frame zero.
// If that clock was ahead of the server, hold briefly while the server catches up.
export function continueActionTime(previous: ActionTime | null, target: ActionTime): number {
  return clamp(previous && sameAction(previous, target) ? Math.max(previous.actT, target.actT) : target.actT,
    0, Math.max(0, target.actDur));
}

export interface Stride { phase: number; speed: number }
export function advanceStride(last: Stride, distance: number, dt: number, locomotion: boolean, dashing: boolean, strideScale = 1): Stride {
  if (dt <= 0) return last;
  const travel = locomotion && distance <= dt * 13 + 0.30 ? distance : 0;
  return {
    phase: travel > 0 ? (last.phase + TAU * travel / ((dashing ? 3.45 : 3.0) * strideScale)) % TAU : last.phase,
    speed: last.speed + (clamp(travel / dt, 0, 10) - last.speed) * (1 - Math.exp(-dt * 15)),
  };
}

export const turnStep = (current: number, target: number, dt: number, responsive = 30) => {
  const delta = Math.atan2(Math.sin(target - current), Math.cos(target - current));
  const maxTurn = 30 * dt;
  return current + clamp(delta * (1 - Math.exp(-dt * responsive)), -maxTurn, maxTurn);
};

/** A travelling attack keeps its upper-body pose while the feet follow ground travel. */
export function travelStride(phase: number | undefined, speed: number | undefined, partner = false) {
  const strength = clamp((speed ?? 0) / 4.5, 0, 1);
  const cycle = (phase ?? 0) + (partner ? 1.08 : 0);
  return { step: Math.sin(cycle) * strength, lift: Math.cos(cycle) * strength };
}

export interface GroundStep {
  forward: number;
  lift: number;
  plant: number;
}

/** One planted sweep followed by one return. Opposite feet use a half-cycle offset. */
export function groundStep(phase: number, offset = 0, duty = .55): GroundStep {
  const cycle = phase / TAU + offset;
  const u = cycle - Math.floor(cycle);
  if (u < duty) {
    const s = u / duty;
    return { forward: 1 - 2 * s, lift: 0,
      plant: transitionWeight(s, .15) * transitionWeight(1 - s, .20) };
  }
  const s = (u - duty) / (1 - duty);
  return { forward: -Math.cos(Math.PI * s), lift: Math.sin(Math.PI * s) ** 2, plant: 0 };
}

export function visualStrideScale(charId: 'duo' | 'office' | 'girl', dash: boolean) {
  return charId === 'duo' ? (dash ? .64 : .61) : charId === 'girl' ? .73 : 1;
}

export function transitionWeight(elapsed: number, duration: number) {
  const t = clamp(elapsed / duration, 0, 1);
  return t * t * (3 - 2 * t);
}

/** Let the first visible windup show a little intent without snapping out of the previous pose. */
export function firstWindupBlendTime(dt: number): number {
  return clamp(dt * .60, 0, .012);
}

export function strikePose(ticks: number, totalTicks: number, windup: number, active: number) {
  const end = windup + active;
  const attack = transitionWeight(ticks - windup, 1);
  return {
    load: transitionWeight(ticks, windup) * (1 - attack),
    strike: attack * (1 - transitionWeight(ticks - end, Math.max(1, totalTicks - end))),
  };
}
