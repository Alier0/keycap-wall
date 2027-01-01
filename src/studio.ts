import * as THREE from "three";

// Builds a soft product-photography studio environment map with broad overhead softboxes
// for even, diffuse matte-satin shading on keycaps without hot specular spots.
export function createStudioEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x090a0d);

  // Dark matte studio room enclosure
  const room = new THREE.Mesh(
    new THREE.BoxGeometry(36, 20, 36),
    new THREE.MeshStandardMaterial({
      color: 0x060608,
      roughness: 0.95,
      metalness: 0.0,
      side: THREE.BackSide,
    })
  );
  room.position.y = 6;
  envScene.add(room);

  // Smooth feathered falloff for soft, even gradients
  const panelSize = 128;
  const panelData = new Uint8Array(panelSize * panelSize * 4);
  for (let y = 0; y < panelSize; y++) {
    for (let x = 0; x < panelSize; x++) {
      const u = Math.abs((x + 0.5) / panelSize * 2 - 1);
      const v = Math.abs((y + 0.5) / panelSize * 2 - 1);
      const d = Math.pow(Math.pow(u, 4) + Math.pow(v, 4), 0.25);
      const t = Math.min(1, Math.max(0, (d - 0.15) / 0.85));
      const a = 1 - t * t * (3 - 2 * t);
      const i = (y * panelSize + x) * 4;
      panelData[i] = panelData[i + 1] = panelData[i + 2] = 255;
      panelData[i + 3] = Math.round(a * 255);
    }
  }
  const panelMask = new THREE.DataTexture(panelData, panelSize, panelSize, THREE.RGBAFormat);
  panelMask.minFilter = THREE.LinearFilter;
  panelMask.magFilter = THREE.LinearFilter;
  panelMask.needsUpdate = true;

  // Broad overhead-left key softbox (soft, diffuse, no hot spot)
  const keySoftbox = new THREE.Mesh(
    new THREE.PlaneGeometry(30, 26),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(2.0, 1.98, 1.95), map: panelMask, transparent: true, depthWrite: false })
  );
  keySoftbox.position.set(-8.5, 13.5, -7.5);
  keySoftbox.lookAt(0, 0, 0);
  envScene.add(keySoftbox);

  // Gentle cool fill strip on bottom-right
  const rimSoftbox = new THREE.Mesh(
    new THREE.PlaneGeometry(24, 16),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.85, 0.88, 0.96), map: panelMask, transparent: true, depthWrite: false })
  );
  rimSoftbox.position.set(11.0, 9.0, 9.5);
  rimSoftbox.lookAt(0, 0, 0);
  envScene.add(rimSoftbox);

  // Soft warm bounce card on the left-front
  const fillCard = new THREE.Mesh(
    new THREE.PlaneGeometry(22, 16),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.75, 0.74, 0.72), map: panelMask, transparent: true, depthWrite: false })
  );
  fillCard.position.set(-12, 6.5, 10.0);
  fillCard.lookAt(0, 0, 0);
  envScene.add(fillCard);

  // Broad overhead diffuse dome
  const topStrip = new THREE.Mesh(
    new THREE.PlaneGeometry(28, 28),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.65, 0.65, 0.67), map: panelMask, transparent: true, depthWrite: false })
  );
  topStrip.position.set(0, 15.0, 0);
  topStrip.rotation.x = Math.PI / 2;
  envScene.add(topStrip);

  const envRT = pmrem.fromScene(envScene, 0.06);
  pmrem.dispose();
  room.geometry.dispose();
  keySoftbox.geometry.dispose();
  rimSoftbox.geometry.dispose();
  fillCard.geometry.dispose();
  topStrip.geometry.dispose();
  panelMask.dispose();
  return envRT.texture;
}
