// Your arm, sword and shield in first person, drawn in their own pass so they never clip into walls.
// Positions are in camera space: x right, y up, -z forward.
import * as THREE from "three";
import { SKIN_PARTS, skinUV } from "./textures.js";
import { makeSword, makeShield } from "./fighter.js";

const DOWN = new THREE.Vector3(0, -1, 0);
const UP = new THREE.Vector3(0, 1, 0);
const K = 0.036; // one skin pixel, in view units
const ARM = 12 * K;

export class Hand {
  constructor(skin) {
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(70, 1, 0.01, 10);
    this.scene.add(new THREE.HemisphereLight(0xdfefff, 0x6b5a3a, 2.0));
    const sun = new THREE.DirectionalLight(0xfff1d6, 2.0);
    sun.position.set(0.3, 1, 0.5);
    this.scene.add(sun);

    const mat = new THREE.MeshLambertMaterial({ map: skin.map });
    const P = SKIN_PARTS.armR;
    const g = new THREE.BoxGeometry(P.w * K, P.h * K, P.d * K);
    skinUV(g, P);
    const arm = new THREE.Mesh(g, mat);
    arm.position.set(0, -ARM / 2, 0);
    this.pivot = new THREE.Group();
    this.pivot.add(arm);
    this.scene.add(this.pivot);

    this.sword = makeSword(false);
    this.sword.scale.setScalar(K / (1.8 / 32) * 0.85);
    this.scene.add(this.sword);

    this.shield = makeShield(0x2dd4bf);
    this.shield.scale.setScalar(K / (1.8 / 32) * 0.62);
    this.scene.add(this.shield);
    this.shield.visible = false;

    this.shoulder = new THREE.Vector3(0.6, -0.62, -0.2);
    this.aim = new THREE.Vector3(0.36, -0.3, -0.66); // where the hand rests
    this.swingT = 1;
    this.jabT = 1;
    this.guard = 0;
    this.bobT = 0;
    this.visible = true;
    this._d = new THREE.Vector3();
    this._h = new THREE.Vector3();
    this._b = new THREE.Vector3();
    this._q = new THREE.Quaternion();
  }

  resize(aspect) {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  swing() {
    this.swingT = 0;
  }

  jab() {
    this.jabT = 0;
  }

  update(dt, { speed, onGround, guard, hurt }) {
    this.swingT = Math.min(1, this.swingT + dt / 0.24);
    this.jabT = Math.min(1, this.jabT + dt / 0.18);
    this.guard += ((guard ? 1 : 0) - this.guard) * Math.min(1, dt * 14);
    const moving = onGround ? Math.min(1, speed / 5) : 0;
    this.bobT += dt * (6 + speed * 1.3) * (moving > 0.05 ? 1 : 0.25);
    const bx = Math.sin(this.bobT) * 0.02 * moving;
    const by = -Math.abs(Math.cos(this.bobT)) * 0.025 * moving + Math.sin(this.bobT * 0.35) * 0.004;
    const s = this.swingT < 1 ? Math.sin(this.swingT * Math.PI) : 0;
    const j = this.jabT < 1 ? Math.sin(this.jabT * Math.PI) : 0;
    const g = this.guard;

    // the hand: rests low right, chops toward the centre on a swing, pokes forward on a jab
    const hand = this._h.copy(this.aim);
    hand.x += bx - s * 0.24 - g * 0.08;
    hand.y += by + s * 0.1 - g * 0.1 - (hurt ? 0.04 : 0);
    hand.z += -s * 0.12 - j * 0.16;
    const shoulder = this._b.copy(this.shoulder);
    shoulder.x += bx;
    shoulder.y += by;
    const dir = this._d.subVectors(hand, shoulder).normalize();
    this.pivot.position.copy(hand).addScaledVector(dir, -ARM);
    this.pivot.quaternion.setFromUnitVectors(DOWN, dir);

    // the sword leans up and inward from the hand, and tips forward through a swing
    const blade = new THREE.Vector3(-0.28 - s * 0.5, 0.86 - s * 0.9, -0.42 - s * 0.6).normalize();
    this.sword.quaternion.setFromUnitVectors(UP, blade);
    this.sword.position.copy(hand).addScaledVector(blade, -0.02);

    this.shield.visible = g > 0.02;
    this.shield.position.set(-0.24 - (1 - g) * 0.3 + bx, -0.2 - (1 - g) * 0.4 + by, -0.66);
    this.shield.rotation.set(0.08, 0.42, 0.05);
  }

  render(renderer) {
    if (!this.visible) return;
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
  }
}
