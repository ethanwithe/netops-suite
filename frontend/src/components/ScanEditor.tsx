import { useCallback, useEffect, useRef, useState } from "react";
import Spinner from "./Spinner";
import { detectCorners, previewPage, rotatedBitmap } from "../utils/scanImage";
import type { Corners, PageParams } from "../utils/scanImage";

const FULL: Corners = [[0.02, 0.02], [0.98, 0.02], [0.98, 0.98], [0.02, 0.98]];
const MODES: [string, string][] = [["color_doc", "Color mejorado"], ["documento", "Grises (documento)"], ["bn", "Blanco y negro"], ["gris", "Grises simple"], ["original", "Original (sin cambios)"]];

/** Ajuste de una hoja: 4 esquinas que se arrastran, girar, filtro y vista previa del resultado. */
export default function ScanEditor({ file, initial, onApply, onClose }: { file: File; initial: PageParams; onApply: (p: PageParams) => void; onClose: () => void }) {
  const [p, setP] = useState<PageParams>(initial);
  const [img, setImg] = useState<{ url: string; w: number; h: number } | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [busy, setBusy] = useState(false);
  const [prev, setPrev] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<number | null>(null);

  const load = useCallback(async (rot: number) => {
    const { canvas, blob: b } = await rotatedBitmap(file, rot);
    setBlob(b); setImg({ url: canvas.toDataURL("image/jpeg", 0.85), w: canvas.width, h: canvas.height });
    return b;
  }, [file]);
  useEffect(() => { void load(p.rot); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const auto = async (b?: Blob) => {
    setBusy(true); setMsg("");
    try {
      const c = await detectCorners(b || blob!);
      if (c) setP((q) => ({ ...q, corners: c, crop: true })); else { setMsg("No se distingue la hoja: arrastra las esquinas a mano."); setP((q) => ({ ...q, corners: q.corners || FULL })); }
    } catch { setMsg("No se pudo detectar."); } finally { setBusy(false); }
  };
  const rotate = async (d: number) => {
    const rot = (p.rot + d + 360) % 360;
    setP((q) => ({ ...q, rot, corners: null })); setPrev(null);
    const b = await load(rot);
    await auto(b);
  };
  const doPreview = async () => {
    if (!blob) return;
    setBusy(true);
    try { const r = await previewPage(blob, p); setPrev(r.url); } catch { setMsg("No se pudo mostrar la vista previa."); } finally { setBusy(false); }
  };

  // vista previa en vivo: al mover una esquina o cambiar el filtro se recalcula sola (es local, no usa la red)
  const ver = useRef(0);
  useEffect(() => {
    if (!blob) return;
    const n = ++ver.current;
    const t = window.setTimeout(() => { previewPage(blob, p).then((r) => { if (n === ver.current) setPrev(r.url); else URL.revokeObjectURL(r.url); }).catch(() => undefined); }, 220);
    return () => window.clearTimeout(t);
  }, [blob, p]);

  const pos = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
  };
  const corners = p.corners || FULL;
  const poly = corners.map(([x, y]) => `${x * 100},${y * 100}`).join(" ");

  return (
    <div className="fixed inset-0 z-[75] flex flex-col bg-black/70 p-3" onClick={onClose}>
      <div className="mx-auto flex max-h-full w-full max-w-5xl flex-col gap-2 rounded-lg bg-white p-3 dark:bg-slate-900" onClick={(e) => e.stopPropagation()}>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <b>Ajustar hoja</b>
          <button className="btn-secondary text-xs" disabled={busy} onClick={() => void auto()}>Detectar hoja</button>
          <button className="btn-secondary text-xs" onClick={() => void rotate(-90)}>⟲ Girar</button>
          <button className="btn-secondary text-xs" onClick={() => void rotate(90)}>⟳ Girar</button>
          <button className="btn-secondary text-xs" onClick={() => setP((q) => ({ ...q, corners: FULL, crop: true }))}>Hoja completa</button>
          <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={!p.crop} onChange={(e) => setP((q) => ({ ...q, crop: !e.target.checked, corners: e.target.checked ? null : q.corners }))} />No recortar</label>
          <select className="input w-40 text-xs" value={p.modo} onChange={(e) => setP((q) => ({ ...q, modo: e.target.value }))}>{MODES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          {busy && <Spinner />}
          {msg && <span className="text-xs text-amber-700">{msg}</span>}
        </div>
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-auto md:grid-cols-2">
          <div className="flex items-center justify-center">
            {img ? (
              <div ref={box} className="relative inline-block touch-none select-none" style={{ aspectRatio: `${img.w} / ${img.h}`, maxHeight: "70vh", maxWidth: "100%", height: "70vh" }}
                onPointerMove={(e) => { if (drag.current === null) return; const [x, y] = pos(e); setP((q) => { const c = (q.corners || FULL).map((v) => [...v]); c[drag.current!] = [x, y]; return { ...q, corners: c, crop: true }; }); }}
                onPointerUp={() => { drag.current = null; }} onPointerLeave={() => { drag.current = null; }}>
                <img src={img.url} alt="Hoja" className="h-full w-full" draggable={false} />
                {p.crop && (
                  <svg className="absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none">
                    <polygon points={poly} fill="rgba(56,208,247,.15)" stroke="#38d0f7" strokeWidth="0.5" vectorEffect="non-scaling-stroke" />
                  </svg>
                )}
                {p.crop && corners.map(([x, y], i) => (
                  <div key={i} className="absolute h-6 w-6 -translate-x-1/2 -translate-y-1/2 cursor-grab rounded-full border-2 border-white bg-cyan-500 shadow"
                    style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
                    onPointerDown={(e) => { drag.current = i; (e.currentTarget.parentElement as HTMLElement).setPointerCapture?.(e.pointerId); e.preventDefault(); }} />
                ))}
              </div>
            ) : <Spinner />}
          </div>
          <div className="flex flex-col items-center gap-2">
            <button className="btn-secondary text-xs" disabled={busy || !blob} onClick={() => void doPreview()}>Ver cómo quedará</button>
            {prev ? <img src={prev} alt="Vista previa" className="max-h-[65vh] max-w-full rounded border border-slate-200" /> : <p className="text-xs text-slate-500">Arrastra las esquinas sobre los bordes de la hoja: el resultado se actualiza solo.</p>}
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <button className="btn-secondary" onClick={onClose}>Cancelar</button>
          <button className="btn-primary" onClick={() => onApply(p)}>Aplicar a esta hoja</button>
        </div>
      </div>
    </div>
  );
}
