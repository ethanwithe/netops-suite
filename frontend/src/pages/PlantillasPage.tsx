import { saveFile } from "../utils/saveFile";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../store/auth";
import { api, apiErrorMessage } from "../api/client";
import ClientPicker from "../components/ClientPicker";
import WorkspaceBar from "../components/WorkspaceBar";
import { usePersistentState } from "../store/persistentState";
import { attachFile, listClients, syncClient } from "../store/clients";
import { useWorkspace } from "../store/workspaces";
import type { Fragment, Service, Vendor } from "../types";

type Tab = "generar" | "crud";
const MEM = { persist: false } as const;

interface Opcion { d: string; vs?: string[]; v?: string }
const valores = (o: Opcion) => o.vs ?? (o.v ? [o.v] : []);
interface Catalog { marcas: (Vendor & { custom?: boolean })[]; modelos: Record<string, string[]>; opciones?: Record<string, Opcion[]>; servicios?: Record<string, string[]> }
const splitModels = (s: string) => (s || "").split(",").map((x) => x.trim()).filter(Boolean);

export default function PlantillasPage() {
  const [tab, setTab] = usePersistentState<Tab>("plantillas.tab2", "generar");
  const [cat, setCat] = useState<Catalog>({ marcas: [], modelos: {} });
  const [services, setServices] = useState<Service[]>([]);

  useEffect(() => {
    api.get("/templates/catalog").then((r) => setCat(r.data)).catch(() => api.get("/vendors").then((r) => setCat({ marcas: r.data, modelos: {} })));
    api.get("/services").then((r) => setServices(r.data));
  }, []);

  return (
    <div className="space-y-3">
      <div>
        <h2 className="page-title">Plantillas</h2>
        <p className="text-slate-500 text-sm">Genera la configuración de un cliente a partir de tus fragmentos; las {"{VARIABLES}"} se piden solas.</p>
      </div>

      <div className="flex gap-2">
        <button className={tab === "generar" ? "btn-primary" : "btn-secondary"} onClick={() => setTab("generar")}>Generar plantilla</button>
        <button className={tab === "crud" ? "btn-primary" : "btn-secondary"} onClick={() => setTab("crud")}>Fragmentos (editar)</button>
      </div>

      {tab === "generar" ? (
        <GenerarPlantilla cat={cat} setCat={setCat} services={services} />
      ) : (
        <FragmentsCrud cat={cat} setCat={setCat} services={services} setServices={setServices} />
      )}
    </div>
  );
}

/** Ventana pequeña para pedir un texto o confirmar: Enter acepta; Esc o clic afuera cancelan. */
function SmallDialog({ dlg, onClose }: { dlg: { text: string; def: string; input: boolean; done: (v: string | null) => void }; onClose: () => void }) {
  const [v, setV] = useState(dlg.def);
  const fin = (r: string | null) => { onClose(); dlg.done(r); };
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") fin(null); };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 p-4 pt-[20vh]" onMouseDown={(e) => { if (e.target === e.currentTarget) fin(null); }}>
      <div className="pop-solid w-full max-w-xs space-y-3 rounded-xl border p-4 shadow-xl">
        <p className="text-sm text-slate-700">{dlg.text}</p>
        {dlg.input && <input autoFocus className="input" value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") fin(v); }} />}
        <div className="flex justify-end gap-2">
          <button className="btn-secondary text-xs" onClick={() => fin(null)}>Cancelar</button>
          <button className="btn-primary text-xs" onClick={() => fin(dlg.input ? v : "")}>{dlg.input ? "Aceptar" : "Sí"}</button>
        </div>
      </div>
    </div>
  );
}

