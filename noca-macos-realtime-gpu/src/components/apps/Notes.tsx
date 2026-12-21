import React, { useEffect, useRef, useSyncExternalStore } from "react";
import { mergeNocaDesktopHooks, nocaDesktopStore } from "~/voice/nocaDesktopStore";

export default function Notes() {
  const snap = useSyncExternalStore(
    (cb) => nocaDesktopStore.subscribe(cb),
    () => nocaDesktopStore.getSnapshot()
  );
  const editorRef = useRef<HTMLTextAreaElement>(null);

  const activeNote =
    snap.notes.find((n) => n.id === snap.activeNoteId) || snap.notes[0];
  const activeGenForPane = snap.activeGenByPane[activeNote.id] ?? null;

  useEffect(() => {
    mergeNocaDesktopHooks({});
  }, []);

  useEffect(() => {
    const t = setTimeout(() => editorRef.current?.focus(), 40);
    return () => clearTimeout(t);
  }, [snap.activeNoteId]);

  const notesA = snap.notes.find((n) => n.id === "notes-a");
  const notesB = snap.notes.find((n) => n.id === "notes-b");

  return (
    <div
      id="macos-notes-app"
      data-active-note={activeNote.id}
      data-observation-hash={snap.observationHash}
      className="w-full h-full flex bg-[#fdfcf8] dark:bg-[#1e1e20] text-[#1d1d1f] dark:text-[#f5f5f7] select-text"
    >
      {/* Left sidebar */}
      <aside className="w-48 border-r border-black/10 dark:border-white/10 bg-[#f6f3ea] dark:bg-[#252528] flex flex-col">
        <div className="px-3 py-2 flex items-center justify-between border-b border-black/10 dark:border-white/10">
          <span className="text-xs font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-400">
            NOCA Notes
          </span>
          <button
            type="button"
            data-vc-label="New Note button"
            onClick={() => nocaDesktopStore.addNote()}
            className="px-2 py-0.5 text-xs font-semibold rounded bg-amber-400/90 hover:bg-amber-400 text-black cursor-pointer"
          >
            + New
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-1.5 space-y-1">
          {snap.notes.map((n) => {
            const selected = n.id === activeNote.id;
            const streamingGen = snap.activeGenByPane[n.id];
            return (
              <button
                key={n.id}
                id={`note-tab-${n.id}`}
                type="button"
                data-note-id={n.id}
                data-vc-label={n.title}
                onClick={() => nocaDesktopStore.focusNote(n.id)}
                className={`w-full text-left px-2.5 py-2 rounded-lg transition cursor-pointer ${
                  selected
                    ? "bg-amber-300/65 dark:bg-amber-500/25 font-semibold ring-1 ring-amber-500/40"
                    : "hover:bg-black/5 dark:hover:bg-white/5"
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs truncate">{n.title}</span>
                  {typeof streamingGen === "number" && (
                    <span className="px-1 py-0.2 rounded text-[9px] font-mono bg-emerald-500/25 text-emerald-700 dark:text-emerald-300">
                      LIVE #{streamingGen}
                    </span>
                  )}
                </div>
                <div className="text-[11px] opacity-60 truncate mt-0.5">
                  {n.body ? n.body.split("\n")[0] : "Empty pane"}
                </div>
              </button>
            );
          })}
        </div>

        <div className="px-2.5 py-2 border-t border-black/10 dark:border-white/10 text-[10px] font-mono space-y-0.5 opacity-80">
          <div className="truncate" title={snap.observationHash}>
            obs: {snap.observationHash.slice(0, 17)}
          </div>
          <div>
            journal: {snap.journal.length} save{snap.journal.length === 1 ? "" : "s"}
          </div>
        </div>
      </aside>

      {/* Main editor */}
      <main className="flex-1 flex flex-col bg-[#fffef9] dark:bg-[#1c1c1e] min-w-0">
        <div className="px-3.5 py-2 border-b border-black/5 dark:border-white/10 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm font-semibold truncate">{activeNote.title}</span>
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-black/5 dark:bg-white/10 opacity-75">
              {activeNote.id}
            </span>
            {typeof activeGenForPane === "number" && (
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-700 dark:text-emerald-300">
                SSE gen #{activeGenForPane}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="text-[11px] opacity-55">{activeNote.updatedAt}</span>
            <button
              id="noca-save-note-btn"
              type="button"
              data-vc-label="Save Note"
              onClick={() => nocaDesktopStore.saveNote(activeNote.id)}
              className="px-2.5 py-1 rounded-md text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white shadow-sm transition cursor-pointer"
            >
              Save Note
            </button>
          </div>
        </div>

        <textarea
          ref={editorRef}
          id="macos-notes-editor"
          data-vc-label="Notes editor"
          data-active-note={activeNote.id}
          data-generation-id={activeGenForPane ?? ""}
          value={activeNote.body}
          onChange={(e) => nocaDesktopStore.updateNoteBody(activeNote.id, e.target.value)}
          placeholder="Click 'Stream SSE -> Note' in the NOCA HUD or type here, then click Save Note..."
          className="flex-1 w-full p-4 bg-transparent resize-none outline-none text-sm leading-relaxed font-sans text-[#1d1d1f] dark:text-[#f5f5f7]"
        />

        {/* Compact NOCA pane & journal footer */}
        <div className="px-3.5 py-1.5 border-t border-black/5 dark:border-white/10 bg-[#f8f6ef] dark:bg-[#232326] flex items-center justify-between gap-2 text-[10px] font-mono">
          <div className="flex items-center gap-3 truncate">
            <span>Notes A: {(notesA?.body || "").length} chars</span>
            <span>Notes B: {(notesB?.body || "").length} chars</span>
          </div>
          <div className="truncate opacity-75">
            {snap.lastSavedEntry
              ? `Last save: ${snap.lastSavedEntry.noteId} · ${snap.lastSavedEntry.bodySha256.slice(0, 17)}`
              : "No saved journal entries yet"}
          </div>
        </div>
      </main>
    </div>
  );
}
