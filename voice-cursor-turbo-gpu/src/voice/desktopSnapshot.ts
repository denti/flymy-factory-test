export interface InteractiveElement {
  label: string;
  x: number;
  y: number;
  kind: string;
}

export interface DesktopSnapshot {
  jpegDataUrl: string;
  jpegBytes: number;
  captureMs: number;
  elements: InteractiveElement[];
  openApps: string[];
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function isInsideHud(el: Element | null): boolean {
  return Boolean(el && el.closest("#vc-hud-root, #vc-cursor-layer"));
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

export function extractInteractiveElements(): {
  elements: InteractiveElement[];
  openApps: string[];
} {
  const vw = Math.max(1, window.innerWidth);
  const vh = Math.max(1, window.innerHeight);

  const openWins = Array.from(
    document.querySelectorAll<HTMLElement>("[data-vc-window]")
  )
    .filter((w) => {
      const st = getComputedStyle(w);
      return st.visibility !== "hidden" && st.opacity !== "0" && w.offsetWidth > 20;
    })
    .sort((a, b) => (Number(a.style.zIndex) || 0) - (Number(b.style.zIndex) || 0));

  const openApps = openWins.map(
    (w) => w.getAttribute("data-vc-title") || w.getAttribute("data-vc-window") || "Window"
  );

  // Gather candidates: open window interactive elements first (top-most first), then Spotlight, TopBar, Dock
  const candidates: Array<{ el: HTMLElement; label: string; kind: string; priority: number }> = [];
  const seen = new Set<HTMLElement>();

  const pushEl = (el: HTMLElement, label: string, kind: string, priority: number) => {
    if (!el || seen.has(el) || isInsideHud(el)) return;
    const rect = el.getBoundingClientRect();
    if (rect.width < 6 || rect.height < 6) return;
    if (rect.right < 0 || rect.bottom < 0 || rect.left > vw || rect.top > vh) return;
    const st = getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity) < 0.05) {
      return;
    }
    const cx = clamp(rect.left + rect.width / 2, 1, vw - 1);
    const cy = clamp(rect.top + rect.height / 2, 1, vh - 1);

    // Occlusion check: elementFromPoint should be inside el or contain el (skip hidden window behind another)
    const hit = document.elementFromPoint(cx, cy);
    if (hit && !isInsideHud(hit)) {
      if (!el.contains(hit) && !hit.contains(el)) {
        // Still allow Dock items unless directly occluded by a full-screen window
        if (!el.closest(".dock") && !el.closest(".spotlight")) return;
      }
    }
    seen.add(el);
    candidates.push({ el, label: label.trim().slice(0, 48), kind, priority });
  };

  // 1. Spotlight (highest priority if open)
  const spotlightInput = document.querySelector<HTMLElement>('[data-vc-label="Spotlight search input"]');
  if (spotlightInput) {
    pushEl(spotlightInput, "Spotlight search input", "input", 100);
    document.querySelectorAll<HTMLElement>('[id^="spotlight-"]').forEach((li) => {
      const txt = li.textContent?.trim();
      if (txt) pushEl(li, `Spotlight item ${txt}`, "item", 98);
    });
  }

  // 2. Active/open windows in descending z-order
  [...openWins].reverse().forEach((win, idx) => {
    const basePri = 90 - idx * 5;
    // Active terminal input (last non-readonly input)
    const termInputs = Array.from(
      win.querySelectorAll<HTMLInputElement>('input[id^="terminal-input-"]')
    ).filter((inp) => !inp.readOnly);
    if (termInputs.length) {
      pushEl(termInputs[termInputs.length - 1], "Terminal command input", "input", basePri + 4);
    }

    win.querySelectorAll<HTMLElement>("[data-vc-label]").forEach((el) => {
      if (el.tagName === "INPUT" && (el as HTMLInputElement).readOnly) return;
      const lbl = el.getAttribute("data-vc-label") || "";
      if (!lbl) return;
      const kind =
        el.tagName === "TEXTAREA" || el.tagName === "INPUT" ? "input" : "button";
      pushEl(el, lbl, kind, basePri);
    });
  });

