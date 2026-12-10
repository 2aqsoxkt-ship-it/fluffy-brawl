import test from 'node:test';
import assert from 'node:assert/strict';
import { MatchPerfCapture, MatchPerfSamples, normalizePointerTime } from '../src/game/render/match-perf-capture.ts';

const frame = (seq, partial = {}) => ({ seq, mx:0, mz:0, dash:false, attack:false, charge:false,
  s1:false, s2:false, s3:false, dodge:false, ult:false, swap:false, utility:false,
  guard:false, aimX:null, aimZ:null, ...partial });
const near = (p, button, type, observed, dispatchAt=observed) =>
  p.pointer({button,type,observed,eventTime:dispatchAt});

test('the diagnostic does not attach or access the DOM unless explicitly requested', () => {
  for(const value of ['', '?debug=1', '?perf=0', '?perf=10'])
    assert.equal(MatchPerfCapture.attach(value, null), null);
});

test('large and small event timestamps are normalized without importing identity', () => {
  assert.equal(normalizePointerTime(420,430,1_700_000_000_000),420);
  assert.equal(normalizePointerTime(1_700_000_000_420,430,1_700_000_000_000),420);
  assert.equal(normalizePointerTime(600,430,1_700_000_000_000),430);
});

test('receipt and submission are distinct for a drag release, with duplicate snapshots ignored', () => {
  const p=new MatchPerfSamples(600);
  for (const t of [607,613,619,625,631,637,643]) p.callback(t);
  p.submit(607);p.submit(625);
  near(p,'s2','pointerdown',610,605);
  near(p,'s2','pointerup',633,629);
  p.input(frame(9,{s2:true,aimX:4,aimZ:4}),634);
  p.submit(643,9,645);
  p.snapshot(100,9,670);p.snapshot(100,9,700);p.snapshot(98,9,731);
  p.snapshot(102,9,704);p.rtt(8);p.rtt(12);
  const output=p.report(880);
  assert.equal(output.durationMs,280);
  assert.equal(output.snapshots,2);
  assert.equal(output.simulationTicks,2);
  assert.equal(output.callbackIntervalsMs.p95,6);
  assert.equal(output.renderSubmissionIntervalsMs.p95,18);
  assert.equal(output.action.touchToSendMs.p95,1);
  assert.equal(output.action.sendToAuthorityReceiptMs.p95,36);
  assert.equal(output.action.touchToAuthorityReceiptMs.p95,37);
  assert.equal(output.action.touchToFirstActionSubmissionMs.p95,12);
  assert.equal(output.action.acked,1);
  assert.equal(output.rttMs.max,12);
  assert.doesNotMatch(JSON.stringify(output), /playerId|roomCode|actionSeq|aimX|userAgent|token/);
});

test('walk direction changes track touched commands, not the accuracy of their display', () => {
  const p=new MatchPerfSamples(10);
  near(p,'stick','pointermove',31,28);
  p.input(frame(1,{mx:1}),32);
  p.input(frame(2,{mx:1}),47);
  near(p,'stick','pointermove',62,60);
  p.input(frame(3,{mx:-1}),65);
  near(p,'stick','pointerup',80,75);
  p.input(frame(4),82);
  // A keyboard action can be sent; there is no imaginary touch or authority acknowledgement.
  p.input(frame(5,{attack:true}),93);
  const r=p.report(200);
  assert.equal(r.movement.gestureMatchedCommands,3);
  assert.equal(r.movement.touchToSendMs.max,3);
  assert.equal(r.action.sent,1); assert.equal(r.action.touchMatched,0); assert.equal(r.action.acked,0);
  assert.equal(r.action.touchToAuthorityReceiptMs.p50,null);
});
