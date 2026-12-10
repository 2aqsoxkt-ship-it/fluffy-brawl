import type { CharId } from '../shared/types.js';

export type VoiceClip = 'duo-skill' | 'duo-ult' | 'office-skill' | 'office-ult' | 'girl-skill' | 'girl-ult';

/** Kept as short files so the same lines work with Web Audio, including browsers with no Chinese device voice. */
export const COMBAT_VOICES: Readonly<Record<CharId, { signature: VoiceClip; ultimate: VoiceClip }>> = {
  duo: { signature: 'duo-skill', ultimate: 'duo-ult' },
  office: { signature: 'office-skill', ultimate: 'office-ult' },
  girl: { signature: 'girl-skill', ultimate: 'girl-ult' },
};
