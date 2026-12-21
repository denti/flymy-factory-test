export interface NoteItem {
  id: string;
  title: string;
  body: string;
  updatedAt: string;
}

export interface DesktopJournalEntry {
  readonly id: string;
  readonly noteId: string;
  readonly title: string;
  readonly bodySha256: string;
  readonly savedAt: string;
}

export interface StreamPaintEvent {
  seq: number;
  ts: number;
  noteId: string;
  genId: number;
  delta: string;
  painted: boolean;
  reason: string;
}

export interface DesktopObservationRecord {
  id: string;
  hash: string;
  activeNoteId: string;
  journalCount: number;
  capturedAt: string;
  eligible: boolean;
}

// Synchronous pure-JS SHA-256 (FIPS 180-4) so observation hashes & save digests work everywhere
// with zero async race conditions across rapid SSE token paints and focus switches.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

export function sha256Sync(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return (
    "sha256:" +
    [h0, h1, h2, h3, h4, h5, h6, h7]
      .map((v) => v.toString(16).padStart(8, "0"))
      .join("")
  );
}

const INITIAL_NOTES: NoteItem[] = [
  {
    id: "notes-a",
    title: "Notes A",
    body: "",
    updatedAt: "Ready"
  },
  {
    id: "notes-b",
    title: "Notes B",
    body: "",
    updatedAt: "Ready"
  },
  {
    id: "gpu-specs",
    title: "NOCA RTX 4090 Specs",
    body: "Executor: Qwen/Qwen3-VL-4B-Instruct (private vLLM SSE relay)\nAssessor: Claude Haiku 4.5 (frozen embedded-agent)\nVerifier: deterministic 5-control python-core Flow\nGPU Power: manual parked ($0/h until wake)",
    updatedAt: "System"
  }
];

export interface NocaDesktopSnapshot {
  notes: NoteItem[];
  activeNoteId: string;
  activeGenId: number;
  activeGenByPane: Record<string, number | null>;
  cancelledGenIds: number[];
  completedGenIds: number[];
  journal: readonly DesktopJournalEntry[];
  paintLog: StreamPaintEvent[];
  observationHash: string;
  observations: DesktopObservationRecord[];
  lastSavedEntry: DesktopJournalEntry | null;
}

type StoreListener = () => void;
type FocusSwitchListener = (prevNoteId: string, nextNoteId: string) => void;

class NocaDesktopStore {
  private notes: NoteItem[] = INITIAL_NOTES.map((n) => ({ ...n }));
  private activeNoteId = "notes-a";
  private genCounter = 0;
  private activeGenByPane: Record<string, number | null> = {
    "notes-a": null,
    "notes-b": null
  };
  private cancelledGenIds = new Set<number>();
  private completedGenIds = new Set<number>();
  private journal: DesktopJournalEntry[] = [];
  private paintLog: StreamPaintEvent[] = [];
  private paintSeq = 0;
  private obsSeq = 0;
  private observations: DesktopObservationRecord[] = [];
  private observationHash = "";
  private listeners = new Set<StoreListener>();
  private focusListeners = new Set<FocusSwitchListener>();
  private cachedSnapshot: NocaDesktopSnapshot | null = null;

  constructor() {
    this.recomputeObservationHash(true);
  }

  private emit() {
    this.cachedSnapshot = null;
    this.listeners.forEach((fn) => {
      try {
        fn();
      } catch {}
    });
  }

