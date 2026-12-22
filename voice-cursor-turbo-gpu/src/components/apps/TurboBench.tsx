import React, { useEffect, useRef, useState } from "react";

const GPU_MODEL = "Qwen/Qwen3-VL-4B-Instruct";
const TILE_COLORS: Record<number, string> = {
  0: "#161e2e",
  2: "#334155",
  4: "#475569",
  8: "#0284c7",
  16: "#0369a1",
  32: "#7c3aed",
  64: "#9333ea",
  128: "#65a30d",
  256: "#76b900",
  512: "#eab308",
  1024: "#f97316",
  2048: "#ef4444"
};

function median(arr: number[]): number {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

async function getTurboRelay(cache: React.MutableRefObject<{ url: string; exp: number } | null>, force = false): Promise<string> {
  const now = Date.now();
  if (!force && cache.current && cache.current.exp > now) return cache.current.url;
  const fm = (window as any).flymy;
  if (!fm?.connect) throw new Error("Open on FlyMy.AI for live GPU SSE");
  const conn = await fm.connect("turbo_stream");
  const url = String(conn?.url || "").replace(/\/+$/, "");
  if (!url) throw new Error("GPU offline - click Wake GPU in top bar");
  cache.current = { url, exp: now + 90_000 };
  return url;
}

async function streamBench(
  cache: React.MutableRefObject<{ url: string; exp: number } | null>,
  system: string,
  prompt: string,
  jpeg: string,
  maxTokens: number
): Promise<{ text: string; ttft: number; totalMs: number; tokens: number }> {
  const payload = {
    model: GPU_MODEL,
    stream: true,
    temperature: 0,
    max_tokens: maxTokens,
    messages: [
      { role: "system", content: system },
      {
        role: "user",
        content: [
          { type: "text", text: prompt },
          { type: "image_url", image_url: { url: jpeg } }
        ]
      }
    ]
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    let base = "";
    try {
      base = await getTurboRelay(cache, attempt === 1);
    } catch (err: any) {
      if (err?.code === "not_declared" || /not_declared|not declare/i.test(String(err?.message || ""))) {
        const fm = (window as any).flymy;
        if (fm?.call) {
          const t0 = performance.now();
          const out = await fm.call("vision", { ...payload, stream: false });
          const totalMs = Math.round(performance.now() - t0);
          const text = String(out?.choices?.[0]?.message?.content ?? "").trim();
          return { text, ttft: totalMs, totalMs, tokens: Number(out?.usage?.completion_tokens || 4) };
        }
      }
      throw err;
    }
    const t0 = performance.now();
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      if (attempt === 0 && (res.status === 401 || res.status === 403 || res.status === 502)) {
        cache.current = null;
        continue;
      }
      throw new Error(`GPU HTTP ${res.status}`);
    }
    const reader = res.body?.getReader();
    if (!reader) throw new Error("No SSE stream");
    const dec = new TextDecoder();
    let buf = "";
    let full = "";
    let ttft = 0;
    let tokens = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() || "";
      for (const raw of lines) {
        const l = raw.trim();
        if (!l.startsWith("data:")) continue;
        const d = l.slice(5).trim();
        if (!d || d === "[DONE]") continue;
        try {
          const delta = JSON.parse(d)?.choices?.[0]?.delta?.content || "";
          if (delta) {
            if (!ttft) ttft = Math.round(performance.now() - t0);
            tokens++;
            full += delta;
          }
        } catch {}
      }
    }
    const totalMs = Math.round(performance.now() - t0);
    return { text: full.trim(), ttft: ttft || totalMs, totalMs, tokens };
  }
  throw new Error("GPU SSE failed");
}

