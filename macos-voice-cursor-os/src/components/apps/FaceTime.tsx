import React, { useEffect, useRef, useState } from "react";

export default function FaceTime() {
  const [active, setActive] = useState(false);
  const [status, setStatus] = useState("Camera idle - click Start Camera to stream via FlyMy media bridge");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const handleRef = useRef<any>(null);

  const stop = () => {
    setActive(false);
    if (handleRef.current) {
      try {
        handleRef.current.stop();
      } catch {}
      handleRef.current = null;
    }
    setStatus("Camera stopped");
  };

  const start = async () => {
    if (active) {
      stop();
      return;
    }
    const fm = (window as any).flymy;
    if (!fm?.camera?.start) {
      setStatus("Open inside FlyMy.AI to stream live camera frames");
      return;
    }
    try {
      setStatus("Starting FlyMy camera bridge...");
      const handle = await fm.camera.start({ onEnd: () => stop() });
      handleRef.current = handle;
      setActive(true);
      setStatus("Live camera connected");
      (async () => {
        while (handleRef.current === handle) {
          try {
            const frame = await handle.nextFrame();
            if (handleRef.current !== handle) break;
            const canvas = canvasRef.current;
            if (canvas && frame?.jpeg) {
              const ctx = canvas.getContext("2d");
              const blob = new Blob([frame.jpeg], { type: "image/jpeg" });
              const bmp = await createImageBitmap(blob);
              if (ctx) {
                ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
              }
              bmp.close();
            }
          } catch {
            stop();
            break;
          }
        }
      })();
    } catch (e: any) {
      setStatus(`Camera error: ${e?.message || e}`);
    }
  };

  useEffect(() => () => stop(), []);

  return (
    <div className="w-full h-full flex bg-zinc-900 text-white">
      <div className="w-56 p-4 border-r border-white/10 flex flex-col justify-between bg-zinc-950/80">
        <div className="space-y-3">
          <div className="text-sm font-semibold">FaceTime Studio</div>
          <p className="text-xs text-white/60 leading-relaxed">{status}</p>
          <button
            type="button"
            data-vc-label={active ? "Stop Camera" : "Start Camera"}
            onClick={start}
            className={`w-full py-2 px-3 rounded-lg text-xs font-semibold cursor-pointer ${
              active ? "bg-red-500 hover:bg-red-400" : "bg-emerald-600 hover:bg-emerald-500"
            }`}
          >
            {active ? "Stop Camera" : "Start Camera"}
          </button>
        </div>
        <div className="text-[11px] text-white/40">FlyMy.AI Media Bridge</div>
      </div>
      <div className="flex-1 flex items-center justify-center bg-black relative">
        <canvas ref={canvasRef} width={480} height={300} className="w-full h-full object-contain" />
        {!active && (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-white/50 text-xs">
            <span className="i-ion:videocam text-3xl mb-2 opacity-60" />
            <span>Camera Preview Paused</span>
          </div>
        )}
      </div>
    </div>
  );
}