// ==================================================================
function FragmentsCrud({ cat, setCat, services, setServices }:
  { cat: Catalog; setCat: (c: Catalog) => void; services: Service[]; setServices: (f: (p: Service[]) => Service[]) => void }) {
  const [marca, setMarca] = usePersistentState("plantillas.marca2", "");
  const [fragments, setFragments] = useState<Fragment[]>([]);
  const EMPTY = { selectedId: "", nombre: "", modelos: [] as string[], orden: 0, texto: "", servSel: [] as string[] };
  const [draft, setDraft] = usePersistentState("plantillas.draft2", EMPTY, MEM);
  const { nombre, modelos, texto, servSel } = draft;
  const [openModels, setOpenModels] = useState(false);
  const [msg, setMsg] = useState("");

  // La marca elegida es la del fragmento; si no hay ninguna elegida (o ya no existe) se usa la primera.
  useEffect(() => {
    if (cat.marcas.length && !cat.marcas.some((m) => m.key === marca)) setMarca(cat.marcas[0].key);
  }, [cat.marcas]);
  useEffect(() => { if (marca) reload(); }, [marca]);

  const marcaObj = cat.marcas.find((m) => m.key === marca);
  const modelosMarca = cat.modelos[marca] ?? [];
  const serviciosMarca = (cat.servicios?.[marca] ?? []).map((c) => services.find((s) => s.clave === c)).filter(Boolean) as Service[];
  const otrosServicios = services.filter((s) => !(cat.servicios?.[marca] ?? []).includes(s.clave));
  const selected = fragments.find((f) => f.id === draft.selectedId) ?? null;

  function reload() {
    api.get("/templates/fragments", { params: { marca } }).then((r) => setFragments(r.data));
  }
  function selectFrag(f: Fragment) {
    setDraft({ selectedId: f.id, nombre: f.nombre, modelos: splitModels(f.modelos_compatibles), orden: f.orden, texto: f.texto, servSel: f.servicios });
  }
  const newFrag = () => setDraft(EMPTY);
  const toggleServicio = (clave: string) =>
    setDraft((d) => ({ ...d, servSel: d.servSel.includes(clave) ? d.servSel.filter((s) => s !== clave) : [...d.servSel, clave] }));
  const toggleModelo = (m: string) =>
    setDraft((d) => ({ ...d, modelos: d.modelos.includes(m) ? d.modelos.filter((x) => x !== m) : [...d.modelos, m] }));

  // Ventana pequeña (en vez de la alerta del navegador): se cierra con clic afuera o Esc
  const [dlg, setDlg] = useState<{ text: string; def: string; input: boolean; done: (v: string | null) => void } | null>(null);
  const ask = (text: string, def = "") => new Promise<string | null>((res) => setDlg({ text, def, input: true, done: (v) => res(v === null ? null : v.trim()) }));
  const yes = (text: string) => new Promise<boolean>((res) => setDlg({ text, def: "", input: false, done: (v) => res(v !== null) }));
  const { me } = useAuth();
  const isAdm = ["admin", "superadmin", "owner"].includes((me as { role?: string } | null)?.role ?? "");
  const modelsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!openModels) return;
    const h = (e: MouseEvent) => { if (modelsRef.current && !modelsRef.current.contains(e.target as Node)) setOpenModels(false); };
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpenModels(false); };
    document.addEventListener("mousedown", h); document.addEventListener("keydown", k);
    return () => { document.removeEventListener("mousedown", h); document.removeEventListener("keydown", k); };
  }, [openModels]);
  async function compartir(f: Fragment, todos: boolean) {
    const r = await guard(() => api.put(`/templates/fragments/${f.id}/compartir`, { todos }));
    if (r) { reload(); setMsg(todos ? "Ahora lo ven todos." : "Ahora es solo tuyo."); window.setTimeout(() => setMsg(""), 2500); }
  }
  async function guard<T>(fn: () => Promise<T>) {
    try { return await fn(); } catch (e) { alert(apiErrorMessage(e, "No se pudo completar.")); }
  }

  // ---- marcas
  async function addMarca() {
    const label = await ask("Nombre de la nueva marca:");
    if (!label) return;
    const r = await guard(() => api.put("/templates/catalog/marca", { label }));
    if (r) { setCat(r.data); const nueva = r.data.marcas.find((m: Vendor) => m.label === label); if (nueva) { setMarca(nueva.key); newFrag(); } }
  }
  async function renameMarca() {
    const label = await ask("Nuevo nombre de la marca:", marcaObj?.label);
    if (!label) return;
    const r = await guard(() => api.put("/templates/catalog/marca", { key: marca, label }));
    if (r) setCat(r.data);
  }
  async function delMarca() {
    if (!(await yes(`¿Eliminar la marca '${marcaObj?.label}'? (Si tiene plantillas configuradas no se podrá).`))) return;
    const r = await guard(() => api.delete(`/templates/catalog/marca/${marca}`));
    if (r) { setCat(r.data); setMarca(""); newFrag(); }
  }

  // ---- modelos
  async function saveModelos(list: string[], renombres: Record<string, string> = {}) {
    const r = await guard(() => api.put("/templates/catalog/modelos", { marca, modelos: list, renombres }));
    if (r) setCat(r.data);
    return !!r;
  }
  async function addModelo() {
    const m = await ask(`Nuevo modelo de ${marcaObj?.label}:`);
    if (!m) return;
    if (await saveModelos([...modelosMarca, m])) setDraft((d) => ({ ...d, modelos: d.modelos.includes(m) ? d.modelos : [...d.modelos, m] }));
  }
  async function renameModelo(m: string) {
    const n = await ask("Nuevo nombre del modelo:", m);
    if (!n || n === m) return;
    if (await saveModelos(modelosMarca.map((x) => (x === m ? n : x)), { [m]: n })) {
      setDraft((d) => ({ ...d, modelos: d.modelos.map((x) => (x === m ? n : x)) }));
      reload();
    }
  }
  async function delModelo(m: string) {
    if (!(await yes(`¿Quitar el modelo '${m}' de la lista?`))) return;
    await saveModelos(modelosMarca.filter((x) => x !== m));
    setDraft((d) => ({ ...d, modelos: d.modelos.filter((x) => x !== m) }));
  }

  // ---- servicios (cada marca tiene los suyos)
  async function setServiciosMarca(claves: string[]) {
    const r = await guard(() => api.put("/templates/catalog/servicios", { marca, servicios: claves }));
    if (r) setCat(r.data);
    return !!r;
  }
  async function addServicioExistente(clave: string) {
    if (clave) await setServiciosMarca([...(cat.servicios?.[marca] ?? []), clave]);
  }
  async function addServicio() {
    const et = await ask("Nombre del nuevo servicio:");
    if (!et) return;
    const clave = et.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    if (!clave) return;
    let svc = services.find((x) => x.clave === clave);
    if (!svc) {
      const r = await guard(() => api.post("/services", { clave, etiqueta: et }));
      if (!r) return;
      svc = r.data as Service;
      setServices((p) => [...p, r.data]);
    }
    await setServiciosMarca([...(cat.servicios?.[marca] ?? []), clave]);
  }
  async function renameServicio(s: Service) {
    const et = await ask("Nuevo nombre del servicio:", s.etiqueta);
    if (!et || et === s.etiqueta) return;
    const r = await guard(() => api.put(`/services/${s.clave}`, { clave: s.clave, etiqueta: et }));
    if (r) setServices((p) => p.map((x) => (x.clave === s.clave ? r.data : x)));
  }
  async function delServicio(s: Service) {
    if (!(await yes(`¿Quitar el servicio '${s.etiqueta}' de ${marcaObj?.label}?`))) return;
    if (await setServiciosMarca((cat.servicios?.[marca] ?? []).filter((c) => c !== s.clave))) setDraft((d) => ({ ...d, servSel: d.servSel.filter((x) => x !== s.clave) }));
  }

  async function save() {
    if (!nombre || servSel.length === 0) { alert("Falta nombre o al menos un servicio."); return; }
    // El orden ya no se escribe a mano: un fragmento nuevo va al final de los de su marca.
    const orden = draft.selectedId ? draft.orden : Math.max(0, ...fragments.map((f) => f.orden)) + 10;
    const payload = { nombre, marca, modelos_compatibles: modelos.join(", "), servicios: servSel, orden, texto };
    const r = await guard(() => (draft.selectedId ? api.put(`/templates/fragments/${draft.selectedId}`, payload) : api.post("/templates/fragments", payload)));
    if (!r) return;
    setDraft((d) => ({ ...d, selectedId: r.data.id, orden: r.data.orden }));
    reload();
    setMsg("Fragmento guardado."); window.setTimeout(() => setMsg(""), 2500);
  }
  async function del(f: Fragment) {
    if (!(await yes(`¿Eliminar '${f.nombre}'?`))) return;
    await api.delete(`/templates/fragments/${f.id}`);
    newFrag(); reload();
  }

  const vars = useMemo(() => Array.from(new Set([...texto.matchAll(/\{([A-Za-z0-9_ÁÉÍÓÚÑáéíóúñ][A-Za-z0-9_ÁÉÍÓÚÑáéíóúñ .-]{0,60})\}/g)].map((m) => m[1]))), [texto]);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[320px_1fr] gap-4 lg:gap-6">
      {dlg && <SmallDialog dlg={dlg} onClose={() => setDlg(null)} />}
      <div className="space-y-3">
        <div>
          <label className="label">Marca</label>
          <select className="input" value={marca} onChange={(e) => { setMarca(e.target.value); newFrag(); }}>
            {cat.marcas.map((v) => <option key={v.key} value={v.key}>{v.label}</option>)}
          </select>
          <div className="mt-1 flex gap-3 text-xs">
            <button className="text-brand-600 underline" onClick={renameMarca}>Cambiar nombre</button>
            <button className="text-brand-600 underline" onClick={addMarca}>+ Agregar marca</button>
            <button className="text-red-600 underline" onClick={delMarca}>Eliminar</button>
          </div>
        </div>
        <div className="card p-0 divide-y divide-slate-100 max-h-[520px] overflow-y-auto">
          {fragments.length === 0 && <p className="p-3 text-sm text-slate-400">Aún no hay fragmentos de esta marca.</p>}
          {fragments.map((f) => (
            <button key={f.id} onClick={() => selectFrag(f)}
              className={`w-full text-left px-3 py-2 text-sm hover:bg-slate-50 ${selected?.id === f.id ? "bg-brand-50" : ""}`}>
              <div className="font-medium text-slate-700">{f.nombre}</div>
              <div className="text-xs text-slate-400">{f.servicios.map((c) => services.find((s) => s.clave === c)?.etiqueta ?? c).join(", ")}</div>
              {f.owner_id && <div className="text-xs text-amber-600">Solo {f.owner_name ?? "su autor"}</div>}
            </button>
          ))}
        </div>
        <button className="btn-secondary w-full" onClick={newFrag}>+ Nuevo fragmento</button>
      </div>

      <div className="card space-y-4">
        <div>
          <label className="label">Nombre del fragmento <span className="text-slate-400">({marcaObj?.label})</span></label>
          <input className="input" value={nombre} onChange={(e) => setDraft((d) => ({ ...d, nombre: e.target.value }))} />
        </div>

        <div className="relative" ref={modelsRef}>
          <label className="label">Modelos compatibles</label>
          <button type="button" className="input flex items-center justify-between text-left" onClick={() => setOpenModels((o) => !o)}>
            <span className="truncate">{modelos.length ? modelos.join(", ") : "(todos / ninguno elegido)"}</span><span>▾</span>
          </button>
          {openModels && (
            <div className="pop-solid absolute left-0 right-0 z-20 mt-1 max-h-72 overflow-y-auto rounded-lg border p-2 shadow-lg">
              {modelosMarca.length === 0 && <p className="p-2 text-sm text-slate-400">No hay modelos de {marcaObj?.label} todavía: agrega el primero.</p>}
              {modelosMarca.map((m) => (
                <div key={m} className="flex items-center gap-2 px-1 py-1 text-sm hover:bg-slate-50">
                  <label className="flex flex-1 items-center gap-2"><input type="checkbox" checked={modelos.includes(m)} onChange={() => toggleModelo(m)} />{m}</label>
                  <button className="text-xs text-brand-600" onClick={() => renameModelo(m)} title="Editar">✎</button>
                  <button className="text-xs text-red-600" onClick={() => delModelo(m)} title="Quitar de la lista">✕</button>
                </div>
              ))}
              <div className="mt-1 flex justify-between border-t pt-2">
                <button className="btn-secondary text-xs" onClick={addModelo}>+ Agregar modelo</button>
                <button className="btn-primary text-xs" onClick={() => setOpenModels(false)}>Listo</button>
              </div>
            </div>
          )}
        </div>

        <div>
          <label className="label">Servicios a los que aplica</label>
          <div className="flex flex-wrap gap-2 mb-2">
            {serviciosMarca.length === 0 && <span className="text-xs text-slate-400">{marcaObj?.label} aún no tiene servicios: agrega el primero.</span>}
            {serviciosMarca.map((s) => (
              <span key={s.clave} className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs border ${servSel.includes(s.clave) ? "bg-brand-600 text-white border-brand-600" : "bg-white text-slate-600 border-slate-300"}`}>
                <label className="cursor-pointer"><input type="checkbox" className="hidden" checked={servSel.includes(s.clave)} onChange={() => toggleServicio(s.clave)} />{s.etiqueta}</label>
                <button type="button" title="Cambiar nombre" className="opacity-70 hover:opacity-100" onClick={() => renameServicio(s)}>✎</button>
                <button type="button" title="Eliminar servicio" className="opacity-70 hover:opacity-100" onClick={() => delServicio(s)}>✕</button>
              </span>
            ))}
            {otrosServicios.length > 0 && (
              <select className="input !w-auto !py-1 text-xs" value="" onChange={(e) => void addServicioExistente(e.target.value)}>
                <option value="">+ agregar existente…</option>
                {otrosServicios.map((s) => <option key={s.clave} value={s.clave}>{s.etiqueta}</option>)}
              </select>
            )}
            <button className="btn-secondary text-xs" onClick={addServicio}>+ servicio nuevo</button>
          </div>
        </div>

        <div>
          <label className="label">Texto (todo lo que pongas entre {"{llaves}"} será una variable, ej. {"{IP_WAN}"})</label>
          <textarea className="input font-mono text-xs h-64" value={texto} onChange={(e) => setDraft((d) => ({ ...d, texto: e.target.value }))} />
          {vars.length > 0 && <p className="mt-1 text-xs text-slate-500">Variables detectadas: {vars.map((v) => `{${v}}`).join("  ")}</p>}
        </div>
        <div className="flex items-center gap-2">
          <button className="btn-primary" onClick={save}>Guardar</button>
          {selected && isAdm && selected.owner_id && <button className="btn-secondary" onClick={() => compartir(selected, true)}>Poner para todos</button>}
          {selected && isAdm && !selected.owner_id && <button className="btn-secondary" onClick={() => compartir(selected, false)}>Solo yo</button>}
          {selected && <button className="btn-danger" onClick={() => del(selected)}>Eliminar</button>}
          {msg && <span className="text-sm text-emerald-600">{msg}</span>}
        </div>
      </div>
    </div>
  );
}

// ==================================================================
const INIT = { sot: "", cliente: "", sede: "", cid: "", marca: "", modelo: "", servicio: "", vars: {} as Record<string, string> };

function GenerarPlantilla({ cat, setCat, services }: { cat: Catalog; setCat: (c: Catalog) => void; services: Service[] }) {
  const [f, setF] = usePersistentState("plantillas.gen3", INIT);
  const { sot, cliente, sede, cid, marca, modelo, servicio, vars } = f;
  // Variables que se llenan solas con lo de arriba (se escriban como se escriban: CLIENTE, cliente...)
  const AUTO: Record<string, string> = { CLIENTE: cliente, CID: cid, SEDE: sede };
  const autoOf = (n: string) => AUTO[n.trim().toUpperCase()];
  const set = (p: Partial<typeof INIT>) => setF((d) => ({ ...d, ...p }));
  const [fragments, setFragments] = useState<Fragment[]>([]);
  const [varNames, setVarNames] = useState<string[]>([]);
  const allVars = useMemo(() => { const o = { ...vars }; for (const n of varNames) { const a = autoOf(n); if (a !== undefined) o[n] = a; } return o; }, [vars, varNames, cliente, cid, sede]); // eslint-disable-line react-hooks/exhaustive-deps
  const [preview, setPreview] = usePersistentState("plantillas.preview2", "", MEM);
  const [note, setNote] = useState("");

  // Servicios que tiene la marca elegida (si el guardado ya no existe, se vuelve a "elegir")
  const serviciosMarca = (cat.servicios?.[marca] ?? []).map((c) => services.find((x) => x.clave === c)).filter(Boolean) as Service[];
  useEffect(() => {
    if (cat.marcas.length && marca && !cat.marcas.some((m) => m.key === marca)) set({ marca: "", modelo: "", servicio: "" });
    else if (marca && servicio && cat.servicios && !(cat.servicios[marca] ?? []).includes(servicio)) set({ servicio: "" });
  }, [cat.marcas, cat.servicios]);

  // Los fragmentos de la marca + servicio (y modelo, si se elige) entran solos; sus {variables} se piden solas.
  const modelosMarca = cat.modelos[marca] ?? [];
  const elegidos = useMemo(
    () => fragments.filter((fr) => { const m = splitModels(fr.modelos_compatibles); return !modelo || m.length === 0 || m.includes(modelo); }),
    [fragments, modelo],
  );
  const ids = elegidos.map((x) => x.id).join(",");
  useEffect(() => {
    if (!marca || !servicio) { setFragments([]); return; }
    api.get("/templates/fragments", { params: { marca, servicio } }).then((r) => setFragments(r.data));
  }, [marca, servicio]);
  useEffect(() => {
    if (!ids) { setVarNames([]); return; }
    let dead = false;
    api.get("/templates/placeholders", { params: { fragment_ids: ids } }).then((r) => { if (!dead) setVarNames(r.data); });
    return () => { dead = true; };
  }, [ids]);

  // Se trabaja con el CID: si ya hay un cliente con ese CID se usa el suyo; si no, el CID mismo identifica al cliente.
  useEffect(() => {
    const c = cid.trim();
    if (!c) return;
    let dead = false;
    const t = window.setTimeout(async () => {
      let key = c, nombre = "";
      try {
        const m = (await listClients({ q: c })).find((r) => String(r.cid || "").trim() === c);
        if (m) { key = m.sot; nombre = m.nombre; }
      } catch { /* sin conexión: el CID es la clave */ }
      if (!dead) setF((d) => (d.cid.trim() === c && (d.sot !== key || (nombre && !d.cliente)) ? { ...d, sot: key, cliente: d.cliente || nombre } : d));
    }, 500);
    return () => { dead = true; window.clearTimeout(t); };
  }, [cid]);

  const wsState = useMemo(() => ({ ...f }), [f]);
  const ws = useWorkspace({
    key: "plantilla", label: "Plantillas", sot, nombre: cliente, state: wsState,
    clear: () => { setF(INIT); setPreview(""); },
    clientData: { sot, nombre: cliente, cid },
    apply: (saved) => { setF({ ...INIT, ...(saved ?? {}) }); },
    afterSave: () => saveToClient(true),
  });

  async function pickClient(c: { sot: string; nombre: string; cid?: string }) {
    if (!(await ws.confirmReplace())) return;
    ws.open(c.sot);
    setF({ ...INIT, marca, servicio, sot: c.sot, cliente: c.nombre, cid: c.cid || "" });
    setPreview("");
  }

  async function build(): Promise<string | null> {
    if (!ids) { alert("No hay fragmentos para esta marca y servicio."); return null; }
    const { data } = await api.post("/templates/build", { fragment_ids: elegidos.map((x) => x.id), variables: allVars, extra_lan_networks: [], acl_mgmt_ips: [] });
    setPreview(data.text);
    if (data.has_missing) setNote("Hay variables sin completar, marcadas como [[FALTA:NOMBRE]].");
    else setNote("");
    return data.text as string;
  }

  const fileName = () => {
    const clean = (s: string) => s.trim().replace(/[^A-Za-z0-9ÁÉÍÓÚÑáéíóúñ]+/g, "_").replace(/^_|_$/g, "");
    return `PLANTILLA_${clean(cat.marcas.find((m) => m.key === marca)?.label ?? marca)}_${clean(services.find((s) => s.clave === servicio)?.etiqueta ?? servicio)}${cid.trim() ? "_CID" + clean(cid) : ""}${cliente.trim() ? "_" + clean(cliente) : ""}${sede.trim() ? "_" + clean(sede) : ""}`;
  };

  async function download() {
    const t = preview || (await build());
    if (t) void saveFile(new Blob([t], { type: "text/plain" }), fileName() + ".txt");
  }

  /** Con «Guardar» de arriba, el .txt también queda en la carpeta del cliente (como los demás documentos). */
  async function saveToClient(quiet = false) {
    if (!sot.trim()) { if (!quiet) alert("Escribe el CID del cliente."); return; }
    const g = { sot, nombre: cliente };
    const text = await build();
    if (text == null) return;
    try {
      await syncClient({ sot: g.sot, nombre: g.nombre ?? cliente, cid });
      const name = fileName() + ".txt";
      await attachFile(g.sot, "plantilla", `Plantilla ${cat.marcas.find((m) => m.key === marca)?.label ?? ""} · ${services.find((s) => s.clave === servicio)?.etiqueta ?? ""}`, name, new Blob([text], { type: "text/plain" }));
      setNote(`Guardada en la carpeta del cliente (${name}).`);
    } catch (e) { if (!quiet) alert(apiErrorMessage(e, "No se pudo completar.")); }
  }

  return (
    <div className="space-y-2">
      <WorkspaceBar ws={ws} />
      <Panel id="cliente" title={`Cliente${cliente || cid ? " · " + [cliente, sede, cid].filter(Boolean).join(" · ") : ""}`}>
        <div className="flex flex-wrap items-center gap-2">
          <ClientPicker onPick={(c) => void pickClient(c)} />
          <span className="text-xs text-slate-500">Elige un cliente guardado o escribe sus datos.</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_10rem] gap-2">
          <div><label className="label">Cliente</label><input className="input" value={cliente} onChange={(e) => set({ cliente: e.target.value })} /></div>
          <div><label className="label">Sede</label><input className="input" value={sede} onChange={(e) => set({ sede: e.target.value })} /></div>
          <div><label className="label">CID</label><input className="input" value={cid} onChange={(e) => set({ cid: e.target.value })} /></div>
        </div>
      </Panel>

      <Panel id="marca" title={`Marca · modelo · servicio${marca ? " · " + (cat.marcas.find((m) => m.key === marca)?.label ?? "") : ""}`} grid>
        <div>
          <label className="label">Marca</label>
          <select className="input" value={marca} onChange={(e) => set({ marca: e.target.value, modelo: "", servicio: "" })}>
            <option value="">(elegir marca)</option>
            {cat.marcas.map((v) => <option key={v.key} value={v.key}>{v.label}</option>)}
          </select>
        </div>
        <div>
          <label className="label">Modelo (opcional)</label>
          <select className="input" value={modelo} onChange={(e) => set({ modelo: e.target.value })}>
            <option value="">(cualquiera)</option>
            {modelosMarca.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </div>
        <div>
          <label className="label">Servicio</label>
          <select className="input" value={servicio} disabled={!marca} onChange={(e) => set({ servicio: e.target.value })}>
            <option value="">{marca ? (serviciosMarca.length ? "(elegir servicio)" : "(esta marca no tiene servicios)") : "(primero elige la marca)"}</option>
            {serviciosMarca.map((s) => <option key={s.clave} value={s.clave}>{s.etiqueta}</option>)}
          </select>
        </div>
        <p className="sm:col-span-3 text-xs text-slate-500">
          {!marca || !servicio ? "Elige la marca y el servicio para cargar sus fragmentos." : elegidos.length ? `Se usan ${elegidos.length} fragmento(s): ${elegidos.map((x) => x.nombre).join(" · ")}` : "No hay fragmentos para esta combinación: créalos en «Fragmentos (editar)»."}
        </p>
      </Panel>

      {varNames.some((n) => autoOf(n) !== undefined) && (
        <p className="text-xs text-slate-500">Se llenan solas con Cliente, Sede y CID: {varNames.filter((n) => autoOf(n) !== undefined).map((n) => `{${n}}`).join("  ")}</p>
      )}
      {varNames.some((n) => autoOf(n) === undefined) && (
        <div className="card !p-3 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-x-2 gap-y-1">
          {varNames.filter((n) => autoOf(n) === undefined).map((name) => (
            <VarField key={name} name={name} value={vars[name] || ""} opciones={cat.opciones?.[name] ?? []}
              onChange={(v) => set({ vars: { ...vars, [name]: v } })}
              onOpciones={async (lista) => { try { setCat((await api.put("/templates/catalog/opciones", { variable: name, opciones: lista })).data); } catch (e) { alert(apiErrorMessage(e, "No se pudo guardar.")); } }} />
          ))}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <button className="btn-secondary" onClick={() => void build()}>Vista previa</button>
        <button className="btn-secondary" onClick={() => void download()}>Descargar .txt</button>
      </div>
      {note && <p className="text-sm text-slate-600">{note}</p>}
      {preview && <PreviewBox text={preview} />}
    </div>
  );
}

/** Campo de una variable: ▾ muestra sus opciones (una descripción con sus valores debajo); clic en un valor = se escribe en el campo. */
function VarField({ name, value, opciones, onChange, onOpciones }:
  { name: string; value: string; opciones: Opcion[]; onChange: (v: string) => void; onOpciones: (l: Opcion[]) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  // Qué se está escribiendo: "g:<i>" descripción, "v:<i>:<k>" valor existente, "n:<i>" valor nuevo en el grupo i, "new" grupo nuevo
  const [ed, setEd] = useState<string | null>(null);
  const [txt, setTxt] = useState("");
  const [txt2, setTxt2] = useState("");
  const groups = opciones.map((o) => ({ d: o.d, vs: valores(o) }));
  const save = (g: { d: string; vs: string[] }[]) => onOpciones(g.map((x) => ({ d: x.d, vs: x.vs })));
  const start = (k: string, t = "", t2 = "") => { setEd(k); setTxt(t); setTxt2(t2); };
  async function commit() {
    if (ed === null) return;
    const t = txt.trim();
    const g = groups.map((x) => ({ d: x.d, vs: [...x.vs] }));
    if (ed === "new") { if (!t && !txt2.trim()) { setEd(null); return; } g.push({ d: t, vs: txt2.trim() ? [txt2.trim()] : [] }); }
    else {
      const [kind, i, k] = ed.split(":");
      const gi = Number(i);
      if (kind === "g") g[gi].d = t;
      else if (kind === "n") { if (t) g[gi].vs.push(t); }
      else if (kind === "v") { if (t) g[gi].vs[Number(k)] = t; }
    }
    setEd(null);
    await save(g);
  }
  const delGroup = async (i: number) => { if (confirm(`¿Eliminar la opción '${groups[i].d || "(sin descripción)"}' y sus valores?`)) await save(groups.filter((_, k) => k !== i)); };
  const delValue = async (i: number, k: number) => { if (confirm("¿Eliminar este valor?")) await save(groups.map((x, j) => (j === i ? { ...x, vs: x.vs.filter((_, m) => m !== k) } : x))); };
  const editor = (ph: string, ph2?: string) => (
    <div className="flex flex-wrap items-center gap-1 p-1">
      <input autoFocus className="input !py-1 flex-1 min-w-[8rem]" placeholder={ph} value={txt} onChange={(e) => setTxt(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void commit(); if (e.key === "Escape") setEd(null); }} />
      {ph2 && <input className="input !py-1 flex-1 min-w-[8rem]" placeholder={ph2} value={txt2} onChange={(e) => setTxt2(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void commit(); if (e.key === "Escape") setEd(null); }} />}
      <button type="button" className="btn-primary !px-2 !py-1 text-xs" onClick={() => void commit()}>OK</button>
      <button type="button" className="text-xs text-slate-500" onClick={() => setEd(null)}>Cancelar</button>
    </div>
  );
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (boxRef.current && !boxRef.current.contains(e.target as Node)) { setOpen(false); setEd(null); } };
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); setEd(null); } };
    document.addEventListener("mousedown", h); document.addEventListener("keydown", k);
    return () => { document.removeEventListener("mousedown", h); document.removeEventListener("keydown", k); };
  }, [open]);
  return (
    <div className="relative" ref={boxRef}>
      <label className="label">{name}</label>
      <div className="flex gap-1">
        <input className="input" value={value} onChange={(e) => onChange(e.target.value)} />
        <button type="button" className="btn-secondary px-2" title="Opciones guardadas" onClick={() => setOpen((o) => !o)}>▾</button>
      </div>
      {open && (
        <div className="pop-solid absolute left-0 z-20 mt-1 max-h-80 w-[min(22rem,90vw)] overflow-y-auto rounded-lg border p-1 shadow-lg">
          {groups.length === 0 && ed !== "new" && <p className="p-2 text-xs text-slate-400">Sin opciones todavía.</p>}
          {groups.map((g, i) => (
            <div key={i} className="mb-1 rounded border border-slate-200 p-1">
              {ed === `g:${i}` ? editor("Descripción") : (
                <div className="flex items-center gap-1 px-1">
                  <span className="flex-1 truncate text-xs font-semibold text-slate-600">{g.d || "(sin descripción)"}</span>
                  <button type="button" className="text-xs text-brand-600" title="Editar descripción" onClick={() => start(`g:${i}`, g.d)}>✎</button>
                  <button type="button" className="text-xs text-red-600" title="Eliminar opción" onClick={() => void delGroup(i)}>✕</button>
                </div>
              )}
              {g.vs.map((v, k) => (ed === `v:${i}:${k}` ? <div key={k}>{editor("Valor")}</div> : (
                <div key={k} className="flex items-center gap-1 rounded pl-3 hover:bg-slate-50">
                  <button type="button" className="min-w-0 flex-1 break-all py-0.5 text-left text-sm" onClick={() => { onChange(v); setOpen(false); }}>{v}</button>
                  <button type="button" className="text-xs text-brand-600" title="Editar" onClick={() => start(`v:${i}:${k}`, v)}>✎</button>
                  <button type="button" className="text-xs text-red-600" title="Eliminar" onClick={() => void delValue(i, k)}>✕</button>
                </div>
              )))}
              {ed === `n:${i}` ? editor("Nuevo valor") : (
                <button type="button" className="ml-3 text-xs text-brand-600 hover:underline" onClick={() => start(`n:${i}`)}>+ agregar valor</button>
              )}
            </div>
          ))}
          {ed === "new" ? <div className="rounded border border-slate-200">{editor("Descripción", "Valor")}</div> : (
            <div className="flex justify-between p-1">
              <button type="button" className="btn-secondary text-xs" onClick={() => start("new", "", value)}>+ Agregar opción</button>
              <button type="button" className="text-xs text-slate-500" onClick={() => setOpen(false)}>Cerrar</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Bloque que se abre y se cierra con ^ (recuerda cómo lo dejaste). */
function Panel({ id, title, grid, children }: { id: string; title: string; grid?: boolean; children: React.ReactNode }) {
  const [open, setOpen] = usePersistentState(`plantillas.panel.${id}`, true);
  return (
    <div className="card !p-2">
      <button type="button" className="flex w-full items-center justify-between text-left text-sm font-semibold text-slate-700" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="truncate">{title}</span><span className="px-2 text-slate-500">{open ? "^" : "v"}</span>
      </button>
      {open && <div className={`mt-2 ${grid ? "grid grid-cols-1 sm:grid-cols-3 gap-2" : "space-y-2"}`}>{children}</div>}
    </div>
  );
}

/** Vista previa: se abre/cierra con ^, se estira por cualquier lado con la esquina y se puede ampliar a toda la pantalla. */
function PreviewBox({ text }: { text: string }) {
  const [open, setOpen] = usePersistentState("plantillas.panel.preview", true);
  const [full, setFull] = useState(false);
  const body = (
    <pre className={`font-mono text-xs whitespace-pre overflow-auto rounded border border-slate-200 bg-white/60 p-2 ${full ? "h-full" : "min-h-[8rem] h-72 w-full resize both max-w-full"}`}>{text}</pre>
  );
  return (
    <div className={full ? "fixed inset-0 z-[90] flex flex-col gap-2 bg-white p-3" : "card !p-2"}>
      <div className="flex items-center justify-between text-sm font-semibold text-slate-700">
        <button type="button" className="flex-1 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>Vista previa <span className="px-2 text-slate-500">{open ? "^" : "v"}</span></button>
        <button type="button" className="btn-secondary !px-2 !py-0.5 text-xs" onClick={() => setFull(!full)}>{full ? "Reducir" : "Ampliar"}</button>
      </div>
      {(open || full) && (full ? <div className="min-h-0 flex-1">{body}</div> : <div className="mt-2 overflow-auto">{body}</div>)}
    </div>
  );
}
