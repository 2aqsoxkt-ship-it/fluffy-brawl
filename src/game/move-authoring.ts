/** Artist-authored local offsets. Angles are model-space radians, positions in metres. */
export type MoveVec = readonly [number, number, number];
export type MoveBody = readonly [x: number, y: number, z: number, pitch: number, yaw: number, roll: number];
export type MovePartner = readonly [x: number, y: number, z: number, yaw: number, scale: number];
export type MoveArm = readonly [pitch: number, flare: number, elbow: number, yaw?: number];
export type MoveLeg = readonly [pitch: number, knee: number, flare?: number];
export type MovePaws = readonly [frontL: number, frontR: number, rearL: number, rearR: number];

export interface MoveBiped {
  hip?: MoveVec;
  spine?: MoveVec;
  head?: MoveVec;
  left?: MoveArm;
  right?: MoveArm;
  handL?: MoveVec;
  handR?: MoveVec;
  sling?: MoveVec;
  legL?: MoveLeg;
  legR?: MoveLeg;
}
export interface MoveQuad {
  paws?: MovePaws;
  spine?: MoveVec;
  head?: MoveVec;
  tail?: MoveVec;
  haunch?: MoveVec;
}
export interface MoveKey {
  body?: MoveBody;
  sub?: MovePartner;
  biped?: MoveBiped;
  quad?: MoveQuad;
  partner?: MoveQuad;
}

export interface MoveClip {
  prepare: MoveKey;
  contact: MoveKey;
  follow: MoveKey;
  /** Whole turns during the active portion. */
  turns?: number;
  alternateContact?: MoveKey;
  /** Optional strike-by-strike poses, sampled on the authority's contact beats. */
  beatContacts?: readonly MoveKey[];
}
export interface MoveWaypoint {
  at: number;
  key: MoveKey;
}
export interface MovePhrase {
  tell: MoveWaypoint;
  land: MoveWaypoint;
  reset?: MoveKey;
  ender?: MoveKey;
  load?: number;
  follow?: number;
  hold?: number;
}
export type MoveSlot = 'first' | 'second' | 'third' | 'finish' | 'charge' | 's1' | 's2' | 's3' | 'ult';
export type SkillSlot = 's1' | 's2' | 's3';
export type LocomotionSlot = 'idle' | 'run' | 'dash' | 'air' | 'respawn' | 'ko';
export type ReactionSlot = 'guard' | 'brace' | 'dodge' | 'dodgeLand' | 'hit' | 'hitSettle' | 'stun';
export type FullMove = { clip: MoveClip; phrase: MovePhrase };

export interface CharacterMoves {
  clips: Record<MoveSlot, MoveClip>;
  phrases: Record<MoveSlot, MovePhrase>;
  alternate: Record<SkillSlot, FullMove>;
  dogLead?: {
    base: Partial<Record<MoveSlot, FullMove>>;
    alternate: Partial<Record<SkillSlot, FullMove>>;
  };
  reaction: Record<ReactionSlot, MoveKey>;
  /** Small secondary offsets layered onto locomotion, not replacements for the stance or gait. */
  locomotion: Record<LocomotionSlot, MoveKey>;
}
