import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import * as THREE from 'three';

registerHooks({ resolve(id, context, next) {
  return next(id.startsWith('.') && id.endsWith('.js') && context.parentURL?.includes('/src/')
    ? id.slice(0, -3) + '.ts' : id, context);
} });

const { FighterView } = await import('../src/game/fighter.ts');
const { assets } = await import('../src/game/assets.ts');
const { computePose } = await import('../src/game/anim.ts');
const { combatMotionTiming } = await import('../src/game/choreography.ts');

const standing = {
  charId: 'duo', x: 0, y: 0, z: 0, face: 0, groundY: 0,
  action: 'idle', actT: 0, actDur: 0, actionSeq: 1, skill: '', comboIndex: 1,
  lead: 0, hitstun: 0, invuln: 0, alive: true, moving: false, dashing: false, airborne: false,
};

test('a formation pose does not add an absolute partner scale as a motion-layer delta', () => {
  for (const action of ['idle', 'run', 'dash', 'air', 'ko', 'respawn']) {
    for (const time of [0, Math.PI / 3.7, 3.2, 7, 17]) {
      const pose = computePose({ ...standing, action, time,
        actDur: 18, actT: 9, alive: action !== 'ko', strideSpeed: 5 });
      assert.equal(pose.subScale, .96, action);
      assert.ok(Math.abs(pose.subX + .61) < .08 && Math.abs(pose.subZ + .16) < .10,
        action + ' must not add the partner rest translation a second time');
    }
  }
});

test('cat and dog keep their own world scale through both roles and every combat state', () => {
  // This fixture checks group transforms without a GPU. The browser sweep separately uses both original GLBs.
  const saved = globalThis.document;
  globalThis.document = { createElement: () => ({ getContext: () => ({
    createRadialGradient: () => ({ addColorStop() {} }), fillRect() {},
  }) }) };
  const make = (height) => {
    const object = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(.3, height, .5), new THREE.MeshStandardMaterial());
    object.add(body);
    return { object, height, radius: .25, body };
  };
  const cat = make(.74), dog = make(.8);
  const originalCat = assets.models.get('cat'), originalDog = assets.models.get('dog');
  assets.models.set('cat', cat); assets.models.set('dog', dog);
  const pets = new FighterView('duo-size', 'duo', false);
  try {
    assert.ok(pets.prepareOriginalModels());
    const models = pets.body.children;
    assert.equal(models.length, 2);
    const clipPairs = [
      ['idle', ''], ['run', ''], ['dash', ''], ['air', ''],
      ...['combo1', 'combo2', 'combo3', 'combo4', 'charge'].map(skill => ['attack', skill]),
      ['skill1', 'duo_s1'], ['skill2', 'duo_s2'], ['skill3', 'duo_s3'], ['ult', 'duo_ult'],
      ['guard', ''], ['dodge', ''], ['hit', ''], ['stun', ''], ['ko', ''], ['respawn', ''],
    ];
    let time = .7, seq = 0, sawDifferentFormation = false;
    const pos = new THREE.Vector3(), other = new THREE.Vector3(), scale = new THREE.Vector3();
    let minGap = Infinity;
    const sample = (snap, dt) => {
      pets.update(snap, dt, time += dt);
      pets.root.updateMatrixWorld(true);
      models[0].getWorldPosition(pos);
      models[1].getWorldPosition(other);
      minGap = Math.min(minGap, pos.distanceTo(other));
      if (pets.lastLead === 1 && other.x > pos.x + .25) sawDifferentFormation = true;
      for (let i = 0; i < 2; i++) {
        models[i].getWorldScale(scale);
        assert.ok(scale.toArray().every(x => Math.abs(x - 1.38) < 1e-10),
          `model ${i}, ${snap.action}, lead ${snap.lead}: ${scale.toArray()}`);
      }
    };
    for (const lead of [0, 1, 0]) {
      for (const [action, skill] of clipPairs) {
        for (const alternate of action.startsWith('skill') ? [false, true] : [false]) {
          const snap = { ...standing, action, skill, actionSeq: ++seq, lead, alive: action !== 'ko',
            loadout: alternate ? ['alt', 'alt', 'alt'] : undefined };
          const timing = combatMotionTiming(snap);
          snap.actDur = timing ? timing.windup + timing.active + timing.recovery : 18;
          if (action === 'respawn') pets.resetLifePose();
          for (let tick = 0; tick <= snap.actDur; tick++)
            sample({ ...snap, face: .17, actT: tick, x: action === 'run' ? tick * .07 : 0 }, tick % 2 ? 1 / 120 : 1 / 30);
        }
      }
    }
    assert.ok(sawDifferentFormation, 'the dog actually takes the lead position');
    assert.ok(minGap > .29, 'the pair still maintains separate formation anchors');
  } finally {
    pets.dispose();
    cat.body.geometry.dispose(); cat.body.material.dispose();
    dog.body.geometry.dispose(); dog.body.material.dispose();
    if (originalCat) assets.models.set('cat', originalCat); else assets.models.delete('cat');
    if (originalDog) assets.models.set('dog', originalDog); else assets.models.delete('dog');
    if (saved === undefined) delete globalThis.document; else globalThis.document = saved;
  }
});
