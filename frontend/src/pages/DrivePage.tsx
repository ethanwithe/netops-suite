import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { FileGlyph, FolderGlyph } from "../components/DriveIcons";
import type { FileKind } from "../components/DriveIcons";
import { Link, useSearchParams } from "react-router-dom";
import { api, apiErrorMessage } from "../api/client";
import PdfView from "../components/PdfView";
import OfficeView from "../components/OfficeView";
import Spinner from "../components/Spinner";
import { can, useAuth } from "../store/auth";
import { listClients } from "../store/clients";
import type { ClientRecord } from "../store/clients";
import { saveFile } from "../utils/saveFile";
import { useBackClose } from "../utils/useBackClose";

interface Crumb { name: string; path: string }
interface Folder { name: string; key: string; path: string; count: number; unit: string; last: string; group?: string }
interface DFile { trashed?: boolean; name: string; label: string; kind: string; url: string; at: string; by: string; source: string; client_id?: string; group?: string; older?: { name: string; label: string; url: string; at: string }[]; older_count?: number }
interface Listing { trash?: boolean; crumbs: Crumb[]; folders: Folder[]; files: DFile[]; level: string; client_id?: string; datos?: { k: string; v: string }[]; total_clients?: number }

const KIND: Record<string, string> = { escaneo: "Escaneo", foto: "Foto", datos: "Datos", carpeta: "ZIP", grafica: "Gráfica", checklist: "CheckList", plantilla: "Plantilla", fotografico: "Reporte fotográfico" };
const ext = (n: string) => (n.split(".").pop() || "").toLowerCase();
const isImg = (f: DFile) => ["jpg", "jpeg", "png", "webp", "gif", "bmp"].includes(ext(f.name)) || f.kind === "foto";
const officeKind = (f: DFile): "docx" | "pptx" | null => {
  const e = ext(f.name) || (f.url.match(/fmt=(\w+)/)?.[1] ?? "");
  return e === "docx" || e === "pptx" ? e : null;
};
const isPdf = (f: DFile) => ext(f.name) === "pdf";
const fileKind = (f: DFile): FileKind => (isPdf(f) ? "pdf" : ["doc", "docx"].includes(ext(f.name)) || f.url.includes("fmt=docx") ? "doc" : ["xls", "xlsx"].includes(ext(f.name)) || f.url.includes("fmt=xlsx") ? "xls" : ["ppt", "pptx"].includes(ext(f.name)) ? "ppt" : ext(f.name) === "zip" ? "zip" : f.kind === "datos" ? "datos" : "file");
const icon = (f: DFile, size = 40) => <FileGlyph kind={fileKind(f)} size={size} />;
/** Página de lectura (Word, Excel, PowerPoint, ZIP, texto…) para cualquier archivo que no sea imagen ni PDF. */
const previewUrl = (f: DFile) => {
  const m = f.url.match(/\/client\/([^/]+)\/datos\?fmt=(\w+)/);
  return m ? `/api/drive/preview?source=data&client_id=${m[1]}&fmt=${m[2]}` : `/api/drive/preview?source=${f.source}&name=${encodeURIComponent(f.name)}`;
};
const inl = (f: DFile) => (f.source === "output" ? f.url + (f.url.includes("?") ? "&" : "?") + "inline=true" : f.url);
const SIZES = [{ k: "s", px: 84 }, { k: "m", px: 128 }, { k: "l", px: 190 }];
const lsGet = (k: string, d: string) => { try { return localStorage.getItem(k) || d; } catch { return d; } };

