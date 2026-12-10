import type { CharId } from '../shared/types.js';
import type { UtilityId } from '../shared/utility.js';
import type { MoveKey } from './move-authoring.js';

/** Brief visual accents for confirmed tactical skills. No movement or damage here. */
export const UTILITY_ACCENT: Record<CharId, Record<UtilityId, MoveKey>> = {
  duo: {
    blink: { body: [-.018,-.042,.035,.15,.04,-.085], quad: { paws: [-.28,-.16,.29,.15], spine: [.15,.10,-.08], tail: [-.23,.14,.14] },
      partner: { paws: [-.11,-.31,.23,.23], spine: [.23,-.12,.11], head: [-.13,.15,0] } },
    cleanse: { body: [.009,.026,-.016,-.11,-.11,.10], quad: { spine: [-.22,-.15,.16], head: [-.20,-.13,.09], tail: [.16,-.27,.20] },
      partner: { spine: [-.11,.25,-.14], head: [.09,-.17,-.16], tail: [-.15,.31,-.13] } },
    heal: { body: [-.022,-.025,-.014,.09,.15,.03], quad: { paws: [.20,.18,.11,.18], head: [.22,-.19,.08], tail: [.17,.23,.016] },
      partner: { paws: [.08,.21,.16,.20], head: [.26,.22,-.09], tail: [.11,-.23,-.12] } },
  },
  office: {
    blink: { body: [.021,.001,-.014,-.10,.22,.11], biped: { spine: [-.11,.20,.16], left: [-.07,-.05,-.21], right: [.22,-.04,-.12], head: [.06,-.19,-.11] } },
    cleanse: { body: [-.007,.001,.014,.035,-.13,-.075], biped: { spine: [.07,-.19,-.13], left: [-.37,-.15,-.12,.19],
      right: [-.32,-.13,-.11,.20], handL: [-.09,.21,.11], handR: [-.09,-.21,-.11] } },
    heal: { body: [.012,.001,.01,.078,.10,-.05], biped: { head: [.15,-.10,.06], right: [-.36,.06,-.28,.19], handR: [.10,-.12,-.09], left: [.05,-.08,-.11] } },
  },
  girl: {
    blink: { body: [.045,-.068,.028,.23,-.16,-.16], biped: { hip: [.16,.22,-.10], spine: [.23,-.28,-.18], head: [-.15,.16,.04],
      left: [-.35,-.06,-.14], right: [.19,-.05,-.14], legL: [-.29,.34,.03], legR: [.27,.24,.04] } },
    cleanse: { body: [.018,.015,-.016,-.064,.11,-.075], biped: { spine: [-.10,.21,-.08], head: [-.11,-.16,-.04],
      left: [-.30,-.18,-.12,.24], right: [-.34,-.20,-.11,.23], handL: [-.14,.18,.16], handR: [-.15,-.16,-.14] } },
    heal: { body: [.023,-.031,-.023,.09,-.10,.055], biped: { hip: [.075,.14,.08], spine: [.11,-.15,.07], head: [.12,.11,-.05],
      left: [-.42,-.01,-.29,.20], handL: [-.08,.14,.10], right: [-.15,-.07,-.19], legL: [-.11,.17,.04], legR: [.12,.19,.03] } },
  },
};


/** Short follow-ups tied to actual second presses or projectile reversals. */
export const DUO_MECHANIC_ACCENT = {
  'perch-return': {
    body: [-.042,-.088,.053,.25,-.135,.135],
    quad: { paws: [.25,.31,.31,.44], spine: [.15,-.13,.10], head: [.18,.12,-.09], tail: [-.20,.25,.11] },
    partner: { paws: [.35,.21,.39,.30], spine: [.19,.15,-.11], head: [.23,-.15,.08], tail: [-.15,-.19,-.10] },
  },
  'pet-reverse': {
    body: [.052,-.037,-.025,-.09,.18,-.145],
    quad: { paws: [-.23,.10,.20,.30], spine: [-.10,.22,-.10], head: [-.08,-.24,.11], tail: [.11,.32,-.12] },
    partner: { paws: [.27,-.28,.20,.32], spine: [.14,-.24,.15], head: [.08,.28,-.12], tail: [-.15,-.23,.14] },
  },
} as const satisfies Record<string, MoveKey>;
export type EventAccentId = UtilityId | keyof typeof DUO_MECHANIC_ACCENT;
