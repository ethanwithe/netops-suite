import { useEffect, useRef, useState } from "react";
import { apiErrorMessage } from "../api/client";
import { listClients } from "../store/clients";
import type { ClientRecord } from "../store/clients";

/** Elige un cliente guardado (por SOT o nombre) para rellenar los datos de la ventana. */
export default function ClientPicker({ onPick, label, className }: { onPick: (c: ClientRecord) => void; label?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<ClientRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const [tick, setTick] = useState(0);
  const btn = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; maxH: number } | null>(null);

  // Posición fija según el espacio libre (si no cabe abajo, se abre hacia arriba): ningún contenedor la tapa ni la corta
  useEffect(() => {
    if (!open) return;
    const place = () => {
      const r = btn.current?.getBoundingClientRect();
      if (!r) return;
      const w = Math.min(window.innerWidth * 0.92, 416);
      const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
      const below = window.innerHeight - r.bottom - 12, above = r.top - 12;
      if (below >= 300 || below >= above) setPos({ left, top: r.bottom + 4, maxH: Math.max(160, below) });
      else setPos({ left, bottom: window.innerHeight - r.top + 4, maxH: Math.max(160, above) });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => { window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setLoading(true); setErr("");
    let alive = true;
    const t = window.setTimeout(() => {
      listClients({ q }).then((r) => { if (alive) setRows(r.slice(0, 50)); })
        .catch((e) => { if (alive) { setRows([]); setErr(apiErrorMessage(e, "No se pudo cargar la lista de clientes.")); } })
        .finally(() => { if (alive) setLoading(false); });
    }, q ? 250 : 0);
    return () => { alive = false; window.clearTimeout(t); };
  }, [open, q, tick]);

  return (
    <div className={`relative ${className ? "w-full" : ""}`}>
      <button ref={btn} type="button" className={className || "btn-secondary text-xs"} onClick={() => setOpen(!open)}>
        {label || "Elegir cliente guardado"}
      </button>
      {open && pos && (
        <>
          {/* clic fuera (o Escape) cierra la lista */}
          <div className="fixed inset-0 z-[79]" onClick={() => setOpen(false)} aria-hidden="true" />
          <div className="pop-solid fixed z-[80] w-[min(92vw,26rem)] overflow-hidden rounded-lg border border-slate-200 bg-white p-2 text-slate-800 shadow-xl dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            style={{ left: pos.left, top: pos.top, bottom: pos.bottom, maxHeight: pos.maxH }} role="listbox">
          <input className="input w-full !text-slate-900 dark:!text-slate-100" autoFocus placeholder="Buscar por SOT o nombre..." value={q} onChange={(e) => setQ(e.target.value)} />
          <ul className="mt-2 space-y-1 overflow-y-auto" style={{ maxHeight: Math.min(256, pos.maxH - 64) }}>
            {loading && <li className="px-2 py-1 text-xs text-slate-400">Buscando...</li>}
            {!loading && err && (
              <li className="px-2 py-1 text-xs text-red-600">{err} <button type="button" className="underline" onClick={() => setTick((n) => n + 1)}>Reintentar</button></li>
            )}
            {!loading && !err && rows.length === 0 && <li className="px-2 py-1 text-xs text-slate-400">{q ? "Ningún cliente coincide con esa búsqueda." : "No hay clientes guardados para tu cuenta todavía."}</li>}
            {rows.map((c) => (
              <li key={c.id}>
                <button type="button" className="w-full rounded px-2 py-1.5 text-left text-sm text-slate-800 hover:bg-slate-100 dark:text-slate-100 dark:hover:bg-slate-800"
                  onClick={() => { onPick(c); setOpen(false); }}>
                  <span className="font-medium">SOT {c.sot}</span> · {c.nombre || "(sin nombre)"}
                  <span className="block text-[11px] text-slate-400">{c.fecha}{c.cid ? ` · CID ${c.cid}` : ""}</span>
                </button>
              </li>
            ))}
          </ul>
          </div>
        </>
      )}
    </div>
  );
}
