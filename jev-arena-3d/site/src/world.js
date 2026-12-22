// The arena: a floating island of blocks. World holds the cells and answers questions (what is
// solid, where is the void, what does a ray hit); WorldMesh turns cells into chunk meshes with
// baked ambient occlusion and rebuilds only the chunks a placed or broken block touched.
import * as THREE from "three";
import { WORLD } from "./config.js";
import { TILE, tileUV, rng } from "./textures.js";

export const B = {
  AIR: 0,
  GRASS: 1,
  DIRT: 2,
  STONE: 3,
  COBBLE: 4,
  PLANKS: 5,
  LOG: 6,
  LEAVES: 7,
  BRICKS: 8,
  SLAB_BRICK: 9,
  SLAB_PLANK: 10,
  GLOW: 11,
  WOOL_TEAL: 12,
  WOOL_JEV: 13,
  GOLD: 14,
  SAND: 15,
  DEEP: 16,
  FLOWER_RED: 17,
  FLOWER_YELLOW: 18,
  TALL_GRASS: 19,
  CORE: 20,
};

const T = TILE;
const all = (t) => ({ top: t, side: t, bottom: t });
export const DEF = [];
DEF[B.AIR] = { solid: false, name: "air" };
DEF[B.GRASS] = { solid: true, name: "grass", top: T.GRASS_TOP, side: T.GRASS_SIDE, bottom: T.DIRT };
DEF[B.DIRT] = { solid: true, name: "dirt", ...all(T.DIRT) };
DEF[B.STONE] = { solid: true, name: "stone", ...all(T.STONE) };
DEF[B.COBBLE] = { solid: true, name: "cobblestone", ...all(T.COBBLE) };
DEF[B.PLANKS] = { solid: true, name: "planks", ...all(T.PLANKS) };
DEF[B.LOG] = { solid: true, name: "log", top: T.LOG_TOP, side: T.LOG_SIDE, bottom: T.LOG_TOP };
DEF[B.LEAVES] = { solid: true, name: "leaves", ...all(T.LEAVES) };
DEF[B.BRICKS] = { solid: true, name: "stone bricks", ...all(T.BRICKS) };
DEF[B.SLAB_BRICK] = { solid: true, slab: true, name: "brick slab", ...all(T.BRICKS) };
DEF[B.SLAB_PLANK] = { solid: true, slab: true, name: "plank slab", ...all(T.PLANKS) };
DEF[B.GLOW] = { solid: true, name: "glowstone", ...all(T.GLOW) };
DEF[B.WOOL_TEAL] = { solid: true, name: "your block", ...all(T.WOOL_TEAL) };
DEF[B.WOOL_JEV] = { solid: true, name: "Jev block", ...all(T.WOOL_JEV) };
DEF[B.GOLD] = { solid: true, name: "gold", ...all(T.GOLD) };
DEF[B.SAND] = { solid: true, name: "sand", ...all(T.SAND) };
DEF[B.DEEP] = { solid: true, name: "deep stone", ...all(T.DEEP) };
DEF[B.FLOWER_RED] = { solid: false, cross: T.FLOWER_RED, name: "poppy" };
DEF[B.FLOWER_YELLOW] = { solid: false, cross: T.FLOWER_YELLOW, name: "dandelion" };
DEF[B.TALL_GRASS] = { solid: false, cross: T.TALL_GRASS, name: "grass" };
DEF[B.CORE] = { solid: true, name: "Jev core", ...all(T.CORE) };

export const CHUNK = 16;

export class World {
  constructor() {
    this.W = WORLD.W;
    this.H = WORLD.H;
    this.D = WORLD.D;
    this.data = new Uint8Array(this.W * this.H * this.D);
    this.ncx = Math.ceil(this.W / CHUNK);
    this.ncz = Math.ceil(this.D / CHUNK);
    this.dirty = new Set();
    this.initial = null;
    this.version = 0;
    this.spawns = null;
  }

  inside(x, y, z) {
    return x >= 0 && y >= 0 && z >= 0 && x < this.W && y < this.H && z < this.D;
  }

  get(x, y, z) {
    if (!this.inside(x, y, z)) return 0;
    return this.data[x + this.W * (z + this.D * y)];
  }