/** Archivos: carpetas por año > mes > cliente (admin: año > usuario > mes > cliente). Lista o iconos, vista previa, mover y borrar. */
export default function DrivePage() {
  const [sp, setSp] = useSearchParams();
  const { me } = useAuth();
  const path = sp.get("path") || "";                         // la carpeta vive en la dirección: «Atrás» sube carpeta por carpeta
  const setPath = (p: string) => setSp(p ? { path: p } : {});
  const [q, setQ] = useState(""); const [qs, setQs] = useState("");
  const [versions, setVersions] = useState(false);
  const [data, setData] = useState<Listing | null>(null);
  const [err, setErr] = useState(""); const [note, setNote] = useState("");
  const [busy, setBusy] = useState("");
  const [view, setViewS] = useState<"list" | "icons">(lsGet("netops.drive.view", window.innerWidth < 640 ? "icons" : "list") as "list" | "icons");
  const [size, setSizeS] = useState(lsGet("netops.drive.size", "m"));
  const [open, setOpen] = useState<DFile | null>(null);
  useBackClose(!!open, () => setOpen(null));
  const [selMode, setSelMode] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  useEffect(() => { setSel(new Set()); setSelMode(false); }, [path]);
  const [menu, setMenu] = useState<string | null>(null);
  const [menuRect, setMenuRect] = useState<DOMRect | null>(null);
  const [moveFile, setMoveFile] = useState<DFile | null>(null);
  const [moveFolder, setMoveFolder] = useState<Folder | null>(null);
  const setView = (v: "list" | "icons") => { setViewS(v); try { localStorage.setItem("netops.drive.view", v); } catch { /* sin almacenamiento */ } };
  const setSize = (s: string) => { setSizeS(s); try { localStorage.setItem("netops.drive.size", s); } catch { /* sin almacenamiento */ } };
  const px = SIZES.find((s) => s.k === size)?.px || 128;

  useEffect(() => { const t = window.setTimeout(() => setQs(q), 300); return () => window.clearTimeout(t); }, [q]);
  const load = useCallback(async () => {
    try { setData((await api.get<Listing>("/drive/list", { params: { path, q: qs, versions } })).data); setErr(""); }
    catch (e) { setErr(apiErrorMessage(e, "No se pudo abrir la carpeta.")); setData(null); }
  }, [path, qs, versions]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { const h = () => setMenu(null); document.addEventListener("click", h); window.addEventListener("resize", h); document.addEventListener("scroll", h, true); return () => { document.removeEventListener("click", h); window.removeEventListener("resize", h); document.removeEventListener("scroll", h, true); }; }, []);

  const download = async (url: string, name: string, key: string) => {
    setBusy(key);
    try { await saveFile(url, name); } catch (e) { setErr(apiErrorMessage(e, "No se pudo descargar.")); } finally { setBusy(""); }
  };
  /** Datos del cliente: se baja en el formato elegido (TXT, Word o Excel). */
  const downloadFile = (f: DFile, fmt?: string) => {
    if (f.kind === "datos") { const x = fmt || "txt"; void download(f.url.replace(/fmt=\w+/, `fmt=${x}`), `Datos del cliente.${x}`, f.url); }
    else void download(f.url, dname(f), f.url);
  };
  const zipUrl = (p: string) => `/api/drive/zip?path=${encodeURIComponent(p)}`;
  const dname = (f: DFile) => (f.kind === "datos" ? `Datos del cliente.${f.url.match(/fmt=(\w+)/)?.[1] || "txt"}` : f.kind === "foto" ? f.label : f.name);
  const shown = (f: DFile) => (f.kind === "datos" || f.kind === "foto" ? f.label : f.name);
  const clientOf = (f: DFile) => f.client_id || data?.client_id || "";
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); setNote(ok); setErr(""); await load(); } catch (e) { setErr(apiErrorMessage(e, "No se pudo completar.")); }
  };
  const delFile = (f: DFile) => {
    if (f.kind === "datos") { setErr("El archivo de datos se arma solo con la información del cliente."); return; }
    void run(() => api.post("/drive/files/trash", { client_id: clientOf(f), names: [f.name] }), "Enviado a la papelera. Lo recuperas desde la carpeta «Papelera».");
  };
  const picked = (data?.files || []).filter((f) => sel.has(f.name));
  const toggle = (f: DFile) => { if (f.kind === "datos") return; setSel((p) => { const n = new Set(p); if (n.has(f.name)) n.delete(f.name); else n.add(f.name); return n; }); };
  const cid = data?.client_id || "";
  const bulk = (what: "trash" | "restore" | "purge") => {
    if (!picked.length) return;
    if (what === "purge" && !window.confirm(`¿Eliminar para siempre ${picked.length} archivo(s)? No se puede deshacer.`)) return;
    const ok = what === "trash" ? "Enviado a la papelera." : what === "restore" ? "Archivos restaurados." : "Eliminado para siempre.";
    void run(async () => { await api.post(`/drive/files/${what}`, { client_id: cid, names: picked.map((f) => f.name) }); setSel(new Set()); setSelMode(false); }, ok);
  };
  const bulkDownload = () => {
    if (picked.length === 1) { downloadFile(picked[0]); return; }
    if (picked.length > 120) { setErr("Elige hasta 120 archivos, o descarga toda la carpeta en ZIP."); return; }
    void download(`/api/drive/files/zip?client_id=${encodeURIComponent(cid)}&names=${encodeURIComponent(picked.map((f) => f.name).join("|"))}`, "seleccion.zip", "sel");
  };
  const delClient = (fo: Folder) => {
    const id = fo.key;
    if (!window.confirm(`¿Mandar la carpeta «${fo.name}» a la papelera? Podrás recuperarla desde Mis clientes.`)) return;
    void run(() => api.post(`/drive/client/${id}/trash`), "Carpeta enviada a la papelera.");
  };

  const last = data?.crumbs[data.crumbs.length - 1];
  const isClientLevel = data?.level === "c";
  const images = useMemo(() => (data?.files || []).filter(isImg), [data]);
  const grid = { gridTemplateColumns: `repeat(auto-fill, minmax(min(${px}px, 100%), 1fr))` };

  return (
    <div className="space-y-2">
      {can(me, "escanear") && (
        <Link to="/escanear" aria-label="Escanear documentos" title="Escanear documentos" className="fixed bottom-5 right-5 z-40 flex h-14 w-14 items-center justify-center rounded-full bg-brand-600 text-white shadow-lg active:scale-95" style={{ marginBottom: "env(safe-area-inset-bottom)" }}>
          <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M7 12h10" /></svg>
        </Link>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <input className="input !py-1.5 min-w-0 flex-1 sm:max-w-sm" placeholder="Buscar SOT, CID, cliente o archivo…" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="inline-flex overflow-hidden rounded border border-slate-300 text-xs">
          <button className={`px-2.5 py-1.5 ${view === "list" ? "bg-brand-600 text-white" : ""}`} onClick={() => setView("list")} title="Lista">☰ Lista</button>
          <button className={`px-2.5 py-1.5 ${view === "icons" ? "bg-brand-600 text-white" : ""}`} onClick={() => setView("icons")} title="Iconos">▦ Iconos</button>
        </span>
        {view === "icons" && (
          <span className="inline-flex items-center gap-1 text-xs">
            <input type="range" min={0} max={2} step={1} value={SIZES.findIndex((s) => s.k === size)} onChange={(e) => setSize(SIZES[+e.target.value].k)} className="w-20" aria-label="Tamaño de iconos" />
            <span className="w-14 text-slate-500">{size === "s" ? "Pequeño" : size === "m" ? "Mediano" : "Grande"}</span>
          </span>
        )}
        {data?.level === "files" && <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={versions} onChange={(e) => setVersions(e.target.checked)} />Versiones anteriores</label>}
        {data && last && data.level !== "files" && data.folders.length > 0 && (
          <button className="btn-secondary !py-1 text-xs" disabled={busy === "cur"} onClick={() => void download(zipUrl(path), `${last.name}.zip`, "cur")}>{busy === "cur" ? <Spinner /> : "⬇ ZIP de esta carpeta"}</button>
        )}
        {data?.level === "files" && data.files.some((f) => f.kind !== "datos") && (
          <button className={`btn-secondary !py-1 text-xs ${selMode ? "!bg-brand-600 !text-white" : ""}`} onClick={() => { setSelMode(!selMode); setSel(new Set()); }}>{selMode ? "✕ Cancelar selección" : "☑ Seleccionar"}</button>
        )}
        {data?.level === "files" && path && !data.trash && <button className="btn-secondary !py-1 text-xs" disabled={busy === "cur"} onClick={() => void download(zipUrl(path), `${last?.name || "carpeta"}.zip`, "cur")}>{busy === "cur" ? <Spinner /> : "⬇ ZIP"}</button>}
      </div>

      <nav className="flex items-center gap-1 overflow-x-auto whitespace-nowrap pb-1 text-sm">
        {data?.crumbs.map((c, i) => (
          <span key={c.path || "root"} className="flex items-center gap-1">
            {i > 0 && <span className="text-slate-400">/</span>}
            <button className={i === data.crumbs.length - 1 ? "font-semibold" : "text-brand-600 hover:underline"} onClick={() => setPath(c.path)}>{c.name}</button>
          </span>
        ))}
      </nav>
      {selMode && (
        <div className="card sticky top-0 z-20 flex flex-wrap items-center gap-2 !p-2 text-sm">
          <b>{sel.size} seleccionado(s)</b>
          <button className="btn-secondary !py-1 text-xs" onClick={() => setSel(new Set((data?.files || []).filter((f) => f.kind !== "datos").map((f) => f.name)))}>Todos</button>
          <button className="btn-secondary !py-1 text-xs" onClick={() => setSel(new Set())} disabled={!sel.size}>Ninguno</button>
          <span className="flex-1" />
          <button className="btn-secondary !py-1 text-xs" disabled={!sel.size || busy === "sel"} onClick={bulkDownload}>{busy === "sel" ? <Spinner /> : "⬇ Descargar"}</button>
          {data?.trash
            ? <><button className="btn-secondary !py-1 text-xs" disabled={!sel.size} onClick={() => bulk("restore")}>↩ Restaurar</button>
                <button className="btn-secondary !py-1 text-xs !text-red-600" disabled={!sel.size} onClick={() => bulk("purge")}>Eliminar para siempre</button></>
            : <button className="btn-secondary !py-1 text-xs !text-red-600" disabled={!sel.size} onClick={() => bulk("trash")}>🗑 Enviar a la papelera</button>}
        </div>
      )}
      {data?.trash && !selMode && <p className="text-xs text-slate-500">Papelera de esta carpeta: restaura lo que necesites o elimínalo para siempre (usa «Seleccionar»).</p>}
      {qs && <p className="text-xs text-slate-500">Resultados de «{qs}»{data?.total_clients != null ? ` · ${data.total_clients} cliente(s)` : ""}.</p>}
      {note && <p className="text-xs text-emerald-700">{note}</p>}
      {err && <div className="card !p-2 text-sm text-red-600">{err} <button className="underline" onClick={() => { setErr(""); setPath(""); }}>Ir al inicio</button></div>}
      {!data && !err && <div className="card text-sm"><span className="inline-flex items-center gap-2"><Spinner />Cargando…</span></div>}

      {/* ---------------- carpetas ---------------- */}
      {data && data.folders.length > 0 && (
        <div className={view === "icons" ? "grid gap-2" : "space-y-1"} style={view === "icons" ? grid : undefined}>
          {data.folders.map((f) => (
            <div key={f.path} className={`card relative !p-0 ${view === "icons" ? "min-w-0" : "flex items-center"}`}>
              <button className={`flex min-w-0 flex-1 items-center gap-2 p-2 text-left ${view === "icons" ? "w-full flex-col text-center" : ""}`} onClick={() => setPath(f.path)}>
                <span className="flex flex-none items-center justify-center"><FolderGlyph size={view === "icons" ? Math.round(px * 0.5) : 26} kind={f.group === "papelera" ? "papelera" : f.group?.startsWith("fotos") ? "fotos" : f.group === "escaneos" ? "escaneos" : "folder"} /></span>
                <span className="min-w-0 max-w-full"><span className={view === "icons" ? "block w-full text-xs font-medium leading-tight [overflow-wrap:anywhere] line-clamp-3" : "block truncate text-sm font-medium"} title={f.name}>{f.name}</span><span className="block text-[11px] text-slate-500">{f.count} {f.unit}</span></span>
              </button>
              <button className={`px-2 py-1 text-slate-500 hover:text-slate-900 ${view === "icons" ? "absolute right-0 top-0" : ""}`} aria-label="Acciones" onClick={(e) => { e.stopPropagation(); setMenuRect(e.currentTarget.getBoundingClientRect()); setMenu(menu === f.path ? null : f.path); }}>⋯</button>
              {menu === f.path && (
                <MenuPortal rect={menuRect} w={208}>
                  <button className="block w-full px-3 py-1.5 text-left hover:bg-slate-100" onClick={() => { setMenu(null); setPath(f.path); }}>Abrir</button>
                  <button className="block w-full px-3 py-1.5 text-left hover:bg-slate-100" onClick={() => { setMenu(null); void download(zipUrl(f.path), `${f.name}.zip`, f.path); }}>Descargar ZIP</button>
                  {isClientLevel && <button className="block w-full px-3 py-1.5 text-left hover:bg-slate-100" onClick={() => { setMenu(null); setMoveFolder(f); }}>Mover a otro mes o año…</button>}
                  {isClientLevel && <button className="block w-full px-3 py-1.5 text-left text-red-600 hover:bg-slate-100" onClick={() => { setMenu(null); delClient(f); }}>Borrar carpeta</button>}
                </MenuPortal>
              )}
            </div>
          ))}
        </div>
      )}
      {data && data.level !== "files" && !data.folders.length && <p className="text-sm text-slate-500">{qs ? "Nada coincide con la búsqueda." : "Aún no hay archivos. Se crean solos al generar reportes o escanear documentos."}</p>}

      {/* ---------------- archivos ---------------- */}
      {data?.level === "files" && (
        <>
          {data.files.length === 0 && data.folders.length === 0 && <p className="text-sm text-slate-500">Esta carpeta está vacía.</p>}
          {view === "icons" ? (
            <div className="grid gap-2" style={grid}>
              {data.files.map((f) => (
                <div key={f.name + f.kind + f.url} className="card relative min-w-0 !p-1.5">
                  <button className="block w-full" onClick={() => (selMode ? toggle(f) : setOpen(f))} title={dname(f)}>
                    <span className="flex items-center justify-center overflow-hidden rounded bg-slate-100" style={{ height: px * 0.78 }}>
                      {isImg(f) ? <img src={inl(f)} alt={f.name} loading="lazy" className="h-full w-full object-cover" /> : icon(f, Math.round(px * 0.5))}
                    </span>
                    <span className="mt-1 block w-full text-xs leading-tight [overflow-wrap:anywhere] line-clamp-2">{shown(f)}</span>
                    <span className="block text-[10px] text-slate-400">{KIND[f.kind] || f.kind}{f.older_count ? ` · +${f.older_count} ant.` : ""}</span>
                  </button>
                  {selMode && f.kind !== "datos" && <input type="checkbox" aria-label="Elegir" checked={sel.has(f.name)} onChange={() => toggle(f)} className="absolute left-2 top-2 z-10 h-5 w-5" />}
                  <button className="absolute right-1 top-1 rounded bg-white/80 px-1.5 text-slate-600 shadow hover:bg-white" aria-label="Acciones" onClick={(e) => { e.stopPropagation(); setMenuRect(e.currentTarget.getBoundingClientRect()); setMenu(menu === f.url ? null : f.url); }}>⋯</button>
                  {menu === f.url && <FileMenu rect={menuRect} f={f} trash={!!data?.trash} onRestore={() => { setMenu(null); void run(() => api.post("/drive/files/restore", { client_id: clientOf(f), names: [f.name] }), "Restaurado."); }} onPurge={() => { setMenu(null); if (window.confirm("¿Eliminar para siempre? No se puede deshacer.")) void run(() => api.post("/drive/files/purge", { client_id: clientOf(f), names: [f.name] }), "Eliminado para siempre."); }} onOpen={() => { setMenu(null); setOpen(f); }} onDl={(fmt) => { setMenu(null); void downloadFile(f, fmt); }} onMove={() => { setMenu(null); setMoveFile(f); }} onDel={() => { setMenu(null); delFile(f); }} />}
                </div>
              ))}
            </div>
          ) : (
            <div className="space-y-1">
              {data.files.map((f) => (
                <Fragment key={f.name + f.kind + f.url}>
                  <div className="card relative flex items-center gap-2 !p-1.5">
                    {selMode && f.kind !== "datos" && <input type="checkbox" aria-label="Elegir" checked={sel.has(f.name)} onChange={() => toggle(f)} className="h-5 w-5 flex-none" />}
                    <button className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => (selMode ? toggle(f) : setOpen(f))}>
                      <span className="flex h-10 w-10 flex-none items-center justify-center overflow-hidden rounded bg-slate-100 text-xl">
                        {isImg(f) ? <img src={inl(f)} alt="" loading="lazy" className="h-full w-full object-cover" /> : icon(f, 28)}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-sm">{shown(f)}</span>
                        <span className="block truncate text-[11px] text-slate-500">{KIND[f.kind] || f.kind}{f.at ? ` · ${f.at}` : ""}{f.by ? ` · ${f.by}` : ""}{f.older_count ? ` · +${f.older_count} anterior(es)` : ""}</span>
                      </span>
                    </button>
                    {f.kind === "datos" && (
                      <select aria-label="Descargar datos del cliente en un formato" className="input !w-auto !py-1 text-xs" value="" onChange={(e) => { if (e.target.value) void downloadFile(f, e.target.value); }}>
                        <option value="">⬇ Descargar…</option><option value="txt">TXT</option><option value="docx">Word</option><option value="xlsx">Excel</option>
                      </select>
                    )}
                    <button className="px-2 py-1 text-slate-500 hover:text-slate-900" aria-label="Acciones" onClick={(e) => { e.stopPropagation(); setMenuRect(e.currentTarget.getBoundingClientRect()); setMenu(menu === f.url ? null : f.url); }}>⋯</button>
                    {menu === f.url && <FileMenu rect={menuRect} f={f} trash={!!data?.trash} onRestore={() => { setMenu(null); void run(() => api.post("/drive/files/restore", { client_id: clientOf(f), names: [f.name] }), "Restaurado."); }} onPurge={() => { setMenu(null); if (window.confirm("¿Eliminar para siempre? No se puede deshacer.")) void run(() => api.post("/drive/files/purge", { client_id: clientOf(f), names: [f.name] }), "Eliminado para siempre."); }} onOpen={() => { setMenu(null); setOpen(f); }} onDl={(fmt) => { setMenu(null); void downloadFile(f, fmt); }} onMove={() => { setMenu(null); setMoveFile(f); }} onDel={() => { setMenu(null); delFile(f); }} />}
                  </div>
                  {f.older?.map((o) => (
                    <div key={o.name} className="ml-6 flex items-center justify-between rounded bg-slate-50 px-2 py-1 text-xs">
                      <span className="min-w-0 truncate">↳ anterior · {o.name} {o.at}</span>
                      <button className="text-brand-600 hover:underline" onClick={() => void download(o.url, o.name, o.url)}>Descargar</button>
                    </div>
                  ))}
                </Fragment>
              ))}
            </div>
          )}
          {data.datos && data.datos.length > 0 && (
            <details className="card !p-2 text-sm">
              <summary className="cursor-pointer font-semibold">Datos del cliente</summary>
              <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">{data.datos.map((d) => <Fragment key={d.k}><dt className="text-slate-500">{d.k}</dt><dd className="break-words">{d.v}</dd></Fragment>)}</dl>
            </details>
          )}
        </>
      )}

      {open && <Viewer f={open} list={images} all={data?.files || []} onOpen={setOpen} onClose={() => setOpen(null)} onDownload={(fmt) => downloadFile(open, fmt)} />}
      {moveFile && <MoveFileDialog f={moveFile} fromId={clientOf(moveFile)} onClose={() => setMoveFile(null)} onDone={(to) => { const f = moveFile; setMoveFile(null); void run(() => api.post("/drive/file/move", { client_id: clientOf(f), name: f.name, to_client_id: to }), "Archivo movido."); }} />}
      {moveFolder && <MoveFolderDialog name={moveFolder.name} onClose={() => setMoveFolder(null)} onDone={(y, m) => { const id = moveFolder.key; setMoveFolder(null); void run(() => api.post(`/drive/client/${id}/move`, { year: y, month: m }), "Carpeta movida."); }} />}
    </div>
  );
}

