// Small synthesized sound effects (WebAudio). Nothing is downloaded; the context starts on the
// first click, as browsers require.
export class Sfx {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.last = {};
  }

  unlock() {
    try {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.gain.value = 0.45;
        this.master.connect(this.ctx.destination);
        const len = this.ctx.sampleRate;
        this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
        const d = this.noise.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      } else if (this.ctx.state === "suspended") {
        this.ctx.resume();
      }
    } catch (e) {
      this.ctx = null;
    }
  }

  setMuted(m) {
    this.muted = m;
    if (this.master) this.master.gain.value = m ? 0 : 0.45;
  }

  tone(type, f0, f1, dur, gain, delay = 0) {
    const c = this.ctx;
    const t = c.currentTime + delay;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  hiss(dur, gain, filter, f0, f1, q = 1, delay = 0) {
    const c = this.ctx;
    const t = c.currentTime + delay;
    const s = c.createBufferSource();
    s.buffer = this.noise;
    const bq = c.createBiquadFilter();
    bq.type = filter;
    bq.Q.value = q;
    bq.frequency.setValueAtTime(f0, t);
    bq.frequency.exponentialRampToValueAtTime(Math.max(30, f1), t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(bq).connect(g).connect(this.master);
    s.start(t, Math.random() * 0.5);
    s.stop(t + dur + 0.02);
  }

  play(name, volume = 1) {
    if (!this.ctx || this.muted) return;
    const now = performance.now();
    if (this.last[name] && now - this.last[name] < 30) return;
    this.last[name] = now;
    const v = volume;
    try {
      switch (name) {
        case "swing":
          this.hiss(0.14, 0.22 * v, "bandpass", 1600, 380, 1.2);
          break;
        case "hit":
          this.tone("sine", 150, 55, 0.14, 0.6 * v);
          this.hiss(0.05, 0.3 * v, "highpass", 2500, 1200);
          break;
        case "crit":
          this.tone("sine", 160, 50, 0.16, 0.65 * v);
          this.tone("triangle", 880, 1480, 0.18, 0.18 * v, 0.02);
          this.hiss(0.06, 0.3 * v, "highpass", 3000, 1500);
          break;
        case "hurt":
          this.tone("sawtooth", 210, 90, 0.16, 0.22 * v);
          this.tone("sine", 120, 45, 0.2, 0.55 * v);
          break;
        case "blocked":
          this.tone("square", 520, 470, 0.09, 0.12 * v);
          this.tone("square", 790, 700, 0.12, 0.08 * v);
          this.hiss(0.05, 0.18 * v, "bandpass", 3200, 2600, 3);
          break;
        case "place":
          this.tone("sine", 330, 190, 0.07, 0.35 * v);
          this.hiss(0.04, 0.2 * v, "lowpass", 1800, 600);
          break;
        case "break":
          this.hiss(0.16, 0.35 * v, "lowpass", 1400, 300);
          this.tone("square", 140, 80, 0.06, 0.08 * v);
          break;
        case "jump":
          this.tone("square", 280, 460, 0.08, 0.05 * v);
          break;
        case "land":
          this.tone("sine", 95, 50, 0.07, 0.25 * v);
          break;
        case "beep":
          this.tone("sine", 660, 660, 0.14, 0.25 * v);
          break;
        case "go":
          this.tone("sine", 990, 990, 0.34, 0.28 * v);
          this.tone("triangle", 1485, 1485, 0.3, 0.1 * v);
          break;
        case "ringout":
          this.hiss(0.7, 0.3 * v, "lowpass", 2400, 160);
          this.tone("sine", 440, 110, 0.6, 0.18 * v);
          break;
        case "ko":
          [523, 392, 330, 262].forEach((f, i) => this.tone("square", f, f * 0.99, 0.16, 0.12 * v, i * 0.1));
          break;
        case "win":
          [523, 659, 784, 1047].forEach((f, i) => this.tone("triangle", f, f, 0.22, 0.2 * v, i * 0.11));
          break;
        case "lose":
          [440, 392, 349, 262].forEach((f, i) => this.tone("triangle", f, f * 0.98, 0.24, 0.18 * v, i * 0.13));
          break;
        case "coach":
          this.tone("sine", 880, 880, 0.08, 0.1 * v);
          this.tone("sine", 1320, 1320, 0.12, 0.08 * v, 0.07);
          break;
        default:
          break;
      }
    } catch (e) {
      /* audio is decoration */
    }
  }
}