  set(x, y, z, id) {
    if (!this.inside(x, y, z)) return;
    this.data[x + this.W * (z + this.D * y)] = id;
    this.version++;
    const cx = Math.floor(x / CHUNK);
    const cz = Math.floor(z / CHUNK);
    this.dirty.add(cx + cz * this.ncx);
    // a face on the chunk border belongs to the neighbour chunk too (culling and AO)
    const lx = x - cx * CHUNK;
    const lz = z - cz * CHUNK;
    if (lx === 0 && cx > 0) this.dirty.add(cx - 1 + cz * this.ncx);
    if (lx === CHUNK - 1 && cx < this.ncx - 1) this.dirty.add(cx + 1 + cz * this.ncx);
    if (lz === 0 && cz > 0) this.dirty.add(cx + (cz - 1) * this.ncx);
    if (lz === CHUNK - 1 && cz < this.ncz - 1) this.dirty.add(cx + (cz + 1) * this.ncx);
  }

  solid(x, y, z) {
    const id = this.get(x, y, z);
    return id !== 0 && DEF[id].solid === true;
  }

  // the collision box height of a cell: 0 (free), 0.5 (slab) or 1
  height(x, y, z) {
    const id = this.get(x, y, z);
    if (!id || !DEF[id].solid) return 0;
    return DEF[id].slab ? 0.5 : 1;
  }

  breakable(x, y, z) {
    const id = this.get(x, y, z);
    return id !== 0 && y > WORLD.BASE_Y && DEF[id].solid;
  }

  reset() {
    this.data.set(this.initial);
    this.version++;
    for (let i = 0; i < this.ncx * this.ncz; i++) this.dirty.add(i);
  }

  // The top of the ground under (px, pz) at or below y, or null when the column is empty
  // for `depth` blocks (the void, or a drop too deep to take lightly).
  groundBelow(px, pz, y, depth = 4) {
    const x = Math.floor(px);
    const z = Math.floor(pz);
    const start = Math.min(this.H - 1, Math.floor(y + 0.01));
    for (let yy = start; yy >= Math.max(0, Math.floor(y) - depth); yy--) {
      const h = this.height(x, yy, z);
      if (h > 0 && yy + h <= y + 0.6) return yy + h;
    }
    return null;
  }

  isVoid(px, pz, y) {
    return this.groundBelow(px, pz, y, 4) === null;
  }

  // blocks along (dx, dz) until the ground gives out, up to `max`
  voidDistance(px, pz, y, dx, dz, max = 15) {
    const len = Math.hypot(dx, dz) || 1;
    const ux = dx / len;
    const uz = dz / len;
    for (let d = 0.5; d <= max; d += 0.5) {
      if (this.isVoid(px + ux * d, pz + uz * d, y)) return d;
    }
    return max;
  }

  // Amanatides-Woo walk through the cells; slabs are hit on their real half box.
  raycast(o, dir, maxDist) {
    let x = Math.floor(o.x);
    let y = Math.floor(o.y);
    let z = Math.floor(o.z);
    const sx = Math.sign(dir.x);
    const sy = Math.sign(dir.y);
    const sz = Math.sign(dir.z);
    const tdx = sx !== 0 ? Math.abs(1 / dir.x) : Infinity;
    const tdy = sy !== 0 ? Math.abs(1 / dir.y) : Infinity;
    const tdz = sz !== 0 ? Math.abs(1 / dir.z) : Infinity;
    let tmx = sx > 0 ? (x + 1 - o.x) * tdx : sx < 0 ? (o.x - x) * tdx : Infinity;
    let tmy = sy > 0 ? (y + 1 - o.y) * tdy : sy < 0 ? (o.y - y) * tdy : Infinity;
    let tmz = sz > 0 ? (z + 1 - o.z) * tdz : sz < 0 ? (o.z - z) * tdz : Infinity;
    let t = 0;
    let nx = 0;
    let ny = 0;
    let nz = 0;
    for (let guard = 0; guard < 256 && t <= maxDist; guard++) {
      const id = this.get(x, y, z);
      if (id && DEF[id].solid) {
        if (!DEF[id].slab) return { x, y, z, nx, ny, nz, t, id };
        const hit = rayBox(o, dir, x, y, z, x + 1, y + 0.5, z + 1);
        if (hit && hit.t <= maxDist) return { x, y, z, nx: hit.nx, ny: hit.ny, nz: hit.nz, t: hit.t, id };
      }
      if (tmx < tmy && tmx < tmz) {
        x += sx;
        t = tmx;
        tmx += tdx;
        nx = -sx;
        ny = 0;
        nz = 0;
      } else if (tmy < tmz) {
        y += sy;
        t = tmy;
        tmy += tdy;
        nx = 0;
        ny = -sy;
        nz = 0;
      } else {
        z += sz;
        t = tmz;
        tmz += tdz;
        nx = 0;
        ny = 0;
        nz = -sz;
      }
      if (y < -1 || y > this.H + 1) break;
    }
    return null;
  }

