import * as THREE from "three";
import type { WallFade } from "./materials";

// Inspect mode for the preview wall: tap a keycap, it floats and tumbles toward the
// centre while the rest of the wall fades out and lighting crossfades to real-time.

export interface Placement {
  x: number;
  z: number;
  key: number;
  bucket: number;
  index: number;
}

export interface InspectHost {
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
  canvas: HTMLCanvasElement;
  buckets: THREE.InstancedMesh[];
  plate: THREE.Mesh;
  plateMaterial: THREE.MeshBasicMaterial;
  wallMaterial: THREE.MeshPhysicalMaterial;
  inspectMaterial: THREE.MeshPhysicalMaterial;
  realtime: { value: number };
  wallFade: WallFade;
  fullGeometry: THREE.BufferGeometry;
  placements: () => Placement[];
  view: () => { x: number; z: number; h: number };
  requestRender: () => void;
  keyStyle: (key: number) => [number, number, number, number];
}

const ENTER_S = 1.25;
const EXIT_S = 1.15;
const FADE_S = 0.5;
const TAP_PX = 10;
const TAP_MS = 450;

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const smooth = (t: number) => {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
};
function clamp01(t: number) { return Math.max(0, Math.min(1, t)); }

interface Flight {
  duration: number;
  rotations: THREE.Quaternion[];
  lateral: THREE.Vector2;
  lift: number;
}

interface BodyInertia {
  moments: [number, number, number];
  // Maps principal-axis coordinates into the keycap's local coordinates.
  basis: THREE.Quaternion;
}

interface DiagonalBasis {
  values: number[];
  vectors: number[][];
}

function diagonalize(input: number[][]): DiagonalBasis {
  const a = input.map(row => row.slice());
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const scale = Math.max(Math.abs(a[0][0]), Math.abs(a[1][1]), Math.abs(a[2][2]), 1e-20);
  for (let sweep = 0; sweep < 32; sweep++) {
    const off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]);
    if (off < scale * 1e-12) break;
    for (let p = 0; p < 2; p++) {
      for (let q = p + 1; q < 3; q++) {
        if (Math.abs(a[p][q]) < scale * 1e-15) continue;
        const tau = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = (tau < 0 ? -1 : 1) / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
        const c = 1 / Math.sqrt(1 + t * t);
        const s = t * c;
        const apq = a[p][q];
        a[p][p] -= t * apq;
        a[q][q] += t * apq;
        a[p][q] = a[q][p] = 0;
        const k = 3 - p - q;
        const akp = a[k][p], akq = a[k][q];
        a[k][p] = a[p][k] = c * akp - s * akq;
        a[k][q] = a[q][k] = s * akp + c * akq;
        for (let r = 0; r < 3; r++) {
          const vp = v[r][p], vq = v[r][q];
          v[r][p] = c * vp - s * vq;
          v[r][q] = s * vp + c * vq;
        }
      }
    }
  }
  return { values: [a[0][0], a[1][1], a[2][2]], vectors: v };
}

