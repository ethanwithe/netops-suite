import { useEffect, useRef, useState } from "react";
import { detectLive, toRaster } from "../utils/scanImage";
import { sharpness } from "../utils/docScan";
import type { Corners } from "../utils/scanImage";

export interface Thumb { id: number; src: string }

const Ic = ({ d, fill = false, size = 22 }: { d: string; fill?: boolean; size?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill={fill ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round"><path d={d} /></svg>
);

/**
 * Cámara del escáner (como la de Drive): abre directo, marca la hoja con un contorno animado y dispara sola cuando
 * la hoja está quieta. Abajo: cargar imágenes de la galería, disparador y las hojas ya escaneadas en miniatura.
 */
export default function ScanCamera({ active, pages, replacing, onCapture, onPick, onClose, onOpen, onDone }: {
  active: boolean; pages: Thumb[]; replacing: number | null; onCapture: (f: File) => void; onPick: (files: File[]) => void;
  onClose: () => void; onOpen: (id: number) => void; onDone: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const poly = useRef<SVGPolygonElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const target = useRef<Corners | null>(null);          // lo último que detectó el worker
  const cur = useRef<Corners | null>(null);              // lo que se dibuja (se acerca suavemente al objetivo)
  const stable = useRef(0);
  const prev = useRef<Corners | null>(null);
  const cooling = useRef(Date.now() + 1200);
  const busy = useRef(false);
  const [err, setErr] = useState("");
  const [auto, setAuto] = useState(true);
  const [flash, setFlash] = useState(false);
  const [torch, setTorch] = useState(false);
  const [torchOk, setTorchOk] = useState(true);
  const [hint, setHint] = useState("Apunta a la hoja");
  const [ready, setReady] = useState(false);
  const autoRef = useRef(auto); autoRef.current = auto;
  const activeRef = useRef(active); activeRef.current = active;
  useEffect(() => {
    if (active) { cooling.current = Date.now() + 1000; stable.current = 0; void video.current?.play().catch(() => undefined); }
    else {
      video.current?.pause();                        // al revisar hojas, el video se pausa: no gasta batería ni frena la pantalla
      const tr = stream.current?.getVideoTracks()[0];
      void tr?.applyConstraints({ advanced: [{ torch: false } as MediaTrackConstraintSet] }).catch(() => undefined);   // y el flash se apaga
      setTorch(false);
    }
  }, [active]);
  const file = useRef<HTMLInputElement>(null);
  const good = useRef<{ q: Corners; t: number } | null>(null);   // última hoja confirmada (se mantiene un instante aunque se pierda)
  const jumps = useRef(0);
  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(1);
  const hwZoom = useRef<{ min: number; max: number } | null>(null);
  const area = (q: Corners) => Math.abs(q.reduce((a, p, i) => a + p[0] * q[(i + 1) % 4][1] - q[(i + 1) % 4][0] * p[1], 0)) / 2;

  useEffect(() => {
    let alive = true;
    navigator.mediaDevices?.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } }, audio: false })
      .then((s) => {
        if (!alive) { s.getTracks().forEach((t) => t.stop()); return; }
        stream.current = s;
        try {
          const caps = s.getVideoTracks()[0]?.getCapabilities?.() as (MediaTrackCapabilities & { torch?: boolean; zoom?: { min: number; max: number } }) | undefined;
          if (!caps || caps.torch !== true) setTorchOk(false);
          if (caps?.zoom && caps.zoom.max > caps.zoom.min) hwZoom.current = { min: caps.zoom.min, max: caps.zoom.max };     // zoom real de la cámara
        } catch { setTorchOk(false); }
        void s.getVideoTracks()[0]?.applyConstraints({ advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet] }).catch(() => undefined);   // enfoque automático continuo
        if (video.current) { video.current.srcObject = s; void video.current.play(); }
      })
      .catch(() => setErr("No se pudo abrir la cámara. Usa el botón de galería para cargar fotos."));
    return () => { alive = false; stream.current?.getTracks().forEach((t) => t.stop()); };
  }, []);

  /** Zoom real de la cámara si la tiene; si no, ampliación digital del cuadro (la página no se mueve ni se agranda). */
  const applyZoom = (z0: number) => {
    const hw = hwZoom.current;
    const z = Math.min(hw ? hw.max : 4, Math.max(hw ? hw.min : 1, z0));
    zoomRef.current = z; setZoom(z);
    if (hw) void stream.current?.getVideoTracks()[0]?.applyConstraints({ advanced: [{ zoom: z } as MediaTrackConstraintSet] }).catch(() => undefined);
    target.current = null; cur.current = null; prev.current = null; good.current = null; stable.current = 0;   // al cambiar el zoom se vuelve a buscar la hoja
  };
  const pts = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef(0);
  const dist = () => { const a = [...pts.current.values()]; return a.length >= 2 ? Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) : 0; };
  const onDown = (e: React.PointerEvent) => { pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (pts.current.size === 2) pinch.current = dist(); };
  const onMove = (e: React.PointerEvent) => {
    if (!pts.current.has(e.pointerId)) return;
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.current.size === 2 && pinch.current) { const d = dist(); applyZoom(zoomRef.current * (d / pinch.current)); pinch.current = d; }
  };
  const onUp = (e: React.PointerEvent) => { pts.current.delete(e.pointerId); pinch.current = 0; };
  useEffect(() => {      // Safari: que el gesto de pellizco no agrande la página
    const stop = (e: Event) => e.preventDefault();
    document.addEventListener("gesturestart", stop as EventListener, { passive: false });
    document.addEventListener("gesturechange", stop as EventListener, { passive: false });
    return () => { document.removeEventListener("gesturestart", stop as EventListener); document.removeEventListener("gesturechange", stop as EventListener); };
  }, []);

  const ic = useRef<{ takePhoto: () => Promise<Blob> } | null>(null);
  const shooting = useRef(false);
  const shoot = () => {
    const v = video.current;
    if (!v || !v.videoWidth || shooting.current) return;
    shooting.current = true;
    setFlash(true); window.setTimeout(() => setFlash(false), 120);
    cooling.current = Date.now() + 1800; stable.current = 0;
    const done = (b: Blob | null) => { shooting.current = false; if (b) onCapture(new File([b], `hoja-${Date.now()}.jpg`, { type: "image/jpeg" })); };
    // respaldo: cuadros del video. Se toman 3 seguidos y se queda el más nítido (el pulso mueve la mano); si el video es de baja resolución se sube un instante a la máxima
    const grab = async () => {
      const tr = stream.current?.getVideoTracks()[0];
      let boosted = false;
      if (tr && v.videoWidth < 2400) {
        try {
          await tr.applyConstraints({ width: { ideal: 4032 }, height: { ideal: 3024 } });
          boosted = true;
          const t0 = Date.now();
          while (v.videoWidth < 2400 && Date.now() - t0 < 900) await new Promise((r) => setTimeout(r, 60));
          await new Promise((r) => setTimeout(r, 250));              // deja que enfoque y exposición se asienten
        } catch { /* se queda con la resolución actual */ }
      }
      const dz = hwZoom.current ? 1 : zoomRef.current;
      let best: HTMLCanvasElement | null = null, bestS = -1;
      for (let n = 0; n < 3; n++) {
        const k = Math.min(1, 4000 / Math.max(v.videoWidth, v.videoHeight));
        const sw = v.videoWidth / dz, sh = v.videoHeight / dz;
        const c = document.createElement("canvas");
        c.width = Math.round(sw * k); c.height = Math.round(sh * k);
        c.getContext("2d")!.drawImage(v, (v.videoWidth - sw) / 2, (v.videoHeight - sh) / 2, sw, sh, 0, 0, c.width, c.height);
        const sc = sharpness(toRaster(c, 400));
        if (sc > bestS) { best = c; bestS = sc; }
        if (n < 2) await new Promise((r) => setTimeout(r, 90));
      }
      if (boosted && tr) void tr.applyConstraints({ width: { ideal: 1920 }, height: { ideal: 1080 } }).catch(() => undefined);
      if (best) best.toBlob(done, "image/jpeg", 0.93); else done(null);
    };
    // foto fija de la cámara a su máxima resolución (mucha más calidad que un cuadro del video); si tarda o falla, se usa el cuadro
    const track = stream.current?.getVideoTracks()[0];
    const IC = (window as unknown as { ImageCapture?: new (t: MediaStreamTrack) => { takePhoto: () => Promise<Blob> } }).ImageCapture;
    if (track && IC && !ic.current) { try { ic.current = new IC(track); } catch { ic.current = null; } }
    if (!ic.current || (!hwZoom.current && zoomRef.current > 1.01)) { void grab(); return; }
    let finished = false;
    const timer = window.setTimeout(() => { if (!finished) { finished = true; void grab(); } }, 3500);
    ic.current.takePhoto().then((b) => { if (finished) return; finished = true; window.clearTimeout(timer); done(b); })
      .catch(() => { if (finished) return; finished = true; window.clearTimeout(timer); ic.current = null; void grab(); });
  };

  // detección en el dispositivo (sin red), en un hilo aparte: ~6 veces por segundo
  useEffect(() => {
    if (err) return;
    const t = window.setInterval(async () => {
      const v = video.current;
      if (busy.current || !v || !activeRef.current) return;
      busy.current = true;
      try {
        const d = await detectLive(v, 224);
        if (!d) return;
        let c = d.quad && area(d.quad) >= 0.2 ? d.quad : null;       // una hoja ocupa buena parte del cuadro; lo demás es ruido
        const now = Date.now(), g = good.current;
        const near = (q: Corners, r: Corners, tol: number) => q.every((p, i) => Math.abs(p[0] - r[i][0]) + Math.abs(p[1] - r[i][1]) < tol);
        if (c && g && !near(c, g.q, 0.25)) {                         // otra «hoja» muy distinta: se espera a que se repita antes de saltar
          jumps.current += 1;
          if (jumps.current < 3) c = null;
        } else jumps.current = 0;
        const same = !!c && !!prev.current && near(c, prev.current, 0.04);
        const soft = d.sharp < 6;
        if (c) {
          // se queda fija en la hoja: la posición nueva se mezcla con la anterior (quita el temblor) y no se suelta por un movimiento pequeño
          const base = g && near(c, g.q, 0.25) ? g.q : null;
          const q: Corners = base ? c.map((p, i) => [base[i][0] * 0.4 + p[0] * 0.6, base[i][1] * 0.4 + p[1] * 0.6]) : c;
          good.current = { q, t: now };
          c = q;
          stable.current = same && !soft ? stable.current + 1 : Math.max(0, stable.current - 1);
          prev.current = c;
        } else if (g && now - g.t < 1400) {                          // se perdió un momento: se mantiene el último contorno
          c = g.q;
          stable.current = Math.max(0, stable.current - 1);
        } else { stable.current = 0; prev.current = null; good.current = null; }
        target.current = c;
        setHint(!c ? "Apunta a la hoja" : soft ? "Mantén firme el teléfono" : stable.current >= 2 ? (autoRef.current ? "Quieto… capturando" : "Listo para capturar") : "Hoja detectada");
        setReady(!!c && stable.current >= 2);
        if (autoRef.current && c && d.quad && stable.current >= 4 && Date.now() > cooling.current) shoot();
      } catch { /* se sigue intentando */ } finally { busy.current = false; }
    }, 150);
    return () => window.clearInterval(t);
  }, [err]); // eslint-disable-line react-hooks/exhaustive-deps

  // contorno animado: cada cuadro se acerca al objetivo (sin pasar por React → fluido)
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const v = video.current, el = poly.current;
      if (v && el && v.videoWidth && activeRef.current) {
        const tg = target.current;
        if (!tg) { cur.current = null; el.setAttribute("points", ""); }
        else {
          cur.current = cur.current ? cur.current.map((q, i) => [q[0] + (tg[i][0] - q[0]) * 0.35, q[1] + (tg[i][1] - q[1]) * 0.35]) : tg.map((q) => q.slice());
          const bw = v.clientWidth, bh = v.clientHeight, k = Math.min(bw / v.videoWidth, bh / v.videoHeight);
          const w = v.videoWidth * k, h = v.videoHeight * k, ox = (bw - w) / 2, oy = (bh - h) / 2;
          const dz = hwZoom.current ? 1 : zoomRef.current;
          el.setAttribute("points", cur.current.map(([x, y]) => `${(bw / 2 + (ox + x * w - bw / 2) * dz).toFixed(1)},${(bh / 2 + (oy + y * h - bh / 2) * dz).toFixed(1)}`).join(" "));
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const toggleTorch = async () => {
    const tr = stream.current?.getVideoTracks()[0];
    try { await tr?.applyConstraints({ advanced: [{ torch: !torch } as MediaTrackConstraintSet] }); setTorch(!torch); } catch { setTorchOk(false); }
  };

  const round = "flex h-11 w-11 items-center justify-center rounded-full bg-black/45";
  return (
    <div className="fixed inset-0 z-[80] flex flex-col bg-black text-white" style={active ? undefined : { display: "none" }}>
      <div className="relative min-h-0 flex-1 overflow-hidden" style={{ touchAction: "none" }} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        {err ? <div className="flex h-full items-center justify-center p-8 text-center text-sm text-white/80">{err}</div> : (
          <>
            <video ref={video} playsInline muted autoPlay className="h-full w-full object-contain" style={!hwZoom.current && zoom > 1 ? { transform: `scale(${zoom})` } : undefined} />
            <svg className="pointer-events-none absolute inset-0 h-full w-full">
              <polygon ref={poly} fill={ready ? "rgba(34,197,94,.22)" : "rgba(56,208,247,.16)"} stroke={ready ? "#22c55e" : "#38d0f7"} strokeWidth="3" strokeLinejoin="round" />
            </svg>
            {zoom > 1.01 && <button className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-black/60 px-3 py-1 text-xs" onClick={() => applyZoom(1)} aria-label="Quitar el zoom">{zoom.toFixed(1)}× · restablecer</button>}
            {flash && <div className="absolute inset-0 bg-white/70" />}
          </>
        )}
        <div className="absolute inset-x-0 top-0 flex items-center justify-between gap-2 bg-gradient-to-b from-black/70 to-transparent p-3" style={{ paddingTop: "max(12px, env(safe-area-inset-top))" }}>
          <button aria-label="Cerrar el escáner" className={round} onClick={onClose}><Ic d="M6 6l12 12M18 6 6 18" /></button>
          <span className="max-w-[55%] truncate rounded-full bg-black/55 px-3 py-1 text-xs">{replacing != null ? "Reemplazando hoja" : hint}</span>
          <span className="flex items-center gap-2">
            <button aria-label="Captura automática" aria-pressed={auto} title={auto ? "Captura automática: activada" : "Captura automática: desactivada"} className={`${round} ${auto ? "!bg-cyan-400 text-black" : ""}`} onClick={() => setAuto(!auto)}>
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round"><path d="M9 3h6M10 3v6L5 19a2 2 0 0 0 1.8 3h10.4A2 2 0 0 0 19 19l-5-10V3" /><path d="M7.5 15h9" /></svg>
            </button>
            <button aria-label="Flash" title={torchOk ? (torch ? "Apagar flash" : "Encender flash") : "Este dispositivo no tiene flash"} className={`${round} ${torch ? "!bg-yellow-400 text-black" : ""} ${torchOk ? "" : "opacity-40"}`} onClick={() => void toggleTorch()}>
              <svg viewBox="0 0 24 24" width="22" height="22" fill={torch ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round"><path d="M13 2 4 14h7l-1 8 9-12h-7z" />{!torch && <path d="M3 3l18 18" />}</svg>
            </button>
          </span>
        </div>
      </div>

      <div className="bg-black" style={{ paddingBottom: "max(14px, env(safe-area-inset-bottom))" }}>
        {pages.length > 0 && (
          <div className="flex gap-2 overflow-x-auto px-3 pb-2 pt-2 [scrollbar-width:none]">
            {pages.map((p, i) => (
              <button key={p.id} onClick={() => onOpen(p.id)} className="relative h-14 w-11 shrink-0 overflow-hidden rounded-md border-2 border-white/50" aria-label={`Abrir la hoja ${i + 1}`}>
                {p.src ? <img src={p.src} alt="" className="h-full w-full object-cover" /> : <span className="block h-full w-full animate-pulse bg-white/20" />}
                <span className="absolute bottom-0 right-0 rounded-tl bg-black/70 px-1 text-[10px]">{i + 1}</span>
              </button>
            ))}
          </div>
        )}
        <div className="flex items-center justify-between px-5 pt-1">
          <div className="flex w-20 justify-start">
            <button aria-label="Cargar imágenes de la galería" title="Cargar imágenes" className="relative flex h-12 w-12 items-center justify-center rounded-lg border-2 border-white/60 bg-white/10" onClick={() => file.current?.click()}>
              <Ic d="M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M9 9.5h.01" size={24} />
              <span className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-cyan-400 text-sm font-bold leading-none text-black">+</span>
            </button>
            <input ref={file} className="hidden" type="file" accept="image/*" multiple onChange={(e) => { onPick(Array.from(e.target.files || [])); e.target.value = ""; }} />
          </div>
          <button className="flex h-[74px] w-[74px] items-center justify-center rounded-full border-4 border-white active:scale-95 disabled:opacity-40" disabled={!!err} onClick={shoot} aria-label="Tomar foto"><span className="h-[56px] w-[56px] rounded-full bg-white" /></button>
          <div className="flex w-20 justify-end">
            {pages.length > 0 ? (
              <button className="flex h-12 items-center gap-1 rounded-full bg-cyan-400 px-4 font-semibold text-black" onClick={onDone} aria-label="Revisar las hojas"><Ic d="M5 12l5 5 9-10" size={20} />{pages.length}</button>
            ) : <span className="h-12 w-12" />}
          </div>
        </div>
      </div>
    </div>
  );
}
