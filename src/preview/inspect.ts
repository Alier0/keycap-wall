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

const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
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
  const idleRotation = new THREE.Quaternion();
  const idleCamera = new THREE.Quaternion();
  const idleAxis = new THREE.Vector3();
  const idleUp = new THREE.Vector3();
  let idleBob = 0;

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
    const wave = (period: number, phase: number) => Math.sin(Math.PI * 2 * idleTime / period + phase);
    const degrees = Math.PI / 180;
    camera.getWorldQuaternion(idleCamera);
    idleUp.set(0, 1, 0).applyQuaternion(idleCamera);

    // Irrational period ratios and smooth noise prevent a visible repeating cycle.
    const tiltX = 2.35 * wave(5.17, idlePhases[0])
      + 0.65 * wave(5.17 * Math.sqrt(2), idlePhases[1])
      + 0.5 * idleNoise(idleTime / 2.73, idlePhases[2] + 1);
    const tiltY = 1.95 * wave(5.17 * Math.sqrt(3) / 1.4, idlePhases[2])
      + 0.6 * wave(5.17 * Math.sqrt(5), idlePhases[3])
      + 0.5 * idleNoise(idleTime / 3.19, idlePhases[4] + 7);
    idleAxis.set(tiltX * degrees, 0, -tiltY * degrees).applyQuaternion(idleCamera).multiplyScalar(idleAmount);
    const angle = idleAxis.length();
    if (angle > 1e-10) idleRotation.setFromAxisAngle(idleAxis.divideScalar(angle), angle);
    else idleRotation.identity();

    const bobWave = 0.85 * Math.sin(Math.PI * 2 * idleTime / 3.6 + idlePhases[3])
      + 0.15 * idleNoise(idleTime / 2.31, idlePhases[3] + 3);
    // 0.48 mm at key scale; one world unit = 10 mm. Screen vertical is camera up.
    idleBob = 0.048 * bobWave * idleAmount;
  }

  let flight: Flight | null = null;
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
    resetIdle();
    flight = createFlight(identityQ, false);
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

  function sampleFlight(f: Flight, u: number, out: THREE.Quaternion) {
    const t = clamp(u, 0, 1);
    if (t >= 1) return out.identity();
    if (t <= 0) return out.copy(f.start);

    // Tilt gently to one diagonal and return to level, with zero angular
    // velocity at both ends.
    const bump = Math.sin(Math.PI * t) ** 2;
    liftTilt.setFromAxisAngle(f.axis, f.tilt * bump);
    liftYaw.setFromAxisAngle(YAW_AXIS, f.yaw * bump * Math.cos(Math.PI * t));
    return out.copy(f.start).slerp(identityQ, smooth(t))
      .premultiply(liftTilt).premultiply(liftYaw).normalize();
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
      pivot.position.lerpVectors(slot, centre, e);
      pivot.scale.setScalar(1 + (targetScale * userScale - 1) * e);
      sampleFlight(flight, t, pivot.quaternion);
      containFlight(smooth(t / 0.22) * (1 - smooth((t - 0.85) / 0.15)));
      return;
    }
    if (flight && mode === "exiting") {
      const t = clamp(1 - u, 0, 1);
      const e = easeOut(t);
      pivot.position.lerpVectors(returnPosition, slot, e);
      pivot.scale.setScalar(returnScale + (1 - returnScale) * e);
      sampleFlight(flight, t, pivot.quaternion);
      containFlight(smooth(t / 0.15) * (1 - smooth((t - 0.78) / 0.22)));
      return;
    }
    if (mode === "inspect") {
      pivot.position.copy(restPosition);
      pivot.scale.copy(restScale).multiplyScalar(userScale / restUserScale);
      pivot.quaternion.copy(qUser);
      if (idleAmount > 0) {
        pivot.position.addScaledVector(idleUp, idleBob * pivot.scale.x);
        pivot.quaternion.premultiply(idleRotation).normalize();
      }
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
      fade = smooth(u);
      pose(u);
      if (u >= 1) {
        // Transfer the actual final animated transform to the orbit controls.
        qUser.copy(pivot.quaternion);
        restPosition.copy(pivot.position);
        restScale.copy(pivot.scale);
        restUserScale = userScale;
        inertiaSpeed = 0;
        lastRotSpeed = 0;
        resetIdle();
        mode = "inspect";
        fade = 1;
        closeBtn.style.opacity = "1";
        closeBtn.style.pointerEvents = "auto";
      }
    } else if (mode === "exiting") {
      animT += dt;
      const exitDuration = flight?.duration ?? EXIT_S;
      const u = clamp(animT / exitDuration, 0, 1);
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