  lineOfSight(a, b) {
    const dir = new THREE.Vector3().subVectors(b, a);
    const dist = dir.length();
    if (dist < 1e-6) return true;
    dir.divideScalar(dist);
    const hit = this.raycast(a, dir, dist);
    return !hit || hit.t >= dist - 0.05;
  }

  // ------------------------------------------------------------ the arena

  generate(seed) {
    const W = this.W;
    const D = this.D;
    const C = WORLD.CENTER;
    const G = WORLD.GROUND - 1; // y of the grass layer
    const r = rng(seed);
    const a = r() * 6.28;
    const b = r() * 6.28;
    const c = r() * 6.28;
    const hash = (x, z) => {
      const k = Math.min(x + z * W, W - 1 - x + (D - 1 - z) * W);
      return rng(seed * 131 + k * 7)();
    };
    this.data.fill(0);
    const land = new Uint8Array(W * D);
    for (let z = 0; z < D; z++) {
      for (let x = 0; x < W; x++) {
        const dx = x + 0.5 - C;
        const dz = z + 0.5 - C;
        const th = Math.atan2(dz, dx);
        // only even harmonics: the island is the same seen from either spawn
        const R = 15.1 + 0.9 * Math.sin(2 * th + a) + 0.6 * Math.sin(4 * th + b) + 0.35 * Math.sin(6 * th + c);
        const d = Math.hypot(dx, dz) + (hash(x, z) - 0.5) * 0.9;
        if (d > R) continue;
        land[x + z * W] = 1;
        const t = d / R;
        const depth = Math.min(G, 3 + Math.floor((1 - t * t) * 8 + hash(x, z) * 2));
        for (let y = G - depth + 1; y <= G; y++) {
          let id = B.STONE;
          if (y === G) id = B.GRASS;
          else if (y >= G - 2) id = B.DIRT;
          else if (y <= G - depth + 2) id = B.DEEP;
          this.data[x + W * (z + D * y)] = id;
        }
      }
    }
    const put = (x, y, z, id) => {
      if (this.inside(x, y, z)) this.data[x + W * (z + D * y)] = id;
    };
    // everything below is placed with its mirror (x, z) -> (W-1-x, D-1-z)
    const sym = (x, y, z, id) => {
      put(x, y, z, id);
      put(W - 1 - x, y, D - 1 - z, id);
    };
    const box = (x0, y0, z0, x1, y1, z1, id) => {
      for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) sym(x, y, z, id);
    };
    const Y = WORLD.GROUND; // first free layer

    // centre platform: stone bricks with slab ramps on every side and a glowing core
    box(17, Y, 17, 22, Y, 22, B.BRICKS);
    for (let i = 17; i <= 22; i++) {
      sym(i, Y, 16, B.SLAB_BRICK);
      sym(16, Y, i, B.SLAB_BRICK);
    }
    sym(19, Y, 19, B.CORE);
    sym(20, Y, 19, B.CORE);
    sym(17, Y, 17, B.GLOW);
    sym(22, Y, 17, B.GLOW);