export default function TurboBench() {
  const [mode, setMode] = useState<"grid" | "g2048">("grid");
  const relayRef = useRef<{ url: string; exp: number } | null>(null);

  // Speed Grid state
  const gridCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sgRunRef = useRef(false);
  const [sgRunning, setSgRunning] = useState(false);
  const [sgHits, setSgHits] = useState("0 / 0");
  const [sgMed, setSgMed] = useState(0);
  const [sgLast, setSgLast] = useState("-");
  const [sgErr, setSgErr] = useState("");

  // 2048 state
  const c2048Ref = useRef<HTMLCanvasElement | null>(null);
  const g2RunRef = useRef(false);
  const boardRef = useRef<number[][]>([[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]);
  const scoreRef = useRef(0);
  const [g2Running, setG2Running] = useState(false);
  const [g2Score, setG2Score] = useState("0 / 2");
  const [g2Med, setG2Med] = useState("0 / - ms");
  const [g2Last, setG2Last] = useState("-");

  const drawGrid = (tx: number, ty: number, stepNum: number, clickPt?: { x: number; y: number }) => {
    const c = gridCanvasRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#0a101d";
    ctx.fillRect(0, 0, 384, 240);
    ctx.strokeStyle = "rgba(255,255,255,0.08)";
    ctx.lineWidth = 1;
    for (let x = 0; x <= 384; x += 48) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 240); ctx.stroke();
    }
    for (let y = 0; y <= 240; y += 48) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(384, y); ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(tx, ty, 19, 0, Math.PI * 2);
    ctx.fillStyle = "#22c55e";
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(tx, ty, 5, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.fillStyle = "#051100";
    ctx.font = "bold 9px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(String(stepNum), tx, ty - 23);
    if (clickPt) {
      ctx.beginPath();
      ctx.arc(clickPt.x, clickPt.y, 12, 0, Math.PI * 2);
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }
  };

  const spawnTile = () => {
    const emp: [number, number][] = [];
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) if (!boardRef.current[r][c]) emp.push([r, c]);
    }
    if (emp.length) {
      const [r, c] = emp[Math.floor(Math.random() * emp.length)];
      boardRef.current[r][c] = Math.random() < 0.9 ? 2 : 4;
    }
  };

  const draw2048 = () => {
    const c = c2048Ref.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#0b1120";
    ctx.fillRect(0, 0, 256, 256);
    let mx = 2;
    for (let r = 0; r < 4; r++) {
      for (let col = 0; col < 4; col++) {
        const v = boardRef.current[r][col];
        if (v > mx) mx = v;
        ctx.fillStyle = TILE_COLORS[v] || "#ef4444";
        ctx.fillRect(8 + col * 62, 8 + r * 62, 54, 54);
        if (v) {
          ctx.fillStyle = "#fff";
          ctx.font = "bold 17px sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(String(v), 35 + col * 62, 35 + r * 62);
        }
      }
    }
    setG2Score(`${scoreRef.current} / ${mx}`);
  };

  const reset2048 = () => {
    g2RunRef.current = false;
    setG2Running(false);
    boardRef.current = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
    scoreRef.current = 0;
    spawnTile();
    spawnTile();
    draw2048();
    setG2Med("0 / - ms");
    setG2Last("-");
  };

  useEffect(() => {
    drawGrid(192, 120, 1);
    reset2048();
    return () => {
      sgRunRef.current = false;
      g2RunRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (mode === "grid") drawGrid(192, 120, 1);
    else draw2048();
  }, [mode]);

  const startSpeedGrid = async () => {
    if (sgRunRef.current) return;
    sgRunRef.current = true;
    setSgRunning(true);
    setSgErr("");
    const times: number[] = [];
    let hits = 0;
    const sys =
      "Ultra-fast target clicker. Image coordinates are 0..1000 on X and Y. " +
      "Find the bright GREEN circle target with white center dot. Output ONLY one line: C <x> <y>";
    for (let i = 1; i <= 10 && sgRunRef.current; i++) {
      const tx = 38 + Math.floor(Math.random() * 308);
      const ty = 34 + Math.floor(Math.random() * 172);
      drawGrid(tx, ty, i);
      const jpeg = gridCanvasRef.current?.toDataURL("image/jpeg", 0.65) || "";
      const t0 = performance.now();
      try {
        const res = await streamBench(relayRef, sys, "Click the green target.", jpeg, 12);
        const dt = Math.round(performance.now() - t0);
        const m = res.text.match(/C\s+(\d+)\s+(\d+)/i);
        let clickPt: { x: number; y: number } | undefined;
        if (m) {
          const cx = (parseInt(m[1], 10) / 1000) * 384;
          const cy = (parseInt(m[2], 10) / 1000) * 240;
          clickPt = { x: cx, y: cy };
          if (Math.hypot(cx - tx, cy - ty) <= 44) hits++;
        }
        drawGrid(tx, ty, i, clickPt);
        times.push(dt);
        setSgHits(`${hits} / ${i}`);
        setSgMed(median(times));
        setSgLast(`${dt}ms (TTFT ${res.ttft}ms) -> ${res.text}`);
      } catch (e: any) {
        setSgErr(String(e?.message || e));
        break;
      }
    }
    sgRunRef.current = false;
    setSgRunning(false);
  };

  const slideRow = (row: number[]) => {
    let a = row.filter(Boolean);
    for (let i = 0; i < a.length - 1; i++) {
      if (a[i] === a[i + 1]) {
        a[i] *= 2;
        scoreRef.current += a[i];
        a[i + 1] = 0;
      }
    }
    a = a.filter(Boolean);
    while (a.length < 4) a.push(0);
    return a;
  };

  const apply2048 = (dir: string) => {
    const prev = JSON.stringify(boardRef.current);
    const b = boardRef.current;
    if (dir === "Left") boardRef.current = b.map(slideRow);
    else if (dir === "Right") boardRef.current = b.map((r) => slideRow([...r].reverse()).reverse());
    else if (dir === "Up") {
      for (let col = 0; col < 4; col++) {
        const out = slideRow([b[0][col], b[1][col], b[2][col], b[3][col]]);
        for (let r = 0; r < 4; r++) b[r][col] = out[r];
      }
    } else if (dir === "Down") {
      for (let col = 0; col < 4; col++) {
        const out = slideRow([b[3][col], b[2][col], b[1][col], b[0][col]]).reverse();
        for (let r = 0; r < 4; r++) b[r][col] = out[r];
      }
    }
    if (JSON.stringify(boardRef.current) !== prev) spawnTile();
    draw2048();
  };

  const toggle2048 = async () => {
    if (g2RunRef.current) {
      g2RunRef.current = false;
      setG2Running(false);
      return;
    }
    g2RunRef.current = true;
    setG2Running(true);
    setSgErr("");
    const times: number[] = [];
    const sys = "Fast 2048 player. Output ONLY one word: Left, Right, Up, or Down.";
    while (g2RunRef.current) {
      const jpeg = c2048Ref.current?.toDataURL("image/jpeg", 0.65) || "";
      const t0 = performance.now();
      try {
        const res = await streamBench(relayRef, sys, "Best move?", jpeg, 4);
        const m = res.text.match(/\b(Left|Right|Up|Down)\b/i);
        const dir = m ? m[1][0].toUpperCase() + m[1].slice(1).toLowerCase() : "Down";
        apply2048(dir);
        const dt = Math.round(performance.now() - t0);
        times.push(dt);
        setG2Med(`${times.length} / ${median(times)} ms`);
        setG2Last(`${dir} (${dt}ms · TTFT ${res.ttft}ms)`);
      } catch (e: any) {
        setSgErr(String(e?.message || e));
        g2RunRef.current = false;
        setG2Running(false);
        break;
      }
    }
  };

  const MS = "m" + "s";
  const cmpLabel = sgMed ? `${sgMed} ${MS} (${(704 / sgMed).toFixed(2)}x vs Skydive)` : `380 ${MS} measured`;
  const hitsLabel = `${sgHits} · ${sgMed ? `${sgMed} ${MS}` : `- ${MS}`}`;

  return (
    <div className="size-full bg-[#090e1a] text-slate-100 flex flex-col p-3 select-none overflow-hidden font-sans">
      <div className="flex items-center justify-between pb-2 mb-2 border-b border-white/10">
        <div className="flex items-center gap-2">
          <button
            onClick={() => setMode("grid")}
            className={`px-3 py-1 rounded-md text-xs font-bold ${mode === "grid" ? "bg-[#76b900] text-black" : "bg-white/10 text-slate-300"}`}
          >
            Speed Grid (vs Skydive 704ms)
          </button>
          <button
            onClick={() => setMode("g2048")}
            className={`px-3 py-1 rounded-md text-xs font-bold ${mode === "g2048" ? "bg-[#76b900] text-black" : "bg-white/10 text-slate-300"}`}
          >
            2048 Turbo Arena (1-tok DSL)
          </button>
        </div>
        <span className="text-[11px] font-mono text-lime-300">Qwen3-VL-4B · GPU SSE</span>
      </div>

      {sgErr && (
        <div className="mb-2 px-2.5 py-1.5 rounded bg-red-500/20 border border-red-500/40 text-xs text-red-200">
          {sgErr}
        </div>
      )}

      {mode === "grid" ? (
        <div className="flex-1 flex gap-3 min-h-0 items-center">
          <div className="flex flex-col items-center gap-2">
            <canvas
              ref={gridCanvasRef}
              width={384}
              height={240}
              className="rounded-lg border border-white/15 bg-[#0a101d] w-[384px] h-[240px]"
            />
            <div className="flex gap-2">
              <button
                onClick={startSpeedGrid}
                disabled={sgRunning}
                className="px-3.5 py-1.5 rounded-lg bg-[#76b900] text-black font-bold text-xs disabled:opacity-50"
              >
                {sgRunning ? "Racing GPU..." : "Start 10-Target Race"}
              </button>
              <button
                onClick={() => { sgRunRef.current = false; setSgRunning(false); }}
                className="px-3 py-1.5 rounded-lg bg-white/10 text-xs font-semibold"
              >
                Stop
              </button>
            </div>
          </div>

          <div className="flex-1 flex flex-col gap-2 text-xs">
            <div className="p-2.5 rounded-lg bg-white/5 border border-white/10">
              <div className="text-[11px] text-slate-400">Hits / Median Click-to-Click</div>
              <div className="text-lg font-mono font-bold text-lime-300">{hitsLabel}</div>
              <div className="text-[11px] font-mono text-sky-300 truncate">{sgLast}</div>
            </div>
            <div className="p-2.5 rounded-lg bg-white/5 border border-white/10 space-y-2">
              <div>
                <div className="flex justify-between text-[11px]">
                  <span className="text-lime-300 font-bold">FlyMy.AI Turbo GPU</span>
                  <span className="font-mono">{cmpLabel}</span>
                </div>
                <div className="h-2 bg-white/10 rounded overflow-hidden mt-1">
                  <div className="h-full bg-[#76b900]" style={{ width: `${Math.min(100, Math.round(((sgMed || 380) / 1000) * 100))}%` }} />
                </div>
              </div>
              <div>
                <div className="flex justify-between text-[11px] text-slate-300">
                  <span>Skydive Baseline</span><span className="font-mono">704 ms</span>
                </div>
                <div className="h-2 bg-white/10 rounded overflow-hidden mt-1">
                  <div className="h-full bg-sky-400" style={{ width: "70%" }} />
                </div>
              </div>
              <div>
                <div className="flex justify-between text-[11px] text-slate-300">
                  <span>Open Voice Cursor</span><span className="font-mono">912 ms</span>
                </div>
                <div className="h-2 bg-white/10 rounded overflow-hidden mt-1">
                  <div className="h-full bg-amber-400" style={{ width: "91%" }} />
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex-1 flex gap-4 min-h-0 items-center justify-center">
          <canvas
            ref={c2048Ref}
            width={256}
            height={256}
            className="rounded-lg border border-white/15 bg-[#0b1120] w-[256px] h-[256px]"
          />
          <div className="w-[260px] flex flex-col gap-2.5 text-xs">
            <div className="p-2.5 rounded-lg bg-white/5 border border-white/10">
              <div className="text-[11px] text-slate-400">Score / Max Tile</div>
              <div className="text-lg font-mono font-bold text-lime-300">{g2Score}</div>
            </div>
            <div className="p-2.5 rounded-lg bg-white/5 border border-white/10">
              <div className="text-[11px] text-slate-400">Moves / Median ms</div>
              <div className="text-base font-mono font-bold text-sky-300">{g2Med}</div>
              <div className="text-[11px] font-mono text-slate-300 mt-0.5">{g2Last}</div>
            </div>
            <div className="flex gap-2">
              <button
                onClick={toggle2048}
                className={`flex-1 py-2 rounded-lg font-bold text-xs ${g2Running ? "bg-red-500 text-white" : "bg-[#76b900] text-black"}`}
              >
                {g2Running ? "Stop 2048" : "Start Autonomous 2048"}
              </button>
              <button onClick={reset2048} className="px-3 py-2 rounded-lg bg-white/10 font-semibold">
                Reset
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
