// Particles (block debris, hit sparks, crit stars, dust), camera shake and floating damage numbers.
import * as THREE from "three";

const tmpM = new THREE.Matrix4();
const tmpQ = new THREE.Quaternion();
const tmpS = new THREE.Vector3();
const tmpP = new THREE.Vector3();
const tmpC = new THREE.Color();
const tmpE = new THREE.Euler();

class Pool {
  constructor(parent, material, max) {
    this.max = max;
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), material, max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    for (let i = 0; i < max; i++) this.mesh.setColorAt(i, tmpC.set(1, 1, 1));
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    parent.add(this.mesh);
    this.items = [];
  }

  add(p) {
    if (this.items.length >= this.max) this.items.shift();
    this.items.push(p);
  }

  update(dt, world) {
    const items = this.items;
    let w = 0;
    for (let i = 0; i < items.length; i++) {
      const p = items[i];
      p.life -= dt;
      if (p.life <= 0) continue;
      p.vy -= p.g * dt;
      const nx = p.x + p.vx * dt;
      const ny = p.y + p.vy * dt;
      const nz = p.z + p.vz * dt;
      if (world && p.collide && world.solid(Math.floor(nx), Math.floor(ny), Math.floor(nz))) {
        p.vx *= 0.4;
        p.vz *= 0.4;
        p.vy = Math.abs(p.vy) * 0.25;
        if (Math.abs(p.vy) < 0.5) p.vy = 0;
      } else {
        p.x = nx;
        p.y = ny;
        p.z = nz;
      }
      p.vx *= 1 - Math.min(1, p.drag * dt);
      p.vz *= 1 - Math.min(1, p.drag * dt);
      p.rot += p.spin * dt;
      items[w++] = p;
    }
    items.length = w;
    const mesh = this.mesh;
    for (let i = 0; i < w; i++) {
      const p = items[i];
      const k = Math.min(1, p.life / p.fade);
      const s = p.size * (p.shrink ? k : 1);
      tmpS.set(s, s, s);
      tmpE.set(p.rot, p.rot * 0.7, 0);
      tmpQ.setFromEuler(tmpE);
      tmpP.set(p.x, p.y, p.z);
      tmpM.compose(tmpP, tmpQ, tmpS);
      mesh.setMatrixAt(i, tmpM);
      mesh.setColorAt(i, tmpC.copy(p.color));
    }
    mesh.count = w;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }
}

