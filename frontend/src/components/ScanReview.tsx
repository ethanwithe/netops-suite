import { useEffect, useRef, useState } from "react";
import Spinner from "./Spinner";
import type { PageParams } from "../utils/scanImage";

export interface ScanPageItem { id: number; file: File; url: string; params: PageParams; thumb: string; how: string; busy: boolean; mp?: number }

const Ic = ({ d, size = 22 }: { d: string; size?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round"><path d={d} /></svg>
);
const ICON = {
  close: "M6 6l12 12M18 6 6 18",
  redo: "M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7",             // flecha circular: reemplazar la hoja
  trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
  down: "M12 4v12m-5-5 5 5 5-5M5 20h14",
  plus: "M12 5v14M5 12h14",
  magic: "M5 19 19 5M14 5l1.5 3L19 9.5 15.5 11 14 14l-1.5-3L9 9.5 12.5 8zM6 6l.8 1.6L8.4 8.4 6.8 9.2 6 10.8 5.2 9.2 3.6 8.4l1.6-.8z",
  filter: "M4 6h16M7 12h10M10 18h4",
  crop: "M6 2v14a2 2 0 0 0 2 2h14M2 6h14a2 2 0 0 1 2 2v14",
  rotate: "M4 12a8 8 0 1 1 2.3 5.7M4 20v-7h7",
  file: "M6 3h8l4 4v14H6zM14 3v4h4M9 13h6M9 17h6",
};

const MEJORAR: [string, string, string][] = [["color_doc", "Automático", "Quita sombras y arrugas, conserva el color"], ["documento", "Realzar", "Texto más fuerte, fondo blanco"], ["color", "Sin mejorar", "Solo recorta y endereza"]];
const FILTROS: [string, string][] = [["original", "Original"], ["color", "Color"], ["gris", "Grises"], ["bn", "B/N"], ["documento", "Documento"]];

/** Hoja con zoom: pellizco con dos dedos o doble toque; al ampliar se arrastra con un dedo. La página no se agranda. */
function ZoomImg({ src, alt, onSwipe }: { src: string; alt: string; onSwipe: (dir: number) => void }) {
  const [t, setT] = useState({ z: 1, x: 0, y: 0 });
  const pts = useRef(new Map<number, { x: number; y: number }>());
  const last = useRef({ d: 0, x: 0, y: 0, tap: 0, moved: false, multi: false });
  const zr = useRef(1); zr.current = t.z;
  const box = useRef<HTMLDivElement>(null);
  const clamp = (z: number, x: number, y: number) => {
    const w = box.current?.clientWidth || 0, h = box.current?.clientHeight || 0;
    const mx = (w * (z - 1)) / 2, my = (h * (z - 1)) / 2;
    return { z, x: Math.min(mx, Math.max(-mx, x)), y: Math.min(my, Math.max(-my, y)) };
  };
  const dist = () => { const a = [...pts.current.values()]; return a.length >= 2 ? Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) : 0; };
  const down = (e: React.PointerEvent) => {
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    last.current.d = dist(); last.current.x = e.clientX; last.current.y = e.clientY; last.current.moved = false;
    if (pts.current.size >= 2) last.current.multi = true;
    try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* sin captura */ }
    if (pts.current.size === 1) {
      const now = Date.now();
      if (now - last.current.tap < 300) setT((p) => (p.z > 1 ? { z: 1, x: 0, y: 0 } : clamp(2.5, 0, 0)));      // doble toque
      last.current.tap = now;
    }
  };
  const move = (e: React.PointerEvent) => {
    const p = pts.current.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    last.current.moved = true;
    if (pts.current.size >= 2) {
      const d = dist(), prev = last.current.d;
      last.current.d = d;
      if (prev > 0 && d > 0) { const ratio = d / prev; setT((q) => clamp(Math.min(6, Math.max(1, q.z * ratio)), q.x, q.y)); }   // separar los dedos = ampliar
    } else if (zr.current > 1) setT((q) => clamp(q.z, q.x + dx, q.y + dy));
  };
  const up = (e: React.PointerEvent) => {
    const wasMulti = last.current.multi;
    const sx = last.current.x, sy = last.current.y;
    pts.current.delete(e.pointerId); last.current.d = 0;
    if (pts.current.size === 0) {
      last.current.multi = false;
      if (!wasMulti && zr.current <= 1.02 && e.type === "pointerup") {          // un dedo con zoom 1×: deslizar cambia de hoja
        const dx = e.clientX - sx, dy = e.clientY - sy;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) onSwipe(dx < 0 ? 1 : -1);
      }
    }
    setT((q) => (q.z < 1.05 ? { z: 1, x: 0, y: 0 } : q));
  };
  return (
    <div ref={box} className="flex h-full w-full items-center justify-center overflow-hidden" style={{ touchAction: "none" }}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      <img src={src} alt={alt} draggable={false} className="max-h-full max-w-full select-none rounded bg-white object-contain"
        style={{ transform: `translate(${t.x}px, ${t.y}px) scale(${t.z})`, willChange: t.z > 1 ? "transform" : undefined }} />
    </div>
  );
}

