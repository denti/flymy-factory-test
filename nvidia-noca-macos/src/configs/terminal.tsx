import type { TerminalData } from "~/types";

const terminal: TerminalData[] = [
  {
    id: "projects",
    title: "projects",
    type: "folder",
    children: [
      {
        id: "voice-cursor",
        title: "voice-cursor.md",
        type: "file",
        content: (
          <div className="py-1">
            <div>macOS Voice Cursor OS - Cloud Provider VLM on FlyMy.AI</div>
            <div className="text-green-300">
              Vision + STT: gemini-3.8-flash (thinking_level: low · Zero GPU)
            </div>
            <div className="text-sky-300">
              Availability: Instant · 0s cold start · Always online 24/7
            </div>
          </div>
        )
      },
      {
        id: "flymy-yaml",
        title: "flymy.yaml",
        type: "file",
        content: "resources: [vlm (gemini-3.8-flash)], modules: [web (site-bridge page_call:model)]"
      }
    ]
  },
  {
    id: "readme",
    title: "README.md",
    type: "file",
    content: "Welcome to macOS Voice Cursor OS powered by Cloud Provider VLM (gemini-3.8-flash, Zero GPU)."
  },
  {
    id: "cloud-vlm-info",
    title: "cloud-vlm.txt",
    type: "file",
    content: "gemini-3.8-flash · thinking_level=low · page_call:model · Zero GPU · 0s cold start"
  }
];

export default terminal;
