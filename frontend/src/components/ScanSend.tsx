import { useState } from "react";
import ClientPicker from "./ClientPicker";
import Spinner from "./Spinner";
import type { ClientRecord } from "../store/clients";

export interface SendState {
  tipo: string; types: string[]; tokens: string[]; defaultTpl: string;
  sot: string; cid: string; cliente: string; proyecto: string;
  autoName: string; fileName: string; touched: boolean;
  formato: string; carpeta: string; tpl: string;
  pages: number; busy: boolean; err: string;
}
export interface SendActions {
  setTipo: (t: string) => void; addType: (t: string) => void; delType: (t: string) => void;
  setClient: (v: Partial<Pick<SendState, "sot" | "cid" | "cliente" | "proyecto">>) => void; pick: (c: ClientRecord) => void;
  setFileName: (v: string) => void; setFormato: (v: string) => void; setCarpeta: (v: string) => void; setTpl: (v: string) => void;
  back: () => void; upload: () => void;
}

const field = "w-full rounded-xl border border-white/15 bg-white/10 px-3 py-2.5 text-sm text-white placeholder-white/40 outline-none focus:border-cyan-400";
const label = "mb-1 block text-[11px] font-semibold uppercase tracking-wider text-white/50";
const Pencil = () => <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4" /></svg>;