    // four trees
    const tree = (tx, tz) => {
      for (let y = Y; y < Y + 4; y++) sym(tx, y, tz, B.LOG);
      for (let dz = -2; dz <= 2; dz++) {
        for (let dx = -2; dx <= 2; dx++) {
          if (Math.abs(dx) === 2 && Math.abs(dz) === 2) continue;
          if (dx === 0 && dz === 0) continue;
          sym(tx + dx, Y + 3, tz + dz, B.LEAVES);
        }
      }
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) sym(tx + dx, Y + 4, tz + dz, B.LEAVES);
      for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) sym(tx + dx, Y + 5, tz + dz, B.LEAVES);
    };
    tree(13, 13);
    tree(26, 13);

    // cover walls, two blocks high, with a gap to peek through
    box(11, Y, 18, 11, Y + 1, 21, B.COBBLE);
    sym(11, Y + 1, 19, B.AIR);
    sym(10, Y, 18, B.COBBLE);
    sym(10, Y, 21, B.COBBLE);

    // terraces by the edge: height to fight for, right next to the void
    box(6, Y, 16, 8, Y, 23, B.PLANKS);
    box(6, Y + 1, 18, 7, Y + 1, 21, B.PLANKS);
    for (let z = 16; z <= 23; z++) sym(9, Y, z, B.SLAB_PLANK);
    for (let z = 18; z <= 21; z++) sym(8, Y + 1, z, B.SLAB_PLANK);
    sym(6, Y + 2, 18, B.GOLD);
    sym(6, Y + 2, 21, B.GOLD);

    // spawn pads
    box(19, G, 10, 20, G, 11, B.WOOL_TEAL);
    for (let z = 28; z <= 29; z++) for (let x = 19; x <= 20; x++) put(x, G, z, B.WOOL_JEV);

    // sand paths and flowers
    for (let z = 0; z < D; z++) {
      for (let x = 0; x < W; x++) {
        if (!land[x + z * W]) continue;
        if (this.get(x, G, z) !== B.GRASS || this.get(x, Y, z) !== 0) continue;
        const h = hash(x, z);
        const dx = x + 0.5 - WORLD.CENTER;
        const dz = z + 0.5 - WORLD.CENTER;
        const lane = Math.abs(dx) < 1.2 && Math.abs(dz) > 4;
        if (lane && h < 0.55) {
          put(x, G, z, B.SAND);
          continue;
        }
        const nearSpawn = Math.abs(dx) < 3 && Math.abs(Math.abs(dz) - 9) < 3;
        if (nearSpawn || lane) continue;
        if (h > 0.93) put(x, Y, z, h > 0.975 ? B.FLOWER_RED : h > 0.955 ? B.FLOWER_YELLOW : B.TALL_GRASS);
        else if (h > 0.86) put(x, Y, z, B.TALL_GRASS);
      }
    }
    this.initial = this.data.slice();
    this.spawns = {
      you: new THREE.Vector3(20, Y, 11),
      jev: new THREE.Vector3(20, Y, 29),
    };
    for (let i = 0; i < this.ncx * this.ncz; i++) this.dirty.add(i);
    this.version++;
  }
}

function rayBox(o, d, x0, y0, z0, x1, y1, z1) {
  let tmin = -Infinity;
  let tmax = Infinity;
  let n = [0, 0, 0];
  const lo = [x0, y0, z0];
  const hi = [x1, y1, z1];
  const oo = [o.x, o.y, o.z];
  const dd = [d.x, d.y, d.z];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(dd[i]) < 1e-9) {
      if (oo[i] < lo[i] || oo[i] > hi[i]) return null;
      continue;
    }
    let t1 = (lo[i] - oo[i]) / dd[i];
    let t2 = (hi[i] - oo[i]) / dd[i];
    let s = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      s = 1;
    }
    if (t1 > tmin) {
      tmin = t1;
      n = [0, 0, 0];
      n[i] = s;
    }
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }
  if (tmax < 0) return null;
  return { t: Math.max(0, tmin), nx: n[0], ny: n[1], nz: n[2] };
}

// ---------------------------------------------------------------- meshing

// For each face: normal, then corners bottom-left, bottom-right, top-right, top-left as seen
// from outside (counter-clockwise).
const FACES = [
  { n: [1, 0, 0], c: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]], kind: "side" },
  { n: [-1, 0, 0], c: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]], kind: "side" },
  { n: [0, 1, 0], c: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]], kind: "top" },
  { n: [0, -1, 0], c: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], kind: "bottom" },
  { n: [0, 0, 1], c: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]], kind: "side" },
  { n: [0, 0, -1], c: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]], kind: "side" },
];
const AO = [0.42, 0.6, 0.8, 1.0];
const SHADE = { top: 1.0, bottom: 0.72, side: 0.94 };

function occludes(world, x, y, z) {
  const id = world.get(x, y, z);
  return id !== 0 && DEF[id].solid && !DEF[id].slab;
}

