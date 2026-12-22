// Sky dome, a square sun, blocky clouds above and below the island, and islets in the distance.
import * as THREE from "three";
import { rng } from "./textures.js";
import { buildIslet } from "./world.js";

export const SKY = {
  top: new THREE.Color("#3d7fe0"),
  horizon: new THREE.Color("#bfe2ff"),
  bottom: new THREE.Color("#253a6e"),
  fog: new THREE.Color("#b3d9fb"),
};

function cloudLayer(seed, y, size, cell, density, opacity, color) {
  const r = rng(seed);
  const n = Math.floor(size / cell);
  const grid = new Float32Array(n * n);
  // a few soft blobs make the cloud field
  const blobs = [];
  for (let i = 0; i < 26; i++) blobs.push([r() * n, r() * n, 2 + r() * 4.5]);
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      let v = 0;
      for (const [bx, bz, br] of blobs) {
        let dx = Math.abs(x - bx);
        let dz = Math.abs(z - bz);
        dx = Math.min(dx, n - dx);
        dz = Math.min(dz, n - dz);
        v = Math.max(v, 1 - Math.hypot(dx, dz * 1.4) / br);
      }
      grid[x + z * n] = v + (r() - 0.5) * 0.25;
    }
  }
  const pos = [];
  const nor = [];
  const idx = [];
  const h = cell * 0.35;
  const addFace = (a, b, c, d, nn) => {
    const base = pos.length / 3;
    pos.push(...a, ...b, ...c, ...d);
    for (let i = 0; i < 4; i++) nor.push(...nn);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  const on = (x, z) => {
    const xx = (x + n) % n;
    const zz = (z + n) % n;
    return grid[xx + zz * n] > 1 - density;
  };
  const half = size / 2;
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      if (!on(x, z)) continue;
      const x0 = x * cell - half;
      const x1 = x0 + cell;
      const z0 = z * cell - half;
      const z1 = z0 + cell;
      const y0 = 0;
      const y1 = h;
      addFace([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0]);
      addFace([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0]);
      if (!on(x + 1, z)) addFace([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0]);
      if (!on(x - 1, z)) addFace([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0]);
      if (!on(x, z + 1)) addFace([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1]);
      if (!on(x, z - 1)) addFace([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1]);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(idx);
  const mat = new THREE.MeshLambertMaterial({ color, transparent: opacity < 1, opacity, emissive: color, emissiveIntensity: 0.35, depthWrite: opacity >= 1 });
  // two copies side by side: the field is periodic, so sliding by one period is seamless
  const layer = new THREE.Group();
  const a = new THREE.Mesh(g, mat);
  const b = new THREE.Mesh(g, mat);
  b.position.x = -size;
  layer.add(a, b);
  layer.position.y = y;
  layer.userData.size = size;
  return layer;
}

export class Sky {
  constructor(scene, terrainMaterial, atlas) {
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(600, 32, 16),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        uniforms: {
          top: { value: SKY.top },
          horizon: { value: SKY.horizon },
          bottom: { value: SKY.bottom },
        },
        vertexShader: "varying vec3 vDir; void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
        fragmentShader:
          "uniform vec3 top; uniform vec3 horizon; uniform vec3 bottom; varying vec3 vDir;" +
          "void main() { float h = vDir.y; vec3 c = h > 0.0 ? mix(horizon, top, pow(min(1.0, h * 1.25), 0.55)) : mix(horizon, bottom, pow(min(1.0, -h * 1.6), 0.6));" +
          "gl_FragColor = vec4(c, 1.0); }",
      })
    );
    dome.renderOrder = -10;
    dome.frustumCulled = false;
    this.dome = dome;
    scene.add(dome);

    this.sunDir = new THREE.Vector3(-0.45, 0.78, 0.42).normalize();
    const sun = new THREE.Mesh(new THREE.PlaneGeometry(38, 38), new THREE.MeshBasicMaterial({ color: 0xfffbe0, fog: false }));
    const halo = new THREE.Mesh(new THREE.PlaneGeometry(70, 70), new THREE.MeshBasicMaterial({ color: 0xfff2b8, transparent: true, opacity: 0.25, fog: false, depthWrite: false }));
    halo.position.z = -1;
    this.sun = new THREE.Group();
    this.sun.add(halo, sun);
    this.sun.position.copy(this.sunDir).multiplyScalar(520);
    this.sun.lookAt(0, 0, 0);
    scene.add(this.sun);

    this.clouds = [
      cloudLayer(11, 36, 360, 6, 0.42, 0.92, new THREE.Color("#ffffff")),
      cloudLayer(23, -20, 360, 7, 0.36, 0.8, new THREE.Color("#e8f1ff")),
    ];
    for (const c of this.clouds) scene.add(c);

    this.islets = [];
    const spots = [
      [-46, -6, -30, 5, 1],
      [52, 4, -20, 4, 2],
      [30, -12, 58, 6, 3],
      [-60, 8, 40, 3, 4],
      [-8, -16, -70, 7, 5],
      [70, -4, 34, 3, 6],
    ];
    for (const [x, y, z, rad, seed] of spots) {
      const islet = buildIslet(atlas, terrainMaterial, seed * 97, rad);
      islet.position.set(x + 20, y + 10, z + 20);
      islet.userData.baseY = islet.position.y;
      islet.userData.phase = seed;
      scene.add(islet);
      this.islets.push(islet);
    }
  }

  update(dt, t, camPos) {
    this.dome.position.copy(camPos);
    this.sun.position.copy(this.sunDir).multiplyScalar(520).add(camPos);
    this.sun.lookAt(camPos);
    for (const [i, c] of this.clouds.entries()) {
      const size = c.userData.size;
      c.position.x = 30 + ((((t * (i ? 0.6 : 1.1)) % size) + size) % size);
      c.position.z = 20 + (i ? 30 : -10);
    }
    for (const s of this.islets) s.position.y = s.userData.baseY + Math.sin(t * 0.35 + s.userData.phase) * 0.6;
  }
}