function FileMenu({ rect, f, trash, onRestore, onPurge, onOpen, onDl, onMove, onDel }: { rect: DOMRect | null; f: DFile; trash: boolean; onRestore: () => void; onPurge: () => void; onOpen: () => void; onDl: (fmt?: string) => void; onMove: () => void; onDel: () => void }) {
  const movable = f.kind !== "foto" && f.kind !== "datos" && !trash;
  const row = "block w-full px-3 py-1.5 text-left hover:bg-slate-100";
  return (
    <MenuPortal rect={rect} w={224}>
      <button className={row} onClick={onOpen}>Abrir</button>
      {f.kind === "datos"
        ? <>{[["txt", "TXT"], ["docx", "Word"], ["xlsx", "Excel"]].map(([k, l]) => <button key={k} className={row} onClick={() => onDl(k)}>Descargar como {l}</button>)}</>
        : <button className={row} onClick={() => onDl()}>Descargar</button>}
      {movable && <button className={row} onClick={onMove}>Mover a otra carpeta…</button>}
      {trash && <button className={row} onClick={onRestore}>↩ Restaurar</button>}
      {trash && <button className={`${row} text-red-600`} onClick={onPurge}>Eliminar para siempre</button>}
      {!trash && f.kind !== "datos" && <button className={`${row} text-red-600`} onClick={onDel}>🗑 Enviar a la papelera</button>}
    </MenuPortal>
  );
}

