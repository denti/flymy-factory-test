// A fighter: an axis-aligned box that walks, jumps, steps up slabs and gets knocked back, plus a
// blocky model with a sword, a shield and simple animations. Both you and Jev are Fighters; who
// steers them (your keys, Jev's decisions) lives elsewhere.
import * as THREE from "three";
import { PHYS, COMBAT, WORLD } from "./config.js";
import { SKIN_PARTS, skinUV } from "./textures.js";

const PX = PHYS.HEIGHT / 32; // one skin pixel in blocks
const EPS = 1e-4;

export function forwardOf(yaw, out = new THREE.Vector3()) {
  return out.set(Math.sin(yaw), 0, Math.cos(yaw));
}

export function lookOf(yaw, pitch, out = new THREE.Vector3()) {
  const c = Math.cos(pitch);
  return out.set(Math.sin(yaw) * c, Math.sin(pitch), Math.cos(yaw) * c);
}

export function angleDiff(a, b) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

// ---------------------------------------------------------------- collision

function collideAxis(world, box, axis, delta) {
  if (delta === 0) return 0;
  const lo = [box[0], box[1], box[2]];
  const hi = [box[3], box[4], box[5]];
  if (delta < 0) lo[axis] += delta;
  else hi[axis] += delta;
  const x0 = Math.floor(lo[0]);
  const x1 = Math.floor(hi[0] - EPS);
  const y0 = Math.floor(lo[1]);
  const y1 = Math.floor(hi[1] - EPS);
  const z0 = Math.floor(lo[2]);
  const z1 = Math.floor(hi[2] - EPS);
  for (let y = y0; y <= y1; y++) {
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const h = world.height(x, y, z);
        if (!h) continue;
        const cmin = [x, y, z];
        const cmax = [x + 1, y + h, z + 1];
        let overlap = true;
        for (let a = 0; a < 3; a++) {
          if (a === axis) continue;
          if (box[a + 3] <= cmin[a] + EPS || box[a] >= cmax[a] - EPS) {
            overlap = false;
            break;
          }
        }
        if (!overlap) continue;
        if (delta > 0) {
          const limit = cmin[axis] - box[axis + 3];
          if (limit >= -EPS) delta = Math.min(delta, Math.max(0, limit));
        } else {
          const limit = cmax[axis] - box[axis];
          if (limit <= EPS) delta = Math.max(delta, Math.min(0, limit));
        }
      }
    }
  }
  return delta;
}

function boxAt(p, dy = 0) {
  const hw = PHYS.HALF_W;
  return [p.x - hw, p.y + dy, p.z - hw, p.x + hw, p.y + dy + PHYS.HEIGHT, p.z + hw];
}

export function boxFree(world, p) {
  const b = boxAt(p);
  for (let y = Math.floor(b[1]); y <= Math.floor(b[4] - EPS); y++) {
    for (let z = Math.floor(b[2]); z <= Math.floor(b[5] - EPS); z++) {
      for (let x = Math.floor(b[0]); x <= Math.floor(b[3] - EPS); x++) {
        const h = world.height(x, y, z);
        if (h && b[1] < y + h - EPS && b[4] > y + EPS) return false;
      }
    }
  }
  return true;
}

// ---------------------------------------------------------------- the model

function part(skinPart, mat, pivot, offset) {
  const g = new THREE.BoxGeometry(skinPart.w * PX, skinPart.h * PX, skinPart.d * PX);
  skinUV(g, skinPart);
  const mesh = new THREE.Mesh(g, mat);
  mesh.position.copy(offset);
  mesh.castShadow = true;
  const holder = new THREE.Group();
  holder.position.copy(pivot);
  holder.add(mesh);
  return holder;
}

function box(w, h, d, color, x, y, z, emissive = 0) {
  const m = new THREE.Mesh(
    new THREE.BoxGeometry(w, h, d),
    new THREE.MeshLambertMaterial({ color, emissive: emissive ? color : 0x000000, emissiveIntensity: emissive })
  );
  m.position.set(x, y, z);
  m.castShadow = true;
  return m;
}

