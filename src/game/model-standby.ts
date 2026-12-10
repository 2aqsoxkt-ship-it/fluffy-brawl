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
    [0x634092,0,.50,.035,.255,.24,.19],[gold,0,.78,.08,.24,.18,.19],
    [gold,-.145,.906,.03,.079,.108,.064],[gold,.145,.906,.03,.079,.108,.064],
    [eye,-.095,.80,.25,.039,.031,.025],[eye,.095,.80,.25,.039,.031,.025],
    [white,0,.736,.245,.11,.054,.049], [gold,-.264,.5,.115,.085,.092,.113],[gold,.264,.5,.115,.085,.092,.113],
    [0xe5d8c5,.27,.58,.205,.055,.053,.052],[boot,-.13,.335,.22,.11,.075,.17],[boot,.13,.335,.22,.11,.075,.17],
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

export interface OfficeChair {
  base: THREE.Group;
  swivel: THREE.Group;
  tablet: THREE.Group;
  height: number;
  stowed: number;
  rollPhase: number;
  rollMarks: THREE.InstancedMesh;
  firstRollMark: number;
  materials: THREE.Material[];
  geometries: THREE.BufferGeometry[];
}

/** The swivel follows the seated fighter; the caster assembly remains upright below it. */
export function keepChairCastersUpright(chair: OfficeChair, body: THREE.Object3D, upright: boolean) {
  if (!upright) {
    chair.base.position.set(0, 0, 0);
    chair.base.quaternion.identity();
    return;
  }
  chair.base.quaternion.copy(body.quaternion).invert();
  chair.base.position.set(0, -body.position.y, 0).applyQuaternion(chair.base.quaternion).divide(body.scale);
}

const wheelPos = new THREE.Vector3(), wheelSize = new THREE.Vector3();
const wheelRot = new THREE.Quaternion(), wheelMatrix = new THREE.Matrix4();
const wheelEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const wheelYaw = Array.from({ length: 5 }, (_, i) => i * Math.PI * 2 / 5);

/** Draw the visible rubber tread travel without moving the caster assembly or adding a draw call. */
export function rollOfficeCasters(chair: OfficeChair, metres: number) {
  if (metres <= .00001) return;
  const h = chair.height, ring = .031 * h;
  chair.rollPhase = (chair.rollPhase + metres / ring) % (Math.PI * 2);
  wheelSize.set(.021 * h, .008 * h, .014 * h);
  for (let i = 0; i < wheelYaw.length; i++) {
    const yaw = wheelYaw[i], x = Math.sin(yaw), z = Math.cos(yaw);
    for (let mark = 0; mark < 2; mark++) {
      const pitch = chair.rollPhase + mark * Math.PI + i * .29;
      const along = .229 * h + ring * Math.sin(pitch);
      wheelPos.set(x * along + z * .021 * h, .032 * h + ring * Math.cos(pitch), z * along - x * .021 * h);
      wheelRot.setFromEuler(wheelEuler.set(pitch, yaw, 0));
      chair.rollMarks.setMatrixAt(chair.firstRollMark + i * 2 + mark, wheelMatrix.compose(wheelPos, wheelRot, wheelSize));
    }
  }
  chair.rollMarks.instanceMatrix.needsUpdate = true;
}

/** At rest the office cat holds the slate; when fighting it tucks into the chair's side sleeve. */
export function poseOfficeTablet(chair: OfficeChair, stow: boolean, dt: number) {
  const velocity = stow ? 24 : 12;
  chair.stowed += (Number(stow) - chair.stowed) * (1 - Math.exp(-Math.max(0, dt) * velocity));
  const f = chair.stowed, h = chair.height;
  const mix = (a: number, b: number) => (a + (b - a) * f) * h;
  chair.tablet.position.set(mix(0, -.307), mix(.512, .394), mix(.243, -.018));
  chair.tablet.rotation.set(-.125 + f * .16, f * Math.PI * .5, f * .17);
}

type ChairPart = readonly [color: number, x: number, y: number, z: number, sx: number, sy: number, sz: number,
  rotX?: number, rotY?: number, rotZ?: number];