/** Vista previa: imágenes (con ◀ ▶) y PDF se ven directo; Word, Excel, PowerPoint, texto y ZIP se abren como página de lectura. */
function Viewer({ f, list, all, onOpen, onClose, onDownload }: { f: DFile; list: DFile[]; all: DFile[]; onOpen: (f: DFile) => void; onClose: () => void; onDownload: (fmt?: string) => void }) {
  const [dfmt, setDfmt] = useState("txt");
  const narrow = typeof window !== "undefined" && (window.matchMedia("(max-width: 900px)").matches || window.matchMedia("(pointer: coarse)").matches);
  // Un PPTX de gráfica con su PDF al lado: se muestra el PDF (fiel al original)
  const stem = f.name.replace(/\.pptx$/i, "");
  const twin = ext(f.name) === "pptx" ? all.find((x) => isPdf(x) && x.name.replace(/\.pdf$/i, "") === stem) : undefined;
  const idx = list.findIndex((x) => x.url === f.url);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (idx >= 0 && e.key === "ArrowRight" && idx < list.length - 1) onOpen(list[idx + 1]);
      if (idx >= 0 && e.key === "ArrowLeft" && idx > 0) onOpen(list[idx - 1]);
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [idx, list, onClose, onOpen]);
  return (
    <div className="fixed inset-0 z-[85] flex flex-col bg-black/85" onClick={onClose}>
      <div className="flex items-center gap-2 p-2 text-sm text-white" onClick={(e) => e.stopPropagation()}>
        <span className="min-w-0 flex-1 truncate">{f.kind === "datos" || f.kind === "foto" ? f.label : f.name}</span>
        {idx >= 0 && list.length > 1 && <span className="text-xs opacity-70">{idx + 1} / {list.length}</span>}
        {f.kind === "datos" && (
          <select aria-label="Formato de descarga" className="rounded bg-white/15 px-2 py-1 text-white" value={dfmt} onChange={(e) => setDfmt(e.target.value)}>
            <option className="text-black" value="txt">TXT</option><option className="text-black" value="docx">Word</option><option className="text-black" value="xlsx">Excel</option>
          </select>
        )}
        <button className="rounded bg-white/15 px-3 py-1" onClick={() => onDownload(dfmt)}>Descargar</button>
        <button className="rounded bg-white/15 px-3 py-1" onClick={onClose}>✕</button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center p-2" onClick={(e) => e.stopPropagation()}>
        {isImg(f) && <img src={inl(f)} alt={f.name} className="max-h-full max-w-full object-contain" />}
        {twin && (narrow ? <PdfView key={twin.url} url={inl(twin)} name={f.name} fallback={inl(twin)} /> : <iframe src={inl(twin)} title={f.name} className="h-full w-full max-w-4xl rounded bg-white" />)}
        {isPdf(f) && (narrow ? <PdfView key={f.url} url={inl(f)} name={f.name} fallback={inl(f)} /> : <iframe src={inl(f)} title={f.name} className="h-full w-full max-w-4xl rounded bg-white" />)}
        {!isImg(f) && !isPdf(f) && !twin && (officeKind(f)
          ? <OfficeView key={f.url} url={f.url} kind={officeKind(f)!} name={f.name} fallback={previewUrl(f)} />
          : <iframe src={previewUrl(f)} title={f.name} sandbox="" className="h-full w-full max-w-4xl rounded bg-white" />)}
        {idx > 0 && <button className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-white/20 px-3 py-2 text-2xl text-white" onClick={() => onOpen(list[idx - 1])} aria-label="Anterior">‹</button>}
        {idx >= 0 && idx < list.length - 1 && <button className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-white/20 px-3 py-2 text-2xl text-white" onClick={() => onOpen(list[idx + 1])} aria-label="Siguiente">›</button>}
      </div>
    </div>
  );
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-[85] flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" onClick={onClose}>
      <div className="card max-h-[85vh] w-full max-w-md space-y-2 overflow-y-auto rounded-b-none sm:rounded-b-lg" onClick={(e) => e.stopPropagation()}>
        <div className="font-semibold">{title}</div>
        {children}
      </div>
    </div>
  );
}