export function makeSword(glow = false) {
  const s = new THREE.Group();
  const blade = glow ? 0xd8c8ff : 0xcfe8ff;
  s.add(box(PX * 1.2, PX * 10, PX * 0.6, blade, 0, PX * 7, 0, glow ? 0.35 : 0.08));
  s.add(box(PX * 0.6, PX * 10, PX * 0.7, 0xffffff, PX * 0.35, PX * 7, 0, 0.1));
  s.add(box(PX * 5, PX * 1, PX * 1.4, 0x3b2a1a, 0, PX * 1.6, 0));
  s.add(box(PX * 1, PX * 3, PX * 1, 0x6b4a2a, 0, 0, 0));
  s.add(box(PX * 1.6, PX * 1.2, PX * 1.6, glow ? 0x8b5cf6 : 0xfbbf24, 0, -PX * 1.8, 0, glow ? 0.5 : 0.2));
  return s;
}

export function makeShield(tint) {
  const s = new THREE.Group();
  s.add(box(PX * 9, PX * 11, PX * 1.2, 0x7a5a35, 0, 0, 0));
  s.add(box(PX * 9.6, PX * 1, PX * 1.4, 0x9ca3af, 0, PX * 5.2, 0));
  s.add(box(PX * 9.6, PX * 1, PX * 1.4, 0x9ca3af, 0, -PX * 5.2, 0));
  s.add(box(PX * 3, PX * 3, PX * 1.6, tint, 0, 0, 0, 0.25));
  return s;
}

function buildModel(skin, glow) {
  const mat = new THREE.MeshLambertMaterial({ map: skin.map, emissiveMap: skin.glowMap, emissive: 0xffffff });
  const root = new THREE.Group();
  const P = SKIN_PARTS;
  const legR = part(P.legR, mat, new THREE.Vector3(-2 * PX, 12 * PX, 0), new THREE.Vector3(0, -6 * PX, 0));
  const legL = part(P.legL, mat, new THREE.Vector3(2 * PX, 12 * PX, 0), new THREE.Vector3(0, -6 * PX, 0));
  const body = part(P.body, mat, new THREE.Vector3(0, 12 * PX, 0), new THREE.Vector3(0, 6 * PX, 0));
  const armR = part(P.armR, mat, new THREE.Vector3(-6 * PX, 22 * PX, 0), new THREE.Vector3(0, -4 * PX, 0));
  const armL = part(P.armL, mat, new THREE.Vector3(6 * PX, 22 * PX, 0), new THREE.Vector3(0, -4 * PX, 0));
  const head = part(P.head, mat, new THREE.Vector3(0, 24 * PX, 0), new THREE.Vector3(0, 4 * PX, 0));
  const sword = makeSword(glow);
  sword.position.set(0, -9.5 * PX, 1.5 * PX);
  sword.rotation.x = Math.PI / 2;
  armR.add(sword);
  const shield = makeShield(glow ? 0x8b5cf6 : 0x2dd4bf);
  shield.position.set(1.4 * PX, -6 * PX, 3 * PX);
  shield.visible = false;
  armL.add(shield);
  root.add(legR, legL, body, armR, armL, head);
  return { root, mat, legR, legL, body, armR, armL, head, sword, shield };
}

// ---------------------------------------------------------------- name plate

