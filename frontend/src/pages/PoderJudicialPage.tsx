import { useEffect, useMemo, useRef, useState } from "react";
import NameTemplateButton from "../components/NameTemplateButton";
import { useNavigate } from "react-router-dom";
import { api, apiErrorMessage } from "../api/client";
import ImageAnnotator from "../components/ImageAnnotator";
import ImportPdfButton from "../components/ImportPdfButton";
import type { ImportedProject } from "../components/ImportPdfButton";
import { takePjForm } from "../store/pjForm";
import { importReport, isCustom } from "../store/photoReportStore";
import type { FotoTipo } from "../store/photoReportStore";
import ImageUpload from "../components/ImageUpload";
import LogoPicker from "../components/LogoPicker";
import Spinner from "../components/Spinner";
import { NO_LOGO, logoPayload } from "../logo";
import type { LogoSel } from "../logo";
import { usePersistentState } from "../store/persistentState";
import { useWorkspace } from "../store/workspaces";
import ClientPicker from "../components/ClientPicker";
import { syncClient, toISODate } from "../store/clients";
import WorkspaceBar from "../components/WorkspaceBar";

interface Img { path: string; url: string }
/** kind "title" = subtítulo suelto entre celdas (el texto va en caption). */
interface Cell { id: string; caption: string; images: Img[]; kind?: "cell" | "title" }
interface Section { id: string; title: string; cells: Cell[] }
interface Change { version: string; fecha: string; modificacion: string }

interface Form {
  lineas: string;          // texto de la portada, una línea por renglón
  subtitulo: string;
  version: string;
  periodo: string;
  cambios: Change[];
  sede: string;
  sot: string;
  direccion: string;
  coordenadas: string;
  fotoUbicacion: Img | null;
  sections: Section[];
  intro: string;
  conclusiones: string[];
}

type Result = { url: string; filename: string; pages: number; warnings: string[] };

const uid = () => Math.random().toString(36).slice(2, 10);
const newCell = (): Cell => ({ id: uid(), caption: "", images: [] });
const newTitle = (): Cell => ({ id: uid(), caption: "", images: [], kind: "title" });
const newSection = (title = ""): Section => ({ id: uid(), title, cells: [newCell(), newCell()] });

const INITIAL: Form = {
  lineas: "Informe de diseño\nLAN Gestionada SOLAMED\nPoder Judicial",
  subtitulo: "Implementación de Servicios Empresas\nDirección Mercado Corporativo\nGerencia de Implementación de Servicios Empresas",
  version: "1.0",
  periodo: "",
  cambios: [{ version: "1.0", fecha: "", modificacion: "-" }],
  sede: "",
  sot: "",
  direccion: "",
  coordenadas: "",
  fotoUbicacion: null,
  sections: [
    newSection("Equipos y Materiales Instalados en la Sede"),
    newSection("Instalación y Diseño en la Sede"),
    newSection("Etiquetado las Conexiones de Patchcord de FO en la Sede"),
  ],
  intro: "",
  conclusiones: [""],
};

