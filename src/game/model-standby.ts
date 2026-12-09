import * as THREE from 'three';
import type { ModelKey } from './assets.js';

type Part = readonly [color: number, x: number, y: number, z: number, sx: number, sy: number, sz: number];
const white = 0xfff6dc, eye = 0x20243a, pink = 0xf29ba0, gold = 0xe9a449;
const coat = 0x347c70, hair = 0x303348, skin = 0xe6ae89, boot = 0x422f4c;
const kits: Record<ModelKey, readonly Part[]> = {
  cat: [
    [white, 0,.32,-.05,.31,.24,.40], [white,0,.62,.24,.27,.24,.22],
    [white,-.17,.83,.24,.075,.13,.08],[white,.17,.83,.24,.075,.13,.08],
    [pink,-.17,.85,.29,.044,.085,.035],[pink,.17,.85,.29,.044,.085,.035],
    [eye,-.106,.66,.432,.037,.044,.027],[eye,.106,.66,.432,.037,.044,.027],[pink,0,.58,.451,.048,.03,.026],
    [white,-.2,.14,.12,.107,.14,.12],[white,.2,.14,.12,.107,.14,.12],[white,0,.48,-.43,.09,.19,.11],
  ],
  dog: [
    [gold,0,.31,-.07,.31,.24,.41],[gold,0,.62,.22,.28,.24,.23],
    [0xad692f,-.265,.64,.18,.105,.22,.12],[0xad692f,.265,.64,.18,.105,.22,.12],
    [white,0,.56,.40,.18,.117,.13],[eye,0,.6,.508,.055,.035,.029],
    [eye,-.118,.655,.412,.033,.041,.024],[eye,.118,.655,.412,.033,.041,.024],
    [gold,-.20,.14,.13,.124,.14,.13],[gold,.20,.14,.13,.124,.14,.13],[gold,0,.52,-.44,.104,.18,.12],
  ],
  office: [
    [boot,0,.10,0,.31,.10,.24],[0x825abe,0,.27,-.14,.29,.20,.23],
    [0x634092,0,.52,-.03,.285,.28,.21],[gold,0,.78,.08,.24,.18,.19],
    [gold,-.145,.906,.03,.079,.108,.064],[gold,.145,.906,.03,.079,.108,.064],
    [eye,-.095,.80,.25,.039,.031,.025],[eye,.095,.80,.25,.039,.031,.025],
    [white,0,.736,.245,.11,.054,.049], [gold,-.264,.5,.115,.085,.092,.113],[gold,.264,.5,.115,.085,.092,.113],
    [0xe5d8c5,.27,.58,.205,.055,.053,.052],[boot,-.14,.282,.22,.11,.072,.16],[boot,.14,.282,.22,.11,.072,.16],
  ],
  girl: [
    [hair,0,.87,-.038,.182,.125,.125],[skin,0,.835,.045,.131,.126,.119],
    [hair,0,.917,.03,.16,.065,.128],[eye,-.054,.85,.155,.018,.015,.012],[eye,.054,.85,.155,.018,.015,.012],
    [coat,0,.59,0,.174,.17,.113],[0xf3d48f,0,.626,.105,.045,.095,.027],
    [coat,-.184,.53,.011,.055,.135,.061],[coat,.184,.53,.011,.055,.135,.061],
    [skin,-.188,.398,.02,.046,.045,.046],[skin,.188,.398,.02,.046,.045,.046],
    [boot,-.079,.27,0,.069,.188,.072],[boot,.079,.27,0,.069,.188,.072],
    [hair,-.08,.057,.05,.083,.058,.095],[hair,.08,.057,.05,.083,.058,.095],
  ],
};

export function createStandbyModel(key: ModelKey, height: number, gradientMap: THREE.Texture) {
  const parts = kits[key];
  const geometry = new THREE.SphereGeometry(1, 9, 7);
  const material = new THREE.MeshToonMaterial({ color: 0xffffff, gradientMap, emissive: 0xffffff, emissiveIntensity: 0.05 });
  const mesh = new THREE.InstancedMesh(geometry, material, parts.length);
  const pos = new THREE.Vector3(), scale = new THREE.Vector3(), rot = new THREE.Quaternion(), mat = new THREE.Matrix4();
  const color = new THREE.Color();
  parts.forEach(([rgb, x, y, z, sx, sy, sz], i) => {
    pos.set(x * height, y * height, z * height);
    scale.set(sx * height, sy * height, sz * height);
    mesh.setMatrixAt(i, mat.compose(pos, rot, scale));
    mesh.setColorAt(i, color.setHex(rgb));
  });
  mesh.computeBoundingSphere();
  mesh.computeBoundingBox();
  mesh.castShadow = true;
  return mesh;
}