function makeLabel(name, color) {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 112;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, transparent: true });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(1.5, 1.5 * (112 / 256), 1);
  sprite.renderOrder = 10;
  const state = { name, color, hp: -1, text: null };
  function draw(hp, max, text) {
    if (state.hp === hp && state.text === text) return;
    state.hp = hp;
    state.text = text;
    const c = canvas.getContext("2d");
    c.clearRect(0, 0, 256, 112);
    c.font = "800 34px system-ui, -apple-system, Segoe UI, sans-serif";
    const w = Math.min(230, c.measureText(name).width + 34);
    c.fillStyle = "rgba(10, 8, 24, 0.72)";
    roundRect(c, 128 - w / 2, 4, w, 44, 12);
    c.fill();
    c.fillStyle = color;
    c.fillRect(128 - w / 2 + 12, 20, 8, 12);
    c.fillStyle = "#fff";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText(name, 128 + 6, 27);
    const bw = 180;
    c.fillStyle = "rgba(10, 8, 24, 0.75)";
    roundRect(c, 128 - bw / 2 - 3, 54, bw + 6, 16, 5);
    c.fill();
    const f = Math.max(0, hp / max);
    c.fillStyle = f > 0.5 ? "#22c55e" : f > 0.25 ? "#f59e0b" : "#ef4444";
    roundRect(c, 128 - bw / 2, 57, bw * f, 10, 3);
    c.fill();
    if (text) {
      c.font = "700 22px system-ui, -apple-system, Segoe UI, sans-serif";
      const tw = c.measureText(text).width + 20;
      c.fillStyle = "rgba(10, 8, 24, 0.6)";
      roundRect(c, 128 - tw / 2, 78, tw, 30, 9);
      c.fill();
      c.fillStyle = color;
      c.fillText(text, 128, 94);
    }
    tex.needsUpdate = true;
  }
  return { sprite, draw };
}