function buildChunk(world, cx, cz) {
  const pos = [];
  const nor = [];
  const uv = [];
  const col = [];
  const idx = [];
  const cpos = [];
  const cnor = [];
  const cuv = [];
  const ccol = [];
  const cidx = [];
  const x0 = cx * CHUNK;
  const z0 = cz * CHUNK;
  const x1 = Math.min(world.W, x0 + CHUNK);
  const z1 = Math.min(world.D, z0 + CHUNK);
  for (let y = 0; y < world.H; y++) {
    for (let z = z0; z < z1; z++) {
      for (let x = x0; x < x1; x++) {
        const id = world.get(x, y, z);
        if (!id) continue;
        const def = DEF[id];
        if (def.cross !== undefined) {
          const [u0, v0, u1, v1] = tileUV(def.cross);
          const h = 0.95;
          const quads = [
            [[0.15, 0, 0.15], [0.85, 0, 0.85]],
            [[0.85, 0, 0.15], [0.15, 0, 0.85]],
          ];
          for (const [p, q] of quads) {
            const base = cpos.length / 3;
            cpos.push(x + p[0], y, z + p[2], x + q[0], y, z + q[2], x + q[0], y + h, z + q[2], x + p[0], y + h, z + p[2]);
            for (let k = 0; k < 4; k++) {
              cnor.push(0, 1, 0);
              ccol.push(1, 1, 1);
            }
            cuv.push(u0, v0, u1, v0, u1, v1, u0, v1);
            cidx.push(base, base + 1, base + 2, base, base + 2, base + 3);
          }
          continue;
        }
        const slab = !!def.slab;
        for (let f = 0; f < 6; f++) {
          const F = FACES[f];
          const nx = x + F.n[0];
          const ny = y + F.n[1];
          const nz = z + F.n[2];
          const nid = world.get(nx, ny, nz);
          const ndef = DEF[nid];
          let visible = !(nid && ndef.solid && !ndef.slab);
          if (slab && F.kind === "top") visible = true;
          if (!slab && F.kind === "top" && nid && ndef.slab) visible = false;
          if (!visible) continue;
          const tile = F.kind === "top" ? def.top : F.kind === "bottom" ? def.bottom : def.side;
          const [u0, v0, u1, v1] = tileUV(tile, 0, slab && F.kind === "side" ? 0.5 : 1);
          const hy = slab ? 0.5 : 1;
          const base = pos.length / 3;
          const ao = [];
          // the axes of the face plane (the ones the normal does not use)
          const axis = F.n[0] !== 0 ? 0 : F.n[1] !== 0 ? 1 : 2;
          const ia = axis === 0 ? 1 : 0;
          const ib = axis === 2 ? 1 : 2;
          for (let k = 0; k < 4; k++) {
            const c = F.c[k];
            pos.push(x + c[0], y + c[1] * hy, z + c[2]);
            nor.push(F.n[0], F.n[1], F.n[2]);
            const s = [nx, ny, nz];
            const cc = [c[0], c[1], c[2]];
            const da = cc[ia] ? 1 : -1;
            const db = cc[ib] ? 1 : -1;
            const p1 = s.slice();
            p1[ia] += da;
            const p2 = s.slice();
            p2[ib] += db;
            const p3 = s.slice();
            p3[ia] += da;
            p3[ib] += db;
            // a slab top sits mid-cell: its neighbours in the same layer shade it
            if (slab && F.kind === "top") {
              p1[1] -= 1;
              p2[1] -= 1;
              p3[1] -= 1;
            }
            const o1 = occludes(world, p1[0], p1[1], p1[2]) ? 1 : 0;
            const o2 = occludes(world, p2[0], p2[1], p2[2]) ? 1 : 0;
            const o3 = occludes(world, p3[0], p3[1], p3[2]) ? 1 : 0;
            const level = o1 && o2 ? 0 : 3 - (o1 + o2 + o3);
            ao.push(level);
            const b = AO[level] * SHADE[F.kind];
            col.push(b, b, b);
          }
          uv.push(u0, v0, u1, v0, u1, v1, u0, v1);
          if (ao[0] + ao[2] < ao[1] + ao[3]) idx.push(base, base + 1, base + 3, base + 1, base + 2, base + 3);
          else idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
        }
      }
    }
  }
  const make = (p, n, u, c, i) => {
    if (!i.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(n, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(u, 2));
    g.setAttribute("color", new THREE.Float32BufferAttribute(c, 3));
    g.setIndex(i);
    g.computeBoundingSphere();
    return g;
  };
  return { solid: make(pos, nor, uv, col, idx), cross: make(cpos, cnor, cuv, ccol, cidx) };
}

export class WorldMesh {
  constructor(world, atlas, parent) {
    this.world = world;
    this.parent = parent;
    this.material = new THREE.MeshLambertMaterial({
      map: atlas.map,
      emissiveMap: atlas.glowMap,
      emissive: 0xffffff,
      emissiveIntensity: 1.0,
      vertexColors: true,
    });
    this.crossMaterial = new THREE.MeshLambertMaterial({
      map: atlas.map,
      vertexColors: true,
      alphaTest: 0.5,
      side: THREE.DoubleSide,
    });
    this.chunks = new Map();
  }

  update() {
    if (!this.world.dirty.size) return 0;
    let n = 0;
    for (const key of this.world.dirty) {
      this.build(key);
      n++;
    }
    this.world.dirty.clear();
    return n;
  }

  build(key) {
    const old = this.chunks.get(key);
    if (old) {
      for (const m of old) {
        this.parent.remove(m);
        m.geometry.dispose();
      }
    }
    const cx = key % this.world.ncx;
    const cz = Math.floor(key / this.world.ncx);
    const { solid, cross } = buildChunk(this.world, cx, cz);
    const meshes = [];
    if (solid) {
      const m = new THREE.Mesh(solid, this.material);
      m.castShadow = true;
      m.receiveShadow = true;
      m.name = "chunk";
      meshes.push(m);
    }
    if (cross) {
      const m = new THREE.Mesh(cross, this.crossMaterial);
      m.receiveShadow = true;
      m.name = "plants";
      meshes.push(m);
    }
    for (const m of meshes) this.parent.add(m);
    this.chunks.set(key, meshes);
  }
}

// A small standalone island for the scenery around the arena (not part of the playfield).
export function buildIslet(atlas, material, seed, radius) {
  const tiny = new World();
  tiny.W = radius * 2 + 4;
  tiny.D = radius * 2 + 4;
  tiny.H = radius + 8;
  tiny.data = new Uint8Array(tiny.W * tiny.H * tiny.D);
  tiny.ncx = Math.ceil(tiny.W / CHUNK);
  tiny.ncz = Math.ceil(tiny.D / CHUNK);
  const r = rng(seed);
  const c = tiny.W / 2;
  const top = tiny.H - 3;
  for (let z = 0; z < tiny.D; z++) {
    for (let x = 0; x < tiny.W; x++) {
      const d = Math.hypot(x + 0.5 - c, z + 0.5 - c) + r() * 0.8;
      if (d > radius) continue;
      const depth = 1 + Math.floor((1 - d / radius) * radius * 1.2 + r() * 1.5);
      for (let y = top - depth; y <= top; y++) {
        tiny.data[x + tiny.W * (z + tiny.D * y)] = y === top ? B.GRASS : y > top - 2 ? B.DIRT : B.STONE;
      }
    }
  }
  if (radius >= 3) {
    const tx = Math.floor(c);
    const tz = Math.floor(c);
    for (let y = top + 1; y <= top + 3; y++) tiny.data[tx + tiny.W * (tz + tiny.D * y)] = B.LOG;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      tiny.data[tx + dx + tiny.W * (tz + dz + tiny.D * (top + 3))] = dx || dz ? B.LEAVES : B.LOG;
      if (Math.abs(dx) + Math.abs(dz) < 2) tiny.data[tx + dx + tiny.W * (tz + dz + tiny.D * (top + 4))] = B.LEAVES;
    }
  }
  const group = new THREE.Group();
  for (let cz = 0; cz < tiny.ncz; cz++) {
    for (let cx = 0; cx < tiny.ncx; cx++) {
      const { solid } = buildChunk(tiny, cx, cz);
      if (solid) group.add(new THREE.Mesh(solid, material));
    }
  }
  group.position.set(-c, -top - 1, -c);
  const holder = new THREE.Group();
  holder.add(group);
  void atlas;
  return holder;
}
