// Every texture of the game is painted here in code: block tiles in one padded atlas, the
// fighters' skins and a 5x7 pixel font for titles. No image files, no network.
import * as THREE from "three";

export function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hex(c) {
  const v = parseInt(c.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function pick(r, list) {
  return list[Math.floor(r() * list.length) % list.length];
}

// ---------------------------------------------------------------- block tiles

export const TILE = {
  GRASS_TOP: 0,
  GRASS_SIDE: 1,
  DIRT: 2,
  STONE: 3,
  COBBLE: 4,
  PLANKS: 5,
  LOG_SIDE: 6,
  LOG_TOP: 7,
  LEAVES: 8,
  BRICKS: 9,
  GLOW: 10,
  WOOL_TEAL: 11,
  WOOL_JEV: 12,
  GOLD: 13,
  SAND: 14,
  DEEP: 15,
  FLOWER_RED: 16,
  FLOWER_YELLOW: 17,
  TALL_GRASS: 18,
  CORE: 19,
};

const TS = 16;
const PAD = 8;
const STRIDE = TS + PAD * 2;
const COLS = 8;
const ROWS = 3;
export const ATLAS_W = COLS * STRIDE;
export const ATLAS_H = ROWS * STRIDE;

// A tile painter fills a 16x16 grid of [r, g, b, a]; `glow` marks pixels that light up.
function tilePainters() {
  const P = {};
  P[TILE.GRASS_TOP] = (r, put) => {
    const pal = ["#5b9e36", "#63a83b", "#6db443", "#56952f", "#68ad3f"];
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) put(x, y, r() < 0.06 ? "#86c95a" : pick(r, pal));
  };
  P[TILE.DIRT] = (r, put) => {
    const pal = ["#7b5433", "#86603b", "#6f4a2c", "#916842", "#7f5736"];
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) put(x, y, r() < 0.07 ? "#5a3b22" : pick(r, pal));
  };
  P[TILE.GRASS_SIDE] = (r, put) => {
    P[TILE.DIRT](r, put);
    const pal = ["#5b9e36", "#63a83b", "#6db443", "#56952f"];
    for (let x = 0; x < TS; x++) {
      const depth = 3 + (r() < 0.55 ? 1 : 0) + (r() < 0.2 ? 1 : 0);
      for (let y = 0; y < depth; y++) put(x, y, pick(r, pal));
      if (r() < 0.3) put(x, depth, "#4c8a2b");
    }
  };
  P[TILE.STONE] = (r, put) => {
    const pal = ["#7f7f7f", "#878787", "#777777", "#8f8f8f", "#828282"];
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) put(x, y, pick(r, pal));
    for (let i = 0; i < 5; i++) {
      let x = Math.floor(r() * TS);
      let y = Math.floor(r() * TS);
      for (let s = 0; s < 4; s++) {
        put(x, y, "#666666");
        x = (x + (r() < 0.5 ? 1 : 0)) % TS;
        y = (y + (r() < 0.6 ? 1 : 0)) % TS;
      }
    }
  };
  P[TILE.DEEP] = (r, put) => {
    const pal = ["#4b4b55", "#55555f", "#41414a", "#5c5c66"];
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) put(x, y, r() < 0.05 ? "#35353d" : pick(r, pal));
  };
  P[TILE.COBBLE] = (r, put) => {
    const seeds = [];
    for (let i = 0; i < 8; i++) seeds.push([r() * TS, r() * TS, pick(r, ["#8a8a8a", "#7a7a7a", "#969696", "#707070", "#828282"])]);
    for (let y = 0; y < TS; y++) {
      for (let x = 0; x < TS; x++) {
        let d1 = 1e9;
        let d2 = 1e9;
        let col = "#808080";
        let sx = 0;
        let sy = 0;
        for (const [px, py, c] of seeds) {
          let dx = Math.abs(x + 0.5 - px);
          let dy = Math.abs(y + 0.5 - py);
          dx = Math.min(dx, TS - dx);
          dy = Math.min(dy, TS - dy);
          const d = Math.sqrt(dx * dx + dy * dy);
          if (d < d1) {
            d2 = d1;
            d1 = d;
            col = c;
            sx = x + 0.5 - px;
            sy = y + 0.5 - py;
          } else if (d < d2) d2 = d;
        }
        if (d2 - d1 < 1.1) put(x, y, "#4d4d4d");
        else if (sx < -1 && sy < -1 && r() < 0.5) put(x, y, "#a3a3a3");
        else put(x, y, r() < 0.12 ? "#6a6a6a" : col);
      }
    }
  };
  P[TILE.PLANKS] = (r, put) => {
    for (let b = 0; b < 4; b++) {
      const base = pick(r, ["#b08a52", "#a47f49", "#9c7745", "#b8925a"]);
      const seam = 2 + Math.floor(r() * 12);
      for (let y = b * 4; y < b * 4 + 4; y++) {
        for (let x = 0; x < TS; x++) {
          let c = r() < 0.15 ? "#a07a45" : base;
          if (y === b * 4 + 3) c = "#6e5230";
          if (x === (seam + (b % 2) * 7) % TS && y !== b * 4 + 3) c = "#7a5a35";
          put(x, y, c);
        }
      }
    }
  };
  P[TILE.LOG_SIDE] = (r, put) => {
    const pal = ["#5a4026", "#664a2c", "#4c3520", "#735433"];
    const colBase = [];
    for (let x = 0; x < TS; x++) colBase.push(pick(r, pal));
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) put(x, y, r() < 0.2 ? pick(r, pal) : colBase[x]);
    for (let i = 0; i < 3; i++) {
      const x = Math.floor(r() * TS);
      for (let y = 0; y < TS; y++) if (r() < 0.8) put(x, y, "#3f2b18");
    }
  };
  P[TILE.LOG_TOP] = (r, put) => {
    for (let y = 0; y < TS; y++) {
      for (let x = 0; x < TS; x++) {
        const d = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
        let c = Math.floor(d) % 2 === 0 ? "#b99560" : "#a07c4b";
        if (d >= 7) c = pick(r, ["#5a4026", "#664a2c"]);
        put(x, y, r() < 0.08 ? "#8d6a3e" : c);
      }
    }
  };
  P[TILE.LEAVES] = (r, put) => {
    const pal = ["#2e7a2f", "#358a36", "#26682a", "#3f9a3f", "#2a722c"];
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) put(x, y, r() < 0.09 ? "#1a4a1d" : r() < 0.05 ? "#58b04f" : pick(r, pal));
  };
  P[TILE.BRICKS] = (r, put) => {
    for (let y = 0; y < TS; y++) {
      for (let x = 0; x < TS; x++) {
        const row = Math.floor(y / 4);
        const off = row % 2 ? 4 : 0;
        const bx = (x + off) % 8;
        const by = y % 4;
        let c = pick(r, ["#8d8d8d", "#858585", "#7c7c7c", "#888888"]);
        if (by === 3 || bx === 7) c = "#5c5c5c";
        else if (by === 0 && r() < 0.6) c = "#9e9e9e";
        put(x, y, c);
      }
    }
  };
  P[TILE.GLOW] = (r, put, glow) => {
    for (let y = 0; y < TS; y++) {
      for (let x = 0; x < TS; x++) {
        const cell = ((Math.floor(x / 4) + Math.floor(y / 4)) % 2) === 0;
        const c = r() < 0.15 ? "#fff1b8" : cell ? pick(r, ["#ffd36b", "#ffe08a"]) : pick(r, ["#f6b84a", "#e89d3a"]);
        put(x, y, x === 0 || y === 0 || x === 15 || y === 15 ? "#c9822c" : c);
        glow(x, y, 1);
      }
    }
  };
  const wool = (base, dark, light) => (r, put) => {
    for (let y = 0; y < TS; y++) {
      for (let x = 0; x < TS; x++) {
        const weave = (x + y) % 4 < 2;
        put(x, y, r() < 0.1 ? dark : r() < 0.08 ? light : weave ? base : pick(r, [base, dark]));
      }
    }
  };
  P[TILE.WOOL_TEAL] = wool("#1fb5a5", "#189c8f", "#3fd3c2");
  P[TILE.WOOL_JEV] = wool("#7c3aed", "#6424d0", "#9c6cf5");
  P[TILE.GOLD] = (r, put) => {
    for (let y = 0; y < TS; y++) {
      for (let x = 0; x < TS; x++) {
        let c = pick(r, ["#f5c542", "#f0bb35", "#f8cd52"]);
        if (Math.abs(x - y) < 2 || Math.abs(x - y - 6) < 1) c = "#ffe680";
        if (x === 15 || y === 15) c = "#c99a1e";
        if (x === 0 || y === 0) c = "#ffdf70";
        put(x, y, c);
      }
    }
  };
  P[TILE.SAND] = (r, put) => {
    const pal = ["#dccf93", "#e4d8a1", "#d2c483", "#e9dfad"];
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) put(x, y, pick(r, pal));
  };
  P[TILE.CORE] = (r, put, glow) => {
    for (let y = 0; y < TS; y++) {
      for (let x = 0; x < TS; x++) {
        let c = pick(r, ["#1c1330", "#221838", "#181028"]);
        const cx = Math.abs(x - 7.5);
        const cy = Math.abs(y - 7.5);
        const ring = Math.abs(cx + cy - 5.5) < 0.6;
        const cross = (x === 7 || x === 8) && (y < 3 || y > 12);
        const cross2 = (y === 7 || y === 8) && (x < 3 || x > 12);
        if (ring || cross || cross2) {
          c = "#8b5cf6";
          glow(x, y, 0.9);
        }
        if (cx + cy < 2) {
          c = "#c4b5fd";
          glow(x, y, 1);
        }
        put(x, y, c);
      }
    }
  };
  P[TILE.FLOWER_RED] = (r, put) => {
    for (let y = 7; y < TS; y++) put(7 + (y > 11 ? 1 : 0), y, "#3f8f2f");
    put(5, 11, "#4fa33a");
    put(6, 11, "#3f8f2f");
    put(9, 12, "#4fa33a");
    put(10, 12, "#3f8f2f");
    const petals = [[6, 4], [7, 3], [8, 3], [9, 4], [6, 5], [9, 5], [7, 6], [8, 6], [5, 5], [10, 5], [7, 4], [8, 4]];
    for (const [x, y] of petals) put(x, y, r() < 0.5 ? "#e53935" : "#ff5a4e");
    put(7, 5, "#ffd54f");
    put(8, 5, "#ffca28");
  };
  P[TILE.FLOWER_YELLOW] = (r, put) => {
    for (let y = 8; y < TS; y++) put(8, y, "#3f8f2f");
    put(6, 12, "#4fa33a");
    put(7, 12, "#3f8f2f");
    put(9, 13, "#4fa33a");
    for (let y = 4; y < 8; y++) for (let x = 6; x < 11; x++) if (Math.hypot(x - 8, y - 5.8) < 2.3) put(x, y, r() < 0.5 ? "#ffd23f" : "#ffe36e");
    put(8, 6, "#f0a818");
  };
  P[TILE.TALL_GRASS] = (r, put) => {
    for (let i = 0; i < 7; i++) {
      let x = 1 + Math.floor(r() * 14);
      const h = 6 + Math.floor(r() * 8);
      const lean = r() < 0.5 ? -1 : 1;
      const col = pick(r, ["#5aa336", "#4c8f2d", "#6cb946", "#3f7d26"]);
      for (let k = 0; k < h; k++) {
        const y = TS - 1 - k;
        if (k > h * 0.6 && r() < 0.5) x = Math.max(0, Math.min(15, x + lean));
        put(x, y, col);
      }
    }
  };
  return P;
}