function roundRect(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

// ---------------------------------------------------------------- the fighter

export class Fighter {
  constructor({ id, name, color, skins, world, labelled }) {
    this.id = id;
    this.name = name;
    this.color = color;
    this.world = world;
    this.skins = skins; // { key: {skin, glow} }
    this.group = new THREE.Group();
    this.models = {};
    for (const [key, s] of Object.entries(skins)) {
      const m = buildModel(s.skin, s.glow);
      m.root.visible = false;
      this.group.add(m.root);
      this.models[key] = m;
    }
    this.label = labelled ? makeLabel(name, color) : null;
    if (this.label) {
      this.label.sprite.position.set(0, PHYS.HEIGHT + 0.55, 0);
      this.group.add(this.label.sprite);
    }
    this.useModel(Object.keys(skins)[0]);
    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.wish = new THREE.Vector3();
    this.onEvent = () => {};
    this.labelText = "";
    this.reset(new THREE.Vector3(), 0);
  }

  useModel(key) {
    for (const [k, m] of Object.entries(this.models)) m.root.visible = k === key;
    this.model = this.models[key];
    this.modelKey = key;
  }

  setName(name, color) {
    this.name = name;
    if (color) this.color = color;
    if (this.label) {
      const old = this.label.sprite;
      this.group.remove(old);
      this.label = makeLabel(name, this.color);
      this.label.sprite.position.set(0, PHYS.HEIGHT + 0.55, 0);
      this.group.add(this.label.sprite);
    }
  }

  reset(at, yaw) {
    this.pos.copy(at);
    this.vel.set(0, 0, 0);
    this.wish.set(0, 0, 0);
    this.yaw = yaw;
    this.pitch = 0;
    this.onGround = false;
    this.hp = COMBAT.HP;
    this.guard = false;
    this.cooldown = 0;
    this.hitstun = 0;
    this.invuln = 0;
    this.hurtFlash = 0;
    this.swingT = 1;
    this.windup = 0;
    this.pendingCrit = false;
    this.jumpRequest = false;
    this.blocks = COMBAT.BLOCKS;
    this.lastDamage = -1e9;
    this.lastSwingAt = -1e9;
    this.now = 0;
    this.regenClock = 0;
    this.out = false;
    this.ko = 0;
    this.walkPhase = 0;
    this.airTime = 0;
    this.stuckTime = 0;
    this.fallStart = at.y;
    this.stats = { hits: 0, crits: 0, taken: 0, jumps: 0, swings: 0, guardTime: 0, placed: 0, broken: 0, blockedHits: 0, edgeTime: 0, distSum: 0, distN: 0 };
    this.group.visible = true;
    this.group.rotation.set(0, yaw, 0);
    if (this.model) {
      this.model.root.rotation.set(0, 0, 0);
      this.model.root.position.set(0, 0, 0);
      this.model.mat.opacity = 1;
      this.model.mat.transparent = false;
    }
  }

  get eye() {
    return new THREE.Vector3(this.pos.x, this.pos.y + PHYS.EYE, this.pos.z);
  }

  get chest() {
    return new THREE.Vector3(this.pos.x, this.pos.y + 1.2, this.pos.z);
  }

  get alive() {
    return this.hp > 0 && !this.out;
  }

  // ------------------------------------------------------------ physics

  step(dt, now) {
    const world = this.world;
    this.now = now;
    if (!this.alive) {
      this.wish.set(0, 0, 0);
    }
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.hitstun = Math.max(0, this.hitstun - dt);
    this.invuln = Math.max(0, this.invuln - dt);
    this.hurtFlash = Math.max(0, this.hurtFlash - dt);
    if (this.guard) this.stats.guardTime += dt;

    // regeneration after a quiet spell
    if (this.alive && now - this.lastDamage > COMBAT.REGEN_DELAY && this.hp < COMBAT.HP) {
      this.regenClock += dt;
      if (this.regenClock >= COMBAT.REGEN_EVERY) {
        this.regenClock = 0;
        this.hp = Math.min(COMBAT.HP, this.hp + 1);
        this.onEvent("regen", { who: this });
      }
    } else {
      this.regenClock = 0;
    }

    const speed = this.guard ? PHYS.GUARD_SPEED : PHYS.SPEED;
    let accel = this.onGround ? PHYS.ACCEL_GROUND : PHYS.ACCEL_AIR;
    if (this.hitstun > 0) accel *= 0.12;
    const tx = this.wish.x * speed;
    const tz = this.wish.z * speed;
    let dvx = tx - this.vel.x;
    let dvz = tz - this.vel.z;
    const dl = Math.hypot(dvx, dvz);
    const maxd = accel * dt;
    if (dl > maxd) {
      dvx *= maxd / dl;
      dvz *= maxd / dl;
    }
    this.vel.x += dvx;
    this.vel.z += dvz;

    if (this.jumpRequest && this.onGround && this.alive) {
      this.vel.y = PHYS.JUMP_V;
      this.onGround = false;
      this.stats.jumps++;
      this.onEvent("jump", { who: this });
    }
    this.jumpRequest = false;
    this.vel.y = Math.max(-PHYS.TERMINAL, this.vel.y - PHYS.GRAVITY * dt);

    const wasGround = this.onGround;
    const vyBefore = this.vel.y;
    // vertical first
    let b = boxAt(this.pos);
    const wantY = this.vel.y * dt;
    const gotY = collideAxis(world, b, 1, wantY);
    this.pos.y += gotY;
    if (Math.abs(gotY - wantY) > 1e-7) {
      if (wantY < 0) this.onGround = true;
      this.vel.y = 0;
    } else {
      this.onGround = false;
    }
    if (this.onGround && !wasGround) {
      const fall = this.fallStart - this.pos.y;
      this.onEvent("land", { who: this, speed: -vyBefore, fall });
    }
    if (this.onGround) this.fallStart = this.pos.y;
    else this.fallStart = Math.max(this.fallStart, this.pos.y);

    // horizontal, with a step up onto slabs
    let blocked = false;
    for (const axis of [0, 2]) {
      b = boxAt(this.pos);
      const v = axis === 0 ? this.vel.x : this.vel.z;
      const want = v * dt;
      if (want === 0) continue;
      const got = collideAxis(world, b, axis, want);
      if (Math.abs(got - want) > 1e-7) {
        if (this.onGround || wasGround) {
          const up = collideAxis(world, b, 1, PHYS.STEP);
          if (up > 0.05) {
            const bu = [b[0], b[1] + up, b[2], b[3], b[4] + up, b[5]];
            const got2 = collideAxis(world, bu, axis, want);
            if (Math.abs(got2) > Math.abs(got) + 1e-3) {
              const moved = bu.slice();
              moved[axis] += got2;
              moved[axis + 3] += got2;
              const down = collideAxis(world, moved, 1, -up);
              this.pos.y += up + down;
              if (axis === 0) this.pos.x += got2;
              else this.pos.z += got2;
              continue;
            }
          }
        }
        blocked = true;
        if (axis === 0) {
          this.pos.x += got;
          this.vel.x = 0;
        } else {
          this.pos.z += got;
          this.vel.z = 0;
        }
      } else if (axis === 0) this.pos.x += got;
      else this.pos.z += got;
    }
    this.blocked = blocked;
    const hs = Math.hypot(this.vel.x, this.vel.z);
    const wishing = this.wish.lengthSq() > 0.01;
    this.stuckTime = wishing && hs < 0.4 && this.hitstun <= 0 ? this.stuckTime + dt : 0;
    this.airTime = this.onGround ? 0 : this.airTime + dt;

    if (this.pos.y < WORLD.VOID_Y && !this.out) {
      this.out = true;
      this.onEvent("ringout", { who: this });
    }
  }

  // ------------------------------------------------------------ combat

  canSwing() {
    return this.alive && this.cooldown <= 0 && !this.guard && this.windup <= 0;
  }

  swing() {
    this.lastSwingAt = this.now;
    this.cooldown = COMBAT.COOLDOWN;
    this.swingT = 0;
    this.stats.swings++;
    this.onEvent("swing", { who: this });
  }

  get falling() {
    return !this.onGround && this.vel.y < -0.5;
  }

  // ------------------------------------------------------------ view

  animate(dt, cameraPos) {
    const m = this.model;
    this.group.position.copy(this.pos);
    this.group.rotation.y = this.yaw;
    const hs = Math.hypot(this.vel.x, this.vel.z);
    const amount = Math.min(1, hs / PHYS.SPEED) * (this.onGround ? 1 : 0.4);
    this.walkPhase += hs * dt * 2.4;
    const sw = Math.sin(this.walkPhase) * 0.9 * amount;
    m.legR.rotation.x = sw;
    m.legL.rotation.x = -sw;
    if (!this.onGround) {
      m.legR.rotation.x = -0.35;
      m.legL.rotation.x = 0.25;
    }
    m.head.rotation.x = -this.pitch * 0.8;
    // arms
    this.swingT = Math.min(1, this.swingT + dt / 0.26);
    let rx = -sw * 0.8;
    let lx = sw * 0.8;
    let rz = 0;
    let lz = 0;
    if (this.windup > 0) {
      rx = -2.2;
      rz = 0.25;
    } else if (this.swingT < 1) {
      const t = this.swingT;
      rx = -2.3 + Math.sin(t * Math.PI) * 1.6 + t * 1.1;
      rz = 0.3 * Math.sin(t * Math.PI);
    }
    if (this.guard) {
      lx = -1.35;
      lz = -0.55;
      rx = Math.min(rx, -0.6);
    }
    m.armR.rotation.x = rx;
    m.armR.rotation.z = rz;
    m.armL.rotation.x = lx;
    m.armL.rotation.z = lz;
    m.shield.visible = this.guard;
    m.body.rotation.y = this.swingT < 1 ? Math.sin(this.swingT * Math.PI) * 0.25 : 0;
    // hurt flash and knockout
    const f = this.hurtFlash > 0 ? 1 : 0;
    m.mat.color.setRGB(1, 1 - 0.55 * f, 1 - 0.55 * f);
    if (this.hp <= 0) {
      this.ko += dt;
      m.root.rotation.z = Math.min(Math.PI / 2, this.ko * 5);
      m.root.position.y = Math.min(0.2, this.ko);
    }
    if (this.label) {
      this.label.draw(Math.max(0, Math.ceil(this.hp)), COMBAT.HP, this.labelText);
      // keep the plate readable from afar
      if (cameraPos) {
        const d = cameraPos.distanceTo(this.pos);
        const w = Math.min(2.6, Math.max(0.75, d * 0.115));
        this.label.sprite.scale.set(w, w * (112 / 256), 1);
      }
    }
  }
}

// ---------------------------------------------------------------- hits

const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();

// Distance from a point to a fighter's box.
export function distanceToBox(p, f) {
  const hw = PHYS.HALF_W;
  const cx = Math.max(f.pos.x - hw, Math.min(p.x, f.pos.x + hw));
  const cy = Math.max(f.pos.y, Math.min(p.y, f.pos.y + PHYS.HEIGHT));
  const cz = Math.max(f.pos.z - hw, Math.min(p.z, f.pos.z + hw));
  return Math.hypot(p.x - cx, p.y - cy, p.z - cz);
}

// Where a ray from `o` along unit `d` enters the fighter's box (a little forgiving), or -1.
export function rayFighter(o, d, f, pad = 0.12) {
  const hw = PHYS.HALF_W + pad;
  const lo = [f.pos.x - hw, f.pos.y - pad, f.pos.z - hw];
  const hi = [f.pos.x + hw, f.pos.y + PHYS.HEIGHT + pad, f.pos.z + hw];
  const oo = [o.x, o.y, o.z];
  const dd = [d.x, d.y, d.z];
  let tmin = 0;
  let tmax = Infinity;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(dd[i]) < 1e-9) {
      if (oo[i] < lo[i] || oo[i] > hi[i]) return -1;
      continue;
    }
    let t1 = (lo[i] - oo[i]) / dd[i];
    let t2 = (hi[i] - oo[i]) / dd[i];
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return -1;
  }
  return tmin;
}