function MoveFileDialog({ f, fromId, onClose, onDone }: { f: DFile; fromId: string; onClose: () => void; onDone: (to: string) => void }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<ClientRecord[]>([]);
  useEffect(() => {
    const t = window.setTimeout(() => { listClients({ q }).then((r) => setRows(r.filter((c) => c.id !== fromId).slice(0, 40))).catch(() => setRows([])); }, q ? 250 : 0);
    return () => window.clearTimeout(t);
  }, [q, fromId]);
  return (
    <Sheet title={`Mover «${f.name}» a la carpeta de…`} onClose={onClose}>
      <input className="input" autoFocus placeholder="Buscar cliente por SOT o nombre" value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="max-h-64 overflow-y-auto">
        {rows.map((c) => <li key={c.id}><button className="w-full rounded px-2 py-1.5 text-left text-sm hover:bg-slate-100" onClick={() => onDone(c.id)}><b>{c.sot ? `SOT ${c.sot}` : "Sin SOT"}</b> · {c.nombre || "(sin nombre)"}</button></li>)}
        {!rows.length && <li className="px-2 py-1 text-xs text-slate-400">Sin resultados.</li>}
      </ul>
      <div className="flex justify-end"><button className="btn-secondary" onClick={onClose}>Cancelar</button></div>
    </Sheet>
  );
}