// Uniform-density volume integral over tetrahedra formed by the closed mesh.
function computeInertia(geometry: THREE.BufferGeometry): BodyInertia {
  const pos = geometry.getAttribute("position");
  const index = geometry.getIndex();
  const count = index ? index.count : pos.count;
  let mass = 0;
  const first = [0, 0, 0];
  const second = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const cross = new THREE.Vector3();
  for (let i = 0; i + 2 < count; i += 3) {
    a.fromBufferAttribute(pos, index ? index.getX(i) : i);
    b.fromBufferAttribute(pos, index ? index.getX(i + 1) : i + 1);
    c.fromBufferAttribute(pos, index ? index.getX(i + 2) : i + 2);
    const volume = a.dot(cross.crossVectors(b, c)) / 6;
    mass += volume;
    const av = [a.x, a.y, a.z], bv = [b.x, b.y, b.z], cv = [c.x, c.y, c.z];
    const sum = [a.x + b.x + c.x, a.y + b.y + c.y, a.z + b.z + c.z];
    for (let j = 0; j < 3; j++) {
      first[j] += volume * sum[j] / 4;
      for (let k = j; k < 3; k++) {
        second[j][k] += volume * (
          av[j] * av[k] + bv[j] * bv[k] + cv[j] * cv[k] + sum[j] * sum[k]
        ) / 20;
      }
    }
  }
  if (Math.abs(mass) < 1e-12) throw new Error("Cannot compute keycap inertia from an empty mesh");
  // Signed volume makes the result independent of a global reversal of winding.
  const cm = first.map(x => x / mass);
  const cov = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let j = 0; j < 3; j++) {
    for (let k = j; k < 3; k++) {
      cov[j][k] = cov[k][j] = second[j][k] / mass - cm[j] * cm[k];
    }
  }
  const trace = cov[0][0] + cov[1][1] + cov[2][2];
  const tensor = cov.map((row, j) => row.map((x, k) => (j === k ? trace : 0) - x));
  const { values, vectors } = diagonalize(tensor);
  const x = new THREE.Vector3(vectors[0][0], vectors[1][0], vectors[2][0]).normalize();
  const y = new THREE.Vector3(vectors[0][1], vectors[1][1], vectors[2][1]).normalize();
  const z = new THREE.Vector3(vectors[0][2], vectors[1][2], vectors[2][2]).normalize();
  if (x.dot(new THREE.Vector3().crossVectors(y, z)) < 0) z.negate();
  const basis = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
  return { moments: [values[0], values[1], values[2]], basis };
}

function rotationVector(q: THREE.Quaternion, out: THREE.Vector3) {
  const sign = q.w < 0 ? -1 : 1;
  const x = q.x * sign, y = q.y * sign, z = q.z * sign, w = q.w * sign;
  const len = Math.hypot(x, y, z);
  if (len < 1e-8) return out.set(0, 0, 0);
  return out.set(x, y, z).multiplyScalar((2 * Math.atan2(len, w)) / len);
}

const SETTLE_AT = 0.65;

function flightConverged(f: Flight): boolean {
  const last = f.rotations.length - 1;
  const q = f.rotations[last];
  const angle = 2 * Math.atan2(Math.hypot(q.x, q.y, q.z), Math.abs(q.w));
  const previous = f.rotations[last - 1];
  const d = q.clone().multiply(previous.clone().invert());
  const delta = 2 * Math.atan2(Math.hypot(d.x, d.y, d.z), Math.abs(d.w));
  const speed = delta / (f.duration / last);
  return angle <= 0.05 * Math.PI / 180 && speed <= 0.01;
}
const PHYSICS_DT = 1 / 480;
// Let the spring integrate farther so it is fully at rest before the handoff.
const SETTLE_EXTENSION = 2.8;