/** The detailed GLB is the cat alone. Its seat and caster base are independent rigid groups. */
export function createOfficeChair(height: number, gradientMap: THREE.Texture): OfficeChair {
  const base = new THREE.Group();
  base.name = 'OfficeChair_CasterBase';
  const swivel = new THREE.Group();
  swivel.name = 'OfficeChair_SwivelSeat';
  const tablet = new THREE.Group();
  tablet.name = 'OfficeChair_Tablet';
  swivel.add(tablet);
  const material = new THREE.MeshToonMaterial({ color: 0xffffff, gradientMap, emissive: 0xffffff, emissiveIntensity: .05 });
  const box = new THREE.BoxGeometry(1, 1, 1);
  const capsule = new THREE.SphereGeometry(.5, 12, 8);
  const wheel = new THREE.CylinderGeometry(.5, .5, 1, 12);
  const pos = new THREE.Vector3(), scale = new THREE.Vector3(), q = new THREE.Quaternion();
  const rot = new THREE.Euler(), matrix = new THREE.Matrix4(), color = new THREE.Color();
  const make = (parent: THREE.Group, geometry: THREE.BufferGeometry, parts: readonly ChairPart[]) => {
    const mesh = new THREE.InstancedMesh(geometry, material, parts.length);
    mesh.castShadow = true;
    parts.forEach(([rgb, x, y, z, sx, sy, sz, rx = 0, ry = 0, rz = 0], i) => {
      pos.set(x * height, y * height, z * height); scale.set(sx * height, sy * height, sz * height);
      q.setFromEuler(rot.set(rx, ry, rz)); matrix.compose(pos, q, scale);
      mesh.setMatrixAt(i, matrix); mesh.setColorAt(i, color.setHex(rgb));
    });
    mesh.computeBoundingSphere();
    mesh.computeBoundingBox();
    parent.add(mesh);
    return mesh;
  };
  const shell = 0x352a29, padding = 0x68483a, seam = 0xb49074, steel = 0x756b6b, rubber = 0x282626;
  const casterParts: ChairPart[] = [];
  const casterTreads: ChairPart[] = [];
  for (let j = 0; j < 5; j++) {
    const a = Math.PI * 2 * j / 5;
    const x = Math.sin(a), z = Math.cos(a);
    casterParts.push([shell, x * .125, .056, z * .125, .076, .042, .270, 0, a, 0]);
    const tx = z * .021, tz = -x * .021;
    casterTreads.push([rubber, x * .229 + tx, .032, z * .229 + tz, .069,.032,.069, 0, a, Math.PI * .5],
      [rubber, x * .229 - tx, .032, z * .229 - tz, .069,.032,.069, 0, a, Math.PI * .5],
      [steel, x * .232, .039, z * .232, .041,.061,.041, 0, a, Math.PI * .5]);
  }
  const firstRollMark = casterParts.length;
  for (const a of wheelYaw) {
    const x = Math.sin(a), z = Math.cos(a);
    for (const y of [.063, .001]) casterParts.push([0x525054, x * .229 + z * .021, y,
      z * .229 - x * .021, .021, .008, .014, 0, a, 0]);
  }
  const rollMarks = make(base, box, casterParts);
  rollMarks.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  make(base, wheel, [[steel,0,.159,0,.081,.222,.081], [padding,0,.067,0,.116,.076,.116],
    [seam,0,.201,0,.097,.030,.097], ...casterTreads]);
  make(swivel, capsule, [
    [shell,0,.266,-.018,.606,.109,.489], [padding,0,.298,-.016,.587,.079,.462],
    [padding,0,.599,-.239,.463,.579,.102,-.16],
  ]);
  make(swivel, box, [
    [shell,0,.600,-.279,.495,.600,.087,-.16],
    [seam,0,.864,-.318,.373,.021,.018,-.16],
    [steel,-.253,.337,-.084,.042,.147,.047], [steel,.253,.337,-.084,.042,.147,.047],
    [shell,-.267,.413,-.042,.101,.042,.282], [shell,.267,.413,-.042,.101,.042,.282],
    [padding,-.267,.429,-.042,.089,.020,.268], [padding,.267,.429,-.042,.089,.020,.268],
    [steel,0,.423,-.223,.114,.34,.052,-.16],
    [shell,.337,.411,.033,.132,.027,.125],
    [shell,-.319,.348,-.022,.072,.221,.200],
  ]);
  make(swivel, wheel, [
    [0x754626,.362,.463,.039,.097,.104,.097],
    [0xdab794,.362,.447,.039,.099,.030,.099],
    [0xc8b49e,.362,.519,.039,.106,.019,.106],
  ]);
  make(tablet, box, [
    [0x5b5857,0,0,0,.447,.277,.023],
    [0xaaa5a0,0,0,.012,.418,.248,.014],
    [0x42424a,0,0,-.014,.420,.247,.009],
    [0x838279,0,-.014,.021,.051,.027,.005],
    [0x454040,-.175,.096,.021,.031,.028,.005],
  ]);
  const chair: OfficeChair = { base, swivel, tablet, height, stowed: 0, rollPhase: 0, rollMarks, firstRollMark,
    materials: [material], geometries: [box, capsule, wheel] };
  poseOfficeTablet(chair, false, 0);
  return chair;
}
