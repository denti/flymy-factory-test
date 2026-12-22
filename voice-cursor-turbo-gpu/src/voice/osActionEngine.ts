export interface OsAction {
  kind: "CLICK" | "DOUBLE_CLICK" | "TYPE" | "KEY" | "OPEN_APP" | "CLOSE_APP" | "CALC" | "DONE";
  x?: number | null;
  y?: number | null;
  label?: string;
  text?: string;
  key?: string;
  app?: string;
  expr?: string;
}

export interface ActionCallbacks {
  onMoveCursor: (nx: number, ny: number, tag: string) => void;
  onClickRipple: (nx: number, ny: number) => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let lastTypedTarget: HTMLElement | null = null;

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) {
    setter.call(el, value);
  } else {
    el.value = value;
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function dispatchPointerClick(el: Element, clientX: number, clientY: number, dbl = false) {
  const opts = { bubbles: true, cancelable: true, view: window, clientX, clientY, button: 0 };
  try {
    el.dispatchEvent(new PointerEvent("pointerdown", opts));
  } catch {}
  el.dispatchEvent(new MouseEvent("mousedown", opts));
  try {
    el.dispatchEvent(new PointerEvent("pointerup", opts));
  } catch {}
  el.dispatchEvent(new MouseEvent("mouseup", opts));
  el.dispatchEvent(new MouseEvent("click", opts));
  if (dbl) {
    el.dispatchEvent(new MouseEvent("dblclick", opts));
  }
}

function findEditableTarget(hit: Element | null): HTMLElement | null {
  if (hit) {
    if (
      hit instanceof HTMLInputElement ||
      hit instanceof HTMLTextAreaElement ||
      (hit instanceof HTMLElement && hit.isContentEditable)
    ) {
      return hit;
    }
    const inner = hit.querySelector<HTMLElement>(
      "textarea, input:not([readonly]), [contenteditable='true']"
    );
    if (inner) return inner;
    const win = hit.closest("[data-vc-window], .spotlight");
    if (win) {
      const inputs = Array.from(
        win.querySelectorAll<HTMLElement>("textarea, input:not([readonly]), [contenteditable='true']")
      );
      if (inputs.length) return inputs[inputs.length - 1];
    }
  }
  // Fallback to currently active editable element or highest-z-index open window's input
  const active = document.activeElement;
  if (
    active instanceof HTMLInputElement ||
    active instanceof HTMLTextAreaElement ||
    (active instanceof HTMLElement && active.isContentEditable)
  ) {
    if (!(active as HTMLInputElement).readOnly && !active.closest("#vc-hud-root")) {
      return active;
    }
  }
  const openWins = Array.from(document.querySelectorAll<HTMLElement>("[data-vc-window]")).sort(
    (a, b) => (Number(b.style.zIndex) || 0) - (Number(a.style.zIndex) || 0)
  );
  for (const w of openWins) {
    const inputs = Array.from(
      w.querySelectorAll<HTMLElement>("input:not([readonly]), textarea:not([readonly]), [contenteditable='true']")
    );
    if (inputs.length) return inputs[inputs.length - 1];
  }
  const notesEd = document.getElementById("macos-notes-editor");
  if (notesEd) return notesEd;
  const termInputs = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[id^="terminal-input-"]:not([readonly])')
  );
  if (termInputs.length) return termInputs[termInputs.length - 1];
  return null;
}

