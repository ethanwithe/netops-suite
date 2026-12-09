import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { api, apiErrorMessage } from "../api/client";
import ScanCamera from "../components/ScanCamera";
import ScanEditor from "../components/ScanEditor";
import ScanReview from "../components/ScanReview";
import type { ScanPageItem } from "../components/ScanReview";
import ScanSend from "../components/ScanSend";
import Spinner from "../components/Spinner";
import type { ClientRecord } from "../store/clients";
import { processPage, renderFinal, warmUp } from "../utils/scanImage";
import type { PageParams } from "../utils/scanImage";

interface Prefs { types: string[]; template: string; mode: string; formato: string; tokens: string[]; default_template: string }
interface Saved { files: { filename: string; url: string; bytes: number }[]; pages: number; path?: string }
type Stage = "cam" | "review" | "send";

/**
 * Escáner de documentos (flujo tipo Drive): abre directo la cámara → hojas en miniatura → revisión (mejorar, filtros,
 * recortar, rotar, reemplazar, eliminar) → «Siguiente» (nombre, formato, carpeta del cliente) → «Subir» y se abre la carpeta.
 */
export default function ScanPage() {
  const nav = useNavigate();
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [tipo, setTipo] = useState("");
  const [sot, setSot] = useState(""); const [cliente, setCliente] = useState(""); const [cid, setCid] = useState(""); const [proyecto, setProyecto] = useState("");
  const [pages, setPages] = useState<ScanPageItem[]>([]);
  const loc = useLocation();
  const [stage, setStageRaw] = useState<Stage>("cam");
  const stageRef = useRef<Stage>("cam");
  // Cada paso (cámara → hojas → guardar) es un paso del historial: «Atrás» vuelve un paso, no sale del escáner.
  const go = (next: Stage) => {
    const rank = { cam: 0, review: 1, send: 2 } as const;
    const cur = rank[stageRef.current], to = rank[next];
    if (to > cur) for (let i = cur + 1; i <= to; i++) nav(loc.pathname + loc.search, { state: { scan: i } });
    else if (to < cur) nav(-(cur - to));
    stageRef.current = next; setStageRaw(next);
  };
  const [idx, setIdx] = useState(0);
  const [replaceId, setReplaceId] = useState<number | null>(null);
  const [editing, setEditing] = useState<ScanPageItem | null>(null);
  const [formato, setFormato] = useState("pdf");
  const [tpl, setTpl] = useState("");
  const [carpeta, setCarpeta] = useState("Archivos escaneados");
  const [autoName, setAutoName] = useState("");
  const [fileName, setFileName] = useState(""); const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const seq = useRef(1);
  const mode = prefs && prefs.mode !== "original" ? prefs.mode : "color_doc";
  const pagesRef = useRef<ScanPageItem[]>([]); pagesRef.current = pages;
  useEffect(() => {      // «Atrás» / «Adelante» del teléfono o del navegador
    const r = (loc.state as { scan?: number } | null)?.scan ?? 0;
    const want: Stage = (["cam", "review", "send"] as const)[r] ?? "cam";
    if (want !== stageRef.current && (want === "cam" || pagesRef.current.length)) { stageRef.current = want; setStageRaw(want); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loc.key]);
  const queue = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => { warmUp(); }, []);
  useEffect(() => {
    api.get<Prefs>("/scan/prefs").then((r) => { setPrefs(r.data); setTpl(r.data.template); setFormato(r.data.formato); setTipo(r.data.types[0] || ""); })
      .catch((e) => setErr(apiErrorMessage(e, "No se pudo cargar la configuración.")));
  }, []);
  useEffect(() => () => pagesRef.current.forEach((p) => { URL.revokeObjectURL(p.url); if (p.thumb) URL.revokeObjectURL(p.thumb); }), []);
  useEffect(() => {
    if (!prefs || stage !== "send") return;
    const t = window.setTimeout(() => {
      api.get<{ name: string }>("/scan/preview-name", { params: { tipo, sot, cid, cliente, proyecto, template: tpl } }).then((r) => setAutoName(r.data.name)).catch(() => undefined);
    }, 250);
    return () => window.clearTimeout(t);
  }, [prefs, stage, tipo, sot, cid, cliente, proyecto, tpl]);

  const patch = (id: number, v: Partial<ScanPageItem>) => setPages((p) => p.map((x) => (x.id === id ? { ...x, ...v } : x)));
  /** Detecta la hoja (si hace falta) y arma la vista con el resultado: todo en el dispositivo. */
  const process = async (pg: ScanPageItem, params: PageParams, detect: boolean) => {
    patch(pg.id, { busy: true });
    try {
      const r = await processPage(pg.file, params, detect);
      setPages((all) => all.map((x) => { if (x.id !== pg.id) return x; if (x.thumb) URL.revokeObjectURL(x.thumb); return { ...x, params: r.params, thumb: r.url, how: r.how, mp: r.mp ?? x.mp, busy: false }; }));
    } catch { patch(pg.id, { busy: false }); }
  };
  const run = (id: number, change: Partial<PageParams>, detect: boolean) => {
    queue.current = queue.current.then(() => { const cur = pagesRef.current.find((x) => x.id === id); return cur ? process(cur, { ...cur.params, ...change }, detect) : undefined; });
  };

  const addFiles = (files: File[], replace: number | null = null): number[] => {
    const arr: ScanPageItem[] = files.filter((f) => f.type.startsWith("image/")).map((f) => ({
      id: seq.current++, file: f, url: URL.createObjectURL(f), params: { rot: 0, corners: null, crop: true, modo: mode }, thumb: "", how: "", busy: true,
    }));
    if (!arr.length) return [];
    setPages((p) => {
      if (replace != null) {
        const i = p.findIndex((x) => x.id === replace);
        if (i >= 0) { URL.revokeObjectURL(p[i].url); if (p[i].thumb) URL.revokeObjectURL(p[i].thumb); const a = [...p]; a.splice(i, 1, ...arr); return a; }
      }
      return [...p, ...arr];
    });
    for (const pg of arr) queue.current = queue.current.then(() => process(pg, pg.params, true));
    return arr.map((x) => x.id);
  };
  const remove = (id: number) => setPages((p) => { const x = p.find((q) => q.id === id); if (x) { URL.revokeObjectURL(x.url); if (x.thumb) URL.revokeObjectURL(x.thumb); } return p.filter((q) => q.id !== id); });
  const leave = () => { if (window.history.length > 1) nav(-1); else nav("/archivos"); };

  const onCapture = (f: File) => {
    if (replaceId != null) {
      const i = pagesRef.current.findIndex((x) => x.id === replaceId);
      addFiles([f], replaceId); setReplaceId(null);
      setIdx(Math.max(0, i)); go("review");
    } else addFiles([f]);
  };
  const onPick = (files: File[]) => {
    if (replaceId != null) {
      const i = pagesRef.current.findIndex((x) => x.id === replaceId);
      addFiles(files.slice(0, 1), replaceId); setReplaceId(null);
      if (files.length > 1) addFiles(files.slice(1));
      setIdx(Math.max(0, i)); go("review");
    } else addFiles(files);
  };
  const closeCamera = () => {
    if (pages.length && !window.confirm(`Se descartarán ${pages.length} hoja${pages.length === 1 ? "" : "s"} sin guardar. ¿Salir?`)) return;
    leave();
  };
  const onEdit = (id: number, change: Partial<PageParams>, detect: boolean, all: boolean) => {
    if (all) pagesRef.current.forEach((p) => run(p.id, change, detect)); else run(id, change, detect);
  };
  const dropPage = (id: number) => {
    const i = pages.findIndex((p) => p.id === id);
    remove(id);
    if (pages.length <= 1) { go("cam"); setIdx(0); } else setIdx(Math.min(i, pages.length - 2));
  };
  const discard = () => {
    if (!window.confirm("¿Descartar todas las hojas escaneadas?")) return;
    pages.forEach((p) => { URL.revokeObjectURL(p.url); if (p.thumb) URL.revokeObjectURL(p.thumb); });
    setPages([]); setIdx(0); go("cam");
  };

  const savePrefs = async (over: Partial<Prefs>) => {
    if (!prefs) return;
    const next = { ...prefs, ...over };
    try { const r = await api.put<Prefs>("/scan/prefs", { types: next.types, template: next.template, mode: next.mode, formato: next.formato }); setPrefs({ ...prefs, ...r.data }); setTpl(r.data.template); return r.data; }
    catch (e) { setErr(apiErrorMessage(e, "No se pudo guardar la configuración.")); }
  };

  const upload = async () => {
    setBusy(true); setErr("");
    try {
      await queue.current;                                      // espera a que terminen de procesarse las hojas
      const cur = pagesRef.current;
      const fd = new FormData();
      fd.append("tipo", tipo); fd.append("sot", sot); fd.append("cliente", cliente); fd.append("cid", cid); fd.append("proyecto", proyecto);
      fd.append("formato", formato); fd.append("modo", "original");
      fd.append("carpeta", carpeta.trim() === "Archivos escaneados" ? "" : carpeta.trim());
      fd.append("nombre", touched ? fileName.replace(/\.(pdf|jpe?g)$/i, "").trim() : "");
      // el recorte, el enderezado y el filtro se hacen aquí, en el dispositivo: lo que ves es lo que se guarda
      const finals = await Promise.all(cur.map((p) => renderFinal(p.file, p.params)));
      finals.forEach((f) => fd.append("files", f));
      fd.append("params", JSON.stringify(finals.map(() => ({ rot: 0, corners: null, recortar: false, modo: "original" }))));
      if (prefs && (tpl !== prefs.template || formato !== prefs.formato)) await savePrefs({ template: tpl, formato });
      const r = await api.post<Saved>("/scan/save", fd, { timeout: 180000 });
      cur.forEach((p) => { URL.revokeObjectURL(p.url); if (p.thumb) URL.revokeObjectURL(p.thumb); });
      setPages([]);
      nav(r.data.path ? `/archivos?path=${encodeURIComponent(r.data.path)}` : "/archivos");     // directo a la carpeta donde quedó
    } catch (e) { setErr(apiErrorMessage(e, "No se pudo subir el escaneo.")); } finally { setBusy(false); }
  };

  const thumbs = pages.map((p) => ({ id: p.id, src: p.thumb || p.url }));
  const pick = (c: ClientRecord) => { setSot(c.sot || ""); setCliente(c.nombre || ""); setCid(c.cid || ""); setProyecto(c.proy || ""); };

  return (
    <>
      {stage !== "send" && (        // la cámara queda abierta al revisar: volver a ella es instantáneo
        <ScanCamera active={stage === "cam"} pages={thumbs} replacing={replaceId} onCapture={onCapture} onPick={onPick} onClose={replaceId != null ? () => { setReplaceId(null); go("review"); } : closeCamera}
          onOpen={(id) => { setIdx(Math.max(0, pages.findIndex((p) => p.id === id))); go("review"); }} onDone={() => { if (pages.length) { setIdx(pages.length - 1); go("review"); } }} />
      )}
      {stage === "review" && pages.length > 0 && (
        <ScanReview pages={pages} index={idx} onIndex={setIdx} onBack={() => go("cam")}
          onReplace={(id) => { setReplaceId(id); go("cam"); }} onDelete={dropPage} onAdd={() => go("cam")} onNext={() => go("send")} onDiscard={discard}
          onEdit={onEdit} onManual={(id) => setEditing(pages.find((p) => p.id === id) || null)} />
      )}
      {stage === "send" && !prefs && <div className="fixed inset-0 z-[80] flex items-center justify-center bg-neutral-950 text-sm text-white">{err || <span className="inline-flex items-center gap-2"><Spinner />Cargando…</span>}</div>}
      {stage === "send" && prefs && (
        <ScanSend
          s={{ tipo, types: prefs.types, tokens: prefs.tokens, defaultTpl: prefs.default_template, sot, cid, cliente, proyecto, autoName, fileName, touched, formato, carpeta, tpl, pages: pages.length, busy, err }}
          a={{
            setTipo, back: () => go("review"), upload: () => void upload(), pick,
            addType: (t) => { void savePrefs({ types: [...prefs.types.filter((x) => x.toLowerCase() !== t.toLowerCase()), t] }).then((r) => { if (r) setTipo(t); }); },
            delType: (t) => { if (prefs.types.length > 1) void savePrefs({ types: prefs.types.filter((x) => x !== t) }).then((r) => { if (r && tipo === t) setTipo(r.types[0]); }); },
            setClient: (v) => { if (v.sot !== undefined) setSot(v.sot); if (v.cid !== undefined) setCid(v.cid); if (v.cliente !== undefined) setCliente(v.cliente); if (v.proyecto !== undefined) setProyecto(v.proyecto); },
            setFileName: (v) => { setTouched(true); setFileName(v); }, setFormato, setCarpeta, setTpl,
          }} />
      )}
      {editing && <ScanEditor file={editing.file} initial={editing.params} onClose={() => setEditing(null)} onApply={(pr) => { const pg = editing; setEditing(null); run(pg.id, pr, false); }} />}
    </>
  );
}
