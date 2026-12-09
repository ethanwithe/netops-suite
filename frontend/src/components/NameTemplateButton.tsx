import { useEffect, useState } from "react";
import { apiErrorMessage } from "../api/client";
import { cleanTemplate, DEFAULTS, getTpl, refreshNaming, renderName, resetTemplate, saveTemplate, useNaming } from "../store/naming";
import type { NameKind } from "../store/naming";

const SAMPLE = { sot: "SOT-2334", cid: "9866", cliente: "Cliente Demo", sede: "Sede Lima", proy: "Proyecto", contrata: "Mi contrata", version: "01", nombre: "Mi documento" };

/** «Nombre del archivo»: cada usuario puede ajustar el suyo; el administrador también puede aplicarlo a todos (formato base). */
export default function NameTemplateButton({ kind, ext = ".pdf", className = "" }: { kind: NameKind; ext?: string; className?: string }) {
  const nm = useNaming();
  const [open, setOpen] = useState(false);
  const [tpl, setTpl] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => { void refreshNaming(); }, []);
  useEffect(() => { if (open) { setTpl(getTpl(kind)); setAll(false); setErr(""); void refreshNaming(); } }, [open, kind]);

  const valid = !!cleanTemplate(tpl);
  const info = nm?.kinds?.[kind];
  const tokens = nm?.tokens ?? {};

  async function run(fn: () => Promise<void>) {
    setBusy(true); setErr("");
    try { await fn(); setOpen(false); } catch (e) { setErr(apiErrorMessage(e, "No se pudo guardar (sin conexión).")); }
    setBusy(false);
  }

  return (
    <>
      <button type="button" className={`btn-secondary text-xs ${className}`} onClick={() => setOpen(true)} title="Cambiar cómo se nombra el archivo">✎ Nombre del archivo</button>
      {open && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/40 p-3" onClick={() => setOpen(false)}>
          <div className="card pop-solid w-full max-w-lg space-y-3 p-4" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-base font-semibold">Nombre del archivo · {info?.label ?? kind}</h3>
            <label className="block text-xs font-medium text-slate-600">Formato
              <input className="input mt-1 w-full font-mono" value={tpl} onChange={(e) => setTpl(e.target.value)} spellCheck={false} />
            </label>
            <div className="flex flex-wrap gap-1">
              {Object.entries(tokens).map(([k, label]) => (
                <button key={k} type="button" className="rounded border border-slate-300 px-1.5 py-0.5 text-[11px] hover:bg-slate-100" title={label}
                  onClick={() => setTpl((t) => t + `{${k}}`)}>{`{${k}}`}</button>
              ))}
            </div>
            <p className="text-[11px] text-slate-500">Escribe texto y campos. Lo que va entre [corchetes] solo aparece si sus campos tienen dato. Ejemplo: <span className="font-mono">{DEFAULTS[kind]}</span></p>
            <p className="text-xs">Quedará como: <span className={`break-all font-mono ${valid ? "text-slate-800" : "text-red-600"}`}>{valid ? renderName(tpl, kind, SAMPLE, ext) : "formato no válido"}</span></p>
            {nm?.can_edit_all && (
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
                Aplicar a todos (formato base)</label>
            )}
            {err && <p className="text-xs text-red-600">{err}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className="btn-secondary" disabled={busy} onClick={() => run(() => resetTemplate(kind, all ? "all" : "me"))}>Restablecer</button>
              <button type="button" className="btn-secondary" onClick={() => setOpen(false)}>Cancelar</button>
              <button type="button" className="btn-primary" disabled={busy || !valid} onClick={() => run(() => saveTemplate(kind, tpl, all ? "all" : "me"))}>Guardar</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