// The player's swing: along the view ray, within reach, with nothing solid in between.
export function aimedHit(attacker, target, world, look) {
  const eye = attacker.eye;
  const t = rayFighter(eye, look, target);
  if (t < 0 || t > COMBAT.REACH) return false;
  const block = world.raycast(eye, look, t);
  return !block || block.t >= t - 0.02;
}

// Jev's swing: facing the target, within reach, with a clear line.
export function facingHit(attacker, target, world, maxAngle = 0.55) {
  const eye = attacker.eye;
  if (distanceToBox(eye, target) > COMBAT.REACH) return false;
  tmpA.subVectors(target.chest, eye);
  const want = Math.atan2(tmpA.x, tmpA.z);
  if (Math.abs(angleDiff(attacker.yaw, want)) > maxAngle) return false;
  tmpB.copy(target.chest);
  return world.lineOfSight(eye, tmpB);
}

// Damage, guard, knockback. Returns what happened for the effects and the stats.
export function applyHit(attacker, target, now) {
  if (!target.alive || target.invuln > 0) return null;
  const crit = attacker.falling;
  let dmg = COMBAT.DAMAGE * (crit ? COMBAT.CRIT : 1);
  let kb = 1;
  tmpA.subVectors(target.pos, attacker.pos);
  tmpA.y = 0;
  if (tmpA.lengthSq() < 1e-6) forwardOf(attacker.yaw, tmpA);
  tmpA.normalize();
  const facing = Math.abs(angleDiff(target.yaw, Math.atan2(-tmpA.x, -tmpA.z))) < 1.75;
  const guarded = target.guard && facing;
  if (guarded) {
    dmg *= COMBAT.GUARD_FACTOR;
    kb = 0.5;
    target.stats.blockedHits++;
  }
  // a fighter in a pit cannot be pushed sideways much
  const pitted = target.world.solid(Math.floor(target.pos.x + tmpA.x * 0.6), Math.floor(target.pos.y + 0.2), Math.floor(target.pos.z + tmpA.z * 0.6));
  if (pitted) kb *= 0.35;
  target.hp = Math.max(0, target.hp - dmg);
  target.vel.x = tmpA.x * COMBAT.KB_H * kb;
  target.vel.z = tmpA.z * COMBAT.KB_H * kb;
  target.vel.y = Math.max(target.vel.y, COMBAT.KB_V * (guarded ? 0.6 : 1));
  target.onGround = false;
  target.hitstun = COMBAT.HITSTUN * kb;
  target.invuln = COMBAT.INVULN;
  target.hurtFlash = 0.22;
  target.lastDamage = now;
  target.stats.taken += dmg;
  attacker.stats.hits++;
  if (crit) attacker.stats.crits++;
  const result = { attacker, target, dmg, crit, guarded, ko: target.hp <= 0, dir: tmpA.clone() };
  attacker.onEvent("hit", result);
  return result;
}
