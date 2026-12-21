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
            <div>macOS Voice Cursor OS on FlyMy.AI</div>
            <div className="text-green-300">
              GPU: NVIDIA RTX 4090 (Qwen/Qwen3-VL-4B-Instruct)
            </div>
            <div className="text-sky-300">
              STT: Server-side FlyMy Whisper via WebSocket Hub
            </div>
          </div>
        )
      },
      {
        id: "flymy-yaml",
        title: "flymy.yaml",
        type: "file",
        content: "modules: [vllm (rtx-4090), hub (stack-node@1 WS), web (site-bridge)]"
      }
    ]
  },
  {
    id: "readme",
    title: "README.md",
    type: "file",
    content: "Welcome to macOS Voice Cursor OS powered by FlyMy.AI RTX 4090 GPU."
  },
  {
    id: "gpu-bench",
    title: "gpu-bench.txt",
    type: "file",
    content: "Qwen/Qwen3-VL-4B-Instruct · RTX 4090 · prefix-caching ON · ~500ms vision turn"
  }
];

export default terminal;