  subscribe(listener: StoreListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onFocusSwitch(listener: FocusSwitchListener): () => void {
    this.focusListeners.add(listener);
    return () => {
      this.focusListeners.delete(listener);
    };
  }

  private computeCurrentHash(): string {
    const payload = JSON.stringify({
      activeNoteId: this.activeNoteId,
      notes: this.notes.map((n) => ({ id: n.id, body: n.body })),
      journalCount: this.journal.length,
      lastJournalId: this.journal.length ? this.journal[this.journal.length - 1].id : null
    });
    return sha256Sync(payload);
  }

  recomputeObservationHash(record = false): string {
    const nextHash = this.computeCurrentHash();
    const changed = nextHash !== this.observationHash;
    this.observationHash = nextHash;
    if (record || changed) {
      const obs: DesktopObservationRecord = {
        id: `obs-${++this.obsSeq}`,
        hash: nextHash,
        activeNoteId: this.activeNoteId,
        journalCount: this.journal.length,
        capturedAt: new Date().toISOString(),
        eligible: true
      };
      this.observations = [...this.observations.slice(-49), obs];
    }
    return this.observationHash;
  }

  getSnapshot(): NocaDesktopSnapshot {
    if (!this.cachedSnapshot) {
      this.cachedSnapshot = {
        notes: this.notes.map((n) => ({ ...n })),
        activeNoteId: this.activeNoteId,
        activeGenId: this.genCounter,
        activeGenByPane: { ...this.activeGenByPane },
        cancelledGenIds: Array.from(this.cancelledGenIds),
        completedGenIds: Array.from(this.completedGenIds),
        journal: Object.freeze([...this.journal]),
        paintLog: [...this.paintLog],
        observationHash: this.observationHash,
        observations: [...this.observations],
        lastSavedEntry: this.journal.length ? this.journal[this.journal.length - 1] : null
      };
    }
    return this.cachedSnapshot;
  }

  focusNote(noteId: string): { activeNoteId: string; prevNoteId: string; cancelledGens: number[]; observationHash: string } {
    const exists = this.notes.some((n) => n.id === noteId);
    if (!exists) {
      throw new Error(`Unknown noteId: ${noteId}`);
    }
    const prevNoteId = this.activeNoteId;
    const cancelledGens: number[] = [];

    if (prevNoteId !== noteId) {
      // Immediately cancel any active stream generation bound to the previous pane BEFORE updating focus
      const prevGen = this.activeGenByPane[prevNoteId];
      if (typeof prevGen === "number") {
        this.cancelledGenIds.add(prevGen);
        this.activeGenByPane[prevNoteId] = null;
        cancelledGens.push(prevGen);
      }
      this.activeNoteId = noteId;
      this.recomputeObservationHash(true);
      this.emit();

      // Notify HUD SSE abort listeners synchronously
      this.focusListeners.forEach((cb) => {
        try {
          cb(prevNoteId, noteId);
        } catch {}
      });
    }

    return {
      activeNoteId: this.activeNoteId,
      prevNoteId,
      cancelledGens,
      observationHash: this.observationHash
    };
  }

  startNoteGeneration(noteId: string, opts?: { clear?: boolean; focus?: boolean }): number {
    const target = this.notes.find((n) => n.id === noteId);
    if (!target) {
      throw new Error(`Unknown noteId: ${noteId}`);
    }
    if (opts?.focus !== false && this.activeNoteId !== noteId) {
      this.focusNote(noteId);
    }

    // Cancel any existing generation on this pane or any other pane
    for (const [paneId, existingGen] of Object.entries(this.activeGenByPane)) {
      if (typeof existingGen === "number") {
        this.cancelledGenIds.add(existingGen);
        this.activeGenByPane[paneId] = null;
      }
    }

    const genId = ++this.genCounter;
    this.activeGenByPane[noteId] = genId;

    if (opts?.clear) {
      this.notes = this.notes.map((n) =>
        n.id === noteId ? { ...n, body: "", updatedAt: "Streaming..." } : n
      );
      this.recomputeObservationHash(false);
    }

    this.emit();
    return genId;
  }

  cancelGeneration(genId?: number): { cancelled: number[] } {
    const cancelled: number[] = [];
    if (typeof genId === "number") {
      this.cancelledGenIds.add(genId);
      cancelled.push(genId);
      for (const [paneId, activeGen] of Object.entries(this.activeGenByPane)) {
        if (activeGen === genId) {
          this.activeGenByPane[paneId] = null;
        }
      }
    } else {
      for (const [paneId, activeGen] of Object.entries(this.activeGenByPane)) {
        if (typeof activeGen === "number") {
          this.cancelledGenIds.add(activeGen);
          this.activeGenByPane[paneId] = null;
          cancelled.push(activeGen);
        }
      }
    }
    this.emit();
    return { cancelled };
  }

  completeGeneration(noteId: string, genId: number): boolean {
    if (this.cancelledGenIds.has(genId)) return false;
    if (this.activeGenByPane[noteId] !== genId) return false;
    this.completedGenIds.add(genId);
    this.activeGenByPane[noteId] = null;
    this.notes = this.notes.map((n) =>
      n.id === noteId ? { ...n, updatedAt: `Done (gen #${genId})` } : n
    );
    this.recomputeObservationHash(true);
    this.emit();
    return true;
  }

  isGenerationActive(noteId: string, genId: number): boolean {
    return (
      !this.cancelledGenIds.has(genId) &&
      this.activeGenByPane[noteId] === genId &&
      this.activeNoteId === noteId
    );
  }

  appendStreamToken(
    noteId: string,
    genId: number,
    token: string
  ): { painted: boolean; reason: string; bodyLength: number } {
    const note = this.notes.find((n) => n.id === noteId);
    if (!note) {
      return { painted: false, reason: "unknown_note", bodyLength: 0 };
    }
    if (this.cancelledGenIds.has(genId)) {
      this.paintLog.push({
        seq: ++this.paintSeq,
        ts: Date.now(),
        noteId,
        genId,
        delta: token,
        painted: false,
        reason: "generation_cancelled"
      });
      return { painted: false, reason: "generation_cancelled", bodyLength: note.body.length };
    }
    if (this.activeGenByPane[noteId] !== genId) {
      this.paintLog.push({
        seq: ++this.paintSeq,
        ts: Date.now(),
        noteId,
        genId,
        delta: token,
        painted: false,
        reason: "stale_generation"
      });
      return { painted: false, reason: "stale_generation", bodyLength: note.body.length };
    }
    if (this.activeNoteId !== noteId) {
      this.paintLog.push({
        seq: ++this.paintSeq,
        ts: Date.now(),
        noteId,
        genId,
        delta: token,
        painted: false,
        reason: "pane_not_focused"
      });
      return { painted: false, reason: "pane_not_focused", bodyLength: note.body.length };
    }

    const nextBody = note.body + token;
    this.notes = this.notes.map((n) =>
      n.id === noteId ? { ...n, body: nextBody, updatedAt: `Live gen #${genId}` } : n
    );
    this.paintLog.push({
      seq: ++this.paintSeq,
      ts: Date.now(),
      noteId,
      genId,
      delta: token,
      painted: true,
      reason: "ok"
    });
    this.recomputeObservationHash(false);
    this.emit();
    return { painted: true, reason: "ok", bodyLength: nextBody.length };
  }

  updateNoteBody(noteId: string, val: string) {
    this.notes = this.notes.map((n) =>
      n.id === noteId ? { ...n, body: val, updatedAt: "Just now" } : n
    );
    this.recomputeObservationHash(false);
    this.emit();
  }

  addNote(): NoteItem {
    const id = `note-${Date.now()}`;
    const item: NoteItem = {
      id,
      title: `New Note ${this.notes.length + 1}`,
      body: "",
      updatedAt: "Just now"
    };
    this.notes = [...this.notes, item];
    this.activeNoteId = id;
    this.recomputeObservationHash(true);
    this.emit();
    return item;
  }

  saveNote(noteId?: string): DesktopJournalEntry {
    const targetId = noteId || this.activeNoteId;
    const note = this.notes.find((n) => n.id === targetId);
    if (!note) {
      throw new Error(`Cannot save unknown noteId: ${targetId}`);
    }
    const savedAt = new Date().toISOString();
    const bodySha256 = sha256Sync(note.body);
    const entry: DesktopJournalEntry = Object.freeze({
      id: `save-${this.journal.length + 1}-${Date.now().toString(36)}`,
      noteId: note.id,
      title: note.title,
      bodySha256,
      savedAt
    });
    this.journal = [...this.journal, entry];
    this.notes = this.notes.map((n) =>
      n.id === note.id ? { ...n, updatedAt: `Saved ${new Date().toLocaleTimeString()}` } : n
    );
    this.recomputeObservationHash(true);
    this.emit();
    return entry;
  }

  resetNote(noteId: string, body = "") {
    this.notes = this.notes.map((n) =>
      n.id === noteId ? { ...n, body, updatedAt: "Reset" } : n
    );
    this.recomputeObservationHash(true);
    this.emit();
  }

  clearPaintLog() {
    this.paintLog = [];
    this.emit();
  }

  getNoteBody(noteId: string): string {
    return this.notes.find((n) => n.id === noteId)?.body ?? "";
  }
}

export const nocaDesktopStore = new NocaDesktopStore();

export function mergeNocaDesktopHooks(extra: Record<string, any>) {
  const win = window as any;
  win.__nocaDesktop = {
    ...(win.__nocaDesktop || {}),
    focusNote: (noteId: string) => nocaDesktopStore.focusNote(noteId),
    startNoteGeneration: (noteId: string, opts?: { clear?: boolean; focus?: boolean }) =>
      nocaDesktopStore.startNoteGeneration(noteId, opts),
    cancelGeneration: (genId?: number) => nocaDesktopStore.cancelGeneration(genId),
    completeGeneration: (noteId: string, genId: number) =>
      nocaDesktopStore.completeGeneration(noteId, genId),
    appendStreamToken: (noteId: string, genId: number, token: string) =>
      nocaDesktopStore.appendStreamToken(noteId, genId, token),
    saveNote: (noteId?: string) => nocaDesktopStore.saveNote(noteId),
    resetNote: (noteId: string, body?: string) => nocaDesktopStore.resetNote(noteId, body),
    getNoteBody: (noteId: string) => nocaDesktopStore.getNoteBody(noteId),
    captureObservationHash: () => nocaDesktopStore.recomputeObservationHash(true),
    getJournal: () => nocaDesktopStore.getSnapshot().journal,
    getPaintLog: () => nocaDesktopStore.getSnapshot().paintLog,
    getNotesState: () => nocaDesktopStore.getSnapshot(),
    ...extra
  };
}