export async function executeOsAction(
  action: OsAction,
  cb: ActionCallbacks
): Promise<{ ok: boolean; detail: string }> {
  if (action.kind === "DONE") {
    return { ok: true, detail: "DONE" };
  }

  const vw = Math.max(1, window.innerWidth);
  const vh = Math.max(1, window.innerHeight);

  const APP_ALIAS_MAP: Record<string, string> = {
    notes: "notes",
    note: "notes",
    "заметки": "notes",
    "заметку": "notes",
    "блокнот": "notes",
    calculator: "calculator",
    calc: "calculator",
    "калькулятор": "calculator",
    "кальк": "calculator",
    terminal: "terminal",
    term: "terminal",
    zsh: "terminal",
    "терминал": "terminal",
    "консоль": "terminal",
    safari: "safari",
    browser: "safari",
    "сафари": "safari",
    "браузер": "safari",
    turbobench: "turbobench",
    bench: "turbobench",
    speedgrid: "turbobench",
    "turbo bench": "turbobench",
    "2048": "turbobench",
    "бенчмарк": "turbobench",
    "турбобенч": "turbobench",
    facetime: "facetime",
    camera: "facetime",
    "фейстайм": "facetime",
    "камера": "facetime",
    launchpad: "launchpad",
    "лаунчпад": "launchpad",
    vscode: "terminal"
  };

  if (action.kind === "OPEN_APP") {
    const rawApp = String(action.app || "").trim().toLowerCase();
    const appId = APP_ALIAS_MAP[rawApp] || rawApp;
    const dockEl =
      document.getElementById(`dock-${appId}`) ||
      document.querySelector<HTMLElement>(`.dock [data-vc-label*="${appId}" i]`);
    if (!dockEl) {
      return { ok: false, detail: `App "${rawApp}" not found in Dock` };
    }
    const r = dockEl.getBoundingClientRect();
    const px = r.left + r.width / 2;
    const py = r.top + r.height / 2;
    const nx = Math.max(0, Math.min(1000, Math.round((px / vw) * 1000)));
    const ny = Math.max(0, Math.min(1000, Math.round((py / vh) * 1000)));
    cb.onMoveCursor(nx, ny, `OPEN ${appId}`);
    cb.onClickRipple(nx, ny);
    dispatchPointerClick(dockEl, px, py, false);
    // Wait up to 160ms for React to mount the newly opened window so streamed T/CALC/K never races
    for (let i = 0; i < 8; i++) {
      const mounted = document.querySelector<HTMLElement>(`[data-vc-window="${appId}"]`);
      if (mounted && mounted.offsetWidth > 20) break;
      await sleep(20);
    }
    return { ok: true, detail: `OPEN_APP ${appId} (Dock @ ${nx},${ny})` };
  }

  if (action.kind === "CLOSE_APP") {
    const rawApp = String(action.app || "").trim().toLowerCase();
    const appId = APP_ALIAS_MAP[rawApp] || rawApp;
    const openWins = Array.from(document.querySelectorAll<HTMLElement>("[data-vc-window]"))
      .filter((w) => {
        const st = getComputedStyle(w);
        return st.visibility !== "hidden" && st.opacity !== "0" && w.offsetWidth > 20;
      })
      .sort((a, b) => (Number(b.style.zIndex) || 0) - (Number(a.style.zIndex) || 0));
    const targetWin =
      (appId && appId !== "window" && appId !== "current" && appId !== "окно"
        ? openWins.find((w) => (w.getAttribute("data-vc-window") || "").toLowerCase() === appId)
        : null) || openWins[0];
    if (!targetWin) {
      return { ok: false, detail: `No open window to close (${rawApp || "active"})` };
    }
    const closeBtn =
      targetWin.querySelector<HTMLElement>('[data-vc-label*="Close" i], button[aria-label*="Close" i]') ||
      targetWin.querySelector<HTMLElement>(".traffic-lights button, button");
    if (!closeBtn) {
      return { ok: false, detail: `Close button not found for ${targetWin.getAttribute("data-vc-window")}` };
    }
    const r = closeBtn.getBoundingClientRect();
    const px = r.left + r.width / 2;
    const py = r.top + r.height / 2;
    const nx = Math.max(0, Math.min(1000, Math.round((px / vw) * 1000)));
    const ny = Math.max(0, Math.min(1000, Math.round((py / vh) * 1000)));
    cb.onMoveCursor(nx, ny, `CLOSE ${targetWin.getAttribute("data-vc-window") || "window"}`);
    cb.onClickRipple(nx, ny);
    dispatchPointerClick(closeBtn, px, py, false);
    return { ok: true, detail: `CLOSE_APP ${targetWin.getAttribute("data-vc-window")} @ (${nx},${ny})` };
  }

  if (action.kind === "CALC") {
    const expr = String(action.expr || "").replace(/x|×/gi, "*").replace(/÷/g, "/").replace(/\s+/g, "");
    const keyMap: Record<string, string[]> = {
      "*": ["×", "*", "multiply"],
      "/": ["÷", "/", "divide"],
      "-": ["−", "-", "minus"],
      "+": ["+", "plus"],
      "=": ["=", "equals"]
    };
    const calcWin = document.querySelector<HTMLElement>('[data-vc-window="calculator"]');
    if (!calcWin) {
      const dockCalc = document.getElementById("dock-calculator");
      if (dockCalc) {
        const r = dockCalc.getBoundingClientRect();
        dispatchPointerClick(dockCalc, r.left + r.width / 2, r.top + r.height / 2, false);
        await sleep(16);
      }
    }
    const win = document.querySelector<HTMLElement>('[data-vc-window="calculator"]');
    if (!win) return { ok: false, detail: "Calculator window not open" };
    const btns = Array.from(win.querySelectorAll<HTMLElement>("button"));
    const seq = [...expr.split(""), "="];
    let pressed = 0;
    for (const ch of seq) {
      const targets = keyMap[ch] || [ch];
      const btn = btns.find((b) => {
        const t = (b.textContent || "").trim().toLowerCase();
        const lbl = (b.getAttribute("data-vc-label") || "").toLowerCase();
        return targets.some((k) => t === k.toLowerCase() || lbl.endsWith(` ${k.toLowerCase()}`) || lbl === k.toLowerCase());
      });
      if (btn) {
        const r = btn.getBoundingClientRect();
        const px = r.left + r.width / 2;
        const py = r.top + r.height / 2;
        cb.onMoveCursor(Math.round((px / vw) * 1000), Math.round((py / vh) * 1000), `CALC ${ch}`);
        cb.onClickRipple(Math.round((px / vw) * 1000), Math.round((py / vh) * 1000));
        dispatchPointerClick(btn, px, py, false);
        pressed++;
      }
    }
    return { ok: pressed > 0, detail: `CALC ${expr}= (${pressed} keys)` };
  }

  if (action.kind === "CLICK" || action.kind === "DOUBLE_CLICK") {
    const nx = Math.max(0, Math.min(1000, Number(action.x ?? 500)));
    const ny = Math.max(0, Math.min(1000, Number(action.y ?? 500)));
    const px = (nx / 1000) * vw;
    const py = (ny / 1000) * vh;

    cb.onMoveCursor(nx, ny, action.label ? `CLICK ${action.label}` : "CLICK");
    cb.onClickRipple(nx, ny);

    const hit = document.elementFromPoint(px, py);
    if (!hit || hit.closest("#vc-hud-root, #vc-cursor-layer")) {
      return { ok: false, detail: `No target at (${nx},${ny})` };
    }
    const clickable =
      hit.closest("button, a, li[id^='dock-'], [data-vc-label], input, textarea") || hit;
    if (clickable instanceof HTMLElement) {
      clickable.focus?.();
    }
    dispatchPointerClick(clickable, px, py, action.kind === "DOUBLE_CLICK");
    const targetDesc =
      clickable.getAttribute("data-vc-label") ||
      clickable.id ||
      clickable.textContent?.trim().slice(0, 24) ||
      clickable.tagName;
    return { ok: true, detail: `${action.kind} ${targetDesc} @ (${nx},${ny})` };
  }

  if (action.kind === "TYPE") {
    const text = String(action.text ?? "");
    let hit: Element | null = null;
    if (action.x != null && action.y != null) {
      const nx = Math.max(0, Math.min(1000, Number(action.x)));
      const ny = Math.max(0, Math.min(1000, Number(action.y)));
      const px = (nx / 1000) * vw;
      const py = (ny / 1000) * vh;
      cb.onMoveCursor(nx, ny, `TYPE "${text.slice(0, 18)}"`);
      cb.onClickRipple(nx, ny);
      hit = document.elementFromPoint(px, py);
      if (hit && !hit.closest("#vc-hud-root, #vc-cursor-layer")) {
        dispatchPointerClick(hit, px, py, false);
      }
    }

    const target = findEditableTarget(hit);
    if (!target) {
      return { ok: false, detail: `No editable input found for TYPE "${text}"` };
    }
    // Move cursor nicely onto the actual resolved editor box
    const tr = target.getBoundingClientRect();
    if (tr.width > 10 && tr.height > 10) {
      const tnx = Math.round(((tr.left + Math.min(tr.width * 0.4, 140)) / vw) * 1000);
      const tny = Math.round(((tr.top + Math.min(tr.height * 0.35, 60)) / vh) * 1000);
      cb.onMoveCursor(tnx, tny, `TYPE "${text.slice(0, 18)}"`);
    }
    target.focus();
    lastTypedTarget = target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
      const isNotes = target.id === "macos-notes-editor";
      const nextVal = isNotes && target.value.trim() ? `${target.value}\n${text}` : text;
      setNativeValue(target, nextVal);
    } else if (target.isContentEditable) {
      target.innerText = text;
      target.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return { ok: true, detail: `TYPED "${text}" into #${target.id || target.tagName}` };
  }

  if (action.kind === "KEY") {
    const key = String(action.key || "Enter");
    const target =
      (lastTypedTarget && lastTypedTarget.isConnected && !(lastTypedTarget as HTMLInputElement).readOnly
        ? lastTypedTarget
        : null) ||
      findEditableTarget(null) ||
      (document.activeElement as HTMLElement) ||
      document.body;
    target.focus?.();
    const keyCode = key === "Enter" ? 13 : key === "Escape" ? 27 : key === "Tab" ? 9 : 0;
    const evOpts = {
      key,
      code: key,
      keyCode,
      which: keyCode,
      bubbles: true,
      cancelable: true
    };
    target.dispatchEvent(new KeyboardEvent("keydown", evOpts));
    target.dispatchEvent(new KeyboardEvent("keypress", evOpts));
    target.dispatchEvent(new KeyboardEvent("keyup", evOpts));
    return { ok: true, detail: `KEY ${key} on #${target.id || target.tagName}` };
  }

  return { ok: false, detail: `Unknown action kind` };
}
