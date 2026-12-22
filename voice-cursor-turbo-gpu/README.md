# Voice Cursor Turbo GPU (FlyMy.AI)

Ultra-fast GPU-accelerated alternative to `voice-cursor/open-voice-cursor` and OpenAI Skydive, deployed on FlyMy.AI via Agents MCP.

## Speed Optimizations
1. **6-token Line-Streamed Action DSL** (`C 512 340`, `O Calculator`, `T Hello`, `K Left`) instead of 70-token verbose JSON - cuts decode latency by ~5x and executes actions mid-stream on newline.
2. **Visual Token Compression (`max_pixels: 262144`) + vLLM Prefix Caching** on `Qwen/Qwen3-VL-4B-Instruct` - cuts prefill tokens by 3-4x while keeping system instructions warm in GPU KV cache.
3. **Cached SSE Relay (`flymy.connect("turbo_stream")`)** - zero per-turn handshake overhead.
4. **Built-in Live Benchmarks**:
   - **Speed Grid (10 targets)** directly racing against OpenAI Skydive (`704 ms`) and `open-voice-cursor` (`912 ms`).
   - **2048 Turbo Arena** streaming 2-token move commands (`K Left` / `K Down` / `K Right` / `K Up`).
   - **Fullscreen macOS Desktop** with live RU/EN Web Speech API + green mic volume meter.
5. **Zero-Dependency Local Real-Mac Client** (`client/turbo_mac_cursor.py`) using the exact same warm GPU relay.
