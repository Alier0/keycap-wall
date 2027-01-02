import * as THREE from "three";
import type { WallFade } from "./materials";

// Inspect mode for the preview wall: tap a keycap, it rises toward the centre
// with a gentle tilt while the rest of the wall fades out and lighting crossfades.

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

const ENTER_S = 0.5;
const EXIT_S = 0.5;
const TAP_PX = 10;
const TAP_MS = 450;

// Ease in and out: velocity is proportional to t²(1 - t)³, peaking early
// enough to leave a long, gentle settling tail.
const easeFlight = (t: number) => {
  const x = clamp01(t);
  return x * x * x * (20 + x * (-45 + x * (36 - 10 * x)));
};

const TILT_PEAK = 0.36;
const TILT_DAMPING = 5;

// Endpoint correction makes the critically damped tail land exactly at zero
// with zero velocity and acceleration at the end of the fixed duration.
const tiltSpring = (s: number) => (1 + TILT_DAMPING * s) * Math.exp(-TILT_DAMPING * s);
const springEnd = tiltSpring(1);
const springEndVelocity = -(TILT_DAMPING ** 2) * Math.exp(-TILT_DAMPING);
const springEndAcceleration = -(TILT_DAMPING ** 2) * Math.exp(-TILT_DAMPING) * (1 - TILT_DAMPING);
const springCorrection = [
  10 * springEnd - 4 * springEndVelocity + 0.5 * springEndAcceleration,
  -15 * springEnd + 7 * springEndVelocity - springEndAcceleration,
  6 * springEnd - 3 * springEndVelocity + 0.5 * springEndAcceleration
];
const peakAcceleration = -(TILT_DAMPING ** 2) * (TILT_PEAK / (1 - TILT_PEAK)) ** 2;
const tiltRise = [
  10 + 0.5 * peakAcceleration,
  -15 - peakAcceleration,
  6 + 0.5 * peakAcceleration
];

function flightTilt(t: number) {
  if (t <= 0 || t >= 1) return 0;
  if (t <= TILT_PEAK) {
    const x = t / TILT_PEAK;
    return x ** 3 * (tiltRise[0] + x * (tiltRise[1] + x * tiltRise[2]));
  }
  const s = (t - TILT_PEAK) / (1 - TILT_PEAK);
  return tiltSpring(s) - s ** 3 * (springCorrection[0] + s * (springCorrection[1] + s * springCorrection[2]));
}
// Approach the viewer with remaining momentum, pass the resting distance
// once, and return smoothly without a second overshoot.
const APPROACH_OVERSHOOT = 0.04;
const APPROACH_CROSSING_SPEED = 0.42857143;
const APPROACH_PEAK_S = 0.14;
const APPROACH_SETTLE_S = 1.05;

const easeApproach = (t: number) => {
  const x = clamp01(t);
  return x * x * x * (9.14285714 + x * (-13.50000000 + x * 5.35714286));
};

function settlingCurve(time: number) {
  const s = time - ENTER_S;
  if (s <= 0 || s >= APPROACH_SETTLE_S) return 0;
  if (s < APPROACH_PEAK_S) {
    const u = s / APPROACH_PEAK_S;
    return APPROACH_OVERSHOOT * (1.5 * u - 0.5 * u * u * u);
  }
  const u = (s - APPROACH_PEAK_S) / (APPROACH_SETTLE_S - APPROACH_PEAK_S);
  return APPROACH_OVERSHOOT * (1 - u * u * u * (u * (u * 6 - 15) + 10));
}

const smooth = (t: number) => {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
};
function clamp01(t: number) { return Math.max(0, Math.min(1, t)); }

interface Flight {
  duration: number;
  start: THREE.Quaternion;
  axis: THREE.Vector3;
  tilt: number;
  yaw: number;
}

const YAW_AXIS = new THREE.Vector3(0, 1, 0);

