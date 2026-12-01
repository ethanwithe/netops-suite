import { useEffect, useRef, useState } from "react";
import { detectLive } from "../utils/scanImage";
import type { Corners } from "../utils/scanImage";
import { FILTERS } from "../utils/docScan";

/** Cámara en vivo: marca la hoja mientras apuntas y la captura sola cuando se queda quieta (o con el botón). */
export interface ScanReview {
  thumb: string; busy: boolean; index: number; total: number; filename: string;
  canSave: boolean; saving: boolean; hint: string; savedMsg: string; modo?: string;
}

export default function ScanCamera({ count, lastThumb, review, onCapture, onClose, onRepeat, onDelete, onNext, onSave, onView, onPrevPage, onNextPage, onMode, onRotate }: {
  count: number; lastThumb?: string; review: ScanReview | null; onCapture: (f: File) => void; onClose: () => void;
  onRepeat: () => void; onDelete: () => void; onNext: () => void; onSave: () => void; onView: () => void; onPrevPage: () => void; onNextPage: () => void; onMode?: (m: string) => void; onRotate?: () => void;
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

  const [soft, setSoft] = useState(false);          // imagen movida/borrosa
  useEffect(() => {
    // detección en el propio dispositivo (sin red): unas 6 veces por segundo, en un hilo aparte
    const t = window.setInterval(async () => {
      if (busy.current || err || reviewing.current || !video.current) return;
      busy.current = true;
      try {
        const d = await detectLive(video.current, 240);
        if (!d) return;
        setSoft(d.sharp < 6);
        let c = d.quad;
        const p = prev.current;
        const same = !!c && !!p && c.every((q, i) => Math.abs(q[0] - p[i][0]) + Math.abs(q[1] - p[i][1]) < 0.03);
        if (c && p && same) c = c.map((q, i) => [p[i][0] * 0.5 + q[0] * 0.5, p[i][1] * 0.5 + q[1] * 0.5]);   // suaviza el temblor
        const area = c ? Math.abs(c.reduce((a, q, i) => a + q[0] * c![(i + 1) % 4][1] - c![(i + 1) % 4][0] * q[1], 0)) / 2 : 0;
        const big = area >= 0.2;                       // una hoja ocupa buena parte del cuadro; lo demás es ruido
        stable.current = c && big && same && d.sharp >= 6 ? stable.current + 1 : 0;
        prev.current = c;
        setCorners(c);
        if (autoRef.current && stable.current >= 4 && Date.now() > cooling.current) void shoot();
      } catch { /* se sigue intentando */ } finally { busy.current = false; }
    }, 160);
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
        <div className="absolute left-0 right-0 top-0 flex items-center justify-between gap-2 bg-gradient-to-b from-black/70 to-transparent p-3 text-sm">
          <button aria-label="Cerrar" className="flex h-10 w-10 items-center justify-center rounded-full bg-black/45 text-xl" onClick={onClose}>✕</button>
          <span className="rounded-full bg-black/55 px-3 py-1 text-xs backdrop-blur">
            {corners ? (soft ? "Mantén firme el teléfono" : stable.current >= 2 ? (auto ? "Quieto… capturando" : "Listo para capturar") : "Hoja detectada") : "Apunta a la hoja"}
          </span>
          <span className="flex items-center gap-2">
            <button aria-label="Flash" title={torchOk ? (torch ? "Apagar flash" : "Encender flash") : "Este dispositivo no tiene flash"}
              className={`flex h-10 w-10 items-center justify-center rounded-full ${torch ? "bg-yellow-400 text-black" : "bg-black/45 text-white"} ${torchOk ? "" : "opacity-40"}`}
              onClick={() => void toggleTorch()}>
              <svg viewBox="0 0 24 24" width="20" height="20" fill={torch ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
                <path d="M13 2 4 14h7l-1 8 9-12h-7z" />{!torch && <path d="M3 3l18 18" />}
              </svg>
            </button>
          </span>
        </div>
        {review && <ReviewSheet r={review} onRepeat={onRepeat} onDelete={onDelete} onNext={onNext} onSave={onSave} onPrev={onPrevPage} onForward={onNextPage} onMode={onMode} onRotate={onRotate} nextLabel="Seguir escaneando" />}
      </div>
      <div className="flex items-center justify-between gap-2 bg-black p-3" style={{ paddingBottom: "max(14px, env(safe-area-inset-bottom))" }}>
        <div className="flex w-20 items-center">
          {lastThumb
            ? <button aria-label="Ver las hojas escaneadas" title="Ver las hojas escaneadas" onClick={onView} className="relative"><img src={lastThumb} alt="Última hoja" className="h-12 w-12 rounded-lg border-2 border-white/60 object-cover" /><span className="absolute -right-1.5 -top-1.5 rounded-full bg-cyan-400 px-1.5 text-[11px] font-bold text-black">{count}</span></button>
            : <span className="h-12 w-12" />}
        </div>
        <button className="flex h-[72px] w-[72px] items-center justify-center rounded-full border-4 border-white active:scale-95 disabled:opacity-40" disabled={!!err} onClick={() => void shoot()} aria-label="Tomar foto"><span className="h-14 w-14 rounded-full bg-white" /></button>
        <div className="flex w-20 flex-col items-end gap-2 text-xs">
          <button className={`rounded-full px-3 py-1 font-medium ${auto ? "bg-cyan-400 text-black" : "bg-white/15 text-white"}`} onClick={() => setAuto(!auto)} aria-pressed={auto}>Auto {auto ? "✓" : ""}</button>
          <button className="flex h-9 w-9 items-center justify-center rounded-full bg-cyan-400 text-lg font-bold text-black disabled:opacity-40" disabled={count === 0} onClick={onClose} aria-label="Listo" title="Listo">✓</button>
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
export function ReviewSheet({ r, onRepeat, onDelete, onNext, onSave, onPrev, onForward, onAdjust, onMode, onRotate, nextLabel = "Otra hoja", fixed = false }: {
  r: ScanReview; onRepeat?: () => void; onDelete: () => void; onNext: () => void; onSave: () => void;
  onPrev?: () => void; onForward?: () => void; onAdjust?: () => void; onMode?: (m: string) => void; onRotate?: () => void; nextLabel?: string; fixed?: boolean;
}) {
  const btn = "flex flex-col items-center gap-0.5 rounded-lg border border-white/30 bg-white/10 px-2 py-2 text-[11px] active:scale-95 disabled:opacity-40";
  const n = 3 + (onRepeat ? 1 : 0) + (onAdjust ? 1 : 0) + (onRotate ? 1 : 0);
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
      {onMode && (
        <div className="flex justify-center gap-2 overflow-x-auto px-3 pt-2">
          {FILTERS.map(([k, l]) => (
            <button key={k} onClick={() => onMode(k)} className={`shrink-0 rounded-full px-3 py-1 text-xs ${r.modo === k ? "bg-cyan-400 font-semibold text-black" : "bg-white/15 text-white"}`}>{l}</button>
          ))}
        </div>
      )}
      {(r.hint || r.savedMsg) && <p className={`px-3 pt-2 text-center text-xs ${r.savedMsg ? "text-emerald-300" : "text-amber-300"}`}>{r.savedMsg || r.hint}</p>}
      <div className="grid gap-2 p-3" style={{ gridTemplateColumns: `repeat(${n + 2}, minmax(0, 1fr))`, paddingBottom: "max(12px, env(safe-area-inset-bottom))" }}>
        {onRepeat && <button className={btn} onClick={onRepeat}><span className="text-lg">↺</span>Repetir</button>}
        {onRotate && <button className={btn} onClick={onRotate}><span className="text-lg">⟳</span>Girar</button>}
        {onAdjust && <button className={btn} onClick={onAdjust}><span className="text-lg">✎</span>Ajustar</button>}
        <a className={`${btn} ${r.thumb ? "" : "pointer-events-none opacity-40"}`} href={r.thumb} download={r.filename}><span className="text-lg">⭳</span>Descargar</a>
        <button className={`${btn} text-red-300`} onClick={onDelete}><span className="text-lg">🗑</span>Eliminar</button>
        <button className={btn} onClick={onNext} disabled={r.busy}><span className="text-lg">{fixed ? "✕" : "＋"}</span>{nextLabel}</button>
        <button className={`${btn} !border-cyan-400 !bg-cyan-500 font-semibold text-black`} disabled={!r.canSave || r.saving} onClick={onSave}><span className="text-lg">{r.saving ? "…" : "✓"}</span>{r.saving ? "Guardando" : "Guardar"}</button>
      </div>
    </div>
  );
}