// Precompute each flight so the motion is identical at any frame rate.
function simulateFlight(start: THREE.Quaternion, returning: boolean, body: BodyInertia): Flight {
  let seed = Math.floor(Math.random() * 4294967296) >>> 0;
  const rand = () => {
    seed = (seed + 0x6D2B79F5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const duration = returning ? 1.15 + rand() * 0.15 : 1.25 + rand() * 0.15;
  const settleTime = duration * SETTLE_AT;
  const settleDuration = duration - settleTime;
  const damping = 0.16 + rand() * 0.08;
  const lateralAngle = rand() * Math.PI * 2;
  const lateral = new THREE.Vector2(Math.cos(lateralAngle), Math.sin(lateralAngle))
    .multiplyScalar(returning ? 0.035 + rand() * 0.025 : 0.055 + rand() * 0.035);

  // Comparable angular velocity on all three principal axes, in a random octant.
  const initial = new THREE.Vector3();
  const component = () => (rand() < 0.5 ? -1 : 1) * (0.8 + rand() * 0.4);
  initial.set(component(), component(), component()).normalize();
  const turns = returning ? 0.22 + rand() * 0.16 : 0.52 + rand() * 0.30;
  initial.multiplyScalar(turns * Math.PI * 2 * damping / (1 - Math.exp(-damping * settleTime)));

  const [ix, iy, iz] = body.moments;
  const inverseBasis = body.basis.clone().invert();

  // State: orientation of the principal frame in world space, then principal-frame
  // angular velocity. The target orientation is the identity keycap orientation.
  let state = new Float64Array(7);
  const startPrincipal = start.clone().multiply(body.basis).normalize();
  state.set([startPrincipal.x, startPrincipal.y, startPrincipal.z, startPrincipal.w,
    initial.x, initial.y, initial.z]);

  const k1 = new Float64Array(7), k2 = new Float64Array(7);
  const k3 = new Float64Array(7), k4 = new Float64Array(7);
  const temp = new Float64Array(7);
  const target = body.basis.clone();
  const errorQ = new THREE.Quaternion();
  const currentQ = new THREE.Quaternion();
  const currentInv = new THREE.Quaternion();
  const springError = new THREE.Vector3();
  const springVelocity = new THREE.Vector3();
  const settleAngle = rand() * Math.PI * 2;
  const settleSide = new THREE.Vector3(Math.cos(settleAngle), 0, Math.sin(settleAngle));

  const derivative = (s: Float64Array, t: number, settling: boolean, out: Float64Array) => {
    const norm = Math.hypot(s[0], s[1], s[2], s[3]);
    const x = s[0] / norm, y = s[1] / norm, z = s[2] / norm, w = s[3] / norm;
    const wx = s[4], wy = s[5], wz = s[6];

    out[0] = 0.5 * (w * wx + y * wz - z * wy);
    out[1] = 0.5 * (w * wy + z * wx - x * wz);
    out[2] = 0.5 * (w * wz + x * wy - y * wx);
    out[3] = -0.5 * (x * wx + y * wy + z * wz);

    // Euler's equations: I * d(omega)/dt = (I * omega) × omega.
    out[4] = (iy - iz) * wy * wz / ix - damping * wx;
    out[5] = (iz - ix) * wz * wx / iy - damping * wy;
    out[6] = (ix - iy) * wx * wy / iz - damping * wz;

    if (settling) {
      // Body-frame error: current^-1 * target, expressed as a rotation vector.
      // Integrate the spring as an angular acceleration, preserving velocity
      // across the transition from free flight.
      errorQ.set(
        w * target.x - x * target.w - y * target.z + z * target.y,
        w * target.y - y * target.w - z * target.x + x * target.z,
        w * target.z - z * target.w - x * target.y + y * target.x,
        w * target.w + x * target.x + y * target.y + z * target.z
      );
      const ex = errorQ.x, ey = errorQ.y, ez = errorQ.z;
      const len = Math.hypot(ex, ey, ez);
      const factor = len > 1e-9 ? 2 * Math.atan2(len, errorQ.w) / len : 2;
      const progress = clamp01((t - settleTime) / settleDuration);
      const engage = smooth(progress / 0.16);
      // Increase stiffness smoothly toward the end to bring the key fully to rest.
      const frequency = (5.4 + 0.8 * smooth(progress)) / settleDuration;

      currentQ.set(x, y, z, w);
      springError.set(ex * factor, ey * factor, ez * factor).applyQuaternion(currentQ);
      springVelocity.set(wx, wy, wz).applyQuaternion(currentQ);
      currentInv.copy(currentQ).invert();

      // Different spring rates and a temporary sideways component make the
      // settling direction wander. The sideways component fades out before rest.
      const phase = clamp01((t - settleTime) / (settleDuration * 1.5));
      const curve = 0.55 * smooth(phase / 0.3) * (1 - smooth((phase - 0.3) / 0.7));
      springVelocity.set(
        springAxis(springError.x + springError.y * settleSide.z * curve, springVelocity.x, 1.08),
        springAxis(springError.y, springVelocity.y, 1.00),
        springAxis(springError.z - springError.y * settleSide.x * curve, springVelocity.z, 1.14)
      );
      springVelocity.applyQuaternion(currentInv);
      for (let j = 0; j < 3; j++) {
        const spring = springVelocity.getComponent(j);
        out[4 + j] = out[4 + j] * (1 - engage) + spring * engage;
      }

      function springAxis(error: number, velocity: number, multiplier: number) {
        const f = frequency * multiplier;
        return f * f * error - 2 * f * velocity;
      }
    }
  };

  const integrate = (t: number, h: number, settling: boolean) => {
    derivative(state, t, settling, k1);
    for (let j = 0; j < 7; j++) temp[j] = state[j] + k1[j] * h * 0.5;
    derivative(temp, t + h * 0.5, settling, k2);
    for (let j = 0; j < 7; j++) temp[j] = state[j] + k2[j] * h * 0.5;
    derivative(temp, t + h * 0.5, settling, k3);
    for (let j = 0; j < 7; j++) temp[j] = state[j] + k3[j] * h;
    derivative(temp, t + h, settling, k4);
    for (let j = 0; j < 7; j++) state[j] += h * (k1[j] + 2 * k2[j] + 2 * k3[j] + k4[j]) / 6;
    const n = Math.hypot(state[0], state[1], state[2], state[3]);
    state[0] /= n; state[1] /= n; state[2] /= n; state[3] /= n;
  };

  const times = [0];
  const keyOrientation = () => new THREE.Quaternion(state[0], state[1], state[2], state[3])
    .multiply(inverseBasis).normalize();
  const samples: THREE.Quaternion[] = [start.clone()];

  for (let phase = 0; phase < 2; phase++) {
    const settling = phase === 1;
    const begin = settling ? settleTime : 0;
    const end = settling ? settleTime + settleDuration * SETTLE_EXTENSION : settleTime;
    const count = Math.ceil((end - begin) / PHYSICS_DT - 1e-9);
    if (settling) {
      // Choose the shortest path if it agrees with the current momentum.
      // Near a half-turn, continue forward instead of abruptly reversing.
      const current = new THREE.Quaternion(state[0], state[1], state[2], state[3]);
      if (current.dot(target) < 0) {
        for (let j = 0; j < 4; j++) state[j] = -state[j];
        current.set(state[0], state[1], state[2], state[3]);
      }
      const initialError = current.clone().invert().multiply(target);
      const momentum = initialError.x * state[4] + initialError.y * state[5] + initialError.z * state[6];
      const initialAngle = 2 * Math.atan2(
        Math.hypot(initialError.x, initialError.y, initialError.z), Math.max(0, initialError.w)
      );
      if (momentum < 0 && Math.PI * 2 - initialAngle < Math.PI * 1.3) {
        for (let j = 0; j < 4; j++) state[j] = -state[j];
      }
    }
    for (let i = 0; i < count; i++) {
      const t = begin + i * PHYSICS_DT;
      const next = Math.min(end, begin + (i + 1) * PHYSICS_DT);
      integrate(t, next - t, settling);
      times.push(next);
      samples.push(keyOrientation());
    }
  }

  const steps = 240;
  const rotations: THREE.Quaternion[] = [];
  let cursor = 0;
  for (let i = 0; i <= steps; i++) {
    let t = i / steps * duration;
    if (t > settleTime) {
      const v = clamp01((t - settleTime) / settleDuration);
      // Starts at normal speed, preserving the free-flight angular velocity.
      t = settleTime + settleDuration * (v + (SETTLE_EXTENSION - 1) * v * v * v);
    }
    while (cursor < times.length - 2 && times[cursor + 1] < t) cursor++;
    const alpha = clamp01((t - times[cursor]) / (times[cursor + 1] - times[cursor]));
    rotations.push(samples[cursor].clone().slerp(samples[cursor + 1], alpha).normalize());
  }

  // Preserve the integrated final orientation; the spring itself has converged.
  return { duration, rotations, lateral, lift: 0.45 + rand() * 0.35 };
}

function createFlight(start: THREE.Quaternion, returning: boolean, body: BodyInertia): Flight {
  let flight = simulateFlight(start, returning, body);
  for (let attempt = 0; attempt < 8 && !flightConverged(flight); attempt++) {
    flight = simulateFlight(start, returning, body);
  }
  return flight;
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export function createInspectMode(host: InspectHost) {
  const { scene, camera, canvas } = host;

  const pivot = new THREE.Group();
  pivot.visible = false;
  const geo = host.fullGeometry.clone();
  const styleArr = new Float32Array(4);
  const styleAttr = new THREE.InstancedBufferAttribute(styleArr, 4);
  const aoUv = geo.getAttribute("uv1");
  if (aoUv) geo.setAttribute("inspectUv", aoUv);
  geo.setAttribute("aKeyStyle", styleAttr);
  // Keep geometry local coordinates for legends; offset the child so the pivot
  // is exactly at the bounding-box center of the full keycap.
  geo.computeBoundingBox();
  const modelCenter = geo.boundingBox!.getCenter(new THREE.Vector3());
  const keyMesh = new THREE.Mesh(geo, host.inspectMaterial);
  keyMesh.position.copy(modelCenter).negate();
  keyMesh.frustumCulled = false;
  pivot.add(keyMesh);
  scene.add(pivot);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", "Закрыть");
  closeBtn.textContent = "×";
  closeBtn.style.cssText =
    "position:fixed;top:max(14px,env(safe-area-inset-top));right:16px;width:36px;height:36px;border-radius:18px;" +
    "border:1px solid rgba(255,255,255,0.14);background:rgba(255,255,255,0.06);color:rgba(236,234,228,0.7);" +
    "font-size:22px;line-height:32px;padding:0;opacity:0;pointer-events:none;transition:opacity .35s ease;z-index:5;";
  document.body.appendChild(closeBtn);

  type Mode = "wall" | "entering" | "inspect" | "exiting";
  let mode: Mode = "wall";
  let animT = 0;
  let fade = 0; // 0 = wall visible, 1 = wall gone
  let selected: Placement | null = null;

  const slot = new THREE.Vector3();
  const centre = new THREE.Vector3();
  let targetScale = 1;
  let userScale = 1;
  const returnPosition = new THREE.Vector3();
  let returnScale = 1;
  const restPosition = new THREE.Vector3();
  const restScale = new THREE.Vector3(1, 1, 1);
  let restUserScale = 1;

  const qUser = new THREE.Quaternion();
  let inertiaAxis = new THREE.Vector3(1, 0, 0);
  let inertiaSpeed = 0; // rad/s

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const tmpM = new THREE.Matrix4();
  const zeroM = new THREE.Matrix4().makeScale(0, 0, 0);
  const bg = new THREE.Color(0x050506);
  const inspectBg = new THREE.Color(0x0b0c0f);

  // pointer tracking
  const pts = new Map<number, { x: number; y: number }>();
  let downX = 0, downY = 0, downT = 0, moved = false, multi = false;
  let lastX = 0, lastY = 0, lastMoveT = 0;
  let pinchDist = 0;
  let dragging = false;
  let lastRotAxis = new THREE.Vector3(0, 1, 0);
  let lastRotSpeed = 0;

  function pickKey(x: number, y: number): Placement | null {
    // Top-down orthographic camera: screen right = +X, screen down = +Z.
    const v = host.view();
    const wpp = v.h / Math.max(window.innerHeight, 1);
    const wx = v.x + (x - window.innerWidth / 2) * wpp;
    const wz = v.z + (y - window.innerHeight / 2) * wpp;
    let best: Placement | null = null;
    let bestD = Infinity;
    for (const p of host.placements()) {
      const dx = Math.abs(p.x - wx);
      const dz = Math.abs(p.z - wz);
      if (dx <= 0.9075 && dz <= 0.9075) {
        const dd = dx * dx + dz * dz;
        if (dd < bestD) { bestD = dd; best = p; }
      }
    }
    return best;
  }

  function hitsInspected(x: number, y: number) {
    ndc.set((x / window.innerWidth) * 2 - 1, -(y / window.innerHeight) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    return raycaster.intersectObject(keyMesh, false).length > 0;
  }

  function computeTargetScale() {
    const v = host.view();
    const aspect = window.innerWidth / Math.max(window.innerHeight, 1);
    const screenW = v.h * aspect;
    const screenH = v.h;
    const want = Math.min(screenW * 0.66, screenH * 0.5);
    return want / 1.815;
  }

  let flight: Flight | null = null;
  const bodyInertia = computeInertia(geo);
  const identityQ = new THREE.Quaternion();

  function open(p: Placement) {
    selected = p;
    slot.set(p.x, 0, p.z).add(modelCenter);
    const v = host.view();
    centre.set(v.x, 1.2, v.z);
    targetScale = computeTargetScale();
    userScale = 1;
    qUser.identity();
    inertiaSpeed = 0;
    flight = createFlight(identityQ, false, bodyInertia);
    const st = host.keyStyle(p.key);
    styleArr.set(st);
    styleAttr.needsUpdate = true;
    pivot.visible = true;
    mode = "entering";
    animT = 0;
    // hide the wall instance of this key; the full model takes its place
    host.buckets[p.bucket].setMatrixAt(p.index, zeroM);
    host.buckets[p.bucket].instanceMatrix.needsUpdate = true;
    host.requestRender();
  }

  function close() {
    if (mode !== "inspect") return;
    mode = "exiting";
    animT = 0;
    inertiaSpeed = 0;
    returnPosition.copy(pivot.position);
    returnScale = pivot.scale.x;
    flight = createFlight(pivot.quaternion.clone(), true, bodyInertia);
    closeBtn.style.opacity = "0";
    closeBtn.style.pointerEvents = "none";
    host.requestRender();
  }
  closeBtn.addEventListener("click", (e) => { e.stopPropagation(); close(); });

  function applyWallFade() {
    const visible = fade < 0.999;
    for (const b of host.buckets) b.visible = visible;
    host.plate.visible = visible;
    host.wallFade.amount.value = fade;
    host.realtime.value = fade;
    const background = scene.background as THREE.Color;
    background.copy(bg).lerp(inspectBg, fade);
    background.getRGB(fadeColor, THREE.SRGBColorSpace);
    host.wallFade.color.value.set(fadeColor.r, fadeColor.g, fadeColor.b);
  }

  const qTilt = new THREE.Quaternion();
  const qTmp = new THREE.Quaternion();
  const camRight = new THREE.Vector3();
  const camUp = new THREE.Vector3();
  const fadeColor = { r: 0, g: 0, b: 0 };

  const corners: THREE.Vector3[] = [];
  {
    const bb = geo.boundingBox!;
    for (let i = 0; i < 8; i++) {
      corners.push(new THREE.Vector3(
        i & 1 ? bb.max.x : bb.min.x,
        i & 2 ? bb.max.y : bb.min.y,
        i & 4 ? bb.max.z : bb.min.z
      ).sub(modelCenter));
    }
  }
  const corner = new THREE.Vector3();

  function sampleFlight(f: Flight, u: number, out: THREE.Quaternion) {
    const x = clamp(u, 0, 1) * (f.rotations.length - 1);
    const i = Math.min(Math.floor(x), f.rotations.length - 2);
    return out.copy(f.rotations[i]).slerp(f.rotations[i + 1], x - i).normalize();
  }

  // Keep the rotating key inside the viewport without jumping at the start,
  // where a tapped key may already be partly cut off by the screen edge.
  function containFlight(weight: number) {
    if (weight <= 0) return;
    const v = host.view();
    const halfH = v.h * 0.5;
    const halfW = halfH * window.innerWidth / Math.max(window.innerHeight, 1);
    camera.getWorldQuaternion(qTilt);
    camRight.set(1, 0, 0).applyQuaternion(qTilt);
    camUp.set(0, 1, 0).applyQuaternion(qTilt);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const c of corners) {
      corner.copy(c).multiplyScalar(pivot.scale.x).applyQuaternion(pivot.quaternion);
      const x = corner.dot(camRight), y = corner.dot(camUp);
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    const margin = Math.min(halfW, halfH) * 0.035;
    const availX = Math.max(0.01, (halfW - margin) * 2);
    const availY = Math.max(0.01, (halfH - margin) * 2);
    const fit = Math.min(1, availX / Math.max(maxX - minX, 1e-6), availY / Math.max(maxY - minY, 1e-6));
    const scaleFit = 1 + (fit - 1) * weight;
    if (scaleFit < 1) {
      pivot.scale.multiplyScalar(scaleFit);
      minX *= scaleFit; maxX *= scaleFit; minY *= scaleFit; maxY *= scaleFit;
    }
    const cx = (pivot.position.x - v.x) * camRight.x + (pivot.position.z - v.z) * camRight.z;
    const cy = (pivot.position.x - v.x) * camUp.x + (pivot.position.z - v.z) * camUp.z;
    let dx = 0, dy = 0;
    if (cx + minX < -halfW + margin) dx = -halfW + margin - (cx + minX);
    else if (cx + maxX > halfW - margin) dx = halfW - margin - (cx + maxX);
    if (cy + minY < -halfH + margin) dy = -halfH + margin - (cy + minY);
    else if (cy + maxY > halfH - margin) dy = halfH - margin - (cy + maxY);
    pivot.position.addScaledVector(camRight, dx * weight).addScaledVector(camUp, dy * weight);
    // Orthographic camera looks down from +Y; remain well below its near plane.
    pivot.position.y = Math.min(pivot.position.y, camera.position.y - camera.near - 3);
  }

  // progress u: 0 = in slot, 1 = presented
  function pose(u: number) {
    if (flight && mode === "entering") {
      const t = clamp(u, 0, 1);
      const e = easeOut(t);
      const v = host.view();
      const screenW = v.h * window.innerWidth / Math.max(window.innerHeight, 1);
      const arc = Math.sin(Math.PI * t);
      const curve = arc * (1 - t) * 2.2;
      pivot.position.lerpVectors(slot, centre, e);
      pivot.position.x += flight.lateral.x * Math.min(screenW, v.h) * curve;
      pivot.position.z -= flight.lateral.y * Math.min(screenW, v.h) * curve;
      pivot.position.y += arc * arc * flight.lift;
      pivot.scale.setScalar(1 + (targetScale * userScale - 1) * e);
      sampleFlight(flight, t, pivot.quaternion);
      containFlight(smooth(t / 0.22) * (1 - smooth((t - 0.85) / 0.15)));
      return;
    }
    if (flight && mode === "exiting") {
      const t = clamp(1 - u, 0, 1);
      const e = easeInOut(t);
      const v = host.view();
      const screenW = v.h * window.innerWidth / Math.max(window.innerHeight, 1);
      const arc = Math.sin(Math.PI * t);
      pivot.position.lerpVectors(returnPosition, slot, e);
      pivot.position.x += flight.lateral.x * Math.min(screenW, v.h) * arc * arc;
      pivot.position.z -= flight.lateral.y * Math.min(screenW, v.h) * arc * arc;
      pivot.position.y += arc * arc * flight.lift * 0.7;
      pivot.scale.setScalar(returnScale + (1 - returnScale) * e);
      sampleFlight(flight, t, pivot.quaternion);
      containFlight(smooth(t / 0.15) * (1 - smooth((t - 0.78) / 0.22)));
      return;
    }
    if (mode === "inspect") {
      pivot.position.copy(restPosition);
      pivot.scale.copy(restScale).multiplyScalar(userScale / restUserScale);
      pivot.quaternion.copy(qUser);
      return;
    }
    pivot.position.copy(u < 0.5 ? slot : centre);
    pivot.scale.setScalar(u < 0.5 ? 1 : targetScale * userScale);
    pivot.quaternion.copy(qUser);
  }

  function update(dt: number) {
    if (mode === "wall") return;
    if (mode === "entering") {
      animT += dt;
      const u = clamp(animT / (flight?.duration ?? ENTER_S), 0, 1);
      fade = clamp(animT / FADE_S, 0, 1);
      fade = fade * fade * (3 - 2 * fade);
      pose(u);
      if (u >= 1) {
        // Transfer the actual final animated transform to the orbit controls.
        qUser.copy(pivot.quaternion);
        restPosition.copy(pivot.position);
        restScale.copy(pivot.scale);
        restUserScale = userScale;
        inertiaSpeed = 0;
        lastRotSpeed = 0;
        mode = "inspect";
        fade = 1;
        closeBtn.style.opacity = "1";
        closeBtn.style.pointerEvents = "auto";
      }
    } else if (mode === "exiting") {
      animT += dt;
      const exitDuration = flight?.duration ?? EXIT_S;
      const u = clamp(animT / exitDuration, 0, 1);
      // lighting and wall return during the second half, when the key faces up again
      const f = clamp((animT - (exitDuration - FADE_S - 0.15)) / FADE_S, 0, 1);
      fade = 1 - f * f * (3 - 2 * f);
      pose(1 - u);
      if (u >= 1) {
        mode = "wall";
        fade = 0;
        pivot.visible = false;
        if (selected) {
          tmpM.makeTranslation(selected.x, 0, selected.z);
          host.buckets[selected.bucket].setMatrixAt(selected.index, tmpM);
          host.buckets[selected.bucket].instanceMatrix.needsUpdate = true;
        }
        selected = null;
      }
    } else if (mode === "inspect") {
      if (!dragging && inertiaSpeed > 0.01) {
        qTmp.setFromAxisAngle(inertiaAxis, inertiaSpeed * dt);
        qUser.premultiply(qTmp);
        inertiaSpeed *= Math.exp(-dt * 2.6);
      } else if (!dragging) inertiaSpeed = 0;
      pose(1);
    }
    applyWallFade();
  }

  function busy() {
    if (mode === "wall") return false;
    if (mode === "inspect") return dragging || pts.size > 0 || inertiaSpeed > 0.01;
    return true;
  }

  // Returns true if the event was consumed by inspect mode.
  function onDown(e: PointerEvent) {
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (mode === "wall") {
      if (pts.size === 1) {
        downX = e.clientX; downY = e.clientY; downT = performance.now(); moved = false; multi = false;
      } else multi = true;
      return false;
    }
    if (mode !== "inspect") return true;
    if (pts.size === 1) {
      dragging = true;
      inertiaSpeed = 0;
      lastX = e.clientX; lastY = e.clientY; lastMoveT = performance.now();
      downX = e.clientX; downY = e.clientY; downT = performance.now(); moved = false; multi = false;
      lastRotSpeed = 0;
    } else if (pts.size === 2) {
      multi = true;
      const a = Array.from(pts.values());
      pinchDist = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y);
    }
    host.requestRender();
    return true;
  }

  function onMove(e: PointerEvent) {
    if (!pts.has(e.pointerId)) return false;
    if (mode === "wall") {
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > TAP_PX) moved = true;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      return false;
    }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (mode !== "inspect") return true;
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > TAP_PX) moved = true;
    if (pts.size === 2) {
      const a = Array.from(pts.values());
      const d = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y);
      if (pinchDist > 8 && d > 8) userScale = clamp(userScale * (d / pinchDist), 0.7, 1.6);
      pinchDist = d;
    } else if (pts.size === 1 && dragging) {
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      camera.getWorldQuaternion(qTilt);
      camRight.set(1, 0, 0).applyQuaternion(qTilt);
      camUp.set(0, 1, 0).applyQuaternion(qTilt);
      const sensitivity = Math.PI / Math.max(180, Math.min(window.innerWidth, window.innerHeight) * 0.85);
      const distance = Math.hypot(dx, dy);
      const now = performance.now();
      const dtm = Math.max(now - lastMoveT, 1) / 1000;
      if (distance > 0) {
        // Horizontal drag -> camera up; vertical drag -> camera right.
        // Premultiplication applies both in fixed world/camera space.
        lastRotAxis.copy(camUp).multiplyScalar(dx).addScaledVector(camRight, dy).normalize();
        qTmp.setFromAxisAngle(lastRotAxis, distance * sensitivity);
        qUser.premultiply(qTmp).normalize();
        lastRotSpeed = distance * sensitivity / dtm;
      }
      lastMoveT = now;
      lastX = e.clientX; lastY = e.clientY;
    }
    host.requestRender();
    return true;
  }

  function onUp(e: PointerEvent) {
    const had = pts.has(e.pointerId);
    pts.delete(e.pointerId);
    if (!had) return mode !== "wall";
    const isTap = !moved && !multi && performance.now() - downT < TAP_MS;
    if (mode === "wall") {
      if (pts.size === 0 && isTap) {
        const p = pickKey(e.clientX, e.clientY);
        if (p) { open(p); return true; }
      }
      return false;
    }
    if (pts.size < 2) pinchDist = 0;
    if (pts.size === 0) {
      dragging = false;
      if (performance.now() - lastMoveT < 80 && lastRotSpeed > 0.2) {
        inertiaAxis.copy(lastRotAxis);
        inertiaSpeed = Math.min(lastRotSpeed, 14);
      }
      if (mode === "inspect" && isTap && !hitsInspected(e.clientX, e.clientY)) close();
    } else if (pts.size === 1) {
      const a = Array.from(pts.values())[0];
      lastX = a.x; lastY = a.y;
      lastRotSpeed = 0;
      lastMoveT = performance.now();
    }
    host.requestRender();
    return true;
  }

  function hideSelected() {
    if (!selected || mode === "wall") return;
    host.buckets[selected.bucket].setMatrixAt(selected.index, zeroM);
    host.buckets[selected.bucket].instanceMatrix.needsUpdate = true;
  }


  return {
    hideSelected,
    onDown,
    onMove,
    onUp,
    update,
    busy,
    active: () => mode !== "wall",
    mode: () => mode,
  };
}
