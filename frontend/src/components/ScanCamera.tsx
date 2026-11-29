import { useEffect, useRef, useState } from "react";
import { detectCorners } from "../utils/scanImage";
import type { Corners } from "../utils/scanImage";

/** Cámara en vivo: marca la hoja mientras apuntas y la captura sola cuando se queda quieta (o con el botón). */
export default function ScanCamera({ count, lastThumb, onCapture, onClose }: { count: number; lastThumb?: string; onCapture: (f: File) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [corners, setCorners] = useState<Corners | null>(null);
  const [err, setErr] = useState("");
  const [auto, setAuto] = useState(true);
  const [flash, setFlash] = useState(false);
  const [torch, setTorch] = useState(false);
  const stable = useRef(0);
  const prev = useRef<Corners | null>(null);
  const cooling = useRef(0);
  const busy = useRef(false);
  const autoRef = useRef(auto);
  autoRef.current = auto;

  useEffect(() => {
    let alive = true;
    navigator.mediaDevices?.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 4096 }, height: { ideal: 3072 } }, audio: false })
      .then((s) => { if (!alive) { s.getTracks().forEach((t) => t.stop()); return; } stream.current = s; if (video.current) { video.current.srcObject = s; void video.current.play(); } })
      .catch(() => setErr("No se pudo abrir la cámara. Usa «Subir imágenes» o «Foto del teléfono»."));
    return () => { alive = false; stream.current?.getTracks().forEach((t) => t.stop()); };
  }, []);

  const grab = (max: number): Promise<Blob | null> => new Promise((res) => {
    const v = video.current;
    if (!v || !v.videoWidth) return res(null);
    const k = Math.min(1, max / Math.max(v.videoWidth, v.videoHeight));
    const c = document.createElement("canvas");
    c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k);
    c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height);
    c.toBlob((b) => res(b), "image/jpeg", max > 1000 ? 0.95 : 0.7);
  });

  const shoot = async () => {
    const b = await grab(5000);
    if (!b) return;
    setFlash(true); window.setTimeout(() => setFlash(false), 150);
    cooling.current = Date.now() + 2200;           // tiempo para cambiar de hoja
    stable.current = 0;
    onCapture(new File([b], `hoja-${Date.now()}.jpg`, { type: "image/jpeg" }));
  };

  useEffect(() => {
    const t = window.setInterval(async () => {
      if (busy.current || err) return;
      busy.current = true;
      try {
        const b = await grab(360);
        if (!b) return;
        const c = await detectCorners(b);
        setCorners(c);
        const p = prev.current;
        const same = !!c && !!p && c.every((q, i) => Math.abs(q[0] - p[i][0]) + Math.abs(q[1] - p[i][1]) < 0.03);
        stable.current = c && same ? stable.current + 1 : 0;
        prev.current = c;
        if (autoRef.current && stable.current >= 3 && Date.now() > cooling.current) void shoot();
      } catch { /* sin red: se sigue intentando */ } finally { busy.current = false; }
    }, 450);
    return () => window.clearInterval(t);
  }, [err]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleTorch = async () => {
    const tr = stream.current?.getVideoTracks()[0];
    try { await tr?.applyConstraints({ advanced: [{ torch: !torch } as MediaTrackConstraintSet] }); setTorch(!torch); } catch { /* sin linterna */ }
  };

  return (
    <div className="fixed inset-0 z-[80] flex flex-col bg-black text-white">
      <div className="relative min-h-0 flex-1">
        {err ? <div className="flex h-full items-center justify-center p-6 text-center text-sm">{err}</div> : (
          <>
            <video ref={video} playsInline muted className="h-full w-full object-contain" />
            {corners && <PolyOverlay video={video} corners={corners} ready={stable.current >= 2} />}
            {flash && <div className="absolute inset-0 bg-white/70" />}
          </>
        )}
        <div className="absolute left-0 right-0 top-0 flex items-center justify-between bg-gradient-to-b from-black/70 to-transparent p-3 text-sm">
          <span>{corners ? (stable.current >= 2 ? "Hoja detectada · quieto…" : "Hoja detectada") : "Apunta a la hoja"}</span>
          <span>{count} hoja{count === 1 ? "" : "s"}</span>
        </div>
      </div>
      <div className="flex items-center justify-between gap-2 bg-black/90 p-3" style={{ paddingBottom: "max(12px, env(safe-area-inset-bottom))" }}>
        <div className="flex w-24 items-center gap-2">
          {lastThumb ? <img src={lastThumb} alt="Última hoja" className="h-12 w-12 rounded border border-white/40 object-cover" /> : <span className="h-12 w-12" />}
        </div>
        <button className="h-16 w-16 rounded-full border-4 border-white bg-white/90 active:scale-95 disabled:opacity-40" disabled={!!err} onClick={() => void shoot()} aria-label="Tomar foto" />
        <div className="flex w-24 flex-col items-end gap-1 text-xs">
          <label className="flex items-center gap-1"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />Auto</label>
          <button className="rounded border border-white/40 px-2 py-0.5" onClick={() => void toggleTorch()}>{torch ? "Luz ✓" : "Luz"}</button>
          <button className="rounded bg-cyan-500 px-3 py-1 font-semibold text-black" onClick={onClose}>Listo</button>
        </div>
      </div>
    </div>
  );
}

/** Contorno de la hoja sobre el video (el video usa object-contain: se calcula el rectángulo real). */
function PolyOverlay({ video, corners, ready }: { video: React.RefObject<HTMLVideoElement>; corners: Corners; ready: boolean }) {
  const v = video.current;
  if (!v || !v.videoWidth) return null;
  const bw = v.clientWidth, bh = v.clientHeight;
  const k = Math.min(bw / v.videoWidth, bh / v.videoHeight);
  const w = v.videoWidth * k, h = v.videoHeight * k;
  const ox = (bw - w) / 2, oy = (bh - h) / 2;
  const pts = corners.map(([x, y]) => `${ox + x * w},${oy + y * h}`).join(" ");
  return (
    <svg className="pointer-events-none absolute inset-0 h-full w-full">
      <polygon points={pts} fill={ready ? "rgba(34,197,94,.22)" : "rgba(56,208,247,.18)"} stroke={ready ? "#22c55e" : "#38d0f7"} strokeWidth="3" />
    </svg>
  );
}