function createFlight(start: THREE.Quaternion, returning: boolean): Flight {
  // A random diagonal axis in the screen plane, within 15 degrees of a diagonal.
  const quadrant = Math.floor(Math.random() * 4);
  const direction = THREE.MathUtils.degToRad(45 + quadrant * 90 + (Math.random() * 2 - 1) * 15);
  const degrees = returning ? 12 + Math.random() * 8 : 15 + Math.random() * 10;
  return {
    duration: returning ? EXIT_S : ENTER_S,
    start: start.clone(),
    axis: new THREE.Vector3(Math.cos(direction), 0, Math.sin(direction)),
    tilt: THREE.MathUtils.degToRad(degrees),
    yaw: THREE.MathUtils.degToRad((Math.random() < 0.5 ? -1 : 1) * (1.5 + Math.random() * 1.5))
  };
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
  // Render the lifted key after the wall. Clearing only depth prevents the
  // fading neighbors from cutting into its silhouette, while retaining the
  // key's own depth testing and self-occlusion.
  keyMesh.renderOrder = 1000;
  keyMesh.onBeforeRender = (renderer) => {
    renderer.clearDepth();
  };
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
  const inspectBg = new THREE.Color(0x000000);
  const vignette = document.querySelector<HTMLElement>(".vignette");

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

  // Additive floating layer on top of the lift result and the user's orbit.
  let idleTime = 0;
  let idleAmount = 0;
  let idleVelocity = 0;
  let idleAcceleration = 0;
  let idleTarget = 1;
  let idleFadeTime = 0;
  let idleFadeDuration = 1;
  let idleCoefficients = [0, 0, 0, 0, 0, 0];
  let idleSuppressed = false;
  let idleWait = 0;
  let idlePhases = [0, 0, 0, 0, 0];
  let idleBobPhase = 0;
  const idleBias = new THREE.Vector3();
  let idleBobBias = 0;
  const idleRotation = new THREE.Quaternion();
  const idleCamera = new THREE.Quaternion();
  const idleAxis = new THREE.Vector3();
  const idleUp = new THREE.Vector3();
  let idleBob = 0;
  let settlingActive = false;
  let settlingDepth = 0;
  const idleOffset = new THREE.Vector3();

  function setIdleTarget(target: number, duration: number) {
    idleTarget = target;
    idleFadeTime = 0;
    idleFadeDuration = duration;
    // Quintic Hermite transition preserves both velocity and acceleration
    // when a gesture interrupts an ongoing fade.
    const c0 = idleAmount;
    const c1 = idleVelocity * duration;
    const c2 = 0.5 * idleAcceleration * duration * duration;
    const r0 = target - c0 - c1 - c2;
    const r1 = -c1 - 2 * c2;
    const r2 = -2 * c2;
    idleCoefficients = [
      c0, c1, c2,
      10 * r0 - 4 * r1 + 0.5 * r2,
      -15 * r0 + 7 * r1 - r2,
      6 * r0 - 3 * r1 + 0.5 * r2
    ];
  }

  function resetIdle() {
    idleTime = 0;
    idleAmount = 0;
    idleVelocity = 0;
    idleAcceleration = 0;
    idleSuppressed = false;
    idleWait = 0;
    idlePhases = Array.from({ length: 5 }, () => Math.random() * Math.PI * 2);
    idleBobPhase = idlePhases[3];
    idleBias.set(0, 0, 0);
    idleBobBias = 0;
    settlingActive = false;
    settlingDepth = 0;
    idleOffset.set(0, 0, 0);
    idleRotation.identity();
    idleBob = 0;
    setIdleTarget(1, 1.2);
  }

  function suppressIdle() {
    if (!idleSuppressed) setIdleTarget(0, 0.3);
    idleSuppressed = true;
    idleWait = 0;
  }

  function idleNoise(t: number, seed: number) {
    const i = Math.floor(t);
    const f = t - i;
    const value = (n: number) => {
      const x = Math.sin(n * 127.1 + seed * 311.7) * 43758.5453;
      return (x - Math.floor(x)) * 2 - 1;
    };
    const e = f * f * f * (f * (f * 6 - 15) + 10);
    return value(i) + (value(i + 1) - value(i)) * e;
  }

  function updateIdle(dt: number) {
    const interaction = dragging || pts.size > 0 || inertiaSpeed > 0.01;
    if (idleSuppressed) {
      if (interaction) idleWait = 0;
      else idleWait += dt;
      if (idleWait >= 1 && idleFadeTime >= idleFadeDuration) {
        // After user interaction, resume only the calm floating motion.
        settlingActive = false;
        idleSuppressed = false;
        idleWait = 0;
        setIdleTarget(1, 1);
      }
    }

    if (idleFadeTime < idleFadeDuration) {
      idleFadeTime = Math.min(idleFadeDuration, idleFadeTime + dt);
      if (idleFadeTime >= idleFadeDuration) {
        idleAmount = idleTarget;
        idleVelocity = 0;
        idleAcceleration = 0;
      } else {
        const t = idleFadeTime / idleFadeDuration;
        const [c0, c1, c2, c3, c4, c5] = idleCoefficients;
        idleAmount = c0 + t * (c1 + t * (c2 + t * (c3 + t * (c4 + t * c5))));
        idleVelocity = (c1 + t * (2 * c2 + t * (3 * c3 + t * (4 * c4 + t * 5 * c5)))) / idleFadeDuration;
        idleAcceleration = (2 * c2 + t * (6 * c3 + t * (12 * c4 + t * 20 * c5))) / (idleFadeDuration * idleFadeDuration);
      }
    }

    idleTime += dt;
    renderIdle();
  }

  const rawIdleRotation = new THREE.Vector3();

  function rawIdle(time: number, out: THREE.Vector3) {
    const wave = (period: number, phase: number) => Math.sin(Math.PI * 2 * time / period + phase);
    const degrees = Math.PI / 180;
    // Irrational period ratios and smooth noise prevent a visible repeating cycle.
    const tiltX = 2.35 * wave(5.17, idlePhases[0])
      + 0.65 * wave(5.17 * Math.sqrt(2), idlePhases[1])
      + 0.5 * idleNoise(time / 2.73, idlePhases[2] + 1);
    const tiltY = 1.95 * wave(5.17 * Math.sqrt(3) / 1.4, idlePhases[2])
      + 0.6 * wave(5.17 * Math.sqrt(5), idlePhases[3])
      + 0.5 * idleNoise(time / 3.19, idlePhases[4] + 7);
    out.set(tiltX * degrees, 0, -tiltY * degrees);
    const bobWave = 0.85 * Math.sin(Math.PI * 2 * time / 3.6 + idleBobPhase)
      + 0.15 * idleNoise(time / 2.31, idlePhases[3] + 3);
    // 0.48 mm at key scale; one world unit = 10 mm. Screen vertical is camera up.
    return 0.048 * bobWave;
  }

  function renderIdle() {
    camera.getWorldQuaternion(idleCamera);
    idleUp.set(0, 1, 0).applyQuaternion(idleCamera);
    const bob = rawIdle(idleTime, rawIdleRotation);
    idleAxis.copy(rawIdleRotation).sub(idleBias).applyQuaternion(idleCamera);
    const regularBob = bob - idleBobBias;
    settlingDepth = settlingActive ? settlingCurve(idleTime) * idleAmount : 0;
    idleAxis.multiplyScalar(idleAmount);
    const angle = idleAxis.length();
    if (angle > 1e-10) idleRotation.setFromAxisAngle(idleAxis.divideScalar(angle), angle);
    else idleRotation.identity();
    idleBob = regularBob * idleAmount;
    idleOffset.copy(idleUp).multiplyScalar(idleBob);
  }

  // Align the idle motion at the handoff with the incoming lift, avoiding
  // cancellation between the two layers.
  function prepareEntryIdle(f: Flight) {
    const end = f.duration;
    camera.getWorldQuaternion(idleCamera);
    idleUp.set(0, 1, 0).applyQuaternion(idleCamera);
    const travel = new THREE.Vector3().subVectors(centre, slot);
    const bobSign = travel.dot(idleUp) >= 0 ? 1 : -1;
    const returningTilt = f.axis.clone().negate().applyQuaternion(idleCamera.clone().invert());
    const xSign = returningTilt.x >= 0 ? 1 : -1;
    const ySign = -returningTilt.z >= 0 ? 1 : -1;
    const phase = (period: number, sign: number) =>
      (sign >= 0 ? 0 : Math.PI) - Math.PI * 2 * end / period;
    idlePhases = [
      phase(5.17, xSign),
      phase(5.17 * Math.sqrt(2), xSign),
      phase(5.17 * Math.sqrt(3) / 1.4, ySign),
      phase(5.17 * Math.sqrt(5), ySign),
      Math.random() * Math.PI * 2
    ];
    idleBobPhase = phase(3.6, bobSign);
    // Start the overlapping layer close to the middle of its floating range.
    const bob = rawIdle(end, rawIdleRotation);
    idleBias.copy(rawIdleRotation).multiplyScalar(0.5);
    idleBobBias = bob * 0.5;
    settlingActive = true;
  }

  function entryIdle(time: number) {
    const duration = flight?.duration ?? ENTER_S;
    const x = clamp01((time / duration - 0.5) / 0.5);
    idleTime = time;
    idleAmount = x * x * x * (x * (x * 6 - 15) + 10);
    idleVelocity = 30 * x * x * (1 - x) * (1 - x) / (0.5 * duration);
    idleAcceleration = 0;
    if (x >= 1) {
      idleAmount = 1;
      idleVelocity = 0;
    }
    renderIdle();
  }

  let returnScaleVelocity = 0;

  function applyDepthSettle(ratio: number) {
    if (settlingDepth === 0) return;
    pivot.position.y += (centre.y - slot.y) * settlingDepth;
    pivot.scale.multiplyScalar(1 + (targetScale * userScale - 1) * settlingDepth * ratio / pivot.scale.x);
  }

  let flight: Flight | null = null;
  const identityQ = new THREE.Quaternion();
  const returnLinearVelocity = new THREE.Vector3();
  const returnAngularVelocity = new THREE.Vector3();
  const entryBasePosition = new THREE.Vector3();
  const entryBaseScale = new THREE.Vector3();
  const returnCorrection = new THREE.Quaternion();

  function captureReturnVelocity() {
    returnLinearVelocity.set(0, 0, 0);
    returnAngularVelocity.set(0, 0, 0);
    returnScaleVelocity = 0;
    if (idleAmount > 0) {
      const savedTime = idleTime;
      const savedRotation = idleRotation.clone();
      const savedBob = idleBob;
      const eps = 0.0005;
      // Amplitude is constant during settled idle; include its instantaneous
      // derivative when the user closes while the idle is still fading.
      const amountRate = idleVelocity;
      const savedAmount = idleAmount;
      idleTime = savedTime - eps;
      idleAmount = savedAmount - amountRate * eps;
      renderIdle();
      const beforeQ = idleRotation.clone();
      const beforeOffset = idleOffset.clone();
      const beforeDepth = settlingDepth;
      idleTime = savedTime + eps;
      idleAmount = savedAmount + amountRate * eps;
      renderIdle();
      const afterQ = idleRotation.clone();
      const afterOffset = idleOffset.clone().sub(beforeOffset);
      const depthVelocity = (settlingDepth - beforeDepth) / (2 * eps);
      const ratio = userScale / restUserScale;
      returnLinearVelocity.copy(afterOffset).multiplyScalar(restScale.x * ratio / (2 * eps));
      returnLinearVelocity.y += (centre.y - slot.y) * depthVelocity;
      returnScaleVelocity = (targetScale * userScale - 1) * depthVelocity * ratio;

      const delta = afterQ.multiply(beforeQ.invert()).normalize();
      if (delta.w < 0) delta.set(-delta.x, -delta.y, -delta.z, -delta.w);
      const sinHalf = Math.hypot(delta.x, delta.y, delta.z);
      if (sinHalf > 1e-12) {
        const angle = 2 * Math.atan2(sinHalf, delta.w);
        returnAngularVelocity.set(delta.x, delta.y, delta.z).multiplyScalar(angle / sinHalf / (2 * eps));
      }
      idleTime = savedTime;
      idleAmount = savedAmount;
      idleRotation.copy(savedRotation);
      idleBob = savedBob;
      renderIdle();
    }
    if (!dragging && inertiaSpeed > 0.01) {
      returnAngularVelocity.addScaledVector(inertiaAxis, inertiaSpeed);
    }
  }

  // Adds the initial velocity of the return while ending at rest in the slot.
  function initialVelocityWeight(t: number) {
    return t * (1 - t) ** 3 * (1 + 3 * t);
  }

  function open(p: Placement) {
    selected = p;
    slot.set(p.x, 0, p.z).add(modelCenter);
    const v = host.view();
    centre.set(v.x, 1.2, v.z);
    targetScale = computeTargetScale();
    userScale = 1;
    qUser.identity();
    inertiaSpeed = 0;
    resetIdle();
    flight = createFlight(identityQ, false);
    prepareEntryIdle(flight);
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
    captureReturnVelocity();
    mode = "exiting";
    animT = 0;
    inertiaSpeed = 0;
    // Bake the entire displayed pose, including floating, into the return start.
    returnPosition.copy(pivot.position);
    returnScale = pivot.scale.x;
    flight = createFlight(pivot.quaternion.clone(), true);
    resetIdle();
    closeBtn.style.opacity = "0";
    closeBtn.style.pointerEvents = "none";
    host.requestRender();
  }
  closeBtn.addEventListener("click", (e) => { e.stopPropagation(); close(); });

  function applyWallFade() {
    const visible = fade < 1;
    for (const b of host.buckets) b.visible = visible;
    host.plate.visible = visible;
    host.wallFade.amount.value = fade;
    host.realtime.value = fade;
    const background = scene.background as THREE.Color;
    // Scene color backgrounds are written directly, without tone mapping.
    background.copy(bg).lerp(inspectBg, fade);
    if (vignette) vignette.style.opacity = fade > 0 ? String(1 - fade) : "";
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

  const liftTilt = new THREE.Quaternion();
  const liftYaw = new THREE.Quaternion();
  const liftSide = new THREE.Quaternion();
  const liftSideAxis = new THREE.Vector3();

  function sampleFlight(f: Flight, u: number, out: THREE.Quaternion) {
    const t = clamp(u, 0, 1);
    if (t >= 1) return out.identity();
    if (t <= 0) return out.copy(f.start);

    // Tilt gently to one diagonal, then settle back like a critically damped
    // spring, with zero angular velocity at both ends.
    const bump = flightTilt(t);
    liftTilt.setFromAxisAngle(f.axis, f.tilt * bump);
    liftYaw.setFromAxisAngle(YAW_AXIS, f.yaw * bump * Math.cos(Math.PI * t));
    // Curve the tilt path through the reversal point so rotation keeps moving.
    const w = t / (t + (TILT_PEAK / (1 - TILT_PEAK)) * (1 - t));
    const side = mode === "entering" ? f.tilt * 0.4 * Math.sin(2 * Math.PI * w) * Math.sin(Math.PI * t) ** 2 : 0;
    liftSideAxis.set(-f.axis.z, 0, f.axis.x);
    liftSide.setFromAxisAngle(liftSideAxis, side * Math.sign(f.yaw));
    out.copy(f.start).slerp(identityQ, easeFlight(t))
      .premultiply(liftTilt).premultiply(liftSide).premultiply(liftYaw).normalize();
    if (mode === "exiting") {
      const speed = returnAngularVelocity.length();
      if (speed > 1e-10) {
        returnCorrection.setFromAxisAngle(
          idleAxis.copy(returnAngularVelocity).divideScalar(speed),
          speed * f.duration * initialVelocityWeight(t)
        );
        out.premultiply(returnCorrection).normalize();
      }
    }
    return out;
  }

  // Keep the rotating key inside the viewport without jumping at the start,
  // where a tapped key may already be partly cut off by the screen edge.
  function containFlight(weight: number, release: number = 0) {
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
    let left = -halfW + margin, right = halfW - margin;
    let bottom = -halfH + margin, top = halfH - margin;
    if (release > 0) {
      // Gradually allow the boundary to include the destination slot, which
      // may itself be partly cut off by the screen edge.
      const sx = (slot.x - v.x) * camRight.x + (slot.z - v.z) * camRight.z;
      const sy = (slot.x - v.x) * camUp.x + (slot.z - v.z) * camUp.z;
      let slotLeft = Infinity, slotRight = -Infinity;
      let slotBottom = Infinity, slotTop = -Infinity;
      for (const c of corners) {
        const x = sx + c.dot(camRight), y = sy + c.dot(camUp);
        slotLeft = Math.min(slotLeft, x); slotRight = Math.max(slotRight, x);
        slotBottom = Math.min(slotBottom, y); slotTop = Math.max(slotTop, y);
      }
      left += (Math.min(left, slotLeft) - left) * release;
      right += (Math.max(right, slotRight) - right) * release;
      bottom += (Math.min(bottom, slotBottom) - bottom) * release;
      top += (Math.max(top, slotTop) - top) * release;
    }
    let dx = 0, dy = 0;
    if (cx + minX < left) dx = left - (cx + minX);
    else if (cx + maxX > right) dx = right - (cx + maxX);
    if (cy + minY < bottom) dy = bottom - (cy + minY);
    else if (cy + maxY > top) dy = top - (cy + maxY);
    pivot.position.addScaledVector(camRight, dx * weight).addScaledVector(camUp, dy * weight);
    // Orthographic camera looks down from +Y; remain well below its near plane.
    pivot.position.y = Math.min(pivot.position.y, camera.position.y - camera.near - 3);
  }

  // progress u: 0 = in slot, 1 = presented
  function pose(u: number) {
    if (flight && mode === "entering") {
      const t = clamp(u, 0, 1);
      const e = easeFlight(t);
      const approach = easeApproach(t);
      pivot.position.lerpVectors(slot, centre, e);
      pivot.position.y = slot.y + (centre.y - slot.y) * approach;
      pivot.scale.setScalar(1 + (targetScale * userScale - 1) * approach);
      sampleFlight(flight, t, pivot.quaternion);
      containFlight(smooth(t / 0.22) * (1 - smooth((t - 0.85) / 0.15)));
      entryBasePosition.copy(pivot.position);
      entryBaseScale.copy(pivot.scale);
      if (idleAmount > 0) {
        pivot.position.addScaledVector(idleOffset, pivot.scale.x);
        pivot.quaternion.premultiply(idleRotation).normalize();
      }
      return;
    }
    if (flight && mode === "exiting") {
      const t = clamp(1 - u, 0, 1);
      const e = easeFlight(t);
      pivot.position.lerpVectors(returnPosition, slot, e);
      const initialSpeed = returnLinearVelocity.length();
      if (initialSpeed > 1e-10) {
        const opposing = (slot.x - returnPosition.x) * returnLinearVelocity.x
          + (slot.y - returnPosition.y) * returnLinearVelocity.y
          + (slot.z - returnPosition.z) * returnLinearVelocity.z;
        if (opposing < 0) {
          // Let the floating motion carry on briefly before the return
          // reverses its direction, avoiding a sudden loss of speed.
          const delayed = t ** 4 * (35 + t * (-84 + t * (70 + t * -20)));
          pivot.position.addScaledVector(returnLinearVelocity, (delayed - e) * opposing / (initialSpeed * initialSpeed));
        }
      }
      pivot.position.addScaledVector(returnLinearVelocity, flight.duration * initialVelocityWeight(t));
      pivot.scale.setScalar(returnScale + (1 - returnScale) * e
        + returnScaleVelocity * flight.duration * initialVelocityWeight(t));
      sampleFlight(flight, t, pivot.quaternion);
      containFlight(smooth(t / 0.15), e);
      return;
    }
    if (mode === "inspect") {
      pivot.position.copy(restPosition);
      pivot.scale.copy(restScale).multiplyScalar(userScale / restUserScale);
      pivot.quaternion.copy(qUser);
      if (idleAmount > 0) {
        pivot.position.addScaledVector(idleOffset, pivot.scale.x);
        pivot.quaternion.premultiply(idleRotation).normalize();
      }
      applyDepthSettle(userScale / restUserScale);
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
      const duration = flight?.duration ?? ENTER_S;
      const u = animT >= duration - 1e-8 ? 1 : clamp(animT / duration, 0, 1);
      fade = smooth(u);
      entryIdle(Math.min(animT, duration));
      pose(u);
      if (u >= 1) {
        // Keep the idle layer running; only the base pose passes to orbit controls.
        qUser.identity();
        restPosition.copy(entryBasePosition);
        restScale.copy(entryBaseScale);
        restUserScale = userScale;
        inertiaSpeed = 0;
        lastRotSpeed = 0;
        idleTarget = 1;
        idleFadeTime = idleFadeDuration;
        idleAmount = 1;
        idleVelocity = 0;
        idleAcceleration = 0;
        mode = "inspect";
        const remainder = animT - duration;
        if (remainder > 1e-8) {
          updateIdle(remainder);
          pose(1);
        }
        fade = 1;
        closeBtn.style.opacity = "1";
        closeBtn.style.pointerEvents = "auto";
      }
    } else if (mode === "exiting") {
      animT += dt;
      const exitDuration = flight?.duration ?? EXIT_S;
      const u = animT >= exitDuration - 1e-8 ? 1 : clamp(animT / exitDuration, 0, 1);
      // Fade and lighting return together with the key.
      fade = 1 - smooth(u);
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
      updateIdle(dt);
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
      idleWait = 0;
      dragging = true;
      inertiaSpeed = 0;
      lastX = e.clientX; lastY = e.clientY; lastMoveT = performance.now();
      downX = e.clientX; downY = e.clientY; downT = performance.now(); moved = false; multi = false;
      lastRotSpeed = 0;
    } else if (pts.size === 2) {
      multi = true;
      suppressIdle();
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
      suppressIdle();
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
        suppressIdle();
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
      if (inertiaSpeed > 0.01) suppressIdle();
      idleWait = 0;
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