function MoveFolderDialog({ name, onClose, onDone }: { name: string; onClose: () => void; onDone: (y: number, m: number) => void }) {
  const now = new Date();
  const [y, setY] = useState(now.getFullYear());
  const [m, setM] = useState(now.getMonth() + 1);
  const months = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
  return (
    <Sheet title={`Mover «${name}» a…`} onClose={onClose}>
      <div className="flex gap-2">
        <select className="input" value={y} onChange={(e) => setY(+e.target.value)}>{Array.from({ length: 8 }, (_, i) => now.getFullYear() - 6 + i).map((v) => <option key={v}>{v}</option>)}</select>
        <select className="input" value={m} onChange={(e) => setM(+e.target.value)}>{months.map((l, i) => <option key={l} value={i + 1}>{l}</option>)}</select>
      </div>
      <p className="text-[11px] text-slate-500">Cambia la fecha del cliente: la carpeta pasa a ese año y mes.</p>
      <div className="flex justify-end gap-2"><button className="btn-secondary" onClick={onClose}>Cancelar</button><button className="btn-primary" onClick={() => onDone(y, m)}>Mover</button></div>
    </Sheet>
  );
}

/** Menú de «⋯» fuera de la tarjeta (en el documento): ninguna tarjeta ni contenedor lo corta, y se abre hacia arriba si abajo no cabe. */
function MenuPortal({ rect, w, children }: { rect: DOMRect | null; w: number; children: React.ReactNode }) {
  if (typeof document === "undefined") return null;
  const vw = window.innerWidth, vh = window.innerHeight;
  const left = Math.max(8, Math.min((rect?.right ?? vw) - w, vw - w - 8));
  const below = rect ? vh - rect.bottom - 8 : vh / 2;
  const up = !!rect && below < 260 && rect.top > below;
  const style: React.CSSProperties = up
    ? { left, bottom: vh - (rect?.top ?? 0) + 4, width: w, maxHeight: Math.max(160, (rect?.top ?? 0) - 12) }
    : { left, top: (rect?.bottom ?? 0) + 4, width: w, maxHeight: Math.max(160, below) };
  return createPortal(
    <div className="pop-solid fixed z-[95] overflow-y-auto rounded border border-slate-200 bg-white py-1 text-sm shadow-lg" style={style} onClick={(e) => e.stopPropagation()}>{children}</div>,
    document.body,
  );
}