/** Segunda pantalla del escáner: nombre del archivo, formato, carpeta del cliente y subir. */
export default function ScanSend({ s, a }: { s: SendState; a: SendActions }) {
  const [editClient, setEditClient] = useState(!(s.sot.trim() || s.cliente.trim()));
  const [editTpl, setEditTpl] = useState(false);
  const [newType, setNewType] = useState("");
  const [addingType, setAddingType] = useState(false);
  const hasClient = !!(s.sot.trim() || s.cliente.trim());
  const summary = [s.cliente.trim(), s.sot.trim() && `SOT ${s.sot.trim()}`, s.cid.trim() && `CID ${s.cid.trim()}`].filter(Boolean).join(" · ");
  const shown = s.touched ? s.fileName : s.autoName;
  const ext = s.formato === "pdf" ? ".pdf" : ".jpg";
  const canUpload = s.pages > 0 && hasClient && !!s.tipo && !s.busy;

  return (
    <div className="fixed inset-0 z-[80] flex flex-col bg-neutral-950 text-white">
      <div className="flex items-center gap-2 p-3" style={{ paddingTop: "max(12px, env(safe-area-inset-top))" }}>
        <button aria-label="Volver a las hojas" className="flex h-10 w-10 items-center justify-center rounded-full bg-white/10" onClick={a.back}>
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 5l-7 7 7 7" /></svg>
        </button>
        <b className="text-base">Guardar escaneo</b>
        <span className="ml-auto text-xs text-white/60">{s.pages} hoja{s.pages === 1 ? "" : "s"}</span>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-4">
        {/* nombre del archivo */}
        <div>
          <span className={label}>Nombre del archivo</span>
          <div className="relative">
            <input className={`${field} pr-20`} value={shown} placeholder={s.autoName || "Nombre del archivo"} onChange={(e) => a.setFileName(e.target.value)} />
            {shown && <button aria-label="Borrar el nombre" className="absolute right-12 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-white/15 text-sm" onClick={() => a.setFileName("")}>✕</button>}
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-white/50">{ext}</span>
          </div>
          {s.touched && !s.fileName.trim() && <p className="mt-1 text-[11px] text-white/50">Vacío: se usará el nombre automático «{s.autoName}».</p>}
        </div>

        {/* formato */}
        <div>
          <span className={label}>Formato</span>
          <div className="grid grid-cols-2 gap-2">
            {[["pdf", "PDF", "un solo archivo"], ["imagen", "JPEG", "una imagen por hoja"]].map(([k, l, d]) => (
              <button key={k} onClick={() => a.setFormato(k)} className={`rounded-xl border px-3 py-2 text-left ${s.formato === k ? "border-cyan-400 bg-cyan-400/15" : "border-white/15 bg-white/5"}`}>
                <span className="block text-sm font-semibold">{l}</span><span className="text-[11px] text-white/60">{d}</span>
              </button>
            ))}
          </div>
        </div>

        {/* carpeta */}
        <div className="space-y-2">
          <span className={label}>Carpeta</span>
          <ClientPicker onPick={(c) => { a.pick(c); setEditClient(false); }} label={hasClient ? `${summary || "Cliente"}  ▾` : "Todos los clientes  ▾"} className="w-full truncate rounded-xl border border-white/15 bg-white/10 px-3 py-2.5 text-left text-sm" />
          <button className="flex items-center gap-1 text-xs text-cyan-300" onClick={() => setEditClient(!editClient)}><Pencil />{editClient ? "Listo" : hasClient ? "Editar datos del cliente" : "O escribir el cliente o la SOT"}</button>
          {editClient && (
            <div className="grid grid-cols-2 gap-2">
              <input className={field} placeholder="SOT" value={s.sot} onChange={(e) => a.setClient({ sot: e.target.value })} />
              <input className={field} placeholder="CID (opcional)" value={s.cid} onChange={(e) => a.setClient({ cid: e.target.value })} />
              <input className={`${field} col-span-2`} placeholder="Nombre del cliente" value={s.cliente} onChange={(e) => a.setClient({ cliente: e.target.value })} />
            </div>
          )}
          <div>
            <span className="mb-1 block text-xs text-white/60">Se guardará dentro de la carpeta del cliente, en:</span>
            <div className="relative">
              <input className={`${field} pl-9 pr-9`} value={s.carpeta} placeholder="Archivos escaneados" onChange={(e) => a.setCarpeta(e.target.value)} aria-label="Nombre de la carpeta" />
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true">🗂️</span>
              <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-white/50"><Pencil /></span>
            </div>
          </div>
        </div>

        {/* cuenta: tipo de documento y plantilla del nombre cuando no se escribe uno */}
        <div className="space-y-2">
          <span className={label}>Cuenta · nombre automático</span>
          <div className="flex items-center gap-2 overflow-x-auto pb-1 [scrollbar-width:none]">
            {s.types.map((t) => (
              <span key={t} className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-3 py-1.5 text-xs ${s.tipo === t ? "border-cyan-400 bg-cyan-400 text-black" : "border-white/20"}`}>
                <button onClick={() => a.setTipo(t)}>{t}</button>
                {s.tipo === t && s.types.length > 1 && <button className="opacity-70" aria-label="Quitar este tipo" onClick={() => a.delType(t)}>×</button>}
              </span>
            ))}
            <button className="shrink-0 rounded-full border border-dashed border-white/30 px-3 py-1.5 text-xs text-white/70" onClick={() => setAddingType(!addingType)}>{addingType ? "Cancelar" : "+ Otro"}</button>
          </div>
          {addingType && (
            <div className="flex gap-2">
              <input autoFocus className={field} placeholder="Nombre del nuevo tipo" value={newType} onChange={(e) => setNewType(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && newType.trim()) { a.addType(newType.trim()); setNewType(""); setAddingType(false); } }} />
              <button className="shrink-0 rounded-xl bg-cyan-400 px-4 text-sm font-semibold text-black disabled:opacity-40" disabled={!newType.trim()} onClick={() => { a.addType(newType.trim()); setNewType(""); setAddingType(false); }}>Agregar</button>
            </div>
          )}
          <button className="flex items-center gap-1 text-xs text-cyan-300" onClick={() => setEditTpl(!editTpl)}><Pencil />{editTpl ? "Ocultar" : "Editar cómo se arma el nombre"}</button>
          {editTpl && (
            <div className="space-y-1.5 text-xs">
              <input className={field} value={s.tpl} onChange={(e) => a.setTpl(e.target.value)} />
              <div className="flex flex-wrap items-center gap-1">
                {s.tokens.map((t) => <button key={t} className="rounded border border-white/25 px-1.5 py-0.5" onClick={() => a.setTpl(`${s.tpl}${s.tpl && !s.tpl.endsWith("_") ? "_" : ""}{${t}}`)}>{`{${t}}`}</button>)}
                <button className="underline" onClick={() => a.setTpl(s.defaultTpl)}>restablecer</button>
              </div>
            </div>
          )}
        </div>
        {s.err && <p className="rounded-lg bg-red-500/15 p-2 text-xs text-red-300">{s.err}</p>}
      </div>

      <div className="border-t border-white/10 p-3" style={{ paddingBottom: "max(14px, env(safe-area-inset-bottom))" }}>
        {!canUpload && !s.busy && <p className="mb-2 text-center text-[11px] text-amber-300">{!hasClient ? "Elige el cliente o escribe la SOT para subir" : !s.tipo ? "Elige el tipo de documento" : ""}</p>}
        <button className="flex w-full items-center justify-center gap-2 rounded-full bg-cyan-400 py-3.5 text-base font-semibold text-black disabled:opacity-40" disabled={!canUpload} onClick={a.upload}>
          {s.busy ? <><Spinner />Subiendo…</> : "Subir"}
        </button>
      </div>
    </div>
  );
}
