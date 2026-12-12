export interface BeatSample {
  id: string;
  skill: string;
  action: string;
  seq?: number;
  castId?: number;
  frame: number;
  releaseAt: number;
}

type Beat = 'windup' | 'release';
type Track = BeatSample & { released: boolean };

const strikes = new Set(['attack', 'skill1', 'skill2', 'skill3']);

/** Only authoritative action snapshots drive attack audio. Motion prediction remains independent. */
export class StrikeRead {
  private tracks = new Map<string, Track>();

  sample(read: BeatSample): Beat | null {
    if (!strikes.has(read.action) || !read.skill) {
      this.tracks.delete(read.id);
      return null;
    }
    const last = this.tracks.get(read.id);
    // Cast ids and input sequence numbers use different counters.
    const comparableCast = read.castId !== undefined && last?.castId !== undefined;
    const comparableSeq = read.seq !== undefined && last?.seq !== undefined;
    const fresh = !last || last.action !== read.action || last.skill !== read.skill ||
      (comparableCast ? read.castId !== last.castId : comparableSeq ? read.seq !== last.seq : read.frame + 2 < last.frame);
    const release = read.frame >= Math.max(0, read.releaseAt);
    if (fresh) {
      this.tracks.set(read.id, { ...read, released: release });
      return release ? 'release' : 'windup';
    }
    const already = last.released;
    last.frame = read.frame;
    last.seq = read.seq;
    last.castId = read.castId;
    if (!already && release) {
      last.released = true;
      return 'release';
    }
    return null;
  }

  clear() { this.tracks.clear(); }
}

export const COUNTER_NAMES = {
  'duo-switch': '双拍换位',
  'duo-sling': '搭档侧袭',
  'office-reverse': '转椅回击',
  'girl-step': '擦身反斩',
} as const;
