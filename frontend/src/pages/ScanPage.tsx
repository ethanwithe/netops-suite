import { useEffect, useRef, useState } from "react";
import { api, apiErrorMessage } from "../api/client";
import ClientPicker from "../components/ClientPicker";
import ScanCamera, { ReviewSheet } from "../components/ScanCamera";
import ScanEditor from "../components/ScanEditor";
import Spinner from "../components/Spinner";
import type { ClientRecord } from "../store/clients";
import { detectCorners, previewPage, rotatedBitmap } from "../utils/scanImage";
import type { PageParams } from "../utils/scanImage";

interface Prefs { types: string[]; template: string; mode: string; formato: string; tokens: string[]; default_template: string }
interface Page { id: number; file: File; url: string; params: PageParams; thumb: string; how: string; busy: boolean }
interface Saved { files: { filename: string; url: string; bytes: number }[]; pages: number }

const MODES: [string, string][] = [["color_doc", "Color mejorado"], ["documento", "Grises (documento)"], ["bn", "Blanco y negro"], ["gris", "Grises simple"], ["color", "Color de la foto"]];
const HOW: Record<string, string> = { auto: "Recortada", manual: "Ajustada", enderezada: "Enderezada", ninguno: "Sin recorte", original: "Original" };

/** Escanear documentos: cámara en vivo que detecta, recorta y aplana la hoja; o fotos subidas. Todo en una sola pantalla. */
export default function ScanPage() {
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [tipo, setTipo] = useState("");
  const [nuevoTipo, setNuevoTipo] = useState("");
  const [sot, setSot] = useState(""); const [cliente, setCliente] = useState(""); const [cid, setCid] = useState(""); const [proyecto, setProyecto] = useState("");
  const [pages, setPages] = useState<Page[]>([]);
  const [mode, setMode] = useState("color_doc");
  const [original, setOriginal] = useState(false);
  const [formato, setFormato] = useState("pdf");
  const [tpl, setTpl] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState<Saved | null>(null);
  const [showCfg, setShowCfg] = useState(false);
  const [editing, setEditing] = useState<Page | null>(null);
  const [cam, setCam] = useState(false);
  const [reviewId, setReviewId] = useState<number | null>(null);   // hoja que se está viendo (dentro o fuera de la cámara)
  const [camMsg, setCamMsg] = useState("");
  const seq = useRef(1);
  const eff = original ? "original" : mode;

  useEffect(() => {
    api.get<Prefs>("/scan/prefs").then((r) => { setPrefs(r.data); setTpl(r.data.template); setMode(r.data.mode === "original" ? "color_doc" : r.data.mode); setFormato(r.data.formato); setTipo(r.data.types[0] || ""); })
      .catch((e) => setErr(apiErrorMessage(e, "No se pudo cargar la configuración.")));
  }, []);
  useEffect(() => () => pages.forEach((p) => { URL.revokeObjectURL(p.url); if (p.thumb) URL.revokeObjectURL(p.thumb); }), []); // eslint-disable-line react-hooks/exhaustive-deps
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
      const { blob } = await rotatedBitmap(pg.file, params.rot, 1400);
      let pr = params;
      if (detect && params.crop && !params.corners && params.modo !== "original") pr = { ...params, corners: await detectCorners(blob) };
      const r = await previewPage(blob, pr);
      setPages((all) => all.map((x) => { if (x.id !== pg.id) return x; if (x.thumb) URL.revokeObjectURL(x.thumb); return { ...x, params: pr, thumb: r.url, how: r.how, busy: false }; }));
    } catch { patch(pg.id, { busy: false }); }
  };
  const queue = useRef<Promise<void>>(Promise.resolve());
  const addFiles = (files: File[]): number[] => {
    const arr: Page[] = files.filter((f) => f.type.startsWith("image/")).map((f) => ({
      id: seq.current++, file: f, url: URL.createObjectURL(f), params: { rot: 0, corners: null, crop: true, modo: eff }, thumb: "", how: "", busy: true,
    }));
    if (!arr.length) return [];
    setPages((p) => [...p, ...arr]); setDone(null);
    for (const pg of arr) queue.current = queue.current.then(() => process(pg, pg.params, true));   // una por una
    return arr.map((x) => x.id);
  };
  const move = (i: number, d: number) => setPages((p) => { const a = [...p]; const j = i + d; if (j < 0 || j >= a.length) return p; [a[i], a[j]] = [a[j], a[i]]; return a; });
  const remove = (id: number) => setPages((p) => { const x = p.find((q) => q.id === id); if (x) { URL.revokeObjectURL(x.url); if (x.thumb) URL.revokeObjectURL(x.thumb); } return p.filter((q) => q.id !== id); });
  const reprocessAll = (m: string) => { for (const pg of pages) queue.current = queue.current.then(() => process(pg, { ...pg.params, modo: m }, false)); };
  const changeMode = (m: string) => { setMode(m); if (!original) reprocessAll(m); };
  const toggleOriginal = (o: boolean) => { setOriginal(o); reprocessAll(o ? "original" : mode); };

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

  const anyBusy = pages.some((p) => p.busy);
  const canSave = pages.length > 0 && !!tipo && (!!sot.trim() || !!cliente.trim()) && !busy && !anyBusy;
  const save = async () => {
    setBusy(true); setErr(""); setDone(null);
    try {
      const fd = new FormData();
      fd.append("tipo", tipo); fd.append("sot", sot); fd.append("cliente", cliente); fd.append("cid", cid); fd.append("proyecto", proyecto);
      fd.append("formato", formato); fd.append("modo", eff);
      pages.forEach((p) => fd.append("files", p.file));
      fd.append("params", JSON.stringify(pages.map((p) => ({ rot: p.params.rot, corners: p.params.crop ? p.params.corners : null, recortar: p.params.crop && p.params.modo !== "original", modo: p.params.modo }))));
      if (prefs && (tpl !== prefs.template || formato !== prefs.formato || (!original && mode !== prefs.mode))) await savePrefs({ template: tpl, mode, formato });
      const r = await api.post<Saved>("/scan/save", fd, { timeout: 180000 });
      setDone(r.data);
      if (cam) { setCamMsg(`Guardado en la carpeta del cliente (${r.data.pages} hoja${r.data.pages === 1 ? "" : "s"})`); window.setTimeout(() => { setCam(false); setCamMsg(""); }, 1200); }
      setReviewId(null);
      pages.forEach((p) => { URL.revokeObjectURL(p.url); if (p.thumb) URL.revokeObjectURL(p.thumb); });
      setPages([]);
    } catch (e) { setErr(apiErrorMessage(e, "No se pudo guardar el escaneo.")); } finally { setBusy(false); }
  };

  if (!prefs) return <div className="card text-sm">{err || <span className="inline-flex items-center gap-2"><Spinner />Cargando…</span>}</div>;
  const rv = reviewId != null ? pages.find((p) => p.id === reviewId) : undefined;
  const rvIdx = rv ? pages.indexOf(rv) : -1;
  const hint = !tipo ? "Elige el tipo de documento antes de guardar" : !(sot.trim() || cliente.trim()) ? "Para guardar falta el cliente o la SOT: complétalo al cerrar esta vista" : "";
  const reviewData = rv ? { thumb: rv.thumb, busy: rv.busy, index: rvIdx + 1, total: pages.length, filename: `${name || "hoja"}-${rvIdx + 1}.jpg`, canSave, saving: busy, hint, savedMsg: camMsg } : null;
  const goPage = (d: number) => { if (!pages.length) return; setReviewId(pages[(Math.max(0, rvIdx) + d + pages.length) % pages.length].id); };
  const dropPage = () => {
    if (!rv) return;
    const next = pages.length > 1 ? pages[rvIdx + 1 < pages.length ? rvIdx + 1 : rvIdx - 1].id : null;
    remove(rv.id);
    setReviewId(next);
  };
  const lastThumb = [...pages].reverse().find((p) => p.thumb)?.thumb;
  return (
    <div className="space-y-2 pb-16">
      <div className="grid grid-cols-1 gap-2 lg:grid-cols-[340px_1fr]">
        {/* ---------- datos (izquierda en pantallas grandes) ---------- */}
        <div className="card space-y-2 !p-2.5">
          <div>
            <div className="mb-1 text-xs font-semibold text-slate-500">TIPO</div>
            <div className="flex flex-wrap gap-1">
              {prefs.types.map((t) => (
                <span key={t} className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${tipo === t ? "border-brand-600 bg-brand-600 text-white" : "border-slate-300"}`}>
                  <button onClick={() => setTipo(t)}>{t}</button>
                  {prefs.types.length > 1 && <button className="opacity-60 hover:opacity-100" title="Quitar" onClick={() => void delType(t)}>×</button>}
                </span>
              ))}
            </div>
            <div className="mt-1 flex gap-1">
              <input className="input !py-1 text-xs" placeholder="+ otro tipo" value={nuevoTipo} onChange={(e) => setNuevoTipo(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void addType(); }} />
              <button className="btn-secondary !px-2 !py-1 text-xs" disabled={!nuevoTipo.trim()} onClick={() => void addType()}>Agregar</button>
            </div>
          </div>
          <div>
            <div className="mb-1 flex items-center justify-between"><span className="text-xs font-semibold text-slate-500">CLIENTE</span><ClientPicker onPick={pick} /></div>
            <div className="grid grid-cols-2 gap-1.5">
              <input className="input !py-1 text-sm" placeholder="SOT (opcional)" value={sot} onChange={(e) => setSot(e.target.value)} />
              <input className="input !py-1 text-sm" placeholder="CID (opcional)" value={cid} onChange={(e) => setCid(e.target.value)} />
              <input className="input col-span-2 !py-1 text-sm" placeholder="Nombre del cliente" value={cliente} onChange={(e) => setCliente(e.target.value)} />
            </div>
          </div>
          <div>
            <div className="flex items-center justify-between text-xs"><span className="font-semibold text-slate-500">ARCHIVO</span>
              <button className="text-brand-600 underline" onClick={() => setShowCfg(!showCfg)}>{showCfg ? "ocultar" : "cambiar formato"}</button></div>
            <div className="break-all rounded bg-slate-100 px-2 py-1 font-mono text-xs dark:bg-slate-800">{name || "…"}{formato === "pdf" ? ".pdf" : ".jpg"}</div>
            {showCfg && (
              <div className="mt-1 space-y-1 text-xs">
                <input className="input !py-1" value={tpl} onChange={(e) => setTpl(e.target.value)} />
                <div className="flex flex-wrap items-center gap-1">{prefs.tokens.map((t) => <button key={t} className="rounded border border-slate-300 px-1" onClick={() => setTpl((v) => `${v}${v && !v.endsWith("_") ? "_" : ""}{${t}}`)}>{`{${t}}`}</button>)}
                  <button className="underline" onClick={() => setTpl(prefs.default_template)}>restablecer</button></div>
              </div>
            )}
          </div>
        </div>

        {/* ---------- hojas (derecha) ---------- */}
        <div className="card space-y-2 !p-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <button className="btn-primary !py-1.5 text-sm" onClick={() => setCam(true)}>📷 Escanear con cámara</button>
            <label className="btn-secondary cursor-pointer !py-1.5 text-sm">Subir fotos<input className="hidden" type="file" accept="image/*" multiple onChange={(e) => { addFiles(Array.from(e.target.files || [])); e.target.value = ""; }} /></label>
            <label className="btn-secondary cursor-pointer !py-1.5 text-sm sm:hidden">Foto del teléfono<input className="hidden" type="file" accept="image/*" capture="environment" onChange={(e) => { addFiles(Array.from(e.target.files || [])); e.target.value = ""; }} /></label>
            {pages.length > 0 && <button className="text-xs text-slate-500 underline" onClick={() => { pages.forEach((p) => { URL.revokeObjectURL(p.url); if (p.thumb) URL.revokeObjectURL(p.thumb); }); setPages([]); }}>Quitar todas</button>}
            <span className="ml-auto inline-flex overflow-hidden rounded border border-slate-300 text-xs">
              <button className={`px-2.5 py-1 ${!original ? "bg-brand-600 text-white" : ""}`} onClick={() => toggleOriginal(false)}>Escaneado</button>
              <button className={`px-2.5 py-1 ${original ? "bg-brand-600 text-white" : ""}`} onClick={() => toggleOriginal(true)}>Dejar original</button>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className={original ? "opacity-40" : ""}>Mejora <select className="input !w-44 !py-0.5 text-xs" disabled={original} value={mode} onChange={(e) => changeMode(e.target.value)}>{MODES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label>Formato <select className="input !w-28 !py-0.5 text-xs" value={formato} onChange={(e) => setFormato(e.target.value)}><option value="pdf">PDF</option><option value="imagen">Imágenes</option></select></label>
            <span className="text-slate-500">{original ? "Se guarda la foto tal cual, sin recorte ni filtro." : "Recorta, endereza y quita arrugas y sombras."}</span>
          </div>
          {pages.length === 0 ? (
            <button className="flex h-32 w-full items-center justify-center rounded border-2 border-dashed border-slate-300 text-sm text-slate-500" onClick={() => setCam(true)}>Toca para escanear la primera hoja</button>
          ) : (
            <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4 xl:grid-cols-6">
              {pages.map((p, i) => (
                <div key={p.id} className="rounded border border-slate-200 p-1 dark:border-slate-700">
                  <button className="relative block w-full" title="Ver la hoja" onClick={() => setReviewId(p.id)}>
                    <img src={p.thumb || p.url} alt={`Hoja ${i + 1}`} className="h-32 w-full rounded bg-white object-contain" />
                    {p.busy && <span className="absolute inset-0 flex items-center justify-center bg-white/60"><Spinner /></span>}
                    <span className="absolute left-1 top-1 rounded bg-black/60 px-1 text-[10px] text-white">{i + 1}</span>
                  </button>
                  <div className="mt-0.5 flex items-center justify-between text-[10px] text-slate-500">
                    <span>{p.busy ? "…" : HOW[p.how] || ""} <button className="underline" onClick={() => setEditing(p)}>ajustar</button></span>
                    <span className="flex gap-1"><button disabled={i === 0} onClick={() => move(i, -1)}>◀</button><button disabled={i === pages.length - 1} onClick={() => move(i, 1)}>▶</button><button className="text-red-500" onClick={() => remove(p.id)}>✕</button></span>
                  </div>
                </div>
              ))}
            </div>
          )}
          {done && (
            <div className="rounded border border-emerald-300 bg-emerald-50 p-2 text-xs dark:bg-emerald-950/30">
              <b className="text-emerald-700">Guardado en la carpeta del cliente ({done.pages} hoja{done.pages === 1 ? "" : "s"})</b>
              {done.files.map((f) => <a key={f.filename} href={f.url} target="_blank" rel="noreferrer" className="block break-all text-brand-600 hover:underline">{f.filename} ({Math.round(f.bytes / 1024)} KB)</a>)}
            </div>
          )}
        </div>
      </div>

      {/* ---------- barra de guardado fija: no hay que bajar ---------- */}
      <div className="fixed inset-x-0 bottom-0 z-30 flex items-center gap-2 border-t border-slate-200 bg-white/95 px-3 py-2 backdrop-blur dark:border-slate-700 dark:bg-slate-900/95 lg:left-[var(--sidebar-w,0px)]" style={{ paddingBottom: "max(8px, env(safe-area-inset-bottom))" }}>
        <button className="btn-primary flex-1 sm:flex-none" disabled={!canSave} onClick={() => void save()}>
          {busy ? <span className="inline-flex items-center gap-2"><Spinner />Guardando…</span> : `Guardar (${pages.length} hoja${pages.length === 1 ? "" : "s"})`}
        </button>
        <span className="truncate text-xs text-slate-500">{!tipo ? "Elige el tipo" : !(sot.trim() || cliente.trim()) ? "Falta el cliente o la SOT" : anyBusy ? "Procesando hojas…" : ""}</span>
        {err && <span className="truncate text-xs text-red-600">{err}</span>}
      </div>

      {cam && (
        <ScanCamera
          count={pages.length} lastThumb={lastThumb}
          review={reviewData}
          onCapture={(f) => { const ids = addFiles([f]); if (ids[0] != null) setReviewId(ids[0]); }}
          onClose={() => { setCam(false); setReviewId(null); }}
          onRepeat={() => { if (rv) remove(rv.id); setReviewId(null); }}
          onDelete={dropPage}
          onNext={() => setReviewId(null)}
          onSave={() => void save()}
          onView={() => { const l = pages[pages.length - 1]; if (l) setReviewId(l.id); }}
          onPrevPage={() => goPage(-1)} onNextPage={() => goPage(1)}
        />
      )}
      {!cam && reviewData && (
        <ReviewSheet fixed r={reviewData} onDelete={dropPage} onNext={() => setReviewId(null)} nextLabel="Cerrar" onSave={() => void save()}
          onPrev={() => goPage(-1)} onForward={() => goPage(1)} onAdjust={() => { if (rv) { setReviewId(null); setEditing(rv); } }} />
      )}
      {editing && <ScanEditor file={editing.file} initial={editing.params} onClose={() => setEditing(null)} onApply={(pr) => { const pg = editing; setEditing(null); queue.current = queue.current.then(() => process(pg, pr, false)); }} />}
    </div>
  );
}