  // 3. Dock icons (always high-value landmarks)
  document.querySelectorAll<HTMLElement>('.dock [data-vc-label]').forEach((el) => {
    const lbl = el.getAttribute("data-vc-label") || "";
    if (lbl) pushEl(el, lbl, "dock", 75);
  });

  // 4. TopBar landmarks
  document.querySelectorAll<HTMLElement>('[data-vc-label="Spotlight Search"], [data-vc-label="Control Center"], [data-vc-label="Apple Menu"]').forEach((el) => {
    const lbl = el.getAttribute("data-vc-label") || "";
    if (lbl) pushEl(el, lbl, "topbar", 65);
  });

  candidates.sort((a, b) => b.priority - a.priority);

  const elements: InteractiveElement[] = candidates.slice(0, 42).map((c) => {
    const r = c.el.getBoundingClientRect();
    const nx = Math.round(clamp(((r.left + r.width / 2) / vw) * 1000, 0, 1000));
    const ny = Math.round(clamp(((r.top + r.height / 2) / vh) * 1000, 0, 1000));
    return { label: c.label, x: nx, y: ny, kind: c.kind };
  });

  return { elements, openApps };
}

export function captureMacDesktopJpeg(): DesktopSnapshot {
  const t0 = performance.now();
  const outW = 768;
  const outH = 480;
  const vw = Math.max(1, window.innerWidth);
  const vh = Math.max(1, window.innerHeight);
  const sx = outW / vw;
  const sy = outH / vh;

  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d")!;

  const isDark = document.documentElement.classList.contains("dark");

  // 1. macOS Ventura/Sonoma wallpaper gradient (100% untainted)
  const bg = ctx.createLinearGradient(0, 0, outW, outH);
  if (isDark) {
    bg.addColorStop(0, "#0b132b");
    bg.addColorStop(0.48, "#1c2541");
    bg.addColorStop(1, "#3a506b");
  } else {
    bg.addColorStop(0, "#1d4ed8");
    bg.addColorStop(0.42, "#f97316");
    bg.addColorStop(0.75, "#ec4899");
    bg.addColorStop(1, "#312e81");
  }
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, outW, outH);

  // Subtle ambient wave for visual fidelity
  ctx.fillStyle = isDark ? "rgba(99,102,241,0.18)" : "rgba(255,255,255,0.14)";
  ctx.beginPath();
  ctx.ellipse(outW * 0.55, outH * 0.52, outW * 0.42, outH * 0.24, -0.2, 0, Math.PI * 2);
  ctx.fill();

  // 2. Top macOS Menu Bar
  const topH = Math.max(20, Math.round(32 * sy));
  ctx.fillStyle = "rgba(15, 23, 42, 0.55)";
  ctx.fillRect(0, 0, outW, topH);
  ctx.fillStyle = "#ffffff";
  ctx.font = "600 12px -apple-system, sans-serif";
  ctx.fillText("macOS  Finder", 14, topH - 6);
  ctx.textAlign = "right";
  ctx.fillText("Spotlight  Control  Clock", outW - 14, topH - 6);
  ctx.textAlign = "left";

  // 3. Open macOS Windows (z-ordered)
  const wins = Array.from(document.querySelectorAll<HTMLElement>("[data-vc-window]"))
    .filter((w) => {
      const st = getComputedStyle(w);
      return st.visibility !== "hidden" && st.opacity !== "0" && w.offsetWidth > 20;
    })
    .sort((a, b) => (Number(a.style.zIndex) || 0) - (Number(b.style.zIndex) || 0));

  for (const w of wins) {
    const r = w.getBoundingClientRect();
    const x = r.left * sx;
    const y = r.top * sy;
    const ww = r.width * sx;
    const wh = r.height * sy;
    const winId = w.getAttribute("data-vc-window") || "";
    const title = w.getAttribute("data-vc-title") || winId;

    // Drop shadow & frame
    ctx.save();
    roundRectPath(ctx, x, y, ww, wh, 6);
    ctx.fillStyle =
      winId === "calculator" || winId === "terminal"
        ? "#1c1c1e"
        : isDark
          ? "#1f2024"
          : "#fdfcf8";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.28)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.clip();

    // Titlebar
    const barH = Math.max(18, 24 * sy);
    ctx.fillStyle = isDark ? "#2c2c2e" : "#e5e7eb";
    ctx.fillRect(x, y, ww, barH);

    // Traffic lights
    const dots = ["#ef4444", "#eab308", "#22c55e"];
    dots.forEach((col, i) => {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(x + 12 + i * 14, y + barH / 2, 4.5, 0, Math.PI * 2);
      ctx.fill();
    });

    ctx.fillStyle = isDark ? "#f8fafc" : "#111827";
    ctx.font = "700 12px -apple-system, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(title, x + ww / 2, y + barH - 5);
    ctx.textAlign = "left";

    // App-specific pixel content
    if (winId === "calculator") {
      const disp = w.querySelector("#macos-calc-display")?.textContent || "0";
      const expr = w.querySelector("#macos-calc-expr")?.textContent || "";
      ctx.fillStyle = "#94a3b8";
      ctx.font = "500 11px monospace";
      ctx.textAlign = "right";
      ctx.fillText(expr.slice(0, 22), x + ww - 12, y + barH + 16);
      ctx.fillStyle = "#ffffff";
      ctx.font = "700 26px -apple-system, sans-serif";
      ctx.fillText(disp.slice(0, 14), x + ww - 12, y + barH + 46);
      ctx.textAlign = "left";

      // Draw every calculator key at exact scaled rect
      w.querySelectorAll<HTMLElement>("button[data-vc-label^='Calc ']").forEach((btn) => {
        const br = btn.getBoundingClientRect();
        const bx = br.left * sx;
        const by = br.top * sy;
        const bw = br.width * sx;
        const bh = br.height * sy;
        const txt = btn.textContent?.trim() || "";
        const isOp = ["÷", "×", "-", "+", "="].includes(txt);
        const isFn = ["AC", "+/-", "%"].includes(txt);
        ctx.fillStyle = isOp ? "#ff9f0a" : isFn ? "#3a3a3c" : "#505054";
        ctx.fillRect(bx + 0.5, by + 0.5, Math.max(1, bw - 1), Math.max(1, bh - 1));
        ctx.fillStyle = "#ffffff";
        ctx.font = "700 13px -apple-system, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(txt, bx + bw / 2, by + bh / 2 + 4.5);
        ctx.textAlign = "left";
      });
    } else if (winId === "notes") {
      const editor = w.querySelector<HTMLTextAreaElement>("#macos-notes-editor");
      if (editor) {
        const er = editor.getBoundingClientRect();
        ctx.fillStyle = isDark ? "#252528" : "#f6f3ea";
        ctx.fillRect(x, y + barH, Math.max(56, er.left * sx - x), wh - barH);
        ctx.fillStyle = isDark ? "#f8fafc" : "#111827";
        ctx.font = "500 13px -apple-system, sans-serif";
        const val = editor.value || "(empty note editor)";
        const lines = val.split("\n").slice(0, 12);
        lines.forEach((ln, idx) => {
          ctx.fillText(ln.slice(0, 64), er.left * sx + 12, er.top * sy + 22 + idx * 17);
        });
      }
    } else if (winId === "terminal") {
      const rows = Array.from(w.querySelectorAll<HTMLElement>("#terminal-content > div"));
      ctx.fillStyle = "#86efac";
      ctx.font = "600 11px monospace";
      let ly = y + barH + 18;
      ctx.fillText("FlyMy.AI zsh (Turbo GPU · Qwen3-VL-4B)", x + 12, ly);
      ly += 16;
      ctx.fillStyle = "#e2e8f0";
      rows.slice(-12).forEach((row) => {
        const inp = row.querySelector<HTMLInputElement>("input");
        const txt = (row.textContent || "") + (inp ? inp.value : "");
        ctx.fillText(txt.trim().slice(0, 74), x + 12, ly);
        ly += 15;
      });
    } else if (winId === "safari") {
      const urlInput = w.querySelector<HTMLInputElement>('[data-vc-label="Safari address bar"]');
      ctx.fillStyle = "#e2e8f0";
      ctx.fillRect(x + 16, y + barH + 8, ww - 32, 20);
      ctx.fillStyle = "#1e293b";
      ctx.font = "500 12px sans-serif";
      ctx.fillText(urlInput?.value || "Safari Start Page - FlyMy.AI", x + 24, y + barH + 22);
    }

    ctx.restore();
  }

  // 4. Spotlight modal if open
  const spotlightEl = document.querySelector<HTMLElement>(".spotlight");
  if (spotlightEl) {
    const sr = spotlightEl.getBoundingClientRect();
    roundRectPath(ctx, sr.left * sx, sr.top * sy, sr.width * sx, sr.height * sy, 8);
    ctx.fillStyle = "rgba(255,255,255,0.92)";
    ctx.fill();
    ctx.strokeStyle = "#3b82f6";
    ctx.stroke();
    const inp = spotlightEl.querySelector<HTMLInputElement>("input");
    ctx.fillStyle = "#0f172a";
    ctx.font = "600 10px -apple-system, sans-serif";
    ctx.fillText(`Spotlight: ${inp?.value || "Search..."}`, sr.left * sx + 14, sr.top * sy + 18);
  }

  // 5. Bottom macOS Dock
  const dockEl = document.querySelector<HTMLElement>(".dock ul");
  if (dockEl) {
    const dr = dockEl.getBoundingClientRect();
    roundRectPath(ctx, dr.left * sx, dr.top * sy, dr.width * sx, dr.height * sy, 8);
    ctx.fillStyle = "rgba(255, 255, 255, 0.28)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.45)";
    ctx.stroke();

    const colors: Record<string, string> = {
      launchpad: "#6366f1",
      notes: "#f5b400",
      calculator: "#ff9f0a",
      terminal: "#18181b",
      safari: "#0ea5e9",
      turbobench: "#76b900",
      facetime: "#22c55e"
    };

    dockEl.querySelectorAll<HTMLElement>("li[id^='dock-']").forEach((li) => {
      const lr = li.getBoundingClientRect();
      const id = li.id.replace("dock-", "");
      const bx = lr.left * sx + 2;
      const by = lr.top * sy + 2;
      const bw = Math.max(12, lr.width * sx - 4);
      const bh = Math.max(12, lr.height * sy - 6);
      roundRectPath(ctx, bx, by, bw, bh, 5);
      ctx.fillStyle = colors[id] || "#475569";
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.font = "700 10px -apple-system, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(id.slice(0, 8).toUpperCase(), bx + bw / 2, by + bh / 2 + 3.5);
      ctx.textAlign = "left";
    });
  }

  // Keep JPEG sharp (768x480, <= 48 KB base64) so Qwen3-VL reads every macOS icon, text & button accurately
  let jpegDataUrl = "";
  for (const q of [0.78, 0.68, 0.56, 0.42]) {
    jpegDataUrl = canvas.toDataURL("image/jpeg", q);
    if (jpegDataUrl.length <= 48_000) break;
  }

  const { elements, openApps } = extractInteractiveElements();
  return {
    jpegDataUrl,
    jpegBytes: jpegDataUrl.length,
    captureMs: Math.round(performance.now() - t0),
    elements,
    openApps
  };
}