export class Effects {
  constructor(scene) {
    this.lit = new Pool(scene, new THREE.MeshLambertMaterial(), 700);
    this.glow = new Pool(scene, new THREE.MeshBasicMaterial({ toneMapped: false }), 400);
    this.popups = [];
    this.scene = scene;
    for (let i = 0; i < 10; i++) {
      const canvas = document.createElement("canvas");
      canvas.width = 256;
      canvas.height = 96;
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }));
      sprite.visible = false;
      sprite.renderOrder = 12;
      scene.add(sprite);
      this.popups.push({ sprite, canvas, tex, life: 0, vy: 0 });
    }
    this.shakeAmp = 0;
    this.shakeT = 0;
  }

  burst(pos, o = {}) {
    const n = o.count || 12;
    const colors = o.colors || [o.color || new THREE.Color(1, 1, 1)];
    const pool = o.glow ? this.glow : this.lit;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = (o.speed || 3) * (0.4 + Math.random() * 0.8);
      const c = colors[i % colors.length];
      pool.add({
        x: pos.x + (Math.random() - 0.5) * (o.spread || 0.3),
        y: pos.y + (Math.random() - 0.5) * (o.spread || 0.3),
        z: pos.z + (Math.random() - 0.5) * (o.spread || 0.3),
        vx: Math.cos(a) * sp + (o.dir ? o.dir.x * (o.push || 0) : 0),
        vy: (o.up || 2) * (0.5 + Math.random()),
        vz: Math.sin(a) * sp + (o.dir ? o.dir.z * (o.push || 0) : 0),
        g: o.gravity === undefined ? 14 : o.gravity,
        drag: o.drag || 0.6,
        life: (o.life || 0.7) * (0.6 + Math.random() * 0.6),
        fade: o.fade || 0.35,
        size: (o.size || 0.1) * (0.6 + Math.random() * 0.7),
        shrink: o.shrink !== false,
        rot: Math.random() * 6,
        spin: (Math.random() - 0.5) * 12,
        color: c instanceof THREE.Color ? c : new THREE.Color(c),
        collide: !o.glow,
      });
    }
  }

  blockBreak(x, y, z, color) {
    const base = color instanceof THREE.Color ? color : new THREE.Color(color);
    const dark = base.clone().multiplyScalar(0.7);
    const light = base.clone().lerp(new THREE.Color(1, 1, 1), 0.2);
    this.burst(new THREE.Vector3(x + 0.5, y + 0.5, z + 0.5), { count: 22, colors: [base, dark, light], speed: 2.4, up: 3, size: 0.13, life: 0.9, spread: 0.8 });
  }

  dust(pos, n = 8) {
    this.burst(pos, { count: n, colors: ["#d6d3d1", "#a8a29e"], speed: 1.6, up: 0.8, size: 0.09, life: 0.45, gravity: 2, spread: 0.5 });
  }

  hit(pos, dir, crit, guarded) {
    if (guarded) {
      this.burst(pos, { count: 14, colors: ["#e5e7eb", "#93c5fd", "#ffffff"], speed: 4, up: 2, size: 0.07, life: 0.35, glow: true, gravity: 6 });
      return;
    }
    this.burst(pos, { count: 16, colors: ["#ef4444", "#b91c1c", "#fca5a5"], speed: 3.2, up: 2.4, size: 0.1, life: 0.6, dir, push: 2 });
    this.burst(pos, { count: 10, colors: ["#ffffff", "#fde68a"], speed: 5, up: 2, size: 0.06, life: 0.25, glow: true, gravity: 4 });
    if (crit) this.burst(pos, { count: 20, colors: ["#fbbf24", "#fde047", "#ffffff"], speed: 4.5, up: 4, size: 0.09, life: 0.7, glow: true, gravity: 5 });
  }

  poof(pos, color) {
    this.burst(pos, { count: 40, colors: [color, "#ffffff", "#e5e7eb"], speed: 3.5, up: 3, size: 0.16, life: 1.1, glow: true, gravity: 1, spread: 1.2 });
  }

  popup(pos, text, color = "#ffffff") {
    const p = this.popups.find((q) => q.life <= 0) || this.popups[0];
    const c = p.canvas.getContext("2d");
    c.clearRect(0, 0, 256, 96);
    c.font = "900 54px system-ui, -apple-system, Segoe UI, sans-serif";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.lineWidth = 10;
    c.strokeStyle = "rgba(12, 8, 30, 0.85)";
    c.strokeText(text, 128, 50);
    c.fillStyle = color;
    c.fillText(text, 128, 50);
    p.tex.needsUpdate = true;
    p.sprite.position.copy(pos);
    p.sprite.visible = true;
    p.sprite.scale.set(1.1, 0.41, 1);
    p.life = 0.9;
    p.vy = 1.6;
    p.sprite.material.opacity = 1;
  }

  shake(amount) {
    this.shakeAmp = Math.min(0.6, this.shakeAmp + amount);
  }

  // camera offset for this frame
  shakeOffset(dt, out) {
    this.shakeT += dt * 38;
    this.shakeAmp *= Math.exp(-dt * 7);
    const a = this.shakeAmp;
    out.set(Math.sin(this.shakeT * 1.3) * a * 0.18, Math.sin(this.shakeT * 1.7 + 1) * a * 0.14, 0);
    return Math.sin(this.shakeT * 0.9 + 2) * a * 0.035;
  }

  update(dt, world) {
    this.lit.update(dt, world);
    this.glow.update(dt, null);
    for (const p of this.popups) {
      if (p.life <= 0) continue;
      p.life -= dt;
      p.sprite.position.y += p.vy * dt;
      p.vy *= 1 - Math.min(1, dt * 2);
      p.sprite.material.opacity = Math.min(1, p.life / 0.35);
      if (p.life <= 0) p.sprite.visible = false;
    }
  }
}