export function makeAtlas() {
  const canvas = document.createElement("canvas");
  canvas.width = ATLAS_W;
  canvas.height = ATLAS_H;
  const ctx = canvas.getContext("2d");
  const glowCanvas = document.createElement("canvas");
  glowCanvas.width = ATLAS_W;
  glowCanvas.height = ATLAS_H;
  const gctx = glowCanvas.getContext("2d");
  gctx.fillStyle = "#000";
  gctx.fillRect(0, 0, ATLAS_W, ATLAS_H);
  const painters = tilePainters();
  const avg = {};
  for (const [key, id] of Object.entries(TILE)) {
    const img = ctx.createImageData(TS, TS);
    const gimg = gctx.createImageData(TS, TS);
    const glowK = new Float32Array(TS * TS);
    const r = rng(1000 + id * 7919);
    const put = (x, y, c) => {
      if (x < 0 || y < 0 || x >= TS || y >= TS) return;
      const [cr, cg, cb] = hex(c);
      const o = (y * TS + x) * 4;
      img.data[o] = cr;
      img.data[o + 1] = cg;
      img.data[o + 2] = cb;
      img.data[o + 3] = 255;
    };
    const glow = (x, y, k) => {
      if (x >= 0 && y >= 0 && x < TS && y < TS) glowK[y * TS + x] = k;
    };
    painters[id](r, put, glow);
    // the glow map holds only the lit pixels, in the tile's final colours
    for (let i = 0; i < TS * TS; i++) {
      const o = i * 4;
      gimg.data[o] = img.data[o] * glowK[i];
      gimg.data[o + 1] = img.data[o + 1] * glowK[i];
      gimg.data[o + 2] = img.data[o + 2] * glowK[i];
      gimg.data[o + 3] = 255;
    }
    const col = id % COLS;
    const row = Math.floor(id / COLS);
    const ox = col * STRIDE;
    const oy = row * STRIDE;
    // pad: repeat the edge pixels outward so mipmaps and filtering never bleed another tile in
    const padded = ctx.createImageData(STRIDE, STRIDE);
    const gpadded = gctx.createImageData(STRIDE, STRIDE);
    let sr = 0;
    let sg = 0;
    let sb = 0;
    let n = 0;
    for (let y = 0; y < STRIDE; y++) {
      for (let x = 0; x < STRIDE; x++) {
        const sx = Math.min(TS - 1, Math.max(0, x - PAD));
        const sy = Math.min(TS - 1, Math.max(0, y - PAD));
        const so = (sy * TS + sx) * 4;
        const o = (y * STRIDE + x) * 4;
        for (let k = 0; k < 4; k++) {
          padded.data[o + k] = img.data[so + k];
          gpadded.data[o + k] = k === 3 ? 255 : gimg.data[so + k];
        }
      }
    }
    for (let i = 0; i < TS * TS; i++) {
      if (img.data[i * 4 + 3] > 0) {
        sr += img.data[i * 4];
        sg += img.data[i * 4 + 1];
        sb += img.data[i * 4 + 2];
        n++;
      }
    }
    avg[id] = n ? new THREE.Color(sr / n / 255, sg / n / 255, sb / n / 255) : new THREE.Color(0.5, 0.5, 0.5);
    ctx.putImageData(padded, ox, oy);
    gctx.putImageData(gpadded, ox, oy);
    void key;
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.magFilter = THREE.NearestFilter;
  map.minFilter = THREE.NearestMipmapLinearFilter;
  map.anisotropy = 4;
  const glowMap = new THREE.CanvasTexture(glowCanvas);
  glowMap.colorSpace = THREE.SRGBColorSpace;
  glowMap.magFilter = THREE.NearestFilter;
  glowMap.minFilter = THREE.NearestMipmapLinearFilter;
  return { map, glowMap, canvas, avg };
}

// UV rectangle of a tile: [u0, v0, u1, v1] with v up (three's flipY)
export function tileUV(id, vFrom = 0, vTo = 1) {
  const col = id % COLS;
  const row = Math.floor(id / COLS);
  const u0 = (col * STRIDE + PAD) / ATLAS_W;
  const u1 = (col * STRIDE + PAD + TS) / ATLAS_W;
  const top = 1 - (row * STRIDE + PAD) / ATLAS_H;
  const bottom = 1 - (row * STRIDE + PAD + TS) / ATLAS_H;
  return [u0, bottom + (top - bottom) * vFrom, u1, bottom + (top - bottom) * vTo];
}

// ---------------------------------------------------------------- fighter skins (64x64)

// Regions of a box of w x h x d pixels whose unwrap starts at (u, v), in the classic block
// character layout: top, bottom, right, front, left, back.
function regions(u, v, w, h, d) {
  return {
    top: [u + d, v, w, d],
    bottom: [u + d + w, v, w, d],
    right: [u, v + d, d, h],
    front: [u + d, v + d, w, h],
    left: [u + d + w, v + d, d, h],
    back: [u + d + d + w, v + d, w, h],
  };
}

export const SKIN_PARTS = {
  head: { u: 0, v: 0, w: 8, h: 8, d: 8 },
  body: { u: 16, v: 16, w: 8, h: 12, d: 4 },
  armR: { u: 40, v: 16, w: 4, h: 12, d: 4 },
  armL: { u: 32, v: 48, w: 4, h: 12, d: 4 },
  legR: { u: 0, v: 16, w: 4, h: 12, d: 4 },
  legL: { u: 16, v: 48, w: 4, h: 12, d: 4 },
};

// Map a BoxGeometry (+x, -x, +y, -y, +z, -z) onto the skin; the model faces +z, so its right is -x.
export function skinUV(geometry, part) {
  const R = regions(part.u, part.v, part.w, part.h, part.d);
  const order = [R.left, R.right, R.top, R.bottom, R.front, R.back];
  const uv = geometry.attributes.uv;
  for (let f = 0; f < 6; f++) {
    const [x, y, w, h] = order[f];
    const u0 = x / 64;
    const u1 = (x + w) / 64;
    const vt = 1 - y / 64;
    const vb = 1 - (y + h) / 64;
    const i = f * 4;
    uv.setXY(i, u0, vt);
    uv.setXY(i + 1, u1, vt);
    uv.setXY(i + 2, u0, vb);
    uv.setXY(i + 3, u1, vb);
  }
  uv.needsUpdate = true;
}

function paintSkin(design, seed) {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  const glowCanvas = document.createElement("canvas");
  glowCanvas.width = 64;
  glowCanvas.height = 64;
  const gctx = glowCanvas.getContext("2d");
  gctx.fillStyle = "#000";
  gctx.fillRect(0, 0, 64, 64);
  const r = rng(seed);
  for (const [name, part] of Object.entries(SKIN_PARTS)) {
    const R = regions(part.u, part.v, part.w, part.h, part.d);
    for (const [face, [rx, ry, rw, rh]] of Object.entries(R)) {
      for (let y = 0; y < rh; y++) {
        for (let x = 0; x < rw; x++) {
          const out = design(name, face, x, y, rw, rh, r);
          const color = Array.isArray(out) ? out[0] : out;
          ctx.fillStyle = color;
          ctx.fillRect(rx + x, ry + y, 1, 1);
          if (Array.isArray(out) && out[1]) {
            gctx.fillStyle = color;
            gctx.fillRect(rx + x, ry + y, 1, 1);
          }
        }
      }
    }
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.magFilter = THREE.NearestFilter;
  map.minFilter = THREE.NearestFilter;
  map.generateMipmaps = false;
  const glowMap = new THREE.CanvasTexture(glowCanvas);
  glowMap.colorSpace = THREE.SRGBColorSpace;
  glowMap.magFilter = THREE.NearestFilter;
  glowMap.minFilter = THREE.NearestFilter;
  glowMap.generateMipmaps = false;
  return { map, glowMap, canvas };
}

function jitter(r, a, b, p = 0.25) {
  return r() < p ? b : a;
}

// Jev: a violet fighting robot with a dark visor and cyan eyes.
export function jevSkin(variant = 0) {
  const V = variant
    ? { main: "#f97316", light: "#fdba74", dark: "#9a3412", eye: "#fde68a" }
    : { main: "#7c3aed", light: "#a78bfa", dark: "#4c1d95", eye: "#67e8f9" };
  return paintSkin((part, face, x, y, w, h, r) => {
    const graph = jitter(r, "#2a2340", "#302849", 0.2);
    if (part === "head") {
      if (face === "front") {
        if (y >= 2 && y <= 5 && x >= 1 && x <= 6) {
          if (y >= 3 && y <= 4 && (x === 1 || x === 2 || x === 5 || x === 6)) return [V.eye, true];
          return "#140c24";
        }
        if (y === 6 && x >= 2 && x <= 5) return x % 2 ? V.dark : "#1c1330";
        return jitter(r, V.main, V.light, y < 2 ? 0.25 : 0.08);
      }
      if (face === "top") return jitter(r, V.main, V.light, 0.3);
      if (face === "bottom") return "#1c1330";
      if (face === "left" || face === "right") {
        if (y >= 3 && y <= 5 && x >= 2 && x <= 5) return x === 3 && y === 4 ? [V.eye, true] : V.dark;
        return jitter(r, V.main, V.light, 0.1);
      }
      if (face === "back") return y === 3 || y === 6 ? V.dark : jitter(r, V.main, V.light, 0.1);
    }
    if (part === "body") {
      if (face === "front") {
        if ((x === 3 || x === 4) && (y === 3 || y === 4)) return [V.eye === "#67e8f9" ? "#c4b5fd" : "#fff7ed", true];
        if (x >= 2 && x <= 5 && y >= 2 && y <= 5) return V.main;
        if (y === 8) return V.dark;
        if (y === 0) return V.main;
        return graph;
      }
      if (face === "back") return x === 3 || x === 4 ? V.dark : graph;
      if (face === "top" || face === "bottom") return V.main;
      return y === 8 ? V.dark : graph;
    }
    if (part === "armR" || part === "armL") {
      if (y < 4) return jitter(r, V.main, V.light, 0.2);
      if (y >= 10) return V.light;
      if (face === "bottom") return V.light;
      return graph;
    }
    if (part === "legR" || part === "legL") {
      if (y === 9) return [V.main, true];
      if (y >= 10) return "#110b1d";
      if (y === 4 || y === 5) return face === "front" ? V.main : "#1f1a2e";
      if (face === "top") return "#1f1a2e";
      return jitter(r, "#1f1a2e", "#262036", 0.2);
    }
    return "#ff00ff";
  }, 4242 + variant);
}

// You: an original blocky adventurer in a teal hoodie.
export function youSkin() {
  const skin = "#e3b184";
  const hair = "#3b2616";
  return paintSkin((part, face, x, y, w, h, r) => {
    if (part === "head") {
      if (face === "top") return jitter(r, hair, "#4a3120", 0.3);
      if (face === "bottom") return skin;
      if (face === "back") return y < 7 ? jitter(r, hair, "#4a3120", 0.2) : skin;
      if (face === "left" || face === "right") {
        if (y < 3 || (y < 5 && (face === "left" ? x > 4 : x < 3))) return jitter(r, hair, "#4a3120", 0.2);
        if (y >= 4 && y <= 5 && x >= 3 && x <= 4) return "#cf9a6c";
        return skin;
      }
      if (face === "front") {
        if (y < 2) return jitter(r, hair, "#4a3120", 0.2);
        if (y === 2 && (x === 0 || x === 7 || x === 3)) return hair;
        if (y === 3 && (x === 1 || x === 2 || x === 5 || x === 6)) return "#5a3a22";
        if (y === 4) {
          if (x === 1 || x === 6) return "#ffffff";
          if (x === 2 || x === 5) return "#2f5d9e";
        }
        if (y === 6 && (x === 3 || x === 4)) return "#a0584a";
        if (y === 5 && (x === 3 || x === 4)) return "#d49f72";
        return skin;
      }
    }
    if (part === "body") {
      const teal = jitter(r, "#14b8a6", "#17c4b1", 0.2);
      if (face === "front") {
        if ((x === 2 || x === 5) && y >= 1 && y <= 4) return "#f1f5f9";
        if (x === 3 || x === 4) return y < 2 ? "#0f766e" : "#109e8f";
        if (y >= 8 && y <= 10 && x >= 1 && x <= 6) return "#0f9d8e";
        if (y === 11) return "#0f766e";
        return teal;
      }
      if (face === "back") return y < 3 && x >= 2 && x <= 5 ? "#0f9d8e" : y === 11 ? "#0f766e" : teal;
      return teal;
    }
    if (part === "armR" || part === "armL") {
      if (y >= 10) return skin;
      if (y === 9) return "#0f766e";
      if (face === "bottom") return skin;
      return jitter(r, "#14b8a6", "#17c4b1", 0.2);
    }
    if (part === "legR" || part === "legL") {
      if (y >= 10) return face === "front" && y === 10 ? "#e5e7eb" : "#2b2b2b";
      if (face === "bottom") return "#2b2b2b";
      return jitter(r, "#274472", "#2c4d80", 0.2);
    }
    return "#ff00ff";
  }, 777);
}

// ---------------------------------------------------------------- the pixel font for titles

const GLYPHS = {
  A: [".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  B: ["####.", "#...#", "#...#", "####.", "#...#", "#...#", "####."],
  C: [".###.", "#...#", "#....", "#....", "#....", "#...#", ".###."],
  D: ["####.", "#...#", "#...#", "#...#", "#...#", "#...#", "####."],
  E: ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
  F: ["#####", "#....", "#....", "####.", "#....", "#....", "#...."],
  G: [".###.", "#...#", "#....", "#.###", "#...#", "#...#", ".####"],
  H: ["#...#", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  I: ["###", ".#.", ".#.", ".#.", ".#.", ".#.", "###"],
  J: ["..###", "...#.", "...#.", "...#.", "#..#.", "#..#.", ".##.."],
  K: ["#...#", "#..#.", "#.#..", "##...", "#.#..", "#..#.", "#...#"],
  L: ["#....", "#....", "#....", "#....", "#....", "#....", "#####"],
  M: ["#...#", "##.##", "#.#.#", "#.#.#", "#...#", "#...#", "#...#"],
  N: ["#...#", "##..#", "#.#.#", "#..##", "#...#", "#...#", "#...#"],
  O: [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  P: ["####.", "#...#", "#...#", "####.", "#....", "#....", "#...."],
  Q: [".###.", "#...#", "#...#", "#...#", "#.#.#", "#..#.", ".##.#"],
  R: ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"],
  S: [".####", "#....", "#....", ".###.", "....#", "....#", "####."],
  T: ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."],
  U: ["#...#", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  V: ["#...#", "#...#", "#...#", "#...#", "#...#", ".#.#.", "..#.."],
  W: ["#...#", "#...#", "#...#", "#.#.#", "#.#.#", "##.##", "#...#"],
  X: ["#...#", "#...#", ".#.#.", "..#..", ".#.#.", "#...#", "#...#"],
  Y: ["#...#", "#...#", ".#.#.", "..#..", "..#..", "..#..", "..#.."],
  Z: ["#####", "....#", "...#.", "..#..", ".#...", "#....", "#####"],
  0: [".###.", "#...#", "#..##", "#.#.#", "##..#", "#...#", ".###."],
  1: [".#.", "##.", ".#.", ".#.", ".#.", ".#.", "###"],
  2: [".###.", "#...#", "....#", "...#.", "..#..", ".#...", "#####"],
  3: ["####.", "....#", "....#", ".###.", "....#", "....#", "####."],
  4: ["...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."],
  5: ["#####", "#....", "####.", "....#", "....#", "#...#", ".###."],
  6: [".###.", "#....", "#....", "####.", "#...#", "#...#", ".###."],
  7: ["#####", "....#", "...#.", "..#..", ".#...", ".#...", ".#..."],
  8: [".###.", "#...#", "#...#", ".###.", "#...#", "#...#", ".###."],
  9: [".###.", "#...#", "#...#", ".####", "....#", "....#", ".###."],
  "!": ["#", "#", "#", "#", "#", ".", "#"],
  "?": [".###.", "#...#", "....#", "...#.", "..#..", ".....", "..#.."],
  ".": [".", ".", ".", ".", ".", ".", "#"],
  ":": [".", "#", ".", ".", ".", "#", "."],
  "-": ["...", "...", "...", "###", "...", "...", "..."],
  "'": ["#", "#", ".", ".", ".", ".", "."],
  " ": ["..", "..", "..", "..", "..", "..", ".."],
};

// A chunky title: every pixel is a little block with a darker side, like the arena itself.
export function pixelText(text, opts = {}) {
  const scale = opts.scale || 6;
  const color = opts.color || "#ffffff";
  const shade = opts.shade || "#2e1065";
  const top = opts.top || null;
  const chars = String(text).toUpperCase().split("");
  const glyphs = chars.map((c) => GLYPHS[c] || GLYPHS["?"]);
  const width = glyphs.reduce((s, g) => s + g[0].length + 1, -1);
  const canvas = document.createElement("canvas");
  const depth = Math.max(1, Math.round(scale / 3));
  canvas.width = Math.max(1, width * scale + depth);
  canvas.height = 7 * scale + depth;
  const ctx = canvas.getContext("2d");
  let ox = 0;
  for (const pass of [0, 1]) {
    ox = 0;
    for (const g of glyphs) {
      for (let y = 0; y < 7; y++) {
        for (let x = 0; x < g[y].length; x++) {
          if (g[y][x] !== "#") continue;
          const px = (ox + x) * scale;
          const py = y * scale;
          if (pass === 0) {
            ctx.fillStyle = shade;
            ctx.fillRect(px + depth, py + depth, scale, scale);
          } else {
            ctx.fillStyle = top && y < 3 ? top : color;
            ctx.fillRect(px, py, scale, scale);
            ctx.fillStyle = "rgba(255,255,255,0.18)";
            ctx.fillRect(px, py, scale, Math.max(1, Math.round(scale / 5)));
          }
        }
      }
      ox += g[0].length + 1;
    }
  }
  canvas.className = "pixel-text";
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", text);
  return canvas;
}
