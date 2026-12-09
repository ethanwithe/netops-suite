import { useState } from "react";
import LogoPicker from "./LogoPicker";
import { apiErrorMessage } from "../api/client";
import { NO_LOGO } from "../logo";
import type { LogoSel } from "../logo";
import { usePhotoWindows } from "../store/photoWindows";
import type { PhotoWindow, WindowInput } from "../store/photoWindows";

const BASES = [
  { value: "fibra", label: "Copiar los ítems de Fibra convencional" },
  { value: "gpon_ont", label: "Copiar los ítems de GPON con ONT" },
  { value: "gpon_modulo", label: "Copiar los ítems de GPON con módulo" },
  { value: "pj", label: "Copiar los ítems de RF Poder Judicial" },
  { value: "", label: "Empezar sin ítems (los agrego yo)" },
];

/** Secciones y descripciones del RF Poder Judicial (lo que haya guardado en esta cuenta, o su diseño base). */
function pjItems(): { categoria: string; nombre: string }[] {
  let secs: { title?: string; cells?: { caption?: string }[] }[] = [];
  try {
    const raw = localStorage.getItem("netops.ui.v1.poderjudicial.form");
    const v = raw ? JSON.parse(raw)?.v : null;
    if (Array.isArray(v?.sections)) secs = v.sections;
  } catch { /* sin datos guardados */ }
  if (!secs.length) {
    secs = [
      { title: "Equipos y Materiales Instalados en la Sede", cells: [{}, {}] },
      { title: "Instalación y Diseño en la Sede", cells: [{}, {}] },
      { title: "Etiquetado las Conexiones de Patchcord de FO en la Sede", cells: [{}, {}] },
    ];
  }
  const out: { categoria: string; nombre: string }[] = [];
  secs.forEach((s, si) => {
    const cat = (s.title || "").trim().toUpperCase() || `SECCIÓN ${si + 1}`;
    (s.cells?.length ? s.cells : [{}]).forEach((c, ci) => out.push({ categoria: cat, nombre: (c.caption || "").trim() || `Foto ${ci + 1}` }));
  });
  return out;
}

const toSel = (v?: { id: string | null }): LogoSel => (v?.id ? { id: v.id, path: "", url: "" } : NO_LOGO);

interface Props {
  /** Si viene, se edita esa ventana; si no, se crea una nueva. */
  initial?: PhotoWindow;
  onSave: (input: WindowInput) => Promise<void>;
  onCancel: () => void;
  onDelete?: () => Promise<void>;
}

