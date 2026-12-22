import React, { useEffect, useRef, useState } from "react";

interface NoteItem {
  id: string;
  title: string;
  body: string;
  updatedAt: string;
}

const INITIAL_NOTES: NoteItem[] = [
  {
    id: "quick-note",
    title: "Voice Cursor Scratchpad",
    body: "",
    updatedAt: "Just now"
  },
  {
    id: "cloud-vlm-demo",
    title: "FlyMy.AI Cloud VLM Specs",
    body: "Model: gemini-3.8-flash (thinking_level: low)\nSTT: Server-side FlyMy.AI Cloud VLM\nInfra: Zero GPU · 0s cold start · Always online 24/7",
    updatedAt: "Today"
  }
];

export default function Notes() {
  const [notes, setNotes] = useState<NoteItem[]>(INITIAL_NOTES);
  const [activeId, setActiveId] = useState<string>("quick-note");
  const editorRef = useRef<HTMLTextAreaElement>(null);

  const activeNote = notes.find((n) => n.id === activeId) || notes[0];

  useEffect(() => {
    const t = setTimeout(() => editorRef.current?.focus(), 60);
    return () => clearTimeout(t);
  }, [activeId]);

  const updateBody = (val: string) => {
    setNotes((prev) =>
      prev.map((n) =>
        n.id === activeNote.id ? { ...n, body: val, updatedAt: "Just now" } : n
      )
    );
  };

  const addNote = () => {
    const id = `note-${Date.now()}`;
    const item: NoteItem = {
      id,
      title: `New Note ${notes.length + 1}`,
      body: "",
      updatedAt: "Just now"
    };
    setNotes((prev) => [item, ...prev]);
    setActiveId(id);
  };

  return (
    <div
      id="macos-notes-app"
      className="w-full h-full flex bg-[#fdfcf8] dark:bg-[#1e1e20] text-[#1d1d1f] dark:text-[#f5f5f7] select-text"
    >
      {/* Left sidebar */}
      <aside className="w-48 border-r border-black/10 dark:border-white/10 bg-[#f6f3ea] dark:bg-[#252528] flex flex-col">
        <div className="px-3 py-2.5 flex items-center justify-between border-b border-black/10 dark:border-white/10">
          <span className="text-xs font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-400">
            iCloud Notes
          </span>
          <button
            type="button"
            data-vc-label="New Note button"
            onClick={addNote}
            className="px-2 py-0.5 text-xs font-semibold rounded bg-amber-400/90 hover:bg-amber-400 text-black cursor-pointer"
          >
            + New
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-1.5 space-y-1">
          {notes.map((n) => {
            const selected = n.id === activeNote.id;
            return (
              <button
                key={n.id}
                type="button"
                data-vc-label={`Note ${n.title}`}
                onClick={() => setActiveId(n.id)}
                className={`w-full text-left px-2.5 py-2 rounded-lg transition cursor-pointer ${
                  selected
                    ? "bg-amber-300/60 dark:bg-amber-500/25 font-semibold"
                    : "hover:bg-black/5 dark:hover:bg-white/5"
                }`}
              >
                <div className="text-xs truncate">{n.title}</div>
                <div className="text-[11px] opacity-60 truncate mt-0.5">
                  {n.body ? n.body.split("\n")[0] : "Empty note"}
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Main editor */}
      <main className="flex-1 flex flex-col bg-[#fffef9] dark:bg-[#1c1c1e]">
        <div className="px-4 py-2 border-b border-black/5 dark:border-white/10 flex items-center justify-between">
          <div className="text-sm font-semibold">{activeNote.title}</div>
          <div className="text-[11px] opacity-55">{activeNote.updatedAt}</div>
        </div>
        <textarea
          ref={editorRef}
          id="macos-notes-editor"
          data-vc-label="Notes editor"
          value={activeNote.body}
          onChange={(e) => updateBody(e.target.value)}
          placeholder="Click or say 'Open Notes and type Hello from Cloud VLM'..."
          className="flex-1 w-full p-4 bg-transparent resize-none outline-none text-sm leading-relaxed font-sans text-[#1d1d1f] dark:text-[#f5f5f7]"
        />
      </main>
    </div>
  );
}
