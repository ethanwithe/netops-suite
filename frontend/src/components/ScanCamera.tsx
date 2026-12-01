import { useEffect, useRef, useState } from "react";
import { detectCorners } from "../utils/scanImage";
import type { Corners } from "../utils/scanImage";

/** Cámara en vivo: marca la hoja mientras apuntas y la captura sola cuando se queda quieta (o con el botón). */
export interface ScanReview {
  thumb: string; busy: boolean; index: number; total: number; filename: string;
  canSave: boolean; saving: boolean; hint: string; savedMsg: string;
}

export default function ScanCamera({ count, lastThumb, review, onCapture, onClose, onRepeat, onDelete, onNext, onSave, onView, onPrevPage, onNextPage }: {
  count: number; lastThumb?: string; review: ScanReview | null; onCapture: (f: File) => void; onClose: () => void;
  onRepeat: () => void; onDelete: () => void; onNext: () => void; onSave: () => void; onView: () => void; onPrevPage: () => void; onNextPage: () => void;
}) {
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
  const [torchOk, setTorchOk] = useState(true);
  const autoRef = useRef(auto);
  autoRef.current = auto;
  const reviewing = useRef(false);
  reviewing.current = !!review;
  useEffect(() => { if (!review) { stable.current = 0; prev.current = null; cooling.current = Date.now() + 1500; } }, [!!review]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let alive = true;
    navigator.mediaDevices?.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 4096 }, height: { ideal: 3072 } }, audio: false })
      .then((s) => { if (!alive) { s.getTracks().forEach((t) => t.stop()); return; } stream.current = s;
        try { const caps = s.getVideoTracks()[0]?.getCapabilities?.() as (MediaTrackCapabilities & { torch?: boolean }) | undefined; if (caps && caps.torch === false) setTorchOk(false); } catch { /* sin datos */ }
        if (video.current) { video.current.srcObject = s; void video.current.play(); } })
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
      if (busy.current || err || reviewing.current) return;
      busy.current = true;
      try {
        const b = await grab(360);
        if (!b) return;
        const c = await detectCorners(b);
        setCorners(c);
        const p = prev.current;
        const same = !!c && !!p && c.every((q, i) => Math.abs(q[0] - p[i][0]) + Math.abs(q[1] - p[i][1]) < 0.03);
        const area = c ? Math.abs(c.reduce((a, q, i) => a + q[0] * c[(i + 1) % 4][1] - c[(i + 1) % 4][0] * q[1], 0)) / 2 : 0;
        const big = area >= 0.2;                       // una hoja ocupa buena parte del cuadro; lo demás es ruido
        stable.current = c && big && same ? stable.current + 1 : 0;
        prev.current = c;
        if (autoRef.current && stable.current >= 3 && Date.now() > cooling.current) void shoot();
      } catch { /* sin red: se sigue intentando */ } finally { busy.current = false; }
    }, 450);
    return () => window.clearInterval(t);
  }, [err]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleTorch = async () => {
    const tr = stream.current?.getVideoTracks()[0];
    try { await tr?.applyConstraints({ advanced: [{ torch: !torch } as MediaTrackConstraintSet] }); setTorch(!torch); } catch { setTorchOk(false); }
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
          <span className="flex items-center gap-3">
            <span>{count} hoja{count === 1 ? "" : "s"}</span>
            <button aria-label="Flash" title={torchOk ? (torch ? "Apagar flash" : "Encender flash") : "Este dispositivo no tiene flash"}
              className={`flex h-9 w-9 items-center justify-center rounded-full border ${torch ? "border-yellow-300 bg-yellow-400 text-black" : "border-white/50 bg-black/40 text-white"} ${torchOk ? "" : "opacity-40"}`}
              onClick={() => void toggleTorch()}>
              <svg viewBox="0 0 24 24" width="20" height="20" fill={torch ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
                <path d="M13 2 4 14h7l-1 8 9-12h-7z" />{!torch && <path d="M3 3l18 18" />}
              </svg>
            </button>
          </span>
        </div>
        {review && <ReviewSheet r={review} onRepeat={onRepeat} onDelete={onDelete} onNext={onNext} onSave={onSave} onPrev={onPrevPage} onForward={onNextPage} nextLabel="Seguir escaneando" />}
      </div>
      <div className="flex items-center justify-between gap-2 bg-black/90 p-3" style={{ paddingBottom: "max(12px, env(safe-area-inset-bottom))" }}>
        <div className="flex w-24 items-center gap-2">
          {lastThumb
            ? <button aria-label="Ver las hojas escaneadas" title="Ver las hojas escaneadas" onClick={onView} className="relative"><img src={lastThumb} alt="Última hoja" className="h-12 w-12 rounded border border-white/40 object-cover" /><span className="absolute -right-1 -top-1 rounded-full bg-cyan-500 px-1.5 text-[10px] font-bold text-black">{count}</span></button>
            : <span className="h-12 w-12" />}
        </div>
        <button className="h-16 w-16 rounded-full border-4 border-white bg-white/90 active:scale-95 disabled:opacity-40" disabled={!!err} onClick={() => void shoot()} aria-label="Tomar foto" />
        <div className="flex w-24 flex-col items-end gap-1 text-xs">
          <label className="flex items-center gap-1"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />Auto</label>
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


/** Vista de una hoja (recién tomada o ya guardada en la lista): se puede abrir las veces que quieras, dentro y fuera de la cámara. */
export function ReviewSheet({ r, onRepeat, onDelete, onNext, onSave, onPrev, onForward, onAdjust, nextLabel = "Otra hoja", fixed = false }: {
  r: ScanReview; onRepeat?: () => void; onDelete: () => void; onNext: () => void; onSave: () => void;
  onPrev?: () => void; onForward?: () => void; onAdjust?: () => void; nextLabel?: string; fixed?: boolean;
}) {
  const btn = "flex flex-col items-center gap-0.5 rounded-lg border border-white/30 bg-white/10 px-2 py-2 text-[11px] active:scale-95 disabled:opacity-40";
  const n = 3 + (onRepeat ? 1 : 0) + (onAdjust ? 1 : 0);
  return (
    <div className={`${fixed ? "fixed inset-0 z-[80]" : "absolute inset-0 z-10"} flex flex-col bg-black/95 text-white`}>
      <div className="flex items-center justify-between p-3 text-sm">
        <b>Hoja {r.index} de {r.total}</b>
        <span className="text-xs text-white/60">{r.busy ? "Procesando…" : "Así quedará"}</span>
      </div>
      <div className="relative min-h-0 flex-1 px-3">
        {r.thumb ? <img src={r.thumb} alt={`Hoja ${r.index}`} className="mx-auto h-full max-w-full rounded bg-white object-contain" /> : null}
        {r.busy && <div className="absolute inset-0 flex items-center justify-center"><span className="rounded bg-black/70 px-3 py-1 text-sm">Procesando…</span></div>}
        {r.total > 1 && onPrev && <button className="absolute left-4 top-1/2 -translate-y-1/2 rounded-full bg-white/25 px-3 py-2 text-2xl" onClick={onPrev} aria-label="Hoja anterior">‹</button>}
        {r.total > 1 && onForward && <button className="absolute right-4 top-1/2 -translate-y-1/2 rounded-full bg-white/25 px-3 py-2 text-2xl" onClick={onForward} aria-label="Hoja siguiente">›</button>}
      </div>
      {(r.hint || r.savedMsg) && <p className={`px-3 pt-2 text-center text-xs ${r.savedMsg ? "text-emerald-300" : "text-amber-300"}`}>{r.savedMsg || r.hint}</p>}
      <div className="grid gap-2 p-3" style={{ gridTemplateColumns: `repeat(${n + 2}, minmax(0, 1fr))`, paddingBottom: "max(12px, env(safe-area-inset-bottom))" }}>
        {onRepeat && <button className={btn} onClick={onRepeat}><span className="text-lg">↺</span>Repetir</button>}
        {onAdjust && <button className={btn} onClick={onAdjust}><span className="text-lg">✎</span>Ajustar</button>}
        <a className={`${btn} ${r.thumb ? "" : "pointer-events-none opacity-40"}`} href={r.thumb} download={r.filename}><span className="text-lg">⭳</span>Descargar</a>
        <button className={`${btn} text-red-300`} onClick={onDelete}><span className="text-lg">🗑</span>Eliminar</button>
        <button className={btn} onClick={onNext} disabled={r.busy}><span className="text-lg">{fixed ? "✕" : "＋"}</span>{nextLabel}</button>
        <button className={`${btn} !border-cyan-400 !bg-cyan-500 font-semibold text-black`} disabled={!r.canSave || r.saving} onClick={onSave}><span className="text-lg">{r.saving ? "…" : "✓"}</span>{r.saving ? "Guardando" : "Guardar"}</button>
      </div>
    </div>
  );
}