/** Formulario para crear o configurar una ventana: nombre y valores por defecto. */
export default function WindowEditor({ initial, onSave, onCancel, onDelete }: Props) {
  const c = initial?.config ?? {};
  const [nombre, setNombre] = useState(initial?.nombre ?? "");
  const [proy, setProy] = useState(c.proy ?? "");
  const [cliente, setCliente] = useState(c.cliente ?? "");
  const [sot, setSot] = useState(c.sot ?? "");
  const [cid, setCid] = useState(c.cid ?? "");
  const [contrata, setContrata] = useState(c.contrata ?? "");
  const [logoIzq, setLogoIzq] = useState<LogoSel>(toSel(c.logoIzq));
  const [logoDer, setLogoDer] = useState<LogoSel>(toSel(c.logoDer));
  const [base, setBase] = useState("fibra");
  const { list: windows } = usePhotoWindows();
  const others = windows.filter((w) => w.id !== initial?.id);
  // Al elegir una ventana propia como modelo se copian también sus valores por defecto (campos y logos)
  function pickBase(v: string) {
    setBase(v);
    const w = others.find((x) => x.id === v);
    if (!w) return;
    const k = w.config ?? {};
    setProy(k.proy ?? ""); setCliente(k.cliente ?? ""); setSot(k.sot ?? ""); setCid(k.cid ?? ""); setContrata(k.contrata ?? "");
    setLogoIzq(toSel(k.logoIzq)); setLogoDer(toSel(k.logoDer));
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!nombre.trim()) {
      setError("Escribe un nombre para la ventana.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSave({
        nombre: nombre.trim(),
        config: { proy, cliente, sot, cid, contrata, logoIzq: { id: logoIzq.id }, logoDer: { id: logoDer.id } },
        copiar_de: initial ? undefined : base === "pj" ? "" : base,
        desde: initial ? undefined : base,
        items: !initial && base === "pj" ? pjItems() : undefined,
      });
    } catch (e) {
      setError(apiErrorMessage(e, "No se pudo guardar la ventana."));
      setBusy(false);
    }
  }

  const field = (label: string, value: string, set: (v: string) => void, cls = "") => (
    <label className={`block text-sm ${cls}`}>
      <span className="mb-1 block text-xs font-medium text-slate-500">{label}</span>
      <input className="input w-full" value={value} onChange={(e) => set(e.target.value)} />
    </label>
  );

  return (
    <div className="sheet-wrap fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-3 sm:p-8">
      <div className="card sheet w-full max-w-2xl space-y-3">
        <h3 className="text-lg font-semibold text-slate-800">
          {initial ? "Configurar ventana" : "Nueva ventana de reporte"}
        </h3>
        {!initial && <p className="text-xs text-slate-500">Elige de cuál copiar: se copia tal cual (ítems, opciones, formato, campos y logos). Después la puedes ajustar dentro de la ventana.</p>}
        {field("Nombre de la ventana", nombre, setNombre)}

        {initial && (
          <>
        <p className="text-xs text-slate-500">
          Lo que escribas en los campos se pondrá solo cada vez que empieces un reporte en esta ventana; después
          puedes cambiarlo. Los ítems y las opciones del título también se editan dentro de la ventana.
        </p>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {field("PROY (por defecto)", proy, setProy)}
          {field("CLIENTE (por defecto)", cliente, setCliente)}
          {field("SOT (por defecto)", sot, setSot)}
          {field("CID (por defecto)", cid, setCid)}
          {field("CONTRATA (por defecto)", contrata, setContrata, "sm:col-span-2")}
        </div>

        <LogoPicker posicion="izq" label="Logo izquierda (por defecto)" value={logoIzq} onChange={setLogoIzq} />
        <LogoPicker posicion="der" label="Logo derecha (por defecto)" value={logoDer} onChange={setLogoDer} />

          </>
        )}

        {!initial && (
          <label className="block text-sm">
            <span className="mb-1 block text-xs font-medium text-slate-500">Empezar copiando de</span>
            <select className="input w-full" value={base} onChange={(e) => pickBase(e.target.value)}>
              {BASES.slice(0, 4).map((b) => (
                <option key={b.value} value={b.value}>
                  {b.label}
                </option>
              ))}
              {others.map((w) => (
                <option key={w.id} value={w.id}>Copiar la ventana «{w.nombre}» (completa)</option>
              ))}
              <option value="">{BASES[4].label}</option>
            </select>
          </label>
        )}

        {error && <p className="text-sm text-red-600">{error}</p>}

        <div className="flex flex-wrap items-center justify-between gap-2">
          {onDelete ? (
            <button
              type="button"
              className="text-sm text-red-500 hover:underline"
              disabled={busy}
              onClick={async () => {
                if (confirm("¿Borrar esta ventana y sus ítems? No se puede deshacer.")) {
                  setBusy(true);
                  try {
                    await onDelete();
                  } catch (e) {
                    setError(apiErrorMessage(e, "No se pudo borrar."));
                    setBusy(false);
                  }
                }
              }}
            >
              Borrar ventana
            </button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <button type="button" className="btn-secondary" onClick={onCancel} disabled={busy}>
              Cancelar
            </button>
            <button type="button" className="btn-primary" onClick={submit} disabled={busy}>
              {busy ? "Guardando..." : initial ? "Guardar" : "Crear ventana"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