/**
 * Revisión de lo escaneado (como en Drive): hojas que se deslizan, reemplazar/eliminar, herramientas (mejorar, filtros,
 * recortar, rotar), miniaturas y abajo Descartar · ＋ más hojas · Siguiente.
 */
export default function ScanReview({ pages, index, onIndex, onBack, onReplace, onDelete, onAdd, onNext, onDiscard, onEdit, onManual }: {
  pages: ScanPageItem[]; index: number; onIndex: (i: number) => void; onBack: () => void; onReplace: (id: number) => void; onDelete: (id: number) => void;
  onAdd: () => void; onNext: () => void; onDiscard: () => void;
  onEdit: (id: number, patch: Partial<PageParams>, detect: boolean, all: boolean) => void; onManual: (id: number) => void;
}) {
  const pager = useRef<HTMLDivElement>(null);
  const [tool, setTool] = useState<"" | "mejorar" | "filtros" | "recortar">("");
  const [all, setAll] = useState(false);
  const cur = pages[Math.min(index, pages.length - 1)];
  const skip = useRef(false);
  useEffect(() => {      // Safari: el pellizco no debe agrandar la página
    const stop = (e: Event) => e.preventDefault();
    document.addEventListener("gesturestart", stop, { passive: false });
    document.addEventListener("gesturechange", stop, { passive: false });
    return () => { document.removeEventListener("gesturestart", stop); document.removeEventListener("gesturechange", stop); };
  }, []);

  // llevar el visor a la hoja elegida (miniatura, alta, baja…)
  useEffect(() => {
    const el = pager.current;
    if (!el) return;
    const w = el.clientWidth;
    if (Math.abs(el.scrollLeft - index * w) > w / 2) { skip.current = true; el.scrollTo({ left: index * w, behavior: "smooth" }); window.setTimeout(() => { skip.current = false; }, 450); }
  }, [index, pages.length]);
  if (!cur) return null;
  const p = cur.params;
  const edit = (patch: Partial<PageParams>, detect = false) => onEdit(cur.id, patch, detect, all);
  const tbtn = (k: typeof tool, label: string, icon: string) => (
    <button key={k || label} onClick={() => setTool(tool === k ? "" : k)} className={`flex flex-1 flex-col items-center gap-1 rounded-xl py-2 text-[11px] ${tool === k ? "bg-cyan-400 text-black" : "bg-white/10"}`}><Ic d={icon} />{label}</button>
  );
  const chip = (on: boolean) => `shrink-0 rounded-full px-3 py-1.5 text-xs ${on ? "bg-cyan-400 font-semibold text-black" : "bg-white/15 text-white"}`;

  return (
    <div className="fixed inset-0 z-[80] flex flex-col bg-neutral-950 text-white">
      <div className="flex items-center justify-between p-3" style={{ paddingTop: "max(12px, env(safe-area-inset-top))" }}>
        <button aria-label="Volver a la cámara" className="flex h-10 w-10 items-center justify-center rounded-full bg-white/10" onClick={onBack}><Ic d={ICON.close} /></button>
        <span className="text-center"><b className="block text-sm">Hoja {Math.min(index, pages.length - 1) + 1} de {pages.length}</b>
          {cur.mp != null && <span className={`block text-[10px] ${cur.mp < 2.5 ? "text-amber-300" : "text-white/50"}`}>{cur.mp.toFixed(1)} MP{cur.mp < 2.5 ? " · resolución baja: acércate y usa buena luz" : ""}</span>}</span>
        <a aria-label="Descargar esta hoja" className={`flex h-10 w-10 items-center justify-center rounded-full bg-white/10 ${cur.thumb ? "" : "pointer-events-none opacity-40"}`} href={cur.thumb} download={`hoja-${index + 1}.jpg`}><Ic d={ICON.down} /></a>
      </div>

      {/* visor: se desliza a los lados entre hojas */}
      <div ref={pager} className="flex min-h-0 flex-1 overflow-hidden">
        {pages.map((pg, i) => (
          <div key={pg.id} className="relative flex h-full w-full shrink-0 snap-center items-center justify-center px-3">
            <ZoomImg src={pg.thumb || pg.url} alt={`Hoja ${i + 1}`} onSwipe={(dir) => onIndex(Math.min(pages.length - 1, Math.max(0, i + dir)))} />
            {pg.busy && <span className="absolute inset-0 flex items-center justify-center"><span className="flex items-center gap-2 rounded-full bg-black/70 px-3 py-1.5 text-xs"><Spinner />Procesando…</span></span>}
          </div>
        ))}
      </div>

      {/* miniaturas + reemplazar / eliminar */}
      <div className="flex items-center gap-2 px-3 py-2">
        <div className="flex min-w-0 flex-1 gap-2 overflow-x-auto [scrollbar-width:none]">
          {pages.map((pg, i) => (
            <button key={pg.id} onClick={() => onIndex(i)} aria-label={`Ver la hoja ${i + 1}`} className={`h-14 w-11 shrink-0 overflow-hidden rounded-md border-2 ${i === index ? "border-cyan-400" : "border-white/30"}`}>
              <img src={pg.thumb || pg.url} alt="" className="h-full w-full object-cover" />
            </button>
          ))}
        </div>
        <button aria-label="Reemplazar esta hoja" title="Reemplazar (volver a escanearla)" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10" onClick={() => onReplace(cur.id)}><Ic d={ICON.redo} /></button>
        <button aria-label="Eliminar esta hoja" title="Eliminar" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10 text-red-300" onClick={() => onDelete(cur.id)}><Ic d={ICON.trash} /></button>
      </div>

      {/* panel de la herramienta elegida */}
      {tool && (
        <div className="space-y-2 border-t border-white/10 bg-neutral-900 px-3 py-2.5">
          {tool === "mejorar" && (
            <div className="space-y-1.5">
              <div className="flex gap-2 overflow-x-auto [scrollbar-width:none]">{MEJORAR.map(([k, l]) => <button key={k} className={chip(p.modo === k)} onClick={() => edit({ modo: k }, p.modo === "original")}>{l}</button>)}</div>
              <p className="text-[11px] text-white/60">{MEJORAR.find(([k]) => k === p.modo)?.[2] || "Elige cómo mejorar la hoja"}</p>
            </div>
          )}
          {tool === "filtros" && <div className="flex gap-2 overflow-x-auto [scrollbar-width:none]">{FILTROS.map(([k, l]) => <button key={k} className={chip(p.modo === k)} onClick={() => edit({ modo: k }, p.modo === "original")}>{l}</button>)}</div>}
          {tool === "recortar" && (
            <div className="flex gap-2 overflow-x-auto [scrollbar-width:none]">
              <button className={chip(p.crop && p.modo !== "original")} onClick={() => edit({ crop: true, corners: null, ...(p.modo === "original" ? { modo: "color_doc" } : {}) }, true)}>Recortar automáticamente</button>
              <button className={chip(!p.crop)} onClick={() => edit({ crop: false, corners: null })}>No recortar</button>
              <button className={chip(false)} onClick={() => onManual(cur.id)}>Ajustar esquinas</button>
            </div>
          )}
          <div className="flex items-center justify-between text-xs text-white/70">
            {pages.length > 1 ? <label className="flex items-center gap-1.5"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />Aplicar a todas las hojas</label> : <span />}
            <button className="rounded-full bg-cyan-400 px-4 py-1 font-semibold text-black" onClick={() => setTool("")}>Aplicar</button>
          </div>
        </div>
      )}

      <div className="flex gap-2 px-3 pt-2">
        {tbtn("mejorar", "Mejorar", ICON.magic)}
        {tbtn("filtros", "Filtros", ICON.filter)}
        {tbtn("recortar", "Recortar", ICON.crop)}
        <button className="flex flex-1 flex-col items-center gap-1 rounded-xl bg-white/10 py-2 text-[11px] active:bg-white/20" onClick={() => onEdit(cur.id, { rot: (p.rot + 90) % 360, corners: null }, true, false)}><Ic d={ICON.rotate} />Rotar</button>
      </div>

      <div className="grid grid-cols-3 items-center gap-2 px-3 pt-3" style={{ paddingBottom: "max(14px, env(safe-area-inset-bottom))" }}>
        <button className="rounded-full border border-white/30 py-3 text-sm text-red-300 active:bg-white/10" onClick={onDiscard}>Descartar</button>
        <button className="mx-auto flex h-12 w-14 items-center justify-center rounded-xl border-2 border-white/60 bg-white/10 active:bg-white/20" onClick={onAdd} aria-label="Agregar más hojas" title="Agregar más hojas">
          <span className="relative"><Ic d={ICON.file} size={26} /><span className="absolute -bottom-1 -right-2 flex h-4 w-4 items-center justify-center rounded-full bg-cyan-400 text-black"><Ic d={ICON.plus} size={12} /></span></span>
        </button>
        <button className="rounded-full bg-cyan-400 py-3 text-sm font-semibold text-black active:opacity-90" onClick={onNext}>Siguiente</button>
      </div>
    </div>
  );
}
