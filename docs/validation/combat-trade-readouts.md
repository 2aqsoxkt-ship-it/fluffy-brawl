# Combat trade feedback

The two local readouts show attack results and incoming results separately. One is enough for an ordinary hit, miss, block or hurt cue. When attacks trade, a hit confirmation and a hurt cue can coexist. Both come from the existing authoritative events and expire independently; this adds no damage, impact effects or network traffic. Higher-priority information is protected only within its own readout. The HUD does not intercept touches. Reduced camera effects keep the two text cues without the injury screen layer.

Local Chrome mobile-sized verification through the normal lobby and 单机练习: a real ordinary attack still confirms damage. An injected same-snapshot trade preserved its outgoing hit (19) and incoming hit (24) in both event orders with both the standard solo roster and the actual 3-fighter roster. The prior release hid the confirmed outgoing hit in all four cases. At 844×390 the two readouts measured 38 px high with 4 px in between. This was not tested on a physical phone.

Run `node --experimental-vm-modules --disable-warning=ExperimentalWarning --test scripts/combat-readouts.test.mjs` for independent priority, timing, reduced-effect and clearing cases.