/** `winId`: ventana duplicada de Poder Judicial (guarda lo suyo aparte). Sin `winId` es la ventana original. */
export default function PoderJudicialPage({ winId, nombre, logoScope = "pj", onConfigure }: { winId?: string; nombre?: string; logoScope?: string; onConfigure?: () => void } = {}) {
  const sfx = winId ? `.${winId}` : "";
  const [f, setF] = usePersistentState<Form>(`poderjudicial.form${sfx}`, INITIAL);
  const [logo, setLogo] = usePersistentState<LogoSel>(`poderjudicial.logo${sfx}`, NO_LOGO);

  const mem = { persist: false };
  const [generating, setGenerating] = usePersistentState(`poderjudicial.generating${sfx}`, false, mem);
  const [result, setResult] = usePersistentState<Result | null>(`poderjudicial.result${sfx}`, null, mem);
  const [error, setError] = usePersistentState<string | null>(`poderjudicial.error${sfx}`, null, mem);

  const navigate = useNavigate();

  // Todo lo del informe (textos, fotos, secciones) se guarda solo por SOT y se puede traer de vuelta.
  const wsState = useMemo(() => ({ ...f, logo }), [f, logo]);
  const ws = useWorkspace({
    key: winId ? `pj:${winId}` : "pj", label: nombre ? `Poder Judicial · ${nombre}` : "Poder Judicial", sot: f.sot, nombre: f.sede,
    state: wsState,
    clear: () => { setF({ ...INITIAL }); setResult(null); setError(null); },
    setClient: (c) => setF((p) => ({ ...p, sot: c.sot, sede: c.nombre || p.sede })),
    clientData: { sot: f.sot, nombre: f.sede },
    apply: (saved) => {
      const { logo: lg, ...rest } = (saved ?? {}) as Record<string, unknown>;
      if (lg && typeof lg === "object") setLogo(lg as LogoSel);
      setF({ ...INITIAL, ...rest });
    },
  });

  // Edición de fotos (líneas, flechas, texto, recorte, mejora...), igual que en el resto de reportes.
  type EditTarget = { kind: "ubic" } | { kind: "cell"; sid: string; cid: string; idx: number };
  const [editing, setEditing] = useState<{ target: EditTarget; url: string } | null>(null);

  function savedEdit(path: string, url: string) {
    if (!editing) return;
    const t = editing.target;
    if (t.kind === "ubic") set("fotoUbicacion", { path, url });
    else patchCell(t.sid, t.cid, (x) => ({ ...x, images: x.images.map((im, i) => (i === t.idx ? { path, url } : im)) }));
  }

  // Si venimos de abrir un PDF de este tipo, se carga su contenido.
  useEffect(() => {
    const saved = takePjForm();
    if (saved && typeof saved === "object") {
      setF({ ...INITIAL, ...(saved as Partial<Form>) });
      setResult(null);
      setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function openPdf(p: ImportedProject) {
    if (p.kind === "pj") {
      setF({ ...INITIAL, ...(p.state as Partial<Form>) });
      setResult(null);
      setError(null);
    } else {
      importReport(((p.tipo as FotoTipo) ?? "fibra"), p.state);
      const route: Record<string, string> = { gpon_ont: "gpon-ont", gpon_modulo: "gpon-modulo" };
      navigate(isCustom(p.tipo ?? "fibra") ? `/fotografico/v/${p.tipo}` : `/fotografico/${route[p.tipo ?? ""] ?? "fibra"}`);
    }
  }

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((p) => ({ ...p, [k]: v }));
  const patchSection = (id: string, fn: (s: Section) => Section) =>
    setF((p) => ({ ...p, sections: p.sections.map((s) => (s.id === id ? fn(s) : s)) }));
  const patchCell = (sid: string, cid: string, fn: (c: Cell) => Cell) =>
    patchSection(sid, (s) => ({ ...s, cells: s.cells.map((c) => (c.id === cid ? fn(c) : c)) }));

  // Reordenar celdas y subtítulos de una sección: arrastrando (☰) o con las flechas
  const drag = useRef<{ sid: string; cid: string } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const moveCell = (sid: string, cid: string, to: number) =>
    patchSection(sid, (s) => {
      const from = s.cells.findIndex((c) => c.id === cid);
      if (from < 0 || to < 0 || to >= s.cells.length || from === to) return s;
      const cells = [...s.cells];
      const [it] = cells.splice(from, 1);
      cells.splice(to, 0, it);
      return { ...s, cells };
    });
  const dropOn = (sid: string, targetId: string) => {
    const d = drag.current;
    drag.current = null;
    setOver(null);
    if (!d || d.sid !== sid || d.cid === targetId) return;
    const s = f.sections.find((x) => x.id === sid);
    const idx = s?.cells.findIndex((c) => c.id === targetId) ?? -1;
    if (idx >= 0) moveCell(sid, d.cid, idx);
  };

  /** Cliente guardado: se parte de una hoja limpia con su SOT y sede (si ya tenía trabajo guardado, se trae solo). */
  async function pickClient(c: { sot: string; nombre: string }) {
    if (!(await ws.confirmReplace())) return;
    ws.open(c.sot);
    setF({ ...INITIAL, sot: c.sot, sede: c.nombre });
    setResult(null);
    setError(null);
  }

  async function generate() {
    if (generating) return;
    setGenerating(true);
    setResult(null);
    setError(null);
    const lines = (t: string) => t.split("\n");
    try {
      const { data } = await api.post("/photos/pdf-pj", {
        portada_lineas: lines(f.lineas),
        subtitulo_lineas: lines(f.subtitulo),
        version: f.version,
        periodo: f.periodo,
        cambios: f.cambios,
        sede: f.sede,
        sot: f.sot,
        ubicacion_titulo: `Ubicación del Data Center de la Sede ${f.sede}`.trim(),
        direccion: f.direccion,
        coordenadas: f.coordenadas,
        foto_ubicacion: f.fotoUbicacion?.path ?? null,
        project: { kind: "pj", state: f },
        sections: f.sections.map((s) => ({
          title: s.title,
          cells: s.cells.map((c) => ({ kind: c.kind === "title" ? "title" : "cell", caption: c.caption, images: c.images.map((i) => i.path) })),
        })),
        conclusiones_intro: f.intro,
        conclusiones: f.conclusiones.filter((c) => c.trim()),
        ...logoPayload(logo, "logo"),
      });
      setResult({
        url: data.url,
        filename: data.filename,
        pages: data.pages ?? 0,
        warnings: Array.isArray(data.warnings) ? data.warnings : [],
      });
      // Queda en la carpeta del cliente (Archivos), igual que el reporte fotográfico
      if (f.sot.trim()) {
        void syncClient({ sot: f.sot, nombre: f.sede, reporte: { tipo: "fotografico", nombre: nombre ?? "RF Poder Judicial", filename: data.filename, url: data.url } }).catch(() => {});
      }
    } catch (e) {
      setError(apiErrorMessage(e, "No se pudo generar el PDF."));
    } finally {
      setGenerating(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="page-title">Reporte Fotográfico — {nombre ?? "RF Poder Judicial"}</h2>
        {onConfigure && <button type="button" className="btn-secondary mt-1 text-xs" onClick={onConfigure}>Configurar esta ventana (nombre y logos)</button>}
        <p className="text-slate-500 text-sm">Informe de diseño LAN Gestionada SOLAMED. Lo que escribas se conserva al cambiar de página.</p>
      </div>

      <WorkspaceBar ws={ws} />
      <div className="flex flex-wrap items-center gap-2">
        <ClientPicker onPick={(c) => void pickClient(c)} />
        <span className="text-xs text-slate-500">Elige un cliente guardado para traer su SOT, su sede y lo que ya tenía avanzado.</span>
      </div>

      <div className="card">
        <ImportPdfButton onLoaded={openPdf} />
      </div>

      <div className="card space-y-3">
        <h3 className="text-sm font-semibold text-slate-700">Portada</h3>
        <LogoPicker posicion="izq" ambito={logoScope} label="Logo de la portada" value={logo} onChange={setLogo} />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="label">Título (una línea por renglón; renglón vacío = espacio)</label>
            <textarea className="input" rows={4} value={f.lineas} onChange={(e) => set("lineas", e.target.value)} />
          </div>
          <div>
            <label className="label">Dirección / gerencia</label>
            <textarea className="input" rows={4} value={f.subtitulo} onChange={(e) => set("subtitulo", e.target.value)} />
          </div>
          <div><label className="label">Versión</label><input className="input" value={f.version} onChange={(e) => set("version", e.target.value)} /></div>
          <div><label className="label">Periodo (ej. AGOSTO 2026)</label><input className="input" value={f.periodo} onChange={(e) => set("periodo", e.target.value)} /></div>
        </div>
      </div>

      <div className="card space-y-3">
        <h3 className="text-sm font-semibold text-slate-700">Control de cambios y sede</h3>
        {f.cambios.map((c, i) => (
          <div key={i} className="grid grid-cols-2 sm:grid-cols-[1fr_1fr_2fr_auto] gap-2">
            {(["version", "fecha", "modificacion"] as const).map((k) => (
              <input key={k} className="input" placeholder={k} value={c[k]}
                onChange={(e) => set("cambios", f.cambios.map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x)))} />
            ))}
            <button className="btn-secondary" onClick={() => set("cambios", f.cambios.filter((_, j) => j !== i))}>Quitar</button>
          </div>
        ))}
        <button className="btn-secondary text-xs" onClick={() => set("cambios", [...f.cambios, { version: "", fecha: "", modificacion: "" }])}>+ Agregar cambio</button>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div><label className="label">Nombre de sede</label><input className="input" value={f.sede} onChange={(e) => set("sede", e.target.value)} /></div>
          <div><label className="label">SOT (para el nombre del archivo)</label><input className="input" value={f.sot} onChange={(e) => set("sot", e.target.value)} /></div>
          <div><label className="label">Dirección</label><input className="input" value={f.direccion} onChange={(e) => set("direccion", e.target.value)} /></div>
          <div><label className="label">Coordenadas</label><input className="input" value={f.coordenadas} onChange={(e) => set("coordenadas", e.target.value)} /></div>
        </div>
        <div className="flex items-center gap-3">
          <span className="label mb-0">Foto de ubicación</span>
          <ImageUpload compact cliente={f.sede} initialUrl={f.fotoUbicacion?.url}
            onUploaded={(path, url) => set("fotoUbicacion", { path, url })} />
          {f.fotoUbicacion?.path && (
            <button type="button" className="btn-secondary text-xs"
              onClick={() => setEditing({ target: { kind: "ubic" }, url: f.fotoUbicacion!.url })}>Editar foto</button>
          )}
        </div>
      </div>

      {f.sections.map((s) => (
        <div key={s.id} className="card space-y-3">
          <div className="flex gap-2">
            <input className="input flex-1 font-semibold" placeholder="Título de la sección" value={s.title}
              onChange={(e) => patchSection(s.id, (x) => ({ ...x, title: e.target.value }))} />
            <button className="btn-secondary" onClick={() => set("sections", f.sections.filter((x) => x.id !== s.id))}>Quitar sección</button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {s.cells.map((c, ci) => {
              const handle = (
                <span className="flex flex-none items-center gap-1 text-slate-400">
                  <span draggable title="Arrastra para mover" aria-label="Arrastrar" className="cursor-grab select-none px-1 text-base leading-none"
                    onDragStart={(e) => { drag.current = { sid: s.id, cid: c.id }; e.dataTransfer.effectAllowed = "move"; try { e.dataTransfer.setData("text/plain", c.id); } catch { /* ok */ } }}
                    onDragEnd={() => { drag.current = null; setOver(null); }}>⠿</span>
                  <button type="button" className="px-1 hover:text-slate-800 disabled:opacity-30" disabled={ci === 0} aria-label="Subir" title="Subir" onClick={() => moveCell(s.id, c.id, ci - 1)}>▲</button>
                  <button type="button" className="px-1 hover:text-slate-800 disabled:opacity-30" disabled={ci === s.cells.length - 1} aria-label="Bajar" title="Bajar" onClick={() => moveCell(s.id, c.id, ci + 1)}>▼</button>
                </span>
              );
              const dnd = {
                onDragOver: (e: React.DragEvent) => { if (drag.current?.sid === s.id) { e.preventDefault(); setOver(c.id); } },
                onDrop: (e: React.DragEvent) => { e.preventDefault(); dropOn(s.id, c.id); },
              };
              const ring = over === c.id ? "ring-2 ring-brand-500" : "";
              if (c.kind === "title") {
                return (
                  <div key={c.id} {...dnd} className={`sm:col-span-2 flex items-center gap-2 rounded-lg border border-dashed border-brand-300 bg-brand-50/40 p-2 ${ring}`}>
                    {handle}
                    <input className="input flex-1 text-center font-semibold" placeholder="Título (se mueve donde lo arrastres)" value={c.caption}
                      onChange={(e) => patchCell(s.id, c.id, (x) => ({ ...x, caption: e.target.value }))} />
                    <button className="text-xs text-red-600" onClick={() => patchSection(s.id, (x) => ({ ...x, cells: x.cells.filter((y) => y.id !== c.id) }))}>Quitar título</button>
                  </div>
                );
              }
              return (
              <div key={c.id} {...dnd} className={`rounded-lg border border-slate-200 p-3 space-y-2 ${ring}`}>
                <div className="flex items-center justify-between">{handle}<span className="text-[11px] text-slate-400">Celda {s.cells.slice(0, ci + 1).filter((y) => y.kind !== "title").length}</span></div>
                <textarea className="input" rows={2} placeholder="Texto sobre la foto" value={c.caption}
                  onChange={(e) => patchCell(s.id, c.id, (x) => ({ ...x, caption: e.target.value }))} />
                <div className="flex flex-wrap gap-2">
                  {c.images.map((im, k) => (
                    <div key={im.path} className="relative">
                      <img loading="lazy" decoding="async" src={im.url} alt="" className="h-16 rounded border" />
                      <button type="button" title="Editar foto" aria-label="Editar foto"
                        className="absolute -left-1 -top-1 rounded-full bg-brand-600 px-1 text-[10px] text-white"
                        onClick={() => setEditing({ target: { kind: "cell", sid: s.id, cid: c.id, idx: k }, url: im.url })}>Editar</button>
                      <button className="absolute -right-1 -top-1 rounded-full bg-red-600 px-1 text-[10px] text-white"
                        onClick={() => patchCell(s.id, c.id, (x) => ({ ...x, images: x.images.filter((_, j) => j !== k) }))}>Quitar</button>
                    </div>
                  ))}
                </div>
                <div className="flex items-center justify-between">
                  <ImageUpload compact cliente={f.sede} label="Agregar foto..." onUploaded={(path, url) =>
                    patchCell(s.id, c.id, (x) => ({ ...x, images: [...x.images, { path, url }] }))} />
                  <button className="text-xs text-red-600"
                    onClick={() => patchSection(s.id, (x) => ({ ...x, cells: x.cells.filter((y) => y.id !== c.id) }))}>Quitar celda</button>
                </div>
              </div>
              );
            })}
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="btn-secondary text-xs" onClick={() => patchSection(s.id, (x) => ({ ...x, cells: [...x.cells, newCell()] }))}>+ Agregar celda</button>
            <button className="btn-secondary text-xs" onClick={() => patchSection(s.id, (x) => ({ ...x, cells: [...x.cells, newTitle()] }))}>+ Agregar título</button>
          </div>
        </div>
      ))}
      <button className="btn-secondary" onClick={() => set("sections", [...f.sections, newSection()])}>+ Agregar sección</button>

      <div className="card space-y-3">
        <h3 className="text-sm font-semibold text-slate-700">Conclusiones</h3>
        <textarea className="input" rows={2} placeholder="Texto introductorio" value={f.intro} onChange={(e) => set("intro", e.target.value)} />
        {f.conclusiones.map((c, i) => (
          <div key={i} className="flex gap-2">
            <textarea className="input flex-1" rows={2} value={c}
              onChange={(e) => set("conclusiones", f.conclusiones.map((x, j) => (j === i ? e.target.value : x)))} />
            <button className="btn-secondary" onClick={() => set("conclusiones", f.conclusiones.filter((_, j) => j !== i))}>Quitar</button>
          </div>
        ))}
        <button className="btn-secondary text-xs" onClick={() => set("conclusiones", [...f.conclusiones, ""])}>+ Agregar conclusión</button>
      </div>

      <button className="btn-primary" disabled={generating} aria-busy={generating} onClick={generate}>
        {generating ? <><Spinner /> Generando PDF...</> : "Generar PDF"}
      </button>
      <NameTemplateButton kind="pj" className="ml-2" />

      {error && <div role="alert" className="card border-red-200 bg-red-50 text-sm text-red-700">{error}</div>}
      {result && (
        <div className="card bg-green-50 border-green-200 space-y-2">
          <p className="text-sm text-green-700">PDF generado ({result.pages} páginas): {result.filename}</p>
          {result.warnings.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-5 text-xs text-amber-700">
              {result.warnings.map((w, i) => <li key={i}>{w}</li>)}
            </ul>
          )}
          <a className="btn-primary" href={result.url} target="_blank" rel="noreferrer">Descargar PDF</a>
        </div>
      )}

      {editing && (
        <ImageAnnotator
          imageUrl={editing.url}
          onClose={() => setEditing(null)}
          onSaved={savedEdit}
        />
      )}
    </div>
  );
}
