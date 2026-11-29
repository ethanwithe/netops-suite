import { useEffect, useMemo, useRef, useState } from "react";
import { api, apiErrorMessage } from "../api/client";
import ClientPicker from "../components/ClientPicker";
import ScanEditor from "../components/ScanEditor";
import { detectCorners, previewPage, rotatedBitmap } from "../utils/scanImage";
import type { PageParams } from "../utils/scanImage";
import Spinner from "../components/Spinner";
import type { ClientRecord } from "../store/clients";

interface Prefs { types: string[]; template: string; mode: string; formato: string; tokens: string[]; default_template: string }
interface Page { id: number; file: File; url: string; params: PageParams; thumb: string; how: string; busy: boolean }
interface Saved { files: { filename: string; url: string; bytes: number }[]; pages: number }

const MODES: [string, string][] = [["documento", "Documento (fondo blanco, texto nítido)"], ["gris", "Escala de grises"], ["bn", "Blanco y negro (archivo más liviano)"], ["color", "Color original"]];
const HOW: Record<string, string> = { auto: "Recortada sola", manual: "Ajustada a mano", enderezada: "Enderezada", ninguno: "Sin recorte" };

/** Escanear documentos: tipo, cliente (guardado o nuevo, SOT opcional), hojas -> PDF o imágenes con nombre automático. */
export default function ScanPage() {
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [tipo, setTipo] = useState("");
  const [nuevoTipo, setNuevoTipo] = useState("");
  const [sot, setSot] = useState(""); const [cliente, setCliente] = useState(""); const [cid, setCid] = useState(""); const [proyecto, setProyecto] = useState("");
  const [pages, setPages] = useState<Page[]>([]);
  const [mode, setMode] = useState("documento");
  const [formato, setFormato] = useState("pdf");
  const [tpl, setTpl] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState<Saved | null>(null);
  const [showCfg, setShowCfg] = useState(false);
  const seq = useRef(1);

  useEffect(() => {
    api.get<Prefs>("/scan/prefs").then((r) => { setPrefs(r.data); setTpl(r.data.template); setMode(r.data.mode); setFormato(r.data.formato); setTipo(r.data.types[0] || ""); })
      .catch((e) => setErr(apiErrorMessage(e, "No se pudo cargar la configuración.")));
  }, []);
  useEffect(() => () => pages.forEach((p) => URL.revokeObjectURL(p.url)), []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!prefs) return;
    const t = window.setTimeout(() => {
      api.get<{ name: string }>("/scan/preview-name", { params: { tipo, sot, cid, cliente, proyecto, template: tpl } }).then((r) => setName(r.data.name)).catch(() => undefined);
    }, 250);
    return () => window.clearTimeout(t);
  }, [prefs, tipo, sot, cid, cliente, proyecto, tpl]);

  const patch = (id: number, v: Partial<Page>) => setPages((p) => p.map((x) => (x.id === id ? { ...x, ...v } : x)));
  /** Detecta la hoja (si hace falta) y arma la miniatura con el resultado final. */
  const process = async (pg: Page, params: PageParams, detect: boolean) => {
    patch(pg.id, { busy: true });
    try {
      const { blob } = await rotatedBitmap(pg.file, params.rot);
      let pr = params;
      if (detect && params.crop && !params.corners) { const c = await detectCorners(blob); pr = { ...params, corners: c }; }
      const r = await previewPage(blob, pr);
      setPages((all) => all.map((x) => { if (x.id !== pg.id) return x; if (x.thumb) URL.revokeObjectURL(x.thumb); return { ...x, params: pr, thumb: r.url, how: r.how, busy: false }; }));
    } catch { patch(pg.id, { busy: false }); }
  };
  const add = (list: FileList | null) => {
    if (!list) return;
    const arr: Page[] = Array.from(list).filter((f) => f.type.startsWith("image/")).map((f) => ({
      id: seq.current++, file: f, url: URL.createObjectURL(f), params: { rot: 0, corners: null, crop: true, modo: mode }, thumb: "", how: "", busy: true,
    }));
    setPages((p) => [...p, ...arr]); setDone(null);
    void (async () => { for (const pg of arr) await process(pg, pg.params, true); })();   // una por una: no satura el servidor
  };
  const [editing, setEditing] = useState<Page | null>(null);
  const changeMode = (m: string) => {
    setMode(m);
    void (async () => { for (const pg of pages) await process(pg, { ...pg.params, modo: m }, false); })();
  };
  const move = (i: number, d: number) => setPages((p) => { const a = [...p]; const j = i + d; if (j < 0 || j >= a.length) return p; [a[i], a[j]] = [a[j], a[i]]; return a; });
  const remove = (id: number) => setPages((p) => { const x = p.find((q) => q.id === id); if (x) URL.revokeObjectURL(x.url); return p.filter((q) => q.id !== id); });

  const pick = (c: ClientRecord) => { setSot(c.sot || ""); setCliente(c.nombre || ""); setCid(c.cid || ""); setProyecto(c.proy || ""); };
  const savePrefs = async (over: Partial<Prefs>) => {
    if (!prefs) return;
    const next = { ...prefs, ...over };
    try { const r = await api.put<Prefs>("/scan/prefs", { types: next.types, template: next.template, mode: next.mode, formato: next.formato }); setPrefs({ ...prefs, ...r.data }); setTpl(r.data.template); return r.data; }
    catch (e) { setErr(apiErrorMessage(e, "No se pudo guardar la configuración.")); }
  };
  const addType = async () => {
    const t = nuevoTipo.trim();
    if (!t || !prefs) return;
    const r = await savePrefs({ types: [...prefs.types.filter((x) => x.toLowerCase() !== t.toLowerCase()), t] });
    if (r) { setTipo(t); setNuevoTipo(""); }
  };
  const delType = async (t: string) => {
    if (!prefs || prefs.types.length <= 1) return;
    const r = await savePrefs({ types: prefs.types.filter((x) => x !== t) });
    if (r && tipo === t) setTipo(r.types[0]);
  };

  const canSave = pages.length > 0 && !!tipo && (!!sot.trim() || !!cliente.trim()) && !busy;
  const save = async () => {
    setBusy(true); setErr(""); setDone(null);
    try {
      const fd = new FormData();
      fd.append("tipo", tipo); fd.append("sot", sot); fd.append("cliente", cliente); fd.append("cid", cid); fd.append("proyecto", proyecto);
      fd.append("formato", formato); fd.append("modo", mode);
      pages.forEach((p) => fd.append("files", p.file));
      fd.append("params", JSON.stringify(pages.map((p) => ({ rot: p.params.rot, corners: p.params.crop ? p.params.corners : null, recortar: p.params.crop, modo: p.params.modo }))));
      if (prefs && (tpl !== prefs.template || mode !== prefs.mode || formato !== prefs.formato)) await savePrefs({ template: tpl, mode, formato });
      const r = await api.post<Saved>("/scan/save", fd, { timeout: 120000 });
      setDone(r.data);
      pages.forEach((p) => URL.revokeObjectURL(p.url));
      setPages([]);
    } catch (e) { setErr(apiErrorMessage(e, "No se pudo guardar el escaneo.")); } finally { setBusy(false); }
  };

  const chips = useMemo(() => prefs?.types || [], [prefs]);
  if (!prefs) return <div className="card text-sm">{err || <span className="inline-flex items-center gap-2"><Spinner />Cargando…</span>}</div>;
  return (
    <div className="space-y-3">
      <h2 className="page-title">Escanear documentos</h2>

      <div className="card space-y-2">
        <div className="text-sm font-semibold">1. Tipo de documento</div>
        <div className="flex flex-wrap gap-2">
          {chips.map((t) => (
            <span key={t} className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-sm ${tipo === t ? "border-brand-600 bg-brand-600 text-white" : "border-slate-300"}`}>
              <button onClick={() => setTipo(t)}>{t}</button>
              {chips.length > 1 && <button className="opacity-60 hover:opacity-100" title="Quitar de la lista" onClick={() => void delType(t)}>×</button>}
            </span>
          ))}
        </div>
        <div className="flex gap-2">
          <input className="input max-w-xs" placeholder="Crear otro tipo (ej. Acta de mantenimiento)" value={nuevoTipo} onChange={(e) => setNuevoTipo(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void addType(); }} />
          <button className="btn-secondary text-xs" disabled={!nuevoTipo.trim()} onClick={() => void addType()}>Agregar</button>
        </div>
      </div>

      <div className="card space-y-2">
        <div className="flex items-center gap-3"><div className="text-sm font-semibold">2. Cliente</div><ClientPicker onPick={pick} /></div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
          <label className="text-xs">SOT (opcional)<input className="input mt-1" value={sot} onChange={(e) => setSot(e.target.value)} /></label>
          <label className="text-xs sm:col-span-2">Nombre del cliente<input className="input mt-1" value={cliente} onChange={(e) => setCliente(e.target.value)} /></label>
          <label className="text-xs">CID (opcional)<input className="input mt-1" value={cid} onChange={(e) => setCid(e.target.value)} /></label>
        </div>
        <p className="text-[11px] text-slate-500">Si el cliente no existe se crea y queda guardado para las demás ventanas.</p>
      </div>

      <div className="card space-y-2">
        <div className="text-sm font-semibold">3. Hojas <span className="text-xs font-normal text-slate-500">· se recortan y enderezan solas; toca una hoja para ajustar las esquinas, girar o cambiar el filtro</span></div>
        <div className="flex flex-wrap gap-2">
          <label className="btn-primary cursor-pointer text-xs">Tomar foto<input className="hidden" type="file" accept="image/*" capture="environment" onChange={(e) => { add(e.target.files); e.target.value = ""; }} /></label>
          <label className="btn-secondary cursor-pointer text-xs">Subir imágenes<input className="hidden" type="file" accept="image/*" multiple onChange={(e) => { add(e.target.files); e.target.value = ""; }} /></label>
          {pages.length > 0 && <button className="btn-secondary text-xs" onClick={() => { pages.forEach((p) => URL.revokeObjectURL(p.url)); setPages([]); }}>Quitar todas</button>}
        </div>
        {pages.length > 0 && (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-7">
            {pages.map((p, i) => (
              <div key={p.id} className="rounded border border-slate-200 p-1 text-center dark:border-slate-700">
                <button className="relative block w-full" title="Ajustar recorte" onClick={() => setEditing(p)}>
                  <img src={p.thumb || p.url} alt={`Hoja ${i + 1}`} className="h-28 w-full rounded object-contain" />
                  {p.busy && <span className="absolute inset-0 flex items-center justify-center bg-white/60"><Spinner /></span>}
                </button>
                <div className="text-[10px] text-slate-500">{p.busy ? "Procesando…" : HOW[p.how] || ""}</div>
                <div className="mt-1 flex items-center justify-center gap-1 text-[11px]">
                  <button disabled={i === 0} onClick={() => move(i, -1)}>◀</button><span>{i + 1}</span><button disabled={i === pages.length - 1} onClick={() => move(i, 1)}>▶</button>
                  <button className="ml-1 text-red-500" onClick={() => remove(p.id)}>Quitar</button>
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <label>Mejora <select className="input ml-1 w-72" value={mode} onChange={(e) => changeMode(e.target.value)}>{MODES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label>Formato <select className="input ml-1 w-40" value={formato} onChange={(e) => setFormato(e.target.value)}><option value="pdf">PDF (una sola hoja por página)</option><option value="imagen">Imágenes (JPG)</option></select></label>
        </div>
      </div>

      {editing && <ScanEditor file={editing.file} initial={editing.params} onClose={() => setEditing(null)} onApply={(pr) => { const pg = editing; setEditing(null); void process(pg, pr, false); }} />}

      <div className="card space-y-2">
        <div className="flex items-center gap-3 text-sm"><span className="font-semibold">4. Nombre del archivo</span>
          <button className="text-xs text-brand-600 underline" onClick={() => setShowCfg(!showCfg)}>{showCfg ? "Ocultar formato" : "Cambiar formato"}</button></div>
        <div className="rounded bg-slate-100 px-3 py-2 font-mono text-sm dark:bg-slate-800">{name || "…"}{formato === "pdf" ? ".pdf" : ".jpg"}</div>
        {showCfg && (
          <div className="space-y-1 text-xs">
            <input className="input" value={tpl} onChange={(e) => setTpl(e.target.value)} />
            <div className="flex flex-wrap items-center gap-1">Datos: {prefs.tokens.map((t) => <button key={t} className="rounded border border-slate-300 px-1.5" onClick={() => setTpl((v) => `${v}${v && !v.endsWith("_") ? "_" : ""}{${t}}`)}>{`{${t}}`}</button>)}
              <button className="ml-2 underline" onClick={() => setTpl(prefs.default_template)}>Restablecer</button></div>
            <p className="text-slate-500">Separa las partes con «_». Si falta un dato (por ejemplo la SOT), esa parte se omite. Se guarda para tu usuario.</p>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button className="btn-primary" disabled={!canSave} onClick={() => void save()}>{busy ? <span className="inline-flex items-center gap-2"><Spinner />Procesando…</span> : `Guardar escaneo (${pages.length} hoja${pages.length === 1 ? "" : "s"})`}</button>
        {err && <span className="text-sm text-red-600">{err}</span>}
      </div>
      {done && (
        <div className="card space-y-1 text-sm">
          <div className="font-semibold text-emerald-700">Guardado en la carpeta del cliente ({done.pages} hoja{done.pages === 1 ? "" : "s"})</div>
          {done.files.map((f) => <a key={f.filename} href={f.url} download={f.filename} target="_blank" rel="noreferrer" className="block break-all text-brand-600 hover:underline">Descargar {f.filename} ({Math.round(f.bytes / 1024)} KB)</a>)}
          <p className="text-[11px] text-slate-500">Si ya existía uno con ese nombre, el anterior se conservó con su fecha.</p>
        </div>
      )}
    </div>
  );
}
