import { Fragment, useCallback, useEffect, useState } from "react";
import { api, apiErrorMessage } from "../api/client";
import Spinner from "../components/Spinner";
import { saveFile } from "../utils/saveFile";

interface Crumb { name: string; path: string }
interface Folder { name: string; key: string; path: string; count: number; unit: string; last: string }
interface DFile { name: string; label: string; kind: string; url: string; at: string; by: string; older?: { name: string; label: string; url: string; at: string }[]; older_count?: number }
interface Listing { crumbs: Crumb[]; folders: Folder[]; files: DFile[]; level: string; client_id?: string; datos?: { k: string; v: string }[]; total_clients?: number }

const KIND: Record<string, string> = { escaneo: "Escaneo", foto: "Foto", datos: "Datos", carpeta: "Carpeta ZIP", grafica: "Gráfica", checklist: "CheckList", fotografico: "Reporte fotográfico" };

/** Archivos: carpetas por año > mes > cliente (superadmin/admin: año > usuario > mes > cliente), como un drive. */
export default function DrivePage() {
  const [path, setPath] = useState("");
  const [q, setQ] = useState("");
  const [qs, setQs] = useState("");
  const [versions, setVersions] = useState(false);
  const [data, setData] = useState<Listing | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");

  useEffect(() => { const t = window.setTimeout(() => setQs(q), 300); return () => window.clearTimeout(t); }, [q]);
  const load = useCallback(async () => {
    try { setData((await api.get<Listing>("/drive/list", { params: { path, q: qs, versions } })).data); setErr(""); }
    catch (e) { setErr(apiErrorMessage(e, "No se pudo abrir la carpeta.")); setData(null); }
  }, [path, qs, versions]);
  useEffect(() => { void load(); }, [load]);

  const download = async (url: string, name: string, key: string) => {
    setBusy(key);
    try { await saveFile(url, name); } catch (e) { setErr(apiErrorMessage(e, "No se pudo descargar.")); } finally { setBusy(""); }
  };
  const zipUrl = (p: string) => `/api/drive/zip?path=${encodeURIComponent(p)}`;
  const last = data?.crumbs[data.crumbs.length - 1];

  return (
    <div className="space-y-3">
      <h2 className="page-title">Archivos</h2>
      <div className="flex flex-wrap items-center gap-2">
        <input className="input max-w-sm" placeholder="Buscar por SOT, CID, cliente o archivo…" value={q} onChange={(e) => setQ(e.target.value)} />
        {data?.level === "files" && <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={versions} onChange={(e) => setVersions(e.target.checked)} />Ver versiones anteriores</label>}
        {data && last && data.level !== "files" && (data.folders.length > 0) && (
          <button className="btn-secondary text-xs" disabled={busy === "cur"} onClick={() => void download(zipUrl(path), `${last.name}.zip`, "cur")}>
            {busy === "cur" ? <span className="inline-flex items-center gap-1"><Spinner />Armando ZIP…</span> : `Descargar esta carpeta (${last.name})`}
          </button>
        )}
      </div>
      {qs && <p className="text-xs text-slate-500">Resultados de «{qs}»{data?.total_clients != null ? ` · ${data.total_clients} cliente(s)` : ""}. Borra la búsqueda para ver todo.</p>}

      <nav className="flex flex-wrap items-center gap-1 text-sm">
        {data?.crumbs.map((c, i) => (
          <span key={c.path || "root"} className="flex items-center gap-1">
            {i > 0 && <span className="text-slate-400">/</span>}
            <button className={i === data.crumbs.length - 1 ? "font-semibold" : "text-brand-600 hover:underline"} onClick={() => setPath(c.path)}>{c.name}</button>
          </span>
        ))}
      </nav>

      {err && <div className="card text-sm text-red-600">{err} <button className="underline" onClick={() => setPath("")}>Volver al inicio</button></div>}
      {!data && !err && <div className="card text-sm"><span className="inline-flex items-center gap-2"><Spinner />Cargando…</span></div>}

      {data && data.level !== "files" && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {data.folders.map((f) => (
            <div key={f.path} className="card flex items-center gap-2 !py-2">
              <button className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => setPath(f.path)}>
                <span className="text-xl">📁</span>
                <span className="min-w-0"><span className="block truncate font-medium">{f.name}</span><span className="block text-[11px] text-slate-500">{f.count} {f.unit}</span></span>
              </button>
              <button className="btn-secondary !px-2 text-xs" title="Descargar carpeta completa (ZIP)" disabled={busy === f.path} onClick={() => void download(zipUrl(f.path), `${f.name}.zip`, f.path)}>
                {busy === f.path ? <Spinner /> : "ZIP"}
              </button>
            </div>
          ))}
          {!data.folders.length && <p className="text-sm text-slate-500">{qs ? "Nada coincide con la búsqueda." : "Aún no hay archivos. Se crean solos al generar reportes o escanear documentos."}</p>}
        </div>
      )}

      {data?.level === "files" && (
        <>
          <div className="card !p-0 overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-slate-500"><th className="p-2">Archivo</th><th>Tipo</th><th>Fecha</th><th>Por</th><th /></tr></thead>
              <tbody>
                {data.files.map((f) => (
                  <Fragment key={f.name + f.kind}>
                    <tr className="border-t border-slate-100 dark:border-slate-800">
                      <td className="p-2"><span className="break-all">{f.kind === "datos" ? f.label : f.name}</span>{f.older_count ? <span className="ml-2 text-[11px] text-slate-400">+{f.older_count} anterior(es)</span> : null}</td>
                      <td>{KIND[f.kind] || f.kind}</td><td>{f.at}</td><td>{f.by}</td>
                      <td className="pr-2 text-right"><button className="text-brand-600 hover:underline" disabled={busy === f.url} onClick={() => void download(f.url, f.kind === "datos" ? `Datos del cliente.${f.url.match(/fmt=(\w+)/)?.[1] || "txt"}` : f.name, f.url)}>{busy === f.url ? "…" : "Descargar"}</button></td>
                    </tr>
                    {f.older?.map((o) => (
                      <tr key={o.name} className="bg-slate-50 text-xs dark:bg-slate-800/40">
                        <td className="py-1 pl-6" colSpan={3}>↳ anterior: {o.name}</td><td>{o.at}</td>
                        <td className="pr-2 text-right"><button className="text-brand-600 hover:underline" onClick={() => void download(o.url, o.name, o.url)}>Descargar</button></td>
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          {data.datos && data.datos.length > 0 && (
            <div className="card text-sm">
              <div className="mb-1 font-semibold">Datos del cliente</div>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">{data.datos.map((d) => <Fragment key={d.k}><dt className="text-slate-500">{d.k}</dt><dd>{d.v}</dd></Fragment>)}</dl>
            </div>
          )}
        </>
      )}
    </div>
  );
}
